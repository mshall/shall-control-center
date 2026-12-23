# V10 HIGH/MEDIUM findings remediation ledger — follow-up refresh at main a3a8a204 (SW-475 / P0-12)

> **Status:** **REFRESHED · DOC/TEST VERIFIED — documentation + evidence JSON + ledger consistency test only. No product source edits.**
> **Task:** SW-475 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-followup`
> **Base / merged main:** `a3a8a204517bb6a3d42215905808841c8d7b4d6e` (`a3a8a204`)
> **Previous ledger snapshot:** `20ae087a6b10ef4b3cbe23b787e5f1c824ea4f45` (69 rows; SW-465)
> **Timeline:** tree `tree-5b69afa374319480` · task SW-475/P0-12 · **As of:** 2026-12-23T10:10:00+04:00 (Asia/Dubai) · Node v24.15.0 · darwin arm64

## 1. Outcome

Refreshed `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`,
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` and the snapshot pins in
`apps/local-runtime/test/v10-high-findings-ledger.test.js` from merged main `a3a8a204`
(previous snapshot `20ae087a`). Every one of the 69 rows was re-evaluated against the merged
evidence since `20ae087a` (w457, w458, w460, w461, w462, w464, w467, w471). **No new matrix rows
were added**; the only new finding recorded is the Low `W460-R1` in §7.2 of the ledger.

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 7 | 2 | 0 | 0 | 25 |
| Medium | 33 | 4 | 5 | 0 | 0 | 42 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **51** | **11** | **7** | **0** | **0** | **69** |

Delta from `20ae087a`: Medium FIXED_VERIFIED 31 → 33, PARTIAL 5 → 4, OPEN 6 → 5; overall
49 / 12 / 8 → 51 / 11 / 7. High, Low, total and by-source counts unchanged.

## 2. Flips at this refresh (need merged fix + test + independent validation where available)

| ID | From → To | Fix (merged) | Independent validation |
|---|---|---|---|
| `SW-452-F1` | Medium OPEN → **FIXED_VERIFIED** | w461 `bec88e27` — `POST /api/v1/outbox` awaits `OfflineOutboxService.enqueueWithDiskPressureRetry()`; terminal `outbox/storage-full` → **507 `storage/full`** with exact six-key retry facts via the pure `v7OutboxHttpWiring.js` mapper | w467 `9b0ffefa` — **5/5** independent tests: real page-capped temp SQLite, bounded real [1000,2000] ms waits, restore during the first/second wait → 201, no partial outbox row/attachment/event, no raw SQLite/errcode/path/stack, observer 403, replay 200, conflict 409; no new defect |
| `SW-396-F1` | Medium PARTIAL → **FIXED_VERIFIED** | w438 `cce00d0a` owner route wired; w457 `15c173fe` owner Context Quality UI in Settings → V7 Controls (merged `3dc3f85c`; 3 stale no-UI assertions refreshed by lead `8b1f8d26`) | w446 `a9b60d53` route validation (9 tests; F2 persisted-state-only) + w451 `549040a0` corruption revalidation (8 tests); w457 tests 6/6 incl. real Chromium E2E. No separate independent post-UI audit was located (stated in the row). |

`SW-440-F1..F4` and `SW-447-F1/F2/F4` were already FIXED_VERIFIED; this refresh adds their
independent confirmations and corrects the stale "no separate re-audit" wording:

- **SW-440-F1..F4** — w450 `747d0227`; w460 `3ff386e2` independent validation (15 tests, 40 recorded
  evaluations) confirms F1–F4 fixed. Residual **Low `W460-R1`** open (bare single-segment POSIX
  root echo). The route remains **UNWIRED** (0 app.js references).
- **SW-447-F1/F2/F4** — w455 `00c08480`; w462 `73a86e68` independent validation (5 tests, 92 related
  pass, no new findings; handler-level). w458 `0e917353` 16 real `createApp` wired tests close G1
  (route wired w445, real auth/read-only path); its F1–F4 probes were on the pre-w455 base and are
  fixed by w455/w462.

## 3. Low-only findings (not matrix rows) and gate status (verify current evidence)

- `W454-F1` (Low, nested evaluator-report forgery) **stays OPEN** — w468 pending, no merge since
  `20ae087a`.
- `SW-453-F1` (Low, plugin-health route trusted-echo scrub) **fixed by w464 `d3174faa`** (5 new
  tests; route still UNWIRED). No separate independent post-fix re-audit merged yet — **w472
  pending**.
- `W460-R1` (Low, NEW) **OPEN** — bare single-segment well-known POSIX root names (`/workspace`,
  `/Users`, `/tmp`, `/etc`, `/`) still return 200 from the unwired project-graph route.
- **R05 strict faultLab remains FAIL** (w436/w442 report, fingerprints refreshed by w471 with counts
  unchanged): **3/9 scenarios pass, 6/9 blocked, 11/31 criteria passed, 20 missing, 40 blocking
  blockers**; faultLab pure/unwired. Not an R05 pass.
- **R02/C4 restore** stays blocked with exactly **2 `account_manifest_missing`** blockers.
- **Help** gate RED — 18 critical articles pending independent review, benchmark unreviewed
  (`npm run check:help` exit 1 re-run here).
- **0 real qualification days**; **W378-G2 OPEN**; boundary facade and w366 G1 remain **default
  OFF / opt-in** (`SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1` / `SHALL_V7_BOUNDARY_FACADE=1`);
  plugin-health route handler and project-graph route handler remain **UNWIRED**.

## 4. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Re-based metadata to `a3a8a204`; refreshed headline counts, open/partial lists, §5.1 flips/confirmations, regenerated 69-row register, gate table, low-findings table, limits and next-refresh list. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | `baseCommit`/`branch`/`asOf`/`refreshTaskId`/`previousBaseCommit`; flipped `SW-452-F1` and `SW-396-F1`; added verification docs/tests/commits and notes for graph (w460) and health (w462 + w458) rows; updated `G-W436-1`; recomputed matrix (51/11/7). |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Snapshot pins only: base `a3a8a204`, branch, as-of, previous base, counts 51/11/7 + High/Medium splits, open/partial High set unchanged, flips, independent-validation anchors, R05 counts (`11/31`, `6/9`, 40 blockers), low pins (`W460-R1`, `SW-453-F1`, `W454-F1`). |
| `docs/implementation/workstreams/v7-high-findings-ledger-followup.md` | This record. |

No product source, migration, dependency, lockfile, route, UI or other test was edited.

## 5. Verification (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped · exit 0

npm run secret-scan
# secret scan passed: 1921 tracked text files, 0 findings (current tree only), exit 0
```

Facts re-checked in the live tree at `a3a8a204`:

- `git grep` app.js: `projectGraphRoute` = 0 references, `pluginHealthRoute` = 0 references;
  `v7ProjectHealthWiring` imported and `registerV7ProjectHealthRoute` called; Context Quality route
  and the w457 UI are present in `v3-client.js`.
- QA cores still unwired: app.js has 0 references to `evidenceGate`, `verificationDossier`,
  `permissionRehearsal`, `ownerReadinessReport`, `lifecycleEvidenceAdapter`.
- Boundary facade / approval flags are `=== '1'` opt-ins (default OFF).
- `npm run check:help` → exit 1 RED: 18 critical unreviewed (0/18 independent review),
  benchmark reviewed=false.
- The focused ledger test validates exact schema/task/branch/as-of/base, unique rows, every evidence
  path exists, every cited commit is an ancestor of `baseCommit`, FIXED_VERIFIED rows carry a fix
  commit + fix doc + verification doc/test, OPEN rows carry no fix commit, matrix recomputation
  matches the JSON and Markdown matrices, the register matches the JSON in order, named
  open/partial High rows and caveats are pinned, and the derivation does not use the clock.

## 6. Limits

- Docs/evidence verification only: no independent audit, product suite or Chromium run was re-run
  by this refresh beyond the ledger test, the help gate and the secret scan. It trusts the merged
  handoffs/tests and records where only fix-commit regression tests exist.
- `SW-452-F1` is a fixture-tested fix only (synthetic `PRAGMA max_page_count` on temp SQLite;
  in-request bounded waits; not an R05 pass or live qualification). `SW-396-F1`'s UI is covered by
  w457's fix-commit tests (real Chromium E2E), with no separate independent post-UI audit located.
  `SW-453-F1` is fixed with independent w472 still pending. `W454-F1` and `W460-R1` remain OPEN.
- Low-only findings stay outside the matrix. R05 / R02 / Help / qualification remain blocked as
  recorded; no flag was enabled and no gate was promoted.
- No merge, rebase or push was performed; the lead is the integrator.
