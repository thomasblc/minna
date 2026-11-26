// Pairs two Jarvis running on this Mac (or the LAN), the way two people would with an invite code:
// A makes the code, B accepts it, then both wait until they see each other online.
//   node scripts/pair-local.mjs '<url A>' '<url B>'
// Each URL is the "open http://127.0.0.1:PORT/?t=..." line its server printed: the API needs that
// launch's token (as the window's cookie) and an Origin header.
const [A, B] = process.argv.slice(2).map((u) => {
  const url = new URL(u); const t = url.searchParams.get('t')
  if (!t) { console.error('Pass the two "open http://...?t=..." URLs the servers printed.'); process.exit(2) }
  return { base: url.origin, headers: { cookie: `t${url.port}=${t}`, origin: url.origin } }
})
if (!A || !B) { console.error('Pass the two "open http://...?t=..." URLs the servers printed.'); process.exit(2) }
const post = async (s, p, body = {}) => (await fetch(s.base + p, { method: 'POST', headers: { ...s.headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
const state = async (s) => (await fetch(`${s.base}/api/state`, { headers: s.headers })).json()

const { code } = await post(A, '/api/friends/invite')
console.log(`invite from ${(await state(A)).me}: ${code.slice(0, 24)}...`)
const r = await post(B, '/api/friends/accept', { code })
console.log(`${(await state(B)).me} accepted, now friends with ${r.friend}`)
const t0 = Date.now()
for (;;) {
  const [a, b] = await Promise.all([state(A), state(B)])
  const ok = a.friends.some((f) => f.online) && b.friends.some((f) => f.online)
  if (ok) { console.log(`connected peer to peer in ${((Date.now() - t0) / 1000).toFixed(1)} s:`, a.friends, b.friends); break }
  if (Date.now() - t0 > 60000) { console.log('not connected after 60 s', a.friends, b.friends); process.exit(1) }
  await new Promise((r) => setTimeout(r, 1000))
}
process.exit(0)
