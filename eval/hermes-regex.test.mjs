// Patterns the phone's JS engine (Hermes) can compile: no named group used twice in one pattern.
// Node accepts duplicates in separate alternatives, Hermes does not: the app then crashes at launch
// (seen 2026-11-26 with core/intent.mjs). Every RegExp the shared code builds goes through this check.
//   node --test eval/hermes-regex.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../core')
// core/ and its sub-folders (core/mail).
const FILES = fs.readdirSync(CORE, { recursive: true }).map(String).filter((f) => f.endsWith('.mjs'))
const dupes = (src) => { const n = [...String(src).matchAll(/\(\?<([A-Za-z_$][\w$]*)>/g)].map((m) => m[1]); return n.filter((x, i) => n.indexOf(x) !== i) }

test('no RegExp built by core/ uses a group name twice', async () => {
  const bad = []
  const Real = globalThis.RegExp
  globalThis.RegExp = new Proxy(Real, { construct (T, args) { const d = dupes(args[0]?.source ?? args[0]); if (d.length) bad.push(`${d.join(',')}: ${String(args[0]).slice(0, 80)}`); return new T(...args) }, apply (T, self, args) { return T(...args) } })
  try {
    for (const f of FILES) await import(`${path.join(CORE, f)}?hermes`)
  } finally { globalThis.RegExp = Real }
  assert.deepEqual(bad, [])
})
test('no regex literal in core/ uses a group name twice', () => {
  const bad = []
  for (const f of FILES) {
    for (const line of fs.readFileSync(path.join(CORE, f), 'utf8').split('\n')) for (const m of line.matchAll(/\/\^?\(?.*?\/[gimsuy]*(?=[\s,;).]|$)/g)) if (dupes(m[0]).length) bad.push(`${f}: ${m[0].slice(0, 80)}`)
  }
  assert.deepEqual(bad, [])
})
