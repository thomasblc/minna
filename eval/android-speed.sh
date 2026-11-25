#!/bin/bash
# Speed bench on the Android phone, no video, no confirmations: types a few look-ups and prints each
# turn's time and model passes. Jarvis must be open and primed. Reads only, nothing is sent.
#   bash eval/android-speed.sh [label] ["question" ...]   (questions replace the default six)
set -u
# Never type into a locked phone (the text would go to its lock screen as unlock attempts).
locked () { adb shell dumpsys window | grep -q "isKeyguardShowing=true"; }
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
  locked && { echo "phone locked: stopping"; break; }
  n=$(turns)
  # The text field, found on screen each time (a fixed tap once landed on a card's Send button).
  xy=$(adb shell uiautomator dump /sdcard/ui-in.xml >/dev/null 2>&1; adb shell cat /sdcard/ui-in.xml | python3 -c "import re,sys;s=sys.stdin.read();m=re.search(r'class=\"android.widget.EditText\"[^>]*bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"',s);print((int(m[1])+int(m[3]))//2,(int(m[2])+int(m[4]))//2) if m else print('')")
  [ -n "$xy" ] || { echo "no text field on screen"; continue; }
  adb shell input tap $xy; sleep 0.6
  adb shell input keycombination 113 29; adb shell input keyevent 67
  adb shell input text "$(python3 -c 'import shlex, sys; print(shlex.quote(sys.argv[1].replace(" ", "%s")))' "$q")"
  sleep 0.4; adb shell input keyevent 66
  for _ in $(seq 1 60); do sleep 2; [ "$(turns)" -gt "$n" ] && break; done
  sleep 3
done
kill $LC
echo "== $LABEL"
grep -E "TRACE step|TRACE tool|TURN|ROUTE" "$LOG" | sed -E 's/^.*Jarvis  : //' | cut -c1-170
