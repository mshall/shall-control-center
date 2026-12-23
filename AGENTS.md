# AGENTS.md — Instructions for AI Coding Agents Working in This Repository

You are working on **Shall Control Center**, a local-first personal AI Engineering Operating System.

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
- `packages/` — Shall extension modules (`shall-*`) and reused upstream packages
- `infrastructure/` — local / aws / private-network definitions
- `tests/` — unit / integration / e2e / security / benchmarks / recovery
- `docs/` — implementation records, evaluation, architecture, guides
- `scripts/` — operational scripts (`doctor.sh` …)
- `reports/` — generated reports (environment, benchmarks, delivery)

## Verification

Run `scripts/doctor.sh` for environment state, `make test` before committing functional changes.

## Founder decision governance (permanent, founder policy 23 Dec 2026; binding for every agent)
- Canonical text: [`_docs/governance/FOUNDER_DECISION_GOVERNANCE.md`](https://github.com/mshall/kiorly-clinic/blob/main/_docs/governance/FOUNDER_DECISION_GOVERNANCE.md) in `mshall/kiorly-clinic`; register: `_docs/architecture-hardening/FOUNDER_PENDING_DECISIONS.md` there.
- Decide routine reversible engineering choices yourself inside approved architecture, quality, security and financial policy; do not escalate them.
- Founder approval is mandatory for: material security policy changes, privileged infrastructure access changes, new financial commitments, production launch authorization, material commercial strategy changes, regulatory or clinical risk acceptance, irreversible infrastructure or data deletion, material weakening of quality or security controls.
- A pending decision blocks only its dependent workstream; independent work continues.
- Register statuses: Approved, Pending Approval, In Progress, Implemented, Verified, Closed, Blocked. Founder approval alone never means implemented; closing needs measurable evidence and independent verification.
- Never expose root credentials, MFA codes or unrestricted admin sessions to agents.
