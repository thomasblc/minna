// Matching a spoken name against the address book, on the device. BotPsy never sees the address
// book: it asks for a name and gets back only the people that match.

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

function distance (a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  }
  return d[a.length][b.length]
}

// Words people put in front of a name: "my mom", "my friend Luca", "Luca's".
const FILLER = new Set(['my', 'the', 'friend', 'buddy', 'colleague', 'to', 'at', 's'])
const KIN = { mom: ['mom', 'mum', 'mother', 'maman', 'mama'], dad: ['dad', 'father', 'papa'], wife: ['wife'], husband: ['husband'], sister: ['sister'], brother: ['brother'] }

/**
 * People matching `query`, best first. A contact is { name, first, last, nickname, relation? , ... }.
 * Exact full name beats first name beats nickname beats one letter off (for names of 5+ letters).
 */
export function matchContacts (query, contacts) {
  const words = fold(query).replace(/'s\b/g, '').split(' ').filter((w) => w && !FILLER.has(w))
  if (!words.length) return []
  const q = words.join(' ')
  const kin = Object.entries(KIN).find(([, ws]) => ws.includes(q))?.[0]
  const scored = []
  for (const c of contacts) {
    const full = fold(c.name)
    const first = fold(c.first)
    const last = fold(c.last)
    const nick = fold(c.nickname)
    let s = 0
    if (q === full) s = 100
    else if (kin && (fold(c.relation) === kin || nick === q || first === q)) s = 90
    else if (nick && q === nick) s = 85
    else if (words.length === 1 && (q === first || q === last)) s = 80
    else if (words.length > 1 && words.every((w) => full.split(' ').includes(w))) s = 75
    else if (q.length >= 5 && (distance(q, first) <= 1 || distance(q, full) <= 1)) s = 50
    if (s) scored.push({ c, s })
  }
  scored.sort((a, b) => b.s - a.s)
  const top = scored[0]?.s
  return mergeSameName(scored.filter((x) => x.s === top).map((x) => x.c))
}

/** Synced address books (iCloud, Google, Exchange) often hold the same person twice, sometimes as
 *  an empty card. Cards with the same full name become one, with every number and address kept;
 *  the card with the most numbers and emails comes first, so its number is the one used. */
export function mergeSameName (list) {
  const groups = new Map()
  for (const c of list) {
    const k = fold(c.name)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(c)
  }
  return [...groups.values()].map((cards) => {
    if (cards.length === 1) return cards[0]
    cards.sort((a, b) => (b.phones?.length || 0) + (b.emails?.length || 0) - (a.phones?.length || 0) - (a.emails?.length || 0))
    const m = { ...cards[0], phones: [], emails: [], addresses: [] }
    for (const c of cards) {
      for (const p of c.phones || []) if (!m.phones.some((x) => digits(x) === digits(p))) m.phones.push(p)
      for (const e of c.emails || []) if (!m.emails.some((x) => x.toLowerCase() === e.toLowerCase())) m.emails.push(e)
      for (const a of c.addresses || []) if (!m.addresses.includes(a)) m.addresses.push(a)
      for (const f of ['birthday', 'nickname', 'relation']) if (!m[f] && c[f]) m[f] = c[f]
    }
    return m
  })
}

/** Digits only, for comparing a Messages handle (+41 79 ...) with a contact's number. */
export const digits = (s) => String(s || '').replace(/[^\d]/g, '')
export function sameNumber (a, b) {
  const x = digits(a); const y = digits(b)
  if (x.length < 6 || y.length < 6) return false
  return x.endsWith(y.slice(-9)) || y.endsWith(x.slice(-9))
}

/** The contact a Messages handle belongs to (phone or email), or null. */
export function contactForHandle (handle, contacts) {
  const h = String(handle || '').toLowerCase()
  return contacts.find((c) => (c.emails || []).some((e) => e.toLowerCase() === h) || (c.phones || []).some((p) => sameNumber(p, h))) || null
}

/** Days until the next birthday, from `now`. `birthday` is { month, day } (1-based month). */
export function daysUntil ({ month, day }, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  let next = new Date(now.getFullYear(), month - 1, day)
  if (next < today) next = new Date(now.getFullYear() + 1, month - 1, day)
  return Math.round((next.getTime() - today.getTime()) / 86400000)
}
