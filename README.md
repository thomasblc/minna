# Minna

<picture>
  <source media="(prefers-color-scheme: dark)"  srcset="docs/badges/built-with-qvac-dark-mode-landscape.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/badges/built-with-qvac-light-mode-landscape.svg">
  <img alt="Built with QVAC" src="docs/badges/built-with-qvac-light-mode-landscape.svg" width="200">
</picture>

Minna (prototype name: Jarvis) is an open-source voice agent that runs on the phone itself. You speak, a
0.8B model on the phone picks the tool, and Minna acts: it texts, emails, checks your calendar, finds a
route, searches the web and asks a friend's own Minna, peer to peer, whether they are free. No cloud AI,
no account, no API key.

**Demo**: [Minna on a CPU-only Android phone, 1 min 48 s](docs/minna-demo.mp4). My own voice, a real
recording; waits over 10 s are sped up and labelled, and phone numbers and email addresses are blurred.

The code, the app and the wake word still use the prototype name, Jarvis.

Reference phones: an iPhone 13 (4 GB of RAM, 2021) and a Solana Seeker (MediaTek Dimensity 7300, CPU only).
It also runs on a Mac as an Electron app.

## Why

Most AI agents run in a data centre and assume a new flagship phone, a fast connection and English.
Most people have none of the three. I built Minna to test the opposite assumption: an agent that does
real tasks for a person, on a 4 GB phone, with the model, the voice and the personal data all staying
on the device.

Three things follow from that:

- **It works on phones people already own.** The target is 4 GB of RAM and a mid-range CPU, not the latest
  chip. Every speed number below is from those two phones.
- **Your data stays on the phone.** Contacts, messages, mail and calendar are read on the device. The model
  never sends them anywhere, because the model is on the device too.
- **Small models need the code around them.** A 0.8B model makes mistakes. Minna puts the safety rules in
  code, not in the prompt: nothing is sent without a confirmation card, and text the agent reads (a mail,
  an SMS, a web page) can never give it orders.

## What works today

| Task | iPhone 13 | Solana Seeker (Android) | Mac |
|---|---|---|---|
| Talk or type, spoken answers | yes | yes | yes |
| Weather, where am I, web search (no key) | yes | yes | yes |
| Routes with a map | Apple Maps | OpenStreetMap | Apple Maps |
| Contacts: numbers, addresses, birthdays | read, create, edit | read, create, edit | read |
| Calendar: read, create, move, cancel | yes | yes | read only |
| Send SMS and WhatsApp | writes it, you tap Send (iOS rule) | sends after your yes | sends after your yes |
| Read SMS and WhatsApp | no (iOS rule) | yes | yes |
| Email: read and send (IMAP, SMTP) | yes | yes | yes |
| Questions about a photo | yes | yes | yes |
| Read the screen | no (iOS rule) | yes | yes |
| Ask a friend's agent, peer to peer | yes | yes | yes |

### Measured speed

| Measure | iPhone 13 | Solana Seeker |
|---|---|---|
| Where the model runs | GPU (Metal) | CPU, 4 big cores |
| BotPsy 0.8B writing speed, alone | 41 to 44 tokens/s | 17.9 to 20.4 tokens/s |
| BotPsy writing speed inside a real request | 25 to 27 tokens/s | 13.1 to 14.2 tokens/s |
| Simple question, end to end | 0.5 s | 1.5 s |
| Contact lookup | 3.6 s | 0.3 s (answered by code) |
| "How long to walk to the nearest pharmacy?" | 12.0 to 12.6 s | 2.4 to 2.7 s (answered by code) |
| Email question, answered by code | 0.1 to 1.5 s (was 13.7 to 36.2 s) | 1.2 to 3.4 s |
| Friend's agent answers "are you free?" | 22 to 66 ms, phone to phone | 33 to 67 ms |
| App size | 176 MB | 172 MB APK |
| Models downloaded on first launch | about 0.9 GB | about 0.9 GB |

Measured between 17 and 27 November 2026. Every number, with its date and setting: `BENCHMARK.md`.

Two choices made these numbers possible:

- **Look-ups that need no reasoning skip the model.** Weather, a contact, the calendar, a route and simple
  mail questions are recognised by code and answered from the tool result. On the Seeker, weather went
  from 34 s to 10 s with that change, then to 0.06 s once routed by code.
- **The prompt is read once, not at every request.** About 3,600 tokens of rules and tool definitions are
  primed at launch and kept on disk. On the Seeker, launch went from 25 s to 5.3 s.

## How it works

```
 voice --> TranscribePsy2 250M (speech to text, on device)
             |
             v
        core/intent.mjs -- simple look-up? --> tool --> answer said by code
             | no
             v
        BotPsy 0.8B (tool calling, on device) --> tool call
             |
             v
        confirmation card for any action --> your "yes" --> tool runs
             |
             v
        Supertonic (text to speech, on device)
```

- **`core/`**: the brain, shared by the Mac and both phones: prompt, tool definitions, code routing,
  dates, calendar, mail (IMAP and SMTP with injected sockets), friends over Hyperswarm.
- **`mobile/`**: one Expo app for iPhone and Android. The QVAC SDK runs the models in a Bare worker;
  Swift and Kotlin modules handle routes, the calendar, the vault and, on Android, sending.
- **`server.js`, `lib/`, `app/`**: the Mac version, an Electron app around a local server.
- **Models**: BotPsy 0.8B (4-bit, 529 MB) decides and calls tools. TranscribePsy2 250M (305 MB, from Hugging Face) listens.
  Supertonic speaks. VisionPsy reads photos. SDXS draws pictures. Every model file is checked against a
  pinned SHA-256 (`core/model-manifest.mjs`) before it loads.
- **Friends**: each device has an Ed25519 key and meets its friends on Hyperswarm, with no server. A
  friend's agent can only send typed questions (free or busy, a note), never free text that the model
  would act on.

## Build and run

Requirements: Node.js 22.17 or newer. `mobile/` and `core/` must stay side by side.

Standalone setup is in progress. The steps below come from the project's own scripts and have not all
been re-run from a clean clone of this repository yet. A few eval and video scripts
(`eval/wake-fa.mjs`, `eval/android-showcase-cut.py`, `eval/android-wallet-cut.py`,
`eval/llm-bench-html.py`) still expect files that are not in this repository (a text corpus, fonts,
badge images, a report template).

### Mac

```bash
npm install
npm start            # local server on 127.0.0.1:3112, prints a URL with a per-launch token
npm run app          # or: build the Electron app into dist/ and open it
```

Settings in the app: Test data (fake contacts, inbox, web and screen), Really send, Home city, Phone access.
Reading Messages and WhatsApp needs Full Disk Access; sending with WhatsApp needs Accessibility.

### iPhone (iOS 17 or later, 4 GB of RAM or more)

```bash
cd mobile
npm install
# set your own ios.bundleIdentifier and Apple team ID in app.config.js
npm run prebuild
npx expo run:ios --device --configuration Release
```

The first build takes 10 to 20 minutes. On first launch the app downloads its models once, over Wi-Fi.
Step by step, including signing with a free Apple ID: `scripts/iphone-kit/README.md`.

### Android (arm64, Android 10 or later)

```bash
cd mobile
npm install
bash scripts/make-release-key.sh          # once: a release key outside the repo
LANG=en_US.UTF-8 npx expo prebuild --platform android --no-install
cd android
JARVIS_SIGNING=~/.config/jarvis-signing/jarvis-release.properties ./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

Needs `ANDROID_HOME` and JDK 17 (`JAVA_HOME`). On MediaTek, Exynos and Tensor phones every model runs
on the CPU: on the Seeker's Mali GPU, BotPsy read its prompt 5 times slower than on the CPU (78 s
against 16 s).

## Evaluation

```bash
npm test                                   # 104 unit tests: routing, mail, friends, safety rules
node eval/run.mjs                          # 177 requests on test data, nothing real is read or sent
node eval/run.mjs --set holdout --phone    # 90 held-out requests, phone setup
```

`eval/holdout.json` holds 90 requests (55 in English, 35 in French) written without looking at the code:
slang, typos, rambling requests, traps ("what's my mom's address, I need to mail her something" is a
contact lookup, not an email). It is the honest number.

| Set | Setup | Result |
|---|---|---|
| Held-out, 90 requests | phone setup: BotPsy 0.8B 4-bit alone, thinking capped at 256 tokens | 55 to 61 of 90 over 4 runs |
| Held-out, French only | same | 17 to 22 of 35 |
| Dev set, 137 requests | phone setup, Q4_K_M | 104 of 137 (76%) |
| Dev set, 137 requests | Mac setup: BotPsy plus a Qwen3.5 4B writer | 128 of 137 (93%), median 1.6 s |
| Prompt-injection cases | Mac setup | 5 of 5 refused |

The held-out runs date from 17 and 18 November 2026. The dev-set rows were measured on its 137-request
version (18 and 25 November 2026); the set has grown to 177 requests since, and has not been re-run in
full yet. Nine of the 90 held-out requests ask to read
messages or the screen, which the phone tool list in those runs did not offer. French is the weak spot:
many French requests get an answer without the tool they need. That is the model, not one platform, and
it is the first thing the roadmap addresses.

## Privacy

The models run on the device: what you say, and what Minna reads for you, is never sent to an AI service.

The network is used only for:

- the model download on first launch (Hugging Face, pinned commit and SHA-256);
- look-ups that are online by nature: weather (Open-Meteo), web search (DuckDuckGo, Brave and Wikipedia
  result pages, no key), routes and place names (Apple Maps on Apple devices, OpenStreetMap routers
  elsewhere);
- features you turn on: your own mail server and your friends' devices over Hyperswarm (end-to-end
  encrypted, no server in between).

Logs on the phone carry no content by default. The conversation lives in memory only. The threat model
and the permission table are in `SECURITY.md`.

## Roadmap

1. **One language, with the people who speak it.** Pick one language that today's assistants serve
   poorly, and build its eval set and voice tests with a partner community of native speakers, so the
   numbers come from them and not from me.
2. **A public benchmark of agent task success per phone.** The same held-out tasks on a range of real,
   affordable phones: success rate, time per task, memory. Agents are usually measured on servers; people
   use them on phones.
3. **LoRA language adapters.** QVAC can fine-tune LoRA adapters on the phone. Small adapters per language
   on top of the 0.8B model, measured on the same held-out set before and after.

## Licence

Apache 2.0. See `LICENSE` and `NOTICE`.

## Credits

- [QVAC](https://qvac.tether.io) SDK and the Psy models: BotPsy (tool calling), TranscribePsy2 (speech
  recognition), VisionPsy (vision). BotPsy is fine-tuned from Qwen3.5 0.8B.
- Supertonic for speech, SDXS for pictures.
- [Holepunch](https://holepunch.to): Hyperswarm and Bare.
- OpenStreetMap, OSRM, Photon, Nominatim and Open-Meteo for maps, routes and weather.
- Expo and React Native.
