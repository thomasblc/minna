// One email account over IMAP and SMTP, set up from the address and an app password.
//  1. lookup(address): the servers, from presets or Thunderbird's public database (ISPDB), and the
//     provider's page where an app password is made;
//  2. connect(address, password): a real login, then saved (the password encrypted by the Mac app);
//  3. read() and send(): what Jarvis's email tools use.
// Same code on any device: it needs TLS sockets (sockets.mjs) and a place to keep the account (`store`).
import { withImap, quote } from './imap.mjs'
import { withSession, sentBox, warm } from './session.mjs'
import { parseMessage } from './mime.mjs'
import { smtpSend } from './smtp.mjs'

const UA = 'qvac-jarvis-prototype/0.1 (local assistant)'
const timeoutSignal = (ms) => { if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) return AbortSignal.timeout(ms); const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal }

const PRESETS = {
  gmail: { imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465, security: 'ssl' }, provider: 'Google', appPasswords: 'https://myaccount.google.com/apppasswords' },
  icloud: { imap: { host: 'imap.mail.me.com', port: 993 }, smtp: { host: 'smtp.mail.me.com', port: 587, security: 'starttls' }, provider: 'Apple', appPasswords: 'https://account.apple.com/account/manage', usernameLocal: true },
  yahoo: { imap: { host: 'imap.mail.yahoo.com', port: 993 }, smtp: { host: 'smtp.mail.yahoo.com', port: 465, security: 'ssl' }, provider: 'Yahoo', appPasswords: 'https://login.yahoo.com/account/security' },
  fastmail: { imap: { host: 'imap.fastmail.com', port: 993 }, smtp: { host: 'smtp.fastmail.com', port: 465, security: 'ssl' }, provider: 'Fastmail', appPasswords: 'https://app.fastmail.com/settings/security/integrations' }
}
const DOMAINS = { 'gmail.com': 'gmail', 'googlemail.com': 'gmail', 'icloud.com': 'icloud', 'me.com': 'icloud', 'mac.com': 'icloud', 'yahoo.com': 'yahoo', 'ymail.com': 'yahoo', 'fastmail.com': 'fastmail', 'fastmail.fm': 'fastmail' }
// Microsoft turned off app passwords for IMAP on Outlook.com: it needs Microsoft sign-in instead.
const OAUTH_ONLY = /^(outlook|hotmail|live|msn)\.[a-z.]+$/

/** Server settings for an address, and where its provider makes app passwords. */
export async function lookup (address) {
  const domain = String(address).split('@')[1]?.toLowerCase().trim()
  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Error('That is not an email address')
  if (OAUTH_ONLY.test(domain)) throw new Error('Outlook and Hotmail need Microsoft sign-in, which Jarvis does not do yet')
  if (DOMAINS[domain]) return { domain, ...PRESETS[DOMAINS[domain]] }
  // Thunderbird's database of mail providers (only the domain is sent).
  try {
    const r = await fetch(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`, { headers: { 'user-agent': UA }, signal: timeoutSignal(8000) })
    if (r.ok) {
      const xml = await r.text()
      const server = (type) => { const m = new RegExp(`<(incoming|outgoing)Server type="${type}">([\\s\\S]*?)</\\1Server>`).exec(xml); return m && { host: tag(m[2], 'hostname'), port: Number(tag(m[2], 'port')), socket: tag(m[2], 'socketType') } }
      const i = server('imap'); const s = server('smtp')
      if (i?.host && s?.host) {
        // Google Workspace domains come back as Gmail's servers.
        if (/gmail\.com$/.test(i.host)) return { domain, ...PRESETS.gmail }
        return { domain, imap: { host: i.host, port: i.port || 993 }, smtp: { host: s.host, port: s.port || 465, security: /STARTTLS/i.test(s.socket) ? 'starttls' : 'ssl' }, provider: domain, appPasswords: null }
      }
    }
  } catch {}
  return { domain, imap: { host: `imap.${domain}`, port: 993 }, smtp: { host: `smtp.${domain}`, port: 465, security: 'ssl' }, provider: domain, appPasswords: null, guessed: true }
}
// IMAP takes a quoted search in ASCII only (Gmail answers an error for "Sézane"); its search
// ignores accents anyway, so "Sezane" finds the same mail.
const ascii = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, ' ').trim()
/** "KEY value": ASCII as a quoted string, anything else as a UTF-8 literal (parts for Imap.search). */
const searchArg = (key, value) => (/^[\x20-\x7e]*$/.test(value) ? `${key} ${quote(value)}` : [`${key} `, Buffer.from(String(value), 'utf8')])
const STOP = new Set('the and for with about from email emails mail mails message that this les des une pour avec sur dans'.split(' '))
const tag = (s, t) => new RegExp(`<${t}>([^<]*)</${t}>`).exec(s)?.[1]?.trim()

/**
 * `store`: { load(), save(conf), clear() } where the account is kept (a file on the Mac).
 * `reuse`: keep one IMAP connection open between requests (session.mjs), as the phone's worker does.
 */
export function createMailAccount ({ store, encrypt = null, decrypt = null, reuse = false }) {
  let conf = null
  try { conf = store.load() } catch {}
  // Without the Mac app (a plain node run), the password sits in a file only this user can read.
  const seal = (p) => (encrypt ? { enc: encrypt(p) } : { plain: p })
  const open = () => (conf?.secret?.enc && decrypt ? decrypt(conf.secret.enc) : conf?.secret?.plain || null)
  const login = (c) => ({ user: c.usernameLocal ? c.address.split('@')[0] : c.address, pass: open() })
  // fn(imap, session): session is null for a one-off connection (no Sent name kept).
  const imap = (opts, fn, timing) => (reuse ? withSession(opts, fn, timing) : withImap(opts, (m) => fn(m, null), timing))
  // The Sent mailbox, selected: the kept name, LIST again once if that name no longer opens.
  const selectSent = async (m, e) => {
    const name = await sentBox(m, e)
    if (!name) return null
    try { return { name, box: await m.select(name) } } catch (err) {
      if (!e) throw err
      e.sent = undefined
      const again = await sentBox(m, e)
      return again ? { name: again, box: await m.select(again) } : null
    }
  }

  return {
    status: () => (conf ? { address: conf.address, provider: conf.provider, connected: true } : { connected: false }),

    /** Opens the IMAP connection ahead of the first request (with `reuse`); never throws. */
    async warm (timing = null) {
      if (!conf || !reuse) return false
      const { user, pass } = login(conf)
      return warm({ ...conf.imap, user, pass }, timing).catch(() => false)
    },

    /** Try the login for real, then keep the account. */
    async connect (address, password) {
      const s = await lookup(address)
      const pass = String(password || '').replace(/\s+/g, '') // Google shows app passwords in groups of four
      if (!pass) throw new Error('Paste the app password')
      const c = { address: String(address).trim().toLowerCase(), ...s }
      await withImap({ ...c.imap, user: c.usernameLocal ? c.address.split('@')[0] : c.address, pass }, async (m) => { await m.select('INBOX') })
      conf = { ...c, secret: seal(pass), connectedAt: new Date().toISOString() }
      store.save(conf)
      return this.status()
    },

    disconnect () { conf = null; try { store.clear() } catch {} },

    /**
     * Latest inbox emails, newest first: { at, from, address, subject, text, read }.
     * `from` (addresses), `about` (words), `unreadOnly`, `limit`. Reading never marks them read.
     */
    // sent: the Sent mailbox (IMAP special-use \Sent) instead of the inbox; `to` then filters by
    // recipient (an address list or a name), like `from` does for the inbox.
    // `timing`: filled with each IMAP step's time in ms (a log line, no mail content).
    async read ({ from = null, fromName = null, about = null, unreadOnly = false, limit = 5, sent = false, to = null, toName = null } = {}, timing = null) {
      if (!conf) return null
      const { user, pass } = login(conf)
      const t0 = Date.now()
      try { return await imap({ ...conf.imap, user, pass }, async (m, session) => {
        let box
        if (sent) { const got = await selectSent(m, session); if (!got) return { noSentBox: true }; box = got.box } else box = await m.select('INBOX')
        if (sent) { from = to; fromName = toName; unreadOnly = false }
        let uids
        // A topic is a few words, all of which must appear ("the invoice" finds "Your invoice #123").
        const words = about ? String(about).toLowerCase().split(/[^\p{L}\p{N}@.-]+/u).filter((w) => w.length > 2 && !STOP.has(w)) : []
        const sender = from || (fromName ? [String(fromName).trim()] : null)
        // A search with accents ("Sézane") goes as UTF-8; if the server refuses that, without accents.
        const find = async (build) => { try { return await m.search(build((v) => v)) } catch { return await m.search(build(ascii)) } }
        if (m.gmail && !sender && !words.length && !sent) {
          // Gmail: the Primary tab only, so "my last emails" are not newsletters and notifications.
          uids = await m.search(`X-GM-RAW ${quote(`category:primary${unreadOnly ? ' is:unread' : ''} newer_than:1y`)}`)
          // Nothing in Primary: Gmail's tabs may be off for this account, so the whole inbox.
          if (!uids.length) uids = unreadOnly ? await m.search(`X-GM-RAW ${quote('in:inbox is:unread newer_than:1y')}`) : null
        }
        if (uids) {} else if (!sender && !words.length && !unreadOnly) {
          // The newest by position: no search over the whole mailbox.
          const lo = Math.max(1, box.exists - limit + 1)
          if (!box.exists) return []
          uids = (await m.cmd(`FETCH ${lo}:${box.exists} (UID)`)).map((r) => Number(/UID (\d+)/i.exec(r[0])?.[1])).filter(Boolean)
        } else if (m.gmail) {
          const terms = [sender && `{${sender.map((f) => `${sent ? 'to' : 'from'}:(${String(f).replace(/[(){}"]/g, '')})`).join(' ')}}`, ...words, unreadOnly && 'is:unread', 'newer_than:1y'].filter(Boolean).join(' ')
          uids = await find((f) => searchArg('X-GM-RAW', f(terms)))
        } else {
          uids = await find((f) => {
            const parts = [unreadOnly && 'UNSEEN', ...(sender || []).slice(0, 1).map((s) => searchArg(sent ? 'TO' : 'FROM', f(s))), ...words.map((w) => searchArg('TEXT', f(w)))].filter(Boolean)
            if (!parts.length) return 'ALL'
            return parts.some(Array.isArray) ? parts.flatMap((p, i) => [i ? ' ' : '', ...(Array.isArray(p) ? p : [p])]).filter((p) => p !== '') : parts.join(' ')
          })
        }
        const pick = uids.sort((a, b) => a - b).slice(-limit)
        // The newest is shown whole on its card; the others are one line each: their headers and the
        // start of the text are enough (a whole message is often 50 KB or more).
        const got = [...await m.fetch(pick.slice(0, -1), { text: 2048 }), ...await m.fetch(pick.slice(-1), { text: 16384 })]
        return got.map((g) => {
          const p = parseMessage(g.raw)
          return { at: p.date || g.date, from: p.from.name || p.from.address, address: p.from.address, to: p.to?.name || p.to?.address || '', toAddress: p.to?.address || '', subject: p.subject, text: p.text, read: g.seen }
        }).sort((a, b) => b.at - a.at)
      }, timing) } finally { if (timing) timing.total = Date.now() - t0 }
    },

    /** Send, then look for it in the Sent mailbox: "sent" only when it is there. */
    async send ({ to, toName, subject, text, fromName, calendar = null }) {
      if (!conf) throw new Error('No email account is connected')
      const { user, pass } = login(conf)
      // SMTP logs in with the full address everywhere (iCloud's IMAP takes the short name, not SMTP).
      const { messageId } = await smtpSend({ ...conf.smtp, user: conf.address, pass, from: conf.address, fromName, to, toName, subject, text, calendar })
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 1500))
        const found = await imap({ ...conf.imap, user, pass }, async (m, session) => {
          if (!await selectSent(m, session)) return null
          return (await m.search(`HEADER Message-ID ${quote(messageId)}`)).length > 0
        }).catch(() => null)
        if (found === null) return { messageId, confirmed: false } // no Sent mailbox to look in
        if (found) return { messageId, confirmed: true }
      }
      return { messageId, confirmed: false }
    }
  }
}
