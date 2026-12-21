# Maturity Master Plan — execution status

> **V5 update (2026-12-21):** The fourteen-phase table below records the earlier maturation mission. V5 is additive over V2–V4; its current capability status and remaining phases are tracked in `V5_ROADMAP.md`, detailed in `V5_ADDENDUM_TRACEABILITY.md`, and indexed in `UNIFIED_REQUIREMENTS_TRACEABILITY.md`. Earlier rows are not V5 completion evidence.

The mission's fourteen phases remain the roadmap. This file records what this execution round actually delivered and what remains; it does not relabel backlog as complete.

| Phase | Status in this round | Delivered / evidence | Remaining |
|---|---|---|---|
| 00 Baseline | Done | Repo/GitHub/hardware/tool inventory; pre-change source+DB backup; baseline test run; migration/integrity manifest; requirements traceability. | Public-release license/privacy decision (blocked). |
| 01 Isolation/safety | Core done, scope partial | P0-001/002/005/006/008 fixed; P0-004 durable queue; P0-007 cancellation; P0-009 prompt/attachment/handoff boundaries; P0-010 guard; live data moved; server loopback. | Full scope for older knowledge/flow/notification APIs; worktree lifecycle UI; self-update rollback. |
| 02 Durable execution | Partial | Atomic claims, leases/heartbeats, per-project concurrency, priority+fairness, crash resume, checkpoint dedupe, verification gate. | Cezar scheduler integration; richer retry/backoff/circuit breakers; scheduler heartbeat/UI monitor. |
| 03 Providers/discovery | Partial high-value | Real read-only discovery, persistence/selections, ready gating, DeepSeek handoff package/import/open, UI checkboxes. | Custom provider add/configure forms; update/re-auth/diagnose actions; full DeepSeek streaming/session/usage; authorized CLI endpoint if one becomes available. |
| 04 Local inference/agent | Partial | Controlled local loop with tools, path/symlink safety, argv allowlist, real diff/test verification, no-change refusal. | Live Ollama run, model marketplace install/unload/warm-up/recovery, hardware metrics, multi-model qualification. |
| 05 Routing/failover/cost/resource | Partial | Existing role routing preserved; explicit project/task/agent role selection. | Quota-state machine, automatic failover/handoff, budget scopes, resource-aware local concurrency, subscription recheck. |
| 06–07 Chat/collaboration/rich rendering | Partial | Ask default no work item; explicit mode selector; project-scoped conversations; existing rich-esque Markdown renderer. | Full premium chat/RTL/tables/code diff/streaming/resume, group agent chat, branching/editing/pinning/export. |
| 08 GitHub/worktrees/claims | Not started in this round | Guard requires registered worktree; repo onboarding records repository rows. | Branch/worktree creation/cleanup, claims, conflicts, PR/CI actions, merge policy enforcement. |
| 09–10 Memory/workforce/benchmarks/ops | Partial | Existing memory/roles/benchmarks still pass tests; agent discovery and handoff. | Project-scoped memory enforcement, broader benchmarks, workforce execution wiring, live monitor, installer/menu bar/diagnostics. |
| 11–12 PWA/remote/self-improvement | Partial safety only | Loopback/remote-token requirement; self-development checkout guard. | Full mobile visual QA, private remote onboarding, device revocation UI, candidate build/rollback. |
| 13 Validation/visual QA | Partial | 215+ automated tests; rendered shell syntax; live smoke; secret scan; no-screenshot visual QA. | Playwright visual acceptance and screenshot evidence; performance baselines; accessibility audit. |
| 14 Release delivery | Partial | Private branch commits; docs/limitations. | Push/release candidate, final public-release audit, owner approval of license/visibility. |

## Swarm execution update (same date)

Twenty isolated worktree workers (runtime cap 8 concurrent; all completed worktrees removed after sequential lead integration) delivered and were merged:

- **Scope/isolation:** legacy knowledge/flow/outcomes/notifications/collab APIs now explicit-project scoped; worktree lifecycle module + CLI + project-scoped API + Structure UI; prompt-in-worktree test; D1–D5 visual fixes.
- **Execution/routing:** resource telemetry + opt-in resource-aware scheduler (env wired); failover classifier/policy + failover-aware role plan (not wired to cutover); Cezar probe/decision doc (integration **not** feasible yet; port mismatch/no external claim API).
- **Providers/inference:** real live Ollama qwen2.5-coder:7b coding run 2/2 verified; loopback-only runtime management client + HTTP routes; custom adapter JSON config loader wired into discovery; handoff export/summary/idempotent replace wired into HTTP/UI.
- **Memory/backup:** knowledge governance migration 0013 + module + HTTP routes; full 59-table backup/restore evidence, encrypted attachments included, backup core hardening; migration safety tests 16/16.
- **Product/quality:** 35 additional visual screenshots + phase2 audit; accessibility/performance baseline; post-fix axe 0 violations on constructed rich page + modal semantics; rich-render core wired to completed assistant output; safe ops CLI + Makefile targets; privacy/release audit scanner and blockers.

All 474 tests pass on integration branch. Remaining material gaps are tracked in `REQUIREMENTS_TRACEABILITY.md` / `KNOWN_LIMITATIONS.md`: real automatic failover cutover, Cezar scheduler delegation, full visual/WCAG matrix, live commercial provider/CI flows, self-update rollback, full-history privacy audit and public license/visibility approval.
