// "Thursday at 10", "demain 15h30", "next week", "de 7h à 8h": the time the user said, read by code.
// BotPsy passes the words as said; a 0.8B model gets date arithmetic wrong ("next Tuesday" from a
// Wednesday). English and French. No dependency, no I/O: runs on the Mac, iOS and Android.
//
// resolveWhen(text, { now, minutes }) -> { start, end, hasTime, hasDay, allDay, span } or { error }
//   start/end: Date. hasTime: a clock time was given. span: 'point' (an event), 'day', 'days' (a range).

const DAYS = { sunday: 0, sun: 0, dimanche: 0, monday: 1, lundi: 1, tuesday: 2, tue: 2, tues: 2, mardi: 2, wednesday: 3, wed: 3, mercredi: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, jeudi: 4, friday: 5, fri: 5, vendredi: 5, saturday: 6, sat: 6, samedi: 6 }
const MONTHS = { january: 0, jan: 0, janvier: 0, janv: 0, february: 1, feb: 1, fevrier: 1, fev: 1, march: 2, mar: 2, mars: 2, april: 3, apr: 3, avril: 3, avr: 3, may: 4, mai: 4, june: 5, jun: 5, juin: 5, july: 6, jul: 6, juillet: 6, juil: 6, august: 7, aug: 7, aout: 7, september: 8, sep: 8, sept: 8, septembre: 8, october: 9, oct: 9, octobre: 9, november: 10, nov: 10, novembre: 10, december: 11, dec: 11, decembre: 11 }
// Parts of the day, as hours [from, to). Breakfast before lunch: "petit-dejeuner" contains "dejeuner".
/** @type {Array<[RegExp, number|null, number, number]>} */
const PARTS = [
  [/\b(this morning|ce matin)\b/, 0, 8, 12], [/\b(this afternoon|cet apres-midi|cet aprem)\b/, 0, 13, 18], [/\b(tonight|this evening|ce soir)\b/, 0, 18, 23],
  [/\b(breakfast|petit-dejeuner|petit dejeuner)\b/, null, 7, 10],
  [/(afternoon|apres-midi|aprem)/, null, 13, 18], [/\b(morning|matin|matinee)\b/, null, 8, 12], [/\b(noon|lunch|lunchtime|dejeuner)\b|(?<!apres-)(?<!apres )\bmidi\b/, null, 12, 14],
  [/\b(evening|soir|soiree|dinner|diner)\b/, null, 18, 23], [/\b(night|nuit)\b/, null, 20, 24]
]

const fold = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").replace(/\s+/g, ' ').trim()
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes())
const at = (d, h, m = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m)
const RANGE_NEXT = /^\s*(?:to|till|until|-|a|à|jusqu'a)\s*\d/
// After a weekday, "20 à 15h" is a date then a time; "7 to 8" is a range of hours.
const DATE_THEN_TIME = /^\s*(?:at|a|à)?\s*\d{1,2}(?::\d{2}|h|\s*(?:am|pm))/

/**
 * Clock times in the words: "15:30", "15h30", "3pm", "at 3", "à 15h", "noon", "midi".
 * Each { h, min, sure, am, lead, i, len }: `sure` = no am/pm guess needed; `lead` = the word before.
 * A "." between hour and minutes (from "half past 3") keeps the hour unsure on purpose.
 */
function clocks (t) {
  const out = []
  const re = /\b(?:(noon|midday)|(?<!apres-)(?<!apres )(midi)|(midnight|minuit)|(\d{1,2})(?:(:|h|\.)(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|h(?!\w))?)/g
  let m
  while ((m = re.exec(t))) {
    if (m[1] || m[2]) { out.push({ h: 12, min: 0, sure: true, am: true, i: m.index, len: m[0].length }); continue }
    if (m[3]) { out.push({ h: 0, min: 0, sure: true, am: true, i: m.index, len: m[0].length }); continue }
    const h = Number(m[4]); const sep = m[5]; const min = m[6] ? Number(m[6]) : 0; const suf = (m[7] || '').replace(/\./g, '')
    const after = t.slice(m.index + m[0].length)
    const before = t.slice(0, m.index).trimEnd().split(' ').pop()
    // A bare number is a time only after "at", "à", "from", "to", "de", "between", "vers"..., with a
    // suffix or minutes, or as the start of a range ("7 to 8", "2-4", "9 à 11").
    const lead = ['at', 'a', 'from', 'to', 'til', 'till', 'until', 'de', 'between', 'and', 'et', 'vers', 'jusqu\'a', '-', 'around', 'about', 'by'].includes(before)
    const range = RANGE_NEXT.test(after)
    if (!suf && !m[6] && !lead && !range) continue
    // A day of the month, not a time: "le 3 à 9h", "jeudi 20 à 15h", "the 20th", "20 november".
    if (!suf && !m[6] && (['le', 'the'].includes(before) || (DAYS[before] !== undefined && (!range || DATE_THEN_TIME.test(after.replace(/^\s*(?:to|till|until|-)\s*/, '')))))) continue
    if (!suf && !m[6] && /^\s*(st|nd|rd|th|er|e)\b/.test(after)) continue
    if (!suf && !m[6] && new RegExp(`^\\s*(${Object.keys(MONTHS).join('|')})\\b`).test(after)) continue
    // A length, not a clock time: "for 1h", "pendant 1h30", "pour 2h", "2 hours", "30 minutes".
    if (['for', 'pendant', 'durant', 'during', 'pour'].includes(before)) continue
    if (/^\s*(?:hours?|hrs?|heures?|minutes?|mins?)\b/.test(after)) continue
    if (h > 24 || min > 59) continue
    let hh = h
    if (suf === 'pm' && h < 12) hh = h + 12
    if (suf === 'am' && h === 12) hh = 0
    const sure = suf === 'am' || suf === 'pm' || h >= 13 || h === 0 || (!!m[6] && sep !== '.') || suf === 'h'
    out.push({ h: hh % 24, min, sure, am: suf === 'am' || suf === 'pm', lead: before, i: m.index, len: m[0].length })
  }
  return out
}

/**
 * The hour when am/pm was not said. With an evening or night part ("ce soir à 8h", "tonight at
 * 8:30"), 1 to 11 is after noon; with a morning part, it stays; with none, 1 to 7 is the afternoon
 * (people meet at 3 pm, not 3 am). Never touches midnight, noon or an explicit am/pm.
 */
const guessHour = (c, part) => {
  if (c.am || c.h === 0 || c.h >= 12) return c.h
  if (part && part[0] >= 17 && c.h >= 1) return c.h + 12
  if (c.sure) return c.h
  if (part && part[0] >= 12) return c.h + 12
  if (part && part[0] < 12) return c.h
  return c.h >= 1 && c.h <= 7 ? c.h + 12 : c.h
}

/** The day the words name, or null. */
function dayOf (t, now) {
  const today = dayStart(now)
  if (/\b(day after tomorrow|apres-demain|apres demain)\b/.test(t)) return { d: addDays(today, 2) }
  if (/\b(tomorrow|demain)\b/.test(t)) return { d: addDays(today, 1) }
  if (/\b(yesterday|hier)\b/.test(t)) return { d: addDays(today, -1) }
  const inDays = /\b(?:in|dans) (\d{1,2}) (?:days|jours)\b/.exec(t)
  if (inDays) return { d: addDays(today, +inDays[1]) }
  if (/\b(today|tonight|aujourd'hui|aujourdhui|ce soir|ce matin|cet apres-midi|this morning|this afternoon|this evening)\b/.test(t)) return { d: today }
  // A full date: 2026-11-20, 20/11(/2026), 20.11, "20 november", "november 20", "le 20 novembre", "the 20th".
  const real = (y, mo, d) => { const x = new Date(y, mo, d); return x.getMonth() === ((mo % 12) + 12) % 12 && x.getDate() === d ? x : null }
  let m = /\b(20\d\d)-(\d{1,2})-(\d{1,2})\b/.exec(t)
  if (m) { const d = real(+m[1], +m[2] - 1, +m[3]); return d ? { d, date: true } : { bad: true } }
  m = /\b(\d{1,2})[/.](\d{1,2})(?:[/.](20\d\d|\d\d))?\b/.exec(t)
  if (m && +m[1] <= 31 && +m[2] <= 12) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : now.getFullYear()
    let d = real(y, +m[2] - 1, +m[1])
    if (d && !m[3] && d < addDays(today, -1)) d = real(y + 1, +m[2] - 1, +m[1])
    return d ? { d, date: true } : { bad: true }
  }
  const mon = Object.keys(MONTHS).join('|')
  m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|er)?(?: of)? (${mon})\\b|\\b(${mon}) (\\d{1,2})(?:st|nd|rd|th)?\\b`).exec(t)
  if (m) {
    const day = +(m[1] || m[4]); const month = MONTHS[m[2] || m[3]]
    let d = real(now.getFullYear(), month, day)
    if (d && d < addDays(today, -1)) d = real(now.getFullYear() + 1, month, day) || real(now.getFullYear() + 4, month, day)
    return d ? { d, date: true } : { bad: true }
  }
  // "jeudi 20 à 15h": a weekday then a day of the month (followed by a real time, not "7 to 8").
  const wd = new RegExp(`\\b(?:${Object.keys(DAYS).join('|')}) (\\d{1,2})(?:st|nd|rd|th|er)?\\b`).exec(t)
  if (wd && DATE_THEN_TIME.test(t.slice(wd.index + wd[0].length))) {
    for (let k = 0; k < 13; k++) { const d = real(now.getFullYear(), now.getMonth() + k, +wd[1]); if (d && d >= today) return { d, date: true } }
  }
  m = /\b(?:the|le) (\d{1,2})(?:st|nd|rd|th|er)?\b(?!\s*(?:am|pm|h\b|:|o'?clock))/.exec(t)
  if (m && +m[1] >= 1 && +m[1] <= 31) {
    // "the 31st": this month if it has one and it is ahead, else the next month that has it.
    for (let k = 0; k < 13; k++) { const d = real(now.getFullYear(), now.getMonth() + k, +m[1]); if (d && d >= today) return { d, date: true } }
    return { bad: true }
  }
  // A weekday. "Friday" = the next Friday (today if it is Friday and the time is still ahead);
  // "next Friday" / "vendredi prochain" = the Friday of next week.
  const words = t.split(/[^a-z']+/)
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (DAYS[w] === undefined) continue
    let ahead = (DAYS[w] - now.getDay() + 7) % 7
    const next = words[i - 1] === 'next' || words[i + 1] === 'prochain' || words[i - 1] === 'prochain'
    const thisWeek = words[i - 1] === 'this' || words[i - 1] === 'ce'
    if (next) {
      // The Monday-to-Sunday week after this one.
      const toMonday = (8 - (now.getDay() || 7)) % 7 || 7
      ahead = toMonday + ((DAYS[w] + 6) % 7)
    } else if (ahead === 0 && !thisWeek && !/\b(today|aujourd)/.test(t)) {
      ahead = 0 // "Friday" on a Friday: today; the caller moves it a week if the time has passed
    }
    return { d: addDays(today, ahead), weekday: true, sameDay: ahead === 0 && !next }
  }
  return null
}

/** A span of days: "this week", "next week", "this weekend", "la semaine prochaine", "in 3 days". */
function spanOf (t, now) {
  const today = dayStart(now)
  const monday = addDays(today, -((now.getDay() + 6) % 7))
  if (/\b(next week|la semaine prochaine|semaine prochaine)\b/.test(t)) return { start: addDays(monday, 7), end: addDays(monday, 14) }
  if (/\b(this week|cette semaine)\b/.test(t)) return { start: today, end: addDays(monday, 7) }
  if (/\b(next weekend|le week-end prochain|week-end prochain|weekend prochain)\b/.test(t)) return { start: addDays(monday, 12), end: addDays(monday, 14) }
  if (/\b(this weekend|weekend|week-end|ce week-end)\b/.test(t)) {
    const sat = addDays(monday, 5)
    return { start: sat < today ? today : sat, end: addDays(monday, 7) }
  }
  const m = /\b(?:in the next|next|in|dans les|les) (\d{1,2}) (days|jours)\b/.exec(t)
  if (m) return { start: today, end: addDays(today, +m[1] + 1) }
  return null
}

/** How long, when said: "for an hour", "for 30 minutes", "pendant 2 heures", "1h30". */
function lengthOf (t) {
  let m = /\b(?:for|pendant|during|durant|pour)? ?(an|one|une|un|half an|\d+(?:[.,]\d+)?) (hours?|heures?|h|minutes?|mins?)\b/.exec(t)
  if (m) {
    const n = m[1] === 'half an' ? 0.5 : /^(an|one|une|un)$/.test(m[1]) ? 1 : Number(m[1].replace(',', '.'))
    return /^(m)/.test(m[2]) ? n : n * 60
  }
  m = /\b(?:for|pendant|durant|during|pour) (\d{1,2})h(\d{2})?\b/.exec(t)
  if (m) return +m[1] * 60 + (m[2] ? +m[2] : 0)
  m = /\b(\d)h(\d{2}) (?:long|de|of)\b/.exec(t)
  if (m) return +m[1] * 60 + +m[2]
  return null
}

/**
 * The time in the user's words. `minutes`: length of an event when only a start is given.
 * For a read ("what's on tomorrow") a day without a time is the whole day.
 */
export function resolveWhen (text, { now = new Date(), minutes = 60 } = {}) {
  // "half past 3" -> "3:30", "midi et demi" -> "12:30", "15h et quart" -> "15:15".
  const t = fold(text)
    .replace(/\b(half|quarter) past (\d{1,2})\b/g, (_, q, n) => `at ${n}.${q === 'half' ? '30' : '15'}`)
    .replace(/\b(midi|minuit) et demie?\b/g, (_, w) => (w === 'midi' ? '12:30' : '00:30'))
    .replace(/\b(\d{1,2})h? et demie?\b/g, '$1h30').replace(/\b(\d{1,2})h? et quart\b/g, '$1h15')
  if (!t) return { error: 'no time given' }
  // "in 2 hours", "dans 30 minutes": from now.
  const rel = /\b(?:in|dans) (\d+|an|one|une|un|half an) (hours?|heures?|minutes?|mins?)\b/.exec(t)
  if (rel && !/\bdays?\b|jours?/.test(t)) {
    const n = rel[1] === 'half an' ? 0.5 : /^(an|one|une|un)$/.test(rel[1]) ? 1 : +rel[1]
    const start = new Date(now.getTime() + (/^m/.test(rel[2]) ? n : n * 60) * 60e3)
    start.setSeconds(0, 0)
    return { start, end: new Date(start.getTime() + minutes * 60e3), hasTime: true, hasDay: true, span: 'point' }
  }
  const span = spanOf(t, now)
  const day = dayOf(t, now)
  if (day?.bad) return { error: 'that date does not exist' }
  const part = PARTS.find(([re]) => re.test(t))
  const cs = clocks(t)
  let len = lengthOf(t)
  // "réunion de 2h demain à 10h", "a 2h meeting at 10": the first "2h" is a length when another time
  // follows and the two are not a range ("de 9h à 11h" stays a range).
  if (cs.length >= 2 && ['de', 'a'].includes(cs[0].lead) && !RANGE_NEXT.test(t.slice(cs[0].i + cs[0].len)) && !/^\s*(?:to|till|until|-|a|à|jusqu'a)\b/.test(t.slice(cs[0].i + cs[0].len, cs[1].i))) {
    len = cs[0].h * 60 + cs[0].min
    cs.shift()
  }
  if (span && !day && !cs.length) return { start: span.start, end: span.end, hasTime: false, hasDay: true, span: 'days' }
  const base = day?.d || (span && (cs.length || part) ? span.start : null) || (cs.length || part ? dayStart(now) : null)
  if (!base) return { error: 'no day or time in the words' }
  if (cs.length) {
    const partHours = part ? [part[2], part[3]] : null
    const h1 = guessHour(cs[0], partHours)
    let start = at(base, h1, cs[0].min)
    let end
    if (cs[1] && cs[1].i > cs[0].i) {
      let h2 = guessHour(cs[1], partHours)
      if (!cs[1].sure && h2 + 12 > h1 && h2 < h1 && h2 + 12 < 24) h2 += 12 // "from 7 to 8 pm" / "2 to 4" after an afternoon start
      end = at(base, h2, cs[1].min)
      if (end <= start) end = new Date(end.getTime() + 864e5)
    } else end = new Date(start.getTime() + (len ?? minutes) * 60e3)
    // A weekday or a bare time already past today means the next one ("Friday at 9" said Friday at 10).
    const skip = start >= now ? 0 : !day ? 1 : day.sameDay ? 7 : 0
    if (skip) { start = addDays(start, skip); end = addDays(end, skip) }
    return { start, end, hasTime: true, hasDay: !!day, span: 'point' }
  }
  if (part) {
    const start = at(base, part[2]); const end = part[3] >= 24 ? addDays(at(base, 0), 1) : at(base, part[3])
    return { start, end, hasTime: false, hasDay: !!day, span: 'part', part: true }
  }
  return { start: dayStart(base), end: addDays(dayStart(base), 1), hasTime: false, hasDay: true, span: 'day', allDay: true }
}

// ---- words for the user ------------------------------------------------------------------------
const LOCALE = { en: 'en-GB', fr: 'fr-FR' }
export const clock = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
/** "Thursday 20 November" / "jeudi 20 novembre". */
export const dayName = (d, lang = 'en') => d.toLocaleDateString(LOCALE[lang] || 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
/** "Thursday 20 November, 10:00 to 11:00", the whole day, or a span of days. */
export function spanText (start, end, { lang = 'en', allDay = false } = {}) {
  const to = lang === 'fr' ? 'à' : 'to'
  if (allDay || (start.getHours() === 0 && start.getMinutes() === 0 && end - start >= 864e5)) {
    const last = new Date(end.getTime() - 1)
    return dayStart(start).getTime() === dayStart(last).getTime() ? dayName(start, lang) : `${dayName(start, lang)} ${to} ${dayName(last, lang)}`
  }
  const sameDay = dayStart(start).getTime() === dayStart(end).getTime() || (end.getHours() === 0 && end.getMinutes() === 0 && end - start < 864e5)
  return sameDay ? `${dayName(start, lang)}, ${clock(start)} ${to} ${clock(end)}` : `${dayName(start, lang)} ${clock(start)} ${to} ${dayName(end, lang)} ${clock(end)}`
}

// ---- what the model added -------------------------------------------------------------------------
// A day said in words, whole: "next friday", "vendredi prochain", "le 2 mars", "the 25th" (not "the 3 pm").
const WD = Object.keys(DAYS).join('|'); const MO = Object.keys(MONTHS).join('|')
const DAY_TOKEN = new RegExp(`\\b(day after tomorrow|apres-demain|apres demain|tomorrow|demain|today|aujourd'hui|tonight|ce soir|next week|this week|semaine prochaine|cette semaine|this weekend|weekend|week-end|(?:in|dans) \\d{1,2} (?:days|jours)|(?:next|this) (?:${WD})|(?:${WD}) prochain|(?:(?:the|le) )?\\d{1,2}(?:st|nd|rd|th|er)? (?:of )?(?:${MO})|(?:${MO}) \\d{1,2}(?:st|nd|rd|th)?|(?:the|le) \\d{1,2}(?:st|nd|rd|th|er)?(?!\\s*(?:am|pm|h\\b|:|o'?clock|\\d))|(?:${WD})|\\d{1,2}[/.]\\d{1,2}(?:[/.]\\d{2,4})?|20\\d\\d-\\d{1,2}-\\d{1,2})\\b`, 'g')
/**
 * The model's time without the days the user never said: "Move my 12:30 tomorrow to 2pm" came back
 * as new_when "Friday at 2pm" (seen 2026-11-18). `said` is what the user said this turn.
 */
export function keepSaidDays (when, said, now = '') {
  if (!said && !now) return when
  const tokens = (t) => (fold(t).match(DAY_TOKEN) || []).map((x) => x.trim())
  // A day the model may keep: said in this request, or in the one before (a follow-up).
  const allowed = new Set([...tokens(now), ...tokens(said)])
  // A day put back: only one said in this request ("what's on Friday?" then "move the dentist to 4"
  // must not carry Friday over).
  const saidNow = [...new Set(tokens(now))]
  let out = fold(when)
  // Whole day words only: "tomorrow" is not in "the day after tomorrow".
  for (const m of tokens(out)) if (!allowed.has(m)) out = out.replace(m, ' ')
  out = out.replace(/\b(next|this|ce|on|le|the)\s+(?=at\b|a\b|$)/g, ' ').replace(/\s+/g, ' ').trim()
  // The day the user did say takes the place of a made-up one, and goes in front of a bare time
  // ("Put the gym tomorrow at 12:30" came back as "today at 12:30", or as just "12:30").
  if (out && saidNow.length === 1 && !tokens(out).length) out = `${saidNow[0]} ${out}`
  // Nothing left (or nothing given): the day said in this request, if one.
  return out || (saidNow.length === 1 ? saidNow[0] : out)
}

/** "4", "16:30", "15h": a bare time is "at 4" (the model passes "4" for "move my 3 pm to 4"). */
export const asTime = (when) => (/^\s*\d{1,2}(?:[:h]\d{2})?\s*(?:am|pm|h)?\s*$/i.test(String(when || '')) ? `at ${String(when).trim()}` : when)
