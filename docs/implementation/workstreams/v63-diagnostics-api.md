# V6.3 Diagnose Shall — runtime diagnostics collector, HTTP API and /v3 panel

**Status:** BUILT · TESTED (HTTP routes + live CLI-managed runtime + static UI/renderer tests; no live browser click)  
**Branch:** `swarm/v63-diagnostics-api` · **Base:** `f5e00a6` · **Code commit:** `d4abe8c` · **As of:** 2026-12-21 (Asia/Dubai)  
**Worktree:** `.worktrees/worker-41-diagnostics-api`

**Scope files (only these were touched):**
- `apps/local-runtime/src/app.js`
- `apps/local-runtime/src/v3-client.js`
- `apps/local-runtime/test/v63-diagnostics-api.test.js` (new)
- `docs/implementation/workstreams/v63-diagnostics-api.md` (this file)

No Swift, packaging, scripts, migrations, other docs or existing tests were edited. Nothing was merged or pushed; `main` was not touched.

## 1. Gap closed

The merged V6.3 evaluator (`packages/shall-product/src/runtimeDiagnostics.js`) had no collector, HTTP
route or UI. This workstream wires the **read-only** `GET /api/v1/runtime/diagnostics` route, which
builds a schema-1 snapshot from facts this runtime can actually observe and returns the validated
`evaluateRuntimeDiagnostics(snapshot)` report. `/v3` Settings gains a **Runtime diagnostics** card,
command-palette entry and modal with refresh, check status, manual remediation and honest
**Untested** checks.

## 2. HTTP contract

`GET /api/v1/runtime/diagnostics`

- Uses the existing loopback host/origin trust fence and the existing `SHALL_API_TOKEN` middleware
  (same as every other `/api/*` path except `/api/v1/health` and `/api/v1/readiness`). With
  `SHALL_API_TOKEN` set, no token → **401**; `Authorization: Bearer …` or `x-shall-token` → 200.
- **GET only.** There is no POST/repair/restart route; `POST /api/v1/runtime/diagnostics` → 404.
- **200** `content-type: application/json; charset=utf-8`, `cache-control: no-store`. The body is
  **exactly the report object** (`schemaVersion: 1`, `kind: 'shall.runtime-diagnostics'`,
  `capturedAt`, `overall`, `counts`, `checks[10]`, `limits`) — not a wrapper and **not the snapshot**.
- The report is produced by `evaluateRuntimeDiagnostics(snapshot)`, checked with
  `validateRuntimeDiagnosticsReport(report)`, then `serializeRuntimeDiagnostics(report)` (which
  validates again, enforces the 64 KiB cap and JSON round-trips before the response).
- Unexpected collection/evaluation failure → **500** `{ "error": "runtime diagnostics unavailable",
  "code": <string|null> }` with no stack, path, body or snapshot. A report that fails validation
  returns **500** `{ "error": "runtime diagnostics report failed validation" }` (no partial report).
- No snapshot hash or raw facts are returned; only evaluator-whitelisted report fields are exposed.

### Snapshot facts actually collected

| Snapshot part | Value / source |
|---|---|
| `expected.appName` | `brand.appName` (the same value `/api/v1/health` reports) |
| `expected.runtimeVersion` | `VERSION` from `scripts/shall.mjs` (`0.1.0`) |
| `expected.repoRoot`, `entry` | `realpath(SOURCE_ROOT)` and its absolute `apps/local-runtime/src/server.js` |
| `expected.dataDir` | `resolve(effectiveDataDir)` (the data dir this app actually opened) |
| `expected.profile` | `{ id: basename(resolved dataDir), host: SHALL_HOST \|\| '127.0.0.1', port? }` |
| `expected.profile.port` | explicit loopback port in the incoming request URL, else the CLI metadata's bound port only if that metadata belongs to this PID; otherwise omitted → Untested |
| `expected.node` | `{ minimum: '22.5.0', executable: process.execPath }` |
| `expected.database` | absolute DB path + `minimumMigrations: 1`; only for file databases (`:memory:` is left unobserved → Untested) |
| `observed.runtime.metadata` | `readPidFile(resolvePaths().pidFile)` from `scripts/shall.mjs`: `exists`/`valid` plus whitelisted `pid,state,host,port,repoRoot,entry,requestedPort,startedAt` |
| `observed.runtime.process` | `{ pid: process.pid, alive: true, argv: [...process.argv] }` (the evaluator tests the argv against this checkout's server entry) |
| `observed.runtime.profile` | same trusted profile identity + actual data dir; `host` from `SHALL_HOST \|\| '127.0.0.1'` |
| `observed.runtime.lock` | read-only parse of `local-runtime.lock`: `exists`, `ownerPid`, `ownerAlive` (`isPidAlive`), `createdAt` |
| `observed.version` | `runtime` from the shared health identity (`0.1.0`); `packageVersion` from the root `package.json` version if readable |
| `observed.node` | `process.version` |
| `observed.port` | only when an active port is known: `lsof -nP -iTCP:<port> -sTCP:LISTEN -Fpcn` result as `{ host, port, availability: 'in_use', listeners: [{ pid, address, port }] }`; `lsof` timeout 1.5 s |
| `observed.endpoint` | a real loopback `GET /api/v1/health` (1.5 s timeout, `redirect: 'manual'`, no redirects followed) reduced to `{ status, app, version }` + `dataProfile { id, dataDir }` |
| `observed.database` | path, `exists`, `readable` (`accessSync` when present), `integrity` from `PRAGMA integrity_check`, `readiness` from the same helper as `GET /api/v1/readiness` |

`runtimeHealthIdentity()` and `readDatabaseReadiness()` in `app.js` are shared by the existing
`/api/v1/health` and `/api/v1/readiness` routes and the collector, so there is one source of truth.
The health payload's keys are unchanged; `dataProfile.dataDir` is now the resolved data dir and
`dataProfile.id` is `basename(resolvedDataDir)` (normalization only; default profiles are unchanged).
`/api/v1/readiness` output is unchanged.

### Intentionally absent (honest Untested)

- **Bundle** expectations/observations → `untested` (`bundle-expectation-missing`)
- **Startup/login** observations → `untested` (`startup-unobserved`)
- **Crash/recovery** observations → `untested` (`recovery-unobserved`)
- **Multi-runtime/scheduler inventory** → `untested` (`instances-unobserved`). The collector does
  not claim a one-process inventory is a complete process scan, so duplicate-runtime detection is
  left Untested rather than falsely passing.
- **Expected dependency versions** are not collected. `node_dependencies` therefore validates the
  Node version only; its `details.dependencies.checked` is `0`. No dependency-version pass is claimed.

This route does not inspect installed bundles, Info.plist, icons, `runtime-config`, macOS login
items, crash history or other processes' schedulers.

### Read-only / safety properties

- No file writes, no lock creation/removal, no database writes, no migrations, no signals. The only
  process checks are `isPidAlive` (a zero signal) and read-only `ps`-independent metadata/lock reads.
- No auto repair/restart/stop; remediation comes only from the evaluator's static, `automatic: false`
  table and is shown verbatim as text in the UI.
- `lsof` and the health self-probe are bounded to 1.5 s; probes use only a **loopback** hostname from
  the incoming request URL or the loopback configured host, never an arbitrary host. No redirects
  are followed. Only whitelisted health fields are retained; the raw body is never copied.
- `isPidAlive` and `resolvePaths`/`readPidFile` come from `scripts/shall.mjs` (CLI imports are
  side-effect-free because its entry point is guarded). PID/lock paths follow the CLI's current
  `SHALL_DATA_DIR`/`SHALL_RUN_DIR`/`SHALL_STATE_DIR` env contract via `resolvePaths()`.
- The response does not contain the data directory, repo root, argv, lock owner, raw health body,
  tokens, prompts or repository/log contents. Tests assert the temp data-dir path and a synthetic
  bearer token are absent from the response.

## 3. `/v3` Settings / Diagnostics UI

- Settings now has a **Runtime diagnostics** card (next to the existing V5 Operational trust
  “Diagnose Shall” card, which is untouched): button `#v3-runtime-diagnostics`, text explicitly says
  bundle/startup-login/crash-recovery facts stay **Untested** until observed.
- A command-palette entry `Runtime diagnostics` opens the same modal.
- `openRuntimeDiagnostics()` opens the modal and calls `refreshRuntimeDiagnostics()`; **Refresh**
  (`#runtime-diagnostics-refresh`) performs another plain `GET /api/v1/runtime/diagnostics` without
  closing the modal. A request sequence counter discards stale responses. **Close** calls
  `closeModal()`. Fetch failure shows an escaped error/unavailable state.
- The modal shows overall label/summary, Pass/Warning/Fail/Untested counts, captured time, each of
  the ten checks with status badge + title + summary, manual remediation (summary and steps when
  present), a collapsible “Observed facts” JSON view of `details`, and collapsible report limits.
  It states “Untested means the evidence was not observed by this runtime. It is not a pass.” and
  “Read-only. Nothing is started, stopped, repaired or restarted from this panel.”
- All dynamic report text is passed through the existing `esc()` before HTML interpolation
  (including titles, summaries, remediation steps, details JSON and limits). The refresh path has no
  `post(`/`POST`/`reload`/repair/restart call; it is GET only.

## 4. Verification

Run from this worktree (Node v24.15.0, macOS):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v63-diagnostics-api.test.js` | **5 tests, 5 pass, 0 fail** |
| `node --test apps/local-runtime/test/*.test.js` (4-test stage, before the renderer test was added) | **304 tests, 304 pass, 0 fail** |
| `npm test` (final test file, before `main` advanced) | **976 tests, 975 pass, 0 fail, 1 skipped**, 26 workspaces, exit 0 (the local-runtime workspace portion was 305/305 pass) |

The one full-suite skip is the pre-existing `@shall/shall-execute` worktree test skip, unrelated to
this change.

The five new tests cover:
1. In-process HTTP + real collector: 200 validated report, canonical 10 checks/counts, version/node/
   database pass on a temp file DB, runtime ownership fail from genuinely absent CLI metadata and
   test-runner argv, port/endpoint/bundle/startup/recovery/instances `untested`, manual-only
   remediation, no snapshot/expected/observed/path/argv leak, 64 KiB bound, no run/ dir created,
   second GET consistent.
2. Auth/method fence: 401 without token, 200 via Bearer and `x-shall-token`, token absent from
   output, POST 404, no `"automatic":true`, no PID/lock metadata created.
3. Static UI wiring: Settings card, button/click dispatch, palette entry, modal open/refresh/close,
   GET-only refresh function, honest Untested text, manual action text, status label map, escaped
   dynamic fields and stale-response guard.
4. Renderer unit (VM-evaluated block from the real client): renders all statuses/counts,
   remediation, observed facts and limits; asserts `<script>`, `<img onerror>`, escaped remediation
   steps/limits never reach HTML unescaped.
5. **Live CLI-managed runtime**: starts one real runtime through
   `node scripts/shall.mjs start --port <free> --json` with isolated temp `SHALL_DATA_DIR`,
   `SHALL_RUN_DIR`, `SHALL_LOG_DIR` and `SHALL_COCKPIT_AUTOSTART=0`, fetches the diagnostics
   endpoint over loopback, then stops it through the CLI and cleans up. Observed result:
   **6 pass, 0 warn, 0 fail, 4 untested; overall `untested` / “Untested”**. `runtime_ownership`,
   `runtime_version`, `node_dependencies`, `port`, `endpoint_identity`, `database` passed;
   `bundle`, `startup_login`, `crash_recovery`, `single_runtime_scheduler` stayed untested.
   Details included `metadataState: running`, `commandOwned: true`, `profileMatches: true`,
   `port.ownedByRuntime: true`, `endpoint_identity.dataProfile: match`, `database.integrityOk: true`,
   `migrations: 61`; the report did not contain the temp path or `argv`.

### Environment caveat observed after the pass

While this worker was finishing, `main` advanced and added migration `0062_v64_accounts_identity`.
This worktree has no own `node_modules`; Node resolves bare `@shall/*` imports through the parent
repo's shared `node_modules`. A later re-run of `node --test apps/local-runtime/test/*.test.js`
therefore saw 62 migrations while this branch's base expectations still say 61, failing two
pre-existing tests (`app.test.js` health/readiness and `v5-health-api.test.js` Diagnose Shall) with
`62 !== 61`. Those failures are unrelated to the files in this workstream and the scoped
diagnostics test still passes. The clean 976/975/1-skip full-suite result above is from before that
external `main` advance. The Integrator should merge/rebase and resolve migration-count
expectations against the integration branch.

## 5. Limits / deliberately not done

- Bundle resources/icon/install identity, startup/login registration, crash history/recovery state
  and multi-runtime/scheduler inventories are **not** observed here and stay Untested.
- Dependency versions are not compared (only Node ≥ 22.5.0); see §2.
- The endpoint check uses a real loopback self-request only when an active port is known. A direct
  in-process `app.request('/api/v1/runtime/diagnostics')` (no explicit port/metadata) leaves port
  and endpoint Untested instead of assuming `localhost:80`.
- Port ownership relies on `lsof`; if it is missing/unusable, the port observation is omitted →
  Untested. No “available” claim is fabricated. Non-loopback `SHALL_HOST` makes the evaluator's
  ownership check fail (`non-loopback-host`); the endpoint probe is skipped for non-loopback request
  origins.
- The “profile id” is the data-dir basename (same formula as the existing health `dataProfile`).
  If it contains characters the evaluator's safe-label rule rejects, profile checks stay Untested;
  no separate persisted profile id exists in this base.
- Each request performs `PRAGMA integrity_check`, an `lsof` lookup and a loopback health GET; there
  is no cache, history, persistence or audit record. The report reflects the moment of the GET.
- No browser click/screenshot/live modal QA was performed; UI evidence is static wiring plus a
  VM renderer test. The UI is plain Settings card + modal, not a new settings registry/page.
- No new auth, flags, migration or scheduler; existing `SHALL_API_TOKEN` trust fence covers the
  route. No automatic remediation, repair, restart or process signalling was added.

## 6. Integration notes

- Merge `swarm/v63-diagnostics-api` (`d4abe8c` + this doc commit) into the integration branch; the
  Integrator owns merge/rebase and final full-suite run. Branch HEAD is the doc commit that adds
  this handoff; the code commit is `d4abe8cb207d12ca90dd9d0e6b756f1a5c8a26cb`.
- No client build step is needed: `v3-client.js` is served directly at `/v3/client.js`.
- Re-run `node --test apps/local-runtime/test/v63-diagnostics-api.test.js` after integration (the
  live test starts and stops its own isolated runtime; no owner data/port is used).
- If a later workstream adds bundle/startup/crash/instance inventory, pass those facts into the
  existing snapshot contract rather than changing the evaluator; the UI already renders all ten
  checks and their manual remediation.
