# V7.1 P0-12 / R05 — SW-552 ledger-validation input-pin refresh after SW-550 (main dce524db)

> **Status:** FIXTURE_TESTED / VALIDATION_ONLY INPUT-PIN REFRESH — ledger validation **10/10**, ledger consistency **7/7**; ledger unchanged **70 rows · 56 FIXED_VERIFIED / 12 PARTIAL / 2 OPEN** at base `56d2a476` (High 16/8/1, Medium 38/4/1, Low 2/0/0); one matrix flip `W378-G4:OPEN->PARTIAL` since `9bc5ccd1`; **no active lane**; 3 of the 11 recorded audit input pins re-pinned (w417/w436/w480 evidence JSONs), 8 unchanged; **no ledger or product source edit by SW-552**.
> **Task:** SW-552 / P0-12 / R05 · **Branch:** `swarm/v7-ledger-validation-input-pins-after-w550` · **Base:** `dce524db174864c7fe9d78788a0e606911620870`
> **Worktree:** `.worktrees/worker-552-ledger-pins` · **Timeline:** tree `tree-5b69afa374319480`, task SW-552 / P0-12 / R05
> **As of:** 2026-12-23T14:35:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64

## 1. Scope

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | SW-552 header paragraph; NC-7a now reads `inputPinRefreshW552` and asserts the three changed evidence JSON pins (before = the SW-535 after pin), `unchangedInputCount: 8`, the unchanged `ledgerSnapshotUnchanged` facts, the snapshot audit numbers and the app.js re-pin; it also asserts the SW-547 ledger after pins still equal the current `inputs` pins. No assertion was dropped or weakened. |
| `reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json` | 3 of 11 `inputs` byte/SHA-256 pins re-pinned (w417, w436, w480 evidence JSONs); `inputPinRefreshW552` provenance block added; top-level `limits` gained one SW-552 line; `newFilesSha256` refreshed for the edited validation test and audit doc and now records this new handoff doc. Historical blocks preserved. |
| `docs/implementation/workstreams/v7-high-findings-ledger-accuracy-audit.md` | §17 addendum recording the SW-549/SW-550 R05 evidence refresh and the SW-552 input-pin refresh. |
| `docs/implementation/workstreams/v7-ledger-validation-input-pins-after-w550.md` | **NEW** — this record. |

No edit to the ledger MD/JSON, the ledger consistency test, the w417/w434/w436/w480 evidence JSONs/tests/docs, or any product source/migration/route/UI. No merge, no rebase, no push.

## 2. What changed, and what was re-pinned

SW-549 (`122640b9`, merged `eaea4553`) added server-owned runtime build observation and changed `apps/local-runtime/src/app.js` from 999858 bytes
(`3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d`) to **999901** bytes
(`f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034`).
SW-550 (`22f405c8`, merged `dce524db`) then refreshed the four R05 evidence JSONs, their tests and docs, and the w543 `BASE_SOURCE_DIGESTS` app.js pin:
**36/36** scoped R05 evidence tests and **16/16** w543 wired-graph validation tests green; all 48 recorded current R05 fingerprints recompute (22 changed, 26 unchanged). Facts, mappings, `observedAt`, plan/report digests, counts and strict `fail` verdicts were unchanged.

**Three of the eleven recorded audit `inputs` changed bytes/SHA-256 and were stale; all three are re-pinned to current actual. Eight are unchanged.**

| Input | Before bytes | After bytes | After SHA-256 |
|---|---:|---:|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` (w417) | 64441 | 66617 | `db0ad09fb734550cd6f703a4e08d093a79a573466e075a32e7a5430932152815` |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` (w436) | 58777 | 61420 | `389e841fd79670829431e2cb91a746d1dcfc3716282126d0544b7a4e604e4ad1` |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` (w480) | 58133 | 63835 | `7ba4e7caa81723e1babed618218bceda7e7699d35b06d93a58d764fe74b00582` |

Before-detail (recorded in `changedInputs[].before`, equal to the SW-535 after pins and unchanged through SW-537/SW-547): w417 `64441 / ca61669b667d77d016495ca559f6ecde89cb0f4b4710f49e827f3090f7d00a63`, w436 `58777 / 15de8ac78f96eb34ad72d22e7461fdcb3ddcfc09d12f72a1bddbe035587fe82f`, w480 `58133 / 6028d527bbae3d342db651db77038af1489fec15caa7e3bb84a9990416104909`.

- The other **8** inputs (ledger MD `180860/6848678b…`, ledger JSON `202084/298f342c…`, ledger consistency test `45201/0b2aaae7…`, r02, help, w481, w474, w485) are unchanged and still match their recorded pins.
- **w434 has no pin in this audit.** It is refreshed through the w480 fingerprint chain (`fingerprintRefreshW550`), not through the ledger audit's `inputs`; its w417 JSON fingerprint is still cross-checked by the validation test against the audit pin (NC-7b).
- The w480 chain and w434 watchdog evidence JSONs now record `66617 / db0ad09f…` for w417 and (w480) `61420 / 389e841f…` for w436, so NC-7b agrees with the re-pinned audit `inputs`.

## 3. Ledger snapshot unchanged at base 56d2a476

- **70 rows · 56 FIXED_VERIFIED / 12 PARTIAL / 2 OPEN · 0 STALE_EVIDENCE / 0 UNQUALIFIED**; High 16/8/1 · Medium 38/4/1 · Low 2/0/0. No row added or removed; **no matrix flip since `9bc5ccd1`** (the single flip `W378-G4:OPEN->PARTIAL` is unchanged); **no active lane**; `W490-F1..F4` remain fixed.
- **Snapshot facts unchanged:** **142** distinct 40-hex JSON tokens and **236** distinct Markdown commit tokens resolve to **231** distinct commits, all ancestors of HEAD and of base `56d2a476`; the nine documented digest prefixes are unchanged; **901** path references across 70 rows (**246** distinct files); **85** distinct verification test files across the 56 FIXED_VERIFIED rows; the broad CAVEAT predicate matches **9** fixed rows.
- **Gates unchanged:** R05 strict faultLab **fail** — w417 1/9 scenarios, 8/31 criteria passed, 23 missing, 46 blockers; w436 3/9 scenarios, 11/31 criteria passed, 20 missing, 40 blockers; R02 blocked on 2 `account_manifest_missing` blockers; Help **RED**; **no GO**, no R05 pass, no qualification.
- The `inputPinRefreshW552` block records `ledgerSnapshotUnchanged` with the 56d2a476 base, the 56/12/2 status counts, matrix, `flips: ["W378-G4:OPEN->PARTIAL"]`, `activeLanes: []`, and the same snapshot audit numbers. The `inputPinRefreshW547` ledger refresh block remains preserved and its after pins still equal the current `inputs` pins.

## 4. Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` | **tests 10 · pass 10 · fail 0 · skipped 0** |
| `node --test apps/local-runtime/test/v10-high-findings-ledger.test.js` | **tests 7 · pass 7 · fail 0 · skipped 0** |
| `node scripts/secret-scan.mjs` | **passed — 0 findings** (see audit JSON `inputPinRefreshW552.verification.secretScan.scannedTextFiles`) |
| `git diff --check` | clean |

## 5. Negative controls preserved

NC-1/1b/1c count flips (`W378-G2` PARTIAL → FIXED_VERIFIED; reverting `W378-G4` and each historical `9bc5ccd1` flip breaks the 56/12/2 counts; reverting the historical `W480-F1` flip still breaks them); NC-1d the exact one-flip 56d2a476 delta plus the historical three-flip `9bc5ccd1` delta, the no-flip `87cc1ced` delta and the `88631d50` three flips, all re-derived from git; NC-1e the six → one → none → none active-lane chain; NC-2 post-base SW-546 ancestry; NC-3 fake hash; NC-4/NC-4b missing artifacts; NC-5 missing path; NC-6 w417 source-count contradiction; NC-7 recomputes all 11 recorded input pins.

**NC-7a** now checks the SW-552 block: exactly the three changed evidence JSON inputs, `unchangedInputCount: 8`, before = the SW-535 after pins (and equal to the SW-535 `changedInputs[].after`), after = current `inputs` pins with changed bytes/digest, unchanged `ledgerSnapshotUnchanged` facts, snapshot audit numbers and the app.js re-pin — plus that the SW-547 ledger after pins still equal the current input pins. **NC-7b** cross-checks the w480 chain and w434 watchdog fingerprints for the refreshed w417/w436 JSONs against the audit pins. **NC-7c** detects a mutated pin digest. **NC-7d** recomputes every `newFilesSha256` entry. No assertion was dropped or weakened.

## 6. Limits and residual observations

- Validation-only input-pin refresh: re-derives counts, flips, ancestry, paths, artifact contract and gate facts from the merged ledger and source evidence; it does not re-run the fixes, R05 fault fixtures, browser suites or the full workspace suite, and it does not turn any status into production-verified.
- **No ledger or product edit by SW-552.** The 56d2a476 ledger snapshot was authored by SW-546 (`487cf5ca`, merged `39f1034b`) and was unchanged by this refresh.
- Pins are exact only for main `dce524db` plus this validation-only commit. Any later ledger or evidence edit needs another pin refresh. The w434 watchdog/quota evidence has no ledger-audit `inputs` pin; it is covered through the w480 fingerprint chain.
- **Out of scope, not regenerated:** `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json`. Its test has a main-branch guard (fails on a topic branch by design), and its recorded source hashes for the edited validation test, audit doc and new handoff doc will be stale until the lead's checkpoint refresh.
- R05 remains BLOCKED (w417 fail 1/9, 8/31, 23 missing, 46 blockers; w436 fail 3/9, 11/31, 20 missing, 40 blockers), R02 is blocked, Help is RED and there is **no GO**, no R05 pass, no R02 qualification and no real qualification day.
- One host (darwin arm64), Node v24.15.0. Lead is the integrator; no push, no merge.
