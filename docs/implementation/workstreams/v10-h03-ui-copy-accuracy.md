# V10 H03 UI copy accuracy — ship-truth labels for schedules, staged restore and API-only paths (SW-317)

> **Status:** BUILT · VM_TESTED (static + Node-VM label/render checks) · full suite green · **not merged**
> **Branch:** `swarm/v10-h03-ui-copy-accuracy` · **Worktree:** `.worktrees/worker-317-ui-copy` · **Base:** `4d11481` (`4d11481`)
> **Task:** `SW-317/H03` · **Timeline:** tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Worker:** `w317-ui-copy`
> **Input:** w309 accuracy audit (`F-001`, `F-003`, `F-005`, `F-007`, `F-008`) on branch `swarm/v10-h03-h07-help-accuracy-audit`. The audit doc lands from w309; **help content is w315's scope**, this slice owns the shipped `v3-client` copy and its tests.

---

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **copy only**: stale schedule-executor claims removed (3 spots) + a rendered executor note; staged-restore copy now states "Apply to live profile…" writes allow-listed profile files only and refuses the live SQLite DB; API-only notes for knowledge/plugins/permissions; Automations empty state now points at the real Schedules surface |
| `apps/local-runtime/test/v10-h03-ui-copy-accuracy.test.js` | **NEW** — 6 default `node:test` checks: real `v3-client.js` evaluated in a minimal VM, rendered Schedules + V7 Data & Memory HTML asserted, plus cross-checks against `app.js` / `scheduleExecutor.js` / `v7ContextBackup.js` wiring |
| `apps/local-runtime/test/v7-schedules-ui-live-e2e.test.js` | one evidence `limits` string: no longer says "the schedule API exposes no executor" (now: this e2e invokes `tick()` with `autoStartScheduler:false`; executor default OFF) |
| `docs/implementation/workstreams/v10-h03-ui-copy-accuracy.md` | **NEW** — this handoff |

**Not touched:** no `app.js`/backend logic, no routes, no `v3-shell.js`, no `v3-style.css` (no styling needed), no `settingsRegistry.js`, no `docs/help/*`, no package manifests, no migrations, no behavior/feature/toggle. No merge, rebase, push or main-branch edit.

---

## 2. What changed, per w309 finding

### F-001 (critical) — schedule executor copy

Shipped truth (verified from `app.js` + `scheduleExecutor.js` + w232 handoff): `ScheduleExecutor` is imported, constructed and wraps the scheduler worker; `autoRunSchedules = process.env.SHALL_SCHEDULE_EXECUTOR === '1'` is **default OFF**; the executor ticks from the existing schedule timer only when `autoRunSchedules === true` (and `autoStartScheduler`/`scheduleTickMs > 0`, both default on); it only consumes `queued` runs with `requires_approval = 0` and `action_safety = 'safe'`; `external_write` / approval runs stay queued; there is no UI toggle or approval route.

| v3-client.js | Before | After |
|---|---|---|
| `:17451` new note in `settingsSchedulesHtml` | "This API has no executor and no webhook field: nothing here dispatches a prompt…" | dedicated `data-schedules-executor-note="1"`: "**Execution is opt-in and OFF by default.** … `ScheduleExecutor` ticks from the existing schedule timer only when `SHALL_SCHEDULE_EXECUTOR=1` (there is no UI toggle). When enabled, eligible safe queued runs become ordinary prompt runs; `external_write` and approval-required runs stay queued. Nothing here sends an external write." |
| `:17440` list description | "…no webhook field and no executor here; a queued run stays queued." | "…no webhook field. The ScheduleExecutor is opt-in and OFF by default (SHALL_SCHEDULE_EXECUTOR=1, no UI toggle): eligible safe queued runs may then execute as ordinary prompts; external_write and approval-required runs stay queued." |
| `:17360` empty runs history | "The runtime does not execute schedule runs in this slice." | "Runs are consumed only when the opt-in ScheduleExecutor is enabled (SHALL_SCHEDULE_EXECUTOR=1, default OFF): eligible safe queued runs become ordinary prompts; external_write and approval-required runs stay queued." |
| `:7017-7018` Automations view | "Scheduled prompts wait…recurring automations are not claimed yet." | "**One-time** scheduled prompts… Recurring schedules are owner-only in Settings → Schedules; their ScheduleExecutor is opt-in and OFF by default (SHALL_SCHEDULE_EXECUTOR=1)." |

`no webhook field` is kept (the schedule API has no webhook field). No timer, route or mutation was added; the executor note contains no button/input/select (asserted).

### F-003 (high) — backup / restore copy

The shipped flow already had `Apply to live profile…` (`:15395`) with two confirmations (`:15888-15889`); the stale help wording ("never over live data / not in-place") was help-only. The client copy now also makes the shipped limits explicit:

| v3-client.js | Change |
|---|---|
| `:15458` V7 Data & Memory header | adds: "commit to the restore dir, or use Apply to live profile… (two confirmations) to write allow-listed profile files only — the live SQLite database is refused." |
| `:15398` restore staging note | now: "Apply to live profile… re-checks the security gate, requires two confirmations, and writes allow-listed live profile files only: the live SQLite database is refused (offline DB restore stays separate) and virtual snapshot files cannot be applied live (use restore-dir). Runtime collections are not restored." |
| `:15248` backup honesty line | "The live SQLite database is not in the catalog, and Apply to live profile… writes allow-listed profile files only and refuses it." |

Cross-checked against `v7ContextBackup.js`: `v7/backup/live-database-refused` ("this runtime never overwrites the live SQLite database file; use the existing offline restore flow"), `v7/backup/virtual-file-not-live`, and `target === 'live'`. No `never over live data`, `Always restore into an empty…` or `not an in-place restore` claim exists in the client.

### F-005 (medium) — API-only capabilities must not imply buttons

The client never had the w309-flagged UI labels (`Add knowledge`, `Update plugin`, `Create workspace`, `Delete workspace`, `Verify criterion`, `New automation`) — asserted absent. This slice makes the API-only status visible where a user would look, without adding any control:

- Knowledge view `:2074`: `data-knowledge-api-only="1"` — "Read-only in this client: there is no Add knowledge or Verify criterion control here. Create a record with `POST /api/v1/knowledge` and verify it with `POST /api/v1/knowledge/:id/verify`."
- Plugins view `:4496`: `data-plugins-api-only="1"` — "There is no Update plugin button in this client: plugin update is API-only via `POST /api/v1/plugins/:id/update`. Rollback… calls the rollback route for a recorded version." (the existing Rollback… button and its route are unchanged)
- Workspace creation already points to `POST /api/v1/workspaces` (no form added).
- Automations empty state now points to the real owner-only recurring-schedules surface (see F-001).

### F-007 (medium) — Full Admin revoke-all is API-only

The client has no permission revoke-all call/button. The existing single-grant "Revoke access" button stays a per-grant `POST /api/v1/permissions/grants/:id/revoke`. Settings → Permissions `:12799` now states: "Revoking every grant at once is API-only (`POST /api/v1/permissions/revoke-all`); there is no revoke-all button in this UI."

Only real revoke-all controls remain: Remote Control "Revoke all remote sessions" (`#v3-revoke-all-sessions` → `POST /api/v1/remote/revoke-all`) and the routing ownership API form.

### F-008 (low) — label drift

No client renames were needed: the shipped labels are the target. Pinned in the new test so help (w315) can align exactly: **V7 Data & Memory**, **Mission**, **Baseline** / **Current state** / **Target state**, **Skip next…**, **Cancellation requested.**, **Trusted devices**, **Revoke device…**. Old drift strings (`V7 Data and Memory`, `Mission title`, `Cancellation requested —`, `Skip next` without ellipsis) are absent.

---

## 3. Verification (this worktree, Node v24.15.0, 2026-12-23)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-h03-ui-copy-accuracy.test.js` | **6 tests: 6 pass, 0 fail, 0 skipped** (default run, no browser/server/network/writes) |
| `node --test` over the 18 settings/controls/schedules/context-named test files | **106 tests: 102 pass, 4 skipped, 0 fail, 0 cancelled** (skips are env-gated Chromium live e2e) |
| targeted default run of `v7-schedules-ui`, `v7-schedule-executor`, `v66-schedules`, `v7-controls-ui`, `v65-settings-ux`, `v7-context-backup-ui`, `v65-rtl-settings-ui`, `v62-settings-registry`, `v65-settings-registry`, the new test | **91 tests: 91 pass, 0 fail** |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` (first run) | 3056 tests: 3007 pass, **1 fail**, 48 skipped — the only fail was the unrelated `v63-runtime-profile` lifecycle pid snapshot (`duplicate start must not spawn another local-runtime process`); passes **3/3 in isolation** |
| same full suite, clean rerun | **3056 tests: 3008 pass, 0 fail, 0 cancelled, 48 skipped** (103,046 ms) |
| `node scripts/secret-scan.mjs` | **passed: 1484 tracked text files, 0 findings** (current tree only) |

See §4 for the first-run flake note.

---

## 4. Limits

- **Static + Node-VM only.** `v3-client.js` was evaluated in a minimal sandbox and its real render functions (`settingsSchedulesHtml`, `settingsSchedulesBodyHtml`, `v7SchedulesHistoryPanelHtml`, `settingsV7DataHtml`, `v7DataStagingHtml`) were asserted; no Chromium/UI crawl, screenshot, screen-reader or packed-app proof was taken. No e2e browser test was run.
- **No behaviour change.** Copy and label text only; no routes, timers, controls, storage, feature flags or API call changes. The `data-*` attributes added are non-interactive text hooks only.
- **Help content is w315's.** `docs/help/shall-help.v1.json` (F-001/F-003/F-005/F-007/F-008 articles, inventory, flags, error rows) and w309's audit doc/test were not edited or present at this base (w309's doc is on its own branch). After w315's help fix merges, the w309 accuracy test's F-001 gate should be re-run there; this slice does not flip it.
- **Full-suite flake.** Run 1 hit one unrelated `v63-runtime-profile.test.js` process-count assertion while the full suite ran alongside other workers' concurrent full suites; the file passed 3/3 alone and the full-suite rerun was fully green. No test was skipped or weakened to get the rerun.
- **No independent review.** No review flag was flipped; no merge/push was performed.
- **No style change** (`v3-style.css` untouched); the new copy uses the existing muted-note markup/classes only.
