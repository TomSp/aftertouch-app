#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if [ "$#" -ne 0 ]; then
  echo "Usage: $0" >&2
  exit 1
fi

if ! command -v fastlane >/dev/null 2>&1; then
  if ! command -v gem >/dev/null 2>&1; then
    echo 'Ruby and RubyGems are required to install Fastlane.' >&2
    exit 1
  fi

  GEM_BIN="$(gem environment user_gemhome)/bin"
  PATH="$GEM_BIN:$PATH"
  export PATH

  if ! command -v fastlane >/dev/null 2>&1; then
    gem install --user-install --no-document fastlane
  fi
fi

FASTLANE_SKIP_UPDATE_CHECK=1 FASTLANE_OPT_OUT_USAGE=1 fastlane --version
exec "$SCRIPT_DIR/mirror-android-sdk.sh"
