# Vanthor — Delivery Record

> **Historical record (2026-11-26, CP-2026-11-26-015).** This delivery record is preserved from the legacy documentation set. Its dated verification results, repository names and identifiers are unchanged; the legacy name appears only as a compatibility alias for stable identifiers and historical records. Current naming, language usage and compatibility rules are in [`docs/guides/vanthor-identity.md`](docs/guides/vanthor-identity.md).

**Date:** 2026-11-26 · **Checkpoint:** CP-2026-11-26-015 · **Repo:** https://github.com/mshall/shall-control-center (private)

## Verification summary

- **78/78 automated tests green** across 13 workspace suites (store, identity, policy, device, inference, discovery, benchmarks, classification, knowledge, flow, agents, backup, remote, runtime).
- Cezar upstream unit suite: 53 pass / 0 fail / 1 skipped.
- Live-verified: shell HTTP 200, models API from real catalog, device agent e2e, remote relay e2e (signed 200 / unsigned 401 / public bind refused), real codex dispatch through all gates with durable checkpoint, encrypted backup + restoration test PASSED.

## Delivered capability (all with evidence in docs/implementation/ACCEPTANCE_REGISTER.md)

| Area | State |
|---|---|
| Local runtime, branded shell, PWA, TipTap Command Center | ✅ operational |
| Canonical store, identity/RBAC, policy engine ($0 default) | ✅ operational |
| Data classification enforcement (§135), approvals with tamper protection | ✅ operational |
| Device enrollment, heartbeats, durable leases, opt-in launchd agent | ✅ operational |
| Local inference: Ollama user-space, 3 models benchmarked (verified scores) | ✅ operational |
| Model discovery + eligibility gates + weighted scoring (§59–§62) | ✅ operational |
| Provider adapters: codex + claude authenticated and unattended-verified | ✅ operational |
| Engineering memory (§86–§88, self-applied) + guarded Kanban (§163) | ✅ operational |
| Virtual engineering org (roles, hierarchy, assignments, §97) | ✅ operational |
| Private remote access Mode B (tailnet-only, device-signed) | ✅ relay verified — Tailscale app install is a user step |
| Encrypted backups + restoration test | ✅ local + off-device (private GitHub repo `shall-control-center-backups`); owner-held passphrase handed over (§144) |
| AWS relay (Mode C) | ⛔ gated — requires §31 free-tier assessment + explicit owner approval ($0 rules) |
| Multi-cloud, pilots, advanced UI polish | ⬜ backlog |

## Known limitations (honest register)

1. **Claude login expires 2026-12-24** (OAuth) — re-login will be needed; the shell checklist surfaces provider auth state.
2. **Qwen3-Coder-Next (80B) is ineligible on this Mac** under the 16 GiB reserve policy; recorded in the eligibility audit.
3. **Benchmark suite is Node.js-focused** (3 fixtures, 8 checks) per §70 priority; §71 broader catalog is backlog.
4. **Hardware disaster recovery** — RESOLVED 2026-11-26: encrypted backup restored successfully in a clean-room test; off-device copy in private repo `mshall/shall-control-center-backups` (sha256-verified); recovery passphrase handed to the owner for password-manager storage (never stored on the machine, §144). Remaining: recurring backup cadence is manual (run `make backup`).
5. Cezar cockpit rebrand deferred (vendored upstream app; the branded shell is the primary UI).

## Resume / handover

Any agent resumes from `docs/implementation/CURRENT_CHECKPOINT.md` → `NEXT_ACTIONS.md` → `BLOCKERS.md`, then runs `scripts/doctor.sh`. Hard rules in `AGENTS.md`.
