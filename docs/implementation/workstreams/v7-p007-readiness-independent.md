# V7.1 P0-07 Execution Readiness — independent validation (SW-373 / R05)

**Status:** INDEPENDENT_LIVE_OS_TESTED · FIXTURE_TESTED (labelled scenarios) — **PASS WITH OPEN FINDINGS** (no source fixes)
**Task:** SW-373 / P0-07 / R05 · **Branch:** `swarm/v7-p007-readiness-hardware-validation` · **Base:** `75e041b` · **Timeline:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-373-readiness-validation` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0, darwin arm64
**Evidence:** `reports/evidence/v7-p007-readiness-independent-2026-12-23.json` (8/8 independent tests pass; 1 HIGH, 2 MEDIUM, 1 LOW, 1 INFO open)
**Directive read:** P0-07 row of `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md`; `v7-p007-readiness.md`; `v7-p007-readiness-runtime.md`; `v7-runtime-enforcement.md`; `v7-hardware-unload.md`; the existing `v7-p007-readiness-runtime.test.js`, `v7-p007-readiness-live-e2e.test.js`, `v7-hardware-unload.test.js`, `v7-runtime-enforcement.test.js`; and the read-only source in §1.

## 1. Scope — three NEW files only, zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p007-readiness-independent.test.js` | **NEW** — 8 independent tests (7 default incl. real OS + real scheduler/tiny CPU child; 1 opt-in live Chromium V7 Controls UI via `SHALL_V7_P007_READINESS_INDEPENDENT_UI=1`). |
| `docs/implementation/workstreams/v7-p007-readiness-independent.md` | **NEW** — this handoff. |
| `reports/evidence/v7-p007-readiness-independent-2026-12-23.json` | **NEW** — machine-written observed values + verdict/findings/criteria/verification/limits. |

No edits to `app.js`, `readinessRuntime.js`, `v7Runtime.js`, `hostResourceFacts.js`, the pure evaluator/intelligence modules, UI/CSS, settings, migrations, packages, lockfile, existing tests or shared evidence. `git status` before the scoped commit showed only these three files. The full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with `git checkout --`.

Read-only reviewed: `apps/local-runtime/src/app.js` (v7 readiness collectors/routes, `v7LiveHostFacts`), `readinessRuntime.js`, `v7Runtime.js` (`evaluateHardware`, `hardwareAdmissionDecision`), `hostResourceFacts.js`, `packages/shall-product/src/executionReadiness.js`, `packages/shall-product/src/hardwareIntelligence.js`, the two readiness workstream docs, enforcement/hardware-unload docs, and the four related existing test files.

## 2. What this validation exercised

| Area | How (all temp: SQLite FILE through 67 migrations + dataDir under `os.tmpdir()`) | Result |
|---|---|---|
| Real-host baseline | `createApp` with **no** `v7HostResourceFacts` override; owner-less legacy GET `/api/v1/v7/hardware` + `/api/v1/v7/readiness` + POST recheck | PASS |
| No fabricated facts | compared the hardware report to independent Node `os`/`fs.statfsSync` values; availability arrays compared to `HARDWARE_METRICS` / `HARDWARE_REQUIRED_METRICS` / `HARDWARE_OPTIONAL_METRICS`; job classification through `classifyHardwareJob` | PASS |
| Loopback IdP owner/non-owner | real provider (`startLoopbackTestIdentityProvider`, 127.0.0.1) + verified owner link + second account; real `/api/v1/auth/google/start|callback`; signed-out 401, owner 200, valid non-owner 403 for GET, POST, spoofed body and POST `/v7/hardware/profile` | PASS |
| V7 Controls HTTP environment | owner GET `/api/v1/v7/status`, `/budget`, `/hardware`, `/watchdog`, `/enforcement` + readiness all 200; hardware is the real OS report | PASS |
| V7 Controls actual UI | opt-in **real headless Chromium 161.0.8219.4** against a real loopback server, real OS host facts and real browser IdP sign-in: Settings → V7 Controls → Execution Readiness on demand → Check readiness → Re-run checks; 1440×900 + 390×844 | PASS |
| Controls disabled | healthy deterministic fixture (only here) + seeded backup + loopback owner, all six flags default OFF: 6 evidence checks Enabled, unattended `false`, reason `required_controls_disabled`, `supervisedReady:true`, 3 required flag blockers each with a remedy | PASS |
| Flags/owner config (fixture) | six createApp flags ON + armed unload stub + healthy fixture + seeded backup: all 12 checks Enabled, unattended true; owner POST hardware profile eco/balanced/performance → effective caps 1 / 2 / 3; owner POST budget limit dailyMinor=100 → 201, limitCount 0→1; owner writes persisted only in the temp DB | PASS |
| Real host hardware cap + real workload | `SHALL_V7_HARDWARE_ENFORCEMENT=1`, real scheduler concurrency 2, real host report cap 1, 3 prompts whose worker runs a **tiny real CPU-bound child** (60 ms loop, one core, timeout 3 s): maxActive 1 ≤ cap 1, all 3 completed, concurrency restored, gate cap 1 | PASS |
| Advisory vs enforced | same real host, hardware flag OFF, concurrency 2: report cap 1, two prompts ran concurrently (maxActive 2) → the report is advisory without the opt-in gate | PASS |
| Recheck + restart honesty | same app 1→2→3→4; restart same temp DB → checkNumber 1, first recheck `null`; next baseline is the post-restart snapshot; no readiness table/key persisted; env flag changed after boot not seen until restart | PASS (F4) |
| Boot-captured flags | `SHALL_V7_HARDWARE_ENFORCEMENT=1` set after createApp: still Disabled + source runtime + same capturedAt; after restart → Enabled + source env + exact detail | PASS |
| Stale real host facts probe | change only `node:fs.statfsSync` after boot, wait 5.3 s (> the documented 5 s probe TTL): fresh probe sees new disk bytes while `/v7/hardware` and `/v7/readiness` keep the boot values with `observedAt=now`, `ageMs=0`, `stale:false`; restart re-samples | **PASS (finding F1)** |

### 2.1 Live host snapshot at 2026-12-23T01:41Z (05:41 Asia/Dubai)

- Apple M5 Pro, 18 cores, 68,719,476,736 bytes memory, darwin arm64, Node v24.15.0.
- Load average 1 m **40.18** (2.23 per core), thermal **fair**, memory free **24.98 %**, disk free 171,694,047,232 bytes (17.5 % of 994,610,155,520), aggregate pressure **constrained**.
- Balanced profile max 2 → **effective hardware cap 1**; explanations included `thermal-fair`, `memory-pressure-warning`, `cpu-load-critical`, `swap-used-high`.
- Required availability: all available; optional `gpu` and `modelResidency` unavailable; `missingRequiredMetrics:[]`, `factsComplete:true`, `failSafe.active:false` → capability classification is consistent, and readiness `hostPressure` was **Degraded** (`thermal_fair`), never claimed Enabled.
- Independent checks matched: 18 cores = `os.cpus().length`; CPU model = `os.cpus()[0].model`; total memory = `os.totalmem()`; disk total = `statfs.blocks*bsize`; disk free close to an immediate statfs read.
- Defaults: six flags **Disabled**, source `runtime` (not code-default); backup Degraded + remedy with null lastBackupAt/lastVerifiedRestoreAt; auth-unconfigured identity Blocked `identity_not_configured`; unattended false (`required_controls_blocked`); 12 checks in fixed order; recheck returned `recheck.previousEvaluatedAt === evaluatedAt` and changed+unchanged = 12.

## 3. Findings (all OPEN; this validation did not fix source)

| ID | Severity | Finding | Evidence in this run |
|---|---|---|---|
| **F1** | **HIGH** | Real, non-injected host facts are sampled **once at app boot** and never refreshed. Readiness stamps the old boot values with the current `observedAt`, `ageMs:0`, `stale:false`; the hardware admission gate uses the same frozen object. | §4.1 |
| **F2** | **MEDIUM** | Budget readiness is **flag-only**: `SHALL_V7_BUDGET_ENFORCEMENT=Enabled` with **zero configured budget limits**, and healthy-fixture `unattendedAllowed:true`. Adding a real owner limit changes nothing in readiness evidence. | §4.2 |
| **F3** | **MEDIUM** | Egress enforcement is optional by default **and no runtime/createApp/owner policy override exists** to promote it to required; unattendedAllowed=true is reachable with egress enforcement Disabled. | §4.3 |
| **F4** | **LOW** | Readiness history is in-memory only (one previous snapshot per app): restart resets `checkNumber` to 1 and first recheck returns `recheck:null`; no readiness table/key persisted. | §4.4 |
| **F5** | **INFO** | Read-only readiness/hardware GETs mutate persisted hardware evaluation state (`v7.runtime.state.v1` `hardware.evaluatedAt` null → timestamp). | §4.5 |

### 4.1 F1 (HIGH) — real host facts frozen at boot, mislabelled as fresh

- Source: `apps/local-runtime/src/app.js` `v7LiveHostFacts` (around lines 6717–6735). When `v7HostResourceFacts` is absent, an IIFE calls `sampleResources()` + `createHostResourceFacts()` once and returns a **plain object**. `createV7Runtime` then `resolveFacts()` returns that object on every `evaluateHardware()`; production `server.js` calls `createApp()` with no override. The `createHostResourceFacts()` 5 s TTL never applies because the returned function is not what is stored.
- Controlled probe (only `node:fs.statfsSync` patched; all other host facts stay live): before boot fake OS answers 1,638,400,000,000 free / 3,276,800,000,000 total; after boot changed to 409,600,000,000 / 3,686,400,000,000.
  - `probeHostResourceFacts()` immediately saw the changed values.
  - After **5.3 s** (> TTL), `GET /api/v1/v7/hardware` and `GET /api/v1/v7/readiness` still returned the boot values; readiness evidence had `observedAt === evaluatedAt`, `ageMs:0`, `stale:false`, `future:false`.
  - Only a restart re-sampled and returned 409,600,000,000 / 3,686,400,000,000.
- Impact: readiness cannot detect post-start thermal/memory/load/disk pressure changes; the host freshness fields are wrong for the real path; with `SHALL_V7_HARDWARE_ENFORCEMENT=1` the claim-time cap uses the boot snapshot, so safety tightening is not immediate (wake/low-disk tests only exercise the pure evaluator with fresh inputs). Suggested fix: call the real probe **per evaluation** through a function with bounded TTL and expose its real sampledAt; never overwrite old sample time with `observedAt=now`.

### 4.2 F2 (MEDIUM) — budget Enabled is a gate flag, not a configured budget

- All-Enabled healthy-fixture scenario: before any limit, `/api/v1/v7/enforcement` showed `enabled.budget:true`, `budget.enforcementEnabled:true`, **`budget.limitCount:0`**, `/api/v1/v7/budget/limits` → `limits:[]`; readiness check `SHALL_V7_BUDGET_ENFORCEMENT` was **Enabled**, `unattendedAllowed:true`.
- Owner `POST /api/v1/v7/budget/limits {scope:'workspace', scopeId:<temp workspace>, dailyMinor:100}` → **201**; limits list length 1, `limitCount:1`; the readiness budget check evidence is identical before/after (`SHALL_V7_BUDGET_ENFORCEMENT=true from createApp`) and has no limit fields.
- `v7-runtime-enforcement.md` explicitly documents the no-config default (flag on, no applicable limit → unpriced prompts allowed). This is therefore an interpretation/coverage gap: P0-07's "global budget" readiness renders green with no ceiling. Suggested fix: surface applicable limit count/presence in the check evidence and block unattended (or clearly label "gate on — no cap configured") when none applies; alternatively rename the check to "budget gate flag".

### 4.3 F3 (MEDIUM) — egress optional and unchangeable from the runtime

- Scenario: healthy fixture + `v7HardwareEnforcement`, `v7BudgetEnforcement`, `v7WatchdogAdmissionBlock` ON + seeded backup + owner. All 6 evidence checks + 3 required flags Enabled → `unattendedAllowed:true`. `SHALL_V7_EGRESS_ENFORCEMENT` is **Disabled**, `requiredForUnattended:false`, optional list contains it. `policy.requiredForUnattended` has the 9 pure-core defaults without egress.
- `app.js` contains no `requiredForUnattended` override; no createApp option or owner route exposes one. `v7-p007-readiness.md` §2.2 says a caller that can egress must add egress to `policy.requiredForUnattended`, but this runtime never passes a policy and exposes no way to do so.
- Impact: unattended work that can make outbound requests can be marked ready with egress enforcement off; the documented mitigation is unreachable. Suggested fix: expose the policy via createApp/owner config, or default egress required for unattended; at minimum surface this in readiness.

### 4.4 F4 (LOW) — in-memory single-slot recheck history, lost on restart

- Same app with loopback owner: GET → checkNumber 1; POST recheck → 2; GET → 3; after non-owner 403s owner GET → 4 (403s never reach the runtime; non-owner profile change rejected and not persisted).
- Close DB and reopen the same temp DB/dataDir: first GET → `checkNumber:1`, `recheck:null`, new `capturedAt`; next POST → 2 with `previousEvaluatedAt` equal to the post-restart snapshot. `sqlite_master` has no readiness table; `workforce_settings` has no readiness key/value; only `v7.runtime.state.v1` (hardware state) persists.
- Also verified: owner session survived the restart; flags re-observed identically. Documented limit, but no durable audit and no pre-restart diff; GET and POST share one previous slot, so concurrent readers would overwrite each other's baseline.

### 4.5 F5 (INFO) — GET readiness has a persisted side effect

- At boot after `createApp`, `v7.runtime.state.v1` exists with `hardware.evaluatedAt:null`; after `/v7/hardware`/`/v7/readiness` reads the same row changed and `hardware.evaluatedAt` became `2026-12-23T01:41:18.987Z`. `evaluateHardware()` always persists its state; the readiness collector calls it on every GET/recheck. Readiness is therefore a view with hysteresis side effects (same pre-existing behaviour as GET `/v7/hardware`).

## 5. Control/OFF and all-Enabled evidence (healthy fixture, labelled)

- **Controls OFF, everything else green**: 6 checks Enabled (hostPressure, identity, backup, leases, permissions, stopPath), all 6 flags Disabled, `unattendedAllowed:false`, `required_controls_disabled`, `supervisedReady:true`, blockers exactly `[HARDWARE_ENFORCEMENT, BUDGET_ENFORCEMENT, WATCHDOG_ADMISSION_BLOCK]`, each with a remedy.
- **All six flags ON + armed unload stub**: all 12 checks Enabled, `unattendedAllowed:true`, `supervisedReady:true`, status Ready.
- **Owner hardware profile config** (healthy fixture): balanced → effective cap 2; eco → 1; performance → **3** because profile max 4 is limited by memory headroom 3 (per-job 4 GiB; `memoryConcurrencyCap:3`); at performance the aggregate pressure is `caution` → readiness `hostPressure` honestly **Degraded** even with all flags Enabled; back to balanced → cap 2 and hostPressure Enabled again. Readiness `hostPressure.evidence.maxConcurrency` matched the hardware report after each profile change.
- **Owner budget config**: limit 0→1 via real POST (dailyMinor 100) in the temp DB; readiness output unchanged (F2).
- **Egress OFF scenario**: required controls ON, egress Disabled → `unattendedAllowed:true` (F3).

## 6. Real scheduler + tiny real workload evidence

- `SHALL_V7_HARDWARE_ENFORCEMENT:true`, scheduler concurrency 2 / perProjectConcurrency 2, real host report cap **1** (balanced): gate `{allowed:true, cap:1, hardwareMaxConcurrency:1, configuredConcurrency:2, failSafe:false}`.
- 3 prompts; worker ran a real node child with a 60 ms busy loop (no shell, fixed argv, 3 s kill timeout, 60 ms one-core budget). Children: pids 98943/98944/98946, duration 88/89/88 ms, user CPU 77,700/78,462/78,981 µs, system CPU 7,648/8,565/7,942 µs, all exit code 0 with >3M loop ticks.
- Observed **maxActive 1 ≤ cap 1**, started 3, completed 3, all prompt rows `completed`, scheduler concurrency restored to 2 after gated ticks, enforcement gate cap 1.
- Same real host **flag OFF**, concurrency 2: report cap 1, both prompts ran concurrently → **maxActive 2 > cap 1**; hardware report is advisory until the opt-in flag. This is the "advisory vs enforced" proof; no claim that advisory is a failure of the flag-off default.

## 7. V7 Controls actual UI (opt-in live Chromium)

Command env: `SHALL_V7_P007_READINESS_INDEPENDENT_UI=1` (skips by default). Real headless Chromium **161.0.8219.4**, real loopback HTTP server, **real OS host facts** (no `v7HostResourceFacts` override), real browser loopback-IdP owner sign-in.

- Readiness is on-demand: before the click `[data-v7-readiness-check]` count is 0; the button exists.
- After `Check readiness` GET 200: 12 checks rendered; UI per-check statuses exactly equal the API response for the same live server (six flags Disabled, hostPressure Degraded, backup Degraded, identity Enabled, leases/permissions/stopPath Enabled); unattended attr `false`, supervised attr `true`.
- `Re-run checks` POST 200 → recheck present (changed 0, unchanged 12; diff rendered); no horizontal overflow at 1440×900 or 390×844; no page errors or unexpected failed HTTP responses (only the pre-existing settings 503 baseline tolerated, as in the author's live E2E). No screenshot files were written (scope is three files only).

## 8. Verification commands and results

```bash
# independent file, full (live UI included), writes the committed evidence JSON
SHALL_V7_P007_READINESS_INDEPENDENT_UI=1 \
SHALL_V7_P007_READINESS_INDEPENDENT_EVIDENCE=reports/evidence/v7-p007-readiness-independent-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v7-p007-readiness-independent.test.js
# tests 8 · pass 8 · fail 0 · skipped 0 · exit 0 (12.98 s standalone, Node v24.15.0)

# default (UI skipped): tests 8 · pass 7 · skipped 1 · fail 0
node --test apps/local-runtime/test/v7-p007-readiness-independent.test.js

npm test        # 26 workspace blocks — attempted twice, very high external machine load (load avg 40-80)
# Attempt 1: exit 1. local-runtime 1709 tests / 1646 pass / 5 fail / 58 skipped; other 25 workspace blocks passed.
#   Unrelated timing/network failures: v64-owner-migration (identity collision, ECONNRESET),
#   v65-playwright-live (30 s adapter timeout), v7-p001-integration x2 (scheduler did not become idle),
#   v7-p001-real-evidence (scheduler did not become idle). All passed in isolation immediately after:
node --test apps/local-runtime/test/v7-p001-real-evidence.test.js   # 5/5 pass
node --test apps/local-runtime/test/v7-p001-integration.test.js   # 4/4 pass
node --test apps/local-runtime/test/v64-owner-migration.test.js   # 14/14 pass
node --test apps/local-runtime/test/v65-playwright-live.test.js   # 4/4 pass
# Attempt 2: exit 1. local-runtime 1709 tests / 1649 pass / 2 fail / 58 skipped; other 25 workspace blocks passed.
#   v10-r03-synthetic-portfolio-rehearsal x2 failed only on cleanup.remainingSamePrefixEntries 1 !== 0
#   (a colliding shall-v10-r03-sw352-* temp prefix from a concurrent test process) and passed 20/20 in isolation:
node --test apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js   # 20/20 pass
# Our new file's 7 default tests passed inside both full runs (live UI opt-in skipped).

npm run secret-scan   # exit 0 after staging the 3 new files: secret scan passed: 1642 tracked text files, 0 findings
```

The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not part of this change.

## 9. Limits / explicitly NOT done

- **No fixes** to F1–F5; suggestions are proposals only and were not validated. The branch is validation-only. No source/UI/migration/dependency edits.
- **One macOS host, one heavily loaded moment** (2026-12-23T01:41Z): values are observations, not a portable hardware/performance claim. No Linux/Windows run.
- **Healthy all-Enabled / controls-OFF / budget / egress / profile scenarios are fixture-based** (synthetic host facts, seeded backup/recovery_tests rows, owner). They prove the wiring/evaluator handles supplied evidence; they do not show this machine is actually ready or a real restore exists.
- **F1 probe controls only `node:fs.statfsSync`** between probes (to make disk availability change deterministically); other facts in that runtime stay live OS. The patch is restored in `finally`.
- **No real model pulls, unloads or commands, no provider/paid API, no external network**; the unload flag is armed with an in-memory `ollamaRuntime.unloadModel` stub and zero loaded models. No real credential; the IdP client secret is a synthetic non-live marker.
- **No P0-12 wall-time qualification** (30m/2h/8h/24h/7d/14d), no elapsed-time store, no real backup restore drill, no physical phone, no Firefox/WebKit, no accessibility pass. Chromium is headless 1440×900 and 390×844 only.
- **Full suite was not green in either run under extreme external load**: attempt 1 had 5 unrelated timing/network failures and attempt 2 had 2 v10-r03 temp-prefix collision failures; all passed in isolation immediately after. We report this honestly rather than claiming a clean full-suite result.
- **Readiness trusts runtime-collected observations**; F1 shows the real-host collector is stale. The pure evaluator is unchanged and still correct for fresh inputs.
