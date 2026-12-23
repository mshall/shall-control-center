# V7.1 boundary independent validation — round 3: revalidation of W353-D1 + W353-F1 fixes and bootstrap reopen (SW-365 / P0-03)

**Status:** Independent **FIXTURE_TESTED** revalidation on base `87cc548`. **22/22 tests pass** in this file (11 preserved w298 prompt-boundary tests + S1–S9 + S10 bootstrap reopen + S11 remaining sibling finding); w355's 13 tests and a 16-file focused set pass. **W353-D1: RESOLVED (verified). W353-F1 (knowledge writes): RESOLVED (verified). W357-F1 fresh/reopen bootstrap facet: verified in S10 and w355's suite. One remaining sibling gap is recorded: `POST /api/v1/runtime/ollama/load|unload` are still unwrapped (W353-R1, OPEN). P0-03/P0-11 is NOT complete. No source or product file was edited.** The full `npm test` run exited 1 on one unrelated, load-flaky `v64-owner-migration` ECONNRESET (passes standalone); details in §6.
**Task:** SW-365 / P0-03 revalidation · **Branch:** `swarm/v7-p003-boundary-revalidation` · **Base:** `87cc54859381c9664ca5105fd199e81f3a38563d`
**Worktree:** `.worktrees/worker-365-boundary-reverify` · **Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0

**Directives read:** w353 `v7-boundary-independent-validation.md` + evidence JSON, w355 `v7-boundary-bootstrap.md` (handoff), w346 `v7-boundary-sink-remote.md`, w331 `v7-boundary-sink-coverage.md`, w339 `v7-boundary-sink-remaining.md`, the current `app.js` route bodies, `boundarySinks.js`, `executionBoundaryFacade.js`, `executionPolicyRuntime.js`, `egressRuntime.js`, `modelMarketplace.js`, and the w355 tests (`v7-bootstrap-policy-scope.test.js`, `v7-boundary-curated-knowledge.test.js`).

> **Verdict for the Lead:** w355's fixes are real and independently reproduced. The curated `POST /api/v1/settings/models/install` route now shares the legacy `model_install` sink gate + remote egress gate: an execute deny rule blocks it with zero job/spawn/egress and one deny audit row; after revoke, `requires_approval` plus the exact policy approval AND exact egress approval allow exactly one `ollama pull`, and a replay is consumed. The knowledge write family is gated: under deny PATCH/delete/create/pin/verify leave the record unchanged with deny audits; after revoke PATCH changes content + classification, pin/delete succeed, and a later deny classifies the record as confidential. Fresh-DB bootstrap and reopen normal-scope resolution pass. Still open and honest: `runtime/ollama/load|unload` bypass an active deny rule (S11 PASS records the gap), and other families remain unwrapped (see §5). Keep `SHALL_V7_BOUNDARY_FACADE` default OFF.

## 1. Scope and what this round changed

Only the three assigned paths changed; **no source, `app.js`, boundarySinks, facade/policy/egress, migration, package, UI or lockfile was touched.**

| File | Change this round |
|---|---|
| `apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **S8 flipped** from "records the bypass" to "fixed W353-D1" (curated deny → zero job/spawn; full remote egress chain; `requires_approval` + exact policy approval + exact egress approval → exactly one pull; replay consumed). **S9 flipped** from "unwrapped knowledge family succeeds" to "fixed W353-F1" (deny PATCH/delete/create/pin/verify zero record change; revoke PATCH/classify/pin/delete; confidential classification at the gate). **S10 added** (fresh-DB bootstrap + reopened DB normal project scope, SW-357 F1). **S11 added** (remaining `runtime/ollama/load|unload` sibling gap, with `model_remove` + `model_sync_local` controls). The harness accepts an optional injected `ollamaRuntime` stub for S11. |
| `docs/implementation/workstreams/v7-boundary-independent-validation.md` | this cumulative round-3 report |
| `reports/evidence/v7-boundary-independent-validation-2026-12-23.json` | rewritten round-3 machine-readable evidence (schema v3) with resolved/open findings, test cases, verification and the honest remaining inventory; prior-round facts retained in `priorRound` |

**Contract adjustments required by the w355 merge (not weakening):**

- **S2** allow-audit payload whitelist gains the new `scope` key (w355 adds `scope` to every `v7.boundary.sink` payload) and asserts `scope === 'project'` for these normal-scope families. All prior content-free checks remain.
- **S7** captures the setup's `project_create` allow row as a baseline because w355 now gates `POST /api/v1/projects` (its previous absolute `boundaryAuditCount() === 0` premise is stale). Non-owner attempts must add zero rows. S7 was also extended to the newly gated knowledge/settings-model/runtime-remove routes (signed-out 401 and verified non-owner 403/404 `authz/*` before any handler).
- The 11 w298 prompt-boundary tests are unchanged and still pass. S1, S3, S4, S5, S6 and all their negative controls are unchanged and pass.

## 2. Verified fix — W353-D1 (curated `/settings/models/install` bypass) is RESOLVED

**Test:** S8 — `V7.1 sink boundary validation (SW-353/SW-355): FIXED W353-D1 — curated /settings/models/install is gated: deny blocks, requires_approval + exact egress approval allow one pull` (PASS).

Real temp runtime, `SHALL_V7_BOUNDARY_FACADE=1`, owner deny rule on `execute`, fake marketplace spawn seam:

| Step | Request | Verified result |
|---|---|---|
| Wrapped control | `POST /api/v1/models/install {identifier:'w353/model-fixture'}` | **403 `policy_denied`**, `kind:'model_install'`, classification internal, no jobId, spawn 0, deny audit |
| Curated route under deny | `POST /api/v1/settings/models/install {name:'qwen2.5:0.5b'}` | **403 `policy_denied`**, `kind:'model_install'`, classification internal, `destination.locality:'remote'`, `providerId:'model_registry:ollama'`, no jobId, **spawn 0**, one deny audit row; egress ledger 0 entries (policy deny precedes egress) |
| Revoke deny | same curated body | **403 `quarantine_unknown_classification`**; no jobId, spawn 0 |
| Declare internal | `POST /api/v1/v7/egress/classifications {classification:'internal', operationId}` | 201, then same route **403 `deny_local_only_policy`**, spawn 0 |
| Allow exact destination | `POST /api/v1/v7/egress/policy {localOnly:false, allowedDestinations:[{providerId,region,maxClassification:'internal',channels:['tool_call']}]}` | 200, then same route **403 `deny_approval_required`** with exact egress digest, spawn 0 |
| Add policy `requires_approval` | `POST /api/v1/v7/policy/rules {effect:'requires_approval'}` then curated route | **403 `policy_requires_approval`**, `decision:'requires_approval'`, no jobId, spawn 0; exact `operation` facts exposed |
| Wrong policy digest | create an approval for mutated details → retry | still **403 `policy_requires_approval`**, spawn 0 |
| Exact policy approval only | create exact approval → retry | policy allows and consumes that approval, then **403 `deny_approval_required`** (egress approval still required), spawn 0; the egress digest is unchanged |
| Exact egress approval + fresh exact policy approval | create both → curated route | **202**, `jobId` present, `command:'ollama pull qwen2.5:0.5b'`; exactly **one** spawn `['pull','qwen2.5:0.5b']`; job `done`; allow audit row `kind:'model_install'`, `egress.allowed:true`, remote destination, internal classification; egress ledger has the chain and an allow entry for the operation with only the documented keys |
| Replay same body | curated route again | **403 `approval_consumed`**, no jobId, spawn stays 1 |

The legacy route's full egress chain (quarantine → local-only → allowlist → approval → confidential prohibited → expired/fresh approval) remains covered by S6 and still passes.

**Limit observed (same class as the documented w331/w346 caveat):** the policy `requires_approval` approval is consumed when the policy permits the operation, before the separate egress gate decides. The test records this: an exact policy approval spent on a policy-allowed / egress-denied attempt is not reusable; a fresh exact policy approval is required after the egress chain advances. No source change was made here.

## 3. Verified fix — W353-F1 (knowledge write/delete family) is RESOLVED

**Test:** S9 — `V7.1 sink boundary validation (SW-353/SW-355): FIXED W353-F1 — knowledge PATCH/delete family is gated: deny blocks with zero record change, revoke allows` (PASS). w355's `v7-boundary-curated-knowledge.test.js` exercises the full family (create, import, verify, PATCH, pin, unpin, restore, delete, retention set/apply) and passes 5/5.

Under `SHALL_V7_BOUNDARY_FACADE=1` + execute deny rule (record created internal before the rule):

| Operation under deny | Verified result |
|---|---|
| `POST /knowledge/:id/verify` (control) | **403 `policy_denied`**, `kind:'knowledge_verify'` |
| `POST /knowledge` | **403 `policy_denied`**, `kind:'knowledge_create'`, record count unchanged |
| `PATCH /knowledge/:id {content changed, classification:'confidential'}` | **403 `policy_denied`**, `kind:'knowledge_update'`, classification internal (live record), destination `local:knowledge`; content and classification unchanged |
| `POST /knowledge/:id/pin` | **403 `policy_denied`**, `kind:'knowledge_pin'`; `pinned_at` remains null |
| `POST /knowledge/:id/delete` | **403 `policy_denied`**, `kind:'knowledge_delete'`; `deleted_at` remains null |

After the same deny rule is revoked: `PATCH` returns 200 and changes content + classification to `confidential`; `pin` returns 200 and sets `pinned_at`. A fresh deny then blocks delete with `kind:'knowledge_delete'` and **classification `confidential`** (gate follows the live record), then revoke allows the soft delete (`deleted_at` set). Allow audit rows exist for update/pin/delete with destination `local:knowledge`; the update audit carries the pre-edit internal classification and the delete audit carries the live confidential classification. No knowledge allow audit exists while the deny rule is active, and every denied kind has its own deny audit row.

## 4. W357-F1 fresh-DB bootstrap + reopen — verified

**Test:** S10 — `V7.1 sink boundary validation (SW-353/SW-355): fresh-DB bootstrap and reopen normal project scope resolve without reopening bootstrap (SW-357 F1)` (PASS). w355's `v7-bootstrap-policy-scope.test.js` (8 tests) also passes 8/8.

- **Fresh DB, facade ON, zero projects:** first workspace `POST /workspaces` and first project `POST /projects` return 201 and write bootstrap allow audit rows with `scope:'bootstrap'` and `project_id:null` (no fake project id). A project created after the first uses normal `scope:'project'`.
- **Close + reopen the same SQLite DB** (`bootstrapOwner()` reuse → `created:false`, `workspaceId:undefined`) with two projects present in the default and a named workspace: `POST /workspaces` 201 and `POST /projects` 201 with **`scope:'project'`** audit rows carrying the real project id; no `project_missing` and no `bootstrap_closed`; the bootstrap scope is not reopened.

## 5. Remaining unwrapped sibling inventory (honest; P0-03/P0-11 NOT complete)

**Runtime-probed and OPEN — W353-R1 (not fixed by w355, no source edit here):** **`POST /api/v1/runtime/ollama/load` and `POST /api/v1/runtime/ollama/unload` are still unwrapped.** S11 (`V7.1 sink boundary validation (SW-365): REMAINING unwrapped runtime/ollama/load and unload reach the runtime under an execute deny rule while remove is gated`, PASS) runs with the facade ON, an execute deny rule active and an injected Ollama runtime stub: **load → 200 `{loaded}` and unload → 200 `{unloaded}` reach the runtime (2 stub calls) and write zero boundary audit rows.** The adjacent `POST /api/v1/runtime/ollama/remove` is gated (`kind:'model_remove'`, **403 `policy_denied`**, stub not called), and the w355-gated `POST /api/v1/settings/models/sync` is **403 `policy_denied`** (`model_sync_local`) under the same rule. So the family is partly gated, not complete.

**Static source observations (not runtime-exercised in this round):**

- `POST /api/v1/model-evolution/reviews`, `/:id/measurements`, `/:id/evaluate`, `/:id/promote`, `POST /api/v1/model-evolution/champions/:category/rollback` have no `v7SinkGate` (source review; writes/evaluates/promotes model state).
- `POST /api/v1/models/discover` calls `searchHuggingFace(...)` (`packages/shall-model-discovery/src/index.js`), which performs a **direct `fetch` to `https://huggingface.co/api/models?...`**, then `DiscoveryService.ingest(...)` writes catalog rows — with no sink/egress gate or ledger entry. This is an outbound-network sibling left untouched by w355; not executed here to avoid a real network call.
- `GET /api/v1/settings/models` remains the read view with an idempotent auto-detect/upsert; w355 documents it as an explicit read-path exclusion (like w346's read-only rows).
- The w346 remaining list still applies: remote-control `events` / `snapshot/refresh` / `sweep`, legacy device heartbeat, compute node register/heartbeat/status/lease/recover, workspace/project misc (`activate`, `import-repo`, worktrees), and the w346-documented deliberately-unwrapped safety/auth/policy-admin families.
- The w339 remaining list still applies: app-update check/preview, identity/auth/session and device writes, prompt/queue/scheduler sibling writes, v7 governance/runtime admin, read-only GETs and pure POST computations, and the broad data/workflow domains (missions, objectives, artifacts, schedules, etc.).
- `POST /api/v1/runtime/ollama/remove` is gated (`model_remove`); `POST /api/v1/settings/models/install|sync|:name/toggle` and `POST /api/v1/models/sync-local` are gated by w355; the legacy `POST /api/v1/models/install` is gated. Only two `ollama pull` call sites exist in source (legacy route, marketplace) and both are now gated.

**Grep-based, indicative counts at this base (not an AST proof):** `app.js` has **16,273 lines** and **474** `app.post/put/patch/delete(` route-registration lines; **64** `v7SinkGate(` call sites + **5** `v7KnowledgeSink(` call sites (grep; includes loop-generated knowledge action route). This is far from full route coverage; do not report P0-03/P0-11 as complete.

## 6. Verification (exact commands from this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **tests 22 · pass 22 · fail 0 · cancelled 0 · skipped 0 · todo 0** — exit 0, ~90.2 s (11 w298 + S1–S9 + S10 + S11) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-bootstrap-policy-scope.test.js apps/local-runtime/test/v7-boundary-curated-knowledge.test.js` | **tests 13 · pass 13 · fail 0** — exit 0, ~17.5 s (8 + 5 w355 tests) |
| focused 16-file set: this file + the two w355 files + `v7-boundary-sink-remote`, `v7-boundary-sink-coverage`, `v7-boundary-sink-remaining`, `v7-boundary-d1-fix`, `v7-execution-boundary-facade`, `v7-p003-policy-runtime`, `v7-p011-egress-runtime`, `v7-p004-spending-runtime`, `v7-p004-single-authority`, `v7-nightshift-execution`, `v7-mobile-commands`, `v7-runtime-enforcement`, `v64-exec-isolation` | **tests 144 · pass 144 · fail 0** — exit 0, ~42.5 s |
| `TMPDIR=<fresh empty dir> npm test` (repo root, all workspaces) | **exit 1 — 26 workspace summaries: 3636 tests / 3577 pass / 1 fail / 58 skipped**. The only failure is the unrelated, load-flaky `@shall/local-runtime` `v64-owner-migration` test "V6.4 owner migration: identity collision…" (`TypeError: fetch failed` / `ECONNRESET`); the same test passes standalone 1/1 (4.1 s). No failure in any file this round touched or in the focused set. |
| `npm run secret-scan` | **passed — 1616 tracked text files, 0 findings (current tree only)**, exit 0 |
| `node --check apps/local-runtime/test/v7-boundary-independent-validation.test.js` | syntax OK |

> **Full-suite flake detail:** a first `npm test` run with the inherited `TMPDIR` had 4 failures (3636 tests / 3574 pass): the same `v64-owner-migration` ECONNRESET; the Godot 4.8 headless reference selftest in `@shall/shall-product`; and two `v10-r03` evidence-report checks in `@shall/local-runtime`. The latter two pass cleanly when re-run in isolation (Godot 3/3; the two v10-r03 checks 2/2 with a fresh empty `TMPDIR`, because a leftover `/var/folders/.../T/shall-v10-r03-sw352-*` directory from another run polluted the shared temp prefix), and the Godot file also passes standalone. The second full run with a fresh empty `TMPDIR` had only the owner-migration ECONNRESET, which passes standalone. These are pre-existing environment/load flakes, not failures in this round's files; the full suite is **not** reported as all-green.
>
> The full suite rewrote the pre-existing unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not part of this change. Only the three scope files are in the commit.

## 7. Limits

- **FIXTURE_TESTED only:** temp SQLite through all 67 migrations, temp dataDir, gated loopback IdP (owner + second verified non-owner), fixed clock, injected fake marketplace spawn seam and Ollama runtime stub, `/usr/bin/true` for the legacy install binary. No network, no real `ollama pull`, no live provider, no owner data or secret. Not production-verified.
- **Approval interaction caveat:** the policy `requires_approval` approval is consumed at the policy side-effect gate even if the subsequent egress gate denies; a fresh policy approval is needed after the egress chain advances (recorded in S8; same class as w331/w346). No source fix here.
- **Egress approvals** remain non-consume-once (existing pure egress semantics); the policy approval for the same sink is consume-once.
- **S9** independently covers the key deny/allow path (verify/create/PATCH/pin/delete + confidential classification); the full knowledge family (import/restore/unpin/retention/retention-apply) is covered by w355's 5 tests, not duplicated here.
- **S11** is a finding-recording PASS: its green result means the `runtime/ollama/load|unload` bypass still exists, not that it is fixed. It does not test live Ollama; it uses an injected runtime stub.
- **Static-only inventory items** (model-evolution routes, `models/discover`, prior w339/w346 families) were read, not all executed; counts are grep-based.
- **No source changes, no migrations, no UI; `SHALL_V7_BOUNDARY_FACADE` remains default OFF.** No claim that P0-03/P0-11 is complete.

## 8. Prior round history (retained)

- **Round 1 (w298, 11 tests):** prompt-boundary tests (facade activation + 401/403, direct-execute deny, confidential/high/unknown never reaching the provider sink, fallback/telemetry/retry, policy + egress approvals, spending allocation, grant/account switch, Night Shift unattended, content-free ledger, W298-D1 class snapshot fixed by c1932ee). All 11 still pass unchanged.
- **Round 2 (w353, base e6428c8, 20 tests):** appended the sink harness + S1–S9 (9 owner-sink families, approvals, non-owner/path auth, model install egress chain). At that base S8/S9 were PASSING defect-recording tests: W353-D1 (`settings/models/install` bypass) and W353-F1 (knowledge writes unwrapped). Those findings are now fixed by w355 and flipped in this round; the prior evidence remains in git history at `811f7cb` / `6501fa8` and in the `priorRound` object of the JSON evidence.
- **w355 (SW-355, merged in 87cc548):** explicit bootstrap policy scope, curated settings/model install sibling gates, all knowledge writes; its 13 tests pass in this revalidation.

## 9. Next steps (Lead)

1. Treat **W353-D1** and **W353-F1 (knowledge)** as resolved by independent fixture revalidation; accept this round's commit only if the scope diff is the three assigned files.
2. Decide whether to open a follow-up for **W353-R1** (`runtime/ollama/load|unload` ungated — reproduced in S11) plus the static `model-evolution` and `models/discover` outbound siblings. Do not claim full P0-03/P0-11 coverage; keep `SHALL_V7_BOUNDARY_FACADE` default OFF.
3. If a later source change gates those siblings, flip S11 to assert the fixed deny/allow behaviour the same way S8/S9 were flipped here.
