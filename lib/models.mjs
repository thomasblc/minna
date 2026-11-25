// The four models. Everything loads from ~/.qvac/models (shared by every recipe) and runs on this Mac.
// Downloaded files are pinned to a commit and checked against their SHA-256 before every load
// (core/model-manifest.mjs).
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MODELS, CACHE_NAMES, pinnedUrl, nameOfHash, mismatch, unknown } from '../core/model-manifest.mjs'

export const CACHE = path.join(os.homedir(), '.qvac', 'models')

// Ears: TranscribePsy (8 European languages), on the SDK's parakeet engine, loaded by URL.
export const EARS = { label: 'TranscribePsy', file: 'transcribepsy-250m-eu-sub.gguf' }

// Brain: BotPsy 0.8B, Q8_0, the build its model card recommends (about 0.9 GB, fine on a phone;
// the 4-bit one scores about 1.5 points lower). Tool calls use Qwen3.5's format.
export const BRAIN = {
  label: 'BotPsy 0.8B',
  // JARVIS_BRAIN: another manifest file name, or a path to a file whose hash is in the manifest.
  file: process.env.JARVIS_BRAIN || 'botpsy-0.8b-q8_0.gguf',
  dialect: 'qwen35'
}

// Writer: a bigger Qwen3.5 (BotPsy's base family). BotPsy decides and calls the tools; the writer
// writes what people read and hear: answers built on tool results, messages and emails. Chosen in
// 4B only (Thomas, 2026-11-17): Jarvis targets small machines and phones, so no 9B. A copy already in
// the cache under another name is used when its bytes match; else the pinned download.
export const WRITERS = {
  '4b': { label: 'Qwen3.5 4B', needMB: 3300, file: 'Qwen3.5-4B-Q4_K_M.gguf' },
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

// ---- the check before every load ----------------------------------------------------------------
export async function sha256File (file) {
  const h = crypto.createHash('sha256')
  for await (const c of fs.createReadStream(file, { highWaterMark: 4 << 20 })) h.update(c)
  return h.digest('hex')
}
// A file checked once in this run is not hashed again while its size, time and inode are unchanged
// (the writer reloads after memory pressure; hashing 2.7 GB takes about 2 s each time).
const checked = new Map()
const stamp = (st) => `${st.size}:${st.mtimeMs}:${st.ino}`
async function matches (file, sha256, size) {
  let st; try { st = fs.statSync(file) } catch { return null }
  if (size != null && st.size !== size) return false
  if (checked.get(file) === `${stamp(st)}:${sha256}`) return true
  const ok = (await sha256File(file)) === sha256
  if (ok) checked.set(file, `${stamp(st)}:${sha256}`)
  return ok
}

// The local path to load for a manifest file name (or an absolute path from an override), after
// its SHA-256 matched. Jarvis's own cache file with wrong bytes is deleted and nothing is loaded;
// another recipe's copy with the same name is used only if it matches, and never deleted.
export async function verifiedPath (ref, sdk, onProgress) {
  if (path.isAbsolute(ref)) {
    if (!fs.existsSync(ref) || !nameOfHash(await sha256File(ref))) throw unknown(path.basename(ref))
    return ref
  }
  const m = MODELS[ref]
  if (!m?.repo) throw unknown(ref)
  const ours = CACHE_NAMES[ref].map((n) => path.join(CACHE, n))
  let others = []
  try { others = fs.readdirSync(CACHE).filter((f) => f.endsWith(`_${ref}`)).map((f) => path.join(CACHE, f)).filter((p) => !ours.includes(p)) } catch {}
  for (const p of ours) {
    const ok = await matches(p, m.sha256, m.size)
    if (ok) return p
    if (ok === false) { fs.rmSync(p, { force: true }); throw mismatch(ref) }
  }
  for (const p of others) if (await matches(p, m.sha256, m.size)) return p
  await sdk.downloadAsset({ assetSrc: pinnedUrl(ref), ...(onProgress ? { onProgress } : {}) })
  const got = await matches(ours[0], m.sha256, m.size)
  if (got) return ours[0]
  fs.rmSync(ours[0], { force: true })
  throw mismatch(ref)
}
