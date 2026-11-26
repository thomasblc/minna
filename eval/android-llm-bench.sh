#!/bin/bash
# The Android speed bench: BotPsy under several engine settings, one app launch each, same work each
# time (App.js --bench=llm: pure decoding twice, then four fixed requests with no history).
# Reads only; nothing is sent. Writes one log per setting and a summary (llm-bench-report.py).
#
#   bash eval/android-llm-bench.sh                 # every setting below
#   ONLY="base q40" bash eval/android-llm-bench.sh # some of them
#
# A Q4_0 BotPsy for the "q40*" settings: llama-quantize botpsy-0.8b-bf16.gguf botpsy-0.8b-q4_0.gguf Q4_0
# then adb push it to /sdcard/Android/data/com.thomasblc.jarvis/files/brain/.
set -u
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${OUT:-$ROOT/eval/results/llm-bench-$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$OUT"
PKG=com.thomasblc.jarvis
SENDER=$PKG/expo.modules.jarvisnative.JarvisSender
# name | launch arguments (each setting is pinned with --llm, so threads is always given)
SETTINGS=(
  # The speed sprint (2026-11-26): before = the code before it (hour in the prompt, every look-up
  # through the model, Q4_K_M); direct = look-ups routed by code; after = the new default (Q4_0 when on
  # the phone, day-only prompt kept on disk). Run "after" twice in a row to see the launch from disk.
  "before|--llm=cpu,threads=4 --brain-local=off --direct=off --prompt-day=off"
  "direct|--llm=cpu,threads=4 --brain-local=off --direct=on --prompt-day=on"
  "after|--llm=cpu,threads=4 --brain-local=default --direct=on --prompt-day=on"
  # One check of the OpenCL backend on the Mali GPU (the APK ships libqvac-ggml-opencl.so, built for Adreno).
  "opencl|--llm=gpu,backend=opencl --brain-local=default --direct=off --prompt-day=off"
  "base|--llm=cpu,threads=4 --brain-local=off"
  "t4-tb8|--llm=cpu,threads=4,threads-batch=8 --brain-local=off"
  "t4-fa|--llm=cpu,threads=4,flash-attn=on --brain-local=off"
  "t4-kvq8|--llm=cpu,threads=4,flash-attn=on,cache-type-k=q8_0,cache-type-v=q8_0 --brain-local=off"
  "t4-mask|--llm=cpu,threads=4,cpu-mask=f0 --brain-local=off"
  "t4-ub512|--llm=cpu,threads=4,ubatch-size=512 --brain-local=off"
  "q40|--llm=cpu,threads=4 --brain-local=botpsy-0.8b-q4_0.gguf"
  "q40-tb8|--llm=cpu,threads=4,threads-batch=8 --brain-local=botpsy-0.8b-q4_0.gguf"
  "t3|--llm=cpu,threads=3 --brain-local=off"
  "t6|--llm=cpu,threads=6 --brain-local=off"
  "q40-fa|--llm=cpu,threads=4,flash-attn=on --brain-local=botpsy-0.8b-q4_0.gguf"
  "q40-kvq8|--llm=cpu,threads=4,flash-attn=on,cache-type-k=q8_0,cache-type-v=q8_0 --brain-local=botpsy-0.8b-q4_0.gguf"
  "q40-kq8|--llm=cpu,threads=4,flash-attn=on,cache-type-k=q8_0 --brain-local=botpsy-0.8b-q4_0.gguf"
  "q40-mask|--llm=cpu,threads=4,cpu-mask=f0 --brain-local=botpsy-0.8b-q4_0.gguf"
)
ONLY="${ONLY:-}"
TOK=$(adb shell cat /sdcard/Android/data/$PKG/files/probe-token | tr -d '\r')
# REPEAT=2: every chosen setting twice, interleaved (A B C A B C), logs <name>.log and <name>-2.log.
REPEAT="${REPEAT:-1}"
RUNS=()
for r in $(seq 1 "$REPEAT"); do for s in "${SETTINGS[@]}"; do RUNS+=("$r|$s"); done; done
for rs in "${RUNS[@]}"; do
  rep=${rs%%|*}; s=${rs#*|}
  name=${s%%|*}; a=${s#*|}
  [ -n "$ONLY" ] && [[ " $ONLY " != *" $name "* ]] && continue
  [ "$rep" -gt 1 ] && name="$name-$rep"
  echo "== $name: $a"
  # After a force-stop the notification listener restarts Jarvis's process by itself, with no
  # arguments, and a later "am start" only brings that one to the front (the setting is then never
  # applied: seen 2026-11-25). So: start with -S (stop and start in one go), check that the bench
  # started with this setting, and try again up to three times.
  started=0
  for attempt in 1 2 3; do
    adb shell am force-stop $PKG
    cur=$(adb shell settings get secure enabled_accessibility_services | tr -d '\r')
    case ":$cur:" in *":$SENDER:"*) ;; *) adb shell settings put secure enabled_accessibility_services "$( [ -z "$cur" ] || [ "$cur" = null ] && echo "$SENDER" || echo "$cur:$SENDER")" ;; esac
    adb logcat -c
    adb logcat -s Jarvis:I > "$OUT/$name.log" 2>&1 &
    LC=$!
    # The probe token works once (it changes after each scripted launch): read it every time.
    TOK=$(adb shell cat /sdcard/Android/data/$PKG/files/probe-token | tr -d '\r')
    adb shell am start -S -n $PKG/.MainActivity --es args "'--probe --bench=llm --pim=test --token=$TOK $a'" > /dev/null
    for _ in $(seq 1 100); do sleep 3; grep -q "BENCH start" "$OUT/$name.log" && { started=1; break; }; grep -q "PROBE done" "$OUT/$name.log" && break; done
    [ $started = 1 ] && break
    echo "   (attempt $attempt: the bench did not start, again)"
    kill $LC 2>/dev/null
  done
  if [ $started = 1 ]; then
    for _ in $(seq 1 200); do sleep 3; grep -q "PROBE done" "$OUT/$name.log" && break; done
    grep -q "PROBE done" "$OUT/$name.log" || echo "   (no PROBE done after 10 min)"
  fi
  kill $LC 2>/dev/null
  grep -E "BENCH turn" "$OUT/$name.log" | sed 's/.*BENCH turn /   /' | cut -c1-140
done
# Back to the app's own setting.
adb shell am force-stop $PKG
cur=$(adb shell settings get secure enabled_accessibility_services | tr -d '\r')
case ":$cur:" in *":$SENDER:"*) ;; *) adb shell settings put secure enabled_accessibility_services "$( [ -z "$cur" ] || [ "$cur" = null ] && echo "$SENDER" || echo "$cur:$SENDER")" ;; esac
TOK=$(adb shell cat /sdcard/Android/data/$PKG/files/probe-token | tr -d '\r')
adb shell am start -S -n $PKG/.MainActivity --es args "'--llm=auto --brain-local=default --token=$TOK'" > /dev/null
python3 "$(dirname "$0")/llm-bench-report.py" "$OUT"
