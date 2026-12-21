# V5 Wave-2 swarm API wiring — HTTP handoff (reality receipts, autopilot execution, mission ledger, memory bundles, product intelligence)

**Status:** BUILT + FIXTURE_TESTED (new API test file, full local-runtime suite and root workspace suite pass) · **Branch:** `swarm/api-wiring-2` · **Base:** `c5a2114` · **Date:** 2026-12-21 (Asia/Dubai)

**Scope files (only):**
- `apps/local-runtime/src/app.js`
- `apps/local-runtime/test/v5-swarm-wiring-2-api.test.js`
- `docs/implementation/workstreams/api-wiring-2.md`

Source handoffs consulted (read only, not edited): `reality.md`, `autopilot.md`, `missions.md`, `memory.md`, `product-intel.md`.

## What this closes

The Wave-2 service layers (reality run receipts, bounded autopilot corrective-plan queueing, the mission execution ledger, memory bundles/lexical retrieval, product-intelligence snapshots/history/linkage) had scoped service tests but no HTTP routes. `app.js` now wires **26 routes** with explicit project/scope validation, server-side actor binding (request-body `actor` / `authorizedBy` is never trusted for authorization), the existing `productError` mapping and bounded query parsing. No service code, UI, migrations or shared docs were edited. Existing routes and response fields are preserved.

## Routes (exact)

### Engineering Reality — manual local-run receipts (3)

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| POST | `/api/v1/reality/capabilities/:id/receipts` | `reality.ingestReceipt(cap.id, receipt)` | Body is the handoff receipt payload plus optional `projectId` (query `projectId` also accepted). The optional explicit project must agree query↔body (400) and must match the capability's project (404); `projectId` is stripped before ingestion because the receipt whitelist rejects unknown keys. **201** for a new receipt (`deduped:false`), **200** for an identical replay (`deduped:true`); old-identity/changed-payload conflict → 400. Missing capability 404. Validation failures (missing/invalid `exitCode`, digest, provenance, unknown key, …) → 400 and write nothing. |
| GET | `/api/v1/reality/capabilities/:id/receipts?projectId=&status=&incidentLinked=` | `reality.listReceipts(cap.id, { status, incidentLinked })` | Returns `{ capabilityId, receipts }` ordered by `observedAt DESC, rowid DESC`. Optional `projectId` must match the capability's project even when empty (404). `status` is `passed`/`failed` (invalid → 400); `incidentLinked` accepts `1/true` or `0/false` (other → 400). |
| GET | `/api/v1/reality/receipts/:receiptId?projectId=` | `reality.getReceipt(receiptId)` | Returns the receipt view or 404 `receipt not found`. Optional `projectId` is checked against the receipt's capability project (mismatch/empty → 404). |

Manual only: the service never executes the command, reads a file or verifies the digest/excerpt. Failed receipts never count as evidence; only an explicit `incident` on a failed receipt changes capability state. DDL (`reality_receipts`) is still the service's lazy `CREATE TABLE IF NOT EXISTS`.

### Prompt Autopilot — owner-authorized, $0-bounded corrective plan queueing (3)

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| POST | `/api/v1/autopilot/runs/:id/execute` | `autopilot.executePlan(run.id, { authorizedBy: bootstrap.owner.id, authorizedGapIds, projectId: run.projectId, maxSteps, dryRun, maxSpendUsd? })` | **`authorizedBy` is bound server-side to `bootstrap.owner.id`**; body `authorizedBy`/`actor` are ignored. The service still validates that user is an active owner of the run's project org. Unknown run 404; optional `projectId` (query or body, must agree) must match the run's project (404). Body: `{ authorizedGapIds, maxSteps?, dryRun?, projectId?, maxSpendUsd? }`. **201** for a real execution record; **200** for a dry-run preview (both return the full record; inspect `status`/`counts`/`decisions`). Validation errors (empty/foreign gap ids, non-integer/out-of-range `maxSteps`, non-boolean `dryRun`, non-zero `maxSpendUsd`, unknown field errors from the service) → 400 and write nothing. Dry-run writes nothing (no prompt, gap link, audit or list entry). |
| GET | `/api/v1/autopilot/runs/:id/executions?limit=&projectId=` | `autopilot.listExecutions({ runId, limit })` | Returns `{ executions }` newest first (default 20, max 100). Unknown run 404; optional `projectId` must match the run's project (404). `limit` must be an integer 1–100 else 400. |
| GET | `/api/v1/autopilot/runs/:id/steps?gapId=&outcome=&limit=&projectId=` | `autopilot.listSteps({ runId, gapId, outcome, limit })` | Returns `{ steps }` newest first (default 100, max 500). `outcome` optional and must be one of `queued`, `failed`, `cancelled`, `cancel_requested` (else 400). Unknown run 404; optional `projectId` must match the run's project (404); `limit` integer 1–500 else 400. |

Execution only queues bounded, read-only (`mode: 'plan'`) `$0` prompts with `work_item_id = NULL`; there is no automatic remediation, code edit, provider call or verification loop. `stopRun` cancellation behaviour is the service's existing one.

### Missions — owner-authorized, $0-bounded execution ledger (10)

All mission execution routes first load the mission (404 when missing) and then apply optional explicit project scope: when `projectId` is supplied in the query or body (even as an empty string) it must match the mission's persisted project (404 `mission not found in the explicit project`); query/body disagreement → 400. A non-string body `projectId` → 400. All success responses are **200**; service validation errors map through `productError` (400); unknown mission/step/escalation → 404.

| Method | Path | Service call (actor binding) |
| --- | --- | --- |
| GET | `/api/v1/missions/:id/execution?projectId=` | `missions.execution(id)` — returns the execution projection (`state`, `authorization`, `limits`, `steps`, `counts`, `escalations`, `spend`, …) |
| POST | `/api/v1/missions/:id/execution/authorize` | `authorizeExecution(id, { actor: ownerActor, note, limits, idempotencyKey })` |
| POST | `/api/v1/missions/:id/execution/steps` | `queueSteps(id, { steps, actor: ownerActor, authorizationId, idempotencyKey })` |
| POST | `/api/v1/missions/:id/execution/steps/:stepKey/assign` | `assignStep(id, stepKey, { assignee, actor: ownerActor, authorizationId, idempotencyKey })` |
| POST | `/api/v1/missions/:id/execution/steps/:stepKey/start` | `startStep(id, stepKey, { actor: step.assignee, authorizationId, idempotencyKey })` |
| POST | `/api/v1/missions/:id/execution/steps/:stepKey/submit` | `submitStep(id, stepKey, { evidence, summary, actualCostUsd: 0, actor: step.assignee, authorizationId, idempotencyKey })` — a client-supplied cost is ignored and forced to `0` |
| POST | `/api/v1/missions/:id/execution/steps/:stepKey/verify` | `verifyStep(id, stepKey, { decision, evidence, note, actor: ownerActor, authorizationId, idempotencyKey })` — **403** when the mission owner is the step assignee (see actor binding) |
| POST | `/api/v1/missions/:id/execution/stop` | `stopExecution(id, { condition, reason, actor: ownerActor, idempotencyKey })` |
| POST | `/api/v1/missions/:id/execution/escalations` | `escalateExecution(id, { reason, condition, stepKey, actor: ownerActor, authorizationId, idempotencyKey })` |
| POST | `/api/v1/missions/:id/execution/escalations/:escalationId/resolve` | `resolveEscalation(id, { escalationId, resolution, actor: ownerActor, idempotencyKey })` |

**Actor binding (security-relevant; request-body `actor` is never read on these routes):**

- `ownerActor` = the **persisted** mission owner label (`mission.owner` trimmed, fallback `'owner'` exactly as `MissionService` resolves it). Used for authorize / queue / assign / stop / resolve / escalate and for independent verification.
- Worker actions (`start`, `submit`) use the **persisted step assignee** from the server-side mission projection. The service still enforces assignee == actor, workforce membership, dependencies, active-step limits and lifecycle gates. No body actor is consulted.
- Verification uses the mission owner actor; when that equals the assignee the route returns **403** — the single-principal local runtime cannot authenticate a second, independent verifier. There is no body-supplied verifier identity.
- Escalations are always recorded with the mission owner as `raisedBy` (the sole authenticated principal); body `actor` is ignored.
- An explicitly recorded mission owner label (e.g. `owner: 'local-owner'` on creation) is the actor; a body actor claiming `worker-a` cannot authorize a mission owned by `'owner'` or `'local-owner'`.

> **Single-principal caveat:** this local runtime authenticates one principal (`bootstrap.owner`) via the existing loopback/origin trust fence plus optional `SHALL_API_TOKEN`; there is no per-worker login. Deriving worker/verifier labels from persisted assignment state is the only way to make the ledger usable over HTTP without trusting a body actor; it is **not** real multi-user authentication. See Limitations for the follow-up if multi-user auth is added.

### Personal AI Memory — bundles and lexical retrieval (3)

Registered after `/memory/summary` and **before `/memory/:id`** so `export` / `retrieve` are never captured as ids (legacy item routes still work).

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| GET | `/api/v1/memory/export?projectId=&scope=&includeDeleted=1` | `memory.exportBundle({ projectId, scope, includeDeleted })` | Returns the bundle as an **attachment** (`content-disposition: attachment; filename="shall-memory-export.json"`, `cache-control: no-store`) with `format`, `version`, `filters`, `entries`, `integrity`. `projectId` optional (absent = all scopes); when supplied it must exist (404) and must not be blank (400). `scope` is passed through (invalid scope → 400 from the service; blank → null). `includeDeleted` accepts `1/true` or `0/false` (else 400). |
| POST | `/api/v1/memory/import` | `memory.importBundle(input, { projectIdMap, dryRun })` | Accepts either the wrapper `{ bundle, projectIdMap?, dryRun? }` (unknown wrapper keys → 400) or a raw bundle object as the body. Returns the service result (`dryRun`, `counts`, `imported`, `skipped`), **200** for both preview and commit. **Body cap before parsing:** raw request body limited to `MEMORY_EXPORT_LIMITS.maxBundleBytes` (64 MiB) by default, checked from `content-length` before reading and by `Buffer.byteLength` after reading, before `JSON.parse` → **413**. `SHALL_MEMORY_IMPORT_MAX_BYTES` may only tighten the cap. Empty/invalid JSON/non-object → 400. Tampered/unstructured bundles → 400 from the service (digest + full validation before any write). A `projectIdMap` destination that does not exist in this runtime → 404 before any insert. `dryRun: true` writes nothing. A non-dry-run call records a runtime audit row **after** a successful import: `audit_events.action = 'memory.import'`, `user_id = bootstrap.owner.id`, payload = `{ dryRun:false, format, version, counts, importedIds, skipped, projectIdMap }` (never memory content). |
| GET | `/api/v1/memory/retrieve?projectId=&q=&limit=` | `memory.retrieve({ projectId, query: q, limit })` | `projectId` required (missing/blank → 400, unknown → 404). Returns the service envelope including `mode: 'lexical'`, `semantic: false`, `match: 'all'`, `terms`, `scoring`, `total`, `returned`, `results` (approved-only within the `resolve()` boundary; no embeddings/semantics). `limit` optional integer 1–50 (service validates; invalid → 400); `q` ≤ 500 chars (service validates → 400). |

Integrity boundary (from the handoff): the SHA-256 digest is unkeyed tamper-evidence, **not** a signature; bundles are plaintext and may contain sensitive memory. Owner-only in this runtime means the single-owner local trust fence (loopback/origin + optional `SHALL_API_TOKEN`); there is no additional login.

### Product Intelligence — manual snapshots, diffs, history and linkage (7)

All snapshot reads require an explicit existing `projectId`: missing/blank → 400 (`projectId is required for this project-scoped operation`), unknown → 404. A `sourceId` belonging to another project → 404 `source not found in the explicit project`; a valid other project scope returns an empty result (isolation). Validation errors from the service map via `productError` → 400.

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| POST | `/api/v1/product-intelligence/snapshots` | `productIntelligence.recordSnapshot({ ...body, projectId })` | Body is the handoff snapshot payload. `projectId` required via existing `scopedProject` (body and/or query; both must agree; missing → 400; unknown → 404; foreign source → 404). **201** on create and on an identical replay (`replay:true, inserted:0`); changed same-identity content → 400; empty/bad observations → 400. Manual, source-bound only — no network fetch. |
| GET | `/api/v1/product-intelligence/snapshots?projectId=&sourceId=&includeItems=` | `listSnapshots({ projectId, sourceId, includeItems })` | `{ projectId, generatedAt, snapshots, total, note }` oldest → newest. `includeItems` accepts `true/1` or `false/0` (else 400); `includeItems=true/1` adds decoded `items`. |
| GET | `/api/v1/product-intelligence/snapshot-diff?projectId=&sourceId=&fromSnapshotId=&toSnapshotId=` | `snapshotDiff({ projectId, sourceId, fromSnapshotId, toSnapshotId })` | Defaults to latest vs chronologically previous; explicit ids must belong to the project + source. Missing sourceId → 400; unknown snapshot/project/source → 404; from newer than to → 400. Returns the service diff body (`from`, `to`, `added`, `removed`, `changed`, `unchanged`, `counts`, `changedFields`, `priceChanges`, `identical`, …). |
| GET | `/api/v1/product-intelligence/price-history?projectId=&sourceId=&trackKey=&competitor=&from=&to=` | `priceHistory({ projectId, sourceId, trackKey, competitor, from, to })` | Service `{ projectId, generatedAt, filters, tracks, totals, note }`. Blank optional filters → null. `from`/`to` ISO validation, `from <= to`, track/competitor length and source ownership come from the service (400/404). Amount deltas only with unchanged currency (no FX). |
| GET | `/api/v1/product-intelligence/change-summary?projectId=&sourceId=&trackKey=&competitor=&from=&to=` | `changeSummary({ … })` | Service summary (`snapshots.included/baselines`, `counts`, `byField`, `price`, `events`, `latest`). Windows select which snapshot diffs are counted; the prior snapshot outside the window remains the baseline. Same filter validation as price history. |
| GET | `/api/v1/product-intelligence/backlog-linkage?projectId=&sourceId=&trackKey=` | `backlogLinkage({ projectId, sourceId, trackKey })` | Read-only `{ projectId, generatedAt, filters, tracks, direct, unlinkedOpportunities, totals, note }`. Never creates opportunities, work items or mandatory work; decisions stay explicit owner decisions. |
| GET | `/api/v1/product-intelligence/capabilities` | `productIntelligence.capabilities()` | Global capability boundary (`manualOnly: true`, `networkCalls: false`, `scheduler: false`, `automaticWork: false`, feature flags, collection methods). No project scope needed. |

Existing summary/landscape/observations/sources routes are untouched and still count snapshot observations (service `#obsView` decodes the envelope; API callers see the human `evidenceExcerpt`).

## Shared helpers added to `app.js`

- `scopeErrorFor(c, row, body, notFoundMessage)` — optional explicit project scope for item routes; absent = legacy behaviour, supplied (even empty) must match the row's persisted project; query/body disagreement → 400; non-string body projectId → 400.
- `requiredProjectQuery(c)` — required existing projectId for project-scoped aggregate reads (400 missing/blank, 404 unknown).
- `optionalQueryValue(c, name)` — blank/absent query value → null.
- `boundedLimitQuery(c, max)` — integer limit query in 1..max, else 400; absent → service default.
- `missionOwnerActor(mission)` / `missionStep(mission, stepKey)` — server-side actor/step lookups for the mission ledger.
- `memoryImportBodyLimit` — constant computed per app: 64 MiB default, env override may only tighten.

## Decisions where the handoff left status codes open

- Reality receipts: 201 new / 200 identical replay (per handoff).
- Autopilot execute: 201 real record / 200 dry-run record (both return the record; inspect `status`/`counts`/`decisions` — a run can be `partial`/`failed` inside a 2xx).
- Mission execution mutations: 200 (service returns the mission view including `execution`); GET execution returns the execution projection directly.
- Memory import: 200 for both dry-run preview and commit (matches existing `/api/v1/knowledge/import`); export 200 attachment; oversize 413.
- Product-intelligence POST snapshot: 201 (also on identical replay, with `replay:true, inserted:0`).
- Reads that are explicitly project-scoped use 400 for a missing/blank projectId (app convention) rather than the service's derived 404; unknown project is 404.
- Beyond the literal handoff snippet: optional projectId scope on `GET /reality/receipts/:receiptId`, stricter boolean/limit/outcome query validation, and the optional `GET /product-intelligence/capabilities` route.

## Tests

New file: `apps/local-runtime/test/v5-swarm-wiring-2-api.test.js` — **7 tests, 7 pass, 0 fail** (all success / 400 / 404 / cross-project checks against an in-memory store).

| Test | Coverage |
| --- | --- |
| reality receipts HTTP | 201 new receipt with `projectId` stripped; digest normalisation; matrix moves connected → test_passing; 200 identical replay (`deduped:true`); changed-payload conflict 400; validation 400s (missing exitCode/digest/provenance, unknown key, null/array body) write nothing; 404 foreign/missing capability incl. query/body mismatch; list filters (`status`, `incidentLinked`, invalid values); receipt GET + projectId 404; revision change makes receipt stale; failed receipt counts-as-evidence false/evidenceId null and leaves state unchanged; explicit incident → regressed and `incidentLinked=1` filter; row count 3. |
| autopilot execute/lists | create project + prompt gaps via existing analyze; empty lists; 404s unknown run/wrong project (body & query, empty query); 400s empty/foreign gap ids, non-zero maxSpendUsd, bad maxSteps/dryRun; dry-run previews with zero prompt/audit/execution rows and ignores spoofed `authorizedBy`/`actor`; real execute 201 binds `authorizedBy`/`actor` to `bootstrap.owner.id`, queues `pr_ap_<gapId>` with `mode='plan'`, `work_item_id NULL`, metadata.authorizedBy owner; executions/steps lists with `projectId`, `gapId`, `outcome`, limit validation (0/abc/101/501); rerun skips `already_queued` and queues the second gap; 404 unknown run lists. |
| missions: owner binding + full flow + stop | GET execution states; scope 404/400s; authorize 400s and success with spoofed `actor:'worker-a'` → `authorization.authorizedBy === 'owner'`; queue validation (wrong authorizationId/unknown dep/paid step) then success; assign stranger 400 / unknown step 404 / success assignedBy owner; start bound to persisted assignee (`step_started` actor `worker-a`, body actor `owner` ignored) idempotent; submit evidence, body `actualCostUsd:500` ignored → spend stays $0, `step_submitted` actor worker-a; verify missing evidence 400, then accept with spoofed actor → `verifiedBy:'owner'`; dependent step verify → counts; stop owner-bound/idempotent, post-stop mutations 400, missing condition/reason 400; final execution view. |
| missions: worker/verifier binding + escalations + owner label | unassigned start/submit 400; assignee-bound start/submit; step escalation blocks step, `raisedBy:'owner'`, start/verify 400 while blocked; resolve unknown 404, resolve restores `submitted`, resolvedBy owner, repeat/empty resolution 400; independent accept verify; owner-assigned step can start/submit but verify → 403 and stays submitted; explicit persisted `owner:'local-owner'` becomes `authorizedBy` (body actor 'worker-a' ignored). |
| memory export/import/retrieve | literal routes win over `/:id`; legacy item GET works with project scope; export attachment/format/integrity/digest, project filter, includeDeleted, all scopes, scope filter, invalid project/scope/boolean; lexical retrieve (`mode:'lexical'`, `semantic:false`, term + all-terms match, approved-only browse, isolation, limits 0/51/abc, 501-char q, missing project); same-DB raw bundle re-upload skips existing-id; oversize content-length 413; **second fresh runtime** mapped import: dry-run no writes/no audit, commit imports 2 into mapped project + audit (`user_id` owner, counts/map only, no content), retrieve finds approved but not proposed, replay skipped existing-id, tamper 400, invalid JSON/shapes/wrapper/unknown destination, unmapped source project 400, GET export/content available. |
| memory import body cap | `SHALL_MEMORY_IMPORT_MAX_BYTES=512`: over-cap valid payload → 413, over-cap malformed JSON still 413 (cap before parse), small malformed → 400; env restored. |
| product intelligence | create sources (2 projects); POST snapshot validation (missing/unknown/foreign project, query–body mismatch, empty/bad-category/duplicate track/no-currency observations) leaves 0 rows; 201 first snapshot (`inserted:2`, decoded `evidenceExcerpt`, unique items), 201 replay (`replay:true, inserted:0`), 400 conflict; second snapshot: added 1/removed 1/changed 1, amountDelta 2, percentChange 20; GET snapshots list/status 400/404, includeItems validation, foreign sourceId 404, other project empty; snapshot-diff default + explicit ids, from-newer 400, unknown 404, missing source 400, foreign source 404; price-history totals (3 tracks/4 points/1 change), filters, window, competitor, invalid from/from>to 400, missing/unknown/foreign 404, other project empty; change-summary counts (added 3 incl. baseline, removed 1, changed 1), baselines/price/events/latest, window and `trackKey` filter semantics, validation; backlog-linkage linkage to opportunity, decisionCounts/latestDecision after accept, no work-items created, other-project empty, missing/unknown project; capabilities boundary; legacy summary/landscape/observations/sources still 200. |

Runs from the assigned worktree (Node v24.15.0):

| Command | Result |
| --- | --- |
| `node --check apps/local-runtime/src/app.js` | OK |
| `node --check apps/local-runtime/test/v5-swarm-wiring-2-api.test.js` | OK |
| `node --test apps/local-runtime/test/v5-swarm-wiring-2-api.test.js` | **7 tests, 7 pass, 0 fail** |
| `node --test apps/local-runtime/test/v5-{reality,autopilot,missions,memory,product-intelligence}-api.test.js` | **5 tests, 5 pass, 0 fail** (existing routes) |
| `npm test --workspace @shall/local-runtime` | **144 tests, 144 pass, 0 fail** |
| root `npm test` (all workspaces) | **exit 0** — 25 workspace test scripts, **690 tests, 689 pass, 0 fail, 1 skipped** |

The one skip is pre-existing and unrelated: `packages/shall-execute` `real pinned vendor/cezar (read-only): present, pinned, and still unavailable` — `# vendor/cezar submodule is not initialized in this checkout`. No tests were modified/skipped to obtain a pass.

## Limitations / follow-ups

- **Single-principal actor model (missions).** Owner-only routes act as the persisted mission owner label; worker start/submit act as the persisted step assignee; verification acts as the mission owner when independent; escalation records the mission owner. Body `actor` is ignored everywhere. The local runtime has no per-worker login/permission context, so these are recorded labels, not authenticated distinct humans: any holder of the local API (loopback/origin fence + optional `SHALL_API_TOKEN`) can record a worker action for the recorded assignee. If multi-user auth lands, resolve the authenticated user, require it to equal the mission owner (owner ops), the assignee (start/submit) or be an independent declared workforce member (verify/escalate), and reject mismatches with 403.
- **Owner label consistency is not enforced.** A mission created with an arbitrary `owner` label remains operable by the sole runtime owner under that label (the service compares labels). Body actor cannot change it. Follow-up: normalise mission creation owner to the bootstrap identity (e.g. display name / email / id) or validate it on the execution routes.
- **Owner-assigned step verification.** When the mission owner is also the assignee, independent verification cannot be recorded over HTTP (403) because no second authenticated principal exists.
- **Memory same-DB mapped import skips existing ids.** The service dedupes by memory id and never overwrites, so a mapped import into the same database reports `existing-id` skips. Restore into a fresh database is the working path (covered by the second-runtime test). `dryRun` writes nothing, including no audit; commit audit is a separate insert after the service commit (tiny non-atomic window; ids/counts/map only, never content).
- **Memory import cap is whole-request 64 MiB** (the service bundle cap), so wrapper overhead makes the effective bundle limit slightly tighter than the service's 64 MiB; an env override (`SHALL_MEMORY_IMPORT_MAX_BYTES`) may only tighten it. Export integrity is unkeyed tamper-evidence, not a signature; bundles are plaintext sensitive data; UI not wired here.
- **No UI/browser QA, no migration, no scheduler/worker run, no paid provider call, no network fetch** was performed or added in this scope. Product-intelligence snapshots remain manual/caller-supplied; autopilot executes only by explicit POST (queue read-only plan prompts, no automatic remediation/verification); reality receipts are owner-supplied manual facts (command/digest/excerpt not verified).
- Shared docs (traceability/checkpoint/API inventory) and UI wiring were intentionally not edited in this worker scope.
