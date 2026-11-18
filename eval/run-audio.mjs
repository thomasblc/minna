// The whole spoken path, not just the text: "Jarvis, <request>" said by macOS voices, clean and with
// background noise, through TranscribePsy, the wake word, then the agent (on test data).
//   node eval/run-audio.mjs            about 30 requests x 4 conditions
//   node eval/run-audio.mjs --quick    one per group
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CASES } from './cases.mjs'
import { judge } from './judge.mjs'
import { createPipeline } from '../lib/pipeline.mjs'
import { runTurn } from '../lib/agent.mjs'
import { wake } from '../lib/wake.mjs'
import { createToolbox } from '../tools/index.mjs'

const quick = process.argv.includes('--quick')
const perGroup = quick ? 1 : 2
const picked = []
for (const g of [...new Set(CASES.map((c) => c.g))]) picked.push(...CASES.filter((c) => c.g === g).slice(0, perGroup))
const CONDITIONS = [
  { name: 'US voice', voice: 'Samantha' },
  { name: 'UK voice', voice: 'Daniel' },
  { name: 'AU voice', voice: 'Karen' },
  { name: 'US voice + noise', voice: 'Samantha', noise: 0.03 }
]
const FR_VOICE = { 'US voice': 'Amélie', 'UK voice': 'Thomas', 'AU voice': 'Amélie', 'US voice + noise': 'Thomas' }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-audio-'))
let n = 0
function speech (voice, text, noise) {
  const aiff = path.join(dir, `${n}.aiff`); const wav = path.join(dir, `${n}.wav`); n++
  execFileSync('say', ['-v', voice, '-o', aiff, text])
  const args = noise
    ? ['-y', '-v', 'error', '-i', aiff, '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=${noise}:sample_rate=16000`, '-filter_complex', '[0]aresample=16000[a];[a][1]amix=inputs=2:duration=first:normalize=0', '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', wav]
    : ['-y', '-v', 'error', '-i', aiff, '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', wav]
  execFileSync('ffmpeg', args)
  return fs.readFileSync(wav)
}

const sdk = await import('@qvac/sdk')
const pipe = createPipeline(sdk)
const modelId = await pipe.brain()
const toolbox = createToolbox()
const report = {}
for (const cond of CONDITIONS) {
  const R = (report[cond.name] = { n: 0, woke: 0, pass: 0, hearMs: [] })
  for (const c of picked) {
    const fr = c.g === 'french'
    const said = `Jarvis, ${c.say}`
    const heard = await pipe.hear(speech(fr ? FR_VOICE[cond.name] : cond.voice, said, cond.noise))
    R.n++; R.hearMs.push(heard.ms)
    const w = wake(heard.text)
    if (!w.wake) { console.log(`MISS [${cond.name}] wake: "${heard.text}"`); continue }
    R.woke++
    const r = await runTurn({ sdk, modelId, toolbox, text: w.rest, ctx: { write: pipe.write, answer: pipe.answer, mock: true } })
    const why = judge(c, r)
    if (!why.length) R.pass++
    else console.log(`FAIL [${cond.name}] "${c.say}" heard "${w.rest}" -> ${why.join('; ')}`)
  }
}
fs.rmSync(dir, { recursive: true, force: true })
console.log('\nCondition           woke     right    hear p50')
for (const [k, r] of Object.entries(report)) {
  const s = [...r.hearMs].sort((a, b) => a - b)
  console.log(`${k.padEnd(18)} ${String(r.woke).padStart(3)}/${r.n}   ${String(r.pass).padStart(3)}/${r.n}   ${Math.round(s[Math.floor(s.length / 2)])} ms`)
}
await pipe.unloadAll()
process.exit(0)
