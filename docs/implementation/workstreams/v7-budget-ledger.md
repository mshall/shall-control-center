# V6.6 / V7 C1 — Budget ledger: scoped limits, atomic reservations, reconciliation

**Status:** BUILT · FIXTURE_TESTED — pure deterministic in-memory ledger + fake-clock tests; **no app.js, DB migration, `index.js` re-export, scheduler wiring or UI change** (Lead follow-up wiring is required).
**Branch:** `swarm/v7-budget-ledger` · **Base:** `4e47830` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** tree-5b69afa374319480 · tasks `c1-budgets-approvals`

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/budgetLedger.js` | NEW — pure deterministic budget ledger (limits, reservations, reconciliation, usage, snapshots) |
| `packages/shall-product/test/budgetLedger.test.js` | NEW — 22 fake-clock tests (all scenarios below) |
| `docs/implementation/workstreams/v7-budget-ledger.md` | This handoff |

> **Note:** `packages/shall-product/src/index.js` was not modified (read-only scope for this slice). Until the Lead adds the re-export, import directly, e.g. `import { createBudgetLedger } from '@shall/shall-product/src/budgetLedger.js'`.

---

## 2. What is implemented (C1 spending/compute/approval limits)

- **Scope hierarchy:** a limit is `{ scope, scopeId, ... }` where `scope` is one of
  `account | workspace | project | team | provider | task | overnight_session`.
  A request carries a `scope` object using keys `accountId | workspaceId | projectId | teamId | providerId | taskId | overnightSessionId`.
  Every limit whose `scopeId` matches the same key in `request.scope` applies; all applicable limits must pass.
  Missing identifiers simply mean that scope's limit does not apply; unknown scope keys are rejected. `overnight` is accepted as an alias for `overnight_session` in limit records.
- **Budget dimensions:** `dailyMinor`, `monthlyMinor` (integer minor units, ledger currency), `dailyTokens`, `monthlyTokens`, `dailyTimeMs`, `monthlyTimeMs`.
  Money limits use one ledger-wide minor-unit currency; there is **no FX conversion**. `reservedHeadroomMinor|Tokens|TimeMs` is subtracted from the corresponding limit to produce `effectiveLimit`. Optional `maxChargeMinor` caps a single reservation.
- **Windows / reset timezone:** each limit has `resetTimezone` (IANA; defaults to ledger `timezone`). Daily/monthly windows are derived from local calendar keys in that timezone (`localBudgetWindowKeys(at, tz)`), so local midnight/month-start boundaries and DST transitions are handled without fixed 24h arithmetic. Usage is attributed by its `at` timestamp; **all outstanding holds count against every current window until settled/released/quarantined**, including across a reset, so a new day cannot spend money already promised to an in-flight call.
- **Soft warnings:** `softWarnRatio` (default 0.8, ledger override or per-limit) returns `warnings[]` with `code: 'soft_limit_warning'` when `projected >= effectiveLimit * ratio` and the request is not already blocked; not a block. Warnings cover money, tokens and time; snapshots expose `warning` / `state: 'warning'`.
- **Atomic reservation:** `reserve(request)` checks every applicable limit and appends the hold in one synchronous JS turn (no `await` between check and commit). A later call always sees earlier holds. `runExclusive(async (ledger) => …)` serializes multi-step async sections on a promise chain; `check(request)` is a pure preflight and is **not** a hold. Invariants and failure behaviour are below.
- **Stop at the cap:** a request is denied (`budget_exceeded`, with `blockedBy` and `failedChecks`) when `used + outstanding + requested > effectiveLimit` for any dimension. An exact fit is allowed; at exact cap no positive amount fits, but a zero-cost request (zero amount/tokens/time) adds nothing and is allowed unless the cap is already overrun. Once overrun, even a zero-cost request is denied.
- **Reconciliation:** `reconcile(reservationId, actual, { kind, allowOverrun, at, note })` settles the hold, records `measured`/`estimated`/`included` usage (actuals; `included` must be amount 0), releases unused holding and reports `released`, `overrun`, `capBreached`, `stopDispatch`. `actual > reserved` in any dimension is **rejected without state change** unless `allowOverrun: true`; then the full actual is recorded (never clamped to the estimate), the excess is reported as `overrun`, and caps are re-evaluated.
- **Interruption recovery:** `serialize()` / `BudgetLedger.restore()` round-trip the full state (outstanding reservations included). `listOutstandingReservations({ at })` returns age and `expired`; `quarantineExpiredReservations({ at, maxAgeMs })` converts expired outstanding holds into immutable `unknown` usage entries (amount `null`, tokens/time retained from the hold) and releases them from the outstanding total. Callers reconcile with real actuals or release when nothing ran; for stale holds they must `resolveUnknown()` before further paid dispatch.
- **Unknown / uncertain cost is never zero:** a usage entry `kind: 'unknown'` must have `amountMinor: null` — a numeric amount (including 0) throws `budget/unknown-cost-not-zero`. Any unresolved unknown entry blocks **paid** reservations (reserved amount > 0) whose scope overlaps the unknown entry by at least one scope pair, with code `unresolved_unknown_cost`. `resolveUnknown()` appends a `measured`/`estimated`/`included` entry linked by `resolvesUsageId`; the original unknown entry is never modified. Snapshots report `unknownCount`, `unknownResolvedCount`, `unknownAmountMinor: null`, `complete: false` until all are resolved.
- **Variable/unbounded charges:** requests must declare `pricing: 'fixed' | 'variable' | 'unknown'`.
  `fixed` requires `estimatedMaxMinor`; `variable` and `unknown` require an explicit `ceilingMinor` (the ceiling is the reserved maximum). Missing ceiling → denied `specific_ceiling_required` (`requiresCeiling: true`) for attended **and** blocked for unattended. A variable/unknown reservation is recorded with `pricing` and its ceiling; `unknown` pricing without a ceiling is never treated as 0.
- **Unattended profiles default to zero additional paid spend:** the ledger always has an implicit `default` unattended profile with `additionalPaidLimitMinor: 0`. `setUnattendedProfile(id, { additionalPaidLimitMinor })` creates a new named profile at 0 unless a positive limit is explicitly supplied; requesting an unknown profile id also fails closed at 0. The profile cap is a lifetime cap over usage + outstanding holds tagged with that `profileId`; it is enforced only for `unattended: true` requests (`unattended_additional_paid_disabled` when the cap is 0, otherwise `unattended_paid_budget_exceeded`). Reconciliation/release naturally re-opens headroom.
- **Paid API permission:** `usesPaidApi: true` requires an explicit, scope-matching, unexpired, unrevoked billing permission created by `grantBillingPermission({ scope, expiresAt, grantedBy })`. Permissions match only where their scope fields equal the request's (a permission scoped only to an account matches providers within that account; a provider-scoped permission must name that provider). Missing/expired/revoked permissions → `paid_api_permission_required`; this applies even when the reserved amount is 0. `revokeBillingPermission(id)` is immediate. The ledger has no provider selection or fallback logic: it answers only for the exact requested provider; `allowPaidFallback` is an unknown request field (throws `budget/invalid-request`), and `BUDGET_PAID_API_FALLBACK === 'disabled'`.
- **Usage entries and categories:** append-only, deep-frozen entries with `kind` ∈ `measured | estimated | included | unknown`, `category` ∈
  `prompt | output | retry | review | media_generation | tool_fee | cloud_job | other`, integer `amountMinor`, `tokens`, `timeMs`, `at`, optional `reservationId`, `profileId`, `note`, `overrun`, `resolvesUsageId`.
  Amounts are non-negative safe integers; `included` amount is 0; `unknown` amount is `null`.
- **Scope usage snapshots:** `snapshot({ at })` returns current `totals` (by kind and by category), `outstanding`, and one entry per scope referenced by limits/usage/holds with usage totals, outstanding totals, unresolved unknown ids, per-limit `daily`/`monthly` window facts (`limit`, `headroom`, `effectiveLimit`, `used`, `outstanding`, `committed`, `remaining`, `ratio`, `warning`, `exhausted`, `overrun`) and `state` (`ok | warning | exhausted | overrun | unknown`), plus unattended `profiles` and `complete`. `recordScopeSnapshot({ at, label })` persists an immutable copy (`bgl-s-NNNNNN`) inside ledger state; later mutations do not change it.
- **Currency helpers:** `currencyMinorDigits(currency)`, `majorToMinor(major, currency, { rounding })` (exact string/BigInt decimal; `half_up` default, or `floor|ceil|reject`), `minorToMajor(minor, currency)`. Amounts in the ledger API are always integer minor units; fractional/invalid values are rejected with structured errors.

---

## 3. Public API (`packages/shall-product/src/budgetLedger.js`)

```js
import {
  BudgetLedger, BudgetLedgerError, createBudgetLedger,
  normalizeBudgetLimit, localBudgetWindowKeys, budgetStableStringify,
  currencyMinorDigits, majorToMinor, minorToMajor,
  BUDGET_LEDGER_SCHEMA, BUDGET_LEDGER_SNAPSHOT_SCHEMA, BUDGET_LEDGER_DECISION_SCHEMA,
  BUDGET_SCOPE_TYPES, BUDGET_SCOPE_ID_KEYS, BUDGET_USAGE_KINDS, BUDGET_USAGE_CATEGORIES,
  BUDGET_PRICING_MODES, BUDGET_ROUNDING_MODES, BUDGET_DEFAULT_CONFIG, BUDGET_DENIAL_CODES,
  BUDGET_DEFAULT_UNATTENDED_PROFILE_ID, BUDGET_MAX_RESERVATION_TTL_MS, BUDGET_PAID_API_FALLBACK,
} from './budgetLedger.js';

const ledger = createBudgetLedger({
  clock: () => fakeNowMs,          // injectable; default () => Date.now() when omitted
  timezone: 'UTC',                 // default reset timezone
  currency: 'USD',                 // ledger single minor-unit currency
  reservationTtlMs: 24 * 3600 * 1000, // default hold TTL (max 366 days)
  softWarnRatio: 0.8,              // default per-limit warning threshold
});
```

### 3.1 `BudgetLedger` methods

| Method | Behaviour |
|---|---|
| `setLimit(input)` | Validate/normalize + insert or replace a limit (same id must keep its `scope`/`scopeId`). Auto id `bgl-l-NNNNNN`. Returns a copy. |
| `removeLimit(id)` | Remove by id; returns `true`/`false` (false when absent). |
| `listLimits()` | Copies of normalized limits. |
| `setUnattendedProfile(id, { additionalPaidLimitMinor })` | Create/update an unattended profile. New profiles start at 0 when the limit is omitted. Returns a copy. |
| `listUnattendedProfiles()` | Copies of profiles (the implicit `default` profile always exists at 0 initially). |
| `grantBillingPermission({ id?, scope, expiresAt, grantedBy, note? })` | Explicit, scoped, expiring paid-API permission; `expiresAt` must be in the future. Auto id `bgl-p-NNNNNN`. |
| `revokeBillingPermission(id, { at? })` | Set `revokedAt` immediately; idempotent. |
| `listBillingPermissions()` | Copies including revoked/expired records. |
| `check(request)` | Pure preflight, same decision as `reserve` would give at this instant; **commits nothing**, `code: 'allowed'` when it would pass. Not a hold. |
| `reserve(request)` | Atomically reserve the requested maximum. Returns a decision (`allowed`, `code`, `reason`, `checks`, `warnings`, `blockedBy`, `failedChecks`, `reservationId`, `reservation`). Commits nothing on denial. |
| `reconcile(reservationId, actual, { kind?, allowOverrun?, at?, note? })` (alias `reconcileReservation`) | Settle an outstanding hold with actuals. Rejects overrun unless `allowOverrun: true`. |
| `releaseReservation(reservationId, { reason?, at? })` (alias `release`) | Release the whole hold without recording usage. Throws `budget/reservation-not-outstanding` if already settled/released/quarantined. |
| `listReservations({ status? })` | Copies of reservations (all or by status). |
| `listOutstandingReservations({ at? })` | Outstanding (`reserved`) reservations with added `ageMs` and `expired` (computed at `at` or clock). |
| `quarantineExpiredReservations({ at?, maxAgeMs? })` | Convert outstanding holds where `expiresAt <= at` or age ≥ `maxAgeMs` into `unknown` usage entries; returns `quarantinedCount`, `quarantined: [{ reservationId, usageId, reserved, expiresAt }]`. |
| `recordUsage(entry)` | Append one immutable usage entry; returns `{ recorded: true, entry, warnings, checks }`. Never blocked by caps (truth is recorded); validation errors throw. |
| `resolveUnknown(usageId, { kind?, amountMinor, at?, note? })` | Append a resolution entry and link it; throws for non-unknown, already resolved, invalid amount. |
| `usageEntries()` | Frozen copies of all usage entries (deep frozen; array frozen). |
| `snapshot({ at? })` | Derived scope usage/limit/profile snapshot (see §2). |
| `recordScopeSnapshot({ at?, label? })` | Persist an immutable snapshot record in state; returns `{ id, at, atIso, label, snapshot }`. |
| `listScopeSnapshots()` | Copies of stored snapshot records. |
| `exportState()` / `serialize()` | Deep cloned JSON-serializable state / canonical sorted-key JSON string. |
| `BudgetLedger.restore(serializedOrState, { clock? })` | Validate + restore a ledger (`budget/invalid-state` on malformed/tampered input). |
| `runExclusive(async (ledger) => …)` | Run callbacks one at a time on a promise chain; rejection does not break the chain. `reserve()` itself is already atomic — use this to serialize multi-step async sections. |
| Getters | `revision`, `currency`, `timezone`, `reservationTtlMs`, `stateSchema`. |

### 3.2 `reserve` / `check` request fields

| Field | Type | Meaning |
|---|---|---|
| `scope` | object, required | Subset of `{ accountId, workspaceId, projectId, teamId, providerId, taskId, overnightSessionId }`; non-empty strings; at least one key. |
| `category` | enum, default `other` | One of the seven C1 usage categories or `other`. |
| `currency` | code, default ledger currency | Must equal the ledger currency; mismatch → `currency_mismatch` (no FX). |
| `pricing` | required enum | `fixed` / `variable` / `unknown`. |
| `estimatedMaxMinor` | int ≥ 0 | Required for `fixed` (the reserved max). Optional expected value for `variable` (must be ≤ ceiling). Forbidden for `unknown`. |
| `ceilingMinor` | int ≥ 0 | Required to bound `variable`/`unknown`; reserved amount = ceiling. Forbidden for `fixed`. Missing → denial `specific_ceiling_required`. |
| `estimatedMaxTokens` | int ≥ 0, default 0 | Token maximum held against token limits. |
| `estimatedMaxTimeMs` | int ≥ 0, default 0 | Time maximum held against time limits. |
| `unattended` | boolean, default `false` | Enables the unattended profile gate. |
| `profileId` | string, optional | Unattended profile to charge; `unattended: true` with no id uses `default`. Unknown profile id fails closed at 0. |
| `usesPaidApi` | boolean, default `false` | Caller must set `true` for any paid provider API; requires a valid billing permission. |
| `billingPermissionId` | string, optional | Pin the permission record that must match (otherwise any valid matching permission is accepted). |
| `ttlMs` | int 1..366d, default `reservationTtlMs` | Hold expiry (`expiresAt = createdAt + ttlMs`). |
| `note` | string ≤ 500, optional | Free-text note copied to the reservation. |

`reserve`/`check` denial `code` values: `currency_mismatch`, `specific_ceiling_required`, `paid_api_permission_required`, `unresolved_unknown_cost`, `unattended_additional_paid_disabled`, `unattended_paid_budget_exceeded`, `per_call_cap_exceeded`, `budget_exceeded`. A decision carries `request`, `checks[]` with `{ limitId, scope, scopeId, metric, window, dimension, limit, headroom, effectiveLimit, used, outstanding, requested, projected, ok, ratio, warnRatio, warning }`, `warnings[]`, and on denial `blockedBy` (first failing check or max-charge detail) plus context fields (`failedChecks`, `unknownUsageIds`, `profileId`, `additionalPaidLimitMinor`, `profileCommittedMinor`, `requestedMinor`, `requiresCeiling`, …). On success: `reservationId` and `reservation` (including `reserved: { amountMinor, tokens, timeMs }`, `expiresAt`, `pricing`, `permissionId`, profile info).

### 3.3 Limit record fields

| Field | Meaning |
|---|---|
| `id` | Optional for `setLimit` (auto `bgl-l-NNNNNN`); required unique when restored. Existing id cannot change scope. |
| `scope`, `scopeId` | One of `BUDGET_SCOPE_TYPES` and the exact scope id matched by requests. |
| `currency` | Defaults ledger currency; must equal it. |
| `resetTimezone` | IANA timezone for this limit's windows; defaults ledger `timezone`. |
| `dailyMinor`, `monthlyMinor` | Integer minor-unit caps. |
| `dailyTokens`, `monthlyTokens` | Integer token caps. |
| `dailyTimeMs`, `monthlyTimeMs` | Integer millisecond caps. |
| `reservedHeadroomMinor`, `reservedHeadroomTokens`, `reservedHeadroomTimeMs` | Default 0; subtracted from each corresponding daily and monthly limit. Must be ≤ every configured matching limit and requires one. |
| `maxChargeMinor` | Optional per-reservation money cap (checked before aggregate limits). |
| `softWarnRatio` | (0, 1], default `softWarnRatio` (0.8). |
| `label` | Optional ≤ 200 chars. |

At least one of the six window caps is required; unknown keys throw `budget/invalid-limit`.

### 3.4 Usage entry and snapshot shapes

```js
// recordUsage entry
{
  kind: 'measured' | 'estimated' | 'included' | 'unknown',
  scope: { accountId, workspaceId?, projectId?, teamId?, providerId?, taskId?, overnightSessionId? },
  category: 'prompt' | 'output' | 'retry' | 'review' | 'media_generation' | 'tool_fee' | 'cloud_job' | 'other',
  currency: 'USD', amountMinor: 100,        // unknown => null; included => 0
  tokens: 10, timeMs: 0, at: epochMs,       // at must not be in the future; defaults clock
  reservationId?: 'bgl-r-000001', profileId?: 'night-1', note?: '…',
}
// recorded entry also has id 'bgl-u-NNNNNN' and recordedAt; entries are frozen and append-only.
```

`snapshot({ at })` returns:
`schema: 'shall.budgetLedger.snapshot.v1'`, `at`, `atIso`, `revision`, `currency`, `timezone`, `complete`,
`totals: { entryCount, amountMinor, measuredMinor, estimatedMinor, includedMinor, tokens, timeMs, unknownCount, unknownResolvedCount, unknownAmountMinor: null, complete, byKind: { measured|estimated|included|unknown: { count, amountMinor (unknown null) } }, byCategory: { …: { count, amountMinor, tokens, timeMs } } }`,
`outstanding: { count, amountMinor, tokens, timeMs }`,
`scopes: [{ scope, scopeId, usage: totalsForScope, outstanding, unknownBlocked, unknownUsageIds, limits: [{ id, scope, scopeId, currency, resetTimezone, day: 'YYYY-MM-DD', month: 'YYYY-MM', softWarnRatio, maxChargeMinor, daily: { amountMinor?, tokens?, timeMs? }, monthly: { … }, state }], state }]`,
`profiles: [{ id, additionalPaidLimitMinor, usedMinor, outstandingMinor, committedMinor, remainingMinor, exhausted }]`.

Each window fact: `{ limit, headroom, effectiveLimit, used, outstanding, committed, remaining, ratio, warning, exhausted, overrun }`.
`state` precedence: scope `overrun` > `unknown` > `exhausted` > `warning` > `ok`; limit states `overrun`/`exhausted`/`warning`/`ok`.
`remaining` can be negative on an acknowledged overrun; `ratio` is `committed / effectiveLimit` rounded to 6 decimals and is `null` when `effectiveLimit` is 0.

### 3.5 Errors

All argument/config/programming errors throw `BudgetLedgerError` with a `.code` and message prefixed with that code:
`budget/invalid-argument`, `budget/invalid-limit`, `budget/invalid-request`, `budget/invalid-usage`, `budget/invalid-reconciliation`, `budget/invalid-permission`, `budget/invalid-state`, `budget/limit-scope-mismatch`, `budget/currency-mismatch`, `budget/unknown-cost-not-zero`, `budget/unknown-reservation`, `budget/reservation-not-outstanding`, `budget/unknown-permission`, `budget/unknown-usage`, `budget/not-unknown-usage`, `budget/unknown-already-resolved`, `budget/invalid-amount`, `budget/unserializable`.
Expected business outcomes (budget/permission/ceiling denials and rejected overrun reconciliation) are **returned**, not thrown.

---

## 4. Invariants, concurrency and accounting decisions

- **Single-writer atomicity (module scope):** every `reserve()` reads current state, evaluates every applicable limit, and either appends a reservation + increments `revision` before returning, or returns `allowed: false` with state/revision unchanged. There is no `await` inside — under Node's run-to-completion a racing async caller cannot see intermediate state. Two callers from the same ledger cannot both reserve the same headroom.
- **Invariant after every successful reserve, for every applicable limit/window and dimension:**
  `used(entries in window) + outstanding(all reserved holds on scope) + requested ≤ effectiveLimit`.
  `effectiveLimit = limit − reservedHeadroom`. Only an explicitly acknowledged overrun reconciliation can make `used + outstanding > effectiveLimit`; then the snapshot reports `overrun`, `remaining` is negative, and further reservations in that scope are denied (even zero-cost) until reset/reconfigure.
- **`check()` is advisory only** — it is not a reservation. The caller must use the `reserve()` decision as the dispatch gate; a second `check()` then reserve can still race with other calls and be denied.
- **`runExclusive`** serializes async callbacks: use it around reserve → await dispatch → reconcile if you need multi-step sections ordered on one ledger. `reserve()` alone already suffices to prevent oversubscription; `runExclusive` is for callers that want a serialized critical section. The queue continues after a callback throws.
- **Outstanding across windows:** holds are not forgotten at midnight/month start; they count against the new window until settled/released/quarantined. Reconciled usage is attributed to the local window of its `at` (default reconciliation time); a hold made yesterday that settles today (default) consumes today's window; pass an explicit `at` (≥ reservation.createdAt, ≤ now) to attribute incurred time within that allowed range.
- **Overrun accounting:** `actual > reserved` by amount, tokens or time returns `{ reconciled: false, code: 'actual_exceeds_reservation', overrun: { amountMinor, tokens, timeMs } }` and changes nothing. Repeating with `allowOverrun: true` records the full actual, releases only `max(0, reserved − actual)` per dimension, stores `overrun` on the usage entry/reservation, and evaluates `capBreached` (limits and unattended profile). Measured truth is never clamped to the estimate.
- **Unknown is never zero:** unknown entries have `amountMinor: null`; snapshot amount totals are a *known subtotal* and `complete: false` flags the gap. They block new paid reservations whose scope shares at least one scope identifier with the unknown entry. Zero-cost dispatch and already-recorded truth remain possible; `resolveUnknown` appends a linked entry (counted once) rather than editing the original unknown entry.
- **Unattended default:** `additionalPaidLimitMinor` is 0 for the implicit `default` profile and for every newly created profile until `setUnattendedProfile` is given a positive value. Unknown profile ids are treated as 0. The cap covers all usage + outstanding holds tagged with that `profileId` (lifetime) and is only enforced for `unattended: true`; an attended request that supplies a `profileId` is not gated but its tagged usage/holds still count in that profile's commitment.
- **Paid API:** permission checks happen before budget checks; missing/expired/revoked/wrong-scope permissions deny. A permission is reusable until expiry/revoke (the approvals "approve once"/temporary-approval workflow is not implemented here). `usesPaidApi` is the caller's explicit declaration; the ledger never chooses or substitutes a provider and rejects an `allowPaidFallback` field.
- **Currency:** all arithmetic is integer safe numbers; state/amounts must not be fractional. No currency conversion; one currency per ledger; `majorToMinor` is exact decimal/BigInt (e.g. `majorToMinor(1.005, 'USD') === 101`; `JPY` has 0 minor digits, `KWD` 3).
- **Deterministic IDs:** `bgl-l-*` limits, `bgl-r-*` reservations, `bgl-u-*` usage entries, `bgl-s-*` snapshots, `bgl-p-*` permissions. Explicit ids never collide with later auto ids. State carries no clock; equal call/clock histories serialize identically.
- **Usage entries are immutable:** entries are deep-frozen and append-only; there is no update/delete API. `recordScopeSnapshot` stores an immutable copy; `exportState()` returns an independent deep clone (mutating it cannot affect the ledger).

---

## 5. State & wiring notes (Lead follow-up — **not done in this slice**)

- State is plain JSON-serializable: `{ schema: 'shall.budgetLedger.state.v1', revision, timezone, currency, reservationTtlMs, softWarnRatio, counters, limits[], reservations[], usage[], profiles{}, billingPermissions[], unknownResolutions{}, scopeSnapshots[] }`. `serialize()` uses canonical sorted keys; `BudgetLedger.restore()` re-validates (schema, limits, usage shapes including `unknown` amount null, reservations, permissions, counters, unknown resolution links) and deep-freezes usage entries. `restore` accepts a string or state object; only `clock` may be passed alongside.
- Suggested integration flow:

```js
const ledger = createBudgetLedger({ clock: () => Date.now(), timezone: 'Asia/Dubai' });
ledger.setLimit({ scope: 'account', scopeId: 'acct-1', dailyMinor: 5000, monthlyMinor: 50000,
  resetTimezone: 'Asia/Dubai', softWarnRatio: 0.8 });
ledger.setLimit({ scope: 'project', scopeId: 'proj-1', dailyTokens: 2_000_000, dailyTimeMs: 3_600_000 });
ledger.setUnattendedProfile('night-shift', { additionalPaidLimitMinor: 1000 }); // only after explicit owner config
ledger.grantBillingPermission({ scope: { accountId: 'acct-1', providerId: 'prov-1' }, expiresAt: expiryMs, grantedBy: 'owner' });

const decision = ledger.reserve({
  scope: { accountId: 'acct-1', workspaceId: 'ws-1', projectId: 'proj-1', providerId: 'prov-1', taskId: 'task-1', overnightSessionId: 'night-1' },
  category: 'cloud_job', pricing: 'variable', ceilingMinor: 250, // specific ceiling; never leave variable unbounded
  estimatedMaxTokens: 12_000, estimatedMaxTimeMs: 600_000,
  unattended: true, profileId: 'night-shift', usesPaidApi: true,
});
if (!decision.allowed) { /* block dispatch; persist decision.code / blockedBy / warnings */ }
else {
  try { const receipt = await dispatch(); // provider call happens elsewhere, not in this module
    ledger.reconcile(decision.reservationId, { amountMinor: receipt.costMinor, tokens: receipt.tokens, timeMs: receipt.ms });
  } catch (error) { ledger.releaseReservation(decision.reservationId, { reason: error.message }); }
}
```

- Wiring notes: create one ledger per runtime; persist via `serialize()` at safe checkpoints (there is no DB table/migration in this slice); after restart call `listOutstandingReservations()` and reconcile with real receipts where known, or release when dispatch never occurred; use `quarantineExpiredReservations()` for stale holds and resolve their unknown usage after inspecting provider state. Map existing `spending_policies.monthly_additional_budget_cents` / `spending_authorizations` only as inputs; do not bypass the existing `PolicyEngine.checkExecution` gate. Calls with `usesPaidApi: true` must be marked by the caller; default new unattended profiles must stay 0 until an explicit owner-configured `setUnattendedProfile` call. There is no provider routing, retry, or paid fallback in this module, and no app.js/scheduler change was made.
- Optional Lead follow-up: re-export the new symbols from `packages/shall-product/src/index.js` and wire the reserve/reconcile gate into the scheduler/approval authority; neither belongs to this slice.

### Limits / not in this slice

- Pure in-memory module only: **no DB migration, no persistence layer, no network/provider call, no spend, no timers, no randomness**. Persistence is the pluggable `serialize()`/`restore()` contract; a cross-process store must serialize writers (single process owner / external lock).
- No Approvals inbox UI/service, no cost-entry UI, no scheduler/app.js wiring, no provider routing or paid API fallback, no FX conversion, no per-category limit filters (categories are counted in snapshots/byCategory), no automatic refunds/credits beyond release/reconcile accounting.
- Tests are fixture tests with a fake clock; no live provider/billing integration exercised. Not yet wired, therefore not end-to-end verified.
- Zero-cost requests at an exact cap are allowed (they add no spend); when already overrun every reservation is denied.

---

## 6. Verification (Node v24.15.0, fake clock; run from the worktree)

```bash
node --test packages/shall-product/test/budgetLedger.test.js
# tests 22 · pass 22 · fail 0

npm test --workspace=@shall/shall-product
# tests 457 · pass 457 · fail 0   (full shall-product package suite; 435 baseline + 22 new)

node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js   # canonical full suite (Makefile `test`)
# tests 2046 · pass 2014 · fail 0 · skipped 32 · cancelled 0 · exit 0 (68.2s)
```

Worktree `node_modules` was linked locally from the repository root **only** to run tests; the symlink directory is git-ignored/untracked and is not committed. Note: the main checkout had advanced to `5fb4123` (w207 schedule migration `0067_v66_schedules`) while this branch is based on `4e47830`; a test run without worktree-local links resolves `@shall/shall-store` to the main checkout and five existing migration-count assertions in baseline tests (0062/0064/health) see the newer 0067 migration. With worktree-local links to this branch's own `@shall/*` packages all suites are green (the new budget ledger tests do not depend on shall-store).

### Test coverage map (22 tests)

| Requirement | Test |
|---|---|
| all seven hierarchical scopes bind; missing scope does not; deepest exhausted blocks | “scope hierarchy: account, workspace, project, team, provider, task and overnight_session all bind and the deepest exhausted scope blocks” |
| daily + monthly resets in resetTimezone; per-limit timezone; outstanding hold carries across reset | “daily and monthly hard limits reset at local midnight/month start in the configured reset timezone” |
| DST local-day boundary | “DST boundary: a local day is defined by the timezone, not a fixed 24h slice” |
| soft warnings (money) and snapshot warning→exhausted; exact-cap zero-cost carve-out | “soft warnings fire at the configured ratio but never block; snapshot marks warning then exhausted” |
| reserved headroom for money/tokens/time + validation | “reserved headroom reduces the effective cap for money, tokens and time” |
| token/time daily+monthly limits, release unused tokens/time, token overrun explicit, token warning, monthly token reset | “token and time limits cover daily/monthly windows, reconcile releases unused tokens/time, and token overrun is explicit” |
| atomic sequential/racing/serialized reservations; check is not a hold | “atomic reserve: sequential calls, racing async callers and serialized callbacks never oversubscribe; check() is not a hold” |
| release unused hold, actual>reserve rejection, acknowledged overrun + cap breach, one-shot settlement, invalid timestamps | “reconcile: release unused hold, reject actual > reserve, and record explicit overrun against the cap” |
| estimated/included reconciliation kinds | “reconcile can record estimated or included settlements” |
| full release never creates usage; double release rejected | “releaseReservation returns the whole hold and never creates usage” |
| unknown is never zero, blocks overlapping scopes, resolves append-only | “unknown usage is never zero, blocks paid reservations in overlapping scopes, and resolves by an appended entry” |
| unattended profiles default zero; named/unknown profiles fail closed; funded profile cap; reconcile reopens headroom | “default unattended profiles allow zero additional paid spend until configured; implicit profiles fail closed” |
| variable/unknown ceilings; unattended funding; ceiling is reserved amount | “variable and unknown pricing require a specific ceiling; unattended profiles still must be funded; fixed stays bounded” |
| paid API permission scope/expiry/revocation, zero-amount still gated, no fallback | “paid API requests need explicit, scoped, unexpired, unrevoked billing permission; there is no fallback” |
| per-call maxChargeMinor | “per-call maxChargeMinor caps a single reservation before touching the daily aggregate” |
| categories/kinds aggregation; immutable entries; recorded scope snapshots unaffected by later usage | “usage entries are immutable and every category/kind aggregates into scope usage snapshots” |
| serialize/restore determinism; outstanding holds after interruption; quarantine→unknown→resolve; restore after resolution | “serialize/restore: deterministic round trip, outstanding holds survive interruption, quarantined holds become unknown and resolve” |
| deterministic IDs/serialization across identical histories | “the same operation history serializes identically on two ledgers (deterministic ids, no wall clock or randomness)” |
| malformed/tampered restore rejection | “restore rejects malformed and tampered state (unknown with a numeric amount is not accepted)” |
| exact currency rounding, integer only, no FX, JPY/KWD scales | “currency: exact decimal rounding, integer minor units only, single ledger currency with no implicit FX” |
| config/request validation, structured errors, limit id binding, ID collision avoidance, default softWarnRatio | “configuration and request validation fail closed with structured BudgetLedgerError codes” |
| source purity (no fs/net/process/random/timers; only default clock fallback) | “module source stays pure: no fs/network/process/random/timer APIs; the only wall-clock read is the default clock fallback” |
