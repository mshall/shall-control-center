# Changelog

## Unreleased — 2026-12-21 maturation slice

- Enforced explicit project execution context; removed active-project override from prompt execution.
- Replaced process-local prompt queue with durable leased scheduler, concurrency/per-project fairness, heartbeat, crash recovery and cooperative cancellation.
- Added fail-closed repository/worktree directory resolution and running-source self-modification guard.
- Added controlled local coding-agent loop with validated tools, path/symlink boundaries, argv allowlist, real diff/tests and verification evidence.
- Removed automatic `done` transition on provider zero-exit or model answer; added verification/checkpoint evidence and replay dedupe.
- Added task/agent/policy-driven role selection instead of hardcoded backend role.
- Added loopback binding, host/origin trust fence, optional API token and security headers.
- Added explicit project scoping for prompts/attachments and DeepSeek handoffs.
- Moved live SQLite/attachments from iCloud source data to machine-local application-support via verified reversible migration.
- Added read-only installed-agent discovery, checkbox onboarding persistence and DeepSeek manual handoff workflow/UI/API.
- Added idempotent Shall workspace registration script, CI secret scan, Dependabot and release verification workflow.
- Added tests for the above; suite 215/215 green. Many advanced UI/routing/failover/worktree capabilities remain roadmap items — see `docs/implementation/RELEASE_READINESS.md`.
