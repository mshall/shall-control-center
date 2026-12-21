# Godot reference — real-keyboard QA

`run.mjs` drives the full three-level Lantern Meadows Godot 4.8 reference export with real
Playwright keyboard events in headless Chrome. It is a QA-side player only: the script reads
`window.__shallGodotReferenceTrace` and never mutates game state.

## Reproduce

From the repository root (with Godot 4.8 + web export templates and Google Chrome installed):

```bash
npm install --prefix scripts/qa/godot-reference
node scripts/qa/godot-reference/run.mjs
```

Optional environment overrides:

| Variable | Purpose |
| --- | --- |
| `PLAYWRIGHT_CORE` | Path to an existing `playwright-core` package (overrides local `node_modules`). |
| `CHROME_PATH` | Chrome executable (default: macOS Google Chrome). |
| `KEEP_QA_DATA=1` | Keep the throwaway data dir instead of removing it after the run. |
| `QA_PLAN_ONLY=1` | Print the computed routes / bait waits and exit (no browser, no export). |
| `QA_LEVEL_TIMEOUT_MS` | Per-level wall-clock cap (default 150000). |

Each run starts the local runtime on a dynamic port with a fresh `mkdtemp` data dir, creates
the project through the public API, runs the product's `godot-reference` + `godot-export`
endpoints (real Godot 4.8 export), then opens `/godot-web/<gameId>/index.html` in headless
Chrome. Evidence is written to `reports/evidence/godot-reference-keyboard-qa.json` and
screenshots to `reports/screenshots/godot-reference-keyboard-*.png`.

## What is verified

- All three levels (meadow → brook → grove) complete via real Arrow key events, with zero
  stumbles, ending in `status=all_complete`, `completed=3`, `done=true`.
- Reload preserves `all_complete`; `N` replays from level 0; `R` restarts the level; `V`
  toggles the palette and starts a fresh run; `L` toggles Arabic; `M` toggles mute.
- Variant/language/mute persist across reload; muted collection adds no sound cue; unmuting
  restores sound cues.
- Zero console errors / page errors / failed requests.

## Controller (why the shadows are survivable)

- Fine-grid (2 px) Dijkstra over the exact game collision geometry, TSP DP over firefly order.
- For shadow levels: wait at the start so the homing shadow comes close, slip past it, and
  run the route while it trails. The wait candidates are simulated with the game's movement
  and shadow chase rules; the wait with the best safe margin is used.
- Steering: every tick simulates the 8 key directions (+ idle) for 4 game frames with the
  game's axis-separated collision and picks the one that advances furthest along the planned
  polyline. Moves into the firefly/exit goal region get a large bonus.
- After an automatic stumble the controller re-baits with the next-best wait candidate
  (collected fireflies survive a stumble). The successful run did not need this fallback.

## Result (2026-12-21, head bbd4fc4)

`pass: true`, zero console errors. Level wall times: meadow 4.1 s, brook 16.1 s (6.25 s bait
wait), grove 11.5 s (3.5 s bait wait), stumbles 0 on all three.

Known finding (not fixed — product source is outside this worktree's scope): pressing `d`
or `w` moved 0 px while Arrow keys worked (+52.5 px in 350 ms). The on-screen/README text
claims "Arrows/WASD move", but the generated `project.godot` has no `[input]` remap for
WASD, so only the built-in `ui_*` arrow actions respond. Either add a WASD input map or
correct the control text.
