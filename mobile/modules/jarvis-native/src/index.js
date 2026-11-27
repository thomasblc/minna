import { requireNativeModule } from 'expo-modules-core'
const Native = requireNativeModule('JarvisNative')

// { footprintMB, availableMB, totalMB }: what iOS counts against the app, and what it still allows.
export const memory = () => Native.memory()
export const launchArgs = () => Native.launchArgs()
export const log = (line) => Native.log(String(line))
export const clearLog = () => { try { Native.clearLog?.() } catch {} }
// Hex SHA-256 of a file, or null. No native function (an older iOS build): null, so the check fails closed.
export const fileSha256 = (p) => (Native.fileSha256 ? Native.fileSha256(p) : Promise.resolve(null))

// Persisted JSON values (UserDefaults).
export function getState (key, fallback = null) {
  try { const v = Native.getState(key); return v == null ? fallback : JSON.parse(v) } catch { return fallback }
}
export const setState = (key, value) => Native.setState(key, value == null ? null : JSON.stringify(value))

// Apple Maps route: { name, address, city, lat, lon, from, minutes, km, map? } or { error }.
// from: a place name or null (= where the phone is); here: the phone's { lat, lon } when known.
export const route = (to, mode = 'driving', from = null, mapPath = null, here = null) =>
  Native.route(to, mode, from || null, here?.lat ?? null, here?.lon ?? null, mapPath)

// SDXS on the Neural Engine. imageLoad resolves null on success, else an error message.
export const imageLoad = (gguf, unet, decoder) => Native.imageLoad(gguf, unet, decoder)
export const imageUnload = () => Native.imageUnload()
export const imageGenerate = (prompt, seed, outPath) => Native.imageGenerate(prompt, seed, outPath)

// Android only: the SMS the phone sends itself after the user's yes ("sent" or "error ..."), and
// the latest SMS, newest first: [{ address, text, at, read, outgoing }].
export const sendSms = (phone, text) => Native.sendSms(String(phone), String(text))
export const readSms = (limit = 30, unreadOnly = false) => Native.readSms(limit, !!unreadOnly)

// Android assistant launch (long press on power): takeAssist() is true once for the launch that
// opened Jarvis; onAssist(fn) fires when Jarvis was already open. iOS: never.
export const takeAssist = () => { try { return !!Native.takeAssist?.() } catch { return false } }
export const onAssist = (fn) => { try { return Native.addListener('onAssist', fn) } catch { return { remove () {} } } }

// Android: status bar and navigation bar heights in dp ({ top, bottom }); iOS: zeros (SafeAreaView).
export const insets = () => { try { return Native.insets?.() || { top: 0, bottom: 0 } } catch { return { top: 0, bottom: 0 } } }

// Android: messages of other apps (WhatsApp, Telegram, Signal...) kept from their notifications.
export const notificationAccess = () => { try { return !!Native.notificationAccess?.() } catch { return false } }
export const openNotificationAccess = () => Native.openNotificationAccess?.()
export const readNotifications = (limit = 100) => Native.readNotifications?.(limit) ?? Promise.resolve([])
// Android: WhatsApp sent without touching it ("sent"), or opened with the text ("opened") when the
// Jarvis switch in Accessibility is off.
export const senderReady = () => { try { return !!Native.senderReady?.() } catch { return false } }
export const openSenderSettings = () => Native.openSenderSettings?.()
export const sendWhatsApp = (phone, text) => Native.sendWhatsApp(String(phone), String(text))

// Android: { maker, model } of the chip (Qualcomm = Adreno GPU). iOS: null.
export const soc = () => { try { return Native.soc?.() || null } catch { return null } }

// Android: the app folder adb can write to (/sdcard/Android/data/<id>/files), for test pictures.
export const externalDir = () => { try { return Native.externalDir?.() || null } catch { return null } }
// Android: the screen the user was on when they called the assistant (null if none, or old), and forget it.
export const screenshot = () => { try { return Native.screenshot?.() || null } catch { return null } }
export const dropScreenshot = () => { try { Native.dropScreenshot?.() } catch {} }
// Android 11+: why the previous run ended ({ reason, importance, crash }), or null.
export const lastExit = () => { try { return Native.lastExit?.() || null } catch { return null } }
// Android: calendar and contacts stores (modules/jarvis-native/android/.../JarvisPim.kt). Each
// returns null (or throws) where the platform has no adapter yet.
const pim = (name) => (...a) => (Native[name] ? Native[name](...a) : Promise.reject(new Error('Not available on this phone yet.')))
export const calendars = pim('calendars')
export const testCalendar = pim('testCalendar')
export const calEvents = pim('calEvents')
export const calEvent = pim('calEvent')
export const calCreate = pim('calCreate')
export const calUpdate = pim('calUpdate')
export const calCancel = pim('calCancel')
export const contactRead = pim('contactRead')
export const contactSave = pim('contactSave')
export const contactDelete = pim('contactDelete')
// iOS: calendar access, "granted" | "denied" | "ask" (ask = true shows iOS's prompt). Android: PermissionsAndroid.
export const calAccess = pim('calAccess')

// The wallet vault (Android: Keystore + fingerprint, face or screen lock; iOS: Keychain + Face ID,
// Touch ID or passcode): the wallet's recovery phrase opens only with the user, once per use.
// vaultStatus() -> { exists, auth: 'ok' | reason };
// vaultStore/vaultOpen resolve { ok } / { secret } or { error } ('cancelled' when the user said no).
// Never log what vaultOpen returns.
export const vaultStatus = () => { try { return Native.vaultStatus?.() || { exists: false, auth: 'This phone has no wallet vault.' } } catch { return { exists: false, auth: 'This phone has no wallet vault.' } } }
export const vaultStore = (secret, title, subtitle = '') => Native.vaultStore ? Native.vaultStore(String(secret), String(title), String(subtitle)) : Promise.resolve({ error: 'This phone has no wallet vault.' })
export const vaultOpen = (title, subtitle = '') => Native.vaultOpen ? Native.vaultOpen(String(title), String(subtitle)) : Promise.resolve({ error: 'This phone has no wallet vault.' })
export const vaultDrop = () => { try { return !!Native.vaultDrop?.() } catch { return false } }
// The recovery phrase on screen. Android: no screenshot or recording while on. iOS: hidden from the
// app switcher and from a recording (iOS cannot block a screenshot).
export const secureScreen = (on) => { try { return !!Native.secureScreen?.(!!on) } catch { return false } }
// The P2P identity kept encrypted by the platform (Android Keystore, iOS Keychain).
// Load: the JSON text, null when none was ever kept, rejects when one is kept but cannot be read.
// Save: null when saved, else the reason; one already kept is replaced only with replace: true.
// Without the native side: undefined / 'not available', and the identity stays in the p2p folder.
export const p2pIdentityLoad = () => (Native.p2pIdentityLoad ? Native.p2pIdentityLoad() : Promise.resolve(undefined))
export const p2pIdentitySave = (json, { replace = false } = {}) => (Native.p2pIdentitySave ? Native.p2pIdentitySave(json, !!replace) : Promise.resolve('not available'))
// Tests only (Android): a file adb can read in the external files folder; false where unavailable.
export const writeTestFile = (name, text) => { try { return !!Native.writeTestFile?.(name, text) } catch { return false } }
export const deleteTestFile = (name) => { try { return !!Native.deleteTestFile?.(name) } catch { return false } }
