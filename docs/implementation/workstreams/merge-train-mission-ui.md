# W827 — Merge-train Mission view: read-only UI wiring

**Status:** BUILT · FIXTURE_TESTED · LIVE-LOCAL SMOKE — **not merged**, no full L4.
**Task:** WIRE-MERGE-TRAIN-MISSION-VIEW-UI P1 · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w827-mission-view-ui` · **Branch:** `swarm/wire-merge-train-mission-view-ui` ·
**Base HEAD:** `e3d06c629471899d19cf2804aa5cd6487b01ecf5` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/network;
synthetic tests and a bounded loopback live smoke only; no full L4; no pins/R01 edits.

## What landed

The existing **Settings → V7 Mission Control** card now contains a real, read-only
**Merge-train Mission view** section. It is not a new dashboard or a new navigation entry: it
uses the existing V7 Mission card, its search descriptor, its Refresh flow and its owner-only
surface. The only new control is one keyboard-accessible `Refresh` button.

Files (within this worker's exclusive scope):

- `apps/local-runtime/src/v3-client.js` — renderer, section, owner-session loader, click hook
- `apps/local-runtime/src/v3-style.css` — small `.v7mt*` block (theme tokens, logical properties)
- `apps/local-runtime/test/v7-mission-ui.test.js` — two appended flow tests in the existing VM harness
- `apps/local-runtime/test/w827-merge-train-mission-ui.test.js` — 12 pure renderer + static wiring tests
- `apps/local-runtime/test/w827-merge-train-mission-ui-live-e2e.test.js` — opt-in live Chromium smoke
- `reports/evidence/merge-train-mission-ui-r237/` — live-smoke JSON + 3 screenshots
- this document

No edits were made to `app.js`, `lifecycleIntegration.js`, `packages/shall-product/src/index.js`,
pins, R01, backend or provider code.

## Contract

From w826 (backend branch `swarm/wire-merge-train-mission-view-backend`, commit `0cba405a`;
not in this worktree at the time of writing):

```
GET /api/v1/v7/local-ci/merge-train/mission-view      (owner-only; anon 401, non-owner 403)
  200 -> { ok:true, schema:'shall.missionControl.mergeTrainView.v1', view: <W823 model> }
```

`body.view` is consumed, not the raw status. The UI validates the envelope (`ok===true`, envelope
schema, `view.schema === 'shall.missionControl.mergeTrainView.v1'`) and treats any missing or
mismatched schema as unavailable. It never calls `GET /merge-train/status` or any other
merge-train route itself. A `404` (route not yet wired) degrades only this section.

## Wiring

- `const V7_MERGE_TRAIN_MISSION_VIEW_PATH = '/api/v1/v7/local-ci/merge-train/mission-view'`
- `settingsV7MergeTrainUi` — separate state (`loaded/loading/loadedAt/requestSeq/blocked/view/error`),
  kept apart from `settingsV7MissionUi` so a 404 here never clears Mission Control/morning
  report/Night Shift state.
- `loadSettingsV7MergeTrainMissionView()`:
  1. **first** `if (!ownerSessionUiAllowed()) { ... return false; }` — no fetch. Local/legacy,
     pending, signed-out and positively identified non-owner sessions get an honest blocked note.
     (Same gate as Account security; the owner-only route requires a verified owner session.)
  2. one `api(V7_MERGE_TRAIN_MISSION_VIEW_PATH, { method:'GET', cache:'no-store',
     credentials:'same-origin', headers:{ accept:'application/json' } })` call.
  3. envelope/schema validation; errors are mapped by `v7MissionUiError` (401/403 owner,
     404 unsupported, 503 unavailable, other/network error). On error the view is cleared.
- Triggered only by (a) opening Settings (`loadSettingsV7Mission` → the card's existing Refresh
  path) and (b) the shared panel Refresh (same path) and (c) the section's own Refresh button.
  The section button calls `refreshSettingsV7MergeTrainMissionView()`; click is wired in
  `handleViewClick` via `data-v7mt-refresh`. No timer of any kind is added.
- Shared panel Refresh also triggers the three existing mission GETs, as before. The new route is
  deliberately **not** added to `V7_MISSION_LOAD_REQUESTS` (its pinned length stays 3).

## Rendering (all via `esc()`, no raw HTML)

`v7MergeTrainMissionViewHtml(view, { locale })` is a pure, dependency-light block in
`v3-client.js` between `// W827-MERGE-TRAIN-MISSION-VIEW-BEGIN` and `...END`; the pure tests slice
and evaluate that real source block.

Covered model fields:

| Model | Rendered |
|---|---|
| top level | state, reasonCodes, `readOnly:true` label + `readOnly:true`/`actionsAvailable:false`, schema/version/sourceSchema, projection time, diagnostics |
| `mode` | providerConfigured, missingProducers, mergeTrainGate, w781GovernedAlways (`w781-governed-always` literal), localCIGateMode, lifecycleEvidencePolicy, lifecycleEvidenceRequired, **compat-mode warning** + provider-missing alert |
| `queue` | digest, all countsByStatus (queued/integrating/integrated/conflict/rejected/unknown), total/returned queues + candidates, truncation notice, bounded candidates (id, commitShortSha, branch or `targetBranch` fallback, status, reason, stage, disposition, position, runId, findingCodes), optional bounded queue details |
| `composedReview` | required/exists/state, invalidReasons, latest.authorizationId, approvedAt, expiresAt, TTL remaining from the model only, queueDigestMatches, bounded candidateIds/count |
| `deliveryEvidence` | requiredForGovernedDelivery, state, invalidReasons, authorizationId/reviewAuthorizationId, approvedAt/expiresAt/TTL, latest state, queueDigestMatches, reviewAuthorizationMatches, candidateCount/ids, criterionMappingCount, negativeControlCount |
| `pendingSeals` | exposed=false ⇒ **unavailable, count unknown (not zero)** + reason codes; exposed=true ⇒ state, count, validCount, invalidCount, returned/truncated, structural-only warning, per-seal ids/times/validation text/codes |
| `lastRun` | trainId, status, stopReason, rounds, ciRuns, idempotent, at, duration (when present), merged/isolated/deferred/delivered/deliveryPending counts + bounded candidate-id lists, delivered rows, deliveryPending rows + reasons, candidate outcomes (disposition/reason/stage/runId/findingCodes), truncation flags, blockedRunCount, digest before/after, **evidenceGate verdicts** (available → pass/fail/not_evaluated/unknown counts; unavailable → explicit no-zero notice) |
| signals | alerts with severity text + code, blockers with severity/needed/routeId/count/reasonCodes/missingProducers, needed-route list (static text only), static ownerRoutes catalogue in a details element |
| diagnostics | codes, redactions, truncated |

Safety / accessibility details:

- All dynamic values pass `esc()`; hostile `<img onerror=…>` / quote / script payload tests ensure
  no raw markup, no inline handlers, no raw tokens/options/checks. Extra fields outside the
  whitelist (e.g. `options`, `checks`, `secret`, `token`, `authorization`) are never read.
- Only one `<button type="button">` exists in the section (`Refresh`); no form/link/anchor,
  approve/run/revoke control, or mutation path string is added. Static owner route text is
  plain `<code>` inside `<details>`; it is never a link or button.
- Status meanings are never colour-only: every state/severity badge contains its text label
  (tests strip all `class` attributes and still find `critical`/`warning`/`info`/`valid`).
- RTL/Arabic: the section uses the existing `currentLocale()` convention; visible labels have
  Arabic entries (`V7MT_AR`), the Arabic render sets `lang="ar" dir="rtl"`, technical codes are
  `<code dir="ltr">`, TTL values are `dir="ltr"`, and the CSS uses logical properties only.
- Missing fields/unknown shapes render "not reported"/safe empty states; `{}`/`null`/wrong schema
  returns an unavailable notice rather than throwing.

## Tests (synthetic, deterministic)

- `node --test apps/local-runtime/test/w827-merge-train-mission-ui.test.js` — **12/12 pass**
  (envelope fail-closed; happy governed view; compat/provider-missing; hostile escaping +
  secret/options redaction; missing/unknown fields; alert severity text; truncation; RTL Arabic;
  unavailable-not-zero + structural-only seals; TTL/evidence-gate/isolated/deferred/deliveryPending;
  static gate-before-fetch/no-store/no-mutation; loader unit gate).
- `node --test apps/local-runtime/test/v7-mission-ui.test.js` — **9/9 pass** (7 pre-existing +
  2 W827 flow tests: owner-session gate/no request for local/non-owner; real owner load/render,
  single Refresh-button GET, keyboard, section-local 404/missing-schema degradation + recovery;
  the existing three mission GETs/state are untouched).
- 99/99 pass across `v62-settings-registry`, `v65-settings-registry`, `v65-settings-ux`,
  `v65-rtl-settings-ui`, `v65-sidebar-model`, `v65-sidebar-ui`, `v701-sidebar-roving-scope`,
  `v64-account-ui`, `v10-r02-account-security-ui`, `v7-controls-ui`.
- 61 pass / 4 skipped across the other mission/settings selector-referencing UI suites
  (`s02-approval-panel-ui`, `v10-pwr-readonly-ui`, `v7-approvals-ui`, `v7-remote-ui`,
  `v7-routing-ui`, `v7-schedules-ui`, `v10-help-hooks-expansion`,
  `v10-h08-help-ui-inventory`, ...). One expected **pin drift** failure in that
  group (`v10-h08-help-ui-inventory-validation.test.js`) — see below. Across all six
  pin/audit files listed below, 7 tests fail with the old v3-client digest.

### Pin drift (do not edit; W678 later)

Because `v3-client.js` grew and its sha256 changed, these existing pin/audit tests fail at this
HEAD until the W678 pin refresh. No pin/R01 file was edited in this task:

- `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js`
- `apps/local-runtime/test/v10-help-new-ui-triggers.test.js`
- `apps/local-runtime/test/v10-qa01-faultlab-wiring-independent-audit.test.js`
- `apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js`
- `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js`
- `apps/local-runtime/test/v7-help-pwr-v144.test.js`

`v3-client.js`: 35,363 lines / 2,973,343 bytes / `bcb37fbc…0510f` at base →
35,910 lines / 3,016,237 bytes / `cf8c6f58bb5d66e62365369fff0c7080dbfab1b01943f0b273d7db182b251d85`
with this change. `v3-style.css`: 2,481 lines → 2,498 lines.

## Live local smoke (bounded, synthetic, no L4)

`apps/local-runtime/test/w827-merge-train-mission-ui-live-e2e.test.js` is opt-in
(`SHALL_W827_MERGE_TRAIN_UI_E2E=1`). It starts a temp in-memory runtime + fresh temp data dir +
dynamic loopback port + the existing gated loopback test IdP, signs in as a real owner, opens
Settings → V7 Mission Control with real Chromium, and intercepts only the new mission-view GET
with a synthetic W823 projection (route not in this worktree until w826 merges). It asserts:

- one same-origin **GET** on Settings open; section state `ready`, `Read-only`, one `Refresh`
  button (id `v3-v7mt-refresh`, type `button`), candidates `cand_q`/`cand_c`/`cand_a`, seal
  structural-only text; synthetic `options` never appears in DOM;
- keyboard Enter on focused Refresh → exactly one further GET; all requests GET/JSON/same-origin;
  no merge-train mutation endpoint requested;
- Arabic/RTL switch + refresh renders `lang="ar" dir="rtl"`, `للقراءة فقط`, Arabic labels;
- 390×844 mobile: `#v3-view` overflow 0, document overflow 0, section overflow 0, card width 366
  ≤ 390 viewport.

Result: **PASS** (2.9s; 3 GET requests; 0 page errors; only baseline 503 `/api/v1/updates/status`
console/server noise). Evidence:

- `reports/evidence/merge-train-mission-ui-r237/live-smoke.json`
- `reports/evidence/merge-train-mission-ui-r237/desktop-1440-merge-train-view.png`
- `reports/evidence/merge-train-mission-ui-r237/desktop-1440-merge-train-view-rtl-ar.png`
- `reports/evidence/merge-train-mission-ui-r237/mobile-390-merge-train-view-rtl-ar.png`

> The live smoke uses a Playwright route fulfilment because the w826 route is not merged into
> this worktree. Until w826 lands, the existing `v7-mission-ui-live-e2e.test.js` will record one
> extra 404 `/api/v1/v7/local-ci/merge-train/mission-view` on settings-open (the UI handles it as
> a section-local "unsupported" notice). After the lead merges w826, rerun with the real route.

## Remaining / residual

1. **Integrator merge** of w826 backend route (`0cba405a`) with this branch, then one real-route
   smoke (the live test's route fulfil can be dropped/kept as a synthetic fallback).
2. **Pin refresh (W678):** v3-client sha/bytes/lines and any evidence pins listed above; no
   pins/R01 edited here.
3. Pending seals without server data still show `unavailable`, count unknown (not zero);
   evidence-gate verdicts without run summaries remain `unavailable` (no fabricated zeros).
   The server (w826) fills these when persisted data exists.
4. No full L4, no action flows (review/run/delivery-evidence) were added — by design.

## W829 follow-up — real-route live evidence (2026-12-26)

Residual 1 above is closed by **W829** (`w829-merge-train-mission-ui-real-live.md`): at HEAD
`e9bf83cc` the W826 route is in the runtime, and the new opt-in live Chromium suite uses the
**real** mission-view route (no Playwright route fulfilment) with a seeded governed fixture.
Evidence: `reports/evidence/merge-train-mission-ui-real-r238/` (`live-smoke.json`,
`backend-view.json`, desktop EN/AR + mobile AR + non-owner + negative-control screenshots,
`negative-control.json`). See the W829 document for exact assertions, counts and limits.
