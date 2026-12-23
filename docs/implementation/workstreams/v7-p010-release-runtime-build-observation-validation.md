# V7.1 P0-10 / W378-G4 phase 2 — independent validation of the server-owned runtime build observation slice (SW-554)

> **Status:** **INDEPENDENT_VALIDATION — PASS WITH FINDINGS (fixture/static + real createApp owner route)** · **Task:** `SW-554/P0-10/W378-G4-phase2/R05` · **Branch:** `swarm/v7-p010-release-runtime-build-observation-validation` · **Base:** `359bf11aa9ff73852d0df38f04ac012dd91520d3` · **Fix under test:** `122640b9b4b03fb8accebf953cf06aed9fbf1ad4` (w549, merged `eaea455372fb968841f2cb67a18a3686c924c72b`) · **Pre-fix parent:** `ac8a380facc6abb35d3107c5b8014e73d0c4c331` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Worktree:** `.worktrees/worker-554-build-observation-audit` · **Worker:** `w554-build-observation-audit` · **Timeline tree:** `tree-5b69afa374319480` (plan owner `session-a7d34f07-38e5-4c38-acc8-cba035174500`)
> **Verdict:** the server-owned build observation contract is independently verified by **14/14 new tests**. The fixed file under the runtime root and the trusted `createApp({ runtimeBuildInfo })` option are the only sources; the whitelist/channel validation is fail-closed; unknown/path/secret/signing keys are dropped; `observedBuild` is sanitized or `null`; a source checkout stays `Unknown`/never `Verified`, including with build info; the real createApp owner route fills running build/commit/channel/artifact/manifest from the trusted option while signing/testReceipt stay `Unknown`; query/header/cookie/body tamper is ignored; conflicts become contradictions and `Mismatched`; no write/network/child-process exists and no producer/real artifact/signing claim was added. **Two non-blocking findings** (W554-F1 latent manifest-claims false contradiction; W554-F2 stale core limitation/ledger wording) plus one Info observation (W554-O1). **W378-G4 stays PARTIAL/OPEN**; no release GO.

> **SW-601/R05 provenance refresh at base 3aa3f402 (2026-12-23).** The SW-554
> validation above is the base-time record. Later legitimate merges changed
> `app.js` (16276 lines, 999901→**1001927** bytes, SHA-256
> `b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185`) and
> `releaseProvenanceAdapter.js`, `packages/shall-product/src/releaseProvenance.js`
> and the referenced w549/this-validation tests after the original pins. The
> static-scope test now pins the current app.js bytes; the evidence JSON's
> `underTest` hashes and its `provenanceRefreshW601` block record the current
> bytes. **14/14 validation tests** are unchanged in count and logic; the
> findings (W554-F1 Low, W554-F2 Low, W554-O1 Info), the 64 evaluations and
> every verdict are unchanged. See
> `docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md`.

## 1. Files — NEW only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p010-release-runtime-build-observation-validation.test.js` | **NEW** — 14 independent tests (pure whitelist, fixed file reader, option authority, source checkout, real `createApp` route + tamper, packaged fixture, conflicts, 503 root refusal, W554-F1 probe, static scope, pre-fix sensitivity). |
| `docs/implementation/workstreams/v7-p010-release-runtime-build-observation-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p010-release-runtime-build-observation-validation-2026-12-23.json` | **NEW** — structured evidence (digests, checks, findings, runs). |

No edit to `runtimeBuildInfo.js`, `releaseProvenanceAdapter.js`, `releaseRoute.js`, `app.js`, the pure evaluator, packaging helpers, the w549 test/doc, any other test, ledger, checkpoint or dated evidence file. These three files are the whole commit. Any tracked file rewritten by the full test run is restored (`git checkout --`) and not committed.

## 2. Method — independent fixtures and real modules

- Independent fixture values (not the w549 fixture): version `7.4.2`, build `742`, commit `0123456789abcdef0123456789abcdef01234567`, SHA-256 values derived from `w554-…` labels, build time `2026-12-22T21:15:30.000+04:00` → `2026-12-22T17:15:30.000Z`, sentinel `W554_SENTINEL_BUILD_OBSERVATION_MUST_NOT_BE_ECHOED`.
- Pure behavior via the real exports `normaliseRuntimeBuildInfo` / `readRuntimeBuildInfoFile` / `observeRuntimeBuildInfo`; adapter via real `collectReleaseProvenanceObservations` / `mapReleaseProvenanceInput` / `evaluateReleaseProvenanceFromObservations`; route via the real `buildReleaseProvenanceResponse` / `registerReleaseProvenanceRoute` and a real `createApp({ runtimeBuildInfo })` with `:memory:` DB and a temp dataDir (scheduler never started; stopped + DB closed in cleanup).
- Temp layouts: a source-shaped root (`package.json` + `scripts/shall.mjs`), and a synthetic packaged layout `<App>.app/Contents/Resources/runtime` + `package-info.json` + `package-manifest.json` whose help bytes come from the real `buildHelpPayloadInto`. The manifest is realistic (contains `signing` and `source`, as the macOS packager emits).
- Trusted option asserted authoritative: valid option overrides a valid file; every invalid supplied option (wrong schema, `{}`, `[]`, `false`, `0`, string, placement-only) yields `null` without falling back; `undefined`/`null` (createApp's default) means "not supplied" and reads the file.
- Pre-fix sensitivity extracts the unfixed `releaseProvenanceAdapter.js` / `releaseRoute.js` (+ untouched dependency files) from `ac8a380f` into an `os.tmpdir()` tree via `git show`, imports the old route and calls it with the same deps that the fixed route observes. No source file is modified and no unfixed service is run.
- No live packaged app, codesign/notarytool/Gatekeeper, network, database, git subprocess (except the pre-fix `git show` read in the test), or owner data is used.

## 3. Verified results

### 3.1 Whitelist / channel validation (pure)

- `RUNTIME_BUILD_INFO_CHANNELS` is exactly `['stable','beta','development']`; `RUNTIME_BUILD_INFO_SOURCES` is exactly `['createApp-option','runtime-root-file']`; schema `shall.runtimeBuildInfo.v1`, file name `runtime-build-info.json`.
- For all three channels: version, build, commit, channel, artifactSha256, packageManifestSha256, buildTime, port, sourceTrackedDirty are retained; result is frozen; the key set is exactly the 12 whitelisted fields.
- `channel` is trimmed/lower-cased; `commit` is 40-hex lower-cased; hashes are 64-hex lower-cased; an integer build becomes a string; zone-qualified build time is normalised to UTC; `builtAt` and `source.trackedDirty` aliases work; nested `packageManifest.sha256` fills `packageManifestSha256` and only the plain claim keys are kept.
- 17 invalid-value cases drop only the invalid field (channel `nightly`/empty; short/non-hex commit; 63/65-hex hashes; zone-less/time words for buildTime; fractional/boolean build; port 0/65536/`99999`; 129-char appName; 65-char version; numeric bundleId; array profileName).
- Non-record, wrong/missing schema, and identity-less placement-only records return `null` (never a default).

### 3.2 Unknown keys / paths / secrets / signing claims are dropped

- A record carrying a sentinel in `executablePath`, `path`, `token`, `secret`, `signing`, `developerId`, `notarized`, `verified`, `codesignVerified`, `verification`, `files`, and in nested `packageManifest` (`signing`, `source`, `files`, `path`, `executablePath`) produces output whose JSON contains **no sentinel** and no `/Users/` path.
- None of `signing`/`developerId`/`notarized`/`verified`/`codesignVerified`/`executablePath`/`path`/`token`/`secret`/`files` survives at top level or inside `packageManifest`; the nested claim key set is exactly `build, bundleId, channel, port, profileName, schema, version`.

### 3.3 Fixed file below runtimeRoot only; option authority; fail closed

- Only `<runtimeRoot>/runtime-build-info.json` is read: `build-info.json`, `runtime-build-info.json.bak`, `runtime-build-info.json/nested.json`, `sub/runtime-build-info.json` and a sibling runtimeRoot's file are all ignored. Absent, malformed JSON, unknown schema and a file path as runtimeRoot yield `null`; blank/non-string roots yield `null`.
- A valid option overrides a valid file (`source: createApp-option`, channel from the option). An invalid supplied option never falls back to the valid file. `undefined`/`null` read the file (`source: runtime-root-file`).

### 3.4 Source checkout stays Unknown, never Verified; `observedBuild` sanitized/null

- A source-shaped root with **no** build-info: `observedBuild: null`, `runtimeKind: source-checkout`, status `Unknown`, `verified: false`, running `build/commit/channel/artifactSha256/packageManifestSha256/signing` all missing.
- The same root with a valid `runtime-build-info.json`: `runtimeKind` stays `source-checkout`, status stays `Unknown`, `verified: false`; `observedBuild.observed: true`, `source: runtime-root-file`, channel `beta`, build/commit/artifactSha256/packageManifestSha256/buildTime are present; the five identity fields leave `missing.fields.running`; `signing` stays missing; `missing.records` includes `installed`, `tested`, `testReceipt`; `missing.fields.installed` is undefined; signing/testReceipt checks are `Unknown`.
- Response JSON contains no temp root, no `/Users/`, no tmpdir, no health dataDir sentinel; `observedBuild` has no `signing`/`executablePath`.

### 3.5 Real createApp owner route with trusted `runtimeBuildInfo`

- `createApp({ dbPath: ':memory:', dataDir: <tmp>, runtimeBuildInfo: <development build> })`: GET `/api/v1/v7/release/provenance` → 200, `runtimeKind: source-checkout`, status `Unknown`, `verified: false`, `contradictions: []`.
- `observedBuild` deep-equals the expected sanitized object: `observed:true`, `source:'createApp-option'`, version `0.1.0`, build `554`, commit `e…e`, channel `development`, artifactSha256, packageManifestSha256, buildTime (UTC), appName/bundleId/profileName/port of the development plan, `sourceTrackedDirty:false`, and the nested `packageManifest` claims only. No signing/developerId/notarized/verified/executablePath/path.
- running `missing.fields` no longer lists build/commit/channel/artifactSha256/packageManifestSha256; it still lists `signing` (and `effectiveFlags`); `missing.records` includes `installed`/`testReceipt`; identity, signing and testReceipt checks are `Unknown`; the report is never Verified.
- **Tamper ignored:** a query carrying `runtimeBuildInfo`, channel/build/commit/artifactSha256/packageManifestSha256/buildTime, runtimeRoot/packageManifestPath/path/secret, signing/verified/developerId/notarized, plus `x-runtime-build-info`/`x-build-info`/`x-shall-build-commit`/`x-channel`/authorization/cookie headers → status 200 with `observedBuild` deep-equal to baseline and identical `missing`/status; no sentinel/temp path/home path in the text.
- POST/PUT/PATCH/DELETE → 405 with no `report` and no sentinel; HEAD → 200 with an empty body.
- An HTTP handler with a valid `runtimeBuildInfo` option but an empty/unobservable runtime root still answers a content-free **503** `release_provenance_route/unavailable` (no root path, no `observedBuild`, no `report`) — build info cannot rescue an unobservable root.

### 3.6 Packaged fixture: file observation fills installed + running, verdict stays Unknown

- `runtimeKind: packaged`, status `Unknown`, `verified:false`, `contradictions: []`.
- `observedBuild` deep-equals the expected object with `source: runtime-root-file`, build `742`, commit, channel `beta`, artifactSha256, packageManifestSha256 equal to the actual manifest-file bytes hash, buildTime UTC, beta placement, `sourceTrackedDirty:false`.
- installed **and** running `missing.fields` exclude build/commit/channel/artifactSha256/packageManifestSha256 and include `signing`; signing and testReceipt checks are `Unknown`; response JSON has no temp path/`/Users/`/tmpdir/health dataDir sentinel, no raw `runtimeBuildInfo`, no `executablePath`.

### 3.7 All three channels accepted from the server option

- For stable, beta and development on a source-shaped root: `observedBuild.channel` equals the channel, status `Unknown`, `verified:false`; `channelIsolation` has no `channel_unsupported` and no placement mismatch (only `placement_incomplete`); the five identity fields leave `missing.fields.running` while `signing` stays missing.

### 3.8 Conflicts become contradictions → Mismatched, never Verified

- Route-level (packaged fixture, trusted option override): `build_disagreement` (999), `commit_disagreement` (other commit), `version_disagreement` (7.4.3), `source_state_conflict` (dirty true) → status `Mismatched`, `verified:false`.
- Channel mismatch: build-info channel/placement `stable` vs beta package-info → `channel_disagreement` + three `placement_disagreement` entries (`bundleId`, `profileName`, `port`); the observation is reported as read (`observedBuild.channel: 'stable'`) but the verdict is `Mismatched`; `verified:false`.
- A single wrong `port` → exactly one `placement_disagreement` with `field:'port'`, observed 3999 vs runtimeBuildInfo 4000; status `Mismatched`.
- Invalid build info (`schema: wrong`) → `observedBuild: null`, status `Unknown`, no contradiction invented.
- Adapter-level with an explicit manifest file: `artifact_hash_disagreement`, `package_manifest_hash_disagreement` and `package_manifest_disagreement` (claims with build `999`) → status `Mismatched`, `verified:false`; the clean realistic manifest + clean build info has zero contradictions.

### 3.9 No write/network/child-process, no producer, no signing claim

- `runtimeBuildInfo.js` imports only `node:fs` and `node:path`; after stripping comments its code contains `readFileSync` and none of `writeFileSync|appendFileSync|mkdirSync|renameSync|unlinkSync|rmSync|openSync|createWriteStream|child_process|execFile|execSync|spawn(|node:sqlite|node:http|node:https|node:net|fetch(|codesign|notarytool|Gatekeeper|git `; no `process`/`request`/`query`/`header`/`c.req`.
- `releaseRoute.js` has exactly one import, names no channel (no `beta`), contains `runtimeBuildInfo`/`observedBuild`; the adapter imports `runtimeBuildInfo.js`, hard-codes no channel plan, no `3999`; the adapter limitation text says `stable|beta|development`, `server-owned runtime build info`, `never verifies the artifact bytes, signing or install` and `W378-G4 remains open`.
- `app.js` is exactly **16276 lines / 999901 bytes**, has **one** `registerReleaseRoute(app…)` and exactly **two** `runtimeBuildInfo` occurrences (createApp option default `runtimeBuildInfo = null` + pass-through in the route deps).
- No producer: `scripts/v64-package-helpers.mjs`, `scripts/package-macos-dmg.sh`, `scripts/build-windows-portable.mjs`, `scripts/shall.mjs` never mention `runtime-build-info`/`runtimeBuildInfo`; the repo checkout has no `runtime-build-info.json`. Packaging helpers still expose only `development`/`stable` (`CHANNELS` keys) and `channelPlan('beta', …)` throws `unknown channel "beta"`.

### 3.10 Pre-fix sensitivity (`ac8a380f`)

- At `ac8a380f`: `apps/local-runtime/src/runtimeBuildInfo.js` does not exist; old `releaseProvenanceAdapter.js`/`releaseRoute.js`/`app.js` contain no `runtimeBuildInfo`/`observedBuild`.
- Loading the old adapter/route into a temp tree and calling the old route with the same deps (source-shaped root + build-info file + trusted option): the old collector ignores the option/file (no `runtimeBuildInfo` key), the old response has no `observedBuild`, status `Unknown`, `verified:false`, and running `build/commit/channel/artifactSha256/packageManifestSha256` **remain missing**.
- The fixed collector/route observes the same input: `runtimeBuildInfo.channel: beta`, `observedBuild.source: createApp-option`, the five fields leave `missing.fields.running`, status stays `Unknown`/`verified:false`.

### 3.11 W554-F1 probe (current behavior recorded as a finding)

- Build-info `packageManifest` claims exactly equal to a minimal manifest's plain claims are accepted (no `package_manifest_disagreement`).
- The same manifest with either a `source` object or a `signing` object (both present in the real macOS package manifest) still yields `package_manifest_disagreement` even though the manifest hash matches and every documented claim field equals the build-info claim. See §4.

## 4. Findings — non-blocking, not fixed here

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W554-F1** | Low (latent functional) | **OPEN** | **Build-info `packageManifest` claims are compared against a differently-shaped manifest claim projection → false `package_manifest_disagreement`.** In `apps/local-runtime/src/releaseProvenanceAdapter.js` (`mapReleaseProvenanceInput`, around lines 1194–1199) `claims = normaliseManifestClaims(manifest)` includes a `signing` object and a `source` object when the manifest carries them, while `buildInfoClaims = normaliseManifestClaims(buildInfo.packageManifest)` can never include them — `runtimeBuildInfo.js`'s `normaliseManifestClaims` whitelist intentionally keeps only `schema, version, build, channel, bundleId, profileName, port` and strips signing/source. `sameJson(claims, buildInfoClaims)` is therefore false for any build-info that echoes manifest claims against a realistic manifest. **Repro (W554-F1 probe test):** temp source root + manifest `{plain claims}` → no `package_manifest_disagreement`; manifest `{plain claims, source:{commit,branch,trackedDirty}}` → `package_manifest_disagreement`; same with `signing:{mode:'ad-hoc',developerId:false,notarized:false}`; in both variants `packageManifestSha256` equals the actual manifest-file SHA-256. `evaluateReleaseProvenanceFromObservations` caps status to `Mismatched`/`verified:false`. **Reach:** `collectReleaseProvenanceObservations({ packageManifestPath })` (adapter API; tests/possible future wiring). The current route does **not** pass `packageManifestPath` (`buildReleaseProvenanceResponseInternal` only passes now/runtimeRoot/runtimeBuildInfo/health/diagnostics/readiness), so the real route is not affected today — hence latent/Low. **Suggested fix:** compare only overlapping claim fields (or project both through the same claim function) and add a realistic-manifest + matching-claims test. Not fixed here (no source edits allowed). |
| **W554-F2** | Low (docs/limitation) | **OPEN_DOC** | **The pure evaluator's limitation text (and the ledger/checkpoint) still say no runtime route observes build info.** `packages/shall-product/src/releaseProvenance.js:115` still asserts “no runtime route observes its own build, commit, channel or artifact hash. Every channel/placement value remains a caller attestation (W378-G4 open)”, which is no longer true for the adapter/route path (server-owned build info now observes build/commit/channel/artifact/manifest/buildTime). Two beta tests still pin that sentence: `apps/local-runtime/test/v7-p010-release-provenance-beta-channel.test.js:342` and `apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js:782` — they will need a matching wording refresh when the sentence is updated. `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` (snapshot `56d2a476`) and `docs/implementation/CURRENT_CHECKPOINT.md` still list W378-G4 with “runtime build/commit/channel/artifact observation still absent / beta caller-attested”. w549's own §7 already flagged the core limitation sentence as follow-up. Not fixed here (no source/doc edits outside these three new files). |
| **W554-O1** | Info (observation) | **OPEN_OBSERVATION** | **A conflicting nested `packageManifest.sha256` is silently ignored when the top-level `packageManifestSha256` exists.** `runtimeBuildInfo.js` computes `normaliseSha256(raw.packageManifestSha256 ?? manifestRaw?.sha256)`: if a record supplies both values and they differ, the top-level value wins and the nested sha is dropped without a contradiction. Conflicting nested claims (channel/version/build/placement) are still validated by the pure evaluator, so this is only the sha alias. Non-blocking; note for a future producer/validator hardening. Recorded by an assertion in the pure whitelist test. |

> No functional defect was found in the route-reachable behavior of the w549 slice. W554-F1 is a latent adapter-level inconsistency; W554-F2 and W554-O1 are non-blocking documentation/observation items. None is fixed here (validation only).

## 5. Tests and evidence

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-runtime-build-observation-validation.test.js` | **14 tests · 14 pass · 0 fail · 0 skipped · 0 cancelled**, exit 0 |
| Focused batch: `packages/shall-product/test/releaseProvenance.test.js` + all `apps/local-runtime/test/v7-p010-release-*.test.js` + `v7-p012-update-signing-*.test.js` + `v10-p010-release-*.test.js` (21 files) | **219 tests · 216 pass · 0 fail · 3 skipped**, exit 0 |
| `npm test` (full workspace, 26 package test runs) | **4900 tests · 4821 pass · 2 fail · 0 cancelled · 77 skipped**, exit 1. Both failures are the known worktree-environment facts also recorded by w539/w544: `v10-r01-real-source-manifest.test.js:467` requires branch `main` (actual `swarm/v7-p010-release-runtime-build-observation-validation`), and `v7-p003-egress-consume-once-validation.test.js:965` (W518 pre-fix sensitivity) requires the main checkout's `node_modules` for its temp child. No release-provenance/build-observation/update-signing test failed; focused batch is green. |
| `npm run secret-scan` | passed — **2084 tracked text files, 0 findings** (current tree only; run after the three new files existed, before commit), exit 0 |
| `node --check` on the new test | clean |
| `git diff --check` | clean |

## 6. Limits (recorded honestly)

1. **W378-G4 stays PARTIAL/OPEN.** This validation proves only the fixture/static behavior of the server-owned observation plumbing. There is still **no producer** (no packaging helper emits `runtime-build-info.json`), no beta artifact/packaging (`channelPlan('beta')` throws; `CHANNELS` = stable/development), no real installed beta build, and no signing/notarization. `signing`/`testReceipt` remain `Unknown`; the route never reaches `Verified` from build-info.
2. **Build-info validity is not authenticity.** The file/option is server-owned but unsigned, at the same trust level as `package.json`/`package-info.json`; an attacker who can rewrite runtime files can rewrite it. It is an observation claim, not a signature or install proof.
3. **No live packaged app/codesign/network/owner data** was used. The packaged fixture is synthetic with real help payload bytes; the real createApp route is exercised on the source checkout (`:memory:` DB, temp dataDir); no Chromium UI was exercised.
4. **Pre-fix sensitivity is source-level** (`git show ac8a380f` into a temp tree); git is required and present. No unfixed service was run.
5. **Findings only, not fixed.** W554-F1 is latent (adapter-level; the route does not pass `packageManifestPath`); W554-F2 is stale documentation; W554-O1 is Info. No source edits are allowed in this task.
6. **Full-suite red is environmental.** `npm test` exit 1 with 2 failures: branch=`main` guard in `v10-r01-real-source-manifest.test.js` and main-repo `node_modules` for the unrelated W518 egress pre-fix temp child. All provenance/build-observation/update-signing tests pass (focused batch 219 tests, 216 pass, 3 opt-in skipped, 0 fail). The full run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (known updater-test side effect); it was restored with `git checkout --` and is not committed.

## 7. Commit

Only the three NEW files above on `swarm/v7-p010-release-runtime-build-observation-validation`, based on `359bf11a…` (head at start of task; w549 `122640b9` and its merge `eaea4553` are ancestors). The commit SHA and final counts are reported to the Lead; the evidence JSON records the under-test/input SHA-256 digests and results. No merge/rebase/push.
