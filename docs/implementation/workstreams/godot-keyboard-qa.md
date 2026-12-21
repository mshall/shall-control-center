# Godot reference — real-keyboard end-to-end QA (workstream: godot-keyboard-qa)

**Status: PASS (2026-12-21, Godot `4.8.stable.official.6b1d9928d`, product base `bbd4fc4`).**
Evidence: `reports/evidence/godot-reference-keyboard-qa.json`
(`pass: true`, `zeroConsoleErrors: true`). Script: `scripts/qa/godot-reference/run.mjs`.

## Result

| Check | Result |
| --- | --- |
| All three levels via real Arrow keys (meadow → brook → grove) | **PASS** — `status: all_complete`, `completed: 3`, `done: true`, level 2 (grove), 5/5 lights |
| Stumbles during the keyboard run | **0** on every level |
| Level wall times (from level hand-off to complete) | meadow `4143 ms`, brook `16148 ms` (includes 6250 ms bait wait), grove `11466 ms` (includes 3500 ms bait wait) |
| Reload preserves `all_complete` | **PASS** — after reload: `all_complete`, completed 3, done true, level 2, collected 5/5 |
| `N` after all-complete replays | **PASS** — level 0, playing, completed 0, collected 0, x=76, y=190 |
| Arrow key moves after replay | **PASS** — +52.5 px x in 350 ms |
| `R` restarts | **PASS** — playing, level 0, collected 0, stumbles 0, x=76, y=190 |
| `V` toggles variant | **PASS** — `twilight`, fresh run at level 0 |
| `L` toggles language | **PASS** — `ar` (Arabic HUD rendered in screenshot) |
| `M` toggles mute | **PASS** — `muted: true` |
| variant / language / mute persist across reload | **PASS** — twilight + ar + muted, level 0 playing |
| mute suppresses new sound cues | **PASS** — collected 1 light while muted, soundEvents 0 → 0 |
| unmute restores sound cues | **PASS** — after `M` + `R`, collecting one light: soundEvents 0 → 2 |
| console errors / page errors / failed requests | **0 / 0 / 0** (28 console messages total: Godot logs + WebGL warnings) |
| `d` / `w` (WASD claim) | **FAIL** — 0 px movement for both; see finding below |

Game/export: `gp_209147d4-17a` in project `p_fb75502d`; export mode `godot_reference`,
Godot `4.8`, 32,503,115 bytes. Evidence includes the complete traces before/after every key,
per-level timings, route plans, held-key transition counts and Godot log lines
(`SHALL_GODOT_REFERENCE_LEVEL_COMPLETE` for meadow/brook/grove, `..._COMPLETE levels=3`).

## How it works

1. **Fresh isolation.** `run.mjs` allocates a dynamic loopback port, starts
   `apps/local-runtime/src/server.js` with a fresh `mkdtemp` `SHALL_DATA_DIR` and
   `SHALL_COCKPIT_AUTOSTART=0`, creates a project/game through the public HTTP API, discovers
   and configures the Godot engine, then calls the product's `godot-reference` and
   `godot-export` endpoints. It reads `levels.json` from the actual exported project dir.
   The data dir is removed at the end unless `KEEP_QA_DATA=1`.
2. **Real browser + keys.** Headless Google Chrome via `playwright-core`; the canvas is
   clicked for focus; movement and hotkeys are dispatched only with
   `page.keyboard.down/up` (keyStats: ArrowRight 24↓/24↑, ArrowUp 26/26, ArrowDown 16/16,
   ArrowLeft 2/2, d 1/1, w 1/1; 140 held-key transitions). Game state is only *read* from
   `window.__shallGodotReferenceTrace`; no `evaluate` mutates game state.
3. **Route planner.** 2 px grid (20..620 × 56..342) with the exact game collision rule
   (11 px circle vs walls); Dijkstra legs; TSP DP over firefly order. Chosen orders:
   meadow `[0,1,2]` 572 px; brook `[0,1,2,3]` 1132.6 px; grove `[0,1,2,3,4]` 1241.5 px.
4. **Shadow strategy — bait, slip past, run.** The shadow homes directly on the player at
   36 px/s (brook) / 42 px/s (grove) regardless of walls. Standing still at the level start
   lets it come close; the player then slips past it and executes the route while it trails.
   The script simulates the planned polyline with the game's movement + chase rules for
   every 250 ms wait (keeping ≥45 px gap at the end of the bait), and picks the wait with
   the largest minimum shadow distance: brook **6250 ms** (simulated min distance 49.7 px),
   grove **3500 ms** (simulated min distance 61.4 px). (Distance during the real run is not
   exposed by the game; 0 stumbles and the trace transitions are the real-run evidence.)
5. **Steering.** Continuous trace polling (tens of ticks per second; every tick re-evaluates): for each of 8 directions + idle, simulate 4 game
   frames of axis-separated collision and score by furthest progress along the planned
   polyline (small off-path penalty, carrot tie-break). A move that puts the simulated
   centre inside the firefly's 24 px radius or the exit's 11 px overlap gets a large bonus,
   so the final fraction of a pixel is always closed. Firefly approach nodes are within
   12 px of the centre, well inside the 24 px collection radius.
6. **Recovery.** After an automatic stumble the controller re-baits with the next-best
   simulated wait candidate (collected fireflies survive a stumble). Stuck/leg-end
   situations re-plan from the current position. The successful run needed no stumble
   recovery and no re-plan due to stall.

## Reproduce

```bash
npm install --prefix scripts/qa/godot-reference
node scripts/qa/godot-reference/run.mjs
# optional: QA_PLAN_ONLY=1 node scripts/qa/godot-reference/run.mjs   (routes only)
```

Exit code 0 iff all required checks pass. Overrides: `PLAYWRIGHT_CORE`, `CHROME_PATH`,
`KEEP_QA_DATA=1`, `QA_PLAN_ONLY=1`, `QA_LEVEL_TIMEOUT_MS`.

The committed evidence was produced with
`PLAYWRIGHT_CORE=/tmp/shall-v3-visual/node_modules/playwright-core node scripts/qa/godot-reference/run.mjs`
(playwright-core 1.66.1, Chrome at the default macOS path, Node v24.15.0); the script also
resolves `scripts/qa/godot-reference/node_modules/playwright-core` when installed there.

## Screenshots

- `reports/screenshots/godot-reference-keyboard-all-complete.png` — grove 5/5, stumbles 0,
  “Reference slice complete — all three levels clear”.
- `reports/screenshots/godot-reference-keyboard-all-complete-reloaded.png` — same overlay
  after page reload.
- `reports/screenshots/godot-reference-keyboard-twilight.png` — V → twilight fresh run.
- `reports/screenshots/godot-reference-keyboard-twilight-arabic-muted.png` — Arabic HUD,
  twilight, mute indicator (trace `muted: true`).
- `reports/screenshots/godot-reference-keyboard-reloaded-twilight-arabic-muted.png` — after
  reload, settings persisted.
- `reports/screenshots/godot-reference-keyboard-twilight-arabic-muted-collected.png` —
  one light collected while muted (soundEvents stayed 0).

## Findings for the Lead (product source not modified)

1. **WASD control hint is inaccurate.** Pressing `d` for 300 ms and `w` for 250 ms after
   the replay moved the player 0 px, while ArrowRight moved +52.5 px. The generated
   `project.godot` has no `[input]` action remap and the game reads Godot's built-in
   `ui_left/ui_right/ui_up/ui_down` actions, which respond to Arrow keys (not WASD). Either
   add WASD bindings to the generated project or change the HUD/README text to “Arrows move”
   (the QA success uses real Arrow events).
2. **Trace observability (minor, optional).** `window.__shallGodotReferenceTrace` does not
   expose the shadow position or elapsed time; the QA controller therefore uses a
   simulation-based bait wait and verifies avoidance indirectly (stumble count / collected
   progress). Exposing `shadowX/shadowY/elapsed` would make shadow assertions direct.
3. No other game defect was observed on the reference export: save/reload, replay, restart,
   variant, Arabic text, mute/unmute sound gating and the `all_complete` overlay all behaved
   as designed. FPS dipped at a few trace samples (9–39) under headless SwiftShader + QA
   polling but returned to 60; no gameplay effect (movement is delta-timed).

## Notes / limits

- Evidence is from headless Chrome (SwiftShader WebGL), not a physical device; it is a
  reference export QA, not a store/release build.
- The on-screen “Arrows/WASD” mismatch above is the only failing item and is not in the
  required pass set (the required completion path used Arrow keys).
- `QA_PLAN_ONLY=1` imports the product's `godotReference.js` to print plans; the real run
  does not use that path — it reads `levels.json` from the exported project directory.
