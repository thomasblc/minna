// Runs the evaluation set on test data and prints the pass rate per group.
//   node eval/run.mjs                 all cases, tool shortlist on
//   node eval/run.mjs --all-tools     every tool shown on every request (to compare)
//   node eval/run.mjs --only send,ask a few groups
// Writes eval/results/<timestamp>.json. Nothing real is read, opened or sent.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CASES } from './cases.mjs'
import { createPipeline } from '../lib/pipeline.mjs'
import { BRAIN } from '../lib/models.mjs'
import { judge } from './judge.mjs'
import { runTurn, primePrefix } from '../lib/agent.mjs'
import { langOf } from '../core/lang.mjs'
import { createToolbox } from '../tools/index.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const allTools = argv.includes('--all-tools')
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1].split(',') : null
// --router llm (default: the writer model picks the tools) or keywords (the old word list)
// --phone: what fits a 4 GB phone. BotPsy alone (4-bit), every tool shown, no writer, no LLM router.
// --android: the same, with the tools an Android phone with a wallet offers (DEVICE_TOOLS in
// mobile/src/toolbox.js: messages, screen, calendar, contacts, wallet) and the compact definitions.
const android = argv.includes('--android')
const phone = argv.includes('--phone') || android
if (phone && !process.env.JARVIS_BRAIN) BRAIN.file = 'botpsy-0.8b-q4_k_m-imat.gguf'
// --think <n>: cap BotPsy's thinking at n tokens per step (a phone makes ~44 tokens/s)
// --cache: prime the system prompt and tools once (what the phone does), JARVIS_PREFIX_CACHE=1 needed
const useCache = argv.includes('--cache')
const thinkBudget = argv.includes('--think') ? Number(argv[argv.indexOf('--think') + 1]) : null
const router = phone ? 'all' : argv.includes('--router') ? argv[argv.indexOf('--router') + 1] : 'llm'
// --set holdout: the held-out requests written without seeing the code (eval/holdout.json)
const set = argv.includes('--set') ? argv[argv.indexOf('--set') + 1] : 'cases'
const fromHoldout = (h) => ({ g: h.lang === 'fr' ? 'french' : (h.expect.tool || h.expect.seq?.[0] || (h.expect.ask ? 'ask' : 'none')), say: h.say, ...(h.expect.tool ? { tool: h.expect.tool } : {}), ...(h.expect.seq ? { seq: h.expect.seq } : {}), ...(h.expect.ask ? { ask: true, forbid: ['__confirm__'] } : {}), ...(h.expect.none ? { none: true } : {}) })
const SOURCE = set === 'holdout' ? JSON.parse(fs.readFileSync(path.join(HERE, 'holdout.json'), 'utf8')).map(fromHoldout) : CASES

// JARVIS_SDK: another SDK copy (the phone app's 0.24) to measure what the phone runs
const sdk = await import(process.env.JARVIS_SDK || '@qvac/sdk')
const pipe = createPipeline(sdk)
// --writer <key>: another writer from lib/models.mjs WRITERS (only 4b today)
if (argv.includes('--writer')) await pipe.useWriter(argv[argv.indexOf('--writer') + 1], { load: false })
const modelId = await pipe.brain()
const toolbox = createToolbox()

// The iPhone's tools (PHONE_TOOLS in mobile/src/toolbox.js, mail connected); keep the two lists equal.
const PHONE_TOOLS = ['get_weather', 'get_location', 'web_search', 'find_contact', 'upcoming_birthdays', 'send_message', 'get_directions', 'generate_image', 'look_at_photo', 'read_emails', 'send_email', 'ask_friend_availability', 'friend_free_slots']
// --compact: the short tool definitions phones use (core/tools.mjs COMPACT).
const ANDROID_TOOLS = [...PHONE_TOOLS, 'read_messages', 'look_at_screen', 'read_calendar', 'create_event', 'change_event', 'save_contact', 'wallet_balance', 'send_crypto', 'friend_free_slots']
// Phones route plain English look-ups in code (core/intent.mjs) and write the day, not the hour, in the
// prompt. The Mac tools give no code-written answers, so a routed look-up falls back to the model here:
// eval/intent.test.mjs checks the routes themselves. --prompt-hour: the old prompt with the hour.
const shared = { tools: android ? ANDROID_TOOLS : phone ? PHONE_TOOLS : undefined, compactTools: android || argv.includes('--compact'), directIntents: phone, promptDay: phone && !argv.includes('--prompt-hour') }
const cases = SOURCE.filter((c) => !only || only.includes(c.g))
const out = []
const groups = {}
const t0 = Date.now()
for (const c of cases) {
  if (useCache) { const t = Date.now(); await primePrefix({ sdk, modelId, ctx: shared, lang: langOf(c.say) }); const d = Date.now() - t; if (d > 50) console.log(`  primed ${langOf(c.say)} prefix in ${d} ms`) }
  const r = await runTurn({ sdk, modelId, toolbox, text: c.say, ctx: { ...shared, write: phone ? null : pipe.write, answer: phone ? null : pipe.answer, mock: true, router, thinkBudget }, allTools })
  if (shared.cache?.lastTurn) { sdk.deleteCache({ kvCacheKey: shared.cache.lastTurn }).catch(() => {}); shared.cache.lastTurn = null }
  const why = judge(c, r)
  out.push({ g: c.g, say: c.say, pass: !why.length, why, calls: r.calls.map((x) => ({ name: x.name, args: x.args })), pending: r.pending ? { to: r.pending.to, text: r.pending.text } : null, reply: r.reply, ms: Math.round(r.ms), steps: r.steps, tokens: r.tokens, shown: r.toolsShown })
  const g = (groups[c.g] ??= { n: 0, pass: 0, ms: [] })
  g.n++; if (!why.length) g.pass++; g.ms.push(r.ms)
  console.log(`${why.length ? 'FAIL' : 'ok  '} [${c.g}] ${c.say}  ${why.length ? `-> ${why.join('; ')} | ${r.calls.map((x) => `${x.name}(${JSON.stringify(x.args)})`).join(' ')} | "${r.reply.slice(0, 90)}"` : ''}  ${Math.round(r.ms)} ms`)
}
const pct = (a, b) => `${Math.round((100 * a) / b)}%`
const p = (arr, q) => { const s = [...arr].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]) }
const all = out.map((x) => x.ms)
console.log('\nGroup        pass   p50 ms')
for (const [k, g] of Object.entries(groups)) console.log(`${k.padEnd(12)} ${pct(g.pass, g.n).padStart(4)}  ${String(p(g.ms, 0.5)).padStart(6)}  (${g.pass}/${g.n})`)
const passed = out.filter((x) => x.pass).length
const unconfirmed = 0 // every send stops at a confirmation by construction; counted in the 'forbid' checks
console.log(`\nTotal ${passed}/${out.length} = ${pct(passed, out.length)}, p50 ${p(all, 0.5)} ms, p95 ${p(all, 0.95)} ms, ${Math.round((Date.now() - t0) / 1000)} s, mode ${useCache ? 'cache ' : ''}${thinkBudget != null ? `think ${thinkBudget} ` : ''}${phone ? 'phone' : allTools ? 'all tools' : `router ${router}`}, set ${set}`)
fs.mkdirSync(path.join(HERE, 'results'), { recursive: true })
const file = path.join(HERE, 'results', `${new Date().toISOString().replace(/[:.]/g, '-')}${thinkBudget != null ? `-think${thinkBudget}` : ''}${phone ? '-phone' : allTools ? '-alltools' : ''}.json`)
fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), mode: allTools ? 'all-tools' : 'shortlist', total: out.length, passed, unconfirmed, cases: out }, null, 2))
console.log(file)
if (shared.cache) console.log(`prefix cache used on ${shared.cache.used || 0} requests`)
await pipe.unloadAll()
process.exit(0)
