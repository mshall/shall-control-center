# Shall Control Center — V7.1–V8.0 Consolidated Requirements Register

Source directive: `Shall_V7.1_to_V8.0_Consolidated_DeepSeek_Prompt.md` — **628 lines read in full** (2026-12-22; embedded V7.0 baseline + V6.5 appendix included). Private input; not copied into public/source bundles. Baseline verified checkout: `b8dd920be7596310c6e925614af8c99c9143a052` on `maturation/safety-foundation-2026-12-21`; last artifact source `1efe84b`.

This register is additive to `V7_REQUIREMENTS_REGISTER.md` (225 rows, unchanged denominators: 22 Live verified, 5 Implemented simulated, 155 Partial, 5 Pending, 2 Blocked, 36 Configuration required). It records the new V7.1–V8.0 requirements and their delta. Status is a baseline; implementation, activation, authorization, verification and release are separate dimensions. Never report test totals or green sweeps as completion.

## Execution stages

| Stage | Mandatory outcome | Baseline state | Exit test |
|---|---|---|---|
| V7.0 closure | Reconcile prior work, protect owner data | Candidate with limitations; 0 qualification days | Baseline reproducible, restore rehearsed, prior gaps retained |
| V7.1 | P0 execution, architecture and safeguards | **Pending** — runtime planning modules exist, real lifecycle not connected | One request plan → independent review → safe integration under enforced policy |
| V7.2 | P1 everyday experience | **Pending** — existing Settings-heavy navigation/UI; staged premium IA not delivered | Owner completes common journeys without diagnostics |
| V7.3 | P1 adaptive routing/project intelligence | **Pending** — deterministic routing/scorecard evidence not yet wired to outcomes | Explained decisions improve verified outcomes on held-out synthetic workload |
| V7.4 | P0 real qualification | **Pending** — fixtures/perf existed; real elapsed windows absent | Recovery/mobile/sustained-work/release-artifact evidence + blockers |
| V8.0 | P2 Game Studio depth, P3 product readiness | **Pending** — existing Godot/web Studio; engine adapters depth not qualified | Engine-specific playable proof and commercial-readiness assessment |

## P0 — system correctness and owner protection

| ID | Priority | Requirement (summary) | Baseline gap / next action | Status | Dependencies | Evidence/owner |
|---|---|---|---|---|---|---|
| P0-01 | P0 | Connect complete lifecycle: goal revision → editable plan → eligible provider → policy/resource reservation → claim → execution → artifact/receipt → independent review → bounded correction → integration queue → merged-state verification → delivery; durable correlation ID, attempt, lease, event seq, deadline, failure remedy; persist intent before provider; no duplicate after retry/restart; preserve Ask/Plan/Execute/Review/Autonomous | w265 first vertical slice merged (fae5184/2e8b6fb): durable run state + owner routes /api/v1/v7/lifecycle, editable plan/revisions, explicit owner Run through existing DurablePromptScheduler, worker lease/attempt admission, independent clean-context review, seeded defect→correction→re-review, evidence checks, stop/revoke/resume preview, restart/idempotency. **Partial**: stops at ready_for_integration draft metadata; no integration queue/merge/delivery; structured evidence only from injected fixture outcome—real LocalCodingAgent/provider workers do not yet emit; no real provider/agent (P0-06). 3 focused tests; full core 2465/2421/0/44. Remaining P0-01 work: real worker evidence adapter, real independent reviewer, integration queue + candidate verification + delivery. | Partial | B1–B4/C1 modules | docs/implementation/workstreams/v7-p001-lifecycle.md; w265 |
| P0-02 | P0 | Modularize incrementally without rewrite; characterization tests, route/event/storage/permission map, module contracts/schema/typed boundaries/dependency checks; extract queue/Goals first, then Mission/routing/teams/identity/remote/settings/integrations/studio; parity+rollback | `app.js` and `v3-client.js` remain large monoliths | Pending | characterization suite | TBD |
| P0-03 | P0 | One policy decision at every execution boundary: user/role/device/workspace/project/action/classification/destination/tool/cost/time/approval at admission and immediately before side effects; UI/API/CLI/plugin/agent/Night Shift/retry/mobile; revoked grant invalidates queued; fail closed | Budget/admission partial; mobile/night/planner boundaries not unified | Pending | P0-01 | TBD |
| P0-04 | P0 | One spending authority across Night Shift/scheduler/retries/reviews/models/media/plugins; parent→session narrowing; transactional max reservations; actual reconciliation; unknown ≠ zero; estimated/measured/included/unpriced displayed | Separate Night Shift session budget vs budgetLedger; paid-cost instrumentation absent | Pending | P0-03 | TBD |
| P0-05 | P0 | Server-side integration queue per target branch: one writer, worktrees, canonical paths, shared resource ownership, ownership tokens, stale writer reject, merge/rebase in disposable workspace, semantic/combined tests exact candidate, requeue on base change, conflict diff/choices | No server integration queue; worker/lead manual merge only | Pending | P0-01, P0-02 | TBD |
| P0-06 | P0 | Real provider/agent evidence tiers: deterministic, runtime fixture, real local tool, live authenticated provider, packaged desktop, physical device, sustained; receipts actual provider/model/account/runtime/revision/redacted action/artifact hash; two real agents, actual handoff/review; no silent stub substitution | Only local loopback IdP and 5 local integrations live; loopback fixtures not external agents | Pending (owner-gated for real accounts) | owner credentials | Evidence ledger |
| P0-07 | P0 | Execution Readiness surface from composer/Mission/onboarding/Night Shift reflecting effective values/evidence for hardware enforcement, global budget, watchdog block, Night Shift executor, managed unload, backup freshness, host/leases/permissions/stop; Enabled/Disabled/Unknown/Degraded/Blocked+remedy; effective installed flags; block unattended when mandatory protections ineffective; contention/low-disk/wake tests | Readiness status APIs partially exist; effective installed runtime not surfaced | Pending | w215/w259 | TBD |
| P0-08 | P0 | Independent evidence + truthful progress: predeclared mandatory criteria→inspectable results; invalidate stale evidence on edit; worker cannot self-review/waive; negative controls; declared vs actual diff; rerun integrated tests; surface skipped/flaky; weight verified only | Existing evidence is mostly worker-authored; no mandatory independent gate | Pending | P0-01 | TBD |
| P0-09 | P0 | Precise pause/drain/cancel/emergency stop separation; persist barrier before claims; revoke future claims; supported cancellation; acknowledgments; reconcile writes; expose still-running remote; never kill unrelated; never show Stopped while unresolved; timeout/crash/restart/mobile loss/repeat clicks; safe resume preview | Emergency stop exists; Night Shift stop marks active without kill and is not global stop | Pending | P0-01 | TBD |
| P0-10 | P0 | Release provenance in About/Diagnostics: installed/running/available/tested versions, commit, channel, artifact hash, DB version, effective flags, signing state; Stable/Dev isolation; pinned Dock actual executable; exact packaged UI smoke; Windows host; safe update/migration/downgrade; never silently replace pinned production | Manifest/checksum evidence exists; exact installed artifact not live smoke; no signed updater | Pending (owner-gated signing/Windows) | w246/w260 | TBD |
| P0-11 | P0 | End-to-end egress/privacy classification from every source through prompt revision, derived summaries, retrieval, attachments, logs, cached outputs, tools, fallback, reviewer handoffs; final outbound enforcement; quarantine unknown; prove synthetic confidential markers cannot leave local scope including retries/telemetry/preview/secondary reviewer; redacted outbound ledger | E2 row4 had classification discrepancy; no final outbound enforcement | Pending | P0-03 | TBD |
| P0-12 | P0 | Real autonomy qualification: rerun ten cases; separate real wall-time windows 30m/2h/8h/24h/7d/14d with checkpoints, sleep/manual interventions/outcomes; implement runner/log/guided start honestly; no fabricated elapsed; safeguards hold is success but task unfinished | Only ~3–6s synthetic/accelerated exercises; **0 real qualification days** | Pending (long elapsed time + owner config) | P0-01 | TBD |

## P1 — everyday operation

| ID | Priority | Requirement (summary) | Baseline gap / next action | Status | Evidence/owner |
|---|---|---|---|---|---|
| P1-01 | P1 | Quiet premium Shall UI inspired by Claude Desktop clarity; task-oriented navigation (Brand, Context, Modes, Quick actions, My Work, Resources, History, Footer); exactly three primary tabs Chat/Code/Game Studio; shared design tokens, typography, spacing, contrast, touch targets, localization/RTL, diagnostics disclosure | Existing Settings-heavy / developer-facing nav; V7 UIs additive; staging redesign not started | Pending | TBD |
| P1-02 | P1 | Chat, Tasks and shortcuts: hide blank welcome with active work, stable composer, compact queue, Edit/Delete/Send now, Model vs Agent explanation, resume/approval deep link, templates/versioning/branching/Universal Search, drafts/restore/streaming/code/tables/attachments/mobile | Existing queue/Goals/branching partial; many missing | Pending | P1-01 |
| P1-03 | P1 | Mission Control promoted out of Settings; decisions/running/verified progress/budget/last action/next outcome; cross-project drill-down/evidence/cost; event updates/reconnect/freshness; dedupe/quiet-hours/escalation/snooze | Existing Settings Mission card and snapshot APIs; not primary surface/event updates | Pending | P1-01 |
| P1-04 | P1 | Auto Team/capability discovery/impact preview: role/agent/model/abilities/entitlement/availability/cost/last check; Add/Change/Replace/Create/Start/Pause/Resume; discovery/catalog with memory fit/rights/version/size/integrity/rollback; connect providerUpdates; interrupted install/smoke recovery; editable plan impact preview | Planning APIs/UI subset; providerUpdates unwired; no real start/pause/resume lifecycle | Pending | P0-01 |
| P1-05 | P1 | Mobile daily companion: Home/Chat/Activity/Approvals/Account + emergency; device-supported reauth/voice/quick decisions/attachments/spend/active host/last sync; queued/received/waiting/executed/uncertain distinctions; scoped low-risk preauthorized remote submissions; verified same-LAN/off-LAN/real phone/sleep/reconnect/revoked/stale; per-platform report | Paired transport + /remote PWA + owner command inbox exist; same-origin HTTP only, no TLS/relay/push/real phone/off-LAN | Partial (fixture+headless only) | TBD |
| P1-06 | P1 | Plugin Health Center: full 40 catalog; Available/Enabled/Connected/Verified/Limited Access/Expired/Configuration Required/Unavailable; account/scopes/last success/latest redacted failure/guided repair; priority waves GitHub/AWS/Huawei/Git/Ollama/Docker/Playwright/SQLite, then Drive/Gmail/Calendar/Jira/GitLab/Figma/K8s/Grafana/Sentry, Azure/GCP/Notion/Slack, then remaining; real scoped action per integration | 5/40 live verified (local adapters); 35 config-required; no live vendor credentials | Pending/owner-gated | TBD |
| P1-07 | P1 | Adaptive routing and performance scorecards: success by task/difficulty/model version/independent acceptance/retries/latency/user acceptance/regressions/total cost per verified outcome incl failures; sample/freshness/missing/confidence; privacy/min quality; held-out synthetic A/B vs existing, observation mode, explanation/override/rollback | Deterministic routing reasons exist; no measured outcome feedback/held-out experiment | Pending | P0-01, P0-06 |
| P1-08 | P1 | Replay/onboarding/project intelligence: read-only timeline replay from redacted events/artifact hashes/receipts, no tool invocation; guided workspace setup authorized folder/stack/boundaries/deps/tests/missing capabilities/proposed team; project health; versioned correctable dependency graph from manifests/contracts/schemas/docs with confidence/last validation/downstream breaking changes/synthetic identity change; restricted project undiscoverable; Context Quality Monitor stale/contradictory/expired/missing/duplicated/token impact/retrieved scope and corrections | Existing godot/context graph modules partial; no universal replay or context quality monitor | Pending | TBD |

## P2 — Game Studio depth

| ID | Priority | Requirement (summary) | Baseline gap | Status | Evidence |
|---|---|---|---|---|---|
| P2-01 | P2 | Art direction/consistent original characters: versioned style guide, reference sheets, proportions/materials/reviewable variants | Not delivered | Pending | TBD |
| P2-02 | P2 | Asset dependency graph: source/license/editable master/rights/variants/scene refs/binary ownership/safe regeneration preview | Not delivered | Pending | TBD |
| P2-03 | P2 | Animation review: rig integrity/foot sliding/clipping/root motion/timing/continuity; comparable previews + human creative approval | Not delivered | Pending | TBD |
| P2-04 | P2 | Automated gameplay/balance simulations: deterministic seeds/progression/controls/save recovery/difficulty/economy/regression; separate simulation findings from player feedback | Not delivered | Pending | TBD |
| P2-05 | P2 | Device performance profiles: low-end Android + representative iPhone memory/thermal/battery/frame-time/loading budgets; record device/simulator truthfully | Not delivered | Pending (device) | TBD |
| P2-06 | P2 | Reproducible builds/toolchain/release signing boundaries/quality gates/rollback/store-readiness evidence; reuse Lantern Meadows; test Unity/Unreal/Godot independently; web wrappers/simulators cannot certify native parity | Godot selftest only; no Unity/Unreal/native engine parity | Pending (engines/devices) | TBD |
| P2-07 | P2 | One original playable vertical slice with polished interaction loop, approved visual direction, player experience review, reproducible build | Not delivered | Pending | TBD |

## P3 — independent product readiness

| ID | Priority | Requirement (summary) | Baseline gap | Status | Evidence |
|---|---|---|---|---|---|
| P3-01 | P3 | Gap matrix for Personal/Pro/Teams/Enterprise/Game Studio editions: org isolation, roles, licensing, entitlement, accessibility, onboarding, trusted distribution, update signatures, docs, privacy, support, diagnostics, portability, maintenance cost; implement reusable foundations within today's scope; no paid infra/paywalls/commercial launch without owner decision | Not delivered | Pending | TBD |

## Final qualification decisions

| Decision | Minimum proof | Baseline |
|---|---|---|
| Personal supervised pilot | Installed Mac launch, correct identity, working queue, owner-priority tools for selected tasks, rollback, clear disabled capabilities | Not qualified at tip; installed apps rebuilt from `1efe84b`/`b8dd920` code, exact artifacts only check-config |
| Supervised multi-project work | Real execution/review, conflict handling, isolation, targeted integrations, combined tests | Partial: deterministic/models/fixtures; real external agents absent |
| Unattended operation | All applicable P0 protections effective, real overnight evidence, stop/recovery, no unresolved critical side effects | Blocked/Pending: 14-day evidence absent; protections opt-in/default off |
| Full release | All mandatory requirements adjudicated, actual 14-day evidence, qualified platforms/integrations, no critical/high release failures | Blocked/Pending |

## Cross-cutting immediate next work

1. **P0-01 first vertical slice** — authorized Run from goal revision through existing scheduler to execution, artifacts/receipt, independent review, bounded correction and integration queue placeholder; use disposable synthetic repo and actual worker identities. Must not duplicate scheduler or count planning records as execution.
2. **P0-08/P0-03/P0-04/P0-09/P0-11** as required guardrails around that run.
3. P1-01/P1-03/P1-02 premium surface after execution foundation; avoid repetitive documentation-only rounds.

## Honest baseline notes

- V7.0 register remains 225 rows; counts above are the V7.1–V8.0 delta, not a replacement or averaged completion score.
- Last opt-in sweep at `1efe84b`: 42 gates + probe, 90 tests; one `settings-ux` timing retry (3 fresh reruns pass); default `npm test` 2472/2428/0/44; core suite 2459/2415/0/44. These are not P0-01 evidence.
- Live plugins remain **5/40**; qualification elapsed **0 days**. External credentials, native CUA/Dock/notification/screen-reader, Developer ID/notarization, Windows host, physical phone/TLS/off-LAN remain owner-gated.

*Register created 2026-12-22 on owner directive; update per completed item with exact diff, evidence path, tested build and remaining risk.*
