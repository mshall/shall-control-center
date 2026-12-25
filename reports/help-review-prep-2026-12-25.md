# D-02 — Help critical-article review prep (18 articles)

> **Status:** **REVIEW PREP ONLY — human review pending (0/18 approved).** Help gate unchanged at **RED** for review: `reviewed:false`, every `criticalSafety` article `verifiedAt:null` / `verifiedBaseline:null`, `reviewQueue.reviewed:false`, benchmark unreviewed, independent review 0/18.

| Field | Value |
|---|---|
| Task | **D-02** · tree `tree-5b69afa374319480` |
| Branch | `swarm/help-review-prep` · base `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae` (origin/main) |
| Worktree | `.worktrees/worker-751-help-review` |
| As of | 2026-12-25 (Asia/Dubai) |
| Scope | `docs/help/shall-help.v1.json`; new `docs/help/review/*`, `scripts/help-review.mjs`, one new test; this report + evidence JSON |

## 0. What this is — and what it is not

- **Automated technical + editorial pre-review** of all 18 `criticalSafety` articles against the current source/tests, plus a **human review workflow** (store + CLI + tests + prep notes).
- **Not a human review and not approval.** No decision exists in the checked-in review store: 0/18 approved, 18 pending, 0 comments. Nothing here sets `reviewed:true`, `reviewedBy`, `reviewedAt`, `verifiedAt` or `verifiedBaseline`.
- The strict Help gate is still **RED** for exactly the same reason as before: every critical article lacks independent verification. The structural content gate stays green (0 structural blockers, counts unchanged).
- Re-run: `node scripts/check-help-coverage.mjs --now 2026-12-25T00:00:00Z` → exit 1, release gate RED (18 critical unreviewed, benchmark unreviewed). `--structural-only` → exit 0, structural pass, NOT release-ready.

## 1. Corpus before → after

| Measure | Before | After |
|---|---|---|
| source version | v1.4.6 | v1.4.6 (unchanged; no version/updatedAt bump, consistent with the recent b1 Help edit) |
| bytes | 623,098 | 624,421 |
| raw sha256 | `5f889b46016038dfd47dfd34f99262653845ce31763bd0e09534fb264ad811e0` | `0258c2a914bdf58a02e901e68b3069e568ca211ffe961d13bb095198418cff7f` |
| semantic `helpSourceHash` | `d53eb4fdff3cb1d282f28da90b1f3fc62789e91c98f434b8791c10ae371d5246` | `d6a558770c9cfb938c91cb6249436e29933f7ad33469ec823da8b3a21297f204` |
| articles / critical | 30 / 18 | 30 / 18 (unchanged) |
| sections EN / AR | 160 / 160 | 160 / 160 (unchanged) |
| examples · interactiveEntries · errorCodes · flags · benchmark | 60 · 101 · 72 · 20 · 262 | 60 · 101 · 72 · 20 · 262 (unchanged) |
| review state | `reviewed:false`, 18 critical pending, 0/18 independent, benchmark unreviewed | unchanged |
| structural gate | pass, 0 structural blockers | pass, 0 structural blockers |
| quality findings | 37 (18 missing-critical-verification, 18 critical-review-missing, 1 benchmark-unreviewed) | 37 — same three codes only |

**Generated Help artifacts:** none are tracked in this repo (`help/help-bundle.json`, `help/static/*` are package-build outputs). The package-build bundle digest changes with the source: a temp `buildHelpBundle(source)` now yields exportDigest `2b9a1500956dca512631dde987e4096749f7d2d6aca3f3ba3c7f40a56520bd89` (was pinned `31bbe6f79dd8295f28068118d5549163abda88db6b99a4161d84068954bba4f2` in the w675 audit). `helpStaticRenderer` still PASSes (2 locale pages, 3 files). No generated artifact was written to disk in this pass.

## 2. The 18 critical articles — reviewer order and outcome at a glance

Suggested order puts highest-consequence safety/access/data articles first, then recently changed automation/permission articles, then the largest daily-use surfaces. Each article below has EN + AR sections and its own automated prep record in `docs/help/review/help-review-prep.v1.json`.

| # | Article id | Title (EN) | Verdict | Change this pass | Main human-only check |
|---|---|---|---|---|---|
| 1 | `emergency-stop` | Emergency stop: freeze new work first, then reconcile what was in flight | no change | none | In a disposable workspace, trigger one stop from the top bar and read the confirmation scope/target plus the awaiting-confirmation banner; confirm… |
| 2 | `full-admin-access` | Full Admin Access: what the grant allows and what it never overrides | **wording fixed** | EN+AR how section: split the failure cases into missing → permission/grant-required, expired/revoked → permission/grant-inactive, and malformed or another… | With two local accounts/projects, confirm a grant from another user/project shows the invalid-grant refusal in the UI, and an expired/revoked grant… |
| 3 | `workspace-deletion` | Deleting a Workspace and what it keeps | **wording fixed** | EN+AR guards section: an archived destination is refused until it is restored (code workspace/move-target-archived; was wrongly given as workspace/archived). | Confirm in the current UI that no workspace delete button exists (static grep only here) and that the archive/restore labels read correctly. |
| 4 | `backup-restore` | Backup, verify and restore safely | no change | none | All restore evidence is synthetic; a human should run a disposable restore drill (readiness → preview → apply) and compare the resulting… |
| 5 | `remote-device-loss` | Lost phone or remote device: revoke access and reconnect | no change | none | Physical phone + separate-network path remains unverified; a human should pair, revoke and re-pair with a real device before calling the wording… |
| 6 | `plugin-permissions-oauth` | Plugins and connected accounts: permissions, OAuth return, sign-out and revocation | no change | none | Live vendor OAuth was explicitly not exercised by the build evidence; a human with a real provider would need to confirm the callback/limited-status… |
| 7 | `automations-and-schedules` | Automations and Schedules: one-time scheduled prompts vs recurring rules | no change | none | With the executor ON in a disposable runtime, request an approval for an external_write/manual run, approve it as the owner, run now with the… |
| 8 | `plugin-update-rollback` | Update and roll back a plugin without bypassing permission review | no change | none | In a disposable plugin registry, update with a changed permission list then re-enable from the UI; confirm the disable and the “Review & enable” text… |
| 9 | `models-privacy-budget` | Models, destination, privacy and budget | **wording fixed** | EN+AR privacy section (and the same stale sentence in errors-troubleshooting plus the help.search-error inventory note): replaced “The guide is not… | On a fresh profile, confirm the displayed monthly additional budget default and the enabled/disabled category rows match the copy. |
| 10 | `model-discovery` | Discover and enable local models: Ollama detection, the model selector and limits | no change | none | With Ollama offline, confirm Settings → Models shows the fail-closed message with no toggles and Retry appears. |
| 11 | `goal-create-verify` | Create a Goal and verify its criteria without self-certification | no change | none | Record evidence via POST /api/v1/goals/:id/evidence then verify with evidenceId on a disposable Goal and confirm the proof trail updates. |
| 12 | `goals-pause-resume-delete` | Goals: pause, resume, delete and restore | no change | none | Live walk-through: pause a Goal, try Resume with a missing credential/checkpoint, read goals/resume-blocked, clear it, then resume and confirm held… |
| 13 | `agents-and-artifacts` | Agents, artifacts and sharing: availability, versions and explicit access | no change | none | In a disposable account pair, create a read share, revoke with reason, and confirm the next request is refused and the audit row is written. |
| 14 | `missions-lifecycle` | Missions: scope, lifecycle, $0 authorization and the execution ledger | no change | none | Walk a disposable Mission through draft → authorized → step submitted → verified and check each actor label/role rule in the UI. |
| 15 | `queue-actions` | Queue actions: Edit, Delete with Undo, and Send now | **wording fixed** | EN+AR delete section: the wrong “stale tombstone → queue/deleted” sentence now says Undo is refused after the prompt changed (code queue/undo-invalid) or with… | Live queue check: Delete → Undo, let a second window expire, and verify the displayed refusal text; confirm the busy-lane options read as described… |
| 16 | `backlog-progress-actions` | Backlog, Progress and Action Required: plan, verify and decide | no change | none | Open a prompt with weighted criteria, add one, verify with real evidence and reopen it; confirm the weighted percentage moves only after the runtime… |
| 17 | `home-and-chat` | Home and Chat: briefing, sending prompts, attachments and stopping work | **wording fixed** | EN+AR home section: count-card label “Action Required From Me” → “Needs action” (the UI label after the w406 token/label alignment). | Open Home on a populated project and confirm the five count cards show Done, In Progress, Blocked, Pending, Needs action and the Open/Open Action… |
| 18 | `knowledge-and-memory` | Knowledge and Memory: project context, owned preferences and approval | no change | none | In the Memory view, create a proposed inferred memory, approve and reject one, then delete one and confirm history stays visible. |

## 3. Changes made to the Help source (EN + AR)

**5 critical articles changed in both locales (10 fields), plus one non-critical article and one inventory note for the same offline-packaging correction = 13 field edits total.** Headings, anchors, section ids, counts, error-code catalogue and review metadata are untouched.

| Article | Section | What was wrong → what it says now |
|---|---|---|
| `queue-actions` | delete (EN+AR) | Wrong: a stale tombstone returns `queue/deleted`. Now: after `queue/undo-expired`, Undo is refused if the prompt changed after deletion (code `queue/undo-invalid`) or when there is no tombstone (`queue/not-tombstoned`). The code names are evidence in this prep only; the reader-facing sentence names no new code and the 72-row error-code catalogue is unchanged. |
| `workspace-deletion` | guards (EN+AR) | Wrong: an archived move target gives `workspace/archived`. Now: an archived destination is refused until it is restored (code `workspace/move-target-archived`; `workspace/archived` is for an archived workspace itself). |
| `full-admin-access` | how (EN+AR) | One sentence said missing/expired/revoked/malformed/other-project all give `grant-required` or `grant-inactive`. Now split: missing → `permission/grant-required`; expired/revoked → `permission/grant-inactive`; malformed or another user/project → an invalid grant (`permission/grant-invalid`). |
| `models-privacy-budget` | privacy (EN+AR) | Stale: “The guide is not offline-packaged yet; the local runtime reads the help source from its checkout.” Now: in a source checkout the guide is not offline-packaged and reads the docs help file; the macOS/Windows packaging scripts embed a validated offline help bundle with integrity metadata and the Help status reports `offlinePackaged` and `packaged`. |
| `home-and-chat` | home (EN+AR) | Wrong label: “Action Required From Me”. Shipped count-card label is **Needs action** (client + w406 label alignment). |
| `errors-troubleshooting` (non-critical) | how (EN+AR) | Same stale offline-packaged sentence, same correction (keeps the old F-002 copy-pin substrings valid where they were still true in a checkout). |
| `inventory.actions[help.search-error].note` | note | Same offline-packaged correction for consistency. |

## 4. Per-article technical prep detail

### 1. `emergency-stop` — Emergency stop: freeze new work first, then reconcile what was in flight

AR: إيقاف الطوارئ: يجمّد الشغل الجديد الأول، وبعدين يراجع اللي كان شغّال

safety · 4 EN / 4 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Seven controls, their labels/order, the three entry points and the requested → confirmed stop model match emergencyControl.js and the current v3 client. No wording change.

**Checked claims → evidence.**
- The seven control labels and order match the shipped UI (Stop Current Task, Stop Agent, Pause Workspace, Pause All Authorized Jobs, Stop Paid Operations, Revoke Remote Access, Stop All Managed Execution) plus Resume. — apps/local-runtime/src/v3-client.js:28507-28542; packages/shall-product/src/emergencyControl.js:74-112
- Stop writes the dispatch freeze before cancelling; SQLite triggers block new claims even if the requester crashes; checkpoints are snapshotted and preserved. — packages/shall-product/src/emergencyControl.js:265-320, 1244-1266
- A stop is requested/awaiting confirmation until in-flight runs reconcile; confirming after reconciliation or resuming a requested stop uses emergency/stop-not-confirmed. — packages/shall-product/src/emergencyControl.js:801-818, 1294-1306, 1356-1359
- Entry points are the top-bar Emergency button, the account menu Emergency controls and the command palette. — apps/local-runtime/src/v3-client.js:28775, 28329, 30345

**Refs:** `packages/shall-product/src/emergencyControl.js` · `apps/local-runtime/src/v3-client.js` · `packages/shall-product/test/emergencyControl.test.js`

**Remaining human-only checks.**
- [ ] In a disposable workspace, trigger one stop from the top bar and read the confirmation scope/target plus the awaiting-confirmation banner; confirm the report wording for in-flight effects (not exercised in this prep).
- [ ] Have a native Arabic reviewer read the seven English control names in RTL order inside the AR article.

### 2. `full-admin-access` — Full Admin Access: what the grant allows and what it never overrides

AR: صلاحية الأدمن الكامل: اللي بتسمح بيه واللي عمرها ما تتجاوزه

safety · 5 EN / 5 AR sections · **WORDING_FIXED**

**Finding.** Three modes, the 60s–30-day owner/project grant, revoke flows and one-shot manual approval match permissions.js and the client. Split the grant-failure sentence into the real three codes.

**Changes.**
- EN+AR how section: split the failure cases into missing → permission/grant-required, expired/revoked → permission/grant-inactive, and malformed or another user/project → an invalid grant (code permission/grant-invalid).

**Checked claims → evidence.**
- Three modes: Auto default policy-bounded, Manual read/plan/proposal only, Full Admin Access requires an explicit owner grant scoped to a project with TTL 60..2592000 seconds. — packages/shall-product/src/permissions.js:12-20, 34-47
- resolvePromptPermission throws permission/grant-required (missing), permission/grant-inactive (expired/revoked) and permission/grant-invalid (malformed or another user/project). — packages/shall-product/src/permissions.js:62-75
- Revoke access is in the Settings Permissions card; grant revoke-all is API-only at POST /api/v1/permissions/revoke-all; an in-flight revoke blocks with permission/grant-revoked-in-flight. — apps/local-runtime/src/v3-client.js:16132, 31629-31649; apps/local-runtime/src/app.js:13338, 6067, 6508
- Manual execute/autonomous prompts wait in Awaiting manual approval; approve-once is consumed before any state change; one-shot approval cannot be forked in parallel (queue/manual-approval-single-use). — packages/shall-product/src/permissions.js:125-140; apps/local-runtime/src/promptQueueOperations.js:907

**Refs:** `packages/shall-product/src/permissions.js` · `apps/local-runtime/src/app.js` · `apps/local-runtime/src/v3-client.js`

**Remaining human-only checks.**
- [ ] With two local accounts/projects, confirm a grant from another user/project shows the invalid-grant refusal in the UI, and an expired/revoked grant shows grant-inactive.
- [ ] A real run revoked mid-flight should show the blocked state in the conversation (the code path is only stub/provider-unexercised per the article itself).

### 3. `workspace-deletion` — Deleting a Workspace and what it keeps

AR: حذف مساحة العمل واللي بتحتفظ بيه

safety · 4 EN / 4 AR sections · **WORDING_FIXED**

**Finding.** Hard guards, move-then-delete behaviour and archive restore match workspaceLifecycle.js. Fixed the archived move-target code (workspace/move-target-archived, not workspace/archived).

**Changes.**
- EN+AR guards section: an archived destination is refused until it is restored (code workspace/move-target-archived; was wrongly given as workspace/archived).

**Checked claims → evidence.**
- Default workspace cannot be deleted or archived (workspace/default-protected); deletion needs confirmName exactly equal to the workspace name (workspace/confirmation-required). — packages/shall-product/src/workspaceLifecycle.js:162-165, 200-206
- With projects, a destination in the same org is required: self → workspace/invalid-move-target; missing → workspace/move-target-not-found; archived → workspace/move-target-archived (article previously said workspace/archived). — packages/shall-product/src/workspaceLifecycle.js:208-222
- Projects are reassigned and the workspace row removed in one transaction; no force flag; response reports movedProjectCount/movedProjectsTo; archive restore returns the workspace. — packages/shall-product/src/workspaceLifecycle.js:226-245, 154-183
- The web client has no workspace delete button; delete is API-only (DELETE /api/v1/workspaces/:id). — apps/local-runtime/src/app.js:5114; grep of apps/local-runtime/src/v3-client.js finds no workspace-delete control

**Refs:** `packages/shall-product/src/workspaceLifecycle.js` · `apps/local-runtime/src/app.js`

**Remaining human-only checks.**
- [ ] Confirm in the current UI that no workspace delete button exists (static grep only here) and that the archive/restore labels read correctly.
- [ ] API-only owner path: exercise delete with a moved-project payload in a disposable database to confirm the reported counts.

### 4. `backup-restore` — Backup, verify and restore safely

AR: النسخ الاحتياطي: اعمل، تحقق، واستعيد بأمان

data-and-recovery · 5 EN / 5 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Encrypted backup, staged/live-profile restore boundary, isolated restore routes and the honest limits match the runtime wiring and backup code. No wording change.

**Checked claims → evidence.**
- AES-256-GCM encrypted backup; restoreBackup verifies payload/per-file hashes, integrity and manifest migration count before publishing. — packages/shall-backup/src/index.js:1-5, 447-511
- The recovery manifest counts only nine named tables (projects, repositories, work_items, devices, models, knowledge_records, checkpoints, approvals, audit_events). — packages/shall-backup/src/index.js:242-250
- Isolated restore readiness/preview/apply routes exist; apply requires confirm:true and a single-use previewDigest bound to archive+target; new isolated target only. — apps/local-runtime/src/v7RestoreWiring.js:7-22, 69-71, 107
- Live-profile apply writes allow-listed profile files only and never overwrites live SQLite; databases restore offline or into a fresh profile. — apps/local-runtime/src/v7RestoreWiring.js; apps/local-runtime/src/isolatedRestoreService.js

**Refs:** `packages/shall-backup/src/index.js` · `apps/local-runtime/src/v7RestoreWiring.js` · `apps/local-runtime/src/isolatedRestoreService.js` · `apps/local-runtime/src/v3-client.js`

**Remaining human-only checks.**
- [ ] All restore evidence is synthetic; a human should run a disposable restore drill (readiness → preview → apply) and compare the resulting counts/verdict.
- [ ] Confirm the two-confirmation live-profile copy and the “Apply isolated restore…” disabled state in the actual settings panel.

### 5. `remote-device-loss` — Lost phone or remote device: revoke access and reconnect

AR: الموبايل أو الجهاز البعيد ضاع: ألغي الوصول وأعد الربط

plugins-and-access · 5 EN / 5 AR sections · **NO_CHANGE_NEEDED**

**Finding.** V7 pairing challenge lifetimes, lockout and rate limits, revocation entry points and the lost-device guidance match remoteControl.js and the client. No wording change.

**Checked claims → evidence.**
- V7 defaults: pairing TTL 5 min (bounds 30s–15min), manualMaxAttempts 5, pairing claims 20 per 10 min, commands 60/min, approvals 10/min, credential TTL 30 days. — packages/shall-remote/src/remoteControl.js:132-159
- Create pairing challenge / Bridged desktop claim / Pairing challenges / Paired devices & credentials and Revoke device… labels exist in Settings → Remote Control; legacy “New pairing code” and “Trusted devices” labels exist too. — apps/local-runtime/src/v3-client.js:10104-10112, 25229-25351
- Legacy pairing code expires in 15 minutes and is single-use per the client copy and pairing route; Revoke all remote sessions exists in Trusted devices. — apps/local-runtime/src/v3-client.js:10382-10390, 10112
- The article itself states no physical-phone/separate-network test is claimed; loopback/in-process only. — docs/help/shall-help.v1.json (limits section); packages/shall-remote/src/remoteControl.js:910, 1443-1446

**Refs:** `packages/shall-remote/src/remoteControl.js` · `apps/local-runtime/src/v3-client.js`

**Remaining human-only checks.**
- [ ] Physical phone + separate-network path remains unverified; a human should pair, revoke and re-pair with a real device before calling the wording operationally confirmed.
- [ ] Check that the legacy session-cookie lifetime/attributes claims match the deployed server config (not re-derived here).

### 6. `plugin-permissions-oauth` — Plugins and connected accounts: permissions, OAuth return, sign-out and revocation

AR: الإضافات والحسابات المرتبطة: الأذونات، عودة OAuth، تسجيل الخروج والإلغاء

plugins-and-access · 4 EN / 4 AR sections · **NO_CHANGE_NEEDED**

**Finding.** OAuth attempt outcomes, Connected · Limited, disconnect-is-local and provider-revocation guidance match the shipped code and copy. No wording change.

**Checked claims → evidence.**
- OAuth callbacks distinguish attempt_expired / attempt_replayed and the client maps configuration_required, reconnect_required, credential_expired and no_useful_capability per the error-code list. — packages/shall-product/src/authIdentity.js:676-715; apps/local-runtime/src/v3-client.js:7628-7641
- A verified identity, credential and useful capability are needed; “Connected · Limited” is the limited-status label. — apps/local-runtime/src/pluginDiscover.js:60; apps/local-runtime/src/pluginHealthAdapter.js:737
- Disconnect removes the local vault credential and marks Disconnected; it does not revoke provider access (instructions/URL only are returned). — apps/local-runtime/src/v3-client.js:8181-8202, 8437, 31947
- Installs start disabled (state=disabled, enabled=0); enabling is a separate permissions-review step. — packages/shall-plugins/src/index.js:98-106, 156

**Refs:** `packages/shall-product/src/authIdentity.js` · `apps/local-runtime/src/pluginDiscover.js` · `apps/local-runtime/src/v3-client.js` · `packages/shall-plugins/src/index.js`

**Remaining human-only checks.**
- [ ] Live vendor OAuth was explicitly not exercised by the build evidence; a human with a real provider would need to confirm the callback/limited-status wording.
- [ ] Confirm the provider revocation URL/instructions shown after Disconnect resolve to the right provider page.

### 7. `automations-and-schedules` — Automations and Schedules: one-time scheduled prompts vs recurring rules

AR: الأتمتة والجداول: طلب مجدول لمرة واحدة مقابل قواعد متكررة

queue-and-goals · 5 EN / 5 AR sections · **NO_CHANGE_NEEDED**

**Finding.** One-time scheduling, recurring-rule fields and the opt-in executor — including the current approval-required manual run-now path — match schedules.js, scheduleExecutor.js and scheduleRunNowHttp.js. dc7beb28 had already updated this wording; verified against the current w741–w745 approval flow.

**Checked claims → evidence.**
- The executor is opt-in/default OFF (SHALL_SCHEDULE_EXECUTOR=1, no UI toggle) and consumes queued safe runs, plus requires_approval=1 runs only with a valid, unexpired, single-use owner approval whose plan still matches the current schedule. — apps/local-runtime/src/scheduleExecutor.js:471-502, 633-663
- POST /api/v1/schedules/:id/approval-request exists; strict body accepts only optional integer ttlMs; it creates one pending approval only and never approves/queues/executes. — apps/local-runtime/src/scheduleRunNowHttp.js:144-200; apps/local-runtime/src/app.js:11652
- run-now requires approvalId for requires_approval=1 / external_write; a consumed approval is bound to the plan and expires; stale plan cancels; only the requester owner may decide (w742). — packages/shall-product/src/schedules.js:2016-2180; docs/implementation/workstreams/v7-schedule-run-now-approval.md
- Schedule mutation is owner-only; schedules/unsafe-policy refuses external_write + replace; the API has no webhook field. — packages/shall-product/src/schedules.js; docs/implementation/workstreams/v7-schedules-run-now.md; 95cc6838/6e974e4e (w745 owner-only hardening)

**Refs:** `apps/local-runtime/src/scheduleExecutor.js` · `apps/local-runtime/src/scheduleRunNowHttp.js` · `packages/shall-product/src/schedules.js` · `docs/implementation/workstreams/v7-schedule-run-now-approval.md`

**Remaining human-only checks.**
- [ ] With the executor ON in a disposable runtime, request an approval for an external_write/manual run, approve it as the owner, run now with the approvalId, then confirm a second use is refused.
- [ ] Confirm the Settings → Schedules copy about the approval path matches what the screen actually exposes (there is no UI toggle; approval-request/approval inbox may be API/Action Required only).

### 8. `plugin-update-rollback` — Update and roll back a plugin without bypassing permission review

AR: تحديث الإضافة والتراجع بدون تخطي مراجعة الصلاحيات

plugins-and-access · 4 EN / 4 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Plugin update manifest validation, permission-change disable/re-review, rollback and audit copy match shall-plugins. No wording change.

**Checked claims → evidence.**
- update() replaces the manifest fields and sets enabled=0/state=disabled when permissions changed, recording updated_permissions_review_required; unchanged permissions keep the current state. — packages/shall-plugins/src/index.js:114-131
- rollback() restores a stored manifest/permissions version and records rolled_back; an unknown version throws; enabled state is not changed. — packages/shall-plugins/src/index.js:133-142
- Installed tab shows enable/disable, Suspend, Configure, Rollback… and Remove; there is no Update button in this build. — apps/local-runtime/src/v3-client.js:7162 and surrounding installed-plugin markup

**Refs:** `packages/shall-plugins/src/index.js` · `apps/local-runtime/src/v3-client.js`

**Remaining human-only checks.**
- [ ] In a disposable plugin registry, update with a changed permission list then re-enable from the UI; confirm the disable and the “Review & enable” text appear.
- [ ] Roll back to a previous version and confirm the broader old permissions show in the review badges before enabling.

### 9. `models-privacy-budget` — Models, destination, privacy and budget

AR: الموديل ووجهة البيانات والخصوصية والميزانية

models-and-privacy · 5 EN / 5 AR sections · **WORDING_FIXED**

**Finding.** Model AUTO/explicit behaviour, egress opt-in, classification/privacy and budget caveats match the code. Replaced the stale “not offline-packaged yet” sentence with the checkout vs packaged-build truth.

**Changes.**
- EN+AR privacy section (and the same stale sentence in errors-troubleshooting plus the help.search-error inventory note): replaced “The guide is not offline-packaged yet…” with: in a source checkout the guide is not offline-packaged and the runtime reads the docs help source; the macOS/Windows packaging scripts embed a validated offline help bundle with integrity metadata and the Help status reports offlinePackaged and packaged.

**Checked claims → evidence.**
- AUTO falls back across eligible local candidates; an explicit selection fails with “Automatic fallback is disabled for explicit model selection”. — apps/local-runtime/src/app.js:6186-6202
- Explicit model choices must be installed local Ollama models with active/qualified lifecycle; otherwise model/not-found or model/unsupported. — apps/local-runtime/src/promptQueueOperations.js:241-242
- Egress enforcement is opt-in via SHALL_V7_EGRESS_ENFORCEMENT=1 or a persisted owner egress policy; unified spending is opt-in via SHALL_V7_UNIFIED_SPENDING=1. — apps/local-runtime/src/app.js:831, 877, 954, 7510-7520
- Packaged macOS/Windows builds embed a validated offline help bundle + provenance metadata; Help status reports offlinePackaged/packaged. In a checkout the runtime reads docs/help/shall-help.v1.json. — scripts/build-help-bundle.mjs; scripts/v64-package-helpers.mjs:866; scripts/build-windows-portable.mjs:595; apps/local-runtime/src/helpRuntime.js:329-420

**Refs:** `apps/local-runtime/src/app.js` · `apps/local-runtime/src/promptQueueOperations.js` · `apps/local-runtime/src/helpRuntime.js` · `scripts/build-help-bundle.mjs`

**Remaining human-only checks.**
- [ ] On a fresh profile, confirm the displayed monthly additional budget default and the enabled/disabled category rows match the copy.
- [ ] In a packaged build, confirm Help status reports offlinePackaged/packaged true and search works with the network off (no packaged smoke was run in this prep).

### 10. `model-discovery` — Discover and enable local models: Ollama detection, the model selector and limits

AR: اكتشاف وتفعيل الموديلات المحلية: فحص Ollama والمنتقي والحدود

models-and-privacy · 5 EN / 5 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Model discovery copy matches modelMarketplace.js and the current Settings → Models labels: curated allowlist, offline/no-toggle fail-closed state and error codes. No wording change.

**Checked claims → evidence.**
- Policy errors: models/not-found (not in catalog), models/not-installed (not installed in Ollama), models/not-allowlisted (outside curated list), models/install-running. — apps/local-runtime/src/modelMarketplace.js:496-533
- Settings → Models reads live Ollama status; Auto-detect installed models adds new catalog rows without re-enabling disabled models; owner-only. — apps/local-runtime/src/v3-client.js (model settings section); apps/local-runtime/src/modelMarketplace.js
- Marketplace is a curated offline allowlist; install starts a real ollama pull and polls the job. — apps/local-runtime/src/modelMarketplace.js; apps/local-runtime/src/v3-client.js model settings markup

**Refs:** `apps/local-runtime/src/modelMarketplace.js` · `apps/local-runtime/src/v3-client.js` · `packages/shall-model-discovery/src/index.js`

**Remaining human-only checks.**
- [ ] With Ollama offline, confirm Settings → Models shows the fail-closed message with no toggles and Retry appears.
- [ ] Confirm a curated model install starts (only if the reviewer wants to run a real ollama pull) — not exercised in this prep.

### 11. `goal-create-verify` — Create a Goal and verify its criteria without self-certification

AR: إنشاء الهدف والتحقق من معاييره بدون شهادة ذاتية

queue-and-goals · 5 EN / 5 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Goal creation constraints, the Verifying-before-Complete guard and the API-only evidence/verification path match goals.js and the current Goal UI. No wording change.

**Checked claims → evidence.**
- Completion is guarded: the Goal must be in verifying, criteria verified at the current revision hash, checkpoints met, predecessors completed and approval policy satisfied; failures are goals/incomplete, no-criteria, checkpoint-unmet, predecessor-incomplete or approval-required. — packages/shall-product/src/goals.js:1266-1290
- A goal is created in draft; Draft → Active uses the activate preflight; criteria weight defaults and the max-rounds bounds are in the goal content schema. — packages/shall-product/src/goals.js:1087-1100, 772-815
- The v3 Goal detail shows Progress & proof but has no Goal evidence-entry form or criterion Verify button; evidence/verify is the Goal API, and the Progress Verify… belongs to prompt criteria. — apps/local-runtime/src/v3-client.js:4097, 5154, 6123; apps/local-runtime/src/app.js goal routes

**Refs:** `packages/shall-product/src/goals.js` · `apps/local-runtime/src/v3-client.js` · `packages/shall-product/test/goals.test.js`

**Remaining human-only checks.**
- [ ] Record evidence via POST /api/v1/goals/:id/evidence then verify with evidenceId on a disposable Goal and confirm the proof trail updates.
- [ ] Try Complete goal before Verifying and confirm goals/incomplete is shown with the pending requirement; confirm the UI does not offer evidence entry on the Goal detail.

### 12. `goals-pause-resume-delete` — Goals: pause, resume, delete and restore

AR: الأهداف: الإيقاف المؤقت، الاستئناف، الحذف والاسترجاع

queue-and-goals · 4 EN / 4 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Pause/resume/delete/restore semantics, the paused-dispatch blocker names and the preflight blocker list match goals.js. No wording change.

**Checked claims → evidence.**
- Pause is immediate from active, pausing, waiting, blocked, needs_action or verifying and does not cancel running work; paused Goals dispatch goal_paused/dispatch_frozen blockers. — packages/shall-product/src/goals.js:1142-1155, 756-760; apps/local-runtime/src/promptQueueUseCases.js:221, 284
- Resume is valid only from paused and runs a preflight covering membership, credentials, budget, predecessors, required checkpoints, approvals and concurrent-goal limits. — packages/shall-product/src/goals.js:772-815, 1174-1195
- Delete is a soft delete that detaches active prompt attachments and freezes dispatch; hard delete is refused as goals/hard-delete-forbidden; restore returns paused with dispatch frozen. — packages/shall-product/src/goals.js:1603-1615, 1625-1647

**Refs:** `packages/shall-product/src/goals.js` · `packages/shall-product/test/goals.test.js`

**Remaining human-only checks.**
- [ ] Live walk-through: pause a Goal, try Resume with a missing credential/checkpoint, read goals/resume-blocked, clear it, then resume and confirm held prompts are released.
- [ ] Check the deleted → restore flow in the Goal UI still shows paused/dispatch frozen before any manual Resume.

### 13. `agents-and-artifacts` — Agents, artifacts and sharing: availability, versions and explicit access

AR: الوكلاء والمخرجات والمشاركة: التوفر والإصدارات والوصول الصريح

plugins-and-access · 5 EN / 5 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Agents read-only list, artifact version/restore and sharing semantics match the current share service and artifact service. No wording change.

**Checked claims → evidence.**
- Sharing is created in Settings → Sharing & access with resource type, exact recipient account id, allowed actions and optional expiry; codes shares/invalid-actions, shares/invalid-expiry and shares/forbidden are raised by resourceShares.js. — packages/shall-product/src/resourceShares.js:86-122, 496-514
- Artifact restore creates a new version with old content (append-only history); Preview & history and Download are the card actions. — packages/shall-artifacts/src/index.js:98; apps/local-runtime/src/v3-client.js:10078
- Shared with me tab and revoke-with-reason are in Settings → Sharing & access; Share labels listed in the article exist in the client. — apps/local-runtime/src/v3-client.js (grep: Shared with me, Use current project, Create share, Load shares)

**Refs:** `packages/shall-product/src/resourceShares.js` · `packages/shall-artifacts/src/index.js` · `apps/local-runtime/src/v3-client.js`

**Remaining human-only checks.**
- [ ] In a disposable account pair, create a read share, revoke with reason, and confirm the next request is refused and the audit row is written.
- [ ] Restore an artifact to an older version and confirm a new version (not a rewrite) appears in Preview & history.

### 14. `missions-lifecycle` — Missions: scope, lifecycle, $0 authorization and the execution ledger

AR: المهام: النطاق ودورة الحياة والتفويض بـ $0 وسجل التنفيذ

queue-and-goals · 7 EN / 7 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Mission statuses, the $0 execution ledger limits, assignee/verifier rules and stop semantics match missions.js and the mission-control UI copy. No wording change.

**Checked claims → evidence.**
- $0 execution bounds are maxSpendUsd 0 and bounds maxSteps 1–100, maxActiveSteps 1–10, maxCorrectionCycles 0–10; re-authorization is refused. — packages/shall-product/src/missions.js:42-43, 121, 390-412
- The ledger records state only (no provider/tool/payment action runs) and Stop execution is terminal for that ledger; evidence and escalation history stays. — packages/shall-product/src/missions.js (execution ledger sections); apps/local-runtime/src/missionControlUseCases.js
- Client labels exist for New mission, Apply transition, Replan scope…, Authorize $0 execution…, Queue steps…, Stop execution. — apps/local-runtime/src/v3-client.js (grep: Authorize $0 execution at 3 sites, Apply transition, Replan scope, Stop execution…)

**Refs:** `packages/shall-product/src/missions.js` · `apps/local-runtime/src/missionControlUseCases.js` · `apps/local-runtime/src/v3-client.js`

**Remaining human-only checks.**
- [ ] Walk a disposable Mission through draft → authorized → step submitted → verified and check each actor label/role rule in the UI.
- [ ] Confirm the “no autonomous execution is claimed” framing against what the screen actually offers in the current build.

### 15. `queue-actions` — Queue actions: Edit, Delete with Undo, and Send now

AR: إجراءات الطابور: تعديل، حذف مع تراجع، وإرسال الآن

queue-and-goals · 4 EN / 4 AR sections · **WORDING_FIXED**

**Finding.** Edit, Delete/Undo and Send-now semantics match promptQueueOperations.js. Corrected the Undo failure sentence and its AR translation to the real refusal codes.

**Changes.**
- EN+AR delete section: the wrong “stale tombstone → queue/deleted” sentence now says Undo is refused after the prompt changed (code queue/undo-invalid) or with no tombstone (queue/not-tombstoned). These two codes are described in prose only; the 72-row error-code catalogue is unchanged.

**Checked claims → evidence.**
- Edit is allowed for queued/waiting, refuses running/claimed as queue/claimed, and returns queue/revision-conflict or queue/revision-required. — apps/local-runtime/src/promptQueueOperations.js:664-725
- Delete is a tombstone; Undo defaults to 60 seconds (undoWindowMs) and restores to queued or waiting when held. — apps/local-runtime/src/promptQueueOperations.js:727-780, 782-830; apps/local-runtime/src/promptQueueUseCases.js:43
- Undo refusals: expired → queue/undo-expired; prompt changed after deletion → queue/undo-invalid; missing tombstone → queue/not-tombstoned (the article previously said queue/deleted). — apps/local-runtime/src/promptQueueOperations.js:793-795
- Send now offers next/parallel/replace with queue/lane-busy, queue/scheduler-not-running, queue/manual-approval-single-use and queue/cancel-not-acknowledged. — apps/local-runtime/src/promptQueueOperations.js:832-990

**Refs:** `apps/local-runtime/src/promptQueueOperations.js` · `apps/local-runtime/src/promptQueueUseCases.js` · `apps/local-runtime/src/promptQueueRoutes.js`

**Remaining human-only checks.**
- [ ] Live queue check: Delete → Undo, let a second window expire, and verify the displayed refusal text; confirm the busy-lane options read as described in the UI.
- [ ] Native Arabic read of the rewritten Undo sentence.

### 16. `backlog-progress-actions` — Backlog, Progress and Action Required: plan, verify and decide

AR: قائمة العمل والتقدّم وAction Required: خطّط، تحقّق، وقرّر

queue-and-goals · 5 EN / 5 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Backlog controls, Progress verify/reopen language, Action Required decisions and single-use approval copy match the current client labels and runtime services. No wording change.

**Checked claims → evidence.**
- Backlog controls and labels exist (New backlog, Release to queue, Move to…, Set priority…, Cancel selected). — apps/local-runtime/src/v3-client.js:6724, 6747, 6767 (plus grep hits for the labels)
- Progress exposes Add scope criterion, Remove scope, Verify…, Reopen and Assessing scope; the goal/prompt distinction is stated. — apps/local-runtime/src/v3-client.js:4331-4332, 6792, 6806
- Action Required shows Approve / Resolve and Defer; approval is single-use, one owner decision at a time. — apps/local-runtime/src/v3-client.js:6913-6921, 31923

**Refs:** `apps/local-runtime/src/v3-client.js` · `packages/shall-product/src/permissions.js`

**Remaining human-only checks.**
- [ ] Open a prompt with weighted criteria, add one, verify with real evidence and reopen it; confirm the weighted percentage moves only after the runtime accepts it.
- [ ] Confirm Defer is hidden for approval items (non-approval only) in the live Action Required view.

### 17. `home-and-chat` — Home and Chat: briefing, sending prompts, attachments and stopping work

AR: الرئيسية والمحادثة: الملخص، إرسال الطلبات، الإرفاق، وإيقاف الشغل

getting-started · 5 EN / 5 AR sections · **WORDING_FIXED**

**Finding.** Home briefing, composer/draft/cancel claims and attachment limit match the client and app. Fixed the stale home count-card label to the shipped “Needs action”.

**Changes.**
- EN+AR home section: count-card label “Action Required From Me” → “Needs action” (the UI label after the w406 token/label alignment).

**Checked claims → evidence.**
- Home period buttons Today/This week/All time, cards and row actions match; the shipped count-card label is “Needs action” (article previously said “Action Required From Me”). — apps/local-runtime/src/v3-client.js:4329-4346; apps/local-runtime/test/v10-p101-token-integration.test.js:177 (old label absent)
- Attachment limit is 25 MiB per file with empty-file rejection; upload happens on Send and removed chips are not uploaded. — apps/local-runtime/src/app.js:5750, 5769
- Draft key uses shall.v3.draft.<project>.<conversation>.<tab>; Stop calls POST /api/v1/prompts/:id/cancel and toasts “Cancellation requested.” — apps/local-runtime/src/v3-client.js:749, 4933

**Refs:** `apps/local-runtime/src/v3-client.js` · `apps/local-runtime/src/app.js` · `apps/local-runtime/test/v10-p101-token-integration.test.js`

**Remaining human-only checks.**
- [ ] Open Home on a populated project and confirm the five count cards show Done, In Progress, Blocked, Pending, Needs action and the Open/Open Action Required links land correctly.
- [ ] Send a real attachment (small synthetic file) and confirm the 25 MiB copy/toast is what a user sees.

### 18. `knowledge-and-memory` — Knowledge and Memory: project context, owned preferences and approval

AR: المعرفة والذاكرة: سياق المشروع والتفضيلات والموافقة

data-and-recovery · 7 EN / 7 AR sections · **NO_CHANGE_NEEDED**

**Finding.** Knowledge categories/classifications, memory scope/kind lists, approval/rejection and soft delete match shall-knowledge and memory.js. No wording change.

**Checked claims → evidence.**
- Knowledge categories are the ten listed (product_context … recovery) and classification defaults to internal with the five allowed values. — packages/shall-knowledge/src/index.js:10-21
- Memory scopes are personal, global_engineering, organization, workspace, project, repository, agent, role, conversation, temporary_session; kinds are the five listed. — packages/shall-product/src/memory.js:7-9, 447-448
- Only approved memory applies; project resolution is project_id = ? OR global_engineering (not personal); explicit owner instruction is approved immediately on create. — packages/shall-product/src/memory.js:234-236, 381-390, 398-421
- Delete is a soft delete that keeps version history; Appears only on proposed memories; Approve/Reject buttons render only for proposed rows. — packages/shall-product/src/memory.js:393-397; apps/local-runtime/src/v3-client.js:11366

**Refs:** `packages/shall-knowledge/src/index.js` · `packages/shall-product/src/memory.js` · `apps/local-runtime/src/v3-client.js`

**Remaining human-only checks.**
- [ ] In the Memory view, create a proposed inferred memory, approve and reject one, then delete one and confirm history stays visible.
- [ ] Confirm the Knowledge view really has no add/verify button in the rendered UI (copy claim checked statically only).

## 4b. Links, navigation, screenshots, translations and branding (cross-cutting)

- **Links / navigation:** the corpus has **0 external http(s) URLs** in article text. Navigation is article slug + section anchor (`deepLink`), plus metadata lists `screens` / `actions` / `anchors` / `errorCodes`; the structural gate reports **0 broken anchors**, 27/27 screens mapped and 80/80 actions mapped, and all 30 articles reference a screen. All 18 critical articles reference at least one mapped screen and at least one mapped action.
- **Screenshots / images:** the help source has **no image fields and no `<img>`/markdown image/`.png`/`.jpg`/`.svg` references** (assets manifest is empty by design). Where the text names a button or label, it is a text reference only — no screenshot claim was made or assumed. The missing-images item is therefore “none expected”; a human reviewer should confirm the text labels in the running UI (the per-article human checks say which).
- **Translations:** `en` + `ar`, 160 sections each, all 30 articles localized, AR section ids align 1:1 with EN anchors (0 mismatches); 60 synthetic examples (EN+AR); new Arabic identifiers are bidi-isolated (quality audit clean for bidi). Native Arabic editorial sign-off remains a human check.
- **Branding / compatibility:** the visible help copy uses **Vanthor** (no obsolete product name in help copy); schema identifiers such as `shall.help.source.v1` remain the versioned contract. The brand-guard test passes; `grep` of the new files found no “Shall Control Center”. No legacy compatibility alias was added or changed.
- **Role-specific instructions:** where an action is owner-only (Settings → Schedules, Models, workspace lifecycle, isolated restore, revoke-all, channel approvals), the articles say so; the structural/role claims were spot-checked against the owner gate code and route comments in the per-article claims. A reviewer should still check any instructions that depend on the signed-in role.
- **Manual-run schedule accuracy:** verified against the current w741–w745 flow — `POST /api/v1/schedules/:id/approval-request`, a consumed single-use owner approval bound to the schedule plan, executor gating and stale-plan cancellation. The wording was already updated in `dc7beb28`; this pass verified it and made no further change there.
## 5. Verification evidence (commands actually run)

| Check | Result |
|---|---|
| `node scripts/check-help-coverage.mjs --now 2026-12-25T00:00:00Z` | **exit 1 / RED**, unchanged: structural blockers 0; coverage failures 18 (`missing-critical-verification`); quality findings 37 (36 critical); independentReview 0/18; benchmark 262 unreviewed, top1 100%, critical top1 30/30 |
| `node scripts/check-help-coverage.mjs --structural-only --now 2026-12-25T00:00:00Z` | **exit 0 / STRUCTURAL PASS, NOT release-ready**: 30 articles / 18 critical / 160+160 / 60 / 101 / 72 / 20 / 262; 27/27 screens; 80/80 actions |
| product Help tests (`packages/shall-product/test/help*.test.js` etc.) | **114 pass, 0 fail** |
| runtime help tests `node --test apps/local-runtime/test/*help*.test.js` | **214 tests, 189 pass, 12 fail, 13 skipped**. Baseline was 202 / 187 pass / 2 fail / 13 skip; the new test adds 12 pass. 10 failures are old source-hash/bundle pins (below); 2 are pre-existing environment failures. |
| new `apps/local-runtime/test/help-review-prep-cli.test.js` | **12 pass, 0 fail** — guards, transitions, staleness, CLI end-to-end, prep/store invariants |
| `node scripts/secret-scan.mjs` | **pass: 0 findings** (tracked tree; rerun after staging new files) |
| `node --test apps/local-runtime/test/vanthor-brand-guard.test.js` | pass (7/7 in the brand-guard/src-brand pair; the `branding.test.js` module load fails at baseline due to missing workspace node_modules) |
| source structural diff | 13 field edits only; headings/anchors/counts/catalogue unchanged; quality findings back to the same 37 |

### Expected pin failures (not edited — pins/R01 are out of this worker's scope)

All 10 are old source-hash / byte-size / bundle-digest pins. No structural or content-accuracy assertion fails after the wording was refined. The integrator must refresh these pins (and the two evidence files + R01 manifest) in a separate controlled change; this pass must not be read as green tests.

| Test file:line | Test | Old pin |
|---|---|---|
| `apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js:70` | v1.4.6 source identity | bytes 623098 / SHA 5f889b46… / semantic d53eb4fd… |
| `apps/local-runtime/test/v10-help-new-ui-content-validation.test.js:128` | SW-525 source | bytes / SHA / semantic + counts |
| `apps/local-runtime/test/v10-help-new-ui-content-validation.test.js:651` | SW-525 bundle parity | old w516 bundle hashes |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js:283` | SW-527 pins | old source SHA `5f889b46…` |
| `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js:235` | AUDIT-01 source identity | bytes 624421 !== 623098 |
| `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js:503` | AUDIT-09 H08 inventory recomputed | source SHA at line 541 |
| `apps/local-runtime/test/v10-ux-help-search-independent-audit.test.js:79` | AUDIT-01 w667/w675 top-up | bytes / SHA / semantic |
| `apps/local-runtime/test/v10-ux-help-search-independent-audit.test.js:702` | AUDIT-08 buildHelpBundle digest | old w675 bundle digest 31bbe6f7… (new 2b9a1500…) |
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js:857` | SW-527 validation evidence | pinned input hashes |
| `apps/local-runtime/test/v7-help-pwr-v144.test.js:90` | v1.4.6 source identity | bytes 623098 / SHA / semantic |

Evidence files still containing the old source hash (not edited): `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`, `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` (R01; out of scope). Docs mentioning the old hash: `docs/implementation/CURRENT_CHECKPOINT.md`, `docs/implementation/workstreams/v10-current-pins-ux.md` (not edited).

### Pre-existing environment failures (baseline, not caused by this pass)

- `apps/local-runtime/test/v10-h01-help-runtime.test.js` — `ERR_MODULE_NOT_FOUND` for `@shall/shall-marketplace` (workspace `node_modules` is not installed in this worktree).
- `apps/local-runtime/test/v7-help-s614-live-embeds-terminal-lows.test.js` — same module-not-found load error.
- `apps/local-runtime/test/branding.test.js` (outside help glob) — same module-not-found load error.

## 6. Human review workflow added (store separate from the source)

- **Store:** `docs/help/review/help-review-state.v1.json` — 30 article slots, 18 critical, every decision `null`, no comments, empty event log; `helpSource` hashes match the edited source. **Seeded pending, no self-approval.**
- **Prep data:** `docs/help/review/help-review-prep.v1.json` — per-article verdict, checked claims + refs, changes, human-only checks, reviewer order.
- **CLI:** `node scripts/help-review.mjs queue|show|comment|decide|progress|export|init` (see `docs/help/review/README.md`).
- **Guard:** a decision requires **both** an explicit non-placeholder `--reviewer "<human name>"` and the explicit `--human-attestation` flag. Missing either exits 2 and writes nothing. Automation must not pass the flag. This is a process control, not authentication — the CLI cannot prove who typed it.
- **Transitions:** `approve`, `reject`, `request-changes`; a newer decision supersedes the last and every decision is kept in the append-only `events` array. Comments never change status.
- **Staleness:** every decision stores the SHA-256 of the full article object. If the article later changes, `progress` marks the decision `stale`, approved count drops, and a fresh human decision is required.
- **Honesty:** `progress`/`export` always report `helpGate.ready:false` and `helpGate.sourceReviewed` from the source. No command writes the Help source; the `decide` output states the source was not modified.

Typical reviewer loop:

```bash
node scripts/help-review.mjs queue
node scripts/help-review.mjs show emergency-stop            # EN + AR + prep + state
node scripts/help-review.mjs comment emergency-stop --reviewer "Name" --text "…"
node scripts/help-review.mjs decide emergency-stop --decision approve \
  --reviewer "Name" --human-attestation --note "read EN+AR against source"
node scripts/help-review.mjs export --out reports/help-human-review-progress.json
```

## 7. Remaining human-only checks and limitations

- **0/18 human decisions exist.** Every article remains pending; each per-article section lists its human-only checks. A human must actually read the EN and AR text and record the decision.
- **Static review, not live observation.** Claims were checked against current source, tests and the structural gate. No browser/Chromium session, no screen reader, no packaged macOS/Windows smoke, no real Ollama pull, no real OAuth provider, no physical phone, no live restore drill and no real provider revoke-mid-run were exercised.
- **Arabic** structural checks pass (160/160 sections, anchors aligned, bidi isolation for new identifiers). Native Arabic editorial sign-off is a human check; the prep notes flag the rewritten sentences.
- **No Help review UI was added.** The existing Help Center is read-only (`/api/v1/help/*` GET only) and has no review screen/route. This slice does not touch `v3-client.js`/`shell.js`/`app.js`. A future in-app review panel needs a new local owner-only workflow route (queue/show/comment/decide/export) plus UI, explicit human confirmation, no auto-approval, and tests — the CLI/store is the working path now.
- **Pins / R01 not refreshed** (see §5). The old 10 pin tests will fail until the integrator refreshes them; the strict Help gate remains RED until a real independent review updates the source fields.
- Wording edits were made without bumping `version`/`updatedAt` (same as the recent b1 edit at `dc7beb28`), so `v1.4.6` now has a new byte size and hashes; the report records both old and new.
- No push, PR, merge, fetch, network, credentials, spend, deploy or Kiorly; no `reviewed:true`; no `verifiedAt`/`verifiedBaseline` set.

## 8. Suggested reviewer order (same as `prep.reviewerOrder`)

**Safety & access first (highest consequence)**
1. `emergency-stop` — Emergency stop: freeze new work first, then reconcile what was in flight
2. `full-admin-access` — Full Admin Access: what the grant allows and what it never overrides
3. `workspace-deletion` — Deleting a Workspace and what it keeps
4. `backup-restore` — Backup, verify and restore safely
5. `remote-device-loss` — Lost phone or remote device: revoke access and reconnect
6. `plugin-permissions-oauth` — Plugins and connected accounts: permissions, OAuth return, sign-out and revocation

**Recently changed automation/permission surface**
7. `automations-and-schedules` — Automations and Schedules: one-time scheduled prompts vs recurring rules
8. `plugin-update-rollback` — Update and roll back a plugin without bypassing permission review

**Models, privacy & goals**
9. `models-privacy-budget` — Models, destination, privacy and budget
10. `model-discovery` — Discover and enable local models: Ollama detection, the model selector and limits
11. `goal-create-verify` — Create a Goal and verify its criteria without self-certification
12. `goals-pause-resume-delete` — Goals: pause, resume, delete and restore

**Daily-use surfaces (largest text / last)**
13. `agents-and-artifacts` — Agents, artifacts and sharing: availability, versions and explicit access
14. `missions-lifecycle` — Missions: scope, lifecycle, $0 authorization and the execution ledger
15. `queue-actions` — Queue actions: Edit, Delete with Undo, and Send now
16. `backlog-progress-actions` — Backlog, Progress and Action Required: plan, verify and decide
17. `home-and-chat` — Home and Chat: briefing, sending prompts, attachments and stopping work
18. `knowledge-and-memory` — Knowledge and Memory: project context, owned preferences and approval

18 critical articles, EN + AR (160+160 sections, 60 examples). A full single-reviewer pass is roughly a half-day session; split the safety/access group across two reviewers if time-boxed, never drop an article.

## 9. Evidence files

- `docs/help/review/help-review-prep.v1.json` — machine-readable prep notes (this report is generated from it).
- `docs/help/review/help-review-state.v1.json` — seeded pending human review store.
- `docs/help/review/README.md` — reviewer commands and guard rules.
- `reports/evidence/help-review-prep-2026-12-25.json` — structured evidence (hashes, gate results, test results, pin list).
