# V7 B2 — read-only provider-routing explanation API

**Status:** BUILT · LOCAL FIXTURE_TESTED — new owner-only `GET /api/v1/v7/routing/explain` view over the existing pure `providerRouting.decideProviderRoute` and persisted owner routing state. **No network, provider probe, credential check, model call, dispatch, spend, migration, `v3-client` change or default-policy change.**
**Branch:** `swarm/b2-routing-slice` · **Base:** `0e5797ef00be2feb474c05672e555afa671f54de`
**Worktree:** `.worktrees/worker-727-b2-routing` · **Timeline:** tree `tree-5b69afa374319480` · tasks `b2-provider-routing`
**Pure module (merged, untouched):** `packages/shall-product/src/providerRouting.js`

## 1. What was missing / chosen slice

Already present at the base: the pure routing module (25 tests), durable owner inventory/policy/runtime/outcome state in `workforce_settings` with revision+digest, `GET /api/v1/v7/routing/*` inspection routes, `POST /api/v1/v7/routing/decide` (read-only), checkpoints validation and handoff planning, and the Settings routing/team UI subset.

Missing and added here: a **GET-queryable, read-only explanation view** that returns the full ranked eligible route list (score, cost, selected/selectable, reason code) plus an explicit per-candidate exclusion list with primary + full reason codes and request-level exclusions. The existing `POST /decide` returns `selected`, `rejected[]` and `eligibleCandidateIds`, but no GET view; eligible non-selected routes are only implicit as `lower_ranked` / `eligibleCandidateIds`, and `excludeCandidateIds` candidates disappear from the decision entirely. This slice makes those outcomes explicit without adding any authority to route or dispatch.

Not done (honest residual B2 gaps, unchanged): provider/CLI discovery and live credential/entitlement probing, actual provider dispatch wiring, a real installer/update layer around the still-unwired `providerUpdates.js` pure core (w256), update persistence/rollback HTTP surface, and measured billing receipts. No new flags were added; the route is read-only and has no default-on behavioural switch.

## 2. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/providerRoutingExplain.js` | **NEW** — strict bounded query parser + pure projection of `decideProviderRoute` into `ranked[]` / `excluded[]`; no I/O, clock, randomness or mutation |
| `apps/local-runtime/src/v7RoutingTeamRuntime.js` | **modified (+22/−1)** — import/error-map (400), `explainRoute(rawUrl)` using persisted `inventory/policy/runtime` and the injected clock; exported on the runtime object |
| `apps/local-runtime/src/app.js` | **modified (+1 line)** — one additive `GET /api/v1/v7/routing/explain` registration beside `POST …/decide` |
| `apps/local-runtime/test/v7-routing-explain.test.js` | **NEW** — 6 synthetic tests (parser bounds, pure projection, strict/local-only, HTTP read-only/security, static contract, loopback-IdP auth) |
| `docs/implementation/workstreams/v7-routing-explain.md` | **NEW** — this handoff |

No `v3-client`, CSS, package index, migration, flag catalogue, R01, pin or budget test was edited.

## 3. HTTP contract

`GET /api/v1/v7/routing/explain` — owner-only through the existing central auth gate (no gate branch added, `/api/v1/v7/*` remains default-deny for non-owner; unconfigured legacy local mode keeps its bootstrap-owner behaviour). Signed-out ⇒ **401** `auth/not-signed-in`; signed-in non-owner ⇒ **403** `authz/route-not-wired`; owner ⇒ **200**. Only GET is registered; owner POST gets 404. The route is read-only: it never writes state, never changes revision/digest, never calls a provider, never creates a prompt run.

All query parameters are optional and parsed from the raw query string; every other parameter is rejected.

| Query field | Accepted value | Bound |
|---|---|---|
| `mode` | `auto` \| `strict` | — |
| `modelId` | non-empty text (strict requires it) | ≤ 200 chars |
| `provider` | non-empty text | ≤ 120 chars |
| `preference` | `quality` \| `balanced` \| `economy` | — |
| `sensitivity` | `public` \| `internal` \| `confidential` \| `highly_confidential` \| `restricted` | — |
| `localOnly` | `true`/`false`/`1`/`0` | — |
| `requiredCapabilities`, `requiredTools`, `excludeCandidateIds` | comma-separated non-empty values | ≤ 32 entries, each ≤ 128 chars |
| `contextTokens` | non-negative base-10 integer | ≤ 100,000,000 |
| `memoryBudgetMb` | non-negative base-10 integer | ≤ 10,000,000 |
| `minQuality` | non-negative base-10 integer | ≤ 100 |
| `budgetLimitMinor` | non-negative base-10 integer | ≤ 1,000,000,000 |
| `estimatedTokens` | non-negative base-10 integer | ≤ 1,000,000,000 |
| `now` | ISO-8601 with zone, or epoch integer | ≤ 64 chars |

Whole-query bound: ≤ 4,096 characters and ≤ 64 parameter pairs. Rejections are HTTP 400 with fixed, content-free
`routing_explain/*` codes (`query_too_large`, `unknown_query_field`, `duplicate_query_field`, `empty_value`,
`invalid_boolean`, `invalid_enum`, `invalid_integer`, `value_out_of_bounds`, `invalid_list`, `list_too_long`,
`value_too_long`, `invalid_text`, `invalid_now`, `invalid_query`). The rejected value is never echoed. Pure-module
request/clock errors (e.g. `provider_routing/missing_explicit_model`, `provider_routing/missing_clock`) remain 400
through the existing `v7RoutingTeamErrorStatus` mapping. `now` omitted ⇒ the runtime's injected clock; no `Date.now()`.

### Response shape (`shall.providerRouting.explanation.v1`)

Copied derived fields only: `schema`, `decisionSchema`, `decidedAt`, `mode`, `preference`, `localOnly`, `outcome`,
`selected` (unchanged pure selected view incl. score/components/weights), `reason`, `ranked[]`, `excluded[]`,
`gateEligibleCandidateIds`, `blockers`, `options`, `waitUntil`, `strict`, `counts`.

- `ranked[]` — routes usable under the requested mode, in selection order: the selected route (if any) then the
  `lower_ranked` eligible alternatives sorted by their pure `rank`. Each entry: `rank`, `candidateId`, `provider`,
  `model`, `version`, `locality`, `billingRoute`, `selected`, `selectable`, `reasonCode` (`selected` | `lower_ranked`),
  `reason`, `score`, `estimatedCostMinor`. In strict mode only the explicit pick can be ranked/selectable.
- `excluded[]` — every evaluated candidate that is not a ranked alternative, in the pure `rejected` order, plus
  candidates removed by `request.excludeCandidateIds` at the end (`reasonCode: 'excluded_by_request'`, absent from
  the pure rejected list). Each entry: `candidateId`, `provider`, `model`, `reasonCode` (primary), `reasonCodes[]`
  (full list), `reason`, `retryAt`, `estimatedCostMinor`. Strict mode reports non-picked gate-eligible candidates as
  `strict_model_fixed`; local-only reports `local_only` etc. exactly as the pure module does.
- `gateEligibleCandidateIds` — the pure module's zero-blocker ranking before strict-mode narrowing (kept for parity;
  a strict-excluded candidate can therefore appear in both this list and `excluded[]`).
- `counts` — pure `inventory/evaluated/eligible` plus `ranked`, `excluded`, `excludedByRequest`.

No raw `inventory`, `policy` or `runtime` object is returned; no credentials, secret-like keys or persisted
owner-supplied failure `message` strings are copied into the view. Unknown fields on inventory entries are ignored by
the pure normalizer and never persisted; the test also seeds a synthetic persisted private `failure.message` and
asserts it is not echoed.

## 4. Verification (Node v24.15.0, worktree, offline `npm ci --offline --ignore-scripts`)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-routing-explain.test.js` | **6 tests, 6 pass, 0 fail** |
| `node --test packages/shall-product/test/providerRouting.test.js packages/shall-product/test/providerEvidence.test.js packages/shall-product/test/providerUpdates.test.js apps/local-runtime/test/v7-routing-team-wiring.test.js apps/local-runtime/test/v7-routing-ui.test.js apps/local-runtime/test/v7-routing-ui-live-e2e.test.js apps/local-runtime/test/v7-routing-explain.test.js` | **111 tests, 110 pass, 0 fail, 1 skipped** (opt-in live E2E) |
| `node --test apps/local-runtime/test/v64-auth-route-gate.test.js apps/local-runtime/test/v64-security-matrix.test.js apps/local-runtime/test/safety.test.js` | **22 tests, 22 pass, 0 fail** |
| `node scripts/secret-scan.mjs` | **passed — 0 findings** (after staging, tracked tree includes new files) |
| `node --check` on the three source files; `git diff --check` | pass |

New test coverage in `v7-routing-explain.test.js`:

1. query parser allow-list/defaults/full mapping/epoch now, boundary acceptance, and 30+ rejection cases
   (unknown ownerId/apiKey fields, truthy secret value never echoed, duplicates, empty, invalid enum/bool/int,
   all integer bounds, list bounds, control chars, invalid now, whole-query size/pair bounds);
2. pure Auto projection matches `decideProviderRoute` (`eligibleCandidateIds`, non-`lower_ranked` rejected codes),
   deterministic byte-identical repeat, deep-frozen, inputs deep-equal before/after, no raw state keys/secret-like
   keys, explicit `excludeCandidateIds` entries, all-blocked inventory (`ranked: []`, reason codes, options);
3. strict selected ⇒ only the explicit pick ranked/selectable and all others `strict_model_fixed`; strict missing
   model ⇒ blocked/no ranked/owner options; confidential sensitivity ⇒ local-only selected and every remote
   `local_only`; pure missing-clock/missing-explicit-model errors still loud;
4. HTTP route on a temp DB through the real migrations: seeded synthetic inventory (incl. an ignored credential
   field + persisted private failure note); default explanation cross-checked with a fresh pure decision;
   identical repeat; valid filtered query; strict/missing-model views; 16 invalid/bounds queries ⇒ 400 with codes
   and no secret echo; GET-only (POST 404); `globalThis.fetch` throwing stub proves zero network attempts; state
   bytes/revision, policy `{}`, prompt_runs and injected clock unchanged;
5. static contract: only the `providerRouting.js` import in the new module, no fetch/http/fs/net/db/env/wall-clock/
   random/timer/child-process tokens, exactly one app.js explain registration on the existing owner-only gate;
6. loopback IdP: signed-out GET 401, second signed-in account GET/POST 403 (incl. forged `ownerId`/query), owner
   GET 200 with valid view, owner `ownerId` query 400 unknown field, owner POST 404; state bytes/revision and
   prompt_runs unchanged by every denied/allowed call.

## 5. app.js budget / pin impact (do NOT weaken tests; w678 refresh needed)

`apps/local-runtime/src/app.js` grew by exactly **one** additive route line:

| | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| Base `0e5797ef` | 16370 | 1009957 | `060ea506f1685aa5d214fbffe27ae12c6d544d4fc33d22891b68785a8ceb1277` |
| Working tree | **16371** | **1010062** | `a2777ee759bfb0d8d0f22ebdfab53b1406ac243e82d222aed36c32b70d54b883` |

Running the 25 test files that reference the old pins (`16370` / old bytes/digest; list obtained by grep, not a code
change) gives **246 tests, 221 pass, 25 fail**. All 25 failures are the expected app.js line-count/fingerprint pin
assertions (no functional assertion failed; the new and existing routing/security tests pass). Three of those 25
files had 0 failures (only historical strings): `v10-high-findings-ledger-validation.test.js`,
`v10-r05-strict-nine-scenario-validation.test.js`, `v10-r05-strict-unified-report-independent-validation.test.js`.

Per-file failures (22 files): `v10-help-pwr-v145-independent` 2, `v10-pwr-readonly-wiring` 1,
`v10-r02-isolated-restore-wiring` 1, `v10-r02-w683-f1-independent-audit` 1,
`v10-r05-additional-fault-evidence` 1, `v10-r05-evidence-chain-validation` 1,
`v10-r05-watchdog-quota-validation` 1, `v7-a1-06-rich-live-wiring` 1, `v7-a1-06-workspace-tree-ui` 1,
`v7-help-pwr-v144` 2, `v7-offline-outbox-http-disk-validation` 1, `v7-offline-outbox-http-disk` 1,
`v7-p002-goal-worker-extraction` 1, `v7-p010-release-runtime-build-observation-validation` 1,
`v7-p010-release-runtime-build-observation` 1, `v7-p011-plugin-action-boundary-wired` 1,
`v7-p011-plugin-action-boundary-wiring-validation` 1, `v7-p012-update-signing-gate-validation` 1,
`v7-p106-plugin-health-route-wired` 1, `v7-p108-project-graph-route-wired-validation` 2,
`v7-p108-project-graph-route-wired` 1, `v7-p108-project-health-route-wired-validation` 1.
These are residual pin failures for Lead/w678 to refresh; this slice did not edit any budget/pin test and did not
weaken a gate.

## 6. Limits

1. **Advisory only.** `ranked[0].selected`/`outcome: selected` mean the pure router would choose the route; nothing is
   dispatched. No provider, model, credential, network, filesystem, timer, random, environment or DB write is used by
   the new module.
2. **Owner-supplied observations.** Inventory statuses, entitlement, metrics, failures, attempts and spend remain
   whatever the owner persisted via existing routes; this route does not probe, discover, verify credentials or
   validate entitlements. A selected route can still be wrong if observations are wrong.
3. **No update-rollback surface.** `providerUpdates.js` remains pure and unwired; update inventory/eligibility/
   plan/state/rollback persistence and HTTP APIs are not in this slice.
4. **Query is request-only.** `continueFrom`/handoff (nested checkpoint JSON), policy override, runtime override,
   inventory body and expectedRevision are not accepted on the GET query; use the existing POST decide/handoff routes
   for those. The explanation uses persisted policy/runtime.
5. **No cross-process snapshot.** The view is a point-in-time read of the in-memory routing snapshot; a concurrent
   owner mutation may change it before the next request (revision is not included in the explanation).
6. **Frozen clock is caller-driven.** With no `now` query the runtime injected clock is used; with an explicit `now`
   the caller chooses the deterministic instant. There is no wall-clock fallback in the new module.
7. **Exact pin debt.** 25 existing pin assertions now fail because app.js is 16371 lines / 1010062 bytes; handled
   only by reporting here, not by editing pin tests.
