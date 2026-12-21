# V6 playable reference game — Lantern Meadows web slice

**Status:** playable web vertical slice implemented and browser-verified; native
engine/mobile builds and production asset pipeline pending. Commit/evidence are
tracked in CP-097 and `TEST_EVIDENCE.md`.

## What is delivered

- Original local HTML5 Canvas game at `/game/` with a link from Game Studio.
- Real keyboard controls (arrows/WASD), touch D-pad, collision boundaries,
  collectible fireflies, exit unlock/completion, wandering shadow chaser and
  stumble recovery.
- Three distinct original levels: **First Light** (3 fireflies), **Babbling
  Brook** (4 fireflies + hedge + shadow), **Moonlit Grove** (5 fireflies + maze
  hedges + shadow).
- **Classic / Twilight** variants (palette plus faster shadow; run resets).
- Persisted save/restore of level, position, collected fireflies, completed
  levels, stumbles, elapsed time and settings.
- HUD with level, firefly count, time, stumbles and measured FPS/frame time.
- WebAudio-synthesized collect/complete/stumble cues, audio context lifecycle,
  mute/persist toggle; no third-party samples.
- English/Arabic presentation with RTL UI, localized titles/HUD/instructions/
  controls; world coordinates stay LTR (not mirrored).
- Dedicated offline service worker (`/game/sw.js`) caching all game files and
  game-scoped icons; offline reload verified.
- Deterministic web build and SHA manifest (`node scripts/build-game-reference.mjs`);
  runtime validates build integrity before serving `/game/`.

## Evidence

- Automated build/serving test: `apps/local-runtime/test/v6-game-reference.test.js`.
- Real Playwright QA: `reports/evidence/v6-game-reference-qa-2026-12-21.json`.
  Verified keyboard movement changed player position; firefly collection;
  reload restored position/collected; all three levels completed to
  `all_complete`; level distinctness/shadow presence; Classic→Twilight reset;
  Arabic title/HUD + RTL; mute toggle; service worker controller/ready; offline
  reload with no failed requests; mobile D-pad grid visible and touch moved
  player; measured ~60 fps / 16.7 ms in headless Chrome; zero console errors;
  zero external requests.
- Screenshots: `reports/screenshots/v6-game-reference-desktop.png`,
  `-level2.png`, `-level-complete.png`, `-complete.png`, `-twilight.png`,
  `-ar.png`, `-offline.png`, `-mobile.png`.

## Boundaries (not fabricated)

- This is a **web reference slice**, not an Unreal/Unity/Godot engine project.
  Engine discovery verified Godot 4.8 installed/detected/configured on this Mac
  (Unity/Unreal not detected); a separate minimal Godot 4 scaffold can be
  generated and run headless (CP-119), but this reference game has no engine
  version/export and no engine automation is verified. **iOS simulator shell (CP-100):** a
  SwiftUI/WKWebView native wrapper source and build script exist, and an ad-hoc
  arm64 iOS 17 simulator app was built, installed and launched on a booted
  iPhone 18 Pro simulator (screenshot evidence). It is simulator-only — no device
  provisioning/signing, App Store submission or asset-catalog icon yet.
- No monetization, ads, paid services, analytics, multiplayer, store submission
  or real purchases. Assets are original procedural Canvas/WebAudio code, not a
  character/animation marketplace pipeline. No real device performance matrix;
  only headless desktop Chrome measured. Arabic copy is machine-authored and
  needs native-speaker review.

## Reproduce

```bash
node scripts/build-game-reference.mjs
node --test apps/local-runtime/test/v6-game-reference.test.js
# runtime: http://127.0.0.1:3995/game/
```
