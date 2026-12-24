# Security Policy — Vanthor

This is a private, local-first Vanthor project; do not open a public issue containing vulnerability details, credentials, private paths or project data.

Report security concerns to the repository owner through GitHub private vulnerability reporting for `mshall/shall-control-center` (or an agreed private channel). Include: affected version/commit, reproduction with synthetic data, impact, and suggested mitigation. Never include live secrets/cookies/patient or customer information.

## Naming and stable security identifiers

**Vanthor** is the product name; the legacy name “Shall Control Center” is a compatibility alias only. **Security identifiers are explicitly unchanged and legacy-only**: `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE`, `SHALL_BACKUP_PASSPHRASE`, the headers `x-shall-token` / `X-Shall-Api-Token`, and `x-shall-runtime` keep their names and meaning; no `VANTHOR_*` security aliases are implemented. Never rename or “rebrand” them in documentation, configuration or code; they are the protection boundary for existing installs. The CLI configuration overrides use canonical `VANTHOR_*` names with `SHALL_*` fallback only for the six names documented in [`OPERATIONS_CLI.md`](docs/guides/OPERATIONS_CLI.md); secret-bearing names and headers are never aliased. See [`docs/guides/vanthor-identity.md`](docs/guides/vanthor-identity.md).

## Security defaults

- Local runtime binds `127.0.0.1`; remote bind requires `SHALL_ALLOW_REMOTE=1` + `SHALL_API_TOKEN`.
- Set `SHALL_API_TOKEN` for stronger local API protection (send `Authorization: Bearer …` or `x-shall-token`). The web shell's full token-authenticated flow is not yet complete.
- Paid APIs/cloud workers/GPUs are disabled at $0; do not bypass policy gates.
- Agent tools are restricted to registered repository/worktree roots; `.git`, credential/env paths and symlink escapes are blocked.
- Public visibility is not approved; do not publish history/screenshots/data.

See `docs/guides/SECURITY_AND_PRIVACY.md` for implemented controls and remaining risks.
