# V5 Wave-2 swarm UI wiring — v3-client shell

**Worker:** worker-17-ui-wiring-2 · **Branch:** `swarm/ui-wiring-2` · **Date:** 2026-12-21
**Scope edited:** `apps/local-runtime/src/v3-client.js`, new
`apps/local-runtime/test/v5-swarm-wiring-2-ui.test.js`,
`scripts/qa/v5-swarm-ui2-browser-smoke.mjs`, `reports/evidence/v5-swarm-ui2-*`,
`reports/screenshots/v5-swarm-ui2-*`, this handoff.

**Status:** BUILT · STATIC_TESTED · BROWSER_FIXTURE_TESTED (client only; the Wave-2
API routes are not present in this branch's `app.js` and were not edited here).

## What is wired

The existing v3 shell now exposes the five Wave-2 service increments through
concise owner-triggered controls. No client dependency, CSS file, navigation
item or scheduler was added. Existing Wave-1 markers and modal defaults remain
intact (`openModal`'s default width and `openWideModal` are unchanged).

All new service-controlled strings pass through `esc()` before HTML
interpolation; no `eval`, inline handler or HTML injection of service data was
introduced. Manual-only boundaries are stated in the UI.

### Engineering Reality — local run receipts

Added per-capability **Record local receipt…** and **Receipts…** buttons.

| Control | Selector / handler | API |
| --- | --- | --- |
| Record local receipt | `[data-reality-receipt-new="<cap-id>"]` → `openRealityReceiptModal(capId)` | `POST /api/v1/reality/capabilities/:id/receipts` |
| Receipts list | `[data-reality-receipts="<cap-id>"]` → `openRealityReceiptsModal(capId, filters)` | `GET /api/v1/reality/capabilities/:id/receipts?projectId=…&status=passed\|failed&incidentLinked=1` |
| kind / evidence type / dimension | `#rr-kind`, `#rr-evidence-type`, `#rr-dimension` | unknown dimension/evidenceType omitted (service default); evidence type choices follow kind |
| Explicit run facts | `#rr-command`, `#rr-exit-code` (no default value, required), `#rr-digest`, `#rr-excerpt`, `#rr-observed-at` | body `kind, command, exitCode, outputDigest, outputExcerpt, observedAt` |
| Optional capability fields | `#rr-source-revision`, `#rr-environment` prefilled from capability | sent only when non-empty; blank lets the service default to current capability values |
| Freshness | `#rr-ttl` (604800 default), `#rr-confidence` (0.8 default) | integers/range validated client-side, then by the service |
| Provenance | `#rr-prov-source`, `#rr-prov-by`, `#rr-prov-note` | `provenance: { source, recordedBy, note? }` |
| Failed-only incident link | `#rr-incident-wrap` (hidden unless `exitCode !== 0`), `#rr-incident-state`, `#rr-incident-reason` | `incident: { state, reason }` only for non-zero exit |
| Save result | `#reality-receipt-result`, `resultHtml = realityReceiptResultHtml()` | shows status, kind, exit code, dedupe, stale/fresh, stale reasons, `evidenceId`, recomputed capability state |
| List filters | `#reality-receipts-status`, `#reality-receipts-incident`, `#reality-receipts-apply` | re-fetches with `status` and `incidentLinked=1` query parameters |
| List table | escaped kind/status/exit/command/observedAt/digest/provenance/TTL+stale reasons/incident columns; `<details>` for escaped excerpts, revision, environment | `listReceipts` response |
| In-modal actions | `#reality-receipt-save`, `#reality-receipt-cancel`, `#reality-receipts-from-modal`, `#reality-receipts-new`, `#reality-receipts-close` | — |

The modal and list show **"Owner-supplied local receipt — recorded, not
independently verified; command was not run by this service."** and tell the
owner to redact secrets before saving output. No command runner, process
spawn, file/URL capture, browser launch or runner endpoint exists in the
client. A duplicate replay shows **"already recorded — no duplicate evidence
added"**. Receipts are loaded on demand, not during `loadReality()`, so a
missing route cannot break the existing capability card. Receipts/list both
show an explicit fallback (`Receipts unavailable` / `Receipt not recorded` with
the service error) when the route fails. The dedicated
`GET /api/v1/reality/receipts/:receiptId` route is not used; list rows already
include escaped excerpt, revision and environment.

### Prompt Autopilot — owner-authorized corrective plan queueing

`loadAutopilot()` now also fetches per-run
`GET /api/v1/autopilot/runs/:id/executions?limit=10` and
`GET /api/v1/autopilot/runs/:id/steps?limit=100` (both `.catch(() => null)`) and
renders an **Owner-authorized corrective queue** card per run.

| Control | Selector / handler | API |
| --- | --- | --- |
| Queue controls | `[data-autopilot-queue="<run-id>"]` → `openAutopilotQueueModal(runId)` | re-reads `GET /api/v1/autopilot/runs/:id` for fresh gaps (falls back to loaded run) |
| Open-gap selection | `[data-autopilot-exec-gap="<gap-id>"]` checkboxes, only `status === 'open'` gaps | modal shows description, severity, gap type, source, requirement key and evidence |
| Max steps | `#autopilot-exec-max-steps` (blank or integer 0–10) | omitted when blank; 0 previews/queues nothing |
| Dry run preview | `#autopilot-exec-dry-run` → `runAutopilotExecute(runId, true)` | `POST /api/v1/autopilot/runs/:id/execute` with `{ authorizedGapIds, dryRun: true, projectId }` (+ optional `maxSteps`) |
| Queue selected plans | `#autopilot-exec-run` → `runAutopilotExecute(runId, false)` | same path/body with `dryRun: false` |
| Result | `#autopilot-exec-result` via `renderAutopilotExecutionResultHtml(r)` | counts, budget, decisions (outcome/reasonCode/reason/promptId/error), guarantees, dry-run/queue copy |
| Executions audit | `Execution audit (N)` details + `renderAutopilotExecutionResultHtml` | `listExecutions` response; fallback `Execution audit unavailable on this runtime.` |
| Steps audit | `Steps audit (N)` details; queued/failed/cancelled/cancel_requested badges | `listSteps` response; fallback `Step audit unavailable on this runtime.` |
| Corrective prompt link | `[data-open-progress="<prompt-id>"]` on gaps with `correctivePromptId` and on step-audit rows | uses the existing prompt/progress view; no new prompt UI |
| Close | `#autopilot-exec-close` | — |

The execute request body is built by `collectAutopilotExecuteBody(dryRun)`:
requires at least one selected gap, validates `maxSteps` 0–10, includes
`projectId`, and **never sends `authorizedBy` or an actor id** — the route must
bind the authenticated owner. The modal and audit copy state that the queued
records are read-only `mode=plan` prompts at `$0`, with no work item, code
change, automatic remediation or automatic verification. The dry-run text
states nothing was queued, linked or audited; the queued text states that a
prompt settles as `waiting` at `$0` if no local conversational model is
attached. Action buttons are disabled when there are no open gaps; stopped or
verified runs show an explanatory note instead of the queue button. Loading
the view never calls `/execute`. `loadAutopilot()` does not auto-queue
anything and the modal never auto-selects gaps.

### Missions — $0 execution ledger controls and display

`loadMissions()` renders `missionExecutionHtml(m)` inside each mission card
(existing lifecycle, replan and history UI remain). If a mission object lacks
`execution`, the client falls back to
`GET /api/v1/missions/:id/execution` once per mission (errors are swallowed and
the ledger renders an "unavailable" note). This is the only GET added for
missions.

| Control | Selector / handler | API / body |
| --- | --- | --- |
| Execution panel | `[data-mission-exec-card="<mission-id>"]` | shows state badge, `canPlan`/`canExecute`/`canVerify`, `$0 spend boundary`, `records state only`, authorization id/actor/time/note, grant limits, `actual spend $0`, stop record, counts, ready/active step keys, open escalation count, step table, escalations, execution history events |
| Actor label | `[data-mission-actor="<mission-id>"]` (persisted in `state.missionActors`) | copied into the action bodies as `actor`; copy says the API route remains authoritative and must bind the authenticated identity instead of trusting this label |
| Authorize $0 execution | `[data-mission-authorize="<mission-id>"]` → `openMissionAuthorizeModal` | `POST /api/v1/missions/:id/execution/authorize` with `{ note, limits: { maxSpendUsd: 0, maxSteps?, maxActiveSteps?, maxCorrectionCycles? }, actor, projectId }`; returns and shows `authorizationId` |
| Queue steps | `[data-mission-add-steps="<mission-id>"]` → `openMissionQueueStepsModal`, rows built by `addMissionStepRow` | `POST /api/v1/missions/:id/execution/steps` with `{ steps: [{ key, title, description?, dependsOn, estimatedCostUsd: 0 }], actor, authorizationId, projectId }` |
| Assign | per-step `[data-mission-assignee]` select limited to `mission.workforce`, `[data-mission-assign="<step-key>"][data-mission-id]` | `POST /api/v1/missions/:id/execution/steps/:stepKey/assign` with `{ assignee, actor, authorizationId, projectId }` |
| Start | `[data-mission-start="<step-key>"][data-mission-id]` (only `assigned` + `canExecute`; disabled unless step is in `readyStepKeys` and has no open step escalation) | `POST /api/v1/missions/:id/execution/steps/:stepKey/start` with `{ actor, authorizationId, projectId }` |
| Submit evidence | `[data-mission-submit="<step-key>"][data-mission-id]` → `openMissionSubmitModal` | `POST /api/v1/missions/:id/execution/steps/:stepKey/submit` with `{ evidence (required), summary, actualCostUsd: 0, actor, authorizationId, projectId }` |
| Verify | `[data-mission-verify="<step-key>"][data-mission-id]` → `openMissionVerifyModal` | `POST /api/v1/missions/:id/execution/steps/:stepKey/verify` with `{ decision: accept\|reject, evidence, note, actor, authorizationId, projectId }`; accepts require independent evidence, rejects require note or evidence |
| Stop | `[data-mission-stop="<mission-id>"]` → `openMissionStopModal` | `POST /api/v1/missions/:id/execution/stop` with `{ condition, reason, actor, projectId }`; copy states terminal/no resume |
| Escalate | mission-level `[data-mission-escalate-mission]`; step-level `[data-mission-escalate="<step-key>"][data-mission-id]` → `openMissionEscalateModal` | `POST /api/v1/missions/:id/execution/escalations` with `{ condition, reason, stepKey, actor, authorizationId, projectId }` |
| Resolve | `[data-mission-resolve="<escalation-id>"][data-mission-id]` → `openMissionResolveModal` | `POST /api/v1/missions/:id/execution/escalations/:escalationId/resolve` with `{ escalationId, resolution, actor, projectId }` |
| Step evidence | `missionStepEvidenceHtml(step)` | escaped submission, verification and last-rejection text in `<details>`; attempts/corrections column |
| Escalations display | `Escalations (N)` list | condition, step/mission scope, status, reason, raisedBy, raisedAt, source, resolution/resolvedBy/resolvedAt |
| Execution events | `Execution events in history (N)` details | existing mission `history` rows with `detail.execution === true`; original history block remains unchanged |

The ledger copy is explicit: **"Records state only — no agent, tool,
provider, payment or destructive action is run from this ledger. Spend is
fixed at $0."** Action visibility/enabling follows `e.canPlan`,
`e.canExecute`, `e.canVerify` and per-step status. Start is additionally
gated by `readyStepKeys` and an open step escalation. Stop and the
authorization-only empty state follow the handoff lifecycle window. After a
stop, no step actions or stop/escalate/resolve buttons are rendered. All
mutations then reload from the service; nothing is auto-started or auto-
verified.

The New mission form gained one optional field, `#mission-workforce`
(comma-separated declared workforce labels), forwarded as `workforce` on
`POST /api/v1/missions`. Without a declared workforce the assign control
shows an explanatory note instead of an empty select. No workforce editor
was added for existing missions — use the Missions API/`PATCH` to set one
when needed.

### Personal Memory — bundle export/import and lexical retrieval

| Control | Selector / handler | API |
| --- | --- | --- |
| Export scope | `#memory-export-scope` (`all` or `project`; project option disabled without a selected project) | `GET /api/v1/memory/export?projectId=…&includeDeleted=1` |
| Include tombstones | `#memory-export-deleted` | adds `includeDeleted=1` |
| Export | `[data-memory-export]` → `runMemoryExport()` | downloads plaintext JSON via `downloadBlobText` using a sanitized filename `shall-memory-export-<project\|all>.json` |
| Import | `[data-memory-import-open]` → `openMemoryImportModal()` | `POST /api/v1/memory/import` |
| Bundle file | `#memory-import-file` (`.json`) → parsed through `file.text()` + `JSON.parse` | format/version/entry count shown; malformed JSON is rejected before any request |
| Mapping | `[data-memory-map-source="<source-project-id>"]` selects (options from `state.projects`, blank = keep same id) | collected into `projectIdMap` |
| Dry-run preview | `#memory-import-dry-run` → `runMemoryImport(true)` | `{ bundle, projectIdMap, dryRun: true }` |
| Confirm import | `#memory-import-confirm` (disabled until a successful dry run; changing a mapping clears the preview/confirm) | same body with `dryRun: false` |
| Import result | `#memory-import-result` via `renderMemoryImportResultHtml(r)` | dry-run/committed badge, imported/skipped/expiredOnImport counts, skipped ids+reasons, imported titles/statuses; never overwrites/merges |
| Lexical search | `#memory-search-q`, `#memory-search-limit` (1–50, default 20), `[data-memory-search]` → `runMemorySearch()` | `GET /api/v1/memory/retrieve?projectId=…&q=…&limit=…` |
| Search result | `#memory-search-result` via `renderMemoryRetrievalHtml(r)` | lexical-only badge, `mode`, `semantic:false`, `match`, terms, total/returned, scoring text, score/title/scope/content per result |
| Close | `#memory-import-close` | — |

The UI states **"Lexical only — no semantic/embedding search"** and describes
the approved-memory resolve boundary (project plus `global_engineering`), not
semantic ranking. Export copy notes the SHA-256 digest is corruption/tamper
evidence only, not an authenticity signature or proof of approval; import
copy says the same and warns that bundles are plaintext and could contain
sensitive memory. Import never promotes proposed/rejected entries and never
overwrites existing memory. `expiredOnImport` and skip reasons are always
rendered. The UI does not send an export `scope` filter; it sends `projectId`
for current-project only and omits it for all accessible memory, so the
handoff route's allowed filters are respected. Import destination mapping is
select-based over the loaded accessible projects; there is no free-text
destination id field. Export/import/retrieve failures are toasted (search
also renders `Search unavailable` in its result region).

### Product Intelligence — snapshots, diff, price history, summary, backlog linkage

`loadMarket()` now also requests (all with per-call fallbacks) `snapshots`,
`price-history`, `change-summary` and `backlog-linkage`, and renders their
panels alongside the existing sources/observations/opportunities columns.
`state.marketSnapshots`, `state.marketPriceHistory`,
`state.marketChangeSummary`, `state.marketBacklogLinkage` and
`state.marketIntelFilters` hold the loaded data.

| Control | Selector / handler | API |
| --- | --- | --- |
| Snapshot capture | `[data-market-snapshot-new]` → `openMarketSnapshotModal()` | seed: `GET /api/v1/product-intelligence/snapshots?projectId=…&sourceId=…&includeItems=true`; save: `POST /api/v1/product-intelligence/snapshots` |
| Snapshot modal | `#market-snapshot-source`, `#market-snapshot-observed`, `#market-snapshot-method` (`manual_check`/`owner_upload`/`owner_note`/`other`), `#market-snapshot-collected-by`, `#market-snapshot-rows`, `#market-snapshot-add-row`, `#market-snapshot-save`, `#market-snapshot-cancel`, `#market-snapshot-result` | rows seeded from latest snapshot (or one blank row); editable row fields via `[data-market-snapshot-field]`: `trackKey, competitor, category, statement, evidenceExcerpt, priceAmount, priceCurrency, pricePeriod, market, confidence` |
| Snapshot receipt | `marketSnapshotReceiptHtml(r)` in `#market-snapshot-result` | counts added/removed/changed/unchanged, replay badge, inserted/existing, previous snapshot, changed fields, price-change count, note |
| Snapshot history | `Snapshot history & changes` table from `listSnapshots` | snapshot id, source, observedAt, item count, method, collectedBy; fallback `Snapshot history unavailable on this runtime:` |
| Snapshot diff controls | `#market-diff-source`, `#market-diff-from` (default previous), `#market-diff-to` (default latest), `[data-market-snapshot-diff-run]` → `runMarketSnapshotDiff()`, result `#market-snapshot-diff-result` | `GET /api/v1/product-intelligence/snapshot-diff?projectId=…&sourceId=…&fromSnapshotId=…&toSnapshotId=…` |
| Snapshot diff render | `marketSnapshotDiffHtml(d)` | from/to snapshot ids+times, added/removed/changed/unchanged counts, identical message, added/removed items, changed fields with before→after, price change from→to, amount Δ/% Δ (em dash when null), currency/period changed flags, price-change table |
| Filters | `#market-intel-track`, `#market-intel-competitor`, `#market-intel-from`, `#market-intel-to`, `[data-market-intel-filter]` | sets `state.marketIntelFilters`; `price-history` and `change-summary` receive `trackKey, competitor, from, to`; `backlog-linkage` receives only `trackKey` (its accepted filter) |
| Price history | `Price history` panel via `marketPriceHistoryPanelHtml` | `GET /api/v1/product-intelligence/price-history?projectId=…&trackKey=&competitor=&from=&to=`; totals badges; per-track `<details>` containing an observedAt-ordered points table, current price, price-change count and change flags; null price renders **`no price recorded`** (never 0) |
| Change summary | `Change summary` panel via `marketChangeSummaryHtml` | `GET /api/v1/product-intelligence/change-summary?...`; counts, by-field badges, price counters, included/baseline counts and chronological snapshot events (added/removed/changed keys, priceChangeCount) |
| Backlog linkage | `Backlog linkage` panel via `marketBacklogLinkageHtml` | `GET /api/v1/product-intelligence/backlog-linkage?projectId=…&trackKey=…`; totals, per-track observations/opportunities, decisionCounts, latest owner decision, direct manual links, unlinked opportunities; read-only, no create-work buttons |
| Observation cards | existing cards now show `snapshot` badge with `o.snapshotId`, `o.trackKey` and `o.observedAt`, or a `manual` badge for plain observations | existing observations response only |
| Failure states | each new panel renders `… unavailable on this runtime: <error>` when its GET fails | — |

Copy says snapshots are owner-supplied manual data — no URL is fetched, no
network call is made, no scheduler runs. A snapshot is the complete tracked
set for one source at one observed time; omitting a row marks it removed on
diff. Blank `priceAmount` is omitted (never coerced to 0), and blank
`observedAt` is omitted so the service chooses now. Currency or period
changes are shown without any converted value; null amount/percent deltas
render `—`. The diff defaults to latest vs chronologically previous when
from/to are blank. Filtering does not fetch or refresh anything live.
Opening details for price history/linkage is read-only; nothing there creates
work items or decisions.

## Safety, escaping and shared guards

- Every new dynamic string in HTML is passed through `esc()` (including ids,
  titles, statements, commands, digests, excerpts, evidence, reasons,
  provenance, actor labels, notes, snapshot keys, changed-field names and
  error messages). `<pre>` blocks contain only `esc()` text. The only raw
  HTML added is static markup/copy.
- No new dependency, inline script/style injection, event-handler attribute,
  `eval`, `new Function` or arbitrary command execution is introduced. The
  reality UI has no runner path; autopilot has no execute-auto toggle; missions
  has no auto-start/auto-verify; market linkage has no mutation button.
- Autopilot execute bodies never include `authorizedBy`/owner id. Mission
  action bodies do send the actor label per the handoff service contract, but
  the UI copy explicitly says the API route owns identity binding and must
  not trust a browser-supplied label. The Lead's API wiring must derive owner
  identity server-side.
- Memory export downloads plaintext JSON; import is explicit preview then
  confirm; mapping changes invalidate the confirm state. No bundle authenticity
  or approval-by-digest claim is made.
- `projectId` is included in every new project-scoped POST/GET; service-side
  authorisation remains authoritative. Receipt queries add `status`/
  `incidentLinked=1`; market history/summary/backlog queries follow the
  handoff filter names.

## Verification

Run from the worktree root unless noted:

```bash
node --check apps/local-runtime/src/v3-client.js
node --check apps/local-runtime/test/v5-swarm-wiring-2-ui.test.js
node --check scripts/qa/v5-swarm-ui2-browser-smoke.mjs
node --test apps/local-runtime/test/v5-swarm-wiring-2-ui.test.js \
  apps/local-runtime/test/v5-swarm-wiring-ui.test.js \
  apps/local-runtime/test/v5-reality-api.test.js \
  apps/local-runtime/test/v5-autopilot-api.test.js \
  apps/local-runtime/test/v5-missions-api.test.js \
  apps/local-runtime/test/v5-memory-api.test.js \
  apps/local-runtime/test/v5-memory-integration.test.js \
  apps/local-runtime/test/v5-product-intelligence-api.test.js
node --test apps/local-runtime/test/*.test.js
node --test packages/shall-product/test/reality.test.js \
  packages/shall-product/test/autopilot.test.js \
  packages/shall-product/test/missions.test.js \
  packages/shall-product/test/memory.test.js \
  packages/shall-product/test/productIntelligence.test.js
node scripts/qa/v5-swarm-ui2-browser-smoke.mjs
```

Results on Node v24.15.0 / Chrome headless:

- `node --check` for client/test/smoke: OK.
- New `v5-swarm-wiring-2-ui.test.js`: **7/7 pass** — static assertions for
  Reality receipts, Autopilot queueing/audit, Missions ledger, Memory
  export/import/retrieve, Product Intelligence panels, preserved Wave-1
  markers, and escaping in new renderers.
- New + existing relevant runtime tests: **21/21 pass** (other 14 are the
  existing Wave-1 UI and Wave-2-adjacent API/integration tests).
- Full `apps/local-runtime/test/*.test.js`: **144/144 pass**, 0 fail.
- Relevant `packages/shall-product` service tests: **46/46 pass**, 0 fail
  (source not edited by this worker; used as unchanged regression evidence).
- Fixture browser smoke: **PASS 6 check groups**, **92 fixture API requests**,
  **0 dialogs**, **0 page errors**, **0 missing fixtures**, plus 12
  `reports/screenshots/v5-swarm-ui2-*.png` screenshots. Evidence:
  `reports/evidence/v5-swarm-ui2-browser-qa.json`.

The smoke uses the existing runtime only to serve the static shell
(`createApp({ dbPath: ':memory:', autoStartScheduler: false })`) and intercepts
`/api/v1/**` with synthetic fixtures (including XSS payloads in titles,
evidence, reasons, statements, provenance and snapshot keys). It loads
Playwright-core from `PLAYWRIGHT_CORE` or the pre-existing
`/tmp/shall-v3-visual/node_modules/playwright-core/index.mjs`; no package or
lockfile changed. It is a **client-fixture smoke**, not a live API integration
test. Its checks cover:

1. Reality receipt modal (exit code blank => incident hidden; exit 0 sends no
   incident), POST body, dedupe + stale + recomputed state badges, and
   status/incidentLinked receipt filtering.
2. Autopilot open-gap-only selection, dry-run/queue request bodies without
   owner id, budget display, queue result, and steps/execution audit with
   corrective-prompt link.
3. Missions: assign → start (as assignee) → submit (evidence required) →
   verify accept (independent evidence required), escalation create/resolve,
   m2 authorize with tightened limits, explicit step queue with dependency,
   terminal stop hiding mutations.
4. Memory: project export download with includeDeleted, lexical-only retrieve
   request/result, import file + source mapping + dry-run preview + confirm
   commit, skipped reasons and `expiredOnImport` display.
5. Product Intelligence: seeded snapshot modal from latest snapshot,
   snapshot POST body (blank price omitted, not zeroed), from/to diff with
   currency-changed/unconverted values and `—` deltas, price history null
   labels, change-summary events, backlog linkage decisions, filter query
   mapping.
6. Fallback: with the new GET routes returning 404, Autopilot, Product
   Intelligence and Reality still render with explicit unavailable states.

## Integration notes and limits

- **API routes are not in this branch's `app.js`.** The static tests pin the
  client to the handoff paths/params; the fixture smoke proves client
  behaviour with synthetic responses only. The Lead must merge the
  corresponding API wiring for the buttons to work in the real runtime
  (Reality receipts; Autopilot execute/executions/steps; Missions execution
  and all mutations; Memory export/import/retrieve; Product Intelligence
  snapshots/diff/price-history/change-summary/backlog-linkage).
- **Mission actor identity is intentionally a server responsibility.** The
  client sends an actor label per the service/handoff contract (default owner
  label; editable for worker/verifier actions) and states in the UI that the
  route must bind the authenticated identity and not trust this label. If the
  Lead's route ignores the body actor and binds bootstrap owner for start/
  submit, worker steps will be rejected by the service's assignee check —
  the route needs an explicit, non-spoofable worker identity mapping.
- **Mission workforce** is only editable as an optional field at creation in
  this UI. Existing missions need their `workforce` set via the Missions API
  before assignment; there is no dedicated workforce editor in this slice.
- **Reality receipt GET by id is unused.** The list response includes escaped
  excerpts and revision/environment, so the client did not add a separate
  single-receipt fetch. Receipt routes being absent leaves the capability
  view working and shows unavailable messages only when the owner opens the
  receipts surfaces.
- **Memory export/import scope**: the export control selects all accessible
  memory vs the current project (`projectId` query only), not an arbitrary
  memory `scope` enum filter. Import mapping offers only loaded accessible
  projects; distinct source projects mapped to the same destination will be
  rejected by the service. Import preview state is in memory only while the
  modal is open.
- **Autopilot audits are per-run N+1 GETs** (executions limit 10, steps limit
  100). If the routes are missing, each audit shows an explicit unavailable
  note; the Autopilot run card itself still renders. Only runs with open gaps
  and non-stopped/non-verified status get a queue button. The modal re-reads
  the run via the existing `GET /api/v1/autopilot/runs/:id` to avoid stale
  gaps; dry-run/queue always remains an explicit two-step owner action.
- **Product Intelligence filters** cover the handoff's `trackKey`,
  `competitor`, `from`, `to` fields for price-history and change-summary and
  `trackKey` for backlog-linkage. Source filtering for these panels is not
  exposed (snapshot diff has its own source selector). Every new PI GET is
  isolated with a fallback error panel so the existing sources/observations/
  opportunities view keeps working when routes are absent. The panels render
  recorded data only; no price refresh, FX conversion, watcher or automatic
  opportunity/work item creation is added.
- **No live-provider, live-route, real-browser rendering, mobile viewport,
  RTL/Arabic or axe audit was performed.** The fixture smoke is desktop
  1280×900 only. No merge, rebase or push was performed by this worker.

## Files changed

- `apps/local-runtime/src/v3-client.js` — five Wave-2 UI surfaces, helpers and
  delegated handlers (plus optional workforce field in the New mission form).
- `apps/local-runtime/test/v5-swarm-wiring-2-ui.test.js` — new static
  assertions (7 tests).
- `scripts/qa/v5-swarm-ui2-browser-smoke.mjs` — optional fixture browser smoke.
- `reports/evidence/v5-swarm-ui2-browser-qa.json` — fixture smoke report.
- `reports/screenshots/v5-swarm-ui2-*.png` — synthetic QA screenshots (12).
- `docs/implementation/workstreams/ui-wiring-2.md` — this handoff.
