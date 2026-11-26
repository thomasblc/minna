// One IMAP connection per account, kept open between requests: a new TLS connection and login cost
// 1 to 4 s on a phone, a command on an open connection about one round trip. Memory only; nothing
// here is written anywhere. Commands on one connection run one after the other.
//  - reused: when the connection was idle for a while, its first command gets a short wait; a dead
//    connection (phone changed network, server closed it) is dropped and the request runs once more
//    on a new one;
//  - kept alive: a NOOP every few minutes while recently used, then logged out (the server would
//    close an idle connection after about 30 minutes anyway);
//  - the Sent mailbox's name is kept per account (LIST runs once).
import { Imap } from './imap.mjs'

const IDLE_CHECK = 30 * 1000 // idle longer than this: the first command gets a short wait
const FIRST_WAIT = 4000
const KEEPALIVE = 4 * 60 * 1000
const KEEP_FOR = 25 * 60 * 1000 // logged out after this long without a request

const pool = new Map() // `${host}:${port}:${user}` -> entry
const keyOf = ({ host, port = 993, user }) => `${host}:${port}:${String(user).toLowerCase()}`

function entryFor (opts) {
  const key = keyOf(opts)
  let e = pool.get(key)
  // Another password for the same account (a new app password): the old connection goes.
  if (e && e.pass !== opts.pass) { drop(e); e = null }
  if (!e) { e = { key, pass: opts.pass, c: null, last: 0, used: 0, queue: Promise.resolve(), timer: null, sent: undefined, dead: false }; pool.set(key, e) }
  return e
}

// Mail disconnected, or another password: the account entry is dead for good (a request already
// queued or connecting on it fails, nothing re-arms it) and leaves the pool with its password.
function drop (e) {
  e.dead = true
  clearTimeout(e.timer); e.timer = null
  try { e.c?.logout() } catch {}
  e.c = null
  if (pool.get(e.key) === e) pool.delete(e.key)
}

// The connection goes, the account stays: the next request opens a new connection on this same entry.
function retire (e) {
  clearTimeout(e.timer); e.timer = null
  try { e.c?.logout() } catch {}
  e.c = null
}

function arm (e) {
  clearTimeout(e.timer)
  if (e.dead) return
  e.timer = setTimeout(() => {
    e.queue = e.queue.then(async () => {
      if (!e.c || e.c.closed || Date.now() - e.used > KEEP_FOR) { retire(e); return }
      try { await e.c.noop(FIRST_WAIT); e.last = Date.now(); arm(e) } catch { retire(e) }
    }, () => {})
  }, KEEPALIVE)
  e.timer.unref?.()
}

async function connect (opts, timing) {
  const c = new Imap({ host: opts.host, port: opts.port, timeout: opts.timeout })
  c.timing = timing
  await c.open()
  try { await c.login(opts.user, opts.pass) } catch (err) { c.destroy(); throw err }
  return c
}

// The connection itself failed (not the server refusing a command): worth one more try on a new one.
const gone = (err) => err?.code === 'GONE' || /^E(CONNRESET|CONNABORTED|PIPE|TIMEDOUT|NETUNREACH|HOSTUNREACH|NOTCONN)$/.test(String(err?.code || '')) ||
  /ECONNRESET|ECONNABORTED|EPIPE|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket|closed|not answer in time|TLS|SSL/i.test(String(err?.message || err))

/**
 * Run `fn(imap, entry)` on this account's open connection (opened and logged in when needed).
 * `timing` gets each step's time, and `reused: true` when no new connection was needed.
 */
export function withSession (opts, fn, timing = null) {
  const e = entryFor(opts)
  const gate = async (c) => { if (e.dead) { c?.destroy(); throw new Error('Email was disconnected') } return c }
  const run = async () => {
    await gate(null)
    let reused = !!(e.c && !e.c.closed)
    if (!reused) { e.c = null; e.c = await gate(await connect(opts, timing)) } else {
      e.c.timing = timing
      if (Date.now() - e.last > IDLE_CHECK) e.c.nextTimeout = FIRST_WAIT
    }
    if (timing) timing.reused = reused
    try {
      return await fn(e.c, e)
    } catch (err) {
      // A connection that was fine minutes ago may be dead now: once more on a new one.
      if (!reused || !gone(err)) throw err
      try { e.c.destroy() } catch {}
      e.c = null; reused = false
      if (timing) timing.reused = false
      e.c = await gate(await connect(opts, timing))
      return await fn(e.c, e)
    } finally {
      if (e.dead) { try { e.c?.logout() } catch {} e.c = null } else if (e.c) { e.c.timing = null; e.last = e.used = Date.now(); arm(e) }
    }
  }
  const p = e.queue.then(run, run)
  e.queue = p.catch(() => {})
  return p
}

/** The Sent mailbox's name for this account (LIST once), or null when it has none. */
export async function sentBox (m, e) {
  if (e && e.sent !== undefined) return e.sent
  const name = (await m.list()).find((b) => /\\Sent/i.test(b.flags))?.name || null
  if (e) e.sent = name
  return name
}

/** Opens the connection now (the app calls this at launch, once an account is set). */
// An open connection is checked with a NOOP (a dead one is then replaced); a new one needs nothing more.
export function warm (opts, timing = null) {
  const t = timing || {}
  return withSession(opts, async (m) => { if (t.reused) await m.noop(); return true }, t)
}

/** Logs out of every account (mail disconnected, or the app going away). */
export function closeAll () { for (const e of [...pool.values()]) drop(e) }

/** For tests: how many connections are open. */
export const openCount = () => [...pool.values()].filter((e) => e.c && !e.c.closed).length
