# V7.1 P0-11 — plugin-action boundary wired into `POST /api/v1/plugins/:id/action` (SW-473)

**Status:** **BUILT · RUNTIME_TESTED (temp loopback runtime) · FIXTURE_TESTED** — wiring landed on this worker
branch only. **Not merged, not pushed.**
**Branch:** `swarm/v7-p011-plugin-action-boundary-wiring` · **Base:** `4b2429cb` · **Task ID:** SW-473 / P0-11 / P1-03
**Timeline tree:** `tree-5b69afa374319480` · **Worktree:** `.worktrees/worker-473-plugin-action-wire`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** w418 `pluginActionBoundary.js` + its workstream doc integration sketch,
w402 `pluginEgressClassification.js` + `v7-p011-plugin-action-egress.md`, the existing
`POST /api/v1/plugins/:id/action` handler (`app.js:11895`), the `if (v7BoundaryFacadeOn)` branch
(`app.js:886`), `boundarySinks.gate` / `boundarySinkBlockedResponse`, and the F-01 audit note.

**Scope files (only these changed):**

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified** — +1 import line; the optional host-metadata option appended to the existing `pluginAdapters` option line; the old inline `v7SinkGate` block is replaced by the existing post-gate body wrapped in `invokeExistingAction` plus ONE `runV7PluginActionWiring(...)` call. `git diff --numstat`: 46 insertions / 46 deletions; **line count 16,276 → 16,276** (`< 16,277` line-budget gate). |
| `apps/local-runtime/src/v7PluginActionWiring.js` | **NEW** — flag-aware wiring helper: OFF pass-through, ON `executePluginActionBoundary` with `authorize: (gateInput) => v7SinkGate(c, gateInput)`, `attemptRemote: (args, sink) => v7Boundary.attemptRemote(args, sink)`, the `invoke` closure, denial via `v7SinkBlocked(c, outcome.denial)`. |
| `apps/local-runtime/test/v7-p011-plugin-action-boundary-wired.test.js` | **NEW** — 10 tests: real loopback runtime (flag ON/OFF) + wiring-helper fake-dependency tests + static wiring guard. |
| `docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring.md` | **NEW** — this handoff. |

No change to `pluginActionBoundary.js`, `pluginEgressClassification.js`, `boundarySinks.js`,
`executionBoundaryFacade.js`, `egressRuntime.js`, policy/approval/admin routes, `v3-client.js`, existing
tests, migrations, dependencies or lockfile. No server, port, provider, real plugin, real network, owner
data or secret was used. `v7BoundaryFacade` / `SHALL_V7_BOUNDARY_FACADE` defaults remain **OFF**.

## 1. Wiring

`POST /api/v1/plugins/:id/action` keeps **all** existing catalog/install/enabled/adapter/action
validation and response bodies. After the read-only action check, the existing post-gate body
(`projectId`, `serviceGate`, `permissionCheck`, registry creation/enable, `registry.invoke(...)`,
response mapping and its try/catch) is now the `invokeExistingAction` closure. The route then ends with
the one flag-aware helper call:

```js
// app.js:11918-11963
const invokeExistingAction = async () => {
  // ... existing post-gate body, unchanged ...
  return pluginJson(c, { ok: true, result });
};
return runV7PluginActionWiring({ enabled: v7BoundaryFacadeOn, c, pluginId: id, actionId, params: params ?? {}, hostMetadata: pluginActionHostMetadata, v7SinkGate, v7Boundary, v7SinkBlocked, invoke: invokeExistingAction });
```

`v7PluginActionWiring.runV7PluginActionWiring`:

```js
if (enabled !== true) return invoke();                     // OFF: legacy path, before classify/gate/egress
const metadata = typeof hostMetadata === 'function' ? hostMetadata(pluginId, actionId) : undefined;
const outcome = await executePluginActionBoundary({
  pluginId, actionId, params: params ?? {},
  ...(metadata === undefined ? {} : { metadata }),
  authorize: (gateInput) => v7SinkGate(c, gateInput),      // v7SinkGate-like; never remote:true
  attemptRemote: (args, sink) => v7Boundary.attemptRemote(args, sink),
  invoke,
});
if (outcome.allowed !== true) return v7SinkBlocked(c, outcome.denial);
return outcome.result;
```

This is the w418 sketch applied verbatim at the call boundary: the old route-local
`v7SinkGate({kind:'plugin_action', operationKey:'plugin-action:<id>:<action>', ...})` block is
**removed, not kept** (no second gate). The helper owns the single final egress decision; the
`authorize` call therefore sees `remote:false` from `buildGateInput` and never runs `attemptRemote`
itself. `attemptRemote` is the existing facade `v7Boundary.attemptRemote(args, sink)` passed through
unchanged. `invoke` is the existing body closure.

### 1.1 Host-owned metadata seam (`pluginActionHostMetadata`, optional createApp option, default `null`)

`createApp` now accepts `pluginActionHostMetadata`, an optional **host-owned** supplier
`(pluginId, actionId) => metadata | undefined | null`. It is passed to the helper as `hostMetadata`
and is the only source of classifier metadata; request `params`, request body fields and the plugin
manifest are never consulted. Missing/non-function → `undefined` (no metadata, unchanged classifier
behaviour). Production default is `null` (no bundled host metadata map).

Why it exists: w402's built-in profiles contain no `local_mutation`-effect action, and the existing
route does not read action input before classification; a validated host declaration with
`effect:'local_mutation'` is the supported way to exercise the classifier's `local_mutation` branch
end-to-end (test 3). It is also the seam for future host-owned exact-origin metadata (e.g. docker /
kubernetes unresolved endpoints); none is added or enabled here.

## 2. Behaviour with the flag ON

| Invocation | `authorize` (`v7SinkGate`) | Final egress | `invoke` | HTTP result |
|---|---|---|---|---|
| **unknown** classification (e.g. `docker.engine.info` default, `playwright.run` missing/opaque URL, invalid metadata) | **not called** | **not called** | **0** | `403`, `code: plugin_action_boundary/egress_unknown`, gate-shaped denial via `v7SinkBlocked(c, outcome.denial)`; no `v7.boundary.sink` row, no egress ledger entry, operator/classifier operation ids only |
| **local / read_only** | called once with `destination {id:'local:plugin', locality:'local'}`, `classification:'confidential'`, `operationKey = classifier.operationId`, `remote:false`, `requiresPolicySideEffect:false` | **0** | **1** after gate allow | existing `200 {ok:true,result}` response |
| **local / local_mutation** (host metadata `effect:'local_mutation'`) | called once; `effect:'local_mutation'`, `requiresPolicySideEffect:true` in gate input and bound details | **0** | **1** after gate allow | existing `200` response |
| **remote / network** (`playwright.run` external origin; exact-origin destination) | called once with the exact origin-derived destination, `channel:'tool_call'`, `remote:false`; the existing `confidential` content view hits the pure policy's confidential-remote prohibition → denial `classification_remote_prohibited` | **0 in the real runtime** (policy denies at the gate before egress) | **0** | `403`, target destination + operation ids are visible on the denial/audit for operator diagnosis |
| **gate requires_approval** | called once; gate's `decision:'requires_approval'`, `code:'policy_requires_approval'` and exact operation facts preserved | 0 | 0 until an exact approval is issued; then 1 invoke on the same invocation; replay `approval_consumed` | `403` then `200` then `403` |
| **egress denial / throw** (wiring helper with injected fakes — see §4 limit) | allowed once | `attemptRemote` called **once**; non-`allowed:true` or throw | **0** | `v7SinkBlocked(c, outcome.denial)` with the egress code (`deny_approval_required`) or `plugin_action_boundary/egress_failed` |

### 2.1 Operation ids and audit binding (real runtime, flag ON)

- The gate `operationKey` is the classifier `operationId` (`plugin-action:<pluginId>.<actionId>:<16hex>`,
  bound to redacted args + effect + exact origin), **not** the old `plugin-action:<id>:<actionId>` key.
  The boundary-sink audit payload therefore has
  `operationKeySha256 = sha256(classifier.operationId)`.
- The derived boundary `operationId` is `prompt-run:sink_plugin_action_<24hex>` where
  `24hex = sha256("plugin_action\n" + classification.operationId).slice(0,24)`; the audit payload
  records it and the test recomputes the exact value for local read, local mutation and remote.
- `payload.detailsSha256 = sha256(canonicalJson(details))` for the helper-built details
  `{version:2, route:'POST /api/v1/plugins/:id/action', pluginId, actionId, pluginEgress:{schema,
  classification, effect, code, origin, destinationDigest, operationDigest, requiresPolicySideEffect},
  kind:'plugin_action'}` — the real gate received the classified effect (including the host-metadata
  `local_mutation` escalation) and the unchanged `classification:'confidential'` content view.
- The audit row is content-free: request `repoPath`/token values never appear, and the remote denial
  does not echo a URL query token. Local actions add **0** egress ledger entries. Unknown actions
  never reach the gate, so they add no boundary audit row.
- `v7SinkBlocked(c, outcome.denial)` is the only denial path; its `executionBoundary` keeps the
  gate's decision/code/reasons/operation facts on gate denials, and the classifier operation ids on
  the synthetic unknown-classification denial. The full helper outcome (redacted params) is never
  serialized.

## 3. OFF flag behaviour

`enabled !== true` returns `invokeExistingAction()` immediately — no classification, no metadata
lookup, no `v7SinkGate`, no `attemptRemote`, no `v7.boundary.sink` audit row, no policy/spending/egress
state row. Real loopback test 1 proves the pre-wiring response shape for `git.status`, and proves
`playwright.run` with an opaque URL (unknown/quarantined when ON) still invokes the adapter exactly
once when OFF. Existing OFF-path suites remain green.

## 4. Honest limits (important)

- **F-01 runtime closure is fail-closed, not remote-allowed.** The existing route content view is
  `classification:'confidential'` (kept by w418's helper). The pure execution policy unconditionally
  adds `classification_remote_prohibited` for a remote destination with confidential/highly
  confidential data, so a real runtime remote plugin action (e.g. Playwright external URL) is now
  classified to its exact origin, gated and audited once, then **denied before any egress or invoke**.
  There is currently **no real-runtime path where a remote plugin action reaches egress allow**, and
  this slice does not weaken policy, lower classification, edit `pluginActionBoundary.js`, or add an
  override to create one. The remote gate→`attemptRemote` once→invoke once order and the
  egress-denial/throw paths are proven on the exact `runV7PluginActionWiring` function with injected
  fakes (tests 7–8). Allowing owner-approved remote plugin actions later is a separate policy
  decision (e.g. a deliberate content classification or remote policy rule), not part of this task.
- **F-01 closure only when `v7BoundaryFacadeOn === true`.** With the flag OFF the legacy path is
  unchanged by design and still lacks this classification/egress coverage. Defaults remain OFF.
- **Egress runtime semantics and owner setup are delegated** (destination allowlist, source
  classification declaration by boundary operation id, exact approval). This slice grants nothing and
  adds no new route/flag/migration/dependency. Even if policy were later changed to allow a remote
  plugin action, the egress runtime would still require its own exact destination/channel/approval.
- **Host metadata is trusted host input.** `pluginActionHostMetadata` is a createApp host option,
  never request-derived. Its output still goes through w402's strict metadata validation and can only
  escalate, never lower, a classification. No production metadata map ships here.
- **Remote plugin actions that were previously allowed by the legacy local gate are now blocked when
  the flag is ON** (unknown docker/kubernetes endpoints, or remote Playwright/Ollama origins → 403).
  That is the intended fail-closed F-01 outcome; the ON behavior is a deliberate behavior change.
- **Known-context actions only.** w402 classifier scope is unchanged: 7 local adapters / built-in
  profiles; `docker.*`, `kubernetes.deployments.list` stay unknown without validated host metadata;
  SaaS adapters are out of scope. Playwright subresources/redirects beyond the requested origin are
  still the adapter's responsibility.
- **Full-suite evidence pins**: the three app.js-fingerprint evidence tests and the `main` branch
  manifest pin fail on this worker branch (see §6); those evidence files are not edited here.

## 5. Tests (`apps/local-runtime/test/v7-p011-plugin-action-boundary-wired.test.js`, 10 tests)

Real-runtime harness: real `createApp`, temp SQLite **file** through all 67 migrations, temp dataDir,
fixed clock (`v7Now`), **owner loopback** `@hono/node-server` on `127.0.0.1:<ephemeral port>` with real
`fetch`/JSON, synthetic in-process adapter stubs for `git` / `playwright` / `docker` only (no real
plugin, binary, browser, provider, network target or owner data). No auth IdP is started (legacy
local-instance owner on loopback, as in the existing boundary-sink harnesses). FLAG = createApp
`v7BoundaryFacade: true|false`; all other `SHALL_V7_*` env keys are cleared/restored around each case.

| # | Test | Asserts |
|---|---|---|
| 1 | flag OFF legacy path | `v7Boundary === null`; `git.status` 200/ok/invoke 1; opaque-URL `playwright.run` (unknown when ON) 200/ok/invoke 1; no `v7.boundary.sink` rows; policy/spending/egress state rows 0; legacy response has no `executionBoundary`. |
| 2 | flag ON local read | loopback 200/ok; invoke once with the same params; host metadata supplier consulted; one audit row allow/confidential/local:plugin; `egress:null`; `operationKeySha256 = sha256(classifier.operationId)`; exact computed `prompt-run:sink_plugin_action_<24hex>`; exact `detailsSha256`; raw param value absent from audit and response; 0 egress ledger entries. |
| 3 | flag ON local mutation (host metadata) | control read_only details hash; with host `{effect:'local_mutation'}` the audit details hash equals the classifier descriptor with `effect:local_mutation` / `requiresPolicySideEffect:true`, operation key changes, invoke once, egress null, ledger 0. |
| 4 | flag ON unknown classification | `docker.engine.info` default and `playwright.run` opaque URL → 403 `plugin_action_boundary/egress_unknown`; synthetic `shall.pluginActionBoundary.v1` denial kind `plugin_action`, allowed false, classifier operation ids; **0 invoke**, **0 plugin_action audit rows** (before gate), 0 egress ledger entries; raw params token not echoed. |
| 5 | flag ON approval gate | `requires_approval` rule → 403 `policy_requires_approval`, `executionBoundary.decision:'requires_approval'`, kind plugin_action, classify confidential/local:plugin, 0 invoke, deny audit row; exact approval from denial operation facts → 200/invoke once; replay → 403 `approval_consumed`, still 1 invoke. |
| 6 | flag ON remote classification (real runtime) | Playwright external URL → exact remote destination; 403 `classification_remote_prohibited`; one audit row deny with remote destination/operation ids, `egress:null`; 0 invoke; 0 egress ledger entries; raw URL token absent; identical retry keeps same boundary operationId and still 0 invoke. |
| 7 | wiring helper remote allow (injected fakes) | order exactly gate → egress → invoke; gate once (`remote:false`, exact destination, `operationKey = classifier.operationId`, channel/source fields, effect network); `attemptRemote` once with gate boundary operationId, exact redacted content, destination, channel `tool_call`, source fields, no-op sink; result is the existing route Response. |
| 8 | wiring helper denials (injected fakes) | egress `allowed:false` → code `deny_approval_required`, egress summary on denial, 1 egress call, 0 invoke, `v7SinkBlocked(denial)`; egress throw → `plugin_action_boundary/egress_failed`, egress null, 1 call, 0 invoke; gate `requires_approval` → decision/code preserved, 0 egress, 0 invoke. |
| 9 | wiring helper local/OFF | OFF: invoke once, no gate/egress/metadata lookup; ON local read & host-metadata local_mutation: one gate input each with read_only/local_mutation effect + requiresPolicySideEffect, no channel fields, **0** attemptRemote, invoke once. |
| 10 | static wiring guard | app.js **16,276 lines** (<16,277), one plugin-action route registration, helper import, `invokeExistingAction` closure, exact wiring call with existing flag/gate/facade/denial helper, host option present; old `plugin-action:${id}:${actionId}` gate gone; one app.js wiring call site; no `executePluginActionBoundary` in app.js; helper has OFF guard before classify, exact authorize/attemptRemote callbacks, no `remote: true`, denial via `v7SinkBlocked(c, outcome.denial)`, result return, metadata from host supplier only. |

## 6. Verification (this worktree)

```bash
node --check apps/local-runtime/src/app.js
node --check apps/local-runtime/src/v7PluginActionWiring.js
node --check apps/local-runtime/test/v7-p011-plugin-action-boundary-wired.test.js
node --test --test-reporter=spec apps/local-runtime/test/v7-p011-plugin-action-boundary-wired.test.js
npm run secret-scan
npm test
```

| Command | Result |
|---|---|
| `node --check` on app.js + helper + new test | **syntax OK** |
| new suite `v7-p011-plugin-action-boundary-wired.test.js` | **10 tests / 10 pass / 0 fail / 0 skipped** |
| `v7-plugin-action-boundary.test.js` + `v7-boundary-sink-coverage` + `v7-boundary-sink-remote` + `v7-boundary-sink-remaining` + new suite | **42 / 42 pass** |
| `v7-boundary-independent-validation` + the five app.js line-budget/extraction suites + `v65-plugin-update-api` | **78 / 78 pass** |
| `v7-execution-boundary-facade` + `v7-p011-egress-runtime` + `v7-p011-egress-channel-coverage-audit` + `v65-ui-integrations` | **29 / 29 pass** |
| `npm run secret-scan` | **passed — 1917 tracked text files, 0 findings (current tree only)** |
| `npm test` (root, all workspaces) | **exit 1 — `apps/local-runtime`: 2378 tests / 2304 pass / 4 fail / 70 skipped**; other workspaces passed. |

**Full-suite failure breakdown (honest, not hidden):**

1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` — "main-generated evidence must be
   checked on that main branch": committed evidence records `main`, this worker branch is
   `swarm/v7-p011-plugin-action-boundary-wiring`. Evidence owned by its reporter; not edited.
2. `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` — pinned app.js source
   fingerprint `bytes 997382` no longer matches this branch's `997349` after the wiring edit.
3. `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` — same pinned app.js
   fingerprint mismatch (`997349 !== 997382`).
4. `apps/local-runtime/test/v7-p007-readiness-fixes-independent.test.js` — "SW-410 independent F1:
   a rejected probe sample…" failed once in the heavy parallel run (4014 ms); **passes alone
   (1 test / 1 pass / 0 fail, 3838 ms)** — pre-existing load-sensitive flake, unrelated.

Failures 2–3 are expected cross-worker evidence pins any app.js edit invalidates; the evidence files
are outside this task's scope and were not modified. They need refresh by the evidence owner after
integration. Failure 1 is the known worker-branch manifest pin. None is a functional regression in
the new wiring (the focused suites above are green).

Full-run side effect: the suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`;
it was restored with `git checkout --` (not part of this change).

## 7. Changed files / diff shape

- `apps/local-runtime/src/app.js` — `git diff --numstat`: 46 / 46 lines (line count unchanged at 16,276).
- NEW `apps/local-runtime/src/v7PluginActionWiring.js`
- NEW `apps/local-runtime/test/v7-p011-plugin-action-boundary-wired.test.js`
- NEW `docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring.md`

No existing test edited or skipped; no `v3-client` change; no merge/push. Commit scoped on
`swarm/v7-p011-plugin-action-boundary-wiring` only (see final report for the SHA).
