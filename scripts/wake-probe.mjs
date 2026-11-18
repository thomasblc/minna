// How TranscribePsy writes "Jarvis" for several voices, and whether everyday sentences stay asleep.
//   node scripts/wake-probe.mjs
// Uses macOS `say` voices, converted to 16 kHz mono WAV with ffmpeg, in a temp folder.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPipeline } from '../lib/pipeline.mjs'
import { wake } from '../lib/wake.mjs'

const sdk = await import('@qvac/sdk')
const pipe = createPipeline(sdk)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wake-'))
const VOICES = ['Samantha', 'Daniel', 'Karen', 'Moira', 'Rishi', 'Fred', 'Thomas', 'Amélie']
const WAKE = ['Jarvis.', 'Hey Jarvis.', 'Jarvis, what is the weather in Lugano tomorrow?', 'OK Jarvis, text Luca that I am late.']
const WAKE_FR = ['Jarvis.', 'Jarvis, quel temps fait-il demain ?']
const SLEEP = ['Travis is coming to dinner tonight.', 'I told Jarvis about it yesterday.', 'Can you pass me the charger?', 'The service was really slow.', 'Hey, how are you?']

function say (voice, text, i) {
  const aiff = path.join(dir, `${i}.aiff`); const out = path.join(dir, `${i}.wav`)
  execFileSync('say', ['-v', voice, '-o', aiff, text])
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', aiff, '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', out])
  return fs.readFileSync(out)
}

let i = 0; const rows = []
for (const voice of VOICES) {
  const fr = voice === 'Thomas' || voice === 'Amélie'
  for (const [text, expect] of [...(fr ? WAKE_FR : WAKE).map((t) => [t, true]), ...(fr ? [] : SLEEP).map((t) => [t, false])]) {
    let heard
    try { heard = (await pipe.hear(say(voice, text, i++))).text } catch (e) { heard = `ERR ${e.message}` }
    const w = wake(heard)
    rows.push({ voice, text, heard, wake: w.wake, rest: w.rest, ok: w.wake === expect })
    console.log(`${w.wake === expect ? 'ok  ' : 'MISS'} ${voice.padEnd(8)} "${text}" -> "${heard}" ${w.wake ? `[wake] rest="${w.rest}"` : ''}`)
  }
}
const miss = rows.filter((r) => !r.ok)
console.log(`\n${rows.length - miss.length}/${rows.length} right`)
fs.rmSync(dir, { recursive: true, force: true })
await pipe.unloadAll()
process.exit(0)
