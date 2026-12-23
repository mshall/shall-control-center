# V7.1 P1-08 / SW-407 — Context Quality route-hint fixes (w396 F2–F5)

**Status:** FIXTURE_TESTED — **F2/F3 fixed, F4 fixed by fail-closed not-supported hint, F5 partially fixed (runId preserved; ownerId still not recorded in prompt metadata)**; **F1 (route/UI wiring) remains OPEN**.
**Task:** SW-407 / P1-08 · **Branch:** `swarm/v71-p108-context-quality-route-hints-fix`
**Base:** `e7619c42ba73175c7aca1de3ecaf75a24b65801a` · **Worktree:** `.worktrees/worker-407-context-hints`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64
**Commit:** the commit that adds this file; SHA reported in the worker completion message.

> **Evidence label:** FIXTURE_TESTED. The new/updated runtime tests boot a temp runtime + temp SQLite DB/dataDir + loopback test IdP, sign the real owner in and execute the emitted hints through the real `/api/v1/v7/context/*` HTTP routes. No browser/UI, provider/model, external network or real owner data was used. No `app.js`/route/UI change was made.

## 1. Scope and changed files

| File | Change |
|---|---|
| `apps/local-runtime/src/contextQualityAdapter.js` | **Modified** — the four hint/scope fixes (F2–F5). No HTTP request, no mutation, `autoApply:false`/`requiresOwnerAction:true` unchanged. |
| `apps/local-runtime/test/v7-p108-context-quality-hints-fix.test.js` | **NEW** — 5 independent runtime tests for F2–F5 plus an emitted-hint sweep through the real owner routes. |
| `apps/local-runtime/test/v7-p108-context-quality-runtime.test.js` | **Minimal update** — the w396 F2/F3/F4/F5 defect assertions flipped to the fixed behaviour; the other w396 tests unchanged. |
| `apps/local-runtime/test/v7-p108-context-quality-adapter.test.js` | **One-line assertion update** — the old prompt-metadata scope expectation omitted the now-preserved `runId` (F5); this assertion encoded the old lossy behaviour. No other line changed. |
| `docs/implementation/workstreams/v71-p108-context-quality-hints-fix.md` | **NEW** — this handoff. |

**Not modified:** `apps/local-runtime/src/app.js` (owned by w401), routes, UI/client, `apps/local-runtime/src/contextPrompt.js`, `packages/shall-product/src/contextQuality.js`, migrations, dependencies/lockfiles, fixtures.

## 2. Fixes

### F2 — `edit {reviewAt:null}` no longer emits a request the route rejects

- `ContextManager.edit` still rejects `reviewAt:null` (`toIso`); the raw route limitation is unchanged.
- `contextQualityCorrectionRouteHint` now omits a `reviewAt:null` patch field, records it in `unmappedFields`, adds a note ("The context edit route rejects reviewAt:null…") and keeps the field out of `body`.
- A null-only patch → `supported:false, complete:false, method:null, path:null, body:null` (no executable request).
- A mixed patch (`topic`+`reviewAt:null`+`expiresAt:null`) → `supported:true`, `body` contains only accepted fields (`{topic, expiresAt}`), `complete:false`, `unmappedFields:['reviewAt']`. Executing that body returns 200 and leaves `reviewAt` unchanged.
- Non-null `reviewAt` stays complete and executes 200.

### F3 — `set_trust low` maps honestly to the accepted persisted vocabulary

- New exported `CONTEXT_QUALITY_API_TRUST_LEVELS = ['untrusted','reviewed','trusted']` (equals `CONTEXT_TRUST_LEVELS` in `contextManager.js`) and `CONTEXT_QUALITY_API_TRUST_LEVEL_MAP`.
- `low` → `untrusted` (the lowest accepted level; a conservative downgrade). The hint carries `acceptedTrustLevels`, `mappedFields: {trustLevel:{requested:'low',sent:'untrusted'}}` and a note that this is a downgrade, not an exact equivalent.
- `untrusted`/`reviewed`/`trusted` bodies are unchanged. `complete` stays `false` with `precondition: "entry.status === 'proposed'"` because approve only transitions a proposed entry.
- A note now records that `trusted` is also rejected for external-source entries (source-dependent precondition not knowable from the descriptor).
- Real route regression: every core trust level on a proposed internal-source entry returns 200; `low` persists `trustLevel:'untrusted'`; an already-approved entry still receives the documented 409 `context/invalid-transition`.

### F4 — overridden-by-current-requirement review hint is unsupported, not cosmetic

- For a correction with `reason === 'overridden_by_current_requirement'` and `action === 'review'`, the hint now sets:
  `supported:false, complete:false, method:null, path:null, body:null`,
  `unsupportedReason: 'overridden_by_current_requirement_not_resolved_by_review'`, and a note explaining that review only stamps metadata; resolution requires changing/withdrawing the current requirement or editing/revoking/deleting/expiring the overridden memory.
- New additive hint fields: `reason`, `unsupportedReason`, `mappedFields` (defaults `null`).
- Ordinary reviews (no override reason) still map to `POST …/entries/:id/review` and succeed.
- The test shows the practical owner resolution: an explicit `delete` descriptor for the overridden memory executes 200, after which (with the same current requirement) the report has 0 contradictions and 0 corrections. No auto-apply.

### F5 — prompt-metadata scope preserves what is actually recorded

- `promptMetadataScope` now maps `metadata.promptId` (which `buildPromptContext` stores from `promptRunId`, the same `run.id` used for `promptContextScope`'s `runId`) to `scope.runId`. It also accepts explicit `metadata.runId` / `metadata.ownerId`.
- A caller-supplied `metadata.scope` is still honoured verbatim (full real `{workspaceId, projectId, ownerId, runId}` deep-equals).
- **`ownerId` is not recorded by prompt-context metadata and is never inferred** from per-entry `provenance[].owner` (that describes entry ownership, not retrieval scope). Provenance notes now state this; without `promptId` no `runId` is invented.
- This is a **partial** F5 fix: the real runtime prompt metadata now yields `{workspaceId, projectId, runId}` instead of `{workspaceId, projectId}`; closing the remaining `ownerId` gap requires persisting the derived scope snapshot in `contextPrompt.js` (`buildPromptContext`), which is outside this task's file scope.

### F1 — still open (not touched)

`apps/local-runtime/src/app.js` / `v3-client.js` were NOT edited. There is still no owner-facing context-quality HTTP route or UI; the quality adapter remains reachable only by direct module import. The w396 F1 static test still passes as-is.

## 3. Tests and evidence

Commands, from the worktree:

```bash
node --test apps/local-runtime/test/v7-p108-context-quality-hints-fix.test.js
# tests 5 · pass 5 · fail 0 · ~7.0 s

node --test apps/local-runtime/test/v7-p108-context-quality-adapter.test.js \
  apps/local-runtime/test/v7-p108-context-quality-runtime.test.js
# tests 21 · pass 21 · fail 0 (adapter 12 + w396 runtime 9) · ~13.6 s

node --test packages/shall-product/test/contextQuality.test.js \
  packages/shall-product/test/contextManager.test.js \
  apps/local-runtime/test/v7-context-prompt.test.js \
  apps/local-runtime/test/v7-p108-context-quality-adapter.test.js
# tests 57 · pass 57 · fail 0 · ~8.7 s

TMPDIR=$(mktemp -d /tmp/shall-w407-suite.XXXXXX) npm test
# see section 4 for the observed result

npm run secret-scan
# see section 4 for the observed result
```

### New test coverage (`v7-p108-context-quality-hints-fix.test.js`)

| Test | What it proves against the real runtime routes |
|---|---|
| F2 fixed | Null-only `reviewAt` hint has `supported:false` and no method/path/body; raw `{reviewAt:null}` is still 400; mixed patch sends only `{topic, expiresAt}` and returns 200 with `reviewAt` untouched; valid `reviewAt` hint complete → 200. |
| F3 fixed | Adapter trust vocabulary equals persisted `CONTEXT_TRUST_LEVELS`; all four core trust levels emit an accepted `trustLevel`; `low`→`untrusted` with mapping + downgrade note; each proposed-entry approve returns 200 with expected persisted trust; already-approved → 409 documented precondition. |
| F4 fixed | Real prompt + requirement route → contradiction; review hint is unsupported with explanation and no method/path/body; state row unchanged by assessment; ordinary review still 200; explicit owner delete of the overridden memory → 200, then 0 contradictions and 0 corrections. |
| F5 fixed (partial) | Real `loadPromptContext`/`buildPromptContext` metadata has `promptId = runId` but no `ownerId`/`runId`/`scope`; adapter reports `{workspaceId, projectId, runId}`, never invents `ownerId`, honours explicit `metadata.scope` completely, accepts an explicitly attached `ownerId`, and does not invent `runId` when `promptId` is absent. |
| Emitted-hint sweep | For a rich real state (overdue, missing topic, exact duplicate, revoked, expired, current-requirement override): every supported executable hint is sent to its real `POST` route and returns 200; `needsOwnerValues` hints are skipped until the owner supplies a topic (then 200); the only unsupported hint is the overridden-requirement review (unexecuted). After all supported hints the only remaining correction is that override; explicit owner delete then yields 0 contradictions / 0 corrections. |

## 4. Full suite / secret scan

```bash
npm run secret-scan
# secret scan passed: 1741 tracked text files, 0 findings (current tree only)
```

**Full suite (`npm test`, 26 workspaces) — 2 attempts, both with 1–3 unrelated
flakes under heavy host load (load average ~65 from other worktrees); no
failure was in the context-quality, context-prompt or changed files.**

| Attempt | Result | Failing tests (all unrelated, pre-existing) |
|---|---|---|
| 1 | tests 4011 · pass 3946 · fail 1 · skipped 64 | `v64-owner-migration.test.js` "identity collision…" — `fetch failed` / `ECONNRESET` (17.6 s). Rerun of the whole file in isolation: **14/14 pass**. |
| 2 | tests 4011 · pass 3944 · fail 3 · skipped 64 | same migration test (`ECONNRESET`, 15.1 s); `v7-p001-integration.test.js` P0-05 DB-restart test (`ECONNRESET`, 28.8 s); `packages/shall-product/test/godotReference.test.js` Godot external self-test "cinematic starts on first panel" (21.8 s). |

Isolated rerun of the three flaky files together:

```bash
node --test apps/local-runtime/test/v7-p001-integration.test.js \
  apps/local-runtime/test/v64-owner-migration.test.js \
  packages/shall-product/test/godotReference.test.js
# tests 21 · pass 21 · fail 0 · ~87 s
```

The context-quality suites were re-run after the final source edit:

```bash
node --test apps/local-runtime/test/v7-p108-context-quality-hints-fix.test.js \
  apps/local-runtime/test/v7-p108-context-quality-runtime.test.js \
  apps/local-runtime/test/v7-p108-context-quality-adapter.test.js
# tests 26 · pass 26 · fail 0 · ~15 s (5 new + 9 w396 + 12 adapter)
```

The full-suite log also contains the 5 new w407 tests as passing in both
attempts. No test in any context-quality file failed in either full run.

## 5. Limits / not claimed

- **F1 route/UI wiring is still absent** and was not edited (w401 owns `app.js`). Tests import `contextQualityAdapter.js` directly and call the adapter; only the emitted route hints travel over HTTP.
- **F5 ownerId gap remains.** Prompt-context metadata (`shall.promptContextInjection.v1`) does not record the retrieval scope `ownerId`; the adapter refuses to infer it. Real metadata now yields `{workspaceId, projectId, runId}`. A caller/test can pass `metadata.scope` (or `metadata.ownerId`) explicitly. Persisting the full derived scope needs a `contextPrompt.js` change (out of scope).
- **F2 route limitation remains:** `POST …/entries/:id/edit {reviewAt:null}` still returns 400 for direct callers. The adapter now avoids advertising it; clearing a review date has no supported route.
- **F3 mapping is lossy and explicit:** core `low` is sent as persisted `untrusted` (conservative downgrade) with `mappedFields` + note; no exact `low` persisted level exists. `trusted` on an external-source proposed entry remains a source-dependent precondition noted on the hint (not evaluated by the adapter).
- **F4 is fail-closed informational, not an executable resolution:** the report still emits the core `review`/`overridden_by_current_requirement` correction (core file untouched), and the adapter maps it to an unsupported hint explaining the resolution options. The owner must explicitly change the requirement or edit/revoke/delete/expire the memory; no auto-apply.
- Fixture-level temp-runtime validation only (loopback IdP, temp SQLite/dataDir, synthetic values). No browser/UI run, no live data/provider/model call.
- The adapter remains read-only: no HTTP calls, no SQL writes, no ContextManager mutators; every hint stays `autoApply:false`, `requiresOwnerAction:true`.

## 6. Handoff

- **Lead:** review `swarm/v71-p108-context-quality-route-hints-fix` (adapter + tests + docs above). F2/F3/F4 closed at the adapter-hint layer; F5 improved (runId) with the ownerId persistence gap left for a `contextPrompt.js` change; F1 route/UI wiring remains for w401.
- No merge/rebase/push or shared-file edit was performed. SHA is in the completion message.
