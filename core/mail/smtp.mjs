// A minimal SMTP sender (RFC 5321) over TLS: implicit TLS (465) or STARTTLS (587), AUTH PLAIN,
// one plain-text UTF-8 message. No dependency.
import { sockets } from './sockets.mjs'
import { encodeWord } from './mime.mjs'

function lines (sock) {
  let buf = ''; const queue = []; const waiters = []
  const onData = (d) => {
    buf += d.toString('utf8')
    let i
    while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); if (waiters.length) waiters.shift()(l); else queue.push(l) }
  }
  sock.on('data', onData)
  return { next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r))), stop: () => sock.off('data', onData) }
}

/** One reply (multi-line "250-..." until "250 ..."): { code, text }. */
async function reply (rd, timeout) {
  const t = new Promise((_, rej) => setTimeout(() => rej(new Error('The mail server did not answer in time')), timeout))
  const read = (async () => {
    const out = []
    for (;;) { const l = await rd.next(); out.push(l.slice(4)); if (l[3] !== '-') return { code: Number(l.slice(0, 3)), text: out.join(' ') } }
  })()
  return Promise.race([read, t])
}

async function expect (rd, codes, timeout, what) {
  const r = await reply(rd, timeout)
  if (!codes.includes(r.code)) throw Object.assign(new Error(`${what}: ${r.code} ${r.text}`.slice(0, 200)), { code: r.code === 535 ? 'AUTH' : 'SMTP' })
  return r
}

/**
 * A meeting invitation: the text, then the iCalendar file as the alternative part mail apps turn
 * into Accept / Decline (Gmail, Outlook, Apple Mail). `calendar` = { ics, method }.
 */
function invitationParts (body, { ics, method }) {
  const b = `jarvis-${Date.now().toString(36)}`
  const cal = Buffer.from(String(ics), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n')
  return [
    `Content-Type: multipart/alternative; boundary="${b}"`,
    '',
    `--${b}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    `--${b}`,
    `Content-Type: text/calendar; charset=utf-8; method=${method === 'CANCEL' ? 'CANCEL' : 'REQUEST'}`,
    'Content-Transfer-Encoding: base64',
    '',
    cal,
    `--${b}--`
  ]
}

/** The message: headers + base64 UTF-8 body, lines of 76. */
export function buildMessage ({ from, fromName, to, toName, subject, text, messageId, calendar = null }) {
  const addr = (name, a) => (name ? `${encodeWord(name)} <${a}>` : `<${a}>`)
  const body = Buffer.from(String(text).replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n')
  return [
    `From: ${addr(fromName, from)}`,
    `To: ${addr(toName, to)}`,
    `Subject: ${encodeWord(subject || '')}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    ...(calendar ? invitationParts(body, calendar) : ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body])
  ].join('\r\n')
}

/** Send one email. `security`: 'ssl' (implicit TLS) or 'starttls'. Resolves with its Message-ID. */
export async function smtpSend ({ host, port, security = 'ssl', user, pass, from, fromName, to, toName, subject, text, calendar = null, timeout = 20000 }) {
  // A plain address only: anything else could add headers or recipients.
  if (!/^[^\s<>@"',;]+@[^\s<>@"',;]+\.[a-z]{2,}$/i.test(String(to))) throw new Error(`Not a valid address: ${String(to).slice(0, 60)}`)
  const uuid = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}`
  const messageId = `<${uuid}@jarvis.local>`
  // The reader is attached before waiting for the connection: bare-tls (the phone) starts its TLS
  // handshake only once the stream is read, so waiting for 'connect' first never ends there.
  /** @type {ReturnType<typeof lines>} */
  let rd
  let sock = await new Promise((resolve, reject) => {
    // The connect callback, not an event name: Node's TLS socket says 'secureConnect', bare-tls (the
    // phone) says 'connect' once the handshake is done; both call this callback then.
    const timer = setTimeout(() => reject(new Error(`No answer from ${host}`)), timeout)
    const done = () => { clearTimeout(timer); resolve(s) }
    const s = security === 'ssl' ? sockets.tls.connect({ host, port, servername: host }, done) : sockets.net.connect({ host, port }, done)
    s.once('error', (e) => { clearTimeout(timer); reject(e) })
    rd = lines(s)
  })
  const say = (l) => sock.write(`${l}\r\n`)
  try {
    await expect(rd, [220], timeout, 'greeting')
    say('EHLO jarvis.local'); await expect(rd, [250], timeout, 'EHLO')
    if (security === 'starttls') {
      say('STARTTLS'); await expect(rd, [220], timeout, 'STARTTLS')
      rd.stop()
      sock = await new Promise((resolve, reject) => { const s = sockets.tls.connect({ socket: sock, servername: host }, () => resolve(s)); s.once('error', reject); rd = lines(s) })
      say('EHLO jarvis.local'); await expect(rd, [250], timeout, 'EHLO')
    }
    say(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64')}`)
    await expect(rd, [235], timeout, 'The address or the app password is not accepted')
    say(`MAIL FROM:<${from}>`); await expect(rd, [250], timeout, 'MAIL FROM')
    say(`RCPT TO:<${to}>`); await expect(rd, [250, 251], timeout, 'The recipient was refused')
    say('DATA'); await expect(rd, [354], timeout, 'DATA')
    const msg = buildMessage({ from, fromName, to, toName, subject, text, messageId, calendar }).replace(/^\./gm, '..')
    sock.write(`${msg}\r\n.\r\n`); await expect(rd, [250], timeout * 2, 'The server did not take the email')
    say('QUIT')
    return { messageId }
  } finally { try { sock.end() } catch {} }
}
