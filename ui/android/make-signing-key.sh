#!/bin/bash
# Makes the Android upload key once. The random password goes only into
# keystore.properties (gitignored); it is never printed. Back up both files.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
KEY=upload-key.jks
PROPS=keystore.properties
if [ -e "$KEY" ] || [ -e "$PROPS" ]; then
  echo "A signing key or keystore.properties already exists here. Nothing changed."
  exit 1
fi
KEYTOOL=/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home/bin/keytool
[ -x "$KEYTOOL" ] || KEYTOOL=keytool
KS_PASS="$(openssl rand -hex 24)"
export KS_PASS
"$KEYTOOL" -genkeypair -keystore "$KEY" -storetype PKCS12 -alias upload \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass:env KS_PASS -keypass:env KS_PASS \
  -dname "CN=Mini Golf Score Tracker, O=Zayed Software LLC, C=US"
printf 'storeFile=%s\nstorePassword=%s\nkeyAlias=upload\nkeyPassword=%s\n' \
  "$KEY" "$KS_PASS" "$KS_PASS" > "$PROPS"
echo "Done. Back up these two files somewhere private:"
echo "  $PWD/$KEY"
echo "  $PWD/$PROPS"
