// Common English look-ups routed by our code, with no model step: the weather, where am I, a
// contact, birthdays, directions to a place, the calendar, the wallet balance. On a phone CPU the
// model's first step (thinking, then the tool call) is 8 to 15 s; reading these requests in code
// takes under a millisecond.
//
// Rule families (at most 20: over 20 means removing one). Each routed turn logs `ROUTE <id>`, an English
// turn that reaches the model `ROUTE none`. Any family can be turned off without a build:
// setState('route.off', [ids]) or the launch argument --route-off=<id,...> (ctx.routeOff).
//   weather          the forecast, here or in a town            get_weather
//   location         where am I                                  get_location
//   contact          a contact's number, email, address          find_contact
//   via-contact      the weather or the way to a contact's place find_contact, then get_weather / get_directions
//   birthdays        upcoming birthdays                          upcoming_birthdays
//   directions       the way or the time to a place              get_directions
//   calendar         what is on, am I free                       read_calendar
//   wallet-balance   the wallet balance                          wallet_balance
//   friend-free      is a friend free (their Jarvis)             ask_friend_availability
//   friend-when      when is a friend free                       friend_free_slots
//   mail-read        new mail, from someone, about, sent         read_emails (said by code)
//   event-create     a plain calendar entry                      create_event (card)
//   friend-booking   book a time with a friend, invite them      create_event (card)
//   pay              send USD₮ to an address or a friend          send_crypto (card; core/agent.mjs)
//   texts-read       new texts, did X text me, my last message   read_messages (said by code; Android)
//   text-send        text/tell/let X know <the user's words>     send_message (card)
//   web-search       search for / look up / who won / opening    web_search, then one model step, no tools
//   screen-read      what's on my screen, read this page         look_at_screen, then one model step (Android)
//   mail-summary     summarize my emails, read me the email      read_emails, then one model step, no tools
//
// Only a whole, plain request matches: one look-up, nothing to send or change, no second request.
// Anything else, or a result our code cannot say as it is (no such contact, two contacts, an
// unknown city), goes to the model as before (agent.mjs). The rules describe how these questions
// are asked, not given sentences; eval/intent.test.mjs checks them against the eval cases and the
// held-out requests, which were written without seeing this code.

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30 }
const PART = '(?:morning|afternoon|evening|night)'
// When, as said: kept whole for the calendar (core/when.mjs reads it), turned into a date for the weather.
const TIME = `(?:right now|now|rn|today|tonight|this ${PART}|this weekend|(?:tomorrow|tmrw|tmr)(?: ${PART})?|(?:on |this |next )?(?:${WEEKDAYS.join('|')})(?: ${PART})?|in the ${PART}|later(?: today)?)`
const TIME_RE = new RegExp(`(?:^| )(${TIME})(?= |$)`)
// Words that are never a name or a place.
const NOT_NAME = new Set(['the', 'a', 'an', 'this', 'that', 'it', 'its', 'him', 'her', 'his', 'them', 'their', 'your', 'you', 'me', 'my', 'our', 'today', 'tomorrow', 'tonight', 'yesterday', 'there', 'here', 'someone', 'somebody', 'anyone', 'everyone', 'who', 'what', 'weather', 'time', 'date', 'day', ...WEEKDAYS])
// Words for places in the user's own life, which a geocoder reads as a town ("home" became Homyel,
// Belarus; "work" Workum, Netherlands): the model asks or uses the position instead.
const OWN_PLACE = /\b(home|work|office|school|uni|university|gym|my|our|the city|the town|downtown|around|nearby|outside)\b/
// A name of one to three words; an apostrophe inside a word (O'Brien), never the possessive one.
const W = "[a-z][a-z.-]*(?:'(?!s\\b)[a-z]+)?"
const NAME = `(?<name>(?:my )?${W}(?: ${W}){0,2})`
const CITY = "(?<city>[a-z][a-z .'-]{1,40}?)"

// Lower case, no punctuation, no "hey Jarvis", "please", "can you", "tell me".
function clean (s) {
  let t = String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim()
  t = t.replace(/^(?:(?:hey|hi|ok|okay|yo) )?jarvis /, '').replace(/ jarvis$/, '')
  for (let i = 0; i < 3; i++) {
    t = t.replace(/^(?:please|so|ok|okay|hey|um|uh|quick question) /, '')
      .replace(/^(?:can|could|would) you (?:please )?(?:tell me |check |show me |give me |look up |find )?/, '')
      .replace(/^(?:tell me|let me know|i want to know|i'd like to know|do you know) /, '')
      .replace(/ (?:please|thanks|thank you|again|for me)$/, '')
  }
  return t
}
const local = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const plus = (now, n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n)
/** The day a time phrase points to, for the forecast (YYYY-MM-DD), or '' for today. */
function dayOf (when, now) {
  if (!when) return ''
  if (/^(?:tomorrow|tmrw|tmr)\b/.test(when)) return local(plus(now, 1))
  if (when === 'this weekend') { const d = (6 - now.getDay() + 7) % 7; return d ? local(plus(now, d)) : '' }
  const w = WEEKDAYS.findIndex((d) => when.includes(d))
  if (w >= 0) { let d = (w - now.getDay() + 7) % 7; if (when.startsWith('next ') && d === 0) d = 7; return d ? local(plus(now, d)) : '' }
  return ''
}
// The words as the user typed them (a city keeps its capitals), else in title case.
function asSaid (raw, low) {
  const i = String(raw).toLowerCase().indexOf(low)
  if (i >= 0) return String(raw).slice(i, i + low.length)
  return low.replace(/\b\p{L}/gu, (c) => c.toUpperCase())
}
const okName = (n) => !!n && !n.split(' ').some((w) => NOT_NAME.has(w.replace(/^my$/, ''))) && !/\b(and|then|also|or)\b/.test(n)
// A place reached through a person ("Sarah's house", "my mom's") needs that contact first: the model does it.
const okPlace = (p) => !!p && p.length >= 2 && p.length <= 60 && !/'s\b|\b(and|then|also|from|him|her|them|there|it|my|our|home|work|office|school|uni|university|gym)\b/.test(p)

const WEATHER = [
  // what's the weather (like) (in Rome) / the forecast for Paris / weather in London
  new RegExp(`^(?:(?:what|how)(?:'s| is| s|s) )?(?:the )?(?:weather|forecast|temperature)(?: going to be| gonna be)?(?: like)?(?: (?:in|at|for) ${CITY})?(?: outside| out| here| around here)?$`),
  // will it rain / is it going to snow in Geneva / is it sunny in Rome / is it cold out
  new RegExp(`^(?:will|is) it(?: going to| gonna)?(?: be)? (?:rain|raining|snow|snowing|sunny|cold|hot|warm|windy|nice|cloudy|freezing)(?: out| outside)?(?: (?:in|at) ${CITY})?(?: out| outside)?$`),
  // do I need an umbrella (in Turin) / should I take a jacket
  new RegExp(`^(?:do i need|should i (?:take|bring|wear|pack)|will i need) (?:an umbrella|a jacket|a coat|sunscreen|a raincoat|gloves)(?: (?:in|at) ${CITY})?$`),
  // how cold will it be in Zurich / how hot is it outside
  new RegExp(`^how (?:cold|hot|warm|windy) (?:is it|will it be|is it going to be|is it gonna be)(?: outside| out)?(?: (?:in|at) ${CITY})?(?: outside| out)?$`),
  // what's it going to be like outside / what temperature is it outside
  new RegExp(`^what(?:'s| is| s|s)? (?:it (?:going to be|gonna be) like|the temperature|temperature is it)(?: outside| out)?(?: (?:in|at) ${CITY})?$`)
]
const LOCATION = /^(?:where am i|where are we|what(?:'s| is| s|s) my (?:current )?(?:location|address|position)|(?:what|which) (?:street|town|city) (?:am i (?:in|on)|are we (?:in|on)|is this)|my (?:current )?location)(?: right now| now| exactly)?$/
const FIELD = '(?:phone number|number|phone|mobile|cell|email address|email|address|birthday|bday|contact details|contact info|contact)'
const CONTACT = [
  new RegExp(`^(?:what(?:'s| is| s|s)|give me|find|look up|show me|get me|send me) ${NAME}'?s ${FIELD}$`),
  new RegExp(`^when(?:'s| is) ${NAME}'?s (?:birthday|bday)$`),
  new RegExp(`^where does ${NAME} live$`),
  new RegExp(`^do i have (?:an? |the )?(?:email|email address|phone number|number|address) for ${NAME}$`),
  new RegExp(`^do i have ${NAME}'?s (?:number|phone number|email|address)$`),
  new RegExp(`^is ${NAME} in my contacts$`)
]
const BIRTHDAYS = /^(?:(?:are there |is there )?any(?:one's|one s|body's)? birthdays?|whose birthday is|is it (?:anyone|anybody)(?:'s| s) birthday|(?:any|are there) birthdays)(?: coming up| next| soon)?(?: (?<span>today|tomorrow|this week|next week|this month|in the next (?<n>\d+|[a-z]+) days))?(?: coming up| soon)?$/
const MODE = { walk: 'walking', walking: 'walking', 'on foot': 'walking', foot: 'walking', drive: 'driving', driving: 'driving', car: 'driving', bike: 'bicycling', cycle: 'bicycling', cycling: 'bicycling', bicycle: 'bicycling', train: 'transit', bus: 'transit', transit: 'transit', 'public transport': 'transit', tram: 'transit' }
const BY = '(?: (?:by (?<by>car|bike|bicycle|train|bus|tram|transit|public transport|foot)|on foot|walking|driving))?'
const DEST = '(?<dest>[a-z0-9][a-z0-9 .\'-]{1,59}?)'
const DIRECTIONS = [
  new RegExp(`^how (?:long|far)(?: is it| does it take| would it take(?: me)?| will it take(?: me)?)?(?: to (?<verb>walk|drive|bike|cycle|get|go))? to ${DEST}${BY}$`),
  new RegExp(`^(?:take me|bring me|navigate|get me|(?<verb>drive|walk) me|(?:(?<kind>walking|driving|cycling) )?directions|route|show me the way|the way) to ${DEST}${BY}$`),
  new RegExp(`^how (?:do|can|should) i (?<verb>get|go|walk|drive|bike|cycle) to ${DEST}${BY}$`),
  new RegExp(`^what(?:'s| is| s|s) the (?:best|fastest|quickest) way to (?:get to |go to |reach )?${DEST}${BY}$`)
]
const CALENDAR = [
  new RegExp(`^what(?:'s| is| s|s)? (?:on )?(?:my )?(?:calendar|schedule|agenda)(?: (?:for|on))?(?: (?<when>${TIME}))?$`),
  new RegExp(`^what(?:'s| is| s|s)? on(?: my (?:calendar|schedule|agenda))? (?<when>${TIME})$`),
  new RegExp(`^what do i have(?: on| planned| going on)? (?<when>${TIME})$`),
  new RegExp(`^(?:am i (?:free|busy)|do i have (?:anything|something)(?: planned| on)?) (?<when>${TIME})$`),
  /^(?:what(?:'s| is| s|s)|when(?:'s| is)) my next (?:meeting|event|appointment)$/
]
const WALLET = /^(?:what(?:'s| is| s|s) (?:my |the )?(?:wallet )?balance|(?:check|show)(?: me)? my (?:wallet )?balance|my (?:wallet )?balance|how much (?:usdt|usd₮|tether|money|crypto)? ?(?:do i have|is (?:there )?in my wallet|have i got)(?: in my wallet)?)$/
const WORDS_NUM = (n) => (/^\d+$/.test(n) ? Number(n) : NUMBERS[n] || null)
// Through a contact: the weather where someone lives, the way to someone's home. find_contact first,
// then the forecast for the town or the route to the address (agent.mjs fills them from the card).
const HOME = "(?:place|house|home|flat|apartment|address)"
// Hermes (the phone's JS engine) refuses a group name used twice in one pattern, even in two
// alternatives (Node accepts it): one pattern per wording. eval/hermes-regex.test.mjs checks it.
const WEATHER_WORDS = "^(?:what(?:'s| is| s|s) )?(?:the )?(?:weather|forecast|temperature)(?: going to be| gonna be)?(?: like)?"
const VIA_CONTACT_WEATHER = [
  new RegExp(`${WEATHER_WORDS} where ${NAME} lives(?: now)?$`),
  new RegExp(`${WEATHER_WORDS} at ${NAME}'s ${HOME}$`),
  new RegExp(`^(?:will|is) it(?: going to| gonna)?(?: be)? (?:rain|raining|snow|snowing|sunny|cold|hot|warm|windy|nice) where ${NAME} lives$`)
]
const VIA_CONTACT_ROUTE = [
  new RegExp(`^(?:take me|bring me|navigate|get me|(?<verb>drive|walk) me|(?:(?<kind>walking|driving|cycling) )?directions|route|show me the way|the way) to ${NAME}'s ${HOME}${BY}$`),
  new RegExp(`^how (?:do|can|should) i (?<verb>get|go|walk|drive|bike|cycle) to ${NAME}'s ${HOME}${BY}$`),
  new RegExp(`^how (?:long|far)(?: is it| does it take| would it take(?: me)?| will it take(?: me)?)?(?: to (?<verb>walk|drive|bike|cycle|get|go))? to ${NAME}'s ${HOME}${BY}$`)
]

// A friend's Jarvis, by name: "is Marc free tomorrow at 3 pm", "is Marc busy on Friday". Only for a
// name on the friends list (ctx.friends); a contact who is not a friend goes to the model.
const FRIEND_FREE = /^(?:is|are) (?<name>[a-z][a-z.'-]*(?: [a-z][a-z.'-]*){0,2}) (?:free|busy|available)(?: (?<when>.{2,40}))?$/
// "When is Alex free tomorrow", "when is he free": a friend by name, or the one this conversation is
// about (ctx.lastFriend) for he, she, they.
const FRIEND_WHEN = /^(?:so |and |ok |okay )?when (?:is|are|would) (?<name>[a-z][a-z.'-]*(?: [a-z][a-z.'-]*){0,2}) (?:be )?(?:free|available)(?: (?<when>.{2,40}))?$/
const PRONOUN = /^(he|she|they|him|her|them)$/

// Plain email look-ups: what came in, what came from someone, what the user sent. The answer is said
// by code (who, the subject, when) with the email on its card; anything asking to read it out,
// summarise it or act on it goes to the model.
// A name followed by a thing ("did I send Alex the photos"): the name takes as few words as it can.
const NAME_LAZY = `(?<name>(?:my )?${W}(?: ${W}){0,2}?)`
const MAILW = '(?:e ?mails?|mails?)'
const ABOUT = "(?<about>[a-z0-9][a-z0-9 '&-]{1,40}?)"
const THING = `(?:the|an?|my|his|her|their) ${ABOUT}`
const MAIL_NEW = [
  new RegExp(`^(?:(?:do i have|have i got|did i get|are there|is there|got) )?(?:any )?(?:new|unread) ${MAILW}(?: in my inbox)?$`),
  new RegExp(`^(?:any|anything) new in my (?:inbox|mailbox|email|mail)$`),
  new RegExp(`^(?:check|check on) my (?:email|emails|e mails|mail)$`) // "my inbox" alone may mean texts (eval)
]
const MAIL_LATEST = [
  new RegExp(`^(?:show me |show |what are |list |give me )?my (?:latest|last|recent|newest) ${MAILW}$`)
]
const MAIL_FROM = [
  new RegExp(`^what did ${NAME} (?:send|email|e mail|mail) me$`),
  new RegExp(`^did ${NAME_LAZY} (?:send me|email me|e mail me|mail me|write to me|write me|reply|answer|get back to me)(?: ${THING})?(?: yet)?$`),
  new RegExp(`^(?:has|have) ${NAME} (?:replied|written|emailed me|e mailed me|answered|got back to me|sent me ${THING})(?: yet)?$`),
  new RegExp(`^(?:any|are there any|is there an?|do i have any|did i get any|did i get an?|have i got any|got any) (?:new )?${MAILW} from ${NAME}(?: about ${ABOUT})?$`),
  new RegExp(`^(?:show me |show )?(?:the |my )?(?:latest|last|newest) (?:email|e mail|mail) from ${NAME}$`)
]
const MAIL_ABOUT = [
  new RegExp(`^(?:any|are there any|is there an?|do i have any|did i get any|did i get an?|have i got any|got any) (?:new )?${MAILW} about ${ABOUT}$`),
  new RegExp(`^check if i (?:got|have|received) (?:any|an?) ${MAILW} about ${ABOUT}$`)
]
const MAIL_SENT = [
  new RegExp(`^what did i (?:send|email|e mail|mail|write)(?: to)? ${NAME}$`),
  new RegExp(`^did my (?:invite|invitation|email|e mail|mail|reply|answer)(?: to ${NAME})? (?:go out|get sent|go through|leave|get there)$`),
  new RegExp(`^did i (?:send|email|e mail|mail|write to|reply to|answer|get back to) ${NAME_LAZY}(?:'?s (?:email|e mail|mail|message))?(?: ${THING})?(?: yet)?$`),
  new RegExp(`^(?:show me |show |what are |list |give me )?my (?:last |latest |recent )?(?:sent ${MAILW}|outgoing ${MAILW})$`),
  /^what(?:'s| is| s|s) in my (?:sent|outbox)(?: folder| box| mail)?$/,
  new RegExp(`^what (?:${MAILW} )?did i (?:send|email)(?: (?:recently|lately|today))?$`)
]
// Time and channel words: never a person or a topic for an email search ("what did I send recently",
// "the link on WhatsApp"); such a request goes to the model.
const NOT_MAIL_WORD = /\b(recently|lately|earlier|today|tonight|yesterday|tomorrow|week|month|year|morning|afternoon|evening|ago|last|whatsapp|text|texts|sms|message|messages|telegram|signal|imessage|chat|dm)\b/
const NOT_ABOUT = /\b(him|her|them|it|that|this|something|anything)\b/
const okWho = (n) => okName(n) && !/^(?:i|we|my|you)$/.test(n) && !NOT_MAIL_WORD.test(n)
// Said with an email word: only email is meant. Otherwise "did Alex reply" may be about a text.
const SAYS_MAIL = /\b(?:e ?mails?|mails?|inbox|mailbox|invite|invitation|outbox)\b/
const MESSAGING = /\b(?:text|texted|sms|whatsapp|message|messages|messaged|telegram|signal|imessage)\b/i

/**
 * read_emails for a plain email look-up (English), or null. Checked before the action words.
 * `recent`: the last turns' text. Without an email word, a request is routed only when the device
 * cannot read texts, and not right after a conversation about texts ("text Alex", then "did he reply").
 */
export function mailCalls (text, { tools = [], recent = '', off = [] } = {}) {
  if (!tools.includes('read_emails') || offHas(off, 'mail-read')) return null
  const raw = String(text || '')
  if (!raw.trim() || raw.length > 120) return null
  const t = clean(raw)
  if (!t || /\b(and|then|also|but|or|read|summari[sz]e|summary|say|says|said|forward|tell|text|delete|draft)\b/.test(t)) return null
  if (!SAYS_MAIL.test(t) && (tools.includes('read_messages') || MESSAGING.test(String(recent)))) return null
  const about = (m) => { const a = m.groups?.about?.trim().replace(/^(?:the|an?|my|his|her|their) /, ''); return a && !NOT_ABOUT.test(a) && !NOT_MAIL_WORD.test(a) ? { about: asSaid(raw, a) } : null }
  for (const re of MAIL_SENT) {
    const m = re.exec(t)
    if (!m) continue
    const name = m.groups?.name
    if (name && !okWho(name)) continue
    const a = m.groups?.about ? about(m) : {}
    if (!a) return null
    return [{ name: 'read_emails', args: { sent: true, ...(name ? { to: asSaid(raw, name) } : {}), ...a } }]
  }
  for (const re of MAIL_FROM) {
    const m = re.exec(t)
    if (!m) continue
    if (!okWho(m.groups.name)) continue
    const a = m.groups?.about ? about(m) : {}
    if (!a) return null
    return [{ name: 'read_emails', args: { from: asSaid(raw, m.groups.name), ...a } }]
  }
  for (const re of MAIL_ABOUT) {
    const m = re.exec(t)
    if (!m) continue
    const a = about(m)
    return a ? [{ name: 'read_emails', args: a }] : null
  }
  if (MAIL_NEW.some((re) => re.test(t))) return [{ name: 'read_emails', args: { unread_only: true } }]
  if (MAIL_LATEST.some((re) => re.test(t))) return [{ name: 'read_emails', args: {} }]
  return null
}

/**
 * The tool calls for a plain English look-up, or null when the model should read the request.
 * `tools`: the tools this device offers (a call is only made to one of them).
 */
export function directCalls (text, { tools = [], now = new Date(), friends = [], lastFriend = null, lastDay = null, recent = '', off = [] } = {}) {
  const raw = String(text || '')
  if (!raw.trim() || raw.length > 120) return null
  const mail = mailCalls(raw, { tools, recent, off })
  if (mail) return tag('mail-read', mail)
  const texts = textsCalls(raw, { tools, off })
  if (texts) return texts
  const r = lookups(raw, { tools, now, friends, lastFriend, lastDay })
  if (!r) return null
  const id = lookupId(r)
  return offHas(off, id) ? null : tag(id, r)
}
// The family of a look-up, from its tool calls.
const LOOKUP_ID = { friend_free_slots: 'friend-when', ask_friend_availability: 'friend-free', get_weather: 'weather', get_location: 'location', find_contact: 'contact', upcoming_birthdays: 'birthdays', get_directions: 'directions', read_calendar: 'calendar', wallet_balance: 'wallet-balance' }
const lookupId = (calls) => (calls.length > 1 && calls[0].name === 'find_contact' ? 'via-contact' : LOOKUP_ID[calls[0].name] || calls[0].name)
/** The calls, each marked with the rule family that routed them (agent.mjs logs ROUTE <id>). */
const tag = (id, calls) => calls && calls.map((c) => ({ ...c, route: id }))
const offHas = (off, id) => (Array.isArray(off) ? off : [...(off || [])]).includes(id)
/** The family of routed calls, or null. */
export const routeOf = (calls) => calls?.[0]?.route || null
function lookups (raw, { tools, now, friends, lastFriend, lastDay }) {
  let t = clean(raw)
  if (!t || /\b(and|then|also|but|or|send|text|tell|email|call|remind|book|add|move|cancel|change|save|delete)\b/.test(t)) return null
  const has = (n) => tools.includes(n)

  // A time said anywhere ("tomorrow", "on Saturday", "this afternoon") is read apart from the rest.
  const tm = TIME_RE.exec(t)
  const when = tm ? tm[1] : ''
  const bare = tm ? (t.slice(0, tm.index) + t.slice(tm.index + tm[0].length)).replace(/\s+/g, ' ').trim() : t

  if (has('friend_free_slots') && friends.length) {
    const m = FRIEND_WHEN.exec(t)
    const said = m?.groups.name
    const friend = m && (PRONOUN.test(said) ? (lastFriend && friends.includes(lastFriend) ? lastFriend : null) : friends.find((f) => String(f).toLowerCase() === said))
    if (friend) return [{ name: 'friend_free_slots', args: { friend, when: m.groups.when ? asSaid(raw, m.groups.when) : (lastDay || 'tomorrow') } }]
  }
  if (has('ask_friend_availability') && friends.length) {
    const m = FRIEND_FREE.exec(t)
    const friend = m && friends.find((f) => String(f).toLowerCase() === m.groups.name)
    if (friend) return [{ name: 'ask_friend_availability', args: { friend, when: m.groups.when ? asSaid(raw, m.groups.when) : 'now' } }]
  }
  if (has('find_contact') && has('get_weather')) {
    for (const re of VIA_CONTACT_WEATHER) {
      const m = re.exec(bare)
      if (m && okName(m.groups.name)) {
        const date = dayOf(when, now)
        return [{ name: 'find_contact', args: { name: asSaid(raw, m.groups.name) } }, { name: 'get_weather', from: 'contact', args: date ? { date } : {} }]
      }
    }
  }
  if (has('find_contact') && has('get_directions')) {
    for (const re of VIA_CONTACT_ROUTE) {
      const m = re.exec(t)
      if (!m || !okName(m.groups.name)) continue
      const said = m.groups.by || m.groups.verb || m.groups.kind || (/ on foot$| walking$/.test(t) ? 'walk' : / driving$/.test(t) ? 'drive' : '')
      const mode = MODE[said] || MODE[{ walking: 'walk', driving: 'drive', cycling: 'cycle' }[said]] || ''
      return [{ name: 'find_contact', args: { name: asSaid(raw, m.groups.name) } }, { name: 'get_directions', from: 'contact', args: mode ? { mode } : {} }]
    }
  }
  if (has('get_weather')) {
    for (const re of WEATHER) {
      const m = re.exec(bare)
      if (!m) continue
      const city = (m.groups?.city || '').trim()
      if (city && (NOT_NAME.has(city) || OWN_PLACE.test(city) || TIME_RE.test(city) || /\b(the morning|the afternoon|the evening)\b/.test(city))) return null
      const date = dayOf(when, now)
      return [{ name: 'get_weather', args: { city: city ? asSaid(raw, city) : '', ...(date ? { date } : {}) } }]
    }
  }
  if (has('get_location') && LOCATION.test(t)) return [{ name: 'get_location', args: {} }]
  if (has('find_contact')) {
    for (const re of CONTACT) {
      const m = re.exec(t)
      if (m && okName(m.groups.name)) return [{ name: 'find_contact', args: { name: asSaid(raw, m.groups.name) } }]
    }
  }
  if (has('upcoming_birthdays')) {
    const m = BIRTHDAYS.exec(t)
    if (m) {
      const s = m.groups?.span || ''
      const days = s === 'today' || s === 'tomorrow' ? 1 : s === 'next week' ? 14 : s === 'this month' ? 31 : m.groups?.n ? WORDS_NUM(m.groups.n) : 7
      if (days) return [{ name: 'upcoming_birthdays', args: { days } }]
    }
  }
  if (has('get_directions')) {
    for (const re of DIRECTIONS) {
      const m = re.exec(t)
      if (!m) continue
      const dest = m.groups.dest.trim()
      if (!okPlace(dest)) return null
      const said = m.groups.by || m.groups.verb || m.groups.kind || (/ on foot$| walking$/.test(t) ? 'walk' : / driving$/.test(t) ? 'drive' : '')
      const mode = MODE[said] || MODE[{ walking: 'walk', driving: 'drive', cycling: 'cycle' }[said]] || ''
      return [{ name: 'get_directions', args: { destination: asSaid(raw, dest), ...(mode ? { mode } : {}) } }]
    }
  }
  if (has('read_calendar')) {
    for (const re of CALENDAR) {
      const m = re.exec(t)
      if (m) return [{ name: 'read_calendar', args: { when: m.groups?.when || '' } }]
    }
  }
  if (has('wallet_balance') && WALLET.test(t)) return [{ name: 'wallet_balance', args: {} }]
  return null
}

// A plain calendar entry: a title, a day and a clock time, nothing else ("Put a dentist appointment
// tomorrow at 3 pm in my calendar", "Add Dentist to my calendar tomorrow at 3 pm"). It still stops at
// the card: create_event shows the event, the user says yes. Anyone named ("lunch with Luca"), no
// clock time, or anything more goes to the model, which asks or invites.
const DAY = `(?:(?:on |this |next )?(?:today|tomorrow|tmrw|${WEEKDAYS.join('|')}))`
const CLOCK = '(?:at )?\\d{1,2}(?:[ h]\\d{2})?(?: ?(?:am|pm|h))?' // clean() made 10:30 "10 30"
const AT = `(?<when>${DAY} ${CLOCK}|${CLOCK} ${DAY})`
const TITLE = "(?<title>[a-z][a-z0-9 '&-]{1,40}?)"
const CAL = '(?:in|on|to|into) my (?:calendar|agenda|schedule)'
const CREATE = [
  new RegExp(`^(?:put|add|schedule|book|create|set up|make|plan)(?: an?| my)? ${TITLE}(?: (?:on|for))? ${AT}(?: ${CAL})?$`),
  new RegExp(`^(?:put|add|schedule|book)(?: an?| my)? ${TITLE} ${CAL}(?: (?:on|for))? ${AT}$`)
]
const NOT_TITLE = /\b(with|and|invite|inviting|me|him|her|them|someone|reminder|alarm|timer|calendar|agenda|schedule)\b|^(it|that|this|one|something|an? event)$/

/** create_event for a plain calendar entry (English), or null. The tool shows a card to confirm. */
export function directAction (text, { tools = [], off = [] } = {}) {
  if (offHas(off, 'event-create')) return sendCalls(text, { tools, off })
  const ev = createCalls(text, { tools })
  return ev ? tag('event-create', ev) : sendCalls(text, { tools, off })
}
function createCalls (text, { tools }) {
  if (!tools.includes('create_event')) return null
  const raw = String(text || '')
  if (!raw.trim() || raw.length > 120) return null
  const t = clean(raw)
  if (/\b(then|also|but|or|send|text|tell|email|call|move|cancel|change|delete)\b/.test(t)) return null
  for (const re of CREATE) {
    const m = re.exec(t)
    if (!m) continue
    const title = m.groups.title.trim()
    if (NOT_TITLE.test(title) || /\d/.test(title) || title.split(' ').length > 6) continue
    const said = asSaid(raw, title)
    const when = m.groups.when.replace(/\b(\d{1,2}) (\d{2})\b/, '$1:$2')
    return [{ name: 'create_event', args: { title: said.charAt(0).toUpperCase() + said.slice(1), when } }]
  }
  return null
}

// Booking a time with a friend after asking when they are free: "Book 5 pm with Alex and send him an
// invite", "ok 5 pm, send Alex an invitation". The day is the one just asked about (ctx.lastDay); the
// friend is named or the one this conversation is about. create_event asks the friend's Jarvis for an
// email if the contacts have none (the friend taps Share), and stops at the card as always.
const BOOK = /^(?:ok(?:ay)?|yes|great|perfect|good)?,? ?(?:let'?s (?:do|say|go for) |(?:book|take|schedule|go for|put) )?(?:it at |at )?(?<time>\d{1,2}(?::\d{2}| \d{2})? ?(?:am|pm))(?: (?:works|then|it is|is good))?(?: with (?<name>[a-z][a-z.'-]*(?: (?!and\b|then\b)[a-z][a-z.'-]*)?))?,? (?:and |then )?(?:send (?<who>him|her|them|[a-z][a-z.'-]*) an? invit(?:e|ation)|invite (?<who2>him|her|them|[a-z][a-z.'-]*))$/
export function friendBooking (text, { tools = [], friends = [], lastFriend = null, lastDay = null, off = [] } = {}) {
  if (!tools.includes('create_event') || !friends.length || offHas(off, 'friend-booking')) return null
  const raw = String(text || '')
  if (!raw.trim() || raw.length > 120) return null
  const m = BOOK.exec(clean(raw))
  if (!m) return null
  const named = [m.groups.name, m.groups.who, m.groups.who2].filter((x) => x && !PRONOUN.test(x))
  const pick = named.length ? friends.find((f) => named.some((n) => String(f).toLowerCase() === n)) : (lastFriend && friends.includes(lastFriend) ? lastFriend : null)
  if (!pick || !lastDay) return null
  const time = m.groups.time.replace(/^(\d{1,2}) (\d{2})/, '$1:$2')
  return tag('friend-booking', [{ name: 'create_event', args: { title: `Meet ${pick}`, when: `${lastDay} at ${time}`, people: [pick] } }])
}

// Texts (Android): what came in, from someone, the latest one. Said by code like an email (who, when,
// a short cleaned text), the messages on their card. Anything to reply, forward or act on, or with an
// email word, goes elsewhere.
const TEXTW = '(?:texts?|messages?|sms|whatsapps?|whatsapp messages?)'
const TIMEW = '(?: (?:today|this morning|this afternoon|this evening|tonight|yesterday|recently|lately))?'
const TEXTS_NEW = [
  new RegExp(`^(?:(?:do i have|have i got|did i get|are there|is there|got) )?any (?:new |unread )?${TEXTW}${TIMEW}$`),
  new RegExp(`^(?:any|anything) new on whatsapp$`),
  new RegExp(`^who (?:texted|messaged|whatsapped|wrote to) me${TIMEW}$`)
]
const TEXTS_LATEST = [
  new RegExp(`^(?:read me |show me |show |what(?:'s| is| s|s) |what was )?my (?:last|latest|newest|most recent) ${TEXTW}$`)
]
const TEXTS_FROM = [
  new RegExp(`^did ${NAME} (?:text|message|whatsapp|write to) me(?: back)?(?: yet)?$`),
  new RegExp(`^what did ${NAME} (?:write|text|message)(?: me)?(?: on whatsapp)?$`),
  new RegExp(`^(?:has|have) ${NAME} (?:texted me|messaged me|written|sent me anything|replied)(?: back)?(?: on whatsapp)?(?: yet)?$`),
  new RegExp(`^(?:any|are there any|do i have any|did i get any|got any) (?:new )?${TEXTW} from ${NAME}$`)
]
/** read_messages for a plain look-up of texts (English, Android), or null. */
export function textsCalls (text, { tools = [], off = [] } = {}) {
  if (!tools.includes('read_messages') || offHas(off, 'texts-read')) return null
  const raw = String(text || '')
  if (!raw.trim() || raw.length > 120) return null
  const t = clean(raw)
  if (!t || SAYS_MAIL.test(t) || /\b(and|then|also|but|reply|answer|forward|send|tell|delete|summari[sz]e|summary)\b/.test(t)) return null
  for (const re of TEXTS_FROM) {
    const m = re.exec(t)
    if (m) return okWho(m.groups.name) ? tag('texts-read', [{ name: 'read_messages', args: { contact: asSaid(raw, m.groups.name) } }]) : null
  }
  if (TEXTS_NEW.some((re) => re.test(t))) return tag('texts-read', [{ name: 'read_messages', args: /\b(new|unread)\b/.test(t) ? { unread_only: true } : {} }])
  if (TEXTS_LATEST.some((re) => re.test(t))) return tag('texts-read', [{ name: 'read_messages', args: {} }])
  return null
}

// Sending a text in the user's own words: "Text Alex: on my way", "Tell Luca I'm running late", "let
// mom know I got home". Ends on the card, as always. Not routed: no message ("Text Sarah"), a
// negation, "tell me", a question, or words that speak of the person (he, she, him, her...): those
// must be turned into "you", the writer's job.
const SEND_RE = [
  /^(?<verb>text|message|sms|whatsapp)\s+(?<name>[\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,2}?)\s*(?::|\s+that|\s+saying)\s+(?<msg>.+)$/iu,
  /^send\s+(?<name>[\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,2}?)\s+an?\s+(?<verb>text|message|sms|whatsapp)(?:\s+message)?\s*(?::|\s+that|\s+saying)\s+(?<msg>.+)$/iu,
  /^(?<verb>tell)\s+(?<name>[\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,2}?)\s*(?::|\s+that)?\s+(?<msg>(?:i|i'm|i’m|we|we're|the|it's|its|my|our|dinner|lunch|see|thanks|thank|happy|good|running|call|meet|yes|no|ok|okay)\b.+)$/iu,
  /^let\s+(?<name>[\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,2}?)\s+know\s+(?:that\s+)?(?<msg>.+)$/iu
]
const ABOUT_THEM = /\b(he|she|him|her|his|hers|they|them|their|theirs|he's|she's|they're|himself|herself)\b/i
const NOT_SEND = /^(?:please\s+)?(?:don'?t|do not|never|what|how|should|can|could|would|why|when|who|tell me|let me)\b/i
/** send_message for a plain text in the user's own words (English), or null. The tool shows the card. */
export function sendCalls (text, { tools = [], off = [] } = {}) {
  if (!tools.includes('send_message') || offHas(off, 'text-send')) return null
  const raw = String(text || '').trim().replace(/^(?:hey |ok |okay )?jarvis,?\s+/i, '').replace(/^please,?\s+/i, '')
  if (!raw || raw.length > 200 || NOT_SEND.test(raw)) return null
  for (const re of SEND_RE) {
    const m = re.exec(raw)
    if (!m) continue
    // "Message Alex on WhatsApp that ...": the app is not part of the name.
    const viaWa = /\s+(?:on|via|over)\s+whatsapp$/i.test(m.groups.name)
    const name = m.groups.name.replace(/\s+(?:on|via|over)\s+whatsapp$/i, '').trim(); const msg = m.groups.msg.trim().replace(/[.]+$/, '')
    const low = name.toLowerCase()
    if (!okName(low) || /^(me|us|you|him|her|them|everyone|someone)$/.test(low) || PRONOUN.test(low) || /\b(to|that|about|i|we|you|in|at|for|with|on)\b/.test(low.replace(/\s+(?:on|via|over)\s+whatsapp$/, ''))) return null
    if (!msg || msg.length < 2 || ABOUT_THEM.test(msg) || /\?$/.test(msg) || /\b(and then|then|also send|and send|and email)\b/i.test(msg)) return null
    const app = viaWa || /whatsapp/i.test(m.groups.verb) ? { app: 'whatsapp' } : {}
    return tag('text-send', [{ name: 'send_message', args: { contact: name, text: msg, ...app } }])
  }
  return null
}

// Look-ups whose answer must be written from what was found: the web, the screen, a mail to summarise.
// Our code runs the tool (the model's first step is skipped), then one model step writes the answer
// with no tool run (the turn is untrusted; links and addresses are cleaned from what is said).
const SEARCH_RE = [
  /^(?:search the web|search online|search google|search the internet|do a search|look online|search)(?: for)? (?<q>.{3,90})$/,
  /^(?:look up|google|search up) (?<q>.{3,90})$/,
  /^(?<q>who won (?:the )?.{3,90})$/,
  /^(?<q>(?:what time|when) (?:does|do|is) .{2,60} (?:open|close|closing|opening)(?: today| tomorrow| tonight| on [a-z]+)?)$/,
  /^(?<q>(?:is|are) .{2,60} open (?:now|today|right now|tonight|tomorrow))$/
]
const NOT_SEARCH = /\b(my|me|i|email|emails|mail|inbox|text|texts|message|messages|calendar|contact|contacts|screen|wallet|balance|photo|it|they|them|there|that place|this place|maps?|directions?|route|how to get to|way to|weather|forecast|temperature)\b|'s (?:phone|number|address|email|birthday|mobile)\b/
const SCREEN_RE = [
  /^what(?:'s| is| s|s) on (?:my|the|this) screen(?: right now| now)?$/,
  /^what am i looking at(?: right now| now)?$/,
  /^(?:read|summari[sz]e|explain|sum up)(?: me)? (?:this|the|my) (?:page|screen|article|post|text)(?: to me| for me)?$/,
  /^(?:read|summari[sz]e|explain|sum up)(?: me)? (?:the )?(?:article|page|post) i(?:'m| am| m) (?:reading|on|looking at)$/,
  /^(?:read|summari[sz]e) (?:what(?:'s| is| s)) on (?:my|the) screen$/
]
const MAILSUM_RE = [
  new RegExp(`^(?:summari[sz]e|sum up|give me (?:a )?(?:quick |short )?summary of|recap) (?:my |the )?(?:(?:last|latest|newest|recent) )?(?:(?:\\d+|two|three|four|five) )?(?:new |unread )?${MAILW}(?: from (?<who>today|${W}(?: ${W})?))?$`),
  new RegExp(`^(?:summari[sz]e|sum up|give me (?:a )?(?:quick |short )?summary of|recap) (?:today'?s|today s) ${MAILW}$`),
  new RegExp(`^read(?: me)? (?:the |my )?(?:(?:last|latest|newest) )?(?:email|e mail|mail)(?: from (?<who>${W}(?: ${W})?))?$`),
  new RegExp(`^what(?:'s| is| s|s) in (?:my|the) (?:latest|last|newest) (?:email|e mail|mail)$`)
]
/** A tool our code runs before one model step with no tools (web, screen, mail summary), or null. */
export function readCalls (text, { tools = [], off = [] } = {}) {
  const raw = String(text || '')
  if (!raw.trim() || raw.length > 120) return null
  const t = clean(raw)
  if (!t || /\b(and|then|also|but|send|text|tell|reply|forward|email him|email her|delete|save|book|add)\b/.test(t)) return null
  if (tools.includes('look_at_screen') && !offHas(off, 'screen-read') && SCREEN_RE.some((re) => re.test(t))) return tag('screen-read', [{ name: 'look_at_screen', args: {}, answer: true }])
  if (tools.includes('read_emails') && !offHas(off, 'mail-summary')) {
    for (const re of MAILSUM_RE) {
      const m = re.exec(t)
      if (!m) continue
      const who = m.groups?.who
      if (who && who !== 'today' && !okWho(who)) return null
      return tag('mail-summary', [{ name: 'read_emails', args: who && who !== 'today' ? { from: asSaid(raw, who) } : {}, answer: true }])
    }
  }
  if (tools.includes('web_search') && !offHas(off, 'web-search')) {
    for (const re of SEARCH_RE) {
      const m = re.exec(t)
      if (!m) continue
      const q = m.groups.q.trim().replace(/^for /, '')
      if (NOT_SEARCH.test(q) || /^(?:it|that|this|them|him|her|one|something|anything)$/.test(q) || q.length < 3) return null
      // "look up Sarah", "google Paul Chen": a name or two words is a contact or too little for the web.
      if (!/^(?:who won|what time|when|is|are) /.test(q) && q.split(' ').length < 3) return null
      return tag('web-search', [{ name: 'web_search', args: { query: asSaid(raw, q) }, answer: true }])
    }
  }
  return null
}
