// Friends' agents, peer to peer, on Holepunch's stack (Hyperswarm over HyperDHT, Noise streams).
// No server: each Jarvis has an Ed25519 identity, meets a friend on a topic only the two of them
// know, and refuses any connection from a key that is not a friend (or a pending invite).
//
// What a friend's Jarvis may ask is typed, never free text the model would follow:
//   free_busy {when}   -> answered from this user's busy slots, by code
//   note {text}        -> shown to this user as a note from the friend's Jarvis; it triggers nothing
// Pairing (a simple form of Keet's blind pairing): A makes an invite code (a random secret plus A's
// key and name); B accepts it, joins the secret's topic and proves it holds the secret; A adds B.
//
// No platform import: `crypto` (Node's or bare-crypto), `Hyperswarm`, `hcrypto` (hypercore-crypto)
// and `store` ({ read(name), write(name, value) }) come from the Mac (lib/friends.mjs) or the
// phone's Bare worker (mobile/bare/jarvis-bare).
const hex = (b) => Buffer.from(b).toString('hex')
let crypto // set by createFriends
/**
 * What may travel as "when": day and time words and numbers only (an allowlist, English and French),
 * at most 8 of them. A model fooled by a message or a page cannot put that content in "when" and
 * send it to a peer: "free? the reset code is 123456" leaves as "soon".
 */
const WHEN_WORDS = new Set(('today tonight tomorrow yesterday morning afternoon evening night noon midnight lunch dinner weekend week month next this coming at from to until after before around in on the ' +
  'monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat sun am pm ' +
  "aujourd'hui aujourdhui ce cette soir soirée demain hier matin midi après-midi apres-midi après apres avant vers dans le la les semaine mois prochain prochaine weekend week-end à a de jusqu'à " +
  'lundi mardi mercredi jeudi vendredi samedi dimanche').split(' '))
const WHEN_FORM = /^(\d{1,2}([:h]\d{2})?(h|am|pm)?|\d{4}-\d{2}-\d{2}|\d{1,2}[/.]\d{1,2})$/i
// A bare number counts only as a time ("at 8", "from 9 to 11") or a day of the month after a day word
// ("the 21"), and one date at most: "12 34 56" or a 2FA code read from an SMS never leaves.
const TIME_LEAD = new Set(['at', 'from', 'to', 'until', 'after', 'before', 'around', 'the', 'vers', 'à', 'a', 'de', "jusqu'à", 'le'])
const isDate = (x) => /^(\d{4}-\d{2}-\d{2}|\d{1,2}[/.]\d{1,2})$/.test(x)
// A real calendar date only: "1234-56-78" is digits, not a day.
const realDate = (x) => { const m = /^(20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$|^([1-9]|[12]\d|3[01])[/.]([1-9]|1[0-2])$/.exec(x); return !!m }
export const whenToken = (w) => {
  const words = String(w || '').toLowerCase().replace(/[?!,;]/g, ' ').split(/\s+/).filter(Boolean)
  let dates = 0; let times = 0
  const kept = words.filter((x, i) => {
    if (WHEN_WORDS.has(x)) return true
    if (!WHEN_FORM.test(x)) return false
    if (isDate(x)) return realDate(x) && ++dates <= 1
    if (++times > 2) return false // "from 9 to 11" at most
    if (/^\d{1,2}$/.test(x)) return Number(x) <= 31 && TIME_LEAD.has(words[i - 1])
    const t = /^(\d{1,2})(?:[:h](\d{2}))?(am|pm|h)?$/.exec(x)
    return !!t && Number(t[1]) <= 24 && (!t[2] || Number(t[2]) < 60) // 8pm, 18:30, 18h30
  })
  // Anything else in the phrase means it is not a plain time phrase: send nothing specific.
  if (!kept.length || kept.length < words.length) return kept.length && words.length - kept.length <= 1 ? kept.slice(0, 8).join(' ') : 'soon'
  return kept.slice(0, 8).join(' ')
}
// Parts of the day, in hours, for the asked "when" (English and French words whenToken keeps).
/** @type {Array<[RegExp, number, number]>} */
const PARTS = [ // afternoon before noon: "après-midi" contains "midi"
  [/(afternoon|apr[eè]s-midi)/, 12, 18], [/\b(morning|matin)\b/, 6, 12], [/\b(noon|lunch|midi)\b/, 11, 14],
  [/\b(evening|dinner|soir|soirée)\b/, 17, 23], [/\b(tonight)\b/, 17, 24], [/\b(night|nuit)\b/, 20, 24]
]
const hours = (h, m) => Number(h) + Number(m || 0) / 60
/**
 * The tool text for a friend's free/busy answer. It says outright whether the friend is free at the
 * time asked: BotPsy read "busy Thursday 18:00 to 21:00" and answered "free tomorrow evening".
 */
export function friendAnswer (name, when, answer) {
  const at = whenToken(when)
  const head = `${name}'s Jarvis answered, peer to peer:`
  // A busy answer is day words and time slots only ("Thursday 18:00 to 21:00, Friday 9:00 to 10:00"):
  // anything else from a peer is not passed to the model.
  const SLOT = '[A-Za-z]{0,10} ?\\d{1,2}:\\d{2} to \\d{1,2}:\\d{2}'
  const busy = new RegExp(`^busy (${SLOT}(?:, ${SLOT}){0,11})$`).exec(String(answer || ''))?.[1]
  if (String(answer || '') !== 'free' && !busy) return `${head} the answer could not be read.`
  if (!busy) return `${head} ${name} is free ${at}.`
  const slots = busy.replace(/(\d{1,2}:\d{2}) to (\d{1,2}:\d{2})/g, 'from $1 to $2')
  // A slot past midnight ("22:00 to 01:00") ends the next day.
  const spans = [...busy.matchAll(/(\d{1,2}):(\d{2}) to (\d{1,2}):(\d{2})/g)].map((m) => { const a = hours(m[1], m[2]); const b = hours(m[3], m[4]); return [a, b <= a ? b + 24 : b] })
  // A clock time is more precise than a part of the day ("tomorrow evening at 8pm" is 20:00). Only a
  // number with minutes or am/pm/h counts ("Friday the 21 at 3pm" is 15:00, not 21:00).
  const clock = [...at.matchAll(/(?:^|\s)(\d{1,2})(?:[:h](\d{2}))?\s*(am|pm|h)?(?=\s|$)/g)].find((c) => c[2] || c[3])
  let asked = null
  if (clock) { const n = Number(clock[1]); const h = hours(clock[3] === 'pm' ? n % 12 + 12 : clock[3] === 'am' ? n % 12 : n, clock[2]); asked = [h, h + 1] }
  asked ||= /** @type {number[]} */ (PARTS.find(([re]) => re.test(at))?.slice(1))
  if (!asked || !spans.length) return `${head} ${name} is busy ${slots}, and free the rest of the time.`
  const clash = spans.some(([a, b]) => a < asked[1] && b > asked[0])
  return clash ? `${head} ${name} is NOT free ${at}: busy ${slots}.` : `${head} ${name} is free ${at} (busy only ${slots}).`
}
// The busy slots that matter for "when": the day it names (English, French, short forms, the
// weekend), tomorrow, else today. Slots start with their day: "Thursday 18:00 to 21:00".
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const DAY_WORDS = { ...Object.fromEntries(DAY_NAMES.map((d, i) => [d, i])), ...Object.fromEntries(DAY_NAMES.map((d, i) => [d.slice(0, 3), i])), dimanche: 0, lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6 }
export function busyFor (slots, when, now = new Date()) {
  const w = String(when || '').toLowerCase()
  const today = now.getDay(); const tomorrow = (today + 1) % 7
  const named = w.split(/[^a-zà-ÿ-]+/).map((x) => DAY_WORDS[x]).find((x) => x !== undefined)
  const days = /\b(weekend|week-end)\b/.test(w) ? [6, 0] : named !== undefined ? [named] : /\b(tomorrow|demain)\b/.test(w) ? [tomorrow] : [today]
  const dayOf = (slot) => { const first = String(slot).toLowerCase().split(/\s+/)[0]; return first === 'today' || first === 'tonight' ? today : first === 'tomorrow' ? tomorrow : DAY_WORDS[first] }
  return slots.filter((s) => days.includes(dayOf(s)))
}
// ---- free time and contact sharing between friends' Jarvis -------------------------------------
// What may cross: free hours (HH:MM to HH:MM, at most 2) and one email address, after the user taps Share.
const SLOT_RE = /^\d{2}:\d{2} to \d{2}:\d{2}$/
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}$/
/** A wallet address (0x and 40 hex characters), or null. Only that format ever crosses. */
export const validWallet = (a) => (typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) ? a : null)
export const validEmail = (e) => (typeof e === 'string' && e.length <= 254 && EMAIL_RE.test(e) ? e : null)
export const validSlots = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === 'string' && SLOT_RE.test(s)).slice(0, 2) : [])
const pad = (n) => String(n).padStart(2, '0')
/**
 * Up to two free hours inside working hours (9:00 to 18:00) of the day asked, from the busy slots
 * this phone would answer with ("Friday 15:00 to 16:00"): the first free one, then the first one at
 * least three hours later. Times only, never what the busy time is.
 */
export function freeSlots (busySlots, { from = 9, to = 18 } = {}) {
  const busy = (busySlots || []).map((s) => /(\d{1,2}):(\d{2}) to (\d{1,2}):(\d{2})/.exec(String(s))).filter(Boolean)
    .map((m) => { const a = Number(m[1]) * 60 + Number(m[2]); const b = Number(m[3]) * 60 + Number(m[4]); return [a, b < a ? b + 1440 : b] })
  const free = []
  for (let h = from; h < to; h++) if (!busy.some(([a, b]) => a < (h + 1) * 60 && b > h * 60)) free.push(h)
  if (!free.length) return []
  const second = free.find((h) => h >= free[0] + 3)
  return [free[0], ...(second != null ? [second] : [])].map((h) => `${pad(h)}:00 to ${pad(h + 1)}:00`)
}
/** "10:00 to 11:00" as said: "10 to 11 am", "5 to 6 pm", "11 am to 12 pm". */
export function spokenSlot (slot) {
  const m = /^(\d{2}):(\d{2}) to (\d{2}):(\d{2})$/.exec(slot)
  if (!m) return slot
  const h12 = (h) => (h % 12) || 12
  const ap = (h) => (h < 12 || h === 24 ? 'am' : 'pm')
  const a = Number(m[1]); const b = Number(m[3])
  const t = (h, min) => `${h12(h)}${min !== '00' ? `:${min}` : ''}`
  return ap(a) === ap(b) ? `${t(a, m[2])} to ${t(b, m[4])} ${ap(b)}` : `${t(a, m[2])} ${ap(a)} to ${t(b, m[4])} ${ap(b)}`
}
// A connection's other end on the same network (a private or link-local address): "nearby".
export const isNearAddress = (host) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|fe80:|f[cd][0-9a-f]{2}:)/i.test(String(host || '').replace(/^::ffff:/, ''))

const topicOf = (secretHex) => crypto.createHash('sha256').update(`jarvis-friends:${secretHex}`).digest()
const proofOf = (secretHex, pkHex) => crypto.createHmac('sha256', Buffer.from(secretHex, 'hex')).update(pkHex).digest('hex')

/** A payment notice's fields, checked (a UserOperation or transaction hash, a test USD₮ amount), or null. */
export const validPayment = (p) => {
  const hash = typeof p?.hash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(p.hash) ? p.hash : null
  const amount = typeof p?.amount === 'string' && /^\d{1,4}(?:\.\d{1,6})?$/.test(p.amount) && Number(p.amount) > 0 && Number(p.amount) <= 1000 ? p.amount : null
  // from: the sender's own wallet address; the receiving phone checks the payment came from it.
  const from = validWallet(p?.from)
  return hash && amount && from && p.token === 'usdt' && p.net === 'sepolia' ? { hash, amount, from, token: 'usdt', net: 'sepolia' } : null
}
export function createFriends ({ name, store, deps, onPayment = /** @type {((p: object) => void) | null} */ (null), onNote = /** @type {(n: object) => void} */ (() => {}), onLog = /** @type {(e: object) => void} */ (() => {}), onAsked = /** @type {(a: object) => void} */ (() => {}), onContactRequest = /** @type {((r: object) => void) | null} */ (null), busy = /** @type {(when: string) => string[]} */ (() => []) }) {
  crypto = deps.crypto
  const { Hyperswarm, hcrypto } = deps
  // A clock that tests can replace (deps.now, deps.setTimeout, deps.clearTimeout).
  const now = deps.now || Date.now
  const later = deps.setTimeout || setTimeout
  const cancel = deps.clearTimeout || clearTimeout
  let id = store.read('identity')
  if (!id) {
    const kp = hcrypto.keyPair(); id = { publicKey: hex(kp.publicKey), secretKey: hex(kp.secretKey) }
    store.write('identity', id)
  }
  const keyPair = { publicKey: Buffer.from(id.publicKey, 'hex'), secretKey: Buffer.from(id.secretKey, 'hex') }
  let friends = store.read('friends') || []
  const save = () => store.write('friends', friends)
  const invites = new Map() // secretHex -> { at, name, timer } (waiting for the friend; name = what this user calls them)
  // An invite opens the firewall to strangers who may prove it: it closes when used, after
  // INVITE_MS unused, or when the worker stops. Expired ones are also dropped whenever checked.
  const INVITE_MS = 10 * 60e3
  // A connection from an unknown key must prove an open invite within HELLO_MS, or it is cut.
  const HELLO_MS = 5000
  const blocked = new Set() // keys removed this session: refused until the user makes a new invite
  // Strangers: at most MAX_UNVERIFIED connections at once, each with a small buffer; the "closed" log
  // line at most once per 10 s (a flood must not fill the log or the activity list).
  const MAX_UNVERIFIED = 4
  const STRANGER_BUF = 4096
  const FRIEND_BUF = 64e3
  const SILENT_MS = 15000
  // A friend away: dialed again every RETRY_MS (Hyperswarm itself waits 10 minutes after four failed
  // tries), for RETRY_FOR after launch, wake() or a new friend (every friend away), or after that
  // friend's own connection closed (that friend only, at most once an hour); then Hyperswarm's own
  // retries only, so a friend away for days costs no network every 30 s in the background.
  const RETRY_MS = 30e3
  const RETRY_FOR = 10 * 60e3
  const CLOSE_REARM_MS = 60 * 60e3
  // wake(): a connection that has received nothing PROBE_MS later is dead (the other side sends a
  // keepalive after 5 s idle). The 15 s timer runs on a clock that stops while the phone sleeps, so a
  // connection from before the lock would otherwise look alive for up to 15 s after unlock.
  const PROBE_MS = 7000
  let allUntil = 0
  const friendUntil = new Map() // publicKeyHex -> end of the window its connection closing opened
  const closeArmedAt = new Map() // publicKeyHex -> when that window was opened
  let retryTimer = null
  let stopped = false
  // suspend()/resume(): the app leaving and coming back to the screen (iOS takes back a suspended app's
  // sockets: without this the swarm stayed deaf after a lock). One at a time, in the order asked.
  let suspended = false
  let lifecycle = Promise.resolve()
  const serial = (fn) => { const p = lifecycle.then(fn, fn); lifecycle = p.catch(() => {}); return p }
  // A flush waits at most FLUSH_MS: Hyperswarm's suspend() drops its dial queue, and a flush that was
  // waiting on a dropped entry never resolves (an invite or accept tapped just before leaving hung).
  const FLUSH_MS = 10000
  const flushed = () => new Promise((resolve) => {
    const t = later(resolve, FLUSH_MS)
    Promise.resolve(swarm.flush()).catch(() => {}).then(() => { cancel(t); resolve() })
  })
  // Open connections from keys that were strangers when they connected; counted on the fly (a key that
  // became a friend on another connection no longer counts), never with a running total that can drift.
  const strangerConns = new Set()
  const unverified = () => { let n = 0; for (const c of strangerConns) if (!known(c.pk)) n++; return n }
  let closedLogAt = -Infinity
  const logClosed = () => { if (now() - closedLogAt >= 10000) { closedLogAt = now(); onLog({ kind: 'p2p', what: 'A connection without a valid invite was closed' }) } }
  const closeInvite = (secret, { used = false } = {}) => {
    const inv = invites.get(secret)
    if (!inv) return
    cancel(inv.timer); invites.delete(secret)
    // An unused invite's topic is left; a used one is now the friendship's meeting topic.
    if (!used) Promise.resolve(swarm.leave?.(topicOf(secret))).catch(() => {})
  }
  const openInvites = () => { for (const [s, inv] of invites) if (now() - inv.at >= INVITE_MS) closeInvite(s); return invites.size }
  const peers = new Map() // publicKeyHex -> { conn, send, near }
  const contactRequests = new Map() // requestId -> { pk, peerId, send, at, timer } (waiting for Share)
  const CONTACT_MS = 2 * 60e3
  // A friend's Jarvis may ask at most ASK_MAX things a minute (free/busy, free hours, notes), and a new
  // contact request only CONTACT_COOLDOWN_MS after the last one was answered: no nagging until Share.
  const ASK_MAX = 10
  const CONTACT_COOLDOWN_MS = 60e3
  const askTimes = new Map() // publicKeyHex -> times of recent asks
  const PAY_MAX = 3
  const payTimes = new Map() // publicKeyHex -> times of recent payment notices
  const lastContact = new Map() // publicKeyHex -> when its last contact request ended
  // Asks in the last minute from this friend (bounded: never more than 3 x ASK_MAX + 1 kept).
  const asksLastMinute = (pk) => {
    const t = now(); const recent = (askTimes.get(pk) || []).filter((x) => t - x < 60e3)
    if (recent.length <= 3 * ASK_MAX) recent.push(t)
    askTimes.set(pk, recent)
    return recent.length
  }
  // The user's answer to a share request: the value (Share) or null (Don't share, or expired).
  // An email for contact_request, a wallet address for wallet_address, each checked here.
  // none: this phone has nothing to share (no wallet), said at once instead of a silent no.
  const answerContact = (requestId, value, { none = false } = {}) => {
    const r = contactRequests.get(requestId)
    if (!r) return false
    cancel(r.timer); contactRequests.delete(requestId)
    lastContact.set(r.pk, now())
    const wallet = r.intent === 'wallet_address'
    const v = wallet ? validWallet(value) : validEmail(value)
    const reply = { type: 'answer', id: r.peerId, intent: r.intent || 'contact_request', shared: !!v, ...(v ? (wallet ? { address: v } : { email: v }) : {}), ...(!v && wallet && none ? { none: true } : {}) }
    if (known(r.pk)) (peers.get(r.pk)?.send || r.send)(reply)
    return !!v
  }
  const waiting = new Map() // request id -> resolve

  const known = (pkHex) => friends.some((f) => f.publicKey === pkHex)
  // Strangers are refused before any data is exchanged; while an invite is open, the newcomer may
  // connect once to prove it holds the invite's secret.
  const swarm = new Hyperswarm({
    keyPair,
    firewall: (remote) => {
      const k = hex(remote)
      if (blocked.has(k) || known(k)) return blocked.has(k)
      if (openInvites() === 0) return true
      // Too many strangers right now: refused, but not banned for the session (Hyperswarm bans a key
      // our firewall refuses), or four silent strangers could lock the real friend out.
      if (unverified() >= MAX_UNVERIFIED) { Promise.resolve().then(() => swarm.peers?.get?.(k)?.ban?.(false)).catch(() => {}); return true }
      return false
    }
  })

  swarm.on('connection', (conn, info) => {
    const pk = hex(conn.remotePublicKey)
    let buf = ''
    let dead = false
    // Every Jarvis sends a keepalive after 5 s without writing (Hyperswarm's default), so a connection
    // silent for SILENT_MS is dead: the other phone relaunched, slept or changed network. It is closed
    // then (the friend shows offline and Hyperswarm dials again) instead of staying "online" for up to
    // a minute while asks wait 8 s on it for nothing.
    try { conn.setTimeout?.(SILENT_MS) } catch {}
    const send = (msg) => conn.write(JSON.stringify(msg) + '\n')
    const near = isNearAddress(conn.rawStream?.remoteHost)
    const stranger = !known(pk)
    const entry = { pk }
    if (stranger) strangerConns.add(entry)
    const settle = () => { strangerConns.delete(entry) }
    const kill = () => { if (dead) return; dead = true; settle(); try { conn.destroy?.() } catch {} }
    conn.on('data', (d) => {
      if (dead) return
      buf += d.toString()
      // A stranger gets one short line (its hello); a friend a bounded one.
      if (buf.length > (known(pk) ? FRIEND_BUF : STRANGER_BUF)) { if (!known(pk)) logClosed(); kill(); return }
      let i
      while (!dead && (i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        const wasFriend = known(pk)
        try { handle(pk, JSON.parse(line), send, conn, kill, near) } catch (e) { if (wasFriend) onLog({ kind: 'p2p-error', what: String(e.message).slice(0, 120) }) }
        // A stranger's first line must have made it a friend (a valid hello with a proof), or it is cut.
        if (!wasFriend && !known(pk)) { logClosed(); kill() } else if (!wasFriend) settle()
      }
    })
    conn.on('error', () => {})
    // A stranger (let in only because an invite is open) proves it in its hello or is cut. Nothing is
    // kept about it, and the log says nothing about who it was.
    const deadline = stranger ? later(() => { if (!known(pk)) { logClosed(); kill() } }, HELLO_MS) : null
    conn.on('close', () => { dead = true; settle(); cancel(deadline); if (peers.get(pk)?.conn === conn) { peers.delete(pk); if (!suspended) keepTrying(pk) } })
    if (known(pk)) { peers.set(pk, { conn, send, near }); onLog({ kind: 'p2p', what: `Connected to ${friendName(pk)}'s Jarvis` }) }
    // A newcomer on an invite topic introduces itself with the proof.
    // iproofs: this Jarvis proves it holds the secrets of its own open invites, so a friend who
    // accepted one of them can keep that topic (and a crafted code naming us cannot be kept).
    send({ type: 'hello', name, publicKey: id.publicKey, proofs: pendingAccepts.map((s) => proofOf(s, id.publicKey)), iproofs: [...invites.keys()].map((s) => proofOf(s, id.publicKey)) })
  })

  // A name nobody else has: "Sarah", then "Sarah 2".
  const localName = (mine, theirs) => {
    const base = String(mine || theirs || 'Friend').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 40) || 'Friend'
    let n = base; let i = 2
    while (friends.some((f) => f.name.toLowerCase() === n.toLowerCase())) n = `${base} ${i++}`
    return n
  }
  const pendingAccepts = [] // secrets of invites this Jarvis accepted, to prove on first contact
  const friendName = (pk) => friends.find((f) => f.publicKey === pk)?.name || pk.slice(0, 8)

  function handle (pk, msg, send, conn = null, kill = null, near = false) {
    if (msg.type === 'hello') {
      // A friend already known who uses a new invite (they lost their list but kept their key): the
      // invite is closed (left open, the firewall kept letting strangers try for the whole session) and
      // its topic is added, never put in place of the old one: two phones that disagree on a single
      // topic would never meet again. The secret is this Jarvis's own, so the topic is safe to keep.
      if (known(pk)) {
        openInvites()
        const again = [...invites.keys()].find((s) => (msg.proofs || []).includes(proofOf(s, pk)))
        if (again && msg.publicKey === pk) {
          closeInvite(again, { used: true })
          const f = friends.find((x) => x.publicKey === pk)
          f.topics = [...new Set([...(f.topics || [f.topic]), hex(topicOf(again))])]; save()
          onLog({ kind: 'p2p', what: `${friendName(pk)}'s Jarvis paired again` })
        }
        // The other side of it: we accepted a new invite from this known friend, and they prove they
        // made it. Its topic is kept with the old ones, so both phones share it after a restart.
        const theirs = pendingAccepts.find((s) => (msg.iproofs || []).includes(proofOf(s, pk)))
        if (theirs && msg.publicKey === pk) {
          const f = friends.find((x) => x.publicKey === pk)
          const t = hex(topicOf(theirs))
          if (!(f.topics || [f.topic]).includes(t)) { f.topics = [...new Set([...(f.topics || [f.topic]), t])]; save() }
        }
      }
      if (!known(pk)) {
        // Only an open invite's holder gets in: the proof is an HMAC of its key with the secret.
        openInvites() // expired invites prove nothing
        const secret = [...invites.keys()].find((s) => (msg.proofs || []).includes(proofOf(s, pk)))
        if (!secret || msg.publicKey !== pk || blocked.has(pk)) { logClosed(); (kill || (() => conn?.destroy?.()))(); return }
        const inv = invites.get(secret)
        closeInvite(secret, { used: true })
        // The name is the one this user gave when inviting; the peer's own name is only kept as info,
        // so a peer calling itself "Mom" cannot answer for Mom.
        friends.push({ name: localName(inv?.name, msg.name), theirName: String(msg.name || '').slice(0, 40), publicKey: pk, topic: hex(topicOf(secret)), added: new Date().toISOString() })
        dial(pk)
        save()
        onLog({ kind: 'p2p', what: `${msg.name}'s Jarvis is now a friend` })
      }
      { const f = friends.find((x) => x.publicKey === pk); if (f && f.met === false) { f.met = true; save() } }
      // The connection itself is kept: with conn null, the close handler never matched and a friend
      // who left stayed online (asks then waited 8 s on a dead connection).
      peers.set(pk, { conn, send, near })
      // Our hello went out when the connection opened, maybe before we accepted this friend's new
      // invite: answer theirs once with our proofs, so their invite closes. A reply is never answered.
      if (!msg.reply && pendingAccepts.length) send({ type: 'hello', reply: true, name, publicKey: id.publicKey, proofs: pendingAccepts.map((s) => proofOf(s, id.publicKey)), iproofs: [...invites.keys()].map((s) => proofOf(s, id.publicKey)) })
      return
    }
    if (!known(pk)) return
    // Too many questions from one friend in a minute: refused without a word (and no chat line).
    if (msg.type === 'ask') {
      const n = asksLastMinute(pk)
      // Far past the limit: the connection is cut (the friend's Jarvis reconnects later).
      if (n > 3 * ASK_MAX) { (kill || (() => conn?.destroy?.()))(); return }
      if (n > ASK_MAX) { send({ type: 'answer', id: msg.id, intent: msg.intent, refused: true }); return }
    }
    if (msg.type === 'ask' && msg.intent === 'free_busy') {
      const when = whenToken(msg.when)
      const slots = busy(when)
      const answer = slots.length ? `busy ${slots.join(', ')}` : 'free'
      onLog({ kind: 'p2p', what: `${friendName(pk)}'s Jarvis asked if you are free ${when}: answered ${answer}` })
      // For the asked user's chat: this user's own name for the friend, never the peer's.
      onAsked({ from: friendName(pk), when, answer })
      send({ type: 'answer', id: msg.id, intent: 'free_busy', when, answer })
    } else if (msg.type === 'ask' && msg.intent === 'free_slots') {
      // When is this user free: up to two free hours of the day asked, times only.
      const when = whenToken(msg.when)
      // Today: only hours still to come. A "when" with no day word means today.
      const t = new Date(now())
      // Today: no day word, or this weekday's name (not "next ...").
      const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
      const named = DAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(when))
      const today = named >= 0 ? named === t.getDay() && !/\bnext\b/.test(when) : !/\b(tomorrow|demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/.test(when)
      const slots = freeSlots(busy(when), { from: today ? Math.max(9, t.getHours() + 1) : 9 })
      onAsked({ from: friendName(pk), when, kind: 'slots', shared: slots })
      send({ type: 'answer', id: msg.id, intent: 'free_slots', when, slots })
    } else if (msg.type === 'ask' && msg.intent === 'contact_request') {
      // A friend asks for this user's email (to send an invitation). Nothing leaves without the user's
      // tap on Share; one open request per friend; it expires after CONTACT_MS.
      // A Jarvis with no Share card (the Mac today) says no at once instead of letting the friend wait.
      if (!onContactRequest || msg.field !== 'email' || [...contactRequests.values()].some((r) => r.pk === pk) || now() - (lastContact.get(pk) ?? -Infinity) < CONTACT_COOLDOWN_MS) { send({ type: 'answer', id: msg.id, intent: 'contact_request', shared: false }); return }
      const requestId = crypto.randomUUID()
      const r = { pk, peerId: String(msg.id || '').slice(0, 64), send, at: now() }
      r.timer = later(() => answerContact(requestId, null), CONTACT_MS)
      contactRequests.set(requestId, r)
      onContactRequest({ requestId, from: friendName(pk), field: 'email', expiresAt: r.at + CONTACT_MS })
    } else if (msg.type === 'ask' && msg.intent === 'wallet_address') {
      // A friend wants to send this user USD₮ and asks for the wallet address: the same rules as an
      // email (a Share card, nothing without the tap, one open per friend, 2 minutes, a minute's pause).
      // No card possible here (the Mac): a plain no. A card already open, or one answered less than a
      // minute ago: "wait a minute", so the sender is not told the friend declined.
      if (!onContactRequest) { send({ type: 'answer', id: msg.id, intent: 'wallet_address', shared: false }); return }
      if ([...contactRequests.values()].some((r) => r.pk === pk) || now() - (lastContact.get(pk) ?? -Infinity) < CONTACT_COOLDOWN_MS) { send({ type: 'answer', id: msg.id, intent: 'wallet_address', shared: false, refused: true }); return }
      const requestId = crypto.randomUUID()
      const r = { pk, peerId: String(msg.id || '').slice(0, 64), send, at: now(), intent: 'wallet_address' }
      r.timer = later(() => answerContact(requestId, null), CONTACT_MS)
      contactRequests.set(requestId, r)
      onContactRequest({ requestId, from: friendName(pk), field: 'wallet', expiresAt: r.at + CONTACT_MS })
    } else if (msg.type === 'ask' && msg.intent === 'payment_sent') {
      // A friend's Jarvis says it sent this user test USD₮: the hash, the amount, the token, the network,
      // nothing else. The app shows "checking" and says "received" only once the chain shows it.
      // At most PAY_MAX notices a minute from one friend (each one makes this phone ask the network).
      const p = validPayment(msg)
      const n = (payTimes.get(pk) || []).filter((x) => now() - x < 60e3)
      if (!p || !onPayment || n.length >= PAY_MAX) { send({ type: 'answer', id: msg.id, intent: 'payment_sent', answer: 'refused' }); return }
      payTimes.set(pk, [...n, now()])
      // from: this phone's own name for the friend; wallet: the address the payment must come from.
      onPayment({ hash: p.hash, amount: p.amount, token: p.token, net: p.net, wallet: p.from, from: friendName(pk), publicKey: pk })
      send({ type: 'answer', id: msg.id, intent: 'payment_sent', answer: 'delivered' })
    } else if (msg.type === 'ask' && msg.intent === 'note') {
      onNote({ from: friendName(pk), text: String(msg.text || '').slice(0, 500) })
      send({ type: 'answer', id: msg.id, intent: 'note', answer: 'delivered' })
    } else if (msg.type === 'answer') {
      // Only the friend who was asked can answer (the id is also unguessable).
      const w = waiting.get(msg.id)
      if (w && w.pk === pk) { waiting.delete(msg.id); w.resolve(msg) }
    }
  }

  // Each friend is reached two ways at once: the shared topic (both Jarvis announce and look it up on
  // the DHT) and a direct dial of the friend's public key (joinPeer: looked up by key, retried by
  // Hyperswarm with backoff while the friend is away). The dial is what makes a relaunch quick: the
  // side that stayed up keeps trying the key, and topic announces can take a refresh cycle to show.
  const dial = (pkHex) => { try { swarm.joinPeer?.(Buffer.from(pkHex, 'hex')) } catch {} }
  async function joinAll () {
    for (const f of friends) {
      for (const t of f.topics || [f.topic]) swarm.join(Buffer.from(t, 'hex'), { server: true, client: true })
      dial(f.publicKey)
    }
    await swarm.flush().catch(() => {})
  }
  // Friends not connected: their topics are looked up again and their keys dialed again.
  const redialAway = (only = /** @type {(pk: string) => boolean} */ (() => true)) => {
    const away = friends.filter((f) => !peers.has(f.publicKey) && !blocked.has(f.publicKey) && only(f.publicKey))
    for (const f of away) {
      // refresh() is async: it rejects when the topic is being left (an unhandled rejection in the worker).
      for (const t of f.topics || [f.topic]) { try { Promise.resolve(swarm.status?.(Buffer.from(t, 'hex'))?.refresh?.({ client: true, server: true })).catch(() => {}) } catch {} }
      dial(f.publicKey)
    }
    return away.length
  }
  const inWindow = (pk) => now() < Math.max(allUntil, friendUntil.get(pk) || 0)
  const tick = () => {
    retryTimer = null
    if (stopped || suspended) return
    for (const [pk, t] of friendUntil) if (now() >= t) friendUntil.delete(pk)
    if (now() >= allUntil && !friendUntil.size) return
    redialAway(inWindow)
    retryTimer = later(tick, RETRY_MS); retryTimer?.unref?.()
  }
  // closed: that friend's connection closed. Its window opens at most once an hour: a friend who
  // connects and leaves again and again (on purpose, or a flaky network) cannot keep the 30 s loop
  // going for ever. Launch, wake() (the user came back) and accept() open one for every friend.
  function keepTrying (closed = null) {
    if (stopped || suspended) return
    if (closed) {
      if (now() - (closeArmedAt.get(closed) ?? -Infinity) < CLOSE_REARM_MS) return
      closeArmedAt.set(closed, now()); friendUntil.set(closed, now() + RETRY_FOR)
    } else allUntil = Math.max(allUntil, now() + RETRY_FOR)
    if (!retryTimer) { retryTimer = later(tick, RETRY_MS); retryTimer?.unref?.() }
  }
  joinAll()
  keepTrying()

  return {
    name,
    publicKey: id.publicKey,
    list: () => friends.map((f) => ({ name: f.name, theirName: f.theirName || null, online: peers.has(f.publicKey), near: !!peers.get(f.publicKey)?.near, publicKey: f.publicKey, met: f.met !== false })),
    /** The user tapped Share (email) or Don't share (null) on a friend's contact request. */
    respondContact: (requestId, value, opts) => answerContact(requestId, value, opts),
    /** Renames a friend on this side only (what this user calls them). The name stays unique. */
    renameFriend (publicKey, newName) {
      const f = friends.find((x) => x.publicKey === publicKey)
      if (!f) return null
      const others = friends.filter((x) => x !== f)
      const base = String(newName || '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 40)
      if (!base) return null
      let n = base; let i = 2
      while (others.some((x) => x.name.toLowerCase() === n.toLowerCase())) n = `${base} ${i++}`
      f.name = n; save()
      return n
    },
    /** How many invites are still open (an invite closes once used, or after 10 minutes unused). */
    openInvites,
    /**
     * Removes a friend: the entry, its meeting topics, any open connection. Its key is refused at once
     * (also while an invite is open) until this user makes a new invite.
     */
    async removeFriend (publicKey) {
      const f = friends.find((x) => x.publicKey === publicKey)
      if (!f) return false
      friends = friends.filter((x) => x.publicKey !== publicKey); save()
      blocked.add(publicKey)
      friendUntil.delete(publicKey); closeArmedAt.delete(publicKey)
      for (const [id, r] of contactRequests) if (r.pk === publicKey) { cancel(r.timer); contactRequests.delete(id) }
      // Every open invite closes too: one made before (maybe for this friend) must not let them back.
      for (const s of [...invites.keys()]) closeInvite(s)
      const p = peers.get(publicKey); peers.delete(publicKey)
      try { p?.conn?.destroy?.() } catch {}
      for (const t of f.topics || [f.topic]) await Promise.resolve(swarm.leave?.(Buffer.from(t, 'hex'))).catch(() => {})
      try { swarm.leavePeer?.(Buffer.from(publicKey, 'hex')) } catch {}
      onLog({ kind: 'p2p', what: 'A friend was removed' })
      return true
    },
    // Exact name, or the first word of a name only when exactly one friend has it ("Sarah" for "Sarah Lee").
    find: (q) => {
      const n = String(q).toLowerCase().trim()
      const exact = friends.find((f) => f.name.toLowerCase() === n)
      if (exact) return exact
      const first = friends.filter((f) => f.name.toLowerCase().split(' ')[0] === n)
      return first.length === 1 ? first[0] : undefined
    },
    /** A code to give a friend once (QR, message). It opens the door for that one friend. */
    async invite (forName = null) {
      const secret = crypto.randomBytes(32).toString('hex')
      blocked.clear() // a new invite is the user choosing to let someone in again
      // Hyperswarm bans a key it refused for the rest of the session and then skips our firewall: lift
      // those bans, our firewall decides again (a removed friend can be added back with this invite).
      for (const p of swarm.peers?.values?.() || []) if (p.banned) p.ban?.(false)
      invites.set(secret, { at: now(), name: forName, timer: later(() => closeInvite(secret), INVITE_MS) })
      swarm.join(topicOf(secret), { server: true, client: true })
      await flushed()
      return `jarvis1:${Buffer.from(JSON.stringify({ s: secret, k: id.publicKey, n: name })).toString('base64url')}`
    },
    async accept (code, myName = null) {
      const m = /^jarvis1:([\w-]+)$/.exec(String(code).trim())
      if (!m) throw new Error('Not a Jarvis invite')
      const { s, k, n } = JSON.parse(Buffer.from(m[1], 'base64url').toString())
      // The secret and the key are 32-byte hex: anything else (a number, an object) would throw later
      // inside every new connection's handler.
      if (typeof s !== 'string' || typeof k !== 'string' || !/^[0-9a-f]{64}$/.test(s) || !/^[0-9a-f]{64}$/.test(k)) throw new Error('Not a Jarvis invite')
      // A code naming a friend already known changes nothing saved: its topic is joined for this
      // session only, so a crafted code (a friend's key with someone else's secret) cannot move or cut
      // that friendship. The friend gets the proof now if already connected (hello goes out only when
      // a connection opens), so their invite closes.
      // met: false until their Jarvis says hello: the code may have expired on their side (it lasts
      // 10 minutes), and the app then shows "not met yet" instead of a friend that is only offline.
      if (!known(k)) { friends.push({ name: localName(myName, n), theirName: String(n || '').slice(0, 40), publicKey: k, topic: hex(topicOf(s)), added: new Date().toISOString(), met: false }); save() }
      // The user chose this friend: a removal earlier in the session no longer applies, and the
      // swarm's ban on that key (from our firewall refusing it) is lifted.
      blocked.delete(k); swarm.peers?.get?.(k)?.ban?.(false)
      if (known(k)) { dial(k); keepTrying() }
      pendingAccepts.push(s)
      // Only the last few: every proof rides in each hello, and a hello must stay under the 4 KB a
      // stranger may send.
      if (pendingAccepts.length > 8) pendingAccepts.splice(0, pendingAccepts.length - 8)
      peers.get(k)?.send({ type: 'hello', name, publicKey: id.publicKey, proofs: [proofOf(s, id.publicKey)], iproofs: [...invites.keys()].map((x) => proofOf(x, id.publicKey)) })
      swarm.join(topicOf(s), { server: true, client: true })
      await flushed()
      return friends.find((f) => f.publicKey === k)?.name || n
    },
    /** Ask a friend's Jarvis something typed; resolves with its answer or null after `ms`. */
    async ask (friend, intent, payload = {}, ms = 8000) {
      const f = this.find(friend)
      if (!f) return { error: `No friend called ${friend}` }
      const peer = peers.get(f.publicKey)
      if (!peer) return { error: `${f.name}'s Jarvis is not reachable right now`, name: f.name }
      const reqId = crypto.randomUUID()
      const answer = new Promise((resolve) => {
        const t = later(() => { waiting.delete(reqId); resolve(null) }, ms)
        waiting.set(reqId, { pk: f.publicKey, resolve: (a) => { cancel(t); resolve(a) } })
      })
      peer.send({ type: 'ask', id: reqId, intent, ...payload })
      const a = await answer
      // Only the typed answer crosses over: the name and any error are ours, never the peer's text.
      // "when" as the friend's Jarvis understood it, filtered again here (day and time words only).
      if (!a) return { error: `${f.name}'s Jarvis did not answer`, name: f.name }
      if (a.refused === true) return { error: `${f.name}'s Jarvis asked to wait a minute`, name: f.name }
      // Only typed, checked fields cross: times for free_slots, one valid email for contact_request.
      if (intent === 'free_slots') return { name: f.name, slots: validSlots(a.slots), ...(typeof a.when === 'string' ? { when: whenToken(a.when) } : {}) }
      if (intent === 'contact_request') return { name: f.name, email: a.shared === true ? validEmail(a.email) : null }
      if (intent === 'wallet_address') return { name: f.name, address: a.shared === true ? validWallet(a.address) : null, none: a.none === true }
      return { name: f.name, answer: typeof a.answer === 'string' ? a.answer.slice(0, 600) : null, ...(typeof a.when === 'string' ? { when: whenToken(a.when) } : {}) }
    },
    /**
     * The app came back to the screen: look the topics up again and redial friends who are not
     * connected (a phone asleep for a while may have lost its connections without noticing).
     * Returns how many friends were offline.
     */
    wake () {
      if (suspended) return 0
      keepTrying()
      for (const [pk, p] of peers) {
        const read = p.conn?.rawBytesRead
        if (typeof read !== 'number') continue
        const t = later(() => { if (peers.get(pk)?.conn === p.conn && p.conn.rawBytesRead === read) { try { p.conn.destroy?.() } catch {} dial(pk) } }, PROBE_MS)
        t?.unref?.()
      }
      return redialAway()
    },
    /**
     * The app leaves the screen: every connection closes, the DHT and its socket stop (friends show
     * offline). Resolves with how long it took ({ ms }), `already` when it was suspended.
     */
    suspend: () => serial(async () => {
      if (stopped || suspended) return { ms: 0, already: true }
      const t0 = now()
      suspended = true
      cancel(retryTimer); retryTimer = null
      const queue = swarm._queue
      try { await swarm.suspend?.() } catch {}
      // Hyperswarm's suspend() starts a new, empty dial queue but leaves the dropped peers marked
      // queued (and waiting): joinPeer then skipped them for the rest of the session. Only when the
      // queue really was replaced (a suspend that failed or returned early left the peers in it, and a
      // second entry for one of them broke the queue for the session).
      if (queue && swarm._queue !== queue) for (const p of swarm.peers?.values?.() || []) { p.queued = false; p.waiting = false }
      return { ms: now() - t0 }
    }),
    /** Back on screen: the socket is bound again, topics announced, friends dialed now and every 30 s. */
    resume: () => serial(async () => {
      if (stopped || !suspended) return { ms: 0, already: true }
      const t0 = now()
      try { await swarm.resume?.() } catch {}
      suspended = false
      keepTrying()
      redialAway()
      return { ms: now() - t0 }
    }),
    isSuspended: () => suspended,
    destroy: () => { stopped = true; cancel(retryTimer); retryTimer = null; for (const s of [...invites.keys()]) closeInvite(s); for (const id of [...contactRequests.keys()]) answerContact(id, null); return swarm.destroy() }
  }
}
