# V10 PWR — SW-630 fix for W629-O1 (trusted `evidence` shape consistency, PWR-01/03/05/09)

> **Status:** **FIXED · FIXTURE_TESTED (keychain-free, synthetic)** — W629-O1 is fixed in the
> pure model and the read-only wiring boundary; **NOT a release GO**, no real hardware evidence.
> **Task:** `SW-630/PWR-01/03/05/09` · **Branch:** `swarm/v10-pwr-evidence-shape-fix` ·
> **Base:** `6490a2f923dfb02311bb9fd3c8a4b0e2388ed780` · **Worktree:** `.worktrees/worker-630-pwr-evidence-shape`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-630/PWR-01/03/05/09` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

Source finding: `docs/implementation/workstreams/v10-pwr-readonly-wiring-validation.md` §4
**W629-O1** (Low, trusted-input shape / report consistency). Read-only fix scope:
`packages/shall-product/src/powerRecovery.js`, `apps/local-runtime/src/v7PowerRecoveryWiring.js`,
their tests and docs. No route/UI/action/scheduler/persistence change. No full `npm test`;
no Keychain / SecureStore / credentials test was run or imported.

---

## 1. Defect (W629-O1)

`buildPowerRecoveryReport` passed `input.evidence` unchanged to `evaluatePowerReadiness`
(`assessModelSupport` wrapped a lone object into a one-element list) while it passed only
`Array.isArray(input.evidence) ? input.evidence : []` to `buildPowerRecoveryMatrix` (which
also used an `Array.isArray` guard). With one matching Intel evidence object carrying
`caseId:'relay-down'` the report said `verdict:'ready'` with 12/12 checks supported, yet
`matrix.summary.supported:0`, `untested:70`, the Intel model summary `untested` and the
relay-down row `untested`. Wrapping the same object in an array gave row `supported` and
matrix supported 1 / untested 69.

## 2. Fix — one normalizer at both boundaries

Chosen owner option: **normalise a single evidence object to a one-element array** (not
reject). The same pure function is the only shape rule readiness and the matrix consume.

| Location | Change |
|---|---|
| `packages/shall-product/src/powerRecovery.js` | New exported pure `normalizePowerRecoveryEvidence(evidenceInput)`: array → unchanged; non-null object → `[object]`; null/undefined → `[]`; any other single value → wrapped and then rejected/skipped by the unchanged binding gates. `assessModelSupport` and `buildPowerRecoveryMatrix` both call it. |
| `apps/local-runtime/src/v7PowerRecoveryWiring.js` | `buildPowerRecoveryReport` calls the same normalizer for the `buildPowerRecoveryMatrix({ evidence })` argument (replacing the old `Array.isArray` guard). `evaluatePowerReadiness(input, ...)` still gets the trusted input unchanged and normalizes internally. |

No binding is bypassed: a normalised single object still requires the same non-empty
`modelId` equal to the selected catalog model and the matching `architecture`, plus the
existing build / kind / passed gates; unbound, blank-modelId, wrong-model and
wrong-architecture single objects promote neither readiness nor matrix.

**Fixed contract (same fixture as W629-O1):** matching Intel hardware object with
`caseId:'relay-down'`, `recoveryMs:41000`, `dataLoss:false` and 12/12 supported facts now
yields `verdict:'ready'`, `matrix.summary.supported:1`, `untested:69`, relay-down row
`supported` (recoveryMs 41000, dataLoss false), Intel model `partial`
(1 supported / 13 untested) — equal to the `[evidence]` shape for matrix, readiness and
models. Unbound/blank/wrong-model/wrong-architecture single objects still give
`verdict` ≠ `ready`, `model.supportStatus:'untested'`, matrix supported 0 / untested 70.

## 3. Tests changed / added

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-pwr-readonly-wiring-validation.test.js` | The `W629 OBSERVATION O1` characterisation test is flipped to `FIXED by SW-630`: object shape == one-element-array shape (deep-equal matrix/readiness/models), unbound single objects promote neither boundary, lone failed object stays sticky-unsupported in both. |
| `packages/shall-product/test/v10-pwr-evidence-shape-regression.test.js` | **NEW** — 5 pure tests: normalizer shape rules; readiness/matrix parity for one object vs `[object]`; `modelId` + `architecture` binding for single objects (Intel, M5, Mac mini); synthetic/failed gates unchanged; non-object evidence promotes nothing. SW-630-authored clock/fixtures. |
| `apps/local-runtime/test/v10-pwr-evidence-shape-regression.test.js` | **NEW** — 4 report-boundary tests: report parity (verdict/readiness/matrix/models) for single object vs `[object]`; unbound/wrong-model/wrong-architecture single-object refusal; synthetic/failed single-object gates; absent/non-object evidence stays fail-closed. No `createApp`, DB, network or credential import. |
| `docs/implementation/workstreams/v10-pwr-readonly-wiring-validation.md` | Addendum header and new §9 resolution record (history of the audit at `5f847405` is preserved). |

## 4. Targeted keychain-free verification

| Command (explicit files only) | Tests | Pass | Fail | Skip |
|---|---:|---:|---:|---:|
| `node --test packages/shall-product/test/powerRecovery.test.js` (w606, unchanged) | 37 | 37 | 0 | 0 |
| `node --test packages/shall-product/test/v10-pwr-model-independent-validation.test.js` (w623, unchanged) | 33 | 33 | 0 | 0 |
| `node --test packages/shall-product/test/v10-pwr-model-findings-regression.test.js` (w626, unchanged) | 7 | 7 | 0 | 0 |
| `node --test apps/local-runtime/test/v10-pwr-readonly-wiring-validation.test.js` (w629, O1 test updated) | 14 | 13 | 0 | 1 (opt-in Chromium) |
| **Required subset (w606+w623+w626+w629)** | **91** | **90** | **0** | **1** |
| `node --test packages/shall-product/test/v10-pwr-evidence-shape-regression.test.js` (new) | 5 | 5 | 0 | 0 |
| `node --test apps/local-runtime/test/v10-pwr-evidence-shape-regression.test.js` (new) | 4 | 4 | 0 | 0 |
| w620 `v10-pwr-readonly-{wiring,http,ui}.test.js` (unchanged baseline) | 12+3+8 | 12+3+7 | 0 | 1 (opt-in Chromium) |
| **All nine files together** | **123** | **121** | **0** | **2** |

`node scripts/secret-scan.mjs` on the staged tree → **0 findings**; `git diff --check` clean.
No full `npm test`; no workspace-wide suite; no Keychain / SecureStore / credentials test;
no live provider, relay, hardware or network call.

## 5. Limits (honest gaps — not claimed)

* **Synthetic fixtures only.** Clock, facts and evidence are SW-630-authored; no real Intel
  MacBook Pro 16,1 / M5 Pro hardware, battery, thermal, power, relay, network or account was
  observed or changed. All 70 matrix rows remain untested without injected evidence; synthetic
  or fixture evidence is not hardware evidence.
* **Read-only slice, no action.** No wake / AC / lock / sleep / restart / shutdown endpoint,
  button, scheduler, probe or persistence was added or exercised.
* **W629-O1 only.** This fix makes the evidence-shape rule consistent at readiness + matrix
  boundaries. Other pre-existing evidence-field gate differences between readiness and the
  matrix (e.g. `platform` / `modelIdentifier` checks, missing-build handling) were not changed.
* **Opt-in Chromium tests (2)** were not enabled in this run; the default skip is expected.
* **Keychain-free targeted tests only** per the critical stop; unrelated existing tests/pins
  were not checked.
* **Not merged / not a release GO.** Branch-local fix only; integration is the lead's step.

## 6. Evidence labels

* **FIXED · FIXTURE_TESTED (keychain-free, synthetic)** — W629-O1 shape consistency and
  regression coverage.
* **READ-ONLY / SYNTHETIC ONLY / NO LIVE PROBE / NO HARDWARE EVIDENCE** — server-injected facts
  only; no action endpoint; no qualification or release GO claimed.
