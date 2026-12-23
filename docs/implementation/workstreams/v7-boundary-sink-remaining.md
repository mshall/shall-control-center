# V7.1 P0-03 / P0-11 — remaining owner boundary sink coverage (SW-339)

**Status:** **BUILT · FIXTURE_TESTED** — opt-in behind the ONE existing facade flag (`SHALL_V7_BOUNDARY_FACADE=1` / `createApp({ v7BoundaryFacade: true })`); **DEFAULT OFF**, unchanged when OFF. Pending Lead integration; not MERGED.
**Branch:** `swarm/v7-p003-p011-boundary-sinks-remaining` · **Base:** `74cb808` · **Task ID:** SW-339 / P0-03 / P0-11 · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-339-boundary-sinks2` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** `v7-execution-boundary-facade.md`, `v7-boundary-sink-coverage.md` (w331), `executionBoundaryFacade.js`, `boundarySinks.js`, and the `app.js` route bodies for every route listed in §3. P0-03 (one policy decision at every execution boundary, fail closed, approval bound to the exact digest, immediately before the side effect) and P0-11 (final outbound classification/destination, unknown quarantine, redacted ledger).

> **Evidence label:** FIXTURE_TESTED. Temp SQLite file through all 67 migrations, temp dataDir, fixed `v7Now` clock, temp health-repair / backup fixtures, catalog plugin manifests, injected `ollamaRuntime` stub for model removal and `/usr/bin/true` as the model-installer binary. No live provider/network/owner data/secret. Not production-verified.

## 1. Scope files (only these)

| File | Change |
|---|---|
| `apps/local-runtime/src/boundarySinks.js` | **additive** — exports `boundarySinkModelRegistryDestination(registry='ollama', origin='https://huggingface.co')`: deterministic remote egress destination `providerId:'model_registry:ollama'`, `region:'origin-<sha16(huggingface.co origin)>'`. No existing gate behaviour changed. |
| `apps/local-runtime/src/app.js` | **modified** — calls the existing `v7SinkGate(...)` in 20 more existing handlers (§3), all guarded by `if (v7BoundaryFacadeOn)` exactly like w331. No existing gate, route shape, response shape or default path changed. |
| `apps/local-runtime/test/v7-boundary-sink-remaining.test.js` | **NEW** — 10 integration tests (§6). |
| `docs/implementation/workstreams/v7-boundary-sink-remaining.md` | **NEW** — this handoff. |

No migration (67 unchanged), no `packages/*` change, no dependency/lockfile change, no `v3-client`/UI change, no other shared file touched. No server/port/watcher left running.
`app.js` is **16,180 → 16,243 lines** (P0-1 extraction gate `v7-p002-goal-worker-extraction` asserts `< 16,500`; it passes).

## 2. Activation / default (unchanged from w331)

| Condition | State | Effect |
|---|---|---|
| Default (no `SHALL_V7_BOUNDARY_FACADE=1` / no `v7BoundaryFacade:true`) | **inactive** | Every new `if (v7BoundaryFacadeOn)` block is skipped; the handlers behave exactly as on base (tested: health apply+rollback, backup security/create/stage/discard, plugin install/config/enable/update/rollback/disable/remove, knowledge verify and model remove all still work; zero `v7.boundary.sink` audit rows; no policy/spending/egress state row). |
| `SHALL_V7_BOUNDARY_FACADE=1` / `v7BoundaryFacade: true` | **active** | All routes in §3 go through the SAME `boundarySinks.gate` / facade final gate used by w331: one normalised immutable operation descriptor, `authorizePromptSideEffect` (policy `phase:'side_effect'`, exact-digest approval consumed once, one classification snapshot, claim, content-free `v7.boundary.sink` audit row). |
| Flag ON, default owner policy | **allowed** | All §3 routes perform their effect and write one allow audit row (tested). |
| Flag ON, owner `deny` rule on action `execute` | **403 policy_denied before effect** | Zero state change (tested per family, §6). |
| Flag ON, owner `requires_approval` rule | **403 policy_requires_approval** | Denial exposes `executionBoundary.operation`; the exact-digest approval unlocks ONE effect, is consumed exactly once, replay → `approval_consumed`, wrong-digest approval → still `policy_requires_approval` (tested on health repair apply). |
| Flag ON, `model_install` remote destination | **egress final gate** | Undeclared source → `quarantine_unknown_classification`; declared internal + default local-only → `deny_local_only_policy`; exact destination allowlist → `deny_approval_required`; exact egress approval → allowed → installer process runs (tested). |

## 3. Newly covered routes (20 registrations; all gate before the existing effect)

All gate calls pass `kind`, a deterministic `operationKey`, server-derived `authContext` (via `v7SinkGate`), `classification`, a local/remote `destination`, and content-free `details` (route id + ids + request-body SHA-256). The rest of the normalised operation contract is exactly w331's: `operationId = prompt-run:sink_<kind>_<sha256(kind\noperationKey)[0..24]>`, revision 1, `action:'execute'`, `category:'execute'`, cost `included` 0, the held `prompt-run:sink_...` claim, and one `v7.boundary.sink` audit row per decision (`audit_unavailable` converts an allow into a deny).

| Route (mutation) | kind | classification | destination / egress |
|---|---|---|---|
| `POST /api/v1/health/repairs/:planId/apply` | `health_repair_apply` | internal | `local:repair` |
| `POST /api/v1/health/repairs/:planId/rollback` | `health_repair_rollback` | internal | `local:repair` |
| `POST /api/v1/v7/backups/security` | `backup_security_set` | confidential | `local:backup` |
| `POST /api/v1/v7/backups` (create archive) | `backup_create` | internal | `local:backup` |
| `POST /api/v1/v7/backups/:id/stage` (writes staged plaintext + staging state) | `backup_stage` | confidential | `local:backup` |
| `POST /api/v1/v7/backups/staging/:stagingId/discard` (deletes staged plaintext/state) | `backup_discard_staging` | confidential | `local:backup` |
| `POST /api/v1/plugins/install` | `plugin_install` | confidential | `local:plugin` |
| `PATCH /api/v1/plugins/:id/config` | `plugin_config` | confidential | `local:plugin` |
| `POST /api/v1/plugins/:id/enable` | `plugin_enable` | confidential | `local:plugin` |
| `POST /api/v1/plugins/:id/disable` | `plugin_disable` | confidential | `local:plugin` |
| `POST /api/v1/plugins/:id/suspend` | `plugin_suspend` | confidential | `local:plugin` |
| `POST /api/v1/plugins/:id/update` | `plugin_update` | confidential | `local:plugin` |
| `POST /api/v1/plugins/:id/rollback` | `plugin_rollback` | confidential | `local:plugin` |
| `DELETE /api/v1/plugins/:id` | `plugin_remove` | confidential | `local:plugin` |
| `POST /api/v1/knowledge/:id/verify` | `knowledge_verify` | **stored record classification** (`record.classification`, fallback internal; `restricted`/unknown maps to `unknown` → fails closed) | `local:knowledge` |
| `POST /api/v1/runtime/ollama/remove` | `model_remove` | internal | `local:model-runtime` |
| `POST /api/v1/models/install` | `model_install` | internal | **remote** egress `model_registry:ollama` / `origin-<sha16>`, channel `tool_call` |
| `POST /api/v1/updates/apply` | `app_update_apply` | internal | `local:runtime` |
| `POST /api/v1/updates/rollback` | `app_update_rollback` | internal | `local:runtime` |
| `POST /api/v1/updates/channel` | `app_update_channel` | internal | `local:runtime` |

Notes:
- The gate runs **after** body parsing (and after the route's cheap shape validation) and **before** the service/executor/registry/engine call. With a denied gate the handler returns early — nothing is written and no helper is reached.
- Plugin lifecycle is classified `confidential` (consistent with w331 `plugin_action` / connection disconnect) because manifests/config carry declared permissions and possibly owner configuration; all local. **Plugin install/enable are local-only — they do not pass egress and cannot be blocked by an egress local-only rule.** Only the model pull is remote.
- Backup `security`/`stage`/`discard` are `confidential` because they act on security metadata or write/remove decrypted restore plaintext. Backup `create` (encrypted archive) is `internal`.
- Health repair `apply`/`rollback` derive the policy project from the plan's existing `audit_events` row (`id = planId` → `project_id`), so a project-scoped policy rule matches the plan's project. No new table/column.
- Knowledge verify uses the record's stored classification (not a body claim); the existing record lookup/404 stays before the gate.
- App update routes gate after the existing body/candidate/backupId/channel validation and before the update engine. The engine's own confirmations/preconditions still apply after the gate.

## 4. Model install — remote egress path in detail

`POST /api/v1/models/install {identifier:'<publisher>/<repo>'}` spawns `ollama pull hf.co/<identifier>`, which is an outbound download. With the facade ON it is gated exactly like w331's remote plugin-OAuth begin/callback:

1. The facade final policy gate runs first with destination `boundarySinkModelRegistryDestination('ollama')` = `{ id:'model_registry:ollama:origin-<sha16>', locality:'remote', providerId:'model_registry:ollama', region:'origin-<sha16>' }`.
2. On policy allow, `boundary.attemptRemote({ operationId, content: canonical details JSON, destination, channel:'tool_call', sourceKind:'telemetry', sourceType:'system' }, noopSink)` runs BEFORE the job is created / `spawn` is called:
   - undeclared source for this `operationId` → `quarantine_unknown_classification`; the request has no `jobId` and no process is spawned;
   - owner declares `POST /api/v1/v7/egress/classifications {classification:'internal', operationId}`; default `localOnly:true` → `deny_local_only_policy`;
   - owner sets an exact destination allowlist (`POST /api/v1/v7/egress/policy` entry `providerId:'model_registry:ollama'`, that `region`, `maxClassification:'internal'`, `channels:['tool_call']`) → `deny_approval_required`;
   - owner issues the exact egress approval (`POST /api/v1/v7/egress/approvals` with that denial's `executionBoundary.egress.operationDigest`, classification `internal`, destination, channel `tool_call`) → 202 `{jobId, command}` and the installer runs once (test uses `/usr/bin/true` as `SHALL_OLLAMA_BIN`).
3. The egress ledger has the deny/quarantine/allow entries (content-free) and the sink audit row records the egress summary. `confidential`/`highly_confidential` can never be allowed remote (pure egress rule).

The model registry destination helper is additive; existing `boundarySinkPluginOAuthDestination` is unchanged.

## 5. Fail-closed properties (same gate, not a new policy engine)

- Unknown/missing/corrupt policy or egress state → existing adapters deny; no effect.
- Missing device/session facts → existing policy denial. No project resolvable in the workspace → `project_missing` deny.
- `requires_approval` binds the exact operation digest + revision; consumed once before the effect. An approval for another digest does not authorize.
- The audit payload is content-free (kind/decision/code/boundary ids/digest/classification/destination/cost/egress summary/reason codes/details sha256); raw request bodies and plugin config are never stored in the boundary audit.
- If the `v7.boundary.sink` audit insert fails, an allow becomes a deny `execution_boundary/audit_unavailable`.
- Flag OFF performs **no** boundary read/write at all (gate returns skipped).

## 6. Tests (`apps/local-runtime/test/v7-boundary-sink-remaining.test.js`, 10 tests, all pass)

Harness: temp SQLite **file** through all **67 migrations**, temp dataDir, fixed `v7BoundaryFacade` + `v7Now`, `allowHealthRepairs:true`, temp health-repair fixture (`prompt_runs` stale lease), temp backup fixture (`brand.json`), catalog `git` plugin manifest, `initializeInstall` managed-update fixture, injected `ollamaRuntime.removeModel` stub for model removal and `SHALL_OLLAMA_BIN=/usr/bin/true` so an allowed model "pull" exits instantly without network. No auth configured — exercises the local-instance owner path; the already-tested IdP/auth path is covered by w331's suite.

1. **Flag OFF unchanged** — health apply→rollback, backup security/create/stage/discard, plugin install/config/enable/update/rollback/disable, knowledge verify, model remove all behave as on base; model remove reaches its Ollama stub once; no policy/spending/egress state row; zero `v7.boundary.sink` audit rows.
2. **Flag ON allowed** — all 15 local kinds (health apply/rollback, backup security/create/stage/discard, plugin install/config/enable/update/rollback/suspend/disable/remove, knowledge verify) perform their effect and write one allow audit each with schema `shall.executionBoundary.sink.v1`, `action/category execute`, `prompt-run:sink_...` operationId, `sha256:` operationDigest, local destination; plugin audit `confidential:local:plugin`; health `local:repair`; audit carries no raw body/config text.
3. **Health repair apply/rollback deny** — deny rule → apply 403 `policy_denied`, stale `prompt_run` stays `running`, no health apply audit event; rollback 403 before its service precondition; revoke → apply 200 → run `queued`; deny again → rollback 403 → run stays `queued`; revoke → rollback 200 → run `running`; deny audit rows for both kinds.
4. **Backup security/create/stage/discard deny** — deny rule blocks security POST (persisted security unchanged), create (no new backup record), stage (no staging record), discard (staging record remains); revoke → stage/discard allowed; deny audit rows for all four.
5. **Plugin lifecycle deny** — deny blocks install (no plugin row/event), enable (still disabled), config (config unchanged), update (version unchanged), disable (still enabled), suspend (state unchanged), rollback (version unchanged), remove (row present); revoke restores install/enable/update/rollback/disable/suspend/remove; deny audit rows for all eight kinds.
6. **Knowledge verify deny** — deny leaves `verification_status='unverified'` and writes no `knowledge.verified` audit row; revoke → 200 `verified` + allow boundary audit.
7. **requires_approval exact digest** — health repair apply returns `policy_requires_approval` with `executionBoundary.operation`; approval issued from it unlocks one apply (run → `queued`), consumed exactly once; replay → `approval_consumed`; an approval bound to a different `promptSha256` digest still yields `policy_requires_approval` and no effect on a second plan.
8. **Model install remote egress fail-closed** — quarantine → declared internal → local-only deny → exact allowlist → `deny_approval_required` → exact egress approval → 202 with jobId, command `ollama pull hf.co/w339/model-fixture`, job completes `done`; denied attempts return no jobId; ledger has quarantine/local-only/approval-required deny entries and an allow entry for the operation; allow audit row has `egress.allowed=true` and remote destination.
9. **Model removal deny** — deny → 403 `policy_denied` kind `model_remove`, injected `removeModel` called zero times; revoke → 200 and called once with the model name.
10. **App update deny/allow** — with a real `initializeInstall` temp root: deny blocks `updates/channel` before the engine (channel stays `stable`), and `updates/apply` / `updates/rollback` 403 before the engine; revoke → channel changes to `beta` and status reflects it.

> 10 tests / 10 pass / 0 fail.

## 7. Honest inventory — what is still NOT wrapped by this slice

**This slice adds 20 of the 470 mutating `/api` route registrations in `app.js`; it does not claim full P0-03/P0-11 route coverage.** Beyond w331's set and §3, the remaining unwrapped mutating route families (examples, not exhaustive) are:

| Family | Examples still unwrapped | Note |
|---|---|---|
| Knowledge (except verify) | `POST /api/v1/knowledge` upsert, `PATCH /:id`, `POST /import`, `pin/unpin/restore`, `POST /:id/delete`, `/:id/retention`, `POST /retention/apply` | writes knowledge/versions/audit; clear follow-up candidates |
| Models / runtime | `POST /api/v1/models/sync-local`, `POST /api/v1/settings/models/sync`, settings model toggles, `POST /api/v1/runtime/ollama/load`/`unload`, model-evolution measurements/evaluate/promote/rollback | load/unload change ephemeral runtime state; evaluate may call a model |
| App updates (rest) | `POST /api/v1/updates/check`, `/preview` | no install/rollback write; check may persist candidate state — evaluate before calling read-only |
| Projects / workspaces / identity | project/workspace create/update/archive/restore/activate, shares + revoke, auth sessions/revoke/lock, auth migration link/rollback, devices pairing/enroll/heartbeat/revoke, emergency stops | identity/auth and safety families |
| Prompt/queue/scheduler | schedules/tick, queue pause/resume/cancel/retry, prompt create/edit/delete, mobile command inbox `execute`/`reject`, remote-control/mobile pairings/commands/sync | prompt admission/claim/dispatch/execute are covered by the prompt/existing facade, but these sibling writes are not boundary-sink-gated |
| v7 governance & runtime admin | egress `policy`/`approvals`/`classifications`/revoke, policy `rules`/`grants`/`approvals`/revoke/reset/account switch, stop-control request/ack/outcome/effect/reconcile/sweep/preview-resume/resume, readiness/qualification, budget/spending, watchdog, context entries/policies/export, Night Shift start/stop/resume/decide, routing, hardware profile, lifecycle runs, team plans/reviews/handoffs | **deliberately not self-gated**: gating the approval/policy/egress administration with its own policy gate is circular; stop-control/emergency stop must stay available even when policy/audit is broken. Night Shift prompt materialization still goes through existing prompt boundary |
| Data/workflow domains | missions, objectives, action items, backlogs, flow transitions, artifacts, attachments, variants, verification, handoffs, previews, compute, synthetic, intelligence, workforce, reality, design, product-intelligence, memory, templates, challenger, agent-integrations, specs, commercial, autopilot, outcome-economics, game-studio, `POST /api/v1/executions`, `POST /api/v1/artifacts`, etc. | large product-surface writes; untriaged for consequence |
| Read-only GETs | all GET routes; includes `GET /v7/backups/security|staging|:id`, backups list/status/sources, `GET /health/repairs/*`, plugin catalog/adapters/events, knowledge list/get/search/export/versions | intentionally not gated |
| Pure/read-only POST computations | `POST /api/v1/v7/backups/:id/preview` (`previewRestore` builds a plan in memory only), `/:id/verify` (verify archive only), `retention/plan` (plan only), `POST /api/v1/health/repairs/plans` with `dryRun:true`; `POST /api/v1/v7/backups/retention/plan` | not gated; judged non-consequential. `POST /health/repairs/plans` non-dry-run persists a plan audit row only (no prompt_run change) and is **not** gated — only apply/rollback are |

Additional limits:
- **No generic `evaluateExecution` bridge was added.** As in w331, every sink is normalised via the prompt-shaped facade adapter: `action:'execute'`, `category:'execute'`, sink identity in `details.kind`. Policy rules can target action `execute` / category `execute` / workspace / project; they cannot target bespoke actions. A future generic policy adapter entry point can replace this without changing route wiring.
- **Synthetic operation rows are not persisted as prompt_runs**; immutable facts are hashed in memory (digest includes `promptSha256` of canonical details). Approvals/rules/audit are the persisted records. No new table/migration.
- **Validation after the gate**: some service/engine preconditions (health `confirm:true` + plan state/expiry; plugin permission acknowledgement; app-update consent token/confirm) are still checked *after* the boundary allow, as before. A `requires_approval` approval could therefore be consumed by a request that then fails its business precondition; no side effect occurs. The gate runs after route-shape validation so malformed bodies still get their old 400.
- **Egress approvals remain non-consume-once** (existing egress semantics); the policy approval for the same sink is consume-once.
- **Plugin adapter network calls** inside `plugin_action` / lifecycle are not individually egress-classified (the plugin OAuth begin/callback is the covered remote boundary); model install is the newly covered remote boundary.
- **App update `apply`/`rollback` allowed paths are wired but not individually asserted** (their deny paths + `channel` allow path are tested). The existing v65 update engine suite covers the engine itself with the facade OFF.
- **Temporary file/workspace side effects in tests**: all under `mkdtempSync`; removed in finally. No server/port left running (scheduler stopped, DB closed).
- **`audit_events.action`** is one stable value `v7.boundary.sink`, kind inside payload; unkeyed sha256 audit/details hash — same integrity limits as w331.
- **Tests are FIXTURE_TESTED**, local-instance owner path only for the new file (w331 suite covers the IdP/auth path); no live provider, network, real model pull, owner data or secret.

## 8. Verification (this worktree)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-boundary-sink-remaining.test.js` | **10 tests / 10 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-boundary-sink-coverage.test.js apps/local-runtime/test/v7-execution-boundary-facade.test.js apps/local-runtime/test/v7-boundary-d1-fix.test.js apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **31 tests / 31 pass** |
| `node --test apps/local-runtime/test/v5-health-repairs-api.test.js apps/local-runtime/test/v5-health-backup-runner.test.js apps/local-runtime/test/v7-context-backup-wiring.test.js apps/local-runtime/test/v65-plugin-update-api.test.js apps/local-runtime/test/v65-plugin-connection-api.test.js` | **32 tests / 32 pass** |
| `node --test apps/local-runtime/test/v7-p002-goal-worker-extraction.test.js apps/local-runtime/test/v7-p002-queue-goals-extraction.test.js apps/local-runtime/test/v7-p003-policy-runtime.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js` | **30 tests / 30 pass** (line gate 16,243 < 16,500) |
| `node --check apps/local-runtime/src/app.js apps/local-runtime/src/boundarySinks.js apps/local-runtime/test/v7-boundary-sink-remaining.test.js` | syntax OK |
| `npm test` (repo root, all workspaces) | **exits 1 on the PRE-EXISTING F-002 failure only.** `@shall/local-runtime`: 1480 tests / 1431 pass / 1 fail / 48 skipped; the failure is `v10-h03-help-reaudit.test.js` F-002 (`/helpCenter|helpUiController|contextualHelp/` absent from app.js), but base `74cb808` app.js line 126 already contains the comment word `helpCenter`; this slice's app.js diff adds **0** occurrences (active w337 fix not merged yet). npm therefore stops the remaining workspaces; the next workspace it ran, remote-relay, is 26/26 pass. |
| `npm run secret-scan` | **passed** — 1547 tracked text files, 0 findings after staging the 4 scope files. |

## 9. Next integration steps (Lead)

1. Review/merge; only `app.js` is shared with w331/prompt paths; `boundarySinks.js` + new test/doc are additive.
2. Re-run the focused suites above plus the full `npm test`; keep `SHALL_V7_BOUNDARY_FACADE` default OFF until the still-unwrapped families in §7 and operator visibility are addressed.
3. Follow-up candidates: knowledge write family, schedules/queue, lifecycle/team writes, model-evolution, plugin adapter network egress, and a generic `evaluateExecution` policy-action bridge so sink actions/categories are not all `execute`.
4. Do not claim P0-03/P0-11 complete: this slice closes the explicit remaining health-repair/backup/plugin/knowledge-verify/model-download gaps and lists the rest honestly in §7.
