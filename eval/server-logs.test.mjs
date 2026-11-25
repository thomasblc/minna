// audit.jsonl holds no content by default, and Clear chat empties it.
//   node --test eval/server-logs.test.mjs
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 3193
const BASE = `http://127.0.0.1:${PORT}`
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
let child, out, file, token

before(async () => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-logs-'))
  file = path.join(out, 'audit.jsonl')
  // A file from before the rule: a turn with what was said and replied, a send with its summary.
  fs.writeFileSync(file, [
    { at: '2026-11-20T10:00:00Z', kind: 'turn', said: 'Text Marc I love you', reply: 'Sending it.', tools: ['send_message'], ms: 900 },
    { at: '2026-11-20T10:00:01Z', kind: 'performed', what: 'WhatsApp to Marc: I love you', result: 'Sent to Marc', simulated: false }
  ].map((x) => JSON.stringify(x)).join('\n') + '\n')
  child = spawn(process.execPath, ['server.js'], { cwd: DIR, env: { ...process.env, PORT: String(PORT), JARVIS_OUT: out, JARVIS_NO_WARM: '1', JARVIS_LOG_CONTENT: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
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

const post = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, cookie: `t${PORT}=${token}` }, body: JSON.stringify(body) })
const lines = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const CONTENT = /love|Marc|Sending|photo was added/i

test('an old audit file loses its content at start, keeps the events', () => {
  const l = lines()
  assert.equal(l.length, 2)
  assert.deepEqual(l.map((x) => x.kind), ['turn', 'performed'])
  assert.deepEqual(l[0].tools, ['send_message'])
  assert.equal(l[0].ms, 900)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), CONTENT)
})
test('a new entry goes to disk without its words, the screen still has them', async () => {
  const r = await post('/api/photo', { image: PIXEL })
  assert.equal(r.status, 200)
  const st = await r.json()
  assert.match(st.audit[0].what, /photo was added/)
  await new Promise((res) => setTimeout(res, 200))
  const last = lines().at(-1)
  assert.equal(last.kind, 'photo')
  assert.equal(last.what, undefined)
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), CONTENT)
})
test('Clear chat empties audit.jsonl', async () => {
  assert.equal((await post('/api/forget', {})).status, 200)
  assert.equal(fs.readFileSync(file, 'utf8'), '')
})
