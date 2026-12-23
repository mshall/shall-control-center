# V7.1 P0-10 / W378-G4 phase 1 — independent validation of the beta release-provenance channel slice

> **Status:** **INDEPENDENT_VALIDATION — PASS (fixture/static, pure evaluator + real adapter)** · **Task ID:** `SW-544/P0-10/W378-G4-phase1/R05` · **Branch:** `swarm/v7-p010-release-provenance-beta-channel-validation` · **Base:** `7c7af8c2a55d61b1181656cc86993a0de552e1e5` (merge of w539) · **Fix under test:** `f554281b01dbb3190b0535ff7600f829a2787b0b` (w539) · **Pre-fix parent:** `5ff0e8eef2f505a790afccfcfed7eb75502b310d` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Worktree:** `.worktrees/worker-544-beta-audit` · **Worker:** `w544-beta-audit` · **Timeline:** `tree-5b69afa374319480` (plan owner `session-a7d34f07-38e5-4c38-acc8-cba035174500`)
> **Verdict:** the three-channel contract is independently verified: **14/14 new tests pass**, no functional defect found. **W378-G4 stays OPEN** — beta remains a declared, caller-attested model only (no runtime build/commit/channel/artifact observation, no beta packaging/install). Two non-blocking findings: stale neighbouring docs/ledger (W544-F1) and a cosmetic `RELEASE_CHANNEL_PLAN` key-order mismatch (W544-O1).

## 1. Files — NEW only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js` | **NEW** — 14 independent tests (public evaluator, evaluator factory, real adapter mapping/evaluation, real route response helper, packaging helper constants, git-based pre-fix sensitivity). |
| `docs/implementation/workstreams/v7-p010-release-provenance-beta-channel-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p010-release-provenance-beta-channel-validation-2026-12-23.json` | **NEW** — structured evidence. |

No edit to `releaseProvenance.js`, `releaseProvenanceAdapter.js`, `releaseRoute.js`, `updateCenter.js`, packaging helpers, the w539 test/doc, any other test, ledger or evidence file. The three files above are the whole commit. Full-suite side effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted with `git checkout --` and is not part of the commit.

## 2. Method

- Independent fixtures written from the W378-G4 contract (the w539 test/doc were read, not reused as fixtures): version `4.2.0` / build `420`, synthetic commit/artifact/manifest SHA-256 values, one synthetic team/signer (`W544-TEAM-BETA` / `W544-SIGNER-BETA`), a passed fresh receipt and a matching Dock pin.
- All evaluator behavior is exercised through the real public exports `evaluateReleaseProvenance` / `createReleaseProvenanceEvaluator`; no internal helper is imported.
- Adapter behavior uses real `mapReleaseProvenanceInput` / `evaluateReleaseProvenanceFromObservations` against a manually built packaged observation object (no fixture copied from the w539 adapter test), plus `collectReleaseProvenanceObservations` on this source checkout.
- The route's honest-limit claim is exercised dynamically through the real `buildReleaseProvenanceResponse` helper: a temporary empty runtime root plus a health payload that tries to smuggle `channel: beta`, build, commit, artifact and placement claims. The route must not use them.
- Packaging facts are compared with the real `CHANNELS` / `channelPlan` exports from `scripts/v64-package-helpers.mjs` and `UPDATE_CENTER_CHANNELS` from `apps/local-runtime/src/updateCenter.js`.
- Pre-fix sensitivity reads `git show 5ff0e8ee:packages/shall-product/src/releaseProvenance.js` into a temp `.mjs`, imports it and runs the same inputs against old and fixed code. No source file is modified and no unfixed service is run.
- No live packaged app, codesign, notarytool, Gatekeeper, network, database or owner data is touched.

## 3. Verified results

### 3.1 Three distinct channel plans; stable/development preserved

- `RELEASE_CHANNELS` is exactly `['stable', 'beta', 'development']`, frozen, and equals `UPDATE_CENTER_CHANNELS` (the update center already accepts beta).
- Defaults: stable `com.shall.controlcenter.personal` / `shall-control-center` / `3995`; beta `com.shall.controlcenter.beta` / `shall-control-center-beta` / `3999`; development `com.shall.controlcenter.dev` / `shall-control-center-dev` / `3996`.
- For every identity field (`bundleId`, `profileName`, `port`) the three values are distinct; every port is an integer in `1..65535`; `RELEASE_CHANNELS`, `RELEASE_CHANNEL_PLAN` and each channel plan are frozen.
- **Stable and development are byte-identical to the real V6.4 packaging helpers** (`CHANNELS[channel].bundleId/profileName/appName/defaultPort`); the beta plan is the evaluator's declared model, not a helper constant.
- The real packaging helper still exposes **only** stable/development (`Object.keys(CHANNELS).sort()` = `development, stable`; `'beta' in CHANNELS` is false) and `channelPlan('beta', …)` throws `unknown channel "beta"`.

### 3.2 Complete beta candidate → Verified with the full three-channel plan echoed

- Complete beta installed/running/available/tested + passed receipt + matching Dock pin → **Verified**, `verified:true`, `exactCandidateMatch:true`, `testReceiptVerified:true`, `remedies:[]`; all nine checks Verified.
- `report.candidate.channel/bundleId/profileName/port` are beta; every role reports `channel:'beta'` and `identityComplete:true`.
- `report.policy.channelPlan` has exactly the keys `stable, beta, development`, each deep-equal to the default plan; `checks[channelIsolation].evidence.channelPlan` is identical; every placement channel is `beta`; the evidence carries the full plan including beta.
- `channel_unsupported` appears nowhere: not in any check finding, not in any remedy code, not in the whole serialized report.

### 3.3 Beta upgrade and same-version comparison

- Newer beta available (`4.3.0` / build 430 / new commit, artifact, manifest) → `update.kind:'upgrade'`, **Limited**, `verified:false`, `update` finding `upgrade_requires_exact_candidate_test`; no `available_channel_mismatch`, `channelIsolation` stays Verified, `roles.available.channel:'beta'`, no `channel_unsupported`.
- Same version `4.2.0`, different beta build/commit/artifact/manifest → **Mismatched**, update finding `same_version_different_artifact`; `channelIsolation` remains Verified (a same-version artifact difference is not a channel failure); no `channel_unsupported`.

### 3.4 Beta placement mismatches — both other placements, precise field reporting, reverse direction

- `channel:'beta'` with stable placement, and with development placement → **Mismatched**, `verified:false`; the claimed channel stays `beta`; `channelIsolation` carries `bundle_id_channel_mismatch`, `profile_channel_mismatch`, `port_channel_mismatch`; never `channel_unsupported` anywhere.
- A single-field error (beta with only the stable port) → only `port_channel_mismatch`.
- Reverse direction: `channel:'stable'` with beta placement → **Mismatched** placement findings, never `channel_unsupported`.
- The existing `cross_channel_collision` finding now also fires for beta when a beta placement value is shared by a record claiming another channel (`bundleId is shared across channels: … available(stable)`), in addition to `bundle_id_channel_mismatch`.

### 3.5 Cross-channel available candidates in both directions

- beta↔stable and beta↔development (4 ordered pairs, both directions) → `update.kind:'channel_change'`, **Mismatched**, `verified:false`, update finding `available_channel_mismatch`.
- `channelIsolation` stays **Verified** in these pure availability changes (each side is correctly placed on its own channel); no `channel_unsupported` in any finding.
- Role channels are the claimed installed channel for installed/running/tested and the candidate channel for available.

### 3.6 Unknown channels and aliases

- `nightly`, `CANARY`, `beta2`, `stable-lts`, `''` → **Mismatched** with `channel_unsupported` in `channelIsolation`, `verified:false`, `roles.installed.channel:null` (never guessed).
- `beta`, `BETA`, `' Beta '`, `'beTa\t'` all normalize to `beta` and evaluate **Verified** (all records, and a single installed-record alias); `candidate.channel` is `beta`; no `channel_unsupported`.
- Existing aliases remain: `Stable→stable`, `DEVELOPMENT→development`, `dev→development` all still Verified with their own placement.

### 3.7 Policy channel-plan collision validation and distinct overrides

- Eight collision cases across **every channel pair** (stable↔beta, beta↔development, stable↔development) and all three fields throw `ReleaseProvenanceError` `release-provenance/invalid-policy`; the message names the field and both channels.
- Includes case/whitespace-insensitive bundleId/profileName collisions, and collisions between **unused** channels (e.g. stable-only records with `channelPlan.development.port = 3995` still throw). Validation happens at policy time, before any role match could hide it.
- Invalid plan shapes also fail closed with `invalid-policy`: unknown channel key, `null` channel plan, string port, out-of-range port, unknown plan field.
- Distinct overrides still evaluate: custom beta `com.w544.beta` / `w544-beta-profile` / `4199`, stable appName + port 4195, development port 4196 → **Verified**, with the merged plan echoed in `report.policy.channelPlan` and `channelIsolation.evidence.channelPlan`.
- Swapping distinct stable/development ports (3996/3995) still evaluates Verified (distinctness, not equality to defaults, is the rule).
- A distinct policy through `createReleaseProvenanceEvaluator({clock, policy})` → **Verified**; a colliding policy through the same factory → `release-provenance/invalid-policy` at `evaluate()` (policy validation is deferred to evaluation, as for other policies; it still fails closed before a verdict).
- A colliding policy through `evaluateReleaseProvenanceFromObservations` also throws `invalid-policy` (the adapter's mapping alone only maps; evaluation normalizes and validates).

### 3.8 Consistent single-team identity still respected for beta

- Beta fixture with one consistent synthetic team/signer across all roles → **Verified**; `report.candidate.signing.teamIdentifier/signerId` echo the values.
- The same team is a signing identity, not a channel: the stable fixture using the same team is also Verified.
- Matching `trustedTeamIdentifiers`/`trustedSignerIds` → **Verified**; a wrong trusted team → **Mismatched** `signing_team_untrusted`; no `channel_unsupported`.
- A different team on `running` → **Mismatched**, `identity` finding `installed_running_mismatch` with `fields` containing `signing`; `channelIsolation` stays Verified; no `channel_unsupported`.

### 3.9 Beta does not bypass the other gates

- ad-hoc signed beta → **Limited**, `signing_ad_hoc`, `verified:false`; channelIsolation Verified.
- Failed beta receipt → **Blocked**, `test_receipt_failed`, `verified:false`; channelIsolation Verified.

### 3.10 Real adapter: beta maps and evaluates Verified; contradictory placement is Mismatched

- A complete synthetic packaged observation set for beta (packageInfo + packageManifest + health + diagnostics + readiness + artifact + channelSettings + executablePath, all beta) maps with **zero contradictions**: `mapped.input.installed.channel:'beta'` and the beta bundleId/profileName/port echoed; initial missing records are `available, tested, testReceipt` with no missing installed identity fields.
- Adding beta attestations/test receipt/Dock pin → `evaluateReleaseProvenanceFromObservations` **Verified** (`ev.status`, `ev.verified`, `ev.report.status`), zero contradictions; report role/candidate channel beta; `channelIsolation.evidence.channelPlan` equals `report.policy.channelPlan` and beta values; no `channel_unsupported`.
- Beta packageInfo with stable `channelSettings` placement → adapter records `channel_settings_channel_mismatch`, maps installed as `channel:'beta'` with the stable placement, and evaluates **Mismatched**; `channelIsolation` has the three placement findings, never `channel_unsupported`; `ev.contradictions` includes `channel_settings_channel_mismatch`.

### 3.11 Honest limits — beta is a declaration, not an observation

- `RELEASE_PROVENANCE_LIMITS` states the beta placement is a **declared channel model only**, the V6.4 packaging helpers **do not yet build a beta artifact**, **no runtime route observes its own build, commit, channel or artifact hash**, and **W378-G4 open**.
- `RELEASE_PROVENANCE_ADAPTER_LIMITATIONS` states `stable|beta|development`, that the adapter **never observes the running build, commit, channel or artifact**, and **W378-G4 remains open**; the old "beta channel claim is Mismatched" wording is gone.
- Adapter source contains no hard-coded beta identity: no `com.shall.controlcenter.beta` literal and no `3999`; beta can only come from caller observations/attestations.
- Route source names no channel / channel identity constant. Dynamically, a health payload carrying `channel:'beta'`, build, commit, artifact and beta placement through the real route helper yields **Unknown**, `verified:false`; `missing.fields.running` still lists `build, commit, channel, artifactSha256, …`; the response carries neither the beta bundleId nor port; `channelIsolation` is Unknown.
- `collectReleaseProvenanceObservations({now})` on this source checkout is `source-checkout` with `packageInfo:null` and `packageManifest:null`; mapped input is only `{now}`; evaluation is **Unknown**, `verified:false`.

### 3.12 Pre-fix sensitivity (source-level, git parent 5ff0e8ee)

- `git rev-parse f554281b^` equals `5ff0e8ee…`; base `7c7af8c2…` and fix `f554281b…` are ancestors of this branch. Pre-fix source has `RELEASE_CHANNELS = ['stable','development']`, no beta branch in `normalizeChannel`, no beta plan and no plan-collision loop; current source has them.
- Pre-fix baseline: stable fixture **Verified**. Pre-fix beta fixture: **Mismatched**, `verified:false`, `channel_unsupported` in `channelIsolation`, `roles.installed.channel:null`. Fixed: **Verified**, no `channel_unsupported`.
- Pre-fix policy validation: stable-only fixture with `policy.channelPlan.development.port = 3995` (collides with stable's default port on an unused channel) is **silently accepted and evaluated Verified** (no findings). Fixed: throws `release-provenance/invalid-policy` naming `port`, `stable`, `development`. This is the collision-validation sensitivity gap closed by w539.

## 4. Findings — non-blocking, not fixed here

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W544-F1** | Low (docs) | **OPEN_DOC** | **Neighbouring docs and the remediation ledger still describe beta as unsupported / `channel_unsupported`.** w539 explicitly left these for the integrator; this validation confirms they are stale at base `7c7af8c2`: `docs/implementation/workstreams/v7-p010-release-provenance-adapter.md:234` ("beta channel … Mismatched channel_unsupported (core models stable|development only)"); `docs/implementation/workstreams/v7-p010-release-provenance-runtime.md:64,82,101` (C12 / W378-G4 rows say beta `channel_unsupported`, models only `stable|development`, channel plan lists stable vs development only); `docs/implementation/workstreams/v7-p012-update-signing-provenance-gate.md:63` ("still models only stable|development (beta stays channel_unsupported)"); `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md:67,138,216,350` (beta unsupported / beta stays channel_unsupported). Older `reports/evidence/v7-p010-release-provenance-runtime-2026-12-23.json` and `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` are dated snapshots of the same stale wording. No code or test asserts these sentences (focused suite green); suggested follow-up: integrator updates the live ledger/docs and leaves dated evidence snapshots as history. |
| **W544-O1** | Info (cosmetic) | **OPEN_OBSERVATION** | **`RELEASE_CHANNEL_PLAN` key order differs from the channel order used everywhere else.** The exported constant is built in the order `stable, development, beta`, while `RELEASE_CHANNELS`, `UPDATE_CENTER_CHANNELS` and `report.policy.channelPlan` / `channelIsolation.evidence.channelPlan` (built with `RELEASE_CHANNELS.map`) are `stable, beta, development`. Key sets and values are complete and identical; only `Object.keys`/JSON property order differs. Any consumer snapshotting the exported plan's stringified key order would see a different order than the report echo. Suggested follow-up (when touching the file): declare beta between stable and development or build the plan from `RELEASE_CHANNELS`. Not a correctness defect; no test depends on the exported constant's key order. |

> No functional bug was found in the evaluated w539 beta-channel behavior. Both findings are non-blocking and outside this validation's no-source-edit scope.

## 5. Tests and evidence

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js` | **14 tests · 14 pass · 0 fail · 0 skipped · 0 cancelled**, exit 0 (≈0.5 s) |
| Focused release-provenance batch: the new test, w539 beta-channel test, `packages/shall-product/test/releaseProvenance.test.js`, adapter, runtime, team-identity + validation, identity-conflict, route + two independent route files + fail-closed + fail-closed-independent, signing-gate + validation, two v10 provenance UI files (**15 runtime files + product file**) | **176 tests · 174 pass · 2 skipped (opt-in Chromium live UI) · 0 fail · 0 cancelled**, exit 0 (≈12.4 s) |
| `npm test -w packages/shall-product` | **1464 tests · 1464 pass · 0 fail · 0 skipped · 0 cancelled**, exit 0 (≈36.7 s) |
| `npm test -w apps/local-runtime` | **2688 tests · 2611 pass · 2 fail · 75 skipped · 0 cancelled**, exit 1. Both failures are the same branch/worktree environment facts recorded by w539 and are unrelated to provenance: `v10-r01-real-source-manifest.test.js:467` requires branch `main` (actual `swarm/v7-p010-release-provenance-beta-channel-validation`), and `v7-p003-egress-consume-once-validation.test.js:965` (W518 pre-fix sensitivity) requires the main checkout's `node_modules` for its temp child. Every provenance/update/signing test in the package suite passed. |
| Full-suite side effect | `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the known updater test; reverted with `git checkout --`; only the three new files remain. |
| `node --check` on the new test | clean |
| `npm run secret-scan` | **passed: 2055 tracked text files, 0 findings (current tree only)**, exit 0 (run after the three new files existed, before commit) |

Focused command (newlines added for readability):

```bash
node --test --test-reporter=spec \
  packages/shall-product/test/releaseProvenance.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-beta-channel.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-team-identity.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-identity-conflict.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-route.test.js \
  apps/local-runtime/test/v7-p010-release-route-independent.test.js \
  apps/local-runtime/test/v7-p010-release-route-failclosed.test.js \
  apps/local-runtime/test/v7-p010-release-route-failclosed-independent.test.js \
  apps/local-runtime/test/v7-p012-update-signing-provenance-gate.test.js \
  apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js \
  apps/local-runtime/test/v10-p010-release-provenance-ui.test.js \
  apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js
# 176 tests, 174 pass, 2 skipped, 0 fail, exit 0
```

## 6. Limits (recorded honestly)

1. **Beta is a declared model only.** `Verified` in this slice is a pure caller-attestation result; **W378-G4 stays OPEN/PARTIAL** — no runtime build/commit/channel/artifact observation, no beta packaging or install, no beta app bundle/profile/port/artifact exists. `3999` and the beta bundle/profile are evaluator declarations, not helper constants.
2. **No real signing or packaged-app exercise.** Signing/team identity is synthetic caller-attested text; no certificate chain, codesign, notarytool, Gatekeeper or Authenticode verification. No live packaged UI, browser, HTTP route server, database or owner data was exercised; route checks use the response helper with a temp empty root. Live Chromium UI files are opt-in and were skipped.
3. **Adapter fixtures are handcrafted observations.** The adapter was exercised through its real public map/evaluate functions on manually built observation objects and a temp route root, not by building a real `.app`, help payload or package manifest.
4. **Pre-fix sensitivity is source-level.** Old source is loaded from the recorded git parent `5ff0e8ee` into a temp `.mjs`; git is required and present. No unfixed service was run.
5. **Findings only.** W544-F1 (stale docs/ledger) and W544-O1 (key order) are recorded, not fixed; this validation makes no source edits. No release GO is claimed.
6. **Full local-runtime suite red is environmental.** The two failures pre-exist this slice and are the same w539 recorded (branch=`main` guard; main-checkout `node_modules` for an unrelated W518 temp child).

## 7. Commit

Only the three NEW files above on `swarm/v7-p010-release-provenance-beta-channel-validation`, based on `7c7af8c2…`. The commit SHA and final test/scan counts are reported to the Lead; the evidence JSON records the under-test/input SHA-256 digests and results.
