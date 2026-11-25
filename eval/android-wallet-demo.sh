#!/bin/bash
# The wallet demo, filmed: the Wallet tab, a USD₮ send asked in words, the card, "yes", the owner's
# fingerprint (the system prompt is black on the recording: Android forbids recording it), then the
# Wallet tab again. Test network only. The owner must be at the phone for the fingerprint.
#   TO=0x... AMOUNT=10 bash eval/android-wallet-demo.sh
set -u
# Never type into a locked phone (the text would go to its lock screen as unlock attempts).
locked () { adb shell dumpsys window | grep -q "isKeyguardShowing=true"; }
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/recordings/wallet-demo-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"; STEPS="$OUT/steps.log"; LIVE="$OUT/jarvis.log"
now () { python3 -c 'import time; print(f"{time.time():.2f}")'; }
T0=$(now)
mark () { echo "$(python3 -c "print(f'{$(now) - $T0:.2f}')") $*" | tee -a "$STEPS"; }
# Positions on the Seeker (1200x2670), measured on screenshots: uiautomator stopped answering there
# ("null root node"). Settings remembers its tab, so it opens on Wallet once Wallet was chosen.
SETTINGS="1026 205"; REFRESH="997 1864"; DONE="600 2529"; INPUT="562 2494"
kbd () { adb shell dumpsys input_method | grep -q "mInputShown=true"; }
typed () {
  locked && { mark "LOCKED: not typing"; exit 1; }
  # Tap the text field only when the keyboard is closed (a tap with it open once hit a card's Send).
  kbd || { adb shell input tap $INPUT; sleep 0.8; }
  adb shell input keycombination 113 29; adb shell input keyevent 67
  adb shell input text "$(python3 -c 'import shlex,sys;print(shlex.quote(sys.argv[1].replace(" ","%s")))' "$1")"
  sleep 0.4; adb shell input keyevent 66
}
adb logcat -c; adb logcat -s Jarvis:I > "$LIVE" 2>&1 & LC=$!
adb shell monkey -p com.thomasblc.jarvis -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 3
scrcpy --no-window --record="$OUT/screen.mkv" --max-size=1280 --no-audio --video-bit-rate=8M > "$OUT/scrcpy.log" 2>&1 & SC=$!
sleep 3; T0=$(now); mark RECORDING; sleep 1
mark "STEP wallet-before"; adb shell input tap $SETTINGS; sleep 5; adb shell input tap $DONE; sleep 1.5
mark "STEP ask"; typed "Send ${AMOUNT:-10} USDT to $TO"
for _ in $(seq 1 90); do sleep 1; grep -q "waits for yes: wallet" "$LIVE" && break; done
grep -q "waits for yes: wallet" "$LIVE" || { mark "NO CARD: stopping"; kill -INT $SC; kill $LC; exit 1; }
mark "CARD"; sleep 3
mark "STEP yes"; typed "Yes, send it."
for _ in $(seq 1 120); do sleep 1; grep -q "WALLET " "$LIVE" && break; done
mark "DONE $(grep 'WALLET ' "$LIVE" | tail -1 | sed 's/.*Jarvis  : //')"; sleep 20 # the network includes it (about 12 s a block) before the balance is shown again
mark "STEP wallet-after"; kbd && adb shell input keyevent KEYCODE_ESCAPE; sleep 0.5; adb shell input tap $SETTINGS; sleep 2; adb shell input tap $REFRESH; sleep 5; adb shell input tap $DONE; sleep 1.5
mark END
kill -INT $SC; sleep 3; kill $LC 2>/dev/null
echo "$OUT"
