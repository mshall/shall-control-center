# Contributing to Vanthor

Vanthor is currently a private project. Before contributing:

- Read `AGENTS.md`, `docs/guides/vanthor-identity.md`, `docs/implementation/CURRENT_CHECKPOINT.md`, `docs/implementation/REQUIREMENTS_TRACEABILITY.md` and `docs/guides/SECURITY_AND_PRIVACY.md`.
- Never commit credentials, tokens, runtime databases/WAL, logs, personal paths or confidential project data. Use synthetic fixtures.
- Keep the $0 additional-spending default: categories C–F stay disabled unless a scoped expiring owner authorization exists.
- Do not access unrelated private repositories/projects. Do not scan arbitrary personal directories.
- One authoritative engineering task model; do not add competing schedulers/stores/model registries without an ADR.
- Preserve vendored Cezar attribution/license; avoid unnecessary changes in `vendor/cezar`.
- Never force-push. Preserve uncommitted user work. Use focused branches/worktrees where applicable.
- Use the canonical product name **Vanthor** (Arabic **فانثور**) in user-facing copy. Legacy names are compatibility aliases only; never rename stable packages, commands, routes, data paths or security identifiers as part of branding — see `docs/guides/vanthor-identity.md`.

## Verify before proposing a change

```bash
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
node scripts/secret-scan.mjs
```

Update tests and `docs/implementation/CURRENT_CHECKPOINT.md`/traceability when behavior changes. A zero exit code or generated answer is not evidence of task completion; add task-specific verification.
