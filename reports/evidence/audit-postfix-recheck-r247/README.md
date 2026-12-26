# W864 — independent post-fix re-verification evidence (round 247)

**Task:** `AUDIT-POSTFIX-INDEPENDENT-RECHECK` · **Tree:** `tree-5b69afa374319480`
**Worker:** `w864-audit-recheck` · **Branch:** `swarm/audit-postfix-recheck`
**Verified HEAD:** `d06b73234180954db71bfbc21b938ca357c3fda1` · **Date:** 2026-12-26 (Asia/Dubai)
**Verdict:** **ALL_FIXED_WITH_DOCUMENTED_RESIDUALS** — W857 F1–F7 all independently
re-verified FIXED (71/71 checks) on the verified head; two residuals documented
(F2 lateral legacy readers, F6 ABA window).

## Reproduce

```bash
node scripts/audit/w864-postfix-verification.mjs
# exit 0; writes summary only when W864_VERIFICATION_JSON is set:
W864_VERIFICATION_JSON=reports/evidence/audit-postfix-recheck-r247/verification.json \
  node scripts/audit/w864-postfix-verification.mjs
```

The script is fresh verification code: it recreates each W857 F1–F7 original
scenario with **corrected** expectations and prints per-finding
FIXED/PARTIAL status. It is not the W857 historical repro and not the
W860/W861/W862 test files. It uses only in-memory SQLite and temp dirs; the real
Help source/store are read only.

## Result at a glance

| Finding | Status | Checks | Key measured result |
|---|---|---:|---|
| F1 budget forecast | FIXED | 14 | 20k rows × 100 budgets → 200 forecasts, median **238 ms** (runs 276/238/231 ms), exact totals, `truncated:false`, 40,000 evaluations (cap 200,000); 6 sampled forecasts deep-equal direct pure `forecastBudget`; pathological distinct basis → 40 complete forecasts, 200,000 evals, `truncated:true` `usage_evaluation_limit`, 1106 ms |
| F2 unsafe token | FIXED + residual | 11 | `2^53` POST 400, 0 row, `total_changes` unchanged; MAX_SAFE accepted + exact token GET; direct legacy 2^53 → token GET 200, `invalidRows:1`; residual: `/usage`, `/analytics`, `/joins` still 400 and echo raw integer |
| F3 scanner budget | FIXED | 7 | numeric `now` no clock maxDuration 1 → `measured:false`, entries 0, `limit:max-duration`; backwards clock → `clock-non-monotonic` + limit, entries 0; mid rollback keeps elapsed 25 ms |
| F4 Help promotion validator | FIXED | 8 | tampered note/sourceVersion/seq order/non-ISO decision+event timestamps all rejected with STORE_* codes; valid control passes |
| F5 malformed Help store | FIXED | 8 | `loadReviewStore` STORE_INVALID; API GET+POST **503** `help-review/storage-unavailable` `reason:'store-invalid'`; no mutation; store bytes unchanged; no temp file |
| F6 scanner TOCTOU | FIXED + residual | 10 | plain + anchored symlink race: `measured:false`, `ECHANGED`, bytes 4 (not 1028); same-type pre-created rename swap detected, 777 replacement bytes not counted; residual: ABA window |
| F7 MAX_SAFE preview | FIXED | 13 | unsafe projections/headroom → null + `projection-unsafe-integer`, safe values BigInt-exact; allowed/blocked equals pure evaluateAdmission; MAX_SAFE+1 400 invalid_bytes; allowed overflow boundary stays allowed |

Total: **71 checks, 71 pass, 0 fail**; per-finding statuses all **FIXED** (the
`+ residual` items are documented in `verification.json` → `residuals` and
`summary.json` → `residuals`).

## Residuals (not represented as passing)

1. **F2 lateral legacy readers.** On current HEAD, a pre-existing legacy
   `tokens_input=2^53` row makes the raw `SELECT *` `listUsage` readers
   `GET /api/v1/outcome-economics/usage|analytics|joins?projectId=…` answer
   **400** with body
   `{"error":"Value is too large to be represented as a JavaScript number: 9007199254740992"}`.
   `productError` maps this to 400 (not 500) and echoes the raw integer. These
   readers were outside W860's scope; no W863 change is present on this head.
   The fixed token-accounting route is 200 with `invalidRows:1`.
2. **F6 ABA window.** No Node `openat`/`fstatat`/fd-relative `readdir`; the
   anchor fd only carries dev+ino identity while readdir/lstat stay path-based.
   A swap-and-restore fully inside a syscall window can still evade the
   identity check. Plain swaps/same-type replacements are detected fail-closed,
   but the ABA residual is **not** fixed/claimed closed.

## Test evidence

| File | What | Result |
|---|---|---|
| `w864-verification.txt`, `verification.json` | fresh independent verification script | exit 0; 7/7 FIXED; 71/71 checks |
| `w857-audit-suite.txt` | unchanged W857 audit suite | 17 tests, 17 pass, 0 fail |
| `w860-fix-suite.txt` | W860 regression suite | 5 tests, 5 pass, 0 fail |
| `w861-fix-suite.txt` | W861 regression suite | 8 tests, 8 pass, 0 fail |
| `w862-fix-suite.txt` | W862 regression suite | 8 tests, 8 pass, 0 fail |
| `relevant-regression-tests.txt` | 27 relevant existing suites (token/budget/storage/Help/outcome/auth/app) | 394 tests, 392 pass, 0 fail, 2 skipped (opt-in W850 live E2E), exit 0 |
| `w857-historical-repro.txt` | original W857 repro, unchanged | **exit 1** (stale buggy expectations); F1–F4 NOT REPRODUCED / CHANGED; crashes at F5 `TypeError: view.articles is not iterable` (now 503) — historical, not an oracle |
| `secret-scan.txt` | `node scripts/secret-scan.mjs` | passed, 0 findings |
| `diff-check.txt` | `git diff --check` + staged `--check` | clean |
| `node-check.txt` | `node --check` new script | exit 0 |
| `hashes-before.json` / `hashes-after.json` / `hashes-diff.json` | 17 real source/store/R01-hash files before vs after | all equal; real Help hashes `0258c2a9…` / `ce055f51…` / `0efab6de…` unchanged |
| `untouched-paths.txt` | paths whose diff vs HEAD is empty (product source, W857 audit files, pins/R01 docs) | empty |
| `new-files.txt` | files added by the audit-only commit | 3 top-level paths (script, evidence dir, report) |

The historical repro is intentionally untouched and stale: it asserts the
buggy behaviour and prints a static "7 findings reproduced" trailer; corrected
code makes it exit 1 after F4 and crash while indexing `view.articles` on the
now-503 F5 response. It covers no current verdict. No reopening was observed in
the rechecked W857 17-test invariant suite or the 394-test relevant batch (not
a full-repo suite claim).

## Integrity / limits

- Audit-only: new `scripts/audit/w864-postfix-verification.mjs`, new evidence
  directory, new `docs/implementation/workstreams/w864-audit-postfix-recheck.md`.
  No product source, W857 audit test/repro/evidence, pins/R01 edits.
- Local-only: no push/PR/fetch/origin/`gh`, no Kiorly, zero spend/credentials/
  network, temp/in-memory fixtures only, no full L4.
- Not a full penetration test or release verification. No live browser/
  Playwright, no real host scan, no real Help store write; timing is
  machine-dependent (Node v24.15.0 darwin arm64).
- W857 lower-severity observations G1–G5 were not re-adjudicated.

See [`docs/implementation/workstreams/w864-audit-postfix-recheck.md`](../../../docs/implementation/workstreams/w864-audit-postfix-recheck.md)
for the full report.
