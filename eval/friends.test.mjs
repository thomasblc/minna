// Friends' Jarvis pairing (core/friends.mjs) with a stand-in swarm: invites, proofs, the firewall.
//   node --test eval/friends.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createFriends, whenToken } from '../core/friends.mjs'

class FakeSwarm extends EventEmitter {
  constructor (opts) { super(); this.firewall = opts.firewall; this.joined = [] }
  join (topic) { this.joined.push(Buffer.from(topic).toString('hex')) }
  async flush () {}
  destroy () {}
}
const hcrypto = { keyPair: () => ({ publicKey: crypto.randomBytes(32), secretKey: crypto.randomBytes(64) }) }
function jarvis (name, friends = []) {
  const files = { friends }
  let swarm
  class S extends FakeSwarm { constructor (o) { super(o); swarm = this } }
  const f = createFriends({ name, store: { read: (n) => files[n] ?? null, write: (n, v) => { files[n] = v } }, deps: { crypto, Hyperswarm: S, hcrypto } })
  return { f, swarm: () => swarm, files }
}
// A connection from `pk` that says `msg`, through the stand-in swarm.
function connect (swarm, pkHex, msg) {
  const conn = new EventEmitter(); conn.remotePublicKey = Buffer.from(pkHex, 'hex'); conn.write = () => {}
  swarm.emit('connection', conn, {})
  conn.emit('data', Buffer.from(JSON.stringify(msg) + '\n'))
}
const proof = (s, pk) => crypto.createHmac('sha256', Buffer.from(s, 'hex')).update(pk).digest('hex')
const secretOf = (code) => JSON.parse(Buffer.from(code.slice('jarvis1:'.length), 'base64url').toString()).s

test('a stranger is refused unless an invite is open, and the invite closes once used', async () => {
  const a = jarvis('A')
  const b = hcrypto.keyPair(); const bpk = b.publicKey.toString('hex')
  assert.equal(a.swarm().firewall(b.publicKey), true) // refused
  const code = await a.f.invite('Bob')
  assert.equal(a.swarm().firewall(b.publicKey), false) // the newcomer may prove the invite
  connect(a.swarm(), bpk, { type: 'hello', name: 'B', publicKey: bpk, proofs: [proof(secretOf(code), bpk)] })
  assert.deepEqual(a.f.list().map((x) => x.name), ['Bob'])
  const c = hcrypto.keyPair()
  assert.equal(a.swarm().firewall(c.publicKey), true) // invite used: strangers refused again
})
test('a friend already known who pairs again closes the invite and adds the topic, keeping the old one', async () => {
  const b = hcrypto.keyPair(); const bpk = b.publicKey.toString('hex')
  const a = jarvis('A', [{ name: 'Bob', publicKey: bpk, topic: 'aa' }])
  const code = await a.f.invite('Bob')
  connect(a.swarm(), bpk, { type: 'hello', name: 'B', publicKey: bpk, proofs: [proof(secretOf(code), bpk)] })
  assert.equal(a.f.list().length, 1)
  assert.equal(a.files.friends[0].topic, 'aa')
  assert.equal(a.files.friends[0].topics.length, 2)
  const c = hcrypto.keyPair()
  assert.equal(a.swarm().firewall(c.publicKey), true) // the invite is closed: no stranger gets in
})
test('a code naming a friend already known changes nothing saved (a crafted code cannot cut the friendship)', async () => {
  const a = jarvis('A')
  const code = await a.f.invite('Bob')
  const b = jarvis('B', [{ name: 'A', publicKey: a.f.publicKey, topic: 'aa' }])
  await b.f.accept(code)
  assert.equal(b.f.list().length, 1)
  assert.deepEqual(b.files.friends, [{ name: 'A', publicKey: a.f.publicKey, topic: 'aa' }])
})
test('a friend who disconnects is no longer online', async () => {
  const b = hcrypto.keyPair(); const bpk = b.publicKey.toString('hex')
  const a = jarvis('A', [{ name: 'Bob', publicKey: bpk, topic: 'aa' }])
  const conn = new EventEmitter(); conn.remotePublicKey = b.publicKey; conn.write = () => {}
  a.swarm().emit('connection', conn, {})
  conn.emit('data', Buffer.from(JSON.stringify({ type: 'hello', name: 'B', publicKey: bpk, proofs: [] }) + '\n'))
  assert.equal(a.f.list()[0].online, true)
  conn.emit('close')
  assert.equal(a.f.list()[0].online, false)
})
test('"when" keeps a time and drops a code', () => {
  assert.equal(whenToken('tomorrow at 3 pm'), 'tomorrow at 3 pm')
  assert.equal(whenToken('the code is 482913'), 'soon')
})

test('the inviter lost its list but kept its key: both sides end on a shared topic', async () => {
  // B knows A (old topic aa). A, with an empty list, invites B; B accepts; A's hello proves the secret.
  const a = jarvis('A')
  const code = await a.f.invite('Bob')
  const b = jarvis('B', [{ name: 'A', publicKey: a.f.publicKey, topic: 'aa' }])
  await b.f.accept(code)
  const s = secretOf(code)
  const t = crypto.createHash('sha256').update(`jarvis-friends:${s}`).digest('hex')
  connect(b.swarm(), a.f.publicKey, { type: 'hello', name: 'A', publicKey: a.f.publicKey, proofs: [], iproofs: [proof(s, a.f.publicKey)] })
  assert.deepEqual(b.files.friends[0].topics, ['aa', t])
  // A crafted code naming A with someone else's secret: A cannot prove it, nothing is kept.
  const c = jarvis('C', [{ name: 'A', publicKey: a.f.publicKey, topic: 'aa' }])
  const fake = `jarvis1:${Buffer.from(JSON.stringify({ s: crypto.randomBytes(32).toString('hex'), k: a.f.publicKey, n: 'A' })).toString('base64url')}`
  await c.f.accept(fake)
  connect(c.swarm(), a.f.publicKey, { type: 'hello', name: 'A', publicKey: a.f.publicKey, proofs: [], iproofs: [proof(s, a.f.publicKey)] })
  assert.deepEqual(c.files.friends, [{ name: 'A', publicKey: a.f.publicKey, topic: 'aa' }])
})

test('the accepting side connected before it accepted: its proof still reaches the inviter', async () => {
  // A (inviter) and B know each other. B's connection to A opened before B accepted A's new invite,
  // so B's opening hello had no proof. When A's hello arrives, B answers once with the proof.
  const a = jarvis('A')
  const b = jarvis('B', [{ name: 'A', publicKey: a.f.publicKey, topic: 'aa' }])
  const sent = []
  const conn = new EventEmitter(); conn.remotePublicKey = Buffer.from(a.f.publicKey, 'hex'); conn.write = (x) => sent.push(JSON.parse(String(x)))
  b.swarm().emit('connection', conn, {})
  assert.deepEqual(sent[0].proofs, []) // opening hello, before the accept
  const code = await a.f.invite('Bob')
  await b.f.accept(code)
  conn.emit('data', Buffer.from(JSON.stringify({ type: 'hello', name: 'A', publicKey: a.f.publicKey, proofs: [], iproofs: [] }) + '\n'))
  const reply = sent.find((m) => m.type === 'hello' && m.reply)
  assert.ok(reply && reply.proofs.includes(proof(secretOf(code), b.f.publicKey)))
  // A reply is not answered again (no ping-pong).
  const n = sent.length
  conn.emit('data', Buffer.from(JSON.stringify({ type: 'hello', reply: true, name: 'A', publicKey: a.f.publicKey, proofs: [] }) + '\n'))
  assert.equal(sent.length, n)
})
