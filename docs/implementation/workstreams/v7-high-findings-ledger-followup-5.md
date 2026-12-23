# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main 88631d50 (SW-502 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-502 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup-5`
> **Base / merged main:** `88631d50806a1e7729da5533202d021463078bd8` (`88631d50`)
> **Previous ledger snapshot:** `5085e4bf2a2d3c1d8e7092441c31045f333e27f1` (`5085e4bf`; 70 rows; SW-492; 52/10/8)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-502 / P0-12 · **As of:** 2026-12-23T11:05:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** the ledger MD/JSON/test; merged evidence since `5085e4bf` (w484, w488, w496, w487, w494, w489, w490, w493, w497) and retained w481/w480/w474/w478/w485/w486/w479 facts; the active-lane list (w491, w495, w498, w499, w500, w501).

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `5085e4bf` to
`88631d50`. Every row was re-evaluated against the merged evidence since `5085e4bf`.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 8 | 1 | 0 | 0 | 25 |
| Medium | 35 | 4 | 4 | 0 | 0 | 43 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **53** | **12** | **5** | **0** | **0** | **70** |

Delta from `5085e4bf`: **70 rows unchanged**; **52/10/8 → 53/12/5**; High **16/7/2 → 16/8/1**;
Medium **34/3/6 → 35/4/4**; Low 2/0/0 unchanged; by-source unchanged. Three flips:

| ID | Severity | Flip | Why |
|---|---|---|---|
| `W378-G2` | High | OPEN → **PARTIAL** | w484 update signing gate on owner `POST /api/v1/updates/{check,preview,apply}` — fixture-tested; no production key (missing trust → 503); CLI/direct engine and codesign/notarization/Authenticode open; w495 independent validation pending |
| `W378-G3` | Medium | OPEN → **PARTIAL** | w484 gate pins `signer.id` + `signer.teamId` (wrong team / impersonated signer refused); `releaseProvenance` still ignores `teamIdentifier` → releaseProvenance model stays OPEN |
| `W480-F1` | Medium | OPEN → **FIXED_VERIFIED** | w488 (`215ba596`, merged `bec43408`) corrected all 16 w417 `observedAt` values and the w417 test now accepts strict replay with no clock override; w496 (`c265693f`, merged `1ce9bd79`) refreshed the cascading pins after w484 |

Low `W480-F2` is also **FIXED** by w488 (documented in ledger §7.2; not a matrix row — no new rows
were added by this refresh, and the w487 Help findings SW-487-F1/F2/F3 are recorded in the gate/low
notes, not as matrix rows).

## 2. Flip / fix details

### 2.1 `W378-G2` High OPEN → PARTIAL (w484 update signing gate)

w484 `26f86857` (merged `a823ff34`, app.js unchanged at 16276 lines / 998704 bytes) adds:

- `packages/shall-product/src/updateSigning.js` — pure detached-Ed25519 envelope schema/verifier,
  domain-separated payload, only `node:crypto`, no bundled key.
- `apps/local-runtime/src/updateSigningGate.js` — read-only runtime gate
  `createUpdateSigningGate({ trustedKeys, now })` with verifySource/verifyPreview/verifyApply.
- `app.js` — `createApp({ updateSigningTrust })` option; the gate runs after auth/source/body
  validation and **before the engine** on `POST /api/v1/updates/check`, `/preview`, `/apply`.
  `GET /updates/status`, `/rollback`, `/channel` unchanged.
- `scripts/shall-updates.mjs` — `stageCandidate` copies optional `manifest.sig.json` bytes so
  preview/apply re-verify the staged copy.

Contract: trustedKeys pin `keyId` + `signerId` + `teamId`; envelope additionally binds channel,
issuedAt/expiresAt and manifestSha256/version/artifactsDigest. Refusal codes include
`update_signature_missing`, `update_signature_invalid`, `update_signature_unknown_signer`,
`update_signature_expired`, `update_signature_not_yet_valid`, `update_signature_channel_mismatch`,
`update_signature_manifest_mismatch`, `update_signature_artifact_mismatch`, and
`update_signing_unavailable`. **Default production behaviour is deny**: absent/empty/invalid
`updateSigningTrust` → 503 `update_signing_unavailable` on check/preview/apply. No production key is
bundled or provisioned. Denials leave the managed install root byte/mode-identical (no consent
removal, lock/recovery/audit/staging/install write). Staged-copy tamper is refused at preview/apply
(manifest digest tamper at preview; artifact tamper at preview → `artifact_sha256_mismatch`, apply →
`candidate_integrity_failed` / `cause: artifact_sha256_mismatch`).

**Tests:** 7 new tests / 7 pass (`v7-p012-update-signing-provenance-gate.test.js`: real temp
runtime + temp SQLite + gated loopback IdP owner; synthetic in-memory Ed25519 only; 13 refusal
scenarios at check; source/staged artifact tamper; expiry at apply via injected clock; pure
verifier contract incl. no bundled key/network import). Related update/provenance suites: 129
tests = 128 pass, 0 fail, 1 opt-in live Chromium skipped. `@shall/shall-product` 1463/1463.
`npm run secret-scan` 1943 tracked files / 0 findings.

**Residual / limits (honest):**

- Only the three **owner** content-update routes are gated. The **CLI and direct
  `scripts/shall-updates.mjs` engine path are NOT signature-gated** (the engine does no signature
  verification itself; the route gate does).
- **No production key** is bundled/provisioned; default is 503 deny until external trust is
  injected. No real signed/notarized artifact.
- No Apple `codesign`/`notarytool`/Gatekeeper or Windows Authenticode, no certificate
  chain/revocation/transparency/timestamp authority, no key custody; a trusted key proves possession
  only.
- `releaseProvenance` evaluator is not consulted by the gate; inline manifest `signing` field is
  still rejected by `validateUpdateManifest`.
- **w495 independent validation pending** at `88631d50` (no merged artifact).
- Not fully closed; **no update GO**.

### 2.2 `W378-G3` Medium OPEN → PARTIAL (update gate only; releaseProvenance OPEN)

The w484 detached envelope carries `signer.id` + `signer.teamId` pinned by the injected trusted
key; a different key, impersonated signer or wrong team is refused
`update_signature_unknown_signer` before staging (route + pure verifier tests exercise team/signer/
keyId tamper). **However** `packages/shall-product/src/releaseProvenance.js` is unchanged: it still
normalises signing to booleans and ignores `teamIdentifier`, so two different Developer ID teams
still both evaluate Verified; there is no Apple/Windows certificate identity. `W378-G4` remains
**OPEN**: no runtime build/commit/channel/artifact observation exists (health/diagnostics report
version 0.1.0 only; a same-version rebuilt binary is indistinguishable; beta still
`channel_unsupported`).

### 2.3 `W480-F1` Medium OPEN → FIXED_VERIFIED and `W480-F2` Low FIXED (w488)

w488 `215ba596` (merged `bec43408`) is evidence repair only — no product source edited:

- all **16** w417 mapping `observation`/`negativeControl` `observedAt` values corrected from
  `2026-12-23T06:00:09.000Z` to **`2026-12-23T10:00:09.000Z`** (after plan
  `predeclaredAt` `2026-12-23T09:00:00.000Z`; 8 observations + 8 negative controls);
- the w417 test now **requires accepted strict replay with no clock override** through
  `predeclareFaultLabPlan` + `evaluateFaultLabRun`, re-deriving plan digest
  `sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac` and report digest
  `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c`, every count and the
  46 blockers (it previously asserted the stored replay throws);
- the w480 chain test now asserts the fixed state and exact replay (its finding record is
  `status: fixed`, `fixedBy: SW-488/R05`);
- **W480-F2**: the w417 handoff doc retains its pre-SW-425 history but gains a top supersession
  note stating the current counts/digests (verdict fail; 1/9 scenarios `duplicate_events`; 8/31
  criteria; 23 missing; 46 blocking blockers; current plan/report digests; the 10:00:09Z fix).
- Fingerprints: chain W426 → W434 → W471 → W482 → **W488**; **48** current pins match.
- Tests: w417 8/8, w434 13/13, w436 6/6, chain 9/9 = **36/36**; related set **109/109**; secret scan
  1950 files / 0 findings.
- Facts, digests, mapping truth, count and verdict are unchanged: w417 still **fail** (1/9, 8/31,
  23 missing, 46 blockers); w436 still **fail** (3/9, 11/31, 20 missing, 40 blockers); R05 stays
  **BLOCKED**, not live qualification.

### 2.4 w496 final R05 pin refresh after w484 (no status change)

w496 `c265693f` (merged `1ce9bd79`) refreshes the provenance pins cascaded by w484's `app.js`
change (997382 → 998704 bytes): w417 2 pins, w434 6, w436 3, w480 11; all **48** current
fingerprints recompute; chain extended W426 → W434 → W471 → W482 → W488 → **W496**.
**36/36** scoped and **109/109** related tests pass; secret scan 1967 files / 0 findings. Facts,
timestamps, counts, digests and verdicts unchanged; W480-F1/F2 stay fixed. R05 still BLOCKED.

## 3. Other merged evidence since 5085e4bf (no matrix status change)

| Item | Merged fact |
|---|---|
| **w487 Help anchors audit** `520c254b` (merged `45713ed2`) | Independent read-only audit (static + Node VM + live inventory) — **6 new always-on tests**. The 3 new Release Provenance / Context Quality controls (`data-v7release-open`, `data-v7release-refresh`, `data-v7cq-refresh`) are real rendered buttons whose `data-help-id` resolves to embedded `diagnostics.check` → `errors-troubleshooting#recovery` EN+AR (all 117 distinct expanded helpIds resolve; **no dead anchor**; contextual help embedded/offline with 0 external calls; 4 relative `/api/v1/help/*` routes only). **Findings:** SW-487-F1 **Medium OPEN** — no Help article/section/contextual entry/search term documents Release Provenance or Context Quality (0 `provenance` search results), and Project Health is also absent; SW-487-F2 **Low OPEN** — controls are `data-help-id`-only (no `?` trigger; `aria-describedby` targets read-only notes; `ariaDescribedByHelpControls` 0); SW-487-F3 **Low** evidence freshness — initial stale counts, **RESOLVED by w494**. No source/help-content edit; no content review. |
| **w494 H08 inventory refresh** `e6c8ee35` (merged `7afad40e`) | Real Chromium (headless 161.0.8219.4) rerun at base `45713ed2`: **74 surfaces**, **931 visible controls**, **893 hooked**, **38 missing**, **95.92% RED**, **98 `?` triggers**, 261 expanded help-hook specs (261 unique selectors), 384 `data-help-id` DOM elements, `ariaDescribedByHelpControls` 0, 9 described controls. w478 Project Health adds 2 controls (+1 hooked Check button `data-v7ph-refresh` → `diagnostics.check`; +1 unhooked Project `<select data-v7ph-project>` = the 38th missing hook). Negative controls intact (931/893/38 RED → 931/894/37 → 931/931/0 GREEN). Help gate stays **RED**: 18 critical articles unreviewed (0/18 independent review); coverage 27/27 screens · 80/80 actions; benchmark 262 queries `reviewed=false`; `reviewed:false`; no `verifiedAt` set. Focused help suite 81 tests / 70 pass / 11 skipped (opt-in). |
| **w489 R02 account consent/revocation model** `856c0267` (merged `bf4842c4`) | **ANALYSIS_ONLY / DESIGN_ONLY** (2 new files; no source/migration/schema/test edit). Real `restoreDrill` still **blocked with exactly 2 `account_manifest_missing` blockers** (`sourceBefore` + `targetAfter`), everything else `ok`. Product persists no account-scoped consent/revocation epoch state; isolated archive deliberately removes account rows (0 restored accounts; envelope `accountId` rejected); the caller-supplied helper is not product evidence. Proposes a minimal account-scoped ledger only after **13 owner decisions OD-1…OD-13**; no status change — `W350-R02-RESIDUAL` stays **OPEN**; no runtime wiring. |
| **w490 independent ledger accuracy audit** `2012f132` (merged `3d82d077`) | Read-only audit at `15c40a36` of the earlier 69-row ledger at `3dd1b201` — **10 tests**, matrix reproduced 69 rows · 52/10/7, 108 distinct commits all ancestors, 188 distinct files exist. Findings **W490-F1** (R05 parenthetical), **W490-F2** (stale active lanes / missing W480-F1/F2), **W490-F3** (`V10-R02-F01` MD/JSON date mismatch), **W490-F4** (W359-F1/F2/G1 no-separate-independent-post-fix-re-audit caveat) were fixed by follow-up 4 at `5085e4bf` and remain fixed in this ledger. w490 is not a matrix row and is not evidence for any status/count at `88631d50`. |
| **w493 CP-332** `4da364ef` (merged `0c0ee759`) and **w497 CP-333** `e0e056cb` (merged `4dc52504`) | Docs-only README / CURRENT_CHECKPOINT / wave snapshots. CP-333 at `0c0ee759`: full `npm test` exit 1 — 26 workspaces, **4602 tests · 4521 pass · 6 fail · 75 skipped**; six failures = 2 stale w487 help-hook pins after w478 (fixed by w494), 1 R01 main-only branch guard + stale source manifest (pending refresh; 1521 files → 1653 files at CP-333), 3 stale R05 `app.js` pins after w484 (fixed by w496). `app.js` 16276 lines / 998704 bytes; `projectGraphRoute`/`pluginHealthRoute` 0 `app.js` references; `npm run check:help` exit 1 RED; secret scan 1968 files / 0 findings. CP-332 at `5085e4bf`: 4589/4511/3/75. **No full-suite rerun at 88631d50 → no green claim.** |
| **Retained merged confirmations** | w481 `64f85c05` (merged `db72d6b4`): independent PASS for `SW-395-F01` (9 tests, 51/51 focused, 0 new findings; flag-ON fail-closed only; default OFF). w474 (16/16 wired health revalidation), w478 owner Project Health UI `a644c450` (**w491 independent UI audit pending**), w485 baseline 4563/4485/4/74 at c2a23416, w486 follow-up 3 `15c40a36` (69 rows 52/10/7; low-only W454-F1/W460-R1 FIXED_VERIFIED via w477/w476), w479 CP-331 `86f37fc5` (4527/4450/4/73 at 63834e99), w482 `c2a23416` (R05 fingerprints 27/27), w480 chain validation (W480-F1/F2 now fixed by w488), w476/w477 confirmations. |
| **Active at assignment (not merged at 88631d50; no claim)** | w491 Project Health UI independent audit · w495 independent update signing gate validation · w498 independent ledger validation test pin refresh (w490 audit test only; this refresh did NOT edit that test or audit docs) · w499 UI release/context low cleanup · w500 H08 help inventory audit · w501 CP-334 checkpoint/README. |

## 4. Unchanged gates / caveats (verified current at 88631d50)

- **R05 strict faultLab: FAIL** — **3/9 scenarios pass, 11/31 criteria passed, 20 missing,
  6/9 scenarios blocked, 40 blocking blockers**; w417 is still fail (1/9, 8/31, 23 missing,
  46 blockers); `faultLab` pure/unwired. **W480-F1/F2 fixed by w488**; w496 refreshed pins after
  w484 (36/36, 109/109, 48 fingerprints; facts/digests unchanged). Not an R05 pass.
- **R02/C4 restore: blocked** with exactly **2 `account_manifest_missing` blockers**;
  isolated-restore service not runtime-wired; **W350-R02-RESIDUAL OPEN**; six High w350 rows stay
  PARTIAL. w489 is design-only (13 owner decisions, no code).
- **Help: RED** — **18 critical articles, 0/18 independent review**; coverage 27/27 screens ·
  80/80 actions; benchmark unreviewed (262 queries `reviewed=false`); **H08 hook coverage RED
  931/893/38 (95.92%)**, 98 `?`, 261 expanded specs; SW-487-F1 Medium OPEN, SW-487-F2 Low OPEN,
  SW-487-F3 Low resolved by w494. No content review.
- **0 real qualification days**; all windows are fixture arithmetic.
- **W378-G2 PARTIAL** at the owner content-update routes only; **W378-G3 PARTIAL** at that gate
  only (releaseProvenance still ignores `teamIdentifier`); **W378-G4 OPEN**; no production key;
  missing trust → 503; CLI/direct engine ungated; no codesign/notarytool/Authenticode; **w495
  independent validation pending**.
- **Default flags OFF** — boundary facade and w366 G1 integration approval stay opt-in; no flag
  enabled for this evidence.
- **Unwired routes** — `pluginHealthRoute` and `projectGraphRoute` have **0 references in
  `app.js`**; Project Health route **and owner UI w478** are wired (**w491 audit pending**).
- **SW-395-F01** stays FIXED_VERIFIED as flag-ON fail-closed only; **w481 independent validation
  PASS**; remote allow helper-level only; not P0-11 completion.
- **No GO.** No full-suite rerun at `88631d50` (no green claim); latest CP-333 result is
  4602/4521/6/75 at `0c0ee759`.

## 5. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Re-based metadata to `88631d50`; matrix **53/12/5** (High 16/8/1, Medium 35/4/4); flips W378-G2 → PARTIAL, W378-G3 → PARTIAL, W480-F1 → FIXED_VERIFIED; new §5.5 (w484/w488/w496/w487/w494/w489/w490/w493/w497); §7.1 gate table and §7.2 low table updated (W480-F2 fixed; SW-487-F2/F3 added; H08 931/893/38 RED; CP-333 baseline); W350-R02-RESIDUAL cites w489 (2 blockers, 13 owner decisions); active-lane list refreshed; headline/limits/next-refresh updated. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit` `88631d50…`, `previousBaseCommit` `5085e4bf…`, branch `…-followup-5`, `asOf` `2026-12-23T11:05:00+04:00`, `refreshTaskId` `SW-502 / P0-12`; matrix recomputed (53/12/5; High 16/8/1; Medium 35/4/4); W378-G2/G3 → PARTIAL with w484 fix commits/docs/tests; W480-F1 → FIXED_VERIFIED with w488/w496 evidence; W350-R02-RESIDUAL cites w489; all base-relative rows re-pinned; activeWorkstreams = w491/w495/w498/w499/w500/w501. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins: base `88631d50`, previous base `5085e4bf`, branch, as-of, `refreshTaskId` `SW-502 / P0-12`; counts 70 rows / 53/12/5 / High 16/8/1 / Medium 35/4/4; new active lanes; W378-G2/G3 PARTIAL + w484 pins (503, update_signing_unavailable, CLI/direct, w495 pending); W378-G4 OPEN; W480-F1 FIXED_VERIFIED + w488/w496 pins; w487/w494 help pins (931/893/38 · 95.92%, SW-487-F1/F2/F3, OD-1…OD-13); W480-F2 fixed + low-table pins. |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup-5.md` | This record. |

No product source, migration, dependency, lockfile, route, UI, README, checkpoint, w490 validation
test / audit doc or other test was edited.

## 6. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

npm run secret-scan
# secret scan passed: 1977 tracked text files, 0 findings (current tree only), exit 0
```

The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
matches the JSON and Markdown matrices, the register matches the JSON in order, named
open/partial High rows and caveats are pinned, the new flips and help facts are pinned, and the
derivation does not use the clock.

## 7. Limits

- Docs/evidence verification only: no independent audit, product suite or Chromium run was re-run
  by this refresh beyond the ledger test and the secret scan. It trusts the merged handoffs/tests
  and records where only fix-commit regression tests exist.
- The W378-G2/G3 flips are partial classifications: only the owner content-update routes are gated;
  the CLI/direct engine is ungated, no production key exists (default deny 503), no real
  signing/notarization/Authenticode, releaseProvenance is unchanged and still ignores
  `teamIdentifier`; W378-G4 is OPEN. w495 independent validation is pending and is NOT cited.
- Adding no matrix rows: SW-487-F1 (Medium) is a post-snapshot Help-content finding recorded in
  ledger §7.1, SW-487-F2/F3 (Low) in §7.2; W490-F1…F4 were ledger-accuracy findings already fixed
  at `5085e4bf`.
- Active lanes (w491, w495, w498, w499, w500, w501) are recorded from the assignment only; no
  unmerged branch state is used as evidence and no claim is made from them.
- w490's independent ledger validation test (`v10-high-findings-ledger-validation.test.js`) still
  pins the earlier snapshot and is owned by active lane w498; this refresh did not edit it.
- R05 / R02 / Help / qualification remain blocked as recorded; no gate was promoted and no GO is
  claimed. No full-suite rerun at `88631d50` (latest CP-333: 4602/4521/6/75 at `0c0ee759`; 5 of its
  6 failures were fixed by w494/w496, the R01 branch guard/source manifest remains pending).
- No merge, rebase or push was performed; the lead is the integrator.
