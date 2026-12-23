# V7.1 P0-10 / W378-G4 phase 2 — release build observation lows (W554-F1 + W554-F2) (SW-556)

> **Status:** **FIXTURE_TESTED — fix commit; scoped tests PASS; not an independent re-audit, not a release GO** · **Task:** `SW-556/P0-10/W378-G4-phase2/W554-F1-F2` · **Branch:** `swarm/v7-p010-release-build-observation-lows` · **Base:** `bc2f96b3c6e2369853abebcd3baa7797ee930f60` · **Worktree:** `.worktrees/worker-556-build-lows` · **Worker:** `w556-build-lows` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Verdict:** **W554-F1 fixed** at the adapter level (build-info `packageManifest` claims now compare only overlapping whitelisted claim fields) and **W554-F2 fixed** in the core `RELEASE_PROVENANCE_LIMITS` sentence; the pinned w554/beta assertions were updated and 6 new tests pass. **W378-G4 remains PARTIAL/OPEN** — the runtime-build-info observation is unsigned, there is no producer, no real beta artifact/build and no signing/install/artifact verification; no release GO.

## 1. Scope and files

| File | Change |
|---|---|
| `apps/local-runtime/src/releaseProvenanceAdapter.js` | **W554-F1** — new `BUILD_INFO_MANIFEST_CLAIM_FIELDS` whitelist + `manifestClaimsConflict()` helper; `mapReleaseProvenanceInput` uses it instead of whole-object `sameJson` equality of the two claim projections. |
| `packages/shall-product/src/releaseProvenance.js` | **W554-F2** — the single stale `RELEASE_PROVENANCE_LIMITS` entry is refreshed (array length stays 8). |
| `apps/local-runtime/test/v7-p010-release-build-observation-lows.test.js` | **NEW** — 6 tests: matching realistic manifest (with source/signing) accepted, build-info file observation accepted, all 7 conflicting whitelisted claims still `package_manifest_disagreement`/`Mismatched`, partial-overlap semantics, non-whitelisted build-info keys ignored, refreshed limitation text. |
| `apps/local-runtime/test/v7-p010-release-runtime-build-observation-validation.test.js` | Minimal update: the w554-F1 probe now asserts the fixed behavior plus a conflicting-claim control; the W554-F2 stale-limitation assertion now asserts the refreshed wording. |
| `apps/local-runtime/test/v7-p010-release-provenance-beta-channel.test.js` | Minimal update: the pinned limitation assertion (and its test title) now asserts the refreshed wording. |
| `apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js` | Minimal update: the pinned limitation assertion (and its comments/test title) now asserts the refreshed wording. |
| `docs/implementation/workstreams/v7-p010-release-build-observation-lows.md` | **NEW** — this record. |

No edit to `app.js`, `v3client`, help, route, packaging, ledger, checkpoint, dated evidence JSON or any other file. These seven paths are the whole commit. Any tracked file rewritten by a test run (the known updater evidence side effect) was restored with `git checkout --` and is not committed.

## 2. Fixes

### 2.1 W554-F1 — compare only overlapping whitelisted build-info manifest claims

**Before:** `mapReleaseProvenanceInput` compared `normaliseManifestClaims(manifest)` with `normaliseManifestClaims(buildInfo.packageManifest)` using `sameJson` (whole-object JSON equality). The adapter's manifest projection includes `signing` (kind/developerId/notarized/teamIdentifier/signerId) and `source` (commit/trackedDirty) when the realistic manifest carries them. The build-info whitelist (`runtimeBuildInfo.js`) only ever keeps `schema, version, build, channel, bundleId, profileName, port`. So a build-info that echoed the manifest claims still produced `package_manifest_disagreement` even when every shared claim and the manifest SHA-256 matched (latent adapter-level false contradiction; the route does not pass `packageManifestPath`).

**After:** `manifestClaimsConflict(manifestClaims, buildInfoClaims)` compares field-by-field only the 7 whitelisted fields BOTH projections declare (`Object.hasOwn` on both). A field absent from either projection is not a conflict; `signing`/`source` are never part of the build-info comparison. Any overlapping field whose value differs still records `package_manifest_disagreement`, and the adapter/evaluator verdict caps at `Mismatched` / `verified: false`. The manifest's own `signing`/`source` claims are still carried in the mapped `seed.packageManifest` for the pure evaluator's manifest checks (unchanged; asserted by the new test).

### 2.2 W554-F2 — refresh the core limitation sentence

Only the last `RELEASE_PROVENANCE_LIMITS` entry changed (the array still has 8 entries). It now states that:

- the beta placement remains a declared channel model only and the V6.4 packaging helpers do not yet build a beta artifact;
- **no producer emits a runtime-build-info record**;
- a **server-owned runtime-build-info observation** (trusted `createApp` option or the fixed file below the runtime root) can supply the running build/commit/channel/artifact/manifest/build-time;
- but it is an **unsigned declaration only** — not produced by the packaging pipeline and it **verifies no real artifact bytes, build output, signing or install**;
- every channel/placement value it does not observe remains a caller attestation; **W378-G4 open; partial**.

The adapter's `RELEASE_PROVENANCE_ADAPTER_LIMITATIONS` text (already accurate after w549) was not changed.

## 3. Tests and verification

All commands were run from the worktree root on Node v24.15.0, darwin/arm64. Only scoped release-provenance/adapter test files were run; no Keychain/SecureStore/credential test was invoked deliberately.

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-build-observation-lows.test.js` | **6 tests · 6 pass · 0 fail · 0 skipped**, exit 0 |
| Modified test files: `v7-p010-release-runtime-build-observation-validation.test.js` + `v7-p010-release-provenance-beta-channel.test.js` + `v7-p010-release-provenance-beta-channel-validation.test.js` | **37 tests · 37 pass · 0 fail · 0 skipped**, exit 0 |
| Focused provenance batch: `packages/shall-product/test/releaseProvenance.test.js` + all `apps/local-runtime/test/v7-p010-release*.test.js` + `v7-p012-update-signing*.test.js` + `v10-p010-release*.test.js` (22 files) | **225 tests · 222 pass · 0 fail · 3 skipped**, exit 0 |
| Related provenance/help/ledger batch: `v10-h08-help-ui-inventory*.test.js`, `v10-help-hooks-remaining.test.js`, `v10-help-new-ui-*.test.js`, `v10-high-findings-ledger*.test.js`, `v10-r01-packaged-release-adapter-validation.test.js`, `v10-ui-low-cleanup-validation.test.js`, `v64-package.test.js` (10 files) | **61 tests · 57 pass · 0 fail · 4 skipped**, exit 0 |
| `npm test --workspace packages/shall-product` | **1464 tests · 1464 pass · 0 fail · 0 skipped**, exit 0 |
| `npm run secret-scan` | passed — **2089 tracked text files, 0 findings** (current tree only; run after the new files existed, before commit) |
| `node --check` on changed/new JS | clean |
| `git diff --check` | clean |

### Full-suite run — intentionally skipped/stopped (Keychain safety)

The unfiltered `npm test --workspace apps/local-runtime` run was **stopped** after the Lead reported that it invoked keychain test files and triggered a real macOS Keychain password prompt for a dev credentials item. No further full-suite or keychain-related tests were run. The aborted run produced no usable test summary and is **not** cited as evidence. The known updater-test side effect (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`) was restored with `git checkout --`. The full workspace `npm test` was not run. Only the scoped release-provenance/adapter tests above are evidence.

## 4. Limits (recorded honestly)

1. **W378-G4 stays PARTIAL/OPEN.** This is a lows fix, not new observation capability: there is still **no producer** (no packaging helper emits `runtime-build-info.json`), no beta artifact/packaging, no real installed beta build, and no signing/notarization. `signing`/`testReceipt` remain `Unknown`; the evaluator never reaches `Verified` from build-info. The build-info is an unsigned declaration at the same trust level as other runtime files, not an authenticity proof.
2. **W554-F1 fix is adapter-level latent.** The real route does not pass `packageManifestPath`, so route behavior is unchanged. The fix removes the false contradiction for explicit-manifest adapter/test callers and future wiring.
3. **Overlap semantics.** Only overlapping whitelisted claim fields are compared, matching the pure evaluator's optional-claim treatment. A partial build-info claim echo whose declared fields match is not a conflict; a conflicting overlapping field still is. Top-level build/commit/version/channel/placement/artifact/manifest-hash contradiction checks are unchanged.
4. **Scope excluded documentation snapshots.** `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`, `docs/implementation/CURRENT_CHECKPOINT.md`, the historical w554 validation record and dated evidence JSON still describe the pre-fix state; they were not edited (out of this task's scope) and are a follow-up for the Lead.
5. **No independent post-fix re-audit.** These are the fix's own tests; no independent validation or live packaged app/codesign/notarytool/Gatekeeper/UI run was performed.
6. **No full suite.** The full workspace/package-runtime suite was intentionally skipped to avoid real Keychain access after the prompt above; green scoped coverage is not a full-suite result.
7. **No evidence JSON.** This doc is the record; no dated reports/evidence JSON was added (out of scope).
