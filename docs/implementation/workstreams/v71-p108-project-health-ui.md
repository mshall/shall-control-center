# V7.1 P1-08 / H05 — owner-only Project Health read-only UI (Settings V7 Controls)

**Status:** **BUILT · FIXTURE_TESTED — owner-only Project Health section is wired into Settings → V7 Controls over the real `GET /api/v1/v7/projects/:projectId/health` route; on-demand, per-project, read-only, fail-closed; 8/8 new tests pass (7 VM + 1 live Chromium E2E). Not merged. 2 pre-existing "UI absent" assertions are now stale (out of this worker's scope — see §7 F1).**
**Branch:** `swarm/v71-p108-project-health-ui` · **Base:** `b93e035b` · **Worktree:** `.worktrees/worker-478-project-health-ui`
**Task ID:** `SW-478/P1-08/H05` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · Chromium 161.0.8219.4

> **Evidence label:** FIXTURE_TESTED. A temp in-memory SQLite runtime through all
> migrations, a temp dataDir, the gated loopback test IdP (verified owner + a real
> signed-in observer, same-tenant non-member and foreign-tenant owner) and real
> headless Chromium exercise the real `createApp` route and the real
> `v3-client.js` / `v3-style.css`. No provider, external network, real owner
> data or secret was touched; the only socket is the loopback test IdP.

## 1. Scope (exactly the assigned files; no app.js)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **+517 / −1 lines** — one route path base, on-demand per-project UI state, strict payload/honesty checker, read-only renderer, project picker + section, loader/handler hooks, owner-block clears, a separate help selector entry; the V7 Controls body now appends `${projectHealthSection}` after `${cqSection}` |
| `apps/local-runtime/src/v3-style.css` | **+25 lines** — additive `.v7-ph*` block after the Context Quality block; theme tokens only, no hex, no physical margin/padding, 620px/380px breakpoints |
| `apps/local-runtime/test/v10-p108-project-health-ui.test.js` | **NEW — 2,585 lines, 8 `node:test` tests** (7 always-run VM tests + 1 opt-in live Chromium E2E) |
| `docs/implementation/workstreams/v71-p108-project-health-ui.md` | **NEW** — this handoff |
| `reports/evidence/v10-p108-project-health-ui-2026-12-23.json` | **NEW** — live E2E evidence record (`ok: true`) |
| `reports/screenshots/v10-p108-project-health-*.png` | **NEW — 12 screenshots**: idle, report top, dimensions, reasons, actions, provenance, unknowns, limitations, dark, RTL, mobile 390, 503 fail-closed |

`app.js`, route modules, adapter/core, schemas, dependencies, lockfiles,
migrations and all pre-existing tests are **unchanged**. `git diff` is limited
to the two client/style files; everything else is new. No merge, rebase, push or
edit outside the worktree.

**Required reading used:** w431 route contract and w445 wiring
(`docs/implementation/workstreams/v71-p108-project-health-route.md`,
`v71-p108-project-health-route-wired.md`), the live
`projectHealthRoute.js` / `projectHealthAdapter.js` / `projectHealth.js`, the
w457 Context Quality UI pattern (same V7 Controls owner-only card) and a real
sample bundle produced by `buildProjectHealthBundle` over the real adapter
sources shape.

## 2. What the owner gets (Settings → V7 Controls → Project Health)

A new `section.v7-section[data-v7-section="project-health"]` rendered inside the
existing V7 Controls owner-only body, appended at the end after the Context
Quality section (this keeps the w439 release literal
`${toolbar}${action}${releaseSection}${readinessSection}`, the w368 stop-control
literal `${readinessSection}${qualificationSection}${stopControlSection}${overview}`
and the w457 CQ literals intact).

- **Project picker:** a labelled `<select id="v3-v7-project-health-project">`
  (`<label for=…>Project</label>`) populated **only** from the existing loaded
  owner project list (`state.projects` for the active workspace). The current
  project is preselected when it is in that list, otherwise the placeholder
  `Choose a project…` requires an explicit selection. With no loaded projects
  (or a non-owner) there is a disabled control and **no request**. Changing the
  picker clears any previous project's report (fail closed); it is the only way
  to retarget the panel. There is no free-text project-id input.
- **Read control:** one button `#v3-v7-project-health-refresh`
  (`data-v7ph-refresh`, `aria-describedby="v3-v7-project-health-note"`), a
  `Last checked by this page` time and an `sr-only` `role="status"
  aria-live="polite"` line. Button labels: **Check Project Health** →
  **Checking…** (`aria-disabled="true"`, still focusable) → **Refresh Project
  Health**.
- **Exact request:** the button builds `/api/v1/v7/projects/<encoded listed id>/health`
  from the selected id (validated single path segment, ≤160 chars, no slash /
  backslash / control chars / padded or dot ids) and calls `api(path)` — a bare
  GET with no query string, no body, no clock, actor or workspace input. An id
  not in the loaded list or an invalid listed id never reaches `fetch`.
- **Idle:** “Not checked yet. Select a project and choose Check Project Health
  to read its server-computed report. This check is read-only: nothing is
  repaired, approved, scheduled, executed or changed.”
- **Report view** (`data-v7ph-view="1"`, `data-v7ph-project-id`,
  `data-v7ph-status`, `data-v7ph-evaluated-at`):
  - KPI grid: overall **server** status + severity + `healthy` + trend;
    project name/id/repository/default branch; server evaluated-at `<time>`;
    primary owner; reason counts; open risks; coverage (`unknown` unless the
    server supplied a value, never inferred); evidence freshness.
  - Honesty note (`data-v7ph-honesty="1"`): server-derived, read-only,
    on-demand; never repairs/approves/schedules/executes/grants/mutates;
    next actions are descriptors only; **Unknown is not healthy**.
  - **Dimensions** — all 8 (`ci`, `checks`, `risks`, `delivery`,
    `dependencies`, `ownership`, `coverage`, `security`) with server status
    badge, severity, blocker/unknown/warning counts, reason codes, provenance
    supplied/reason/sources, and a closed `<details>` with the dimension's
    numeric count fields.
  - **Reasons** — every `report.reasons[]`: code, classification, severity,
    category, message, evidence ids, owner.
  - **Next action descriptors** — every `report.nextActions[]` shown as text
    only, labelled "never sent"; there is no apply/approve/schedule/execute
    control and the view contains **0** `button`, `a`, `form`, `input` or
    `select` nodes.
  - **Evidence freshness / trend** state, counts, thresholds-driven server
    report; trend `unknown` is labelled not comparable when no prior snapshot
    was supplied.
  - **Provenance** — route template, adapter schema/version, `readOnly`,
    verified-session actor `userId`/`accountId`, response `projectId`, all 9
    provenance sections (supplied/reason/sources), all `observed.*` counts
    (repositories, owners, prompt runs + byStatus, findings,
    lifecycleRuns/unreadable, deliveries, integration counters), notes, and the
    report digest.
  - **Unknowns and evidence gaps** — explicit count “N of 8 dimensions unknown”,
    each unknown dimension with its provenance reason / reason codes, plus
    `Provenance marks these sections not supplied: …`. Copy states the server's
    own limitations (CI, dependency inventory, coverage and security posture
    are not persisted by the local runtime) and **Unknown is not healthy**.
  - **Route limitations** — every server `limitations[]` string verbatim.
  - Caveat: the digest is a SHA-256 integrity check, not a signature; the read
    is point-in-time without a snapshot lock; redaction counts when applied.
- **No mutations / no auto-apply:** the only request the UI can make is the
  single `api(path)` GET from an explicit owner activation. There is no
  `autoApply`/`applied` claim, no write path and no optimistic report.

## 3. Access policy (honest finding)

The w445 server route is **project-scoped read** via w58 organization
membership + shares: a real signed-in **observer** with the read-granting
`observer` role gets **200** (verified in the live node matrix, actor = the
observer). Non-member same-tenant and foreign-tenant owners get **404
`authz/not-found`**; the instance owner is **not** a wildcard for a foreign
project; signed-out is 401; POST is 405 + `Allow: GET`.

The existing V7 Controls card is **owner-only in the client**
(`settingsV7ControlsBodyHtml` blocked branch). Therefore an observer sees the
owner-blocked card and sends **zero** Project Health requests. The live E2E
proves this for real signed-in observer, non-member and foreign browser
contexts (zero UI health requests, no section/button/select) and then proves
the route's own answers by a direct same-origin fetch: observer **200 with a
report**, non-member **404**, foreign **404**. Opening this panel to non-owner
members would require changing the V7 Controls owner-only gate (a product
decision, out of scope); no existing access decision was changed.

## 4. Payload validation (`v7PhCheckedPayload(raw, expectedProjectId)`)

Strict shape **and honesty** checker. It rejects (with only the alert and no
stale report) all of these:

- non-object / wrong top-level key set (must be exactly the 10-key route
  allowlist) / wrong schema, version, `readOnly !== true`, route ≠ `{GET,
  /api/v1/v7/projects/:projectId/health}`, non-verified actor with empty ids;
- `projectId` or `report.project.id` or `provenance.projectId` different from
  the project that was requested; wrong adapter schema/version; missing/empty/
  non-string limitations;
- wrong report schema/version/kind, invalid `evaluatedAt`, missing project
  fields, invalid status/severity, `healthy` inconsistent with `status` (or
  `severity` inconsistent with healthy/unknown), non-64-lowercase-hex digest;
- any `report.access` flag that is not read-only (`readOnly:true`,
  `automatic:false`, `executesActions:false`, `mutatesProject:false`,
  `grantsAuthorization:false`, `actionDescriptorsOnly:true`,
  `requiresOwnerAction:true`);
- missing/invalid policy numbers, owner/redaction shapes, summary count
  fields, summary counts that do not equal the reasons buckets, reasons /
  nextActions count mismatch, invalid classifications / evidence-id arrays /
  owners, empty action text;
- missing dimension, invalid dimension status/severity, non-string reasonCodes,
  negative counts, dimension `healthy`/`unknown` severity inconsistency, or a
  dimension claimed healthy while its provenance section is `not_persisted`
  (unknown is not healthy);
- invalid trend/freshness states or arrays, missing provenance
  schema/version/readOnly/projectId, missing provenance sections, invalid
  observed shapes (rows/counts/truncated/unreadable/byStatus/integration), or
  non-string notes.

The UI does not recompute the canonical SHA-256 report digest itself (the
route does, before returning; w431/w445). It validates digest format plus
shape/consistency. On any refusal `settingsV7Ui.ph` is cleared and
`phError.kind === 'invalid'`.

**Escaping:** every dynamic string passes `esc()`; the VM test forges
`<script>`, `<svg onload>`, `<iframe>`, `<img onerror>`, `<em>` and `<b>` in
project name / reason code+message / action text / limitations / provenance
notes and proves they are rendered as escaped text with no raw tag.

## 5. Accessibility / responsive

- Section is `aria-labelledby="v3-v7-project-health-title"`; `<h4>Project
  Health</h4>` heading; seven `<h5 id=…>` sub-headings each referenced by its
  section's `aria-labelledby` (`v3-v7-ph-dimensions-title`, `-reasons-`,
  `-actions-`, `-freshness-`, `-provenance-`, `-unknowns-`, `-limitations-`).
- Picker has a real `<label for>`; both the select and the read button are
  described by the read-only note (`aria-describedby`); loading is a visible
  `role="status"` region plus a sr-only `role="status" aria-live="polite"`
  line; errors use `role="alert"`; `<details>` disclosures are native and
  keyboard-toggleable.
- Focus returns to `v3-v7-project-health-refresh` after the repaint (asserted
  in both VM and Chromium). The VM test triggers the first read via focus +
  **Enter**; the same delegated handler runs.
- Token-only CSS (`var(--line)`, `var(--surface-2)`, …), no hex, no external
  assets, no physical margin/padding; `min-width:0` + `overflow-wrap:anywhere`;
  KPI grid 2-up ≤620px and 1-up ≤380px; select+picker stack on mobile.
- Live Chromium proved: no horizontal overflow at 1440×900 and 390×844;
  dark theme (`data-theme="dark"`) changes computed text colour; `dir="rtl"`
  flips computed direction with no overflow; read button height 40px
  (mobile 40px / width 332px).
- **Not claimed:** no screen-reader certification, physical phone, WKWebView or
  Arabic translation audit (RTL is a layout proof only).

## 6. Tests / commands / evidence

From the worktree root (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-p108-project-health-ui.test.js` | **7 pass, 1 skipped** (live opt-in) |
| `SHALL_V10_P108_PROJECT_HEALTH_UI_E2E=1 SHALL_V10_P108_PROJECT_HEALTH_UI_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V10_P108_PROJECT_HEALTH_UI_E2E_EVIDENCE=reports/evidence/v10-p108-project-health-ui-2026-12-23.json SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core node --test --test-reporter=spec apps/local-runtime/test/v10-p108-project-health-ui.test.js` | **8/8 pass** (Chromium 161.0.8219.4; ~12.3 s) |
| targeted UI/token/help/route regressions (CQ UI, release UI, stop-control UI+a11y+help, token audit+conformance, help hooks ×3, all project-health route/adapter suites) | UI/token batch **46 tests: 38 pass, 0 fail, 8 skipped**; help hooks **15 tests: 12 pass, 0 fail, 3 skipped**; route/adapter batch **89 tests: 84 pass, 5 fail** — 2 stale "UI absent" + 3 pre-existing open-finding tests (§7) |
| `node scripts/secret-scan.mjs` | see §8 |
| `cd apps/local-runtime && node --test --test-concurrency=2 test/*.test.js` | see §8 (full suite accounting) |
| all `packages/*` suites | see §8 |

### VM tests (mocked fetch, real client source, Node VM)

1. **Static** — path base constant, one `api(path)` call site built only by
   `v7PhPathFor` (encoded single segment; no query, dot/slash/backslash/control
   ids refused), section composed in V7 Controls after the existing sections,
   the payload must match the requested project, previous snapshot cleared
   before every read, no control/link/form/fetch inside any report renderer,
   honesty copy, no `autoApply:true`/`applied:true`, token-only CSS
   breakpoints, real `diagnostics.check` help selector entry.
2. **On demand + real shape** — V7 pinned load/15 s poll/toolbar Refresh never
   request Project Health; a keyboard/click action sends exactly one bare GET
   to `/api/v1/v7/projects/p1/health`; the rendered view matches the real
   payload (status, evaluated-at, owner, reasons, 8 dimensions, 4 unknown
   dimensions, provenance/observed, limitations, digest, honesty copy); no
   action control inside the report; all heading/label/live/focus assertions.
3. **Malformed/dishonest + escaping** — 55 invalid/dishonest variants refused
   by the checker and 4 dishonest 200 responses refused over the wire with any
   previous view cleared; XSS shapes in ids/messages/actions/limitations/notes
   escaped.
4. **Not optimistic / held response** — loading state with `aria-disabled`
   focusable control, no guessed/stale report, second click is a no-op,
   previous report cleared while re-reading, held 200 paints the new timestamp,
   a real 503 envelope settles to only the alert and re-enables.
5. **Fail closed** — 401/403/404/405/500/503 all clear `ph`, set the right
   error kind/status, leave no stale reason text; missing selection and
   `p1/../../admin` listed id send no request and produce a clear error;
   picker change clears old report; a listed id with a space is URL-encoded to
   `p%202`; non-owner sends zero V7 requests and has no section; owner-block
   transition clears loaded state.
6. **Retry** — failure then success returns a report; a second successful read
   reflects new server values; all three reads are bare GETs to the exact path.
7. **No loaded projects** — disabled select/read control, no request, no report.

### Live E2E (real `createApp`, in-memory SQLite through all migrations, real Chromium)

- Owner `GET` → **200**, `cache-control: no-store`; real payload schema
  `shall.projectHealthRoute.response.v1`, `evaluatedAt =
  2026-12-23T00:00:00.000Z` (injected `v7Now`), status **unhealthy**,
  severity **high**, **8** reasons, **8** next actions, **21** limitations,
  **9** provenance sections, **4 of 8** dimensions unknown (`ci`,
  `dependencies`, `coverage`, `security`); real seeded rows (2 prompt runs +
  1 verification run + 1 open high finding) produce the report via SELECTs;
  owner actor = verified session; observer actor = the observer.
- Real auth matrix at node level: owner 200; observer 200; same-tenant
  non-member 404 (`authz/not-found`, no report); foreign owner 404; owner
  reading the foreign project → 404; signed-out 401; owner POST → 405 with
  `allow: GET` and no report. Query spoof (`ownerId`, `projectId`, `now`,
  `databasePath` = ATTACK) leaves the `report` deep-equal and never echoes the
  attacker values.
- Real Chromium owner flow: UI sign-in via the loopback IdP → gear → Settings →
  V7 Controls; before click **0** project-health requests and the idle panel
  shows the real project as a select option (`W478 Project Health live
  project`). The test explicitly selects the listed project (selection alone
  sends nothing), focuses the button and presses **Enter**: exactly one GET to
  the exact URL with `postData:null`. The rendered real report has 8
  dimensions matching the server statuses, 8 reasons, 8 action descriptors,
  4 unknown dimensions, 9 provenance sections, 21 limitations; **0**
  buttons/links/forms/inputs inside the view; focus back on the read control;
  headings/labels/live/described-by present; no horizontal overflow.
- Real **503** fail-closed: the test inserts corrupt
  `v7.lifecycle.integration.state` in the live temp DB, clicks Refresh and
  receives a **real 503 `state_corrupt`** (no `route.fulfill` emulation): the
  view is removed, only the alert (503) remains, no stale reason nodes/text,
  button back to **Check Project Health**, corrupt bytes still exactly
  `{not-valid-json` (no repair). The row is then deleted and the next click
  restores the real 200 report.
- Every page-level project-health request (3: initial 200, real 503, recovery
  200) is a GET to the exact path with `postData:null` — no query, no body.
- Real signed-in **observer**, **non-member** and **foreign** browser contexts:
  V7 Controls shows the owner-blocked card; **zero** project-health UI
  requests; no section/button/select. A direct same-origin fetch from those
  pages then proves the route's own answers: observer **200 + report**,
  non-member **404**, foreign **404**.
- No unexpected browser errors: only the baseline Settings
  `updates/status` 503 and the deliberate real 503 are tolerated.

**Evidence:** `reports/evidence/v10-p108-project-health-ui-2026-12-23.json`
(`ok:true`; keys `realRoute`, `observerRoute`, `authMatrix`,
`requestInputRefused`, `onDemandBeforeClick`, `ownerUi`, `responsive`,
`failClosed503`, `healthRequests`, `observerBrowser`, `nonmemberBrowser`,
`foreignBrowser`). **Screenshots:** 12 files listed in §1.

## 7. Findings / limits (open, for the Lead)

### F1 — Mandatory follow-up — 2 pre-existing tests assert "no Project Health UI"

These were written while the UI was explicitly out of scope (`UI wiring is
explicitly out of this slice`). This worker's assigned file scope excludes
pre-existing tests, so they were **not** edited; the Lead must update them as
part of integration (replace the "UI absent" assertion with the UI-present
contract, or let this branch's test supersede the stale expectation).

| Test file / line | Failing stale assertion | Why it is stale |
|---|---|---|
| `apps/local-runtime/test/v7-p108-project-health-route-wired.test.js:649` (W445 wiring minimal/additive) | `v3-client.js.includes('projectHealth') === false` | The required UI now exists (`shall.projectHealthRoute.response.v1`, `projectHealthPathBase`, …) |
| `apps/local-runtime/test/v7-p108-project-health-route-wired-validation.test.js:1191` (W458 wiring guard) | `v3-client.js.includes('projectHealth') === false` | Same |

All other route/adapter tests in those files pass (84 pass of 89; the 3
remaining failures are pre-existing — see F2).

### F2 — Pre-existing failing validation tests (not caused by this slice)

On the base `b93e035b`, `v7-p108-project-health-route-wired-validation.test.js`
contains "open finding" tests that assert the old (unfixed) behaviour;
`projectHealthRoute.js` at base already contains the later fix (`workspace`
root in `UNSAFE_PATTERNS`; clock fix). These 3 tests fail independently of the
client/style change: `W458 content safety … F4 remains open`,
`W458 FINDING F3 (open)`, `W458 FINDING F1/F2 (open)`. No route/adapter/app.js
file was touched by this slice. (Full-suite accounting in §8 lists the exact
counts and any further base/environmental failures.)

### F3 — Observer access policy (documented, not changed)

Server: observer gets 200 by w445's project-read policy. UI: V7 Controls is
owner-only, so observer sees the blocked card and sends zero requests; this is
verified in Chromium. Expanding the panel to non-owner project readers would
require a product decision and a change to the V7 Controls owner-only gate (out
of this slice).

### F4 — Scoping limits of the picker

The picker offers the **loaded owner project list for the active workspace**
(`state.projects`); projects in other workspaces are reachable by switching
workspace first. There is no free-text id input by design (no path spoof).
Changing the pane's project does not change the global current project.

### F5 — Inherited route/adapter limits (not changed, surfaced in the UI)

Persisted evidence only; `ci`, `dependencies`, `coverage`, `security` stay
`unknown` because the local runtime does not persist them (never inferred as
healthy); point-in-time read without a snapshot lock; no history/trend unless a
prior snapshot is supplied; digest is an unkeyed SHA-256 integrity check, not a
signature; the auth session slide (`shall_account_sessions`) is the pre-existing
auth subsystem write, not this route; the UI sends no write at all.

### What is NOT claimed

- Not MERGED, not UI-live on main, not a release/quality certification.
- No claim that the project is healthy/unhealthy beyond the server report; the
  UI only renders the server's report, provenance, unknowns and limitations.
- No new provider, network, real-owner data, secret or migration was used.
- No screen-reader/phone/WKWebView/Arabic translation certification.
- The 2 stale UI-absent tests are open (F1) until the Lead updates them.

## 8. Full-suite / package accounting

Command (from `apps/local-runtime`):
`node --test --test-concurrency=2 test/*.test.js` (log `/tmp/w478-local-runtime-full.log`).

**Totals: 2410 tests, 2333 pass, 6 fail, 71 skipped, 0 cancelled, 0 todo, ~696 s.**

The 6 failures are **not** caused by this slice's behaviour:

| Failure | Cause |
|---|---|
| `v7-p108-project-health-route-wired.test.js` "W445 wiring is minimal and additive …" | **F1 stale** `v3-client.js.includes('projectHealth') === false` ("UI wiring is explicitly out of this slice"). This UI slice makes it stale; needs Lead integration update. |
| `v7-p108-project-health-route-wired-validation.test.js` "W458 wiring guard … UI is unchanged" | **F1 stale** the same assertion. |
| `v7-p108-project-health-route-wired-validation.test.js` "W458 content safety … FINDING F4 remains open" | **Pre-existing at base**: `projectHealthRoute.js` at `b93e035b` already lists the `workspace` root in `UNSAFE_PATTERNS` (the test asserts the old 200-echo behaviour). The route file was not touched by this slice. |
| `…` "W458 FINDING F3 (open) through the wired runtime …" | **Pre-existing at base** (clock fix landed; the test asserts the old 500 internal_error). Route file untouched. |
| `…` "W458 FINDING F1/F2 (open) still reproduce …" | **Pre-existing at base** (framework-free handler behaviour changed; route file untouched). |
| `v10-r01-real-source-manifest.test.js` "committed real evidence …" | **Branch condition**: "main-generated evidence must be checked on that main branch" — this is the `swarm/v71-p108-project-health-ui` branch, not `main`. Same class w431/w445/w457 reported. |

Targeted regression batches (before the full run, after the final block move):
- UI/token batch (context-quality UI, release UI + validation, stop-control UI + a11y + help, token audit ×2, design-token conformance): **46 tests · 38 pass · 0 fail · 8 skipped**.
- help-hooks expansion/remaining + help UI inventory: **15 tests · 12 pass · 0 fail · 3 skipped**.
- project-health route/adapter suites (7 files): **89 tests · 84 pass · 5 fail** (the 2 stale F1 + 3 pre-existing W458 open-finding tests above).
- new `v10-p108-project-health-ui.test.js`: **8/8 pass** with the live env, **7 pass + 1 skipped** without.

Side effects of the full run: the pre-existing updater test rewrote
`reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that change was
reverted and is **not** in this commit.

### Package suites

All 26 `packages/*` suites with tests (`node --test test/*.test.js` per package, run sequentially) → **2110 tests · 2108 pass · 0 fail · 2 skipped · 26/26 exit 0**. They do not depend on the UI changes. Summary log `/tmp/w478-packages-summary.log`; per-package logs `/tmp/w478-pkg-*.log`.

### Secret scan

After staging the scoped files (2 modified, new test/docs/evidence/screenshots):
`node scripts/secret-scan.mjs` → **passed: 1927 tracked text files, 0 findings
(current tree only)**.

### Scope / no merge

Only the files in §1 are in the commit. `app.js` and all pre-existing tests are
unchanged. No merge, rebase, push or edit outside the worktree.
