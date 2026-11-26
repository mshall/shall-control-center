# Next Actions

Immediate, ordered. Cross-check IMPLEMENTATION_BACKLOG.md. All bootstrap items (1–7 from CP-001) are done — see CURRENT_CHECKPOINT.md.

1. **Phase 7 remainder (in progress):** benchmark `qwen3-coder:30b` once pulled (`make inference-start && node scripts/run-benchmarks.mjs qwen3-coder:30b`), record verified scores. `qwen3-coder-next:q4` (52 GB) recorded as **ineligible** on this hardware under the §64 16 GiB reserve — do not pull unless the owner changes the policy.
2. **Provider eligibility (BLK-003, needs the owner):** run interactive `claude` and `codex` logins (browser/MFA), then re-run Cezar provider discovery and record per-provider unattended-execution eligibility (spec §40). `cursor-agent` and kimi CLI still uninstalled.
3. **Phase 3 completion:** data classification enforcement + approval workflow API/UI on the runtime.
4. **Phase 6:** TipTap Command Center composer + PWA manifest in the shell.
5. **Phase 9:** engineering intelligence (project/repo onboarding, Kanban automation on top of `work_items`).
6. **Phase 10:** onboarding flow UI.
7. **Phase 16:** private remote access (installable relay, device trust).
8. **Phase 17:** AWS relay — only after the §31 free-tier assessment and explicit owner approval. $0 spending gate applies.
9. **Phases 18/21/23/24/25:** multi-cloud, backup/DR, pilots, delivery, handover.

Rules for any resuming agent: evidence before ✅, $0 spend, no external project access, stop dev servers before ending a session, update CURRENT_CHECKPOINT.md after each milestone.
