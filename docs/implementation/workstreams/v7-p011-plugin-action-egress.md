# V7.1 P0-11 — pure plugin-action egress classification core (SW-402)

**Status:** **BUILT · FIXTURE_TESTED** — pure, unwired module + unit tests only. **Not wired, not merged.**
**Branch:** `swarm/v7-p011-plugin-action-egress-classification` · **Base:** `7ed445f` · **Task ID:** SW-402 / P0-11 · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-402-plugin-egress` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** `egressPolicy.js` (pure P0-11 core), `executionBoundaryFacade.js`, `boundarySinks.js` (`gate`, `boundarySinkPluginOAuthDestination`), `egressRuntime.js` destination conventions, the plugin catalog (`packages/shall-plugins/src/catalog.js`), the seven local adapters (`local-adapters.js`), `adapters.js`, `saas-providers.js`, and the independent egress-channel audit finding **F-01** (`v7-p011-egress-channel-coverage-audit.md`).

> **Evidence label:** FIXTURE_TESTED (pure unit tests, synthetic URLs/args only; no network, no live provider, no owner data or secret). `app.js` is **unchanged**; the integration below is a note for the owner of `app.js` route wiring.

## 1. Scope files (new files only)

| File | Change |
|---|---|
| `packages/shall-product/src/pluginEgressClassification.js` | **NEW** — pure deterministic plugin-action egress classification core. Only import: `node:crypto` (`createHash`). |
| `packages/shall-product/test/pluginEgressClassification.test.js` | **NEW** — 19 unit tests. |
| `docs/implementation/workstreams/v7-p011-plugin-action-egress.md` | **NEW** — this handoff. |

No `app.js`, no existing source file, no migration, no dependency or lockfile change. No server/port/watcher started.

## 2. Why this exists — the F-01 gap

`POST /api/v1/plugins/:id/action` calls `v7SinkGate(... destination:{id:'local:plugin', locality:'local'})` (`app.js:11919`) and then `registry.invoke(id, actionId, params, ctx)` (`app.js:11951`). `boundarySinks.gate` only runs the egress final gate when `remote === true` or the destination is not local, so the whole action is treated as local while:

- **Playwright `run`** opens a URL whose origin is host-allowlisted (`SHALL_PLUGIN_APPROVED_ORIGINS`), which can be an external origin;
- **kubectl** (`kubernetes.deployments.list`) contacts the cluster named by a kubeconfig context, and **docker** uses the daemon selected by the inherited `DOCKER_HOST` environment — neither endpoint is in the action arguments;
- the **ollama** baseUrl is accepted only on loopback by its adapter, but the argument is caller-controlled;
- every other adapter can run a local executable or read a local file/SQLite database (read-only).

`pluginEgressClassification.js` is the missing pure classification step: turn `(pluginId, actionId, params, validated host metadata)` into an exact destination and a stable operation identity, so the owner can hand remote actions to the existing egress final gate. It makes **no decision to dispatch** and grants no allow/approval.

## 3. Classification model (fail closed)

`classifyPluginAction({ pluginId, actionId, params, metadata? })` → deep-frozen descriptor. `args` is accepted as an alias for `params`.

| `classification` | `decision` | `effect` | Meaning / required handling |
|---|---|---|---|
| `local` | `allow_local` | `read_only` | Arguments cannot reach the network. Existing local `local:plugin` policy gate applies. `egress` is `null`. |
| `local` | `allow_local` | `local_mutation` | Validated catalog metadata declares a mutation. Still local **but `requiresPolicySideEffect: true`** — the execution-policy side-effect gate/approval must apply. No egress ledger entry. |
| `remote` | `require_remote_approval` | `network` | Exactly one external origin, from a parsed argument or validated metadata. `destination` is one exact remote destination, `channel: 'tool_call'`, `egress` carries operation identity + content. The existing egress final gate must still find an **exact** destination allowlist entry and an **exact** operation-digest approval. |
| `unknown` | `quarantine_unknown` | `unknown` | Every ambiguous/opaque/missing/unsupported case. The route must **refuse before the adapter is invoked**. `destination`/`egress` are `null`. |

`requiresPolicySideEffect` is `true` for `local_mutation`, `network` and `unknown` and `false` for a read-only local action. The local read path still keeps its existing policy gate — this flag only tells the owner that the classification itself is not read-only. `code` is a more specific machine code from `PLUGIN_EGRESS_CODES` (`allow_local_read`, `allow_local_mutation`, `require_remote_allowlist_and_approval`, `quarantine_unknown_action`, `quarantine_unknown_destination`, `quarantine_ambiguous_origin`, `quarantine_opaque_url`, `quarantine_missing_url`, `quarantine_invalid_arguments`, `quarantine_invalid_metadata`).

### 3.1 Rule order (what wins)

1. Invalid/non-object `metadata` → `unknown` / `quarantine_invalid_metadata` (metadata is never ignored if malformed).
2. Params not a plain JSON-like object, circular, accessor-bearing, too deep (>16) or too large (>4000 nodes), or containing a non-finite number / bigint / function / symbol / non-plain object (Date, Map, class instance) → `unknown` / `quarantine_invalid_arguments`.
3. No built-in profile and no **complete** metadata (`effect` + `network`) → `unknown` / `quarantine_unknown_action`.
4. Metadata `effect: 'unknown'` / `network: 'unknown'` → `unknown`.
5. Any string argument (or the profile's required URL argument) is an opaque URL, a non-local `file:` authority, a UNC/protocol-relative path, or a missing/invalid required URL → `unknown` (`quarantine_opaque_url` / `quarantine_missing_url`).
6. **> 1 remote origin** across all arguments + metadata → `unknown` / `quarantine_ambiguous_origin` (no multi-origin auto-selection; one action must have one exact destination to approve).
7. **1 remote origin** → `remote` (metadata can never lower this).
8. No remote origin: `profile.network: 'unresolved'`, or metadata `network: 'remote'` without an exact origin, or a URL-profile argument that did not resolve local → `unknown`.
9. Otherwise: validated metadata that declares `network: 'none' | 'loopback'` for an unknown action, or a built-in `none`/`loopback`/local-URL profile → `local`.

### 3.2 Host-owned built-in profiles (the 7 local adapters, 11 actions)

`PLUGIN_ACTION_PROFILES` is a frozen table in the module, **not** populated from plugin or request input. A test pins its keys to the exact action ids returned by `createLocalAdapters()`.

| action key | effect | network | notes |
|---|---|---|---|
| `git.status`, `git.diff` | `read_only` | `none` | local filesystem / git executable; read-only |
| `sqlite.schema.read` | `read_only` | `none` | local database file, schema only |
| `blender.scene.inspect` | `read_only` | `none` | local binary, `--factory-startup --disable-autoexec` |
| `kubernetes.contexts.list` | `read_only` | `none` | reads local kubeconfig only |
| `ollama.runtime.discover`, `ollama.models.list` | `read_only` | `loopback` | `baseUrl` argument validated; **omitted defaults to loopback** (the adapter default); an external URL becomes a remote origin; invalid → unknown |
| `playwright.run` | `read_only` | `url` | `url` is required: loopback / local `file:` → local; one external http(s) origin → remote; `data:`/`blob:`/`javascript:`/`ftp:`/`ws:`/`about:`/`chrome:` etc. → unknown; missing/invalid → unknown |
| `docker.engine.info`, `docker.containers.list` | `read_only` | `unresolved` | the daemon endpoint can come from inherited `DOCKER_HOST`, not from args → **quarantine** until host metadata names one exact origin |
| `kubernetes.deployments.list` | `read_only` | `unresolved` | the cluster endpoint comes from the kubeconfig context, not from args → **quarantine** until host metadata names one exact origin |

> **Behaviour change when wired (ON flag matters):** `docker.*` and `kubernetes.deployments.list` currently pass the route's local gate. With classification wired they would be **blocked as `unknown`** unless the host supplies validated catalog metadata with the exact endpoint origin. Playwright external URLs and an external Ollama `baseUrl` become remote egress. This is the intended fail-closed result of F-01, but the integrator should make it a deliberate, tested decision (and keep a way for the owner to declare the exact origin via validated metadata).

## 4. Exact origin → exact destination

- `origin` is the canonical `URL.origin` of the parsed external request: lowercased scheme/host, default port normalised away, **no path, query, fragment or credentials**.
- `destination = { id, locality:'remote', providerId:'plugin_action:<pluginId>', region:'origin-<16 hex>' }`.
- `region` = first 16 hex chars of `destinationDigest = sha256(PLUGIN_EGRESS_DESTINATION_SCHEMA + '\n' + origin)`; `id = providerId:region`.
  - `https://example.com/demo` → `providerId: 'plugin_action:playwright'`, `region: 'origin-f232b53a5b7beb06'`, `id: 'plugin_action:playwright:origin-f232b53a5b7beb06'`, `destinationDigest: 'sha256:f232b53a…'`.
- The URL **path/query** is bound by `operationDigest` (see §5), not by the destination. Same origin, different path → same destination, **different operation digest**.
- Different scheme (`http` vs `https`), host, subdomain, port, or a lookalike suffix → different destination. `isExactPluginOrigin(candidate, allowedOrigins)` compares canonical origins only; it rejects wildcards, subdomains, suffix/scheme fallback, paths, query strings, userinfo and non-origin entries.
- Loopback never gets a remote destination: `pluginEgressDestinationForOrigin('http://localhost:3000', …)` and `pluginEgressDestinationDigest(...)` throw `plugin_egress/invalid_origin`.
- This is only a **name** for the destination. The owner must still add the exact entry (`providerId`, `region`, `maxClassification`, `channels: ['tool_call']`) to the egress policy allowlist and grant an approval bound to the exact egress `operationDigest`, classification, destination and channel via the existing `/api/v1/v7/egress/*` owner routes.

### 4.1 Host / URL distinctions

| Input | Result |
|---|---|
| `http://localhost:3000/x`, `http://127.0.0.1:11434`, `http://127.4.5.6`, `http://[::1]:3000`, `http://0x7f000001:11434` (URL parser canonicalises to `127.0.0.1`) | local (loopback) |
| `http://localhost.evil.test`, `http://127.0.0.1.evil.test`, `http://localhost.:3000` | remote — separate origin |
| `https://127.0.0.1@evil.test/x` (userinfo trick) | remote origin `https://evil.test`; userinfo redacted |
| `file:///tmp/page.html`, `file://localhost/tmp/page.html` (Node normalises `localhost` away), `file:///C:/work/page.html` | local |
| `file://evil.test/tmp/page.html`, `file://127.0.0.1/tmp/page.html` | unknown (`quarantine_opaque_url`) — only empty/`localhost` file authority is local |
| `\\\\server\\share\\repo`, `//server/share/repo` (UNC / protocol-relative) | unknown |
| `C:\\work\\repo` (Windows drive path) | not a URL → local for `git.status` |
| `data:`, `blob:`, `javascript:`, `ftp:`, `ws:`, `wss:`, `about:`, `chrome:` | unknown; `redactedParams.url` = `[REDACTED:opaque_url]` |
| a free-text argument containing `https://…` (e.g. a note) | scanned defensively → remote origin; embedded URL credentials are redacted too |
| IPv4-mapped IPv6 loopback (`[::ffff:127.0.0.1]`) / unusual host forms | not recognised as loopback → remote (needs exact approval; fail closed) |

## 5. Operation digest, operation id and secret-free output

`operationDigest = 'sha256:' + SHA-256(stableStringify(digestPayload))`, with sorted object keys and the redacted params:

```json
{
  "schema": "shall.pluginEgressClassification.operation.v1",
  "pluginId": "playwright",
  "actionId": "run",
  "classification": "remote",
  "effect": "network",
  "origins": ["https://example.com"],
  "params": { "url": "https://example.com/demo" }
}
```

- `egress.content` is exactly that canonical string; `operationDigest` is its SHA-256. The egress runtime may additionally bind it into its own record (content digest / operation id) — that is expected and is not the same digest.
- `operationId = 'plugin-action:<pluginId>.<actionId>:<operationDigest hex [0..16]>'` (safe id, ≤160 chars) — deterministic per exact action + redacted args + classification.
- Stable across repeated calls and object key order; changes when the URL path, a non-secret query value, an argument, or the classified origin/effect changes.
- **Secret-free preimage:** before hashing or returning, `redactedParams` (and the digest preimage) has:
  - URL `username`/`password` removed (`https://alice:pw@api.example.com/…` → `https://api.example.com/…`);
  - values of sensitive query/fragment parameters (`token`, `access_token`, `api_key`, `signature`, `code`, `key`, `session`, `password`, …) replaced with `[REDACTED]` (URL-encoded in the URL string);
  - secret-named argument keys (contains `token`, `secret`, `password`, `api_key`, `authorization`, `cookie`, `credential`, `private_key`, `signature`; exact `auth`/`key`/`code`/`sig`/`session`/`pwd`/`otp`) replaced with `[REDACTED]`;
  - best-effort secret-shape redaction in remaining strings (`Bearer …`, JWT, `ghp_…`, `sk-…`, AWS keys, private-key blocks, `password=…` shapes), including inside embedded URLs.

So credential rotation does not change the approved operation identity, and the raw credential is never in the returned descriptor, `egress.content` or the digest preimage. The raw `params` object is never returned by the module.

> **Note:** this is unkeyed deterministic SHA-256, not a MAC. It is a stability binding, not an authentication boundary; egress runtime state integrity remains the existing surface. Redaction is pattern-based best effort (documented in §9), not a guarantee for arbitrary secret encodings.

## 6. Optional catalog metadata — validated, escalation-only

`metadata` is a **host-owned** descriptor (never plugin-manifest data, request body, or a value found inside `params`):

```js
{
  pluginId: 'kubernetes', actionId: 'deployments.list',    // optional; must equal the call if present
  effect: 'read_only' | 'local_mutation' | 'unknown',       // optional
  network: 'none' | 'loopback' | 'remote' | 'unknown',      // optional
  origins: ['https://k8s.example.com'],                     // optional; exact origin-only http(s) URLs
}
```

Validation (any failure → whole result `unknown` / `quarantine_invalid_metadata`):

- plain object; only the five keys above; `pluginId`/`actionId` must match the call;
- enum values only;
- `origins` is a non-empty array (≤8) of absolute http(s) **origin-only** URLs: no userinfo, path, query, fragment or wildcard host; duplicates de-duplicated and sorted.

Rules:

- Unknown action/plugin: a **complete** metadata declaration (`effect` + `network`, plus `origins` when `network: 'remote'`) may classify it; a partial one → `unknown`.
- Known profile: metadata can only **escalate** (`read_only` → `local_mutation`, or add a remote origin / `network:'unknown'`). A downgrade attempt is ignored — argument-derived `remote`/`unknown` always wins.
- An origin declared in metadata is unioned with origins parsed from arguments. If that gives more than one distinct origin → `unknown` (`quarantine_ambiguous_origin`), never a silent pick.
- Metadata that contradicts the args stays conservative (`remote` stays `remote`); metadata `network:'remote'` with no obtainable origin → `unknown`.
- A metadata-shaped object inside `params` is just untrusted argument data: it is scanned for URLs but never changes trust/effect/network.

## 7. Public API

```js
import {
  classifyPluginAction,                 // main pure function (see §3)
  normalizePluginOrigin,                // absolute http(s) URL -> exact origin | null
  pluginEgressDestinationForOrigin,     // origin + { pluginId } -> frozen remote destination
  pluginEgressDestinationDigest,        // origin -> 'sha256:…' (domain-separated)
  isExactPluginOrigin,                  // candidate URL vs allowlist entries (exact only)
  PluginEgressClassificationError,      // thrown only for malformed call signature
  PLUGIN_EGRESS_SCHEMA, PLUGIN_EGRESS_OPERATION_SCHEMA, PLUGIN_EGRESS_DESTINATION_SCHEMA,
  PLUGIN_EGRESS_CLASSIFICATIONS, PLUGIN_EGRESS_DECISIONS, PLUGIN_EGRESS_EFFECTS,
  PLUGIN_EGRESS_CHANNEL, PLUGIN_EGRESS_CODES, LOCAL_PLUGIN_DESTINATION, PLUGIN_ACTION_PROFILES,
} from '../src/pluginEgressClassification.js';
```

Result fields: `schema, pluginId, actionId, actionKey, classification, decision, code, effect, mutating, requiresPolicySideEffect, channel, localDestination, destination, remoteDestinations, origin, origins, destinationDigest, operationId, operationDigest, egress, redactedParams, reasons`.
`egress` (remote only) = `{ required: true, channel: 'tool_call', operationId, operationDigest, destination, origin, destinationDigest, content }`.

Caller errors: non-object input, unknown top-level field, both `params` and `args`, or an invalid `pluginId` (`[A-Za-z0-9][A-Za-z0-9_-]{0,63}`, matches the adapter slug; no dots so `pluginId.actionId` cannot collide) / `actionId` (`[A-Za-z][A-Za-z0-9._-]{0,63}`) → throws `PluginEgressClassificationError` (`plugin_egress/invalid_input` / `invalid_pluginId` / `invalid_actionId`). Malformed **arguments/metadata never throw** — they return a quarantine result.

## 8. Integration notes for the `app.js` owner (not applied here)

Call site: `POST /api/v1/plugins/:id/action` (`app.js:11895…11966`), after `actionId`/`params` are parsed and the adapter/action exists, **before** `v7SinkGate` (`app.js:11919`) and **before** `registry.invoke` (`app.js:11951`). Use the exact `params` object that will be passed to the adapter.

Suggested shape (sketch — keep the existing route validation/order; no exact body fields are asserted here):

```js
import { classifyPluginAction } from '../../../packages/shall-product/src/pluginEgressClassification.js';

const egressClass = classifyPluginAction({
  pluginId: id,
  actionId,
  params: params ?? ({}),
  // ONLY host-owned catalog/adapter metadata, never the request body or plugin manifest:
  ...(hostPluginActionMetadata(id, actionId) !== undefined
    ? { metadata: hostPluginActionMetadata(id, actionId) } : {}),
});

if (egressClass.classification === 'unknown') {
  return pluginJsonError(c, 403, 'plugin_action_egress_denied', 'the plugin action egress classification is unknown; it is quarantined');
}

const gate = await v7SinkGate(c, {
  kind: 'plugin_action',
  operationKey: egressClass.operationId,            // binds plugin+action+redacted args+origin
  classification: 'confidential',                  // existing execution-policy content view (unchanged)
  destination: egressClass.destination,            // local:plugin OR the exact remote destination
  remote: egressClass.classification === 'remote',
  channel: 'tool_call',                            // only used when remote
  details: {
    version: 2, route: 'POST /api/v1/plugins/:id/action',
    pluginId: id, actionId,
    pluginEgress: {
      schema: egressClass.schema, classification: egressClass.classification,
      effect: egressClass.effect, code: egressClass.code,
      origin: egressClass.origin, destinationDigest: egressClass.destinationDigest,
      operationDigest: egressClass.operationDigest,
    },
  },
});
if (!gate.allowed) return v7SinkBlocked(c, gate);
```

What this gives you through the **existing** gate (no new policy engine):

- **remote** → `v7SinkGate` (`remote:true`) runs `boundary.authorizePromptSideEffect` with the remote destination. On policy allow, `boundarySinks.gate` calls `boundary.attemptRemote({ operationId, content: detailsJson, destination, channel:'tool_call', … })` **before** `registry.invoke`. Egress source classification is still owner-declared by the gate's `operationId`; undeclared → `quarantine_unknown_classification`; default localOnly → `deny_local_only_policy`; exact destination allowlist entry → `deny_approval_required`; exact egress approval (bound to the denial's `executionBoundary.egress.operationDigest`, the exact destination, `channel:'tool_call'` and the declared classification) → allow; ledger gets a content-free entry; only then does the adapter run.
- **local** → same call as today (`destination` is the existing `local:plugin` object, `remote` false, no egress ledger entry). `operationKey` now includes the exact args digest, so an execution-policy approval for one exact action invocation cannot authorize a different URL/argument set.
- **local_mutation** → still `local`; the gate's existing side-effect policy/approval path applies (keep `v7SinkGate`; do not bypass it for local reads either).
- **unknown** → your explicit 403 before `v7SinkGate`/`registry.invoke`; no adapter call, no policy/spending/egress mutation. Do not expose raw params in the error; `operationDigest`/`code` are content-free enough to log.

Integrator checklist / cautions:

1. **Never** treat this classification as an authorization or an allowlist entry. The owner must still add the exact destination allowlist entry (use `egressClass.destination.providerId` + `.region`, `channels:['tool_call']`) and grant the exact egress approval through the existing `/api/v1/v7/egress/*` routes. The module only names the destination and binds the digest.
2. **Do not** pass `egressClass.metadata` from request/plugin input; build it only from a host-controlled catalog mapping. Most actions need no metadata. For `docker.*` / `kubernetes.deployments.list`, either supply validated exact-origin metadata or accept the fail-closed quarantine (see §3.2).
3. Replace `paramsSha256: v7SinkBodySha256(params ?? {})` with content-free data from this result (`pluginEgress.operationDigest` is already a secret-redacted digest) or keep the old hash as a separate field — do not log raw params or URL credentials. The route currently gates with a local destination; the gate must run **after** classification and **before** invoke.
4. Keep the classifier's input in sync: classify the exact `params` passed to `registry.invoke` (do not classify before defaults are applied, then change the params). The built-in profile encodes only the Ollama default (`baseUrl` omitted → loopback).
5. Keep the adapter's own defences: `approvedOrigins`/`approvedRoots` (Playwright), `assertLoopbackOllamaUrl`, path approval, SQLite read-only, etc. This classifier is additive, not a replacement.
6. **Egress classification is not data classification.** The route's existing `classification: 'confidential'` (execution-policy content view) is untouched. Remote egress still needs the owner's egress source declaration for the gate's operationId (undeclared → unknown/quarantine).
7. **No app.js edit was made.** The route compiles/runs exactly as before on this branch. Because the classifier is unwired, it has no runtime effect yet.
8. Any future catalog metadata for origins/mutations should be host-owned and validated with the contract in §6; do not read trust labels from an adapter manifest or request body.

## 9. Limits (honest; not claimed)

- **Pure syntactic classification, not semantic analysis.** It classifies from action args + the frozen host profile (+ validated metadata). If an adapter has an argument-independent network side effect not listed here, it is not covered by this slice; add a profile/metadata review when adapters change. Tests pin the 7 local adapters' current 11 actions.
- **SaaS/cloud adapters (33) have no built-in profile.** Without complete validated metadata they classify `unknown`; they are not wired by the existing local-only plugin action route. No claim of coverage for them.
- **Playwright subresources/redirects:** the classifier binds only the requested URL's origin. The existing adapter route filter (`approvedOrigins`) remains responsible for follow-on requests; this module does not model them. A localhost page whose subresources are external is classified local by the requested URL alone.
- **Environment-derived endpoints** (`DOCKER_HOST`, kubeconfig, future CLI configs) are why docker/kubectl are `unresolved` rather than local. Metadata that claims `network:'none'` cannot downgrade an `unresolved` profile (only an exact origin + `network:'remote'` moves it to remote).
- **Single-origin only.** More than one origin (from args or metadata) is ambiguous → `unknown`; there is no per-request destination selection here. Callers with multi-endpoint actions must classify at the actual request sink.
- **No full URL allowlist semantics beyond exact origin comparison** (`isExactPluginOrigin`); path/exact-href approval is represented by the operation digest (and the adapter's own checks), not by a URL matcher. `approvedUrls` path-level matching is not reimplemented.
- **Redaction is best-effort** (URL userinfo + sensitive query/fragment keys + secret-named args + common token shapes + embedded URLs). It cannot detect an arbitrary secret in a non-secret-named free-text field or an encoded/obfuscated secret. Digests are unkeyed SHA-256 (not a MAC) and include non-secret argument content in the preimage only as a hash.
- **No authenticity/ownership of metadata:** the `metadata` parameter is trusted by convention because it is a host call argument; validation rejects malformed/inconsistent descriptors and cannot make an argument-derived classification less strict. This module cannot prove the caller passed host-owned data.
- **IPv4-mapped IPv6 loopback** (`[::ffff:127.0.0.1]`) and unusual host forms are not recognised as loopback → classified remote (needs exact approval) rather than local; fail closed, not fail open.
- **No runtime wiring in this slice:** no app.js/route changes, no new HTTP response shape, no audit/ledger writes by this module. `unknown` handling, destination allowlisting and approval semantics are the existing egress runtime's; this core is not an approval/enforcer.
- **Deterministic limits:** traversal caps (depth 16, 4000 nodes, 4096-char origin inputs, 2048-char metadata origins, ≤8 metadata origins); over-limit → `unknown`/quarantine. Parameter validation beyond JSON-like shape (e.g. `limit` being an integer) is adapter-owned, not here.

## 10. Tests (19 tests, `packages/shall-product/test/pluginEgressClassification.test.js`)

| # | Test | Covers |
|---|---|---|
| 1 | module is pure | only `node:crypto` import, no clock/random/network/fs/timers |
| 2 | built-in profiles cover exactly the 7 local adapters (11 actions) | no profile drift; frozen profiles |
| 3 | normal local read-only actions stay local | git/sqlite/blender/k8s contexts/ollama loopback; `local:plugin`; no egress |
| 4 | validated `effect: local_mutation` | `requiresPolicySideEffect`, code, still local |
| 5 | Playwright external URL → one exact remote destination + egress descriptor | providerId/region/id, destinationDigest, operationDigest = SHA-256(content), channel `tool_call` |
| 6 | destination is origin-exact | scheme/host/subdomain/port/suffix differ; same origin different path → same destination, different operation digest |
| 7 | `isExactPluginOrigin` | no wildcard, suffix, scheme/port fallback, path, userinfo, non-array |
| 8 | loopback vs lookalike/userinfo hosts | localhost, 127/8, ::1, 0x7f… local; `.evil.test`, `localhost.`, `127.0.0.1@evil.test` remote |
| 9 | `file:///` vs `file://localhost` vs other authorities; UNC; opaque schemes | local vs quarantine (`quarantine_opaque_url`) |
| 10 | missing/invalid/non-string URL arg; unknown plugin action | quarantine (`quarantine_missing_url` / `quarantine_opaque_url` / `quarantine_unknown_action`), never throws |
| 11 | kubectl/docker unresolved endpoints; metadata names one origin; unknown action + complete metadata | quarantine → remote with exact destination; metadata can classify unknown action |
| 12 | invalid metadata variants; escalation-only; ambiguous origin | all `quarantine_invalid_metadata`; remote not downgraded; conflicting origins `quarantine_ambiguous_origin` |
| 13 | plugin-authored params cannot act as metadata/trust labels | params `metadata`/trust fields ignored for trust; external stays remote |
| 14 | defensive argument scanning (embedded URLs, nested, two origins) | any URL-looking arg can make a local action remote; 2 origins quarantine |
| 15 | malformed/hostile params | non-object, circular, too deep, getters (not called), NaN/Infinity/bigint/function/symbol/Date/Map → `quarantine_invalid_arguments` |
| 16 | digest stability, key order, repeated calls, freezing, no input mutation | `deepEqual`; `operationId` shapes; `args` alias |
| 17 | credential URL / sensitive query / secret-named args redaction | secrets absent from full JSON/egress.content; digest equal across credential rotation; page change changes digest; embedded URL secret + bearer redaction |
| 18 | origin + destination helpers validate inputs | `normalizePluginOrigin`; loopback/file invalid origin throws; invalid pluginId throws; constants |
| 19 | malformed calls throw typed error; malformed arguments never throw | invalid input fields/ids; semantically odd args still classify |

## 11. Verification (this worktree)

Run from the worktree root:

```bash
node --test packages/shall-product/test/pluginEgressClassification.test.js
(cd packages/shall-product && npm test)
npm test            # repo root, all workspaces
npm run secret-scan
node --check packages/shall-product/src/pluginEgressClassification.js
node --check packages/shall-product/test/pluginEgressClassification.test.js
```

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/pluginEgressClassification.test.js` | **19 tests / 19 pass / 0 fail** |
| `(cd packages/shall-product && npm test)` | **1438 tests / 1438 pass / 0 fail / 0 skipped** (includes the 19 new tests) |
| `npm test` (repo root, all workspaces) | **exit 0 — 3991 tests / 3928 pass / 0 fail / 63 skipped** |
| `npm run secret-scan` | **passed — 1726 tracked text files, 0 findings** |
| `node --check` on both new JS files | syntax OK |

No existing test was edited or skipped. No app.js/route/egress state behaviour changes on this branch.
