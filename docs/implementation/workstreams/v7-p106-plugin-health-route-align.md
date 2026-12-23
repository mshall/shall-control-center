# V7.1 / V10 P1-06 — SW-441 plugin health route canonical-state alignment

> **Status:** **BUILT · FIXTURE_TESTED · UNWIRED · NOT MERGED / NOT PUSHED** — 15/15 route tests pass; full results in §4.
> **Task:** SW-441 / P1-06 · **Branch:** `swarm/v7-p106-plugin-health-route-align` · **Base:** `ab3eff9c`
> **Worktree:** `.worktrees/worker-441-plugin-route-align` · **Worker:** `w441-plugin-route-align`
> **Timeline:** `SW-441/P1-06` · tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64

## 1. What was broken (root cause)

The merged w432 route tests failed after the w427/w412 canonical-semantics merges at three assertions that expected the `github` fixture row to be `verified` (lines ~400, ~704, ~913) while the adapter honestly returned `available`.

**The missing fixture field was `record.scope`, not expiry or provider configuration.** The w432 `mkConnection()` fixture has always carried `credentialExpiresAt: FUTURE` and the tests pass a full `providers` snapshot (`configured: true` except `onedrive`). SW-427 F1 made `flattenPersistedConnectionStore` keep a persisted record only when its `record.scope.{userKey,workspaceId}` equals the enclosing store scope entry. The w432 fixture records had no `record.scope`, so the adapter dropped all three with the warning `connection_scope_mismatch` (correct, tested adapter behaviour).

With zero selected records, `mapConnectionsSource` fell back to `derivePluginConnectionState(null, { now, providerConfigured: true })`
→ canonical `available` / `provider_configured_no_account` for every configured OAuth-flow provider
→ evaluator row `available` (`oauth_flow_configured`), never `verified`.

So the failure was a **stale fixture** (predating w427 F1), not a route or adapter regression. The expected states/counts written by w432 already matched current canonical semantics once the record was actually selected; no expectation was weakened.

## 2. Change (test-only, scoped)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` | **Updated only.** `mkConnection()` now sets `scope: { userKey: OWNER_ID, workspaceId: OWNER_WORKSPACE_ID }` so the persisted record matches its outer store scope entry. Strengthened the owner-GET assertions (canonical `google-drive` = unknown/`credential_expiry_missing`, canonical `slack` = revoked, provenance `rawRecords`/`connections`/`selectedConnections` = 3) so a silently dropped record can never be mistaken for the provider-configured `available` fallback again. Added the SW-441 expiry regression test. |
| `docs/implementation/workstreams/v7-p106-plugin-health-route-align.md` | **NEW** — this handoff. |

**`apps/local-runtime/src/pluginHealthRoute.js` is unchanged.** The handler already projects the adapter bundle verbatim through `scrubWireValue` (`report.rows`, `canonical`, `provenance`, `limitations`); it never re-derives, upgrades or overrides a state. With the scoped records selected, the adapter's own canonical output is:
`github` → `verified` (`identity_verified`, future expiry + identity proof); `google-drive` → `unknown` (`credential_expiry_missing`, expiry null); `slack` → canonical `revoked` → row `expired` (`credential_revoked`). The existing w432 expectations (`stateCounts`, 40 rows, clock boundary, read-only proof, auth/scope gates) pass unchanged.

**No other file is edited.** `app.js`, `v3-client.js`, `pluginHealthAdapter.js`, `pluginHealth.js`, `pluginConnectionState.js`, connection store, migrations, manifests, lockfiles and existing tests are untouched.

### New regression: SW-441 expiry honesty

`SW-441 expiry honesty: missing, invalid and unanchored expiry stay Unknown on the wire — never Verified` builds four real scoped persisted records through the existing store writer and the real adapter/Hono route:

| Record | Expected report row | Canonical entry |
|---|---|---|
| `github` (control: identity proof + `credentialExpiresAt: FUTURE`) | `verified` / `identity_verified` | `verified` |
| `google-drive` (Connected, identityVerified true, `credentialExpiresAt` absent) | `unknown` / `credential_expiry_missing` | `unknown`, `expiryStatus:'missing'`, `expiresAt:null`, `provisional:true`, `evaluatedAt:NOW` |
| `slack` (`credentialExpiresAt: 'not-a-date'`) | `unknown` / `credential_expiry_invalid` | `unknown`, `expiryStatus:'invalid'` |
| `linear` (`expiresIn: 3600`, no anchor field) | `unknown` / `credential_expiry_unanchored` | `unknown`, `expiryStatus:'unanchored'` |

It also asserts: canonical `basis:'connection'` + `connectionId` (not the provider-only fallback), `liveVerification.verified === false` for each Unknown row, summary `stateCounts.verified === 1` / `unknown === 3`, the only Verified row is the control, and 4 selected connections. Missing expiry is real absence on disk (`undefined` is dropped by the JSON store writer); `stateCounts` and 40-row totals stay exact.

## 3. Why the route needs no production change

- `buildPluginHealthWireResponse(bundle, scope)` copies `bundle.report` (including `rows[].state`, `rows[].reason`, `rows[].stateLabel`, `rows[].connectionState`), `bundle.canonical`, `bundle.provenance` and `bundle.limitations` through `scrubWireValue`; it never sets a state.
- `pluginHealthRoute.js` has no expiry/identity logic, no clock of its own beyond the single injected `now`, no probes and no I/O.
- The tests above prove the wire state now equals real adapter canonical output for verified, missing-expiry, invalid-expiry, unanchored-expiry and revoked records.

## 4. Verification results

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p106-plugin-health-route.test.js` | **15 tests / 15 pass / 0 fail / 0 skipped**, exit 0 (was 14 tests with 3 failures at base). |
| focused related suites: route + adapter + adapter-fixes + adapter-validation + plugin-health + runtime + live-e2e + UI-canonical + product pluginHealth + pluginConnectionState + pluginHealthStateAlignment + `v65-connection-lifecycle` | **147 tests / 146 pass / 1 skipped / 0 fail**, exit 0. |
| `node --test test/*.test.js` from `apps/local-runtime` | **2172 tests / 2105 pass / 1 fail / 66 skipped**, exit 1. The only failure is the pre-existing branch-sensitive `v10-r01-real-source-manifest.test.js:467` ("main-generated evidence must be checked on that main branch": branch is this worker branch, expected `main`). No plugin health/connection test failed. The suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; restored with `git restore --source=HEAD --` and not committed. |
| root `npm test --workspaces --if-present` | see §4.1 below |
| `node scripts/secret-scan.mjs` | see §4.1 below |
| `git diff --check` | clean |

### 4.1 Root full suite and secret scan

| Command | Result |
|---|---|
| root `npm test --workspaces --if-present` (26 workspace blocks) | **4258 tests / 4189 pass / 1 fail / 68 skipped**, exit 1. The only failure is the same pre-existing branch-sensitive `v10-r01-real-source-manifest.test.js` check (branch is this worker branch, expected `main`). No plugin health/connection test failed. The suite again rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; restored to HEAD before commit. |
| `node scripts/secret-scan.mjs` | **passed: 1832 tracked text files, 0 findings** (current tree). |
| `git status --short` | only `apps/local-runtime/test/v7-p106-plugin-health-route.test.js` (modified) and this new doc; no production source change. |

## 5. Limits / open gaps

- **Still unwired by design.** `app.js` / `v3-client.js` are untouched; no `/api/v1/plugins/health` runtime route and no UI change. G2 (aggregate health API wiring) and SW-382-F2 (client Health Center) stay open for their owners.
- **Route tests remain synthetic handler-level** (fake auth context/owner check, temp SQLite + real connection store writer, synthetic receipts, in-process Hono `app.request()`). No IdP, vendor credential, network or spawn.
- **Scope is judged by the injected resolver.** The handler enforces `scope.userKey === principal.userId`; the resolver must validate `workspaceId` against the owner tenant (same contract as `pluginConnectionScope`). This change does not alter that boundary.
- **Canonical semantics live in the adapter/canonical module, not the route.** If w412/w427 change state rules again, these route expectations must be re-verified against real adapter output rather than re-derived in the test.
- **The full suite is not green on a worker branch.** The one local-runtime failure is the branch-sensitive `v10-r01` manifest check; it passes only on `main`. Other workspace results are reported in §4.1.
- The repo-wide checkpoint docs (`CURRENT_CHECKPOINT.md`, `NEXT_ACTIONS.md`, etc.) were not edited because this worker's exclusive scope was limited to the route test and this handoff.
