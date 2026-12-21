# Failover Routing Integration

## Status and scope

`packages/shall-router/src/failoverRouting.js` is an **additive planning layer** that composes the existing role-routing candidates (`gatherCandidates`, `decideForRole`) with the pure failover policy in `packages/shall-router/src/failover.js`. Evidence: **BUILT, FIXTURE_TESTED** with an in-memory migrated store and the seeded workforce catalogue.

> **Not wired yet.** Nothing imports this module. `app.js`, `index.js`, `roleRouting.js`, `failover.js`, `package.json` exports, the scheduler, the execution loop, the CLI and the UI are untouched. The lead must wire the call sites and decide how a failover plan is executed. Until then **no automatic failover, retry, recovery probe, checkpoint transfer or owner notification happens**. This guide does not claim otherwise.

The module performs **no** provider calls, retries, sleeps, timers, background jobs, checkpoint copies, work-item stage changes or account rotation. It returns a deterministic plan (plus at most one allowed audit row) for the caller to act on.

Tested with:

```bash
node --test packages/shall-router/test/failoverRouting.test.js
node --test packages/shall-router/test/*.test.js
```

## API

### `routeForRoleWithFailover(db, workItemId, options)`

```js
import { routeForRoleWithFailover } from './packages/shall-router/src/failoverRouting.js';
```

Options:

| Option | Meaning |
| --- | --- |
| `roleSlug` | **required** role slug, same ids as `decideForRole` |
| `failure` | `classifyRunFailure(...)` output (or equivalent classified failure). **Omitted/null ⇒ normal role route**, no failover code runs. `state: "available"` also returns the normal route. |
| `consecutiveFailures` | consecutive ambiguous failures; feeds `evaluateFailover`'s unknown-state threshold (default `0`, threshold default `3`). Also read from `failure.consecutiveFailures`/`failures`/`failureCount` when the top-level value is omitted. |
| `circuitOpen` | `true` when a persisted breaker is open for the failed provider; lets an unknown failure reach failover. |
| `policy` | `evaluateFailover` policy overrides: `allowedCostClasses`, `minQuality`/`minBenchmark`, `loadWeight`, `unknownFailureThreshold`, `cooldownMs`, `now`. Plus the orchestration-only `allowFailover: false` explicit "no fallback" switch. |
| `health` | caller-supplied live health, keyed by candidate key (`local:<identifier>` / `cli:<kind>`) or provider identity (`ollama-local` / `kimi-cli`). String state, e.g. `{ 'kimi-cli': 'available' }`. |
| `capacity` | caller-supplied `currentLoad` (0–1) keyed the same way, e.g. `{ 'cli:kimi-cli': { currentLoad: 0.2 } }`; an object may also carry `health`. |
| `benchmarks` | caller-supplied measured 0–100 quality for candidates that have no `model_scores` row (CLI subscriptions). |
| `evidence` | combined per-candidate record `{ health, currentLoad, quality, benchmarkScore, costClass }`, keyed the same way. |
| `persist` | default `true`. Writes at most one `routing_decisions` row, and only for an allowed decision value (see below). `false` is dry-run: nothing is written. |
| `mode` | role-routing mode override, as `decideForRole` (`automatic`, `balanced`, `max_quality`, `fast`, `cost`, `local_only`). |
| `now` | epoch ms. Pass it for deterministic tests. Failure paths default to `Date.now()`; omitted on the normal path (same as `decideForRole`). |
| `allowImplicitHost` | forwarded to `decideForRole` only; has no effect on failover evaluation. |

`policy.classification` is ignored: the work item's stored classification always wins. `policy.localOnly: true` can only add strictness. `policy.minQuality` can only raise the role's `min_benchmark` floor. Cost classes C–F can never be enabled.

### Return shape

The function always resolves (it does not throw for a failed provider); missing item/role and disabled roles throw exactly as `decideForRole` does. Every outcome sets `chosenRole`, `preserveWork: true`, `persisted`, `persistedId`, `persistSkipReason`, and `rationale` (non-empty, explainable strings).

#### No failure (or `failure.state === "available"`)

Returns the **unchanged** `decideForRole` result plus `chosenRole: roleSlug`, `preserveWork: true` and the persistence fields. `capacity`, `rationale`, `alternatives` and `role`/`mode`/`weights` are identical to `decideForRole`. There is **no** `failover`, `original` or `waiting` key.

#### Failure — alternative selected

```js
{
  decision: 'failover',
  capacity: { type: 'local_model', identifier, modelId, deviceId, score } // or
          // { type: 'provider_cli', kind, providerId },
  chosenRole: roleSlug,
  role: roleSlug,
  mode,
  original: { roleSlug, decision, capacity, rationale },   // pre-failure normal role plan
  failureState: 'quota_exhausted' | 'rate_limited' | 'auth_required' | ...,
  failover: { ...evaluateFailover result, applied: true },
  rationale: [...],
  alternatives: [/* remaining eligible candidates, best first */],
  preserveWork: true,
  persisted: false,         // 'failover' is NOT a routing_decisions enum value
  persistedId: null,
  persistSkipReason: '... not allowed by the routing_decisions CHECK constraint ...',
}
```

`failover` is the verbatim `evaluateFailover` result (`candidate`, `score`, `scoreParts`, `ranked`, `rejected`, `reason`, `failureState`, `unknownFailureCount`, `unknownFailureThreshold`, optional `retryAfterMs`) plus `applied`. `failover.rejected` lists every rejected candidate with explicit reasons. `alternatives` mirrors normal routing's convention: the other eligible candidates only.

#### Failure — no eligible alternative

```js
{
  decision: 'waiting',
  capacity: {},
  original, failureState, failover: { ...evaluation, applied: false },
  rationale: [...],
  alternatives: [], // or evaluated eligible alternatives when only allowFailover:false blocked them
  waiting: { reason, recovery: <nextRecoveryProbe result> },
  preserveWork: true,
  persisted: true | false, persistedId, persistSkipReason,
}
```

#### Failure — ambiguous/unknown below threshold

`evaluateFailover` returns `retry`. The plan is:

```js
{
  decision: 'retry',
  capacity: {},
  original, failureState: 'unknown',
  failover: { ...evaluation /* decision: 'retry' */, applied: false },
  rationale: [...],
  alternatives: [],
  waiting: { reason, recovery: { state: 'unknown', dueAt, ... } },
  preserveWork: true,
  persisted: false, persistedId: null, persistSkipReason: '...',
}
```

A single ambiguous error never switches capacity. The switch becomes eligible only when `consecutiveFailures >= unknownFailureThreshold` (default 3) or `circuitOpen: true`.

#### Role ceiling blocked

If the role's `max_classification` forbids the item's classification, failover is **not evaluated**; `decision: 'waiting'`, `capacity: {}`, no `failover` key, `waiting.reason` says the role may not receive the classification, and `waiting.recovery` is still a recovery probe for the original provider.

### `classifyRunFailure(provider, result)`

Thin wrapper over `classifyProviderFailure`. It passes `exitCode`, `output`, `signal` (also optional `state` and `now`) and attaches `provider` so the result can go straight to `routeForRoleWithFailover` (same-provider guard) and `nextRecoveryProbe`. A caller-supplied finite non-negative `result.retryAfterMs` is preserved. Examples:

```js
const f1 = classifyRunFailure('claude', { exitCode: 1, output: 'You have exceeded your quota' });
// { state: 'quota_exhausted', provider: 'claude', retryable: false, handoffRecommended: true, reason }

const f2 = classifyRunFailure('claude', { exitCode: 1, output: 'HTTP 429 Too Many Requests\nRetry-After: 120' });
// state 'rate_limited', retryAfterMs: 120000

const f3 = classifyRunFailure('claude', { exitCode: 1, output: 'weird wording' });
// state 'unknown', no retryAfterMs invented
```

An unknown failure never gets a guessed state or reset delay. Provider wording only matters if the shared classifier recognises it; pass `state` when the caller already has a normalised state.

### `nextRecoveryProbe(failure, { now, cooldownMs })`

Thin wrapper around `recoveryProbe`. `now` is required epoch ms; `cooldownMs` defaults to the documented **300000 ms (5 minutes)**. It returns the same value as `recoveryProbe`:

```js
{ action: 'probe', probe: true, provider, state, cooldownMs, dueAt, delayMs, reason, retryAfterMs? }
```

`dueAt = now + max(cooldownMs ?? 300000, explicit failure.retryAfterMs ?? 0)`. A longer explicit provider reset delay governs; a shorter one never shortens the cooldown. `state: 'available'` returns `action: 'none'`, `dueAt: null`. Unknown states keep `state: 'unknown'` and no invented reset. **Nothing is scheduled**: the caller must persist `dueAt`, enforce a single-probe lock, revalidate eligibility at that time, and never treat a probe as automatic take-back.

## Candidate evidence: how the pool is built

The failover candidate pool is derived from the same live data as role routing, in `buildCandidates`:

| Candidate | `provider` (identity) | `model` | Cost class default | `eligible` | Quality |
| --- | --- | --- | --- | --- | --- |
| local model (`source='ollama'`, lifecycle `qualified`/`active` from `gatherCandidates`) | its provider row `kind` (usually `ollama-local`); fallback `ollama-local` | model `identifier` | `A` (local=true) | `true` (gatherCandidates only returns qualified/active) | `displayTotal(model_scores)` or `null` |
| subscription CLI (`auth_status='authenticated'` + `unattendedEligible=true`) | provider `kind` | provider `kind` (label: the existing router records no per-CLI model) | `B` (local=false, external) | `true` only when `unattendedEligible` from existing eligibility JSON | `null` unless supplied via `benchmarks`/`evidence` |

- **Health is never inferred from the DB** (there is no provider health column): supply `health`/`evidence` from a live check. Without it, `evaluateFailover` rejects the candidate with `health is "unknown" (must be available)` and the plan is `waiting`. That is intentional fail-closed behaviour, not a bug.
- **Capacity/load** is never invented: supply `capacity`/`evidence` per candidate. Missing load is excluded from scoring and flagged `currentLoadUnknown`.
- **Cost class is caller evidence** because the current schema has no provider cost column. Defaults are A for local models and B for subscription CLIs. To model a paid-only alternative, supply `evidence: { '<kind>': { costClass: 'C' } }`; it is rejected by `$0 policy (only A/B permitted; C-F disabled)`. `policy.allowedCostClasses` can only narrow to a subset of `['A','B']`.
- **Benchmark threshold** is the role's `pref.min_benchmark` floor (max'd with `policy.minQuality`). `evaluateFailover` requires a measured number for *every* candidate, so CLI candidates need a supplied benchmark; an unknown quality is excluded, never estimated.
- **Unattended eligibility** stays derived from existing evidence. Options cannot flip `eligible` to true, nor change `local`/`locality`; local candidates are local, CLI candidates are external. A confidential/highly_confidential/restricted item, a `local_only` role pref, `mode: 'local_only'`, or `policy.localOnly: true` all force the privacy gate and reject external candidates with explicit reasons.
- **Same-provider exclusion:** when `failure.provider` is set, `evaluateFailover` rejects any candidate whose `provider` matches case-insensitively (`no account rotation or same-provider retry in failover`). Multiple provider rows of the same `kind` collapse to one candidate; they are alternative accounts of one provider and never become failover alternatives.
- **Role ceiling** is enforced before evaluation (see above).

Evidence map keys: candidate key first-class (`local:<identifier>`, `cli:<kind>`) and provider identity (`ollama-local`, `<kind>`) are both accepted; the specific candidate key wins over the provider-wide entry. Precedence across maps: `evidence` → `health` → `capacity` → `benchmarks`.

## Persistence rules (important)

`routing_decisions.decision` has `CHECK (decision IN ('route_local_model','route_provider_cli','queued_handoff','waiting'))`.

| Outcome | `decision` value | Persisted? |
| --- | --- | --- |
| No failure — normal route even when waiting | `route_local_model` / `route_provider_cli` / `queued_handoff` / `waiting` | **Yes** (default), row identical in shape to `routeForRole` (rationale prefixed `role: <slug>`) |
| Failure — waiting for capacity / ceiling / `allowFailover:false` | `waiting` | **Yes** (default): capacity `{}` and the failover rationale, alternatives |
| Failure — retry ambiguous below threshold | `retry` | **No** — not an allowed enum value; plan returned with `persisted:false` and `persistSkipReason` |
| Failure — alternative selected | `failover` | **No** — not an allowed enum value; plan returned with `persisted:false` and `persistSkipReason` |

`persist: false` disables all writes. A failover selection therefore returns `capacity`/`failover` evidence but **no** `routing_decisions` row. The DB rejects `'failover'` and `'retry'` directly with `CHECK constraint failed` (covered by tests). If the integrator wants selected failover plans audited, they must decide between mapping to a genuinely matching existing enum value (`route_local_model` / `route_provider_cli`) or extending the schema — that decision is deliberately not made in this additive layer.

When wiring, avoid double-auditing: replace the existing `routeForRole` call with this function, or call it with `persist:false` and keep your existing persistence step.

## Example (planning only — caller must still checkpoint/handoff/notify)

```js
import { routeForRoleWithFailover, classifyRunFailure } from './packages/shall-router/src/failoverRouting.js';

const failure = classifyRunFailure('claude', { exitCode: 1, output: stderr });
const plan = routeForRoleWithFailover(db, workItemId, {
  roleSlug: 'backend-engineer',
  failure,
  consecutiveFailures,
  circuitOpen,
  now,
  health: { 'ollama-local': 'available', 'kimi-cli': 'available' },
  capacity: { 'local:qwen3-coder:30b': { currentLoad: 0.2 } },
  benchmarks: { 'kimi-cli': 84 },
  policy: { cooldownMs: 5 * 60 * 1000 },
});

if (plan.decision === 'failover') {
  // caller: verify plan.capacity is still live, checkpoint current work,
  // hand off only authorized context, prevent duplicate edits, notify owner.
} else if (plan.decision === 'waiting' || plan.decision === 'retry') {
  // caller: persist plan.waiting.recovery.dueAt, wait for the original provider,
  // revalidate eligibility; no automatic take-back or account rotation.
}
```

## What the lead still has to wire

1. **Exports / entry points:** add the module to `packages/shall-router/package.json` exports (or import by path) and choose the single call site that replaces/augments `routeForRole`.
2. **Failure path:** classify actual provider run failures with `classifyRunFailure(providerIdentity, result)` in the execution loop, retrieve persisted consecutive-failure counts / circuit state (`CircuitBreaker` is in-memory only), and call `routeForRoleWithFailover`.
3. **Live evidence:** populate `health`, `capacity` (load), and `benchmarks` for candidates from real probes/telemetry before calling. This module never probes. Without them failover waits.
4. **Execution policy:** decide how a `failover` plan is applied: verify capacity is still live, checkpoint, hand off authorized context, prevent duplicate edits, notify the owner, update stage/audit. None of that exists here. `preserveWork: true` is an obligation on the caller, not proof of a checkpoint copy.
5. **Persistence for `failover`/`retry`:** resolve the enum gap if audit rows are required (map or extend schema); do not weaken the CHECK silently.
6. **Recovery scheduler:** persist `waiting.recovery.dueAt`, enforce one probe at a time, revalidate eligibility of the **original** provider at/after due time, and define original-provider take-back rules. `nextRecoveryProbe` only computes the plan.
7. **Tests / docs / UI / CLI:** add integration tests at the call site; only then may an automatic-failover claim be made.

## Explicit limitations

- This layer does **not** reuse role routing's weighted preference boosts when ranking failover alternatives. It uses `evaluateFailover`'s mandatory gates + measured-quality/load scoring; role prefs only feed `local_only`, `routing_mode`, `min_benchmark`, `max_classification`. A failover choice can therefore differ from a fresh `decideForRole` recommendation, and `original` records the pre-failure role plan.
- CLI candidates are labelled with their provider kind as `model` because existing routing does not record a per-CLI model. Treat that label as a provider identity, not a model claim.
- Provider cost class, live health, load and CLI benchmarks are caller-supplied evidence; the current DB schema has no columns for them. Nothing here verifies that evidence is truthful or current.
- `failure.provider` is required for same-provider exclusion. Passing a raw classifier result without `provider` disables that guard for that call — use `classifyRunFailure` (or add `provider` yourself).
- The provider identity for local models is their provider `kind` (typically `ollama-local`). A failure reported for one local model/provider kind excludes all local candidates of that kind; a same-provider larger-context model change is therefore not selected (consistent with `FAILOVER_POLICY.md`'s conservative guard).
- Unknown failure wording stays `unknown`; no quota/reset values are guessed. An explicit `retryAfterMs` is only preserved from the classifier or caller, never fabricated.
- No scheduler, DB failure-history table, probe lease, checkpoint transfer, owner notification, retry execution, provider call or account rotation exists in this module.
- This file was produced by a swarm worker under an isolated worktree; it is **not merged** and no app/route/CLI behaviour has changed yet.
