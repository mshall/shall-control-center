# V7.1 checkpoint wave w406–w466 — merged state at main 20ae087a

> **Status:** DOCUMENTATION ONLY — evidence snapshot for checkpoint CP-2026-12-23-330 at main `20ae087a`. No source or test file changed; no merge, rebase or push.
> **Task:** SW-466 / P0-12 · **Branch:** `swarm/v7-checkpoint-readme-refresh` · **Worktree:** `.worktrees/worker-466-checkpoint` · **Base:** `20ae087a6b10ef4b3cbe23b787e5f1c824ea4f45`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-466 / P0-12**
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Inputs read:** `docs/implementation/CURRENT_CHECKPOINT.md` (CP-2026-12-23-329), `README.md`, `git log -30 main`, the merged workstream docs and evidence JSON named below, and the live tree at 20ae087a.
> **Labels:** MERGED · FIXTURE_TESTED · INDEPENDENT_FIXTURE_TESTED where the cited manifest says so; **no live qualification, no release GO**.

## 0. Base note — main advanced during drafting

This snapshot is anchored at the assigned base `20ae087a`. While it was being written the `main` ref advanced to `3dc3f85c` and then `8b1f8d26`, with three post-base commits: `1ca4b48a` (w461, P1-04 HTTP outbox wired to the bounded disk-pressure retry; 4 tests), `3dc3f85c` (w457, P1-08 owner Context Quality UI over the wired route; 6 tests), and `8b1f8d26` (lead refresh of stale no-UI Context Quality test assertions after w457). All three are **post-base merged facts**, not claims of this 20ae087a base, and are not part of the verification below. At 20ae087a the owner Context Quality UI and the HTTP outbox disk-retry gap were pending (w457, w461).

## 1. Verification run at 20ae087a

| Check | Result at 20ae087a |
|---|---|
| Full workspace suite (`npm test`) | **exit 1 — 26 workspace summaries · 4456 tests · 4382 pass · 3 fail · 71 skipped · 0 cancelled**. The only failures are the three known pre-existing ones in this table (branch guard + two stale fingerprints); no other workspace/test failed. |
| Suspected known-failure files rerun: `v10-r01-real-source-manifest`, `v10-r05-additional-fault-evidence`, `v10-r05-watchdog-quota-validation`, `v10-r03-synthetic-portfolio-rehearsal` | **47 tests · 44 pass · 3 fail · 0 skipped**. Branch guard (`main-generated evidence must be checked on that main branch`) plus two stale `packages/shall-execute/src/runWatchdog.js` fingerprints (recorded 44741 B vs live 45352 B). The v10-r03 checks passed on this rerun (they can fail when concurrent full suites leave `shall-v10-r03-sw352-*` temp dirs). |
| Help release gate `npm run check:help` | **exit 1 — FAIL (RED)**: 18 critical articles unreviewed, `missing-critical-verification` ×18, benchmark unreviewed; coverage 27/27 screens · 80/80 actions · en,ar; articles 23 · critical 18 · independentReview 0/18; benchmark 262 queries top1 100% / top3 100% · reviewed=false; static export PASS. |
| `git grep` app.js wiring | `registerV7ContextQualityRoute` imported line 134 and called line 8431; `registerV7ProjectHealthRoute` imported line 135 and called line 8432. `projectGraphRoute` and `pluginHealthRoute` have **0** references in app.js — both route modules remain unwired. |
| `node scripts/secret-scan.mjs` | **passed: 1898 tracked text files · 0 findings (current tree only)**, exit 0 — run on the staged doc-only tree. |
| `git status` after the suite | Clean apart from this doc-only change set (`README.md`, `docs/implementation/CURRENT_CHECKPOINT.md`, this NEW file). The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; restored with `git checkout --` before commit. |

Exact full-suite and secret-scan output are in §5 (no separate log file is committed; rerun the commands above to reproduce).

## 2. Merged wave state by workstream

| Area | Merged evidence at 20ae087a | Honest state / limits |
|---|---|---|
| **P1-01 / H05 design tokens + a11y** | w406 `a2f0b943` wires the generated token bridge into `v3-style.css` (166 custom properties); w394 `1b1b5528` bridge core. w422 `67d9d4a3` independent audit **PASS on merged main 481b2509** (73/75 comparison rows, 0 core mismatches; 152/152 contrast); w405 `d80d485a` a11y refresh Stop Control 140/140 and full UI 227/233. | Wired + independently fixture-tested. Residual lows W387-F6 partial, F7 open/out-of-contract, F8 partial; 6 low 44px advisories. Automated Chromium DOM/computed style only — **not** a screen-reader, native WebView or WCAG conformance claim. |
| **P0-07 readiness history** | w409 `481b2509` persists bounded (50-entry), content-free readiness check/recheck history in one `workforce_settings` row with a SHA-256 envelope, monotonic `checkNumber` across restart and `GET /api/v1/v7/readiness/history`; w423 `45b2429b` independent 9/9; w430 `9f84ebd6` refreshes the stale w410 F4 test; w401 `8e2b2c69` readiness TTL/budget/egress fixes. | Persisted and independently tested on temp SQLite with an injected clock. History is not qualification evidence. |
| **P0-10 release provenance route + UI** | w428 `9ca9b832` wires the owner-only on-demand `GET /api/v1/v7/release/provenance`; w443 `fe194db3` fail-closed fix; w439 `dd407526` owner-only UI in Settings → V7 Controls → About; w449 `611c45e7` fail-closed validation (7 tests); w454 `6c087ebb` independent Chromium audit (2 tests) with **Low W454-F1** nested-report forgery open; w415 `822a8448` packaged-provenance validation (48 checks). | Route + UI wired, source checkout stays **Unknown / verified:false**, never Verified. Signing / notarization / Developer ID are absent, so this is not release evidence and not a GO. |
| **P1-08 context quality** | w429 `a6a21a98` handler; w438 `89803547` owner route wired (`GET /api/v1/v7/context/quality`); w444 `fd84c2e2` corruption → 503 `state_corrupt`; w451 `549040a0` revalidation 8 tests; w446 `a9b60d53` independent 9 tests pass with open F2/F3 (persisted-only requirements note + doc accuracy); w407 `a3c2af91` hints fix. | Route wired and validated (open low/doc findings). **At 20ae087a the owner UI is pending w457.** Post-base (not verified here): merged in `3dc3f85c` and stale no-UI assertions refreshed by lead in `8b1f8d26`. |
| **P1-08 project health** | w431 `549989a6` handler; w445 `1bd74817` route wired with project-read authz gate, file/memory readers, owner/observer/member authz, 405/503, no writes (9 tests); w447 `015fa8d4` independent 19 tests (F1–F4); w455 `61eb5410` fixes F1–F4 (5 tests). | Route wired. Independent audit of the wiring (w458) is still active at this base. F1/F2/F4 are defense-in-depth, not a new request-reachable exploit. |
| **P1-08 project graph** | w433 `a639219b` handler; w440 `4320e879` independent 16 tests with 4 Medium findings; w450 `64a4b69a` fixes F1–F4 (9 tests: corrupt sqlite 503 `state_corrupt`, strict bundle/provenance/digest validator, scope anchor, path/token safety). | **Fixed but UNWIRED** — 0 `projectGraphRoute` references in app.js, no UI. w460 audit active. |
| **P1-06 plugin health** | w413 `d12e41fa` adapter; w432 `ab3eff9c` owner GET handler; w441 `f93819de` canonical alignment; w453 `3eeb88b3` independent 12/12 (Low F1 `workspaceId`/`asOf` echo, Info F2); w424 `c285e723` UI canonical state (5 tests); w437 `91d9f400` independent browser audit. | Handler + UI canonical state exist; **route is NOT registered in app.js** (0 references). w464 echo fix active at this base. 5/40 live plugins is the dated catalog snapshot, not fresh. |
| **P1-04 watchdog** | w425 `5947d9e8` quota_exhausted non-retryable; w434 `49b63672` validation; w448 `ebee5aab` low O1/O2 fixes; w456 `4cc156fb` validation; w459 `cc761533` clears expired `run.backoff` only on retry-exhausted blocked-reassign escalation (8 tests); w463 `20ae087a` independent validation 14 tests. | Merged and independently validated; synthetic fixtures only. |
| **P1-04 disk pressure** | w442 `cf0175cd` bounded SQLITE_FULL retry (`OfflineOutboxService.enqueueWithDiskPressureRetry`, prompt-create 507); w452 `652a6506` independent 5/5 pass with **Medium gap F1**: `POST /api/v1/outbox` is still synchronous — returns an unhandled 500 in ~1 ms, no 507/retry facts. | **At 20ae087a the HTTP outbox gap is pending w461.** Post-base (not verified here): merged in `1ca4b48a` — HTTP outbox wired to the retry seam, 507 retry facts, 4 tests. |

## 3. Still blocked / undelivered at 20ae087a

| Gate | State | Source |
|---|---|---|
| **R05 fault lab** | strict verdict **`fail`**: 3/9 scenarios pass, 6/9 blocked, 11/31 criteria passed, 20 missing, 40 blocking blockers. `faultLab.js` is pure/unwired; synthetic seams only. | w436 `d714c5db`, w442 disk fix, `v10-r05-remaining-fault-scenarios.md` |
| **R02 restore** | real restore → adapter → `restoreDrill` stays **blocked with exactly 2 `account_manifest_missing`** blockers — product has no honest account consent/revocation epoch model; only a caller-supplied sealed contract exists. | w411 `de70128a`, w414 `85014718`, w420 `bb4b7428`, w398 `e7619c42` |
| **Help H01–H08** | `npm run check:help` **RED**; 0/18 critical articles independently reviewed, benchmark unreviewed (test output in §1). | `v10-h08-help-coverage-ci.md`, `scripts/check-help-coverage.mjs` |
| **P0-12 real qualification** | **0 real qualification days**; no 30m/2h/8h/24h/7d/14d wall-time window has run; every elapsed value comes from injected clocks. | `v7-p012-qualification-runtime.md`, `v7-p012-qualification-ui.md` |
| **External / live / signing** | No live provider/device/Kiorly access, no real credential used; no Developer ID/notarization; packaged provenance stays Unknown; release signing gate still absent. | `v10-r01-source-build-manifest.md`, `v7-p010-release-provenance-runtime.md` |
| **Release decision** | **No release GO** was issued; R01–R08 qualification gates remain open. | CP-329 + this snapshot |

## 4. Active assignments observed at 20ae087a

8/8 active (harness cap 8): w457 context-quality UI; w458 project-health wire validation; w460 graph-fix validation; w461 outbox HTTP disk pressure; w462 project-health fixes validation; w464 plugin-health route echo fix; w465 HIGH_FINDINGS ledger (exclusive scope); w466 this checkpoint/README (docs only).

## 5. Reproduce

```bash
npm test                                  # full 26-workspace suite
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r01-real-source-manifest.test.js \
  apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js \
  apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js \
  apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js
npm run check:help
node scripts/secret-scan.mjs
git grep -n "registerV7ContextQualityRoute\|registerV7ProjectHealthRoute" apps/local-runtime/src/app.js
git grep -c "projectGraphRoute\|pluginHealthRoute" apps/local-runtime/src/app.js   # 0 references
```

## 6. Limits

- This is a documentation snapshot of **merged** workstream documents, evidence JSON and direct tree/command checks at 20ae087a. It is not a new independent audit and does not re-run Chromium, screen-reader, packaged-candidate, signing or live-provider tests.
- The full-suite run was on this worker branch (same tree as 20ae087a) and not on a clean integrated `main` after the post-base commits; the branch guard failure is expected on a non-main branch and is not a product defect.
- Counts quoted for R05, R02, help and qualification are the latest recorded values at this base; no GO, qualification day, live credential or external access is claimed.
