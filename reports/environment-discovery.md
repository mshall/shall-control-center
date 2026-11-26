# Environment Discovery Report

**Date:** 2026-11-26 · **Machine:** Shall Control Center bootstrap host
**Reusable command:** `scripts/doctor.sh`

## Hardware and Operating System

| Item | Observed value |
|---|---|
| macOS | 27.0.1 (build 26A434) |
| Architecture | arm64 (Apple Silicon) |
| CPU | Apple M5 Pro |
| Unified memory | 64 GiB (68,719,476,736 bytes) |
| Disk | 926 GiB total, ~396 GiB available on `/` |

Spec stated "MacBook Pro M5, 64 GB" — confirmed (M5 Pro variant).

## Development Toolchain

| Tool | Status | Version / Path |
|---|---|---|
| git | ✅ installed | 2.54.0 (Apple Git-157), `/usr/bin/git` |
| node | ✅ installed | v24.22.1 (Kimi Desktop bundled runtime on PATH) |
| npm | ✅ installed | 11.12.1 |
| Docker | ✅ installed | 29.9.3 (`/usr/local/bin/docker`) + Docker.app |
| AWS CLI | ✅ installed | 2.34.45 arm64 (`/usr/local/bin/aws`) |
| Xcode | ✅ installed | /Applications/Xcode.app |
| Homebrew | ❌ not installed | Requires admin; deferring — preferring user-space installs |
| gh (GitHub CLI) | ❌ not on PATH | gh config exists at `~/.config/gh` (user `mshall`); installing user-space binary |
| pnpm / bun | ❌ not installed | Not required yet; npm workspaces suffice |
| Azure CLI / gcloud | ❌ not installed | Not required for bootstrap (spec §12: don't install every cloud CLI) |
| Terraform / OpenTofu | ❌ not installed | Deferred to Phase 17 (AWS IaC) |
| Ollama | ❌ not installed | Phase 7 (Local AI) — install via official script (user-space, no admin) |
| OpenCode | ❌ not installed | Phase 7 — npm user install possible |
| Apple MLX (mlx-lm) | ❌ not installed | Phase 7 — pip user install |
| claude / cursor / codex / kimi CLIs | ❌ not on PATH | Desktop apps present (Claude.app, Cursor.app, ChatGPT.app, Kimi.app). CLI availability to be re-verified in Phase 8 |

## GitHub Authentication

- SSH: ✅ `ssh -T git@github.com` succeeds as user **mshall** (key `~/.ssh/id_ed25519`).
- gh CLI config present at `~/.config/gh` for user `mshall` (git_protocol: ssh).
- Ownership unambiguous → creation of private repo `mshall/shall-control-center` authorized per spec §13.

## Notes and Constraints

- No global `git config user.name` / `user.email` — set repo-local identity during git init (no global config changes, per spec §12).
- No admin/sudo used anywhere in bootstrap. All missing dependencies will use user-space installs (tarballs, npm -g with user prefix, pip --user, official scripts).
- $0.00 additional spending policy enforced: no paid APIs, no paid infrastructure, no new subscriptions.
- Existing external private projects were NOT accessed, cloned, or scanned (spec §5).
