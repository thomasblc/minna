// Microphone in, voice out, as WAV files. TranscribePsy reads 16 kHz mono 16-bit WAV; Supertonic
// returns 16-bit samples that are written to a WAV and played.
import { requestRecordingPermissionsAsync, IOSOutputFormat, AudioQuality, setAudioModeAsync, createAudioPlayer } from 'expo-audio'
import { File, Paths } from 'expo-file-system'

export const RECORDING = {
  extension: '.wav',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 256000,
  isMeteringEnabled: true, // hands-free listening stops on silence (Android assistant launch)
  ios: { outputFormat: IOSOutputFormat.LINEARPCM, audioQuality: AudioQuality.MAX, linearPCMBitDepth: 16, linearPCMIsBigEndian: false, linearPCMIsFloat: false },
  // Android's MediaRecorder has no WAV ('default' is 8 kHz AMR in 3GP): AAC in MP4, decoded by the SDK.
  android: { extension: '.m4a', outputFormat: 'mpeg4', audioEncoder: 'aac', sampleRate: 16000, bitRate: 64000 }
}

export async function micAllowed () {
  const p = await requestRecordingPermissionsAsync()
  return p.granted
}

export async function audioMode (recording) {
  await setAudioModeAsync({ allowsRecording: !!recording, playsInSilentMode: true })
}

/** A WAV header for 16-bit mono PCM. */
export function wav (samples, rate) {
  const data = samples.length * 2
  const b = new ArrayBuffer(44 + data)
  const v = new DataView(b)
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE'); str(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  str(36, 'data'); v.setUint32(40, data, true)
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, samples[i], true)
  return new Uint8Array(b)
}

/**
 * The recorder's file as a plain 44-byte-header WAV. iOS adds extra chunks (FLLR) before the
 * audio; this keeps only fmt and data, which every decoder reads.
 */
export function cleanWav (bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3])
  let o = 12; let rate = 16000; let channels = 1; let pcm = null
  while (o + 8 <= bytes.length) {
    const id = tag(o); const size = v.getUint32(o + 4, true)
    if (id === 'fmt ') { channels = v.getUint16(o + 10, true); rate = v.getUint32(o + 12, true) }
    if (id === 'data') { pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset + o + 8, bytes.byteOffset + o + 8 + Math.min(size, bytes.length - o - 8))); break }
    o += 8 + size + (size % 2)
  }
  if (!pcm) return null
  if (channels > 1) pcm = pcm.filter((_, i) => i % channels === 0)
  return { wav: wav(pcm, rate), seconds: pcm.length / rate }
}

export const readFile = (uri) => new File(uri).bytes()

/** WAV bytes written to a cache file; returns a plain path (the SDK reads a path, not file://). */
export function wavPath (bytes) {
  const f = new File(Paths.cache, 'heard.wav')
  f.create({ overwrite: true })
  f.writeSync(bytes)
  return decodeURIComponent(f.uri.replace(/^file:\/\//, ''))
}

let player = null
/** Plays WAV bytes; resolves when the sound ends. */
export async function play (bytes) {
  const f = new File(Paths.cache, `say-${Date.now()}.wav`)
  f.create({ overwrite: true })
  f.writeSync(bytes)
  await audioMode(false)
  stopPlaying()
  player = createAudioPlayer(f.uri)
  return new Promise((resolve) => {
    const sub = player.addListener('playbackStatusUpdate', (s) => {
      if (s.didJustFinish) { sub.remove(); try { f.delete() } catch {}; resolve() }
    })
    player.play()
  })
}
export function stopPlaying () { try { player?.pause(); player?.remove() } catch {} player = null }
