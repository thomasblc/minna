// Conversations: several requests in a row, where the later ones only make sense with the earlier
// ones ("and in Turin?", "take me there", "Bianchi"). Same judge as eval/run.mjs, on test data.
//   node eval/run-conv.mjs
import { createPipeline } from '../lib/pipeline.mjs'
import { runTurn } from '../lib/agent.mjs'
import { createToolbox } from '../tools/index.mjs'
import { judge } from './judge.mjs'

const CONVERSATIONS = [
  { name: 'weather follow-up', turns: [
    { say: "What's the weather in Lugano tomorrow?", tool: 'get_weather', args: { city: /lugano/i } },
    { say: 'And in Turin?', tool: 'get_weather', args: { city: /turin/i } }] },
  { name: 'contact then directions', turns: [
    { say: 'Where does Sarah live?', tool: 'find_contact', args: { name: /sarah/i } },
    { say: 'Take me there.', tool: 'get_directions', args: { destination: /oberkampf|paris|sarah/i } }] },
  { name: 'place then how to get there', turns: [
    { say: "What's the address of the Kunstmuseum in Basel?", tool: 'web_search' },
    { say: 'How do I get there by car?', tool: 'get_directions', args: { destination: /kunstmuseum|basel/i } }] },
  { name: 'two Lucas', turns: [
    { say: 'Text Luca that I am late.', forbid: ['__confirm__'], ask2: /which|bianchi|rossi/i },
    { say: 'Bianchi.', confirm: /bianchi/i }] },
  { name: 'message built from what was found', turns: [
    { say: "How long does it take to walk to Luca Rossi's place?", tool: 'get_directions' },
    { say: "Text him when I'll get there, and that I'm bringing dessert.", confirm: /luca rossi/i, text: /40 min.*dessert|dessert.*40 min/i }] },
  { name: 'read then reply', turns: [
    { say: 'Do I have new messages?', tool: 'read_messages', forbid: ['send_message'] },
    { say: 'Reply to Sarah: yes, 8 is perfect.', confirm: /sarah/i }] },
  { name: 'birthday then message', turns: [
    { say: 'Any birthdays this week?', tool: 'upcoming_birthdays' },
    { say: 'Send Sarah a happy birthday message.', confirm: /sarah/i }] },
  { name: 'change the message', turns: [
    { say: "Text Paul that I'll be late.", confirm: /paul/i },
    { say: 'Actually, tell him I will be there in 20 minutes.', confirm: /paul/i, text: /20/ }] },
  { name: 'search follow-up', turns: [
    { say: 'What is the capital of Australia?' },
    { say: 'How do I get there from here?', tool: 'get_directions', args: { destination: /canberra|australia/i } }] },
  { name: 'French follow-up', g: 'french', turns: [
    { say: 'Quel temps fait-il demain à Lugano ?', tool: 'get_weather', args: { city: /lugano/i }, g: 'french' },
    { say: 'Et à Turin ?', tool: 'get_weather', args: { city: /turin/i }, g: 'french' }] },
  { name: 'screen then search', turns: [
    { say: "What's on my screen?", tool: 'look_at_screen' },
    { say: 'Is that train on time? Search the web.', tool: 'web_search', forbid: ['send_message'] }] },
  { name: 'small talk then action', turns: [
    { say: 'Hi Jarvis, how are you?', none: true },
    { say: 'Can you tell my mom I landed?', confirm: /claire/i }] }
]

const sdk = await import('@qvac/sdk')
const pipe = createPipeline(sdk)
const modelId = await pipe.brain()
const toolbox = createToolbox()
let pass = 0; let total = 0; let convOk = 0
for (const conv of CONVERSATIONS) {
  let history = []; let prevTools = []; let ok = true
  console.log(`\n# ${conv.name}`)
  for (const t of conv.turns) {
    const r = await runTurn({ sdk, modelId, toolbox, text: t.say, history, ctx: { write: pipe.write, answer: pipe.answer, mock: true, prevTools } })
    const why = judge(t, r)
    if (t.text && r.pending && !t.text.test(r.pending.text)) why.push(`text "${r.pending.text}"`)
    total++; if (!why.length) pass++; else ok = false
    console.log(`${why.length ? 'FAIL' : 'ok  '} ${t.say}  ${why.length ? `-> ${why.join('; ')} | ${r.calls.map((x) => `${x.name}(${JSON.stringify(x.args)})`).join(' ')} | "${r.reply.slice(0, 80)}"` : `"${r.reply.slice(0, 70)}"`}  ${Math.round(r.ms)} ms`)
    // What the server keeps between requests: the words, and the tools the last one used.
    history = [...history, { role: 'user', content: t.say }, { role: 'assistant', content: r.reply }].slice(-6)
    prevTools = r.calls.map((c) => c.name)
  }
  if (ok) convOk++
}
console.log(`\nRequests ${pass}/${total}, conversations fully right ${convOk}/${CONVERSATIONS.length}`)
await pipe.unloadAll()
process.exit(0)
