// The model files Jarvis may load, each pinned to a Hugging Face commit with its size and SHA-256.
// A file is checked before every load (lib/models.mjs on the Mac, mobile/src/models.js on the
// phone): a wrong size or hash means the file is deleted and the model is not loaded.
// Hashes computed 2026-11-25 from the files already downloaded, then checked against the LFS
// SHA-256 Hugging Face publishes at the same commit (all matched).
// To add or update a file: take the commit from huggingface.co/api/models/<repo>/revision/main,
// the size and lfs.oid from .../tree/<commit>, then run node --test eval/model-manifest.test.mjs.

export const MODELS = {
  'botpsy-0.8b-bf16.gguf': { repo: 'qvac/BotPsy-0.8B-GGUFs', rev: '17bb36aa29c58fcde8e321aaaad3f2f7372aa655', size: 1516744160, sha256: 'a7f6b3b4e5c0c15e8b3caaf7b3814596c6d79251ca047f874d9a682e9a5127e8' },
  'botpsy-0.8b-q4_k_m-imat.gguf': { repo: 'qvac/BotPsy-0.8B-GGUFs', rev: '17bb36aa29c58fcde8e321aaaad3f2f7372aa655', size: 529296960, sha256: '482db2dfdbc8ab7db3d3216fd8ef071d7381dd8547aff9933bc03312839d4d83' },
  'botpsy-0.8b-q8_0.gguf': { repo: 'qvac/BotPsy-0.8B-GGUFs', rev: '17bb36aa29c58fcde8e321aaaad3f2f7372aa655', size: 811843040, sha256: '3ad45ab73cc5a45a200cda373f9cf7262741cc005b6e32b3a6221cb0c28e06be' },
  'transcribepsy-250m-eu-sub.gguf': { repo: 'qvac/TranscribePsy-250M-EU-sub-gguf', rev: '236b79ba01f1d8c837472517ebc5a176a7a8a4d5', size: 304879584, sha256: 'a93ef324d38e410b5e49389db95d06364eddbb890b74a69f311e482d2fda6f4b' },
  'Qwen3.5-4B-Q4_K_M.gguf': { repo: 'unsloth/Qwen3.5-4B-GGUF', rev: 'e87f176479d0855a907a41277aca2f8ee7a09523', size: 2740937888, sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4' },
  // Not published: a Q4_0 of BotPsy made for the Android speed bench, copied by adb into the
  // phone's external folder (brain.local). Never downloaded; loaded only if its hash matches.
  'botpsy-0.8b-q4_0.gguf': { size: 501452256, sha256: '9613536bbf7c51d78e4de75ed052d4e695c3631ca27d1303e3806dabaeed275c' },
  // VisionPsy2 850M, the model the Mac prefers for the eyes when it is on disk
  // (~/.qvac/models/visionpsy2-850m or VISIONPSY2_DIR). Never downloaded by Jarvis.
  'VisionPsy2-850M-Q4_0.gguf': { size: 501452352, sha256: '34ca8c684f7bb9f389c4889becdb97137321a48dbba04e2bb8a39517bcf23ac1' },
  'mmproj-VisionPsy2-850M-Q8_0.gguf': { size: 115923232, sha256: 'ca98216b7e638816fb1de2fac9fa6495f6b345e8458eb2bd99eeb4a74f91c84e' }
}

// The download URL, at the pinned commit.
export const pinnedUrl = (name) => `https://huggingface.co/${MODELS[name].repo}/resolve/${MODELS[name].rev}/${name}`
// The URL used before pinning: files the SDK already downloaded from it are kept (after the check).
export const mainUrl = (name) => `https://huggingface.co/${MODELS[name].repo}/resolve/main/${name}`

// Where the SDK caches a URL download: <first 16 hex of sha256(url)>_<file name>. Precomputed so
// the phone needs no hashing of strings; eval/model-manifest.test.mjs recomputes them.
export const CACHE_NAMES = {
  'botpsy-0.8b-bf16.gguf': ['7c430ea5488bb282_botpsy-0.8b-bf16.gguf', 'edb48e0f133d57b9_botpsy-0.8b-bf16.gguf'],
  'botpsy-0.8b-q4_k_m-imat.gguf': ['19403dc1b3a34062_botpsy-0.8b-q4_k_m-imat.gguf', '0904af54913b7098_botpsy-0.8b-q4_k_m-imat.gguf'],
  'botpsy-0.8b-q8_0.gguf': ['76b885957daa252c_botpsy-0.8b-q8_0.gguf', 'f3560e7c7d301dc6_botpsy-0.8b-q8_0.gguf'],
  'transcribepsy-250m-eu-sub.gguf': ['f3019d66e5d8d05f_transcribepsy-250m-eu-sub.gguf', '77fb48ae545a734f_transcribepsy-250m-eu-sub.gguf'],
  'Qwen3.5-4B-Q4_K_M.gguf': ['1190da640d37e167_Qwen3.5-4B-Q4_K_M.gguf', 'c7960e3a5eeb2918_Qwen3.5-4B-Q4_K_M.gguf']
}

// The manifest name of a file with this hash, or null.
export const nameOfHash = (sha256) => Object.keys(MODELS).find((n) => MODELS[n].sha256 === sha256) || null

export class ModelCheckError extends Error {}
export const cannotCheck = (name) => new ModelCheckError(`Jarvis could not check the ${name} file, so it was not loaded.`)
export const unfinished = (name) => new ModelCheckError(`The ${name} download did not finish. Start Jarvis again to resume it.`)
export const missing = (name) => new ModelCheckError(`The ${name} file was not where the download should have put it, so it was not loaded.`)
export const mismatch = (name) => new ModelCheckError(`The ${name} file did not match its checksum, so it was deleted and not loaded. Start Jarvis again to download it.`)
export const unknown = (what) => new ModelCheckError(`${what} is not a model Jarvis knows (not in its manifest), so it was not loaded.`)
