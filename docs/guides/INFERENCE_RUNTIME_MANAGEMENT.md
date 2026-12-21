# Inference Runtime Management

Loopback-only building blocks for inspecting and managing a local Ollama runtime. The module is
`packages/shall-inference/src/runtimeManagement.js`; it is re-exported from the package index and wired
into HTTP routes (`/api/v1/runtime/ollama/health|models|show|load|unload|remove`); `/api/v1/models/installed-local`
uses the runtime client when reachable. Dedicated UI controls for load/unload/remove are still pending.

Evidence level: **BUILT + FIXTURE_TESTED + synthetic HTTP wiring tests** with injected `fetchImpl` mocks.
Tests make no real network calls, no downloads, no model loads and no deletions.

## Safety model

- **Loopback only.** `assertLoopbackEndpoint` accepts only `http:`/`https:` URLs whose hostname is exactly
  `127.0.0.1`, `localhost` or `[::1]`. Userinfo/credentials, query strings, fragments and non-origin paths
  are rejected by the factory before any request can be made.
- **No filesystem access.** The module never reads, writes or unlinks model files and never spawns a
  shell. All state changes go through Ollama's HTTP API on the loopback endpoint.
- **No automatic actions.** Constructing the client and calling `version`, `health`,
  `listInstalledModels`, `showModel` or `runningModels` is read-only. Nothing is pulled, loaded,
  unloaded, updated or deleted implicitly.
- **No downloads or updates.** There is no pull/update method here. Model installation stays with the
  existing installer/CLI path; this module cannot start a download.
- **Deletion needs exact confirmation.** `removeModel(name, { confirm })` sends nothing unless
  `confirm === name` (the exact same string). There is no boolean/`true` shortcut and no interactive
  prompt. Confirmation is checked before the fetch call.
- **No user prompts or paid-cloud calls.** `loadModel` and `unloadModel` send an empty prompt with
  `stream: false` to the local runtime. `loadModel` is a documented warm-up/load, not inference, and
  the module contains no cloud provider code.

## Exports

```js
import {
  assertLoopbackEndpoint,
  createOllamaRuntimeClient,
  RuntimeManagementError,
  RUNTIME_LIMITS,
  RUNTIME_STATUS,
} from './packages/shall-inference/src/runtimeManagement.js';
```

### `assertLoopbackEndpoint(urlOrEndpoint)`

Returns a copy of the parsed `URL` for a valid loopback origin. Throws
`RuntimeManagementError` with code `invalid_endpoint` otherwise.

| Input | Result |
| --- | --- |
| `http://127.0.0.1:11434`, `http://localhost:11434`, `http://[::1]:11434` | accepted |
| `https://localhost:11434/` | accepted; returned `.origin` is `https://localhost:11434` |
| `http://192.168.1.10:11434`, `https://ollama.example.com`, `http://localhost.evil.example` | rejected (`loopback-only`) |
| `http://user:pass@localhost:11434`, `http://@localhost:11434` | rejected (credentials/userinfo) |
| `http://localhost:11434/?x=1`, `http://localhost:11434?` | rejected (query) |
| `http://localhost:11434/#frag` | rejected (fragment) |
| `ftp://localhost:11434`, `ws://localhost:11434` | rejected (only http/https) |
| `http://localhost:11434/api` | rejected (origin-only base URL) |

### `createOllamaRuntimeClient(options)`

```js
const client = createOllamaRuntimeClient({
  endpoint: 'http://127.0.0.1:11434', // default
  fetchImpl: fetch,                   // injectable for tests; default globalThis.fetch
  timeoutMs: 5000,                    // per-request AbortSignal.timeout budget
  now: Date.now,                      // used for health.checkedAt
});
```

The returned object is `{ endpoint, version, health, listInstalledModels, showModel, runningModels,
loadModel, unloadModel, removeModel }`. `endpoint` is the normalized origin. The factory validates the
endpoint, `fetchImpl`, `timeoutMs` (positive integer) and `now` eagerly.

All requests send `signal: AbortSignal.timeout(timeoutMs)`. Failed fetches become structured errors.
`timeoutMs` is the same for every method, so use a larger value when loading a large model for the first
time; the 5 s default is suited to metadata probes.

## Methods

| Method | HTTP | State | Returns |
| --- | --- | --- | --- |
| `version()` | `GET /api/version` | read-only | version string (e.g. `"0.40.18"`) |
| `health()` | `GET /api/version` + `GET /api/tags` | read-only | health summary (below); never throws |
| `listInstalledModels()` | `GET /api/tags` | read-only | mapped array of installed models |
| `showModel(name)` | `POST /api/show` with `{ name }` | read-only metadata | parsed model details (below) |
| `runningModels()` | `GET /api/ps` | read-only | mapped array of resident/loading models |
| `loadModel(name, options)` | `POST /api/generate` | **changes runtime residency** | acknowledgement summary |
| `unloadModel(name)` | `POST /api/generate` | **changes runtime residency** | acknowledgement summary |
| `removeModel(name, { confirm })` | `DELETE /api/delete` | **removes installed model data via Ollama** | `{ name, removed, status }` |

Model names are validated before every model-addressed request: 1–256 characters from
`[A-Za-z0-9._:/@-]`. Invalid names fail with `invalid_model_name` and no fetch is made.

### `version()`

GETs `/api/version` and returns the server's `version` string. A missing/non-string version is
`ollama/invalid-response`.

### `health()`

Runs the version and tags probes concurrently with `Promise.allSettled` and never throws.

```js
{
  ok: boolean,
  version: string | null,
  runtimeStatus: 'running' | 'degraded' | 'unreachable',
  modelsCount: number | null,
  error?: { code, message, status? }, // plain object, present only when ok === false
  checkedAt: string | null            // ISO string from `now()`
}
```

- both probes succeed: `ok: true`, `runtimeStatus: 'running'`, `modelsCount` is the tags array length;
- one probe fails: `ok: false`, `runtimeStatus: 'degraded'`, unavailable fields are `null`;
- both probes fail: `ok: false`, `runtimeStatus: 'unreachable'`, `version: null`, `modelsCount: null`.

`modelsCount` is `null` whenever the tags probe failed; it is never replaced with a fabricated `0`.
A reachable runtime with an empty `/api/tags` legitimately reports `0`. The health probes each use the
client's `timeoutMs`; timeout errors are caught and reported in `error` with code `ollama/timeout`.

### `listInstalledModels()`

Maps `/api/tags` entries without inventing fields:

```js
{
  name: string | null,             // API name, falling back to API model
  sizeBytes: number | null,        // API size only
  digest: string | null,
  modifiedAt: string | null,
  quantization: string | null,     // details.quantization_level
  details: {                       // normalized copy of API details, or null
    parentModel?, format?, family?, families?, parameterSize?,
    quantization?, contextLength?, runner?
  } | null,
  capabilities: string[] | null
}
```

Missing values are `null`; `0` is preserved only when the server actually reports `0`.

### `showModel(name)`

POSTs `{ name }` to `/api/show` and parses only fields the server exposes:

```js
{
  name,
  contextWindow: number | null,
  contextWindowSource: string | null,
  configuredContextWindow: number | null, // parameters "num_ctx", when present
  quantization: string | null,             // details.quantization_level
  families: string[] | null,               // details.families, falling back to [details.family]
  parameterSize: string | null,            // details.parameter_size
  capabilities: string[] | null,           // response capabilities
  notes: string[]                          // explains unavailable fields / context source differences
}
```

`contextWindow` precedence:

1. `model_info` entries: architecture-specific `<arch>.context_length`/`.context_window`, then
   `general.context_length`, `general.context_window`, then any `*.context_length`/`*.context_window`
   key. `contextWindowSource` is `model_info.<key>`.
2. `parameters` line `num_ctx <n>` (source `parameters.num_ctx`).
3. `details.context_length` where the server exposes it (source `details.context_length`).

If none is reported, `contextWindow` and `contextWindowSource` are `null` and `notes` says so. If both
`model_info` and `parameters.num_ctx` exist and differ, `configuredContextWindow` keeps the
`parameters` value and a note records the difference; the server-reported model context is not silently
overwritten. Missing quantization/families/parameter size/capabilities become `null` plus a note.

### `runningModels()`

Maps `/api/ps` entries only. It never joins `/api/tags` or derives VRAM/context from model file sizes.

```js
{
  name: string | null,
  sizeBytes: number | null,        // API size
  sizeVram: number | null,         // API size_vram only; not estimated from sizeBytes
  expiresAt: string | null,
  contextWindow: number | null,    // API context_length when exposed
  digest: string | null,
  quantization: string | null
}
```

### `loadModel(name, { contextWindow, keepAlive })`

Both options are optional. No prompt text is accepted or forwarded.

- `contextWindow`, when provided, must be an integer from **512 to 262144** inclusive and is sent as
  `options.num_ctx`.
- `keepAlive`, when provided, must be a finite number of seconds from **0 to 604800** (7 days) or a
  non-negative Go/Ollama duration string (e.g. `"10m"`, `"1h30m"`, `"500ms"`), at most 32 characters.
  Negative values are rejected, so this helper cannot request indefinite residency.

Request body:

```json
{
  "model": "qwen2.5-coder:7b",
  "prompt": "",
  "stream": false,
  "keep_alive": "10m",
  "options": { "num_ctx": 32768 }
}
```

`keep_alive` and `options` are omitted when the corresponding option is not supplied, leaving Ollama's
own default in place. The request is a warm-up/load: empty prompt, no user content, no cloud provider.

Returns:

```js
{
  name,                 // requested model
  reached: boolean,     // true only when the server returned done: true
  done: boolean,
  doneReason: string | null,
  model: string | null, // server response model, when present
  contextWindow: number | null,
  keepAlive: number | string | null
}
```

`reached` is the server acknowledgement state, not an independent residency probe; call
`runningModels()` afterwards if the UI needs to confirm the model is resident.

### `unloadModel(name)`

POSTs `{ model: name, prompt: '', stream: false, keep_alive: 0 }` to `/api/generate`. It only requests
immediate eviction from memory/VRAM; it never deletes installed model data. Returns the same
acknowledgement summary shape as `loadModel` (`keepAlive: 0`, `contextWindow: null`). Call
`runningModels()` to verify the model is no longer resident.

### `removeModel(name, { confirm })`

Requires `confirm === name` with the exact model string. Any other value (missing, `true`, a different
name, a padded name) throws `confirmation_required` **before any fetch is made**.

After validation and confirmation it sends:

```http
DELETE /api/delete
Content-Type: application/json

{ "name": "<exact model name>" }
```

Returns `{ name, removed: true, status }` on a 2xx response (Ollama 0.40.18 returns HTTP 200 with an
empty body, which is handled). Non-2xx responses are thrown as structured HTTP errors. Removing a model
is a destructive server-side operation that deletes Ollama's installed model data; re-installing means
downloading again. There is no fallback route/method and no other deletion path in this module.

#### Why `DELETE /api/delete` (not POST)

The installed runtime reports **Ollama 0.40.18**. Official API docs currently list **DEL** for Delete a
model, and the v0.40.18 server source registers the route as:

```go
r.DELETE("/api/delete", s.DeleteHandler)
```

with `r.HandleMethodNotAllowed = true`; `POST /api/delete` therefore returns 405. Its `DeleteHandler`
accepts a JSON body with `{ "name": ... }` (or `model`). This module follows that verified contract and
uses `DELETE /api/delete` with `{ "name": name }`.

References:
- <https://docs.ollama.com/api/delete>
- <https://github.com/ollama/ollama/blob/v0.40.18/server/routes.go> (`GenerateRoutes`, `DeleteHandler`)

## Errors

Errors are `RuntimeManagementError` instances (subclass of `Error`) with `{ code, message, status? }`.
`toJSON()` returns exactly that plain shape, so `JSON.stringify(error)` is useful for structured logging.

| Code | Meaning |
| --- | --- |
| `invalid_endpoint` | Endpoint is not a plain loopback http(s) origin |
| `invalid_model_name` | Name fails the safe-character/length check |
| `invalid_context_window` | Not an integer in 512..262144 |
| `invalid_keep_alive` | Not an allowed bounded number/duration string |
| `invalid_fetch_impl`, `invalid_timeout`, `invalid_now` | Invalid factory option |
| `ollama/http-<status>` | Non-2xx Ollama response; `status` is set and the message includes server detail |
| `ollama/timeout` | `AbortSignal.timeout` fired (or fetch aborted with a timeout/abort reason) |
| `ollama/network` | Fetch rejected with a non-timeout error |
| `ollama/invalid-response` | Non-JSON/empty body or a response shape missing required fields |
| `confirmation_required` | `removeModel` was called without the exact name in `confirm`; no fetch sent |

`health()` never throws: probe failures are returned as the plain `error` object in its result.

## Tests

`packages/shall-inference/test/runtimeManagement.test.js` contains 25 scoped tests (30 total in the
package with the existing suites). Every test injects a mock `fetchImpl`; there is no real network,
model load, pull, deletion or filesystem mutation. Coverage includes loopback/credential/query/fragment
rejection, health success/degraded/unreachable/timeout/malformed shapes, tags/show/ps mapping, unknown
metadata staying `null`, load/unload payloads, context and keep-alive validation, structured HTTP and
timeout errors, exact-name confirmation with zero fetches when unconfirmed, and the verified
`DELETE /api/delete` request.

```bash
node --test packages/shall-inference/test/*.test.js
```

## Current limits

- Not exported from `src/index.js`, not routed and not rendered in the UI yet.
- No pull/download, update, benchmark, tokens/s or TTFT operations in this module.
- No automatic model discovery or reconciliation against `ModelCatalog`.
- A client-wide timeout is used for every method; loading large models may need a client with a larger
  `timeoutMs`.
