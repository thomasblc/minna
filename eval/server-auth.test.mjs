// The local server's door: a per-launch token (cookie) and an Origin on every POST.
//   node --test eval/server-auth.test.mjs
// Starts server.js headless on a spare port with an empty data folder and no model loading.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 3191
const BASE = `http://127.0.0.1:${PORT}`
let child, out, token

before(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-auth-'))
  child = spawn(process.execPath, ['server.js'], { cwd: DIR, env: { ...process.env, PORT: String(PORT), JARVIS_OUT: out, JARVIS_NO_WARM: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
  token = await new Promise((resolve, reject) => {
    let buf = ''
    const t = setTimeout(() => reject(new Error(`server did not start: ${buf}`)), 60000)
    child.stdout.on('data', (d) => { buf += d; const m = /open http:\/\/127\.0\.0\.1:\d+\/\?t=([\w-]+)/.exec(buf); if (m) { clearTimeout(t); resolve(m[1]) } })
    child.on('exit', (c) => { clearTimeout(t); reject(new Error(`server exited ${c}: ${buf}`)) })
  })
})
after(async () => {
  child?.kill('SIGTERM')
  await new Promise((r) => { child.once('exit', r); setTimeout(r, 5000) })
})

const cookie = () => `t${PORT}=${token}`
const post = (headers, p = '/api/stop') => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' })

test('a POST without the token is refused', async () => {
  assert.equal((await post({ origin: BASE })).status, 403)
  assert.equal((await post({ origin: BASE, cookie: `t${PORT}=wrong` })).status, 403)
})
test('a POST without Origin is refused, even with the token', async () => {
  assert.equal((await post({ cookie: cookie() })).status, 403)
})
test('a POST from another origin is refused', async () => {
  assert.equal((await post({ cookie: cookie(), origin: 'http://evil.example' })).status, 403)
})
test('a POST with the token and our Origin goes through', async () => {
  assert.equal((await post({ cookie: cookie(), origin: BASE })).status, 200)
})
test('the API and maps need the token for reading too', async () => {
  assert.equal((await fetch(`${BASE}/api/state`)).status, 403)
  assert.equal((await fetch(`${BASE}/maps/route-1.png`)).status, 403)
  assert.equal((await fetch(`${BASE}/api/state`, { headers: { cookie: cookie() } })).status, 200)
})
test('the token URL sets the cookie; a wrong token does not', async () => {
  assert.equal((await fetch(`${BASE}/?t=nope`, { redirect: 'manual' })).status, 403)
  const r = await fetch(`${BASE}/?t=${token}`, { redirect: 'manual' })
  assert.equal(r.status, 303)
  assert.match(r.headers.get('set-cookie'), new RegExp(`^t${PORT}=${token}; Path=/; HttpOnly; SameSite=Strict`))
})
test('a token with non-ASCII characters is refused, and the server stays up', async () => {
  const odd = encodeURIComponent('é'.repeat(token.length))
  assert.equal((await fetch(`${BASE}/?t=${odd}`, { redirect: 'manual' })).status, 403)
  assert.equal((await fetch(`${BASE}/api/state`, { headers: { cookie: `t${PORT}=${'é'.repeat(token.length)}` } }).catch(() => ({ status: 'error' }))).status, 403)
  assert.equal((await fetch(`${BASE}/api/state`, { headers: { cookie: cookie() } })).status, 200)
})
test('the page itself loads without the token', async () => {
  assert.equal((await fetch(`${BASE}/`)).status, 200)
})
test('other methods need the token', async () => {
  assert.equal((await fetch(`${BASE}/api/state`, { method: 'PUT', headers: { origin: BASE } })).status, 403)
})
