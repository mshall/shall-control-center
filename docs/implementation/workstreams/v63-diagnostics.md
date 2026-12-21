# V6.3 Runtime diagnostics — pure “Diagnose Shall” snapshot evaluator

**Status:** BUILT · FIXTURE_TESTED (isolated pure module; no HTTP/UI/collector wiring in this workstream)  
**Branch:** `swarm/v63-diagnostics` · **Base:** `d67639b` · **As of:** 2026-12-21 (Asia/Dubai)

**Scope files (new only):**
- `packages/shall-product/src/runtimeDiagnostics.js`
- `packages/shall-product/test/runtimeDiagnostics.test.js`
- `docs/implementation/workstreams/v63-diagnostics.md`

No existing file was edited: no `app.js`, `v3-client.js`, `src/index.js`, existing docs, tests or migrations. Nothing was merged or pushed.

## 1. Gap closed

V6.3 “Diagnose Shall” needs to explain, with evidence, whether the installed app is running the one
authoritative local runtime for this checkout/profile and what needs attention. There was no
runtime-level diagnostics evaluator: the existing V5 `HealthService.diagnose()` covers database
integrity, backups, leases, QA findings and owner actions, not runtime ownership, ports, bundle
resources, endpoint identity, login registration, crash loops or duplicate schedulers.

`runtimeDiagnostics.js` is a dependency-free, I/O-free **pure evaluator**. A host collector gathers
a JSON-safe snapshot (trusted expectations + read-only observations) and the evaluator returns one
structured, deterministic report with ten checks:

| # | Check id | Question answered |
|---|---|---|
| 1 | `runtime_ownership` | Is the runtime this checkout's CLI-managed runtime, with the expected profile identity, no stale PID/lock? |
| 2 | `runtime_version` | Does the running runtime report the expected version? |
| 3 | `node_dependencies` | Is Node supported and are the required dependencies installed at the expected versions? |
| 4 | `port` | Is the configured loopback port owned by the verified runtime, or is a foreign listener/conflict present? |
| 5 | `bundle` | Do the installed bundle resources, icon, identity and `runtime-config` match expectations? |
| 6 | `endpoint_identity` | Is the loopback `/api/v1/health` response genuinely Shall, with matching app, version and data profile? |
| 7 | `database` | Is the profile database readable, integrity-checked, ready and migrated? |
| 8 | `startup_login` | Does observed Launch at Login / startup-item state match the preference (without claiming a real sign-in)? |
| 9 | `crash_recovery` | Are crashes in the window a crash loop, and what is the recovery state? |
| 10 | `single_runtime_scheduler` | Is there exactly one live Shall runtime and one active, owned scheduler? |

Each check returns `pass`, `warn`, `fail` or `untested` with a short summary, whitelisted `details`
(booleans/counts/safe labels; `details.codes` on non-pass checks) and safe `remediation`.
Overall is **`ready` → “Ready”**, **`needs_attention` → “Needs attention”**, or
**`untested` → “Untested”**.

## 2. Public API (`packages/shall-product/src/runtimeDiagnostics.js`)

| Export | Meaning |
|---|---|
| `RUNTIME_DIAGNOSTICS_SCHEMA_VERSION` (`1`), `RUNTIME_DIAGNOSTICS_KIND` (`'shall.runtime-diagnostics'`) | Report/snapshot contract version and report `kind`. |
| `CHECK_IDS`, `CHECK_TITLES` | Canonical order and titles of the ten checks. The report always has exactly these, in this order. |
| `CHECK_STATUSES` (`pass`, `warn`, `fail`, `untested`), `OVERALL_STATUSES` (`ready`, `needs_attention`, `untested`), `OVERALL_LABELS` (`Ready`, `Needs attention`, `Untested`) | Status vocabulary and display labels. |
| `MIN_NODE_VERSION` (`22.5.0`), `DEFAULT_RECOVERY_WINDOW_MS` (300000), `DEFAULT_CRASH_THRESHOLD` (3), `RUNTIME_DIAGNOSTICS_LIMITS` | Defaults and the report’s limits text. |
| `RuntimeDiagnosticsError` | `{ name: 'RuntimeDiagnosticsError', code, message, details }`. Codes: `diagnostics/invalid-snapshot`, `diagnostics/invalid-report`, `diagnostics/report-too-large`. `details.errors` is a bounded list of `{ path, code, message }`. |
| `validateRuntimeSnapshot(snapshot)` | `{ valid, errors }`. Hard checks only: object, `schemaVersion === 1`, ISO-8601 `capturedAt` with timezone, `expected`/`observed` object types when present, boolean `expectRunning`. Never throws. |
| `evaluateRuntimeDiagnostics(snapshot)` | Returns the deep-frozen report. Throws `RuntimeDiagnosticsError('diagnostics/invalid-snapshot')` only for hard-invalid snapshots; malformed **nested** observations make the affected check `untested`, never crash. Pure, deterministic, no clock/I/O. |
| `validateRuntimeDiagnosticsReport(report)` | `{ valid, errors }`: enums, canonical check order/titles, counts, overall consistency, remediation contract, JSON safety (finite numbers, plain objects/arrays, no cycles/undefined/functions, depth/node/string bounds), forbidden raw-data keys, limits. |
| `serializeRuntimeDiagnostics(report)` | Validates, `JSON.stringify`s (≤ 64 KiB), re-parses and re-validates; returns the JSON string or throws `RuntimeDiagnosticsError('diagnostics/invalid-report' | 'diagnostics/report-too-large')`. |
| `parseRuntimeDiagnostics(json)` | Parses a serialized report, validates it and returns a deep-frozen report; throws `diagnostics/invalid-report` on malformed JSON/too-large input/invalid structure. |

Import directly (no `src/index.js` change):

```js
import {
  evaluateRuntimeDiagnostics,
  serializeRuntimeDiagnostics,
  validateRuntimeDiagnosticsReport,
} from '../../../packages/shall-product/src/runtimeDiagnostics.js';
// or '@shall/shall-product/src/runtimeDiagnostics.js' (no exports map)
```

## 3. Snapshot contract (schemaVersion 1)

All observations are optional. Omit a value when it was not observed — do not default it to a
healthy value. Missing or malformed nested observations turn the affected check `untested`.
The collector should write **only** the fields below; unrelated fields are ignored and never
copied into the report. The canonical JSDoc contract lives at the top of the module.

### 3.1 `expected` — trusted host/profile authority

```js
{
  appName: 'Shall Control Center',            // endpoint app identity (default 'Shall Control Center')
  runtimeVersion: '0.1.0',                    // compared with runtime/package/health versions
  repoRoot: '/…/Shall Control Center',        // absolute; NFC/NFD equivalent; derives server entry
  entry: 'apps/local-runtime/src/server.js',  // optional; default <repoRoot>/apps/local-runtime/src/server.js
  dataDir: '/…/shall-control-center/data',    // absolute; expected profile data directory
  stateDir: '/…/shall-control-center',         // optional; compared with profile.stateDir
  profile: { id: 'default', host: '127.0.0.1', port: 3995 },
  expectRunning: true,                        // default true; false models "stopped on purpose"
  node: { minimum: '22.5.0', executable: '/usr/local/bin/node' },
  dependencies: [{ name: '@shall/shall-store', version: '0.1.0' }],
  bundle: {
    root: '/Applications/Shall Control Center.app',
    entries: [
      { role: 'executable', path: 'Contents/MacOS/Shall', minBytes: 1 },
      { role: 'infoPlist', path: 'Contents/Info.plist' },
      { role: 'icon', path: 'Contents/Resources/AppIcon.icns', minBytes: 1024 },
      { role: 'config', path: 'Contents/Resources/runtime-config' },
      // optional: sha256: '<64 hex>' on any entry
    ],
    bundleId: 'com.shall.controlcenter.personal',
    executableName: 'Shall',
  },
  database: {
    // path is optional: absolute, or relative to dataDir; default '<dataDir>/shall-control-center.db'
    path: 'shall-control-center.db',
    requiredMigrations: ['0001_initial'],
    minimumMigrations: 1,
  },
  startup: {
    loginItem: 'disabled',                    // 'any' (default) | 'enabled' | 'disabled' | 'not_registered'
    allowedItemIds: ['com.shall.controlcenter.personal'],  // optional enabled-item allowlist
    requiredItemIds: [],                      // optional must-be-enabled ids
  },
  recovery: { windowMs: 300000, crashThreshold: 3 },
}
```

- Paths: absolute (or entry/DB relative to their base); spaces and Unicode are valid. Comparison is
  NFC-normalized after resolving `.`/`..` and duplicate separators; expected NFC vs observed NFD
  compare equal. Control characters, empty/relative roots and bundle entries escaping the bundle
  root are `invalid-path` failures. Windows drive/UNC paths are supported for comparison only.
- `profile.id` is a safe label token; `host` must be loopback; `port` is 1–65535.
- `expected.node.minimum` is a plain version, not a semver range (default 22.5.0).
- `bundle.entries[].role` is the join key between expectation and observation (`icon` and `config`
  have extra semantics below). `sha256` is compared lowercase hex when **both** sides provide it.

### 3.2 `observed` — read-only facts (populate what you actually measured)

```js
{
  runtime: {
    metadata: { exists, valid?, pid, state: 'running'|'starting', host, port, repoRoot, entry },
    process: { pid, alive, argv: ['node', '<entry>', '--port', '3995'] },
    // or process.command: 'node "<entry>" --port 3995'  (quote-aware parsing of spaces/Unicode)
    // or process.commandMatches: true                  (host-computed with CLI ownership logic)
    profile: { id, host, port, dataDir, stateDir },
    lock: { exists, ownerPid?, ownerAlive?, stale?, createdAt? },
  },
  version: { runtime: '0.1.0', packageVersion: '0.1.0' },
  node: { version: 'v22.12.0' },
  dependencies: [{ name, version, present: true }],
  port: {
    host: '127.0.0.1', port: 3995,
    availability: 'available' | 'in_use' | 'denied' | 'error' | 'unknown',
    listeners: [{ pid, address: '127.0.0.1', port: 3995 }],  // from the OS; pid may be null
    error: null,                                             // e.g. 'EACCES'
  },
  bundle: {
    root, exists,
    entries: [{ role, path, exists, readable, bytes, sha256? }],
    info: { bundleId, executableName, iconFile },
    config: { exists, readable, values: { SHALL_ROOT, SHALL_NODE_BIN, SHALL_PORT } },
  },
  endpoint: {
    url: 'http://127.0.0.1:3995/api/v1/health',
    reachable: true, httpStatus: 200, redirected: false,
    body: { status: 'ok', app: 'Shall Control Center', version: '0.1.0' }, // only these keys are read
    dataProfile: { id: 'default', dataDir: '…' },   // or body.dataProfile; omitted when not reported
  },
  database: {
    path, exists, readable,
    integrity: 'ok',                                  // PRAGMA integrity_check text: only 'ok' matters
    readiness: { ready: true, migrations: ['0001_initial', '0060_prompt_runs'] },
  },
  startup: {
    platform: 'darwin',
    loginItem: { status: 'enabled'|'disabled'|'not_registered'|'requires_approval'|'unavailable'|'unknown' },
    items: [{ id, kind: 'login-item'|'launch-agent'|'service', enabled, stale? }],
    signInVerified: false,                            // true only after a real post-sign-in launch observation
  },
  recovery: {
    crashes: [{ at: '<ISO>' } | '<ISO>'],            // raw crash timestamps; evaluator computes the window
    state: 'idle' | 'disabled' | 'recovering' | 'backoff' | 'failed',
    attempts: 0, maxAttempts: 5,
    lastRecovery: { result: 'ok' | 'failed' },
  },
  instances: {
    runtimes: [{ pid, alive, isRuntimeCommand: true, verified?, repoRoot, profileId, port }],
    schedulers: [{ runtimePid, active: true, authoritative: true }],  // `started: true` accepted as active
  },
}
```

Notes the collector must respect:

- `runtime.metadata` is the CLI PID metadata (`readPidFile`): schema 1, state `starting`/`running`,
  loopback host, `repoRoot` + `entry` (entry = `<repoRoot>/apps/local-runtime/src/server.js`),
  requested/bound port, ISO `startedAt`. Use `readPidFile` plus `isPidAlive` and
  `readProcessCommand`/`isLocalRuntimeCommand` (exported by `scripts/shall.mjs`) or pass `process.argv`.
- `process.argv` is preferred over a string command: it preserves spaces/Unicode without shell
  quoting ambiguity. `process.command` is parsed quote-aware. `process.commandMatches` is honoured
  only when neither is present. A non-node executable or an entry that is not the first positional
  argument is `command-mismatch`.
- `runtime.lock` is the operations lock (`local-runtime.lock`, `{ pid, createdAt }`). `ownerAlive`
  false or `stale: true` is a stale-lock warning; without that, a `createdAt` older than 5 s at
  `capturedAt` is treated as stale; a live owner is a busy-lock warning; unresolved age is untested.
- The **expected runtime PID** for port/scheduler ownership is `observed.runtime.process.pid` when
  present, otherwise `runtime.metadata.pid`. Do not populate it from a listener you are trying to verify.
- `endpoint.url` must be an absolute loopback `http(s)` URL with no credentials; `/api/v1/health`
  is the expected path (other paths warn). `body` is read only for `status`, `app`, `version`
  (plus optional `dataProfile`). A 2xx with a non-object body, wrong/missing `app`, or non-`ok`
  `status` is a failure — **HTTP 200 by itself is never accepted**.
- `endpoint.dataProfile` (or `body.dataProfile`) needs `{ id, dataDir }`. If it is absent the check
  warns `endpoint-profile-unreported`; if only part matches it is `endpoint-profile-incomplete`.
  **The current base `/api/v1/health` response does not include a data profile** — see integration note 4.
- `database.readiness` is exactly the shape of `GET /api/v1/readiness` (`{ ready, migrations }`).
  `integrity` is compared only against trimmed/lowercased `'ok'`; raw integrity text is never copied.
- `startup.loginItem.status` is canonical. Boolean fallbacks (`enabled`, `registered: false`) are
  supported only when `status` is absent. `kind: 'login-item'` entries count toward duplicate
  registration detection. `stale: true` on an enabled item warns and reports its safe id.
  `signInVerified` defaults false and is never inferred.
- `recovery.crashes` timestamps are counted inclusively in `[capturedAt − windowMs, capturedAt]`;
  future timestamps are ignored; unreadable entries produce `crash-history-invalid` (untested unless
  another failure exists). `state: 'failed'`, `attempts >= maxAttempts` and `lastRecovery.result:
  'failed'` fail; `recovering`/`backoff` warn; `disabled` with recent crashes warns.
- `instances.runtimes` counts a live candidate only when `alive !== false` and
  (`isRuntimeCommand === true` or `verified === true`); deduplicates by PID. Two or more candidates
  → `duplicate-runtime`. `schedulers` are active when `active === true` (or `started === true`
  with no `active` field); two or more active → `duplicate-schedulers`; the single active
  scheduler must be authoritative and owned by the verified runtime PID.

### 3.3 Status rules at a glance

| Check | Passes when | Fails / warns / untested examples |
|---|---|---|
| `runtime_ownership` | Metadata valid & running; PID alive; command matches this entry; checkout/entry + profile id/host/port/dataDir(/stateDir) match; lock clean. | Fail: metadata invalid, checkout/entry mismatch, non-loopback host, stale PID, PID mismatch, command mismatch, unmanaged live runtime, profile mismatch, invalid path. Warn: starting, metadata port drift, stale/busy lock. Untested: unobserved metadata/process/profile/lock. |
| `runtime_version` | Observed running version equals expected; package version, if present, also equals. | Warn: runtime/package mismatch, invalid version. Untested: no expected version, no observed version, runtime version not reported. |
| `node_dependencies` | Node ≥ minimum and every expected dependency present with the expected version. | Fail: Node too old, dependency missing. Warn: dependency version mismatch. Untested: Node/dependency observations missing or unreadable. |
| `port` | `in_use` listener PID equals the verified runtime PID (and loopback). | Fail: other-PID listener, unidentified/anonymous holder, expected-running port free (`not-listening`), denied/error, non-loopback host. Warn: checked port differs from configured, non-loopback listener address. Untested: no port observation. |
| `bundle` | Root equals expectation; each declared entry exists/readable/non-empty/min-size/hash ok; icon observed; Info identity matches; config values match. | Fail: bundle/entry missing, unreadable, empty/too small, hash modified, path escape/invalid, identity mismatch, config unreadable/root/port/node-bin mismatch. Warn: icon not declared, icon reference mismatch. Untested: expectations/observations/info/config missing. |
| `endpoint_identity` | Loopback health URL, HTTP 2xx JSON, `app` + `status:ok` + version match, data profile id + dataDir match. | Fail: foreign service, non-2xx, unreachable, redirect, invalid URL, unrelated/malformed 2xx body, unhealthy status, profile mismatch. Warn: version mismatch/missing, wrong URL port/path, data profile unreported. Untested: endpoint observation missing/incomplete profile data. |
| `database` | Path matches, exists, readable, integrity `ok`, `readiness.ready === true`, migrations ≥ minimum and required names applied. | Fail: missing/unreadable/integrity/path mismatch/not ready/migrations missing. Untested: database/readiness/integrity/migrations/path not observed. |
| `startup_login` | Observed login registration matches preference (`any` accepts enabled/disabled/not_registered); no duplicate/stale/unexpected/missing startup entries. | Warn: mismatch, approval required, duplicate enabled login items, stale/unexpected enabled items, missing required item. Untested: status unreadable/unknown, non-macOS, observations missing. |
| `crash_recovery` | Crash count in window < threshold; state idle/disabled; attempts under max; no failed recovery. | Fail: crash loop (count ≥ threshold), recovery failed/exhausted/last attempt failed. Warn: recent crashes below threshold, recovering/backoff, disabled with recent crash. Untested: crash history/state missing or invalid. |
| `single_runtime_scheduler` | Exactly one live runtime PID (matching metadata PID) and one active scheduler owned by it. | Fail: duplicate runtime, duplicate scheduler, scheduler owned by another runtime. Warn: single live PID differs from metadata, non-authoritative scheduler, unknown owner, no active scheduler. Untested: inventories missing/empty, no verified runtime PID. |

## 4. Report shape and overall mapping

```js
{
  schemaVersion: 1,
  kind: 'shall.runtime-diagnostics',
  capturedAt: '<same ISO timestamp as the snapshot>',
  overall: { status: 'ready' | 'needs_attention' | 'untested', label: 'Ready' | 'Needs attention' | 'Untested', summary: '…' },
  counts: { pass, warn, fail, untested, total: 10 },
  checks: [{
    id, title, status,
    summary,          // bounded, safe text
    details,          // whitelisted facts; `details.codes` (issue codes) only when status !== 'pass'
    remediation,      // null for pass; else { code, summary, steps: string[], automatic: false, forIssue }
  }],
  limits: [ /* static RUNTIME_DIAGNOSTICS_LIMITS */ ],
}
```

- Overall precedence: any `fail` **or** `warn` → `needs_attention`; else any `untested` → `untested`;
  else `ready`. Counts always sum to `total` and match the check statuses.
- `remediation` is generated from a static table keyed by issue code. It is manual
  (`automatic: false`), non-destructive and never interpolates snapshot text (only validated
  numbers/versions/labels appear in summaries). The evaluator repairs nothing.
- The report is deep-frozen and deterministic: identical snapshots (including different JSON key
  order) yield identical reports; the input snapshot is never mutated.
- Serialization validation rejects tampered reports: wrong enum/label, wrong check order/title,
  count mismatch, remediation on a pass, `automatic !== false`, forbidden raw-data keys, cycles,
  non-finite numbers, functions/undefined, non-plain objects, over-long strings/arrays/depth.
  `serializeRuntimeDiagnostics` validates, stringifies (64 KiB cap), re-parses and re-validates.

### Privacy / no-leak guarantees

- The report copies only whitelisted, bounded primitives: booleans, counts, validated versions,
  safe label tokens, validated loopback URLs, and issue/remediation text authored by the module.
- Raw HTTP bodies, foreign `app` names, command lines/argv, environment, logs, config extras,
  prompts, database rows and repository contents are never copied. `details.codes` are issue codes
  only; `details.url` is emitted only after loopback/no-credential URL validation.
- A report-level key denylist (`body`, `token`, `secret`, `prompt`, `contents`, `headers`,
  `command`, `argv`, `env`, `log`, …) is enforced during validation/serialization.
- Tests inject marker secrets/prompts/repo contents into extra snapshot fields and assert the
  serialized report contains none of them (and still evaluates `ready` for the healthy baseline).

## 5. Tests / evidence

Run from this worktree (`node --version` → v24.15.0):

```text
node --test packages/shall-product/test/runtimeDiagnostics.test.js
→ tests 33, pass 33, fail 0, skipped 0, exit 0

node --test packages/shall-product/test/*.test.js
→ tests 231, pass 231, fail 0, skipped 0, exit 0

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 899, pass 898, fail 0, skipped 1 (pre-existing skip), exit 0
```

Note: one intermediate full-suite run hit a transient `shall-benchmarks` timing failure
(`runFixture scores a correct model answer end-to-end`, 67 vs 100); that file passed in isolation
and the full suite passed again on the next run (result above). It is unrelated to these new files.

The 33 new tests use only synthetic fixtures and cover:

- healthy baseline → all ten checks pass, `Ready`, canonical order/titles, deep-frozen result,
  deterministic output for reordered/frozen snapshots, snapshot immutability, JSON round-trip and
  report validation;
- absent/malformed observations → `Untested` (never a guessed pass), hard-invalid snapshots rejected
  with typed `RuntimeDiagnosticsError`; malformed nested observations degrade only their check;
- runtime ownership: wrong checkout/entry/profile id/host/port/dataDir/stateDir, stale PID, invalid
  or missing metadata, starting state, PID mismatch, unmanaged live runtime, `expectRunning:false`,
  stale/busy/fresh/aged lock, quoted command lines with spaces, NFC vs NFD Unicode paths,
  traversal/invalid paths;
- runtime version mismatch/missing; Node too old/exact minimum/missing; dependency missing,
  mismatched, unobserved, extra;
- port owned by runtime, foreign PID conflict, anonymous holder, free/`not-listening`, denied,
  error, drift, non-loopback host/listener, missing observation;
- bundle missing entry/icon, tiny/empty icon, unreadable/missing config, wrong root/identity/port/
  node-bin/SHALL_ROOT, hash mismatch, missing hash/size, entry escaping the bundle, invalid root,
  missing bundle/expectation/info/config/entries;
- endpoint HTTP 200 from a foreign/malformed service is rejected and its body/prompt not echoed;
  503, unreachable, redirect, remote/credential URL, wrong URL port/path, version mismatch/missing,
  data-profile unreported/mismatch/incomplete, profile supplied from body;
- database missing/unreadable/corrupt/not-ready/missing migrations/wrong path; missing readiness/
  integrity/migrations observations become Untested; corrupt text never echoed;
- login registration matching/mismatching preference, approval-required, unknown status, non-macOS,
  sign-in never assumed, recorded sign-in flag, duplicate/stale/unexpected/missing startup items;
- crash loop at/above threshold, recent crashes below threshold, old/future/boundary timestamps,
  recovering/backoff/failed/exhausted/last-recovery-failed/disabled-with-crash, missing/invalid
  history;
- duplicate live runtimes, duplicate schedulers, foreign scheduler, non-authoritative/unknown-owner/
  no-active/started-only schedulers, missing/empty inventories, same-PID/dead/not-runtime dedupe,
  runtime-PID mismatch;
- privacy markers across all sections, forbidden report keys, tampered report validation
  (counts/enums/order/titles/remediation/forbidden keys/NaN/function/undefined/cycle),
  serialization rejection, parse/round-trip; every non-pass check has a specific mapped manual
  remediation and every pass check has none; pass/warn/fail/untested → overall transitions and counts.

Limits of evidence: in-memory unit fixtures only; no live snapshot collector, HTTP route, UI,
screenshot, installed-bundle inspection, or real sign-in/Dock observation was performed here.

## 6. Integration notes for Lead (NOT implemented here)

1. **Collector required.** This branch has the evaluator only. Add an additive, read-only collector
   (suggested new module) that builds the snapshot from trusted expectations (installed profile
   config from the launcher/app) plus observations. Never fabricate a missing observation; leave
   the field out so the check stays `Untested`.
2. **Existing read-only sources in this base:**
   - `scripts/shall.mjs` exports `resolvePaths`, `readPidFile`, `isPidAlive`,
     `readProcessCommand`, `isLocalRuntimeCommand`, `probeHealth` and `getRuntimeStatus`. Use
     `readPidFile(paths.pidFile)` + `isPidAlive`/`readProcessCommand` for `runtime.metadata`/`process`;
     `getRuntimeStatus` is read-only too (no lock) and its `--json` object exposes
     `state/pid/port/host/url/pidFile/reasonCode/health.version` but not every metadata field.
     `resolvePaths()` yields `dataDir`, `stateRoot`, `runDir`, `logDir`, `pidFile`, `lockFile`.
   - Lock file content is `{ pid, createdAt }` (0600, mode from `acquireLock`); read it without
     creating the operations lock. Race-safe snapshot: record `exists:false` only when the file
     was confirmed absent.
   - `/api/v1/health` currently returns `{ status:'ok', app: brand.appName, version:'0.1.0', time }`.
     `/api/v1/readiness` returns `{ ready, migrations }`. Feed those to `observed.endpoint.body` /
     `observed.database.readiness`.
   - In-app scheduler facts are available in the existing `health.diagnose({ runtime: { scheduler:
     { started, active }, … } })` call inside `GET /api/v1/health/diagnose`; the collector still
     needs the scheduler’s owning runtime PID and instance identity for `observed.instances`.
3. **Endpoint data profile gap (must be closed before endpoint identity can pass).** The base
   `/api/v1/health` payload has **no data-profile field**. This module accepts
   `observed.endpoint.dataProfile` or `body.dataProfile` as `{ id, dataDir }`, but with today’s
   payload the check will be `warn` (`endpoint-profile-unreported`) even when app/version match.
   Integration should add a data-profile identity field to the health response (shared `app.js`
   edit, outside this workstream’s scope) or otherwise populate the observation from a truthful
   source. Do not fill it from the expected values without observing it. The expected identity
   (profile id, dataDir, version, appName) must come from trusted host config, not from the
   runtime response being tested.
4. **Bundle / startup / recovery observations** come from the other V6.3 workstreams (native host,
   installer, startup policy, runtime profile): installed bundle root/entries/Info.plist/
   `runtime-config` (`SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`), actual macOS login-item
   registration, and crash/recovery state. Only mark `startup.signInVerified: true` after a real
   post-sign-in launch was observed; Launch at Login and Dock cold start remain manual evidence.
5. **Suggested additive route (not added):** e.g. `GET /api/v1/runtime/diagnostics` returning the
   validated report (and optionally the snapshot or its hash), or compute in the web client from a
   snapshot JSON endpoint. Keep it loopback/authenticated like other `/api/v1/*` routes. Do not
   overload the existing V5 `GET /api/v1/health/diagnose` response (DB/backlog `HealthService`);
   compose both in the UI if “Diagnose Shall” needs both views. `src/index.js` was intentionally
   not edited — import `runtimeDiagnostics.js` directly until the Lead wires an export.
6. **No live side effects.** The evaluator never starts/stops, writes, deletes, kills or repairs.
   Remediation steps point to existing CLI/app flows (`node scripts/shall.mjs status --json`,
   `start`, `stop`, `restart --port`, macOS Login Items, backup/restore). Do not auto-run them from
   the diagnostics surface without the owner’s explicit action.
7. **Presentation.** Use `CHECK_TITLES`, `OVERALL_LABELS` and `report.checks[].status` directly;
   tests assert those titles/labels. `details.codes` are stable issue codes suitable for
   deep links/telemetry; `remediation.forIssue` names the code being addressed.
8. **Privacy review.** If the Lead adds route output, return the validated report (or its serialized
   string); do not add raw snapshot content to the response. `validateRuntimeDiagnosticsReport` +
   `serializeRuntimeDiagnostics` exist for that boundary.

## 7. Limits / deliberately not done

- No collector, HTTP route, web-client UI, menu-bar status or settings surface; no `app.js`,
  `src/index.js`, existing docs or migration edits. No real snapshot/live-server test was run.
- The evaluator trusts the collector’s observations (it is an evaluator, not a probe). It cannot
  detect a collector that lies; it does enforce identity consistency, missing-data-as-Untested,
  whitelisting and report validation.
- No full semver range support: Node minimum is a plain numeric version (optional prerelease
  lexical compare); runtime version equality is canonical `major.minor.patch[-pre]`.
- No code-signing/notarization verification, no bundle signature check, no cryptographic
  provenance of the snapshot/report; `sha256` is only compared when both expectation and
  observation supply it.
- `runtimePid` comes from `observed.runtime.process.pid` (else metadata pid), so duplicate-runtime
  and port/scheduler ownership accuracy depends on the collector enumerating live processes and
  setting `isRuntimeCommand`/`verified`.
- Crash window is anchored to the snapshot `capturedAt`, not a clock; clock skew beyond that is the
  collector’s concern. Future crash timestamps are ignored.
- Windows path normalization is textual/best-effort; startup/login checks are macOS-only and report
  Untested on other platforms.
- Startup sign-in launch, Dock cold start and installed-app bundles are not verified by this pure
  evaluator; they need separate real observations.
- Report is capped at 64 KiB with bounded strings/arrays/nodes; it is a diagnostics summary, not a
  log transport or history store. Nothing is persisted or audited here.
- No automatic remediation, no background repair, no killing of processes, no deletion. Remediation
  is static, safe, manual guidance only.
