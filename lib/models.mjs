// The four models. Everything loads from ~/.qvac/models (shared by every recipe) and runs on this Mac.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CACHE = path.join(os.homedir(), '.qvac', 'models')

// Ears: TranscribePsy (8 European languages), on the SDK's parakeet engine, loaded by URL.
export const EARS = {
  label: 'TranscribePsy',
  src: 'https://huggingface.co/qvac/TranscribePsy-250M-EU-sub-gguf/resolve/main/transcribepsy-250m-eu-sub.gguf'
}

// Brain: BotPsy 0.8B, Q8_0, the build its model card recommends (about 0.9 GB, fine on a phone;
// the 4-bit one scores about 1.5 points lower). Tool calls use Qwen3.5's format.
export const BRAIN = {
  label: 'BotPsy 0.8B',
  src: process.env.JARVIS_BRAIN || 'https://huggingface.co/qvac/BotPsy-0.8B-GGUFs/resolve/main/botpsy-0.8b-q8_0.gguf',
  dialect: 'qwen35'
}

// Writer: a bigger Qwen3.5 (BotPsy's base family). BotPsy decides and calls the tools; the writer
// writes what people read and hear: answers built on tool results, messages and emails. Chosen in
// 4B only (Thomas, 2026-11-17): Jarvis targets small machines and phones, so no 9B. Local files first, else the download.
const local = (...names) => names.map((n) => path.join(CACHE, n)).find((p) => fs.existsSync(p))
export const WRITERS = {
  '4b': { label: 'Qwen3.5 4B', needMB: 3300, src: local('3a65a2a3c6a30a47_Qwen3.5-4B-Q4_K_M.gguf') || 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf' },
}
export const WRITER = WRITERS['4b'] // the default

// Eyes: VisionPsy2 850M when its files are on disk, else VisionPsy-Nano from the catalog.
const VP2 = process.env.VISIONPSY2_DIR || path.join(CACHE, 'visionpsy2-850m')
const vp2 = { model: path.join(VP2, 'VisionPsy2-850M-Q4_0.gguf'), projector: path.join(VP2, 'mmproj-VisionPsy2-850M-Q8_0.gguf') }
export function eyesSources (sdk) {
  const ok = (p) => { try { return fs.statSync(p).size > 0 } catch { return false } }
  if (ok(vp2.model) && ok(vp2.projector)) return { label: 'VisionPsy2', ...vp2 }
  return { label: 'VisionPsy-Nano', model: sdk.VISIONPSY_NANO_460M_MULTIMODAL_Q8_0, projector: sdk.MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0 }
}

// Voice: Supertonic 3, preset voices; the language is chosen when it loads.
export const VOICE = { label: 'Supertonic 3', model: 'TTS_MULTILINGUAL_SUPERTONIC3_Q8_0', voice: process.env.JARVIS_VOICE || 'M1' }
