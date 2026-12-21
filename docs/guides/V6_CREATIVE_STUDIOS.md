# V6 Creative Studios — original procedural assets

**Scope:** Character Studio, World Studio and Animation Studio are local,
deterministic and versioned under a game project. No external marketplace,
paid provider, AI image/audio service or network call is used.

## Character Studio
- `POST /api/v1/game-studio/games/:id/assets` with
  `{kind:'character', name, palette}` — palettes `ember|moss|moon`.
- Generates original inline SVG from local numeric geometry + palette; spec
  records palette, fox/lantern traits and generator version. Regenerating the
  same kind/name increments version and resets draft status.
- `POST .../games/:id/assets/import` with `{kind:'character'|'world', name, svgText}`
  imports owner-supplied SVG only after validation: starts with `<svg`, bounded
  size, rejects scripts, event handlers, foreignObject/image/iframe/object/embed/
  style/animate/use, href/xlink:href, external URLs and CSS `url(`. Standard SVG
  namespace is allowed. Content is displayed only through an SVG data URL image,
  not injected into the page as markup.

## World Studio
- `{kind:'world', name, theme:'meadow'|'twilight'|'frost', seed}` — deterministic
  seeded generator produces width/height, start, exit, 6 corridor walls, 4
  non-overlapping fireflies, shadow flag and a local SVG preview. World specs are
  validated to bounds.
- **Play generated world (CP-106):** each world asset card exposes a
  `/game/?world=<base64url-json>` link. The reference game validates/sanitizes the
  encoded spec (finite coordinates, bounds, wall/firefly limits), loads it as a
  single generated level and completes normally. This is an explicit local play
  link, not an engine export; generated worlds are not written into the three
  default levels.
- **Active play defaults + Play this game (CP-108/113):** asset cards have **Use as active world/character/animation/audio/cinematic**; per-game defaults persist on the game record. Setting a different character clears an animation that referenced the old character; an explicit mismatched animation is rejected. Game card **Play this game** fetches `/play-profile` and opens the composed validated query link (world/character/animation/audio/cine); no active asset → instruction toast. All specs are revalidated by the game. Common `complete` still means world+character+animation; `fullSet` means all five; audio alone or cinematic alone makes the game `playable`.
- **Play with character / animation (CP-107):** character cards expose
  `/game/?character=<base64-svg>` and animation cards expose the character link
  plus `&anim=<base64-json>`. The game validates the SVG (bounded, no active/
  external content) and animation keyframes (allowed finite fields, 0…1 times,
  duration 120–6000 ms), loads the SVG as a data-URL image and applies the clip
  transform to the player sprite. Invalid specs fall back to the built-in vector
  fox. This is gameplay binding, not engine animation graph export.

## Animation Studio
- `{kind:'animation', name, characterAssetId, clip:'idle'|'hop'|'glide', durationMs}`
  — clip references a character asset in the same game. Creates keyframes
  (`scaleX/Y`, `translateX/Y`, rotate finite, `at` 0…1).
- `POST /api/v1/game-studio/assets/:id/check` validates keyframes and character
  reference, then marks the clip approved. Applying is a UI preview/spec; it is not
  an engine animation graph.
- `POST /api/v1/game-studio/assets/:id/approve` records owner approval for any
  asset. Assets start draft; creation increments version.

## Audio Studio (CP-110)
- `{kind:'audio', name, waveform:'sine'|'triangle'|'square'|'sawtooth', baseHz:80…2000, durationMs:80…4000, notes:[semitone offsets -24…24, 1…8]}` — deterministic WebAudio cue spec with computed frequencies. UI **Preview synthesized cue** plays locally using WebAudio (no samples, network or licensing dependency). Stored as a draft asset; regeneration increments version. No engine audio export.
- **Play with audio (CP-111):** audio asset cards expose `/game/?audio=<base64 JSON>`. The game validates waveform, duration (80–4000ms), 1–8 finite frequencies (80–4000Hz), then uses that cue on firefly collection (replacing built-in chime) with the existing persisted mute and WebAudio context. Invalid specs fall back to built-in tones. This is query play binding, not an engine audio bank.
## Cinematic Studio (CP-110)
- `{kind:'cinematic', name, scene:'arrival'|'lantern'|'shadow', characterAssetId?}` — deterministic 3-shot storyboard spec (titles, durations, camera, captions, optional same-game character) + SVG storyboard preview. Not a rendered cinematic/video/engine timeline; owner can approve via asset endpoint.
## API / evidence
- Routes: list/create assets under a game, import, get asset, check animation,
  approve asset. Service: `GameStudioService` methods + migration
  `0051_v6_creative_studios`.
- Tests: `gameStudio.test.js` Creative Studios test (deterministic generation,
  versioning, validation, safe import rejection, animation check/approval).
- Real Playwright QA: `reports/evidence/v6-creative-studios-qa-2026-12-21.json`:
  generated Character (Ember Fox), World (seed 42), Animation (Hop) via Game
  Studio modal, previews loaded, animation check marked approved, safe SVG import
  added; zero console errors. Screenshot `v6-creative-studios.png`. Generated-world
  play QA: `reports/evidence/v6-generated-world-qa-2026-12-21.json` +
  `v6-generated-world-play.png` — UI link opened `/game/?world=…`, loaded one
  generated level with matching walls/fireflies, collected all 4 and reached exit
  (`all_complete`), zero console errors.

**Limits:** original procedural art/audio/storyboard specs only (not production-quality/multi-format
assets), no AI generation/3D studio or rendered video/audio engine export, audio cues are playable via explicit query link; generated worlds are playable via explicit query link but not exported to an engine,
no engine project/build or external marketplace integration.
