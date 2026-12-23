# V10 R01 / P0-10 — independent packaged release-provenance adapter validation (SW-415)

> **Status:** **BUILT · TEMP_PACKAGE_VERIFIED · ADAPTER_READ_ONLY — not merged.** A disposable real macOS Development `--no-dmg` package (clean source, `0.1.0`) ran through the **packaged** `releaseProvenanceAdapter.js`: `runtimeKind: packaged`, help `packaged: true`, all present version facts `0.1.0`, **zero contradictions**, overall status **Unknown** (never Verified), signing check **Limited / signing_ad_hoc**. Tampered help metadata becomes `unverified-package` / Mismatched; a version mismatch becomes `version_disagreement` / Mismatched. Repo checkout observer is `source-checkout` / Unknown. This is validation of a read-only adapter, not a release qualification.
>
> **Branch:** `swarm/v10-r01-packaged-release-adapter-validation` · **Worktree:** `.worktrees/worker-415-release-adapter-validation`
> **Base:** `d064e956cfc678736efa69cd7dfbd54c528d9721` · **Task:** `SW-415 / P0-10 / R01` · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 (macOS 27.0.0) · **Worker:** `w415-release-adapter-validation`

**Input read:** `apps/local-runtime/src/releaseProvenanceAdapter.js` (w386), `apps/local-runtime/src/helpPackagedProvenance.js` (w380), `packages/shall-product/src/releaseProvenance.js`, `apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js`, `docs/implementation/workstreams/v7-p010-release-provenance-adapter.md`, `docs/implementation/workstreams/v10-r01-package-version-alignment.md` + its test (w389), `docs/implementation/workstreams/v10-h07-packaged-help-search.md` + its test (w403), `apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js`, `scripts/package-macos-dmg.sh` and `scripts/v64-package-helpers.mjs`.

---

## 1. Scope files (new only; all inside this worktree)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js` | **NEW** — opt-in (`SHALL_V10_PACKAGED_RELEASE_ADAPTER=1`, default skipped) real temp Development package build, packaged bundled-Node driver using the packaged adapter module, clean-package + tamper + repo-checkout + read-only/network/cleanup gates, evidence written before assertions. |
| `docs/implementation/workstreams/v10-r01-packaged-release-adapter-validation.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r01-packaged-release-adapter-validation-2026-12-23.json` | **NEW** — generated evidence (`ok: true`, 48/48 evaluation gates, 5 driver scenario results). |

**Not edited:** no source, runtime, adapter, evaluator, help source, packaging script, existing test, migration, route, UI, dependency, lockfile or config. No merge, rebase, push or edit outside the worktree. Temp package/app/home was removed after the run.

---

## 2. What the test does

1. Asserts the worktree is this branch (base `d064e956` is an ancestor) with no tracked modifications at test start (`HEAD bf2979bf`), then builds a disposable real macOS **Development** app into `mkdtemp`:

   ```bash
   bash scripts/package-macos-dmg.sh --channel development \
     --output <temp>/out --port <free loopback port> --no-dmg \
     --node <build-time node>
   ```

2. Verifies manifest / `package-info.json` / bundled `package.json` / `Info.plist` / `scripts/shall.mjs` `VERSION` / live health all report `0.1.0`, and that the manifest's `source.trackedDirty` is `false` (source commit `bf2979bf...`, branch recorded).
3. Writes a launcher profile into a temp `HOME`, starts the packaged runtime with the app's **own bundled Node** (`Contents/Helpers/node`) on the reserved loopback port, and GETs `/api/v1/health` once (loopback only).
4. Runs a temporary driver with the app's **own bundled Node** that dynamically imports the **packaged** `Contents/Resources/runtime/apps/local-runtime/src/releaseProvenanceAdapter.js` (SHA-256 equals the repo source under validation) and calls:
   `collectReleaseProvenanceObservations` → `mapReleaseProvenanceInput` → `evaluateReleaseProvenanceFromObservations`
   against the real package files (`package-info.json`, `package-manifest.json`, `help/help-package.json`, `help/help-bundle.json`, `docs/help/shall-help.v1.json`, runtime `package.json` / `scripts/shall.mjs`) and the real health payload.
5. Runs three tamper scenarios on **copies** (never mutating the clean package): help metadata `bundle.exportDigest` → 64 zeros; runtime `package.json` version → `9.9.9`; `package-info.json` version → `9.9.9`.
6. Runs a missing-metadata control on the real packaged runtime + real help + real health with explicitly absent `packageInfoPath` / `packageManifestPath`: `runtimeKind` stays `packaged` (help verifies) but installed is absent and build/commit/channel/artifact/signing/test receipt stay missing.
7. Runs the repo-checkout observer (`runtimeRoot = repo root`) with the same real health payload, then checks the app tree snapshot before/after, repo git status, adapter source scan, guarded-fetch call count and cleanup.

The evaluation uses `policy.channelPlan.development.port = <temp port>` (only the port; bundleId/profileName defaults are unchanged) because the temp build uses a free loopback port instead of the default `3996`. Without that recorded override the evaluator would report a spurious `port_channel_mismatch` for a legitimate temp-port build. The override is stored in the evidence (`cleanPackage.mapped.input.policy.channelPlan.development.port`).

---

## 3. Results

### 3.1 Real clean Development package (built at `bf2979bf` with a clean tracked tree on base `d064e956`)

| Fact | Observed value |
|---|---|
| Package build | exit `0`, 39.4 s, `1566` files / `279,387,172` bytes, **no DMG** (`--no-dmg`; output dir has 0 `.dmg` files) |
| Version sources | manifest `0.1.0` · package-info `0.1.0` · runtime package.json `0.1.0` · Info.plist `CFBundleShortVersionString` `0.1.0` · CLI `VERSION` literal `0.1.0` · live `/api/v1/health` `0.1.0` |
| Identity | channel `development` · app `Shall Control Center Dev` · bundle `com.shall.controlcenter.dev` · profile `shall-control-center-dev` · build `301` · port `55398` (temp free loopback port) |
| Source | commit `bf2979bfbbc4555680f31e6598ecbe31dcb8f605` · branch `swarm/v10-r01-packaged-release-adapter-validation` · `trackedDirty: false` |
| Staging / signing | manifest `stagingOnly: true`, signing `{ mode: "ad-hoc", developerId: false, notarized: false }`; package-info `staging: true`, `signing: "ad-hoc"`, `developerId: false`, `notarized: false`; manifest `verification.codesignVerified: true`, `verification.helpBundle: true` |
| Help metadata | schema `shall.help.package.v1` · metadata version `1.0.0` · source `1.3.0` · bundle `1.0.0` · exportDigest `9132ea53cb2871ee48c82f5d9ebe759476437f7b83093eb6cadac1afe0a06aaa` |
| SHA-256 pins | `package-manifest.json` `03941eca70719474f6998d8ab098383a666a6547f2b13dfd1e1423f9e64d534f`; `package-info.json` `e898d71c…`; packaged adapter `b12deb93…` = repo adapter; packaged evaluator `4027e551…` = repo evaluator; help metadata `52a4f8c4…` |

### 3.2 Clean package: adapter observations → mapping → evaluation

| Check | Result |
|---|---|
| `runtimeKind` / help | `packaged`; `help.metadataPresent: true`, `help.packaged: true`, `help.reason: "verified"`, `help.problems: []` |
| Version facts | `packageJson 0.1.0` · `cli 0.1.0` · `health 0.1.0` · `packageInfo 0.1.0` · `packageManifest 0.1.0`; `diagnosticsRuntime: null`, `diagnosticsPackage: null` (no diagnostics payload captured) |
| Contradictions | `[]` — **no `version_disagreement`** |
| `mapped.missing.records` | `["available","tested","testReceipt"]` (installed and running observed) |
| `mapped.missing.fields.installed` / `.running` | `["artifactSha256","databaseMigrationVersion","effectiveFlags"]` both |
| `mapped.input.installed` | build `301`, commit = manifest source commit, channel `development`, signing `{ kind: "ad-hoc", developerId: false, notarized: false, verified: true }`, source `{ dirty: false }`; **no** `artifactSha256`, `databaseMigrationVersion`, `effectiveFlags` |
| `mapped.input` keys | `["now","installed","running"]` — no `available`, `tested`, `testReceipt`, `dockPin` |
| Overall status | **`Unknown`**, `verified: false`; `report.status: Unknown`, `report.verified: false` |
| Checks | `observations: Unknown` (2× `observation_missing`) · `identity: Unknown` (2× `candidate_incomplete`) · `testReceipt: Unknown` (`test_receipt_missing`) · `channelIsolation: Verified` · `database: Unknown` (2× `database_migration_missing`) · `source: Verified` (clean, no `source_dirty`) · `signing: Limited` (`signing_ad_hoc`) · `update: Unknown` (`available_missing`) |

**Honesty reading:** `build=301`, `commit`, `channel=development` and the ad-hoc signing claim are present **only because the real `package-info.json` / `package-manifest.json` bytes carry them**. The missing artifact (no DMG → `artifactSha256: null`, `manifestDmgSha256: null`), database migration, effective flags, available/tested records and test receipt are never inferred from health, update status, manifest or package metadata. That keeps overall status at **Unknown**, with signing only **Limited** (ad-hoc, not Developer ID, not notarized). `codesignVerified: true` is the existing manifest's ad-hoc verification result, not a release signature claim.

### 3.3 Tamper controls (copies of real files; clean package untouched)

| Tamper | Observed result |
|---|---|
| `help/help-package.json` `bundle.exportDigest` → 64 zeros (in a copied runtime subset; help source/bundle copied unchanged beside it) | `runtimeKind: "unverified-package"`, `help.packaged: false`, `help.problems` includes `bundle-digest-mismatch`, contradiction `{ code: "help_packaging_unverified", reason: "bundle-digest-mismatch" }`, status **Mismatched**, `verified: false` |
| Runtime `package.json` version → `9.9.9` | contradiction `version_disagreement` with `versions.packageJson: "9.9.9"` (others `0.1.0`), help still `packaged: true`, status **Mismatched**, `verified: false` |
| `package-info.json` version → `9.9.9` (passed via `packageInfoPath`, clean runtime root) | contradiction `version_disagreement` with `versions.packageInfo: "9.9.9"`, status **Mismatched**, `verified: false` |

### 3.3b Packaged runtime without package-info / package-manifest (missing facts control)

With explicit absent `packageInfoPath` / `packageManifestPath` on the real packaged runtime + real help + real health: `runtimeKind: "packaged"`, `help.packaged: true`, `packageInfo: null`, `packageManifest: null`, `packageManifestSha256: null`, version facts `packageJson/cli/health = 0.1.0` with `packageInfo/packageManifest = null`, contradictions `[]`. `mapped.input.installed` is absent; missing records `["installed","available","tested","testReceipt"]`; the running record is missing `build`, `commit`, `channel`, `artifactSha256`, `packageManifestSha256`, `databaseMigrationVersion`, `effectiveFlags`, `signing`. Evaluation status **Unknown**, `verified: false`. Missing facts stayed missing; none were guessed from health or the manifest.

### 3.4 Repo checkout observer

`collectReleaseProvenanceObservations({ now, runtimeRoot: <repo root>, health })` → `runtimeKind: "source-checkout"`, help `packaged: false` (no repo `help/help-package.json`), no package-info / package-manifest (`null`), present version facts `packageJson/cli/health = 0.1.0`, contradictions `[]`, `mapped.input.installed === undefined`. Missing records `["installed","available","tested","testReceipt"]`; the running record is missing `build`, `commit`, `channel`, `artifactSha256`, `packageManifestSha256`, `databaseMigrationVersion`, `effectiveFlags`, `signing`. Evaluation status **Unknown**, `verified: false`.

### 3.5 Read-only / zero-network / cleanup

| Gate | Observed |
|---|---|
| App tree unchanged | snapshot before = after: `2009` entries (`1566` files, `30` symlinks), digest `175410d53215271a6d5cf698ef1a4e5f7320679560d1b6607b21f22ef5bb00d7` |
| Repo unchanged during driver | git status SHA-256 before = after (`e3b0c442…`, empty status on the clean committed tree) |
| Adapter source scan | packaged + repo `releaseProvenanceAdapter.js` contain no write/network/child-process/SQLite/ambient-clock call (`writeFileSync|...|child_process|node:sqlite|node:http|node:net|Date.now|new Date()|Math.random|fetch(` all absent) |
| Network | driver overrides `globalThis.fetch` to throw; it was called **0 times**; the only network used by the test is one loopback `GET /api/v1/health` |
| Cleanup | runtime stopped (`ok: true`, `stopped: true`), PID not alive, temp base removed, app path and home gone, port bindable again |

---

## 4. Verification (commands and results)

Environment: Node v24.15.0, darwin arm64 (macOS 27.0.0), Apple M5 Pro, 18 logical CPUs. No workspace `npm ci` was needed for this validation; the packaging script performed its own lockfile-pinned `npm ci` inside the temp runtime.

| Check | Command | Result |
|---|---|---|
| New test, default | `node --test --test-reporter=spec apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js` | **1 skipped / 0 fail** (opt-in gate default skip) |
| New test, opt-in | `SHALL_V10_PACKAGED_RELEASE_ADAPTER=1 node --test --test-reporter=spec apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js` | **1 pass / 0 fail**, ~44.5 s; evidence `ok: true`, **48/48 evaluation gates pass**, 5 driver scenarios |
| Focused suites | `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js apps/local-runtime/test/v10-r01-package-version-alignment.test.js apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js apps/local-runtime/test/v10-h07-packaged-help-search.test.js apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js` | **32 tests · 30 pass · 0 fail · 2 skipped** (the two opt-in packaged tests), 23.1 s |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1761 tracked text files, 0 findings** (current tree only) |

---

## 5. Limits / remaining work

- **Not merged, not pushed, not independently reviewed.** Integrator must merge `swarm/v10-r01-packaged-release-adapter-validation` and re-run the focused suites.
- **Disposable temp Development build only.** Not a DMG, not installed, not a clean-install/upgrade target, no Windows claim. The package source commit is `bf2979bf` (clean tracked tree; `d064e956` is its base ancestor). The final commit only adds this doc/evidence refresh after that build.
- **Adapter not wired.** This slice validates the read-only adapter only; `app.js` still does not import it and there is no route/UI. G1/G2/G3 and release qualification remain open elsewhere.
- **Unknown is the honest result.** Missing artifact (no DMG), database migration, effective flags, available/tested records and test receipt keep overall status at Unknown; signing is Limited for ad-hoc only. No Developer ID, notarization, Gatekeeper, team identity, code-signature or notarization check was run beyond the manifest's existing ad-hoc verification flag.
- **Only health payload captured.** Diagnostics / readiness / owner-auth routes and the native WKWebView / launcher GUI were not exercised. The runtime was started briefly only to get a real `/api/v1/health` response; the test stops it and confirms the port is free.
- **Temp-port policy override.** Evaluation passes `policy.channelPlan.development.port = <temp port>`. With the default `3996` plan the otherwise-correct temp package would report `port_channel_mismatch`; the override is recorded, not hidden.
- **Host-load dependent timing.** The build/test durations are a single recorded run and vary with load.
- **Not a release approval.** No file in this slice certifies help content review, signing, notarization, install, upgrade or production readiness.
