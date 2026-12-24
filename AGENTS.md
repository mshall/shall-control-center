# AGENTS.md — Instructions for AI Coding Agents Working in This Repository

You are working on **Vanthor** (Arabic-localized: **فانثور**), **The Unified AI Operating Platform** — a local-first, provider-agnostic AI operating platform. Its tagline is **Intelligence. Under Your Command.**

**Naming and compatibility:** legacy names — “Shall Control Center” and “Shall” — are compatibility aliases only, retained for historical records and stable identifiers. The canonical CLI is `vanthor`; `shall-control-center` is a deprecated compatibility alias and `node scripts/shall.mjs …` still works. CLI configuration variables use canonical `VANTHOR_DATA_DIR`, `VANTHOR_STATE_DIR`, `VANTHOR_RUN_DIR`, `VANTHOR_LOG_DIR`, `VANTHOR_HOST` and `VANTHOR_PROFILE_CONFIG`, with the legacy `SHALL_DATA_DIR`, `SHALL_STATE_DIR`, `SHALL_RUN_DIR`, `SHALL_LOG_DIR`, `SHALL_HOST` and `SHALL_PROFILE_CONFIG` names accepted as fallback only when the canonical variable is absent (a canonical variable that is present wins, even when empty). Only those six variables are aliased. Never bulk-rename identifiers: `@shall/*` workspace packages/scopes, data paths (e.g. `~/Library/Application Support/shall-control-center/`), `scripts/shall.mjs`, routes, wire formats, bundle/profile ids and legacy-only security identifiers — `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, `x-shall-token` / `X-Shall-Api-Token`, `x-shall-runtime` — remain unchanged; no `VANTHOR_*` security aliases exist. `SHALL_ROOT`, `SHALL_NODE_BIN` and `SHALL_PORT` remain profile-file keys; `PORT` and `SHALL_COCKPIT_AUTOSTART` are unchanged. No data migration is required for the name change. See `docs/guides/vanthor-identity.md` and `docs/guides/OPERATIONS_CLI.md`. Preserve historical/audit/evidence records and legacy brand assets (`brand/shall-53B/`, `brand/shall-logo/`); current visual identity lives in `brand/vanthor/`. The root package name is `vanthor` (bins `vanthor` and deprecated `shall-control-center`).

## Read first (in order)

1. `docs/implementation/CURRENT_CHECKPOINT.md`
2. `docs/implementation/NEXT_ACTIONS.md`
3. `docs/implementation/ARCHITECTURE_DECISIONS.md`
4. `docs/implementation/BLOCKERS.md`
5. `docs/implementation/REQUIREMENTS_REGISTER.md`

The authoritative product specification is `docs/implementation/MASTER_SPECIFICATION.md` (172 sections).

## Hard rules

- **$0 additional spending.** Never enable paid APIs, cloud AI platforms, cloud workers, or cloud GPU. Categories C–F stay disabled without a scoped, expiring human authorization (ADR-004).
- **No external project access.** Do not discover, clone, scan or modify the owner's other private projects (spec §5).
- **Evidence before completion.** Never mark work done without verifiable evidence; update `docs/implementation/ACCEPTANCE_REGISTER.md`.
- **Checkpoint after every milestone**: update `CURRENT_CHECKPOINT.md`, `IMPLEMENTATION_PROGRESS.md`, `NEXT_ACTIONS.md`.
- **Never commit secrets**: no tokens, keys, `.env`, runtime databases, or unredacted logs.
- **Never force-push.** Do not overwrite user changes.
- **Provider compliance** (spec §40): do not bypass rate limits, spoof client identity, or disguise automation. Where unattended execution is not permitted, use durable queued handoffs.
- **One scheduler.** Cezar's task engine is the only authoritative task store; do not create competing schedulers, task stores or model registries.

## Layout

- `vendor/cezar` — pinned MIT upstream (remote `upstream`); modify only via reviewed patches
- `apps/` — applications (web, local-runtime, remote-relay)
- `packages/` — Vanthor extension modules (`shall-*`; stable compatibility package names) and reused upstream packages
- `infrastructure/` — local / aws / private-network definitions
- `tests/` — unit / integration / e2e / security / benchmarks / recovery
- `docs/` — implementation records, evaluation, architecture, guides
- `scripts/` — operational scripts (`doctor.sh` …)
- `reports/` — generated reports (environment, benchmarks, delivery)

## Verification

Run `scripts/doctor.sh` for environment state, `make test` before committing functional changes.
