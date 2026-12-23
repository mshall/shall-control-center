# V7.1 P0-10 / W378-G3 / W519-F1-F3 (SW-526) — release-provenance identity conflict lows

> **Status:** **FIXTURE_TESTED** — W519-F1, W519-F2 and W519-F3 fixed on the pure evaluator and adapter boundary. **11/11** new tests pass; focused provenance batch **137/137** pass; `@shall/shall-product` **1463/1463** pass. Full workspace `npm test`: **4722 tests · 4642 pass · 3 fail · 77 skipped**, exit 1; none of the three failures is in this slice (details in §5). Secret scan: **2023 tracked text files, 0 findings**.
> **Task ID:** `SW-526/P0-10/W378-G3/W519-F1-F3` · **Branch:** `swarm/v7-p010-release-provenance-identity-conflict-lows` · **Base:** `c0e051b6d1d0b43a2542ffd8d7c4b3e7e37df3ec` · **Worktree:** `.worktrees/worker-526-release-g3-lows` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. Scope — exactly these files

| File | Change |
|---|---|
| `packages/shall-product/src/releaseProvenance.js` | Honour the adapter inconsistency marker; add a Mismatched `signing_claim_inconsistent` identity finding for any role whose signing claims are inconsistent; map an inconsistent `packageManifest.signing` to Mismatched `manifest_signing_mismatch` and never compare/guess its values. |
| `apps/local-runtime/src/releaseProvenanceAdapter.js` | Conflict-aware `readSigningIdentity` across every alias + non-string/empty/over-long values; propagate `inconsistent`/`inconsistentFields` through attestation, manifest, packageInfo and combined signing; record intra-source `signing_claim_conflict` with the source; never fall back to the other source's clean identity. |
| `apps/local-runtime/test/v7-p010-release-provenance-identity-conflict.test.js` | **NEW** — 11 tests covering W519-F1/F2/F3, positive controls, allowlists, cross-team, marker fail-closed behaviour, multiple conflict shapes and honest limits. |
| `apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js` | Minimal update of the three w519 residual probes (F1/F2/F3) that now encode the fixed Mismatched behaviour; header comment updated. No other w519 test changed. |
| `docs/implementation/workstreams/v7-p010-release-provenance-identity-conflict.md` | **NEW** — this handoff. |

No edit to `releaseRoute.js`, `app.js`, `v3-client.js`, help, `releaseProvenance.test.js`, the w517 identity test, policy shapes, allowlists, package files, lockfiles or any evidence JSON. No reports/evidence file is part of this commit.

## 2. Findings fixed

### W519-F1 — `packageManifest.signing` inconsistency is Mismatched, never Verified

- `describeCandidate` (used for installed, running, available, tested and testReceipt candidate) now checks `normalizeSigning(manifest).inconsistent` before comparing manifest signing values.
- A conflicting alias (e.g. `teamIdentifier` TEAM_A + `teamId` TEAM_B, `signerId` vs `signerID`, nested `signer.teamId`), non-string, empty/whitespace or >128-char manifest identity makes `manifestSigning.inconsistent` true.
- Result: a **Mismatched** identity finding with code **`manifest_signing_mismatch`**, `role` set, `fields: ['signing']`. The manifest values are not compared and no value is guessed; the candidate's own consistent identity is untouched. Top-level status becomes **Mismatched** and `verified:false`.
- A manifest with one consistent team/signer still evaluates **Verified** (positive control in the new test).

### W519-F2 — malformed/conflicting signing identity on any role is Mismatched with `signing_claim_inconsistent`

- After `candidate.signing = normalizeSigning(raw)`, `describeCandidate` adds a **Mismatched** identity finding with code **`signing_claim_inconsistent`**, `role`, `fields:['signing']` whenever `candidate.signing.inconsistent` is set. This is emitted for every role, including running, tested, available and testReceipt.candidate.
- Existing `candidate_incomplete` (Unknown) remains because the signing is still incomplete, but `worstStatus` now makes the identity check and the report **Mismatched** (never Unknown-only, never Verified). The identity check's primary reason code becomes `signing_claim_inconsistent`.
- The installed signing check (`assessSigning`) still emits its own `signing_claim_inconsistent`. Allowlist trust checks are still bypassed for an inconsistent claim (the existing early return in `assessSigning`), so a malformed claim under a trusted-team allowlist is Mismatched, never softened to `signing_team_identity_unknown`.
- `normalizeSigning` also honours an explicit contradiction marker: `signing.inconsistent === true` or a flat `identityInconsistent === true` (the adapter's canonical propagation) yields `inconsistent` and `complete:false`. This is fail-closed only (it can never upgrade or verify a claim).
- Reports omit `teamIdentifier`/`signerId` from a conflicted role's signing summary, so no first alias or other value is presented as the identity.
- Allowlist Unknown/Mismatched, valid single-team Verified, missing-identity baseline Verified and cross-team Mismatched are regression-controlled in the new test and unchanged.

### W519-F3 — adapter `readSigningIdentity` detects intra-source conflicts; no first-alias collapse

`readSigningIdentity(raw)` now reads **all** team aliases and **all** signer aliases in one source (same spellings as the core: `teamIdentifier`/`teamID`/`teamId`/`signingTeamIdentifier`, nested `signer.*`, flat raw fields; `signerId`/`signerID`/`signerIdentifier`, nested `signer.id`/`signerId`, flat raw fields) and returns `{ teamIdentifier, signerId, inconsistent, inconsistentFields }`:

- Every provided value must be a trimmed string of 1..128 chars. A non-string (number, boolean, array, object), empty/whitespace or over-128-char value marks that field inconsistent.
- More than one distinct trimmed value for a field marks that field inconsistent. Equal trimmed aliases are one identity (unchanged).
- Inconsistent fields return **no** canonical value (null/omitted) plus `inconsistentFields:['teamIdentifier'|'signerId']`; the other field survives when it is consistent.

Propagation:

| Place | Shape after fix |
|---|---|
| `packageInfo` observation | omits conflicted `teamIdentifier`/`signerId`; adds `identityInconsistent:true` and `identityInconsistentFields:[...]` |
| `packageManifest.signing` observation | omits conflicted field; adds `inconsistent:true` and `inconsistentFields:[...]` |
| normaliseSigning attestation output | same `inconsistent` / `inconsistentFields`; another consistent field is kept |
| `packageManifest` claims mapped into candidate | preserves `inconsistent:true` / `inconsistentFields` |
| `combineSigning` mapped candidate signing | omits conflicted identity field for the combined signing; adds `inconsistent:true` / `inconsistentFields`; never falls back to the other source's clean value |

- `combineSigning` records intra-source conflicts as `{ code:'signing_claim_conflict', field:'teamIdentifier'|'signerId', source:'packageInfo'|'packageManifest' }`. Existing cross-source conflicts still record `{ code:'signing_claim_conflict', field, packageInfo, packageManifest }` with both values.
- When any signing claim contradicts (intra-source identity conflict or existing cross-source kind/developerId/notarized/verified/team/signer conflict), the combined signing is marked `inconsistent:true`; the pure evaluator then reports Mismatched `signing_claim_inconsistent` (in addition to the adapter's contradiction cap).
- An attestation with conflicting aliases or a non-string identity is no longer sanitised into a clean identity; the `inconsistent` flag reaches the evaluator and the result is Mismatched. The old leak path (sanitised TEAM_A signing inserted into an otherwise fully complete fixture → Verified) now stays **Mismatched / verified:false**.
- Non-string raw values are never copied into observation output; only the fixed `inconsistentFields` enum is added.

## 3. New contract fields (additive, fail-closed only)

- Core `normalizeSigning` accepts `signing.inconsistent === true` (and flat `identityInconsistent === true`) as an inconsistency marker. It only adds `inconsistent` (string reason) and sets `complete:false`; it never relaxes a check.
- Adapter observations may include `identityInconsistent` / `identityInconsistentFields` on `packageInfo`, and `inconsistent` / `inconsistentFields` on a canonical signing object. `inconsistentFields` is always a subset of `['teamIdentifier','signerId']` (content-free enum).
- Existing fields, allowlist policy and report schema are unchanged. `signingSummary` still emits only the normalized identity and omits absent values.

## 4. Tests added / updated

### New `v7-p010-release-provenance-identity-conflict.test.js` (11/11 pass)

| Area | Coverage |
|---|---|
| W519-F1 | 5 candidate roles × 6 malformed/conflicting manifest shapes (30/30 Mismatched `manifest_signing_mismatch`); consistent manifest Verified; candidate identity never overwritten. |
| W519-F2 | 5 roles × 5 conflict/malformed shapes (25/25 Mismatched identity finding `signing_claim_inconsistent`, role/fields attributed, `exactCandidateMatch:false`, conflicted field absent from summary); explicit marker fail-closed for all roles. |
| Regression controls | Valid single team Verified; missing identity baseline Verified (not fabricated); trusted team/signer match Verified; wrong allowlist Mismatched `*_untrusted`; missing allowlist identity Unknown; cross-team Mismatched; malformed claim under allowlist Mismatched (not Unknown). |
| W519-F3 | packageInfo alias conflicts (team + signer), non-string, empty, over-long; manifest alias/non-string conflicts; neither source masks the other (both directions); attestation conflicts/non-string through collect → canonical fixture → Mismatched; nested aliases; equal aliases still canonical; cross-source conflict and contradicted attestation still Mismatched. |
| Limits | Caller-attested only; no certificate-chain/codesign/notarization/Authenticode claim; report limitations equal the exported list. |

### Minimal w519 validation probe updates (same 16 tests, all pass)

- `W519-F1 fixed: …` now asserts Mismatched / `manifest_signing_mismatch` for the same 3 manifest cases (3/3).
- `W519-F2 fixed: …` now asserts Mismatched / `signing_claim_inconsistent` for the same 8 role × shape cases (8/8); the previously asserted `candidate_incomplete`/`available_identity_incomplete` presence is retained.
- `W519-F3 fixed: …` now asserts the conflict flags, absence of a guessed alias, mapped `signing_claim_conflict`, Mismatched evaluations, and that the previously Verified canonical-fixture leak is now Mismatched.
- w517 tests and the package `releaseProvenance.test.js` were not edited; they pass unchanged.

## 5. Verification

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p010-release-provenance-identity-conflict.test.js` | **11 tests · 11 pass · 0 fail** |
| Focused provenance batch: package `releaseProvenance.test.js` + new conflict test + w517 team-identity + w519 validation + adapter + route + runtime + independent route + route failclosed (2 files) + update-signing-gate validation | **137 tests · 137 pass · 0 fail · 0 skipped** |
| All 24 test files mentioning release provenance | **249 tests · 243 pass · 1 fail · 5 skipped**; the one failure is the pre-existing `v10-high-findings-ledger-validation.test.js` evidence byte-length pin (below), not this slice |
| `npm test --workspace @shall/shall-product` | **1463 tests · 1463 pass · 0 fail · 0 skipped** |
| `npm test --workspace @shall/local-runtime` | **2599 tests · 2521 pass · 3 fail · 75 skipped**; same three pre-existing/environmental failures below |
| `npm test` (full workspace) | **26 workspace summaries · 4722 tests · 4642 pass · 3 fail · 77 skipped · exit 1**; failures listed below |
| `npm run secret-scan` | **passed: 2023 tracked text files, 0 findings (current tree only)** |
| Full-suite side effect | `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the known updater test and reverted with `git checkout --`; not in the working tree or commit |

Full-workspace failures — all outside this slice:

1. `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js:875` — `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` recorded byte length must match: **60029 !== 57824**. The file is unchanged from the base commit (`git show HEAD:... | wc -c` = 60029; branch has no reports/evidence diff), so this pin mismatch already exists at base `c0e051b6`.
2. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:467` — "main-generated evidence must be checked on that main branch": actual branch `swarm/v7-p010-release-provenance-identity-conflict-lows` vs expected `main`. Known branch-environment guard, expected to pass on main.
3. `apps/local-runtime/test/v7-p003-egress-consume-once-validation.test.js:965` — W518 pre-fix sensitivity shadow tree asserts "main repo node_modules is available for the temp child"; the temp child cannot see the main checkout's `node_modules` from this dedicated worktree (same assertion reproduced standalone). Untouched W518 egress slice; no permission or env change attempted.

File hashes recorded before commit: evaluator `a2a3ab869bcc9b61e97ff86827c3f46b31f6172075d3bfcec8bf9655d23b3fca`, adapter `42e2df26f40d69cfd017855599a23570a7384e8674074d95f0c935abf64f7b02`, new test `9d56d7057d5d6367cf783b7c08d3f00c8ffb788209ab4d7f34fa96dff3932485`, updated w519 validation test `75dfe38aa27797bb96d67880ae0efbd2d314a7aab64bb9c5b8bd463f2a587eb2`.

## 6. Limits (recorded honestly)

1. **Caller-attested text only.** `teamIdentifier`/`signerId` remain synthetic strings; this is a consistency/allowlist check, not a certificate chain, certificate authority, revocation/TSA, codesign, notarytool, Gatekeeper or Apple identity verification. Windows Authenticode is not modelled. No claim of release qualification or real-signing proof.
2. **No product integration in this slice.** `app.js`, `v3-client.js`, `releaseRoute.js` and help are unchanged; no HTTP/Browser/packaged-app exercise. The route still does not inject an allowlist.
3. **Findings are fixed at the evaluator/adapter boundary only.** The w519 validation document stays as the historical validation record (its OPEN_OBSERVATION statements predate this fix); its three residual probe tests now assert the fixed behaviour. W378-G3 closure is for the Lead/integrator to decide.
4. **Cross-source signing conflicts now also mark the combined signing inconsistent.** This is stricter/fail-closed; existing cross-source and attestation-conflict behaviour is preserved and regression-tested.
5. **The new marker fields are additive and fail-closed.** They cannot promote a status; they only add inconsistency/Mismatched reasons.
6. **Three full-suite failures are pre-existing/environmental** (§5) and were not fixed here (out of the assigned file scope); no weakening or skipping of tests occurred.
