#!/usr/bin/env bash
# Builds the "Jarvis iPhone kit": the source someone needs to build Jarvis on their own iPhone
# with their own Xcode and Claude Code. Only source files: no node_modules, no generated ios/ or
# qvac/ folders, no models, no logs, no Mac app, no eval data.
#
#   bash scripts/make-iphone-kit.sh <out-dir>
#
# Writes <out-dir>/jarvis-iphone-kit/ and <out-dir>/jarvis-iphone-kit.zip.
set -euo pipefail
OUT="${1:?usage: make-iphone-kit.sh <out-dir>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"   # the repository root
KIT="$OUT/jarvis-iphone-kit"
if [ -e "$KIT" ]; then echo "already exists: $KIT (trash it first)"; exit 1; fi
mkdir -p "$KIT"

# The app. Generated folders (ios/, android/, qvac/) are rebuilt by `expo prebuild`.
rsync -a \
  --exclude node_modules --exclude /ios --exclude /android --exclude /qvac \
  --exclude build --exclude .expo --exclude vendor --exclude /scripts \
  --exclude /bare/test --exclude .DS_Store --exclude '*.log' \
  "$ROOT/mobile/" "$KIT/mobile/"

# The shared brain the app imports from ../core.
rsync -a --exclude .DS_Store "$ROOT/core/" "$KIT/core/"

# The guide (README for people, CLAUDE.md so Claude Code loads it on its own).
cp "$ROOT/scripts/iphone-kit/README.md" "$KIT/README.md"
printf '@README.md\n' > "$KIT/CLAUDE.md"

if [ -e "$OUT/jarvis-iphone-kit.zip" ]; then echo "already exists: $OUT/jarvis-iphone-kit.zip (trash it first)"; exit 1; fi
(cd "$OUT" && zip -qr -X jarvis-iphone-kit.zip jarvis-iphone-kit -x '*.DS_Store')
echo "kit: $KIT"
echo "zip: $OUT/jarvis-iphone-kit.zip ($(du -h "$OUT/jarvis-iphone-kit.zip" | cut -f1))"
