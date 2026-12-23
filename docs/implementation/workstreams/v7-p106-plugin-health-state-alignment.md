# V7.1 P1-06 — Plugin Health connection state alignment to the canonical contract (SW-412)

> **Status:** **BUILT · FIXTURE_TESTED** — 7/7 new alignment tests, package suite green, runtime plugin-health suite 12/12, full-suite + secret-scan results in §3. **NOT MERGED / NOT PUSHED** (lead integrates).
> **Task:** SW-412 / P1-06 · **Branch:** `swarm/v7-p106-plugin-health-state-alignment` · **Base:** `ced96395`
> **Worktree:** `.worktrees/worker-412-plugin-health-align` · **Worker:** `w412-plugin-health-align`
> **As of:** 2026-12-23 (Asia/Dubai)
> **Addresses:** the evaluator half of the SW-408 strictness delta and SW-382-F2 — `evaluatePluginHealth` now uses the shared canonical derivation for active connection records.
> **Still open:** the v3-client/app.js Health Center wiring (SW-382-F2 UI half) is explicitly out of scope and unchanged. This module is pure and still not wired into the app or UI.
> **Labels:** BUILT · FIXTURE_TESTED · PURE · UNWIRED

> **Headline:** `pluginHealth.js` now imports `derivePluginConnectionState` and uses it, with the caller's explicit `now`, as the **only** source of credential validity, expiry, revocation, reauthentication and identity state for a chosen connection. Missing expiry is **Unknown**, not Verified; revoked / reauth / expired markers never reach Verified. The receipt-backed **Live verification** tier, the catalog snapshot states and the local-adapter states are untouched.

## 1. Scope — three changed files plus this handoff

| File | Change |
| --- | --- |
| `packages/shall-product/src/pluginHealth.js` | **Updated** — imports the canonical module; replaces the duplicate connection marker/expiry state block with one `derivePluginConnectionState(chosenConnection, { now: ctx.nowMs })` call; maps the canonical result onto the existing pluginHealth state vocabulary; adds an additive `connectionState` row field; derives `credential` metadata from the canonical result; keeps selection/scope facts separate. |
| `packages/shall-product/test/pluginHealthStateAlignment.test.js` | **NEW** — 7 `node:test` cases covering canonical→pluginHealth mapping, the missing-expiry strictness change, revoked/reauth/precedence markers, inclusive expiry + `expiresIn`, live/catalog independence, provider-only parity, and purity/secret-free canonical output. |
| `packages/shall-product/test/pluginConnectionState.test.js` | **Minimal update** — only the old parity assertion that documented "no expiry → Verified (legacy)" now expects the aligned `unknown` / `credential_expiry_missing`. No other canonical test changed. |
| `docs/implementation/workstreams/v7-p106-plugin-health-state-alignment.md` | **NEW** — this handoff. |

Untouched: `apps/local-runtime/src/v3-client.js`, `apps/local-runtime/src/app.js`, `packages/shall-product/src/pluginConnectionState.js`, catalog data, manifests, lockfiles, migrations, fixtures/evidence, and all UI surfaces. No new dependency or route.

## 2. What changed

### 2.1 One canonical derivation per chosen connection

`evaluatePluginHealth` already requires an explicit `input.now` whenever expiry is evaluated; it still does no clock read. For the selected connection record it now calls:

```js
const derived = derivePluginConnectionState(chosenConnection, { now: ctx.nowMs });
```

`ctx.nowMs` is `null` when the caller omitted `now`; the canonical contract returns `unknown` (`clock_required_for_expiry`) for any expiry rather than reading a clock. The derivation is computed once per row, never cached, and `derived` is exposed additively as `row.connectionState` (or `null` when the row has no chosen connection). It is the complete 13-field canonical result — static `label`/`reason`/`detail`, `expiryStatus`, `expiresAt`, `evaluatedAt`, `verifiedAt`, `lastCheckedAt`, `provisional`, `revoked`, `canReconnect`, `remedy` — never raw record text.

The row's existing `reason` now comes from the canonical result for connection-backed rows. **`row.state` keeps the existing nine pluginHealth ids/labels and state counts** so existing consumers are not broken:

| Canonical `connectionState.state` | `row.state` (pluginHealth) | Notes |
| --- | --- | --- |
| `verified` | `verified` | identity verified + valid future expiry at explicit now |
| `expired` | `expired` | inclusive expiry boundary or expired marker; canonical reason preserved |
| `revoked` | `expired` | canonical label/detail say **Access Revoked**; reason `credential_revoked`; never Verified |
| `reauth_required` | `expired` | canonical label/detail say **Reauthentication Required**; reason e.g. `reconnect_required`; never Verified |
| `limited` | `limited` | canonical `missing_scopes` / `limited_grant` |
| `available` + `identity_not_verified` | `connected` | connector exists but identity proof is not confirmed |
| `available` + `provider_configured_no_account` | `available` | only when a chosen record explicitly declares configuration and has no active status |
| `config_required` | `configuration-required` | |
| `unavailable` | `unavailable` | |
| `unknown` | `unknown` | missing/invalid/unanchored/unchecked expiry, missing/unrecognised status; `provisional:true` |

`row.stateLabel` remains the pluginHealth label (e.g. **Authentication Expired** for the revoked/reauth classes). The more precise canonical `state` and `label` are available in `row.connectionState` for a future UI consumer; the row `summary` uses the canonical static `detail` (except `available → connected`, which keeps the existing "Connected — an account record exists, but identity verification was not confirmed." wording so state and summary agree).

`connectionStatusFacts` now holds only what is still needed for record selection and scope display (status key, `needsReconnect` / limited / connected status, raw credential-state key). The duplicated expiry, revoked, bad-credential and identity marker tables are gone from `pluginHealth.js`.

`row.credential` is derived from the canonical result: `expiresAt` (including `expiresIn`-anchored values), `expired` (expired class or `expiryStatus: 'expired'`), `revoked`, and `needsReconnect` (`connectionState.state === 'reauth_required'`). `credential.state` retains the lower-cased record `credentialState` string for metadata.

### 2.2 Strictness delta fixed for the evaluator

| Fact | Before (pluginHealth) | After (canonical) |
| --- | --- | --- |
| Active Connected + identity verified, **no expiry anywhere** | `verified` | **`unknown`** reason `credential_expiry_missing`, `provisional:true` — never Verified |
| Expiry timestamp with **no explicit `now`** | `unknown` (`clock_required_for_expiry`) | same (`unknown`, canonical `expiryStatus:'unchecked'`) |
| Invalid expiry | `unknown` (`credential_expiry_invalid`) | same |
| `credentialExpiresAt` at/before `now` | `expired` (inclusive) | same, now via canonical inclusive boundary |
| `revokedAt` present / status `Access revoked` / `Credential revoked` | ignored → could reach `verified` | `expired` class, reason `credential_revoked` |
| Reauth status aliases (`Reauthentication required`, `Reauth required`, …), `credentialPresent:false`, missing/removed credential state, `unauthorized` / `invalid_grant` error codes | some ignored → could reach `verified` | `expired` class (canonical `reauth_required`), never `verified` |
| `expiresIn` | ignored | canonical anchored duration: `0` is expired; positive without an anchor is `unknown` (`credential_expiry_unanchored`); absolute expiry wins |
| Identity proof | only `identityVerified === true` | canonical: explicit `false` wins; otherwise valid `verifiedAt` / `identityVerifiedAt` counts as proof; connected without proof is `connected`, never `verified` |
| Status `Expired` / `Configuration required` / `Unavailable` / `Blocked` | unrecognised → `unknown` | canonical expired / configuration-required / unavailable |
| Unknown expiry reasons | only invalid / clock missing | also `credential_expiry_missing`, `credential_expiry_unanchored` |

The one behavior change to an existing expectation is in `pluginConnectionState.test.js`: its parity test previously asserted the legacy "no expiry → Verified" delta. It now asserts both sides return `unknown` with reason `credential_expiry_missing`. The w408 canonical contract is unchanged.

### 2.3 Preserved independence and existing surfaces

- **Live verification is untouched.** `liveVerificationFor`, receipt validation/rejection, deduplication, `liveReceiptsFromCatalogSnapshot`, summary `liveVerifiedCount` / `liveVerifiedIds` / `acceptedLiveReceipts` are not modified by this task. A verified, expired or revoked connection never contributes a live receipt: the 5/40 baseline (docker, git, ollama, playwright, sqlite) stays exactly the same. Tested.
- **Catalog states are untouched.** `catalogState`, the catalog verification snapshot mapping (`configuration-required`, `blocked`/`missing`/`implemented-simulated`, `live-verified` with no runtime evidence → Unknown) and the implementation fallback are unchanged. Tested by row equality against a verified vs revoked connection.
- **Local-adapter states are untouched.** Enabled / Available / Configuration Required / Unavailable derivation from the health probe remains as before; `connectionState` is `null` for those rows.
- **Provider-only branches are unchanged.** With no chosen connection: configured provider → `available` (`oauth_flow_configured`), explicitly unconfigured → `configuration-required` (`provider_not_configured`), unknown flag → `unknown` (`provider_configuration_unknown`). These already agree in state class with the canonical `available` / `config_required` / `unknown` results; their existing pluginHealth reasons were kept. `oauth-flow` with no provider record still falls back to `configuration-required` (`oauth_flow_not_configured`).
- **Purity/determinism.** The canonical module is dependency-free pure ESM. `evaluatePluginHealth` still performs no I/O or clock read, does not mutate frozen inputs, and returns byte-identical output for identical inputs. `connectionState` is part of that deterministic output. All canonical strings are static allow-listed text; an unrecognised status / raw error code cannot leak through `connectionState` (tested).
- **No state ids added.** `PLUGIN_HEALTH_STATE_IDS` / labels / state counts keep the existing nine ids. Canonical revoked/reauth distinctions live in `connectionState` rather than new pluginHealth states.

## 3. Verification

| Command | Result |
| --- | --- |
| `node --test packages/shall-product/test/pluginHealthStateAlignment.test.js` | **7 tests, 7 pass, 0 fail** |
| `node --test packages/shall-product/test/*.test.js` | **1463 tests, 1463 pass, 0 fail** (includes the 7 new tests and the updated canonical parity test) |
| `node --test apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js` | **12 tests, 12 pass, 0 fail** (reads the pure evaluator; no runtime/UI edit) |
| `node --test packages/*/test/*.test.js apps/local-runtime/test/*.test.js` | see §3.1 |
| `node scripts/secret-scan.mjs` | see §3.1 |

### 3.1 Full suite and secret scan

- `node --test packages/*/test/*.test.js apps/local-runtime/test/*.test.js` → **tests 4045, pass 3980, fail 0, skipped 65, exit 0 (367.1s)** on the final code. An earlier full-suite run hit 2 unrelated parallel-load flakes in **`apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js`** (committed-evidence/temp-prefix checks, same class as the w408 flakes); those two files then passed **34/34 standalone** and the final full run passed clean. No plugin, connection, alignment or Health Center test failed in either run.
- `node scripts/secret-scan.mjs` → **passed: 1753 tracked text files, 0 findings** (scanner also covers untracked non-ignored files). `git diff --check` clean.

### 3.2 Coverage in the 7 new alignment tests

1. **Canonical→pluginHealth mapping:** all reachable canonical states (verified, expired, revoked, reauth_required, limited, available identity-unverified, config_required, unavailable, unknown) map to the expected existing state; `reason` and the exposed `connectionState` deep-equal an independent `derivePluginConnectionState` call; chosen-record `provider_configured_no_account`; catalog-only rows have `connectionState:null`.
2. **Missing expiry strictness:** active connected + identity verified + no expiry → `unknown` / `credential_expiry_missing` / provisional / recheck remedy; `credential.expiresAt:null`, `credential.expired:false`; without an explicit clock the reason stays missing-expiry; identity evidence alone does not verify; adding an expiry re-derives `verified`; invalid expiry → `unknown` / `credential_expiry_invalid`.
3. **Revoked / reauth / expired markers never Verified:** `revokedAt` (even unreadable), revoked status/credential/error aliases, reauth status aliases, reauth-before-expired precedence, missing/removed credential, `credentialPresent:false`, `invalid_grant`, `token_expired`, expired status, inclusive boundary and past expiry; all `row.state === 'expired'`, expected canonical reasons, reconnect remedy, liveVerification false; `credential.revoked/expired/needsReconnect` mirror canonical state.
4. **Expiry boundary + `expiresIn`:** `now === expiry` and +1ms expired, −1ms verified; anchored positive duration yields ISO `credential.expiresAt` and expires at the exact boundary; unanchored `expiresIn:0` expired with `expiresAt:null`; unanchored positive duration → `unknown` / `credential_expiry_unanchored`; absolute expiry wins over `expiresIn`; expiry with no explicit clock → `unknown` / `clock_required_for_expiry` / `expiryStatus:'unchecked'`.
5. **Live/catalog independence:** a verified vs revoked connection yields the same `liveVerifiedCount` 5 and `liveVerifiedIds`; `github.liveVerification.verified` false in both; all non-`github` rows deep-equal across both reports; local `git` live receipt still verified; `aws` stays configuration-required; local/catalog rows carry no `connectionState`.
6. **Provider-only parity:** configured / unconfigured / missing-flag provider outcomes and reasons; catalog-only report has no `connectionState` and no receipt-backed live count.
7. **Purity/determinism/secret-free canonical output:** deep-frozen input not mutated, two runs byte-identical, raw status/error text absent from `connectionState` output, `summary === connectionState.detail` for the canonical unknown row.

## 4. Limits / remaining work

- **SW-382-F2 is still open in the UI.** `apps/local-runtime/src/v3-client.js` still derives Health Center state with `pluginHealthConnectionExpired` / `derivePluginHealthRow` and does not import this evaluator or the canonical module. This task's scope excluded `v3-client.js` and `app.js`; no UI behavior changed. The real v3-client VM in `v7-p106-plugin-health-runtime.test.js` still reports `verified` for a past-expiry/revoked record while the pure evaluator reports the honest state; that finding remains the follow-up.
- **Pure evaluator is still unwired.** No route, host aggregate, or client import consumes `evaluatePluginHealth` yet. `row.connectionState` is an additive handoff for that future wiring.
- **Coarse pluginHealth vocabulary.** Revoked and reauth_required remain in the existing `expired` / "Authentication Expired" row class to avoid changing `PLUGIN_HEALTH_STATE_IDS`, labels and counts; the precise canonical state/label/reason is in `connectionState`. A UI that wants separate "Access Revoked" / "Reauthentication Required" chips must read `connectionState.state` (follow-up).
- **Provider-only branch not swapped to canonical.** It already agrees on state class and keeps its established reasons (`oauth_flow_configured`, etc.); only chosen connection records go through the canonical derivation. `oauth-flow` with no provider record keeps its catalog/implementation fallback.
- **Connection selection and scope display remain local.** `chooseConnection` / `connectionStatusFacts` still decide which record and which missing-scope list is shown; the canonical module is connection-scoped and does not select records. Selection marker aliases were aligned with canonical where cheap (status separators, reauth aliases, limited-access status).
- **Fixture-tested only.** No real vendor network, real credential, live browser run, or production deployment was performed. `node tests` are pure Node. Full-suite counts and any known unrelated flakes are listed in §3.1.
