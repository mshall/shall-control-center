# W864 — independent post-fix re-verification of W857 F1–F7 (round 247)

> **Status:** COMPLETE · **Verdict:** **ALL_FIXED_WITH_DOCUMENTED_RESIDUALS**
> **Task:** `AUDIT-POSTFIX-INDEPENDENT-RECHECK` · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w864-audit-recheck` · **Branch:** `swarm/audit-postfix-recheck`
> **Worktree:** `.worktrees/worker-864-audit-postfix-recheck`
> **Verified HEAD:** `d06b73234180954db71bfbc21b938ca357c3fda1` (branch HEAD before this audit-only commit)
> **As of:** 2026-12-26 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** [`reports/evidence/audit-postfix-recheck-r247/README.md`](../../../reports/evidence/audit-postfix-recheck-r247/README.md)
> **New script:** [`scripts/audit/w864-postfix-verification.mjs`](../../../scripts/audit/w864-postfix-verification.mjs)
> **Scope:** AUDIT ONLY. New script, evidence and this report. No product source, no W857 audit test/repro/evidence, no pins/R01 edits. Local-only: no push/PR/fetch/origin/`gh`; no Kiorly; zero spend/credentials/network; temp DB/dirs only; no full L4.

## 1. Answer first

**ALL_FIXED_WITH_DOCUMENTED_RESIDUALS.** I independently re-ran each W857 F1–F7
original scenario against the current head with **corrected** expectations in a
fresh script (not the W860/W861/W862 tests and not the W857 repro). Every
corrected expectation holds: **7/7 findings FIXED, 71/71 checks PASS, exit 0**.

| # | W857 finding (original) | W864 status | Independent corrected-expectation result |
|---|---|---|---|
| **F1** | Budget forecast 20k usage rows × 100 budgets blocks ~22 s, `truncated:false` | **FIXED** | 20k × 100 → 200 forecasts, **238 ms median** (runs 276/238/231 ms), `truncated:false`, 40,000 usage evaluations (cap 200,000), exact 20,000 totals; 6 sampled forecasts deep-equal direct pure `forecastBudget`. Distinct-basis pathological case: 40 forecasts kept, 200,000 evaluations, `truncated:true`/`usage_evaluation_limit`, every returned forecast complete. |
| **F2** | `tokensInput:2^53` POST 400 but commits row; token accounting 500 forever | **FIXED** | 400 → **0 row / `total_changes` unchanged**; `MAX_SAFE` accepted 201 and token GET 200 exact; direct legacy 2^53 row → token GET **200**, `invalidRows:1` (totalRows 2 / usableRows 1), raw value absent; repeat GET 200. **Residual:** `/usage`, `/analytics`, `/joins` still fail 400 and echo the raw integer on the poisoned project — see §4.1. |
| **F3** | Scanner budget disabled with numeric `now`; backwards clock resets elapsed | **FIXED** | 20k-entry tree, `now:1` numeric, no clock, `maxDurationMs:1` → `measured:false`, `entries:0`, `reasons:['limit:max-duration']`; 4 ms slow-fs deterministic via also entries 0. Backwards clock → `measured:false`, `clock-non-monotonic` + `limit:max-duration`, entries 0; mid-scan rollback keeps elapsed 25 ms (never reset) and stays unmeasured. |
| **F4** | Promotion validator accepts tampered note/sourceVersion, swapped seq order, non-ISO timestamps | **FIXED** | All seven mutations rejected: tampered note/sourceVersion and swapped seq → `STORE_EVIDENCE_INCONSISTENT`; reversed event array → `STORE_EVENT_INVALID`; non-ISO decision → `STORE_DECISION_INVALID`; non-ISO event → `STORE_EVENT_INVALID`. Valid 2-event control passes. |
| **F5** | Help review API accepts `articles:[]`, says decision recorded, loses it | **FIXED** | `loadReviewStore` → `STORE_INVALID` without rewriting file; API **GET and POST → 503** `help-review/storage-unavailable` `reason:'store-invalid'`, no mutation, `cache-control:no-store`, store bytes unchanged, no temp/backup file. |
| **F6** | Scanner directory symlink TOCTOU counts outside entries, measured:true | **FIXED** | Plain lstat/readdir-only race: `measured:false`, `ECHANGED`, `error:directory-changed`, bytes **4** (not 1028), files 1, outside never read/lstat, no path leak. Anchored real-fs race: same verdict, fds open=close. Same-type pre-created rename swap (distinct inode): `measured:false`, `ECHANGED`, replacement 777 bytes never counted. **Residual:** ABA window — see §4.2. |
| **F7** | MAX_SAFE preview projections/headroom become unsafe integers | **FIXED** | MAX_SAFE accepted but `projectedDeviceUsedBytes`, `projectedCategoryBytes`, device headroom → **null** + `projection-unsafe-integer`; non-null headroom safe and BigInt-exact; allowed/blocked equals pure `evaluateAdmission`. Parser, report builder and handler reject MAX_SAFE+1 (`invalid_bytes`); handler MAX_SAFE → 200 with null + reason. Allowed-overflow boundary stays `allowed:true/blocked:false`. |

No original finding is PARTIAL. Two residuals are documented separately and are
**not** represented as passing: the F2 lateral legacy readers and the F6 ABA
window. The intentional F1 200,000-evaluation cap is a documented, truthful
truncation, not a residual defect.

## 2. What was verified independently

`scripts/audit/w864-postfix-verification.mjs` is fresh verification code. It
imports the current modules, builds synthetic fixtures in temp dirs/in-memory
SQLite, recreates each W857 original scenario, and asserts corrected
expectations. Output with `EXIT=0` and the detailed per-check JSON:
`w864-verification.txt`, `verification.json` in the evidence directory.

### F1 — budget forecast bounded and exact

- Base (W857 repro shape): **20,000 usage rows × 100 workspace budgets**
  (`dailyMinor` + `monthlyMinor` → 200 forecasts), UTC, default query.
  - elapsed runs **276 / 238 / 231 ms** (median **238 ms**); W857 documented
    before: 21,846 / 22,210 ms. Timing is machine-dependent; the reproducible
    claim is the bounded work shape plus exact output equality.
  - `source.truncated:false`, `truncatedReasons:[]`,
    `forecastUsageEvaluations:40000` (`maxForecastUsageEvaluations:200000`);
    not budgets × rows (would be 4,000,000 record visits).
  - 200 forecasts; every `totalSpent`, `includedRecords`, `counts.inputRecords`
    = 20000; distinct per-budget limits applied.
  - **6 sampled forecasts** `[0,1,99,100,198,199]` deep-equal the direct pure
    `forecastBudget(...)` report built from the raw rows (no fake/stale/partial
    rebase).
- Pathological distinct basis: **30 distinct daily reset timezones × cost +
  tokens** (60 possible bases) × **5,000 rows**, window=daily.
  - returned **40** complete forecasts; `forecastUsageEvaluations:200000`;
    `truncated:true`, `truncatedReasons:['usage_evaluation_limit']`,
    `availability.reasons` includes `usage_evaluation_limit_reached`, notes
    mention the usage-evaluation bound; elapsed **1106 ms**.
  - every returned forecast has `counts.inputRecords === 5000`,
    `counts.uniqueRecords === 5000`, and exact in-window
    `includedRecords`/`totalSpent` (5000 or 0); samples 0 and 39 deep-equal the
    direct pure report. **No returned spend total is a partial window.**
  - Residual: only the intentional cap — omitted forecasts are explicit via
    `source.truncated` + reasons/notes; normal inputs stay below the cap.

### F2 — unsafe-integer write and legacy row

- `POST /api/v1/outcome-economics/usage` with `tokensInput: 9007199254740992`:
  **400**, row count **0 → 0**, `total_changes()` **236 → 236**, response does
  not echo the unsafe integer.
- `POST` with `tokensInput: Number.MAX_SAFE_INTEGER`, `tokensOutput:0`: **201**;
  token accounting **200**, `invalidRows:0`, combined input exactly
  `9007199254740991`.
- Direct-SQL legacy row (`tokens_input = 2^53`, bypassing the validator):
  token-accounting GET **200** (also on repeat) with
  `source.totalRows:2`, `usableRows:1`, `invalidRows:1`, `totals.records:1`,
  combined input still exact MAX_SAFE; invalid value never echoed; note counts
  the invalid row.
- **Lateral readers (current HEAD, residual):** on that same poisoned project
  `/api/v1/outcome-economics/usage`, `/analytics`, `/joins` each return **400**
  with body `{"error":"Value is too large to be represented as a JavaScript
  number: 9007199254740992"}`. `productError` maps the node:sqlite conversion
  failure to 400, not 500; all three echo the raw integer in the error message.
  These readers were outside the W860 fix scope and no W863 change exists at
  this head (local log/branches checked). w863 fixes outcome readers
  separately. See §4.1.

### F3 — scanner time budget and clock rollback

Policy: one caches category, 20,000-entry temp tree, `maxDurationMs:1`,
`maxEntriesPerCategory:50000`, `maxEntriesTotal:50000`, `maxDepth:4`.

| Scenario | measured | entries | reasons | durationMs |
|---|---:|---:|---|---:|
| numeric `now:1`, no clock, default fs | false | 0 | `limit:max-duration` | 11 |
| numeric `now:1`, 4 ms slow fs (deterministic) | false | 0 | `limit:max-duration` | 5 |
| backwards clock (1,000,000 → 0), 20k tree | false | 0 | `limit:max-duration`, `clock-non-monotonic` | 0 |
| mid-scan rollback after 25 ms accrued, 50 ms budget | false | 2 | `limit:max-duration`, `clock-non-monotonic` | 25 |

`now` only sets `generatedAt`; the duration clock is the monotonic default and
is not derived from `now`. A rollback latches unmeasured and never resets
elapsed. Fixtures are temp dirs only.

### F4 — Help promotion validator

Used `validateReviewStore` from `scripts/help-review-promote.mjs` with synthetic
`recordDecision` fixtures built from the real Help source in-memory (no file
write to the real store). Positive control: a valid approve→reject store passes.

| Mutation | Result |
|---|---|
| `decision.note` tampered (event keeps original) | rejected `STORE_EVIDENCE_INCONSISTENT` |
| `decision.sourceVersion` tampered | rejected `STORE_EVIDENCE_INCONSISTENT` |
| two decision events seq swapped (array-last still matches decision) | rejected `STORE_EVIDENCE_INCONSISTENT` |
| event array reversed (seq descends by array position) | rejected `STORE_EVENT_INVALID` |
| non-ISO human time on decision+event (original repro) | rejected `STORE_DECISION_INVALID` |
| non-ISO time on decision only | rejected `STORE_DECISION_INVALID` |
| non-ISO time on event only | rejected `STORE_EVENT_INVALID` |

### F5 — malformed Help review store

Temp copy of the real Help source + store with `articles: []` (pretty-printed
bytes recorded by sha256):

- `loadReviewStore(storePath)` → `STORE_INVALID`, file byte-identical.
- Owner API `GET /api/v1/v7/help/review` and `POST .../decisions` → **503**,
  `ok:false`, `code:'help-review/storage-unavailable'`, `reason:'store-invalid'`,
  no `mutation`, `cache-control:no-store`.
- store bytes unchanged after both requests; dir listing still exactly the two
  temp files (no temp/backup file).

### F6 — scanner directory-identity races

- Control scan (no race): measured, 8 bytes (4 root + 4 sub).
- **Plain lstat/readdir-only wrapper** (W857 original): after `lstat(sub)` it
  `rm -r sub; symlink(outside, sub)`; then scan:
  `measured:false`, `reasons:['error:directory-changed']`,
  `errorCodes:['ECHANGED']`, `bytes:4`, `files:1`, `directories:1`, `entries:2`,
  `symlinksSkipped:0`; `readdir(sub)` never called, no lstat under outside,
  serialized response never contains the outside path.
- **Anchored real fs** (`openSync`/`fstatSync`/`closeSync` exposed): same
  `measured:false`/`ECHANGED`/bytes 4; opens=1, closes=1 (no fd leak).
- **Same-type replacement** via pre-created directory rename
  (`sub → displaced`, `replacement → sub`) with distinct inodes confirmed
  before the race (old 503712315 vs new 503712320): `measured:false`,
  `ECHANGED`, `bytes:4`, replacement's 777-byte file never counted.
- **Residual — ABA window:** see §4.2. W861's dev+ino identity re-verification
  is not an fd-relative traversal; Node has no `openat`/`fstatat`/fd-relative
  `readdir`. This is explicitly not claimed fully closed.

### F7 — MAX_SAFE admission preview arithmetic

Snapshot `{totalBytes:1e12, freeBytes:5e11}` (used 5e11), caches used 300,
`bytes:MAX_SAFE`, policy caches cap 500:

- `requestedBytes` = MAX_SAFE accepted; `projectedDeviceUsedBytes:null`;
  `projectedCategoryBytes:null`; `headroom.deviceBudgetHeadroomBytes:null`;
  `reasons` includes `projection-unsafe-integer`.
- non-null headroom values are safe integers and BigInt-exact
  (`projectedFreeBytes` -9006699254740991; `categoryCapHeadroomBytes`
  -9007199254740791; `freeBytesAboveMinFreeFloor` -9006720729577471).
- `allowed:false` equals pure `evaluateAdmission`; `blocked = !allowed`.
- parser → `{ok:false, code:'storage_admission/invalid_bytes'}` for MAX_SAFE+1;
  report builder throws `StoragePolicyError`; HTTP handler **400**
  `invalid_bytes`; handler MAX_SAFE → **200** with null projection + reason.
- allowed-overflow boundary (snapshot MAX_SAFE, caches cap/budget 1e16, 1 byte
  used): `projectedCategoryBytes:null` + unsafe reason, still
  `allowed:true/blocked:false`; every headroom value null or safe.

## 3. Tests, regression and integrity evidence

| Check | Result | Evidence |
|---|---|---|
| Fresh W864 verification script | **exit 0; 7/7 FIXED, 71/71 checks pass** | `w864-verification.txt`, `verification.json` |
| W857 adversarial audit suite (unchanged) | **17 tests, 17 pass, 0 fail** | `w857-audit-suite.txt` |
| W860 fix suite | **5 tests, 5 pass, 0 fail** | `w860-fix-suite.txt` |
| W861 fix suite | **8 tests, 8 pass, 0 fail** | `w861-fix-suite.txt` |
| W862 fix suite | **8 tests, 8 pass, 0 fail** | `w862-fix-suite.txt` |
| Relevant existing regression batch (27 files: token/budget/storage/Help/outcome/auth/app) | **394 tests, 392 pass, 0 fail, 2 skipped** (opt-in W850 live E2E), exit 0 | `relevant-regression-tests.txt` |
| Original W857 historical repro (unchanged) | **exit 1**, stale buggy expectations; F1–F4 print `NOT REPRODUCED / CHANGED`; crashes at F5 `TypeError: view.articles is not iterable` (API now 503) | `w857-historical-repro.txt` |
| Secret scan | passed, 0 findings | `secret-scan.txt` |
| `git diff --check` / staged `--check` | clean | `diff-check.txt` |
| `node --check` on new script | clean | `node-check.txt` |
| Real Help source/store/prep hashes | unchanged (`0258c2a9…`, `ce055f51…`, `0efab6de…`) | `hashes-before.json`, `hashes-after.json`, `hashes-diff.json` |
| product source / W857 files | **not modified**; `git diff --name-only HEAD` empty for them after the audit-only commit | `untouched-paths.txt`, `new-files.txt` |

Notes:

- The historical W857 repro is intentionally left untouched. It asserts the
  buggy behaviour and prints a static "7 findings reproduced" trailer; with
  corrected code it exits **1** after F4 and crashes in its F5 assertion
  (it indexes `view.articles` on what is now a 503 error body). It is a
  historical document, not a current pass/fail oracle; the fresh W864 script is
  the corrected verification. F6/F7 are covered by the fresh script.
- Skipped in the 394-test batch: the two opt-in W850 live real-default-route
  E2E tests (`SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E=1` required);
  no live host scan and no live browser were run.
- **No reopened finding detected within the rechecked scope:** the unchanged
  17-test W857 invariant suite passes, all three fix suites pass, and the
  394-test relevant batch has 0 failures. This is not a full repo-suite claim.
- Secret scan count in `secret-scan.txt` includes the new untracked audit
  files; no credential value is present. No push/PR/fetch/`gh`.

## 4. Residuals (documented, not passing)

### 4.1 F2 lateral legacy `SELECT *` outcome-economics readers — residual on this head

W860 fixed the F2 symptom (unsafe write validator + atomic insert/read-back +
tolerant token-accounting reader). It did **not** fix other raw `listUsage`
readers. On a project containing a pre-existing legacy `tokens_input=2^53` row,
current HEAD d06b7323 makes:

- `GET /api/v1/outcome-economics/usage?projectId=…` → **400**
- `GET /api/v1/outcome-economics/analytics?projectId=…` → **400**
- `GET /api/v1/outcome-economics/joins?projectId=…` → **400**

with body `{"error":"Value is too large to be represented as a JavaScript number: 9007199254740992"}`.
`productError` maps the node:sqlite failure to 400 (not 500) and echoes the raw
unsafe integer. Captured in `verification.json` → `F2.observations.lateralReadersAfterLegacyRow`.
No W863 outcome-reader fix is present at this head; w863 owns that separately.
This residual does not contradict the fixed token-accounting path (200,
invalidRows counted).

### 4.2 F6 ABA window — residual inherent to path-based traversal

Node on this runtime exposes no `openat`/`fstatat` and no fd-relative
`readdir`; `/dev/fd` is not traversable on macOS. W861 holds an O_NOFOLLOW
directory anchor fd for dev+ino identity and re-verifies before/after each
path-based `readdir` and after each child `lstat`, failing the category closed
on mismatch. A **plain** symlink swap, same-type replacement or anchored race is
detected (verified above). However, a concurrent attacker who completes a
**swap-and-restore (ABA)** fully inside a single syscall window can still make
the check see the original identity. This is not fixed and is not claimed
closed: do not rely on the scanner's measurement while an untrusted writer is
actively racing the same policy root, or move to a native fd-relative
implementation. (Not tested as an exploit here; it follows from the
path-read + verify design.)

### 4.3 Other boundaries

- F1's 200,000-usage-evaluation cap is an intentional, honestly reported bound;
  returned forecasts are complete windows (verified deep-equal to pure
  `forecastBudget`). It is not a residual defect.
- W857 lower-severity observations G1–G5 were not re-adjudicated or changed.
- All fixtures were synthetic/in-memory/temp; no real Help decision or host
  scan was performed. No external network, credentials, spend, Kiorly, or full
  L4 run.

## 5. Files and commit

New files (audit-only; no tracked product file modified):

- `scripts/audit/w864-postfix-verification.mjs`
- `reports/evidence/audit-postfix-recheck-r247/` (README, summary.json,
  verification output/JSON, suite outputs, hashes, diff/secret evidence)
- `docs/implementation/workstreams/w864-audit-postfix-recheck.md` (this file)

Local commit on `swarm/audit-postfix-recheck`; base verified
`d06b73234180954db71bfbc21b938ca357c3fda1`. The audit commit SHA is the branch
HEAD reported to the lead (it is a descendant of that base and adds only the
new audit files above). No push/PR/fetch/`gh`.
