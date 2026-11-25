#!/bin/bash
# The wallet demo, filmed: the Wallet tab, a USD₮ send asked in words, the card, "yes", the owner's
# fingerprint (the system prompt is black on the recording: Android forbids recording it), then the
# Wallet tab again. Test network only. The owner must be at the phone for the fingerprint.
#   TO=0x... AMOUNT=10 bash eval/android-wallet-demo.sh
set -u
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/recordings/wallet-demo-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"; STEPS="$OUT/steps.log"; LIVE="$OUT/jarvis.log"
now () { python3 -c 'import time; print(f"{time.time():.2f}")'; }
T0=$(now)
mark () { echo "$(python3 -c "print(f'{$(now) - $T0:.2f}')") $*" | tee -a "$STEPS"; }
# Taps an element found on screen by its text (or the text field).
tapon () {
  adb shell uiautomator dump /sdcard/ui-d.xml >/dev/null 2>&1
  local xy; xy=$(adb shell cat /sdcard/ui-d.xml | python3 -c "
import re,sys,html
s=sys.stdin.read(); want=sys.argv[1]
pat=r'class=\"android.widget.EditText\"[^>]*bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"' if want=='@input' else r'text=\"'+re.escape(want)+r'\"[^>]*bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"'
m=re.search(pat,s); print((int(m[1])+int(m[3]))//2,(int(m[2])+int(m[4]))//2) if m else print('')" "$1")
  [ -n "$xy" ] && { adb shell input tap $xy; return 0; }
  return 1
}
# Up to 4 tries, 1 s apart (a sheet sliding in is not in the dump yet).
tapwait () { for _ in 1 2 3 4; do tapon "$1" && return 0; sleep 1; done; mark "MISSING $1"; return 1; }
typed () {
  tapwait @input || return 1; sleep 0.6
  adb shell input keycombination 113 29; adb shell input keyevent 67
  adb shell input text "$(python3 -c 'import shlex,sys;print(shlex.quote(sys.argv[1].replace(" ","%s")))' "$1")"
  sleep 0.4; adb shell input keyevent 66
}
adb logcat -c; adb logcat -s Jarvis:I > "$LIVE" 2>&1 & LC=$!
adb shell monkey -p com.thomasblc.jarvis -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 3
scrcpy --no-window --record="$OUT/screen.mkv" --max-size=1280 --no-audio --video-bit-rate=8M > "$OUT/scrcpy.log" 2>&1 & SC=$!
sleep 3; T0=$(now); mark RECORDING; sleep 1
mark "STEP wallet-before"; tapwait Settings; sleep 1.5; tapwait Wallet; sleep 4.5; adb shell input keyevent KEYCODE_BACK; sleep 1.5
mark "STEP ask"; typed "Send ${AMOUNT:-10} USDT to $TO"
for _ in $(seq 1 90); do sleep 1; grep -q "waits for yes: wallet" "$LIVE" && break; done
grep -q "waits for yes: wallet" "$LIVE" || { mark "NO CARD: stopping"; kill -INT $SC; kill $LC; exit 1; }
mark "CARD"; sleep 3
mark "STEP yes"; typed "Yes, send it."
for _ in $(seq 1 120); do sleep 1; grep -q "WALLET " "$LIVE" && break; done
mark "DONE $(grep 'WALLET ' "$LIVE" | tail -1 | sed 's/.*Jarvis  : //')"; sleep 4
mark "STEP wallet-after"; tapwait Settings; sleep 1.5; tapwait Wallet; sleep 2; tapwait Refresh; sleep 5; adb shell input keyevent KEYCODE_BACK; sleep 1.5
mark END
kill -INT $SC; sleep 3; kill $LC 2>/dev/null
echo "$OUT"
