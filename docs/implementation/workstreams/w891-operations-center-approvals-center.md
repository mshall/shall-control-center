# W891 — Operations Center Wave 1/2 read-only: internal Approvals Center section

> **Status:** IMPLEMENTED + VM_TESTED + LIVE_CHROMIUM_TESTED on a temp runtime · **Wave:** Operations Center Wave 1/2 read-only slice (not the full approvals control plane)
> **Worker:** `w891-ops-approvals-center` · **Tree:** `tree-5b69afa374319480`
> **Branch:** `swarm/operations-center-approvals-v1` · **Worktree:** `.worktrees/worker-891-ops-approvals-center`
> **Verified base HEAD:** `69e0c7fa427f26a31294ba7f4ae58cd2f6a43bfe` (`chore(v10): refresh R01 after CP-382`, includes W877 + W886) · **As of:** 2026-12-26 ~18:40 GST
> **Evidence:** [summary.json](../../../reports/evidence/w891-ops-approvals-center/summary.json) · [live-evidence.json](../../../reports/evidence/w891-ops-approvals-center/live-evidence.json) · [live-run.txt](../../../reports/evidence/w891-ops-approvals-center/live-run.txt) · [vm-tests.txt](../../../reports/evidence/w891-ops-approvals-center/vm-tests.txt) · [related-tests.txt](../../../reports/evidence/w891-ops-approvals-center/related-tests.txt) · [dev-runtime-loopback-read.json](../../../reports/evidence/w891-ops-approvals-center/dev-runtime-loopback-read.json) · [screenshots](../../../reports/evidence/w891-ops-approvals-center/screenshots/)
> **Local only:** no push/PR/fetch/origin/gh, no Kiorly, zero spend, no external network, no production data, no full L4. All seeding and runtime work happened in a temp in-memory runtime on loopback.

## 1. Answer first

The Operations Center overlay now has an **overlay-internal section nav** with two sections: **Executive Overview** (`النظرة التنفيذية`, the existing W877 view) and **Approvals Center** (`مركز الموافقات`, new). The top sidebar still carries exactly **one** Operations Center entry; the section buttons live only inside `#v3-view`. Choosing a section **does not change the URL, history, `nav.route`, `state.view` or the primary Chat / Code / Game Studio / Marketplace modes** — the overlay stays open and is still not a route.

The Approvals Center reads **one existing authoritative route** — `GET /api/v1/approvals` with **no query string and no status filter** — exactly **once when the section is first opened** and once more per **explicit Refresh of the current section**. It renders every row the endpoint returns, in API order, with the real values for decision title/requested operation, requesting agent (runtime-recorded principal), workspace, scope target, action kind, risk/impact, reason, evidence/binding, expiry and state. Missing fields read **Not reported**; a real empty `[]` shows the real zero **No approvals reported**; failures are section-local **Unavailable** — never zero, never an empty state, never a stale list. **Nothing in this slice approves, rejects or mutates**: no approve/reject/request-changes/invalidate/revoke control exists, no non-GET request is issued, and decisions stay in the existing Approvals inbox which the drill-down buttons open.

**Exclusive source scope changed:** `apps/local-runtime/src/v3-client.js` (new W891 block + smaller hooks) and `apps/local-runtime/src/v3-style.css` (new W891 section). `app.js`, `sidebarModel.js`, `experienceRoute.js`, `requestAuthGate.js`, `missionControlRoutes.js`, the existing Approvals panel/actions, pins/R01/allowlist, w875/w877 docs and evidence were left untouched. See §8 for the minimal test/script expectation updates caused by the additive UI.

## 2. Internal nav, ARIA, keyboard, focus and overlay semantics

| Aspect | Behaviour |
|---|---|
| Nav form | `<nav class="ops-subnav" data-ops-subnav="1" aria-label="Operations Center sections">` rendered inside the overlay view, directly under the section hero. Two native `<button type="button">`: `#ops-section-overview` (`data-ops-section="overview"`) and `#ops-section-approvals` (`data-ops-section="approvals"`). No new top-sidebar entry; `sidebarModel.js` untouched. |
| Active state | The active section button carries `aria-current="page"`, `data-ops-section-active="1"` and `.is-active`; the other carries `data-ops-section-active="0"` and no aria-current. The sidebar keeps its single `aria-current="page"` on `ops:overview` (Operations Center destination). The header subtitle follows the section: `Executive Overview — read-only` / `Approvals Center — read-only`. |
| Mouse / touch | Delegated `data-ops-section` click → `opsCenterOpenSection(id)`; the overlay repaints in place, the heading `#ops-center-title` receives focus. |
| Keyboard | Native buttons keep **Enter/Space** activation. A view-scoped keydown handler (`handleOpsCenterKeydown`, wired ahead of the existing view handlers) adds roving keys: ArrowRight / ArrowLeft / ArrowUp / ArrowDown move to and activate the other section (with `preventDefault`), Home → Executive Overview, End → Approvals Center; focus moves onto the newly active section button. Keys outside the section buttons and all other keys are not intercepted. Refresh and Back are native buttons; refresh is disabled while loading/blocked. |
| Focus | `paintOpsCenter()` dispatches to `paintOpsOverview()` / `paintOpsApprovals()`; each restores focus by `document.activeElement.id` across async repaints (verified live: heading focused after Enter on Approvals, section button focused after arrow roving). |
| Leaving / switching | Switching to a loaded section paints from the per-section cache and issues **zero** requests; re-selecting the current section only refocuses. An in-flight overview round keeps settling into its own cache while Approvals is on screen (no repaint of the wrong section). Closing (Back, same-route destination, active experience tab, Account settings, sign-out/lock/account switch, popstate) closes the overlay, restores the underlying chrome and route status, resets the section to `overview` and clears both caches. |
| Not a route | No URL is added; `nav.route`/`state.view`/history are untouched by opening the overlay or switching sections. Reload returns to the underlying route. |
| Locale | All new labels/copy/error/status strings have Arabic entries (`OPS_APPROVALS_TEXT_AR`, English inline fallback at every call site); `#ops-center` carries `lang="ar" dir="rtl"` in Arabic; technical ids/digests/dates stay isolated LTR. Locale switching while open repaints from cache with no request (live: `applyLocale` repaint, still 1 approvals GET). |
| Mobile / dark-light | CSS uses existing tokens only (`--surface`, `--surface-2`, `--accent-soft`, `--line`, `--muted`, `--green/-orange/-red/-blue` via `ops-chip--*`, `--shall-space-*`, `--shall-radius-*`), logical properties, fluid grids (`repeat(auto-fit, minmax(min(100%, 220px), 1fr))`), stacked facts ≤640px, full-width stacked section buttons ≤380px. Status is always a text pill with an aria-hidden symbol, never colour alone. No `animation`/`transition`/`@keyframes`, no hex colours, no external assets, no fixed wide pixel widths. |

## 3. Authoritative source and field mapping

Source (existing, read-only): **`GET /api/v1/approvals`** — registered in `apps/local-runtime/src/missionControlRoutes.js` (`useCases.listApprovals({ status: c.req.query('status') ?? null, authContext })`), behind the central auth gate (`requestAuthGate.js`). No query/status filter is sent, so the use case returns all rows readable by the principal, ordered by the runtime (`expires_at DESC`). The existing Approvals inbox reads the same route; separate approval families (`GET /api/v1/v7/egress/approvals`, `GET /api/v1/v7/policy/approvals`, Mission Control `runtime.approvals`) are **not** called or merged.

Row shape observed/asserted: raw `ApprovalService` row fields (`id, kind, scope, scope_id, payload_hash, status, requested_by, decided_by, decided_at, expires_at`) plus the existing `decorateApprovalRow` decoration (`operationDetail, impact, cost, alternatives, rollback, environment, workspaceId, goalId, stepId, scheduleId, revision, criterionHash, binding, contextRecorded, highImpact, canDecide, decisionBlockedReason`). `GET` rows carry **no** `reason`, `created_at`, title or payload body.

| Displayed field | Real source field(s) | When absent / unknown |
|---|---|---|
| Decision title | `operationDetail` (fallbacks: `operation_detail`, `decisionTitle`, `title`, `description`, `summary`) | **Not reported**. Card heading uses the reported `operationDetail`, else the real `kind` (never an invented title). |
| Requesting agent | `requested_by` (or `requestedBy`) | **Not reported**. Shown as the runtime-recorded principal id; free text redacted with the existing `approvalSafeText` helper (emails/tokens/private keys redacted). |
| Workspace | `workspaceId` (or `workspace_id`) | **Not reported** (names are not resolved; raw reported id only). |
| Scope target | `scope` + `scope_id` | **Not reported** when both absent; partial when only one is reported. |
| Action requested | `kind` | Shape failure if `kind` missing; no invented default. |
| Risk | `highImpact === true` → **High impact**; `false` → **Not flagged high impact** | Missing/non-boolean → **Not reported** (never treated as false). High-impact chip only when reported `true`. |
| Impact | `impact` (or `impactDetail`) | **Not reported** |
| Reason | `reason` / `decisionReason` / `justification` **when actually returned** | **Not reported** — the current list route does not return a reason, even for decided rows; boundary copy states this. |
| Evidence | `payload_hash` sha256 digest, `contextRecorded` (Yes/No), binding (`goalId`, `stepId`, `scheduleId`, `revision`), `criterionHash` | **Not reported** when none returned. Payload body is never requested or rendered. |
| Expiry | `expires_at` valid ISO timestamp rendered in a `<time datetime>` | **Not reported**; an unreadable reported timestamp is noted as such. |
| State | raw `status` → text pill: `pending` Pending, `approved` Approved, `rejected` Rejected, `expired` Expired, `invalidated` Invalidated (tone classes warn/ok/bad/bad/neutral + symbol) | Any other status is shown verbatim with neutral dashed tone and the note "state reported by the runtime outside the known list — shown as reported"; never coerced. `decided_by`/`decided_at` shown as "Recorded decision" when returned. |
| Capability hint | `canDecide` + `decisionBlockedReason` | **Not reported**; copy says the runtime reports whether this account can decide it in the Approvals inbox, and decisions never happen here. |
| Optional extra context | `cost`, `alternatives`, `rollback`, `environment` | Shown only when actually returned (no Not reported noise for optional extras). |
| Counts | total = returned row count; per-status chips computed from the returned rows only and labelled so | Unknown statuses counted under their raw name; statuses not present are not shown; no zero-count chips. Real `[]` → real zero. |

Formatters/redaction: existing `approvalSafeText`/`approvalRedactText` (redacts private keys, Authorization bearer/basic, password/secret/api_key/token assignments, query tokens, common token shapes and emails), existing `esc()` on every interpolated value including attributes, `opsValidIso`/`fmtTime` for timestamps. No raw secrets or raw payloads are displayed.

## 4. Owner/auth gate — zero fetch when blocked

`opsCenterAccess()` (W877, unchanged) is reused by the approvals loader before any request: `locked` → blocked; `!authContentAllowed()` → `checking` (pending) or `signed_out`; `!ownerOnlyUiAllowed()` → `non_owner`; `phase === 'pending'` → `checking`; otherwise owner. The blocked branch in `loadOpsApprovals()` increments the section sequence, clears any cached result, paints the blocked note and returns **before** `api()`.

- Signed-out, pending/checking, locked, and signed-in non-owner states render the same blocked note (`data-ops-blocked="…"`, "Zero requests were sent") on both sections; Refresh is disabled; there are no rows, no empty state, no status strip, no counts, no source card, no drill-down.
- VM: each blocked state tried via section click, direct `loadOpsApprovals`, `opsCenterOpenSection('approvals')` and Refresh click → **0** approvals GETs and **0** total requests. Locked refuses opening entirely.
- Live Chromium non-owner context: opened the overview, then clicked the Approvals Center section button → blocked note for `non_owner`, **0** Operations Center/approvals requests, Refresh disabled, 0 rows, no empty/unavailable/status/total, no source card or drill-down. Node check: same non-owner cookie `GET /api/v1/approvals` → 200 with `0` rows and none of the owner's approval ids (per-principal filter holds; no cross-account data).
- State isolation: approvals cache lives only in module memory (`opsCenterUi.approvals`); cleared on close, in `opsCenterReset()` (called by `resetWorkspaceMemory()` and `renderAuthScreen()`), and on every fresh open. `requestSeq` discards late responses. No persistence / localStorage / sessionStorage. No window/global exports.

## 5. Request discipline, no polling, no mutations

- **Overview open:** exactly 6 GETs, one per W877 source; **0** approvals GETs (W877 behaviour preserved).
- **First open of Approvals Center section:** exactly **1** `GET /api/v1/approvals`, options `{ method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' }, signal }`, 15 s `AbortController` timeout, single-flight guard (`a.loading` ignores re-entrant loads and Refresh is disabled).
- **Explicit Refresh only:** `#ops-refresh` / `data-ops-refresh="1"` re-reads the **current section only** — approvals current → +1 approvals GET and 0 overview GETs; overview current → +6 overview GETs and 0 approvals GETs.
- **Switching sections:** 0 requests while the target is loaded; each section keeps its own cache (top-level `opsCenterUi.results/loaded/loading/…` remain the overview's; `opsCenterUi.approvals.{result,loaded,loading,loadedAt,requestSeq}` is the approvals' cache). `paintOpsCenter()` dispatches by section; late overview sources never repaint the approvals screen.
- **No polling / no new timers:** the only `setTimeout` in the W891 block is the bounded abort guard; no interval, no timer-driven reload. Underlying passive polls are still stopped by `openOperationsCenter()` (W877/W886). Live: 2.1 s idle after opening Approvals stayed at 1 request; 1.5 s idle after Refresh stayed at 1; resize/idle never refetched.
- **No mutations:** static scan of the W891 block finds no `method: 'POST'|'PATCH'|'PUT'|'DELETE'`, `post(`, `patch(`, `fetch(`, `setInterval(`, XHR/beacon, persistence or history writes; the only `setTimeout` is the abort guard. VM: every request in every flow is GET. Live: a page request listener recorded **zero non-GET requests** during overview open, approvals open, Refresh, section switches, close, reopen, drill-down, Arabic/RTL pass and non-owner pass. Rendered controls are limited to `data-ops-refresh`, `data-ops-close`, `data-ops-drill`, `data-ops-section`; no form/input/select/textarea; no `data-approval-*` action hooks.
- **Bounded / single-flight:** one approvals read at a time; a Refresh click and a direct loader call during an in-flight read are ignored; failure replaces the previous result (no stale rows kept).

## 6. Failure vocabulary and real zero

| Situation | Approvals Center behaviour |
|---|---|
| `200 { approvals: [] }` | Real zero: status strip `empty` ("No approvals reported at … · the runtime returned an empty list"), summary `0 approval row(s) reported`, empty card **No approvals reported** with "This is a real zero…" and the caveat that other approval families are outside this route. No fabricated rows or per-status zero chips. Live-enabled via VM + real Dev loopback read (empty). |
| `403` | `Unavailable` card, `data-ops-error="forbidden"`, text "Owner access required — the runtime refused this read (HTTP 403). No state is shown." + HTTP 403 status. |
| `404` | `data-ops-error="missing"` — not exposed by this runtime (HTTP 404). |
| `503` | `data-ops-error="unavailable"` — runtime reports this source unavailable (HTTP 503). |
| other HTTP (500 etc.) | `data-ops-error="server"` / `http` with status. |
| `AbortError` / timeout | `data-ops-error="timeout"` — no answer within 15 s, treated as Unavailable. |
| network rejection | `data-ops-error="network"` — runtime did not answer. |
| malformed shape | Whole section `Unavailable`, `data-ops-error="shape"`, `ui/unexpected-shape`: non-object payload, missing/non-array `approvals`, null row, missing/blank `id`, missing/non-string `kind`, missing/non-string `status`, or one bad row among valid ones → **no rows at all** (fail closed), never a partial list, never a zero/empty state. |
| `401` / `423` | `data-ops-error="session"` — session ended/locked; normal auth settlement closes the overlay and clears state. |

Every failure shows the source card (Source / Definition / Scope / Freshness / last attempt) and leaves Refresh enabled for one manual retry. Section-local: in VM, a failed approvals read left the overview's six cached cards `ok` and status `6 of 6 sources available`; returning to the overview issued 0 reads and returning to approvals kept the cached failure with 0 reads until an explicit Refresh; a successful Refresh then recovered with real rows. In live, the overview was verified to still show `6 of 6` and all six live cards after the approvals round-trips.

## 7. Verification evidence

| Check | Result | Evidence |
|---|---|---|
| `node --check` on client, w891/w877 tests, w891/w877 live scripts, 3 census tests | syntax OK | [syntax-and-diff.txt](../../../reports/evidence/w891-ops-approvals-center/syntax-and-diff.txt) |
| `git diff --check` | clean | same |
| `node scripts/secret-scan.mjs` | passed: 4515 tracked/untracked text files, 0 findings | [secret-scan.txt](../../../reports/evidence/w891-ops-approvals-center/secret-scan.txt) |
| `scripts/branding/check-legacy-branding.mjs` | PASS — 0 unallowed findings (tracked-only guard) | summary.json |
| New W891 VM + static tests | **11 tests / 11 pass / 0 fail** | [vm-tests.txt](../../../reports/evidence/w891-ops-approvals-center/vm-tests.txt) |
| Existing W877/W886 tests (with one allowlist assertion updated) | **14 tests / 14 pass / 0 fail** | same log (25 total) |
| Related existing suites (approvals inbox/UI, nav, sidebar model/UI/roving, quick controls, token bridge/conformance/audit, responsive shell + audit, mobile polish, UI copy accuracy, help re-audit, a11y residual, v3 UX integration, settings registries, switch e2e) | **174 tests / 168 pass / 6 opt-in skips / 0 fail** | [related-tests.txt](../../../reports/evidence/w891-ops-approvals-center/related-tests.txt) |
| Live Chromium temp runtime + loopback IdP | **ok:true**, Chromium 161.0.8219.4 headless, 2026-12-26T14:29:12Z–14:29:28Z | [live-evidence.json](../../../reports/evidence/w891-ops-approvals-center/live-evidence.json), [live-run.txt](../../../reports/evidence/w891-ops-approvals-center/live-run.txt) |
| Real Dev runtime read-only loopback probe (`127.0.0.1:3996`) | `GET /api/v1/approvals` → **200 `{"approvals":[]}`** (real empty; 0 rows); `GET /api/v1/health` → 200 Vanthor Dev; no cookies/credentials/writes | [dev-runtime-loopback-read.json](../../../reports/evidence/w891-ops-approvals-center/dev-runtime-loopback-read.json) |
| Pinned hash tests (`v10-h08…`, `v10-help-new-ui-triggers…`) | **expected failures only on `v3ClientSha256`** (`9d95591f…` → `0e9e6d2c…`); w678 refresh required | summary.json `verification.knownExpectedFailures` |

### Live Chromium run — what was actually observed (synthetic temp runtime only)

Temp in-memory SQLite through all migrations, fresh temp data dir, dynamic loopback port, loopback test IdP, headless Chromium. Synthetic seed: 4 compute nodes, 4 models, 2 goals and **6 approvals created/decided on the node side through the real owner API in the temp runtime only** (`POST /api/v1/approvals`, `POST /api/v1/approvals/:id/decide`): a pending high-impact `deploy_release` with full request context, an approved `project_export`, a rejected `documentation_review`, an expired `tool.call`, an invalidated `documentation_review` (digest mismatch), and a pending minimal `tool.call` without optional context fields. The browser UI never sent a non-GET request. Ground truth was the owner-session `GET /api/v1/approvals` on the same temp runtime: **6 rows — pending 2, approved 1, rejected 1, expired 1, invalidated 1**.

- **Open:** keyboard Enter on the focused sidebar `ops:overview` entry → overview settled with exactly **6** GETs (all `GET`, no query), **0** approvals requests. Internal nav rendered with two buttons: `ops-section-overview` active (`aria-current="page"`, `data-ops-section-active="1"`), `ops-section-approvals` inactive; sidebar still exactly **1** Operations Center entry and 4 modes; URL, history, route view and primary experience unchanged; composer hidden; view class `view ops-center-view`.
- **Switch to Approvals Center:** keyboard Enter on focused `#ops-section-approvals` → exactly **1** request, `GET /api/v1/approvals` (no query). Header subtitle `Approvals Center — read-only`; section title `Approvals Center`; focus moved to `#ops-center-title`; approvals tab active, sidebar still one active `ops:overview`; no non-GET requests. Overview remained cached (6 requests total for overview, not repeated).
- **Rendered rows match ground truth:** 6 rows in the exact API order; each row's status pill, heading, fields (decision title, requesting principal, workspace as reported/Not reported, scope target, action kind, risk, impact, reason Not reported, expiry timestamp, payload digest exactly when present, contextRecorded, capability hint), high-impact chip and optional extras were compared against ground truth row by row. Specific observations: pending high-impact `deploy_release` showed `◷ Pending`, title "Deploy W891 synthetic release to staging", real owner principal as requester, real workspace id, impact text, `Payload digest (sha256) …`, `Request context recorded: Yes`, capability "can decide", cost `USD 1250 minor units (estimated)`, alternatives, rollback, environment; approved row showed `✓ Approved` (and is classified high impact by the real runtime because `project_export` matches the high-impact kind rule); rejected/invalidated showed their states and recorded decision; minimal pending `tool.call` showed Decision title / Workspace / Impact / Reason = **Not reported** with heading `tool.call`. Summary: `6 approval row(s) reported`, chips `◷ Pending 2`, `✓ Approved 1`, `✕ Rejected 1`, `⌛ Expired 1`, `⊘ Invalidated 1`.
- **Idle:** 2.1 s idle after opening stayed at 1 approvals request; explicit `#ops-refresh` click → exactly **1** more approvals GET and 0 overview GETs; a further 1.5 s idle stayed unchanged. No polling.
- **Section switches:** clicking/keyboard Enter on `Executive Overview` → **0** requests, overview still `6 of 6 sources available` with all six live cards from cache and header subtitle restored; focusing the overview tab and pressing **ArrowRight** → Approvals Center with **0** requests, focus on `ops-section-approvals`; **ArrowLeft** → overview with **0** requests, focus on `ops-section-overview`.
- **Responsive / overflow:** measured on the approvals section at 1440×900, 720×900, 390×844: document scrollWidth equals innerWidth (1440/720/390), root client=scroll width (1116/696/366), view client=scroll (1164/720/390), no measured box exceeds the viewport. Screenshots: `approvals-desktop-1440.png`, `approvals-tablet-720.png`, `approvals-mobile-390.png`.
- **Close from approvals:** Back (`#ops-close`) → overlay gone, URL restored, composer visible, view class `view chat-view`, sidebar active `mode:chat`, route status restored, **0** Operations Center/approvals reads on close.
- **Reopen after close:** fresh overview open = 6 GETs again, then fresh Approvals Center = exactly 1 approvals GET (both caches were dropped on close).
- **Drill-down:** clicking a row's "Review in Approvals inbox" → URL `view=approvals`, existing `[data-v3-approvals-view="1"]` panel rendered, overlay gone, existing read-only approval detail modal visible and mentioning the drilled row id; requests during the drill were `GET /api/v1/approvals` only, **mutations: []**; primary experience unchanged.
- **Arabic / RTL:** fresh route, locale `ar`: sidebar Arabic group, overlay subnav `النظرة التنفيذية` / `مركز الموافقات`, `aria-label="أقسام مركز العمليات"`; opening Approvals performed exactly one GET; root `dir="rtl" lang="ar"`, title `مركز الموافقات`, header `مركز العمليات`, subtitle `مركز الموافقات — للقراءة فقط`, Arabic status text (`اكتملت القراءة الحية … · 6 صف موافقة`), Refresh `تحديث` + Arabic aria-label, Back `رجوع إلى المحادثة`, first row pill `◷ قيد الانتظار`, risk `أثر عالٍ`, reason `غير مُبلّغة`, Arabic source/boundaries headings. No overflow at 1440 and 390 RTL (root 366/366 at 390). Screenshots `approvals-ar-rtl-1440.png`, `approvals-ar-rtl-390.png`; overview with section nav `ops-overview-with-section-nav-1440.png`.
- **Non-owner:** second signed-in context as verified non-owner opened the overlay (blocked on overview), then clicked Approvals Center → blocked note `non_owner` on the approvals section, **0** requests from any path, Refresh disabled, 0 rows, no empty/unavailable/status/total, no source card, no drill-down, sidebar still one active `ops:overview`. Node check: non-owner `GET /api/v1/approvals` → 200 with **0** rows and none of the owner's approval ids. Screenshot `approvals-nonowner-blocked-1440.png`.
- **Errors observed:** `pageErrors: []`, `consoleErrors: 0`, `serverErrors: []`; one benign `net::ERR_ABORTED` for `/api/v1/workspaces` during the locale-reload navigation, recorded.

### Real Dev runtime read-only loopback

`GET http://127.0.0.1:3996/api/v1/approvals` (no cookies, no credentials, no writes) on 2026-12-26T14:29:45Z returned **200 `{"approvals":[]}`**; `GET /api/v1/health` confirmed `Vanthor Dev 0.1.0`. That is a real empty inbox for the Dev runtime — a real runtime opened in this state would show the real zero "No approvals reported", not invented rows. The installed Dev app bundle was not rebuilt; the new UI itself was exercised only in the temp-runtime Chromium run above.

### Cumulative CSS census tests advanced for this additive slice

Three existing test files pin counts over everything appended after the V10 block (which includes W877 and now W891). W891's additive CSS adds 2 phone `@media` rules and 3 logical margin/padding longhands, so the pinned expectations were advanced with comments (verified HEAD was 12/12 `@media` and 76 logical mentions; working tree is 14/14 and 79) and all three suites pass:

- `apps/local-runtime/test/v10-ux-mobile-polish.test.js`: V10-block `@media` count 12 → **14**.
- `apps/local-runtime/test/v10-ux-responsive-shell-independent-audit.test.js`: `uxLive` `@media` count 12 → **14**.
- `apps/local-runtime/test/v10-p101-token-integration-independent-audit.test.js`: `logicalMarginPaddingMentions` 76 → **79**.

These are reported for the integrator/w678; no pin/allowlist file (R01, help inventory JSON, allowlists) was edited.

### w678 handoff — v3-client/style stats + hashes

| File | Before (`69e0c7fa`) | After (W891 working tree) |
|---|---|---|
| `apps/local-runtime/src/v3-client.js` | 40,788 lines · 3,345,176 bytes · `9d95591fe8abcbf596a059f33bfd924b18361e7d9ff515356ff545e1884e7c96` | **41,427 lines · 3,389,624 bytes · `0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3`** |
| `apps/local-runtime/src/v3-style.css` | 2,874 lines · 237,231 bytes · `73c14644dc3343b52c333039095b333068abea76ecb6f64d01d7e22e76c0798f` | **2,930 lines · 242,493 bytes · `4f7c7f01922c3e3f88a1871a2d7a59473b2d4aae5f7ee70ec8d7a74e02493033`** |

Diff numstat: `v3-client.js` +648/−9; `v3-style.css` +56/−0. Validation pin needing w678 refresh: `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` `pinnedInputs.v3ClientSha256` (old `9d95591f…`). Tests `v10-h08-help-ui-inventory-validation.test.js` and `v10-help-new-ui-triggers.test.js` fail only on that hash; all other assertions in those files passed. (`v10-qa01-faultlab-wiring…` / `v10-qa01-permission-rehearsal…` could not load in this worktree because the shared `node_modules` lacks the `@shall/shall-marketplace` link — pre-existing dependency-link issue, reproduced by tests that import `app.js`, unrelated to W891. A temporary local link to the worktree packages was used only to run the temp runtime/live script and removed before commit.)

## 8. Files changed for this slice

- Source: [v3-client.js](../../../apps/local-runtime/src/v3-client.js) (state/section hooks + W891 block), [v3-style.css](../../../apps/local-runtime/src/v3-style.css) (W891 section).
- New test: [w891-ops-approvals-center.test.js](../../../apps/local-runtime/test/w891-ops-approvals-center.test.js) — 11 tests: static contract; reachability/ARIA/no-route; keyboard roving; owner/auth zero fetch; real populated mapping; real empty + malformed fail-closed; HTTP/timeout/network section-local + recovery; request discipline/cache/single-flight/failed refresh; escaping/redaction/Arabic RTL; W886 chrome/close/auth reset with late approvals response; drill-down to existing inbox.
- Updated test assertions: `w877-ops-center-ui.test.js` (control allowlist includes `data-ops-section`; 14/14 still pass), and the three cumulative CSS census expectation lines listed in §7.
- Updated script assertion: `scripts/audit/w877-ops-center-ui-live.mjs` (control allowlist includes `data-ops-section`; historical w877 evidence not rewritten).
- New audit script: [w891-ops-approvals-center-live.mjs](../../../scripts/audit/w891-ops-approvals-center-live.mjs).
- Evidence: [reports/evidence/w891-ops-approvals-center/](../../../reports/evidence/w891-ops-approvals-center/) — `summary.json`, `live-evidence.json`, `live-run.txt`, `vm-tests.txt`, `related-tests.txt`, `syntax-and-diff.txt`, `secret-scan.txt`, `dev-runtime-loopback-read.json`, `screenshots/` (8 PNGs).

## 9. Residual — explicitly not in this slice

- **Not the approvals control plane.** Read-only snapshot only: no approve/reject/request-changes/invalidate/revoke controls, no confirmation dialogs, no actor/digest authority, no mutations. Real decisions remain in the existing Approvals inbox (drill-down) where the existing backend authority applies.
- **One source only:** `GET /api/v1/approvals`. Other approval families (v7 egress approvals, v7 policy approvals, Mission Control runtime approvals) are neither read nor merged; the boundary copy says so.
- **No filters/search/status tabs/pagination/sorting:** rows render in the endpoint's order; the endpoint currently returns all readable statuses.
- **No bookmarkable URL** for the section; overlay state only, fresh open starts on the overview.
- **Honest gaps in the source:** `reason`, a dedicated title field, `created_at`, per-decision audit trail and requester display name are not returned by the list route and read Not reported / raw principal id; payload digest is tamper-evidence, not the raw payload. `pending` rows whose expiry time has passed are shown with the recorded state and expiry timestamp as returned (the runtime sweeps expired rows on list).
- **Top sidebar labelling:** the single entry keeps the W877 label `Operations Center: Executive Overview`; the active internal section is shown in the overlay subnav and header subtitle, so the top sidebar does not need section entries.
- **Evidence limits:** headless Chromium viewport emulation at 1440/720/390 with synthetic temp-runtime data; no physical phone, native WKWebView or screen-reader pass. The live evidence is not production/Dev UI evidence; the real Dev check is a read-only loopback endpoint read (empty).
- **Pins:** `v3ClientSha256` pins stale until w678 refresh (reported); three cumulative CSS census expectations were updated in-place for this additive slice (reported); no R01/allowlist edits. No push/PR/fetch/gh, no full L4.
