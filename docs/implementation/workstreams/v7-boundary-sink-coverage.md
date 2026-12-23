# V7.1 P0-03 / P0-11 — boundary sink coverage for previously unwrapped owner side effects

**Status:** **BUILT · FIXTURE_TESTED** — opt-in behind the ONE facade flag (`SHALL_V7_BOUNDARY_FACADE=1` / `createApp({ v7BoundaryFacade: true })`); **DEFAULT OFF**, unchanged when OFF. Pending Lead integration; not MERGED.
**Branch:** `swarm/v7-p003-p011-boundary-sinks` · **Base:** `f84aadd` · **Task ID:** SW-331 / P0-03 / P0-11 · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-331-boundary-sinks` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.x

**Directives read:** `v7-execution-boundary-facade.md`, `v7-p003-policy-runtime.md`, `v7-p011-egress-runtime.md`; P0-03 (one policy decision at every execution boundary, fail closed, approval bound to the exact digest, immediately before side effects) and P0-11 (final outbound classification/destination, unknown quarantine, redacted ledger).

> **Evidence label:** FIXTURE_TESTED. Temp SQLite file through all 67 migrations, temp dataDir, gated loopback IdP owner, fixed clock, temp repair/capture/backup fixtures, injected plugin adapter stub + synthetic OAuth provider. No live provider/network/owner data/secret. Not production-verified.

## 1. Scope files (only these)

| File | Change |
|---|---|
| `apps/local-runtime/src/boundarySinks.js` | **NEW** — additive boundary gate for owner side-effect sinks. Builds one normalised immutable operation descriptor and drives the existing facade final policy gate (`authorizePromptSideEffect`: `phase:'side_effect'`, exact-digest approval consumed once, one facade classification snapshot) and, for remote destinations, egress's shared final gate (`boundary.attemptRemote`) BEFORE the effect. Appends one content-free `audit_events` row (`action='v7.boundary.sink'`) per decision. Exports the denial response + destination/body-hash helpers. |
| `apps/local-runtime/src/app.js` | **modified** — instantiates the gate right after `createExecutionBoundaryFacade`; calls `v7SinkGate(...)` in the existing handlers for the routes in §3. No legacy prompt gate was duplicated or removed. The prompt/Night Shift/direct-execute paths are untouched. |
| `apps/local-runtime/test/v7-boundary-sink-coverage.test.js` | **NEW** — 10 integration tests (§6). |
| `docs/implementation/workstreams/v7-boundary-sink-coverage.md` | **NEW** — this handoff. |

No migration (67 unchanged), no `packages/*` change, no dependency/lockfile change, no `v3-client`/UI change, no other shared file touched. No server/port/watcher left running.

## 2. Activation / default (honest)

| Condition | State | Effect |
|---|---|---|
| Default: no `SHALL_V7_BOUNDARY_FACADE=1` / no `v7BoundaryFacade` option | **inactive** | `v7BoundarySinks.gate()` returns `{enforced:false, allowed:true, skipped:true}` immediately; **no DB read or write** in the gate (no state row, no audit row). Every touched route behaves exactly as before (tested: permission decide, capture opt-in+preview, repair apply, plugin action still work; no `v7.executionPolicy.state.v1` / spending / egress row and zero `v7.boundary.sink` audit rows). |
| `SHALL_V7_BOUNDARY_FACADE=1` / `v7BoundaryFacade: true` | **active** | Every route in §3 is gated. The same facade flag activates policy + unified spending + egress (existing behaviour). |
| Flag ON, default owner policy | owner local `execute` allowed | Local owner operations still work (capture/repair/plugin action/backup live commit), with an allow audit row. |
| Flag ON, owner `deny` rule on action `execute` | denied before effect | 403 with `{code, executionBoundary}`; no state change, zero executor calls (tested per route family). |
| Flag ON, owner `requires_approval` rule | held with exact-digest binding | 403 `policy_requires_approval`; use `executionBoundary.operation` to `POST /api/v1/v7/policy/approvals {operation}`; the same request then runs once and the approval is consumed. |
| Flag ON, remote destination | egress final gate | Undeclared source = `quarantine_unknown_classification`; declared internal + default local-only = `deny_local_only_policy`; confidential = prohibited on remote; only exact egress allowlist + exact egress approval = `allow_remote_with_basis` (no remote allow was enabled by default; no confidential allow is possible). |

## 3. Covered routes / kinds (all gate before the existing effect)

Every gate call passes `kind`, a deterministic `operationKey`, server-derived `authContext`, `classification`, `destination`, and content-free `details`. The gate builds:

- **operation identity:** `operationId = prompt-run:sink_<kind>_<sha256(kind\noperationKey)[0..24]>`, revision `1`, details `{promptId, projectId, mode:'execute', promptSha256: sha256(canonical normalised details), permissionMode:'auto'}` — i.e. the same immutable-digest contract the facade uses for prompts. Repeating the same request is the same operation (its approval can be consumed only once); changing the normalised details changes the digest.
- **action / category:** `execute` / `execute` (the existing policy adapter derives action from mode; the specific sink is in `kind` + the normalised details rather than a bespoke action name — honest limit §7).
- **classification:** a concrete value per route (sensitive local routes = `confidential`, governance/backup/internal = `internal`); the facade's ONE snapshot (policy content + declared metadata) is authoritative and is returned in the decision/audit.
- **destination:** explicit; local (`local:repair`, `local:capture`, `local:plugin`, `local:backup`, `local:runtime`) or remote provider-OAuth (`providerId:'plugin_oauth:<provider>'`, `region:'origin-<sha16>'`).
- **cost:** `{basis:'included', amountMinor:0}` (no marginal price in this local owner runtime).
- **claims:** the held claim for the one `prompt-run:sink_...` resource (owner-session account + project workspace, 5-minute expiry); a state-changing operation without it would fail closed.
- **audit:** one `audit_events` row per allow/deny (`v7.boundary.sink`), content-free: schema/kind/decision/code/boundary/operation id+digest/action/category/classification/destination id+locality/cost/egress summary/reason codes/details sha256. If the audit insert fails an allow becomes a deny `execution_boundary/audit_unavailable`.
- **visible error:** 403 `{error, code, executionBoundary:{schema,kind,decision,allowed:false,operationId,operationRevision,operationDigest,action,category,classification,destination,cost,claims,reasons,obligations,operation,egress}}` + `x-shall-execution-boundary: denied`. `executionBoundary.operation` contains the exact facts accepted by `POST /api/v1/v7/policy/approvals {operation}`; remote denials expose the egress code/digest in `executionBoundary.egress`.

| Route (mutation) | kind | classification | destination / egress |
|---|---|---|---|
| `POST /api/v1/permission-proposals/:id/decide` | `permission_proposal_decide` | internal | local |
| `POST /api/v1/permissions/grants` | `permission_grant_create` | internal | local |
| `POST /api/v1/permissions/grants/:id/revoke` | `permission_grant_revoke` | internal | local |
| `POST /api/v1/permissions/revoke-all` | `permission_revoke_all` | internal | local |
| `POST /api/v1/repairs/apply` (safe repair API) | `repair_apply` | internal | local:repair |
| `POST /api/v1/capture/finder/preview` | `capture_finder_preview` | confidential | local:capture |
| `POST /api/v1/capture/screenshots/preview` | `capture_screenshot_preview` | confidential | local:capture |
| `POST /api/v1/capture/previews/:id/permission/request` | `capture_permission_request` | confidential | local:capture |
| `POST /api/v1/capture/previews/:id/permission/resolve` | `capture_permission_resolve` | confidential | local:capture |
| `POST /api/v1/capture/previews/:id/consent` | `capture_consent` | confidential | local:capture |
| `POST /api/v1/capture/previews/:id/{cancel,deny,revoke,complete,fail}` | `capture_<action>` | confidential | local:capture |
| `PUT /api/v1/capture/opt-in` | `capture_opt_in` | internal | local:capture |
| `POST /api/v1/capture/revoke-all` | `capture_revoke_all` | internal | local:capture |
| `POST /api/v1/plugins/:id/action` (read-only local adapters) | `plugin_action` | confidential | local:plugin |
| `POST /api/v1/plugins/connections/:provider/begin` | `plugin_connection_begin` | internal | **remote** egress (`plugin_oauth:<provider>`, channel `dispatch`) |
| `GET /api/v1/plugins/connections/:provider/callback` | `plugin_connection_callback` | internal | **remote** egress (`plugin_oauth:<provider>`, channel `dispatch`); JSON denial returns the full boundary body, HTML keeps the existing safe error reply |
| `POST /api/v1/plugins/connections/:connectionId/disconnect` | `plugin_connection_disconnect` | confidential | local:plugin |
| `POST /api/v1/plugins/connections/:connectionId/default` | `plugin_connection_default` | internal | local:plugin |
| `POST /api/v1/v7/backups/staging/:stagingId/commit` (incl. `target:'live'`) | `backup_restore_commit` | confidential when `target:'live'`, else internal | local:backup |
| `POST /api/v1/v7/backups/retention/apply` | `backup_retention_apply` | internal | local:backup |

Notes:
- The gate runs **after** existing validation/authorization/ownership checks and **before** the service/executor call (decision, consent, repair apply, plugin registry invoke, connection lifecycle mutation, backup commit write). With a denied gate the handler returns early — nothing is written and no executor is reached.
- Capture's own w58/session authorization and preview-digest confirmation stay in force; the boundary gate is additive, not a replacement. Permission proposal ownership/404 semantics stay in force (an unknown/foreign proposal is not evaluated).
- "No duplicate legacy+facade holds": these routes had **no** legacy v7 policy gate, so nothing is called twice; the new gate is the only policy evaluation for them. Prompt dispatch after a permission decision still goes through the existing facade prompt path (a different boundary).
- Local destinations are policy-gated and audited but are not written to egress's outbound ledger (the egress runtime only ledger-records remote attempts, matching its documented local behaviour).

## 4. Remote egress path in detail

For a `remote:true` gate only (plugin connection begin/callback):

1. The facade final policy gate runs first with the remote destination + the facade classification snapshot. Non-allow ⇒ return the policy denial; no egress ledger entry, no effect.
2. On policy allow, `boundary.attemptRemote({operationId, content: canonical details JSON, destination, channel:'dispatch', sourceId, sourceKind, sourceType}, noopSink)` runs immediately before the handler's effect:
   - `operationId` is the SAME `prompt-run:sink_...` identity the policy decision used; `content` is the same canonical details JSON (content-free: provider, workspace, body sha256).
   - generic source classification comes from the existing owner declarations keyed by that `operationId` (`POST /api/v1/v7/egress/classifications {classification, operationId}`); undeclared ⇒ `quarantine_unknown_classification` (deny), never a silent allow.
   - exact destination allowlist (owner `POST /api/v1/v7/egress/policy`) is required; default `localOnly` ⇒ `deny_local_only_policy`.
   - external exact egress approval is required (`POST /api/v1/v7/egress/approvals` with the denial's `executionBoundary.egress.operationDigest`, that classification, destination and channel). Only then does attemptRemote return allowed and the handler proceed.
   - confidential/highly_confidential on remote is prohibited (policy `classification_remote_prohibited` first here; egress's own `deny_classification_remote_prohibited` is the same pure rule). Confirmed confidential never reaches the authorization URL / provider verification.
3. The egress ledger records the deny/quarantine/allow entry (content-free) exactly as the existing runtime does. The gateway's own audit row records the egress summary.

## 5. Security properties / fail-closed behaviour

- Unknown/missing/corrupt policy or egress state flows through the existing adapters: corrupt policy state → deny `execution_policy/state_corrupt`; corrupt egress → egress state-corrupt deny; no effect.
- Missing device/session facts → policy `device_missing` / `device_revoked` etc. (no silent local-instance fallback when an auth context exists but has no session id).
- No project scope resolvable (no project in the workspace) → policy `project_missing` deny (fail closed; a workspace with no project cannot perform a sink operation).
- Full-admin permission mode / grants are not invented; the sink operations use permissionMode `auto`.
- `requires_approval` is bound to the exact operation digest + revision + scope; consumed once before the effect (facade/executionPolicy semantics). Replying a consumed digest → `approval_consumed`; expired → `approval_expired`; an approval for another digest does not authorize (stays `policy_requires_approval`).
- The audit payload never includes request body/details text (only sha256); the egress ledger is the pure whitelist (no content).

## 6. Tests (`apps/local-runtime/test/v7-boundary-sink-coverage.test.js`, 10 tests)

Harness: temp SQLite **file** through all **67 migrations**, temp dataDir, loopback IdP owner session + linked identity, fixed `v7Now` clock, temp repair roots, capture project/repo fixture, synthetic local plugin adapter stub (counts `execute`), synthetic OAuth provider flow + memory vault, `v7BackupPassphrase`, counted injected `executionRunner`/`codingModelCall`.

1. **Flag OFF default** — permission decide, capture opt-in + finder preview, repair preview→apply, installed+enabled git plugin action all work unchanged; the plugin executor ran once; no policy/spending/egress state row; zero `v7.boundary.sink` audit rows; zero prompt executor calls.
2. **Flag ON allowed paths** — permission decision, capture opt-in+preview, repair apply, plugin action all allowed with effects intact; each writes a content-free allow audit with schema, action `execute`, category `execute`, operationDigest, prompt-run:sink operationId, local destination, cost included; capture audit classification is `confidential`; audit does not contain raw details.
3. **Permission deny/allow** — a deny rule on `execute` blocks proposal approve (proposal stays `pending`, prompt stays `waiting`), grant create (no new row), grant revoke and revoke-all (grant stays active); deny audit rows for all four kinds; after revoking the rule the same approve and revoke-all work.
4. **Repair / capture / plugin deny** — deny rule: safe repair apply → 403 and files untouched / no repair audit DB; capture finder preview → 403 and no preview created; plugin action → 403 and adapter executor called **zero** times; after revoke all three succeed. Zero prompt executor/model calls.
5. **requires_approval exact digest** — denial exposes `executionBoundary.operation`; approval created from it unlocks one proposal approval; approval consumed exactly once; replay of the same operation → `approval_consumed`; an approval that expires before the call → `approval_expired` (proposal pending); an approval bound to a different digest → denied `policy_requires_approval` (proposal pending). Zero executor/model calls.
6. **Remote egress fail closed** (conn begin) — undeclared source → `quarantine_unknown_classification` (no authorization URL); declare `internal` → `deny_local_only_policy`; set an exact destination allowlist, raise the source to `confidential` → denied (`classification_remote_prohibited`/`deny_classification_remote_prohibited`) with no authorization URL and zero provider verification/network calls. Egress ledger entries present/content-free and no entry allowed.
7. **Backup live commit** — backup → stage replace → deny rule: `target:'live', confirm:true` → 403 `policy_denied`, live `brand.json` unchanged, no live write; revoke → same commit 200 and restores backup bytes; audit classification `confidential`.
8. **Full plugin connection lifecycle** — begin: quarantine → internal declaration → local-only deny → allowlist → approval denied → exact egress approval → 200 authorization URL; callback: its own operation id → quarantine → internal declaration → digest-mismatch deny → exact egress approval → 200 Connected (provider verification once); default allowed; deny rule blocks default/disconnect before effect (connection still present); revoke → disconnect removes the active connection.
9. **Capture consent/complete** — deny on consent leaves preview `previewed`; revoke → consent 200 (`consented`) → complete 200 (`completed`); audit rows for opt-in/preview/consent/complete.
10. **Other capture explicit actions** — screenshot preview, permission request, permission resolve (digest changes), consent, cancel, owner capture revoke-all all pass with allow audit rows.

> 10 tests / 10 pass (see §8 for exact commands and neighbouring suites).

## 7. Honest limits

- **No generic policy `evaluateExecution` bridge was added.** Being scoped to app.js + a new module, the gate composes the EXISTING facade final gate through its prompt-shaped adapter: every sink is therefore normalised as `action:'execute'`, `category:'execute'`, with the specific sink in `details.kind`/`details` (hashed into the immutable operation details). Policy rules can target action `execute` / category `execute` / workspace / project; they cannot separately target `write`, `delete`, `manage_account` or `run_tool` for these sinks. A future policy-adapter generic `evaluateExecution` entry point can replace this without changing route wiring.
- **Synthetic operation rows are not persisted as prompt_runs.** The immutable facts are hashed in memory (digest includes `promptSha256` of canonical details). Approvals/rules/audit are the persisted records. No new table/migration.
- **`requires_approval` exact-digest stale test**: the runtime's automatic approval selection only picks approvals whose digest matches the current operation; a wrong-digest approval is not passed to the pure core and the denial code is `policy_requires_approval` (not `approval_digest_mismatch`). Expired/consumed matching approvals do surface their precise pure codes (tested). Explicit `metadata.executionPolicy.approvalId` mismatch is an existing prompt-path behaviour, not exposed by these sink routes.
- **Sink ops are not prompt-runs for egress classification**: remote sinks use egress's `attemptRemote` generic source — an owner `operationId` classification declaration is required (undeclared = quarantine by design). A prompt's own metadata/attachment/context sources are not involved for these routes.
- **Egress approvals are still the pure egress policy's non-consume-once approvals** (existing semantics); the policy approval for the same sink is consume-once.
- **Untested gated branches**: capture `deny`, `revoke`, `fail` state actions share the loop with tested `cancel`/`complete`; backup `retention/apply` and the plugin connection callback HTML denial path are wired but not individually asserted. Capture `screenshots/preview` is tested; capture reads (list/get/audit/opt-in GET/dispatch GET) are intentionally NOT gated (read-only).
- **Not wrapped (honest partial)**: `/api/v1/health/repairs/plans` / `:planId/apply` / `rollback` (Operational Trust repair plans), backup `security` settings, backup backup-create/verify/preview/stage/discard (staging preview/stage writes a controlled staging dir), capture audit/opt-in GET, plugin install/enable/disable/update, `/api/v1/executions`, emergency/stop-control, schedules, and all other API writes not listed in §3 remain outside this slice (some are already covered by the prompt/direct-execute facade or egress webhook gate).
- **Workspace-agnostic sinks use the default owner workspace's first project** as the policy fact carrier (repairs, permissions revoke-all without projectId, backups, plugin connections without a project): policy rules scoped to a particular project can only match that carrier project; no project in the workspace → fail closed `project_missing`. Project-scoped sinks (proposal decide, grant create/revoke, capture, permission by grant project) use the real project.
- **`audit_events.action`** is one stable value `v7.boundary.sink` with kind inside `payload_json`. Unkeyed sha256 audit/details hash — same integrity limits as the underlying runtime.
- **Device/principal facts** are the existing execution-policy adapter's derivation (first-party auth session; legacy auth-unconfigured local-instance owner). No new device registry.
- **Tests are FIXTURE_TESTED**: loopback IdP, synthetic OAuth provider, stub adapter, temp files/SQLite. No live provider, real browser UI/OS capture, real Keychain (memory vault), real owner data/secret.
- **No migration, no UI, no v3-client**.

## 8. Verification (this worktree)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-boundary-sink-coverage.test.js` | **10 tests / 10 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-p003-policy-runtime.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js apps/local-runtime/test/v7-boundary-d1-fix.test.js apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **25 tests / 25 pass** |
| `node --test apps/local-runtime/test/v64-capture-routes.test.js apps/local-runtime/test/v64-repair-api.test.js apps/local-runtime/test/v65-plugin-update-api.test.js apps/local-runtime/test/v65-plugin-connection-api.test.js` | **40 tests / 40 pass** |
| `node --test apps/local-runtime/test/v7-context-backup-wiring.test.js apps/local-runtime/test/v6-permissions.test.js` | **8 tests / 8 pass** |
| `node --test apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js apps/local-runtime/test/v7-p002-goal-worker-extraction.test.js apps/local-runtime/test/v7-nightshift-execution.test.js apps/local-runtime/test/v7-mobile-commands.test.js apps/local-runtime/test/v7-runtime-enforcement.test.js` | **45 tests / 45 pass** |
| `node --test apps/local-runtime/test/v7-execution-boundary-facade.test.js` (run before the app.js helper refactor) | 8 tests / 8 pass |
| `npm test` (repo root, all workspaces) | **3287 tests / 3237 pass / 1 fail / 49 skipped** (26 workspace summaries). The only failure is PRE-EXISTING on base `f84aadd`: `v10-h03-help-reaudit.test.js` F-002 asserts the regex `/helpCenter|helpUiController|contextualHelp/` is absent from app.js, but base app.js line 121 already contains the word `helpCenter` (a comment). Unrelated to this slice; HEAD of this worktree adds no `helpCenter` text. |
| `npm run secret-scan` | **passed** (0 findings; see commit report for tracked-file count after staging). The full-suite side effect `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored to base before commit. |

> The new gate helper code lives in `boundarySinks.js`; app.js stays under the P0-1 extraction line gate (16,044 lines at this base `f84aadd` → 16,180 lines after this slice; test `v7-p002-goal-worker-extraction` asserts <16,305 and passes).

## 9. Next integration steps (Lead)

1. Review/merge alongside the other v7 workers (only app.js shared with prompt paths; boundarySinks.js/test/doc are additive).
2. Re-run the focused suites in §8 plus `v7-execution-boundary-facade`, `v7-nightshift-execution`, `v7-mobile-commands`, `v7-runtime-enforcement` and the full `npm test`.
3. Keep `SHALL_V7_BOUNDARY_FACADE` default OFF until the generic policy-action bridge, remaining health repair/backup security sinks, and UI/operator visibility are addressed.
4. Follow-up (not this slice): generic `evaluateExecution` in the policy adapter so sink actions/categories are not all `execute`; gate Operational Trust repair plan apply/rollback; decide whether backup staging preview/stage and plugin install/enable should join the boundary; expose the `v7.boundary.sink` audit rows in an owner API/UI.
