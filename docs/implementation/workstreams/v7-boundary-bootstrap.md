# V7.1 P0-03 SW-355 — explicit bootstrap policy scope (first workspace/project) + W353-D1 curated settings install / knowledge write family

**Status:** **BUILT · FIXTURE_TESTED** — behind the ONE existing facade flag (`SHALL_V7_BOUNDARY_FACADE=1` / `createApp({ v7BoundaryFacade: true })`); **DEFAULT OFF**, unchanged when OFF. Pending Lead integration; not MERGED.
**Branch:** `swarm/v7-p003-bootstrap-policy-scope` · **Base:** `5acfb0e` · **Task ID:** SW-355 / P0-03 · **Timeline tree:** `tree-5b69afa374319480`
**Also addresses:** W353-D1 (curated `settings/models/install` bypass + sibling curated settings mutations + unwrapped knowledge write family) and the SW-357/F1 reopen facet (fresh DB → restart with `bootstrapOwner()` returning `created:false`/no `workspaceId` → normal workspace/project scope must still resolve).
**Worktree:** `.worktrees/worker-355-bootstrap-policy` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** `docs/implementation/workstreams/v7-boundary-sink-remote.md` (§bootstrap limitation), `boundarySinks.js`, `executionBoundaryFacade.js`, `executionPolicyRuntime.js`, `packages/shall-product/src/executionPolicy.js`, the `app.js` POST `/api/v1/workspaces`, POST `/api/v1/projects`, Settings → Models and knowledge route bodies, and the w353 validator findings (`W353-D1` + unwrapped knowledge write family).

> **Evidence label:** FIXTURE_TESTED. Temp SQLite file through all 67 migrations, temp dataDir, fixed `v7Now` clock, legacy local-instance owner (plus one gated loopback-IdP test with a second linked non-owner account), a fake marketplace spawn seam and a stub Ollama runtime. No network, no real `ollama pull`, no live provider, no owner data or secret. Not production-verified.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified (+2 net lines: 16,271 → 16,273)** — POST `/api/v1/projects` is now sink-gated (new `project_create`, bootstrap scope only while zero projects); POST `/api/v1/workspaces` asks for the bootstrap scope only while zero projects; `defaultWorkspaceId` falls back to the owner's first workspace on a reused DB; **W353-D1**: curated `POST /api/v1/settings/models/install` is gated as `model_install` with remote destination + egress; sibling `settings/models/sync`, `settings/models/:name/toggle`, `models/sync-local` gated; unwrapped knowledge write family gated (see §5). No new generic policy action; no existing gate removed. |
| `apps/local-runtime/src/boundarySinks.js` | **modified (additive)** — explicit `scope` input (`'bootstrap'` only, anything else denied), `isBootstrapOpen()` helper, bootstrap precondition checks, bootstrap call path to `boundary.authorizeBootstrapSideEffect`, `scope` on the decision/denial response, `scope` in the content-free `v7.boundary.sink` audit payload, normal project-scope resolution fallback to the first real project once any exists. |
| `apps/local-runtime/src/executionBoundaryFacade.js` | **modified (additive)** — `authorizeBootstrapSideEffect(input)`: catches policy errors and calls `policy.evaluateBootstrapOperation(...)`; combines through the same `combinePhase`/envelope as every other final gate. |
| `apps/local-runtime/src/executionPolicyRuntime.js` | **modified (additive)** — `evaluateBootstrapOperation(...)`: the explicit bootstrap policy evaluator (reuses the pure `evaluateExecution` core; filters ONLY the structurally missing `project_missing` reason; policy rules + exact-digest approval still apply). No change to the pure core. |
| `apps/local-runtime/test/v7-bootstrap-policy-scope.test.js` | **NEW** — 8 integration/unit tests (§4). |
| `apps/local-runtime/test/v7-boundary-curated-knowledge.test.js` | **NEW** — 5 integration tests for W353-D1 + sibling curated settings gates + knowledge write family (§5). |
| `apps/local-runtime/test/v7-boundary-sink-remote.test.js` | **modified — approved premise edit only:** added `'project_create'` to `PROJECT_KINDS` (now 31 expected allowed kinds) and the test title 30→31. No negative control or other assertion changed. Integrator-review item. |
| `docs/implementation/workstreams/v7-boundary-bootstrap.md` | **NEW** — this handoff. |

No migration (67 unchanged), no dependency/lockfile change, no UI/client change, no server left running.

## 2. Bootstrap deadlock — design

**Problem (base):** with the facade ON on a fresh DB (zero projects) the sink gate resolves the operation's project from the DB; `workspace_create` → policy `project_missing` (generic fail-closed deadlock) and `POST /api/v1/projects` was not gated at all (silent bypass).

**Fix — ONE explicit, fail-closed bootstrap scope on the SAME sink gate + facade:**

`POST /api/v1/workspaces` and `POST /api/v1/projects` call `v7BoundarySinks.isBootstrapOpen()` (zero `projects` rows) and add `scope: 'bootstrap'` to their `v7SinkGate(...)` input **only when it is true**. A request body can never select the scope (tested: a `scope:'bootstrap'` body field after a project exists is ignored and normal scope denies). With the flag OFF nothing is called.

The gate denies, before any policy allow / any effect, without calling policy:

| Check | Failure code |
|---|---|
| requested `scope` is exactly `'bootstrap'`; any other value denied | `execution_boundary/scope_unknown` |
| kind ∈ `{workspace_create, project_create}` only | `execution_boundary/bootstrap_kind_denied` |
| instance has **zero** projects (`SELECT COUNT(*) FROM projects`) | `execution_boundary/bootstrap_closed` |
| `classification === 'internal'` explicitly (missing/unknown/confidential denied) | `execution_boundary/bootstrap_classification_denied` |
| destination is exactly the kind's local destination (`local:workspace` / `local:project`), no remote/provider/maxClassification | `execution_boundary/bootstrap_destination_denied` |
| actor is the server-bound instance owner (`userId === ownerUserId` from the server-bound `bootstrap.owner.id`); a present auth context must carry that userId (malformed context does not fall back to owner); legacy unconfigured mode = the server owner | `execution_boundary/bootstrap_owner_required` |
| server owner binding exists; workspace scope anchor exists | `execution_boundary/bootstrap_owner_unavailable` / `bootstrap_workspace_required` |
| facade supports bootstrap | `execution_boundary/bootstrap_unsupported` |

Then `boundary.authorizeBootstrapSideEffect({ kind, operationId: 'prompt-run:sink_<kind>_…', revision:1, details:{…details, scope:'bootstrap', bootstrap:true, workspaceId}, workspaceId: anchor, classification:'internal', destination, userId, sessionId, deviceKind })`.

**Policy adapter (`evaluateBootstrapOperation`) re-checks the complete contract from live DB facts** (defense in depth): kind allowlist, zero projects, owner id, internal classification, local destination (and no providerId/maxClassification), operation key + details, workspace-in-owner-scope, policy state integrity (corrupt → deny), live owner account/principal (identityVerified/accountStatus/accountRoles), device (legacy local-instance only when auth is off; auth-configured requires a real owner session), **real workspace-level membership role** derived from the live membership row (never invented; unknown role fails closed in the core), claims, cost `{basis:'included', amountMinor:0}`, unattended `false`, `projectId: null` (no fake project id anywhere).

It then calls the pure `evaluateExecution(state, request)` with those real facts and removes **only** the single reason that structurally cannot exist pre-bootstrap: `project_missing`. Every other reason is kept: `policy_denied`, `policy_requires_approval`, account/principal/membership/device/classification/destination/cost/claims checks and approval digest/scope/expiry validation all still deny. The pure core (`packages/shall-product/src/executionPolicy.js`) is **unchanged**.

- **Policy can deny / require approval bootstrap** via existing admin rules (`POST /api/v1/v7/policy/rules`): global or workspace-scoped, action `execute` (or category `execute`) rules match (`workspace_create` anchor = default/first owner workspace; `project_create` anchor = target workspace). `projectId`-scoped rules cannot match while `projectId === null` (no project exists to scope them).
- **`requires_approval`**: the 403 exposes `executionBoundary.operation` (`action:'execute'`, `workspaceId`, `projectId: null`, `operationId`, `revision:1`, `details` incl. `scope:'bootstrap'`/`bootstrap:true`). Creating an approval from those exact facts (`POST /api/v1/v7/policy/approvals {operation, expiresAt}`) binds `projectId: null`; a wrong-digest approval does not authorize; the exact approval unlocks ONE creation and is consumed once at the final `side_effect` phase (`approvals.consumed` entry; replay same op → `approval_consumed`; different op → `policy_requires_approval`).
- **Operation key**: `bootstrap:workspace-create:<sha24>` / `bootstrap:project-create:<sha24>` (prefix only in bootstrap scope) → operationId `prompt-run:sink_<kind>_<sha24>`; `details` include `scope:'bootstrap'`, `bootstrap:true`, `workspaceId`, hashes only (never raw names/body). Digest is computed with `projectId: null` (verified by recomputing `computeOperationDigest` in the test).
- **Audit**: one content-free `v7.boundary.sink` row per decision; payload adds `scope: 'bootstrap' | 'project' | 'invalid'`; `audit_events.project_id` is **null** for bootstrap rows; `detailsSha256`/`operationKeySha256` only; no raw workspace/project names or body; `user_id` is the authenticated actor (non-owner is recorded too).
- **Once ANY project exists**: `isBootstrapOpen()` is false → routes send no scope → the ordinary project-scoped gate runs (a `scope:'bootstrap'` call is denied `bootstrap_closed`). Normal scope now resolves: explicit `projectId` → first project in `workspaceId`/`defaultWorkspaceId` → **first real project in the instance** (so "once any project exists normal project scope applies" also on a reused DB where `bootstrapOwner()` returns `created:false` with no `workspaceId`); no project at all stays `project_missing` for an unscoped call. `defaultWorkspaceId` also falls back to the owner's first workspace on a reused DB.
- **POST /api/v1/projects is gated in both modes**: after all route-shape/name/kind/workspace/organization/repo validation and before the INSERT. Creates get `project_create` (`classification:'internal'`, destination `local:project`, details hashes only); normal mode anchors on the target workspace's first project (else the first real project).
- **Audit unavailable → deny** still applies to bootstrap (same `appendAudit` path); approval consumption is persisted before the caller proceeds.

## 3. Normal-path changes (behaviour note)

- `boundarySinks.gate` without `scope` now also anchors a projectless-workspace operation to the first real project once any project exists (fallback). With a project in the default workspace this is byte-identical to the old resolution. Only when the default workspace has no project AND none is explicitly named does the new fallback trigger (previously `project_missing`). An explicit `projectId` is never rewritten.
- Claims for a bootstrap decision use resource key `bootstrap-run:<rowId>`; the policy request used `bootstrap-run:<workspaceId>`. Normal claims stay `prompt-run:<rowId>`.
- Everything is behind `if (v7BoundaryFacadeOn)`; flag OFF is unchanged (tested).

## 4. Bootstrap tests (`apps/local-runtime/test/v7-bootstrap-policy-scope.test.js` — 8 tests, 8 pass)

1. **Flag OFF unchanged** — fresh DB: POST `/api/v1/workspaces` + POST `/api/v1/projects` still 201; zero `v7.boundary.sink` audit rows; no policy/spending/egress state rows.
2. **Flag ON fresh DB allow then normal scope** — bootstrap workspace_create + project_create 201; audit rows `scope:'bootstrap'`, `project_id:null`, classification internal, local destination, cost included 0, `prompt-run:sink_` operationId + sha256 digest; content-free (no raw names). After the first project: a workspace-scoped deny rule blocks a new workspace AND `POST /projects` (scope `'project'`, `operation.projectId === <real first project id>`); a body `scope:'bootstrap'` cannot bypass; revoke → normal allow works and writes a `project_create` allow row with scope `'project'`.
3. **Bootstrap deny blocks** — workspace-scoped deny rule on a fresh DB: workspace_create + project_create 403 `policy_denied` before any row; `executionBoundary.scope='bootstrap'`, `operation.projectId===null`, `operation.details.scope='bootstrap'`/`bootstrap:true`, local destination, cost included 0; `computeOperationDigest({projectId:null}) === operationDigest`; both denials audited with `project_id null` and content-free; revoke → 201 both.
4. **Bootstrap requires_approval** — workspace_create 403 `policy_requires_approval`; wrong-digest approval does not authorize; exact operation → approval snapshot `projectId:null` + workspace anchor → 201; consumed once; replay → `approval_consumed`; different op → `policy_requires_approval`; project_create still bootstrap-requires-approval.
5. **Non-owner 403** — gated loopback IdP: signed-in second linked account (its own org/workspace, zero projects) → POST `/api/v1/workspaces` + POST `/api/v1/projects` 403 `execution_boundary/bootstrap_owner_required` before any row; audit rows record the non-owner user id; the owner's own session still bootstrap-creates workspace + project (201).
6. **Invalid/unknown scope denied closed** — gate unit with a stub boundary: `scope:'surprise'` → `scope_unknown`; bootstrap on `workspace_update` → `bootstrap_kind_denied`; confidential/unknown/undefined classification → `bootstrap_classification_denied`; wrong/remote destination or `remote:true` → `bootstrap_destination_denied`; non-owner authContext / malformed authContext → `bootstrap_owner_required`; missing workspace anchor → `bootstrap_workspace_required`; closed after a project exists → `bootstrap_closed`; **policy is never called for any of these**; valid bootstrap calls only `authorizeBootstrapSideEffect` (not the prompt path); after a project exists an unscoped call calls the normal gate.
7. **Explicit-only** — real facade+policy through the gate on a fresh DB: unscoped call → `project_missing` (no silent bootstrap); `scope:'bootstrap'` → allow with `scope:'bootstrap'`, local destination, internal, digest, `publicDecision.projectId===null`.
8. **Reused DB / SW-357 F1 reopen facet** — close + reopen the same DB (`bootstrapOwner()` → `created:false`, no `workspaceId`): bootstrap workspace_create still finds the owner workspace anchor (defaultWorkspaceId fallback) and creates; first project creates (bootstrap); then a deny rule blocks normal-scope workspace/project creation with the real project anchor; revoke → normal allow; a project is also created in the named workspace; close + **reopen again with 2 projects present in default + named workspaces** → `bootstrap.created===false`, `bootstrap.workspaceId===undefined` → POST `/api/v1/workspaces` **201** and POST `/api/v1/projects` **201** with normal `scope:'project'` allow audits (no `project_missing`, no bootstrap reopening).

## 5. W353-D1 fix + siblings + knowledge write family

### W353-D1 — curated `POST /api/v1/settings/models/install`

Now gated BEFORE `modelMarketplace.installModel(...)` / the spawn seam, with the same gate as the legacy route:

- `kind: 'model_install'`, `operationKey: 'settings-model-install:<name>'`, `classification: 'internal'`,
- destination `v7ModelRegistryDestination('ollama', 'https://registry.ollama.ai')` → `{ id: 'model_registry:ollama:origin-<hash>', locality: 'remote', providerId: 'model_registry:ollama', region: 'origin-<hash>' }` (curated installs pull from the Ollama library registry, not hf.co),
- `remote: true`, `channel: 'tool_call'`, `sourceKind: 'telemetry'`, `sourceType: 'system'`, `details:{version:1, route, name}` (hashes/ids only in the audit).

With a deny rule → **403 `policy_denied`**, no shared job, no spawn, one deny audit row, zero egress ledger. With the egress defaults → **403 `quarantine_unknown_classification`** → declare classification → **403 `deny_local_only_policy`** → egress allowlist for the exact providerId/region internal/tool_call → **403 `deny_approval_required`** → egress approval for the exact digest → **202** + exactly one spawn `ollama pull qwen2.5:0.5b`; allow audit row has `destination.locality:'remote'`, `egress.allowed:true`, ledger has quarantine/localOnly/approval/allow entries. Exactly the w339 model-install chain.

### Sibling curated settings mutations

| Route | kind | destination | operationKey |
|---|---|---|---|
| `POST /api/v1/settings/models/sync` | `model_sync_local` | `local:model-runtime` (local) | `settings-model-sync` |
| `POST /api/v1/models/sync-local` (legacy sibling) | `model_sync_local` | `local:model-runtime` (local) | `model-sync-local` |
| `POST /api/v1/settings/models/:name/toggle` | `model_toggle` | `local:model-runtime` (local) | `model-toggle:<name>` |

A deny rule blocks sync/toggle before any `models` row change and before any Ollama runtime call; after revoke sync upserts the installed model and toggle changes lifecycle (`disabled`), both writing allow audit rows. `GET /api/v1/settings/models` remains the read view (its idempotent auto-detect/upsert is unchanged, not a POST mutation) — documented as an explicit read-path exclusion, like w346's "read-only / pure" row.

### Knowledge write family (previously only `POST /:id/verify` was gated)

| Route | kind | classification |
|---|---|---|
| `POST /api/v1/knowledge` | `knowledge_create` | body classification (else `internal`) |
| `POST /api/v1/knowledge/import` | `knowledge_import` | `internal` |
| `PATCH /api/v1/knowledge/:id` | `knowledge_update` | live record classification (`internal` fallback) |
| `POST /api/v1/knowledge/:id/pin` / `unpin` / `restore` | `knowledge_pin` / `knowledge_unpin` / `knowledge_restore` | live record classification |
| `POST /api/v1/knowledge/:id/delete` | `knowledge_delete` | live record classification |
| `POST /api/v1/knowledge/:id/retention` | `knowledge_retention_set` | live record classification |
| `POST /api/v1/knowledge/retention/apply` | `knowledge_retention_apply` | `internal` |
| `POST /api/v1/knowledge/:id/verify` (already gated) | `knowledge_verify` | live record classification |

All use destination `{id:'local:knowledge', locality:'local'}`, `projectId: scope.projectId`, deterministic operation keys (`knowledge-<action>:<recordId>[:<sha24>]`), hash-only details. A small app-local helper `v7KnowledgeSink(c, kind, operationKey, scope, details)` reads the live record classification then calls the same `v7SinkGate`. Gate runs after the explicit project-scope check (and after the import package-projectId check) and before the service call. Deny blocks create/import/verify/PATCH/pin/unpin/restore/delete/retention/retention-apply with zero record change; after revoke the same calls succeed; a record changed to `confidential` gets gate classification `confidential` (denied delete shows it).

### W353 validator tests

w353's `S8` (asserts the curated route bypasses and spawns) and `S9` (asserts the knowledge write family succeeds under deny) are **stale by design** on the Lead/integration branch; Lead owns flipping/superseding them. This worktree's base (`5acfb0e`) predates the w353 merge, so those tests are not present here; our new `v7-boundary-curated-knowledge.test.js` asserts the corrected behaviour (403 policy_denied / egress chain / knowledge deny zero effect).

## 6. Verification (this worktree)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-bootstrap-policy-scope.test.js` | **8 tests / 8 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-boundary-curated-knowledge.test.js` | **5 tests / 5 pass / 0 fail** |
| `node --test <bootstrap + curated/knowledge + 6 existing boundary/facade suites + 3 app-line-budget extraction suites>` | **88 tests / 88 pass / 0 fail** |
| `node --test apps/local-runtime/test/v65-models-marketplace.test.js` | **13 tests / 13 pass / 0 fail** (flag OFF unchanged) |
| `app.js` line budget | **16,272 → 16,273 lines** (v7-p002 mission-extraction gate < 16,277 passes) |
| `node --check apps/local-runtime/src/app.js boundarySinks.js executionBoundaryFacade.js executionPolicyRuntime.js <2 new tests>` | syntax OK |
| `npm test` (repo root, all workspaces) | **exit 0** — aggregated workspace summaries **3552 tests / 3497 pass / 0 fail / 55 skipped** (includes the 8 + 5 new tests; all source changes present; only the final test-file reopen assertions were added afterwards and pass standalone in the 8-test run above) |
| `npm run secret-scan` | **passed** — 1595 tracked text files, 0 findings (current tree incl. new test + handoff) |

Full-suite side-effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` is restored to base before commit (as in prior slices).

## 7. Limits / honest notes

- The pure `evaluateExecution` core is unchanged. The bootstrap waiver is exactly ONE filtered reason (`project_missing`) after all other core facts/reasons were evaluated normally; this is a narrow, explicit bootstrap scope — not a new generic bypass. It applies ONLY to `workspace_create` / `project_create`, ONLY while the instance has zero projects, ONLY for the server-bound instance owner, ONLY internal/local/cost-0.
- **Bootstrap is instance-wide zero-project based**, so if every project is deleted the explicit bootstrap scope becomes available again (by design of the stated predicate; no project exists to scope policy). Rule scoping while bootstrap: global/account/workspace/action/category rules match; `projectId`-scoped rules cannot match (`projectId:null`).
- `workspace_create` bootstrap anchor = default/first owner workspace (the workspace being created does not exist yet); `project_create` bootstrap anchor = the target workspace (required `workspaceId`).
- The approval-for-bootstrap flow requires the operator to copy the exact `executionBoundary.operation` facts from the 403 (protocol is identical to w346/w339 `requires_approval` but with `projectId:null`).
- `knowledge_retention_apply` uses classification `internal` (bulk maintenance; no single record classification); create uses the body classification and the other record routes use the live record classification (fallback internal). Post-gate service validation is unchanged (e.g. wrong `expectedDocVersion` still fails after an allow, and a `requires_approval` approval can be consumed by a request that then fails its business precondition — same caveat as w346).
- `GET /api/v1/settings/models` (read view with idempotent detection/upsert) and GET routes generally remain ungated. `POST /api/v1/models/sync-local` was gated alongside the curated sync because it shares the same underlying operation.
- w346 premise edit (approved by Lead): `v7-boundary-sink-remote.test.js` expected kind set + 30→31 title only. Integrator review requested.
- SW-357/F1 reopen facet explicitly covered: both the `defaultWorkspaceId` fallback (owner's first workspace when `bootstrapOwner()` is a reuse with no `workspaceId`) and the normal `boundarySinks.gate` first-real-project fallback resolve across a restart; tested with projects in the default and a named workspace.
- No new naming/style exception, no new flag; no changes to the w353 test files (not on this base), migrations, `v3-client`, CSS or packages.
- FIXTURE_TESTED only; no production/real-owner verification.

## 8. Next integration steps (Lead)

1. Review/merge; only `app.js` is shared (+7 net lines, in-line gates appended to existing lines to respect the 16,277 line gate) and `executionPolicyRuntime.js`/`boundarySinks.js`/`executionBoundaryFacade.js` are additive.
2. Flip/supersede w353 `S8` (curated settings install bypass) and `S9` (knowledge write family); the w353 harness expects `kind:'model_install'`, `classification:'internal'`, 403 `policy_denied`, no spawn on deny — our new test asserts the same.
3. Re-run focused suites + full `npm test` + secret scan; keep `SHALL_V7_BOUNDARY_FACADE` default OFF.
4. Follow-ups: other untriaged families from w346 §7 (remote-control events/snapshot/sweep, device heartbeat, compute node register/lease, other product surfaces); no claim that P0-03 is complete.
