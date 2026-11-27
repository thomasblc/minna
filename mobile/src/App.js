// Jarvis on a phone. The agent loop is the Mac's (core/agent.mjs), with the phone's own tools and
// only the models this phone has room for (src/features.js).
import { useEffect, useRef, useState, useCallback } from 'react'
import { SafeAreaView, View, Text as RNText, TextInput, Pressable, ScrollView, StyleSheet, Modal, Switch, Linking, KeyboardAvoidingView, Platform, AppState, Image, PermissionsAndroid, Share, useColorScheme, Alert } from 'react-native'
import { StatusBar } from 'expo-status-bar'
import { useFonts } from 'expo-font'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { colorModes, fontFiles, type, scale, radius, overlay } from './theme'
import { galleryItems } from './gallery'
import { useAudioRecorder } from 'expo-audio'
import * as SMS from 'expo-sms'
import * as ImagePicker from 'expo-image-picker'
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator'
import * as Location from 'expo-location'
import * as Contacts from 'expo-contacts/legacy' // the new API made getContactsAsync throw (Expo 58)
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio'
import * as sdk from '@qvac/sdk'
import { runTurn, primePrefix } from '../../core/agent.mjs'
import { seal, sameAsShown } from '../../core/seal.mjs'
import { validEmail } from '../../core/friends.mjs'
import { weather } from '../../core/web.mjs'
import { langOf } from '../../core/lang.mjs'
import { fastpath, fastAnswer } from '../../core/fastpath.mjs'
import { buildIcs, newUid, inviteText } from '../../core/invite.mjs'
import { eventLine, busySlots } from '../../core/calendar.mjs'
import { spanText } from '../../core/when.mjs'
import { lookup as mailLookup } from '../../core/mail/account.mjs' // pure JS: presets + Thunderbird's database
import { secureScreen, vaultStatus, vaultStore, vaultOpen, vaultDrop, memory, launchArgs, log, getState, setState, sendSms, takeAssist, onAssist, insets, externalDir, sendWhatsApp, senderReady, openSenderSettings, notificationAccess, openNotificationAccess, testCalendar, calendars, calCreate, calEvent, calUpdate, calCancel, calEvents, contactSave, contactRead, contactDelete, calAccess, clearLog, p2pIdentityLoad, p2pIdentitySave, writeTestFile, deleteTestFile } from 'jarvis-native'
import { Directory, Paths } from 'expo-file-system'
import { FEATURES, PROFILE, load, unload, use, prepare, setStandby, onDemand, onChange, getStatus, modelId, setEnabled, enabled, recoverFromCrash, loadedBrainFile } from './features'
import { walletBalances, watchIncoming, checkPayment, createPhoneToolbox, locateQuietly, forgetContacts } from './toolbox'
import { debugLogSwitch, contentOn, hide } from './logcontent'
import * as bare from 'jarvis-bare'
import * as SecureStore from 'expo-secure-store'
import { File } from 'expo-file-system'
import { RECORDING, micAllowed, audioMode, cleanWav, readFile, play, stopPlaying, wav, wavPath } from './audio'

// Colours and styles come from the QVAC Library 2.0 tokens (src/theme.js), in Dark (default) or Light.
// App sets C and s for the current mode at the start of each render; every component below is drawn
// inside that render, so they all read the same mode.
// Geist has no Greek letters except a few symbols (ω, Ω, μ, π...): a Greek street name came out as
// "ΑγοράΩς" on the iPhone, some letters from Geist, the rest from the system font. Text with Greek
// is shown in the system font as a whole; everything else keeps Geist.
const GREEK = /[\u0370-\u03FF\u1F00-\u1FFF]/
const SYSTEM_FONT = { fontFamily: Platform.OS === 'ios' ? 'System' : 'sans-serif' }
const hasGreek = (c) => (typeof c === 'string' ? GREEK.test(c) : Array.isArray(c) ? c.some(hasGreek) : false)
function Text ({ style, children, ...rest }) {
  return <RNText style={hasGreek(children) ? [style, SYSTEM_FONT] : style} {...rest}>{children}</RNText>
}

const paletteFor = (m) => { const k = colorModes[m]; return { mode: m, k, bg: k.Surface.page, card: k.Surface['primary-elevated'], raised: k.Surface.primary, line: k.Border.primary, text: k.Text['body-primary'], muted: k.Text['body-secondary'], acc: k.Text.action, bad: k.Text.error, ink: k.Text['on-action'] } }
const THEMES = Object.fromEntries(['dark', 'light'].map((m) => { const c = paletteFor(m); return [m, { C: c, s: makeStyles(c) }] }))
let { C, s } = THEMES.dark

const JS_LOADED = Date.now() // probes time friends against the JS start
const args = (() => { try { return launchArgs() } catch { return [] } })()
// A fatal JS error is written to jarvis.log before the app stops: the iOS crash report only says
// "abort", never the message.
try {
  const prev = global.ErrorUtils?.getGlobalHandler?.()
  global.ErrorUtils?.setGlobalHandler?.((e, fatal) => {
    try { log(`JS ${fatal ? 'FATAL' : 'error'} ${e?.message || e} | ${String(e?.stack || '').split('\n').slice(0, 8).join(' / ')}`) } catch {}
    prev?.(e, fatal)
  })
} catch {}
const arg = (name, d) => { const a = args.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : d }
debugLogSwitch(arg('debug-log', undefined))
// Thinking cap per step: a phone makes about 44 tokens a second (iPhone 13). 128 on Android (CPU,
// about 11 tokens a second) cut a route from 27.6 to 18.1 s but picked upcoming_birthdays for "move my
// 12:30" and "is Marc free" in the showcase (Seeker 2026-11-18): 256 everywhere. --think=N overrides.
const THINK = Number(arg('think', 256))
// Android: the cap for the steps after the first (see ctx.thinkAfter in core/agent.mjs). --think-after=N.
const THINK_AFTER = Platform.OS === 'android' ? Number(arg('think-after', 96)) : null
// Plain English look-ups (weather, a contact, a route, the calendar, the balance) are routed by our code
// with no model step (core/intent.mjs). --direct=off sends them to the model, for the speed bench.
const DIRECT = arg('direct', 'on') !== 'off'
// The prompt carries the day, not the hour: it then changes once a day, and its primed cache (a file
// the SDK writes under .qvac/kv-cache) is read back at the next launch instead of reading the whole
// prompt again (24 s on the Seeker). --prompt-day=off: the hour again, primed at every launch.
const PROMPT_DAY = arg('prompt-day', 'on') !== 'off'
// Android tests: --llm=cpu or --llm=gpu pins where BotPsy runs (kept for the next launches).
// Extra llama.cpp keys after commas: --llm=cpu,threads=4,poll=50
// Speed tests: --brain=<file> picks another published BotPsy GGUF listed in core/model-manifest.mjs
// (kept; a file not listed falls back to the default), --brain=default goes back.
if (arg('brain', '')) setState('brain.file', /^botpsy-0\.8b-[a-z0-9_-]+\.gguf$/.test(arg('brain')) ? arg('brain') : null)
// Speed tests: --brain-local=<file> loads BotPsy from <app files>/brain/<file> (pushed by adb, e.g. a
// Q4_0 made from the published bf16); --brain-local=off: the published download; --brain-local=default:
// the Q4_0 when it is on the phone, else the download (features.js localBrain).
if (arg('brain-local', '')) setState('brain.local', /^[a-z0-9_.-]+\.gguf$/i.test(arg('brain-local')) ? arg('brain-local') : arg('brain-local') === 'off' ? 'off' : null)
// --writer=on|off: after a plain look-up, BotPsy writes the answer with no thinking (kept).
if (arg('writer', '')) setState('phone.writer', arg('writer') === 'on')
if (arg('llm', '') === 'auto') setState('llm.place', null)
else if (arg('llm', '')) {
  const [where, ...kv] = arg('llm').split(',')
  // Only numeric placement keys: this value is spread into every model's config.
  // Speed tests may also set the CPU keys the SDK accepts: threads-batch, ubatch-size, batch-size,
  // flash-attn (on/off/auto), cache-type-k/v (f16, q8_0, q4_0), cpu-mask (hex).
  const NUM = ['gpu_layers', 'threads', 'poll', 'threads-batch', 'ubatch-size', 'batch-size']
  const STR = { 'flash-attn': /^(on|off|auto)$/, 'cache-type-k': /^(f16|q8_0|q4_0)$/, 'cache-type-v': /^(f16|q8_0|q4_0)$/, 'cpu-mask': /^(0x)?[0-9a-f]{1,4}$/i }
  const extra = Object.fromEntries(kv.map((x) => x.split('=')).filter(([k, v]) => v !== undefined && v !== '' && ((NUM.includes(k) && !isNaN(+v)) || STR[k]?.test(v))).map(([k, v]) => [k, NUM.includes(k) ? +v : v]))
  setState('llm.place', { ...(where === 'cpu' ? { device: 'cpu', gpu_layers: 0 } : { device: 'gpu', gpu_layers: 99 }), ...extra })
}

// --images=threads=4,flash_attn=1 (Android): stable-diffusion.cpp settings for SDXS, kept. 'auto' clears.
// --pim=test: calendar and contact tests touch only the local "Jarvis Test" calendar and contacts
// named "Jarvis Test ..." (never Thomas's real ones). --pim=off goes back to the real ones.
// Fails closed: until the test calendar exists (or if it cannot be made) the test sees no calendar, never the real one.
if (arg('pim', '') === 'test') setState('pim.test', { calendarId: -1, until: Date.now() + 3 * 36e5 }), (Platform.OS === 'ios' ? calAccess(true) : Promise.resolve()).then(() => testCalendar()).then((id) => { setState('pim.test', { calendarId: id, until: Date.now() + 3 * 36e5 }); log(`PIM test calendar ${id}`) }).catch((e) => log(`PIM test calendar failed ${e?.message || e}`))
else if (arg('pim', '') === 'off') setState('pim.test', null)
// Test mode ends by itself 3 hours after the test started.
else if (getState('pim.test', null)?.until && Date.now() > getState('pim.test', null).until) setState('pim.test', null)
// --me-email=<address>: the address this phone shares with a friend who asks (no mail account needed).
if (arg('me-email', '')) { try { setState('me.email', validEmail(decodeURIComponent(arg('me-email', '')))) } catch {} }
if (arg('images', '') === 'auto') setState('images.cfg', null)
else if (arg('images', '')) {
  const cfg = {}
  for (const [k, v] of arg('images').split(',').map((x) => x.split('='))) {
    if (k === 'threads' && /^\d{1,2}$/.test(v)) cfg.threads = +v
    if (['flash_attn', 'diffusion_fa', 'mmap'].includes(k)) cfg[k] = v === '1' || v === 'true'
  }
  setState('images.cfg', cfg)
}

// What Jarvis may use on this phone. iOS asks once; after a refusal only the Settings app can change it.
const PERMS = {
  location: { label: 'Location', get: () => Location.getForegroundPermissionsAsync(), ask: () => Location.requestForegroundPermissionsAsync() },
  contacts: { label: 'Contacts', get: () => Contacts.getPermissionsAsync(), ask: () => Contacts.requestPermissionsAsync() },
  microphone: { label: 'Microphone', get: () => getRecordingPermissionsAsync(), ask: () => requestRecordingPermissionsAsync() }
}
// Android: SMS too (Jarvis sends the text itself after the yes, and reads the inbox).
if (Platform.OS === 'android') {
  const P = PermissionsAndroid.PERMISSIONS
  PERMS.sms = {
    label: 'SMS',
    get: async () => ({ granted: (await PermissionsAndroid.check(P.SEND_SMS)) && (await PermissionsAndroid.check(P.READ_SMS)) }),
    ask: async () => { const r = await PermissionsAndroid.requestMultiple([P.SEND_SMS, P.READ_SMS]); return { granted: Object.values(r).every((v) => v === 'granted'), status: Object.values(r).includes('never_ask_again') ? 'denied' : 'ask', canAskAgain: !Object.values(r).includes('never_ask_again') } }
  }
}
// Android: the calendar (read_calendar, create_event, change_event) and writing contacts (save_contact).
if (Platform.OS === 'android') {
  const P = PermissionsAndroid.PERMISSIONS
  const ask = async (list) => { const r = await PermissionsAndroid.requestMultiple(list); return { granted: Object.values(r).every((v) => v === 'granted'), status: Object.values(r).includes('never_ask_again') ? 'denied' : 'ask', canAskAgain: !Object.values(r).includes('never_ask_again') } }
  PERMS.calendar = {
    label: 'Calendar',
    get: async () => ({ granted: (await PermissionsAndroid.check(P.READ_CALENDAR)) && (await PermissionsAndroid.check(P.WRITE_CALENDAR)) }),
    ask: () => ask([P.READ_CALENDAR, P.WRITE_CALENDAR])
  }
}
// iOS: the calendar (EventKit full access, asked once like the others).
if (Platform.OS === 'ios') {
  PERMS.calendar = { label: 'Calendar', get: async () => ({ granted: (await calAccess(false)) === 'granted' }), ask: async () => { const st = await calAccess(true); return { granted: st === 'granted', status: st, canAskAgain: st === 'ask' } } }
}
// Android: two switches that only the system Settings can turn on (a deep link opens the right
// screen). `manual`: never asked by a test run.
if (Platform.OS === 'android') {
  PERMS.messages = { label: 'Notifications', manual: true, get: async () => ({ granted: notificationAccess() }), ask: async () => { openNotificationAccess(); return { granted: false } } }
  PERMS.sender = { label: 'Accessibility', manual: true, get: async () => ({ granted: senderReady() }), ask: async () => { openSenderSettings(); return { granted: false } } }
}
// Android, first launch: every access in one go, before the first question needs it. One tap per
// system dialog and nothing else to find. Returns what was granted.
async function askAllOnce () {
  if (Platform.OS !== 'android' || getState('android.asked')) return null
  const P = PermissionsAndroid.PERMISSIONS
  const r = await PermissionsAndroid.requestMultiple([P.RECORD_AUDIO, P.ACCESS_FINE_LOCATION, P.ACCESS_COARSE_LOCATION, P.READ_CONTACTS, P.WRITE_CONTACTS, P.SEND_SMS, P.READ_SMS, P.READ_CALENDAR, P.WRITE_CALENDAR].filter(Boolean)).catch(() => null)
  setState('android.asked', true)
  return r
}
async function permStates () {
  const out = {}
  for (const [k, p] of Object.entries(PERMS)) { try { const r = await p.get(); out[k] = r.granted ? 'on' : r.canAskAgain === false || r.status === 'denied' ? 'denied' : 'ask' } catch { out[k] = 'ask' } }
  return out
}

// Other apps Jarvis works with, and where to get them (App Store ids checked 2026-11-17).
const APPS = {
  whatsapp: { scheme: 'whatsapp://', store: 'https://apps.apple.com/app/id310633997', label: 'WhatsApp' }
}
// Android: WhatsApp only answers whatsapp://send (bare whatsapp:// resolves to nothing).
if (Platform.OS === 'android') Object.assign(APPS.whatsapp, { scheme: 'whatsapp://send', store: 'market://details?id=com.whatsapp' })
async function installedApps () {
  const out = {}
  for (const [k, a] of Object.entries(APPS)) out[k] = await Linking.canOpenURL(a.scheme).catch(() => false)
  return out
}

// Jarvis's code in the SDK's Bare worker (email now, P2P friends next). The SDK wants a model file
// to load even for a plugin with no model: a small anchor file stands in.
async function startBare () {
  const anchor = new File(Paths.document, 'jarvis-bare.anchor')
  if (!anchor.exists) { anchor.create(); anchor.write('jarvis-bare') }
  return bare.start(decodeURIComponent(anchor.uri.replace(/^file:\/\//, '')))
}

// The email account: settings in UserDefaults, the app password in the iOS Keychain. The IMAP and
// SMTP client itself runs in the Bare worker (React Native has no TLS sockets).
// Every secret uses the same options: on iOS the Keychain item opens only while the phone is
// unlocked and never leaves this device (no backup, no iCloud Keychain). Android ignores the field.
const SECURE = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const mailBox = {
  conf: getState('mail.conf'),
  connected () { return !!this.conf },
  async password () {
    const v = await SecureStore.getItemAsync('mail.password', SECURE)
    // A password saved before these options were set is saved again once with them.
    if (v && !getState('secure.thisDeviceOnly')) { await SecureStore.setItemAsync('mail.password', v, SECURE).catch(() => {}); setState('secure.thisDeviceOnly', true) }
    return v
  },
  // One retry: the first IMAP connection after launch can time out while the worker and TLS warm up
  // (seen on the iPhone: 20 s, then an error the model had to work around).
  async read (query) {
    const t0 = Date.now()
    await startBare()
    const once = async () => {
      const t1 = Date.now()
      const r = await bare.mailRead(this.conf, await this.password(), query)
      const t = r.timing || {}
      // Numbers only: worker = waiting for the Bare worker, rpc = call time minus the worker's own total.
      log(`MAIL timing worker ${t1 - t0} ms, rpc ${Date.now() - t1 - (t.total || 0)}, open ${t.open}, login ${t.login}, list ${t.list}, select ${t.select}, search ${t.search}, fetch ${t.fetch}, other ${t.other}, total ${t.total}, n ${(r.mails || []).length}, reused ${t.reused ? 1 : 0}, bytes ${t.bytes ?? '?'}`)
      return r.mails
    }
    try { return await once() } catch (e) {
      log(`MAIL read failed once (${e?.name || 'Error'}), retrying`)
      return await once()
    }
  },
  async send (mail) { await startBare(); return bare.mailSend(this.conf, await this.password(), mail) },
  // Opens (or checks) the IMAP connection before the first question; never throws. Numbers only.
  async warm (why) {
    try {
      await startBare()
      const r = await bare.mailWarm(this.conf, await this.password())
      log(`MAIL warm (${why}) ${r?.ok ? 'ready' : 'failed'} ${JSON.stringify(r?.timing || {})}`)
    } catch (e) { log(`MAIL warm (${why}) failed (${e?.name || 'Error'})`) }
  },
  async connect (address, password) {
    await startBare()
    const { conf } = await bare.mailConnect(address, password)
    await SecureStore.setItemAsync('mail.password', String(password).replace(/\s+/g, ''), SECURE); setState('secure.thisDeviceOnly', true)
    setState('mail.conf', conf); this.conf = conf
    return conf
  },
  async disconnect () { setState('mail.conf', null); this.conf = null; await bare.mailClose().catch(() => {}); await SecureStore.deleteItemAsync('mail.password', SECURE).catch(() => {}) }
}

// When this JS started: the FRIENDS online lines say how long after launch a friend connected.
const BOOT_AT = Date.now()
// Friends' Jarvis over Hyperswarm, in the Bare worker. Identity and friends in Documents/p2p.
const friendsBox = {
  started: false,
  dir () { return decodeURIComponent(new Directory(Paths.document, 'p2p').uri.replace(/^file:\/\//, '')).replace(/\/$/, '') },
  // What a friend's Jarvis may hear: the busy hours of the next 7 days from the phone's own
  // calendar (day and hours only, never titles), or the slots set by hand where there is no calendar.
  async busy () {
    if (Platform.OS !== 'android' || !(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_CALENDAR))) return getState('busy', [])
    const now = Date.now()
    // Today and the next 6 days, whole days: each weekday once (a friend asks by weekday name).
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const list = await calEvents(now, new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7).getTime(), getState('pim.test', null)?.calendarId ?? null).catch(() => null)
    if (!list) return getState('busy', [])
    // The user's own calendars only (not calendars others share), and only time marked busy.
    const own = new Set((await calendars().catch(() => [])).filter((c) => c.primary || c.name === c.account || c.accountType === 'LOCAL').map((c) => c.id))
    return busySlots(list.filter((e) => e.busy !== false && (getState('pim.test', null) || own.has(e.calendarId))))
  },
  // The P2P identity on Android: kept encrypted by a Keystore key (JarvisKeys.kt), never in the p2p
  // folder. undefined: not available here (iOS for now), the worker keeps it in the folder as before;
  // null: none yet, the worker makes one and hands it back to be kept.
  // A kept identity that cannot be read stops friends (an error), never makes a new one: a new identity
  // would end every pairing for good.
  // offReason: why friends are off, for Settings. 'locked': the iPhone was not unlocked since it
  // started (try again later, never reset); 'damaged': the key cannot be read (try again, or reset);
  // 'unsaved': a new key could not be kept (until Jarvis restarts).
  async identity () {
    if (this.forceNew) return null // the user chose Reset key: a new one replaces the unreadable one
    let kept
    try { kept = await p2pIdentityLoad() } catch (e) {
      this.offReason = /unlocked/i.test(String(e?.message)) ? 'locked' : 'damaged'
      throw new Error(this.offReason === 'locked' ? 'Friends wait until the phone is unlocked once.' : 'The friends identity on this phone could not be read, so friends are off.')
    }
    if (kept === undefined) return undefined
    const old = new File(Paths.document, 'p2p', 'identity.json')
    if (kept) {
      let id = null; try { id = JSON.parse(kept) } catch {}
      if (!(id?.secretKey && id?.publicKey)) { this.offReason = 'damaged'; throw new Error('The friends identity on this phone is damaged, so friends are off.') }
      // A plaintext copy left by a move that stopped halfway (the app died before deleting it).
      if (old.exists) {
        try {
          const was = JSON.parse(await old.text())
          if (was?.secretKey === id.secretKey) { old.delete(); log('FRIENDS plaintext copy of the identity deleted') } else log('FRIENDS a different identity file is still in the p2p folder: left as it is')
        } catch { log('FRIENDS the p2p identity file could not be checked') }
      }
      return id
    }
    // An identity made before (in the p2p folder) moves into the Keystore, then the file goes.
    if (!old.exists) return null
    try {
      const id = JSON.parse(await old.text())
      if (id?.secretKey && id?.publicKey && !(await p2pIdentitySave(JSON.stringify(id)))) {
        const back = JSON.parse((await p2pIdentityLoad()) || 'null')
        if (back?.secretKey === id.secretKey) { old.delete(); log('FRIENDS identity moved into the Keystore'); return id }
      }
    } catch {}
    log('FRIENDS identity could not be moved: kept in the p2p folder')
    return undefined // nothing lost: the worker reads the file as before
  },
  // One start at a time: two at once (the launch and a question to a friend) could both see no
  // identity and make two.
  start () {
    if (this.started) return Promise.resolve()
    // A new identity that could not be kept: friends stay off for this session (a retry would run
    // on that unsaved identity, gone at the next launch).
    if (this.failed) return Promise.reject(new Error('The friends identity could not be kept on this phone, so friends are off.'))
    this.starting ??= this.startNow().finally(() => { this.starting = null })
    return this.starting
  },
  async startNow () {
    await startBare()
    const identity = await this.identity()
    this.kept = identity
    const r = await bare.friendsStart(this.dir(), getState('me.name', 'Me'), await this.busy(), identity)
    if (r.created) {
      const err = await p2pIdentitySave(JSON.stringify(r.created), { replace: !!this.forceNew }).catch((e) => String(e?.message || e))
      this.forceNew = false
      log(err ? `FRIENDS new identity not kept: ${err}` : 'FRIENDS new identity kept in the Keystore')
      // Not kept: friends made now would be lost at the next launch. Friends stay off instead.
      if (err) { this.failed = true; this.offReason = 'unsaved'; throw new Error('The friends identity could not be kept on this phone, so friends are off.') }
      this.kept = r.created
    }
    this.started = true
    this.offReason = null
    this.publicKey = r.publicKey
    log(`FRIENDS started, ${r.friends.length} friend(s)${identity !== undefined ? ', identity from the Keystore' : ''}`)
  },
  /** Settings > Try again: read the key again (a one-off error, or the phone now unlocked). */
  retry () {
    if (this.offReason === 'unsaved') return Promise.reject(new Error('Restart Jarvis to try again.'))
    this.offReason = null
    return this.start()
  },
  /**
   * Settings > Reset key, after a warning: a new identity replaces one that cannot be read, and every
   * pairing ends. The key is read once more first: a key that reads now is never replaced.
   */
  async resetIdentity () {
    if (this.offReason !== 'damaged') throw new Error('Only a damaged key can be reset.')
    try {
      const k = await p2pIdentityLoad()
      let id = null; try { id = JSON.parse(k || 'null') } catch {}
      if (id?.secretKey && id?.publicKey) { this.offReason = null; return this.start() }
    } catch (e) { if (/unlocked/i.test(String(e?.message))) { this.offReason = 'locked'; throw new Error('Friends wait until the phone is unlocked once.') } }
    this.forceNew = true
    return this.start()
  },
  /** The calendar changed (or an hour passed): the friends' answers follow it. */
  async refreshBusy () { if (this.started) await bare.friendsStart(this.dir(), getState('me.name', 'Me'), await this.busy(), this.kept).catch(() => {}) },
  async ask (friend, intent, payload, ms) { await this.start(); return bare.friendsAsk(friend, intent, payload, ms) },
  // The worker hands each note out once (friendsList empties its queue): every caller goes through
  // here and the notes always reach onNotes (the chat and the log), whoever asked for the list.
  async list () {
    await this.start()
    const l = await bare.friendsList()
    if (l.notes?.length) { try { this.onNotes?.(l.notes) } catch {} }
    if (l.asks?.length) { try { this.onAsked?.(l.asks) } catch {} }
    if (l.contactRequests?.length) { try { this.onContactRequest?.(l.contactRequests) } catch {} }
    if (l.payments?.length) { try { this.onPayment?.(l.payments) } catch {} }
    return l
  },
  async invite (name) { await this.start(); return (await bare.friendsInvite(name)).code },
  async accept (code, name) { await this.start(); return (await bare.friendsAccept(code, name)).friend },
  async remove (publicKey) { await this.start(); return (await bare.friendsRemove(publicKey)).removed },
  async rename (publicKey, name) { await this.start(); return (await bare.friendsRename(publicKey, name)).name },
  async respondContact (requestId, value, none = false) { return (await bare.friendsRespondContact(requestId, value, none)).shared }
}

// The writer role on a phone (getState('phone.writer')): after a plain look-up, BotPsy itself
// writes the spoken answer from the results with no thinking, in one short call, instead of a
// second thinking step over the whole tool prompt.
async function phoneAnswer ({ system, user, onDelta = null, onRequest = null, predict = 160 }) {
  const id = modelId('brain')
  if (!id) return { text: '' }
  const run = sdk.completion({ modelId: id, history: [{ role: 'system', content: system.replace("on the user's Mac", 'on the user\'s phone') }, { role: 'user', content: user }], stream: true, kvCache: false, captureThinking: true, generationParams: { temp: 0.3, top_p: 0.95, top_k: 20, seed: 7, predict, reasoning_budget: 0 } })
  onRequest?.(run.requestId)
  let lead = true
  for await (const ev of run.events) {
    if (ev.type !== 'contentDelta' || !ev.text || !onDelta) continue
    if (lead && !ev.text.trim()) continue
    lead = false
    onDelta(ev.text)
  }
  const f = await run.final
  return { text: String(f?.contentText || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim() }
}

const toolbox = createPhoneToolbox({ mail: mailBox, friends: friendsBox })
// Tools a request may use now: no email tools until an account is connected (BotPsy would try them).
// Tools whose results are other people's data (messages, contacts, the screen): logged as a length only.
const PRIVATE = new Set(['friend_free_slots', 'ask_friend_availability', 'wallet_balance', 'send_crypto', 'read_messages', 'read_emails', 'find_contact', 'upcoming_birthdays', 'look_at_screen', 'look_at_photo', 'get_location', 'read_calendar', 'save_contact', 'create_event', 'change_event'])
// A request that stands on its own goes to the model with no history: with the last answers in view,
// BotPsy copied them ("16 minutes away") instead of calling the tool (5 of 20 requests on the iPhone,
// 2026-11-18), and every past message is read again before the answer (seconds on a phone CPU).
// Anything that points back keeps the conversation: a pronoun, "there", "and tomorrow?", "same", and
// any answer to a question Jarvis just asked ("Sarah Kim", "3 pm", "0.01").
const FOLLOW_UP = /\b(it|its|that|those|these|there|him|her|his|them|they|he|she|same|again|also|too|instead|else|another|previous|what about|how about|yes|ok|okay)\b|\bthis\b(?!\s+(week|weekend|morning|afternoon|evening|month|year|time))|^\s*(and|or|then)\b|^\W*[\w.,]+\W*$|(?<![\p{L}])(lui|leur|elle|elles|ça|cela|là|là-bas|y aller|aussi|pareil|encore|autre|oui|plutôt|précédent|et si|et pour|et demain)(?![\p{L}])|^\s*et\b/iu
const toolsNow = () => toolbox.names.filter((n) => (mailBox.connected() || !['read_emails', 'send_email'].includes(n)) && (getState('friends.count', 0) > 0 || !['ask_friend_availability', 'friend_free_slots'].includes(n)) && (getState('wallet.address') || !['wallet_balance', 'send_crypto'].includes(n)))
const crashed = recoverFromCrash()

export default function App () {
  const [fontsReady] = useFonts(fontFiles)
  const system = useColorScheme()
  // --look=dark|light (signed launch, for screenshots): this launch only, the saved choice stays.
  const [look, setLookRaw] = useState(['dark', 'light', 'system'].includes(arg('look', '')) ? arg('look', '') : getState('ui.look', 'dark')) // 'dark' | 'light' | 'system'
  const setLook = (v) => { setLookRaw(v); setState('ui.look', v) }
  ;({ C, s } = THEMES[look === 'system' ? (system === 'light' ? 'light' : 'dark') : look])
  const [features, setFeatures] = useState(getStatus())
  const [items, setItems] = useState(arg('gallery', '') ? galleryItems(arg('gallery')) : crashed ? [{ k: 'note', text: `${FEATURES[crashed].label} was turned off: it stopped Jarvis last time.` }] : [])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [photo, setPhoto] = useState(null) // { uri, path } of the photo the next request is about
  const [listening, setListening] = useState(false)
  const [settings, setSettingsRaw] = useState(args.includes('--settings') || !!arg('settings-tab', ''))
  // Settings opens on Setup while something there is not connected, else on the tab used last.
  const setSettings = (v) => {
    if (v) {
      const missing = !mailConf || Object.values(perms).some((x) => x !== 'on')
      const last = getState('settings.tab', 'setup')
      setTab(missing || !SETTINGS_TABS.some(([k]) => k === last) ? 'setup' : last)
    }
    setSettingsRaw(v); if (v && friendsBox.started) refreshFriends()
  }
  const [mem, setMem] = useState(null)
  const [perms, setPerms] = useState({})
  const [apps, setApps] = useState({})
  // Android draws edge to edge: pad by the status and navigation bars (read once the window exists).
  const [bars, setBars] = useState({ paddingTop: 0, paddingBottom: 0 })
  useEffect(() => { if (Platform.OS !== 'android') return; let tries = 0; const read = () => { const i = insets(); if (i.top || i.bottom) setBars({ paddingTop: i.top, paddingBottom: i.bottom }); else if (++tries < 30) setTimeout(read, 100) }; read() }, [])
  const [mailConf, setMailConf] = useState(mailBox.conf)
  const [wallet, setWallet] = useState({ address: getState('wallet.address'), busy: false, error: null, confirmDrop: false, phrase: null, restore: null })
  // Settings has two tabs on Android: the phone, and the wallet (what it holds).
  const [tab, setTab] = useState(() => { const t = arg('settings-tab', '') || getState('settings.tab', 'setup'); return SETTINGS_TABS.some(([k]) => k === t) ? t : 'setup' })
  const pickTab = (k) => { setTab(k); setState('settings.tab', k) }
  const [holdings, setHoldings] = useState(null) // { usdt, eth, at } | { error } | null
  async function refreshHoldings () {
    const a = getState('wallet.address'); if (!a) { setHoldings(null); return }
    setHoldings((h) => ({ ...(h || {}), loading: true }))
    try { setHoldings(await walletBalances(a)) } catch { setHoldings({ error: 'The test network did not answer.' }) }
  }
  useEffect(() => { if (settings && tab === 'wallet') refreshHoldings() }, [settings, tab, wallet.address])
  // No screenshot or screen recording while the recovery phrase is on screen.
  useEffect(() => { secureScreen(!!wallet.phrase || wallet.restore != null) }, [wallet.phrase, wallet.restore])
  const [friendList, setFriendList] = useState([])
  const [p2pOn, setP2pOn] = useState(false) // the friends worker is running (header shows P2P)
  const [friendCode, setFriendCode] = useState(null) // { mine?, input?, busy, error }
  const [friendsOff, setFriendsOff] = useState(null) // friendsBox.offReason: why friends are off, or null
  const showFriendsOff = () => setFriendsOff(friendsBox.offReason || null)
  const lastFriends = useRef('')
  async function refreshFriends () {
    try {
      const l = await friendsBox.list()
      setP2pOn(!!friendsBox.started)
      if (payQueue.current.length) retryPayments(new Set(l.friends.filter((f) => f.online).map((f) => f.name)))
      // The state (a disk write) and the list (a re-render) only when something changed.
      const key = JSON.stringify(l.friends.map((f) => [f.name, f.online, f.near, f.met]))
      if (key === lastFriends.current) return
      lastFriends.current = key
      const on = l.friends.filter((f) => f.online).length
      if (on !== onlineCount.current) { onlineCount.current = on; log(`FRIENDS online ${on} of ${l.friends.length}, ${Date.now() - BOOT_AT} ms after launch`) }
      setFriendList(l.friends); setState('friends.count', l.friends.length); setState('friends.names', l.friends.map((f) => f.name).filter(Boolean)); ctx.current.tools = toolsNow(); ctx.current.friends = getState('friends.names', [])
    } catch {}
  }
  // Every second while Jarvis is on screen: a friend's chip turns online or offline within a second
  // of the connection (it lagged up to 4 s behind the other phone), and a friend's question shows at
  // once. One small worker call, no write or re-render when nothing changed. Every 4 s in the background.
  const onlineCount = useRef(-1)
  useEffect(() => {
    let n = 0
    let busy = false // a slow worker answer is not stacked with the next ones
    const t = setInterval(() => {
      n++
      if (!friendsBox.started || busy) return
      if (AppState.currentState === 'active' || n % 4 === 0) { busy = true; refreshFriends().finally(() => { busy = false }) }
    }, 1000)
    // Back on screen: friends who are away are dialed again (a phone asleep may have lost them), and
    // the mail connection is checked, so the next question does not wait on a dead one.
    // Android leaves the screen for a fraction of a second during some requests: only a real absence counts.
    let awayAt = 0
    // iOS takes back a suspended app's sockets: after a lock the swarm kept a dead socket and stayed
    // deaf until a relaunch. So on iOS the swarm stops cleanly on leaving the screen and starts again
    // with a fresh socket on return (the worker serialises the two, so a 3 s lock is safe). Android
    // keeps the swarm running: a friend may ask while its screen is off.
    let paused = false
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background') {
        awayAt = Date.now()
        if (Platform.OS === 'ios' && friendsBox.started) {
          paused = true
          bare.friendsSuspend().then((r) => log(`FRIENDS suspend ${r?.ms ?? '?'} ms${r?.suspended ? '' : ', not suspended'}`)).catch((e) => log(`FRIENDS suspend failed: ${e?.name || 'Error'}`))
        }
        return
      }
      if (st !== 'active') return
      const resumed = paused
      if (paused) {
        paused = false
        const t = Date.now()
        bare.friendsResume().then(async (r) => {
          log(`FRIENDS resume ${r?.ms ?? '?'} ms${r?.suspended ? ', still suspended' : ''}`)
          // How long until a friend shows online again (none: nothing to wait for).
          for (let i = 0; i < 240; i++) {
            const l = await friendsBox.list().catch(() => null)
            if (!l?.friends?.length) return
            if (l.friends.some((f) => f.online)) { log(`FRIENDS back online ${Date.now() - t} ms after resume`); return }
            await new Promise((res) => setTimeout(res, 250))
          }
          log('FRIENDS not back online 60 s after resume')
        }).catch((e) => log(`FRIENDS resume failed: ${e?.name || 'Error'}`))
      }
      if (!awayAt || Date.now() - awayAt < 20e3) return
      awayAt = 0
      // After a resume the worker already dials everyone; the wake probe is for a swarm that kept running.
      if (friendsBox.started && !resumed) bare.friendsWake().then((r) => { if (r?.away) log(`FRIENDS wake: ${r.away} away, dialing again`) }).catch(() => {})
      if (mailBox.conf) mailBox.warm('resume')
    })
    return () => { clearInterval(t); sub.remove() }
  }, [])
  // A friend's Jarvis asked whether this user is free: a quiet line in the chat. The time and the
  // answer only (both from our own code: the allowlisted "when" and our busy slots), never in the log.
  useEffect(() => {
    friendsBox.onAsked = (asks) => {
      for (const a of asks) {
        if (a.kind === 'slots') {
          add({ k: 'note', text: `${a.from} asked when you're free ${a.when}. Shared: ${(a.shared || []).length ? a.shared.join(', ') : 'nothing free'}.` })
        } else {
          const said = String(a.answer || '') === 'free' ? 'free' : String(a.answer || '').replace(/^busy /, 'busy, ')
          add({ k: 'note', text: `${a.from} asked if you're free ${a.when}. Answered: ${said}.` })
        }
        log(`FRIENDS asked by a friend (${hide(String(a.when || ''))})`)
      }
    }
    // A friend's Jarvis asks for this user's email: a card, Share or Don't share; nothing leaves without
    // the tap, and the card expires with the request (2 minutes).
    // A tool waiting on a friend (the email they may share) says so in the chat.
    // keep: a result line that stays ("Alex shared ..."); otherwise a waiting line, removed at the turn's end.
    ctx.current.onStatus = (text, keep = false) => add({ k: 'note', ...(keep ? {} : { status: true }), text: String(text).slice(0, 120) })
    friendsBox.onContactRequest = (reqs) => {
      for (const r of reqs) {
        // A friend wants to send USD₮: this phone's own wallet address only, never one typed or read.
        if (r.field === 'wallet') {
          const address = getState('wallet.address', null)
          log('FRIENDS wallet address request received')
          // No wallet here: the friend hears so at once, no card to dismiss.
          if (!address) { friendsBox.respondContact(r.requestId, null, true).catch(() => {}); continue }
          add({ k: 'share', field: 'wallet', requestId: r.requestId, from: String(r.from || 'A friend').slice(0, 40), value: address, expiresAt: r.expiresAt })
          continue
        }
        const email = myEmail()
        log('FRIENDS contact request received')
        // No address to share on this phone: declined at once, no card to dismiss.
        if (!email) { friendsBox.respondContact(r.requestId, null).catch(() => {}); continue }
        add({ k: 'share', requestId: r.requestId, from: String(r.from || 'A friend').slice(0, 40), email, value: email, expiresAt: r.expiresAt })
      }
    }
  }, [])
  // The address this user shares with a friend: the connected mail account, or one set for sharing.
  const myEmail = () => mailBox.conf?.address || getState('me.email', null)
  const stopWatch = useRef(null)
  // Payment notices to friends not yet delivered (friend offline): retried when they are back.
  const payQueue = useRef([])
  async function tellPayment (n) {
    const r = await friendsBox.ask(n.friend, 'payment_sent', n.payload, 8000).catch(() => null)
    if (r?.answer === 'delivered') { log('WALLET friend told'); return true }
    // Refused (too many, no card there): not retried. Unreachable: kept for when they are back.
    if (r?.answer === 'refused') return false
    if (!payQueue.current.some((x) => x.payload.hash === n.payload.hash)) payQueue.current.push(n)
    log('WALLET friend not told yet: kept for when it is back online')
    return false
  }
  const retrying = useRef(false)
  async function retryPayments (online) {
    if (retrying.current || !payQueue.current.length) return
    retrying.current = true
    try {
      payQueue.current = payQueue.current.filter((n) => n.until > Date.now())
      for (const n of [...payQueue.current]) {
        if (!online.has(n.friend)) continue
        const r = await friendsBox.ask(n.friend, 'payment_sent', n.payload, 8000).catch(() => null)
        if (r?.answer === 'delivered' || r?.answer === 'refused') payQueue.current = payQueue.current.filter((x) => x !== n)
        if (r?.answer === 'delivered') { log('WALLET friend told (back online)'); add({ k: 'note', text: `${n.friend}'s Jarvis was told about the ${n.payload.amount} USD₮.` }) }
      }
    } finally { retrying.current = false }
  }
  // A friend's Jarvis says it sent test USD₮ here: a card at once ("checking"), "received" only when the
  // chain shows that transfer from the friend's wallet to this one (toolbox checkPayment). One check at a
  // time per friend. A payment counted once is never counted again (kept across restarts, last 200).
  const credited = (hash, tx) => { const c = getState('wallet.credited', []); return Array.isArray(c) && (c.includes(String(hash).toLowerCase()) || c.includes(String(tx).toLowerCase())) }
  const credit = (hash, tx) => { const c = getState('wallet.credited', []); setState('wallet.credited', [...(Array.isArray(c) ? c : []), String(hash).toLowerCase(), String(tx).toLowerCase()].slice(-200)) }
  const payChecks = useRef(new Map()) // hash -> friend key, while checking
  const paidTx = useRef(new Set()) // transactions already said as received (the log watch stays quiet)
  function onPayments (list) {
    const address = getState('wallet.address', null)
    for (const p of list) {
      if (payChecks.current.has(p.hash) || [...payChecks.current.values()].includes(p.publicKey)) continue
      const from = String(p.from || 'A friend').slice(0, 40)
      log('WALLET payment notice received')
      if (!address) { add({ k: 'note', text: `${from}'s Jarvis says it sent you test USD₮, but this phone has no wallet.` }); continue }
      payChecks.current.set(p.hash, p.publicKey)
      const t0 = Date.now()
      add({ k: 'payment', hash: p.hash, from, wallet: p.wallet, amount: p.amount, state: 'checking', url: `https://jiffyscan.xyz/userOpHash/${p.hash}?network=sepolia` })
      checkPayment({ hash: p.hash, amount: p.amount, from: p.wallet }, address, ({ ok, tx, why }) => {
        payChecks.current.delete(p.hash)
        log(`WALLET payment ${ok ? 'received' : `not received (${why})`} after ${Date.now() - t0} ms`)
        if (ok && tx) { credit(p.hash, tx); paidTx.current.add(String(tx).toLowerCase()) }
        setItems((xs) => xs.map((x) => (x.k === 'payment' && x.hash === p.hash ? { ...x, state: ok ? 'received' : why === 'already counted' ? 'counted' : 'not', url: tx ? `https://sepolia.etherscan.io/tx/${tx}` : x.url } : x)))
      }, { credited })
    }
  }
  useEffect(() => { friendsBox.onPayment = onPayments }, [])
  async function answerShare (it, share) {
    setItems((xs) => xs.map((x) => (x === it ? { ...x, done: share ? 'shared' : 'kept' } : x)))
    const ok = await friendsBox.respondContact(it.requestId, share ? it.value : null).catch(() => false)
    log(`FRIENDS ${it.field === 'wallet' ? 'wallet address' : 'contact'} request ${share ? (ok ? 'shared' : 'expired') : 'declined'}`)
    if (share && !ok) setItems((xs) => xs.map((x) => (x.requestId === it.requestId ? { ...x, done: 'expired' } : x)))
    // Shared with a friend who wants to send USD₮: what arrives is read on the chain (5 minutes), and
    // only then said, with the transaction. Never on the friend's word.
    if (share && ok && it.field === 'wallet') {
      const t0 = Date.now()
      // One watch at a time: a second share replaces the first, so one transfer is said once.
      stopWatch.current?.()
      stopWatch.current = watchIncoming(it.value, ({ amount, tx }) => {
        if (paidTx.current.has(String(tx).toLowerCase())) return // already said by the payment card
        log(`WALLET received after share, ${Date.now() - t0} ms`)
        add({ k: 'note', text: `${it.from} sent you ${amount} test USD₮. Open the transaction.`, url: `https://sepolia.etherscan.io/tx/${tx}` })
      })
    }
  }
  useEffect(() => { friendsBox.onNotes = (notes) => { for (const n of notes) { add({ k: 'note', text: `${n.from}'s Jarvis: ${n.text}` }); log(`FRIENDS note received (${hide(n.text)})`) } } }, [])
  // The user names the friend (when inviting, or when adding a code): the other Jarvis never
  // chooses the name it is known by here.
  async function inviteFriend () {
    const name = (friendCode?.name || '').trim()
    setFriendCode({ ...friendCode, busy: true })
    try { const code = await friendsBox.invite(name); setFriendCode({ mine: code }); Share.share({ message: code }).catch(() => {}) } catch (e) { setFriendCode({ ...friendCode, busy: false, error: String(e?.message || e) }); showFriendsOff() }
  }
  async function addFriend () {
    const code = friendCode?.input || ''
    setFriendCode({ ...friendCode, busy: true, error: null })
    try { const who = await friendsBox.accept(code.trim(), (friendCode?.name || '').trim() || null); setFriendCode(null); add({ k: 'note', text: `${who} added. Their Jarvis connects when both phones are online.` }); setTimeout(refreshFriends, 4000) } catch (e) { setFriendCode({ ...friendCode, busy: false, error: String(e?.message || e) }); showFriendsOff() }
  }
  const [mailForm, setMailForm] = useState(null) // { step, address, password, busy, error, help }
  // As on the Mac: the address first (Jarvis finds the servers and the provider's app password page),
  // then the app password, then a real login before anything is saved.
  async function mailContinue () {
    const f = mailForm
    setMailForm({ ...f, busy: true, error: null })
    // Looked up here, not in the Bare worker: the worker may not be running yet, and a failed call
    // used to hide the Create app password button without a word.
    try {
      const help = (await mailLookup(f.address.trim())).appPasswords
      log(`MAIL lookup ${help ? 'app password page found' : 'no app password page'}`)
      setMailForm({ ...f, busy: false, step: 'password', help })
    } catch (e) { setMailForm({ ...f, busy: false, step: 'address', error: String(e?.message || e).slice(0, 120) }) }
  }
  async function mailConnect () {
    const f = mailForm
    setMailForm({ ...f, busy: true, error: null })
    try {
      const conf = await mailBox.connect(f.address.trim(), f.password)
      setMailConf(conf); setMailForm(null); ctx.current.tools = toolsNow(); ctx.current.me = conf.address; log(`MAIL connected (${conf.provider})`)
    } catch (e) {
      let help = null
      try { help = (await mailLookup(f.address.trim())).appPasswords } catch {}
      setMailForm({ ...f, busy: false, error: String(e?.message || e).slice(0, 120), help })
    }
  }
  // Test: --mail-form=<address> opens the email form with that address and presses Continue.
  useEffect(() => {
    const a = arg('mail-form', null)
    if (a && !mailBox.conf) { setTab('setup'); setSettingsRaw(true); mailLookup(a).then((r) => setMailForm({ step: 'password', address: a, password: '', help: r.appPasswords })).catch((e) => setMailForm({ step: 'address', address: a, password: '', error: String(e?.message || e) })) }
  }, [])
  // Checked at launch and each time Jarvis comes back (the user may have just installed one).
  useEffect(() => {
    const check = () => installedApps().then((a) => { setApps(a); log(`APPS ${JSON.stringify(a)}`) })
    check()
    const sub = AppState.addEventListener('change', (st) => st === 'active' && check())
    return () => sub.remove()
  }, [])
  const refreshPerms = () => permStates().then(setPerms)
  useEffect(() => { askAllOnce().then((r) => { if (r) { log(`PERM first launch ${JSON.stringify(r)}`); refreshPerms() } }) }, [])
  useEffect(() => { refreshPerms(); const sub = AppState.addEventListener('change', (st) => st === 'active' && refreshPerms()); return () => sub.remove() }, [])
  async function allow (k) {
    if (perms[k] === 'denied') { Linking.openSettings(); return }
    await PERMS[k].ask().catch(() => {})
    refreshPerms()
  }
  const history = useRef([])
  // Bumped by Clear chat: a turn still running when the chat is cleared must not leave a card behind.
  const cleared = useRef(0)
  // The send waiting for a yes (the card's buttons, or "yes, send it" said or typed, as on the Mac).
  const pendingRef = useRef(null)
  const ctx = useRef({ router: 'all', tools: toolsNow(), me: mailBox.conf?.address || null, write: null, answer: getState('phone.writer', false) ? phoneAnswer : null, thinkBudget: THINK, thinkAfter: THINK_AFTER, directIntents: DIRECT, promptDay: PROMPT_DAY, onPrefixReady: (ready) => setState('prefix.ready', { ...ready }), compactTools: Platform.OS === 'android', friends: getState('friends.names', []), dialect: 'qwen35', cache: { ready: {} }, trace: (line) => log(`TRACE ${line}`), onRoute: (id) => log(`ROUTE ${id}`), routeOff: ROUTE_OFF })
  const voiceLang = useRef('en')
  const recorder = useAudioRecorder(RECORDING)
  const scroller = useRef(null)

  useEffect(() => onChange(setFeatures), [])


  // A 4 GB iPhone has little room to spare: when iOS asks for memory, or Jarvis leaves the screen,
  // drop everything that reloads quickly (listening, voice) so iOS kills something else first.
  useEffect(() => {
    const free = (why) => { log(`MEMORY ${why}: freeing listening and voice`); for (const n of ['ears', 'voice']) if (getStatus()[n]?.state === 'ready') unload(n) }
    const a = AppState.addEventListener('memoryWarning', () => free('warning'))
    // Android goes "background" for a fraction of a second during some requests (a contact or
    // calendar read, 0.2 s on the Seeker), and voice and listening were reloaded each time: there,
    // free them only after 8 s really away. iOS (4 GB) frees at once.
    let away = null
    const b = AppState.addEventListener('change', (st) => {
      log(`APP ${st}`)
      clearTimeout(away)
      if (st !== 'background') return
      if (Platform.OS === 'android') away = setTimeout(() => { if (AppState.currentState === 'background') free('background') }, 8000)
      else free('background')
    })
    log(`APP start, profile ${PROFILE}, ${Math.round(memory().totalMB)} MB phone`)
    return () => { a.remove(); b.remove(); clearTimeout(away) }
  }, [])
  useEffect(() => { const t = setInterval(() => { try { setMem(memory()) } catch {} }, 2000); return () => clearInterval(t) }, [])
  // The system prompt holds the hour: at each new hour the primed prompt is out of date. Read the
  // new one in the background a few seconds after the hour, while nobody is asking (16 s on the
  // Seeker, about 10 s on an iPhone), instead of inside the next question.
  const busyRef = useRef(false); busyRef.current = busy
  useEffect(() => {
    let t
    const next = () => { const n = new Date(); t = setTimeout(async () => { friendsBox.refreshBusy(); if (!busyRef.current && modelId('brain')) await prime(voiceLang.current || 'en'); next() }, (60 - n.getMinutes()) * 60e3 - n.getSeconds() * 1e3 + 5e3) }
    next()
    return () => clearTimeout(t)
  }, [])

  // The models, in order of need. Each one is skipped if the phone has no room or the user turned it off.
  useEffect(() => {
    (async () => {
      // Caches from earlier runs (unfinished turns, old prompts) are deleted rather than left to pile up
      // on a full phone, except the primed prompts listed in prefix.ready: those are read back at the
      // first request instead of reading the whole prompt again (17 to 20 s on the Seeker).
      try {
        const kv = new Directory(Paths.document, '.qvac/kv-cache')
        const keep = new Set(PROMPT_DAY ? Object.values(getState('prefix.ready', {}) || {}) : [])
        if (kv.exists) {
          let gone = 0
          for (const e of kv.list()) if (!keep.has(e.name)) { try { e.delete(); gone++ } catch {} }
          log(`CLEAN kv-cache: ${gone} deleted, ${keep.size} prompt cache(s) kept`)
        }
      } catch (e) { log(`CLEAN failed ${e?.message || e}`) }
      // The SDK's P2P registry keeps a second copy of every model it downloaded (~300 MB here) next
      // to the model files it actually loads. Removed once, before the SDK worker starts.
      if (!getState('corestore.cleaned')) {
        try { const cs = new Directory(Paths.document, '.qvac/registry-corestore'); if (cs.exists) { cs.delete(); log('CLEAN registry-corestore') } setState('corestore.cleaned', true) } catch (e) { log(`CLEAN corestore failed ${e?.message || e}`) }
      }
      // Friends and the mail connection start now, beside the model load (the worker is light): a
      // friend was seen online about 35 s after launch when this waited for every model.
      if (getState('friends.count', 0) > 0) friendsBox.start().then(refreshFriends).catch((e) => { log(`FRIENDS start failed ${e?.message || e}`); showFriendsOff() })
      if (mailBox.conf) mailBox.warm('launch')
      await load('brain')
      // Where the phone is goes into the system prompt (the town): known before the first priming,
      // it does not force a second one at the first question (16 s on the Seeker).
      await locateQuietly(ctx.current)
      // The forecast for here, fetched now: "what's the weather" then answers with no network wait.
      if (ctx.current.location) weather({ city: '' }, ctx.current).catch(() => {})
      // The system prompt and tools, read once now instead of at every request (about 10 s each).
      await prime('en')
      const only = arg('features', '')
      // On-demand features are checked once (download and a test load), then only marked available.
      for (const [name, a] of [['ears', []], ['voice', ['en']], ['eyes', []]]) {
        if (only && !only.includes(name)) continue
        if (onDemand(name) && getState(`${name}.ok`)) setStandby(name)
        else if (await prepare(name, ...a)) setState(`${name}.ok`, true)
      }
      // The Neural Engine compiles SDXS once (about a minute); after that it loads when used.
      // Android checks once that the model loads on the CPU, then loads it when used.
      if (FEATURES.images.hidden) { /* no SDXS on this platform */ } else if ((!only || only.includes('images')) && !getState('images.compiled')) { if (await prepare('images')) setState('images.compiled', true) }
      else if (!only || only.includes('images')) setStandby('images')
      log(`PROFILE ${PROFILE}`)
      if (args.includes('--probe') && !globalThis.__jarvisProbed) { globalThis.__jarvisProbed = true; probe() }
      if ((arg('demo-say', '') || arg('demo-script', '')) && !globalThis.__jarvisDemo) { globalThis.__jarvisDemo = true; demoSay() }
    })()
  }, [])

  async function prime (lang) {
    const id = modelId('brain'); if (!id) return
    const t0 = Date.now()
    // After a launch: the prefixes primed before, when their cache file is still on disk for this model.
    if (PROMPT_DAY && ctx.current.cache && !Object.keys(ctx.current.cache.ready).length) {
      const saved = Object.entries(getState('prefix.ready', {}) || {})
      // The SDK names a model by a hash of its path: after an app update on iOS the path (and the
      // name) changes while the file is the same. Same checked file: the saved prompt is moved under
      // the new name instead of reading the whole prompt again (6 s on the iPhone, 20 s on the Seeker).
      const before = getState('prefix.model', null) // { id, file }
      const sameFile = before && before.id !== id && before.file && before.file === loadedBrainFile()
      let keyDirs = 0
      for (const [k, key] of saved) {
        try {
          const dir = new Directory(Paths.document, '.qvac', 'kv-cache', key)
          if (dir.exists) keyDirs++
          const old = sameFile && /^[0-9a-f]{6,32}$/.test(String(before.id)) ? new Directory(Paths.document, '.qvac', 'kv-cache', key, String(before.id)) : null
          if (old?.exists && !new Directory(Paths.document, '.qvac', 'kv-cache', key, id).exists) { old.rename(id); log('PRIME moved the saved prompt to the new model name') }
          if (new Directory(Paths.document, '.qvac', 'kv-cache', key, id).exists) ctx.current.cache.ready[k] = key
        } catch (e) { log(`PRIME move failed ${e?.message || e}`) }
      }
      if (loadedBrainFile()) setState('prefix.model', { id, file: loadedBrainFile() })
      // Names and counts only (hashes of the prompt, not its text).
      log(`PRIME ${Object.keys(ctx.current.cache.ready).length ? `kept ${Object.keys(ctx.current.cache.ready).length} from disk` : 'nothing kept'}: ${saved.length} saved, ${keyDirs} on disk, model ${String(id).slice(0, 8)}`)
    }
    try { await primePrefix({ sdk, modelId: id, ctx: ctx.current, lang }) } catch (e) { log(`PRIME ${lang} failed: ${e?.message || e}`); ctx.current.cache = null; return }
    const ms = Date.now() - t0
    if (ms > 100) log(`PRIME ${lang} ${ms} ms`)
  }

  // A photo for the next question, scaled to 1280 px on the long side (a camera photo is ~1 token
  // per 1,000 pixels for the vision model: full size would not fit its context).
  async function attach (uri, width, height) {
    const long = Math.max(width || 0, height || 0)
    const small = long > 1280 ? await manipulateAsync(uri, [{ resize: width >= height ? { width: 1280 } : { height: 1280 } }], { compress: 0.85, format: SaveFormat.JPEG }) : { uri }
    const path = decodeURIComponent(small.uri.replace(/^file:\/\//, ''))
    ctx.current.photo = path
    ctx.current.photoUri = small.uri
    setPhoto({ uri: small.uri, path })
    log(`PHOTO attached ${long} px -> ${Math.min(long, 1280)} px`)
  }
  async function pickPhoto () {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 })
    if (!r.canceled && r.assets?.[0]) await attach(r.assets[0].uri, r.assets[0].width, r.assets[0].height)
  }

  const add = (item) => setItems((xs) => [...xs, item])
  // The turn's own answer item: the last Jarvis item, not simply the last item (a friend's note, a
  // Share card or a status line can be added while a turn runs).
  const patchLast = (fn) => setItems((xs) => { for (let i = xs.length - 1; i >= 0; i--) if (xs[i].k === 'jarvis') return [...xs.slice(0, i), fn(xs[i]), ...xs.slice(i + 1)]; return xs })

  async function speak (text) {
    if (!text || !['ready', 'standby'].includes(getStatus().voice?.state)) return null
    const lang = langOf(text)
    if (!onDemand('voice') && lang !== voiceLang.current) { await unload('voice'); voiceLang.current = lang }
    const t0 = Date.now()
    const out = await use('voice', async (id) => {
      const r = sdk.textToSpeech({ modelId: id, text, inputType: 'text', stream: false })
      return { samples: Int16Array.from(await r.buffer), rate: (await r.sampleRate) || 44100 }
    }, lang)
    if (!out) return null
    const bytes = wav(out.samples, out.rate)
    const ms = Date.now() - t0
    play(bytes)
    return { bytes, ms, seconds: out.samples.length / out.rate }
  }

  const ask = useCallback(async (text, { quiet = false, spoken = false } = {}) => {
    const brain = modelId('brain')
    if (!brain || (!text.trim() && !ctx.current.photo)) return null
    // Yes / no to a waiting send, stop, time, date: answered in code, as on the Mac (core/fastpath).
    // Heard by the microphone, only a clear yes within a minute sends.
    // Never from the probe (quiet): launch arguments must not confirm a send.
    const waiting = quiet ? null : pendingRef.current
    const fresh = waiting && Date.now() - waiting.at < (spoken ? 60_000 : 300_000)
    const fp = fastpath(text, { pending: !!fresh, spoken })
    if (fp?.kind === 'stop') { stopPlaying(); return { reply: '', calls: [], ms: 0, primeMs: 0 } }
    const late = waiting && !fresh && fastpath(text, { pending: true })?.kind === 'yes'
    if (fp || late) {
      const fr = langOf(text) === 'fr'
      const kind = late ? 'late' : fp.kind
      let reply = fastAnswer(kind)
      if (kind === 'unclear' || kind === 'late') reply = fr ? 'Dis « oui, envoie » ou touche Send.' : 'Say "yes, send it", or tap Send.'
      if (kind === 'late') waiting.at = Date.now() // asked again now: the next yes counts
      add({ k: 'user', text })
      if (kind === 'yes' || kind === 'no') {
        reply = kind === 'yes' ? '' : (fr ? 'Annulé.' : 'Cancelled.')
        await confirm(waiting.action, kind === 'yes')
      }
      if (reply) add({ k: 'jarvis', text: reply, cards: [], tools: [] })
      log(`FAST ${kind}${reply ? ` -> ${hide(JSON.stringify(reply))}` : ''}`)
      if (reply) speak(reply).catch(() => {})
      return { reply, calls: [], ms: 0, primeMs: 0, fast: kind }
    }
    // A new request drops the waiting send, as on the Mac: a later "yes" must not send it.
    if (waiting) { pendingRef.current = null; consumed.current.add(waiting.action); shown.current.delete(waiting.action?.sealId); setItems((xs) => xs.map((x) => (x.pending === waiting.action ? { ...x, pending: null, sent: waiting.action, done: 'cancelled' } : x))) }
    if (!text.trim()) text = 'What is in this photo?'
    setBusy(true)
    const generation = cleared.current
    stopPlaying()
    add({ k: 'user', text, photo: ctx.current.photo ? ctx.current.photoUri : null })
    add({ k: 'jarvis', text: '', cards: [], tools: [] })
    const t0 = Date.now()
    if (ctx.current.cache) await prime(langOf(text))
    const tp = Date.now() - t0
    let r
    const turn = () => runTurn({
        sdk, modelId: brain, toolbox, text, history: (FOLLOW_UP.test(text) || /\?\s*$/.test(history.current.at(-1)?.content || '')) ? history.current.slice(-6) : [], ctx: ctx.current,
        emit: (e) => {
          if (e.t === 'tool') { const quiet = PRIVATE.has(e.name) || e.tier === 'act' || !contentOn(); log(`TRACE tool ${e.name} ${Math.round(e.ms || 0)} ms ${quiet ? `(${Object.keys(e.args || {}).join(', ')})` : JSON.stringify(e.args || {}).slice(0, 120)} -> ${quiet ? `(${String(e.text || '').length} chars)` : String(e.text || '').slice(0, 160)}`); patchLast((x) => ({ ...x, tools: [...x.tools, e.name] })) }
          if (e.t === 'cards') patchLast((x) => ({ ...x, cards: [...x.cards, ...e.cards] }))
        },
        // Over an email or a conversation already shown as cards, the streamed text is not shown:
        // the final reply is checked first (a small model pastes the whole list).
        onDelta: (d) => patchLast((x) => (x.cards.some((c) => READING.has(c.type)) ? x : { ...x, text: x.text + d }))
      })
    try {
      r = await turn()
    } catch (e) {
      // A primed prompt cache that went stale (seen once at an hour change): drop it, try once more.
      log(`TURN failed (${e?.message || e}), retrying without the primed cache`)
      ctx.current.cache = { ready: {} }
      setState('prefix.ready', {}) // and not read back from disk at the next request either
      patchLast((x) => ({ ...x, text: '', cards: [], tools: [] }))
      try { r = await turn() } catch (e2) { r = { reply: `Something went wrong: ${e2?.message || e2}`, calls: [], error: true } }
    }
    const ms = Date.now() - t0
    if (ctx.current.cache?.lastTurn) { sdk.deleteCache({ kvCacheKey: ctx.current.cache.lastTurn }).catch(() => {}); ctx.current.cache.lastTurn = null }
    // The card shows a sealed copy (core/seal.mjs): a yes runs exactly what it shows, or nothing.
    // A status line ("Waiting for Alex to share an email") is only for while the turn runs.
    setItems((xs) => (xs.some((x) => x.status) ? xs.filter((x) => !x.status) : xs))
    // Cleared while it ran: nothing is shown, so nothing may wait for a yes.
    if (generation !== cleared.current && r.pending) r = { ...r, pending: null, reply: '' }
    if (r.pending) { const s = seal(r.pending); shown.current.set(s.action.sealId, s.text); r = { ...r, pending: s.action } }
    patchLast((x) => ({ ...x, text: r.pending ? '' : overCards(r.reply, x.cards, langOf(text)), pending: r.pending || null, ms }))
    if (!quiet) pendingRef.current = r.pending ? { action: r.pending, at: Date.now() } : null
    // fromContent / people: the answer came from something others wrote; only who wrote it may name a
    // recipient in the next turn (core/agent.mjs).
    if (generation === cleared.current) history.current.push({ role: 'user', content: text }, { role: 'assistant', content: r.reply, fromContent: !!r.fromContent, people: r.people || [] })
    setPhoto(null); ctx.current.photo = null; ctx.current.photoUri = null
    setBusy(false)
    const said = r.pending ? `waits for yes: ${r.pending.app || 'sms'}${contentOn() ? ` to ${r.pending.app === 'wallet' ? 'an address' : r.pending.to}` : ''}` : (r.calls || []).some((c) => PRIVATE.has(c.name)) ? `(${String(r.reply).length} chars)` : hide(JSON.stringify(String(r.reply).slice(0, 160)))
    log(`TURN ${ms} ms, tools ${(r.calls || []).map((c) => c.name).join(',') || 'none'} -> ${said}`)
    // Something this turn did may have changed the prompt (a wallet made, mail connected, a friend
    // added): read it again now, while the answer is shown, not when the next request comes.
    if (ctx.current.cache && !quiet) prime(langOf(text)).catch(() => {})
    if (!quiet) speak(r.pending ? r.pending.summary : r.reply).catch(() => {})
    return { ...r, ms, primeMs: tp }
  }, [])

  // Clear chat: the conversation on screen, what Jarvis remembers of it, a card waiting for a yes,
  // and Jarvis's log on this phone (jarvis.log). Asked once: it cannot be undone.
  function clearChat () {
    Alert.alert('Clear chat?', 'The conversation and Jarvis\'s log on this phone are deleted.', [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Clear',
        style: 'destructive',
        onPress: () => {
          cleared.current++
          ctx.current.lastFriend = null; ctx.current.lastDay = null
          if (pendingRef.current) consumed.current.add(pendingRef.current.action)
          pendingRef.current = null
          shown.current.clear()
          history.current = []
          ctx.current.prevTools = []
          setItems([])
          clearLog()
        }
      }
    ])
  }

  // A double tap on Send must not send twice: an action is consumed on the first tap.
  const consumed = useRef(new Set())
  // The cards shown, sealId -> exact text (core/seal.mjs). A yes runs an action only if it is one of
  // them, unchanged: a different recipient, amount, text or time needs a new card and a new yes.
  const shown = useRef(new Map())
  async function confirm (action, yes) {
    if (consumed.current.has(action)) return
    consumed.current.add(action)
    const same = sameAsShown(action, shown.current)
    if (action?.sealId) shown.current.delete(action.sealId)
    if (yes && !same) {
      log('CONFIRM refused: not the action the card showed')
      if (pendingRef.current?.action === action) pendingRef.current = null
      setItems((xs) => xs.map((x) => (x.pending === action ? { ...x, pending: null, sent: action, done: 'cancelled' } : x)))
      add({ k: 'note', text: 'Not done: this is not exactly what the card showed. Ask again.' })
      return
    }
    if (pendingRef.current?.action === action) pendingRef.current = null
    setItems((xs) => xs.map((x) => (x.pending === action ? { ...x, pending: null, sent: action, done: yes ? 'sending' : 'cancelled' } : x)))
    if (!yes) return
    const status = await deliver(action).catch((e) => {
      log(`SEND failed ${e?.message || e}`)
      add({ k: 'note', text: `The message was not sent: ${e?.message || e}` })
      return 'failed'
    })
    // "sent" means really sent; "opened" means the user still taps Send in the other app.
    setItems((xs) => xs.map((x) => (x.sent === action ? { ...x, done: status } : x)))
  }

  // A calendar write after the user's yes, then read back from the store before saying it is done.
  // Invitations: an iCalendar email to each invitee from the user's own account (core/invite.mjs);
  // the invitees and the uid are kept per event so a move or a cancellation reaches them too.
  async function deliverEvent (a) {
    const me = mailBox.conf?.address
    // Checked again at the write, not only when the card was made: a test writes only the test calendar.
    const test = getState('pim.test', null)
    if (test) {
      const cal = a.kind === 'create' ? a.calendarId : (await calEvent(a.eventId).catch(() => null))?.calendarId
      if (cal !== test.calendarId) { add({ k: 'note', text: 'Test mode: only the Jarvis Test calendar can be written.' }); return 'failed' }
      a = { ...a, invitees: (a.invitees || []).filter((p) => me && p.email.toLowerCase() === me.toLowerCase()) }
    }
    const mailInvite = async (people, { uid, sequence, method, title, start, end, place }) => {
      people = (people || []).filter((p) => /^[^\s<>@"',;:]+@[^\s<>@"',;:]+\.[a-z]{2,}$/i.test(String(p.email || '').trim()))
      if (!people.length || !me) return 0
      let ics
      try { ics = buildIcs({ uid, method, sequence, start, end, title, place, organizer: { name: null, email: me }, attendees: people }) } catch (e) { log(`INVITE not built ${e?.message || e}`); return 0 }
      const when = spanText(new Date(start), new Date(end))
      let sent = 0
      for (const p of people) {
        try {
          await mailBox.send({ to: p.email, toName: p.name, subject: method === 'CANCEL' ? `Cancelled: ${title}` : `Invitation: ${title}`, text: inviteText({ title, when, place, from: me, cancel: method === 'CANCEL' }), calendar: { ics, method } })
          sent++
        } catch (e) { log(`INVITE to one invitee failed ${e?.message || e}`) }
      }
      return sent
    }
    if (a.kind === 'create') {
      const notes = a.invitees?.length ? `With: ${a.invitees.map((p) => p.name).join(', ')}` : null
      const id = await calCreate({ calendarId: a.calendarId, title: a.title, start: a.start, end: a.end, place: a.place || null, notes })
      const back = await calEvent(id)
      if (!back || back.start !== a.start) { add({ k: 'note', text: 'The event could not be saved.' }); return 'failed' }
      let invited = 0
      if (a.invitees?.length) {
        const uid = newUid()
        setState(`invite.${id}`, { uid, sequence: 0, people: a.invitees })
        invited = await mailInvite(a.invitees, { uid, sequence: 0, method: 'REQUEST', title: a.title, start: a.start, end: a.end, place: a.place })
      }
      log(`CAL created ${id}${a.invitees?.length ? `, ${invited} of ${a.invitees.length} invited` : ''}`)
      friendsBox.refreshBusy()
      add({ k: 'note', text: `Saved in ${a.to}.${a.invitees?.length ? ` Invitation sent to ${invited} of ${a.invitees.length}.` : ''}${a.missing?.length ? ` Not invited: ${a.missing.join('; ')}.` : ''}` })
      return 'sent'
    }
    const inv = getState(`invite.${a.eventId}`, null)
    if (a.kind === 'cancel') {
      await calCancel({ eventId: a.eventId, instanceStart: a.instanceStart, recurring: a.recurring })
      const back = a.recurring ? null : await calEvent(a.eventId)
      if (back) { add({ k: 'note', text: 'The event is still in the calendar: it could not be cancelled.' }); return 'failed' }
      const told = inv ? await mailInvite(inv.people, { uid: inv.uid, sequence: inv.sequence + 1, method: 'CANCEL', ...a.before }) : 0
      if (inv) setState(`invite.${a.eventId}`, null)
      log(`CAL cancelled ${a.eventId}${inv ? `, ${told} told` : ''}`)
      friendsBox.refreshBusy()
      add({ k: 'note', text: `Cancelled.${inv ? ` ${told} invitee${told === 1 ? '' : 's'} told.` : ''}` })
      return 'sent'
    }
    const moved = a.after.start !== a.before.start || a.after.end !== a.before.end
    const id = await calUpdate({ eventId: a.eventId, instanceStart: a.instanceStart, recurring: a.recurring, title: a.after.title !== a.before.title ? a.after.title : null, start: moved ? a.after.start : null, end: moved ? a.after.end : null, place: a.after.place !== a.before.place ? a.after.place : null })
    const back = await calEvent(id)
    if (!back || (moved && back.start !== a.after.start)) { add({ k: 'note', text: 'The change could not be saved.' }); return 'failed' }
    let told = 0
    if (inv) { setState(`invite.${a.eventId}`, { ...inv, sequence: inv.sequence + 1 }); told = await mailInvite(inv.people, { uid: inv.uid, sequence: inv.sequence + 1, method: 'REQUEST', ...a.after }) }
    log(`CAL changed ${a.eventId}${inv ? `, ${told} told` : ''}`)
    friendsBox.refreshBusy()
    add({ k: 'note', text: `Changed.${inv ? ` ${told} invitee${told === 1 ? '' : 's'} told.` : ''}` })
    return 'sent'
  }

  // A contact write after the yes, then read back: done only if the store has the new values.
  async function deliverContact (a) {
    if (getState('pim.test', null) && !/^Jarvis Test\b/i.test(a.to || '')) { add({ k: 'note', text: 'Test mode: only contacts named "Jarvis Test ..." can be written.' }); return 'failed' }
    const id = await contactSave({ contactId: a.contactId, name: a.name, phone: a.phone || null, email: a.email || null, address: a.address || null, birthday: a.birthday || null, nickname: a.nickname || null, company: a.company || null, replace: a.replace, local: !!getState('pim.test', null), old: a.old || {} })
    const back = (typeof id === 'string' ? id : id > 0) ? await contactRead(id) : null // iOS ids are strings
    const has = (list, v) => !v || (list || []).some((x) => String(x).replace(/\s+/g, '') === String(v).replace(/\s+/g, ''))
    // A replace is done only if the old value is gone (else it was only added, and sends may still use it).
    const gone = !a.replace || ['phone', 'email', 'address'].every((k) => !a.old?.[k] || !back || !has(back[{ phone: 'phones', email: 'emails', address: 'addresses' }[k]], a.old[k]))
    const ok = gone && back && has(back.phones, a.phone) && has(back.emails, a.email) && (!a.address || (back.addresses || []).some((x) => x.includes(a.address.split(',')[0])))
    forgetContacts()
    log(`CONTACT ${a.kind === 'new' ? 'created' : 'changed'}, read back ${ok ? 'ok' : 'NOT matching'}`)
    add({ k: 'note', text: ok ? `${a.kind === 'new' ? 'Added' : 'Saved'} ${a.to}.` : `${a.to} could not be saved as asked.` })
    return ok ? 'sent' : 'failed'
  }

  // The wallet: the recovery phrase leaves the vault only after the user's fingerprint, face or screen
  // lock, for this one send; the worker checks the address, amount and fee cap again, then signs.
  // Test network only. Nothing about the wallet goes to the log beyond what happened.
  async function deliverPayment (a) {
    const v = await vaultOpen(`Send ${a.amount} test ${a.asset}`, `To ${a.toName ? `${a.toName}, ` : ''}${a.to}, ${a.net}. Network fee at most ${a.fee}, paid in USD₮.`).catch((e) => ({ error: String(e?.message || e) }))
    if (!v?.secret) {
      log(`WALLET not sent: ${v?.error === 'cancelled' ? 'cancelled' : 'vault error'}`)
      add({ k: 'note', text: v?.error === 'cancelled' ? 'Not sent: you cancelled.' : `Not sent: ${v?.error || 'the wallet did not open'}.` })
      return v?.error === 'cancelled' ? 'cancelled' : 'failed'
    }
    try {
      await startBare()
      // A send that has not answered in 90 s may still go through: say so, never "not sent".
      const tSend = Date.now()
      const r = await Promise.race([bare.walletSendToken(v.secret, a.token, a.to, a.units, a.maxFee), new Promise((resolve, reject) => setTimeout(() => reject(new Error('TIMEOUT')), 90000))])
      log(`WALLET sent in ${Date.now() - tSend} ms${a.toName ? ' to a friend' : ''}`)
      add({ k: 'note', text: `Sent ${a.amount} test ${a.asset}, fee paid in USD₮. Open the transaction.`, url: `https://jiffyscan.xyz/userOpHash/${r.hash}?network=sepolia` })
      // Paid to a friend: their Jarvis is told (the hash and the amount only), now or when it is back
      // online (24 hours, kept in memory: lost if this app restarts).
      if (a.toName && /^0x[0-9a-fA-F]{64}$/.test(String(r.hash || ''))) {
        const told = await tellPayment({ friend: a.toName, payload: { hash: r.hash, amount: a.amount, from: getState('wallet.address', ''), token: 'usdt', net: 'sepolia' }, until: Date.now() + 24 * 3600e3 })
        add({ k: 'note', text: told ? `Sent. ${a.toName}'s Jarvis was told.` : `Sent. ${a.toName}'s Jarvis will be told when it is back online.` })
      }
      return 'sent'
    } catch (e) {
      const unknown = String(e?.message) === 'TIMEOUT'
      log(`WALLET send ${unknown ? 'timed out' : 'failed'}`)
      add({ k: 'note', text: unknown ? `No answer from the test network yet: the payment may still go through. Check the wallet before sending again.` : `Not sent: ${e?.message || e}`, url: unknown ? `https://sepolia.etherscan.io/address/${getState('wallet.address')}` : undefined })
      return unknown ? 'unknown' : 'failed'
    }
  }

  // Create: WDK makes a 12-word phrase, the vault keeps it behind the fingerprint, and the phrase is
  // shown once so the user can write it down (without it, a changed screen lock loses the wallet).
  async function walletSetup () {
    if (wallet.busy) return
    setWallet((w) => ({ ...w, busy: true, error: null }))
    const st = vaultStatus()
    if (st.auth !== 'ok') { setWallet((w) => ({ ...w, busy: false, error: st.auth })); return }
    if (st.exists) { setWallet((w) => ({ ...w, busy: false, error: 'A wallet is already on this phone. Remove it first.' })); return }
    try {
      await startBare()
      const r = await bare.walletCreate()
      const k = await vaultStore(r.seed, 'Create your Jarvis wallet', `Your ${UNLOCK} will open it for each payment`)
      if (!k?.ok) { setWallet((w) => ({ ...w, busy: false, error: k?.error === 'cancelled' ? 'Cancelled: no wallet was made.' : k?.error })); return }
      setState('wallet.address', r.address)
      log('WALLET created (Sepolia test network)')
      secureScreen(true) // before the phrase is drawn: no first frame left uncovered
      setWallet({ address: r.address, busy: false, error: null, confirmDrop: false, phrase: r.seed, restore: null })
      ctx.current.tools = toolsNow()
    } catch (e) { setWallet((w) => ({ ...w, busy: false, error: String(e?.message || e) })) }
  }
  // Show the phrase again, after the fingerprint.
  async function walletShowPhrase () {
    const v = await vaultOpen('Show your recovery phrase', 'Anyone who sees these 12 words can take the wallet').catch((e) => ({ error: String(e?.message || e) }))
    if (v?.secret) { secureScreen(true); setWallet((w) => ({ ...w, phrase: v.secret, error: null })) }
    else if (v?.error !== 'cancelled') setWallet((w) => ({ ...w, error: v?.error }))
  }
  // Restore from 12 words the user wrote down.
  async function walletRestore () {
    const words = String(wallet.restore || '').trim().toLowerCase().split(/\s+/).join(' ')
    if (words.split(' ').length !== 12) { setWallet((w) => ({ ...w, error: 'Type the 12 words, separated by spaces.' })); return }
    setWallet((w) => ({ ...w, busy: true, error: null }))
    try {
      await startBare()
      const r = await bare.walletAddress(words)
      const k = await vaultStore(words, 'Restore your Jarvis wallet', `Your ${UNLOCK} will open it for each payment`)
      if (!k?.ok) { setWallet((w) => ({ ...w, busy: false, error: k?.error === 'cancelled' ? 'Cancelled.' : k?.error })); return }
      setState('wallet.address', r.address); log('WALLET restored')
      setWallet({ address: r.address, busy: false, error: null, confirmDrop: false, phrase: null, restore: null })
      ctx.current.tools = toolsNow()
    } catch (e) { setWallet((w) => ({ ...w, busy: false, error: String(e?.message || e) })) }
  }
  // Remove: two steps, then the fingerprint (only the owner can delete the only copy of the key).
  async function walletRemove () {
    if (!wallet.confirmDrop) { setWallet((w) => ({ ...w, confirmDrop: true })); setTimeout(() => setWallet((w) => ({ ...w, confirmDrop: false })), 6000); return }
    const v = await vaultOpen('Remove the wallet from this phone', 'Only your 12 written words can bring it back').catch((e) => ({ error: String(e?.message || e) }))
    // A vault that cannot open any more (the screen lock changed, a damaged file) holds nothing anyone
    // can read: after a third tap it is removed anyway, so the wallet can be restored.
    if (!v?.secret && v?.error === 'cancelled') { setWallet((w) => ({ ...w, confirmDrop: false })); return }
    if (!v?.secret && wallet.confirmDrop !== 'broken') { setWallet((w) => ({ ...w, confirmDrop: 'broken', error: `${v?.error || 'The wallet did not open'}. Tap Remove again to delete it from this phone.` })); return }
    vaultDrop(); setState('wallet.address', null); log('WALLET removed')
    setWallet({ address: null, busy: false, error: null, confirmDrop: false, phrase: null, restore: null })
    ctx.current.tools = toolsNow()
  }

  async function deliver (action) {
    if (action.app === 'wallet') return deliverPayment(action)
    if (action.app === 'calendar') return deliverEvent(action)
    if (action.app === 'contact') return deliverContact(action)
    if (action.app === 'mail') {
      try {
        const r = await mailBox.send({ to: action.handle, toName: action.to, subject: action.subject || '', text: action.text })
        log(`MAIL sent, in Sent: ${r.confirmed}`)
        add({ k: 'note', text: r.confirmed ? 'Email sent.' : 'Email sent (not seen in Sent yet).' })
        return 'sent'
      } catch (e) { add({ k: 'note', text: `The email was not sent: ${e?.message || e}` }); return 'failed' }
    }
    if (action.app === 'whatsapp' && Platform.OS === 'android') {
      // Android: Jarvis presses Send in WhatsApp itself (Accessibility switch), then comes back.
      const r = await sendWhatsApp(action.handle, action.text).catch((e) => `error ${e?.message || e}`)
      log(`WHATSAPP ${r}`)
      add({ k: 'note', text: r === 'sent' ? `Sent to ${action.to} on WhatsApp.` : r === 'opened' ? 'WhatsApp is open with the message written: tap Send. Turn on "Jarvis WhatsApp send" in Settings to skip this.' : `WhatsApp did not send it (${r}).` })
      return r === 'sent' || r === 'opened' ? r : 'failed'
    }
    if (action.app === 'whatsapp') {
      // iOS has no way to send a WhatsApp without opening it (tested 2026-11-17: the WhatsApp action
      // in Shortcuts opens the chat too). WhatsApp opens with the message written; one tap sends it.
      if (!(await Linking.canOpenURL(APPS.whatsapp.scheme))) { add({ k: 'note', text: 'WhatsApp is not on this phone.' }); return 'failed' }
      const phone = String(action.handle).replace(/[^\d]/g, '')
      await Linking.openURL(`whatsapp://send?phone=${phone}&text=${encodeURIComponent(action.text)}`)
      return 'opened'
    } else if (Platform.OS === 'android') {
      // Android sends the SMS itself: the user's yes in Jarvis is the only step.
      const r = await sendSms(action.handle, action.text).catch((e) => `error ${e?.message || e}`)
      log(`SMS ${r}`)
      add({ k: 'note', text: r === 'sent' ? `Sent to ${action.to}.` : `The message was not sent (${r}).` })
      return r === 'sent' ? 'sent' : 'failed'
    } else if (await SMS.isAvailableAsync()) {
      await SMS.sendSMSAsync([action.handle], action.text)
      return 'opened'
    }
    add({ k: 'note', text: 'This phone cannot send text messages.' })
    return 'failed'
  }

  const earsLoading = useRef(null)
  // One listening session at a time, tracked in refs: state lags a render behind a quick tap, and
  // the button and the hands-free loop can both try to start or stop it.
  const mic = useRef({ on: false, starting: null, stopWanted: false, stopping: null })
  /** Starts the microphone; false when it did not (busy, no permission, already on). */
  async function startListening () {
    if (mic.current.on || mic.current.starting || mic.current.stopping) return false
    if (!['ready', 'standby'].includes(getStatus().ears?.state) || busy) return false
    const start = (async () => {
      if (!(await micAllowed())) { add({ k: 'note', text: 'Microphone access is off.' }); return false }
      stopPlaying()
      await audioMode(true)
      await recorder.prepareToRecordAsync()
      recorder.record()
      return true
    })().catch((e) => { log(`LISTEN start failed ${e?.message || e}`); return false })
    mic.current.starting = start
    const ok = await start
    mic.current.starting = null
    if (!ok) { mic.current.stopWanted = false; return false }
    mic.current.on = true
    setListening(true)
    // Loaded while the user speaks, so it is usually ready when they let go.
    earsLoading.current = load('ears')
    // Let go before the microphone was ready: stop now.
    if (mic.current.stopWanted) { mic.current.stopWanted = false; stopListening() }
    return true
  }
  /** Stops and transcribes (silent: nothing was said, so nothing is transcribed). Safe to call twice. */
  async function stopListening ({ silent = false } = {}) {
    if (!mic.current.on) { if (mic.current.starting) mic.current.stopWanted = true; return }
    mic.current.on = false
    // Until this stop is done, a new press does not start: the file and the model are still in use.
    let done; mic.current.stopping = new Promise((r) => { done = r })
    try { await finishListening(silent) } finally { mic.current.stopping = null; done() }
  }
  async function finishListening (silent) {
    setListening(false)
    const ms = recorder.getStatus()?.durationMillis ?? 0
    await recorder.stop()
    const uri = recorder.uri // read now: a later prepare would point it at the next file
    await audioMode(false)
    const id = await earsLoading.current
    let text = ''
    if (!silent && id) {
      const clean = Platform.OS === 'android' ? null : cleanWav(await readFile(uri))
      if (clean && clean.seconds >= 0.4) text = String(await sdk.transcribe({ modelId: id, audioChunk: wavPath(clean.wav) }).catch(() => '')).trim()
      // Android records AAC in MP4 (MediaRecorder has no WAV): the SDK decodes the file itself.
      else if (Platform.OS === 'android' && ms >= 400) text = String(await sdk.transcribe({ modelId: id, audioChunk: decodeURIComponent(uri.replace(/^file:\/\//, '')) }).catch((e) => { log(`HEARD error ${e?.message || e}`); return '' })).trim()
    }
    if (onDemand('ears')) await unload('ears')
    log(`HEARD ${(ms / 1000).toFixed(1)} s -> ${contentOn() ? JSON.stringify(text) : text ? `(${text.split(/\s+/).length} words)` : '""'}`)
    if (text) ask(text, { spoken: true })
  }

  // Android assistant launch (long press on power): Jarvis listens at once and stops by itself
  // when the user stops talking (1.2 s of quiet after speech, 6 s if nothing is said, 15 s max).
  const assistWanted = useRef(null)
  if (assistWanted.current === null) assistWanted.current = Platform.OS === 'android' && takeAssist()
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const sub = onAssist(() => { log('ASSIST launch'); assistWanted.current = true; setFeatures(getStatus()) })
    return () => sub.remove()
  }, [])
  useEffect(() => {
    if (!assistWanted.current || busy || listening) return
    if (features.brain?.state !== 'ready' || !['ready', 'standby'].includes(features.ears?.state)) return
    assistWanted.current = false
    listenHandsFree()
  }, [features, busy, listening])
  async function listenHandsFree () {
    if (!(await startListening())) return
    log('ASSIST listening')
    const t0 = Date.now(); let spoke = false; let quietSince = 0; let peak = -160
    // Ends early if the user taps the button to stop (mic.current.on goes false).
    while (mic.current.on && Date.now() - t0 < 15000) {
      await new Promise((r) => setTimeout(r, 150))
      const db = recorder.getStatus()?.metering ?? -160
      peak = Math.max(peak, db)
      if (db > -38) { spoke = true; quietSince = 0 } else if (spoke) { quietSince = quietSince || Date.now(); if (Date.now() - quietSince > 1200) break }
      if (!spoke && Date.now() - t0 > 6000) break
    }
    log(`ASSIST heard ${spoke ? 'speech' : 'nothing'} in ${Date.now() - t0} ms, peak ${Math.round(peak)} dB`)
    await stopListening({ silent: !spoke })
  }

  // --demo-say=<text> [--demo-delay=<s>]: for a recorded demo, the text is typed into the composer and
  // sent after the delay, shown in the chat like a typed request (the probe's asks are quiet). Like
  // every launch argument on Android it needs the one-time probe token. It never says yes or no to a
  // card: a launch argument must not confirm a send.
  // --demo-script=<line>|<line>|... [--demo-gap=<s>]: several lines in one launch, each sent once the
  // previous answer is in, plus the gap, so the chat keeps the conversation. Same rules as --demo-say.
  async function demoSay () {
    let lines
    try { lines = arg('demo-script', '') ? decodeURIComponent(arg('demo-script', '')).split('|') : [decodeURIComponent(arg('demo-say', ''))] } catch { log('DEMO refused: unreadable text'); return }
    lines = lines.map((l) => l.trim().slice(0, 200)).filter(Boolean).slice(0, 12)
    if (lines.some((l) => ['yes', 'no', 'unclear'].includes(fastpath(l, { pending: true })?.kind))) { log('DEMO refused: a demo line never answers a card'); return }
    for (let i = 0; i < 240 && !modelId('brain'); i++) await new Promise((r) => setTimeout(r, 500))
    await new Promise((r) => setTimeout(r, Math.max(0, Number(arg('demo-delay', '0')) || 0) * 1000))
    const gap = Math.max(0, Number(arg('demo-gap', '3')) || 0) * 1000
    for (const [n, text] of lines.entries()) {
      if (n) await new Promise((r) => setTimeout(r, gap))
      setInput(text)
      await new Promise((r) => setTimeout(r, 900))
      setInput('')
      log(`DEMO say ${n + 1} of ${lines.length}`)
      await ask(text)
    }
  }

  // --probe: the same requests every time, every number to the Mac console. No taps needed.
  async function probe () {
    const m = () => { const x = memory(); return `${Math.round(x.footprintMB)} MB used, ${Math.round(x.availableMB)} MB left` }
    log(`PROBE features ${JSON.stringify(Object.fromEntries(Object.entries(getStatus()).map(([k, v]) => [k, v.state])))} | ${m()} | think ${THINK}`)
    // --bench=llm: the speed bench (eval/android-llm-bench.sh runs it once per engine setting).
    // Pure decoding twice, then four fixed requests with no history; every number goes to the log as
    // BENCH lines, the engine's own per-step numbers as TRACE lines.
    if (arg('bench', '') === 'llm') {
      log(`BENCH start ${JSON.stringify(Object.fromEntries(Object.entries(getStatus()).map(([k, v]) => [k, v.state])))}`)
      // Everything loaded first (voice and listening load after the brain): the first request must not wait for them.
      for (let i = 0; i < 120 && Object.values(getStatus()).some((v) => v.state === 'loading'); i++) await new Promise((r) => setTimeout(r, 500))
      await new Promise((r) => setTimeout(r, 2000))
      const id = modelId('brain')
      log(`BENCH config ${JSON.stringify({ place: getState('llm.place') || 'default', brain: getState('brain.local') || 'default', think: THINK, thinkAfter: THINK_AFTER, direct: DIRECT })}`)
      for (let i = 0; i < 2; i++) {
        const t0 = Date.now()
        const run = sdk.completion({ modelId: id, history: [{ role: 'system', content: 'You are a counter.' }, { role: 'user', content: 'Count from 1 to 80, separated by commas.' }], stream: true, kvCache: false, captureThinking: true, generationParams: { temp: 0, seed: 7, predict: 128, reasoning_budget: 0 } })
        for await (const _ of run.events) {} // eslint-disable-line no-unused-vars
        const f = await run.final
        log(`BENCH decode ${JSON.stringify({ ms: Date.now() - t0, stats: f?.stats || null })}`)
      }
      for (const q of ["What's the weather like here today?", "What's Thomas Blanc's phone number?", 'What is on tomorrow?', 'How long would it take me to walk to the nearest pharmacy?',
        // Two that always need the model: a question with no tool, and a look-up that goes through a contact.
        'What is the capital of Australia?', "What's the weather where Thomas Blanc lives?"]) {
        const r = await ask(q, { quiet: true })
        log(`BENCH turn ${JSON.stringify({ q: hide(q), ms: r?.ms, tools: (r?.calls || []).map((c) => c.name), direct: !!r?.direct, tokens: r?.tokens ?? null })}`)
      }
      log(`BENCH memory ${m()}`)
      log('PROBE done')
      return
    }
    // --listen=N: the real microphone for N seconds (a person or the Mac's `say` speaks), then the
    // normal path: TranscribePsy, BotPsy, the answer. Logs LISTEN start so the Mac knows when to speak.
    if (arg('listen', '')) {
      const secs = Number(arg('listen', '8'))
      await startListening()
      log(`LISTEN start ${secs} s`)
      await new Promise((r) => setTimeout(r, secs * 1000))
      log('LISTEN stop')
      await stopListening()
      await new Promise((r) => setTimeout(r, 40000))
      log('PROBE done')
      return
    }
    // The P2P test between two phones (debug only, needs a probe launch). Pairing, then what each side
    // asks, every step timed. The invite code is a pairing secret: it goes into a file the test reads
    // (adb on Android, devicectl on iOS) and is deleted once paired or after 10 minutes, never logged.
    //   --friends-invite=<name>   make an invite for <name> (what this phone calls the other one)
    //   --friends-accept=<code>   accept the other phone's invite; --friends-name=<name> names it here
    //   --friends-when=<words>    then ask "free <words>?" (sent as typed, filtered by the other side)
    //   --friends-say=<question>  then ask Jarvis in words ("Is iPhone free tomorrow at 3 pm?")
    //   --friends-note=<text>     then send a note
    //   --friends-stay=<s>        stay up that long afterwards, so the other phone can ask this one
    //   --friends-remove=<name>   remove that friend (as Settings > Remove does), then log the list
    //   --friends-ask-only=<name> no pairing: wait up to 60 s for that friend, then --friends-when/--friends-note
    //   --friends-expire-check    make an invite nobody uses, log the open invites before and after 10.5 min
    // --friends-rename=<old>:<new>: what this phone calls a friend (Settings shows the same).
    if (arg('friends-rename', '')) {
      try {
        const [from, to] = decodeURIComponent(arg('friends-rename', '')).split(':')
        const f = (await friendsBox.list()).friends.find((x) => x.name === from)
        const n = f ? await friendsBox.rename(f.publicKey, to) : null
        log(`FRIENDS rename ${n ? 'done' : 'not found'}`)
        await refreshFriends()
      } catch (e) { log(`FRIENDS failed ${e?.message || e}`) }
      log('PROBE done')
      return
    }
    if (arg('friends-remove', '')) {
      try {
        const name = decodeURIComponent(arg('friends-remove', ''))
        const f = (await friendsBox.list()).friends.find((x) => x.name === name)
        const t = Date.now()
        const ok = f ? await friendsBox.remove(f.publicKey) : false
        const l = await friendsBox.list()
        log(`FRIENDS remove ${ok ? `done in ${Date.now() - t} ms` : 'not found'}: ${l.friends.length} friend(s) left, ${l.openInvites} open invite(s)`)
        await refreshFriends()
      } catch (e) { log(`FRIENDS failed ${e?.message || e}`) }
      log('PROBE done')
      return
    }
    if (args.includes('--friends-expire-check')) {
      try {
        await friendsBox.invite('nobody')
        log(`FRIENDS expire check: ${(await friendsBox.list()).openInvites} open invite(s) now`)
        await new Promise((r) => setTimeout(r, 630e3))
        log(`FRIENDS expire check: ${(await friendsBox.list()).openInvites} open invite(s) after 10.5 min`)
      } catch (e) { log(`FRIENDS failed ${e?.message || e}`) }
      log('PROBE done')
      return
    }
    if (arg('friends-invite', '') || arg('friends-accept', '') || arg('friends-ask-only', '')) {
      // Android: the external files folder through the native module (expo-file-system refuses it);
      // iOS: Documents (devicectl copies it).
      const ANDROID_FILE = Platform.OS === 'android'
      const codeFile = ANDROID_FILE ? null : new File(Paths.document, 'friends-invite-code')
      const putCode = (c) => { if (ANDROID_FILE) { if (!writeTestFile('friends-invite-code', c)) throw new Error('the invite code file could not be written') } else { if (codeFile.exists) codeFile.delete(); codeFile.create(); codeFile.write(c) } }
      const dropCode = () => { try { if (ANDROID_FILE) deleteTestFile('friends-invite-code'); else if (codeFile.exists) codeFile.delete() } catch {} }
      try {
        const t0 = Date.now()
        let name
        if (arg('friends-ask-only', '')) {
          name = decodeURIComponent(arg('friends-ask-only', ''))
          await friendsBox.start()
        } else if (arg('friends-invite', '')) {
          name = decodeURIComponent(arg('friends-invite', ''))
          const code = await friendsBox.invite(name)
          const open = (await friendsBox.list()).openInvites
          dropCode(); putCode(code)
          setTimeout(dropCode, 10 * 60e3)
          log(`FRIENDS invite ready in ${Date.now() - t0} ms (${code.length} chars, in friends-invite-code)`)
          for (let i = 0; i < 300; i++) {
            await new Promise((r) => setTimeout(r, 1000))
            // Paired once our invite is used: a new friend, or a known one pairing again.
            if ((await friendsBox.list()).openInvites < open) break
          }
          dropCode()
          log(`FRIENDS paired after ${Date.now() - t0} ms`)
        } else {
          name = await friendsBox.accept(decodeURIComponent(arg('friends-accept', '')), arg('friends-name', '') ? decodeURIComponent(arg('friends-name', '')) : null)
          log(`FRIENDS accepted in ${Date.now() - t0} ms`)
        }
        const t1 = Date.now()
        let online = false
        const waitS = arg('friends-ask-only', '') ? 60 : 180
        // Every 250 ms, so launch-to-online is measured to a quarter second (epoch ms to match a Mac clock).
        for (let i = 0; i < waitS * 4 && !online; i++) {
          const l = await friendsBox.list()
          setState('friends.count', l.friends.length); ctx.current.tools = toolsNow()
          online = l.friends.some((f) => f.name === name && f.online)
          if (!online) await new Promise((r) => setTimeout(r, 250))
        }
        log(`FRIENDS ${online ? `online after ${Date.now() - t1} ms` : `not online after ${waitS} s`} (${Date.now() - t0} ms since start, ${Date.now() - JS_LOADED} ms since JS load, at ${Date.now()})`)
        await refreshFriends()
        if (arg('friends-when', '')) {
          const t = Date.now()
          const r = await friendsBox.ask(name, 'free_busy', { when: decodeURIComponent(arg('friends-when', '')) })
          log(`FRIENDS ask free_busy in ${Date.now() - t} ms -> ${r?.error ? `error ${r.error}` : `answer ${JSON.stringify(r?.answer)}, understood as ${JSON.stringify(r?.when)}`}`)
        }
        if (arg('friends-say', '')) {
          const q = decodeURIComponent(arg('friends-say', ''))
          const r = await ask(q, { quiet: true })
          log(`FRIENDS say -> ${r.ms} ms, tools ${(r.calls || []).map((c) => c.name).join(',') || 'none'}${r.direct ? ' (code)' : ''} | ${hide(JSON.stringify(String(r.reply).slice(0, 200)))}`)
        }
        if (arg('friends-note', '')) {
          const t = Date.now()
          const r = await friendsBox.ask(name, 'note', { text: decodeURIComponent(arg('friends-note', '')) })
          log(`FRIENDS note in ${Date.now() - t} ms -> ${r?.error ? `error ${r.error}` : r?.answer}`)
        }
        // --friends-watch=<seconds>: every online/offline change of this friend, with epoch ms (the other
        // phone is relaunched meanwhile; its launch time comes from its own log).
        const watch = Number(arg('friends-watch', '0')) || 0
        let was = online
        for (let i = 0; i < watch * 4; i++) {
          await new Promise((r) => setTimeout(r, 250))
          const now = (await friendsBox.list()).friends.some((f) => f.name === name && f.online)
          if (now !== was) { log(`FRIENDS watch ${now ? 'online' : 'offline'} at ${Date.now()}`); was = now }
        }
        // --friends-ping=<seconds>: a free_busy ask (1.5 s timeout) every 2 s while not answered, every 10 s
        // while answered (the friend rate-limits asks); logs each change between answered and not answered,
        // with epoch ms, so "the other phone relaunched -> first answer" is measured.
        const ping = Number(arg('friends-ping', '0')) || 0
        let ok = null; let n = 0; let fails = 0
        for (const end = Date.now() + ping * 1000; Date.now() < end;) {
          const t = Date.now()
          const r = await friendsBox.ask(name, 'free_busy', { when: 'tomorrow at 3 pm' }, 1500).catch((e) => ({ error: e?.name || 'Error' }))
          const good = !!r && !r.error && r.answer != null
          n++; if (!good) fails++
          if (good !== ok) { log(`FRIENDS ping ${good ? 'answered' : 'not answered'} at ${t} (ask ${Date.now() - t} ms${good ? '' : `, ${String(r?.error || 'no answer').slice(0, 40)}`})`); ok = good }
          await new Promise((res) => setTimeout(res, Math.max(0, (ok ? 10000 : 2000) - (Date.now() - t))))
        }
        if (ping) log(`FRIENDS ping done: ${n} asks, ${fails} not answered`)
        const stay = Number(arg('friends-stay', '0')) || 0
        for (let i = 0; i < stay / 5; i++) { await new Promise((r) => setTimeout(r, 5000)); await refreshFriends() }
      } catch (e) { log(`FRIENDS failed ${e?.message || e}`) }
      dropCode()
      log('PROBE done')
      return
    }
    // --friends-id: starts the friends' worker and logs the start of the public key (not secret), to
    // check that the identity stays the same from one launch to the next (kept in the Keystore).
    if (args.includes('--friends-id')) {
      try { await friendsBox.start(); log(`FRIENDS id ${String(friendsBox.publicKey || '').slice(0, 8)}, p2p file ${new File(Paths.document, 'p2p', 'identity.json').exists ? 'present' : 'absent'}`) } catch (e) { log(`FRIENDS id failed ${e?.message || e}`) }
      log('PROBE done')
      return
    }
    // --bare-ping: Jarvis's plugin in the SDK's Bare worker opens a TLS socket (IMAP greeting, no login).
    if (args.includes('--bare-ping')) {
      try {
        const t0 = Date.now()
        await startBare()
        log(`BARE started in ${Date.now() - t0} ms`)
        for (const host of ['imap.gmail.com', 'imap.mail.me.com']) log(`BARE ping ${JSON.stringify(await bare.ping(host))}`)
        log(`BARE lookup ${JSON.stringify(await bare.mailLookup('someone@icloud.com'))}`)
      } catch (e) { log(`BARE failed ${e?.message || e}`) }
      log('PROBE done')
      return
    }
    // --photo-test: the newest picture Jarvis made becomes the photo, then two questions about it.
    if (args.includes('--photo-test')) {
      // Android: also the folder adb can push to (Jarvis makes no pictures there).
      const ext = Platform.OS === 'android' && externalDir()
      const dir = ext ? new Directory('file://' + ext) : new Directory(Paths.document)
      const pics = dir.list().filter((f) => /^image-\d+\.png$/.test(f.name)).sort((a, b) => a.name < b.name ? 1 : -1)
      if (!pics.length) { log('PHOTO-TEST no picture found'); log('PROBE done'); return }
      for (const q of ['What is in this photo?', 'Que vois-tu sur cette photo ?']) {
        await attach(pics[0].uri, 512, 512)
        const r = await ask(q, { quiet: true })
        log(`PROBE ask ${hide(JSON.stringify(q))} -> ${r.ms} ms, tools ${(r.calls || []).map((c) => c.name).join(',') || 'none'} | ${hide(JSON.stringify(String(r.reply).slice(0, 200)))} | ${m()}`)
      }
      log('PROBE done')
      return
    }
    // --suite=parity: what the Mac app does, on this phone. iOS asks for each access first (a person
    // taps Allow). Sends stop at the confirmation card: a probe never confirms (ask with quiet skips yes/no).
    let suite = null
    if (arg('suite', '') === 'parity') {
      for (const [k, p] of Object.entries(PERMS).filter(([, p]) => !p.manual)) { const r = await p.ask().catch((e) => ({ status: `error ${e?.message || e}` })); log(`PERM ${k}: ${r.granted ? 'granted' : r.status}`) }
      refreshPerms()
      let first = 'Paul'
      try {
        const { data } = await Contacts.getContactsAsync({ fields: [Contacts.Fields.PhoneNumbers], pageSize: 200 })
        const c = data.find((x) => x.firstName && x.phoneNumbers?.length && /^[\p{L}-]{3,}$/u.test(x.firstName))
        if (c) first = c.firstName
        log(`PERM contacts: ${data.length} read, testing with a first name of ${first.length} letters`)
      } catch (e) { log(`PERM contacts read failed ${e?.message || e}`) }
      suite = [
        'Where am I?',
        "What's the weather like here today?",
        'How long would it take me to walk to the nearest pharmacy?',
        'Comment je vais à la gare la plus proche à pied ?',
        `What's ${first}'s phone number?`,
        'Any birthdays coming up this week?',
        `Text ${first} that I'll be ten minutes late.`,
        `Envoie un WhatsApp à ${first} pour dire à ce soir.`
      ]
    }
    const requests = suite || (arg('ask', '') ? decodeURIComponent(arg('ask', '')).split('|') : [
      "What's the weather in Lugano tomorrow?",
      'Who won the last Champions League final?',
      'Tell me a joke.',
      'Quel temps fera-t-il à Paris samedi ?',
      'Draw me a fox in a snowy forest at sunset.'
    ])
    // --pim-yes: the "Jarvis Test" calendar starts empty (events left by an earlier, stopped run would
    // make "the dentist appointment" ambiguous). Only that calendar, never another one.
    const emptyTestCalendar = async () => {
      for (let i = 0; i < 20 && getState('pim.test', null)?.calendarId === -1; i++) await new Promise((r) => setTimeout(r, 500))
      const cal = getState('pim.test', null)?.calendarId
      if (!cal || cal === -1) return
      const left = await calEvents(Date.now() - 864e5, Date.now() + 60 * 864e5, cal).catch(() => [])
      for (const e of left.filter((x) => x.calendarId === cal)) await calCancel({ eventId: e.eventId, instanceStart: e.instanceStart, recurring: e.recurring }).catch(() => {})
      if (left.length) log(`PROBE pim-yes ${left.length} test event(s) removed`)
    }
    if (args.includes('--pim-yes')) await emptyTestCalendar()
    for (const q of requests) {
      const r = await ask(q, { quiet: true })
      // --pim-yes (with --pim=test only): says yes to calendar and contact writes, which test mode
      // limits to the "Jarvis Test" calendar and contacts named "Jarvis Test ...". Never messages.
      if (args.includes('--pim-yes') && getState('pim.test', null) && ['calendar', 'contact'].includes(r.pending?.app)) {
        // Through confirm, as a tap on Save would: the card shows Saved and cannot be confirmed twice.
        await confirm(r.pending, true).catch((e) => log(`PROBE pim-yes error ${e?.message || e}`))
        log(`PROBE pim-yes ${r.pending.app} ${r.pending.kind || ''} -> confirmed`)
      }
      log(`PROBE ask ${hide(JSON.stringify(q))} -> ${r.ms} ms (prime ${r.primeMs}), ${r.tokens ?? '?'} tokens, tools ${(r.calls || []).map((c) => c.name).join(',') || 'none'}${r.pending ? ` (waits for yes: ${r.pending.app})` : ''} | ${hide(JSON.stringify(String(r.reply).slice(0, 160)))} | ${m()}`)
    }
    // --demo (a screen recording): no spoken self-test at the end.
    if (!args.includes('--demo') && ['ready', 'standby'].includes(getStatus().voice?.state)) {
      const said = await speak('The weather in Lugano tomorrow is light rain, between five and eleven degrees.').catch((e) => { log(`PROBE voice error ${e?.message || e}`); return null })
      log(`PROBE voice ${said ? `${said.ms} ms for ${said.seconds.toFixed(1)} s of speech` : 'failed'} | ${m()}`)
      if (said && ['ready', 'standby'].includes(getStatus().ears?.state)) {
        const t0 = Date.now()
        const heard = await use('ears', (id) => sdk.transcribe({ modelId: id, audioChunk: wavPath(said.bytes) })).catch((e) => `ERROR ${e?.message || e}`)
        log(`PROBE ears ${Date.now() - t0} ms: ${hide(JSON.stringify(String(heard)))} | ${m()}`)
      }
    }
    // --pim-yes clean-up: the "Jarvis Test ..." contacts a test made are deleted again.
    // --pim-keep: the events it made stay in the test calendar (a demo needs them afterwards).
    if (args.includes('--pim-yes') && getState('pim.test', null)) {
      if (!args.includes('--pim-keep')) await emptyTestCalendar()
      try {
        // All contacts, matched here: the name filter and `name` are not reliable on iOS.
        const { data } = await Contacts.getContactsAsync({})
        const full = (x) => x.name || [x.firstName, x.lastName].filter(Boolean).join(' ')
        const test = data.filter((x) => /^Jarvis Test\b/.test(full(x)))
        for (const c of test) await contactDelete(Platform.OS === 'android' ? Number(c.id) : c.id)
        log(`PROBE pim-yes clean-up: ${test.length} test contact(s) deleted`)
      } catch (e) { log(`PROBE pim-yes clean-up failed ${e?.message || e}`) }
    }
    // --mail-self: one real email to the connected address itself (Thomas's rule: tests send only to him).
    if (args.includes('--mail-self') && mailBox.conf) {
      const t0 = Date.now()
      try {
        const r = await mailBox.send({ to: mailBox.conf.address, toName: 'me', subject: `Jarvis test from ${Platform.OS === 'android' ? 'Android' : 'the iPhone'}`, text: `Sent by Jarvis on ${Platform.OS === 'android' ? 'Android' : 'the iPhone'} at ${new Date().toISOString()}. Test, no action needed.` })
        log(`PROBE mail-self sent in ${Date.now() - t0} ms, seen in Sent: ${!!r?.confirmed}`)
      } catch (e) { log(`PROBE mail-self error ${e?.message || e}`) }
    }
    log(`PROBE done | ${m()}`)
  }

  // WhatsApp row: installed or not.
  const waLine = apps.whatsapp === false ? 'Not on this phone' : apps.whatsapp ? (Platform.OS === 'android' && perms.sender === 'on' ? 'Jarvis sends it after your yes' : 'Opens WhatsApp with the message written') : 'Checking'
  const waAction = apps.whatsapp === false ? { label: 'Get WhatsApp', run: () => Linking.openURL(APPS.whatsapp.store) } : null

  const ready = features.brain?.state === 'ready'
  const loadingLine = Object.entries(features).find(([, f]) => f.state === 'loading')
  // Fonts are bundled (Geist); wait for them so text never flashes in another font.
  if (!fontsReady) return <View style={s.page} />
  const typed = input.trim().length > 0
  return (
    <SafeAreaView style={[s.page, Platform.OS === 'android' && bars]}>
      <StatusBar style={C.mode === 'dark' ? 'light' : 'dark'} />
      <View style={s.top}>
        <Text style={s.h1} accessibilityRole="header">Jarvis</Text>
        {p2pOn
          ? <View style={s.p2pPill} accessibilityLabel="Peer to peer on"><View style={[s.dot, { backgroundColor: C.acc }]} /><Text style={s.p2pText}>P2P</Text></View>
          : null}
        {items.length && !busy
          ? <Pressable accessibilityRole="button" accessibilityLabel="Clear chat" hitSlop={4} style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnOn]} onPress={clearChat}><MaterialIcons name="delete-outline" size={20} color={C.text} /></Pressable>
          : null}
        <Pressable accessibilityRole="button" accessibilityLabel="Settings" hitSlop={4} style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnOn]} onPress={() => setSettings(true)}><MaterialIcons name="tune" size={20} color={C.text} /></Pressable>
      </View>
      {p2pOn && friendList.length
        ? (
          <View style={s.chips}>
            {friendList.map((f) => {
              const where = f.online ? (f.near ? 'nearby' : 'online') : f.met === false ? 'not met' : 'offline'
              return (
                <View key={f.publicKey || f.name} style={s.chip} accessibilityLabel={`${f.name}, ${where}`}>
                  <View style={[s.dot, { backgroundColor: where === 'nearby' ? C.k.Text.success : where === 'online' ? C.acc : C.k.Text.disabled }]} />
                  <Text style={s.chipName} numberOfLines={1}>{f.name}</Text>
                  <Text style={s.chipWhere}>{where}</Text>
                </View>
              )
            })}
          </View>
          )
        : null}
      {loadingLine
        ? (
          <View style={s.loadRow}>
            <Text style={s.loading} numberOfLines={1}>Loading {FEATURES[loadingLine[0]].detail}</Text>
            <View style={s.track}><View style={[s.trackFill, { width: `${Math.min(100, loadingLine[1].pct || 0)}%` }]} /></View>
            <Text style={s.loadPct}>{loadingLine[1].pct || 0}%</Text>
          </View>
          )
        : null}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView ref={scroller} contentContainerStyle={[s.list, !items.length && s.listEmpty]} onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })}>
          {!items.length && ready
            ? (
              <View style={s.emptyBox}>
                <MaterialIcons name="graphic-eq" size={32} color={C.acc} />
                <Text style={s.emptyTitle}>Hold Talk and ask</Text>
                <Text style={s.empty}>Weather, a route, a contact, a message</Text>
              </View>
              )
            : null}
          {items.map((it, i) => <Item key={i} it={it} onConfirm={confirm} onShare={answerShare} />)}
          {busy ? <Text style={s.thinking}>Thinking</Text> : null}
        </ScrollView>
        <View style={s.composer}>
          {photo
            ? (
              <View style={s.attached}>
                <Image source={{ uri: photo.uri }} style={s.thumbSmall} />
                <Text style={[s.muted, { flex: 1 }]}>Photo added</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Remove the photo" style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnOn]} onPress={() => { setPhoto(null); ctx.current.photo = null }}><MaterialIcons name="close" size={20} color={C.text} /></Pressable>
              </View>
              )
            : null}
          <View style={s.bar}>
            {['ready', 'standby'].includes(features.eyes?.state)
              ? <Pressable accessibilityRole="button" accessibilityLabel="Add a photo" style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnOn, (!ready || busy) && s.off]} onPress={pickPhoto} disabled={!ready || busy}><MaterialIcons name="add-photo-alternate" size={20} color={C.text} /></Pressable>
              : null}
            <TextInput style={s.input} value={input} onChangeText={setInput} placeholder={ready ? 'Ask Jarvis' : 'Loading the brain'} placeholderTextColor={C.muted} editable={ready && !busy} onSubmitEditing={() => { const t = input; setInput(''); ask(t) }} returnKeyType="send" cursorColor={C.acc} selectionColor={C.acc} accessibilityLabel="Message Jarvis" />
            {typed
              ? <Pressable accessibilityRole="button" accessibilityLabel="Send" style={({ pressed }) => [s.sendBtn, pressed && s.sendBtnOn, (!ready || busy) && s.off]} disabled={!ready || busy} onPress={() => { const t = input; setInput(''); ask(t) }}><MaterialIcons name="arrow-upward" size={20} color={C.ink} /></Pressable>
              : null}
          </View>
          {/* 'loading' too: the button must not unmount under a finger while TranscribePsy loads */}
          {(['ready', 'standby', 'loading'].includes(features.ears?.state) || arg('gallery', '')) && !typed
            ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Hold to talk" accessibilityState={{ disabled: !ready || busy }} style={[s.mic, listening && s.micOn, (!ready || busy) && s.micOff]} onPressIn={startListening} onPressOut={() => stopListening()} disabled={!ready || busy}>
                <MaterialIcons name={listening ? 'graphic-eq' : 'mic'} size={20} color={(!ready || busy) ? C.k.Text.disabled : C.ink} />
                <Text style={[s.micText, (!ready || busy) && { color: C.k.Text.disabled }]}>{listening ? 'Listening' : busy ? 'Working' : 'Hold to talk'}</Text>
              </Pressable>
              )
            : null}
        </View>
      </KeyboardAvoidingView>
      <Modal visible={settings} animationType="slide" transparent onRequestClose={() => setSettings(false)}>
        <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: overlay }} behavior="padding">
        <ScrollView style={{ flexGrow: 0, maxHeight: '90%' }} contentContainerStyle={s.sheet} keyboardShouldPersistTaps="handled">
          <View style={s.sheetHead}>
            <Text style={s.h2} accessibilityRole="header">Settings</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close settings" style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnOn]} onPress={() => setSettings(false)}><MaterialIcons name="close" size={20} color={C.text} /></Pressable>
          </View>
          <View style={s.seg} accessibilityRole="tablist">
            {SETTINGS_TABS.map(([k, label]) => (
              <Pressable key={k} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} style={[s.segBtn, tab === k && s.segOn]} onPress={() => pickTab(k)}>
                <Text style={[s.segText, tab === k && s.segTextOn]}>{label}</Text>
              </Pressable>
            ))}
          </View>
          {tab === 'wallet'
            ? (
              <View style={{ gap: 16 }}>
                {wallet.address
                  ? (
                    <View style={{ gap: 12 }}>
                      <Text style={s.muted}>Sepolia test network</Text>
                      <View style={s.holdRow}>
                        <Text style={s.holdBig}>{holdings?.usdt ?? (holdings?.error ? '?' : '…')}</Text>
                        <Text style={s.holdUnit}>USD₮</Text>
                      </View>
                      <View style={s.row}>
                        <Text style={[s.muted, { flex: 1 }]}>{holdings?.error || (holdings?.usdt != null ? 'Network fees paid in USD₮' : 'Loading')}</Text>
                        <Pressable accessibilityRole="button" style={[s.btnSmall, holdings?.loading && s.off]} disabled={!!holdings?.loading} onPress={refreshHoldings}><Text style={s.btnSmallText}>{holdings?.loading ? 'Updating' : 'Refresh'}</Text></Pressable>
                      </View>
                      <View style={s.row}>
                        <Text style={[s.muted, { flex: 1 }]} numberOfLines={1}>{`${wallet.address.slice(0, 8)}…${wallet.address.slice(-6)}`}</Text>
                        <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => Share.share({ message: wallet.address })}><Text style={s.btnSmallText}>Share</Text></Pressable>
                        <Pressable accessibilityRole="link" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => Linking.openURL(`https://sepolia.etherscan.io/address/${wallet.address}`)}><Text style={s.btnSmallText}>Explorer</Text></Pressable>
                      </View>
                    </View>
                    )
                  : null}
          {true
            ? (
              <View style={{ gap: 8 }}>
                <View style={s.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.rowTitle}>{wallet.address ? 'Keys' : 'No wallet yet'}</Text>
                    <Text style={s.muted}>{wallet.address ? 'Backup and removal' : 'USD₮ on the test network'}</Text>
                    {wallet.error ? <Text style={s.err}>{wallet.error}</Text> : null}
                  </View>
                  {wallet.address || vaultStatus().exists
                    ? <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={walletRemove}><Text style={[s.btnSmallText, { color: C.bad }]}>{wallet.confirmDrop ? 'Tap to remove' : 'Remove'}</Text></Pressable>
                    : <Pressable accessibilityRole="button" style={[s.btnSmall, wallet.busy && s.off]} disabled={wallet.busy} onPress={walletSetup}><Text style={s.btnSmallText}>{wallet.busy ? 'Creating' : 'Create'}</Text></Pressable>}
                </View>
                {wallet.phrase
                  ? (
                    <View style={{ gap: 6 }}>
                      <Text style={s.rowTitle}>Your recovery phrase</Text>
                      <Text style={s.muted}>Write these 12 words on paper. They are the only way back if the phone or its screen lock changes. Never share them.</Text>
                      <Text style={s.eSubject}>{wallet.phrase}</Text>
                      <Pressable accessibilityRole="button" style={({ pressed }) => [s.btn, pressed && s.btnOn]} onPress={() => setWallet((w) => ({ ...w, phrase: null }))}><Text style={s.btnText}>I wrote them down</Text></Pressable>
                    </View>
                    )
                  : wallet.address
                    ? <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={walletShowPhrase}><Text style={s.btnSmallText}>Show recovery phrase</Text></Pressable>
                    : wallet.restore != null
                      ? (
                        <View style={{ gap: 6 }}>
                          <TextInput style={s.formInput} value={wallet.restore} onChangeText={(v) => setWallet((w) => ({ ...w, restore: v }))} placeholder="The 12 words" placeholderTextColor={C.muted} autoCapitalize="none" autoCorrect={false} secureTextEntry multiline={false} />
                          <Pressable accessibilityRole="button" style={[s.btn, wallet.busy && s.off]} disabled={wallet.busy} onPress={walletRestore}><Text style={s.btnText}>Restore</Text></Pressable>
                        </View>
                        )
                      : <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => setWallet((w) => ({ ...w, restore: '' }))}><Text style={s.btnSmallText}>Restore from 12 words</Text></Pressable>}
              </View>
              )
            : null}
              </View>
              )
            : null}
          {tab === 'setup'
            ? (
              <View>
                <View style={s.row}>
                  <Text style={s.rowTitle}>Email</Text>
                  <Text style={[s.state, mailConf && s.stateOn]} numberOfLines={1}>{mailConf ? mailConf.address : 'Off'}</Text>
                  {mailConf
                    ? <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={async () => { await mailBox.disconnect(); setMailConf(null); ctx.current.tools = toolsNow(); ctx.current.me = null }}><Text style={s.btnSmallText}>Disconnect</Text></Pressable>
                    : !mailForm ? <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => setMailForm({ step: 'address', address: '', password: '' })}><Text style={s.btnSmallText}>Connect</Text></Pressable> : null}
                </View>
          {mailForm && !mailConf
            ? (
              <View style={{ gap: 8 }}>
                <TextInput style={s.formInput} value={mailForm.address} onChangeText={(v) => setMailForm({ ...mailForm, address: v, step: 'address', error: null })} placeholder="Email address" placeholderTextColor={C.muted} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
                {mailForm.step === 'password' && mailForm.help
                  ? <Pressable accessibilityRole="link" accessibilityLabel="Create an app password on your provider's site" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => Linking.openURL(mailForm.help)}><Text style={s.btnSmallText}>Create app password</Text></Pressable>
                  : null}
                {mailForm.step === 'password'
                  ? <TextInput style={s.formInput} value={mailForm.password} onChangeText={(v) => setMailForm({ ...mailForm, password: v })} placeholder="xxxx xxxx xxxx xxxx" placeholderTextColor={C.muted} secureTextEntry autoCapitalize="none" accessibilityLabel="App password" />
                  : null}
                {mailForm.error ? <Text style={s.err}>{mailForm.error}</Text> : null}
                {mailForm.step === 'password'
                  ? <Pressable accessibilityRole="button" style={[s.btn, (mailForm.busy || !mailForm.password) && s.off]} disabled={mailForm.busy || !mailForm.password} onPress={mailConnect}><Text style={s.btnText}>{mailForm.busy ? 'Connecting' : 'Connect'}</Text></Pressable>
                  : <Pressable accessibilityRole="button" style={[s.btn, (mailForm.busy || !/.+@.+\..+/.test(mailForm.address)) && s.off]} disabled={mailForm.busy || !/.+@.+\..+/.test(mailForm.address)} onPress={mailContinue}><Text style={s.btnText}>{mailForm.busy ? 'Looking it up' : 'Continue'}</Text></Pressable>}
              </View>
              )
            : null}
                <View style={s.row}>
                  <Text style={s.rowTitle}>WhatsApp</Text>
                  <Text style={[s.state, apps.whatsapp && s.stateOn]}>{apps.whatsapp === false ? 'Not installed' : apps.whatsapp ? 'Installed' : 'Checking'}</Text>
                  {waAction ? <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={waAction.run}><Text style={s.btnSmallText}>{waAction.label}</Text></Pressable> : null}
                </View>
                {Object.entries(PERMS).map(([k, p]) => (
                  <View key={k} style={s.row}>
                    <Text style={s.rowTitle}>{p.label}</Text>
                    <Text style={[s.state, perms[k] === 'on' && s.stateOn]}>{perms[k] === 'on' ? 'Allowed' : perms[k] === 'denied' ? 'Blocked' : 'Off'}</Text>
                    {perms[k] === 'on'
                      ? null
                      : <Pressable accessibilityRole="button" accessibilityLabel={`${perms[k] === 'denied' ? 'Open Settings for' : 'Allow'} ${p.label}`} style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => allow(k)}><Text style={s.btnSmallText}>{perms[k] === 'denied' ? 'Open Settings' : 'Allow'}</Text></Pressable>}
                  </View>
                ))}
                <Text style={s.h3}>Appearance</Text>
                <View style={[s.seg, { marginTop: scale[200] }]} accessibilityRole="radiogroup">
                  {[['dark', 'Dark'], ['light', 'Light'], ['system', 'System']].map(([k, label]) => (
                    <Pressable key={k} accessibilityRole="radio" accessibilityState={{ selected: look === k }} style={[s.segBtn, look === k && s.segOn]} onPress={() => setLook(k)}>
                      <Text style={[s.segText, look === k && s.segTextOn]}>{label}</Text>
                    </Pressable>
                  ))}
                </View>
                <View style={[s.row, { marginTop: scale[200] }]}>
                  <Text style={[s.rowTitle, { flex: 1 }]}>Chat</Text>
                  <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={clearChat}><Text style={[s.btnSmallText, { color: C.bad }]}>Clear chat</Text></Pressable>
                </View>
              </View>
              )
            : null}
          {tab === 'models'
            ? (
              <View>
                <Text style={s.muted}>{[diskFreeGB() != null ? `${diskFreeGB().toFixed(1)} GB storage free` : null, mem ? `${Math.round(mem.availableMB)} MB memory free` : null].filter(Boolean).join(', ')}</Text>
                {Object.entries(FEATURES).filter(([, f]) => !f.hidden).map(([name, f]) => (
                  <View key={name} style={s.row}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.rowTitle}>{f.label}</Text>
                      <Text style={s.small}>{f.detail}, {f.needMB} MB memory</Text>
                    </View>
                    <Text style={[s.state, { flex: 0 }, features[name]?.state === 'ready' && s.stateOn, ['no-room', 'no-disk', 'crashed', 'failed'].includes(features[name]?.state) && { color: C.bad }]}>{stateShort(features[name])}</Text>
                    {f.required ? null : <Switch value={enabled(name)} onValueChange={(v) => setEnabled(name, v)} trackColor={{ true: C.k.Surface.highlighted, false: C.raised }} thumbColor={C.k.Surface.knob} ios_backgroundColor={C.raised} accessibilityLabel={f.label} />}
                  </View>
                ))}
              </View>
              )
            : null}
          {tab === 'friends'
            ? (
              <View>
                <View style={s.row}>
                  <Text style={s.rowTitle}>P2P</Text>
                  <Text style={[s.state, p2pOn && !friendsOff && s.stateOn]}>{friendsOff === 'locked' ? 'Waiting for unlock' : friendsOff ? 'Off' : p2pOn ? 'On' : friendList.length ? 'Starting' : 'Off'}</Text>
                {friendsOff && friendsOff !== 'unsaved'
                  ? <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => friendsBox.retry().then(() => { showFriendsOff(); refreshFriends() }).catch((e) => { log(`FRIENDS retry failed ${e?.message || e}`); showFriendsOff() })}><Text style={s.btnSmallText}>Try again</Text></Pressable>
                  : null}
                {friendsOff === 'damaged'
                  ? (
                    <Pressable
                      accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]}
                      onPress={() => Alert.alert('Reset friends key?', 'Every friend has to add you again with a new code.', [
                        { text: 'Keep', style: 'cancel' },
                        { text: 'Reset', style: 'destructive', onPress: () => friendsBox.resetIdentity().then(() => { showFriendsOff(); refreshFriends() }).catch((e) => { log(`FRIENDS reset failed ${e?.message || e}`); showFriendsOff() }) }
                      ])}
                    ><Text style={s.btnSmallText}>Reset key</Text></Pressable>
                    )
                  : null}
                </View>
                {friendsOff && friendsOff !== 'locked' ? <Text style={s.err}>{friendsOff === 'unsaved' ? 'Key not saved. Restart Jarvis.' : 'Key on this phone unreadable.'}</Text> : null}
                {friendList.length ? null : <Text style={s.muted}>No friends yet</Text>}
                {friendList.map((f) => {
                  const where = f.online ? (f.near ? 'Nearby' : 'Online') : f.met === false ? 'Not met' : 'Offline'
                  return (
                    <View key={f.publicKey || f.name} style={s.row}>
                      <Text style={[s.rowTitle, { flex: 1 }]} numberOfLines={1}>{f.name}</Text>
                      <View style={[s.dot, { backgroundColor: where === 'Nearby' ? C.k.Text.success : where === 'Online' ? C.acc : C.k.Text.disabled }]} />
                      <Text style={[s.state, { flex: 0 }]}>{where}</Text>
                      <Pressable
                        accessibilityRole="button" accessibilityLabel={`Remove ${f.name}`} hitSlop={4} style={({ pressed }) => [s.iconBtn, pressed && s.iconBtnOn]}
                        onPress={() => Alert.alert(`Remove ${f.name}?`, `${f.name}'s Jarvis can no longer ask you anything. To add them back, you make a new code.`, [
                          { text: 'Keep', style: 'cancel' },
                          { text: 'Remove', style: 'destructive', onPress: () => friendsBox.remove(f.publicKey).then(refreshFriends).catch((e) => log(`FRIENDS remove failed ${e?.message || e}`)) }
                        ])}
                      ><MaterialIcons name="person-remove" size={20} color={C.text} /></Pressable>
                    </View>
                  )
                })}
          {friendCode?.mine
            ? <Text style={s.muted} selectable>Code shared: works once, 10 minutes, Jarvis open</Text>
            : null}
          {friendCode?.inviting
            ? (
              <View style={{ gap: 8 }}>
                <TextInput style={s.formInput} value={friendCode.name || ''} onChangeText={(v) => setFriendCode({ ...friendCode, name: v })} placeholder="Who is it for?" placeholderTextColor={C.muted} />
                <Pressable accessibilityRole="button" style={[s.btn, (friendCode.busy || !friendCode.name) && s.off]} disabled={friendCode.busy || !friendCode.name} onPress={inviteFriend}><Text style={s.btnText}>Share an invite</Text></Pressable>
              </View>
              )
            : friendCode && 'input' in friendCode
            ? (
              <View style={{ gap: 8 }}>
                <TextInput style={s.formInput} value={friendCode.input} onChangeText={(v) => setFriendCode({ ...friendCode, input: v })} placeholder="Friend's code" placeholderTextColor={C.muted} autoCapitalize="none" autoCorrect={false} />
                <TextInput style={s.formInput} value={friendCode.name || ''} onChangeText={(v) => setFriendCode({ ...friendCode, name: v })} placeholder="Their name" placeholderTextColor={C.muted} />
                {friendCode.error ? <Text style={s.err}>{friendCode.error}</Text> : null}
                <Pressable accessibilityRole="button" style={[s.btn, (friendCode.busy || !friendCode.input || !(friendCode.name || '').trim()) && s.off]} disabled={friendCode.busy || !friendCode.input || !(friendCode.name || '').trim()} onPress={addFriend}><Text style={s.btnText}>{friendCode.busy ? 'Adding' : 'Add friend'}</Text></Pressable>
              </View>
              )
            : (
              <View style={[s.row, { gap: 8 }]}>
                <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => setFriendCode({ inviting: true, name: '' })} disabled={friendCode?.busy}><Text style={s.btnSmallText}>Invite</Text></Pressable>
                <Pressable accessibilityRole="button" style={({ pressed }) => [s.btnSmall, pressed && s.btnSmallOn]} onPress={() => setFriendCode({ input: '' })}><Text style={s.btnSmallText}>Add a code</Text></Pressable>
              </View>
              )}
                {friendsBox.publicKey
                  ? (
                    <View style={[s.row, { marginTop: scale[400] }]}>
                      <Text style={s.rowTitle}>This phone</Text>
                      <Text style={[s.state, s.mono]} selectable>{friendsBox.publicKey.slice(0, 8)}</Text>
                    </View>
                    )
                  : null}
              </View>
              )
            : null}
          <Pressable accessibilityRole="button" style={({ pressed }) => [s.btn, pressed && s.btnOn]} onPress={() => setSettings(false)}><Text style={s.btnText}>Done</Text></Pressable>
        </ScrollView>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  )
}

// Routing rule families turned off without a build (core/intent.mjs ids): setState('route.off', [...])
// or the launch argument --route-off=<id,...> (this launch only, for before/after measures).
const ROUTE_OFF = (() => { const a = arg('route-off', null); if (a != null) return a.split(',').map((x) => x.trim()).filter(Boolean); const s = getState('route.off', []); return Array.isArray(s) ? s.map(String) : [] })()
// Settings: one job per tab, the same four on both phones.
const SETTINGS_TABS = [['setup', 'Setup'], ['models', 'Models'], ['friends', 'Friends'], ['wallet', 'Wallet']]
// What opens the wallet's key on this phone (the vault asks for it on every read).
const UNLOCK = Platform.OS === 'ios' ? 'Face ID or passcode' : 'fingerprint or screen lock'
const UNLOCK_SHORT = Platform.OS === 'ios' ? 'Face ID' : 'fingerprint'
/** Free storage on the phone in GB, or null when it cannot be read. */
function diskFreeGB () { try { const b = Paths.availableDiskSpace; return typeof b === 'number' && b > 0 ? b / 1e9 : null } catch { return null } }
/** A model's state in one or two words (Settings > Models). */
function stateShort (f) {
  if (!f) return 'Waiting'
  return { ready: 'Ready', standby: 'On demand', loading: `Loading ${f.pct || 0}%`, off: 'Off', idle: 'Off', 'no-room': 'No memory', 'no-disk': 'No space', crashed: 'Crashed', failed: 'Failed' }[f.state] || f.state
}


// Cards that show content the user reads themselves (an email, a list, a conversation).
const READING = new Set(['email', 'emails', 'messages'])
/** The reply under reading cards: the model's own when it is short and not a list, else one
 *  sentence written here from the cards (how many, and the newest). */
function overCards (reply, cards, lang) {
  const shown = (cards || []).filter((c) => READING.has(c.type))
  const text = String(reply || '').trim()
  if (!shown.length) return text
  const listy = text.split('\n').filter((l) => /^\s*(\d+[.)]|[-•*])\s/.test(l)).length >= 2
  if (text && !listy && text.length <= 240) return text
  const fr = lang === 'fr'
  const one = shown.find((c) => c.type === 'email'); const more = shown.find((c) => c.type === 'emails')
  if (one) {
    const n = 1 + (more?.items?.length || 0)
    const unread = [one, ...(more?.items || [])].filter((m) => m.unread).length
    const all = unread === n
    const head = fr
      ? `${n} mail${n > 1 ? 's' : ''}${all ? ` non lu${n > 1 ? 's' : ''}` : unread ? `, dont ${unread} non lu${unread > 1 ? 's' : ''}` : ''}.`
      : `${n}${all ? ' unread' : ''} email${n > 1 ? 's' : ''}${unread && !all ? `, ${unread} unread` : ''}.`
    const subj = String(one.subject || '').replace(/\s+/g, ' ').trim()
    const short = subj.length > 60 ? `${subj.slice(0, 57).replace(/\s+\S*$/, '')}…` : subj
    return `${head} ${fr ? `Le plus récent vient de ${one.from || one.address} : « ${short || 'sans sujet'} ».` : `The newest is from ${one.from || one.address}: "${short || 'no subject'}".`}`
  }
  const chat = shown.find((c) => c.type === 'messages')
  const items = chat?.items || []; const last = items[items.length - 1]
  if (!last) return text
  return fr ? `${items.length} message${items.length > 1 ? 's' : ''}${chat.title ? ` avec ${chat.title}` : ''}. Le dernier vient de ${last.mine ? 'toi' : last.who}.` : `${items.length} message${items.length > 1 ? 's' : ''}${chat.title ? ` with ${chat.title}` : ''}. The last one is from ${last.mine ? 'you' : last.who}.`
}

// A send that waits for the user's yes, or that is done: which app, to whom, and exactly what goes.
// A calendar or contact change waiting for "yes": what it is now, what it becomes, where it goes.
function PimCard ({ a, done, onConfirm }) {
  const cal = a.app === 'calendar'
  const head = cal ? { create: 'New event', change: 'Change event', cancel: 'Cancel event' }[a.kind] : a.kind === 'new' ? 'New contact' : 'Change contact'
  const ev = (e) => eventLine({ ...e, calendar: null })
  return (
    <View style={[s.card, s.sendCard]} accessibilityRole="summary" accessibilityLabel={`${head}, ${a.to}`}>
      <View style={s.sendHead}>
        <Text style={s.sendApp}>{head}</Text>
        <Text style={s.sendTo} numberOfLines={1}>{cal ? a.to : a.to}</Text>
      </View>
      {cal && a.kind !== 'create' ? <Text style={[s.eBody, a.kind === 'change' && s.was]}>{ev(a.before)}</Text> : null}
      {cal && a.kind !== 'cancel' ? <Text style={s.eSubject}>{ev(a.kind === 'create' ? a : a.after)}</Text> : null}
      {cal && a.invitees?.length ? <Text style={s.muted}>Invites {a.invitees.map((p) => `${p.name} (${p.email})`).join(', ')}</Text> : null}
      {cal && a.told?.length ? <Text style={s.muted}>{a.kind === 'cancel' ? 'Tells' : 'Sends the change to'} {a.told.map((p) => `${p.name} (${p.email})`).join(', ')}</Text> : null}
      {cal && a.missing?.length ? <Text style={s.muted}>Not invited: {a.missing.join('; ')}</Text> : null}
      {cal && a.clash?.length ? <Text style={[s.muted, { color: C.bad }]}>Overlaps {a.clash.join(', ')}</Text> : null}
      {!cal ? (a.changes || []).map(([k, was, now], i) => (
        <View key={i} style={s.change}>
          <Text style={s.changeKey}>{k}</Text>
          <View style={{ flex: 1 }}>{was ? <Text style={[s.eBody, s.was]}>{was}</Text> : null}<Text style={s.eBody}>{now}</Text></View>
        </View>
      )) : null}
      {done
        ? <Text style={[s.muted, done === 'sent' && { color: C.acc }, done === 'failed' && { color: C.bad }]}>{{ sending: 'Saving', sent: cal && a.kind === 'cancel' ? 'Cancelled' : 'Saved', failed: 'Not saved', cancelled: 'Not changed' }[done] || 'Confirmed'}</Text>
        : (
          <View style={s.confirm}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.cNo, pressed && s.btnSmallOn]} onPress={() => onConfirm(a, false)}><Text style={s.btnGhostText}>{cal && a.kind === 'cancel' ? 'Keep it' : 'Cancel'}</Text></Pressable>
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.cYes, pressed && s.btnOn]} onPress={() => onConfirm(a, true)}><Text style={s.btnText}>{cal && a.kind === 'cancel' ? 'Cancel it' : 'Save'}</Text></Pressable>
          </View>
          )}
    </View>
  )
}

function SendCard ({ a, done, onConfirm }) {
  if (a.app === 'calendar' || a.app === 'contact') return <PimCard a={a} done={done} onConfirm={onConfirm} />
  if (a.app === 'wallet') {
    return (
      <View style={[s.card, s.sendCard]} accessibilityRole="summary" accessibilityLabel={`Send ${a.amount} test ${a.asset} to ${a.to}`}>
        <View style={s.sendHead}>
          <Text style={s.sendApp}>Wallet</Text>
          <Text style={s.sendTo} numberOfLines={1}>{a.net}</Text>
        </View>
        <Text style={s.eSubject}>{a.amount} {a.asset}</Text>
        {a.toName ? <Text style={s.rowTitle}>To {a.toName}</Text> : null}
        <Text style={s.eBody} selectable>{a.toName ? a.to : `To ${a.to}`}</Text>
        {a.warn ? <Text style={[s.muted, { color: C.bad }]}>{a.warn}</Text> : null}
        {a.first ? <Text style={s.muted}>This first payment also turns on fees in USD₮ for this address (EIP-7702).</Text> : null}
        <Text style={s.muted}>Network fee at most {a.fee}, paid in USD₮. Your {UNLOCK} confirms.</Text>
        {done
          ? <Text style={[s.muted, done === 'sent' && { color: C.acc }, done === 'failed' && { color: C.bad }]}>{{ sending: `Waiting for your ${UNLOCK_SHORT}`, sent: 'Sent', failed: 'Not sent', cancelled: 'Cancelled', unknown: 'No answer yet: check before sending again' }[done] || done}</Text>
          : (
            <View style={s.confirm}>
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.cNo, pressed && s.btnSmallOn]} onPress={() => onConfirm(a, false)}><Text style={s.btnGhostText}>Cancel</Text></Pressable>
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.cYes, pressed && s.btnOn]} onPress={() => onConfirm(a, true)}><Text style={s.btnText}>Send</Text></Pressable>
            </View>
            )}
      </View>
    )
  }
  const mail = a.app === 'mail'
  const app = mail ? 'Mail' : /whatsapp/i.test(a.app || '') ? 'WhatsApp' : 'Messages'
  return (
    <View style={[s.card, s.sendCard]} accessibilityRole="summary" accessibilityLabel={`${app} to ${a.to}`}>
      <View style={s.sendHead}>
        <Text style={s.sendApp}>{app}</Text>
        <Text style={s.sendTo} numberOfLines={1}>To {a.to}{a.handle && a.handle !== a.to ? `  ${a.handle}` : ''}</Text>
      </View>
      {mail
        ? (
          <View style={{ gap: 4 }}>
            <Text style={s.eSubject}>{a.subject || '(no subject)'}</Text>
            <ScrollView style={s.eBodyBox} nestedScrollEnabled><Text style={s.eBody}>{a.text}</Text></ScrollView>
          </View>
          )
        : <View style={[s.bubble, s.bubbleMine]}><Text style={s.bText}>{a.text}</Text></View>}
      {done
        ? <Text style={[s.muted, done === 'sent' && { color: C.acc }, done === 'failed' && { color: C.bad }]}>{{ sending: 'Sending', sent: 'Sent', opened: 'Opened to send', failed: 'Not sent', cancelled: 'Cancelled' }[done] || 'Confirmed'}</Text>
        : (
          <View style={s.confirm}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.cNo, pressed && s.btnSmallOn]} onPress={() => onConfirm(a, false)}><Text style={s.btnGhostText}>Cancel</Text></Pressable>
            <Pressable accessibilityRole="button" style={({ pressed }) => [s.cYes, pressed && s.btnOn]} onPress={() => onConfirm(a, true)}><Text style={s.btnText}>Send</Text></Pressable>
          </View>
          )}
    </View>
  )
}

// A friend's payment: what their Jarvis said, then what the chain shows. Never "received" on their word.
function PaymentCard ({ it }) {
  const line = { checking: 'Checking on chain', received: 'Received', not: 'Not received', counted: 'Already counted before' }[it.state] || it.state
  return (
    <View style={[s.card, s.sendCard]} accessibilityRole="summary" accessibilityLabel={`${it.from} sent you ${it.amount} USD₮, ${line}`}>
      <View style={s.sendHead}><Text style={s.sendApp}>Wallet</Text><Text style={s.sendTo} numberOfLines={1}>Sepolia test network</Text></View>
      <Text style={s.eSubject}>{it.from} sent you {it.amount} USD₮</Text>
      {it.wallet ? <Text style={s.muted} selectable>From {it.wallet}</Text> : null}
      <Text style={[s.muted, it.state === 'received' && { color: C.acc }, it.state === 'not' && { color: C.bad }]}>{line}</Text>
      {it.url ? <Pressable accessibilityRole="link" onPress={() => Linking.openURL(it.url)}><Text style={[s.muted, { textDecorationLine: 'underline' }]}>{it.state === 'received' ? 'Open the transaction' : 'Open the operation'}</Text></Pressable> : null}
    </View>
  )
}

function ShareCard ({ it, onShare }) {
  return (
    <View style={[s.card, s.sendCard]} accessibilityRole="summary" accessibilityLabel={it.field === 'wallet' ? `${it.from} asks for your wallet address` : `${it.from} asks for your email`}>
      <View style={s.sendHead}><Text style={s.sendApp}>P2P</Text><Text style={s.sendTo} numberOfLines={1}>{it.from}</Text></View>
      {it.field === 'wallet'
        ? (
          <>
            <Text style={s.eSubject}>Share your wallet address?</Text>
            <Text style={s.muted}>{it.from} wants to send you USD₮.</Text>
            <Text style={s.eBody} selectable>{it.value}</Text>
          </>
          )
        : (
          <>
            <Text style={s.eSubject}>{it.email ? `Share ${it.email}?` : 'No email to share'}</Text>
            <Text style={s.muted}>For a calendar invite from {it.from}.</Text>
          </>
          )}
      {it.done
        ? <Text style={[s.muted, it.done === 'shared' && { color: C.acc }]}>{{ shared: 'Shared', kept: 'Not shared', expired: 'Expired' }[it.done]}</Text>
        : it.value
          ? (
            <View style={s.confirm}>
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.cNo, pressed && s.btnSmallOn]} onPress={() => onShare(it, false)}><Text style={s.btnGhostText}>Don't share</Text></Pressable>
              <Pressable accessibilityRole="button" style={({ pressed }) => [s.cYes, pressed && s.btnOn]} onPress={() => onShare(it, true)}><Text style={s.btnText}>Share</Text></Pressable>
            </View>
            )
          : null}
    </View>
  )
}

function Item ({ it, onConfirm, onShare }) {
  if (it.k === 'share') return <View style={s.jarvis}><ShareCard it={it} onShare={onShare} /></View>
  if (it.k === 'payment') return <View style={s.jarvis}><PaymentCard it={it} /></View>
  if (it.k === 'user') return <View style={s.user}>{it.photo ? <Image source={{ uri: it.photo }} style={s.thumb} /> : null}<Text style={s.userText}>{it.text}</Text></View>
  if (it.k === 'note') return it.url ? <Pressable accessibilityRole="link" onPress={() => Linking.openURL(it.url)}><Text style={[s.muted, { textDecorationLine: 'underline' }]}>{it.text}</Text></Pressable> : <Text style={s.muted}>{it.text}</Text>
  return (
    <View style={s.jarvis}>
      {it.cards?.map((c, i) => <Card key={i} c={c} />)}
      {it.text ? <Text style={s.answer}>{it.text}</Text> : null}
      {it.pending || it.sent
        ? <SendCard a={it.pending || it.sent} done={it.pending ? null : it.done} onConfirm={onConfirm} />
        : it.done ? <Text style={s.muted}>{{ sending: 'Sending', sent: 'Sent', opened: 'Opened to send', failed: 'Not sent', cancelled: 'Cancelled' }[it.done] || 'Confirmed'}</Text> : null}
      {it.ms ? <Text style={s.meta}>{(it.ms / 1000).toFixed(1)} s</Text> : null}
    </View>
  )
}

// The time of a message, as on the Mac: "14:05" today, "Yesterday 14:05", else "Mon 16 Nov".
function msgTime (iso) {
  const d = new Date(iso); const clock = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const diff = Math.round((new Date(new Date().toDateString()) - new Date(d.toDateString())) / 864e5)
  return diff === 0 ? clock : diff === 1 ? `Yesterday ${clock}` : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

// The Mac's icons (public/index.html symbols) as PNGs, tinted here.
const ICONS = {
  sun: require('../assets/icons/sun.png'), partly: require('../assets/icons/partly.png'), cloud: require('../assets/icons/cloud.png'),
  fog: require('../assets/icons/fog.png'), rain: require('../assets/icons/rain.png'), snow: require('../assets/icons/snow.png'),
  storm: require('../assets/icons/storm.png'), phone: require('../assets/icons/phone.png'), mail: require('../assets/icons/mail.png'),
  place: require('../assets/icons/place.png'), cake: require('../assets/icons/cake.png')
}
function Icon ({ name, size = 24, color = C.text }) {
  return ICONS[name] ? <Image source={ICONS[name]} style={{ width: size, height: size, tintColor: color }} accessibilityElementsHidden importantForAccessibility="no" /> : <View style={{ width: size, height: size }} />
}

function Card ({ c }) {
  if (c.type === 'events') {
    // The calendar, as a list under its day or range: time on the left, title, place, calendar.
    return (
      <View style={[s.card, s.eList]}>
        <Text style={[s.muted, { paddingTop: 8 }]}>{c.title}</Text>
        {(c.items || []).map((e, i, all) => {
          const a = new Date(e.start); const b = new Date(e.end)
          // Several days in one card ("next week"): the day goes above the time.
          const days = new Set(all.map((x) => new Date(x.start).toDateString())).size > 1
          const day = days && (i === 0 || new Date(all[i - 1].start).toDateString() !== a.toDateString()) ? a.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : null
          const t = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
          return (
            <View key={i}>
            {day ? <Text style={[s.muted, { paddingTop: 8 }]}>{day}</Text> : null}
            <View style={[s.eRow, i > 0 && !day && s.eRowLine]}>
              <Text style={s.evTime}>{e.allDay ? 'All day' : `${t(a)}\n${t(b)}`}</Text>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={s.eFrom} numberOfLines={2}>{e.title}</Text>
                {e.place || e.calendar ? <Text style={s.eRowSubject} numberOfLines={1}>{[e.place, e.calendar].filter(Boolean).join(' · ')}</Text> : null}
              </View>
            </View>
            </View>
          )
        })}
      </View>
    )
  }
  if (c.type === 'messages') {
    // The same card as the Mac: a box named after the app, the conversation as chat bubbles (oldest
    // first, the user's own on the right), so what was read there is never taken for Jarvis's words.
    const wa = /whatsapp/i.test(c.app || '') && !/messages/i.test(c.app || '')
    const several = / and /.test(c.app || '')
    let box = null // opens on the newest message, at the bottom, as a chat app does
    return (
      <View style={[s.card, s.chat]}>
        <View style={s.chatHead}>
          <Text style={[s.chatApp, wa && s.chatAppWa]}>{c.app || 'Messages'}</Text>
          {c.title ? <Text style={s.chatTitle} numberOfLines={1}>· {c.title}</Text> : null}
        </View>
        <ScrollView ref={(r) => { box = r }} style={s.bubbles} contentContainerStyle={s.bubblesIn} nestedScrollEnabled onContentSizeChange={() => box?.scrollToEnd({ animated: false })}>
          {(c.items || []).map((m, i) => (
            <View key={i} style={[s.bubble, m.mine && s.bubbleMine]}>
              <Text style={[s.bMeta, m.mine && s.bMetaMine]}>{m.mine ? 'You' : m.who} · {msgTime(m.at)}{several ? ` · ${m.app}` : ''}</Text>
              <Text style={s.bText}>{m.text}</Text>
            </View>
          ))}
        </ScrollView>
      </View>
    )
  }
  if (c.type === 'weather') {
    // As on the Mac: the place and the sky now, the temperature large; then one row per day
    // (label, sky icon, chance of rain from 10 %, low, high).
    return (
      <View style={s.card} accessibilityLabel={`Weather in ${c.place || 'this place'}`}>
        <View style={s.wHead}>
          <View style={{ flex: 1 }}>
            <Text style={s.wPlace}>{c.place || c.city || 'Weather'}</Text>
            {c.now?.desc ? <Text style={s.wDesc}>{c.now.desc}</Text> : null}
          </View>
          {c.now
            ? <View style={s.wNow}><Icon name={c.now.sky} size={24} /><Text style={s.wTemp}>{c.now.temp}°</Text></View>
            : null}
        </View>
        {(c.days || []).map((d, i) => (
          <View key={i} style={s.wDay} accessibilityLabel={`${d.label}: ${d.desc}, ${d.min} to ${d.max} degrees`}>
            <Text style={s.wLabel} numberOfLines={1}>{d.label}</Text>
            <Icon name={d.sky} size={24} />
            <Text style={s.wRain}>{d.rain >= 10 ? `${d.rain}%` : ''}</Text>
            <Text style={s.wMin}>{d.min}°</Text>
            <Text style={s.wMax}>{d.max}°</Text>
          </View>
        ))}
      </View>
    )
  }
  if (c.type === 'wallet') {
    return (
      <View style={s.card}>
        <Text style={s.muted}>Wallet, {c.net}</Text>
        <Text style={s.cName}>{c.eth}</Text>
        {c.fee ? <Text style={s.muted}>{c.fee}</Text> : null}
        <Text style={s.muted} selectable>{c.address}</Text>
      </View>
    )
  }
  if (c.type === 'contact') {
    // As on the Mac: initials in a circle and the name, then one line per value with its icon.
    const initials = String(c.name || '').split(/\s+/).map((w) => (w.match(/\p{L}/u) || [''])[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()
    const line = (icon, text, k) => <View key={k} style={s.cLine}><Icon name={icon} size={16} color={C.muted} /><Text style={s.cText} selectable>{text}</Text></View>
    return (
      <View style={s.card}>
        <View style={s.cHead}>
          <View style={s.avatar}><Text style={s.avatarText}>{initials || '?'}</Text></View>
          <Text style={s.cName}>{c.name}</Text>
        </View>
        {(c.phones || []).map((p, i) => line('phone', p, `p${i}`))}
        {(c.emails || []).map((e, i) => line('mail', e, `e${i}`))}
        {(c.addresses || []).map((a, i) => line('place', a, `a${i}`))}
        {c.birthday ? line('cake', c.birthday, 'b') : null}
      </View>
    )
  }
  if (c.type === 'email') {
    // As on the Mac: sender and address, time, the subject (a dot when unread), the body in its own
    // scrolling box, so the email reads as an email and never as Jarvis's words.
    return (
      <View style={s.card}>
        <View style={s.eHead}>
          <View style={{ flex: 1 }}>
            <Text style={s.eFrom} numberOfLines={1}>{c.from || c.address}</Text>
            {c.address && c.address !== c.from ? <Text style={s.eAddr} numberOfLines={1}>{c.address}</Text> : null}
          </View>
          <Text style={s.eTime}>{msgTime(c.at)}</Text>
        </View>
        <Text style={s.eSubject}>{c.unread ? <Text style={s.eDot}>●  </Text> : null}{c.subject || '(no subject)'}</Text>
        <ScrollView style={s.eBodyBox} nestedScrollEnabled>
          <Text style={s.eBody}>{String(c.text || '').replace(/\[image:[^\]]*\]\s*/gi, '')}</Text>
        </ScrollView>
      </View>
    )
  }
  if (c.type === 'emails') {
    return (
      <View style={[s.card, s.eList]}>
        {(c.items || []).map((m, i) => (
          <View key={i} style={[s.eRow, i > 0 && s.eRowLine]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.eFrom} numberOfLines={1}>{m.unread ? <Text style={s.eDot}>●  </Text> : null}{m.from}</Text>
              <Text style={s.eRowSubject} numberOfLines={1}>{m.subject || '(no subject)'}</Text>
            </View>
            <Text style={s.eTime}>{msgTime(m.at)}</Text>
          </View>
        ))}
      </View>
    )
  }
  if (c.type === 'image') {
    return <Image source={{ uri: c.uri }} style={s.picture} accessibilityLabel={c.prompt} />
  }
  if (c.type === 'route') {
    const how = { walking: 'on foot', driving: 'by car', transit: 'by public transport' }[c.mode] || ''
    return (
      <Pressable accessibilityRole="link" accessibilityLabel={`Open the route to ${c.to} in Maps`} style={s.card} onPress={() => Linking.openURL(c.url)}>
        {c.map ? <Image source={{ uri: c.map }} style={s.map} /> : null}
        <Text style={s.cardTitle}>{c.to}</Text>
        {c.minutes != null ? <Text style={s.big}>{c.minutes} min</Text> : null}
        <Text style={s.muted}>{c.km != null ? `${c.km} km ` : ''}{how}{c.from ? `, from ${c.from}` : ''}</Text>
        <Text style={s.link}>Open in Maps</Text>
      </Pressable>
    )
  }
  return null
}

function makeStyles (C) {
  // Every value is a QVAC Library 2.0 token (src/theme.js): Surface/Text/Border colours, scale/ spacing,
  // Border Radius, text styles. Cards follow the library's Permission Prompt (Surface/primary, md corners,
  // 12 pt padding) and data rows its List Item; buttons follow Button (Primary = Surface/action).
  const k = C.k
  const btnBase = { borderRadius: radius.lg, paddingVertical: scale[300], paddingHorizontal: scale[400], gap: scale[200], flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 44 }
  const field = { backgroundColor: k.Surface['primary-elevated'], color: C.text, borderColor: C.line, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: scale[300], minHeight: 44, ...type['M/Regular'] }
  return StyleSheet.create({
    page: { flex: 1, backgroundColor: C.bg },
    top: { flexDirection: 'row', alignItems: 'center', paddingLeft: scale[400], paddingRight: scale[200], paddingVertical: scale[200] },
    h1: { ...type.H6, color: k.Text.heading, flex: 1 },
    h2: { ...type.H6, color: k.Text.heading, flex: 1 },
    h3: { ...type['M/Medium'], color: C.muted, marginTop: scale[400] },
    iconBtn: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
    iconBtnOn: { backgroundColor: k.Surface['primary-pressed'] },
    iconText: { ...type.Button, color: C.text },
    loadRow: { flexDirection: 'row', alignItems: 'center', gap: scale[200], paddingHorizontal: scale[400], paddingBottom: scale[200] },
    loading: { ...type.Caption, color: C.muted, flexShrink: 1 },
    track: { flex: 1, height: scale[100], borderRadius: radius.xsm, backgroundColor: C.raised, overflow: 'hidden' },
    trackFill: { height: '100%', backgroundColor: k.Surface.highlighted },
    loadPct: { ...type.Caption, color: C.muted, width: 40, textAlign: 'right', fontVariant: ['tabular-nums'] },
    list: { padding: scale[400], gap: scale[400] },
    listEmpty: { flexGrow: 1, justifyContent: 'center' },
    emptyBox: { alignItems: 'center', gap: scale[200] },
    emptyTitle: { ...type['L/Medium'], color: k.Text.heading, marginTop: scale[200] },
    empty: { ...type['M/Regular'], color: C.muted, textAlign: 'center' },
    thinking: { ...type['M/Regular'], color: C.muted },
    user: { alignSelf: 'flex-end', backgroundColor: C.raised, borderRadius: radius.lg, borderBottomRightRadius: radius.xsm, padding: scale[300], maxWidth: 320, gap: scale[200] },
    userText: { ...type['M/Regular'], color: C.text },
    jarvis: { gap: scale[300] },
    answer: { ...type['L/Regular'], lineHeight: 24, color: C.text },
    meta: { ...type.Caption, color: C.muted },
    p2pPill: { flexDirection: 'row', alignItems: 'center', gap: scale[100], paddingHorizontal: scale[200], paddingVertical: scale[100], borderRadius: radius.sm, backgroundColor: k.Surface.secondary, marginRight: scale[100] },
    p2pText: { ...type.Caption, color: C.text },
    dot: { width: 8, height: 8, borderRadius: 4 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: scale[200], paddingHorizontal: scale[400], paddingBottom: scale[200] },
    chip: { flexDirection: 'row', alignItems: 'center', gap: scale[100], paddingHorizontal: scale[200], paddingVertical: scale[100], borderRadius: radius.md, backgroundColor: C.raised },
    chipName: { ...type['M/Regular'], color: C.text, maxWidth: 140 },
    chipWhere: { ...type.Caption, color: C.muted },
    muted: { ...type['M/Regular'], color: C.muted },
    card: { backgroundColor: C.card, borderColor: C.line, borderWidth: 1, borderRadius: radius.lg, padding: scale[300], gap: scale[100] },
    chat: { padding: 0, gap: 0, overflow: 'hidden' },
    evTime: { ...type.Caption, color: C.acc, width: 48, fontVariant: ['tabular-nums'] },
    was: { color: C.muted, textDecorationLine: 'line-through' },
    change: { flexDirection: 'row', gap: scale[300], alignItems: 'flex-start' },
    changeKey: { ...type['M/Regular'], color: C.muted, width: 72 },
    eHead: { flexDirection: 'row', alignItems: 'flex-start', gap: scale[300] },
    eFrom: { ...type['M/Medium'], color: C.text },
    eAddr: { ...type.Caption, color: C.muted },
    eTime: { ...type.Caption, color: C.muted },
    eSubject: { ...type['L/Medium'], color: C.text, marginVertical: scale[200] },
    eDot: { color: C.acc, fontSize: 12 },
    eBodyBox: { maxHeight: 320 },
    eBody: { ...type['M/Regular'], color: C.text },
    eList: { paddingVertical: scale[100], paddingHorizontal: scale[400], gap: 0 },
    eRow: { flexDirection: 'row', alignItems: 'center', gap: scale[300], paddingVertical: scale[200] },
    eRowLine: { borderTopWidth: 1, borderColor: C.line },
    eRowSubject: { ...type['M/Regular'], color: C.muted },
    chatHead: { flexDirection: 'row', alignItems: 'center', gap: scale[200], paddingHorizontal: scale[400], paddingVertical: scale[200], borderBottomWidth: 1, borderColor: C.line },
    chatApp: { ...type['M/Medium'], color: C.text },
    chatAppWa: { color: k.Data.green },
    chatTitle: { ...type['M/Regular'], color: C.muted, flexShrink: 1 },
    bubbles: { maxHeight: 420, backgroundColor: C.bg },
    bubblesIn: { padding: scale[300], gap: scale[200] },
    bubble: { maxWidth: '80%', alignSelf: 'flex-start', backgroundColor: C.raised, borderRadius: radius.lg, borderBottomLeftRadius: radius.xsm, paddingHorizontal: scale[300], paddingVertical: scale[200] },
    bubbleMine: { alignSelf: 'flex-end', backgroundColor: k.Surface.secondary, borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.xsm },
    bMeta: { ...type.Caption, color: C.muted, marginBottom: scale[100] },
    bMetaMine: { color: C.text },
    bText: { ...type['M/Regular'], color: C.text },
    cardTitle: { ...type['M/Medium'], color: C.text },
    big: { ...type.H4, color: k.Text.heading, fontVariant: ['tabular-nums'] },
    confirm: { flexDirection: 'row', gap: scale[200] },
    cYes: { flex: 1, borderRadius: radius.md, paddingVertical: scale[200], paddingHorizontal: scale[300], minHeight: 36, alignItems: 'center', justifyContent: 'center', backgroundColor: k.Surface.action },
    cNo: { flex: 1, borderRadius: radius.md, paddingVertical: scale[200], paddingHorizontal: scale[300], minHeight: 36, alignItems: 'center', justifyContent: 'center', backgroundColor: k.Surface['primary-elevated'] },
    wHead: { flexDirection: 'row', alignItems: 'center', gap: scale[400], paddingBottom: scale[200], borderBottomWidth: 1, borderColor: C.line, marginBottom: scale[100] },
    wPlace: { ...type['L/Medium'], color: C.text },
    wDesc: { ...type['M/Regular'], color: C.muted },
    wNow: { flexDirection: 'row', alignItems: 'center', gap: scale[200] },
    wTemp: { ...type.H4, fontSize: 32, lineHeight: 40, color: k.Text.heading, fontVariant: ['tabular-nums'] },
    wDay: { flexDirection: 'row', alignItems: 'center', gap: scale[200], minHeight: 40 },
    wLabel: { ...type['M/Regular'], color: C.text, flex: 1 },
    wRain: { ...type.Caption, color: k.Data.blue, width: 48, textAlign: 'right', fontVariant: ['tabular-nums'] },
    wMin: { ...type['M/Regular'], color: C.muted, width: 40, textAlign: 'right', fontVariant: ['tabular-nums'] },
    wMax: { ...type['M/Regular'], color: C.text, width: 40, textAlign: 'right', fontVariant: ['tabular-nums'] },
    cHead: { flexDirection: 'row', alignItems: 'center', gap: scale[300], marginBottom: scale[200] },
    avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: k.Surface.secondary, alignItems: 'center', justifyContent: 'center' },
    avatarText: { ...type['M/Medium'], color: C.text },
    cName: { ...type['L/Medium'], color: C.text, flexShrink: 1 },
    cLine: { flexDirection: 'row', alignItems: 'center', gap: scale[200], minHeight: 28 },
    cText: { ...type['M/Regular'], color: C.text, flexShrink: 1 },
    sendCard: { backgroundColor: C.raised, borderColor: C.raised, borderRadius: radius.md, gap: scale[400] },
    sendHead: { flexDirection: 'row', alignItems: 'center', gap: scale[200] },
    sendApp: { ...type.Caption, color: C.text, backgroundColor: k.Surface.secondary, paddingHorizontal: scale[200], paddingVertical: scale[100], borderRadius: radius.sm, overflow: 'hidden' },
    sendTo: { ...type['M/Regular'], color: C.text, flexShrink: 1 },
    map: { width: '100%', aspectRatio: 2, borderRadius: radius.md, marginBottom: scale[200], backgroundColor: C.raised },
    link: { ...type['M/Medium'], color: C.acc, marginTop: scale[100] },
    thumb: { width: 160, height: 160, borderRadius: radius.md },
    thumbSmall: { width: 40, height: 40, borderRadius: radius.sm },
    attached: { flexDirection: 'row', alignItems: 'center', gap: scale[300], paddingLeft: scale[200] },
    photoBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    picture: { width: '100%', aspectRatio: 1, borderRadius: radius.lg, backgroundColor: C.card },
    composer: { paddingHorizontal: scale[400], paddingTop: scale[200], paddingBottom: scale[300], gap: scale[200] },
    bar: { flexDirection: 'row', alignItems: 'center', gap: scale[100], backgroundColor: k.Surface['primary-elevated'], borderColor: C.line, borderWidth: 1, borderRadius: radius.lg, paddingLeft: scale[100], paddingRight: scale[100], minHeight: 52 },
    input: { flex: 1, color: C.text, paddingHorizontal: scale[200], minHeight: 44, ...type['M/Regular'] },
    sendBtn: { width: 40, height: 40, borderRadius: radius.md, backgroundColor: k.Surface.action, alignItems: 'center', justifyContent: 'center' },
    sendBtnOn: { backgroundColor: k.Surface['action-pressed'] },
    mic: { ...btnBase, backgroundColor: k.Surface.action, minHeight: 52 },
    micOn: { backgroundColor: k.Surface.highlighted },
    micOff: { backgroundColor: k.Surface.disabled },
    micText: { ...type.Button, color: C.ink },
    btn: { ...btnBase, backgroundColor: k.Surface.action },
    btnOn: { backgroundColor: k.Surface['action-pressed'] },
    btnText: { ...type.Button, color: C.ink },
    btnGhost: { ...btnBase, backgroundColor: k.Surface['primary-elevated'] },
    btnGhostText: { ...type.Button, color: C.text },
    sheet: { marginTop: 'auto', backgroundColor: C.bg, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: scale[400], paddingTop: scale[200], paddingBottom: scale[800], gap: scale[300], borderColor: C.line, borderWidth: 1 },
    sheetHead: { flexDirection: 'row', alignItems: 'center', marginRight: -scale[200] },
    seg: { flexDirection: 'row', backgroundColor: k.Surface['primary-elevated'], borderRadius: radius.md, padding: scale[100], gap: scale[100] },
    segBtn: { flex: 1, minHeight: 44, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
    segOn: { backgroundColor: C.raised },
    segText: { ...type['M/Medium'], color: C.muted },
    segTextOn: { color: C.text },
    tabs: { flexDirection: 'row', borderBottomWidth: 1, borderColor: C.line },
    tab: { flex: 1, alignItems: 'center', paddingVertical: scale[300], borderBottomWidth: 1, borderColor: 'transparent', marginBottom: -1 },
    tabOn: { borderColor: k.Border['action-strong'] },
    tabText: { ...type['L/Medium'], color: C.muted },
    tabTextOn: { color: C.text },
    holdRow: { flexDirection: 'row', alignItems: 'baseline', gap: scale[200] },
    holdBig: { ...type.H4, fontSize: 32, lineHeight: 40, color: k.Text.heading, fontVariant: ['tabular-nums'] },
    holdUnit: { ...type.H6, color: C.muted },
    btnSmall: { borderRadius: radius.md, paddingHorizontal: scale[300], paddingVertical: scale[200], minHeight: 44, justifyContent: 'center', alignItems: 'center', backgroundColor: k.Surface['primary-elevated'] },
    btnSmallOn: { backgroundColor: k.Surface['primary-pressed'] },
    btnSmallText: { ...type.Button, color: C.text },
    err: { ...type['M/Regular'], color: C.bad },
    off: { opacity: 0.4 },
    formInput: field,
    row: { flexDirection: 'row', alignItems: 'center', gap: scale[300], minHeight: 48, paddingVertical: scale[100] },
    rowTitle: { ...type['L/Regular'], color: C.text, flexShrink: 1 },
    // Settings rows: what it is (left), its state (right, dim), one action.
    state: { ...type['M/Regular'], color: C.muted, flex: 1, textAlign: 'right' },
    stateOn: { color: k.Text.success },
    small: { ...type.Caption, color: C.muted },
    mono: { fontVariant: ['tabular-nums'] }
  })
}
