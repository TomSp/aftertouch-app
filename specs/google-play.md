# Aftertouch Google Play registration

Create the app in Play Console under your verified developer account. English (United States), App, and Free are proposed defaults for the first listing. Use a support email you monitor. Review the declarations and Play App Signing terms in your account. [Create and set up your app](https://support.google.com/googleplay/android-developer/answer/9859152)

| Play Console field | Value |
| --- | --- |
| App name | Aftertouch |
| Android package name | `berlin.spengler.aftertouch.app` |
| Default language | English (United States) |
| App or game | App |
| Free or paid | Free, if that is your intended pricing |

## Main store listing

**Short description**

Control compatible audio devices from your Android phone.

**Full description**

Aftertouch is a remote control for compatible audio devices on your network. Connect to your Aftertouch source to see available devices, check what is playing, control playback and volume, and select your presets.

Browse your connected music library and search or browse TuneIn stations on compatible devices.

To get started, open Settings and enter the address of your Aftertouch source, including its port. Aftertouch requires a reachable source and compatible audio hardware.

Use the 512 × 512 listing icon at `build/artifacts/aftertouch-play-icon.png`. Add a 1024 × 500 feature graphic and at least two actual app screenshots, such as device controls and library browsing. Use a demonstration setup with sample media and device names for the screenshots. [Google Play preview asset requirements](https://support.google.com/googleplay/android-developer/answer/9866151)

## Reviewer access

Supply a working review setup and replace the bracketed address before submitting these instructions. Verify that the source and the device endpoints it returns work from the reviewer's network. The app connects directly to the returned device addresses for controls, library browsing, and TuneIn.

> Open Aftertouch and tap the Settings gear. Enter [review source address including protocol and port] in Aftertouch source, then tap Back home. Select the demo audio device. The device screen shows current playback, volume, and presets. Open Library or TuneIn from the device screen to review browsing and playback controls.

## First Play release

1. Follow [Create the Google Play upload key and certificate](#create-the-google-play-upload-key-and-certificate) before the first upload. If users already have a GitHub APK, check its signing certificate before choosing a Play signing key. An in-place update requires compatible signatures. Play Console may also require proof of ownership for a package used outside Play. [Package name registration](https://developer.android.com/developer-verification/guides/google-play-console)
2. Prepare a Play-specific build. Settings links to APK updates from GitHub. Use Google Play for updates in the Play build. The project already targets API 36. Set a version code greater than any previously uploaded build and verify native 16 KB page-size compatibility. [Target API requirements](https://support.google.com/googleplay/android-developer/answer/11926878) · [Android page-size compatibility](https://developer.android.com/guide/practices/page-sizes) · [Google Play update policy](https://support.google.com/googleplay/android-developer/answer/16559646)
3. Complete App content. Publish a public privacy policy and link it in the app and listing. Before answering Data safety, verify what the packaged app, user-configured source, compatible devices, artwork hosts, and any included SDKs handle. The app stores preferences on the phone, uses HTTP for some device connections, and may load remote artwork. Supply reviewer access instructions, the content rating and audience information, and the ads declaration. [Prepare your app for review](https://support.google.com/googleplay/android-developer/answer/9859455) · [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469)
4. Upload the signed bundle to a test track. For personal accounts created after November 13, 2023, keep at least 12 testers opted into a closed test continuously for 14 days before applying for production access. [Testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465)

## Create the Google Play upload key and certificate

Use the private upload key to sign the bundles you submit to Play Console. The exported PEM is the public certificate for that key. With Play App Signing, Google uses the app signing key to sign the APKs delivered to users. If Play Console already has an upload certificate for Aftertouch, use its matching keystore or follow the upload key reset process. [Android app signing](https://developer.android.com/studio/publish/app-signing)

1. For a first release, use `keytool` from your JDK to generate an RSA upload key and its certificate. Store the keystore outside this repository. Enter a strong password when `keytool` prompts for it and keep a protected backup of the keystore and its password.

   ```sh
   umask 077
   mkdir -p "$HOME/.android/aftertouch-signing"
   keytool -genkeypair \
     -keystore "$HOME/.android/aftertouch-signing/aftertouch-upload.p12" \
     -storetype PKCS12 \
     -alias aftertouch-upload \
     -keyalg RSA -keysize 2048 -validity 10000
   ```

2. Export the public upload certificate. Share the PEM when Play Console asks for the upload certificate. Keep the `.p12` file private.

   ```sh
   keytool -exportcert -rfc \
     -keystore "$HOME/.android/aftertouch-signing/aftertouch-upload.p12" \
     -alias aftertouch-upload \
     -file "$HOME/.android/aftertouch-signing/aftertouch-upload.pem"
   ```

3. Build and sign a fresh release bundle. Run these commands in Bash from the repository root. `AFTERTOUCH_RELEASE_KEY_ALIAS` defaults to `aftertouch-upload`. Set `AFTERTOUCH_RELEASE_KEY_PASSWORD` if your key has a separate password. A build run without signing variables uses the debug key.

   ```bash
   (
     read -rsp 'Upload keystore password: ' AFTERTOUCH_RELEASE_STORE_PASSWORD
     printf '\n'
     export AFTERTOUCH_RELEASE_STORE_PASSWORD
     AFTERTOUCH_RELEASE_KEYSTORE="$HOME/.android/aftertouch-signing/aftertouch-upload.p12" \
       ./scripts/build-release.sh aab
   )
   ```

4. Verify that the bundle and the public certificate have the same SHA-256 fingerprint.

   ```sh
   keytool -printcert -file "$HOME/.android/aftertouch-signing/aftertouch-upload.pem"
   keytool -printcert -jarfile build/artifacts/aftertouch-release.aab
   ```

5. Upload the signed bundle to your Play Console release. If you choose a Google-generated app signing key for the first release, Play uses the certificate from your first signed bundle as the upload certificate for future releases. [Configure a new app for Play App Signing](https://developer.android.com/studio/publish/app-signing#new-app)
