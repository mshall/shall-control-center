# Open-Source Foundation Evaluation — Cezar

**Date:** 2026-11-26 · **Evaluator:** Kimi Code (lead implementation agent)
**Repository:** https://github.com/open-mercato/cezar
**Evaluated commit:** `c5385ca4e242e452e0c80e5a6f2e047d4c390f1d` (HEAD, shallow clone)
**Version:** 0.21.0 · **License:** MIT (Copyright 2026 Patryk Lewczuk) — commercially compatible ✅

## Verified Facts (source inspection, not assumptions)

### Structure
- TypeScript npm-workspaces monorepo: `packages/contract`, `packages/api-client`, `packages/cezar` (server/CLI), `packages/web` (SPA), `packages/desktop`, `packages/mobile`, plus `docs/`, `tests/`, `test-vectors/`.
- Server: Hono (Node), `ws` WebSockets, zod validation, optional `@lydell/node-pty` (terminal) and `@napi-rs/keyring` (OS credential store). "Zero config, zero database" — file-based persistence.
- Web: React 19 + Vite SPA, Tailwind CSS 4, React Router 7, TanStack Query, xterm.js, React Flow (@xyflow), dnd-kit (Kanban DnD), cmdk (command palette), shiki (syntax highlighting), qrcode-generator, PWA icon tooling. Fully responsive (phone usable).
- Tests: vitest + node:test, e2e configs present. Engines: Node ≥ 20 (we have 24.22.1 ✅).
- Ships with AGENTS.md, AGENT_PROTOCOL.md, RELAY_PROTOCOL.md, SDLC.md, SECURITY.md, BACKWARD_COMPATIBILITY.md, CHANGELOG.md — strong agent-interop documentation culture.

### Verified capabilities (per package.json + README, pending runtime tests)
- Multi-provider coding-agent cockpit using locally logged-in CLIs: `claude`, `codex`, `cursor`, `kimi` (Kimi Code), `opencode`, `copilot`, `gemini`, `agy`, `junie`, `omp`, `pi` — **no API keys required** (matches our subscription-first, $0 policy).
- Parallel agent execution, task tracking, VPS/"24/7" operation, mobile-responsive review, GitHub comments API (`/api/v1/github/...`), QR pairing (qrcode-generator dependency), relay protocol (RELAY_PROTOCOL.md), desktop + mobile packages.

### To verify by controlled testing (Phase 4)
- Actual provider session lifecycle on this machine, worktree isolation, task persistence format, relay security model, concurrency behavior under memory pressure.

## Fit Against Specification (preliminary gap matrix)

| Spec layer | Cezar coverage | Gap |
|---|---|---|
| L3 Local orchestration | Strong (tasks, parallel agents, provider adapters) | Add deterministic policies, budgets, quality gates |
| L5 Replaceable providers | Strong CLI adapter pattern incl. Kimi/OpenCode | Verify unattended-execution eligibility per provider |
| L1 Experience | React SPA, Kanban DnD, terminal, palette | Add Command Center rich-text editor (TipTap), exec dashboard, branded identity |
| L2 Remote control plane | Relay protocol exists | Add device enrollment, tenant-aware auth, heartbeats, revocation |
| L4 Engineering intelligence | File persistence | Add SQLite WAL canonical store, context packages, checkpoints |
| L6 Security/recovery | keyring support | Add tenant isolation, encrypted backups, recovery manifests |
| Devices / multi-cloud / FinOps / models discovery | Not present | Shall Control Center extensions (packages/*) |

## Risks / Concerns
- "Zero database" persistence may not scale to multi-tenant canonical state → plan SQLite layer alongside, not replacing, Cezar's task store (single authoritative scheduler retained).
- Unattended automation eligibility per subscription must be verified per provider (spec §40) before routing non-interactive work.
- node-pty native build on macOS 27 / arm64 must be compile-verified.

## Decision input
Feeds ADR-001 (see docs/implementation/ARCHITECTURE_DECISIONS.md): **Option B/C hybrid** — reuse Cezar core + web as the foundation, extend with Shall Control Center modules.

## Secondary projects (spec §9)
Deferred detailed evaluation; recorded for selective inspiration only (no code adoption without verification): Paperclip (virtual orgs), agent-orchestrator, awslabs/cli-agent-orchestrator, concord-mcp, vibe-kanban (verify maintenance), Armada, adhdev, squadra, anomalyco/opencode (local+cloud coding agent — also a Phase 7 install target).
