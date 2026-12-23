# V7.1 P0-11 — plugin-action boundary composition helper (SW-418)

**Status:** **BUILT · FIXTURE_TESTED** — additive, unwired runtime helper + unit tests only. **Not wired, not merged.**
**Branch:** `swarm/v7-p011-plugin-action-boundary-helper` · **Base:** `e152a3df` · **Task ID:** SW-418 / P0-11
**Timeline tree:** `tree-5b69afa374319480` · **Worktree:** `.worktrees/worker-418-plugin-action-boundary`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** `packages/shall-product/src/pluginEgressClassification.js` (w402 pure classifier),
`apps/local-runtime/src/boundarySinks.js` (`gate`, `normalizeDestination`, `boundarySinkBlockedResponse`),
the `executionBoundaryFacade.js` API (`authorizePromptSideEffect`, `attemptRemote`, facade result shape),
`egressRuntime.attemptRemote`, the current `POST /api/v1/plugins/:id/action` handler (`app.js:11863–11919`),
and the independent audit finding **F-01** (`docs/implementation/workstreams/v7-p011-egress-channel-coverage-audit.md`).

> **Evidence label:** FIXTURE_TESTED — in-memory fakes only; no server, port, database, network, live provider,
> owner data or secret. **`app.js` and `v3-client` are unchanged.** The integration sketch in §8 is a
> note for the `app.js` owner, not an applied change. F-01 remains a runtime gap until that wiring lands.

## 1. Scope files (new files only)

| File | Change |
|---|---|
| `apps/local-runtime/src/pluginActionBoundary.js` | **NEW** — `executePluginActionBoundary` composition helper. Imports only the pure classifier. |
| `apps/local-runtime/test/v7-plugin-action-boundary.test.js` | **NEW** — 13 fake-based tests. |
| `docs/implementation/workstreams/v7-plugin-action-boundary.md` | **NEW** — this handoff. |

No `app.js`, `v3-client`, existing source/test, migration, dependency, lockfile or route change. No server or
watcher started. No new policy engine, store, ledger or audit table.

## 2. Why this exists — F-01 and the missing runtime composition

Today `POST /api/v1/plugins/:id/action` calls `v7SinkGate(... destination:{id:'local:plugin', locality:'local'})`
(`app.js:11887`) and then `registry.invoke(...)` (`app.js:11919`). `boundarySinks.gate` runs the egress final gate
only when `input.remote === true`; with a local destination it never calls `boundary.attemptRemote`. So a
network-producing Playwright action, or docker/kubectl through environment-selected endpoints, is policy-gated
but **not egress-gated** (F-01).

w402 supplied the pure classification half (`classifyPluginAction`): local/remote/unknown, effect, exact-origin
destination, redacted args, digest and idempotent operation id. w402 was unwired by design. This module is the
runtime composition half: **classify once → injected policy gate → (remote only) ONE final egress decision →
inject effect exactly once**. It is additive; existing `v7SinkGate`, `boundarySinks.gate`, `egressRuntime` and
the route are not modified.

## 3. Public API

```js
import {
  executePluginActionBoundary,
  PLUGIN_ACTION_BOUNDARY_SCHEMA,           // 'shall.pluginActionBoundary.v1'
  PLUGIN_ACTION_BOUNDARY_KIND,             // 'plugin_action'
  PLUGIN_ACTION_BOUNDARY_ROUTE,            // 'POST /api/v1/plugins/:id/action'
  PLUGIN_ACTION_POLICY_CLASSIFICATION,     // 'confidential' (existing route content view)
  PLUGIN_ACTION_EGRESS_CHANNEL,            // 'tool_call'
  PLUGIN_ACTION_EGRESS_SOURCE_KIND,        // 'telemetry'
  PLUGIN_ACTION_EGRESS_SOURCE_TYPE,        // 'system'
  PLUGIN_ACTION_BOUNDARY_CODES,
} from './pluginActionBoundary.js';

const outcome = await executePluginActionBoundary({
  pluginId,                 // catalog/adapter slug (classifier validates)
  actionId,                 // adapter action id
  params,                   // EXACT args the adapter will receive (default {})
  metadata,                 // optional HOST-OWNED validated catalog metadata; never request/plugin input
  authorize,                // v7SinkGate-like final side-effect gate: (gateInput) => Promise<gateResult>
  attemptRemote,            // boundary.attemptRemote-compatible: (egressInput, sink) => Promise<egressResult>
  invoke,                   // () => effect; called at most once, ONLY after every gate allowed
});
```

`authorize` and `invoke` are required for a local classification; `attemptRemote` is additionally required for
a remote classification. Availability is checked **before** the gate so a wiring mistake cannot consume an
approval for an effect that cannot run. Missing/non-function dependencies return a fail-closed denial; they do
not throw.

### 3.1 Outcome (`shall.pluginActionBoundary.v1`)

| Field | Meaning |
|---|---|
| `allowed` | `true` only when the classifier accepted the action, the policy gate allowed, (for remote) final egress returned strict `allowed === true`, and `invoke` returned. |
| `decision` | `'allow'`, `'deny'`, or the gate's `'requires_approval'`. |
| `stage` | `'classification'`, `'gate'`, `'egress'`, `'complete'` (success), `'invoke'` (missing invoke dependency). |
| `code` | Success: `plugin_action_boundary/allowed`. On denial: the gate/egress code when present, otherwise a `PLUGIN_ACTION_BOUNDARY_CODES.*` value (see §6). |
| `httpStatus` | Informational: `200` on success, `403` on every denial. The helper does not write HTTP responses. |
| `pluginEgress` | The frozen classifier descriptor (`classification`, `effect`, `code`, `destination`, `origin`, `destinationDigest`, `operationId`, `operationDigest`, `egress`, `redactedParams`, …), or `null` if classification threw. |
| `operationId` | Classifier deterministic id: `plugin-action:<pluginId>.<actionId>:<16 hex>`; the gate `operationKey`. |
| `operationDigest` | Classifier digest = SHA-256 of the redacted canonical `egress.content` for remote actions. |
| `destination` | `local:plugin` or the exact origin-derived remote destination. |
| `boundaryOperationId` | The `authorize` gate's `operationId` (`prompt-run:sink_plugin_action_<24 hex>`); the `attemptRemote` operation id. `null` on pre-gate denial. |
| `redactedParams` | Alias of `pluginEgress.redactedParams` (best-effort secret-redacted view; **not for client responses**). |
| `gate` | The raw `authorize` result, or `null` when the gate was not reached / threw. |
| `egress` | `null` unless remote final egress was attempted; then a whitelisted summary `{allowed, enforced, code, decision, operationDigest, classification, destination, channel:'tool_call', entrySeq}`. |
| `invoked` | `true` iff `invoke` was called. Always `false` on every denial in §6. |
| `result` | The `invoke` return value, present on an allowed outcome only. |
| `denial` | Gate-shaped denied decision for the existing `v7SinkBlocked(c, outcome.denial)` / `boundarySinkBlockedResponse`; `null` on success. No raw params. |
| `errorCode` | Optional safe machine code from a thrown classifier/gate/egress error (`error.code`), or a dependency/classification-validation reason. |

`outcome.gate` / `outcome.egress` / `outcome.pluginEgress` are for the server-side caller. **Use
`outcome.denial` for HTTP responses**; do not serialize the whole outcome (it carries the redacted argument view).

### 3.2 Gate input built by the helper

```js
{
  kind: 'plugin_action',
  operationKey: classification.operationId,          // binds exact plugin+action+redacted args+origin
  classification: 'confidential',                    // UNCHANGED existing execution-policy content view
  destination: classification.destination,           // local:plugin OR exact remote destination
  remote: false,                                     // helper owns the ONE final egress call (see §4)
  effect: classification.effect,                     // 'read_only' | 'local_mutation' | 'network'
  requiresPolicySideEffect: classification.requiresPolicySideEffect,
  // remote only:
  channel: 'tool_call', sourceKind: 'telemetry', sourceType: 'system',
  details: {
    version: 2,
    route: 'POST /api/v1/plugins/:id/action',
    pluginId, actionId,
    pluginEgress: {
      schema, classification, effect, code, origin,
      destinationDigest, operationDigest, requiresPolicySideEffect,
    },
  },
}
```

`kind`, `operationKey`, `classification`, `destination`, `channel`, `sourceKind`, `sourceType` and `details` are
the existing `boundarySinks.gate` input fields. `remote` is explicitly `false` (see §4). `effect` and
`requiresPolicySideEffect` are additive top-level hints for a `v7SinkGate`-like consumer; current
`boundarySinks.gate` ignores unknown top-level keys but the same flags are inside `details.pluginEgress`, so they
are bound into the boundary operation digest and exposed to policy approval review. `details` contains no raw
params: only ids, booleans, the origin and the classifier's digests. `params` and its object identity are never
mutated.

## 4. Branch contract (fail closed)

| Classification / effect | Policy gate (`authorize`) | Final egress | `invoke` |
|---|---|---|---|
| `unknown` (quarantine) | **not called** | **not called** | **0 calls** |
| `local` / `read_only` | called with `destination = {id:'local:plugin', locality:'local'}`, `requiresPolicySideEffect:false`, `remote:false` | **not called** (local stays local) | 1 call only after `gate.allowed === true` |
| `local` / `local_mutation` | called with the local destination and `requiresPolicySideEffect:true`, `effect:'local_mutation'`, present in both gate input and bound details | **not called** | 1 call only after `gate.allowed === true` |
| `remote` / `network` | called with the exact origin-derived destination, `remote:false`, `channel:'tool_call'`, `requiresPolicySideEffect:true` | **exactly 1** `attemptRemote` call after gate allow; `invoke` only when it returns `allowed === true` | **0** on any egress denial/failure; 1 only after egress allow |

**What "local_mutation requires side effect" means here.** The existing `v7SinkGate`
(`boundarySinks.gate`) is itself the final side-effect gate for every branch — it always evaluates
`boundary.authorizePromptSideEffect`. The helper never bypasses it for a local read or mutation and carries the
classifier's `requiresPolicySideEffect:true` flag in the gate input and bound details for a v7SinkGate-like
consumer. There is no separate "requires side effect" switch in the current policy runtime; this helper adds no
new policy rule. `classification:'confidential'` remains the execution-policy **content** view on every
branch (egress `local|remote|unknown` is a different enum and does not replace it).

## 5. Remote final egress ownership — exactly one call per helper invocation

1. The helper calls `authorize` with `remote:false` and the exact remote destination. `boundarySinks.gate`
   passes the destination to `authorizePromptSideEffect` (so policy sees the remote destination), but does
   **not** call `boundary.attemptRemote` itself because that gate only runs its embedded final egress when
   `input.remote === true`.
2. After `gate.allowed === true`, the helper requires a non-empty `gate.operationId`, then calls the
   **injected** `attemptRemote` exactly once with:

   | Arg | Value |
   |---|---|
   | `operationId` | `gate.operationId` (`prompt-run:sink_plugin_action_<24 hex>`; deterministic from `operationKey`) |
   | `content` | `classification.egress.content` — the classifier's canonical, secret-redacted operation JSON |
   | `destination` | `classification.destination` — exact origin-derived remote destination (`locality:'remote'`) |
   | `channel` | `'tool_call'` |
   | `sourceId` | `null` (owner declarations can bind to the operation id; see §8 step 5) |
   | `sourceKind` / `sourceType` | `'telemetry'` / `'system'` (same conventions as other remote owner sinks) |
   | second `sink` arg | `async () => null` no-op; the helper invokes the effect **after** `attemptRemote` returns `allowed === true` |

3. Only strict `outbound.allowed === true` reaches `invoke`. `attemptRemote` is called once per helper
   invocation and never for local actions; missing function, throw, `undefined`, non-object, falsy or
   non-boolean `allowed` all deny with zero `invoke`.
4. **Double-egress guard.** If the injected gate returns a non-null `gate.egress` after being called with
   `remote:false` (i.e. it is a `v7SinkGate` call that itself used `remote:true`), the helper denies with
   `plugin_action_boundary/gate_egress_unexpected` **before** calling its own `attemptRemote` and before
   `invoke`. A v7SinkGate-like gate must therefore not perform its embedded final egress for this composition.
   Wire `authorize: (gateInput) => v7SinkGate(c, gateInput)`; never add `remote:true` at the call site.
5. The helper also refuses (zero egress, zero invoke) if a present `gate.destination` has a different `id` or
   `locality` than the classified destination (`gate_destination_mismatch`), or if a remote allowed gate has no
   `operationId` (`gate_operation_missing`).
6. The helper grants nothing. The egress runtime still requires its own exact-destination allowlist entry and
   exact egress approval bound to the denial's `operationDigest`, `classification`, `destination`, and
   `channel:'tool_call'`; an undeclared source classification or the default `localOnly` policy denies. `invoke`
   is never called on any of those denials.

> **Audit note:** because the helper leaves `remote:false` at the gate, the boundary-sink audit row records the
> remote destination and policy decision but its `egress` summary stays `null`; the `attemptRemote` call writes
> its own content-free egress ledger entry, and the helper returns the egress summary on `outcome.egress` /
> `outcome.denial.egress`. No existing audit/ledger write was changed.

## 6. Failures, denials and zero-invoke guarantee

Every path in this table returns `allowed:false`, `httpStatus:403`, `invoked:false`, no `result`, and `denial`
with the same `code`/`decision`; none calls `invoke`. Checked before any side-effect dependency where noted.

| Cause | Stage | `outcome.code` |
|---|---|---|
| Classifier throws (malformed call id/shape) | `classification` | `plugin_action_boundary/classification_failed` (with safe `errorCode`) |
| Classifier returns invalid descriptor / invariant mismatch | `classification` | `plugin_action_boundary/classification_invalid` |
| Classification `unknown` / quarantine (ambiguous origin, opaque URL, missing URL, unknown action, malformed args, invalid metadata) | `classification` | `plugin_action_boundary/egress_unknown`; `pluginEgress.code` keeps the specific quarantine code |
| Missing `authorize` | `gate` | `plugin_action_boundary/authorize_unavailable` |
| Missing `invoke` | `invoke` | `plugin_action_boundary/invoke_unavailable` (checked before the gate) |
| Remote with missing `attemptRemote` | `egress` | `plugin_action_boundary/egress_unavailable` (checked before the gate) |
| `authorize` throws / returns non-object | `gate` | `plugin_action_boundary/gate_failed` (safe `errorCode` when thrown) |
| `authorize` returns `allowed !== true` (including `requires_approval`) | `gate` | gate's `code` (e.g. `policy_requires_approval`), else `.../gate_denied`; `decision` preserves `requires_approval`; raw `gate` and its operation facts are retained on `outcome.gate` / `outcome.denial` |
| Gate destination id/locality differs from classified destination | `gate` | `plugin_action_boundary/gate_destination_mismatch` |
| Remote gate returned an egress summary (would double-egress) | `gate` | `plugin_action_boundary/gate_egress_unexpected` |
| Remote gate allowed without an `operationId` | `gate` | `plugin_action_boundary/gate_operation_missing` |
| `attemptRemote` throws | `egress` | `plugin_action_boundary/egress_failed` (safe `errorCode` when thrown), `egress:null` |
| `attemptRemote` returns non-`allowed:true` / malformed | `egress` | egress `code` when present, else `plugin_action_boundary/egress_denied`; whitelisted `outcome.egress` summary |

`outcome.gate` keeps the raw allowed gate evidence when final egress says no (so the policy approval already
consumed remains diagnosable), while `outcome.denial` is the overlaid denied decision with the egress summary.
`outcome.denial` is gate-shaped (`schema/kind/decision/allowed/operationId/operationRevision/operationDigest/
action/category/classification/destination/cost/claims/reasons/obligations/operation/egress/httpStatus`) for
both real gate denials and the helper's synthetic pre-gate denials, so the existing
`boundarySinkBlockedResponse` (`v7SinkBlocked`) can be used unchanged for a uniform 403.

**Effect exceptions:** if `invoke` itself throws after every gate allowed, the exception is propagated to the
route's existing `try/catch` after exactly one invocation; the helper never retries. Test 13 pins this.

## 7. Redaction, digests and idempotent operation identity

- Input `params` is never mutated or returned raw. `classifyPluginAction` produces `redactedParams` and
  `egress.content`; secret-named args, URL credentials, sensitive query values and common token shapes are
  redacted by w402 before either digest is computed.
- Gate `details` carry `operationDigest` / `destinationDigest` / `origin` only — **no `params`, no
  `paramsSha256`, no `redactedParams`**. `origin` is the exact canonical origin (no path/query/credential).
- For remote, `attemptRemote` receives `classification.egress.content` (the canonical redacted JSON whose
  SHA-256 is `operationDigest`). Because this content is redacted, rotating a URL credential/query token keeps
  the same digest and thus the same `operationId` and gate `operationKey`. Changing a non-secret path, args, or
  exact origin changes the digest/id. `destination.id` changes by origin only (same origin, new path → same
  destination name but new operation digest).
- `operationId` is deterministic (`plugin-action:<plugin>.<action>:<sha256(redacted operation descriptor)[0..16]>`)
  and is used as the gate `operationKey`; the derived boundary `operationId` / egress `operationId` is
  deterministic too. Exact policy/egress approvals therefore bind the same invocation on retry. Tests verify
  identical operation ids/content across token rotation and no input mutation.
- This is stability/idempotency of the **operation identifier**, not deduplication of side effects. See §10.

## 8. Integration notes for the `app.js` owner (NOT applied here)

**Flag discipline.** The helper has no `enabled` switch. Call it **only inside the existing
`if (v7BoundaryFacadeOn)` branch**. With `SHALL_V7_BOUNDARY_FACADE` OFF, `v7Boundary` and `v7BoundarySinks` enforcer
are not created; the legacy route path must remain exactly as today. Do not add the helper import/call to the
unconditional path. (Calling the helper off-branch with missing dependencies simply denies; it never silently
invokes — but that would still be a behavior change, so don't.)

Call site: `POST /api/v1/plugins/:id/action` (`app.js:11863`), **after** existing catalog/install/enabled/
adapter/action validation and parsing `actionId`/`params`, **before** `registry.invoke` (`app.js:11919`).
The current local `v7SinkGate` block at `app.js:11887` is replaced, not kept, so the action is not gated twice.

Suggested minimal restructure (sketch; preserve the existing route validation/response bodies):

```js
import { executePluginActionBoundary } from './pluginActionBoundary.js';

// Move the existing post-gate body (projectId/serviceGate/ctx/registry/invoke/try-catch/
// response mapping, app.js:11894–11941) unchanged into a closure that returns its Response:
const invokeExistingAction = async () => {
  // ... existing code, unchanged ...
  return resultResponse;
};

if (!v7BoundaryFacadeOn) return invokeExistingAction();   // OFF path is untouched

const outcome = await executePluginActionBoundary({
  pluginId: id,
  actionId,
  params: params ?? {},                                   // exact object passed to registry.invoke
  // optional, host-owned only: metadata: hostPluginActionMetadata(id, actionId),
  authorize: (gateInput) => v7SinkGate(c, gateInput),     // v7SinkGate-like; DO NOT set remote:true
  attemptRemote: (args, sink) => v7Boundary.attemptRemote(args, sink),
  invoke: invokeExistingAction,                           // called at most once after all gates
});
if (!outcome.allowed) return v7SinkBlocked(c, outcome.denial);
return outcome.result;
```

Notes for that wiring:

1. **Never set `remote:true`** at the gate call or in a wrapper. The helper supplies `remote:false`; if the gate
   still returns `egress` non-null the helper denies with `gate_egress_unexpected` (no double `attemptRemote`).
2. `attemptRemote` is the existing facade method `v7Boundary.attemptRemote(args, sink)`; pass both args through.
   Do not pass `invoke` as its sink; the helper passes a no-op sink and calls `invoke` itself after the allow.
3. Keep `classification:'confidential'` untouched (helper does it) and keep the classifier's exact `params`
   object in sync with the invocation. Do not classify before defaults, then invoke with different args.
4. **Approval identity changes:** the old gate `operationKey` was `plugin-action:${id}:${actionId}`. The helper
   uses the classifier `operationId` (includes the redacted-args digest). Existing broad/generic executions
   rules still apply; any execution-policy approval must now be issued for the exact invocation exposed by the
   denial's `operation` facts. For remote, owner setup additionally needs:
   - an egress **source classification declaration** at
     `POST /api/v1/v7/egress/classifications` targeting `operationId = outcome.boundaryOperationId`
     (i.e. the boundary gate's `prompt-run:sink_plugin_action_<24hex>`; returned in the denial's
     `executionBoundary.egress` / `operationId`). Undeclared → `quarantine_unknown_classification`;
   - an exact destination allowlist entry at `POST /api/v1/v7/egress/policy` for
     `destination.providerId = 'plugin_action:<pluginId>'`, `destination.region = 'origin-<16hex>'` and
     `channels:['tool_call']` (values are on `outcome.denial.egress.destination` / `outcome.egress.destination`;
     the raw origin is never part of the destination id);
   - an exact egress approval at `POST /api/v1/v7/egress/approvals` using the denial's
     `executionBoundary.egress.operationDigest`, `classification`, `destination`, `channels:['tool_call']` and
     expiry — consult the egress runtime contract for the exact approval body/basis.
   Never lower an egress classification or enable a destination to make a test pass; these are owner actions.
5. **Unknown is deliberate fail-closed:** with the classifier wired, `docker.engine.info`,
   `docker.containers.list`, `kubernetes.deployments.list` are `unknown` unless the host supplies validated
   exact-origin `metadata` (no such host metadata supplier is part of this task), and Playwright URLs with an
   external origin become `remote`. This is the intended F-01 outcome but the integrator should make it a
   deliberate, tested decision. Without host metadata those actions now return 403.
6. Map every denial through the existing `v7SinkBlocked(c, outcome.denial)`. It uses `denial.httpStatus` (403)
   and `executionBoundary` with `code`, `operationId`, `operationRevision`, `operationDigest`, `action`,
   `category`, `classification`, `destination`, `cost`, `claims`, `reasons`, `obligations`, `operation` and
   `egress`; unknown-classification denials additionally carry the classifier operation facts. Never include raw
   params or the full `outcome` in the error body. If a custom JSON error is preferred, keep `code` and the
   content-free `executionBoundary` fields (especially `outcome.egress.destination` and `operationDigest`), and
   use a generic message (no `params`).
7. `outcome.result` is the existing route response object returned by the closure; status mapping stays
   unchanged. Because the helper already ran the gate, remove the old gate block; don't call `v7SinkGate` a
   second time.

## 9. Tests (13 tests, `apps/local-runtime/test/v7-plugin-action-boundary.test.js`)

All are in-memory fakes: `authorize` mimics v7SinkGate result shape; `attemptRemote` mimics the egress runtime
result; `invoke` is a spy. No app.js, database, server or network.

| # | Test | Covers |
|---|---|---|
| 1 | exports/imports contract | constants, codes, helper imports only the pure classifier |
| 2 | local read_only | gate receives `local:plugin`, no egress call, invoke once; content-free gate details; redacted params; input not mutated |
| 3 | local_mutation | `requiresPolicySideEffect:true` top-level and in bound details, `effect:'local_mutation'`, local destination, no egress, invoke once, policy content view still `confidential` |
| 4 | unknown classification (4 fixtures) | denial before authorize/attemptRemote/invoke; specific quarantine code; gate null; no secret in outcome/denial |
| 5 | classifier throws / malformed params / non-object input | fail closed without dependencies; malformed args quarantine; no invoke |
| 6 | remote allow | exact remote destination at gate, `remote:false`, `channel:'tool_call'`, one `attemptRemote` with gate operation id + redacted content + exact destination, no-op sink, invoke once, ordering gate→egress→invoke, outcome.egress summary |
| 7 | remote egress denial | zero invoke; egress summary carries `operationDigest`/classification/destination/channel for exact approval; denial overlays allowed gate as denied; no raw secret |
| 8 | remote egress throw/undefined/non-boolean allowed; missing attemptRemote | all deny with zero invoke; missing dependency checked before gate |
| 9 | gate denial + requires_approval | preserve gate code/decision/operation facts; zero egress; zero invoke; denial gate-shaped; approval facts retained |
| 10 | gate throw, malformed/undefined gate result, missing authorize/invoke | fail closed; zero invoke; missing invoke checked before gate |
| 11 | non-conforming remote gate (gate.egress non-null, destination mismatch, missing operationId) | deny before helper egress/invoke; exactly-once guard |
| 12 | deterministic operation id/redaction | token rotation keeps operationId/content/digests/boundary operation id; changed path or origin changes digest; no input mutation; no secrets in gate input/egress args/outcomes |
| 13 | invoke throws | exception propagates from the route's try/catch path after exactly one invocation; no retry |

## 10. Limits (honest; not claimed)

- **Not wired / F-01 still open at runtime.** This branch adds new files only. Until the app.js owner applies
  §8, the route keeps its legacy local-only gate whenever the facade is ON, and the helper has no runtime
  effect. Do not mark P0-11 complete on this branch alone.
- **OFF flag unchanged.** With the facade OFF the legacy path is untouched and still lacks this egress
  classification; that is intentional backward compatibility. The helper must never be called off-branch.
- **Inherited classifier scope.** Only the 7 local adapters / 11 built-in profiles are classified by default;
  `docker.engine.info`, `docker.containers.list`, `kubernetes.deployments.list` stay unknown without validated
  host metadata; SaaS/cloud adapters have no built-in profile and are unknown/unwired. Playwright subresources
  and redirects beyond the requested URL origin are not modeled (existing adapter filters still apply). The
  classifier is syntactic and its redaction is best-effort, not a secret guarantee (w402 limits).
- **Gate is trusted, and must conform to the v7SinkGate shape.** The helper validates `allowed === true`,
  destination id/locality echo, remote `operationId` presence and absence of prepared egress, but it does not
  implement policy evaluation; `authorize` is the app's existing final side-effect gate and must not lower
  classification or skip its own checks. It also cannot prove `invoke` uses exactly the classified `params`;
  the caller must close over that exact object.
- **`requiresPolicySideEffect` is carried, not a new policy engine.** Current `boundarySinks.gate` ignores the
  additive top-level hint (it is always `authorizePromptSideEffect`); the flag is also in the operation-bound
  details. There is no separate "requires side effect" rule in the existing execution policy runtime, and this
  slice adds none.
- **One helper invocation = at most one `attemptRemote` and one `invoke`.** There is no cross-request or
  process-wide dedup/lock: a retried request runs classification/gate/egress again (the existing policy/egress
  approvals are consumed once by those runtimes). Deterministic operation ids are not exactly-once effects. If
  `invoke` throws after an allow, the helper propagates the error and does not retry or roll back; an approval
  already consumed stays consumed.
- **Egress runtime semantics are delegated.** The helper passes through egress codes (quarantine unknown
  classification, localOnly deny, allowlist/approval required/expired/consumed, ledger write failure, etc.) and
  denies on any non-`allowed:true`. `allowed:true` with `enforced:false` (egress runtime disabled) is accepted
  because `boundarySinks.gate` also treats it as allowed; the facade-ON production wiring is expected to have
  the egress runtime enabled. An egress source declaration is owner-provided by the boundary gate operation id;
  the helper never declares one or grants approvals.
- **Audit shape note (documented in §5):** the helper-owned final egress is recorded in the egress ledger and
  the helper outcome, not inside the boundary-sink audit row's `egress` summary (that row would only get one
  via `boundarySinks.gate`'s `remote:true` internal path, which this helper deliberately avoids to prevent a
  double egress call). No audit/ledger code changed.
- **No new HTTP response shape, route, migration, store, flag or dependency.** Denial/approval payloads reuse
  `boundarySinkBlockedResponse`'s existing shape; `httpStatus` on outcome is informational only.
- **No live integration proof for real v7SinkGate + egress runtime.** Tests use fakes matching their result
  contracts; full local-runtime suite and secret scan are run (see §11) but no route was exercised with this
  helper because wiring is explicitly out of scope.

## 11. Verification (this worktree)

Run from the worktree root:

```bash
node --test apps/local-runtime/test/v7-plugin-action-boundary.test.js
node --check apps/local-runtime/src/pluginActionBoundary.js
node --check apps/local-runtime/test/v7-plugin-action-boundary.test.js
npm test                 # repo root, all workspaces
npm run secret-scan
```

| Command | Result |
|---|---|
| focused `node --test apps/local-runtime/test/v7-plugin-action-boundary.test.js` | **13 tests / 13 pass / 0 fail / 0 skipped** |
| `node --check` on both new JS files | **syntax OK** |
| `npm test` (repo root, all 26 workspaces, includes this suite) | **exit 1 — 4098 tests / 4027 pass / 6 fail / 65 skipped**. Not fully green; see the failure breakdown below. |
| `npm run secret-scan` | **passed — 1769 scanned text files (cached + untracked, current tree only), 0 findings** |

**Full-suite failure breakdown (honest, not hidden):**

- **1 deterministic pre-existing evidence test:** `apps/local-runtime/test/v10-r01-real-source-manifest.test.js`
  — its committed evidence file records `manifest.repo.branch = 'swarm/v10-r01-real-source-manifest'`, so
  it asserts equality with whatever branch checkouts it on base `e152a3df`; on this worker branch the actual is
  `swarm/v7-p011-plugin-action-boundary-helper`. It also pins the exact tracked-tree manifest, so any new
  tracked file on any branch changes it; that evidence owns its reporter and was **not edited here**.
- **5 load-related full-suite failures, all unrelated and all green on immediate per-file rerun:**
  `v64-owner-migration.test.js` (14/14 pass), `v65-playwright-live.test.js` (4/4 pass),
  `v7-p001-integration.test.js` (4/4 pass), `v7-p001-real-evidence.test.js` (5/5 pass),
  `v7-p007-readiness-independent.test.js` (7 pass, 0 fail, 1 skipped). The full run showed
  `ECONNRESET`/fetch failures, a 30s Playwright probe timeout and a scheduler-idle timeout under the
  heavy all-workspace parallel run; the isolated reruns completed cleanly.
- The full run also rewrote a tracked timestamp file (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`);
  it was restored with `git checkout --` before commit. `git status` contains only the three new files.

The focused suite's 13/13 pass is the scoped acceptance evidence for this helper; the repo-wide run is
reported exactly as it occurred and is not claimed fully green.

No existing test edited or skipped; `app.js` and `v3-client` unchanged. Changes committed on
`swarm/v7-p011-plugin-action-boundary-helper` only (see final report for the SHA).
