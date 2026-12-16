// The calendar logic shared by the Mac, iOS and Android: which event the user means, what to say,
// the cards, the busy slots a friend's Jarvis may get. The platform adapters only read and write
// the OS store; no I/O here.
//
// An event, as every adapter returns it:
//   { id, eventId, title, start, end, allDay, place, calendar, calendarId, recurring, notes }
//   start/end in ms; id identifies one occurrence (a repeating event has one per occurrence).

import { resolveWhen, spanText, clock, dayName } from './when.mjs'

const fold = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
const words = (t) => fold(t).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w))
// Words that say which event but are not in its title ("my 3 pm meeting", "le rendez-vous de demain").
const STOP = new Set(['the', 'my', 'and', 'with', 'for', 'meeting', 'event', 'appointment', 'call', 'tomorrow', 'today', 'tonight', 'next', 'this', 'mon', 'mes', 'les', 'des', 'rendez', 'vous', 'reunion', 'demain', 'aujourd', 'hui', 'avec', 'pour', 'prochain', 'prochaine', 'cette', 'one', 'all'])

// "dentiste" is "dentist", "meetings" is "meeting": one word starting the other, 5 letters or more.
const same = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)))
const time = (e) => (e.allDay ? 'all day' : `${clock(new Date(e.start))} to ${clock(new Date(e.end))}`)
const line = (e) => `${time(e)} ${e.title || '(no title)'}${e.place ? ` at ${e.place}` : ''}`

/** The range to read for "what's on tomorrow", "next week", "Friday at 3" (a point: is it free?). */
export function readRange (when, now = new Date()) {
  if (!when || !String(when).trim()) {
    // No time given ("what's my next meeting"): from now to 14 days ahead.
    return { start: now, end: new Date(now.getTime() + 14 * 864e5), next: true }
  }
  const r = resolveWhen(when, { now })
  if (r.error) return { error: `No date or time understood in "${String(when).slice(0, 60)}".` }
  return { start: r.start, end: r.end, point: r.span === 'point', label: spanText(r.start, r.end, { allDay: r.span === 'day' || r.span === 'days' }) }
}

/** Events that match the words ("dentist", "Luca"): title, place or notes. */
export function about (events, text) {
  const want = words(text)
  if (!want.length) return events
  return events.filter((e) => { const have = words(`${e.title} ${e.place || ''} ${e.notes || ''}`); return want.some((w) => have.some((h) => same(h, w))) })
}

/**
 * The tool text for read_calendar: already an answer (BotPsy on the phone answers alone), and the
 * cards. `events` are those of the range, sorted.
 */
export function readText (events, range, { aboutWords = '', now = new Date() } = {}) {
  // Only what overlaps the range: the store's query is inclusive at both ends, and all-day events
  // sit on UTC midnights (yesterday's showed up in "tomorrow" in UTC+ zones).
  const from = range.start.getTime(); const to = range.end.getTime()
  const list = events.filter((e) => e.end > from && e.start < to).sort((a, b) => a.start - b.start)
  // Said the way a person says it: "Tomorrow you have 2 things: ...", not a log line.
  const about = aboutWords ? ` about ${aboutWords}` : ''
  if (range.next) {
    const future = list.filter((e) => e.end > now.getTime())
    const e = future[0]
    if (!e) return { text: `You have nothing${about} planned in the next 14 days.` }
    return { text: `Your next event${about} is ${e.title || 'untitled'}, ${dayWord(new Date(e.start), now)}${e.allDay ? ', all day' : ` at ${clock(new Date(e.start))}`}${e.place ? `, at ${e.place}` : ''}.`, cards: [card([e], 'Next')] }
  }
  if (range.point) {
    const clash = list.filter((e) => !e.allDay && e.start < range.end.getTime() && e.end > range.start.getTime())
    const span = `${dayWord(range.start, now)} from ${clock(range.start)} to ${clock(range.end)}`
    return clash.length
      ? { text: `You're busy ${span}: ${listOf(clash)}.`, cards: [card(clash, range.label)] }
      : { text: `You're free ${span}. Nothing is planned then.` }
  }
  const oneDay = dayStartMs(range.start) === dayStartMs(new Date(range.end.getTime() - 1))
  const when = oneDay ? dayWord(range.start, now) : `from ${range.label}`
  const When = when.charAt(0).toUpperCase() + when.slice(1)
  if (!list.length) return { text: `You have nothing${about} planned ${when}.` }
  const days = new Map()
  for (const e of list) { const k = dayName(new Date(e.start)); days.set(k, [...(days.get(k) || []), e]) }
  const count = list.length === 1 ? 'one thing' : `${list.length} things`
  const body = days.size > 1 ? [...days].map(([d, es]) => `${d}, ${listOf(es)}`).join('. ') : listOf(list)
  return { text: `${When} you have ${count}${about}: ${body}.`, cards: [card(list, range.label)] }
}

// "Dentist appointment at 10:00, Lunch with Amina at 12:30 and Team call at 16:00".
function listOf (es) {
  const items = es.map((e) => `${e.title || 'an untitled event'}${e.allDay ? ', all day' : ` at ${clock(new Date(e.start))}`}${e.place ? ` (${e.place})` : ''}`)
  return items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0]
}
const dayStartMs = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
// "today", "tomorrow", "on Tuesday 15 December".
function dayWord (d, now) {
  const n = Math.round((dayStartMs(d) - dayStartMs(now)) / 864e5)
  return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : `on ${dayName(d)}`
}

/** The calendar card: a list of events under a title. */
export function card (events, title) {
  return { type: 'events', title, items: events.map((e) => ({ title: e.title || '(no title)', start: new Date(e.start).toISOString(), end: new Date(e.end).toISOString(), allDay: !!e.allDay, place: e.place || null, calendar: e.calendar || null })) }
}

/**
 * Which event the user means: "my 3 pm", "the dentist", "tomorrow's call with Elena".
 * Returns { event } for one, { options } for several, { none } for nothing.
 */
export function findEvent (events, said, now = new Date()) {
  const t = fold(said)
  let list = events.filter((e) => e.end > now.getTime() - 864e5)
  let range = resolveWhen(said, { now })
  // "the lunch", "dinner with Sarah": a meal word is a title word here, not a time of day.
  if (range.span === 'part' && !range.hasDay) range = { error: 'no time' }
  if (!range.error) {
    // "my 3 pm": the event that starts at that time (or covers it), that day. A time or a day the
    // user named with nothing there is "none", never the only event around (seen 2026-11-18).
    const at = range.start.getTime()
    const day = (e) => new Date(e.start).toDateString() === range.start.toDateString()
    // An all-day event is not "my 3 pm".
    const atTime = list.filter((e) => !e.allDay && (e.start === at || (e.start <= at && e.end > at)))
    // Nothing at that time, but the title is named ("the gym tomorrow at 12:30" after it moved to
    // 14:00): the same day, and the title words below decide.
    list = range.span !== 'point'
      ? list.filter((e) => e.start < range.end.getTime() && e.end > range.start.getTime())
      : atTime.length || !words(t.replace(/\b(at|a) \d{1,2}(?:[:h]\d{2})?\s*(am|pm|h)?\b/g, '')).length ? atTime : list.filter(day).map((e) => ({ ...e, byTitleOnly: true }))
  }
  const want = words(t.replace(/\b(at|a) \d{1,2}(?:[:h]\d{2})?\s*(am|pm|h)?\b/g, ''))
  if (want.length) {
    const scored = list.map((e) => { const have = words(`${e.title} ${e.place || ''} ${e.notes || ''}`); return { e, s: want.filter((w) => have.some((h) => same(h, w))).length } })
    const best = Math.max(0, ...scored.map((x) => x.s))
    if (best > 0) list = scored.filter((x) => x.s === best).map((x) => x.e)
    // Words that match nothing: none, even when other events sit at that time ("cancel the dentist
    // at 3" must not offer the 3 pm team sync).
    else list = []
  }
  list.sort((a, b) => a.start - b.start)
  if (!list.length) return { none: true }
  if (list.length === 1) return { event: list[0] }
  // The same event repeating: the next occurrence.
  if (list.every((e) => e.eventId === list[0].eventId)) return { event: list.find((e) => e.end > now.getTime()) || list[0] }
  return { options: list.slice(0, 5).map((e) => `${e.title} (${dayName(new Date(e.start))} ${clock(new Date(e.start))})`), events: list.slice(0, 5) }
}

/** Events that overlap a new one, to warn before it is created. */
export const clashes = (events, start, end) => events.filter((e) => !e.allDay && e.start < end.getTime() && e.end > start.getTime())

/**
 * Busy slots a friend's Jarvis may get: day and hours only, never titles, places or people.
 * "Thursday 18:00 to 21:00" (the format core/friends.mjs reads).
 */
export function busySlots (events) {
  // An all-day event (a holiday, out of office) is busy the whole day, not free.
  return [...events].sort((a, b) => a.start - b.start)
    .map((e) => { const s = new Date(e.start); return `${s.toLocaleDateString('en-GB', { weekday: 'long' })} ${e.allDay ? '00:00 to 23:59' : `${clock(s)} to ${clock(new Date(e.end))}`}` })
}

/** The words of a write card: "Thursday 20 November, 10:00 to 11:00, "Lunch with Luca", in Personal". */
export function eventLine ({ title, start, end, allDay, place, calendar }, lang = 'en') {
  const s = new Date(start); const e = new Date(end)
  return `${spanText(s, e, { lang, allDay })}, "${title}"${place ? `, ${lang === 'fr' ? 'à' : 'at'} ${place}` : ''}${calendar ? `, ${lang === 'fr' ? 'dans' : 'in'} ${calendar}` : ''}`
}
