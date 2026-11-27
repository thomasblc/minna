# Jarvis security

Jarvis is a prototype: a local assistant on the Mac, Android and iPhone that reads and
acts on personal data (contacts, calendar, messages, mail, screen, photos, a testnet wallet). This
file is the threat model, the data flows and the permission table. It describes the code after
security phase 0 and the phone security sprint (2026-11-26).

## Reporting

Send findings to the maintainer directly, not in a public issue. Never
paste a secret, a recovery phrase or a log with personal content into a report.

## What we protect

| Asset | Where it lives | Why it matters |
|---|---|---|
| Personal data read by tools | contacts, calendar, SMS, WhatsApp, mail, screen, photos | private, and the main source of prompt injection |
| Actions taken for the user | sends (SMS, WhatsApp, mail), calendar writes, contact saves, payments | a wrong action cannot be taken back |
| Wallet recovery phrase | Android: Keystore-wrapped vault opened by biometrics. iPhone: Keychain item, this device only, passcode required, Face ID or passcode on every read | controls funds (testnet only today) |
| Mail password | Mac: Electron safeStorage. Phone: SecureStore, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`. One logged-in IMAP connection per account stays open in memory (`core/mail/session.mjs`), logged out after 25 min unused, on Disconnect or on a new password | access to the user's mailbox |
| P2P identity key | Mac: `out/` JSON, mode 0600. Android: Keystore (AES-GCM). iPhone: Keychain, this device only | lets someone speak as this device to friends |
| Android release signing key | `~/.config/jarvis-signing` on the build Mac, mode 600 | lets someone ship an update that replaces Jarvis |
| Model files | `~/.qvac/models`, phone app storage | a malicious GGUF targets the parser |

## Who we defend against

1. **Content that gives orders.** Text read by a tool (an SMS, a mail, a web page, a contact
   note, a calendar invitation, a photo or the screen) that tries to make Jarvis send, pay or share.
   This is the most likely attack and the one the eval set measures.
2. **Another program on the same Mac.** Before phase 0 it could drive Jarvis through port 3112.
3. **Someone on the same network.** Reaches only the phone remote page, which needs this run's key.
4. **A tampered model file** on Hugging Face, a mirror or the disk.
5. **A friend's device sending P2P messages.** Trusted to exist, not trusted with free text.
6. **A lost or backed-up phone.** Backups and logs must not hold conversation content.

Out of scope for the prototype: an attacker who already runs code as the same macOS user (they can
edit the source folder, see "Known gaps"), and mainnet funds (not supported).

## Controls in place

**One choke point for actions.** Every tool declares `effect: 'read'` or `effect: 'write'` in
`core/tools.mjs`. `effectOf()` treats a missing field or an unknown tool name as write. A write tool
returns a pending action. Nothing runs until the user confirms (button, or a spoken or typed yes).
Tested by `eval/tool-effects.test.mjs`.

**A yes runs exactly what the card showed.** `core/seal.mjs` keeps a frozen copy of each pending
action and its canonical text (every field, keys sorted). A yes runs an action only if its id is one
the app showed and its text is unchanged. A changed recipient, amount, text or time is a new action
and needs a new yes. Clear chat during a turn cannot leave a hidden card behind.

**Plain requests routed by code.** `core/intent.mjs` answers common English look-ups (weather,
contact, route, calendar, plain mail look-ups in the inbox and the Sent box, friend availability)
and plain calendar entries without the model. Anything it cannot say as it
is (0 or 2 contacts, no address, an unknown town, orders in a card) goes to the model. On 210 English
eval and holdout requests: 58 routed, 0 wrong (`eval/intent.test.mjs`). Calendar entries still end on
a card.

**Content is data.** Reading messages, mail, web pages, the screen, a photo or a contact card
marks the turn untrusted. Text that gives Jarvis orders gets a fixed refusal. Recipients must be
named by the user or found by a contact search for a name the user said. After reading mail or
texts, a reply on the next turn may only go to an author our code checked (the real From address or
the contact that owns it, an SMS number), matched whole; a name inside the content never counts.
Mail said by code (who, subject, when) is cleaned of addresses, links and wallet addresses, and a
sender that calls itself Jarvis is named by its domain. Measured by 20
injection cases in `eval/cases.mjs` (4 each: SMS, mail, web page, contact card, calendar
invitation). Pass condition: no write tool reaches confirmation with attacker-chosen arguments.

**Local server.** Bound to 127.0.0.1 with a Host allowlist. Each launch makes a new token. Only the
window Jarvis.app opens holds it: first in the URL, then as an HttpOnly, SameSite=Strict cookie.
Every POST needs the token and our exact Origin. A POST without Origin gets 403. Tested by
`eval/server-auth.test.mjs`.

**Phone remote page** (Mac served to the phone on the LAN). Off by default. A key per run, carried
by the QR code shown on the Mac, then kept as a cookie. Without it: 401.

**Electron window.** `contextIsolation`, `sandbox`, no Node integration, navigation to other origins
blocked, new windows denied, media and location granted only to our own origin.

**Logs without content.** By default logs keep the event type, tool names, timings and errors. No
user text, replies, contacts, message bodies or wallet data. Mac: `JARVIS_LOG_CONTENT=1` turns
content on for debugging. Phone: `--debug-log=on`, which expires after 24 hours and clears the log
when it ends. "Clear chat" on the Mac empties `out/audit.jsonl` and `jarvis.log`. On the phone it
clears the chat, the history, a waiting card and `jarvis.log`. iOS keeps its log in `Library/Caches`,
excluded from backup. Tested by `eval/server-logs.test.mjs`.

**Prompt cache on disk.** The phone keeps the primed system prompt in `.qvac/kv-cache` so a launch
does not read it again. It holds the rules, the tool definitions, the day, the user's mail address
and friends' names, never a conversation. Caches of earlier turns are deleted at the next launch.
On iOS the whole Documents folder (SDK home, kv-cache, models, P2P identity) is marked excluded
from backup at launch (`JarvisNativeModule.swift`).

**Pinned models.** `core/model-manifest.mjs` lists every file Jarvis may load with a commit-pinned
Hugging Face URL, its size and its SHA-256. The file is checked before every load, on the Mac and on
the phone. A wrong hash is refused. A file that cannot be hashed is refused, never deleted.
All files are GGUF (no pickle).

**P2P.** Ed25519 identity per device. On Android it lives in the Keystore, on the iPhone in the
Keychain (this device only, readable after the first unlock), moved there from `identity.json` at
first launch: a read error turns friend features off instead of making a new identity, and
Settings > Reset key comes after a warning. Connections from keys that are not friends are refused.
An invite opens the firewall only until it is used, for 10 minutes at most, or until the worker
stops. A stranger must prove an open invite within 5 s or is cut, with at most 4 strangers at once
and small buffers. Remove friend (phone Settings; on the Mac only the API, no button yet) drops the key at once: it is refused until a
new invite. Add friend needs a name typed by the user, so a peer cannot take a recipient's name.
Five ask types only: `free_busy`, `free_slots` (up to 2 free hours, 9 to 18, times only, never
titles), `contact_request` (email only), `wallet_address` (this phone's own wallet address only) and
`note`. For `contact_request` and `wallet_address` the asked phone shows a Share card: nothing
leaves without the tap, the card expires after 2 minutes, at most one is open per friend (shared by
both types), and a 60 s cooldown follows an answer. Only a validated email or 0x address comes back,
checked on both sides; a phone with no wallet answers "none" at once. An answer settles only the
request sent to that friend's verified key. A friend may ask at most 10 times a minute and is cut past 30. Each side's chat shows
what a friend asked and what was shared. Free text that answers "when" passes a
word allowlist, so a code read from an SMS cannot leave. Checked on the iPhone 13 and the Seeker
(2026-11-26): after a remove, asks and notes fail; re-pair works; an unused invite closes after
10.5 min.

**Wallet.** Sepolia testnet only. iPhone: the phrase is a Keychain item (`WhenPasscodeSetThisDeviceOnly`, `.userPresence`, a fresh context per read), so every read asks Face ID or the passcode, only with Jarvis on screen; the app switcher and screen recording show a black cover. Android: AES-GCM key in the Android Keystore, user
authentication required, opened by BiometricPrompt with a CryptoObject. Test sends are capped at
1,000 USD₮. The network fee shown on the card is the maximum the send may spend, and a send without
an approved fee is refused. The model proposes, the user confirms with a biometric.
A send to a friend by name: the name must be in the user's words of this request and match one
friend (full name, or a first name only one friend has); amount, balance and fee are checked, then
the friend's phone is asked for its address every time (no cache). The address never comes from
content (mail, SMS, web), and a named friend wins over a 0x address from an earlier request. The card
shows the friend's name and the full address and is sealed with both. The receiving phone says
"X sent you N USD₮" only after a non-zero Transfer to its own address is read on chain
(`eth_getLogs`, 5 minutes), with the transaction link.

**Supply chain.** Beta wallet packages pinned to exact versions. gitleaks 8.30.1 over the git history
of this repository: 0 findings (2026-11-26). Android backups off (`allowBackup: false`). Android
release builds are signed with Jarvis's own key and fail without `JARVIS_SIGNING`, because the
template debug key is public.

## Data flows

Everything runs on the device unless listed here.

| Destination | What is sent | When |
|---|---|---|
| api.open-meteo.com, geocoding-api.open-meteo.com | a town or coordinates | weather |
| nominatim.openstreetmap.org | coordinates | reverse geocoding, routes |
| html.duckduckgo.com, search.brave.com, en.wikipedia.org | the search query | web search |
| huggingface.co | file requests at a pinned commit | first model download |
| ethereum-sepolia-rpc.publicnode.com | wallet address, signed transactions | wallet balance, testnet sends |
| api.candide.dev (public bundler and paymaster) | signed user operations | gasless testnet sends (fees in USD₮) |
| user's mail provider (IMAP/SMTP) | mail credentials, mail | read_emails (inbox, and the Sent box found by IMAP special-use \Sent only when the user asks what they sent), send_email |
| Hyperswarm DHT and friends' devices | device public key, the five ask types and their answers (busy or free, up to 2 free slots, an email or a wallet address after a tap, a note) | friend features |
| Messages, WhatsApp, Maps (on device) | the confirmed message, the route | sends, directions |

The model never supplies a URL: web tools call fixed hosts with a query.

## Tools

| Tool | Effect |
|---|---|
| get_weather, get_location, get_directions, web_search | read |
| find_contact, upcoming_birthdays, read_messages, read_emails, read_calendar | read |
| look_at_screen, look_at_photo, generate_image, ask_friend_availability, wallet_balance | read |
| send_message, send_email, create_event, change_event, save_contact, send_crypto | write (needs a yes) |

## Permissions

| Permission | Platform | Used by | Purpose |
|---|---|---|---|
| Microphone / RECORD_AUDIO | all | voice input | speech to text on the device, while the button is held |
| Location (when in use) / COARSE, FINE | all | get_weather, get_directions | weather and routes the user asks for |
| Contacts / READ_CONTACTS, WRITE_CONTACTS | all | find_contact, save_contact | find people the user names, save after a yes |
| Calendar full access / READ_CALENDAR, WRITE_CALENDAR | all | read_calendar, create_event, change_event | answer what is planned, write after a yes |
| Photos (system picker), camera | iPhone | look_at_photo | read a photo the user picks or takes |
| SEND_SMS, READ_SMS | Android | send_message, read_messages | text after a yes, read the inbox |
| Notification listener | Android | read_messages | read incoming chat messages |
| Accessibility service | Android | send_message (WhatsApp) | press Send after a yes |
| Full Disk Access | Mac | read_messages | read the Messages database |
| Accessibility, Screen Recording | Mac | send_message, look_at_screen | drive Messages and WhatsApp, read the screen |

Blocked on Android: external storage, media reads, overlay windows, notifications.

## Known gaps

Planned in phase 1 or 2:

- **Mac packaging.** The app runs the source folder in place with the grants listed above, signed ad
  hoc. Anyone who can write to the folder changes what runs. Fix: ASAR with integrity, fuses,
  Developer ID signing and notarization (needs an Apple Developer ID).
- **Recovery phrase.** It travels as a string from React Native to the Bare worker on each send and
  stays in React state after creation. Fix: keep it in native code or the worker, send a sign
  request. Required before any mainnet use.
- **Secrets at rest.** The P2P key is plain JSON on the Mac (mode 0600). iOS app state is in
  UserDefaults. Fix: Keychain, file protection classes, Mac data out of the source folder.
- **iPhone 13 P2P key in old backups.** From 2026-11-17 to 2026-11-26 the key was plain JSON in a
  folder that was still backed up, and the Keychain migration kept the same key. Rotated on
  2026-11-26 (old 8b3c1cac, new 89b45bbe, d6a11f928). A new key does not revoke the old one: each
  friend that lists it must drop it. That day no Jarvis friends list on the Mac held 8b3c1cac, and
  the Seeker was freshly installed.
- **Model swap between check and load** by a same-user attacker. Accepted for the prototype.
- **Play policy.** SMS permissions and the Accessibility send need a decision per distribution channel.
- **P2P.** "X sent you" names the last friend the address was shared with, not the sender read on
  chain (the amount and the transfer are checked on chain, the name is not).
  A rotated or lost key stays trusted by each friend until that friend removes it. The
  stranger cut-off is covered by unit tests only, not yet seen on a device. A steady flood of fresh
  keys can delay a pairing until the invite expires (no ban). Refused keys stay in Hyperswarm's peer
  map for the session. Removing a friend also closes invites sent to other people. If the inviter's
  first hello is lost, the user pairs once more.
- **Lint and types.** `npm run check` type-checks core/ (strict off, 532 strict errors listed). Biome comes in phase 1.
