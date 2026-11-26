# Next Actions

Immediate, ordered. Cross-check IMPLEMENTATION_BACKLOG.md.

1. Replace shallow eval clone with full pinned vendor: `git clone https://github.com/open-mercato/cezar vendor/cezar`, checkout `c5385ca4e242e452e0c80e5a6f2e047d4c390f1d`, keep remote name `upstream`.
2. Write root files: README.md, NOTICE (Cezar attribution), AGENTS.md, .gitignore (secrets, *.db, node_modules, .env*), Makefile (doctor/setup/dev/start/stop/status/test/lint/build + device/aws/backup stubs that fail loudly until implemented).
3. `git init`, repo-local `user.name`/`user.email` (no global change), initial commit `chore: bootstrap Shall Control Center (spec, evaluation, ADRs, records)`.
4. Create private repo via GitHub (user-space gh binary install to `tools/bin` if needed; else document manual step as blocker), push `main`. Verify with `git ls-remote`.
5. npm install of vendor/cezar; build; run `scripts/doctor.sh` again; fix node-pty native build if it fails on macOS 27 arm64.
6. Phase 2: design `packages/shall-store` SQLite schema v1 + migrations runner; commit `docs/architecture/DATABASE.md`.
7. Phase 4 slice: run Cezar dev server on :3000, capture first-run screenshot, register findings in PROGRESS + ACCEPTANCE registers.

Rules for any resuming agent: evidence before ✅, $0 spend, no external project access, update CURRENT_CHECKPOINT.md after each milestone.
