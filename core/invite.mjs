// A meeting invitation as every mail app understands it: an iCalendar (RFC 5545) event with
// METHOD:REQUEST (Gmail, Outlook and Apple Mail show Accept / Decline), METHOD:CANCEL to call it off.
// Sent through the user's own mail account (core/mail), so no calendar server and no cloud.

const pad = (n) => String(n).padStart(2, '0')
/** 20261120T080000Z */
const utc = (d) => { const x = new Date(d); return `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}T${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}${pad(x.getUTCSeconds())}Z` }
/** Text values: backslash, comma, semicolon and newlines escaped (RFC 5545 3.3.11). */
// Every line break as \\n, and no other control character at all: a lone CR could start a new property.
const esc = (t) => String(t || '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r\n|\r|\n/g, '\\n').replace(/[\u0000-\u001f\u007f]/g, '')
/** Lines folded at 75 octets (RFC 5545 3.1), continuation lines start with a space. */
function fold (line) {
  const bytes = new TextEncoder().encode(line)
  if (bytes.length <= 75) return line
  const out = []; let cur = ''; let n = 0
  for (const ch of line) {
    const b = new TextEncoder().encode(ch).length
    if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; n = 0 }
    cur += ch; n += b
  }
  out.push(cur)
  return out.join('\r\n ')
}
// Only plain addresses go into the file (an address with quotes or line breaks could add properties).
const plain = (a) => /^[^\s<>@"',;:]+@[^\s<>@"',;:]+\.[a-z]{2,}$/i.test(String(a || ''))

/**
 * The invitation file. `uid` stays the same for the life of the event: an update (higher
 * `sequence`) or a cancellation with the same uid changes the invitee's copy.
 */
export function buildIcs ({ uid, method = 'REQUEST', sequence = 0, start, end, title, place = '', description = '', organizer, attendees = [], now = new Date() }) {
  if (!plain(organizer?.email)) throw new Error('No valid organizer address')
  const people = attendees.filter((a) => plain(a.email))
  if (!people.length) throw new Error('No invitee with a valid email address')
  const cn = (n) => (n ? `;CN=${String(n).replace(/[";:,\u0000-\u001f\u007f]/g, ' ').trim()}` : '')
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//QVAC//Jarvis//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    `METHOD:${method === 'CANCEL' ? 'CANCEL' : 'REQUEST'}`,
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${utc(now)}`,
    `DTSTART:${utc(start)}`,
    `DTEND:${utc(end)}`,
    `SEQUENCE:${sequence}`,
    `SUMMARY:${esc(title)}`,
    place && `LOCATION:${esc(place)}`,
    description && `DESCRIPTION:${esc(description)}`,
    `ORGANIZER${cn(organizer.name)}:mailto:${organizer.email}`,
    ...people.map((a) => `ATTENDEE${cn(a.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a.email}`),
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT',
    'END:VCALENDAR'
  ].filter(Boolean)
  return lines.map(fold).join('\r\n') + '\r\n'
}

/** A uid for a new event (kept with the event so updates and cancellations match it). */
export const newUid = () => `${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}@jarvis.local`

/** The plain-text part that goes with the invitation, for mail apps that show no calendar UI. */
export function inviteText ({ title, when, place, from, cancel = false }) {
  return cancel
    ? `${from} cancelled "${title}" (${when}).`
    : `${from} invites you to "${title}", ${when}${place ? `, at ${place}` : ''}.\n\nAccept or decline with the buttons of your mail app.`
}
