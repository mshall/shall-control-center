# Requirements Register

> **V5 index update (2026-12-21):** V5 additive capabilities (migrations 0017–0036) are tracked in `V5_ADDENDUM_TRACEABILITY.md` and consolidated in `V5_ROADMAP.md`, indexed from `UNIFIED_REQUIREMENTS_TRACEABILITY.md`. This legacy table below predates V5 and is not the V5 status source.

> **2026-12-21 reconciliation:** older broad ✅ entries below are historical documentation and are not proof of current maturity. Use `REQUIREMENTS_TRACEABILITY.md` and `TEST_EVIDENCE.md` for this mission's verified/partial/pending status.

Stable IDs map spec sections → phases → tasks. Status: ⬜ not started · 🔄 in progress · ✅ done (evidence required) · ⛔ blocked.
Reconciled against evidence on 2026-11-27 (CP-023). Sources: IMPLEMENTATION_PROGRESS.md, ACCEPTANCE_REGISTER.md, live API verification.

| Req ID | Spec § | Requirement (short) | Phase | Status | Evidence |
|---|---|---|---|---|---|
| REQ-001 | §1–6 | Mission, personal-use, multi-user-capable architecture | all | 🔄 | single-owner bootstrap live; multi-user pilot §155 pending |
| REQ-002 | §7–11 | Cezar foundation, evaluation, licensing, upstream strategy | 0 | ✅ | docs/evaluation/OPEN_SOURCE_EVALUATION.md; vendor patch protocol in patches/ |
| REQ-003 | §12 | Automated environment discovery + doctor | 1 | ✅ | reports/environment-discovery.md, scripts/doctor.sh |
| REQ-004 | §13 | Independent private GitHub repo + push rules | 1 | ✅ | github.com/mshall/vanthor (private; originally mshall/shall-control-center), 15+ commits, never force-pushed |
| REQ-005 | §14 | Persistent implementation records | 1 | ✅ | docs/implementation/* maintained through CP-023 |
| REQ-006 | §15–16 | Six-layer architecture + stack | 2 | ✅ | ADR-001/002; layers live: shell → runtime → packages → store → devices/providers |
| REQ-007 | §17 | Application identity & branding | 6 | ✅ | branded shell, logo, 5 themes, dark default (apps/local-runtime/src/shell.js) |
| REQ-008 | §18–19 | Deployment modes A–D, control/execution plane split | 2,16,17 | 🔄 | Mode A (local) + Mode B (relay) verified; Mode C/D gated by AWS assessment |
| REQ-009 | §20–23 | Shall Device Agent, enrollment, My Devices | 5 | ✅ | e2e verified; devices tab + detail views with revoke; 3 devices enrolled |
| REQ-010 | §22,25 | Secure remote comms, offline handling, leases | 5,16 | ✅ | Ed25519 signed heartbeats, durable leases w/ fencing, replay protection (packages/shall-device, shall-remote) |
| REQ-011 | §24,27 | Remote engineering control, mobile PWA | 6,16 | 🔄 | PWA installable shell done; remote control flows pending §154 pilot |
| REQ-012 | §26 | Intelligent machine routing | 11 | ✅ | shall-router: live-eligibility routing with persisted routing_decisions, live-verified |
| REQ-013 | §28–34 | $0 policy, AWS free-tier, cost protection, dashboard | 3,17 | ✅ | cost dashboard live (`GET /api/v1/cost`); budget alarm actual $88.579 shared-account spend surfaced honestly |
| REQ-014 | §35–37 | AuthN, roles, tenant/project isolation | 2,3 | ✅ | shall-identity 5/5; owner bootstrap; RBAC |
| REQ-015 | §38–48 | Provider adapters, subscription compliance, no paid fallback | 8 | ✅ | shall-providers contract; copilot handoff-forbidden; adapters API + UI badges |
| REQ-016 | §49–54 | Local AI strategy, model candidates, Ollama, hardware mgmt | 7 | ✅ | 3 models operational + benchmarked; heavyweight gated out (§64) |
| REQ-017 | §55–56 | Intelligent model/provider routing, token optimization | 11 | ✅ | local-first → subscription CLI → queued handoff; confidential+ local-only; canonical weighted scoring |
| REQ-018 | §57–68 | Model Discovery Center, scoring, registry, scheduled discovery | 13 | 🔄 | discovery + gates + marketplace UI done; scheduled discovery pending |
| REQ-019 | §69–73 | Benchmark framework, Node.js first-class, tech proficiency | 14 | 🔄 | 8 fixtures/20 checks (Node.js + Python + Go), 3 models re-scored verified; java/dotnet pending toolchains |
| REQ-020 | §74–78 | Virtual engineering organization, roles, optimization | 11 | 🔄 | 9 roles + single coordinator enforced; assignment API live; optimization pending |
| REQ-021 | §79–85 | Project onboarding, AI memory import, context reconciliation | 10 | ✅ | shall-onboard repo import (live-verified, idempotent, audit-logged); §87 knowledge seed; context import idempotency pilot PASS |
| REQ-022 | §86–96 | Engineering intelligence: context packages, checkpoints, handoffs | 9 | ✅ | shall-knowledge 6/6; coverage grid; export/import; seeded records |
| REQ-023 | §97–99 | Deterministic orchestration, cross-provider comms, worktree isolation | 4 | 🔄 | coordinator rule enforced; worktree isolation pending |
| REQ-024 | §100–105 | Rich-text Command Center, attachments, prompt preview | 6 | 🔄 | TipTap composer + guarded submit done; attachments/preview pending |
| REQ-025 | §106–110 | Work hierarchy, backlog generation, Kanban, evidence transitions | 12 | ✅ | shall-backlog decomposition live-verified (initiative → 5 epics, idempotent); Kanban DnD + evidence gates + soft delete |
| REQ-026 | §111–118 | GitHub/Drive integration, CI/CD, deployment auth, PDV, DoD | 15,19 | ✅ | repo linking + live GitHub status; .github/workflows/ci.yml; DoD gate with audited override (live refusal verified) |
| REQ-027 | §119–126 | Multi-cloud operations (6 providers), FinOps, security, IaC | 18 | 🔄 | live AWS inventory (7 resources) in cost dashboard; IaC gated (deploy=false); other 5 clouds await owner accounts |
| REQ-028 | §127–130 | Premium UI/UX, navigation, executive dashboard, live execution | 6,20 | 🔄 | tabbed SPA, themes, drill-downs, DnD Kanban done; live execution view pending |
| REQ-029 | §131–132 | Engineering Outcomes Center, completion reports | 20 | ✅ | shall-outcomes; Outcomes tab live (DORA from real pilot history, CFR 50%) |
| REQ-030 | §133–138 | Privacy registry, classification, Local-Only, security, approvals | 3 | ✅ | §135 matrix enforced in code; secret detector → RESTRICTED; approvals with tamper protection |
| REQ-031 | §139–141 | Observability, analytics (DORA), notifications | 20 | ✅ | DORA metrics + NotificationCenter (migration 0006), in-app delivery |
| REQ-032 | §142–147 | Encrypted backups, recovery manifest, machine replacement, safe recovery | 21 | ✅ | AES-256-GCM archives, restore test PASSED, off-device copy, weekly cron |
| REQ-033 | §148–149 | Self-development, extensible adapters | 21 | 🔄 | adapter pattern in shall-cloud/shall-model-discovery; self-dev loop pending |
| REQ-034 | §150–152 | Repo organization, CI/CD, comprehensive tests | 1,22 | ✅ | 162/162 tests; CI run 45899609669 success in 27s after runner-env fixes (codex ENOENT, aws creds) |
| REQ-035 | §153–159 | Pilots: multi-provider, remote, multi-user, context, models, cloud, DR | 23 | 🔄 | §153 + extended pilot 4/4 PASS (reports/pilots/2026-11-27-extended.md); real-device/second-human/PR portions owner-blocked |
| REQ-036 | §161 | Operational commands (make …) | 1 | ✅ | Makefile: inference, models, backup, doctor targets |
| REQ-037 | §162 | Comprehensive documentation + screenshots | 24 | ✅ | guides + ADRs + checkpoint trail CP-001…CP-028 + reconciled registers |
| REQ-038 | §163–164 | Acceptance register, final delivery report | 24,25 | ✅ | ACCEPTANCE_REGISTER reconciled; reports/DELIVERY_REPORT.md |

| REQ-039 | WORKFORCE_EXTENSION_SPEC | AI Engineering Workforce: 10 departments, 89-role versioned catalogue, team templates, role-decoupled routing with modes + weighted scoring, 22 structured collab events, maker-checker, Workforce UI (6 panes) | CP-029 | ✅ | migration 0009; shall-workforce + shall-collab + roleRouting; synthetic pilot 12/12; suite 185/185; browser-verified. Limitations: role agents execute via routing/decision layer (no autonomous daemons); org-chart editor read-only; Kanban cards not yet annotated with assigned role/provider |

Scoreboard: ✅ 26 · 🔄 13 · ⬜ 0 (remainder: owner-blocked pilot portions + optional enhancements)
