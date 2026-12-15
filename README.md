# Aftertouch Android App 

![Aftertouch speaker controls with station presets, volume, and playback buttons](assets/presentation/aftertouch-google-play-screenshot-1024x500.png)

[Participate via test stream on Google Play](https://play.google.com/store/apps/details?id=berlin.spengler.aftertouch.app)

[Request test access by email](mailto:tom@spengler.berlin)

## Description

This repository is scaffolded as an Expo + TypeScript Android app.

The app uses Expo SDK 58 and React Native 0.88. Use Node.js 24.15 or newer on the Node.js 24 release line (24.22.1 is verified).

## Scripts

| Script | Main purpose | Command-line parameters |
| --- | --- | --- |
| [build.sh](scripts/build.sh) | Regenerates the native Android project with Expo for the production app or the separate Aftertouch Test app. | `production` or `test` (required). |
| [build-release.sh](scripts/build-release.sh) | Builds both the production APK and Android App Bundle (AAB) and copies them to `build/artifacts/`. | None. |
| [generate-icon.mjs](scripts/generate-icon.mjs) | Generates the app icon, adaptive icon, and splash screen PNGs in `assets/`. | None. |
| [mirror-android-sdk.sh](scripts/mirror-android-sdk.sh) | Downloads the Android SDK and emulator packages into `sdk/android-sdk` and creates the API 36 virtual device if needed. | None. |
| [release.sh](scripts/release.sh) | Builds and publishes a tagged GitHub release with both the APK and AAB, commits and pushes the next patch version, then uploads the AAB to Google Play as a draft. | `--patch` (default) releases the current version. `--minor` or `--major` bumps that version before release. Positional modes, `--bump TYPE`, and `--bump=TYPE` also work. Use `--help` for usage. |
| [run-application.sh](scripts/run-application.sh) | Builds and launches Aftertouch Test on a connected device or emulator, regenerating the native project when its inputs change. | None. |
| [start-emulator.sh](scripts/start-emulator.sh) | Starts the Android emulator with the Xiaomi Mi 10T Pro screen profile and waits for Android to finish booting. | Optional `AVD_NAME` (defaults to `aftertouch_api36`). |

## Notes

- Dependencies follow Expo SDK 58's supported versions, including React 19.3.0, AsyncStorage 2.2.0, Slider 5.2.1, and TypeScript 6.0.3.
- The `minimatch@^10` override uses patched 11.x releases for Expo fingerprinting and test coverage ([security advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249)). Jest's vulnerable `deepmerge` dependency is replaced by the local `tools/jest-deepmerge` adapter backed by `@fastify/deepmerge`. It supports Jest's pair and `.all` merge calls, preserves array concatenation and cloning, and rejects custom merge options. Regression tests cover configuration merging and prototype poisoning. Remove this override when Jest ships an upstream fix. The `.npmrc` setting packs the adapter so `scripts/build.sh` can relocate `node_modules` safely.
- The native Android project is generated on demand and is not committed to the repo.
- Update `app.json` if you need to change the Android package name.
- Set `AFTERTOUCH_RELEASE_KEYSTORE` and `AFTERTOUCH_RELEASE_STORE_PASSWORD` to sign release builds with your upload key. See [Google Play signing](specs/google-play.md#create-the-google-play-upload-key-and-certificate).
- The generated project writes `android/local.properties` with the configured SDK mirror path.
- If Gradle fails compiling native modules after an Expo or React Native update, run `npx expo install react-native-safe-area-context react-native-screens` and rebuild.
- The emulator helper uses the repo-local AVD in `.android/avd/aftertouch_api36.avd`; the app runner requires any connected Android device and uses the Android SDK mirror in `sdk/android-sdk`.
