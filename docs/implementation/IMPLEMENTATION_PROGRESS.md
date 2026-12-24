# Implementation Progress

## Current phase: Phase 1 — Environment and Repository (in progress)

| Date | Milestone | Evidence |
|---|---|---|
| 2026-11-26 | Master specification persisted to repo | `docs/implementation/MASTER_SPECIFICATION.md` (8,512 lines, verbatim) |
| 2026-11-26 | Environment discovery completed | `reports/environment-discovery.md`, `scripts/doctor.sh` |
| 2026-11-26 | Cezar cloned & source-inspected (0.21.0, MIT, c5385ca4) | `docs/evaluation/OPEN_SOURCE_EVALUATION.md` |
| 2026-11-26 | ADR-001..004 (foundation, stack, mode order, zero-spend) | `docs/implementation/ARCHITECTURE_DECISIONS.md` |
| 2026-11-26 | Vendored Cezar 0.21.0 as pinned submodule (c5385ca4) | `.gitmodules`, `NOTICE` |
| 2026-11-26 | Private GitHub repo created + pushed | https://github.com/mshall/vanthor (private; originally mshall/shall-control-center) |
| 2026-11-26 | User-space gh CLI 2.106.0 (no admin) authenticated as mshall (repo scope) | `gh auth status` |
| 2026-11-26 | Cezar deps installed (537 pkgs), `npm run build` ✅ (1817 files, web/dist present) | build log |
| 2026-11-26 | Phase 4 smoke: dev server cockpit HTTP 200 at :4321, health API live, provider discovery ran | curl evidence (server stopped after verification) |
| 2026-11-26 | Phase 2 canonical SQLite schema v1 + migration runner + 6 passing tests | `packages/shall-store`, `docs/architecture/DATABASE.md` |
| 2026-11-26 | Coding CLIs installed user-space: claude 2.1.332, codex 0.172.0, opencode 1.19.6 | `--version` output; logins pending (BLK-003) |
| 2026-11-26 | shall-identity: owner bootstrap, invite-only, sessions, RBAC — 5/5 tests | `packages/shall-identity` |
| 2026-11-26 | shall-policy: categories A–F, $0 default, scoped expiring authorizations, no paid fallback — 6/6 tests | `packages/shall-policy` |
| 2026-11-26 | Cezar unit suite 53 pass / 0 fail / 1 skipped | `npm run test:unit` output |
| 2026-11-26 | apps/local-runtime: branded shell on :3000, health/readiness/state APIs, port-conflict handling — 4/4 tests + live curl 200 | `apps/local-runtime` |
| 2026-11-26 | shall-device: pairing, Ed25519 enrollment, heartbeats, durable leases w/ fencing + idempotent operation_id, revocation — 6/6 tests | `packages/shall-device` |
| 2026-11-26 | local-runtime device API (pairing/enroll/heartbeat/revoke/list) — 5/5 tests incl. lifecycle over HTTP | `apps/local-runtime` |
| 2026-11-26 | shall-inference: OllamaClient (localhost-only), ModelCatalog (provenance required, dedupe, 13 lifecycle states), hardware-fit (spec §64) — 5/5 tests | `packages/shall-inference` |
| 2026-11-26 | Ollama 0.40.18 user-space; qwen2.5-coder:7b (4.7 GB) + gpt-oss:20b (13 GB) pulled & generation-verified; registered in catalog (excellent_fit) via scripts/register-models.mjs | `ollama list`, catalog `models` table |
| 2026-11-26 | Makefile inference targets (inference-start/stop/status, models-register) | `Makefile` |
| 2026-11-26 | Runtime models API + Local Models shell section — 6/6 tests, live curl verified | `apps/local-runtime` |
| 2026-11-26 | shall-model-discovery: HF + Ollama registry sources, 11 eligibility gates, 9 weight profiles, audit trail — 7/7 tests | `packages/shall-model-discovery`, migration 0003 |
| 2026-11-26 | shall-benchmarks: Node.js-first executable fixtures + runner — 6/6 tests | `packages/shall-benchmarks` |
| 2026-11-26 | Verified benchmark run v1.0.1: qwen2.5-coder:7b 67/100 (55 tok/s), gpt-oss:20b 50/100 (~60 tok/s) | `reports/benchmarks/2026-11-26-nodejs-suite.md` |
| 2026-11-26 | Device agent e2e verified: pairing → enroll → heartbeat → device online; opt-in launchd installer | `scripts/shall-device-agent.mjs`, `scripts/install-device-agent.sh` |
| 2026-11-26 | qwen3-coder:30b pulled (18 GB), registered (fit: suitable), benchmarked 83/100 @ ~87 tok/s — top verified local model | `reports/benchmarks/2026-11-26-nodejs-suite.md` |
| 2026-11-26 | qwen3-coder-next:q4 (52 GB) verified identity, gated out by §64 hardware policy, audit recorded | `model_eligibility_audits` |
| 2026-11-26 | shall-classification: §135 5-class × 5-channel matrix enforced in code, secret detector → RESTRICTED — 7/7 tests | `packages/shall-classification` |
| 2026-11-26 | ApprovalService: payload-hash tamper protection, expiry sweep, audit events — 4/4 tests; runtime approvals + classification APIs — 8/8 runtime tests | `packages/shall-policy`, `apps/local-runtime` |
| 2026-11-26 | Command Center v1: TipTap composer, classification-guarded initiative submission, PWA (manifest + service worker + icon) — live curl verified | `apps/local-runtime` |
| 2026-11-26 | Provider eligibility: codex verified (ChatGPT login + unattended exec probe → READY); claude login incomplete; recorded in providers table | `providers.eligibility_json`, BLOCKERS.md BLK-003 |
| 2026-11-26 | shall-knowledge: §87 context packages, lineage versioning, verified-only evidence, portable export/import with integrity — 6/6 tests; runtime knowledge API — 11/11 runtime tests | `packages/shall-knowledge` |
| 2026-11-26 | Vanthor's own context package seeded from real repo docs (6 categories verified) | `scripts/seed-knowledge.mjs` |
| 2026-11-26 | shall-flow: guarded Kanban transitions (evidence gates, reopen rules, no silent jumps) + runtime flow API — 5/5 + 12/12 tests | `packages/shall-flow` |
| 2026-11-26 | shall-execute: 3-gate dispatch (classification → provider eligibility → spending), durable checkpoints with output hash; real codex run executed in test — 6/6 + runtime 13/13 | `packages/shall-execute` |
| 2026-11-26 | Onboarding status API + shell checklist (verified evidence per item) — live: complete=true | `apps/local-runtime` |
| 2026-11-26 | claude fully verified: OAuth login + live probe READY; both major providers authenticated & unattended-eligible | `providers` table, BLK-003 |
| 2026-11-26 | Mode B remote relay: private-bind enforcement, Ed25519 device-signature auth (replay-protected), enroll-only unauthenticated path; e2e verified; agent enrollment fixed (agent-generated keys, private never traverses) | `apps/remote-relay`, `packages/shall-remote`, docs/guides/PRIVATE_REMOTE_ACCESS.md |
| 2026-11-26 | shall-backup: AES-256-GCM encrypted archives, VACUUM-consistent snapshots, integrity verification, retention, §145 recovery manifest — 5/5 tests; live restoration test PASSED | `packages/shall-backup`, scripts/backup.mjs, recovery-check.mjs |

## Phase status (spec §160)

- **Phase 0 — Open-Source Evaluation:** ✅ core Cezar evaluation done; secondary projects noted (deferred, inspiration-only).
- **Phase 1 — Environment and Repository:** ✅ env discovery, doctor, vendored submodule, private repo live, CI workflow added.
- **Phase 2 — Foundational Architecture:** ✅ canonical store v1 (6/6) + identity (5/5) + policy engine (6/6); device/provider identity hooks land with Phases 5/8.
- **Phase 3 — Security & Financial Governance:** ✅ policy engine, RBAC, classification enforcement, approval workflow + audit trail (all API-verified); approval/decision UI polish can ride with Phase 6.
- **Phase 4 — Local Runtime Vertical Slice:** ✅ full slice verified: shell + canonical store + real codex dispatch through all gates with durable checkpoint.
- **Phase 6 — Premium Experience:** 🔄 branded shell + TipTap Command Center + PWA installable shell done; advanced editor blocks and multi-turn agent routing pending.
- **Phase 5 — Shall Device:** ✅ core + runtime API + opt-in launchd agent (e2e verified); remote-device relay UI lands with Phase 16.
- **Phase 7 — Local Models:** ✅ three local models operational + benchmarked (verified); heavyweight Qwen3-Coder-Next evaluated and gated out by hardware policy; companion-model roles can be tuned later.
- **Phase 13 — Model Discovery:** ✅ HF + Ollama registry sources, dedupe, provenance required (7/7 tests).
- **Phase 14 — Benchmarks:** 🔄 Node.js suite operational with verified evidence; broader tech catalog (§71) pending.
- **Phase 9 — Engineering Intelligence:** 🔄 memory + guarded Kanban workflow operational; project/repo onboarding UI pending.
- **Phase 10 — Onboarding:** ✅ readiness checklist computed from the canonical store, live-verified complete on the real instance.
- **Phase 16 — Private Remote Access:** ✅ relay implemented + e2e verified; Tailscale setup is a user step (guide written).
- **Phase 21 — Backup/DR:** ✅ encrypted local backups + clean-room restoration test PASSED + off-device copy (private repo shall-control-center-backups, sha256-verified) + owner-held passphrase (§144). Cadence manual (`make backup`).
| 2026-11-26 | CP-017: ports moved (shell 3985, cockpit 5985, vendor patch 0001); encrypted backup + restore test PASSED; off-device copy in private repo shall-control-center-backups (sha256-verified); passphrase handed to owner | runtime 15/15 tests; live 200 on 3985/5985; recovery-check output; gh api remote size check |
| 2026-11-26 | CP-018: weekly backup cron enabled; §71 catalog 6 fixtures/15 checks (qwen3-coder 83/100, qwen2.5-coder 70/100 verified); cursor-agent + Kimi Code CLI installed/registered; §31 AWS assessment → no-deploy verdict + free $5 budget alarm live; shall-cloud (6 adapters, 8/8 tests, live AWS read-only 7 resources); §153 multi-provider pilot scripted and run with corrected evidence | tool outputs, live AWS CLI reads, benchmark run logs, pilot report reports/pilots/2026-11-26-multi-provider.md |
| 2026-11-26 | CP-019: Integrations Center (LLM/cloud/remote/storage) with live status + login UX; /api/v1/integrations + refresh; 23/23 runtime tests (118 total); live e2e on :3985 verified truthful statuses; npm run dev + --port forwarding | endpoint output, test runs, live curl evidence |
| 2026-11-26 | CP-021: tabbed SPA + 5 themes; cockpit start/stop/embed fixed; Kanban board UI; HF model-discovery comparison UI; agents/devices tab; 30/30 runtime tests | live curl evidence (cockpit 200→stop, discovery 3 candidates), test runs |
| 2026-11-27 | CP-028 (final): Phases 8/9/11/12/14/15/17/18/19/20/22/23 delivered — provider adapter contract, repo onboarding, live routing, backlog decomposition, Go benchmarks, GitHub/CI integration, cost dashboard, cloud inventory, DoD gate, outcomes center, extended pilot 4/4; CI runner crashes fixed (codex ENOENT, aws creds mock); CI run 45899609669 green in 27s; REQUIREMENTS/ACCEPTANCE registers reconciled (✅25 🔄13 ⬜0); DELIVERY_REPORT.md written | 162/162 tests; gh run 45899609669 success; reports/DELIVERY_REPORT.md; reports/pilots/2026-11-27-extended.md |
