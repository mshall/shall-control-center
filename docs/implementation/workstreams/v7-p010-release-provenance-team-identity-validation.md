# V7.1 P0-10 / W378-G3 (SW-519) — independent validation of release-provenance signer/team identity

> **Status:** **INDEPENDENT_VALIDATION — core W378-G3 contract verified; 3 residual Low findings (W519-F1/F2/F3) remain OPEN_OBSERVATION** at base `60bbdf46` (w517 fix `b3ec010f`). **16/16** new tests pass; **126/126** focused provenance tests pass; full workspace `npm test`: **4686 tests · 4608 pass · 1 fail · 77 skipped** — the single failure is the existing main-branch-only guard at `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` (same environmental failure recorded by w517). No product source is edited. The residual findings are gaps in the new W517 identity code; the new tests assert the current residual behavior so the suite is green, and the gaps are **not fixed here**.
> **Task ID:** `SW-519/P0-10/W378-G3/R05` · **Branch:** `swarm/v7-p010-release-provenance-team-identity-validation` · **Base:** `60bbdf46bf3e0a442a86ac60ddfb08d4fb95b66c` · **Fix commit:** `b3ec010fa049e80b898b726c6e8be0c87efb677d` · **Pre-fix parent:** `139107d5c5914a062ddc7c894fad35c39a73b165`
> **Worktree:** `.worktrees/worker-519-release-g3-audit` · **Worker:** `w519-release-g3-audit` · **Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Files — NEW only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js` | **NEW** — 16 independent tests (public evaluator + real adapter; no browser/network/credentials). |
| `docs/implementation/workstreams/v7-p010-release-provenance-team-identity-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p010-release-provenance-team-identity-validation-2026-12-23.json` | **NEW** — structured evidence. |

No edit to `releaseProvenance.js`, `releaseProvenanceAdapter.js`, `releaseRoute.js`, `app.js`, `v3-client.js`, help, the w517 test/doc, any existing test or any other evidence file. The three files above are the entire commit. Full-suite side effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted with `git checkout --` and is not part of the commit.

## 2. Method

- Independent fixtures built from the documented W378-G3 contract (the w517 test/doc were read but not reused as fixtures).
- All evaluator behavior is exercised through the real public exports `evaluateReleaseProvenance` / `createReleaseProvenanceEvaluator`. No internal `normalizeSigning` access.
- Adapter behavior is exercised through the real exports `collectReleaseProvenanceObservations`, `mapReleaseProvenanceInput` and `evaluateReleaseProvenanceFromObservations`, using temp runtime files for alias normalization and a canonical packaged-observation fixture for end-to-end map/evaluate (including Verified).
- Pre-fix sensitivity reads the unfixed parent source with `git show 139107d5:packages/shall-product/src/releaseProvenance.js`, imports it from a temp `.mjs` file and runs the same inputs against old and fixed exporters. No source file is modified.
- Every synthetic identity is a caller-attested string (`W519-TEAM-ALPHA`, `W519-SIGNER-ALPHA`, etc.); no real Apple team ID, certificate, codesign, notarytool or Gatekeeper is used or implied.

## 3. Verified results

### 3.1 Positive controls

- Consistent `developer-id` + notarized + verified + one team/signer across installed/running/available/tested/testReceipt candidate → **Verified**, `verified:true`, `exactCandidateMatch:true`, `testReceiptVerified:true`; report summary and signing evidence carry the normalized `teamIdentifier`/`signerId`.
- Missing identity (no team/signer supplied) with no allowlist → **Verified** baseline; `teamIdentifier`/`signerId` keys are absent from the candidate summary (never fabricated).
- A different but internally consistent single team (TEAM-B/SIGNER-B) with no allowlist → **Verified**; the allowlist is what makes it Mismatched.
- Leading/trailing whitespace is trimmed; equal trimmed aliases (`teamIdentifier` + `teamId`, `signerId` + `signerID`) are one identity.

### 3.2 `normalizeSigning` aliases — 15/15 accepted

All of these normalize to `TEAM-ALPHA` / `SIGNER-ALPHA` and evaluate **Verified** across all five records:

- `signing.teamIdentifier` + `signing.signerId`
- `signing.teamID` + `signing.signerID`
- `signing.teamId` + `signing.signerIdentifier`
- `signing.signingTeamIdentifier` + `signing.signerId`
- `signing.signer.teamIdentifier` + `signing.signer.id`
- `signing.signer.teamID` + `signing.signer.signerId`
- `signing.signer.teamId` + `signing.signer.id`
- flat `teamIdentifier` + `signerId` (flat `signing:'developer-id'`, `developerId`, `notarized`, `codesignVerified`)
- flat `teamID` + `signerID`
- flat `teamId` + `signerIdentifier`
- flat `signingTeamIdentifier` + `signerIdentifier`
- top-level `signer.teamIdentifier` + `signer.id` (with nested `signing` object)
- top-level `signer.teamID` + `signer.signerId`
- top-level `signer.teamId` + `signer.id`
- mixed nested signing identity + equal flat aliases (same value)

### 3.3 Malformed/conflicting installed identity — 13/13 Mismatched

For the **installed** candidate, each of these returns **Mismatched**, `verified:false`, `exactCandidateMatch:false`, with `signing_claim_inconsistent` in the `signing` check and no guessed conflicting value:

- empty `teamIdentifier`, whitespace-only `teamIdentifier`, 129-char `teamIdentifier`
- numeric `teamIdentifier`, boolean `signerId`, array `teamIdentifier`, object `teamIdentifier`
- conflicting `teamIdentifier`/`teamId`, conflicting `signerId`/`signerID`
- conflicting nested `signing.signer.teamId`, nested `signing.signer.id`
- conflicting flat `teamId`, flat `signerID`

Boundary: a 128-char `teamIdentifier` is accepted and evaluates **Verified** (the 129-char case is Mismatched).

### 3.4 Different team/signer — role and available comparisons

- Different team on **running**, **tested** or **testReceipt.candidate** → **Mismatched**, `verified:false`, `exactCandidateMatch:false`; the identity check finding has `fields` containing `signing` (`installed_running_mismatch`, `installed_tested_mismatch`, `installed_receipt_candidate_mismatch`). Same result for a different signer.
- Same-version **available** with a different team or signer → **Mismatched**; update findings include `available_signing_identity_mismatch` with `signing.teamIdentifier` / `signing.signerId`, plus `same_version_different_artifact`.
- Newer/upgrade **available** with a different team or signer → **Mismatched** (not merely Limited); update `kind:'upgrade'`, finding `available_signing_identity_mismatch` and a matching remedy.
- Upgrade available missing the team or signer → **Unknown**, `verified:false`, update finding `available_signing_identity_unknown`.

### 3.5 Optional trusted identity allowlists

- `policy.trustedTeamIdentifiers: [TEAM_A]` with matching TEAM_A → **Verified**; TEAM_B → **Mismatched** (`signing_team_untrusted`, remedy present); missing team → **Unknown** (`signing_team_identity_unknown`, remedy present).
- `policy.trustedSignerIds: [SIGNER_A]` with matching SIGNER_A → **Verified**; SIGNER_B → **Mismatched** (`signing_signer_untrusted`); missing signer → **Unknown** (`signing_signer_identity_unknown`).
- Both lists supplied with matching values → **Verified**.
- Empty trusted list `[]`: present identity → **Mismatched** (`signing_team_untrusted`); missing identity → **Unknown** (`signing_team_identity_unknown`).
- Allowlist comparison is exact/case-sensitive; policy entries are trimmed/deduplicated/sorted and echoed in `report.policy`.
- The same allowlists are applied to the **available** upgrade: wrong/missing available team gives `available_signing_team_untrusted` / `available_signing_team_identity_unknown`; wrong/missing available signer gives `available_signing_signer_untrusted` / `available_signing_signer_identity_unknown`.
- Invalid list shapes (string instead of array, empty/whitespace entry, non-string entry, >128 chars, object, number, boolean) throw `release-provenance/invalid-policy` — **20** invalid field/value cases asserted (10 bad values × 2 fields). Defaults are `null`.
- `createReleaseProvenanceEvaluator({clock, policy})`: accepts with injected allowlist, rejects a wrong team, calls the clock once per accepted evaluate, and throws `release-provenance/policy-conflict` / `release-provenance/clock-conflict` when attestations try to own injected fields.

### 3.6 Adapter pass-through and conflict handling

- `collectReleaseProvenanceObservations` copies canonical `teamIdentifier`/`signerId` from:
  - package-info flat aliases (`teamId`, `signerIdentifier`),
  - package-manifest nested signing (`signing.signer.teamID`, `signing.signer.signerId`),
  - attestation flat (`teamID`, `signerId`), nested (`signing.signer.teamIdentifier`, `signing.signer.signerId`) and nested-signing (`signing.teamId`, `signing.signerIdentifier`) shapes.
- `mapReleaseProvenanceInput` maps those identities into `input.installed/running/available/tested/testReceipt.candidate` and passes `{trustedTeamIdentifiers, trustedSignerIds}` through to `input.policy`.
- Canonical packaged observations (built independently) map with zero contradictions and evaluate **Verified** at both adapter and report level. With a matching allowlist → **Verified**; with a wrong allowlist → top-level **Mismatched**, `verified:false`, report finds `signing_team_untrusted` and `signing_signer_untrusted`.
- Cross-source conflicts are handled correctly: packageInfo TEAM_A vs packageManifest TEAM_B (teamIdentifier or signerId) records `signing_claim_conflict` with both values, leaves the identity field absent on `input.installed.signing` and `input.running.signing` (never picks a side), and the adapter top-level verdict is **Mismatched** / `verified:false`. An attestation conflicting with the package-derived signing records `attestation_conflict` (`role:'installed', field:'signing'`), drops `input.installed.signing`, and caps at **Mismatched**.

### 3.7 No certificate-chain / codesign / notarization claim

- The evaluator source has no imports and no `readFileSync` / `child_process` / `execFileSync` / `spawnSync` / `fetch(` use; the adapter has no `child_process` and no `fetch(`.
- `RELEASE_PROVENANCE_LIMITS` states caller-attested identity, **no certificate chain**, **codesign, notarytool or Gatekeeper verification is performed**, **not a certificate authority**, and **Windows Authenticode is not evaluated**.
- `RELEASE_PROVENANCE_ADAPTER_LIMITATIONS` states identity is copied verbatim from caller-supplied facts, the adapter does not run codesign/notarytool/Gatekeeper, and there is **no certificate chain** / `performs no certificate identity check`.
- A Verified report has no `certificateChainVerified`, `codesignVerified`, `notaryVerified`, `notarytoolVerified`, `gatekeeperVerified` or `authenticodeVerified` claim. `report.limitations` equals the exported limitation list.
- A synthetic caller-attested team/signer with matching allowlist is enough for **Verified** — this is a consistency/allowlist check, not certificate proof.

### 3.8 Negative controls

- `verified:false` (even with a correct or untrusted team) → **Blocked** (`signing_signature_invalid`), not Mismatched/Verified.
- Developer ID + correct team but `notarized:false` → **Limited** (`signing_notarization_missing`), `verified:false`.
- `ad-hoc` with a team/signer while trusted lists name other values → **Limited** (`signing_ad_hoc`); the allowlist does not promote ad-hoc or add `signing_team_untrusted`.
- `unsigned` → **Blocked** (`signing_unsigned`).

### 3.9 Pre-fix sensitivity

- `git rev-parse b3ec010f^` equals `139107d5...`; `139107d5` is an ancestor of this branch. The pre-fix evaluator source contains no `teamIdentifier`; the current source does. The pre-fix adapter source contains no `teamIdentifier` and no `certificate chain`; the current adapter does.
- Unfixed `139107d5` baseline consistent single team → **Verified**, and its report has no `teamIdentifier` property.
- On the same 8 identity-difference cases, the unfixed evaluator returns **Verified for 6/8** (running team, tested team, receipt candidate team, same-version available team, running signer, same-version available signer) and **Limited** for the two upgrade cases. The fixed evaluator returns **Mismatched for 8/8** with `verified:false`. So the pre-fix leak is real and the fixed behavior is a genuine change.
- The unfixed evaluator rejects `policy.trustedTeamIdentifiers` with `release-provenance/invalid-policy` (it has no trusted identity policy); the fixed evaluator accepts and Verifies a matching team.

## 4. Findings — residual, validation-only, not fixed here

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W519-F1** | Low | **OPEN_OBSERVATION** (validation-only) | **Manifest signing identity conflict/malformed values are ignored by the pure evaluator and can stay Verified.** `releaseProvenance.js:802-819` calls `normalizeSigning(manifest)` but compares only non-null `kind`/`developerId`/`notarized`/`teamIdentifier`/`signerId`; it never checks `manifestSigning.inconsistent`. When manifest aliases conflict or a manifest identity value is non-string, the normalized manifest identity is null, the comparison is skipped, and the candidate remains **Verified**. New test: 3/3 cases (conflicting team aliases, conflicting signer aliases, non-string `teamIdentifier`) are accepted as Verified with no `manifest_signing_mismatch`. Suggested follow-up: treat `manifestSigning.inconsistent` as a `manifest_signing_mismatch` (Mismatched). |
| **W519-F2** | Low | **OPEN_OBSERVATION** (validation-only) | **Malformed/conflicting signing identity on non-installed roles is Unknown, not Mismatched.** `signing_claim_inconsistent` is created only by `assessSigning` (`releaseProvenance.js:986-994`); only installed signing is assessed (`:1522`) plus available during an upgrade (`:1651`). Conflicting/malformed identity on running, tested, available or testReceipt.candidate sets `signing.complete=false` (`:323-326`), so `identityDiff` skips the signing key and the only finding is `candidate_incomplete` / `available_identity_incomplete` (**Unknown**). New test: **8/8** (4 roles × conflict/non-string) are Unknown, never Verified, but also never Mismatched as the w517 §2.1 contract says. This is fail-closed on Verified but misclassifies a definite contradiction as Unknown and loses the specific signing remedy. Suggested follow-up: add `signing.inconsistent` as a Mismatched candidate identity issue for every role. |
| **W519-F3** | Low | **OPEN_OBSERVATION** (validation-only) | **Adapter `readSigningIdentity` collapses intra-source conflicts and drops malformed aliases before the core evaluator can see them.** `releaseProvenanceAdapter.js:127-146` uses a nullish-coalescing alias chain plus `text()`: a first alias wins when two aliases conflict, and a non-string/empty value becomes null (without contradiction). This affects `normaliseSigning` (`:233-254`), `normaliseManifestClaims` (`:269`), `normalisePackageInfo` (`:315`) and `normalisePackageManifest` (`:344`). New test: packageInfo `teamIdentifier:TEAM_A/teamId:TEAM_B` and packageManifest `teamIdentifier:TEAM_A/teamId:TEAM_B` normalize to TEAM_A with no `signing_claim_conflict`; a conflicting available attestation becomes a clean TEAM_A signing and, used in the canonical complete fixture, evaluates **Verified**. A non-string `teamIdentifier` is dropped from the attestation signing. Cross-source packageInfo vs packageManifest conflicts are correctly handled by `combineSigning` (`:811-824`), so this finding is limited to conflicts inside one source object. Current `releaseRoute.js` does not supply available/tested/testReceipt or an allowlist and cannot reach Verified today; this is a helper/adapter-boundary gap. Suggested follow-up: reuse a conflict-aware identity reader (or preserve raw aliases/contradiction flags) in the adapter. |

> **Scope note:** W519-F1/F2/F3 are gaps in the w517 W378-G3 identity implementation, not pre-existing findings outside this slice. W378-G3 is **not fully closed** by this validation; the Lead should decide whether to accept the Low residuals or schedule a small follow-up fix. This validation makes no source edits.

## 5. Tests, full run and evidence

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js` | **16 tests · 16 pass · 0 fail · 0 skipped · 0 cancelled** (≈0.15 s) |
| Focused provenance batch: `packages/shall-product/test/releaseProvenance.test.js`, the new validation test, w517 team-identity test, adapter, route, runtime, independent route, route fail-closed, fail-closed-independent, w495 signing-gate validation | **126 tests · 126 pass · 0 fail · 0 skipped** (exit 0; ≈9.8 s) |
| Full workspace `npm test` | **26 workspaces · 4686 tests · 4608 pass · 1 fail · 77 skipped · 0 cancelled**, exit 1. Only failure: `v10-r01-real-source-manifest.test.js:467` "main-generated evidence must be checked on that main branch" — actual `swarm/v7-p010-release-provenance-team-identity-validation` vs expected `main`; same branch-environment failure recorded by w517, not caused by this slice. All package suites pass; `@shall/shall-product` **1463/1463**. Full log `/tmp/w519-npm-test.log`. |
| Full-suite side effect | `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the known updater test; reverted with `git checkout --`; working tree before staging contains only the 3 new files. |
| `npm run secret-scan` | **passed: 2010 tracked/untracked text files, 0 findings (current tree only)** |
| New validation test hash | `130f40a7ae64fa80475008b506c8edacfb4f272e0b1936b21b3c7e11b7d7a689` |
| W517 docs/test and under-test hashes | recorded in the evidence JSON |

Focused command (newlines added for readability):

```bash
node --test --test-reporter=spec \
  packages/shall-product/test/releaseProvenance.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-team-identity.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-route.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js \
  apps/local-runtime/test/v7-p010-release-route-independent.test.js \
  apps/local-runtime/test/v7-p010-release-route-failclosed.test.js \
  apps/local-runtime/test/v7-p010-release-route-failclosed-independent.test.js \
  apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js
# 126 tests, 126 pass, 0 fail, exit 0
```

## 6. Limits (recorded honestly)

1. **Caller-attested text only.** `teamIdentifier`/`signerId` are synthetic strings; no certificate chain, certificate authority, revocation/TSA, codesign, notarytool, Gatekeeper or Apple identity verification is performed, and Windows Authenticode is not modelled. The allowlist only checks that a caller-supplied string equals an injected string.
2. **Optional allowlist baseline.** Without `trustedTeamIdentifiers`/`trustedSignerIds`, any internally consistent single team is Verified, and missing identity remains Verified (backward-compatible). Only injected allowlists pin an expected team/signer. The w517 doc notes the runtime route does not inject a trusted team set; this validation adds no route/app change.
3. **Adapter scope.** No live packaged UI/app, no real installed artifact, no HTTP route exercise, no browser; adapter checks use temp runtime files plus canonical observations. `releaseRoute.js`/`app.js`/`v3-client.js`/help were not edited; w518 egress, w513 app.js, w515 v3-client, w516 help are parallel/out-of-scope and were not read or validated here.
4. **Findings are residual and open.** W519-F1/F2/F3 are documented above; the tests encode the current behavior as evidence. They do not claim the w517 fix fully implements the "malformed/conflicting → Mismatched" contract for every role/manifest path or preserves intra-source conflicts through the adapter.
5. **Pre-fix sensitivity is source-level.** The unfixed file is loaded from the recorded git parent `139107d5` into a temp `.mjs`; no live unfixed service was run. Git is required for this test and is present in the workspace.
6. **No claim of release qualification.** This is fixture/static validation of the release-provenance signer/team identity slice; it is not a package build, not a release GO, not W378-G1/G2/G4 and not an independent certificate/notarization verification.

## 7. Commit

New files only on `swarm/v7-p010-release-provenance-team-identity-validation`, based on `60bbdf46...`. Commit SHA, full-suite totals and secret-scan count are reported to the Lead; the evidence JSON records the under-test and input hashes.
