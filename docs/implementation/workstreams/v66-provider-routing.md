# V6.6 / V7 B2.3–B2.4 — Provider inventory and routing decision core

**Status:** BUILT · FIXTURE_TESTED — pure deterministic module + fake-clock unit tests; **no app.js, `index.js`, migration, scheduler, provider adapter or UI change** (Lead follow-up wiring is required).
**Branch:** `swarm/v66-provider-routing` · **Base:** `b392528` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · task `b2-provider-routing`

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/providerRouting.js` | NEW — pure provider inventory view, Auto/strict routing decision, failure + cooldown/retry/spend gates, reconciled-checkpoint handoff |
| `packages/shall-product/test/providerRouting.test.js` | NEW — 25 `node:test` tests covering all inventory states, filters, preferences, local-only, failure classes, caps, handoff and validation |
| `docs/implementation/workstreams/v66-provider-routing.md` | This handoff |

> **Note:** `packages/shall-product/src/index.js` was not modified (read-only scope for this slice). Until the Lead adds the re-export, import the module directly:
> `import { decideProviderRoute } from '@shall/shall-product/src/providerRouting.js'`.
> The module composes with existing discovery (`packages/shall-providers/src/discovery.js`), adapters and the existing `shall-router` policy vocabulary; it does not import or alter them.

---

## 2. What is implemented (B2.3 + B2.4 decisions)

### 2.1 Inventory — explicit, independent status dimensions

- `INVENTORY_STATUSES` = `installed`, `running`, `authenticated`, `compatible`, `healthy`, `offline`, `rate_limited`, `exhausted`, `unknown`. They are **nine independent booleans** in `entry.status` (flat booleans on the entry are also accepted); they are never collapsed into one opaque status.
- `inventoryStatuses(entry)` returns the active dimensions in display order. An entry with no status flags at all is `unknown: true` (never healthy by default).
- `describeInventoryEntry(entry)` returns the normalised record + `statuses[]`, carrying: `model`, `provider`, `version`, `digest`, `capabilities[]`, `tools[]`, `contextLimit`, `memoryFootprintMb`, `billingRoute`, `entitlement {status, basis, checkedAt}`, `lastCheckAt`, `failure`, `metrics`. Optional fields are explicit `null` when not measured/available.
- `buildProviderInventory(entries)` returns the frozen inventory view `{ schema, entries, statuses }` and rejects duplicate ids.
- Validation is fail-closed: a missing `locality` throws (never assumed remote/local), invalid status booleans/ranges throw, unknown `billingRoute` throws.
- Entitlement is an **observation**, not an inference. `entitlement.status` ∈ `entitled | not_entitled | unknown`; local routes default to `entitled`; every remote route with no observation is `unknown`. An API-billed candidate with `entitlement.basis === 'chat_subscription'` is rejected as `entitlement_unverified` ("a chat subscription does not grant API entitlement"). A subscription-billed CLI may legitimately use that basis.

### 2.2 Auto routing — filter order then preference ranking

`decideProviderRoute({ inventory, request, policy, runtime, now })` evaluates every candidate, then:

1. **Policy:** `policy.enabledCandidateIds` (owner checkboxes), `allowedProviders`, `blockedProviders`, `allowedBillingRoutes`.
2. **Sensitivity / local-only:** `request.sensitivity` ∈ `public | internal | confidential | highly_confidential | restricted`; the last three are local-only (same set as `shall-router`'s failover policy). `request.localOnly: true` and `policy.localOnly: true` are equally binding. A remote candidate is rejected `local_only` and can never be selected, even when local candidates are slower/pricier or temporarily unavailable → outcome `wait` (with `waitUntil`) or `blocked`.
3. **Inventory dimensions:** `not_installed`, `not_running`, `not_authenticated`, `incompatible`, `offline`, `rate_limited`, `exhausted`, `unknown`, `unhealthy` (only evaluated when installed; each is a distinct blocker code).
4. **Actual entitlement:** `not_entitled` / `entitlement_unverified` (incl. the chat-subscription/API guard above).
5. **Capabilities and tools:** `missing_capability`, `missing_tool` (missing lists included).
6. **Context:** `request.contextTokens` against `contextLimit` → `context_unknown` / `context_exceeded`.
7. **Available memory:** `request.memoryBudgetMb` against `memoryFootprintMb` → `memory_unknown` / `memory_exceeded`.
8. **Measured quality:** all five metrics must be present → otherwise `metrics_unmeasured` with the missing names; then `quality < minQuality` → `below_min_quality` (`minQuality` = request override or `policy.minQuality`).
9. **Failure state / cooldown / retry budget** (section 2.4).
10. **Budget and spend caps** (section 2.5).

Only candidates with **zero blockers** are ranked. Cost normalization uses `ceil(marginalCostPer1KMinor * estimatedTokens / 1000)` (whole minor units).

**Measured signals only.** `metrics` must supply `quality` (0–100), `successRate` (0–1), `availability` (0–1), `latencyMs` (≥0), `marginalCostPer1KMinor` (≥0). Nothing is invented: a candidate with any missing metric gets `metrics_unmeasured` and is not scored. `components` in the result show normalised quality/success/availability and relative latency/cost `1 − value/max` among the eligible set; `score = Σ weights × components` (rounded to 6 decimals).

`PREFERENCE_WEIGHTS` (each row sums to 1):

| preference | quality | success | availability | latency | cost |
|---|---:|---:|---:|---:|---:|
| `quality` | 0.55 | 0.20 | 0.15 | 0.03 | 0.07 |
| `balanced` (default) | 0.28 | 0.20 | 0.17 | 0.15 | 0.20 |
| `economy` | 0.12 | 0.13 | 0.10 | 0.15 | 0.50 |

Tie-breakers after score: lower estimated cost → lower latency → higher quality → higher success rate → lexicographic candidate id. `request.preference` overrides `policy.preference` (default `balanced`).

**Result shape** (`schema: shall.providerRouting.decision.v1`):
`{ decidedAt, mode, preference, localOnly, outcome: 'selected'|'wait'|'blocked', selected|null, reason, rejected[], blockers[], options[], waitUntil|null, eligibleCandidateIds[], strict|null, handoff|null, counts }`.
`selected` includes identity/locality/billing/metadata, `estimatedCostMinor`, `score`, `components`, `weights`, and the measured values. `reason` is a short (≤260 chars) routing explanation, e.g. `Balanced auto pick "Value/value-1": score 0.85; quality 78/100; success 90%; est. marginal cost 5 minor; latency 1200 ms.`
`rejected` contains every non-selected candidate with a `code`, all `codes`, a short `reason`, and full `blockers` (or `lower_ranked` with score/rank). `blockers` is the flat, priority-sorted list used for explanations and options.

### 2.3 Strict model selection — never silently switches

- `request.mode: 'strict'` requires `request.modelId` (missing → `ProviderRoutingError` `provider_routing/missing_explicit_model`). The id or the model string can match; optional `request.provider` narrows duplicates. Multiple matches are blocked as `strict_model_ambiguous`, no match as `strict_model_not_found` (never a substitution).
- Only the explicit candidate can be selected, even when Auto would pick another. Other candidates appear in `rejected` as `strict_model_fixed` with a clear "never substituted automatically" reason.
- If the explicit candidate is blocked/cooldown/waiting, `outcome` is `blocked` or `wait`, `selected: null`, and **no other candidate is selected**. `options` may include `switch_to_auto` (`requiresOwner: true`, never applied here) and the specific fix/wait options.
- Auto mode ignores `modelId`; explicit selection is only a strict-mode input.

### 2.4 Failure classes, cooldown, retry limits

Failure records live in `entry.failure` and/or `runtime.failures[candidateId]` (runtime record wins). `FAILURE_KINDS` = `quota_exhausted`, `subscription_expired`, `temporary_failure`, `invalid_credentials`, `rate_limited`, `offline`. Distinct blockers/options:

| observation | blocker code | retry policy | typical owner option |
|---|---|---|---|
| quota exhausted, `retryAt` in future | `quota_exhausted` (+`retryAt`, `waitable: true`) | not before reset; Auto may use another already-authorised candidate; strict stays strict | `wait`; `review_quota` (no retry before reset, no account rotation) |
| quota exhausted, reset unknown | `quota_exhausted` (`waitable: false`) | never auto-retried | `review_quota` |
| expired subscription | `subscription_expired` | not retryable by time | `renew_subscription` (`requiresOwner`) |
| invalid credentials | `invalid_credentials` | not retryable by time | `reauthenticate` |
| temporary failure / rate limit / offline | `temporary_failure` / `rate_limited` / `offline` | wait until `max(failure.at + policy.cooldownMs, explicit retryAt, failure.at + retryAfterMs)`; then retryable | `wait` with `retryAt`, or `wait_for_provider_reset` when no time observed |
| retry budget exhausted for a retryable class | `retry_limit` | blocked even after the cooldown | `reset_retry_budget` (`requiresOwner`) |

- `policy.cooldownMs` defaults to `5 * 60 * 1000`; `policy.maxRetries` defaults to `3` failed attempts. `runtime.attempts[candidateId]` counts consecutive failed attempts (`recordRoutingOutcome` increments; a success clears the failure and resets to 0).
- `outcome: 'wait'` only when every blocker on at least one candidate is time-waitable (`waitable: true` with `retryAt`); `waitUntil` is the earliest time all blockers of that candidate clear (for strict: the explicit candidate's time). Otherwise `blocked`.
- `recordRoutingOutcome(runtime, { candidateId, provider, outcome, kind, at, retryAt?, retryAfterMs?, message?, costMinor? })` is pure: returns a new frozen state with the failure, attempt count and optional measured spend updated. `createRoutingState()` returns the empty frozen state. No timers, sleeps or wall-clock reads exist.

### 2.5 Budget and spend caps

- `request.budgetLimitMinor` (or `policy.taskBudgetMinor`) caps a single task: `estimatedCostMinor > budgetLimitMinor` → `budget_exceeded`.
- `policy.spendCapMinor` caps cumulative measured spend (`runtime.spend.totalMinor`, filled by `recordRoutingOutcome.costMinor`): blocked when `spent > cap` (even for a zero-cost candidate — overrun is not hidden) or `spent + estimatedCost > cap`. At exactly the cap zero-cost candidates remain allowed.
- `policy.providerSpendCapsMinor[provider]` does the same against `runtime.spend.byProvider[provider]` (`scope: 'provider'`).
- Blocker details carry `scope`, `capMinor`, `spentMinor`, `remainingMinor`, `estimatedCostMinor`. Cap raises are only `raise_spend_cap` / `raise_task_budget` owner options (`requiresOwner: true`); the module never raises a cap or dispatches spend itself.

### 2.6 Handoff only from a reconciled checkpoint

- `validateReconciledCheckpoint(checkpoint, { now? })` requires `id`, `revision`, `baseCommit`, `reconciled === true`, a valid `reconciledAt` (not in the future when `now` is given), and no entries in `unresolvedAttempts`, `outstandingCharges` or `uncertainExternalActions`. It returns `{ reconciled, blockers[], checkpoint|null }`.
- The checkpoint summary copies goal/run/revision/base commit/changed files/accepted decisions/evidence/outstanding questions/resource ownership/next step and **strips credential-looking fields** (e.g. `apiKey`, `token`, `password`, `authorization`, `cookie`) and secret-like values; their paths are listed in `omittedFields`. `[REDACTED]` replaces redacted string values.
- `planProviderHandoff({ checkpoint, fromCandidateId, inventory, request, policy, runtime, now })`:
  - validates the checkpoint first — if unreconciled, `allowed: false`, `code: 'handoff_checkpoint_unreconciled'`, `route: null`, no destination is chosen, `options: [reconcile_checkpoint]`;
  - otherwise excludes the source candidate and runs the same Auto/strict filters, local-only rules, caps and cooldowns for the destination; an eligible destination yields `allowed: true` with `from`, `to`, `checkpoint` and `route`; no eligible destination yields `allowed: false`, `code: 'handoff_no_eligible_destination'` plus the route's blockers/options.
- In `decideProviderRoute`, `request.continueFrom = { candidateId, checkpoint }` gates a mid-task switch: if Auto chooses a different candidate, the selection is turned into `outcome: 'blocked'` with `handoff.allowed: false` unless the checkpoint is reconciled. If the chosen candidate equals `candidateId`, no handoff is reported (`handoff: null`). With a reconciled checkpoint, `selected` is returned and `handoff: { required: true, allowed: true, fromCandidateId, toCandidateId, checkpoint }`.

### 2.7 No eligible candidate — exact blockers + authorised options

- When `outcome !== 'selected'`, `blockers` lists every blocking condition with `code`, human `message` and candidate context (plus facts such as limits/retry times). `reason` summarises the primary blocker (auto) or the strict candidate's blocker. Empty inventory gives `no_candidates` with reason "the inventory is empty" and `add_provider`.
- `options[]` is built only from actual blockers and only contains entries from `OPTION_CODES`. Each is `{ code, label, requiresOwner, providers?, retryAt? }`. `wait` appears only when a real `retryAt` exists. Nothing is executed; `requiresOwner: true` means an explicit owner decision is required. No option ever suggests rotating accounts, retrying before reset, buying quota or otherwise evading subscription/quota limits; `review_quota` explicitly says never to do so. For local-only requests, options from remote candidates are suppressed (only local-relevant options + `enable_local_model`).

### 2.8 Deterministic clock and purity

- `now` (ISO-8601 string, epoch ms or `Date`) is required on `decideProviderRoute`, `planProviderHandoff` and `validateReconciledCheckpoint` when comparing times. Missing → `provider_routing/missing_clock`; invalid → `provider_routing/invalid_clock`. There is no `Date.now()` fallback, randomness, network, filesystem, database or timers.
- Inputs are never mutated; all returned values are deep-frozen; identical inputs give identical results (`JSON.stringify` equal). `decidedAt` is the ISO form of the supplied clock.
- Input errors are `ProviderRoutingError` (with `.code` and `.details`) and fail loudly: missing clock, invalid request/policy/inventory/runtime/outcome, unknown failure kind, missing explicit model, etc.

---

## 3. Public API (`packages/shall-product/src/providerRouting.js`)

```js
import {
  // schemas / constants
  PROVIDER_ROUTING_SCHEMA, PROVIDER_ROUTING_HANDOFF_SCHEMA,
  PROVIDER_ROUTING_INVENTORY_SCHEMA, PROVIDER_ROUTING_STATE_SCHEMA,
  INVENTORY_STATUSES, PREFERENCES, PREFERENCE_WEIGHTS, ROUTING_MODES, ROUTING_OUTCOMES,
  SENSITIVITY_LEVELS, LOCAL_ONLY_SENSITIVITIES, BILLING_ROUTES, ENTITLEMENT_STATUSES,
  FAILURE_KINDS, OPTION_CODES, REJECTION_CODES, DEFAULT_COOLDOWN_MS, DEFAULT_MAX_RETRIES,
  ProviderRoutingError,
  // inventory
  normalizeInventoryEntry, inventoryStatuses, describeInventoryEntry, buildProviderInventory,
  // state
  createRoutingState, recordRoutingOutcome,
  // decisions
  decideProviderRoute, validateReconciledCheckpoint, planProviderHandoff,
} from './providerRouting.js';
```

### 3.1 Input shapes

```js
// Inventory entry (all required unless marked):
{
  id: 'deepseek-v4', provider: 'DeepSeek', model: 'deepseek-v4',   // id/provider/model required
  version: '4.0.0', digest: 'sha256:…',                            // optional
  locality: 'local' | 'remote',                                    // required (or local:boolean)
  capabilities: ['coding', 'tools'], tools: ['edit', 'shell'],
  contextLimit: 128000, memoryFootprintMb: 2048,
  billingRoute: 'local' | 'subscription' | 'api' | 'unknown',
  entitlement: { status: 'entitled'|'not_entitled'|'unknown', basis: 'api_contract'|'chat_subscription'|…, checkedAt },
  lastCheckAt: '2026-12-22T09:00:00.000Z',
  status: { installed: true, running: true, authenticated: true, compatible: true,
            healthy: true, offline: false, rate_limited: false, exhausted: false, unknown: false },
  failure: { kind: 'temporary_failure', at, retryAt?, retryAfterMs?, message? } | null,
  metrics: { quality: 80, successRate: 0.9, availability: 0.98, latencyMs: 1200,
             marginalCostPer1KMinor: 5, measuredAt?, samples? },
}

// request:
{
  mode: 'auto' | 'strict',                 // default auto; strict requires modelId
  modelId: 'value-1', provider: 'Value',   // explicit selection (strict only)
  preference: 'quality' | 'balanced' | 'economy',
  sensitivity: 'internal',                 // default internal
  localOnly: false,
  requiredCapabilities: ['coding'], requiredTools: ['edit'],
  contextTokens: 8000, memoryBudgetMb: 8192, minQuality: 50,
  estimatedTokens: 1000, budgetLimitMinor: 5,
  excludeCandidateIds: [], continueFrom: { candidateId, checkpoint },
}

// policy:
{
  enabledCandidateIds: ['deepseek-v4'], allowedProviders: ['DeepSeek'],
  blockedProviders: [], allowedBillingRoutes: ['api', 'local'],
  localOnly: false, minQuality: 0, preference: 'balanced',
  cooldownMs: 300000, maxRetries: 3, taskBudgetMinor: null,
  spendCapMinor: null, providerSpendCapsMinor: { DeepSeek: 100 },
}

// runtime (from createRoutingState + recordRoutingOutcome):
{ failures: { [candidateId]: { kind, at, retryAt?, retryAfterMs?, message? } },
  attempts: { [candidateId]: n },
  spend: { totalMinor, byProvider: { [provider]: n }, byCandidate: { [candidateId]: n } } }
```

Optional metadata fields (`version`, `digest`, `contextLimit`, `memoryFootprintMb`) are `null` when not available. `authenticated: true` is also the expected value for local runtimes that need no account; `attempts` counts consecutive failed attempts. Cost is estimated as `ceil(marginalCostPer1KMinor * estimatedTokens / 1000)`.

### 3.2 Minimal flow

```js
const inventory = buildProviderInventory([/* entries from discovery */]).entries;
let state = createRoutingState();
const first = decideProviderRoute({
  inventory, request: { sensitivity: 'internal', requiredCapabilities: ['coding'], requiredTools: ['edit'],
    contextTokens: 8000, memoryBudgetMb: 8192, estimatedTokens: 2000, preference: 'balanced' },
  policy: { enabledCandidateIds: ['deepseek-v4', 'local-qwen'], spendCapMinor: 500 },
  runtime: state, now: '2026-12-22T09:00:00.000Z',
});
if (first.outcome === 'selected') {
  // dispatch happens outside this module; afterwards feed the measured result back:
  state = recordRoutingOutcome(state, { candidateId: first.selected.candidateId,
    provider: first.selected.provider, outcome: 'success', at: '2026-12-22T09:00:05.000Z',
    costMinor: first.selected.estimatedCostMinor });
  // a retryable failure:
  state = recordRoutingOutcome(state, { candidateId: first.selected.candidateId,
    provider: first.selected.provider, outcome: 'failure', kind: 'temporary_failure',
    at: '2026-12-22T09:05:00.000Z' });
}
// handoff only from a reconciled checkpoint:
const handoff = planProviderHandoff({
  checkpoint, fromCandidateId: first.selected?.candidateId ?? 'deepseek-v4',
  inventory, request: { requiredCapabilities: ['coding'] }, policy: {}, runtime: state,
  now: '2026-12-22T09:05:10.000Z',
});
```

---

## 4. Verification

| Command (in worktree) | Result |
|---|---|
| `node --test test/providerRouting.test.js` (in `packages/shall-product`) | **25 pass / 0 fail** |
| `npm test` (in `packages/shall-product`) | **501 pass / 0 fail** (includes the 25 new tests) |
| `npm test --workspaces --if-present` (repo root) | **exit 0 — 2115 tests, 2083 pass, 0 fail, 32 skipped** |

Test coverage mapped to the assignment:

- all nine inventory dimensions individually (plus unknown-by-default and full metadata/status display);
- Auto policy/capability/tool/context/memory/min-quality/budget filters and exact boundaries;
- entitlement unverified / not entitled / chat-subscription-is-not-API-entitlement guard;
- `quality` vs `balanced` vs `economy` selecting three different winners from the same measured set; deterministic tie-breaks; score/components;
- local-only sensitivity, request flag and policy flag; local-only waits for a cooling-down local candidate and never switches to an eligible remote one;
- strict model selection by model or id, blocking instead of switching, not-found/ambiguous/missing-id cases;
- quota exhaustion (wait for reset, unknown reset time, never before reset, no account-rotation/bypass options), expired subscription, invalid credentials, temporary failure, rate limiting, offline; four required classes are distinct codes;
- cooldown before/at boundary, custom Retry-After, retry limit, success clearing failures/attempts, immutability of state;
- task budget, global spend cap (at/over cap, zero-cost at exact cap and overrun), per-provider spend cap, cost ceiling rounding;
- reconciled checkpoint validation (missing time, future time, unresolved attempts/charges/actions, missing fields), credential-stripped summary, handoff exclusion of the source, no destination, local-only destination refusal, mid-task switch guard (`continueFrom`) both blocked and allowed;
- empty inventory / mixed blockers / exact blocker explanation / option allow-list; input validation errors; deterministic, frozen, non-mutating results and injected-clock-only behaviour.

---

## 5. Limits (honest boundaries) and integration notes

- **No wiring.** Nothing imports `providerRouting.js` yet; `app.js`, `packages/shall-product/src/index.js`, discovery/adapter code, scheduler, DB migration and UI are untouched. Discovery probing, checkbox persistence, test-connection execution and dispatch remain with the existing layers/a later Lead slice. This module is the pure decision core only.
- **Caller supplies verified observations.** It does not probe providers or verify credentials/entitlements; garbage-in entitlement or status will be treated as supplied. Entitlement must be an explicit observation; do not populate API `entitled` from a chat plan.
- **Ranking is relative to the eligible set.** Latency/cost components normalise against the maximum among eligible candidates, so adding/removing candidates can change scores (and the winner) without changing any measurement. `selected.score` is not comparable across different candidate sets.
- **Unmeasured is blocked, not estimated.** All five metrics are required for a candidate to be eligible. A real integration must fill them from measured evidence; there is no default/borrowed value.
- **Failure state is caller-maintained.** Runtime failures/attempts/spend are plain inputs; this module does not persist them. Callers should record outcomes with `recordRoutingOutcome` and reconcile before handoff. The runtime failure overrides the inventory-reported failure for the same candidate. When an inventory status flag (`offline`/`rate_limited`/`exhausted`) and a same-kind failure record disagree, the record is the richer source (it carries retry timing).
- **Retry-limit semantics.** `maxRetries` is the number of consecutive failed attempts allowed before `retry_limit` blocks the candidate (default 3); a success resets it. Cooldown uses the later of the policy cooldown and an explicit Retry-After/retryAt.
- **No account model.** There is no account rotation, alternate-key or subscription-sharing functionality anywhere in the module; `review_quota` only points the owner at the provider's reset/billing terms. Any paid alternative still needs its own explicit entitlement, policy allow-list inclusion, budget and (if configured) remaining spend cap.
- **Handoff validates, it does not execute.** `planProviderHandoff` checks the checkpoint and finds a destination; it does not write the handoff record, invalidate previous write authority or serialize the module's decision. A caller must also ensure the previous worker's write authority is revoked (existing Auto Team handoff code covers that separately). Checkpoint secret stripping is key/value-pattern based, not a general DLP scanner.
- **No cost/pricing engine.** Marginal cost is the caller's measured minor-unit figure per 1K tokens; no FX conversion, subscription amortisation or provider price table is included.
- **No update/install flow.** B2.2 (update checks, download size, checksum, rollback) is outside this slice; only inventory display fields and options wording touch it.
- **Lead follow-up:** add a re-export in `packages/shall-product/src/index.js` if desired, and wire the decision function into app/server routing after review. No existing file was modified here, so there is no merge conflict surface with w211/w212/w213 (hardware/context/backup slices).
