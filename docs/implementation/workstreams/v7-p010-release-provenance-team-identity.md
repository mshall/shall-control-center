# V7.1 P0-10 / W378-G3 — release-provenance signer/team identity

**Status:** **FIXTURE_TESTED** — pure evaluator + adapter pass-through implemented. **6/6 new tests pass**, related provenance/route/signing-gate batch **102/102 pass**, other provenance-referencing tests **67 pass / 4 skipped / 0 fail**. Full workspace `npm test`: **4667 tests, 4589 pass, 1 fail, 77 skipped** — the single failure is the existing main-branch-only guard in `v10-r01-real-source-manifest.test.js:467` (`swarm/v7-p010-release-provenance-team-identity` vs `main`), not caused by this slice. Secret scan: **2005 tracked text files, 0 findings**.
**Task:** `SW-517/P0-10/W378-G3` · **Branch:** `swarm/v7-p010-release-provenance-team-identity` · **Base:** `139107d5`
**Worktree:** `.worktrees/worker-517-release-g3` · **As of:** 2026-12-23 (Asia/Dubai)

## 1. Scope (exactly these files)

| File | Change |
|---|---|
| `packages/shall-product/src/releaseProvenance.js` | Signing normalization and identity comparison; optional trusted allowlists; update cross-team checks; limits text. |
| `apps/local-runtime/src/releaseProvenanceAdapter.js` | Copies caller-attested `teamIdentifier` / `signerId` verbatim from package-info/package-manifest/attestations; drops a contradicted identity; limitation text corrected. |
| `apps/local-runtime/test/v7-p010-release-provenance-team-identity.test.js` | **NEW** — 6 regression tests for the W378-G3 contract. |
| `apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js` | Minimal W378-G3 defect probe update (the old probe asserted both TEAM-A and TEAM-B reports Verified). |
| `apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js` | Lead-approved single stale assertion update: source no longer `!includes('teamIdentifier')`; now asserts the fixed contract exists and still claims no certificate chain. No weakening. |
| `docs/implementation/workstreams/v7-p010-release-provenance-team-identity.md` | This handoff. |

No route/UI/app/parser/schema file, migration, lockfile, package or existing W378 report was changed.

## 2. Implemented contract

### 2.1 Normalized signing identity

`normalizeSigning` now returns, beside `{kind, developerId, notarized, verified}`:

- `teamIdentifier` — caller-attested Developer ID team identifier.
- `signerId` — caller-attested signer identifier.

Accepted spellings: `teamIdentifier`, `teamID`, `teamId`, `signingTeamIdentifier`; `signerId`, `signerID`, `signerIdentifier`; nested `signing.signer.{id,teamId}` and top-level package-info/codesign-style flat fields. A string is trimmed and must be 1..128 chars. Missing values stay `null` and are **omitted** from report `signing` summaries when absent (no fabricated team). A non-string, empty/oversize string, or two conflicting aliases sets `signing.claim_inconsistent` → the existing `signing_claim_inconsistent` **Mismatched** path. `signing.complete` is unchanged (identity is optional without an allowlist).

`signingKey` (the exact-identity key used by `identityDiff`) now includes `teamIdentifier` and `signerId`. Therefore:

- installed/running, installed/tested and receipt-candidate team/signer differences are **Mismatched** identity findings whose `fields` include `signing`;
- a manifest `signing` identity that differs from the candidate is `manifest_signing_mismatch` for `signing.teamIdentifier` / `signing.signerId`;
- no differing team can be silently treated as the same candidate.

### 2.2 Optional expected/trusted identity (caller-injected allowlist)

New policy fields, default **`null`** (no particular team required; backward compatible):

```js
policy: {
  trustedTeamIdentifiers: ['TEAM-A'], // exact, case-sensitive, trimmed strings
  trustedSignerIds: ['SIGNER-A'],
}
```

They can be injected through `evaluateReleaseProvenance({ ..., policy })`, through `createReleaseProvenanceEvaluator({ clock, policy })`, and through the adapter's `mapReleaseProvenanceInput(observations, { policy })` / `evaluateReleaseProvenanceFromObservations(observations, { policy })`. Invalid shapes (`string` instead of array, empty/non-string entry, >128 chars) throw `release-provenance/invalid-policy`; lists are sorted/deduplicated/frozen. Report policy echoes the normalized values.

When a trusted list is provided (non-null, including an empty list), a Developer ID record must satisfy it:

| Condition | Finding code (installed / available prefix) | Status |
|---|---|---|
| teamIdentifier missing under `trustedTeamIdentifiers` | `signing_team_identity_unknown` / `available_signing_team_identity_unknown` | **Unknown** |
| teamIdentifier not in trusted set | `signing_team_untrusted` / `available_signing_team_untrusted` | **Mismatched** |
| signerId missing under `trustedSignerIds` | `signing_signer_identity_unknown` / `available_signing_signer_identity_unknown` | **Unknown** |
| signerId not in trusted set | `signing_signer_untrusted` / `available_signing_signer_untrusted` | **Mismatched** |

A consistent `developer-id` + notarized + verified record with one team/signer (and matching trusted allowlist when given) still evaluates **Verified**.

### 2.3 Available-candidate cross-team checks

`update` now compares the complete installed/available signing identity even when versions differ:

- both team values present and different, or both signerIds present and different → `available_signing_identity_mismatch` (**Mismatched**), with `fields: ['signing.teamIdentifier']` / `['signing.signerId']`; applies to same-version rebuilds and upgrades (upgrade result is no longer merely Limited);
- installed value present but available value missing → `available_signing_identity_unknown` (**Unknown**);
- the trusted allowlist is also applied to the available record via the existing available signing assessment (`available_signing_*_untrusted` / `..._unknown`).

### 2.4 Adapter pass-through

`collectReleaseProvenanceObservations` copies `teamIdentifier` / `signerId` verbatim from package-info/package-manifest shapes and sanitized attestations. `combineSigning` takes the value when one source has it; if package-info and package-manifest disagree it records `signing_claim_conflict` (`field: 'teamIdentifier'` / `'signerId'`) and leaves the identity unset rather than picking a side. Missing identity is not an adapter error. Outputs remain content-free/frozen/read-only.

## 3. Evidence matrix (selected)

| Scenario | Expected result | New test |
|---|---|---|
| TEAM-A + SIGNER-A consistent across all five records, Developer ID notarized verified | **Verified** with normalized identity | `W378-G3 normalized signing…` |
| same but no team/signer attested | **Verified** baseline, identity keys absent (not fabricated) | same |
| flat package-info/codesign fields and nested `signer.{id,teamId}` | identity normalized, **Verified** | same |
| installed TEAM-A vs running/tested/receipt TEAM-B | **Mismatched**; identity `fields` includes `signing` | `W378-G3 cross-team roles…` |
| same team, different signerId | **Mismatched** | same |
| policy `trustedTeamIdentifiers: ['TEAM-A']` vs TEAM-B | **Mismatched** `signing_team_untrusted` | `W378-G3 trustedTeamIdentifiers…` |
| trusted list provided, team/signer missing | **Unknown** `signing_team_identity_unknown` / `signing_signer_identity_unknown` | same |
| invalid/conflicting identity aliases | **Mismatched** `signing_claim_inconsistent` | same |
| same-version available signed by TEAM-B | **Mismatched** `available_signing_identity_mismatch` + `same_version_different_artifact` | `W378-G3 same-version or upgrade…` |
| newer available signed by TEAM-B | **Mismatched** `available_signing_identity_mismatch` (and `available_signing_team_untrusted` under allowlist) | same |
| newer available missing team | **Unknown** `available_signing_identity_unknown` | same |
| manifest team/signer differs from candidate | **Mismatched** `manifest_signing_mismatch` | `W378-G3 manifest signing identity…` |
| signature `verified:false` with correct trusted team | **Blocked** `signing_signature_invalid` | same |
| adapter package-info + package-manifest TEAM-A/SIGNER-A | copied into mapped input identity, allowlist reaches policy | `W378-G3 adapter copies…` |
| adapter package-info TEAM-A vs manifest TEAM-B | `signing_claim_conflict` + identity left unset | same |

## 4. Tests / commands

```bash
node --test --test-reporter=spec \
  apps/local-runtime/test/v7-p010-release-provenance-team-identity.test.js
# 6 tests, 6 pass, 0 fail

node --test --test-reporter=spec \
  packages/shall-product/test/releaseProvenance.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-team-identity.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-adapter.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-route.test.js \
  apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js \
  apps/local-runtime/test/v7-p010-release-route-independent.test.js \
  apps/local-runtime/test/v7-p010-release-route-failclosed-independent.test.js \
  apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js
# 102 tests, 102 pass, 0 fail, 0 skipped, exit 0

node --test --test-reporter=spec \
  apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js \
  apps/local-runtime/test/v10-high-findings-ledger-validation.test.js \
  apps/local-runtime/test/v10-high-findings-ledger.test.js \
  apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js \
  apps/local-runtime/test/v10-p010-release-provenance-ui.test.js \
  apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js \
  apps/local-runtime/test/v10-p010-release-ui-nested-forgery.test.js \
  apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js \
  apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js \
  apps/local-runtime/test/v10-ui-low-cleanup-validation.test.js \
  apps/local-runtime/test/v64-package.test.js
# 71 tests, 67 pass, 0 fail, 4 skipped (documented opt-in packaging)

npm test
# 26 workspace summaries, 4667 tests, 4589 pass, 1 fail, 77 skipped, exit 1
# Only failure: v10-r01-real-source-manifest.test.js:467 "main-generated evidence
# must be checked on that main branch": actual 'swarm/v7-p010-release-provenance-team-identity'
# vs expected 'main'. This branch-guard test is environmental and is expected to
# pass once the lead integrates on main. Every other test passed.
# The known v64-app-bundle-updater evidence timestamp side effect was reverted.

npm run secret-scan
# secret scan passed: 2005 tracked text files, 0 findings (current tree only)
```

## 5. Stale defect-probe supersession (explicit)

- `apps/local-runtime/test/v7-p010-release-provenance-runtime.test.js` C09/C10/C11: removed the assertion that two independently consistent teams both stay Verified as a model limit. It now asserts TEAM-A consistency → Verified, TEAM-A vs TEAM-B cross-team → Mismatched, and trusted allowlist TEAM-B → Mismatched / TEAM-A → Verified.
- `apps/local-runtime/test/v7-p012-update-signing-gate-validation.test.js:530`: old assertion `releaseProvenance.includes('teamIdentifier') === false` encoded W378-G3 as an open gap; lead-approved update asserts `teamIdentifier`, `trustedTeamIdentifiers` and the explicit no-certificate-chain limit now exist. This test remains **8/8 pass** and the update gate still consumes no `releaseProvenance` symbol.

## 6. Limits / explicitly not claimed

- **No real certificate or Apple verification.** teamIdentifier/signerId are caller-attested strings; no certificate chain, certificate authority, revocation, timestamp/TSA, codesign, notarytool, Gatekeeper or Apple trust evaluation is performed. A trusted allowlist match is an attestation consistency check, not proof of possession or identity. **Windows Authenticode** remains unmodelled.
- **Trust allowlist is optional.** With no `trustedTeamIdentifiers`/`trustedSignerIds`, two internally consistent single-team reports (TEAM-A alone, TEAM-B alone) are each Verified; the evaluator only flags a contradiction when the records disagree or when an expected trusted identity is injected. Allowing an absent team identity without an allowlist preserves the previous baseline for existing attestations.
- **Runtime route does not inject a trusted team set.** `releaseRoute.js`/`app.js` were out of scope and unchanged; the existing route keeps its no-allowlist behavior and thereby still reports cross-team contradictions as Mismatched. Wiring a configured trusted allowlist into the route remains a follow-up for its owner.
- Still pure/fixture-tested: no real packaged app, codesign, notarization or update qualification was run. W378-G1/G2/G4 and the CLI direct-engine residual are unchanged.
