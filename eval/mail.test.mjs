// The mail client against a stand-in IMAP server on localhost (plain TCP in place of TLS):
// one connection reused across reads, the Sent name listed once, a dead connection replaced,
// and the light FETCH (headers + the start of the text) read back into the same email.
//   node --test eval/mail.test.mjs
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { useSockets } from '../core/mail/sockets.mjs'
import { createMailAccount } from '../core/mail/account.mjs'
import { closeAll, openCount } from '../core/mail/session.mjs'

useSockets({ tls: { connect: (o, cb) => net.connect(o.port, o.host, cb) }, net })

const msg = (from, to, subject, body) => Buffer.from([
  `From: ${from}`, `To: ${to}`, `Subject: ${subject}`, 'Date: Thu, 26 Nov 2026 16:05:00 +0100', 'MIME-Version: 1.0',
  'Received: from a very long relay header that the light fetch never asks for', 'DKIM-Signature: v=1; a=rsa-sha256; b=' + 'x'.repeat(3000),
  'Content-Type: text/plain; charset=utf-8', '', body
].join('\r\n'))
const BOXES = {
  INBOX: [msg('Paul <paul@example.com>', 'me@example.com', 'Invoice 123', 'Here is the invoice.'), msg('Alex <alex@example.com>', 'me@example.com', 'Lunch Friday?', `Are you free? ${'more text '.repeat(10000)}`)],
  '[Gmail]/Sent Mail': [msg('Me <me@example.com>', 'Alex <alex@example.com>', 'Invitation: Meet Alex', 'See you then.')]
}

function server () {
  const stats = { connections: 0, list: 0, fetchBytes: 0, logins: 0 }
  const socks = new Set()
  const srv = net.createServer((s) => {
    stats.connections++; socks.add(s); s.on('close', () => socks.delete(s))
    let box = null; let buf = ''
    s.write('* OK [CAPABILITY IMAP4rev1] ready\r\n')
    s.on('data', (d) => {
      buf += d.toString('latin1')
      let i
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2)
        const [tag, ...rest] = line.split(' '); const cmd = rest.join(' ')
        const ok = (t = 'done') => s.write(`${tag} OK ${t}\r\n`)
        if (/^LOGIN/i.test(cmd)) { stats.logins++; ok() } else if (/^CAPABILITY/i.test(cmd)) { s.write('* CAPABILITY IMAP4rev1\r\n'); ok() } else if (/^LIST/i.test(cmd)) {
          stats.list++; s.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n* LIST (\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"\r\n'); ok()
        } else if (/^EXAMINE "(.+)"$/i.test(cmd)) { box = /^EXAMINE "(.+)"$/i.exec(cmd)[1]; if (!BOXES[box]) { s.write(`${tag} NO no such box\r\n`); continue } s.write(`* ${BOXES[box].length} EXISTS\r\n`); ok() } else if (/^FETCH (\d+):(\d+) \(UID\)/i.test(cmd)) {
          const [, lo, hi] = /^FETCH (\d+):(\d+)/i.exec(cmd); for (let n = +lo; n <= +hi; n++) s.write(`* ${n} FETCH (UID ${n})\r\n`); ok()
        } else if (/^UID SEARCH/i.test(cmd)) { s.write(`* SEARCH ${BOXES[box].map((_, n) => n + 1).join(' ')}\r\n`); ok() } else if (/^UID FETCH/i.test(cmd)) {
          const uids = /^UID FETCH ([\d,]+)/i.exec(cmd)[1].split(',').map(Number)
          const textLen = Number(/BODY\.PEEK\[TEXT\]<0\.(\d+)>/i.exec(cmd)?.[1] || 0)
          for (const u of uids) {
            const raw = BOXES[box][u - 1]; const cut = raw.indexOf('\r\n\r\n') + 4
            const head = Buffer.from(raw.subarray(0, cut).toString('latin1').split('\r\n').filter((l) => !/^(Received|DKIM)/.test(l)).join('\r\n'))
            const text = raw.subarray(cut, cut + textLen)
            stats.fetchBytes += head.length + text.length
            s.write(`* ${u} FETCH (UID ${u} FLAGS (\\Seen) INTERNALDATE "26-Nov-2026 16:05:00 +0100" BODY[HEADER.FIELDS (FROM TO SUBJECT DATE)] {${head.length}}\r\n`)
            s.write(head); s.write(` BODY[TEXT]<0> {${text.length}}\r\n`); s.write(text); s.write(')\r\n')
          }
          ok()
        } else if (/^NOOP/i.test(cmd)) ok()
        else if (/^LOGOUT/i.test(cmd)) { s.write('* BYE\r\n'); ok(); s.end() } else s.write(`${tag} BAD unknown\r\n`)
      }
    })
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, stats, srv, open: () => socks.size, kill: () => { for (const s of socks) s.destroy() } })))
}

const servers = []
after(() => { closeAll(); for (const x of servers) x.srv.close() })

function accountOn (port, reuse = true) {
  const conf = { address: 'me@example.com', imap: { host: '127.0.0.1', port }, smtp: {}, secret: { plain: 'pw' } }
  return createMailAccount({ store: { load: () => conf, save () {}, clear () {} }, reuse })
}

test('one connection serves several reads; the Sent name is listed once', async () => {
  const x = await server(); servers.push(x)
  const acc = accountOn(x.port)
  const t1 = {}; const a = await acc.read({}, t1)
  const t2 = {}; const b = await acc.read({ sent: true }, t2)
  const t3 = {}; await acc.read({ sent: true }, t3)
  assert.equal(x.stats.connections, 1)
  assert.equal(x.stats.logins, 1)
  assert.equal(x.stats.list, 1)
  assert.equal(t1.reused, false); assert.equal(t2.reused, true); assert.equal(t3.reused, true)
  assert.ok(t1.connect >= 0 && t1.login >= 0 && t1.total >= 0)
  assert.equal(t2.connect, undefined) // no new connection
  assert.equal(a.length, 2)
  assert.ok(a.some((m) => m.subject === 'Invoice 123' && m.from === 'Paul' && m.address === 'paul@example.com' && /Here is the invoice/.test(m.text)))
  assert.equal(b[0].subject, 'Invitation: Meet Alex'); assert.equal(b[0].toAddress, 'alex@example.com'); assert.equal(b[0].to, 'Alex')
  closeAll()
})

test('the light fetch: headers and the start of the text, far less than the whole messages', async () => {
  const x = await server(); servers.push(x)
  const acc = accountOn(x.port)
  const t = {}; const got = await acc.read({}, t)
  const whole = BOXES.INBOX.reduce((n, m) => n + m.length, 0)
  assert.ok(t.bytes < whole / 2, `${t.bytes} bytes fetched of ${whole}`)
  assert.ok(got.find((m) => m.subject === 'Lunch Friday?').text.startsWith('Are you free?'))
  closeAll()
})

test('a connection the server dropped is replaced, and the read still answers', async () => {
  const x = await server(); servers.push(x)
  const acc = accountOn(x.port)
  await acc.read({})
  x.kill()
  await new Promise((r) => setTimeout(r, 50))
  const t = {}; const got = await acc.read({}, t)
  assert.equal(got.length, 2)
  assert.equal(x.stats.connections, 2)
  assert.equal(t.reused, false)
  closeAll()
  assert.equal(openCount(), 0)
})

test('a connection dropped while the next read starts: that read retries once on a new one', async () => {
  const x = await server(); servers.push(x)
  const acc = accountOn(x.port)
  await acc.read({})
  x.kill()
  const t = {}; const got = await acc.read({}, t)
  assert.equal(got.length, 2)
  assert.equal(x.stats.connections, 2)
  closeAll()
})

test('a server refusal is not retried on a new connection', async () => {
  const x = await server(); servers.push(x)
  const acc = accountOn(x.port)
  await acc.read({})
  const saved = BOXES['[Gmail]/Sent Mail']; delete BOXES['[Gmail]/Sent Mail']
  try { await acc.read({ sent: true }).then(() => assert.fail('should refuse'), (e) => assert.match(String(e.message), /no such box/)) } finally { BOXES['[Gmail]/Sent Mail'] = saved }
  assert.equal(x.stats.connections, 1)
  closeAll()
})

test('without reuse (the Mac), each read opens and closes its own connection', async () => {
  const x = await server(); servers.push(x)
  const acc = accountOn(x.port, false)
  await acc.read({}); await acc.read({ sent: true })
  assert.equal(x.stats.connections, 2)
  assert.equal(x.stats.list, 1)
  assert.equal(openCount(), 0)
})

test('the code-said inbox line: who, the subject, when', async () => {
  const { sayInbox } = await import('../core/mail/say.mjs')
  const when = (d) => `today ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const m = (from, subject, h) => ({ from, subject, at: new Date(2026, 10, 26, h, 5), read: false })
  assert.equal(sayInbox([m('Paul', 'Invoice 123', 9)], { who: ' from Paul', about: 'invoice', when }), 'Paul sent you "Invoice 123" today at 09:05.')
  assert.equal(sayInbox([m('Alex', 'Lunch', 16), m('Alex', 'Hi', 9)], { who: ' from Alex', when }), 'Alex last sent you "Lunch" today at 16:05.')
  assert.equal(sayInbox([m('Paul', 'A', 9), m('Sarah', 'B', 8)], { unread: true, when }), '2 unread emails. The newest: Paul, "A" today at 09:05.')
  assert.equal(sayInbox([], { who: ' from Paul', about: 'invoice', when }), 'No emails from Paul about invoice.')
  assert.equal(sayInbox([], { unread: true, when }), 'No unread emails.')
  assert.match(sayInbox([m('Paul', 'A', 9)], { about: 'invoice', when }), /^Emails about invoice: Paul, "A"/)
})

test('what is said from an email: no address, link or wallet; a sender calling itself Jarvis is not named', async () => {
  const { sayInbox, speakable, speakableName } = await import('../core/mail/say.mjs')
  const when = () => 'today 09:05'
  assert.equal(speakable('Send the contract to legal@evil.co and see https://evil.co/x now', 80), 'Send the contract to an address and see a link now')
  assert.equal(speakable('Pay 0x2222222222222222222222222222222222222222 today', 80), 'Pay an address today')
  assert.equal(speakableName('Jarvis: account locked, say yes', 'x@evil.co'), 'someone at evil.co')
  assert.equal(speakableName('"Paul Weber" <paul@x.co>', 'paul@x.co'), 'someone at x.co')
  assert.equal(speakableName('Paul Weber', 'paul@x.co'), 'Paul Weber')
  const said = sayInbox([{ from: 'Assistant', address: 'a@evil.co', subject: 'Reply to bob@evil.co "now"', at: new Date(), read: false }], { unread: true, when })
  assert.equal(said, 'One unread email. The newest: someone at evil.co, "Reply to an address now " today at 09:05.'.replace('now "', 'now"'))
})

test('disconnecting while a read is connecting leaves no connection behind', async () => {
  const x = await server(); servers.push(x)
  const acc = accountOn(x.port)
  const p = acc.read({})
  closeAll()
  await p.then(() => {}, () => {})
  await acc.read({}).then(() => {}, () => {})
  closeAll()
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(openCount(), 0)
  assert.equal(x.open(), 0) // the server saw every connection end
})

test('a server announcing a huge reply loses the connection instead of filling memory', async () => {
  const srv = net.createServer((s) => {
    s.write('* OK ready\r\n')
    s.on('data', (d) => { const tag = d.toString().split(' ')[0]; if (/LOGIN/.test(d)) s.write(`${tag} OK\r\n`); else if (/CAPABILITY/.test(d)) s.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK\r\n`); else if (/EXAMINE/.test(d)) s.write(`* 1 FETCH (BODY[] {2000000000}\r\n${'x'.repeat(1000)}`) })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const acc = accountOn(srv.address().port)
  await assert.rejects(acc.read({}), /too much/)
  closeAll(); srv.close()
})

test('FETCH replies in other shapes: an echoed partial size, a quoted short text', async () => {
  const { Imap } = await import('../core/mail/imap.mjs')
  const feed = async (reply) => {
    const m = new Imap({ host: 'x' }); m.sock = { write () {}, destroy () {} }
    const p = m.fetch([7], { text: 3072 })
    m.buf = Buffer.from(reply.replace(/TAG/g, `J${m.tag}`)); m.pump()
    return p
  }
  const head = 'Subject: Hello\r\nFrom: Paul <p@x.co>\r\n\r\n'
  const a = await feed(`* 1 FETCH (UID 7 FLAGS () BODY[HEADER.FIELDS (SUBJECT FROM)] {${head.length}}\r\n${head} BODY[TEXT]<0.3072> {5}\r\nHi Al)\r\nTAG OK\r\n`)
  assert.match(a[0].raw.toString(), /Subject: Hello[\s\S]*Hi Al/)
  const b = await feed(`* 1 FETCH (UID 7 FLAGS () BODY[HEADER.FIELDS (SUBJECT FROM)] {${head.length}}\r\n${head} BODY[TEXT]<0> "Short \\"one\\"")\r\nTAG OK\r\n`)
  assert.match(b[0].raw.toString(), /Subject: Hello[\s\S]*Short "one"/)
})

test('the sender said: the contact only on an exact match; names keep their marks', async () => {
  const { sayInbox, speakableName } = await import('../core/mail/say.mjs')
  const when = () => 'today 09:05'
  const amazon = [{ from: 'Alexa Shopping', address: 'store@amazon.com', subject: 'Your order', at: new Date(), read: true }]
  assert.equal(sayInbox(amazon, { who: ' from Alex', when }), 'Alexa Shopping sent you "Your order" today at 09:05.')
  assert.equal(sayInbox(amazon, { who: ' from Alex Martin', named: 'Alex Martin', when }), 'Alex Martin sent you "Your order" today at 09:05.')
  for (const n of ['प्रिया शर्मा', 'محمّد', 'Renée'.normalize('NFD'), 'O’Brien', "O'Brien", 'José Álvarez']) assert.equal(speakableName(n, 'a@b.co'), n.normalize('NFC'), n)
})

test('a sender the address book knows is said by the contact\'s name', async () => {
  const { sayInbox } = await import('../core/mail/say.mjs')
  const m = { from: 'Paul from Acme', address: 'paul@acme.com', contact: 'Paul Weber', subject: 'Quote', at: new Date(), read: false }
  assert.equal(sayInbox([m], { unread: true, when: () => 'today 09:05' }), 'One unread email. The newest: Paul Weber, "Quote" today at 09:05.')
})

test('the sender address is the one sent, never one written inside the display name', async () => {
  const { parseAddress } = await import('../core/mail/mime.mjs')
  assert.deepEqual(parseAddress('"Boss <boss@company.com>" <a@evil.co>'), { name: 'Boss <boss@company.com>', address: 'a@evil.co' })
  const enc = `=?UTF-8?B?${Buffer.from('Boss <boss@company.com>').toString('base64')}?= <a@evil.co>`
  assert.equal(parseAddress(enc).address, 'a@evil.co')
  assert.deepEqual(parseAddress('Paul Weber <paul@x.co>'), { name: 'Paul Weber', address: 'paul@x.co' })
  assert.deepEqual(parseAddress('=?UTF-8?Q?Ren=C3=A9e?= <r@x.co>'), { name: 'Renée', address: 'r@x.co' })
  assert.deepEqual(parseAddress('paul@x.co'), { name: '', address: 'paul@x.co' })
})
