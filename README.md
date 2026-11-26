# Shall Control Center

**Personal AI Engineering Operating System** — multi-provider AI engineering · hybrid local/cloud intelligence · virtual engineering organizations · secure remote device execution · multi-cloud management · persistent project intelligence · technology-aware benchmarking · disaster recovery · safe self-development.

Local-first, provider-agnostic, model-agnostic, $0-additional-spending by default. Built on the MIT-licensed [Cezar](https://github.com/open-mercato/cezar) foundation (vendored, pinned — see `NOTICE`).

## Status

**Operational (Mode A standalone local).** 78/78 tests green across 13 suites. Verified capabilities:

- Branded shell + TipTap Command Center + PWA (`make dev` → http://localhost:3000)
- 3 local models benchmarked with executable Node.js fixtures (qwen3-coder:30b 83/100, qwen2.5-coder:7b 67/100, gpt-oss:20b 50/100)
- Gated task dispatch to authenticated providers (codex + claude verified), classification + policy + eligibility gates in code
- Guarded Kanban workflow, approvals with tamper protection, provider-independent engineering memory
- Mode B private remote relay (device-signature auth, tailnet-only bind)
- Encrypted backups with verified restoration

See:
- `docs/implementation/CURRENT_CHECKPOINT.md` — where work stands and how to resume
- `docs/implementation/ACCEPTANCE_REGISTER.md` — evidence per capability
- `docs/guides/PRIVATE_REMOTE_ACCESS.md` — phone/tablet access setup
- `DELIVERY.md` — delivery record and known limitations

## Quick start

```bash
make doctor   # environment diagnostics (read-only)
make setup    # install dependencies (user-space, no admin)
make dev      # start local app at http://localhost:3000
make test     # automated tests (all suites)
make backup   # encrypted backup (set SHALL_BACKUP_PASSPHRASE first)
```

## Principles (non-negotiable)

- **$0.00 additional spending** — paid APIs, cloud AI platforms, cloud workers and cloud GPU are disabled until explicitly authorized through a scoped, expiring confirmation.
- **Local-first** — fully operational standalone; AWS relay and private networking are optional remote-access modes.
- **Provider independence** — Kimi, Claude, Cursor, Codex, OpenCode and local models are replaceable execution engines; authoritative state lives in Shall Control Center.
- **No fabrication** — nothing is reported complete without verification evidence.
- **Privacy** — private, invitation-only; tenant/project isolation enforced in the data layer, not the frontend.
