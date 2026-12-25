# VANTHOR-RUNTIME-IDENTITY — Vanthor runtime CLI identity and aliases

Evidence labels: **BUILT** (local commit only), **FIXTURE_TESTED** (local Node tests).
No push, PR, merge, fetch, network call, credential, deploy or live data in this slice.

**Follow-up `VANTHOR-VSA-FIXES` (branch `swarm/vanthor-vsa-fixes`, base `070265cf`):** VSA-F3 defence-in-depth — `envAliases`/`resolveEnv*` are now default-deny via the explicit `SAFE_ENV_ALIAS_SUFFIXES` allowlist, and the secret/stable-identity classifier is shared with `vanthorDataCompat`. See the security-audit addendum and the env section below.

- Workstream: `VANTHOR-RUNTIME-IDENTITY` (w704)
- Branch: `swarm/vanthor-runtime-identity`
- Base: `ceec52326149c96ffb39345fc14c515e673fa40d`
- Canonical identity: **Vanthor / vanthor** (Arabic: فانثور) · old name: Shall Control Center

## What changed

| File | Change |
| --- | --- |
| `apps/local-runtime/src/vanthorIdentity.js` | NEW. Canonical identity constants, `legacyAliases`, `envAliases`/`resolveEnv`/`resolveEnvEntry`, CLI helpers, `userAgent`, and the health app-name allowlist (`channelAppNames`, `legacyChannelAppNames`, `acceptedHealthAppNames`, `isAcceptedHealthAppName`). Pure data + pure helpers (no fs, no `process.env` reads, no logging). |
| `apps/local-runtime/bin/vanthor.mjs` | NEW. Thin executable entry point; imports `runCli` from the existing `scripts/shall.mjs`. Canonical command, and the same file is the legacy `shall-control-center` bin alias. |
| `scripts/shall.mjs` | Edited under lead authorization (no other owner). Help/version/status/errors canonical Vanthor; `VANTHOR_*` resolved first with legacy `SHALL_*` fallback; health probe sends the canonical User-Agent and accepts canonical/channel/legacy app labels via `isAcceptedHealthAppName`; `parsePortFromServerLog` (exported) accepts canonical/channel/legacy startup-log labels. All commands, exit codes, PID/lock verification and loopback safety checks unchanged. |
| `package.json` | Root name `vanthor`, `displayName: Vanthor`, canonical description, `bin` `vanthor` + `shall-control-center` → `apps/local-runtime/bin/vanthor.mjs`. Version, workspaces, scripts and dependency pins unchanged. |
| `apps/local-runtime/package.json` | Keeps name `@shall/local-runtime` (scope preserved). Canonical description; `bin` `vanthor` + `shall-control-center` → `./bin/vanthor.mjs` so a workspace `npm install` links both names into `node_modules/.bin`. |
| `package-lock.json` | Regenerated metadata only with `npm install --package-lock-only --ignore-scripts --offline --no-audit --no-fund`: root name + the two `bin` records. Dependencies, versions and workspace links unchanged. |
| `apps/local-runtime/src/server.js` | Integration follow-up (lead-authorized): startup and shutdown log labels print `brand.appName` from `createApp()` (Vanthor, Vanthor Dev or the legacy equivalent) instead of hard-coded `Shall Control Center`. Log/display identity only — env identifiers, loopback rule, port fallback and shutdown remain untouched. |
| `apps/local-runtime/test/ops-cli.test.js` | Direct CLI test update (reported): the health `app` assertion now compares to `loadBrand(dataDir).appName`, so it holds before and after the UI-brand slice sets `brand.appName='Vanthor'`. |
| `apps/local-runtime/test/vanthor-runtime-identity.test.js` | NEW. 14 focused tests after the VSA-F3 follow-up (see below). |
| `docs/implementation/workstreams/vanthor-runtime-identity.md` | NEW. This record. |

Not touched by this workstream: pins, R01 evidence/ledger files, `v3-client`, sidebar, `scripts/v64-package-helpers.mjs`,
`brand.js`/`branding.js`/`app.js` (owned by the UI-brand slice), `docs/guides/OPERATIONS_CLI.md`.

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
| `SAFE_ENV_ALIAS_SUFFIXES` | frozen six-suffix allowlist for `envAliases`: `DATA_DIR`, `STATE_DIR`, `RUN_DIR`, `LOG_DIR`, `HOST`, `PROFILE_CONFIG` |
| `STABLE_IDENTITY_ENV_SUFFIXES` | frozen stable-identity selectors (`KEYCHAIN_CHANNEL`, `PROFILE_NAME`, `CHANNEL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`); shared with `vanthorDataCompat` |
| `isSecretEnvSuffix(spec)` / `classifyEnvSuffix(spec)` | name-only `secret` / `stable-identity` / `aliasable` classification shared with `vanthorDataCompat`; accepts a bare or prefixed suffix and never reads an env value |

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
  secret-bearing name (`API_TOKEN`, `PASSWORD`, `SECRET`, …).
- **Default-deny allowlist (VSA-F3):** `envAliases` / `resolveEnv` / `resolveEnvEntry`
  refuse with a `TypeError` (before touching any env object or value) every suffix
  outside the explicit frozen `SAFE_ENV_ALIAS_SUFFIXES` allowlist — exactly the six CLI
  suffixes above. `isSecretEnvSuffix` / `classifyEnvSuffix` provide the name-only
  classifier shared with `vanthorDataCompat`; `envAliases` additionally gates on the
  allowlist. `PORT` and the profile file keys (`SHALL_ROOT`, `SHALL_NODE_BIN`,
  `SHALL_PORT`) are unchanged legacy formats and are not aliasable through this helper.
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
- Health probe accepts `app` in the exact allowlist `Vanthor`, `Vanthor Dev`,
  `Vanthor Beta`, `Shall Control Center`, `Shall Control Center Dev`,
  `Shall Control Center Beta`. The literal `body.app !== 'Shall Control Center'`
  predicate is kept verbatim (one occurrence) because `scripts/v64-package-helpers.mjs`
  rewrites exactly that string for the Development channel; `Vanthor Dev` is also in
  the allowlist, so the staged CLI accepts both canonical and channel names.
- `probeHealth` sends `User-Agent: Vanthor/0.1.0 (operations-cli)`.
- Startup-log port matcher accepts a line with `Vanthor` or `Shall Control Center`.
- Exit codes, loopback-only rule, verified-PID signalling, lock behaviour, metadata
  validation, `--force`, timeouts, `--json` redaction all unchanged.


## Health-label compatibility (integration follow-up after w703)

The UI-brand slice sets `brand.appName = 'Vanthor'`, so `/api/v1/health` returns
`app: 'Vanthor'`. This follow-up makes health and log labels accept canonical
channel variants while keeping legacy labels accepted during upgrade:

- `vanthorIdentity.js` exports `channelAppNames` (`Vanthor`, `Vanthor Dev`,
  `Vanthor Beta`), `legacyChannelAppNames` (`Shall Control Center`, `Shall Control
  Center Dev`, `Shall Control Center Beta`), `acceptedHealthAppNames` and
  `isAcceptedHealthAppName(value)` — exact matches only, unknown labels rejected.
- `scripts/shall.mjs` `probeHealth` uses `isAcceptedHealthAppName(body.app)` plus the
  single legacy literal `body.app !== 'Shall Control Center'` kept for the packaging
  helper's Development rewrite. `body.status === 'ok'` is still required.
- `scripts/shall.mjs` `parsePortFromServerLog` (now exported for tests) accepts the
  startup line with `Vanthor` (covers `Vanthor Dev`/`Vanthor Beta`) or legacy
  `Shall Control Center`; the line must still contain `(bound ` and a URL port.
- `apps/local-runtime/src/server.js` startup and shutdown log lines print
  `brand.appName` from `createApp()` (e.g. `Vanthor → http://…`, `Vanthor Dev → http://…`)
  instead of a hard-coded label. This is log/display identity only: remote-bind
  refusal, `SHALL_HOST`/`SHALL_ALLOW_REMOTE`/`SHALL_API_TOKEN`, port fallback and
  shutdown logic are unchanged.
- `apps/local-runtime/test/ops-cli.test.js` compares health `app` to
  `loadBrand(dataDir).appName` (raised to lead as the one direct-CLI test edit).
- Packaging contract kept: stable `scripts/shall.mjs` still contains exactly ONE
  occurrence of `body.app !== 'Shall Control Center'` and no `Shall Control Center Dev`
  literal. w708's Development rewrite turns it into `body.app !== 'Vanthor Dev'`;
  the allowlist already accepts `Vanthor Dev`, so the staged Dev CLI accepts `Vanthor`
  and `Vanthor Dev` (plus the other allowlisted labels).
- Verified by temporary local simulation (reverted, not committed): with
  `brand.appName='Vanthor'` the four focused files pass 27/27; with
  `brand.appName='Vanthor Dev'` `ops-cli.test.js` passes 6/6. `brand.js` itself is
  owned by w703 and is not changed on this branch.

## Compatibility exceptions (deliberately not renamed in this slice)

- `@shall/*` workspace package names/scopes stay as-is (including `@shall/local-runtime`).
- Data/state paths stay `…/shall-control-center/{data,run,logs}`; the platform default
  data dir is unchanged, so existing installations keep their data. Canonical env
  overrides change only variable names, never the location.
- Profile file keys `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`; bundle ids, profile
  names, channel identifiers, Keychain channels and OAuth ids are untouched.
- `brand.js`/`app.js` branding and the resulting health `app` value are owned by the
  UI-brand slice (w703, set to `Vanthor`); this branch keeps the base `brand.js` until
  integration. The server log now follows whatever `brand.appName` is; the CLI accepts
  the canonical family, the legacy family and the base value (the health app-name
  helper is tested for all three families).
- `docs/guides/OPERATIONS_CLI.md` still documents the old invocation/variables (the
  docs/localization workstream owns it); `--help` is authoritative for this slice.
- `scripts/shall.mjs` path and the legacy profile config filename are unchanged.

## Tests and verification (local)

New test file: `apps/local-runtime/test/vanthor-runtime-identity.test.js` (14 tests after the VSA-F3 follow-up, all pass):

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
not advertised as aliases; 11. the packaging Development-channel health rewrite needle
occurs exactly once, the stable source has no legacy Dev literal, and the allowlist +
rewritten predicate accept `Vanthor Dev` + `Vanthor`; 12. the health app-name allowlist
accepts canonical channel variants + legacy names and rejects unknown values;
13. `server.js` log lines use `brand.appName` and the exported CLI log-port parser
accepts all canonical/legacy families.
14. (VSA-F3) `envAliases` default-deny: exactly the six `SAFE_ENV_ALIAS_SUFFIXES` alias;
secret-like and stable-identity suffixes throw `TypeError`; unlisted non-secret suffixes
throw; refusal happens before any env object/value is read (Proxy read counter = 0).

Focused run (27 pass, 0 fail; plus 7 R01 tests = 34 pass in the 5-file run):

```bash
node --test \
  apps/local-runtime/test/vanthor-runtime-identity.test.js \
  apps/local-runtime/test/ops-cli.test.js \
  apps/local-runtime/test/v63-runtime-profile.test.js \
  apps/local-runtime/test/v63-diagnostics-api.test.js \
  apps/local-runtime/test/v10-r01-package-version-alignment.test.js
```

`ops-cli.test.js` needed one health-assertion edit after the brand slice (noted above);
its help needles are unchanged. R01 was read-only and passing. `node --check` on
`scripts/shall.mjs`, `server.js`, `vanthorIdentity.js`, `vanthor.mjs` and the tests
passes; `npm run secret-scan` passes; `git diff --check` is clean.

Environment note: this worktree had no `node_modules` of its own; the parent repo's
`node_modules` was reachable by Node resolution except for two new workspace packages, so
untracked (gitignored) local symlinks were added under the worktree's `node_modules/@shall`
(`shall-marketplace`, `shall-commercial-terms`) to run the focused tests. Nothing in
`node_modules` is committed. `package-lock.json` was regenerated offline with
`npm install --package-lock-only --ignore-scripts --offline --no-audit --no-fund`.

## Follow-ups (not in this slice)

- Merge order: w703 (`brand.js` appName `Vanthor`) and this branch together. Other
  tests that still assert `health.app === 'Shall Control Center'` outside my scope
  (`app.test.js`, `v7-p010-release-provenance-runtime.test.js`, package tests) must
  be updated by their owners / integration.
- Once all installations are on Vanthor labels, the legacy `Shall Control Center`
  family can be dropped from `acceptedHealthAppNames`.
- Update `docs/guides/OPERATIONS_CLI.md` (docs/localization owner) for `vanthor`,
  `VANTHOR_*` precedence and the deprecated alias.
- Packaging helper's Development-channel rewrite of the health predicate and its
  `appName` literal must be reconciled with the brand slice before packaging is re-run.
