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
