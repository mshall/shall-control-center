# V7.1 P1-06 / SW-424 — v3-client Health Center canonical credential state (fixes SW-382-F2)

> **Status:** **BUILT · FIXTURE_TESTED** — **5/5 new tests**, plugin-health cluster **52 pass / 0 fail / 1 opt-in live e2e skipped**, full suite and secret scan recorded below. **NOT MERGED / NOT PUSHED** (lead integrates).
> **Task:** SW-424 / P1-06 / H05 · **Branch:** `swarm/v7-p106-plugin-ui-canonical-state` · **Base:** `8425a32695170b8e9edfd6f296f8b5d559b52a8d`
> **Worktree:** `.worktrees/worker-424-plugin-ui-f2` · **Worker:** `w424-plugin-ui-f2`
> **Fixes:** **SW-382-F2** — Health Center reported an expired/revoked connection as Verified.
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Evidence:** `reports/evidence/v7-p106-plugin-health-ui-canonical-2026-12-23.json`
> **Labels:** BUILT · FIXTURE_TESTED · REAL_RUNTIME_ROUTES · REAL_CLIENT_VM · PARITY_CHECKED

> **Headline:** the real `v3-client.js` Health Center now derives the chosen connection with the canonical connection-state rules — inclusive expiry boundary, revoked, reauth-required, missing/invalid/unclocked expiry → Unknown — and maps the result onto the existing nine pluginHealth rows exactly like the aligned `evaluatePluginHealth`. Expired, revoked and reauth-required rows can never be Verified. The receipt-backed/catalog **5/40** live-verified count and its separation from account identity are unchanged.

## 1. Files

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | **Updated** — canonical connection-state mirror (marked region), `pluginHealthNowMs` explicit clock read, `pluginHealthChooseConnection` selection normalized to the evaluator order, `derivePluginHealthRow` chosen-connection branch mapped from the canonical derivation, provider-only missing `configured` flag → Unknown, `connectionState` on each row, precise canonical label chip + `data-plugin-health-canonical-state` / `-reason` markers, honest legend wording, old `pluginHealthConnectionExpired` helper reduced to a delegating wrapper. |
| `apps/local-runtime/test/v10-p106-plugin-health-ui-canonical.test.js` | **NEW** — 5 tests: differential parity against the canonical module over the full marker/boundary matrix plus a seeded 1500-combination sweep; real temp runtime routes → real v3-client VM for Verified / Limited / runtime-produced Expired and 5/40 separation; 24 revoked / reauth / expired / missing-expiry / invalid-expiry / status / identity variants with evaluator agreement; injected-clock inclusive boundary re-derivation; source invariants. |
| `apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js` | **Minimal F2-only update** — the defect assertion block is flipped to expect the fixed behaviour (expired / revoked, never Verified), plus its title/comment/evidence status. No other assertion in the file changed. |
| `apps/local-runtime/test/v7-p106-plugin-health.test.js` | **Minimal fixture fix** — the `connection()` fixture helper now defaults `credentialExpiresAt` to a future timestamp (explicit overrides still win). Canonical rules require missing expiry → Unknown; the real lifecycle always writes `credentialExpiresAt` on a Connected record. No assertion changed. |
| `docs/implementation/workstreams/v7-p106-plugin-health-ui-canonical.md` | This handoff. |
| `reports/evidence/v7-p106-plugin-health-ui-canonical-2026-12-23.json` | Machine-readable evidence for this fix. |

**Untouched:** `apps/local-runtime/src/app.js`, routes, manifests, lockfiles, migrations, catalog data, `packages/shall-product/src/pluginConnectionState.js`, `packages/shall-product/src/pluginHealth.js`, connection lifecycle, existing w382 evidence. No new dependency, no new route, no new browser import.

## 2. Why a mirror instead of an import

`v3-client.js` is served as one explicit `/v3/client.js` asset from a hard-coded `readFileSync` in `app.js`; only the `/v3/*` module paths listed there are served. Importing `packages/shall-product/src/pluginConnectionState.js` in the browser would need an `app.js` route + public-path entry, which is **out of scope** (no `app.js`). The client therefore contains a marked copy of the dependency-free canonical derivation:

```
// >>> pluginHealth canonical connection-state mirror ...
// <<< pluginHealth canonical connection-state mirror
```

The mirror is behaviourally identical: same state ids/reasons/labels/details/remedies, marker tables, precedence, inclusive boundary, `expiresIn` anchoring, provider-fact rules, 13-field whitelist. Drift is prevented by the new **differential parity test**, which loads the marked region in a VM and deep-equals it against `derivePluginConnectionState` for every enumerated branch, invalid-`now` TypeError, and 1500 seeded combinations. Any future canonical change fails that test until the mirror is updated in lockstep.

## 3. State mapping (same as aligned `evaluatePluginHealth`)

`derivePluginHealthRow` now calls `pluginHealthCsDerive(chosen, { now: pluginHealthNowMs() })` once. `pluginHealthNowMs()` does an explicit `Date.now()` read at derive time (non-finite → `null` → clock-required Unknown); nothing is cached.

| Canonical `connectionState.state` | Row `state` | Row `stateLabel` | Precise canonical label (`row.connectionState.label`) |
| --- | --- | --- | --- |
| `verified` | `verified` | Verified | Verified |
| `expired` | `expired` | Authentication Expired | Authentication Expired |
| `revoked` | `expired` | Authentication Expired | **Access Revoked** |
| `reauth_required` | `expired` | Authentication Expired | **Reauthentication Required** |
| `limited` | `limited` | Limited Access | Limited Access |
| `available` + `identity_not_verified` | `connected` | Connected | Available |
| `available` + `provider_configured_no_account` | `available` | Available | Available |
| `config_required` | `configuration-required` | Configuration Required | Configuration Required |
| `unavailable` | `unavailable` | Unavailable | Unavailable |
| `unknown` | `unknown` | Unknown | Unknown |

The nine pluginHealth state ids/labels and the state filter counts are unchanged (no new state id). The exact canonical state is exposed additively as `row.connectionState` (13 whitelisted fields: `state,label,reason,detail,canReconnect,remedy,provisional,revoked,expiresAt,expiryStatus,evaluatedAt,verifiedAt,lastCheckedAt`) and in the DOM as `data-plugin-health-canonical-state` / `data-plugin-health-reason`; where `connectionState.label` differs from `stateLabel` (Access Revoked / Reauthentication Required) the precise label is rendered as a second chip (`data-plugin-health-canonical-label`).

### Strictness changes that close F2

- **Expiry is checked against the explicit derive-time clock** with an inclusive boundary (`now >= expiry` is expired). A runtime Connected record with `expiresIn:0` → past `credentialExpiresAt` is now **Authentication Expired**, never Verified.
- **Revocation markers win over everything:** `revoked:true`, any non-empty `revokedAt`, status aliases, `credentialState:'revoked'`, `errorCode:'credential_revoked'` → `expired` row with canonical `revoked` / **Access Revoked**.
- **Reauthentication-required markers** (`needsReconnect`, status aliases, missing/removed credential state, `credentialPresent:false`, reconnect/unknown error codes) → `expired` row with canonical `reauth_required` / **Reauthentication Required**, never Verified.
- **Missing, invalid, unanchored or unclocked expiry → Unknown** (`credential_expiry_missing` / `_invalid` / `_unanchored` / `clock_required_for_expiry`) — identity verification alone no longer reaches Verified; `expiresIn` is anchored to the credential timestamp (never to `now`); absolute expiry fields keep the canonical first-present-wins order.
- **Limited is checked after expiry** (aligned precedence); `missingScopes` ∪ requested-minus-granted is used for the canonical scope count.
- **Identity proof** follows the canonical rule (`identityVerified:false` wins; valid `verifiedAt`/`identityVerifiedAt` counts as proof).
- **Provider-only rows** with a missing/non-boolean `configured` flag are **Unknown** (matching `provider_configuration_unknown`), not a guessed Configuration Required.

## 4. Live receipts and honesty

- The client's **5/40** KPI is still the dated catalog snapshot count (`verification.liveVerified === true` over the real 40-entry catalog), labelled "live verified by the catalog snapshot"; it is unaffected by connection state or identity verification. New tests assert exactly the five ids (`docker, git, ollama, playwright, sqlite`) before and after fixture connections and for every variant, and that no OAuth/connected row is `verification.live`.
- `Verified` (account identity + valid future expiry) remains separate from live capability verification; the 5/40 count never moves because of a connection, an identity, or an expired/revoked credential.
- The legend now states that Verified requires a valid future expiry at check time and a verified identity, and that expired / revoked / reauth-required / missing- or unreadable-expiry credentials never show Verified.
- No raw record text is copied: `connectionState` is the canonical static-string/whitelist result; the row summary uses `connectionState.detail`; account/scopes/operation fields remain redacted as before.

## 5. Verification

| Command | Result |
| --- | --- |
| `node --test apps/local-runtime/test/v10-p106-plugin-health-ui-canonical.test.js` | **5 tests, 5 pass, 0 fail** (~25 s) |
| `node --test apps/local-runtime/test/v7-p106-plugin-health*.test.js` | **53 tests, 52 pass, 0 fail, 1 skipped** (the opt-in live e2e is skipped) |
| `node --test apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js` | **12/12 pass** (F2 block now asserts Authentication Expired / revoked) |
| `node --test apps/local-runtime/test/v7-p106-plugin-health.test.js` | **6/6 pass** (fixture expiry default applied) |
| `npm test` | see §5.1 |
| `node scripts/secret-scan.mjs` | see §5.1 |
| `git diff --check` | clean |

### 5.1 Full suite and secret scan

- **`npm test` (final tree)** → **exit 1 — 26 workspaces, 4173 tests, 4101 pass, 5 fail, 67 skipped**.
  - **3 pre-existing failures reproduce identically at base `8425a326`** (detached temp worktree + root `node_modules`: the three failing files → 21 tests, 18 pass, 3 fail): `v10-r01-real-source-manifest.test.js` compares the committed manifest branch `swarm/v10-r01-…` with the current branch name; `v10-r05-additional-fault-evidence.test.js` compares a committed `apps/local-runtime/src/app.js` fingerprint (994446 vs 995342 bytes; app.js untouched here); `v7-p007-readiness-fixes-independent.test.js` still expects pre-w409 in-memory readiness history (`checkNumber` 5 vs 1). None reads or exercises this task's `v3-client.js` change.
  - **2 additional load-dependent flakes** on this run only: `v10-r03-synthetic-portfolio-rehearsal.test.js` (`remainingSamePrefixEntries: 1`, "committed evidence report matches the fresh rehearsal observation" + "contains no absolute host paths"); this known transient was also recorded in the w382/w412 full-suite notes. The file **passes 20/20 standalone** on the final tree.
  - A first full-suite run before the final two-line canonical-label condition had only the same 3 base failures: **4173 tests, 4103 pass, 3 fail, 67 skipped, exit 1**. No plugin-health, connection, UI or new-test failure in either run.
  - The suite's known side effect (`reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamp refresh) was restored; no other file was changed by the runs.

**`node scripts/secret-scan.mjs`** → **passed: 1803 tracked text files, 0 findings** (after staging the scoped files; re-run after the final doc edit).

### 5.2 Coverage in the 5 new tests

1. **Differential parity** — enumerated marker/expiry matrix (Verified/identity rules; limited variants; boundary ±1 ms; expiry source precedence; `expiresIn` anchored/unanchored/zero/negative; expired/reauth/revoked marker families; status buckets; missing/unrecognised/disconnected/missing-status with provider facts; null/non-object/array records; invalid `now`), 1500 seeded combinations, whitelist keys, determinism, frozen-input non-mutation, secret-free output.
2. **Real runtime + real client VM** — temp `createApp` + temp SQLite/dataDir, real `/api/v1/plugins/{catalog,adapters/status,connections}`, `/api/v1/plugins`, real begin/callback routes with injected verify hook and memory vault; GitHub verified, GitLab limited, Gmail runtime-produced Expired (`status Connected` + past `credentialExpiresAt`); client rows/connectionState/reasons match the canonical evaluator; 5/40 live ids and labels unchanged.
3. **24 variants** — revoked flags/timestamps/states/errors/statuses; reauth needsReconnect/status/missing-removed credential/credentialPresent/error codes; expired states/errors/status/past expiry; missing and invalid expiry; unrecognised/missing status; identity unverified; limited/config/unavailable statuses. Each is never Verified, exposes the exact canonical state/label/reason, matches the evaluator, and keeps 5/40.
4. **Inclusive expiry boundary with an injected VM clock** — `now === expiry` × expired, `boundary−1` → verified, `boundary+1` → expired, later `getModel()` re-derivation makes no new fetch; live count stays 5.
5. **Source invariants** — mirror markers exist, `derivePluginHealthRow` calls `pluginHealthCsDerive(chosen, { now: pluginHealthNowMs() })`, no unserved import, old helper delegates to the derivation.

## 6. Limits / remaining work

- **Client mirror is a copy.** The browser only receives the explicit `/v3` assets, and `app.js` is out of scope. The parity test is the drift guard; canonical changes require updating the marked client region.
- **Clock is read at derive time, not on a timer.** `buildPluginHealthModel()` re-derives on each render (including filter/search repaint and Recheck); there is no background timer/poll. A credential that expires while the page sits idle stays Verified until the next render or Recheck. Unknown is always provisional and re-derived.
- **The client still computes its own 40-row model**; the pure `evaluatePluginHealth` report is not wired to a route (G2 unchanged). The client's 5/40 remains the dated catalog-snapshot count, not a fresh live measurement or receipt evaluation.
- **Revoked markers are not emitted by the current connection lifecycle** (`credentialState` hydrates to valid/expired/removed); revoked/reauth variants in tests mutate cloned real-shape records. Missing/invalid expiry records are cloned mutations; the real runtime `expiresIn:0` and `Reconnect required` paths are real.
- **VM only** — the real `v3-client.js` source runs in a Node VM with DOM/fetch mocked; no browser screenshot/layout/a11y claim. No vendor network, no real credential, no plugin action invoked.
- **F2 fixed; P1-06 not declared fully wired.** G1/G2/G3 from the w382 validation are unchanged; an aggregate plugin-health API route and client bundle reuse of the canonical module remain follow-ups.
- The historical `reports/evidence/v7-p106-plugin-health-runtime-2026-12-23.json` is left as the w382 validation record (it recorded F2 as open); the fix evidence is this file's evidence JSON and the flipped F2 regression test.

## 7. Handoff

- Branch `swarm/v7-p106-plugin-ui-canonical-state`, base `8425a326`, worktree `.worktrees/worker-424-plugin-ui-f2`.
- Scoped commit: `v3-client.js`, the new test, the F2 block of the runtime test, the two-line fixture expiry default in the UI test, this doc, the new evidence JSON. No merge/rebase/push by this worker.
- Re-run: `node --test apps/local-runtime/test/v10-p106-plugin-health-ui-canonical.test.js apps/local-runtime/test/v7-p106-plugin-health.test.js apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js`, then full suite and secret scan.
- Lead review note: the `v7-p106-plugin-health.test.js` fixture default (future `credentialExpiresAt`) is required by the canonical missing-expiry->Unknown rule; it is the only edit outside the explicitly named files and changes no assertion.
