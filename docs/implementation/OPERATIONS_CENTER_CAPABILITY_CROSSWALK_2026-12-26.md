# Operations Center Wave 0 Capability Crosswalk — 2026-12-26

> **Status:** COMPLETE (additive Phase Zero crosswalk; docs/evidence + audit test only) · **Tree:** `tree-5b69afa374319480` · **As of:** 2026-12-26 (Asia/Dubai) · **Author:** `w875-ops-center-crosswalk`
> **Branch:** `swarm/operations-center-capability-crosswalk` · **Worktree:** `.worktrees/worker-875-ops-center-crosswalk` · **Base HEAD:** `70d31fb43d8909693f831cd2e58f088146cbe538` · **Source snapshot audited:** `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29` (lead worktree `local-first/2026-12-24-steer`, read-only via git object access; not merged here)
> **Machine-readable twin (normative for structured consumers):** [OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.json](OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.json)
> **Canonical register integrated:** [CAPABILITY_GAP_REGISTER_2026-12-25.md](CAPABILITY_GAP_REGISTER_2026-12-25.md) / [.json](CAPABILITY_GAP_REGISTER_2026-12-25.json) — additive crosswalk only; no canonical capability state, count or weighted indicator changed.

**Scope:** LOCAL-ONLY, read-only analysis. No push/PR/fetch/origin/`gh`, no network, no credentials, zero spend, no external protected-business contact, no full L4, no pins/R01 edits, no product code edits (only docs/evidence + audit test). Lead worktree was not modified; source lines were read from the shared git object store at `8e0ebf6f`.

---

## 1. Answer first

- **40 Operations Center capabilities** crosswalked across code, APIs, UI, tests and actual runtime state; **26 of 34 canonical capability ids (5–38)** mapped, **8 canonical ids are outside this Ops scope** (memory, research, computer control, workflow studio, knowledge graph, marketplace, game studio, branding).
- **Classification:** `reusable-without-changes` × 2 · `reusable-with-integration` × 16 · `needs-architectural-improvement` × 3 · `partial` × 17 · `externally-blocked` × 2.
- **Priority (Ops proposal):** P0 × 14 · P1 × 23 · P2 × 3 · **Wave 0–6 proposal:** W0×3 · W1×14 · W2×10 · W3×6 · W4×7 · W5×0 · W6×0. W5 and W6 are follow-on roadmap phases with no primary OC row today (full observability platform; enterprise federation).
- **Maturity booleans (40 rows):** pure module 40 · runtime-wired 35 · installed 40 · operational 33 (operational = live path returned real state at observation; honest empty allowed; NOT workload qualification).
- **The only audited module that changes authoritative prompt/goal adoption is `globalSwarmAdmission` (governed by default; live Dev shows mode=governed, enforced=true, activeCount 0, maxGlobal 8 with 1 Lead-reserved seat).**
- **G1 is still DORMANT at `8e0ebf6f`:** `localAIRuntimeAdmission` coordinator + `goalPromptWorker` seam exist (W873) and the file is now in installed bundles, but `app.js` has **0** references to `localAIAdmission`/`localAIRuntimeAdmission`; w876 owns app.js G1 injection and that branch is not merged into the source snapshot.
- **G3 is wired in source and now installed (8e0ebf6f)** for chat+coding (`ollamaChatModelWithUsage`/`ollamaCodingModelWithUsage` → localUsageLedger → `resource_usage`), but **not yet proven by a real local prompt**: Dev `prompt_runs=0`, `resource_usage=0`.
- **G4:** W869 storage admission is default-ON on the two local model install routes only; no prompt-path/durable-write guard yet; storage GET at 12:01:47Z says **pressure=warn**, read-only. Scanner F6 ABA residual remains documented, not fully fixed.
- **Live runtime truth (Dev, port 3996):** health ok; Mission Control rows=0; approvals=[]; swarm governed; compute nodes=1 enrolled, leases=0, receipts=0; watchdog runs=0; notification plan readOnly candidates=0; recovery diagnostics attention with 3 findings (0 encrypted backups, no verified restore drill, retention unset); governance diagnostics nominal with **effectiveBudgetAuthority=legacy and legacy.enforcementEnabled=false**; runtime diagnostics **untested** (6 pass / 0 fail / 4 untested); v7 readiness **Blocked**, unattendedAllowed=false; qualification healthy but statePresent=false, tickEnabled=false; token-accounting/budget-forecast require a project and Dev has **0 projects**.
- **Help human review 0/18** (18 reviewers, 30 articles, 0 decisions, 0 comments, 0 events). **R01 blocked / releaseReady:false** (digestValid true, valid false, 5 errors, 3 pending, signing unknown, artifacts 0).
- **B heartbeat recovered online:** node `cn_3bda8b13-1cc` (`vanthor-intel-worker`), status enrolled, network_health online, last_heartbeat_at `2026-12-26T11:57:59.184Z`; remote worker heartbeat.state=`fresh`, lastVerifiedAt `2026-12-26T11:57:59.180Z`, http 200, consecutive failures 0, TTL 300000ms / interval 60000ms (W874 commit `efece734`). Node has 0 active leases/receipts — recovery is freshness, not job evidence.
- **Disk:** `df -k /System/Volumes/Data` = 140,959,408 KiB available (≈134.4 GiB), Use% 85%; live storage snapshot freeBytes=146,399,903,744 (≈136.3 GiB), usedRatio=0.852807.
- **Critical path:** w876 G1 injection + real telemetry/quality (P0) → prove G3 with one real local prompt → G4 prompt-path/durable-write storage guard → G2 observation store/quality routing → backend scoped authZ design before any global Ops read/command → keep R01/Help gates honest.

---

## 2. Quick facts verified at observation (2026-12-26 ~12:00–12:05 UTC / 16:00–16:05 GST)

| Fact | Observed value | Note |
|---|---|---|
| Base HEAD (this worker) | `70d31fb43d8909693f831cd2e58f088146cbe538` | branch `swarm/operations-center-capability-crosswalk`; local `origin/main` cache equals it; no fetch |
| Local `main` ref | `746928e143607aef4ffc38334b93ff5920a5c324 (stale local ref; not used)` | stale local ref; not used |
| Lead worktree source | `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29` | `local-first/2026-12-24-steer`; read-only; includes W872 G3, W873 G1 seam, W874 heartbeat, Round 250 pins/R01 |
| Installed at start (~15:58 GST) | Dev+Stable `94630db80f4d674afe406e462ee3a7ec908cda66` build 301 | package-info read then; pre-round-250 app.js 14737 lines `d064b2e7…` |
| Installed at end (~16:00+ GST) | **Dev+Stable `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29`** build 301, 0.1.0, staging true, ad-hoc, notarized false | **redeployed during this audit** at 15:59:48 (Dev) / 16:00:10 (Stable); app.js now 14782 lines `0ac35a70…` = git 8e0ebf6f; v3-client `197f5d40…` equals 8e0ebf6f; package-info updated 15:59:50 |
| Installed vs source at end | app.js bytes equal `8e0ebf6f`; includes G3 capture and W874; **app.js still 0 refs to `localAIAdmission`/`localAIRuntimeAdmission`** | localAIRuntimeAdmission.js file present in bundle but gate seeded only in goalPromptWorker (dormant). Dev restarted (new ShallHost pid 5380); Dev health 200 at 12:03:24Z; Stable port 3995 not listening at 12:03Z |
| B compute heartbeat | `cn_3bda8b13-1cc (vanthor-intel-worker)` · status `enrolled` · `online` · last `2026-12-26T11:57:59.184Z` | live `/api/v1/compute/summary`: nodes=1, leases=0, receipts=0 |
| B remote-worker heartbeat | state `fresh` · lastVerified `2026-12-26T11:57:59.180Z` · lastOnline `2026-12-26T11:57:59.172Z` · lastOffline `2026-12-26T10:54:36.317Z` · http 200 | W874 `efece734`; identity reconciliation present; interval 60s TTL 300s |
| Disk / storage pressure | /System/Volumes/Data 971,298,980 KiB total, 798,407,304 used, 140,959,408 avail ≈ 134.4 GiB, Use% 85% (live at ~12:00Z) | live storage admission `warn (warn-free-bytes)`, freeBytes 146399903744, usedRatio 0.852807 at 2026-12-26T12:01:47.675Z |
| Worktrees | 376 `git worktree list` entries | shared repo metadata; dev DB worktrees=0; this worker did not modify others' worktrees |
| Backups | Stable backups dir entries 51; Dev deploy-backups dirs 43; runtime encrypted backups **0**; verified restore drill **none** | Dev v7.backup.state.v1 backups=[] staging=[] (updated 11:24:48Z); backups table=0; recovery diagnostics `attention`: no_encrypted_backup_recorded, restore_drill_not_recorded, backup_retention_unset |
| Help review | reviewers 18 · articles 30 · decisions 0 · comments 0 · events 0 | **0/18** human review; helpGate.ready always false; promotion manual CLI |
| R01 manifest (lead snapshot) | gateStatus `blocked` · releaseReady `False` · digestValid `True` · errors 5 · pending 3 · signing `unknown` · artifacts 0 | manifestDigest `sha256:8ae75c738c3271…`; repo.commit `038b566884a31eb57dfc42f653ee82f7bfbbab5e`; candidate `v10-r01-source-checkout-038b566884a3`; generatedAt 2026-12-26T11:50:00.000Z |
| Dev DB (read-only temp copy) | 192 tables: prompt_runs=0, work_items=0, goals=0, schedules=0, approvals=0, notifications=0, audit_events=0, resource_usage=0, outcome_events=0, models=4, model_scores=0, routing_decisions=0, providers=5 (all not_authenticated), compute_nodes=1, compute_leases=0, plugins=0, devices=0, pairing_tokens=0, remote_sessions=0, worktrees=0, local_ci_evidence_v1=0, verification_runs=0, proactive_findings=1, proactive_scan_runs=100, spending_policies=0, projects=0, workspaces=1, shall_account_sessions=20600 | honest empty state; no live prompt has ever run in Dev DB |
| Stable DB (read-only temp copy) | 179 tables: prompt_runs=0, work_items=20 (12 backlog, 4 cancelled, 2 done, 2 waiting_for_authorized_execution_capacity), audit_events=32 (legacy execution.dispatched 9/completed 9/etc.), devices=3 offline (Nov 26), pairing_tokens=2 used/expired, checkpoints=9, cloud_connections=1, models=17, routing_decisions=10, resource_usage=0, approvals=0, notifications=0, plugins=0, spending_policies=1 | legacy November 2026 data; not current qualification evidence |
| Live Dev API probes (GET only) | health 200; mission-control 200 rows=0; approvals 200 []; swarm status 200 mode=governed enforced=true activeCount=0; compute summary 200 nodes=1 leases=0 receipts=0; watchdog 200 runs=0 events=0; notification-plan 200 readOnly candidates=0; storage admission 200 pressure=warn; recovery diagnostics 200 attention/3 findings; governance diagnostics 200 nominal/effectiveAuthority=legacy/enforcementEnabled=false; owner readiness 200 wired=false status=not_run; runtime diagnostics 200 untested 6 pass/0 fail/4 untested; health/diagnose 200 attention lastBackupAt=null activeLocalModels=4; readiness 200 Blocked/ready=false/unattendedAllowed=false; qualification status 200 healthy=true statePresent=false tickEnabled=false; v7 status 200 budgetRevision=0 limitCount=0 hardwareReleaseEnabled=false | probes 12:01:33Z–12:01:47Z, post-redeploy recheck 12:03Z–12:05Z returned same statuses; token-accounting 400 projectId required (404 for nonexistent projectId); budget forecast 400 projectId required |

> **Note on redeploy:** installed Dev/Stable changed from `94630db8` to `8e0ebf6f` while this audit ran (app resource mtimes 15:59:48/16:00:10 GST). The redeploy was performed by the round owner/lead, **not by this worker**. All post-redeploy statements use the `8e0ebf6f` installed state; the earlier `94630db8` state is preserved here for honesty.

---

## 3. How to read this crosswalk

**Evidence labels.** `MEASURED_STATIC_SOURCE` = exact file:line read at source snapshot `8e0ebf6f` (audit test verifies existence + range); `LIVE_READONLY_PROBE` = GET-only local Dev runtime response / read-only temp DB copy; `STATIC` = test file exists but not executed by this crosswalk; `NOT RUN` = full suite/L4/live model call/restore drill not executed.

**Maturity is layered, not a single state.** Each row records four booleans:

| Layer | Meaning |
|---|---|
| `pureModule` | domain logic exists in a pure module/service |
| `runtimeWired` | invoked by production runtime code / route on the live path |
| `installed` | present in installed Dev+Stable bundles (at end of observation `8e0ebf6f`) |
| `operational` | live running Dev path returned real state at observation (honest empty allowed) or is configured by default; **not** proof a real workload executed or was qualified |

**Classification order** (7-value enum; every row has exactly one):

| Classification | Meaning | Count |
|---|---|---:|
| `reusable-without-changes` | existing implementation is authoritative/wired and can be surfaced/used as-is with no code changes (only read-model composition outside it). | 2 |
| `reusable-with-integration` | existing core/module is sound but needs wiring/composition into runtime or Ops read model. | 16 |
| `needs-architectural-improvement` | implemented but the architecture is inadequate for the Ops goal (e.g. no OS sandbox, owner-only fallthrough authZ, fragmented policy). | 3 |
| `partial` | only part of the capability exists/works; significant pieces missing. | 17 |
| `missing` | no meaningful implementation exists. | 0 |
| `deferred` | intentionally not now (not used for any row as primary). | 0 |
| `externally-blocked` | closure depends on a genuine external/human dependency (signing artifacts, human attestation); advisory state must stay honest. | 2 |

**Summary counts.**

| Dimension | Counts |
|---|---|
| Priority | P0=14 · P1=23 · P2=3 |
| Proposed Ops wave (0–6) | W0=3 · W1=14 · W2=10 · W3=6 · W4=7 · W5=0 · W6=0 |
| Maturity level | operational=33 · installed-unwired=5 · runtime-wired-not-operational=2 |
| Booleans | pureModule=40 · runtimeWired=35 · installed=40 · operational=33 |
| Immediate Wave 1 read-only candidates | 28 rows have `immediateWave1Candidate=true` (an Ops read-only slice can start Wave 1 on existing APIs; full capability may still be later wave) |
| Canonical ids | covered 26 / 34; not in Ops scope: 6, 15, 16, 17, 19, 22, 29, 36 |

---

## 4. Master matrix — 40 Operations Center capabilities

| ID | Capability | Canonical ids | Classification | Priority | Wave | Maturity (P/R/I/O) | Stage | Top gap / missing integration |
|---|---|---|---|---|---:|---|---|---|
| OC-01 | Mission Control aggregate (mission-control / morning report) | 26 | `reusable-with-integration` | P1 | 2 | yes/yes/yes/yes | operational | global-read-model-missing |
| OC-02 | Mission Control notification plan (read-only projection) | 26, 18 | `partial` | P1 | 2 | yes/yes/yes/yes | operational | no-ui-consumer |
| OC-03 | Approval management + Approvals UI / S-01 grid-approval | 26, 7 | `reusable-with-integration` | P0 | 1 | yes/yes/yes/yes | operational | no-unified-sidebar-entry |
| OC-04 | Agent Supervisor / Run watchdog & escalation | 8, 34 | `partial` | P0 | 3 | yes/yes/yes/yes | operational | no-kill-reassign-consumer |
| OC-05 | Agent orchestration / Auto Team planning (read-only plans) | 5, 20 | `partial` | P1 | 3 | yes/yes/yes/yes | operational | planning-only-no-execution-consumer |
| OC-06 | Global swarm admission (authoritative gate + status/revoke) | 34, 8 | `reusable-without-changes` | P0 | 1 | yes/yes/yes/yes | operational | — |
| OC-07 | Goals (owner-set outcomes, acceptance criteria, verified progress) | 5, 11, 26 | `reusable-with-integration` | P1 | 1 | yes/yes/yes/yes | operational | no-cross-project-ops-aggregate |
| OC-08 | Prompt queues & steer (prompt lifecycle + queue UI) | 5, 28 | `reusable-with-integration` | P1 | 1 | yes/yes/yes/yes | operational | no-global-ops-queue-view |
| OC-09 | Task execution / DurablePromptScheduler (single authoritative prompt runner) | 8, 34 | `reusable-without-changes` | P0 | 1 | yes/yes/yes/yes | operational | missing-unified-execution-telemetry |
| OC-10 | Task scheduling & Automations (schedules, retry, approval, run-now) | 18 | `reusable-with-integration` | P1 | 1 | yes/yes/yes/yes | operational | executor-opt-in-default-off |
| OC-11 | Night Shift autonomous off-hours executor | 18, 14 | `reusable-with-integration` | P2 | 3 | yes/yes/yes/yes | operational | executor-opt-in-default-off |
| OC-12 | Device management / pairing / connectivity | 9, 28 | `partial` | P1 | 3 | yes/yes/yes/yes | operational | connectivity-monitor-script-only |
| OC-13 | Compute Network / compute nodes & leases (worker-reported) | 9 | `partial` | P1 | 4 | yes/yes/yes/yes | operational | no-coordinator-dispatch |
| OC-14 | Distributed computing / local CI runner / remote worker daemon | 9, 34, 38 | `partial` | P1 | 4 | yes/yes/yes/yes | operational | no-product-runtime-integration |
| OC-15 | Heartbeats, fencing & crash recovery (prompt/goal/lease/checkpoint) | 24, 34 | `reusable-with-integration` | P1 | 2 | yes/yes/yes/yes | operational | no-unified-freshness-view |
| OC-16 | Model routing & provider inventory (role routing + V7 routing team planning) | 13, 23 | `partial` | P1 | 2 | yes/yes/yes/yes | operational | v7-routing-not-dispatch-path |
| OC-17 | Local AI admission / pool / concurrency / broker / resource scheduler (G1) | 23, 35, 13 | `reusable-with-integration` | P0 | 1 | yes/no/yes/no | installed-unwired | G1 |
| OC-18 | Local AI quality ledger & task-class router (G2) | 23, 13 | `reusable-with-integration` | P0 | 2 | yes/no/yes/no | installed-unwired | G2 |
| OC-19 | Local AI real token/usage capture (G3) — Ollama prompt_eval_count/eval_count -> resource_usage | 14, 23 | `reusable-with-integration` | P0 | 1 | yes/yes/yes/no | runtime-wired-not-operational | G3-partial |
| OC-20 | Context compression planner & token budget (G5) | 13, 23 | `reusable-with-integration` | P1 | 2 | yes/no/yes/no | installed-unwired | G5 |
| OC-21 | Worktree ownership & change-impact planners (G6) | 10, 38 | `reusable-with-integration` | P1 | 4 | yes/no/yes/no | installed-unwired | G6 |
| OC-22 | CI workload placement & cache policy (G7) | 38, 9 | `reusable-with-integration` | P2 | 4 | yes/no/yes/no | installed-unwired | G7 |
| OC-23 | Resource / thermal / hardware intelligence & resource profiles | 35, 33 | `partial` | P1 | 2 | yes/yes/yes/yes | operational | resource-gates-opt-in-default-off |
| OC-24 | Token accounting & Outcome Economics (reporting over resource_usage) | 14 | `reusable-with-integration` | P1 | 1 | yes/yes/yes/yes | operational | G3-rows-not-yet-produced |
| OC-25 | Budget ledger / unified SpendingAuthority / forecast | 14 | `partial` | P1 | 1 | yes/yes/yes/yes | operational | unified-spending-opt-in-default-off |
| OC-26 | Storage budget / inventory scanner / admission enforcement (G4) + F6 residual | 35, 31 | `reusable-with-integration` | P0 | 1 | yes/yes/yes/yes | operational | G4-prompt-path-storage-gate-missing |
| OC-27 | Security policies / execution boundary / egress / policy precedence | 7, 33 | `needs-architectural-improvement` | P0 | 1 | yes/yes/yes/yes | operational | egress-enforcement-opt-in-default-off |
| OC-28 | Operational intelligence / proactive findings & product intelligence | 27, 32 | `reusable-with-integration` | P1 | 2 | yes/yes/yes/yes | operational | no-unified-ops-findings-timeline |
| OC-29 | Observability / diagnostics / audit logs | 32, 34 | `partial` | P1 | 2 | yes/yes/yes/yes | operational | no-structured-logs-traces-metrics |
| OC-30 | Incident / emergency control & stop-control (global stop, drain, cancel, resume) | 32, 33, 34 | `partial` | P1 | 3 | yes/yes/yes/yes | operational | no-unified-incident-record |
| OC-31 | Git / worktrees / integration queue / merge trains / local CI | 10, 38 | `partial` | P1 | 4 | yes/yes/yes/yes | operational | merge-train-mission-view-read-only |
| OC-32 | Recovery & backup engines (encrypted backup, staged restore, isolated restore, drills) | 24, 31 | `partial` | P1 | 2 | yes/yes/yes/yes | operational | no-encrypted-backup-recorded |
| OC-33 | Plugin infrastructure / Universal Connector Hub | 21 | `partial` | P1 | 4 | yes/yes/yes/yes | operational | no-mcp-runtime |
| OC-34 | Notifications / outbox / proactive delivery | 18, 26 | `partial` | P2 | 3 | yes/yes/yes/yes | operational | no-delivery-receipts |
| OC-35 | Mobile remote control / pairing / relay (same-origin local HTTP slice) | 28, 9 | `partial` | P1 | 4 | yes/yes/yes/yes | operational | relay-not-configured |
| OC-36 | Account / workspace / project isolation & authorization boundaries | 30, 33 | `needs-architectural-improvement` | P0 | 0 | yes/yes/yes/yes | operational | cross-workspace-ops-authz-missing |
| OC-37 | Help review & release governance gates (G8 advisory boundary) | 37 | `externally-blocked` | P0 | 0 | yes/yes/yes/yes | operational | G8 |
| OC-38 | Release provenance / R01 source-to-build manifest & deployment trust | 25 | `externally-blocked` | P0 | 0 | yes/yes/yes/no | runtime-wired-not-operational | G8 |
| OC-39 | Independent quality & verification evidence gate (P0 qualification) | 11 | `partial` | P0 | 1 | yes/yes/yes/yes | operational | evidence-gate-not-enforced-everywhere |
| OC-40 | Secure sandbox & execution isolation (P0 security boundary) | 12 | `needs-architectural-improvement` | P0 | 1 | yes/yes/yes/yes | operational | no-os-sandbox-primitive |

Stage legend: `operational` > `runtime-wired-not-operational` > `installed-unwired` > `implemented-pure-unwired`. P/R/I/O = pureModule/runtimeWired/installed/operational.

---

## 5. Known P0 gaps G1–G8 and F6 residual (at source `8e0ebf6f` + live app)

| Gap | Status at source snapshot + live app | Owning OC row(s) |
|---|---|---|
| G1 | [P0 Wave A] local-model admission/slot/resource gate absent from live local inference. Lead snapshot: localAIRuntimeAdmission coordinator + goalPromptWorker seam implemented/tested (W873) but DORMANT: app.js has 0 injection refs; w876 owns app.js G1 injection. No real telemetry feed, no trusted quality report, leases process-local. See OC-17. | OC-17 |
| G2 | [P0 Wave A] local model selection score-based; localModelQualityLedger/localModelTaskRouter pure & unwired; no runtime observation store; Dev model_scores=0. See OC-18. | OC-18 |
| G3 | [P0 Wave A] token/cost capture: W872 localUsage->resource_usage wired in source and now installed app (8e0ebf6f) for chat+coding; not yet proven by a real local prompt run (Dev prompt_runs=0/resource_usage=0). Budget forecast remains advisory; budget settlement lacks actual local cost. See OC-19. |  |
| G4 | [P0 Wave A] storage enforcement W869 default-ON only on two model install routes; no prompt-path/durable-write guard; scanner F6 ABA residual documented; storage admission GET read-only status (pressure warn). See OC-26. |  |
| G5 | [P1] contextCompressionPlanner unwired; fixed num_ctx 16384; no token budget/protected segments. See OC-20. | OC-20 |
| G6 | [P1] worktreeOwnershipPlanner/changeImpactPlanner unwired; routes call create/release directly. See OC-21. | OC-21 |
| G7 | [P1/P2] ciWorkloadPlacement manual runner only; ciCachePolicy unwired; no runtime CI placement/cache. See OC-22. | OC-22 |
| G8 | [P2] advisory surfaces not enforcement: Help review 0/18, merge-train Mission view read-only, budget forecast No enforcement, Mission Control read-only rows; do not count as enforcement. See OC-01/02/31/37/38. | OC-37, OC-38 |
| F6_residual | Storage scanner directory-symlink TOCTOU/ABA: path-based readdir/lstat cannot fully exclude a swap-and-restore ABA within one syscall window; W861 hardened detection/fail-closed on detectable change and documented residual (docs/implementation/workstreams/w861-scanner-storage-audit-fixes.md:19-32,123-135). Not an open data-leak; do not claim fully fixed. |  |

> **F6 residual:** the storage scanner is path-based; a swap-and-restore ABA inside one syscall window can still evade detection. W861 hardened detection/fail-closed on detectable change and documented the residual. It is **not** claimed fully fixed.

---

## 6. Authorization boundaries — owner read APIs vs cross-workspace global Ops

| Aspect | Current verified state | Consequence for Operations Center |
|---|---|---|
| Central gate | `requestAuthGate.js:1427-1490`: unknown/non-wired routes fall through **only** for DB instance owner; other signed-in accounts get 403 `authz/route-not-wired` | Existing owner read APIs cannot be reused as global cross-workspace Ops APIs for other accounts |
| Owner-only families | remote-control, help, release provenance, local-ci, swarm admission, workspace-tree explicit owner-only (`requestAuthGate.js:81-125`) | Ops global views need a new backend auth design, not relaxed gates |
| Gate enablement | `authRouteGateEnabled = authConfigured || authTestMode` (`app.js:1462`); `authConfigured` false without Google OAuth/redirect (`app.js:1221-1222`) | Auth-unconfigured instance is legacy single-owner mode; Ops must label it and not expose LAN by default |
| Project/workspace | PrincipalAuthorizationService derives principal from live `shall_account_sessions` rows; caller-supplied identity never trusted (`principalAuthorization.js:1-16`); per-resource workspace/project/device authorization wired for several families | Good foundation for scoped Ops roles; not yet an ops role/scope model |
| Approvals | actor DB-derived; `authzApprovalTargetRequire`; body actor/approver ignored (`missionControlUseCases.js`, routes:39-55) | Keep for any Ops approval command; never client-supplied approver |
| Proposed (not implemented) | Ops roles `ops_viewer`, `ops_operator`, `ops_approver`, `ops_admin` bound to principal + workspace/project membership; server-derived scope; audit every sensitive read/command | **Wave 0 contract + architecture sign-off before any global Ops endpoint** |

Detail contract: see JSON `unifiedOperationalContracts.authorizationBoundary`.

---

## 7. Telemetry ownership & freshness

| Domain | Telemetry owner (source of truth) | Freshness / observed state |
|---|---|---|
| Swarm admission | global_swarm_admission leases/events/state + live status | live at 12:01Z: governed, enforced, activeCount 0, leases [] |
| Prompt execution | prompt_runs/prompt_events + DurablePromptScheduler | Dev prompt_runs=0; no run-level telemetry endpoint |
| Watchdog | v7.runtime.state watchdog + watchdogRecovery checkpoints | live runs=0 events=0; tick 5000ms default; admission block opt-in off |
| Compute nodes | compute_nodes.last_heartbeat_at (stale after 5 min), compute_leases/receipts | node fresh 11:57:59Z; leases 0 receipts 0 |
| Remote worker | state.json / journal.ndjson daemon | fresh heartbeat 11:57:59Z, interval 60s TTL 300s; tooling outside app runtime |
| Resource/thermal | hostResourceFacts probe + resourceProfiles/hardwareIntelligence state | hardware profile balanced, hasState evaluatedAt 12:01:47Z; enforcement opt-in off |
| Budget/spending | legacy budgetLedger state row or unified spending state | live effectiveAuthority=legacy, enforcementEnabled=false, limitCount=0 |
| Storage | storage snapshot/scan + admission preview | snapshot capturedAt 12:01:47Z, pressure warn, on-demand scan ~25s |
| Recovery/backups | v7.backup.state.v1 + recovery diagnostics | state updated 11:24:48Z with 0 backups; diagnostics attention 3 findings |
| Diagnostics | request-time projections (health/runtime/governance/reliability/recovery/owner-readiness/readiness) | live statuses nominal/attention/untested; no unified freshness registry |
| Notifications | notifications table + mission notification plan preview | notifications 0; plan candidates 0 readOnly |

**Principle proposed:** each domain engine owns its telemetry; Operations Center is a read-only projector + governed command issuer, never a second writer. Any stale/unknown value must never be coerced to healthy/zero.

---

## 8. Proposed unified operational contracts (all `PROPOSED — not implemented`)

| Contract | Schema id | Required fields (summary) | Rules |
|---|---|---|---|
| Event envelope | `shall.ops.event.v1` | id, seq, occurredAt, observedAt, ingestedAt, source{service,instance,deviceId?,host}, scope{accountId,workspaceId,projectId?}, category, type, severity, correlation{traceId,runId?,goalId?,workItemId?,leaseId?,approvalId?}, actor{kind,id,via}, summary, evidenceRefs[], freshness, payload(bounded), redaction | append-only; unique idempotency key; producers own events; Ops projects only; occurredAt≠observedAt≠ingestedAt; no raw prompt/credentials |
| Telemetry fact | `shall.ops.telemetryFact.v1` | sourceOwner, capturedAt, observedAt, ttlMs, stale, trust(trusted/owner_supplied/derived), unit, value, reasonIfUnavailable | stale/unknown never coerced healthy/zero; each engine owns its telemetry; per-source freshness thresholds |
| Command request (Wave 3+) | `shall.ops.command.v1` | requestId, idempotencyKey, actor, scope, action, target, desiredState, approval{required,approvalId?}, expiresAt, preconditionDigest, correlationId | server-side principal auth; approval-bound high-impact actions; idempotent receipt; reconcile actual effect; audit every command |
| Ops read model | `GET /api/v1/ops/overview?scope=...` | sections mission/queue/approvals/agents-watchdog/compute-devices-remote/localAI/resources/budget-storage/security-incidents/recovery/ci-worktrees/diagnostics-audit; each {status ok|degraded|stale|unavailable|forbidden, asOf, source, freshness, counts, items[], limitations[]} | server derives authorized scope; read-only; honest zero; unavailable never looks green |

Full field lists and rules are in the JSON under `unifiedOperationalContracts`.

---

## 9. Wave 0 → 6 roadmap (mapped to existing workstreams, preserving P0 qualification priorities)

### Wave 0 — Phase Zero closure, contracts & gates

**Objective:** Freeze the crosswalk, define the unified Ops envelopes/authZ/freshness contracts, keep P0 qualification gates honest; no new runtime commands.

**Existing workstreams / evidence:** w875 crosswalk (this); W868 runtime integration audit; R01 source manifest gate; Help review human gate (w841/w862); CURRENT_CHECKPOINT CP-380 / Round 250

**OC rows:** OC-36, OC-37, OC-38

**Exit criteria:**
- Crosswalk JSON+MD accepted; canonical register cross-linked without competing register
- AuthZ design for global Ops (roles/scopes) signed off before any new backend endpoint
- R01/Help review states remain blocked/0-18 with honest labels
- Installed/source/lead SHAs recorded

### Wave 1 — P0 runtime integration & read-only reuse of existing APIs

**Objective:** Land the P0 runtime gaps already queued in Wave A (G1-G4) and surface read-only Ops tiles using existing owner APIs; do not build a new dashboard backend yet.

**Existing workstreams / evidence:** W876 app.js G1 injection (branches swarm/g1-local-ai-runtime-app-injection); W873 G1 coordinator/seam (lead); W872 G3 token capture (lead); W869 storage runtime enforcement; W874 heartbeat recovery; W794 swarm admission; W868 call-site map

**OC rows:** OC-03, OC-06, OC-07, OC-08, OC-09, OC-10, OC-17, OC-19, OC-24, OC-25, OC-26, OC-27, OC-39, OC-40

**Exit criteria:**
- w876 injection + real telemetry + trusted quality boundary: real queued local prompt deferred/blocked before /api/chat when required; slot lease visible/renewed/released
- One real local prompt (chat+coding) yields measured resource_usage with attribution and token-accounting reflects it
- Storage admission blocks/holds at least model install and one non-model durable write on synthetic low-disk; prompt-path guard planned
- Read-only Ops snapshot available from existing owner APIs with per-source freshness; no new write commands

### Wave 2 — Unified Ops read model, real-time transport & notifications

**Objective:** New backend read-only Ops overview/aggregation with server-derived scope + freshness; SSE push; persist notification plan/delivery; G2 quality observations; G5 context budget; recovery evidence.

**Existing workstreams / evidence:** W842/W844/W860 budget forecast/token accounting UI; Mission Control + notification plan; recovery diagnostics W862/W864; local model quality ledger/task router W818/W870 (evidence only); context compression planner

**OC rows:** OC-01, OC-02, OC-15, OC-16, OC-18, OC-20, OC-23, OC-28, OC-29, OC-32

**Exit criteria:**
- GET /api/v1/ops/overview (proposed) composes Mission Control/queue/approvals/compute/health/storage with source,freshness,status and never fabricates
- SSE or event stream updates tiles within agreed latency; reconnect safe and read-only
- G2 observation store + candidate selection uses quality evidence; fail closed when absent
- Encrypted backup record + verified restore drill exist and are shown in Ops

### Wave 3 — Governed command/control, global approvals & incident spine

**Objective:** Add Ops commands only through explicit approval-bound, idempotent, audited backend routes; supervisor kill/reassign; global incident/stop-control; schedules/Night Shift opt-in controls; mobile command expansion.

**Existing workstreams / evidence:** S-01 approvals; watchdogRecovery/V7 watchdog; stop-control/emergencyControl; schedules/Night Shift; remote-control/mobile

**OC rows:** OC-04, OC-05, OC-11, OC-12, OC-30, OC-34

**Exit criteria:**
- Ops command envelope: requestId idempotency, precondition digest, approval reference, executor, receipt, audit event for every command
- Kill/reassign/stop/drain effects reconciled honestly; never claims stopped without effect
- Cross-workspace approvals and incidents authorized by principal scope

### Wave 4 — Distributed execution, engineering throughput & connectors

**Objective:** Make compute coordinator dispatch real; integrate CI placement/cache, worktree ownership/change-impact, merge-train/runtime local CI evidence, connector hub under sandbox.

**Existing workstreams / evidence:** V5 Compute Network; W819 distributed CI runner; W808/W813/W820 merge train; W787 local CI evidence; ciWorkloadPlacement/ciCachePolicy/worktreeOwnershipPlanner/changeImpactPlanner; plug/connector slice

**OC rows:** OC-13, OC-14, OC-21, OC-22, OC-31, OC-33, OC-35

**Exit criteria:**
- Real admitted job placed on enrolled node, claimed/receipted with fencing and failover; stale lease recovered
- Runtime local CI run records placement/cache decision and dedupes identical job
- Worktree ownership prediction before create/assignment; cleanup dry-run+approval only
- Connector runtime only with enforced sandbox and permission model

### Wave 5 — Observability platform, incidents & closed-loop intelligence

**Objective:** Structured logs, trace/correlation IDs, metrics, alerting, unified incident history and operational intelligence closure.

**Existing workstreams / evidence:** health/diagnostics family (B4/C1/C3/E4); proactive/product intelligence; audit_events; C1-SLICE governance diagnostics

**OC rows:** OC-29, OC-30, OC-28

**Exit criteria:**
- Trace ID correlates prompt->model call->tool->receipt->audit event
- Threshold breach -> deduped alert -> incident record -> notification -> resolution timeline
- Metrics/alert freshness SLO documented and tested; no secret in logs

### Wave 6 — Enterprise scale, federation & policy-bounded autonomy

**Objective:** Multi-account/workspace federation, SSO/SCIM if founder approves, autonomous operations within evidence gates and economics optimization.

**Existing workstreams / evidence:** Enterprise Foundation cap 30; Data Architecture cap 31; Independent Quality cap 11; autonomy qualification runtime

**OC rows:** OC-36, OC-38, OC-39

**Exit criteria:**
- Enterprise gates/decisions approved by founder; no self-certified qualification
- Scale/perf evidence at target load; cross-workspace isolation verified by adversarial tests
- Autonomous actions restricted to policy-bounded, evidence-gated, reversible operations

---

## 10. Top immediate Wave 1 candidates — existing APIs vs need new backend

### 10.1 Read-only slices that can use existing APIs (owner-only local Ops first)

| Candidate | Existing API(s) | Live evidence at observation |
|---|---|---|
| OC-06 Swarm admission tile | `GET /api/v1/v7/swarm/admission/status` | 200 mode governed enforced true activeCount 0 |
| OC-01 Mission Control + Morning report read-only panel | `GET /api/v1/v7/mission-control, GET /api/v1/v7/morning-report` | 200 rows 0 |
| OC-02 Notification plan preview (read-only, labelled preview) | `GET /api/v1/v7/notification-plan` | 200 readOnly true candidates 0 |
| OC-03 Approvals in unified sidebar + owner inbox | `GET /api/v1/approvals` | 200 approvals [] |
| OC-04 Watchdog status tile | `GET /api/v1/v7/watchdog?events=50` | 200 runs 0 events 0 |
| OC-13 Compute nodes/leases summary | `GET /api/v1/compute/summary, /api/v1/compute/nodes` | 200 nodes 1 enrolled leases 0 |
| OC-29 Diagnostics & readiness tiles (labelled untested/attention) | `GET /api/v1/health/diagnose, /api/v1/runtime/diagnostics, /api/v1/v7/governance/diagnostics, /api/v1/v7/recovery/diagnostics, /api/v1/v7/owner-readiness/diagnostics, /api/v1/v7/readiness` | 200 statuses nominal/attention/untested as recorded |
| OC-26 Storage admission status tile | `GET /api/v1/v7/storage/admission` | 200 pressure warn readOnly |
| OC-35 Remote mobile transport status tile (shows relay/push not configured) | `GET /api/v1/remote-mobile/status` | 200 transport loopback/LAN HTTP only |
| OC-07/08 Goals & queue project views | `existing /api/v1/goals, /api/v1/prompts (project required)` | empty Dev DB; UI already exists |

### 10.2 Needs new backend (do not fake with UI-only aggregation)

| Candidate | Why new backend is needed |
|---|---|
| Global Ops overview read model with scoped authZ and freshness (OC-01/OC-29/OC-36) | no aggregation endpoint; owner-only reads do not generalize; no freshness contract |
| SSE/event transport & operational event envelope (contracts) | all read surfaces are request-time; no push |
| Notification plan persistence/delivery/UI consumer (OC-02/OC-34) | plan explicitly read-only preview; notifications 0; no delivery receipts |
| Supervisor kill/reassign governed commands (OC-04) | watchdog is advisory; no kill/reassign consumer; admission block opt-in |
| G2 local quality observation store + model selection integration (OC-18) | pure modules only; no observation store; model_scores=0 |
| G1 app.js injection + telemetry feed + persistent leases (OC-17) | coordinator/seam on lead branch but app.js 0 refs; gate dormant; leases in-memory |
| G4 prompt-path/durable-write storage admission (OC-26) | enforcement only model install routes; GET is read-only status |
| Budget actual-local-cost settlement + authority default decision (OC-25) | legacy authority enforcement off; forecast advisory; resource_usage 0 |
| Unified incident record + alerting/structured logs/traces (OC-29/OC-30) | diagnostics and emergency/stop-control are separate; no incident history |
| Compute coordinator dispatcher + node failover (OC-13) | worker-reported claims only; no coordinator scheduling |
| CI placement/cache runtime integration (OC-21/OC-22) | manual runner/tooling only |
| Encrypted backup record + retention + verified restore drill (OC-32) | 0 encrypted backups, no verified drill |

### 10.3 Not Wave 1 by design

| Candidate | Why |
|---|---|
| Release-ready claim / R01 sign-off | externally blocked: manifest gate blocked, signing unknown, artifacts 0; owner/release gate only |
| Help review completion | human attestation 0/18; agents cannot self-review |
| Cross-workspace global Ops command center without auth design | blocked by OC-36 architecture sign-off; local owner-only read-only first |

---

## 11. Reusable UI surfaces, navigation and component patterns

**Navigation**
- v3-client.js VIEW_META lines 114-160: home, chat, code, goals, queue, actions, approvals, intelligence, missions, reality, compute, remote, settings, etc.
- sidebarModel.js:106-112 SIDEBAR_WORK_ITEMS (goals, queue, backlog, progress, needsAction→actions); approvals absent from unified work list
- VIEW additions SIDEBAR_ADDED_VIEWS v3-client.js:625-626
- i18n en/ar via VIEW_META_AR and L()/T() helpers

**Reusable views / cards**
- Approvals panel renderApprovalsView/loadApprovalsView v3-client.js:7617/7677 + S-02 grid approval
- Goals view v3-client.js:4097-4136 + goal chips/proof lists
- Queue view rows/goal chips v3-client.js:5361-5366
- Settings V7 section shell v7SectionShell v3-client.js:20124 covering Mission/Morning/Night Shift, Budget, Hardware, Watchdog, Readiness, Qualification, Stop control, Merge-train Mission view (28031-28059, 28147-28155, 29128+)
- Token accounting card v3-client.js:13966; Budget forecast card :20309; Storage admission card :21167; Help review :18633-18665
- Remote mobile transport panel v3-client.js:31280-31305

**Patterns**
- on-demand loading gated by active view (no global polling timer) — v3-client.js:4284-4331 comments
- owner-only guard messages for non-owner accounts (token accounting/merge view)
- aria labels + data-* hooks for UI tests; RTL/Arabic strings
- modal openModal v3-client.js:36091, toast v3-client.js:687, api() v3-client.js:693
- section availability/limitations with honest unavailable states (token accounting UI)

**Cautions**
- Do not put a second polling loop per card; use one read-model/SSE subscription when added
- Keep existing owner-only UI gates intact; global Ops UI must not fake access for non-owner
- Avoid duplicating tables: reuse existing cards/rows where possible

---

## 12. Critical path (P0 runtime/security/qualification priority)

1. P0-1 (G1): w876 app.js injection of localAIRuntimeAdmission gate + real server-owned telemetry + trusted quality evidence; until then local admission is dormant and concurrent local inference has no slot/resource gate (only scheduler concurrency 2/project 1).
2. P0-2 (G3): verify one real local prompt (chat+coding) on installed 8e0ebf6f produces measured resource_usage row; then token accounting/budget/forecast actuals become real instead of zero.
3. P0-3 (G4): extend W869 storage admission beyond model installs to durable writes and claim-time prompt admission; keep F6 ABA residual documented.
4. P0-4 (G2): add durable local model outcome observation store + route only on exact model/digest strict evidence; otherwise fail closed with visible reason.
5. P0-5 (AuthZ): design backend scoped authorization for global Ops before adding any cross-workspace aggregation endpoint; existing owner-only fallthrough is not a global Ops auth model.
6. P0-6 (qualification): keep R01 blocked/releaseReady false and Help human review 0/18; do not count advisory surfaces or docs commits as enforcement/release evidence.

---

## 13. Canonical register integration

- Canonical authority: [CAPABILITY_GAP_REGISTER_2026-12-25.md](CAPABILITY_GAP_REGISTER_2026-12-25.md) / [.json](CAPABILITY_GAP_REGISTER_2026-12-25.json) (revision 1, asOf 2026-12-25).
- **States/counts/weighted indicator changed:** NO. This crosswalk is additive and references the canonical register; it does not replace, supersede or rewrite canonical capability states, counts or weighted indicator. Canonical ids 5-38 remain authoritative for state codes; Operations Center rows add a separate operational crosswalk over the same source snapshot and actual live app state.
- Additive change-log note: [OPERATIONS_CENTER_CROSSWALK_CHANGELOG_2026-12-26.md](OPERATIONS_CENTER_CROSSWALK_CHANGELOG_2026-12-26.md) (references canonical; canonical files untouched by w875).
- Covered canonical ids (26): 5, 7, 8, 9, 10, 11, 12, 13, 14, 18, 20, 21, 23, 24, 25, 26, 27, 28, 30, 31, 32, 33, 34, 35, 37, 38.
- Canonical ids not in Ops scope: 6 Persistent Shared Intelligence/memory; 15 Autonomous Research Engine; 16 Visual Computer Control; 17 Workflow Studio; 19 Knowledge Graph; 22 Vanthor Marketplace; 29 Game Studio & Creative Intelligence; 36 Vanthor Branding & Design System.
- Per-canonical-capability → OC row mapping is in JSON `canonicalRegisterLinkage.canonicalToOc`.

---

## 14. Detailed capability records (40)

Each record is also in the JSON twin with the same fields. `Tests` are static references only — not executed by this crosswalk.

### OC-01 — Mission Control aggregate (mission-control / morning report)

- **Group / classification / priority / wave:** Command & mission · `reusable-with-integration` · P1 · W2 · immediateWave1Candidate=true
- **Canonical ids:** 26
- **Authoritative service:** MissionService pieces -> pure MissionControl/MorningReport domain (packages/shall-product/src/missionControl.js) + runtime use-cases/repository/presenter/routes
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/missionControl.js:24-27`; `apps/local-runtime/src/missionControlRoutes.js:39-70`; `apps/local-runtime/src/missionControlUseCases.js:104-112`; `apps/local-runtime/src/missionControlRepository.js:11-42`; `apps/local-runtime/src/missionControlPresenter.js:1-20`; `apps/local-runtime/src/app.js:1524-1528`; `apps/local-runtime/src/app.js:7490-7494`; `apps/local-runtime/src/v3-client.js:29069-29081`; `apps/local-runtime/src/v3-client.js:28046-28047`
- **API availability:** `GET /api/v1/v7/mission-control`; `GET /api/v1/v7/morning-report`
- **Tests (static):** `packages/shall-product/test/missionControl.test.js`; `apps/local-runtime/test/v7-mission-ui.test.js`; `apps/local-runtime/test/v7-p002-mission-extraction.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/mission-control at 2026-12-26T12:01:40.705Z -> 200 schema shall.missionControl.v1, rows=0, summary.rowCount=0, runningAgentCount=0. Dev DB goals=0, mission_events=0. Morning report is a sibling route (schema shall.missionControl.morningReport.v1) consumed by the Settings V7 Mission panel.
- **Known gaps:** global-read-model-missing, not-real-time, settings-card-only
- **Missing integration:** No cross-workspace global Ops aggregation or push transport; Mission Control is a Settings V7 card (v3-client.js:29069-29081), not the primary Ops surface. Reads are instance-owner bound (row scope from bootstrap owner).
- **Required improvements:** Add a backend Ops read model composing Mission Control + queue + approvals + compute + health with per-source freshness | Add SSE/event push for live updates without polling every view | Promote existing Mission Control card into a primary Operations Center destination while keeping legacy routes unchanged
- **Dependencies:** OC-36 scoped authorization; OC-29 observability index; unified operational contracts
- **Responsible worker:** unassigned backend read-model worker (Wave 2); w877 owns v3-client UI placement
- **Acceptance criteria:** Existing GET /api/v1/v7/mission-control and /morning-report responses are unchanged for the owner | A new Ops overview reports source=mission-control, asOf, fresh/stale/unavailable, and honest zero counts | Zero-row and unavailable states never render fabricated progress or agent counts
- **Security / authZ boundary:** Owner-only through central auth gate (missionControlRoutes.js:60-69 comment); service bound to bootstrap.owner.id; cross-workspace Ops needs new principal-derived scope, not caller-supplied workspace ids.
- **Telemetry / freshness:** Computed at request time from SQLite (rows, summary, runtime); generatedAt included; no event stream or cache freshness field.
- **Reusable UI:** Settings V7 mission/morning panel v3-client.js:29069-29081; v7SectionShell helper v3-client.js:20124; VIEW_META home/ops cards v3-client.js:114-160

### OC-02 — Mission Control notification plan (read-only projection)

- **Group / classification / priority / wave:** Command & mission · `partial` · P1 · W2 · immediateWave1Candidate=true
- **Canonical ids:** 26, 18
- **Authoritative service:** pure missionControlNotificationPlan + GET /api/v1/v7/notification-plan route
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/missionControlNotificationPlan.js:1-20`; `apps/local-runtime/src/missionControlNotificationPlanRoutes.js:21-30`; `apps/local-runtime/src/missionControlNotificationPlanRoutes.js:211-234`; `apps/local-runtime/src/missionControlRoutes.js:70-73`
- **API availability:** `GET /api/v1/v7/notification-plan`
- **Tests (static):** `packages/shall-product/test/missionControlNotificationPlan.test.js`; `apps/local-runtime/test/v7-mission-notification-plan.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/notification-plan at 2026-12-26T12:01:40.727Z -> 200 schema shall.missionControl.notificationPlanProjection.v1, readOnly=true, candidates=0, notifications=0, suppressed=0, deferred=0; limitations says it never sends/persists notification state. notifications table=0 in Dev and Stable.
- **Known gaps:** no-ui-consumer, no-delivery, no-persistence
- **Missing integration:** No UI consumer, no delivery or persistence: response is a preview only (proposedState is not a write).
- **Required improvements:** Persist notification state/dedupe in backend with explicit opt-in delivery policy | Add Ops notification center UI consuming plan + delivery receipts | Record suppression/defer audit events
- **Dependencies:** OC-34 notifications & outbox; OC-01 read model
- **Responsible worker:** unassigned backend notifications worker + w877 UI
- **Acceptance criteria:** Plan endpoint remains GET/read-only; delivery requires explicit owner policy and produces audited receipt | Suppressed/deferred candidates are explained with reason codes | No notification is claimed sent without provider receipt
- **Security / authZ boundary:** Owner-only GET via central gate; no request-supplied identity.
- **Telemetry / freshness:** Plan generated from source events in window (sourceEventsInWindow=0 at probe); readOnly flag explicit.
- **Reusable UI:** Settings Mission panel can host the plan preview with existing v7SectionShell/badge patterns

### OC-03 — Approval management + Approvals UI / S-01 grid-approval

- **Group / classification / priority / wave:** Command & mission · `reusable-with-integration` · P0 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 26, 7
- **Authoritative service:** ApprovalService + missionControlUseCases approval list/request/decide + missionControlRoutes approval routes
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/missionControlRoutes.js:39-55`; `apps/local-runtime/src/missionControlUseCases.js:385-450`; `apps/local-runtime/src/v3-client.js:6979-6992`; `apps/local-runtime/src/v3-client.js:7617-7677`; `apps/local-runtime/src/v3-client.js:135`; `apps/local-runtime/src/sidebarModel.js:105-112`
- **API availability:** `GET /api/v1/approvals`; `POST /api/v1/approvals`; `POST /api/v1/approvals/:id/decide`
- **Tests (static):** `apps/local-runtime/test/v7-approvals.test.js`; `apps/local-runtime/test/v7-approvals-ui.test.js`; `apps/local-runtime/test/s02-approval-panel-ui.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/approvals at 12:01:40Z -> 200 {"approvals":[]}. Dev and Stable DB approvals=0; audit_events=0 Dev / 32 Stable (no approval.context rows). Dedicated Approvals view exists (renderApprovalsView v3-client.js:7617).
- **Known gaps:** no-unified-sidebar-entry, no-cross-workspace-inbox, global-ops-authz-missing
- **Missing integration:** Approvals is not in SIDEBAR_WORK_ITEMS (needsAction routes to the existing actions view; sidebarModel.js:111); no cross-workspace approval inbox; legacy owner read scope only.
- **Required improvements:** Add Approvals to the V6.5 unified sidebar while keeping existing dedicated view | Backend Ops approval list scoped by principal with counts/expiry/impact digest | Expose approval history and linkage to decision audit events
- **Dependencies:** OC-36 authZ; OC-01 read model
- **Responsible worker:** w877 (v3-client/sidebar UX) + unassigned backend auth/read worker
- **Acceptance criteria:** Approvals reachable from the unified sidebar in en + ar and at phone width | GET /api/v1/approvals and decide semantics unchanged; actor still DB-derived, never body-supplied | Cross-workspace inbox returns only approvals the principal may decide and records every decision in audit_events
- **Security / authZ boundary:** authzApprovalTargetRequire + actorFor(c) DB-derived; body actor/approver ignored; high-impact approval decoration retained (missionControlUseCases.js:35-43).
- **Telemetry / freshness:** approvals table + approval.context audit rows; statuses pending/approved/rejected/expired/invalidated.
- **Reusable UI:** Dedicated Approvals panel v3-client.js:6979-6992,7617-7677; Action Required view for grouped decisions; Modal + confirm patterns

### OC-04 — Agent Supervisor / Run watchdog & escalation

- **Group / classification / priority / wave:** Execution & orchestration · `partial` · P0 · W3 · immediateWave1Candidate=true
- **Canonical ids:** 8, 34
- **Authoritative service:** v7Runtime watchdog + durable watchdogRecovery store + goalPromptWorker admission seam
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/watchdogRecovery.js:154-160`; `apps/local-runtime/src/watchdogRecoveryWiring.js:1-10`; `apps/local-runtime/src/app.js:837`; `apps/local-runtime/src/app.js:14728-14739`; `apps/local-runtime/src/goalPromptWorker.js:134-141`
- **API availability:** `GET /api/v1/v7/watchdog`; `POST /api/v1/v7/watchdog/prompt-runs/:id/observe`; `POST /api/v1/v7/watchdog/prompt-runs/:id/ack-escalation`
- **Tests (static):** `apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js`; `apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js`; `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/watchdog?events=50 at 12:01:40Z -> 200, watchdog.runs=0, eventCount=0, retryBudget {limit:4,used:0,remaining:4}; watchdog tick default 5000 ms registered at app.js:14728-14739. Dev DB prompt_runs=0 so no observed run.
- **Known gaps:** no-kill-reassign-consumer, agent-level-supervisor-loop-missing, watchdog-admission-opt-in-default-off
- **Missing integration:** Supervision is advisory by default; SHALL_V7_WATCHDOG_ADMISSION_BLOCK is opt-in (app.js:837 default false); no kill/reassign consumer and no agent-level supervisor/delegation/swarm loop. Recovery wiring covers the prompt-worker boundary only.
- **Required improvements:** Governed kill/reassign commands with approvals and audit | Expose watchdog decisions, escalations and recovery checkpoints in Ops read model | Decide escalation-gate default only after P0 qualification evidence
- **Dependencies:** OC-06 swarm admission; OC-15 heartbeats/recovery; OC-03 approvals
- **Responsible worker:** existing watchdog owner (v7Runtime/recovery wiring); future governed command worker unassigned
- **Acceptance criteria:** A stalled run is detected and surfaced with evidence; escalation ack resolves it | Kill/reassign is idempotent, approval-bound and audited; no active prompt is killed by a read route | Existing watchdog status shape unchanged
- **Security / authZ boundary:** Owner-only status/observe routes via central gate; recovery store writes are server-side on the prompt-worker path only.
- **Telemetry / freshness:** v7.runtime.state.v1.watchdog (runs/events/retry budget) + watchdogRecovery SQLite checkpoints; updated per tick/observe.
- **Reusable UI:** Settings V7 watchdog section v3-client.js:22423; stop-control settings section v3-client.js:25664

### OC-05 — Agent orchestration / Auto Team planning (read-only plans)

- **Group / classification / priority / wave:** Execution & orchestration · `partial` · P1 · W3 · immediateWave1Candidate=false
- **Canonical ids:** 5, 20
- **Authoritative service:** pure autoTeam planner + v7RoutingTeamRuntime planning/review (workforce_settings KV v7.team.state.v1)
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/autoTeam.js:590-616`; `packages/shall-product/src/autoTeam.js:124-137`; `apps/local-runtime/src/v7RoutingTeamRuntime.js:137-150`; `apps/local-runtime/src/v7RoutingTeamRoutes.js:58-79`; `apps/local-runtime/src/autoTeamExplain.js:40`; `apps/local-runtime/src/app.js:8439`
- **API availability:** `GET/POST /api/v1/v7/team/plans`; `GET /api/v1/v7/team/plans/:planId`; `POST /api/v1/v7/team/plans/:planId/activate`; `POST /api/v1/v7/team/explain`; `GET/POST /api/v1/v7/routing/*`
- **Tests (static):** `packages/shall-product/test/autoTeam.test.js`; `apps/local-runtime/test/v7-routing-team-wiring.test.js`
- **Actual operational evidence:** Routes registered via v7RoutingTeamRoutes (38 /api/v1/v7/team/* route matches); Dev workforce_settings v7.team.state.v1 exists (revision 1, 2026-12-22T16:10:18Z) with workspaces/plans/ownership/handoffs/reviews/agents keys; no plan-to-prompt execution consumer exists. No plan rows are stored as a first-class table.
- **Known gaps:** planning-only-no-execution-consumer, buildTeamPlan-requires-caller-tasks, no-objective-decomposition
- **Missing integration:** Planning is read-only by design (DEFAULT_TEAM_ENVELOPE maxEstimatedCost=0, read-only tools); buildTeamPlan requires caller-supplied tasks and has no execution consumer or objective decomposition.
- **Required improvements:** Connect approved team plans to DurablePromptScheduler/goals via an explicit governed dispatcher | Add objective decomposition only behind evidence gates; never treat plans as execution authorization | Expose plan state in Ops as informational with clear not-executing labels
- **Dependencies:** OC-09 scheduler; OC-03 approvals; OC-06 swarm admission
- **Responsible worker:** unassigned Wave 3/4 orchestration worker
- **Acceptance criteria:** A plan can be listed/explained but never dispatches by itself | An explicit activation path produces audited prompt/goal work through the one scheduler and admission gate | Default envelope stays read-only/zero-spend
- **Security / authZ boundary:** Owner-gated /api/v1/v7/team/* and /routing/* routes; planning envelope is not execution authorization.
- **Telemetry / freshness:** workforce_settings v7.team.state.v1 + v7.routing.state.v1; updatedAt/savedAt; no push.
- **Reusable UI:** Agent/workforce views; no dedicated ops team dashboard

### OC-06 — Global swarm admission (authoritative gate + status/revoke)

- **Group / classification / priority / wave:** Execution & orchestration · `reusable-without-changes` · P0 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 34, 8
- **Authoritative service:** pure globalSwarmAdmission + createGlobalSwarmAdmissionRuntime + createPromptSwarmAdmissionGate injected into goalPromptWorker
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/globalSwarmAdmission.js:1-20`; `apps/local-runtime/src/globalSwarmAdmissionRuntime.js:30-44`; `apps/local-runtime/src/globalSwarmAdmissionRuntime.js:52-58`; `apps/local-runtime/src/app.js:5319-5326`; `apps/local-runtime/src/app.js:5399`; `apps/local-runtime/src/goalPromptWorker.js:348-392`; `apps/local-runtime/src/app.js:8626-8635`
- **API availability:** `GET /api/v1/v7/swarm/admission/status`; `POST /api/v1/v7/swarm/admission/leases/:leaseId/revoke`
- **Tests (static):** `apps/local-runtime/test/w794-global-swarm-admission-app.test.js`; `apps/local-runtime/test/w794-global-swarm-admission-worker.test.js`; `apps/local-runtime/test/w799-admission-crash-recovery.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/swarm/admission/status at 12:01:33Z and after redeploy at 12:03Z -> 200: mode=governed, enforced=true, activeCount 0, leases=[], policy maxGlobal=8 hardMaxGlobal=8 leadReserve=1 defaultTtlMs=120000. This is the only audited module that changes authoritative prompt/goal execution (W868).
- **Known gaps:** none noted for the gate itself
- **Missing integration:** None for the gate itself. Ops still lacks a cross-domain command view showing leases alongside prompts/agents; that is a read-model gap, not a gate defect.
- **Required improvements:** Surface mode/active leases/denials in Ops read model unchanged | Keep governed default and Lead reserve; no dependency on protected external business priority | If global commands revoke leases, reuse existing revoke route semantics and audit
- **Dependencies:** OC-09 scheduler; OC-36 authZ for Ops view
- **Responsible worker:** already wired (W794); Ops surface unassigned read-model worker
- **Acceptance criteria:** Every scheduler prompt still acquires/renews/releases through goalPromptWorker; compat opt-out only via explicit env | Status remains 200 mode governed on fresh installed runtime | Read-model shows live lease counts without adding write paths
- **Security / authZ boundary:** Owner-only status/revoke (requestAuthGate.js:121-125); server-owned run identity for acquire; maxGlobal 8 incl 1 lead-reserved seat.
- **Telemetry / freshness:** global_swarm_admission_leases/events + state row (Dev state row=1, leases=0, events=0); live asOf included.
- **Reusable UI:** Can be rendered by a compact Ops status tile using existing badge patterns

### OC-07 — Goals (owner-set outcomes, acceptance criteria, verified progress)

- **Group / classification / priority / wave:** Execution & orchestration · `reusable-with-integration` · P1 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 5, 11, 26
- **Authoritative service:** GoalService (packages/shall-product/src/goals.js) + goalRoutes/goalUseCases + goalPromptWorker goal dispatch claims + goalEvidenceGate routes
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/goals.js:371-380`; `apps/local-runtime/src/goalRoutes.js:16-44`; `apps/local-runtime/src/goalUseCases.js:1-20`; `apps/local-runtime/src/goalPromptWorker.js:544-560`; `apps/local-runtime/src/app.js:5346-5371`; `apps/local-runtime/src/v3-client.js:4097-4136`
- **API availability:** `GET/POST /api/v1/goals`; `GET /api/v1/goals/:id`; `POST /api/v1/goals/:id/verify`; `GET /api/v1/goals/:id/progress`; `POST /api/v1/goals/:id/evidence`
- **Tests (static):** `apps/local-runtime/test/v65-goals-lifecycle.test.js`; `apps/local-runtime/test/v65-goals-queue-api.test.js`; `apps/local-runtime/test/imm02-goal-evidence-gate-http.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/mission-control rows=0 and Dev DB goals=0, goal_events=0, goal_evidence=0. Goals UI view exists (loadGoalsView v3-client.js:4097, renderGoalsView :4110) and sidebar Work item goals is in unified sidebar (sidebarModel.js:106-112). No real goal executed in Dev.
- **Known gaps:** no-cross-project-ops-aggregate, goal-completion-gate-not-universally-enforced
- **Missing integration:** Goals work per project through existing API/UI; Ops has no cross-project goal progress aggregate. Independent evidence gate exists for goal completion but enforcement coverage remains partial per canonical cap 11 (evidenceGate not enforced on all completion paths).
- **Required improvements:** Add Ops aggregate of active/blocked goals across authorized projects | Surface goal evidence/dossier status in Ops read model | Keep goal completion gated by independent evidence; never derive completion from agent claim
- **Dependencies:** OC-39 evidence gate; OC-01 read model; OC-36 authZ
- **Responsible worker:** unassigned read-model worker; existing GoalService owner
- **Acceptance criteria:** Owner API semantics unchanged; cross-project aggregate authorized per principal | Goal progress shown equals GoalService verified figures; no claim-based completion | Existing goal lifecycle tests keep passing
- **Security / authZ boundary:** Project-scoped goals with per-project authz; actions require project write/membership per route gate.
- **Telemetry / freshness:** goals/goal_events/goal_evidence/goal_verifications tables; Dev all 0 (honest empty).
- **Reusable UI:** Goals view v3-client.js:4097-4136; goal chips/quick-state in queue rows; Goal proof detail lists

### OC-08 — Prompt queues & steer (prompt lifecycle + queue UI)

- **Group / classification / priority / wave:** Execution & orchestration · `reusable-with-integration` · P1 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 5, 28
- **Authoritative service:** promptQueueOperations/repository/routes + promptSteerRuntime over DurablePromptScheduler prompt_runs
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/promptQueueOperations.js:1-10`; `apps/local-runtime/src/promptQueueRoutes.js:49-111`; `apps/local-runtime/src/promptSteerRuntime.js:1-12`; `apps/local-runtime/src/v3-client.js:114-160`; `apps/local-runtime/src/sidebarModel.js:105-112`
- **API availability:** `GET/POST /api/v1/prompts`; `POST /api/v1/prompts/:id/pause|retry|cancel|release`; `POST /api/v1/prompts/:id/steer`; `POST /api/v1/prompts/:id/send-now`
- **Tests (static):** `apps/local-runtime/test/v62-prompt-queue.test.js`; `apps/local-runtime/test/v65-queue-goals-ui.test.js`; `apps/local-runtime/test/v65-queue-recovery.test.js`
- **Actual operational evidence:** Dev DB prompt_runs=0, prompt_revisions=0, prompt_requirements=0; live Mission Control rows=0. Queue view exists in unified sidebar (sidebar Work: queue). No live prompt has executed in the Dev DB, so queue/steer is reachable code but not operationally exercised here.
- **Known gaps:** no-global-ops-queue-view, no-live-prompt-runs-in-dev-db
- **Missing integration:** Queue API/UI is project-scoped and working; Ops has no cross-project global queue/watchdog merged view.
- **Required improvements:** Surface per-project and authorized-global queue rows with blockers/next-action reasons | Expose steer/pause/cancel as governed Ops commands only through existing routes | Use read-only projection; no raw prompt content in audit summaries
- **Dependencies:** OC-09 scheduler; OC-36 authZ
- **Responsible worker:** unassigned Ops read-model worker
- **Acceptance criteria:** Global queue counts match prompt_runs status transitions and Dev zero rows is shown honestly | Every queue action in Ops calls the existing authorized prompt routes; no new bypass | Traceability links from prompts to goals retained
- **Security / authZ boundary:** Project-scoped /api/v1/prompts with authz per route gate; prompt content is sensitive — redaction required for cross-workspace Ops summaries.
- **Telemetry / freshness:** prompt_runs status/scheduled_for/attempts + prompt_events; polling on view enter only (no global timer).
- **Reusable UI:** Queue view + row components v3-client.js:5361-5366; Unified sidebar Work items

### OC-09 — Task execution / DurablePromptScheduler (single authoritative prompt runner)

- **Group / classification / priority / wave:** Execution & orchestration · `reusable-without-changes` · P0 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 8, 34
- **Authoritative service:** DurablePromptScheduler (packages/shall-execute/src/scheduler.js) wired with goalAwarePromptWorker -> runPromptRun
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-execute/src/scheduler.js:146-170`; `apps/local-runtime/src/app.js:5308-5316`; `apps/local-runtime/src/app.js:5346-5371`; `apps/local-runtime/src/app.js:5399`; `apps/local-runtime/src/app.js:14674`
- **API availability:** `No standalone scheduler status route; prompt/goal routes and runPromptRun are the authority; queue views read prompt_runs`
- **Tests (static):** `apps/local-runtime/test/v65-queue-recovery.test.js`; `apps/local-runtime/test/w794-global-swarm-admission-worker.test.js`; `apps/local-runtime/test/v65-real-model-queue-e2e.test.js`
- **Actual operational evidence:** Scheduler constructed at app.js:5308 with SHALL_PROMPT_CONCURRENCY ?? 2 and project concurrency ?? 1 (app.js:5310-5311), started at app.js:14674. Live Dev DB prompt_runs=0 and no work items => scheduler idle and unproven on a live prompt in Dev. Stable legacy DB has 20 work_items (12 backlog, 4 cancelled, 2 done, 2 waiting_for_authorized_execution_capacity) from November legacy schema, prompt_runs=0.
- **Known gaps:** missing-unified-execution-telemetry, default-concurrency-only-gate
- **Missing integration:** No scheduler telemetry endpoint; Ops must derive queue/active runs from prompt_runs and admission statuses. Local-AI slot/resource gate not injected in app.js yet (G1).
- **Required improvements:** Expose scheduler runtime state in Ops read model (queue depth, active leases, last dispatch, blockers) | Keep one scheduler/runPromptRun; never add a second execution path for Ops commands | Add run-level trace/correlation ids for Ops observability
- **Dependencies:** OC-06 swarm admission; OC-17 G1 local admission; OC-29 observability
- **Responsible worker:** existing runtime owner; Ops telemetry worker unassigned
- **Acceptance criteria:** All prompt/goal/schedule/night-shift work still enters the one scheduler worker wrapper | Ops shows active/queued/waiting from prompt_runs with blockers and last error | No Ops command executes model/tool code outside runPromptRun
- **Security / authZ boundary:** Execution requires initiator authorization re-derived at claim time, tool-policy re-check, permission/approval, classification guard (W868 §4 anchors).
- **Telemetry / freshness:** prompt_runs table, global_swarm_admission leases, v7.runtime.state; stale because no live runs.
- **Reusable UI:** Queue/Progress views; run watchdog card

### OC-10 — Task scheduling & Automations (schedules, retry, approval, run-now)

- **Group / classification / priority / wave:** Execution & orchestration · `reusable-with-integration` · P1 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 18
- **Authoritative service:** ScheduleService pure/storage (packages/shall-product/src/schedules.js) + ScheduleExecutor + scheduleRetry/scheduleApproval + automations UI
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/schedules.js:1-8`; `apps/local-runtime/src/app.js:814`; `apps/local-runtime/src/app.js:14685-14696`; `apps/local-runtime/src/scheduleExecutor.js:1-12`; `apps/local-runtime/src/app.js:10082-10172`
- **API availability:** `GET/POST /api/v1/schedules`; `PATCH /api/v1/schedules/:id`; `POST /api/v1/schedules/:id/pause|resume|run-now|retry|skip`; `GET /api/v1/schedules/:id/history|delivery`
- **Tests (static):** `apps/local-runtime/test/v66-schedules.test.js`; `apps/local-runtime/test/v7-schedule-executor.test.js`; `apps/local-runtime/test/v10-w745-schedule-owner-authz.test.js`
- **Actual operational evidence:** Schedules service tick runs at startup/interval (app.js:14685-14696) but ScheduleExecutor is opt-in: autoRunSchedules = SHALL_SCHEDULE_EXECUTOR === '1' (app.js:814, default OFF). Live Dev DB schedules=0, schedule_runs=0, schedule_occurrences=0, schedule_events=0; installed Dev runtime-config has no SHALL_SCHEDULE_EXECUTOR flag. UI Automations view exists (VIEW_META automations).
- **Known gaps:** executor-opt-in-default-off, no-global-schedule-ops-view
- **Missing integration:** Schedule arithmetic/storage/tick is wired, but materializing queued runs into prompts is opt-in default OFF; Ops aggregate of schedules across projects is missing.
- **Required improvements:** Surface schedule due/failed/retry states in Ops read model | Record an owner decision on enabling ScheduleExecutor by default with P0 gates (qualification) | Keep external_write runs approval-gated
- **Dependencies:** OC-03 approvals; OC-09 scheduler; OC-39 evidence gate
- **Responsible worker:** existing schedules owner; unassigned Ops read worker
- **Acceptance criteria:** Schedules tick never crashes runtime; due occurrence materializes at most one safe missed run | Opt-in executor default unchanged unless explicit owner switch; Ops shows opt-in state honestly | run-now/retry/approval scope stays schedule-owner-only
- **Security / authZ boundary:** Schedule mutations are schedule-owner-only (W745); authz per route gate; external_write requires approval + one-time consume.
- **Telemetry / freshness:** schedules/schedule_runs/schedule_occurrences/schedule_events tables; all 0 in Dev.
- **Reusable UI:** Automations view; schedule history/delivery; Settings V7 sections

### OC-11 — Night Shift autonomous off-hours executor

- **Group / classification / priority / wave:** Execution & orchestration · `reusable-with-integration` · P2 · W3 · immediateWave1Candidate=false
- **Canonical ids:** 18, 14
- **Authoritative service:** v7Orchestration.nightShift controller + NightShiftExecutor wrapper around the same scheduler worker
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/app.js:816-818`; `apps/local-runtime/src/app.js:5812-5824`; `apps/local-runtime/src/app.js:7495-7571`; `apps/local-runtime/src/nightShiftExecutor.js:1-20`
- **API availability:** `GET /api/v1/v7/night-shift/status`; `POST /api/v1/v7/night-shift/{preview,start,tick,execute,stop,resume,reconcile,decide}`
- **Tests (static):** `apps/local-runtime/test/v7-nightshift-execution.test.js`; `apps/local-runtime/test/v7-overnight-exercise.test.js`
- **Actual operational evidence:** autoRunNightShift = SHALL_NIGHT_SHIFT_EXECUTOR === '1' (app.js:818, default OFF). Routes registered; no persisted Night Shift session found in Dev; no prompt_runs. Governance diagnostics section nightShift available=true with no findings. UI controller present in Settings V7 Mission/Night Shift panel (v3-client.js:28031-28059).
- **Known gaps:** executor-opt-in-default-off, no-live-session
- **Missing integration:** Controller/preview exist; autonomous executor is opt-in default OFF and only consumes an explicitly started persisted session.
- **Required improvements:** Expose Night Shift state in Ops only as explicit opt-in automation | Keep stop/expiry persisted before checkpoints and never kill active prompts | Gate default enablement on P0 qualification + budget evidence
- **Dependencies:** OC-24 budget; OC-10 schedules; OC-39 evidence gate
- **Responsible worker:** existing Night Shift owner; Ops read worker
- **Acceptance criteria:** Any Night Shift run enters the single scheduler; stop signals drain safely | Ops shows disabled-by-default reason when flag off | No unknown cost is treated as zero
- **Security / authZ boundary:** Owner-only routes; budget/spending gate on unattended dispatch; stop-control ledger interoperates.
- **Telemetry / freshness:** v7.runtime.state nightShift/session docs (if any); no session state present in Dev.
- **Reusable UI:** Settings V7 Night Shift controller v3-client.js:28031-28059

### OC-12 — Device management / pairing / connectivity

- **Group / classification / priority / wave:** Compute, devices & remote · `partial` · P1 · W3 · immediateWave1Candidate=true
- **Canonical ids:** 9, 28
- **Authoritative service:** DeviceService (packages/shall-device) + devices routes (pairing/enroll/heartbeat) + pure deviceConnectivity model + scripts/local/device-connectivity-monitor.mjs
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-device/src/index.js:14-30`; `apps/local-runtime/src/app.js:4247-4292`; `packages/shall-product/src/deviceConnectivity.js:1-16`; `apps/local-runtime/src/app.js:4247-4268`
- **API availability:** `GET /api/v1/devices`; `POST /api/v1/devices/pairing`; `POST /api/v1/devices/enroll`; `POST /api/v1/devices/:id/heartbeat`; `GET/POST /api/v1/remote-control/devices* (separate remote registry)`
- **Tests (static):** `apps/local-runtime/test/devices.test.js`; `packages/shall-product/test/deviceConnectivity.test.js`; `apps/local-runtime/test/v5-swarm-wiring-api.test.js`
- **Actual operational evidence:** Dev DB devices=0, pairing_tokens=0, device_telemetry=0, remote_sessions=0. Stable DB (legacy, Nov 2026) devices=3 all state offline with last_heartbeat_at 2026-11-26, pairing_tokens=2 both used/expired, device_policies=2, device_telemetry=1. No live device heartbeat in Dev. DeviceConnectivity pure model has zero runtime imports; live monitor is a read-only script.
- **Known gaps:** connectivity-monitor-script-only, two-unrelated-registries, devices-not-connected-to-ops, stable-devices-all-offline
- **Missing integration:** DeviceConnectivity model is consumed only by the standalone monitor script, not the runtime; DeviceService registry and Compute Network registry are separate; Ops has no unified device inventory/freshness.
- **Required improvements:** Unify device inventory read model across DeviceService, remote-control devices and compute nodes with explicit type labels | Surface stale/offline/fresh state using last_heartbeat_at vs TTL | Keep pairing/enroll/heartbeat auth flows unchanged; add audited Ops read projection only
- **Dependencies:** OC-13 compute network; OC-35 mobile remote; OC-36 authZ
- **Responsible worker:** existing DeviceService owner; unassigned Ops read worker
- **Acceptance criteria:** Ops device list marks source registry, last heartbeat, online/offline/stale from real timestamps | A stale device is never shown online without hysteresis-verified evidence | No device is woken/touched by read endpoints
- **Security / authZ boundary:** Devices user-owned; session user's rows further narrowed by w58 readable ids (app.js:4247-4257). Heartbeats require Ed25519 signature + replay guard for /api/v1/devices/:id/heartbeat.
- **Telemetry / freshness:** devices.last_heartbeat_at, device_telemetry, pairing_tokens; Dev 0 rows so honesty requires empty state.
- **Reusable UI:** No dedicated Devices primary view; compute view + remote view exist

### OC-13 — Compute Network / compute nodes & leases (worker-reported)

- **Group / classification / priority / wave:** Compute, devices & remote · `partial` · P1 · W4 · immediateWave1Candidate=true
- **Canonical ids:** 9
- **Authoritative service:** ComputeNetworkService (packages/shall-product/src/computeNetwork.js) + compute routes + Compute Network UI view
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/computeNetwork.js:1-61`; `packages/shall-product/src/computeNetwork.js:61-80`; `apps/local-runtime/src/app.js:14426-14466`; `apps/local-runtime/src/v3-client.js:153`
- **API availability:** `GET/POST /api/v1/compute/nodes`; `POST /api/v1/compute/nodes/:id/token|heartbeat|status`; `GET/POST /api/v1/compute/leases`; `POST /api/v1/compute/leases/:id/claim|receipt|release|heartbeat`; `POST /api/v1/compute/leases/recover-expired`; `GET /api/v1/compute/summary`; `GET /api/v1/compute/receipts`
- **Tests (static):** `apps/local-runtime/test/v5-compute-network-api.test.js`; `apps/local-runtime/test/v5-compute-receipts-api.test.js`; `packages/shall-product/test/computeNetwork.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/compute/summary at 12:01:33Z and post-redeploy 12:03Z -> 200: nodes=1, byNodeStatus {enrolled:1}, leases=0, activeLeases=0, receipts=0. GET /api/v1/compute/nodes -> 1 node cn_3bda8b13-1cc vanthor-intel-worker, last_heartbeat_at 2026-12-26T11:57:59.184Z, network_health online, status enrolled, max_concurrent_leases 1. Dev DB compute_nodes=1, compute_leases=0.
- **Known gaps:** no-coordinator-dispatch, worker-reported-claims-only, no-failover, no-scheduler-integration
- **Missing integration:** No coordinator code schedules or dispatches work; no worker daemon claims leases; claim contract is worker_reported_only (coordinatorExecutes:false); no failover/reconnection driver; power/availability not enforced.
- **Required improvements:** Add a governed coordinator that can dispatch admitted work to eligible enrolled nodes and consume receipts | Reconcile compute leases into the Ops read model with heartbeat freshness | Decide resource/power gates for compute placement with P0 qualification
- **Dependencies:** OC-06 swarm admission; OC-15 heartbeats; OC-22 resource/thermal; OC-36 authZ
- **Responsible worker:** unassigned Wave 4 distributed-compute worker
- **Acceptance criteria:** A real admitted job is placed on an eligible node, claimed and receipted with fencing | Expired leases are recovered and shown as stale/expired, never silently reassigned | Worker token auth only via x-compute-worker-token header; no workerToken in URL/body
- **Security / authZ boundary:** Worker bearer token auth mandatory; owner-scoped listing by bootstrap.owner.id; token hash stored; no URL token.
- **Telemetry / freshness:** compute_nodes.last_heartbeat_at (HEARTBEAT_STALE_MS=5min), compute_leases, compute receipts; live node fresh at 11:57:59Z.
- **Reusable UI:** Compute Network view VIEW_META compute (v3-client.js:153); Compute fleet cards/lease panels

### OC-14 — Distributed computing / local CI runner / remote worker daemon

- **Group / classification / priority / wave:** Compute, devices & remote · `partial` · P1 · W4 · immediateWave1Candidate=false
- **Canonical ids:** 9, 34, 38
- **Authoritative service:** pure remoteWorkerState + scripts/local/vanthor-remote-worker*.mjs daemon + manual scripts/local/distributed-ci-runner.mjs + ciWorkloadPlacement
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/remoteWorkerState.js:1-12`; `scripts/local/distributed-ci-runner.mjs:1-14`; `scripts/local/vanthor-remote-worker.mjs:1-20`; `apps/local-runtime/src/app.js:8426-8433`; `docs/implementation/workstreams/w868-runtime-integration-audit.md:140-145`
- **API availability:** `No runtime route; operator-run daemon/scripts; compute network has worker-reported claims only`
- **Tests (static):** `packages/shall-product/test/remoteWorkerState.test.js`; `packages/shall-product/test/remoteWorkerDaemon.test.js`; `packages/shall-product/test/remoteWorkerDurability.test.js`
- **Actual operational evidence:** Remote worker state file at the Dev profile Application Support remote-workers/vanthor-intel-worker/state.json read at ~12:00Z: node cn_3bda8b13-1cc, status completed, connection.state online, heartbeat.state fresh, lastVerifiedAt 2026-12-26T11:57:59.180Z, lastHttpStatus 200, intervalMs 60000, ttlMs 300000, lastIdentityReconciliation present (W874 fix efece734). Device B distributed CI evidence at round 249: 810/810 pure tests across 12 suites (commit edebaa5f). ciWorkloadPlacement only used by manual runner (W868).
- **Known gaps:** no-product-runtime-integration, manual-runner-only, worker-reported-compute-only, ci-placement-not-runtime-wired
- **Missing integration:** Remote worker daemon and distributed CI runner are script/operator tooling, not product runtime routes; ciWorkloadPlacement is invoked only by the manual runner; no npm script or runtime reference.
- **Required improvements:** Integrate placement into runtime local CI dispatch with recorded placement/cache decisions | Expose remote worker heartbeat/job state in Ops inventory with explicit tooling-only label | Add failover/retry policy evidence and fleet view
- **Dependencies:** OC-13 compute network; OC-15 heartbeats; OC-31 local CI; OC-22 CI cache G7
- **Responsible worker:** existing W874 remote worker owner + unassigned Wave 4 CI placement worker
- **Acceptance criteria:** A real local CI/distributed job records its placement decision and runs on the chosen node | Heartbeat offline/identity mismatch never falsely shows online; W874 behavior preserved | Ops shows daemon state as tooling source, distinct from runtime compute leases
- **Security / authZ boundary:** Remote worker uses SSH host + device expected identity validation (deviceConnectivity/W874); compute worker tokens separate; no external network used by this crosswalk.
- **Telemetry / freshness:** remote worker state.json + journal.ndjson; heartbeat fresh at 11:57:59Z (TTL 300000ms). Installed app at 8e0ebf6f; daemon on Device B runs from ~/vanthor/worker.
- **Reusable UI:** None in product UI; reuse Compute Network view for read-only status

### OC-15 — Heartbeats, fencing & crash recovery (prompt/goal/lease/checkpoint)

- **Group / classification / priority / wave:** Reliability & recovery · `reusable-with-integration` · P1 · W2 · immediateWave1Candidate=true
- **Canonical ids:** 24, 34
- **Authoritative service:** globalSwarmAdmission lease renew/reclaim + watchdogRecovery checkpoints/fences/receipts + compute heartbeat + remote worker heartbeat + v7Readiness
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/watchdogRecovery.js:33-40`; `apps/local-runtime/src/watchdogRecoveryWiring.js:1-10`; `apps/local-runtime/src/goalPromptWorker.js:264-346`; `packages/shall-product/src/computeNetwork.js:16`; `packages/shall-product/src/remoteWorkerState.js:1-12`
- **API availability:** `GET /api/v1/v7/recovery/diagnostics`; `GET /api/v1/v7/reliability/diagnostics`; `GET /api/v1/v7/swarm/admission/status`; `GET /api/v1/v7/readiness`
- **Tests (static):** `apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js`; `apps/local-runtime/test/w799-admission-crash-recovery.test.js`; `apps/local-runtime/test/v10-b4-reliability-diagnostics.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/recovery/diagnostics at 12:01:40Z -> 200 readOnly advisoryOnly, summary {status:attention, findingCount:3, encryptedBackupCount:0, pendingStagingCount:0, verifiedRestoreDrillAt:null}. Watchdog recovery store present. Dev DB global_swarm_admission_state row=1 (last_fencing_token=0), leases=0, events=0; checkpoints=0 Dev / 9 Stable legacy; recovery_tests=0. Remote worker heartbeat fresh after W874; compute node heartbeat fresh 11:57:59Z.
- **Known gaps:** no-unified-freshness-view, recovery-drill-not-recorded, no-generic-snapshot-rewind
- **Missing integration:** Durable checkpoint/fence/receipt primitives exist on the prompt-worker boundary and lease-gate; no generic user-facing snapshot/rewind/time travel and no unified Ops freshness registry across sources.
- **Required improvements:** Add telemetry freshness ledger in Ops read model (source, capturedAt, ttl, stale) | Promote checkpoint summaries into incident/run timeline | Record real restore drills; expose drill age
- **Dependencies:** OC-24 backup/restore; OC-29 observability; OC-13 compute
- **Responsible worker:** existing recovery/readiness owner + unassigned Ops freshness worker
- **Acceptance criteria:** Every Ops tile reports source timestamp and stale/unknown state; expired leases are visibly recoverable | Crash recovery reclaims orphaned lease without duplicate execution | No claim of crash-proofness beyond tested prompt-worker boundary
- **Security / authZ boundary:** Fenced lease transitions server-owned; recovery stores written by prompt-worker path only.
- **Telemetry / freshness:** watchdogRecovery SQLite tables (checkpoints/receipts), global_swarm_admission leases/events, compute heartbeat, remote worker heartbeat.
- **Reusable UI:** Recovery diagnostics + readiness sections in Settings V7; badge patterns for fresh/stale

### OC-16 — Model routing & provider inventory (role routing + V7 routing team planning)

- **Group / classification / priority / wave:** Models & local AI · `partial` · P1 · W2 · immediateWave1Candidate=true
- **Canonical ids:** 13, 23
- **Authoritative service:** roleRouting (packages/shall-router) used by runPromptRun + pure providerRouting/v7RoutingTeamRuntime planning/explain routes + provider/model tables
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-router/src/roleRouting.js:43-60`; `packages/shall-router/src/roleRouting.js:137-144`; `apps/local-runtime/src/app.js:4481-4487`; `apps/local-runtime/src/app.js:4829-4831`; `apps/local-runtime/src/app.js:4944`; `apps/local-runtime/src/providerRoutingExplain.js:1-10`; `apps/local-runtime/src/v7RoutingTeamRoutes.js:39-79`; `apps/local-runtime/src/app.js:4310`
- **API availability:** `GET /api/v1/v7/routing/status|state|inventory|runtime|policy|explain`; `POST /api/v1/v7/routing/{inventory,decide,outcomes,policy}`; `POST /api/v1/agents/:id/route|GET /api/v1/workforce/*`
- **Tests (static):** `apps/local-runtime/test/v6-model-routing.test.js`; `apps/local-runtime/test/v7-routing-team-wiring.test.js`; `packages/shall-router/test/roleRouting.test.js`
- **Actual operational evidence:** Dev DB models=4 all source ollama lifecycle active (qwen2.5:0.5b, qwen3-coder:30b, gpt-oss:20b, qwen2.5-coder:7b), providers=5 all auth_status not_authenticated, model_scores=0, routing_decisions=0. Stable legacy DB models=17, routing_decisions=10 (Nov), model_scores=3. v7RoutingTeam state row exists (revision 1, Dec 22). Actual dispatch uses roleRouting at app.js:4944; V7 routing/team planning/explain is read-only planning NOT dispatch path.
- **Known gaps:** v7-routing-not-dispatch-path, provider-auth-owner-observed-not-probed, no-model-scores-dev, no-task-quality-routing
- **Missing integration:** Two routing systems: roleRouting is the live dispatch path (score-weighted by model_scores); V7 routing/team inventory/decide/explain is planning/read-only and not consumed by dispatch. Provider health/auth is owner-supplied observation, not live probes. Failover pure module not imported.
- **Required improvements:** Unify routing read model: show dispatch decisions alongside planning decisions with explicit 'not used for dispatch' labels | Add real provider/model health freshness without spend or credential probing | Connect quality/task-class evidence (G2) to model selection
- **Dependencies:** OC-18 G2 quality/task router; OC-17 G1 admission; provider inventory
- **Responsible worker:** existing routing owners + Wave 2 read-model/auth worker
- **Acceptance criteria:** Ops distinguishes live dispatch route from planning-only routes | Model list shows source/lifecycle/auth_status as stored (no invented health) | No provider is called or authenticated by read endpoints
- **Security / authZ boundary:** Provider/routing routes owner-gated; provider credentials never read by read model; routing explain is side-effect free (providerRoutingExplain.js:1-8).
- **Telemetry / freshness:** models/providers/routing_decisions/model_scores tables + workforce_settings v7.routing.state.v1; Dev zeros for dispatch evidence.
- **Reusable UI:** Settings V7 model routing/explain sections; Settings models list; Agents & Models tool item

### OC-17 — Local AI admission / pool / concurrency / broker / resource scheduler (G1)

- **Group / classification / priority / wave:** Models & local AI · `reusable-with-integration` · P0 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 23, 35, 13
- **Authoritative service:** localAIRuntimeAdmission coordinator (W873, apps/local-runtime/src/localAIRuntimeAdmission.js) composing pure localModelPoolController/localModelWorkerBroker/localModelConcurrencyPolicy/localAIResourceScheduler/localModelQualityLedger; goalPromptWorker env.localAIAdmission seam
- **Maturity:** pureModule=True · runtimeWired=False · installed=True · operational=False · stage=`installed-unwired`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/localAIRuntimeAdmission.js:56-59`; `apps/local-runtime/src/localAIRuntimeAdmission.js:413-430`; `apps/local-runtime/src/goalPromptWorker.js:234-255`; `apps/local-runtime/src/goalPromptWorker.js:297-335`; `packages/shall-product/src/localModelPoolController.js:1115`; `packages/shall-product/src/localModelWorkerBroker.js:1887`; `packages/shall-product/src/localModelConcurrencyPolicy.js:1-4`; `packages/shall-product/src/localAIResourceScheduler.js:1-6`; `apps/local-runtime/src/app.js:4481-4487`
- **API availability:** `No status/control route yet; no app.js composition/injection of localAIAdmission at candidate snapshot`
- **Tests (static):** `apps/local-runtime/test/w873-local-ai-runtime-admission.test.js`; `apps/local-runtime/test/w873-local-ai-admission-worker.test.js`; `packages/shall-product/test/localModelPoolController.test.js`; `packages/shall-product/test/localAIResourceScheduler.test.js`
- **Actual operational evidence:** W873 workstream doc (lead snapshot) states: coordinator + goalPromptWorker seam IMPLEMENTED + FIXTURE_TESTED; app.js injection NOT in W873 slice; gate DORMANT until composition root injects gate.mode='governed'. At source 8e0ebf6f `git grep localAIAdmission` over app.js returns 0 matches; installed Dev app.js also 0 matches; localAIRuntimeAdmission.js file is present in installed runtime bundle. No telemetry feed, no persisted leases (process-local only), no trusted quality report; absent quality evidence blocks model_qualification_unknown. No live prompt run proves enforcement.
- **Known gaps:** G1, app-js-injection-dormant, no-real-telemetry-feed, no-trusted-quality-report, leases-process-local
- **Missing integration:** G1 per W868: live chat/coding calls still only default scheduler concurrency 2 / per-project 1 and opt-in resource flags; local admission coordinator exists on lead branch and goalPromptWorker seam is present, but app.js does not construct/inject it (w876 owns app.js G1 injection) and no real telemetry/quality feed exists; per-call fenced acquire/renew/release around chat/coding adapters is not wired.
- **Required improvements:** Wire w876 app.js composition: createLocalAIRuntimeAdmission + createLocalAIRuntimeAdmissionGate + localAIAdmission injected into createGoalPromptWorker in governed mode (default) | Add per-call fenced slot acquire/renew/release around app.js chat (4853/4861) and coding (5060/5068-5114) model calls | Provide server-owned telemetry source with observedAt and freshness (thermal/power/memory/load/queue) and persisted lease/fence state | Keep fail-closed unknown telemetry/quality behavior; do not enable models by name from one benchmark
- **Dependencies:** OC-18 G2 quality evidence; OC-22 resource/thermal/hardware; OC-06 swarm admission; w876 app.js injection
- **Responsible worker:** w876 (app.js G1 injection; swarm/g1-local-ai-runtime-app-injection branch); W873 adapter already committed; telemetry/persistence worker unassigned
- **Acceptance criteria:** A real queued local prompt is deferred/blocked before HTTP /api/chat when telemetry says busy/unknown per policy (W873/W868 acceptance) | Slot lease is visible, renewed and released; no second local inference exceeds policy while lease held | Existing scheduler/worker tests remain green; gate absent/off leaves legacy path unchanged | No model is auto-enabled by name; unknown qualification blocks visibly
- **Security / authZ boundary:** Admission is server-owned, no request-supplied telemetry; quality/telemetry trusted inputs only; pure planners are advisoryOnly=true sideEffects=false (localModelPoolController.js:1115 etc.).
- **Telemetry / freshness:** No runtime telemetry feed yet (injected telemetrySnapshot/device only); W873 says missing/unknown/stale fails closed defer_unknown_telemetry. Pure planners read caller-supplied snapshots.
- **Reusable UI:** No dedicated UI; Ops should show admission mode, active local leases and block reasons once wired

### OC-18 — Local AI quality ledger & task-class router (G2)

- **Group / classification / priority / wave:** Models & local AI · `reusable-with-integration` · P0 · W2 · immediateWave1Candidate=false
- **Canonical ids:** 23, 13
- **Authoritative service:** pure localModelQualityLedger + localModelTaskRouter + evaluateLocalModelQuality composition via localAIRuntimeAdmission
- **Maturity:** pureModule=True · runtimeWired=False · installed=True · operational=False · stage=`installed-unwired`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/localModelQualityLedger.js:1-6`; `packages/shall-product/src/localModelQualityLedger.js:720-725`; `packages/shall-product/src/localModelTaskRouter.js:1-8`; `packages/shall-product/src/localModelTaskRouter.js:1430-1435`; `apps/local-runtime/src/localAIRuntimeAdmission.js:589-603`; `apps/local-runtime/src/goalPromptWorker.js:248-255`
- **API availability:** `No quality/observation API or runtime observation store`
- **Tests (static):** `packages/shall-product/test/localModelQualityLedger.test.js`; `packages/shall-product/test/localModelTaskRouter.test.js`; `apps/local-runtime/test/w873-local-ai-runtime-admission.test.js`
- **Actual operational evidence:** W868 call-site map: localModelTaskRouter and localModelQualityLedger have 0 references in apps/local-runtime/src and bin at audited commit; pure library + unit tests only. Dev DB model_scores=0, routing_decisions=0; Dev models 4 active ollama (not qualification evidence). W870 local qualification evidence is bounded: gpt-oss:20b 11/11 strict, coder7b 8/11 partial, qwen0.5b 1/11, qwen3-coder:30b not run resource guard; default routing unchanged. W873 doc: with no trusted evidence every local prompt blocked model_qualification_unknown; no model enabled by name.
- **Known gaps:** G2, no-runtime-observation-store, quality-not-consulted-for-model-selection, w818-baseline-0of16-strict
- **Missing integration:** G2: chat candidate selection is ordered by model_scores.total (app.js:4481-4487, 4829-4831) and coding uses routeForRole; quality ledger/task router not consulted and no observation pipeline writes outcome evidence. Wiring task router today would fail closed because observations do not exist.
- **Required improvements:** Record outcome observations from both chat and coding paths keyed by exact model identity+digest and task class | Feed evaluateLocalModelQuality -> routeLocalModelTasks into candidate selection; fail closed with visible reason | Expose per-model task-class qualification and evidence recency in Ops read model
- **Dependencies:** OC-17 G1 coordinator; OC-19 G3 usage attribution; OC-16 routing
- **Responsible worker:** unassigned Wave 2 quality-observation worker (owner area: local model qualification, W870/W818 evidence)
- **Acceptance criteria:** A local codegen prompt routes only when exact model identity+digest has strict codegen evidence; otherwise visible escalate/blocked with reason | No silent fallback to an unqualified local model | Observations are durable, attributable to prompt/model digest and never fabricated
- **Security / authZ boundary:** Pure modules advisoryOnly=true sideEffects=false (localModelTaskRouter.js:1430); trusted quality reports only; model qualified flags from caller config stripped by coordinator (W873).
- **Telemetry / freshness:** No runtime observation store exists; model_scores=0 Dev. Pure ledger takes injected observations.
- **Reusable UI:** No UI; Settings model evolution/routing views distinct from quality evidence

### OC-19 — Local AI real token/usage capture (G3) — Ollama prompt_eval_count/eval_count -> resource_usage

- **Group / classification / priority / wave:** Models & local AI · `reusable-with-integration` · P0 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 14, 23
- **Authoritative service:** shall-inference localUsage (W872) wired in app.js runPromptRun chat+coding -> localUsageLedger.capture -> outcomeEconomics.recordUsage (resource_usage)
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=False · stage=`runtime-wired-not-operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-inference/src/localUsage.js:27-34`; `packages/shall-inference/src/localUsage.js:76-100`; `packages/shall-inference/src/localUsage.js:117-150`; `packages/shall-inference/src/localUsage.js:178-190`; `packages/shall-inference/src/localUsage.js:202-247`; `apps/local-runtime/src/app.js:104`; `apps/local-runtime/src/app.js:1111`; `apps/local-runtime/src/app.js:4564`; `apps/local-runtime/src/app.js:4577-4578`; `apps/local-runtime/src/app.js:4853-4861`; `apps/local-runtime/src/app.js:5060-5068`; `packages/shall-product/src/outcomeEconomics.js:157-160`
- **API availability:** `GET /api/v1/outcome-economics/token-accounting?projectId=... (reporting consumer)`; `POST /api/v1/outcome-economics/usage (manual explicit writer still exists)`
- **Tests (static):** `packages/shall-inference/test/localUsage.test.js`; `apps/local-runtime/test/w872-local-token-cost-runtime.test.js`; `packages/shall-product/test/outcomeEconomics.test.js`
- **Actual operational evidence:** Lead source 8e0ebf6f app.js imports localUsageLedger (104/1111), chat adapter with usage at 4564, coding at 5060; capture calls 4861/5068. W872 doc: BUILT/FIXTURE_TESTED on temp DB + injected Ollama fetch fixtures; not live-model verified by W872. Installed Dev/Stable now 8e0ebf6f (redeployed during audit 15:59:48-16:00:10 GST); however live Dev DB prompt_runs=0 and resource_usage=0, so no real captured row exists yet. Token-accounting GET for a project returns 404 project not found (Dev has 0 projects).
- **Known gaps:** G3-partial, not-live-model-verified, no-rows-yet
- **Missing integration:** Capture is now wired into source+installed app for local chat/coding, but no live real local prompt has produced a resource_usage row in Dev DB (prompt_runs=0, resource_usage=0). Provider CLI/cloud token capture remains untouched. Budget settlement still does not consume actual local token cost (price unknown honesty).
- **Required improvements:** Run one real local prompt (chat and coding) through the installed runtime and verify a measured resource_usage row with project/prompt/model attribution and token counts | Feed actual usage into budget settlement where a real price exists; never invent cost for unmetered local usage | Expose measured vs manual provenance in Ops token accounting UI
- **Dependencies:** OC-24 token accounting; OC-25 budget/spending; OC-18 G2 observations
- **Responsible worker:** W872 owner (w872-local-token-cost-runtime); verification/deploy worker next; Ops display worker unassigned
- **Acceptance criteria:** One real local prompt run produces a measured resource_usage row with correct project/prompt/model/token attribution and GET token-accounting reflects it | Capture failure never breaks prompt completion; no fabricated zero-cost/token row on missing counts | Idempotency key prevents duplicate rows on retry
- **Security / authZ boundary:** Rows persist for run's explicit project/prompt only (W872); no cross-project leakage; no cost invented.
- **Telemetry / freshness:** resource_usage table now receives automatic rows from local chat/coding; Dev 0 rows at observation (no prompt run yet).
- **Reusable UI:** Token accounting card v3-client.js:13966; Outcome Economics view

### OC-20 — Context compression planner & token budget (G5)

- **Group / classification / priority / wave:** Models & local AI · `reusable-with-integration` · P1 · W2 · immediateWave1Candidate=false
- **Canonical ids:** 13, 23
- **Authoritative service:** pure contextCompressionPlanner (unwired) vs app.js direct message assembly
- **Maturity:** pureModule=True · runtimeWired=False · installed=True · operational=False · stage=`installed-unwired`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/contextCompressionPlanner.js:1-6`; `packages/shall-product/src/contextCompressionPlanner.js:154-160`; `apps/local-runtime/src/app.js:4564`; `apps/local-runtime/src/app.js:4853`; `docs/implementation/workstreams/w868-runtime-integration-audit.md:171-175`
- **API availability:** `No planner route`
- **Tests (static):** `packages/shall-product/test/contextCompressionPlanner.test.js`
- **Actual operational evidence:** W868: contextCompressionPlanner imported by no runtime file; only test filename string in distributed-ci-runner. app.js messages built directly (4853 chat loop; coding task built 5069-5070 at audited commit), num_ctx fixed 16,384 (app.js:4564 contextWindow; chat call passes 16_384 at 4853), memory truncation 12,000 chars (W868 anchor 4494). No real prompt run in Dev to exercise context budget.
- **Known gaps:** G5, unwired-pure-module, fixed-num-ctx-16k, no-token-budget-audit
- **Missing integration:** Context compression planner has zero runtime imports; prompt context assembly has no token budget, protected-segment guarantee or persisted plan/digest.
- **Required improvements:** Wire planContextCompression before chat message assembly and coding task build; persist plan digest | Never drop protected/instruction/contract segments; surface refusal honestly | Add token budget telemetry to Ops runs
- **Dependencies:** OC-19 usage capture; OC-17 G1 admission
- **Responsible worker:** unassigned Wave 2 context worker
- **Acceptance criteria:** Long-context prompt triggers deterministic compression plan with protected segments retained | Context overflow is refused/trimmed visibly with plan digest, not silently truncated | No token budget change alters existing prompt tests
- **Security / authZ boundary:** Pure planner; protected segments must be enforced server-side; no raw context in Ops telemetry.
- **Telemetry / freshness:** No runtime planner call exists; num_ctx fixed; no context-budget metrics.
- **Reusable UI:** None; Context governance diagnostics route exists separately (OC-29)

### OC-21 — Worktree ownership & change-impact planners (G6)

- **Group / classification / priority / wave:** Engineering & integration · `reusable-with-integration` · P1 · W4 · immediateWave1Candidate=false
- **Canonical ids:** 10, 38
- **Authoritative service:** pure worktreeOwnershipPlanner + changeImpactPlanner (unwired) vs direct createIsolatedWorktree/releaseWorktree routes
- **Maturity:** pureModule=True · runtimeWired=False · installed=True · operational=False · stage=`installed-unwired`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/worktreeOwnershipPlanner.js:1-6`; `packages/shall-product/src/changeImpactPlanner.js:1-8`; `packages/shall-product/src/changeImpactPlanner.js:112-116`; `apps/local-runtime/src/app.js:4037-4060`; `apps/local-runtime/src/app.js:4065-4110`; `apps/local-runtime/src/app.js:4117-4135`; `apps/local-runtime/src/v3-client.js:4170-4188`
- **API availability:** `GET /api/v1/projects/:projectId/worktrees`; `POST /api/v1/projects/:projectId/worktrees`; `POST /api/v1/worktrees/:worktreeId/release`
- **Tests (static):** `packages/shall-product/test/worktreeOwnershipPlanner.test.js`; `packages/shall-product/test/changeImpactPlanner.test.js`; `apps/local-runtime/test/worktree-api.test.js`
- **Actual operational evidence:** W868: worktree routes call createIsolatedWorktree/releaseWorktree directly (app.js:4046/4097/4125 at audited commit); planWorktreeOwnership has 0 calls; changeImpactPlanner only test filename. Live repo `git worktree list`: 376 entries at observation; Dev DB worktrees=0; Dev code-files view lists project repos/worktrees (v3-client.js:4170-4188). No worktree planner invocation in runtime.
- **Known gaps:** G6, unwired-pure-modules, no-ownership-warnings-before-create
- **Missing integration:** Both planners have zero runtime imports; assignment path does no ownership/conflict prediction; no safe cleanup plan in Ops.
- **Required improvements:** Call ownership/change-impact planners as prediction-only warnings/blocks before worktree create/release and assignment | Never auto-delete or auto-merge in an Ops command | Surface stale worktrees and disk usage in Ops engineering inventory
- **Dependencies:** OC-31 git/worktrees/merge trains; OC-25 storage; OC-17 G1 assignment seam
- **Responsible worker:** unassigned Wave 4 worktree ownership worker
- **Acceptance criteria:** Creating/assigning a worktree reports ownership/conflict prediction with evidence | Stale worktree cleanup is dry-run + explicit approval only; nothing deleted without approval | Existing worktree lifecycle tests unchanged
- **Security / authZ boundary:** Worktree paths constrained to allowed repo roots; prediction-only; no delete/merge side effects (pure module flags).
- **Telemetry / freshness:** worktrees table=0 Dev; `git worktree list` 376 entries is repo metadata; no planner telemetry.
- **Reusable UI:** code-files Files view v3-client.js:4170-4188

### OC-22 — CI workload placement & cache policy (G7)

- **Group / classification / priority / wave:** Engineering & integration · `reusable-with-integration` · P2 · W4 · immediateWave1Candidate=false
- **Canonical ids:** 38, 9
- **Authoritative service:** pure ciWorkloadPlacement (manual runner only) + pure ciCachePolicy (unwired); runtime local CI evidence store/integrator
- **Maturity:** pureModule=True · runtimeWired=False · installed=True · operational=False · stage=`installed-unwired`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/ciWorkloadPlacement.js:1-8`; `packages/shall-product/src/ciCachePolicy.js:1-6`; `scripts/local/distributed-ci-runner.mjs:54-57`; `scripts/local/distributed-ci-runner.mjs:69-71`; `scripts/local/distributed-ci-runner.mjs:1583`; `docs/implementation/workstreams/w868-runtime-integration-audit.md:180-183`
- **API availability:** `No runtime route; local CI evidence/policy routes exist separately (OC-31)`
- **Tests (static):** `packages/shall-product/test/ciWorkloadPlacement.test.js`; `packages/shall-product/test/ciCachePolicy.test.js`; `apps/local-runtime/test/w787-local-ci-evidence-store.test.js`
- **Actual operational evidence:** W868: ciWorkloadPlacement imported/called only by manual scripts/local/distributed-ci-runner.mjs:54-57,1583; ciCachePolicy only test-filename string at runner:69-71; no runtime references to distributed-ci-runner. Device B real distributed CI at round 249: 810/810 pure tests on 4ce0e86d (evidence edebaa5f). Dev DB local_ci_evidence_v1=0, local_ci_gate_decisions_v1=0, local_ci_policy_v1=0.
- **Known gaps:** G7, manual-runner-only-placement, cache-policy-unwired
- **Missing integration:** CI planners are not integrated in runtime local CI dispatch; no content-addressed cache layer or dedupe.
- **Required improvements:** Record placement decision per runtime local CI run and enforce eligibility | Implement content-addressed cache plan + dedupe for identical repeated jobs | Expose CI run/cache decisions in Ops
- **Dependencies:** OC-31 local CI; OC-14 distributed CI runner; OC-13 compute network
- **Responsible worker:** unassigned Wave 4 CI placement/cache worker
- **Acceptance criteria:** A real local CI run records placement/cache decision and dedupes an identical repeated job | Placement never starts/stops/preempts processes by itself | Evidence store/policy remain authoritative for merge gate
- **Security / authZ boundary:** Placement planner never starts/stops/kills processes (ciWorkloadPlacement.js:18 note); local CI evidence owner-only.
- **Telemetry / freshness:** local_ci_evidence_v1=0, local_ci_gate_decisions_v1=0; no runtime cache metrics.
- **Reusable UI:** Settings merge-train Mission view read-only (OC-31)

### OC-23 — Resource / thermal / hardware intelligence & resource profiles

- **Group / classification / priority / wave:** Resource & economics · `partial` · P1 · W2 · immediateWave1Candidate=true
- **Canonical ids:** 35, 33
- **Authoritative service:** pure resourceProfiles + hardwareIntelligence + hostResourceFacts probe + resourceSchedulerAdapter consumed opt-in by DurablePromptScheduler; v7 hardware routes/status
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/resourceProfiles.js:1002-1010`; `packages/shall-product/src/hardwareIntelligence.js:1471-1480`; `apps/local-runtime/src/hostResourceFacts.js:272-290`; `apps/local-runtime/src/resourceSchedulerAdapter.js:70-85`; `apps/local-runtime/src/app.js:5214-5216`; `apps/local-runtime/src/app.js:5234-5236`; `apps/local-runtime/src/app.js:5310-5314`; `apps/local-runtime/src/app.js:835-836`; `apps/local-runtime/src/v3-client.js:22422`
- **API availability:** `GET /api/v1/v7/hardware`; `POST /api/v1/v7/hardware/evaluate|profile`; `GET /api/v1/v7/status (hardware block)`; `GET /api/v1/execution/resources`
- **Tests (static):** `packages/shall-product/test/resourceProfiles.test.js`; `packages/shall-product/test/hardwareIntelligence.test.js`; `apps/local-runtime/test/v64-host-resource-facts.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/status at 12:01:47Z: ok=true, hardware {profile:'balanced', hasState:true, evaluatedAt:'2026-12-26T12:01:47.645Z', lastError:null, release:{enabled:false, armed:false, disabledReason:'flag-off', policy:{optIn:true,defaultOff:true}}}. v7HardwareEnforcement = env==='1' (app.js:835), default OFF; resource gates SHALL_RESOURCE_AWARE / SHALL_RESOURCE_PROFILE_AWARE opt-in (app.js:5214/5234); runtime-config Dev has no such flags. Dev DB v7.runtime.state.v1 hardware hasState. Resource/thermal snapshot exists but not enforced on default prompt path.
- **Known gaps:** resource-gates-opt-in-default-off, hardware-enforcement-opt-in, thermal-probe-macos-only, not-consulted-by-local-admission
- **Missing integration:** Resource profile evaluator and host facts are wired only behind opt-in env flags; hardware enforcement/unload opt-in (default off); thermal/power facts are macOS-specific host probes; local-AI admission (G1) does not yet consume a live telemetry feed.
- **Required improvements:** Feed host resource/thermal/power/memory facts into local admission with freshness TTL | Surface profile, evaluation age, throttle reasons and loaded models in Ops | Decide default enforcement only with qualification evidence; keep opt-in until then
- **Dependencies:** OC-17 G1 telemetry feed; OC-13 compute placement
- **Responsible worker:** existing hardware/resource owner + unassigned telemetry feed worker
- **Acceptance criteria:** Ops shows current profile, last evaluation time, and whether resource enforcement is active or opt-in off | Stale/unknown resource facts fail closed in local admission, not silently pass | Read endpoints never probe or change hardware settings
- **Security / authZ boundary:** Host facts probe uses fixed executables/args, read-only (hostResourceFacts.js:1-10); no shell; hardware routes owner-gated.
- **Telemetry / freshness:** v7.runtime.state.v1 hardware evaluatedAt/profile; live /v7/status hardware; no thermal freshness contract in Ops yet.
- **Reusable UI:** Settings V7 Hardware section v3-client.js:22422; status overview

### OC-24 — Token accounting & Outcome Economics (reporting over resource_usage)

- **Group / classification / priority / wave:** Resource & economics · `reusable-with-integration` · P1 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 14
- **Authoritative service:** pure tokenAccounting + tokenAccountingApi GET + OutcomeEconomicsService (resource_usage/outcome_events) + Outcome Economics & token accounting UI
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/tokenAccounting.js:378-380`; `packages/shall-product/src/tokenAccounting.js:681-690`; `packages/shall-product/src/tokenAccounting.js:827-835`; `apps/local-runtime/src/tokenAccountingApi.js:27-37`; `apps/local-runtime/src/tokenAccountingApi.js:335-360`; `apps/local-runtime/src/tokenAccountingApi.js:417-430`; `packages/shall-product/src/outcomeEconomics.js:157-160`; `packages/shall-product/src/outcomeEconomics.js:342-350`; `apps/local-runtime/src/v3-client.js:13966`
- **API availability:** `GET /api/v1/outcome-economics/token-accounting?projectId=...`; `GET /api/v1/outcome-economics/usage|analytics|joins|outcomes`; `POST /api/v1/outcome-economics/usage|capture|outcomes`
- **Tests (static):** `packages/shall-product/test/tokenAccounting.test.js`; `apps/local-runtime/test/w833-token-accounting-api.test.js`; `apps/local-runtime/test/w834-token-accounting-ui.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/outcome-economics/token-accounting (no projectId) -> 400 budget/token projectId required; with projectId=p_nonexistent -> 404 token_accounting/project_not_found (Dev DB projects=0). Dev DB resource_usage=0, outcome_events=0; Stable legacy DB resource_usage=0, outcome_events=0. UI card exists (OE_TOKEN_ACCOUNTING_PATH v3-client.js:13966) grouped under Outcome Economics; W872 capture now feeds rows in source+installed app but no live prompt yet.
- **Known gaps:** G3-rows-not-yet-produced, project-scoped-no-cross-project-ops-view, actual-cost-not-settled
- **Missing integration:** Token accounting API is a read-only SELECT over resource_usage; before W872 only explicit HTTP calls populated it. G3 capture is now wired but produces zero rows until a real local prompt runs; token-accounting requires a projectId (no global Ops view); budget settlement does not use token actuals.
- **Required improvements:** Surface measured vs manual rows and coverage after first real G3 prompt | Add authorized cross-project Ops aggregate without weakening project scoping | Feed actual local token usage into Outcome Economics/forecast where honest cost exists
- **Dependencies:** OC-19 G3 capture; OC-25 budget/spending; OC-36 authZ
- **Responsible worker:** existing token-accounting/W872 owner; Ops read-model worker
- **Acceptance criteria:** GET token-accounting reflects a real captured row with provider ollama, model, agent, taskType and exact token counts | Coverage/limitations fields render honestly; empty DB shows unavailable/zero not fabricated savings | No raw usage row leaks across projects
- **Security / authZ boundary:** Owner-only + project cost authz (W868); projectId required; query bounded no LIMIT 1000 SELECT.
- **Telemetry / freshness:** resource_usage (0 rows), outcome_events (0 rows); UI polls on view enter only.
- **Reusable UI:** Token accounting card v3-client.js:13966; Outcome Economics view VIEW_META outcomes

### OC-25 — Budget ledger / unified SpendingAuthority / forecast

- **Group / classification / priority / wave:** Resource & economics · `partial` · P1 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 14
- **Authoritative service:** legacy BudgetLedger (v7Runtime) OR unified SpendingAuthority (spendingRuntime) selected by SHALL_V7_UNIFIED_SPENDING; pure budgetForecast + GET /api/v1/v7/budget/forecast (advisory)
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/budgetLedger.js:963-970`; `packages/shall-product/src/spendingAuthority.js:684-700`; `apps/local-runtime/src/spendingRuntime.js:237-250`; `apps/local-runtime/src/app.js:842`; `apps/local-runtime/src/app.js:5577-5590`; `packages/shall-product/src/budgetForecast.js:768-780`; `apps/local-runtime/src/budgetForecastApi.js:52-60`; `apps/local-runtime/src/budgetForecastApi.js:383-400`; `apps/local-runtime/src/budgetForecastApi.js:1259-1275`; `apps/local-runtime/src/v3-client.js:20309`
- **API availability:** `GET /api/v1/v7/budget (legacy 16 routes; refused when unified ON)`; `GET/POST /api/v1/v7/spending/* (11 routes)`; `GET /api/v1/v7/budget/forecast?projectId=...`; `GET /api/v1/v7/enforcement`
- **Tests (static):** `packages/shall-product/test/budgetLedger.test.js`; `packages/shall-product/test/spendingAuthority.test.js`; `packages/shall-product/test/budgetForecast.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/governance/diagnostics at 12:01:40Z: summary.status nominal, effectiveBudgetAuthority='legacy', legacy {enforcementEnabled:false, revision:0, limitCount:0, complete:true}; unifiedSpending section available. GET /api/v1/v7/status budget {revision:0,limitCount:0,outstandingCount:0}. GET /api/v1/v7/budget/forecast without projectId -> 400 projectId required (Dev projects=0). Dev DB spending_policies=0, spending_authorizations=0; Stable legacy spending_policies=1 with budget 0 cents. SHALL_V7_UNIFIED_SPENDING opt-in default OFF (app.js:842); budget enforcement SHALL_V7_BUDGET_ENFORCEMENT=1 default OFF (app.js:836).
- **Known gaps:** unified-spending-opt-in-default-off, legacy-enforcement-off, forecast-advisory-only, no-actual-local-cost-feed, dev-no-project
- **Missing integration:** Default authority is legacy ledger with enforcement disabled in live Dev; unified SpendingAuthority is opt-in (SHALL_V7_UNIFIED_SPENDING=1). Forecast is read-only advisory ('No enforcement'); actual cost is caller-supplied; no live billing reconciliation; separate ledgers coexist.
- **Required improvements:** Choose one budget authority default with owner decision and migrate UI to /v7/spending when unified ON | Feed actual measured local usage (G3) into settlement honesty; never invent price | Expose enforcement state and budget forecast with actuals in Ops, labelled advisory where not enforced
- **Dependencies:** OC-19 G3 capture; OC-24 token accounting; OC-04 budget reservation gate
- **Responsible worker:** existing budget/spending owners (W842/W860); Wave 1 default-authority decision owner unassigned
- **Acceptance criteria:** Ops shows which authority is effective and whether enforcement is on, from live status not assumption | Forecast uses actual measured spend rows and states No enforcement clearly | A grant/limit change is audited; legacy routes refuse cleanly while unified ON
- **Security / authZ boundary:** Owner-only + project cost authz; unified State persisted in workforce_settings v7.spending.state.v1; unknown cost never auto-resolved to zero.
- **Telemetry / freshness:** v7.runtime.state.v1 budgetLedger + v7.spending.state (if unified); governance diagnostics effectiveAuthority; live limitCount 0.
- **Reusable UI:** Settings V7 Budget & hard limits section v3-client.js:22421; Budget forecast card v3-client.js:20309

### OC-26 — Storage budget / inventory scanner / admission enforcement (G4) + F6 residual

- **Group / classification / priority / wave:** Resource & economics · `reusable-with-integration` · P0 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 35, 31
- **Authoritative service:** pure storageBudget + bounded read-only storageInventoryScanner + storageAdmissionApi GET + storageRuntimeAdmission enforcement (W869) on model install paths
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/storageBudget.js:289-310`; `packages/shall-product/src/storageBudget.js:352-365`; `packages/shall-product/src/storageBudget.js:401-420`; `apps/local-runtime/src/storageInventoryScanner.js:181-200`; `apps/local-runtime/src/storageAdmissionApi.js:69-80`; `apps/local-runtime/src/storageAdmissionApi.js:345-360`; `apps/local-runtime/src/storageRuntimeAdmission.js:1-12`; `apps/local-runtime/src/storageRuntimeAdmission.js:229-250`; `apps/local-runtime/src/storageRuntimeAdmission.js:592-610`; `apps/local-runtime/src/app.js:9567-9568`; `apps/local-runtime/src/app.js:9696`; `apps/local-runtime/src/app.js:9750`; `docs/implementation/workstreams/w861-scanner-storage-audit-fixes.md:19-32`
- **API availability:** `GET /api/v1/v7/storage/admission (read-only status/preview)`; `Guarded writes: POST /api/v1/models/install, POST /api/v1/settings/models/install (W869 default-ON storage admission)`; `No prompt-path storage gate yet`
- **Tests (static):** `packages/shall-product/test/storageBudget.test.js`; `apps/local-runtime/test/w845-storage-admission-api.test.js`; `apps/local-runtime/test/w853-storage-inventory-scanner.test.js`; `apps/local-runtime/test/w861-scanner-storage-audit-fixes.test.js`; `apps/local-runtime/test/w869-storage-runtime-enforcement.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/v7/storage/admission at 12:01:47.675Z -> 200 (25s request; on-demand scan) readOnly=true dryRun=true sideEffects=false actionsAvailable=false; pressure {level:'warn', reasons:['warn-free-bytes']}; snapshot freeBytes=146,399,903,744 (~136.3 GiB), usedRatio=0.852807. W869 source 8e0ebf6f wires createStorageRuntimeAdmission default-ON before both model-install routes (originally W869 ancestor of installed 94630db8 too); no model install executed during this audit, so enforcement not observed blocking a real install. F6 ABA residual documented: path-based scan cannot fully close swap-and-restore ABA inside one syscall window; hardened mode fails closed on detectable change (w861:19-32,123-135).
- **Known gaps:** G4-prompt-path-storage-gate-missing, F6-ABA-residual, no-prompt-disk-check
- **Missing integration:** G4 remaining: storage admission enforced only on model installs; no shared guard before attachments, backups, checkpoints, logs, CI evidence, or claim-time prompt admission. Scanner is metadata-only; F6 ABA window documented residual (not fully fixed).
- **Required improvements:** Add shared storage admission guard before durable-growth operations and claim-time prompt admission (refuse/defer visibly on critical pressure) | Keep GET status/preview read-only; keep enforcement default-ON for model install paths | Document F6 residual as accepted risk until fd-based traversal exists; do not claim it fixed | Surface pressure/category usage/scan age in Ops
- **Dependencies:** OC-25 storage budget/quotas; OC-29 observability; OC-17 G1 claim seam
- **Responsible worker:** W869 storage owner + unassigned Wave 1 prompt-path storage guard worker
- **Acceptance criteria:** Synthetic low-disk/cap-exceeded snapshot blocks or holds the protected write/claim before bytes are written | Healthy default model install behaves unchanged; refusal audit contains category/cap reason | F6 residual stated honestly in Ops health notes; no false 'fully fixed' claim
- **Security / authZ boundary:** Scanner reads metadata only from policy roots (no content reads/writes); approval token never minted by GET; install admission default ON no opt-out flag.
- **Telemetry / freshness:** storage snapshot capturedAt 12:01:47.675Z from fs.statfs; pressure warn; free 146.4 GB; scanner elapsed/measured metadata; no runtime prompt-path disk check.
- **Reusable UI:** Storage admission card Settings V7 v3-client.js:21167; token accounting/budget adjacent cards

### OC-27 — Security policies / execution boundary / egress / policy precedence

- **Group / classification / priority / wave:** Governance & security · `needs-architectural-improvement` · P0 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 7, 33
- **Authoritative service:** pure executionPolicy + egressPolicy + policyPrecedence; runtime executionPolicyRuntime + egressRuntime + executionBoundaryFacade (policy layer default ON; egress + unified spending opt-in)
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/executionPolicy.js:1-10`; `packages/shall-product/src/egressPolicy.js:1-8`; `apps/local-runtime/src/executionPolicyRuntime.js:265-280`; `apps/local-runtime/src/executionBoundaryFacade.js:146-160`; `apps/local-runtime/src/egressRuntime.js:170-185`; `apps/local-runtime/src/policyPrecedence.js:103-115`; `apps/local-runtime/src/app.js:911-912`; `apps/local-runtime/src/app.js:921-927`; `apps/local-runtime/src/app.js:991-996`
- **API availability:** `GET /api/v1/v7/policy|policy/approvals|policy/history`; `GET/POST /api/v1/v7/egress* and /v7/egress/approvals`; `GET /api/v1/v7/boundary`; `GET /api/v1/v7/enforcement`
- **Tests (static):** `packages/shall-product/test/executionPolicy.test.js`; `packages/shall-product/test/egressPolicy.test.js`; `apps/local-runtime/test/imm03-policy-authority.test.js`
- **Actual operational evidence:** app.js:921-927: unified execution policy + boundary facade DEFAULT ON (policy layer), egress enforcement opt-in SHALL_V7_EGRESS_ENFORCEMENT=1 default OFF (app.js:911), unified spending opt-in. Live Dev governance diagnostics status nominal; no findings. No policy events in Dev DB (permission_events=0, permission_grants=0, permission_proposals=0). Canonical cap 7 state 5 (architecturally inadequate; authority split across overlapping stores, no precedence table before IMM-03); cap 33 state 5 (auth gate only when OAuth configured; egress default-off).
- **Known gaps:** egress-enforcement-opt-in-default-off, authority-fragmented-across-stores, no-policy-change-history-in-ops-view, auth-gate-unconfigured-legacy-owner
- **Missing integration:** Policy core and boundary facade are default ON for execution policy, but egress enforcement is opt-in default OFF and authority still spans executionPolicy, legacy permission modes, egress approvals, spending, schedule approvals; unified policy Ops view and change audit are absent. W581 F2/F4 acceptance decisions remain open.
- **Required improvements:** Land owner decision on egress default-on with real qualification | Provide one Ops policy/precedence read view and policy-change audit/version history | Keep execution policy + boundary facade default ON; do not weaken auth on unconfigured instances | Surface open approvals and unknown-cost quarantine in Ops
- **Dependencies:** OC-28 approvals; OC-36 authZ; OC-24 budget/spending
- **Responsible worker:** existing IMM-03 policy owners; owner decision needed for egress default; Ops read unassigned
- **Acceptance criteria:** Ops shows effective enforcement state from /v7/boundary and /v7/enforcement, including opt-in off flags | Every policy change is audited with before/after and actor | No remote content egress without an explicit policy decision when enforcement is on
- **Security / authZ boundary:** Owner-only policy/egress routes; central auth gate only when OAuth configured; legacy fallback otherwise; egress decisions are content-bound final-hop.
- **Telemetry / freshness:** workforce_settings v7.executionPolicy.state.v1 + egress state; runtime-state enforcement counters; live governance diagnostics nominal.
- **Reusable UI:** Settings V7 policy/egress sections v3-client.js; stop-control/emergency adjacent

### OC-28 — Operational intelligence / proactive findings & product intelligence

- **Group / classification / priority / wave:** Governance & security · `reusable-with-integration` · P1 · W2 · immediateWave1Candidate=true
- **Canonical ids:** 27, 32
- **Authoritative service:** ProactiveService (packages/shall-product/src/proactive.js) + intelligence routes + ProductIntelligence routes + readiness diagnostics
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/proactive.js:1-6`; `apps/local-runtime/src/app.js:11874-11965`; `apps/local-runtime/src/app.js:14283-14365`; `apps/local-runtime/src/v3-client.js:132-134`; `apps/local-runtime/src/ownerReadinessDiagnostics.js:44-52`
- **API availability:** `GET/POST /api/v1/intelligence/findings|scan|policies|webhook`; `GET /api/v1/product-intelligence/*`; `GET /api/v1/v7/owner-readiness/diagnostics`
- **Tests (static):** `packages/shall-product/test/proactive.test.js`; `apps/local-runtime/test/v5-product-intelligence-api.test.js`; `apps/local-runtime/test/v10-e4-owner-readiness-diagnostics.test.js`
- **Actual operational evidence:** Dev DB proactive_findings=1 (fingerprint backup-stale, category backup_stale, severity medium, status open, last_seen_at 2026-12-24T23:53:57Z), proactive_scan_runs=100; Stable legacy also 1 finding and 100 scans. Live Dev GET /api/v1/v7/owner-readiness/diagnostics at 12:01:40Z -> 200, state {wired:false,status:'not_run',statusReasons:['no_qualification_plans'], verdict:null, planCount:0}. Product intelligence tables observations/opportunities=0.
- **Known gaps:** no-unified-ops-findings-timeline, no-auto-remediation, qualification-not-run
- **Missing integration:** Proactive findings are deduplicated and evidence-bearing but not merged with diagnostics/recovery/security findings into one Ops issue timeline; no auto remediation; qualification not run (owner readiness wired false).
- **Required improvements:** Aggregate findings from proactive + recovery + readiness + governance into Ops issues with severity, dedupe and drilldown | Explicit response policy only; no implicit remediation | Show qualification readiness state as not-run rather than passing
- **Dependencies:** OC-29 observability; OC-30 incident/stop-control; OC-39 evidence gate
- **Responsible worker:** existing proactive owner + Wave 2 Ops aggregation worker
- **Acceptance criteria:** Ops issue list shows real finding counts and evidence refs; backup-stale warning is visible until resolved | Duplicate fingerprints do not duplicate incidents | No auto-fix is claimed or triggered from read views
- **Security / authZ boundary:** Owner-gated intelligence routes; webhook allowlist explicit; no external send without owner config.
- **Telemetry / freshness:** proactive_findings/proactive_scan_runs; owner readiness state; live counts 1 finding / 100 scans.
- **Reusable UI:** Proactive view VIEW_META intelligence; Settings diagnostics cards

### OC-29 — Observability / diagnostics / audit logs

- **Group / classification / priority / wave:** Governance & security · `partial` · P1 · W2 · immediateWave1Candidate=true
- **Canonical ids:** 32, 34
- **Authoritative service:** multiple owner-only read diagnostics routes (health/diagnose, runtime/diagnostics, governance, reliability, recovery, owner-readiness, context governance, readiness) + audit_events table + lifecycle evidence; no unified observability platform
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/app.js:14000-14034`; `apps/local-runtime/src/reliabilityDiagnostics.js:21-30`; `apps/local-runtime/src/recoveryDiagnostics.js:41-50`; `apps/local-runtime/src/governanceDiagnostics.js:1-12`; `apps/local-runtime/src/ownerReadinessDiagnostics.js:44-52`; `apps/local-runtime/src/contextGovernanceDiagnostics.js:38-45`; `apps/local-runtime/src/app.js:7113-7140`; `packages/shall-product/src/health.js:1-8`
- **API availability:** `GET /api/v1/health`; `GET /api/v1/health/diagnose`; `GET /api/v1/runtime/diagnostics`; `GET /api/v1/v7/readiness`; `GET /api/v1/v7/governance/diagnostics`; `GET /api/v1/v7/reliability/diagnostics`; `GET /api/v1/v7/recovery/diagnostics`; `GET /api/v1/v7/context/governance-diagnostics`; `GET /api/v1/v7/owner-readiness/diagnostics`; `GET /api/v1/repairs/audit`; `GET /api/v1/audit ... (audit_events only via feature-specific audit routes)`
- **Tests (static):** `apps/local-runtime/test/v63-diagnostics-api.test.js`; `apps/local-runtime/test/v10-b4-reliability-diagnostics.test.js`; `apps/local-runtime/test/v10-c1-governance-diagnostics.test.js`; `apps/local-runtime/test/v10-c4-recovery-diagnostics.test.js`
- **Actual operational evidence:** Live Dev 12:01:40Z: GET /api/v1/health/diagnose -> 200 status='attention', databaseIntegrity ok, migrations=70, dbSizeBytes~12.75MB, lastBackupAt null, activeLocalModels=4, recoveryTests=0; checks backup warning, storage info, recovery_tests info. GET /api/v1/runtime/diagnostics -> overall 'untested' (6 pass, 0 warn, 0 fail, 4 untested). GET /api/v1/v7/governance/diagnostics -> nominal, 0 findings, effectiveAuthority legacy. GET /api/v1/v7/recovery/diagnostics -> attention, 3 findings. DB audit_events=0 Dev / 32 Stable (legacy execution.dispatched/completed etc.); no unified audit read route in the observed routes.
- **Known gaps:** no-structured-logs-traces-metrics, no-alerting, no-unified-incident-history, audit-events-no-central-read-api
- **Missing integration:** Health/diagnostics routes exist but are separate owner-only readers; no structured logs, request trace IDs, metrics, alerting, or unified incident history. audit_events table has no central read/append-only API observed; diagnostic statuses range nominal/attention/untested with no freshness registry.
- **Required improvements:** Add Ops observability index composing existing diagnostics with per-source capturedAt/status | Introduce structured logs + trace/correlation ids across prompt/goal/lease/tool calls | Central audit read API (owner/authorized) and incident timeline | Alerting from threshold breaches with dedupe and notification policy
- **Dependencies:** OC-01 read model; OC-30 incident/emergency; OC-34 notifications
- **Responsible worker:** existing diagnostics owners + unassigned Wave 2/5 observability worker
- **Acceptance criteria:** Ops shows each diagnostic's status, asOf, and limitation (e.g. untested != pass) | A failed prompt or backup staleness creates a visible issue with trace/evidence link | Audit query is authorized, append-only and does not mutate audit rows
- **Security / authZ boundary:** Read diagnostics owner-gated where wired; audit data sensitive, redaction required; no secrets in logs.
- **Telemetry / freshness:** Live diagnostic snapshots at 12:01:40Z; DB rows Dev 0 audit / Stable 32 legacy; runtime diagnostics 4 untested checks.
- **Reusable UI:** Settings V7 sections status/budget/hardware/watchdog/enforcement/release/readiness/qualification; diagnostics cards

### OC-30 — Incident / emergency control & stop-control (global stop, drain, cancel, resume)

- **Group / classification / priority / wave:** Governance & security · `partial` · P1 · W3 · immediateWave1Candidate=true
- **Canonical ids:** 32, 33, 34
- **Authoritative service:** pure emergencyControl + StopControl ledger + stopControlRuntime + emergency routes; qualification incidents/reality incidents are separate narrow records
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/emergencyControl.js:1-20`; `apps/local-runtime/src/stopControlRuntime.js:1-14`; `apps/local-runtime/src/app.js:3244-3441`; `apps/local-runtime/src/app.js:7403-7451`; `apps/local-runtime/src/v3-client.js:25664-25670`
- **API availability:** `GET/POST /api/v1/emergency/stops`; `POST /api/v1/emergency/stops/:id/{acknowledge,confirm,reconcile,resume}`; `GET /api/v1/emergency/stops/:id/{audit,effects}`; `GET /api/v1/v7/stop-control/status`; `POST /api/v1/v7/stop-control/{request,ack,outcome,effect,reconcile,sweep,preview-resume,resume}`
- **Tests (static):** `apps/local-runtime/test/v64-emergency-api.test.js`; `apps/local-runtime/test/v64-emergency-e2e.test.js`; `apps/local-runtime/test/v10-stop-control-ui.test.js`
- **Actual operational evidence:** Dev DB emergency_stops=0, emergency_stop_targets=0, emergency_stop_events=0, emergency_freeze_scopes=0, stop_control_gates=0. Governance diagnostics stopControl/emergency sections available=true with no findings. UI stop-control settings section exists (v3-client.js:25664); emergency UI tests exist. No live incident has been raised in Dev.
- **Known gaps:** no-unified-incident-record, separate-incident-registries, no-automatic-detection-to-incident
- **Missing integration:** There is no unified incident center: emergency stops, stop-control gates, qualification incidents (POST /v7/qualification/incidents), and reality capability incidents are separate records with no shared lifecycle/history; alert-to-incident automation missing.
- **Required improvements:** Define one incident record (detect -> link alerts -> acknowledge -> stop/drain -> resolve -> postmortem) reusing emergency/stop-control primitives | Unify Ops stop/drain commands with approvals, idempotency, audit and honest effect reconciliation | Show all scoped stops from one authorized Ops view
- **Dependencies:** OC-29 observability; OC-34 notifications; OC-36 authZ
- **Responsible worker:** existing emergency/stop-control owner + unassigned Wave 3 incident/command worker
- **Acceptance criteria:** An incident raised by a diagnostic warning carries linked evidence and timeline | Emergency stop never claims stopped until effect acknowledged; resume preview requires explicit confirm | Non-owner members can stop only their own scoped tasks/workspaces (existing authz preserved)
- **Security / authZ boundary:** EmergencyControlService re-authorizes scope/principal on every read/mutation (requestAuthGate comment lines 70-79); stop-control owner routes; effects honest.
- **Telemetry / freshness:** emergency_stops family 0 rows; stop_control_gates 0; governance diagnostics sections available.
- **Reusable UI:** Settings V7 Stop control section v3-client.js:25664; emergency UI; Action Required

### OC-31 — Git / worktrees / integration queue / merge trains / local CI

- **Group / classification / priority / wave:** Engineering & integration · `partial` · P1 · W4 · immediateWave1Candidate=true
- **Canonical ids:** 10, 38
- **Authoritative service:** lifecycleRuntime + integrationQueue + lifecycleIntegration real-git adapter + localCIEvidenceStore/gate integrator + mergeTrainProviderRuntime/localMergeTrainGit + mergeTrainMissionView read-only projection
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/integrationQueue.js:1-12`; `packages/shall-product/src/localMergeTrain.js:1-10`; `apps/local-runtime/src/lifecycleIntegration.js:1-14`; `apps/local-runtime/src/localCIEvidenceStore.js:1-12`; `apps/local-runtime/src/localCIEvidenceStore.js:616-630`; `apps/local-runtime/src/localCIMergeGateIntegrator.js:1-12`; `apps/local-runtime/src/mergeTrainProviderRuntime.js:1-12`; `apps/local-runtime/src/mergeTrainProviderRoutes.js:79-135`; `apps/local-runtime/src/app.js:8486-8618`; `apps/local-runtime/src/app.js:4037-4117`
- **API availability:** `GET/POST /api/v1/v7/lifecycle/runs* (21 routes)`; `GET/POST /api/v1/v7/local-ci/evidence|policy|status`; `POST /api/v1/v7/local-ci/merge-train/{run,review,delivery-evidence}`; `GET /api/v1/v7/local-ci/merge-train/status|mission-view`; `GET/POST /api/v1/projects/:projectId/worktrees`; `POST /api/v1/worktrees/:worktreeId/release`
- **Tests (static):** `apps/local-runtime/test/integration-queue-merge-train-adapter.test.js`; `apps/local-runtime/test/local-ci-merge-gate-real-git.test.js`; `apps/local-runtime/test/local-merge-train-real-git.test.js`; `apps/local-runtime/test/w826-merge-train-mission-view-wiring.test.js`
- **Actual operational evidence:** Dev DB local_ci_evidence_v1=0, local_ci_gate_decisions_v1=0, local_ci_policy_v1=0, worktrees=0; Stable worktrees=0. Live Dev merge-train mission-view? Not probed; route is owner-only read-only projection. W868: mergeTrainMissionView wired read-only GET, no merge/execution decision reads it. `git worktree list` 376 repo worktrees at observation; local CI pipeline scripts/local/pipeline.mjs L0-L4 exists; evidence at round 249: L4 PASSED on 94630db8 with 7862 tests/7675 pass and W868 records real distributed CI 810/810 pure tests on Device B. L4 run on lead 8e0ebf6f was in progress per lead message; not verified here.
- **Known gaps:** merge-train-mission-view-read-only, no-local-pr-train, ci-evidence-not-populated-dev, worktree-hygiene-manual
- **Missing integration:** Lifecycle integration/queue and merge-train provider are real but read-only projections are not decision inputs; no rollback of an integrated candidate; PR/push path manual-only; worktree hygiene scripts manual; merge-train GitHub tooling dormant; local CI evidence 0 rows in Dev; runtime CI lacks placement/cache (G7).
- **Required improvements:** Surface live local-CI/merge-train state in Ops from runtime-wired evidence, clearly separating advisory projections | Integrate placement/cache and ownership/change-impact planners (G6/G7) | Add scheduled worktree hygiene with dry-run/approval
- **Dependencies:** OC-13 compute; OC-14 distributed CI; OC-21 worktree ownership; OC-22 CI planning
- **Responsible worker:** existing lifecycle/local CI owners + unassigned Wave 4 integration worker
- **Acceptance criteria:** Ops CI view shows real evidence count/policy/queue state and zero when empty | Merge decisions remain server-side and approval-gated; no UI projection becomes authority | Any cleanup/prune is dry-run first with explicit approval
- **Security / authZ boundary:** Owner-only /v7/local-ci* and lifecycle routes (requestAuthGate.js:115-119); integration only server-side real git; local-only manual push.
- **Telemetry / freshness:** local_ci_evidence_v1=0, policy 0, decisions 0; worktrees=0 Dev; 376 repo git worktrees.
- **Reusable UI:** Settings merge-train Mission view v3-client.js:28147-28155,29128-29140; code-files worktrees view

### OC-32 — Recovery & backup engines (encrypted backup, staged restore, isolated restore, drills)

- **Group / classification / priority / wave:** Reliability & recovery · `partial` · P1 · W2 · immediateWave1Candidate=true
- **Canonical ids:** 24, 31
- **Authoritative service:** shall-backup encrypted snapshots + v7ContextBackup/v7BackupRoutes + v7RestoreWiring isolated restore readiness/preview/apply + pure restoreDrill/restoreEvidenceAdapter
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-backup/src/index.js:1-8`; `apps/local-runtime/src/v7BackupRoutes.js:1-14`; `apps/local-runtime/src/v7BackupRoutes.js:22-59`; `apps/local-runtime/src/v7ContextBackup.js:1-14`; `apps/local-runtime/src/v7RestoreWiring.js:1-25`; `apps/local-runtime/src/v7RestoreWiring.js:69-75`; `apps/local-runtime/src/isolatedRestoreService.js:1-10`; `packages/shall-product/src/restoreDrill.js:1-10`; `apps/local-runtime/src/restoreEvidenceAdapter.js:1-10`; `apps/local-runtime/src/app.js:5682`; `apps/local-runtime/src/app.js:7463`
- **API availability:** `GET /api/v1/v7/backups/status|sources|security|staging|schedules`; `POST /api/v1/v7/backups/run|staging/:id/commit|discard ...`; `GET/POST /api/v1/v7/restore/readiness|preview|apply`
- **Tests (static):** `apps/local-runtime/test/v64-backup-recovery.test.js`; `apps/local-runtime/test/v10-r02-isolated-restore.test.js`; `apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js`; `apps/local-runtime/test/v10-r02-w581-f4-remain-independent-audit.test.js`
- **Actual operational evidence:** Filesystem read-only: Stable profile Application Support backups dir has 51 entries; Dev profile deploy-backups dir has 43 dirs. Runtime ledger: Dev workforce_settings v7.backup.state.v1 updated 2026-12-26T11:24:48Z has backups=[] staging=[]; DB backups=0 both; health diagnose lastBackupAt=null; recovery diagnostics at 12:01:40Z summary {status:'attention', encryptedBackupCount:0, pendingStagingCount:0, legacyBackupCount:0, verifiedRestoreDrillAt:null} findings no_encrypted_backup_recorded (warning), restore_drill_not_recorded (warning), backup_retention_unset (info). Stable checkpoints=9 recovery_tests=0. W581 F2/F4 acceptance decisions remain open per canonical.
- **Known gaps:** no-encrypted-backup-recorded, restore-drill-not-recorded, retention-unset, w581-f2-f4-open, isolated-restore-not-imported-by-app-js
- **Missing integration:** Encrypted backup routes and staged restore exist, but runtime backup ledger has 0 records and no verified restore drill; isolatedRestoreService is not imported by app.js (W868 canonical); scheduled backup/retention missing; W581 F2/F4 acceptance open.
- **Required improvements:** Create a real encrypted backup record and run a restitution drill with evidence; surface RPO/RTO facts in Ops | Enable retention policy and scheduled backup with explicit owner config | Keep restore apply owner-previewed and isolated; never silently overwrite live dataDir
- **Dependencies:** OC-26 storage admission; OC-15 recovery diagnostics; founder acceptance for W581 F2/F4
- **Responsible worker:** existing backup/restore owners + unassigned Wave 2 recovery worker
- **Acceptance criteria:** Ops shows last encrypted backup time or 'none', last verified restore drill or 'none', and retention state | A restore drill produces verified receipt without touching live DB | W581 F2/F4 decisions recorded before claiming full restore readiness
- **Security / authZ boundary:** Encrypted backup key never written to disk by package; restore paths isolated; owner-only restore routes; passphrase via server env only.
- **Telemetry / freshness:** v7.backup.state.v1 (updated 11:24:48Z, backups 0), recovery diagnostics (encrypted 0, drill none), backups dirs 51/43 are deployment files not runtime backup receipts.
- **Reusable UI:** Recovery diagnostics + isolated restore UI sections; Settings V7

### OC-33 — Plugin infrastructure / Universal Connector Hub

- **Group / classification / priority / wave:** Governance & security · `partial` · P1 · W4 · immediateWave1Candidate=false
- **Canonical ids:** 21
- **Authoritative service:** shall-plugins registry/catalog/connection lifecycle/adapters + owner routes + pluginActionBoundary/pluginHealthAdapter/pluginHealthRoute (some unwired)
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-plugins/src/index.js:1-8`; `packages/shall-plugins/src/catalog.js:1-15`; `packages/shall-plugins/src/connection-lifecycle.js:1-15`; `packages/shall-plugins/src/adapters.js:1-15`; `apps/local-runtime/src/pluginActionBoundary.js:1-12`; `apps/local-runtime/src/pluginHealthRoute.js:1-12`; `apps/local-runtime/src/v3-client.js:138-140`
- **API availability:** `GET /api/v1/plugins/catalog|adapters|health`; `GET/POST /api/v1/plugins/*`; `GET/POST /api/v1/plugins/connections/*`; `connections/:provider/{begin,disconnect,default,callback}`
- **Tests (static):** `apps/local-runtime/test/v65-plugin-connection-api.test.js`; `apps/local-runtime/test/v65-provider-callback.test.js`; `apps/local-runtime/test/v7-p106-plugin-health-route-validation.test.js`
- **Actual operational evidence:** Dev DB plugins=0, plugin_versions=0, plugin_events=0; Stable plugins=0; Stable cloud_connections=1 (provider aws, status connected_read_only, created 2026-11-26 legacy evidence). Plugin catalog/adapters endpoints registered in app.js; pluginHealthRoute was marked UNWIRED in its slice file header; W868 canonical says connector hub state 4 partial (registry strong, MCP runtime missing, third-party code execution absent). No live connector is verified as executing here.
- **Known gaps:** no-mcp-runtime, no-third-party-code-execution, no-inbound-webhooks, plugin-health-route-unwired-slice, cloud-connection-legacy-evidence-only
- **Missing integration:** Strong v6.5 plugin/connector slice exists (catalog/registry/OAuth PKCE/Keychain/health) but no MCP runtime, no generic REST/GraphQL connector definition, no inbound webhooks, no manifest signature/integrity; third-party code execution registry-only by design.
- **Required improvements:** Add connector runtime/MCP execution only after sandbox security requirements (canonical cap 12) | Surface connector health, scopes and last sync in Ops | Audit every connector egress/inbound event with policy decision record
- **Dependencies:** OC-27 egress/security; OC-40 sandbox isolation; OC-29 audit
- **Responsible worker:** existing plugin/platform owner + unassigned Wave 4/5 connector worker
- **Acceptance criteria:** Ops connector list shows real connection status and scopes, never assumed healthy | No connector executes third-party code without sandbox + explicit permission model | Every outbound connector call has policy decision + audit
- **Security / authZ boundary:** OAuth PKCE + macOS Keychain vault; local allowlist policy; catalog metadata shared only for signed-in principals; all other plugin routes instance-owner-only (requestAuthGate.js:66-69).
- **Telemetry / freshness:** plugins=0 in both DBs, cloud_connections=1 Stable legacy; no live probe evidence collected by this crosswalk.
- **Reusable UI:** Plugins view VIEW_META plugins; settings connector sections

### OC-34 — Notifications / outbox / proactive delivery

- **Group / classification / priority / wave:** Governance & security · `partial` · P2 · W3 · immediateWave1Candidate=false
- **Canonical ids:** 18, 26
- **Authoritative service:** NotificationCenter (shall-outcomes) + notification routes + pure notificationPolicy + proactiveWebhook/OS notify + offlineOutbox + v7OutboxHttpWiring
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/app.js:4161-4193`; `packages/shall-outcomes/src/index.js:86-100`; `packages/shall-product/src/notificationPolicy.js:1-8`; `packages/shall-product/src/proactiveWebhook.js:1-6`; `packages/shall-product/src/proactiveOsNotify.js:1-6`; `apps/local-runtime/src/app.js:13134-13202`
- **API availability:** `GET /api/v1/notifications`; `POST /api/v1/notifications/:id/read|read-all`; `GET/POST /api/v1/outbox*`; `POST /api/v1/outbox/flush|gate|pause|resume`
- **Tests (static):** `apps/local-runtime/test/v64-native-notifications.test.js`; `apps/local-runtime/test/v64-channel-isolation.test.js`; `apps/local-runtime/test/v65-queue-goals-ui.test.js`
- **Actual operational evidence:** Dev DB notifications=0; Stable notifications=0; shall_offline_outbox=0; proactive_webhook state absent. Live notification-plan candidates 0. NotificationCenter instance at app.js:4161 creates in-app notification list/read routes; proactive OS notify/webhook are owner-triggered/explicit. No notification delivery evidence exists.
- **Known gaps:** no-delivery-receipts, no-push-provider, mission-notification-plan-not-persisted, outbox-empty
- **Missing integration:** In-app notifications exist but there is no unified notification delivery/persistence for Mission Control plan, no push provider, and proactive OS/webhook delivery is explicit/allowlisted only. Outbox has zero rows.
- **Required improvements:** Add Ops notification center with channel policy, dedupe, quiet hours and delivery receipts | Do not claim delivery without provider/OS receipt; keep external webhook allowlisted | Persist notification acknowledgements and suppression reasons
- **Dependencies:** OC-02 notification plan; OC-35 mobile push (not configured); OC-03 approvals
- **Responsible worker:** unassigned Wave 3 notifications worker + w877 UI
- **Acceptance criteria:** Each notification is traceable to source finding/event and delivery state | Unconfigured push/relay shows disabled honestly, no queued phantom sends | Quiet hours/suppression respected from notificationPolicy
- **Security / authZ boundary:** Notifications scoped by project/user; read-state ownership enforced; webhook allowlist explicit; no secret payloads.
- **Telemetry / freshness:** notifications=0, outbox=0 both DBs; plan readOnly candidates=0.
- **Reusable UI:** Notification bell / Action Required; plan preview shell

### OC-35 — Mobile remote control / pairing / relay (same-origin local HTTP slice)

- **Group / classification / priority / wave:** Compute, devices & remote · `partial` · P1 · W4 · immediateWave1Candidate=true
- **Canonical ids:** 28, 9
- **Authoritative service:** pure remoteControl (shall-remote) + durable v7RemoteRuntime + remoteMobile transport + shall-remote private-bind/session signature enforcement
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-remote/src/remoteControl.js:1-20`; `packages/shall-remote/src/remoteControl.js:379-390`; `packages/shall-remote/src/index.js:1-10`; `apps/local-runtime/src/v7RemoteRuntime.js:1-12`; `apps/local-runtime/src/remoteMobile.js:1-16`; `apps/local-runtime/src/remoteMobile.js:125-140`; `apps/local-runtime/src/app.js:7699-7714`; `apps/local-runtime/src/app.js:8320-8345`; `apps/local-runtime/src/app.js:14557-14565`
- **API availability:** `GET /api/v1/remote-control/{status,scopes,pairings,devices,commands,audit,travel-readiness}`; `POST /api/v1/remote-control/pairings|command-inbox|snapshot|sweep`; `GET /api/v1/remote-mobile/{status,session,snapshot,commands,travel-readiness}`; `POST /api/v1/remote-mobile/{pairings,claim,collect,session,events,sync,emergency-stop}`; `GET /remote/ phone page`
- **Tests (static):** `apps/local-runtime/test/v7-mobile-transport.test.js`; `apps/local-runtime/test/v7-remote-wiring.test.js`; `apps/local-runtime/test/v3-remote-relay.test.js`
- **Actual operational evidence:** Live Dev GET /api/v1/remote-mobile/status at 12:01:33Z -> 200 transport {state:'wired_local_loopback_lan_http', phonePage:'/remote/', relay:'not_configured', pushProvider:'not_configured', tls:false, publicInternetExposure:'not_supported_by_this_slice', tailscale:'not_configured', wireguard:'not_configured', offLanVerified:false, ownerCookieAccepted:false}. Dev DB pairing_tokens=0, devices=0, remote_sessions=0; v7.remoteControl.state.v1 workforce_settings row exists (created/updated 2026-12-22T15:40:27Z, journal=[]). Stable legacy pairing_tokens=2 both used/expired Nov 26, devices=3 offline, remote_sessions=0. UI Remote Control view exists (VIEW_META remote).
- **Known gaps:** relay-not-configured, push-not-configured, no-tls-offlan, no-live-pairing-dev
- **Missing integration:** Working paired-device local transport (loopback/LAN HTTP) and pure state machine; relay/push/TLS/off-LAN not configured or out of this slice; no live pairing/session in Dev. Tailscale/WireGuard not configured. Mobile credential path is separate from owner gate; paired mobile credentials not owner cookies.
- **Required improvements:** Surface mobile transport state, active pairings and last verification in Ops honestly (including relay/push disabled) | Keep approval strength required for high-impact commands | Add relay/push only under explicit security design; no public bind
- **Dependencies:** OC-36 authZ; OC-27 egress/security; OC-34 notifications
- **Responsible worker:** existing remote-control owner + unassigned Wave 4 mobile relay worker
- **Acceptance criteria:** Ops shows relay/push/TLS as not configured rather than implying remote access ready | Pairing is single-use, owner-confirmed, revocable; every command audited | No public address binding; private-bind guard preserved
- **Security / authZ boundary:** Private bind only (loopback/LAN/Tailscale CGNAT), Ed25519 device request signatures, 5-min replay window; mobile transport never consults owner cookie; owner routes owner-only.
- **Telemetry / freshness:** v7.remoteControl.state row (journal 0), remote-mobile live status transport block; pairing tokens 0 Dev / 2 expired Stable.
- **Reusable UI:** Remote Control view VIEW_META remote; phone transport panel v3-client.js:31280-31305

### OC-36 — Account / workspace / project isolation & authorization boundaries

- **Group / classification / priority / wave:** Governance & security · `needs-architectural-improvement` · P0 · W0 · immediateWave1Candidate=false
- **Canonical ids:** 30, 33
- **Authoritative service:** PrincipalAuthorizationService (packages/shall-product/src/principalAuthorization.js) + legacy PermissionService + workspace/project routes + central requestAuthGate (default instance-owner fallthrough)
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/principalAuthorization.js:1-16`; `packages/shall-product/src/principalAuthorization.js:289-300`; `apps/local-runtime/src/requestAuthGate.js:32-69`; `apps/local-runtime/src/requestAuthGate.js:121-125`; `apps/local-runtime/src/requestAuthGate.js:1427-1490`; `apps/local-runtime/src/app.js:1218-1222`; `apps/local-runtime/src/app.js:1462`; `apps/local-runtime/src/app.js:1462`
- **API availability:** `GET/POST /api/v1/workspaces|projects|shares`; `GET /api/v1/auth/status|me|sessions`; `GET/POST /api/v1/permissions/*`; `Owner-only fallthrough for most /api/v1/v7/* routes`
- **Tests (static):** `packages/shall-product/test/principalAuthorization.test.js`; `apps/local-runtime/test/v64-isolation-families.test.js`; `apps/local-runtime/test/v7-boundary-sink-coverage.test.js`; `apps/local-runtime/test/v62-explicit-workspace.test.js`
- **Actual operational evidence:** Central gate: requestAuthGate.js:1427-1490 unknown/non-wired routes fall through ONLY for DB instance owner; other signed-in accounts get 403 authz/route-not-wired. Owner-only families include remote-control, help, release provenance, local-ci, swarm admission (lines 81-125). authRouteGateEnabled = authConfigured || authTestMode (app.js:1462); authConfigured false when Google OAuth env not set (app.js:1221). Dev DB shall_accounts=1, shall_account_sessions=20600 rows, workspaces=1, projects=0, organizations=1, users=1, perm grants/events=0; Stable legacy workspaces=2, projects=6, users=1. Live Dev unconfigured-auth calls from loopback at 12:01Z returned 200 as legacy owner fallback.
- **Known gaps:** cross-workspace-ops-authz-missing, owner-only-read-apis-not-global-ops-safe, auth-gate-off-when-oauth-unconfigured, authority-split-legacy-permissions-vs-principal-authz
- **Missing integration:** The Ops need — one authorized cross-workspace/global operational view — has no backend auth design today: most /api/v1/v7/* owner read APIs are instance-owner-only fallthrough and reject non-owner accounts; project/workspace routes are per-resource authorized. There is no ops role/scope model, no cross-workspace query authorization, and the central gate is bypassed entirely when OAuth is unconfigured (legacy single-owner mode).
- **Required improvements:** Design backend authZ contract for Operations Center: ops roles/scopes (viewer/operator/approver/admin) bound to principal, workspace/project memberships; server-side scope derivation only; never trust client-supplied workspace list | Keep existing owner-only routes unchanged; add new Ops read-model endpoints with explicit principal authorization and audit | Define behavior when auth is unconfigured: legacy owner only, clearly labelled single-owner local mode
- **Dependencies:** PrincipalAuthorizationService; OC-03 approvals; OC-01 read model
- **Responsible worker:** Wave 0/1 auth design owner (unassigned backend security/identity worker) — requires architecture sign-off before global Ops endpoints
- **Acceptance criteria:** A named design document defines ops roles, resource scopes, and precedence; no new endpoint before it lands | Non-owner account cannot read another workspace's Ops data; owner legacy behavior preserved | Every Ops read/command authorization decision uses DB-derived principal and is test-covered | Auth-unconfigured mode cannot be reached from non-loopback by default
- **Security / authZ boundary:** Principal always derived from live first-party session rows; caller-supplied principal fields never trusted (principalAuthorization.js:1-16). Central gate default-deny for non-owner; owner-only families explicit.
- **Telemetry / freshness:** shall_account_sessions (20600 rows Dev, note includes historical/test sessions), workspaces=1, projects=0 Dev; no permission events/grants.
- **Reusable UI:** Settings account/security sections; workspace tree; Approvals view

### OC-37 — Help review & release governance gates (G8 advisory boundary)

- **Group / classification / priority / wave:** Governance & security · `externally-blocked` · P0 · W0 · immediateWave1Candidate=true
- **Canonical ids:** 37
- **Authoritative service:** helpRuntime + helpReviewApi human evidence store + manual help-review-promote CLI; helpGate.ready always false
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/helpReviewApi.js:103-117`; `apps/local-runtime/src/helpReviewApi.js:599-630`; `apps/local-runtime/src/app.js:2446-2451`; `apps/local-runtime/src/v3-client.js:18633-18665`; `apps/local-runtime/src/v3-client.js:19021-19060`
- **API availability:** `GET /api/v1/v7/help/review`; `POST /api/v1/v7/help/review/decisions`; `POST /api/v1/v7/help/review/comments`; `GET /api/v1/help?...`
- **Tests (static):** `apps/local-runtime/test/help-review-api.test.js`; `apps/local-runtime/test/w862-help-review-audit-fixes.test.js`; `apps/local-runtime/test/v7-help-independent-review.test.js`
- **Actual operational evidence:** docs/help/review/help-review-state.v1.json read at worktree: reviewers=18, articles=30, decisions=0, comments=0, events=0 => human review 0/18. Live Dev GET /api/v1/v7/help/review?articleId= not probed; repo store is authoritative for review status. helpGate.ready always false; promotion is manual CLI not imported by runtime (W868). Help review UI is wired with decision/comment forms. Cannot be closed by agents: human attestation required.
- **Known gaps:** G8, human-review-0-of-18, help-gate-never-ready, promotion-manual-cli
- **Missing integration:** Human Help review decisions are 0/18 and require named human reviewers; helpGate.ready is always false; CLI promotion manual. Advisory surfaces (Help review, merge-train mission view, budget forecast, Mission Control) must not be counted as enforcement.
- **Required improvements:** Keep advisory state honest; surface 0/18 and blocker in Ops read-only | Add review queue to Operations Center only as evidence, never as auto-approval | Promotion remains explicit human-gated
- **Dependencies:** human reviewers (external); OC-01 read model
- **Responsible worker:** human reviewers (owner) + existing help review UI owner; no agent may self-review
- **Acceptance criteria:** Ops shows Help review 0/18 with the real store counts | No agent action flips helpGate.ready; only human decisions do | Advisory reads are labelled advisory
- **Security / authZ boundary:** Owner-only review API; decisionRequiresHumanFlag true; never mutates Help source.
- **Telemetry / freshness:** docs/help/review/help-review-state.v1.json counters (0 decisions, 0 events); static snapshot.
- **Reusable UI:** Help review UI section v3-client.js:18633-18665,19021-19060

### OC-38 — Release provenance / R01 source-to-build manifest & deployment trust

- **Group / classification / priority / wave:** Governance & security · `externally-blocked` · P0 · W0 · immediateWave1Candidate=false
- **Canonical ids:** 25
- **Authoritative service:** releaseProvenanceAdapter + guarded update/apply/rollback routes + R01 source-to-build manifest evidence (blocked)
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=False · stage=`runtime-wired-not-operational`
- **Source anchors (verified at 8e0ebf6f):** `apps/local-runtime/src/releaseProvenanceAdapter.js:1-20`; `apps/local-runtime/src/releaseRoute.js:1-20`; `apps/local-runtime/src/requestAuthGate.js:106-112`; `docs/implementation/CURRENT_CHECKPOINT.md:5`
- **API availability:** `GET /api/v1/v7/release/provenance`; `GET/POST /api/v1/updates/*`
- **Tests (static):** `apps/local-runtime/test/v10-r01-real-source-manifest.test.js`; `apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js`
- **Actual operational evidence:** R01 manifest at reports/evidence/v10-r01-real-source-manifest-2026-12-23.json (lead snapshot): generatedAt 2026-12-26T11:50:00Z, manifestDigest sha256:8ae75c73..., digestValid=true, valid=false, gateStatus=blocked, releaseReady=false, errors=5, pending=3, signing.mode=unknown, DeveloperId/notarized/verified null, repo.commit 038b566884a3; candidate v10-r01-source-checkout-038b566884a3. Installed builds are staging=true, ad-hoc signed, notarized=false. This crosswalk commit adds docs/tests, so R01 evidence must be refreshed by the round owner before it can validate the new HEAD (R01 test re-hashes tracked tree).
- **Known gaps:** G8, release-ready-false, artifact-missing, signing-unknown, r01-manifest-refresh-needed-after-docs-commit
- **Missing integration:** Source builds cannot produce a real signed artifact in this environment; update signing trust not bundled; no deployment history/release-candidate ledger. R01 remains blocked/releaseReady:false by design.
- **Required improvements:** Keep R01 blocked/releaseReady:false until real signed artifacts exist (owner/release gate) | Do not count docs/audit commits as release evidence | Ops may show release provenance state read-only with blocked reason
- **Dependencies:** external signing/notarization/artifact (externally blocked); founder release gate
- **Responsible worker:** lead/integrator refreshes R01 after merge; release owner for signing/notarization (external)
- **Acceptance criteria:** After this docs commit, lead refreshes R01 manifest at integrated HEAD; test result recorded | Ops/report never claims release-ready while gateStatus=blocked | No secrets or signing material in repo
- **Security / authZ boundary:** Release provenance server-derived, owner-only GET; update routes gated by SHALL_UPDATE_ROOT + updateSigningTrust (not bundled).
- **Telemetry / freshness:** R01 summary fields + installed package-info sourceCommit; observed as installed=lead=8e0ebf6f at 16:00 GST.
- **Reusable UI:** Settings Release Provenance section; not a control surface for Ops write actions

### OC-39 — Independent quality & verification evidence gate (P0 qualification)

- **Group / classification / priority / wave:** Reliability & recovery · `partial` · P0 · W1 · immediateWave1Candidate=true
- **Canonical ids:** 11
- **Authoritative service:** pure evidenceGate + verificationDossier + goalEvidenceGate; lifecycle evidence; verification routes; runtime completion gate not universal
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-product/src/evidenceGate.js:1-12`; `packages/shall-product/src/verificationDossier.js:1-10`; `packages/shall-product/src/goalEvidenceGate.js:1-14`; `apps/local-runtime/src/goalEvidenceGateRoutes.js:1-10`; `apps/local-runtime/src/goalEvidenceGateRoutes.js:40-45`; `apps/local-runtime/src/app.js:11790-11813`
- **API availability:** `GET/POST /api/v1/verification/runs`; `POST /api/v1/verification/runs/:id/findings|complete|cancel`; `GET /api/v1/verification/readiness`; `POST /api/v1/goals/:id/evidence-gate/produce`; `POST /api/v1/goals/:id/dossier/produce`; `POST /api/v1/goals/:id/verify`
- **Tests (static):** `packages/shall-product/test/evidenceGate.test.js`; `packages/shall-product/test/verificationDossier.test.js`; `packages/shall-product/test/goalEvidenceGate.test.js`; `apps/local-runtime/test/imm02-goal-evidence-gate-http.test.js`
- **Actual operational evidence:** Dev DB verification_runs=0, verification_findings=0, goal_verifications=0, goal_evidence=0, goal_accepted_results=0. Stable legacy verification Rows 0 (verification_runs not in stable table list), stage_transitions 37. Live Dev runtime diagnostics 4 checks untested and 0 fail; no live verification run exists. Canonical cap 11 state 3: gate implemented/partially wired; not enforced on goal completion, lifecycle ready/delivery or release; same-actor verification allowed.
- **Known gaps:** evidence-gate-not-enforced-everywhere, same-actor-verification-allowed, no-dossier-producer-ui, no-live-verification-run
- **Missing integration:** Pure gate and dossier exist with routes and goal evidence-gate producer; enforcement is not universal across goal completion/lifecycle/release; dossier has no primary UI producer; verification allows same-actor verification; no operationally verified run in Dev.
- **Required improvements:** Enforce independent evidence gate on Ops-visible completion/ready states | Disallow or flag same-actor verification in Ops | Surface evidence/dossier status per goal/run in Ops read model
- **Dependencies:** OC-06 goal dispatch; OC-07 goals; OC-31 local CI evidence
- **Responsible worker:** existing evidence/verification owner + unassigned Wave 1 enforcement worker
- **Acceptance criteria:** No completion/ready state is shown verified without independent evidence record | Ops displays evidence recency and reviewer independence | A real verification run produces a persistent receipt
- **Security / authZ boundary:** Owner/project-scoped verification routes; server computes gate verdicts; no caller-supplied pass flags.
- **Telemetry / freshness:** verification_runs=0, findings=0, goal_verifications=0 Dev; live diagnostics untested.
- **Reusable UI:** Verify Everything view VIEW_META verify; Goals proof lists; readiness diagnostics

### OC-40 — Secure sandbox & execution isolation (P0 security boundary)

- **Group / classification / priority / wave:** Governance & security · `needs-architectural-improvement` · P0 · W1 · immediateWave1Candidate=false
- **Canonical ids:** 12
- **Authoritative service:** execution policy + LocalCodingAgent allowed-argv/explicit command runner + env allow-list; no OS sandbox primitive
- **Maturity:** pureModule=True · runtimeWired=True · installed=True · operational=True · stage=`operational`
- **Source anchors (verified at 8e0ebf6f):** `packages/shall-execute/src/codingAgent.js:1-10`; `packages/shall-execute/src/codingAgent.js:168-205`; `packages/shall-execute/src/codingAgent.js:389-395`; `packages/shall-execute/src/codingAgent.js:427-430`; `docs/implementation/workstreams/w868-runtime-integration-audit.md:52-60`
- **API availability:** `No sandbox control API; enforcement is in execution path policy/argv guards`
- **Tests (static):** `apps/local-runtime/test/v7-boundary-d1-fix.test.js`; `apps/local-runtime/test/v64-exec-isolation.test.js`; `packages/shall-execute/test/safety-units.test.js`
- **Actual operational evidence:** W868 §4: coding agent tool commands go through validateAllowedArgv (codingAgent.js:168) and runAllowedCommand (:201); LocalCodingAgent constructed at app.js:5103 and agent.run at :5114. No OS sandbox/container isolation in execution path; allowed test runners execute repo code from the checkout. Canonical cap 12 state 5 (architecturally inadequate). No live coding run in Dev DB (prompt_runs=0) so isolation has no operational evidence here.
- **Known gaps:** no-os-sandbox-primitive, argv-guard-not-os-isolation, same-host-repo-code-execution
- **Missing integration:** Execution isolation is policy + argv validation + env allow-list, not an OS sandbox; allowed test runners can execute arbitrary repo code; no sandbox primitive in model/tool execution path.
- **Required improvements:** Add OS-level sandbox (container/seatbelt/landlock equivalent) for tool/command execution and external provider code | Keep argv allowlist and env allowlist as defense in depth; never claim sandbox from argv guard | Record sandbox mode in Ops run evidence
- **Dependencies:** OC-27 policy/security; execution environment (macOS/Linux); founder security gate
- **Responsible worker:** unassigned P0 security/sandbox worker (architecture sign-off required)
- **Acceptance criteria:** A coding/tool command executes inside an enforced OS sandbox with a denied-escape test | Host env and arbitrary repo code cannot reach credentials/secrets beyond allowed scope | Ops run receipt records sandbox mode; absent sandbox shows as risk, not pass
- **Security / authZ boundary:** Security-critical: policy+argv guards today, no OS isolation; owner-only execution; must not weaken existing boundary to make Ops easier.
- **Telemetry / freshness:** No runtime sandbox telemetry; canonical audit only. Dev prompt_runs 0.
- **Reusable UI:** None; verification/readiness diagnostics can display boundary status

---

## 15. Validation record

| Check | Result |
|---|---|
| JSON parses; schema shall.operationsCenterCapabilityCrosswalk.v1 | see audit test + evidence summary |
| capabilities count=40 (>=25) and ids unique | see audit test + evidence summary |
| every required row field present and non-empty | see audit test + evidence summary |
| classification counts, priority counts, wave counts, maturity counts recomputed and equal summary | see audit test + evidence summary |
| canonical capability ids resolve in CAPABILITY_GAP_REGISTER_2026-12-25.json; states/counts untouched | see audit test + evidence summary |
| every sourceLocation file exists at sourceSnapshot 8e0ebf6f and line/range is within file length | see audit test + evidence summary |
| every test file exists at sourceSnapshot 8e0ebf6f | see audit test + evidence summary |
| roadmap waves 0..6 contiguous; every roadmap ocId exists; every capability appears in its proposedWave roadmap (cross-phase rows may also appear in later waves) | see audit test + evidence summary |
| markdown matrix includes every capability id and counts equal JSON | see audit test + evidence summary |
| secret scan and legacy-brand scan on new files; git diff --check clean | see audit test + evidence summary |

**Not executed by this crosswalk:** no existing product test suite run; no full L4; no live model inference; no restore/backup drill performed; no start/stop of product processes by this worker (Dev redeploy at 15:59-16:00 GST observed, not initiated by w875).

**Audit test:** `apps/local-runtime/test/w875-operations-center-crosswalk.test.js` (node:test): validates required fields, counts, canonical ids, every source location and test path exists at snapshot `8e0ebf6f`, markdown matrix consistency. Run output recorded in `reports/evidence/operations-center-crosswalk-r250/`.

**Files added by w875 (only docs/evidence + audit test):**
- `docs/implementation/OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.md`
- `docs/implementation/OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.json`
- `docs/implementation/OPERATIONS_CENTER_CROSSWALK_CHANGELOG_2026-12-26.md`
- `docs/implementation/workstreams/w875-operations-center-crosswalk.md`
- `apps/local-runtime/test/w875-operations-center-crosswalk.test.js`
- `reports/evidence/operations-center-crosswalk-r250/` (summary + live probe summary + validation output)
