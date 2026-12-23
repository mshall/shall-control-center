# V7.1 P0-11 — SW-481/P0-11/R05 independent validation of the plugin-action boundary wiring (w473)

> **Status:** **VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · REAL_RUNTIME (loopback owner) · PASS** — at base `8a28ccaf`, w473's `POST /api/v1/plugins/:id/action` wiring holds. **9/9 new tests pass**, **51/51 focused tests pass**, all 9 new tests also pass inside the root `npm test` run. **0 new findings. No source edited.**
> **Task:** SW-481 / P0-11 / R05 · **Branch:** `swarm/v7-p011-plugin-action-boundary-wiring-validation`
> **Base:** `8a28ccafeeb9ac7cffd9c89f9f5be6601e26aeef` (merge of SW-473 `a898508c` onto V7.1)
> **Worktree:** `.worktrees/worker-481-plugin-action-audit` · **Worker:** `w481-plugin-action-audit`
> **Timeline tree:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · darwin arm64
> **Labels:** VALIDATION_ONLY · INDEPENDENT_FIXTURE_TESTED · REAL_RUNTIME_LOOPBACK · SYNTHETIC_ADAPTERS · READ_ONLY · NO_SOURCE_EDIT

**Headline:** independently exercising the real `createApp` + owner loopback server + real `fetch` confirms the
flag-aware wiring end to end: flag OFF preserves the legacy local read path; flag ON classifies and gates the exact
invocation once (one boundary audit row), blocks unknown docker before gate/invoke/audit, allows local read and
host-metadata `local_mutation` once, turns `requires_approval` into one exact approval → one invoke → replay
`approval_consumed`, and denies a remote action at the gate (`classification_remote_prohibited`) with zero egress
ledger entries and zero invokes. The exact `runV7PluginActionWiring` function with injected fakes proves
gate ONCE → `attemptRemote` ONCE → invoke ONCE for the remote-allow path and gate ONCE → egress ONCE → zero invoke
for the deny/throw paths. No raw params or synthetic token appeared in any response, audit payload or DB text
scanned. `app.js` remains at **16,276 lines** with the old route-local gate block gone.

## 1. Scope — three NEW files only, zero source edits

| File | What it is |
|---|---|
| `apps/local-runtime/test/v7-p011-plugin-action-boundary-wiring-validation.test.js` | **NEW** — 9 independent `node:test` cases (950 lines): 7 real-runtime loopback cases, 2 exact-helper fake-dependency cases. |
| `docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring-validation.md` | **NEW** — this record. |
| `reports/evidence/v7-p011-plugin-action-boundary-wiring-validation-2026-12-23.json` | **NEW** — machine-readable evidence: hashes, observations, verification counts, findings, limits. |

**No source or existing-test edit.** `git diff HEAD --stat` of tracked files is empty; the one scoped commit adds
only the three new files in this table. The full suite rewrote
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a known side effect (timestamps/plan digest); it was
restored from `HEAD` before staging and is not part of the commit.

Read-only reviewed: `apps/local-runtime/src/v7PluginActionWiring.js` (full, 53 lines),
`apps/local-runtime/src/pluginActionBoundary.js` (full, 566 lines),
`packages/shall-product/src/pluginEgressClassification.js` (profiles, metadata validation, redaction, main
classification, operation identity), `apps/local-runtime/src/app.js` (plugin action route at lines 11895-11964,
`v7SinkGate`/`v7BoundarySinks` at lines 6861-6889, createApp option at line 687),
`apps/local-runtime/src/boundarySinks.js` (`gate()` + one `appendAudit` call per decision), the full w473 suite
`apps/local-runtime/test/v7-p011-plugin-action-boundary-wired.test.js` (744 lines, 10 cases) and w473 handoff
`docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring.md` (227 lines).

## 2. Wiring under validation (base `8a28ccaf`, w473 commit `a898508c`)

- `app.js:11895` registers the single `POST /api/v1/plugins/:id/action` handler. Existing catalog / install /
  enabled / adapter / read-only-action validation is unchanged; the post-gate body is the
  `invokeExistingAction` closure (`app.js:11918`) and the route ends with the one
  `runV7PluginActionWiring({ enabled: v7BoundaryFacadeOn, ..., hostMetadata: pluginActionHostMetadata, ...,
  invoke: invokeExistingAction })` call (`app.js:11963`).
- `v7PluginActionWiring.js`: `enabled !== true` returns `invoke()` immediately (no metadata lookup, no
  classification, no gate/egress/audit). When enabled it calls `executePluginActionBoundary` with
  `authorize: (gateInput) => v7SinkGate(c, gateInput)`,
  `attemptRemote: (args, sink) => v7Boundary.attemptRemote(args, sink)`, metadata only from the host supplier
  `hostMetadata(pluginId, actionId)`, and returns `v7SinkBlocked(c, outcome.denial)` on any non-allow outcome or
  `outcome.result` on allow.
- The classifier's `operationId` is the gate `operationKey`; gate details are content-free (ids, booleans,
  digests/origin) and the existing `confidential` policy content view is preserved.
- Source hashes at validation: `app.js` `79d72318…`, `v7PluginActionWiring.js` `fba9a980…`,
  `pluginActionBoundary.js` `dd2403c5…`, `pluginEgressClassification.js` `8dc9fd60…`,
  w473 test `770fc80b…`, w473 doc `91f8565d…`.

## 3. Method — real runtime plus exact-helper fakes

| Area | How |
|---|---|
| Runtime | Real `createApp` per case: temp SQLite **file** through all **67** migrations, temp `dataDir`, fixed `v7Now` clock at `2026-12-23T00:00:00Z`, `autoStartScheduler: false`, loopback owner `@hono/node-server` on `127.0.0.1:<ephemeral>`, real `fetch`/JSON. All 13 `SHALL_*` V7/plugin env keys cleared and restored per case; flag passed explicitly as `v7BoundaryFacade: true|false`. |
| Adapters | Synthetic in-process stubs replace only the `execute` of the real catalog adapters for **git / docker / playwright** (no real binary, browser, plugin, provider, external network target or owner data). Each stub records the invoke call and snapshots the DB audit/egress state **inside the effect**, after the gate returned and before the effect returns. |
| Host metadata | `createApp({ pluginActionHostMetadata })` supplier recorded its `(pluginId, actionId)` lookups. Mutable host state: `undefined` (control), validated `{effect:'local_mutation', network:'none'}`, invalid extra-field metadata, and `{effect:'read_only', network:'none'}` for the remote no-downgrade case. Request bodies also carried a spoofed `metadata` field in the no-raise control. |
| Gate-call accounting | No test-only gate hook is exposed by `createApp`; `boundarySinks.gate()` appends exactly one `v7.boundary.sink` audit row for every decision (allow or deny) and `v7SinkBlocked` writes none. Therefore the count of `payload.kind === 'plugin_action'` audit rows per request is the gate-call count. The at-invoke snapshot proves the audit row was written **before** the adapter ran. |
| Leak detection | Runtime-built synthetic marker `w481_SYNTHETIC_leak_needle_a1b2` (never a literal secret). For local/approval actions it rides inside the adapter-schema-allowed `repoPath`; for docker it is a `token` param; for remote it is the `token` URL query. Scanned: response text, parsed body, all `plugin_action` audit payloads, all `audit_events.payload_json` + `workforce_settings.value_json` DB text, gate inputs, egress args, denial objects. Also checked raw param keys/origin URL are not echoed. |
| Helper-level fakes | The exact exported `runV7PluginActionWiring` is called with injected `v7SinkGate`, `v7Boundary.attemptRemote`, `v7SinkBlocked`, `invoke` and `hostMetadata`; order is recorded by pushes. Remote allow uses a synthetic external URL. Covers egress deny (`deny_approval_required`), egress throw, gate `requires_approval`, and flag-OFF pass-through. |

The real-runtime remote-allow path is intentionally unreachable: the route keeps its existing `confidential`
content classification, which the pure execution policy prohibits for remote destinations. The real-runtime
remote test proves classification → exact remote destination → gate denial (`classification_remote_prohibited`)
→ zero egress ledger entries → zero invokes; the helper fakes cover the allow order and deny/throw behavior.

## 4. Required checks → evidence

| # | Required check | Result / evidence |
|---|---|---|
| 1 | **FLAG OFF** legacy route unchanged for allowed local read | **PASS** — test 2: `runtime.v7Boundary === null`; `git.status` 200/ok; adapter called once with the exact params; legacy `{ok,result}` response has no `executionBoundary`; host metadata supplier looked up **0** times; 0 `plugin_action` audit rows; 0 egress ledger entries; policy/spending/egress state rows absent. |
| 2 | **FLAG ON unknown docker** denied before gate/invoke/audit | **PASS** — test 3: `docker.engine.info` → 403 `plugin_action_boundary/egress_unknown`, `executionBoundary` kind `plugin_action`, `allowed:false`, `operationId`/`operationDigest` equal classifier; **0** adapter calls, **0** `plugin_action` audit rows (before gate), **0** egress ledger entries, host metadata consulted once; only the shared `{error,code,executionBoundary}` body shape (no `pluginEgress`/`redactedParams`/`gate`/`denial`/`invoked`/`result`); raw token not echoed. |
| 3 | **local read allowed once** | **PASS** — test 4: 200/ok with legacy `{ok,result}`; exactly one adapter call with exact params; at-invoke snapshot saw exactly **1** allowed `plugin_action` audit row already present and 0 egress entries; after: exactly **1** audit row, allowed/allow, classification `confidential`, destination `local:plugin`, `egress:null`, `operationKeySha256 = sha256(classifier.operationId)`, exact `prompt-run:sink_plugin_action_<24hex>` and exact `detailsSha256`, 0 egress ledger entries. |
| 4 | **host metadata `local_mutation` allowed** | **PASS** — test 5: control read is `read_only`; with host `{pluginId:'git',actionId:'status',effect:'local_mutation',network:'none'}` → 200/ok, second adapter call once, audit `operationKeySha256` = sha256 of the **local_mutation** classifier operationId, `detailsSha256` = descriptor with `effect:'local_mutation'` + `requiresPolicySideEffect:true`, egress null, 0 egress entries. Request-body metadata and its `metadata` keys do **not** change the read-only classification; invalid host metadata (unknown field) is quarantined 403 with 0 new audit rows and 0 new invokes. |
| 5 | **approval `requires_approval` gate once → approval → invoke exactly once / replay consumed** | **PASS** — test 6: first request 403 `policy_requires_approval`, `decision:'requires_approval'`, kind `plugin_action`, confidential, `local:plugin`, **0** invokes, exactly **1** plugin_action audit row (deny), 0 egress. Exact approval from `executionBoundary.operation` (201, same operationDigest) → same request 200/ok, exactly **1** invoke, exactly **2** gate audit rows total (at-invoke saw both), last allowed/allow. Replay → 403 `approval_consumed`, decision `deny`, invokes stay **1**, exactly **3** audit rows total, 0 egress entries, leak-free responses/DB. |
| 6 | **remote action denied before egress/invoke** (`classification_remote_prohibited`) | **PASS** — test 7: Playwright external URL with host metadata claiming `read_only/none` (cannot lower) → classifier `remote`/`network`, origin `https://remote.w481.invalid`; response 403 `classification_remote_prohibited`, `executionBoundary` allowed false, decision deny, classification `confidential`, remote destination id equals `plugin_action:playwright:origin-…`; **0** invokes, **0** egress ledger entries, exactly **1** audit row with `egress:null`, `code:classification_remote_prohibited`, `operationKeySha256 = sha256(classifier.operationId)`, exact `detailsSha256`, remote destination. Identical retry yields the same boundary `operationId`, still 0 invokes/egress, 2 audit rows total. Synthetic token, origin URL and query never appear in responses/audits/DB text. |
| 7 | **helper-level injected fake egress allow/deny order** (exact `runV7PluginActionWiring`) | **PASS** — test 8 (allow): recorded order exactly `['gate','egress','invoke']`, gate 1, attemptRemote 1, invoke 1, no block call; gate input has `remote:false`, `operationKey = classifier.operationId`, exact destination/channel/source fields/effect/`requiresPolicySideEffect`, exact `details`; egress args bind the gate `operationId`, exact redacted `classification.egress.content`, destination, channel `tool_call`, source fields, no-op sink returns null. Test 9 (deny/throw): order `['gate','egress']`, gate 1, egress 1, invoke **0**, `v7SinkBlocked(c, denial)` called once, `deny_approval_required` carries the egress summary, throw becomes `plugin_action_boundary/egress_failed` with `egress:null`, thrown message not serialized; gate `requires_approval` preserves decision/code with egress 0/invoke 0; flag OFF is pure pass-through (gate 0, egress 0, metadata 0, invoke 1, no block). |
| 8 | **app.js line gate / static wiring** | **PASS** — test 1: `app.js` **16,276 lines** (< 16,277), one route registration, one wiring call site and the exact call line, helper import present, `executePluginActionBoundary`/`pluginActionBoundary` absent from `app.js`, old `operationKey: \`plugin-action:${id}:${actionId}\`` gate absent, invoke closure present, `pluginActionHostMetadata` option present, route reads only `const { actionId, params } = parsed.body` with no `body.metadata`; helper OFF guard precedes `executePluginActionBoundary`, exact authorize/attemptRemote/metadata-supplier tokens, no `remote:true`, denial via `v7SinkBlocked(c, outcome.denial)`, `return outcome.result`, no `params.metadata`. Also confirms w473's suite has the documented 10 `test()` cases and its doc's 16,276 line claim. |
| 9 | **no raw params/token leaks** | **PASS** — runtime-built marker, `repoPath`/token/origin scanned in every relevant response, audit payload and DB text across tests 2-7; gate inputs, egress args and denials checked in tests 8-9. No response contains the raw param key `repoPath` or the origin URL. |

## 5. Negative controls (all asserted)

- **Request-body metadata ignored:** `{metadata:{effect:'local_mutation',...}}` in the body leaves the gate details at
  the read-only control hash; host metadata is the only source.
- **Invalid host metadata fails closed:** an unknown metadata field yields 403 `egress_unknown`, no new
  `plugin_action` audit row, no adapter call.
- **Host metadata cannot lower a remote classification:** `{effect:'read_only', network:'none'}` on a Playwright
  external URL still classifies remote and is denied.
- **Unknown classification is false-closed:** 0 audit rows (gate not reached), 0 invokes, 0 egress ledger entries;
  the response has only the shared denial body, never the full helper outcome.
- **Deterministic operation identity:** the identical remote retry carries the same boundary operationId and
  operationKeySha256.
- **OFF skips all new work:** the metadata supplier is not consulted; no audit/state rows; one invoke.
- **Denied egress never invokes:** both egress deny and egress throw produce 0 invoke and a single
  `v7SinkBlocked`; the thrown message is not copied into the denial.
- **Leak detector is non-vacuous:** the marker is present in the actual request params (`repoPath`/URL query), so
  passing scans mean the value genuinely did not reach the scanned outputs.

## 6. Findings — none new

**No new finding in scope; no severity raised.** The w473 handoff claims checked above match observed behavior:
the 10-test count, the 16,276-line `app.js` budget, the removed route-local gate (no second gate), the single
`runV7PluginActionWiring` call, classifier-bound operation identity/details hashes, the `confidential` content
view with its deliberate remote prohibition, the host-owned metadata seam (cannot be set by request params),
one gate audit per decision, zero egress for local reads/mutations, and the approval → single invoke → consumed
replay lifecycle.

**Pre-existing full-suite failures are not caused by this validation** (the only working-tree change at full-suite
time was this new test file; source and existing tests equal base `8a28ccaf`):

1. `v10-r01-real-source-manifest.test.js:390` — committed evidence must be checked on the `main` branch; this is a
   worker branch (known branch-sensitive assertion).
2. `v10-r05-additional-fault-evidence.test.js:1014` — stale `app.js` fingerprint (evidence pin).
3. `v10-r05-watchdog-quota-validation.test.js:697` — stale `app.js` fingerprint (evidence pin).
4. `v7-p108-project-health-route-wired-validation.test.js:998` — W458 **F4 open** (known-open path-label finding).
5. `v7-p108-project-health-route-wired-validation.test.js:1063` — W458 **F3 open** (known-open clock finding).
6. `v7-p108-project-health-route-wired-validation.test.js:1100` — W458 **F1/F2 open** (known-open handler-boundary finding).

Items 4-6 are the documented, intentionally open W458 findings (see `v71-p108-project-health-route-audit.md` /
`v71-p108-project-health-route-wired-validation.md`), unrelated to plugin actions; items 1-3 are branch/evidence
pins that do not touch this slice. All 9 new tests passed inside the full run.

## 7. Verification results (this worktree)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/test/v7-p011-plugin-action-boundary-wiring-validation.test.js` | **syntax OK** |
| new suite `v7-p011-plugin-action-boundary-wiring-validation.test.js` | **9 tests / 9 pass / 0 fail / 0 skipped**, exit 0 (~4.5-7.6 s) |
| focused suites together: new + w473 wired + w418 boundary + w402 classifier | **51 tests / 51 pass / 0 fail / 0 skipped** (9 + 10 + 13 + 19), exit 0 |
| root `npm test` (`npm test --workspaces --if-present`) | **exit 1 — 26 workspace summaries, 4554 tests / 4475 pass / 6 fail / 73 skipped / 0 cancelled**; `@shall/local-runtime` **2431 tests / 2354 pass / 6 fail / 71 skipped**; all 9 new tests passed in this run; other 25 workspaces green; failures listed in §6 |
| staged secret scan `node scripts/secret-scan.mjs` | **passed — 1937 tracked text files, 0 findings** (exit 0), after staging the three new files |
| `git diff --check` / `git status --short` | no whitespace errors; only the three new scope files staged/committed; side-effect evidence file restored |

**No source change.** Commit is scoped to the three new files on
`swarm/v7-p011-plugin-action-boundary-wiring-validation`; final SHA is reported in the worker handoff.

## 8. Limits

- **Remote allow is helper-level only.** The real runtime retains the existing `confidential` classification,
  so the pure execution policy always denies a remote plugin action at the gate; the gate → egress → invoke
  allow order is proven on the exact `runV7PluginActionWiring` with injected fakes (tests 8-9), not through a
  real external egress.
- **Gate-call count is derived, not injected.** `createApp` exposes no gate counter; the count rests on the
  source fact that `boundarySinks.gate()` appends exactly one `v7.boundary.sink` audit row per decision (and
  `v7SinkBlocked` writes none). The at-invoke DB snapshot establishes audit-before-invoke ordering.
- **Synthetic adapters only.** No real git/docker/Playwright binary, real plugin manifest, browser, provider,
  external network target or owner data was used; metadata/host clock/seams are injected as in the existing
  boundary harnesses; all 13 V7/plugin env keys were cleared around each case.
- **Local-instance owner only.** No auth IdP was started; requests run as the legacy local-instance owner on
  loopback, matching the existing boundary-sink test harness. Non-owner/session auth was not exercised here.
- **Single-process, fixed clock, temp SQLite.** No concurrency/retry stress, migration drift beyond the 67
  migrations, or cross-process race was tested.
- **Full suite is not green at this base** for the six pre-existing failures listed in §6; none is in the plugin
  action wiring scope. Concurrent worker runs on this host can also make timing-sensitive suites flaky.
- Scope reviewed the w473 wiring, w418 helper, w402 classifier, `app.js` route and `boundarySinks.gate`; no
  independent fuzzing or policy-engine audit was attempted.

## 9. Handoff

- Independent validation result: **PASS — w473 wiring holds; 0 new findings; no source edit.**
- The scoped commit on `swarm/v7-p011-plugin-action-boundary-wiring-validation` adds exactly the three new files
  in §1. Lead/integrator may merge; no merge/rebase/push was performed by this worker.
