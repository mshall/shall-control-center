# V5 swarm API wiring — HTTP handoff (context, templates, design, proactive, variants, outcomes)

**Status:** BUILT + FIXTURE_TESTED (new API test file and full local-runtime suite pass) · **Branch:** `swarm/api-wiring` · **Base:** `1ad9fff` · **Date:** 2026-12-21
**Scope files (only):** `apps/local-runtime/src/app.js`, `apps/local-runtime/test/v5-swarm-wiring-api.test.js`, this document.

## What this closes

The service layers delivered by the V5 swarm workstreams existed and were unit-tested, but had no HTTP routes. `app.js` now wires them with explicit project/group scoping, `productError` validation mapping (400 validation, 404 missing / other-project / "not found") and read-only handlers where the service is read-only. Existing routes and response fields are preserved.

Source handoffs consulted (no other files edited): `context-incremental.md`, `templates-scaffold.md`, `design-css-diff.md`, `proactive-actions.md`, `variants-preview.md`, `outcome-capture.md`, `godot-parity.md`.

- **`godot-parity.md` required no `app.js` route.** Its externally visible API is the generated Godot builder/query pipeline consumed by the existing Game Studio routes and `GET /godot-web/:gameId/:file` export serving. Those routes and `gameStudio.js` were not changed (out of this worker's scope); the handoff's integration checklist belongs to the game-studio owner.
- **No UI edits.** `v3-client.js` is outside this scope; UI contract notes are below.

## Routes (exact)

### Universal Context Graph (incremental index)

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| GET | `/api/v1/context-graph/preview?projectId=&mode=` | `contextGraph.previewIndex({ projectId, mode })` | `projectId` required; missing → 400, unknown → 404 (`explicitProject`). `mode` optional (`incremental` default, `full` allowed); invalid → 400 from the service. Returns the preview payload (`upToDate`, `changes`, `sources`, `summary`, …) directly. **Read-only.** |
| POST | `/api/v1/context-graph/index` | `contextGraph.index({ projectId: body.projectId, mode: body.mode })` | Body `{ projectId, mode? }`. `body.mode` is forwarded: omitted → `incremental`; `full` → heartbeat rewrite; invalid (including explicit `null`) → 400. Response is the existing index payload (`nodesSeen`, `edgesSeen`, `summary`, …) which now already includes the additive `mode`, `changes`, `sources`, `changedSources`. Existing route checks (unknown project → 404 via `productError`) unchanged. |

### Startup Templates (deterministic scaffold)

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| GET | `/api/v1/templates/:id/scaffold?projectName=` | `templates.scaffold(id, { projectName })` | Returns `shall-template-scaffold-v1` descriptor. `projectName` optional; absent or empty query → service default (template name). Blank-whitespace or >160 chars → 400. Unknown template → 404. `writes: 'none'`, `sideEffects: 'none'`. |
| GET | `/api/v1/templates/:id/scaffold/export?projectName=` | `templates.exportScaffold(id, { projectName })` | Same deterministic descriptor as preview (identical bytes, no `exportedAt`). `content-type: application/json; charset=UTF-8`; `content-disposition: attachment; filename="<packageName>.scaffold.json"` where `packageName` is the service's lowercase `[a-z0-9-]` slug (never raw projectName). Unknown template → 404; invalid projectName → 400. **Nothing written to disk, no project/spec rows created.** |

### Design Studio (CSS tokens & snapshot diff)

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| GET | `/api/v1/design/systems/:id/tokens/css?prefix=&projectId=` | `designStudio.exportCss(id, { prefix? })` | `shall-design-css-v1` payload (`blocks`, `css`, `counts`, `skipped`, `warnings`, …). `prefix` optional (`shall` default); provided invalid or empty → 400. `projectId` optional (same convention as existing `GET /systems/:id`) but when supplied — even empty — must equal the system's `projectId`, otherwise 404. Unknown system → 404. **Read-only.** |
| GET | `/api/v1/design/systems/:id/tokens/diff?against=<systemId>&projectId=` | `designStudio.diffTokens(id, against)` | `against` required and non-empty → 400 if absent/empty. Project scope is checked on **BOTH** systems: when `projectId` is supplied, `:id` and `against` must both belong to it, else 404. Without `projectId` the service's own not-found errors map to 404. Service validates id lengths. Self-diff valid (`hasChanges: false`). **Read-only.** |

### Proactive Intelligence (owner-authorized policy delivery)

`ProactivePolicyRunner` is imported from `@shall/shall-product` (`packages/shall-product/src/proactive.js` via `export *`) and instantiated once in `createApp` next to the scan scheduler:

```js
const proactivePolicyRunner = new ProactivePolicyRunner({ service: proactive, db });
```

It is also returned on the runtime object (`runtime.proactivePolicyRunner`) for tests/diagnostics. **Nothing calls `runOnce` from scan or the scheduler** — delivery happens only on an explicit owner POST.

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| POST | `/api/v1/intelligence/policies/run` | `proactivePolicyRunner.runOnce(body)` | Body `{ projectId?, findingIds?, authorizedPolicies, limits?, dryRun?, actor?, trigger? }` → 200 run record `{ runId, status, counts, decisions, … }`. Missing/invalid `authorizedPolicies`, invalid limits, non-boolean `dryRun`, malformed `findingIds`, or `auto_remediate` / `remediate_and_verify` in `authorizedPolicies` → 400 before any write. Unknown `projectId` → 404. `dryRun: true` returns preview decisions and writes nothing (no run audit, notification, action, no `lastRun`). A run whose own execution status is `failed`/`partial` is still returned as a **200 run record** (inspect `status`/`error`); only pre-run validation throws. |
| GET | `/api/v1/intelligence/policies/status` | `proactivePolicyRunner.status()` | `{ lastRun, recentRuns, recentDeliveries, totals }` — global audit view (latest 20 runs/deliveries, lifetime delivery totals). Read-only. |
| GET | `/api/v1/intelligence/policies/deliveries?findingId=&outcome=&limit=` | `proactivePolicyRunner.listDeliveries({ findingId, outcome, limit })` | Returns `{ deliveries: [...] }` (audit rows incl. `findingId`, `projectId`, `outcome`, `channel`, `reasonCode`, ids). `outcome` optional, must be `delivered` or `failed` else 400. `limit` optional integer 1–500 else 400. Unknown/missing `findingId` yields an empty list (not an error). Read-only. |

Project scoping notes: `runOnce` validates the explicit `projectId` exists and only selects findings in it for candidate scans; an explicit `findingIds` entry from another project is **skipped with `reasonCode: 'outside_project'`** inside a 200 run record (never delivered). Status/deliveries are deliberately the runner's global audit view (no `projectId` filter in the service); each delivery row carries `projectId` for UI filtering. In-app notifications are project-attributable (`ref_id = projectId`) and surface through the existing `GET /api/v1/notifications?projectId=…`.

### Variants (read-only previews; no adopt/merge)

All four are GET-only and call read-only service methods. `projectId` is optional (same convention as existing group GETs) but when supplied — even empty — must match the group's project, else 404 "variant group not found in the explicit project". All errors go through `productError`. `requiredMetrics` accepts comma-separated and/or repeated query parameters; empty/absent means "not supplied"; unknown metric → 400 from the service.

| Method | Path | Query | Service call |
| --- | --- | --- | --- |
| GET | `/api/v1/variants/groups/:id/preview` | `projectId`, `variantId`, `requiredMetrics` | `variants.candidatePreview(id, { variantId, requiredMetrics })` |
| GET | `/api/v1/variants/groups/:id/diff` | `projectId`, `baseVariantId` (required), `candidateVariantId`, `requiredMetrics` | `variants.diffSummary(id, { baseVariantId, candidateVariantId, requiredMetrics })` |
| GET | `/api/v1/variants/groups/:id/adoption-readiness` | `projectId`, `variantId`, `requiredMetrics` | `variants.adoptionReadiness(id, { variantId, requiredMetrics })` |
| GET | `/api/v1/variants/groups/:id/worktree-plan` | `projectId`, `variantId`, `repositoryId`, `worktreeRoot` | `variants.worktreeLinkPlan(id, { variantId, repositoryId, worktreeRoot })` |

Validation/404 mapping observed in tests: missing `baseVariantId` → 400; no selected candidate to default to → 400; same base/candidate → 400; invalid metric → 400; bad `worktreeRoot` (relative or contains `..`) → 400; missing target variantId without selection → 400; unknown group/variant/repository → 404. Every payload carries `capabilities` (`readOnly: true`, all execution flags false) and a `policy` boundary string.

**No adopt/merge route exists** (and no such service method exists): there is no POST route matching `adopt`/`merge` under `/api/v1/variants/`; the only new variant routes are the four GETs above. Existing `POST …/select` and `note` still say selection is recorded only. Readiness is a human-led gate; `planDigest` is integrity metadata, not authorization.

### Outcome Economics (capture + joins)

| Method | Path | Service call | Contract |
| --- | --- | --- | --- |
| POST | `/api/v1/outcome-economics/usage/capture` | `outcomeEconomics.captureUsageBatch(body)` | Body is the handoff's batch shape. Uses `scopedProject(c, body)`: `projectId` required in body and/or matching `?projectId=` query (mismatch → 400, missing → 400, unknown → 404). Valid batch → **201** `{ insertedCount, existingCount, records, … }`. Identical replay → **201** with `insertedCount: 0`, `existingCount: n` and the same records. Changed replay for an existing source/line ref → 400. Any validation error (bad `sourceKind`, empty/oversized rows, unknown row key, missing currency, non-USD without conversion, malformed timestamps, duplicate `lineRef`, prompt from another project → 404) is all-or-nothing and leaves no partial rows. |
| GET | `/api/v1/outcome-economics/joins?projectId=&from=&to=` | `outcomeEconomics.economicsJoins({ projectId, from, to })` | `projectId` required (missing → 400; unknown → 404 via `explicitProject`). Returns `{ projectId, from, to, generatedAt, attribution, workflow, limitations, provenance }` (joins content is top-level, matching the service; equals `analytics.joins.*` and `analytics.usage.provenance` for the same data). Invalid `from`/`to` → 400 from the service. **Read-only.** |

Existing `GET/POST /api/v1/outcome-economics/{outcomes,usage,analytics}` routes are untouched: `GET …/usage` now carries `provenance` per row and `GET …/analytics` carries `usage.provenance` + `joins` from the service changes; the legacy top-level fields are preserved. Manual `POST …/usage` and `POST …/outcomes` still work alongside capture.

## Shared route helpers added to `app.js`

- `queryProjectId(c)` → `null` when the query param is absent, otherwise its raw value (so `?projectId=` is treated as a supplied, mismatching scope and yields 404 on scoped item GETs).
- `inQueryProject(row, projectId)` → row exists and `projectId === null || row.projectId === projectId`.
- `queryMetrics(c)` → `null` when absent/empty, else comma-split + trimmed + de-duplicated-by-service array from `c.req.queries('requiredMetrics')` (supports repeated params).
- `scopedVariantGroup(c)` → group or null according to the explicit `projectId` check.

## Tests

New file: `apps/local-runtime/test/v5-swarm-wiring-api.test.js` — **6 tests, 6 pass, 0 fail** (`node --test test/v5-swarm-wiring-api.test.js`, cwd `apps/local-runtime`).

| Test | Coverage |
| --- | --- |
| context-graph preview/index | preview 400/404, read-only DB counts before/after preview, incremental/full `mode` echoed and actually changes planned/written rows (`created` then `updated` on full), invalid mode 400, unknown project 404, other-project isolation |
| template scaffold/export | deterministic preview vs export deep-equal, digest/format/files/limits, attachment content-type + `filename="acme-rocket.scaffold.json"`, hostile name slug stays safe, 160+ chars / whitespace-only 400, unknown 404, no project/spec/template rows created |
| design CSS/diff | exact CSS output for light/dark + custom prefix, skipped unsafe value reported, invalid/empty prefix 400, missing `against` 400, self-diff no changes, 404 on missing system, **cross-project 404 on `:id` and `against` in both directions**, read-only row snapshot |
| proactive policy routes | status initial, dry-run no writes, real notify delivery creates in-app notification, repeat run deduped, status totals/recent lists, deliveries wrapper + filters + validation, `create_backlog` makes only a review action item (no work item/prompt rows), foreign finding skipped `outside_project`, unauthorized policy skipped, read-only GET snapshot, invalid-run 400s write nothing |
| variants preview/diff/readiness/worktree-plan | all four 200 payload contracts, comma + repeated metrics, empty-variant filter, diff compared/missing states, readiness manual-only blocked result + digest, worktree plan path/branch metadata with explicit root, validation 400s and 404s (group/project/variant/repository), **read-only snapshot of all variant/worktree/repository tables unchanged**, no adopt/merge route registered and POSTs 404 |
| outcome capture/joins | 201 capture with provenance, idempotent replay, conflicting replay 400, malformed atomic batch leaves 0 rows, foreign prompt 404, query/body scope mismatch 400, missing/unknown project 400/404, usage + analytics compatibility, attribution group totals/paid-cost/null per-outcome, joins == analytics content, window filter, joins validation, read-only GET snapshot |

Regression runs (cwd `apps/local-runtime`):

- `npm test` → **129 tests, 129 pass, 0 fail** (includes all pre-existing runtime API tests and the 6 new tests).
- New test file alone → **6/6 pass**.
- Full workspace `npm test` (root): **see "Full workspace suite" below**.

### Full workspace suite

Root `npm test` (all workspaces, Node 24): **exit 0** across 25 workspace test scripts — **643 tests, 642 pass, 0 fail, 1 skipped**. The one skip is pre-existing and unrelated: `packages/shall-execute` `real pinned vendor/cezar (read-only): present, pinned, and still unavailable` — `# vendor/cezar submodule is not initialized in this checkout`. `apps/local-runtime` within that run: 129 tests, 129 pass, 0 fail. The new test file alone: 6 tests, 6 pass, 0 fail.

No tests were modified/skipped to obtain a pass.

## UI contract notes (for `v3-client.js` / frontend owner; not edited here)

- **Context Graph:** use `GET …/preview?projectId=` for an "out of date" badge (`upToDate`, `changes`, `changedSources`) and offer Re-index with a mode selector (`incremental` default / explicit `full`). Keep reading `nodesSeen`/`edgesSeen`; `mode`, `changes.created/updated/unchanged/revived` are available to append counts. After incremental mode, `summary.lastIndexedAt` means last *content write*, not last run — show `indexedAt` from the index response for the run time. Preview writes nothing.
- **Templates:** add per-card starter-files preview using the scaffold GET (optional projectName prompt); show project/package/version, file count/bytes/digest, a clear **"Preview only — no repository or files were written"** banner, path/size list and escaped `<pre>` content. Download button = scaffold export GET; browser filename `${packageName}.scaffold.json`; `content-disposition` is already set by the server. Escape all generated content before HTML insertion.
- **Design Studio:** Copy/Export CSS from the css GET (returned as JSON; copy/download `payload.css` as text, do not inject into the page stylesheet). Show `counts`, `skipped` (reason/theme/detail) and `warnings`; empty CSS is a valid "nothing emitted" state. Compare picker = same-project systems → diff GET with `against`; render `summary`, `added`, `removed`, `changed` and a no-changes state; state "token-level CSS export / snapshot diff — not a screenshot or visual regression, and never edits source". Escape token names/values.
- **Proactive:** owner-triggered "Policy delivery…" modal only (never auto-run from scans); checkboxes limited to `notify`, `recommend`, `create_backlog`; `maxDeliveries` 0–100, `minSeverity`, optional `maxAgeDays`; "Dry run preview" sends `dryRun: true` and displays decisions/reason codes. Show run `status` (`completed`/`partial`/`failed`), `error`, `counts` and `decisions` — HTTP 200 can carry a failed run record. Deliveries response is `{ deliveries }`; `outcome` filter is `delivered`/`failed`; status/deliveries are global audit (filter rows by `projectId` in the UI if a project view is wanted). Delivered notifications already appear in the existing project notification center (`type: proactive_finding`). Never offer `auto_remediate`.
- **Variants:** add Preview / Diff / Readiness / Worktree plan buttons per group; render recorded-evidence language from each payload's `policy` and `capabilities` (no browser rendering, no source diff, no merge conflicts verified). Readiness modal: status badge, checks, blockers/warnings, `requiredMetrics` + `requiredMetricsSource`, manualSteps marked "human · not executed", monospace `planDigest`; **no Adopt/Merge button**. Worktree plan: branch/path suggestions and conflicts, repository picker when multiple, optional `worktreeRoot`; label "Suggestion only — nothing created; filesystem/git not checked". Group IDs/query values must be URL-encoded.
- **Outcome Economics:** Capture-source modal posts the handoff batch shape to the capture route and shows `insertedCount`/`existingCount` (HTTP 201 on both first save and idempotent replay) plus conflict errors (400). Show `provenance.mode` and source reference/line on usage rows; build attribution/byModel/byProvider and workflow/cohort tables from `analytics.joins` or the joins GET; render `null` cost-per-outcome as "—" (never zero); keep manual vs captured splits visible.

## Limits / non-claims

- **No UI/browser/Arabic/responsive QA**; frontend not modified. This is HTTP wiring plus fixture tests only.
- **No scheduler/trigger** for policy delivery: `runOnce` is invoked only by explicit HTTP POST. Existing proactive scan scheduler untouched. No external channels, no auto-remediation; `auto_remediate`/`remediate_and_verify` remain refused.
- Policy `status`/`deliveries` are global (not project-filtered) at HTTP, matching the runner service; only `run` accepts project/finding scoping. Deliveries route returns the handoff's `{ deliveries }` wrapper.
- Design/variants item GETs keep `projectId` optional for compatibility with the existing routes; when present it is enforced strictly (including empty). A caller that omits it gets the service's id-only read. `templates` routes are global (templates have no project owner).
- Outcome capture returns 201 for both new and replayed batches (per handoff); clients must inspect `insertedCount`/`existingCount`. Joins/analytics windows reuse the service's 1000-record limits and lack of FX conversion/verification (service limits unchanged).
- No migration/schema change, no new dependency. `godot-parity` needed no route here; its pending gameStudio integration (builder parity strings, export exclude filter, query URL usage) remains with its owner.
- Not merged, rebased or pushed; merge/integration and full workspace verification are the Lead's steps.

## Files

- `apps/local-runtime/src/app.js` — import/instantiate `ProactivePolicyRunner`, helpers, route wiring above.
- `apps/local-runtime/test/v5-swarm-wiring-api.test.js` — 6 HTTP tests.
- `docs/implementation/workstreams/api-wiring.md` — this handoff.
