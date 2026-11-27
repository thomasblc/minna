// The tools BotPsy can call, each with the effect our code (not the model) uses to decide what happens:
// read = runs straight away; write = waits for the user's "yes" (send, pay, save, change).
// Fail closed: a tool without an effect, or a name not in this list, counts as write.
// eval/tool-effects.test.mjs fails if a tool has no effect.
// Pure data and pure functions: no I/O, so the same file works on the Mac, Android and iOS.

const fn = (name, description, properties = {}, required = []) => ({ type: 'function', name, description, parameters: { type: 'object', properties, required } })

export const TOOLS = {
  get_weather: {
    effect: 'read',
    def: fn('get_weather', "Get the weather forecast for a city. Leave city empty for the user's current location", {
      city: { type: 'string', description: 'City name, empty for where the user is' },
      date: { type: 'string', description: 'Date, YYYY-MM-DD. Empty for today' }
    })
  },
  // Phone only for now (SDXS on the Neural Engine): `device` keeps it out of the Mac's tool list.
  generate_image: {
    effect: 'read',
    device: 'phone',
    def: fn('generate_image', 'Make a picture from a description, on this device. Use it when the user asks to draw, create, generate or imagine an image', {
      prompt: { type: 'string', description: 'What the picture shows: a short visual description in English' }
    })
  },
  get_location: {
    effect: 'read',
    def: fn('get_location', "Get the user's current location: street, town and country")
  },
  find_contact: {
    effect: 'read',
    def: fn('find_contact', "Look up a person in the user's contacts: phone numbers, email, home address, birthday and age. Understands names, nicknames and relations such as mom, dad or my sister", {
      name: { type: 'string', description: 'Name, nickname or relation, as the user said it (for example "Sarah", "Luca Rossi", "mom")' }
    }, ['name'])
  },
  upcoming_birthdays: {
    effect: 'read',
    def: fn('upcoming_birthdays', "List the user's contacts whose birthday is in the next days", {
      days: { type: 'number', description: 'How many days ahead, 7 by default' }
    })
  },
  read_messages: {
    effect: 'read',
    def: fn('read_messages', "Read the user's latest messages (iMessage, SMS and WhatsApp), optionally only from one person or only unread ones", {
      contact: { type: 'string', description: 'Name of the person, optional' },
      unread_only: { type: 'boolean', description: 'Only messages not read yet' }
    })
  },
  send_message: {
    effect: 'write',
    def: fn('send_message', 'Send a text message to a contact. Only call when the user clearly asks to send, text, reply or tell someone something. The user confirms before it goes', {
      contact: { type: 'string', description: 'Name, nickname or relation of the person, as the user said it (for example "Sarah" or "mom")' },
      text: { type: 'string', description: 'The message as the user would write it. For "tell Sarah that I am late" it is "I am late"; for "tell my mom I landed" it is "I landed"; for "envoie un message à Sarah pour dire que j\'arrive" it is "J\'arrive"' },
      app: { type: 'string', enum: ['messages', 'whatsapp'], description: 'messages (iMessage or SMS, the default) or whatsapp' }
    }, ['contact', 'text'])
  },
  read_emails: {
    effect: 'read',
    def: fn('read_emails', "Read the user's latest emails: sender, subject and the start of the text. Optionally only from one person, only unread ones, or only those about something. With sent true, the emails the user sent (what did I send, did my email or invite go out)", {
      from: { type: 'string', description: 'Name or email address of the sender, optional' },
      sent: { type: 'boolean', description: 'The emails the user sent, not received' },
      to: { type: 'string', description: 'With sent: name or email address of the recipient, optional' },
      about: { type: 'string', description: 'A word or topic the email is about, optional' },
      unread_only: { type: 'boolean', description: 'Only emails not read yet' }
    })
  },
  send_email: {
    effect: 'write',
    def: fn('send_email', 'Write and send an email. Only call when the user clearly asks to email, write an email, or reply to an email. The user confirms before it goes', {
      to: { type: 'string', description: 'Name of the person, as the user said it, or an email address' },
      about: { type: 'string', description: 'What the email should say, in the user\'s words' },
      subject: { type: 'string', description: 'The subject, only if the user gave one' }
    }, ['to', 'about'])
  },
  get_directions: {
    effect: 'read',
    def: fn('get_directions', 'Travel time and route from where the user is, and open it in Google Maps. Use it for "how long to get to", "how far is", "take me to". Places are found by name, so call it directly with the place as the user said it ("train station", "nearest pharmacy", "the lake")', {
      destination: { type: 'string', description: "Place, address or business, as the user said it. For a person's home, call find_contact first and use the address" },
      from: { type: 'string', description: 'Only when the user names a starting point ("from the office", "from Limassol Marina"); otherwise leave it out' },
      mode: { type: 'string', enum: ['walking', 'driving', 'transit', 'bicycling'] }
    }, ['destination'])
  },
  web_search: {
    effect: 'read',
    def: fn('web_search', 'Search the web for news, facts, people, scores, opening hours or anything recent', {
      query: { type: 'string' }
    }, ['query'])
  },
  look_at_screen: {
    effect: 'read',
    def: fn('look_at_screen', "Take a picture of the user's screen right now and read it. Call it directly for any question about the screen, page, window or tab, including requests like summarise this or what is this", {
      question: { type: 'string', description: 'Optional: what the user wants to know' }
    })
  },
  ask_friend_availability: {
    effect: 'read',
    def: fn('ask_friend_availability', "Ask a friend's own Jarvis, directly and privately, whether the friend is free at a time. Use it for questions like: is Sarah free on Saturday evening", {
      friend: { type: 'string', description: 'The friend, as the user said it (for example "Sarah")' },
      when: { type: 'string', description: 'When, as the user said it (for example "Saturday evening")' }
    }, ['friend', 'when'])
  },
  friend_free_slots: {
    effect: 'read',
    def: fn('friend_free_slots', "Ask a friend's own Jarvis when the friend is free on a day: it answers with up to two free hours, times only. Use it for questions like: when is Sarah free tomorrow", {
      friend: { type: 'string', description: 'The friend, as the user said it (for example "Sarah")' },
      when: { type: 'string', description: 'The day, as the user said it (for example "tomorrow")' }
    }, ['friend'])
  },
  // Contacts and calendar. The model passes the user's
  // words; code reads the date (core/when.mjs), finds the event or contact, and every write waits
  // for "yes". `device: 'phone'` until the Mac adapter (native/pim.swift) exists.
  read_calendar: {
    effect: 'read',
    device: 'phone',
    def: fn('read_calendar', "Read the user's own calendar: what is on a day or a week, when an event is, whether they are free at a time, their next meeting. Use it for questions like: what's on tomorrow, am I free Friday at 3, when is my dentist", {
      when: { type: 'string', description: 'When, as the user said it (for example "tomorrow", "next week", "Friday at 3"). Empty for the next events' },
      about: { type: 'string', description: 'Optional words the event is about, as the user said them (for example "dentist", "Luca")' }
    })
  },
  create_event: {
    effect: 'write',
    device: 'phone',
    def: fn('create_event', "Put a new event in the user's calendar, and invite people by email if they are named. Use it for: book, schedule, put, add, plan a meeting or lunch. The user confirms before it is saved", {
      title: { type: 'string', description: 'Short title, for example "Lunch with Luca" or "Gym"' },
      when: { type: 'string', description: 'Day and time as the user said it, for example "Thursday at 12:30" or "Monday 7 to 8"' },
      duration_minutes: { type: 'number', description: 'Only if the user said how long' },
      place: { type: 'string', description: 'Where, only if the user said it' },
      people: { type: 'array', items: { type: 'string' }, description: 'Names of the people to invite, as the user said them' }
    }, ['title', 'when'])
  },
  change_event: {
    effect: 'write',
    device: 'phone',
    def: fn('change_event', "Move, rename, change the place of, or cancel an event already in the user's calendar. The user confirms before it changes", {
      event: { type: 'string', description: 'Which event, as the user said it, for example "my 3 pm", "the dentist", "tomorrow\'s call with Elena"' },
      new_when: { type: 'string', description: 'The new day and time, as the user said it, only to move it' },
      new_title: { type: 'string', description: 'Only to rename it' },
      new_place: { type: 'string', description: 'Only to change where it is' },
      cancel: { type: 'boolean', description: 'true to cancel (delete) the event' }
    }, ['event'])
  },
  // The user's own wallet on the phone (Tether's WDK, test network for now). Sending is an action:
  // a card to confirm, then the phone's fingerprint, face or screen lock opens the wallet to sign.
  wallet_balance: {
    effect: 'read',
    device: 'phone',
    def: fn('wallet_balance', "What is in the user's own wallet on this phone (test network): USD₮ balance and address", {})
  },
  send_crypto: {
    effect: 'write',
    device: 'phone',
    def: fn('send_crypto', "Send USD₮ (Tether Wallet tokens only) from the user's own wallet on this phone to a 0x address, a name@tether.me address or a friend with their own Jarvis (by name). The user confirms with their fingerprint before anything is sent", {
      to: { type: 'string', description: "The 0x address or name@tether.me address exactly as the user gave it, or the friend's name" },
      amount: { type: 'string', description: 'How much, exactly as the user said it' },
      asset: { type: 'string', description: 'USD₮ unless the user names another Tether token (USA₮, XAU₮, Bitcoin)' },
      network: { type: 'string', enum: ['ethereum', 'polygon'], description: 'Only if the user names one' }
    }, ['to', 'amount'])
  },
  save_contact: {
    effect: 'write',
    device: 'phone',
    def: fn('save_contact', "Add a new contact or change an existing one: a new number, email, address, birthday, nickname or company. The user confirms before it is saved", {
      name: { type: 'string', description: 'The person, as the user said it' },
      phone: { type: 'string', description: 'Phone number, as said' },
      email: { type: 'string', description: 'Email address' },
      address: { type: 'string', description: 'Postal address' },
      birthday: { type: 'string', description: 'Birthday as said, for example "4 March"' },
      nickname: { type: 'string', description: 'What the user wants to call them' },
      company: { type: 'string', description: 'Where they work' },
      replace: { type: 'boolean', description: 'true when the user says new or changed (the old number or email is replaced), false to add one more' }
    }, ['name'])
  },
  look_at_photo: {
    effect: 'read',
    def: fn('look_at_photo', 'Read and describe the photo the user just added. Call it directly for any question about the photo or picture', {
      question: { type: 'string', description: 'Optional: what the user wants to know' }
    })
  }
}

export const effectOf = (name) => (Object.hasOwn(TOOLS, name) && TOOLS[name].effect === 'read' ? 'read' : 'write')
// The agent's two paths: 'read' runs, 'act' becomes a card the user confirms.
export const tierOf = (name) => (effectOf(name) === 'read' ? 'read' : 'act')

// Which tools to show BotPsy for one request. Small models get worse as the list grows, so a
// request sees at most MAX tools: the ones its words point to, then the everyday ones.
const MAX = 6
// English and French (the two languages Jarvis speaks today). \b does not see accented letters, so
// French words are matched with a looser boundary.
/** @type {Array<[RegExp, string[]]>} */
const HINTS = [
  [/\b(weather|rain|raining|snow|sunny|umbrella|temperature|degrees|cold|hot|forecast|wind|jacket|coat)\b|m[ée]t[ée]o|pleut|pluie|neige|temps fait|parapluie|froid|chaud/i, ['get_weather']],
  [/\b(where am i|my location|where are we|this address|current location|what street|which town)\b|o[uù] suis|o[uù] je suis|ma position/i, ['get_location']],
  [/\b(e-?mails?|mails?|gmail|courriels?)\b/i, ['read_emails', 'send_email', 'find_contact']],
  [/\b(text|message|messages|sms|imessage|whatsapp|reply|write to|tell \w+|let \w+ know|send|unread|inbox|wrote|texted|written)\b|envoie|[ée]cris|r[ée]ponds|dis [àa]|texto|nouveaux messages/i, ['read_messages', 'send_message', 'find_contact']],
  [/\b(birthday|birthdays|born|turns \d+|turning|how old)\b|anniversaire/i, ['upcoming_birthdays', 'find_contact']],
  [/\b(number|phone|email|address|contact|contacts|lives|live at|place|house|home|mom|mum|mother|dad|father|sister|brother)\b|num[ée]ro|adresse|maman|papa|habite/i, ['find_contact']],
  [/\b(directions?|navigate|take me|bring me|get me to|drive|driving|walk to|bike|cycle|get to|how do i get|how do i walk|how long does it take|how long to|how far|travel time|commute|route|way to|maps|nearest|itinerar(?:y|ies)|get there|go there|how (?:do|can|should|could|would) (?:i|we) (?:go|get|reach)|how to (?:go|get|reach)|on foot|by foot|by car|by bike)\b|emm[eè]ne|itin[ée]raire|trajet|y aller|aller [àa]|comment aller|je vais (?:[àa]|au|aux|chez)|[àa] pied|en voiture|en v[ée]lo|la gare/i, ['get_directions', 'find_contact', 'get_location']],
  [/\b(screen|this page|this window|this tab|on my mac|i'm looking at|what's this|whats this)\b|[ée]cran|cette page/i, ['look_at_screen']],
  [/\b(photo|picture|image|pic)\b|cette photo|l'image/i, ['look_at_photo']],
  [/\b(calendar|agenda|schedule|scheduled|meeting|meetings|appointment|event|events|dentist|doctor|what'?s on|what is on|what do i have|do i have (?:anything|something)|anything (?:on|planned)|am i free|my next|book|plan|reschedule|move my|cancel my|cancel the)\b|calendrier|rendez-vous|r[ée]union|qu.?est-ce que j.?ai|j.?ai quoi|ai-je|qu.?est-ce qui est pr[ée]vu|suis-je libre|annule|d[ée]place|planifie/i, ['read_calendar', 'create_event', 'change_event', 'find_contact']],
  [/\b(save|add|new number|new email|new address|update|changed? (?:his|her|their)|contact card|from now on)\b|enregistre|ajoute|nouveau num[ée]ro|nouvelle adresse/i, ['save_contact', 'find_contact']],
  [/\b(free|available|availability|busy)\b|dispo|libre/i, ['ask_friend_availability', 'friend_free_slots', 'read_calendar']],
  [/\b(wallet|crypto|usdt|usd₮|tether|stablecoins?|testnet|sepolia|0x[0-9a-f]{6,})\b|@tether\.me|portefeuille|send \S+ (usdt|dollars?)/i, ['wallet_balance', 'send_crypto']],
  [/\b(who|what|when|search|look up|google|news|latest|score|won|price|open|close|closes|hours|how much|how many|is it true|president)\b|qui a|cherche|combien|prix/i, ['web_search']]
]
const EVERYDAY = ['web_search', 'get_weather', 'read_messages', 'send_message', 'find_contact', 'get_location']

/** Tool names for this request, most likely first. `previous` are the tools of the last turn (follow-ups). */
export function shortlist (text, previous = []) {
  const picked = []
  const add = (n) => { if (TOOLS[n] && !picked.includes(n) && picked.length < MAX) picked.push(n) }
  for (const [re, names] of HINTS) if (re.test(text)) names.forEach(add)
  previous.forEach(add)
  EVERYDAY.forEach(add)
  return picked
}

// Phones read the tool definitions on every launch and keep them in front of every request: 2,250
// tokens of them cost about 17 s at launch on the Seeker's CPU and slow every step's writing. The
// compact set says the same in fewer words (descriptions one line, parameters a few words); the Mac
// keeps the full set (its accuracy was tuned on it). '' drops a parameter's description.
const COMPACT = {
  get_weather: ['Weather forecast for a city; empty city = where the user is', { city: 'City, empty for here', date: 'YYYY-MM-DD, empty for today' }],
  get_location: ["The user's current street, town and country", {}],
  web_search: ['Search the web: news, facts, people, scores, hours, anything recent', {}],
  find_contact: ["A person in the user's contacts (name, nickname, mom, dad): phone, email, address, birthday", { name: 'As the user said it' }],
  upcoming_birthdays: ["Contacts' birthdays in the next days", { days: 'Days ahead, 7 by default' }],
  send_message: ['Send a text message (SMS or WhatsApp) when the user asks to send, text, reply or tell someone. The user confirms', { contact: 'Name or relation, as said', text: 'The message itself: "tell Sarah I am late" -> "I am late"', app: '' }],
  get_directions: ['Travel time and route from the user to a place, by its name ("nearest pharmacy", "the station")', { destination: 'Place as said', from: 'Only a start the user named', mode: '' }],
  generate_image: ['Draw or generate a picture on this device', { prompt: 'Short visual description in English' }],
  look_at_photo: ['Read and describe the photo the user just added', { question: 'Optional' }],
  look_at_screen: ['Read what is on the screen now (this page, window, summarise this)', { question: 'Optional' }],
  read_messages: ["The user's latest messages (SMS, WhatsApp), optionally from one person or unread", { contact: 'Optional', unread_only: '' }],
  read_emails: ["The user's latest emails, optionally from one sender, unread, or about a topic; sent true for the emails the user sent", { from: 'Optional', about: 'Optional', unread_only: '', sent: 'Emails the user sent', to: 'With sent: the recipient' }],
  send_email: ['Write and send an email when the user asks to email someone. The user confirms', { to: 'Name or email address', about: "What it says, in the user's words", subject: 'Only if given' }],
  ask_friend_availability: ["Ask a friend's own Jarvis whether the friend is free at a time", { friend: 'As said', when: 'As said' }],
  friend_free_slots: ["Ask a friend's own Jarvis when the friend is free on a day (free hours only)", { friend: 'As said', when: 'The day as said' }],
  read_calendar: ["The user's calendar: what is on, when an event is, free or busy at a time", { when: 'As said; empty = next events', about: 'Optional words' }],
  create_event: ['Add an event to the calendar (book, schedule, plan) and invite named people. The user confirms', { title: 'Short title', when: 'Day and time as said', duration_minutes: 'Only if said', place: 'Only if said', people: 'Names to invite' }],
  change_event: ['Move, rename, change the place of or cancel a calendar event. The user confirms', { event: 'Which one, as said', new_when: 'Only to move', new_title: 'Only to rename', new_place: 'Only to change the place', cancel: 'true to cancel' }],
  save_contact: ['Add or change a contact: number, email, address, birthday, nickname, company. The user confirms', { name: 'As said', phone: '', email: '', address: '', birthday: 'As said', nickname: '', company: '', replace: 'true if new or changed replaces the old' }],
  wallet_balance: ["USD₮ in the user's own wallet on this phone (test network)", {}],
  send_crypto: ['Send USD₮ to a 0x or name@tether.me address, or a friend by name. The user confirms with a fingerprint', { to: 'Address exactly as given, or the friend\'s name', amount: 'As said', asset: 'USD₮ unless another Tether token is named', network: 'Only if named' }]
}
function compactDef (n) {
  const d = TOOLS[n].def; const c = COMPACT[n]
  if (!c) return d
  const f = d.function || d
  const props = Object.fromEntries(Object.entries(f.parameters?.properties || {}).map(([k, v]) => {
    const { description, ...rest } = v
    const short = c[1][k] === undefined ? description : c[1][k]
    return [k, short ? { ...rest, description: short } : rest]
  }))
  const g = { ...f, description: c[0], parameters: { ...f.parameters, properties: props } }
  return d.function ? { ...d, function: g } : g
}
// The Sent mailbox only when the user's own words are about sending ("what did I send", "did it go
// out", "my sent emails"): a small model filled sent/to for "read my last email from Paul".
// The user is the one who sent ("what did I send", "did I reply to Paul", "my sent emails", "did my
// invite go out", "j'ai envoyé", "est partie"); "did Paul send me ..." is about the inbox.
export const asksSent = (heard) => /\bdid (?:i|we) (?:already |ever )?(?:send|email|e-mail|e mail|mail|write|reply|answer)\b|\b(?:i|we)\b[^.?!]{0,25}\b(?:sent|send|emailed|e-mailed|mailed|wrote|written|replied|answered)\b|\bmy (?:last |latest |recent )?(?:sent|outgoing)\b|\bsent (?:mail|mails|emails?|folder|box|items)\b|\boutbox\b|\b(?:go|gone|went) out\b|\bdid my (?:invite|invitation|email|e-mail|e mail|mail|reply|answer|message)\b[^.?!]{0,30}\b(?:go through|get sent|leave|get there)\b|\bdid (?:i|we) (?:already |ever )?get back to\b|j[' ]ai (?:envoy|écrit|ecrit|répondu|repondu)|\b(?:mes|les) (?:mails|e-mails|emails|courriels) envoy|\bparti(?:e|s|es)?\b/i.test(String(heard || ''))
export const defsFor = (names, compact = false) => names.map((n) => (compact ? compactDef(n) : TOOLS[n].def))

// Which tools a request needs is decided by a language model reading it (the writer, Qwen3.5),
// not by matching words: a list of words never covers every way of asking. BotPsy then sees only
// those tools and calls them; a 0.8B model shown all 13 at once picks worse (93% vs 98%).
export const ROUTER = [
  'You choose which tools a voice assistant needs for the user\'s latest request. The tools:',
  ...Object.values(TOOLS).filter((t) => !t.device).map((t) => `- ${t.def.name}: ${t.def.description.split(/\. |\.$/)[0]}`),
  '',
  'Reply with only the names of the tools the request needs, comma separated, in the order they would be used, at most 4.',
  'Reply none when no tool is needed: greetings, small talk, or general knowledge you can answer yourself.',
  'Read the request for what the user wants done, in any language and any wording. Use the conversation to understand short follow-ups ("and tomorrow?", "send it to him").',
  'A person from the user\'s life (a name, "my mom", "him") needs find_contact before anything about that person.',
  'Sending or sharing anything with someone (a message, the user\'s location, an arrival time) needs send_message or send_email, after the tools that find what to send.',
  'A route, a travel time or a place to go to needs get_directions; add get_location before it when the trip starts from where the user is.',
  'Facts that change (news, who holds a job now, prices, opening hours, scores) need web_search: your own knowledge may be out of date.',
  'Only what the request needs: no weather, location or search the user did not ask for.'
].join('\n')

/** Tool names from the router's reply, known names only, in order. */
export function parseRoute (reply) {
  const picked = []
  for (const w of String(reply || '').toLowerCase().match(/[a-z_]+/g) || []) if (TOOLS[w] && !picked.includes(w)) picked.push(w)
  return picked.slice(0, 4)
}

/** The tools the request's own words point to (no follow-ups, no everyday fill). */
export function hinted (text) {
  const out = new Set()
  for (const [re, names] of HINTS) if (re.test(text)) names.forEach((n) => out.add(n))
  return [...out]
}
