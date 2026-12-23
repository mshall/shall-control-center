# V10 SW-566-F1 / SW-569 — Context Quality observes persisted current requirements

> **Status:** BUILT · TARGETED_TESTED — **SW-566-F1 FIXED**. A real persisted owner-initiated, project-scoped prompt requirement is now observed by the wired Context Quality reader (1 current requirement, provenance total 1, `observed:true`, `source:'prompt_requirements'`, contentHash only, no wording); requirement-without-memory coverage is reported honestly. **F2 / F3 from the w566 journey remain OPEN (unchanged). SYNTHETIC ONLY.**
> **Branch:** `swarm/v10-p108-context-quality-observe-requirements` · **Base:** `55001ff5` · **Task:** `SW-569/P0/product-proof/SW-566-F1`
> **Worktree:** `.worktrees/worker-569-cq-requirements-fix` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Evidence label:** TARGETED_TESTED — keychain-free targeted tests only; **full `npm test` was NOT run**.

## 1. Result — before / after

| Observation | Before (w566) | After (this slice) |
|---|---|---|
| Persisted `prompt_requirements` row for the owner prompt | 1 row (`R1`) | 1 row (`R1`) |
| `report.currentRequirements` | `[]` | **1** (id, topic `R1`, `scope:{projectId}`, `source.ref: prompt_requirement:<id>`, derived `contentHash`) |
| `provenance.requirements.total` | 0 | **1** |
| `provenance.requirements.observed` / `.source` | absent | **true** / **`prompt_requirements`** |
| `report.ignoredRequirements` | `[]` | `[]` |
| Requirement wording in payload / UI / provenance | absent | **absent** (only the adapter's SHA-256 contentHash is emitted) |
| Memory coverage | not assessed | **honest**: journey seeds no same-scope/same-topic memory → `coverageGaps` includes `{kind:'requirement_without_memory', requirementId, topic:'R1'}`; **no** `current_requirement_overrides_memory` claimed |
| UI requirements KPI | `not observed` | **`1 observed`**, source `prompt_requirements`, provenance total 1; honesty copy says the persisted observation is project-scoped and does not infer coverage |

The w566 journey's existing seed (real `POST /api/v1/prompts` + `POST /api/v1/prompts/:id/requirements`, real HTTP) is unchanged in substance; only its assertions/evidence were updated from the old honest gap to the new honest observation. In the focused override fixture (requirement `R1` + same-project memory topic `R1`, differing text), the report now correctly emits `current_requirement_overrides_memory` with the requirement as winner and an `overridden_by_current_requirement` correction; a same-topic memory in another project is **not** touched.

## 2. Files changed

| File | Change |
|---|---|
| `apps/local-runtime/src/contextQualityRequirements.js` | **NEW** — read-only persisted `prompt_requirements` → adapter current-requirement observation; owner authorization from `prompt_runs.context_json.initiatingUserId`; persisted `project_id` scope; wording only feeds the adapter's derived contentHash. |
| `apps/local-runtime/src/contextQualityAdapter.js` | Exported `openContextQualitySqliteReadOnly`; added optional `requirementSource` input and `provenance.requirements.observed` / `.source`; added one mapping note. |
| `apps/local-runtime/src/v7ContextQualityWiring.js` | The zero-argument reader now loads state **and** the persisted requirement observation through the same read-only handle (`:memory:` reuses the injected db); no request input, no wall clock. |
| `apps/local-runtime/src/contextQualityRoute.js` | New `context_quality/requirements_read_failed` → 503 `state_unavailable` classification; limitation text now explicitly includes prompt-requirement wording in the never-copied list. Handler contract unchanged. |
| `apps/local-runtime/src/v3-client.js` | Requirements KPI renders `<n> observed` when `provenance.requirements.observed === true` (and `not observed` only for an actually unobserved payload); shows source, ignored count, total; honesty paragraph is source/scope/no-inferred-coverage accurate; fallback branch retained for callers that supply no observation. |
| `apps/local-runtime/test/v10-p108-context-quality-requirements.test.js` | **NEW** — 6 focused keychain-free tests: scope isolation, non-owner, absent, retired/superseded + adapter `revoked`, stale age + explicit expiry + honest coverage gap, second-project scope. |
| `apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js` | Assert the real observation (1 current, scope, provenance, no wording, honest `requirement_without_memory`, no override); UI KPI `1 observed`; F1 recorded FIXED by SW-569; verdict/limits/F2/F3 unchanged otherwise. |
| `apps/local-runtime/test/v7-p108-context-quality-route-validation.test.js` | Upgraded parity fixtures/expectations from no observation to the persisted project-scoped observation and its real override. |
| `apps/local-runtime/test/v7-p108-context-quality-route-wired.test.js` | Parity uses the same persisted requirement observation; static wiring guard updated to the new reader composition. |
| `apps/local-runtime/test/v7-p108-context-quality-corruption-revalidation.test.js` | Scenario 5 rewritten: W566-F1 fixed; direct/HTTP bundle parity includes the observed requirement; memory-mode/direct parity fixtures use observed-empty inputs. |
| `apps/local-runtime/test/v10-p108-context-quality-ui.test.js` | Fixture now carries `provenance.requirements.observed/source`; KPI/static/live expectations updated to the observed-zero copy. |
| `apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js` | Live audit now expects 1 observed requirement, source-scope override, new honesty copy, and F1-fixed evidence; static copy assertions updated. |
| `apps/local-runtime/test/v10-ui-low-cleanup-validation.test.js` | W503 CQ fixtures updated to observed-zero; old empty-reader source anchors replaced by the new reader composition. |
| `docs/implementation/workstreams/v10-p108-context-quality-requirements.md` | **NEW** — this handoff. |

**Not touched:** `app.js` (still 16,276 lines, under its 16,277 budget), help content/pins, migrations, package manifests/lockfile, restore/account/watchdog/update scripts, `contextQualityRoute` handler contract. No merge/rebase/push. Only this worktree was used.

## 3. Implementation

### 3.1 `contextQualityRequirements.js` (read-only evidence bridge)

One `loadContextQualityRequirements(db)` helper issues SELECTs only (two statements: instance-owner lookup + joined requirement lookup). It returns `{source:'prompt_requirements', observed:true, requirements[], total, skipped}`; the adapter inputs are `{currentRequirements: requirements, requirementSource: 'prompt_requirements'}`.

- **Real source / join:** `prompt_requirements r JOIN prompt_runs p ON p.id=r.prompt_id JOIN projects pr ON pr.id=r.project_id JOIN workspaces w ON w.id=pr.workspace_id`, with `p.project_id = r.project_id`. A row whose prompt/project/workspace relationship is invalid is skipped (`skipped.invalidRow`), never guessed.
- **Scope:** `scope: {projectId: r.project_id}` — the requirement row's own persisted project FK. The workspace join validates that the project belongs to a real workspace, but `prompt_requirements` has **no** workspace column, so the reader does **not** promote the requirement to a workspace/global rule. The quality core therefore only matches memory with the same scopeKey; a workspace-rule entry is not treated as covered by a project requirement.
- **Authorization:** the instance owner is resolved the same way `IdentityService.bootstrapOwner` resolves its owner: the first `users` row with role `platform_admin` or `org_owner` (`ORDER BY rowid ASC LIMIT 1`; an explicit `ownerUserId` test seam is accepted). A requirement is `authorized:true` only when its prompt run's persisted `context_json.initiatingUserId` equals that owner. This mirrors the existing prompt-context bridge's `ownerInitiated` rule. A requirement from any other initiator is still observed (so the report can say why) but is **only** an `ignoredRequirements` entry `{id, reason:'not_authorized'}` — never a current/authoritative requirement.
- **Statuses:** persisted `pending|implemented|tested|verified|blocked` are current (the core sees status `current`); persisted `superseded` maps to core status `superseded` (ignored `status_superseded`). Unknown statuses are skipped and counted (`skipped.unsupportedStatus`), never guessed. `prompt_requirements` has **no** `revoked`, `expired` or stale column; the reader never invents one. If a caller directly supplies a requirement with core status `revoked` or a past `expiresAt`, the adapter/core ignores it (focused test covers both) — that does not make such a state persisted prompt-requirement data.
- **Staleness:** `updated_at` is forwarded as persisted `updatedAt`; an old row stays current because there is no persisted expiry/staleness policy to apply. A missing same-scope/same-topic memory produces the core's honest `requirement_without_memory` coverage gap (no coverage input was fabricated).
- **No wording leak:** `wording` is passed only as `text` to the adapter, which derives the SHA-256 `contentHash` and drops all content from its mapped input/report/provenance. The requirement observation helper's returned requirement objects do hold `text` (they are the adapter input, server-side only); every report/route/UI/evidence check asserts the wording never appears. `topic` is the persisted `requirement_key` (bounded/trimmed); `sourceRef` is `prompt_requirement:<id>`; `authorizedBy:'owner'` is set only for owner-authorized rows. No `authorizedAt` is invented (the table has no such column). All rows are read (no silent cap/paging); no snapshot lock is taken.

### 3.2 Adapter provenance

`mapContextQualityInput` accepts an optional `requirementSource` string (≤120 chars) and adds:

```json
"requirements": { "total": 1, "observed": true, "source": "prompt_requirements", "contentHash": {...}, "byId": [...] }
```

`observed` is true iff the caller supplied `currentRequirements` (an empty array is an observed zero; a missing input is not observed). Direct adapter callers passing `{}` keep `observed:false, source:null` and the old report. Mapping notes now state that the adapter itself never reads `prompt_requirements`; the runtime reader supplies the facts.

### 3.3 Wiring / HTTP

`createV7ContextQualityReader` still returns a zero-argument closure. File runtimes call `openContextQualitySqliteReadOnly(databasePath)` once, load the digest-verified state and requirement observation from that handle, then close it. `:memory:` runtimes reuse the injected db. The route calls `readQuality()` with no arguments; query/header/body/workspace/project/requirement injection remains ignored and the report stays byte-identical to the plain GET. Unreadable requirement storage fails closed with 503 `context_quality_route/state_unavailable` (new code added to the unavailable whitelist); the context-state corruption classification is unchanged.

### 3.4 UI

`v7CqViewHtml` now computes `requirementObserved = provenance.requirements.observed === true` and renders:

- KPI (with `data-v7cq-kpi-observed="true|false"`): `Current requirements observed` → **`<n> observed`** when observed (including `0 observed` for a real observed zero), else `not observed`; sub-line names `prompt_requirements`, owner-initiated prompt runs, ignored count and `provenance.requirements.total`.
- Honesty paragraph: observed branch says requirements are read from persisted `prompt_requirements` rows for owner-initiated prompt runs, wording is never returned, each keeps its persisted project scope, contradictions only at matching scope+topic, and **no coverage is inferred beyond these persisted facts**; still says retrieval metadata and coverage expectations are not observed and token estimates remain unknown. The old no-observation paragraph remains only as a fallback for payloads without an observation.
- Provenance `Requirements mapped` line names the observed source when present; fallback says no requirement observation was supplied.

The report block still has zero buttons/links/forms/inputs, still reads only on the one on-demand zero-input GET, and still validates payload shapes fail-closed.

## 4. Verification (keychain-free, targeted only)

Commands run from this worktree root. `grep -E 'keychain|SecureStore|credential'` over these test files matches only comments/negative assertions saying they use none; no credential/SecureStore/Keychain code path is executed.

| Check | Command | Result |
|---|---|---|
| All affected keychain-free suites | `node --test --test-reporter=spec apps/local-runtime/test/v7-p108-context-quality-{adapter,route,route-validation,route-wired,runtime,hints-fix,corruption-revalidation}.test.js apps/local-runtime/test/v10-p108-context-quality-{ui,ui-validation,requirements}.test.js apps/local-runtime/test/v10-ui-low-cleanup-validation.test.js` | **81 tests · 79 pass · 0 fail · 2 skipped** (the 2 skips are the opt-in live UI gates) |
| Focused new suite | `node --test --test-reporter=spec apps/local-runtime/test/v10-p108-context-quality-requirements.test.js` | **6 pass · 0 fail** |
| Journey (opt-in, real HTTP + live Chromium) | `SHALL_V10_PRODUCT_PROOF_JOURNEY=1 node --test --test-reporter=spec apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js` | **1 pass · 0 fail** — `currentRequirements=1`, project-scoped, `provenance.requirements.total=1`, `observed=true`, `source=prompt_requirements`, `requirement_without_memory` gap true, override contradiction false, UI KPI `1 observed`, wording absent |
| Live independent UI audit (opt-in) | `SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION=1 node --test --test-reporter=spec apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js` | **2 pass** (static + live Chromium); expects 1 observed requirement, the project-scope override, new honesty copy |
| Live UI E2E (opt-in) | `SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v10-p108-context-quality-ui.test.js` | **6 pass** (observed-zero payload path: KPI `0 observed`, source/honesty copy, fail-closed/auth matrix) |
| Secret scan | `node scripts/secret-scan.mjs` | **passed: 2109 text files, 0 findings** (current tree incl. new/untracked files) |
| Full `npm test` | **NOT RUN** | CRITICAL KEYCHAIN STOP — no Keychain/SecureStore/credentials tests were run; no full suite |

Focused test coverage names map to the requested negatives:
- **scope** — `W569 scope` (same project overrides only; other project memory untouched; no cross-scope leak; raw text absent) and `W569 second project...` (both project requirements, only the matching project's memory is overridden; the other has an honest coverage gap).
- **non-owner** — `W569 non-owner` (persisted prompt initiator ≠ instance owner → observed only as `ignoredRequirements:[{...,reason:'not_authorized'}]`, never current; adapter-supplied vs core `revoked` path also covered in the retired test).
- **absent** — `W569 absent` (observed zero: `observed:true, total:0`, distinct from adapter direct `{}` → `observed:false`).
- **revoked / retired** — `W569 retired requirement` (persisted `superseded` → `status_superseded`, never current; direct core `revoked` → `status_revoked`; no persisted revoked state is invented).
- **stale** — `W569 stale` (age alone does not retire; explicit `expiresAt` past is ignored `expired` by the core; absent same-topic memory is an honest `requirement_without_memory` gap).

## 5. Limits / not claimed

- **Scope is the persisted project only.** A requirement never covers a workspace-rule entry (`{workspaceId}`) or another project; the reader does not infer a broader scope from the project→workspace join. This is deliberately conservative (no invented coverage).
- **Authority is initiator-based.** An owner-authorized requirement is only one whose prompt run's persisted `context_json.initiatingUserId` equals the instance owner selected the same way as `IdentityService.bootstrapOwner` (first `platform_admin`/`org_owner`). A non-owner initiated prompt requirement (e.g. a shared-workspace prompt) is never promoted. If the bootstrap owner selection changes, `context_json` history is interpreted the same way the runtime already interprets it (`preparePromptContext`'s `ownerInitiated`).
- **No persisted expiry/staleness/revocation field existed**, so none is invented. Only `superseded` retires a persisted requirement; old `updated_at` remains current; `revoked`/`expired` are core input contracts only (tested directly), not produced by this reader. Requirement-vs-memory coverage is topic+scope hash equality only; no semantic inference.
- **Still not observed:** retrieval metadata and expected-coverage inputs (`coverage`). The report's `requirement_without_memory` gaps are derived from persisted requirement topic/scope facts, not from a coverage expectation.
- **No table cap/paging** on the requirement read; a very large `prompt_requirements` table is read in full on each quality GET. One read-only connection is used for state+requirements, but there is no snapshot lock: a concurrent writer may land between statements.
- **No source mapping by caller:** query/body/header owner/workspace/project/time/requirement values remain ignored; the reader is still zero-argument and server-derived. `x-owner-id` self-assertion stays 400; a spoofed current-requirements query leaves the report/provenance identical (covered by existing and adapted suites).
- **Help content/pins were not touched (per instruction).** Consequently the shipped Help copy and help-copy tests still describe `not observed`; they are stale vs the fixed UI and need a separate help update/pin refresh. No help or pin file was modified here.
- **SYNTHETIC ONLY:** temp SQLite + loopback test IdP + synthetic identities/data; no real Google, provider, paid call, Keychain/SecureStore or credential helper. Full `npm test` not run.

## 6. Handoff

- Branch `swarm/v10-p108-context-quality-observe-requirements`, base `55001ff5`. Single scoped commit; SHA in the worker completion message.
- Lead next: review source/test diff, integrate; refresh the historical w438/w446/w451/w457/w469/w499/w503/w566 docs' "persisted-state-only" wording (or treat them as historical), update Help copy/pins separately, then rerun the listed keychain-free targeted suites (and only after the keychain gate allows, the full suite).
- Evidence: this doc + test assertions; the original w566 evidence JSON was not overwritten (it records the pre-fix w566 run). The rerun journey, focused, live UI and secret-scan results are recorded above and in the completion message.
