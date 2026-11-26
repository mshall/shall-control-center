# AI Engineering Workforce — Delivery Report

**Date:** 2026-11-27 · **Checkpoint:** CP-029 · **Commit:** b258c86 (+ preceding 238cacb, 52df311)

## What was built

A complete AI Engineering Workforce layer inside Shall Control Center, per `docs/implementation/WORKFORCE_EXTENSION_SPEC.md`. Roles are configurable, versioned organizational records — never hard-bound to a provider. Every routing decision is gated, weighted, persisted, and explainable.

### 1. Organization & role system
- **10 departments** (Executive, Product, Architecture, Engineering, Quality, Security, Platform, Experience, AI Engineering, Knowledge) with missions and ordering.
- **89-role catalogue** with icons, summaries, responsibilities, skills, prompt templates, per-role concurrency, permissions, quality gates.
- **Versioned editing**: every change snapshots the prior version (immutable history, change summary, changed-by), with one-click restore, clone, archive/disable. Archive keeps the last version restorable.
- **4 team templates** (small / standard / enterprise / ai-product) applied idempotently to projects.
- Org chart: human owner on top → Chief Orchestration Agent → departments → roles, all read from the live database.

### 2. LLM assignment & routing
- **22 default routing preferences** (spec §4 mapping); each role: preferred provider + ordered alternatives + local-only flag + routing mode + min benchmark + classification ceiling.
- **Assignment matrix UI** shows live eligibility (provider auth state) per role; edits are soft preferences, "Restore recommended defaults" one click away.
- **Role-decoupled routing** (`routeForRole`): mandatory gates first (§135 local-only data classes, per-role local-only, classification ceiling, benchmark floor with unknown-benchmark candidates excluded), then weighted scoring **renormalized over known criteria only** — unknown evidence (e.g. no benchmark yet) never silently counts as zero. Six modes: automatic, balanced, max_quality, fast, cost, local_only. Historical success rate comes from real checkpoints (null below 3 samples). Preferred provider +0.15, alternatives +0.08/+0.04. Every decision persists with full human-readable rationale and scored alternatives.
- **Workload distribution**: targets (local 40 / kimi 20 / claude 20 / cursor 15 / codex 5), editable globally or per project/role; actuals computed exclusively from recorded routing decisions, displayed as target-vs-actual bars.

### 3. Collaboration & coordination
- **22 structured event types** (TASK_CREATED … POST_DEPLOYMENT_VERIFIED), durable and versioned, carrying project/work-item context, actor role, correlation/causation IDs, payload, artifacts.
- **Guardrails in code**: dedup keys (a retry returns the original event, never a second row), delegation depth inherited through causation chains and capped (default 4), per-item volume cap (200 events).
- **Collaboration Center UI**: blockers & escalations feed (AGENT_BLOCKED, SECURITY_ISSUE_FOUND, REVIEW_FAILED/REQUESTED, HANDOVER_CREATED) + full activity timeline with depth display; per-item timeline API.

### 4. Governance
- **Maker-checker independence** is the 5th Definition-of-Done check: when structured events exist, REVIEW_APPROVED must come from a different role than the IMPLEMENTATION_COMPLETED actor. Self-approval does not pass. Legacy items (no events) pass with an explicit note.
- Production deployment stays owner-approval-gated; paid API fallback is off by default (`automation.paidFallback=false`), verified in the pilot.

### 5. Workforce UI (tab, 6 panes)
Overview (live stats + operating defaults) · Organization (owner → orchestrator → 10 departments) · Role Catalogue (department filter, search, versioned edit modal with history/restore, clone, enable/disable) · LLM Assignment Matrix · Workload Distribution · Collaboration Center.

## Evidence
- **Tests: 185/185 green** (`node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js`), including new contract suites: workforce 7/7, collab 6/6, role-routing 7/7, maker-checker flow test, app-level workforce API test (seed counts, CRUD+versions, matrix, event dedup/feed/timeline, route-role).
- **Synthetic pilot `scripts/pilot-workforce.mjs`: 12/12 checks PASS** — `reports/pilots/2026-11-27-workforce.md`. Covers: template idempotency, routing persistence, self-approval rejection + peer approval acceptance, Kanban transitions, quota-exhaustion handover, paid-fallback gate, deployment-approval gate, delegation-depth cap, feed/dedup coherence.
- **Live verification**: API (`/api/v1/workforce` → 10 departments / 89 roles / 4 templates / 5 targets; event publish + feed) and all six UI panes browser-verified.

## Limitations (honest)
- Role agents execute through the **routing/decision layer**; dispatch to a live provider CLI run of a specific role is not yet wired (agent instances are created on demand, not as autonomous daemons).
- Org chart is **read-only** (no drag-drop hierarchy editing); role detail is a modal, not a full page.
- Kanban cards are not yet annotated with assigned role/provider.
- Workforce UI responsiveness inherits the existing shell CSS; not separately device-verified.

## Constraints honored
$0 spend · no external project access · evidence before ✅ · no `data/` DB committed · no force-push.
