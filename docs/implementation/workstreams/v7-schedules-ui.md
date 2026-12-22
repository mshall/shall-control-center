# V7 Schedules UI — searchable Settings → Schedules card over the real `/api/v1/schedules` routes

**Status:** BUILT · VM_TESTED · LIVE_E2E_TESTED (opt-in signed-in Chromium against a temp runtime + loopback IdP + real `/api/v1/schedules` routes) — **not merged, not pushed**.
**Worker:** w231-schedules-ui · **Branch:** `swarm/v7-schedules-ui` · **Base:** `46332c9` · **Worktree:** `.worktrees/worker-231-schedules-ui`
**Timeline:** tree `tree-5b69afa374319480` · task `b1-durable`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0

**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | +915 / −14: additive Schedules Settings card, own sidebar group/nav (`data-schedules-nav`), own search descriptor/flag, real-route loader, list/detail/history rendering, simple daily/weekly create+edit form, stateless preview, pause/resume/skip/delete confirms, fail-closed owner states, no timer |
| `apps/local-runtime/src/v3-style.css` | +25: token-only `.v7s-*` layout, occurrence lists, action rows, history head, ≤620px button/single-column rules |
| `apps/local-runtime/test/v7-schedules-ui.test.js` | **NEW** — 7 Node VM tests on the real client/CSS with a mocked fetch boundary and a stateful `/api/v1/schedules` fixture matching the service view/occurrence/run/event shapes |
| `apps/local-runtime/test/v7-schedules-ui-live-e2e.test.js` | **NEW** — 1 opt-in Chromium E2E (`SHALL_V7_SCHEDULES_UI_E2E=1`) with signed-in owner auth, temp in-memory runtime, loopback IdP, real schedule routes, real `tick()` seed for history runs |
| `reports/evidence/v7-schedules-ui-live-e2e.json` | live E2E evidence (`ok: true`, checks, dialogs, counts, limits) |
| `reports/screenshots/v7-schedules-ui-*.png` | 6 live Chromium screenshots (4 desktop 1440×900 + 2 mobile 390×844) |
| `docs/implementation/workstreams/v7-schedules-ui.md` | this handoff |

**No `app.js`, backend route, schema/migration, `v3-shell.js`, `settingsRegistry.js`, `sidebarModel.js` or another worker's test was edited.** Existing w202/w215/w220/w223/w224 selectors, IDs, arrays, counts and pinned texts are preserved (verified by the unchanged 30 tests in `v7-controls-ui`, `v7-mission-ui`, `v7-context-backup-ui` and `v65-settings-ux`).

---

## 1. What the user gets

**Settings → Schedules** is a full-width supplemental card (`data-settings-card="schedules"`, `id="v3-settings-schedules"`), its own sidebar group (`data-schedules-nav-group="schedules"`) with one nav button (`data-schedules-nav="schedules"`), placed **after** V7 Mission Control and before the canonical trailing cards. It is searchable by its own descriptor (`schedules`, `schedule`, `recurring`, `quiet hours`, `overlap policy`, `soft delete`, Arabic keywords) and uses its own attributes (`data-schedules-*`).

> **w202/w220/w224/w227 compatibility:** `SETTINGS_SEARCH_SECTIONS` stays 15, `SETTINGS_NAV_IDS` stays 20, `SETTINGS_PANEL_IDS` stays 3, `[data-settings-nav]` stays 20, and the existing V7 Controls / Data / Mission entries stay 1 each. Schedules is **not** in those arrays: it adds `schedulesMatch` to `filterSettingsSections`, one supplemental count in `settingsSearchStatusText`, and its own nav attribute. Existing pinned queries keep their exact text: `v7 controls`/`v7 data`/`v7 mission` → `1 matching settings panel`, `logo motion` → `1 of 15 sections`, `sharing`/`capture` → `1 of 16 sections`. A schedules-only query reports `1 matching settings panel` and `1 of 21 matching`. The Schedules entry joins the shared active/scroll-spy destination list.

### Owner-only note

The card always shows an owner-only note. `ownerOnlyUiAllowed() === false` (a positively identified signed-in non-owner) skips **all** schedule requests and shows the blocked note. Server 401/403 responses clear list, history, preview and edit state and show the same owner block; no stale row, form, preview or history stays visible. (The w66 API itself allows observer GET reads; this Settings surface is deliberately owner-only, per the UI security model.)

---

## 2. Routes actually used (all existing w66 `/api/v1/schedules` routes)

| UI action | Request |
|---|---|
| Open Settings / Refresh / 401/403 retry | `GET /api/v1/schedules` |
| Include soft-deleted checkbox | `GET /api/v1/schedules?includeDeleted=1` |
| Preview next 3 | `POST /api/v1/schedules/preview` with `{workspaceId, timezone, recurrence, startsAt, expiresAt, quietHours, count:3}` — stateless, never writes |
| Create schedule | `POST /api/v1/schedules` with the validated rule + title, policies, policies retries, instructions |
| Save edit | `PATCH /api/v1/schedules/:id` with the full editable field set + `expectedRevision` (no `workspaceId`; note `POST …/update` alias also exists but PATCH is the route used) |
| Pause / Resume | `POST /api/v1/schedules/:id/pause` \| `/resume` with `{expectedRevision}` |
| Skip next | `POST /api/v1/schedules/:id/skip` with `{occurrenceId, expectedRevision}` using the first `nextOccurrences[].occurrenceId` from the last real list read |
| Delete | `DELETE /api/v1/schedules/:id` with `{expectedRevision}` (soft delete) |
| History | `GET /api/v1/schedules/:id/history` (readable after soft delete) |

No fake route, no new field, no `actor`/`ownerUserId`/`tenantId` spoof field, no webhook route is sent. The API has **no webhook field**, so the card explicitly says so and renders no webhook input (`data-schedules-webhook-unsupported="1"`).

### No optimistic mutation / re-read model

- `settingsSchedulesUi.items` is only painted from a real `GET` list response. Every successful **or failed** create/edit/pause/resume/skip/delete triggers a fresh list GET before the UI reflects state.
- If a history panel is open for the mutated id, its history is re-read after the list GET too (including after soft delete).
- Mutation 2xx payloads are shape-validated (e.g. `{schedule}` with a string id; skip needs `{schedule, occurrence}`; delete needs `deleted:true + schedule`); an unexpected 2xx is treated as an action failure (`ui/unexpected-shape`) and never painted as success.
- Failed 409 stale-revision updates surface the server code/message, keep edit mode, re-read the list and leave the newer real row painted (never the optimistic title).
- Validation failures (client-side) send **zero** requests.
- On-demand only; **no polling timer** — the Schedules block contains no `setTimeout`/`setInterval` and adds no timer to the existing w220 15 s poll.

### Forms and validation

Simple daily/weekly editor fields: workspace id, title (required ≤ 200), IANA timezone (required), frequency (`daily|weekly`), start (`datetime-local`, converted to an ISO instant), optional time-of-day (`HH:MM` → recurrence hour/minute), interval (integer 1..10000), weekly days (`0`=Sun..`6`=Sat; blank → start weekday), optional quiet hours start/end (both or none, `HH:MM`, start ≠ end), optional expiry (must be after start), action safety (`safe|external_write`), overlap policy (`skip|queue|replace`), failure policy (`retry|pause|skip`), failure max retries (0..10), missed-run policy (`catch_up_once|skip`), optional instructions (≤ 8000). `external_write + replace` is refused client-side with the documented `schedules/unsafe-policy` explanation before sending. All other rule semantics are validated server-side and the structured `{error, code, details.field}` response is surfaced with status, code and field.

On create success the title/instructions/time-of-day are cleared; on edit the form is prefilled from the last real row (time-of-day derived from `recurrence.hour/minute`, local inputs from `startsAt`/`expiresAt`, policies and quiet hours included) and the workspace input is disabled because update cannot change it. Edit is offered only for daily/weekly rows this simple form can represent; API-supported hourly/monthly schedules are still listed, previewable as a rule, pausable/resumable/skippable and deletable, but have no Edit button (an explicit error is returned if called).

### Rendered content (only real route fields)

- **List row**: status badge (`active|paused|expired|deleted`), title, id, revision, actionSafety; workspace/project ids; timezone; readable recurrence (freq/interval/hour/minute/daysOfWeek/dayOfMonth); startsAt; expiresAt or `no expiry`; quiet hours; overlap/failure policy + max retries; missed-run policy; pauseReason; instructions; an honest "Webhook — not a field in this runtime's schedule API" row; **next occurrences** (up to 3) with `localNominal`, timezone, UTC offset, `nominalAt`/`scheduledFor`, `localScheduledFor`, `persistedStatus`, `catchUp` and `quietDeferred` flags.
- **Buttons**: Pause (active only), Resume (paused only), Skip next (only when the real next occurrence has an `occurrenceId`), Edit (daily/weekly, not deleted), History (toggle), Delete (not deleted). Each mutation asks for a native confirm naming the schedule/id/revision (skip also names the occurrenceId/local time; delete says soft delete + history stays readable). Cancel sends nothing. Pause/resume/skip/delete buttons are withheld or disabled where they do not apply.
- **Preview result**: runtime timezone/from/count/truncated; next 3 occurrences from the response with local nominal/scheduled time, UTC times, UTC offset, `quietDeferred`; explicitly labelled stateless (nothing was created or changed). Empty list is explained. Truncated flag surfaced.
- **History panel**: `status`, `revision`, counts for events/occurrences/runs; newest first, up to 20 of each shown (counts always state the full totals, note when truncated); each event shows type, createdAt, id, actorUserId (shown as raw id or "not recorded"), occurrence/run ids and compact detail JSON; occurrences show status, nominalAt, scheduledFor, catchUp/completedAt; runs show status, attempt, id, occurrenceId, queued/started/finished, catchUp, requiresApproval, idempotencyKey, error. Empty run/event/occurrence lists have honest messages (including "no runs have been queued — the runtime does not execute schedule runs in this slice").
- **Header copy** states the API has no executor and no webhook: a queued run stays queued and nothing here dispatches a prompt or performs an external write.

### Fail-closed states

- **401 / 403** → whole-card `data-schedules-owner-only-blocked` state; list/history/preview/edit cleared; no forms; polling n/a.
- **404** → `unsupported` list error (`data-schedules-error-kind="unsupported"`), data cleared, form/preview hidden.
- **503** → `unavailable`, data cleared, form/preview hidden; a later 200 recovers.
- **Malformed 200** → `invalid`; never rendered as values.
- **Network failure** → `network` kind message; no stale rows.
- A fresh 200 clears the error and restores the form; a fresh non-owner error replaces a previous owner block honestly.
- `includeDeleted` toggle re-requests the list; deleted rows render with no mutation buttons except History.

---

## 3. Verification

| Command (from the worktree) | Result |
|---|---|
| `node --check apps/local-runtime/src/v3-client.js` / both new tests | pass |
| `node --test apps/local-runtime/test/v7-schedules-ui.test.js` | **7 tests, 7 pass, 0 fail** |
| Focused settings/V7 regression (`v7-schedules-ui`, live E2E default-skip, `v7-mission-ui`, `v7-controls-ui`, `v7-context-backup-ui`, `v65-settings-ux`, `v65-rtl-settings-ui`, `v64-capture-routes`, `v64-shares-ui`, `v65-models-marketplace`, `v65-settings-registry`, `v66-schedules`) | **92 tests · 91 pass · 0 fail · 1 skipped (opt-in live E2E)** |
| `SHALL_V7_SCHEDULES_UI_E2E=1 SHALL_V7_SCHEDULES_UI_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V7_SCHEDULES_UI_E2E_EVIDENCE=reports/evidence/v7-schedules-ui-live-e2e.json node --test --test-reporter=spec apps/local-runtime/test/v7-schedules-ui-live-e2e.test.js` | **1 test, 1 pass, 0 fail**; Chromium 161.0.8219.4; 6 screenshots; evidence `ok:true`; 4 confirms; pageErrors 0; requestFailures 0; only baseline 503 `/api/v1/updates/status` (2) |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **tests 2339 · pass 2300 · fail 0 · cancelled 0 · skipped 39** (the skips are pre-existing opt-in live suites), exit 0, ~60 s |
| `git diff --check` | clean |

The full-suite run rewrote the unrelated generated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was reverted with `git checkout --` and is not in the commit. The live E2E was re-run after the last source edit; evidence is from the final source.

### VM test coverage (7 tests, real client source + mocked fetch)

1. **Static** — all real route strings/templates, additive card/nav/group/IDs, canonical 15 / legacy 20 / supplemental 3 unchanged, Schedules not in pinned arrays, explicit "no webhook field" + no invented `webhook` input/route, no `actorId` key, no timers in the block, PATCH/DELETE methods used, token-only CSS incl. ≤620px rule and no hex/url/@import.
2. **Nav/search** — 20 legacy + V7 Controls/Data/Mission + 1 Schedules entry, group, default Account current, own search flag, schedules-only query hides V7 cards, focus/count text, all pinned queries/counts unchanged, selecting nav scrolls/focuses the card and active state survives re-render.
3. **Render/load** — loading placeholder/no form before GET, exact real fields/next occurrences/policies/webhook note, defaults from route, empty state, `includeDeleted=1` request + deleted row without buttons, malformed 200 → invalid (form gone) recovery, network → network kind recovery.
4. **Fail closed** — 403/401 owner block with state+forms cleared and recovery, 404 unsupported, 503 unavailable, malformed invalid, fresh 200 recovery, positively identified non-owner sends **zero** `/api/v1/schedules` requests and shows the block + owner note.
5. **Preview/create/edit** — 9 client validation cases send nothing (workspace, interval, quiet pair, time, expiry, unsafe policy, frequency, retries), weekly preview exact stateless body incl. daysOfWeek sorted/count 3 and no title/policy/actor, 3 dates + quietDeferred rendered, server 400 code/field surfaced and no preview kept, create exact body + no spoof fields + list re-read + form clearing, edit prefill + PATCH expectedRevision + workspace excluded + recurrence time preserved + row/revision refreshed, 409 stale-revision surfaced/kept edit mode/no optimistic title, create 400 surfaced/no optimistic row, unexpected 2xx rejected.
6. **Actions** — cancelled pause sends nothing, pause exact POST body + list re-read + UI state, resume exact body, skip exact `{occurrenceId, expectedRevision}` + confirm names occurrenceId + open history re-read + skipped event, skip with no next occurrence sends nothing, stale-revision pause 409 surfaces + refreshed revision, cancelled delete sends nothing, delete exact DELETE body + default list clears + history stays readable with deleted event, includeDeleted shows deleted row without edit/pause/resume/delete.
7. **History** — click wiring `data-schedules-history` → GET history, newest-first events/occurrences/runs rendered (created/paused/resumed, skipped occurrence, queued run + idempotency key, counts), 503 → unavailable and stale history cleared, malformed 200 → invalid, 403 → whole-card block + state cleared, recovery + toggle-off via click, no pending timers added.

### Live E2E evidence (signed-in owner, real w66 routes)

`reports/evidence/v7-schedules-ui-live-e2e.json` records `ok:true`, Chromium 161.0.8219.4, and:

- real sign-in via loopback IdP; workspace id from the signed-in route; no project needed (workspace-scoped schedule);
- **real seed** through `POST /api/v1/schedules` (title `W231 seeded nightly archive`, timezone UTC, daily recurrence at the seeded start time, policies), then injected clock advances to its first occurrence and the real `runtime.schedules.tick()` queues one run: evidence `tickSummary`, history has a `queued` run + `queued` event; history counts show `occurrences 4 · runs 1`;
- Settings nav: 20 legacy + 1 V7 Controls + 1 V7 Data + 1 V7 Mission + 1 Schedules, 15 canonical cards; search `schedules` → only the Schedules card/nav visible, status `1 matching settings panel`, nav `1 of 21 matching`, search keeps focus; clear + nav click focuses `#v3-settings-schedules` and `aria-current="true"`;
- rendered seed: row status `active`, title, timezone `UTC`, recurrence `every 1 day(s)`, next occurrences 3, pause/skip/history buttons, no webhook input and the no-webhook note in text; seeded history panel shows events `queued`+`created`, run status `queued`, counts `runs 1`;
- **preview via UI**: POST `/api/v1/schedules/preview` body `{workspaceId, timezone:'UTC', recurrence:{freq:'daily',interval:1,hour:1,minute:30}, quietHours:{start:'01:00',end:'02:00'}, count:3, startsAt, expiresAt}` (no title/actor), 200; 3 dates rendered with `quiet-deferred` + local scheduled `02:00:00`; list total stays 1 (no write);
- **create via UI**: POST `/api/v1/schedules` 201 with exact body (title `W231 live daily review`, UTC, recurrence 01:30, quiet hours, expiry, safe/queue/retry/2/catch_up_once, instructions; no actor/owner/tenant), list re-read → 2 rows, API truth matches (rev 1, nextOccurrences 3);
- **edit**: Edit prefilled title/time, workspace input disabled; PATCH `/api/v1/schedules/:id` body `expectedRevision:1` + new title, recurrence preserved, no `workspaceId` → 200; UI shows `(edited)`, API rev 2;
- **pause**: confirm → POST `{expectedRevision:2}` → 200, UI row `data-schedules-item-status="paused"`, API paused rev 3; **resume** → `{expectedRevision:3}` → 200, active rev 4;
- **skip next**: confirm names the occurrenceId; POST `{occurrenceId, expectedRevision:4}` → 200 `occurrence.status='skipped'`; UI next list no longer contains it; API rev stays 4 (real service skip does not bump revision — verified from source);
- **history after mutations**: events `skipped, resumed, paused, updated, created` (newest first), skipped occurrence visible, run-empty state explained;
- **delete**: confirm → DELETE `/api/v1/schedules/:id` body `{expectedRevision:4}` → 200 `deleted:true`; default list total 1 (row gone); GET history still 200 with `deleted` event; UI history panel still shows the deleted event; tick Include soft-deleted → GET `?includeDeleted=1` 200 → deleted row visible with no delete/pause/resume/edit buttons; untick → row gone again;
- **mobile 390×844 after reload**: Settings nav collapsed, toggle opens, Schedules nav click focuses `#v3-settings-schedules`; overflow measured 0 (`view`, `document`, `widestCodeOverflow`), card width 366 ≤ 390; form width 332 ≤ 390 with view+document overflow 0;
- 4 native confirm dialogs (pause, resume, skip, delete), 0 page errors, 0 request failures; server/console errors only the pre-existing `503 /api/v1/updates/status` baseline (2, counted/excluded); no Schedules route errors.

**Screenshots:** `v7-schedules-ui-desktop.png`, `…-desktop-seed-history.png`, `…-desktop-preview.png`, `…-desktop-history.png`, `…-mobile.png`, `…-mobile-form.png`.

**Environment / proof limits:** temp in-memory SQLite + fresh temp data dir + loopback test IdP; synthetic seeded/created schedules; injected `scheduleNow`/`v7Now` clock, direct `runtime.schedules.tick()` once (outside the UI, no executor exists) to produce a real queued run for history; V7 host facts/jobs/models seams so the pre-existing V7 controls card loads cleanly; headless Chromium viewport emulation only (no physical phone/WKWebView/screen reader/pixel-diff baseline).

---

## 4. Deliberate limits / integration notes

- **No backend or executor.** Only the real w66 routes are called. The schedule API has no executor: `tick()` was called only by the E2E to queue one run for history; the UI never ticks and never dispatches. No webhook field exists in the API and none was added; no external write, provider call, notification or filesystem mutation happens.
- **Simple form scope**: only `daily`/`weekly` are editable. API-supported `hourly`/`monthly` rows are listed/read and can be paused/resumed/skipped/deleted; they have no Edit button (there is no rule editor for them here). There is no explicit hour/minute field for arbitrary schedules beyond the optional HH:MM input; blank time-of-day lets the server default from `startsAt` in the schedule timezone. `workspaceId` is used (not `projectId`) for create; the list is the owner's full authorized list (no workspace filter UI).
- **PATCH is full-field**: update sends the editable field values from the form, `expiresAt:null`/`quietHours:null`/`instructions:null` when blank so clearing works, and `expectedRevision` from the last real read. From the source contract, `skip()` does **not** bump the schedule revision (the v66 doc lists update/pause/resume/soft-delete only); after skip the next action still uses the same real revision. A 409 stale-revision shows the real error and re-reads.
- **Owner-only UI despite observer read**: w66 tests allow an observer read 200; this Settings surface follows the w220/w227 owner-only convention and sends zero requests for a positively identified non-owner, showing the owner block.
- **Search**: the Schedules descriptor is intentionally separate from the canonical 15 / pinned 20 arrays; queries are AND-tokenized substring matches across English/Arabic. Existing pinned search results and nav counts were re-verified after adding it.
- **Lists**: next occurrences come from the real `nextOccurrences` array (max 3 from the service); the card shows up to 3. History shows first 20 (newest first) of each ledger with full counts; no pagination (history API returns full arrays in one response).
- **Mobile**: headless Chromium 1440×900 + 390×844 emulation only; no physical phone / native WKWebView / screen-reader pass / pixel-diff baseline claimed.
- **Full-suite side effect** on unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted before commit.
- **Handoff to integrator**: inspect `git diff --stat`, run the targeted VM + live E2E commands above, then merge `swarm/v7-schedules-ui`. No worktree servers/browsers/background processes were left running. Commit SHA is the branch HEAD reported in the completion message.
