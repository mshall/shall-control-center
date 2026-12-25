# V7 B2 — read-only provider-updates plan/eligibility explanation API

**Status:** BUILT · LOCAL FIXTURE_TESTED — new owner-only `GET /api/v1/v7/routing/updates/plan` view over the existing pure `providerUpdates` functions and strictly bounded owner-supplied GET-query observations. **No network, provider probe, credential check, download, install, apply/rollback, dispatch, spend, migration, `v3-client` change or default behavior change.**
**Branch:** `swarm/b2-updates-slice` · **Base:** `06a804911835c6b5d3886970ad00737984f896ea`
**Worktree:** `.worktrees/worker-728-b2-updates` · **Timeline:** tree `tree-5b69afa374319480` · task `b2-provider-routing`
**Pure module (merged, untouched):** `packages/shall-product/src/providerUpdates.js`

## 1. What was missing / chosen slice

At this base the pure update core exists (28 tests) but is **not wired**: there is no persisted
provider-update inventory/installed state, no update route, no durable eligibility/plan/state/rollback
store. w727 added `GET /api/v1/v7/routing/explain` and recorded `providerUpdates.js` as pure/unwired.

This slice adds the smallest defensible read-only view:

- **No fake live data and no new store.** There is no clean persisted update-inventory table to read
  (only routing/team KV rows exist for other modules), so no DB migration or in-memory store is added.
- The caller supplies explicit owner observations on the GET query (`inventory`, `offers`,
  `authorized`, `activity`, `diskFreeBytes`, `licenseAccepted`, optional `now`). They are bounded,
  allow-listed JSON/scalar fields; nothing is read from a provider, filesystem, environment or DB.
- The route runs the existing pure chain: `buildUpdateInventory` → `normalizeUpdateOffer` →
  `checkProviderUpdates` → `planProviderUpdate` (which itself calls `checkUpdateEligibility`). It
  returns the per-component check status, eligible five-stage plans and explicit per-offer
  exclusions with blocker codes. `providerUpdates.js` is unchanged.
- Read-only means read-only: nothing is persisted, downloaded, staged, checksum-verified, smoke-tested,
  switched, committed, pruned or rolled back. The response is advisory only
  (`advisoryOnly: true`, `readOnly: true`, `liveInventoryObserved: false`,
  `observationSource: 'owner_supplied_query'`).
- Not done (honest residual B2 gaps, unchanged): persisted update inventory/plan/state, apply/rollback
  HTTP surface, artifact download/checksum/smoke execution, live provider discovery or credential
  probing, and provider update dispatch. No flag was added; no default path changed.

## 2. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/providerUpdatesPlan.js` | **NEW (546 lines)** — bounded query parser + deterministic pure plan/eligibility projection; imports only the pure `providerUpdates.js`; no I/O, database, clock, randomness or mutation |
| `apps/local-runtime/src/v7RoutingTeamRuntime.js` | **modified (+9/−1)** — import `ProviderUpdatesError`/`ProviderUpdatesPlanError`, map both to HTTP 400, add `explainUpdatePlan(rawUrl)` (uses the existing injected `nowIso()` clock), expose it on the runtime object |
| `apps/local-runtime/src/app.js` | **modified (+1 line)** — one additive `GET /api/v1/v7/routing/updates/plan` registration beside `…/explain` on the existing `v7RtGet` owner gate |
| `apps/local-runtime/test/v7-routing-updates-plan.test.js` | **NEW (912 lines)** — 5 synthetic tests: parser bounds, pure projection, HTTP read-only/security, static contract, loopback-IdP auth |
| `docs/implementation/workstreams/v7-routing-updates-plan.md` | **NEW** — this handoff |

No `v3-client`, CSS, package index, migration, flag catalogue, R01, pin or budget test was edited.

## 3. HTTP contract

`GET /api/v1/v7/routing/updates/plan` — owner-only via the existing central auth gate (no gate branch
added; `/api/v1/v7/*` remains default-deny for non-owners; unconfigured legacy local mode keeps its
bootstrap-owner behavior). Signed-out ⇒ **401** `auth/not-signed-in`; signed-in non-owner ⇒ **403**
`authz/route-not-wired`; owner ⇒ **200**. Only GET is registered; owner POST/PUT/PATCH/DELETE ⇒ **404**.
No query ⇒ a valid explicit empty explanation using the injected server clock (all counts zero).

All query parameters are optional and parsed from the raw query string; every other parameter is
rejected. JSON values must be URL-encoded JSON (`encodeURIComponent(JSON.stringify(value))`).

| Query field | Accepted value | Bound |
|---|---|---|
| `inventory` | JSON array of installed entries `{ id?, provider, component, version, digest }` (exact keys) | ≤ 32 entries |
| `offers` | JSON array of offers; exact top-level keys: `id, componentId, provider, component, fromVersion, toVersion, fromDigest, toDigest, releaseNotes, downloadBytes, diskRequiredBytes, diskFreeBytes, checksum, checksumStatus, checksumError, license, licenseAcceptanceRequired, compatibility`; `license` object keys `name, version, acceptanceRequired`; `compatibility` boolean or object keys `compatible, supported, notes, reason, checkedAt` | ≤ 32 entries |
| `authorized` | `true`/`false`/`1`/`0` | default `false` |
| `activity` | JSON object `{ activeRuns?, activeModels? }` (exact keys) | `activeModels` ≤ 32 entries |
| `diskFreeBytes` | non-negative base-10 integer | safe integer |
| `licenseAccepted` | `true`/`false`/`1`/`0` | default `false` |
| `now` | ISO-8601 with zone, or epoch milliseconds | ≤ 64 chars |

Whole-query bounds: ≤ **32,768** characters and ≤ **8** parameter pairs; each JSON field ≤ **24,576**
chars; JSON nesting depth ≤ **8**; JSON node count ≤ **4,096**. Unknown/repeated keys inside the
JSON objects are rejected (not silently ignored), so an unexpected credential-like field is a 400
and is never echoed.

Rejections are HTTP 400 with fixed, content-free codes (`provider_updates_plan/*`):
`query_too_large`, `unknown_query_field`, `duplicate_query_field`, `empty_value`, `invalid_query`,
`invalid_json`, `invalid_boolean`, `invalid_integer`, `value_out_of_bounds`, `value_too_long`,
`invalid_now`, `invalid_inventory`, `invalid_offers`, `invalid_activity`, `unknown_field`,
`too_many_entries`, `json_too_large`, `json_too_deep`, `missing_clock`, `invalid_url`. Pure
`providerUpdates` validation errors (`provider_updates/invalid_inventory`, `…invalid_offer`,
`…invalid_activity`, `…invalid_input`, `…invalid_clock`, etc.) stay 400 through the existing
`v7RoutingTeamErrorStatus` mapping, but are re-thrown with a fixed message
(`the supplied observation was rejected by provider updates validation`) so a pure message that
embeds a supplied id (e.g. duplicate-id text) is not echoed. Rejected values and field values never
appear in an error body. Error shape is the existing `v7RtError` shape: `{ error, code }`.

### Response shape (`shall.providerUpdates.planExplanation.v1`)

`{ schema, evaluatedAt, observationSource: 'owner_supplied_query', liveInventoryObserved: false,
advisoryOnly: true, readOnly: true, counts, inventoryStatus[], unmatchedOffers[], plans[], excluded[] }`

- `evaluatedAt` — ISO of the query `now`, else the runtime's injected clock. No wall clock in the module.
- `counts` — `{ inventory, offers, eligible, excluded, unmatchedOffers, current, updateAvailable, ahead,
  noOffer }` (the status counts come from the pure check; `eligible` = plans, `excluded` = offers
  blocked by eligibility, including unmatched offers which block with `not_installed`).
- `inventoryStatus[]` — per installed component: `componentId`, `provider`, `component`,
  `installedVersion`, `status` (`current|update_available|ahead|no_offer`), `latestVersion`. No digests
  or raw entries.
- `unmatchedOffers[]` — `{ offerId, componentId, provider, component, toVersion }`.
- `plans[]` — eligible offers in offer-id order; each: `schema` (`shall.providerUpdates.plan.v1`),
  `planId` (the pure deterministic content hash), `offerId`, `componentId`, `provider`, `component`,
  `from {version,digest}`, `to {version,digest}`, `checksumSha256`, `downloadBytes`,
  `disk {requiredBytes,freeBytes,projectedFreeBytes,shortfallBytes}`,
  `license {acceptanceRequired,accepted}`, `compatibility {compatible,checkedAt}`,
  `rollbackOption {available,targetVersion,targetDigest,retention,description}`,
  `createdAt`, `stages[] {order,id,label,requires,mutatesActive}`, `invariants`.
  These match the pure `planProviderUpdate(...).plan` for the same observations.
- `excluded[]` — every ineligible offer in offer-id order; each: `eligible: false`, `offerId`,
  `componentId`, `provider`, `component`, `fromVersion`, `toVersion`,
  `blockers[] {code, message}` in pure blocker priority order, and safe structured `checks`:
  `authorized`, `compatibility.compatible`, `activity {known,idle,activeRuns,activeModelCount}`,
  `disk {downloadBytes,requiredBytes,freeBytes,sufficient,shortfallBytes}`,
  `license {acceptanceRequired,accepted}`, `checksum.status`,
  `baseline {installedVersion,offerFromVersion,toVersion,versionMatches,digestMatches,newer}`.
  Blocker `message` is a fixed sentence from `UPDATE_PLAN_BLOCKER_EXPLANATIONS` (one per pure
  `ELIGIBILITY_BLOCKER_CODES` code), never the pure message that may embed supplied identifiers.

Projection deliberately omits raw inputs and free-form text: no `inventory`/`offers` raw objects,
`releaseNotes`, `compatibility.notes`, `license.name`/`version`, `checksumError`, `actor`,
`activeModels` identifiers, `offer` or blocker `details`. No credential-like keys are added; digests
and ids are the structured metadata needed to identify the plan/blocker.

## 4. Verification (Node v24.15.0, worktree, offline `npm ci --offline --ignore-scripts`)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-routing-updates-plan.test.js` | **5 tests, 5 pass, 0 fail** |
| `node --test packages/shall-product/test/providerUpdates.test.js packages/shall-product/test/providerRouting.test.js packages/shall-product/test/providerEvidence.test.js apps/local-runtime/test/v7-routing-team-wiring.test.js apps/local-runtime/test/v7-routing-ui.test.js apps/local-runtime/test/v7-routing-ui-live-e2e.test.js apps/local-runtime/test/v7-routing-explain.test.js apps/local-runtime/test/v7-routing-updates-plan.test.js` | **116 tests, 115 pass, 0 fail, 1 skipped** (opt-in live E2E) |
| `node --test apps/local-runtime/test/v64-auth-route-gate.test.js apps/local-runtime/test/v64-security-matrix.test.js apps/local-runtime/test/safety.test.js` | **22 tests, 22 pass, 0 fail** |
| `node --test` on the 25 files referencing the previous app.js pin | **246 tests, 221 pass, 25 fail** — all residual app.js pin assertions, same set as w727 (see §5) |
| `node --check` on all three source/test files; `git diff --check` | pass |
| `node scripts/secret-scan.mjs` (after staging) | passed — 0 findings |

New test coverage in `v7-routing-updates-plan.test.js`:

1. query parser defaults / full mapping / booleans / epoch & zoned-ISO now / boundary acceptance
   (32 inventory, 32 offers, 32 active models) and 28 rejection cases (unknown/repeated/empty,
   malformed JSON, non-array, unknown object fields, depth/node/count/query-size bounds, booleans,
   integers, now); `ProviderUpdatesPlanError` code/status assertions and no sentinel echo; wrapped
   pure error codes + fixed message (a pure duplicate-id message containing the sentinel is not
   echoed); missing-clock; invalid URL; non-string query;
2. pure projection: view cross-checked against `checkProviderUpdates` (`inventoryStatus`,
   `unmatchedOffers`, counts) and `planProviderUpdate` (`planId`, from/to, checksumSha256, disk,
   stages, invariants, createdAt); classification of an eligible plan, an `incompatible` +
   `disk_insufficient` exclusion, and an unmatched `not_installed` exclusion; all
   `ELIGIBILITY_BLOCKER_CODES` have fixed explanation text; deep-frozen, inputs byte-unchanged,
   byte-identical repeat, inventory/offer order independent; empty observations accepted with zero
   counts; omitted authorization/activity/license/disk default-blocks instead of planning; no
   free-form sentinel or `releaseNotes`/`notes`/`offer`/`activeModels`/secret-like keys in the view;
3. HTTP route on a temp DB through the real migrations (synthetic query observations): no-query 200
   empty view; valid 200 with 1 eligible plan + 2 exclusions (incl. the unmatched offer); identical
   repeat; omitted `now` uses the injected clock and follows a moved clock; explicit query `now`
   overrides only the projection; 19 parser/pure-error 400 cases with expected codes and no sentinel
   echo; POST/PUT/PATCH/DELETE (and POST with valid-looking query) 404; `globalThis.fetch` throwing
   stub proves zero network attempts; every SQLite table count, all `workforce_settings` rows and
   the injected clock are unchanged before/after;
4. static contract: new module has exactly one import (`providerUpdates.js`), no fetch/http/fs/net/
   db/env/wall-clock/random/timer/child-process tokens, uses all four pure update functions and
   fixed-message error codes; app.js has exactly one additive updates-plan registration on the
   existing owner gate; runtime wires `explainUpdatePlan` with the injected `nowIso()` clock and maps
   both update error classes to 400;
5. loopback IdP: signed-out GET 401, signed-in second account GET/POST 403 (incl. forged `ownerId`
   and valid-query paths), owner GET 200 with eligible plan + explicit exclusion, owner unknown
   query field 400, owner POST 404; all SQLite table counts, settings rows, `prompt_runs` and the
   clock are unchanged by every denied/allowed call.

## 5. app.js budget / pin impact (do NOT weaken tests; w678 refresh needed)

`apps/local-runtime/src/app.js` grew by exactly **one** additive route line:

| | Lines | Bytes | SHA-256 |
|---|---:|---:|---|
| Base `06a80491` (incl. w727 explain) | 16371 | 1010062 | `a2777ee759bfb0d8d0f22ebdfab53b1406ac243e82d222aed36c32b70d54b883` |
| Working tree | **16372** | **1010177** | `a54f6ce8a5d8f4a7e66d3bb7c3d93f3ee2884251aef1e449ace21dd31f447d07` |

Running the 25 test files that reference the previous pins (`16371` / previous bytes/digest; list
from grep, not a code change) gives **246 tests, 221 pass, 25 fail**. All 25 failures are the same
residual app.js line-count / fingerprint pin assertions reported by w727 (no functional assertion
failed; new and existing routing/security/provider tests pass). Failures per file: `v10-help-pwr-
v145-independent` 2, `v10-pwr-readonly-wiring` 1, `v10-r02-isolated-restore-wiring` 1,
`v10-r02-w683-f1-independent-audit` 1, `v10-r05-additional-fault-evidence` 1,
`v10-r05-evidence-chain-validation` 1, `v10-r05-watchdog-quota-validation` 1,
`v7-a1-06-rich-live-wiring` 1, `v7-a1-06-workspace-tree-ui` 1, `v7-help-pwr-v144` 2,
`v7-offline-outbox-http-disk-validation` 1, `v7-offline-outbox-http-disk` 1,
`v7-p002-goal-worker-extraction` 1, `v7-p010-release-runtime-build-observation-validation` 1,
`v7-p010-release-runtime-build-observation` 1, `v7-p011-plugin-action-boundary-wired` 1,
`v7-p011-plugin-action-boundary-wiring-validation` 1, `v7-p012-update-signing-gate-validation` 1,
`v7-p106-plugin-health-route-wired` 1, `v7-p108-project-graph-route-wired-validation` 2,
`v7-p108-project-graph-route-wired` 1, `v7-p108-project-health-route-wired-validation` 1.
Three other pin-referencing files had 0 failures (historical strings only):
`v10-high-findings-ledger-validation`, `v10-r05-strict-nine-scenario-validation`,
`v10-r05-strict-unified-report-independent-validation`. These residuals are reported for
Lead/w678 pin refresh; this slice did not edit a budget/pin test and did not weaken a gate.

`apps/local-runtime/src/v7RoutingTeamRuntime.js` diff is +9/−1 (imports, 400 mappings, one method
line, export list); no pin referenced its line count/bytes.

## 6. Limits

1. **Observations are caller-supplied, not live.** The route does not discover installed components,
   probe providers, check entitlements, read credentials, inspect the host disk/filesystem, or
   persist update state. The response says so (`observationSource`, `liveInventoryObserved: false`).
   A wrong observation yields a deterministically wrong-but-explained plan; it is advisory only.
2. **No apply side.** No state machine call (`beginProviderUpdate`, checksum verification, smoke
   tests, switch, commit, rollback, resume, prune) is reachable; plans are JSON advice. There is no
   update inventory/state HTTP API. `providerUpdates.js` remains pure and untouched.
3. **No persisted history or authority.** Each request is stateless; there is no revision, snapshot,
   authorization grant, download, signature or credential check. An `authorized=true` query is only
   the owner's assertion for this read-only explanation and cannot authorize any side effect.
4. **GET query size ceiling.** Large real inventories/offers (more than 32 entries or 32 KB of query)
   are rejected rather than fetched from a store; a future persisted slice would be needed for
   larger real inventories. Unknown extra fields are rejected instead of ignored (fail closed).
5. **Frozen clock is caller-driven.** With no `now` query the runtime's existing injected clock is
   used; with an explicit `now` the caller picks the deterministic instant. No wall-clock call in
   the new module.
6. **Exact pin debt.** 25 existing pin assertions now fail because app.js is 16372 lines / 1010177
   bytes; handled only by reporting here, not by editing pin tests. w678 owns the refresh.
