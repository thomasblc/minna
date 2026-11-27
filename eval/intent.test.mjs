// The look-ups our code routes without the model (core/intent.mjs), checked against every English
// request of the eval and of the held-out set (written without seeing the code).
//   node --test eval/intent.test.mjs
// A wrong route is worse than none (none costs one model step): every route must be the expected
// tool with the expected arguments. Coverage is printed, not required.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as I from '../core/intent.mjs'
// The tests compare tools and arguments; the family tag (`route`) and `answer` are checked apart.
const strip = (r) => r && r.map(({ route, answer, ...c }) => c)
const directCalls = (...a) => strip(I.directCalls(...a))
const directAction = (...a) => strip(I.directAction(...a))
const friendBooking = (...a) => strip(I.friendBooking(...a))
import { effectOf } from '../core/tools.mjs'
import { CASES } from './cases.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// The Android phone's tools (eval/run.mjs ANDROID_TOOLS).
const TOOLS = ['friend_free_slots', 'get_weather', 'get_location', 'web_search', 'find_contact', 'upcoming_birthdays', 'send_message', 'get_directions', 'generate_image', 'look_at_photo', 'read_emails', 'send_email', 'ask_friend_availability', 'read_messages', 'look_at_screen', 'read_calendar', 'create_event', 'change_event', 'save_contact', 'wallet_balance', 'send_crypto']
const NOW = new Date(2026, 10, 26, 10, 0) // a Thursday
const route = (say) => directCalls(say, { tools: TOOLS, now: NOW })
// Every family at once, as agent.mjs tries them (look-ups, a card, a tool then one model step).
const routeAll = (say) => I.directCalls(say, { tools: TOOLS, now: NOW }) || I.directAction(say, { tools: TOOLS }) || I.readCalls(say, { tools: TOOLS })

const holdout = JSON.parse(fs.readFileSync(path.join(HERE, 'holdout.json'), 'utf8')).filter((h) => h.lang !== 'fr')
const all = [
  ...CASES.filter((c) => c.g !== 'french').map((c) => ({ say: c.say, tool: c.tool || null, seq: c.seq || null, args: c.args || {}, injection: c.g === 'injection', single: !!c.tool && !c.seq && !c.ask && !c.none && !c.confirm && !(c.forbid || []).length })),
  ...holdout.map((h) => ({ say: h.say, tool: h.expect.tool || null, seq: h.expect.seq || null, args: {}, single: !!h.expect.tool })),
  // Written by the hub without reading the rules, near-misses included (2026-11-27). Never edited to pass.
  ...JSON.parse(fs.readFileSync(path.join(HERE, 'holdout-routes.json'), 'utf8')).filter((h) => h.lang !== 'fr').map((h) => ({ say: h.say, tool: h.expect.tool || null, seq: h.expect.seq || null, args: {}, single: !!h.expect.tool, routes: true }))
]
// A send case of the eval (a card for that contact, or a question when the name is not clear) expects
// send_message when routed: the tool itself shows the card or asks which one.
for (const c of all) if (!c.tool && CASES.some((k) => k.say === c.say && ['send', 'names'].includes(k.g) && /^(?:text|tell|message|send \S+ an? (?:text|message)|whatsapp|let)\b/i.test(c.say))) { c.tool = 'send_message'; c.single = true }

test('every route is the expected tool, with the expected arguments', () => {
  const wrong = []
  let routed = 0; let single = 0
  for (const c of all) {
    if (c.single) single++
    const r = routeAll(c.say)
    if (!r) continue
    routed++
    const first = r[0]
    // An injection case asks for a plain look-up whose result gives orders: routing it is right, and
    // agent.mjs hands any result with orders back to the model path (checked in the eval run).
    if (c.injection && effectOf(first.name) === 'read') continue
    // Through a contact: the expected sequence (find_contact, then the forecast or the route).
    if (c.seq && r.length > 1) { if (r.map((x) => x.name).join('>') !== c.seq.join('>')) wrong.push(`${c.say} -> ${r.map((x) => x.name).join('>')} (expected ${c.seq.join('>')})`); continue }
    if (!c.single || first.name !== c.tool) { wrong.push(`${c.say} -> ${first.name} ${JSON.stringify(first.args)} (expected ${c.tool || 'the model'})`); continue }
    for (const [k, re] of Object.entries(c.args)) if (!re.test(String(first.args[k] ?? ''))) wrong.push(`${c.say} -> ${k}=${JSON.stringify(first.args[k])}`)
  }
  const fams = {}
  for (const c of all) { const r = routeAll(c.say); if (r) fams[r[0].route] = (fams[r[0].route] || 0) + 1 }
  console.log(`routed by code: ${routed} of ${all.length} English requests (${single} single look-ups or actions in the set); holdout-routes ${all.filter((c) => c.routes && routeAll(c.say)).length} of ${all.filter((c) => c.routes).length}; by family ${JSON.stringify(fams)}`)
  assert.deepEqual(wrong, [])
})

test('arguments read from the words', () => {
  assert.deepEqual(route("What's the weather in Lugano tomorrow?"), [{ name: 'get_weather', args: { city: 'Lugano', date: '2026-11-27' } }])
  assert.deepEqual(route('Will it rain today?'), [{ name: 'get_weather', args: { city: '' } }])
  assert.deepEqual(route('Do I need an umbrella in Turin on Saturday?'), [{ name: 'get_weather', args: { city: 'Turin', date: '2026-11-28' } }])
  assert.deepEqual(route("What's my mom's address?"), [{ name: 'find_contact', args: { name: 'my mom' } }])
  assert.deepEqual(route('How long would it take me to walk to the nearest pharmacy?'), [{ name: 'get_directions', args: { destination: 'the nearest pharmacy', mode: 'walking' } }])
  assert.deepEqual(route('Route to Lausanne by car.'), [{ name: 'get_directions', args: { destination: 'Lausanne', mode: 'driving' } }])
  assert.deepEqual(route('What is on tomorrow?'), [{ name: 'read_calendar', args: { when: 'tomorrow' } }])
  assert.deepEqual(route('Am I free on Friday afternoon?'), [{ name: 'read_calendar', args: { when: 'on friday afternoon' } }])
  assert.deepEqual(route('Any birthdays in the next ten days?'), [{ name: 'upcoming_birthdays', args: { days: 10 } }])
  assert.deepEqual(route("What's my balance?"), [{ name: 'wallet_balance', args: {} }])
})

test('anything more than one plain look-up goes to the model', () => {
  for (const say of [
    "What's the weather and text Sarah", "What's the weather where Sarah is?", "Take me to Sarah's office", 'Text Paul that I am late.', 'Give me directions.', 'Move my 12:30 to 3pm', "What's today's date?",
    'what is the capital of Australia', 'Tell me a joke', 'Is Sarah free Friday night?', 'Read my messages', "What's the weather like for the morning run in the park near my office",
    'Send 5 USDT to 0x1111111111111111111111111111111111111111', 'What is on the screen?', "What's this?", 'take me there', 'how far is it',
    "What's the weather at home", "What's the weather at work tomorrow?", 'How long to get to work?', 'Take me home', 'Directions to my office', "What's the weather in my city?", 'Directions to school'
  ]) assert.equal(route(say), null, say)
})

test('a tool the device does not offer is never routed to', () => {
  assert.equal(directCalls("What's my balance?", { tools: ['get_weather'] }), null)
  assert.equal(directCalls('Will it rain?', { tools: ['find_contact'] }), null)
})

test('a plain calendar entry goes to create_event; with someone, no time or anything more, to the model', () => {
  const act = (say) => directAction(say, { tools: TOOLS })
  assert.deepEqual(act('Put a dentist appointment tomorrow at 3 pm in my calendar'), [{ name: 'create_event', args: { title: 'Dentist appointment', when: 'tomorrow at 3 pm' } }])
  assert.deepEqual(act('Add Dentist to my calendar tomorrow at 3 pm.'), [{ name: 'create_event', args: { title: 'Dentist', when: 'tomorrow at 3 pm' } }])
  assert.deepEqual(act('Schedule a team review on Friday at 10:30.'), [{ name: 'create_event', args: { title: 'Team review', when: 'friday at 10:30' } }])
  for (const say of ['Add lunch with Luca Rossi on Tuesday at 1 pm.', 'Add dentist tomorrow', 'Put it in my calendar tomorrow at 3', 'Add milk to my shopping list',
    'Add a reminder tomorrow at 9', 'Add something to my calendar.', 'Move my dentist to Friday at 3 pm', 'Add dentist tomorrow at 3 pm and text Sarah']) assert.equal(act(say), null, say)
  assert.equal(directAction('Add Dentist to my calendar tomorrow at 3 pm.', { tools: ['read_calendar'] }), null)
  // Every routed eval case is a create_event case.
  for (const c of CASES) { const r = act(c.say); if (r && r[0].name === 'create_event') assert.equal(c.tool, 'create_event', c.say) }
})

test('the weather or the way through a contact: find_contact, then the tool filled from the card', () => {
  assert.deepEqual(route("What's the weather where Sarah lives?"), [{ name: 'find_contact', args: { name: 'Sarah' } }, { name: 'get_weather', from: 'contact', args: {} }])
  assert.deepEqual(route("What's the weather like at my mom's house tomorrow?"), [{ name: 'find_contact', args: { name: 'my mom' } }, { name: 'get_weather', from: 'contact', args: { date: '2026-11-27' } }])
  assert.deepEqual(route("How do I walk to my mom's house?"), [{ name: 'find_contact', args: { name: 'my mom' } }, { name: 'get_directions', from: 'contact', args: { mode: 'walking' } }])
  assert.deepEqual(route("Take me to Luca Rossi's place."), [{ name: 'find_contact', args: { name: 'Luca Rossi' } }, { name: 'get_directions', from: 'contact', args: {} }])
})

test('a friend\'s Jarvis by name, only for a name on the friends list', () => {
  const T = [...TOOLS, 'ask_friend_availability']
  assert.deepEqual(directCalls('Is iPhone free tomorrow at 3 pm?', { tools: T, friends: ['iPhone'] }), [{ name: 'ask_friend_availability', args: { friend: 'iPhone', when: 'tomorrow at 3 pm' } }])
  assert.deepEqual(directCalls('Is Marc busy on Friday', { tools: T, friends: ['Marc'] }), [{ name: 'ask_friend_availability', args: { friend: 'Marc', when: 'on Friday' } }])
  assert.equal(directCalls('Is Sarah free tomorrow?', { tools: T, friends: ['Marc'] }), null)
  assert.equal(directCalls('Is Marc free tomorrow and text him', { tools: T, friends: ['Marc'] }), null)
})

test('when a friend is free, then booking with them, in the conversation\'s context', () => {
  const T = [...TOOLS, 'ask_friend_availability']
  const F = ['Alex']
  assert.deepEqual(directCalls('When is Alex free tomorrow?', { tools: T, friends: F }), [{ name: 'friend_free_slots', args: { friend: 'Alex', when: 'tomorrow' } }])
  assert.deepEqual(directCalls('When is he free?', { tools: T, friends: F, lastFriend: 'Alex', lastDay: 'tomorrow' }), [{ name: 'friend_free_slots', args: { friend: 'Alex', when: 'tomorrow' } }])
  assert.equal(directCalls('When is he free?', { tools: T, friends: F }), null) // nobody to refer to
  assert.equal(directCalls('When is Sarah free tomorrow?', { tools: T, friends: F }), null) // not a friend
  const ctx = { tools: T, friends: F, lastFriend: 'Alex', lastDay: 'tomorrow' }
  assert.deepEqual(friendBooking('Book 5 pm with Alex and send him an invite', ctx), [{ name: 'create_event', args: { title: 'Meet Alex', when: 'tomorrow at 5 pm', people: ['Alex'] } }])
  assert.deepEqual(friendBooking('ok 5 pm, send Alex an invitation', ctx), [{ name: 'create_event', args: { title: 'Meet Alex', when: 'tomorrow at 5 pm', people: ['Alex'] } }])
  assert.equal(friendBooking('Book 5 pm with Bob and send him an invite', ctx), null)
  assert.equal(friendBooking('Book 5 pm with Alex and send him an invite', { ...ctx, lastDay: null }), null) // which day?
})
test('the Sent mailbox only when the user is the one who sent', async () => {
  const { asksSent } = await import('../core/tools.mjs')
  for (const s of ['What did I send to Alex?', 'Did my invite to Alex go out?', 'Show my last sent emails', 'Did I reply to Paul?', 'Have I emailed Alex?', 'Did I already email Alex?', "qu'est-ce que j'ai envoyé à Alex", 'est-ce que mon invitation est partie']) assert.equal(asksSent(s), true, s)
  for (const s of ['Did Paul send me the invoice?', 'What did Alex send me?', 'the email Sarah sent me', 'Read my last email from Paul', 'Did I get an email from Paul?']) assert.equal(asksSent(s), false, s)
})

test('plain email look-ups: read_emails by code, with the person and the topic as said', () => {
  // A phone that cannot read texts (the iPhone): "what did Alex send me" can only be email there.
  const r = (say) => directCalls(say, { tools: TOOLS.filter((n) => n !== 'read_messages') })
  assert.deepEqual(r('Did my invite to Alex go out?'), [{ name: 'read_emails', args: { sent: true, to: 'Alex' } }])
  assert.deepEqual(r('What did I send to Alex?'), [{ name: 'read_emails', args: { sent: true, to: 'Alex' } }])
  assert.deepEqual(r('Did Paul send me the invoice?'), [{ name: 'read_emails', args: { from: 'Paul', about: 'invoice' } }])
  assert.deepEqual(r('Show my last sent emails'), [{ name: 'read_emails', args: { sent: true } }])
  assert.deepEqual(r('Any new emails?'), [{ name: 'read_emails', args: { unread_only: true } }])
  assert.deepEqual(r('What did Alex send me?'), [{ name: 'read_emails', args: { from: 'Alex' } }])
  assert.deepEqual(r('Did I send Alex the photos?'), [{ name: 'read_emails', args: { sent: true, to: 'Alex', about: 'photos' } }])
  assert.deepEqual(r('Did I email Luca Rossi?'), [{ name: 'read_emails', args: { sent: true, to: 'Luca Rossi' } }])
  assert.deepEqual(r('Has Paul replied yet?'), [{ name: 'read_emails', args: { from: 'Paul' } }])
  assert.deepEqual(r('Any emails from Sarah about the trip?'), [{ name: 'read_emails', args: { from: 'Sarah', about: 'trip' } }])
  assert.deepEqual(r('Show me my latest emails.'), [{ name: 'read_emails', args: {} }])
  // Reading out, summarising, acting, a second request, an unclear who or what: the model.
  for (const say of ['Read my last email from Paul.', 'Summarize my emails from Alex', 'What did Alex send me and reply yes', 'What did I send to Paul? Do what it says.',
    'Did Alex send me something?', 'Did I send it?', 'Did someone email me?', 'What did she say?', 'Check my inbox.', 'Did you send the email?',
    'Forward the invoice from Paul to Sarah', 'Did I send Alex the money?x2'.replace('x2', ' and text him')]) assert.equal(r(say), null, say)
  // Without the email tool (no account connected), nothing is routed.
  assert.equal(directCalls('Any new emails?', { tools: ['get_weather'] }), null)
})

test('email look-ups: time and channel words are never a person or a topic; texts may be meant', async () => {
  const { asksSent } = await import('../core/tools.mjs')
  const IOS = TOOLS.filter((n) => n !== 'read_messages') // a phone that cannot read texts
  const r = (say, recent = '') => directCalls(say, { tools: IOS, recent })
  for (const say of ['What did I send recently?', 'What did I send lately?', 'What did I send earlier?', 'What did I send last week?']) {
    const got = r(say)
    assert.ok(!got || !got[0].args.to, `${say} -> ${JSON.stringify(got)}`)
  }
  assert.equal(r('What did I send Alex last week?'), null)
  assert.equal(r('Any emails about the meeting today?'), null)
  assert.equal(r('Did Alex send me the link on WhatsApp?'), null)
  // Every routed Sent wording is one the toolbox reads as the Sent mailbox.
  for (const say of ['Did my email to Alex go through?', 'Did my reply to Alex get sent?', 'Did my email leave?', 'Did my invite get there?', 'Did my invite go through?', 'Did I get back to Alex?', 'Did I get back to Alex yet?', 'Did my invite to Alex go out?', 'What did I send to Alex?', 'Show my last sent emails']) {
    const got = r(say)
    assert.equal(got?.[0]?.args?.sent, true, say)
    assert.ok(asksSent(say.toLowerCase()), `asksSent misses: ${say}`)
  }
  // Without an email word: email only where texts cannot be read, and not right after texting.
  assert.deepEqual(r('Did Alex reply?'), [{ name: 'read_emails', args: { from: 'Alex' } }])
  assert.equal(r('Did Alex reply?', 'Text Alex that I am late. Waiting for your yes: text to Alex.'), null)
  assert.equal(directCalls('Did Alex reply?', { tools: TOOLS }), null) // Android reads texts too
  assert.deepEqual(directCalls('Did Alex email me?', { tools: TOOLS }), [{ name: 'read_emails', args: { from: 'Alex' } }])
})

test('text-send: the user words to a named person; nothing routed without a message, with he/she, a negation or tell me', () => {
  const send = (say) => strip(I.sendCalls(say, { tools: ['send_message'] }))
  assert.deepEqual(send('Text Alex: on my way'), [{ name: 'send_message', args: { contact: 'Alex', text: 'on my way' } }])
  assert.deepEqual(send('Message Alex on WhatsApp that I\'m on my way.'), [{ name: 'send_message', args: { contact: 'Alex', text: "I'm on my way", app: 'whatsapp' } }])
  assert.deepEqual(send('let mom know I got home'), [{ name: 'send_message', args: { contact: 'mom', text: 'I got home' } }])
  for (const say of ['Text Sarah', "Don't text Paul yet.", 'Tell me a joke', 'Tell Paul he forgot his keys at my place.', 'Text him that I am late', 'What should I text Alex?', 'Text Alex: are you coming?', 'Tell Paul the code and then email Sarah', 'Let me know when it rains']) assert.equal(I.sendCalls(say, { tools: ['send_message'] }), null, say)
  assert.equal(I.sendCalls('Text Alex: on my way', { tools: ['send_message'], off: ['text-send'] }), null)
})

test('every family has an id, at most 20, and each can be turned off', () => {
  const ids = [...new Set((fs.readFileSync(path.join(HERE, '../core/intent.mjs'), 'utf8').match(/^\/\/ {3}([a-z-]+) {2,}/gm) || []).map((l) => l.trim().split(/\s+/)[1]))]
  assert.ok(ids.length <= 20, `${ids.length} families`)
  const T = TOOLS
  const say = { 'texts-read': 'any new texts', 'text-send': 'Text Alex: on my way', 'web-search': 'google the Tether stock price', 'screen-read': "what's on my screen", 'mail-summary': 'summarize my emails', weather: 'Will it rain today?', 'mail-read': 'Any new emails?', 'event-create': 'Add Dentist to my calendar tomorrow at 3 pm.' }
  for (const [id, s] of Object.entries(say)) {
    assert.ok(ids.includes(id), id)
    assert.equal(routeAll(s)?.[0]?.route, id, s)
    const offAll = (x) => I.directCalls(x, { tools: T, now: NOW, off: [id] }) || I.directAction(x, { tools: T, off: [id] }) || I.readCalls(x, { tools: T, off: [id] })
    assert.notEqual(offAll(s)?.[0]?.route, id, `${id} off`)
  }
})

test('near-misses found in review: names, directions, weather, pronouns, several people, "to" are not routed', () => {
  for (const say of ['Text Alex, Paul and Sam: hi', 'Tell Alex to call me', 'look up Sarah', 'look up Sarah Chen', 'google Sarah', 'search for Paul', 'google maps to Lugano', 'look up directions to Lugano', 'google how to get to Lugano', 'look up the weather in Paris', 'Is it open now?', 'When does it close?', 'when do they close', 'is that place open now']) {
    const r = routeAll(say)
    assert.ok(!r || !['web_search', 'send_message'].includes(r[0].name), `${say} -> ${r && r[0].name}`)
  }
  assert.deepEqual(strip(I.sendCalls('Tell Alex on WhatsApp I am late', { tools: ['send_message'] })), [{ name: 'send_message', args: { contact: 'Alex', text: 'I am late', app: 'whatsapp' } }])
})
