# Godot reference polish — world override, Arabic RTL HUD, trace shadow/elapsed (workstream: godot-polish)

> **Status:** VERIFIED_TEST (real Godot 4.8 headless + real Godot 4.8 Web export in headless Chrome) · **Branch:** `swarm/godot-polish` · **Base:** `c5a2114` · **Owner:** worker-18-godot-polish
>
> **Not merged.** The Lead owns integration. No shared docs, `gameStudio.js`, `apps/local-runtime/*` or other workers' files were touched.

## Changed files (all inside the worker's exclusive scope)

| File | Change |
| --- | --- |
| `packages/shall-product/src/godotReferenceWorld.js` | **New.** `GODOT_REFERENCE_WORLD_GD` (pure, safe `world=` validator generated as `world_query.gd`) + `GODOT_REFERENCE_WORLD_VERIFY_GD` (headless self-test generated as `verify_world.gd`) + `GODOT_REFERENCE_WORLD_LIMITS`. |
| `packages/shall-product/src/godotReference.js` | `world=` override wiring (`WorldQuery` preload, `default_levels`, `_apply_world_query`), additive trace fields, Arabic RTL HUD layout polish, localized hints, mirrored d-pad, completion-heading auto-fit, key-change repaint, sticky touch-d-pad fix, README updates. |
| `packages/shall-product/test/godotReference.test.js` | Builder/README/trace/RTL assertions + real Godot `verify_world.gd` run + valid/invalid `world=` CLI runs. |
| `scripts/qa/godot-reference-polish-headless.mjs` | **New.** 9-command headless QA evidence runner. |
| `scripts/qa/godot-reference-polish-web.mjs` | **New.** Real Godot Web export + Chromium QA (44 checks, 8 screenshots). |
| `reports/evidence/godot-reference-polish-headless-2026-12-21.json` | Headless evidence: **9/9 PASS**. |
| `reports/evidence/godot-reference-polish-web-2026-12-21.json` | Web evidence: **44/44 checks PASS**, 0 console errors, 0 page errors. |
| `reports/screenshots/godot-reference-polish-2026-12-21-*.png` | 8 screenshots (English HUD, Arabic RTL HUD, Arabic RTL message, generated shadow world, generated world + external channels, completion EN/AR, rejected-world fallback). |
| `docs/implementation/workstreams/godot-polish.md` | This handoff. |

`scripts/qa/godot-reference/run.mjs` was run unmodified as a regression check (it overwrites `reports/evidence/godot-reference-keyboard-qa.json` and the `reports/screenshots/godot-reference-keyboard-*.png` set, allowed for this worker). Result is recorded in the verification table below.

## 1. Generated-world `world=` override parity (gap closed)

`buildGodotReferenceFiles()` now also returns **`world_query.gd`** and **`verify_world.gd`**; `main.gd` preloads `WorldQuery` and calls `_apply_world_query(search)` from `load_external_query(search)` (so the same web-export `window.location.search`, desktop/CLI `-- --shall-query=`, and test `load_external_query()` surfaces work).

Validation mirrors `game/reference/src/game.js` `externalWorldFromQuery()` (lines 11–24):

| Check | Godot implementation |
| --- | --- |
| `world` param lookup | first duplicate wins, `?` optional, `#fragment` stripped, percent-decoding, `+`→space (mirrors `URLSearchParams.get`). **Empty value = absent** like web `if (!raw)`. |
| decoding | shared strict base64url decoder from `external_query.gd`: URL-safe chars, optional padding, canonical re-encode check, strict UTF-8 round-trip, ≤120000 raw chars. |
| JSON | `JSON.parse_string`, must be an object, decoded text ≤20000 chars (same safety budget as other channels). |
| `start {x,y}` / `exit {x,y,w,h}` | must be objects with finite int/float fields (`world_bounds`). |
| `walls` | non-array → `[]`; entries with length ≠ 4 or non-finite values are **filtered out** (not rejected); first 80 valid kept; each kept wall must satisfy `0 < w ≤ 640`, `0 < h ≤ 360` (`world_wall_size`). |
| `fireflies` | non-array → `[]`; only `[x,y]` finite pairs kept; first 40 valid kept; empty after filtering → rejected (`world_no_fireflies`). |
| bounds | start must be inside a 20 px margin: `20 ≤ x ≤ 620`, `20 ≤ y ≤ 340` (`world_start_outside`); exit position inside `0..640 × 0..360` (`world_exit_outside`). |
| `shadow` | JS truthiness (`false/0/""/null` falsy, `{}`/`[]` truthy); position `clamp(start.x+40, 30, 610)` / `clamp(start.y-40, 70, 330)`, speed 36. |
| `seed` | `Number(seed) || 42` approximation: 0/absent/non-numeric → 42 (code comment documents the approximation for exotic JS coercions). |
| result | `{id:"generated", title_en:"Generated World", title_ar:"عالم مولد", seed, start, exit, walls, fireflies, shadow}` in the same shape as built-in LEVELS. |

**State behavior**

- `var default_levels` keeps the 3 built-in levels (`Meadow/Brook/Grove`) untouched; `LEVELS` starts as the default 3.
- A **valid** override sets `LEVELS = [generated_world]` (exactly one level) and calls `_fresh_run(false)` — resets level index, player to the generated `start`, collected/completed/stumbles/elapsed/status — **preserving variant/language/mute**. Shows the localized "generated world loaded" message and saves.
- **Absent / empty / invalid** world keeps or restores the default 3 levels; invalid ones record `world_reason`. A rejected world never resets the current default run.
- Single-level completion works: collecting all generated fireflies then reaching the exit sets `status=all_complete`, `run_complete=true`, `completed=[0]`; `N` replays the generated world (`_fresh_run`, still 1 level). Verified in `verify_world.gd` and in the real browser with real ArrowRight key hold.
- `load_external_query()` stays re-callable: clearing the query restores the default 3 levels and absents the world state.
- `world=` coexists with `audio`/`anim`/`cine`/`character` in the same query (verified in browser).

**New trace keys** (all existing keys preserved; list asserted in QA): `world` (`absent|loaded|rejected`), `worldReason` (string when rejected else null), `levelCount`, `levelSeed`, `levelTitle`. World-status marker printed as `SHALL_GODOT_REFERENCE_WORLD {"levels":N,"reason":"...","status":"..."}`.

## 2. Arabic mixed-direction HUD/layout polish (gap closed)

Evidence screenshots (real Web export in Chromium, 1100×820, 640×460 game viewport stretched):
`reports/screenshots/godot-reference-polish-2026-12-21-arabic-rtl-hud.png`,
`...-arabic-rtl-message.png`, `...-world-complete-ar.png` (visually inspected).

What changed:

- **Explicit direction/alignment helper** `_draw_label(pos, text, width, font_size, ink)`: English stays `HORIZONTAL_ALIGNMENT_LEFT + TextServer.DIRECTION_LTR` (unchanged look); Arabic uses `HORIZONTAL_ALIGNMENT_RIGHT + TextServer.DIRECTION_RTL` for the HUD metrics line, controls line, completion heading, completion controls, message strip and bottom hints.
- **Numbers / keys**: every Latin key token in the Arabic controls and hint strings is wrapped in Unicode LRI/PDI isolates (`\u2066R\u2069`, `\u2066WASD\u2069`, `\u2066Esc\u2069`, …), so keys stay intact and in the natural RTL reading order (`R إعادة`, …).
- **FPS**: the reading is forced LTR and, in Arabic, the `N.N ms` measurement is isolated as one LTR run (`%d %s · \u2066%.1f ms\u2069`) — without this, Godot bidi turned digits after Arabic into Arabic numbers and rendered `ms 18.2 · إطار/ث 55` (see pre-fix keyboard screenshot); now it renders `60 إطار/ث · 16.7 ms`. In Arabic the FPS block moves to the mirrored **top-left** slot so it cannot collide with the right-aligned controls line; English stays top-right at x=500.
- **Bottom hints**: the second hint line is now localized (`hints` key: `M mute · L language · …` / Arabic equivalent) instead of always-English; `touchHint` was moved into I18N. Both are right-aligned in the left box in Arabic.
- **Mirrored d-pad layout**: in Arabic `_dpad_rects()` returns the cluster anchored on the right (up 524,370; left 490,406; down 524,406; right 558,406) keeping left/right arrow semantics; hit-testing uses the same function so visual and input rects stay aligned. English rects are unchanged. The d-pad is drawn to the right and hints occupy the left box.
- **Completion heading auto-fit**: the completion text was clipped in both languages at font 20 (the string is wider than the 468 px box); the heading now shrinks from 20 to at most 12 until `ui_font.get_string_size(...) <= 468`. Screenshots confirm the full English and Arabic completion messages fit.
- **Repaint on key changes**: `_unhandled_key_input` now calls `queue_redraw()` after handling a key, so toggling `L` (or dismissing `C`) on the completion overlay repaints the Arabic overlay even though `_process` no longer queues redraw when status != playing. Before, the trace switched to `ar` but the screen stayed English (the first QA run produced byte-identical EN/AR completion screenshots; the script now asserts they differ).
- **Pre-existing sticky touch-d-pad bug fixed** (found while verifying the mirrored hit rects): `_refresh_touch()` summed `touch_dirs.values()` which included its own `_sum` entry, so releasing a mouse/touch button left `_sum` stuck forever and the player kept moving. It now skips `_sum`. `verify.gd` asserts press sums to the direction and release returns to zero; `rtlDpad=true touchRelease=true` is added to the `SHALL_GODOT_REFERENCE_SELFTEST_DONE` line. Real browser QA holds the mirrored right/left d-pad buttons with the mouse and confirms movement then `R` resets cleanly.
- `L` language toggle clears held `touch_dirs` so a held direction cannot survive the layout switch.

## 3. Trace additions for shadow / elapsed (optional item done)

Added without changing existing keys: `hasShadow`, `shadowX` / `shadowY` (numbers when a shadow exists, otherwise `null`), `shadowSpeed` (level speed × 1.55 in twilight, else null), `elapsed` (seconds float), `elapsedMs` (int), `levelTitle`, `levelCount`, `levelSeed` alongside the world keys above. QA asserts all previous trace keys (`x,y,level,levelId,collected,total,stumbles,status,done,remaining,completed,variant,language,fps,soundEvents,muted,external,externalAudioPlays,hasCharacter,characterLoaded,animationClip,animationFrames,hasAudioCue,audioCueFrames,hasCinematic,cinematicShots,cinematicScene,cinematicActive,cinematicPanel,cinematicFinished,cinematicDismissed,animationTime,draws`) are still present.

## Verification (all on this worktree, final code)

| Command | Result |
| --- | --- |
| `node --test packages/shall-product/test/godotReference.test.js` | **3/3 PASS** — builder/README/trace/RTL assertions, real Godot legacy + external + world self-tests, valid/invalid world CLI. |
| `node --test packages/shall-product/test/gameStudio.test.js` | **10/10 PASS**. |
| `node scripts/qa/godot-reference-polish-headless.mjs` | **9/9 PASS**; evidence `reports/evidence/godot-reference-polish-headless-2026-12-21.json`. |
| `node scripts/qa/godot-reference-polish-web.mjs` | **44/44 checks PASS**, 0 console errors, 0 page errors; evidence `reports/evidence/godot-reference-polish-web-2026-12-21.json`; 8 screenshots. |
| `PLAYWRIGHT_CORE=/tmp/shall-godot-visual/node_modules/playwright-core node scripts/qa/godot-reference/run.mjs` | **PASS** — unchanged full real-keyboard three-level regression: all 16 required checks true; meadow 3835 ms / brook 13507 ms / grove 11472 ms; 0 stumbles; 152 key events; 0 console/page errors; Arrow keys + WASD `d`/`w`, reload, N/R/V/L/M, mute/unmute all pass. |

Godot `4.8.stable.official.6b1d9928d` at `/Applications/Godot.app/Contents/MacOS/Godot`; Chrome headless via `playwright-core` 1.66.1 at `/tmp/shall-godot-visual/node_modules/playwright-core`; Node v24.15.0.

### Headless results (real Godot, temp project)

`--import` exit 0; `verify.gd` → `SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=3 completed=3 runComplete=true stumbles=1 soundEvents=32 shadowHit=true rtlDpad=true touchRelease=true`; `verify_external.gd` → `... failures=0`; `verify_world.gd` → `SHALL_GODOT_REFERENCE_WORLD_SELFTEST_DONE failures=0` plus `SHALL_GODOT_REFERENCE_COMPLETE levels=1 stumbles=0`; CLI valid world → `SHALL_GODOT_REFERENCE_WORLD {"levels":1,"reason":"","status":"loaded"}`; CLI `?world=!!!!` → rejected `invalid_base64_chars` with `levels:3`; out-of-bounds start → `world_start_outside`; empty fireflies → `world_no_fireflies`; 700 px wall → `world_wall_size`.

`verify_world.gd` covers: accept + title/id/seed/walls/fireflies/shadow; shadow clamp edges; seed defaults; shadow truthiness (`false`, `0`, `{}`); filtering/capping walls (80) and fireflies (40); zero/negative/oversize walls; start 19/621/y-19/y-341 and exit outside rejects; string numeric fields; JSON array; bad base64; >120001 base64; >20000 JSON chars; boundary box edges; query extraction (duplicate-first, `%77orld`, fragment, `?world=`, percent-encoded standard base64); scene integration (3 levels → 1 generated, resets run, shadow applied, trace fields/elapsed, existing trace keys, single-level completion, N replay, rejected world keeps 3 default levels, malformed base64 safely rejected, world+audio coexist, empty query restores meadow/brook/grove, absent trace values).

### Real Web export + Chromium (44 checks)

Single-threaded Web export of the generated project, served on an ephemeral 127.0.0.1 port, headless Chrome via playwright-core. Highlights:

- Baseline (English): `world=absent`, `levelCount=3`, `levelId=meadow`, `total=3`, `levelSeed=11`, `levelTitle="First Light"`, no shadow (`shadowX/Y/Speed=null`), `elapsed` advances in trace, all legacy+new trace keys present, all 4 external channels absent.
- Real keys: ArrowRight, `w`, `d` move the player; default collect cue fires 2 tones; `m` mutes (no sound increment on collect), second `m` unmutes and cue resumes. `r` resets to start.
- Arabic (`l`): `language="ar"`, `levelTitle="الضوء الأول"`; screenshot `arabic-rtl-hud.png`; real mouse hold on the **mirrored right** d-pad rect (logical 585,422) moves right, **mirrored left** rect (517,422) moves left; `v` shows the Arabic variant message (`arabic-rtl-message.png`); `l` back to English, `v`/`m` restore classic/unmuted.
- World shadow world (seed 17): `world=loaded`, 1 level, `levelId="generated"`, `levelTitle="Generated World"`, start (100,200), seed 17, shadow `(140,160)` speed 36 reported by trace then visibly homing via `shadowX/shadowY`; screenshot `world-shadow.png`.
- World + all external channels (`audio/anim/cine/character`): all accepted/loaded, `audioCueFrames=3`, `animationClip="hop"`, `characterLoaded=true`, cinematic opens and `c` dismisses; `shadow:false` → no shadow; `world-external.png`. Completing the single level with a real ArrowRight hold gives `all_complete`, `done=true`, `completed=1`, `collected=3`, `levelCount=1`, elapsed ~2.1 s; `l` on the completion overlay repaints Arabic (screenshots differ) and `n` replays the generated world at its start.
- Rejected world (start x=5): `world="rejected"`, `worldReason="world_start_outside"`, `levelCount=3`, `meadow`, total 3, playing, draws advance; `?world=!!!!` → rejected `invalid_base64_chars`, 3 levels intact. `world-rejected.png`.
- No uncaught page errors, no console errors; Godot log contains `SHALL_GODOT_REFERENCE_ARABIC_FONT_OK`.

### Existing full real-keyboard QA regression (PASS, 16/16 checks)

`scripts/qa/godot-reference/run.mjs` (unmodified) drove all three default levels with real `page.keyboard.down/up`: meadow complete 3835 ms, brook complete 13507 ms (6250 ms shadow bait wait), grove all_complete 11472 ms (3500 ms bait wait); 0 stumbles; 152 key events. Checks true: `allThreeLevelsCompletedByKeyboard`, `allComplete`, `reloadPreservesAllComplete`, `nReplayReset`, `arrowKeyMovedAfterReplay`, `wasdDMoved`, `wasdWMoved`, `rRestart`, `vToggleVariant`, `lToggleLanguage`, `mToggleMute`, `settingsPersistAcrossReload`, `muteSuppressesNewSound`, `unmuteRestoresNewSound`, `zeroConsoleErrors`, `noFailedRequests`. Evidence: `reports/evidence/godot-reference-keyboard-qa.json` (rewritten 2026-12-21T16:09:10.561Z) and the refreshed `reports/screenshots/godot-reference-keyboard-*.png` (the Arabic twilight screenshot now shows the new RTL HUD: FPS top-left `60 إطار/ث · 16.7 ms`, d-pad mirrored right, localized hint lines).

## Remaining gaps / differences from the web reference (unchanged or out of scope)

1. **Audio envelope** still approximates the web WebAudio attack/decay shape (unchanged from previous workstream).
2. **`anim` applies to the default player circle too** (web only applies it while a character image is loaded); **`cine` is a sequential overlay with C-dismiss** rather than only flashing the first panel for 5 s (deliberate prior behavior).
3. **HTML buttons/selects are replaced by keyboard/touch controls** (no DOM UI in the Godot reference); the d-pad is a lower strip, mirrored to the right in Arabic.
4. **Stale static `knownGaps` text outside this worker's scope**: `scripts/qa/godot-reference-parity-headless.mjs` (lines ~113–118) and `scripts/qa/godot-reference-parity-web.mjs` / `docs/implementation/workstreams/godot-parity.md` still say the `world` override is not ported and Arabic polish is not done. They were not edited (not in this worker's exclusive scope). The Lead should refresh those strings/notes on merge (evidence files from that workstream are historical snapshots of the previous commit).
5. **`gameStudio.js` export `exclude_filter`** still lists only `verify.gd,verify_external.gd`; the new `verify_world.gd` is therefore bundled in product exports (harmless, it is never auto-run; `world_query.gd` must be included anyway). Optional one-line follow-up in `gameStudio.js` outside this scope.
6. `world` seed coercion is an approximation for exotic JS `Number(...)` inputs (e.g. array/string-exponent forms); all normal numeric/string seeds match. Seed is not used for gameplay RNG in this Godot port (as before).
7. Not run: interactive desktop GUI Godot window, physical mobile touch device, store/release builds. Touch d-pad was verified via headless logic (`verify.gd`) + real Chromium mouse button events on the Web export; the earlier d-pad touch evidence (pre-fix) is not re-generated for real `InputEventScreenTouch` here — the shared `_unhandled_input`/`_dpad_at` path is covered, and the sticky-sum fix is in `_refresh_touch` used by both.

## Reproduce

```bash
node --test packages/shall-product/test/godotReference.test.js
node --test packages/shall-product/test/gameStudio.test.js
node scripts/qa/godot-reference-polish-headless.mjs
PLAYWRIGHT_CORE=/tmp/shall-godot-visual/node_modules/playwright-core node scripts/qa/godot-reference-polish-web.mjs
```
