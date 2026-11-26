// A minimal IMAP client (RFC 9051 subset) over TLS: log in, pick a mailbox, search, fetch messages.
// No dependency: Node's TLS on the Mac, bare-tls in the phone's Bare worker (see sockets.mjs).
import { sockets } from './sockets.mjs'

// A quoted string. A line break inside would end the command and start another one: never allowed.
const q = (s) => `"${String(s).replace(/[\r\n\0]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

// Larger than any reply Jarvis asks for (5 messages: headers + at most 32 KB of text each, a LIST of
// a few hundred mailboxes), small next to the worker's memory.
const MAX_LITERAL = 2 * 1024 * 1024
const MAX_BUFFERED = 4 * 1024 * 1024

export class Imap {
  constructor ({ host, port = 993, timeout = 20000 }) {
    this.host = host; this.port = port; this.timeout = timeout
    this.buf = Buffer.alloc(0); this.parts = []; this.literal = 0
    this.tag = 0; this.pending = null; this.untagged = []; this.greeting = null
    this.caps = new Set()
    this.closed = false // the socket ended: this connection cannot be used again
    this.nextTimeout = 0 // a shorter wait for the next command only (a reused connection's first)
    this.timing = null // { connect, login, list, select, search, fetch, bytes } in ms, when measured
  }

  /** Adds the time of one step to `timing` (a request's measures, see withImap). */
  took (step, t0) { if (this.timing) this.timing[step] = (this.timing[step] || 0) + (Date.now() - t0) }

  open () {
    const t0 = Date.now()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.sock?.destroy(); reject(new Error(`No answer from ${this.host}`)) }, this.timeout)
      this.sock = sockets.tls.connect({ host: this.host, port: this.port, servername: this.host }, () => {})
      this.sock.on('data', (d) => {
        this.buf = Buffer.concat([this.buf, d])
        // A server sending more than any answer Jarvis asks for (a FETCH is capped at 32 KB a message):
        // the connection goes, rather than the worker's memory (it also holds the wallet and friends).
        if (this.buf.length > MAX_BUFFERED) { this.fail('The mail server sent too much at once'); return }
        this.pump()
      })
      this.sock.on('error', (e) => { this.closed = true; clearTimeout(timer); (this.pending?.reject || reject)(e) })
      this.sock.on('close', () => { this.closed = true; clearTimeout(timer); if (this.pending) { const p = this.pending; this.pending = null; clearTimeout(p.timer); p.reject(Object.assign(new Error('The mail server closed the connection'), { code: 'GONE' })) } else reject(new Error(`No answer from ${this.host}`)) })
      this.greeting = () => { clearTimeout(timer); this.took('connect', t0); resolve() }
    })
  }

  /** Split the stream into responses; a {n} at the end of a line is followed by n raw bytes. */
  pump () {
    for (;;) {
      if (this.literal > 0) {
        if (this.buf.length < this.literal) return
        this.parts.push(this.buf.subarray(0, this.literal))
        this.buf = this.buf.subarray(this.literal); this.literal = 0
        continue
      }
      const i = this.buf.indexOf('\r\n')
      if (i < 0) return
      const line = this.buf.subarray(0, i).toString('utf8'); this.buf = this.buf.subarray(i + 2)
      const m = /\{(\d+)\}$/.exec(line)
      if (m && Number(m[1]) > MAX_LITERAL) { this.fail('The mail server sent too much at once'); return }
      if (m) { this.parts.push(line.slice(0, m.index)); this.literal = Number(m[1]); continue }
      this.parts.push(line)
      const resp = this.parts; this.parts = []
      this.dispatch(resp)
    }
  }

  dispatch (resp) {
    const head = typeof resp[0] === 'string' ? resp[0] : ''
    if (this.greeting) { const g = this.greeting; this.greeting = null; if (/^\* (OK|PREAUTH)/i.test(head)) { this.caps = capsOf(head); g() } return }
    if (!this.pending) return
    // "+ ...": the server is ready for the bytes of a literal we announced.
    if (head.startsWith('+') && this.pending.cont) { const go = this.pending.cont; this.pending.cont = null; go(); return }
    if (head.startsWith(`${this.pending.tag} `)) {
      const p = this.pending; this.pending = null; clearTimeout(p.timer)
      const status = head.split(' ')[1]
      if (/^OK$/i.test(status)) p.resolve(this.untagged.splice(0)); else { this.untagged = []; p.reject(new Error(head.slice(p.tag.length + 1).replace(/^(NO|BAD)\s*/i, '').trim() || 'IMAP error')) }
    } else if (head.startsWith('*')) this.untagged.push(resp)
  }

  /**
   * Run one command; resolves with its untagged responses (each an array of strings and Buffers).
   * `parts`: text, or an array of text and Buffers; each Buffer is sent as a literal ({n} then the
   * bytes once the server says "+"), which is how UTF-8 text such as "Sézane" goes in a search.
   */
  cmd (parts) {
    if (this.pending) return Promise.reject(new Error('one command at a time'))
    if (this.closed) return Promise.reject(Object.assign(new Error('The mail server closed the connection'), { code: 'GONE' }))
    const tag = `J${++this.tag}`
    const list = Array.isArray(parts) ? parts : [parts]
    const t0 = Date.now()
    const verb = String(list[0]).split(' ').slice(0, 2).join(' ').toUpperCase()
    const step = /^(LOGIN|CAPABILITY)/.test(verb) ? 'login' : /^LIST/.test(verb) ? 'list' : /^(EXAMINE|SELECT)/.test(verb) ? 'select' : /SEARCH/.test(verb) ? 'search' : /FETCH/.test(verb) ? 'fetch' : 'other'
    const done = (v) => { this.took(step, t0); return v }
    return new Promise((resolve, reject) => {
      const wait = this.nextTimeout || this.timeout; this.nextTimeout = 0
      // No answer in time: this connection is not trusted again (a late reply would answer the next command).
      const timer = setTimeout(() => { this.pending = null; this.destroy(); reject(Object.assign(new Error('The mail server did not answer in time'), { code: 'GONE' })) }, wait)
      this.pending = { tag, resolve: (v) => resolve(done(v)), reject, timer, cont: null }
      const send = async () => {
        let line = `${tag} `
        for (const p of list) {
          if (!Buffer.isBuffer(p)) { line += p; continue }
          this.sock.write(`${line}{${p.length}}\r\n`); line = ''
          await new Promise((go) => { if (this.pending) this.pending.cont = go })
          this.sock.write(p)
        }
        this.sock.write(`${line}\r\n`)
      }
      send().catch(reject)
    })
  }

  async login (user, pass) {
    const r = await this.cmd(`LOGIN ${q(user)} ${q(pass)}`).catch((e) => { throw Object.assign(new Error(/AUTHENTICATIONFAILED|Invalid credentials|LOGIN failed/i.test(e.message) ? 'The address or the app password is not accepted' : e.message), { code: 'AUTH' }) })
    void r
    this.caps = capsOf((await this.cmd('CAPABILITY')).map((x) => x.filter((y) => typeof y === 'string').join(' ')).join(' '))
  }

  /** Mailboxes with their special use (\Sent, \Drafts...). */
  async list () {
    const out = []
    for (const r of await this.cmd('LIST "" "*"')) {
      const line = r.map((x) => (typeof x === 'string' ? x : x.toString('utf8'))).join('')
      const m = /^\* LIST \(([^)]*)\) (?:"[^"]*"|NIL) (.+)$/i.exec(line)
      if (m) out.push({ flags: m[1], name: m[2].replace(/^"|"$/g, '').replace(/\\"/g, '"') })
    }
    return out
  }

  async select (box = 'INBOX') {
    const r = await this.cmd(`EXAMINE ${q(box)}`) // read-only: looking never marks mail as read
    const exists = r.map((x) => /^\* (\d+) EXISTS/i.exec(x[0] || '')).find(Boolean)
    return { exists: exists ? Number(exists[1]) : 0 }
  }

  /** UIDs matching an IMAP search (e.g. 'UNSEEN', 'FROM "a@b.c"', or parts with UTF-8 literals), oldest first. */
  async search (criteria) {
    const r = await this.cmd(Array.isArray(criteria) ? ['UID SEARCH CHARSET UTF-8 ', ...criteria] : `UID SEARCH ${criteria}`)
    return r.flatMap((x) => /^\* SEARCH ?(.*)$/i.exec(x[0] || '')?.[1]?.trim().split(/\s+/).filter(Boolean).map(Number) || [])
  }

  /** Gmail's own search syntax when the server has it ("from:paul newer_than:7d"). */
  get gmail () { return this.caps.has('X-GM-EXT-1') }

  /**
   * { uid, seen, date, raw } for each UID. `bytes`: the first bytes of the whole message. With
   * `{ text }` instead: the headers Jarvis reads, then the first `text` bytes of the body, which is
   * far less than a whole message (Gmail's headers alone are often 5 KB; an HTML mail is 50 KB+).
   * @param {number[]} uids
   * @param {number | { text: number }} [bytes]
   */
  async fetch (uids, bytes = 65536) {
    if (!uids.length) return []
    const part = typeof bytes === 'object' && bytes
      ? `BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MIME-VERSION CONTENT-TYPE CONTENT-TRANSFER-ENCODING)] BODY.PEEK[TEXT]<0.${Math.max(256, Number(bytes.text) || 4096)}>`
      : `BODY.PEEK[]<0.${bytes}>`
    const r = await this.cmd(`UID FETCH ${uids.join(',')} (UID FLAGS INTERNALDATE ${part})`)
    const out = []
    for (const parts of r) {
      const text = parts.filter((x) => typeof x === 'string').join(' ')
      const uid = /UID (\d+)/i.exec(text)?.[1]
      // Each literal comes right after the name of the part it holds ("BODY[TEXT]<0> {812}").
      let head = null; let body = null; let whole = null
      parts.forEach((x, i) => {
        if (!Buffer.isBuffer(x)) return
        const label = String(parts[i - 1] || '')
        if (/HEADER\.FIELDS[^\]]*\](<[\d.]+>)?\s*$/i.test(label)) head = x; else if (/BODY\[TEXT\](<[\d.]+>)?\s*$/i.test(label)) body = x; else whole = whole || x
      })
      // A short text part may come as a quoted string instead of a literal.
      if (head && !body) { const qm = /BODY\[TEXT\](?:<[\d.]+>)? "((?:[^"\\]|\\.)*)"/i.exec(text); if (qm) body = Buffer.from(qm[1].replace(/\\(.)/g, '$1'), 'utf8') }
      const raw = whole || (head ? Buffer.concat([head, body || Buffer.alloc(0)]) : null)
      if (!uid || !raw) continue
      if (this.timing) this.timing.bytes = (this.timing.bytes || 0) + raw.length
      out.push({ uid: Number(uid), seen: /\\Seen/i.test(/FLAGS \(([^)]*)\)/i.exec(text)?.[1] || ''), date: new Date(/INTERNALDATE "([^"]+)"/i.exec(text)?.[1] || 0), raw })
    }
    return out
  }

  /** A command that does nothing: proves the connection still answers. */
  async noop (ms = 0) { if (ms) this.nextTimeout = ms; await this.cmd('NOOP') }

  destroy () { this.closed = true; try { this.sock?.destroy() } catch {} }

  /** Ends the connection and fails the command waiting on it. */
  fail (why) {
    const p = this.pending; this.pending = null
    this.buf = Buffer.alloc(0); this.parts = []; this.literal = 0
    if (p) { clearTimeout(p.timer); p.reject(Object.assign(new Error(why), { code: 'TOO_BIG' })) }
    this.destroy()
  }

  logout () { if (this.closed) return; this.closed = true; try { this.sock.write(`J${++this.tag} LOGOUT\r\n`); this.sock.end() } catch {} }
}

function capsOf (line) {
  const m = /CAPABILITY ([^\]]*)/i.exec(line)
  return new Set((m ? m[1] : '').trim().split(/\s+/).map((c) => c.toUpperCase()))
}

/** Open, log in, run `fn`, always log out. */
// `timing`: an object that gets each step's time in ms (connect, login, list, select, search, fetch).
export async function withImap ({ host, port, user, pass, timeout }, fn, timing = null) {
  const c = new Imap({ host, port, timeout })
  c.timing = timing
  await c.open()
  try { await c.login(user, pass); return await fn(c) } finally { c.logout() }
}

export { q as quote }
