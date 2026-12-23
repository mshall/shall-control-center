# V10 R03/R04 / SW-361 — independent runtime tenant-isolation validation (test-only)

> **Status:** BUILT · **RUNTIME_ISOLATION_EXERCISED_IN_OS_TEMP (synthetic, loopback IdP, temp SQLite)** — **14** `node:test` tests; 123 recorded API checks, 0 other-tenant sentinel hits, 0 unexpected statuses. **Findings: 3 high / 1 medium / 2 low / 1 info. R03 is NOT complete; R04 qualification was NOT executed. NOT merged, NOT a release claim, no real data.**
> **Branch:** `swarm/v10-r03-runtime-isolation-validation` · **Base:** `d368e4a4a97cf1be505d5b1348d4400be9a4bbd4`
> **Worktree:** `.worktrees/worker-361-runtime-isolation`
> **Task:** SW-361/R03/R04 · **Timeline:** tree-5b69afa374319480 (parent session tree; no separate tree id was assigned to this worker)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64
> **Evidence:** `reports/evidence/v10-r03-runtime-isolation-2026-12-23.json`
> **Labels:** SYNTHETIC · TEMP_SQLITE · TEMP_DATADIR · LOOPBACK_IDP · REAL_RUNTIME_ROUTES · TEST_ONLY · NO_REAL_DATA · INDEPENDENT_VALIDATION · NO_SOURCE_EDITS · NOT_R03_COMPLETE · NOT_MERGED_BY_WORKER

This is the runtime follow-up to w352's git/file-only rehearsal. It takes the eight `R03-ISO-*` runtime surfaces that w352 honestly recorded as **unexecuted** — search, caches, embeddings, memory, exports, logs/audit, plugin config, worker queue scheduling — and exercises the **real auth-gated runtime routes** (`createApp`) with two synthetic tenants, a temp SQLite DB, a temp dataDir and the loopback test IdP.

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r03-runtime-isolation.test.js` | **NEW** — the validation harness and 14 `node:test` assertions over the observed checks/findings |
| `docs/implementation/workstreams/v10-r03-runtime-isolation.md` | **NEW** — this handoff |
| `reports/evidence/v10-r03-runtime-isolation-2026-12-23.json` | **NEW** — observed evidence report (written by the opt-in `SHALL_V10_R03_WRITE_EVIDENCE=1` run) |

**No source, existing test, fixture, migration, route, UI, scheduler, persistence or plugin was modified.** `node_modules` was copied from the main checkout only to run the suites; it is gitignored/untracked and not committed. No merge, rebase or push was performed by this worker.

## 2. What was actually run

`createApp({ dbPath: <temp>/r03-runtime-isolation.sqlite, dataDir: <temp>, autoStartScheduler: false, authTestIdp: <loopback IdP> })` — real migrations, real middleware, real route handlers. Everything lives under `os.tmpdir()/shall-v10-r03-sw361-*` and is removed before the test process ends.

| Element | Value |
|---|---|
| Temp root | `os.tmpdir()/shall-v10-r03-sw361-*` (asserted outside the repo; removed; 0 same-prefix leftovers) |
| Temp dataDir | same temp root — `r03-runtime-isolation.sqlite`, `attachments/`, `outbox-accounts/`, `v7-remote-control.replay-seed` observed; no `.log`/`.ndjson`, no export dir |
| Identity provider | `startLoopbackTestIdentityProvider` (`SHALL_TEST_ONLY_IDP=1`) with 2 synthetic users; env reset like the other auth tests |
| Principal A | instance owner — the bootstrap owner account of the **fresh temp DB** (Tenant A) |
| Principal B | **second, non-instance-owner** account: `org_owner` of the explicitly created synthetic **Tenant B** (`t_r03_tenant_b`); distinct accountId + distinct tenantId from A |
| Tenant A | bootstrap tenant + its bootstrap workspace (`:workspaceA`) + synthetic project `p_r03_owner_a` |
| Tenant B | created via SQL: `t_r03_tenant_b` → `o_r03_tenant_b` → `u_r03_tenant_b` → `w_r03_tenant_b` → `p_r03_tenant_b` |
| Identity link | `AccountMigrationService.issueOwnerProof` + `prepareLink` + `completeLink` for both accounts (test-only verifier), then real sign-in through the loopback IdP |
| Sentinels | `A = R03A-SENTINEL-4b1d9c`, `B = R03B-SENTINEL-8e7a2f` (distinct, synthetic) |

A fresh temp DB is the only data source; no real organization, patient, customer, credential, repo or network endpoint is involved. The loopback IdP is imported by the test only.

### 2.1 Synthetic fixture seeded (all disposable)

| Row family | Count | How |
|---|---|---|
| tenants / workspaces / projects | 2 / 2 / 2 | bootstrap tenant A + SQL-created Tenant B |
| knowledge records | 2 (`kr_r03_a`, `kr_r03_b`) | direct SQL seed (content carries own sentinel) |
| context_graph nodes | 2 (`cn_r03_a`, `cn_r03_b`) | direct SQL seed |
| memory entries | 2 (`mem_r03_a`, `mem_r03_b`) | direct SQL seed (project-scoped, approved) |
| permission_events | 2 (`pe_r03_a`, `pe_r03_b`) | direct SQL seed (own user + projectId) |
| plugin rows / plugin_events | 1 / 2 (`pev_r03_a`, `pev_r03_b`) | SQL seed; events attributed to each account/tenant |
| schedules | 2 | **real `POST /api/v1/schedules`** for each tenant's project |
| prompt_runs (queue) | 2 | **real `POST /api/v1/prompts`** for each tenant's project |
| attachments | 2 | **real multipart `POST /api/v1/attachments`** (own sentinel bytes) |
| plugin config write | 1 | **real `PATCH /api/v1/plugins/:id/config`** as owner |

The seed is direct SQL only for rows that have no create route; every probe goes through the real HTTP runtime.

## 3. Observed results — 8 R03-ISO surfaces

123 recorded checks: 54 allowed, 4 created, 62 denied, 3 refused (unscoped 400/404), **0 unexpected**, **0 cross-tenant sentinel hits**. Every denied check was `403`/`404` with an `authz/*` code (`deniedWithoutAuthzCode = 0`). `crossTenantDenials = 62`.

| R03-ISO surface | Bucket `checks` | Observed result | Status |
|---|---|---|---|
| **search** | 12 (4 allowed, 6 denied, 2 refused) | `knowledge/search` + `context-graph/search` own-project results carry own sentinel only; B→A and A→B both `404 authz/not-found`; cross node/record get denied; unscoped search refused (400 / 404). Search is SQL/filter based; no embeddings. | **verified in scope** |
| **caches** | 0 tenant-content cache checks | No tenant-content result cache exists in the runtime (maps are static help, adapter health, auth/account bookkeeping). **Cache-Control gap:** only memory export sets `no-store`; workspace list, project list, project context, context export, knowledge search, context-graph search, memory list, schedule list and prompt list return **no** `Cache-Control` header. | **gap (low) + info** — R03-ISO-F5, R03-ISO-F7 |
| **embeddings** | 1 (allowed) | `memory/retrieve` → `mode: "lexical"`, `semantic: false`. `context-graph/search` note: “Literal case-insensitive substring matching over node labels, summaries and source ids only; no embeddings, vector index or semantic search.” No embedding table/code path. | **not implemented — cannot be validated (high)** — R03-ISO-F1 |
| **memory** | 22 (9 allowed, 13 denied) | Per-project memory list/get/summary/resolve/retrieve are w58-filtered. Unscoped lists return only the caller's rows. **IDOR attempts** (PATCH / approve / delete / create-in-A-project / cross get / cross projectId) → all `404 authz/not-found`. A row unchanged (title/content/status) and no row created after the attempts. | **verified in scope** |
| **exports** | 14 (8 allowed, 6 denied) | memory (explicit + unscoped), knowledge and project-context exports: payloads contain own sentinel only; cross-tenant export → `404 authz/not-found`; memory export has `sha256` integrity digest, `cache-control: no-store`, attachment filename. | **verified in scope** |
| **logs / audit** | 12 (8 allowed, 4 denied) | `permissions/audit` (with and without `projectId`) returns only caller-owned + own-project rows both directions (SQL user predicate before LIMIT); cross `?projectId` → 404. `plugins/:id/events` only own-account rows. **V7 context audit/entries are instance-owner-only** (`B` → `403 authz/route-not-wired`, `A` → 200) and owner-scoped — no tenant partition. `audit_events` has no read route; 0 log files on disk. | **partial — gap (medium)** — R03-ISO-F3, F4 |
| **plugin config** | 10 (4 allowed, 6 denied) | Plugin registry/config is **instance-global and owner-only**: B gets `403 authz/route-not-wired` for list / get / PATCH config; `plugins` has no tenant column; B's denied PATCH left the owner's `config_json` unchanged. `plugin_events` list is account-scoped (verified). Plugin connections are `(userKey, workspaceId)`-scoped; cross-workspace access denied. | **partial — gap (high)** — R03-ISO-F2 |
| **worker queue scheduling** | 24 (5 allowed, 4 created, 15 denied) | `schedules` rows carry **session-derived** `tenantId`, `ownerUserId`, `workspaceId`, `projectId` (B's = Tenant B / B user). Lists and by-id/history/patch/pause/skip/delete are separated both directions; cross-tenant id guesses → `404 authz/not-found`; B cannot create in A project; A's schedule remained `active` with the same revision/title and no `HIJACKED` row exists. Prompt queue: create/list/get/cancel/send-now separated both directions; A's prompt stayed `queued`, no cross row landed. | **verified in scope** |
| **filesystem** | 8 (4 allowed, 3 denied, 1 refused) | Attachment uploads for both tenants land in one shared `<temp>/attachments/` dir, but cross-tenant file read + upload are denied (`404 authz/not-found`) and each file contains only its own sentinel. A per-account outbox file `outbox-accounts/<sha256(accountId)[:32]>.sqlite` is created only for B. All writes are under the removed OS temp root; 0 log files; no export dir; no attachments dir in the repo. | **verified in scope + low note** — R03-ISO-F6 |

### 3.1 Workspace/project and IDOR swaps (20 checks, 9 denied)

- A workspace/project lists contain only Tenant A; B only Tenant B. Both `GET /api/v1/workspaces/:id` own → 200; own `projects?workspaceId=` filter → only own project.
- Both directions: `GET /api/v1/workspaces/:otherId`, `GET /api/v1/projects?workspaceId=:otherId` → `404 authz/not-found`.
- B id-swap mutations all denied: PATCH A workspace, create workspace in A's org, create project in A workspace, move A project into B workspace, DELETE A workspace. A's workspace name and project name unchanged; no `HIJACKED-BY-B` row was written.
- `GET /api/v1/state/summary`: A projects = 1, B projects = 1 (each counts only its accessible project).

### 3.2 Cross-tenant denials by direction

Every cross-tenant probe was run **both ways** (B guessing A ids, A guessing B ids). The instance owner is **not** a tenant wildcard for w58-scoped routes: A→B calls return `404 authz/not-found` too. This held for workspace get/list filter, knowledge search, graph search, graph node, knowledge record, project context, memory list/get/summary/resolve/retrieve, memory mutations, all exports, permissions audit, plugin connections, schedule get/history/list/patch/pause/skip/delete/create, prompt list/get/cancel/send-now, and attachment reads.

## 4. Findings — honest gaps with severity and remedy

| ID | Surface | Severity | Observation | Remedy | Blocks R03? |
|---|---|---|---|---|---|
| **R03-ISO-F1** | embeddings | **high** | No embedding/vector index exists. `memory/retrieve` is `lexical`/`semantic:false`; `context-graph/search` note says it is literal substring matching with “no embeddings, vector index or semantic search”. Surface cannot be validated. | Implement a tenant/workspace-keyed embedding store constrained by the same w58-accessible project ids, or formally remove embeddings from R03 acceptance as not implemented. | yes |
| **R03-ISO-F2** | plugin-config | **high** | Plugin registry/config has no tenant concept: `plugins` has no tenant/account/workspace column; config is instance-global and owner-only. B (org_owner of its own tenant) → `403 authz/route-not-wired` for list/get/PATCH config; owner's `config_json` is global and was unchanged by B's denied PATCH. Only `plugin_events` (account-scoped) and connections (userKey+workspace) are principal-scoped. | Add tenant/workspace ownership to registry/config (or a per-tenant overlay) + w58 gating; until then document plugin config as instance-admin-only and record the plugin surface as a gap. | yes |
| **R03-ISO-F3** | memory-context (V7 context manager) | **high** | `/api/v1/v7/context/entries` and `/api/v1/v7/context/audit` are instance-owner-only (`B` 403 `authz/route-not-wired`, `A` 200) and the V7 context store is owner-scoped state — no tenant/workspace/project partition exists to validate. | Scope context entries by workspace/project (derive tenant) and wire per-principal w58 authorization like memory/context-graph; or declare the V7 context manager an instance singleton and exclude it from per-tenant claims. | yes |
| **R03-ISO-F4** | audit-logs | **medium** | Verified scoped feeds: `permissions/audit` (caller user + project predicate before LIMIT) and `plugins/:id/events` (own account before LIMIT). `audit_events` is written by the runtime but exposes **no read route**; no per-tenant log files are written (0 `.log`/`.ndjson` in temp dataDir); V7 context audit is owner-only. Generic log/audit isolation is unproven. | Expose a tenant/project-scoped audit read (SQL filter before LIMIT) with w58 authorization, or document `audit_events` as internal write-only and name the scoped feeds as the audit surface. | yes |
| **R03-ISO-F5** | caches | **low** | Tenant-scoped GET responses carry no `Cache-Control: no-store` except memory export (observed `null` for workspace/project list, project context, context export, knowledge search, context-graph search, memory list, schedule list, prompt list). | Add `no-store` (and `Vary: Cookie`) on authenticated data routes as already done for memory export; key any future result cache by authorized project ids/tenant. | no |
| **R03-ISO-F6** | filesystem | **low** | Attachments and SQLite live in a shared namespace: both tenants' bytes in one `<dataDir>/attachments` directory (no per-tenant subdirectory); canonical DB holds both tenants' rows. Cross-tenant file reads/uploads were denied 404 and the other sentinel was never served; only B got a per-account outbox file. | Keep parent-project authorization as the boundary (verified); optionally add per-tenant subdirs and document the shared-store model. | no |
| **R03-ISO-F7** | caches | **info** | No tenant-content cache exists to validate. In-memory maps in `app.js` are static help, plugin adapter health (adapter-id keyed), auth attempts or per-account bookkeeping — no tenant content is cached. | No action today; when a cache is added, include tenant/project authorization in the key and invalidate on membership/share revocation. | no |

**Finding totals:** 3 high, 1 medium, 2 low, 1 info. Four findings (F1–F4) block any R03-complete claim.

## 5. Honest coverage / what is NOT claimed

- **R03 is NOT complete.** `scope.r03Complete = false`, `scope.r04QualificationExecuted = false`. Two of the eight surfaces are not implemented/partial (embeddings absent; logs/plugins partial gaps); four findings block completeness.
- **In-scope verified** (no cross-tenant leak found for the probed routes): workspace/project listing + get-by-id + denied IDOR mutations, knowledge/context-graph search, memory + project context, memory/knowledge/context exports, permissions audit + plugin events, schedule + prompt queue separation, attachment file access.
- **Not verified / gaps**: embeddings (absent), generic `audit_events` read/logs (no API/no files), plugin registry/config tenant isolation (no tenant concept), V7 context manager tenant isolation (owner-only), caches (no tenant-content cache exists).
- The second principal is `org_owner` **inside its own Tenant B** (highest role in its tenant) but is **not** the instance owner. Lower-role members (engineer/observer/reviewer) and the non-org_owner workspace-list fallback path were **not** exercised.
- Only the eight surface families and the recorded routes were probed. Approvals, backups, emergency control, remote control, capture, devices, etc. are out of scope.
- The shared SQLite DB and shared attachments dir physically contain both tenants; the validated boundary is **API-level authorization**, not per-tenant filesystem encryption/separation.
- Single-process runtime; no multi-process concurrency, crash/restart, backup/restore or scheduler-executor run. `autoStartScheduler: false`; schedules/prompts remain queued to prove separation.
- The worker performed this validation itself; there is **no independent human review**, release gate, or R04 permission/denial qualification sign-off.
- Synthetic only; the loopback IdP is a test-only module. No real IdP, real data or external network was used.
- The w352 doc's eight unexecuted `R03-ISO-*` surfaces are now **partially** executed here — not fully closed.

## 6. Reproduce

```bash
cd .worktrees/worker-361-runtime-isolation

# Focused (read-only; asserts the committed evidence matches a fresh observation):
node --test --test-reporter=spec apps/local-runtime/test/v10-r03-runtime-isolation.test.js

# Re-write the evidence report from an actual run (only that file is written):
SHALL_V10_R03_WRITE_EVIDENCE=1 node --test apps/local-runtime/test/v10-r03-runtime-isolation.test.js

# Suites / scan:
npm test
npm run secret-scan
```

`node_modules` must exist in the worktree for the suites (copied from the main checkout; gitignored/untracked). The default run creates and deletes its own temp tree under `os.tmpdir()/shall-v10-r03-sw361-*` and does not modify the repository.

## 7. Verification results

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r03-runtime-isolation.test.js` (read-only rerun, twice) | **14 tests / 14 pass / 0 fail / 0 skipped**, exit 0; committed evidence matched the fresh observation both times |
| `SHALL_V10_R03_WRITE_EVIDENCE=1 node --test apps/local-runtime/test/v10-r03-runtime-isolation.test.js` | **14 / 14 pass**, wrote the evidence JSON, exit 0 |
| `npm test` (full workspace suite, clean third attempt) | **exit 0** — 3628 tests, 3572 pass, **0 fail**, 56 skipped, 0 cancelled, 0 todo; includes this file's **14 passing tests, 0 skips** |
| `npm run secret-scan` | **passed: 1610 tracked text files, 0 findings** (current tree only; includes the 3 new files) |

Full-suite note (honest): the first two `npm test` attempts each ended exit 1 on **one unrelated pre-existing flaky test** — first `v64-owner-migration.test.js` "identity collision, missing/expired ticket and verifier failure fail closed" with `fetch failed / read ECONNRESET`, then the Godot 4.8 headless `godotReference.test.js` "cinematic starts on first panel" self-test. Both passed 14/14 and 3/3 respectively when rerun in isolation, local-runtime was already fully green on the second attempt (1606 tests, 1552 pass, 0 fail, 54 skipped), and the third full attempt was **fully green (exit 0)**. Like w352, the full suite rewrites the pre-existing tracked `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` after every run. Final `git status --short` contains **only the three new files** and no tracked modification.

### Evidence digest pins (from the report)

- schema `shall.v10.r03.runtimeIsolationValidation.v1`
- checks `123` · allowed `54` · created `4` · denied `62` · refused `3` · unexpected `0` · cross-tenant sentinel hits `0`
- findings `R03-ISO-F1..F7` (3 high / 1 medium / 2 low / 1 info)
- sentinels `R03A-SENTINEL-4b1d9c` / `R03B-SENTINEL-8e7a2f`
- principal A account matches bootstrap owner; principal B `acc_u_r03_tenant_b`, tenant `t_r03_tenant_b`
- temporary root `os.tmpdir()/shall-v10-r03-sw361-*` removed with 0 same-prefix leftovers

## 8. Lead handoff

The three files are additive. Merge the branch commit with the evidence and this doc; no source, migration, route or existing test changed. Rerun the focused test after merging to confirm the committed evidence still matches a fresh observation.

**Do not treat this as R03 completion, R04 qualification, release evidence or independent human review.** The evidence boundary is synthetic OS-temp runtime validation only: four of the eight R03-ISO surfaces are verified in scope (search, memory, exports, worker queue), two are partial gaps (audit/logs, plugin config), one is not implemented (embeddings) and caches have no tenant-content cache to test (plus a no-store header gap).
