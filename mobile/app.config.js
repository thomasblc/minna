// The wallet's ethers must get the stand-in for ws (shims/ws-stub, set by "overrides" in package.json):
// the real ws pulls Node-only addons that make the Bare worker bundle fail. npm resolves that file:
// override relative to node_modules/ethers (npm 11), so a fresh install with another npm can miss it.
try {
  const fs = require('fs'); const path = require('path')
  // Where Node looks for ethers's ws: its own node_modules first, then the project's.
  const own = path.join(__dirname, 'node_modules/ethers/node_modules/ws/package.json')
  const top = path.join(__dirname, 'node_modules/ws/package.json')
  const ws = fs.existsSync(path.join(__dirname, 'node_modules/ethers')) ? JSON.parse(fs.readFileSync(fs.existsSync(own) ? own : top, 'utf8')) : { version: 'jarvis-stub (no ethers)' }
  if (!/jarvis-stub/.test(ws.version)) throw new Error(`ethers resolves the real ws ${ws.version}`)
} catch (e) {
  if (e) throw new Error(`Jarvis wallet: ${e.message}. Run npm install in mobile/ (overrides.ethers.ws -> shims/ws-stub).`)
}

// Jarvis on iPhone. Native build only (the QVAC plugin bundles the Bare worker at prebuild,
// so Expo Go cannot run it). Reference phone: iPhone 13, 4 GB.
export default {
  expo: {
    name: 'Jarvis',
    slug: 'jarvis',
    version: '0.1.0',
    orientation: 'portrait',
    userInterfaceStyle: 'dark',
    newArchEnabled: true,
    ios: {
      // Team ABCDE12345: a placeholder, put your own Apple team ID.
      bundleIdentifier: 'com.thomasblc.jarvis',
      buildNumber: '1',
      supportsTablet: false,
      entitlements: { 'com.apple.developer.kernel.increased-memory-limit': true },
      infoPlist: {
        NSMicrophoneUsageDescription: 'Jarvis listens when you hold the button. Speech is turned into text on this iPhone.',
        NSLocationWhenInUseUsageDescription: 'Jarvis uses your position for the weather and for routes you ask for. It stays on this iPhone.',
        NSContactsUsageDescription: 'Jarvis finds the people you name, to text them or get their address, and saves a contact after you say yes. Contacts stay on this iPhone.',
        NSCalendarsFullAccessUsageDescription: 'Jarvis reads your calendar to answer what is planned, and adds or moves events after you say yes. It stays on this iPhone.',
        NSPhotoLibraryUsageDescription: 'Jarvis reads a photo you pick, on this iPhone. Nothing is uploaded.',
        NSCameraUsageDescription: 'Jarvis can read a photo you take, on this iPhone. Nothing is uploaded.',
        NSFaceIDUsageDescription: 'Face ID opens your Jarvis wallet for each payment. The recovery phrase stays on this iPhone.',
        LSApplicationQueriesSchemes: ['whatsapp'],
        ITSAppUsesNonExemptEncryption: false
      }
    },
    android: {
      package: 'com.thomasblc.jarvis',
      versionCode: 1,
      // Only what a tool uses. SMS: Jarvis sends the text itself after the user's yes, and reads
      // the inbox for read_messages. Photos go through the system picker (no storage permission).
      // Calendar and contact writes: save_contact, create_event, change_event, after the user's yes.
      permissions: [
        'android.permission.RECORD_AUDIO',
        'android.permission.ACCESS_COARSE_LOCATION',
        'android.permission.ACCESS_FINE_LOCATION',
        'android.permission.READ_CONTACTS',
        'android.permission.SEND_SMS',
        'android.permission.READ_SMS',
        'android.permission.WRITE_CONTACTS',
        'android.permission.READ_CALENDAR',
        'android.permission.WRITE_CALENDAR'
      ],
      blockedPermissions: [
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
        'android.permission.READ_MEDIA_AUDIO',
        'android.permission.SYSTEM_ALERT_WINDOW',
        'android.permission.POST_NOTIFICATIONS'
      ],
      // Captured messages, the P2P identity and mail settings must not go to Google backups.
      allowBackup: false
    },
    plugins: [
      '@qvac/sdk/expo-plugin',
      ['expo-build-properties', { ios: { deploymentTarget: '17.0' }, android: { minSdkVersion: 29, buildArchs: ['arm64-v8a'], enableMinifyInReleaseBuilds: true, enableShrinkResourcesInReleaseBuilds: true } }],
      ['./plugins/withSigningTeam', { teamId: 'ABCDE12345' }],
      './plugins/withAndroidJarvis'
    ]
  }
}
