# V6.5 §5/6 — Local tools: per-prompt tool selection wired end-to-end

**Status:** BUILT · FIXTURE_TESTED (server/policy/scheduler/worker gate + sliced-client VM) · **not merged, not live-browser verified**
**Branch:** `swarm/v65-tool-restrictions` · **Base:** `01b6711` · **Worktree:** `.worktrees/worker-128-tool-restrictions`
**Owner:** worker `w128-tool-restrictions` (reports to lead / Integrator; never merges, pushes or edits `main`)
**Timeline:** tree `tree-4f4d64d567ae884a` · tasks `v65-tool-restrictions`
**As of:** 2026-12-22 (Asia/Dubai)

> **Headline:** the composer Tools picker is no longer client-side only. An untouched picker sends nothing (legacy prompts are byte-for-byte unchanged); an explicit include/exclude choice is sent as a validated `toolSelection` (`allowedTools` + workspace/project/agent `restrictions`), persisted in `prompt_runs.metadata_json` (no schema migration), exposed per prompt through the prompt list/detail/conversation-messages APIs, passed by `DurablePromptScheduler` into the worker execution context, and re-checked at claim time — a plugin disabled after enqueue (or workspace/project/agent scope drift) puts the prompt in **`blocked`** before any work item, model call or shell side effect. Out-of-list tool attempts are denied by the pure policy gate (`evaluateToolAccess` / `assertToolAllowed`); the honest boundary is that **no worker code currently invokes plugin adapter tools**, so the gate is wired into the worker context and proven by tests, not exercised by a live plugin-tool call.

## 1. Scope files (only these changed)

| File | Change |
| --- | --- |
| `packages/shall-execute/src/toolPolicy.js` | **New** pure module: request/metadata normalization, registry + scope validation, JSON-serializable worker tool policy, `evaluateToolAccess`, `assertToolAllowed`, `ToolPolicyError`, registry-safe summaries. 0 imports / no I/O. |
| `packages/shall-execute/src/index.js` | Re-exports the new module (`export * from './toolPolicy.js'`). |
| `packages/shall-execute/src/scheduler.js` | `#launch` parses `prompt_runs.metadata_json` through `toolPolicyFromMetadata` and passes `toolPolicy`, `allowedTools`, `toolRestrictions`, `toolSelectionEnforced` into the worker execution context (legacy = `allowedTools: null`). |
| `apps/local-runtime/src/app.js` | Prompt create route: parse + validate `toolSelection` against the **same enabled plugin tool registry** the picker reads, against the prompt's scope; persist in `metadata_json`; expose `toolSelection` on create/list/detail/messages; idempotency conflict check; fork copies the selection; claim-time revalidation + `blocked` result before any work; one shared `pluginEnabledToolRegistry()`. |
| `apps/local-runtime/src/v3-client.js` | `sendPrompt` sends `toolSelection` only when the picker has an explicit include/exclude choice; clears the picker only after the prompt POST succeeds (or the offline outbox durably queues the same payload); queue row badge + detail "Tools sent with this prompt"; prompt detail modal shows the sent selection. |
| `apps/local-runtime/src/v3-style.css` | Small theme-token styles for `.queue-row-tools`, `.queue-tools-list`, `.queue-tools-restrictions`, `.queue-tools-sent`, `.prompt-detail-tools`. |
| `apps/local-runtime/test/v65-tool-restrictions.test.js` | **New** — 8 `node:test` cases: pure policy, route validation/persistence/exposure, queue → scheduler → worker context, claim-time plugin-disabled block, claim-time scope-drift block, UI payload/queue-render/clear-on-send (real client functions in a VM slice), plus two w129 follow-up regressions (below). |
| `docs/implementation/workstreams/v65-tool-restrictions.md` | This handoff. |

### 1.1 Two w129 follow-up regressions carried in this branch (same owned files)

| Bug | Fix | Regression evidence |
| --- | --- | --- |
| After sign-out/lock, `resetWorkspaceMemory()` left the hidden `#v3-tools-picker` host holding the previous project's name in its `aria-live` restriction summary. | `resetWorkspaceMemory()` now empties and hides `#v3-tools-picker` and drops the cached `toolsPickerModel` alongside the other workspace surfaces; the next authorized render rebuilds it from the current scope. Picker choice state is not cleared by this reset. | test 7: static assertion + VM slice of the real reset function asserts the host `innerHTML` is emptied, stays `hidden`, and the cached model is `null`. |
| `/api/v1/auth/google/start` only forwarded `prompt=select_account` for `intent:'reauth'`, so `switch_account` (client already sends `prompt:'select_account'`) could silently reuse the old Google account. | Server now forwards `prompt:'select_account'` for `intent:'switch_account'` and `intent:'add_account'` (both are explicit account-choice intents); re-auth unchanged; plain sign-in URL unchanged; `owner_link` is untouched. | test 8: configured app + real start route: `switch_account` and `add_account` URLs carry `prompt=select_account`; `switch_account` is not marked `intent:'reauth'`; plain sign-in has no `prompt`; re-auth still has `intent:'reauth'` + prompt. |

No changes to `pluginDiscover.js`, `v3-shell.js`, database migrations, package manifests/lockfiles, other workstream docs, or `main`. No new dependencies. (A worktree-local `node_modules` copy was created only so workspace imports resolve to this worktree's `packages/*`; it is git-ignored and not committed.)

## 2. Contract

### 2.1 Prompt creation body (optional; absent = legacy)

```jsonc
POST /api/v1/prompts
{
  "projectId": "p_…",
  "promptText": "…",
  "toolSelection": {
    "allowedTools": ["git.status", "git.diff"],          // exact enabled plugin tool names
    "restrictions": {                                     // optional slots; id+label normalized
      "workspace": {"id": "w_…", "label": "Workspace name"},
      "project":   {"id": "p_…", "label": "Project name"},
      "agent":     {"id": "reviewer", "label": "Reviewer"} // agent = requested workforce role slug
    }
  }
}
```

Flat convenience shape is also accepted: top-level `allowedTools` (+ `toolRestrictions`). Both normalize to the same canonical selection.

- `toolSelection` absent or `null` → **legacy** prompt; no field is written; existing behaviour is unchanged.
- `allowedTools: []` → **explicit deny-all** selection (stored, enforced; different from absent).
- Names must match `^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$`, ≤160 chars, ≤64 entries, de-duplicated. Arbitrary commands (`run_command`, `bash`, `shell.exec`, shell strings) are rejected — membership in the enabled plugin tool registry is the actual gate.
- `restrictions` are optional. A slot, if present, must match the prompt's own DB-derived workspace/project and its requested role (`requestedRole` is the `#v3-agent-select` slug). Cross-workspace, cross-project and cross-agent selections are refused.

### 2.2 Errors (route)

| HTTP | `code` | Meaning |
| --- | --- | --- |
| 400 | `tools/invalid-selection` | malformed shape/name, >64 tools, restrictions without an allow-list |
| 403 | `tools/not-enabled` | `allowedTools` contains a tool not in the currently enabled plugin tool registry (disabled/unknown/cross-plugin; includes shell names with a valid `x.y` shape) |
| 403 | `tools/restriction-mismatch` (+ `field: workspace\|project\|agent`) | selection is restricted to another workspace/project/agent than the prompt target |
| 409 | `tools/idempotency-conflict` | same `commandId` replayed with a different (or missing) tool selection. Same selection (order-insensitive) replays idempotently. |

A refused selection writes no prompt row.

### 2.3 Persistence + exposure (no migration)

Validated selection is stored as `metadata_json.toolSelection`:

```json
{"version":1,"mode":"allow-list","allowedTools":["git.status"],"restrictions":{"workspace":{"id":"w_…","label":"…"},"project":{"id":"p_…","label":"…"},"agent":null}}
```

It sits next to the existing `commandId`; ordinary body metadata behaviour is preserved, but an unvalidated `body.metadata.toolSelection` is always stripped. A parallel fork (`send-now` fork) copies the source `toolSelection` instead of widening to legacy.

Additive API field `toolSelection` on: `POST /api/v1/prompts` response (201 + idempotent 200), `GET /api/v1/prompts` runs, `GET /api/v1/prompts/:id`, `GET /api/v1/conversations/:id/messages` messages. Value is the canonical selection, `null` for legacy, or `{invalid:true, allowedTools:[], restrictions:null}` for present-but-malformed metadata (the claim blocks it).

### 2.4 Scheduler → worker execution context

`DurablePromptScheduler` parses the persisted metadata when launching a claimed run and passes to `worker(run, ctx)`:

```js
ctx.toolPolicy = {
  version: 1, enforced: true|false, valid: true|false,
  mode: 'allow-list' | 'unrestricted' | 'invalid',
  allowedTools: ['git.status', …] | null,          // null = legacy, [] = explicit deny-all
  restrictions: { workspace, project, agent },
};
ctx.allowedTools = ctx.toolPolicy.allowedTools;
ctx.toolRestrictions = ctx.toolPolicy.restrictions;
ctx.toolSelectionEnforced = ctx.toolPolicy.enforced;
```

Legacy run → `allowedTools: null`, `toolPolicy.enforced: false`. The default `runPromptRun` also falls back to `toolPolicyFromMetadata(promptMeta(run))` if a direct worker call arrives without the scheduler policy, so bypassing the scheduler cannot turn an enforced selection into legacy.

### 2.5 Enforcement (claim time + pure gate)

`runPromptRun` re-validates the policy **at claim time** against the *current* enabled plugin tool registry, the current project workspace, the project id and `run.requested_role`:

- plugin disabled after enqueue → worker returns `{status:'blocked', code:'tools/not-enabled', error:'… (tools/not-enabled)'}`; scheduler finalizes the row `blocked`; a `Tools` step records `blocked: tools/not-enabled — …`; no work item/checkpoint/model call/shell side effect happened;
- workspace/project/agent scope drift → `blocked` with `tools/restriction-mismatch`;
- malformed persisted policy → `blocked` with `tools/invalid-selection`.

Pure single-attempt gate (for future worker/plugin-tool seams):

```js
import { evaluateToolAccess, assertToolAllowed } from '@shall/shall-execute';
const verdict = evaluateToolAccess(ctx.toolPolicy, 'git.diff', { enabledTools: liveTools });
// legacy → {allowed:true, code:'tools/unrestricted'}
// listed tool → {allowed:true, code:'tools/allowed'}
// out-of-list / deny-all → {allowed:false, code:'tools/not-allowed', error}
// missing from live registry → {allowed:false, code:'tools/not-enabled'}
// invalid/missing policy → fails closed
assertToolAllowed(ctx.toolPolicy, toolName, { enabledTools }); // throws ToolPolicyError
```

**Honest boundary (important):** no current worker code path invokes plugin adapter tools. The local coding agent's fixed built-in tool surface (`list_files`, `read_file`, `search_code`, `write_file`, `replace_text`, `run_command`, `finish`) is a separate, already permission-profile/root/allowlist-governed surface and is **not** governed by this plugin-tool selection; provider CLI dispatch has no per-tool callback either. Therefore out-of-list denial is implemented in the pure policy gate and proven by unit tests, while the live enforcement wired today is: validated at creation → persisted → passed in worker context → re-validated at claim (block on disabled plugin/scope drift). Any future plugin-tool invocation seam in a worker must call `assertToolAllowed(workerCtx.toolPolicy, toolName, { enabledTools })` **before** invoking the adapter. Do not claim a live plugin-tool call was denied until that seam exists.

## 3. UI behaviour

- **Untouched picker:** `toolsSelectionPayload()` returns `null`; `sendPrompt` omits `toolSelection` (legacy).
- **Explicit choice:** include/exclude state from `toolsPickerUi` against the current model's unfiltered `allToolNames` (a search query never narrows the sent allow-list; exclusion wins; include-empty = all discovered minus excluded). Restrictions come from the freshly built model (`workspace`/`project` from the active route, `agent` from the `#v3-agent-select` role). Sent in the prompt payload.
- **Clear only on send:** selection survives route changes (`syncToolsForRoute` never resets included/excluded; only scope restrictions re-sync). It is cleared (`tools.reset`) after `POST /api/v1/prompts` succeeds, or after the offline outbox durably stores the same payload; failed sends keep it. The cleared picker re-renders.
- **Truthful display:** queue row head gains `Tools · N` (only when a selection was sent); expanded row detail shows "Tools sent with this prompt": allowed tool chips, restriction summary (`Restricted: Workspace: … · Project: … · Agent: …`), explicit empty list, invalid marker, or "No per-prompt tool selection was sent (legacy)." The prompt detail modal (which also hosts the Goal section) shows the same block. All names/labels escaped.
- Existing tray/edit/delete/Undo/send-now/Goal behaviour untouched (queue edit keeps metadata; tombstone restore keeps it).

## 4. Evidence (this worktree, 2026-12-22)

```bash
node --check packages/shall-execute/src/toolPolicy.js
node --check packages/shall-execute/src/scheduler.js
node --check apps/local-runtime/src/app.js
node --check apps/local-runtime/src/v3-client.js

cd apps/local-runtime
node --test --test-reporter=spec test/v65-tool-restrictions.test.js
# tests 8 · pass 8 · fail 0 · skipped 0

node --test test/v64-auth-sessions.test.js test/v64-auth-runtime.test.js test/v64-auth-route-gate.test.js \
  test/v64-account-ui.test.js test/v64-auth-ui-reload.test.js test/v65-queue-goals-ui.test.js test/v65-ui-integrations.test.js
# tests 73 · pass 72 · fail 0 · skipped 1 (env-gated packaged GUI test)

node --test test/*.test.js
# tests 822 · pass 807 · fail 0 · cancelled 0 · skipped 15 · exit 0 (≈46 s)

cd ../.. && npm test          # all 26 workspaces
# 1771 tests · 1754 pass · 0 fail · 17 skipped · exit 0
# (skips include optional live Playwright / packaged-GUI / vendor-Cezar environment gates)

git diff --check   # clean
```

The new tests cover:

1. **Pure policy** — request parsing rejects strings/arrays/garbage/shell; duplicate removal; legacy `enforced:false` allows everything; explicit allow-list allows only listed tools, denies out-of-list (`tools/not-allowed`) and arbitrary shell names; explicit `[]` denies all; invalid/missing policy fails closed; registry re-check (`tools/not-enabled`); scope mismatch field codes; metadata round-trip, malformed-metadata fail-closed, order-insensitive idempotency equality.
2. **Route validation/persistence** — real `createApp` + in-memory DB + real `PluginService` install/enable of the real `git`/`sqlite` manifests; enabled tools from `GET /api/v1/plugins/adapters/status`; 201 + `metadata_json` + `GET /prompts` + `GET /prompts/:id` + conversation messages expose the exact `toolSelection`; legacy prompt has `toolSelection: null` and no metadata key; explicit empty list persisted; disabled-plugin tool / arbitrary shell / cross-workspace / cross-project / cross-agent refusals write nothing; matching agent role accepted; flat shorthand; restrictions-only refused; `body.metadata.toolSelection` smuggle stripped; idempotent same/different selection; enable plugin then valid.
3. **Queue → scheduler → worker context** — injected scheduler worker asserts legacy `allowedTools === null`, selected `allowedTools` + `toolRestrictions` + enforced `toolPolicy`, deny-all `[]`, and that the received policy denies an out-of-list tool.
4. **Claim-time plugin disable** — git enabled, prompt enqueued with `git.status`, git disabled, claim → `blocked`, error/step carry `tools/not-enabled`, zero work items/checkpoints.
5. **Claim-time scope drift** — project moved to another workspace after enqueue → `blocked` `tools/restriction-mismatch`, no work item created; scope-less selection passes the tool gate.
6. **UI** — static wiring + VM slice of the real client helpers: untouched picker → null; include/exclude payload exact; search query does not narrow; cleared via `tools.reset` + re-render; escaped queue HTML; legacy/empty/invalid text; clear placed after the successful POST and in the outbox success path; route change never resets selection.
7. **w129 reset regression** — `resetWorkspaceMemory()` empties/hides the hidden `#v3-tools-picker` host (stale project name in aria-live text) and drops the cached model, proven in a VM slice of the real function.
8. **w129 Google account-choice regression** — configured `/api/v1/auth/google/start`: `switch_account`/`add_account` forward `prompt=select_account`; plain sign-in unchanged; re-auth still marked `reauth` with the prompt.

## 5. Remaining work / limits (honest)

1. **No live plugin-tool execution seam exists.** The worker never calls plugin adapter tools today. The policy gate is ready and tested; the wired live effect is creation-time validation + persistence + worker-context propagation + claim-time block on disabled plugin/scope drift. A future plugin-tool invocation path must call `assertToolAllowed(workerCtx.toolPolicy, …)` before invoking; that call site does not exist yet.
2. **Coding-agent built-ins are not restricted by this selection.** `list_files`/`read_file`/`search_code`/`write_file`/`replace_text`/`run_command`/`finish` remain governed by the existing permission profile, root confinement, command allowlist and tool-call limits. The Tools picker lists only plugin adapter tools.
3. **Only enabled LOCAL catalog plugin tools can be selected.** `GET /api/v1/plugins/adapters/status` discovers tools from the 7 local adapters enabled in `PluginService`; enabled SaaS catalog entries do not expose tools through that route (unchanged contract), so selection validation also refuses them. No new SaaS invocation path was added.
4. **No real-browser/E2E run.** UI evidence is static assertions plus a VM execution of the sliced real client helpers with a DOM/fetch shim, not a Playwright/browser session; ARIA/visual checks on the new queue block were not run live.
5. **Agent restriction value is the requested role slug** (what `#v3-agent-select` sets and `sendPrompt` already sends as `requestedRole`). A selection with an `agent` restriction is refused when `requestedRole` differs/is absent. `ctx.agentId` (body.agentId) is not used for this check.
6. **Selection is not persisted across reload** (the picker state remains in-memory, as before). Once sent, however, the selection is persisted on the prompt row and shown truthfully.
7. **Edit/duplicate fallbacks:** in-place queue edits keep the row's selection metadata. The "Create queued duplicate"/"follow-up" fallback in the queue editor intentionally creates a fresh prompt without a selection (legacy). A send-now parallel fork copies the source selection.
8. **No merge/push.** Swarm branch only; lead integration required.
