# V10 PWR — SW-626 fixes for the SW-606 pure power-recovery model findings (PWR-01/03/05/06/09)

> **Status:** **FIXED · FIXTURE_TESTED (keychain-free, synthetic)** — W623-F1..F7 are fixed in the
> pure model; **NOT WIRED**, not a release GO, no real hardware evidence.
> **Task:** `SW-626 / PWR-01/03/05/06/09` · **Branch:** `swarm/v10-pwr-model-findings-fixes` ·
> **Base:** `9e98e82c` · **Worktree:** `.worktrees/worker-626-pwr-fixes`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-626/PWR-01/03/05/06/09` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

Source of findings: `docs/implementation/workstreams/v10-pwr-model-independent-validation.md`
(SW-623, base `e630bbb3`). This change is **pure model only**: `packages/shall-product/src/powerRecovery.js`
and its tests/docs. No `app.js`, `v3client`, route, UI, scheduler, persistence, runtime or wiring change.
No full `npm test`; no Keychain / SecureStore / credentials test was run or imported.

---

## 1. Fixes

| ID | Previous defect | Fixed contract | Code |
|---|---|---|---|
| **W623-F1** | Evidence without `modelId` promoted Intel and both arm64 models. | `assessModelSupport` requires a non-empty `evidence.modelId` equal to the selected catalog model: `evidence_model_missing` when absent/blank, `evidence_model_mismatch` when wrong. Architecture/platform/modelIdentifier/build checks still apply. Unbound arm64 evidence can never make M5 Pro and Mac mini both supported. | `assessModelSupport` |
| **W623-F2** | `derivePowerState` used a narrower hand-rolled relay check that ignored trust/independence/always-on and public-port aliases. | `relayHealthy` is now `evaluateRelay(observation.relay, { now }).status === 'supported'`. So `trusted`, `independent`, `alwaysOn`, `available`, `kind`, and `publicPortsExposed` / `publicPort` / `portForwarding` / non-empty `publicPorts` all gate `state`, `relayAvailable` and `relayUsableForWake`. An unsupported/untrusted/public relay is `unreachable` with `relayAvailable:false`. | `derivePowerState` |
| **W623-F3** | Target workload-transfer scope was checked only when `target.scopes` was an array. | `evaluateWorkloadTransfer` refuses `target_scope_missing` unless `target.scopes` is explicitly an array containing `workspace.power.transfer`. Missing / `null` / non-array scopes fail closed like an empty list. | `evaluateWorkloadTransfer` |
| **W623-F4** | Duplicate pending effect ids in one batch were both queued in `effectsToRun`. | One effect id can be queued at most once. Identical repeats are de-duplicated into `effectsDeduplicated` with reason `duplicate_effect_id`; repeats that disagree on kind, status or idempotency key are refused with `duplicate_effect_id_conflict`. `duplicateGuard.dedupeById` and `duplicateGuard.conflictingDuplicateIdsRefused` are `true`. | `evaluateWorkloadTransfer` |
| **W623-F5** | Readiness/`evaluateRelay` accepted stale or missing freshness data; no `now` still yielded `ready`/`supported`. | A supported relay requires an injected `now` AND a present, fresh heartbeat: no clock → `untested` + `relay_clock_missing`; missing heartbeat → `untested` + `relay_heartbeat_missing`; stale/future/invalid → `untested` + `relay_heartbeat_stale`. `heartbeatFresh` is reported. Readiness without an injected clock is `verdict:'untested'`, `asOf:null`, restriction `clock_not_injected`. `input.now` is still an accepted injected clock. | `evaluateRelay`, `evaluatePowerReadiness` |
| **W623-F6** | Overall `verdict:'ready'` ignored checks that no capability lists (e.g. `battery_health`). | `ready` requires **all 12** readiness checks to be `supported`/fresh **and** all 9 capability rows `supported`; otherwise `limited`/`untested`. Adds restriction `readiness_checks_not_all_supported` when any check is not supported. | `evaluatePowerReadiness` |
| **W623-F7** | A failed matching hardware test could be overridden by a passing one, in either order. | Any failed matching hardware test makes the model `unsupported` in readiness and the row `unsupported` with null timings in `buildPowerRecoveryMatrix`, regardless of pass order; a later pass can never re-promote it. Rejected (non-matching) evidence never taints. | `assessModelSupport`, `buildPowerRecoveryMatrix` |

---

## 2. Tests changed / added

| File | Change |
|---|---|
| `packages/shall-product/test/powerRecovery.test.js` | SW-606 suite updated: every `evaluateRelay` call now passes the injected clock; added missing-clock (`relay_clock_missing`), missing-heartbeat (`relay_heartbeat_missing`, `heartbeatFresh:false`) and public-port alias assertions. 37 tests. |
| `packages/shall-product/test/v10-pwr-model-independent-validation.test.js` | The seven `FINDING Fx (open...)` characterisation tests are flipped to `FINDING Fx (FIXED...)` and assert the safe contract; original negative controls kept (wrong model/arch/build, missing scope empty list, trust flags, etc.). 33 tests. |
| `packages/shall-product/test/v10-pwr-model-findings-regression.test.js` | **NEW** — 7 independent regression tests (one per finding) with SW-626-authored fixtures. Covers unbound/blank/wrong modelId for Intel/M5/mini, wrong architecture/platform/modelIdentifier, relay aliases/flags/stale/missing heartbeat, missing/null/non-array/wrong scopes, duplicate conflict/uncertain/applied effects, no-clock readiness + `input.now`, removal of each of the 12 mandatory checks, and sticky fail-both-orders in readiness and matrix. |

Negative cases kept: wrong model/architecture/platform/build, synthetic evidence, empty/wrong scope
arrays, untrusted/not-independent/not-always-on/relay-down/public ports, stale heartbeat, missing
heartbeat, missing facts, non-matching failed evidence, duplicate conflicting effects.

---

## 3. Targeted keychain-free verification

Run from the worktree. **No full `npm test`, no workspace-wide test, no Keychain/SecureStore/
credentials test.** Only these three pure `node:test` files plus the tracked-tree secret scan.

| Command | Tests | Pass | Fail |
|---|---:|---:|---:|
| `node --test packages/shall-product/test/powerRecovery.test.js` | 37 | 37 | 0 |
| `node --test packages/shall-product/test/v10-pwr-model-independent-validation.test.js` | 33 | 33 | 0 |
| `node --test packages/shall-product/test/v10-pwr-model-findings-regression.test.js` | 7 | 7 | 0 |
| all three together | **77** | **77** | **0** |
| `node scripts/secret-scan.mjs` (staged tree) | — | 0 findings | — |
| `git diff --check` | — | clean | — |

All imports are `node:test`, `node:assert/strict`, `node:fs`, `node:url` and
`../src/powerRecovery.js`; no runtime/UI/HTTP/SQLite/credential import. No test touched a device,
power state, network, account, relay, credential or browser.

---

## 4. Limits (honest gaps)

* **Still not wired:** no route/UI/scheduler/runtime/persistence/help/auth/account change, no
  `app.js`/`v3client` edit, no `index.js` re-export. The pure model is importable directly only.
* **Synthetic / fixture-tested only:** all facts, observations, clocks and evidence are injected;
  no real Intel / M5 Pro / Mac mini hardware, battery, thermal, power, relay, network or account
  was observed or changed. No real power action occurred (`executed:false`, `probesPerformed:false`).
* **No hardware evidence:** all 70 matrix rows remain `untested` with null timings/data-loss;
  synthetic fixtures and these unit tests never promote real hardware.
* **Clock is caller-supplied:** the model never reads the ambient clock; missing `now` is
  fail-closed (`untested`), not a default. Callers must inject a trustworthy UTC value.
* **Adverse-evidence policy is conservative:** any matching failed test blocks the model/row until
  a policy change (no newer explicit pass can override within this model). That is intentional.
* **Not a release GO / not merged / not pushed:** lead remains the integrator.
