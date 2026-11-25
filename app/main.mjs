// Jarvis.app: the Electron shell around the Jarvis server. The server runs inside this process, so
// macOS attributes Full Disk Access, the microphone, Screen Recording and Automation to Jarvis.app
// itself instead of to Terminal. Patterns taken from QVAC Dictate and the Electron hang traps note:
// - one instance only (two would fight over the same QVAC worker and hang);
// - the microphone is asked through macOS first, with the reason in Info.plist;
// - only our own page may use the microphone and the location; every other permission is refused;
// - links leave the app, nothing navigates the window away;
// - quitting unloads the models before exiting.
import { app, BrowserWindow, safeStorage, session, shell, systemPreferences } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// In the built app the source folder is baked in at build time (the app runs the repo in place).
const JARVIS_DIR = process.env.JARVIS_DIR || globalThis.JARVIS_DIR_BAKED || path.resolve(HERE, '..')
const ORIGIN = `http://127.0.0.1:${process.env.PORT || 3112}`

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0) }

// Launched from Finder there is no terminal: everything the server prints goes to a log file.
const LOG_DIR = path.join(os.homedir(), 'Library', 'Logs', 'Jarvis')
fs.mkdirSync(LOG_DIR, { recursive: true })
const logFile = fs.createWriteStream(path.join(LOG_DIR, 'jarvis.log'), { flags: 'a' })
for (const level of ['log', 'info', 'warn', 'error']) {
  const orig = console[level].bind(console)
  console[level] = (...a) => { logFile.write(`${new Date().toISOString()} ${level} ${util.format(...a)}\n`); orig(...a) }
}
process.on('uncaughtException', (e) => console.error('uncaught', e))
process.on('unhandledRejection', (e) => console.error('unhandled', e))
app.setName('Jarvis')
globalThis.__jarvisApp = {
  relaunch: () => { app.relaunch(); app.exit(0) },
  // Accessibility lets Jarvis press keys in other apps (Send in WhatsApp). `ask` shows macOS's prompt.
  canControlApps: (ask = false) => process.platform === 'darwin' && systemPreferences.isTrustedAccessibilityClient(!!ask),
  // Secrets (the email app password) are encrypted with a key kept in the macOS Keychain.
  encrypt: (text) => safeStorage.encryptString(String(text)).toString('base64'),
  decrypt: (b64) => safeStorage.decryptString(Buffer.from(String(b64), 'base64')),
  // Clear chat empties the log file too (the stream appends, so it carries on from the start).
  clearLog: () => { try { fs.truncateSync(path.join(LOG_DIR, 'jarvis.log'), 0) } catch {} }
}

// Our page only: the exact origin, not a prefix (http://127.0.0.1:31120 or 127.0.0.1:3112@host would pass one).
const fromUs = (u) => { try { return new URL(u).origin === ORIGIN } catch { return false } }
let win = null
let quitting = false
let server = null

function createWindow (url) {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 420, minHeight: 560,
    title: 'Jarvis', backgroundColor: '#161718', show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url: u }) => { if (u.startsWith('https://')) shell.openExternal(u); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, u) => { if (!fromUs(u)) e.preventDefault() })
  win.on('closed', () => { win = null })
  // The URL carries the launch token: a failed load must not print it into jarvis.log.
  win.loadURL(url).catch(() => console.error('window load failed'))
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })

app.whenReady().then(async () => {
  const allowed = new Set(['media', 'geolocation'])
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => callback(allowed.has(permission) && fromUs(details.requestingUrl)))
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && fromUs(origin))
  process.chdir(JARVIS_DIR)
  server = await import(pathToFileURL(path.join(JARVIS_DIR, 'server.js')).href)
  createWindow(await server.ready)
  // Asked once the window is up, never blocking the start: the dialog waits for a person.
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
    systemPreferences.askForMediaAccess('microphone').catch(() => false)
  }
})

app.on('activate', () => { if (!win && server) server.ready.then(createWindow) })
app.on('window-all-closed', () => app.quit())
app.on('before-quit', (e) => {
  if (quitting || !server) return
  e.preventDefault()
  quitting = true
  server.shutdown().finally(() => app.exit(0))
})
