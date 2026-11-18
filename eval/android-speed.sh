#!/bin/bash
# Speed bench on the Android phone, no video, no confirmations: types a few look-ups and prints each
# turn's time and model passes. Jarvis must be open and primed. Reads only, nothing is sent.
#   bash eval/android-speed.sh [label] ["question" ...]   (questions replace the default six)
set -u
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
LOG=$(mktemp)
adb logcat -c
adb logcat -s Jarvis:I > "$LOG" 2>&1 &
LC=$!
turns () { grep -cE "Jarvis  : (TURN|FAST) " "$LOG"; }
Q=(
  "What's the weather like here today?"
  "What's Jarvis Test Luca's phone number?"
  "What is on tomorrow?"
  "How long would it take me to walk to the nearest pharmacy?"
  "Any birthdays this week?"
  "Who is the CEO of Tether?"
)
LABEL=${1:-run}; [ $# -gt 1 ] && { shift; Q=("$@"); }
for q in "${Q[@]}"; do
  n=$(turns)
  adb shell input tap 573 2490; sleep 0.6
  adb shell input keycombination 113 29; adb shell input keyevent 67
  adb shell input text "$(python3 -c 'import shlex, sys; print(shlex.quote(sys.argv[1].replace(" ", "%s")))' "$q")"
  sleep 0.4; adb shell input keyevent 66
  for _ in $(seq 1 60); do sleep 2; [ "$(turns)" -gt "$n" ] && break; done
  sleep 3
done
kill $LC
echo "== $LABEL"
grep -E "TRACE step|TRACE tool|TURN|ROUTE" "$LOG" | sed -E 's/^.*Jarvis  : //' | cut -c1-170
