// A yes confirms exactly what the card showed (core/seal.mjs, used by mobile/src/App.js confirm).
//   node --test eval/seal.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seal, sameAsShown, canonical } from '../core/seal.mjs'

const card = () => ({ tool: 'send_crypto', app: 'wallet', to: '0x1111111111111111111111111111111111111111', units: '5000000', amount: '5', fee: '0.02 USD₮', summary: 'Send 5 test USD₮?' })

test('the action shown is accepted once sealed', () => {
  const shown = new Map(); const s = seal(card()); shown.set(s.action.sealId, s.text)
  assert.equal(sameAsShown(s.action, shown), true)
})
test('the sealed action cannot be changed', () => {
  const s = seal(card())
  assert.throws(() => { 'use strict'; s.action.to = '0x2222222222222222222222222222222222222222' })
  assert.equal(s.action.to, '0x1111111111111111111111111111111111111111')
})
test('a copy with one field changed, or never shown, is refused', () => {
  const shown = new Map(); const s = seal(card()); shown.set(s.action.sealId, s.text)
  for (const [k, v] of [['to', '0x2222222222222222222222222222222222222222'], ['units', '50000000'], ['amount', '50'], ['summary', 'x']]) {
    assert.equal(sameAsShown({ ...s.action, [k]: v }, shown), false, k)
  }
  assert.equal(sameAsShown({ ...s.action, extra: 1 }, shown), false)
  assert.equal(sameAsShown(seal(card()).action, shown), false) // same content, another card: not shown
  assert.equal(sameAsShown(card(), shown), false) // not sealed
  assert.equal(sameAsShown(null, shown), false)
})
test('the text does not depend on key order, and keeps nested fields', () => {
  assert.equal(canonical({ b: 1, a: { d: [1, 2], c: 'x' } }), canonical({ a: { c: 'x', d: [1, 2] }, b: 1 }))
  assert.notEqual(canonical({ a: { d: [1, 2] } }), canonical({ a: { d: [2, 1] } }))
  assert.equal(canonical({ n: 10n }), '{"n":"10n"}')
})
