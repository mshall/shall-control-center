# V7 Mission Control UI — owner-only Settings surface for Mission Control, morning report and Night Shift

**Status:** BUILT · VM_TESTED · LIVE_E2E_TESTED (opt-in signed-in Chromium against a temp runtime + loopback IdP + real w223 routes) — **not merged, not pushed**.
**Worker:** w227-mission-ui · **Branch:** `swarm/v7-mission-ui` · **Base:** `2b6df23` · **Worktree:** `.worktrees/worker-227-mission-ui`
**Timeline:** tree `tree-5b69afa374319480` · tasks `d1-mission-control`, `c1-budgets-approvals`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0

**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | +1054 / −14: additive V7 Mission Control Settings card, fourth additive sidebar group/nav (`data-v7-mission-nav`), own search descriptor/flag, 3-route loader, Mission Control rows/summary/runtime approvals, morning report sections, Night Shift status/preview/start/decide/tick/stop/reconcile/resume, client-side row filters, fail-closed states and real-route refresh |
| `apps/local-runtime/src/v3-style.css` | +18: token-only V7 Mission layout, checkbox/textarea/overflow-wrap rules, ≤620px single-column rules |
| `apps/local-runtime/test/v7-mission-ui.test.js` | **NEW** — 7 Node VM tests on the real client/CSS with mocked fetch, real w223 route paths and w223-shaped payloads |
| `apps/local-runtime/test/v7-mission-ui-live-e2e.test.js` | **NEW** — 1 opt-in Chromium E2E (`SHALL_V7_MISSION_UI_E2E=1`) using signed-in owner auth, temp in-memory runtime, loopback IdP, real w223 routes and seeded goals/evidence/approvals/v7 state |
| `reports/evidence/v7-mission-ui-live-e2e.json` | live E2E evidence (`ok: true`, checks, dialogs, screenshots, baseline count) |
| `reports/screenshots/v7-mission-ui-*.png` | 5 desktop 1440×900 + 2 mobile 390×844 live Chromium screenshots |
| `docs/implementation/workstreams/v7-mission-ui.md` | this handoff |

**No `app.js`, backend route, migration, `v7Orchestration.js`, `missionControl.js`, `nightShift.js`, `v7-controls-ui`/`v7-context-backup-ui` test or w223-owned file was edited.** Only additive client helpers/DOM attributes were added; the existing w202/w220/w224 selectors, IDs, arrays, counts and pinned texts are preserved.

---

## 1. What the user gets

**Settings → V7 Mission Control** is a full-width supplemental card (`data-settings-card="v7-mission"`, `id="v3-settings-v7-mission"`), its own sidebar group (`data-v7-mission-nav-group="v7-mission"`) and one nav button (`data-v7-mission-nav="v7-mission"`), placed directly after the w224 V7 Data & Memory card. It is searchable by its own descriptor (`v7 mission`, `mission control`, `morning report`, `night shift`, `approvals`, `decisions`, `verified`, `blockers`, `spend`, plus Arabic keywords). It uses its own attribute namespace (`data-v7m-*`).

> **w202/w220/w224 compatibility:** `SETTINGS_SEARCH_SECTIONS` stays 15, `SETTINGS_NAV_IDS` stays 20, `SETTINGS_PANEL_IDS` stays 3, `[data-settings-nav]` stays 20, `[data-v7-settings-nav="v7-controls"]` stays 1, `[data-v7-data-nav="v7-data"]` stays 1, `[data-v7-mission-nav="v7-mission"]` is 1. V7 Mission is **not** in those arrays. It adds `v7MissionMatch` to `filterSettingsSections` and its own attribute `data-v7-mission-nav`; the w220/w224 attributes are untouched. Existing pinned search strings stay identical (`v7 controls` / `v7 data` → `1 matching settings panel`, `v7 data` nav → `1 of 21 matching`, `logo motion` → `1 of 15 sections`, `sharing`/`capture` → `1 of 16 sections`, unmatched text). The mission descriptor deliberately avoids the words `controls` and `data` so old queries do not hit it (covered by tests).

`settingsNavHtml` additionally computes the additive group's visible/current state; `updateSettingsNavActiveDom`, `setSettingsActiveNav`, `settingsAnchorForId`, `selectSettingsNav` and the Settings scroll spy include `v7-mission`. Selecting its nav entry scrolls to + focuses the card and keeps `aria-current="true"` across re-renders; default Account current is preserved.

### Owner-only note

The card always shows an owner-only note. `ownerOnlyUiAllowed() === false` (a positively identified signed-in non-owner) skips **all** V7 Mission requests and shows a blocked note with no forms. Any 401/403 response clears every section and shows the same blocked owner state; no stale rows, report, Night Shift form or preview stay visible.

---

## 2. Routes actually used (all existing w223 owner routes)

| UI action | Request |
|---|---|
| Open Settings / Refresh (on-demand only; **no timer**) | `GET /api/v1/v7/mission-control`, `GET /api/v1/v7/morning-report`, `GET /api/v1/v7/night-shift/status` (3 parallel GETs) |
| Preview Night Shift (read-only, never writes state) | `POST /api/v1/v7/night-shift/preview` `{config, tasks}` |
| Start Night Shift | `POST /api/v1/v7/night-shift/start` `{config, tasks, hostReadiness, previewDigest, explicitStart:true}` after an explicit checkbox **and** a native confirm that names the digest |
| Tick clock-driven state | `POST /api/v1/v7/night-shift/tick` `{}` |
| Stop active session | `POST /api/v1/v7/night-shift/stop` `{}` after a native confirm |
| Decide a pending Night Shift task approval | `POST /api/v1/v7/night-shift/decide` `{taskId, decision:'approved'|'rejected', digest}` after a native confirm naming the exact task digest |
| Reconcile in-flight tasks after restart | `POST /api/v1/v7/night-shift/reconcile` `{outcomes:[{taskId, outcome, actualCostMinor}]}` after a native confirm |
| Resume a stopped session | `POST /api/v1/v7/night-shift/resume` `{explicitReauthorize:true, reconciliation:[{taskId, outcome, actualCostMinor}]}` after a native confirm |

No new backend route, path parameter, actor/owner/tenant/grant field, optimistic local mutation or fake state was added. Every successful or failed mutation awaits a fresh 3-GET reload before the UI reflects state; failed actions leave the server state unchanged and paint the refreshed state plus the real error. A mutation 2xx payload is validated too (unexpected shape = action failed). A failed refresh clears only that section's previous data.

### Fail-closed states

- **401 / 403** → whole-card owner-only blocked state; all section data, preview and reconciliation forms cleared; no forms.
- **404** → per-section `unsupported`; section data cleared, its controls gone, other healthy sections stay.
- **503** → per-section `unavailable`; section data cleared; other healthy sections stay.
- **Malformed / unexpected 200 payload** → per-section `invalid`; never rendered as values (`mission` requires schema + rows + summary, `report` requires schema + all sections, `nightShift` requires `started` + `signals`/`auditTail` and, when started, `tasks`/`window`/`counts`).
- **Network failure** → per-section unreachable message; no stale data.
- **A fresh 200 refresh recovers** and clears section errors.
- Non-owner: zero V7 Mission requests sent.

### No optimistic fake / refresh model

- `settingsV7MissionUi` starts unloaded; loading shows honest per-section placeholders (`data-v7m-loading="mission"|"report"|"nightShift"`). Forms/preview appear only after their real GETs succeed.
- No polling timer. `loadCurrentView` (Settings) and `openAccountSettings` call `loadSettingsV7Mission(...)`; Refresh uses the same loader. Static + VM tests assert the mission block contains no `setTimeout`/`setInterval` and no timer is added.
- Manual refresh reads only the three GETs; it preserves Night Shift form drafts and the client-side filter draft.

---

## 3. Rendered content (only fields the routes expose)

| Section | Content |
|---|---|
| Mission Control summary | authorized row count, rows needing action, pending owner decisions, running agents, completed/fully-verified goals, stale/offline counts, **verified % (weighted)** with `verifiedWeight / totalWeight`, `criteriaVerified / inScopeCriteria`, failed/skipped/excluded counts and `unmeasuredRows`; by-state chips; spend per currency in minor units (measured / estimated / included / known total / unknown records, `complete` honesty — unknown is never zero); generatedAt / timezone / viewerId / schema / lastActivityAt |
| Mission Control rows | each authorized row: state badge, priority, Needs action badge, goal title + id, **weighted verified % + weight/criteria math** (or `not measured` when `measuring=false`), current task/id, running agents (name/id/current task), **blockers** + blocker step id (or `none reported`), **spend** per currency in minor units, **next action** + step id, needs-action reason codes, pending decision count, last activity/stale/offline, workspace/project ids, runtime deep link **as code text only** |
| Row filters (optional, client-side) | text query over loaded authorized rows, state select, Needs-action checkbox, truthful `Showing X of Y authorized rows` count, Clear filters. No request; the runtime summary above remains for the full loaded response and says so. |
| Runtime context & pending approvals | additive `runtime` block: owner userId/accountId, budget (available/code, currency, revision, complete, totals/outstanding/limits/scopes), watchdog counts/last error, emergency active count, Night Shift summary, source counts; **pending approvals are read-only**: each row shows **Account** (`requestedBy`, or `not recorded`), **Operation**, **Impact** (`scope:scopeId`, linked goal/step or `not linked — never widened`, plus `impact detail/cost: not recorded — ApprovalService persists only the payload hash`), expiry, payload sha256. Legacy approvals inbox decision route is not called. |
| Morning report | window since→until, timezone, generatedAt/viewerId; counts (finished, evidence, changed, failed, skipped, costRecords, inFlight, ownerDecisions); full-scope weighted verified %; **cost in window** per currency in minor units (complete/incomplete + unknown); **pending owner decisions** grouped by urgency (not window-bound; expired count noted), each showing title, **Account** (`requestedBy`), **Operation**, **Impact** (`detail` + cost, where a missing cost is called out as not recorded — never invented), goal/step, exact `stepHref`, expiry; **finished**, **evidence**, **failed**, **skipped**, **changed** and **in-flight** sections, each with an explicit honest empty state |
| Night Shift status | idle message or stored session: status, at, revision, sessionId, stateKey, dispatchOpen + dispatchBlockedReason, window (timezone, startLocal/endLocal, startAt, endAt, expiryAt, expiryReason, phase), task counts, budget (currency, max/spent/reserved/committed/remaining minor units, overBudget, unknown costs), pending reconciliation gate, stop record, expiry, task list (id/title/status/category/requiresApproval/estimate/reservation/approval/lastError/blockedReasons), checkpoint signal count, audit tail (`<details>`) |
| Night Shift pending approvals | per pending approval: task title/id, category/tools, estimatedMaxMinor, project, requestedAt, **exact task digest**; Approve / Reject buttons with a confirm naming the digest (decisions go only to the Night Shift ledger — not inserted into the legacy inbox) |
| Night Shift preview form | structured fields: workspace id, selected project ids, allowed tools, window timezone/start/end, maxSpendMinor, currency, maxRetries, maxParallelism, maxConsecutiveFailures stop rule, notificationExceptions, **tasks JSON textarea** plus an accepted-task-fields help `<details>`. Sends the documented `owner` sentinel as `config.ownerId` (the server normalises it to the authenticated owner) and never an actor. Invalid/missing inputs send nothing. |
| Night Shift preview result | ready/not-ready badge, previewDigest, blockers, warnings, window, host readiness (ready, checkedAt, hostId, per-check ok/detail, blockers), plan counts, max/estimated spend, currency, withinBudget, planned tasks (id/title/status/category/estimate/requiresApproval/blockedReasons/digest prefix). **Start is only offered when `ready === true`**; it requires ticking `#v3-v7m-start-explicit` and then confirming a dialog that names the digest. |
| Night Shift reconciliation / resume | when the runtime reports in-flight tasks / a pending restart reconciliation: one row per in-flight task with outcome select (`succeeded|failed|requeue|cancelled`) and actualCostMinor input; **Reconcile** only when `pendingReconciliation` exists; **Resume** only when status is `stopped`; both build only the documented body fields, require valid integer costs for every in-flight task, and confirm first. Resume sends `explicitReauthorize:true`. |

### Start / digest / preview rules

- Any edit to a Night Shift form field or the tasks JSON **invalidates the preview snapshot + digest** (`preview=null`, `previewInput=null`) so a stale digest can never be submitted; preview again.
- Start sends the exact previewed `{config, tasks}` snapshot **plus the `hostReadiness` observation returned by that preview**, the preview's `previewDigest` and `explicitStart:true`. It does not re-read the form. It never sends an `actor`.
- When the runtime has a `v7NightShiftHostReadiness` seam configured, the server's own readiness observation wins and may change between preview and start; the server then answers **409 `nightshift/preview-mismatch`**, which the card shows (`Action failed … preview-mismatch`), keeps the previous real status, and then re-reads the three GETs. Preview again.
- Start validates the returned payload (`started:true`, `status` string); unexpected 2xx = action failed.
- Decision is digest-bound to the approval list from the last real status GET; wrong/absent digest or absent approval sends nothing.

### Confirmation dialogs (native `confirm()`, cancel sends nothing)

Start (plus explicit checkbox) · Stop · Approve task · Reject task · Reconcile in-flight tasks · Resume with explicit re-authorization. Reconcile and Start **do not** silently proceed when cancelled. Tick has no write beyond clock-driven materialisation (expiry/skips/completion), still requires an explicit button click, and its notice says no dispatch happened.

---

## 4. Verification

| Command (from the worktree) | Result |
|---|---|
| `node --check apps/local-runtime/src/v3-client.js` / the two new tests | pass |
| `node --test apps/local-runtime/test/v7-mission-ui.test.js` | **7 tests, 7 pass, 0 fail** |
| Combined settings/V7 VM run: `v7-mission-ui`, `v7-controls-ui`, `v7-context-backup-ui`, `v65-settings-ux`, `v65-rtl-settings-ui`, `v64-capture-routes`, `v64-shares-ui`, `v65-settings-registry`, `v65-models-marketplace`, plus the 3 opt-in live E2E files (default-skipped) | **75 tests, 72 pass, 0 fail, 3 skipped (opt-in)** |
| `SHALL_V7_MISSION_UI_E2E=1 SHALL_V7_MISSION_UI_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V7_MISSION_UI_E2E_EVIDENCE=reports/evidence/v7-mission-ui-live-e2e.json node --test --test-reporter=spec apps/local-runtime/test/v7-mission-ui-live-e2e.test.js` | **1 test, 1 pass, 0 fail**; Chromium 161.0.8219.4; 7 screenshots; evidence `ok: true`; 0 page errors; only baseline updates 503s (2) |
| Regression: w220 live E2E `SHALL_V7_CONTROLS_UI_E2E=1 …` (temp output paths) | **1 pass** after this change |
| Regression: w224 live E2E `SHALL_V7_CONTEXT_BACKUP_UI_E2E=1 …` (temp output paths) | **1 pass** after this change |
| Regression: v65 settings live E2E `SHALL_V65_SETTINGS_UX_E2E=1 …` (temp output paths) | **1 pass** after this change |
| `npm test` (all workspaces) | **exit 0**, 2335 tests · 2298 pass · 37 skipped · 0 fail · 0 cancelled · 0 todo; `@shall/local-runtime` block 1135 tests · 1100 pass · 35 skipped · 0 fail |
| `node scripts/secret-scan.mjs` (after staging the new files) | see the commit record / final line below |

The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamp churn from an existing test); it was reverted with `git checkout --` and is not part of the commit.

### What the 7 VM tests cover

1. **Static** — all real w223 route strings, additive card/nav/group IDs, canonical 15 / legacy 20 / supplemental 3 unchanged, mission not in pinned arrays, no timer/intervals, no `/api/v1/approvals` call, no `data-settings-section="v7-mission"`, token-only responsive CSS with no hex / url / @import.
2. **Nav/search** — grouped `data-v7-mission-nav-group`, 20 legacy + V7 Controls + V7 Data + V7 Mission, 15 canonical cards, default Account current, own `v7MissionMatch`, V7-only query status `1 matching settings panel`, `1 of 21 matching`, pinned legacy strings/counts unchanged, select nav + current survives re-render, only one additive entry current.
3. **Load/render** — loading placeholders, exactly the 3 real GETs, real-shape rows showing verified 66.67% / weights 2/3 / criteria math / blocker / spend / next action / needs-action reasons / running agent / current task / priority, unmeasured row `not measured` with no percent, summary 80% + state chips, runtime approvals with account/operation/impact (linked + unlinked never widened), morning report window/counts/finished/evidence/failed/skipped/changed/in-flight/cost/owner decisions with account/operation/impact/cost honesty/exact link, Night Shift idle + prefilled workspace/project + form, filters (query/state/needsAction/empty/clear) and no extra requests.
4. **Fail closed** — 403 whole-card block + cleared state + no forms → recovery; 401 sign-in message; per-route 404/503/invalid clear only failing sections (mission / report / nightShift) while healthy ones stay; recovery clears all errors; non-owner sends zero V7 Mission requests and shows blocked note; `v7MissionUiError` 401/403/404/503/network kinds.
5. **Preview/start** — missing workspace, invalid time, invalid JSON, empty tasks and out-of-range integer send nothing; not-ready preview renders blockers, offers no start, start sends nothing; valid preview exact body (`owner` sentinel, no actor, parsed tasks) + 3 GETs + digest/blockers/warnings/window/host/plan rendering; start without checkbox sends nothing; cancelled confirm sends nothing; editing invalidates preview and start sends nothing; preview again → explicit checkbox + confirm → exact start body incl. previewed hostReadiness + digest + `explicitStart:true` and **no actor**; started status from refreshed GET; stale digest 409 `preview-mismatch` surfaces the real code, keeps prior status, re-reads the 3 GETs.
6. **Actions** — tick exact `{}` + refresh + notice; approval cancel/invalid sends nothing; approve exact `{taskId, decision, digest}` + refresh (pending approval gone, task status from GET); stop cancel then exact `{}` + refresh (stopped status, stop record, resume form); resume invalid cost sends nothing, cancel sends nothing, valid sends `{explicitReauthorize:true, reconciliation:[…]}` + refresh (status active, task succeeded); restart reconciliation gate renders, missing/confirm-cancelled sends nothing, valid sends `{outcomes:[…]}` + refresh (gate cleared, task succeeded), reconcile-without-gate sends nothing.
7. **Refresh / no timers / honest failure** — refresh reads only the 3 GETs, preserves filter + Night Shift drafts, paints changed real state, reports empty sections honestly, adds no timer (only the pre-existing w220 Controls 15s poll timer exists); a failed tick POST 500 shows the real error, re-reads the 3 GETs, leaves the refreshed status unchanged, no optimistic paint.

### Live E2E evidence (signed-in owner, real w223 routes)

`reports/evidence/v7-mission-ui-live-e2e.json` records `ok: true`, Chromium 161.0.8219.4, `v7Now` clock injection (a UTC window around the clock is computed for the preview), and:

- sign-in via loopback IdP; workspace id from the signed-in route; one real owner project via `POST /api/v1/projects`;
- **seeded real rows**: goal A (2 criteria, weight 2+1) → activate → verifying → evidence + verify `crit_a` verified / `crit_b` rejected; goal B (weight 1) → activate → verifying → evidence + verify → `runtime.goals.recordUsage` 12.5 USD → `POST /complete`; a step-scoped `production_publish` approval and a project-scoped `project_export` approval through the runtime's `ApprovalService.request()`; a running goal-attached prompt row (DB status running with a `steps_json` step); an emergency `pause_workspace` stop through `POST /api/v1/emergency/stops`;
- API truth: row A verifiedPercent 66.67, needsAction true, blocker `emergency_stop:pause_workspace`; row B 100; weighted summary 75%; report failed contains `crit_b`; USD cost 1250 minor; owner decisions 1; runtime approvals has the linked step approval and the unlinked project approval;
- Settings nav: 20 legacy + 1 V7 Controls + 1 V7 Data + 1 V7 Mission, 15 canonical cards; search `v7 mission` shows only the mission card/nav, status `1 matching settings panel`, nav status `1 of 21 matching`, search keeps focus; clear + nav click focuses `#v3-settings-v7-mission` and sets `aria-current="true"`;
- rendered UI: 2 authorized rows, row A state `paused` (from the real emergency pause), percent 66.67 + weighted 2 / 3, blocker `emergency_stop:pause_workspace`, spend `none recorded` for A, next action owner decision, running agent/current task; summary verified 75%; runtime approval Account = runtime `requestedBy`, Operation `production_publish`, Impact `scope step:crit_a · linked to goal …` + `impact detail/cost: not recorded`; project approval `data-v7m-approval-linked="false"` with `not linked … never widened`; morning report decision Account/Operation/Impact/cost honesty + exact `#/mission-control/goals/<id>/steps/crit_a` link; finished ≥2, evidence ≥1, failed ≥1, report cost `1,250`, report decisions 1, urgency critical; Night Shift idle + form; seeded prompt body text **absent** from the whole page;
- client filter `Archive nightly evidence` → 1 of 2 rows (goal B), count text truthful, screenshot, Clear → 2 rows (no extra requests asserted in VM);
- Night Shift through the real form: Preview POST body carries config (`ownerId:'owner'`, real ws/project ids, allowedTools `read_file,run_tests`, window UTC around now, maxSpendMinor 1000, USD, maxRetries 1, maxParallelism 1, stopRules 2) + the 2 parsed tasks → 200, ready, digest `c0dfc72b…b8f10f`, warnings `approvals_required`, plan t2 `waiting_approval`;
- Start without ticking `#v3-v7m-start-explicit` → honest error, **no state created** (API status still `started:false`); tick checkbox + Start → confirm dialog named the digest; POST body has the exact previewDigest, `explicitStart:true`, the previewed config/tasks + hostReadiness, **no actor**; UI shows active status/session/pending approval t2/task count 2; API pendingApprovals 1;
- Approve via UI → confirm dialog naming the task digest; POST `/decide` body exactly `{taskId:'t2', decision:'approved', digest:<real>}`; pending approvals 0 after refresh, task approval approved;
- Tick via UI → POST `{}`; still active; stop via UI → confirm; POST `{}`; refreshed status `stopped`, stop record shown, stop button gone;
- mobile 390×844 after reload: Settings nav starts collapsed, toggle opens, mission nav click focuses the card, view overflow 0, document overflow 0, card width 366 ≤ 390, widest `<code>` overflow 0; 2 mobile screenshots (mission top + night status);
- 3 native confirm dialogs (start named previewDigest, approve named task digest, stop); 0 page errors; 0 request failures; server/console errors only the pre-existing `503 /api/v1/updates/status` baseline (2, counted/excluded); no V7 Mission route error.

**Screenshots:** `v7-mission-ui-desktop.png`, `…-desktop-filtered.png`, `…-desktop-night-preview.png`, `…-desktop-night-started.png`, `…-desktop-night-stopped.png`, `…-mobile.png`, `…-mobile-night.png`.

**Environment / limits of the proof:** temp in-memory SQLite + fresh temp data dir; synthetic seeded goals/evidence/approvals/prompt/emergency stop; `v7NightShiftHostReadiness` + `v7Now` deterministic seams; C2 host facts/jobs/models seams only so the pre-existing w220 V7 Controls card loads cleanly; `v7MissionTimezone:'UTC'`. The live run seeds the two approvals through `runtime.approvals.request(...)` (the real ApprovalService) rather than `POST /api/v1/approvals` — see the integration finding below.

---

## 5. Deliberate limits / integration findings (do not overclaim)

- **No new backend / scheduler / executor / dispatch.** The UI calls only the existing w223 routes. No `/night-shift/dispatch` or claim route exists or is called; no retry, provider call, process kill, notification delivery or auto-dispatch is offered. Tick only materialises expiry/skips/completion from existing state.
- **No polling** for V7 Mission Control (manual Refresh + post-mutation reload only). The existing w220 V7 Controls 15s poll is untouched.
- **Deep links are displayed, not navigated.** Rows/decisions show the runtime's `#/mission-control/goals/.../steps/...` values as `<code>` because the `/v3` client has no Mission Control hash router view yet; making them anchors would navigate to an unhandled route.
- **Legacy approvals inbox is read-only here.** Runtime approvals show Account/Operation/Impact + payload sha256; there is no diff/cost/rollback in the API (`ApprovalService` stores only the payload hash). The UI does not call `POST /api/v1/approvals/:id/decide`; deciding legacy inbox approvals remains the inbox/API. Only Night Shift task approvals are decided (digest-bound, real `/night-shift/decide` route, Night Shift ledger only).
- **Integration finding (backend, out of this worker's file scope):** with auth configured, `POST /api/v1/approvals` refuses `scope:'step'` / `'criterion'` (`404 authz/not-found — approval target is not supported for this principal`) because `AUTHZ_APPROVAL_SCOPE_TYPES` in `app.js` has no `step`/`criterion` mapping. The w223 wiring suite created its step-scoped approval unauthenticated, so it didn't hit this. The Mission Control/morning-report UI still renders such pending approvals correctly whenever the row exists (the live E2E seeded the two approvals via the real `ApprovalService.request()` on the signed-in runtime). A follow-up backend slice should either add a principal mapping for criterion/step approvals or document that legacy inbox step approvals can only be created through the service in authenticated mode. **Not fixed here (app.js is backend/out-of-scope).**
- **Approval account is a user id.** `runtime.approvals.items[].requestedBy` and report decisions' `requestedBy` are the DB owner user id (e.g. `u_…`), shown as `Account`; no email/name is invented. `runtime.owner.accountId` is shown separately where reported.
- **Spend is minor units, currencies never merged.** Row/summary/report cost is shown per currency with measured/estimated/included/known total/unknown counts in integer minor units; no FX conversion. `summary.spend` covers the full loaded response even while client-side row filters hide rows (stated in the UI). Goal usage (USD major → minor) and v7 ledger entries can both exist and are not netted.
- **Verified % is weight-based runtime output only.** No elapsed/deadline/percent inference; `measuring:false` → `not measured`; `scopeChanged` is called out. `summary.unmeasuredRows` is shown.
- **Night Shift tasks input is a JSON textarea** — the runtime remains the validator; invalid JSON/empty arrays/out-of-range integers/short fields are refused client-side before sending. A friendlier per-task builder is not in this slice.
- **Preview digest is bound to host readiness.** The client resends the preview's `hostReadiness` so the digest matches when the runtime accepts a caller observation; if a configured server readiness seam produces a different observation at start time the server answers 409 preview-mismatch and the UI reports it honestly. Start never proceeds without the explicit checkbox + confirm naming the digest.
- **Resume/reconcile are minimal**: per-in-flight-task outcome + actualCostMinor rows; no retry scheduling, no dispatch after reconcile, no outcome inference. In the live E2E no in-flight task is forged, so reconcile/resume are only VM-tested (against the exact route bodies the runtime expects; the w223 suite exercises the real controller transitions).
- **Large lists**: stored task list shows the first 100 with a count note; the audit tail is a collapsed `<details>` showing the last 20. There is no Mission Control/report pagination in the w223 API (single snapshot per GET).
- **Mobile**: headless Chromium 1440×900 + 390×844 viewport emulation only; no physical phone, native WKWebView, screen-reader pass or pixel-diff baseline is claimed.

---

## 6. Integration notes

- Only `v3-client.js` / `v3-style.css` overlap with other frontend work. The V7 Mission block is self-contained and placed **after** the w224 V7 Data & Memory block and **before** `// V6.5 — Settings → Models`; existing w202/capture/shares/w220/w224 static source slices keep their previous boundaries.
- Additive hooks in existing Settings code: `SETTINGS_V7_MISSION_SEARCH` const + `v7MissionMatch` in `filterSettingsSections`; one term in `settingsSearchStatusText`'s supplemental branch; `settingsNavDescriptor/Visible/EntryVisible` branches; `settingsNavHtml` computes its own visible/current group (`data-v7-mission-nav-group`, `data-v7-mission-nav`) and counts it only when the filter is active; selectors for active/scroll-spy include `v7-mission`; `renderSettings` inserts `${settingsV7MissionHtml(settingsFilter)}` after V7 Data; `loadCurrentView` (Settings) and `openAccountSettings` call `loadSettingsV7Mission(...)`; delegated click/submit/input/change handlers route the `data-v7m-*` actions. `SETTINGS_NAV_IDS`, `SETTINGS_NAV_GROUPS`, `SETTINGS_PANEL_SEARCH`, `SETTINGS_PANEL_IDS` and the canonical 15 descriptors were **not** modified.
- Event delegation additions: `handleViewClick` in the settings branch checks `dataset.v7MissionNav`, `v7mRefresh`, `v7mFilterClear`, `v7mNightPreview`, `v7mNightStart`, `v7mNightTick`, `v7mNightStop`, `v7mNightReconcile`, `v7mNightResume`, `v7mNightDecide` (with `v7mDecision`); `handleViewChange`/`input` call `handleSettingsV7MissionChange/Input`; form submit is not used for Night Shift (buttons, no page navigation).
- Filter input repaint restores focus/value (existing paint pattern); other Night Shift text inputs do **not** repaint on input (caret preserved) and rely on state updated by `handleSettingsV7MissionInput`.
- Handoff to integrator: inspect `git diff --stat`, run the targeted VM suites and the live E2E above, then merge `swarm/v7-mission-ui`; no worktree servers/browsers/background processes were left running.
- Commit SHA of the completed change is reported in the worker's completion message (branch HEAD of `swarm/v7-mission-ui`).
