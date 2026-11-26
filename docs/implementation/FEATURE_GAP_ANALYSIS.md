# Feature Gap Analysis — Verified Cezar vs Specification

Legend: ✅ present upstream · 🟡 partial · ❌ gap → Shall extension module

| Spec capability | Cezar 0.21.0 | Disposition |
|---|---|---|
| Multi-provider coding agents (claude/codex/cursor/kimi/opencode…) | ✅ CLI adapters, no API keys | Reuse; verify per-provider unattended eligibility (spec §40) |
| Parallel execution, task tracking | ✅ | Reuse; add deterministic policies |
| Git worktrees | 🟡 (to runtime-verify) | Reuse + ownership tracking (spec §99) |
| Agent sessions, live streaming, terminal | ✅ (ws, xterm, node-pty) | Reuse |
| Web UI (Kanban DnD, palette, responsive/PWA-ish) | ✅ | Extend + rebrand |
| Relay protocol / remote operation | 🟡 RELAY_PROTOCOL.md | Extend into secure device enrollment (spec §21) |
| GitHub integration (comments API) | 🟡 | Extend to full §111 scope |
| Usage tracking | 🟡 | Extend to subscription/cost governance |
| MCP integration | 🟡 (claimed) | Verify, then reuse |
| Multi-tenant identity, RBAC, isolation | ❌ | packages/shall-identity |
| SQLite canonical persistence | ❌ (file store) | packages/shall-store |
| Device registry, enrollment, heartbeats, revocation | ❌ | packages/shall-device-agent + relay |
| Model discovery/scoring/benchmarks/proficiency | ❌ | packages/shall-model-intel |
| Local inference management (Ollama/MLX) | ❌ | packages/shall-local-inference |
| Financial governance ($0, approvals, AWS free-tier) | ❌ | packages/shall-finops |
| Cloud connectors (6 providers), inventory, IaC | ❌ | packages/shall-cloud |
| Engineering intelligence (context packages, checkpoints, handoffs) | ❌ | packages/shall-context |
| Encrypted backups, recovery manifests | ❌ | packages/shall-recovery |
| Rich-text Command Center (TipTap) | ❌ | packages/shall-command-center |
| Executive dashboard, outcomes, analytics (DORA) | ❌ | apps/web extensions |
| Notifications | ❌ | packages/shall-notifications |

## Build vs Reuse decision
See ADR-001: **Option B/C hybrid** — vendor Cezar, extend via `packages/shall-*`. Avoids duplicate schedulers/task stores/registries (spec §10). Never auto-replace running app with unverified upstream (spec §11).
