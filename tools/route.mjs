// Travel time and position on the Mac, through native/route.swift (Apple Maps and Location
// Services, no key). Built on first use into bin/ (ignored by git). Location permission is asked
// for Jarvis, the app that starts the helper.
import { execFile, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'native', 'route.swift')
// Embedded in the binary: Location Services only answers a tool that says why it wants the position.
const PLIST = path.join(ROOT, 'native', 'route-Info.plist')
// A tiny invisible app, not a bare executable: macOS only shows its location prompt to an app.
const APP = path.join(ROOT, 'bin', 'Jarvis Location.app')
const BIN = path.join(APP, 'Contents', 'MacOS', 'route')

function helper () {
  const newest = Math.max(fs.statSync(SRC).mtimeMs, fs.statSync(PLIST).mtimeMs)
  const stale = !fs.existsSync(BIN) || fs.statSync(BIN).mtimeMs < newest
  if (stale) {
    fs.mkdirSync(path.dirname(BIN), { recursive: true })
    execFileSync('swiftc', ['-O', '-o', BIN, SRC, '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', PLIST], { stdio: 'ignore', timeout: 180_000 })
    fs.copyFileSync(PLIST, path.join(APP, 'Contents', 'Info.plist'))
    execFileSync('codesign', ['--force', '--sign', '-', APP], { stdio: 'ignore' })
  }
  return BIN
}

function run (args, timeout = 20_000) {
  return new Promise((resolve) => {
    let bin
    try { bin = helper() } catch (e) { return resolve({ error: `route helper not built: ${e.message}` }) }
    execFile(bin, args, { timeout }, (e, out) => {
      try { resolve(JSON.parse(String(out).trim().split('\n').pop())) } catch { resolve({ error: e ? e.message : 'no answer' }) }
    })
  })
}

/**
 * `eta`: { seconds, meters, via, to, fromLat, fromLon, toLat, toLon } or { error }.
 * `map`: the PNG path of the route on an Apple Maps image when `snapshot` is given, else null.
 * The time comes first (it is what gets said); the picture follows a moment later.
 */
export function route ({ to, mode = 'driving', from = null, fromAddress = null, snapshot = null }) {
  const args = ['--to', to, '--mode', mode]
  if (from) args.push('--from', `${from.lat},${from.lon}`)
  if (fromAddress) args.push('--from-address', fromAddress)
  if (snapshot) args.push('--snapshot', snapshot)
  let bin
  try { bin = helper() } catch (e) { return { eta: Promise.resolve({ error: `route helper not built: ${e.message}` }), map: Promise.resolve(null) } }
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] })
  const kill = setTimeout(() => child.kill(), 25_000)
  const lines = []; const waiters = []; let buf = ''
  const take = (i) => new Promise((resolve) => { if (lines[i] !== undefined) resolve(lines[i]); else waiters.push([i, resolve]) })
  const push = (v) => { lines.push(v); for (const w of waiters.filter(([i]) => i === lines.length - 1)) w[1](v) }
  child.stdout.on('data', (d) => {
    buf += d
    let k
    while ((k = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, k); buf = buf.slice(k + 1); try { push(JSON.parse(l)) } catch {} }
  })
  child.on('close', () => { clearTimeout(kill); push({ error: 'no answer' }); push({ error: 'no answer' }) })
  const eta = take(0)
  const map = eta.then((e) => (e.error || !snapshot ? null : take(1).then((m) => m.map || null)))
  return { eta, map }
}

/** { servicesOn, status } for the app that starts the helper; never shows a prompt. */
export const locationStatus = () => run(['--status'], 8_000)

/** { lat, lon, accuracy } from Location Services, or { error }. */
export const here = () => run(['--here'], 75_000)

/** "18 minutes", "1 hour 5 minutes", "7.4 km". */
export function duration (s) {
  const m = Math.max(1, Math.round(s / 60))
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`
  const h = Math.floor(m / 60); const r = m % 60
  return `${h} hour${h === 1 ? '' : 's'}${r ? ` ${r} minute${r === 1 ? '' : 's'}` : ''}`
}
export const distance = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`)
