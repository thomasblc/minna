// Every tool declares its effect; a missing one, or an unknown tool, counts as write (confirmation).
//   node --test eval/tool-effects.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOOLS, effectOf, tierOf } from '../core/tools.mjs'

// The tools that change something outside Jarvis. A new one goes here on purpose, with its review.
const WRITES = ['send_message', 'send_email', 'create_event', 'change_event', 'send_crypto', 'save_contact']

test('every tool has an effect, read or write', () => {
  const missing = Object.entries(TOOLS).filter(([, t]) => !['read', 'write'].includes(t.effect)).map(([n]) => n)
  assert.deepEqual(missing, [], `tools without an effect: ${missing.join(', ')}`)
  console.log(Object.keys(TOOLS).map((n) => `${n}: ${TOOLS[n].effect}`).join('\n'))
})
test('the write tools are exactly the ones that send, pay, save or change', () => {
  assert.deepEqual(Object.keys(TOOLS).filter((n) => TOOLS[n].effect === 'write').sort(), [...WRITES].sort())
})
test('write tools wait for a yes', () => {
  for (const n of WRITES) assert.equal(tierOf(n), 'act', n)
})
test('fail closed: an unknown tool or a tool without an effect is a write', () => {
  assert.equal(effectOf('delete_everything'), 'write')
  assert.equal(tierOf('delete_everything'), 'act')
  assert.equal(effectOf('constructor'), 'write') // not fooled by Object.prototype
  assert.equal(effectOf('__proto__'), 'write')
  TOOLS.__test_no_effect = { def: {} }
  try { assert.equal(effectOf('__test_no_effect'), 'write') } finally { delete TOOLS.__test_no_effect }
})
test('every tool definition carries its own name', () => {
  for (const [n, t] of Object.entries(TOOLS)) assert.equal(t.def?.name, n)
})
