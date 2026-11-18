// Read by the QVAC Expo plugin at prebuild. On a phone only `plugins` counts: it decides
// which engines ship in the app (each one is native code). Jarvis needs three.
// Android also makes pictures with the SDK's stable-diffusion.cpp (SDXS on the CPU); the iPhone
// has its own Core ML build of it, so the engine ships only in an Android prebuild.
const ANDROID = /\bandroid\b/.test(process.argv.join(' ')) || process.env.JARVIS_PLATFORM === 'android'

module.exports = {
  plugins: [
    '@qvac/sdk/llamacpp-completion/plugin', // BotPsy (and VisionPsy later)
    '@qvac/sdk/parakeet-transcription/plugin', // TranscribePsy
    '@qvac/sdk/tts-ggml/plugin', // Supertonic
    ...(ANDROID ? ['@qvac/sdk/sdcpp-generation/plugin'] : []), // SDXS pictures on Android
    'jarvis-bare/plugin' // Jarvis's own code in the Bare worker: email over bare-tls
  ]
}
