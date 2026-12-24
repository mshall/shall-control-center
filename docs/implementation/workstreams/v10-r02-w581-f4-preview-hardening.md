# V10 R02 — W581-F4 preview_sessions hardening for the isolated restore target

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — addresses the
> W581-F4 Low residual ("other stateful/session-like rows copied verbatim; observed
> `preview_sessions.status='active'`"). **Local commit only; not merged, not independently audited,
> and not a claim that W581-F4 is closed.** W581-F2 remains open; R02/C4 is not qualified/accepted;
> no GO. No full `npm test`, no Keychain/SecureStore/credentials test, no real account/device/
> network/deployment/spend was used.

**Task:** `R02-W581-F4-PREVIEW-HARDENING` · **Worker:** `w659-r02-w581-f4`
**Branch:** `swarm/v10-r02-w581-f4` · **Base:** `a8d7409463345b05e2c06aa75b7eeaae94ac356f` (local-first candidate)
**Worktree:** `.worktrees/worker-659-r02-w581-f4` · **As of:** 2026-12-24 (Asia/Dubai)

## 1. Result in one page

The isolated restore hardening policy now covers **20 tables** (was 19). The new table is
`preview_sessions` — managed preview/computer-use session control state. Before this change an
open preview session was copied verbatim into the restored target (observed `status='active'`);
now every open state is made non-operable while terminal history is preserved exactly.

| Before | After |
|---|---|
| `ISOLATED_RESTORE_HARDENING_TABLES` = 19; `preview_sessions` copied verbatim | 20 tables; `preview_sessions` has a hardening rule with an active-state invariant |
| Restored `preview_sessions.status='active'` stayed operable (agent operation + owner capture/action gates) | `active` / `owner_control` / `paused` become `revoked`, `control_owner='owner'`, `current_operation=NULL`, `ended_at`/`ended_reason` filled via `COALESCE`, `updated_at` stamped |
| Terminal `ended`/`revoked` rows untouched (no rule existed) | Terminal `ended`/`revoked` rows still byte-for-byte untouched (history preserved, including a leftover `current_operation`) |
| preview_* child rows untouched | Still untouched: append-only `preview_events`, owner `preview_annotations` (including `open` review state), `preview_captures`, terminal `preview_actions`/`preview_script_runs` are evidence, not operator state |
| `restoreDrill` evaluator hardening allow-list = 19 tables | `RESTORE_DRILL_HARDENING_TABLES` = 20 (adds `preview_sessions`) so digest-bound hardening evidence is accepted end-to-end |
| Report `hardening.totals.tablesInPolicy` = 19 | 20; `transformations` = 20 entries; `schemaNotes.previewSessions` explains the rule |

### 1.1 The rule (in `apps/local-runtime/src/isolatedRestoreService.js`)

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

- parameters: `[at, 'isolated restore: pending owner reconciliation', at]`.
- invariant: `SELECT COUNT(*) AS c FROM preview_sessions WHERE status IN ('active', 'owner_control', 'paused')` must be 0.
- The schema `CHECK` only allows `active`, `owner_control`, `paused`, `ended`, `revoked`, so the
  invariant covers every non-terminal state. `ended`/`revoked` are terminal in `PreviewService`
  (`#assertOpen`, `assertAgentCanOperate`) and keep their history unchanged.
- The chosen transition mirrors the service's own `revoke()` (`status='revoked'`,
  `control_owner='owner'`, `ended_at`, `ended_reason`, `updated_at`). Existing `ended_at`/
  `ended_reason` on abnormally open rows survive via `COALESCE`.
- Hardening runs in the existing single `BEGIN IMMEDIATE` transaction before sealing; the report
  records `changedRows`/`changedRowDigests` and the existing pre/post snapshot check still rejects
  any change outside the hardening allow-list.

### 1.2 Why the preview_* child tables are not rewritten

| Table | Observation | Decision |
|---|---|---|
| `preview_events` | Append-only (`BEFORE UPDATE`/`BEFORE DELETE` triggers raise `preview_events is append-only`); records real history | Untouched |
| `preview_captures` | Owner-triggered screenshot evidence with paths/URLs; no open state | Untouched |
| `preview_annotations` | `status` is `open`/`resolved` **review** state, not session operability; `open` means an unresolved owner note | Untouched (an `open` annotation remains `open` after restore) |
| `preview_actions` | `status` CHECK only `completed`/`failed`; terminal outcome history | Untouched |
| `preview_script_runs` | `status` CHECK only `completed`/`failed`; terminal outcome history | Untouched |

None of these tables is consulted by `assertAgentCanOperate`, `#assertOpen` or `#browserSession`
to enable an operation, and none carries a pending/runnable state in the current schema. The
session row's `revoked` status blocks every operation gate; `takeover`, `pause`, `resume`,
`returnControl`, `addInstruction` throw (`control state cannot change`); `end` throws
(`revoked preview session cannot be ended`); `revoke` is idempotent; `navigate`, `click`,
`runSteps`, `capture` throw before any browser/capture runner is called.

## 2. Scope — files

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | `preview_sessions` appended to `ISOLATED_RESTORE_HARDENING_TABLES` and to `HARDENING_RULES` (rule + invariant); `schemaNotes.previewSessions`; existing report/receipt/manifest verifier and totals now include it automatically (`tablesInPolicy=20`) |
| `packages/shall-product/src/restoreDrill.js` | `RESTORE_DRILL_HARDENING_TABLES` gains `preview_sessions` (evaluator schema expectation, not a weakened check) |
| `apps/local-runtime/test/v10-r02-w581-f4-preview-hardening.test.js` | **NEW** focused keychain-free test: all 3 open states, 2 terminal states preserved, child tables preserved, operation denial, no mutation outside hardening, report/receipt/manifest/drill pass, post-seal reactivation tamper refused |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js` | expected transformation list gains `['preview_sessions', 0]`; asserts `transformations.length=20` and `tablesInPolicy=20` (fixture seeds no preview rows; `rowsChanged=14` unchanged) |
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js` | main fixture expectations 19→20 transformations/`tablesInPolicy`; asserts `preview_sessions.changedCount=0` there; TEST 6 now seeds an active preview session and asserts it becomes revoked/owner-controlled/ended, with transformation count 1, instead of asserting it stays active |
| `apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js` | hardening-table registry slice and expected transformation list gain `preview_sessions` (0 changed in that fixture) |
| this document | **NEW** handoff |

**Not touched:** ledger rows, `CURRENT_CHECKPOINT.md`, `README`, R01, Help, migration SQL,
dependencies, app/UI source, historical evidence JSON. No remote/push/PR/merge/fetch/gh write.
Only synthetic temp fixtures; the restored runtime is never started.

## 3. Verification performed (all targeted, keychain-free, synthetic temp dirs)

| Command (cwd `apps/local-runtime`) | Result |
|---|---|
| `node --test test/v10-r02-w581-f4-preview-hardening.test.js` | **1 test · 1 pass · 0 fail** |
| `node --test test/v10-r02-isolated-restore-hardening.test.js test/v10-r02-isolated-restore-hardening-wiring-validation.test.js test/v10-r02-restore-durable-jobs-hardening.test.js` | **13 tests · 13 pass · 0 fail** (4 + 6 + 3) |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **141 tests · 138 pass · 3 skipped (opt-in env-gated) · 0 fail** |
| same 3 opt-in files with their env flags and evidence output redirected to a temp path: `SHALL_V10_R02_BACKUP_DRILL=1`, `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1` | **3 tests · 3 pass · 0 fail** |
| `node --test ../../../packages/shall-product/test/restoreDrill.test.js` (from `apps/local-runtime`) | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (repo root) | **passed: 2359 tracked text files, 0 findings** |
| `git diff --check` | clean |

Note on counts: in the W581 end-to-end fixture the report logs `tablesInPolicy=20`,
`tablesChanged=13`, `rowsChanged=20`, `invariantsChecked=19` (the lazily created watchdog table
is absent there, so its invariant is skipped; preview_sessions adds one checked invariant).
The new focused fixture reports `tablesInPolicy=20`, `tablesChanged=1`, `rowsChanged=3` and the
exact changed ids for the active/owner_control/paused sessions.

### 3.1 What the focused test proves

- Seeds real `PreviewService` sessions in all five statuses: `active`, `owner_control`
  (via `takeover`), `paused` (via `pause`, **with pre-existing `ended_at`/`ended_reason`** to
  exercise `COALESCE`), `ended` (via `end`) and `revoked` (via `revoke`).
- Seeds child evidence: `preview_events` created by the service, a capture, an `open`
  annotation, a completed action and a completed script run.
- After restore: open rows are `revoked`, `control_owner='owner'`, `current_operation=NULL`,
  `updated_at=restore time`, `ended_at`/`ended_reason` filled (or the prior open values
  preserved for paused); zero rows remain `status IN ('active','owner_control','paused')`.
- Terminal `ended`/`revoked` rows equal their pre-restore snapshot byte-for-byte (including
  `current_operation` still holding prior text and the ended row's `control_owner='agent'`).
- All five child preview tables equal their pre-restore snapshots exactly.
- Every table outside `ISOLATED_RESTORE_HARDENING_TABLES` and `EXCLUDED_TABLE_ROWS` is
  identical between source and restored manifests; `verifyServiceRestoreHardening` accepts the
  preview change only as digest-bound claims.
- `evaluateServiceRestoreEvidence` returns `pass` with 0 blockers; `verifyRestoreAuditChain` and
  `verifyRestoreRuntimeManifest` pass before and after the denial attempts.
- On a **read-only** target connection, `PreviewService` denies `assertAgentCanOperate`,
  `takeover`, `returnControl`, `pause`, `resume`, `addInstruction`, `end`, `navigate`,
  `runSteps`, `capture` for all three formerly-open rows; no browser/capture runner is invoked;
  `revoke` is an idempotent no-op; no preview table changes after all attempts.
- Post-seal tamper: re-activating a restored preview session in a copied target makes
  `verifyRestoreRuntimeManifest` throw `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`.

## 4. Honest limits / remaining gaps

- **W581-F4 is NOT claimed closed here.** This is a local-first worktree commit; it awaits
  independent audit/validation and the Lead's integration. Ledger rows, CP, R01, README/Help
  were deliberately not flipped.
- **W581-F2 (unkeyed SHA-256 seals) remains OPEN.** No change.
- **R02/C4 is not qualified or accepted; no GO.** No production release claim.
- **Other stateful/session-like tables remain outside the 20-table policy** and are still copied
  verbatim: `device_policies`, `project_devices`, `goal_approvals`, etc. This task audited only
  the preview session/control state named in W581-F4; it makes no claim about those tables.
- **preview_* child rows are preserved as evidence, not neutralised.** This is deliberate for
  the current schema: events are append-only; annotations' `open` status is review state;
  captures/actions/script runs are history and terminal only. If a future migration adds a
  pending/runnable child state or an operability gate that reads a child table, a new rule is
  needed. No child table currently gates an operation.
- **Existing historical evidence JSON** under `reports/evidence` still records the earlier
  19-table/active-preview observations; it was not rewritten. This document records the new
  behaviour.
- Full `npm test`/full macOS suite and any real Keychain/SecureStore/account/device/network/
  deployment path were intentionally not run. The three Chromium/account-security validation
  files were excluded from the keychain-free R02 run.
