# V7.1 P0-07 — readiness independent re-validation refresh after SW-409 (SW-430 / R05)

**Status:** BUILT · FIXTURE_TESTED — the stale F4 assertions in the SW-410 independent readiness file now expect the merged SW-409 persisted monotonic history; **7/7 tests pass**, no source edits.
**Task:** SW-430 / P0-07 / R05 · **Branch:** `swarm/v7-p007-readiness-revalidation-refresh` · **Base:** `67d9d4a3c2bb51ded01e5d3d5e8dcf3fe24b1549`
**Worktree:** `.worktrees/worker-430-readiness-reverify-refresh` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0, darwin arm64
**Evidence:** `reports/evidence/v7-p007-readiness-revalidation-refresh-2026-12-23.json`

**Read before this refresh:** w409 `docs/implementation/workstreams/v7-p007-readiness-history.md`; w410 `docs/implementation/workstreams/v7-p007-readiness-fixes-independent.md` + `reports/evidence/v7-p007-readiness-fixes-independent-2026-12-23.json`; w410 test file; w373 `docs/implementation/workstreams/v7-p007-readiness-independent.md`; w423 `docs/implementation/workstreams/v7-p007-readiness-history-independent.md` (merged on main **after** this base; read via `git show` only as cross-check — its `SW-423-F1` names the stale assertions this refresh fixes).

## 1. Scope — three files only, zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js` | **modified — F4 only** — stale pre-SW-409 in-memory history assertions/comments replaced by the persisted monotonic `checkNumber` contract; regression assertions added for "restored before any new evaluation / never resets", the single persisted `v7.readiness.history.v1` row and its bounded content-free shape. Header/comments and the test's evidence metadata updated to this refresh. **F1–F3 bodies untouched.** |
| `docs/implementation/workstreams/v7-p007-readiness-revalidation-refresh.md` | **NEW** — this handoff. |
| `reports/evidence/v7-p007-readiness-revalidation-refresh-2026-12-23.json` | **NEW** — machine-written observed values from the final 7-test run plus this run's verification summary. |

No source, UI, migration, runtime, helper, settings, package, lockfile or other existing-test edits. The task/test timeout (180 s), route helpers, fixtures and the F1–F3 test bodies are unchanged. No previous evidence file was edited; `reports/evidence/v7-p007-readiness-fixes-independent-2026-12-23.json` is left as the w410 record.

## 2. What changed in the SW-410 independent file (F4 only)

The w410 F4 test asserted the pre-SW-409 contract (`checkNumber` reset to 1 after restart, `readinessSettings === []`, "in-memory only" comments). SW-409 merged (481b2509) changes exactly those behaviours, so this refresh updates only them — it does not relax F1–F3 or any negative control.

- **Restore before any new evaluation:** after closing/reopening the SAME temp SQLite file + dataDir, F4 now first calls owner `GET /api/v1/v7/readiness/history` and asserts `corrupt:false`, `key:'v7.readiness.history.v1'`, `checkNumber:4` (= `beforeRestart.checkNumber`), `entryCount:4`, entry checkNumbers `[1,2,3,4]`, kinds `[check,recheck,check,check]`, `limit:50` and `lastRecheck.checkNumber:2`. This is the explicit **no-reset regression assertion**.
- **Monotonic sequence:** the first post-restart readiness GET is `beforeRestart.checkNumber + 1` (**4 → 5**) and the post-restart POST recheck is `restarted.checkNumber + 1` (**5 → 6**) — the stale `1` and `2` assertions are gone. The first post-restart snapshot still has `recheck:null`; the post-restart recheck's `previousEvaluatedAt` is the first post-restart GET snapshot (no pre-restart diff baseline is synthesized).
- **Persisted history exists, bounded + content-free:** `readinessTables` is still `[]`; the existence query now returns exactly `['v7.readiness.history.v1']` (not `[]`). The parsed row asserts `schema:'shall.v7.readinessHistory.state.v1'`, `checkNumber:6 === postRestart.checkNumber`, entries `[1..6]`, `entries.length <= 50`, and no `shall.executionReadiness` snapshot / `evidence` / `remedy` / `reason` / `provenance` / `sources` / `inputs` / `checks` / `policy` / `activeLeases` / `backups` fields. A final history GET returns `checkNumber:6`, `entryCount:6`, `latest.checkNumber:6`.
- **Unchanged access/negative controls:** signed-out readiness GET/POST 401 `auth/not-signed-in`; valid non-owner readiness GET 403, POST recheck with spoofed owner fields 403, POST hardware profile 403, POST egress policy 403; the next owner GET is `checkNumber:4` (403s never reached the readiness runtime) and the hardware profile stays `balanced`. F5 is still present: `v7.runtime.state.v1` `hardware.evaluatedAt` is persisted.
- **Comments/metadata:** F4 comment/title and the test header now describe the SW-409 contract; the written evidence identifies `SW-430/P0-07/R05` on this branch/base/worktree (`refreshOf` the w410 record).

Everything else in the file is byte-identical to base `67d9d4a3`: the three F1 TTL/failure/rejected-snapshot tests, both F2 legacy/unified budget tests, the F3 egress test, their fixtures and their assertions were not edited.

## 3. Observed results (this run)

| Area | Observation |
|---|---|
| F1 TTL (real host path) | PASS — inside TTL at +4999 ms: `observedAt 10:00:00Z`, `ageMs 4999` and boot disk values; at exact +5000 ms: changed OS disk values sampled, `observedAt 10:00:05Z`, `ageMs 0`; at +6200 ms: `observedAt 10:00:05Z` vs `evaluatedAt 10:00:06.200Z`, `ageMs 1200`; second sample at +10000 ms. |
| F1 telemetry failure | PASS — `hostPressure` `Unknown` / `host_telemetry_incomplete`, `failSafeActive:true`, `factsComplete:false`, disk missing; later recovery to a fresh sample. |
| F1 rejected/stale sample | PASS — `hostPressure` `Unknown` / `host_unobserved`, `observedAt:null`; hardware snapshot keeps the prior real `observedAt`, `fresh:false`, `stale:true`; later recovery. |
| F2 legacy budget | PASS — gate ON + zero limits `Disabled` / `budget_limit_missing`; owner limit `Enabled` / `unattendedAllowed:true` / overall Ready; owner DELETE → `Disabled` / `budget_limit_missing`; non-owner 403. |
| F2 unified budget | PASS — zero unified budgets `Disabled` / `budget_limit_missing` (`limitSource:'unified'`); direct owner unified budget `Enabled` / `unattendedAllowed:true` / overall Ready. |
| F3 egress required | PASS — `Disabled` egress → required, `unattendedAllowed:false`; non-owner enablement 403; owner-persisted egress → `Enabled` while still required, `unattendedAllowed:true` / overall Ready. |
| F4 persisted history + restart | **PASS (refreshed)** — restored history before evaluation: `checkNumber 4`, 4 entries `[1..4]`, lastRecheck 2; first post-restart GET **5** with `recheck:null`; post-restart POST recheck **6** with `previousEvaluatedAt` = first post-restart GET snapshot; persisted row `checkNumber 6`, 6 entries `[1..6]`, ≤50, content-free; `readinessSettings:['v7.readiness.history.v1']`, `readinessTables:[]`; session survived restart. |
| F5 INFO | Unchanged — `v7.runtime.state.v1` persists a non-null `hardware.evaluatedAt` after readiness GETs. |

Exact values are in the evidence JSON (`observed.f1HostFactsTtl`, `f1TelemetryFailure`, `f1StaleSnapshotRejection`, `f2LegacyBudget`, `f2UnifiedBudget`, `f3EgressRequired`, `f4HistoryAndAccess`).

## 4. Findings

| ID | Severity | Status | Result |
|---|---|---|---|
| F1 (w373) | HIGH | **FIXED_VERIFIED — unchanged by this refresh** | Real host path 5 s TTL boundary, true `observedAt`/`ageMs`, fail-closed partial telemetry and rejected snapshot; tests unchanged, still pass. |
| F2 (w373) | MEDIUM | **FIXED_VERIFIED — unchanged by this refresh** | Legacy + unified zero-limit → Disabled `budget_limit_missing`; real owner limit → Enabled; removal → Disabled; non-owner 403. |
| F3 (w373) | MEDIUM | **FIXED_VERIFIED — unchanged by this refresh** | Egress is required for unattended readiness; Disabled blocks; owner-persisted enablement clears the blocker while staying required; non-owner 403. |
| F4 (w373) | LOW | **FIXED_VERIFIED via SW-409 — stale test refresh complete** | w423 `SW-423-F1` recorded the w410 file still asserting pre-SW-409 in-memory history (`5 !== 1` at the old line 1140, later stale values 6 and `readinessSettings:[]`). This refresh updates only those F4 expectations: restored `checkNumber 4`, then 5, then 6; persisted bounded content-free row; no reset; no full snapshot; non-owner controls unchanged. §2–§3. |
| F5 (w373) | INFO | **OPEN — unchanged** | GET readiness still persists `v7.runtime.state.v1` hardware evaluation state. |
| O1 / O2 (w410) | INFO | **Observation — unchanged** | Partial statfs failure is `fresh:true` by cache age while `factsComplete:false`/`failSafe` keep `hostPressure` Unknown; a fully rejected snapshot reports collection error with no error text. Not defects of this refresh. |

No source defect was found or fixed in this refresh — it is a test-only revalidation.

## 5. Verification

```bash
# refreshed independent file + NEW evidence (this run)
SHALL_V7_P007_READINESS_FIXES_INDEPENDENT_EVIDENCE=reports/evidence/v7-p007-readiness-revalidation-refresh-2026-12-23.json \
  node --test --test-reporter=spec apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js
# tests 7 · pass 7 · fail 0 · skipped 0 · exit 0 · 26,427.548 ms

npm test
npm run secret-scan
git diff --cached --check
```

| Command | Result |
|---|---|
| refreshed `v7-p007-readiness-fixes-independent.test.js` with the new evidence env | **7 tests / 7 pass / 0 fail / 0 skipped, exit 0**, ~26.4 s (Node v24.15.0, darwin arm64) |
| `npm test` | **NOT green — 26 workspace blocks, 4170 tests / 4100 pass / 2 fail / 68 skipped, exit 1** (local-runtime 2090 / 2022 pass / 2 fail / 66 skipped, 131.8 s). Both failures are pre-existing and unrelated (below); all 7 refreshed tests passed inside the suite. |
| `npm run secret-scan` | **passed: 1805 tracked text files, 0 findings (current tree only)**, exit 0 — run after staging the three files. |
| `git diff --cached --check` | clean (no whitespace errors), exit 0. |

**Full-suite failures (both pre-existing, unrelated to this test-only change):**

1. `v10-r01-real-source-manifest.test.js` — `main-generated evidence must be checked on that main branch` (actual branch `swarm/v7-p007-readiness-revalidation-refresh`, expected `main`). The committed manifest evidence was generated on main and only accepts main; w423 §3.1 records the same branch-sensitive issue. Unchanged by this refresh.
2. `v10-r05-additional-fault-evidence.test.js` — `fingerprint bytes mismatch for apps/local-runtime/src/app.js (recorded 994446 !== current 995342)`. The w417 evidence predates SW-409's app.js edit (481b2509: 995342 bytes); this refresh touched no source and no w417 file. Unchanged by this refresh.

The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` side effect; it was restored with `git checkout --` and is not in the staged diff. The suite was run with an isolated `TMPDIR`.

## 6. Limits (explicit)

- **Validation only.** No source fix, no behaviour change; the SW-409 limits documented in `v7-p007-readiness-history.md` §6 remain: unkeyed SHA-256 tamper-evidence (not a MAC), single-process read-modify-write without a cross-process lock, no full previous snapshot persisted (no cross-restart diff synthesis), no owner reset endpoint, 50-entry bound, content-free summary only, and no UI surface for history.
- **The w423 audit's G1 remains a documented gap, not re-tested here:** deleting the `v7.readiness.history.v1` row looks like a fresh history (the next check reissues 1) and restoring an older valid row can rewind numbering; only a present-but-invalid row fails closed. This refresh does not add an out-of-DB monotonic anchor.
- **F1–F3 are re-run, not newly designed:** F1 still controls only `node:fs.statfsSync` plus an injected `v7Now` clock; all other host facts are live OS values. F2/F3/F4 healthy host facts, seeded backup/recovery rows, loopback IdP users and prompt text are a clearly labelled synthetic fixture in a temp SQLite file/dataDir — not evidence that this machine is ready and not a real-credential/external-network test.
- **One host, one moment:** 2026-12-23, darwin arm64, Node v24.15.0. No Linux/Windows, no UI/browser, no real provider/unload call. F4 history is observed via direct readiness routes only (qualification server-side readiness snapshots also share the wrapped runtime, not exercised here).
- **Base only:** validated at `67d9d4a3` (which includes SW-409/481b2509). The w423 independent history audit was merged on main **after** this base; it was read via `git show` only as context, and its tests were not run here. Integration on current main is the lead's step.
