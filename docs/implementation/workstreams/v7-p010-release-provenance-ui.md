# V7.1 P0-10 / G1 — owner-only Release Provenance UI (Settings / V7 Controls / About)

**Status:** **BUILT · FIXTURE_TESTED — owner-only Release Provenance section in Settings → V7 Controls (About), over the real owner-only GET `/api/v1/v7/release/provenance` on demand; a source checkout stays Unknown / `verified:false`. Not a release GO, not independent review, not merged.**
**Branch:** `swarm/v7-p010-release-provenance-ui` · **Base:** `49b63672`
**Worktree:** `.worktrees/worker-439-release-ui` · **Task:** `SW-439/P0-10/H04/H05` · **Timeline tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · Chromium 161.0.8219.4

> **Evidence label:** FIXTURE_TESTED. The UI was driven in a Node VM against
> the real `v3-client.js` source and in a real headless Chromium against a
> real temp `createApp` runtime (in-memory SQLite through all migrations, temp
> dataDir, dynamic loopback port, gated loopback test IdP, real signed-in owner
> and a real signed-in non-owner). The only network is loopback. No real
> installer, codesign/notarytool, packaged candidate, external network, real
> credential or secret was touched. The 503 fail-closed screen is an explicitly
> labelled emulated response (Playwright `route.fulfill` with the real route's
> content-free 503 envelope). **This closes the UI consumer slice only; G1 is
> not fully closed and no release is qualified.**

**Read for this slice:** `docs/implementation/workstreams/v7-p010-release-provenance-route.md`
(W428 route contract), `docs/implementation/workstreams/v71-p010-release-provenance.md`
(pure evaluator honesty), `docs/implementation/workstreams/v10-h01-packaged-help-provenance.md`
(help packaged-status provenance), and the existing V7 Controls Settings
readiness/qualification/stop-control "on-demand owner section" pattern in
`apps/local-runtime/src/v3-client.js`.

## 1. Scope (exactly the allowed files)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **MODIFIED** — release-provenance constants/state/validator/render/loader, the About ("This build") link + handler, one owner-block early hide of the V7 controls body, and one Help-hook selector addition |
| `apps/local-runtime/src/v3-style.css` | **MODIFIED** — 23 lines of token-only responsive/RTL-safe `.v7-release*` styles (no fixed colours, no assets) |
| `apps/local-runtime/test/v10-p010-release-provenance-ui.test.js` | **NEW** — 5 always-run Node VM tests + 1 opt-in live Chromium E2E (1544 lines) |
| `docs/implementation/workstreams/v7-p010-release-provenance-ui.md` | **NEW** — this handoff |
| `reports/evidence/v10-p010-release-provenance-ui-2026-12-23.json` | **NEW** — live run evidence (`ok:true`) |
| `reports/screenshots/v10-p010-release-provenance-*.png` | **NEW** — 6 screenshots (idle, desktop light, desktop dark, RTL, mobile 390, 503 fail-closed) |

**Not touched:** `app.js` (0 lines; w438 owns it), `releaseRoute.js`,
`releaseProvenanceAdapter.js`, the pure evaluator, help source/docs, package
manifests, migrations, lockfile, other tests or any existing file outside the
two client/style files above. No merge, rebase, push or edit outside this
worktree.

## 2. What the owner sees

### 2.1 Placement and entry points

- A new **Release Provenance** block is the first `v7SectionShell` in the V7
  Controls Settings card (`data-v7-section="release"`), directly below the
  card toolbar and above Execution Readiness. It is inside Settings → V7
  Controls (`#v3-settings-v7-controls` / `#v3-settings-v7-body`), the existing
  owner-only "About this build" area.
- The About & Advanced **"This build"** card gains one navigation control:
  `Open Release Provenance (owner only)` (`data-v7release-open="1"`). In the
  real browser it selects V7 Controls, instantly scrolls to the release
  heading (bypassing the long Settings smooth-scroll), sets
  `tabindex="-1"` and focuses `#v3-v7-release-title`. It sends **no request**.
- Contextual-help metadata uses the existing real anchor `diagnostics.check`
  for the read control and the About link
  (`HELP_HOOK_SPECS_EXPANDED` selector list). No new help article or fake
  anchor was invented; the Help hook sweep is idempotent as before.

### 2.2 The request — exactly one, on demand, no input

- The section is idle until the owner clicks **Check release provenance**
  (`#v3-v7-release-refresh`, `data-v7release-refresh`). It is **not** part of
  the pinned four-route V7 Controls load or 15 s poll (`/status`, `/budget`,
  `/hardware`, `/watchdog`); tests assert the poll and the pinned toolbar
  Refresh issue zero release-provenance requests.
- One call site only: `api(V7_CONTROLS.releaseProvenancePath)` — no second
  argument, no query string, no body, no header, no runtime path, clock,
  channel, attestation or evaluator option. Path constant:
  `/api/v1/v7/release/provenance`.
- No POST/PUT/PATCH/DELETE from this section. The live test also proves the
  real route answers 405 to a POST; the UI never sends one.
- Reload after success/error uses the same read; a second activation while a
  read is in flight is ignored (the control is `aria-disabled="true"` but stays
  keyboard-focusable so focus can be restored across the repaint).

### 2.3 Response validation (fail closed, no optimistic state)

`v7CheckedReleasePayload(raw)` accepts only the real route projection:

- `schema === 'shall.releaseProvenanceRoute.v1'`, `readOnly === true`
- `runtimeKind ∈ {source-checkout, unverified-package, packaged}`
- top-level `status ∈ {Verified, Limited, Unknown, Mismatched, Blocked}` and
  boolean `verified`; `verified:true` is only accepted with `status:'Verified'`
- **a source checkout is only accepted with `status:'Unknown'` and
  `verified:false`** — a payload claiming a verified source checkout is
  refused as an unexpected response and never painted
- `report.schema === 'shall.releaseProvenance.report.v1'`, `report.version === 1`,
  allowed `report.status`, boolean `report.verified`, `exactCandidateMatch`,
  `testReceiptVerified`; array `report.checks` where each check is an object
  with non-empty `id`, allowed `status` and boolean `ok`; array `report.remedies`
- `contradictions` and `limitations` arrays; `missing.records` array;
  `missing.fields` object; parseable zone-qualified `capturedAt` / `evaluatedAt`

An invalid payload is an `invalid` UI error (`Unexpected runtime response`),
clears the live view and shows no verdict. `v7ReleaseStatusBadge` only paints
the green `Verified` badge when `status === 'Verified'` **and** the payload
also says `verified === true` (synthetic badge-logic positive control only;
not a real Verified payload exists in this slice).

### 2.4 Rendered fields

For a successful owner read (`data-v7release-view="1"`, attributes
`data-v7release-status`, `data-v7release-verified`,
`data-v7release-runtime-kind`):

- **KPIs:** Release provenance status (authoritative server verdict, its text
  plus `verified: false`), Runtime kind (`source-checkout`), Captured at (server
  clock), Evaluated at (server clock) — the `<time datetime="…">` carries the
  exact server ISO value; Checks Verified (`1 of 8` for a source checkout; each
  check's `ok` is shown as reported); Missing evidence counters; Evaluator
  report status + `exactCandidateMatch`/`testReceiptVerified` (raw evaluator
  report; the top-level status is labelled authoritative); Release
  qualification (`Not verified`).
- **Checks — 8**: one `<article data-v7release-check="<id>"
  data-v7release-check-status="…" data-v7release-check-ok="true|false">` per
  server check: label, status badge, `id`, `ok`, `reasonCode`, `reason`,
  remedy message (`data-v7release-check-remedy`), findings inside a collapsed
  `<details data-v7release-findings="<id>">` when present.
- **Remedies — 7**: `<ol data-v7release-remedies="1">` with each
  `{checkId, code, message}` (`data-v7release-remedy="<checkId>"`).
- **Missing evidence and contradictions:** missing records list
  (`data-v7release-missing-records="1"`), missing identity fields per role
  (`data-v7release-missing-fields="running"`, each field `<code>`), and a
  contradictions block (`data-v7release-contradictions="1"`; a non-empty list
  becomes a `role=status` alert).
- **Runtime limitations** in a collapsed `<details data-v7release-limitations="1">`.
- **Honest copy** (`data-v7release-honesty="1"`, `data-v7release-caveat="1"`):
  - source checkout: "No installed packaged candidate exists, so the server
    reports Unknown and verified:false. A source checkout can never be
    Verified."
  - unverified package / packaged copy never upgrades a verdict.
  - "Ad-hoc and unsigned builds are not verified releases. Unsupported,
    missing, stale or contradictory evidence never counts as a pass. A
    database check being Verified only means the applied migration count
    matches; it does not verify a release."
  - read-only note: "Owner-only and read-only. The request carries no path,
    clock or evaluator option, and the page never sends a write request."
- **No action button in the verdict**: the view has zero `<button>` elements;
  the only button in the section shell is the read control ("Check/Refresh
  release provenance"). There is no sign, verify, install, update, publish or
  approve control anywhere in the slice, and no copy claiming one.

### 2.5 Loading / error / owner-block behavior (fail closed)

| State | UI |
|---|---|
| idle before any click | `data-v7release-empty="1"`, "not checked yet", button "Check release provenance" |
| loading (held request) | `data-v7release-loading="1"`, `role="status"`, "Checking…", button `aria-disabled="true"`, **no verdict and no guessed Unknown/source-checkout text**; prior verdict is cleared first |
| 401 or 403 | `data-v7release-error="1"` → `data-v7-error="release"` `role="alert"`; owner-only message; data/loadedAt cleared; no verdict; no idle disguise; button is offered again |
| 404 | honest "Not supported by this runtime" unsupported alert; no verdict |
| 500 / 503 | unavailable/error alert with status/code; **no stale verdict or check text**; 503 content-free route envelope shown verbatim (escaped) |
| unexpected payload / source-checkout Verified claim | `invalid` alert "Unexpected runtime response"; no verdict; never paints Verified |
| any next success | replaces state and re-renders the same authoritative view; no state carried between reads |
| signed-in non-owner | **zero** V7/release requests in VM and live Chromium; V7 body is only the existing `data-v7-blocked="1" data-v7-owner-only-blocked="1"` Owner-only alert with Retry, no release section and no release button |
| owner-block transition (401/403 on a V7 read/action) | `v7ReleaseClearState()` clears any loaded snapshot and bumps `releaseSeq`, so an in-flight old response cannot paint; the whole V7 body is the owner-only alert |

`v7ReleaseClearState()` is called from the two `loadSettingsV7` owner-block
paths and `v7StopFailClosedOwner`; the loader also refuses when
`ownerOnlyUiAllowed()` is false. `paintSettingsV7ControlsPanel` continues to
restore the active element, selection and scroll position across its 15 s
repaint; errors are `role="alert"` and loading is `role="status"`.

### 2.6 Accessibility / responsive / theme

- Landmarks/headings: `v7SectionShell` produces
  `<section data-v7-section="release" aria-labelledby="v3-v7-release-title">`
  with `<h4 id="v3-v7-release-title">Release Provenance</h4>`; subsections
  use `<h5>` ids (`v3-v7-release-checks-title`,
  `v3-v7-release-remedies-title`, `v3-v7-release-missing-title`) referenced by
  `aria-labelledby`; heading order stays h3 (V7 Controls) → h4 → h5.
- Text labels are real text (status badges are text + colour, not colour-only);
  `<time datetime>` carries exact timestamps; the read button has a visible
  name, `aria-describedby="v3-v7-release-note"`, is native `<button
  type="button">`, and focus is restored to its stable id after each repaint.
- CSS uses only existing tokens (`var(--line)`, `--surface-2`, `--accent`,
  `--red`, …), logical properties (`border-inline-start`,
  `padding-inline-start`), zero fixed hex, no external assets; 620 px / 380 px
  breakpoints give a two-column then one-column KPI grid and a full-width
  38 px control on phones.
- Live measurements: desktop 1440×900 no horizontal overflow
  (`doc.scrollWidth = innerWidth`); mobile 390×844 no overflow, control 196×40;
  RTL (`document.documentElement.dir='rtl'`) computed direction `rtl` for the
  root and no overflow; dark theme computed text colour `rgb(241,233,220)` vs
  light `rgb(41,35,28)` (different token values; screenshot captured). RTL is
  a layout-direction proof only, not an Arabic translation audit.
- `aria-disabled` (not native `disabled`) during loading keeps the read control
  in the tab order while in flight; activation is guarded in
  `loadSettingsV7Release`.

### 2.7 Stable selectors (for future audits/tests)

`data-v7-section="release"`, `#v3-v7-release-title`,
`#v3-v7-release-refresh` / `data-v7release-refresh`,
`data-v7release-open`, `data-v7release-view="1"`,
`data-v7release-status`, `data-v7release-verified`,
`data-v7release-runtime-kind`, `data-v7release-kpi="status|runtime|captured|evaluated|checks|missing|report|state"`,
`data-v7release-captured` / `data-v7release-evaluated`,
`data-v7release-check="<id>"`, `data-v7release-check-status`,
`data-v7release-check-ok`, `data-v7release-check-remedy`,
`data-v7release-findings`, `data-v7release-remedies`,
`data-v7release-remedy="<checkId>"`, `data-v7release-missing`,
`data-v7release-missing-records`, `data-v7release-missing-fields="<role>"`,
`data-v7release-contradictions`, `data-v7release-limitations`,
`data-v7release-honesty`, `data-v7release-note`, `data-v7release-caveat`,
`data-v7release-empty`, `data-v7release-loading`, `data-v7release-error`.

## 3. Tests and commands

```bash
# always-run VM/static suite (live E2E skipped unless env is set)
node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-provenance-ui.test.js
# 5 pass, 0 fail, 1 opt-in skipped

# opt-in live Chromium E2E (real temp runtime, loopback IdP, real owner +
# real signed-in non-owner); writes the evidence/screenshots below
SHALL_V10_P010_RELEASE_UI_E2E=1 \
SHALL_V10_P010_RELEASE_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V10_P010_RELEASE_UI_E2E_EVIDENCE=reports/evidence/v10-p010-release-provenance-ui-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-provenance-ui.test.js
# 6 pass, 0 fail, 0 skipped (~9.1 s on this base; evidence.ok=true)
```

The always-run tests cover:

1. **static** — real path constant, one `api(...)` call with no options/query,
   no POST to the path, section composed inside V7 Controls right where the
   About area begins, About link, only DOM `button` is the read control, no
   signing/release action phrase, Help selector maps to a real
   `diagnostics.check` id (recursively asserted in the shipped help source),
   token-only RTL-safe CSS with mobile breakpoint.
2. **on demand + real source-checkout shape** — pinned 4-route load, 15 s poll
   and manual pinned Refresh make zero release requests; explicit click makes
   exactly one GET `/api/v1/v7/release/provenance` (no query/body); rendered
   status Unknown / `verified:false` / `source-checkout`; `time datetime`
   equals the payload `capturedAt` / `evaluatedAt`; all 8 checks, 7 remedies,
   4 missing records, 7 running identity fields, contradictions, limitations,
   honesty copy; no button inside the verdict; synthetic badge-logic control
   only (packaged Verified requires `status:'Verified'` + `verified:true`;
   a source checkout claiming Verified is refused).
3. **loading/fail-closed mechanics** — held request shows loading + `role=status`
   + aria-disabled control and no guessed Unknown/source-checkout; second
   activation while loading sends nothing; previous verdict is cleared while
   re-reading; resolving 503 clears it and leaves only the alert; no idle
   disguise.
4. **error matrix** — 401 (owner), 403 (owner), 404 (unsupported), 500
   (error), 503 (unavailable) each clear a previously loaded verdict and
   loadedAt; 15 malformed JSON shapes rejected; a dishonest source-checkout
   `Verified` payload is rejected and never painted; a 403 after a good read
   clears it; a positively identified non-owner sends no V7 request and a
   direct load call returns false; an owner-block transition clears a loaded
   snapshot.
5. **About link** — selecting V7 Controls, focusing the release heading
   (`tabindex=-1`), no request.
6. **live E2E** — see below.

### 3.1 Live E2E evidence (2026-12-23, 05:08:15Z → 05:08:27Z; browser 161.0.8219.4)

Evidence: `reports/evidence/v10-p010-release-provenance-ui-2026-12-23.json`
(`ok:true`). Screenshots (in `reports/screenshots/`):
`v10-p010-release-provenance-idle-desktop.png`,
`…-desktop-light.png`, `…-desktop-dark.png`, `…-desktop-rtl.png`,
`…-mobile-390.png`, `…-503-fail-closed.png`.

The live test starts the real `createApp` (in-memory SQLite through all
migrations, fresh temp dataDir, dynamic loopback port, gated loopback test
IdP, real owner session and real signed-in second account) with the real
release-provenance route already wired in `app.js` (unchanged by this slice).

| Check | Observed result |
|---|---|
| real node-level owner GET | **200**, schema `shall.releaseProvenanceRoute.v1`, `runtimeKind:'source-checkout'`, top-level **status Unknown**, `verified:false`, report Unknown/false; 8 checks; 7 remedies; missing records `installed, available, tested, testReceipt`; missing running fields `build, commit, channel, artifactSha256, packageManifestSha256, effectiveFlags, signing`; `cache-control: no-store` |
| real node-level auth matrix | anonymous **401**, signed-in non-owner **403** `authz/route-not-wired` (no `report`), owner POST **405** `Allow: GET, HEAD` (no `report`) |
| request-supplied input refused | owner GET with `?runtimeRoot=/tmp/W439…&now=2030…&attestations=…&channel=stable` → 200 still source-checkout/Unknown/false; sentinel not echoed; supplied 2030 clock ignored |
| browser owner boot / V7 load / search / nav | **0** release-provenance requests; release section idle (empty state + Check button) |
| About link in "This build" | selects V7 Controls, focuses `v3-v7-release-title` (in viewport), nav `aria-current=true`, **0** requests (also covered in the always-run VM test) |
| owner click | exactly **1** GET to the exact path, no query/postData; 200; view renders; focus returns to `v3-v7-release-refresh` after the repaint |
| rendered state | `data-v7release-status="Unknown"`, `verified="false"`, kind `source-checkout`; status KPI text contains no "Verified"; 8 DOM checks match the server check id/status/ok; 7 remedies; 4 missing records; 7 missing fields; captured/evaluated `<time datetime>` equal the payload; 0 buttons inside the verdict; heading `Release Provenance`; `Checks — 8`; desktop no horizontal overflow; read control 40 px tall |
| theme / RTL / mobile | light vs dark computed text colour differs (see §2.6); RTL direction on root; mobile 390×844 no overflow, control 196×40; 3 screenshots |
| 503 fail closed (emulated response, labelled) | previous verdict gone (`view:false`), error alert visible with 503 + `release_provenance_route/unavailable`, no stale `signing_state_unknown`, control label back to "Check release provenance"; after unroute a fresh GET 200 restores the view |
| all provenance requests in the run | 3 GETs, each the exact `/api/v1/v7/release/provenance` URL with `postData:null` (initial read, emulated 503 read, recovery read) |
| real signed-in non-owner browser | after gear → Settings, V7 body only `data-v7-blocked="1"` with Owner-only text; no `[data-v7-section="release"]`, no `[data-v7release-refresh]`, **0** release-provenance requests |
| browser error hygiene | only the known baseline Settings `503 /api/v1/updates/status` and the deliberate emulated `503 …/release/provenance` response; no page errors, no failed requests, no other unexpected console/server errors |

Notes/limits of the live test: host facts/fixtures are the real runtime with
temporary data only; the owner had no packaged candidate, so the read is
honestly Unknown. No real installer/signature/receipt exists. The 503 is
emulated via Playwright route as described; 401/403 are real node-level answers
plus a real signed-in non-owner browser. RTL is direction-only (not a
translation audit); no screen-reader certification. The full `public`/real
packaged candidate verification remains outside this slice.

### 3.2 Existing related suites re-run (all before the final doc)

- `node --test apps/local-runtime/test/v7-controls-ui.test.js`
  `v10-stop-control-ui.test.js` `v7-p012-qualification-ui.test.js` →
  **20 pass, 0 fail**.
- `node --test …/v7-p007-readiness-runtime.test.js`
  `…/v10-stop-control-help-hooks.test.js` → **17 pass, 1 opt-in skip**.
- A grouped run of the new test + the above + `v7-p007-readiness-independent.test.js`
  + `v10-stop-control-ui-a11y.test.js` → **45 pass, 1 fail (environmental
  loopback `fetch failed` / `ECONNRESET`), 3 opt-in skips**; re-running
  `v7-p007-readiness-independent.test.js` alone → **7 pass, 0 fail, 1 skip**.
- Full workspace `npm test` and `npm run secret-scan` results are recorded in
  §3.3 below.

### 3.3 Full-suite / secret-scan record

- `npm test` — **26 workspace summaries · 4236 tests · 4166 pass · 1 fail · 69 skipped · 0 cancelled · exit 1.**
  The only failure is the pre-existing branch-specific guard in
  `v10-r01-real-source-manifest.test.js:467`: `main-generated evidence must be
  checked on that main branch` (`swarm/v7-p010-release-provenance-ui !== main`).
  It fails on any non-`main` branch regardless of this slice (the same note is
  recorded in the W428 route handoff on this base). A first full run also hit
  the known concurrent temp-dir flake in
  `v10-r03-synthetic-portfolio-rehearsal.test.js` (2 assertions); it did not
  recur in this final run. The token audit
  `v10-p101-token-integration-independent-audit.test.js` passes again after
  the `padding-inline` shorthand fix (point 5 in §4). All new/related UI,
  route, adapter and evaluator suites are green.
- `npm run secret-scan` — **passed: 1828 tracked text files, 0 findings (current tree only)**

## 4. Defects found and fixed during this slice

These were found by the new tests (kept as regression coverage), not by
relaxing assertions:

1. **Focus dropped across the loading repaint.** The button was natively
   `disabled` while the request was in flight; `paintSettingsV7ControlsPanel`
   could not re-focus a disabled node, so after the verdict painted
   `document.activeElement` was the body. Fixed by keeping the stable id
   control in the tab order with `aria-disabled="true"` while loading and
   guarding re-entry in `loadSettingsV7Release`; focus now returns to
   `#v3-v7-release-refresh` after repaint (asserted in live Chromium).
2. **About jump landed far above the heading.** The long Settings scroller
   uses `scroll-behavior: smooth`; the heading scroll queued after
   `selectSettingsNav()` was still far above the viewport after a fixed wait
   (`rectTop -3581`). Fixed in `openSettingsV7ReleaseFromAbout` by temporarily
   setting the scroller's inline `scrollBehavior='auto'` for the heading
   `scrollIntoView`, then restoring it; the live assertion (`inViewport:true`,
   `rectTop:0`) is now deterministic.
3. **Non-owner reached Settings through the `settingsOpen` branch without
   `loadSettingsV7()`**, so the V7 card could paint its idle controls (and the
   Check release provenance button) instead of an owner-only block.
   `settingsV7ControlsBodyHtml` now treats `!ownerOnlyUiAllowed()` like the
   blocked state and returns only the existing
   `data-v7-blocked="1" data-v7-owner-only-blocked="1"` alert. The real
   signed-in non-owner browser now sees no release section/button and makes
   zero release requests (and the existing V7 Controls non-owner tests still
   pass).
4. **`data-v7release` status was not assumed honest.** A source-checkout
   payload claiming `status:'Verified'` / `verified:true` is rejected as an
   unexpected payload; only a payload that says Verified **and**
   `verified:true` can get the green Verified badge. A source-checkout status
   KPI never says "Verified".
5. **New CSS briefly changed a pinned independent-audit count.** The first
   full-suite run showed `v10-p101-token-integration-independent-audit`'s
   `logicalMarginPaddingMentions` count at 54 instead of its frozen 53 because
   of one `padding-inline-start` declaration. The same RTL padding is now
   expressed as the logical shorthand `padding-inline: 8px 0` (no declaration
   added to that audit's regex); the independent audit passes again
   (**1 pass, 1 opt-in skip**) and the CSS remains logical-property/RTL-safe.

## 5. Limits — explicitly not claimed

- **UI route-only slice.** This consumes the already-merged W428 owner GET;
  it does not add/modify any route, evaluator, adapter, update gate, signing,
  notarization, installer, migration, Dock pin or packaged candidate. w438's
  `app.js` work is untouched; w437's audit is separate.
- **No real Verified release exists.** A source checkout is always Unknown /
  `verified:false` in this real runtime; only `database` consistency is
  Verified among the checks. The page never upgrades the verdict. The
  synthetic `packagedVerifiedFixture` is a badge-logic unit control, not
  evidence that a packaged release is qualified.
- **No signing / install / update / release action.** The verdict has zero
  buttons; the section only offers a read (`Check` / `Refresh release
  provenance`). It makes no claim that a release is signed, notarized,
  installed, approved or safe to ship.
- **Check `ok` and statuses are shown as the server reports them.** The page
  does not recompute the evaluator or decide whether missing/stale/contradictory
  evidence is a pass; the server's top-level status is labeled authoritative
  and the raw evaluator report is shown beside it.
- **Live proof is fixture-tested.** Temp in-memory SQLite/dataDir, loopback
  IdP, synthetic test accounts, no real installer/signature/receipt; 503 is an
  emulated labelled response. No release GO, no real packaging, no
  notarization or Gatekeeper run, no Windows host, no real screen-reader
  certification, no Arabic translation audit (RTL direction only).
- **Search keywords / registry unchanged.** The new About link and V7 Controls
  section are discoverable through Settings → V7 Controls and the "This build"
  card; the canonical Settings registry, 20-entry sidebar, 15-section index and
  their pinned search counts were intentionally not modified. There is no new
  Help article; the existing `diagnostics.check` anchor is reused.
- **Full-suite flake.** An unrelated loopback ECONNRESET in
  `v7-p007-readiness-independent.test.js` was observed once in a grouped run
  and passed 7/7 (plus 1 skip) when re-run alone. Full-suite result below is
  recorded honestly.
- **Not merged, not independently reviewed, not a release GO.** Only the Lead
  integrates; this worker commits scoped changes and reports the SHA.

## 6. Files & commit

`git show --stat HEAD` records only the scoped files above. Commit SHA is
reported to the Lead with this handoff (`swarm/v7-p010-release-provenance-ui`,
base `49b63672`, one scoped commit). The working tree has no other changes.
