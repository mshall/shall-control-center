# Cezar Scheduler Integration — Evidence, Decision, and Plan

**Status:** Proposed — **probe only**; no scheduling behavior changed  
**Date:** 2026-12-21  
**Scope:** worker 11 (second wave), branch `swarm/cezar-scheduler-bridge`, base `f01ae33`  
**Related:** ADR-001 and ADR-007 in `docs/implementation/ARCHITECTURE_DECISIONS.md`, `docs/architecture/DATABASE.md`, `docs/guides/KNOWN_LIMITATIONS.md`

## 1. Decision

**Do not delegate `DurablePromptScheduler` claims or execution to Cezar in this change.** Cezar's
task store and queue are real, but its only safe external entry point is its own **project-scoped
HTTP API**, and wiring that while the current prompt worker still executes the same row would run
the work twice.

What ships instead:

1. **Read-only, offline capability probe** — `packages/shall-execute/src/cezarBridge.js`
   (`probeCezar()`). It reports `available: false` in **every** state, with `reasonCode`, `reason`,
   `requiredSteps`, and vendor evidence (`present`, `versionMatchesPin`, `commitMatchesPin`,
   `missingSignals`). It never launches the cockpit, opens a socket, spawns a process, or writes a
   file. Tests are in `packages/shall-execute/test/cezarBridge.test.js`.
2. **No scheduling change.** `DurablePromptScheduler` (`packages/shall-execute/src/scheduler.js`)
   remains the only claim/lease owner for `prompt_runs`; its worker still runs prompt work locally
   in `apps/local-runtime/src/app.js`.
3. **Recommended ADR (number to be assigned by the integrator; §7).** Keep the durable prompt
   scheduler as the single claim owner for chat prompts; reach Cezar's `RunManager` only through a
   narrow, opt-in, project-scoped HTTP handoff introduced in a follow-up change.
4. **Never integrate by writing Cezar's on-disk store.** `runs.json` is a hot-store owned by a live
   `RunStore`/`RunManager`; its own source says the cross-process merge is "not execution
   ownership" (`vendor/cezar/packages/cezar/src/runs/store.ts:2632`).

No existing product file, scheduler, runtime, or vendor file was modified by this worker.

## 2. Evidence base (what was actually done)

* `git submodule update --init --depth 1 vendor/cezar` inside the assigned worktree **succeeded**.
  * Submodule HEAD is `c5385ca4e242e452e0c80e5a6f2e047d4c390f1d`, matching the gitlink in base
    `f01ae33` and `NOTICE`.
  * `vendor/cezar/packages/cezar/package.json:3` reports `"version": "0.21.0"`; the probe test
    asserts the real tree matches `CEZAR_PIN`.
  * The initialized vendor tree has no local modifications.
* **Not present** in this fresh worktree: `vendor/cezar/node_modules/`,
  `vendor/cezar/packages/cezar/dist/index.js`, and `<repo>/.ai/cezar/`. The vendored source is
  readable, but it is not runnable without an install/build. The probe reports those two runtime
  booleans (`vendor.nodeModulesPresent`, `vendor.serverDistPresent`).
* All Cezar line numbers in this document are at that pinned commit and are relative to
  `vendor/cezar/` unless written otherwise. Shall paths are relative to the repository root.
* **Tests run:** `node --test packages/shall-execute/test/cezarBridge.test.js` → **8 pass, 0 fail**
  (Node v24.15.0). Seven tests use synthetic temp fixtures; one reads the real pinned
  `vendor/cezar` read-only and skips cleanly if the submodule is absent. No network, no Cezar server,
  no provider execution.

## 3. What Cezar actually provides (source-inspected)

### 3.1 Task record and durable hot-store — `RunStore`

| Fact | Evidence (pinned `vendor/cezar/`) |
|---|---|
| Task record is `RunRecord` (`id`, `title`, `workflow`, `task`, `status`, `steps`, timing, …) | `packages/cezar/src/runs/store.ts:177` (`runRecordSchema`), type at `:601` |
| Run status vocabulary | `packages/cezar/src/runs/store.ts:51` — `queued \| running \| waiting \| review \| done \| failed \| cancelled` |
| Per-project data dir | `<repoRoot>/.ai/cezar` — `packages/cezar/src/server/project-context.ts:249`, `packages/cezar/src/workflows/run.ts:1821` |
| Index plus per-run event log | `runs.json` (array of `RunRecord`) and `.ai/cezar/runs/<runId>.ndjson` — `packages/cezar/src/runs/store.ts:1380`, `:2478-2479`, `:1924`, `:1939` |
| Open / create / read / update | `RunStore.open` `:1380`; `listRuns` `:1494`; `listPersistedRuns` `:1499`; `getRun` `:1508`; `createRun` `:1512` (starts `status: 'queued'`, `:1551`); `updateRun` `:1573`; `appendEvent` `:2056` |
| Durable write path | `flush` `:2383`; strict creation flush `:2394`; `saveNow` `:2601` takes `lockRunIndex` (`:1232`, `:2607`), merges with the on-disk index (`:2608`), writes a temp file and renames (`:2612`) |
| Cross-process semantics | merge comment at `:2629-2633`: concurrent edits to the same field are last-writer-wins and **"this is not execution ownership"**; deletion tombstones are explicitly not provided |

`createRun` is synchronous and in-memory first; the owning `RunStore` persists with a debounce or a
strict `flushCreatedRun`. Reading `runs.json` read-only is safe. **Writing it from another process is
not an integration protocol**: it bypasses queue admission, the workspace concurrency gate, and
recovery/lifecycle ownership, and can race the server's own snapshot merge.

### 3.2 Queue and crash recovery — `RunManager` (in-process, per server)

| Fact | Evidence |
|---|---|
| `RunManager` owns the queue | `packages/cezar/src/workflows/run.ts:1623`; `private readonly queue: string[]` at `:1652` |
| Admission and pumping | `startRun(...)` at `:2228`; `pump()` at `:2585` |
| Concurrency is an in-process semaphore | `WorkspaceSemaphore` constructed/registered at `:1828-1829`; gates in `pump()` at `:2601-2610` (workspace `maxParallel()` `workspace/semaphore.ts:251`, per-project `projectMaxParallel()` `:371`) |
| Recovery on open | `recover()` at `:2813` re-queues/revives `queued`, `waiting`, `running` runs from the store (`RunStore.open(dataDir, { keepLive: true })`, `server/project-context.ts:252`, then `new RunManager(...)` `:257`, then `manager.recover()` `:279`) |
| Per-project context | `server/project-context.ts:249` builds `{store, manager, dataDir}` lazily per registered project; one shared semaphore |

There is **no public claim/reserve/lease endpoint** for an external scheduler. The only admission API
is a task-creation request (`POST /runs`), and it immediately hands the new run to
`manager.startRun(...)` (`packages/cezar/src/server/server.ts:5681`). The queue itself lives only in
the server process. `RunStore` has no lease-owner column comparable to Shall's `prompt_runs`
(`lease_owner`, `lease_expires_at`, `heartbeat_at`).

The source does not provide cross-process execution ownership for the same project. I did not
verify what (if anything) stops two Cezar server processes from opening the same repo on different
ports, so treat a second process as unsafe.

### 3.3 Other schedulers in Cezar (not a general task queue)

`packages/cezar/src/automations/scheduler.ts` contains `ProjectAutomationScheduler` (`:66`),
`ProjectTrackerAutomationScheduler` (`:188`) and `WorkspaceAutomationScheduler` (`:331`). They fire
**automations** (GitHub/tracker polls and time/event schedules) through `ScheduleRunner`
(`automations/schedule-runner.ts:69`) and ultimately create runs. They are not an API for an
external process to claim or pump ordinary prompt work.

### 3.4 Execution runners and sub-agent dispatch

* Runners implement `AgentRunner`; the run specification is `AgentRunSpec`
  (`packages/cezar/src/core/agent-runner.ts:70`), the runner ids are `RUNNER_IDS` (`:40`), and
  `createRunner(...)` is at `packages/cezar/src/core/runner-factory.ts:22`. Runner implementations
  spawn provider CLIs (Claude, Codex, Cursor, …).
* `RunManager` selects/launches them only for runs it already owns. There is no standalone HTTP
  "run this task on runner X and hand me back a receipt" API; `runner` is a field of `POST /runs`.
* Sub-agent fan-out (`packages/cezar/src/dispatch/engine.ts`, `MAX_CHILDREN_IN_FLIGHT`, header
  comment `:1-8`) is parent-run → child-run dispatch inside Cezar, not external delegation.

### 3.5 HTTP API surface (the only safe handoff)

All routes below are registered on a project-scoped sub-app and mounted **twice** under
`/api/v1/p/:projectId/...` and `/api/v1/...` (`packages/cezar/src/server/server.ts:808`, `:1975-2010`).
Unscoped routes bind to the **boot project**; `default` or the boot project's own id also resolves to
it; other ids resolve from the workspace registry.

| Route | Evidence | Notes |
|---|---|---|
| `GET /health` (i.e. `/api/v1/health`) | `server/server.ts:2268` | read-only discovery: `version`, `capabilities`, project ids/names, boot project; CORS-open |
| `GET /projects` (workspace registry) | `server/server.ts:3377` | same-origin; includes project roots |
| `GET /workflows` | `server/server.ts:4488` | catalog = built-in `quick-task` plus `<root>/.ai/cezar/workflows/*.{yaml,yml}` (`workflows/load.ts:8`, `:24-30`) |
| `POST /runs` | `server/server.ts:5581` | create **and enqueue**: validates body → loads workflow → checks providers → `manager.startRun(...)` at `:5681`; 201 returns a `RunRecord` (or `{runs}` when `variants > 1`) |
| `GET /runs` | `server/server.ts:5473` | project task list |
| `GET /runs/:id` | `server/server.ts:5686` | one task record |
| `POST /runs/:id/cancel` | `server/server.ts:5782` | `manager.cancel(id)`; returns `{cancelled}` |
| `GET /runs/:id/history` | `server/server.ts:5693` | transcript/history route (not exercised here) |

`createRunInputSchema` (`packages/contract/src/runs.ts:1420`, base at `:1334`) requires **exactly one
of `workflow` or `steps`** (refine `:1420-1425`) and a non-empty `task` (max 100,000 chars, `:1341`)
or attachments. The body may also carry `model`, `runner`, `reasoningEffort`, `agentProfile`,
`worktree`, `newBranch`, `branch`, `readOnly`, `autonomous`, `systemPrompt`, `images`, `dispatch`,
`startedByManager`, etc. **It has no client-supplied run id and no create
idempotency key** — `createRun` falls back to `randomUUID()` (`runs/store.ts:1531`). A blind retry of
a timed-out `POST /runs` can therefore create a second task.

Unknown workflow → 404 (`server/server.ts:5607`). Provider refusal → 409
(`providerActionError(...)`, `server/server.ts:5620`). A successful `POST /runs` means "queued or
immediately started", not "stored for later".

### 3.6 Project registry, ids, and data directory

* Per-user registry: `~/.cezar/config.json` — `workspaceConfigPath()` at
  `packages/cezar/src/paths.ts:107`; `CEZ_HOME` overrides the base (`cezarHomeDir()` `:28`).
* `registerProject(root)` / `listProjects(selector)` at
  `packages/cezar/src/workspace/projects.ts:176` / `:348`; ids are slugs from the directory basename
  (`allocateProjectSlug` `:76`), with reserved `default`/`new`/`settings`/`api`/`p`/`assets` (`:33-47`).
  `default` is the boot project alias.
* Each project's state is `<root>/.ai/cezar` (`server/project-context.ts:249`, `:36`).
* A Shall `repositories.local_path` can be matched to a registered Cezar project root, but **Shall
  currently stores no Cezar project id** (grep for `cezar` in `apps/` and `packages/*/src` finds only
  comments, backup metadata, and cockpit UI strings). Mapping is a required, explicit step later.

### 3.7 Security posture of the local API

`packages/cezar/src/server/server.ts:1870-1970` documents and implements the local-mode guard:

* Host allowlist (loopback Host header only) for `/api/*`; `/api/v1/health` is the one CORS-open
  read-only route.
* Same-origin write guard for POST/PUT/PATCH/DELETE: if an `Origin` header is present it must match
  the served authority (with a narrow Vite dev-proxy exception); cross-site `Sec-Fetch-Site` is
  rejected.
* **There is no bearer token/auth on the local API.** Any local process that can reach the loopback
  port can create a task — and a task can run a shell-capable agent. This is a privileged local
  surface; a bridge must use loopback only, never expose the port, and never let task text or
  credentials leak through logs.

## 4. The current Shall prompt scheduler (what would overlap)

| Fact | Evidence (repo root) |
|---|---|
| Durable scheduler over canonical SQLite `prompt_runs` | `packages/shall-execute/src/scheduler.js:21`; table `packages/shall-store/migrations/0010_prompt_runs.sql:4`; lease/cancel/queue columns added in `0011_safe_execution.sql:7-27` |
| Atomic claim in a write transaction | `scheduler.js:102-149` (`BEGIN IMMEDIATE` `:106`), priority + least-recently-served project ordering |
| Lease + heartbeat + monitor | defaults `scheduler.js:24` (`leaseMs = 15_000`); heartbeat `:187`; monitor `:202`; expiry recovery `recoverExpired()` `:55` (requeues stale `running` rows) |
| Cancellation | `scheduler.js:246`; in-flight abort flag |
| Wiring and worker | `apps/local-runtime/src/app.js:904` constructs `DurablePromptScheduler` with `runPromptRun` (`:705`); `POST /api/v1/prompts` inserts a queued row and calls `scheduler.kick()` (`:912`, `:963`) |
| Work-item side effects | `runPromptRun` moves Shall `work_items` between stages and writes checkpoints locally (e.g. `moveWorkItem(... 'code_review' ...)` in `app.js`) |

So **two independent queues exist today by construction**: Shall's `prompt_runs` lease queue and
Cezar's in-process `RunManager.queue`. ADR-007 (`docs/implementation/ARCHITECTURE_DECISIONS.md:54`)
already records that the scheduler "has not been wired to claim/delegate through the vendored Cezar
task scheduler"; `docs/guides/KNOWN_LIMITATIONS.md:3` says the same. That is the honest state.

## 5. Why direct integration is not safe today

| # | Risk / gap | Evidence | Consequence if ignored |
|---|---|---|---|
| 1 | **Double execution** | `app.js:705`, `:904` still run every claimed prompt locally | Routing the same prompt to `POST /runs` without cutting the worker over executes it twice (two branches/worktrees, two provider bills, two work-item transitions) |
| 2 | **No external claim/lease API** | `RunManager.queue` is in memory (`workflows/run.ts:1652`); `POST /runs` immediately calls `startRun` (`server.ts:5681`) | Shall cannot "hand over a claim" to Cezar; it can only submit a new task. The single claim owner must be chosen before cutover |
| 3 | **Direct store writes are unsafe** | `runs/store.ts:2601-2633`: lock + merge, last-writer-wins, "not execution ownership"; queue lives in the server process | Writing `.ai/cezar/runs.json` bypasses admission, the workspace semaphore (`workspace/semaphore.ts:251`, `:371`), and recovery; lost updates/duplicate work likely |
| 4 | **Create is non-idempotent** | no id in `createRunInputBaseSchema` (`contract/runs.ts:1334-1419`); id is `randomUUID()` (`runs/store.ts:1531`); no idempotency key on create | A retry after timeout can duplicate a task; reconciliation by a task marker/listing is needed before any retry |
| 5 | **Project scope hazard** | unscoped `/api/v1/runs` binds to the boot project (`server.ts:1977-1988`); ids come from `~/.cezar/config.json` | A wrong/unscoped call runs in the wrong repository. Shall has no Cezar project id stored today |
| 6 | **Worktree/claim overlap** | Cezar defaults to an isolated task worktree (`workflows/run.ts:7337-7345`, message at `:7345`); `worktree:false` uses a repo-root lease (`:7314-7322`); Shall has its own `packages/shall-execute/src/worktrees.js` | Two provisioning/claim mechanisms can fight over the same repo/branches. The owner must be decided per delegated run |
| 7 | **Status vocabularies differ** | Cezar `RunStatus` (`runs/store.ts:51`) vs `prompt_runs.status` CHECK (`0010_prompt_runs.sql:9`) and work-item stages | Needs an explicit mapping; Cezar `done` must not bypass Shall's verification/DoD gate |
| 8 | **Runnable runtime is missing in this worktree** | no `vendor/cezar/node_modules`, no `packages/cezar/dist/index.js`; package bin is `dist/index.js` (`vendor/cezar/packages/cezar/package.json`) | Source inspection only here; a live endpoint cannot be tested until Cezar is installed/built |
| 9 | **Port contract is broken in this pristine pin** | `vendor/cezar/scripts/dev.mjs:32` hardcodes `let apiPort = 4321` and ignores `CEZ_API_PORT`; the shell spawns `npm run dev` with `CEZ_API_PORT=5467` (`apps/local-runtime/src/app.js:1516-1519`) and probes `http://localhost:5467/p/cezar/` (`:1506-1508`). `patches/0001-cezar-api-port-env.patch.md` documents the intended fix, but it is not present in this worktree's initialized submodule | The embedded cockpit URL and the process's actual port can disagree until the patch is applied/verified. Do not assume the env var works |
| 10 | **Unauthenticated privileged local API** | `server/server.ts:1870-1970` | A bridge increases the number of callers that can start shell-capable agents; bind loopback only, never proxy it |

## 6. What this change ships (truthful capability probe)

### 6.1 Public API — `packages/shall-execute/src/cezarBridge.js`

| Export | Purpose |
|---|---|
| `CEZAR_PIN` | `{ packageName: '@open-mercato/cezar', version: '0.21.0', commit: 'c5385ca…', upstream, license: 'MIT' }` |
| `CEZAR_SOURCE_SIGNALS` | Source markers the probe verifies at the pin (`RunStore`, `RunManager`, create route, health route, create schema, `quick-task`, automation scheduler) |
| `CEZAR_UPSTREAM_ROUTES` | Routes verified in the pinned server source (documentation for a future adapter) |
| `probeCezar({ repoRoot?, vendorDir? })` | Reads `vendor/cezar` (default `<repoRoot>/vendor/cezar`; `repoRoot` defaults to this repo), returns a report with this shape |

Returned shape (key fields):

```js
{
  available: false,                 // always false in this change: no handoff is implemented
  integration: 'probe-only',
  reasonCode: 'vendor-missing' | 'vendor-package-invalid' | 'vendor-version-mismatch'
            | 'vendor-commit-mismatch' | 'source-incomplete' | 'handoff-not-implemented',
  reason: '...',                    // human-readable, states read-only/offline
  requiredSteps: ['...'],           // ordered, actionable; names files/routes
  vendor: {
    path, present, name, version,
    versionMatchesPin,              // true | false | null
    commit,                         // from .git metadata only (no git spawn); null if unavailable
    commitMatchesPin,               // true | false | null
    nodeModulesPresent, serverDistPresent,
    signals: { runStore, runManager, createRunRoute, healthRoute, createRunInputSchema,
               quickTaskWorkflow, automationScheduler },
    missingSignals: ['...'],
  },
  delegation: {
    implemented: false, liveProbePerformed: false, transport: null,
    upstreamRoutes: CEZAR_UPSTREAM_ROUTES,
  },
}
```

`available` has one meaning: **can a caller safely delegate a prompt run to Cezar through this module
now?** It stays `false` even when all source signals match — `reasonCode` becomes
`handoff-not-implemented`. `vendor.present` / `versionMatchesPin` / `commitMatchesPin` are the
vendor-readiness facts, not an availability claim.

### 6.2 Real vs mocked — read this before citing evidence

| Component | Real today? | Notes |
|---|---|---|
| `probeCezar()` source inspection | **Real** | Reads files only; the test suite exercises it against the real pinned `vendor/cezar` read-only |
| Probe fixture tests | **Synthetic fixtures** | Temp dirs with `packages/cezar/package.json`, marker files and `.git/HEAD`; they prove absent/present/version/commit/missing-signal behavior, not Cezar runtime behavior |
| Cezar HTTP API calls | **Not implemented, not exercised** | No fetch in the module; route paths/shapes come from source reading only |
| Cezar task creation / execution | **Not attempted** | No server started, no provider invoked |
| Shall `DurablePromptScheduler` behavior | **Untouched** | Existing scheduler and runtime files unchanged |

### 6.3 Launch/config requirements a real handoff would need

1. **A running Cezar server built from the pin** — its package bin is `dist/index.js`; this worktree
   has neither `node_modules` nor `dist`. Build with the vendored workspace's own install/build
   steps (`vendor/cezar/package.json` `build:server`).
2. **A known loopback base URL** — do not assume the port env override works (risk 9). Resolve it
   explicitly (`--port` or a reviewed patch) and verify with `GET /api/v1/health` (version and
   capabilities) before allowing any task creation.
3. **A Cezar project id** — read from the running server (`GET /api/projects`) or registry
   (`~/.cezar/config.json`), matched by real path to the Shall repository's `local_path`. The
   caller must pass it in the scoped path `/api/v1/p/:projectId/...`; never use the unscoped mount.
4. **A workflow name or inline steps** — built-in `quick-task` (`workflows/types.ts:244-255`) or a
   valid `.ai/cezar/workflows/*.yaml` in that project; otherwise the API answers 404.
5. **Provider eligibility** — `POST /runs` checks provider action availability first and returns
   409 when blocked (`server/server.ts:5620`); this is not a storage-only write.
6. **Local trust assumptions** — the local API has no bearer auth; loopback + Host/Origin checks
   only. Do not expose the cockpit port to other hosts or browsers.

## 7. Recommended ADR (proposed; add to `ARCHITECTURE_DECISIONS.md` in an integrator-owned change)

> **ADR (number TBD) — One claim owner for prompt runs; Cezar is the execution engine behind a
> project-scoped HTTP handoff.**
>
> **Context.** ADR-001 and ADR-007 name Cezar's task engine as authoritative, but
> `DurablePromptScheduler` today claims `prompt_runs` with SQLite leases and executes them through
> `runPromptRun`. Cezar's `RunStore` is a per-project hot-store and its `RunManager` queue is
> process-local; it exposes task admission/cancel/read over HTTP, not claim/lease handoff.
>
> **Decision.** `DurablePromptScheduler` stays the sole claim/lease owner for chat prompts.
> Delegation to Cezar, when enabled by an explicit per-project opt-in, is a narrow HTTP handoff:
> submit a claimed prompt with `POST /api/v1/p/:projectId/runs`, persist the returned `run.id`,
> observe with `GET /runs/:id`, cancel with `POST /runs/:id/cancel`. Shall never writes
> `.ai/cezar/runs.json` and never instantiates Cezar's `RunStore`/`RunManager` in its own process.
> Cezar's `done` is an execution outcome; it does not mark a Shall work item done without the
> existing verification/DoD gate.
>
> **Rejected alternatives.** (a) writing `runs.json` directly — conflicts with the store's own
> "not execution ownership" contract and bypasses admission/semaphore/recovery; (b) importing
> `RunStore`/`RunManager` in-process — needs a TS build and creates a second non-queue writer on the
> same store; (c) replacing the prompt scheduler outright — no external claim API exists on
> Cezar's side and it would drop prompt-specific lease/cancel semantics; (d) leaving two live
> execution paths — the current double-execution risk.
>
> **Consequences.** Until the phases in §8 land, `probeCezar().available` remains `false` and the
> local worker remains authoritative. The "one scheduler" UI copy is a target, not a completed fact.

## 8. Step-by-step integration plan (follow-up work; each step has a gate)

### Phase 0 — Make the pinned Cezar runtime verifiable (no product scheduling change)

1. Initialize the submodule in dev/CI bootstrap (or fail the cockpit step with the probe's
   `requiredSteps`). Build the Cezar server (`vendor/cezar/package.json` → `dist/index.js`).
2. Resolve the port contract (risk 9): apply the reviewed `patches/0001-cezar-api-port-env.patch.md`
   via the normal patch protocol, or invoke the server with an explicit `--port`; assert
   `GET http://127.0.0.1:<port>/api/v1/health` returns `version` and `capabilities` from the
   expected pin. Do not add an unreviewed vendor edit.
3. Keep `probeCezar()` wired only to reporting; no `POST` yet.

**Gate:** a health-only smoke passes against a loopback server started from the pin; killing it
leaves no processes; no task is created.

### Phase 1 — Explicit project mapping and persistence fields (own migration prefix)

1. Add additive columns/indexes on `prompt_runs` (e.g. `cezar_project_id`, `cezar_run_id`,
   `cezar_state`, `cezar_handoff_at`, a unique partial index on non-null `cezar_run_id`). This is a
   new migration; do not edit existing product files in this worker's scope.
2. Resolve a Shall project to a Cezar project id by **real-path equality** between
   `repositories.local_path` and a root from Cezar's `GET /api/projects`/registry; persist the
   mapping and require an explicit opt-in flag. Never fall back to the unscoped `/api/v1/runs`
   boot project.
3. If mapping is missing/ambiguous/drifted, the capability answer is `available:false` with the
   specific reason; no task is submitted.

**Gate:** an unknown/missing Cezar project cannot cause a `POST`; a mapped project resolves to the
expected Cezar project id in tests.

### Phase 2 — Handoff adapter (new module, injected fetch, no scheduler change yet)

1. Build the create body as `{ task, workflow: 'quick-task' }` (or an approved custom workflow /
   inline `steps` consistent with `createRunInputSchema`). Put a stable machine-readable marker in
   `task` (e.g. `[shall:prompt_run=<id> work_item=<id>]`) so a timed-out create can be reconciled
   by listing `GET /runs` — there is no idempotency key on create. Validate the response has
   `id`, `status`, `steps`.
2. Persist the returned run id **before any other side effect**; record intent (attempted-at) first.
   A crash between POST and persist must be reconciled by searching for the marker, never by a
   blind retry.
3. Status reader and explicit mapping table:
   `queued → queued`, `running → running`, `waiting → waiting`, `review → waiting (human review)`,
   `done → waiting (unverified)` until Shall verification passes, `failed → failed`,
   `cancelled → cancelled`. Never let Cezar's `done` mark a `work_item` done.
4. Cancellation: `DurablePromptScheduler.cancel` (when a `cezar_run_id` exists) calls
   `POST /runs/:id/cancel` and records both states; do not claim local cancellation before Cezar
   acknowledges it (or record a pending-cancel state explicitly).
5. Decide and enforce the worktree owner: for delegated runs, either let Cezar create its default
   isolated worktree and tell Shall's `worktrees.js` registry not to claim the same branch, or pass
   `worktree:false` with explicit branch handling. Do not allow both to provision in parallel.

**Gate:** offline contract tests against mock HTTP responses built from the pinned schemas; a
duplicate-submit test (2 scheduler instances / 1 per-project slot) shows exactly one `POST` per
claimed `prompt_run`; crash-after-POST-before-persist is reconciled without a duplicate task.

### Phase 3 — Cut the prompt worker over (behind a flag, default off)

**Option A (recommended, bounded):** `DurablePromptScheduler` keeps claiming with its existing
leases; the delegated branch of `runPromptRun` submits once and then polls/awaits Cezar, keeping
the lease heartbeat. A new lease owner resumes from the persisted `cezar_run_id` instead of
creating a second task.

**Option B (cleaner long-term, much larger):** Cezar becomes the admission owner for delegated work
and Shall only mirrors status. This needs a proper claim/external-id contract on Cezar's side; the
current API does not provide one. Do not pretend it exists today.

Keep a flag (`SHALL_CEZAR_HANDOFF`, default off) and a rollback to the current local worker. Log
audit events for submit/observe/cancel without dumping prompt text.

**Gate:** lease-expiry/cancel/concurrency tests; feature-off path is byte-identical to today; no
double execution in a live scratch-repo smoke.

### Phase 4 — Verification, DoD, and status reconciliation

1. Keep Shall's existing provider/classification/approval/verification gates before/after
   delegation. Cezar success is provider evidence, not a completion claim.
2. Map Cezar `steps`/failure reasons into Shall checkpoints and `work_items` stages using the
   existing transition vocabulary; reconcile terminal statuses idempotently.
3. Document the two scheduler rows in `docs/architecture/DATABASE.md` and update ADR-007's open-gap
   text only when the wiring is actually verified.

**Gate:** a Cezar `done` with no Shall verification leaves the work item waiting, not done; Cezar
`failed/cancelled` and a task that disappears are handled deterministically.

### Phase 5 — Live smoke, rollout, and rollback

1. Add flag-gated live tests (`SHALL_CEZAR_LIVE=1`) against a loopback Cezar on a scratch repo, with
   no provider spend; keep default `node --test` fast/offline.
2. Roll out per project via explicit opt-in; show probe/availability in the UI. Update the shell's
   "One scheduler" copy only after the gate passes.
3. Rollback = turn the flag off and let the existing local worker run queued `prompt_runs`.

## 9. Exact blockers / unverified items

1. **No live Cezar in this worktree** — vendor dependencies and `packages/cezar/dist` are absent;
   nothing in this change starts or contacts a server.
2. **No persisted Shall project ↔ Cezar project mapping** exists (no column; not read from user's
   `~/.cezar/config.json`, which was not opened).
3. **No handoff code/status mapping/cancel bridging** exists. `probeCezar().available` is
   intentionally always `false`.
4. **Port mismatch** between the shell's `CEZ_API_PORT=5467` expectation and pinned
   `scripts/dev.mjs:32`; needs the documented vendor patch or explicit `--port` before a live probe.
5. **Cross-process server behavior on the same repo** and the exact `recover()` behavior for a
   task submitted while another server owns the queue were not live-tested; treated as unsafe.
6. **Cezar HTTP request shapes were verified by source only**; no request was sent (by design).

## 10. Quick reference — line citations used here

Pinned `vendor/cezar/` (commit `c5385ca4e242e452e0c80e5a6f2e047d4c390f1d`, 0.21.0):

* `packages/cezar/package.json:3` — version; bin `dist/index.js`.
* `packages/cezar/src/runs/store.ts:51, 177, 1232, 1323, 1380, 1494, 1499, 1508, 1512, 1531, 1551,
  1573, 2056, 2383, 2394, 2478-2479, 2601-2633` — RunStatus, schema, store/open/create/save/merge.
* `packages/cezar/src/workflows/run.ts:1623, 1652, 1821, 2228, 2585, 2601-2610, 2813, 7314-7347` —
  RunManager, queue, pump, recover, worktree default.
* `packages/cezar/src/automations/scheduler.ts:66, 188, 331` — automation schedulers.
* `packages/cezar/src/core/agent-runner.ts:40, 70`; `core/runner-factory.ts:22` — runners.
* `packages/cezar/src/dispatch/engine.ts:1-8` — sub-agent dispatch.
* `packages/cezar/src/server/server.ts:808, 1870-1970, 1975-2010, 2268, 3377, 4488, 5473, 5581,
  5607, 5620, 5681, 5686, 5782` — routes, scoping, guard, health/create/cancel.
* `packages/cezar/src/server/project-context.ts:36, 249, 252, 257, 279` — per-project context.
* `packages/cezar/src/workspace/projects.ts:33-47, 76, 176, 348`; `src/paths.ts:28, 107` — registry.
* `packages/cezar/src/workflows/types.ts:244-255`; `workflows/load.ts:8, 24-30` — workflow catalog.
* `packages/contract/src/runs.ts:1334-1419, 1420-1425, 1341` — create-run input schema.
* `packages/cezar/src/workspace/semaphore.ts:176, 251, 371` — concurrency ceiling.
* `scripts/dev.mjs:32` — pinned port hardcode.

Shall (repo root):

* `packages/shall-execute/src/scheduler.js:21, 24, 55, 102-149, 187, 202, 246` — durable prompt
  scheduler.
* `apps/local-runtime/src/app.js:705, 904, 912, 963, 1506-1527` — worker, wiring, cockpit start/probe.
* `packages/shall-store/migrations/0010_prompt_runs.sql:4-24`; `0011_safe_execution.sql:7-27` —
  prompt_runs schema/leases.
* `packages/shall-store/migrations/0001_init.sql:168` — `work_items`.
* `docs/implementation/ARCHITECTURE_DECISIONS.md:54` (ADR-007); `docs/guides/KNOWN_LIMITATIONS.md:3`.
* `patches/0001-cezar-api-port-env.patch.md` — documented port patch.

## 11. Reproduction

```bash
git submodule update --init --depth 1 vendor/cezar
git -C vendor/cezar rev-parse HEAD            # c5385ca4e242e452e0c80e5a6f2e047d4c390f1d
node --test packages/shall-execute/test/cezarBridge.test.js
```

The test's real-vendor assertion is read-only and skips when `vendor/cezar` is not initialized.
