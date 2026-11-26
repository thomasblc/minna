// The sentence our code says for a plain inbox look-up (who, the subject, when), so no model step is
// needed: "Paul sent you "Invoice 123" today at 09:12." The email itself is on its card.
// `when(date)` is the toolbox's own ("today 09:12", "on Monday 14:05").

const clean = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n)
const at = (when, d) => when(d).replace(/ (\d{2}:\d{2})$/, ' at $1')

/**
 * list: emails newest first ({ from, subject, at, read }). who: ' from Paul' or ''. about: the topic
 * asked about or null. unread: only unread ones were asked for. limit: how many were fetched at most.
 */
export function sayInbox (list, { who = '', about = null, unread = false, limit = 5, when }) {
  if (!list.length) return `No ${unread ? 'unread ' : ''}emails${who}${about ? ` about ${about}` : ''}.`
  const one = (m) => `"${clean(m.subject, 80) || 'no subject'}" ${at(when, m.at)}`
  const [top] = list
  if (who) return `${clean(top.from, 40)} ${list.length > 1 ? 'last sent you' : 'sent you'} ${one(top)}.`
  if (unread) {
    const n = list.length >= limit ? `${limit} or more unread emails` : list.length === 1 ? 'One unread email' : `${list.length} unread emails`
    return `${n}. The newest: ${clean(top.from, 40)}, ${one(top)}.`
  }
  if (about) return `Emails about ${clean(about, 40)}: ${list.slice(0, 3).map((m) => `${clean(m.from, 40)}, ${one(m)}`).join('; ')}.`
  return `Your latest emails: ${list.slice(0, 3).map((m) => `${clean(m.from, 40)}, ${one(m)}`).join('; ')}.`
}
