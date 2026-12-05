#!/bin/sh
set -eu

if [ "$#" -ne 1 ] || { [ "$1" != production ] && [ "$1" != test ]; }; then
  echo "Usage: $0 <production|test>" >&2
  exit 1
fi
MODE="$1"

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
BUILD_DIR="$ROOT_DIR/build"
ANDROID_DIR="$ROOT_DIR/android"
BUILD_ANDROID_DIR="$BUILD_DIR/android"
SDK_DIR="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$ROOT_DIR/sdk/android-sdk}}"

rm -rf "$BUILD_ANDROID_DIR" "$ANDROID_DIR" "$BUILD_DIR/.android-native.signature"
mkdir -p "$BUILD_DIR"

npm install

if [ -d "$ROOT_DIR/node_modules" ] && [ ! -L "$ROOT_DIR/node_modules" ]; then
  rm -rf "$BUILD_DIR/node_modules"
  mv "$ROOT_DIR/node_modules" "$BUILD_DIR/node_modules"
fi
if [ ! -e "$ROOT_DIR/node_modules" ]; then
  ln -s build/node_modules "$ROOT_DIR/node_modules"
fi

SLIDER_MANIFEST="$BUILD_DIR/node_modules/@react-native-community/slider/android/src/main/AndroidManifest.xml"
if [ -f "$SLIDER_MANIFEST" ]; then
  sed -i 's/ package="com.reactnativecommunity.slider"//' "$SLIDER_MANIFEST"
fi
npx expo prebuild --platform android --clean --no-install

if [ ! -d "$ANDROID_DIR" ]; then
  echo "expo prebuild did not create the android/ directory" >&2
  exit 1
fi

printf 'sdk.dir=%s\n' "$SDK_DIR" > "$ANDROID_DIR/local.properties"
APP_GRADLE="$ANDROID_DIR/app/build.gradle"
sed -i "/ndkVersion rootProject.ext.ndkVersion/d" "$APP_GRADLE"

if [ "$MODE" = test ]; then
  # Keep the namespace used by the native vibration module.
  APP_STRINGS="$ANDROID_DIR/app/src/main/res/values/strings.xml"
  sed -i -E "s/^([[:space:]]*applicationId[[:space:]]+['\"][^'\"]+)(['\"][[:space:]]*)$/\1.test\2/" "$APP_GRADLE"
  sed -i -E 's#(<string name="app_name">[^<]+)(</string>)#\1 Test\2#' "$APP_STRINGS"
  if ! grep -Eq "^[[:space:]]*applicationId[[:space:]]+['\"][^'\"]+\.test['\"][[:space:]]*$" "$APP_GRADLE" ||
     ! grep -Eq '<string name="app_name">[^<]+ Test</string>' "$APP_STRINGS"; then
    echo "Could not set the test application ID and launcher name." >&2
    exit 1
  fi
fi

cp -R "$ANDROID_DIR" "$BUILD_ANDROID_DIR"
