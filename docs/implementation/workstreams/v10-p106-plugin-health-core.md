# V10 P1-06 — Plugin Health pure core (SW-305)

**Status:** BUILT · FIXTURE_TESTED (20/20) · full core suite green · secret scan green · NOT MERGED / NOT PUSHED
**Task:** SW-305 / P1-06 · **Branch:** `swarm/v10-p106-plugin-health-core` · **Base:** `9084312`
**Worktree:** `.worktrees/worker-305-plugin-health-core` · **Owner:** `w305-plugin-health-core` (reports to `lead`; never merges/pushes)
**Scope:** new files only — `packages/shall-product/src/pluginHealth.js`, `packages/shall-product/test/pluginHealth.test.js`, this document.
**As of:** 2026-12-23 (Asia/Dubai)

> **Headline:** a dependency-free, deterministic, no-I/O evaluator over the **real 40-entry catalog**. It produces the nine canonical states, keeps **Verified OAuth identity separate from Live verified capability**, and computes live verification only from explicit action-scoped evidence receipts (**5/40 baseline** via a helper, never hardcoded, never incremented by connections, health probes or fixtures). Missing/failed sources become Unknown for only the dependent rows; error strings are redacted end to end.

## 1. Files

| File | Purpose |
| --- | --- |
| `packages/shall-product/src/pluginHealth.js` | New pure evaluator: state derivation, independent implementation/live-verification columns, scope/expiry/revocation facts, per-row scoped actions + risk/cost, last success/failure/check, remedies, source isolation, redaction, priority-wave metadata. |
| `packages/shall-product/test/pluginHealth.test.js` | New — 20 node:test cases over `CATALOG_ENTRIES` (real catalog, no synthetic 40-row stand-in). |
| `docs/implementation/workstreams/v10-p106-plugin-health-core.md` | This handoff. |

No other file is edited. No runtime/UI wiring, no route, no manifest/lockfile, no new dependency, no network or filesystem access in the core.

## 2. Exported API

```js
import {
  PLUGIN_HEALTH_SCHEMA_VERSION,            // 1
  PLUGIN_HEALTH_KIND,                      // 'shall.plugin-health'
  PLUGIN_HEALTH_STATE_IDS,                 // canonical id order
  PLUGIN_HEALTH_STATE_LABELS,              // id -> canonical label
  PLUGIN_HEALTH_IMPLEMENTATION_KINDS,      // kind -> column label
  PLUGIN_HEALTH_REMEDY_KINDS,              // enable/connect/reconnect/configure/permission/recheck/none
  PLUGIN_HEALTH_SOURCE_IDS,                // health/installed/connections/operations/liveEvidence/implementation
  PLUGIN_HEALTH_WAVES,                     // frozen wave id lists (1,2,3)
  pluginHealthWave(id),                    // 1 | 2 | 3 | 4 (remaining)
  redactSecrets(value, maxLength = 500),   // bounded, credential-shaped text -> '[redacted]'
  liveReceiptsFromCatalogSnapshot(catalog),// real catalog live snapshot -> explicit receipts (5)
  evaluatePluginHealth(input),             // reports
} from '../src/pluginHealth.js';
```

Canonical state ids and labels (exact strings):

| id | label |
| --- | --- |
| `available` | Available |
| `enabled` | Enabled |
| `connected` | Connected |
| `verified` | Verified |
| `limited` | Limited Access |
| `expired` | Authentication Expired |
| `configuration-required` | Configuration Required |
| `unavailable` | Unavailable |
| `unknown` | Unknown |

### `evaluatePluginHealth(input)`

All inputs except `catalog` are optional. The evaluator never reads the wall clock; `now` is an explicit input used only for credential-expiry comparisons. Invalid `now` throws `TypeError`; invalid catalog entries are counted (`summary.invalidCatalogEntries`) and skipped so the rest still evaluates. A throwing/malformed row is caught per row (`reason: 'row_evaluation_failed'`).

| Input | Shape |
| --- | --- |
| `catalog` | Array of real catalog entries (`packages/shall-plugins/src/catalog.js` `CATALOG_ENTRIES`, 40). |
| `now` | ISO string, epoch ms or `Date`. Required for any expiry timestamp to be judgeable; absent now → an integration with an expiry timestamp becomes Unknown (`clock_required_for_expiry`). |
| `health` | `{ records: { [id]: adapterStatusRecord } }` (the real `GET /api/v1/plugins/adapters/status` payload can be passed; `records` is read) or array/map; or `{ ok:false, error }`. Record: `{ enabled, installed, checkedAt, health: { ok:true, data } \| { ok:false, error:{ code, message, remedy } }, state? }`. |
| `installed` | `{ plugins: [{ id, enabled, installed? }] }` (real `GET /api/v1/plugins` payload can be passed) or array/map; or `{ ok:false, error }`. Fallback for local enabled state when the health record does not carry `enabled`. |
| `connections` | `{ connections: [connectionRecord], providers: [{ providerId, configured }] }` (the real `GET /api/v1/plugins/connections` payload can be passed) or a connections array; or `{ ok:false, error }`. |
| `operations` | `{ records: { [id]: { lastSuccess, latestFailure, lastCheck } } }` or array/map; or `{ ok:false, error }`. Only supplied facts are shown. |
| `liveEvidence` | `{ receipts: [receipt] }` or receipt array; or `{ ok:false, error }`. See §4. |
| `implementation` | `{ records: { [id]: { kind, label?, detail?, runtimeWired? } } }` or array/map; or `{ ok:false, error }`. Kinds: `local-adapter`, `oauth-flow`, `credential-gated`, `declared`, `not-implemented`, `unknown`. String shorthand (`'local'`, `'oauth'`, `'credential'`) is accepted. |

A raw array source is treated as `ok:true`. A source with `{ ok:false, error }` is an explicit source failure: dependent rows become Unknown with a redacted `sourceIssue`; other rows continue. An omitted source acts as missing for rows that need it (also Unknown, never Available).

The host may pass the real endpoint payload shapes directly:
- `/api/v1/plugins/catalog` → its `entries`/`catalog` → `catalog`.
- `/api/v1/plugins/adapters/status` → `health`.
- `/api/v1/plugins` → `installed` (only `id`/`enabled` are read; `manifest`/`config` are never copied to output).
- `/api/v1/plugins/connections` → `connections`.

## 3. Per-row / summary output (whitelisted fields only)

Each `report.rows[i]` (catalog order, all 40 present):

- identity: `id`, `catalogId`, `name`, `group`, `groupLabel`, **`wave`** (1–4);
- **state**: `state` (canonical id), `stateLabel` (canonical label), `reason` (machine-readable), `summary` (human sentence);
- `remedy`: `{ kind, label, steps[] }` (static guidance — nothing executes);
- **independent columns**: `implementation` (`kind`, `label`, `detail`, `runtimeWired`, `evidence: explicit|health-record|connection-record|none`) and `liveVerification` (`status: verified|not-verified|unknown`, `verified` boolean **from receipts only**, `label`, `detail`, `verifiedAt`, `receiptId`, `actionId`, `receiptCount`); `catalogVerification` preserves the snapshot claim separately (`state`, `label`, `asOf`) and is never used for the count;
- **scoped actions**: `scopedActions[]` — every declared catalog action with `id`, `title`, `description`, `access` (`read-only`), `allowed` (true only for `access:'read'`), `risk` (`low`), `cost` (catalog `cost`), `params[]`; `primaryAction` is the catalog primary action; row-level `accessLevel`, `risk`, `riskNote`, `cost`, `costNote`;
- **account/scopes**: `account` (label from account displayName/username/email/subject, status, `identityVerified`, date, connectionId, isDefault), `connectionCount`, `scopes` (`requested`, `granted`, `missing`, `partial`, `status: full|partial|unknown`);
- **credential**: `credential` (`state`, `expiresAt` ISO, `expired`, `revoked`, `needsReconnect`) or null;
- **evidence/facts**: `health` (`ok`, `code`, redacted `message`/`remedy`), `installed` (`installed`/`enabled` booleans or null), `lastSuccess`, `latestFailure` (redacted message/remedy), `lastCheck`, `sourceIssue` (`{ source, message }` only when the state/field is limited by that source);
- no raw records, config, manifest, token, request body or arbitrary fields are copied.

`report.summary`:

```js
{
  total: 40,
  invalidCatalogEntries: 0,
  stateCounts: { available, enabled, connected, verified, limited, expired, 'configuration-required', unavailable, unknown },
  implementationCounts: { 'local-adapter', 'oauth-flow', 'credential-gated', declared, 'not-implemented', unknown },
  waveCounts: [8, 9, 4, 19],
  liveVerifiedCount: 5, liveVerifiedTotal: 40, liveVerifiedIds: [...],
  liveVerifiedLabel: '5/40 live verified',
  acceptedLiveReceipts, rejectedLiveReceipts: [{ index, receiptId, reason }],
}
```

Top level also has `schemaVersion`, `kind`, `asOf` (explicit `now` as ISO, else null), `catalogCount`, `sources: [{ source, status: ok|error|missing, error|null }]`.

## 4. Live verification rules (5/40 baseline, never inflated)

`liveVerifiedCount` is the number of distinct catalog integrations with at least one **valid explicit live evidence receipt**. It never counts catalog flags, connections, account identities, local health-check successes or fixtures.

A receipt is valid only when all apply:

1. object with non-empty `id` (or `receiptId`);
2. **`kind === 'live'`**, **`live === true`**, **`outcome === 'passed'`**;
3. not `fixture`/`simulated`/`mock` (`fixture:true` etc. or a fixture/simulated/mock `source` is rejected as `fixture_never_counts`);
4. `integrationId` (or `pluginId`) resolves to a catalog entry;
5. `actionId` is declared in that entry's `actions[]` (action-scoped capability, not just an account);
6. non-empty `evidence` text;
7. valid `verifiedAt` (or `at`).

Rejected receipts are listed only as `{ index, receiptId, reason }` in `summary.rejectedLiveReceipts`; their evidence text is not echoed. Duplicate valid receipts for one integration increase `acceptedLiveReceipts` but not `liveVerifiedCount`.

`liveReceiptsFromCatalogSnapshot(catalog)` maps only real entries with `verification.state === 'live-verified'`, `verification.liveVerified === true`, a valid primary action, non-empty dated evidence and `asOf` into receipts of the canonical shape. On the real catalog this returns **exactly 5**: `docker`, `git`, `playwright`, `sqlite`, `ollama` (in catalog order). The evaluator does not call this helper implicitly — the caller must pass `liveEvidence`. Without receipts the count is **0/40**, even while the catalog flags five live-verified rows; those rows remain in the independent `catalogVerification` field and in state derivation only as snapshot context (a live-verified snapshot without current runtime evidence becomes Unknown, not Available).

`liveVerification.verified` is per-row receipt-backed. `account.identityVerified === true` with state `Verified` means the **OAuth account identity** was verified; it does **not** make `liveVerification.verified` true and does not change the count. Tests assert connected/verified OAuth accounts and fixture receipts leave the count at 5.

## 5. State derivation (one canonical state per row)

Precedence and facts:

1. **Local adapter rows** (explicit implementation `local-adapter`, or a health record exists, or no conflicting evidence and every catalog auth kind is `none`):
   - health source error/missing → **Unknown** with sourceIssue `health`;
   - no health record / malformed record / missing or non-boolean `health.ok` → **Unknown**;
   - `health.ok:false` + `configuration_required` (or state hint configuration-required) → **Configuration Required**;
   - `health.ok:false` + auth/credential error code → **Authentication Expired**; missing-tool/dependency (or blocked/missing hint) → **Unavailable**; other health failure → **Unavailable**;
   - `health.ok:true` + enabled true → **Enabled**; + enabled false → **Available**; + unknown enabled state → **Unknown** (`enabled_state_missing`; `installed:false` counts as not enabled). The health record's `enabled` wins; installed registry is the fallback.
2. **Connection-holding rows** (non-local) when `connections` is readable:
   - An active connection (not `Disconnected`) is selected: `isDefault` first, then connected, limited, reconnect-required, else first.
   - Credential/revocation first: `revoked:true` / status `Revoked` / credentialState `revoked`; `needsReconnect:true` / status `Reconnect required`; credentialState `expired|missing|removed`; `credentialPresent:false`; error codes `credential_expired|credential_missing|reconnect_required|refresh_failed|token_expired|invalid_grant|credential_revoked|unauthorized`; or an explicit expiry `credentialExpiresAt` / `expiresAt` / `credentials.expiresAt` that is **<= now** → **Authentication Expired**. A future expiry leaves the connection state. Invalid expiry → **Unknown**; expiry with no explicit `now` → **Unknown** (`clock_required_for_expiry`).
   - Partial grant: non-empty `missingScopes`, or `missingScopes` computed from `requestedScopes` minus `grantedScopes`, or `Connected · Limited` → **Limited Access**.
   - Status `Connected` (or the limited form only when no missing details are known) + `identityVerified === true` → **Verified**; without identity verification → **Connected**.
   - Missing/unrecognized status → **Unknown**.
3. **Provider flow, no active account** (connections readable):
   - `configured:true` → **Available** (connect an account; not Connected);
   - `configured:false` → **Configuration Required**;
   - missing/non-boolean `configured` → **Unknown**;
   - an explicit `oauth-flow` implementation with no provider record → **Configuration Required** (`oauth_flow_not_configured`).
4. **Catalog fallback** (credential-gated/declared facts, or connection-independent rows):
   - catalog `configuration-required` → **Configuration Required**;
   - catalog `blocked` / `missing` / `implemented-simulated` → **Unavailable**;
   - implementation `not-implemented` → **Unavailable**;
   - catalog `live-verified` with no current runtime health record or connection → **Unknown** (`no_runtime_evidence`) — a prior snapshot is not current availability;
   - missing/unreadable verification → **Unknown**.

**Source-failure isolation** (all other rows still computed):

| Source failure / missing | Rows forced Unknown |
| --- | --- |
| `health` error/missing; missing/malformed health record, missing health result | local adapter rows only |
| `connections` error/missing | `oauth-flow` rows, plus unknown-implementation rows with OAuth/app auth capability |
| `installed` error when enabled cannot be determined from the health record | that local row only (`enabled_state_missing` with redacted source issue) |
| `operations` error/missing | never changes state; history fields become null |
| `liveEvidence` error/missing | never changes state; `liveVerification.status = 'unknown'`, count 0 |
| `implementation` error/missing | never forces a state; implementation column degrades to derived/`unknown` |
| one malformed health record / health result | that row only |

`sourceIssue` is only a pointer to an unreadable limitation (also for invalid expiry/unknown status); state is still the canonical `unknown` in those cases.

## 6. Guided remedies

| State | `remedy.kind` |
| --- | --- |
| Available (local) | `enable` — open Installed, review permissions, enable, Recheck |
| Available (OAuth provider configured, no account) | `connect` — open Connections, authorize in the system browser, Recheck |
| Enabled | `none` |
| Connected (identity not verified) | `connect` — review the account, reconnect to verify identity, Recheck |
| Verified | `none` |
| Limited Access | `permission` — review missing scopes (listed in steps), reconnect with all requested scopes, Recheck |
| Authentication Expired | `reconnect` — open Connections, reconnect, Recheck (never display a token) |
| Configuration Required | `configure` — use the local health remedy when present, otherwise review prerequisites; never paste a secret into chat/fixture |
| Unavailable | `configure` — local health remedy or review requirements/dependencies, fix the dependency, Recheck |
| Unknown | `recheck` — recheck the source/issue, confirm the source is reachable, do not treat missing data as Available or live verified |

Every remedy is static data; the core never calls a route, starts OAuth or performs a repair. `steps[]` are non-empty for all kinds except `none`.

## 7. Redaction

`redactSecrets` (and every error/failure/health/sourceIssue/account-column write) handles:

- PEM private-key blocks, `{...}` structured payloads → omitted;
- URL userinfo, URL query/fragment → `[redacted]` / `[link details omitted]`;
- `Bearer`/`Basic` values and sensitive `key=value`/`key: value` pairs (tokens, secrets, api keys, authorization, cookies, session ids, code verifier, password, private key, credential, signature, state, code, etc.);
- well-known provider token prefixes (GitHub fine-grained/classic, GitLab, Slack, OpenAI/Stripe-style, Google `AIza`/`ya29`, AWS `AKIA`/`ASIA`, npm, Hugging Face, DigitalOcean, PyPI, SendGrid, …), JWTs (`eyJ...`), and long opaque letter+digit strings (≥32 chars);
- input is capped (4000 chars) before regex processing; output capped to the requested max (default 500).

Only allow-listed scalar fields are copied from supplied records; config/manifest/token bodies are never spread. Tests inject credential-shaped failure messages (latestFailure, health error, source error, remedy), assert none of the secret substrings appear anywhere in `JSON.stringify(report)`, and assert the redaction marker and readable error code remain.

## 8. Verification

| Command | Result |
| --- | --- |
| `node --test packages/shall-product/test/pluginHealth.test.js` | **20 tests, 20 pass, 0 fail** |
| `node --test packages/shall-product/test/*.test.js` | **929 tests, 929 pass, 0 fail** |
| `node --test packages/*/test/*.test.js apps/local-runtime/test/*.test.js` | **tests 2895, pass 2848, fail 0, skipped 47, exit 0** (the opt-in live E2E files are in the skips) |
| `node scripts/secret-scan.mjs` | **passed: 1448 tracked text files, 0 findings** (includes this doc, both new source files and the new test) |

Coverage in the 20 new tests:

1. exported canonical states/labels/sources/remedy kinds/implementation labels and real-wave counts **8/9/4/19** (waves never hide rows);
2. real 40-entry baseline: 5/40 live receipts exactly, 5 Available / 34 Configuration Required / 1 Unavailable, implementation counts 7 local + 8 OAuth-flow + 25 credential-gated, per-row independent columns;
3. every row's scoped actions/access/allowed/risk/cost/params match the real catalog (primary action included);
4. catalog-only fail-closed: **no Available**, **no live verified** without receipts, 0/40 count even though 5 catalog flags exist; all sources missing;
5. Available vs Enabled (health + explicit enabled flag; installed registry fallback; installed-source failure isolation);
6. Connected vs Verified; OAuth identity verification does not make live verification and does not raise the count;
7. partial grants → Limited Access (explicit missing, computed requested-minus-granted, limited status, permission remedy; full grant returns Verified);
8. Authentication Expired: reconnect required, expired credential timestamp (past/equal/future), missing explicit clock → Unknown, revoked flag/status, removed credential state, refresh failure error, invalid expiry → Unknown;
9. Configuration Required and Unavailable from local health, provider configured=false, catalog config-required/blocked/missing/implemented-simulated, implementation not-implemented;
10. Unknown: missing/malformed health record, missing enabled state, provider configured flag missing, live-verified catalog with no current runtime evidence, unrecognized connection status;
11. all live-evidence receipt acceptance/rejection reasons (`fixture_never_counts`, `kind_not_live`, `not_explicitly_live`, `outcome_not_passed`, `action_not_declared`, `missing_evidence`, `invalid_verified_at`, `missing_receipt_id`, `unknown_integration`, `missing_action`), duplicates count once per integration, failed receipt source = Unknown column/count 0;
12. verified OAuth connections + fixture receipts never raise 5/40; verified connections with no receipts = 0/40;
13. source isolation: health failure (7 local Unknown, 33 others still evaluated), connections failure (8 OAuth-flow Unknown, locals/credential rows unaffected), malformed single record, operations failure (history null only, state unaffected);
14. every state's remedy kind; all 7 kinds exercised, steps present except `none`;
15. direct redaction shapes + end-to-end report secret-leak assertions (Bearer, api keys, JWT, PEM, URL credentials, GitHub/AWS/OpenAI-style tokens);
16. lastSuccess survives latestFailure; latestFailure redacted; local health-failure fallback; lastCheck from health checkedAt or operations; independent timestamps;
17. determinism (byte-identical results), deep-frozen non-mutation, implementation-map key-order independence, catalog ordering, explicit `now` only; invalid `now`/catalog throws;
18. invalid catalog entries counted/skipped (40 rows still);

## 9. Scope boundaries / remaining work

- **Pure core only.** No runtime wiring, UI, aggregator, route, storage or network call was added. The existing `v7-p106-plugin-health.md` UI remains untouched in this branch. Wiring the core into the host is a follow-up.
- **Host must supply facts.** `health`, `installed`, `connections`, `operations`, `implementation` and `liveEvidence` are all inputs. The mapping from the host's actual routes to these source envelopes is intentionally thin and documented above, but not implemented here.
- **Receipts must be explicit.** Without a receipt ledger (or the snapshot helper) the count is 0/40; the real snapshot produces exactly 5/40. A snapshot receipt is evidence of the catalog's dated verification, not a fresh vendor call; this core never performs a call. The 35 config-required rows remain config-required.
- **No new live claims.** Local health `ok:true` does not make an integration live verified; account identity verification does not either. Fixture OAuth states/live fixture receipts never increment the count. No actual vendor credentials, network requests or live actions were run for this core.
- **No persistence.** `lastSuccess`/`latestFailure`/`lastCheck` are only as good as supplied `operations`; when the runtime has no persistent history they are null (Unknown). The core does not invent timestamps.
- **No expiry policy invention.** Expiry is compared only when `now` is explicitly supplied; without `now` the affected row is Unknown. Revocation is represented in the existing canonical set as **Authentication Expired** (reconnect remedy) because no separate Revoked state is canonical.
- **Heuristics when implementation flags are absent.** A health record implies local-adapter derivation; a connection/provider record implies oauth-flow derivation; authMethods with only `none` is treated as local. These are fallbacks for missing flags and are marked `evidence: 'health-record'|'connection-record'|'none'`, never `explicit`; production wiring should pass explicit flags.
- **Test fixture caveat.** Credential-shaped strings in the test are synthetic and assembled from parts at runtime; they are not secrets and were added only to exercise redaction. The secret scan is clean.

## 10. Handoff

- Branch `swarm/v10-p106-plugin-health-core`, base `9084312`, scoped commit adds only the 3 new files listed in §1.
- Lead: review and merge when ready. Do not describe the runtime/UI as wired to this core yet; the deliverable is a pure evaluator + tests + this handoff.
- Re-run:
  - `node --test packages/shall-product/test/pluginHealth.test.js`
  - `node --test packages/shall-product/test/*.test.js`
  - `node --test packages/*/test/*.test.js apps/local-runtime/test/*.test.js`
  - `node scripts/secret-scan.mjs`
- Note: the full suite's bundle-updater test writes its evidence report (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`) as a side effect in this worktree; that timestamp-only change is restored before the scoped commit and is not part of this task.
