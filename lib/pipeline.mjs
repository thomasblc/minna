// Ears, brain, eyes, voice. Each model answers one request at a time, so every call goes through
// that model's own queue; different models can work at the same time. Adapted from See and Ask.
//
// Memory, so the app never falls over (the same rules will hold on a phone, where they matter more):
// - ears, brain and one voice stay loaded: they answer every request (about 1 GB together);
// - the eyes (VisionPsy, 0.5 GB) load on demand and unload after EYES_IDLE_MS without use;
// - at most MAX_VOICES voices (one per language) are loaded; the least recently used one goes;
// - before loading anything, free memory is checked against what the model needs plus a margin,
//   and optional models are unloaded first;
// - if the SDK worker dies, every loaded model is gone with it: the state is reset and the next
//   request loads them again, instead of hanging on a dead id.
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { EARS, BRAIN, WRITERS, VOICE, eyesSources, verifiedPath } from './models.mjs'
// A file on disk (the VisionPsy2 checkpoint) is hash-checked; a catalog model is checked by the SDK.
const local = (src) => (typeof src === 'string' ? verifiedPath(path.resolve(src)) : src)
import { langOf } from '../core/lang.mjs'
export { langOf }

// Memory a new model can actually get. On macOS os.freemem() counts only untouched pages (often a
// few hundred MB on a busy Mac with GBs reclaimable), so read vm_stat: free + inactive + speculative
// + purgeable pages, which the system hands back on demand. Elsewhere, os.freemem().
let memCache = { at: 0, mb: 0 }
function availableMB () {
  if (Date.now() - memCache.at < 2000) return memCache.mb
  let mb = Math.round(os.freemem() / 1048576)
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('vm_stat', { encoding: 'utf8' })
      const page = Number(/page size of (\d+) bytes/.exec(out)?.[1] || 16384)
      const pages = (k) => Number(new RegExp(`Pages ${k}:\\s+(\\d+)`).exec(out)?.[1] || 0)
      mb = Math.round(((pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) * page) / 1048576)
    } catch {}
  }
  memCache = { at: Date.now(), mb }
  return mb
}

const EYES_IDLE_MS = Number(process.env.JARVIS_EYES_IDLE_MS || 120000)
const MAX_VOICES = 2
const NEED_MB = { ears: 400, brain: 900, eyes: 800, voice: 250, writer: 3300 } // weights plus working memory, rounded up
const MARGIN_MB = 1024

const TRANSCRIBE = 'Transcribe every line of text in this image exactly, one per line.'
const DESCRIBE = 'Describe the image in one sentence.'

export function createPipeline (sdk) {
  const queues = new Map()
  const serial = (key, fn) => {
    const next = (queues.get(key) || Promise.resolve()).catch(() => {}).then(fn)
    queues.set(key, next)
    return next
  }
  const loaded = { ears: null, brain: null, eyes: null, voice: {}, writer: null }
  const status = { ears: 'idle', brain: 'idle', eyes: 'idle', voice: 'idle', writer: 'idle', eyesLabel: null, restarts: 0, unloads: 0 }
  // A failed load forgets itself, unless a newer load already took its place.
  const keep = (p, reset) => { p.catch(() => reset(p)); return p }
  const voiceUsed = {}
  let writerKey = '4b'
  const ids = { voice: {} } // the id of each loaded model, to forget one that went stale
  let eyesTimer = null

  const freeMB = availableMB
  /** Make room for `kind` before loading it: drop the eyes, then extra voices, if memory is short. */
  async function room (kind) {
    if (freeMB() >= NEED_MB[kind] + MARGIN_MB) return
    if (kind !== 'eyes' && loaded.eyes) await unloadEyes()
    for (const lang of Object.keys(loaded.voice).filter((l) => !(kind === 'voice' && l === room.lang)).sort((a, b) => (voiceUsed[a] || 0) - (voiceUsed[b] || 0))) {
      if (freeMB() >= NEED_MB[kind] + MARGIN_MB) break
      if (kind === 'voice' || Object.keys(loaded.voice).length > 1) await unloadVoice(lang)
    }
    if (freeMB() < NEED_MB[kind]) throw new Error(`Not enough free memory to load the ${kind} (${freeMB()} MB free)`)
  }
  async function unload (p) {
    const id = await p?.catch(() => null)
    if (id) { await serial(id, () => sdk.unloadModel({ modelId: id, clearStorage: false })).catch(() => {}); status.unloads++; memCache.at = 0 }
  }
  async function unloadEyes () {
    clearTimeout(eyesTimer)
    const p = loaded.eyes; loaded.eyes = null; status.eyes = 'idle'
    await unload(p)
  }
  async function unloadVoice (lang) {
    const p = loaded.voice[lang]; delete loaded.voice[lang]
    await unload(p)
  }
  /** The worker died: every id is stale. Forget them all; the next request loads again. */
  function recover (err) {
    const msg = `${err?.message || ''} ${err?.code || ''}`
    // "Model not found / not loaded": that model is gone (the worker came back empty after an idle
    // crash, or it was unloaded meanwhile). Forget it alone; the next call loads it again.
    const stale = /5200[23]|model with id .* not (found|loaded)/i.test(msg)
    if (stale && !(err instanceof sdk.WorkerCrashedError)) {
      const id = /model with id "?([\w-]+)"?/i.exec(msg)?.[1]
      for (const k of ['ears', 'brain', 'writer', 'eyes']) if (id && ids[k] === id) { loaded[k] = null; status[k] = 'idle' }
      for (const [l, v] of Object.entries(ids.voice)) if (id && v === id) delete loaded.voice[l]
      return !!id
    }
    const dead = err instanceof sdk.WorkerCrashedError || /worker (crashed|exited|shut)|WORKER_/i.test(msg)
    if (!dead) return false
    loaded.ears = null; loaded.brain = null; loaded.eyes = null; loaded.voice = {}; loaded.writer = null
    for (const k of ['ears', 'brain', 'eyes', 'voice', 'writer']) status[k] = 'idle'
    queues.clear()
    status.restarts++
    setTimeout(() => { Promise.all([ears(), brain(), voice('en')]).catch(() => {}) }, 500) // reload now, not on the next request
    return true
  }

  function ears () {
    loaded.ears ??= keep((async () => {
      await room('ears')
      status.ears = 'loading'
      // GPU on, as qvac-dictate does for its GGUF speech models.
      const id = await sdk.loadModel({ modelSrc: await verifiedPath(EARS.file, sdk), modelType: 'parakeet-transcription', modelConfig: { useGPU: true } })
      ids.ears = id
      await sdk.transcribe({ modelId: id, audioChunk: wav(new Int16Array(16000), 16000) }) // the first one is slow: pay it on silence
      status.ears = 'ready'
      return id
    })(), (p) => { if (loaded.ears === p) { loaded.ears = null; status.ears = 'error' } })
    return loaded.ears
  }

  function brain () {
    loaded.brain ??= keep((async () => {
      await room('brain')
      status.brain = 'loading'
      const id = await sdk.loadModel({ modelSrc: await verifiedPath(BRAIN.file, sdk), modelType: 'llm', modelConfig: { ctx_size: 8192, tools: true, ...(process.env.JARVIS_PREFIX_CACHE ? { cache_share_across_keys: true } : {}) } })
      ids.brain = id
      status.brain = 'ready'
      return id
    })(), (p) => { if (loaded.brain === p) { loaded.brain = null; status.brain = 'error' } })
    return loaded.brain
  }

  function writer () {
    loaded.writer ??= keep((async () => {
      NEED_MB.writer = WRITERS[writerKey].needMB
      await room('writer')
      status.writer = 'loading'
      // Short texts only: no thinking (it would double the time for a one-line message).
      const id = await sdk.loadModel({ modelSrc: await verifiedPath(WRITERS[writerKey].file, sdk), modelType: 'llm', modelConfig: { ctx_size: 4096, reasoning_budget: 0 } })
      ids.writer = id
      status.writer = 'ready'
      return id
    })(), (p) => { if (loaded.writer === p) { loaded.writer = null; status.writer = 'error' } })
    return loaded.writer
  }

  function eyes () {
    loaded.eyes ??= keep((async () => {
      await room('eyes')
      status.eyes = 'loading'
      const src = eyesSources(sdk)
      status.eyesLabel = src.label
      // VisionPsy2 is a Qwen3.5: without reasoning_budget 0 it thinks before every reading.
      const id = await sdk.loadModel({ modelSrc: await local(src.model), modelType: 'llamacpp-completion', modelConfig: { projectionModelSrc: await local(src.projector), ctx_size: 4096, reasoning_budget: 0 } })
      ids.eyes = id
      status.eyes = 'ready'
      return id
    })(), (p) => { if (loaded.eyes === p) { loaded.eyes = null; status.eyes = 'error' } })
    return loaded.eyes
  }

  /** Supertonic reads one language per load: one instance per language, on demand. */
  function voice (lang) {
    voiceUsed[lang] = Date.now()
    loaded.voice[lang] ??= keep((async () => {
      // One voice per language; beyond MAX_VOICES the least recently used one is unloaded first.
      const others = Object.keys(loaded.voice).filter((l) => l !== lang)
      if (others.length >= MAX_VOICES) await unloadVoice(others.sort((a, b) => (voiceUsed[a] || 0) - (voiceUsed[b] || 0))[0])
      room.lang = lang // room() must not unload the voice it is making room for
      await room('voice')
      status.voice = 'loading'
      const id = await sdk.loadModel({ modelSrc: sdk[VOICE.model], modelConfig: { ttsEngine: 'supertonic', language: lang, voice: VOICE.voice } })
      ids.voice[lang] = id
      await sdk.textToSpeech({ modelId: id, text: 'Hello.', inputType: 'text', stream: false }).buffer
      status.voice = 'ready'
      return id
    })(), (p) => { if (loaded.voice[lang] === p) { delete loaded.voice[lang]; status.voice = 'error' } })
    return loaded.voice[lang]
  }

  // Any call that fails because the worker died resets the state, then fails once: the caller
  // tells the user to ask again, and the next request reloads the models.
  const guard = async (fn) => { try { return await fn() } catch (e) { if (recover(e)) e.restarted = true; throw e } }

  return {
    status,
    serial,
    ears,
    brain,
    writer,
    /** Switch the writer (Settings): the old one is unloaded first, the new one loads now. */
    async useWriter (key, { load = true } = {}) {
      if (!WRITERS[key]) return
      if (!load && !loaded.writer) { writerKey = key; return }
      if (key === writerKey && loaded.writer) return
      const old = loaded.writer
      writerKey = key; loaded.writer = null; status.writer = 'idle'
      await unload(old)
      writer().catch(() => {})
    },
    writerLabel: () => WRITERS[writerKey].label,
    eyes,
    voice,
    recover,
    /** What is loaded and how much memory is free (for the page and the logs). */
    memory () {
      return {
        freeMB: freeMB(),
        totalMB: Math.round(os.totalmem() / 1048576),
        loaded: { ears: !!loaded.ears, brain: !!loaded.brain, writer: !!loaded.writer, eyes: !!loaded.eyes, voices: Object.keys(loaded.voice) },
        restarts: status.restarts,
        unloads: status.unloads
      }
    },
    /** Speech (a 16 kHz WAV) to text. */
    hear: (wavBytes) => guard(async () => {
      const id = await ears()
      const t = performance.now()
      const text = await serial(id, () => sdk.transcribe({ modelId: id, audioChunk: wavBytes }))
      return { text: tidy(text), ms: performance.now() - t }
    }),
    /** One or two sentences to a 16-bit mono WAV. */
    speak: (lang, text) => guard(async () => {
      const id = await voice(lang)
      const t = performance.now()
      const { samples, rate } = await serial(id, async () => {
        const r = sdk.textToSpeech({ modelId: id, text, inputType: 'text', stream: false })
        return { samples: Int16Array.from(await r.buffer), rate: (await r.sampleRate) || 44100 }
      })
      return { wav: wav(samples, rate), ms: performance.now() - t }
    }),
    /** Two passes on an image: copy the text, then describe it. Asked both at once, it drops lines. */
    read: (imagePath) => guard(async () => {
      clearTimeout(eyesTimer)
      const id = await eyes()
      const look = (prompt) => serial(id, async () => {
        const run = sdk.completion({ modelId: id, history: [{ role: 'user', content: prompt, attachments: [{ path: imagePath }] }], stream: false, kvCache: false, generationParams: { temp: 0, predict: 500 } })
        return String(await run.text).replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/^```\w*\s*$/gm, '').trim()
      })
      const t = performance.now()
      try {
        const lines = await look(TRANSCRIBE)
        const scene = await look(DESCRIBE)
        return { text: `Text in view:\n${lines || '(none)'}\n\nScene: ${scene}`, ms: performance.now() - t }
      } finally {
        // The eyes are 0.5 GB that most requests never use: unload them when idle.
        clearTimeout(eyesTimer)
        eyesTimer = setTimeout(() => { unloadEyes().catch(() => {}) }, EYES_IDLE_MS)
      }
    }),
    /** A text written by the writer model: `system` says what to write, `user` gives the material. */
    write: ({ system, user, predict = 160 }) => guard(async () => {
      const id = await writer()
      const t = performance.now()
      const out = await serial(id, async () => {
        const run = sdk.completion({ modelId: id, history: [{ role: 'system', content: system }, { role: 'user', content: user }], stream: false, kvCache: false, generationParams: { temp: 0, seed: 7, predict } })
        return String(await run.text)
      })
      return { text: out.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim(), ms: performance.now() - t }
    }),
    /** An answer streamed by the writer model: each piece of text goes to `onDelta` as it comes. */
    answer: ({ system, user, onDelta = null, onRequest = null, predict = 220 }) => guard(async () => {
      const id = await writer()
      const t = performance.now()
      const text = await serial(id, async () => {
        const run = sdk.completion({ modelId: id, history: [{ role: 'system', content: system }, { role: 'user', content: user }], stream: true, kvCache: false, captureThinking: true, generationParams: { temp: 0, seed: 7, predict } })
        onRequest?.(run.requestId) // so Stop can cancel the writer too
        let lead = true
        for await (const ev of run.events) {
          if (ev.type !== 'contentDelta' || !ev.text || !onDelta) continue
          if (lead && !ev.text.trim()) continue
          lead = false
          onDelta(ev.text)
        }
        const f = await run.final
        return String(f?.contentText || '')
      })
      return { text: text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim(), ms: performance.now() - t }
    }),
    /** Load the eyes ahead of a request that may use them; unloaded again if they stay unused. */
    preloadEyes () {
      eyes().then(() => { clearTimeout(eyesTimer); eyesTimer = setTimeout(() => { unloadEyes().catch(() => {}) }, EYES_IDLE_MS) }).catch(() => {})
    },
    unloadEyes,
    async warm () {
      await Promise.all([ears(), brain(), voice('en')])
      writer().catch(() => {}) // after the others: the first answers do not wait for it
      voice('fr').catch(() => {})
    },
    async unloadAll () {
      const ids = await Promise.all([loaded.ears, loaded.brain, loaded.writer, loaded.eyes, ...Object.values(loaded.voice)].filter(Boolean).map((p) => p.catch(() => null)))
      for (const id of ids.filter(Boolean)) await sdk.unloadModel({ modelId: id, clearStorage: false }).catch(() => {})
    }
  }
}

/** TranscribePsy writes <unk> for a missing character, mostly the apostrophe in French and Italian. */
export function tidy (text) {
  return String(text || '').replace(/(\p{L})\s*<unk>\s*(\p{L})/gu, "$1'$2").replace(/<unk>/g, '').replace(/\s{2,}/g, ' ').trim()
}

/** A mono 16-bit WAV of `samples` at `rate`. */
export function wav (samples, rate) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8)
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34)
  h.write('data', 36); h.writeUInt32LE(data.length, 40)
  return Buffer.concat([h, data])
}

/** English unless French clearly leads (the two languages Jarvis speaks today). */

/** Sentences as they complete in a stream of text. */
export function sentences () {
  let buf = ''
  return {
    push (text) {
      buf += text
      const out = []
      let m
      while ((m = /^([\s\S]*?[.!?…])(\s+)/.exec(buf))) { out.push(m[1].trim()); buf = buf.slice(m[0].length) }
      return out.filter(Boolean)
    },
    rest () { const r = buf.trim(); buf = ''; return r }
  }
}
