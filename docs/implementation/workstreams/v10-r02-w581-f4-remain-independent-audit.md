# V10 R02 — W581-F4 independent audit of w680's remaining 6-table hardening

> **Status:** `PASS_WITH_FINDINGS` — the w680 slice is independently reproduced and the 26-table
> policy behaves as declared. **No product-code, test-assertion or evidence-binding defect was found
> in the audited commit.** One **Low** residual finding (`W683-F1`, pre-existing app default plus an
> overstated doc sentence about it) and two **Info** observations (`W683-F2` handoff export wording,
> `W683-F3` stale "20-table" test wording) are recorded below; none changes the verdict on the six
> implemented rules. **W581-F4 remains OPEN as a whole** (15 class-R tables and the immutable
> `goal_approvals` residual are not hardened); **W581-F2 remains OPEN**; **W581-F3 is unaffected**.
> **AI independent audit — NOT R02/C4 acceptance or qualification; NOT a release GO.**
>
> **Task:** `R02-W581-F4-REMAINDER-AUDIT` · **Worker:** `w683-r02-f4-remain-audit`
> **Subject (read-only):** `cd2a2214cbafd86343b6961a101d24a160959668` — w680 `fix(runtime): harden remaining restore authority state (W581-F4)`
> **Base:** `fe752de864b30dff008ce35901b0619ecadb8e49` · **Branch:** `swarm/r02-f4-remain-audit`
> **Worktree:** `.worktrees/worker-683-r02-f4-remain-audit` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Local-first steer:** local-only; no push/PR/merge/remote/fetch/gh; zero spend; no credentials,
> live data, devices, network, deploy; Keychain STOP; synthetic temp SQLite fixtures only. The only
> files added by this audit are the new independent test and this document.
>
> **Post-audit follow-up (worker `w691-proactive-restore`, 2026-12-24):** `W683-F1` is addressed on
> branch `swarm/proactive-restore-failsafe` (base `0513f919f1e58dea0c9bc4e582ad439618583466`) by a
> fail-closed boot predicate in `app.js`: the proactive scheduler auto-arms only from an explicit
> present `enabled=1` row, so an absent row stays disabled and the `interval>0` fallback is gone.
> The findings above describe the audited commit and remain the audit record; this note does not
> change the audit verdict. W581-F4 is still NOT closed. See
> `v10-r02-w683-f1-proactive-restore-failsafe.md`.

## 1. Verdict and findings

**Verdict: `PASS_WITH_FINDINGS` for the w680 declared slice.** All six added rules, the registry
equality, the 133-table classification, row-count/digest/count claims, real-service denial and the
fail-closed/tamper boundaries were independently reproduced in a new test (2/2 pass) on an
independent fixture, plus the relevant keychain-free regression matrices. No product change was
made by this audit and no existing test or doc was edited.

| Issue | Severity | Introduced by w680? | Finding | Recommendation |
|---|---|---|---|---|
| `W683-F1` | **Low** — residual / doc overstatement | **No** (pre-existing app default; w680 doc reiterates it) | The `proactive_scan_settings` rule disables a **present** `enabled=1` row, but `migrate()` never seeds a row. At boot `app.js:966-969` falls back to `proactiveScheduleInitiallyEnabled = Number(effectiveProactiveInterval) > 0` when the row is absent, with `proactiveScanIntervalMs` default `300000` (`app.js:674`), and `app.js:16181` then calls `proactiveScheduler.start()`. So a backup that never stored a settings row (nothing to UPDATE, invariant trivially 0) still auto-arms the proactive scheduler on restored boot. `docs/implementation/workstreams/v10-r02-w581-f4-remaining.md:26` says "the scheduler cannot auto-arm on restored boot" without that qualification. | Keep the rule (it correctly covers every stored enabled row). In a follow-up, either make restored-target boot require an explicit row (default-off when absent) or explicitly seed a disabled row inside the hardening transaction with a documented row-count exception — do not claim unconditional "cannot auto-arm". Record as a W581-F4 residual. |
| `W683-F2` | **Info** — wording / pre-existing read behaviour | **No** | `HandoffService.exportMarkdown()` (`packages/shall-providers/src/discovery.js:538-554`) has no status gate, so a restored, hardened `cancelled` handoff is still readable/exportable by an explicit owner call (`importResult` correctly refuses it: line 560). This is read-only manual content, not execution authority; the hardening claim "no open handoff" is true for status/import, but should not be read as "unexportable". | Keep behaviour; clarify wording to "cancelled (not importable)" rather than "no longer exportable". Optional future gate if product wants cancellation to hide the package. |
| `W683-F3` | **Info** — documentation wording in a touched test | **Yes (comment/title only)** | `apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js` still says "now 20-table" at `:1407`, "20-table hardening revokes…" in the test title at `:1411`, and "20-table policy reports it" at `:1464`, while its assertions now require **26** (`:1489`). Cosmetic only; all assertions passed. | Fix the three wording lines at the next touch; no behaviour change. |

Notes on semantics that are **not** findings:

- `permission_proposals` hardening deliberately overwrites `state` on an owner-approved but
  unconsumed row (`approved` → `rejected`) because the schema CHECK has no `expired` value. The
  original decision time/actor/note and `permission_events` rows are preserved and the restore
  reason is appended, so the claim "history preserved" is true for the actor/time/note/event history
  but not literally for `state`. The new doc already says "pending/approved unconsumed become
  rejected"; do not read it as "an approved decision stays approved".
- The device/provider "never-matching" sentinels are chosen constants, not mathematically
  unmatchable: `DeviceService.checkLocalPolicy` compares exact path / `sentinel/`-prefixed paths and
  exact provider strings. A restored job that literally uses the sentinel string could satisfy the
  secondary grant check. The primary gate is `devices.state='revoked'` (verified denied on the
  restored target); after a future owner un-revoke the old real grants are still refused (verified
  on a writable copy). Treat the sentinel as a pragmatic deny, not a cryptographic guarantee.

## 2. Subject diff reviewed

`git diff --name-status fe752de8..cd2a2214` — 9 files, +1198/−60. Product/behaviour files:

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | `ISOLATED_RESTORE_HARDENING_TABLES` 20→26; six rules + invariants + sentinel constants; `schemaNotes` entries; `tableRowDigestMap(table, idColumn=null)` synthetic manifest-compatible ids (used only by `project_devices`); `idColumn` presence check uses `Object.hasOwn`. No seed/signing/value-scan change. |
| `packages/shall-product/src/restoreDrill.js` | `RESTORE_DRILL_HARDENING_TABLES` gains the same six names (26). |
| tests/docs | w680's focused test, doc, and count/list updates to existing hardening tests. This audit did not import or modify the worker test. |

`goal_approvals` is correctly **not** in either policy list; the two append-only triggers survive
and still abort UPDATE/DELETE (verified on a writable copy). Preview child evidence
(`preview_events/captures/annotations/actions/script_runs`) also stays outside both lists.

## 3. What the independent audit verified

New test: `apps/local-runtime/test/v10-r02-w581-f4-remain-independent-audit.test.js` (2 tests).
It builds its own fixture; it does not import the worker's remaining-hardening test or copy its
assertions.

**Independent fixture (migrate-only, no watchdog/outbox rows):** synthetic temp DB with all
migrations, two projects, account-security ledger, and:

- 4 devices: `dev_a` online with old grants, `dev_b` online with `[]` paths/providers (source would
  allow anything), `dev_c` already revoked with old grants, `dev_d` already revoked at sentinel.
  It asserts on the SOURCE that `DeviceService.checkLocalPolicy(dev_b, /synthetic/anything, any)`
  returns `allowed:true`, proving `[]` is unrestricted and why the sentinel is needed.
- 4 `device_policies` (old grants, empty arrays, old grants on revoked device, already sentinel),
  5 `project_devices` rows (3 non-empty permissions, 2 already `'{}'`), across `p1`/`p2`.
- 5 permission proposals via real `PermissionService`: valid pending, expired pending
  (storedState still `pending`), approved-unconsumed, consumed, rejected.
- 5 plugins via real `PluginService` (enabled, suspended‑but‑enabled=1, disabled, installed,
  installed‑but‑enabled=1 synthetic legacy mix), with manifests/config/permissions/versions/events.
- 1 enabled `proactive_scan_settings` (`interval_ms=45000`), 3 handoffs (ready/imported/cancelled)
  and one paused goal with an `approved` resume decision via real `GoalService`.

| Required check | Independent result |
|---|---|
| Both registries 26, equal sets, 6 additions, unique; `goal_approvals` + preview children excluded | **PASS** — both arrays 26 unique, set-equal; six new names in both and not in `EXCLUDED_TABLE_ROWS`; `goal_approvals` absent from both; preview children absent. |
| 133 remaining tables classified in the doc; 15 residual class-R | **PASS** — fresh `migrate()` has **172** tables = `schema_migrations` + 171 data tables; 26 policy (24 migration + outbox/watchdog runtime) + 14 row-excluded + **133** remain; doc appendix has exactly 133 unique names equal to the fresh-schema remainder; classes **H50/P41/C18/R15/I5/A3/F1**; the 15 R names match the doc list and none is in the policy. |
| Six rules and counts | **PASS** — 26 transformations (all 26 unique), `tablesInPolicy=26`, `invariantsChecked=24` (outbox/watchdog absent), `tablesChanged=7`, `rowsChanged=16`: devices 2, device_policies 3, project_devices 3, permission_proposals 3, proactive_scan_settings 1, agent_handoffs 1, plugins 3. Receipt totals equal report totals; `report.dataComparison.hardening.*` matches. |
| device_policies: sentinels, not `[]`; exec limits kept | **PASS** — all four rows end at `["/__shall-isolated-restore-denied__"]` / `["shall-isolated-restore-denied-provider"]`; `exec_limits_json` byte-equal source for every row; `dev_d` already at sentinel is unchanged. Only the two grant columns changed. `[]` rows were updated too. |
| project_devices: `permissions_json='{}'`, mapping retained, synthetic ids | **PASS** — 5 rows remain, `(project_id,device_id)` set unchanged, permissions all `'{}'`; each row only changed `permissions_json`. Independent sorted-JSON id calculation gives changed ids `['row:0','row:2','row:3']`; report matches. Manifest-derived changed ids/digests match report. |
| permission_proposals pending/approved unconsumed → rejected; history preserved | **PASS** — valid pending, expired pending and approved-unconsumed became `rejected` (only `state`,`decided_at`,`decided_by`,`decision_note` changed). Pending rows got `decided_at=RESTORE_ISO`, `decided_by='isolated-restore'`, note=reason; approved retains original `decided_at`/`decided_by='u1'` and note gets ` | reason` appended. Consumed (state approved+consumed_at) and pre-rejected rows are byte-identical; `permission_events` unchanged. |
| proactive_scan_settings enabled=0 | **PASS (present-row case)** — row becomes `enabled=0`, `interval_ms=45000` preserved, `updated_at=RESTORE_ISO`. Boot predicate `saved ? Boolean(saved.enabled) : interval>0` evaluates false. **Absent-row gap is W683-F1.** |
| agent_handoffs ready→cancelled preserving history | **PASS** — only `status`,`updated_at` changed on ready row; package text retained; imported (result text) and cancelled rows byte-identical. Real `HandoffService` sees ready count 0, import/cancel refuse it. (Export still allowed: W683-F2 Info.) |
| plugins enabled→disabled preserving suspended/manifests | **PASS** — enabled/suspended(enabled=1)/installed(enabled=1) → enabled 0; `state='enabled'`→`disabled`, suspended stays suspended, installed stays installed; only `enabled`,`state`,`updated_at` changed. disabled/installed rows unchanged; manifest/config/permissions preserved; `plugin_versions`/`plugin_events` preserved. |
| goal_approvals not added; append-only preserved | **PASS** — no transformation entry and absent from both lists; approval row deep-equals source; both triggers present; UPDATE on a writable copy still throws `goal_approvals is append-only`. Real `GoalService.get` on the restored target sees the goal `paused`. |
| Digests | **PASS** — for every policy table, independently recomputed manifest diff equals report `changedRows`; every changed row's `beforeSha256/beforeBytes/afterSha256/afterBytes` equals the source/target manifest row. For `project_devices`, manifest ids `row:0..4` equal sorted-JSON indexing; report `row:0,row:2,row:3` sha256/bytes equal `sha256(JSON string)` of the right pre/post rows. |
| No unintended tables/rows changed | **PASS** — all-table snapshot excluding only `EXCLUDED_TABLE_ROWS`: exactly the 7 expected tables differ; all other hardening tables (0 rows changed in fixture) and all out-of-policy tables are byte-identical; table set unchanged. |
| Real services deny on the restored target | **PASS** — read-only target: `PermissionService.getProposal` sees rejected (pending list empty; `claimManualProposal`/`decideProposal(approve_once)` throw); `DeviceService.checkLocalPolicy` denies revoked devices; `PluginService.assertPermission` throws "plugin is not enabled"; `HandoffService.importResult` rejects cancelled ready row and summary counts ready=0. On a writable copy after owner un-revokes devices, old path/child path/old+arbitrary provider and `dev_b` previously-empty grants are all denied (`path outside authorized scope` / `provider not permitted`). Explicit owner re-enable of a plugin works only with permission acknowledgement. |
| Report/receipt/manifest/evaluator, counts, seal | **PASS** — `verifyServiceRestoreHardening` ok with 16 rows, 7 changed transformations; full adapter→restoreDrill `evaluateServiceRestoreEvidence` verdict `pass`, 0 blockers, `checks.data.hardening.rowsChanged=16`; `verifyRestoreAuditChain`/`verifyRestoreRuntimeManifest` ok. Seal is still unkeyed sha256/canonicalJson with no `signature` field (W581-F2 untouched). |
| Fail-closed (new rules) | **PASS** — (a) BEFORE UPDATE abort on `permission_proposals` → `ERR_RESTORE_HARDENING_FAILED`, target dir removed; (b) AFTER UPDATE reopening `plugins` → invariant failure "plugins left … active/unsafe row(s)", target removed; (c) AFTER UPDATE inserting an `agent_handoffs` row → "changed the row count", target removed. Clean retry after trigger removal restores with 16 changed rows. |
| Tamper / post-seal | **PASS** — editing a restored `device_policies` row back to old grants or a `plugins` row back to enabled throws `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED` while `verifyRestoreAuditChain` still passes; editing report `hardening.totals.rowsChanged` breaks both manifest and audit chain with `ERR_RESTORE_AUDIT_TAMPERED`. Forging a report that omits the `project_devices` transformation (totals rebalanced) is rejected by `verifyServiceRestoreHardening` with `restore_hardening_changed_rows_mismatch:project_devices`. |
| W581-F3 boundary | **PASS** — a credential-shaped JSON value placed in `plugins.config_json` (a newly hardened table) is refused by `restoreFullDatabaseBackup` with `ERR_RESTORE_CREDENTIAL_VALUE_DETECTED`, naming `plugins.config_json` / `$.api_key` without echoing the value; no target is published. Removing the probe restores cleanly again. Value-scan source was not in the diff. |

## 4. Commands and results

All ran in the assigned worktree, keychain-free, synthetic temp fixtures only.

| Command (cwd `apps/local-runtime` unless noted) | Result |
|---|---|
| `node --test test/v10-r02-w581-f4-remain-independent-audit.test.js` | **2 tests · 2 pass · 0 fail** |
| `node --test test/v10-r02-w581-f4-remain-independent-audit.test.js test/v10-r02-w581-f4-remaining-hardening.test.js test/v10-r02-w581-f4-preview-hardening.test.js test/v10-r02-w581-f4-independent-audit.test.js test/v10-r02-isolated-restore-hardening.test.js test/v10-r02-isolated-restore-hardening-wiring-validation.test.js test/v10-r02-restore-durable-jobs-hardening.test.js test/v10-r02-isolated-restore.test.js test/v10-r02-restore-evidence-contract.test.js test/v10-r02-restore-drill-real-receipts.test.js test/v10-r02-authoritative-restore-verifier.test.js test/v10-r02-backup-restore-runtime.test.js` | **27 tests · 25 pass · 2 skipped (opt-in env-gated) · 0 fail** |
| `node --test $(ls test/v10-r02-*.test.js \| grep -v -E 'account-security-browser-e2e\|account-security-runtime-ui-validation\|account-terminal-rtl-validation')` | **154 tests · 151 pass · 3 skipped (opt-in env-gated) · 0 fail** (w680's reported 152/149/3 + this audit's 2) |
| `node --test packages/shall-product/test/restoreDrill.test.js` (from repo root) | **42 tests · 42 pass · 0 fail** |
| `node scripts/secret-scan.mjs` (after staging the new files) | **passed: 2404 tracked text files, 0 findings** (current tree only) |
| `git diff --check` | clean |

The three skipped tests are the existing opt-in env-gated files (`SHALL_V10_R02_BACKUP_DRILL=1`,
`SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1`, `SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1`); they were
not enabled here. No full `npm test`, no Chromium/account-security browser validation, no Keychain
or real account/device/network/deployment was used.

## 5. Honest limits / remaining gaps

- **W581-F4 remains OPEN.** This audit only validates the six added rules; it does not close W581-F4.
  The 15 class-R tables remain copied verbatim (list verified from the doc/fresh schema), including
  licensing/entitlement, routing, providers/integrations and economic/game state.
- **goal_approvals immutable-history residual remains** (as w680 §1.1): a restored paused goal with
  an approved decision for its current revision can satisfy a later explicit owner resume; the goal
  rule leaves it paused + dispatch-frozen and old-revision approvals are inert. Not claimed fixed.
- **W683-F1** (absent `proactive_scan_settings` row defaults to auto-enabled scheduler at boot) is
  a residual. W680's present-row rule is correct but its doc sentence is too broad.
- **W581-F2 remains OPEN** — restore/report/receipt/runtime-manifest seals are unkeyed SHA-256
  consistency checks; post-seal tamper is detected because the attacker did not consistently rewrite
  every artifact. No signing code changed.
- **W581-F3 unaffected** — scanner/value-scan source is not in the diff; the new-table F3 probe
  refused the restore without echoing the value.
- **Identity/account boundary unchanged**: users/org_members/organizations/tenants/workspaces are
  not hardened (class I); sessions/pairing tokens/accounts etc. remain row-excluded. No credential
  or Keychain data involved.
- **Preview_* children remain preserved evidence**; not rewritten.
- **Historical docs/evidence still record 19/20-table counts**; w680's new doc records 26. Ledger,
  CURRENT_CHECKPOINT, README, R01, Help were deliberately not touched by w680 or this audit.

## 6. Files added by this audit (local commit only)

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v10-r02-w581-f4-remain-independent-audit.test.js` | New independent test (2 tests) with its own fixture; no worker test imported/modified. |
| `docs/implementation/workstreams/v10-r02-w581-f4-remain-independent-audit.md` | This audit report. |

Audit commit contains only these two new files on branch `swarm/r02-f4-remain-audit`, parent
`cd2a2214cbafd86343b6961a101d24a160959668`. No push, PR, merge, fetch, remote, gh write, deploy,
spend, credential, Keychain or live data was used.
