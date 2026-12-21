# V6.5 §5/6 + V6.4 §8 — plugin catalog/adapter/action HTTP API and safe updates HTTP API

**Status:** BUILT · FIXTURE_TESTED + REAL_ENGINE_TESTED (HTTP in-process, temp roots only) · not merged, not pushed
**Branch:** `swarm/v65-plugin-update-api` · **Base:** `c994362` · **Worktree:** `.worktrees/worker-60-plugin-update-api`
**Worker:** `w60-plugin-update-api` (`w60`) · **As of:** 2026-12-21 (Asia/Dubai)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-plugin-update-api`

> **Headline:** `app.js` now serves `/v3/pluginDiscover.js`, `/v3/updateCenter.js` and `/v3/logoMotion.js`; exposes the offline 40-entry plugin catalog, honest local-only adapter status (real health, bounded/cached, zero vendor traffic), and permission-gated read-only local actions; and wraps the existing `scripts/shall-updates.mjs` engine with status/check/preview/apply/rollback/channel routes driven by server-side config and a real `prompt_runs` active-task probe. No other existing file was edited.

## Files changed (scope)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/app.js` | Static module routes; plugin catalog/status/action routes; updates routes; imports of merged catalog/adapter/update-policy modules; optional `createApp` test seam (`pluginAdapters`, `pluginHealthTimeoutMs`, `pluginHealthCacheTtlMs`). |
| `apps/local-runtime/test/v65-plugin-update-api.test.js` | **New** — 8 HTTP tests (8/8 pass) covering static serving, catalog, status honesty/network absence/timeout/cache, action gates, update config/auth fences and a real temp-root engine flow. |
| `docs/implementation/workstreams/v65-plugin-update-api.md` | **New** — this handoff. |

No edits to `v3-client.js`, `v3-shell.js`, Swift, other docs, package manifests, lockfiles, migrations, credentials or settings. No merge, push or `main` edit.

## Static modules (lead/w61 contract)

All three are read once at module load and served verbatim (zero-import browser-safe ESM):

| Route | Source | Headers |
| --- | --- | --- |
| `GET /v3/pluginDiscover.js` | `src/pluginDiscover.js` | `content-type: text/javascript; charset=utf-8`, `cache-control: no-cache` |
| `GET /v3/updateCenter.js` | `src/updateCenter.js` | same |
| `GET /v3/logoMotion.js` | `src/logoMotion.js` | same |

They are not `/api/` routes, so the optional `SHALL_API_TOKEN` data-API fence does not block module imports.

## Plugin APIs

All JSON responses below are set `cache-control: no-store`; route-level errors are `{error, code}`. All three routes sit behind the existing local-owner trust fence (loopback host, origin/cross-site, self-asserted identity header rejection, optional `SHALL_API_TOKEN`) — no legacy fence was weakened and no new session gate was invented.

### `GET /api/v1/plugins/catalog`

`{ version, asOf, count, entries }` — exactly `CATALOG_VERSION` (`6.5.0`), `CATALOG_AS_OF` (`2026-12-21`), `40` and the merged `CATALOG_ENTRIES` (deep-equal to `getCatalogSnapshot().entries`). Entries already carry `group` / `groupLabel` hints (8 groups) for `pluginDiscover`. Registered **before** the older `GET /api/v1/plugins/:id` route so `catalog` is not captured as an id.

### `GET /api/v1/plugins/adapters/status`

`{ records, tools }`.

- `records` contains **only the seven local adapters** (`git`, `playwright`, `sqlite`, `docker`, `kubernetes`, `blender`, `ollama`). The 33 cloud/SaaS entries are deliberately absent: no credential exists, no vendor was contacted, and `pluginDiscover` keeps their catalog verification snapshot instead of showing an invented live status.
- Each record: `{enabled, installed, health, checkedAt, credential, connectedAs, limitations, blockedActionIds, canDisconnect, lastOperation, state}` plus derived display fields `detail`, `remedy`, `source`, `liveVerified`, `asOf`.
  - `enabled` / `installed` come from the real `PluginService` row (`plugins` table). Built-in adapters are **not auto-installed or auto-enabled**.
  - `health` is the actual `adapter.healthCheck()` envelope (`{ok:true,data}` or `{ok:false,error:{code,message,remedy,…}}`), run concurrently for all seven adapters with an abort/race deadline (default **2500 ms**) and a short cache (default **30 s**, in-flight requests deduplicated). A timed-out probe is reported as `{ok:false,error:{code:'timeout',…}}`; it is never turned into success.
  - Probes are read-only local checks: `git --version`, `docker info --format`, `kubectl version --client` + `kubectl config current-context`, `node:sqlite` import, Playwright module/executable resolution, `blender --version`, Ollama loopback discovery. No provider network fetch occurs; the only possible fetch is Ollama on loopback (`127.0.0.1:11434`). There is no credential read/write and no owner-data write.
  - `state` is computed with the shared pure `derivePluginState` from `pluginDiscover.js`, so it agrees exactly with the UI's status distinctions (`ready`, `missing-dependency`, `configuration-required`, `error`, …). When `health.ok === false`, the state never claims ready/connected; `checkedAt` is the probe timestamp.
  - `credential: null` (local tools need none), `connectedAs: null`, `limitations: []`, `canDisconnect: false`, `lastOperation: null`.
  - `blockedActionIds` lists the adapter's read action ids while the plugin is not enabled; it is `[]` once enabled (health/state still governs whether an action is offered).
- `tools` is the real `createAdapterRegistry({adapters: local}).discoverTools()` output, enabling only adapters whose `PluginService` row is enabled. With no enabled local plugin it is `[]`. Tools are `{name, title, description, adapterId, actionId, access, risk, input, workspaceId}`.
- A fresh test runtime on this machine produced 4 `ready` (git/sqlite/docker/ollama), kubernetes `configuration-required`, playwright/blender `missing-dependency`; these values are machine-dependent and are re-probed (not hardcoded) on every cache miss.

### `POST /api/v1/plugins/:id/action`

Body `{ actionId, params? }` (`params` must be a JSON object when present).

**Gates, in order**

1. `id` exists in the merged catalog (404 `plugin_not_found`); it must be one of the seven local adapters (403 `adapter_not_local`).
2. Body is a JSON object, `actionId` non-empty, `params` object (400 `invalid_body` / `invalid_action` / `invalid_params`).
3. The plugin is installed in `PluginService` and `enabled === true` (403 `plugin_not_installed` / `plugin_not_enabled`); otherwise nothing is invoked.
4. The adapter has that action (404 `action_not_found`) and `action.access === 'read'` (403 `action_not_read_only`).
5. Registry permission gate: `pluginServiceGate(plugins, {permission:'project:read', defaultProjectId:'catalog'})` → `PluginService.assertPermission(id,'project:read',{projectId})`; additionally the installed manifest must hold `files:project-read` (all local catalog manifests declare it) and, for `ollama`, `network:loopback`. The manifest's `tools` must declare the exact `<id>_<actionId>` tool name.
6. `createAdapterRegistry({adapters:[adapter], permissionCheck}).enable(id)` then `registry.invoke(id, actionId, params, ctx)`.

**Approved roots/origins/contexts are server configuration only (ignored if sent in the body):**

| Env | Splitting | Consumed by |
| --- | --- | --- |
| `SHALL_PLUGIN_APPROVED_ROOTS` | OS path delimiter and/or newline | git, sqlite, blender, playwright file URLs |
| `SHALL_PLUGIN_APPROVED_CONTEXTS` | comma | kubernetes explicit context |
| `SHALL_PLUGIN_APPROVED_ORIGINS` | comma | playwright approved origins |

`ctx = {projectId:'catalog', timeoutMs:10000, approvedRoots, approvedContexts, approvedOrigins}`. No credentials are supplied. If the owner configures no approvals, root-requiring actions fail with the adapter's honest policy error instead of being widened by the request. Playwright screenshots are not enabled (`screenshotDir` is not supplied).

**Responses**

- Successful invocation: HTTP 200 `{ ok: true, result: <raw adapter envelope {ok:true,data,meta}> }`.
- Adapter-level failure (e.g. `policy_denied`, `invalid_request`, `timeout`): HTTP 200 `{ ok:false, error, code, result:<raw failed envelope> }` — typed code/remedy stay available to the UI.
- Route-level gate/usage failures: HTTP 4xx `{ error, code }`.
- Unexpected throw: HTTP 500 `{ error:'adapter action could not be completed', code:'plugin_action_failed' }`.

**Enabling a built-in local adapter (existing routes, no new endpoint):** `POST /api/v1/plugins/install` with `{manifest: toPluginManifest('git')}`, then `POST /api/v1/plugins/git/enable` with `{acknowledgePermissions:true}`. Until then the action endpoint refuses it and status reports `blockedActionIds`.

## Update APIs (`/api/v1/updates/*`)

Wraps the merged engine in `scripts/shall-updates.mjs` (sync imports). All routes return `cache-control: no-store`; errors are `{error, code}`.

**Server-only configuration (never read from body/query):**

- `SHALL_UPDATE_ROOT` — existing managed install directory (`state/install.json` must already exist).
- `SHALL_UPDATE_SOURCE_DIR` — local candidate directory (or parent); required for `check`. `check` body `sourceDir` may only name that directory or a realpath-contained subdirectory; anything outside returns 400 `update_source_not_allowed` after realpath resolution. No URL/download support exists.
- If `SHALL_UPDATE_ROOT` is unset: 503 `update_root_not_configured` for every updates route. If `SHALL_UPDATE_SOURCE_DIR` is unset/invalid: 503 `update_source_not_configured` / `update_source_invalid` on check.

**Active tasks:** `SELECT COUNT(*) FROM prompt_runs WHERE status IN ('running','queued','waiting')`. A failed probe yields `null`; the engine then blocks with `active_tasks_unknown` (unknown is never coerced to 0). Client-supplied `activeTasks` is read/ignored nowhere; the server-derived count is passed to preview/apply.

| Route | Body | Response |
| --- | --- | --- |
| `GET /api/v1/updates/status` | — | raw `getStatus({root})` spread plus `activeTasks` (number or null) |
| `POST /api/v1/updates/check` | `{sourceDir?}` | raw `checkNow({root,source})` spread plus `activeTasks` |
| `POST /api/v1/updates/preview` | `{candidateId?, activeTasks?}` | raw `previewUpdate({root,candidateId,activeTasks:serverCount})` spread plus `activeTasks` |
| `POST /api/v1/updates/apply` | `{consentToken, candidateId?}` | raw `applyUpdate({root,candidateId,consentToken,activeTasks:serverCount})` |
| `POST /api/v1/updates/rollback` | `{confirm:true, backupId?}` | raw `rollbackUpdate({root,backupId,confirm})`; engine refuses anything except literal `confirm:true` (`rollback_confirmation_required`) |
| `POST /api/v1/updates/channel` | `{channel:'stable'|'beta'|'development'}` | raw `setChannel({root,channel})`; invalid channel is 400 `{error,code:'invalid_channel'}` before the engine |

- Engine policy failures (e.g. `not_initialized`, `channel_mismatch`, `active_tasks_running`, `consent_invalid`, `consent_required`, `rollback_confirmation_required`, `no_change`, `unsupported_schema_version`) come back as the engine's HTTP 200 `{ok:false, code, message, …}` (raw semantics preserved). Unexpected throws are 500 `{error,code:'update_failed'}`.
- Route-level invalid bodies are 400 `invalid_body` etc. Malformed JSON is rejected, never logged.
- **Consent token handling:** the apply route extracts `consentToken` from the parsed body and passes it only to `applyUpdate`. It is never logged, stored, echoed into errors or included in a response (the preview response must return the engine-issued token to the owner; the `updateCenter.js` controller keeps it out of rendered HTML). Tests capture all `console.*` calls during preview/apply/rollback and assert none of the issued/wrong/test tokens appear.
- **No network, no auto-install:** the engine is local-filesystem only; no downloader, fetch, child process, scheduler or auto apply was added. `apply` always requires the preview token; rollback requires confirmation; automatic installation remains unsupported.
- **Data / credentials:** none touched by the API itself; a real test temp-root apply preserves a pre-existing `data/owner.txt` byte-for-byte and rollback keeps live data. Engine backup/rollback semantics are unchanged.

## Verification evidence (this worktree, 2026-12-21)

```bash
node --check apps/local-runtime/src/app.js
node --check apps/local-runtime/test/v65-plugin-update-api.test.js
node --test --test-reporter=spec apps/local-runtime/test/v65-plugin-update-api.test.js
# tests 8 · pass 8 · fail 0 · skipped 0 · duration ≈1.4 s

node --test --test-concurrency=1 apps/local-runtime/test/*.test.js
# tests 464 · pass 463 · fail 0 · skipped 1 · duration ≈148.8 s · exit 0
```

The new tests use `createApp({dbPath:':memory:', autoStartScheduler:false})`, Hono `app.request()` (no port/server), `mkdtempSync(join(tmpdir(), …))` roots removed in `t.after`, synthetic candidate bytes, and a `data/owner.txt` sentinel. No live server, network, user data directory or installed app is touched.

Coverage map (8 tests):

1. Static modules byte-for-byte with correct JS content-type + no-cache; remain available under `SHALL_API_TOKEN`.
2. Catalog exact keys/version/asOf/count/40 entries, deep-equal merged snapshot, 8 group hints, local ids present; `catalog` not shadowed by `/plugins/:id`.
3. Real local adapter status: 7 records only, exact contract fields, real health envelopes, honest state agreement, ISO checkedAt, client API untouched, cache hit; global `fetch` instrumented so any non-loopback URL would throw.
4. Injected adapter health: hanging docker bounded (~60 ms), timeout mapped to `error`, missing_tool → `missing-dependency`, configuration_required → `configuration-required`, cache dedupe and TTL expiry.
5. Action gates: 404 unknown, non-local 403, not-installed/not-enabled 403 before execution, invalid body/action, enabled+acknowledged git stub receives adapter-defaulted params, server env approvals only (body cannot widen), status shows `enabled`, `blockedActionIds:[]`, 2 discovered tools; disable blocks again.
6. Manifest gate: undeclared tool → 200 `{ok:false,code:'policy_denied'}`; narrower permissions after update → `policy_denied`; write access action → 403 `action_not_read_only`; execute never called.
7. Updates config/auth fences: 503 root-not-configured for all six routes, source-not-configured on check, root env only (uninitialized root raw `not_initialized`), no session/token regression, `SHALL_API_TOKEN` 401/200 on new APIs, self-asserted identity header 400, evil host 403, cross-site 403.
8. Real temp-root flow: status/check/preview (client `activeTasks` ignored)/apply/rollback/channel through the real engine; 3 real prompt_runs rows (`running,queued,waiting`) counted (completed/failed excluded), preview blocked `active_tasks_running` with activeTasks 3, apply blocked while busy, consumed token replay refused, wrong token `consent_invalid`, valid apply updates version 1.0.0→1.1.0 and app file while `data/owner.txt` survives, rollback without confirm refused, confirm rollback restores 1.0.0 with data intact, channel invalid→400 and beta change persisted; token/secret absence in captured console and responses; malformed JSON 400.

Additional checks:

```bash
git diff --check          # clean
node scripts/secret-scan.mjs   # secret scan passed: 807 tracked text files, 0 findings (after staging/commit, re-run)
```

- Static-only sanity: `node --check` both files passed.
- Root workspace suite: `npm test --workspaces --if-present` → **exit 0**, all 19 workspace summaries show `fail 0` (sum: tests 1208 · pass 1205 · fail 0 · skipped 3). The worktree has no own `node_modules`; package resolution uses the repo-root `node_modules`, and no failure was observed in this run.

## Limits / not claimed

1. **Not UI wired.** w61 is building the client against the lead-defined contract; this scope adds no `v3-client.js`/shell/Settings mounting, no real browser or screenshot test.
2. **Auth model unchanged.** New APIs reuse the existing single-owner local trust fence (loopback/origin/self-asserted header/optional static bearer token); they do not add verified-session or per-resource RBAC enforcement. Any owner who can reach the loopback app with the optional token can call them, matching the existing `/api/v1/plugins` legacy surface.
3. **Enablement needs the existing plugin install path.** Built-in catalog adapters are not seeded or auto-enabled. Use `toPluginManifest` + the existing install/enable routes (or the lead's integration helper); action before install/enable returns 403. The catalog/status endpoints themselves do not mutate data or credentials.
4. **Status covers only 7 local adapters by design.** The 33 cloud/SaaS entries keep their catalog snapshot; no vendor network call, credential lookup or OAuth. Only local read-only probes run (local CLI version/context/info commands plus the guarded Ollama loopback call). Live readiness is machine-dependent (on this machine 4 ready / 1 configuration-required / 2 missing-dependency); results are cached 30 s by default.
5. **Approval configuration is operator env only** (`SHALL_PLUGIN_APPROVED_ROOTS/CONTEXTS/ORIGINS`); there is no UI to edit approvals and no per-request approval expansion. Without them, root/origin/context-requiring local actions return typed policy errors. Playwright screenshots are not enabled; all action timeouts are capped at 10 s via ctx (the adapter contract still enforces its own max).
6. **Update root must already be initialized** (`scripts/shall-updates.mjs init` / `initializeInstall`); these routes do not initialize/adopt a root. `SHALL_UPDATE_ROOT` / `SHALL_UPDATE_SOURCE_DIR` are the only config source; no body/query root override. `check` only accepts a local source inside the configured source dir.
7. **Active tasks = prompt_runs count** (`running/queued/waiting`). It does not include other engines (e.g. autonomous execution jobs outside prompt_runs); a DB probe failure is `null` and fails closed in the engine. No scheduler was added.
8. **Update engine limits inherit** v64-updates.md: no downloader/signing/distribution infrastructure, token is a keyless single-owner consent accident-guard, backups/staged candidates are not auto-pruned, rollback across a data-schema change is refused. No auto-install.
9. **No real credentials or secrets used**; tests use synthetic `v65` markers and temp dirs only. `SHALL_API_TOKEN` test values are literal test markers restored after each case.
10. **Test seam:** `createApp` accepts optional `pluginAdapters`, `pluginHealthTimeoutMs`, `pluginHealthCacheTtlMs` (defaults: real merged 40-adapter set, 2500 ms, 30 000 ms) used only for deterministic timeout/cache tests. No production default changed.
