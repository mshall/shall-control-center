# V10 SW-566 / P0 product-proof — durable context journey (independent validation)

> **Status:** BUILT · INDEPENDENT_FIXTURE_TESTED — real `createApp` + temp SQLite (67 migrations) + temp dataDir + loopback synthetic IdP + real HTTP + real headless Chromium UI + restart + rollback + secret scan. **3 OPEN FINDINGS: SW-566-F1 (medium, honest-coverage gap), F2 (low, owner-list scope filter), F3 (low, manual recovery). SYNTHETIC ONLY.**
> **Follow-up (SW-569, branch `swarm/v10-p108-context-quality-observe-requirements`, base `55001ff5`):** **SW-566-F1 FIXED.** The wired reader now observes the persisted owner-initiated, project-scoped prompt requirement (journey rerun: `currentRequirements=1`; `provenance.requirements.total=1`, `observed:true`, `source:'prompt_requirements'`; contentHash only, no wording; honest `requirement_without_memory` gap; no override contradiction; UI KPI `1 observed`). F2/F3 remain OPEN. See `docs/implementation/workstreams/v10-p108-context-quality-requirements.md`; the body below is the original w566 validation at its base.
> **Branch:** `swarm/v10-product-proof-durable-context-journey` · **Base:** `d1a4d5c3`
> **Worktree:** `.worktrees/worker-566-product-journey` · **Task:** `SW-566/P0/product-proof`
> **Timeline:** tree `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Evidence label:** INDEPENDENT_FIXTURE_TESTED — SYNTHETIC ONLY. Test-only change: no source file edited.

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js` | **NEW** — opt-in (`SHALL_V10_PRODUCT_PROOF_JOURNEY=1`, default skip) durable-context product-proof journey; writes evidence JSON when `SHALL_V10_PRODUCT_PROOF_EVIDENCE` is set. |
| `docs/implementation/workstreams/v10-product-proof-durable-context-journey.md` | **NEW** — this handoff. |
| `reports/evidence/v10-product-proof-durable-context-journey-2026-12-23.json` | **NEW** — test-generated evidence + post-run verification fields. |

**No existing file was modified.** No `app.js`, route, store/migration, `v3-client.js`, existing test, package manifest or lockfile was touched. No merge/rebase/push. Only this worktree was used; the main checkout was never edited.

**Keychain stop honoured:** the full `npm test` was **NOT** run. Every test executed here is keychain-free; `grep -l keychain|SecureStore|credential` shows the four files below contain none of those references. No Keychain/SecureStore/credential/provider path is executed by the journey (no scheduler, no provider, no paid call, no real Google).

**Opt-in gate / run command** (from the worktree root):

```bash
SHALL_V10_PRODUCT_PROOF_JOURNEY=1 \
SHALL_V10_PRODUCT_PROOF_EVIDENCE=reports/evidence/v10-product-proof-durable-context-journey-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js
```

Without `SHALL_V10_PRODUCT_PROOF_JOURNEY=1` the test is reported as **1 skipped, 0 pass, 0 fail** (honest skip, no evidence written).

## 2. Harness — what is real vs synthetic

| Element | What this journey uses |
|---|---|
| Runtime | Real `createApp()` from `apps/local-runtime/src/app.js`, `autoStartScheduler:false`, `v7WatchdogTickMs:0`, `v7Now: () => 2026-12-23T10:00:00.000Z` (fixed clock → deterministic quality report). |
| Store | Temp SQLite file with **all 67 migrations applied** (`schema_migrations` count = 67, 178 tables), temp `dataDir`, both under `os.tmpdir()`. |
| HTTP | Real `@hono/node-server` loopback listener on `127.0.0.1:<dynamic port>`; Node `fetch()` with manual `Set-Cookie` → `Cookie`, real 302 redirects and JSON bodies. Restarts use a fresh dynamic port (avoid stale keep-alive sockets); the DB file + dataDir stay the same. |
| Identity | Gated `startLoopbackTestIdentityProvider` on `127.0.0.1` only. Synthetic owner is linked to the bootstrap owner via `AccountMigrationService` + a test-only verifier, then a real `/api/v1/auth/google/start` → IdP authorize (`test_user=0`) → `/api/v1/auth/google/callback` → `shall_web_session` (`HttpOnly`, `SameSite=Strict`, `Path=/`). A second verified account (`test_user=1`) is org owner of its own invented org/workspace/project in the same tenant and is **not** the instance owner. Real Google was never contacted. |
| Owner data | Synthetic `sw566-*` ids, invented titles/bodies/sentinels, fixed timestamps. All seed flows use real HTTP APIs; only the non-owner account rows are inserted directly (same fixture pattern as the existing memory-scope tests). |
| Context memory | `POST /api/v1/v7/context/entries` for 6 entries across `project_knowledge` and `workspace_rule` layers covering workspace A, workspace B, project A, project B; policy `POST /api/v1/v7/context/policies` (local destination) for both projects; personal `POST /api/v1/memory` rows in each project + an owner-global row. |
| Requirements | `POST /api/v1/prompts` (real prompt) then `POST /api/v1/prompts/:id/requirements` (real `prompt_requirements` row, `requirement_key=R1`); `GET /api/v1/prompts/:id/traceability` confirms the wording before and after restart. |
| UI | Real headless Chromium (`playwright-core`, Chromium 161.0.8219.4) in a fresh browser context with the real test session cookie; no request interception / no forged payload. Only the already-known baseline `GET /api/v1/updates/status` → 503 console entry is tolerated (same baseline as the existing context-quality live E2E). |
| Cleanup | 4 servers stopped, 4 databases closed, 1 IdP closed, browser closed, temp root removed (recorded in `cleanup`). |

## 3. The journey — 14 recorded steps (`evidence.journey[]`)

| # | Step | Observed result |
|---|---|---|
| 1 | `boot` | `createApp` boots fresh temp DB: 67 migrations / 178 tables, `bootstrap.created=true`, scheduler not started. |
| 2 | `signed-out-boundary` | Signed-out `GET /api/v1/v7/context/quality` → **401 `auth/not-signed-in`** (no report); context entries 401; projects 401. |
| 3 | `owner-login` | Loopback OAuth start→authorize→callback 302; `shall_web_session` HttpOnly/SameSite=Strict/Path=/; `/auth/me` `signedIn:true`, `isInstanceOwner:true`, `principal.userId` = bootstrap owner. |
| 4 | `non-owner-login` | Second verified account signs in: `isInstanceOwner:false`, different `accountId`, same tenant. |
| 5 | `seed-owner-data` | Owner creates workspace B (201), projects A and B (201 each), **6 context entries**, 3 memory rows (A, B, owner-global), 1 prompt + **1 prompt requirement row** through real HTTP APIs. |
| 6 | `context-quality-api` | Owner GET quality → **200**, `cache-control: no-store`, `readOnly:true`, `autoApply:false`, `assessedAt=2026-12-23T10:00:00.000Z`, digestVerified=true. `summary.entries=6`, `assessedEntries=6`, `issueCounts.outdated=2`, `stale=2`, `corrections=3`, `limitationCount=7`. Revoked=0 at this stage. **`currentRequirements=0`, `provenance.requirements.total=0` although `prompt_requirements` has 1 row and traceability returns its wording.** No raw title/content/requirement wording appears in the payload. Query spoof (`currentRequirements=…&workspaceId=…&projectId=…&now=…`) leaves the report byte-identical and is never echoed. Non-owner 403 `authz/route-not-wired`; POST 405 with `Allow: GET`; request-minted `currentRequirements` on retrieve → **400 `v7/context/current-requirements-not-accepted`**. |
| 7 | `scope-isolation-owner` | Retrieve scope is exact: project A → `sw566-outdated, sw566-outdated-2, sw566-missing-topic`; project B → `sw566-project-b`; workspace A → `sw566-workspace-rule-a`; workspace B → `sw566-workspace-rule-b`. No cross-scope sentinel returned. `{workspaceId: A, projectId: B}` → **400 `context/invalid-scope`**. Owner project-A retrieval returns the real content for its own in-scope entry. |
| 8 | `nonowner-workspace-isolation` | Before share: non-owner 404 on projects?workspaceId=A, project A context, memory A; 403 on context entries/quality. Owner grants a **workspace A read share** (`POST /api/v1/shares` 201): non-owner now reads project A context and memory A, but workspace B project/context/memory stay 404 and owner-global memory is absent; all non-owner memory list/export contain NO B/global sentinel; context entries/quality/status remain **403**. Revoke share → 404 again. |
| 9 | `context-entry-revocation` | `POST /entries/sw566-outdated/revoke` 200 → entry `status:revoked`; retrieve project A no longer returns it/content (only missing-topic + outdated-2); quality: entries 6, assessedEntries **5**, `excludedEntries.revoked=1`, outdated list only `sw566-outdated-2` (count 1); owner management list still shows it revoked. |
| 10 | `restart-same-db` | Close server + DB → boot `createApp` again on the same SQLite file/dataDir: `bootstrap.created=false`, migration count 67. Old owner session cookie still valid (`/auth/me` 200). Status revision unchanged (9 → 9); context state row bytes identical. Entries/status unchanged. Quality report `deepEqual` to pre-restart baseline AND identical on a second read; digestVerified. Revoked entry still excluded from retrieve; prompt requirement wording still returned; memory A still present and B still absent from its list. |
| 11 | `context-quality-live-ui` | Real Chromium 161 (1440×900): signed-in owner (injected real session cookie) opens `/v3?workspaceId=<B>`, Settings → V7 Controls → Context Quality. **0 context-quality requests before click**; clicking the one refresh control sends exactly one bare `GET /api/v1/v7/context/quality` (no query/body) returning 200 and the same report as the API. Rendered: `assessedAt` attr = report, digestVerified=true, **"5 of 6"**, `excluded: revoked 1`, `requirements` KPI **"not observed"**, outdated row **1** (= API `issueCounts.outdated`), corrections 3, routes 3, limitations 7, provenance present, **0 buttons / 0 links / 0 forms inside the report**, no raw context/requirement text, no horizontal overflow, no page errors/failed requests. |
| 12 | `corruption-fail-closed-rollback` | Tamper persisted `v7.context.state.v1` digest → zeros, restart: `GET /v7/context/status` → 200 `ok:false` `v7/context-state-unreadable`; `GET /v7/context/quality` → **503 `context_quality_route/state_corrupt`**, no report, no self-repair (tampered row unchanged). Restore prior good row while stopped, restart: status `ok:true`, quality **200** `deepEqual` to the pre-corruption report, digestVerified=true. |
| 13 | `logout-boundary` | `POST /api/v1/auth/logout` 200, clears cookie (`Max-Age=0`). Old owner cookie → **401** on `/auth/me`, context quality, entries and projects (no report). The non-owner's separate session is unaffected (200). |
| 14 | `secret-token-scan` | 7 markers (2 session tokens, 2 auth binding values, OAuth code, test client secret, + duplicate set): **0 hits** across every SQLite text column, every temp dataDir file, all captured quality payloads, and the evidence JSON. Session store has 2 rows (hashed tokens only). |

### Context Quality honesty — API vs UI (the exact observed numbers)

| Observation | API (`report`) | UI rendered |
|---|---|---|
| `assessedEntries / entries` | `6 / 6` before revoke, `5 / 6` after | `5 of 6`, `excluded: deleted 0 · revoked 1 · proposed 0 · excluded 0` |
| `issueCounts.outdated` | 2 before, **1 after revoke** | `Outdated entries 1` |
| `currentRequirements` | **0** (`provenance.requirements.total` **0**) | KPI value **"not observed"** + "Route does not observe currentRequirements (reported 0) · … provenance.requirements.total 0" |
| corrections / routes / limitations | 3 / 3 / 7 after revoke | 3 / 3 / 7 |
| `assessedAt`, digest | fixed `2026-12-23T10:00:00.000Z`, digestVerified true | `data-v7cq-assessed-at` equal; `data-v7cq-digest-verified="true"` |
| raw context / requirement text | absent from payload | absent from rendered report |

**This is the honest-data point:** the requirement **exists** (`prompt_requirements` row + traceability wording), the server reader is not wired into the route, and the UI says **"not observed"** instead of reporting a verified zero. That is recorded as finding SW-566-F1 (coverage gap), not as a pass of requirement-coverage.

## 4. Persistence / second-read details

- Context state is stored in `workforce_settings` key `v7.context.state.v1` (versioned JSON + unkeyed SHA-256 digest).
- After two quality reads: state row value identical; revision identical.
- After restart: state row bytes identical; `GET status.revision` 9; entries list same statuses (`sw566-outdated` revoked, others approved); quality `deepEqual` first read, `deepEqual` second read; digestVerified=true.
- `ownerSession` cookie (from the real OAuth flow) resolves after restart without re-login.
- Restart used a fresh dynamic loopback port (same DB + dataDir); this is explicit in evidence (`portAfterRestart`) and avoids stale keep-alive sockets from the previous listener.

## 5. Isolation matrix (observed)

| Caller | Surface | Before share | After workspace A `read` share | After share revoke |
|---|---|---|---|---|
| signed-out | context quality / entries / projects | 401 | — | — |
| non-owner (same tenant, own org) | `GET /projects?workspaceId=A` | 404 `authz/*` | 200 (project A listed) | 404 |
| non-owner | `GET /projects/:A/context` | 404 | 200 | 404 |
| non-owner | `GET /memory?projectId=A` | 404 | 200, includes A sentinel only | 404 |
| non-owner | `GET /memory` (unscoped) / `GET /memory/export` | — | 200, A included, **B and owner-global excluded** | — |
| non-owner | `GET /projects?workspaceId=B` / `/:B/context` | — | 404 | — |
| non-owner | `GET /memory?projectId=B` | — | 404 | — |
| non-owner | `GET /v7/context/entries` / `/quality` / `/status` | **403** | **403** | — |
| owner | `POST /v7/context/retrieve` with scope A | only A entries | — | — |
| owner | retrieve with scope B (or workspace B) | only B entries / B workspace rule; no A sentinel | — | — |
| owner | retrieve with mismatched workspace A + project B | 400 `context/invalid-scope` | — | — |
| owner | `GET /v7/context/entries` | **global owner list across workspaces (no scope filter) — see F2** | — | — |

## 6. Findings (open — reported separately from passed checks)

| ID | Severity | Status | Summary |
|---|---|---|---|
| **SW-566-F1** | medium | OPEN | Wired Context Quality reader supplies **no current requirements**: a real persisted prompt requirement yields `currentRequirements=0` / `provenance.requirements.total=0`. UI honestly says **not observed**, but requirement-vs-memory coverage is not assessed. |
| **SW-566-F2** | low | OPEN | `GET /api/v1/v7/context/entries` is a global owner management list (only layer/status/includeDeleted/limit); it has no workspaceId/projectId filter and enumerates entries from every workspace. Route is instance-owner-only (non-owner 403 before and after a workspace share) and retrieval is scope-exact — a limitation, not a demonstrated cross-tenant leak. |
| **SW-566-F3** | low | OPEN | Recovery after context-state corruption is manual: fail-closed (`status ok:false`; quality 503 `state_corrupt`) with no self-repair; the healthy read required restoring the prior good `workforce_settings` row out-of-band. No owner HTTP rollback for the live ContextManager state was exercised. |

No assertion in the journey failed. The known baseline browser 503 (`GET /api/v1/updates/status` while Settings loads) is tolerated exactly as in the existing context-quality live E2E and recorded under `ui.baselineServerErrors`.

## 7. Limits / not claimed

- SYNTHETIC ONLY: invented identities/data; no real Google account, real owner profile, Keychain/SecureStore, credential helper, provider or paid call.
- Scheduler/executor not started; no prompt executed; no provider response generated.
- Context Quality is persisted-state-only: currentRequirements / retrievals / coverage inputs are not observed by the wired reader (SW-566-F1).
- Live UI is headless Chromium at 1440×900 with the real test session cookie injected; no physical device, screen-reader, dark or RTL certification is claimed.
- The rollback step restores the prior good state row via direct SQLite write while the runtime is stopped — a recovery/rollback proof, not an owner HTTP backup-restore feature.
- Persistence proof is one process restart on the same temp SQLite file (single-connection serialization); no cross-process contention or long-soak claim.
- Workspace B is on the same SQLite database (created by the same instance owner); physical per-tenant DB separation is not claimed.
- The one known baseline 503 (`/api/v1/updates/status`) is unrelated to the Context Quality request (which was 200).

## 8. Verification (keychain-free, targeted only)

| Check | Command | Result |
|---|---|---|
| Journey with env | `SHALL_V10_PRODUCT_PROOF_JOURNEY=1 SHALL_V10_PRODUCT_PROOF_EVIDENCE=reports/evidence/v10-product-proof-durable-context-journey-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js` | **1 test, 1 pass, 0 fail, 0 skipped** (~3.1–5.6 s across runs; Chromium UI included, `ui.status:"passed"`). Re-run after final edits recorded in evidence `verification`. |
| Default gate without env | `node --test --test-reporter=spec apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js` | **1 skipped, 0 pass, 0 fail** (honest opt-in skip). |
| Targeted related keychain-free tests | `node --test apps/local-runtime/test/v7-p108-context-quality-route-validation.test.js apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js apps/local-runtime/test/v10-p108-context-quality-ui.test.js apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js apps/local-runtime/test/v64-memory-scope.test.js` | **31 tests, 29 pass, 0 fail, 2 skipped** (the 2 skips are the opt-in live E2E gates `SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E` / `SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION`). No keychain/SecureStore/credential test is among these five files. |
| Secret scan | `node scripts/secret-scan.mjs` | **passed: 2093 tracked text files, 0 findings** (current tree incl. the new test/evidence/docs after `git add -N`). |
| Full `npm test` | **NOT RUN** | CRITICAL KEYCHAIN STOP — never run Keychain/SecureStore/credentials tests; full suite deliberately skipped. |

No source file was modified; `git status` shows only the three new files committed together.

## 9. Commit / handoff

- Branch `swarm/v10-product-proof-durable-context-journey`, base `d1a4d5c3`.
- Commit contains the three NEW files only (test, this doc, evidence JSON). SHA reported to the Lead in the completion message.
- Tree/task reference: tree `tree-5b69afa374319480`, task `SW-566/P0/product-proof`.
- Evidence: `reports/evidence/v10-product-proof-durable-context-journey-2026-12-23.json` (`ok:true`, `verdict` = PASSED_JOURNEY with the 3 open observations; `skipped:[]`; `cleanup` complete).
