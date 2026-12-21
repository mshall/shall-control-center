# Android WebView wrapper — signed debug APK built; no device run yet

**Status (CP-115):** the offline Android WebView wrapper source/assets were
prepared (CP-109), then a real **debug APK** was built, ad-hoc signed and
verified with installed Android build tools. No emulator/device run, release
signing or Play submission exists.

## Source

`game/reference/android/LanternMeadows/`:

- Gradle Kotlin settings/root/app build files (AGP 8.5.2, compileSdk 35,
  Java 17, minSdk 24, applicationId `com.shall.controlcenter.lanternmeadows`) —
  Gradle itself is not installed; the verified build used the direct
  `aapt2`/`javac`/`d8`/`zipalign`/`apksigner` pipeline in the build script.
- `MainActivity.java` (pure Android `WebView`, no third-party dependencies):
  loads `https://shallgame.local/game/`, intercepts only that host through
  `shouldInterceptRequest`, serves bundled `assets/www/*`, rejects `..` paths,
  MIME maps html/js/css/svg/png/webmanifest/json. JavaScript + DOM storage are
  enabled; file/content access disabled; no JS bridge is added.
- Manifest declares `MainActivity` as launcher, package
  `com.shall.controlcenter.lanternmeadows`, **no INTERNET permission** and
  `usesCleartextTraffic=false`. Bundled assets copy validated
  `game/reference/dist` + approved 53B mark/icon derivatives.
- `scripts/build-lantern-android.mjs` prepares assets and builds a debug APK when
  the SDK/javac/keytool/zip tools are present; otherwise it reports exactly
  which required tools are missing. It never downloads an SDK.

## Built artifact (CP-115)

- **Path:** `reports/builds/LanternMeadows-debug.apk` (37,980 bytes)
- **SHA-256:** `aabdb8b4735ae58bee7b3365d331fedd7d77f0835bfe314f0c776749d8eca717`
- Package `com.shall.controlcenter.lanternmeadows`, versionName `1.0.0`,
  versionCode 1, minSdk 24, targetSdk 35, launchable
  `com.shall.controlcenter.lanternmeadows.MainActivity`.
- Signed with a local **debug ad-hoc keystore**; `apksigner verify` passed v2/v3
  signatures. `aapt2 dump permissions` lists no permissions (no INTERNET).
- APK zip contains `AndroidManifest.xml`, `classes.dex` and
  `assets/www/{index.html,game.js,style.css,manifest.webmanifest,sw.js,icons}`.
- `aapt2 dump badging` reports label **Lantern Meadows** and launcher icon
  `res/drawable/ic_launcher.png` from approved brand icon-192 derivative.

## Toolchain truth / verification

Evidence `reports/evidence/v6-reference-android-build-2026-12-21.json`:
`status=debug_apk_built`, `apkBuilt=true`, `signatureVerified=true`,
`hasInternetPermission=false`, `deviceRun=false`, `emulatorRun=false`.
Installed tools: Android cmdline-tools + platform 35 + build-tools 35 from SDK
manager (installed during this build round), Java/javac/keytool/zip, aapt2, d8,
apksigner, zipalign. `gradle` and `adb` remain absent; the build used the direct
manual tools and does not need Gradle.

`v6-android-wrapper.test.js` checks host/intercept/security settings/path
traversal, manifest no INTERNET, Gradle config, bundled assets equal validated
dist/brand, no download commands in the build script, and APK existence, byte
length/SHA, zip entry presence, package/min/target/signature/evidence truth.

## Still required before claiming mobile release

Install an emulator/device + adb (or Android Studio), run the APK and verify
actual WebView navigation/audio/save/offline/performance on device; produce a
release-signed app bundle, store listing/submission and privacy review. Until
then Android is **built debug APK — device/store verification pending**; no
release/store/device performance is claimed.
