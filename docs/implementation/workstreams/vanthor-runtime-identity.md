# VANTHOR-RUNTIME-IDENTITY — Vanthor runtime CLI identity and aliases

Evidence labels: **BUILT** (local commit only), **FIXTURE_TESTED** (local Node tests).
No push, PR, merge, fetch, network call, credential, deploy or live data in this slice.

- Workstream: `VANTHOR-RUNTIME-IDENTITY` (w704)
- Branch: `swarm/vanthor-runtime-identity`
- Base: `ceec52326149c96ffb39345fc14c515e673fa40d`
- Canonical identity: **Vanthor / vanthor** (Arabic: فانثور) · old name: Shall Control Center

## What changed

| File | Change |
| --- | --- |
| `apps/local-runtime/src/vanthorIdentity.js` | NEW. Canonical identity constants, `legacyAliases`, `envAliases`/`resolveEnv`/`resolveEnvEntry`, CLI helpers, `userAgent`. Pure data + pure helpers (no fs, no `process.env` reads, no logging). |
| `apps/local-runtime/bin/vanthor.mjs` | NEW. Thin executable entry point; imports `runCli` from the existing `scripts/shall.mjs`. Canonical command, and the same file is the legacy `shall-control-center` bin alias. |
| `scripts/shall.mjs` | Edited under lead authorization (no other owner). Help/version/status/errors canonical Vanthor; `VANTHOR_*` resolved first with legacy `SHALL_*` fallback; health probe sends the canonical User-Agent; startup-log matcher accepts both names. All commands, exit codes, PID/lock verification and loopback safety checks unchanged. |
| `package.json` | Root name `vanthor`, `displayName: Vanthor`, canonical description, `bin` `vanthor` + `shall-control-center` → `apps/local-runtime/bin/vanthor.mjs`. Version, workspaces, scripts and dependency pins unchanged. |
| `apps/local-runtime/package.json` | Keeps name `@shall/local-runtime` (scope preserved). Canonical description; `bin` `vanthor` + `shall-control-center` → `./bin/vanthor.mjs` so a workspace `npm install` links both names into `node_modules/.bin`. |
| `package-lock.json` | Regenerated metadata only with `npm install --package-lock-only --ignore-scripts --offline --no-audit --no-fund`: root name + the two `bin` records. Dependencies, versions and workspace links unchanged. |
| `apps/local-runtime/test/vanthor-runtime-identity.test.js` | NEW. 11 focused tests (see below). |
| `docs/implementation/workstreams/vanthor-runtime-identity.md` | NEW. This record. |

Not touched: pins, R01 evidence/ledger files, `v3-client`, sidebar, other tests, `scripts/v64-package-helpers.mjs`,
runtime branding modules (`brand.js`/`branding.js`/`app.js`/`server.js`), `docs/guides/OPERATIONS_CLI.md`.

## Identity contract (`vanthorIdentity.js`)

| Export | Value / behaviour |
| --- | --- |
| `productName`, `displayName` | `Vanthor` |
| `uppercase` | `VANTHOR` |
| `machineId` | `vanthor` |
| `arabic` | `فانثور` |
| `tagline` | `Intelligence. Under Your Command.` (founder-approved canonical tagline) |
| `positioning` | `The Unified AI Operating Platform` (canonical positioning) |
| `descriptor` | `Personal AI Engineering Operating System` (former descriptor kept separately; not the canonical tagline) |
| `oldName` | `Shall Control Center` |
| `canonicalIdentity` | frozen object containing the identity values above (productName … oldName) |
| `legacyAliases` | frozen `{ oldName, command: 'shall-control-center', packageName: 'shall-control-center', envPrefix: 'SHALL_', packageScope: '@shall/*' }` |
| `cliCommands` | frozen `['vanthor', 'shall-control-center']` |
| `envPrefix` / `legacyEnvPrefix` | `VANTHOR_` / `SHALL_` |
| `cliInvokedAs(argv1)` | maps a bin name / script path (symlink or `.mjs`) → `{ name, command, canonical, legacy }`; unknown names are not canonical |
| `cliVersionText(version)` | `Vanthor operations CLI <version>` |
| `legacyAliasNotice()` | `shall-control-center is a deprecated compatibility alias for Vanthor; use vanthor instead.` |
| `userAgent(version, comment?)` | `Vanthor/<version>` e.g. `Vanthor/0.1.0 (operations-cli)`; CR/LF/parentheses stripped |

## Environment prefix resolution

- `envAliases('DATA_DIR')` (also accepts `VANTHOR_DATA_DIR` / `SHALL_DATA_DIR`) →
  frozen `['VANTHOR_DATA_DIR', 'SHALL_DATA_DIR']`, canonical first.
- `resolveEnv(env, suffix, fallback?)` → value; `resolveEnvEntry(...)` → `{ key, value, source, canonicalKey, legacyKey }`
  with `source` one of `canonical` | `legacy` | `default` | `unset`.
- **Canonical wins when its own property is present, even when the value is `''`.**
  Explicit empty never falls through to the legacy variable; it resolves to `''` (or the
  caller's default handling, e.g. platform default for `VANTHOR_DATA_DIR`).
- Legacy `SHALL_<suffix>` is used only when the canonical own property is absent;
  prototype properties are ignored; the input object is never mutated or echoed.
- CLI-wired suffixes (allowlist, all in `scripts/shall.mjs`):
  `DATA_DIR`, `STATE_DIR`, `RUN_DIR`, `LOG_DIR`, `HOST`, `PROFILE_CONFIG`.
- **Not aliased (legacy-only):** `SHALL_KEYCHAIN_CHANNEL`, `SHALL_PROFILE_NAME`,
  `SHALL_CHANNEL`, `SHALL_GOOGLE_CLIENT_ID` / `_SECRET` / `_REDIRECT_URI`, and any
  secret-bearing name (`API_TOKEN`, `PASSWORD`, `SECRET`, …). The generic pure helper
  can resolve any suffix, but the CLI never calls it for these. `PORT` and the profile
  file keys (`SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`) are unchanged legacy formats.
- The CLI passes the resolved data dir/host to the child runtime as the legacy
  `SHALL_DATA_DIR` / `SHALL_HOST` variables (existing contract) so `vanthor start` with
  `VANTHOR_DATA_DIR` isolates the same way.

## CLI surface

- `vanthor` — canonical command; `shall-control-center` — deprecated compatibility alias.
  Both root and runtime `bin` entries point at the same file:
  `apps/local-runtime/bin/vanthor.mjs`. `node scripts/shall.mjs ...` keeps working and is
  itself canonicalized.
- `--version` → `Vanthor operations CLI 0.1.0`.
- `--help` / `help [command]` → `Vanthor operations CLI` plus the canonical tagline
  `Intelligence. Under Your Command.` and positioning `The Unified AI Operating Platform`;
  usage lines use `vanthor`;
  documents `VANTHOR_*` first, `SHALL_*` fallback, that explicit empty canonical wins,
  the deprecated alias, and the untouched legacy paths.
- Invoking through the legacy bin alias prints the deprecation notice to **stderr**
  (suppressed for `--json` contracts); stdout and exit codes are identical.
- Human status/start/stop/restart/doctor/error text uses `Vanthor`; error prefix is
  `vanthor:`. JSON field names/shape unchanged.
- Health probe accepts `app` = canonical `Vanthor` or the legacy channel app name
  (`Shall Control Center`, and the packaged `Shall Control Center Dev` rewrite). The
  literal `body.app !== 'Shall Control Center'` predicate is kept verbatim (one occurrence)
  because `scripts/v64-package-helpers.mjs` rewrites exactly that string for the Development
  channel; after that rewrite the staged CLI accepts the channel app name (e.g.
  `Vanthor Dev`) and canonical `Vanthor` (exact matches, no prefix matching).
- `probeHealth` sends `User-Agent: Vanthor/0.1.0 (operations-cli)`.
- Startup-log port matcher accepts a line with `Vanthor` or `Shall Control Center`.
- Exit codes, loopback-only rule, verified-PID signalling, lock behaviour, metadata
  validation, `--force`, timeouts, `--json` redaction all unchanged.

## Compatibility exceptions (deliberately not renamed in this slice)

- `@shall/*` workspace package names/scopes stay as-is (including `@shall/local-runtime`).
- Data/state paths stay `…/shall-control-center/{data,run,logs}`; the platform default
  data dir is unchanged, so existing installations keep their data. Canonical env
  overrides change only variable names, never the location.
- Profile file keys `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`; bundle ids, profile
  names, channel identifiers, Keychain channels and OAuth ids are untouched.
- Runtime brand/health app name (`apps/local-runtime/src/brand.js` → `Shall Control Center`)
  and the server's startup log line (`apps/local-runtime/src/server.js`) are outside this
  slice's ownership and still say the old name; the CLI accepts both. Until that brand
  slice lands, `status --json`/health `app` reports the existing brand value.
- `docs/guides/OPERATIONS_CLI.md` still documents the old invocation/variables (the
  docs/localization workstream owns it); `--help` is authoritative for this slice.
- `scripts/shall.mjs` path and the legacy profile config filename are unchanged.

## Tests and verification (local)

New test file: `apps/local-runtime/test/vanthor-runtime-identity.test.js` (11 tests, all pass):

1. canonical identity constants + legacy aliases; 2. root/runtime package metadata,
root+workspace `bin` targets are the same launcher file, workspaces present, all
workspace names still `@shall/*`, lockfile root metadata consistent; 3. `envAliases`
shape/normalisation/validation; 4. `resolveEnv`/`resolveEnvEntry` precedence, explicit
empty, purity, prototype rows; 5. `resolvePaths`/`resolveHost`/`resolveProfile` prefix
precedence incl. explicit-empty platform default; 6. CLI/USER_AGENT helpers; 7. both
bin names map to the same launcher and `--version` is canonical (real symlink
invocation, deprecation notice on stderr for the legacy name); 8. help/command help is
canonical and documents alias + env precedence; 9. `status --json`/human status with
`VANTHOR_*` precedence, legacy fallback, explicit-empty default, canonical output text;
10. secret env values never printed by help/version/status and secret/selector names
not advertised as aliases; 11. the packaging Development-channel health rewrite needle occurs
exactly once and the rewritten predicate accepts `Vanthor Dev` + `Vanthor`.

Focused run (32 pass, 0 fail):

```bash
node --test \
  apps/local-runtime/test/vanthor-runtime-identity.test.js \
  apps/local-runtime/test/ops-cli.test.js \
  apps/local-runtime/test/v63-runtime-profile.test.js \
  apps/local-runtime/test/v63-diagnostics-api.test.js \
  apps/local-runtime/test/v10-r01-package-version-alignment.test.js
```

`ops-cli.test.js` needed **no edits** (its existing help needles are still present and
the health `app` assertion still matches the unchanged runtime brand). R01 was read-only
and passing. `node --check` on `scripts/shall.mjs`, `vanthorIdentity.js` and
`vanthor.mjs` passes; `npm run secret-scan` passes; `git diff --check` is clean.

Environment note: this worktree had no `node_modules` of its own; the parent repo's
`node_modules` was reachable by Node resolution except for two new workspace packages, so
untracked (gitignored) local symlinks were added under the worktree's `node_modules/@shall`
(`shall-marketplace`, `shall-commercial-terms`) to run the focused tests. Nothing in
`node_modules` is committed. `package-lock.json` was regenerated offline with
`npm install --package-lock-only --ignore-scripts --offline --no-audit --no-fund`.

## Follow-ups (not in this slice)

- Runtime brand/health app name + startup log identity once the brand workstream lands;
  then the `probeHealth` legacy acceptance can be reduced or keep both for compat.
- Update `docs/guides/OPERATIONS_CLI.md` (docs/localization owner) for `vanthor`,
  `VANTHOR_*` precedence and the deprecated alias.
- Packaging helper's Development-channel rewrite of the health predicate and its
  `appName` literal must be reconciled with the brand slice before packaging is re-run.
