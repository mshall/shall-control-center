# V7.1 P0-04 — unified spending authority (pure core)

**Status:** BUILT · FIXTURE_TESTED — deterministic pure core only; **not wired** into `app.js`, the scheduler, Night Shift, retries, UI, migrations, HTTP routes or a provider adapter. P0-04 is **not closed end-to-end** until those execution paths call this authority and stop using their separate budget counters.
**Branch:** `swarm/v7-p004-spending-authority` · **Base:** `effea2daa488637f7c7bea5169b0669c8a75f2e7`
**Worktree:** `.worktrees/worker-271-spending-authority`
**Timeline:** tree `tree-5b69afa374319480` · task `v71-p0-04`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64

**Directive read:** `Shall_V7.1_to_V8.0_Consolidated_DeepSeek_Prompt.md` P0-04 and P0-08; `V7_1_TO_V8_REQUIREMENTS_REGISTER.md`; existing `packages/shall-product/src/budgetLedger.js`, `nightShift.js`, `schedules.js`; `docs/implementation/workstreams/v7-budget-ledger.md`, `v7-nightshift-execution.md`.

## 1. Scope files (all NEW; no existing file changed)

| File | Change |
|---|---|
| `packages/shall-product/src/spendingAuthority.js` | **NEW** — `SpendingAuthority` composition over the tested `BudgetLedger` core: hierarchical budgets, operation/idempotency/attempt context, subscriptions and explicit paid fallback, unpriced usage, interrupted/unknown recovery, receipts, enriched deterministic snapshots and serialization |
| `packages/shall-product/test/spendingAuthority.test.js` | **NEW** — 23 deterministic fake-clock tests (all scenarios below) |
| `docs/implementation/workstreams/v7-p004-spending-authority.md` | This handoff (NEW) |

No `index.js` re-export, no migration, no `app.js`/`nightShift.js`/`schedules.js`/`nightShiftExecutor.js` edit, no dependency or lockfile change, no server or port left running. Direct import until the Lead wires/exports it:

```js
import {
  SpendingAuthority,
  createSpendingAuthority,
} from '@shall/shall-product/src/spendingAuthority.js';
```

**Relationship to existing code:** the module imports and composes `BudgetLedger`, `normalizeBudgetLimit`, `budgetStableStringify`, exact money helpers and `localBudgetWindowKeys` from `./budgetLedger.js`. It does not change that core. Night Shift's session budget (`nightShift.js`) and schedule retry counts are still separate; runtime integration must retire/bypass those parallel spend paths rather than run two authorities.

## 2. What this core guarantees

### 2.1 Hierarchy (account → workspace → project → team → provider → task → overnight_session)

- A budget node's `path` is a **strict contiguous prefix** starting at `accountId`; no gaps or unknown levels. `SPENDING_SCOPE_KEYS` is exactly `accountId, workspaceId, projectId, teamId, providerId, taskId, overnightSessionId`; `SPENDING_SCOPE_TYPES` is the matching singular list.
- Each node's **effective** cap per metric is derived from its direct value and its nearest configured ancestor:
  `effective = min(direct, parentEffective) − nodeHeadroom`.
  A child request above the parent is **clamped**; it never expands the parent. `requested`, `effective`, `parentId`, `clampedMetrics` and `clamped` are exposed by `listBudgets()` and `snapshot().budgets`.
- Lowering a parent immediately recomputes every affected descendant and updates the embedded ledger limits. Adding an intermediate node also narrows existing descendants.
- The same scope identifier may not be reused under a different parent chain (`spending/scope-id-conflict` at configuration, `spending/scope-hierarchy-mismatch` at request time). This is required because the underlying ledger matches a limit by `(scopeType, scopeId)`; fail closed instead of letting a limit cross-apply.
- **Integration contract:** every call must pass its full contiguous scope prefix from `accountId` down to the level it operates at. Passing only `accountId` is an account-level call and does not magically apply deeper workspace/project budgets. Do not omit an identifier that is known at the call site.
- `maxChargeMinor` is also inherited/narrowed (`min` along the ancestor chain). `reservedHeadroomMinor|Tokens|TimeMs` is subtracted from the node's effective money/token/time caps; headroom requires a matching configured cap at the node (the underlying `normalizeBudgetLimit` rule), and headroom above the inherited effective cap is rejected.
- No FX: one authority currency for every budget, request, receipt and usage entry. A different request currency returns `currency_mismatch`; a different budget/subscription currency throws.

### 2.2 Limits, timezone, warnings and money formatting

- Windows: `dailyMinor`, `monthlyMinor`, `dailyTokens`, `monthlyTokens`, `dailyTimeMs`, `monthlyTimeMs`; optional `reservedHeadroomMinor`, `reservedHeadroomTokens`, `reservedHeadroomTimeMs`, `maxChargeMinor`, `softWarnRatio`, `resetTimezone`, `label`.
- Daily/monthly keys are computed from the node's IANA `resetTimezone` by the existing timezone-aware calendar logic (not UTC, not fixed 24-hour arithmetic). Defaults: authority `timezone` (UTC), `currency` (USD), `reservationTtlMs` = 24h, `softWarnRatio` = 0.8.
- Daily/monthly **hard caps** deny with `budget_exceeded` / `per_call_cap_exceeded`; exact fit is allowed and at exact cap no positive amount fits. Soft warnings (`soft_limit_warning`) appear in decisions and snapshots but do not block. All applicable node limits are checked by the embedded ledger; effective caps are also copied into each node's ledger limit so the hierarchy is the authoritative value there too.
- Money arithmetic is integer minor units. Re-exported exact helpers: `majorToMinor(major, currency, { rounding? })`, `minorToMajor(minor, currency)`, `currencyMinorDigits(currency)`, `budgetStableStringify(value)`, `localBudgetWindowKeys(at, timezone)`. Display helpers:
  - `formatSpendingAmount(minor, currency, { locale? })` — Intl display, e.g. `$1,234.56`, JPY `¥1,234`, KWD `KWD 1.234` (use exact helpers for arithmetic).
  - `formatSpendingUsageAmount(kind, amountMinor, currency)` — returns `'Unpriced'` for `kind: 'unpriced'`, `'Unknown'` for `kind: 'unknown'` (never `$0.00`), otherwise the formatted number.

### 2.3 Atomic reservation, call identity and idempotency

`reserve(request)` is synchronous: it validates, evaluates every applicable effective limit and appends the hold plus call context in one JS turn. Two simultaneously scheduled calls competing for the last allocation cannot both pass; the loser is denied with `budget_exceeded` and changes nothing. `runExclusive(async (authority) => …)` orders multi-step async sections via the embedded ledger. `check(request)` is only a preflight (`preflight: true`, `shouldDispatch: false`) and never holds money.

Request shape:

```js
authority.reserve({
  scope: { accountId, workspaceId?, projectId?, teamId?, providerId?, taskId?, overnightSessionId? }, // contiguous prefix
  call: { operationId, idempotencyKey?, attempt?, channel? },
  category: 'prompt' | 'output' | 'retry' | 'review' | 'media_generation' | 'tool_fee' | 'cloud_job' | 'other',
  currency: 'USD',                       // default authority currency; mismatch is denied, never converted
  pricing: 'fixed' | 'variable' | 'unpriced', // default 'unpriced'; legacy alias 'unknown' normalizes to 'unpriced'
  estimatedMaxMinor: 100,                // fixed: required maximum; variable/unpriced: optional expected value ≤ ceiling
  ceilingMinor: 250,                     // variable/unpriced explicit maximum
  estimatedMaxTokens: 1200,              // default 0
  estimatedMaxTimeMs: 60_000,            // default 0
  unattended: false,
  profileId: 'night-shift',              // default profile for unattended calls is 'default' (zero spend)
  usesPaidApi: true,                     // required for a paid call; needs a valid scoped billing permission
  billingPermissionId: 'bgl-p-…',         // optional pin; otherwise any valid matching permission
  subscriptionId: 'sub-…',               // optional; active included plan is evaluated first
  fallback: { allowPaid: true },          // explicit only; see subscriptions below
  ttlMs: 86_400_000,                     // optional 1..366d
  note: 'optional text',
});
```

- `call.operationId` is required; `call.attempt` is an integer ≥ 1 (default 1); `call.channel` defaults to `'other'` and is one of `scheduler | night_shift | model | media | tool | plugin | review | retry | manual | other`. Categories above are the existing ledger categories, so retries (`retry`), reviews (`review`), media generation (`media_generation`), tool fees (`tool_fee`) and plugin-origin calls (`channel: 'plugin'`, e.g. category `tool_fee`) all consume the same caps.
- Default `idempotencyKey` is `${operationId}#attempt:${attempt}`. Identity is matched by **both** `(operationId, attempt)` and `(idempotencyKey, attempt)`.
- A repeated identical reserve (same identity and normalized request fingerprint) returns the original reservation with `duplicate: true`, `idempotentReplay: true`, `shouldDispatch: false`, and the original receipt if already settled; it adds no hold. Callers must not dispatch when `shouldDispatch` is false.
- Reusing an identity/fingerprint with a different payload returns `idempotency_conflict` and changes nothing. A genuine retry must use the next `attempt` (and/or a new operation identity); the new attempt is separately reserved, budgeted and receipted. This is what makes retry spend visible instead of free.
- `reserve`/`check` decisions carry `schema: 'shall.spendingAuthority.decision.v1'`, `at/atIso`, `allowed`, `code`, `reason`, `duplicate`, `shouldDispatch`, operation/idempotency/attempt/channel/category/scope/currency, `pricing`, `ledgerPricing`, `request`, `billing`, `attemptedBilling`, `fallbackUsed`, `subscriptionId`, `subscriptionStatus`, `reservationId`, `reservation`, ledger `checks`, `warnings`, `blockedBy`, `failedChecks`, and context fields on denial. On an allowed call `billing` is `'paid'` or `'subscription'`; included subscription holds use the ledger's zero-cash reservation and report `subscriptionHoldMinor`.

### 2.4 Subscriptions and paid fallback (no silent charge)

`setSubscription({ id?, scope, status?, expiresAt?, includedAllowanceMinor?, currency?, label? })`; `listSubscriptions({ at? })`. `status` is the declared lifecycle state (`active | expired | exceeded | unknown`, default `active`). Effective status is computed at the call time: a non-active declared status wins; an active plan is `expired` when `now >= expiresAt`; an active plan with a finite `includedAllowanceMinor` becomes `exceeded` once committed included value (settled included consumption + outstanding included holds + conservatively quarantined holds) reaches the allowance.

- A request with `subscriptionId` is evaluated **first** as included usage. An active plan reserves `amountMinor: 0` in the paid budget ledger (tokens/time still reserve normally), holds the bounded value against the subscription allowance when the allowance is finite, and must settle with `kind: 'included'`. `amountMinor` is 0, `billing: 'subscription'`, `pricing` remains the caller's costing basis for value/ceiling purposes.
- With a finite allowance, a bounded value is required (`estimatedMaxMinor` for `fixed`, `ceilingMinor` for `variable`/`unpriced`); an unbounded request is denied with `specific_ceiling_required` for the subscription path. With an unlimited active plan no value bound is required.
- On `reconcile(..., { kind: 'included', includedValueMinor? })`, `includedValueMinor` is the actual included value consumed. If omitted it defaults conservatively to the held bound; passing a lower actual releases the unused subscription allowance. If committed value exceeds the allowance the result carries `subscriptionExceeded: true` and the snapshot shows `exceeded`.
- Missing/expired/exceeded/unknown subscriptions fail closed with `subscription_expired`, `subscription_exceeded`, `subscription_unknown`, or `subscription_scope_mismatch` and `requiresExplicitPaidFallback: true`. **There is no automatic paid fallback.**
- Paid fallback is allowed only when the call explicitly sets **both** `fallback.allowPaid: true` and `usesPaidApi: true`, then the normal paid path still needs a valid scoped/unexpired/unrevoked billing permission, a bounded price/ceiling and passing limits. Without `usesPaidApi: true` it is denied `paid_api_permission_required` (`requiresExplicitPaidConsent: true`). An `allowPaidFallback` request field is rejected as unknown; `SPENDING_PAID_FALLBACK === 'disabled'`. There is no provider selection or provider fallback logic in this core.
- Unknown/unpriced usage in an overlapping scope blocks further active subscription usage (`unresolved_unknown_cost`) as well as paid dispatch.

### 2.5 Pricing gates and the five usage labels

- **fixed**: bounded `estimatedMaxMinor` required on a paid path; `ceilingMinor` forbidden. **variable**: explicit `ceilingMinor` required; optional `estimatedMaxMinor` must be ≤ ceiling. **unpriced**: on a paid path an explicit `ceilingMinor` is mandatory; missing it returns `unpriced_charge_blocked` with `requiresCeiling: true`. `estimatedMaxMinor` is optional for unpriced (used only as an expected value) and must be ≤ ceiling. Missing/omitted `pricing` normalizes to `unpriced`.
- The embedded ledger reserves `estimatedMaxMinor` for fixed and `ceilingMinor` otherwise, enforcing daily/monthly money, token, time, headroom, per-call caps and `maxChargeMinor`.
- `reconcile(reservationId, actual, options)` accepts:
  - `actual.kind`: `measured | estimated | included | unpriced` (default `measured`).
  - `measured/estimated`: integer `amountMinor`; `included`: `amountMinor` must be 0/omitted; `unpriced`: `amountMinor` must be omitted/null. `tokens`, `timeMs` are non-negative integers; `includedValueMinor` is only valid for `kind: 'included'`.
  - `options`: `{ allowOverrun?, at?, note?, receipt? }`. `receipt` is optional external metadata (`provider`, `providerReceiptId`, `providerRequestId`, `model`, `accountAlias`, `note`).
- An actual above the reserved maximum returns `{ reconciled: false, code: 'actual_exceeds_reservation' }` and changes nothing unless `options.allowOverrun === true`; then the **full** actual is recorded (never clamped) with `overrun` and `capBreached`/`stopDispatch`.
- `unpriced` reconciliation releases the hold and appends a ledger `unknown` usage entry with `amountMinor: null`; the authority labels it **`unpriced`**, not `unknown` and never zero. Its tokens/time default to the reserved values when omitted.
- `unknown` usage is created by `markInterrupted` / `quarantineExpired` for an unresolved paid outcome; its `amountMinor` is `null`. Any unresolved unknown/unpriced entry whose scope overlaps a paid reservation blocks it with `unresolved_unknown_cost` and lists `unknownUsageIds`.
- Snapshots expose `totals.byLabel` and `totals.byKind` for `measured`, `estimated`, `included`, `unpriced`, `unknown`; `byKind.unpriced.amountMinor` / `unknown.amountMinor` are `null`, `unknownAmountMinor`/`unpricedAmountMinor` are `null`, `unpricedCount`, `unknownCount` (effective unknown only), `unresolvedCount`, `complete: false` while anything is unresolved. `totals.amountMinor` is a **known subtotal**, not a statement that unknown spend is zero. `totals.byCategory` uses effective entries (unresolved unknown count/tokens/time without a guessed amount; resolved originals' tokens/time are preserved while their linked resolution supplies count/amount).

### 2.6 Reconciliation, interruptions, unknown recovery and receipts

- `reconcile(reservationId, actual, options)` (alias `reconcileReservation`) settles a hold and releases unused reservation per dimension. A byte-identical replay returns `duplicate: true`, `code: 'already_reconciled'` and the same receipt; a different settlement for an already-settled reservation fails `spending/already-reconciled`. `at` must be between the reservation creation and now.
- `releaseReservation(reservationId, { reason?, at? })` (alias `release`) releases the full hold with no usage.
- `markInterrupted(reservationId, { at?, reason?, note? })` explicitly records a lost/interrupted attempt: it releases the hold, appends immutable `unknown` usage (`amountMinor: null`, tokens/time from the hold) and returns `marked: true`, `code: 'interrupted_recorded'`, `receipt` with `settlement: 'interrupted'`, `complete: false`, `amountDisplay: 'Unknown'`. Repeating is idempotent and returns the same receipt. The caller should prefer reconcile when actuals are known; otherwise resolve the unknown after checking provider state.
- `quarantineExpired({ at?, maxAgeMs? })` delegates to the ledger: every expired outstanding reservation becomes `unknown` usage with `amountMinor: null`, and this authority adds operation context and a receipt per item (`settlement: 'quarantine'`). **Quarantine is explicit** — `reserve` does not auto-quarantine expired holds; adapters should run this at tick/recovery time. Outstanding reservations expose `expired`/`ageMs` in `snapshot().outstandingCalls`.
- `resolveUnknown(usageId, { kind?: 'measured'|'estimated'|'included', amountMinor?, at?, note?, receipt? })` appends a linked resolution entry (original unknown entry is never modified) and returns a receipt (`settlement: 'unknown_resolution'`). `included` must be amount 0. The ledger contract does not accept revised token/time on resolution, so the original unknown entry's tokens/time remain the conservative charge; only the monetary truth is resolved. After resolution `complete` returns true when no other unknown/unpriced entry remains.
- A **receipt** (`schema: 'shall.spendingAuthority.receipt.v1'`, deterministic `bsa-rc-NNNNNN` or injected) records: `id`, `settlement` (`reconcile | unpriced | interrupted | quarantine | unknown_resolution`), `reservationId`, `usageId`, `resolvedUsageId`, `operationId`, `idempotencyKey`, `attempt`, `channel`, `category`, `scope`, `currency`, `billing`, `fallbackUsed`, `subscriptionId`, `subscriptionStatusAtReserve`, `pricing`, `kind`, `amountMinor` (null for unpriced/unknown), `amountDisplay`, `tokens`, `timeMs`, `complete`, `reserved`, `released`, `overrun`, `overrunApproved`, `capBreached`, `stopDispatch`, `external`, `reason`, `warnings`, `settledAt/settledAtIso`, `usageAt/usageAtIso`, `subscriptionExceeded`. `listReceipts({ reservationId?, operationId? })` (alias `receipts()`) returns copies.

### 2.7 Unattended and paid-API gates (delegated to BudgetLedger)

- `setUnattendedProfile(id, { additionalPaidLimitMinor? })`; `listUnattendedProfiles()`. The implicit `default` profile and every newly created profile start at **0** additional paid spend; unattended calls are denied `unattended_additional_paid_disabled` until an explicit positive limit is set. `unattended_paid_budget_exceeded` applies over the profile cap; reconcile releases unused headroom. Included subscription calls reserve amount 0, so they don't create paid headroom concern.
- `grantBillingPermission({ id?, scope, expiresAt, grantedBy, note? })`, `revokeBillingPermission(id, { at? })`, `listBillingPermissions()`. Paid `usesPaidApi: true` calls require an explicit, scope-covering, unexpired, unrevoked permission; scope is the same strict hierarchy prefix. `expiresAt` is exclusive at the boundary. `usesPaidApi` is the caller's declaration — this core cannot stop code that calls a provider outside the authority, so integration must audit every call site.

### 2.8 Snapshot

`snapshot({ at? })` returns the embedded ledger snapshot fields (`at`, `atIso`, `currency`, `timezone`, `complete`, `totals`, `outstanding`, `scopes`, `profiles`) with `schema: 'shall.spendingAuthority.snapshot.v1'`, authority `revision`, `ledgerRevision`, plus:

- `budgets`: every node with `id`, strict `path`, `depth`, `parentId`, `ledgerLimitId`, `requested` caps, derived `effective` caps, `effectiveMaxChargeMinor`, `requestedMaxChargeMinor`, `clampedMetrics`, `clamped`, `resetTimezone`, `softWarnRatio`, `label`, and `windows` (ledger `day`, `month`, `daily`, `monthly`, `state` facts).
- `subscriptions`: effective status, declared status, expiry (raw + ISO), included allowance, used/outstanding/committed/remaining, exhausted.
- `unresolvedCosts`: each unresolved unknown/unpriced entry with usageId, label, `amountMinor: null`, display, scope, category, tokens/time, reservation and operation context.
- `outstandingCalls`: each reserved call's operation/idempotency/attempt/channel/category, billing/subscription context, reserved amounts, subscription hold, createdAt/expiresAt/ageMs/expired.
- `operations`: callCount, receiptCount, outstandingCount, unresolvedCount.

### 2.9 Determinism, injected dependencies and persistence

- The constructor **requires** an injected `clock = () => epochMs`; there is no wall-clock fallback in this module. Optional `idFactory(kind, sequence)` returns public ids for `budget`, `subscription`, `receipt` (defaults `bsa-b-000001`, `bsa-sub-000001`, `bsa-rc-000001`); the embedded ledger keeps its deterministic internal ids. No fs, network, timers, `Date.now`, `Math.random`, process APIs or mutations of caller input are used.
- `serialize()` is canonical sorted-key JSON of `exportState()`, which embeds `{ schema: 'shall.spendingAuthority.state.v1', revision, currency, timezone, reservationTtlMs, softWarnRatio, counters, budgets, subscriptions, calls, receipts, ledger }`.
- `SpendingAuthority.restore(serializedOrState, { clock, idFactory? })` revalidates the authority schema, budget hierarchy/derived effective caps against the embedded ledger limits, subscriptions, receipts, call/idempotency uniqueness and every call's reservation/usage/receipt references. Tampered/malformed state throws `SpendingAuthorityError` with `spending/invalid-state`; tampered embedded ledger states are wrapped the same way. Restore preserves outstanding calls, idempotency, receipts and counters; callers must supply the same clock semantics (and the same idFactory semantics if custom ids are to continue). State stores no functions.
- **Concurrency boundary:** there is no cross-process lock. A durable adapter must serialize writers (single process owner or transaction lock) around reserve/reconcile and persist via `serialize()` at safe checkpoints. Keep `BudgetLedger`'s single-writer rule.

## 3. Public exports

```js
import {
  SpendingAuthority, SpendingAuthorityError, createSpendingAuthority,
  formatSpendingAmount, formatSpendingUsageAmount,
  majorToMinor, minorToMajor, currencyMinorDigits, budgetStableStringify, localBudgetWindowKeys,
  BUDGET_DEFAULT_UNATTENDED_PROFILE_ID, BUDGET_SCOPE_ID_KEYS, BUDGET_USAGE_CATEGORIES,
  SPENDING_AUTHORITY_SCHEMA, SPENDING_SNAPSHOT_SCHEMA, SPENDING_DECISION_SCHEMA, SPENDING_RECEIPT_SCHEMA,
  SPENDING_SCOPE_TYPES, SPENDING_SCOPE_KEYS, SPENDING_CATEGORIES, SPENDING_CALL_CHANNELS,
  SPENDING_PRICING_MODES, SPENDING_USAGE_KINDS, SPENDING_SUBSCRIPTION_STATUSES, SPENDING_BILLING_MODES,
  SPENDING_DEFAULT_POLICY, SPENDING_PAID_FALLBACK, SPENDING_DENIAL_CODES,
} from './spendingAuthority.js';
```

Constructor: `new SpendingAuthority({ clock, currency?, timezone?, reservationTtlMs?, softWarnRatio?, idFactory? })` or `createSpendingAuthority(options)`. Getters: `revision`, `currency`, `timezone`, `reservationTtlMs`, `softWarnRatio`, `stateSchema`.

`SpendingAuthority` methods:

| Method | Behaviour |
|---|---|
| `setBudget(input)` / `listBudgets()` | Upsert by path (or existing `id`; an existing id cannot change path), compute effective hierarchy, sync effective ledger limits; list includes requested/effective/clamped metadata |
| `setSubscription(input)` / `listSubscriptions({ at? })` | Upsert a subscription by id (existing id cannot change scope); list effective status and included accounting |
| `setUnattendedProfile(id, options?)` / `listUnattendedProfiles()` | Delegate to the ledger; new profiles start at 0 additional paid spend |
| `grantBillingPermission(input)` / `revokeBillingPermission(id, { at? })` / `listBillingPermissions()` | Explicit, scoped, expiring paid-API permission; scope validated as a hierarchy prefix |
| `check(request)` | Pure preflight, never holds; same policy/idempotency view as reserve |
| `reserve(request)` | Atomic hold + call context + idempotency; returns decision (`allowed`, `code`, `reservationId`, `reservation`, …) |
| `reconcile(reservationId, actual, options?)` / `reconcileReservation(...)` | Settle measured/estimated/included/unpriced actuals; release unused; explicit overrun only |
| `releaseReservation(reservationId, options?)` / `release(...)` | Release full hold with no usage |
| `markInterrupted(reservationId, options?)` | Convert an outstanding call to `unknown` (amount null) and return an `interrupted` receipt; idempotent |
| `quarantineExpired(options?)` | Convert expired outstanding holds to `unknown` usage + receipts; caller-driven, idempotent per hold |
| `resolveUnknown(usageId, resolution?)` | Append linked measured/estimated/included truth for an unknown/unpriced entry; return receipt/context |
| `listReceipts(filter?)` / `receipts()` | Receipt copies (`filter.reservationId`, `filter.operationId` accepted) |
| `usageEntries()` | Ledger usage entries + `label` (measured/estimated/included/unpriced/unknown), `amountDisplay`, `resolved`, operation context |
| `snapshot({ at? })` | Enriched deterministic snapshot (see §2.8) |
| `exportState()` / `serialize()` | Deep-copy state / canonical JSON including embedded ledger |
| `runExclusive(callback)` | Serialize an async critical section; callback receives this authority |
| `formatAmount(minor, options?)` | `formatSpendingAmount` with the authority currency |
| `static restore(serialized, { clock, idFactory? })` | Validate and restore |

### 3.1 Denials and errors

Returned denial `code` values (no state change; `allowed: false`): `budget_exceeded`, `per_call_cap_exceeded`, `currency_mismatch`, `specific_ceiling_required`, `unpriced_charge_blocked`, `paid_api_permission_required`, `unresolved_unknown_cost`, `unattended_additional_paid_disabled`, `unattended_paid_budget_exceeded`, `subscription_expired`, `subscription_exceeded`, `subscription_unknown`, `subscription_scope_mismatch`, `idempotency_conflict`. Ledger reconciliation may also return `actual_exceeds_reservation` without a receipt or state change; `already_reconciled` is the idempotent settlement replay. `SPENDING_DENIAL_CODES` exposes the authority's named codes.

`SpendingAuthorityError` (with `.code` and `.details`) is thrown for malformed/unknown request fields, invalid scope paths/gaps, budget/headroom violations, invalid hierarchy reuse, invalid subscription/actual/options/receipt metadata, restore tampering and invalid idFactory results. It prefixes codes with `spending/…` (notably `spending/invalid-budget`, `spending/invalid-request`, `spending/invalid-scope`, `spending/invalid-subscription`, `spending/invalid-reconciliation`, `spending/invalid-state`, `spending/scope-id-conflict`, `spending/scope-hierarchy-mismatch`). Invalid low-level limit/ledger inputs can still surface the underlying `BudgetLedgerError` (e.g. `budget/invalid-limit`, `budget/currency-mismatch`); callers should handle both structured error classes.

## 4. Tests and verification

Commands (from the worktree):

```bash
node --test packages/shall-product/test/spendingAuthority.test.js
# tests 23 · pass 23 · fail 0 · skipped 0 (fake clock, Node v24.15.0)

npm test --workspace=@shall/shall-product
# tests 699 · pass 699 · fail 0 · skipped 0
# 676 existing package tests + 23 new

npm test
# all 26 workspace test summaries aggregated: tests 2543 · pass 2499 · fail 0 · skipped 44 · cancelled 0 · todo 0 (exit 0)
```

### Coverage map (23 tests)

| Requirement | Test (abridged title) |
|---|---|
| Hierarchy narrowing at all seven levels, clamping, parent chain, snapshot effective values | `hierarchy: account → workspace → project → team → provider → task → overnight_session …` |
| Parent update immediately narrows descendants | `hierarchy: lowering a parent immediately narrows every descendant effective cap` |
| Path gaps/unknown levels/conflicting identifier reuse and request mismatch fail closed | `hierarchy paths reject gaps, unknown levels and reuse of an id under another parent` |
| Concurrent final allocation, no over-reservation, serialized critical section | `concurrent final allocation: two simultaneous requests cannot both reserve the last headroom` |
| Daily + monthly reset at local midnight/month start; local day at DST boundary (23-hour day) | `daily and monthly caps reset on the configured local calendar …`; `timezone boundary during DST …` |
| Soft warnings at 80% and hard cap blocking | `soft warnings fire at the configured ratio and never block …` |
| Money/token/time limits, reserved headroom, releasing unused hold | `token/time limits and reserved headroom narrow all three dimensions …` |
| Currency mismatch denied, exact decimal conversions, JPY/KWD/USD display | `currency must match exactly …` |
| Active, expired, exceeded, unknown and missing subscriptions; included usage distinct from paid | `active, expired, exceeded and unknown subscriptions …` |
| Explicit paid fallback requires allowPaid + usesPaidApi + permission + ceiling | `paid fallback from an unavailable subscription needs explicit allowPaid + usesPaidApi + permission + bounded price` |
| Subscription allowance overrun requires the same consent and blocks unpriced spend | `a subscription allowance that would be exceeded requires the same explicit paid fallback consent …` |
| Unpriced paid blocked without bounded ceiling; unknown alias can't bypass; `allowPaidFallback` rejected | `unpriced paid usage is blocked without an explicit bounded ceiling …` |
| Unpriced reconciliation is null (never zero), blocks paid dispatch, idempotent replay, append-only resolve | `unpriced reconciliation records amountMinor null (never zero) …` |
| Interrupted call → unknown; blocks paid; idempotent interruption; resolve appends truth | `interrupted outstanding calls become unknown (never zero) …` |
| Expired hold quarantine → unknown → resolve; second quarantine no-op | `expired outstanding holds can be quarantined into unknown usage …` |
| Duplicate reserve idempotent, payload conflict, retry attempt counts | `duplicate reserve is idempotent; changed payload conflicts; a retry with a new attempt counts separately` |
| Categories + channels all count (retry/review/media/tool/plugin) | `category and channel attribution counts retries, reviews, media, tool fees and plugins …` |
| Measured/estimated/included/unpriced/unknown labels distinct | `measured, estimated, included, unpriced and unknown labels stay distinct …` |
| Unattended profiles default zero, fail closed, release headroom | `unattended profiles start at zero additional paid spend …` |
| Billing permission expiry/revocation | `paid-API billing permission expires and can be revoked immediately` |
| Serialize/restore determinism, outstanding/idempotency/receipts retained, twin history equal, tamper rejected | `serialize/restore is deterministic, retains outstanding calls/idempotency/receipts, and rejects tampering` |
| Injected idFactory, required clock, pure source | `injected idFactory controls public ids; a clock is mandatory; the module source stays pure` |

No live provider, actual billing, invoice ingestion or wall-clock test was run; these are deterministic fixture tests.

## 5. Remaining integration work and honest limits

1. **Not wired.** Nothing in `apps/local-runtime` or the existing scheduler/Night Shift/executor/UI calls `SpendingAuthority`. `index.js` is unchanged (out of scope). The prior `budgetLedger` runtime gate and Night Shift's separate per-session budget remain the operational paths. P0-04 cannot be reported closed until they share this state/authority and the old parallel counters are removed or made derived.
2. **Wiring obligations for the Lead:** instantiate one authority per runtime with real injected clock; persist via an adapter in a serialized SQLite transaction/single-writer section; pass full hierarchy prefixes; pass `call` context with real operation ids and increment `attempt` on retries; pass `usesPaidApi: true` for every paid provider call and configure billing permissions explicitly; use `category`/`channel` for retries, reviews, media, tools and plugins; call `reserve` immediately before dispatch and do not dispatch on `allowed:false`/`shouldDispatch:false`; reconcile from receipts; call `markInterrupted`/`quarantineExpired` for lost/expired attempts and resolve unknowns explicitly.
3. **No cross-process lock** in this pure core. A durable adapter must serialize writers; concurrent processes are not protected by in-memory JS atomicity alone.
4. **Unknown blocking is not automatic for all zero-cost calls.** Outstanding unknown/unpriced usage blocks any paid ledger reservation with a positive amount and all active subscription usage; zero-cost/zero-amount paid requests are deliberately allowed by the underlying ledger's exact-cap semantics. No unknown amount is ever zero.
5. **Resolution cannot revise tokens/time.** The embedded ledger's `resolveUnknown` accepts only amount/kind (plus at/note); original unknown token/time consumption remains, conservatively. There is no partial refund, FX conversion, per-category cap/filter, automatic invoice retrieval, price catalog or automatic subscription renewal/period reset. Subscription allowance consumption is valued from the request bound unless the caller supplies `includedValueMinor` on included reconciliation.
6. **Quarantine/recovery is caller-driven.** No timers/background scanning; adapters should call `quarantineExpired` at tick/recovery and list `snapshot().outstandingCalls` to reconcile. `reserve` does not auto-quarantine expired holds (though the ledger will still report expired age).
7. **`usesPaidApi` is a declaration.** The core cannot prevent direct provider calls outside it; the runtime must route every paid call through the authority and audit for bypasses. No real provider/pricing/billing instrumentation exists in this slice; that remains a P0-04/P0-06 integration gap.
8. **Hierarchy semantics rely on complete call scopes.** Passing a shorter prefix is an intentionally smaller scope. Integration must pass all known identifiers; a request whose scope conflicts with a budget-bound id under another parent fails closed.

Next integration task: wire the single authority into the prompt/scheduler claim, Night Shift dispatch/worker wrapper/retry and review/media/tool/plugin call sites, replace the parallel Night Shift budget counters, persist the authority state in the existing SQLite store, and add runtime tests proving retries/reviews/plugin calls all pass through one reservation/receipt ledger.
