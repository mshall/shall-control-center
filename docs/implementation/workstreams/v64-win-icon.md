# V6.4 — Windows shortcut icon: white rounded-square tile behind the approved 53B mark (w244)

**Status:** BUILT · TESTED (VERIFIED_TEST locally) · **not merged, not pushed**
**Branch:** `swarm/v7-windows-icon` · **Base:** `79bef4b` · **Worktree:** `.worktrees/worker-244-win-icon`
**Worker:** `w244-win-icon` (reports to lead / Integrator; never merges, pushes, or edits `main`)
**Timeline:** tree `tree-5b69afa374319480` · tasks `g-windows-run`, `v7-windows-artifact`
**As of:** 2026-12-22 (Asia/Dubai)

> **Headline:** the Windows package shortcut icon is now a dedicated `windows/Shall.ico` derivative: **7 PNG-in-ICO entries (16/24/32/48/64/128/256 px)** rendering the approved 53B mark on the **same opaque white rounded-square tile as macOS w203** (transparent outside the rounded corners, mark colours unchanged). The Windows builder copies that derivative instead of the transparent web `favicon.ico`; its manifest records the new source/hash/sizes and verifies them. Web favicons, macOS icons, the Windows runtime favicon and every approved SVG master are byte-identical.

## 1. Change

**`scripts/build-brand-assets.mjs`**
- Extracted `rasterise()` and a reusable `pngInIco()` writer (same ICONDIR/ICONDIRENTRY layout the web favicon already used) so the web `favicon.ico` stays byte-identical.
- New Windows derivative: render the existing `wrapper({ size, background: '#FFFFFF', tile: true })` into a temp PNG for each of **16, 24, 32, 48, 64, 128, 256** and assemble `windows/Shall.ico` as PNG-in-ICO. Only the final `.ico` is written into the repo (no stray per-size PNGs under `brand/`).
- Reused w203's exact tile geometry: viewBox 112, white rounded rect at 8/112 inset with 22/112 corner radius, 76/112 mark width, transparent canvas corners. No artwork/colour edit.
- Manifest provenance: new `derivatives.files['windows/Shall.ico']` (format `ico`, `sizes`, `background: '#FFFFFF'`, `source: 'shall-53B-mark.svg'`, bytes, sha256), new `derivatives.windowsIconTreatment` (tile geometry, transparent corners, PNG-in-ICO sizes, mark colours unchanged); `toolchain` now notes the Node PNG-in-ICO assembly.
- The read-only `--check` now covers **21** generated derivatives including the new Windows ICO; it compares bytes/SHA-256 with `manifest.json` and the macOS template ICNS as before.

**`scripts/build-windows-portable.mjs`**
- `ICON_SOURCE_RELATIVE` changed from `brand/shall-53B/derivatives/web/favicon.ico` to **`brand/shall-53B/derivatives/windows/Shall.ico`**; added `WINDOWS_ICON_SIZES` (16, 24, 32, 48, 64, 128, 256).
- New exported `inspectIco(buffer)`: validates ICONDIR type/count, square ascending entries, 32-bit RGBA fields, payload bounds, PNG-in-ICO signature, embedded PNG dimensions equal the directory entry, and the exact 7-size set.
- `writePackageManifest()` now records `icon.format: 'ico'`, `sizes`, `background: '#FFFFFF'`, `bytes`, and an updated white-tile note. The stale "pending from w203 / existing brand favicon.ico" text in `WINDOWS_LIMITS` and the manifest note is replaced.
- `verifyPackageContents()` (used by `verifyWindowsZip` and staging verification) now checks: bundled icon is a valid 7-size PNG-in-ICO; `windows-channel.json.icon` matches; `manifest.icon.file/source/sha256/bytes` match the packaged `<App Name>.ico` (sha256 must equal the manifest's `files[]` entry too via the existing file table). No launcher script referenced an icon; `windows-channel.json` already carried the planned icon file name.

**`packaging/windows/README.md`**: shortcut-icon row and limits note now describe the white-tiled 53B `.ico`, seven sizes, transparent corners, and that in-app browser/PWA favicons remain the original transparent web derivatives.

**`brand/shall-53B/manifest.json`**: regenerated derivatives hashes/provenance (see §4). **`apps/local-runtime/test/v64-win-icon.test.js`**: new 5-test regression suite.

### Files changed (scope only)

| File | Change |
| --- | --- |
| `scripts/build-brand-assets.mjs` | `rasterise`/`pngInIco` reuse + `windows/Shall.ico` generation + `windowsIconTreatment` provenance. |
| `brand/shall-53B/derivatives/windows/Shall.ico` | **New** 15,284 B PNG-in-ICO, 7 sizes, white rounded tile. |
| `brand/shall-53B/manifest.json` | New Windows derivative entry + provenance; web/macOS derivative hashes unchanged. |
| `scripts/build-windows-portable.mjs` | New icon source, `inspectIco`, manifest icon metadata, icon verification, updated notes. |
| `packaging/windows/README.md` | White-tiled icon description (shortcut row + limits). |
| `apps/local-runtime/test/v64-win-icon.test.js` | **New** 5-test suite (manifest, ICO structure, pixel proof, builder wiring, `--check`). |
| `docs/implementation/workstreams/v64-win-icon.md` | This handoff (new). |

**Not edited:** `brand/shall-53B/*.svg` originals, any `web/**` or `macos/**` derivative, `packaging/macos/**`, `app.js`, `v3-client`, migrations, server/runtime source, other tests/docs, dependencies. No merge, push, rebase or installed-app change. No server/watcher started.

## 2. Verification (all in the worktree; Node v24.15.0, macOS 27.0.1 (26A434), Pillow 12.3.0)

### 2.1 Generator and manifest

```
node scripts/build-brand-assets.mjs
→ Built 21 brand derivatives from shall-53B-mark.svg (version 53B-1).
node scripts/build-brand-assets.mjs --check
→ Checked build produced 21 derivatives in temporary directory; all match manifest.json and the macOS app template.
```

- Second generator run produced the **same `windows/Shall.ico` SHA-256** (`89163d6a…fc2b46`); `git status` after regeneration showed only the manifest + Windows ICO (all pre-existing web/macOS derivative files unchanged).
- `git diff --stat` confirms only manifest + scripts + README + new files changed; the 9 web derivatives and 11 macOS derivatives have no diff.

### 2.2 ICO structure

`file brand/shall-53B/derivatives/windows/Shall.ico` → `MS Windows icon resource - 7 icons, 16x16 ... 24x24 ... ; 32 bits/pixel` (PNG RGBA, non-interlaced).

| Entry | px | PNG IHDR | payload bytes | payload SHA-256 | same bytes as macOS iconset |
| ---: | ---: | --- | ---: | --- | --- |
| 0 | 16 | 16x16, 8-bit RGBA | 480 | `34dfd045…76cdda` | `icon_16x16.png` **yes** |
| 1 | 24 | 24x24, 8-bit RGBA | 582 | (24-only size) | — |
| 2 | 32 | 32x32, 8-bit RGBA | 802 | `b4de9607…28ccfe` | `icon_16x16@2x.png` **yes** |
| 3 | 48 | 48x48, 8-bit RGBA | 1140 | (48-only size) | — |
| 4 | 64 | 64x64, 8-bit RGBA | 1607 | `2356484e…7cc3339f` | `icon_32x32@2x.png` **yes** |
| 5 | 128 | 128x128, 8-bit RGBA | 3278 | `2a193080…845a2c` | `icon_128x128.png` **yes** |
| 6 | 256 | 256x256, 8-bit RGBA | 7277 | `7d143359…00b6207` | `icon_128x128@2x.png` **yes** |

`inspectIco()` reports `ok: true`, `count: 7`, `sizes: [16,24,32,48,64,128,256]`. All entries are 32-bit, contiguous, in ascending size; 256 is encoded as 0 in the directory byte per ICO convention; total file 15,284 B ends exactly at EOF. Five shared sizes are **byte-identical** to the macOS w203 white-tiled PNGs — the strongest evidence the treatment is the same. The old transparent `web/favicon.ico` fails `inspectIco()` (3 sizes, 16/32/48), pinned by the new test.

### 2.3 Pixel proof — Pillow, all 7 ICO representations

Decoded each entry with Pillow (`ico.getimage(size).convert('RGBA')`), applied the same analytic checks as w203: all 4 canvas corners `alpha=0`; four inside-tile probes exactly `(255,255,255,255)`; centre alpha 255; no transparent pixel more than 1.6 px inside the rounded-tile signed-distance outline and no opaque pixel more than 1.6 px outside it; zero pixels with a foreign hue; exact approved colours `#FF6B35` and `#C2410C` present; artwork bbox centred on `(w/2,h/2)` within 0.75 px and inside the tile's safe margin.

| px | opaque pure-white px (% of canvas) | orange-family px | foreign hue | exact #FF6B35 + #C2410C | artwork bbox centre |
| ---: | --- | ---: | ---: | --- | --- |
| 16 | 92 (35.9%) | 44 | 0 | yes | (8, 8) = w/2 |
| 24 | 290 (50.3%) | 79 | 0 | yes | (12, 12) |
| 32 | 499 (48.7%) | 131 | 0 | yes | (16, 16) |
| 48 | 1231 (53.4%) | 291 | 0 | yes | (24, 24) |
| 64 | 2256 (55.1%) | 472 | 0 | yes | (32, 32) |
| 128 | 9266 (56.6%) | 1819 | 0 | yes | (64, 64) |
| 256 | 38082 (58.1%) | 7122 | 0 | yes | (128, 128) |

`ALL PILLOW CHECKS PASS`. The 16/32/64/128/256 counts equal w203's macOS iconset pixel counts exactly (same tiled raster); 24 and 48 are new sizes. The lower 16 px white fraction is expected (1 px antialias band + relatively larger mark), same as w203. Visual inspection on a physical Windows desktop was **not** done (no Windows host/Explorer available).

### 2.4 Tests run

| Suite | Result |
| --- | --- |
| `node --test apps/local-runtime/test/v64-win-icon.test.js` (new) | **5 passed, 0 failed, 0 skipped** |
| `branding.test.js` | **5 passed, 0 failed** |
| `v64-icon-white.test.js` | **4 passed, 0 failed** |
| `v64-windows-package.test.js` (default) | **10 passed, 0 failed, 1 skipped** (opt-in E2E) |
| Combined targeted run above | **24 passed, 0 failed, 1 skipped** (25 tests) |
| `SHALL_WINDOWS_PACKAGE_E2E=1 node --test --test-name-pattern='full Windows ZIP build on this machine verifies' apps/local-runtime/test/v64-windows-package.test.js` | **1 passed, 0 failed** (7.3 s; cached Node zip + local npm cache) |
| `node scripts/build-brand-assets.mjs --check` | exit 0 (21 derivatives) |

The new test includes the Node PNG decoder (same approach as w203's test) so the pixel proof is repeatable in CI without Pillow; the Pillow run above is independent evidence. Not run: the whole 200+-file local-runtime suite or opt-in live browser suites (out of scope for this icon-only change).

### 2.5 Windows package build (temp dirs, both channels)

`node scripts/build-windows-portable.mjs --channel all --output <tmp> --work <tmp>` → exit 0 (pre-commit working tree; `sources.git.dirty=true` in the temp manifests). Both ZIPs verified via `verifyWindowsZip()` (`ok: true`, 0 problems).

| Channel | ZIP | bytes | ZIP SHA-256 |
| --- | --- | ---: | --- |
| stable | `Shall-Control-Center-0.1.0-windows-x64-portable.zip` | 46,757,392 | `a9960d53da34783bcfc797de71694f0691b713205b2ccb7a5f8f9c2a1740b328` |
| development | `Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip` | 46,771,508 | `669205dae7690289e250d13aefd9f7395a6bb5d016d8ca67a3650e4d7252a` |

For **both** channels the archive contains `<root>/<App Name>.ico` (stable `Shall Control Center.ico`, dev `Shall Control Center Dev.ico`) with:

- bytes **15,284**, SHA-256 **`89163d6aa431d7a938e42551cc0875c67d59f28ec146306c923f0d7a06fc2b46`**, **byte-identical to `brand/shall-53B/derivatives/windows/Shall.ico`**;
- `package-manifest.json.icon` = `{file:<App Name>.ico, source:'brand/shall-53B/derivatives/windows/Shall.ico', sha256:<above>, bytes:15284, format:'ico', sizes:[16,24,32,48,64,128,256], background:'#FFFFFF', note:'White rounded-square 53B tile …'}`;
- `windows-channel.json.icon` equals the same file name; `manifest.files[]` has the matching size/sha256; the updated `limits[]` icon sentence is white-tile (no w203-pending text);
- the archive also carries `app/brand/shall-53B/derivatives/windows/Shall.ico` with the same hash; `app/brand/shall-53B/derivatives/web/favicon.ico` is still the original transparent web ICO (`9e80b9d5…edae904`), so browser/PWA routes are unchanged.

Temp build directories were outside the repo and are not committed. Post-commit clean-tree rebuild results are recorded in §6.

## 3. New hashes

| Derivative | bytes | sha256 |
| --- | ---: | --- |
| `windows/Shall.ico` | 15284 | `89163d6aa431d7a938e42551cc0875c67d59f28ec146306c923f0d7a06fc2b46` |

Unchanged anchors: mark SVG `fc8dbc7c…782351`; macOS ICNS `d2e0451c…63484c`; web favicon.ico `9e80b9d5…edae904`; all nine web derivative hashes as pinned in `v64-win-icon.test.js` / `v64-icon-white.test.js`. Entry SHA-256s: the manifest JSON and the `.ico` are the only new/changed brand bytes.

## 4. Limits / follow-ups for the Integrator

- **Windows runtime execution remains UNVERIFIED**; this change is about the shortcut icon asset, packaging metadata and static/archive verification. No Windows Explorer/desktop screenshot, Start-menu shortcut, or icon-cache test was possible (macOS host only). The `.cmd` launchers still cannot display a custom Explorer icon; `.ico` is for shortcuts the user creates (unchanged contract).
- **Not edited (out of scope):** `docs/implementation/workstreams/v64-windows.md` still says the w203 white icon is pending and quotes the old favicon.ico hash; `docs/guides/BRANDING.md`, `docs/implementation/TEST_EVIDENCE.md`, other V7 docs/evidence JSONs and prior artifact manifests still describe the old icon. Refresh them when integrating/rebuilding final V7 artifacts.
- Artifact ZIPs above were built from the pre-commit working tree (`sources.git.dirty=true`) and are not committed; a fresh clean build (after commit) will have different ZIP hashes because `generatedAt`/git fields change, but the bundled icon hash must stay `89163d6a…fc2b46`.
- The Windows builder still needs macOS `sips` to regenerate the brand assets (`build-brand-assets.mjs` requires macOS); it consumes the committed `.ico` without needing `sips` at package-build time.
- Windows expects PNG-in-ICO for all sizes; supported by Windows Vista+ and verified with Pillow/`file`/`inspectIco` on macOS, but not rendered by Windows Explorer here.
- No signature/installer changes; no `.ico` is registered with a Start-menu shortcut.

## 5. Resume / next commands

```bash
git -C /Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-244-win-icon status --short
node scripts/build-brand-assets.mjs --check
node --test apps/local-runtime/test/v64-win-icon.test.js
SHALL_WINDOWS_PACKAGE_E2E=1 node --test --test-name-pattern='full Windows ZIP build on this machine verifies' apps/local-runtime/test/v64-windows-package.test.js
```

Next: Integrator reviews the diff, merges `swarm/v7-windows-icon` (base `79bef4b`), rebuilds V7 Windows artifacts so their bundled icon hashes become `89163d6a…fc2b46`, and refreshes the out-of-scope docs listed above.

## 6. Post-commit clean-tree rebuild — commit `c5cff13`

After committing the change, `git status --short` was empty. Both channels were rebuilt from the clean tree to fresh temp dirs (outside the repo) and independently extracted/verified:

| Channel | ZIP | bytes | ZIP SHA-256 |
| --- | --- | ---: | --- |
| stable | `Shall-Control-Center-0.1.0-windows-x64-portable.zip` | 46,757,405 | `56e025f54a0977143a9bde67cedb8dd1b5ba8de691ee7ba0455e301ac03ca805` |
| development | `Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip` | 46,771,509 | `ae87c0eea2d808efe433f85c5d0aa72209afb2b3d8b62bb2112ea2be115a8bdb` |

Both passed `verifyWindowsZip()` (`ok: true`, 0 problems). Their in-archive manifests record `sources.git.commit = c5cff136a282fd7b003c183c5cd9c002a3c5e009`, `branch = swarm/v7-windows-icon`, **`dirty = false`**. In both archives `<App Name>.ico` is 15,284 B with SHA-256 **`89163d6aa431d7a938e42551cc0875c67d59f28ec146306c923f0d7a06fc2b46`**, byte-identical to `brand/shall-53B/derivatives/windows/Shall.ico`; `manifest.icon` and `windows-channel.json.icon` are correct (`source = brand/shall-53B/derivatives/windows/Shall.ico`). The opt-in Windows E2E was re-run on this commit and passed again (`1 passed`, 7.36 s).

ZIP hashes differ from the §2.5 pre-commit build only because `generatedAt` and the git commit/dirty fields differ; the bundled icon hash is identical. (This handoff addendum is the only file changed after `c5cff13`; no source/test/manifest change.)
