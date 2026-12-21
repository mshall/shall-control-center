# V6.4 §11 / O04 — emergency controls UI — handoff

**Worker:** w86-emergency-ui · **Branch:** `swarm/v64-emergency-ui` · **Worktree:** `.worktrees/worker-86-emergency-ui`
**Base:** `85732fef8e48718a556d8fe48739adbeb107c204` · **Date:** 2026-12-22 (Asia/Dubai)
**Commit:** HEAD of `swarm/v64-emergency-ui` (this handoff's commit; SHA in the w86 report)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (VM of the real `v3-client.js` source with mocked `fetch`). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-emergency-ui`

**Scope files (commit contains exactly these four files):**

- `apps/local-runtime/src/v3-client.js` (modified — additive emergency surface + small wiring edits)
- `apps/local-runtime/src/v3-style.css` (modified — additive emergency styles at the end)
- `apps/local-runtime/test/v64-emergency-ui.test.js` (new — 13 tests)
- `docs/implementation/workstreams/v64-emergency-ui.md` (this handoff, new)

No other file was edited: no `v3-shell.js`, `app.js`, server, scheduler, migration, `packages/**`, other tests or other docs.
No new service, scheduler, durable store or dependency. All writes go through the already-merged `/api/v1/emergency/**` HTTP routes.

---

## 1. What was added

A real emergency-controls surface that is reachable without opening Settings:

| Entry point | Where | Implementation |
|---|---|---|
| Topbar trigger (desktop + mobile) | injected into the existing `#v3-header .topbar-controls` by `ensureEmergencyUi()` | `#v3-emergency-open` button (`⛔ Emergency` desktop, icon-only ≤620px with `aria-label`), `data-emergency-open="topbar"` |
| Sidebar account menu | a new `Emergency controls` item in `accountMenuHtml()` for signed-in and local (legacy) phases | `accountMenuItem('emergency', 'Emergency controls', { hint: 'stop · pause · revoke' })`; `handleAuthAction('emergency')` opens the panel |
| Command palette | `buildPaletteItems()` | `Emergency controls — stop, pause or revoke` |
| Active-stop banner | injected by `ensureEmergencyUi()` into `#v3-main` before `#v3-view` | `#v3-emergency-banner` (`role="status"`, `aria-live="polite"`), shows the first active stop, its scope, `requested — awaiting confirmation` vs `confirmed`, pending count, +N other active stops; its button opens the panel |
| Modal panel | `openEmergencyPanel()` → existing `openModal(..., { wide: true })` | all seven controls, scope picker, scope/target help, confirmation step, active-stop report cards |

The topbar trigger stays in `#v3-header .topbar-controls` on narrow screens (the existing shell CSS only hides the mode/agent/panel selects there). The text label is hidden at ≤620px; the button keeps its `aria-label`/`title` and 32px+ hit area. The account menu on mobile is reached through the existing sidebar account footer.

CSS is appended under a `V6.4 §11 — emergency controls surface` marker and uses only theme tokens/`color-mix`, with `flex-wrap` + `min-width: 0` + `overflow-wrap: anywhere`; no fixed hex colours, `url()` or `@import`. `.emergency-kv` / confirmation rows collapse to one column at ≤620px.

## 2. The seven controls and scope matrix (mirrors `EMERGENCY_CONTROL_SCOPES`)

`EMERGENCY_CONTROL_UI` in `v3-client.js` declares the exact server labels and allowed scopes; the static test compares both against the imported server constants (`EMERGENCY_CONTROL_LABELS` / `EMERGENCY_CONTROL_SCOPES`).

| Control (`control`) | Label shown | Allowed scopes |
|---|---|---|
| `stop_current_task` | Stop Current Task | `task` (prompt run id or work item id) |
| `stop_agent` | Stop Agent | `agent` |
| `pause_workspace` | Pause Workspace | `workspace` |
| `pause_all_authorized_jobs` | Pause All Authorized Jobs | `account` |
| `stop_paid_operations` | Stop Paid Operations | `account`, `workspace`, `project`, `agent` |
| `revoke_remote_access` | Revoke Remote Access | `account`, `workspace`, `project`, `agent` |
| `stop_all_managed_execution` | Stop All Managed Execution | `account`, `workspace`, `project`, `agent` |

Per control the panel shows a plain-language "What this control does — scope: …" summary (written from the API handoff) plus the allowed-scope list and a separate irreversible-effects sentence. The scope picker only offers the selected control's allowed scopes (first allowed scope selected on control change). The scope target is a text field with `datalist` suggestions from already-loaded ids: workspaces (`state.workspaces`), projects (`state.projects`), running prompt runs (`state.projectRuns`); agents are not guessed (exact id required). Account scope needs no id — it is displayed as "Signed-in account (authorized workspaces only)" and sent as `{ type: 'account' }` (the service fills the authenticated account). Each stop card and the confirmation step show the returned/sent `scope`.

## 3. Request flow — requested ≠ confirmed

1. **Form** (`emergencyRequestFormHtml`): control select with all seven options + empty "Choose a control…", scope select, scope target id, optional reason (≤500 chars), "What this control does" summary, warning block:
   - "Requested is not confirmed, and resume is not undo" — explains that a stop stays **requested** while any in-flight prompt run has not acknowledged cancellation or left `running`;
   - explicit irreversible list for the control and the general "resume only lifts the dispatch freeze and restores agent lifecycle status; cancelled/queued work, fenced/released leases, revoked spending authorizations/paid categories, revoked remote sessions/pairing codes, released assignments and paused goals are not restored".
   - The review button is disabled while the status GET has not succeeded, while unavailable/denied, or while a request is busy.
2. **Review/confirm step** (`emergencyReviewHtml`): shows the exact control, scope and reason, the control's effects, and a `role="alert"` callout "This is real. Some effects cannot be reversed." No POST is sent before this second explicit click. A fresh `idempotencyKey` is created at review and reused for retries of the same confirmation (`crypto.randomUUID()` when available).
3. **Request**: `submitEmergencyStop(input)` → `POST /api/v1/emergency/stops` body `{ control, scope:{type,id?}, reason?, idempotencyKey }` (account scope never gets an id). Client-side validation blocks empty target ids, disallowed scope/control pairs, unknown controls and reasons >500 before any POST.
4. **Response**: status is rendered from the report only — `requested — awaiting confirmation` (orange) vs `confirmed` (green) vs `resumed` (neutral). The notice says "requested — NOT confirmed yet. N in-flight prompt run(s) are pending…" or "confirmed — no in-flight target remained…". Pending prompt ids are listed on the card; `requested` stops get a `Requested — not confirmed.` callout. A 201/200 replay with `idempotent:true` says "existing stop replayed … no new effects were applied". Nothing is ever locally upgraded from requested to confirmed.
5. After a response the active list is re-read with `GET /api/v1/emergency/stops?includeResumed=false&limit=100`.

**Boot / banner freshness:** `bootAuthorizedWorkspace()` awaits `loadEmergencyStops({ includeResumed: false, silent: true })` (one extra GET) and starts a 15s `setInterval` refresh. The poll skips while blocked/locked, busy, loading, or while the dialog is open (so it can never wipe a form being filled). The banner is derived only from active stops (`status !== 'resumed'` and `active === true | status requested/confirmed`). `resetWorkspaceMemory()` calls `resetEmergencyState()` (clears the poll, state, banner and any emergency modal); `applyAuthChrome()` calls `renderEmergencyChrome()` so the trigger disabled state and banner follow auth/locked state.

## 4. Existing-stop actions (explicit, all real routes)

Each stop report card shows label, status badge, scope, requested/confirmed/resumed times, reason, checkpoint count, pending list, goals still needing resume, irreversible effects (`<details>`; capped at 40 with a pointer to the effects report), and conditional actions.

| Action | Route | UI/consent rule |
|---|---|---|
| Refresh | `GET /api/v1/emergency/stops?includeResumed=<false\|true>&limit=100` | explicit Refresh button |
| Toggle history | same GET with `includeResumed=true` | opt-in button; resumed stops only render in this mode; the banner stays active-only |
| Reconcile | `POST /api/v1/emergency/stops/:id/reconcile` `{}` | notice reports still-requested with pending count or confirmed |
| Confirm stop | `POST /api/v1/emergency/stops/:id/confirm` `{}` | only for `requested`; a 409 `emergency/stop-not-confirmed` leaves the stop requested, lists pending count and does **not** reload/record a success |
| Acknowledge runtime cancel… | `POST /api/v1/emergency/stops/:id/acknowledge` `{ ack: true, note? }` | separate screen "Runtime acknowledgement only — not a cancel button"; requires the checkbox "The execution host observed the cancel flag for the pending work."; only offered when `status==='requested'` and pending targets exist; no checkbox ⇒ no POST |
| Resume… | `POST /api/v1/emergency/stops/:id/resume` `{ reason?, force? }` | hidden for `resumable === false` (Revoke Remote Access) and for resumed stops; separate screen explains resume only lifts this stop's freeze (other active stops may still block dispatch), never restores irreversible effects or resumes paused goals; requires the explicit agreement checkbox; for a still-requested stop a separate off-by-default **force** checkbox is required and sends `force:true`; no agreement or non-resumable ⇒ no POST |
| Audit trail | `GET /api/v1/emergency/stops/:id/audit` | append-only events `event`, `seq`, `at`; note explains mirror to `emergency.*` audit log; event text is escaped |
| Effects report | `GET /api/v1/emergency/effects?includeResumed=true&limit=100` | aggregate irreversible effects/counts/checkpoints over visible stops; empty state is honest |

All dynamic values from the API (labels, ids, reasons, audit events, error text) pass through `esc()` before `innerHTML`. Stop ids in URLs use `encodeURIComponent`. The emergency code does not read/write `localStorage`, does not log, does not build auth headers itself, and never stores a token — the existing `api()` helper (epoch guard, same-origin cookies) is reused.

## 5. Error / unavailable / auth handling

* List/read errors are recorded as `{ status, code, text }`; the panel shows an explicit callout and the review button is disabled.
* HTTP 404/405/501 or a network error (no status) ⇒ `data-emergency-state="unavailable"` + "Emergency service unavailable … No stop can be requested from this screen until the runtime exposes the authorized emergency API — nothing was sent." A subsequent successful Refresh clears the error and re-enables writes.
* 401/403/423 are **not** labelled unavailable: they show "Not authorized…" / "Session locked…" and keep writes disabled until a successful read.
* Action errors (403, 404, 409, 5xx, network) are shown as an escaped error notice; no success state / lastResult is recorded on a failed response. 5xx/network copy says the outcome is unknown and points out the idempotency key can be reused by retrying the still-open confirmation.
* Auth gating preserved: `openEmergencyPanel()` refuses with a toast and no request when `authContentAllowed()` is false; the trigger is disabled and the banner hidden while locked/blocked; the existing `#v3-app.auth-blocked .topbar-controls { display:none !important }`, sidebar hiding, lock-screen overlay and `init()` order (`resolveAccount` → `bootAuthorizedWorkspace`) are untouched. The existing account menu locked branch still has no items. Sign-out/lock reset clears `state.emergency` (stops, notices, drafts, audit/effects, confirm screens) and closes an open emergency modal.
* No secrets: only server-reported stop fields and error messages are rendered (escaped); no tokens, env values or credentials are displayed or persisted. The code does not access `Authorization` headers directly.

## 6. Tests / evidence

```bash
node --test apps/local-runtime/test/v64-emergency-ui.test.js
# 13 tests, 13 pass, 0 fail
```

The test file has three static contract tests plus ten VM tests. VM harness: the real `v3-client.js` source (module imports stripped), the real `experienceRoute.js` / `sidebarModel.js` / `pluginDiscover.js` / `updateCenter.js` / `logoMotion.js` injected, a strict document shim and a mutable `fetch` mock for `/api/v1/emergency/**`; no network, Playwright or browser.

What the 13 tests prove:

- all 7 control ids/labels/allowed scopes equal the imported server `EMERGENCY_CONTROL_LABELS` / `EMERGENCY_CONTROL_SCOPES`;
- reachability: `ensureEmergencyUi()` in `init()` between account chrome and account resolution, topbar injection, account menu item (signed-in + local; absent when signed-out) and its action, palette entry, banner button, boot `includeResumed=false` GET + guarded polling, and reset wiring;
- route literals and honesty copy (requested vs confirmed, irreversible effects, real-action warning, resume non-undo, runtime-only acknowledgement, agreement checkboxes, force default off); no `localStorage`/`console.`/direct `Authorization` in the emergency code; URI encoding + escaping;
- VM banner from `GET /api/v1/emergency/stops?includeResumed=false&limit=100` (first stop details + "+1 more active stop"), topbar click opens the modal, modal is `inert`-gated like other modals, panel lists all seven labels, account menu action opens it, palette lists it, account menu is absent when signed-out;
- POST body exactness (`control`, `scope`, `reason`, `idempotencyKey`), `requested` notice + pending count + reload with `includeResumed=false`, confirmed response notice, account-scope body has no id, confirmed card has no requested-pending block;
- client-side validation blocks wrong scope/empty target/>500/unknown control before any POST; rendered scope/description matrix follows the selected control; server-echoed reason is HTML-escaped;
- review step shows exact control/scope/reason + irreversible warning and does not POST; Back returns to form; review action derives `{type:'task',id}` from the form, creates an idempotency key; request action sends that key;
- reconcile requested→confirmed notices; confirm 409 stays requested and records no report; confirm success notice;
- acknowledge without agreement makes zero requests; ack screen copy + checkboxes; dispatcher refuses unchecked; `{ack:true,note}` body; confirmed vs still-requested notice; actionConfirm closes on success;
- resume without agreement makes zero requests; requested without force → server 409 and body has no `force`; force sends `{reason,force:true}` and notice says this stop's freeze is lifted (other stops may still block) with irreversible effects remaining; Revoke Remote Access has no Resume button and never POSTs; resume screen has force checkbox + non-undo copy;
- audit `GET …/audit` rendered + malicious event name escaped; effects `GET /api/v1/emergency/effects?includeResumed=true` rendered; history toggle → `includeResumed=true` renders resumed cards, banner excludes them, toggle back; 
- unavailable 404 shows honest state + disabled review + zero POSTs; recovers after 200; 403 is "error" not "unavailable"; POST 403 sets an error notice with `lastResult` null and no fake stop; confirm 409 shows "Stop is still requested — not confirmed" with pending count;
- lock/blocked: trigger disabled, banner hidden, `openEmergencyPanel()` makes no request; `resetWorkspaceMemory()` bumps the existing auth epoch, clears `state.emergency`, closes the modal and empties the banner; a stale in-flight list response does not recreate state after reset.

Full-suite evidence (from the worktree root after the final edits):

```bash
cd apps/local-runtime && node --test test/*.test.js
# 604 tests, 598 pass, 0 fail, 6 skipped (pre-existing submodule/other skips), exit 0
```

The previously passing account/sidebar/queue/plugins/connections VM suites still pass; no existing test was modified. `node --check` passes on the modified client and the new test.

## 7. Limits / honest gaps

- **No live browser / Playwright / host E2E or screenshot was run.** Evidence is the real-source VM with a mocked `fetch` (the API routes themselves are covered by `v64-emergency-api.test.js`). A real browser smoke test (open the modal from topbar/mobile, click through with a real session) is still an integrator task.
- **No server/scheduler change here.** Authorization, scope checks, DB freeze/cancel/lease/revoke effects and requested→confirmed reconciliation are the w63/w71 server implementation; this UI only reflects reports. A server 403/404 is shown honestly, not bypassed.
- **English-only copy**; the existing locale/RTL `data-i18n` shell is untouched, and the detailed modal strings follow the shell's existing "detailed content stays English" convention.
- **Scope target id is text input** (datalist suggestions only for loaded workspaces/projects/task runs). Agents are not suggested because `state.agents` (agent integrations) is not the agent-definition id contract; the exact id is required. No server-side typeahead was added (no new endpoint).
- **The list is loaded once at boot, on 15s poll (only while dialog closed / not busy), and after every action**; while the dialog is open, changes made in another tab appear after Refresh/action, not automatically. Active counts/cards describe the last successful GET, and the banner says "last checked".
- **Acknowledge remains a declaration**: the checkbox/label says the host observed the cancel; as the API handoff notes, the server cannot prove a worker saw the flag. The UI does not auto-acknowledge; it requires an explicit click and agreement.
- **Force resume** is offered only on a still-requested stop behind a separate off-by-default checkbox; it cannot bypass a `resumable:false` stop (UI hides Resume; direct calls are refused client-side and the server also answers 409 `emergency/not-resumable`).
- **Effects report is aggregate over every stop the caller can see**, including resumed (`includeResumed=true`); per-stop effects are already in each stop report's `irreversibleEffects` section (capped display at 40 with a pointer). Audit details are shown as event/seq/time only (not raw `detail` JSON), to avoid leaking unrelated identifiers/secrets.
- **No persisted UI preference** for "show resumed history" or draft form fields — in-memory only, cleared on lock/sign-out.
- **No additional API surface** was added (no new endpoint, no new migration, no OpenAPI change).
