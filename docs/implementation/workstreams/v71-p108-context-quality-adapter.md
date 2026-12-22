# V7.1 P1-08 — persisted ContextManager → Context Quality adapter

**Status:** **BUILT · FIXTURE_TESTED** — read-only adapter and tests only. No `app.js`/HTTP/UI/schema/persistence change, no ContextManager mutation, no approval, no auto-apply, no automatic deletion. The adapter is not imported anywhere yet.
**Branch:** `swarm/v71-p108-context-quality-adapter` · **Base:** `27d6fe1` · **Worktree:** `.worktrees/worker-328-context-quality-adapter`
**Task ID:** SW-328/P1-08 · **Timeline:** tree-5b69afa374319480
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/workstreams/v71-context-quality.md`; `docs/implementation/workstreams/v71-p108-lifecycle-replay-adapter.md`; `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-08; `packages/shall-product/src/contextQuality.js`; `packages/shall-product/src/contextManager.js`; `apps/local-runtime/src/v7ContextBackup.js`; `apps/local-runtime/src/contextPrompt.js`; context routes in `apps/local-runtime/src/app.js`.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/contextQualityAdapter.js` | NEW — pure mapper from the real persisted ContextManager document/state + current requirements + retrieval metadata + coverage into `assessContextQuality`; frozen adapter bundle with provenance; pure owner-correction → existing context API route hints; optional strictly read-only SQLite loader |
| `apps/local-runtime/test/v7-p108-context-quality-adapter.test.js` | NEW — 12 tests using real `createContextManager` persisted snapshots wrapped in the real `shall.v7Context.state.v1` document, a temp SQLite file (bytes unchanged) and the pure core |
| `docs/implementation/workstreams/v71-p108-context-quality-adapter.md` | NEW — this handoff |

No `app.js`, route, schema/migration, `index.js`, UI/client, scheduler, `contextManager.js`, `contextQuality.js`, `contextPrompt.js`, `v7ContextBackup.js` or package manifest was touched. The adapter is not imported anywhere else yet.

## 2. Public API

```js
import {
  CONTEXT_QUALITY_ADAPTER_SCHEMA,             // 'shall.contextQualityAdapter.v1'
  CONTEXT_QUALITY_ADAPTER_VERSION,            // 1
  CONTEXT_QUALITY_ADAPTER_PROVENANCE_SCHEMA,  // 'shall.contextQualityAdapter.provenance.v1'
  CONTEXT_QUALITY_ADAPTER_INPUT_SCHEMA,       // 'shall.contextQualityAdapter.input.v1'
  CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA,  // 'shall.contextQualityAdapter.routeHint.v1'
  CONTEXT_QUALITY_STATE_KEY,                  // 'v7.context.state.v1'      (mirrors v7ContextBackup)
  CONTEXT_QUALITY_STATE_SCHEMA,               // 'shall.v7Context.state.v1'
  CONTEXT_QUALITY_STATE_VERSION,              // 1
  CONTEXT_MANAGER_STATE_SCHEMA,               // 'shall.contextManager.state.v1'
  CONTEXT_QUALITY_PROMPT_METADATA_SCHEMA,     // 'shall.promptContextInjection.v1'
  CONTEXT_QUALITY_TOKEN_ESTIMATE_MODES,       // ['unknown', 'estimate']
  CONTEXT_QUALITY_TOKEN_ESTIMATE_METHOD,      // 'utf8_bytes_div_4_ceil'
  CONTEXT_QUALITY_HASH_MODES,                 // ['derive', 'stored-only']
  CONTEXT_QUALITY_API_BASE,                   // '/api/v1/v7/context'
  CONTEXT_QUALITY_API_EDIT_FIELDS,            // ['topic','reviewAt','reviewIntervalDays','expiresAt']
  ContextQualityAdapterError,                 // .code = 'context_quality/...'
  contextQualityContentHash,                  // (text) -> 'sha256:<64 hex>' | null
  estimateContextQualityTokens,               // (text) -> ceil(UTF-8 bytes / 4) | null
  mapContextQualityInput,                     // (stateOrDocument, inputs?) -> frozen input + provenance
  buildContextQualityBundle,                  // (stateOrDocument, inputs?, options?) -> frozen adapter bundle
  contextQualityCorrectionRouteHint,          // (correctionDescriptor) -> frozen route hint
  contextQualityCorrectionRouteHints,         // (reportOrBundle) -> frozen route-hint array
  loadPersistedContextState,                  // (dbHandle) -> frozen {document, managerState, savedAt, digest, digestVerified}
  assessContextQualityFromSqlite,             // (dbPath, inputs?, options?) -> frozen bundle (readOnly connection)
} from './apps/local-runtime/src/contextQualityAdapter.js';
```

`buildContextQualityBundle` options are the core's injected-clock/policy options only: `{ now?, clock?, reviewIntervalDays?, staleAfterDays?, lowTrustLevels? }`. **No wall clock is used**: omitting both `now` and `clock` throws the core's `contextQuality/missing-clock`, and the adapter itself contains no `Date.now()` / `new Date()`.

`inputs` accepts only `{ currentRequirements?, retrievals? | retrievalMetadata?, coverage?, tokenEstimateMode?, contentHashMode? }`; unknown keys fail closed (`context_quality/invalid_inputs`). `retrievals` and `retrievalMetadata` are aliases, not both.

### 2.1 Bundle (`shall.contextQualityAdapter.v1`)

```js
{
  schema: 'shall.contextQualityAdapter.v1', version: 1, readOnly: true, autoApply: false,
  report: { ...deeply frozen shall.contextQuality.report.v1 from assessContextQuality... },
  provenance: {
    schema: 'shall.contextQualityAdapter.provenance.v1',
    state: { schema, revision, indexGeneration, savedAt, digest, digestVerified },
    entries: {
      total, mapped,
      excluded: { deleted, revoked, proposed, excluded },
      contentHash: { stored, derived, unknown },
      tokenEstimate: { mode, stored, estimate, unknown },
      byId: [{ id, contentHashSource: 'stored'|'derived'|'unknown',
               tokenEstimateSource: 'stored'|'estimate'|'unknown', tokenEstimate: number|null }],
    },
    requirements: { total, contentHash: { stored, derived, unknown }, byId: [{ id, contentHashSource }] },
    retrievals: { total, native, promptContextMetadataAdapted },
    notes: [ ...constant honesty notes... ],
  },
  correctionRoutes: [ ...one route hint per report.corrections entry, same order... ],
}
```

The bundle deliberately does **not** contain the mapped quality input; use `mapContextQualityInput` when an intermediate is needed (it returns the input envelope plus the same provenance). The mapped input contains no title/content/excerpt/tags either — only hashes/estimates, never the text.

`mapContextQualityInput` returns `{ schema:'shall.contextQualityAdapter.input.v1', version:1, readOnly:true, autoApply:false, input:{ entries, currentRequirements, retrievals, coverage? }, provenance }`.

## 3. Mapping contract (real persisted shape → quality input)

### 3.1 State accepted

Two shapes are accepted by the pure mapper:

1. **Real persisted document** `shall.v7Context.state.v1` `{ schema, version, savedAt, digest, managerState }` where `managerState` is `shall.contextManager.state.v1`. The mapper validates schema/version, requires a 64-hex `digest`, and requires `digest === sha256(contextStableStringify(managerState))` (the exact digest `v7ContextBackup.persistContext` writes). Any mismatch throws `context_quality/state_digest_mismatch` before reading entries. `provenance.state.digestVerified === true`.
2. **Bare `managerState`** (`{ schema:'shall.contextManager.state.v1', entries:[...] }`, e.g. `manager.exportState()`). Accepted without a digest; `provenance.state.digestVerified === null` and `digest === null`.

The input object is never mutated; all output objects/arrays are deeply frozen. The SQLite loader reads `workforce_settings` key `v7.context.state.v1` via a single `SELECT value_json FROM workforce_settings WHERE key = ?`, validates the same document/digest, and returns frozen copies. `assessContextQualityFromSqlite` opens `new DatabaseSync(dbPath, { readOnly: true })` and closes it; it never writes. Tests assert the SQLite file SHA-256 is identical before/after both calls. Missing state → `context_quality/state_not_found`; invalid JSON → `state_invalid_json`; tampered digest → `state_digest_mismatch`; schema/version mismatch → `unsupported_state_schema`.

### 3.2 Entries

Persisted ContextManager entries carry `id, layer, category, title, content, topic, tags, scope, source, owner, trustLevel, status, pinned, providerDestination, createdAt, updatedAt, approvedBy, approvedAt, reviewAt, lastReviewedAt, reviewIntervalDays, expiresAt, ...`. The adapter copies only the quality metadata allowlist:

| Persisted ContextManager | Quality input | Note |
|---|---|---|
| `id` | `id` | required string |
| `status` | `status` | same vocabulary (`approved/proposed/excluded/expired/revoked/deleted`) |
| `scope` | `scope` | object copied; layer scope e.g. `{ projectId }` / `{ ownerId }` / `{ runId, projectId }` |
| `topic` | `topic` or `null` | null stays null → core `missing_topic` flag/edit suggestion |
| `trustLevel` | `trust` | `untrusted \| reviewed \| trusted`; the persisted type has no `low` value |
| `source` | `{ type, ref, ... }` | only `type/ref` (plus any stored `deleted/revoked/exists/status`); `capturedAt` is not copied |
| `pinned` | `pinned` | persisted boolean, default false |
| `updatedAt` | `updatedAt` | echoed only |
| `lastReviewedAt` | `reviewedAt` | **only when non-null; no createdAt/updatedAt substitution** |
| `reviewAt` | `reviewAt` | echoed only when non-null |
| `reviewIntervalDays` | `reviewIntervalDays` | integer from persistence |
| `expiresAt` | `expiresAt` | echoed only when non-null → core `expiredBy: 'date'` when past |
| `content` | (not copied) | only used to derive `contentHash` (and a labelled token estimate when requested) |
| `title`, `excerpt`, `tags`, `category`, `owner`, `createdAt`, `approvedBy`, `approvedAt`, `redaction`, `providerDestination`, `layer` | not copied | never enter report/provenance/route hints |

**Excluded statuses (`deleted`, `revoked`, `proposed`, `excluded`)**: the adapter copies **only `{ id, status }`** for these and never reads `content`, hashes nothing, counts no tokens, and emits no topic/scope/source metadata. The core puts them in `report.excluded[]` as `{ id, reason }` only, counts them in `summary.excludedEntries`, and never lists them in findings, contradictions, duplicates, token sums or correction payloads beyond an id. A revoked entry therefore can only produce the core's `delete` recommendation (`reason: 'revoked_entry_retained'`).

**`expired` rows remain in scope** (status expired or `expiresAt <= now` while approved): the core reports them in `expired[]`, excludes them from active tokens/findings, flags retrieval ineligibility and recommends `expire`/`delete`. `proposed`/`excluded` are likewise never treated as injectable.

**`contentHash`** (not persisted by ContextManager): the adapter derives `'sha256:' + sha256(utf8 content)` from the persisted `content` (unless a stored non-empty string `contentHash` exists, which wins). Per-entry provenance says `stored`/`derived`/`unknown`; aggregate counts are in `provenance.entries.contentHash`. `contentHashMode: 'stored-only'` disables derivation (hashes become `unknown`; exact duplicates disappear, while core topic-only near-duplicate detection still applies when multiple entries share a scope+topic). The derived digest is never reversible content; the raw text is never in the bundle. Requirement hashes use the same SHA-256 over requirement `text`, so only byte-identical text matches (no semantic equivalence).

**`tokenEstimate`** (not persisted by ContextManager either): default `tokenEstimateMode: 'unknown'` supplies no `tokenEstimate` field, so the core treats it as 0; `provenance.entries.tokenEstimate` says `{ mode:'unknown', unknown:N }` and `report.tokenImpact.totals.tokens === 0`. With `tokenEstimateMode: 'estimate'` the adapter supplies `ceil(UTF-8 bytes / 4)` (constant `CONTEXT_QUALITY_TOKEN_ESTIMATE_METHOD`) and labels every value `estimate` in per-entry provenance. A stored non-negative integer `tokenEstimate` (if a future state adds it) always wins and is labelled `stored`. These are approximations, **not provider token counts**. Adding estimate mode never changes dates, trust or findings.

**Not inferred**: `authority`/`instructionalAuthority`, `supersedes`, `contradicts` are not persisted fields in `shall.contextManager.state.v1`; the adapter does not invent them. The core therefore reports `authority: null` and cannot use explicit supersession links; contradiction detection relies on the same-topic/same-scope derived hashes and scoped current requirements. `source.capturedAt` is not a quality input. Source liveness (`deleted`/`revoked`/`missing` flags) is not persisted by ContextManager, so the adapter cannot invent `missingEvidence` from a missing `source.ref` alone.

**Date honesty**: dates are copied verbatim from `updatedAt`, `lastReviewedAt`, `reviewAt`, `expiresAt`, `reviewIntervalDays`. No `createdAt → updatedAt`, no `savedAt → review date`, no `now → reviewedAt`. If `reviewAt`/`lastReviewedAt` are null the mapper omits them; the core then applies its documented `updatedAt` review basis (or reports `unknownDates` when there is no basis). Tests prove `reviewedAt` stays `null` and `reviewBasis` is `reviewAt` for an overdue entry and `updatedAt` only after a restorable fixture removes review history.

### 3.3 Current requirements

Each item in `inputs.currentRequirements` may be a raw ContextManager requirement (`{ id, text, topic, sourceRef, authorized, authorizedBy, authorizedAt, expiresAt }`, the shape `#prepareRequirements`/`promptCurrentRequirements` use) or an already quality-shaped requirement. Mapped allowlist: `id`, `topic`, optional `scope`, `authorized` (strict `=== true`), `authorizedBy`, `authorizedAt`, `expiresAt`, `updatedAt`, `reviewedAt` (or `lastReviewedAt`), `reviewAt`, `status`, `supersedes`, `contradicts`, and `source` (from `sourceRef` when present, else `source`). `text` is **never copied**; it is only hashed (`contentHash`, source labelled `stored`/`derived`/`unknown` in `provenance.requirements`).

- `authorized` is metadata supplied by the caller — the adapter authenticates nothing and does not read the actor store. Feed it records produced by the existing authorized path (for example `promptCurrentRequirements(db, { authorized: true, ... })`) rather than a request body.
- Requirements are global unless the item itself carries `scope`. A scoped requirement overrides memory only in its own scope; a global requirement applies wherever its topic occurs (core rule). Tests cover global override, p1-scoped override, p2-scoped non-conflict, identical-text non-conflict, and `authorized:false` → `ignoredRequirements: [{ id, reason: 'not_authorized' }]`.
- A current requirement on a topic with a differing derived `contentHash` produces the core's `current_requirement_overrides_memory` contradiction with `winnerType:'current_requirement'`, `resolution:'current_requirement_wins'`, the requirement as winner, and an `overridden_by_current_requirement` review recommendation. Current requirements always outrank pinned/trusted/stale memory.

### 3.4 Retrieval metadata

`retrievals`/`retrievalMetadata` accepts two record kinds (unknown keys are not copied):

1. **Native quality retrieval**: `{ id?, at?, scope, entryIds, tokenCounts?|tokens?, scopes? }` — allowlisted and deep-cloned for the core. Only genuinely supplied token counts are passed; none are invented. Per-entry `tokenCounts` for excluded ids are accepted by the core but never counted: tests pass `ctx-revoked: 999` and assert only the eligible ref's 10 tokens are summed, `ignored: [{id:'ctx-revoked',reason:'revoked'}, …]`, `ineligibleEntryIds`, `rebuildIndexRecommended: true`, and a `rebuild_index` correction → `POST /api/v1/v7/context/rebuild`.
2. **Prompt-context observation** (`schema: 'shall.promptContextInjection.v1'`, as written by `buildPromptContext` into prompt metadata): mapped to a retrieval with `entryIds` from `entryIds`, `at` from `retrievedAt`, and `scope`: explicit `scope` if present, otherwise `{ workspaceId?, projectId? }` from the stored ids, otherwise the stored `providerDestination` string. `requirementIds`/provenance/digests are not treated as entry refs; no token counts and no per-entry scopes are invented (the metadata has none). `provenance.retrievals.promptContextMetadataAdapted` counts these.

ContextManager does not persist a retrieval log (`retrievalCache` is in-memory only); retrieval records are caller-observed and must not be fabricated. Malformed prompt metadata without an `entryIds` array throws `context_quality/invalid_retrieval`.

`coverage` is cloned and passed to the core (`expectedTopics`, `expectedScopes`, `minEntriesPerScope`); no coverage defaults are added.

## 4. Owner correction → existing context API route hints

`contextQualityCorrectionRouteHint(descriptor)` is pure: it validates a descriptor (from `report.corrections[]` or `ownerCorrectionDescriptor`) and returns a frozen hint — it performs no fetch and mutates nothing. `contextQualityCorrectionRouteHints(reportOrBundle)` maps every `report.corrections` item. `buildContextQualityBundle` includes those hints in `correctionRoutes` in the same order.

Hint shape: `{ schema:'shall.contextQualityAdapter.routeHint.v1', correctionId, action, entryId, supported, complete, needsOwnerValues, method, path, body, unmappedFields[], precondition, requiresOwnerAction:true, autoApply:false, notes[] }` (plus `suggestedFields`/`unsupportedSuggestedFields` for report-style edit suggestions).

All paths are under the existing owner-only context routes registered in `apps/local-runtime/src/app.js`; the adapter never calls them.

| Descriptor action | Route hint | Body | Completeness / caveats |
|---|---|---|---|
| `edit` (owner descriptor `payload.patch`) | `POST /api/v1/v7/context/entries/:id/edit` | only patch keys the route accepts: `topic`, `reviewAt`, `reviewIntervalDays`, `expiresAt` | `complete` false if patch also has `source`, `reviewedAt`, `contentHash` (route rejects them) → listed in `unmappedFields`; if none of the accepted keys are present, `supported:false, path:null` (route would 400 on empty patch) |
| `edit` (report suggestion `payload.suggestedFields`) | `POST …/entries/:id/edit` | `null` — report only names fields, no values | `needsOwnerValues:true`; `suggestedFields` = intersect with the 4 accepted edit-route fields; `unsupportedSuggestedFields` lists the rest; `complete:false` |
| `review` | `POST …/entries/:id/review` | `{ intervalDays }` from `payload.reviewIntervalDays` when present | `reviewedAt` cannot be sent: the route stamps `lastReviewedAt` from the server clock → `unmappedFields:['reviewedAt']`, `complete:false`; payload `{}` (e.g. low-trust review) yields body `{}` complete |
| `set_trust` | `POST …/entries/:id/approve` | `{ trustLevel }` | **Only** the approve route carries a trustLevel and it only transitions `proposed → approved`: `precondition:"entry.status === 'proposed'"`, `complete:false`; no existing context route changes trust on an approved entry (note says so) |
| `pin` / `unpin` | `POST …/entries/:id/pin` | `{ pinned:true }` / `{ pinned:false }` | complete |
| `revoke` | `POST …/entries/:id/revoke` | `{}` | complete |
| `expire` | `POST …/entries/:id/expire` | `{}` | complete |
| `delete` | `POST …/entries/:id/delete` | `{}` | complete (uses the POST route; the DELETE route also exists) |
| `rebuild_index` | `POST /api/v1/v7/context/rebuild` | `{}` | complete; `payload.entryIds` is advisory and not forwarded (route rebuilds the whole index); `payload.scope` has no route parameter → `unmappedFields:['scope']`, `complete:false` |

Entry ids are `encodeURIComponent`-escaped in paths. `supported:false` means no executable payload field for an existing route; `complete:false` means a precondition or an unmapped field exists. All hints are `requiresOwnerAction:true`, `autoApply:false`; the core report remains `readOnly:true`, `autoApply:false`, every correction `applied:false`. Nothing is approved/edited/pinned/revoked/deleted/rebuilt by this module.

Note: report `edit` corrections carry `payload.suggestedFields` (field names only), while `ownerCorrectionDescriptor({action:'edit'})` carries `payload.patch` with values. The route hint supports both shapes and does not mutate either.

## 5. Provenance and honesty invariants

- `provenance.state` echoes the manager state's `schema`, `revision`, `indexGeneration`, the document `savedAt`/`digest` (or null for a bare managerState) and `digestVerified` (`true` for a verified document, `null` when no digest was supplied).
- `provenance.entries.excluded` counts excluded statuses; `byId` only lists mapped (non-excluded) entries.
- `provenance.entries.contentHash` and `tokenEstimate` are the honesty flags for derived values; `provenance.requirements` does the same for requirement hashes.
- `provenance.retrievals` distinguishes native records from adapted prompt-context metadata.
- `provenance.notes` are constant strings (deterministic; no ids/content/dates).
- No `Date.now`, `new Date`, randomness, timers, process/env, fs writes, network/fetch or HTTP request code is in the adapter; the only DB code is `DatabaseSync(..., { readOnly: true })` + one SELECT. (Source-scan test asserts no wall clock, no mutating SQL and no ContextManager mutator calls.)
- Deleted/revoked/proposed/excluded entries are never read for content or metadata. Tests inject unique sentinels into titles/content of every fixture entry and assert no sentinel appears in the serialized bundle (input, report, audit, provenance, route hints).
- The `report.audit[]` remains the core's content-free audit (`assess_context_quality` + `exclude_entry` id/reason + `recommend_correction` id/action/reason); no topic/title/content is added.
- Tests assert the persisted document object, mapped state and descriptors are unchanged after mapping/building, that all results are deep-frozen, and that the SQLite file bytes are identical before/after `loadPersistedContextState` and `assessContextQualityFromSqlite`.
- Deterministic: same state/inputs/now → identical bundle JSON and report digest; `now` and injected `clock` produce the same digest; object keys are built in deterministic order.

## 6. Test coverage (12 tests)

| # | Area | What is asserted |
|---|---|---|
| 1 | Persisted mapping | real `createContextManager` state → metadata-only entries; excluded statuses exactly `{id,status}`; no title/content/tags/category/owner/createdAt/redaction; scope/source/trust/pinned/review fields + derived contentHash; provenance counts; bare managerState accepted with `digestVerified:null`; frozen; no input mutation |
| 2 | Content-free report | bundle/report schema flags, assessedAt, digest shape, frozen; all sentinel content/title absent; excluded list only id/reason; excluded never in findings/duplicates/contradictions; audit content-free; revoked only gets delete recommendation |
| 3 | Date honesty | `reviewAt` overdue basis, `dueAt`, `reviewedAt:null` (no createdAt substitution), 30-day interval preserved; `expiredBy:'date'` vs `'status'`; low-trust; `updatedAt` fallback only after restorable fixture removes review history; `ContextManager.restore` accepts the fixture |
| 4 | Current requirements priority | global/scoped override contradiction with current requirement winner/resolution, same-text no-conflict, unauthorized ignored, p2 scope no-conflict, p1 scope conflict, text absent from report/provenance, source/authorizedBy metadata |
| 5 | Derived hash / duplicates | same content → exact duplicate group + delete correction; distinct content same topic → near group; `stored-only` suppresses derived hashes (topic-only near group remains, per core); stored hash/tokenEstimate win and are labelled stored |
| 6 | Token honesty | default unknown → no `tokenEstimate` supplied, core token sums 0, provenance mode unknown; `estimate` → ceil(bytes/4) per entry, labelled estimate, sums match; estimator edge cases |
| 7 | Retrieval metadata | native retrieval with revoked+deleted refs and their 999/888 token counts → ignored, excluded from token totals, ineligible ids, rebuild recommended, rebuild correction + route hint; active 10 tokens counted |
| 8 | Prompt metadata | `shall.promptContextInjection.v1` → retrieval with derived scope `{projectId, workspaceId}`, stored `retrievedAt`, `entryIds`; no invented tokens (0 unknown); unknown id → ignored/unknown_entry + rebuild; malformed metadata; both retrieval aliases rejected |
| 9 | Report route hints | one hint per correction, all `supported`, POST, `/api/v1/v7/context…`, frozen, autoApply false; review body `{intervalDays}`, unmapped reviewedAt; edit suggestion `needsOwnerValues` + suggestedFields; delete/expire paths; bundle hints equal `contextQualityCorrectionRouteHints(report)` |
| 10 | All correction actions | `ownerCorrectionDescriptor` edit/review/set_trust/pin/unpin/revoke/expire/delete/rebuild_index; complete/partial edit mapping; reviewedAt unmapped; set_trust approve precondition/notes; rebuild scope unmapped; invalid descriptors throw typed errors; descriptor not mutated |
| 11 | SQLite read-only loader | temp SQLite `workforce_settings` row with real document; digest verified; loader + assessor reproduce direct bundle/digest; file SHA-256 unchanged before/after both; current requirements supplied externally; tampered digest fails closed; missing row / invalid JSON / invalid db / bad path typed errors |
| 12 | Fail-closed & purity | invalid states/schema/digest/options/inputs throw `ContextQualityAdapterError` codes; missing clock → `contextQuality/missing-clock`; `now` vs `clock` identical digest; no mutation; source text has no wall clock, no mutating SQL, no HTTP request, no ContextManager mutator call |

### Commands and results (run from the worktree)

```bash
node --test apps/local-runtime/test/v7-p108-context-quality-adapter.test.js
# tests 12 · pass 12 · fail 0  (~105 ms)

npm test --workspace=@shall/local-runtime
# tests 1445 · pass 1398 · fail 0 · skipped 47  (~208 s)

npm test
# tests 3264 · pass 3215 · fail 0 · skipped 49 · exit 0  (26 workspaces)

npm run secret-scan
# secret scan passed: 1519 tracked text files, 0 findings (current tree only)
```

The runtime/full-suite runs rewrite the known unrelated timestamp churn in `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it is reverted with `git checkout --` and is not part of this commit. No servers, watchers or background jobs are left running.

The first full-suite attempt hit one unrelated flaky failure — `apps/local-runtime/test/v64-owner-migration.test.js` ("identity collision, missing/expired ticket and verifier failure fail closed") with `fetch failed / ECONNRESET`. The isolated rerun (`node --test --test-name-pattern="identity collision" test/v64-owner-migration.test.js`) passed 1/1, and the second complete `npm test` run passed with the counts above. The worker's own test and the runtime package suite never failed.

## 7. Limits / not claimed

- **No wiring.** This slice is the adapter only: not imported by `app.js`, no HTTP route, no UI, no scheduler, no persistence change, no `index.js` export. The Lead still owns route/UI wiring and any owner confirmation flow.
- **Read-only by construction.** No mutating ContextManager/HTTP call exists here. Route hints are descriptors only; a caller must still enforce the owner-authorization gate, precondition checks, transition legality and confirmation before calling the existing routes. `set_trust` is only partially expressible through the approve route; editing `source`/`reviewedAt`/`contentHash` via edit is not supported by the current API.
- **Caller-supplied observations.** Current requirements, retrieval metadata and coverage come from the caller; the adapter does not authenticate requirements, observe dispatch, or read prompt-run rows itself. Requirements' `authorized` flag is trusted metadata (feed only server-authoritative rows).
- **Derived hash/estimate caveats.** `contentHash` is local SHA-256 equality only (no semantic matching, no collision-proof claim); requirement-vs-memory hash equality means byte-identical text only, so differing wording is treated as a conflict by the core's rule. Token estimates are `ceil(bytes/4)` approximations and are `0`/unknown by default; `retrieval tokens` are only whatever caller metadata supplies. Derived hashes are not persisted and can change if content is edited (that is the point).
- **No source liveness / authority / explicit relations.** ContextManager persists no `supersedes`/`contradicts`, no authority flag and no source-deleted/revoked flag; the adapter does not infer them. `missingEvidence` can only arise from an actually mapped invalid source; authority is null; same-scope topic/hash findings are the only contradiction/duplicate inputs beyond current requirements.
- **State digest is unkeyed.** Verification detects accidental corruption/tampering relative to the stored digest, not an attacker who can rewrite both state and digest. A bare managerState has no digest (`digestVerified:null`), and the quality report's own digest is likewise an integrity aid, not a MAC.
- **No snapshot consistency/locking.** The loader is one SELECT on a read-only connection and does not take a lock; a concurrent writer could change rows around the read. No scheduler/background scan, historical comparison or persistence of reports exists here.
- **No prompt-run query.** Only the context state is loaded from SQLite; prompt metadata (`shall.promptContextInjection.v1`) is passed in by the caller (shape supported). Retrieval token counts/per-entry scopes are not available from that metadata and are left unknown.
- **Excluded entries' ids are still visible** in `report.excluded[]`, `ignored[]`, audit `exclude_entry` events and rebuild `entryIds` (id only) — the core's contract. No content/topic/scope/source/hash/token estimate is exposed for them. Active findings still include active metadata by design.
- **No approval/auto-fix.** No `approve` action exists in the quality core; this adapter neither adds one nor executes any correction.

## 8. Handoff

- Lead: review + merge `swarm/v71-p108-context-quality-adapter` (three new files). Suggested wiring: read state via `assessContextQualityFromSqlite`/`loadPersistedContextState`, supply owner-authoritative current requirements (e.g. `promptCurrentRequirements` output) and observed retrieval metadata, return the bundle to an owner-only route/UI, and only when the owner confirms call the hinted existing context routes. `set_trust`/edit-field gaps above are the known API gaps to address separately if those corrections need to be actionable.
- No shared files, branches, merges or pushes were touched by this worker. Commit contains only these three NEW files.
