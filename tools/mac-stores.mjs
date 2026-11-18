// Messages and Contacts on the Mac, read-only, from a COPY of their SQLite files (the live apps hold
// a lock, and a permission denial then shows up as EPERM on the copy). Reading them needs Full Disk
// Access for the app that started Jarvis (Terminal, iTerm...). Adapted from Second Self.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { sameNumber } from '../core/contacts.mjs'

/** Is this handle (phone or email) one of the person's? Phone numbers in any format ("06…", "+33 6…"). */
const isTheirs = (handle, wanted) => wanted.some((w) => (String(w).includes('@') ? String(w).toLowerCase() === String(handle || '').toLowerCase() : sameNumber(w, handle)))

const HOME = os.homedir()
const MESSAGES = path.join(HOME, 'Library', 'Messages', 'chat.db')
const AB = path.join(HOME, 'Library', 'Application Support', 'AddressBook')
// Apple Mail keeps an index of every message (sender, subject, a preview, read or not) in
// ~/Library/Mail/V<n>/MailData/Envelope Index. The version folder changes with macOS.
const MAIL = path.join(HOME, 'Library', 'Mail')
// WhatsApp for Mac (the App Store app) keeps its chats in an unencrypted SQLite file in its group
// container. Its layout is WhatsApp's own and undocumented, so it is checked before every read.
const WHATSAPP = path.join(HOME, 'Library', 'Group Containers', 'group.net.whatsapp.WhatsApp.shared', 'ChatStorage.sqlite')

export class NeedsAccess extends Error {
  constructor (what) { super(`${what} needs Full Disk Access for the app that runs Jarvis`); this.code = 'NEEDS_FDA'; this.what = what }
}

/** Copy a SQLite file and its -wal / -shm (recent rows live in the WAL) to a temp folder. */
function copyDb (file, what) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-db-'))
  const out = path.join(dir, path.basename(file))
  try {
    fs.copyFileSync(file, out)
    for (const ext of ['-wal', '-shm']) { try { fs.copyFileSync(file + ext, out + ext) } catch {} }
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true })
    if (e.code === 'EPERM' || e.code === 'EACCES') throw new NeedsAccess(what)
    throw e
  }
  return { file: out, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

function withDb (file, what, fn) {
  const c = copyDb(file, what)
  const db = new DatabaseSync(c.file, { readOnly: true })
  try { return fn(db) } finally { db.close(); c.done() }
}

// ---- contacts --------------------------------------------------------------------------------------

function contactFiles () {
  const out = []
  const main = path.join(AB, 'AddressBook-v22.abcddb')
  try { fs.accessSync(main); out.push(main) } catch (e) { if (e.code === 'EPERM') throw new NeedsAccess('Contacts') }
  try {
    for (const d of fs.readdirSync(path.join(AB, 'Sources'))) {
      const f = path.join(AB, 'Sources', d, 'AddressBook-v22.abcddb')
      try { if (fs.statSync(f).isFile()) out.push(f) } catch {}
    }
  } catch (e) { if (e.code === 'EPERM') throw new NeedsAccess('Contacts') }
  return out
}

// Core Data dates are seconds since 2001-01-01 UTC. A birthday saved without a year comes back in 1604.
const fromCoreData = (s) => (s == null ? null : new Date(Date.UTC(2001, 0, 1) + s * 1000))

function readContactsDb (db) {
  const cols = new Set(db.prepare('PRAGMA table_info(ZABCDRECORD)').all().map((c) => c.name))
  const pick = (c) => (cols.has(c) ? c : 'NULL')
  const recs = db.prepare(`SELECT Z_PK pk, ZFIRSTNAME f, ZLASTNAME l, ${pick('ZNICKNAME')} nick, ${pick('ZORGANIZATION')} org, ${pick('ZBIRTHDAY')} bday FROM ZABCDRECORD WHERE ZFIRSTNAME IS NOT NULL OR ZLASTNAME IS NOT NULL OR ZNICKNAME IS NOT NULL`).all()
  const group = (sql) => {
    const m = {}
    try { for (const r of db.prepare(sql).all()) (m[r.o] ??= []).push(r.v) } catch {}
    return m
  }
  const phones = group('SELECT ZOWNER o, ZFULLNUMBER v FROM ZABCDPHONENUMBER WHERE ZFULLNUMBER IS NOT NULL')
  const emails = group('SELECT ZOWNER o, ZADDRESS v FROM ZABCDEMAILADDRESS WHERE ZADDRESS IS NOT NULL')
  const addrs = group("SELECT ZOWNER o, trim(coalesce(ZSTREET,'') || ', ' || coalesce(ZZIPCODE,'') || ' ' || coalesce(ZCITY,'') || ', ' || coalesce(ZCOUNTRYNAME,''), ', ') v FROM ZABCDPOSTALADDRESS")
  return recs.map((r) => {
    const d = fromCoreData(r.bday)
    const birthday = d ? { month: d.getUTCMonth() + 1, day: d.getUTCDate(), year: d.getUTCFullYear() > 1700 ? d.getUTCFullYear() : null } : null
    return {
      name: [r.f, r.l].filter(Boolean).join(' ') || r.nick || r.org,
      first: r.f || '', last: r.l || '', nickname: r.nick || '',
      phones: phones[r.pk] || [], emails: emails[r.pk] || [],
      addresses: (addrs[r.pk] || []).map((a) => a.replace(/\s*,\s*,/g, ',').replace(/^,\s*|,\s*$/g, '').trim()).filter((a) => a.length > 3),
      birthday
    }
  }).filter((c) => c.name)
}

let cache = { at: 0, list: null }
export function readContacts () {
  if (cache.list && Date.now() - cache.at < 5 * 60e3) return cache.list
  const seen = new Map()
  for (const f of contactFiles()) {
    for (const c of withDb(f, 'Contacts', readContactsDb)) {
      const key = `${c.name}|${c.phones[0] || ''}|${c.emails[0] || ''}`
      if (!seen.has(key)) seen.set(key, c)
    }
  }
  cache = { at: Date.now(), list: [...seen.values()] }
  return cache.list
}

// ---- messages --------------------------------------------------------------------------------------

/** The text of an NSAttributedString typedstream blob (Messages stores bodies there since Ventura). */
export function decodeAttributedBody (blob) {
  if (!blob || !blob.length) return ''
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob)
  const s = buf.toString('latin1')
  let i = s.indexOf('NSString')
  if (i < 0) return ''
  i = s.indexOf('+', i)
  if (i < 0) return ''
  let p = i + 1
  let len = buf[p]
  if (len === 0x81) { len = buf[p + 1] | (buf[p + 2] << 8); p += 3 } else if (len === 0x82) { len = buf[p + 1] | (buf[p + 2] << 8) | (buf[p + 3] << 16); p += 4 } else p += 1
  if (!(len > 0) || p + len > buf.length) return ''
  return buf.subarray(p, p + len).toString('utf8').replace(/￼/g, '').trim()
}

/**
 * Latest messages, newest first: { at: Date, fromMe, handle, text, service }.
 * `handles` limits to those phone numbers / emails (matched on the last 9 digits for numbers).
 */
export function readMessages ({ handles = null, unreadOnly = false, limit = 10 } = {}) {
  try { fs.accessSync(MESSAGES) } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') throw new NeedsAccess('Messages'); throw e }
  return withDb(MESSAGES, 'Messages', (db) => {
    let only = ''
    if (handles) {
      const ids = db.prepare('SELECT ROWID id, id handle FROM handle').all().filter((h) => isTheirs(h.handle, handles)).map((h) => Number(h.id))
      if (!ids.length) return []
      only = ` AND m.handle_id IN (${ids.join(',')})`
    }
    const rows = db.prepare(
      'SELECT m.text text, m.attributedBody body, m.is_from_me me, m.is_read rd, m.service svc, h.id handle, ' +
      'CASE WHEN m.date > 1000000000000 THEN m.date/1000000000 + 978307200 ELSE m.date + 978307200 END unix ' +
      `FROM message m LEFT JOIN handle h ON m.handle_id = h.ROWID WHERE m.item_type = 0${only} ORDER BY m.date DESC LIMIT 400`
    ).all()
    const out = []
    for (const r of rows) {
      if (unreadOnly && (r.me || r.rd)) continue
      const text = (r.text && r.text.trim()) || decodeAttributedBody(r.body)
      if (!text) continue
      out.push({ at: new Date(r.unix * 1000), fromMe: !!r.me, handle: r.handle || '', text, service: r.svc || '' })
      if (out.length >= limit) break
    }
    return out
  })
}

/** The Mail index file, or null when Mail has no account on this Mac. */
function mailIndex () {
  let dirs
  try { dirs = fs.readdirSync(MAIL).filter((d) => /^V\d+$/.test(d)).sort((a, b) => Number(b.slice(1)) - Number(a.slice(1))) } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') throw new NeedsAccess('Mail')
    if (e.code === 'ENOENT') return null
    throw e
  }
  for (const d of dirs) { const f = path.join(MAIL, d, 'MailData', 'Envelope Index'); if (fs.existsSync(f)) return f }
  return null
}
export const mailSetUp = () => { try { return !!mailIndex() } catch { return false } }

/**
 * Latest emails, newest first: { at, from, address, subject, snippet, read, box }.
 * `from` keeps those senders (addresses); `about` keeps those whose subject or preview has the words;
 * `box` 'inbox' (default) or 'sent'.
 */
export function readMail ({ from = null, fromName = null, about = null, unreadOnly = false, limit = 5, box = 'inbox' } = {}) {
  const file = mailIndex()
  if (!file) return []
  return withDb(file, 'Mail', (db) => {
    const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)
    const m = cols('messages')
    if (!['sender', 'subject', 'date_received', 'mailbox'].every((c) => m.includes(c))) throw new Error("Mail's index is not laid out as expected (a macOS update?)")
    const hasSummary = m.includes('summary') && cols('summaries').includes('summary')
    const rows = db.prepare(
      'SELECT m.ROWID id, a.address addr, a.comment name, s.subject subj, m.date_received t, ' + (m.includes('read') ? 'm.read' : '1') + ' rd, mb.url box' +
      (hasSummary ? ', su.summary sum' : ", '' sum") +
      ' FROM messages m LEFT JOIN addresses a ON m.sender = a.ROWID LEFT JOIN subjects s ON m.subject = s.ROWID LEFT JOIN mailboxes mb ON m.mailbox = mb.ROWID' +
      (hasSummary ? ' LEFT JOIN summaries su ON m.summary = su.ROWID' : '') +
      (m.includes('deleted') ? ' WHERE m.deleted = 0' : '') + ' ORDER BY m.date_received DESC LIMIT 800'
    ).all()
    const want = from?.map((x) => String(x).toLowerCase())
    const words = about ? String(about).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2) : null
    const inBox = (url) => { const u = decodeURIComponent(String(url || '')).toLowerCase(); return box === 'sent' ? /sent/.test(u) : /inbox/.test(u) && !/junk|spam|trash|bin/.test(u) }
    const out = []
    for (const r of rows) {
      if (!inBox(r.box)) continue
      if (unreadOnly && r.rd) continue
      if (want && !want.includes(String(r.addr || '').toLowerCase())) continue
      if (fromName && !`${r.name || ''} ${r.addr || ''}`.toLowerCase().includes(String(fromName).toLowerCase())) continue
      const snippet = String(r.sum || '').replace(/\s+/g, ' ').trim()
      if (words && !words.some((w) => `${r.subj || ''} ${snippet}`.toLowerCase().includes(w))) continue
      out.push({ at: new Date(r.t * 1000), from: r.name || r.addr || '', address: r.addr || '', subject: r.subj || '(no subject)', snippet: snippet.slice(0, 300), read: !!r.rd })
      if (out.length >= limit) break
    }
    return out
  })
}

/** Is WhatsApp for Mac installed here (its chat database exists)? */
export function whatsAppInstalled () {
  try { fs.accessSync(path.dirname(WHATSAPP)); return true } catch (e) { return e.code === 'EPERM' || e.code === 'EACCES' }
}

/**
 * Latest WhatsApp messages, newest first, same shape as readMessages plus `chat` (the chat's name).
 * `handles` keeps one-to-one chats with those phone numbers (last 9 digits).
 */
export function readWhatsApp ({ handles = null, unreadOnly = false, limit = 10 } = {}) {
  if (!whatsAppInstalled()) return []
  try { fs.accessSync(WHATSAPP) } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') throw new NeedsAccess('WhatsApp'); throw e }
  return withDb(WHATSAPP, 'WhatsApp', (db) => {
    const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)
    const m = cols('ZWAMESSAGE'); const sCols = cols('ZWACHATSESSION')
    const need = [[m, ['ZTEXT', 'ZISFROMME', 'ZMESSAGEDATE', 'ZCHATSESSION']], [sCols, ['Z_PK', 'ZCONTACTJID', 'ZPARTNERNAME']]]
    if (need.some(([have, want]) => want.some((w) => !have.includes(w)))) throw new Error("WhatsApp's database is not laid out as expected (a WhatsApp update?)")
    const unread = sCols.includes('ZUNREADCOUNT') ? 's.ZUNREADCOUNT' : '0'
    let only = ''
    if (handles) {
      const phones = handles.filter((h) => !String(h).includes('@'))
      const ids = db.prepare("SELECT Z_PK id, ZCONTACTJID jid FROM ZWACHATSESSION WHERE ZCONTACTJID LIKE '%@s.whatsapp.net'").all().filter((s) => isTheirs(String(s.jid).replace(/@.*/, ''), phones)).map((s) => Number(s.id))
      if (!ids.length) return []
      only = ` AND m.ZCHATSESSION IN (${ids.join(',')})`
    }
    const rows = db.prepare(
      `SELECT m.ZTEXT text, m.ZISFROMME me, m.ZMESSAGEDATE + 978307200 unix, s.Z_PK sid, s.ZCONTACTJID jid, s.ZPARTNERNAME chat, ${unread} unread ` +
      `FROM ZWAMESSAGE m JOIN ZWACHATSESSION s ON m.ZCHATSESSION = s.Z_PK WHERE m.ZTEXT IS NOT NULL AND trim(m.ZTEXT) <> ''${only} ` +
      'ORDER BY m.ZMESSAGEDATE DESC LIMIT 400'
    ).all()
    const seen = new Map() // per chat, how many of its newest incoming messages were taken (unread)
    const out = []
    for (const r of rows) {
      const group = /@g\.us$/.test(r.jid || '')
      if (unreadOnly) {
        if (r.me) continue
        const n = seen.get(r.sid) || 0
        if (n >= (r.unread || 0)) continue
        seen.set(r.sid, n + 1)
      }
      out.push({ at: new Date(r.unix * 1000), fromMe: !!r.me, handle: group ? '' : `+${String(r.jid || '').replace(/@.*/, '')}`, text: String(r.text).trim(), service: 'WhatsApp', chat: r.chat || '', group })
      if (out.length >= limit) break
    }
    return out
  })
}

/** The phone numbers (digits) that have a one-to-one WhatsApp chat on this Mac. */
export function whatsAppNumbers () {
  if (!whatsAppInstalled()) return []
  return withDb(WHATSAPP, 'WhatsApp', (db) => db.prepare("SELECT ZCONTACTJID jid FROM ZWACHATSESSION WHERE ZCONTACTJID LIKE '%@s.whatsapp.net'").all().map((r) => String(r.jid).replace(/@.*/, '')))
}

/** Can the app that runs Jarvis read Messages, Contacts and WhatsApp? (No content is read.) */
export function access () {
  const can = (fn) => { try { fn(); return 'ok' } catch (e) { return e.code === 'NEEDS_FDA' ? 'needs-fda' : 'error' } }
  const openable = (file, what) => { try { fs.closeSync(fs.openSync(file, 'r')) } catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') throw new NeedsAccess(what); throw e } }
  return {
    messages: can(() => openable(MESSAGES, 'Messages')),
    contacts: can(() => { contactFiles() }),
    whatsapp: whatsAppInstalled() ? can(() => openable(WHATSAPP, 'WhatsApp')) : 'not-installed',
    mail: (() => { try { const f = mailIndex(); if (!f) return 'not-set-up'; openable(f, 'Mail'); return 'ok' } catch (e) { return e.code === 'NEEDS_FDA' ? 'needs-fda' : 'error' } })()
  }
}
