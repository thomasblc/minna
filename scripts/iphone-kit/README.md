# Jarvis on your iPhone (prototype)

Jarvis is a voice assistant that runs entirely on the iPhone, on QVAC models: TranscribePsy listens, BotPsy decides and calls tools, Supertonic speaks, VisionPsy reads photos. Nothing goes to a cloud AI. This kit is the source code: you build the app on your own Mac and install it on your own iPhone with Xcode. No App Store, no TestFlight.

If you use Claude Code: open Claude Code in this folder and say "follow the README to install Jarvis on my iPhone". The steps below are written for it. A few steps need you (signing in Xcode, tapping on the iPhone); Claude Code will tell you when.

## What you need

- A Mac with Xcode (tested with Xcode 27.2), signed in with your Apple ID (Xcode > Settings > Accounts).
- Node.js 22 or newer and CocoaPods (`brew install node cocoapods`).
- An iPhone with iOS 17 or later and 4 GB of RAM or more (reference phone: iPhone 13), about 3 GB of free storage, and a USB cable.
- An Apple developer account. A free Apple ID works, but the app stops opening after 7 days (build it again to renew). A paid account (personal or company) lasts a year.
- About 6 GB of free disk on the Mac (dependencies and the build).

## What works on the iPhone

| Works | How |
|---|---|
| Talk or type | hold the button to talk; Jarvis answers out loud |
| Weather, where am I, web search | no account, no key |
| Routes with a map | Apple Maps, drawn in the chat |
| Contacts: numbers, addresses, birthdays | read on the phone, never sent anywhere |
| SMS and WhatsApp | Jarvis writes the message, opens the app with it, you tap Send (iOS does not let an app send for you) |
| Email | optional: Settings > Email, your address and an app password (stored in the iOS Keychain) |
| Questions about a photo | pick or take a photo |
| Friends' Jarvis (peer to peer) | Settings > Friends: invite code to exchange; "Is Marc free tomorrow?" asks their Jarvis |
| Calendar and contact changes | new: read the calendar, create, move or cancel events, add or edit contacts. Every change shows a card and waits for your "yes". Not yet tested on an iPhone: try it on a test event or contact first |

Not in this kit: image generation (its model is not included), a wake word ("Jarvis" while the app is closed), reading your messages or your screen (iOS does not allow either).

English works best. French requests sometimes get an answer without the tool they need.

## A note on security

If your rules ask you to review outside code before running it, read it first (the app is in `mobile/src`, the shared logic in `core/`). `npm install` fetches public packages from npm (`@qvac/*`, Expo, React Native). Building for a physical iPhone needs Xcode on your Mac, so it cannot run inside a container.

## Steps (for Claude Code)

Keep the folder layout: `mobile/` and `core/` must stay side by side (the app imports `../core`). Run commands from `mobile/` unless said otherwise. Do not run `expo prebuild` with `--platform android`, and do not try Expo Go: Jarvis is a native build.

1. **Check the tools.** `xcodebuild -version`, `node -v` (22 or newer), `pod --version`. If one is missing, tell the user what to install and stop.

2. **Install the dependencies.** In `mobile/`: `npm install`. About 3 GB, a few minutes. Warnings about peer dependencies are expected.

3. **Use your own app id.** In `mobile/app.config.js`, change `ios.bundleIdentifier` from `com.thomasblc.jarvis` to something unique for the user, for example `com.<their-name>.jarvis` (lowercase letters, digits and dots). The original id belongs to another team and will not sign.

4. **Generate the iOS project.** In `mobile/`: `npm run prebuild`. This creates `ios/` and installs the pods (a few minutes).

5. **Choose the signing team (needs the user, once).** Open `mobile/ios/Jarvis.xcworkspace` in Xcode (`open ios/Jarvis.xcworkspace`). Ask the user to: select the Jarvis project, then the Jarvis target, open Signing & Capabilities, tick "Automatically manage signing", and pick their team. Then read the team ID that Xcode saved (`grep -m1 DEVELOPMENT_TEAM ios/Jarvis.xcodeproj/project.pbxproj`) and put it in `mobile/app.config.js`, in the plugin line `['./plugins/withSigningTeam', { teamId: '...' }]`, replacing `ABCDE12345`. From then on, every prebuild keeps the user's team.
   - If signing fails because of the "Increased Memory Limit" entitlement (some free accounts cannot use it), remove the `entitlements` line from `ios` in `app.config.js` and run `npm run prebuild` again. The app still runs, but iOS may close it sooner when memory is short.

6. **Prepare the iPhone (needs the user).** Plug the iPhone in, unlock it and tap Trust. Turn on Developer Mode: Settings > Privacy & Security > Developer Mode, then restart the phone and confirm. Check that the Mac sees it: `xcrun devicectl list devices`.

7. **Build and install.** In `mobile/`: `npx expo run:ios --device --configuration Release`, and pick the iPhone. Release puts the app's code inside the app, so no development server is needed. The first build takes 10 to 20 minutes. If the command cannot pick the device, build from Xcode: Product > Scheme > Edit Scheme > Run > Build Configuration: Release, choose the iPhone at the top, press Run.

8. **First launch (needs the user).** With a free Apple ID, iOS first refuses to open the app: Settings > General > VPN & Device Management > the developer certificate > Trust. Open Jarvis on Wi-Fi: it downloads its models once (about 0.9 GB, a progress line shows it). Each permission (microphone, location, contacts, calendar) is asked the first time a request needs it; Settings > Access shows them all, with an Allow button for each.

9. **Try it.** "What's the weather like here today?", "How long to walk to the nearest pharmacy?", "Who is the CEO of Tether?", "What is Luca's phone number?" (with a real contact name), "Text Luca I'm on my way" (opens Messages with the text), "What's on my calendar tomorrow?".

## If something goes wrong

| Problem | Fix |
|---|---|
| `No profiles for 'com.thomasblc.jarvis'` or a signing error | step 3 (own bundle id) and step 5 (own team) |
| The app does not open after 7 days | free Apple ID: run step 7 again |
| "Untrusted Developer" | step 8 |
| The phone is not listed | cable, unlocked phone, Trust, Developer Mode on (step 6) |
| Model download stops | Wi-Fi and storage; reopen the app, it continues |
| The app closes during a request | memory: close other apps; a 4 GB iPhone is the minimum |
| `pod install` errors | `cd ios && pod install --repo-update`, then step 7 |
| Build error about `../core` | `mobile/` and `core/` are not side by side |

To remove Jarvis, delete the app from the iPhone. Its models and data go with it.

## Privacy

Everything Jarvis hears, reads and says stays on the iPhone. The only network calls are the model download (Hugging Face and QVAC's model registry), weather, web search and map tiles, and the email and friends features when you turn them on. The app keeps a log (`jarvis.log` in its own storage) that can contain what it read for you: it never leaves the phone and is deleted with the app.
