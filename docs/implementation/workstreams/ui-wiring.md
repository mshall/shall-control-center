# V5 swarm UI wiring — v3-client shell

**Worker:** worker-10 · **Branch:** `swarm/ui-wiring` · **Date:** 2026-12-21
**Scope edited:** `apps/local-runtime/src/v3-client.js`, new
`apps/local-runtime/test/v5-swarm-wiring-ui.test.js`, optional
`scripts/qa/v5-swarm-ui-smoke.mjs`, `reports/evidence/v5-swarm-ui-*`,
`reports/screenshots/v5-swarm-ui-*`, this handoff.

**Status:** BUILT · STATIC_TESTED · BROWSER_FIXTURE_TESTED (client only; API routes
are supplied by the Lead's parallel wiring and were not edited here).

## What is wired

The existing v3 shell now exposes the six service increments through concise
owner-triggered controls. No new client dependency, global state store, CSS file
or navigation item was added. `openModal()` gained an opt-in `wide` layout
(`min(920px, 96vw)`); existing default-width modals are unchanged.

### Context Graph

| Control | Selector / handler | API |
| --- | --- | --- |
| Preview next index | `[data-graph-preview]` → `previewGraphIndex()` | `GET /api/v1/context-graph/preview?projectId=…&mode=incremental\|full` |
| Mode selector | `#graph-index-mode` (`incremental` default, `full`) | read by index/preview handlers |
| Index project | `[data-graph-index]` (existing marker preserved) | `POST /api/v1/context-graph/index` with `{ projectId, mode }` |
| Preview modal close | `#graph-preview-close` | — |

`loadGraph()` performs a read-only incremental preview alongside the existing
summary/nodes/edges calls and shows `up to date` / `out of date` plus node/edge
counts and changed-source count. `openGraphPreviewModal()` shows `changes.nodes`
and `changes.edges` (`created/updated/unchanged/revived`), stale counts, changed
sources and per-source rows. `previewIndex` failures are caught so the existing
graph view still renders with a "preview unavailable" badge. Copy now says
**"Last content write"** rather than implying `summary.lastIndexedAt` is the last
index run. Index toast includes created/updated/unchanged node and edge counts.

### Startup Templates

| Control | Selector / handler | API |
| --- | --- | --- |
| Starter files per template card | `[data-template-scaffold="<template-id>"]` → `templateScaffold(id)` | `GET /api/v1/templates/:id/scaffold?projectName=…` |
| Download scaffold JSON | `#template-scaffold-download` | `GET /api/v1/templates/:id/scaffold/export?projectName=…` |
| Close | `#template-scaffold-close` | — |

The action prompts for an optional project name (cancel aborts; blank uses the
service default), then opens a wide modal with project/package/version,
file count/bytes, digest, `writes: none`, `sideEffects: none`, and the explicit
banner **"Preview only — no repository or files were written."** Each file is a
collapsed `<details>` with an escaped path, byte count and escaped `<pre>`
content. The download fetches the deterministic export and saves
`<packageName>.scaffold.json` via Blob; the filename is sanitized.

### Design Studio

| Control | Selector / handler | API |
| --- | --- | --- |
| Export CSS per system card | `[data-design-css="<system-id>"]` → `openDesignCss(id)` | `GET /api/v1/design/systems/:id/tokens/css?projectId=…` |
| CSS modal actions | `#design-css-copy`, `#design-css-download`, `#design-css-close` | copy/download use returned `css` only |
| Compare with… | `[data-design-compare="<system-id>"]` → `openDesignCompare(id)` | picker is built from the loaded same-project systems |
| Compare picker | `#design-compare-against` | target system id |
| Compare tokens | `#design-compare-run` | `GET /api/v1/design/systems/:id/tokens/diff?against=<id>&projectId=…` |
| Diff result | `#design-compare-result`, close `#design-compare-close` | — |

The CSS modal shows `counts.tokens/emitted/skipped/warnings` and light/dark
declaration counts, escaped CSS (or "Nothing emitted — no CSS declarations were
generated."), and escaped skipped/warning entries with type, name, CSS name,
theme, reason and detail. Copy uses `navigator.clipboard.writeText(css)` and
download uses a `text/css` Blob; CSS is never injected into a page style element.
The diff modal shows added/removed/changed/unchanged totals, before/after token
counts, a no-changes state, per-status metric rows, missing evidence, metadata
changes and the `sourceDiff.performed === false` notice. Copy states token-level
CSS export/snapshot diff only, not a screenshot or visual regression.

### Proactive policy delivery

| Control | Selector / handler | API |
| --- | --- | --- |
| Policy delivery… | `[data-proactive-policy-open]` → `openProactivePolicyModal()` | — |
| Authorized policies (only these three) | `#proactive-policy-notify`, `#proactive-policy-recommend`, `#proactive-policy-create-backlog` | POST `authorizedPolicies` is built from these checkboxes |
| Limits | `#proactive-policy-max-deliveries` (0–100), `#proactive-policy-min-severity` (`low/medium/high/critical`), `#proactive-policy-max-age-days` (blank or 1–365) | body `limits: { maxDeliveries, minSeverity, maxAgeDays }` |
| Dry run / run | `#proactive-policy-dry-run` → `runProactivePolicy(true)`, `#proactive-policy-run` → `runProactivePolicy(false)` | `POST /api/v1/intelligence/policies/run` |
| Result / close | `#proactive-policy-result`, `#proactive-policy-close` | response run record rendered inline |
| Audit status / deliveries | loaded by `loadIntelligence()` | `GET /api/v1/intelligence/policies/status`, `GET /api/v1/intelligence/policies/deliveries?limit=20` |

The modal is project-scoped, refuses to open without `state.projectId`, defaults
all policy checkboxes to unchecked, and never renders a remediation option or
control. `collectProactivePolicyBody()` validates at least one authorized policy,
integer limits and the allowed min-severity values before POST; the service
remains authoritative. Every body is `trigger: 'manual'`, `actor: 'owner'` and a
boolean `dryRun`. The Proactive view shows runner totals, the latest run, recent
runs and recent delivery audit entries (policy/channel/outcome/reason/ids) with
the explicit note that the audit is runner-wide while runs here are
project-scoped. The scan button/loader never calls `/policies/run`; there is no
background or scheduled invocation in this client.

### Variants (read-only views, no Adopt button)

| Control | Selector / handler | API |
| --- | --- | --- |
| Preview | `[data-variant-preview="<group-id>"]` → `openVariantPreview(id)` | `GET /api/v1/variants/groups/:id/preview?projectId=…`; close `#variant-preview-close` |
| Diff | `[data-variant-diff="<group-id>"]` → `openVariantDiff(id)` | `GET /api/v1/variants/groups/:id/diff?baseVariantId=…&candidateVariantId=…&requiredMetrics=…&projectId=…` |
| Diff controls | `#variant-diff-base`, `#variant-diff-candidate`, `#variant-diff-metrics`, `#variant-diff-run`, `#variant-diff-result`, `#variant-diff-close` | selects use the loaded group's variants; candidate defaults to the recorded selection, base to another variant |
| Readiness | `[data-variant-readiness="<group-id>"]` → `openVariantReadiness(id)` | `GET /api/v1/variants/groups/:id/adoption-readiness?projectId=…`; close `#variant-readiness-close` |
| Worktree plan | `[data-variant-plan="<group-id>"]` → `openVariantWorktreePlan(id)` | `GET /api/v1/variants/groups/:id/worktree-plan?projectId=…&repositoryId=…&worktreeRoot=…` |
| Plan controls | `#variant-plan-repository`, `#variant-plan-root`, `#variant-plan-refresh`, `#variant-plan-close` | refresh re-fetches the read-only plan and re-renders the modal |

Preview shows recorded source/worktree/preview state, evidence counts, required
and missing metrics, and escaped `gaps[]`, with the callout **"Recorded evidence
only — no browser preview was executed or verified."** Diff shows all status
counts, per-metric status/text and `delta`/`better` only for `compared`, missing
evidence, metadata changes, runtime-check/source-diff notices, and never computes
an aggregate winner. Readiness shows status, target, required metrics/source,
checks table, blockers, warnings, manual steps marked **human · not executed**,
and the plan digest, with the **human-led only / not merge approval** callout.
The worktree plan shows suggested branch/path, recorded collision conflicts,
blockers/warnings, commit/preview caveats and the explicit **"Suggestion only —
nothing created; filesystem/git not checked."** notice. There is no Adopt,
Merge or Create button, no adopt/merge request and no mutation handler; all four
views use GETs only. The existing Compare button and its JSON view remain.

### Outcome Economics

| Control | Selector / handler | API |
| --- | --- | --- |
| Provenance badges | `[data-usage-provenance="manual\|captured"]` in `outcomeProvenanceBadge(u)` | reads `u.provenance.mode`/`captured` |
| Captured details | `outcomeProvenanceDetailsHtml(u)` | source kind/reference/line, optional URL, amount/currency, conversion evidence, captured time |
| Capture source | `[data-outcome-capture-new]` → `openOutcomeCaptureModal()` | `POST /api/v1/outcome-economics/usage/capture` |
| Capture fields | `#outcome-capture-source-kind` (`provider_usage_export/provider_invoice/owner_statement`), `#outcome-capture-source-ref`, `#outcome-capture-source-url`, `#outcome-capture-currency`, `#outcome-capture-captured-at`, `#outcome-capture-evidence` | batch fields |
| Structured row | `#outcome-capture-line-ref`, `#outcome-capture-prompt-id`, `#outcome-capture-row-cost-class`, `#outcome-capture-amount`, `#outcome-capture-amount-usd`, `#outcome-capture-conversion-evidence`, `#outcome-capture-allocation-method`, `#outcome-capture-agent`, `#outcome-capture-provider`, `#outcome-capture-model`, `#outcome-capture-role`, `#outcome-capture-task-type`, `#outcome-capture-tokens-in`, `#outcome-capture-tokens-out`, `#outcome-capture-duration-ms`, `#outcome-capture-retry-count`, `#outcome-capture-row-evidence`, `#outcome-capture-recorded-at` | one structured row |
| Additional rows / actions | `#outcome-capture-extra-rows` (JSON array), `#outcome-capture-save`, `#outcome-capture-close`, `#outcome-capture-result` | parsed client-side then sent as `rows` |

The capture modal never fetches provider data, invents FX or silently fills
amounts: monetary fields are omitted for `unavailable` rows, and missing values
stay missing. It displays inserted/existing counts after acceptance and shows a
`Capture blocked` message with the service error (including replay conflicts) in
`#outcome-capture-result`; the service/API remains authoritative for all
validation. The existing record-usage modal is unchanged.

`loadOutcomes()` renders the new provenance summary and joins without breaking
older responses: `a.usage.provenance` summary when present, attribution tables for
`a.joins.attribution.byModel` and `.byProvider` (outcomes, usage records, tokens,
records without token counts, retries, paid cost, paid per verified outcome,
manual/captured split), and the workflow join (`workflow.outcomes`,
`workItems`, `cohorts`, `items`, `missing`, `basis`) plus join limitations.
Null paid-per-outcome values and missing rates are shown as `—` (never `$0`);
subscription/local estimates remain separate and the group-level/not-causal copy
is explicit. Captured usage cards show their provenance details, manual cards do
not get fabricated source fields.

## Safety and escaping

- All new service-controlled strings are interpolated through the existing
  `esc()` before HTML insertion; the only raw HTML is static markup and static
  copy. File contents, CSS text, diff values, comments, names, reasons, errors,
  titles, IDs and labels are escaped.
- Downloaded CSS/JSON goes through `downloadBlobText` (Blob + object URL) with
  sanitized filenames; copy uses clipboard text. No `eval`, inline handler or
  stylesheet injection is introduced.
- The proactive runner is manual, project-scoped, opt-in per policy, bounded,
  and cannot run from the scan path or on load. The three executable choices are
  hard-coded to `notify`, `recommend`, `create_backlog`.
- Variants surfaces are GET-only and expose no adopt/merge/create control or
  endpoint. Outcome capture sends caller-entered facts only.
- `openModal()` now resets the box width on every open (wide modals opt in), so
  a prior wide modal cannot leak layout into a later default modal.

## Verification

Run from the worktree root unless `cd` is shown:

```bash
node --check apps/local-runtime/src/v3-client.js
cd apps/local-runtime
node --test test/v5-swarm-wiring-ui.test.js
node --test test/v5-swarm-wiring-ui.test.js \
  test/v5-context-graph-api.test.js test/v5-templates-api.test.js \
  test/v5-design-studio-api.test.js test/v5-product-api.test.js \
  test/v5-variants-api.test.js test/v5-outcome-economics-api.test.js \
  test/app.test.js
cd ../..
node scripts/qa/v5-swarm-ui-smoke.mjs
```

Results on Node v24.15.0 / Chrome headless:

- `node --check`: OK.
- New `v5-swarm-wiring-ui.test.js`: **8/8 pass** — 8 static tests covering all
  six features, API paths/body markers, handlers, escaping assertions, no Adopt
  button, no auto-remediation option and preserved existing markers.
- Relevant existing runtime regressions + new UI test: **33/33 pass** (the 25
  existing API/app tests are unchanged and pass).
- Full `apps/local-runtime` suite (`node --test test/*.test.js`): **131/131
  pass**, 0 fail.
- Optional browser smoke: **PASS 7 check groups**, **46 fixture API requests**,
  **1 prompt dialog**, **0 page errors**, **0 missing fixtures**, plus a
  **390×844** viewport check with no document-level horizontal overflow.
  Fixtures intentionally inject `<img src=x onerror="window.__uiPwned=1">` into
  labels, files/CSS/diffs, finding titles/reasons and captured references; the
  browser test asserts no injected image is created and `window.__uiPwned` stays
  unset. It also verifies the scaffold download filename/content, the capture
  POST payload and inserted/existing/conflict display, the proactive dry-run/run
  bodies, and all four variants views' callouts/blockers/warnings/no Adopt
  control.
- Evidence: `reports/evidence/v5-swarm-ui-browser-qa.json` and nine
  `reports/screenshots/v5-swarm-ui-*.png` (template scaffold, design CSS/diff,
  proactive policy, variants preview/readiness, outcomes joins/capture, mobile
  outcomes).

The browser smoke uses the existing runtime only to serve the static shell
(`createApp({ dbPath: ':memory:', autoStartScheduler: false })`), and intercepts
`/api/v1/**` with synthetic fixtures. It loads Playwright-core from
`PLAYWRIGHT_CORE` or the pre-existing `/tmp/shall-v3-visual/node_modules/playwright-core/index.mjs`;
no package or lockfile was changed. It is a client-fixture smoke, not a live API
integration test.

## Integration notes and limits

- **API routes are assumed from the handoffs and are not in this branch's
  `app.js`.** The Lead must merge the corresponding API wiring for the buttons
  to work against the real runtime. Static tests lock the client to the
  handoff paths; the browser smoke proves the client behavior with fixtures only.
- No schema, migration, service, shared docs, README, `app.js` or product module
  was edited.
- Active Proactive policy status/deliveries are runner-wide because the handoff
  routes expose no project filter. Runs created here carry `projectId`; the UI
  labels the audit as runner-wide.
- Outcome capture exposes one structured row plus an optional JSON array rather
  than a dynamic multi-row builder. The JSON array is parsed client-side and
  still validated by `captureUsageBatch`; no claims of provider ingestion/FX.
- Design compare picker lists the currently loaded same-project systems only
  (no archived snapshot selector). Context Graph preview auto-loads on view load
  and gracefully shows "preview unavailable" if the route is absent; Proactive
  audit also degrades to an unavailable note if its routes are absent.
- No live-provider, real-browser rendering, screenshot/RTL/Arabic or axe audit
  was performed; the fixture smoke covers desktop 1280×900 and one 390×844
  viewport overflow check. No merge/rebase/push was performed by this worker.

## Files changed

- `apps/local-runtime/src/v3-client.js` — all six UI surfaces and handlers.
- `apps/local-runtime/test/v5-swarm-wiring-ui.test.js` — new static assertions.
- `scripts/qa/v5-swarm-ui-smoke.mjs` — optional fixture browser smoke.
- `reports/evidence/v5-swarm-ui-browser-qa.json` — smoke report.
- `reports/screenshots/v5-swarm-ui-*.png` — synthetic QA screenshots.
- `docs/implementation/workstreams/ui-wiring.md` — this handoff.
