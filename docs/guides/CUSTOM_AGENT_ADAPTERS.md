# Custom Agent Adapters (owner-defined, explicit local JSON)

> **Status — module verified and wired into the discover API.** `loadCustomAdapters`, `mergeCustomAdapters`
> and `describeCustomAdapterConfig` live in `packages/shall-providers/src/customAdapters.js` with unit
> tests in `packages/shall-providers/test/customAdapters.test.js`. The package exports `./custom-adapters`;
> `apps/local-runtime/src/app.js` loads `SHALL_AGENT_ADAPTERS_FILE` (or explicit discovery adapters),
> merges custom adapters with built-ins, and surfaces invalid config as a 400 with a `custom-adapters/*`
> code. Custom items still follow the same discovery → tick → Save → enable gates; no auto-enable.
> Wiring checklist below is retained as implementation history; the UI has no dedicated adapter editor yet.

Custom adapters let an owner describe a compatible CLI, desktop app or local runtime **without
changing scheduling code**. The definitions use the same adapter shape as the built-in
`KNOWN_AGENT_ADAPTERS` in `packages/shall-providers/src/discovery.js`, so the existing read-only
discovery and explicit checkbox onboarding apply unchanged.

The loader never scans directories, never reads credentials, never executes a command and never
enables anything. It only reads one explicitly configured file, validates all of it, and returns
adapter objects for `discoverInstalledAgents({ adapters })`.

## Enabling a file (once wired)

| Source | Behaviour |
| --- | --- |
| `filePath` argument to `loadCustomAdapters({ filePath })` | Used first; overrides the environment variable. |
| `SHALL_AGENT_ADAPTERS_FILE` in `env` (default `process.env`) | Used only when `filePath` is not supplied. Surrounding whitespace is trimmed. |
| Neither set, or the env value is empty/whitespace | Returns `[]`. No default location, no directory scan. |

- A leading `~/` (or a bare `~`) is expanded to the current user's home directory.
- The path is resolved to an absolute path. **A symlinked config file is refused** (point the
  variable at the real file; parent directories may contain symlinks).
- The path must be a **regular file** and at most **262,144 bytes (256 KiB)**; the size is re-checked
  after opening and while reading. Missing files, directories, FIFOs and devices are rejected.
- The file is decoded as strict UTF-8 (a leading BOM is tolerated) and must be valid JSON.
- The file is re-read on every call: there is no cache, watcher or hot reload. Re-run discovery
  after editing; do not assume live changes.

## File schema

Two forms are accepted; both are version 1.

```json
{
  "version": 1,
  "adapters": [
    {
      "key": "acme-agent",
      "name": "Acme Agent",
      "vendor": "Acme",
      "icon": "AC",
      "category": "cli",
      "costCategory": "subscription",
      "localOrRemote": "remote-provider",
      "capabilities": ["coding", "tools", "repository-editing"],
      "executionModes": ["interactive", "handoff"],
      "binaries": [{ "name": "acme-agent", "versionArgs": ["--version"] }],
      "authProbe": {
        "cmd": "acme-agent",
        "args": ["auth", "status"],
        "match": "logged in",
        "negate": "not logged in",
        "flags": "i"
      },
      "requiredConfig": "Sign in through the Acme CLI; credentials stay with the CLI."
    },
    {
      "key": "acme-local",
      "name": "Acme Local Runtime",
      "vendor": "Acme",
      "icon": "AL",
      "category": "local-runtime",
      "costCategory": "local-inference",
      "localOrRemote": "local-runtime",
      "capabilities": ["local-inference"],
      "executionModes": ["local-api"],
      "binaries": [{ "name": "acme-local", "versionArgs": ["--version"] }],
      "localEndpoint": "http://127.0.0.1:43123",
      "requiredConfig": "Start the local Acme server on loopback."
    }
  ]
}
```

A bare array is shorthand for `{ "version": 1, "adapters": [...] }`:

```json
[
  {
    "key": "acme-agent",
    "name": "Acme Agent",
    "vendor": "Acme",
    "category": "cli",
    "costCategory": "subscription",
    "localOrRemote": "remote-provider",
    "capabilities": ["coding"],
    "executionModes": ["interactive"],
    "binaries": [{ "name": "acme-agent", "versionArgs": ["--version"] }]
  }
]
```

`{ "version": 1, "adapters": [] }` and `[]` are valid and return no custom adapters.
At most **32** adapters are allowed per file.

### Top-level fields (object form)

| Field | Required | Rule |
| --- | --- | --- |
| `version` | yes | The number `1` (not `"1"`). |
| `adapters` | yes | Array of at most 32 adapter objects. |
| anything else | — | **Rejected** as an unknown field (typos fail fast). |

### Adapter fields

Every field below is allowed; **any other field is rejected**. Required fields must be present.

| Field | Required | Rule |
| --- | --- | --- |
| `key` | yes | Unique key matching `/^[a-z0-9][a-z0-9-]{1,39}$/` (2–40 chars). Must not equal any known/built-in key (`KNOWN_AGENT_ADAPTERS`) or another custom key. |
| `name` | yes | Non-blank string, 1–120 chars, no control characters. |
| `vendor` | yes | Non-blank string, 1–120 chars, no control characters. |
| `icon` | no | String, 1–8 chars, no control characters (for example `"AC"`). |
| `category` | yes | Lowercase token: `/^[a-z][a-z0-9_-]{0,39}$/`. Built-ins use `cli`, `desktop-app`, `local-runtime`. |
| `costCategory` | yes | Same token rule. Built-ins use `existing-subscription`, `subscription`, `local-inference`, `unknown`. |
| `localOrRemote` | yes | Same token rule. Built-ins use `local-app`, `remote-provider`, `local-runtime`, `unknown`. |
| `capabilities` | yes | **1–16 unique** lowercase tokens (same token rule, max 40 chars each). e.g. `coding`, `tools`, `chat`, `local-inference`. |
| `executionModes` | yes | **1–8 unique** lowercase tokens. e.g. `interactive`, `handoff`, `local-api`, `unattended`. Discovery only gives built-in behaviour to `handoff` and `local-api`; the rest are descriptive claims. |
| `binaries` | no | Array of 1–8 entries, see below. |
| `appNames` | no | Array of 1–8 macOS bundle names, each ending in `.app` with no `/` (e.g. `"Acme Agent.app"`). |
| `moduleCheck` | no | Object, see below. |
| `authProbe` | no | Object, see below. |
| `localEndpoint` | no | `http(s)` URL whose hostname is exactly `127.0.0.1`, `localhost` or `[::1]`, see below. |
| `healthWhenInstalled` | no | Token (same rule), used by discovery for handoff/app installs without an auth probe. Built-in example: `handoff_ready`. |
| `authWhenInstalled` | no | Token (same rule). Built-in example: `owner_managed`. |
| `requiredConfig` | no | Non-blank string, 1–500 chars, no control characters; owner-facing guidance. |

An adapter needs at least one **detection source** — a resolvable `binaries[].name`, an
`appNames[]` bundle, a passing `moduleCheck`, or a reachable `localEndpoint` — to ever be reported
as installed. `executionModes` alone does not make it installed: discovery returns early with
`installed: false` when nothing is found. The loader does not enforce this, because a missing tool
is a normal discovery outcome, not a schema error.

### `binaries[]` entries

```json
{ "name": "acme-agent", "versionArgs": ["--version"], "extraDirs": ["~/.acme/bin"] }
```

Only these three fields are allowed; any other field (including `args`, `env`, `shell`) is rejected.

| Field | Required | Rule |
| --- | --- | --- |
| `name` | yes | Bare executable name **or absolute path**, see “Commands and arguments”. |
| `versionArgs` | no | Array of 0–16 strings, 0–300 chars each, no NUL/control characters. Default `[]`. |
| `extraDirs` | no | Array of at most 8 directories; each absolute or starting with `~/`; no `..` segments. |

**Absolute binary paths are normalized.** `discovery.js` resolves binaries with
`findExecutable(name)`, which rejects names containing `/`. The loader therefore turns
`{ "name": "/opt/acme/bin/acme-agent", "versionArgs": ["--version"] }` into
`{ "name": "acme-agent", "versionArgs": ["--version"], "extraDirs": ["/opt/acme/bin"] }`
(deduplicating directories). The existing discovery code can then resolve it with no changes.

### `authProbe` (optional, read-only status probe)

```json
{ "cmd": "acme-agent", "args": ["auth", "status"], "match": "logged in", "negate": "not logged in", "flags": "i" }
```

Allowed fields: `cmd`, `args`, `match`, `negate`, `flags`. Anything else is rejected.

| Field | Required | Rule |
| --- | --- | --- |
| `cmd` | yes | **Bare command name only** (no `/`). See the caveat below. |
| `args` | no | Array of 0–16 strings, 0–300 chars each; default `[]`. |
| `match` | yes | Regular-expression **source string**, 1–200 chars; compiled to `RegExp`. |
| `negate` | no | Regex source string, 1–200 chars; compiled with the same flags. |
| `flags` | no | Unique characters from `i`, `m`, `s` only (max 3). Default `""` (case-sensitive). |

> **Caveat — absolute `authProbe.cmd` is rejected.** Current `discovery.js` passes the probe
> command to `findExecutable()`, which throws on any command containing `/`. Until discovery is
> extended, an auth probe command must be a bare name discoverable via `PATH`/configured tool dirs.
> The loader fails fast with `custom-adapters/invalid-command` instead of returning an adapter that
> would crash discovery. Absolute paths are supported for `binaries[].name` (normalized) and
> `moduleCheck.cmd` (run directly).

### `moduleCheck` (optional, read-only module probe)

```json
{ "cmd": "python3", "args": ["-c", "import importlib.util as u; print('acme' if u.find_spec('acme') else '')"], "match": "\\bacme\\b" }
```

Allowed fields: `cmd`, `args`, `match`, `flags`. `cmd` is required and may be a bare name **or an
absolute path** (discovery runs it directly). `args` defaults to `[]` (0–16 strings, 0–300 chars).
`match` is a required regex source string (1–200 chars); `flags` is optional (unique `i`/`m`/`s`).
A match in stdout+stderr marks the module as installed (discovery then reports version
`"python module"`). No shell is involved.

### `localEndpoint` (optional, loopback only)

- Must parse as a URL with scheme `http:` or `https:`.
- Hostname after URL normalization must be exactly **`127.0.0.1`**, **`localhost`** or **`[::1]`**
  (so `127.0.0.2`, `0.0.0.0`, `localhost.evil.example` and public hosts are rejected).
- **No embedded credentials** (`user:pass@host`), **no query string and no fragment** (they are a
  common place to smuggle tokens).
- Max 400 chars; no control characters. The original string is preserved.
- Discovery's probe rule: an endpoint ending in `/v1/models` is fetched directly (OpenAI-style
  `{ data: [{ id }] }`); anything else gets `/api/tags` appended (Ollama-style `{ models: [{ name }] }`).
  Use a path without a trailing slash to avoid `//api/tags`.
- HTTPS on loopback is allowed. Custom headers, tokens or credentials are **not** supported.

### Regular expressions and flags

- JSON has no regex literals: write the **source** as a string (`"match": "logged in"`). The loader
  compiles it with `new RegExp(source, flags)`; compiled `RegExp` objects are what discovery uses.
- Source length is capped at **200 characters**; invalid patterns and invalid flags throw
  `custom-adapters/invalid-regex` with the engine's message.
- Allowed flags: unique subset of `i` (case-insensitive), `m` (multiline), `s` (dotAll). Stateful
  `g`/`y` flags are refused because `.test()` would keep state between probes.
- The same `flags` value applies to `match` and `negate` of an `authProbe`.
- There is no static ReDoS analysis: these patterns come from an owner-controlled local file and
  run against bounded command output. Keep them simple; avoid nested quantifiers.

## Commands and arguments — no shell, no argument injection

- Every command field holds **only the executable**: a bare name (`acme-agent`, `python3`) or,
  where supported, an absolute path (`/opt/acme/bin/acme-agent`). Relative paths (`./x`, `bin/x`,
  `~/bin/x`) are rejected.
- Bare names may use ASCII letters, digits, `.`, `_`, `+`, `-`, starting with a letter or digit,
  max 100 chars. Shell text (`;`, `|`, `$()`, backticks, quotes, spaces) is rejected. Absolute
  paths are resolved and their basename must satisfy the same rule; max 400 chars, no NUL/control.
- Arguments travel **only** in string arrays (`versionArgs`, `authProbe.args`, `moduleCheck.args`):
  each array is capped at 16 items in length, each string at 300 chars, no NUL or control
  characters. Arguments may contain spaces and leading dashes; that is fine because no shell
  parses them (`execFile` receives an argv array).
- There is no binary `args` field; passing `args` to a `binaries[]` entry is an unknown-field error.
  `versionArgs` is the only argv array on a binary definition.
- Binary names given as absolute paths are normalized to basename + `extraDirs` (see above);
  `moduleCheck.cmd` absolute paths are used as given (resolved); `authProbe.cmd` must be bare.

## Security posture

- **No credential fields.** Unknown fields are rejected at every level, and field names that look
  credential-bearing (`apiKey`, `api_key`, `token`, `cookie`, `secret`, `password`, `credentials`,
  `authorization`, `env`, …) produce `custom-adapters/credential-field`. Credentials stay with the
  vendor CLI/app; the adapter file only describes read-only status probes.
- **Explicit file only:** no directory walking, no default paths, no environment-variable
  interpolation inside the file.
- **Symlinks refused** for the config file itself (`lstat` + `O_NOFOLLOW` + `fstat`) and the file is
  size-checked before and after opening.
- **All-or-nothing validation:** any invalid entry throws `CustomAdapterConfigError` and nothing is
  returned (no partial list). Error messages include the resolved file path, adapter index/key and
  field name; they never include file contents.
- **No execution in the loader:** loading a file that names nonexistent commands succeeds; only the
  existing discovery path (with owner-invoked discover) probes them read-only.
- **No auto-enable:** loaded adapters have no `selected`/`enabled` flags. After discovery, items
  still start `selected: false, enabled: false` and must pass the existing explicit save/enable
  gates. `executionModes`/`capabilities` are descriptive claims and do not grant execution
  permission, change scheduling, or bypass the existing eligibility/policy path.

## API

```js
// Until the lead adds the package export, import from the source path.
import { KNOWN_AGENT_ADAPTERS, discoverInstalledAgents } from '../packages/shall-providers/src/discovery.js';
import {
  loadCustomAdapters, mergeCustomAdapters, describeCustomAdapterConfig, CustomAdapterConfigError,
} from '../packages/shall-providers/src/customAdapters.js';

try {
  // filePath overrides env; omit both to use SHALL_AGENT_ADAPTERS_FILE from env (default process.env).
  const custom = loadCustomAdapters({
    // filePath: '/absolute/path/to/adapters.json',
    env: process.env,
    knownKeys: KNOWN_AGENT_ADAPTERS, // default; strings or adapter objects both work
  });
  const adapters = mergeCustomAdapters(KNOWN_AGENT_ADAPTERS, custom); // re-checks duplicate keys
  const items = await discoverInstalledAgents({ adapters });
  const summary = describeCustomAdapterConfig(custom); // JSON-safe (RegExp → source strings)
} catch (error) {
  if (error instanceof CustomAdapterConfigError) {
    console.error(error.code, error.message); // show the owner a clear configuration error
  } else {
    throw error;
  }
}
```

### `loadCustomAdapters({ filePath, env = process.env, knownKeys } = {})`

Returns validated adapter objects shaped exactly as `discovery.js` expects: optional fields are
present only when supplied (except defaults `versionArgs: []`, `authProbe.args: []`,
`moduleCheck.args: []`), and `match`/`negate` are compiled `RegExp` objects. `knownKeys` defaults to
`KNOWN_AGENT_ADAPTERS`; pass an iterable of strings or adapter objects with `key` to override the
collision set. No `filePath`/env value → `[]`. Throws `CustomAdapterConfigError` (`.code`,
`.name = "CustomAdapterConfigError"`) on any problem.

### `mergeCustomAdapters(known, custom)`

Returns `[...known, ...custom]` in order without mutating inputs. Throws
`custom-adapters/duplicate-key` if any key appears twice across or within the lists, with both
positions in the message (`known[0] and custom[0]`). Both arguments must be arrays of objects with
non-empty string keys. It does not re-validate adapter fields — use `loadCustomAdapters` for that.

### `describeCustomAdapterConfig(adapters = [])`

Returns `{ count, adapters: [{ key, name, vendor, icon, category, costCategory, localOrRemote,
capabilities, executionModes, binaries, appNames, authProbe, moduleCheck, localEndpoint,
healthWhenInstalled, authWhenInstalled, requiredConfig }] }` with regexes rendered as
`{ match: "<source>", negate: "<source>|null", flags }`. JSON-serializable — suitable for a UI card
or log line, not for re-loading. Invalid arguments throw `custom-adapters/invalid-argument`.

### Exported constants

`CUSTOM_ADAPTERS_ENV` (`"SHALL_AGENT_ADAPTERS_FILE"`), `MAX_CUSTOM_ADAPTERS_FILE_BYTES` (262144),
`MAX_CUSTOM_ADAPTERS` (32), `MAX_CUSTOM_ADAPTER_REGEX_LENGTH` (200),
`CUSTOM_ADAPTER_KEY_PATTERN` (`/^[a-z0-9][a-z0-9-]{1,39}$/`), `CustomAdapterConfigError`.

### Error codes

| `error.code` | Meaning |
| --- | --- |
| `custom-adapters/invalid-path` | Blank/non-string `filePath`, non-string env value, or NUL in path. |
| `custom-adapters/not-found` | Configured file does not exist. |
| `custom-adapters/symlink` | Configured path is a symbolic link. |
| `custom-adapters/not-regular-file` | Path is a directory, FIFO, device, socket, etc. |
| `custom-adapters/too-large` | File exceeds 262,144 bytes. |
| `custom-adapters/unreadable` | The file could not be inspected/opened/read. |
| `custom-adapters/invalid-json` | Not UTF-8, empty, or invalid JSON. |
| `custom-adapters/invalid-schema` | Wrong top-level shape, `version !== 1`, `adapters` not array, too many adapters. |
| `custom-adapters/invalid-key` | Missing or malformed `key`. |
| `custom-adapters/duplicate-key` | Duplicate key inside the file, collision with a known key, or duplicate passed to `mergeCustomAdapters`. |
| `custom-adapters/unknown-field` | Any undocumented field at top level, adapter, binary, `authProbe` or `moduleCheck`. |
| `custom-adapters/credential-field` | A credential-looking field name (`apiKey`, `token`, `cookie`, `env`, …). |
| `custom-adapters/invalid-command` | Bad command shape, relative path, forbidden absolute probe path, bad `extraDirs`. |
| `custom-adapters/invalid-regex` | Bad flags or a pattern that fails to compile. |
| `custom-adapters/invalid-endpoint` | Non-loopback, non-http(s), credentialed or query/fragment endpoint. |
| `custom-adapters/invalid-value` | Wrong type, blank string, out-of-bounds string/array, control characters, duplicates in token arrays. |
| `custom-adapters/invalid-argument` | Bad arguments to `knownKeys`, `mergeCustomAdapters` or `describeCustomAdapterConfig`. |

## Wiring checklist for the lead (not done by this change)

1. **Export the module:** add `"./custom-adapters": "./src/customAdapters.js"` to
   `packages/shall-providers/package.json` `exports` (and optionally re-export the three functions
   from `src/index.js`). No existing file was edited by this work.
2. **Load + merge in the discover flow:** in the API route/service behind
   `GET /api/v1/agent-integrations/discover` (and any CLI discovery path), call
   `loadCustomAdapters({ knownKeys: KNOWN_AGENT_ADAPTERS })` (or pass an explicit `filePath` from a
   future settings screen), then `mergeCustomAdapters(KNOWN_AGENT_ADAPTERS, custom)` and pass the
   merged list to `discoverInstalledAgents({ adapters })`.
3. **Surface configuration errors honestly:** catch `CustomAdapterConfigError` and return a clear
   owner-visible configuration error (path + code + message); do not silently fall back to built-ins
   and do not return a partial list. A missing optional env var is `[]` by design; a configured but
   broken file is an error.
4. **Keep the explicit onboarding flow:** custom adapters use the same `selected`/`enabled` flow.
   Do not auto-select or auto-enable them, and do not special-case them in `saveAgentSelections` /
   `setAgentEnabled` (existing readiness gates already apply).
5. **Optional UI/docs:** show `describeCustomAdapterConfig(custom)` (no regex objects, no file
   contents) plus the config path in settings; document `SHALL_AGENT_ADAPTERS_FILE` in
   `OWNER_QUICK_START.md` / `AGENT_INTEGRATION_GUIDE.md`. That guide's “Planned extensions” section
   still says user-defined adapters are not completed — update it once wired.
6. **Tests:** `node --test packages/shall-providers/test/*.test.js` (includes the new
   `customAdapters.test.js`), then the workspace test suite.

## Tests in this change

`packages/shall-providers/test/customAdapters.test.js` covers:

- unset/blank config → `[]`, env path, explicit-path precedence, `~/` expansion, BOM, both schema forms;
- a valid file loaded and fed to `discoverInstalledAgents({ adapters })` with injected `run`
  (mock version and auth probes), temp home and temp executable — including the `negate` path,
  loopback `localEndpoint` with a mock `fetchImpl`, `moduleCheck`, and absolute binary path
  normalization;
- invalid JSON / UTF-8 / schema, missing file, directory, symlink, oversized (raw and padded valid JSON);
- key format boundaries, duplicate custom keys, collisions with built-in/known keys, `knownKeys`
  override and invalid `knownKeys`;
- required fields, string/token/array/count bounds, unknown and credential fields at every level,
  relative commands, NUL/control characters, bad regex syntax/flags/length, non-loopback and
  credentialed/query endpoints, `authProbe` absolute-path rejection;
- 32-adapter limit and all-or-nothing rejection (no partial result);
- `mergeCustomAdapters` order/no-mutation/duplicate rejection and `describeCustomAdapterConfig`
  JSON-safety.

## Known limits / follow-ups

- No hot reload or cache invalidation (call discovery again after editing the file).
- No absolute paths for `authProbe.cmd` until `discovery.js` resolves them (currently validated out).
- Absolute `binaries[].name` is normalized to basename + `extraDirs`; the returned adapter shape is
  not byte-identical to the file. `versionArgs` without `extraDirs` does not gain an `extraDirs` key;
  absolute-path binaries always do.
- No support for custom auth headers, env passing, cwd, timeouts or interactive prompts in adapter
  definitions — these are intentional non-features, not gaps to fill later without a security review.
- Custom adapters are additive data only: they do not alter routing, scheduling, cost gates or
  unlock execution for unverified agents.
