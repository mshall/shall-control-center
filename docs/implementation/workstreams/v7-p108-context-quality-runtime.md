# V7.1 P1-08 — independent validation of the ContextManager → Context Quality runtime path

**Status:** INDEPENDENT_FIXTURE_TESTED — **9/9 new independent tests pass**; **3 Medium + 2 Low findings OPEN**; **no source edits**.
**Task:** SW-396 / P1-08 / R05 · **Timeline tree:** `tree-5b69afa374319480`
**Branch:** `swarm/v71-p108-context-quality-runtime-validation` · **Base:** `a805371ba66b1c25dbaf2a0be80ee043fe631ece`
**Worktree:** `.worktrees/worker-396-context-quality-validation`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** the commit that adds these three files; SHA reported in the worker completion message.

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED · **PASS WITH OPEN FINDINGS**. Eight tests boot a temp runtime with a temp SQLite DB and temp dataDir, loopback IdP owner/non-owner sessions and real HTTP context routes; the ninth is a source-read check for the missing adapter wiring. **No UI/browser was used** (none exists for this path) and no provider/model was called. No source file was modified by this validation.

## 1. Scope — three NEW files, no source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p108-context-quality-runtime.test.js` | **NEW** — 9 top-level independent tests: temp runtime/SQLite/dataDir, loopback IdP owner + signed-in non-owner, real `/api/v1/v7/context/*`, prompt and prompt-requirements routes; direct read-only adapter mapping/assessment; correction-hint → real-route sweep; read-only byte checks; finding tests. |
| `docs/implementation/workstreams/v7-p108-context-quality-runtime.md` | **NEW** — this handoff (method, API, results, findings, limits). |
| `reports/evidence/v7-p108-context-quality-runtime-2026-12-23.json` | **NEW** — machine-readable evidence, checks, findings, commands. |

`git diff` is empty; the commit contains only these three new files.
**Read only (never modified):** `apps/local-runtime/src/contextQualityAdapter.js`,
`apps/local-runtime/src/app.js` (context routes + central auth gate), `apps/local-runtime/src/v7ContextBackup.js`
(context runtime API), `apps/local-runtime/src/contextPrompt.js`, `packages/shall-product/src/contextQuality.js`,
`packages/shall-product/src/contextManager.js`, `packages/shall-product/src/authIdentity.js`,
`packages/shall-product/src/accountMigration.js`, `docs/implementation/workstreams/v71-context-quality.md`,
`docs/implementation/workstreams/v71-p108-context-quality-adapter.md`,
`apps/local-runtime/test/v7-p108-context-quality-adapter.test.js`,
`apps/local-runtime/test/v7-context-prompt.test.js`, `packages/shall-product/test/contextQuality.test.js`.

No migration, dependency/lockfile, package index, route, UI, scheduler, source or fixture was changed.
No real owner data, live database, provider or external network was touched. The only socket is the loopback
test IdP on `127.0.0.1`; every other request is in-process `app.request()`.

## 2. Method

- **Runtime isolation.** `createApp` on a fresh `mkdtemp` dir with `dbPath`, `dataDir`, `autoStartScheduler:false`,
  `v7WatchdogTickMs:0`, and the existing `v7Now` clock seam. All migrations run through `createApp` on the temp store.
  Cleanup runs in `finally`: clear `scheduleTickTimer`, `scheduler.stop()`, `db.close()`, loopback IdP close,
  `rmSync` temp dir. No timer, server or background job is left running.
- **Loopback IdP owner/non-owner.** `startLoopbackTestIdentityProvider` is started with `SHALL_TEST_ONLY_IDP=1`
  only around its start; `SHALL_GOOGLE_CLIENT_ID`, `SHALL_GOOGLE_CLIENT_SECRET`, `SHALL_GOOGLE_REDIRECT_URI`,
  `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1` are set inside a scoped `withAuthEnv`. The owner is linked
  through `AccountMigrationService`; `POST /api/v1/auth/google/start` → test IdP authorize → callback →
  `shall_web_session` cookie is the real sign-in path. A second org/user account is created and linked to a
  second subject in the auth-matrix test only. All IDs, emails, client secret and tokens are synthetic
  (`*.example.invalid` / `test-only`).
- **Clock.** `v7Now: () => clock.now`, aligned with `Date.now()` at boot; tests advance the fake clock by only
  1 or 5 minutes to observe review stamping. No real wait/30m/14d window is claimed.
- **State changes only through real routes.** `POST /api/v1/projects`; `POST /api/v1/v7/context/entries`;
  `POST …/entries/:id/{pin,review,revoke,delete,expire,approve,edit}`; `POST /api/v1/prompts` and
  `POST /api/v1/prompts/:id/requirements`; `POST …/context/retrieve`; `POST …/context/rebuild`.
  The persisted `v7.context.state.v1` row is read and integrity-checked; the quality adapter is imported
  directly because **no HTTP route exposes it** (finding F1).
- **Injection observation is real.** `loadPromptContext` + `buildPromptContext` (the actual prompt-context bridge)
  are used with the real `promptContextScope` (workspace+project+ownerId+runId). The prior `shall.promptContextInjection.v1`
  metadata (4 observed items) is saved, the entries are then revoked/deleted via real routes, and that prior
  observation is passed to the adapter as `retrievalMetadata`. Current requirements come from
  `promptCurrentRequirements(db, { authorized: true })` after creating a real prompt and requirement via the
  real prompt route.
- **Adapter API used (direct import):** `assessContextQualityFromSqlite(dbPath, inputs, { now })` (strictly
  read-only SQLite open), `loadPersistedContextState(db)` with a `DatabaseSync(..., { readOnly: true })` handle,
  `mapContextQualityInput(state, inputs)`, `buildContextQualityBundle(state, inputs, options)`,
  `contextQualityCorrectionRouteHint(descriptor)`; `ownerCorrectionDescriptor` from the pure core for the
  descriptor sweep. Inputs used: `currentRequirements`, `retrievalMetadata`, `tokenEstimateMode` (`unknown`
  default / explicit `estimate`). `now` is always injected; no wall clock is used by the adapter.
- **No UI/browser.** The task is the runtime/state/quality seam. Findings F1 records that no owner HTTP/UI path
  exists at this base.

`method` and all command/test counts are in the evidence JSON.

## 3. What the independent suite verified

| # | Check | Result |
|---|---|---|
| 1 | Auth matrix: all **23** context routes (7 GET, 15 POST, 1 DELETE) signed-out → **401 `auth/not-signed-in`**, signed-in non-owner → **403 `authz/route-not-wired`**; non-owner body with the owner's `ownerId`/`actor` is still denied; persisted state row (value + updated_at) unchanged; owner reaches handlers (`status`, `entries`). | **PASS** |
| 2 | Real lifecycle via routes: create → `pin` → `review(45)` → create proposed → create+`revoke` → create+`delete`; persisted canonical SHA-256 digest matches; adapter provenance revision/indexGeneration/digestVerified/savedAt match the runtime status/doc; pinned/reviewedAt/reviewAt/interval/topic/scope/trust mapped; excluded rows map to exactly `{id,status}`; active title/content never in the bundle; excluded never in findings; unknown tokens stay absent and 0 with provenance unknown; explicit estimate is `ceil(UTF-8 bytes / 4)` labelled `estimate`. | **PASS** |
| 3 | Injection + retrieval: before revocation a real prompt-context block had **4 items/chunks** (`blockChars == text.length`, `entryIds` 4). After real revoke+delete, fresh `POST /context/retrieve` and fresh `loadPromptContext`/`buildPromptContext` contain only the 2 eligible entries; revoked/deleted body+title are absent. The prior real prompt metadata maps to **2 returned refs + 2 ignored refs** (deleted, revoked), tokens **0** with unknown mode, rebuild recommended; the real rebuild route accepts the hint. Estimate mode counts only the 2 eligible refs. Actual retrieval scope ownerId/runId are lost in prompt metadata (F5). | **PASS with F5** |
| 4 | Current requirement: prompt + requirement created via real `POST /api/v1/prompts` and `POST /api/v1/prompts/:id/requirements`; `promptCurrentRequirements(..., authorized:true)` yields the owner-authorized requirement (`topic:'R1'`, authorizedBy owner, sourceRef real id). Adapter report: 1 current requirement, contentHash only, no text; contradiction `current_requirement_overrides_memory`, winnerType `current_requirement`, winnerId = requirement id, entry `ctx-conflict`. Real injection omits the overridden blue memory and injects the green current requirement (`entryIds` excludes conflict; `requirementIds` includes it; `contradictionCount: 1`). Same-text requirement → no conflict; unauthorized → ignored `not_authorized`. Applying the report's review hint returns 200 but the contradiction persists (F4). | **PASS with F4** |
| 5 | Report correction hints (real state): `review_overdue` → `POST …/ctx-outdated/review` `{intervalDays:30}` (unmapped `reviewedAt`, completed=false, server clock stamps `lastReviewedAt`); `missing_topic` → `POST …/ctx-missing-topic/edit` body null/`needsOwnerValues:true`/suggested `['topic']`, owner supplies topic → 200; `exact_duplicate`, `revoked_entry_retained`, `expired_status_entry_retained` → `POST …/delete {}` → 200. Re-assess after applying all five: **0 corrections**, outdated/expired/duplicate findings 0, excluded 3 deleted, 6 entries/3 assessed. | **PASS** |
| 6 | `ownerCorrectionDescriptor` action sweep against real routes: `edit` (valid topic/reviewIntervalDays/reviewAt/expiresAt) → 200 and fields set; `review(10)` → 200 with server stamp; `pin`/`unpin` → 200 with boolean; `revoke`/`expire`/`delete` → 200 status change; `rebuild_index` → 200. All hints `supported:true`, `method:'POST'`, `autoApply:false`, `requiresOwnerAction:true`. | **PASS** |
| 7 | **Findings F2/F3 (failing behaviour asserted):** `edit {reviewAt:null}` hint is `supported:true, complete:true, unmappedFields:[]`, body `{reviewAt:null}` → real route **400 `context/invalid-argument`**, entry unchanged (`expiresAt:null` control → 200). `set_trust low` hint → `POST …/approve {trustLevel:'low'}`; precondition `entry.status === 'proposed'` is satisfied but real route returns **400 `context/invalid-argument`** (`trustLevel must be one of: untrusted, reviewed, trusted`). Controls: `reviewed` on proposed → 200 approved/reviewed; `set_trust` on approved → 409 `context/invalid-transition`. | **FAIL — open F2/F3** |
| 8 | Read-only bytes: after `PRAGMA wal_checkpoint(TRUNCATE)`, `assessContextQualityFromSqlite` with the runtime connection open leaves main DB and pre-existing WAL SHA-256 unchanged; `loadPersistedContextState` on a read-only handle also leaves them unchanged; after `db.close()`, the main DB SHA-256 is unchanged and the same state/clock produces byte-identical bundle JSON/report digest. Read routes (`status`,`entries`) leave the state row value/updated_at unchanged. Missing-state temp DB throws typed `context_quality/state_not_found`. | **PASS** |
| 9 | **Finding F1:** static read of `app.js` / `v3-client.js`: no `contextQualityAdapter`, `assessContextQualityFromSqlite`, `buildContextQualityBundle`, `mapContextQualityInput` symbol in the runtime app, no `/api/v1/v7/context/quality` route, no `contextQuality` UI/client use. Quality report only reachable by direct module import in-process. | **FAIL — open F1** |

## 4. Findings (OPEN — no source fix in this slice)

### F1 — Medium — the validated quality path is not reachable from the runtime API or UI

- **Evidence:** T8 passes a source-read assertion: `apps/local-runtime/src/app.js` contains none of
  `contextQualityAdapter` / `assessContextQualityFromSqlite` / `buildContextQualityBundle` / `mapContextQualityInput`,
  and no `/api/v1/v7/context/quality` route; `apps/local-runtime/src/v3-client.js` has no `contextQuality` or
  `context quality` string. The existing `/api/v1/v7/context/*` route block ends at `audit`/`diagnostics`
  (`app.js` L8345–L8433). All runtime tests therefore import the adapter directly.
- **Impact:** an owner cannot obtain the Context Quality report through the product HTTP API or UI; P1-08
  is not exposed end-to-end at this base. The adapter logic itself passed the independent direct-call
  validation (mapping, assessment, route hints, read-only bytes), so this is an integration gap, not a
  probe failure.
- **Remedy:** add an owner-only `GET` route through the existing central auth gate that loads the persisted
  state via `assessContextQualityFromSqlite` with the runtime-injected clock and returns the bundle; add an
  owner UI panel that labels unknown tokens as unknown, shows excluded ids only, and never auto-applies
  corrections. Add an HTTP (401/403/200) + UI regression. Update this finding only after that wiring exists.

### F2 — Medium — `edit` hint `{reviewAt:null}` is declared complete but the real route rejects it

- **Evidence:** `ownerCorrectionDescriptor({action:'edit', entryId, patch:{reviewAt:null}})` is valid in the
  pure core (`contextQuality.js` L1921–L1925 allows a date or null). `contextQualityCorrectionRouteHint`
  copies allowed keys unchanged (`contextQualityAdapter.js` L568–L590) and sets
  `supported:true, complete:true, unmappedFields:[]`, body `{reviewAt:null}`. Real
  `POST /api/v1/v7/context/entries/ctx-review-null/edit` → **400 `context/invalid-argument`**
  (`reviewAt must be an ISO timestamp or epoch milliseconds`). Entry unchanged; `expiresAt:null` control on
  the same route → 200. The existing route reaches `ContextManager.edit`, which unconditionally parses
  `reviewAt` with `toIso` (`contextManager.js` L797), while `expiresAt:null` is allowed there.
- **Impact:** an owner following a "complete" owner-correction hint to clear an unknown review date gets a
  400; the monitor advertises an executable correction that the existing API cannot execute.
- **Remedy:** either mark `reviewAt:null` unmapped/needsOwnerValues in the adapter (`complete:false` plus a
  note), or make the existing edit route/Core support a null review date reset (with its policy semantics
  defined). Add a route-level regression for both null encodings.

### F3 — Medium — `set_trust low` is core-valid but emitted to an approve route that only accepts untrusted/reviewed/trusted

- **Evidence:** `CONTEXT_QUALITY_TRUST_LEVELS` includes `low` (`contextQuality.js` L49); the adapter's
  `set_trust` branch validates with that set and emits
  `POST …/entries/:id/approve {trustLevel:'low'}` with `supported:true`, `complete:false`, only the
  precedence note `precondition: "entry.status === 'proposed'"` (`contextQualityAdapter.js` L624–L631).
  ContextManager's persisted trust vocabulary is `['untrusted','reviewed','trusted']`
  (`contextManager.js` L57); `approve` rejects `low` at L748. The test used a proposed entry, so the stated
  precondition was satisfied; the real route returned **400 `context/invalid-argument`**
  (`trustLevel must be one of: untrusted, reviewed, trusted`), not `invalid-transition`.
- **Impact:** owner correction `set_trust('low')` cannot be applied and the hint's only stated blocker
  (status proposed) is not the actual failure. This is fail-closed (no state change) but a broken hint path.
- **Remedy:** either make `low` expressible in the ContextManager vocabulary / approve route, or make the
  adapter mark this trust value unsupported/unmapped with an explicit note. Add a regression for each
  core trust level against the real approve route.

### F4 — Low — the review hint for `overridden_by_current_requirement` returns 200 but does not resolve the contradiction

- **Evidence:** for a same-topic differing-hash current requirement the core emits `review` /
  `overridden_by_current_requirement` (`contextQuality.js` L1793–L1796); the adapter maps it to
  `POST …/entries/ctx-conflict/review {}` with `complete:true`. The real route returns 200 and stamps
  `lastReviewedAt` (`v7ContextBackup.js` L513–L518). Re-running the adapter with the same current
  requirement and advanced `now`: the contradiction (`current_requirement_wins`, same winner id) and the
  same review correction are still present. The review hint changes review metadata only.
- **Impact:** the only report-provided correction for a current-requirement conflict is cosmetic; an owner
  cannot clear the flagged overridden memory by applying the hint and will be recommended the same action
  again. The conflict itself stays visible, so this is a usability/remediation gap, not a leak.
- **Remedy:** return an executable resolution descriptor (edit/revoke/delete/supersede the overridden
  memory, or adjust the requirement) and test that applying it clears the contradiction; alternatively
  label the review hint as informational rather than `complete`. No auto-apply.

### F5 — Low — prompt-context metadata drops the real ownerId/runId retrieval scope; the adapter's retrieved scope is lossy

- **Evidence:** the real prompt retrieval uses `promptContextScope(...)` = `{workspaceId, projectId,
  ownerId, runId}` (`contextPrompt.js` L78–L90). `buildPromptContext` metadata stores only
  `projectId`/`workspaceId` (`contextPrompt.js` L301–L322); `promptMetadataScope` reconstructs only those
  two (`contextQualityAdapter.js` L358–L384). The report's
  `retrievedScopeSummary.retrievalScopes[0].scope` therefore equals `{projectId, workspaceId}` and lacks
  `ownerId`/`runId`; `contextQuality.js` echoes that scope at L1608. If a caller explicitly supplies
  `metadata.scope = realScope`, the adapter honours it (tested).
- **Impact:** retrieved-scope buckets for owner-scoped `personal_preference` and `run_state` entries can be
  merged into a project/workspace label instead of the actual per-owner/per-run scope; coverage and
  retrieval attribution are less precise. No content leak.
- **Remedy:** persist the already-derived scope snapshot in prompt-context metadata (or let the caller
  attach the scope when adapting the retrieval record), and use `meta.scope` in the adapter. Regression:
  adapter report's retrieval scope deep-equals the real `promptContextScope`.

## 5. Verified APIs, commands and results

### Adapter API (direct import; no HTTP route — F1)

`assessContextQualityFromSqlite(dbPath, inputs?, options?)` → frozen `shall.contextQualityAdapter.v1` bundle;
`loadPersistedContextState(readOnlyDb)` → frozen `{document, managerState, savedAt, digest, digestVerified}`;
`mapContextQualityInput(state, inputs?)` → frozen `shall.contextQualityAdapter.input.v1`;
`buildContextQualityBundle(state, inputs?, options?)` → same bundle without SQLite;
`contextQualityCorrectionRouteHint(descriptor)` / `contextQualityCorrectionRouteHints(reportOrBundle)` →
frozen pure hint descriptors; `contextQualityContentHash(text)` → `sha256:<hex>`;
`estimateContextQualityTokens(text)` → `ceil(UTF-8 bytes / 4)`. Context route hints all use
`POST /api/v1/v7/context/entries/:id/:action` (or `/rebuild`). No hint performs HTTP or mutation.

### Commands (run from the worktree)

```bash
node --test apps/local-runtime/test/v7-p108-context-quality-runtime.test.js
# tests 9 · pass 9 · fail 0 · cancelled 0 · skipped 0 · ~22.5 s

node --test apps/local-runtime/test/v7-p108-context-quality-adapter.test.js \
  apps/local-runtime/test/v7-context-prompt.test.js
# tests 15 · pass 15 · fail 0 (adapter 12 + prompt 3)

TMPDIR=$(mktemp -d /tmp/shall-w396-suite3.XXXXXX) npm test
# 26 workspaces · tests 3940 · pass 3877 · fail 0 · cancelled 0 · skipped 63 · todo 0 · exit 0 (third attempt)

npm run secret-scan
# secret scan passed: 1711 tracked text files, 0 findings
```

The first two full-suite attempts each completed all 26 workspaces with exactly one unrelated
timing/network-sensitive failure under host load from other workers' suites: attempt 1
`v7-p007-readiness-independent.test.js` (`TypeError: fetch failed`, cause `ECONNRESET`), attempt 2
`v7-p001-real-evidence.test.js` ("the existing prompt scheduler did not become idle"). Both failed tests
passed when rerun in isolation (1/1). Attempt 3 exited 0 with all 26 workspaces, 3940 tests / 3877 pass /
0 fail / 63 skipped, including the 9 new independent tests. The known suite side effect
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored with `git checkout --` and is not
part of this commit. No failures were in the new suite, the adapter tests, context-prompt tests or context
runtime routes.

## 6. Limits / not claimed

- **Fixture-level independent validation only.** Not a release qualification and not a GO verdict. Eight tests
  run a temp runtime with temp SQLite/dataDir and a loopback IdP; one static source test runs no runtime.
  No real provider/model call, no browser/UI run, no real owner data, no live DB.
- **Adapter not wired (F1).** There is no HTTP route/UI for the quality report at this base; tests import the
  adapter directly and call `assessContextQualityFromSqlite`/`buildContextQualityBundle`. Do not read this as
  an end-to-end runtime HTTP validation of a quality endpoint.
- **Unknown token honesty caveat.** With the default `tokenEstimateMode:'unknown'`, the adapter supplies no
  `tokenEstimate`; the core report shows `tokens: 0`. The adapter provenance says
  `{mode:'unknown', unknown:N}` and per-entry token source `unknown`. Consumers must show "unknown", not
  "0 tokens"; the report object alone has no unknown-token counter. The explicit estimate mode is a byte
  approximation (`ceil(UTF-8 bytes / 4)`), not a provider token count.
- **Read-only scope.** Checked main DB and pre-existing WAL SHA-256 unchanged with the runtime connection
  open and after close; SQLite WAL/shared-memory (`-wal`/`-shm`) coordination sidecars are runtime state,
  not database content. No multi-process race, concurrent writer during the read, lock/timeout or long
  benchmark was tested. The loader is one `SELECT` with a read-only `DatabaseSync`; the state digest is an
  unkeyed SHA-256 tamper-evidence, not a MAC.
- **Caller-supplied observations.** Current requirements come from the real prompt-requirements route and
  `promptCurrentRequirements(authorized:true)`, but the adapter itself trusts the caller's `authorized` flag;
  retrieval metadata is real prior prompt-context output (no token counts exist there), not an invented
  dispatch log. Coverage was not supplied; no fabricated coverage gaps measured.
- **Core mapping limits inherited:** content hash is local SHA-256 equality (no semantic duplicate detection);
  same-topic/same-hash heuristics; ContextManager persists no supersedes/contradicts/authority/source-liveness
  fields, so missing evidence/liveness/authority are not inferred. Excluded ids remain visible in
  `report.excluded[]`/audit/rebuild ids (id-only contract); no excluded title/content/topic/hash/token is copied.
- **No auto-apply.** Every correction/hint is `autoApply:false`, `requiresOwnerAction:true`, every descriptor
  `applied:false`; this validation only executes a hint after explicitly acting as the signed-in owner in a test.
- **Findings are OPEN and were not fixed** (`sourceEditsByValidation: 0`).

## 7. Handoff

- **Lead:** review `swarm/v71-p108-context-quality-runtime-validation` (three new files only). Suggested order:
  wire F1 owner-only quality route/UI; fix F2/F3 hint/route mismatches (small adapter-only fixes or route
  support); decide whether F4 needs an executable conflict-resolution hint; consider adding full retrieval
  scope to prompt metadata for F5. Then rerun this suite and the full suite.
- **No merge, rebase, push or shared-file edit was performed by this worker.** The branch is left at the
  commit that adds these three files; SHA is in the completion message.
