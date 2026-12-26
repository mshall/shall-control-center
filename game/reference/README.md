# Lantern Meadows — Vanthor playable web reference slice

Original, local-first game authored in this repository. **No external assets,
network calls, paid APIs, ads, analytics or engine dependency.** It is the
feasible web vertical slice for V6; it is not an Unreal/Unity/Godot project or
native mobile build.

## Play

Run the runtime and open `http://127.0.0.1:3995/game/` (or **Play reference
slice** in Game Studio).

- Move: arrow keys / `WASD`, or the on-screen touch D-pad.
- Collect every firefly, then reach the glowing beacon door.
- Level 1 First Light (3 fireflies, no shadow); Level 2 Babbling Brook (4,
  one hedge, wandering shadow); Level 3 Moonlit Grove (5, maze hedges, shadow).
- Variants: **Classic** and **Twilight** (darker palette and faster shadow;
  changing variant restarts the run).
- Sound is synthesized with WebAudio (collect/complete/stumble tones); the
  Mute button persists. Audio quality is not a recorded music asset.
- **Reset save** clears local progress; **Restart level** resets the current
  level only.

## Save, offline, localization, metrics

- Save key `shall.lantern-meadows.save.v1` stores level, player position,
  collected fireflies, completed levels, stumbles, time, variant, language,
  mute and update timestamp in `localStorage`; saved every second and on
  pagehide/visibility hidden; restored on reload.
- Service worker `/game/sw.js` (cache `shall-game-lantern-v1`) precaches all
  game files and game-scoped icons; cache-first for this immutable slice, only
  `shall-game-*` caches cleaned. Verified offline reload after first visit.
- English/Arabic UI, RTL document, localized level titles/HUD/instructions/
  controls; gameplay coordinates stay LTR and are not mirrored.
- `window.__shallGame.getMetrics()` returns real `requestAnimationFrame`
  measurements (fps, avg/max frame ms, frames, level load ms); no fabricated
  numbers.
- `window.__shallGame.getState()` and `getLevels()` are read-mostly diagnostics
  for automated QA; `teleport(x,y)` is a QA/debug helper and cannot bypass walls.

## Build and source

- Source: `game/reference/src/*` (HTML, CSS, module JS, manifest, service worker).
- Deterministic build: `node scripts/build-game-reference.mjs` copies the five
  files byte-for-byte into `dist/` and writes `dist/build-manifest.json` with
  SHA-256/byte counts. Runtime `apps/local-runtime/src/gameReference.js`
  validates this manifest before serving `/game/`.
- Tests: `apps/local-runtime/test/v6-game-reference.test.js`; browser QA evidence:
  `reports/evidence/v6-game-reference-qa-2026-12-21.json` and screenshots.

## Honest limits / next work

- **iOS simulator native shell (CP-100):** `game/reference/ios/LanternMeadows/LanternMeadowsApp.swift` is a SwiftUI/WKWebView wrapper with a local `shallgame://` scheme serving only bundled game files (no remote origin). `node scripts/build-lantern-ios.mjs` produces an ad-hoc arm64 iOS 17 simulator `.app` using Xcode 27.2; it was installed and launched on a booted iPhone 18 Pro simulator and rendered the playable game at 60 fps. It is simulator-only: no device provisioning/signing, App Store submission or asset-catalog icon. Android wrapper source was built into a signed **debug APK** (`reports/builds/LanternMeadows-debug.apk`) with Android cmdline-tools/platform 35/build-tools 35 and direct aapt2/javac/d8/apksigner pipeline; launched offline on a headless Android 15 API 35 arm64 emulator and verified 46–47 fps with touch arrow movement; no physical device, release signing or Play submission exists (`gradle` absent). Engine discovery verified Godot 4.8 installed/detected/configured (CP-118) while Unity/Unreal remain not detected; Game Studio can generate a separate minimal Godot 4 project scaffold that runs headless (CP-119). A minimal Godot scaffold can also be exported to Web (index.html/js/wasm/pck) and launched in Chromium (CP-122), but there is no Godot/Unity/Unreal version or export of this reference game; no engine automation is claimed.
- No monetization, ads, live services, multiplayer, store submission or real
  payments. No measured low-end mobile/browser matrix yet; current FPS evidence
  is headless desktop Chrome. Arabic copy is machine-authored and needs a native
  speaker review; Art/audio are original procedural shapes/synthesis, not a
  production asset pipeline.
