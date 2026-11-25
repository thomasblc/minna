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
import crypto from 'bare-crypto'
import fs from 'bare-fs'
import Hyperswarm from 'hyperswarm'
import hcrypto from 'hypercore-crypto'
import { createFriends, busyFor } from '../../../core/friends.mjs'
import WalletManagerEvm from '@tetherto/wdk-wallet-evm'

// The mail client uses Buffer and TextDecoder as globals (Node has both).
if (!globalThis.Buffer) globalThis.Buffer = BareBuffer
if (!globalThis.TextDecoder) globalThis.TextDecoder = BareTextDecoder
useSockets({ tls, net })

const any = z.object({}).catchall(z.unknown())

// ---- The wallet (Tether's WDK), test network only ---------------------------------------------------
// The recovery phrase lives in the app's vault (Android Keystore, opened only by the user's fingerprint,
// face or screen lock); each signing request brings it, and the keys are wiped when the request ends.
// Only Sepolia (Ethereum's test network, worthless coins) until the wallet has been reviewed.
const NETS = { sepolia: { rpc: 'https://ethereum-sepolia-rpc.publicnode.com', chainId: 11155111 } }
const ADDRESS = /^0x[0-9a-fA-F]{40}$/
async function withAccount (seed, net, fn) {
  const n = NETS[net]
  if (!n) throw new Error(`Only the test network is allowed (${Object.keys(NETS).join(', ')}).`)
  if (!WalletManagerEvm.isValidSeedPhrase(String(seed || ''))) throw new Error('The recovery phrase is not valid.')
  // transferMaxFee: no transfer may cost more than 0.001 ETH in fees.
  const w = new WalletManagerEvm(String(seed), { provider: n.rpc, transferMaxFee: 10n ** 15n })
  try { return await fn(await w.getAccount(0)) } finally { try { w.dispose?.() } catch {} }
}
const walletHandlers = {
  // A new 12-word recovery phrase from WDK (its own secure randomness) and its address.
  walletCreate: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => {
    const seed = WalletManagerEvm.getRandomSeedPhrase(12)
    const address = await withAccount(seed, req.net || 'sepolia', (a) => a.getAddress())
    return { seed, address }
  } }),
  walletAddress: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => ({ address: await withAccount(req.seed, req.net || 'sepolia', (a) => a.getAddress()) }) }),
  // Sends native test ETH (wei as a decimal string). The app asked the user (card + fingerprint) first.
  walletSend: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => {
    if (!ADDRESS.test(String(req.to))) throw new Error('Not an Ethereum address.')
    const value = BigInt(String(req.wei))
    if (value <= 0n) throw new Error('Nothing to send.')
    return json(await withAccount(req.seed, req.net || 'sepolia', async (a) => {
      const q = await a.quoteSendTransaction({ to: String(req.to), value })
      const r = await a.sendTransaction({ to: String(req.to), value })
      return { hash: r.hash, fee: String(r.fee ?? q.fee) }
    }))
  } })
}
const json = (v) => JSON.parse(JSON.stringify(v)) // Dates to strings: replies must be plain JSON

// The account lives in the app (the password in the iOS Keychain); each request brings it.
function account ({ conf, password }) {
  const store = { load: () => ({ ...conf, secret: { plain: password } }), save: () => {}, clear: () => {} }
  return createMailAccount({ store })
}

// Friends' Jarvis, peer to peer. One swarm for the life of the worker; identity and friends are
// JSON files in a folder the app gives (its Documents). Notes from friends wait here until the app
// asks for them.
let friends = null
const notes = []
let busyNow = []
function startFriends ({ dir, name, busy = [] }) {
  busyNow = Array.isArray(busy) ? busy.map(String) : []
  if (friends) return friends
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  const file = (n) => `${dir}/${n}.json`
  const store = {
    read: (n) => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')) } catch { return null } },
    write: (n, v) => fs.writeFileSync(file(n), JSON.stringify(v))
  }
  friends = createFriends({
    name: String(name || 'Me').slice(0, 40),
    store,
    deps: { crypto, Hyperswarm, hcrypto },
    onNote: (n) => notes.push({ at: new Date().toISOString(), ...n }),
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
    mailRead: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => json({ mails: await account(req).read(req.query || {}) }) }),
    friendsStart: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => { const f = startFriends(req); return { publicKey: f.publicKey, friends: f.list() } } }),
    friendsList: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async () => ({ friends: need().list(), notes: notes.splice(0) }) }),
    friendsInvite: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => ({ code: await need().invite(req.name ? String(req.name) : null) }) }),
    friendsAccept: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => ({ friend: await need().accept(String(req.code), req.name ? String(req.name) : null) }) }),
    friendsAsk: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => json(await need().ask(String(req.friend), String(req.intent), req.payload || {}, Number(req.ms) || 8000)) }),
    mailSend: defineHandler({ requestSchema: any, responseSchema: any, streaming: false, handler: async (req) => json(await account(req).send(req.mail)) }),
    ...walletHandlers
  }
})
