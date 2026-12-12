#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TRACK=${PLAY_TRACK:-internal}
KEY_FILE=/home/tom/.ssh/snappy-guard-311014-6a7feb67c437.json

if [ "$#" -gt 1 ]; then
  echo "Usage: $0 [--check | path/to/release.aab]" >&2
  exit 1
fi

if ! command -v fastlane >/dev/null 2>&1 && command -v gem >/dev/null 2>&1; then
  GEM_BIN="$(gem environment user_gemhome)/bin"
  PATH="$GEM_BIN:$PATH"
  export PATH
fi

if ! command -v fastlane >/dev/null 2>&1; then
  echo 'Fastlane is required for the Google Play upload. Run ./scripts/prepare.sh to prepare the build tools.' >&2
  exit 1
fi

if [ ! -f "$KEY_FILE" ] || [ ! -r "$KEY_FILE" ]; then
  echo 'Set PLAY_SERVICE_ACCOUNT_JSON to a readable Google Play service-account key file.' >&2
  exit 1
fi

if ! node - "$KEY_FILE" <<'NODE'
const fs = require('node:fs');
try {
  const key = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  if (key?.type !== 'service_account' || !key.client_email || !key.private_key) process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
NODE
then
  echo 'PLAY_SERVICE_ACCOUNT_JSON must point to a Google service-account JSON key.' >&2
  exit 1
fi

if [ "${1:-}" = '--check' ]; then
  exit 0
fi

AAB=${1:-"$ROOT_DIR/build/artifacts/aftertouch-release.aab"}
if [ ! -f "$AAB" ] || [ ! -s "$AAB" ]; then
  printf 'Release bundle is missing or empty: %s\n' "$AAB" >&2
  exit 1
fi

PACKAGE=$(node -p 'require(process.argv[1]).expo.android.package' "$ROOT_DIR/app.json")
printf 'Uploading %s to Google Play track %s as a draft.\n' "$PACKAGE" "$TRACK"
FASTLANE_SKIP_UPDATE_CHECK=1 FASTLANE_OPT_OUT_USAGE=1 fastlane supply \
  --json_key "$KEY_FILE" \
  --package_name "$PACKAGE" \
  --aab "$AAB" \
  --track "$TRACK" \
  --release_status draft \
  --skip_upload_apk true \
  --skip_upload_metadata true \
  --skip_upload_changelogs true \
  --skip_upload_images true \
  --skip_upload_screenshots true
