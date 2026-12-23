# V7.1 P0-07 — Execution Readiness defect fixes (SW-401)

**Status:** BUILT · FIXTURE_TESTED (real-OS `statfs` boundary with a deterministic injected `v7Now` clock for F1)
**Task:** SW-401 / P0-07 · **Branch:** `swarm/v7-p007-readiness-defect-fixes` · **Base:** `374c4be`
**Worktree:** `.worktrees/worker-401-readiness-fixes` · **As of:** 2026-12-23 (Asia/Dubai)

**Directive anchors read:** w373 independent validation `docs/implementation/workstreams/v7-p007-readiness-independent.md` §3 F1–F5 / §4.1–4.3 and its evidence JSON; w391 collector handoff `docs/implementation/workstreams/v7-p007-live-host-facts-cache.md` §3/§5; `apps/local-runtime/src/app.js` readiness collectors/routes and `v7LiveHostFacts`; `apps/local-runtime/src/v7Runtime.js` (`resolveFacts`, `evaluateHardware`); `apps/local-runtime/src/readinessRuntime.js`; `apps/local-runtime/src/liveHostFactsCache.js`; `apps/local-runtime/src/hostResourceFacts.js`; `packages/shall-product/src/executionReadiness.js`.

## 1. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified** — wires `createLiveHostFactsCache` (TTL 5000, `v7NowFn`, inner `createHostResourceFacts` TTL 0) as the real `v7LiveHostFacts` function; readiness accepts only a FRESH snapshot and uses its real `observedAt`; `/v7/hardware` (GET, POST evaluate, POST profile) exposes `hostObservedAt` + `hostFacts`; budget readiness flag requires a real limit count from the active authority; readiness runtime receives the stricter app policy; moved two pure helpers out to keep `app.js` under its `< 16277` line gate (**16272 → 16240 lines**). |
| `apps/local-runtime/src/v7ReadinessWiring.js` | **NEW** — pure app-side readiness helpers: `createV7ReadinessPolicy` (egress required), `v7HostReadinessObservation` (fresh-snapshot gate + real `observedAt`), `v7AnnotateHardwareReport`, `v7BudgetReadinessFlag` / `readV7BudgetLimitState` / `countUnifiedBudgetLimits`, and the two helpers moved out of `app.js` (`v7ReadinessBackupObservation`, `readinessIso`). No clock/fs/env/network/DB access. |
| `apps/local-runtime/src/readinessRuntime.js` | **modified** — optional `policy` option forwarded to `evaluateExecutionReadiness` / `recheckExecutionReadiness`; per-flag `blockers` / `evidence` pass-through into `effectiveConfig.values`. Existing flags without those fields are unchanged. |
| `packages/shall-product/src/executionReadiness.js` | **modified** — `evaluateFlag` accepts optional `blockers` + `evidence` on an effective-config flag entry: a trusted flag can only be made non-Enabled (never the reverse), is reported `Disabled`/`Unknown` with the blocker reason + remedy, `effectiveValue: false`, and the blocker/evidence in the check evidence. Code-default sources still cannot become effective. |
| `apps/local-runtime/test/v7-p007-readiness-fixes.test.js` | **NEW** — 7 tests (3 pure wiring/evaluator, 4 createApp end-to-end) for F1/F2/F3. |
| `apps/local-runtime/test/v7-p007-readiness-independent.test.js` | **modified** — stale w373 defect probes now assert the FIXED behaviour: F1 (real TTL refresh, true age, fail closed), F2 (zero-limit gate is a Disabled blocker; adding a real limit updates the evidence to Enabled), F3 (egress required for unattended), baseline `observedAt`/egress-required assertions. |
| `apps/local-runtime/test/v7-p007-readiness-runtime.test.js` | **modified** — 3 stale assertions adjusted (egress `requiredForUnattended: true`; budget gate ON + zero limits is Disabled; owner-only endpoint's budget check is Disabled without a limit). |
| `apps/local-runtime/test/v7-p012-qualification-runtime-independent.test.js` | **modified** — stale readiness assumptions: body-injection test compares against the server's actual `unattendedAllowed` (now false without egress + limit); the two genuinely unattended windows (8h, 14d) now enable egress enforcement and create a real budget limit before capture. |
| `apps/local-runtime/test/v7-p012-qualification-runtime.test.js` | **modified** — stale readiness assertions: the supervised 30m test now expects `unattendedAllowed: false` (it only needs `supervisedReady`); the unattended 14d test enables egress + a real budget limit. |

No UI, `v3-client`, model, help, migrations, settings, packages manifest, lockfile or other source edits. F4/F5 untouched (see §5).

## 2. F1 HIGH — live host facts were a frozen boot snapshot

**Root cause (w373):** `app.js` built `v7LiveHostFacts` once with an IIFE (`sampleResources()` + `createHostResourceFacts()` stored as a plain object). The 5 s TTL never applied; readiness stamped the old values with `observedAt: nowIso`, `ageMs: 0`, `stale: false`.

**Fix:**
- `v7BaseHostFacts = createHostResourceFacts({ ttlMs: 0, now: v7NowFn })` (inner cache disabled so the outer 5 s TTL owns refresh and the clock is injected).
- `v7HostFactsCache = createLiveHostFactsCache({ now: v7NowFn, ttlMs: LIVE_HOST_FACTS_DEFAULT_TTL_MS, probe })`; `probe` composes `sampleResources({ now: v7NowFn })`, the host probe and the CPU model/os identity exactly as before.
- `v7LiveHostFacts` is still a **function** (`v7CachedHostFacts`) so `createV7Runtime.resolveFacts()` calls it on every `evaluateHardware()`; it stores the last snapshot and returns `snapshot.facts` only when `snapshot.fresh === true`, otherwise `{}`.
- The existing `v7HostResourceFacts` function seam is preserved: when supplied it is used directly and the cached path (and the snapshot gate) is not used.
- Readiness: `v7HostReadinessObservation({ report, snapshot, fallbackObservedAt })` accepts the cached snapshot only when `snapshot.fresh === true`; it passes `snapshot.observedAt` to `hostObservationFromHardwareReport`. A stale/unknown snapshot (e.g. failed refresh) yields **no host observation** → `fail('host', error)` → `hostPressure` Unknown (never Enabled). For the injected test seam the previous `fallbackObservedAt: nowIso` behaviour is kept.
- `/api/v1/v7/hardware` (GET), `/api/v1/v7/hardware/evaluate` and `/api/v1/v7/hardware/profile` responses now carry `hostObservedAt` (the real sample time) and `hostFacts: { observedAt, ageMs, fresh, stale, status, error }` via `v7AnnotateHardwareReport`. `evaluatedAt` remains the evaluation time; it is never substituted for the sample time.
- Probe errors never become fresh observations: the collector marks a failed refresh stale/unknown with the last real `observedAt`; the wiring refuses any non-fresh snapshot. Telemetry that is present but incomplete after a failed read (e.g. `statfs` throws) still drives the report to `factsComplete:false` / `failSafe.active:true` → `hostPressure` Unknown `host_telemetry_incomplete` with a remedy.

**Acceptance evidence (new test):** after `v7Now` crosses 5000 ms, `GET /v7/hardware` shows the changed `statfs` bytes and a new `hostObservedAt`; 1000 ms later — still inside the TTL — readiness reports the same values with `observedAt = sample time`, `observedAt ≠ evaluatedAt`, `ageMs = 1000`, `stale:false`; past the TTL it re-samples again; a throwing `fs.statfsSync` yields `Unknown host_telemetry_incomplete`; a later successful probe recovers. The updated w373 F1 test asserts the same fixed behaviour (plus recovery).

## 3. F2 MEDIUM — budget readiness was flag-only

**Root cause (w373):** `SHALL_V7_BUDGET_ENFORCEMENT=Enabled` with zero configured budget limits still rendered the budget check Enabled and allowed `unattendedAllowed:true`; adding an owner limit changed nothing in readiness evidence.

**Fix:**
- On every readiness evaluation the app reads the configured-limit count from the **active** budget authority: unified (`v7Spending.listBudgets()`, counting budgets that request/effective a real cap field: `maxChargeMinor`, `dailyMinor`/`monthlyMinor`, `dailyTokens`/`monthlyTokens`, `dailyTimeMs`/`monthlyTimeMs`; a bare path node is not a limit) or legacy (`v7Runtime.budget.limits().limits.length`). Unreadable authority → `limitCount:null` → fails closed as `Unknown budget_limit_unverified`.
- `v7BudgetReadinessFlag` sets the flag's effective `value` to `gateOn && limitCount > 0`. With the gate ON and zero limits it adds a blocker `budget_limit_missing` (status `Disabled`, reason + remedy) and evidence `{ gateEnabled:true, limitCount:0, limitSource }`; the pure evaluator reports the check `Disabled`, `effectiveValue:false`, `reasonCode:'budget_limit_missing'`, non-null remedy, `evidence.limitCount`. The raw gate truth is still shown (`evidence.observedValue:true`, provenance `flagValue`).
- `readinessRuntime.buildReadinessEffectiveConfig` now passes per-flag `blockers` and `evidence` into `effectiveConfig.values`; `executionReadiness.evaluateFlag` evaluates them only after the trusted-source check (so a code-default source can never use them to look effective) and before the boolean branches.
- Because the limit count is re-read on every collect, an owner `POST /api/v1/v7/budget/limits` (legacy or translated into unified) turns the check Enabled and updates the evidence (`limitCount 0 → 1`) with no restart. Unified spending with no budgets is treated the same way (`limitSource:'unified'`).

**Limits:** the fix proves a configured cap exists; it does not re-scope applicability to the specific prompt/project, currency conversion or whether the budget is already exhausted (those are budget-ledger/runtime concerns). A cap of `0` still counts as a (block-all) configured limit because it is an explicit finite cap. Legacy legacy-unmigrated limits with unified ON are still governed by the existing fail-closed guard (unchanged).

## 4. F3 MEDIUM — egress was optional for unattended readiness

**Root cause (w373):** the pure default `requiredForUnattended` omits `SHALL_V7_EGRESS_ENFORCEMENT` for callers that cannot egress, and `app.js` passed no policy; with the required flags ON and egress Disabled, `unattendedAllowed` was true.

**Fix:** this runtime can egress, so the app passes `createV7ReadinessPolicy()` = `{ requiredForUnattended: [...EXECUTION_READINESS_DEFAULT_REQUIRED, 'SHALL_V7_EGRESS_ENFORCEMENT'] }` into `createExecutionReadinessRuntime({ policy })`. `readinessRuntime` forwards `policy` on both fresh evaluation and recheck. Egress is now `requiredForUnattended:true`, no longer appears in `overall.optional`, and `unattendedAllowed` is false while egress is Disabled; enabling egress via the flag/owner-persisted state makes the required check Enabled. `supervisedReady` is unchanged. The pure evaluator default list is unchanged for other callers.

## 5. Not addressed (explicit limits)

- **F4 (LOW) — readiness history persistence: NOT done** (was optional in the brief). History is still the single in-memory previous snapshot per app: restart resets `checkNumber` to 1 and first `recheck` is `null`; no readiness table/key is persisted. Existing w373 assertions on that limit still hold.
- **F5 (INFO) — GET readiness still persists `v7.runtime.state.v1` hardware evaluation hysteresis** via `evaluateHardware()`. Unchanged (pre-existing read side effect).
- Host-facts cache is in-process memory only; TTL is per instance and resets on restart. Single-flight/sample semantics are the w391 collector's (unchanged).
- The readiness host fields still rely on the evaluator's generic 5-minute observation limit after the 5 s cache freshness gate: freshness is enforced twice (the cache gate is stricter for real facts).
- No exported `observedAt` field on the internal v7Runtime report itself: the API annotation is added by the app's response wrapper; direct `v7Runtime.evaluateHardware()` callers (not the HTTP API/readiness) do not get `hostObservedAt`.
- Only one macOS host, with `node:fs.statfsSync` as the controlled boundary and an injected clock for deterministic TTL; other facts stayed live OS. Budget/egress scenarios except the real `statfs` F1 test use the labelled healthy synthetic host fixture.

## 6. Tests

### 6.1 New `apps/local-runtime/test/v7-p007-readiness-fixes.test.js` (7 tests)

1. **Wiring helpers / F1** — fresh snapshot yields host evidence with real `observedAt`/source; stale + unknown snapshots yield none (fail closed); injected seam keeps `fallbackObservedAt`; `/hardware` annotation carries `hostObservedAt`/`hostFacts` and never mutates the report; app policy requires egress plus the nine defaults.
2. **F2 helpers** — gate OFF ordinary false; gate ON + 0 limits → `budget_limit_missing` blocker with limitCount 0 evidence; limit > 0 → value true/evidence count; unreadable → `Unknown budget_limit_unverified`; unified capped-budget counting; legacy/unified limit-state reads.
3. **F2 evaluator** — trusted flag + blockers is Disabled/effectiveValue false with blocker reason/remedy/evidence; untrusted source + blockers still Unknown `flag_source_not_effective`; same entry without blockers is Enabled.
4. **F1 end-to-end** — real host facts path with patched `statfs` + `v7Now`: readiness/hardware refresh after TTL, truth age (1000 ms), true `observedAt ≠ evaluatedAt`, fail-safe Unknown on statfs failure.
5. **F2 legacy end-to-end** — flag ON + zero limits is a Disabled blocker and unattended blocker; owner `POST /v7/budget/limits` 201 → budget check Enabled, limitCount 1, blocker clears.
6. **F2 unified end-to-end** — `v7UnifiedSpending:true` + zero budgets is Disabled (`limitSource:'unified'`); translated owner limit → Enabled with count 1.
7. **F3 end-to-end** — egress Disabled: required for unattended, in policy, in unattended blockers, not optional; egress Enabled: check Enabled, not a blocker.

### 6.2 Regression updates (stale defect probes only)

- `v7-p007-readiness-independent.test.js`: F1 test rewritten for fixed TTL/age/failure semantics; F2 healthy-fixture scenario now asserts the zero-limit Disabled blocker and Enabled after the real limit (no longer "unchanged evidence"); F3 scenario asserts egress is required and blocks unattended; baseline assertions for true `observedAt`/`ageMs` and egress required.
- `v7-p007-readiness-runtime.test.js`: egress `requiredForUnattended:true`; the unified-spending "all flags Enabled" test now skips budget for the Enabled loop and asserts its Disabled blocker/evidence; owner-only endpoint budget is Disabled without a limit.
- `v7-p012-qualification-runtime-independent.test.js` and `v7-p012-qualification-runtime.test.js`: only places that relied on the old readiness semantics — supervised 30m tests no longer require `unattendedAllowed:true`; the real unattended windows (8h, 14d) now enable egress and create a real budget limit before capturing readiness (the correct way to be unattended-ready under the fixed policy).

### 6.3 Verification commands (run in the worktree, final tree)

```bash
node --test apps/local-runtime/test/v7-p007-readiness-fixes.test.js
node --test apps/local-runtime/test/v7-p007-readiness-independent.test.js \
  apps/local-runtime/test/v7-p007-readiness-runtime.test.js \
  apps/local-runtime/test/v7-p007-live-host-facts-cache.test.js \
  apps/local-runtime/test/v7-p007-readiness-live-e2e.test.js \
  packages/shall-product/test/executionReadiness.test.js
node --test apps/local-runtime/test/v7-p002-mission-extraction.test.js
npm test --workspace @shall/local-runtime
npm test
npm run secret-scan
```

## 7. Verification results

| Command | Result |
|---|---|
| new `v7-p007-readiness-fixes.test.js` | **7 tests / 7 pass / 0 fail / 0 skipped** |
| readiness-related set (new fixes + w373 independent + runtime + w391 cache + live-e2e + pure evaluator) | **60 tests / 58 pass / 0 fail / 2 skipped** (the two opt-in live-UI/browser tests) |
| pure evaluator `packages/shall-product/test/executionReadiness.test.js` | **13 / 13 pass** |
| `npm test --workspace @shall/local-runtime` | **1939 tests / 1878 pass / 0 fail / 61 skipped**, exit 0 |
| `npm test` (all 26 workspace blocks) | **exit 0**, **3972 tests / 3909 pass / 0 fail / 63 skipped** |
| `npm run secret-scan` (after staging the scoped files) | `secret scan passed: 1723 tracked text files, 0 findings (current tree only)` |
| app.js line gate | **16240 lines** (`< 16277`; `v7-p002-mission-extraction.test.js` 7/7 pass) |

The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not part of this change. All qualification files (`v7-p012-qualification-runtime*.test.js`, fixes, UI) pass in the full run after the stale-readiness test updates listed in §6.2.
