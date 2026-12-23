# V7.1 P1-08 — independent revalidation of SW-444 corrupt-state classification (SW-451)

**Status:** **INDEPENDENT_FIXTURE_TESTED — PASS.** 8/8 new independent tests pass against the real wired `createApp` runtime. **SW-446-F1 is fixed** (non-64-hex persisted digest → 503 `context_quality_route/state_corrupt`, never 500); **F2 remains the documented persisted-state-only limitation**; **F3 header behavior is confirmed** (`x-owner-id` alone → 400, `x-workspace-id` alone → 200 ignored, both → 400) with one residual doc-accuracy carry-over in the older w438 handoff. No source edit, no new functional/security defect.
**Branch:** `swarm/v71-p108-context-quality-corruption-revalidation` · **Base:** `a9b60d5361704e409eec722003f3197ff5f7f0c7` (`a9b60d53`) · **Worktree:** `.worktrees/worker-451-context-revalidation`
**Task ID:** `SW-451/P1-08/R05` · **Timeline tree:** `tree-5b69afa374319480`
**Fix under test:** `42131c5bdf82c95ad93c05f1af1a070663293290` (`SW-444`) + its handoff `docs/implementation/workstreams/v71-p108-context-quality-corruption-codes.md`; findings from `SW-446` (`df6234f0`)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
**Evidence JSON:** `reports/evidence/v71-p108-context-quality-corruption-revalidation-2026-12-23.json`

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED — PASS. A fresh temp runtime
> (temp SQLite FILE through all 67 migrations, temp dataDir, gated loopback test
> IdP with a verified instance owner and a real signed-in non-owner OBSERVER),
> real HTTP-created context entries and a real prompt requirement exercise
> `GET /api/v1/v7/context/quality` end to end. No provider, external network,
> browser, real owner data or secret was touched (the only socket is the
> loopback test IdP). No source file was changed.

## 1. Scope (exactly three NEW files; no source edits)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p108-context-quality-corruption-revalidation.test.js` | **NEW** — 8 independent `node:test` tests over the real wired runtime, the real adapter and real persisted-state tampering |
| `docs/implementation/workstreams/v71-p108-context-quality-corruption-revalidation.md` | **NEW** — this independent revalidation handoff |
| `reports/evidence/v71-p108-context-quality-corruption-revalidation-2026-12-23.json` | **NEW** — this revalidation's evidence record |

`git diff` is empty; apart from these three new files no existing source, test,
doc, migration, dependency or lockfile was modified. No merge, rebase or push.
Read-only reviewed: the w444 handoff and commit, the w446 handoff/test/evidence,
the w438 route-wiring handoff, and the live sources
`apps/local-runtime/src/contextQualityRoute.js`,
`apps/local-runtime/src/contextQualityAdapter.js`,
`apps/local-runtime/src/v7ContextQualityWiring.js`,
`apps/local-runtime/src/app.js`, `apps/local-runtime/src/contextPrompt.js`,
`packages/shall-product/src/contextQuality.js`,
`packages/shall-product/src/contextManager.js`,
`packages/shall-product/src/accountMigration.js`.
The commit SHA is reported to the lead in the completion message (not embedded
here to avoid self-reference).

## 2. Method

- **Real runtime per test.** `createApp({ dbPath: <temp sqlite FILE>, dataDir:
  <temp dir>, autoStartScheduler: false, authTestIdp: <loopback IdP>,
  v7Now: () => clock.now, v7WatchdogTickMs: 0 })`. Migrations run from the real
  store. One test uses `dbPath: ':memory:'`.
- **Loopback IdP owner + real non-owner observer.** Two synthetic users. The
  owner is linked through
  `AccountMigrationService.issueOwnerProof/prepareLink/completeLink` and signs
  in via the real `POST /api/v1/auth/google/start` → loopback authorize (302) →
  `GET /api/v1/auth/google/callback` → `shall_web_session` cookie. The observer
  is linked as a legacy `org_owner` (the identity-link flow requires it), then
  downgraded to `observer` in `users.role`, `org_members.org_role` **and** the
  normalized `shall_account_membership_roles` rows before sign-in; `/api/v1/auth/me`
  confirms `signedIn:true`, `isInstanceOwner:false`, `principal.userId=u_w451_observer`,
  `principal.roles:['observer']`.
- **Real context entries.** Project via `POST /api/v1/projects`; three entries
  via `POST /api/v1/v7/context/entries` (an outdated one, a missing-topic one
  and a topic-`R1` memory for the F2 check). A real prompt + requirement are
  created via `POST /api/v1/prompts` and `POST /api/v1/prompts/:id/requirements`.
- **Real route requests.** In-process `app.request()` against the real
  registered route. Injected app clock fixed at `2026-12-23T00:00:00.000Z`.
- **Persisted-state tampering.** After seeding through HTTP, the test updates
  only `workforce_settings.value_json` for key `v7.context.state.v1` in the
  real SQLite database the app is using. Each shape is first checked by
  calling `assessContextQualityFromSqlite(dbPath, {}, { now })` directly and
  asserting the exact typed adapter error code (so the route classification is
  what is under test). Then the real owner GET is asserted.
- **Malformed SQLite file through the real wired route.** The runtime database
  path is a symlink to a real SQLite file. After boot/seeding, the symlink is
  retargeted to a garbage non-SQLite file. The app's already-open connection
  stays bound to the original inode (so session auth still resolves from the
  DB); the adapter's fresh `DatabaseSync(path, { readOnly: true })` resolves to
  the garbage file and surfaces `sqlite_read_failed` with the driver text
  `file is not a database`, which the w444 `SQLITE_CORRUPTION_MESSAGE` check
  classifies as `state_corrupt`. Retargeting the symlink back restores 200.
- **No-write / byte proof.** State row (`value_json`, `updated_at`, byte
  string) before/after every corrupt request + every `workforce_settings` row +
  full row digest of every non-session table. `shall_account_sessions` is
  singled out for the pre-existing auth-gate `last_seen_at`/`idle_expires_at`
  heartbeat (normalized rows separately proven identical). After closing the
  app DB, direct wired-reader calls on a corrupt row are repeated and the
  SQLite file + non-empty WAL are hashed before/after; the malformed-file bytes
  are also hashed before/after. No auth heartbeat is involved in those reads.
- **Leak scan.** Every success/error response is scanned for context
  body/title sentinels, requirement wording, tamper values, temp dir/db paths,
  the malformed-file marker and driver text, internal state key/table names,
  private owner email/name, IdP client id/secret and SQLite text.

## 3. Results (8/8 new tests pass)

| # | Test | Result | What the independent test proves |
|---|---|---|---|
| W451-T1 | Negative control / intact state | **PASS** | Owner GET **200**, `cache-control:no-store`, exact 11-key allowlist, schema/version/route/readOnly/autoApply/limitations/actor checks, adapter `report`/`provenance`/`correctionRoutes` **deep-equal** the direct adapter on the same real SQLite file; real `review_overdue` and `missing_topic` corrections and 1:1 hints; no markers; state row + all settings + non-session tables unchanged. Signed-out **401 `auth/not-signed-in`**, real observer **403 `authz/route-not-wired`** (GET and POST), owner **405** + `allow: GET` with fixed body. A legitimate new owner context entry (digest recomputed by ContextManager) still yields a fresh **200** report (not 503). |
| W451-T2 | Persisted-state corruption matrix | **PASS** | Six tamper shapes, each verified to produce its distinct adapter code, all give owner GET **503** with **exact** body `{"error":"context quality is unavailable: persisted context state failed validation","code":"context_quality_route/state_corrupt"}`, `no-store`, only `{code,error}`, no report/provenance/hints, no path/driver/value echo. State row bytes + `updated_at` unchanged; `workforce_settings` identical; every non-session table full-row digest identical. Signed-out GET stays **401**, owner POST stays **405** + `allow: GET`. Restoring the exact original row returns **200** with report/provenance/hints/actor deep-equal to the pre-tamper healthy response. |
| W451-T3 | SW-446-F1 fixed | **PASS** | Non-64-hex persisted digest → adapter code `context_quality/invalid_state_digest`; `STATE_CORRUPT_CODES` contains it (and the entry codes; the three entry codes are NOT in `CONFIGURATION_CODES`); owner GET **503 `state_corrupt`**, explicitly not 500 `internal_error`; exact fixed body; digest never echoed; state row byte-unchanged; restore 200. `SQLITE_CORRUPTION_MESSAGE` regex present. |
| W451-T4 | Malformed SQLite file (real route) | **PASS** | After retargeting the DB path to garbage, owner GET **503 `state_corrupt`** exact fixed body; no `not a database`/SQLite/path/temp dir/marker echo; garbage file SHA-256 unchanged; state row + non-session table digests unchanged; 401/403/405 still precede the read; symlink retarget back → **200** with the baseline report. |
| W451-T5 | SW-446-F2 documented persisted-state-only | **PASS** | Real requirement via real prompt routes → `promptCurrentRequirements(..., {authorized:true})` returns 1 record. Owner GET report has `currentRequirements: []`, `ignoredRequirements: []`, `provenance.requirements.total: 0`, no `current_requirement_overrides_memory`, no `overridden_by_current_requirement`; requirement wording never in response. The same adapter **with** `{currentRequirements: current}` yields the requirement, the `current_requirement_overrides_memory` contradiction (`winnerId` = requirement id) and the `overridden_by_current_requirement` correction for `ctx-w451-r1-memory`. w438/w446 docs still state persisted-state-only; wiring still passes `{}` on both memory/file paths. |
| W451-T6 | SW-446-F3 header wording / behavior | **PASS** | `x-owner-id` alone → **400 `principal/self-asserted-identity`**, no report; `x-workspace-id` alone → **200** with `report`/`provenance`/`correctionRoutes`/`actor` deep-equal the plain GET and the value never echoed (ignored — zero-argument read); both together → **400**; state unchanged. w446 findings record the accurate x-workspace-id-alone behavior. |
| W451-T7 | Memory mode `:memory:` | **PASS** | Owner GET **200**, no-store, `readOnly:true`, `autoApply:false`, `provenance.state.digestVerified:true`, real corrections/hints equal to `buildContextQualityBundle(loadPersistedContextState(db).document, {}, {...})` for report/provenance/hints; observer 403, signed-out 401, owner POST 405 + `Allow: GET`; state row unchanged. All six corrupt shapes (malformed JSON, non-64-hex, valid-hex wrong digest, invalid status, duplicate id, invalid scope) → **503 `state_corrupt`** exact body with unchanged state row; restore → **200**. |
| W451-T8 | Byte read-only on corrupt reads | **PASS** | After closing the app DB, two `createV7ContextQualityReader` calls on a corrupt row throw `context_quality/invalid_state_digest` and leave the SQLite file and non-empty WAL SHA-256 unchanged; reopened state row is still the tampered bytes (no repair). A direct read of a malformed SQLite file throws a typed `sqlite_open_failed`/`sqlite_read_failed` and leaves that file's bytes unchanged. |

### 3.1 Tamper matrix detail (W451-T2; W451-T7 repeats it in `:memory:`)

| Persisted tamper shape | Adapter error code | Route result |
|---|---|---|
| `value_json` = `{not-valid-json-W451` | `context_quality/state_invalid_json` | 503 `state_corrupt` |
| `digest` = `W451-not-a-64-hex-digest` (non-64-hex; **F1**) | `context_quality/invalid_state_digest` | 503 `state_corrupt` (was 500 before w444) |
| `digest` = valid 64-hex SHA-256 that does not match canonical `managerState` | `context_quality/state_digest_mismatch` | 503 `state_corrupt` |
| entry `status` = `W451-not-an-entry-status`, digest rehashed with `sha256(contextStableStringify(managerState))` | `contextQuality/invalid-entry` | 503 `state_corrupt` (pre-w444 500 `invalid_configuration`) |
| two entries share an `id`, digest rehashed | `contextQuality/duplicate-entry-id` | 503 `state_corrupt` (pre-w444 500) |
| entry `scope` = `null` (unknown/invalid scope), digest rehashed | `contextQuality/invalid-scope` | 503 `state_corrupt` (pre-w444 500) |
| DB path points at a garbage non-SQLite file (real runtime path, symlink retargeted after boot) | `context_quality/sqlite_read_failed` with driver text `file is not a database` | 503 `state_corrupt` (pre-w444 503 `state_unavailable`) |

For every row above the owner GET body is exactly the fixed `{error, code}` pair:
`code = context_quality_route/state_corrupt`,
`error = context quality is unavailable: persisted context state failed validation`.
The response has no report, provenance, correction routes, limitations, state,
SQLite text or paths.

## 4. SW-446 findings — status after w444 / this revalidation

| Finding | Status | Independent evidence |
|---|---|---|
| **SW-446-F1** — Low — non-64-hex digest mapped to 500 `internal_error` | **FIXED by w444; VERIFIED here** | W451-T3: adapter code `context_quality/invalid_state_digest`, code present in `STATE_CORRUPT_CODES`, owner GET **503 `state_corrupt`** (explicitly not 500), exact fixed body, no digest echo, no write, restore 200. W451-T2 also includes this shape. |
| **SW-446-F2** — Low / documented limitation — route is persisted-state-only | **OPEN BY DESIGN (documented limitation, no regression)** | W451-T5: real requirement exists (`promptCurrentRequirements` returns 1) but the route reports `currentRequirements: []`, `provenance.requirements.total: 0`, no override contradiction; direct adapter with the requirement does produce it. w438 (`v71-p108-context-quality-route-wired.md`, "No observations added", "persisted-state-only") and w446 F2 still document this; wiring still passes `{}`. |
| **SW-446-F3** — Low / doc accuracy — w438 handoff overstated `x-workspace-id` rejection | **BEHAVIOR CONFIRMED; w446 wording accurate; residual doc wording in w438 handoff** | W451-T6: `x-owner-id` alone 400, `x-workspace-id` alone 200 and ignored (deep-equal report/provenance/hints/actor, value never echoed), both 400. The w446 findings text contains the accurate behavior. The original w438 route-wiring handoff still says the guard "also rejects self-asserted `x-owner-id` / `x-workspace-id` headers (400)" and "`x-owner-id`/`x-workspace-id` self-asserted headers are rejected ... (400)"; that older handoff was not changed by the w444/w446 commits and is outside this slice's scope. No security effect (the handler read is zero-argument; the header is ignored). |

**New findings in this slice:** none. The only residual is the doc-only carry-over
of SW-446-F3's w438 wording noted above; functional and security behavior is
correct. No other SW-446 finding remains a code defect.

## 5. Commands and results

From the worktree root (Node v24.15.0, darwin arm64):

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-context-quality-corruption-revalidation.test.js` | **8 tests · 8 pass · 0 fail · 0 skipped · 0 cancelled**, exit 0 (~4.6 s) |
| `node --test apps/local-runtime/test/v7-p108-context-quality-corruption-revalidation.test.js apps/local-runtime/test/v7-p108-context-quality-route-validation.test.js apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js apps/local-runtime/test/v7-p108-context-quality-route.test.js apps/local-runtime/test/v7-p108-context-quality-runtime.test.js apps/local-runtime/test/v7-p108-context-quality-adapter.test.js apps/local-runtime/test/v7-p108-context-quality-hints-fix.test.js` | **59 tests · 59 pass · 0 fail**, exit 0 |
| `npm test` | **26 workspace summaries · 4340 tests · 4267 pass · 4 fail · 69 skipped · 0 cancelled · exit 1** — the 8 W451 tests and all 59 related tests passed inside this run |
| `npm run secret-scan` | **passed: 1859 tracked text files, 0 findings (current tree only)** — exit 0 |

## 6. Full suite and secret scan

`npm test` exit 1. All 8 W451 tests passed inside the full run (lines visible in
the log) and the local-runtime workspace summary was 2254 tests · 2183 pass ·
4 fail · 67 skipped. The 4 failures are pre-existing baseline/environmental and
unrelated to this slice (the validation adds only NEW test/doc/evidence files; `git diff` is empty):

| Failures | Cause |
|---|---|
| 1 × `v10-r01-real-source-manifest.test.js` | Committed evidence asserts the checked-out branch is `main`; this is a swarm worker branch. Fails alone. |
| 1 × `v10-r05-additional-fault-evidence.test.js` | Stale `apps/local-runtime/src/app.js` evidence fingerprint: actual `996449` vs expected `996764` (w438's route wiring changed app.js on the base). Pre-existing. |
| 1 × `v10-r05-remaining-fault-scenarios.test.js` | Cascading stale fingerprint of `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json`: actual `43388` vs expected `45698`. Pre-existing. |
| 1 × `v10-r05-watchdog-quota-validation.test.js` | Stale `app.js` evidence fingerprint: actual `996449` vs expected `996764` (above). Pre-existing. |

The full suite also rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json`
(timestamp churn from an unrelated existing test). It was restored with
`git checkout -- reports/evidence/v64-app-bundle-updater-2026-12-22.json` before
the scoped commit, so only the three NEW files are staged.

`npm run secret-scan` printed: `secret scan passed: 1859 tracked text files, 0 findings (current tree only)` (exit 0).

## 7. Limits / not claimed

- **Validation only, no source edits.** The three files are new; no merge,
  rebase or push. No existing doc was corrected (including the w438 F3 wording
  carry-over).
- **Route-only.** `v3-client.js` still has no Context Quality UI surface; this
  revalidates the HTTP route and adapter classification only.
- **Persisted-state-only.** No current requirements, retrieval metadata or
  coverage observations are composed by the wired closure (documented; F2).
- **Auth-mode whole-DB bytes.** Any authenticated request triggers the
  pre-existing auth gate heartbeat (`shall_account_sessions.last_seen_at` /
  `idle_expires_at`). So the in-request table snapshot excludes only
  `shall_account_sessions` and proves its normalized rows identical; the state
  row and every other table are byte/row-identical. The post-close direct
  reader test (no auth, no heartbeat) proves the SQLite file + non-empty WAL
  byte-identical on corrupt reads; the malformed garbage file hash is unchanged
  after the real authenticated request.
- **Malformed SQLite setup is a test fixture.** The runtime DB path is a
  symlink retargeted to a garbage non-SQLite file after boot so the real route
  reaches the adapter's fresh read-only open while session auth still resolves.
  This exercises the production `sqlite_read_failed` + driver-text
  classification path through the real wired route; it is not a claim about
  disk-error handling, recovery tooling or a production corruption scenario.
- **In-process HTTP.** Requests use `app.request()` (the only socket is the
  loopback test IdP during sign-in); no browser/UI, provider, external network,
  packaged app or long-running loop was tested. No server/watcher was left
  running.
- **Inherited adapter limits** (unkeyed SHA-256 state/content hashes, unknown
  token estimates, no snapshot lock, pure correction hints) carry through
  unchanged.
- **Full-suite failures** are the four pre-existing baseline/environmental
  failures listed in §6; in this run the previously flaky plugin-health-route
  tests passed.
- **w444 fixture-level SQLite coverage.** w444's own route test already covers a
  non-SQLite file through its handler; this slice adds the missing real-runtime
  owner GET / auth path proof (W451-T4).
