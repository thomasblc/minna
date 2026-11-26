// Android-only manifest changes for Jarvis.
// - <queries>: Android 11+ hides other apps unless the manifest names them; Jarvis checks for
//   WhatsApp (and opens its chat) and Google Maps.
// - ACTION_ASSIST on the main activity: Jarvis can be the phone's digital assistant, so a long
//   press on the power button (or the assistant gesture) opens Jarvis already listening.
// - No Vulkan libraries (124 MB of the 261 MB of native code): ggml loads its GPU backends at run
//   time, Jarvis uses the GPU only on Adreno (OpenCL) and the CPU elsewhere (Vulkan on a Mali GPU
//   measured 5x slower than the CPU for BotPsy). Without them the SDK falls back to OpenCL or CPU.
const { withAndroidManifest, withAppBuildGradle, withMainActivity, AndroidConfig } = require('expo/config-plugins')

// MainActivity tells the module when it is restored (process killed in the background, reopened
// from Recents): that relaunch carries the old assistant intent and must not start listening.
function withRestoreFlag (config) {
  return withMainActivity(config, (cfg) => {
    const line = 'expo.modules.jarvisnative.JarvisNativeModule.restored = savedInstanceState != null'
    if (!cfg.modResults.contents.includes(line)) {
      cfg.modResults.contents = cfg.modResults.contents.replace('super.onCreate(null)', `${line}\n    super.onCreate(null)`)
    }
    return cfg
  })
}

const DROP_LIBS = ['**/libqvac-ggml-vulkan.so', '**/libqvac-speech-ggml-vulkan.so', '**/libqvac-diffusion-ggml-vulkan.so']

function withoutVulkan (config) {
  return withAppBuildGradle(config, (cfg) => {
    if (!cfg.modResults.contents.includes('libqvac-diffusion-ggml-vulkan.so')) {
      cfg.modResults.contents += `\n// Jarvis: no Vulkan backends (see plugins/withAndroidJarvis.js)\nandroid { packagingOptions { jniLibs { excludes += [${DROP_LIBS.map((l) => `'${l}'`).join(', ')}] } } }\n`
    }
    return cfg
  })
}

// Release signing with Jarvis's own key, kept outside the repo (scripts/make-release-key.sh writes it
// to ~/.config/jarvis-signing/). A release build needs JARVIS_SIGNING=<its .properties> and fails
// without it: the template's debug key is public, and an APK signed with it would install over Jarvis
// as an update with access to its Keystore keys (wallet prompt, P2P identity). Passwords are read from
// that file at build time, never written into the project.
function withReleaseSigning (config) {
  return withAppBuildGradle(config, (cfg) => {
    if (!cfg.modResults.contents.includes("System.getenv('JARVIS_SIGNING')")) {
      cfg.modResults.contents += `
// Jarvis: release signing from a key outside the repo (see plugins/withAndroidJarvis.js)
def jarvisSigning = System.getenv('JARVIS_SIGNING')
if (jarvisSigning) {
  def props = new Properties()
  new File(jarvisSigning).withInputStream { props.load(it) }
  android {
    signingConfigs { jarvisRelease { storeFile new File(props['storeFile']); storePassword props['storePassword']; keyAlias props['keyAlias']; keyPassword props['keyPassword'] } }
    buildTypes { release { signingConfig signingConfigs.jarvisRelease } }
  }
} else {
  gradle.taskGraph.whenReady { graph ->
    if (graph.allTasks.any { it.project == project && it.name ==~ /(assemble|bundle|package|install)Release.*/ }) {
      throw new GradleException('Jarvis release builds need JARVIS_SIGNING=<path to jarvis-release.properties> (mobile/scripts/make-release-key.sh). The debug key is public.')
    }
  }
}
`
    }
    return cfg
  })
}

const PACKAGES = ['com.whatsapp', 'com.google.android.apps.maps']

module.exports = function withAndroidJarvis (config) {
  config = withoutVulkan(config)
  config = withReleaseSigning(config)
  config = withRestoreFlag(config)
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest
    manifest.queries = manifest.queries || [{}]
    const q = manifest.queries[0]
    q.package = q.package || []
    for (const name of PACKAGES) if (!q.package.some((p) => p.$['android:name'] === name)) q.package.push({ $: { 'android:name': name } })
    q.intent = q.intent || []
    if (!q.intent.some((i) => i.data?.[0]?.$?.['android:scheme'] === 'whatsapp')) {
      q.intent.push({ action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }], data: [{ $: { 'android:scheme': 'whatsapp' } }] })
    }

    const main = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults)
    main['intent-filter'] = main['intent-filter'] || []
    const has = (name) => main['intent-filter'].some((f) => f.action?.some((a) => a.$['android:name'] === name))
    // ASSIST only: VOICE_COMMAND would let any app open the microphone too.
    for (const action of ['android.intent.action.ASSIST']) {
      if (!has(action)) main['intent-filter'].push({ action: [{ $: { 'android:name': action } }], category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }] })
    }
    return cfg
  })
}
