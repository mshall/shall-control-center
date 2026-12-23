# V7 / V10 P1-06 — canonical plugin connection state derivation (SW-408)

> **Status:** **BUILT · FIXTURE_TESTED** — 18/18 new node:test cases pass; `packages/shall-product` suite **1437/1437**; `node scripts/secret-scan.mjs` **passed: 1741 tracked text files, 0 findings**; full repo suite **4011 tests: 3944 pass, 3 unrelated flakes, 64 skipped** (both failing files pass **34/34** standalone). **NOT MERGED / NOT PUSHED** (lead integrates).
> **Task:** SW-408 / P1-06 · **Branch:** `swarm/v7-p106-plugin-connection-state` · **Base:** `e7619c42`
> **Worktree:** `.worktrees/worker-408-plugin-state` · **Worker:** `w408-plugin-state`
> **As of:** 2026-12-23 (Asia/Dubai)
> **Addresses:** SW-382-F2 (v3-client Health Center ignores `credentialExpiresAt` and revoked markers; dual derivation) — by supplying the shared pure contract; **the v3-client/app.js wiring itself is out of scope here**.
> **Labels:** BUILT · FIXTURE_TESTED · NEW FILES ONLY · UNWIRED · SW-382-F2 NOT YET CLOSED UNTIL A CONSUMER ADOPTS IT

> **Headline:** one dependency-free, deterministic function turns a persisted connection record plus an explicit `now` into one honest canonical connection state — **revoked > reauth-required > expired-credential markers > inclusive expiry boundary > limited > identity-verified > available** — with a static label/reason/detail, `canReconnect`, a pluginHealth-compatible remedy kind, and a strictly allow-listed, secret-free result.

## 1. Scope — three NEW files only

| File | Purpose |
| --- | --- |
| `packages/shall-product/src/pluginConnectionState.js` | **NEW** — pure canonical connection-state derivation: state ids/labels/remedies, `derivePluginConnectionState(record, options)`, marker/expiry rules. No I/O, no clock read, no dependencies. |
| `packages/shall-product/test/pluginConnectionState.test.js` | **NEW** — 18 `node:test` cases: every state, expiry boundary, `expiresIn`, all expired/revoked/reauth marker variants, precedence, missing/invalid/unanchored expiry, clock validation, secret-free output, purity, and parity with `evaluatePluginHealth` over the real 40-entry catalog. |
| `docs/implementation/workstreams/v7-p106-plugin-connection-state.md` | **NEW** — this handoff with the contract and the v3-client integration notes. |

**No existing file was edited.** `apps/local-runtime/src/v3-client.js`, `apps/local-runtime/src/app.js`, `packages/shall-product/src/pluginHealth.js`, `packages/shall-product/src/index.js`, manifests, lockfiles, migrations and tests are untouched. `pluginHealth.js` is not exported from `src/index.js` either, so consumers import `packages/shall-product/src/pluginConnectionState.js` directly (same convention).

Read-only reviewed: `packages/shall-product/src/pluginHealth.js` (connection facts, expiry/revocation/scope rules, test expectations), `packages/shall-product/test/pluginHealth.test.js`, `packages/shall-plugins/src/connection-lifecycle.js` (persisted record shape, `resolveExpiry`, credential state after reconnect/refresh), `apps/local-runtime/src/v3-client.js` `pluginHealthConnectionExpired` / `pluginHealthChooseConnection` / `derivePluginHealthRow`, `docs/implementation/workstreams/v10-p106-plugin-health-core.md`, `docs/implementation/workstreams/v7-p106-plugin-health-runtime.md` (SW-382-F2), and `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`.

## 2. Public API

```js
import {
  PLUGIN_CONNECTION_STATE_SCHEMA_VERSION,   // 1
  PLUGIN_CONNECTION_STATE_KIND,             // 'shall.plugin-connection-state'
  PLUGIN_CONNECTION_STATE_IDS,              // frozen, task order: verified, expired, revoked,
                                            //   reauth_required, limited, available,
                                            //   config_required, unavailable, unknown
  PLUGIN_CONNECTION_STATE_LABELS,           // frozen id → honest label
  PLUGIN_CONNECTION_STATE_REMEDIES,         // frozen id → pluginHealth remedy kind
  derivePluginConnectionState,              // (record, options?) → state result
} from '../src/pluginConnectionState.js';

const result = derivePluginConnectionState(connectionRecord, { now: Date.now() });
```

`derivePluginConnectionState(record, options = {})`

- `record` — one persisted connection record (never mutated). All fields optional; a missing/non-object record is `unknown` (or the provider-configured state when an explicit provider fact is supplied).
- `options.now` — **explicit** ISO string, epoch milliseconds or `Date`. Required whenever the record carries an expiry. An **invalid supplied `now` throws `TypeError`** (same as `evaluatePluginHealth`); absent/null `now` with an expiry → `unknown` reason `clock_required_for_expiry`.
- `options.providerConfigured` (or `options.configured`) — boolean provider-flow configuration fact used only when there is **no active connection** (record null/missing, `status: 'Disconnected'`, or no status). `true` → `available` (`provider_configured_no_account`); `false` → `config_required` (`provider_not_configured`); absent/non-boolean → `unknown`.
- The same two facts may also live on the record (`providerConfigured` / `configured`).

### Output shape (all fields always present; no raw record text)

| Field | Type | Meaning |
| --- | --- | --- |
| `state` | string | one of the nine ids above |
| `label` | string | honest canonical label (`Access Revoked`, `Reauthentication Required`, `Authentication Expired`, …) |
| `reason` | string | stable machine-readable marker/reason (see §3–§4) |
| `detail` | string | static, human-readable explanation; never echoes record text/account/token/error text |
| `canReconnect` | boolean | canonical remedy is a user-driven reconnect/fresh authorization that **may** restore usable access (see table) |
| `remedy` | string | `none` / `connect` / `reconnect` / `permission` / `configure` / `recheck` (same vocabulary as `PLUGIN_HEALTH_REMEDY_KINDS`) |
| `provisional` | boolean | `true` for every `unknown` result — Unknown is never a permanent verdict; re-derive when facts arrive |
| `revoked` | boolean | a revocation marker was observed (true exactly for `revoked`) |
| `expiresAt` | ISO string \| null | normalised absolute expiry (from `credentialExpiresAt`/`expiresAt`/`credentials.expiresAt`/`credential.expiresAt`, or `expiresIn` + anchor) |
| `expiryStatus` | string | `valid`, `expired`, `missing`, `invalid`, `unanchored`, `unchecked` (expiry known, no explicit `now`) |
| `evaluatedAt` | ISO string \| null | the explicit `now` used (null when none supplied) |
| `verifiedAt` | ISO string \| null | normalised `verifiedAt` / `identityVerifiedAt` (not an identity claim by itself) |
| `lastCheckedAt` | ISO string \| null | normalised `lastCheckedAt` / `checkedAt` |

Only these 13 whitelisted fields are returned. `reason`, `label` and `detail` are **static strings selected by allow-listed marker comparisons**; no value from `status`, `credentialState`, `errorCode`, `account`, `credentials`, `config`, raw scopes, error messages or any unknown field is ever interpolated into them. Timestamps are parsed and re-serialised. Unknown record fields cannot leak.

## 3. State contract

| id | label | Meaning (when reached) | `canReconnect` | `remedy` |
| --- | --- | --- | --- | --- |
| `verified` | Verified | connected, valid credential present, `now < expiry`, identity verified (`identityVerified === true` or a valid `verifiedAt`/`identityVerifiedAt`) | false | none |
| `expired` | Authentication Expired | credential TTL boundary reached (`now >= expiry`) or an explicit expired marker (`credentialState 'expired'`, `errorCode credential_expired|token_expired`, status `Expired`/`Authentication Expired`/`Credential Expired`/`Token Expired`) | true | reconnect |
| `revoked` | Access Revoked | any revocation marker — `revoked: true`; non-empty `revokedAt` (even unreadable — it is still a revocation marker); status `Revoked`/`Access revoked`/`Credential revoked`/`Authorization revoked`/`Grant revoked`; `credentialState 'revoked'`; `errorCode 'credential_revoked'` | true (fresh authorization only; the revoked credential is never restored) | reconnect |
| `reauth_required` | Reauthentication Required | `needsReconnect: true`; status `Reconnect required`/`Reauthentication required`/`Reauth required`/`Reauthorization required`/`Authorization required`; `credentialState 'missing'|'removed'`; `credentialPresent === false`; `errorCode credential_missing|reconnect_required|refresh_failed|invalid_grant|unauthorized` | true | reconnect |
| `limited` | Limited Access | valid credential at explicit `now`, and (status `Connected · Limited` / `Connected Limited` / `Limited` / `Limited Access`, or non-empty missing scopes from `missingScopes` ∪ (`requestedScopes` − `grantedScopes`)) | true | permission |
| `available` | Available | **a)** connected with a valid future credential but unverified identity (`reason: identity_not_verified`); **b)** configured provider flow with no active account (`reason: provider_configured_no_account`) | **a)** true; **b)** false | connect |
| `config_required` | Configuration Required | status `Configuration required`/`config_required`/`Not configured`/`Unconfigured`, or `providerConfigured===false`/`configured===false` with no active connection | false | configure |
| `unavailable` | Unavailable | status `Unavailable`/`Not available`/`Blocked`/`Not implemented`/`Unsupported`/`Not supported`/`Service unavailable`/`Provider unavailable` | false | configure |
| `unknown` | Unknown | missing/malformed/unrecognised record or status; disconnected with no provider fact; missing/invalid/unanchored expiry; expiry without explicit `now` | false | recheck |

`canReconnect` is honest, not a guarantee: it means the canonical next step is a **user-driven reconnect/fresh authorization** (same class as the pluginHealth `reconnect`/`permission`/`connect` remedies). It never means the provider will succeed, never starts OAuth, and never marks a credential valid. Revoked → `true` only because a fresh authorization is required; the revoked credential itself cannot be restored or verified.

## 4. Derivation precedence and marker rules

Order is deliberate and mirrors `pluginHealth.connectionFacts` / the canonical evaluator except where noted in §6:

1. Validate `options` / `now` (`TypeError` on an invalid supplied `now`).
2. **No usable record** (`null`/`undefined`/non-object): only an explicit provider fact decides `available` (`providerConfigured:true`) or `config_required` (`false`); otherwise `unknown` (`connection_record_missing` / `connection_record_invalid`). Missing data is never Available.
3. **Revocation** — all markers in the table above; **highest precedence**, checked before disconnected and before every expiry/reconnect/limited/config/unavailable marker. A revoked record is never `verified`.
4. **Disconnected** (`status: 'Disconnected'`) — not an active connection: provider fact → `available` / `config_required`; else `unknown` (`no_active_connection`).
5. **Explicit reauthentication requirement** — `needsReconnect:true`, reconnect/reauth status keys, `errorCode reconnect_required` → `reauth_required` (`reason: reconnect_required`). This is checked before bad-credential markers, so `status:'Reconnect required'` + `credentialState:'expired'` → `reauth_required` (matching the evaluator's `expired`/`reconnect_required` reason priority).
6. **Bad-credential markers** —
   - `credentialState:'expired'` → `expired` (`credential_state_expired`)
   - `credentialState:'missing'|'removed'` → `reauth_required` (`credential_state_missing`/`credential_state_removed`)
   - `errorCode credential_expired|token_expired` → `expired` (`credential_error_<code>`)
   - `errorCode credential_missing|reconnect_required|refresh_failed|invalid_grant|unauthorized` → `reauth_required` (`credential_error_<code>` / `reconnect_required`)
   - `credentialPresent === false` → `reauth_required` (`credential_missing`)
   - expired status keys → `expired` (`connection_status_expired`)
7. **Configuration / unavailable status keys** (record-reported, no active credential claim) → `config_required` / `unavailable`.
8. **Missing status** → provider fact `available`/`config_required`, else `unknown` (`connection_status_missing`).
9. **Unrecognised status** → `unknown` (`connection_status_unrecognized`) — never a guessed Available/Verified.
10. **Expiry gate** for an active status (`Connected` or a limited status):
    - invalid expiry → `unknown` (`credential_expiry_invalid`)
    - `expiresIn` positive with no anchor → `unknown` (`credential_expiry_unanchored`)
    - no expiry anywhere → `unknown` (`credential_expiry_missing`, `provisional:true`)
    - expiry present but no explicit `now` → `unknown` (`clock_required_for_expiry`)
    - `now >= expiry` → `expired` (`credential_expired`) — **boundary inclusive**
    - future expiry → continue
11. **Limited** (`Limited` status or non-empty missing-scope union) → `limited` (`missing_scopes` / `limited_grant`).
12. **Identity** — `identityVerified === true`, or (unless `identityVerified === false`) a parseable `verifiedAt` / `identityVerifiedAt` → `verified` (`identity_verified`); otherwise → `available` (`identity_not_verified`).

### Expiry semantics (exact)

- **Absolute source order** (same as `pluginHealth.connectionFacts`): `credentialExpiresAt` → `expiresAt` → `credentials.expiresAt` → `credential.expiresAt`. The **first present raw value wins**; an unreadable first value yields `unknown` (`credential_expiry_invalid`) and never falls through to another field.
- `credentialExpiresAt: null` / `undefined` / `''` counts as absent and falls through (nullish behaviour identical to pluginHealth's `??` chain).
- Timestamp accepts ISO string, epoch milliseconds number or `Date`. `expiresAt` / `evaluatedAt` are normalised ISO or null.
- **Boundary:** `now >= expiry` is `expired` (`expiryStatus:'expired'`); one millisecond before is still `verified`/`available`/`limited` as appropriate (`expiryStatus:'valid'`).
- **Explicit `now` required:** an expiry with no `now` is `unknown` (`clock_required_for_expiry`, `expiryStatus:'unchecked'`). No wall-clock read inside the module.
- **`expiresIn` (seconds)** is used only when no absolute expiry field is present. It is a **duration**, anchored in order to `credentialIssuedAt` → `issuedAt` → `verifiedAt` → `lastRefreshedAt` → `identityVerifiedAt`. It is **never anchored to `now`** (that would slide the expiry forward on every call and make a finite credential permanent):
  - anchored: `expiry = anchor + floor(seconds × 1000)` (string numerics accepted);
  - `expiresIn: 0` with no anchor is still already `expired` at any real `now` (with `expiresAt:null`); without `now` → `clock_required_for_expiry`;
  - positive `expiresIn` with no anchor → `unknown` (`credential_expiry_unanchored`, provisional);
  - negative / non-finite / non-numeric → `unknown` (`credential_expiry_invalid`).
- **Missing expiry is Unknown, not permanent:** for an active connection with no expiry evidence, state is `unknown` (`credential_expiry_missing`, `provisional:true`) and **not Verified**, even when `identityVerified:true`. Unknown is provisional: once expiry facts arrive, the same record re-derives `verified`. No result is cached.
- Terminal bad markers (`revoked`, `reauth_required`, expired `credentialState`/error code/status) decide without an expiry comparison and without `now`. `expiresAt`/`expiryStatus` still report the record's expiry facts for diagnostics.

## 5. Consistency with `pluginHealth` (shared markers)

The marker sets mirror the canonical evaluator (`evaluatePluginHealth` → `connectionFacts`): `RECONNECT_ERROR_CODES` (`credential_expired`, `credential_missing`, `reconnect_required`, `refresh_failed`, `token_expired`, `invalid_grant`, `credential_revoked`, `unauthorized`), expired/missing/removed credential states, `credentialPresent:false`, `needsReconnect:true`, status `Reconnect required` / `Connected` / `Connected · Limited` / `Limited` / `Revoked`, `missingScopes` ∪ requested-minus-granted, `credentialExpiresAt`/`expiresAt` fallback chain, invalid expiry → unknown, no clock → `clock_required_for_expiry`, and `providerConfigured:false` → configuration required.

The parity test (`shared markers derive the same health facts as evaluatePluginHealth (real 40-entry catalog)`) feeds the **same** record to both `derivePluginConnectionState` and `evaluatePluginHealth` over the real `CATALOG_ENTRIES` and asserts state-class equality for verified, limited, expired (past expiry / expired credentialState / expired error code), reconnect-required, revoked (flag / status / error code), missing credential state, `credentialPresent:false`, connected-unverified, invalid expiry, provider configured / not configured, and no-clock. It also asserts the evaluator's reasons (`credential_expired`, `reconnect_required`, `credential_revoked`) match this module's shared-fact reasons.

### Deliberate extensions / deltas (so consumers do not conflate the two)

| Fact | `derivePluginConnectionState` | `evaluatePluginHealth` (today) | Why |
| --- | --- | --- | --- |
| revoked markers | **`revoked`** | `expired` (`reason credential_revoked`) | new honest dedicated state; both never Verified |
| reconnect-required markers | **`reauth_required`** | `expired` (`reason reconnect_required`) | separates TTL expiry from unusable/missing credential |
| connected + unverified identity | **`available`** (`reason identity_not_verified`) | `connected` | task's nine-state vocabulary has no `connected`; both never Verified |
| active connection, **no expiry** | **`unknown`** (`credential_expiry_missing`) | `verified` (if identity verified) | **intentional SW-408 tightening**: missing expiry is not proof of permanent validity. Evaluator untouched; see §7 follow-up |
| `revokedAt` present | revoked marker | ignored | task lists `revokedAt`; any present value is a revocation marker |
| `expiresIn` | anchored duration support | ignored | task requires `expiresIn:0`; anchored so it never becomes permanent |
| status `Expired`, config/unavailable status words | expired/config_required/unavailable | unrecognized → `unknown` | record-reported states the new contract exposes; credential markers still take precedence |
| disconnected, no provider fact | `unknown` (`no_active_connection`) | catalog/implementation fallback | this module is connection-scoped and receives no catalog |

## 6. Integration notes for `v3-client` (not edited in SW-408)

SW-382-F2 observed that the real client `pluginHealthConnectionExpired(connection)` checks only status `Reconnect required`, `needsReconnect`, `credentialState expired|missing|removed` and four error codes. It ignores `credentialExpiresAt` and revoked markers, so a runtime-produced Connected record with an expiry in the past (or a revoked record) still reached the `verified` branch in `derivePluginHealthRow`. **This task adds the shared contract only; no client line was changed.**

Suggested wiring (follow-up task / owner):

1. **Import/copy:** the module is dependency-free ESM and safe for the client bundle (no Node APIs, no clock, no I/O). `v3-client.js` currently has no imports; load `derivePluginConnectionState` into the client bundle/VM or expose it from the host. Do not duplicate the marker table again.
2. **Replace the expiry helper:** delete the body of `pluginHealthConnectionExpired(connection)` (or keep it as a wrapper) and derive once:
   ```js
   const derived = derivePluginConnectionState(chosen, { now: Date.now() });
   ```
   Call it with an explicit `now` at render/derive time — never a module-internal clock. Re-derive after time passes; do not cache `unknown`.
3. **Gate before the verified branch** in `derivePluginHealthRow` (`chosen` exists):
   - `derived.state === 'expired' || derived.state === 'revoked' || derived.state === 'reauth_required'` → current row state `'expired'` (Authentication Expired) and **never** fall through to `verified`; use `derived.label` for the honest wording (`Access Revoked` / `Reauthentication Required`) and `derived.reason` for diagnostics/remedy.
   - `verified` → `'verified'` (keep identity verification distinct from the receipt-backed live-verified count; this module makes no live claim).
   - `limited` → `'limited'`.
   - `available` + `reason === 'identity_not_verified'` → current `'connected'` branch (connected but identity not confirmed).
   - `available` + `reason === 'provider_configured_no_account'` → `'available'` (connect an account).
   - `config_required` → `'configuration-required'`; `unavailable` → `'unavailable'`; `unknown` → `'unknown'` with `derived.detail`.
4. **Provider-only case (no `chosen`):** for the OAuth provider row call
   ```js
   derivePluginConnectionState(null, { now: Date.now(), providerConfigured: provider ? provider.configured === true : undefined });
   ```
   (or pass the boolean only when `provider.configured` is a boolean) so `configured:true` → Available and `configured:false` → Configuration Required; keep the existing local-adapter and catalog fallbacks unchanged.
5. **Keep `pluginHealthChooseConnection` for selection** (`isDefault`, connected, limited, reconnect-required, first active); this module derives the state of the chosen record, it does not select records or read the store.
6. **Honesty:** if `derived.state === 'unknown'` due to `credential_expiry_missing`, the client must render Unknown — it must not fall back to `verified` because `chosenStatus === 'Connected'`; the current `chosenStatus === 'Connected' && identityVerified === true` branch is exactly what must be guarded.
7. **Follow-up for the evaluator:** import the same marker/expiry logic into `pluginHealth.connectionFacts` (or have `evaluatePluginHealth` consume the module's facts) so both derivations share one implementation and the missing-expiry strictness delta in §5 disappears. Out of scope for these new files.
8. **No `app.js` change:** no new route, manifest, store, migration, config, or UI state is required by this contract. Do not pass `account`, tokens or error text into labels/details; the output is already whitelisted.

## 7. Verification

| Command | Result |
| --- | --- |
| `node --test packages/shall-product/test/pluginConnectionState.test.js` | **18 tests, 18 pass, 0 fail** |
| `node --test packages/shall-product/test/*.test.js` | **1437 tests, 1437 pass, 0 fail** (includes the 18 new tests) |
| `node scripts/secret-scan.mjs` | **passed: 1741 tracked text files, 0 findings** |
| `node --test packages/*/test/*.test.js apps/local-runtime/test/*.test.js` | **4011 tests: 3944 pass, 3 fail, 64 skipped, exit 1** — all 3 failures are pre-existing parallel-load flakes in unrelated files (`v10-r03-synthetic-portfolio-rehearsal.test.js` two committed-evidence/temp-prefix checks; `v64-owner-migration.test.js` one loopback `ECONNRESET`). Both files pass **34/34** when re-run standalone (0 fail). No plugin/connection test failed; all 18 new tests passed inside the full run. |

Coverage in the 18 new tests:

1. exact nine ids/labels/remedies, frozen maps, all nine states reachable;
2. Verified requires connected + identity proof + future expiry; strict 13-key output; identity-verified vs live-verification wording; connected-unverified is Available;
3. inclusive expiry boundary (`now === expiry` expired, ±1 ms), ISO/epoch/Date `now` equivalence;
4. absolute expiry source precedence (`credentialExpiresAt` → `expiresAt` → `credentials.expiresAt` → `credential.expiresAt`), invalid-first never falls through;
5. `expiresIn:0` past (anchored and unanchored), positive durations anchored to issuance, anchored past vs future, string seconds, no-anchor → `unanchored` unknown, negative/NaN/Infinity → invalid unknown, absolute wins over `expiresIn`;
6. expired marker table (credential state / error codes / statuses / past & equal expiry) never Verified, and reauth priority over expired credentialState;
7. revoked marker variants (`revoked:true`, `revokedAt` ISO/unreadable/epoch 0, status, credentialState, errorCode) all → `revoked` never Verified;
8. revoked precedence against expiry, invalid/missing expiry, reauth, limited, disconnected, config and unavailable statuses;
9. every reauth marker (`needsReconnect`, status aliases, missing/removed credential, `credentialPresent:false`, five error codes) → `reauth_required`, canReconnect true, never Verified;
10. Limited statuses, explicit missing scopes, derived requested-minus-granted, union count, full grant → Verified, limited loses to expiry/bad markers;
11. Available (connected-unverified, explicit false, invalid `verifiedAt`) vs provider configured no-account via options/record/disconnected; non-boolean configuration ignored;
12. Configuration Required and Unavailable status/table states are non-reconnect, expire-marker precedence, and need no expiry;
13. missing/malformed/unrecognised records → Unknown reasons, provisional, never Available/Verified; disconnected unknown;
14. missing expiry → `credential_expiry_missing` (provisional) even with identityVerified; later expiry fact re-derives Verified; invalid expiry unknown;
15. expiry needs explicit valid `now` (missing → unknown; invalid types → `TypeError`); no-expiry status-decided records work without a clock;
16. secret-free output: GitHub-shaped token, JWT, Bearer, access/refresh tokens, config client secret, account/error text never appear in the result for any path; timestamp aliases normalised;
17. purity/determinism: frozen inputs unmutated, byte-identical repeat output, different clocks independent, invalid options rejected;
18. parity with `evaluatePluginHealth` over the real 40-entry catalog (§5) plus the explicit missing-expiry strictness delta.

**Full-suite detail:** `node --test packages/*/test/*.test.js apps/local-runtime/test/*.test.js` exited 1 with the three known flakes listed in the table; `node --test apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js apps/local-runtime/test/v64-owner-migration.test.js` then passed **34/34** (0 fail). Full-suite evidence log was written to `/tmp/w408-full-tests.log` in this worker's sandbox only (not committed).

## 8. Limits / remaining work

- **Unwired contract (new files only).** Neither `v3-client.js` nor `pluginHealth.js` imports this module yet. SW-382-F2 remains structurally open until the client (or the evaluator → single derivation) adopts these rules. No route, API, manifest or lockfile changed.
- **Pure, connection-scoped only.** No record selection (`pluginHealthChooseConnection` stays in the client), no provider catalog, no persistence, no network/OAuth/refresh, no secret store. Readiness of a connection does not imply capability live verification: `verified` is account-identity verification, not receipt-backed live evidence.
- **Caller must supply facts.** The provider-configured fact is required to distinguish Available-from-configured-provider from Unknown when there is no account; absent it the state stays Unknown. `verifiedAt`/`identityVerifiedAt` and `lastCheckedAt`/`checkedAt` aliases are read; a host that stores identity proof only under a different key must adapt.
- **Fail-closed strictness.** Missing expiry, invalid expiry, unanchored `expiresIn`, and missing `now` produce `unknown` (`provisional:true`). This deliberately differs from the legacy evaluator's "Connected + identity verified with no expiry → verified" (§5); wiring the evaluator is a follow-up.
- **Persisted lifecycle reality.** The current connection lifecycle emits statuses `Connected` / `Connected · Limited` / `Reconnect required` / `Disconnected`, credential states `valid`/`expired`/`removed`, and no `revoked`/`revokedAt` fields; revoked/`expiresIn`/status-extension coverage is for host-supplied or future persisted records (and for cloned real-shape records as in SW-382-F2). Fixture-tested only; no real browser, vendor network, live provider or production verification.
- **No dynamic clock.** `now` must be passed by the caller; this is deliberate for determinism. An `unknown` result is provisional and must be re-derived when facts/time change, never cached as permanent.
- **Not a live-verification or availability claim.** `available` means a usable/ready connection state (connected-unverified or configured provider), not that the integration is live-verified or that a vendor call will succeed.

## 9. Handoff

- Branch: `swarm/v7-p106-plugin-connection-state`, base `e7619c42`, worktree `.worktrees/worker-408-plugin-state`.
- Scoped commit: three new files only (source, test, this document). Lead integrates; worker never merges/pushes.
- Suggested next task: wire `derivePluginConnectionState` into `v3-client.js` `derivePluginHealthRow` / `pluginHealthConnectionExpired` per §6, then align `pluginHealth.connectionFacts` to the same module; add a real client VM regression for `expiresIn:0`, `credentialExpiresAt` past, and revoked markers as in SW-382-F2.
