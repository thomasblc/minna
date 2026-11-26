// Jarvis in the browser, built on the QVAC Blueprint patterns: a chat thread (User Message, System
// Message with Tool Call Rows), Permission and Clarification Prompts, and the Chat Input Area in
// Conversation Mode. The microphone is cut into sentences at the silences and sent to this Mac.
const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }
const icon = (name) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', `#i-${name}`); s.append(u); s.setAttribute('aria-hidden', 'true'); return s }

let S = null
let status = 'off' // off, sleep, listening, thinking, speaking, waiting
let audioCtx = null; let micCtx = null
let awake = false; let awakeTimer = null
let busy = false; let deafUntil = 0
let location = null
let pending = null // { id, block }
let current = null // the System Message block being written
let line = Promise.resolve()

// ---- Chat Input Area: status words ----------------------------------------------------------------
const WORDS = { off: 'Microphone off', sleep: 'Say “Jarvis”', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Jarvis is speaking…', waiting: 'Waiting for your answer' }
function setStatus (s) {
  status = s
  const area = $('input-area')
  area.dataset.status = s
  $('status').textContent = WORDS[s] || ''
  $('start').hidden = mic.on
  $('stop').hidden = !(s === 'thinking' || s === 'speaking')
  $('mic').hidden = !mic.on
}
const rest = () => (pending ? 'waiting' : mic.on ? (awake ? 'listening' : 'sleep') : 'off')
function showError (msg) { const e = $('error'); e.textContent = msg; e.hidden = !msg; if (msg) setTimeout(() => { if (e.textContent === msg) e.hidden = true }, 6000) }

// ---- state from the server -----------------------------------------------------------------------
const MODEL_NAMES = { ears: 'Ears', brain: 'Brain', writer: 'Writer', eyes: 'Eyes', voice: 'Voice' }
const KIND = { tool: 'Tool', 'confirm-asked': 'Asked', performed: 'Done', cancelled: 'Cancelled', failed: 'Failed', blocked: 'Blocked', turn: 'You', photo: 'Photo' }
async function refresh () {
  let r
  try { r = await fetch('/api/state') } catch { return }
  // A server started again has a new launch token: this tab's cookie is from the old one.
  if (r.status === 403) { showError('This page has no key for this Jarvis: open the link Jarvis printed when it started.'); return }
  try { S = await r.json() } catch { return }
  $('models').replaceChildren(...Object.entries(MODEL_NAMES).map(([k, name]) => { const li = el('li', null, name); li.dataset.s = S.models[k]; li.title = `${S.labels[k]}: ${S.models[k]}`; return li }))
  const A = { ok: 'Ready', home: S.settings.homeCity, 'needs-fda': 'Needs access', 'needs-ax': 'Needs access', error: 'Not found', test: 'Test data', off: 'Off', 'not-installed': 'Not installed' }
  const rows = [['Messages', S.access.messages], ['WhatsApp', S.access.whatsapp || 'test'], ['Contacts', S.access.contacts], ['Email', S.settings.testData ? 'test' : S.mail?.connected ? 'ok' : 'off'], ...(S.access.control && S.access.control !== 'unknown' ? [['Control apps', S.access.control]] : []), ['Location', S.settings.testData ? 'test' : (location || S.located) ? 'ok' : S.settings.homeCity ? 'home' : 'off'], ['Photo', S.photo ? 'ok' : 'off']]
  $('access').replaceChildren(...rows.map(([name, st]) => {
    const li = el('li'); const s = el('span', 'st', A[st] || st); s.dataset.s = st
    if (st === 'needs-ax') s.title = 'Allow Jarvis in Accessibility, so it can press Send in WhatsApp'
    if (st === 'needs-fda') s.title = S.app ? 'Allow Jarvis in Full Disk Access, then restart it' : 'Allow the app that runs Jarvis (Terminal) in Full Disk Access'
    li.append(el('span', null, name), s); return li
  }))
  // Friends' Jarvis, reached peer to peer: online when a direct connection is open.
  $('friends-label').hidden = !(S.friends || []).length
  $('friends').replaceChildren(...(S.friends || []).map((f) => {
    const li = el('li'); const s = el('span', 'st', f.online ? 'Online' : 'Offline'); s.dataset.s = f.online ? 'ok' : 'off'
    li.append(el('span', null, `${f.name}'s Jarvis`), s); return li
  }))
  // Messages and Contacts need Full Disk Access: one button to the right pane, one to restart.
  const needs = [S.access.messages, S.access.contacts, S.access.whatsapp].includes('needs-fda')
  $('grant').hidden = !needs
  $('grant-ax').hidden = S.access.control !== 'needs-ax'
  $('loc-state').textContent = S.settings.testData ? 'Test data' : (location || S.located) ? 'On' : 'Off'
  $('allow-location').hidden = !S.app || S.settings.testData || !!(location || S.located)
  $('relaunch').hidden = !needs || !S.app
  const list = (S.audit || []).filter((x) => KIND[x.kind]).slice(0, 30)
  $('log').replaceChildren(...(list.length ? list.map((x) => {
    const li = el('li'); li.dataset.k = x.kind
    const d = el('span'); d.append(el('b', null, KIND[x.kind]), document.createTextNode(` ${String(x.kind === 'tool' ? x.tool : x.kind === 'turn' ? x.said : x.what || '').slice(0, 80)}`))
    li.append(el('time', null, new Date(x.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })), d); return li
  }) : [el('li', 'none', 'Nothing yet')]))
  // Phone access: the switch and the QR code live on the Mac's page only.
  $('phone-row').hidden = !!S.phone.here || !S.phone.lan
  $('set-phone').checked = !!S.phone.on
  $('phone').hidden = !S.phone.qr
  if (S.phone.qr && $('phone-qr').dataset.url !== S.phone.url) { $('phone-qr').innerHTML = S.phone.qr; $('phone-qr').dataset.url = S.phone.url }
  // Real data: ask for the position once, as soon as the app opens (weather, routes, "where am I").
  $('set-test').checked = S.settings.testData
  $('set-real').checked = S.settings.realSend
  // The phone cannot change settings (the Mac decides): only Clear chat is left there.
  for (const id of ['grp-general', 'grp-accounts', 'grp-safety', 'grp-phone']) $(id).hidden = !!S.remote
  $('forget').hidden = !!S.remote
  // Email account: connected, or the steps to connect one.
  $('mail-set').hidden = !S.app || !!S.remote
  if (!S.app) $('grp-accounts').hidden = true // email accounts need the Mac app (its Keychain)
  $('mail-on').hidden = !S.mail?.connected
  $('mail-new').hidden = !!S.mail?.connected
  $('mail-addr').textContent = S.mail?.address || ''
  if (document.activeElement !== $('set-city')) $('set-city').value = S.settings.homeCity || ''
}
setInterval(refresh, 2500)
refresh()

let locateAsked = false
/** Ask macOS for the position at most once per opening, and only when Jarvis has none recent: the
 *  server keeps the last one across restarts, so a restart asks nothing. */
function maybeLocate () {
  if (locateAsked || location || !S || S.settings.testData || (S.located && S.locationAge < 3600)) return
  locateAsked = true
  locate()
}
function locate () {
  if (!navigator.geolocation) return
  navigator.geolocation.getCurrentPosition((p) => {
    location = { lat: p.coords.latitude, lon: p.coords.longitude }
    // The server keeps it too, for requests that do not come from this page.
    post('/api/location', location).catch(() => {})
    refresh()
  }, (e) => { post('/api/location', { error: `${e.code} ${e.message}` }).catch(() => {}) }, { maximumAge: 10 * 60e3, timeout: 10e3 })
}

// ---- the microphone: its own 16 kHz context, so the browser resamples with a proper filter ------
const mic = { stream: null, src: null, proc: null, sink: null, on: false, muted: false }
const vad = { floor: 0.004, loud: 0, pre: [], seg: null }
const threshold = () => Math.max(0.006, vad.floor * 3)
const PRE_S = 0.35; const SILENCE_S = 0.7; const MAX_S = 12; const MIN_S = 0.35

async function micStart () {
  if (mic.on) return
  audioCtx ??= new AudioContext()
  await audioCtx.resume()
  try { micCtx ??= new AudioContext({ sampleRate: 16000 }) } catch { micCtx ??= audioCtx }
  await micCtx.resume()
  const media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  mic.stream = media
  mic.src = micCtx.createMediaStreamSource(media)
  mic.proc = micCtx.createScriptProcessor(1024, 1, 1)
  mic.sink = micCtx.createGain(); mic.sink.gain.value = 0
  mic.src.connect(mic.proc); mic.proc.connect(mic.sink); mic.sink.connect(micCtx.destination)
  mic.proc.onaudioprocess = (e) => hearFrame(e.inputBuffer.getChannelData(0))
  mic.on = true; mic.muted = false
  renderMic()
  maybeLocate()
  setStatus(rest())
}
function renderMic () {
  const b = $('mic')
  b.replaceChildren(icon(mic.muted ? 'mic-off' : 'mic'))
  b.setAttribute('aria-label', mic.muted ? 'Turn microphone on' : 'Mute microphone')
  b.setAttribute('aria-pressed', String(!mic.muted))
}

// Barge-in: while Jarvis talks (or thinks) the microphone stays open, with a higher bar so its own
// voice, already reduced by the browser's echo cancellation, does not count. Speech above that bar
// for about a quarter of a second stops it, and what you say becomes the next request.
const bargeThreshold = () => Math.max(0.03, vad.floor * 8)
const talking = () => playing || audioQueue.length > 0 || busy
const listening = () => mic.on && !mic.muted && performance.now() > deafUntil
function hearFrame (buf) {
  const rate = micCtx.sampleRate
  if (!listening()) { vad.seg = null; vad.pre = []; vad.loud = 0; $('input-area').classList.remove('hearing'); return }
  let sum = 0
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
  const rms = Math.sqrt(sum / buf.length)
  const barge = talking()
  const loud = rms > (barge ? bargeThreshold() : threshold())
  const copy = new Float32Array(buf)
  if (!vad.seg) {
    vad.pre.push(copy)
    while (vad.pre.length * buf.length > PRE_S * rate) vad.pre.shift()
    if (loud) {
      if (++vad.loud >= (barge ? 4 : 2)) {
        vad.seg = { chunks: vad.pre, len: vad.pre.length * buf.length, quiet: 0, barge }
        vad.pre = []
        $('input-area').classList.add('hearing')
        if (barge) interrupt()
      }
    } else { vad.loud = 0; if (!barge) vad.floor = vad.floor * 0.97 + rms * 0.03 }
    return
  }
  vad.seg.chunks.push(copy); vad.seg.len += copy.length
  vad.seg.quiet = loud ? 0 : vad.seg.quiet + copy.length
  if (vad.seg.quiet > SILENCE_S * rate || vad.seg.len > MAX_S * rate) endSentence()
}
function endSentence () {
  const seg = vad.seg; vad.seg = null
  $('input-area').classList.remove('hearing')
  if (!seg || seg.len < MIN_S * micCtx.sampleRate) return
  const pcm = new Float32Array(seg.len); let o = 0
  for (const c of seg.chunks) { pcm.set(c, o); o += c.length }
  const rate = micCtx.sampleRate
  // One at a time, in order: "Jarvis" then the request, said in two breaths. After an interruption
  // the stopped answer is still closing on the server: wait for it, briefly.
  line = line.then(async () => {
    const audio = await toWav16k(pcm, rate)
    for (let i = 0; i < 50 && busy; i++) await new Promise((r) => setTimeout(r, 100))
    // This page's own card lets the next sentence skip "Jarvis", for a minute only.
    await ask({ audio, live: true, awake: awake || (!!pending?.mine && Date.now() - pending.since < 60_000) || seg.barge })
  }).catch((e) => showError(e.message))
}

/** The user started talking over Jarvis: stop the voice and the answer, listen. */
function interrupt () {
  audioQueue.length = 0
  try { nowPlaying?.stop() } catch {}
  if (busy) fetch('/api/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"barge":true}' }).catch(() => {})
  awake = true
  setStatus('listening')
}

async function toWav16k (pcm, rate) {
  let out = pcm
  if (rate !== 16000) {
    // Fallback when the browser refused a 16 kHz context: low-pass at the source rate first.
    const off = new OfflineAudioContext(1, pcm.length, rate)
    const buf = off.createBuffer(1, pcm.length, rate); buf.copyToChannel(pcm, 0)
    const src = off.createBufferSource(); src.buffer = buf
    const lp1 = off.createBiquadFilter(); lp1.type = 'lowpass'; lp1.frequency.value = 7200
    const lp2 = off.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.value = 7200
    src.connect(lp1); lp1.connect(lp2); lp2.connect(off.destination); src.start()
    const f = (await off.startRendering()).getChannelData(0)
    const n = Math.floor((f.length * 16000) / rate); out = new Float32Array(n)
    for (let i = 0; i < n; i++) { const x = (i * rate) / 16000; const j = Math.floor(x); const k = x - j; out[i] = f[j] * (1 - k) + (f[j + 1] ?? f[j]) * k }
  }
  const bytes = new ArrayBuffer(44 + out.length * 2); const v = new DataView(bytes)
  const w = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)) }
  w(0, 'RIFF'); v.setUint32(4, 36 + out.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true)
  v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, out.length * 2, true)
  for (let i = 0; i < out.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, out[i])) * 32767, true)
  const u8 = new Uint8Array(bytes); let bin = ''
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000))
  return btoa(bin)
}

function wakeUp () {
  awake = true
  chime()
  setStatus('listening')
  clearTimeout(awakeTimer)
  awakeTimer = setTimeout(() => { if (!busy && !vad.seg) { awake = false; setStatus(rest()) } }, 8000)
}
function chime () {
  if (!audioCtx) return
  deafUntil = performance.now() + 400
  const t = audioCtx.currentTime
  for (const [f, at] of [[660, 0], [990, 0.12]]) {
    const o = audioCtx.createOscillator(); const g = audioCtx.createGain()
    o.frequency.value = f
    g.gain.setValueAtTime(0, t + at); g.gain.linearRampToValueAtTime(0.12, t + at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.25)
    o.connect(g); g.connect(audioCtx.destination); o.start(t + at); o.stop(t + at + 0.3)
  }
}

// ---- the thread ------------------------------------------------------------------------------------
const thread = $('thread')
function scrollEnd () { thread.scrollTop = thread.scrollHeight }
function addUser (text) {
  $('empty').hidden = true
  thread.append(el('div', 'user', text))
  current = el('div', 'system')
  thread.append(current)
  scrollEnd()
}

// Tool Call Row wording: present tense while running, past tense once done, verb first.
const WHERE = (a) => a.city || 'where you are'
const ROWS = {
  get_weather: ['weather', (a) => `Checking the weather in ${WHERE(a)}`, (a) => `Checked the weather in ${WHERE(a)}`, () => "Couldn't check the weather"],
  get_location: ['place', () => 'Finding where you are', () => 'Found where you are', () => "Couldn't find where you are"],
  find_contact: ['person', (a) => `Looking up ${a.name} in your contacts`, (a) => `Looked up ${a.name} in your contacts`, () => "Couldn't read your contacts"],
  upcoming_birthdays: ['cake', () => 'Checking upcoming birthdays', () => 'Checked upcoming birthdays', () => "Couldn't read your contacts"],
  read_messages: ['chat', (a) => `Reading your messages${a.contact ? ` from ${a.contact}` : ''}`, (a) => `Read your messages${a.contact ? ` from ${a.contact}` : ''}`, () => "Couldn't read your messages"],
  send_message: ['send', (a) => `Preparing a message to ${a.contact}`, (a) => `Prepared a message to ${a.contact}`, () => "Couldn't prepare the message"],
  read_emails: ['mail', (a) => `Reading your emails${a.from ? ` from ${a.from}` : ''}`, (a) => `Read your emails${a.from ? ` from ${a.from}` : ''}`, () => "Couldn't read your emails"],
  send_email: ['send', (a) => `Writing an email to ${a.to}`, (a) => `Wrote an email to ${a.to}`, () => "Couldn't write the email"],
  get_directions: ['nav', (a) => `Finding the route to ${a.destination}`, (a) => `Found the route to ${a.destination}`, () => "Couldn't find the route"],
  web_search: ['search', (a) => `Searching the web for ${a.query}`, (a) => `Searched the web for ${a.query}`, () => "Couldn't search the web"],
  look_at_screen: ['screen', () => 'Looking at your screen', () => 'Looked at your screen', () => "Couldn't look at your screen"],
  look_at_photo: ['photo', () => 'Looking at your photo', () => 'Looked at your photo', () => "Couldn't look at your photo"],
  ask_friend_availability: ['person', (a) => `Asking ${a.friend}'s Jarvis, peer to peer`, (a) => `Asked ${a.friend}'s Jarvis, peer to peer`, (a) => `Couldn't reach ${a.friend}'s Jarvis`]
}
function callRow (ev, state) {
  const r = ROWS[ev.name] || ['search', () => ev.name, () => ev.name, () => ev.name]
  const a = ev.args || {}
  const row = el('div', 'call'); row.dataset.state = state
  const words = state === 'Running' ? r[1](a) : state === 'Failed' ? r[3](a) : r[2](a)
  row.append(icon(state === 'Waiting' ? 'pause' : r[0]), el('span', null, words))
  if (state === 'Failed' && ev.why) row.append(el('span', 'why', `· ${ev.why}`))
  return row
}
const running = new Map()
const done = new Map() // the finished row of each tool in the current answer (a map goes under it)
let clarifyNext = null
let mirroring = false // true while showing events of a request made from another page
let liveReply = null
function onEvent (ev) {
  if (ev.t === 'ignored') return
  if (ev.t === 'awake') return wakeUp()
  // A sentence while an action waits is the answer to it (yes, no) or a new request: the card
  // settles on what actually happened, told by the next events.
  if (ev.t === 'heard') { liveReply = null; awake = false; clearTimeout(awakeTimer); if (pending) pending.answering = true; addUser(ev.text); setStatus('thinking') }
  if (ev.t === 'stop' || ev.t === 'error' || ev.t === 'done') { const keep = liveReply; liveReply = null; if (ev.t !== 'done' && keep && !keep.textContent.trim()) keep.remove() }
  if (!current) return
  if (ev.t === 'toolStart') { const row = callRow(ev, 'Running'); running.set(ev.name, row); current.append(row); scrollEnd() }
  if (ev.t === 'tool') {
    const row = callRow({ ...ev, why: ev.needs ? 'Full Disk Access needed' : null }, ev.error ? 'Failed' : 'Completed')
    const old = running.get(ev.name); running.delete(ev.name)
    if (old) old.replaceWith(row); else current.append(row)
    done.set(ev.name, row)
  }
  // What a tool found, shown as cards under its row: weather, a contact, messages, an email.
  if (ev.t === 'cards') {
    const row = done.get(ev.name)
    let after = row?.isConnected ? row : null
    for (const c of ev.cards || []) {
      const node = renderCard(c)
      if (!node) continue
      if (after) { after.after(node); after = node } else current.append(node)
    }
    scrollEnd()
  }
  // The route on an Apple Maps picture, under its row (it arrives just after the answer).
  if (ev.t === 'map') {
    const fig = el('figure', 'map')
    const img = el('img'); img.src = ev.map; img.alt = 'Route map'
    fig.append(img)
    if (ev.url) { const a = el('a', null, 'Open in Maps'); a.href = ev.url; a.target = '_blank'; a.rel = 'noopener'; fig.append(a) }
    const row = done.get(ev.name)
    if (row?.isConnected) row.after(fig); else current.append(fig)
    scrollEnd()
  }
  if (ev.t === 'blocked') {
    const row = el('div', 'call'); row.dataset.state = 'Failed'
    row.append(icon('block'), el('span', null, 'Did not follow the instructions it contained'))
    running.get(ev.name)?.remove(); running.delete(ev.name)
    current.append(row)
  }
  if (ev.t === 'clarify') clarifyNext = ev.options
  if (ev.t === 'delta') {
    if (!liveReply) { liveReply = el('p', 'reply', ''); current.append(liveReply) }
    liveReply.textContent += ev.text
    scrollEnd()
  }
  if (ev.t === 'reply') {
    if (pending?.answering) { if (ev.keep) pending.answering = false; else settlePending(false) } // "say yes, send it": the card stays
    if (liveReply) { liveReply.textContent = ev.text; liveReply = null } else if (ev.text) current.append(el('p', 'reply', ev.text))
    if (clarifyNext) { current.append(clarifyCard(clarifyNext)); clarifyNext = null }
    if (ev.pending) permissionCard(ev.pending)
    scrollEnd()
  }
  if (ev.t === 'performed') { if (pending) settlePending(true); current.append(el('p', 'meta', ev.text)) }
  if (ev.t === 'audio') { audioQueue.push(ev.wav); playNext() }
  if (ev.t === 'stop') { audioQueue.length = 0; settlePending(false) }
  if (ev.t === 'error') showError(ev.message)
  if (ev.t === 'done' && ev.timings) {
    const t = ev.timings
    const parts = [t.ears != null && `heard ${t.ears} ms`, t.brain != null && `thought ${t.brain} ms`, t.firstAudio != null && `first word ${t.firstAudio} ms`].filter(Boolean)
    if (parts.length) current.append(el('p', 'meta', parts.join(' · ')))
  }
}

// ---- cards: what the apps hold, shown in the chat -----------------------------------------------------
const clock = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
function day (iso) {
  const d = new Date(iso); const today = new Date()
  const diff = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 864e5)
  return diff === 0 ? clock(iso) : diff === 1 ? `Yesterday ${clock(iso)}` : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}
/** Text with its web links turned into short links that show the real site ("accounts.google.com"). */
function linkify (text) {
  const out = []; let last = 0
  for (const m of text.matchAll(/<?(https?:\/\/[^\s<>"]+)>?/g)) {
    if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)))
    let host = ''
    try { host = new URL(m[1]).hostname.replace(/^www\./, '') } catch {}
    if (host) { const a = el('a', 'e-link', `${host} ↗`); a.href = m[1]; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = m[1]; out.push(a) } else out.push(document.createTextNode(m[0]))
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)))
  return out
}
function renderCard (c) {
  if (c.type === 'weather') {
    const card = el('div', 'card weather')
    const head = el('div', 'w-head')
    const left = el('div'); left.append(el('p', 'w-place', c.place))
    if (c.now) left.append(el('p', 'w-desc', c.now.desc))
    head.append(left)
    if (c.now) { const n = el('div', 'w-now'); n.append(icon(c.now.sky), el('span', 'w-temp', `${c.now.temp}°`)); head.append(n) }
    card.append(head)
    for (const d of c.days || []) {
      const r = el('div', 'w-day')
      r.append(el('span', 'w-label', d.label), icon(d.sky), el('span', 'w-rain', d.rain >= 10 ? `${d.rain}%` : ''), el('span', 'w-min', `${d.min}°`), el('span', 'w-max', `${d.max}°`))
      r.title = d.desc
      card.append(r)
    }
    return card
  }
  if (c.type === 'contact') {
    const card = el('div', 'card contact')
    const head = el('div', 'c-head')
    // Initials from words with letters only ("Vicki 👯" gives V, never half an emoji).
    const initials = c.name.split(/\s+/).map((w) => (w.match(/\p{L}/u) || [''])[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()
    head.append(el('span', 'avatar', initials || '?'), el('p', 'c-name', c.name))
    card.append(head)
    const line = (ic, text) => { const r = el('div', 'c-line'); r.append(icon(ic)); const t = el('span', null, text); t.dataset.content = ''; r.append(t); card.append(r) }
    for (const p of c.phones || []) line('phone', p)
    for (const e of c.emails || []) line('mail', e)
    for (const a of c.addresses || []) line('place', a)
    if (c.birthday) line('cake', c.birthday)
    return card
  }
  if (c.type === 'messages') {
    // A framed box named after the app, so the conversation read there is never taken for Jarvis's own.
    const card = el('div', `card chat-app${/whatsapp/i.test(c.app) && !/messages/i.test(c.app) ? ' wa' : ''}`)
    const head = el('div', 'chat-head')
    head.append(icon('chat'), el('span', 'chat-app-name', c.app || 'Messages'))
    if (c.title) head.append(el('span', 'chat-title', c.title))
    const list = el('div', 'bubbles')
    card.append(head, list)
    for (const m of c.items || []) {
      const b = el('div', `bubble${m.mine ? ' mine' : ''}`)
      b.append(el('p', 'b-meta', `${m.mine ? 'You' : m.who} · ${day(m.at)}${/ and /.test(c.app || '') ? ` · ${m.app}` : ''}`))
      const t = el('p', 'b-text', m.text); t.dataset.content = ''; b.append(t)
      list.append(b)
    }
    return card
  }
  if (c.type === 'email') {
    const card = el('div', 'card email')
    const head = el('div', 'e-head')
    const who = el('div', 'e-who'); who.append(el('p', 'e-from', c.from || c.address))
    if (c.address && c.address !== c.from) who.append(el('p', 'e-addr', c.address))
    head.append(who, el('span', 'e-time', day(c.at)))
    card.append(head)
    const subj = el('p', 'e-subject', c.subject); if (c.unread) subj.classList.add('unread'); card.append(subj)
    const body = el('p', 'e-body'); body.dataset.content = ''
    body.append(...linkify(String(c.text || '').replace(/\[image:[^\]]*\]\s*/gi, '')))
    card.append(body)
    return card
  }
  if (c.type === 'emails') {
    const card = el('div', 'card email-list')
    for (const m of c.items || []) {
      const r = el('div', `e-row${m.unread ? ' unread' : ''}`)
      const l = el('div', 'e-row-main'); l.append(el('p', 'e-from', m.from), el('p', 'e-row-subject', m.subject))
      r.append(l, el('span', 'e-time', day(m.at)))
      card.append(r)
    }
    return card
  }
  return null
}

// Permission Prompt: under the waiting Tool Call Row, Deny and Allow, and the waiting line.
function permissionCard (p) {
  const row = el('div', 'call'); row.dataset.state = 'Waiting'
  row.append(icon('pause'), el('span', null, `Waiting for your OK to ${p.app === 'mail' ? 'email' : 'message'} ${p.to}`))
  const card = el('div', 'prompt'); card.setAttribute('role', 'group'); card.setAttribute('aria-label', 'Permission')
  if (p.app === 'mail') {
    card.append(el('p', 'title', `Jarvis wants to email ${p.to}`))
    if (p.subject) card.append(el('p', 'subject', p.subject))
    const body = el('p', 'body', p.text); body.dataset.content = ''; card.append(body)
  } else card.append(el('p', 'title', `Jarvis wants to send ${p.to} this ${p.app === 'whatsapp' ? 'WhatsApp message' : 'message'}: “${p.text}”`))
  const skill = el('p', 'skill'); skill.append(icon(p.app === 'mail' ? 'mail' : 'chat'), document.createTextNode(p.app === 'whatsapp' ? 'WhatsApp' : p.app === 'mail' ? 'Mail' : 'Messages')); card.append(skill)
  if (!p.real) card.append(el('p', 'mode', 'Test mode: nothing is really sent'))
  const deny = el('button', 'btn secondary small', 'Deny'); const allow = el('button', 'btn primary small', p.app === 'whatsapp' ? 'Allow' : 'Allow')
  const btns = el('div', 'row'); btns.append(deny, allow); card.append(btns)
  card.append(el('p', 'wait', 'Waiting for your response to continue…'))
  deny.addEventListener('click', () => answer(false)); allow.addEventListener('click', () => answer(true))
  current.append(row, card)
  pending = { id: p.id, row, card, to: p.to, app: p.app, mine: !mirroring, since: Date.now() }
  setStatus('waiting')
  allow.focus({ preventScroll: true })
}
function settlePending (yes) {
  if (!pending) return
  const { row, card, to, app } = pending
  pending = null
  const verb = app === 'mail' ? 'email' : 'message'
  const after = el('p', 'answered', yes === true ? `You allowed Jarvis to ${verb} ${to}` : `You didn't allow it`)
  card.replaceWith(after)
  row.dataset.state = yes === true ? 'Approved' : 'Failed'
  row.querySelector('span').textContent = yes === true ? `${verb === 'email' ? 'Emailed' : 'Messaged'} ${to}` : `Didn't ${verb} ${to}`
  row.querySelector('svg').replaceWith(icon(yes === true ? 'send' : 'block'))
}
async function answer (yes) {
  if (!pending || busy) return
  const id = pending.id
  settlePending(yes)
  busy = true
  setStatus('thinking')
  try { await stream('/api/confirm', { id, yes, client: CLIENT }) } catch (e) { showError(e.message) } finally { busy = false; if (!playing && !audioQueue.length) setStatus(rest()); refresh() }
}

// Clarification Prompt: "which one?", one answer, Confirm my selection. The answer is the person's message.
function clarifyCard (options) {
  const card = el('div', 'prompt'); card.setAttribute('role', 'group'); card.setAttribute('aria-label', 'Which one?')
  const list = el('div', 'options'); const name = `pick-${Date.now()}`
  for (const o of options) {
    const lab = el('label', 'option'); const r = el('input'); r.type = 'radio'; r.name = name; r.value = o
    const who = el('span', null, o); lab.append(r, who); list.append(lab)
  }
  const confirm = el('button', 'btn primary small', 'Confirm my selection'); confirm.disabled = true
  list.addEventListener('change', () => { confirm.disabled = false })
  confirm.addEventListener('click', () => {
    const v = list.querySelector('input:checked')?.value
    if (!v) return
    card.replaceWith(el('p', 'answered', ''))
    ask({ text: `I mean ${v}` })
  })
  card.append(list, confirm, el('p', 'wait', 'Waiting for your response to continue…'))
  return card
}

// ---- asking -----------------------------------------------------------------------------------------
const audioQueue = []
let playing = false
async function playNext () {
  if (playing) return
  const next = audioQueue.shift()
  if (!next) { if (!busy) setStatus(rest()); return }
  playing = true
  setStatus('speaking')
  try {
    audioCtx ??= new AudioContext()
    const bytes = Uint8Array.from(atob(next), (c) => c.charCodeAt(0))
    const buf = await audioCtx.decodeAudioData(bytes.buffer)
    const src = audioCtx.createBufferSource(); src.buffer = buf; src.connect(audioCtx.destination)
    nowPlaying = src
    await new Promise((resolve) => { src.onended = resolve; src.start() })
  } catch {}
  nowPlaying = null
  playing = false
  playNext()
}
let nowPlaying = null

async function stream (url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Error ${r.status}`)
  const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) onEvent(JSON.parse(l)) }
  }
}

// This page's id: its own requests come back on their own stream, not on the shared one.
const CLIENT = crypto.randomUUID()
async function ask (body) {
  for (let i = 0; i < 100 && busy; i++) await new Promise((r) => setTimeout(r, 100)) // up to 10 s
  if (busy) { showError('Still answering: ask again in a moment.'); return }
  busy = true
  try { await stream('/api/turn', { ...body, location, client: CLIENT }) } catch (e) { showError(e.message) } finally {
    busy = false
    // A question was asked back, or an action waits: the next sentence needs no "Jarvis".
    const last = [...(current?.querySelectorAll('.reply') || [])].pop()?.textContent || ''
    if (pending || /\?\s*$/.test(last)) { awake = true; clearTimeout(awakeTimer); awakeTimer = setTimeout(() => { awake = false; if (!busy) setStatus(rest()) }, 12000) }
    if (!playing && !audioQueue.length) setStatus(rest())
    refresh()
  }
}

// Conversations started elsewhere (the phone, the other window, a test script) show here too, live.
// Silent: their voice plays where they were asked.
function follow () {
  const es = new EventSource(`/api/events?client=${CLIENT}`)
  es.onmessage = (m) => {
    let ev; try { ev = JSON.parse(m.data) } catch { return }
    if (busy) return // this page is in its own request; the server never runs two at once
    mirroring = true
    try { onEvent(ev) } finally { mirroring = false }
    if (ev.t === 'done') { if (!pending) setStatus(rest()); refresh() }
  }
}
follow()

// ---- controls ---------------------------------------------------------------------------------------
$('start').addEventListener('click', () => micStart().catch(() => { showError('No microphone: type instead.'); switchTo('Keyboard') }))
$('mic').addEventListener('click', () => { mic.muted = !mic.muted; renderMic(); setStatus(mic.muted ? 'off' : rest()); if (mic.muted) $('status').textContent = 'Microphone muted' })
$('stop').addEventListener('click', async () => {
  audioQueue.length = 0
  try { nowPlaying?.stop() } catch {}
  await fetch('/api/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
  setStatus(rest())
})
function switchTo (mode) {
  $('input-area').dataset.input = mode
  if (mode === 'Keyboard') $('type').focus()
}
$('to-keyboard').addEventListener('click', () => switchTo('Keyboard'))
$('to-voice').addEventListener('click', () => { switchTo('Conversation'); if (!mic.on) micStart().catch(() => showError('No microphone')) })
$('type-form').addEventListener('submit', (e) => {
  e.preventDefault()
  const text = $('type').value.trim()
  if (!text) return
  $('type').value = ''
  audioCtx ??= new AudioContext(); audioCtx.resume()
  if (!location) maybeLocate()
  ask({ text })
})
for (const b of document.querySelectorAll('.suggestion')) b.addEventListener('click', () => { audioCtx ??= new AudioContext(); audioCtx.resume(); maybeLocate(); ask({ text: b.dataset.say }) })
$('settings-btn').addEventListener('click', () => $('settings').showModal())
$('grant').addEventListener('click', () => post('/api/open-settings', { pane: 'disk' }).catch((e) => showError(e.message)))
$('grant-ax').addEventListener('click', () => post('/api/open-settings', { pane: 'accessibility' }).catch((e) => showError(e.message)))
// Location from the Mac itself (Location Services): macOS asks once; if refused, open the right pane.
$('allow-location').addEventListener('click', async () => {
  const b = $('allow-location'); b.disabled = true; b.textContent = 'Asking macOS…'
  const r = await post('/api/locate', {}).catch((e) => ({ ok: false, error: e.message }))
  b.disabled = false; b.textContent = 'Allow location'
  if (!r.ok) { showError('macOS gave no position: allow Jarvis in Location Services.'); post('/api/open-settings', { pane: 'location' }).catch(() => {}) }
  refresh()
})
// Settings > Location: opens macOS Location Services (Jarvis and Jarvis Location must both be on),
// then asks for the position again when the person comes back to Jarvis.
$('loc-open').addEventListener('click', () => {
  post('/api/open-settings', { pane: 'location' }).catch((e) => showError(e.message))
  window.addEventListener('focus', () => { post('/api/locate', {}).catch(() => {}).then(refresh) }, { once: true })
})
$('relaunch').addEventListener('click', () => post('/api/relaunch', {}).catch((e) => showError(e.message)))
async function post (url, body) { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Error'); return r.json() }
$('set-test').addEventListener('change', (e) => post('/api/settings', { testData: e.target.checked }).then(refresh))
$('set-real').addEventListener('change', (e) => post('/api/settings', { realSend: e.target.checked }).then(refresh))
$('set-phone').addEventListener('change', (e) => post('/api/settings', { phone: e.target.checked }).then(refresh))
$('set-city').addEventListener('change', (e) => post('/api/settings', { homeCity: e.target.value }).then(refresh))
// Email: the address first (Jarvis finds the servers and the provider's app password page), then
// the app password pasted, then a real login before anything is saved.
let mailStep = 'address'
$('mail-go').addEventListener('click', async () => {
  const b = $('mail-go'); const address = $('mail-address').value.trim()
  b.disabled = true
  try {
    if (mailStep === 'address') {
      const r = await post('/api/mail/lookup', { address })
      $('mail-steps').hidden = false
      $('mail-make').hidden = !r.appPasswords
      if (r.appPasswords) $('mail-make').href = r.appPasswords
      mailStep = 'password'; b.textContent = 'Connect'
      $('mail-pass').focus()
    } else {
      b.textContent = 'Connecting…'
      await post('/api/mail/connect', { address, password: $('mail-pass').value })
      $('mail-pass').value = ''; $('mail-steps').hidden = true; mailStep = 'address'; b.textContent = 'Continue'
      refresh()
    }
  } catch (e) { showError(e.message); if (mailStep === 'password') b.textContent = 'Connect' } finally { b.disabled = false }
})
$('mail-address').addEventListener('input', () => { mailStep = 'address'; $('mail-steps').hidden = true; $('mail-go').textContent = 'Continue' })
$('mail-off').addEventListener('click', () => post('/api/mail/disconnect', {}).then(refresh).catch((e) => showError(e.message)))
$('forget').addEventListener('click', () => post('/api/forget', {}).then(() => { for (const n of [...thread.children]) if (n.id !== 'empty') n.remove(); $('empty').hidden = false; current = null; pending = null; refresh() }).catch((e) => showError(e.message)))
$('photo-input').addEventListener('change', async (e) => {
  const f = e.target.files?.[0]
  if (!f) return
  try {
    const img = await createImageBitmap(f)
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height))
    const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale)
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
    await post('/api/photo', { image: c.toDataURL('image/jpeg', 0.88) })
    showError('')
    $('type').placeholder = 'Photo added. Ask about it'
    refresh()
  } catch (err) { showError(err.message) } finally { e.target.value = '' }
})
setStatus('off')
