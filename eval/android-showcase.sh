#!/bin/bash
# Reads what was heard and replied from jarvis.log: needs the debug log on (a signed launch with
# --debug-log=on, 24 hours). Without it the log carries only events and timings.
# The showcase run: every Android feature once, filmed for a <= 90 s cut (eval/android-showcase-cut.py).
# Same driver as android-protocol.sh. Calendar and contacts in test mode only (--pim=test: the local
# "Jarvis Test" calendar, "Jarvis Test ..." contacts kept on the phone); sends go to Thomas only.
#
# The Mac's real-data test, on an Android phone over USB, filmed. Nobody touches the phone: adb types
# the requests (VOICE=1: the Mac's `say` speaks some of them next to the phone after a hands-free
# assistant launch, as a long press on power would), and scrcpy records the screen with the phone's sound.
# The Mac voice is not in the phone's sound: it is mixed into the video afterwards, at the moments
# it was played (steps.log).
#
#   bash eval/android-protocol.sh            # full run, about 12 minutes
#   ONLY="5 6" bash eval/android-protocol.sh # some steps only
#
# Real sends go to Thomas's own card ("Thomas Blanc") only. Step 12 needs a friend Jarvis on the Mac
# Email waits for Thomas's account.
set -u
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/recordings/showcase-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"
STEPS="$OUT/steps.log"
ME="Thomas Blanc"
ONLY="${ONLY:-}"

now () { python3 -c 'import time; print(f"{time.time():.2f}")'; }
T0=$(now)
mark () { echo "$(python3 -c "print(f'{$(now) - $T0:.2f}')") $*" | tee -a "$STEPS"; }
# Jarvis's log lines, captured continuously into a file: polling `adb logcat -d` adds an adbd line
# per call and the ring buffer then drops Jarvis's own lines (seen 2026-11-18).
LIVE="$OUT/jarvis.log"
jlog () { cat "$LIVE"; }
# The last finished turn (logcat is a ring buffer: old lines go, so lines are compared, never counted).
turns () { jlog | grep -E "Jarvis  : (TURN|FAST) " | tail -1; }
listens () { jlog | grep "ASSIST listening" | tail -1; }

# Waits until Jarvis finished one more turn than before, then for its spoken answer.
wait_turn () {
  local before=$1
  for _ in $(seq 1 75); do
    sleep 2
    if [ "$(turns)" != "$before" ]; then
      local line; line=$(jlog | grep -E "Jarvis  : (TURN|FAST) " | tail -1)
      mark "DONE ${line#*Jarvis  : }"
      # Supertonic speaks about 14 characters a second; the reply is in the log line.
      local chars; chars=$(echo "$line" | sed -n 's/.*-> "\(.*\)"$/\1/p' | wc -c)
      local hidden; hidden=$(echo "$line" | sed -n 's/.*-> (\([0-9]*\) chars)$/\1/p'); [ -n "$hidden" ] && chars=$hidden
      sleep $(( chars / 14 + 3 ))
      return 0
    fi
  done
  mark "TIMEOUT"
}

typed () {
  mark "TYPE $1"
  local before; before=$(turns)
  adb shell input tap 573 2490
  sleep 0.6
  # Whatever an earlier step left in the field goes first (Ctrl+A, Delete).
  adb shell input keycombination 113 29; adb shell input keyevent 67
  adb shell input text "$(python3 -c 'import shlex, sys; print(shlex.quote(sys.argv[1].replace(" ", "%s")))' "$1")"
  sleep 0.4
  adb shell input keyevent 66
  wait_turn "$before"
}

N=0
spoken () {
  local text=$1 voice=${2:-Samantha}
  N=$((N + 1))
  local wav="$OUT/say-$(printf %02d $N).aiff"
  say -v "$voice" -o "$wav" "$text"
  local before; before=$(turns)
  local heard; heard=$(listens)
  adb shell am start -a android.intent.action.ASSIST -n com.thomasblc.jarvis/.MainActivity > /dev/null
  for _ in $(seq 1 40); do sleep 0.3; [ "$(listens)" != "$heard" ] && break; done
  sleep 0.4
  mark "SAY $(basename "$wav") $text"
  afplay "$wav"
  wait_turn "$before"
}

ask () { # spoken with VOICE=1 (needs the Mac's sound on), typed otherwise
  if [ "${VOICE:-0}" = 1 ]; then spoken "$@"; return; fi
  # adb cannot type accents: they are dropped ("a la gare").
  typed "$(python3 -c 'import sys, unicodedata; print(unicodedata.normalize("NFD", sys.argv[1]).encode("ascii", "ignore").decode())' "$1")"
}

# Says yes only to a card that sends to Thomas's own card through the expected app.
yes_if_mine () {
  local app=$1 card; card=$(jlog | grep -E "Jarvis  : TURN " | tail -1)
  if [[ "$card" == *"waits for yes: $app to $ME" ]]; then ask "Yes, send it."; else mark "NO YES: the last card is not a $app to $ME ($card)"; fi
}

step () { # step <number> <title>: runs the next lines only if ONLY is empty or lists the number
  CUR=$1
  if [ -z "$ONLY" ] || [[ " $ONLY " == *" $1 "* ]]; then mark "STEP $1 $2"; return 0; fi
  return 1
}

adb get-state > /dev/null || { echo "No phone over adb."; exit 1; }
adb shell input keyevent KEYCODE_WAKEUP
# Jarvis's WhatsApp sender (switched on with Thomas's OK) is added to the accessibility services
# already on, never replacing them: a force-stop of Jarvis removes it from the list.
SENDER=com.thomasblc.jarvis/expo.modules.jarvisnative.JarvisSender
A11Y_BEFORE=$(adb shell settings get secure enabled_accessibility_services | tr -d '\r')
adb shell settings put secure accessibility_enabled 1
case ":$A11Y_BEFORE:" in *":$SENDER:"*) ;; *) adb shell settings put secure enabled_accessibility_services "$( [ -z "$A11Y_BEFORE" ] || [ "$A11Y_BEFORE" = null ] && echo "$SENDER" || echo "$A11Y_BEFORE:$SENDER")" ;; esac
# A fresh start loads the models first (about 40 s): ready once the prompt is primed. A Jarvis
# already running is ready.
RUNNING=$(adb shell pidof com.thomasblc.jarvis | tr -d '\r')
adb logcat -c
adb logcat -s Jarvis:I > "$LIVE" 2>&1 &
LOGCAT=$!
adb shell monkey -p com.thomasblc.jarvis -c android.intent.category.LAUNCHER 1 > /dev/null 2>&1
# Ready = primed AND the ears and the voice loaded: a request typed before waits for them (25 s seen).
# A process can be up with no app inside: after an install, the notification listener restarts it
# alone. So the app counts as starting whenever its log says "APP start" after the launch.
sleep 6
if jlog | grep -q "APP start"; then
  for _ in $(seq 1 90); do sleep 2; jlog | grep -q "PRIME" && jlog | grep -q "FEATURE voice ready" && break; done
fi
sleep 3
scrcpy --no-window --record="$OUT/screen.mkv" --max-size=1280 --audio-dup --video-bit-rate=8M > "$OUT/scrcpy.log" 2>&1 &
SCRCPY=$!
sleep 3
T0=$(now)
mark "RECORDING"
sleep 2

# Says yes only when the last card is the one expected (its log line ends with this text).
yes_if () {
  local want=$1 card; card=$(jlog | grep -E "Jarvis  : TURN " | tail -1)
  if [[ "$card" == *"waits for yes: $want" ]]; then typed "Yes, send it."; else mark "NO YES: the last card is not $want ($card)"; fi
}

step 1 "Weather" && typed "What's the weather like here today?"
step 2 "Walking route, map" && typed "How long would it take me to walk to the nearest pharmacy?"
step 3 "Web search" && typed "Who is the CEO of Tether?"
step 4 "New contact" && { typed "Add a contact: Jarvis Test Luca, phone +357 99 000 001, email tomlane@example.com"; yes_if "contact to Jarvis Test Luca"; }
step 5 "Edit a contact" && { typed "Jarvis Test Luca has a new number: +357 99 000 002"; yes_if "contact to Jarvis Test Luca"; }
step 6 "Find a contact" && typed "What's Jarvis Test Luca's phone number?"
step 7 "SMS, sent by Jarvis" && { typed "Text $ME: see you at Limassol Marina at 8."; yes_if "messages to $ME"; }
step 8 "Read messages" && { sleep 4; typed "Read my latest messages from $ME."; }
step 9 "WhatsApp, sent by Jarvis" && { typed "Send a WhatsApp to $ME saying I'm on my way."; yes_if "whatsapp to $ME"; }
step 10 "New event with an invitation" && { typed "Book lunch with Jarvis Test Luca tomorrow at 12:30"; yes_if "calendar to Jarvis Test"; }
step 11 "Read the calendar" && typed "What is on tomorrow?"
step 12 "Move an event" && { typed "Move my 12:30 tomorrow to 2pm"; yes_if "calendar to Jarvis Test"; }
step 13 "Email, sent by Jarvis" && { typed "Send an email to tomlane@example.com with the subject Hello saying Sent by Jarvis on Android."; yes_if "mail to tomlane@example.com"; }
step 14 "Read email" && { sleep 6; typed "Read my latest emails from tomlane@example.com"; }
step 15 "Friend's Jarvis, peer to peer" && typed "Is Marc free tomorrow evening?"
step 16 "Picture made on the phone" && typed "Draw me a fox in a snowy forest at sunset."
step 17 "Reading the screen" && {
  adb shell am start -a android.intent.action.VIEW -d "https://en.wikipedia.org/wiki/Limassol" com.android.chrome > /dev/null; sleep 8
  heard=$(jlog | grep "ASSIST heard" | tail -1); adb shell input keyevent KEYCODE_ASSIST; mark "ASSIST key"
  for _ in $(seq 1 180); do sleep 0.5; [ "$(jlog | grep 'ASSIST heard' | tail -1)" != "$heard" ] && break; done
  # Jarvis opened listening: if the room's noise was heard as words, let that turn end first.
  sleep 1.5
  if jlog | grep "HEARD" | tail -1 | grep -qv -- '-> ""'; then before=$(turns); wait_turn "$before"; fi
  typed "What is on my screen?"; }
step 18 "Cancel an event" && { typed "Cancel the lunch with Jarvis Test Luca tomorrow"; yes_if "calendar to Jarvis Test"; }

sleep 3
mark "END"
kill -TERM $SCRCPY; wait $SCRCPY 2> /dev/null
kill $LOGCAT 2> /dev/null

# The Mac voice into the phone's sound, at the moment each line was played.
python3 - "$OUT" <<'PY'
import os, re, subprocess, sys
out = sys.argv[1]
says = [(float(t), f) for t, f in re.findall(r'^([\d.]+) SAY (say-\d+\.aiff)', open(os.path.join(out, 'steps.log')).read(), re.M)]
inputs = ['-i', os.path.join(out, 'screen.mkv')]
parts = []
for i, (t, f) in enumerate(says, 1):
    inputs += ['-i', os.path.join(out, f)]
    parts.append(f'[{i}:a]adelay={int(t * 1000)}|{int(t * 1000)},volume=0.9[s{i}]')
mix = ''.join(f'[s{i}]' for i in range(1, len(says) + 1))
graph = ';'.join(parts + [f'[0:a]{mix}amix=inputs={len(says) + 1}:normalize=0[a]']) if says else '[0:a]anull[a]'
cmd = ['ffmpeg', '-y', '-loglevel', 'error', *inputs, '-filter_complex', graph, '-map', '0:v', '-map', '[a]',
       '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
       '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
       '-c:a', 'aac', '-b:a', '160k', os.path.join(out, 'protocol.mp4')]
subprocess.run(cmd, check=True)
print(os.path.join(out, 'protocol.mp4'))
PY
echo "Steps: $STEPS"
