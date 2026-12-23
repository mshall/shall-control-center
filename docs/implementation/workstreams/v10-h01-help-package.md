# V10 H01/H08 — package-time offline help bundle for macOS and Windows (SW-336)

> **Status:** BUILT · FIXTURE_TESTED · TEMP_PACKAGE_VERIFIED — both packaging pipelines now build one validated offline help bundle + static site from `docs/help/shall-help.v1.json`, embed it in the packaged runtime payload, and verify its hashes against the package manifest. **Not merged, not independently reviewed, not H01/H07/H08 completion, not a GUI or Windows-execution claim.**
>
> **Branch:** `swarm/v10-h01-help-package-integration` · **Worktree:** `.worktrees/worker-336-help-package` · **Base:** `a306f0de49d6ee9f8257b8ec0eb6c6b6db96b614`
> **Task:** SW-336 / H01 / H08 (H06/H07 context) · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Worker:** `w336-help-package`

**Read for this slice:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 H01/H07/H08 rows, `docs/implementation/workstreams/v10-h01-help-bundle.md`, `v10-h01-help-runtime.md`, `v10-h01-h05-help-static-renderer.md`, `v10-help-core.md`, `packages/shall-product/src/helpBundle.js`, `packages/shall-product/src/helpStaticRenderer.js`, `apps/local-runtime/src/helpRuntime.js`, `scripts/package-macos-dmg.sh`, `scripts/build-windows-portable.mjs`, `scripts/v64-package-helpers.mjs`, and the existing `v64-package*.test.js` / `v64-windows-package.test.js` manifest tests.

---

## 1. Scope files

| File | Change |
|---|---|
| `scripts/build-help-bundle.mjs` | **NEW** — build-time help payload builder, deterministic package metadata, directory + in-memory verifiers, `--verify` CLI. Reuses only pure `helpBundle` + `helpStaticRenderer`. |
| `scripts/v64-package-helpers.mjs` | macOS wiring: `assembleApp` builds the payload into `Contents/Resources/runtime`; `verifyAppStructure` requires it; `finalizePackage` verifies it and writes `manifest.help`; `verifyManifest` re-verifies against `manifest.help`. |
| `scripts/package-macos-dmg.sh` | Checks the builder is present, documents the help payload, and prints the help bundle digest / review status in the machine-readable summary. |
| `scripts/build-windows-portable.mjs` | Windows wiring: `stageWindowsPackage` builds the payload into `app/`; `writePackageManifest` verifies it and writes `manifest.help`; `verifyPackageContents` runs `verifyHelpPayloadFiles` (used by ZIP and staging verification); results expose `help`. |
| `apps/local-runtime/test/v10-help-package.test.js` | **NEW** — 5 tests: deterministic bundle/static build, fail-closed missing/invalid/secret/private-path cases, tamper detection, Windows staging + manifest verification, macOS helper wiring. |
| `apps/local-runtime/test/v64-package.test.js` | Development DMG + Stable app tests now assert help files exist and verify, check `manifest.help`, and the running packaged Development app fetches `/api/v1/help/status` 200 with honest metadata and matching digests. |
| `apps/local-runtime/test/v64-windows-package.test.js` | Opt-in full Windows ZIP test asserts `manifest.help`, the packaged help/static/source entries and `verification.help`. |
| `docs/implementation/workstreams/v10-h01-help-package.md` | **NEW** — this handoff. |
| `reports/evidence/v10-h01-help-package-2026-12-23.json` | **NEW** — machine-readable baseline/artifact/test evidence. |

**Not edited:** `app.js`, `helpRuntime.js`, `v3-client.js`, `docs/help/**`, pure help modules/tests, migrations, package-lock or app features. No runtime code change was needed: the existing w324 `helpRuntime` resolves `../../../docs/help/shall-help.v1.json` from its own module file, so the packaged source copy at `<runtime-root>/docs/help/shall-help.v1.json` is the bundled path it already understands.

---

## 2. What landed

### 2.1 One builder from the merged source

`createHelpPayload()` / `buildHelpPayload()` in `scripts/build-help-bundle.mjs`:

1. Read `docs/help/shall-help.v1.json` (or an explicit test `--source`), then check `schema: shall.help.source.v1`, non-empty `version` and non-empty `articles`.
2. Call pure `buildHelpBundle(source)` — no clock, no random, no network; `generatedAt` stays `null` unless the caller pins `--generated-at`, and `--now` pins coverage evaluation (defaults to the source's `evaluatedAt`).
3. Call pure `validateHelpBundle(bundle, { source })`; any failure aborts. `--require-reviewed` / `--require-coverage` are supported and honestly fail on the baseline.
4. Call pure `renderHelpStaticSite(bundle, { source })` on that same bundle, then `verifyHelpStaticExport(site)`; assert `site.manifest.bundleExportDigest === bundle.manifest.exportDigest`.
5. Write the payload, then write `help/help-package.json` (metadata below) and return it.

Payload below the runtime root (macOS `Contents/Resources/runtime`, Windows `app/`):

| Path | Purpose |
|---|---|
| `docs/help/shall-help.v1.json` | exact source bytes at the existing w324 module-relative path; the help API resolves this bundled path in the installed artifact |
| `help/help-bundle.json` | canonical validated `shall.help.bundle.v1` export (newline-terminated) |
| `help/static/manifest.json` | static export manifest from `renderHelpStaticSite` |
| `help/static/<locale>/index.html` | rendered standalone static page (`en` LTR, `ar` RTL) |
| `help/help-package.json` | package metadata + descriptor list for every generated file (self not listed, avoiding a recursive hash) |

`help-package.json` and the package manifest's `help` block carry:

- **bundle**: `schema`, `version`, `path`, `bytes`, `sha256`, `exportDigest`
- **source**: `schema`, `version`, `sourceHash`, `sourceStatus`, dates, behavior baseline, `path`, raw `bytes`/`sha256`
- **static**: export schema/version, manifest path + `sha256`/bytes, `bundleExportDigest`, locales, pages (`locale`, `direction`, `mediaType`, path, bytes, sha256), counts, validation
- **counts**: locales, articles per locale, sections per locale, localized/total articles, error codes, flags, search documents, assets, screens/actions, static pages/files
- **assets**: asset count, `manifestSha256` (assets section hash), manifest entries (baseline: `count=0`, `manifest=[]`)
- **review**: `reviewed`, `pendingReview` (= bundle `review.critical.unreviewed.length`), `pendingReviewArticles`, `selfCertified`, `qualifies`, `status`, coverage status, `releaseReady`, critical totals/verified/unreviewed, benchmark reviewed
- **validation**: `ok`, failure/warning counts, warning counts by code, `criticalUnreviewed`, `coverageOk`, `reviewReady`, `releaseReady`
- **files**: role (`source` / `bundle` / `static-manifest` / `static-page`), relative path, bytes, sha256, page locale/direction

### 2.2 Fail-closed at build time

The builder throws `HelpPackageError` (CLI exits 1) before writing any payload for:

- missing/unreadable source (`help-package/source-missing`);
- invalid JSON (`source-invalid-json`);
- wrong schema / missing version / no articles (`source-invalid`);
- bundle build/validation failures (`bundle-invalid`), including `secret-pattern` and `unsafe-private-path`; validation findings expose only code/pattern/path — **the matched value is never echoed**;
- static render/validation failure or digest mismatch (`static-render-failed`, `static-validation-failed`).

Both `assembleApp` (macOS) and `stageWindowsPackage` (Windows) wrap this failure into the packaging error, so the package build stops before signing/sealing.

### 2.3 Verification inside both package pipelines

`verifyHelpPayloadDirectory(root)` (macOS) and `verifyHelpPayloadFiles(files, {prefix})` (Windows ZIP/staging) share one reader:

- every metadata file descriptor is relative/safe, exists, and matches byte count + SHA-256; unlisted extra files and missing files fail; exactly one source, bundle and static manifest with at least one static page are required;
- recompute `helpSourceHash(source)` and compare metadata `sourceHash`; parse bundle and rerun `validateHelpBundle(bundle, {source, expectedSourceHash, expectedExportDigest})`; compare metadata bundle schema/version/`exportDigest`/hash;
- recompute review/validation/counts/assets from the actual bundle + source and compare with metadata (so claiming `reviewed=true` or `pendingReview=0` without matching evidence fails);
- reconstruct the static export from the packaged HTML + manifest and rerun `verifyHelpStaticExport`; compare static metadata, pages, manifest hash and bundle digest; page file descriptors must match actual bytes;
- when a package manifest `help` block is supplied (`expected`), its canonical form must equal the packaged `help-package.json`.

**macOS:** `assembleApp` calls `buildHelpPayloadInto(runtimeRoot, {repoRoot: REPO_ROOT})` after `copyRuntimePayload`; `verifyAppStructure` requires the help/source/static manifest files; `finalizePackage` runs `verifyHelpPayloadDirectory`, fails on problems, marks `verification.helpBundle = true`, records `manifest.help` and `inputs.helpBuilderSha256`, and adds help review/limits notes. `verify --manifest` runs `verifyHelpPayloadDirectory(runtimeRoot, {expected: manifest.help})` and reports `help` in its JSON. The bash summary prints `Help bundle: v… from help source … · export digest …` and `Help review: reviewed=… pendingReview=… static pages=…`.

**Windows:** `stageWindowsPackage` calls `buildHelpPayloadInto(runtimeRoot, {repoRoot})` (runtime root = `app/`); `writePackageManifest` verifies the payload before writing `manifest.help` (+ `sources.helpBuilderSha256`) and adds help limits; `verifyPackageContents` calls `verifyHelpPayloadFiles(files, {prefix:'app/', expected: manifest.help})` so both `verifyWindowsStagingDirectory` and `verifyWindowsZip` exercise it; required layout includes the help/source/static manifest entries. The ZIP/staging results include a concise `help` summary.

### 2.4 Runtime finds the bundled path (no runtime code change)

w324's `DEFAULT_HELP_SOURCE_PATH` is `path.resolve(MODULE_DIR, '../../../docs/help/shall-help.v1.json')`; from `Contents/Resources/runtime/apps/local-runtime/src` (macOS) or `app/apps/local-runtime/src` (Windows) that resolves to the packaged `docs/help/shall-help.v1.json` copied by this slice. The default Development packaging test starts the bundled runtime from the temp app and asserts `GET /api/v1/help/status` returns **200** with:

- `ok: true`, `available: true`, `reviewed: false`, `pendingReview: 18`, `pendingReviewArticles: 23`, `releaseReady: false`, `coverageOk: false`;
- `generatedBundleHash` = `manifest.help.bundle.exportDigest`, `sourceHash`/`sourceVersion` = `manifest.help.source.sourceHash`/`version`, `validation.ok: true`, `validation.warnings: 20`.

**Limitation (honest):** w324's runtime `meta` still hard-codes `offlinePackaged: false` / `packaged: false`; runtime code was not changed in this packaging-only scope. The packaging manifest records the packaged help payload and its hashes, and the API now loads the bundled source successfully, but the runtime's two packaged booleans remain false until a separate runtime slice updates them (or wires direct bundle loading). No runtime API semantics were changed.

---

## 3. Baseline payload from the merged source (2026-12-23)

| Fact | Value |
|---|---|
| Help source | `shall.help.source.v1` **v1.2.0**, `sourceHash` `1ad1c73c25cf625ae7d6f6f861017cbd89c447e03077d97caa3df1c118ed75d6` |
| Source file | 404,507 bytes, sha256 `9445b0b4f1947d8321d7e1945afa9c69970f8fcb840393a6e45cdac613b0a27a` |
| Bundle | `shall.help.bundle.v1` v1.0.0, `exportDigest` `4264c14c4acd8edb72af01bc7a179b884a644dbb5b407144d17c610d5dc608c0`, 1,451,849 bytes, sha256 `ab6071455aff2d25150316518bf82386bf8d2ba44bd8b6b7a543f3b78c153bd1` |
| Static manifest | 2,942 bytes, sha256 `c7d66e6f14b96ce439e322edb8593ba4260aa10658f5f15689656907c46fff03` |
| Static pages | `en/index.html` 310,883 bytes sha256 `70ece868a69c1cf0a38d37cdbe432b3e687b7c073201a16aec3520d7d203404a` (LTR); `ar/index.html` 382,909 bytes sha256 `892801308d82068fb47674943f6379be51157558894552d3727354f8eb4100e4` (RTL) |
| `help-package.json` | 5,386 bytes, sha256 `699c1d8cd9b47f495662c93ff90aa51dfa6f4718617002054cdf923f91d93951` |
| Counts | locales 2; 23 articles per locale (46 localized); 109 sections per locale; 60 error codes; 20 flags; 46 search documents; 27 screens / 80 actions; 2 static pages / 3 static files (incl. manifest); **assets 0** |
| Honesty | `reviewed=false`, `pendingReview=18`, `pendingReviewArticles=23`, critical total 18 / verified 0 / unreviewed 18, benchmark reviewed false, `selfCertified=false`, `qualifies=false`, status `unreviewed`, `coverageOk=false`/`red`, `releaseReady=false` |
| Validation | structural `ok=true`, 0 failures, **20 warnings** (`source-unreviewed:1`, `critical-unreviewed:18`, `benchmark-unreviewed:1`), `criticalUnreviewed=18`, `coverageOk=false`, `reviewReady=false`, `releaseReady=false` |

`validateHelpBundle.ok` is structural integrity only; the baseline is **not** release-ready and has no independent content review. Warnings are recorded in `help-package.json` / `manifest.help`, not hidden.

---

## 4. Verification run (final code tree, 2026-12-23)

| Check | Command | Result |
|---|---|---|
| Default packaging suite | `node --test apps/local-runtime/test/v10-help-package.test.js apps/local-runtime/test/v64-package.test.js apps/local-runtime/test/v64-windows-package.test.js apps/local-runtime/test/v64-stable-package-cold.test.js apps/local-runtime/test/v64-channel-isolation.test.js apps/local-runtime/test/v64-win-icon.test.js` | **32 tests: 29 pass, 0 fail, 3 skipped** (skips are the existing opt-in `SHALL_V64_CHANNEL_ISOLATION`, `SHALL_V64_COLD_GUI`, `SHALL_WINDOWS_PACKAGE_E2E` gates) |
| New package-help tests | `node --test apps/local-runtime/test/v10-help-package.test.js` | **5/5 pass** |
| Pure help regressions | `node --test packages/shall-product/test/helpBundle.test.js packages/shall-product/test/helpStaticRenderer.test.js apps/local-runtime/test/v10-h01-help-runtime.test.js` | **46/46 pass** |
| Secret scan | `node scripts/secret-scan.mjs` | **passed (see evidence JSON for count)** |

The default macOS packaging tests really built in temp: Development `.app` **+ UDZO DMG** (run with `--node`, started via bundled Node on a free port, then stopped) and Stable staging `.app` (`--no-dmg`). Both asserted `manifest.help`, on-disk help files and `verifyHelpPayloadDirectory` with expected metadata; the Development app served `/api/v1/help/status` with the matching digest/honesty values above; `--verify package-manifest.json` passed; existing DMG mount / relocation / codesign checks remained green.

**Full Windows ZIP builds (temp, outside the default opt-in test):**

| Channel | ZIP | Bytes | Entries / manifest files | ZIP sha256 | `--verify` |
|---|---|---|---|---|---|
| stable | `Shall-Control-Center-0.1.0-windows-x64-portable.zip` | 49,011,935 | 1,893 / 1,891 | `8fb2c60ea4739e8b46258dd83fcdfa4ef69a877d6edb6c8099fcc74628348d78` | **ok, 0 problems**; help digest `4264…608c0`, reviewed false, pendingReview 18, 2 static pages |
| development | `Shall-Control-Center-Dev-0.1.0-windows-x64-portable.zip` | 49,027,158 | 1,893 | `ac3582c73fbf9e3c50f1a5433e9df0a05fb2040057cbcdaaaa10bf1ef26f15cc` | **ok, 0 problems**; same help digest/review values |

Both ZIPs were built with the real builder (`node scripts/build-windows-portable.mjs --channel …`, real Node win-x64 cache/checksum, `npm ci --omit=dev --ignore-scripts` for stable; development reused the produced production `node_modules` via `--modules-from`), then `--verify <zip>` passed. Temp artifacts were removed after evidence capture. **Windows runtime execution was not performed** (unchanged platform limit).

---

## 5. Limits / not claimed

- **Not merged**; the Lead is the only integrator. No push/rebase.
- **H01 / H07 / H08 not complete:** no Help Center UI/menu/palette/shortcut, no packaged UI link/instruction validation against workflows, no independent review or reviewed benchmark, no clean-install/upgrade qualification, no R01–R08 claims. This slice adds offline package content and hash/manifest validation only.
- **Runtime metadata:** w324 `offlinePackaged`/`packaged` stay false (hard-coded); the existing API was proven to load the bundled source by `/api/v1/help/status` 200 in the temp Development app. Direct bundle loading or flipping those flags needs a separate runtime slice.
- **Integrity not authenticity:** bundle/file SHA-256 values are build-written integrity checks, not a signature or release certification; ad-hoc macOS signing and unsigned Windows ZIP are unchanged.
- **No GUI/native/Windows runtime claim:** default tests do not launch the macOS GUI or Windows executables; opt-in GUI/channel-isolation and Windows E2E tests remain opt-in.
- **Assets:** merged source has none; `assets.count=0` / `manifest=[]` is recorded and verified honestly. No synthetic/real asset definitions were added.
- **No private data:** no real owner data, Kiorly access, private paths or secrets. Generated bundle/static payload contains only the versioned help source and engine metadata; validation scans it for secret/private-path patterns. Tests use the repository source plus temporary synthetic tampering/stub fixtures only.

---

## 6. Next

- Lead review + integration of this branch (packaging scripts/tests/docs only).
- Separate runtime slice: expose packaged state truthfully / optionally load `help/help-bundle.json` directly; Help Center UI wiring and packaged UI link validation (H01/H04/H05).
- Independent critical-article review and benchmark review (H07/H08); then rerun packaged offline search/latency qualification and R01–R08 on the integrated candidate.
