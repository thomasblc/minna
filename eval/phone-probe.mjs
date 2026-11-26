// Runs requests the way the phone does (BotPsy 4-bit alone, phone tools, primed prefix, thinking
// cap) on test data, N times each, and prints which tools were called and the reply.
//   JARVIS_SDK=$PWD/mobile/node_modules/@qvac/sdk/dist/src/index.js node eval/phone-probe.mjs [--n 3] [--think 256] "request" ...
import { runTurn, primePrefix } from '../core/agent.mjs'
import { langOf } from '../core/lang.mjs'
import { createToolbox } from '../tools/index.mjs'
import { verifiedPath } from '../lib/models.mjs'

const argv = process.argv.slice(2)
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d)
const n = Number(opt('--n', 3))
const think = Number(opt('--think', 256))
const texts = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'))
const sdk = await import(process.env.JARVIS_SDK || '@qvac/sdk')
const modelId = await sdk.loadModel({ modelSrc: await verifiedPath('botpsy-0.8b-q4_k_m-imat.gguf', sdk), modelType: 'llm', modelConfig: { ctx_size: 8192, tools: true, cache_share_across_keys: true } })
const toolbox = createToolbox()
const ctx = { router: 'all', tools: ['get_weather', 'get_location', 'web_search', 'find_contact', 'upcoming_birthdays', 'send_message', 'get_directions', 'generate_image', 'look_at_photo', 'read_emails', 'send_email', 'ask_friend_availability'], write: null, answer: null, thinkBudget: think, mock: true, cache: { ready: {} }, me: opt('--me', null) }
for (const text of texts) {
  for (let i = 0; i < n; i++) {
    await primePrefix({ sdk, modelId, ctx, lang: langOf(text) })
    const r = await runTurn({ sdk, modelId, toolbox, text, ctx: { ...ctx, seedOffset: i } })
    if (ctx.cache.lastTurn) { await sdk.deleteCache({ kvCacheKey: ctx.cache.lastTurn }).catch(() => {}); ctx.cache.lastTurn = null }
    console.log(`${(r.calls || []).map((c) => `${c.name}(${JSON.stringify(c.args)})`).join(' ') || 'NO TOOL'} | ${JSON.stringify(r.reply).slice(0, 140)} | ${text}`)
  }
}
await sdk.unloadModel({ modelId })
process.exit(0)
