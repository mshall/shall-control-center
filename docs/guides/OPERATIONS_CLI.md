# Vanthor — Operations CLI

> **Canonical command:** `vanthor` · **Deprecated compatibility alias:** `shall-control-center` · **Legacy invocation path (still works):** `node scripts/shall.mjs …`
>
> **Canonical CLI configuration variables:** `VANTHOR_DATA_DIR`, `VANTHOR_STATE_DIR`, `VANTHOR_RUN_DIR`, `VANTHOR_LOG_DIR`, `VANTHOR_HOST`, `VANTHOR_PROFILE_CONFIG`. Each accepts the legacy `SHALL_*` name as fallback — see [Command name and environment compatibility](#command-name-and-environment-compatibility). Product copy is **Vanthor** (Arabic **فانثور**). See [Vanthor identity and RTL usage](vanthor-identity.md).

`vanthor` is the canonical user-space operations CLI for the local runtime; its
implementation path stays `scripts/shall.mjs`. It can report status, start a
detached runtime, stop the managed runtime, restart it, run read-only diagnostics,
and tail the runtime log. It deliberately refuses broad process-name kills and
only signals a PID from its own metadata file after checking that the PID's
command line and health response belong to the runtime server in this checkout.

`shall-control-center` is a deprecated compatibility alias for the same launcher
and command set. `node scripts/shall.mjs …` also keeps working. All three accept
the same commands, flags and exit codes described below.

## Quick start

Run these from the repository root:

```bash
vanthor --help
vanthor doctor
vanthor status
vanthor start
vanthor status
vanthor logs --lines 50
vanthor stop
```

`vanthor` is the installed canonical bin (`package.json` → `apps/local-runtime/bin/vanthor.mjs`).
From an unlinked checkout, use `node apps/local-runtime/bin/vanthor.mjs …` or the
compatible implementation path `node scripts/shall.mjs …` with the same arguments.

`start` prints the launch URL, for example `http://127.0.0.1:3985/`. The default
host is `127.0.0.1`, and the preferred port comes from `--port`, then the
profile's `SHALL_PORT`, then `PORT`, then `3985`. If the preferred port is busy,
the server selects a later free port (up to 19 attempts) without terminating
anything; the CLI records the actual bound port and reports it.

Useful variations:

```bash
vanthor start --port 3990
vanthor start --host 127.0.0.1 --port 3990 --json
vanthor restart --port 3990
vanthor start --cockpit-autostart
vanthor stop --timeout 15000
vanthor doctor --port 3990
vanthor logs --lines 100
```

## Command name and environment compatibility

Use the canonical `vanthor` command in new scripts and docs.

| Name / variable | Status |
| --- | --- |
| `vanthor` | Canonical command, shown by `--help`. `--version` prints `Vanthor operations CLI <version>`; human messages use the `Vanthor` name and a `vanthor:` error prefix. |
| `shall-control-center` | Deprecated compatibility alias for the same launcher and command set. Human invocations print a deprecation notice to stderr (suppressed with `--json`); stdout and exit codes are identical. |
| `node scripts/shall.mjs …` | Legacy invocation path; still works and behaves the same. The file is also the implementation path. |
| `VANTHOR_DATA_DIR` / `SHALL_DATA_DIR` | Data directory override. |
| `VANTHOR_STATE_DIR` / `SHALL_STATE_DIR` | Base for `data/`, `run/`, `logs/` when DATA_DIR is not set. |
| `VANTHOR_RUN_DIR` / `SHALL_RUN_DIR` | Explicit run directory (PID + lock files). |
| `VANTHOR_LOG_DIR` / `SHALL_LOG_DIR` | Explicit log directory. |
| `VANTHOR_HOST` / `SHALL_HOST` | Default loopback host. |
| `VANTHOR_PROFILE_CONFIG` / `SHALL_PROFILE_CONFIG` | Runtime profile config path. |

- `VANTHOR_*` is canonical and is checked first; the legacy `SHALL_*` fallback applies only when the canonical variable is absent. A canonical variable that is present always wins, **even when its value is the empty string**; explicit empty never falls through to the legacy name.
- Only these six CLI configuration variables are aliased. Other `SHALL_*` names — including security and secret-bearing variables such as `SHALL_API_TOKEN`, `SHALL_ALLOW_REMOTE` and `SHALL_BACKUP_PASSPHRASE`, `SHALL_MARKETPLACE`, `SHALL_AGENT_ADAPTERS_FILE`, plus the headers `x-shall-token` / `X-Shall-Api-Token` / `x-shall-runtime` — are unchanged and stay legacy-only. Do not add `VANTHOR_*` spellings for them; no such aliases are implemented.
- `PORT` is unchanged. The profile file's keys `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT` remain the legacy profile format; only the profile-path environment variable has the `VANTHOR_PROFILE_CONFIG` alias. Port precedence is explicit `--port` > profile `SHALL_PORT` > `$PORT` > `3985`.
- The child runtime still receives the resolved `SHALL_DATA_DIR` and `SHALL_HOST` variable names plus `PORT` and `SHALL_COCKPIT_AUTOSTART` — the existing child-process contract. `VANTHOR_DATA_DIR` and `VANTHOR_HOST` work through the CLI; a directly invoked server keeps using the runtime's legacy variable names.
- `@shall/*` workspace package scopes stay unchanged. The root package name is `vanthor`; `package.json` exposes both bin names (`vanthor` canonical, `shall-control-center` deprecated) pointing at the same launcher, `apps/local-runtime/bin/vanthor.mjs`.

## Commands and exit codes

| Command | Purpose |
| --- | --- |
| `status` | Read the managed PID/metadata file, verify the PID is alive and is this checkout's runtime server, and probe health. Exit `0` only when running and healthy; otherwise `1`. Never writes files or signals processes. |
| `start` | Refuse a duplicate managed instance, spawn a detached runtime, write metadata, and wait for health. Exit `0` on success, `3` when a managed healthy instance is already running, `4` when state cannot be verified, `1` on startup failure. |
| `stop` | Stop only the verified PID from this run directory's metadata file. SIGTERM first; re-verify the PID and send SIGKILL only after the timeout. Exit `0` when stopped or nothing is managed. |
| `restart` | `stop` then `start` while holding one operations lock. The stop half must succeed before the start half runs. |
| `doctor` | Strictly read-only environment checks. Exit `0` when all basic checks pass; `1` otherwise. |
| `logs` | Print trailing runtime-log lines (default `50`). A missing log file is reported with exit `0`. |
| `help [command]` | Show global help or help for one command. |

Global options:

| Option | Meaning |
| --- | --- |
| `--port <n>` | Preferred port; `0` lets the OS assign one. Precedence: `--port` > profile `SHALL_PORT` > `$PORT` > `3985`. |
| `--host <loopback>` | Loopback host to bind: `127.0.0.1`, `localhost`, `::1`, or another `127.x.x.x` address. Default: `$VANTHOR_HOST`, then `$SHALL_HOST`, then `127.0.0.1`. Non-loopback values are rejected. |
| `--profile-config <path>` | Runtime profile file. Default: `$VANTHOR_PROFILE_CONFIG`, then `$SHALL_PROFILE_CONFIG`. Its allowed keys are the legacy-format `SHALL_ROOT`, `SHALL_NODE_BIN`, `SHALL_PORT`. |
| `--timeout <ms>` | Start health wait or stop wait in milliseconds (`100`–`300000`). Defaults: `30000` for start (slow iCloud/disk cold reads), `10000` for stop; restart uses the same value for both halves unless a function caller supplies separate values. |
| `--cockpit-autostart` | `start`/`restart`: allow the runtime to auto-start the Cezar cockpit. Without this flag the child always gets `SHALL_COCKPIT_AUTOSTART=0`, even if the parent environment sets another value. |
| `--force` | `stop`/`restart`: allow stopping when the health probe fails, provided the PID metadata and process command line still verify. It never bypasses command or metadata checks. It never broadens which PID can be signalled. |
| `--lines <n>` | `logs`: trailing line count (`0`–`10000`, default `50`). |
| `--json` | Print one machine-readable JSON object on stdout. Secrets from the environment are never dumped. |
| `--version`, `-h`, `--help` | Print the CLI version (`Vanthor operations CLI <version>`) or help and exit `0`. |

Exit codes are `0` ok, `1` not running or check/start/stop failed, `2` usage or
configuration error, `3` already running (duplicate `start` refusal), and `4`
refused because the managed state could not be safely verified.

## Paths and environment overrides

Default macOS locations (the data directory matches the runtime's own
`resolveDataDir()` implementation). The base is the stable legacy
application-support directory
`~/Library/Application Support/shall-control-center/` (a compatibility
identifier, not current branding); the rows give the default path under it:

| Purpose | Default path (under the base) |
| --- | --- |
| Data directory | `data/` |
| PID/port metadata | `run/local-runtime.json` |
| Operations lock | `run/local-runtime.lock` |
| Runtime log | `logs/local-runtime.log` |

Path overrides:

| Variable | Effect |
| --- | --- |
| `VANTHOR_DATA_DIR` (fallback `SHALL_DATA_DIR`) | Same override the runtime uses for its SQLite data and attachments. When set alone, it also contains `run/` and `logs/` so an isolated data directory gets an isolated PID file and log. |
| `VANTHOR_STATE_DIR` (fallback `SHALL_STATE_DIR`) | Base directory for `data/`, `run/`, and `logs/` when `DATA_DIR` is not set; also acts as the base for run/log files when `DATA_DIR` is set. |
| `VANTHOR_RUN_DIR` (fallback `SHALL_RUN_DIR`) | Explicit directory for the metadata and lock files. |
| `VANTHOR_LOG_DIR` (fallback `SHALL_LOG_DIR`) | Explicit directory for `local-runtime.log`. |
| `PORT` | Preferred port when `--port` is not supplied. |
| `VANTHOR_HOST` (fallback `SHALL_HOST`) | Default loopback host when `--host` is not supplied. A non-loopback value is rejected by this CLI. |
| `VANTHOR_PROFILE_CONFIG` (fallback `SHALL_PROFILE_CONFIG`) | Runtime profile file path. |

Each canonical `VANTHOR_*` variable wins when it is present, even if empty; the
legacy `SHALL_*` name is used only when the canonical variable is absent (see
[Command name and environment compatibility](#command-name-and-environment-compatibility)).
Precedence for run/log locations is explicit `VANTHOR_RUN_DIR` / `VANTHOR_LOG_DIR`,
then `VANTHOR_STATE_DIR`, then an explicit `VANTHOR_DATA_DIR`, then the platform
app-support root. The child process receives the resolved `SHALL_DATA_DIR`,
`SHALL_HOST`, and `PORT`, so its database matches what the CLI reports.

Isolated example:

```bash
VANTHOR_DATA_DIR=/tmp/vanthor-ops-demo/data vanthor start --port 3990
VANTHOR_DATA_DIR=/tmp/vanthor-ops-demo/data vanthor status
VANTHOR_DATA_DIR=/tmp/vanthor-ops-demo/data vanthor stop
```

Directories are created lazily by `start` (and by the lock for stop/restart),
never by `status`, `logs`, or `doctor`.

## What `start` does

1. Validates the loopback host and port, then takes the exclusive
   `local-runtime.lock` in the run directory.
2. Reads `local-runtime.json`. Invalid metadata, metadata from a different
   repository/entry, or a live PID whose command line is not this checkout's
   `apps/local-runtime/src/server.js` is refused with exit `4`; nothing is
   signalled and the file is left untouched.
3. If the recorded PID is alive, its command line matches, and
   `GET /api/v1/health` returns a healthy runtime payload (`status: "ok"`;
   `app` may be canonical `Vanthor` or the legacy `Shall Control Center` channel
   value) at the recorded port, `start` refuses with exit `3`. It does not spawn
   a second server. A live but unhealthy recorded process also refuses with exit `4`.
4. Replaces metadata only for a dead-PID stale file (reported in the result),
   then spawns a detached child from this checkout with:

   ```text
   <node> <repo>/apps/local-runtime/src/server.js --port <requestedPort>
   ```

   The child runs with the repository root as cwd. Its environment inherits the
   caller's environment plus resolved `SHALL_DATA_DIR`, `SHALL_HOST`, `PORT`, and
   either `SHALL_COCKPIT_AUTOSTART=0` (default) or `1` with
   `--cockpit-autostart`. The child variable names stay legacy even when the CLI
   was given the canonical `VANTHOR_DATA_DIR` / `VANTHOR_HOST` names.
5. Redirects child stdout/stderr to `logs/local-runtime.log` (append, mode
   `0600`) and writes metadata atomically (same-directory temp file, `fsync`,
   rename, mode `0600`) with `state: "starting"` and `port: null`.
6. Reads the server's startup line from the new log bytes to learn the actual
   bound port (important when the preferred port was busy), waits for
   `/api/v1/health` to report `status: "ok"` and an accepted `app` (canonical
   `Vanthor` or a legacy channel name; exactly as in step 3) up to the timeout, then
   atomically rewrites the metadata with `state: "running"`, `port`, and `url`
   and prints the launch URL.
7. On an early exit or timeout, terminates only the freshly spawned PID
   (SIGTERM, then SIGKILL for that exact PID after the grace period), removes the
   metadata only if it still names that PID, and exits `1` with the log path.

Final metadata fields are `schema`, `pid`, `port`, `requestedPort`, `host`, `url`,
`repoRoot`, `entry`, `state`, `startedAt`, `readyAt`, and `cockpitAutostart`.
It contains no environment dump and no token. If `start` is interrupted after
spawning but before its final metadata write, the file can remain in `starting`
state with no bound port; `status` reports that honestly, and `stop --force`
can still stop it because the command line and metadata still verify.

## What `stop` does

`stop` reads only `local-runtime.json` in this run directory. It will not search
for processes by name or kill a server that was started manually, by `make`, or
by another checkout.

1. No PID file: report `not managed` and exit `0`.
2. Invalid metadata, metadata for another repository/entry, or a live PID whose
   command line is not this checkout's local-runtime entry: refuse with exit `4`,
   send no signal, and leave the PID file untouched.
3. Dead recorded PID: remove the stale PID file and exit `0`.
4. Live verified PID: additionally require the health response at the recorded
   host/port to match unless `--force` was passed. Without a matching health
   probe, stop refuses with exit `4` and sends nothing. `--force` skips only this
   health requirement; command-line and metadata checks remain mandatory.
5. Send SIGTERM to that exact PID and wait up to the stop timeout (default
   `10000` ms). If it is still alive, re-read metadata and re-check the command
   line. SIGKILL is sent only if the same PID still verifies; otherwise stop
   refuses rather than killing a possibly reused or foreign PID.
6. Remove the PID file only after the process is confirmed gone, and only if the
   file still names that PID. If removal fails, the process state and the
   remaining file are reported; `stop` does not claim clean success.

No `pkill`, process-group kill, or pattern matching is used.

## `status` meanings

`status` is read-only. Its `state` is one of:

| State | Meaning |
| --- | --- |
| `running` | PID alive, command line matches this checkout's server, recorded port/health match. Exit `0`. |
| `not-managed` | No PID file. Exit `1`. |
| `stale` | Dead PID, live PID with a foreign command, or metadata for another repository/entry; `reasonCode` explains which. Exit `1`. |
| `starting` | Verified managed process is alive but metadata has no bound port yet. Exit `1`. |
| `unhealthy` | Verified managed process is alive but its health probe failed. Exit `1`. |
| `invalid` | PID file cannot be read, parsed, or validated. Exit `1`. |

## `doctor` checks

`doctor` never creates directories, writes PID/log files, removes stale files, or
signals processes. It may briefly bind the requested loopback port to test
availability and performs read-only health probes.

Basic checks that affect the exit code:

- Node version is at least `22.5` (workspace engine requirement).
- This checkout contains `apps/local-runtime/src/server.js`.
- `ps` can read process command lines on this platform (needed for PID safety).
- Data, run, and log directories exist and are writable, or are missing with a
  writable nearest existing parent so `start` can create them.
- The preferred port is free, or is in use by the verified managed runtime
  recorded in this PID file. Port busy by anything else fails the basic check.
- PID file state is absent, healthy running, or a dead-PID stale file (warning
  only; `start` replaces it and `stop` clears it). Invalid, foreign, unhealthy,
  or mismatched metadata fails the basic check.

Optional checks report presence of the provider CLIs `ollama`, `codex`, `claude`,
`cursor-agent`, `kimi`, and `opencode` on `PATH` and in documented app-support
tool directories. They are informational and do not affect the exit code.
No provider credentials are read.

## Logs and privacy

- Runtime output is appended to `logs/local-runtime.log` with mode `0600` when
  `start` creates/opens it. There is no rotation; the file grows until you manage
  it. `logs` reads at most the last 2 MiB and prints the requested trailing lines.
- `logs` redacts exact values of environment variables whose names look secret
  (`TOKEN`, `SECRET`, `PASSWORD`, `PASSPHRASE`, `API_KEY`, `ACCESS_KEY`,
  `PRIVATE_KEY`, `CREDENTIAL`) and `Bearer …` tokens before printing. This is a
  best-effort safeguard, not a guarantee: the log file is not encrypted and may
  contain operational data. Review a log before sharing it.
- The CLI never dumps the environment or token values in status, start, stop,
  doctor, help, or JSON output. Child processes inherit the caller environment
  because the runtime needs its normal configuration; the CLI does not print it.

## Limitations and caveats

- **No macOS launcher, menu-bar app, Dock integration, login item, or launchd
  service is included.** This is a command-line operations tool only.
- The existing `Makefile` targets call `node scripts/shall.mjs …` (the legacy
  invocation path) and behave like the same `vanthor` commands; `make stop` is
  the PID-verified stop, never a broad process kill.
- **Loopback only.** The CLI rejects non-loopback `--host` / `VANTHOR_HOST` /
  `SHALL_HOST` values.
  Remote binding via the server's token/opt-in path is out of scope for this CLI.
- **POSIX process inspection is required.** The CLI checks command lines with
  `ps`; macOS and Linux are supported. Windows process inspection is not
  implemented, and `doctor` reports the missing capability.
- **Unmanaged servers are not adopted or detected as duplicates.** Duplicate
  protection depends on the CLI's own PID file. A server started manually or
  with `make`/`npm` has no such file and will not be stopped or counted as a
  managed duplicate. If it occupies the preferred port, a managed `start`
  selects the next free port.
- **Metadata is per run/data directory.** Two different `VANTHOR_DATA_DIR` or
  `VANTHOR_STATE_DIR` values (or their `SHALL_*` fallbacks) have independent PID
  files and logs and can each run a managed instance; they do not coordinate
  with each other.
- **Unhealthy processes require `--force` to stop.** If a managed process is
  alive but health fails, plain `stop` refuses. `--force` still requires the
  recorded PID, matching metadata and command line, and still uses SIGTERM then
  SIGKILL after the timeout.
- **A corrupt or foreign PID file requires inspection.** `start` and `stop`
  refuse rather than overwrite or signal a live process whose relationship to
  this checkout cannot be established. Remove the file manually only after
  checking what owns that PID.
- `restart` uses `--port` / profile `SHALL_PORT` / `PORT` / default `3985` for
  the new instance, not the previous instance's fallback port. It refuses to
  start if its stop half is refused.
- The lock serializes this CLI's mutating commands only; other tools that write
  the same metadata directory can still race it.
- No launch URL is opened in a browser automatically.

## Verification

The CLI test suite uses temporary data/run/log directories, dynamic high
loopback ports, and cleans up its children in `finally` blocks:

```bash
node --test apps/local-runtime/test/ops-cli.test.js
```

It covers help and argument validation, status with no instance, doctor's
read-only behavior, start -> health/status -> duplicate-start refusal -> restart
-> stop -> stopped, port-conflict fallback to the next free port, metadata mode
`0600`, log redaction, stale dead-PID cleanup, and refusal to signal a live
unrelated PID from a forged PID file.
