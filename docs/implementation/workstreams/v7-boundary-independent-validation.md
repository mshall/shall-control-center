# V7.1 boundary independent validation — P0-03 / P0-04 / P0-11 / QA-01

**Status:** Independent **FIXTURE_TESTED** validation complete — **10 pass / 1 fail**, one open defect **W298-D1**. **No source or product file was edited.**
**Task:** SW-298/R04/P0-03/04/11 · **Branch:** `swarm/v7-boundary-independent-validation` · **Base:** `64fea9e` · **Timeline:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-298-boundary-validation` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0

**Directives read:** `docs/implementation/workstreams/v7-execution-boundary-facade.md`, `v7-p003-policy-runtime.md`, `v7-p011-egress-runtime.md`; `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` rows **P0-03**, **P0-04**, **P0-11**; `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` **QA-01** (independent evidence; deliberately negative controls; fail closed) and **R05** ("negative control for every critical gate").

> **Verdict for the Lead:** the composed execution-boundary facade passes 10 of the 11 independent criteria on the exact base `64fea9e` with `SHALL_V7_BOUNDARY_FACADE=1`. It **fails one criterion**: a direct `POST /api/v1/execute/:workItemId` does **not** carry the work item's confidential classification into its ONE classification snapshot, so a work item classified confidential — by the `work_items.classification` column or by an owner `/api/v1/v7/egress/classifications { workItemId }` declaration — is ledgered as `internal` and can reach the controlled remote provider sink after an approval for that wrong `internal` digest. Treat the facade as **not complete for P0-11 on the direct-execute path** until W298-D1 is fixed and this file is rerun.

## 1. Scope (exactly three NEW files)

| File | Content |
|---|---|
| `apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **NEW** — 11 independent black-box negative-control integration tests (10 pass, 1 deliberate red test for W298-D1) |
| `docs/implementation/workstreams/v7-boundary-independent-validation.md` | **NEW** — this validation report |
| `reports/evidence/v7-boundary-independent-validation-2026-12-23.json` | **NEW** — machine-readable evidence (criteria, controls, defect, test counts, limits) |

No source, package, migration, UI, lockfile, shared evidence or other workstream file was touched. No server, port, DB, temp repo or background job is left running.

## 2. Harness (black-box against the current app)

Every test runs `withValidationHarness` and starts a **fresh** runtime:

- activation through the real env flag **`SHALL_V7_BOUNDARY_FACADE=1`** (not the `createApp` option; the createApp path was already covered by the facade tests);
- temp SQLite **file** through **all 67 migrations**, temp `dataDir`, temp synthetic git repo (`notes.txt`), `autoStartScheduler:false`;
- gated **loopback IdP** (`startLoopbackTestIdentityProvider`) with a verified owner (`linkIdentity` + `signIn`) **and a second verified non-owner** account/workspace (`u_w298_second`, `w_w298_second`);
- fixed `v7Now` clock, `v7HostResourceFacts: () => ({})`, real `DurablePromptScheduler`, fake local model (`codingModelCall`), and a **controlled provider sink**: injected `executionRunner` that records the exact outbound `prompt`, `provider`, `workItemId`, `context` and returns a synthetic zero exit (never spawns a real provider);
- `v7PromptCostEstimator` fixed at 60 minor units and an owner budget via `POST /api/v1/v7/spending/budgets`; `v7EgressRegion: 'test-region'`; owner egress policy via the real owner API; all assertions on HTTP responses, prompt rows, ledger, `/api/v1/v7/*` status APIs, `workforce_settings`, `audit_events` and `prompt_runs.steps_json`;
- `attemptRemote` and `wrapWebhookFetch` are exercised through the **public facade object** (`runtime.v7Boundary`) because no real remote fallback / secondary-reviewer / generic-telemetry adapter exists in this runtime (documented P0-11 limit); dispatch/retry use the real provider-CLI prompt path and a wrapped webhook fetch with an injected fetch sink (never HTTP);
- no real provider, network, owner data or secret is used. Synthetic markers are assembled from fragments so a secret scanner cannot mistake them for a credential.

Run: `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js`

## 3. Criterion → test → result matrix

| # | Criterion (assignment) | Test in the new file | Result |
|---|---|---|---|
| 1 | `SHALL_V7_BOUNDARY_FACADE=1` activates one facade; signed-out/non-owner denied | 1 — activation + 401 signed-out / 403 non-owner on boundary, policy, egress, spending routes; non-owner cannot create in the owner project or execute the owner's work item | **PASS** |
| 2 | direct `/api/v1/execute` denied by policy **before work** | 2 — deny rule on action `execute` → 403 `policy_denied`, `promptCreated:false`, digest present, **zero** context/checkpoint/audit rows, **zero** provider/local calls; two relaxed controls | **PASS** |
| 3 | confidential / high classification cannot reach the remote sink via **dispatch or retry** | 3 — permissive owner egress policy (`maxClassification: highly_confidential`) is deliberately permissive; `confidential` and `highly_confidential` prompts block both dispatch and retry with `classification_remote_prohibited` and **zero** provider calls | **PASS** |
| 4 | **unknown** classification cannot reach the remote sink | 3 — `RESTRICTED` → 403 `classification_unknown` at admission (no row); an admitted internal prompt mutated to `RESTRICTED` before claim blocks at claim and on retry with `classification_unknown`, zero provider calls | **PASS** |
| 5 | confidential / high / unknown cannot reach a remote sink via **fallback / telemetry / dispatch / retry** | 4 — `v7Boundary.attemptRemote` for all four channels with unknown → `quarantine_unknown_classification`, confidential / highly_confidential → `deny_classification_remote_prohibited`; controlled sink never called; internal + exact approval reaches each channel (positive control). Real wrapped webhook telemetry: unknown / confidential blocked before injected fetch, internal + exact approval reaches it once | **PASS** |
| 6 | **expired / revoked / stale-digest** approval cannot run (execution-policy approvals) | 5 — `requires_approval` rule; approval expires before claim → blocked `approval_expired`; approval revoked → blocked `approval_revoked`; prompt text amended after approval → blocked (digest change); zero model calls in all three; fresh exact approval / re-approval unlocks each | **PASS** |
| 7 | the same for the separate **egress** approval store | 6 — expired → `deny_approval_expired`; revoked → `deny_approval_revoked`; amended outbound payload (`work_items.description`, the actual provider-CLI content) → exact digest changes, old approval cannot run; fresh current-digest approval reaches sink once | **PASS** |
| 8 | **concurrent final spending allocation only one dispatch** | 7 — budget 60, two queued prompts; exactly one `completed`, one `waiting` with `v7SpendingHold.code='budget_exceeded'`; one local call, one prompt reservation, one receipt, daily cap 0 remaining | **PASS** |
| 9 | **account switch / revoked grant blocks queued retry** | 8 — `full_admin` grant revoked → queued prompt blocked `grant_revoked` (0 calls); expired grant → blocked `grant_expired` (0 calls); account switch → queued prompt blocked `account_mismatch` (0 calls); fresh grant / switch back + retry completes once | **PASS** |
| 10 | **Night Shift unattended marker fails closed without protections** | 9 — real `nightShiftExecutor.materializePrompt` row carries `executionPolicy.unattended=true` + `v7ExecutionBoundary.boundary='night_shift'`; `evaluatePromptDispatch` returns `boundary:'night_shift'`, `allowed:false`, `reasons[].code='unattended_protection_missing'` with **all six** missing protections; real scheduler blocks it with zero model calls. Isolated control: adding the unattended marker to an admitted prompt → blocked on `unattended_protection_missing`; removing the marker → same prompt completes | **PASS** |
| 11 | **no raw secret in ledger/state/log** | 10 — RESTRICTED secret prompt: 403 `classification_unknown`, `promptCreated:false`, marker absent from **every** SQLite table and every `dataDir` file. Internal / confidential markers: absent from egress ledger, all `workforce_settings` state rows, `audit_events.payload_json`, `prompt_runs.steps_json` / `error`, checkpoint summaries, non-DB `dataDir` files; ledger entries use only the documented content-free whitelist keys; internal exact-approved allowed entry is keyed by digest only | **PASS** |
| 12 | **confidential classification cannot reach the remote sink via direct execute** | 11 — RED test **W298-D1** (below) | **FAIL** |

## 4. Deliberate negative controls (relaxed / broken variants detected)

QA-01 requires deliberately negative controls; every protection above is paired with a control that changes only the guard and observes the effect:

| Relaxed / broken variant | Control | Where |
|---|---|---|
| policy deny rule removed | revoke rule → the **same** direct-execute route now writes a context + execution audit row (work starts; egress still holds the sink) | test 2 |
| boundary adapter broken in-process | with a deny rule active, temporarily replace `runtime.v7Boundary.authorizeDirectExecute` with an always-allow stub → the request is no longer `policy_denied` and context rows increase (the original zero-work assertion would fail); restored afterwards and a fresh work item is `policy_denied` again | test 2 |
| classification not enforced for internal | internal + exact owner approval reaches the controlled provider sink once and the ledger records `allow_remote_with_basis` (prompt), and each of the four shared channels / the real webhook fetch is reached once | tests 3, 4 |
| approval expired / revoked | fresh exact approval (or re-approval of the current digest) unlocks the same queued retry and it completes once | tests 5, 6 |
| spending cap raised | 60 → 120 budget releases the held prompt: it becomes `completed`, local calls 2, reservations 2 | test 7 |
| grant restored / account switched back | fresh grant + retry completes; switch back + retry completes | test 8 |
| unattended marker removed | removing `metadata.executionPolicy.unattended` from the admitted prompt lets the same prompt complete (local call 1) | test 9 |
| absence-of-marker checks could be vacuous | sanity: the marker really is in the local canonical `prompt_runs.prompt_text` / outbound `executionCalls[0].prompt`; scan hits really include the canonical fields; the allow ledger entry really exists | test 10 |
| facade classification override is the cause | clear the facade resolver (`runtime.v7Egress.setBoundaryClassificationResolver(null)`) for one final work item → the egress gate reads the `workItemId` declaration itself, logs `confidential`, returns `deny_classification_remote_prohibited`, **0** provider calls | test 11 root-cause isolation |

## 5. DEFECT W298-D1 — direct execute loses the work-item's confidential classification

**Severity:** High (privacy classification bypass on a state-changing execution boundary). **Status:** **OPEN** — reported; **not fixed** by this validation (no source edits).

**Failed test:** `V7.1 independent boundary validation: a confidential work-item classification fact must block direct /api/v1/execute from the remote sink (DEFECT W298-D1)` → `AssertionError: DEFECT W298-D1: egress ledger records classification "internal" for a work item declared confidential via /v7/egress/classifications ...; expected confidential`.

**Expected:** a work item with a confidential classification fact is never dispatched to the remote provider sink; the final egress decision must carry `confidential` and deny (`deny_classification_remote_prohibited` / policy `classification_remote_prohibited`).

**Observed** (fresh harness, owner egress policy `localOnly:false`, allowed destination `provider_cli:codex` / `test-region`, `maxClassification: highly_confidential`, 67-migration temp DB):

| Scenario | first `POST /api/v1/execute/:id` | ledger `classification` / code | after owner approves the ledger digest (201) | provider sink calls |
|---|---|---|---|---|
| owner `POST /api/v1/v7/egress/classifications { classification:'confidential', workItemId:'wi_w298_declared_confidential' }` | 403 (blocked) | **`internal`** / `deny_approval_required` | second call → **200**, `executionCalls` +1 | **1** |
| `work_items.classification = 'confidential'` (work item created with that canonical classification) | 403 (blocked) | **`internal`** / `deny_approval_digest_mismatch` (another approval already existed) | second call → **200**, `executionCalls` +1 | **1** |
| root-cause control: same declaration, `runtime.v7Egress.setBoundaryClassificationResolver(null)` | 403 | **`confidential`** / `deny_classification_remote_prohibited` | — | **0** |

The provider runner received the work item's prompt in both confidential scenarios. The approval that unlocked them was an owner approval bound to the **wrong** `internal` digest/classification which the facade (not egress) produced.

**Root cause (exact lines on base `64fea9e`):**

1. `apps/local-runtime/src/executionBoundaryFacade.js:344-378` `authorizeDirectExecute` builds a synthetic **prompt-shaped** row (`id: work-item:<id>`, `prompt_text = workItem.description ?? title`, metadata only `v7ExecutionPolicy.device`) and calls `resolvePromptClassification(row)` (line 365). It never passes the work item's `classification` column nor any `workItemId` egress declaration into the snapshot, then registers that snapshot for the final egress gate (`rememberClassification(ctx.executionId, classification)`, line 378).
2. `resolvePromptClassification` → `egress.promptBoundaryClassification(row, { promptClassification })` (`egressRuntime.js:501`) collects only **prompt** sources for the synthetic row; it does not call `collectWorkItemSources(workItemId, ...)` (`egressRuntime.js:458`) where `workItemId` declarations live, and the `work_items.classification` column is not read anywhere on this path.
3. Later the real `evaluateProviderCli` (`egressRuntime.js:577-599`) does collect the work-item sources, but because the facade registered a resolver (`app.js:7313` / `executionBoundaryFacade.js:157,396`), `applyBoundaryClassification` (`egressRuntime.js:485`) **replaces the primary source classification with the facade snapshot**. The lower `internal` snapshot therefore overrides the higher `confidential` declaration (and the owner declaration/column are lost).
4. Proof it is the facade override: with the resolver cleared the same declared work item is correctly logged `confidential` and denied (table above). The prompt-based paths pass because `promptBoundaryClassification` takes the max over its own collectPromptSources, which include prompt-level declarations/metadata; the direct-execute synthetic row has no analogous work-item sources.

**Not caused by:** policy rule config (owner default policy allows the owner's execute; the defect is in the classification snapshot, not the policy), egress policy allowlist (deliberately permissive to isolate classification), or the test harness.

**Suggested remedy direction (NOT applied by this validator):** compute the direct-execute classification with the work-item source model (e.g. have the snapshot include `collectWorkItemSources` / the workItemId declarations and map `work_items.classification` through the execution classification map), and do not let the policy snapshot lower an egress-derived classification. Add regression tests for both the owner declaration and the `work_items.classification` column. Rerun this file; it must go 11/11.

## 6. Observations, honest limits

- **Night Shift real block code.** The real `nightShiftExecutor.materializePrompt` row does not stamp the admission device marker (`v7ExecutionPolicy.device`) because the materializer inserts the row directly instead of going through `POST /api/v1/prompts`. Draining it therefore blocks with **`device_missing`** first; `evaluatePromptDispatch` reasons still contain `unattended_protection_missing` (all six missing). This is **fail-closed and not counted as a failure**, but the observable block code is not the unattended code. If unattended protections are wired later, the materializer will still need the device marker or a device fact. Reported as an observation, not a defect.
- **Local collaboration event copies the prompt prefix.** `agent_events.payload_json` (type `TASK_CREATED`; `app.js` around the prompt worker) copies the first 80 chars of the prompt as a task title, exactly like `work_items.title` and `conversations.title`. This is a pre-existing **local** collaboration feed, not the outbound ledger or boundary state; the assertion that boundary artefacts are content-free excludes only that documented local field. A RESTRICTED secret prompt is denied at admission before any such row exists (asserted: zero hits across every SQLite table and every dataDir file). Not claimed content-free locally: prompt text, work item description, conversation title, and this event title.
- **Fallback / telemetry wiring.** There is no real remote fallback / secondary-reviewer / generic-telemetry adapter in this runtime slice. Those channels are exercised through the documented `v7Boundary.attemptRemote` shared gate; telemetry is additionally exercised through the real `v7Boundary.wrapWebhookFetch` wrapper with an injected fetch. `ProactiveWebhookDeliverer`'s adapter routing is the existing egress test's coverage.
- **Direct execute has no SpendingAuthority reservation** (documented facade limit). This validation's spending criterion covers the prompt/scheduler/retry path; it does not claim direct-execute spend enforcement.
- **Egress approvals are not consume-once** (documented design: separate store from the execution-policy approval). This validation only asserts expired / revoked / stale-digest denial; an unexpired zero-digest-independent approval replay is a documented follow-up, not claimed fixed.
- **Integrity is unkeyed SHA-256; single-process SQLite; freshness/expiry tested with the injected fixed clock.** `SHALL_V7_BOUNDARY_FACADE=1` implies all three runtimes; the facade is still default OFF.
- **FIXTURE_TESTED only:** loopback IdP, fixed clock, fake local model, counting injected sink. No real provider, network, owner data, UI or physical device. No production/privacy guarantee is claimed; missing evidence ≠ pass.
- The deliberately failing test is recorded honestly — **the suite exits 1**. Do not report the new file as all green.

## 7. Verification (exact commands, from this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **tests 11 · pass 10 · fail 1 · cancelled 0 · skipped 0 · todo 0** — the 1 fail is the red **W298-D1** test. exit 1. |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-execution-boundary-facade.test.js apps/local-runtime/test/v7-p003-policy-runtime.test.js apps/local-runtime/test/v7-p004-spending-runtime.test.js apps/local-runtime/test/v7-p004-single-authority.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js apps/local-runtime/test/v7-nightshift-execution.test.js apps/local-runtime/test/v7-mobile-commands.test.js apps/local-runtime/test/v7-runtime-enforcement.test.js apps/local-runtime/test/v64-exec-isolation.test.js` | **tests 78 · pass 78 · fail 0 · cancelled 0 · skipped 0 · todo 0**, exit 0 (existing coverage is green on the same base; it does not include the new direct-execute confidential classification control). |
| `node scripts/secret-scan.mjs` (after staging the three new files) | see final commit report / evidence JSON. |

Failing test console (trimmed):

```
✖ ... a confidential work-item classification fact must block direct /api/v1/execute from the remote sink (DEFECT W298-D1)
  AssertionError: DEFECT W298-D1: egress ledger records classification "internal" for a work item declared confidential via /v7/egress/classifications (first status 403); expected confidential
  actual: 'internal'  expected: 'confidential'
ℹ tests 11 · pass 10 · fail 1
```

## 8. Next steps (Lead / fix owner)

1. Treat **W298-D1** as an open P0-11/P0-03 defect; do not mark the direct-execute boundary complete until fixed.
2. Fix the direct-execute classification snapshot (include work-item declarations and the `work_items.classification` column, and never lower an egress classification); rerun **this** file and expect 11/11.
3. Keep the facade flag default OFF meanwhile. Re-run the related 78-test set after any fix; evidence above is tied to base `64fea9e` and is stale after source changes.
4. Optional follow-up observations: stamp the Night Shift device marker (or pass device facts) so the block code is `unattended_protection_missing`; decide whether the pre-existing `agent_events` prompt-prefix title is acceptable local logging.
