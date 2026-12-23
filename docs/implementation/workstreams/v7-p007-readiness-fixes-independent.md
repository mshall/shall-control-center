# V7.1 P0-07 — independent re-validation of the readiness fixes (SW-410 / R05)

**Status:** INDEPENDENT_LIVE_OS_TESTED · FIXTURE_TESTED (labelled scenarios) — **PASS for F1/F2/F3; F4 LOW still open; F5 INFO unchanged**
**Task:** SW-410 / P0-07 / R05 · **Branch:** `swarm/v7-p007-readiness-fixes-independent` · **Base:** `8e2b2c69` (merge of SW-401 readiness fixes)
**Worktree:** `.worktrees/worker-410-readiness-reverify` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0, darwin arm64
**Evidence:** `reports/evidence/v7-p007-readiness-fixes-independent-2026-12-23.json` (7/7 independent tests pass)
**Read before validating:** w373 `docs/implementation/workstreams/v7-p007-readiness-independent.md` §3 F1–F5 / §4.1–4.4; w401 `docs/implementation/workstreams/v7-p007-readiness-fixes.md` §2–§5 / §6; w391 `docs/implementation/workstreams/v7-p007-live-host-facts-cache.md`; `apps/local-runtime/src/app.js` readiness collectors/routes; `v7ReadinessWiring.js`; `liveHostFactsCache.js`; `hostResourceFacts.js`; `readinessRuntime.js`; `packages/shall-product/src/executionReadiness.js`.

## 1. Scope — three NEW files only, zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js` | **NEW** — 7 independent tests re-validating F1/F2/F3 and the remaining F4/F5 behaviour through real `createApp` routes, temp SQLite FILE through all migrations, temp dataDir, loopback IdP owner/non-owner and real HTTP requests. |
| `docs/implementation/workstreams/v7-p007-readiness-fixes-independent.md` | **NEW** — this handoff. |
| `reports/evidence/v7-p007-readiness-fixes-independent-2026-12-23.json` | **NEW** — machine-written observed values from the final evidence run. |

No source, UI, test-fixture, settings, migration, package or lockfile edits. No existing test or shared evidence was modified. `git status` before the scoped commit showed only these three new files. The full-suite side effect on the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (if rewritten) was restored with `git checkout --` and is not part of this change.

## 2. What this validation exercised

All scenarios used real routes (`/api/v1/v7/readiness`, `/api/v1/v7/readiness/recheck`, `/api/v1/v7/hardware`, `/api/v1/v7/hardware/profile`, `/api/v1/v7/budget/limits`, `/api/v1/v7/spending/budgets`, `/api/v1/v7/egress/*`, `/api/v1/auth/google/start|callback`, `/api/v1/v7/enforcement` as needed) against a temp SQLite FILE under `os.tmpdir()` and a temp `dataDir`.

| Area | How | Result |
|---|---|---|
| **F1 TTL** (real host path, no `v7HostResourceFacts` override) | Controlled only `node:fs.statfsSync` + injected `v7Now`; all other facts live OS. Boot sample → OS change → read at +4999 ms → read at +5000 ms (exact TTL boundary) → read at +6200 ms → second OS change at +9999/+10000 ms. | **PASS** |
| **F1 telemetry failure** | Same real path; `fs.statfsSync` throws EIO after the TTL; then restores the reader and changes the values again. | **PASS** — `hostPressure` **Unknown** `host_telemetry_incomplete` + `failSafeActive:true`/`factsComplete:false`; recovery works. |
| **F1 stale/rejected snapshot** | Synthetic clock regression while a probe runs so the cache rejects the probe's `observedAt` as future (documented non-fresh snapshot path). | **PASS** — no host observation, `observedAt:null`, no invented fresh time; hardware snapshot is `stale:true, fresh:false` with the previous real `observedAt`; later recovery. |
| **F2 legacy budget** | All six flags ON + healthy fixture + seeded backup + loopback owner/nonowner: gate ON with zero limits → owner `POST /api/v1/v7/budget/limits {dailyMinor:100}` → owner `DELETE /api/v1/v7/budget/limits/:id`. | **PASS** — Disabled `budget_limit_missing` → Enabled (`limitCount 0→1`) → Disabled again after removal; non-owner 403. |
| **F2 unified budget** | `v7UnifiedSpending:true`, zero unified budgets → owner `POST /api/v1/v7/spending/budgets` (real unified route, not the legacy translation path). | **PASS** — Disabled `budget_limit_missing` (`limitSource:'unified'`, `limitCount:0`) → Enabled (`limitCount:1`). |
| **F3 egress required** | All controls except egress ON + healthy fixture + seeded backup + real owner budget limit so egress is the sole blocker. Non-owner tries `POST /api/v1/v7/egress/policy`; owner then persists `{localOnly:true}`. | **PASS** — egress Disabled → required/unattended false (`required_controls_disabled`); non-owner 403; owner-persisted egress → Enabled, still required, `unattendedAllowed:true`, overall Ready. |
| **F4 history + access** | Loopback owner + valid non-owner; real GET/POST recheck and owner-only mutation attempts; close DB/scheduler, reopen the SAME temp DB/dataDir. | **F4 LOW remains** — in-memory history; restart resets `checkNumber 4→1`, `recheck:null`; no readiness table/key persisted; all non-owner attempts 403 and never advance history. |
| **F5 INFO** | Query `workforce_settings` after readiness GETs. | **Unchanged** — `v7.runtime.state.v1` `hardware.evaluatedAt` is persisted by GET readiness. |

### 2.1 F1 — TTL, real `observedAt`, true age, refresh

`v7Now` fixed at `2026-12-23T10:00:00Z` at boot. Only the controlled `statfs` disk facts changed: `free 1,638,400,000,000 / total 3,276,800,000,000` bytes → `free 409,600,000,000 / total 3,686,400,000,000` → later `free 368,640,000,000 / total 3,891,200,000,000`.

- Boot readiness/hardware: `observedAt = 2026-12-23T10:00:00.000Z`, `ageMs:0`, boot disk values; `hostObservedAt === hostFacts.observedAt`.
- **+4999 ms** (1 ms before TTL): still the boot disk values, readiness `observedAt = 10:00:00Z`, `ageMs:4999`, `stale:false`; hardware `hostObservedAt = 10:00:00Z`, `hostFacts.ageMs:4999`, `evaluatedAt = 10:00:04.999Z`; `hostObservedAt ≠ evaluatedAt`.
- **+5000 ms** (exact TTL boundary): readiness and hardware re-sample the changed OS values; `observedAt = 10:00:05.000Z`, `ageMs:0`, `fresh:true`, `stale:false`, `future:false`.
- **+6200 ms** (inside the next TTL): cached refreshed values; readiness `observedAt = 10:00:05.000Z`, `evaluatedAt = 10:00:06.200Z`, `ageMs:1200`; **`observedAt ≠ evaluatedAt`**; `sources.host.observedAt` matches and basis is `v7Runtime.evaluateHardware() hardware report (live host-facts cache)`; hardware `hostObservedAt = 10:00:05.000Z`, `hostFacts.ageMs:1200`, `evaluatedAt = 10:00:06.200Z`.
- **+9999 ms**: still the previous sample with `ageMs:4999`; **+10000 ms**: re-samples the second OS change (`free 368,640,000,000`, `observedAt = 10:00:10.000Z`, `ageMs:0`).
- At the boot sample and at each exact-boundary resample, `observedAt === evaluatedAt` because the sample is taken during that evaluation — the cache's `sampledAt` (from `sampleResources`) is the sample time. The discriminating evidence is the cached read at +6200 ms: `observedAt` stays 10:00:05Z while `evaluatedAt` is 10:00:06.200Z.

### 2.2 F1 — telemetry failure and stale snapshot (fail closed, no fabricated fresh)

**Partial telemetry failure** (`fs.statfsSync` throws EIO after the TTL, real host path, clock 10:05:05Z):

- readiness `hostPressure`: **status `Unknown`**, `reasonCode:'host_telemetry_incomplete'`, remedy present, `evidence.failSafeActive:true`, `factsComplete:false`, `available:true`, `missingMetrics:['disk']`, `observedAt:2026-12-23T10:05:05.000Z`, `ageMs:0`, `stale:false`.
- hardware: `factsComplete:false`, `failSafe.active:true`, `hostObservedAt = 10:05:05.000Z`, `hostFacts.fresh:true`, `ageMs:0`, `evaluatedAt = 10:05:05.000Z`.
- **Honest observation:** a statfs-only failure is a *partial* sample, not a cache-level probe throw. W401's cache accepts the new partial sample, so `hostFacts.fresh:true` (a cache-age flag) and `hostFacts.observedAt === evaluatedAt` (the resample attempt really happened at that clock). `factsComplete:false` + `failSafe.active:true` are what make readiness `Unknown`; `hostPressure` is never Enabled. This is the documented W401 semantics ("Telemetry that is present but incomplete after a failed read … hostPressure Unknown host_telemetry_incomplete"), not a regression. See observations O1 below.
- Recovery at 10:05:10Z: changed disk values again, `observedAt = 10:05:10.000Z`, `ageMs:0`, reason no longer `host_telemetry_incomplete`, status not `Unknown`.

**Rejected/stale snapshot** (synthetic: the controlled statfs read moves the injected clock backwards while an expired probe runs, so the cache reads `sampleStart=10:10:05Z` vs clock-after `10:10:04Z`):

- readiness `hostPressure`: **status `Unknown`**, `reasonCode:'host_unobserved'`, `evidence.observedAt:null` (no observedAt invented from evaluatedAt 10:10:05Z), `available:null`, no `sources.host`, `collectionErrors:[{source:'host',code:null}]`.
- hardware read while still expired: `hostObservedAt = 10:10:00.000Z` (the original real sample time), `hostFacts.observedAt = 10:10:00.000Z`, `fresh:false`, `stale:true`, `status:'stale'`, `ageMs:4000`, `error:'probe reported observedAt in the future; sample rejected'`, `evaluatedAt = 10:10:04.000Z`; **`hostObservedAt ≠ evaluatedAt`** and no fresh snapshot / no new sample time was minted.
- Recovery at 10:10:10Z: changed disk values, `observedAt = 10:10:10.000Z`, `ageMs:0`.

### 2.3 F2 — budget readiness (legacy + unified)

**Legacy** (healthy labelled fixture, all six flags ON, seeded backup, loopback owner/nonowner, budget gate `createApp` option `v7BudgetEnforcement:true`):

- Before any limit: `SHALL_V7_BUDGET_ENFORCEMENT` **Disabled**, `reasonCode:'budget_limit_missing'`, `effectiveValue:false`, `effectiveSource:'createApp'`, `evidence.gateEnabled:true`, `limitCount:0`, `limitSource:'legacy'`, blocker + remedy present; the check's `evidence.observedValue:false` (effective value), and the raw createApp gate truth is still shown as `provenance.flagValue:true`. `unattendedAllowed:false`, overall `Degraded`, budget is in `overall.unattended.blockers`; the other 11 checks are Enabled.
- Valid non-owner `POST /api/v1/v7/budget/limits` → **403** `authz/route-not-wired`; owner readiness then still has `limitCount:0`, `unattendedAllowed:false`.
- Owner `POST /api/v1/v7/budget/limits {scope:'workspace',scopeId:<temp workspace>,dailyMinor:100}` → **201**, `limitCount 0→1`; readiness budget **Enabled**, `reasonCode:null`, `effectiveValue:true`, `gateEnabled:true`, `limitCount:1`, `limitSource:'legacy'`; all 12 checks Enabled, `unattendedAllowed:true`, overall **Ready**.
- Owner `DELETE /api/v1/v7/budget/limits/:id` → 200 `removed:true`, limits 0; readiness budget returns to **Disabled** `budget_limit_missing` with `limitCount:0`, `unattendedAllowed:false` — re-read on every evaluation, no restart.

**Unified** (`v7UnifiedSpending:true`, healthy fixture, other controls/flags ON, seeded backup, loopback owner):

- Zero unified budgets: budget **Disabled**, `reasonCode:'budget_limit_missing'`, `evidence.limitSource:'unified'`, `gateEnabled:true`, `limitCount:0`, `unattendedAllowed:false`; 11 other checks Enabled.
- Owner `POST /api/v1/v7/spending/budgets` with `{path:{accountId:<owner>,workspaceId:<temp workspace>},dailyMinor:100}` → **201**; `GET /api/v1/v7/spending/budgets` → 1 budget. Readiness budget **Enabled**, `limitSource:'unified'`, `limitCount:1`, `gateEnabled:true`; all 12 checks Enabled, `unattendedAllowed:true`, overall **Ready**. This used the direct unified route (W401's test used the legacy translation path).

### 2.4 F3 — egress required for unattended; owner-persisted enablement

Setup: healthy fixture, hardware/budget/watchdog/night-shift/unload ON, seeded backup, loopback owner/nonowner, real owner budget limit → all non-egress checks Enabled; `v7EgressEnforcement` deliberately OFF.

- Before: `SHALL_V7_EGRESS_ENFORCEMENT` **Disabled**, `requiredForUnattended:true`, policy `requiredForUnattended` includes it, **not** in `overall.optional` (optional is only NIGHT_SHIFT + HARDWARE_UNLOAD), `overall.unattended.blockers:['SHALL_V7_EGRESS_ENFORCEMENT']`, `unattendedAllowed:false`, `unattendedReasonCode:'required_controls_disabled'`; egress is the sole non-Enabled check.
- Valid non-owner `POST /api/v1/v7/egress/policy {localOnly:true}` → **403** `authz/route-not-wired`; owner readiness still has egress Disabled and `unattendedAllowed:false`.
- Owner `POST /api/v1/v7/egress/policy {localOnly:true}` → **200**; `GET /api/v1/v7/egress/status` → `enabled:true`, `enforcement:'active'`, `statePresent:true`, `flagEnabled:false` (activation came from the owner-persisted `v7.egress.state.v1`, not a boot flag).
- Readiness after: egress **Enabled**, `requiredForUnattended:true` (still required), `effectiveValue:true`, `effectiveSource:'runtime'`, provenance detail `owner-persisted egress state active (runtime enforcement)`; blocker cleared, `unattendedAllowed:true`, overall **Ready**, all 12 checks Enabled.

### 2.5 F4 — history still in-memory + non-owner 403 + restart honesty

- Signed-out GET `/readiness` and POST `/readiness/recheck` → **401** `auth/not-signed-in`.
- Owner sequence: GET `checkNumber:1, recheck:null` → POST recheck `checkNumber:2, recheck.previousEvaluatedAt = first.evaluatedAt, changed+unchanged = 12` → GET `checkNumber:3, recheck:null`.
- Valid non-owner: GET readiness **403**; POST recheck with spoofed `{ownerId, isOwner:true}` **403** `authz/route-not-wired`; POST `/v7/hardware/profile {profile:'eco'}` **403**; POST `/v7/egress/policy` **403**. The next owner GET is `checkNumber:4` (403s never reached the runtime) and the hardware profile stays `balanced`.
- Restart the same temp DB/dataDir: owner session survived (`sessionSurvivedRestart:true`); first readiness **`checkNumber:1, recheck:null`**, flags identical; next recheck `checkNumber:2` with `previousEvaluatedAt = restarted.evaluatedAt` (never the pre-restart snapshot).
- Persistence: `sqlite_master` has **no** readiness table; `workforce_settings` has **no** readiness snapshot/history key or value (`readinessTables:[]`, `readinessSettings:[]`); persisted state keys are only `['v7.runtime.state.v1']`.
- **F4 LOW remains by design** (W401 explicitly did not fix it): one in-memory previous snapshot per app instance; restart loses history and the pre-restart diff. This is recorded as an open residual, not a regression.
- **F5 INFO unchanged**: after readiness GETs, `workforce_settings['v7.runtime.state.v1']` contains a non-null `hardware.evaluatedAt` (2026-12-23T03:23:19.023Z in this run) — GET readiness still has the hardware-evaluation persistence side effect.

## 3. Findings

| ID | Severity | Status | Finding / evidence |
|---|---|---|---|
| **F1** (w373) | HIGH | **FIXED — independently re-verified** | Real host path 5 s TTL, refresh at exact boundary, true `observedAt`/`ageMs`, fail-closed on partial telemetry and rejected snapshots; §2.1–2.2. |
| **F2** (w373) | MEDIUM | **FIXED — independently re-verified** | Gate ON + zero limits → Disabled `budget_limit_missing`; real owner limit → Enabled; removal → Disabled; unified route variant passes; §2.3. |
| **F3** (w373) | MEDIUM | **FIXED — independently re-verified** | Egress required for unattended in policy + check + blockers; Disabled → `unattendedAllowed:false`; owner-persisted enablement → Enabled while still required → unattended Ready; §2.4. |
| **F4** (w373) | LOW | **OPEN — remains (documented, not fixed)** | Readiness history is in-memory only: restart resets `checkNumber` to 1 and `recheck` to null; no readiness table/key is persisted. No durable audit / pre-restart diff; single previous slot shared by GET and POST. §2.5. |
| **F5** (w373) | INFO | **OPEN — unchanged** | GET readiness still persists `v7.runtime.state.v1` hardware evaluation state (`hardware.evaluatedAt` non-null after reads). §2.5. |
| **O1** | INFO (observation, not a defect) | Recorded | On a **statfs-only failure** the cache accepts a new partial sample: `hostFacts.fresh:true`, `ageMs:0`, `observedAt === evaluatedAt` (the attempt time), while `factsComplete:false` + `failSafe.active:true` keep `hostPressure` **Unknown**. `fresh` is cache age, not telemetry health. Matches W401's documented semantics/test (W401 explicitly asserted `hostFacts.fresh===true` after the statfs failure). |
| **O2** | INFO (diagnostic observation, suggestion only) | Recorded | When a whole snapshot is rejected, readiness reports `hostPressure Unknown host_unobserved` and `collectionErrors:[{source:'host',code:null}]`; the cache error message ("probe reported observedAt in the future; sample rejected") is not surfaced in the readiness payload (only in the hardware `hostFacts.error`). Safety is intact (Unknown, no host observation); this is only a diagnostic-clarity gap in a synthetic clock-regression path. |

No HIGH/MEDIUM source defect was found in the SW-401 fixes. O1/O2 do not block the P0-07 F1–F3 fixes. Any suggestion to change the error plumbing / partial-fresh label would be a future optional source change, outside this validation-only scope.

## 4. Verification

```bash
# independent file with evidence JSON (this run)
SHALL_V7_P007_READINESS_FIXES_INDEPENDENT_EVIDENCE=reports/evidence/v7-p007-readiness-fixes-independent-2026-12-23.json \
  node --test --test-reporter=spec apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js
# tests 7 · pass 7 · fail 0 · skipped 0 · exit 0 (38.3 s, Node v24.15.0)
```

The evidence JSON is written by the test file itself (`after` hook) and contains the observed values for F1 TTL/failure/stale-snapshot, F2 legacy/unified, F3 required/egress, F4 history/restart, and the negative status-attempt codes.

### 4.1 Full suite — exit 1 due to ONE unrelated owner-migration loopback flake

```bash
npm test
# 26 workspace blocks · 4020 tests · 3955 pass · 1 fail · 64 skipped · exit 1
# @shall/local-runtime: 1984 tests · 1921 pass · 1 fail · 62 skipped
```

- **All 7 SW-410 independent tests passed inside the full-suite run.**
- The only failure is the pre-existing, unrelated `apps/local-runtime/test/v64-owner-migration.test.js` test **"V6.4 owner migration: identity collision, missing/expired ticket and verifier failure fail closed"** with `TypeError: fetch failed` / `cause: Error: read ECONNRESET` (13.8 s). The same flake was observed by W373 under machine load. This new test file is not imported by that test and makes no source changes.
- Isolated reruns: first full-file rerun also hit the same ECONNRESET (`14 tests / 13 pass / 1 fail`); a targeted single-test rerun passed (`1/1`); the next full-file rerun passed **14/14**. So the failure is a loopback fetch flake, not a persistent suite regression.
- All other **25/25 workspace blocks passed** (fail 0).
- The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not part of this change. After restoration `git status --short` showed only the three new scoped files.
- **The full suite was NOT green in this run.** It is reported honestly rather than claimed as clean.

### 4.2 Secret scan + diff hygiene

```bash
npm run secret-scan
# secret scan passed: 1745 tracked text files, 0 findings (current tree only) · exit 0
git diff --cached --check
# clean
```

The scan was run after staging the three new scoped files. No whitespace errors. `git status --short` showed only the three new files staged.

## 5. Limits / explicitly NOT done

- **Validation only.** No source, UI, migration, dependency or existing-test edits; suggestions above are not implemented.
- **One macOS host, one moment** (2026-12-23, darwin arm64, Node v24.15.0). F1 facts other than `node:fs.statfsSync` stayed live OS; values are observations, not a portable hardware claim. No Linux/Windows run.
- **F1 control boundary:** only `node:fs.statfsSync` was controlled for the TTL/value changes (plus injected `v7Now` for deterministic time). The statfs failure path is partial telemetry, not a cache probe throw — the app's OS probe composition catches per-fact failures, so a full cache-level probe throw through `createApp` was not independently induced; the documented non-fresh snapshot path was exercised with the synthetic clock-regression described in §2.2.
- **F2/F3/F4 healthy host facts are a clearly synthetic fixture**, and backup/recovery rows are seeded; these scenarios prove wiring/policy/route behaviour, not that this machine is ready or that a real restore exists.
- **The stale-snapshot test is synthetic** (injected clock moved backwards by the controlled statfs throw) and is not a production timing claim. It is used only to exercise the cache's documented "reported observedAt in the future → rejected" path end-to-end.
- **No UI/browser run**, no real model pull/unload/provider/paid API, no external network; only the loopback IdP at 127.0.0.1 with synthetic test credentials. No real credential is used. No P0-12 wall-time qualification, no physical phone, no accessibility pass.
- **F4/F5 were not fixed or asked to be fixed**; they are recorded as remaining LOW/INFO with observed evidence. F4's single-slot in-memory limit (concurrent readers sharing one previous snapshot) remains.
