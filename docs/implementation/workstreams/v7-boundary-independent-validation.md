# V7.1 boundary independent validation — round 2: owner boundary sinks (SW-353 / P0-03 / P0-11)

**Status:** Independent **FIXTURE_TESTED** validation — **9/9 new sink tests PASS**, **11/11 prior prompt-boundary tests PASS**. **One open High defect (W353-D1)** and **one unwrapped high-risk family (knowledge write/delete)** recorded. **No source or product file was edited.**
**Task:** SW-353 / P0-03 / P0-11 · **Branch:** `swarm/v7-p003-boundary-independent-validation` · **Base:** `e6428c8` (`e6428c857acf20e7afb072f6c9cc81dd2e1ae115`)
**Worktree:** `.worktrees/worker-353-boundary-validation` · **Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0

**Directives read:** `docs/implementation/workstreams/v7-boundary-sink-coverage.md` (w331), `v7-boundary-sink-remaining.md` (w339), `v7-boundary-d1-fix.md` (w301), `v7-execution-boundary-facade.md` (w287); the `app.js` route bodies, `boundarySinks.js`, `executionBoundaryFacade.js`, `egressRuntime.js`, `modelMarketplace.js`; P0-03 / P0-11 current wording (one policy decision immediately before each side effect; final outbound classification and destination; unknown quarantine; redacted ledger).

> **Verdict for the Lead:** the w331/w339 **wrapped** representative families behave as claimed: default OFF leaves them working with zero policy/spending/egress state and no boundary audit; `SHALL_V7_BOUNDARY_FACADE=1` allows the default owner path with a content-free structured audit, and an owner `deny` rule blocks each with 403 before the effect. Exact-digest approvals, wrong/stale/expired/revoked denials and the model-install remote egress chain (unknown quarantine → local-only → approval required → confidential prohibited → exact egress approval allowed) all pass. **However P0-03 / P0-11 is not complete:** the curated marketplace route **`POST /api/v1/settings/models/install`** starts the same outbound `ollama pull` while an execute deny rule and the default local-only egress policy are active, with **no boundary audit and no egress ledger entry** (**W353-D1, High, OPEN**). The knowledge write/delete family (`POST /knowledge`, `PATCH /knowledge/:id`, `POST /knowledge/:id/delete`) is also unwrapped (W353-F1). See §5–§6.

## 1. Scope and the existing-file note

The assignment's text said "NEW" paths, but these three paths **already exist in base `e6428c8`**: they are the merged **w298** prompt-boundary round (`1dfdffb`), left unchanged by the W298-D1 fix `c1932ee` (confirmed ancestor of base; its 11 tests are 11/11 at base). To stay inside the exclusive scope **without losing the prior evidence**, this round **extended those same three scope files only**:

| File | Change this round |
|---|---|
| `apps/local-runtime/test/v7-boundary-independent-validation.test.js` | existing 11 w298 tests preserved; appended a separate SW-353 sink harness + **9 new tests** (S1–S9). The only edit to existing code: `app.js` is imported dynamically after `SHALL_OLLAMA_BIN=/usr/bin/true` is set (the legacy `/models/install` handler resolves `OLLAMA_BIN` at module-evaluation time); no existing assertion changed. |
| `docs/implementation/workstreams/v7-boundary-independent-validation.md` | this cumulative round-2 report (the w298 header/status is superseded; §8 keeps its current 11/11 summary) |
| `reports/evidence/v7-boundary-independent-validation-2026-12-23.json` | rewritten as the round-2 machine-readable evidence (prior-round fields kept in a `priorRound` object) |

**No source, `app.js`, `boundarySinks.js`, facade/policy/egress, migration, package, UI, lockfile or other workstream file was touched.** No server, port, DB, temp repo or background job is left running.

## 2. Harness (real temp runtime, both flag states)

Every S-test runs `withSinkValidationHarness` and starts a **fresh** `createApp`:

- **activation through the real env flag only**: `SHALL_V7_BOUNDARY_FACADE=1` (set before `createApp`); OFF tests delete the env var and do **not** pass the `v7BoundaryFacade` option (default OFF exercised through the env).
- temp **SQLite file** through all **67 migrations**, temp `dataDir`, temp synthetic git repo (`notes.txt`), temp **repair roots** (stale lock/oversized log/old cache), `autoStartScheduler:false`, temp managed-update install root (`initializeInstall`, `SHALL_UPDATE_ROOT` restored in `finally`).
- gated **loopback IdP** (`startLoopbackTestIdentityProvider`) with a verified **owner** (`linkIdentity` + `signIn`) and a second verified **non-owner** account/org/workspace (`u_w298_second`/`w_w298_second`, `test_user=1`); auth env set to the test IdP. Signed-out requests carry no cookie.
- fixed `v7Now` clock (BASE `2026-06-01T00:00:00Z`, advanced only for expiry controls), `v7HostResourceFacts: () => ({})`.
- **injected seams (no real side effect/network):** synthetic `git` adapter stub recording `pluginActionCalls`; fake `modelInstallerSpawn` (EventEmitter child that emits 100% + close 0) for the curated marketplace route; `SHALL_OLLAMA_BIN=/usr/bin/true` for the legacy `/models/install` spawn (only job exit 0, never a real ollama pull); `repairDiagnostics: async () => ({ checks: [] })`, `repairIsPidAlive: () => false`; capture origin `https://app.example.com`; temp backup passphrase.
- `v7PromptCostEstimator` fixed at 60 minor when ON, `v7EgressRegion:'test-region'`; `allowHealthRepairs:true`.
- assertions are on HTTP responses, DB tables (`plugins`, `permission_grants`, `knowledge_records`, `prompt_runs`, `plugin_events`, `audit_events`), persisted `workforce_settings` state rows, the `/api/v1/v7/egress/ledger` API, `pluginActionCalls`, and the fake spawn list.
- Synthetic marker `SINK_MARKER = SYNTHETIC_W353_SINK_PRIVATE_MARKER_91c4e7` is assembled from fragments (not a credential); it is placed in permission note/reason, repair `confirmedBy`, etc., and asserted absent from every `audit_events.payload_json`, the egress ledger and persisted state.
- The test is `FIXTURE_TESTED`: loopback IdP, temp DB/dataDir, fake spawn/adapters, quoted egress region. No real provider, network target, owner data or secret is used.

Run: `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js`

## 3. Family coverage matrix (the representative families requested)

| # | Family (w331/w339) | Representative route exercised | OFF baseline | ON deny → zero effect | ON allow → effect + audit |
|---|---|---|---|---|---|
| F1 | permission decide / revoke-all (+ grant create) | `POST /api/v1/permission-proposals/:id/decide`, `POST /api/v1/permissions/revoke-all`, `POST /api/v1/permissions/grants` | S1 pass | S3 pass (`policy_denied`; proposal stays `pending`, prompt `waiting`, grant stays active, no new grant) | S2 pass (proposal approved → prompt queued; revoke-all revokes 1) |
| F2 | capture opt-in | `PUT /api/v1/capture/opt-in` | S1 pass | S3 pass (opt-in unchanged) | S2 pass (finder+screenshots true) |
| F3 | diagnostics safe repair | `POST /api/v1/repairs/preview` → `POST /api/v1/repairs/apply` | S1 pass (lock removed) | S3 pass (lock bytes unchanged, no repair audit DB) | S2 pass (outcome `applied`) |
| F4 | plugin action / install / enable | `POST /api/v1/plugins/install`, `POST /api/v1/plugins/git/enable`, `POST /api/v1/plugins/git/action` | S1 pass | S3 pass (install: no plugin row/event; enable: still disabled; action: adapter calls 0) | S2 pass (installed 201, enabled 1, adapter called once) |
| F5 | backup stage / live commit | `POST /api/v1/v7/backups`, `POST /api/v1/v7/backups/:id/stage`, `POST /api/v1/v7/backups/staging/:id/commit {target:'live'}` | S1 pass | S3 pass (no staging record; live `brand.json` unchanged) | S2 pass (stage 200; commit restores backup bytes; classification confidential) |
| F6 | model install (remote egress) | `POST /api/v1/models/install` | S1 pass (job done via stub bin; no policy rows) | S6: quarantine → local-only deny → approval required → **owner-declared confidential prohibited** → expired egress approval denied | S6: fresh exact egress approval → 202 job done, ledger allow entry, audit egress.allowed true |
| F7 | app update channel | `POST /api/v1/updates/channel` | S1 pass (`stable`→`beta`) | S4 pass (channel stays `stable`) | S4 pass (200, channel `beta`) |
| F8 | knowledge verify | `POST /api/v1/knowledge/:id/verify` | S1 pass (`unverified`→`verified`) | S4 pass (status unchanged, no `knowledge.verified` audit) | S4 pass (200 `verified`) |
| F9 | health repair apply | `POST /api/v1/health/repairs/:planId/apply` | S1 pass (run `running`→`queued`) | S4 pass (run still `running`, no health apply audit) | S4 pass (status `completed`, run queued) |

Cross-cutting controls are in **S5–S9**: exact-digest approval semantics (S5), model-install remote egress + confidential (S6), signed-out 401 / verified non-owner denial across all gated sink routes (S7), alternative-route bypass (S8 = W353-D1), unwrapped knowledge writes (S9 = W353-F1).

## 4. The 9 new tests (all pass at base `e6428c8`)

| ID | Test name (prefix `V7.1 sink boundary validation (SW-353):`) | What it proves |
|---|---|---|
| S1 | `default OFF leaves every representative owner sink family working with zero boundary state` | With no env flag: all 9 families perform their effect; **0** `v7.executionPolicy.state.v1` / `v7.unifiedSpending.state.v1` / `v7.egress.state.v1` rows; **0** `v7.boundary.sink` audit rows; `runtime.v7Boundary === null` |
| S2 | `flag ON allows permission, capture, repair, plugin and backup families with structured content-free allow audits` | 10 allow audit rows (perm decide/revoke-all, capture opt-in, repair apply, plugin install/enable/action, backup create/stage/commit) with schema `shall.executionBoundary.sink.v1`, action/category `execute`, `sha256:` digest, `prompt-run:sink_` opId, expected classification/destination; audit payload keys exactly the content-free whitelist; `SINK_MARKER` absent from **every** `audit_events.payload_json`, the egress ledger and state rows |
| S3 | `flag ON deny blocks permission, capture, repair, plugin and backup sinks with zero side effects, then revoke restores them` | Owner deny rule on action `execute`: 403 `policy_denied` with structured `executionBoundary` (`schema/kind/decision/allowed:false/operationId/operationDigest/classification/destination/reasons`), `x-shall-execution-boundary: denied`, zero state change + deny audit rows for 10 kinds; revoke restores each effect |
| S4 | `flag ON blocks health repair apply, knowledge verify and update channel on deny and allows each after revoke` | The three w339 local families: deny → 403, run stays `running`, knowledge stays `unverified`, channel stays `stable`, no domain audit event; revoke → effects happen + allow audits |
| S5 | `sink requires_approval binds the exact digest; wrong, stale, expired and revoked approvals do not authorize` | `requires_approval` on capture opt-in: exact approval consumed exactly once → 200; replay `approval_consumed`; wrong-digest approval and **changed request body (new digest)** still `policy_requires_approval`; expired `approval_expired`; revoked `approval_revoked`; opt-in unchanged on every denial |
| S6 | `model install remote egress stays fail-closed (unknown -> local-only -> approval -> confidential denied -> exact approval allowed)` | egress chain: `quarantine_unknown_classification` → declare internal → `deny_local_only_policy` → exact destination allowlist → `deny_approval_required` → owner-declared confidential → `classification_remote_prohibited` / `deny_classification_remote_prohibited`, no jobId → expired egress approval `deny_approval_expired` → fresh exact approval → 202, job done, ledger allow entry, audit `egress.allowed:true`; ledger entries exactly the documented whitelist |
| S7 | `signed-out is 401 and a verified non-owner is denied on every gated sink route with zero side effects` | 16 reachable sink routes incl. the two unwrapped alternatives: no cookie → **401**; verified second user → **403/404 with authz/* code**; 0 boundary audits, 0 plugins/grants, no captured opt-in, no spawn, no policy/egress change, empty ledger |
| S8 | `DEFECT W353-D1 — curated /settings/models/install bypasses the deny rule and the remote egress gate (unwrapped alternative route)` | **Reproduces the open defect** (this test passing means the bypass currently exists): deny rule blocks `POST /api/v1/models/install` (403 `policy_denied`, no jobId, 0 marketplace spawns) but `POST /api/v1/settings/models/install {name:'qwen2.5:0.5b'}` → 202 + spawn `['pull','qwen2.5:0.5b']` + job done, while only the denied row is in the boundary audit and the egress ledger is empty (default local-only still true) |
| S9 | `UNWRAPPED knowledge write/delete family succeeds while an execute deny rule is active (finding — not gated)` | Under the same deny rule, `POST /api/v1/knowledge/:id/verify` is 403 but `PATCH /api/v1/knowledge/:id` changes `content` **and `classification` to `confidential`** and `POST /api/v1/knowledge/:id/delete` succeeds, with no boundary audit rows for them (W353-F1) |

## 5. Open defect W353-D1 — curated marketplace model install bypasses the model boundary and egress

**Severity:** High (P0-03/P0-11 bypass: an owner `deny` rule and the default remote-egress prohibition do not stop an outbound model download). **Status:** **OPEN** — reported, not fixed by this validation (no source edits).

**Reproduction (S8, real temp runtime, `SHALL_V7_BOUNDARY_FACADE=1`, owner deny rule on action `execute`, default egress `localOnly:true`):**

| Step | Request | Observed |
|---|---|---|
| wrapped control | `POST /api/v1/models/install {identifier:'w353/model-fixture'}` | **403** `policy_denied`, `jobId` absent, marketplace spawns 0; one deny boundary audit |
| alternative direct route | `POST /api/v1/settings/models/install {name:'qwen2.5:0.5b'}` | **202**, `jobId` present, `command:'ollama pull qwen2.5:0.5b'`; fake spawn seam called once with `['pull','qwen2.5:0.5b']`; job becomes `done` |
| audit / ledger | after the bypass | boundary audit has only the denied wrapped row (allowed:true count 0); egress ledger entries **0**; `GET /api/v1/v7/egress/policy` still `localOnly:true` |

**Why:** `app.js:11098` `POST /api/v1/models/install` calls `v7SinkGate({kind:'model_install', remote:true, channel:'tool_call', ...})` at `app.js:11104` (egress final gate + audit). The v6.5 curated route `app.js:11156` `POST /api/v1/settings/models/install` has **no** `v7SinkGate` and calls `modelMarketplace.installModel(...)`, which spawns `spawnImpl(ollamaBin, ['pull', name], …)` (`modelMarketplace.js:524–560`, spawn at line 547). Both routes perform the **same outbound effect** (`ollama pull`), but only the legacy route passes policy + egress + audit. The w339 §7 unwrapped list mentions "settings model toggles"/sync but does not call out this **install** route; it is a concrete alternative-route bypass of the claimed `model_install` remote boundary.

**Suggested remedy direction (NOT applied):** route the curated marketplace install (and review `settings/models/sync`, `settings/models/:name/toggle`, `runtime/ollama/load|unload`, model-evolution evaluate/promote) through the same `v7SinkGate` `model_install` + remote egress destination/allowed approval flow, or disable/redirect the alternative install route while the facade is ON. Add a regression asserting deny/confidential blocks **both** routes. The Lead should treat P0-11 as incomplete until then.

## 6. Unwrapped high-risk families and honest coverage limit (W353-F1 + inventory)

**W353-F1 (recorded finding, not wrapped):** the knowledge **write/delete** family is outside `boundarySinks`. S9 shows that with the facade ON and an `execute` deny rule active, `POST /api/v1/knowledge/:id/verify` is correctly blocked, but **`PATCH /api/v1/knowledge/:id` succeeds and changes `content` and `classification` (to `confidential`)** and **`POST /api/v1/knowledge/:id/delete` succeeds**, with no boundary audit row for either. Code: `app.js:10260` (`POST /knowledge`), `10342` (`PATCH /knowledge/:id`), `10371` (`POST /knowledge/:id/delete`) — none calls `v7SinkGate`; only `verify` (`app.js:10274`) does. Other documented unwrapped examples (read, not all executed): schedules (`app.js:11499+`), artifacts/objectives/action data domains (`13098+`), runtime `ollama/load|unload` (`11018`, `11031`), settings model sync/toggle (`11145`, `11172`), identity/workspace/device writes, stop-control (deliberately available), missions/objectives/backlogs/etc.

**Coverage count (indicative, grep-based, not an AST proof):** `app.js` has **474** `app.post/put/patch/delete(` route-registration lines (plus helper-generated routes); w331+w339 document **40** sink-gated route registrations (**44** kind names: 31 literal `kind:` + 8 plugin helper kinds + 5 templated capture actions). So the 9 validated families are representative, **not** full P0-03/P0-11 coverage. Do not report P0-03/P0-11 as complete.

## 7. Verification (exact commands from this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **tests 20 · pass 20 · fail 0 · cancelled 0 · skipped 0 · todo 0** — 11 prior w298 + 9 new S1–S9; exit 0; 45.3 s / 73.6 s on two runs |
| focused boundary set: `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js apps/local-runtime/test/v7-boundary-sink-coverage.test.js apps/local-runtime/test/v7-boundary-sink-remaining.test.js apps/local-runtime/test/v7-boundary-d1-fix.test.js apps/local-runtime/test/v7-execution-boundary-facade.test.js apps/local-runtime/test/v7-p003-policy-runtime.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js apps/local-runtime/test/v7-p004-spending-runtime.test.js apps/local-runtime/test/v7-p004-single-authority.test.js apps/local-runtime/test/v7-nightshift-execution.test.js apps/local-runtime/test/v7-mobile-commands.test.js apps/local-runtime/test/v7-runtime-enforcement.test.js apps/local-runtime/test/v64-exec-isolation.test.js` | **tests 120 · pass 120 · fail 0 · cancelled 0 · skipped 0 · todo 0**, exit 0, ~17.5 s |
| `npm test` (repo root, all workspaces) | **tests 3532 · pass 3477 · fail 0 · cancelled 0 · skipped 55 · todo 0** — 26 workspace summaries, exit 0 |
| `node scripts/secret-scan.mjs` | **passed** — 1587 tracked text files, 0 findings (current tree only), exit 0 |
| `node --check apps/local-runtime/test/v7-boundary-independent-validation.test.js` | syntax OK |

> The full suite may rewrite the pre-existing unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; if it changed it was restored with `git checkout --` and is not part of this change. Only the three scope files are in the commit.

## 8. Prior round (w298) status at base `e6428c8` — retained

The earlier prompt-boundary round (same file; commit `1dfdffb`, 11 tests) was 10 pass / 1 fail at its original base `64fea9e` with **W298-D1** red (direct-execute classification snapshot lost work-item classification). The fix `c1932ee` (w301) changed `egressRuntime.js` / `executionBoundaryFacade.js` and **is in base `e6428c8`**; the unchanged 11 tests now **11/11 pass** (verified again this run as part of the combined 20/20). Its criteria covered: facade activation + 401/403; direct-execute policy deny by deny rule with relaxed controls; confidential/high/unknown never reaching provider sink on dispatch/retry; shared fallback/telemetry channels + wrapped webhook; expired/revoked/stale policy approvals; egress approval expiry/revocation/digest; concurrent final spending allocation; revoked/expired grant + account switch; Night Shift unattended fail-closed; raw-secret/content-free ledger; direct-execute confidential work-item classification (W298-D1). Prior-round evidence detail remains in git history (`1dfdffb` / prior versions of this path).

## 9. Next steps (Lead)

1. Treat **W353-D1** as an **open High P0-11/P0-03 defect**: gate the curated `POST /api/v1/settings/models/install` (and review its sibling settings-model/runtime/model-evolution routes), then rerun S8 expecting the bypass to be blocked (S8 currently asserts the bypass; flip it to assert denial after fix).
2. Decide whether **W353-F1** knowledge write/delete plus the other unwrapped high-risk families (schedules, identity/devices, data/domain writes, model runtime load/unload) get gated or stay explicitly out of scope. Keep `SHALL_V7_BOUNDARY_FACADE` default **OFF** until they are addressed.
3. Re-run the 20-file test (`v7-boundary-independent-validation.test.js`), the 13-file focused set and `npm test` after any source change; evidence is tied to base `e6428c8`.
