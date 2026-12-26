# Android WebView wrapper — signed debug APK built and run on an API 35 emulator

**Status (CP-115/116):** the offline Android WebView wrapper source/assets were
prepared (CP-109), a real **debug APK** was built/ad-hoc signed/verified with
installed Android build tools (CP-115), and launched successfully **offline on
a headless Android 15 (API 35) arm64 emulator** (CP-116). No physical device,
release signing or Play submission exists.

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
  `game/reference/dist` + the then-approved 53B-era mark/icon derivatives
  (legacy compatibility assets; not current Vanthor identity).
- `scripts/build-lantern-android.mjs` prepares assets and builds a debug APK when
  the SDK/javac/keytool/zip tools are present; otherwise it reports exactly
  which required tools are missing. It never downloads an SDK.

## Built artifact (CP-115)

- **Path:** `reports/builds/LanternMeadows-debug.apk` (62,733 bytes after CP-138 adaptive icon; CP-130 was 54,364 B, CP-115 was 37,980 B)
- **SHA-256:** `db48d4e1fccc61f911f4e76f9ec5d6ff20e9cf8a338ccfd39260c07519bd62e6` (current CP-138; CP-116/135 emulator runs used prior builds)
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
`hasInternetPermission=false`, `deviceRun=false`, `emulatorRun=false` (build-time
flags; the separate emulator QA JSON records `emulatorRun=true`/`deviceRun=true`).
Installed tools: Android cmdline-tools + platform 35 + build-tools 35 from SDK
manager (installed during this build round), Java/javac/keytool/zip, aapt2, d8,
apksigner, zipalign. `gradle` and `adb` remain absent; the build used the direct
manual tools and does not need Gradle.

`v6-android-wrapper.test.js` checks host/intercept/security settings/path
traversal, manifest no INTERNET, Gradle config, bundled assets equal validated
dist/brand, no download commands in the build script, and APK existence, byte
length/SHA, zip entry presence, package/min/target/signature/evidence truth.

## Emulator run (CP-116)

Installed Android platform-tools, emulator 37.3.10 and
`system-images;android-35;google_apis;arm64-v8a`; created AVD `shall_api35`
(Pixel 6 profile). Started headless (`-no-window -no-audio -no-boot-anim -gpu
swiftshader_indirect -no-snapshot -wipe-data`). Clean-installed the APK with
hash matching f957…, disabled Wi-Fi/data, cold-launched MainActivity:
topResumedActivity `com.shall.controlcenter.lanternmeadows/.MainActivity`.

Screenshots `v6-android-emulator-initial.png` (1080×2400, playable First Light,
46 fps · 21.7 ms) and `v6-android-emulator-moved.png` after six touch taps on
the right-arrow button (fox moved right, timer advanced, 47 fps · 21.3 ms).
No fatal/AndroidRuntime/Chromium console errors in logcat. Evidence
`reports/evidence/v6-android-emulator-qa-2026-12-21.json`. Updated game footer
copy and rebuilt the APK; clean reinstall verified installed hash equals
rebuilt artifact. A `pm clear` was needed to drop old WebView cached assets.

CP-130 rebuilt the APK again after the blank-icon derivative fix (current SHA
`42121701…22b2`, 54,364 B) and re-ran it offline on the same API 35 emulator:
First Light rendered at 50 fps · 20.0 ms; six touch-right taps moved the fox and
the timer advanced (48 fps · 20.8 ms); isolated app log had no fatal/Chromium
console errors. Evidence `reports/evidence/v6-android-emulator-iconfix-qa-2026-12-21.json`,
screenshots `v6-android-emulator-fixed-icons{,-moved}.png`. The final APK SHA after the game SW cache bump is `4212170…322b2` (54,364 B); emulator QA above ran on the intermediate `cf62…` icon-fixed build and was not repeated for the cache-name-only change.

CP-138 replaced the plain legacy launcher with an Android **adaptive icon**: `mipmap-anydpi-v26/ic_launcher.xml` uses approved maskable-512 as `@drawable/ic_launcher_foreground` plus `@color/ic_launcher_background` #F5F1E9; pre-26 fallback is approved icon-192 in `mipmap-xxxhdpi`. Final APK 62,733 B SHA `db48d4e1…62e6`, aapt2 badging reports `res/mipmap-anydpi-v26/ic_launcher.xml`; installed/launched on API35 emulator (TotalTime 1501ms) and home-screen dock adaptive icon screenshot `v6-android-adaptive-home-icon.png` shows the approved mascot.

## Release-signed wrapper APK (CP-157)

Owner-approved release signing uses a keystore **outside the repository** (`~/.shall-control-center/android-release/shall-release.p12`, env file `~/.shall-control-center/android-release.env`, mode 600). Run `node scripts/build-lantern-android-release.mjs`; it reads `SHALL_ANDROID_RELEASE_KEYSTORE`, `SHALL_ANDROID_RELEASE_KEY_ALIAS`, `SHALL_ANDROID_RELEASE_STORE_PASSWORD` and `SHALL_ANDROID_RELEASE_KEY_PASSWORD` (or an env file), never prints key material, and never downloads an SDK.

Evidence `reports/evidence/v6-reference-android-release-2026-12-21.json`: `status=release_apk_built`, APK `reports/builds/LanternMeadows-release.apk` **66,829 B**, SHA-256 `7cb8e80a1fb548392a45efc2509ecc0f896552a43d335b206f11702a0a1e40c8`, `signatureVerified=true` (v2 + v3; v1 false), signer certificate SHA-256 `4fe074f18a40bd4fb13353c500976451d9728b8c41b07115f7ab1eeb66a428d5`, no INTERNET permission, no device/emulator run, no store submission/monetization. This signs the same WebView wrapper content as the debug APK; it is not a Godot/Unity/Unreal engine export, physical-device QA, Play Store release or paid-capacity enablement. Keep the external keystore backed up; losing it prevents future updates signed with the same identity.

## Still required before claiming mobile release

Verify on physical devices, more Android versions, audio/save/offline toggles
and performance/battery/thermal; produce a Play-ready app bundle (the current release-signed artifact is a wrapper APK),
store listing/submission and privacy review. Until then Android is **debug APK
emulator-verified + release-signed wrapper APK locally verified — physical-device/store pending**; no physical
device, store submission or real-device performance claim is made.
