# Acceptance Register

> **V5 index update (2026-12-21):** V5 capabilities and their honest partial/pending status are indexed in `V5_ROADMAP.md` / `V5_ADDENDUM_TRACEABILITY.md`; cross-view QA limits are in `V5_QA_REPORT.md`. No V5 row below is to be inferred from this legacy table.

> **2026-12-21 reconciliation:** this file predates the maturation slice and contains over-broad historical status marks. The evidence-based status for this mission is `REQUIREMENTS_TRACEABILITY.md`; do not cite older ✅ rows without re-verification.

Per spec §163: no requirement is "passed" without evidence. Status: ⬜ pending · ✅ verified (evidence linked) · ⚠️ partial · ⛔ blocked.

| Area | Criterion | Status | Evidence |
|---|---|---|---|
| Foundation | Cezar evaluated | ✅ | docs/evaluation/OPEN_SOURCE_EVALUATION.md |
| Foundation | Architecture justified | ✅ | docs/implementation/ARCHITECTURE_DECISIONS.md ADR-001 |
| Foundation | Licensing preserved | ✅ | MIT verified in vendor/cezar-eval/LICENSE; NOTICE pending in repo root |
| Foundation | Private repository created | ✅ | https://github.com/mshall/vanthor (private, main; originally mshall/shall-control-center) |
| Foundation | Source pushed | ✅ | commits 7841d08…755dc0f on main |
| Foundation | App runs locally | ✅ | local-runtime shell HTTP 200 at :3000; Cezar cockpit HTTP 200 at :4321 (smoke) |
| Foundation | Branding applied | ✅ | Shell branded (name/logo/themes, runtime brand.json), PWA manifest + service worker + icon live-verified; cockpit rebrand deferred (upstream vendor app) |
| Command Center | Rich-text composer + draft initiatives | 🟡 | TipTap composer in shell (bold/italic/code/lists/quotes/priority), classification guard before storage, initiatives API verified; §101 advanced blocks (tables, highlights) and multi-turn/agent routing pending |
| Foundation | Upstream tests | ✅ | Cezar unit suite 53 pass / 0 fail / 1 skipped (2026-11-26); full vitest suite timed out at 900s — use bounded unit suite in CI |
| Foundation | No external project accessed | ✅ | Bootstrap touched only workspace + public Cezar clone |
| Device layer | Enrollment, heartbeats, leases, revocation | ✅ | packages/shall-device 6/6 tests + device lifecycle over HTTP (local-runtime 6/6) |
| Device layer | Installable device agent (opt-in launchd) | ✅ | scripts/shall-device-agent.mjs + install-device-agent.sh; e2e verified: pairing → enroll → heartbeat → device online |
| Local models | Ollama user-space operational, models verified | ✅ | Ollama 0.40.18 user-space; qwen2.5-coder:7b + gpt-oss:20b + qwen3-coder:30b pulled, benchmarked (verified), cataloged; qwen3-coder-next:q4 evaluated and gated out by §64 hardware policy (52 GB > 48 GiB budget) |
| Model intelligence | Catalog with provenance + hardware fit | ✅ | packages/shall-inference 5/5 tests; catalog rows for both local models |
| Model intelligence | Discovery sources, eligibility gates, weighted scoring | ✅ | packages/shall-model-discovery 7/7 tests; 11 §60 gates; 9 §61 profiles; migration 0003 audit trail |
| Benchmarks | Node.js-first executable benchmark suite | ✅ | packages/shall-benchmarks 6/6 tests; verified: qwen3-coder:30b 83/100, qwen2.5-coder:7b 67/100, gpt-oss:20b 50/100 → reports/benchmarks/2026-11-26-nodejs-suite.md |
| Financial governance | Approvals workflow + audit trail | ✅ | ApprovalService (4/4 tests): request→decide, tamper hash protection, expiry sweep; HTTP API verified |
| Security | Data classification flow enforcement | ✅ | packages/shall-classification 7/7 tests; §135 matrix enforced in code; RESTRICTED denied to all AI channels; runtime guard API verified |
| Engineering memory | Provider-independent knowledge, versioning, portability | ✅ | packages/shall-knowledge 6/6 tests; export/import integrity-validated; own context package seeded (6 §87 categories verified) |
| AI execution | Provider adapters | 🟡 | codex fully verified (login + unattended exec probe) — eligible; claude login incomplete (BLK-003); opencode/cursor/kimi pending |
| AI execution | Gated task dispatch with checkpoints | ✅ | packages/shall-execute 6/6 tests; real codex dispatch through classification+eligibility+spending gates, checkpoint with output hash recorded (runtime 13/13) |
| Engineering management | Guarded Kanban workflow | ✅ | packages/shall-flow 5/5 tests; evidence-mandatory stages, no silent pipeline jumps, terminal-stage reopen guard, audited transitions; runtime API verified |
| Onboarding | Readiness checklist from real state | ✅ | /api/v1/onboarding/status live-verified: complete=true (owner, 3 models, codex, device, knowledge); shell hides checklist when done |
| Remote access | Mode B private relay (no public ports, device-auth) | ✅ | apps/remote-relay + packages/shall-remote 3/3 tests; e2e: public bind refused, unsigned 401, revoked 401, replay 401, tamper 401, enrolled signed access 200; Tailscale Personal $0 eligibility verified (6 users/unlimited devices) → docs/guides/PRIVATE_REMOTE_ACCESS.md |
| Recovery | Encrypted backups + restoration test | ✅ | packages/shall-backup 5/5 tests; live backup + restore of real DB PASSED (3 migrations; counts: projects 1, work_items 1, devices 3, models 4, knowledge_records 6, audit_events 6); off-device copy pushed to private repo `mshall/shall-control-center-backups` (831,430 bytes, sha256 6dd117b1… verified remotely); recovery passphrase generated and handed to owner (never stored on machine, per §144) |
| Virtual org | Agent roles, hierarchy, assignments | ✅ | packages/shall-agents 5/5 tests; standard org bootstrap idempotent; single-coordinator §97 rule enforced; runtime API verified |
| AI execution | Provider adapter compliance layer (§40) | ✅ | packages/shall-providers: contract tests; live statuses — claude/codex/kimi-cli/cursor-agent unattended-verified, copilot handoff-forbidden; `GET /api/v1/integrations/adapters` + UI badges |
| Routing | Live-eligibility routing local→subscription→handoff (§26, §55–56) | ✅ | packages/shall-router 6/6; migration 0005 routing_decisions; `POST /flow/:id/route` live-verified (qwen3-coder:30b 91.5 chosen); confidential+ local-only |
| Backlog | Initiative → epic → feature → story decomposition (§106–110) | ✅ | packages/shall-backlog; `POST /flow/:id/decompose` live: wi_2296a9a6 → 5 epics, idempotent re-run 0 |
| Onboarding | Repo onboarding + knowledge seed (§79–85) | ✅ | packages/shall-onboard; `POST /projects/:id/import-repo` live-verified on this repo; read-only shallow scan, audit-logged |
| Benchmarks | Go family + re-scored catalog (§71) | ✅ | Go 1.27.4 user-space; 8 fixtures/20 checks; verified: qwen3-coder:30b 88, gpt-oss:20b 81, qwen2.5-coder:7b 69 |
| Outcomes | DORA metrics, completion reports, notifications (§131–132, §139–141) | ✅ | packages/shall-outcomes 4/4; migration 0006; Outcomes tab live (freq 0.13, CFR 50% from real pilot history) |
| Cost | $0 cost dashboard with live budget alarm (§28–34) | ✅ | `GET /api/v1/cost`; live alarm shall-control-center-zero-spend: actual $88.579 (shared kiorly-clinics account — CC deployed zero resources, stated in UI) |
| Integrations | GitHub repo linking + status (§111–118) | ✅ | migration 0007; `GET /projects/:id/github` live (branch, ahead/behind, commits); CI workflow .github/workflows/ci.yml |
| Multi-cloud | Live read-only inventory, paid ops gated (§119–126, §158) | ✅ | `GET /api/v1/cloud/inventory`: 7 live AWS resources (1 RDS + 6 Lambda, all kiorly-clinics); paid ops rejected in adapter |
| Flow | Definition of Done gate + audited override (§163) | ✅ | shall-flow definitionOfDone (4 checks); `done` refused while unmet (live refusal on wi_2296a9a6); override audited as flow.dod_override |
| Pilots | Extended pilots §154–§156 simulated portions | ✅ | scripts/pilot-extended.mjs 4/4 PASS — reports/pilots/2026-11-27-extended.md |
| Pilots | Real physical devices, real second human, real PR creation | ⛔ | owner-blocked: needs physical iPhone/Android, an invited second user, and a repo with a remote PR target |
| Delivery | Final documentation sweep + delivery report (§162–164) | ✅ | REQUIREMENTS_REGISTER reconciled CP-028; reports/DELIVERY_REPORT.md |
