# V7.1 P0-10 / R01 — release-provenance independent runtime validation

**Status:** Independent **FIXTURE_TESTED** validation complete — **11/11 new tests pass**, 0 fail, 0 skipped; related update/channel/provenance suites 124 pass / 2 skipped (both opt-in live E2E); full workspace suite **3761 tests, 3702 pass, 0 fail, 59 skipped** across 26 workspace runs; secret scan **1653 files, 0 findings**. **No source or product file was edited.**
**Verdict: PARTIAL — the content-update route refusals pass and the runtime is honest about the facts it has, but release provenance is NOT wired to any runtime route and the updater has no signature/provenance gate (W378-G1 … W378-G5).**
**Task:** `SW-378/P0-10/R01` · **Branch:** `swarm/v7-p010-release-provenance-validation` · **Base:** `b4810f83ca3b9592e82ff4715a53a5615c0dad27` (`b4810f8`)
**Worktree:** `.worktrees/worker-378-release-validation` · **Timeline:** `tree-5b69afa374319480` (no per-leaf timeline id supplied; only the task id above)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

**Governing text / code read:** `docs/implementation/workstreams/v71-p010-release-provenance.md`,
`docs/implementation/workstreams/v10-r01-source-build-manifest.md`, `docs/implementation/workstreams/v64-updates.md`,
`docs/implementation/workstreams/v64-updates-apply-e2e.md`, `docs/implementation/workstreams/v64-update-center-ui.md`,
`docs/implementation/workstreams/v64-channel-isolation.md`, the existing releaseProvenance / sourceToBuildManifest /
update-center / update-engine / channel tests, `apps/local-runtime/src/app.js` (update routes + auth gate),
`apps/local-runtime/src/updateCenter.js`, `scripts/shall-updates.mjs`, `packages/shall-product/src/releaseProvenance.js`
and `packages/shall-product/src/sourceToBuildManifest.js`.

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED · **PARTIAL**, with open gaps. The real local-runtime app, real owner
> `/api/v1/updates/*` handlers, a real temp SQLite file through all 67 migrations, a real temp dataDir and a gated
> loopback IdP (owner + signed-in non-owner) were exercised. Update roots/candidates are synthetic temp fixtures;
> no real network, real signing/notarization, installed app, owner profile or secret was touched. No real release GO.

## 1. Scope (exactly three NEW files)

| File | Content |
|---|---|
| `apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js` | **NEW** — 11 independent black-box runtime tests (all pass) |
| `docs/implementation/workstreams/v7-p010-release-provenance-runtime.md` | **NEW** — this handoff |
| `reports/evidence/v7-p010-release-provenance-runtime-2026-12-23.json` | **NEW** — machine-readable criteria, findings, fact sources, commands |

No source, package, migration, UI, lockfile, existing test, shared evidence or app file was modified. The full suite's
existing timestamp side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with
`git checkout --`; the committed diff is exactly the three new files. No merge, rebase, push or edit outside the
worktree. Probes/logs lived in `/tmp` and were deleted; no server, port, DB, temp directory or background job remains.

## 2. Harness (owner + non-owner, temp everything)

Every runtime test calls `createApp` against a **fresh temp runtime** in a temp directory:

- temp SQLite **FILE** through **all 67 migrations** (`schema_migrations.c = 67` asserted), temp `dataDir`, `autoStartScheduler: false`, `v7HostResourceFacts: () => ({})`;
- the **gated loopback test IdP** (`startLoopbackTestIdentityProvider`, random loopback port; no external network) with a verified owner (`linkIdentity` + `signIn`) and, for C12, a second verified signed-in **non-owner** created through the real account/org/workspace tables and linked identity;
- the **real owner update routes**: `GET /api/v1/updates/status`, `POST /api/v1/updates/{check,preview,apply,rollback,channel}`, plus real `GET /api/v1/health`, `/api/v1/runtime/diagnostics`, `/api/v1/v7/readiness`, `/api/v1/auth/status`;
- temp managed update roots created with the real `initializeInstall`, temp candidate source dirs under `SHALL_UPDATE_SOURCE_DIR` containing only synthetic `manifest.json` + `.js` content. `SHALL_UPDATE_ROOT` / `SHALL_UPDATE_SOURCE_DIR` and all other `SHALL_*` env values are set per scenario and restored;
- every real `fetch` call during update routes is trapped (throws) and counted: **0 calls** across check/preview/apply/rollback. `scripts/shall-updates.mjs` is also asserted to import no `node:http|https|net|dgram|child_process` and never call `fetch(`;
- all synthetic bytes are content only (`.js`); no real package, browser, `.app`, codesign, notarytool, Gatekeeper, installed app or owner data is used. The two pre-existing opt-in live E2E tests remain skipped (they are not part of this validation).

The pure evaluator is exercised with **only route-observable facts** in C01/C02; its remaining scenarios use the
documented synthetic candidate fixture (developer-id, notarized, complete identity) to isolate one refusal at a time.

## 3. Criterion → test → result

| # | Criterion (lead assignment) | Test in the new file | Result |
|---|---|---|---|
| C01 | temp runtime / temp SQLite through 67 migrations / temp dataDir / loopback IdP owner + non-owner | harness + `C01/C02 …`, `C12 …` | **PASS** |
| C02 | current runtime facts honest: version from health = root package = CLI; diagnostics runtime_version pass, migrations 67, bundle `untested` for source; readiness effective flags all false; **no signature/notarization/Developer ID claim for dev** | `C01/C02 …` | **PASS** |
| C03 | releaseProvenance fed only route-observable facts (version, flags, migrations) is **Unknown**, leaves build/commit/channel/artifact/manifest/signing unknown, never Verified; no runtime wiring present | `C01/C02 …` | **PASS** (honest; G1) |
| C04 | update check is local synthetic manifest + artifact only; no fetch during check/preview/apply/rollback; engine has no network/child-process import or `fetch(` | `C03/C04 …`, static assertion in `C05 …` | **PASS** |
| C05 | up-to-date check is a no-op: `no_change`/`same`, nothing staged, install/app unchanged, no consent/backup, revision 0 | `C03/C04 …` | **PASS** |
| C06 | check → preview → explicit consent apply → confirm rollback works on a synthetic content root; backup id, revision, `dataPreserved`, owner data untouched; tokenless apply refused; rollback confirmation required; second rollback `no_backup` | `C05 …` | **PASS** |
| C07 | rollback refuses without `confirm`, across a data-schema change (`incompatible_downgrade`), and on a tampered backup (`backup_corrupt`); version/data stay intact | `C05b …` | **PASS** |
| C08 | macOS app-bundle refusal: `status.appBundleSafety`, preview `unsupported_app_bundle` before consent, apply re-check after valid consent → `unsupported_app_bundle` with `signed_app_bundle_updater` required; tree/install/data unchanged | `C06 …` | **PASS** |
| C09 | tampered synthetic artifact refused at check (same-size sha mismatch), preview (no consent) and apply (`candidate_integrity_failed` / cause `artifact_sha256_mismatch`); no version/revision/backup/app change | `C07 …` | **PASS** |
| C10 | wrong-channel candidate refused; staging is per channel; channel switch invalidates old consent; stable candidate stays in stable bucket, development only in development bucket | `C08 …` | **PASS** |
| C11 | evaluator: baseline Verified; unsigned Blocked; ad-hoc Limited; cross-signed installed/running + receipt candidate Mismatched on `signing`; stale observation/receipt Unknown; receipt predating build Mismatched; manifest `signing` field rejected | `C09/C10/C11 …` | **PASS** (G2/G3) |
| C12 | evaluator channel plan: wrong bundle/profile/port and an available other-channel change are Mismatched; **beta is `channel_unsupported`** though the update engine accepts it | `C08b …` | **PASS** (G4) |
| C13 | all six update routes are owner-only: signed-out 401, real signed-in non-owner 403 `authz/route-not-wired`, owner reaches handler (503 with no root, 200 with temp root); non-owner cannot read, stage, switch channel or roll back; state unchanged | `C12 …` | **PASS** |
| C14 | real checkout facts into `assembleSourceToBuildManifest`: no artifact/no freeze/no build → gate `blocked` (artifact_missing, signing_state_unknown), validation not release-ready, unknown signing stays null; ad-hoc overclaim is blocked (`signing_overclaim`) | `C13 …` | **PASS** |
| C15 | focused + related + full suite + secret scan | §6 | **PASS** |

**Counts:** new file **11/11 pass**, 0 fail, 0 skipped. Related provenance / manifest / update-center / update-engine /
channel / app-bundle suites: **126 tests, 124 pass, 0 fail, 2 skipped** — the two skips are the documented opt-in
live E2E tests (`SHALL_V64_UPDATES_E2E`, `SHALL_V64_CHANNEL_ISOLATION`). Full workspace `npm test`: **3761 tests,
3702 pass, 0 fail, 0 cancelled, 59 skipped**, exit 0, 26 workspace summaries. `npm run secret-scan`: **1653 files,
0 findings**.

## 4. Findings — gaps recorded, none converted into a false pass

| Id | Severity | Status | Finding | Evidence |
|---|---|---|---|---|
| **W378-G1** | **High** | **OPEN GAP** | **Release provenance is not wired to the runtime.** `app.js` contains no `releaseProvenance` / `evaluateReleaseProvenance` / `sourceToBuildManifest` reference and exposes no owner release-provenance route. `/api/v1/health` only has app/version/dataProfile/time; `/api/v1/runtime/diagnostics` has no signing/notarized/Developer ID fields and reports `bundle: untested` for a source checkout; `/api/v1/v7/readiness` only carries effective flags + sources. No installed/running/available/tested record, test receipt or Dock pin is collected. | C01/C02 route-fed evaluator = Unknown; fields missing; app.js static check; diagnostics `bundle` untested |
| **W378-G2** | **High** | **OPEN GAP** | **Update routes implement no signature/notarization/provenance gate.** The update manifest schema rejects a `signing` field (`manifest_schema_invalid`), so a signing claim cannot even be expressed. Refusals for unsigned / cross-signing / stale provenance exist only in the pure releaseProvenance evaluator; the content updater accepts a plain synthetic candidate (no signature information) through check → preview → apply. The app-bundle guard is real and narrow: this updater cannot verify or re-sign an app bundle (`signed_app_bundle_updater` required). | C09/C10/C11 manifest validation + evaluator cases; C05 successful apply; C06 refusal text/status |
| **W378-G3** | Medium | **OPEN GAP** | **The signing model has no signer identity.** releaseProvenance normalises `signing` to `{kind, developerId:boolean, notarized:boolean, verified:boolean}` only; an extra `teamIdentifier` is ignored and two records with `TEAM-A` vs `TEAM-B` both evaluate to Verified. Cross-signing is detectable only when kind/booleans differ, not when two different Developer ID teams sign equivalent developer-id builds. Windows Authenticode is not modelled. | C09/C10/C11 teamA/teamB both Verified; roles.signing key assertion |
| **W378-G4** | Medium | **OPEN GAP** | **No runtime build/commit/channel/artifact observation; stale-build risk and a beta-channel mismatch.** Health/diagnostics report version `0.1.0` only (from package.json / CLI constant). No commit, build id, artifact sha256, manifest sha256, channel, builtAt or observedAt is exposed. A rebuilt binary with the same version is indistinguishable; `build`, `commit`, `channel`, `artifactSha256` and `packageManifest.sha256` stay unknown. The update engine and update center accept `stable|beta|development`, but releaseProvenance models only `stable|development` — a beta candidate is `channel_unsupported` (Mismatched). | C01/C02 missing fields; C08b beta assertion; update-center `UPDATE_CENTER_CHANNELS` |
| **W378-G5** | Low | **LIMIT** | **All validation is fixture-level.** The real health version is `0.1.0`, while the temp managed root is a synthetic `1.0.0`; no real installed app/candidate/artifact exists and no packaged UI smoke, real codesign/notarytool/Gatekeeper, real installer or migration was run. The update route validation proves the content-updater contract, not a release qualification or GO. | Harness; C05/C06 temp root; C13 sparse manifest blocked |
| **W378-G6** | Info | **FACT** | The dev source run is honest: diagnostics `bundle` is `untested` ("a source checkout cannot prove installed bundle resources"), the payload has no `notarized` / `developerId` claim, and the evaluator leaves signing Unknown rather than claiming ad-hoc/signed. This is correctly **not** a signature claim. | C01/C02; C13 signing_state_unknown |

**What is NOT a finding:** the refresh/check no-op, explicit consent/one-time token, per-channel staging, channel-switch
consent invalidation, tamper refusals, app-bundle refusal, rollback confirmation/data-schema/backup-integrity refusals
and owner-only 401/403 behavior all passed exactly as intended. No new pure-evaluator defect was found.

## 5. Exact source of facts and gaps (no invented identity)

| Fact | Observed value / outcome | Exact source | Status |
|---|---|---|---|
| App name / running version | `Shall Control Center` / `0.1.0` | `GET /api/v1/health` → `app`, `version`; equals root `package.json` version and `scripts/shall.mjs` `VERSION` | route fact |
| Runtime/package version check | pass, both `0.1.0` | `GET /api/v1/runtime/diagnostics` → checks `runtime_version.details.observedRuntime/observedPackage` | route fact |
| Temp SQLite migrations | 67 applied, database check pass, integrity ok | `db.prepare('SELECT COUNT(*) FROM schema_migrations')` + diagnostics `database.details.migrations = 67` | DB + route fact |
| Bundle / installed resources | `untested`: "a source checkout cannot prove installed bundle resources" | diagnostics checks `bundle` | route fact (honest gap) |
| Effective flags | 6 flags, all `false`, source `runtime` | `GET /api/v1/v7/readiness` → `statusByFlag` + `provenance[].effectiveValue/source/observedAt` | route fact |
| Signing / Developer ID / notarization | **not observed, not claimed**; evaluator leaves Unknown; diagnostics payload has no `notarized`/`developerId` | `GET /api/v1/runtime/diagnostics` (absence), evaluator `signing_state_unknown` | **gap (G1/G4)** |
| Build / commit / tree | **not exposed by any route**; `git rev-parse HEAD` = `b4810f83…`, tree/branch only read for C14's source-to-build manifest | checkout `git` (C14) — **not** a runtime-attested running build | **gap (G4)** |
| Channel | **not exposed by health/diagnostics**; release channel plan is stable `com.shall.controlcenter.personal` / `shall-control-center` / 3995 vs development `com.shall.controlcenter.dev` / `shall-control-center-dev` / 3996; source default from `resolveKeychainChannel` is the stable profile id | `RELEASE_CHANNEL_PLAN` + app `resolveKeychainChannel`; update root status reports only the temp install's own channel | **gap (G4)** for runtime channel |
| Artifact / package manifest hashes | **not available** for a source checkout; no packaged artifact/manifest/installed candidate exists | no routes; C13 manifest blocked `artifact_missing` | **gap (G1/G5)** |
| Current app update root | none by default (`503 update_root_not_configured`); with temp `SHALL_UPDATE_ROOT`: synthetic version `1.0.0`, channel `stable`, `autoInstall:false` — not the app's `0.1.0` | `GET /api/v1/updates/status` | temp fixture fact |
| Candidate / bytes / sha256 | synthetic `manifest.json` + `payload/feature.js` under temp `SHALL_UPDATE_SOURCE_DIR`; sha256 computed over the test bytes | C03/C05/C07 candidate fixture + response `candidateId`/`manifestDigest` | fixture fact |
| App-bundle safety | `status.appBundleSafety`: `unsupported_app_bundle`, scope `managed_app_tree`, reason `info_plist`, path `Contents/Info.plist`, requiredCapability `signed_app_bundle_updater`; preview/apply same code, consent null; message says cannot verify or re-sign | real update routes on temp bundle marker | route fact |
| Tamper / wrong channel / rollback refusals | `artifact_sha256_mismatch` (check/preview), `candidate_integrity_failed` cause `artifact_sha256_mismatch` (apply); `channel_mismatch`; `rollback_confirmation_required`, `incompatible_downgrade`, `backup_corrupt` | real update routes | route fact |
| Auth | signed-out 401; signed-in non-owner 403 `authz/route-not-wired` on all six routes; owner reaches handler | real loopback IdP sessions + real auth gate | route fact |
| Source-to-build release gate | sparse real checkout facts → `blocked`; blocks include `artifact_missing`, `signing_state_unknown`; validation `releaseReady:false`; ad-hoc overclaim blocked `signing_overclaim` | pure `assembleSourceToBuildManifest` + `validateSourceToBuildManifest` with git/package facts | pure fact (not release ready) |

**Wiring proof (G1):** the valid base `apps/local-runtime/src/app.js` text does not contain `releaseProvenance`,
`evaluateReleaseProvenance` or `sourceToBuildManifest`; no route path under `/api/v1` names provenance/release
(other than unrelated worktree/lease/budget release endpoints). The pure module docs themselves say "NOT WIRED".
So the absence of an owner `/api/v1/...provenance/status` route is a recorded gap, not a guessed 404 test.

## 6. Commands and results

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js
# 11 tests, 11 pass, 0 fail, 0 skipped, exit 0

node --test --test-reporter=spec \
  packages/shall-product/test/releaseProvenance.test.js \
  packages/shall-product/test/sourceToBuildManifest.test.js \
  apps/local-runtime/test/v64-updates.test.js \
  apps/local-runtime/test/v64-updates-apply-e2e.test.js \
  apps/local-runtime/test/v64-update-center-ui.test.js \
  apps/local-runtime/test/v64-channel-isolation.test.js \
  apps/local-runtime/test/v64-appbundle-refuse.test.js \
  apps/local-runtime/test/v64-bundle-status.test.js
# 126 tests, 124 pass, 0 fail, 2 skipped (opt-in live E2E), exit 0

npm test
# 26 workspace summaries, 3761 tests, 3702 pass, 0 fail, 59 skipped, 0 cancelled, exit 0

npm run secret-scan
# secret scan passed: 1653 tracked text files, 0 findings (current tree only)
```

The full-suite side effect on the existing `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted; the
final commit contains only the three new files. Raw logs: `/tmp/w378-new-test.log`, `/tmp/w378-related-test.log`,
`/tmp/w378-full-test-final.log` (temp only, not committed).

## 7. Limits / explicitly not claimed

- **Not runtime-wired, not release-qualified.** G1–G4 remain open; P0-10's About/Diagnostics provenance, signature
  verification and exact-candidate match cannot be claimed from this base. `Verified` is only a pure evaluator result
  for supplied attestations, not independent review, not packaged UI smoke and not a GO.
- **Attestations are trusted as supplied.** No real `codesign`, `notarytool`, Gatekeeper, artifact hashing, process or
  Dock inspection happened. No cipher/signing identity check exists beyond boolean fields (G3).
- **No real installed candidate/app bundle.** The update engine is a plain content-file updater; it explicitly cannot
  update/re-sign an app bundle (`unsupported_app_bundle`, `signed_app_bundle_updater`). No `.app` update, no macOS
  installed app, no Windows host, no Authenticode, no Dock pin, no real installer/migration were exercised.
- **Two opt-in live E2E suites skipped**: real headless Chromium updates E2E and real two-channel packaged-app
  isolation E2E (enabled only via `SHALL_V64_UPDATES_E2E=1` / `SHALL_V64_CHANNEL_ISOLATION=1`). Their skip is not a
  pass for those live paths.
- **No network.** The only network hop is the gated loopback IdP on 127.0.0.1; every global `fetch` during update
  routes is trapped and must be 0. The updater imports no HTTP/net/child-process module.
- **Build staleness cannot be detected from runtime facts.** `0.1.0` has no commit/build/artifact link; a same-version
  rebuild is indistinguishable. A source checkout's diagnostics cannot prove installed bundle resources (and says so).

## 8. Next steps for the Lead (outside this validation's file scope)

1. Add a read-only observer that maps real runtime/package evidence into the four records/receipt without fabricating
   missing fields; expose it in About/Diagnostics only after it is honest about Unknown.
2. Decide the update boundary explicitly: either add a signed-provenance verification path for app-bundle-grade
   updates (Developer ID team/certificate identity + notarization) or keep the plain-content updater and state that
   unsigned/cross-signed/stale provenance is not enforced there.
3. Expose build/commit/channel/artifact-hash facts from build/package metadata and fix the beta-vs-stable/development
   channel vocabulary mismatch before claiming provenance coverage.
4. Re-run R01 candidate freeze, real signed/notarized packaged UI smoke, Windows host and independent review — this
   validation is not a release GO.
