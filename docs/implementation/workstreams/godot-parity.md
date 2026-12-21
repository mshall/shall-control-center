# Godot reference external creative query pipeline — handoff

> **Status:** VERIFIED_TEST (real Godot 4.8 headless + real Godot 4.8 Web export in headless Chrome) · **Branch:** `swarm/godot-parity` · **Base:** `bbd4fc4` · **Owner:** worker-1-godot-parity
>
> **Not merged.** The Lead owns integration into `gameStudio.js`, shared docs and the integration branch.

## Changed files (all inside this worker's exclusive scope)

| File | Change |
| --- | --- |
| `packages/shall-product/src/godotReference.js` | Extended `buildGodotReferenceFiles()` (same signature) to generate the external query pipeline, the new `external_query.gd` + `verify_external.gd` files and updated README. |
| `packages/shall-product/src/godotReferenceQuery.js` | New helper: `GODOT_REFERENCE_EXTERNAL_QUERY_GD` (pure GDScript validator) + limit constants. |
| `packages/shall-product/src/godotReferenceExternalVerify.js` | New helper: `GODOT_REFERENCE_EXTERNAL_VERIFY_GD` (headless self-test generated as `verify_external.gd`). |
| `packages/shall-product/src/godotReferenceQueryFixtures.js` | New helper: deterministic valid specs, sample SVG and base64url query encoder for tests/QA. |
| `packages/shall-product/test/godotReference.test.js` | New Node test: builder output + fixtures + real Godot 4.8 headless runs (legacy selftest, external selftest, valid/invalid CLI query). |
| `scripts/qa/godot-reference-parity-headless.mjs` | New QA runner; writes headless evidence JSON. |
| `scripts/qa/godot-reference-parity-web.mjs` | New QA runner; real Godot Web export + Chrome headless (Playwright-core) checks, evidence JSON + screenshots. |
| `reports/evidence/godot-reference-parity-headless-2026-12-21.json` | Headless evidence: 5/5 commands PASS. |
| `reports/evidence/godot-reference-parity-web-2026-12-21.json` | Web evidence: 20/20 checks PASS, 0 console errors, 0 page errors. |
| `reports/screenshots/godot-reference-parity-web-2026-12-21-opening.png` | Opening cinematic overlay + loaded SVG character. |
| `reports/screenshots/godot-reference-parity-web-2026-12-21-playing.png` | After real ArrowRight/ArrowUp collection: animated/rotated SVG character, 1/3 lights, 60 fps. |
| `reports/screenshots/godot-reference-parity-web-2026-12-21-invalid-fallback.png` | Invalid payloads rejected; baseline game still running. |
| `docs/implementation/workstreams/godot-parity.md` | This handoff. |

No shared docs, `gameStudio.js`, `gameStudio.test.js`, `apps/local-runtime/*` or other workers' files were touched.

## Public behavior

### Builder contract

`buildGodotReferenceFiles({ title })` keeps its signature. Its return object now also includes:

- `external_query.gd` — pure validator (`extends RefCounted`, only `static func`s; no `eval`, no shell, no scene loading).
- `verify_external.gd` — headless self-test, invoked only via `godot --headless --path <project> --script res://verify_external.gd`.

`main.gd` now preloads `external_query.gd` and calls `load_external_query(_query_string())` from `_ready()`.

### Where the query comes from

| Surface | Source |
| --- | --- |
| Web export | `JavaScriptBridge.eval("(typeof window !== 'undefined' && window.location) ? window.location.search : ''")`; native Godot 4.8 returns `null` for that eval, which is ignored. |
| Desktop / headless | user CLI argument after `--`: `godot --path <project> -- --shall-query=<query>` (first `--shall-query=` user arg wins). |
| Tests / API | `load_external_query(search)` on the main scene node; accepts a leading `?` or not. Re-callable; resets external state before applying the new query. |

`_trace_state()` is the new pure trace dictionary builder; `_publish_trace()` sends it as JSON to `window.__shallGodotReferenceTrace` every frame. All legacy keys (`x`, `y`, `level`, `levelId`, `collected`, `total`, `stumbles`, `status`, `done`, `remaining`, `completed`, `variant`, `language`, `fps`, `soundEvents`, `muted`) are preserved.

### Query formats and validations

Values are URL query parameters (same names as `game/reference/src/game.js`): `audio`, `anim`, `cine`, `character`. The parser mirrors `URLSearchParams.get` semantics (percent-decodes keys/values, `+` → space, first duplicate key wins, fragment stripped) and URL-safe base64 with optional missing padding. Unknown parameters are ignored. Invalid/absent values never throw and never change game state.

| Param | Payload | Validated shape (same field boundaries as web reference unless noted) |
| --- | --- | --- |
| `audio` | base64url(JSON) | `waveform` ∈ `sine, triangle, square, sawtooth`; `durationMs` finite `80..4000`; `frequencies` array `1..8`, each finite `80..4000`. `notes` is ignored (unused in web gameplay). |
| `anim` | base64url(JSON) | `durationMs` finite `120..6000`; `keyframes` array `2..32`; each frame object with finite `at` in `0..1`; optional `scaleX`, `scaleY`, `translateX`, `translateY`, `rotate` must be finite numbers when non-null; frames sorted by `at` (stable tie-break); `clip` ∈ `idle, hop, glide` else defaults to `idle`. |
| `cine` | base64url(JSON) | `scene` ∈ `arrival, lantern, shadow`; `panels` array `1..6`; each panel has string `title` ≤160 and `caption` ≤200, finite `durationMs` `200..10000`; `shot` defaults to `index+1` and is normalised to `index+1` if not numeric (web does not validate `shot`); `camera` string sliced to 80 chars else `static`. |
| `character` | base64url(SVG text) | Trimmed length `30..40000`, starts with `<svg` + whitespace/`>`; same denylist scan as web after removing the safe SVG namespace strings: `<script`, `on*=` handlers, `foreignObject/image/iframe/object/embed/style/animate/use`, `href=`, `url(`, any `http(s)://`; plus stricter checks: no C0 control characters, width/height (or viewBox, else 300×150 default) each ≤1024 px. |

Stricter-than-web safety limits implemented in `decode_base64url` / parser: raw param ≤120000 chars, JSON text ≤20000 chars, canonical base64 re-encode check, strict UTF-8 round-trip, per-channel type checks. Web's `Number.isFinite` checks are replicated for every numeric field.

Status values per channel in `external_status` (also printed once on load as `SHALL_GODOT_REFERENCE_EXTERNAL_QUERY <json>`):

- `absent` — parameter not present.
- `accepted` — audio/anim/cine accepted; `character` accepted and rasterized reports `loaded` instead.
- `rejected` — plus `<channel>Reason` (e.g. `invalid_base64_chars`, `audio_waveform`, `anim_keyframes`, `cine_panels`, `character_unsafe_svg`, `character_dimensions`, `not_json_object`, `json_too_long`, `base64_too_long`, `non_canonical_base64`, `invalid_utf8`).
- `load_failed` — valid character spec, but Godot could not rasterize the SVG; classic player circle is used.

### Consumption

- **audio**: on firefly collect, a valid external audio cue replaces the default two-tone collect cue (mirrors web `if (!playExternalCue()) { default tones }`). One `AudioStreamWAV` is synthesized locally (22050 Hz mono 16-bit) with the requested waveform and sequential equal slots (`durationMs / frequencies.length`); envelope approximates web's 12 ms attack / decay to 0.0001. `sound_events` and `external_audio_plays` each increment once per external cue; in the Dummy audio driver (headless) it only increments counters, like `_tone`. Muted → no sound, no counter increment. Invalid/absent audio → existing two default tones unchanged.
- **anim**: `animation_time` accumulates `delta` every `_process`; `_animation_transform()` linearly interpolates the sorted keyframes exactly like web `animationTransform` (first/last fallback pair, clamp, null/absent defaults 1/1/0/0/0, periodic by `durationMs`). In `_draw()` the transform is applied via `draw_set_transform(player + translate, deg_to_rad(rotate), Vector2(scaleX, scaleY))` around the player/lantern drawing, then reset. Unlike web (which only applies the transform while a character image is loaded), the Godot port also applies it to the default player circle.
- **cine**: valid spec opens a non-blocking storyboard overlay: on load `cinematic_active=true`, `cinematic_panel=0`; `_process` advances `cinematic_time` and panels using each panel's `durationMs`, then sets `cinematic_active=false`, `cinematic_finished=true`. Overlay shows `SCENE · SHOT n · camera`, title, caption, progress bar and `C dismiss · i/n`. `KEY_C` dismisses (`cinematic_dismissed=true`); per-frame overlay draw lives in `_draw_cinematic(palette)`. (Web only flashes the first panel for 5 s via `flashMessage`; this is a deliberate fuller overlay.)
- **character**: `_load_character_texture()` rasterizes the validated SVG with `Image.load_svg_from_string(svg, scale)` (long side → 128 px, clamped 0.0625..8), rejects textures >2048 px, wraps in `ImageTexture`. When loaded, `_draw_player()` draws it at 46×46 centered on the player plus the animated lantern glow circle (palette `lantern` #ffb347/#ffd08a); otherwise the classic 12 px player circle. Character is drawn under the same animation transform. No network fetch: the SVG bytes come only from the query and are rendered by Godot's local ThorVG.
- **fallback**: invalid payloads clear any previous external state, leave baseline defaults (circle player, default tones, no overlay) and never crash. A later `load_external_query("")` reports all `absent`.

### Trace additions (window.__shallGodotReferenceTrace)

`external` (object: channel → status, plus `<channel>Reason`), `externalAudioPlays`, `hasAudioCue`, `audioCueFrames`, `animationClip` (string|null), `animationFrames`, `hasCharacter`, `characterLoaded`, `hasCinematic`, `cinematicShots`, `cinematicScene` (string|null), `cinematicActive`, `cinematicPanel`, `cinematicFinished`, `cinematicDismissed`, `animationTime`, `draws` (draw-count evidence). Field names match the web reference `getState()` where one exists (`hasCharacter`, `characterLoaded`, `animationClip`, `animationFrames`, `hasAudioCue`, `audioCueFrames`, `hasCinematic`, `cinematicShots`, `cinematicScene`).

### Keys

Existing keys unchanged. Added `C` to dismiss the active cinematic overlay. README inside the generated project documents run commands, formats, limits, differences and the `world` gap.

## Verification (all run on this worktree, final code)

| Command | Result |
| --- | --- |
| `node --test packages/shall-product/test/godotReference.test.js` | **3/3 pass** (builder, fixtures, real Godot headless). |
| `node --test packages/shall-product/test/gameStudio.test.js` | **10/10 pass** (unmodified legacy suite). |
| `node --test packages/shall-product/test/gameBuilds.test.js packages/shall-product/test/gameStudio.test.js packages/shall-product/test/gameWorkforce.test.js packages/shall-product/test/godotReference.test.js` | **17/17 pass**. |
| `node scripts/qa/godot-reference-parity-headless.mjs` | **PASS, 5/5 commands**; evidence `reports/evidence/godot-reference-parity-headless-2026-12-21.json`. |
| `node scripts/qa/godot-reference-parity-web.mjs` | **PASS, 20/20 checks**; evidence `reports/evidence/godot-reference-parity-web-2026-12-21.json` + 3 screenshots. |

Godot: `4.8.stable.official.6b1d9928d` at `/Applications/Godot.app/Contents/MacOS/Godot`. Chrome headless (Playwright-core `1.66.1` installed **temporarily** under `/tmp/shall-godot-visual`, not a repo dependency; script accepts `PLAYWRIGHT_CORE=<dir>`).

Headless QA commands (raw `--headless --path <tmp>`):

1. `--import` → exit 0.
2. `--script res://verify.gd` → exit 0, `SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=3 completed=3 runComplete=true stumbles=1 soundEvents=32 shadowHit=true` (legacy 3 levels/Arabic font/audio/FPS/touch self-test still passes).
3. `--script res://verify_external.gd` → exit 0, `SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE failures=0`. It asserts parser accepts valid specs and rejects bad base64/waveform/duration/range/count/short SVG/`<script>`/`onload=`/`href=`/oversize SVG; it also asserts scene integration (all four accepted/loaded, character texture, draw path ran, audio play replaces default cue, mute silence, animation start/interpolation/midpoint, cinematic advance/finish, trace fields, invalid payloads rejected + state cleared + default-tone fallback, empty query absent).
4. `--quit-after 3 -- --shall-query=<valid all-four query>` → exit 0, `SHALL_GODOT_REFERENCE_EXTERNAL_QUERY {"anim":"accepted","audio":"accepted","character":"loaded","cine":"accepted"}`.
5. `--quit-after 3 -- --shall-query=?audio=!!!!&anim=!!!!&cine=!!!!&character=!!!!` → exit 0, all four `rejected` with `invalid_base64_chars` reason.

Web QA (temporary project → real `--export-release Web`, single-threaded preset; served on an ephemeral 127.0.0.1 port; Chrome `--use-angle=swiftshader --enable-unsafe-swiftshader --no-sandbox`):

- Export status 0; `index.html`, `index.js`, `index.wasm`, `index.pck` present.
- Valid query (`audio` square 240 ms 3 freqs, `anim` hop 1000 ms 3 keyframes, `cine` two panels 8000/9000 ms with shot 2/camera slow push, 64×64 SVG character): trace `external {"anim":"accepted","audio":"accepted","character":"loaded","cine":"accepted"}`, `audioCueFrames=3`, `animationClip=hop`, `animationFrames=3`, `cinematicActive=true`, `cinematicPanel=0`, `hasCharacter/characterLoaded=true`, level meadow 0/3, status playing.
- Overlay screenshot shows SCENE/SHOT/camera/title/caption/progress/C-dismiss. Real `c` key through Chrome → `cinematicDismissed=true`, `cinematicActive=false`.
- Real ArrowRight + ArrowUp keys → collected a firefly (`collected=1`), trace `externalAudioPlays=1`, `soundEvents=1` (external cue, instead of default 2 tones). Playing screenshot shows the SVG character rotated/scaled by the hop animation mid-clip and `1/3` lights at ~60 fps after warm-up.
- Invalid query (`!!!!` for all four) → all four `rejected`/`invalid_base64_chars`; `hasAudioCue/hasCinematic/characterLoaded=false`, no character texture / no overlay state, status playing on meadow, `draws` still advancing (4 → 20).
- No-query page → all four `absent`, baseline meadow 3-light state, playing.
- 0 uncaught page errors and 0 console errors across the three pages.

Not run: an interactive desktop GUI window (macOS has no display used here); only headless Godot CLI + Godot Web export in Chrome headless. No physical-device/mobile or store build claims.

## Known gaps / differences from the web reference

1. **`world` query override is not ported.** Web `externalWorldFromQuery()` (`game/reference/src/game.js` lines 11–24) replaces the level list from `?world=`; the Godot reference still always uses its three built-in levels. (Out of the assigned pipeline list, documented in generated README and evidence `knownGaps`.)
2. **`anim` is applied to the default player circle too**; web applies the transform only inside `if (characterLoaded && characterImage)`.
3. **`cine` is a sequential opening storyboard overlay with per-panel `durationMs`, progress, scene/shot/camera and `C` dismiss**; web only shows the first panel's `title — caption` via `flashMessage(..., 5000)`. The Godot overlay is non-blocking (gameplay continues; no pause).
4. **Character rasterization is Godot's local ThorVG**, not the browser's `Image` decoder. The same denylist is enforced plus control-char and dimension checks. Complex SVGs that ThorVG rasterizes differently/fails become `load_failed` and fall back to the circle; only a simple 64×64 SVG was verified.
5. **Audio is a single pre-mixed `AudioStreamWAV`** approximating web's WebAudio gain ramp (12 ms attack, exponential decay to 0.0001, 0.05 peak; 22050 Hz mono 16-bit vs browser's audio output); `notes` is ignored; timing depends on buffer/sample rounding (`int(slot * 22050)` per frequency). Counters: external cue adds 1 to `soundEvents` and 1 to `externalAudioPlays` (web adds 1 to `soundEvents`).
6. **Validation is slightly stricter**: canonical base64 re-encode, UTF-8 round-trip, JSON text ≤20000, raw base64 ≤120000, SVG ≤40000 chars + intrinsic size ≤1024 px/side, control-char ban. Invalid/padded-noncanonical-but-atob-tolerated inputs may be rejected by Godot. `title`/`caption` length uses Unicode code points (Godot `String.length`) vs JS UTF-16 code units; edge emoji-length inputs can differ by a code unit. Non-numeric `cine.shot` is normalized to panel index; camera/title/caption non-string or non-finite cases follow the web rules above.
7. **`verify_external.gd` is a generated dev-only script**; it is not excluded by the web export preset currently written inside `gameStudio.js` (see integration below).
8. Web reference's HTML buttons/selects are still keyboard/touch only in Godot; Arabic mixed-direction layout polish and exact fox artwork remain existing gaps.

## What the Lead should wire / integrate

1. **`packages/shall-product/src/gameStudio.js`** (outside this worker's scope):
   - `createGodotReferenceProject()`: update the `parity` string to include `external query pipeline (audio/anim/cine/character)`; remove `'external creative asset/cinematic query pipeline'` from `gaps`; optionally add `'generated world query override (world=)'`; adjust `boundary` if desired. `files` will automatically include `external_query.gd` and `verify_external.gd` because the builder returns them and the existing `Object.entries(files)` loop writes everything. `result.levels` stays 3.
   - `exportGodotWeb()` preset `exclude_filter`: change `"verify.gd"` to `"verify.gd,verify_external.gd"` (my QA scripts export with this exclusion; the current gameStudio preset would ship `verify_external.gd` inside the pck, harmless but not intended). Update the reference `boundary` text ("... remains to be verified") if the team wants it to reflect this workstream; do not claim verification in shared docs without running.
   - `gameStudio.test.js` has no assertions on the new file names except existing list checks; 10/10 still pass unmodified here. If you extend it, assert `result.files.includes('external_query.gd')` and the gaps/parity strings after your edit.
2. **Shared records**: update `CURRENT_CHECKPOINT.md`, `TEST_EVIDENCE.md`, `V6_ACCEPTANCE_REGISTER.md`, README/status docs as appropriate (not touched here). Evidence files above are ready to cite.
3. **Product/UI wiring**:
   - No new builder API is required. When the app launches a web export for a game with Creative Studio assets, append the same base64url query the Lantern Meadows web reference uses (`?audio=…&anim=…&cine=…&character=…`) to the exported `index.html` URL. The Godot export reads it from `window.location.search` automatically. Query names/encoders can be reused from `packages/shall-product/src/godotReferenceQueryFixtures.js` (`buildGodotReferenceQuery`) or existing web-reference URL builders.
   - Desktop shells that must pass a query can invoke the project with `-- --shall-query=<query>` (Godot user argument). Headless tests can call `scene.load_external_query(search)`.
   - If a URL can contain very long inline SVG/JSON, consider the 120k raw-param / 40k SVG limits (they are intentionally stricter than unbounded web input).
   - After creating/refreshing a reference project via the UI, an old web export ref is cleared (existing behavior); re-export before serving.
4. **Re-run after merge** (from the integration checkout):
   ```bash
   node --test packages/shall-product/test/godotReference.test.js
   node --test packages/shall-product/test/gameStudio.test.js
   node scripts/qa/godot-reference-parity-headless.mjs
   # requires Chrome + a temporary Playwright-core, e.g.:
   # npm install --prefix /tmp/shall-godot-visual playwright-core --no-audit --no-fund
   node scripts/qa/godot-reference-parity-web.mjs
   ```
   Godot 4.8 binary default: `/Applications/Godot.app/Contents/MacOS/Godot`; override with `GODOT_BIN`. Web QA accepts `CHROME_PATH` and `PLAYWRIGHT_CORE`.
