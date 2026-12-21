# V6.3 Runtime authority — safe runtime profile config for the operations CLI

**Status:** BUILT · TESTED (isolated worktree; not merged or pushed)
**Branch:** `swarm/v63-runtime-profile` · **Base:** `0046b9b`
**Scope files (only these were touched):**
- `scripts/shall.mjs`
- `apps/local-runtime/test/v63-runtime-profile.test.js` (new)
- `docs/implementation/workstreams/v63-runtime-profile.md` (this file)

No packaging/installer, `app.js`, client, other docs, or guide files were edited.
`docs/guides/OPERATIONS_CLI.md` is **not** updated (out of scope); the CLI `--help`
text now carries the profile contract, so the lead can fold it into the guide.

## Contract for the launcher (w34)

```bash
node scripts/shall.mjs start --profile-config "$CONFIG" --timeout 30000 --json
# or
SHALL_PROFILE_CONFIG="$CONFIG" node scripts/shall.mjs start --timeout 30000 --json
```

- `--profile-config <path>` / `--profile-config=<path>` is accepted by every
  command; an explicit flag wins over `SHALL_PROFILE_CONFIG`. A blank env value is
  treated as unset. `--help`/`--version` never load a profile.
- The profile applies to `status`, `start`, `stop`, `restart`, `doctor`, `logs`.
  Use the same profile for `status`/`stop`/`restart` when it selects a non-default
  `SHALL_ROOT` (the recorded `repoRoot`/`entry` must match, as before).
- `--timeout 30000` and `--json` behave as before. Validation/start failures exit
  nonzero and emit JSON on **stdout** with a bounded `reasonCode`.
- A healthy managed runtime already present on the same data profile is never
  duplicated: `start` exits **3** and its JSON reports the existing runtime's
  actual `port`/`actualPort`/`url`/`pid`. Read the effective port from JSON; exit 3
  means "healthy runtime exists and was reused", not a spawn failure.
- `start` success JSON includes `state`, `pid`, `port` (actual), `actualPort`,
  `requestedPort` (effective preferred port), `root`, `repoRoot`, `nodePath`, `url`
  and a `profile` diagnostics object.
- Validation failure JSON: `{ok:false, command, code:2, error, reasonCode}`.
  Refusal (exit 4) / startup failure (exit 1) JSON keeps the existing fields and
  adds `root`/`repoRoot`, `requestedPort`, and (where known) actual `port`.

## Profile file format (safe, never evaluated)

One assignment per line; leading whitespace is allowed; blank lines and lines
whose first non-space character is `#` are ignored. Only three keys exist:

| Key | Meaning | Default when absent |
| --- | --- | --- |
| `SHALL_ROOT` | Repository root to run the server from; canonicalized with `realpath`. Must be a directory containing `apps/local-runtime/src/server.js` as a regular file. | The CLI's own checkout (`REPO_ROOT`). |
| `SHALL_NODE_BIN` | Path to the Node executable used to spawn the server. Must be an executable regular file whose `--version` prints `vMAJOR.MINOR…` with version >= 22.5. | `process.execPath`. |
| `SHALL_PORT` | Preferred port, integer `0..65535` (`0` = OS-assigned). | Falls through to `$PORT`, then `3985`. |

Accepted quoting (shell-style words, concatenation allowed):

- `KEY=plain-value` and `KEY=backslash\ escaped\ value` (bash `printf %q` style:
  `\ `, `\'`, `\"`, `\\`, `\=`, `\#`, `\~`, `\&`, `\;`, … outside quotes);
- `KEY='single quoted'` — literal; embedded apostrophes are written `'\''`
  (the installer's form) and parse back to `'`;
- `KEY="double quoted"` — `\"`, `\\`, `\$`, `` \` `` are escapes; no expansion;
- `KEY=$'ansi-c quoted'` — legacy bash `printf %q` form; `\n \t \r \a \b \e \f \v`,
  `\' \" \\ \? \xHH \uHHHH \UHHHHHHHH \cX \nnn` are decoded (octal/hex UTF-8 byte
  sequences are recombined); unknown `\x` sequences keep the backslash;
- adjacent words concatenate (`'a'\''b'`, `"a"b`);
- optional trailing comment introduced by whitespace then `#`; `#` inside a word
  is literal (`3995#x` is not a comment).

Values are **never** passed to a shell or evaluated: `$VAR`, `${VAR}`, `$(...)`,
backticks, arithmetic `$((...))`, globs and `~` are not expanded. A `$(...)` or
backtick value stays literal text (and then usually fails port/path validation).
Tilde-prefixed paths are rejected with a bounded reason code.
`SHALL_ROOT`/`SHALL_NODE_BIN` may be absolute or relative; relative values resolve
against the directory of the config path the caller named (not its symlink
target). Control characters in those paths are rejected. The file must be a
regular file <= 64 KiB, UTF-8 (BOM tolerated, CRLF/LF/CR line endings). The CLI
does not enforce file permissions; the installer writes mode `0644` and this is
configuration, not a secret store.

Unknown keys, duplicate keys, malformed lines, unterminated quotes and empty
profiles fail closed (exit 2); nothing is silently ignored or shell-expanded.

## Port precedence (documented + implemented)

```
explicit CLI --port (including 0)  >  profile SHALL_PORT  >  env PORT  >  generic CLI default 3985
```

- `resolvePort(portFlag, env, profilePort?)` keeps its old 2-argument behavior;
  the optional third argument is the validated profile value.
- `start`/`restart` use the resolved preferred port. If that port is busy the
  server still selects the next free port (up to 19 attempts) and the CLI reports
  the actual port/URL (unchanged).
- `restart` uses the same precedence, not the previous metadata port (unchanged).
- `doctor` inspects the effective port; `status` reports the metadata's actual port.
- Host precedence is unchanged (`--host` > `SHALL_HOST` > `127.0.0.1`) and must be
  loopback (`127.0.0.0/8`, `localhost`, `::1`); the profile has no host key.

## Data/run/log directory validation

The profile does **not** select the data directory: the data profile stays
env-driven (`SHALL_DATA_DIR`, `SHALL_STATE_DIR`, `SHALL_RUN_DIR`, `SHALL_LOG_DIR`,
platform default) through the existing `resolvePaths`.

`start`/`restart` now call `validateRuntimePaths(paths)` before taking the lock or
spawning: `dataDir`, `runDir`, `logDir` must already be writable directories or be
creatable from a writable nearest existing parent. Failure exits **2** with
`reasonCode` `invalid-data-dir`, `invalid-run-dir`, or `invalid-log-dir`; no
directory, lock, metadata or process is created. `status`, `logs` and `doctor`
remain read-only (`doctor` still reports the same dir checks and creates nothing).

## Duplicate-runtime protection on one data profile

The authority is the run directory's PID metadata plus the existing identity
checks — not the requested port or the profile file:

1. metadata schema and fields validate;
2. recorded `repoRoot` and `entry` equal this call's effective root/entry;
3. the recorded PID is alive and its command line is
   `<recorded node> <entry> ...` (existing `node`/`nodejs`/`node.exe`/current
   `process.execPath` rules, plus the new metadata-recorded `nodePath`);
4. `/api/v1/health` at the recorded host/port returns the Shall health payload.

Scenario covered by
`apps/local-runtime/test/v63-runtime-profile.test.js`:

- profile `SHALL_PORT=3995` (dynamic in tests) starts a healthy managed runtime;
- a caller on the **same data profile** running `start` with the generic CLI
  default **3985** (no profile, no `PORT`, no `--port`) gets exit **3**; it never
  spawns. JSON has `alreadyRunning:true`, `reused:true`, `pid` of the existing
  runtime, `port`/`actualPort` = **3995** (actual), `requestedPort` = 3985,
  `url`, `root`/`repoRoot`, `state:'running'`, and `profile:null`;
- the same refusal happens when the caller passes explicit `--port 3985`
  together with the profile (requested 3985, reported port still 3995) and when
  the caller uses the profile without `--port`;
- the PID file and process are unchanged; no new local-runtime process appears
  (checked by PID-set delta) and the health endpoint stays healthy;
- `restart --port <override>` stops the verified instance and starts on the
  explicit port; a following `restart` without `--port` returns to the profile
  port; `stop --profile-config` works through the recorded root/node identity.

Cross-root case (unchanged safety): if the recorded metadata belongs to a
different `repoRoot`/`entry` than this caller's effective root, `start` still
refuses with exit 4 `metadata-mismatch`, sends no signal and leaves the PID file
untouched; the JSON/text now also report the recorded endpoint (`port`, `host`,
`url`, `recordedRoot`) so the actual port is still visible. A live-but-unhealthy
recorded runtime is still exit 4 `existing-unhealthy` and reports its recorded port.

Data profiles remain independent per run directory (different `SHALL_DATA_DIR` /
`SHALL_STATE_DIR` / `SHALL_RUN_DIR` values still do not coordinate) — existing
documented limit. Unmanaged servers (no CLI PID file) are still not adopted or
counted as duplicates.

## JSON diagnostics (added, additive)

`profile` object attached to all command JSON results (null when no profile):

```json
{
  "source": "flag" | "env",
  "path": "<canonical config path>",
  "keys": ["SHALL_ROOT", "SHALL_NODE_BIN", "SHALL_PORT"],
  "root": "<canonical SHALL_ROOT or null>",
  "nodePath": "<canonical node path or null>",
  "nodeVersion": "22.x.y" ,
  "port": 3995
}
```

Only paths, key names, the port and the probed Node version are exposed — never
file text or environment values.

`start` success JSON adds `actualPort` (same as `port`), `root`, `repoRoot`,
`nodePath`, `profile`. `start` already-running JSON adds `reused:true`,
`actualPort`, `requestedPort`, `root`, `repoRoot` (existing `pid`, `port`,
`host`, `url`, `alreadyRunning`, `reasonCode:'already-running'` kept).
`status` JSON adds `root`, `repoRoot`; `doctor` JSON adds `root`, `repoRoot`,
`profile`; `start` refusals add `root`/`repoRoot`/`requestedPort` and actual port
where known.

PID metadata stays `schema: 1` and gains the optional field `nodePath` (absolute
path; `validateMetadata` rejects non-absolute values). Old metadata without
`nodePath` is still accepted and verified exactly as before. New metadata always
records `nodePath`; `isLocalRuntimeCommand(command, repoRoot, nodePath?)` accepts
that exact recorded path as an additional Node executable identity (entry must
still match the root). Stop's re-verification after the health probe and before
SIGTERM/SIGKILL uses the same check; no broad kill/pkill behavior changed.

### Bounded error reason codes (new)

| reasonCode | exit | Meaning |
| --- | --- | --- |
| `profile-unreadable` | 2 | config missing, not a regular file, stat/read failure |
| `profile-too-large` | 2 | config over 64 KiB |
| `profile-syntax` | 2 | line not `KEY=VALUE`, bad key syntax, unterminated/dangling quote, NUL byte, trailing junk |
| `profile-unknown-key` | 2 | key other than the three allowed |
| `profile-duplicate-key` | 2 | same key repeated |
| `profile-empty` | 2 | no supported key found |
| `profile-root-invalid` | 2 | empty/control/tilde root, not accessible, not a directory |
| `profile-entry-missing` | 2 | root lacks `apps/local-runtime/src/server.js` |
| `profile-node-invalid` | 2 | node path inaccessible, not a regular file, probe failed, not a Node version response |
| `profile-node-not-executable` | 2 | node path lacks execute permission |
| `profile-node-version` | 2 | probed Node older than 22.5 |
| `profile-port-invalid` | 2 | not an integer 0..65535 |
| `invalid-node-path` | 2 | programmatic start/restart given a non-absolute node path |
| `invalid-data-dir` / `invalid-run-dir` / `invalid-log-dir` | 2 | unusable directory (file exists at path, not writable, no writable parent) |

Existing refusal/start reason codes are unchanged: `invalid-metadata`,
`metadata-mismatch`, `command-mismatch`, `existing-unhealthy`, `health-failed`,
`already-running`, `exited-during-start`, `start-timeout`, etc. `CliError` now
carries an optional `reasonCode`, which `emitError` adds to JSON error output
(and which appears in the message for human output).

## Compatibility evidence

- `apps/local-runtime/test/ops-cli.test.js` was not edited and passes 6/6.
- Existing flags, help checks, port-conflict fallback, stale-PID cleanup,
  unrelated-PID refusal, stop/restart behavior and JSON fields are preserved.
- The only change to exported helper behavior is additive:
  `resolvePort(..., profilePort?)`, `isLocalRuntimeCommand(..., nodePath?)`,
  optional `profilePort`/`profile` parameters on start/restart/doctor. All prior
  call signatures behave identically.
- Metadata from before this change remains valid; `nodePath` is optional.
- `validateRuntimePaths` is newly exported for reuse in tests/diagnostics.

## Verification (this worktree, 2026-12-21 GST)

- `node --test apps/local-runtime/test/v63-runtime-profile.test.js` → **3/3 pass**.
  Covers: parser (basic, comments, single quotes with `'\''`, double-quote
  escapes, legacy `%q` backslash and `$'...'` forms incl. UTF-8 bytes, no
  evaluation of `$(...)`/backticks/arithmetic, unknown/duplicate/syntax/empty
  errors, BOM/CRLF, port precedence, custom-node identity, optional nodePath
  metadata); validation (bounded reason codes, exit 2/JSON, no PID file, no
  process, loopback, invalid data dir, flag > env, env profile, relative paths,
  tilde rejection, empty flag); lifecycle (profile port beats env PORT/3985,
  doctor profile diagnostics, start JSON, metadata nodePath, status, duplicate
  start via default 3985 and explicit `--port 3985` reports actual port with no
  new process, restart override, restart back to profile port, stop, env
  `SHALL_PROFILE_CONFIG` start/stop with a legacy `printf %q` profile).
- `node --test apps/local-runtime/test/ops-cli.test.js` → **6/6 pass**.
- `npm test --workspace apps/local-runtime` → **230/230 pass** (parallel test
  files; dynamic ports; the new lifecycle test tolerates the documented
  next-free-port fallback when another test holds its preferred port).
- `npm test` (root, all 26 workspace test scripts) → **exit 0, 844 tests: 843
  pass, 1 skipped, 0 fail**. The single skip is the pre-existing
  `vendor/cezar` submodule check ("submodule is not initialized in this
  checkout"); it is unrelated to this change.

Tests use temporary `SHALL_DATA_DIR`/run/log dirs and dynamic loopback ports,
and kill only the PIDs they started in `finally` blocks.

## Limits and notes

- **Profile validation is fail-closed for every command that loads it.** A
  missing/non-Node/too-old `SHALL_NODE_BIN`, or a root without the runtime entry,
  makes `status`/`stop`/`doctor`/`logs` exit 2 too. Fix the profile (or omit the
  key / run without the profile for a checkout-local runtime) instead of expecting
  the CLI to skip validation for read-only commands.
- **Node validation runs the configured file** with `--version` only
  (`spawnSync`, 10 s timeout, no shell, stdout captured). A non-Node executable
  that prints a Node-like `vX.Y.Z` line could pass; the profile is trusted local
  configuration (mode 0644). The file is not executed through a shell.
- **`~` is not expanded** and is rejected; relative paths resolve against the
  named config path's directory. `$VAR`/`$(...)` are literal.
- **The profile does not set the data dir or host**; a caller must keep using the
  same `SHALL_DATA_DIR`/run-dir environment for duplicate detection. Different
  data dirs remain independent by design.
- **Unmanaged servers are not detected.** Duplicate protection only sees this
  CLI's own PID metadata; a manually started server on 3985 has no PID file.
- **Preferred port fallback is unchanged**: if the profile port is busy, the
  runtime selects the next free port (+ up to 19) and the JSON's actual `port` /
  `actualPort` / `url` is authoritative; `requestedPort`/`profile.port` show the
  preference.
- **Second caller with a different effective root** is refused as
  `metadata-mismatch` (exit 4) rather than exit 3, but now reports the recorded
  actual port/host/url in text and JSON. Use the profile (same `SHALL_ROOT`) for
  the "already running, reuse" exit 3 path.
- Profile files are not secret stores; CLI does not print raw values/text. Config
  permissions are not enforced (installer writes 0644).
- No packaging/installer, UI, client, app, or guide edits were made in this
  workstream; the launcher must call the CLI as shown above.
