# V7.1 P0-10 / R01 — package metadata version alignment (SW-389)

> **Status:** **BUILT · FIXTURE_TESTED · TEMP_PACKAGE_VERIFIED — not merged.** Package metadata now derives its version from the runtime source (currently **0.1.0**) instead of the stale staging default **3.1.0**; an explicit `--version` that disagrees with the runtime fails clearly before any artifact is written.
>
> **Branch:** `swarm/v10-r01-package-version-alignment` · **Worktree:** `.worktrees/worker-389-package-version`
> **Base:** `3f8665bff4e13925f3508bb6cd037574b127a5c4` · **Task:** `SW-389/R01/P0-10` · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 (macOS 27.0.1) · **Worker:** `w389-package-version`

**Input read:** the w386 adapter finding in `docs/implementation/workstreams/v7-p010-release-provenance-adapter.md` §4 — `scripts/v64-package-helpers.mjs` wrote `package-info.json` / `package-manifest.json` version = packaging `plan.version` (default `3.1.0`), while the copied `package.json`, `scripts/shall.mjs` `VERSION` and `runtimeHealthIdentity` health all report `0.1.0`; a real package therefore produced `version_disagreement` + `installed_running_mismatch` in the read-only release-provenance adapter. Also read `v10-h01-help-package.md`, `v10-h01-packaged-help-provenance.md`, the four package tests, `releaseProvenanceAdapter.js`, `build-help-bundle.mjs`, `package-macos-dmg.sh` and `build-windows-portable.mjs`.

---

## 1. Scope files (all changes in this worktree only)

| File | Change |
|---|---|
| `scripts/v64-package-helpers.mjs` | **MODIFIED** — new exported `runtimeSourceVersion()` + `assertRuntimeVersionMatches()`; `channelPlan()` defaults to the runtime source version and rejects any explicit mismatching version; `plan` / `prepare-host` / `assemble-app` / `finalize` resolve the same default; staged-runtime / package-info / plist / manifest cross-checks; verify-mode internal version checks. |
| `scripts/package-macos-dmg.sh` | **MODIFIED** — removed the hardcoded `VERSION="3.1.0"`; the default is omitted so the helper derives it; an explicit `--version` is forwarded to `plan` / `assemble-app` / `finalize` where the helper validates it. Updated usage text. |
| `scripts/build-windows-portable.mjs` | **MODIFIED** — `repoVersion()` now calls the shared `runtimeSourceVersion()` (no silent `0.1.0` fallback in a catch); staging / manifest writing / package verification reject a manifest version that differs from the runtime source or `app/package.json`. |
| `apps/local-runtime/test/v64-package.test.js` | **MODIFIED** — default version expectations now use `runtimeSourceVersion()`; the explicit-version plan case uses the runtime version and adds a mismatch rejection; real macOS temp package e2e asserts manifest/plist/package-info/runtime package.json/live health all agree and runs the w386 release adapter on the produced package (no `version_disagreement`). |
| `apps/local-runtime/test/v10-help-package.test.js` | **MODIFIED** — Windows temp staging fixture now uses the derived default instead of `3.1.0`, and asserts `manifest.version` == `windows-channel.json` == `app/package.json`, and `manifest.help` deep-equals the on-disk `help/help-package.json`. |
| `apps/local-runtime/test/v10-r01-package-version-alignment.test.js` | **NEW** — 7 tests: runtime source agreement; plan defaults/mismatch failures; helper CLI; macOS script static contract; temp source fixture disagreement/missing/invalid; Windows plan + CLI; Windows verify catches `app/package.json` version drift. |
| `docs/implementation/workstreams/v10-r01-package-version-alignment.md` | **NEW** — this handoff. |

**Not edited:** `app.js`, `scripts/build-help-bundle.mjs`, `scripts/build-macos-native-host.sh`, `package.json`, `package-lock.json`, migrations, routes, UI, any dependency, or any other workstream file. No merge, rebase, push or edit outside the worktree.

---

## 2. Versions: before → after

| Fact | Before | After (default build) |
|---|---|---|
| `package.json` version (copied runtime payload) | `0.1.0` | `0.1.0` |
| `scripts/shall.mjs` `export const VERSION` | `0.1.0` | `0.1.0` |
| `runtimeHealthIdentity().version` (`/api/v1/health`) | `0.1.0` | `0.1.0` |
| macOS `channelPlan()` default / `CFBundleShortVersionString` / `package-info.json` / `package-manifest.json` | `3.1.0` (mismatch) | **`0.1.0`** |
| Windows `windowsChannelPlan()` default / `windows-channel.json` / `package-manifest.json` | `0.1.0` (already from `repoVersion()`, but explicit `--version` was unchecked) | **`0.1.0`**, explicit mismatches rejected |
| DMG / portable ZIP base name | `Shall-Control-Center-3.1.0.dmg` | `Shall-Control-Center-0.1.0.dmg` |
| Help metadata `help-package.json` (schema `1.0.0`, help source `1.3.0`, bundle `1.0.0`) | no app version | **unchanged — contains no app version and no `3.1.0`** |

`0.1.0` is the single source of truth. The packaging helper reads it from **three** runtime source places and fails closed unless all three agree:

1. `package.json` `version` (also the version the runtime diagnostics package fact reads);
2. `scripts/shall.mjs` `export const VERSION` (diagnostics runtime fact);
3. `apps/local-runtime/src/app.js` `runtimeHealthIdentity` `version` literal (the `/api/v1/health` answer; the adapter's `running.version`).

> **Note:** if any of the three is missing, unparsable or different, `runtimeSourceVersion()` throws before packaging; the message names every offending value. This prevents the previous failure mode from returning through a partial version bump.

---

## 3. What changed

### 3.1 `scripts/v64-package-helpers.mjs`

- `export function runtimeSourceVersion(repoRoot = REPO_ROOT)` — resolves the runtime source version from `package.json`, `scripts/shall.mjs` and `apps/local-runtime/src/app.js`; throws `HelperError` on missing/unparsable/disagreeing values or a non-semver result.
- `export function assertRuntimeVersionMatches(version, { repoRoot = REPO_ROOT } = {})` — validates a dotted version and fails with:
  `--version 3.1.0 does not match the runtime source version 0.1.0 (package.json, scripts/shall.mjs VERSION and runtime health); refusing to write mismatched package metadata`.
- `channelPlan(channel, { version, build, port })` — no `'3.1.0'` default. Omitted `version` → `runtimeSourceVersion()`; explicit `version` → `assertRuntimeVersionMatches()`. `dmgFileName` uses the resolved value.
- New internal `channelPlanFromOptions(options)` used by `prepare-host`, `assemble-app`, `finalize` and the `plan` CLI so no call site can reintroduce a hardcoded default.
- `assemble-app` checks the copied staged runtime `package.json` version against the plan before writing `package-info.json`.
- `finalize` checks `package-info.json` version, bundled runtime `package.json` version and `Info.plist CFBundleShortVersionString` against the plan; records `verification.plistShortVersion` in the manifest.
- `verify` (`verifyManifest`) is stricter for *any* existing package: `package-info.json` version, bundled runtime `package.json` version and plist short version must equal `manifest.version` (it does **not** compare against the current repo version, so self-consistent older packages still verify).

### 3.2 `scripts/package-macos-dmg.sh`

- `VERSION=""` + `VERSION_SET=0`; `--version` / `--version=` set `VERSION_SET=1` (empty value dies clearly).
- `PLAN_ARGS`, `ASSEMBLE_ARGS`, `FINAL_ARGS` append `--version "$VERSION"` only when explicitly set; otherwise the helper derives the runtime version for each phase.
- Usage says the override must match the runtime source version and the default is derived from `package.json`, `scripts/shall.mjs VERSION` and the runtime health version.

### 3.3 `scripts/build-windows-portable.mjs`

- Imports `runtimeSourceVersion` from the shared helper; `repoVersion()` no longer has a silent `'0.1.0'` catch fallback.
- `stageWindowsPackage` and `writePackageManifest` reject a `plan.version` that differs from the runtime source (and the staged `app/package.json` version).
- `verifyPackageContents` now reports `app/package.json version X does not match manifest version Y`.
- `windowsChannelPlan(channel, { version, port })` still defaults to `repoVersion()` and now also rejects an explicit mismatching `--version` through `channelPlan()`.

### 3.4 Help metadata

`help/help-package.json` is content-addressed help metadata, not app metadata: its `version`/`schema` (`1.0.0`, `shall.help.package.v1`), `source.version` (`1.3.0`) and `bundle.version` (`1.0.0`) are help-content versions. It contains **no app version** and no `3.1.0`; the app version is written only into package-info / manifest / plist / Windows channel metadata. Packaging still verifies the help payload (`verifyHelpPayloadDirectory`), the manifest `help` block is the exact on-disk metadata (new deep-equal assertion), and the macOS/Windows verification paths still compare `manifest.help` with `help-package.json`. No help source, bundle, static page, hash, review flag or schema changed.

---

## 4. Verification (commands and results)

Environment: Node v24.15.0, darwin arm64; temp outputs only. `npm ci --ignore-scripts --no-audit --no-fund` was run first for the workspace.

| Check | Command | Result |
|---|---|---|
| New version-alignment tests | `node --test apps/local-runtime/test/v10-r01-package-version-alignment.test.js` | **7 pass / 0 fail** |
| Packaging + help + provenance + adapter suites | `node --test apps/local-runtime/test/v64-package.test.js apps/local-runtime/test/v64-windows-package.test.js apps/local-runtime/test/v10-help-package.test.js apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js apps/local-runtime/test/v10-r01-package-version-alignment.test.js apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js` | **51 pass / 0 fail / 1 skipped** (opt-in Windows ZIP E2E skipped), 52 tests, ~86.7 s |
| Full workspace suite | `npm test` | **26 workspace summaries, 3886 tests, 3825 pass, 0 fail, 61 skipped, 0 cancelled, exit 0** |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1694 tracked text files, 0 findings (current tree only)** |

The `v64-package.test.js` macOS e2e builds a real Development app + DMG in a temp dir (with `npm ci` in the staged runtime), starts the packaged runtime with the bundled Node on a dynamic loopback port, and asserts:

- `package-manifest.json` version = `package-info.json` version = bundled `Contents/Resources/runtime/package.json` version = `CFBundleShortVersionString` = **`0.1.0`** (and equals `runtimeSourceVersion()`);
- live `/api/v1/health` `version` = manifest version = `0.1.0`;
- the w386 `collectReleaseProvenanceObservations` + `mapReleaseProvenanceInput` run against the produced package reports `runtimeKind: 'packaged'`, `help.packaged: true`, the five version facts `[packageJson, cli, health, packageInfo, packageManifest]` all equal `0.1.0`, and **no `version_disagreement` contradiction**;
- manifest `help` verifies against the packaged help payload; a second Stable `--no-dmg` temp build passes the same version checks.

### 4.1 Real temp package evidence (manual, default `--version`)

Built with the actual script and no version override:

```
bash scripts/package-macos-dmg.sh --channel development --output <tmp>/out --no-dmg --node "$(command -v node)"
```

| Field | Value |
|---|---|
| `package-manifest.json` `version` / `verification.plistShortVersion` | `0.1.0` / `0.1.0` |
| `package-info.json` `version` | `0.1.0` |
| packaged runtime `package.json` `version` | `0.1.0` (repo `package.json` also `0.1.0`) |
| live `/api/v1/health` `version` | `0.1.0` |
| files / total bytes | 1559 / 279070162 |
| help metadata schema/version/source/bundle | `shall.help.package.v1` / `1.0.0` / `1.3.0` / `1.0.0` |
| `manifest.help` deep-equals on-disk `help/help-package.json` | `true` |
| `3.1.0` present in help metadata | `false` |
| W386 adapter observations on this package | `runtimeKind: "packaged"`, `help.packaged: true`, facts `{packageJson:0.1.0, cli:0.1.0, health:0.1.0, packageInfo:0.1.0, packageManifest:0.1.0}`, `contradictions: []` |

The manual adapter report's overall status was `Mismatched` only because the worktree had uncommitted changes (`sourceTrackedDirty: true` → `source_dirty`); the version facts and version contradictions are clean. The other unverified checks are the expected missing attestations/effective flags/database facts. This is not a release qualification.

**Post-commit clean-source rebuild (`e3e85d2`):** the same real temp `--channel development --no-dmg` build + bundled-runtime start gave `sourceTrackedDirty: false`, all metadata/plist/health versions `0.1.0`, `manifest.help` deep-equal to on-disk help metadata, `runtimeKind: "packaged"`, `help.packaged: true`, `contradictions: []`; adapter status **Unknown** (expected `observation_missing` / `candidate_incomplete` / `test_receipt_missing` / `database_migration_missing` / `available_missing`; signing check `Limited` / `signing_ad_hoc`). No version contradiction; not a Verified/release claim.

### 4.2 Explicit mismatch is rejected before output

| Entry point | Command (illustrative) | Result |
|---|---|---|
| helper CLI | `node scripts/v64-package-helpers.mjs plan --channel stable --version 3.1.0` | exit 1; stderr names `3.1.0` vs runtime `0.1.0` and "refusing to write mismatched package metadata"; no stdout |
| Windows CLI | `node scripts/build-windows-portable.mjs --print-plan --version 3.1.0` | exit 1; same clear mismatch message; no plan emitted |
| macOS script | `bash scripts/package-macos-dmg.sh --channel development --version 3.1.0 --output <new-temp-dir> --no-dmg` | exit 1 before the output directory is created; helper message above; no build started |
| matching explicit version | `... --version 0.1.0` (helper / scripts) | accepted; same output as default |

---

## 5. Limits / remaining work

- **Not merged, not pushed, not independently reviewed.** Integrator must merge `swarm/v10-r01-package-version-alignment` and re-run the suite.
- **Windows runtime execution remains UNVERIFIED.** `SHALL_WINDOWS_PACKAGE_E2E=1` was not run (needs network/npm/node zip); Windows changes are covered by unit/staging/manifest-verification tests only. The Windows builder still cannot certify a real Windows host.
- **Staging / ad-hoc only.** No Developer ID, notarization, Gatekeeper, DMG install or release-safety claim. Temp artifacts were not committed.
- **Source dirtiness:** the suite and manual temp package were produced before commit, so `manifest.source.trackedDirty` is `true` and the adapter honestly reports `source_dirty`; the version facts are nevertheless all `0.1.0`. A clean-source rebuild after commit would remove that finding (still ad-hoc/Limited).
- `scripts/build-macos-native-host.sh` still contains its own template `CFBundleShortVersionString` `3.1.0` (out of this slice's edit list). `assemble-app` overwrites it from the plan via `channelInfoPlist`; the e2e proves the sealed plist is `0.1.0`. A future cleanup can remove that template literal.
- Historical workstream docs, reports and evidence for earlier 3.1.0 builds are untouched (they are build records, not current defaults).
- The pre-existing SW-380 follow-up wording about the old w324 help runtime's `offlinePackaged=false/packaged=false` still lives in `scripts/build-help-bundle.mjs` (`HELP_PACKAGE_LIMITS`) and in the macOS manifest `limits[]`; it is unrelated to the app version and `build-help-bundle.mjs` is outside this slice's allowed scope. The runtime help provenance itself was verified `packaged: true`.
- `channelPlan()` no longer permits packaging an arbitrary version that differs from the runtime source. That is intentional per this task; callers that need a future version must bump the three runtime sources together.
- The v7.1 release-provenance adapter remains read-only and **not wired** into app/UI routes (previous w386 status); this slice only removes the packaged-version contradiction it reports.
- No migration, database, owner state, installed app, port 3995/3996 listener, secret, network service, or GUI was touched. Runtime starts used isolated temp HOME/state and dynamic ports; all were stopped.
