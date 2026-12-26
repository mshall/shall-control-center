# Vanthor — Owner Quick Start

> **Vanthor identity:** product copy uses **Vanthor** (Arabic **فانثور**). The canonical command is `vanthor` (`shall-control-center` remains a deprecated compatibility alias; `node scripts/shall.mjs …` keeps working); CLI configuration variables use canonical `VANTHOR_*` names with `SHALL_*` fallbacks. Security variables, storage paths, stored workspace/project names and health identifiers keep their stable legacy names — compatibility identifiers, not current branding. See [Vanthor identity and RTL usage](vanthor-identity.md) and the [Operations CLI](OPERATIONS_CLI.md).

## Start, stop, status

From the existing checkout:

```bash
cd "/Users/shall/Library/Mobile Documents/com~apple~CloudDocs/Documents/Me/Personal/Work/Control Center/Shall Control Center"
SHALL_COCKPIT_AUTOSTART=0 node apps/local-runtime/src/server.js
```

Open `http://localhost:3985/`. The server binds `127.0.0.1` by default and chooses the next free port if 3985 is busy without terminating anything. For the cockpit, omit `SHALL_COCKPIT_AUTOSTART=0` or run `make cockpit`.

Preferred managed lifecycle (detached, PID/command/health verified; never kills unrelated processes):

```bash
make start     # vanthor start (equivalent path: node scripts/shall.mjs start)
make status    # pid/health state; exit 0 only when healthy
make logs      # recent runtime log, best-effort secret redaction
make restart   # stop + start
make stop      # only the CLI-managed, verified PID
make doctor    # read-only environment diagnostics
```

The direct equivalent is `vanthor start` / `vanthor status` / `vanthor logs` / `vanthor restart` / `vanthor stop` / `vanthor doctor`; from an unlinked checkout use `node scripts/shall.mjs …`.

Mutable data now lives at `~/Library/Application Support/shall-control-center/data/`. For CLI-managed isolated tests/restores override it with `VANTHOR_DATA_DIR=/absolute/path` (legacy fallback `SHALL_DATA_DIR`; a directly launched server reads `SHALL_DATA_DIR`).

## Installed macOS app

- **Stable channel:** `~/Applications/Vanthor.app` — bundle id `com.shall.controlcenter.personal`, loopback port `3995`.
- **Development channel:** `~/Applications/Vanthor Dev.app` — bundle id `com.shall.controlcenter.dev`, loopback port `3996`.

The pre-W879 installed filenames are accepted only as migration aliases: the Stable installer or the guarded Development deploy moves an owned legacy bundle to a hidden timestamped backup, installs the canonical `Vanthor.app` / `Vanthor Dev.app`, and keeps the backup for rollback. Data and log directories, bundle ids, `ShallHost`, `Shall.icns` and ports are unchanged, so no data migration is needed. Actual installed state is recorded only after a real install or guarded deploy; the [macOS app guide](MACOS_APP.md) keeps the dated V6.3 snapshot as history, and [Local deployment of the Development app](LOCAL_DEPLOYMENT.md) documents the Development migration and rollback.

## Workspaces and projects

- DSH workspace stored under the compatibility name `Shall`: `/Users/shall/Documents/Peraonal/Work/Shall`; project reference `Projects/Shall Control Center` is a symlink to the existing checkout.
- Workspace bootstrap: `make`/runtime creates or verifies the stored `Shall` workspace (compatibility name) and reuses the repo-linked project:

```bash
node scripts/ensure-shall-workspace.mjs
```

Run it twice: the second result must say `"changed": false, "idempotent": true`. In the UI, use the sidebar project picker, or create a project with an explicit existing repo path via `POST /api/v1/projects`.

## Chat and execution

1. Select a project in the sidebar. The sidebar choice becomes the explicit `projectId` in the request; the server never substitutes a different active project.
2. Choose a mode: **Ask** (default; no engineering work item), Plan/Review/Research/Discuss (conversation), or **Execute** (creates a durable work item and requires an authorized repo).
3. Write in Command Center and press Send. An interrupted or restarted process is resumed by the durable scheduler; completed checkpoints are not replayed.
4. Cancel queued, waiting or running work from the thread. Running cancels are cooperative and stop the provider/agent process.

## Installed agents and DeepSeek

Open **Integrations** and use **Settings → AI Agents — Discover Installed Agents**. Discovery is read-only. Tick installed agents, press **Save selected agents**, then use **Test connection**, **Enable/Disable**, or **Create handoff** for interactive agents.

Custom compatible adapters: set `SHALL_AGENT_ADAPTERS_FILE=/absolute/path/adapters.json` before starting; schema and safety rules are in `docs/guides/CUSTOM_AGENT_ADAPTERS.md`. Invalid config returns a clear 400; discovered custom agents still require tick + Save.

DeepSeek Harness is an installed-agent integration with an **honest manual handoff**: create a task package from the composer, open DeepSeek Harness, paste the package, and import the result against the explicit project. No automated DeepSeek execution is claimed.

## Local models and routing

Start the user-space Ollama runtime and verify it:

```bash
make inference-start
make inference-status
```

The discovery card reports Ollama as installed-not-running when the service is down. Local coding runs only through the controlled loop: inspect files, make a real edit, run an allowlisted test/check command, and record git diff + test evidence. A model answer without a verified diff is never accepted.

Loopback runtime management API: `/api/v1/runtime/ollama/health|models|show?name=…|load|unload|remove`. Removal requires `confirm` equal to the exact model name and uses documented `DELETE /api/delete`; no downloads/pulls are triggered automatically. `GET /api/v1/execution/resources` reports scheduler resource state. Optional `SHALL_RESOURCE_AWARE=1` (profile via `SHALL_RESOURCE_PROFILE`) enables conservative resource-aware concurrency; thermal unknown holds at 1 until a verified sampler is supplied.

## Approvals, costs, backups, recovery

- Paid categories C–F remain disabled at $0 additional budget; no silent paid fallback.
- Review changes at the testing/code_review/approval stage before `done`; a zero exit is not completion.
- `make backup` needs `SHALL_BACKUP_PASSPHRASE`; `make recovery-check` restores into scratch and verifies.
- Backups now encrypt regular files under `<dataDir>/attachments` together with the DB, verify per-file hashes, and restore them into an isolated target; short-passphrase failure leaves no plaintext snapshot. See `docs/implementation/BACKUP_RESTORE_EVIDENCE.md` for remaining manifest-breadth limitation.
- Live state migration: `node scripts/migrate-data-dir.mjs --migrate` (refuses unsafe copies, verifies integrity/counts/hashes and writes a manifest; source is untouched).
- `make test`, `npm run secret-scan`, and see `docs/implementation/TEST_EVIDENCE.md` for the latest recorded results.

Full limitations are in `docs/implementation/RELEASE_READINESS.md` and `docs/guides/KNOWN_LIMITATIONS.md`.
