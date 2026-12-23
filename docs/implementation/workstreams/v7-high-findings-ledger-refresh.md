# V10 HIGH/MEDIUM findings remediation ledger refresh — SW-465 / P0-12

> **Status:** **REFRESHED · FIXTURE/DOC-TEST VERIFIED — documentation + evidence JSON + updated ledger consistency test only. No product source edits.**
> **Task:** SW-465 / P0-12 · **Branch:** `swarm/v7-high-findings-ledger-refresh`
> **Base / merged main:** `20ae087a6b10ef4b3cbe23b787e5f1c824ea4f45` (`20ae087a`)
> **Previous ledger snapshot:** `06d181573e567105c9bb357153fc1527756cef0a` (53 rows)
> **Worktree:** `.worktrees/worker-465-config` · **As of:** 2026-12-23T10:05:00+04:00 (Asia/Dubai) · Node v24.15.0

## 1. Outcome

The ledger at `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` and its machine-readable companion
`reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` were refreshed from merged main
`20ae087a`. Every one of the 53 original rows was re-evaluated; 17 original rows flipped to **FIXED_VERIFIED**
and `W378-G1` moved **OPEN → PARTIAL** (route + UI wired, but G1 is not fully closed). 16 High/Medium findings
raised by independent validations merged after the snapshot were added as rows (w395, w396, w414, w417, w435,
w436, w440, w447, w452).

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 7 | 2 | 0 | 0 | 25 |
| Medium | 31 | 5 | 6 | 0 | 0 | 42 |
| Low (2 legacy named rows) | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **49** | **12** | **8** | **0** | **0** | **69** |

- **Open High (2):** `W350-R02-RESIDUAL` (restore still blocked with exactly **2** `account_manifest_missing` blockers), `W378-G2` (update signing/provenance gate still open).
- **Partial High (7):** six w350 High rows (additive, unwired isolated-restore service) + `W378-G1`.
- **Open Medium (6):** `SW-357-F2`, `W374-F2`, `W374-O1`, `W378-G3`, `W378-G4`, `SW-452-F1`.
- **Partial Medium (5):** `V10-R02-F07/F09/F10`, `SW-395-F01`, `SW-396-F1`.

## 2. Scope files (only these four)

| File | Change |
|---|---|
| `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` | Rewritten metadata, headline, matrix, changed-row sections, generated 69-row register, gate-status section, low-findings list, limits, next refresh. |
| `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json` | Re-based to `20ae087a`; updated rows; 16 added rows; recomputed matrix; new `refreshTaskId`, `previousBaseCommit`; updated scope/definitions. |
| `apps/local-runtime/test/v10-high-findings-ledger.test.js` | Updated only the snapshot pins: counts (69 / 25 / 42 / 2; 49 / 12 / 8), as-of, branch, base, Markdown section markers, open/partial High set, flipped rows and new-row statuses; added gate-caveat text assertions. |
| `docs/implementation/workstreams/v7-high-findings-ledger-refresh.md` | This handoff. |

No product source, migration, dependency, lockfile, route, UI or other test was edited.

## 3. Original rows flipped (17 → FIXED_VERIFIED; W378-G1 → PARTIAL)

| ID(s) | Fix | Independent validation |
|---|---|---|
| `W373-F1/F2/F3` | w401 `eb4da531` — live host facts TTL + real observedAt, budget limit grounded, egress required for unattended | w410 `fdfd2ff1` revalidated F1–F3; w409 history + w423 `9c2aaed1` + w430 `4260440e` cover persisted readiness history |
| `W376-F1` | w381 `bdfcb8b5` — re-evaluate readiness mid-run, interruption + resume gate, union accounting | w376 defect assertions flipped and passing; **0 real qualification days** |
| `W384-F1/F2/F3`, `W392-A11Y-003` | w388 `ebe27d19` — in-modal alert/focus, focus after repaint, goal-button containment | w405 `74093d35` real-Chromium refresh: 140/140 Stop Control, full page 233/227/6 (only low 44px advisories) |
| `W387-F1/F2/F3/F4/F9` | w406 `9c9c7bac` — generated DESIGN_TOKENS bridge embedded in `v3-style.css`; status/spacing/RTL/touch drift fixed | w422 `abd0af56` independent real-Chromium audit on merged main: 0 core mismatches (73/75, 2 non-core explained) |
| `W386-V1` | w389 `e3e85d2b` — package version derives from runtime source (0.1.0; mismatch rejected) | w415 `998faff2` temp-package validation: all facts 0.1.0, zero contradictions, overall still Unknown |
| `SW-382-F1` | w399 `8982727e` — providerError sanitized for response/audit/persist + legacy hydration | w382 defect probe flipped; no separate independent post-fix re-audit located |
| `SW-382-F2` | w408 `0fa51b7a` + w412 `e9053b72` + w424 `90269d90` — canonical connection state, evaluator alignment, v3-client Health Center | w437 `a5aeae05` independent real-Chromium audit: expired/revoked/reauth/missing-expiry never Verified; 5/40 separate |
| `V10-R02-F05` | w398 `a5fb23f4` — sealed restored-runtime manifest | w414 `cbab13ff` independent validation; w420 `b1cfe77e` hardened verifier (W414-F1/F2/F3 fixed) |
| `W378-G1` → **PARTIAL** | w428 `01607a04` route + w439 `56e8206d` UI wired; w443 `4b6e8cbf` fail-closed hardening | w435 `48998475` audit → SW-435-F1/F2 fixed by w443; w449 `9652f521` independent revalidation; w454 `fe3df28a` UI pass with 1 open low |

## 4. New post-snapshot rows (16: 1 High, 15 Medium)

- **FIXED_VERIFIED (13):** `SW-396-F2`, `SW-396-F3` (w407 `4934803a`); `W414-F1` (w420 `b1cfe77e`); `G-W417-5` (w425 `3fe28ff0`; independent w434 `30bc15a0`); `SW-435-F1` (w443 `4b6e8cbf`; independent w449 `9652f521`); `G-W436-1` (w442 `76517dc4`; independent w452 `8dc7ff47`); `SW-440-F1..F4` (w450 `747d0227`, handler-level only, route still UNWIRED); `SW-447-F1/F2/F4` (w455 `00c08480`).
- **PARTIAL (2):** `SW-395-F01` (w402+w418 additive classifier/boundary helper; not imported by `app.js`); `SW-396-F1` (w438 route wired; no Context Quality UI; persisted-state-only).
- **OPEN (1):** `SW-452-F1` — HTTP `POST /api/v1/outbox` still returns an unhandled 500 under page-capped SQLITE_FULL (w452 `8dc7ff47`); w442 fixed only prompt-create and `OfflineOutboxService.enqueueWithDiskPressureRetry`.

Low-only findings after the snapshot are listed in the Markdown (not matrix rows), including the **OPEN** `W454-F1`
(nested evaluator-report-only forgery accepted and paints report Verified), the fixed lows from w414/w427/w435/w444/w455/w459,
and documented limits. `W454-F1` is explicitly not closed by the w454 UI pass.

## 5. Honest gate status recorded in the ledger (not row-scored)

| Gate | Status |
|---|---|
| R05 strict faultLab | **FAIL** — after w442: **3/9 scenarios pass**, **20/31 criteria missing**, **6/9 blocked**, 40 blocking blockers. faultLab remains pure/unwired. |
| P0-12 qualification | **0 real days** — all 30m/8h/14d completions are injected-clock fixture arithmetic. |
| R02/C4 restore | **Blocked** — exactly 2 `account_manifest_missing` blockers; isolated-restore service not runtime-wired. |
| Help (H01/H07/H08) | **Pending review** — 18 critical articles pending independent review, coverage RED, benchmark unreviewed. |
| Plugin Health | **Partial** — 5/40 live-verified (dated snapshot); w432 owner route handler still UNWIRED. |
| Project Graph | **Unwired** — w450 fixes are handler+adapter only; no HTTP route. |
| Release provenance (P0-10 G1) | **Partial** — route+UI wired; source checkout honest Unknown; G2/G3/G4 open; W454-F1 low open. |
| Boundary facade / w366 G1 | **Default OFF / opt-in only.** |

## 6. Verification run (this worktree)

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
# 7 tests · 7 pass · 0 fail · 0 skipped

npm run secret-scan
# secret scan passed: 1897 tracked text files, 0 findings (current tree only)
```

The focused test validates: exact schema/task/branch/as-of/base; unique rows; every evidence path exists;
every cited commit is a 40-hex commit and an ancestor of `baseCommit` (`20ae087a`); FIXED_VERIFIED rows carry a
fix commit + fix doc + verification docs/tests; OPEN rows carry no fix commit; matrix counts recomputed from
rows match the JSON and the Markdown matrix; the Markdown register rows match the JSON rows in order; the
named open/partial High set, the legacy opt-in/w350-unwired caveats and the new-row statuses are pinned;
the derivation is deterministic.

## 7. Limits

- Docs/evidence verification only. No independent audit or product suite was re-run; this refresh trusts the
  merged handoffs/tests and records which fixes have only fix-commit regression tests (no separate
  post-fix independent re-audit): `SW-396-F2/F3`, `SW-414-F1`, `SW-440-F1..F4`, `SW-447-F1/F2/F4`,
  `SW-382-F1`, `W378-G1`'s fail-closed pieces beyond w449.
- The 16 new rows are only the High/Medium findings from the merged independent validations; low-only
  findings are listed for traceability but are not counted in the matrix. Pre-existing low-only findings
  not named by SW-397 remain out of the matrix.
- R05/w400/w417/w436 systemic gate gaps are recorded as a gate-status table (with the strict verdict and
  criteria counts) rather than duplicated as separate High rows; they remain OPEN gate blockers and are
  not claimed fixed.
- `W454-F1` (Low, nested report forgery) stays OPEN; `W378-G2` stays OPEN; w350 restore has 2 account
  blockers and no qualification; qualification has 0 real days; Help critical review is still pending.
- No merge/rebase/push performed; the lead is the integrator.
