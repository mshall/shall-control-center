# Architecture Decisions

## ADR-001 — Foundation: Reuse Cezar, Extend with Shall Control Center Modules (Option B/C hybrid)

**Status:** Accepted · **Date:** 2026-11-26 · **Decider:** Kimi Code (per spec §172 "make sensible engineering decisions independently")

**Context.** Spec §7–§10 names Cezar the preferred foundation and requires a build-vs-reuse decision among options A–E.

**Evidence.** docs/evaluation/OPEN_SOURCE_EVALUATION.md: Cezar 0.21.0 (MIT, commit c5385ca4) provides the hardest-to-rebuild pieces — multi-provider CLI adapters (claude, codex, cursor, kimi, opencode…), parallel task orchestration, Hono API server, React 19 SPA with Kanban/terminal/palette, relay protocol, desktop/mobile packages, vitest infrastructure.

**Decision.** Adopt Cezar as the vendored foundation (Option B), extended with first-party Shall Control Center modules (Option C) for everything Cezar lacks: device identity/enrollment, tenant & project isolation, SQLite WAL canonical persistence, model discovery/benchmarking, cloud connectors, financial governance, encrypted backups, Device Agent, branded premium UI.

**Consequences.**
- Upstream kept in `vendor/cezar` as a pinned git remote (`upstream`), extensions in `packages/shall-*` and `apps/*`; no public fork with proprietary extensions (spec §11).
- One authoritative scheduler (Cezar's task engine) — no competing schedulers/workflow engines (spec §10).
- Cezar's file persistence remains the task hot-store; SQLite becomes the canonical cross-cutting store (identity, devices, models, approvals, costs) with documented authority boundaries (spec §95).

## ADR-002 — Stack Confirmation

**Status:** Accepted · **Date:** 2026-11-26

Node 24 / TypeScript / React 19 + Vite SPA + Tailwind 4 (inherited from Cezar) · Hono API · SQLite (WAL) via node:sqlite or better-sqlite3 for canonical state · TipTap for the rich-text Command Center · Vitest + Playwright for tests · PWA for mobile · launchd (user agent) optional for Device Agent startup · Terraform/OpenTofu only for the optional AWS relay (Phase 17). No Kubernetes/Kafka/Redis/microservices (spec §16).

## ADR-003 — Deployment Mode Order

**Status:** Accepted · **Date:** 2026-11-26

Build order: Mode A (standalone local) → Mode B (private remote access, e.g. Tailscale/WireGuard-class overlay, no public ports) → Mode C (lightweight AWS relay, gated by free-tier eligibility assessment and $0 policy) → Mode D (disabled, architecture hooks only). Rationale: spec §33 prioritizes private networking for initial personal validation; Mode C cannot be auto-deployed without cost assessment.

## ADR-004 — Zero-Spend Enforcement

**Status:** Accepted · **Date:** 2026-11-26

Additional spending budget $0.00 enforced deterministically in code (policy engine), not by prompts. Categories C–F (paid APIs, cloud AI platforms, cloud workers, cloud GPU) disabled at the adapter layer until an explicit, scoped, expiring human authorization exists. No automatic paid fallback on quota exhaustion → task state "Waiting for Authorized Execution Capacity".

## ADR-005 — Workforce: roles decoupled from providers, events as the coordination backbone

**Status:** Accepted · **Date:** 2026-11-27

The AI Engineering Workforce (WORKFORCE_EXTENSION_SPEC) models ~89 roles in 10 departments as first-class, versioned, owner-editable records — never hard-bound to a provider or model. Routing resolves role → eligible capacity at dispatch time through mandatory gates (privacy classes stay local, per-role local-only flags, classification ceilings, benchmark floors) and then a weighted score over *known* criteria only (unknowns excluded, weights renormalized), with six routing modes (automatic/balanced/max_quality/fast/cost/local_only) and a small role-preference boost. Every decision is persisted with its full human-readable rationale.

Cross-agent coordination uses a durable structured event log (22 types) instead of agent-to-agent free text, with three guardrails enforced in code: dedup keys (a retried publish returns the original row), delegation-depth inheritance capped at 4, and a 200-events-per-item volume cap. Governance hooks read the same log: the Definition-of-Done maker-checker requires REVIEW_APPROVED from a different role than the IMPLEMENTATION_COMPLETED actor. Workload targets (local 40 / kimi 20 / claude 20 / cursor 15 / codex 5) are configuration; actuals are computed from recorded routing decisions, never from claims. Agent runtime instances are created on demand by dispatch — they are not autonomous daemons.

## ADR-006 — Explicit immutable execution context, authorized directory and verified work

**Status:** Accepted · **Date:** 2026-12-21

**Decision.** Prompt execution requires an explicit `projectId`; tenant/organization/workspace/project are derived from the canonical store, and repository/worktree/agent ownership is validated. The resulting context is canonicalized, SHA-256 hashed, frozen and persisted in `execution_contexts` with a hash repeated on checkpoints. The UI's active project is only a navigation preference and is sent as the request's explicit target.

All provider and local-agent runs resolve a repository/worktree through `resolveExecutionDirectory`, which refuses missing/inaccessible directories and has no `process.cwd()` fallback. The running source checkout is refused unless the target is a registered non-main worktree. Provider dispatch records zero-exit as **unverified**. The local coding agent runs a schema-validated tool loop inside the root, with realpath/symlink checks and an argv allowlist, then requires a real git diff plus a passing verification command. `done` remains gated by the existing DoD/review process and is never set by a model/provider response.

**Consequences.** Existing direct `POST /api/v1/execute/:id` callers now need a linked repository row (or explicit repository/worktree ID); unlinked projects safely block. Self-development needs a registered worktree; automated worktree creation is still pending.

## ADR-007 — Durable prompt bridge; Cezar remains authoritative upstream task engine

**Status:** Accepted with known integration gap · **Date:** 2026-12-21

**Decision.** Replace the process-local `promptQueue`/single worker with `DurablePromptScheduler` over `prompt_runs`: atomic queued-row claims (`BEGIN IMMEDIATE`), owner leases, heartbeats, cancellation flags, priority + least-recently-served project fairness, per-project concurrency, expired-lease recovery and checkpoint-based resume dedupe. Prompt runs are the chat-to-execution bridge; they do not create a competing model registry, approvals store or work-item authority.

**Open gap.** This scheduler has not been wired to claim/delegate through the vendored Cezar task scheduler. The repository's earlier claim of "one scheduler" therefore remains an architectural target, not fully verified; do not describe full Cezar integration as done.

## ADR-008 — Machine-local state, fail-closed local network boundary, and honest agent handoff

**Status:** Accepted · **Date:** 2026-12-21

**Decision.** Mutable state defaults to `~/Library/Application Support/shall-control-center/data` (platform-specific resolver, `SHALL_DATA_DIR` override) outside the iCloud source tree. Migration uses consistent SQLite snapshot, integrity checks, table-count equality, attachment SHA-256 verification and a reversible manifest; legacy files stay untouched.

The HTTP server binds loopback by default. Remote binding requires `SHALL_ALLOW_REMOTE=1` and `SHALL_API_TOKEN`. APIs reject untrusted Host/Origin/cross-site mutations and optionally require bearer auth.

Agent discovery is read-only over documented command/config locations and the platform Applications folder. Selection/enabling is explicit, persisted separately from discovery, and never automatic. Providers without an authorized unattended interface (DeepSeek Harness) use a project-scoped structured handoff with owner-initiated open and result import; the system must not fabricate models, quotas or automation for them.

## ADR-009 — V3.0 repository relocation to local disk (2026-12-21)

**Status:** Accepted · **Decision.** The active repository moved from the iCloud-backed `…/Mobile Documents/…/Shall Control Center` path to `/Users/shall/Documents/Peraonal/Work/ShallControlCenter`. The iCloud directory is retained as a frozen backup; the DSH Shall workspace link and macOS application-support data paths remain stable. Reason: repeated Git pack/object read stalls and one pack loss made commits/pushes unreliable on the File Provider volume.

## ADR-010 — One authoritative runtime; private relay only authenticates and proxies

**Status:** Accepted · **Decision.** `apps/remote-relay` must not call `createApp()`. It opens the shared store only for device/session verification, then reverse-proxies authenticated requests to the runtime at `SHALL_RUNTIME_URL` (default loopback `:3995`). Desktop and mobile therefore share one queue, scheduler, conversations and evidence store. The relay never exposes inference ports; any additional proxy must preserve the loopback runtime as origin.

## ADR-011 — Browser remote sessions alongside device signatures

**Status:** Accepted · **Decision.** Short-lived single-use pairing codes enroll a device; the browser receives a random opaque session token in an `HttpOnly; SameSite=Strict` cookie, and only its SHA-256 hash is stored in `remote_sessions`. Existing Ed25519-signed device requests remain supported (owner capability). Session requests pass transport-level permission profile gates (`viewer < operator < reviewer < owner`) before the existing project/policy checks. Revoking the device invalidates all its sessions immediately. No cookie credentials are logged.

## ADR-012 — V3 product metadata is layered on prompt_runs, never a second queue

**Status:** Accepted · **Decision.** Migration `0014_v3_product` adds `backlogs`, `conversations`, prompt revision/acceptance/action metadata and `remote_sessions`. `prompt_runs` remains the only durable execution queue. Named backlogs are collections (`backlog_id`); delete re-assigns entries to General rather than deleting work. `queueOnly` stores a prompt as waiting until explicit release. Scheduled prompts are claimed only when `scheduled_for <= now`. Dependencies gate claims through `dependencies_json`. Conversation messages are `prompt_runs` rows with the same project id.

## ADR-013 — Evidence-based progress and V3 interface rollout

**Status:** Accepted · **Decision.** Progress is `100 × sum(weight of verified criteria) / sum(weight of current scope)`, with evidence and a verifier required for verification. Criteria additions/removals/reopens and weight changes emit auditable scope events and recalculate transparently. Owner-facing categories use the five required semantics (In Progress, Done, Blocked, Pending, Action Required From Me) with text/icon plus color; raw status remains in the API. The V3 warm-neutral workspace is served at `/v3` using the same APIs while the legacy dashboard remains at `/` until every old capability has a V3 home. This is progressive compatibility, not a competing backend.

## ADR-014 — Personal macOS launcher reuses the authoritative runtime (2026-12-21)

**Status:** Accepted for the current slice · **Decision.** For personal installation without paid signing or a Tauri build toolchain, `packaging/macos/Shall Control Center.app` is a real macOS `.app` bundle whose launcher runs the existing operations CLI to start/reuse the one detached local runtime and opens `/v3` in the default browser. Closing the browser window does not stop detached background work. It is explicitly a browser-hosted workspace in an app wrapper, not a second frontend/backend. Native windows, menu-bar item, launch-at-login, native notifications, deep links and notarization remain future work.

## ADR-015 — V4 conversation-first root; legacy dashboard at /classic

**Status:** Accepted · **Decision.** The Claude-inspired conversation workspace is now the application at `/`; the earlier dashboard remains served at `/classic` for compatibility. Both use the same authenticated runtime, store, scheduler and APIs. Dashboard links inside the V3 client were updated to `/classic#…`. This is a single application with a compatibility surface, not a second backend.

## ADR-016 — V4 governance records are evidence metadata over the one authoritative store

**Status:** Accepted · **Decision.** Migration `0017_v4_governance` adds prompt requirements, strategic objectives/milestones and verification runs/findings. These are linked to existing project/prompt records; they do not schedule, claim or execute work. Traceability statuses beyond "implemented" require test/evidence and "verified" requires an explicit independent `verifiedBy`. Objectives and milestones require evidence for completion. The Universal Inbox reads action items and pending approvals in place, without copying them into a new store.

## ADR-017 — Readiness is explicit boolean + reasons, not a fabricated score

**Status:** Accepted · **Decision.** `VerificationService.readiness()` returns `ready`, named blocking reasons and raw metrics (runs completed, findings open/awaiting verification/verified/accepted-risk, acceptance-criteria counts). A completed independent verification run with an explicit independence confirmation is required, and no finding may remain open or awaiting verification. No weighted readiness percentage or invented confidence is computed. A future UI may summarize these raw facts but must not replace them with an arbitrary score.

## ADR-018 — Adaptive experience modes are presentation preferences, not permissions

**Status:** Accepted · **Decision.** The V3 workspace exposes `simple`, `professional` and `command` modes. Mode is persisted locally and filters visible navigation/panels only; all modes share the same runtime, project, conversation, queue, scheduler and authorization. Changing mode never grants permission or cancels work. Simple is the default and shows Home, Chat, Backlog, Progress, Action Required and Settings; Professional adds engineering/agent surfaces; Command Center adds objectives, verification and traceability governance views. Keyboard shortcuts and the command palette switch modes through the same function.

## ADR-019 — Proactive findings are derived evidence, not a second execution queue

**Status:** Accepted · **Decision.** Migration `0018_proactive_intelligence` stores deduplicated proactive findings derived by `ProactiveService.scan()` from canonical prompt, acceptance-criteria, requirement, verification, objective and backup records. Each finding keeps a stable fingerprint, evidence array and policy metadata; rescans update last-seen time without duplicating, and missing conditions auto-resolve with scan evidence. Findings do not claim tasks or run work. Response policies (`observe`…`remediate_and_verify`) are stored preferences; automatic backlog creation/remediation is not executed in this slice and the UI labels that limit. Project scans resolve only findings scoped to that project; global backup findings are not mutated by scoped scans.

## ADR-020 — Missions extend the objective register and keep append-only history

**Status:** Accepted · **Decision.** Migration `0019_missions` adds lifecycle and bounded-autonomy metadata to the existing `objectives` table in place; there is no second mission store. `mission_events` is the immutable history (SQLite triggers reject update/delete). Lifecycle transitions are validated, `verified`/`completed` require evidence and blocked/suspended/cancelled require a reason. Replanning requires a reason and records before/after scope; terminal missions reject edits. Autonomy level, resource limits and policy fields are recorded metadata only in this slice: they do not grant permissions or execute work. Legacy `ObjectiveService` status updates keep `mission_status` aligned so V4 and V5 views do not diverge.

## ADR-021 — Engineering Reality derives state from fresh evidence and requirement blockers, never a score

**Status:** Accepted · **Decision.** Migration `0020_reality_engine` stores capabilities and evidence references. `RealityService` computes `verifiedState` from fresh evidence across seven dimensions (requirements → implementation → integration → test_passing → runtime → journey → business → operations), separately from `claimedState`. Evidence is fresh only while its TTL is valid and its source revision/environment match the capability. Linked unverified prompt requirements cap `verifiedState` at `test_passing` and surface blockers. Degraded/regressed incidents override state and require a reason. `SHOW ME PROOF` returns evidence records/freshness; readiness is a boolean with named reasons and metrics. Evidence recording is manual in this slice; no automated collection, background watcher or readiness percentage is claimed.

## ADR-022 — Autopilot detects gaps over canonical requirements; corrective execution stays explicit

**Status:** Accepted · **Decision.** Migration `0021_prompt_autopilot` stores analysis runs and gaps referencing existing prompt/requirement/acceptance records rather than a new task history. Gaps are derived only from recorded status/evidence. `corrected` requires a corrective prompt run in the same project, `verified` requires evidence, and stopped runs reject further gap changes. Config requires `$0` additional spending; correction-cycle/time limits are recorded but no execution loop yet enforces them. Plans are explicitly `plan_only_not_executed`: no corrective prompt creation, agent assignment, cycle execution, source diff or automatic verification is claimed in this slice.

## ADR-023 — V5 session handoff uses a separate namespace and transfers context, not permissions

**Status:** Accepted · **Decision.** The existing V3 `HandoffService` and `/api/v1/handoffs` routes remain for interactive-provider handoffs. V5 context portability is `SessionHandoffService` under `/api/v1/context-handoffs` with `handoff_packages`/`handoff_events` (migration `0022_session_handoff`). Packages are versioned per project/prompt, SHA-256 sealed, built from authorized canonical records only, and explicitly exclude hidden reasoning, secrets, unrelated projects and unauthorized history. `claim` records an ownership checkpoint for a target agent; `assertOwner` can be used by a future executor; this does not execute an agent or grant project/tool/cost permissions. `$0` additional spend is enforced. V3 routes are regression-tested for coexistence.

## ADR-024 — Personal memory is scoped, approval-gated and not yet an execution policy

**Status:** Accepted · **Decision.** Migration `0023_personal_memory` stores memory entries and append-only versions (triggers reject UPDATE/DELETE). Explicit owner instructions, approved preferences and temporary context from the owner are approved immediately; inferred/historical entries remain `proposed` until explicit owner approval. Temporary context requires a future expiry and expires with a version event. `resolve(projectId)` returns only approved project-scoped memories plus explicit `global_engineering` standards; personal/other-project memory is not leaked. Memory is not yet consumed by prompt assembly or plugin providers, and no semantic search/conflict resolution/inheritance beyond this rule is claimed.

## ADR-025 — Specification classifications gate mission scope; only owner_requested is promoted

**Status:** Accepted · **Decision.** Migration `0024_smart_specs` stores specs, classified requirements and append-only versions. Approval requires the owner actor, at least one owner_requested requirement and zero unresolved_decision entries; approved/later specs cannot be edited. Converting an approved spec to a draft Mission includes only owner_requested requirements plus explicitly approved sections; suggested improvements, assumptions, unresolved decisions and out_of_scope entries are not promoted. Derived technical dependencies are recorded as mission dependencies. No AI drafting/classification, export or comments is claimed.

## ADR-026 — Context Graph stores observed and inferred relationships in SQLite with explicit provenance

**Status:** Accepted · **Decision.** Migration `0025_context_graph` uses SQLite `context_nodes`/`context_edges` (no new graph database; measured need not established). Indexing is project-scoped and on-demand, deriving observed relationships from canonical project records. Inferred links require explicit creation with evidence and are never presented as observed. Impact analysis traverses non-stale edges with provenance/confidence and labels its result as graph reachability, not proven runtime/business dependency. Re-index marks departed observed records stale without deleting inferred links. Semantic queries/graph visualization are not claimed.

## ADR-027 — Challenger records structured critique and an explicit owner decision; it does not fabricate independent AI reviews

**Status:** Accepted · **Decision.** Migration `0026_challenger` stores review decisions/context and 14 structured point types with fact classes, evidence and confidence. The independence gate requires a reviewer different from the author/createdBy plus an explicit independence statement; it is a recorded assertion, not cryptographic proof or actual model independence. Decided reviews become immutable. No AI reviewer execution, AI Council integration, automatic ADR writing or validation-experiment execution is claimed in this slice.

## ADR-028 — Approved scoped memory is injected into local model context, not rewritten into owner prompts

**Status:** Accepted · **Decision.** For local conversational model calls, `memory.resolve({projectId})` is appended to the local system message; for local coding-agent runs it is appended to the task passed to the agent. Original `prompt_text` and traceability records are preserved unchanged for audit. Scoped resolution includes only approved project memory + explicit `global_engineering` standards; personal/other-project memory is not included. Provider-CLI/subscription dispatch, plugins and external redaction enforcement are not covered. A `Memory` execution step records the count applied.

## ADR-029 — Startup templates are generic, versioned guidance; instantiation creates only a project and draft spec

**Status:** Accepted · **Decision.** Migration `0027_startup_templates` stores versioned template rows and project template linkage. Built-ins contain generic engineering guidance only; custom templates are versioned/duplicable/export-importable. Preview is side-effect-free. Instantiation creates a project and a draft specification; template requirements default to `suggested_improvement`/`derived_technical_dependency` and are not owner-approved scope. No repository, files, CI, docs, workforce or external services are created; roadmap/backlog arrays are returned as suggestions only.

## ADR-030 — Model Evolution records measured recommendations and rollback history; router adoption is not claimed

**Status:** Accepted · **Decision.** Migration `0028_model_evolution` stores reviews, measurements, champions and append-only promotion events. Evaluation derives `not_qualified` from missing gates, `insufficient_evidence` from missing required metrics, and `promote` only when zero required metrics regress and at least two improve. Promotion is manual and rollback requires a reason. The runtime router does not consume `model_champions` in this slice, and no benchmark harness, automatic license/source inspection, download/load/remove or configuration rollback is implemented. Measurements and gate checks are manually recorded evidence.

## ADR-031 — Diagnose Shall reports explicit live checks and manual repair suggestions, not a health score

**Status:** Accepted · **Decision.** `HealthService` derives status from explicit checks (`critical > attention > healthy`) over live SQLite/runtime facts: integrity, migrations, backup freshness, work failures, stale leases, QA/action/proactive counts, local model registration, scheduler and process info. It returns check status/detail/value and manual repair suggestions; it does not execute repairs or compute a composite score. Scope can be limited to one authorized project for project-owned facts; global operational facts remain visible. No migration was added.

## ADR-032 — Variants compare evidence side by side and never auto-merge or auto-score

**Status:** Accepted · **Decision.** Migration `0029_variants` stores candidate groups, isolated candidate metadata (optional link to existing active worktree in the same project), evidence-bearing per-metric measurements with direction/subjective flags, and append-only decision records. Comparison reports per-metric values/leaders and gaps, with no aggregate score or automatic winner. Selection/rejection requires a reason and freezes the group; rejection cannot be selected. Selection is recorded only — no branch merge, deployment, visual preview execution or conflict resolution is performed by this slice.

## ADR-033 — Synthetic persona results are explicit synthetic evidence, manually recorded and never human research

**Status:** Accepted · **Decision.** Migration `0030_synthetic_personas` stores project-scoped personas and journey runs. Results can be recorded only for planned runs with evidence; every run exposes `evidenceType: synthetic_persona_result` and `notHumanResearch: true`. Summary rates report numerator/denominator and completed-run sample size. This slice does not execute browsers or computer use; results are manually/API-recorded synthetic evidence, not genuine customer feedback or human usability research.

## ADR-034 — Outcome cost classes stay separate; paid cost per verified outcome uses only paid incremental spend

**Status:** Accepted · **Decision.** Migration `0031_outcome_economics` stores verified outcome events and classed resource usage. Only `actual_billed` + `incremental_spend` are divided by verified outcomes in `paidCostPerVerifiedOutcome`; existing subscription fees, explicitly allocated subscription estimates and local estimates are reported separately and never labelled incremental spend. Unavailable cost data is recorded without an amount and is never fabricated. Evidence and verifiedBy are required for outcomes; evidence and cost-class rules (allocation method, amount availability) are enforced for usage. Automatic token/invoice capture and additional efficiency joins are not implemented.

## ADR-035 — Product Intelligence keeps source-bound observations unverified until reviewed and never auto-creates mandatory work

**Status:** Accepted · **Decision.** Migration `0032_product_intelligence` stores sources, source-bound observations and reviewable opportunities. URLs must be absolute http(s) and unique per project; observations default `unverified` and need explicit review; landscape notes that missing evidence is not proof of absence; opportunity acceptance/rejection needs an owner rationale and never automatically creates tasks. No web scraping/monitoring or automatic currentness verification is implemented; entries are manually/API recorded.

## ADR-036 — Design Studio is an explicit inventory/checklist and annotation record, not automatic design generation or source mutation

**Status:** Accepted · **Decision.** Migration `0033_design_studio` stores design systems, tokens (light/dark values), component inventory and visual annotations. Review checks are explicit facts with boolean readiness; no arbitrary score. Approval records status only and never edits source files or publishes assets. Export contains recorded token values only. Live preview rendering, screenshot annotation capture, layout generation, visual regression/diff, design-to-code edits and tool integrations are not implemented.

## ADR-037 — Managed preview records explicit authorization scope and control ownership; no live stream/automation is claimed

**Status:** Accepted · **Decision.** Migration `0034_preview_sessions` stores bound preview scopes, control state and append-only events. Browser sessions require ≥1 authorized domain; desktop/mobile require authorized application. Owner takeover marks agent operations blocked; returning control restores agent ownership; pause/resume preserves owner; ended/revoked reject further control changes. `assertAgentCanOperate` enforces active agent ownership. This slice does not stream or automate a browser/desktop, capture screenshots or execute manual actions; it is the control/authorization contract for future computer-use integration.

## ADR-038 — Compute workers are separate from remote-control devices; leases reserve ownership only under one coordinator

**Status:** Accepted · **Decision.** Migration `0035_compute_network` stores owner-scoped engineering worker nodes and expiring work leases. One authoritative host coordinator remains; no duplicate executor/scheduler is created in this slice. Lease acquire requires enrolled node, non-offline/fresh heartbeat, supported classification and capacity; renew/release check worker ownership; pause/revoke expire active leases. Records do not install worker software, discover LAN nodes, authenticate tokens, transfer repositories/artifacts or execute tasks.

## ADR-039 — Commercial editions are explicit entitlement bookkeeping; no payment or global gating is claimed

**Status:** Accepted · **Decision.** Migration `0036_commercial_readiness` stores tenant-owned editions, one assigned plan, per-feature overrides with expiry and append-only commercial events. `getPlanFeature` combines edition defaults and active overrides; expired overrides are ignored and clear restores defaults. No payment processor, invoicing, tax, license activation, seat enforcement or automatic gating of existing endpoints is implemented. Edition templates are configuration examples only.

## ADR-040 — Router consumes live-eligible promoted model champions; preference never bypasses eligibility gates

**Status:** Accepted · **Decision.** `decide()` infers task category from work-item kind (or accepts an explicit validated `taskCategory`) and ranks a promoted champion first only when that identifier is a live-eligible local candidate (`active`/`qualified` from `gatherCandidates`). Role routing adds a documented `+0.05` champion preference boost only after role gates (local-only/classification/benchmark) pass. Missing/uninstalled champions fall back to normal live ranking with rationale; capacity records champion metadata. Promotion never downloads/installs a model, verifies license/source automatically, or runs benchmarks; manual measurements remain evidence.


## ADR-041 — Arabic/RTL localisation starts as a shell/navigation preference, not a full translation claim

**Status:** Accepted · **Decision.** Locale preference `shall.v3.locale` (en/ar) persists in localStorage; document `lang`/`dir` switch ltr/rtl; Arabic navigation labels, all view titles/descriptions, shell labels, composer placeholder and RTL shell CSS are provided. Detailed form labels, buttons, validation messages and data content remain English. A native Arabic review, full content translation, typography and rich-content RTL audit are pending. Locale affects presentation only, never permissions or user data.


## ADR-042 — Preview screenshot capture is explicit owner-triggered evidence for authorized browser sessions only

**Status:** Accepted · **Decision.** Migration `0037_preview_captures` stores capture metadata under a preview session/project. A capture request requires a browser preview session in `active` or `owner_control`, an absolute http(s) URL whose hostname exactly matches an authorized domain, bounded dimensions, and configured data storage. The runtime invokes Chrome headless with argument-array spawn (no shell), writes the PNG under `data/previews/<session>/`, cleans the temporary profile, and serves bytes only to the matching explicit project. Captures are labelled `preview_screenshot` / `liveStream:false`; this is not continuous streaming, UI automation or screenshot interpretation. The owner capture modal offers desktop/mobile/tablet presets and custom bounded width/height; same-host defaults use the runtime origin including port, while authorized-domain validation still compares hostname only. Failed/unauthorized captures do not insert a record.


## ADR-043 — Preview annotations are explicit manual owner notes with optional percentage coordinates

**Status:** Accepted · **Decision.** Migration `0038_preview_annotations` stores comments, optional x/y percentages (both required together; 0–100), severity low/medium/high and open/resolved status on a preview capture. API/UI add and resolve; capture views include annotations. Annotations are rendered as non-destructive numbered focusable overlay markers on the screenshot frame (percentage coordinates relative to the image) but are not burned into the file, have no edit/delete flow and do not create findings/backlog work automatically. No image interpretation/AI annotation is performed.


## ADR-044 — Open preview annotations may be explicitly promoted once into an Action Required review item

**Status:** Accepted · **Decision.** Migration `0039_preview_annotation_actions` adds nullable `action_item_id` to preview annotations. `POST /api/v1/previews/annotations/:id/action` creates one open ActionCenter item (kind review, options fix/dismiss, detail containing capture URL/severity/coordinates/comment, requestedBy preview_annotation) only for an open unlinked annotation and links its id. Duplicate or resolved attempts return 400. Promotion is manual and does not edit code, auto-fix, assign work or create a bulk conversion; Previews does not resolve the action item.


## ADR-045 — Unlinked preview annotations may be edited/deleted; linked annotations are immutable from Previews

**Status:** Accepted · **Decision.** `PATCH /api/v1/previews/annotations/:id` revalidates coordinates (both or neither, 0–100), severity and comment and updates an unlinked annotation. `DELETE` removes an unlinked annotation. Once `action_item_id` is linked (CP-077), editing or deleting via Previews returns 400 so the downstream Action Required item is not silently invalidated; no edit history/undo/restore or bulk operation is provided.


## ADR-046 — Preview navigate and single CSS click run in isolated headless Chrome under explicit owner action

**Status:** Accepted · **Decision.** Migration `0040_preview_browser_actions` adds `preview_sessions.current_url` and `preview_actions`. Owner-triggered navigate/click require an active/owner_control browser session, absolute http(s) URL on an authorized host, validated selector and Chrome. Each action launches an isolated temporary Chrome profile via CDP, validates final URL host, records action metadata/text snippet, and updates current_url. This is not a persistent stream, multi-step automation, form typing, network-level host interception or agent-initiated computer use.


## ADR-047 — Preview scripts are bounded owner-triggered batches in one isolated Chrome profile, not autonomous agents

**Status:** Accepted · **Decision.** Migration `0041_preview_script_runs` stores 1–12 step JSON runs (navigate authorized URL, click/fill selector, wait 0–3000ms) with completed/failed status, final URL/title/text snippet/error. Validation happens before launch; runner uses an ephemeral Chrome profile via CDP; final URL host is rechecked; no channels/loops/conditions, network-level host interception, upload/hover/drag/shortcuts or agent/schedule initiation exist. Both completed and runner-failed runs are retained; pre-launch rejected requests create no run row.


## ADR-048 — Preview browser HTTP(S) traffic is guarded by CDP Fetch authorized-host checks

**Status:** Accepted · **Decision.** Both preview browser runners attach via CDP, start at about:blank, enable Fetch interception before navigating to targets, and continue only HTTP(S) requests whose hostname is in the session authorized domains; others fail with BlockedByClient. Final URL hostname recheck remains. This adds request-level HTTP(S) domain guarding beyond pre/past URL validation but is not an OS firewall; WebSocket/non-HTTP traffic is not covered, and no per-request allowlist UI or blocked-request audit panel is provided.


## ADR-049 — Blocked preview request URLs are retained in action/script audit views, capped per record

**Status:** Accepted · **Decision.** Migration `0042_preview_blocked_requests` adds `blocked_json` to preview actions and script runs. The CDP Fetch guard returns up to 50 denied URLs; views expose `blocked` and UI history shows `blocked N: first-3`. This is an audit summary, not a network log: no methods/headers/timestamps, no filterable panel, no per-request allowlist decisions, and WebSocket/non-HTTP traffic remains uncovered.


## ADR-050 — Proactive scanning uses an in-process interval timer with persisted run audit, not an OS daemon

**Status:** Accepted · **Decision.** `ProactiveScanScheduler` in `proactive.js` runs `ProactiveService.scan({})` on an unref `setInterval` (default 300000ms via `SHALL_PROACTIVE_SCAN_MS`; min 50ms), starting with runtime `autoStartScheduler`. Migration `0043_proactive_scan_runs` stores completed/failed records (latest 100); `/api/v1/intelligence/scan/status` and Proactive UI show interval/last run. The timer lives with the runtime process, is not an OS service/daemon, has no UI schedule/pause, manual scans are not recorded in the run table, and background scans still create findings only (no notifications/backlog/remediation).


## ADR-051 — Proactive scan schedule is persisted and manual scans share the scheduler audit

**Status:** Accepted · **Decision.** Migration `0044_proactive_scan_controls` adds project_id to proactive_scan_runs and a single proactive_scan_settings row (enabled, interval_ms). Scheduler.configure validates interval 50–86400000ms, stops/restarts the in-process timer and persists via API `POST /api/v1/intelligence/scan/schedule`; startup reads saved settings before env default. Manual POST /intelligence/scan now uses scheduler.runOnce(trigger manual, projectId) and records project id, with missing-project 404 precheck. UI Pause/Resume and Interval… controls exist; still no OS daemon/cron/timezone/per-project schedule and scans remain synchronous.


## ADR-052 — Proactive findings may be explicitly promoted once into an Action Required review item

**Status:** Accepted · **Decision.** Migration `0045_proactive_finding_actions` adds `action_item_id` to proactive_findings. `POST /api/v1/intelligence/findings/:id/action` creates an ActionCenter review item only for an active project-scoped finding (kind review, detail with severity/category/impacts/recommended response/evidence, options investigate/acknowledge/dismiss, requestedBy proactive_finding) and links it. Duplicate, inactive and unscoped requests return 400. Conversion is manual and does not auto-create from response policy, change backlog/work items, auto-remediate, or expose linked action lifecycle/unlink/bulk conversion.


## ADR-053 — Proactive finding views include linked action status; only note+resolved resolution is offered from Proactive

**Status:** Accepted · **Decision.** Proactive finding views query the linked action_items row and expose actionItem {id,title,status,resolution,resolvedAt,resolvedBy}. Proactive UI shows the linked status badge and a Resolve action… prompt for open linked items, posting existing action-item resolve with decision/by/note resolution shape. No reject/defer/reopen controls, unlink/bulk conversion, or automatic linked-action resolution when a finding auto-resolves are added.


## ADR-054 — Proactive linked-action resolution uses a decision modal (resolved/rejected/deferred) and supports reopen

**Status:** Accepted · **Decision.** Proactive Resolve action… opens a modal selecting resolved, rejected or deferred with a required note and posts to the existing action-item resolve endpoint using decision/by/note. Non-open linked actions offer Reopen action calling the existing reopen endpoint. No expired status option, unlink, bulk action, or automatic linked-action resolution is added.


## ADR-055 — Proactive scan auto-resolve closes linked open actions; expired is a manual decision option

**Status:** Accepted · **Decision.** When a scan marks a previously active finding resolved because its condition is no longer detected, any linked action_item still in open status is set resolved with resolvedBy proactive_scan and resolution note `Finding condition no longer detected by proactive scan`; other action statuses are untouched. The Proactive decision modal also offers expired alongside resolved/rejected/deferred with required note. Manual finding dismiss/resolve/reopen does not sync linked actions, and no unlink/bulk/backlog/auto-remediation is added.


## ADR-056 — Arabic localisation is applied per view; Proactive view and linked-action modal are the first detailed V5 surface

**Status:** Accepted · **Decision.** The Proactive view and linked-action decision modal use locale-aware inline labels/help text/status strings (Arabic when html lang=ar), with `localizeRenderedView()` called after direct loadIntelligence re-renders so view title/description stay localized. Other views/forms, some confirm/prompt strings, policy keys/categories and stored finding content stay English; no native-speaker review or extra Arabic date/number formatting is claimed.


## ADR-057 — Compute worker actions authenticate with per-node hashed bearer tokens

**Status:** Accepted · **Decision.** Migration `0046_compute_worker_tokens` adds worker_token_hash/issued_at to compute_nodes. Registration issues a one-time wt_ token, stores only its SHA-256 hash, returns token once (UI modal with copy). Heartbeat, lease acquire/renew/release require x-compute-worker-token matching the hash; legacy nodes without hashes remain allowed. Owner-only rotation endpoint replaces hash and invalidates the previous token; UI persists per-node tokens in localStorage for its own actions. No cryptographic signing, enrollment approval/expiry, OS keychain, worker install/LAN discovery/repo transfer/task execution/scheduling.


## ADR-058 — V6 is an experience layer plus a first-class Game Studio module over the same runtime

**Status:** Accepted · **Context:** V6 addendum requires three primary tabs (Chat/Code/Game Studio) without a second app, database, scheduler or model registry. **Decision:** Keep one runtime/store/scheduler/router; add primary tab shell/views and a GameStudioService module with migration 0047 (game_projects, versioned deterministic game_design_docs, game_engine_registry). Chat/Code reuse existing V2–V5 views; Game Studio starts with project + draft GDD + filesystem engine discovery/configure only. UI visible permission/model selects are preferences pending enforcement/invocation phases. No engine build, creative studio, playable game or store flow is claimed yet.

## ADR-059 — Owner-approved 53B SVGs are the single local branding source; the shared logo resolves by actual surface tone

**Status:** Accepted · **Decision:** `brand/shall-53B/` contains the byte-intact owned masters plus versioned manifest and shared resolver. The browser/server renderer uses local image URLs and CSS tone selection (light/dark wordmark, one mark); no raw SVG injection, mirroring or recoloring. Derived icons are produced deterministically from the mark by a local Node+sips+iconutil script. Legacy brand.json placeholder is migrated with a `.bak`; custom fields/logo URL overrides are preserved. PWA cache migration only deletes `shall-shell-*` caches. This is owner-approved integration, not a general redistribution licence; public release needs owner confirmation.

## ADR-060 — V6 permissions are explicit backend authority, not UI preference

**Status:** Accepted · **Decision:** Migration `0048_v6_permissions` adds scoped expiring Full Admin grants and audit events, and binds `permission_mode`/`permission_grant_id` plus `requested_model_id` to prompt runs. Manual maps to read-only/L1 and cannot enqueue execute/autonomous. Full Admin needs a live owner-issued project-scoped grant (task/conversation/session/mission/window/project policy duration), maps to owner-authorized only for state-changing prompts, and is rechecked at run start, before dispatch and before each local-coder model turn. Auto keeps policy-bounded defaults; client-supplied escalation profiles are ignored for Auto/Manual. Unknown/foreign/expired/revoked grants fail closed. Explicit local model selection is honored and never silently substituted; unsupported models return a clear error. Manual proposal approval and in-flight provider-CLI revocation interrupt are not yet implemented.

## ADR-061 — Reference game is an original validated static web slice before native/engine builds

**Status:** Accepted · **Decision:** Lantern Meadows is authored as original local HTML/CSS/ESM Canvas + WebAudio code under `game/reference/src`, built byte-for-byte into `dist/` with a SHA manifest and served only after loader validation. It is a complete playable web reference slice (three levels, controls, save/restore, UI, audio, EN/AR, variants, dedicated offline cache, measured FPS) and is linked from Game Studio. It is not presented as an Unreal/Unity/Godot project, Android/iOS build, store submission or production asset pipeline; native/engine builds require installed/verified toolchains and explicit owner decisions.

## ADR-062 — Manual state changes are staged as one-shot owner-approved proposals

**Status:** Accepted · **Decision:** Migration `0050_v6_manual_proposals` stages Manual execute/autonomous prompts as `waiting` with a pending action proposal (exact prompt, mode, project, expiry) visible in Chat and Action Required. Approve once queues the prompt; the worker claims and consumes the approval before dispatch. Reject cancels it. Auto prompts do not create manual proposals. Proposals are action-scope reviews, not generated diffs; they do not bypass capacity, classification or spending policy.

## ADR-063 — iOS simulator shell loads only bundled game assets through a local WKURLSchemeHandler

**Status:** Accepted · **Decision:** The native iOS wrapper is SwiftUI + WKWebView compiled offline with the installed Xcode simulator SDK. A custom `shallgame://` handler maps `/game/*` only to bundled `www` assets with traversal rejection; no remote URL is loaded. It is ad-hoc signed for simulator verification only. Real-device provisioning, App Store distribution, asset-catalog icon and Android build remain separate pending decisions.

## ADR-064 — Creative asset generation is local, deterministic, versioned and separated from engine execution

**Status:** Accepted · **Decision:** Migration `0051_v6_creative_studios` stores game-scoped character/world/animation assets with version and draft/approved state. Service generators are deterministic local code; safe SVG import rejects active/external content. Assets are previews/specs, not evidence of production asset quality, engine animation graphs or playable-world integration. External creative marketplaces remain unconnected.

## ADR-065 — Monetization is a virtual-sparks sandbox; remote game review stays authenticated through the relay

**Status:** Accepted · **Decision:** Migration `0052_v6_game_monetization` stores local sandbox policy/wallet/ledger/entitlements. Real payments and live ads are constrained off and rejected by API; purchases spend virtual sparks only and duplicate ownership does not charge. Remote game pages are not public assets: authenticated relay sessions may GET `/game/` and static game files via the authoritative proxy; unauthenticated requests are rejected. Neither grants store, engine-control or real-payment authority.

## ADR-066 — Primary tabs own their own drafts and conversation; revocation aborts active Full Admin work

**Status:** Accepted · **Decision:** Composer drafts are keyed by project+conversation+primary tab, and the selected tab/conversation are restored from local storage on reload/project switch (validated against conversations). Active Full Admin runs register an AbortController per grant; revoke aborts chat/provider/coder signals and post-dispatch guards return `permission/grant-revoked-in-flight`. The evidence uses a waiting Manual prompt for continuity and a model stub for revocation; real provider/local-model runs remain unverified.

## ADR-067 — Builds are durable checkpointed jobs for feasible local targets only

**Status:** Accepted · **Decision:** Migration `0053_v6_game_build_jobs` stores ordered build checkpoints for `web_reference` and `ios_simulator` only. Steps advance only after success; startup/explicit recovery marks running jobs interrupted; resume starts at the first incomplete step without repeating done work. Engine and Android builds are not available targets until an installed/verified toolchain and explicit integration exist; no artifact upload/store authority is implied.


### Update 2026-12-21 (CP-136)

The durable build target list now includes `godot_web` (`Godot web export (minimal scaffold)`), added by migration `0061_v6_godot_web_build_target`. Its checkpoints are `verify-sources` → `export-godot-web` → `verify-export`; the runtime wires the exporter/verifier to Game Studio's configured-Godot export. This is still not a full engine/reference-game build or store pipeline; Android/physical-device/store builds remain outside the durable target list.
