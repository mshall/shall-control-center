# V7.1 P0-07 — independent validation of the SW-409 durable readiness history (SW-423 / R05)

**Status:** INDEPENDENT_FIXTURE_TESTED — **9/9 new independent tests pass**; the SW-409 contract is confirmed on real `createApp` routes. **1 stale SW-410 readiness test is red at this base** (it still asserts the pre-SW-409 in-memory history behaviour) and the full suite is not green.
**Task:** SW-423 / P0-07 / R05 · **Branch:** `swarm/v7-p007-readiness-history-independent` · **Base:** `481b250918a882e9ebf861489759d2503f98bdbe`
**Worktree:** `.worktrees/worker-423-history-audit` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0, darwin arm64
**Evidence:** `reports/evidence/v7-p007-readiness-history-independent-2026-12-23.json` (machine-written by the test; 9/9 pass)

**Read before validating:** w409 `docs/implementation/workstreams/v7-p007-readiness-history.md`; w409 `apps/local-runtime/src/v7ReadinessHistory.js`, `apps/local-runtime/src/app.js` readiness wiring (§ around line 7639); w409 `apps/local-runtime/test/v7-p007-readiness-history.test.js`; w410 `docs/implementation/workstreams/v7-p007-readiness-fixes-independent.md` + `reports/evidence/v7-p007-readiness-fixes-independent-2026-12-23.json`; w373 `docs/implementation/workstreams/v7-p007-readiness-independent.md`; w401 `docs/implementation/workstreams/v7-p007-readiness-fixes.md`.

## 1. Scope — three NEW files only, zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p007-readiness-history-independent.test.js` | **NEW** — 9 independent tests on real `createApp` routes: temp SQLite FILE (all migrations), temp dataDir, injected `v7Now` clock, labelled synthetic host facts, real loopback IdP owner/non-owner (real session cookies). |
| `docs/implementation/workstreams/v7-p007-readiness-history-independent.md` | **NEW** — this handoff. |
| `reports/evidence/v7-p007-readiness-history-independent-2026-12-23.json` | **NEW** — machine-written observed values from the test's `after` hook + final verification numbers. |

No source, UI, migration, dependency, package, lockfile, settings, existing-test or shared-evidence edits. No existing readiness test was changed (which is why the stale w410 test below remains red). `git status` before the scoped commit showed only these three new files. The full-suite side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with `git checkout --` and is not part of this change.

## 2. What this independent validation exercised and observed

All scenarios use the real routes (`/api/v1/v7/readiness`, `/api/v1/v7/readiness/recheck`, `/api/v1/v7/readiness/history`, auth routes as needed). Host facts are a **labelled synthetic fixture** (`v7HostResourceFacts` counting wrapper) and time is an injected `v7Now` clock; the owner boundary uses the **real loopback IdP** with real session cookies. No real credential, external network or UI/browser run.

| Area | How | Observed result |
|---|---|---|
| **Fresh history / no fabrication** | New app, `GET /readiness/history` twice before any check. | `200`, schema `shall.v7.readinessHistory.view.v1`, 13 exact view keys, `corrupt:false`, `checkNumber:0`, `entryCount:0`, `limit:50`, `entries:[]`, `range/latest/lastCheckedAt/lastRecheckAt/lastRecheck:null`. **No `workforce_settings` row is created**; evaluator host-fact calls stay 0; a repeated history GET does not consume a number. |
| **Monotonic across 3 checks + restart** | GET readiness → POST recheck → GET readiness → close DB/scheduler → reopen same SQLite file + dataDir → history GET → GET readiness → POST recheck. | `checkNumber` **1 → 2 → 3**, history restored **before** any new evaluation at `3`/3 entries, then **4**, then **5**. First post-restart snapshot has `recheck:null`; first post-restart recheck diffs only against the post-restart snapshot (`previousEvaluatedAt` = check 4, not pre-restart check 3). Kinds restore `['check','recheck','check']` and end `[check,recheck,check,check,recheck]`. |
| **Readiness shape unchanged** | Compare sorted top-level keys of readiness snapshots and recheck diff. | 25 readiness keys unchanged; no `history` field injected; top-level body stays exactly `{ readiness }`; 13 pure recheck keys unchanged; `changed.length + unchanged === 12`. |
| **History view owner shape/summary** | GET history after 3 checks. | 13 view keys, 6 entry keys, 8 summary keys, 3 result keys, 13 recheck-summary keys exactly. Entries 1–3, kinds `[check,recheck,check]`, `range {1,3}`, `latest.checkNumber 3`, `lastCheckedAt = 10:00:02Z`, `lastRecheck.checkNumber 2`, `lastRecheckAt = 10:00:01Z`, diff counts match the live recheck. Entry results equal live `checks[].{id,status,reasonCode}` exactly; `summary.checkCount = 12`; `enabled+notEnabled = checkCount`. |
| **Bound 50 + lastRecheck retention** | GET 1, recheck 2, then 53 more GETs (total 55). | History entries **6..55** (50 entries), `range {6,55}`, `latest 55`, `lastCheckedAt 10:00:55Z`; recheck entry #2 is pruned, but **`lastRecheck.checkNumber 2` / `lastRecheckAt 10:00:02Z` and its diff counts survive**. Persisted row has exactly 50 entries, `checkNumber 55`, valid independent SHA-256 digest. |
| **Bound + retention across restart** | Reopen same DB, history GET, GET → 56, POST recheck → 57. | After restart: 55 / 50 / `lastRecheck 2` restored. GET → **56**, entries 7..56; `lastRecheck` still 2. POST recheck → **57**, entries 8..57, last entry kind `recheck`, `lastRecheck 57`, `lastRecheckAt 10:00:57Z`, `previousEvaluatedAt 10:00:56Z`. |
| **Corrupt / tamper fail-closed** | Seven tamper rounds against a live app (checks 1,2 then restore between rounds): edited checkNumber without rehash; invalid JSON; extra top-level key rehashed; dropped oldest entry rehashed; inconsistent summary count rehashed; unsafe content-shaped result string rehashed; mismatched lastRecheck rehashed. | Every round: **GET history → 503, GET readiness → 503, POST recheck → 503**, all with `code:'v7/readiness-history-corrupt'`; readiness bodies have no `readiness`; corrupt history view has `corrupt:true`, `corruption.code` (`state-integrity`, `state-parse`, `state-schema`, `state-sequence`, `state-entries`, `state-lastrecheck`), `checkNumber:null`, `entries:[]`, null summary fields, limit 50. Row is **byte-identical after all three calls** (never reset/rewritten). After the first tamper the app was closed/reopened: history GET + readiness GET still 503 with the same code and row unchanged. |
| **Evaluator not run on corruption** | Counted `v7HostResourceFacts` wrapper + read `workforce_settings['v7.runtime.state.v1']` `hardware.evaluatedAt` before/after each 503 round. | Host-fact calls delta **0** on every corrupt round (including post-restart), and the `v7.runtime.state.v1` row is unchanged (hardware.evaluatedAt not advanced). In healthy rounds the same counter increases, so the probe is live. |
| **Restore valid row resumes numbering** | After each corrupt round write back the exact last valid text, then GET readiness. | 200 with sequential **3,4,5,6,7,8,9** over the 7 rounds; history `corrupt:false` and same number. Final persisted row `checkNumber 9`, 9 entries, valid independent digest and `validateReadinessHistoryState(..., {limit:50}) === null`. |
| **Owner-only via real loopback IdP** | Link owner + valid non-owner identity, sign in both with real cookies. | Signed out: history GET/POST, readiness GET/POST all **401 `auth/not-signed-in`**, no history row created. Owner GET readiness → 1; owner history → 200, checkNumber 1. Valid non-owner: readiness GET (plain + `?ownerId=`), history GET (plain + `?ownerId=`), POST recheck with `{ownerId,isOwner:true}`, POST history with spoof → all **403 `authz/route-not-wired`**, no `readiness`/`history` body. Owner history stays at `checkNumber 1`/1 entry after all 403s. Then owner POST recheck → 2, GET → 3; kinds `[check,recheck,check]`; `lastRecheck 2`. Signed-out after data is still 401 and row unchanged. |
| **Content-free (real prompt + active lease)** | Create real project + prompt whose text/title contain a unique synthetic secret; set prompt run running with a secret `lease_owner`; targeted GET recheck/POST recheck `?projectId=&promptId=`. | The live readiness `inputs` contains the secret (sanity). History view and persisted row contain **none** of: prompt text/title, prompt/project/workspace/owner ids, lease owner, temp dir, `/Users/`, `/tmp/`, `promptText`/`prompt_text`/`lease_owner`/`leaseOwner`, and no `evidence`, `remedy`, `reason`, `provenance`, `sources`, `inputs`, `checks`, `policy`, `activeLeases`, `backups`, token/cookie/secret keys. Still carries content-free `results` (id/status/reasonCode), `summary.checkCount = 12`. View 5052 B, stored row 3395 B (<200 KB). |
| **Content-free auth data** | After owner sign-in, check history view and persisted row for the session. | Owner session token, full cookie, `shall_web_session` name, owner email and owner id are all absent from view and row. |
| **Concurrent single-process calls** | Start 12 simultaneous readiness requests (8 GET + 4 POST recheck) with `Promise.all` on one app/DB. | All 12 are 200; `checkNumber`s are unique and contiguous **1..12**; history 12 entries 1..12, kinds `{check:8, recheck:4}`, no lost update; persisted row `checkNumber 12`, 12 entries, digest valid. Scope: single Node process / one app / one SQLite file only. |

### 2.1 Corrupt-round detail (all observed, from the evidence JSON)

| Tamper (all rehashed except the first two) | `corruption.code` | GET history | GET readiness | POST recheck | Row after calls | Host facts delta | Runtime state changed | Resumed at |
|---|---|---|---|---|---|---|---|---|
| checkNumber +50, no rehash | `state-integrity` | 503 | 503 | 503 | byte-identical | 0 | no | 3 (after restart too) |
| `{not-json` | `state-parse` | 503 | 503 | 503 | byte-identical | 0 | no | 4 |
| extra top-level key | `state-schema` | 503 | 503 | 503 | byte-identical | 0 | no | 5 |
| dropped oldest entry | `state-sequence` | 503 | 503 | 503 | byte-identical | 0 | no | 6 |
| inconsistent summary count | `state-entries` | 503 | 503 | 503 | byte-identical | 0 | no | 7 |
| unsafe content-shaped result string | `state-entries` | 503 | 503 | 503 | byte-identical | 0 | no | 8 |
| lastRecheck disagrees with newest recheck | `state-lastrecheck` | 503 | 503 | 503 | byte-identical | 0 | no | 9 |

The first round also restarted the app while the row was tampered: POST was not retried after restart but GET history and GET readiness were again 503 with `state-integrity`, `corrupt:true`, `checkNumber:null`, and the row was unchanged.

## 3. Findings and gaps

| ID | Severity | Status | Finding / evidence |
|---|---|---|---|
| **SW-423-PASS** | — | **PASS** | The SW-409 contract is independently confirmed: empty initial history, monotonic 1→2→3→restart→4→5, bound-50 prune with `lastRecheck` retained, all readiness routes 503 `v7/readiness-history-corrupt` on seven tamper kinds with evaluator not run and no reset, restore resumes numbering, owner-only 401/403 boundary via loopback IdP, content-free view/row, 12 concurrent single-process calls unique/contiguous. §2 + observed values in the evidence JSON. |
| **SW-423-F1** | **MEDIUM** (test health / integration) | **OPEN — stale existing test, not edited (out of scope)** | `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js` (SW-410 independent revalidation) still asserts the **pre-SW-409 in-memory history**: at line 1140 `assert.equal(restarted.checkNumber, 1, 'checkNumber resets: history is per app instance')` fails with **5 !== 1**. After that it would also assert post-restart recheck `checkNumber === 2` (actual 6) and `readinessSettings === []` (actual `['v7.readiness.history.v1']`), and its comments/residual text still say F4 is in-memory. This is a stale-assertion failure caused by the (correct) SW-409 behaviour, not a product defect: w409 updated the w373 independent test's F4 probe but omitted the SW-410 file, and its readiness regression list did not include this file. **Needs a lead-approved stale-assertion update mirroring the w409 change to `v7-p007-readiness-independent.test.js`** (expected: restart 5, recheck 6, persisted key present, first post-restart recheck `previousEvaluatedAt` = check 5). Until then the full suite cannot be green. |
| **SW-423-G1** | **LOW** | **GAP — residual, not a regression of the stated corrupt-row contract** | Deleting the `v7.readiness.history.v1` row is indistinguishable from a first run: history GET returns **200** `corrupt:false`, `checkNumber:0`, `entryCount:0`, and the next readiness GET returns `checkNumber:1` — **no 503**. Restoring the older valid check-3 snapshot after checks 4 and 5 were issued makes the next check **reissue 4** (`checkNumber` rewinds). Only a present-but-invalid row fails closed; there is no out-of-DB monotonic anchor. Same local DB-writer trust boundary as the documented unkeyed digest limit. A future hardening could persist an independent anchor/remember the highest number elsewhere or require an explicit owner reset. Observed in the `SW-423 independent GAP` test and `observed.residualGaps`. |
| **SW-423-L1** | **LOW** | **DOCUMENTED LIMIT — confirmed** | The SHA-256 envelope is unkeyed: editing `entries[0].summary.status` from `Blocked` to `Ready` and **recomputing** the digest is accepted by history GET (200, edited value returned) and the next check continues at 2. It is tamper-evident only, not a MAC — exactly as documented in w409 §6 and consistent with the other `v7.*` state rows. Structural validation still rejects malformed rows. Observed in `observed.documentedUnkeyedDigestLimit`. |
| **SW-423-L2** | **LOW / INFO** | **DOCUMENTED LIMIT — observation** | The 50-entry bound is not stored in the row; `validateReadinessHistoryState(state, {limit})` assumes the current limit. A valid state written with limit 3 is rejected by the default limit-50 reader (`state-sequence`), raising to 100 also fails (`state-sequence`), lowering to 2 fails (`state-bounds`). Changing `V7_READINESS_HISTORY_DEFAULT_LIMIT` in a future release would fail-closed existing valid rows. Current default is a fixed constant (50), so no runtime impact today. Observed in `observed.documentedBoundLimit`. |
| **SW-423-L3** | **INFO** | **DOCUMENTED LIMIT — not tested** | Single-process serialisation only: 12 concurrent calls in one Node process lost no update because `check()` runs synchronously, but there is no cross-process lock/transaction (w409 §6). This validation did not run multi-process writers. |

### 3.1 Full-suite failures that are NOT readiness-history defects

`npm test` at base produced **3 failures** in the local-runtime block; only SW-423-F1 is readiness-related:

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:435` — pre-existing branch-sensitive assertion: the committed evidence records `manifest.repo.branch = 'swarm/v10-r01-real-source-manifest'` and the test asserts it equals `git branch --show-current` (this worker branch) → `swarm/v10-r01-real-source-manifest !== swarm/v7-p007-readiness-history-independent`. Not caused by this change; it fails on any branch whose name differs from the evidence-recording branch. Left untouched (out of scope).
2. `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js:1140` — SW-423-F1 above (stale in-memory F4 expectations).
3. `apps/local-runtime/test/v7-p007-readiness-independent.test.js` healthy-fixture test — `TypeError: fetch failed` / `ECONNRESET` from the loopback IdP during full-suite load. It **passed in the same run's readiness set and when rerun standalone (8 tests / 7 pass / 1 skipped)**; the same loopback flake was observed by w409/w410. Not a source regression.

## 4. Verification commands and results

```bash
# new independent file + evidence (this run)
SHALL_V7_P007_READINESS_HISTORY_INDEPENDENT_EVIDENCE=reports/evidence/v7-p007-readiness-history-independent-2026-12-23.json \
  node --test --test-reporter=spec apps/local-runtime/test/v7-p007-readiness-history-independent.test.js

# readiness set excluding the stale SW-410 file (clean):
node --test \
  apps/local-runtime/test/v7-p007-readiness-history-independent.test.js \
  apps/local-runtime/test/v7-p007-readiness-history.test.js \
  apps/local-runtime/test/v7-p007-readiness-independent.test.js \
  apps/local-runtime/test/v7-p007-readiness-fixes.test.js \
  apps/local-runtime/test/v7-p007-readiness-runtime.test.js \
  apps/local-runtime/test/v7-p007-live-host-facts-cache.test.js \
  apps/local-runtime/test/v7-p007-readiness-live-e2e.test.js \
  apps/local-runtime/test/v7-p002-mission-extraction.test.js \
  packages/shall-product/test/executionReadiness.test.js

# same set PLUS the SW-410 independent file (shows the stale F4 test red):
node --test \
  apps/local-runtime/test/v7-p007-readiness-history-independent.test.js \
  apps/local-runtime/test/v7-p007-readiness-history.test.js \
  apps/local-runtime/test/v7-p007-readiness-independent.test.js \
  apps/local-runtime/test/v7-p007-readiness-fixes.test.js \
  apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js \
  apps/local-runtime/test/v7-p007-readiness-runtime.test.js \
  apps/local-runtime/test/v7-p007-live-host-facts-cache.test.js \
  apps/local-runtime/test/v7-p007-readiness-live-e2e.test.js \
  apps/local-runtime/test/v7-p002-mission-extraction.test.js \
  packages/shall-product/test/executionReadiness.test.js

npm test
npm run secret-scan
git diff --cached --check
```

| Command | Result |
|---|---|
| new `v7-p007-readiness-history-independent.test.js` (with evidence env) | **9 tests / 9 pass / 0 fail / 0 skipped**, exit 0, ~1.7 s (Node v24.15.0) |
| readiness set **excluding** the stale SW-410 file | **85 tests / 83 pass / 0 fail / 2 skipped**, exit 0 (the 2 skipped are the opt-in live-browser tests) |
| readiness set **including** the SW-410 independent file | **92 tests / 89 pass / 1 fail / 2 skipped**, exit 1 — only failure is the stale w410 F4 test at line 1140 |
| `npm test` (all 26 workspace blocks, isolated `TMPDIR`, 411 s) | **4127 tests / 4057 pass / 3 fail / 67 skipped**, exit 1. local-runtime block: 2047 / 1979 pass / 3 fail / 65 skipped. All 9 SW-423 tests passed inside the full suite. The 3 failures are the stale w410 test, the unrelated branch-sensitive v10-r01 test, and an ECONNRESET loopback flake that passed in the readiness set and standalone. **Not green.** |
| `npm run secret-scan` | see the final evidence JSON `verification.secretScan`; expected: passed on the staged tree with 0 findings (run after staging all 3 new files) |
| `git diff --cached --check` | clean |

## 5. Limits / explicitly NOT done

- **Validation only.** No source, UI, migration, dependency or existing-test edits; the suggested w410 stale-assertion update and the G1 hardening are not implemented.
- **One macOS host, one moment** (2026-12-23, darwin arm64, Node v24.15.0). Synthetic host facts + injected `v7Now`; no Linux/Windows run, no real credentials, no external network except the loopback IdP.
- **No UI/browser run**, no real model/provider/unload call, no real hardware readiness claim. The host-facts fixture is clearly labelled synthetic.
- **Concurrency is single-process only**; cross-process writers sharing one SQLite file are not tested (documented no-lock limit).
- **Gap G1 is about row deletion / older valid-row restore**: the fail-closed contract explicitly covers a present-but-invalid row (verified); absence is treated as a fresh history, so deleting the row resets to 1 without a 503, and an older valid restore rewinds/reissues numbers. No out-of-DB anchor exists.
- **The unkeyed SHA-256 limit is confirmed, not fixed**: a DB writer who recomputes the digest can rewrite a well-formed summary (e.g. `summary.status`).
- **The bound is not persisted**; a future change to `V7_READINESS_HISTORY_DEFAULT_LIMIT` would require a migration/compat plan (L2).
- **The full suite is not green** at this base; see §3.1. The clean readiness gate requires excluding the stale w410 F4 file (or the lead-approved update to it).
- **Direct readiness route sequence only for the monotonic test**: `checkNumber` also counts qualification server-side readiness snapshots through the same wrapper (w409 §6), not exercised here.
