# V7.1 P0-03/P0-11 SW-375 — W353-R1 model-runtime gate + Hugging Face discovery egress + model-evolution write family

**Status:** **BUILT · FIXTURE_TESTED** — **behind the existing facade flag only** (`SHALL_V7_BOUNDARY_FACADE=1` / `createApp({ v7BoundaryFacade: true })`); **DEFAULT OFF, unchanged when OFF**. Pending Lead integration; not MERGED.
**Branch:** `swarm/v7-p003-model-runtime-gate` · **Base:** `62c7895` · **Task ID:** SW-375 / P0-03 / P0-11 · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-375-model-runtime-gate` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0

**Directives read:** w365 revalidation report + its S11 finding, w355 model gates (`v7-boundary-bootstrap.md` §5), `modelMarketplace.js`, `modelMarketplace`/`DiscoveryService`/`searchHuggingFace`, and the app runtime ollama routes. Fixes the w365 S11 finding **W353-R1** and the w365 static inventory items `POST /api/v1/models/discover` and the five `model-evolution` writes.

> **Evidence label:** FIXTURE_TESTED. Temp SQLite file through all 67 migrations, temp dataDir, fixed `v7Now` clock, legacy local-instance owner (auth off), injected Ollama runtime stub, and a stubbed `globalThis.fetch` for the Hugging Face call. **No network, no real `ollama pull`/load/unload, no live provider, no owner data, no secret.** Not production-verified.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified** — 8 new inline `v7SinkGate` call sites on existing lines: `model_load`, `model_unload`, `model_discover`, `model_evolution_review_create`, `model_evolution_measurement_record`, `model_evolution_evaluate`, `model_evolution_promote`, `model_evolution_rollback`. Line count **16,276 → 16,274** (load's 3-line `contextWindow` expression folded to one line; remains under the `< 16,277` `v7-p002-mission-extraction` line-budget gate). `v7SinkGate` call sites **64 → 72**. |
| `apps/local-runtime/test/v7-model-runtime-boundary.test.js` | **NEW** — 7 fixture/integration tests (§3–§5). |
| `apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **modified — minimal S11 flip only** (plus its top-of-file summary comment): S11 now asserts the fixed `403 policy_denied` + zero runtime calls for `runtime/ollama/load|unload`; the adjacent `model_remove` and `settings/models/sync` negative controls are retained. Tests remain **22**. |
| `docs/implementation/workstreams/v7-model-runtime-boundary.md` | **NEW** — this handoff. |

No migration (67 unchanged), no dependency/lockfile change, no UI/client change, no changes to `boundarySinks.js` / `executionBoundaryFacade.js` / `executionPolicyRuntime.js` / packages, no server left running. Only the four files above are in the commit.

## 2. Fixes

### 2.1 W353-R1 — `POST /api/v1/runtime/ollama/load` and `/unload` are now gated

Before: both routes reached the injected runtime under an execute deny rule and wrote **no** boundary audit row. Now each calls the same `v7SinkGate` as the already-gated `model_remove`:

| Route | kind | operationKey | classification | destination |
|---|---|---|---|---|
| `POST /api/v1/runtime/ollama/load` | `model_load` | `model-load:<name≤160>` | `internal` | `{ id:'local:model-runtime', locality:'local' }` |
| `POST /api/v1/runtime/ollama/unload` | `model_unload` | `model-unload:<name≤160>` | `internal` | `{ id:'local:model-runtime', locality:'local' }` |

- The gate runs **after** the request body is read and (for load) after `contextWindow` is resolved to its default, and **before** `ollamaRuntime.loadModel(...)` / `unloadModel(...)`. `modelRelease?.markLoadedByShall/markUnloaded` also stay behind the gate.
- `details`: load `{ version:1, route, modelName, contextWindow, keepAlive }`; unload `{ version:1, route, modelName }`. The operation digest covers the details hash, so **changing `contextWindow`/`keepAlive`/name changes the operation digest** (tested for `contextWindow`).
- **Deny**: execute deny rule → `403 policy_denied`, `executionBoundary.schema='shall.executionBoundary.sink.v1'`, `kind=model_load|model_unload`, `classification:'internal'`, `destination.id:'local:model-runtime'`, `operationId` prefix `prompt-run:sink_model_load_…` / `…sink_model_unload_…`, `operationDigest` sha256 — and **zero** `loadModel`/`unloadModel` stub calls.
- **requires_approval**: `403 policy_requires_approval` with `executionBoundary.operation` exposing the exact operation facts. An approval created from that object matches `operationDigest`; a **wrong-digest** approval and a **changed-body** approval both stay `policy_requires_approval` with zero runtime calls. The exact approval unlocks **exactly one** runtime call and is consumed once: replay → `403 approval_consumed`, still zero extra calls. The same flow is exercised for both load and unload.
- **OFF unchanged**: with the facade OFF both routes take their old path (200 `{loaded}` / `{unloaded}`; stub called once each) and write zero `v7.boundary.sink` rows.
- **Content-free audit**: every decision (deny, requires_approval, allow) writes one `v7.boundary.sink` row whose payload is the documented content-free whitelist (`detailsSha256`, `operationKeySha256`, `operationDigest`, …). Tests assert the raw model name appears in **no** `audit_events.payload_json` and no persisted `workforce_settings` row.

### 2.2 `POST /api/v1/models/discover` — remote egress gate BEFORE the direct Hugging Face fetch

Before: the handler called `searchHuggingFace(...)` (a direct `fetch` to `https://huggingface.co/api/models?...`) and then `DiscoveryService.ingest(candidates)` with no gate/ledger entry. Now:

- The gate runs after query presence validation and after `limit` is computed, **before** `searchHuggingFace(...)` and therefore before `DiscoveryService.ingest(...)`. The same computed limit (clamped as before to ≤25) is passed to the search call.
- `kind: 'model_discover'`; `operationKey: 'model-discover:<sha24({query, limit})>'`; `classification: 'internal'`.
- destination `v7ModelRegistryDestination('huggingface', 'https://huggingface.co')` → `{ id:'model_registry:huggingface:origin-<sha16(origin)>', locality:'remote', providerId:'model_registry:huggingface', region:'origin-<sha16(origin)>' }`.
- `remote:true`, `channel:'tool_call'`, `sourceKind:'telemetry'`, `sourceType:'system'` (same remote channel used by the w355 curated model install).
- `details`: `{ version:1, route:'POST /api/v1/models/discover', querySha256: sha256Hex(JSON.stringify(query)), limit }` — the raw query is **not** in details; the query string is only hashed for the audit/digest. `detailsSha256` is the hash of that object.
- **Deny** (`execute` deny rule) → `403 policy_denied` before the egress phase (`egress:null`), zero `fetch`, zero `models` row, one content-free audit row.
- **Egress chain** (no deny rule): `403 quarantine_unknown_classification` → declare classification for the `operationId` (`POST /api/v1/v7/egress/classifications`, `internal`) → `403 deny_local_only_policy` → exact destination allowlist (`localOnly:false`, `providerId:'model_registry:huggingface'`, `region`, `maxClassification:'internal'`, `channels:['tool_call']`) → `403 deny_approval_required` → exact egress approval from that denial's `egress.operationDigest` → **200**: exactly **one** stubbed fetch to `https://huggingface.co/api/models?...` and `DiscoveryService.ingest` inserts the two catalog rows. Fetches and `models` rows are **zero at every denied step**.
- **Exact binding**: a changed query has a new `operationId`/digest and is not authorized by the earlier approval (403, zero fetch, zero ingest); the ledger shows quarantine/local-only/approval/allow entries for the allowed operation and stays content-free. The allow audit row has `kind:'model_discover'`, `allowed:true`, `egress.allowed:true`, `classify:'internal'` and remote destination (`destination.id` prefix `model_registry:huggingface:origin-`; the audit only carries the `{id,locality}` projection, as designed).
- **OFF unchanged**: facade OFF still does the existing one stub fetch + ingest (2 inserted) and writes zero boundary audit rows.

### 2.3 Model-evolution write family (w365 static inventory) — all five writes gated

The five HTTP writes that mutate model-evolution state now call `v7SinkGate` **before** their service call, all `classification:'internal'`, destination `{ id:'local:model-evolution', locality:'local' }`:

| Route | kind | operationKey | details (hash-only) |
|---|---|---|---|
| `POST /api/v1/model-evolution/reviews` | `model_evolution_review_create` | `model-evolution-review-create:<sha24(body)>` | `bodySha256` |
| `POST /api/v1/model-evolution/reviews/:id/measurements` | `model_evolution_measurement_record` | `model-evolution-measurement:<reviewId>:<sha24(body)>` | `reviewId`, `bodySha256` |
| `POST /api/v1/model-evolution/reviews/:id/evaluate` | `model_evolution_evaluate` | `model-evolution-evaluate:<reviewId>` | `reviewId` |
| `POST /api/v1/model-evolution/reviews/:id/promote` | `model_evolution_promote` | `model-evolution-promote:<reviewId>` | `reviewId`, `bodySha256` |
| `POST /api/v1/model-evolution/champions/:category/rollback` | `model_evolution_rollback` | `model-evolution-rollback:<category>:<sha24(body)>` | `taskCategory`, `bodySha256` |

The `evaluate` handler became `async` (awaits the gate) with the same inline one-line shape as the other gates. Under an execute deny rule all five return `403 policy_denied` and change **zero** model-evolution state (reviews/measurements/champions/events all 0). After revoking the deny rule, the full create → 5 measurements → evaluate (`recommendation:'promote'`) → promote → rollback flow succeeds; the audit has 5 deny rows + 9 allow rows (review, 5 measurements, evaluate, promote, rollback) with the five expected kinds and `local:model-evolution`. Raw evidence text is not in any audit payload or persisted boundary state row.

### 2.4 w365 S11 flip

`apps/local-runtime/test/v7-boundary-independent-validation.test.js` S11 is now:

`V7.1 sink boundary validation (SW-365/SW-375): FIXED W353-R1 — runtime/ollama/load and unload are gated before the runtime while remove and settings sync stay gated`

It asserts `assertSinkBlocked(load, {kind:'model_load', code:'policy_denied', classification:'internal', destinationId:'local:model-runtime'})` and the same for `unload` (`model_unload`), **zero** runtime calls, **4** deny audit rows (load/unload/remove/sync) sorted kinds, `allowed:false` + `policy_denied` on all, and that the raw model name does not appear in those audit payloads. The adjacent `POST /runtime/ollama/remove` (`model_remove`) and `POST /settings/models/sync` (`model_sync_local`) assertions are retained as negative controls. The other 21 tests are untouched; the file still has **22** tests. The top-of-file comment now points to this handoff; the w365 report itself is intentionally not edited (its §5 inventory predates this fix; scope is this new doc only).

## 3. New test file (`apps/local-runtime/test/v7-model-runtime-boundary.test.js` — 7 tests, 7 pass)

1. **Facade OFF load/unload unchanged** — 200 + stub calls `[load, unload]`, default/Ollama args forwarded (`contextWindow:4096, keepAlive:'5m'`), zero boundary audit rows.
2. **Facade OFF discover unchanged** — stub fetch once to `https://huggingface.co/api/models?...` with `query + ' gguf'`, 2 ingested, zero boundary audit rows.
3. **Execute deny blocks load/unload before the runtime** — kinds `model_load`/`model_unload`, `policy_denied`, internal, `local:model-runtime`, `operationId` sink prefix; zero stub calls; negative controls `model_remove` + `model_sync_local` still 403; 4 audit rows on the content-free whitelist; raw model name absent from every `audit_events` payload and `workforce_settings`.
4. **requires_approval digest/side-effect** — wrong-digest approval and changed-body approval stay `policy_requires_approval` with zero calls; exact operation approval equals the denial `operationDigest`, allows exactly one load, is consumed once (replay `approval_consumed`, no extra call); same for unload; content-free audit.
5. **Deny blocks discover before fetch/ingest** — `403 policy_denied`, `model_discover`, internal, remote destination `model_registry:huggingface` + `origin-…` region, `egress:null`; zero fetch, zero models rows, one content-free audit row.
6. **Discover remote egress chain** — quarantine → declare → local-only → exact destination allowlist → approval-required → exact egress approval → 200 with one stubbed fetch + 2 ingested rows; changed query not authorized; ledger entries show the chain; audit row + ledger content-free.
7. **Model-evolution family** — all five write kinds denied with zero state change; after revoke the full create/measure/evaluate/promote/rollback flow succeeds; 5 deny + 9 allow rows; internal + `local:model-evolution`; content-free.

Harness: temp SQLite through all 67 migrations, temp dataDir, fixed `v7Now`, legacy local-instance owner (auth off), injected `ollamaRuntime` stub (`loadModel`/`unloadModel`/`removeModel` only count calls), stubbed `globalThis.fetch` (restored in `finally`; any non-Hugging-Face URL throws). No real network / Ollama / model.

## 4. Verification (this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-model-runtime-boundary.test.js` | **tests 7 · pass 7 · fail 0** |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **tests 22 · pass 22 · fail 0** (~11.3 s) — includes flipped S11 |
| focused 19-file set: new file + `v7-boundary-curated-knowledge`, `v7-bootstrap-policy-scope`, `v7-boundary-sink-remote`, `v7-boundary-sink-coverage`, `v7-boundary-sink-remaining`, `v7-boundary-d1-fix`, `v7-execution-boundary-facade`, `v7-p003-policy-runtime`, `v7-p011-egress-runtime`, `v7-p004-spending-runtime`, `v7-p004-single-authority`, `v7-nightshift-execution`, `v7-mobile-commands`, `v7-runtime-enforcement`, `v64-exec-isolation`, `v7-p002-mission-extraction`, `v5-model-evolution-api`, `v65-models-marketplace` | **tests 150 · pass 150 · fail 0** (~11.6 s; re-run after the final test edit) |
| `TMPDIR=<fresh empty dir> npm test` (repo root, all workspaces) | **exit 1 — 27 workspace summaries: 3733 tests / 3671 pass / 3 fail / 59 skipped.** All 7 new tests and the flipped S11 pass in this run. The 3 failures are unrelated heavy-timeout/load tests (details below); each passes standalone: `v65-playwright-live.test.js` 4/4, `v7-p001-integration.test.js` 4/4, `v7-p001-real-evidence.test.js` 5/5. No failure in any file this round touched. |
| `npm run secret-scan` | **passed — 1645 tracked text files, 0 findings (current tree only)**, exit 0 |
| `node --check apps/local-runtime/src/app.js` + both test files | syntax OK |
| app.js line budget | **16,276 → 16,274** (< 16,277 gate; `v7-p002-mission-extraction` passes in focused set) |
| `v7SinkGate(` call sites | **64 → 72** (grep; +8) |

> **Full-suite failure detail (not attributed to this change):** the full run failed exactly three pre-existing heavy tests — `playwright live: default npm-installed runtime runs the real HTTP probe …` (33.3 s, Playwright action timeout at 30 s), `V7.1 P0-05: two individually green lifecycle candidates …` (43.4 s, "the existing prompt scheduler did not become idle"), and `V7.1 P0-01 real evidence: seeded failing test …` (25.6 s, same scheduler-idle assertion). Standalone reruns of their files (fresh `TMPDIR`, one at a time) passed 4/4, 4/4 and 5/5 respectively. The full suite rewrote the pre-existing unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` and is not part of this change. The suite is **not** reported as all-green.

## 5. Limits / honest remaining inventory

- **Facade is the only switch.** All new gates are inside `if (v7BoundaryFacadeOn)`. With the facade OFF everything is byte-for-byte the old behaviour (deliberately, including the ungated discover fetch/ingest). `SHALL_V7_EGRESS_ENFORCEMENT=1` alone does not intercept the direct `searchHuggingFace` fetch — the shared sink gate is the integration point, as with the other w355 model gates. The default remains OFF.
- **Discovery classification is fixed `internal`.** The query is arbitrary user text and is not run through the content classifier; it is hashed in details/audit but is sent as the official `search=` parameter to `huggingface.co` only after `internal` classification + exact destination allowlist + exact egress approval. If a user types a secret into the search box it would be sent as an internal-classified query (the approval/allowlist does not classify content). Recorded as a residual risk, not auto-classified.
- **Discovery allow-row vs fetch failure.** The gate/allow decision (and audit/ledger row) is written before the fetch; a later fetch failure still returns 502 but the allow audit row remains (same order as other gates: approval/allow happens before the gated effect). No retry semantics were added.
- **w365 caveats still apply:** a policy `requires_approval` approval is consumed at the policy side-effect phase and may need re-issuing when the subsequent egress chain advances (documented in w365 S8); egress approvals remain non-consume-once (existing pure egress semantics). No such interaction is introduced here; the discover egress chain uses default policy allow (no policy approval), the load/unload approval tests are local-only.
- **Model-evolution gates are local config writes.** They use the same default first-project scope resolution as the other instance-level gates (a project must exist; no project → gate denies `project_missing`). They are not backed by new remote egress; reads (`GET /api/v1/model-evolution/*`) remain ungated. `model_evolution_evaluate` is now `async`; response behaviour is unchanged when the gate is off.
- **Remaining unwrapped high-risk siblings (not fixed here; honest inventory):**
  - `POST /api/v1/v7/routing/inventory` / `inventory/:id` / `:id/state`, `PUT /api/v1/v7/routing/runtime`, `POST /api/v1/v7/routing/outcomes`, `PUT /api/v1/v7/routing/policy`, `POST /api/v1/v7/routing/decide`, checkpoints/handoff, and the `/api/v1/v7/team/*` plan/workspace/handoff writes — model-routing policy/inventory state remains ungated (read/inspect only this round).
  - The opt-in hardware idle-unload path (`SHALL_V7_HARDWARE_UNLOAD=1`, default OFF) calls `ollamaRuntime.unloadModel` through `modelReleaseAdapter` on a background tick, not through the owner HTTP sink; it is not wrapped by the boundary gate (its flag is independent). Treat as remaining inventory.
  - `GET /api/v1/settings/models` still performs its idempotent installed-model auto-detect/upsert (w355 documented read-path exclusion, unchanged); GETs generally remain ungated.
  - The broader w365/w346/w339 inventories remain: remote-control events/snapshot/sweep, device heartbeat, compute node register/lease, workspace/project misc, app-update, auth/session/device writes, prompt/queue/scheduler siblings, v7 governance/runtime admin, and the broad data/workflow domains. **P0-03/P0-11 is NOT complete**; this slice fixes the w365 S11 family and the two named inventory siblings only.
- **Only 8 new gate sites** were added; no broad AST proof of route coverage. Counts are grep-based. FIXTURE_TESTED only — no production / real-owner / real-Ollama verification.

## 6. Next integration steps (Lead)

1. Review/merge; only `app.js` is shared and all new gates are inline on existing lines (line count down 2). New test + flipped S11 are the only test changes.
2. Re-run focused + w365 22 + full suite + secret scan; keep `SHALL_V7_BOUNDARY_FACADE` default OFF.
3. Follow-ups: gate the routing/team policy writes and the independent opt-in hardware unload path if P0-03/P0-11 coverage is extended; revisit discovery content auto-classification; no claim that P0-03/P0-11 is complete.
