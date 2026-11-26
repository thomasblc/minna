#!/bin/bash
# Jarvis's Android release key, kept outside the repo. Run once, then build with
#   JARVIS_SIGNING=~/.config/jarvis-signing/jarvis-release.properties ./gradlew assembleRelease
# The password is random, written only into the .properties file (mode 600), never printed.
# Back the folder up somewhere safe: an app signed with this key can only be updated with it.
# Switching a phone from the debug-signed build needs an uninstall first, and that loses the app data:
# the wallet (write its 12-word recovery phrase down first), the friends identity, the mail password.
set -euo pipefail
DIR="$HOME/.config/jarvis-signing"
STORE="$DIR/jarvis-release.p12"
PROPS="$DIR/jarvis-release.properties"
[ -e "$STORE" ] && { echo "A key is already there: $STORE (not replaced)"; exit 1; }
mkdir -p "$DIR" && chmod 700 "$DIR"
umask 077
PASS=$(openssl rand -base64 32 | tr -d '/+=' | cut -c1-32); export PASS
KEYTOOL="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}/bin/keytool"
"$KEYTOOL" -genkeypair -storetype PKCS12 -keystore "$STORE" -storepass:env PASS -alias jarvis -keypass:env PASS \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Jarvis prototype" > /dev/null 2>&1
printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=jarvis\nkeyPassword=%s\n' "$STORE" "$PASS" "$PASS" > "$PROPS"
chmod 600 "$STORE" "$PROPS"
echo "Key made: $STORE"
echo "Certificate SHA-256: $("$KEYTOOL" -list -keystore "$STORE" -storepass:env PASS -alias jarvis -v 2>/dev/null | awk '/SHA256:/{print $2; exit}')"
