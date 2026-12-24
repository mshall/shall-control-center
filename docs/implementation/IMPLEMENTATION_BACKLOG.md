# Implementation Backlog

Priority order. Each item: estimate in agent-sessions. Phases per spec §160.

## Now (Phase 1 completion)
1. [ ] Vendor Cezar at pinned commit c5385ca4 into `vendor/cezar` (full history, `upstream` remote)
2. [ ] Root scaffold: README, LICENSE note, NOTICE, AGENTS.md, .gitignore, Makefile (doctor/setup/dev/test/lint/build)
3. [ ] Git init + repo-local identity + initial commit
4. [ ] Create private GitHub repo `mshall/vanthor` (originally `mshall/shall-control-center`) + push (never force-push)
5. [ ] CI skeleton: .github/workflows/ci.yml (lint, typecheck, unit tests; mock providers only)

## Next (Phase 2 — Foundational Architecture)
6. [ ] Canonical SQLite (WAL) schema v1: tenants, users, organizations, workspaces, projects, repositories, devices, providers, models, agents, tasks, approvals, budgets, audit_events, checkpoints, knowledge_records
7. [ ] Identity/tenant/device execution-boundary primitives (spec §15 L2/L6)
8. [ ] Policy engine: spending categories A–F, disabled C–F, scoped expiring authorizations (ADR-004)

## Phase 3 — Security & Financial Governance
9. [ ] Local auth (owner account, invite-only), session management, RBAC roles (spec §35–36)
10. [ ] Data classification model + enforcement points (spec §135)
11. [ ] Financial confirmation workflow + `Waiting for Authorized Execution Capacity` state

## Phase 4 — Local Runtime Vertical Slice
12. [ ] Cezar server + web build & run at localhost:3000 on this machine
13. [ ] Vanthor branding shell (name, logo, themes)
14. [ ] Task create → agent execute → persist → live events → outcome record (synthetic repo)

## Later phases (5–25) — see REQUIREMENTS_REGISTER.md mapping
Device Agent & enrollment · Premium UI + TipTap Command Center + PWA · Local AI (Ollama/OpenCode/MLX, Qwen3-Coder-Next eval) · Provider adapters & eligibility · Engineering intelligence · Onboarding · Virtual org · Kanban · Model discovery · Benchmarks · GitHub/Drive · Private remote access · AWS relay (gated) · Multi-cloud · CI/CD & SRE · Outcomes & analytics · Recovery & self-development · QA · Pilots · GitHub delivery · Handover
