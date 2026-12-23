# V7.1 P1-06 (SW-399) — OAuth callback providerError redaction (SW-382-F1)

**Status:** **BUILT · FIXTURE_TESTED** — `providerError` from an OAuth callback is normalised before it is returned and before it is written to the audit ring / `plugin-connections.json`. **SW-382-F1 fixed.** SW-382-F2 (v3-client expired/revoked Health Center) **not touched — still open, owned by v3-client**.
**Task:** SW-399 / P1-06 security · **Branch:** `swarm/v7-p106-plugin-oauth-error-redaction` · **Base:** `e6638ac`
**Worktree:** `.worktrees/worker-399-plugin-redaction` · **Worker:** `w399-plugin-redaction`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
**Finding reference:** `docs/implementation/workstreams/v7-p106-plugin-health-runtime.md` §4, `SW-382-F1` (medium).

## 1. Root cause (SW-382-F1)

`completeAuthorization` only checked that the callback `error` value matched `/^[A-Za-z0-9_.:-]{1,80}$/` and otherwise used it verbatim as `providerError`. That alphabet accepts a synthetic `ghp_…` token (or a JWT) inside the size limit, so the value was placed into `outcome.error.details.providerError` (reflected by the API response) and into the `authorization_failed` audit entry (persisted in `plugin-connections.json`). The persisted-state hydration path also copied `providerError` strings back without a pattern check.

## 2. Scope files

| File | Change |
|---|---|
| `packages/shall-plugins/src/connection-lifecycle.js` | **Fix** — new exported `sanitizeProviderError(value)`; used for the callback `error` before outcome/audit; defence-in-depth in `recordAudit` for key `providerError`; `sanitizeHydratedAudit` re-sanitises legacy persisted `providerError`. No state/CSRF/nonce/PKCE logic changed. |
| `packages/shall-plugins/test/v65-connection-lifecycle.test.js` | **Tests** — 3 new SW-399 tests: sanitizer shape table, lifecycle outcome/audit/exportState + harmless codes + wrong-state still rejected without consuming the attempt, hydration of a legacy raw value. |
| `apps/local-runtime/test/v7-p106-plugin-oauth-error-redaction.test.js` | **NEW tests** — 3 tests on the real temp runtime: real `POST begin` + `GET callback` with valid issued state and synthetic `ghp_` / `github_pat_` / Bearer / JWT / URL-embedded credentials / URL token query / `key=value` errors; response JSON, `plugin-connections.json` audit, plugin events route, every SQLite table + raw DB bytes, every dataDir file and captured console log lines are checked for the secret. Harmless `access_denied` / `server_error` / `temporarily_unavailable` / `invalid_request` remain useful. Wrong/missing state, single-use and verifier-not-called checks remain. Restart test re-sanitises a legacy persisted raw value. |
| `apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js` | **Test update only** — the SW-382 F1 assertion block flipped from "observed defect" to the fixed expectation (plus the matching in-test evidence observation). F2 block is unchanged. |
| `docs/implementation/workstreams/v7-p106-plugin-oauth-error-redaction.md` | **NEW** — this handoff. |

Not modified (out of scope / other owners): `apps/local-runtime/src/app.js` (w381), `apps/local-runtime/src/v3-client.js` (w388), any route/UI/migration/package export/schema. No client changes; **F2 remains open**.

## 3. The gate — `sanitizeProviderError`

```js
sanitizeProviderError(value) -> safe provider error code string
```

- Non-string, empty, > 80 chars, control chars or anything outside the old code alphabet → **`provider_error`**.
- Standard OAuth 2.0 / OIDC / RFC 8628 / RFC 6750 error codes are preserved verbatim
  (`access_denied`, `invalid_request`, `invalid_scope`, `server_error`, `temporarily_unavailable`,
  `invalid_client`, `invalid_grant`, `interaction_required`, `login_required`, `consent_required`,
  `authorization_pending`, `slow_down`, `expired_token`, `invalid_token`, `insufficient_scope`, …).
- Credential-shape patterns → **`provider_error`**: GitHub (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`,
  `github_pat_`), GitLab `glpat-`, Slack `xox[baprs]-`, Stripe/OpenAI-style `sk-`/`pk-`/`rk-`,
  AWS `AKIA…`, Google `AIza…`, `Bearer <token>`, `eyJ….….…` JWTs, `token/key/secret/password=…`
  pairs, `scheme://user:password@host`, URLs carrying a credential query parameter, and PEM
  private-key headers.
- Long opaque values without word separators (≥ 24 chars) and any value ≥ 32 chars are treated as
  token-shaped and collapse to `provider_error` even without a known vendor prefix.
- Short harmless provider-specific codes (for example `provider_custom_failure`) keep working; a
  non-code message with spaces or punctuation outside the OAuth code alphabet still collapses to
  `provider_error` (same conservative contract as before).

Wiring points:

1. **Callback outcome + audit source**: `const providerError = sanitizeProviderError(callback.error)`;
   used for the `access_denied` branch, `recordAudit('authorization_failed', { providerError })` and
   `details: { providerError }`. A `providerError`-shaped value can therefore never enter `outcome`
   or the audit ring from the callback.
2. **`recordAudit` defence in depth**: any key `providerError` goes through the gate before the
   generic string/object handling, so no future caller can write a raw credential-shaped value.
3. **Hydration**: `sanitizeHydratedAudit` runs `sanitizeProviderError` for a persisted
   `providerError`; a legacy file is scrubbed in memory before `getAuditLog`/`exportState` can
   return it or a subsequent `pluginConnectionPersist()` re-writes it.

The state checks are untouched and still run before the `error` branch: missing/mismatched state,
provider mismatch, callback binding, issuer, return target, active-user binding, expiry, single-use
attempt consumption and the verifier hook order are unchanged. A wrong-state callback carrying a
token-shaped `error` is rejected (`state_mismatch`), never echoes the token, and leaves the valid
attempt consumable exactly once.

## 4. Verification (this worktree)

All tests use temp SQLite / temp dataDir / in-memory vault and synthetic fixtures only; no vendor
network or real credential. Runtime integration boots `createApp` with `dataDir` so the real
`plugin-connections.json` store is active.

| Check | Result |
|---|---|
| `node --test packages/shall-plugins/test/*.test.js` | 73 tests: 72 pass, 1 skipped (opt-in), 0 fail |
| `node --test apps/local-runtime/test/v7-p106-plugin-oauth-error-redaction.test.js` | 3 pass / 0 fail |
| `node --test --test-name-pattern="SW-382-F1" apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js` | 1 pass / 0 fail |
| `node --test apps/local-runtime/test/v65-plugin-connection-api.test.js` | 15 pass / 0 fail |
| `node --test apps/local-runtime/test/*.test.js` (full local-runtime suite) | 1930 tests: 1866 pass, 61 skipped, 3 fail — all 3 are unrelated parallel-load flakes (2 in `v10-r03-synthetic-portfolio-rehearsal` temp-prefix evidence check; `v7-p007-readiness-independent` loopback `ECONNRESET`). Both files pass standalone (20/20 and 7 pass + 1 skipped). A prior full run was 1866 pass / 3 fail with the same v10-r03 pair plus `v64-owner-migration` loopback `ECONNRESET` (passes standalone 14/14). No connection/plugin test failed in either run. |
| `node scripts/secret-scan.mjs` | 1717 tracked text files, 0 findings (current tree only) |

Observed in the temp-runtime test (no secret value is written into this report):

- Every token-shaped form yields HTTP 502 `authorization_failed` with
  `error.details.providerError === 'provider_error'`; the response text never contains the value.
- The plugin events route response (no plugin is installed in the fresh runtime, so 404 with a clean body), every SQLite table/raw DB bytes, every dataDir file and captured console log lines are checked for each secret.
- `plugin-connections.json` `scope[].state.audit[]` has one `authorization_failed` entry per failed
  attempt with `providerError: 'provider_error'`; raw file text contains no secret.
- `access_denied` still yields 403 `authorization_denied` with audit `providerError: access_denied`;
  `server_error`, `temporarily_unavailable`, `invalid_request` are preserved in outcome details and
  audit.
- Wrong-state and missing-state token callbacks return 400 without echoing/persisting the token and
  do not consume the valid attempt; the valid state completes once, then replay is 409
  `attempt_replayed` with no further verifier call.
- A legacy persisted raw `providerError` is replaced by `provider_error` after a restart's hydrate;
  a subsequent state export writes the normalised value.

## 5. Limits

- Pattern/heuristic redaction, not a full DLP/entropy classifier: values that look like a normal
  short provider code and carry no known token prefix are preserved by design. Standard OAuth/OIDC
  codes plus the explicit token shapes above are the tested guarantee.
- A `plugin-connections.json` written before the fix still contains the raw string on disk until the
  next state export (boot hydration scrubs it in memory; any subsequent `begin`/callback/disconnect
  persists the normalised audit). No file-rewrite-on-boot migration was added in this scope.
- Log coverage is the in-process console capture, dataDir files and SQLite rows/tables. There is no
  request-log middleware in the runtime and this work does not audit OS-level / reverse-proxy access
  logs (which could record the caller's callback URL independently of this runtime).
- No vendor network, real credential, browser, UI or live OS integration was exercised. F2 is still
  open and untouched (v3-client).
