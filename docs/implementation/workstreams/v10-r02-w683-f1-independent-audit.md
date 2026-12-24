# V10 R02 — W683-F1 independent audit of w691's fail-closed proactive scanner boot

> **Status:** `PASS_WITH_FINDINGS` — the w691 boot-predicate fix is independently reproduced and
> behaves as declared for all five boot cases plus the owner POST enable/disable path. **One
> Medium finding (`W692-F1`)**: `app.js` bytes/SHA-256 changed, and seven existing "current
> fingerprint" test files still pin the old `bcfa2169… / 1003917 B` value — **10 existing tests
> fail** until those current pins are refreshed. No product-code, security or doc-truthfulness
> defect was found in the audited slice. **W581-F4 remains OPEN**; **W581-F2/F3 boundary
> unchanged**. **AI independent audit — NOT R02/C4 acceptance or qualification; NOT a release
> GO.**
>
> **Task:** `R02-W683-F1-PROACTIVE-AUDIT` · **Worker:** `w692-proactive-audit`
> **Subject (read-only):** `f8b8248710e18b3537cb6e81a5a53ba475f853c3` — w691
> `fix(runtime): fail closed proactive scanner boot for absent settings (W683-F1)`
> **Base:** `0513f919f1e58dea0c9bc4e582ad439618583466` · **Branch:**
> `swarm/proactive-restore-audit` · **Worktree:** `.worktrees/worker-692-proactive-audit`
> **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Local-first steer:** local-only; no push/PR/merge/remote/fetch/gh; zero spend; no credentials,
> Keychain/SecureStore, live data, devices, network, deploy or browser. Synthetic temp SQLite
> fixtures only. This audit added only its new independent test and this document; no existing
> test, source, doc, pin or ledger was edited by this audit.

## 1. Verdict and finding

**Verdict: `PASS_WITH_FINDINGS`.** The fix is a one-line, fail-closed boot predicate that removes
the absent-row `interval>0` fallback without changing the restore hardening rule, row counts,
invariants, evidence tables, `restoreDrill`, or the owner route. All declared behaviour and the
route's existing security fences were independently reproduced in a new 6-test file. The sole
finding is an existing-test pin regression caused by changing `app.js` bytes.

| Issue | Severity | Introduced by w691? | Finding | Recommendation |
|---|---|---|---|---|
| `W692-F1` | **Medium** — existing test-suite regression (no runtime/security impact) | **Yes** (by editing `app.js`) | `app.js` changed from `bcfa21697721e42b9d0e3e816f2d14371d85460c646019494ed539d1f1b56d51` / 1,003,917 B to `a89be03e3380dbea66401cbfe78dbf2fb62ad80286dba4e509a6ef1d3dd53f00` / 1,004,096 B. Seven existing tests directly compare the **live** `app.js` bytes/SHA-256 against the old current pin, so they now fail: `v7-help-pwr-v144.test.js` (2), `v10-help-pwr-v145-independent.test.js` (2), `v7-p010-release-runtime-build-observation-validation.test.js` (1), `v7-p108-project-graph-route-wired-validation.test.js` (2), `v10-r05-watchdog-quota-validation.test.js` (1), `v10-r05-additional-fault-evidence.test.js` (1), `v10-r05-evidence-chain-validation.test.js` (1). Running those 7 files: **104 tests · 94 pass · 10 fail**. Each failure is an app.js bytes/SHA-256 pin assertion; the line-count (16284), line-specific and policy assertions otherwise pass. | Refresh the current app.js pin (and its evidence JSON fingerprints) to `a89be03e… / 1,004,096 B` in those 7 pin files **before integration**, under the owning/integration scope — same practice as prior app.js changes (w620/w627). Do not weaken the assertions. The focused slices mandated for w691 do not include these pin files, so the worker did not see this. Until refreshed, the repo test suite is red on this branch even though the fix itself is correct. |

Not findings (verified true):

- The **deliberate fresh/rowless behaviour change** (now disabled until explicit owner opt-in) is
  stated explicitly in the w691 doc and in `v10-r02-w581-f4-remaining.md` §1.2/§2.0, so it is not
  a hidden regression.
- `W581-F4` is **not** claimed closed anywhere in the changed docs; the high-findings ledger
  `| W581-F4 | Low | **OPEN** |` row is untouched and the worker docs still say "W581-F4 is NOT
  closed". `W581-F2` (unkeyed seals) and `W581-F3` boundaries are untouched.
- The w691 handoff says "not independently audited" — true at the audited commit; this audit
  supersedes that phrase for its own scope. No doc edit is required for correctness.

## 2. Subject diff reviewed

`git diff --name-status 0513f919..f8b82487` — 7 files, +452/−66:

| File | Change | Audit read |
|---|---|---|
| `apps/local-runtime/src/app.js` | exactly one line (969): `const proactiveScheduleInitiallyEnabled = Boolean(savedProactiveSchedule?.enabled);` + inline comment. Lines 16284 before and after (1-line in, 1-line out). | **The fix.** No other app.js line changed. |
| `apps/local-runtime/src/isolatedRestoreService.js` | comments + the `proactive_scan_settings` rule `description` + `schemaNotes.proactiveScanSettings` text only. The `sql` string is still exactly `UPDATE proactive_scan_settings SET enabled = 0, updated_at = ? WHERE enabled <> 0`; the invariant is still `SELECT COUNT(*) AS c FROM proactive_scan_settings WHERE enabled <> 0`; the rule occurs once and there is no `INSERT INTO proactive_scan_settings` in the service. | **Wording only, SQL unchanged.** |
| `apps/local-runtime/test/v10-r02-w581-f4-remaining-hardening.test.js` | the old F1-residual test now asserts the new predicate; no assertion weakened (still checks restore inserts no row, report `changedCount=0`, target 0 rows). | Expected update; passes (2/2). |
| `apps/local-runtime/test/v10-r02-w683-f1-proactive-restore-failsafe.test.js` | new 3-test focused boot test. | Passes (3/3). |
| `docs/implementation/workstreams/v10-r02-w581-f4-remaining.md` | F1 follow-up wording in table, §2.0, files, verification, limits. | Matches source and tests. |
| `docs/implementation/workstreams/v10-r02-w581-f4-remain-independent-audit.md` | post-audit note only; original verdict/findings unchanged. | Wording ok. |
| `docs/implementation/workstreams/v10-r02-w683-f1-proactive-restore-failsafe.md` | new handoff. | Claims verified below. |

**Not modified in the diff:** `packages/shall-product/src/restoreDrill.js`, migrations
(`0044_proactive_scan_controls.sql` included), the 26-table hardening registry
(`ISOLATED_RESTORE_HARDENING_TABLES.length === 26`), dependencies, pins, ledger,
`CURRENT_CHECKPOINT.md`, README/R01/Help/UX, historical evidence JSON. `git diff --check` clean.

## 3. Independent reproduction (new test)

New test: `apps/local-runtime/test/v10-r02-w683-f1-independent-audit.test.js` (6 tests). It builds
its own independent temp restore fixture (backup → restoreFullDatabaseBackup → real `createApp`),
does not import/extend the worker test, and uses the real in-process Hono `app.request` (no
server/listener, no network).

| Test | What it independently reproduced | Result |
|---|---|---|
| 1 — restored absent row | Source has no `proactive_scan_settings` row → restore report `present=true`, `changedCount=0`, `changedRows=[]`; target still 0 rows; `tablesInPolicy=26`. Boot with `SHALL_PROACTIVE_SCAN_MS=45000` (app default parameter, no explicit option): scheduler exists, `status().enabled=false`, `intervalMs=45000`, **`timer===null`**, no row inserted by boot, `proactive_scan_runs=0`; `GET /api/v1/intelligence/scan/status` → 200 `{enabled:false,intervalMs:45000}`. `POST .../scan/schedule {enabled:true,intervalMs:60000}` → 200, `enabled:true`, timer non-null, DB row `enabled=1, interval_ms=60000`. `POST {enabled:false}` → 200, `enabled:false`, timer null, DB row `enabled=0, interval_ms=60000`. Reboot with env 45000 → still disabled, interval 60000 (saved row wins). | PASS |
| 2 — restored present `enabled=1` | Source row `enabled=1, interval_ms=60000` → hardening `changedCount=1`, `changedRows=['default']`, target keeps exactly 1 row with `enabled=0`, `interval_ms=60000`, `updated_at=2026-12-24T12:00:00.000Z` (restore time). Engine and `restoreDrill` registries both 26 and set-equal, both include `proactive_scan_settings`. Boot with env 45000 → saved interval 60000, `enabled=false`, timer null; HTTP status 200 disabled. Explicit POST enable → 200/timer/row enabled=1, interval kept 60000. | PASS |
| 3 — un-restored saved and rowless fresh | Rowless fresh + env 45000 → disabled, timer null, 0 rows, status 200 disabled/45000. Saved un-restored `enabled=1, interval_ms=45000` + env 300000 → **enabled, timer non-null, interval 45000** (saved row wins over env); same with explicit `proactiveScanIntervalMs:0` → still enabled at 45000. Saved `enabled=0` → disabled, timer null, interval 45000. Rowless + option 0 → no scheduler object; `GET status` 200 generic disabled; `POST schedule` → 400 `proactive scheduler is disabled`, no row persisted. | PASS |
| 4 — schedule route fences | On a disabled rowless runtime: `host: evil.example` → 403 host not allowed; unsafe `origin` → 403 origin not allowed; `sec-fetch-site: cross-site` → 403 cross-site refused; `x-shall-owner`/`x-shall-role` → 400 `principal/self-asserted-identity`; invalid intervals `49`, `50.5`, `86400001`, `'not-a-number'` → 400 range message. After **each** rejection: scheduler still disabled, timer null, 0 settings rows, 0 scan runs. Then `SHALL_API_TOKEN`: no/wrong bearer → 401 (status read too), correct bearer → 200 enable starts timer and persists `enabled=1`; correct bearer disable → 200 timer null, `enabled=0`. | PASS |
| 5 — configured-auth gate | Synthetic in-process `SHALL_GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI` only flip the existing auth gate (no sign-in route called, no network). `/api/v1/auth/status` confirms `configured:true`. Unsigned `GET scan/status` → **401 `auth/not-signed-in`**; unsigned `POST scan/schedule {enabled:true}` → **401**, timer null, 0 rows, 0 scan runs. Self-asserted header still 400 before the gate. Static check: route is not in the auth public-path allow-list, and the gate still ends with the instance-owner-only default deny. | PASS |
| 6 — docs/pins truthfulness | `app.js` is still 16284 lines, has the new predicate, the old `saved ? enabled : interval>0` fallback and any `Number(effectiveProactiveInterval) > 0` enable predicate are gone from the boot variable. Hardening SQL/invariant/no-INSERT asserted from source. `restoreDrill.js` has no boot-predicate logic. New/updated docs say "W581-F4 is NOT closed", state the deliberate fresh/rowless change, and do not claim closure; ledger `W581-F4` row is still `**OPEN**`. | PASS |

The full new audit test: `node --test test/v10-r02-w683-f1-independent-audit.test.js` → **6 tests · 6 pass · 0 fail**.

## 4. Verification commands

All local, keychain-free, synthetic temp fixtures; run from `apps/local-runtime` unless noted.

| Command | Result |
|---|---|
| `node --test test/v10-r02-w683-f1-independent-audit.test.js` (new audit) | **6 tests · 6 pass · 0 fail** |
| `node --test test/v10-r02-w683-f1-proactive-restore-failsafe.test.js test/v10-r02-w581-f4-remaining-hardening.test.js test/v10-r02-w581-f4-remain-independent-audit.test.js test/v10-r02-w581-f4-independent-audit.test.js` | **9 tests · 9 pass · 0 fail** |
| all non-browser `test/v10-r02-*.test.js` (36 files incl. this audit; excludes the 3 browser/account-RTL opt-in files) | **179 tests · 176 pass · 3 skipped (opt-in env-gated) · 0 fail** (w691 reported 173 before this audit's 6 tests) |
| `node --test test/v5-product-api.test.js test/v5-proactive-os-notify.test.js test/v5-proactive-webhook-api.test.js test/v66-schedules.test.js test/v7-schedule-executor.test.js test/v7-schedules-defect-fixes.test.js test/v7-schedules-executor-independent.test.js test/v7-schedules-ui.test.js ../../packages/shall-product/test/proactive.test.js` | **79 tests · 79 pass · 0 fail** |
| `node --test ../../packages/shall-product/test/restoreDrill.test.js` | **42 tests · 42 pass · 0 fail** |
| app.js current-pin tests: `v7-help-pwr-v144.test.js v10-help-pwr-v145-independent.test.js v7-p010-release-runtime-build-observation-validation.test.js v7-p108-project-graph-route-wired-validation.test.js v10-r05-watchdog-quota-validation.test.js` | **70 tests · 62 pass · 8 fail** (all 8 old app.js byte/SHA pins — finding W692-F1) |
| app.js current-pin tests: `v10-r05-additional-fault-evidence.test.js v10-r05-evidence-chain-validation.test.js v10-r05-strict-nine-scenario-validation.test.js v10-r05-strict-unified-report-independent-validation.test.js` | **34 tests · 32 pass · 2 fail** (both old app.js byte/SHA pins — finding W692-F1) |
| `git diff --check 0513f919..HEAD` | clean |
| `git diff --name-status 0513f919..HEAD` | 7 subject files, none is `restoreDrill.js` or a migration |
| `node scripts/secret-scan.mjs` (repo root) | **passed: 2425 tracked text files, 0 findings** (current tree; includes the two new audit files) |

Finding evidence (exact observed values):

- current `app.js`: **1004096 bytes**, SHA-256 `a89be03e3380dbea66401cbfe78dbf2fb62ad80286dba4e509a6ef1d3dd53f00`;
- old current pin expected by tests/evidence: **1003917 bytes**, SHA-256
  `bcfa21697721e42b9d0e3e816f2d14371d85460c646019494ed539d1f1b56d51`.

Failing test names (file:line of the first failing assertion):

1. `v10-help-pwr-v145-independent.test.js:235` — AUDIT-01 source identity…
2. `v10-help-pwr-v145-independent.test.js:557` — AUDIT-10 evidence JSON pins the same identity…
3. `v10-r05-watchdog-quota-validation.test.js:757` — evidence JSON: fingerprints… match the live tree
4. `v7-help-pwr-v144.test.js:110` — current v3-client identity after W678Final… app.js unchanged
5. `v7-help-pwr-v144.test.js:362` — evidence binds the v1.4.6 identity…
6. `v7-p010-release-runtime-build-observation-validation.test.js:1037` — W554 static scope… app.js bytes are the SW-627 current pin 1003917
7. `v7-p108-project-graph-route-wired-validation.test.js:1791` — W543 wiring guard… base source digest changed
8. `v7-p108-project-graph-route-wired-validation.test.js:1891` — final… base source digest changed after the run
9. `v10-r05-additional-fault-evidence.test.js:1084` — evidence JSON validates… fingerprint bytes mismatch
10. `v10-r05-evidence-chain-validation.test.js:363` — every referenced file exists and all 48 current fingerprints match…

## 5. Honest limits

- No full `npm test`, no browser/Chromium, no packaging, no real account/Keychain/SecureStore, no
  network, no live data, no deploy. Only the focused proactive/R02/scheduler/restoreDrill slices
  above plus the 7 app.js current-pin files were run; unrelated suites were not searched/run.
- Configured-auth gate was exercised only for the **unsigned** 401 path (plus static owner-only
  fallthrough check); no real OAuth session/non-owner session was minted. Synthetic dummy OAuth
  env values were used only to switch the gate on in-process, never sent anywhere.
- The Medium finding does not change the verdict on the boot-predicate behaviour or route
  security: the fix itself passes. It blocks a clean repo suite until the current app.js pins are
  refreshed by whoever owns those pin files; this audit did not modify them by design.
- `W581-F4` remains OPEN; this follow-up only closes the specific `W683-F1` absent-row boot path.
  It is local-only, not independently merged/accepted, not R02/C4 qualified, no GO.
