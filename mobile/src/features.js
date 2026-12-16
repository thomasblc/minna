// What this phone can run, decided on the phone itself.
//
// Every feature that needs a model says how much memory it takes. Before loading it, Jarvis checks
// what iOS still allows the app (os_proc_available_memory). While a model loads, a marker is saved;
// if iOS kills the app during that load, the marker is still there at the next launch, so that
// feature is switched off by itself instead of crashing the app on every launch. The user can turn
// it back on in Settings.
import * as sdk from '@qvac/sdk'
import { memory, getState, setState, log, imageLoad, imageUnload, soc, externalDir, lastExit } from 'jarvis-native'
import { Paths, File } from 'expo-file-system'
import { Platform } from 'react-native'
import { verifiedModel, verifiedLocal } from './models'
import { MODELS } from '../../core/model-manifest.mjs'

// Where BotPsy runs. iPhone: every layer on the GPU (2x faster, measured). Android: depends on the
// GPU (Adreno: OpenCL, Mali: Vulkan); a measured choice can be pinned with setState('llm.place').
const ANDROID = Platform.OS === 'android'
// Seeker (MediaTek, Mali GPU), 2026-11-17: prompt 78 s on the GPU vs 16 s on the CPU, answers
// 7 vs 14 tokens a second. So the GPU is used on Android only with an Adreno (Qualcomm) GPU.
// Snapdragon reports its maker as "QTI" on many phones; its model starts with SM / SDM / QCM.
export const GPU_OK = !ANDROID || /qualcomm|qcom|^qti$/i.test(soc()?.maker || '') || /^(SM|SDM|QCM)\d/i.test(soc()?.model || '')
// On a phone CPU the small cores slow llama.cpp down: BotPsy on the Seeker (4 big + 4 small cores)
// made 17.9 tokens/s with 4 threads, 12.3 with the default, 15.0 with 5 (2026-11-18). Half the cores.
// Pictures go the other way: SDXS took 26.7 s with 8 threads, 33.6 s with the default.
const CORES = (() => { try { return Number(soc()?.cores) || 8 } catch { return 8 } })()
const llmPlace = () => (ANDROID && getState('llm.place')) || (GPU_OK ? { gpu_layers: 99, device: 'gpu' } : { gpu_layers: 0, device: 'cpu', ...(ANDROID ? { threads: Math.max(2, Math.floor(CORES / 2)) } : {}) })
const useGPU = () => { const p = ANDROID && getState('llm.place'); return p ? p.device === 'gpu' : GPU_OK }

// Android: the Q4_0 BotPsy when it is on the phone (pushed by adb into <app files>/brain/; not
// published yet, so never downloaded). llama.cpp repacks Q4_0 for ARM CPUs: the prompt reads 15% faster
// on the Seeker and the eval scores 79% against 76% (ANDROID-SPEED.html). It is checked against the
// manifest like any model. --brain-local=off goes back to the published Q4_K_M; --brain-local=<file> pins one.
const Q40 = 'botpsy-0.8b-q4_0.gguf'
function localBrain () {
  const s = getState('brain.local')
  if (s === 'off') return null
  if (s) return s
  if (!ANDROID) return null
  try { return new File('file://' + `${externalDir()}/brain/${Q40}`).exists ? Q40 : null } catch { return null }
}

let brainFile = null
/** The name of the brain file loaded (checked against the manifest), or null. */
export const loadedBrainFile = () => brainFile

export const FEATURES = {
  brain: {
    label: 'Brain',
    detail: 'BotPsy 0.8B',
    required: true,
    needMB: 450,
    load: async () => {
      // getState('brain.file'): another published BotPsy file, for speed tests (--brain=<file>).
      // Checked against core/model-manifest.mjs first: a file with the wrong hash is deleted, never loaded.
      const src = localBrain() ? await verifiedLocal(`${externalDir()}/brain/${localBrain()}`) : await verifiedModel(MODELS[getState('brain.file')]?.repo ? getState('brain.file') : 'botpsy-0.8b-q4_k_m-imat.gguf', progress('brain'))
      // The checked file's name (its bytes are the manifest's): App.js keeps the primed prompt across
      // an app update, when the SDK's model id changes with the path but the file is the same.
      brainFile = src.split('/').pop().replace(/^[0-9a-f]{16}_/, '')
      return sdk.loadModel({
      modelSrc: src,
      modelType: 'llm',
      // Every layer on the GPU: measured 44 tok/s on an iPhone 13, against 22 with the default placement.
      modelConfig: { ctx_size: 8192, tools: true, ...llmPlace(), cache_share_across_keys: true },
      onProgress: progress('brain')
      })
    }
  },
  ears: {
    label: 'Listening',
    detail: 'TranscribePsy2',
    needMB: 350,
    // TranscribePsy2-250M-EU-sub (Q8_0, 305 MB, the size of v1) from Hugging Face: not in the SDK registry yet,
    // same Parakeet engine as TranscribePsy v1.
    load: () => sdk.loadModel({ modelSrc: 'https://huggingface.co/qvac/TranscribePsy2-250M-EU-sub-ggufs/resolve/main/transcribepsy2-250m-eu-sub-q8_0.gguf', modelType: 'parakeet-transcription', modelConfig: { useGPU: useGPU() }, onProgress: progress('ears') })
  },
  eyes: {
    label: 'Photos',
    detail: 'VisionPsy-Nano',
    needMB: 450,
    load: () => sdk.loadModel({
      modelSrc: sdk.VISIONPSY_NANO_460M_MULTIMODAL_Q4_K_M,
      modelType: 'llamacpp-completion',
      modelConfig: { projectionModelSrc: sdk.MMPROJ_VISIONPSY_NANO_460M_MULTIMODAL_Q8_0, ctx_size: 4096, ...llmPlace(), reasoning_budget: 0 },
      onProgress: progress('eyes')
    })
  },
  images: {
    label: 'Images',
    detail: ANDROID ? 'SDXS on the CPU' : 'SDXS on the Neural Engine',
    needMB: ANDROID ? 1300 : 900,
    // Files in Documents/sdxs (copied there for now; downloaded on first use later).
    load: async () => {
      // Android has no Neural Engine: the SDK's stable-diffusion.cpp runs the whole SDXS on the CPU,
      // one step (2.4 s for 512x512 on an M-series CPU). The file sits in the app's external folder.
      if (ANDROID) {
        // On Android 10 other apps with storage access can write that folder: native code would parse their file.
        if (Platform.Version < 30) throw new Error('Pictures need Android 11 or later.')
        const file = `${externalDir()}/sdxs/sdxs-f16.gguf`
        if (!new File('file://' + file).exists) throw new Error('The image model is not on this phone yet.')
        return sdk.loadModel({ modelSrc: file, modelType: 'diffusion', modelConfig: { device: 'cpu', threads: CORES, ...(getState('images.cfg') || {}) } })
      }
      const dir = decodeURIComponent(Paths.document.uri.replace(/^file:\/\//, '')) + 'sdxs/'
      const files = { gguf: dir + 'sdxs-f16.gguf', unet: dir + 'sdxs_unet_fp16.mlmodelc', tae: dir + 'sdxs_tae_decoder.mlmodelc' }
      if (!new File('file://' + files.gguf).exists) throw new Error('The image model is not on this phone yet.')
      const err = await imageLoad(files.gguf, files.unet, files.tae)
      if (err) throw new Error(err)
      return 'sdxs'
    },
    unload: ANDROID ? undefined : () => imageUnload()
  },
  voice: {
    label: 'Voice',
    detail: 'Supertonic 3',
    needMB: 150,
    load: (lang = 'en') => sdk.loadModel({ modelSrc: sdk.TTS_MULTILINGUAL_SUPERTONIC3_Q4_0, modelConfig: { ttsEngine: 'supertonic', language: lang, voice: 'M1', useGPU: useGPU() }, onProgress: progress('voice') })
  }
}

// The phone's size decides what stays loaded. Measured on an iPhone 13 (4 GB): with BotPsy,
// TranscribePsy and Supertonic all loaded (1.1 GB resident plus ~0.9 GB of wired GPU memory), iOS
// sent critical memory warnings, generation fell from 44 to 8 tokens a second and the app was
// killed (vm-pageshortage) although os_proc_available_memory still reported 1.3 GB. So on a 4 GB
// phone only the brain stays loaded; listening and the voice load when used and unload after.
export const PROFILE = (() => { try { const gb = memory().totalMB / 1024; return gb < 5 ? 'small' : gb < 7 ? 'medium' : 'large' } catch { return 'small' } })()
const ON_DEMAND = PROFILE === 'small' ? new Set(['ears', 'voice', 'images', 'eyes']) : new Set(['images', 'eyes'])
export const onDemand = (name) => ON_DEMAND.has(name)

const MARGIN_MB = 250 // left free for the context cache, the UI and the tools
const listeners = new Set()
const status = {} // name -> { state: ready|loading|off|no-room|crashed|failed, pct, error, id }

export const onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
const emit = () => { for (const fn of listeners) fn({ ...status }) }
const set = (name, patch) => { status[name] = { ...status[name], ...patch }; emit() }
function progress (name) { return (p) => set(name, { pct: Math.round(p?.percentage || 0) }) }

export const getStatus = () => ({ ...status })
export const modelId = (name) => (status[name]?.state === 'ready' ? status[name].id : null)
export const enabled = (name) => getState(`feature.${name}`, true) !== false

/** Run once at launch: a marker left by the previous run means that load killed the app. */
export function recoverFromCrash () {
  const was = getState('loading')
  if (!was) return null
  setState('loading', null)
  // Android says why the last run ended. Only a crash, or running out of memory while in front, is
  // this feature's fault. An update of the app, a force-stop, or Android freeing Jarvis in the
  // background for another app is not (seen 2026-11-18: listening and voice were switched off by a
  // reinstall and by Chrome coming to the front). ApplicationExitInfo: 2 signaled, 3 low memory;
  // importance 100-200 = in front or visible.
  const exit = ANDROID ? lastExit() : null
  const outOfMemoryInFront = exit && [2, 3].includes(exit.reason) && exit.importance <= 200
  if (exit && !exit.crash && !outOfMemoryInFront) { log(`FEATURE ${was} was loading when Jarvis stopped for another reason (${exit.reason}, importance ${exit.importance}): kept on`); return null }
  setState(`feature.${was}`, false)
  setState(`crashed.${was}`, new Date().toISOString())
  log(`FEATURE ${was} crashed the last launch: switched off`)
  return was
}

export function setEnabled (name, on) {
  setState(`feature.${name}`, !!on)
  if (on) setState(`crashed.${name}`, null)
  if (!on && status[name]?.id) unload(name)
  else if (on) load(name)
  else set(name, { state: 'off' })
}

export async function load (name, ...args) {
  const f = FEATURES[name]
  if (status[name]?.state === 'ready' || status[name]?.state === 'loading') return status[name].id ?? null
  if (!f.required && !enabled(name)) { set(name, { state: getState(`crashed.${name}`) ? 'crashed' : 'off' }); return null }
  const free = memory().availableMB
  if (free < f.needMB + MARGIN_MB) {
    log(`FEATURE ${name} needs ${f.needMB} MB, ${Math.round(free)} MB free: not loaded`)
    set(name, { state: 'no-room', error: `${Math.round(free)} MB free` })
    return null
  }
  set(name, { state: 'loading', pct: 0, error: null })
  setState('loading', name)
  const t0 = Date.now()
  try {
    const id = await f.load(...args)
    setState('loading', null)
    const m = memory()
    log(`FEATURE ${name} ready in ${Date.now() - t0} ms, footprint ${Math.round(m.footprintMB)} MB, ${Math.round(m.availableMB)} MB left`)
    set(name, { state: 'ready', id, pct: 100 })
    return id
  } catch (e) {
    setState('loading', null)
    log(`FEATURE ${name} failed: ${e?.message || e}`)
    // A full phone is not a broken feature: say what is missing so the user can free space.
    const full = /ENOSPC|no space left/i.test(String(e?.message || e))
    set(name, { state: full ? 'no-disk' : 'failed', error: String(e?.message || e) })
    return null
  }
}

/** Runs fn(modelId) with the feature loaded; an on-demand feature is unloaded right after. */
export async function use (name, fn, ...args) {
  const id = await load(name, ...args)
  if (!id) return null
  // A crash while it works (iOS out of memory) also switches the feature off at the next launch.
  setState('loading', name)
  try { return await fn(id) } finally { setState('loading', null); if (onDemand(name)) await unload(name) }
}

/** An on-demand feature known to work (checked on an earlier launch): available, not loaded. */
export function setStandby (name) { if (enabled(name)) set(name, { state: 'standby' }); else set(name, { state: 'off' }) }

/** First launch of an on-demand feature: download and check it once, then free it ('standby'). */
export async function prepare (name, ...args) {
  if (!onDemand(name)) return load(name, ...args)
  const id = await load(name, ...args)
  if (id) { await unload(name); set(name, { state: 'standby' }) }
  return id
}

export async function unload (name) {
  const id = status[name]?.id
  // From SDK 0.24 a stale model id throws: forget it before anything else can use it.
  // Freed (on demand, or to give memory back): it reloads when used, so it stays offered ('standby').
  // 'idle' hid the Talk button for good after Jarvis went to the background once (Android, 2026-11-17).
  set(name, { state: !enabled(name) ? 'off' : 'standby', id: null })
  if (id) await (FEATURES[name].unload ? FEATURES[name].unload() : sdk.unloadModel({ modelId: id })).catch(() => {})
}
