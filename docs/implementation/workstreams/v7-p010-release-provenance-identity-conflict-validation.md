# V7.1 P0-10 / W378-G3 / W519-F1-F3 (SW-540) — independent validation of the release-provenance identity-conflict fix

> **Status:** **INDEPENDENT_VALIDATION — W519-F1, W519-F2 and W519-F3 independently verified on the SW-526 fix (`cd4fb886`, base `5ff0e8ee`); no residual findings in the assigned scope; no source edits.** **8/8** new tests pass; **145/145** focused provenance tests pass; `@shall/shall-product` **1463/1463** pass; `@shall/local-runtime` **2673 tests · 2596 pass · 2 fail · 75 skipped**; full workspace `npm test` **26 workspaces · 4796 tests · 4715 pass · 4 fail · 77 skipped**, exit 1 — none of the failures is caused by this slice (details in §5). Secret scan: **2053 tracked text files, 0 findings**.
> **Task ID:** `SW-540/P0-10/W378-G3/W519-F1-F3/R05` · **Branch:** `swarm/v7-p010-release-provenance-identity-conflict-validation` · **Base:** `5ff0e8eef2f505a790afccfcfed7eb75502b310d` · **Fix commit:** `cd4fb886291b14d7c775a53e63ad178d39897d05` · **Pre-fix parent:** `c0e051b6d1d0b43a2542ffd8d7c4b3e7e37df3ec` · **Worktree:** `.worktrees/worker-540-g3-lows-audit` · **Worker:** `w540-g3-lows-audit` · **Tree:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Scope — exactly three NEW files

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p010-release-provenance-identity-conflict-validation.test.js` | **NEW** — 8 independent validation tests (165 conflict-matrix cases + positive/allowlist/missing controls, adapter collect/map/evaluate through real temp runtime files, pre-fix sensitivity via `git show` temp modules). |
| `docs/implementation/workstreams/v7-p010-release-provenance-identity-conflict-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p010-release-provenance-identity-conflict-validation-2026-12-23.json` | **NEW** — structured evidence. |

No edit to `packages/shall-product/src/releaseProvenance.js`, `apps/local-runtime/src/releaseProvenanceAdapter.js`, `releaseRoute.js`, `app.js`, `v3-client.js`, help, the w526 test/doc, the w519 validation record/tests, any other test or any existing evidence file. `git status` before staging shows only the three new files after reverting the known full-suite side effect (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`, restored with `git checkout --`; not part of the commit).

## 2. Method

- **Independent fixtures.** Built from the documented W519 findings and the evaluator/adapter contract, using new synthetic identities (`W540-TEAM-ALPHA/BETA`, `W540-SIGNER-ALPHA/BETA`), a new commit/artifact/manifest triple and new timestamps. w526's test/doc and w519's validation record were read for scope, not reused as fixtures or assertions.
- **Public behaviour only.** Pure evaluator through `evaluateReleaseProvenance`; adapter through the real `collectReleaseProvenanceObservations` (temp runtime files for package-info/package-manifest), `mapReleaseProvenanceInput` and `evaluateReleaseProvenanceFromObservations` (complete synthetic canonical observation fixture for the Verified control).
- **No internal access.** No private function is imported or called; `readSigningIdentity` is exercised through collect only. All identities are caller-attested text; no codesign/notarytool/Gatekeeper/certificate-chain claim is made or tested.
- **Pre-fix sensitivity.** `git show c0e051b6:packages/shall-product/src/releaseProvenance.js` is loaded into a temp `.mjs`. The unfixed adapter is loaded from a temp tree of `git show c0e051b6` sources (adapter, evaluator, help provenance chain) with relative imports intact. The same inputs run against old and fixed code; no source file is modified and no live unfixed service is run.

## 3. Verified results

### 3.1 Positive, allowlist and missing-identity controls (unchanged)

- Consistent single Developer ID team/signer (TEAM_A/SIGNER_A) across installed/running/available/tested/testReceipt → **Verified**, `verified:true`, `exactCandidateMatch:true`, `testReceiptVerified:true`, report candidate carries TEAM_A/SIGNER_A.
- A consistent manifest signing block with equal alias spellings (`teamIdentifier`+`teamId`, `signerId`+nested `signer.id`) → **Verified**, no `manifest_signing_mismatch`; raw alias keys are not copied to the summary.
- Missing identity (no team/signer) with no allowlist → **Verified**, and `teamIdentifier`/`signerId` keys are absent from the candidate summary (never fabricated).
- Matching allowlists (`trustedTeamIdentifiers:[TEAM_A]`, `trustedSignerIds:[SIGNER_A]`) → **Verified**.
- Wrong team allowlist (`[TEAM_B]`) → **Mismatched**, `verified:false`, `signing_team_untrusted`.
- Missing identity under an allowlist → **Unknown**, `verified:false`, `signing_team_identity_unknown` (not Verified, not Mismatched).
- A different team on running → **Mismatched** (`installed_running_mismatch` with `fields` containing `signing`).
- The complete canonical observation fixture maps with zero contradictions and evaluates **Verified** through the adapter.

### 3.2 W519-F1 — manifest signing inconsistency

`5 candidate roles × 11 manifest shapes = 55/55` return **Mismatched**, `verified:false`, with identity check `reasonCode` / a **Mismatched** `manifest_signing_mismatch` finding attributed to the role and `fields:['signing']`.

Shapes covered: `teamIdentifier`/`teamId` conflict, `signerId`/`signerID` conflict, non-string team, whitespace-only team, over-long signer, nested `signing.signer.teamId` conflict, nested `signing.signer.id` conflict, explicit `signing.inconsistent:true` marker, a string signing state with conflicting flat aliases, and a top-level manifest `signer.teamId` / `signer.id` that contradicts the signing block.

The candidate's own consistent identity (TEAM_A/SIGNER_A) is never overwritten or guessed from the conflicted manifest values, and a consistent equal-alias manifest remains **Verified**.

### 3.3 W519-F2 — malformed/conflicting identity on every role

`5 candidate roles × 12 signing shapes = 60/60` return **Mismatched**, `verified:false`, `exactCandidateMatch:false`, with the identity check at **Mismatched** and `reasonCode: signing_claim_inconsistent`; a role-attributed Mismatched finding carries `fields:['signing']`.

Roles: installed, running, tested, available, testReceipt.candidate. Shapes: `teamIdentifier`/`teamId` and `teamIdentifier`/`teamID` conflicts, `signerId`/`signerID` and `signerId`/`signerIdentifier` conflicts, non-string team, array signer, empty team, whitespace signer, 129-char team, nested `signer.teamId`, nested `signer.id`, explicit `inconsistent:true` marker.

`candidate_incomplete` still appears as **Unknown** (so a conflict is not silently dropped) but no longer dominates the check. The conflicted field is absent from the role summary (`signingSummary`), the unaffected field survives, and neither conflicting TEAM_B/SIGNER_B value is guessed. A malformed claim under a trusted-team allowlist remains **Mismatched** with `signing_claim_inconsistent`; `signing_team_identity_unknown` is not emitted in its place.

### 3.4 W519-F3 — adapter intra-source conflicts (no first-alias collapse)

- **packageInfo:** `8/8` shapes flagged `identityInconsistent:true` with the right `identityInconsistentFields`: `teamIdentifier`/`teamId`, `teamIdentifier`/`teamID`, `signerId`/`signerID`, `signerId`/`signerIdentifier`, non-string team, empty signer, 129-char team, nested `signing.signer.teamId` conflict. The conflicted field is absent, the unaffected field survives, raw aliases are not copied. Mapping records `signing_claim_conflict` with `source:'packageInfo'`, marks the combined signing `inconsistent:true` with no chosen side, and evaluates **Mismatched** (report also Mismatched, `signing_claim_inconsistent` present).
- **packageManifest:** `7/7` shapes flagged on `packageManifest.signing.inconsistent` (alias conflicts, non-string, whitespace, over-long, nested team/signer); mapping records `signing_claim_conflict` with `source:'packageManifest'`; a clean packageInfo does not mask it, the combined signing has no conflicted field, and the evaluation is **Mismatched** with both `signing_claim_inconsistent` and `manifest_signing_mismatch`. The reverse direction (conflicting packageInfo + clean manifest) is also Mismatched with no fallback to TEAM_A. Equal aliases remain one canonical identity, no conflict.
- **attestations:** `5 roles × 7 shapes = 35/35` conflict cases flagged in the collected attestation signing, no first-alias value; mapped role signing is `inconsistent:true`, conflicted field absent, survivor kept; adapter and report evaluate **Mismatched** with a role-attributed Mismatched `signing_claim_inconsistent`. Shapes: team aliases, signer aliases, non-string team, empty signer, over-long team, nested `signer.teamId`, nested `signer.id`. The clean canonical fixture stays **Verified**; overlaying the collected conflict signing on its available attestation makes it **Mismatched** (identity finding for `available`), so the old sanitised-TEAM_A leak is closed.

### 3.5 Pre-fix sensitivity (`git show` temp)

- `cd4fb886` exists, `cd4fb886^ == c0e051b6`, and `cd4fb886` is an ancestor of `HEAD`. The old evaluator source has no `declaredInconsistent`; the fixed source does.
- **Unfixed evaluator:** a conflicting manifest signing is **Verified** for all **5/5** roles (w519-F1 leak); conflicting/non-string signing on the four non-installed roles is **Unknown** for **8/8** cases (w519-F2 leak). The fixed evaluator returns **Mismatched** for the same inputs.
- **Unfixed adapter:** the old nullish first-alias chain collapses a conflicting packageInfo (`teamIdentifier:TEAM_A`, `teamId:TEAM_B`) to `teamIdentifier:TEAM_A` with no `identityInconsistent` flag. Fed into the otherwise complete canonical observation fixture, the old adapter records no `signing_claim_conflict`, keeps TEAM_A in the evaluator input and yields **Verified** with `verified:true` (**1/1** leak). The fixed adapter flags the conflict, omits the conflicted field, records `signing_claim_conflict` (`source:'packageInfo'`) and evaluates **Mismatched** with `verified:false`.

Diagnostics from the run: `W519-F1 55/55`, `W519-F2 60/60`, `packageInfo 8/8`, `packageManifest 7/7`, `attestations 35/35`; pre-fix leaks: F1 Verified 5/5, F2 Unknown 8/8, adapter collapse Verified 1/1.

### 3.6 Honest limits

- `report.limitations` equals `RELEASE_PROVENANCE_LIMITS`; `adapter.limitations` equals `RELEASE_PROVENANCE_ADAPTER_LIMITATIONS`; no certificate-chain, codesign, notarytool, Gatekeeper or Authenticode key is claimed on the report.
- The pure evaluator source remains import-free and has no fs/network/process access; the adapter source has no `child_process` and no fetch.
- Caller-attested text only: `teamIdentifier`/`signerId` are synthetic strings; this validates consistency/allowlist/conflict handling, not a certificate chain, certificate authority, revocation/TSA, codesign, notarytool, Gatekeeper or Apple identity. Windows Authenticode is not modelled.
- Optional allowlist baseline remains optional: a consistent single team is Verified without an allowlist; missing identity is Verified without an allowlist and Unknown only when an allowlist is injected. No route/app/help/browser/packaged-app integration is exercised in this slice; fixtures and temp runtime files only.
- Pre-fix adapter sensitivity composes the old collector's packageInfo output with a synthetic complete canonical observation fixture; it is a source-level/temporary-module check, not a live unfixed service or packaged app run.
- The new validation does not re-run certificate/package release qualification and makes no release GO claim.
- **No new residual findings** were found in the W519-F1/F2/F3 scope. A generic `signing` value that is neither an object nor a string (with no identity aliases) remains a pre-existing signing-state normalization case outside the identity-conflict findings and is not relied on here.
- Full-suite results include failures in untouched files (§5): the branch-environment guard and the W518 worktree `node_modules` check are the two failures recorded by w526. Two extra v10-r03 temp-cleanup assertions failed only in the full concurrent run (remainingSamePrefixEntries 1 vs 0) and pass 2/2 when rerun standalone; they are unrelated to this slice.

## 4. Findings / disposition

| ID | Result | Evidence |
|---|---|---|
| **W519-F1** | **INDEPENDENTLY VERIFIED (fixed)** | 55/55 manifest-conflict cases Mismatched `manifest_signing_mismatch` on all five roles, never Verified; old evaluator leaks 5/5 Verified. |
| **W519-F2** | **INDEPENDENTLY VERIFIED (fixed)** | 60/60 malformed/conflicting signing identities across all five roles Mismatched `signing_claim_inconsistent`, not Unknown-only/Verified; old evaluator Unknown 8/8. |
| **W519-F3** | **INDEPENDENTLY VERIFIED (fixed)** | 8/8 packageInfo, 7/7 packageManifest (+ reverse), 35/35 attestation conflict cases flagged, no first-alias collapse, Mismatched; old adapter collapses and leaks Verified 1/1. |

No new findings or residual in-scope defects. Validation-only; no source edits.

## 5. Tests, full run and side effects

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-identity-conflict-validation.test.js` | **8 tests · 8 pass · 0 fail · 0 skipped · 0 cancelled** (≈0.6 s) |
| Focused provenance batch: package `releaseProvenance.test.js` + new validation test + w526 conflict test + w519 validation + w517 team identity + adapter + route + runtime + independent route + route fail-closed (2 files) + update-signing-gate validation | **145 tests · 145 pass · 0 fail · 0 skipped** |
| `npm test --workspace @shall/shall-product` | **1463 tests · 1463 pass · 0 fail · 0 skipped** |
| `npm test --workspace @shall/local-runtime` | **2673 tests · 2596 pass · 2 fail · 75 skipped** — failures: (1) `v10-r01-real-source-manifest.test.js:467` main-branch guard (actual `swarm/v7-p010-release-provenance-identity-conflict-validation` vs expected `main`, the same environmental branch guard recorded by w526); (2) `v7-p003-egress-consume-once-validation.test.js:965` W518 pre-fix shadow tree needs the main checkout's `node_modules`, unavailable from this dedicated worktree (same as w526). Untouched files. |
| `npm test` (full workspace) | **26 workspaces · 4796 tests · 4715 pass · 4 fail · 77 skipped · exit 1**, log `/tmp/w540-full-npm-test.log`. Failures are all in untouched `apps/local-runtime` files: the two above plus (3, 4) `v10-r03-synthetic-portfolio-rehearsal.test.js:2803,2827` `remainingSamePrefixEntries` 1 vs 0 during the concurrent full run; rerunning those 2 tests standalone gives **2 pass · 0 fail**. No failure mentions this validation test or the release-provenance files. |
| `npm run secret-scan` | **passed: 2053 tracked text files, 0 findings** on the final tree (with all three new files present) |
| Full-suite side effect | `reports/evidence/v64-app-bundle-updater-2026-12-22.json` rewritten by the known updater test in both package and full runs; reverted with `git checkout --` each time; not staged or committed. |

## 6. Limits (recorded honestly)

1. **Caller-attested text only.** No certificate chain, CA, revocation/TSA, codesign, notarytool, Gatekeeper or Apple identity verification; Windows Authenticode not modelled.
2. **Fixture/static validation only.** No live packaged app, no HTTP route, no browser, no packaged runtime; adapter checks use temp runtime files plus canonical synthetic observations. `releaseRoute.js`/`app.js`/`v3-client.js`/help are unchanged and not exercised here.
3. **Optional allowlist baseline.** Without `trustedTeamIdentifiers`/`trustedSignerIds`, any internally consistent single team is Verified and missing identity stays Verified; only injected allowlists pin an identity.
4. **Pre-fix sensitivity is source-level** (temp modules from `git show`); no unfixed service was run. Old adapter sensitivity composes collected output with a synthetic canonical fixture.
5. **Full-suite failures are pre-existing/environmental/parallel-run** and outside this slice; no test was skipped or weakened to make them pass.
6. **No release qualification.** This is independent fixture validation of W519-F1/F2/F3 only; it is not a package build, not W378-G1/G2/G4 and not a release GO.

## 7. Commit

New files only on `swarm/v7-p010-release-provenance-identity-conflict-validation`, base `5ff0e8ee`. The final commit SHA, full-suite totals and secret-scan count are reported to the Lead; the evidence JSON records under-test and new-file SHA-256 hashes. Under-test hashes: evaluator `a2a3ab869bcc9b61e97ff86827c3f46b31f6172075d3bfcec8bf9655d23b3fca`, adapter `42e2df26f40d69cfd017855599a23570a7384e8674074d95f0c935abf64f7b02`, w526 test `9d56d7057d5d6367cf783b7c08d3f00c8ffb788209ab4d7f34fa96dff3932485`, w519 updated validation test `75dfe38aa27797bb96d67880ae0efbd2d314a7aab64bb9c5b8bd463f2a587eb2`, this validation test `c65d5548ce6e32ff85f78f69c44c884bcc1526085ef7e557436dc099ac9f34fe`.
