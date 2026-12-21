# Android WebView wrapper — prepared source, build not claimed

**Status (CP-109):** offline wrapper project source + bundled assets are
prepared and tested; **no APK was built** because the machine lacks Gradle,
`adb`, `ANDROID_HOME`/`ANDROID_SDK_ROOT` and `sdkmanager`. No SDK was downloaded.

## Source

`game/reference/android/LanternMeadows/` contains:

- Gradle Kotlin settings/root/app build files (AGP 8.5.2, compileSdk 35,
  Java 17, minSdk 24, applicationId `com.shall.controlcenter.lanternmeadows`).
- `MainActivity.java` (pure Android `WebView`, no third-party dependencies):
  loads `https://shallgame.local/game/`, intercepts only that host through
  `shouldInterceptRequest`, serves bundled `assets/www/*`, rejects `..` paths,
  MIME maps html/js/css/svg/png/webmanifest/json. JavaScript + DOM storage are
  enabled; file/content access is disabled; no JS bridge is added.
- Manifest declares `MainActivity` as launcher and has **no INTERNET permission**
  and `usesCleartextTraffic=false`.
- Bundled assets copied from validated `game/reference/dist` plus approved 53B
  mark/icon derivatives; `scripts/build-lantern-android.mjs` deterministically
  prepares assets and writes `android-build-evidence.json`.
- `res/drawable/ic_launcher.png` from approved brand icon-192 derivative.

## Toolchain truth

Evidence `reports/evidence/v6-reference-android-build-2026-12-21.json`:
`status=prepared_toolchain_missing`, `apkBuilt=false`, `missingTools` includes
gradle, adb, androidHome, sdkmanager; manifestHasInternetPermission=false.

## What is still required

Install an Android SDK + build-tools and a compatible Gradle distribution, set
`ANDROID_HOME`, then build and verify an actual debug APK on an emulator/device.
Until those steps run, Android remains **partial**, not built; no store signing,
release bundle, Play submission or device performance is claimed. A real APK
would also need an explicit build step added to `GameBuildService` (currently
only web_reference and ios_simulator targets are allowed).
