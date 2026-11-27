// Jarvis, a fully local voice assistant on the Mac. http://127.0.0.1:3112
// TranscribePsy hears, BotPsy picks and calls tools, VisionPsy reads the screen and photos,
// Supertonic speaks. Every model runs on this Mac. Sending a message is simulated unless "Really
// send" is switched on, and always waits for the user's yes.
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import QRCode from 'qrcode'
import { ensureCert, lanAddresses } from './lib/certs.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPipeline, langOf, sentences } from './lib/pipeline.mjs'
import { wake } from './lib/wake.mjs'
import { runTurn } from './lib/agent.mjs'
import { fastpath, fastAnswer } from './core/fastpath.mjs'
import { busyFor } from './core/friends.mjs'
import { createToolbox, perform, openUrlOnMac, placeName, warmLocation } from './tools/index.mjs'
import { here, locationStatus } from './tools/route.mjs'
import { createMailAccount, lookup as mailLookup } from './lib/mail/account.mjs'
import { access } from './tools/mac-stores.mjs'
import * as mock from './tools/mock.mjs'
import { BRAIN, WRITERS, EARS, VOICE } from './lib/models.mjs'
import { createFriends } from './lib/friends.mjs'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const OUT = process.env.JARVIS_OUT ? path.resolve(DIR, process.env.JARVIS_OUT) : path.join(DIR, 'out')
const PORT = Number(process.env.PORT || 3112)
const HOST = '127.0.0.1'
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`])
const MAX_BODY = 12 * 1024 * 1024
const TURN_TIMEOUT_MS = 45000
const PANES = {
  disk: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  automation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  location: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices'
}
// Pressing Send in WhatsApp needs Accessibility; only the Mac app can check it (and ask for it).
const canControlApps = (ask) => globalThis.__jarvisApp?.canControlApps?.(ask) ?? true
fs.mkdirSync(path.join(OUT, 'photos'), { recursive: true })
// The last known position, kept across restarts: a restart never asks macOS again.
const LOCATION_FILE = path.join(OUT, 'location.json')
function rememberLocation (l) {
  mem.location = { lat: l.lat, lon: l.lon }; mem.locationAt = Date.now(); mem.place = null
  try { fs.writeFileSync(LOCATION_FILE, JSON.stringify({ ...mem.location, at: mem.locationAt }), { mode: 0o600 }) } catch {}
}
// The email account (IMAP and SMTP with an app password), when one is connected in Settings.
const mail = createMailAccount({ dir: OUT, encrypt: globalThis.__jarvisApp?.encrypt, decrypt: globalThis.__jarvisApp?.decrypt })
// Route maps drawn by the Apple Maps helper; only the latest 20 are kept.
const MAPS = path.join(OUT, 'maps')
fs.mkdirSync(MAPS, { recursive: true })
function pruneMaps () {
  const files = fs.readdirSync(MAPS).filter((f) => /^route-\d+\.png$/.test(f)).sort()
  for (const f of files.slice(0, -20)) fs.rmSync(path.join(MAPS, f), { force: true })
}

const sdk = await import('@qvac/sdk')
const pipeline = createPipeline(sdk)
const toolbox = createToolbox()

// ---- settings and memory ---------------------------------------------------------------------------
const SETTINGS_FILE = path.join(OUT, 'settings.json')
const settings = Object.assign({ testData: false, realSend: false, homeCity: '', phone: false, writer: '4b' }, readJson(SETTINGS_FILE) || {})
// A writer removed since (the 9B, 2026-11-17) falls back to the 4B.
if (!Object.hasOwn(WRITERS, settings.writer)) settings.writer = '4b'
function readJson (f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
function saveSettings () { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2)) }

const mem = { history: [], prevTools: [], pending: null, photo: null, location: null, place: null, busy: null, inbox: [] }
try { const l = JSON.parse(fs.readFileSync(LOCATION_FILE, 'utf8')); if (Number.isFinite(l.lat) && Number.isFinite(l.lon)) { mem.location = { lat: l.lat, lon: l.lon }; mem.locationAt = l.at || 0 } } catch {}
const audit = []
const AUDIT_FILE = path.join(OUT, 'audit.jsonl')
// On disk, audit.jsonl keeps what happened (event, tool names, timings, errors), never what was
// said, replies, names, message bodies or wallet data. JARVIS_LOG_CONTENT=1 (debug, off by default)
// writes everything. The on-screen activity lives in memory only and still shows the words.
// Same rule as the phone (mobile/src/logcontent.js).
const LOG_CONTENT = process.env.JARVIS_LOG_CONTENT === '1'
const DISK_KEYS = new Set(['at', 'kind', 'tool', 'tools', 'tier', 'ms', 'tokens', 'error', 'simulated'])
const forDisk = (e) => LOG_CONTENT ? e : Object.fromEntries(Object.entries(e).filter(([k]) => DISK_KEYS.has(k)))
// A file written before this rule (or in debug) loses its content at the next normal start.
if (!LOG_CONTENT && fs.existsSync(AUDIT_FILE)) {
  try {
    const lines = fs.readFileSync(AUDIT_FILE, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.stringify(forDisk(JSON.parse(l))) } catch { return null } }).filter(Boolean)
    fs.writeFileSync(AUDIT_FILE, lines.length ? lines.join('\n') + '\n' : '', { mode: 0o600 })
  } catch {}
}
function log (entry) {
  const e = { at: new Date().toISOString(), ...entry }
  audit.push(e); if (audit.length > 200) audit.shift()
  fs.appendFile(AUDIT_FILE, JSON.stringify(forDisk(e)) + '\n', { mode: 0o600 }, () => {})
}

// Friends' agents (peer to peer). This Jarvis answers a friend's typed questions by code: when you
// are busy comes from JARVIS_BUSY ("Saturday 18:00 to 19:00; Sunday 10:00 to 12:00") for now.
// The user's name: set for a demo, else the Mac account's full name ("Thomas Blanc" gives Thomas).
const fullName = (() => { try { return execFileSync('id', ['-F'], { encoding: 'utf8' }).trim() } catch { return '' } })()
const MY_NAME = process.env.JARVIS_NAME || fullName.split(/\s+/)[0] || 'Me'
const BUSY = String(process.env.JARVIS_BUSY || '').split(';').map((x) => x.trim()).filter(Boolean)
const friends = createFriends({
  dir: path.join(OUT, 'p2p'),
  name: MY_NAME,
  onLog: (e) => log(e),
  onNote: (n) => { mem.inbox.push({ at: new Date().toISOString(), ...n }); log({ kind: 'p2p', what: `Note from ${n.from}'s Jarvis: ${n.text}` }) },
  busy: (when) => busyFor(BUSY, when)
})

class UserError extends Error {}

// ---- one request -----------------------------------------------------------------------------------
// Every open Jarvis page sees every conversation, wherever it was started (the Mac window, the
// phone, a test script): each request's events are copied to the other pages, voice excluded.
const watchers = new Map() // response -> client id
function broadcast (from, ev) {
  if (ev.t === 'audio') return
  const line = `data: ${JSON.stringify(ev)}\n\n`
  for (const [w, id] of watchers) if (!from || id !== from) w.write(line)
}

async function turn (req, res, body) {
  res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' })
  let gone = false
  res.on('close', () => { if (!res.writableEnded) gone = true }) // the page went away mid-answer
  const from = typeof body.client === 'string' ? body.client.slice(0, 64) : null
  const emit = (ev) => { if (!gone) res.write(JSON.stringify(ev) + '\n'); broadcast(from, ev) }
  const later = [] // pictures that arrive after the answer (route maps); the request ends when they are in
  const t0 = performance.now()
  const timings = {}
  const mine = { requestIds: [], stopped: false }
  const stopped = () => gone || mine.stopped
  try {
    if (mem.busy) throw new UserError('Still answering the last request')
    mem.busy = mine
    // A request that is still running after this long is cut, so one stuck call never blocks Jarvis.
    const watchdog = setTimeout(() => { mine.stopped = true; for (const id of mine.requestIds) sdk.cancel({ requestId: id }).catch(() => {}) }, TURN_TIMEOUT_MS)
    res.on('close', () => clearTimeout(watchdog))
    if (body.location && Number.isFinite(body.location.lat) && Number.isFinite(body.location.lon) && (!mem.location || body.location.lat !== mem.location.lat || body.location.lon !== mem.location.lon)) rememberLocation(body.location)

    // 1. Ears
    let text = typeof body.text === 'string' ? body.text.trim().slice(0, 500) : ''
    if (body.audio) {
      const heard = await pipeline.hear(Buffer.from(String(body.audio), 'base64'))
      timings.ears = heard.ms
      text = heard.text
    }
    const heardRaw = text
    // 2. Wake word: in live mode, a sentence counts only if it starts with "Jarvis" (or right after it).
    // Awake, the name is still taken off ("Jarvis, yes" is a yes). What was heard without the name is
    // never logged nor shown elsewhere: it is whatever is said in the room.
    if (body.live) {
      const w = wake(text)
      if (!body.awake) {
        console.log(`  heard ${text.split(/\s+/).filter(Boolean).length} words -> ${w.wake ? 'wake' : 'ignored'}`)
        if (!w.wake) { if (!gone) res.write(JSON.stringify({ t: 'ignored', ms: timings.ears }) + '\n'); return }
      }
      if (w.wake) text = w.rest
      if (!text) return emit({ t: 'awake', ms: timings.ears })
      if (!body.awake && (!text || text.split(/\s+/).length < 2 && !fastpath(text, { pending: !!mem.pending }))) return emit({ t: 'awake', ms: timings.ears })
    }
    // A request cut by a pause ("send a message to Sarah ... saying I'm late"): the first half was
    // stopped by the second; join them.
    if (mem.carry && Date.now() - mem.carry.at < 8000 && !mem.pending && !fastpath(text)) text = `${mem.carry.text} ${text}`
    mem.carry = null
    if (!text) throw new UserError('Nothing was heard')
    // A tap on Allow or Deny is not a message: the card already shows the decision.
    if (!body.button) emit({ t: 'heard', text, ms: timings.ears ?? null })

    // 3. Fast path: yes / no to a waiting action, stop, time, date
    // Heard without "Jarvis" in front: only a clear yes sends. "Jarvis, okay" is clear enough.
    const spoken = !!body.live && !(body.awake && /^\W*(hey |ok |okay )?jarvis\b/i.test(heardRaw))
    const fp = fastpath(text, { pending: !!mem.pending && (!spoken || Date.now() - mem.pending.at < 60_000), spoken })
    let reply; let pending = null
    const voice = voiceOut(emit, timings, t0, stopped, langOf(text))
    let streamed = false
    let fromContent = {} // { fromContent, people } of this turn, kept on its history entry
    if (fp?.kind === 'stop') { mem.pending = null; return emit({ t: 'stop' }) }
    // An unclear yes, or a yes after a minute: the card stays, Jarvis says how to confirm.
    const late = mem.pending && spoken && Date.now() - mem.pending.at >= 60_000 && fastpath(text, { pending: true })?.kind === 'yes'
    if (fp?.kind === 'unclear' || late) {
      reply = langOf(text) === 'fr' ? 'Dis « oui, envoie » ou touche Autoriser.' : 'Say "yes, send it", or tap Allow.'
      emit({ t: 'reply', text: reply, pending: null, keep: true }); voice.all(reply, langOf(reply)); await voice.done(); return emit({ t: 'done', timings: round(timings) })
    }
    if (fp && (fp.kind === 'yes' || fp.kind === 'no')) {
      reply = await resolvePending(fp.kind === 'yes', emit)
    } else if (fp) {
      reply = fastAnswer(fp.kind)
    } else {
      if (mem.pending) { log({ kind: 'cancelled', what: mem.pending.action.summary, why: 'new request' }); mem.pending = null }
      // 4. Brain and tools
      const ctx = toolCtx()
      ctx.later = later
      ctx.onRequest = (id) => mine.requestIds.push(id)
      ctx.stopped = stopped
      if (!settings.testData && mem.location && !mem.place && !mem.naming) { mem.naming = true; placeName(mem.location).then((p) => { mem.place = p }).catch(() => {}).finally(() => { mem.naming = false }) }
      ctx.place = settings.testData ? mock.LOCATION.label : mem.place || (settings.homeCity || null)
      const modelId = await pipeline.brain()
      const onEv = (ev) => {
        emit(ev)
        // A slow tool: say "One moment" now rather than leave a silence.
        if (ev.t === 'toolStart' && ev.slow) voice.ack()
        // The audit keeps what Jarvis did, not what it read (messages, emails, 2FA codes stay out of it).
        if (ev.t === 'tool' || ev.t === 'blocked') log({ kind: ev.t, tool: ev.name, args: ev.args, tier: ev.tier, result: ev.tier === 'read' ? `(${String(ev.text || '').length} chars)` : String(ev.text || '').slice(0, 300), error: !!ev.error })
      }
      const r = await runTurn({ sdk, modelId, toolbox, text, history: mem.history, ctx, emit: onEv, onDelta: (d) => voice.delta(d) })
      timings.brain = r.ms
      if (r.stopped || mine.stopped) {
        // Stopped before any answer by the next words: keep what was said, it may be the first half.
        // A voice interruption before anything ran (not the Stop button, not after a tool or an answer).
        if (!r.reply && !gone && mine.barge && !r.calls?.length) mem.carry = { text, at: Date.now() }
        emit({ t: 'stop' }); return
      }
      reply = r.reply
      fromContent = { fromContent: !!r.fromContent, people: r.people || [] }
      streamed = !!r.streamed
      mem.prevTools = r.calls.map((c) => c.name)
      if (r.pending) {
        mem.pending = { id: crypto.randomUUID(), action: r.pending, at: Date.now() }
        pending = { id: mem.pending.id, summary: r.pending.summary, to: r.pending.to, text: r.pending.text, subject: r.pending.subject || null, app: r.pending.app, real: settings.realSend && !settings.testData }
        log({ kind: 'confirm-asked', what: r.pending.summary })
      }
      log({ kind: 'turn', said: text, reply, tools: r.calls.map((c) => c.name), ms: Math.round(r.ms), tokens: r.tokens, ...(r.ungrounded?.length ? { ungrounded: r.ungrounded, modelReply: r.modelReply } : {}) })
    }
    // fromContent / people: only who wrote what was read may name a recipient next turn (core/agent.mjs).
    mem.history.push({ role: 'user', content: text }, { role: 'assistant', content: reply, ...fromContent })
    mem.history = mem.history.slice(-6)
    emit({ t: 'reply', text: reply, pending })
    // Streamed: the sentences are already being spoken, only the tail is left. Otherwise the whole
    // reply, in the voice of its own language (a French voice reading English sounds wrong).
    if (streamed) voice.flush(); else voice.all(reply, langOf(reply))
    await voice.done()
    if (later.length) { await Promise.race([Promise.allSettled(later), new Promise((r) => setTimeout(r, 8000))]); pruneMaps() }
    emit({ t: 'done', timings: round(timings) })
  } catch (e) {
    if (mine.stopped || e instanceof sdk.InferenceCancelledError) { emit({ t: 'stop' }); return }
    let message = e instanceof UserError ? e.message : String(e?.message || e).split('\n')[0].slice(0, 200)
    if (e?.restarted || pipeline.recover(e)) message = 'The models restarted. Ask again.'
    if (!(e instanceof UserError)) console.error(e)
    emit({ t: 'error', message })
  } finally {
    if (mem.busy === mine) mem.busy = null
    res.end()
  }
}

/** Yes or no to the waiting action. The action itself is run by our code, never by the model. */
async function resolvePending (yes, emit) {
  const p = mem.pending
  mem.pending = null
  if (!p || Date.now() - p.at > 5 * 60e3) return 'There is nothing waiting to be confirmed.'
  if (!yes) { log({ kind: 'cancelled', what: p.action.summary, why: 'user said no' }); return 'OK, I did not send it.' }
  try {
    const r = await perform(p.action, { mock: settings.testData, realSend: settings.realSend, openUrl: openUrlOnMac, canControlApps, mail: mail.status().connected ? mail : null, myName: fullName || MY_NAME })
    log({ kind: 'performed', what: p.action.summary, result: r.text, simulated: !!r.simulated })
    emit({ t: 'performed', text: r.text, simulated: !!r.simulated })
    if (r.simulated) return 'Done, in test mode: nothing was really sent.'
    // Say what really happened: the tool's own sentence ("Sent to X on WhatsApp.", or why not).
    return r.text
  } catch (e) {
    log({ kind: 'failed', what: p.action.summary, error: String(e.message).slice(0, 200) })
    return `I couldn't send it: ${String(e.message).split('\n')[0].slice(0, 80)}.`
  }
}

/**
 * The voice for one request: sentences are spoken in order as they arrive (streamed from the
 * model, or all at once), one at a time on the voice's queue, and stop as soon as the user does.
 */
const ACK = { en: 'One moment.', fr: 'Un instant.' }
const ackCache = {}
function voiceOut (emit, timings, t0, stopped, lang0) {
  let seq = 0; let chain = Promise.resolve(); let lang = lang0; let spoke = false; let acked = false
  const cut = sentences()
  const say = (s, l = lang) => {
    const clean = String(s).replace(/<[^>]*>/g, '').replace(/[*#_`>]/g, '').replace(/https?:\/\/\S+/g, '').trim()
    if (!clean) return
    spoke = true
    chain = chain.then(async () => {
      if (stopped()) return
      const r = await pipeline.speak(l, clean)
      if (stopped()) return
      timings.voice = (timings.voice || 0) + r.ms
      timings.firstAudio ??= performance.now() - t0
      emit({ t: 'audio', seq: seq++, text: clean, wav: r.wav.toString('base64') })
    }).catch((e) => emit({ t: 'voiceError', message: String(e?.message || e).slice(0, 120) }))
  }
  return {
    delta (text) { emit({ t: 'delta', text }); for (const s of cut.push(text)) say(s) },
    flush () { const r = cut.rest(); if (r) say(r) },
    all (text, l) { lang = l; const c = sentences(); for (const s of [...c.push(`${text} `), c.rest()]) if (s) say(s, l) },
    ack () {
      if (acked || spoke) return
      acked = true
      const l = ACK[lang] ? lang : 'en'
      chain = chain.then(async () => {
        if (stopped()) return
        ackCache[l] ??= (await pipeline.speak(l, ACK[l])).wav.toString('base64')
        timings.ack ??= performance.now() - t0
        emit({ t: 'audio', seq: seq++, text: '', wav: ackCache[l], ack: true })
      }).catch(() => {})
    },
    done: () => chain
  }
}

const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]))

function toolCtx () {
  return {
    // Which rule family answered (core/intent.mjs), or none: one line, no content.
    onRoute: (id) => console.log(`ROUTE ${id}`),
    routeOff: String(process.env.JARVIS_ROUTE_OFF || '').split(',').map((x) => x.trim()).filter(Boolean),
    mock: settings.testData,
    location: settings.testData ? { lat: mock.LOCATION.lat, lon: mock.LOCATION.lon } : mem.location,
    place: null,
    homeCity: settings.homeCity,
    photo: mem.photo,
    pipeline,
    openUrl: openUrlOnMac,
    mapsDir: MAPS,
    mail: mail.status().connected ? mail : null,
    write: pipeline.write,
    me: fullName || null, // the user's own name: "home", "Message yourself"
    preloadEyes: () => pipeline.preloadEyes(),
    myName: MY_NAME,
    answer: pipeline.answer,
    // A position found by a tool (the Mac's Location Services) is kept for the next requests.
    setLocation: (l) => { if (!settings.testData) rememberLocation(l) },
    prevTools: mem.prevTools,
    friends
  }
}

// ---- state for the page ------------------------------------------------------------------------------
let accessCache = { at: 0, v: null }
function accessNow () {
  if (!accessCache.v || Date.now() - accessCache.at > 10e3) accessCache = { at: Date.now(), v: access() }
  return accessCache.v
}
function state (req = {}) {
  return {
    models: { ears: pipeline.status.ears, brain: pipeline.status.brain, writer: pipeline.status.writer, eyes: pipeline.status.eyes, voice: pipeline.status.voice },
    labels: { ears: EARS.label, brain: BRAIN.label, writer: pipeline.writerLabel(), eyes: pipeline.status.eyesLabel || 'VisionPsy', voice: VOICE.label },
    access: settings.testData ? { messages: 'test', contacts: 'test', whatsapp: 'test', control: 'test' } : { ...accessNow(), control: globalThis.__jarvisApp ? (canControlApps(false) ? 'ok' : 'needs-ax') : 'unknown' },
    settings,
    pending: mem.pending ? { id: mem.pending.id, summary: mem.pending.action.summary } : null,
    photo: !!mem.photo,
    located: !!mem.location,
    locationAge: mem.locationAt ? Math.round((Date.now() - mem.locationAt) / 1000) : null,
    memory: pipeline.memory(),
    app: !!globalThis.__jarvisApp,
    remote: !!req.phone, // the phone's page: settings live on the Mac
    mail: mail.status(),
    me: MY_NAME,
    friends: friends.list(),
    inbox: mem.inbox.slice(-10),
    // The phone link carries the key: only this Mac's own page gets it.
    phone: req.phone ? { on: true, here: true } : { on: !!phoneServer, url: phoneServer ? phoneUrl : null, qr: phoneQr, lan: LAN.length > 0 },
    audit: audit.slice(-40).reverse()
  }
}

// ---- http --------------------------------------------------------------------------------------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' }
function send (res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}
async function readBody (req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new UserError('JSON only')
  const parts = []; let n = 0
  for await (const c of req) { n += c.length; if (n > MAX_BODY) throw new UserError('Request too large'); parts.push(c) }
  const b = JSON.parse(Buffer.concat(parts).toString() || '{}')
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new UserError('Bad request')
  return b
}
// A POST must come from our own page: a browser always sends Origin on a POST, so a request without
// one is a program on this Mac, not the window, and is refused.
function sameOrigin (req) {
  const o = req.headers.origin
  if (!o) return false
  try { return (req.phone ? PHONE_HOSTS : HOSTS).has(new URL(o).host) } catch { return false }
}
// Each launch makes a new token. Only the window Jarvis.app opens holds it (the URL in `ready`, then
// an HttpOnly cookie), so another program on this Mac cannot drive Jarvis or read its state through
// port 3112. Run headless, the server prints the URL with the token in the terminal. The cookie name
// carries the port: cookies are not separated by port, and two servers can run side by side.
const TOKEN = crypto.randomBytes(32).toString('base64url')
const TOKEN_COOKIE = `t${PORT}`
// Compared as SHA-256 digests: same length whatever was sent (a non-ASCII value has more bytes than
// characters, and timingSafeEqual throws on different lengths), and still in constant time.
const digest = (v) => crypto.createHash('sha256').update(String(v)).digest()
const sameToken = (a) => typeof a === 'string' && crypto.timingSafeEqual(digest(a), digest(TOKEN))
const cookieOf = (req, name) => new RegExp(`(?:^|;\\s*)${name}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1]

async function handle (req, res) {
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  const hosts = req.phone ? PHONE_HOSTS : HOSTS
  if (!hosts.has(String(req.headers.host || '').toLowerCase())) return send(res, 403, { error: 'host' })
  const url = new URL(req.url, `http://${req.headers.host}`)
  if (!req.phone) {
    // The phone has its own key at its own door (setPhone); this is the Mac window's.
    const t = url.searchParams.get('t')
    if (req.method === 'GET' && url.pathname === '/' && t !== null) {
      if (!sameToken(t)) return send(res, 403, { error: 'token' })
      res.writeHead(303, { 'set-cookie': `${TOKEN_COOKIE}=${TOKEN}; Path=/; HttpOnly; SameSite=Strict`, location: '/', 'cache-control': 'no-store' })
      return res.end()
    }
    const guarded = req.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/maps/')
    if (guarded && !sameToken(cookieOf(req, TOKEN_COOKIE))) return send(res, 403, { error: 'token' })
  }
  try {
    if (req.method === 'POST') {
      if (!sameOrigin(req)) return send(res, 403, { error: 'origin' })
      const body = await readBody(req)
      if (url.pathname === '/api/turn') return await turn(req, res, body)
      if (url.pathname === '/api/confirm') {
        if (!mem.pending || mem.pending.id !== body.id) return send(res, 409, { error: 'Nothing is waiting for a confirmation' })
        return await turn(req, res, { text: body.yes ? 'yes' : 'no', button: true, client: body.client })
      }
      if (url.pathname === '/api/photo') {
        const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(body.image || ''))
        if (!m) throw new UserError('A JPEG, PNG or WebP image only')
        const file = path.join(OUT, 'photos', `latest.${m[1] === 'jpeg' ? 'jpg' : m[1]}`)
        for (const f of fs.readdirSync(path.join(OUT, 'photos'))) fs.rmSync(path.join(OUT, 'photos', f), { force: true })
        fs.writeFileSync(file, Buffer.from(m[2], 'base64'))
        mem.photo = file
        log({ kind: 'photo', what: 'A photo was added' })
        return send(res, 200, state(req))
      }
      if ((url.pathname === '/api/settings' || url.pathname === '/api/forget') && req.phone) return send(res, 403, { error: 'From the Mac only' })
      if (url.pathname === '/api/settings') {
        if (typeof body.testData === 'boolean') settings.testData = body.testData
        if (typeof body.realSend === 'boolean') settings.realSend = body.realSend
        if (typeof body.homeCity === 'string') settings.homeCity = body.homeCity.trim().slice(0, 80)
        if (Object.hasOwn(WRITERS, body.writer) && body.writer !== settings.writer) { settings.writer = body.writer; pipeline.useWriter(settings.writer).catch(() => {}) }
        if (typeof body.phone === 'boolean' && !req.phone) { settings.phone = body.phone; await setPhone(body.phone) }
        mem.pending = null
        saveSettings()
        log({ kind: 'settings', what: `test data ${settings.testData ? 'on' : 'off'}, real sending ${settings.realSend ? 'on' : 'off'}` })
        return send(res, 200, state(req))
      }
      if (url.pathname === '/api/stop') {
        // Stop means stop: the model's current call, the tools still to run, and the voice queue.
        if (mem.busy) { mem.busy.stopped = true; mem.busy.barge = !!body.barge }
        for (const id of mem.busy?.requestIds || []) await sdk.cancel({ requestId: id }).catch(() => {})
        return send(res, 200, { ok: true })
      }
      if (url.pathname === '/api/friends/invite' && !req.phone) return send(res, 200, { code: await friends.invite() })
      if (url.pathname === '/api/friends/accept' && !req.phone) return send(res, 200, { friend: await friends.accept(body.code) })
      // Remove a friend (core removeFriend): no button in the Mac page yet, POST {publicKey} with the token.
      if (url.pathname === '/api/friends/remove' && !req.phone) return send(res, 200, { removed: await friends.removeFriend(String(body.publicKey || '')) })
      // Clear chat also clears the on-screen activity and the logs on disk (audit.jsonl, jarvis.log).
      // "Allow location": ask the Mac's Location Services (macOS shows its prompt the first time).
      if (url.pathname === '/api/locate') {
        if (req.phone) return send(res, 403, { error: 'From the Mac only' })
        const before = await locationStatus()
        const h = await here()
        if (h.error) return send(res, 200, { ok: false, error: h.error, before, after: await locationStatus() })
        rememberLocation(h)
        return send(res, 200, { ok: true })
      }
      if (url.pathname === '/api/location') {
        if (body.error) { console.log('  page location error:', String(body.error).slice(0, 120)); return send(res, 200, { ok: true }) }
        if (!Number.isFinite(body.lat) || !Number.isFinite(body.lon) || Math.abs(body.lat) > 90 || Math.abs(body.lon) > 180) throw new UserError('A position, please')
        rememberLocation(body)
        if (!settings.testData && !mem.naming) { mem.naming = true; placeName(mem.location).then((p) => { mem.place = p }).catch(() => {}).finally(() => { mem.naming = false }) }
        return send(res, 200, { ok: true })
      }
      // Email setup (Mac only): the servers from the address, then a real login with the app password.
      if (url.pathname.startsWith('/api/mail/') && req.phone) return send(res, 403, { error: 'From the Mac only' })
      if (url.pathname === '/api/mail/lookup') {
        try { const s = await mailLookup(body.address); return send(res, 200, { provider: s.provider, appPasswords: s.appPasswords, guessed: !!s.guessed }) } catch (e) { throw new UserError(e.message) }
      }
      if (url.pathname === '/api/mail/connect') {
        try { const st = await mail.connect(body.address, body.password); log({ kind: 'settings', what: `email connected: ${st.address}` }); return send(res, 200, state(req)) } catch (e) { throw new UserError(e.code === 'AUTH' ? 'That app password was not accepted. Copy it again.' : e.message) }
      }
      if (url.pathname === '/api/mail/disconnect') { mail.disconnect(); log({ kind: 'settings', what: 'email disconnected' }); return send(res, 200, state(req)) }
      if (url.pathname === '/api/forget') {
        mem.history = []; mem.prevTools = []; mem.pending = null; audit.length = 0
        try { fs.writeFileSync(AUDIT_FILE, '', { mode: 0o600 }) } catch {}
        globalThis.__jarvisApp?.clearLog?.()
        return send(res, 200, state(req))
      }
      // Straight to the right pane of System Settings, pre-scrolled (as QVAC Dictate does). Own keys only.
      if ((url.pathname === '/api/open-settings' || url.pathname === '/api/relaunch') && req.phone) return send(res, 403, { error: 'From the Mac only' })
      if (url.pathname === '/api/open-settings') {
        if (!Object.hasOwn(PANES, body.pane)) throw new UserError('Unknown pane')
        spawn('open', [PANES[body.pane]], { stdio: 'ignore', detached: true }).unref()
        return send(res, 200, { ok: true })
      }
      // Full Disk Access only applies after a restart of the app that holds it.
      if (url.pathname === '/api/relaunch') {
        if (!globalThis.__jarvisApp) throw new UserError('Restart the terminal command instead')
        send(res, 200, { ok: true })
        setTimeout(() => globalThis.__jarvisApp.relaunch(), 300)
        return
      }
      return send(res, 404, { error: 'Not found' })
    }
    if (url.pathname === '/api/state') return send(res, 200, state(req))
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
      res.write(': hello\n\n')
      watchers.set(res, String(url.searchParams.get('client') || '').slice(0, 64))
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000)
      req.on('close', () => { clearInterval(ping); watchers.delete(res) })
      return
    }
    const mapFile = /^\/maps\/(route-\d+\.png)$/.exec(url.pathname)?.[1]
    if (mapFile) {
      const f = path.join(MAPS, mapFile)
      if (!fs.existsSync(f)) return send(res, 404, { error: 'Not found' })
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' })
      return fs.createReadStream(f).pipe(res)
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
    const file = path.join(DIR, 'public', rel)
    if (!file.startsWith(path.join(DIR, 'public') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'Not found' })
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' })
    fs.createReadStream(file).pipe(res)
  } catch (e) {
    if (!res.headersSent) send(res, e instanceof UserError ? 400 : 500, { error: e instanceof UserError ? e.message : 'Server error' })
    if (!(e instanceof UserError)) console.error(e)
  }
}
const server = http.createServer(handle)

// ---- the phone: Jarvis in Safari on the same Wi-Fi --------------------------------------------------
// Off unless switched on in Settings: it opens a port on the network. A phone browser only gives an
// https page the microphone, so the server makes its own certificate (the phone warns once). Only
// someone with this run's key gets past the door: the QR code carries it, then a cookie keeps it.
// The phone is a remote screen and microphone here; every model still runs on this Mac. That is not
// delegated inference (an app on the phone with its own models, handing big jobs to a paired Mac).
const PHONE_PORT = PORT + 1
const KEY = crypto.randomBytes(12).toString('base64url')
const LAN = lanAddresses()
const PHONE_HOSTS = new Set([`localhost:${PHONE_PORT}`, `127.0.0.1:${PHONE_PORT}`, ...LAN.map((a) => `${a}:${PHONE_PORT}`)])
const phoneUrl = LAN.length ? `https://${LAN[0]}:${PHONE_PORT}/?k=${KEY}` : null
const cookieKey = (req) => /(?:^|;\s*)k=([\w-]+)/.exec(req.headers.cookie || '')?.[1]
const sameKey = (a) => typeof a === 'string' && crypto.timingSafeEqual(digest(a), digest(KEY))
let phoneServer = null
let phoneQr = null
async function setPhone (on) {
  if (on && !phoneServer && phoneUrl) {
    phoneServer = https.createServer(ensureCert(path.join(OUT, 'certs'), LAN), (req, res) => {
      const url = new URL(req.url, `https://${req.headers.host}`)
      const k = url.searchParams.get('k')
      if (k && sameKey(k)) { res.writeHead(303, { 'set-cookie': `k=${KEY}; Path=/; HttpOnly; Secure; SameSite=Strict`, location: '/' }); return res.end() }
      if (!sameKey(cookieKey(req))) return send(res, 401, { error: 'Scan the QR code on the Mac to open Jarvis here' })
      req.phone = true
      return handle(req, res)
    })
    await new Promise((resolve) => { phoneServer.once('error', (e) => { console.error(`phone server: ${e.message}`); phoneServer = null; resolve() }); phoneServer.listen(PHONE_PORT, '0.0.0.0', resolve) })
    phoneQr = phoneServer ? await QRCode.toString(phoneUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }) : null
    if (phoneServer) console.log(`  phone: ${phoneUrl.replace(KEY, '<key>')}`)
  } else if (!on && phoneServer) {
    phoneServer.close(); phoneServer = null; phoneQr = null
  }
}

// The app (Electron) imports this file: it waits on `ready` and calls `shutdown` when quitting.
export const ready = new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(PORT, HOST, () => {
    console.log(`Jarvis on http://${HOST}:${PORT}  (test data ${settings.testData ? 'on' : 'off'}, real sending ${settings.realSend ? 'on' : 'off'})`)
    pipeline.useWriter(settings.writer, { load: false }) // the chosen writer; warm() loads it
    if (!process.env.JARVIS_NO_WARM) pipeline.warm().then(() => console.log('  models ready')).catch((e) => console.error('  model load failed:', e.message))
    if (settings.phone) setPhone(true).catch(() => {})
    const open = `http://${HOST}:${PORT}/?t=${TOKEN}`
    // Never into the app's log file: only a terminal run prints it.
    if (!globalThis.__jarvisApp) console.log(`  open ${open}`)
    resolve(open)
  })
})
export async function shutdown () { server.close(); phoneServer?.close(); await friends.destroy().catch(() => {}); await pipeline.unloadAll().catch(() => {}) }
if (!globalThis.__jarvisApp) {
  const bye = async () => { await shutdown(); process.exit(0) }
  process.on('SIGINT', bye); process.on('SIGTERM', bye)
}
