# V10 R02 — W581-F4 independent audit of w659 preview_sessions hardening

> **Status:** `PASS_WITH_FINDINGS` — the w659 preview_sessions hardening is independently reproduced; **no product, test or evidence defect was found in the audited commit**. One **Low pre-existing documentation wording finding** (`W661-F1`) and one **Info bookkeeping observation** (`W661-F2`) are outside the subject diff and do not change the code verdict. **AI independent audit — NOT R02/C4 acceptance or qualification; NOT a release GO.** W581-F2 remains OPEN; W581-F4 remains OPEN as a whole; the declared-fixed W581-F3 behaviour is unaffected.
>
> **Task:** `R02-W581-F4-INDEPENDENT-AUDIT` · **Worker:** `w661-r02-f4-audit` (replacement for w660)
> **Subject (read-only):** `03c7fb8856066bf62e4e47fec333b5cc29fd9780` — w659 `fix(runtime): harden preview_sessions on isolated restore (W581-F4)`
> **Base:** `a8d7409463345b05e2c06aa75b7eeaae94ac356f` · **Branch:** `swarm/v10-r02-f4-independent-audit`
> **Worktree:** `.worktrees/worker-660-r02-f4-audit` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Local-first steer:** local-only, no push/PR/merge/fetch/remote/gh writes; only `mshall/shall-control-center`; no Kiorly; zero spend; no credentials/live devices/network/system/deploy/releases; Keychain STOP (targeted keychain-free only); synthetic temp SQLite fixtures only.

## 1. Verdict and findings

**Verdict: `PASS_WITH_FINDINGS`** for the declared w659 slice. Every required W581-F4 verification
point below passed in a new independent test (`2/2`) and in the relevant keychain-free regression
matrices. No product change was made by this audit.

| Issue | Severity | Introduced by w659? | Finding | Recommendation |
|---|---|---|---|---|
| `W661-F1` | **Low** — documentation accuracy | **No** (present at base `a8d74094`) | `docs/implementation/workstreams/v10-local-first-steer-2026-12-24.md:40` labels **W581-F4** as "legacy/missing account rejection". The ledger's W581-F4 row (`docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md:441`) instead defines it as other stateful/session-like rows copied (observed `preview_sessions.status='active'`). The w659 doc and this audit use the ledger definition. | Lead should correct the steer wording during rebaseline to match the ledger. Do **not** close W581-F4 on this slice; only `preview_sessions` was hardened. |
| `W661-F2` | **Info** — pre-existing bookkeeping | **No** | The ledger still marks `W581-F3` **OPEN** (`HIGH_FINDINGS_REMEDIATION_LEDGER.md:440`) and the ledger/checkpoint still describe **19** hardening tables (`CURRENT_CHECKPOINT.md:46`, `:63`, `:81`), while independent F3 records say its declared vector is fixed and w659 now adds the 20th local table. w659 was forbidden to edit these files. | Lead/integrator should rebaseline ledger/CP/R01 counts and F3/F4 rows after accepting this local commit. This audit deliberately leaves them untouched. |

No other finding was identified in the audited diff. In particular, no product, test, schema, report,
receipt, manifest or evaluator defect was found. The new audit test and this document are the only
changes made by this audit (plus the optional evidence JSON).

## 2. Subject diff reviewed

`git diff --name-status a8d74094..03c7fb88` (7 files, +608/−18):

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | Adds `preview_sessions` to the 20-table policy; adds the UPDATE rule + invariant + `schemaNotes.previewSessions`. No other product logic changed. |
| `packages/shall-product/src/restoreDrill.js` | Adds `preview_sessions` to `RESTORE_DRILL_HARDENING_TABLES` (evaluator allow-list = 20). |
| `apps/local-runtime/test/v10-r02-w581-f4-preview-hardening.test.js` | New focused worker test (read and reproduced; not modified by this audit). |
| `docs/implementation/workstreams/v10-r02-w581-f4-preview-hardening.md` | New worker handoff. |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js` | Count/list expectation 19→20; adds `['preview_sessions', 0]`. |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js` | Count/list expectation 19→20; its existing preview fixture row is now expected revoked/owner-controlled; TEST 6 renamed/discloses the 20-table policy. |
| `apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js` | Registry slice and expected transformation list 19→20 (`preview_sessions`, 0 changed there). |

The rule under audit:

```sql
UPDATE preview_sessions SET
  status = 'revoked',
  control_owner = 'owner',
  current_operation = NULL,
  ended_at = COALESCE(ended_at, ?),
  ended_reason = COALESCE(ended_reason, ?),
  updated_at = ?
WHERE status IN ('active', 'owner_control', 'paused')
```

with parameters `[at, 'isolated restore: pending owner reconciliation', at]` and invariant
`COUNT(*) WHERE status IN ('active','owner_control','paused') = 0`.

The schema CHECK (migration `0034_preview_sessions.sql`) permits exactly
`active|owner_control|paused|ended|revoked`; `ended`/`revoked` are terminal for
`PreviewService.#assertOpen`. The worker did not edit existing product rules for any other table.

## 3. What the independent audit verified

The new test is
`apps/local-runtime/test/v10-r02-w581-f4-independent-audit.test.js`. It builds its own fixture; it
does not import or derive from the w659 test.

Independent fixture: synthetic temp DB (all migrations), profile files `brand.json` +
`attachments/note.txt`, real `PreviewService` sessions, real outbox schema (`OUTBOX_SCHEMA_SQL`),
account-security ledger, and (second test) the real lazy watchdog table. 8 preview sessions cover
**6 non-terminal rows** and both terminals:

- `active` + `control_owner=agent`; `active` + `control_owner=owner`;
- `owner_control` with leftover non-null `current_operation` text;
- `paused` with both ended fields pre-set, with only `ended_at` pre-set, and with only `ended_reason`
  pre-set (exercises both COALESCE branches);
- terminal `ended` and terminal `revoked`, each with leftover `current_operation` history.

Child evidence: `preview_events` from real service calls; 2 captures; 2 annotations (`open`,
`resolved`); 2 actions (`completed`, `failed`, with `blocked_json`); 2 script runs
(`completed`, `failed`, with `blocked_json`). Residual out-of-policy rows:
`device_policies` + `project_devices` (referencing an already-revoked device so it is unchanged).

| Required check | Independent result |
|---|---|
| 20-table policy / evaluator expects `preview_sessions` | **PASS** — both exports are 20 unique entries with equal sets; `preview_sessions` in both and **not** in `EXCLUDED_TABLE_ROWS`; all five child preview tables are excluded from the policy allow-list. |
| All non-terminal states → revoked / owner / `current_operation=NULL` / COALESCE ended fields / `updated_at` | **PASS** — all 6 open rows satisfy every field. Only the six documented columns differ; every other column equals source (e.g. `last_activity_at`, `current_url`, auth scope). `pausedBoth` preserves both prior fields; `pausedAtOnly` keeps `ended_at` and fills only reason; `pausedReasonOnly` fills only `ended_at`. Also verified `active` rows with no owner-control precondition are covered (owner and agent). |
| Terminal history byte-identical | **PASS** — terminal `ended` and `revoked` rows deep-equal their source rows, including `control_owner='agent'` on the ended row and leftover `current_operation` on both. |
| Child preview tables unchanged and not operable state | **PASS** — all 5 child tables deep-equal source; open annotation remains open; terminal action/script outcomes unchanged; events non-empty; none is in the policy allow-list or report transformations. |
| Actual `PreviewService` denies operations on restored rows | **PASS** — on a **read-only** target DB, for all 6 formerly-open ids: `assertAgentCanOperate` (correct + different agent) throws; `takeover`, `returnControl`, `pause`, `resume`, `addInstruction` throw `control state cannot change`; `end` throws `revoked preview session cannot be ended`; `navigate`, `click`, `runSteps`, `capture` reject `requires an active session`; `revoke` returns revoked (idempotent). No action/capture/script runner was called and every preview table snapshot was unchanged after the attempts. |
| `verifyServiceRestoreHardening` and `evaluateServiceRestoreEvidence` | **PASS** — `verifyServiceRestoreHardening` is `ok:true` with no problems and `rowsChanged=6`, only `preview_sessions` in transformations; full adapter→restoreDrill evaluation is `verdict:'pass'`, `ok:true`, **0 blockers**, `checks.data.hardening.rowsChanged=6`, one hardening transformation (`preview_sessions`). |
| Report / receipt / manifest counts and claims honest | **PASS** — `tablesInPolicy=20`; 20 transformation entries, one per policy table; only `watchdog_recovery_checkpoints` is honestly `present:false` in the migrate+outbox fixture (19 invariants checked); `tablesChanged=1`, `rowsChanged=6`, changed ids exactly the 6 open ids, `changedCount===changedRows.length`, digest count matches, no other table has changed rows; receipt totals deep-equal report totals and receipt transformations mirror ids; `changedRowDigests` match source/target manifest SHA-256 and bytes; manifest has `preview_sessions` 8 rows and table count equals target manifest; manifest seal is still unkeyed SHA-256 canonical-json (no signature). |
| No other table mutated | **PASS** — across all actual tables, after excluding the documented excluded-row tables, the only changed comparable table is `['preview_sessions']`. Every other hardening table is unchanged in this fixture; `device_policies` and `project_devices` residual rows are byte-identical. |
| Post-seal reactivation / tamper detected | **PASS** — after restore, reactivating a restored preview in a copied target throws `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` from the authoritative verifier (audit chain itself still passes); editing report `tablesInPolicy` breaks `verifyRestoreRuntimeManifest`/`verifyRestoreAuditChain` with `ERR_RESTORE_AUDIT_TAMPERED`. |
| SQL / invariant fail-closed | **PASS** — a `BEFORE UPDATE` synthetic trigger aborting the preview UPDATE makes restore throw `ERR_RESTORE_HARDENING_FAILED` with "rolled back" and removes the target. An `AFTER UPDATE` synthetic trigger reopening all six rows leaves the invariant count 6, restore throws `ERR_RESTORE_HARDENING_FAILED` (`preview_sessions left 6 active/unsafe row(s)`) and removes the target. A clean archive still restores afterwards. |
| No missing-table count regressions | **PASS** — with real outbox and migrate-only (no watchdog): 20 transformations, 19 present, `invariantsChecked=19`. With real outbox + real watchdog open checkpoint: all 20 present, 20 transformations all `present:true`, `invariantsChecked=20`, `tablesChanged=2`, `rowsChanged=7` (6 preview + 1 watchdog); watchdog status becomes `lost`. |
| W581-F2 open / W581-F3 unaffected / W581-F4 scope / no GO | **PASS** — no seal-signing code changed; ledger/CP still OPEN or non-qualified; W581-F3 scanner code not in diff and its test files pass in the full keychain-free R02 matrix; w659 doc explicitly says F4 is not closed and other stateful tables remain; no R02/C4 acceptance or GO is claimed anywhere by this commit. |
| W581-F4 residual tables outside policy documented, not overclaimed | **PASS (scope honesty)** — w659 §4 names `device_policies`, `project_devices`, `goal_approvals` etc. as outside the 20-table policy and copied verbatim; it makes no closure claim. This audit confirmed those three exist and are absent from both policy lists; it seeded and preserved the first two. `goal_approvals` was present but empty and not populated; the residual class is not claimed exhaustively audited. |

## 4. Commands and results

All commands below ran in the assigned worktree, keychain-free, with synthetic temp fixtures only.

| Command | Result |
|---|---|
| `node --test test/v10-r02-w581-f4-independent-audit.test.js` (cwd `apps/local-runtime`) | **2 tests · 2 pass · 0 fail** (≈2.6 s) |
| `node --test test/v10-r02-w581-f4-preview-hardening.test.js test/v10-r02-isolated-restore-hardening.test.js test/v10-r02-isolated-restore-hardening-wiring-validation.test.js test/v10-r02-restore-durable-jobs-hardening.test.js` | **14 tests · 14 pass · 0 fail** (includes w659's 1 test; 13 from the three modified/related hardening files) |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **26 files · 143 tests · 140 pass · 3 skipped (opt-in env-gated) · 0 fail** (includes this audit's 2 new tests; w659's original matrix is therefore 141/138/3 — matches its doc) |
| Same 3 opt-in files with their env flags (`SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1`); evidence redirected to a temp workspace path and removed before commit | **3 tests · 3 pass · 0 fail** |
| `node --test ../../../packages/shall-product/test/restoreDrill.test.js` (from `apps/local-runtime`) | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root, after staging the new files) | **passed** — 2363 tracked text files, 0 findings (current tree only) |
| `git diff --check` (plus staged/new-file check) | clean |

The 3 skipped tests in the main matrix are exactly the env-gated tests that pass with flags above.
The three Chromium/account-security validation files were not run (keychain/browser scope is outside
this steer). No full `npm test` / full macOS suite was run.

## 5. Recorded limits and follow-ups

- **W581-F2 remains OPEN.** Restore/report/receipt/runtime-manifest seals are unkeyed SHA-256
  consistency checks; tested report tamper/re-activation is detected only because the attacker did
  not consistently rewrite every artifact. This commit does not change that.
- **W581-F3 is unaffected.** Its scanner code is not in the diff; all W581-F3 value-scan/fix tests are
  in the passing keychain-free R02 matrix. The ledger still says OPEN (pre-existing `W661-F2`).
- **W581-F4 remains OPEN as a whole.** This commit hardens only `preview_sessions`; its doc and this
  audit both say so. Other stateful/session-like rows remain copied verbatim, including
  `device_policies`, `project_devices`, `goal_approvals` and other goal/mission/autopilot child
  tables. This audit did not seed every residual table and does not claim they are harmless.
- **No R02/C4 qualification, acceptance, production release or GO.** No flags, ledger rows, R01,
  README/Help or CP were changed. Restored runtime was never started; no live data, device,
  credential, network or remote was touched.
- **Pre-existing documentation drift** (`W661-F1` F4 label; `W661-F2` ledger/CP counts and F3 status)
  needs the Lead's post-integration rebaseline; this audit does not edit existing docs or ledger.
- **Test coverage note (not a defect):** w659's focused test passes and its count assertions are
  consistent, but it does not explicitly construct SQL/invariant failure or the fully-present
  20-table case; this new independent test does. Porting those assertions into the worker test is
  optional follow-up, not required for the code verdict.

## 6. Files added by this audit

| Path | Purpose |
|---|---|
| `apps/local-runtime/test/v10-r02-w581-f4-independent-audit.test.js` | New independent 2-test audit fixture (no product/existing-test edit). |
| `docs/implementation/workstreams/v10-r02-w581-f4-independent-audit.md` | This verdict/evidence record. |
| `reports/evidence/v10-r02-w581-f4-independent-audit-2026-12-24.json` | Optional machine-readable evidence summary (verdict, subject SHAs, assertions, test results). |
