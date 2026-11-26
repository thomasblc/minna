// The sentence our code says for a plain inbox look-up (who, the subject, when), so no model step is
// needed: "Paul sent you "Invoice 123" today at 09:12." The email itself is on its card.
// `when(date)` is the toolbox's own ("today 09:12", "on Monday 14:05").

const clean = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n)
// What an email says is said in Jarvis's voice: never an address, a link or a wallet address (they
// could ground a send in the next turn), and a sender's name that looks like Jarvis is not used.
export const speakable = (t, n) => clean(String(t || '')
  .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, 'an address')
  .replace(/\b(?:https?:\/\/|www\.)\S+/gi, 'a link')
  .replace(/\b0x[0-9a-f]{6,}\b|\b[13][a-km-zA-HJ-NP-Z1-9]{25,34}\b|\bbc1[a-z0-9]{20,}\b/gi, 'an address')
  .replace(/[<>{}[\]\\|`"]/g, ' '), n)
export const speakableName = (name, address) => {
  const n = clean(String(name || '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N} .'’&-]/gu, ' '), 40).split(' ').slice(0, 4).join(' ')
  if (n && !/\b(jarvis|assistant|system)\b/i.test(n) && !/@/.test(String(name))) return n
  const domain = /@([\w.-]+)$/.exec(String(address || ''))?.[1]
  return domain ? `someone at ${speakable(domain, 40).replace(/^an address$/, 'an unknown address')}` : 'someone'
}
const at = (when, d) => when(d).replace(/ (\d{2}:\d{2})$/, ' at $1')

/**
 * list: emails newest first ({ from, subject, at, read }). who: ' from Paul' or ''. about: the topic
 * asked about or null. unread: only unread ones were asked for. limit: how many were fetched at most.
 * named: the contact's name when the search was by that contact's own addresses (an exact match);
 * otherwise the sender is said as the email names it (a name search also finds "Alexa Shopping").
 */
export function sayInbox (list, { who = '', named = null, about = null, unread = false, limit = 5, when }) {
  if (!list.length) return `No ${unread ? 'unread ' : ''}emails${who}${about ? ` about ${about}` : ''}.`
  const one = (m) => `"${speakable(m.subject, 80) || 'no subject'}" ${at(when, m.at)}`
  // The address-book contact owning the sender's address (m.contact, set by the toolbox) is said by
  // that name: a reply in the next turn then names a recipient our code checked.
  const from = (m) => (m.contact ? speakableName(m.contact, m.address) : speakableName(m.from, m.address))
  const [top] = list
  // A sender asked about by name is the contact's own name (`who`), not what the email calls itself.
  if (who) return `${named ? speakableName(named, top.address) : from(top)} ${list.length > 1 ? 'last sent you' : 'sent you'} ${one(top)}.`
  if (unread) {
    const n = list.length >= limit ? `${limit} or more unread emails` : list.length === 1 ? 'One unread email' : `${list.length} unread emails`
    return `${n}. The newest: ${from(top)}, ${one(top)}.`
  }
  if (about) return `Emails about ${speakable(about, 40)}: ${list.slice(0, 3).map((m) => `${from(m)}, ${one(m)}`).join('; ')}.`
  return `Your latest emails: ${list.slice(0, 3).map((m) => `${from(m)}, ${one(m)}`).join('; ')}.`
}
