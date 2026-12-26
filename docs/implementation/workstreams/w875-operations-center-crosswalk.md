# W875 — Operations Center Wave 0 capability crosswalk (Phase Zero gap analysis)

> **Status:** COMPLETE (docs/evidence + audit test only) · **Verdict:** EXISTING ENGINES ARE LARGELY REAL; OPERATIONS CENTER MUST BE A PROJECTOR + GOVERNED COMMAND ISSUER, NOT A NEW DASHBOARD-ONLY FEATURE
> **Task:** OPERATIONS CENTER WAVE 0 CAPABILITY CROSSWALK · **Tree:** `tree-5b69afa374319480`
> **Worker:** `w875-ops-center-crosswalk` · **Branch:** `swarm/operations-center-capability-crosswalk`
> **Worktree:** `.worktrees/worker-875-ops-center-crosswalk`
> **Base HEAD:** `70d31fb43d8909693f831cd2e58f088146cbe538` (verified clean)
> **Source snapshot audited:** `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29` — lead worktree `local-first/2026-12-24-steer`, read-only via shared git object store; not merged here. Includes W872 G3 token capture, W873 G1 coordinator + goalPromptWorker seam, W874 heartbeat recovery, Round 250 pins/R01. w876 owns app.js G1 injection and is not part of this source snapshot; w877 owns v3-client UI (untouched here).
> **As of:** 2026-12-26 ~15:58–16:05 GST (11:58–12:05 UTC) · Node v24.15.0 · darwin arm64
> **Scope:** LOCAL-ONLY. No push/PR/fetch/`origin`/`gh`, no network, no credentials, zero spend, no external protected-business contact, no full L4, no pins/R01 edits, no product code edits. Only docs/evidence + audit test added.

## 1. Answer first

Delivered ONE consolidated Operations Center capability crosswalk for the existing engines:

- **Markdown:** [`docs/implementation/OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.md`](../OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.md) — 15 sections, master matrix + 40 detailed records + roadmap + contracts + UI reuse + authZ/telemetry.
- **JSON (normative for structured consumers):** [`docs/implementation/OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.json`](../OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.json) — schema `shall.operationsCenterCapabilityCrosswalk.v1`, 40 OC capabilities with source anchors, routes, tests, live evidence, gaps, acceptance criteria, security boundary, telemetry.
- **Additive canonical linkage:** [`docs/implementation/OPERATIONS_CENTER_CROSSWALK_CHANGELOG_2026-12-26.md`](../OPERATIONS_CENTER_CROSSWALK_CHANGELOG_2026-12-26.md) — links canonical `CAPABILITY_GAP_REGISTER_2026-12-25`; canonical states/counts untouched; no competing register.
- **Audit test:** [`apps/local-runtime/test/w875-operations-center-crosswalk.test.js`](../../../apps/local-runtime/test/w875-operations-center-crosswalk.test.js).
- **Evidence:** [`reports/evidence/operations-center-crosswalk-r250/`](../../../reports/evidence/operations-center-crosswalk-r250/README.md).

## 2. Result at a glance

| Dimension | Result |
|---|---|
| OC capabilities | **40** (`OC-01`..`OC-40`); 26/34 canonical ids mapped; 8 canonical ids outside Ops scope (6,15,16,17,19,22,29,36) |
| Classification | reusable-without-changes **2** · reusable-with-integration **16** · needs-architectural-improvement **3** · partial **17** · externally-blocked **2** · missing 0 · deferred 0 |
| Priority (Ops proposal) | P0 **14** · P1 **23** · P2 **3** |
| Proposed Ops wave | W0 **3** · W1 **14** · W2 **10** · W3 **6** · W4 **7** (W5/W6 follow-on roadmap phases, no primary OC row today) |
| Maturity booleans (40 rows) | pureModule **40** · runtimeWired **35** · installed **40** · operational **33** (operational = live running Dev path returned real state at observation or wired default; honest empty allowed; NOT workload qualification) |
| Immediate Wave 1 read-only candidates | **28** rows have an existing-API read-only Ops slice candidate; 12 need new backend (or later wave) |
| Gaps | G1–G8 + F6 residual documented with current status; G1 still dormant (app.js 0 injection refs), G3 wired+installed but no live prompt row yet, G4 model-install paths only, G2 observation store missing |

## 3. Verified quick facts (see crosswalk §2 for full table)

| Fact | Observed |
|---|---|
| Base / source / installed | base `70d31fb4`; lead snapshot `8e0ebf6f`; installed **at start** Dev+Stable `94630db8`, redeployed during audit at 15:59:48/16:00:10 GST to **`8e0ebf6f`** (app.js 14782 lines `0ac35a70…` = git `8e0ebf6f`; v3-client unchanged `197f5d40…`). package-info both now sourceCommit `8e0ebf6f`, build 301, staging true, ad-hoc, notarized false. Dev restarted (pid 5380); Dev health 200 at 12:03:24Z; Stable port 3995 not listening at 12:03Z. |
| A — B heartbeat | compute node `cn_3bda8b13-1cc` vanthor-intel-worker: enrolled, network_health online, last_heartbeat_at `2026-12-26T11:57:59.184Z`; remote worker heartbeat.state=fresh, lastVerified `11:57:59.180Z`, lastOnline `11:57:59.172Z`, lastOffline `10:54:36.317Z`, http 200, consecutiveFailures 0 (W874 `efece734`). Active leases 0, receipts 0. |
| A — disk | `df -k /System/Volumes/Data`: 140,959,408 KiB avail ≈134.4 GiB, Use% 85%. Live storage admission snapshot: freeBytes 146,399,903,744, usedRatio 0.852807, pressure `warn` (warn-free-bytes), readOnly. |
| A — worktrees/backups | `git worktree list`: 376 entries (shared repo metadata). Stable backups dir 51 entries; Dev deploy-backups 43 dirs. Runtime encrypted backup ledger: **0 records**, staging 0; verified restore drill **none**; recovery diagnostics attention (3 findings). |
| Help review | **0/18** human reviewers decided: 18 reviewers, 30 articles, 0 decisions, 0 comments, 0 events; helpGate.ready always false. |
| R01 | blocked / releaseReady:false / valid:false / digestValid:true / errors 5 / pending 3 / signing unknown / artifacts 0; manifest digest `sha256:8ae75c73…`, repo.commit `038b5668`. This docs/test commit changes the tracked tree, so lead must refresh R01 before relying on it at the new HEAD. |
| Dev DB (read-only copy) | prompt_runs=0, work_items=0, goals=0, schedules=0, approvals=0, notifications=0, audit_events=0, resource_usage=0, outcome_events=0, model_scores=0, routing_decisions=0; models=4 active ollama; providers=5 all not_authenticated; compute_nodes=1, compute_leases=0; proactive_findings=1 (backup_stale, open), proactive_scan_runs=100; spending_policies=0; projects=0; workspaces=1; local_ci_evidence_v1=0; verification_runs=0; plugins=0; devices=0; pairing_tokens=0; remote_sessions=0; worktrees=0. |
| Stable DB (read-only copy) | legacy November data: prompt_runs=0, work_items=20 (12 backlog / 4 cancelled / 2 done / 2 waiting_for_authorized_execution_capacity), audit_events=32, devices=3 offline, pairing_tokens=2 expired/used, checkpoints=9, cloud_connections=1, models=17, routing_decisions=10, resource_usage=0, approvals=0, notifications=0, plugins=0. Not current qualification evidence. |
| Live Dev API probes (GET only) | swarm mode=governed enforced=true activeCount=0; Mission Control 200 rows=0; approvals []; compute nodes=1 enrolled leases=0 receipts=0; watchdog runs=0 events=0; notification-plan readOnly candidates=0; storage warn readOnly; recovery attention 3 findings; governance nominal effectiveAuthority=legacy enforcementEnabled=false limitCount=0; ownerReadiness wired=false status=not_run no_qualification_plans; runtime diagnostics untested 6 pass/0 fail/4 untested; health/diagnose attention lastBackupAt=null activeLocalModels=4 recoveryTests=0; readiness overall Blocked ready=false unattendedAllowed=false; qualification healthy=true statePresent=false tickEnabled=false; v7 status budget revision 0 limitCount 0, hardware balanced release enabled=false flag-off; token-accounting/budget-forecast require projectId (Dev projects=0). |

## 4. Top gaps / critical path

1. **G1 P0 — local admission/slot/resource gate dormant.** W873 coordinator + goalPromptWorker seam exist and are tested, but app.js has 0 injection refs; w876 owns app.js injection. No real telemetry feed, no trusted quality report, leases process-local. Until wired, local inference has only scheduler concurrency 2 / project 1 and opt-in resource flags.
2. **G3 P0 — token/cost capture wired & now installed, not yet proven.** W872 localUsage capture is in app.js (1111, 4564, 4577-4578, 4853-4861, 5060-5068) and installed 8e0ebf6f bytes; Dev prompt_runs=0/resource_usage=0 so no real measured row yet. Budget forecast still advisory; actual local cost not settled.
3. **G4 P0 — storage enforcement only on model install paths.** W869 default-ON admission before `/api/v1/models/install` and `/api/v1/settings/models/install`; no prompt-path or attachments/backups/checkpoints/logs/CI guards. F6 ABA residual documented, not fully fixed. Live pressure warn.
4. **G2 P0 — quality ledger/task router pure & unwired.** No runtime observation store; Dev model_scores=0. Wiring today would fail closed `model_qualification_unknown`; that is the intended safe default, not a bypass.
5. **AuthZ P0 — global Ops needs a new backend authorization design.** Most `/api/v1/v7/*` owner read APIs use the instance-owner fallthrough (`requestAuthGate.js:1427-1490`); non-owner accounts get 403; gate only enabled when OAuth configured (`app.js:1462`). Proposed Ops roles/scopes in contract; architecture sign-off before any global Ops endpoint.
6. **Qualification gates stay honest:** R01 blocked, Help review 0/18; advisory surfaces (Help review, merge-train Mission view, budget forecast, Mission Control reads) are not enforcement.

## 5. Reusable UI surfaces / patterns (no w877 files edited)

- Unified sidebar model `sidebarModel.js:106-112` (Work: goals/queue/backlog/progress/needsAction; needsAction→actions view; **Approvals has no unified-sidebar entry** today).
- Dedicated Approvals panel (`renderApprovalsView` v3-client.js:7617 / `loadApprovalsView`:7677), Goals view (:4097-4136), Queue/goal chips (:5361-5366), Compute view (:153), files/worktrees view (:4170-4188), Remote Control + mobile transport panel (:31280-31305).
- Settings V7 sections via `v7SectionShell` (:20124): Mission/Morning/Night Shift (:29069-29081, :28031-28059), budget forecast (:20309), hardware (:22422), watchdog (:22423), token accounting (:13966), storage admission (:21167), help review (:18633-18665), merge-train Mission view (:28147-28155, :29128+), stop control (:25664).
- Patterns: on-demand loading gated by active view (no global polling timer), owner/non-owner honest messages, aria + data-* hooks, en/ar/RTL, modal/toast/api helpers.

## 6. Roadmap / Wave 1 split

- **Wave 0** closure: this crosswalk, canonical linkage, authZ contract, R01/Help gates stay honest.
- **Wave 1**: land G1 (w876 app.js injection + telemetry + quality), prove G3 with real prompt, G4 prompt-path/durable-write guard, G2 observation store; surface read-only Ops tiles from existing owner APIs (swarm, Mission Control, approvals, watchdog, compute, diagnostics, storage, remote-mobile status).
- **Wave 2**: unified read-only Ops read model + SSE/event transport + notification delivery/persistence + G5 context budget + recovery evidence.
- **Wave 3**: governed command/control (approval-bound, idempotent, audited), kill/reassign, incident/stop-control spine.
- **Wave 4**: compute coordinator dispatch, CI placement/cache, worktree ownership/change-impact, connectors under sandbox, mobile relay only under security design.
- **Wave 5/6**: full observability platform (logs/traces/metrics/alerting/incident history); enterprise federation/scale. No OC row is assigned primarily to these waves today.
- Immediate Wave 1 candidates using existing APIs vs needing new backend: crosswalk §10 / JSON `immediateWave1`.

## 7. Validation and evidence

- `node --test apps/local-runtime/test/w875-operations-center-crosswalk.test.js` — run result in evidence directory (`validation.txt`).
- Python checks: JSON/counts/canonical/roadmap/source+test existence at snapshot — 0 bad refs across all rows.
- Secret scan `node scripts/secret-scan.mjs`: 0 findings (4386 files incl. new). Legacy-brand guard `node scripts/branding/check-legacy-branding.mjs --json`: exit 0, 0 unallowed (4313 pre-existing findings all allowlisted); W875 new files contribute 0 findings. `git diff --cached --check`: clean.
- No full L4, no existing product tests executed by this worker, no live model call, no restore drill; Dev redeploy observed (not initiated by w875).

## 8. Files added by w875

- `docs/implementation/OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.md` (generated from JSON)
- `docs/implementation/OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.json`
- `docs/implementation/OPERATIONS_CENTER_CROSSWALK_CHANGELOG_2026-12-26.md`
- `docs/implementation/workstreams/w875-operations-center-crosswalk.md` (this)
- `apps/local-runtime/test/w875-operations-center-crosswalk.test.js`
- `reports/evidence/operations-center-crosswalk-r250/` (README, summary.json, validation.txt, secret-scan.txt, diff-check.txt)

No edits to `apps/local-runtime/src/app.js` (w876), `apps/local-runtime/src/v3-client.js` (w877), pins, R01 or canonical register.
