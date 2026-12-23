# V7.1 P1-08 / SW-444 — Context Quality corrupt-state classification (route)

**Status:** **BUILT · FIXTURE_TESTED** — every corrupt persisted Context Quality
state now fails closed as **503 `context_quality_route/state_corrupt`** (the
malformed-digest shape was `500 internal_error` before this fix), never 500;
auth 401/403 and owner non-GET 405 are unchanged.
**Task:** SW-444 / P1-08 · **Branch:** `swarm/v71-p108-context-quality-corruption-codes`
**Base:** `89803547` (`898035477bc6176ec022b61bf8ee05ebaec365bc`) · **Worktree:** `.worktrees/worker-444-context-corruption-codes`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64

> **Evidence label:** FIXTURE_TESTED. Tests use real temp SQLite files through the
> read-only adapter and the real `createApp` runtime (loopback test IdP, temp
> dataDir and temp SQLite file, real ContextManager state written through the
> existing owner HTTP routes). No provider, external network, browser or real
> owner data was touched. No `app.js`, `v3-client.js`, adapter, pure core,
> wiring, migration, dependency or lockfile change was needed.

## 1. Defect (w438 note, confirmed here)

`apps/local-runtime/src/contextQualityAdapter.js` raises
`context_quality/invalid_state_digest` when a stored `digest` is not a
64-lowercase-hex SHA-256 string. `contextQualityRoute.js` `STATE_CORRUPT_CODES`
did not contain that code, so `readFailureResult()` fell through to the default
**500 `context_quality_route/internal_error`** branch. It was still fail-closed
(no report) but was misclassified as an internal error.

The same audit found two more persisted-state corruption shapes that were
misclassified:

- the pure assessor validates persisted entries/scopes that the adapter maps
  without revalidating (`contextQuality/invalid-entry`,
  `contextQuality/duplicate-entry-id`, `contextQuality/invalid-scope`); those
  codes sat in `CONFIGURATION_CODES` and returned **500
  `invalid_configuration`**;
- a corrupt SQLite container (driver message `file is not a database`,
  `database disk image is malformed`, ...) surfaced through the adapter's typed
  `context_quality/sqlite_read_failed` / `sqlite_open_failed` code and returned
  503 `state_unavailable` instead of `state_corrupt`.

## 2. Fix — `apps/local-runtime/src/contextQualityRoute.js` only

`readFailureResult()` classification after the change (same fixed messages,
same `cache-control: no-store`, no raw text/path/SQL echo):

| Persisted failure shape | Reader error code | Before | After |
|---|---|---|---|
| state document is not valid JSON | `context_quality/state_invalid_json` | 503 `state_corrupt` | 503 `state_corrupt` |
| stored digest is not 64 lowercase hex | `context_quality/invalid_state_digest` | **500 `internal_error`** | **503 `state_corrupt`** |
| well-formed digest does not match canonical `managerState` digest | `context_quality/state_digest_mismatch` | 503 `state_corrupt` | 503 `state_corrupt` |
| schema/version is not the supported state schema | `context_quality/unsupported_state_schema` | 503 `state_corrupt` | 503 `state_corrupt` |
| document/managerState/entries invalid shape | `context_quality/invalid_state` | 503 `state_corrupt` | 503 `state_corrupt` |
| persisted entry rejected by the pure assessor (status/trust/source/date shape) | `contextQuality/invalid-entry` | **500 `invalid_configuration`** | **503 `state_corrupt`** |
| duplicate persisted entry id | `contextQuality/duplicate-entry-id` | **500 `invalid_configuration`** | **503 `state_corrupt`** |
| persisted entry scope invalid for the pure assessor | `contextQuality/invalid-scope` | **500 `invalid_configuration`** | **503 `state_corrupt`** |
| SQLite container corrupt (`file is not a database`, malformed disk image/schema, encrypted) via the driver message on a typed read/open failure | `context_quality/sqlite_read_failed` / `sqlite_open_failed` | 503 `state_unavailable` | **503 `state_corrupt`** |
| state row missing, DB open/read failed without corruption text, invalid db handle/path | `context_quality/state_not_found`, `sqlite_open_failed` (other), `sqlite_read_failed` (other), `invalid_db`, `invalid_db_path` | 503 `state_unavailable` | 503 `state_unavailable` |
| route/clock/options misconfiguration (`invalid_inputs`, `invalid_options`, `missing-clock`, ...) | `context_quality/invalid_inputs`, `context_quality/invalid_options`, `contextQuality/missing-clock`, other config codes | 500 `invalid_configuration` | 500 `invalid_configuration` |
| any other/untyped reader error | unknown code | 500 `internal_error` | 500 `internal_error` |

What changed in the file:

- `STATE_CORRUPT_CODES` gains `context_quality/invalid_state_digest`, plus the
  three persisted-entry core codes (`contextQuality/invalid-entry`,
  `contextQuality/duplicate-entry-id`, `contextQuality/invalid-scope`). Those
  three moved out of `CONFIGURATION_CODES` (they can only come from persisted
  state on this route: `readQuality()` takes zero arguments and no
  requirements/retrievals/coverage are supplied by the wiring).
- New `SQLITE_CORRUPTION_MESSAGE` regex
  (`/not a database|database disk image is malformed|malformed database schema|file is encrypted/i`)
  is checked only for codes already in `STATE_UNAVAILABLE_CODES`; a match is
  classified `state_corrupt`. The message is inspected only, never echoed; the
  response keeps the fixed `{ error, code }` body.
- Auth order (401 → owner predicate 403 → method 405 → read), the response
  allowlist, adapter-bundle validation, `no-store` header and all error messages
  are unchanged. `v7ContextQualityWiring.js` is unchanged: its zero-argument
  reader already propagates the adapter's typed codes unchanged.

> **Contract note:** the w429 route handoff's generic table row "other
> `contextQuality/invalid-*`/duplicate-* → 500 invalid_configuration" is
> superseded for the three persisted-entry codes above by this doc. That file
> was not edited (scope); the Lead should fold this wording in on merge.

## 3. Tests (minimal additions)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p108-context-quality-route.test.js` | **8 tests (same count)** — added real SQLite rows: malformed digest (`digest: 'W444-not-a-64-hex-digest'`), invalid entry status with a valid recomputed digest, duplicate entry id with a valid recomputed digest, and a non-SQLite file → all **503 `state_corrupt`** with fixed `{error,code}`, no report/provenance/hints, no path/table/JSON echo and unchanged file bytes. Injected-reader error table gains `invalid_state_digest`, `invalid-entry`, `duplicate-entry-id`, `invalid-scope` → 503 `state_corrupt`; a typed `sqlite_read_failed`/`sqlite_open_failed` carrying the driver text `file is not a database` → 503 `state_corrupt` without echoing the text. Existing cases (plain `sqlite_read_failed` → `state_unavailable`, `invalid_options`/`missing-clock` → 500 `invalid_configuration`, unknown code → 500 `internal_error`) are unchanged. |
| `apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js` | **8 tests (was 7)** — new **W444** test through the real signed-in owner route: persisted state tampered in the running DB to (a) a malformed digest (not 64 hex; the SW-438 500 defect), (b) an invalid entry status under a valid canonical digest, (c) a duplicate entry id under a valid digest, (d) an invalid entry scope under a valid digest → each **503 `state_corrupt`** with only `{error,code}`, `no-store`, no report and no repair write (state row byte-identical). While corrupt, signed-out GET stays **401 `auth/not-signed-in`** and owner POST stays **405 + `allow: GET`** (not `state_corrupt`); restoring the original row returns **200**. |
| `apps/local-runtime/test/v7-p108-context-quality-runtime.test.js` | **9 tests (same count)** — **wording only** for the stale w396 T8 finding (comment, test title and assertion message strings); assertions are unchanged. See §5. |
| `docs/implementation/workstreams/v71-p108-context-quality-corruption-codes.md` | **NEW** — this handoff. |

No other test, source, doc, UI, migration or evidence file was modified.

### Scoped commands and results (this worktree)

```bash
node --test apps/local-runtime/test/v7-p108-context-quality-route.test.js \
  apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js
# tests 16 · pass 16 · fail 0 · ~23 s

node --test apps/local-runtime/test/v7-p108-context-quality-runtime.test.js
# tests 9 · pass 9 · fail 0 · ~27.6 s
```

## 4. w396 T8 wording (wording only, no behaviour change)

`v7-p108-context-quality-runtime.test.js` T8 was written before the route was
wired and still said "no runtime route or UI imports the contextQualityAdapter;
the validated quality path is direct module use only". After w438 the owner-only
route **is** wired through `v7ContextQualityWiring.js`; the existing assertions
are still true because `app.js` imports only the helper (no direct adapter
symbols, no route-path literal), and the UI (`v3-client.js`) still has no
Context Quality client. Only the T8 comment, test title and assertion messages
now say that; the `assert.equal` conditions are identical (9 tests pass before
and after).

## 5. Full suite / secret scan

Filled from the run on this branch (see the completion message for the commit
SHA):

```bash
npm test
# see §5.1

npm run secret-scan
# see §5.1
```

### 5.1 Observed results

```bash
npm test
# exit 1 — tests 4281 · pass 4203 · fail 10 · skipped 68 · cancelled 0
# (26 workspaces, ~295 s for @shall/local-runtime; run from the worktree root)
```

All 16 route + route-wired tests and the 9 w396 runtime tests passed inside
this run, including the new W444 test. The 10 failures are unrelated to this
slice (none of the failing test files imports `contextQualityRoute.js`,
`v7ContextQualityWiring.js`, the adapter or the pure core):

| Failures | Cause | Isolated rerun |
|---|---|---|
| 3 × `v7-p106-plugin-health-route.test.js` (SW-432: state `available` instead of `verified`) | unrelated plugin-health slice; deterministic at base `89803547` (test imports only pluginHealthAdapter / pluginHealthRoute) | still fail isolated — pre-existing |
| 1 × `v10-r01-real-source-manifest.test.js` | test requires evidence generated on branch `main`; this is a swarm worker branch | n/a (branch guard) |
| 3 × `v10-r05-*` evidence snapshot tests (`additional-fault-evidence`, `remaining-fault-scenarios`, `watchdog-quota-validation`) | committed evidence fingerprints `app.js` at 996449 bytes; base merge `89803547` (w438) changed `app.js` to 996764 bytes and did not regenerate evidence (w438 §6 predicted this) | n/a (stale generated evidence) |
| 1 × `v63-runtime-profile.test.js` ("duplicate start must not spawn another local-runtime process") | other test-server processes on the host during the parallel full run | `node --test apps/local-runtime/test/v63-runtime-profile.test.js` → **3/3 pass** |
| 1 × `v64-keychain-channel.test.js` macOS Keychain integration | host Keychain contention under load | `node --test apps/local-runtime/test/v64-keychain-channel.test.js` → **5/5 pass** |
| 1 × `packages/shall-product/test/godotReference.test.js` ("cinematic starts on first panel") | load-dependent Godot flake | `node --test packages/shall-product/test/godotReference.test.js` → **3/3 pass** |

```bash
node scripts/secret-scan.mjs
# secret scan passed: 1841 tracked text files, 0 findings (current tree only)
```

No evidence file was regenerated, no unrelated source/test/doc was modified, and
no server, watcher or background job was left running.

## 6. Limits / not claimed

- No UI: `v3-client.js` still has no Context Quality surface; route-only state.
- No change to `app.js`, `v7ContextQualityWiring.js`, `contextQualityAdapter.js`,
  the pure core, migrations, dependencies or lockfiles.
- The SQLite-container corruption check is a text match on the adapter's
  preserved driver message (the adapter does not expose `errcode`); codes
  without corruption text stay `state_unavailable`. Untyped/unknown reader
  errors still map to 500 `internal_error` by design (fail closed, fixed text).
- Tests are fixture-level on temp SQLite + loopback test IdP only; no live
  provider/model/network, browser, real owner data or deployment.
- The pre-existing unkeyed SHA-256 digest / derived-hash / no-snapshot limits
  documented in w429/w438 are unchanged.
