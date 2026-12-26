# W877 — Operations Center Wave 1: global destination + read-only Executive Overview

> **Status:** IMPLEMENTED + VM_TESTED + LIVE_CHROMIUM_TESTED on a temp runtime · **Wave:** Operations Center Wave 1 (first slice only, not the full Operations Center)
> **Worker:** `w877-ops-center-ui` · **Tree:** `tree-5b69afa374319480`
> **Branch:** `swarm/operations-center-ui-overview` · **Worktree:** `.worktrees/worker-877-ops-center-ui`
> **Verified HEAD:** `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29` · **As of:** 2026-12-26 ~16:20 GST
> **Evidence:** [summary.json](../../../reports/evidence/w877-ops-center-ui-overview/summary.json) · [live-evidence.json](../../../reports/evidence/w877-ops-center-ui-overview/live-evidence.json) · [vm-tests.txt](../../../reports/evidence/w877-ops-center-ui-overview/vm-tests.txt) · [related-tests.txt](../../../reports/evidence/w877-ops-center-ui-overview/related-tests.txt) · [screenshots](../../../reports/evidence/w877-ops-center-ui-overview/screenshots/)
> **Local only:** no push/PR/fetch/origin/gh, no Kiorly, zero spend, no external network, no production data. No full L4.

## 1. Answer first

The grouped side navigation now carries an additive **Operations Center → Executive Overview** destination, reachable from any workspace, project or conversation. Opening it paints a **read-only, cross-workspace Executive Overview** in the existing view host while the underlying route stays on Chat / Code / Game Studio / Marketplace. Chat, Code and Game Studio remain the primary modes (`EXPERIENCE_IDS` untouched); the destination is **not a fourth primary mode**, and it does **not** duplicate the project Mission Control view or modify Mission Control Settings.

The overview reads **six existing authoritative read-only GET routes**, once each per open and once each per explicit Refresh, and maps their real values with source, scope, definition and freshness. Missing/failed sources are shown section-locally as **Unavailable**; unknown fields read **Not reported**; zero is shown only when the endpoint actually returned zero. Tokens/cost are **not** aggregated or fetched globally. There are **no state-changing actions**: only Refresh, Back and links to existing surfaces (Compute Network, Settings → Runtime diagnostics, Settings → V7 Controls → Storage admission, Settings → Models, Settings → V7 Mission Control, Approvals inbox, and project-scoped Outcome Economics when a project is selected).

**EXCLUSIVE scope changed:** `apps/local-runtime/src/v3-client.js` (+New Operations Center block + small additive hooks) and `apps/local-runtime/src/v3-style.css` (+Operations Center section). **New files only:** test, live audit script, this report, evidence directory. `app.js`, `sidebarModel.js`, `experienceRoute.js`, `VIEW_META`, existing Mission Control/Settings panels, w875 docs, pins/R01 and all existing tests were left untouched.

## 2. Navigation, active state and overlay semantics

| Aspect | Behaviour |
|---|---|
| Group | `Operations Center` (Arabic `مركز العمليات`) inserted after the primary Modes group, before Quick actions. One implemented entry: `Executive Overview` (`النظرة التنفيذية`), id `ops:overview`, native `<button>`. No fake “coming soon” entries. |
| Primary modes | Chat, Code, Game Studio, Marketplace unchanged; no fourth mode; `EXPERIENCE_IDS` unchanged. |
| How it works | `sidebarModel.js` is untouched. `opsCenterAdaptSidebarModel()` adapts the rendered view model (adds the group/entry, rebuilds `entries`/`focusOrder`/roving tab stop/active ids). Opening sets a module-local overlay state and repaints `#v3-view`; **`nav.route` is not changed**. |
| Active state | While open, the Operations Center entry is the single `aria-current="page"` and the underlying destination is no longer marked current. Exactly one `aria-current` is maintained. Closing restores the underlying active entry. |
| Keyboard / focus | Native button, roving `tabindex` follows the existing sidebar model, ArrowDown reaches `ops:overview` from the last mode, focus returns to the entry after render. Live Chromium opened the overview with focus + **Enter**. Back (`#ops-close`) returns focus through the existing header/sidebar render. |
| Leaving | Sidebar navigation to any other destination, clicking the destination already underneath (same-route branch), Back (`#ops-close`), Open Account settings, sign-out/lock/account reset, locale change handled below, and popstate/route changes all close the overlay. No Operations Center refetch happens on close. |
| Not a route | There is **no URL** for the overlay in Wave 1 (documented in the UI’s “Boundaries of this first slice”). The underlying URL stays intact. Browser reload returns to the underlying route. |
| Locale | Group/entry labels, page kicker/title/intro, every card label/definition/status/error and boundary copy have Arabic strings; overlay root gets `lang="ar" dir="rtl"` when Arabic is active. Locale change while open repaints from already-loaded state without any refetch. |
| Mobile / RTL | CSS uses logical properties, fluid `repeat(auto-fit, minmax(min(100%, 300px), 1fr))` grids, stacked meta at ≤640px and single-column at ≤380px. Live overflow measurements pass at 1440, 720, 390 (EN) and 1440/390 (AR RTL). Status is text-labelled, never colour-only. No motion declarations were added. |

## 3. Authoritative sources and exact definitions

All six are existing, owner-gated, GET-only read routes. The Operations Center issues them in parallel via `api(path, { method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' }, signal })` with an `AbortController` timeout of 15 s and a single-flight guard.

| Card | Source | Mapping / definition (shown on the card) | Scope | Freshness shown | Failure |
|---|---|---|---|---|---|
| Runtime health | `GET /api/v1/health` | Raw `status` (no derived score), app, version, data-profile id; raw `dataDir` never rendered. | This local runtime instance (loopback). | Server time + read time. | 403/404/503/other/timeout/network/invalid → Unavailable |
| Compute worker nodes | `GET /api/v1/compute/nodes` | Active = `status === 'enrolled'`; Online/Degraded/Offline/Unknown counts from runtime heartbeat-projected `networkHealth`; paused/revoked counted separately and never as online; latest heartbeat and stale count. | Instance owner’s compute nodes across all projects. | Latest heartbeat + stale count + read time (or “No heartbeat reported”). | Same; invalid node shape fails closed |
| Device storage | `GET /api/v1/v7/storage/admission` | Validated by the existing strict `storageAdmissionEnvelopeView` read-only contract; snapshot `freeBytes`/`totalBytes` formatted, computed free %, pressure level + label + reasons (first 4 codes). | This device volume (runtime data volume), owner-scoped; not project-scoped. | `capturedAt` + `generatedAt` + read time. | Same |
| Models | `GET /api/v1/models` | Catalog entries with `source === 'ollama'` and `lifecycle` in `active`/`qualified` — the same rule as the chat model selector; shows total catalog, local-not-admitted and other-source counts. Explicitly catalog admission, **not** a live model call/load test. | Instance model catalog (all projects). | Read time + explicit “catalog response has no generated timestamp”. | Same |
| Missions & work | `GET /api/v1/v7/mission-control` (no query/filter) | Owner-wide Mission Control **goal rows**: `summary.rowCount`, positive `byState` counts, `rowsNeedingAction`, `completedGoals`; running prompt runs from `runtime.sources.runningPromptRuns` when numeric. Absent optional fields read Not reported, never zero. Not a project task total. | Instance owner — all workspaces/projects. | Projection `generatedAt` + read time. | Same |
| Governance diagnostics | `GET /api/v1/v7/governance/diagnostics` (default limit) | Strict contract check (`shall.governance.diagnostics.v1`, version 1, `readOnly:true`, `advisoryOnly:true`, `actionsAvailable:false`); `summary.status`, `findingCount`, critical/warning/info, `pendingEffectiveApprovalCount`, `activeEmergencyStopCount`, `stopControlDisplay`, top finding severity/code. | Instance-wide owner-only diagnostics; approvals are instance-wide and may differ from the per-principal Approvals inbox. | `asOf` + read time. | Same |
| Tokens & cost | **Not called** | Explicit **Not reported in this global view** card: token accounting and budget forecast are project-scoped and require a project id; this slice does not sum across projects and makes no cost claim. Existing project-scoped endpoints are named in the card but not called. | Project-scoped only — no global aggregate. | “Nothing requested; project-scoped.” | n/a (no fetch) |

The “mission/task counts only if existing global/authorized endpoint exists” rule is met by `GET /api/v1/v7/mission-control` without filters: it is a global, owner-authorized projection over all authorized owner workspaces. If that endpoint is unavailable, the whole Missions card reads Unavailable (never zero). If only `runtime.sources` is absent, running prompt runs reads **Not reported**.

### Failure vocabulary

`403` → owner access required; `404` → not exposed by this runtime; `503` → runtime reports this source unavailable; other HTTP → refused / runtime error; `AbortError` → no answer within 15 s; network rejection → runtime did not answer; response shape mismatch → invalid contract, no fields shown. Every failed card shows a **✕ Unavailable** badge and text; the status strip reports `partial` or `failed`; a failed explicit Refresh replaces the previous live value (no stale data). `401`/`423` map to session ended/locked and normal auth settlement closes the overlay.

## 4. Owner/auth gate — zero fetch when blocked

`opsCenterAccess()` mirrors the existing owner-only Settings card gate (`storageAdmissionAccess`): `locked` → blocked; `!authContentAllowed()` → `checking` (pending) or `signed_out`; `!ownerOnlyUiAllowed()` → `non_owner`; `phase === 'pending'` → `checking`; otherwise owner. The same existing helpers (`authContentAllowed`, `ownerOnlyUiAllowed`) are used; no new auth backend or role model was invented.

- **Signed-out, pending/checking, locked and signed-in non-owner** render a blocked note (`data-ops-blocked="…"`) stating that zero requests were sent and no runtime data is shown. Refresh is disabled/omitted; no metric cards, no zero/healthy placeholders, and **zero Operations Center (and zero total) fetch calls** (VM-proven for every blocked state).
- Live proof: a second Chromium context signed in via the loopback IdP as a verified non-owner (`isInstanceOwner:false`) opens the destination from the grouped sidebar, gets the owner-only blocked note, **0 Operations Center requests**, 0 cards, disabled Refresh; the same cookie receives 403 from the runtime on `/api/v1/v7/mission-control`, `/api/v1/v7/governance/diagnostics` and `/api/v1/v7/storage/admission`.
- State isolation: `opsCenterUi` holds the loaded results only in module memory; it is cleared on close, in `resetWorkspaceMemory()` (every sign-out/lock/account switch increments the auth epoch), on `renderAuthScreen()`, and on every route change; `requestSeq` discards late responses. No persistence/localStorage of Operations Center data.

## 5. Request discipline, no polling, no mutations

- **On open:** exactly 6 same-origin GETs, one per source, no query string, in parallel; all verified `GET`, `cache:'no-store'`, `credentials:'same-origin'` in VM and live traces.
- **On explicit Refresh only:** `#ops-refresh` click (or keyboard Enter on it) triggers one more GET per source. A second Refresh while loading is ignored (button disabled + single-flight guard).
- **No polling:** no timer or interval calls `loadOpsOverview`. On open, passive timers from the underlying view (queue, chat, progress, approvals, settings V7) are cleared/stopped. Idle 2.1 s after open stays at 6 requests; after Refresh (6 more) a further 1.5 s idle is unchanged; resizing and re-rendering header/nav/sidebar never refetch. Live evidence records `openRequests:6, afterIdle:6, afterRefresh:6, afterSecondIdle:6`.
- **No mutations:** the Operations Center block contains no `POST/PATCH/PUT/DELETE`, `post()`, `patch()`, `fetch()`, `setInterval(` or timer-driven reload. The only controls are Refresh, Back and drill-down navigation buttons; no inputs/selects/textareas exist in the view (live `inputCount: 0`). `automaticAction:'none'` governance projection is only displayed, never acted on.
- **Failures section-local:** each source settles independently in `Promise.allSettled`-style wrappers; a 403/404/503/throw/shape failure in one card leaves the others live. Live VM covers 503 health, 403 compute, 404 storage, invalid-shape models, network-failed mission with governance still live and status `partial` (1 of 6 available, 5 unavailable). All-fail case shows `failed` and no zero/healthy/nominal values.
- **Bounded:** 15 s AbortController per source; 6 requests max per round; one round in flight; no automatic retry loop.

## 6. Verification evidence

| Check | Result | Evidence |
|---|---|---|
| `node --check` on client, VM test, live script | syntax OK | [syntax-and-diff.txt](../../../reports/evidence/w877-ops-center-ui-overview/syntax-and-diff.txt) |
| `git diff --check` | clean | same |
| `node scripts/secret-scan.mjs` | passed: 4435 tracked text files, 0 findings | [secret-scan.txt](../../../reports/evidence/w877-ops-center-ui-overview/secret-scan.txt) |
| New W877 VM + static tests | **11 tests / 11 pass / 0 fail** | [vm-tests.txt](../../../reports/evidence/w877-ops-center-ui-overview/vm-tests.txt) |
| Relevant existing suites (sidebar model/UI, v62 nav/route, RTL settings, v62/v65 registry, responsive shell, help re-audit, UI copy accuracy, token integration, a11y matrix, shell quick controls) | **131 tests / 129 pass / 2 opt-in browser skips / 0 fail** | [related-tests.txt](../../../reports/evidence/w877-ops-center-ui-overview/related-tests.txt) |
| Live Chromium temp runtime + loopback IdP | **ok:true** — owner 200/isInstanceOwner true, non-owner false; keyboard Enter opened; 6 GETs all 200 no query; idle no refetch; Refresh +6 only; storage drill-down active card; RTL/Arabic; no overflow at 1440/720/390; non-owner zero Ops requests | [live-evidence.json](../../../reports/evidence/w877-ops-center-ui-overview/live-evidence.json), [live-run.txt](../../../reports/evidence/w877-ops-center-ui-overview/live-run.txt) |
| Pinned hash test `v10-help-new-ui-triggers.test.js` | **expected 4/5**: only `pinnedInputs.v3ClientSha256` (old `197f5d40…` vs new `f336ee93…`) fails; **w678 refresh required**; `VIEW_META` untouched, help re-audit 49-key test passes | evidence in [summary.json](../../../reports/evidence/w877-ops-center-ui-overview/summary.json) `knownExpectedFailure` |

### Actual Dev runtime read-only loopback check

A separate read-only loopback probe of the already-running Vanthor Dev runtime at `127.0.0.1:3996` (no cookies, no credentials, no writes) on 2026-12-26 ~12:20:59Z returned all six sources HTTP 200: health `ok` (Vanthor Dev 0.1.0); compute `1 registered / 1 enrolled / 1 online / 0 degraded / 0 offline / 0 paused / 0 revoked` — node `vanthor-intel-worker` reported `networkHealth: online`, `heartbeatStatus: fresh`, `heartbeatAgeMs ≈ 50 s`, `lastHeartbeatAt: 2026-12-26T12:20:09.176Z`; storage pressure `warn` (`warn-free-bytes`) with a real free/total snapshot; models `4` catalog rows all `ollama:active` → 4 admitted; Mission Control `rowCount: 0` (real empty, not invented), running prompt runs 0; governance `nominal`, 0 findings, 0 pending effective approvals, 0 active emergency stops, stop control `active`. Raw compact observation: [dev-runtime-loopback-read.json](../../../reports/evidence/w877-ops-center-ui-overview/dev-runtime-loopback-read.json). The installed Dev app bundle was not rebuilt; the new Operations Center UI itself was exercised in the temp-runtime Chromium run below.

### Live test design (clearly synthetic)

Temp in-memory SQLite through all migrations, fresh temp data dir, dynamic loopback port, loopback test IdP, headless Chromium 161. Synthetic seed in the temp runtime only: 4 compute nodes (Device B synthetic online, Device C degraded, Device D offline, Device P paused via `computeNetwork.registerNode/heartbeatNode/setNodeStatus`), 4 catalog models (2 ollama active/qualified, 1 ollama disabled, 1 openai active), 2 goals created through the real owner Goals API (one activated), 1 pending approval row. Ground truth was computed from the same six owner-session GETs and compared with the rendered DOM. Live card values observed: `Status: ok`; `3 active of 4 registered` (`Online 1`, `Degraded 1`, `Offline 1`, `Active 3 · paused 1 · revoked 0`); real storage snapshot e.g. `121.6 GiB free of 926.3 GiB`, `Pressure: warn (Warning)`; `2 admitted for local routing` (`4 catalog entries · local not admitted 1 · other sources 1`); `2 goal row(s)` (`draft 1`, `active 1`, `Running prompt runs: 0`, `Rows needing action: 0`); `Status: Nominal`, `Findings: 1 (critical 0 · warning 0 · info 1)`, `Pending effective approvals: 1`, `Active emergency stops: 0`, `Stop control: active`; `Tokens & cost` = `Not reported in this global view`.

Live overflow measurements: desktop 1440 → doc scrollWidth 1440, view 1164/1164, root 1116/1116; tablet 720 → doc 720; phone 390 → doc 390, root 366/366; Arabic RTL 1440 root 1116/1116, 390 root 366/390-wide. Only server error in the live run was the existing unrelated `503 /api/v1/updates/status`; one benign `net::ERR_ABORTED` happened on reload for the Arabic pass and is recorded, not hidden. `pageErrors: []`.

### w678 handoff — v3-client/style stats + hash

| File | Before (8e0ebf6f) | After (working tree, uncommitted at time of writing) |
|---|---|---|
| `apps/local-runtime/src/v3-client.js` | 39,782 lines · 3,276,905 bytes · `197f5d4059ad390dc0c71437cebbe350ada44bb8838d401406500f648fe1a310` | **40,767 lines · 3,343,773 bytes · `f336ee93a2444e6960ff8d3a6cb44b32ac612209f204412ae44113b75cbcfe3b`** |
| `apps/local-runtime/src/v3-style.css` | 2,799 lines · 228,853 bytes · `106d491127962fa1e7d559eab5a6ea2968b9a9e117a9ba9816eac936f612db0d` | **2,874 lines · 237,231 bytes · `73c14644dc3343b52c333039095b333068abea76ecb6f64d01d7e22e76c0798f`** |

Validation pin file needing w678 refresh: `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` (`pinnedInputs.v3ClientSha256`); existing tests were not edited by this worker. Commit-added lines: +990/−5 in `v3-client.js`, +75/−0 in `v3-style.css` before final cleanup (final stats above are authoritative).

## 7. Residual — explicitly not in this slice

- **Not the full Operations Center.** Only the read-only Executive Overview + honest boundaries/links exist. Command/control actions, approval decisions, retry/stop/cleanup, budget edits, alerting/notifications, plugins/assets operations are **not implemented** and not claimed.
- **No global cost/token aggregation** (explicit Not reported card); project-scoped Outcome Economics drill appears only when a project is already selected.
- **No time-range, priority or free-text filters**; each card is the latest snapshot from its source and the UI says filters are unavailable in Wave 1.
- **Not a bookmarkable URL/deep link**, and no dedicated Escape shortcut; Back button, sidebar navigation, account-settings route and browser history return to the underlying route. The overlay is intentionally in-app view state.
- **Technical detail language:** all Operations Center labels/copy/errors/status text are Arabic in Arabic mode with `dir="rtl"`; raw endpoint paths/codes stay LTR technical strings. Existing detailed Settings content is unchanged.
- **Live browser run uses synthetic temp-runtime data.** The separately probed real Dev runtime (read-only loopback, see above) showed its compute node online with a fresh heartbeat; the installed Dev app bundle was not rebuilt, so the new UI was only exercised against the temp runtime + synthetic seed. Nothing in production/real data was modified.
- **Evidence scope:** headless Chromium viewport emulation at 1440×900, 720×900, 390×844 plus tall screenshot captures (viewport height temporarily grown at the same width, then restored before overflow measurement); no physical phone, native WKWebView or screen-reader pass. Two opt-in existing browser suites were skipped as designed.
- **Pins:** `v10-help-new-ui-triggers.test.js` pinned client hash is stale until w678 refresh (expected; reported above). No pins/R01/w875/w876 edits. No push/PR/fetch/gh, no full L4.

## 8. Local files

- Source: [v3-client.js](../../../apps/local-runtime/src/v3-client.js) (W877 block + hooks), [v3-style.css](../../../apps/local-runtime/src/v3-style.css) (W877 section)
- New test: [w877-ops-center-ui.test.js](../../../apps/local-runtime/test/w877-ops-center-ui.test.js)
- New audit script: [w877-ops-center-ui-live.mjs](../../../scripts/audit/w877-ops-center-ui-live.mjs)
- Evidence: [reports/evidence/w877-ops-center-ui-overview/](../../../reports/evidence/w877-ops-center-ui-overview/)
- Screenshots: `ops-overview-desktop-1440.png`, `ops-overview-tablet-720.png`, `ops-overview-mobile-390.png`, `ops-overview-ar-rtl-1440.png`, `ops-overview-ar-rtl-390.png`, `ops-overview-nonowner-blocked-1440.png`
