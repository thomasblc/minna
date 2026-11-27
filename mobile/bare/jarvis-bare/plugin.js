// Runs inside the QVAC SDK's Bare worker (bundled by the SDK at prebuild, listed in qvac.config.js).
// It gives the phone what React Native lacks: TCP and TLS sockets. Same mail client as the Mac
// (core/mail), with bare-tls in place of Node's TLS. Requests and replies are plain JSON.
import { z } from 'zod'
import { definePlugin, defineHandler } from '@qvac/sdk/plugin-utils'
import tls from 'bare-tls'
import net from 'bare-net'
import BareBuffer from 'bare-buffer'
import { TextDecoder as BareTextDecoder } from 'bare-encoding'
import { useSockets } from '../../../core/mail/sockets.mjs'
import { createMailAccount, lookup } from '../../../core/mail/account.mjs'
import { Imap } from '../../../core/mail/imap.mjs'
import { closeAll as mailCloseAll } from '../../../core/mail/session.mjs'
import crypto from 'bare-crypto'
import fs from 'bare-fs'
import Hyperswarm from 'hyperswarm'
import hcrypto from 'hypercore-crypto'
import { createFriends, busyFor } from '../../../core/friends.mjs'

// The mail client uses Buffer and TextDecoder as globals (Node has both).
if (!globalThis.Buffer) globalThis.Buffer = BareBuffer
if (!globalThis.TextDecoder) globalThis.TextDecoder = BareTextDecoder
useSockets({ tls, net })

const any = z.object({}).catchall(z.unknown())

// Time each IMAP step of one mail read (ms, numbers only): open = TCP + TLS + greeting, login =
// LOGIN + CAPABILITY. The steps are wrapped on the class for that request only; one read at a time.
const STEPS = ['open', 'login', 'list', 'select', 'search', 'fetch']
const original = Object.fromEntries(STEPS.map((s) => [s, Imap.prototype[s]]))
function timed () {
  const t0 = Date.now(); const out = Object.fromEntries(STEPS.map((s) => [s, 0]))
  for (const s of STEPS) {
    Imap.prototype[s] = async function (...a) { const t = Date.now(); try { return await original[s].apply(this, a) } finally { out[s] += Date.now() - t } }
  }
  return {
    done () { const total = Date.now() - t0; return { ...out, other: total - STEPS.reduce((n, s) => n + out[s], 0), total } },
    stop () { for (const s of STEPS) Imap.prototype[s] = original[s] }
  }
}

// ---- The wallet (Tether's WDK), test network only ---------------------------------------------------
// The recovery phrase lives in the app's vault (Android Keystore, opened only by the user's fingerprint,
// face or screen lock); each signing request brings it. Only Sepolia (Ethereum's test network,
// worthless coins) until the wallet has been reviewed for real money. WDK and ethers are loaded on
// the first wallet request only (the iPhone, which has no wallet yet, never evaluates them).
// Ethereum's test network. Fees in USD₮ through Candide's public bundler and paymaster (no key), EIP-7702.
// Polygon is a Tether Wallet network too, but it has no test USD₮: mainnet only, not enabled here.
const NETS = {
  sepolia: {
    rpc: 'https://ethereum-sepolia-rpc.publicnode.com',
    chainId: 11155111,
    gasless: { bundlerUrl: 'https://api.candide.dev/public/v3/11155111', paymasterUrl: 'https://api.candide.dev/public/v3/11155111', paymasterAddress: '0xa8151918eac3818deb713d3dbbb7930329fe86ed', delegationAddress: '0xe6Cae83BdE06E4c305530e199D7217f42808555B', entryPointVersion: '0.8' }
  }
}
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
// The most a single send may move and cost, checked here too (the app checks first).
// Tether Wallet tokens only (USD₮, USA₮, XAU₮, Bitcoin). On the test network: USD₮ test token only.
const TOKENS = { sepolia: { usdt: { address: '0xd077a400968890eacc75cdc901f0356c943e4fdb', decimals: 6, label: 'USD₮', max: 1000n * 10n ** 6n } } }
let Wallet = null
let Gasless = null
async function withAccount (seed, net, fn, maxFee = 10n ** 18n) {
  const n = NETS[net]
  if (!n) throw new Error(`Only the test network is allowed (${Object.keys(NETS).join(', ')}).`)
  Wallet ||= (await import('@tetherto/wdk-wallet-evm')).default
  if (!Wallet.isValidSeedPhrase(String(seed || ''))) throw new Error('The recovery phrase is not valid.')
  // chainId pins the network (ethers then never asks the RPC which chain it is, and never loops
  // retrying while offline); transactionMaxFee caps native sends, transferMaxFee token sends.
  const w = new Wallet(String(seed), { provider: n.rpc, chainId: n.chainId, transactionMaxFee: maxFee, transferMaxFee: maxFee })
  try { return await fn(await w.getAccount(0)) } finally {
    try { w._provider?.destroy?.() } catch {}
    try { w.dispose?.() } catch {}
  }
}
const walletHandlers = {
  // A new 12-word recovery phrase from WDK (bip39 over the worker's secure randomness) and its address.
  walletCreate: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => {
    Wallet ||= (await import('@tetherto/wdk-wallet-evm')).default
    const seed = Wallet.getRandomSeedPhrase(12)
    const address = await withAccount(seed, req.net || 'sepolia', (a) => a.getAddress())
    return { seed, address }
  } }),
  // The address of a phrase (restoring a wallet the user wrote down).
  walletAddress: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => ({ address: await withAccount(req.seed, req.net || 'sepolia', (a) => a.getAddress()) }) }),
  // Sends a Tether Wallet token with no gas token, as Tether Wallet does: the network fee is paid in the
  // token itself (EIP-7702: the user's own address delegates to a smart account; a paymaster takes the
  // fee in USD₮). Exactly what the user approved: token, address, amount (base units) and the highest
  // fee shown on the card, in USD₮ base units. Fees change by the minute: no fixed cap, the card warns.
  walletSendToken: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => {
    const net = req.net || 'sepolia'
    const t = TOKENS[net]?.[String(req.token || '').toLowerCase()]
    if (!t) throw new Error('Only USD₮ can be sent on the test network.')
    if (!ADDRESS.test(String(req.to))) throw new Error('Not an Ethereum address.')
    const amount = BigInt(String(req.amount))
    const maxFee = BigInt(String(req.maxFee || 0))
    if (amount <= 0n) throw new Error('Nothing to send.')
    if (amount > t.max) throw new Error(`Test sends are capped at ${t.max / 10n ** BigInt(t.decimals)} ${t.label}.`)
    if (maxFee <= 0n) throw new Error('No network fee was approved.')
    const n = NETS[net]
    Gasless ||= (await import('@tetherto/wdk-wallet-evm-7702-gasless')).default
    if (!Gasless.isValidSeedPhrase(String(req.seed || ''))) throw new Error('The recovery phrase is not valid.')
    // The gasless module does not pin the network (its provider retries forever when offline, and the
    // keys would stay in memory): the network is checked first, and the send has 60 s, after which the
    // connection is closed and the keys wiped either way.
    const up = await Promise.race([
      fetch(n.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }) }).then((r) => r.json()).then((j) => j.result === '0x' + n.chainId.toString(16)),
      new Promise((resolve) => setTimeout(() => resolve(false), 8000))
    ]).catch(() => false)
    if (!up) throw new Error('The test network did not answer. Nothing was sent.')
    const w = new Gasless(String(req.seed), { chainId: n.chainId, provider: n.rpc, ...n.gasless, paymasterToken: { address: t.address }, transferMaxFee: maxFee, transactionMaxFee: maxFee })
    let timer
    try {
      const a = await w.getAccount(0)
      const r = await Promise.race([
        a.transfer({ token: t.address, recipient: String(req.to), amount }),
        new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('No answer from the network in 60 s. Check the wallet before sending again.')), 60000) })
      ])
      return json({ hash: r.hash, fee: String(r.fee ?? maxFee), feeToken: t.label })
    } finally { clearTimeout(timer); try { w._provider?.destroy?.() } catch {} try { w.dispose?.() } catch {} }
  } })
}
const json = (v) => JSON.parse(JSON.stringify(v)) // Dates to strings: replies must be plain JSON

// The account lives in the app (the password in the iOS Keychain); each request brings it.
function account ({ conf, password }) {
  const store = { load: () => ({ ...conf, secret: { plain: password } }), save: () => {}, clear: () => {} }
  // reuse: one IMAP connection per account stays open in this worker (memory only, core/mail/session.mjs).
  return createMailAccount({ store, reuse: true })
}

// Friends' Jarvis, peer to peer. One swarm for the life of the worker; identity and friends are
// JSON files in a folder the app gives (its Documents). Notes from friends wait here until the app
// asks for them.
let friends = null
const notes = []
const asks = [] // free/busy questions a friend's Jarvis asked, for the chat (one each, then gone)
const contactReqs = []
const payments = [] // payment notices from friends (hash, amount): the app checks each one on the chain // a friend's Jarvis asks for this user's email: a Share card (one each, then gone)
let busyNow = []
// `identity` (Android): the P2P identity is kept by the app, encrypted with a Keystore key, and passed
// in ({ publicKey, secretKey } hex, or null when there is none yet). It is then never written to the
// p2p folder: a new one is handed back once (`created`) for the app to keep.
let created = null
function startFriends ({ dir, name, busy = [], identity }) {
  busyNow = Array.isArray(busy) ? busy.map(String) : []
  if (friends) return friends
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  const file = (n) => `${dir}/${n}.json`
  const kept = identity !== undefined
  const store = {
    read: (n) => {
      if (n === 'identity' && kept) return identity && typeof identity.secretKey === 'string' && typeof identity.publicKey === 'string' ? { publicKey: identity.publicKey, secretKey: identity.secretKey } : null
      try { return JSON.parse(fs.readFileSync(file(n), 'utf8')) } catch { return null }
    },
    write: (n, v) => { if (n === 'identity' && kept) { created = v; return } fs.writeFileSync(file(n), JSON.stringify(v)) }
  }
  friends = createFriends({
    name: String(name || 'Me').slice(0, 40),
    store,
    deps: { crypto, Hyperswarm, hcrypto },
    onNote: (n) => notes.push({ at: new Date().toISOString(), ...n }),
    onAsked: (a) => { asks.push({ at: new Date().toISOString(), ...a }); if (asks.length > 50) asks.shift() },
    onContactRequest: (r) => { contactReqs.push(r); if (contactReqs.length > 10) contactReqs.shift() },
    // A friend's Jarvis says it sent test USD₮ here: the app checks it on the chain (core/friends.mjs).
    onPayment: (p) => { payments.push(p); if (payments.length > 10) payments.shift() },
    // Same as the Mac: busy slots set by the user, filtered by the day asked about.
    busy: (when) => busyFor(busyNow, when)
  })
  return friends
}
const need = () => { if (!friends) throw new Error('Friends are not started'); return friends }

export default definePlugin({
  modelType: 'jarvis-bare',
  displayName: 'Jarvis (Bare)',
  addonPackage: 'none',
  skipPrimaryModelPathValidation: true,
  loadConfigSchema: any,
  createModel: (params) => ({ model: { id: params.modelId, load: async () => {}, unload: async () => {} } }),
  handlers: {
    // Proves the worker is alive and can open a TLS socket: an IMAP greeting, no login.
    ping: defineHandler({
      requestSchema: any,
      responseSchema: any,
      streaming: false,
      handler: async (req) => {
        const t0 = Date.now()
        const host = String(req.host || 'imap.gmail.com')
        try {
          const m = new Imap({ host, port: 993, timeout: 10000 })
          await m.open()
          m.sock.destroy()
          return { ok: true, runtime: typeof Bare !== 'undefined' ? 'bare' : 'other', host, ms: Date.now() - t0 }
        } catch (e) { return { ok: false, error: String(e?.message || e), ms: Date.now() - t0 } }
      }
    }),
    mailLookup: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => json(await lookup(String(req.address))) }),
    // A real login; the app keeps the settings and the password, not the worker.
    mailConnect: defineHandler({
      requestSchema: any,
      responseSchema: any,
      streaming: false,
      handler: async (req) => {
        const store = { saved: null, load: () => null, save (c) { this.saved = c }, clear () {} }
        const acc = createMailAccount({ store })
        await acc.connect(String(req.address), String(req.password))
        const { secret, ...conf } = store.saved || {}
        return json({ conf })
      }
    }),
    mailRead: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => { const t = timed(); const mine = {}; try { const mails = await account(req).read(req.query || {}, mine); return json({ mails, timing: { ...t.done(), reused: !!mine.reused, bytes: mine.bytes || 0 } }) } finally { t.stop() } } }),
    friendsStart: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => { const f = startFriends(req); const out = { publicKey: f.publicKey, friends: f.list(), ...(created ? { created } : {}) }; created = null; return out } }),
    friendsList: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async () => ({ friends: need().list(), notes: notes.splice(0), asks: asks.splice(0), contactRequests: contactReqs.splice(0), payments: payments.splice(0), openInvites: need().openInvites(), suspended: need().isSuspended() }) }),
    friendsInvite: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => ({ code: await need().invite(req.name ? String(req.name) : null) }) }),
    friendsRespondContact: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => { const v = req.value ?? req.email; return { shared: need().respondContact(String(req.requestId || ''), v == null ? null : String(v), { none: req.none === true }) } } }),
    friendsRename: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => ({ name: need().renameFriend(String(req.publicKey || ''), String(req.name || '')) }) }),
    friendsRemove: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => ({ removed: await need().removeFriend(String(req.publicKey || '')) }) }),
    friendsAccept: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => ({ friend: await need().accept(String(req.code), req.name ? String(req.name) : null) }) }),
    friendsAsk: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => json(await need().ask(String(req.friend), String(req.intent), req.payload || {}, Number(req.ms) || 8000)) }),
    // The app is back on screen: friends who are away are looked up and dialed again.
    friendsWake: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async () => ({ away: friends ? friends.wake() : 0 }) }),
    // The app left the screen / came back (iOS): the swarm stops and starts again with a fresh socket.
    friendsSuspend: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async () => (friends ? { ...(await friends.suspend()), suspended: friends.isSuspended() } : { ms: 0, suspended: false, off: true }) }),
    friendsResume: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async () => (friends ? { ...(await friends.resume()), suspended: friends.isSuspended() } : { ms: 0, suspended: false, off: true }) }),
    // The mail connection opened ahead of the first question (at launch, once an account is set).
    mailWarm: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => { const timing = {}; const ok = await account(req).warm(timing); return json({ ok, timing }) } }),
    // Mail disconnected in Settings: the open connection logs out and its password leaves memory.
    mailClose: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async () => { mailCloseAll(); return { ok: true } } }),
    mailSend: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => json(await account(req).send(req.mail)) }),
    ...walletHandlers
  }
})
