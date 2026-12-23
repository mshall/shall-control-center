# V10 R05 / SW-480 — independent validation of the w417/w434/w436 evidence chain

> **Status:** INDEPENDENT_CHAIN_VALIDATION · FIXTURE_TESTED — **27/27 existing w417/w434/w436 tests pass; 9/9 new chain-validation tests pass. The strict faultLab verdicts are still `fail`: w417 1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers; w436 3/9 scenarios, 11/31 criteria, 20 missing, 40 blockers. R05 remains BLOCKED.** Two documentation/provenance findings recorded (`W480-F1` Medium, `W480-F2` Low); no product source or existing evidence byte was edited.
> **Task:** `SW-480/R05/R05-evidence` · **Branch:** `swarm/v10-r05-evidence-chain-validation` · **Base:** `35b922aa80847b163c180dcfe1d50425bf7019e7`
> **Worktree:** `.worktrees/worker-480-r05-evidence-audit` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-480/R05/R05-evidence`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
>
> **Evidence label:** INDEPENDENT_CHAIN_VALIDATION / FIXTURE_TESTED — **not live qualification, not an R05 pass, no release GO, not self-certification.**

> **SW-488/R05 remediation — W480-F1 (Medium) and W480-F2 (Low) are FIXED.**
> The w417 evidence JSON now stores `observedAt`
> **`2026-12-23T10:00:09.000Z`** for all 16 mapping observation/negative-control
> entries (at/after the plan `predeclaredAt` `2026-12-23T09:00:00.000Z`).
> Replaying the stored mappings exactly through `faultLab` no longer raises
> `faultLab/observation-before-plan`; it re-derives the unchanged report digest
> `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c`,
> counts and `fail` verdict. The w417 handoff doc now has a top supersession
> note carrying the current 1/9 scenarios, 8/31 criteria, 23 missing, 46
> blockers and that digest, while the original pre-SW-425 snapshot is retained
> as history. This test, its evidence JSON and this doc, plus the w417/w434/w436
> tests, evidence JSONs and docs, were re-pinned through the W482 and W488
> refresh blocks; no assertion was dropped or weakened. Current run: **9/9
> chain tests, 8/8 w417, 13/13 w434, 6/6 w436, and the 109-test related set
> all pass; secret scan clean**. R05 remains **BLOCKED**; w417 is still
> **fail** (1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers) and w436
> **fail** (3/9, 11/31, 20 missing, 40 blockers). Details:
> `docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md`.
> The original audit text and the statements that the findings were
> open/unfixed describe the pre-SW-488 audit and are kept as history.

> **SW-496/R05 — final pin refresh for the SW-484 signing gate.** SW-484's
> signing gate changed `app.js` from `997382` to `998704` bytes after the
> W488 pins. All four evidence JSONs were re-pinned through
> `fingerprintRefreshW496` (the w417/w434 `app.js` pin, the cascaded w417
> JSON/test/doc, the w434/w436 tests and docs, and this test/doc); the chain
> assertions now cover **W426 → W434 → W471 → W482 → W488 → W496** for w417,
> **W471 → W482 → W488 → W496** for w434, **w442 → W471 → W482 → W488 →
> W496** for w436, and the w480 JSON/own pins. Facts, mappings, `observedAt`
> values, plan/report digests, counts and the strict `fail` verdicts are
> unchanged: w417 still `fail` (1/9 scenarios, 8/31 criteria, 23 missing, 46
> blockers), w436 still `fail` (3/9, 11/31, 20 missing, 40 blockers), w434
> 13/13, w480 9/9. No assertion was dropped or weakened. See
> `docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md`.

> **SW-520/R05 — evidence pin refresh after the SW-513 merge.** main's merge of
> SW-513's permission-admin change grew `app.js` from `998704` to `999014`
> bytes after the W496 pins. All four evidence JSONs were re-pinned through
> `fingerprintRefreshW520` (the w417/w434 `app.js` pin, the cascaded w417
> JSON/test/doc, the w434/w436 tests and docs, and this test/doc); the chain
> assertions now cover **W426 → W434 → W471 → W482 → W488 → W496 → W520** for
> w417, **W471 → W482 → W488 → W496 → W520** for w434, **w442 → W471 → W482 →
> W488 → W496 → W520** for w436, and the w480 JSON/own pins. Facts, mappings,
> `observedAt` values, plan/report digests, counts and the strict `fail`
> verdicts are unchanged: w417 still `fail` (1/9 scenarios, 8/31 criteria, 23
> missing, 46 blockers), w436 still `fail` (3/9, 11/31, 20 missing, 40
> blockers), w434 13/13, w480 9/9. No assertion was dropped or weakened. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md`.

> **SW-529/R05 — evidence pin refresh after the SW-521 merge.** main's merge of
> SW-521's plugin health route grew `app.js` from `999014` to `999517`
> bytes after the W520 pins. All four evidence JSONs were re-pinned through
> `fingerprintRefreshW529` (the w417/w434 `app.js` pin, the cascaded w417
> JSON/test/doc, the w434/w436 tests and docs, and this test/doc); the chain
> assertions now cover **W426 → W434 → W471 → W482 → W488 → W496 → W520 → W529** for
> w417, **W471 → W482 → W488 → W496 → W520 → W529** for w434, **w442 → W471 → W482 →
> W488 → W496 → W520 → W529** for w436, and the w480 JSON/own pins. Facts, mappings,
> `observedAt` values, plan/report digests, counts and the strict `fail`
> verdicts are unchanged: w417 still `fail` (1/9 scenarios, 8/31 criteria, 23
> missing, 46 blockers), w436 still `fail` (3/9, 11/31, 20 missing, 40
> blockers), w434 13/13, w480 9/9. No assertion was dropped or weakened. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w521.md`.

> **SW-533/R05 — evidence pin refresh after the SW-531 merge.** main's merge of
> SW-531's project graph owner GET route grew `app.js` from `999517` to `999858`
> bytes after the W529 pins. All four evidence JSONs were re-pinned through
> `fingerprintRefreshW533` (the w417/w434 `app.js` pin, the cascaded w417
> JSON/test/doc, the w434/w436 tests and docs, and this test/doc); the chain
> assertions now cover **W426 → W434 → W471 → W482 → W488 → W496 → W520 → W529 → W533** for
> w417, **W471 → W482 → W488 → W496 → W520 → W529 → W533** for w434, **w442 → W471 → W482 →
> W488 → W496 → W520 → W529 → W533** for w436, and the w480 JSON/own pins. Facts, mappings,
> `observedAt` values, plan/report digests, counts and the strict `fail`
> verdicts are unchanged: w417 still `fail` (1/9 scenarios, 8/31 criteria, 23
> missing, 46 blockers), w436 still `fail` (3/9, 11/31, 20 missing, 40
> blockers), w434 13/13, w480 9/9. No assertion was dropped or weakened. See
> `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md`.

>
> **SW-550/R05 — evidence pin refresh after the SW-549 merge.** main's merge of
> SW-549's runtime build observation grew `app.js` from `999858` to `999901`
> bytes after the W533 pins. All four evidence JSONs were re-pinned through
> `fingerprintRefreshW550` (the w417/w434 `app.js` pin, the cascaded w417
> JSON/test/doc, the w434/w436 tests and docs, and this test/doc); the chain
> assertions now cover **W426 → W434 → W471 → W482 → W488 → W496 → W520 → W529 → W533 → W550** for
> w417, **W471 → W482 → W488 → W496 → W520 → W529 → W533 → W550** for w434, **w442 → W471 → W482 →
> W488 → W496 → W520 → W529 → W533 → W550** for w436, and the w480 JSON/own pins. Facts, mappings,
> `observedAt` values, plan/report digests, counts and the strict `fail`
> verdicts are unchanged: w417 still `fail` (1/9 scenarios, 8/31 criteria, 23
> missing, 46 blockers), w436 still `fail` (3/9, 11/31, 20 missing, 40
> blockers), w434 13/13, w480 9/9. No assertion was dropped or weakened. See
> `docs/implementation/workstreams/v7-appjs-pins-after-w549.md`.

>
> **SW-601/R05 — current-validation pin refresh at 3aa3f402.** Later legitimate
> merges changed `app.js` (`999901`→`1001927`), `v7Runtime.js`
> (`98011`→`99017`) and `promptQueueOperations.js` (`64723`→`66598`), cascading
> through the w417/w434/w436 evidence JSONs, their tests and docs, plus this
> test/doc. All **48** current fingerprints were recomputed; **11** pins were
> re-bound through `fingerprintRefreshW601` (the other 4 unchanged) and the
> chain now ends **→ W550 → W601**. Facts, mappings, `observedAt` values,
> plan/report digests, counts and the strict `fail` verdicts are unchanged:
> w417 still `fail` (1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers),
> w436 still `fail` (3/9, 11/31, 20 missing, 40 blockers), w434 13/13, w480
> 9/9. No assertion was dropped or weakened. See
> `docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md`.

## 1. Scope — three NEW files only, no source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js` | **NEW** — 9 independent `node:test` checks: parse/counts, references/fingerprints, w417 digest re-derivation, w436 digest re-derivation, chain continuity, committed-history check, no-overclaim, negative controls, stale-doc finding. |
| `docs/implementation/workstreams/v10-r05-evidence-chain-validation.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` | **NEW** — this validation's machine-readable result, findings, limits and fingerprints. |

`git diff --name-status` for this change set is three `A` rows. No product source, no existing test, no existing evidence JSON and no existing doc was modified. No merge, rebase or push.

**Inputs read (read-only):** `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417),
`reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` (w434),
`reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436),
their docs (`v10-r05-additional-fault-evidence.md`, `v10-r05-watchdog-quota-validation.md`,
`v10-r05-remaining-fault-scenarios.md`), the w471 refresh doc
(`v10-r05-fault-evidence-fingerprints-refresh.md`), the w442/w452/w467/w459 handoff evidence
(`v7-offline-outbox-disk-pressure-retry.md`, `v7-offline-outbox-disk-pressure-validation.md`,
`v7-offline-outbox-http-disk-validation.md`, `v7-watchdog-expired-backoff-cleanup.md`),
`packages/shall-product/src/faultLab.js`, the three w417/w434/w436 test files and the
w442 doc's w436 fingerprint table. The w425 quota-fix handoff
(`v7-watchdog-quota-retry.md`) was read for the amendment chain.

## 2. Independently verified counts and verdicts (exact from the JSON)

| Check | w417 additional fault evidence | w436 remaining fault scenarios |
|---|---|---|
| Evidence task / worker | `SW-417/R05` / `w417-fault-evidence` | `SW-436/R05` / `w436-fault-remaining` |
| Strict verdict | **`fail`** (`strictVerdict.overall`, `report.verdict`) | **`fail`** (`strictVerdict`, `report.verdict`) |
| Scenarios | 9 total · **1 passed** · 0 failed · **8 blocked** | 9 total · **3 passed** · 0 failed · **6 blocked** |
| Criteria | 31 total · **8 passed** · 0 failed · **23 missing** | 31 total · **11 passed** · 0 failed · **20 missing** |
| Observations / negative controls | 8 / 8 detected (31 required; 23 missing) | 11 / 11 detected (31 required; 20 missing) |
| Blocking blockers | **46** = 23 `faultLab/evidence-missing` + 23 `faultLab/negative-control-missing` | **40** = 20 `faultLab/evidence-missing` + 20 `faultLab/negative-control-missing` |
| Passed scenarios | `duplicate_events` (3/3) | `process_loss_during_write` (4/4), `network_interruption` (4/4), **`disk_pressure` (3/3)** |
| Blocked examples | `model_exhaustion` (2 passed / 1 missing), `worker_timeout`, `stalled_tool`, … | **`model_exhaustion` blocked (0/3)**, `duplicate_events` blocked here, … |
| Plan digest | `sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac` | `sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011` |
| Report digest | `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c` | `sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455` |

The report digest, counts, blocker codes and per-scenario statuses were re-derived by the new
test through `predeclareFaultLabPlan` + `evaluateFaultLabRun` + `verifyFaultLabReport`, **not**
by importing any helper from the originating tests. For w436 reconstruction is exact from the
stored mappings; for w417 the stored observation clock must first be corrected as described
in `W480-F1`.

`w434` (independent validation of SW-425) parses, all 12 recorded claims are `pass`, and
`verification.newTest` records 13 tests / 13 pass. Its `PASS WITH LOW OBSERVATIONS` label is
scoped to the quota-fixture validation, not R05; its limits say so explicitly. It is not a
faultLab report (no plan/report digest of its own).

## 3. File existence, fingerprints and chain provenance

- **All referenced files exist.** Every `repo:` reference list entry and every mapping
  `evidenceRef` / `negativeEvidenceRef` resolves to an existing repo file; every `#anchor`
  occurs in that file. All path-like `inputsRead`/`scope.newFiles` entries exist.
- **All 33 current fingerprints match actual bytes + SHA-256** — w417 9, w434 12, w436 12.
  Recomputing every entry against current disk bytes is 33/33 exact. After SW-488 the
  updated test also checks the 15 fingerprints recorded by w480's own evidence JSON
  (48/48 exact in total).
- **w417 chain** `SW-426 → SW-434 → SW-471 → W482 → W488 → current` is continuous for
  every path each block touched (w417 test, `app.js`; W488 adds the w417 test file).
  W471 additionally chains `runWatchdog.js`. `unchangedFingerprintCount` reconciles per
  block (7, 7, 6, 7, 8 = 9 − changed).
- **w434 W471 block** chains 5 changed paths to current; 7 unchanged (12 − 5). Its
  `w417Refresh.appAfter` (996449 B / `1daea796…`) equals the W471 `app.js` before value.
- **w436** `w442Refresh` flips the report digest
  `3163f142…` → **`8f663e2b…`**, counts 2→3 passed scenarios, 10→11 criteria, 21→20 missing,
  42→40 blockers, and the w417 JSON fingerprint 43388 → 45698 B. W471 then carries
  45698 → 48423 B (w417 JSON) and 80334 → 82814 B (w436 test); W482 and W488 then carry
  the cascaded w417 JSON, test and doc re-pins to current bytes (unchanged counts
  10, 10, 9 = 12 − changed).
- **W471 before values are the real previous committed bytes**, verified with
  `git show <previous-evidence-commit>:<path>` (the last commit touching the evidence
  file before the commit that introduced the W471 block): bytes and SHA-256 equal
  `before`, and `after` equals the next refresh's `before` or the current file. Shared
  paths (w417 test, `app.js`, w417 JSON) agree across the w417/w434/w436 blocks (e.g.
  w417 test before W471 = 59388 B and app.js before W471 = 996449 B in both files;
  w417 JSON before W471 = 45698 B in both w434 and w436).
- All w417/w434/w436 refresh blocks carry `planDigestUnchanged: true`,
  `reportDigestUnchanged: true`, and the matching plan/report digests; the w442 block carries
  the same plan digest and the post-refresh report digest.

## 4. Findings (recorded by the original audit; BOTH FIXED by SW-488/R05)

### W480-F1 — **Medium** — w417 stored `observedAt` is before its own plan; the stored mappings cannot replay to their recorded report digest

- Every w417 mapping's `observation.observedAt` and `negativeControl.observedAt` is
  **`2026-12-23T06:00:09.000Z`**. The plan's `predeclaredAt` is
  **`2026-12-23T09:00:00.000Z`**; the fixed evaluation clock is
  `2026-12-23T10:10:00.000Z` (1798020600000).
- Rebuilding the report from the JSON's own stored mappings (as stored) is rejected with
  `faultLab/observation-before-plan`; no report can be produced from those timestamps.
- The w417 handoff doc (§4.1) and test both fix the observations at
  **`2026-12-23T10:00:09.000Z`** (`T0 = 10:00:00Z`, `OBSERVED_AT = T0 + 9_000`). Using that
  documented clock re-derives the recorded report digest `4c07f7c6…`, all counts, all 46
  blockers and all nine scenario statuses exactly, and `verifyFaultLabReport(report).valid`
  is true. Applying `observedAt` in the JSON is therefore a serialization/formatting error
  (06:00:09Z is the Asia/Dubai local wall-clock value mislabeled with `Z`), not a different
  evidence outcome.
- **Impact:** provenance reproducibility only. Counts, plan/report digest values, mappings
  and the fail verdict are unchanged; the intended recorded report is valid. No R05 pass
  exists either way. **Recommendation (out of this read-only scope):** correct the w417
  mapping `observedAt` fields to `10:00:09.000Z`, re-run the w417 test, and refresh the
  cascading w417-JSON fingerprints in w434/w436 evidence if the JSON bytes change. This
  audit did not edit the evidence file.

  **Resolution (SW-488/R05):** FIXED. All 16 w417 mapping `observedAt` values now equal
  `2026-12-23T10:00:09.000Z`; the w417 test also asserts timestamp equality, `>=`
  `predeclaredAt`, and strict replay of the stored mappings with no clock override.
  Replay succeeds and reproduces digest `4c07f7c6…`, counts and `fail`; a w417 JSON
  amendment and the `fingerprintRefreshW488` blocks record the cascading re-pins.

### W480-F2 — **Low** — the original w417 handoff doc still quotes pre-SW-425 counts and a superseded report digest

- `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md` still states
  **2 passed scenarios (including `model_exhaustion`)**, criteria **9 / 22 / 0** and
  **44 blockers** (§2), and report digest
  `sha256:1b4047b25e046246bf1be3b2e6670e62686d619a4b8f3de0470eca00d1dec231` (§4),
  plus the same stale numbers in `G-W417-2`.
- Current w417 evidence JSON (and its test + w471 doc) say 1 pass (`duplicate_events`),
  criteria 8 / 23 / 0, 46 blockers, report digest `4c07f7c6…`. The evidence JSON's
  `amendments[0].summary` records the SW-425 amendment that produced those numbers.
- The w471 doc marks the original docs as historical snapshots, but the w417 doc itself
  has no SW-425 note and does not contain the current report digest. It still says
  **fail** and **not an R05 pass**, so this is stale documentation, not a pass overclaim.
  **Recommendation:** add an SW-425 amendment note/refresh to the w417 doc, as w425's
  evidence amendments already record.

  **Resolution (SW-488/R05):** FIXED. The w417 doc now opens with a SW-425
  supersession note stating the current 1/9 scenarios, 8/31 criteria, 23 missing, 46
  blockers and report digest
  `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c`, and
  records the W480-F1 timestamp fix; the original pre-SW-425 snapshot remains below
  as history. The chain test now asserts the note, the current values and the retained
  historical digest/counts.

### Non-blocking observation

- The `w442Refresh` block records the w417 JSON fingerprint transition
  (43388 → 45698 B) but does not carry before/after fingerprints for its own w436-test edit;
  the w442 doc table does (74300 → 80334 B), and the W471 block `before` equals 80334 B and
  matches the previous committed file. The chain is verifiable through the doc + W471; no
  outcome discrepancy.

## 5. Negative controls (validator sensitivity)

- Altering the reconstructed **report digest** (one hex nibble) or a count makes
  `verifyFaultLabReport(...).valid === false`; the digest reason is reported.
- Altering one recorded fingerprint **sha256**, **bytes**, or pointing it at a missing path
  makes the validator report exactly one mismatch; the unaltered set reports `[]`.
- Replacing a mapped observation's facts with `null` makes `evaluateInvariant(...).ok`
  false. Every stored mapping's positive facts pass its invariant and every
  `negativeControl` facts fail it while `deliberatelyBroken: true`.
- These controls confirm the audit would detect tampered evidence; they change no file.

## 6. Claim audit — no R05 pass / qualification overclaim

- No `r05Pass`, `r05PassClaimed` or `qualificationClaimed` boolean is `true` anywhere in the
  three evidence JSONs (recursive scan). w436 explicitly has both `r05PassClaimed: false` and
  `qualificationClaimed: false`; w417 has no such top-level field.
- w417 `strictVerdict`: `overall: fail`, `r05Status: blocked`, `selfCertified: false`; w436
  `strictVerdict: fail`; both `report.verdict: fail`.
- w417 `evidenceLabel` says "not a live qualification, not an R05 pass, not self-certified".
  The w417/w434/w436/w471 docs all retain the not-an-R05-pass or blocked limitation; no
  document claims an uppercase `R05 PASS`. The w434 "PASS with low observations" is the
  SW-425 fixture validation, explicitly limited in the same JSON.

## 7. Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | **8 tests · 8 pass · 0 fail · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **13 tests · 13 pass · 0 fail · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | **6 tests · 6 pass · 0 fail · exit 0** |
| three-file combined scoped rerun | **27 tests · 27 pass · 0 fail · 0 skipped · exit 0** |
| new `v10-r05-evidence-chain-validation.test.js` | **9 tests · 9 pass · 0 fail · exit 0** |
| relevant package tests (product/execute/router/store) | **@shall/shall-product 1463/1463 pass; @shall/shall-execute 149 tests · 148 pass · 1 skipped; @shall/shall-router 58/58 pass; @shall/shall-store 6/6 pass — all exit 0 (1676 tests · 1675 pass · 1 skipped · 0 fail)** |
| full workspace suite | **exit 1 — 26 workspace summaries · 4536 tests · 4458 pass · 5 fail · 73 skipped · 0 cancelled**. 5 failures, none in w417/w434/w436 or the new test: (1) branch guard `v10-r01-real-source-manifest` — "main-generated evidence must be checked on that main branch" (expected on this swarm branch); (2,3,4) three pre-existing stale-expectation tests in `v7-p108-project-health-route-wired-validation` (W458 F1/F2/F3/F4; deterministic — individually rerun, still fail); (5) `v64-account-providers` Keychain SecureStoreError under full-suite contention — individually rerun 4/4 pass. No failure waived. `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was rewritten by the suite and restored with `git restore --`. The new chain test passed inside the full suite. |
| `npm run secret-scan` | **passed — 1931 tracked text files, 0 findings (current tree only); includes the three new files, exit 0** |
| working tree after tests | three new files only; no tracked file modified |

Commands:

```bash
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js \
  apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js \
  apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js
node --test apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js
npm test
npm run secret-scan
```

## 8. Limits

- This is a read-only evidence-chain validation: it re-derives stored reports, recomputes
  fingerprints and re-runs the scoped tests. It does not re-run the w417/w436 fixtures from
  their live clock, does not re-execute any product behavior and does not run live/system
  fault conditions. It is not an independent product qualification and not an R05 pass.
- The w436 fixture evidence is synthetic: temp SQLite/SQLITE_FULL, an AbortError, and a
  disposable child SIGKILL; no host disk, live network or real worker/tool/provider was used.
- Fingerprint equality is exact for this commit. Any later edit to a fingerprinted file
  requires a fresh refresh and re-run; this validation does not make evidence immutable.
- `W480-F1` is a provenance/timestamp defect in the w417 JSON mappings, not a product
  defect; `W480-F2` is a stale-doc defect, not a pass claim. **Both were fixed by
  SW-488/R05** (timestamp correction, strict stored-mapping replay, w417 doc top
  supersession note, cascading fingerprint refresh). The original audit itself was
  read-only; the remediation is recorded in
  `docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md`.
- The full-suite result includes any pre-existing tree failures exactly as observed; no
  failure is waived here. One host (macOS arm64), Node v24.15.0.

The §7 verification table (27/27 legacy, 9/9 chain, package counts and full suite) is
the original SW-480 audit run. SW-488/R05 re-ran the scoped tests, the 109-test related
set and the secret scan; those rerun results are in the SW-488 remediation doc.
