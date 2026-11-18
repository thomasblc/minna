// False wakes per hour: long stretches of ordinary speech that never say "Jarvis", cut into
// sentences at the silences exactly like the page does, transcribed, and checked for the wake word.
//   node eval/wake-fa.mjs [minutes]     default 30
// The speech is macOS voices reading English prose from this repo's docs (any line naming Jarvis
// is left out), so it sounds like a podcast or a conversation in the room.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPipeline, wav } from '../lib/pipeline.mjs'
import { wake } from '../lib/wake.mjs'

const MINUTES = Number(process.argv[2] || 30)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')

// English prose: blog posts and docs, markdown stripped, no line that mentions the wake word.
function prose () {
  const out = []
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (f.name.endsWith('.md')) out.push(p) } }
  walk(path.join(ROOT, 'docs', 'content'))
  const text = out.slice(0, 400).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
  return text.split('\n').map((l) => l.replace(/[#*_`>|[\]()-]/g, ' ').replace(/https?:\S+/g, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l.split(' ').length > 8 && !/jarvis|jarvie|javis/i.test(l) && /^[\x20-\x7E]+$/.test(l))
}

/** The page's energy VAD, on 16 kHz mono samples: frames of 1024, start after 2 loud frames, end after 0.7 s quiet. */
function segments (samples, rate = 16000) {
  const F = 1024; const segs = []; let floor = 0.004; let loudRun = 0; let pre = []; let seg = null
  for (let i = 0; i + F <= samples.length; i += F) {
    const fr = samples.subarray(i, i + F)
    let sum = 0; for (const x of fr) sum += x * x
    const rms = Math.sqrt(sum / F); const loud = rms > Math.max(0.006, floor * 3)
    if (!seg) {
      pre.push(fr); if (pre.length * F > 0.35 * rate) pre.shift()
      if (loud) { if (++loudRun >= 2) { seg = { chunks: pre, len: pre.length * F, quiet: 0 }; pre = [] } } else { loudRun = 0; floor = floor * 0.97 + rms * 0.03 }
      continue
    }
    seg.chunks.push(fr); seg.len += F; seg.quiet = loud ? 0 : seg.quiet + F
    if (seg.quiet > 0.7 * rate || seg.len > 12 * rate) { if (seg.len > 0.35 * rate) segs.push(seg); seg = null; loudRun = 0 }
  }
  return segs.map((s) => { const out = new Float32Array(s.len); let o = 0; for (const c of s.chunks) { out.set(c, o); o += c.length } return out })
}

const lines = prose()
const voices = ['Samantha', 'Daniel', 'Karen', 'Moira', 'Rishi', 'Fred']
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fa-'))
const sdk = await import('@qvac/sdk')
const pipe = createPipeline(sdk)
await pipe.ears()
let seconds = 0; let segCount = 0; let falseWakes = 0; let li = 0; let chunk = 0
const hits = []
while (seconds < MINUTES * 60 && li < lines.length) {
  const text = lines.slice(li, li + 12).join(' '); li += 12
  const aiff = path.join(dir, `${chunk}.aiff`); const raw = path.join(dir, `${chunk}.raw`)
  execFileSync('say', ['-v', voices[chunk % voices.length], '-o', aiff, text]); chunk++
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', aiff, '-ac', '1', '-ar', '16000', '-f', 'f32le', raw])
  const samples = new Float32Array(fs.readFileSync(raw).buffer.slice(0))
  seconds += samples.length / 16000
  for (const s of segments(samples)) {
    segCount++
    const pcm = Int16Array.from(s, (x) => Math.max(-1, Math.min(1, x)) * 32767)
    const heard = await pipe.hear(wav(pcm, 16000))
    if (wake(heard.text).wake) { falseWakes++; hits.push(heard.text) }
  }
  fs.rmSync(aiff, { force: true }); fs.rmSync(raw, { force: true })
  process.stdout.write(`\r${(seconds / 60).toFixed(1)} min, ${segCount} sentences, ${falseWakes} false wakes   `)
}
fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n\n${(seconds / 60).toFixed(1)} minutes of speech, ${segCount} sentences, ${falseWakes} false wakes = ${(falseWakes / (seconds / 3600)).toFixed(2)} per hour`)
for (const h of hits) console.log(`  woke on: "${h}"`)
await pipe.unloadAll()
process.exit(0)
