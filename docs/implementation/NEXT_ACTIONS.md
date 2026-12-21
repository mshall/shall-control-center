# Next Actions

## 2026-12-21 — V5.0 adaptive experience slice

Delivered: Simple default / Professional / Command Center mode selector with state preservation; Command Center exposes V4 Objectives, Verify Everything and Traceability views; browser audit and screenshots.

Next V5 waves (see `V5_ADDENDUM_TRACEABILITY.md` for full gap list):
1. V5 visual QA across dark/warm/midnight/system/high-contrast, density modes, Arabic RTL, 8 viewport sizes, keyboard and accessibility.
2. Mission lifecycle + replanning/history over objectives; Proactive Intelligence scanner/response policies; Engineering Reality maturity matrix; Prompt Autopilot.
3. Computer Use/live preview/visual annotation; Variants; Smart Spec Builder; Context Graph; handoff package; Night Shift; automatic failover cutover.
4. Model evolution/benchmarks, startup templates, Challenger, Product Intelligence, Design Studio, synthetic personas, cost-per-outcome, personal memory, commercial-edition architecture.
5. Real-world 14-day qualification tracker and actual device/provider evidence; never substitute synthetic time for qualification.

### Proactive Intelligence update (CP-038)

Implemented scan-triggered deduplicated findings, evidence, actions and policy metadata + Proactive UI + migration 0018 (508 tests, 507 pass, 1 skip). Next: scheduled scanner, incident grouping/correlation, notification delivery, create-backlog/auto-remediation within approved policy (explicitly gated), owner assignment, tests for false positives/when conditions disappear, and dark/mobile/Arabic visual QA.

### Missions lifecycle update (CP-039)

Implemented migration 0019 extending objectives in place; validated 13-status lifecycle, evidence/reason gates, immutable append-only history with SQLite triggers, replan before/after history, project-scoped HTTP and Command Center Missions UI (513 tests, 512 pass, 1 skip; browser audit and screenshot). Next: automatic decomposition/planning/agent assignment within bounded autonomy, resource-limit enforcement, scheduled monitoring/forecasting, automatic replanning from confirmed outcomes, mission↔prompt links, and dark/mobile/Arabic QA.

### Engineering Reality Engine update (CP-040)

Implemented migration 0020, evidence-based capability state across 7 dimensions, TTL/revision/environment staleness, requirement blockers, claim vs verified state, SHOW ME PROOF, incident override, boolean readiness, HTTP and Command Center Reality UI (518 tests, 517 pass, 1 skip; browser audit and screenshot). Next: automated evidence collection from test/browser/runtime runs, background freshness watcher tied to git/environment changes, capability↔requirement links in UI, proof redaction policy, and dark/mobile/Arabic QA.

### Prompt Autopilot update (CP-041)

Implemented migration 0021, gap analysis over canonical prompts/criteria/requirements, exact gap typing/severity/evidence, bounded config with $0 spend rejection, evidence-gated corrected/verified transitions, stop/plan-only output, HTTP and Command Center Autopilot UI (521 tests, 520 pass, 1 skip; browser audit and screenshot). Next: approved corrective-prompt creation and agent assignment, enforced cycle/time/improvement limits, source diffs/regression detection, automatic re-analysis and independent verification, and dark/mobile/Arabic QA.

### Session Handoff update (CP-042)

Implemented migration 0022, versioned SHA-256 context packages, explicit exclusions/permissions note/$0 budget, claim/assertOwner/revoke/verify/events, separate `/api/v1/context-handoffs` namespace, Command Center Handoff UI (524 tests, 523 pass, 1 skip; V3 handoff route coexistence tested; browser audit and screenshot). Next: actual cross-provider execution/resume, executor ownership enforcement, conversation summary/decisions linkage, automatic secret redaction checks, handoff history UI.

### Personal Memory update (CP-043)

Implemented migration 0023, scoped memory entries/versions, explicit/inferred approval rules, expiry/pinning/soft delete, project resolution isolation, HTTP and Memory UI (527 tests, 526 pass, 1 skip; browser audit and screenshot). Next: wire approved scoped memory into agent/provider context assembly, add semantic search/conflict workflow, workspace/organization/role/agent inheritance rules, redaction enforcement and dark/mobile/Arabic QA.

### Smart Spec Builder update (CP-044)

Implemented migration 0024, 26 sections, six requirement classifications, review workflow, owner-only approval gate, immutable versions, mission conversion restricted to owner_requested scope + exclusions, HTTP and Spec Builder UI (530 tests, 529 pass, 1 skip; browser audit and screenshot). Next: AI-assisted draft/classification with explicit provenance, export, collaborative comments, derived dependency UI field, prompt/backlog conversion and dark/mobile/Arabic QA.

### Context Graph update (CP-045)

Implemented migration 0025, on-demand project indexing from canonical records, observed/inferred provenance/evidence, explicit links, stale flags, impact BFS and literal search, HTTP and Context Graph UI (533 tests, 532 pass, 1 skip; browser audit and screenshot). Next: event-driven incremental indexing, interactive visual canvas/filters, semantic query interpretation, conversation/memory/handoff/plugin nodes, saved views and dark/mobile/Arabic QA.

### Challenger update (CP-046)

Implemented migration 0026, 14 structured critique types, fact classes/evidence/confidence, independent-reviewer identity gate, owner decision with conditions, immutable decided reviews, HTTP and Challenger UI (536 tests, 535 pass, 1 skip; browser audit and screenshot). Next: real model-generated independent assessments, AI Council integration, automatic ADR capture, validation experiment execution, disagreement synthesis and dark/mobile/Arabic QA.

### Memory context injection update (CP-047)

Injected approved scoped memory (`resolve(projectId)`) into local conversational system messages and local coding-agent task context; original prompt/traceability preserved; memory step count recorded; integration test proves project+global apply and personal/other-project leak is excluded (537 tests, 536 pass, 1 skip). Next: provider-CLI context delivery within authorized policy, plugin/MCP redaction, semantic search/conflict workflow/inheritance and usage audit UI.

### Startup Templates update (CP-048)

Implemented migration 0027, five built-in generic templates, custom version/duplicate/export/import, side-effect-free preview, instantiate project + DRAFT spec with non-owner suggestions, HTTP and Templates UI (540 tests, 539 pass, 1 skip; browser audit and screenshot). Next: guided custom template editor, generated docs/CI/repo templates under explicit approval, backlog seed conversion, workforce assignment, share/import review and dark/mobile/Arabic QA.

### Model Evolution update (CP-049)

Implemented migration 0028, gate/measurement/evaluation rules, manual per-category champion promotion with rollback and append-only events, HTTP and Model Evolution UI (543 tests, 542 pass, 1 skip; browser audit and screenshot). Next: wire recorded champions into routing policy with explicit config/feature flag, build isolated benchmark execution and evidence ingestion, automatic source/license checks, update discovery and dark/mobile/Arabic QA.

### Operational Trust update (CP-050)

Implemented live Diagnose Shall checks/repair suggestions, project-scoped endpoint and Settings/palette UI (546 tests, 545 pass, 1 skip; browser audit and screenshot; no migration). Next: explicit safe repair actions with authorization (backup trigger, recovery), provider/remote/plugin health, diagnostics history/timeline, memory pressure and dark/mobile/Arabic QA.

### Variants update (CP-051)

Implemented migration 0029, variant groups, candidate metadata/worktree linkage, 12-metric measurements, side-by-side comparison, reason-required selection/rejection, append-only decisions, HTTP and Variants UI (549 tests, 548 pass, 1 skip; browser audit and screenshot). Next: create isolated worktrees/branches/previews per variant, side-by-side visual rendering, adoption/merge conflict workflow, component merging, execute/compare browser evidence and dark/mobile/Arabic QA.

### Synthetic Personas & Journey Testing update (CP-052)

Implemented migration 0030, persona config, planned journey runs, evidence-bearing synthetic results, synthetic-only labels, summary denominators and Synthetic Journeys UI (552 tests, 551 pass, 1 skip; browser audit and screenshot). Next: connect authorized browser/computer-use runner to execute journeys in isolated test profiles, capture verified evidence automatically, generate corrective backlog per policy, and dark/mobile/Arabic QA.

### Outcome Economics update (CP-053)

Implemented migration 0031, evidence-bearing verified outcomes, classed usage facts, class-separated cost analytics, paid-cost-per-outcome basis and Outcome Economics UI (555 tests, 554 pass, 1 skip; browser audit and screenshot). Next: automatic token/invoice ingestion within approved policy, outcome type joins (defect/PR/journey), rework/first-pass/handoff efficiency metrics, time-period comparisons and dark/mobile/Arabic QA.

### Product Intelligence update (CP-054)

Implemented migration 0032, source-bound observations with review state, opportunity backlog with owner decisions, landscape/summary disclaimers, HTTP and Product Intelligence UI (558 tests, 557 pass, 1 skip; browser audit and screenshot). Next: approved research connectors with currentness/reliability checks, historical diff tracking, opportunity-to-backlog flow and dark/mobile/Arabic QA.

### Design Studio update (CP-055)

Implemented migration 0033, design systems/tokens/components/annotations, explicit review checklist, approval/export and Design Studio UI (560 tests, 559 pass, 1 skip; browser audit and screenshot). Next: live preview/screenshot annotation tools, visual comparisons/regressions, design-to-code application, component reuse suggestions, design-tool integrations and dark/mobile/Arabic QA.

### Managed Preview update (CP-056)

Implemented migration 0034, scoped preview sessions, owner takeover/instruction/handover, pause/resume/end/revoke, append-only control events, agent-operation assertion, HTTP and Managed Previews UI (563 tests, 562 pass, 1 skip; browser audit and screenshot). Next: actual browser/desktop preview streaming, screenshot capture/visual validation, real manual takeover, UI automation/computer use, mobile emulator and controlled annotation capture.

### Compute Network update (CP-057)

Implemented migration 0035, owner-scoped worker nodes with capability metadata, heartbeats, expiring leases, worker-owned renew/release, expiry recovery, HTTP and Compute Network UI (566 tests, 565 pass, 1 skip; browser audit and screenshot). Next: secure worker enrollment/auth, node installation/discovery, repository/artifact transfer, task execution and automatic scheduling; commercial edition readiness; full V5 QA.

### Commercial Readiness update (CP-058)

Implemented migration 0036, edition templates/tenant editions, plan assignment, feature overrides/expiry/clear, entitlement checks, append-only events, HTTP and Commercial Readiness UI (569 tests, 568 pass, 1 skip; browser audit and screenshot). Next: explicit gating where product policy requires it, seat/member enforcement, license activation, billing/invoicing integration and full V5 acceptance/visual QA.

### Cross-view QA update (CP-059)

Audited all 33 views in Command light/dark desktop and dark mobile 390×844, plus Simple/Professional visible nav modes; fixed 4px Plugins view overflow at 390px with overflow-wrap. 569 tests (568 pass, 1 skip), QA evidence and `V5_QA_REPORT.md` added. Next: populated-data end-to-end acceptance, Arabic/RTL localisation, accessibility/contrast/keyboard audit, touch/tablet/cross-browser QA and closing the real Computer Use/worker execution/payment gaps.

### Register/roadmap reconciliation (CP-060)

Updated the unified traceability index and legacy register headers to current V5 partial-foundations status; added `V5_ROADMAP.md` with capability map, evidence links, remaining gaps and phases V5.1–V5.3. Next: populate representative data for all-module acceptance, accessibility/RTL work and separate security/feasibility gates for real computer use, worker execution and payments.

### Accessibility QA update (CP-061)

axe-core audit across all 33 views in light desktop, dark desktop and dark mobile 390×844 (99 view-states). Fixed 87 serious nodes (brand/palette accessible-name mismatch, conversation list focusability) in `v3-shell.js`; re-audit zero violations. Evidence + `V5_QA_REPORT.md` updated. Next: populated-data axe audit including open modals/palettes, manual keyboard/screen-reader checks and Arabic/RTL localization.

### Open-modal accessibility QA update (CP-062)

axe-core audit of 20 open V5 modal forms (seeded synthetic data where needed): zero violations. Evidence `v5-qa-axe-modals-2026-12-21.json`. Next: validation-error/toast/dropdown states, manual keyboard focus-trap/screen-reader checks, populated data acceptance and Arabic/RTL localization.

### Modal keyboard update (CP-063)

Added Tab focus trap in modal container; Playwright verified wrap both directions, full cycle containment and Escape focus return on Record verified outcome modal (569 tests, 568 pass, 1 skip). Next: keyboard sweep across all modals/palette, screen-reader and validation error announcement checks, Arabic/RTL, populated acceptance.

### All-modal keyboard sweep update (CP-064)

Playwright focus-trap sweep over all 20 V5 modals: 20/20 pass (focus inside, both-direction wrap, Escape return to trigger), zero page errors. Evidence `v5-qa-modal-keyboard-all-2026-12-21.json`. Next: palette focus trap, screen-reader/announcements, validation error states, populated acceptance, Arabic/RTL.

### Command palette keyboard update (CP-065)

Added palette Tab containment, background inert/aria-hidden, focus return and modal-open Cmd+K guard; Playwright pass (19 focusables, wrap both directions, Escape restore, page errors 0). Evidence `v5-qa-palette-keyboard-2026-12-21.json`. Next: screen-reader/typeahead announcements, validation error states, populated acceptance, Arabic/RTL and remaining real-integration gaps.

### Palette typeahead update (CP-066)

Added aria-activedescendant/id on active command, aria-controls/autocomplete, sr-only polite result-count live region and toast live attributes; Playwright pass for arrow/filter/empty status and validation toast; re-ran axe zero violations. Next: real screen-reader runtime check, populated acceptance, Arabic/RTL and remaining integration gaps.

### Execution window close (CP-067)

Goal remains **active** at 30/30 rounds. Final state verified: clean branch, 569 tests (568 pass, 1 skip), live root 200, migration 36 integrity ok. Continue from `V5_ROADMAP.md`: V5.1 populated acceptance/manual a11y/RTL/touch/cross-browser, V5.2 real computer-use + worker execution, V5.3 payment/license/gating. No capability listed there as remaining is claimed complete.

### Goal resumed; populated QA update (CP-068)

User raised goal to 500 rounds; round 31 seeded a synthetic project across V5 modules and audited all 33 Command views with axe + layout: after fixing missing aria-labels on mission/spec transition selects, 0 violations/errors/overflow. Eight populated screenshots + evidence added. Next: populated dark/mobile + validation/error states, V4 objective/verify/traceability populated, actual screen-reader, Arabic/RTL, then real integration phases.

### Router champion integration (CP-069)

Router now consumes promoted model champions: live-eligible champion preferred in main decide(), +0.05 boost in role routing after mandatory gates; task category inferred from work-item kind or explicit validated taskCategory; missing champion falls back honestly; route audit records champion metadata. Added 5 tests (574 total, 573 pass, 1 skip). Next: optional UI category selector, richer champion provenance display, real benchmark verification before promotion, plus remaining V5.1/V5.2/V5.3 work.

### Populated dark/mobile QA update (CP-070)

Seeded V5 data audit in dark desktop + dark mobile across 33 views. Fixed Context Graph mobile overflow (card min-width/overflow-wrap) and Traceability scroll-table keyboard focus (`role=region`, label, tabindex). Re-run zero errors/overflow/axe violations; four mobile screenshots + evidence. Next: validation/error states, V4 objectives/verify/traceability populated, screen-reader, Arabic/RTL, tablet/cross-browser.

### Validation-state accessibility QA (CP-071)

Submitted 20 open V5 modals with empty/default values: 18 showed validation toasts while staying open; 2 valid-default configuration modals succeeded. All 20 states had zero axe WCAG 2A/AA violations and polite/atomic status toasts with concrete messages. Evidence `v5-qa-validation-2026-12-21.json`. Next: partial-format/network failure states, V4 populated acceptance, screen-reader, Arabic/RTL, tablet/cross-browser.

### Populated V4 governance views audit (CP-072)

Seeded requirements/objective/milestone/verification/finding/action/approval via V4 APIs; audited Objectives, Verify Everything, Traceability and Actions in light desktop, dark desktop and dark mobile (12 view-states): zero errors/overflow/axe violations. Evidence `v5-qa-v4-populated-2026-12-21.json` + four screenshots. Next: interactive V4 flows, screen-reader, Arabic/RTL, tablet/cross-browser and remaining real-integration/commercial phases.

### Arabic/RTL localisation foundation (CP-073)

Added locale preference + Language & direction settings card, lang/dir switching, Arabic nav labels and all 33 view headings/descriptions, shell labels/placeholder, RTL CSS; Playwright verified switch/reload/all Arabic views/mobile/back to English; English axe re-audit zero. Next: localise detailed forms/buttons/validation/data labels, native Arabic review, Arabic typography and RTL rich-content/table audit, screen-reader test.

### Preview screenshot capture (CP-074)

Implemented migration 0037 + owner-triggered Chrome headless screenshot capture for authorized-domain active browser preview sessions; PNGs stored under runtime data/previews, capture metadata API/UI with project-scoped file serving; Playwright real capture at 1280×900 and unauthorized host rejection. Next: live streaming/automation, screenshot interpretation and annotation capture, desktop/mobile emulator capture, capture retention/cleanup policy.

### Preview annotation update (CP-075)

Implemented migration 0038 + capture annotations (comment, optional x/y percentages, severity, open/resolved), API and UI Annotate…/Resolve/list. Playwright verified create/display/resolve + invalid coordinates 400. Next: visual marker overlay/markup, edit/delete, conversion to findings/backlog with owner decision, screenshot interpretation/AI annotation, live streaming/automation and retention policy.

### Preview marker overlay update (CP-076)

Non-destructive numbered/focusable annotation markers on capture images at percentage coordinates; resolved styling; Playwright measured 40.0%/60.0% and verified labels/resolved state. Next: marker-to-list selection, visual regions/multi-point markup, edit/delete, conversion to findings/backlog, screenshot interpretation, live streaming/automation.

### Preview annotation action update (CP-077)

Open preview annotations can be explicitly converted into Action Required review items (`POST …/previews/annotations/:id/action`, UI Create action…); action includes capture URL, severity, coordinates, comment and fix/dismiss options; duplicates/resolved rejected. Next: action resolution from Previews, bulk conversion, unlink, auto-assignment policy, edit/delete annotations and AI interpretation.

### Multi-viewport preview capture update (CP-078)

Capture modal now offers desktop/mobile/tablet presets + custom bounded dimensions and same-host runtime URL default with port; real Chrome QA captured desktop 1280×900 and mobile 390×844 with two UI images. Next: live responsive preview, touch/DPR emulation, tablet/cross-browser capture, mobile emulator, interaction/annotation overlays on captures.

### Preview annotation edit/delete update (CP-079)

Unlinked annotations now Edit… (prefilled modal) and Delete… with confirmation; linked annotations reject edits/deletes 400. Playwright verified prefill/update/delete and linked immutability. Next: edit history/undo/restore, bulk operations, linked-annotation workflow, annotation regions, screenshot interpretation and live preview/automation.

### Preview browser actions update (CP-080)

Added controlled CDP navigate and single CSS-selector click for isolated Chrome headless preview profiles with authorized-domain checks, final-URL recheck, actions audit, currentUrl and UI controls. Real browser QA passed navigate → click → settings. Next: multi-step scripted actions, typing/form fill, network-level domain interception, element highlight/visual feedback, live stream/agent-initiated computer use, desktop/emulator actions.

### Preview script runs update (CP-081)

Added bounded 1–12 step JSON preview scripts (navigate/click/fill/wait) in one isolated Chrome profile, API/UI Run steps modal, completed/failed run audit + currentUrl. Real QA filled a local form and clicked Submit → Hello Shall; invalid host/no-element errors handled 400 and failed run recorded. Next: loops/conditions, network-level interception, uploads/hover/drag/shortcuts, scheduled/agent-initiated runs and live streaming.

### Preview network guard update (CP-082)

CDP Fetch guard now blocks preview HTTP(S) requests to hosts outside authorized domains during navigate/click and script runs; runners start at about:blank before enabling the guard; final URL still checked. Real QA: cross-host localhost fetch shown blocked (control 200). Next: toggle/allowlist per request, blocked-request audit UI, WebSocket/non-HTTP policy, loops/conditions and scheduled/agent runs.

### Preview blocked-request audit update (CP-083)

Blocked URLs (up to 50) now retained in preview action/script run views and shown as `blocked N` in history; QA confirmed blocked array + UI. Next: filterable network log with request metadata, per-request allowlist decisions, WebSocket/non-HTTP policy, loops/conditions and scheduled runs.

### Proactive scheduler update (CP-084)

In-process background scans run on `SHALL_PROACTIVE_SCAN_MS` (default 300000ms) with persisted completed/failed run audit, `/intelligence/scan/status` and Proactive UI status line. Real 1s-interval runtime QA passed. Next: OS/service daemon, UI schedule/pause, serializing manual + background scans, notification delivery, backlog/remediation policies.

### Proactive schedule controls update (CP-085)

Persisted schedule controls (enabled/interval) with Pause/Resume background and Interval… prompt, API schedule route; manual scan now recorded/serialized via scheduler with projectId. Real browser QA verified pause/no new runs, resume, 2s interval and manual audit; backup fixture updated. Next: OS daemon/cron/timezone, per-project schedules, notification/backlog/remediation, dedicated scan-run history UI.

### Proactive history UI update (CP-086)

Proactive view shows expandable Scan run history (latest 20 retained runs) with timestamp, trigger, project, status and counts; browser QA verified manual/project and scheduled rows after pause/resume/interval/manual flow. Next: history filters/export, OS daemon/cron/timezone/per-project schedules, notifications/backlog/remediation.

### Proactive finding action update (CP-087)

Active project-scoped findings can now be explicitly converted into an Action Required review item (evidence/impacts/options); linked state shown; duplicate/inactive/unscoped rejected. QA verified real browser conversion. Next: policy-driven creation with explicit owner approval, show linked action status, unlink/bulk conversion, notifications and backlog work-item integration.

### Proactive linked-action status update (CP-088)

Finding views now include linked actionItem status/title/resolution; Proactive shows `action open`/`action resolved` badge and Resolve action… (note prompt) for open linked items. Browser QA verified resolve flow and API status. Next: reject/defer/reopen from Proactive, unlink/bulk, auto-resolve policy, notifications/backlog.

### Proactive linked-action decision modal update (CP-089)

Resolve action… now opens a decision modal (resolved/rejected/deferred + required note), and non-open linked actions offer Reopen action via existing action-item endpoint. Browser QA verified deferred→reopen→resolved flow. Next: expired status, unlink/bulk, auto-resolve linkage, notifications/backlog integration.

### Proactive expired decision + auto-resolve update (CP-090)

Decision modal now includes expired; scan auto-resolve closes linked open actions with proactive_scan resolution note. Browser QA verified expired→reopen→clear condition→No active findings and linked action resolved by proactive_scan. Next: sync manual finding resolve/dismiss to linked actions, unlink/bulk, notifications/backlog.

### Arabic/RTL Proactive localisation update (CP-091)

Proactive view and linked-action decision modal now localise core labels/buttons/statuses/history/empty state into Arabic; verified RTL light desktop with real finding/action/modal flow and zero overflow/errors. Next: localise remaining views/forms/confirm prompts, policy/category names, stored finding content; native review and Arabic formatting.

### Compute worker token auth update (CP-092)

Node registration issues one-time hashed bearer worker tokens; heartbeat/acquire/renew/release enforce x-compute-worker-token, owner rotation invalidates old token, UI stores per-node token and offers rotate modal. Browser/API QA passed. Next: enrollment approval/expiry, cryptographic signing/OS keychain, install/LAN discovery/repo transfer/task execution/scheduling.

---

## 2026-12-21 — V4.0 addendum (in progress)

Completed slice: `/` now serves the conversation workspace with `/classic` compatibility; Unified Inbox; prompt requirement traceability API; strategic objectives/milestones; independent verification runs/findings + boolean readiness; migration 0017; 504 tests (503 pass + 1 skipped).

Next waves (full status: `V4_ADDENDUM_TRACEABILITY.md`):
1. V3 views for Traceability matrix, Objectives and Verification readiness; capture light/dark/mobile screenshots and axe checks.
2. Wire independent verification into real QA runner / corrective prompt loop; automatic finding ingestion from tests and synthetic fault injection.
3. Autonomous CTO: requirement discovery + decomposition + agent assignment + objective progress monitoring, without inventing business requirements or scope.
4. Night Shift: window config, pre-flight, resource/spend gates, morning briefing, controlled time simulation; stay on the one queue/scheduler.
5. Automatic failover cutover with verified checkpoint continuation; token economy/accounting without fabricated savings.
6. Digital Twin, AI Council, Time Machine checkpoints/restore previews, voice input, continuous learning, marketplace/business plugin modules.
7. Full V4 scenarios A–M, large-scale performance, real-device/away-from-home tests, `V4_ADDENDUM_TRACEABILITY` updates and GitHub push.

---

## 2026-12-21 — V3.0 addendum execution (in progress)

Delivered slice: local-disk repository; one authoritative runtime behind authenticated remote relay; browser pairing + profiles + sessions; migration 0014; product services/APIs for conversations, named backlogs, evidence-based progress, action center, prompt revisions; schedule/dependency-aware scheduler; V3 premium workspace at `/v3` with Backlog, Progress, Action Required, remote pairing/QR, palette, mobile bottom nav, rich rendering and theme.

Next implementation waves (full register: `V3_ADDENDUM_TRACEABILITY.md`):
1. Plugin ecosystem: versioned manifest/registry, permission review, install/configure/enable/disable/update/rollback/uninstall, controlled execution isolation; Plugin Studio (visual/code/AI); plugin marketplace and UI tabs. Do not fake sandbox isolation.
2. Artifacts: versioned artifact records/API/UI with previews, downloads, compare/restore and isolated interactive rendering.
3. Complete backlog/conversation management: drag reorder, duplicate/split/merge/convert, branch/duplicate/folders, saved filters, timeline/calendar views, dependency editing and overlap analysis.
4. Remote: physical-device and separate-network test, guided NetBird/Tailscale eligibility/check, push, passkey/biometric reauth, rate limiting, SSE/event replay/idempotent commands/offline outbox with state revalidation, host keep-awake option.
5. Desktop packaging: evaluate Tauri/native wrapper sharing the same UI/APIs; menu-bar status, multiple windows, deep links, launch-at-login, native notifications, graceful background-task shutdown.
6. Notifications/automations/briefings: recurring schedule engine over the same queue, triggers, quiet hours/dedupe/push preferences, factual daily/weekly owner brief with record links.
7. Full acceptance tests 01–25, synthetic 10k prompt/50k event scale, real screenshots across desktop/mobile/dark/RTL; record real-device/external blockers honestly.

---

## 2026-12-21 — after 20-worker swarm integration (474/474 tests)

Completed since the previous list: legacy project-scope gaps closed; worktree lifecycle/API/UI; migration tests; backup core hardening + encrypted attachments; visual/a11y audits + fixes; resource telemetry/scheduler; ops CLI; custom adapters; knowledge governance; handoff export/replace; rich render core + assistant wiring; live local AI verification; privacy scanner.

Remaining high-priority work (not silently skipped):
1. **Automatic failover cutover**: wire `failoverRouting` into prompt/provider dispatch with persisted failure state, single-probe lock, checkpoint handoff, owner notification; keep unknown health fail-closed until real evidence is available. Current module returns plans only.
2. **Cezar decision**: resolve vendor port mismatch 4321/5467 and decide whether Cezar HTTP is authoritative executor/handoff; never write runs.json directly; current probe is read-only `available:false`.
3. **UI surfacing**: knowledge governance controls (pin/delete/restore/search/versions/retention), runtime load/unload/remove controls, handoff summary, execution resource status, custom adapter config errors/help.
4. **Full visual/a11y/performance acceptance**: repeat axe/keyboard matrix after fixes across all views/themes/breakpoints; verify rich tables/diffs/RTL long content; streaming resume and large-history virtualization; Mermaid/math actual renderers; table interactions/exports.
5. **Release/licensing**: run complete history privacy/secret scan from a local clone or CI; sanitize or separate public distribution candidate; owner chooses license/visibility; add branch protection if GitHub plan permits (private repo API returned 403 upgrade notice).
6. **Real provider/CI flows & rollback**: controlled subscription tests without exhausting quota; authorized synthetic PR/CI; candidate build/migration/health/rollback; off-device encrypted backup/restore drill.
7. **Cezar/upstream completeness**: retain attribution, no vendor edits without patch; finish remaining route/worker scopes only with explicit evidence.

---

## 2026-12-21 — after safety/execution/discovery slice

1. **Close project-scope gaps** for knowledge, flow/detail/export, outcomes, notifications, collab feed/timeline and legacy project context APIs; add cross-project regression tests as for prompts/attachments/handoffs.
2. **Worktree lifecycle:** safe create/list/release API/CLI using `git worktree`, non-main branch policy, repo boundary checks, claim/conflict coordination; then self-development flow can use it.
3. **Verify live local coding** with Ollama running on a synthetic fixture; record real measured model latency/tokens and update evidence honestly.
4. **Cezar scheduler integration decision:** wire prompt-job claims/delegation through the vendored authoritative scheduler or record a scoped ADR exception; current durable prompt bridge is not full Cezar integration.
5. **Routing/failover:** finish normalized provider capacity states, automatic failover at safe checkpoints, retry/backoff/circuit breaker, routing mode matrix, task-specific measured quality; keep unknown quotas Unknown and paid fallback disabled.
6. **UI/visual QA:** browser/Playwright desktop+mobile screenshots, light/dark, RTL/mixed-language, large tables/code/diff, loading/error/offline states; fix measured defects. Current round has only rendered-script syntax evidence.
7. **Real provider tests:** only with explicit scope and no intentional quota exhaustion; verify a real PR/CI path in an authorized synthetic repo. DeepSeek remains manual handoff until an authorized execution interface is configured.
8. **Release audit:** keep private; complete history secret/privacy/license audit, owner approves license/visibility, sanitize distribution candidate separately; never rewrite existing history without approval.
9. **Ops/self-update:** launchd/menu bar, candidate build/health check/rollback, encrypted live backup/off-device restore drill, resource telemetry and execution monitor.

---

Historical next actions (pre-2026-12-21; superseded where conflicting):

All 25 phases + the Workforce extension are delivered (scoreboard: ✅ 26 · 🔄 13 · ⬜ 0 — see REQUIREMENTS_REGISTER.md). What remains is owner-blocked or optional polish:

1. ~~claude re-login~~ **DONE 2026-11-27** — browser OAuth re-login completed via the Control Center connect flow; new expiry 2026-12-25T01:40Z. Next refresh due ~late December.
1a. **Workforce extension delivered (CP-029):** Workforce tab (6 panes) live; synthetic pilot 12/12. Optional follow-ups: annotate Kanban cards with assigned role/provider, org-chart drag editing, wiring role dispatch to live provider execution (currently routing/decision layer only).
2. **Weekly backup cron** is live (Sundays 09:17 Asia/Dubai). When it reports a backup older than 7 days it will ask for the recovery passphrase (owner-held, §144) — supply it in that conversation to produce a fresh encrypted backup.
3. **AWS relay (Phase 17):** §31 assessment COMPLETE (`reports/aws-cost-assessment-2026-11-26.md`) → verdict **do not deploy automatically** (shared account, free-tier eligibility unverifiable at $0, existing Multi-AZ RDS consumption). Budget alarm `shall-control-center-zero-spend` ($5, ACTUAL 80% + FORECASTED 50%) is deployed and free. Terraform at `infrastructure/aws/relay/` stays gated (`deploy=false`). Deploy requires: owner confirms free-tier eligibility in the billing console + explicit approval (ADR-004 scoped authorization).
4. **Tailscale:** ✅ this Mac installed + connected 2026-11-27 (`shalls-macbook-pro`, 100.80.230.76). Remaining owner step: install Tailscale on your phone/tablet per `docs/guides/PRIVATE_REMOTE_ACCESS.md` (App Store / Play Store → sign in with the same account), then verify relay reachability.
5. **Pilots (owner-blocked portions):** extended pilot 4/4 PASS (`reports/pilots/2026-11-27-extended.md`). Still needing the owner: §154 real iPhone/Android test, §155 a second invited human, §153.18 real PR creation (needs a repo with a remote PR target).
6. **Multi-cloud:** live AWS read-only inventory delivered. Azure/GCP/Huawei/Alibaba/OCI live verification awaits owner-connected accounts (§158: no live claims without successful operations).
7. **Benchmarks:** suite at 8 fixtures / 20 checks (Node.js + Python + Go). Optional free toolchains (Java arm64 JDK, .NET) would unlock the remaining §71 families.
8. **UX polish / advanced Command Center features:** attachments, prompt preview, worktree isolation, scheduled model discovery — optional backlog.

Rules for any resuming agent: evidence before ✅, $0 spend, no external project access, stop dev servers before ending a session, update CURRENT_CHECKPOINT.md after each milestone.


### V6.0 addendum merge and first slice (CP-093)

Merged V6 registers; added Chat/Code/Game Studio primary tabs, Code landing, shared composer permission/model selects (preferences only), Game Studio project/deterministic GDD/engine discovery foundation. Next V6 priorities: real permission engine (Auto/Manual/Full Admin access enforcement), model invocation/fallback wiring, richer premium shell/state persistence, engine adapter verification and feasible playable reference game; see `V6_ACCEPTANCE_REGISTER.md`.
