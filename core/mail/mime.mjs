// A small reader for email messages (RFC 5322 + MIME): headers, encoded words, multipart bodies,
// base64 and quoted-printable, any charset TextDecoder knows. Enough to show an email: who, when,
// subject and the readable text. Attachments are skipped.

/** Decode `=?utf-8?B?...?=` / `=?iso-8859-1?Q?...?=` words in a header value. */
export function decodeWords (value) {
  return String(value || '')
    .replace(/\?=\s+=\?/g, '?==?') // adjacent encoded words are joined without the space between them
    .replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (all, charset, enc, text) => {
      try {
        const bytes = enc.toUpperCase() === 'B'
          ? Buffer.from(text, 'base64')
          : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1')
        return decode(bytes, charset)
      } catch { return all }
    })
}

/** Bytes to text in `charset`, falling back to UTF-8 then Latin-1. */
export function decode (bytes, charset = 'utf-8') {
  const cs = String(charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '')
  try { return new TextDecoder(cs === 'us-ascii' ? 'utf-8' : cs).decode(bytes) } catch {}
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch {}
  return Buffer.from(bytes).toString('latin1')
}

/** Headers of a part: { name (lowercase): value } with folded lines joined, and the body offset. */
function splitHead (buf) {
  let end = buf.indexOf('\r\n\r\n'); let sep = 4
  if (end < 0) { end = buf.indexOf('\n\n'); sep = 2 }
  if (end < 0) return { headers: {}, body: Buffer.alloc(0) }
  const head = buf.subarray(0, end)
  let raw
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(head) } catch { raw = head.toString('latin1') } // "Zoë" sent raw
  raw = raw.replace(/\r?\n[ \t]+/g, ' ')
  const headers = {}
  for (const line of raw.split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i > 0) { const k = line.slice(0, i).trim().toLowerCase(); if (!(k in headers)) headers[k] = line.slice(i + 1).trim() }
  }
  return { headers, body: buf.subarray(end + sep) }
}

/** "text/plain; charset=utf-8; format=flowed" -> { type, params } */
function contentType (value) {
  const [type, ...rest] = String(value || 'text/plain').split(';')
  const params = {}
  for (const p of rest) { const m = /^\s*([\w-]+)\s*=\s*"?([^";]*)"?/.exec(p); if (m) params[m[1].toLowerCase()] = m[2] }
  return { type: type.trim().toLowerCase(), params }
}

function transfer (body, enc) {
  const e = String(enc || '').toLowerCase()
  if (e === 'base64') return Buffer.from(body.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64')
  if (e === 'quoted-printable') {
    const s = body.toString('latin1').replace(/=\r?\n/g, '')
    return Buffer.from(s.replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1')
  }
  return body
}

/** The readable text of an HTML part: no tags, scripts or styles, entities decoded, short lines kept. */
export function htmlToText (html) {
  const ent = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', mdash: '-', ndash: '-', euro: '€', pound: '£', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·', rarr: '→', larr: '←', laquo: '«', raquo: '»', deg: '°', times: '×', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô', ucirc: 'û', ugrave: 'ù', iuml: 'ï', euml: 'ë', uuml: 'ü', ouml: 'ö', auml: 'ä', szlig: 'ß', zwnj: '', zwj: '', shy: '' }
  const code = (n) => { try { return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '' } catch { return '' } }
  return String(html)
    .replace(/<(script|style|head)\b[\s\S]*?(<\/\1>|$)/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d|table)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => (e[0] === '#' ? code(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ent[e.toLowerCase()] ?? m)))
    .replace(/[\u034f\u00ad\u200b-\u200d\u2060\ufeff]/g, '') // newsletters pad their preview with invisible characters
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
}

/** The best text of a part tree: text/plain first, else the text of the HTML. */
function bestText (buf, depth = 0) {
  const { headers, body } = splitHead(buf)
  const ct = contentType(headers['content-type'])
  if (/attachment/i.test(headers['content-disposition'] || '')) return { plain: '', html: '' }
  if (ct.type.startsWith('multipart/') && ct.params.boundary && depth < 6) {
    const b = `--${ct.params.boundary}`
    const s = body.toString('latin1')
    const parts = s.split(b).slice(1).filter((p) => !p.startsWith('--'))
    let plain = ''; let html = ''
    for (const p of parts) {
      const r = bestText(Buffer.from(p.replace(/^\r?\n/, ''), 'latin1'), depth + 1)
      if (!plain && r.plain) plain = r.plain
      if (!html && r.html) html = r.html
    }
    return { plain, html }
  }
  const bytes = transfer(body, headers['content-transfer-encoding'])
  if (ct.type === 'text/plain') return { plain: decode(bytes, ct.params.charset), html: '' }
  if (ct.type === 'text/html') return { plain: '', html: decode(bytes, ct.params.charset) }
  return { plain: '', html: '' }
}

/**
 * "Name <a@b.c>" -> { name, address }. The address is the last <...> of the header as sent, read
 * before decoding: a display name cannot carry one ('"Boss <boss@co.com>" <a@evil.co>' is a@evil.co,
 * and so is the same name sent encoded).
 */
export function parseAddress (value) {
  const raw = String(value || '').trim()
  const m = /<([^<>]+)>\s*$/.exec(raw)
  if (m) return { name: decodeWords(raw.slice(0, m.index)).trim().replace(/^"|"$/g, '').trim(), address: m[1].trim() }
  return { name: '', address: decodeWords(raw).replace(/^"|"$/g, '') }
}

/** A whole message (Buffer) -> { from, to, subject, date, messageId, text } */
export function parseMessage (buf) {
  const { headers } = splitHead(buf)
  const t = bestText(buf)
  const fromHtml = t.html ? htmlToText(t.html) : ''
  const text = (t.plain && !(t.plain.trim().length < 120 && fromHtml.length > 400) ? t.plain : fromHtml || t.plain).replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const date = headers.date ? new Date(headers.date) : null
  return {
    from: parseAddress(headers.from),
    to: parseAddress(headers.to),
    subject: decodeWords(headers.subject || '').trim() || '(no subject)',
    date: date && !Number.isNaN(date.getTime()) ? date : null,
    messageId: (headers['message-id'] || '').trim(),
    text
  }
}

/** A header value safe for any text: plain ASCII as is, else one UTF-8 encoded word. */
export function encodeWord (s) {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`
}
