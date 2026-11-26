# Next Actions

Immediate, ordered. Cross-check IMPLEMENTATION_BACKLOG.md. All bootstrap items (1–7 from CP-001) are done — see CURRENT_CHECKPOINT.md.

1. **Provider logins (owner, interactive):** `claude` OAuth expires **2026-12-24** — re-login before then. `cursor-agent` (installed 2026.11.22) and Kimi Code CLI (installed 2.8.1) are registered but **not authenticated**; logins are interactive (`cursor-agent login`, `kimi` → `/login`) and need the owner.
2. **Weekly backup cron** is live (Sundays 09:17 Asia/Dubai). When it reports a backup older than 7 days it will ask for the recovery passphrase (owner-held, §144) — supply it in that conversation to produce a fresh encrypted backup.
3. **AWS relay (Phase 17):** §31 assessment COMPLETE (`reports/aws-cost-assessment-2026-11-26.md`) → verdict **do not deploy automatically** (shared account, free-tier eligibility unverifiable at $0, existing Multi-AZ RDS consumption). Budget alarm `shall-control-center-zero-spend` ($5, ACTUAL 80% + FORECASTED 50%) is deployed and free. Terraform at `infrastructure/aws/relay/` stays gated (`deploy=false`). Deploy requires: owner confirms free-tier eligibility in the billing console + explicit approval (ADR-004 scoped authorization).
4. **Tailscale app install (owner step):** follow `docs/guides/PRIVATE_REMOTE_ACCESS.md` on each device, then verify relay reachability.
5. **Pilots:** §153 multi-provider pilot scripted and run (`scripts/pilot-multi-provider.mjs`, report in `reports/pilots/`). Outstanding, recorded honestly: §154 real iPhone/Android test (browser simulation only so far), §153.18 real PR creation (synthetic repos have no remote), memory-pressure simulation, §155 multi-user pilot (needs a second invited user), §156 project-context import pilot (needs an owner-approved repo — external-project access is forbidden without it).
6. **Multi-cloud:** `shall-cloud` delivered (6 adapters, contract tests, live AWS read-only). Azure/GCP/Huawei/Alibaba/OCI live verification awaits owner-connected accounts (§158: no live claims without successful operations).
7. **Benchmarks:** suite at 6 fixtures / 15 checks (Node.js + Python). Java arm64 JDK, Go, .NET user-space installs would unlock the remaining §71 families (optional, free).
8. **UX polish / advanced Command Center features:** backlog (Phases 9/10 remainder).

Rules for any resuming agent: evidence before ✅, $0 spend, no external project access, stop dev servers before ending a session, update CURRENT_CHECKPOINT.md after each milestone.
