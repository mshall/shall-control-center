# V7.1 P0-10 / G1 — independent real-Chromium validation of the owner-only Release Provenance UI

**Status:** **INDEPENDENT_FIXTURE_TESTED — PASS WITH 1 OPEN LOW FINDING.** The new independent test file has 2 tests: 1 always-run source-contract assertion and 1 opt-in real-Chromium audit. With the live gate both pass (2/2, 0 fail); without the gate the live test is skipped. No source edits. The required top-level **forged Verified source-checkout payload is rejected**; a narrower **nested-report-only forgery is accepted** and recorded as **W454-F1 (low, open)**.
**Branch:** `swarm/v7-p010-release-provenance-ui-validation` · **Base:** `dd407526ec275e8cecc23a20dd720de0a8b63634` (`dd407526`, w439 UI merge)
**Worktree:** `.worktrees/worker-454-release-ui-audit` · **Task:** `SW-454/P0-10/H05` · **Timeline tree:** `tree-5b69afa374319480` (no leaf id supplied)
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · Chromium 161.0.8219.4 (playwright-core, headless)
**Evidence JSON:** `reports/evidence/v7-p010-release-provenance-ui-validation-2026-12-23.json` (`ok:true`) · **Audit commit:** this branch tip (`swarm/v7-p010-release-provenance-ui-validation`, reported to the Lead by message)
**Screenshots:** `reports/screenshots/v7-p010-release-provenance-ui-validation-*.png` (8)

> **Evidence label:** INDEPENDENT_FIXTURE_TESTED — PASS WITH 1 OPEN LOW FINDING.
> The live audit starts its own `createApp` runtime (temp in-memory SQLite through
> all 67 migrations, fresh temp dataDir, dynamic loopback port, gated loopback
> test IdP with a real signed-in instance owner and a real signed-in second
> account), drives real headless Chromium through sign-in → Settings → V7
> Controls → About, and compares what the page paints with the real owner route
> payload. The only network is loopback. The loading hold, forged Verified
> payload, nested-report forgery probe and 503 are explicitly labelled
> Playwright-fulfilled emulated responses. No real installer, candidate,
> codesign/notarytool, owner data, credential, external network or release GO is
> involved. No source file is changed by this validation.

## 1. Scope (exactly three NEW files + optional new screenshots; no source edits)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js` | **NEW** — independent source-contract test + opt-in live Chromium audit (gate `SHALL_V10_P010_RELEASE_UI_VALIDATION=1`) |
| `docs/implementation/workstreams/v7-p010-release-provenance-ui-validation.md` | **NEW** — this handoff |
| `reports/evidence/v7-p010-release-provenance-ui-validation-2026-12-23.json` | **NEW** — live run evidence (`ok:true`, findings W454-F1 + W454-P1..P7) |
| `reports/screenshots/v7-p010-release-provenance-ui-validation-*.png` | **NEW** — 8 optional audit screenshots (idle, light, dark, RTL desktop, mobile 390, mobile 390 RTL, forged-rejected, 503-cleared) |

`git diff` is empty (`git status` shows only NEW untracked files). No edit was made
to `apps/local-runtime/src/v3-client.js`, `v3-style.css`, `releaseRoute.js`,
`releaseProvenanceAdapter.js`, `app.js`, w439's test/evidence/docs, or any other
tracked file. Read for the audit (never edited): w439's handoff
`docs/implementation/workstreams/v7-p010-release-provenance-ui.md`, w439's
`apps/local-runtime/test/v10-p010-release-provenance-ui.test.js`,
`apps/local-runtime/src/releaseRoute.js`, the route contract doc
`docs/implementation/workstreams/v7-p010-release-provenance-route.md`, and the
release-provenance blocks in `v3-client.js` / `v3-style.css`. No merge, rebase,
push or edit outside this worktree.

## 2. Method — independent of w439's test

- **Own real runtime.** `createApp({ dbPath: ':memory:', dataDir: <fresh temp>, autoStartScheduler: false, authTestIdp })`; the SQLite runs every migration (67 files through `0067_v66_schedules.sql`). Dynamic `127.0.0.1` port via `@hono/node-server`. Node-level oracle: owner GET **200** (`schema shall.releaseProvenanceRoute.v1`, `runtimeKind source-checkout`, top-level **Unknown**/`verified:false`, 8 checks, 7 remedies), real signed-in non-owner GET **403** (`authz/route-not-wired`, no `report`).
- **Own loopback IdP + two real identities.** Gated loopback test IdP (`SHALL_TEST_ONLY_IDP=1`, `authTestIdp`): the owner is linked through `AccountMigrationService.issueOwnerProof/prepareLink/completeLink`; a second account is created and linked the same way. The owner signs in through the real browser sign-in path (loopback IdP → `/api/v1/auth/google/callback`). The non-owner gets its own real `shall_web_session` from the same real IdP flow (`test_user=1`) in a separate browser context.
- **Own assertions / own in-page collector.** The validation test does not import or call w439's test. The accessibility collector is its own code: WCAG AA relative luminance over alpha-composited solid ancestor backgrounds for visible direct text nodes, 24 px target measurement, accessible-name computation, aria reference resolution, heading levels, duplicate ids and page/section horizontal-overflow checks.
- **All traffic tracked.** A context-level route guard records/blocks every non-loopback request (only `127.0.0.1` allowed), records origins, console errors, page errors, failed requests and every response ≥400. Every `/api/v1/v7/*` request is also recorded. All release-path requests are recorded with URL/method/postData.
- **Opt-in gate.** `SHALL_V10_P010_RELEASE_UI_VALIDATION=1` enables the live Chromium test; the source-contract test is always run (cheap, no browser). Default file run: `tests 2 · pass 1 · fail 0 · skipped 1`.

## 3. Results (2/2 new tests pass with the gate; zero source edits)

| # | Result | What the independent audit observed |
|---|---|---|
| T1 | **PASS** (always-run) | Source contract: `V7_CONTROLS.releaseProvenancePath` referenced exactly once, the single call is `api(V7_CONTROLS.releaseProvenancePath)` (no options, no query builder, no request input, no POST/PATCH/PUT/DELETE). `v7CheckedReleasePayload` refuses a source-checkout top-level verdict other than `Unknown`/`verified:false`. The verdict template has 0 `<button>/<form>/<input>/<select>/<textarea>/<a>`; the section renders exactly one button (native `type=button`, `id=v3-v7-release-refresh`, `aria-describedby=v3-v7-release-note`), composed before Execution Readiness. Release CSS rules use no hex colour and no `url()` asset and include a logical property. About link markup present. |
| T2 | **PASS** | **Zero release requests until the owner click.** Counts after each phase: boot + real sign-in **0**; Settings open + pinned V7 four-route load **0**; search filter + V7 nav **0**; pinned V7 toolbar Refresh **0**; one full observed **15 s poll** (third `/api/v1/v7/status` request) **0**; About "This build" link **0**. After the About link: focus `#v3-v7-release-title`, heading `rectTop 0` in viewport, nav `aria-current=true`. First owner activation (keyboard **Enter** on the focused read control) → **exactly 1** new request: `GET http://127.0.0.1:<port>/api/v1/v7/release/provenance`, query `''`, `postData:null`, response 200. In the whole owner flow **8** release requests (initial read + loading hold + forged + recovery + 503 + recovery + nested probe + recovery), every one the exact path, `GET`, no query, `postData:null`; zero non-GET V7 requests. |
| T3 | **PASS** | **Rendered source-checkout verdict equals the real route payload.** `data-v7release-status="Unknown"`, `verified="false"`, `runtime-kind="source-checkout"`; status KPI contains Unknown and `verified: false`, never the word Verified; state KPI `Not verified`; **8** checks with server ids/status/ok (only `database` Verified, `ok:true`); **7** remedy items + **7** per-check remedy messages (checkId/code/message all match the payload); missing records `installed, available, tested, testReceipt`; missing running fields `build, commit, channel, artifactSha256, packageManifestSha256, effectiveFlags, signing`; captured/evaluated `<time datetime>` equal the payload; checks heading `Checks — 8`, remedies heading `Remedies — 7`; limitations count 10; honesty copy "Source checkout … can never be Verified"; caveat copy present. **Verdict has 0 action controls** (button/role=button/form/input/select/textarea/link); the section has exactly one non-help button — the read control (`Refresh release provenance`). Read control carries the existing `data-help-id="diagnostics.check"` metadata (no separate help trigger on this control). |
| T4 | **PASS (required negative control)** | **Forged Verified source-checkout payload is rejected.** A payload derived from the real one but with top-level `status:'Verified'`, `verified:true`, report Verified/verified, all 8 checks Verified/ok and empty missing (emulated 200 via Playwright) → `[data-v7release-error="1"]`, `data-v7-error-kind="invalid"`, `role="alert"` text "Unexpected runtime response. Release provenance returned an unexpected payload; it is treated as unavailable."; `data-v7release-view` absent; 0 status badges; no "Verified by server", no stale `signing_state_unknown`; label back to `Check release provenance`; focus on `v3-v7-release-refresh`; a later real read recovers to Unknown. |
| T5 | **PASS** | **Fail closed / loading.** Emulated hold (`route.fetch()` then hold, fulfil with the real response): loading `role="status"` text "Reading release provenance from the live runtime…", `view:false`, `empty:false`, label `Checking…`, `aria-disabled="true"`, no stale `signing_state_unknown`, focus stays on the read control; a second activation while in flight sent **no** extra request (still 1 request for that read); after release of the hold the view paints Unknown and **focus returns** to `#v3-v7-release-refresh`. **503** (route's real content-free envelope, emulated): previous verdict and all stale text gone (`view:false`; no `Captured at`, no stale remedy, no `signing_state_unknown`, 0 badges), `role=alert`, `data-v7-error-kind="unavailable"`, text contains `503` + `release_provenance_route/unavailable`; label `Check release provenance`; focus returns to the read control; a later real read recovers to 200/view Unknown. |
| T6 | **PASS** | **Real signed-in non-owner: no section, no requests.** After gear → Settings, V7 body has only `data-v7-blocked="1"` (`Owner-only… owner … no request was sent. Retry`); no `[data-v7-section="release"]`, no `[data-v7release-refresh]`; **0** release requests and **0** `/api/v1/v7/*` requests. The About entry link is still rendered (honestly labelled "owner only"); clicking it leaves the blocked alert, creates no release section/heading and sends **0** release/V7 requests. |
| T7 | **PASS** | **Accessibility / themes / responsive.** Light + dark contrast: **195** visible text nodes checked each, **0 failures** (AA 4.5:1 normal / 3:1 large); 8 details opened → 195 nodes, 0 failures. **9** interactive targets measured (read control 195.9×40; 7 findings summaries + limitations summary 28 high): **0 under 24 px**, all 9 under the 44 px advisory. 0 nameless controls; 0 unresolved `aria-labelledby`/`aria-describedby`; 0 duplicate ids; headings 4,5,5,5; section `aria-labelledby` → "Release Provenance"; status/check badges are text (Unknown, Verified) not colour-only. **Desktop 1440×900**: no horizontal overflow, no offenders. **Dark**: computed root text colour changes rgb(41,35,28) → rgb(241,233,220), contrast 0 failures. **RTL desktop** (dir=rtl, lang=ar): root direction rtl, no overflow/offenders, targets still ≥24. **Mobile 390×844**: document/view widths 390/390, no overflow/offenders, contrast 0 failures, 0 targets <24; **mobile RTL 390**: no overflow/offenders, targets ≥24. |
| T8 | **PASS** | **No external network or page errors.** External (non-loopback) requests **0** (context route aborts non-loopback; origins are only the loopback app + loopback IdP). Page errors **0**; request failures **0**; only 3 network console/server errors in total: (a) baseline owner `503 /api/v1/updates/status` (pre-existing temp-runtime Settings read, unrelated), (b) the deliberately emulated release `503`, (c) the documented auth-gate baseline `403 /api/v1/auth/migration/status` (`migration/owner-required`) for the non-owner (v64-security-matrix expects that 403). No other ≥400 response or console error. |
| T9 | **FINDING (open, low)** | **Nested-report-only forgery accepted.** Keep `runtimeKind:'source-checkout'` and top-level `status:'Unknown'`/`verified:false`, but flip only `report.status/report.verified` to Verified and all 8 report checks to Verified/ok → the response is ACCEPTED and the page paints: Evaluator report KPI **Verified** (green badge), `Checks Verified 8 of 8`, 8 check badges Verified, 9 "Verified" texts; authoritative top-level KPI stays Unknown and Release qualification stays **Not verified**. See §4 W454-F1. |

## 4. Findings

### W454-F1 — Low (open) — nested evaluator-report-only forgery on a source checkout is accepted and painted Verified

- **Observed:** a Playwright-fulfilled response derived from the real payload with
  `runtimeKind:'source-checkout'`, top-level `status:'Unknown'`, `verified:false`
  (unchanged), but `report.status:'Verified'`, `report.verified:true`,
  `exactCandidateMatch:true`, `testReceiptVerified:true`, `remedies:[]`, all 8
  `report.checks` `status:'Verified'`, `ok:true`, `missing:{records:[],fields:{}}`.
  The UI accepts it (`[data-v7release-view="1"]`, no error) and paints:
  - Evaluator report status KPI: **Verified** (green badge) with
    `exactCandidateMatch: true · testReceiptVerified: true`;
  - `Checks Verified` KPI **8 of 8**; all 8 `data-v7release-check` rows
    `status="Verified" ok="true"`; **9** "Verified" badges in the section;
  - the authoritative top-level KPI remains `Unknown` (`verified: false`) and
    `Release qualification` remains `Not verified`;
  - the page simultaneously shows the honesty line "A source checkout can never
    be Verified".
- **Cause:** `v7CheckedReleasePayload` in `apps/local-runtime/src/v3-client.js`
  guards only the top level:
  `if (raw.runtimeKind === 'source-checkout' && (raw.status !== 'Unknown' || raw.verified !== false)) return bad();`
  It then type/allowed-value-checks `report.status`, `report.verified` and each
  check's `status`/`ok` without cross-checking them against the source-checkout
  contract or against each other. The real route for a source checkout always
  reports `report.status:'Unknown'`, `report.verified:false`; a response with a
  nested all-Verified report therefore cannot come from the real server.
- **Impact:** the authoritative top-level release verdict and qualification are
  **not** upgraded (they stay Unknown / Not verified), so the release outcome
  remains honest. But a green Verified "Evaluator report status" badge and
  "Checks Verified 8 of 8" contradict the page's own "A source checkout can
  never be Verified" copy. This is a defense-in-depth gap and needs a
  dishonest/incorrect same-origin response to trigger.
- **Fix direction (not fixed in this validation slice):** in
  `v7CheckedReleasePayload`, when `runtimeKind === 'source-checkout'`, also
  require `report.status === 'Unknown' && report.verified === false`; require
  each check's `ok === (status === 'Verified')` (and keep any further
  cross-field invariants the route contract states). Add nested-report and
  inconsistent-check regression fixtures. No source edit was made here.

### Boundary observations (not findings)

- **About entry link is still rendered for a non-owner**, labelled
  "Open Release Provenance (owner only)". Clicking it for the signed-in
  non-owner leaves the V7 owner-only blocked alert, creates no release
  section/heading and sends **0** release/V7 requests (see T6). This does not
  violate "non-owner: no section/requests"; recorded for completeness.
- **Pre-existing baseline network errors are labelled, not hidden:**
  owner `503 /api/v1/updates/status`; non-owner `403 /api/v1/auth/migration/status`
  (`migration/owner-required`, expected by v64-security-matrix); the emulated
  release `503`. No other ≥400 response or console error was observed.
- **Emulated inputs:** loading hold, forged Verified payload, nested-report
  forgery probe and 503 are Playwright `route.fetch()`/`route.fulfill`
  responses; they are labelled in the evidence (`emulatedResponses`). 401/403
  route auth, the owner and the signed-in non-owner sessions are real runtime
  identities.

## 5. Commands and results

Run from the worktree root (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js` | **2 tests · 1 pass · 1 skipped · 0 fail** (~0.2 s; live Chromium audit stays opt-in) |
| `SHALL_V10_P010_RELEASE_UI_VALIDATION=1 node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-provenance-ui-validation.test.js` | **2 tests · 2 pass · 0 fail · 0 skipped** (~30.9 s) — run evidence 2026-12-23T05:27:55Z → 05:28:25Z, `ok:true`, Chromium 161.0.8219.4 |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-p010-release-provenance-ui.test.js apps/local-runtime/test/v7-p010-release-route-independent.test.js` | **16 tests · 15 pass · 0 fail · 1 skipped** (~9.3 s). w439's 5 always-run UI tests pass (its live E2E stays opt-in/skipped); all 10 w435 independent route tests pass. No regression from this validation slice. |
| `npm test` | **26 workspace summaries · 4350 tests · 4276 pass · 3 fail · 71 skipped · 0 cancelled · exit 1** (~9 min under concurrent worktree load; the new validation test's static check passed and its live test stayed opted out/skipped inside this run). See §5.1 for the 3 pre-existing failures. |
| `npm run secret-scan` | **passed: 1867 tracked text files, 0 findings (current tree only), exit 0** — with all new files present. |

### 5.1 Full suite / secret scan

`npm test` from the worktree root: **26 workspace summaries · 4350 tests ·
4276 pass · 3 fail · 71 skipped · 0 cancelled · exit 1** (`/tmp/w454-npm-test.log`).
The local-runtime workspace contributed 2259 tests / 2187 pass / 3 fail /
69 skipped. The new validation test ran inside it: its always-run source-contract
test passed; its live Chromium test skipped without the opt-in env gate.

The **3 failures are pre-existing at base `dd407526` and unrelated** (no source
was changed by this validation; only NEW files were added):

| Failure | Cause |
|---|---|
| `v10-r01-real-source-manifest.test.js:390` — "committed real evidence: digest verifies, source manifest re-hashes to the current tracked tree, and the gate is honestly blocked" | `main-generated evidence must be checked on that main branch`: this guard fails on every non-`main` branch (`swarm/v7-p010-release-provenance-ui-validation !== main`); also reported at w439's base. |
| `v10-r05-additional-fault-evidence.test.js:1006` — "evidence JSON validates: refs resolve, fixture facts equal the live fixture output, counts and digests match the strict report" | frozen fingerprint mismatch `packages/shall-execute/src/runWatchdog.js`: 44741 bytes now vs 45018 recorded. Introduced by the w448 watchdog fix merge `ebee5aab` (`c81f31af` changed `runWatchdog.js` without refreshing this frozen evidence), already on base `dd407526`. |
| `v10-r05-watchdog-quota-validation.test.js:689` — "evidence JSON: fingerprints, scope, claims, and the w417 app.js provenance refresh match the live tree" | same `runWatchdog.js` 44741 !== 45018 frozen fingerprint from the w448 merge at base. |

The full suite touched one tracked timestamp-churn file
(`reports/evidence/v64-app-bundle-updater-2026-12-22.json`); it was restored
with `git checkout --` before committing, so the commit contains only the NEW
validation files (plus the allowed screenshots).

`npm run secret-scan` after all new files existed: **passed: 1867 tracked text
files, 0 findings (current tree only), exit 0**.

## 6. Limits / not claimed

- **No source edit / no merge / no fix of W454-F1.** This is validation only;
  the one low finding is recorded for the owner/Lead, not fixed here. Only the
  Lead integrates.
- **Headless viewport evidence only.** Chromium 161.0.8219.4 headless,
  1440×900 desktop and 390×844 mobile emulation; no physical phone, native
  WKWebView, screen-reader certification, real keyboard-device pass or Arabic
  translation audit is claimed. RTL is a layout-direction proof only (dir=rtl,
  lang=ar).
- **Contrast method.** Computed style text colour on alpha-composited solid
  ancestor backgrounds for visible direct text nodes inside the Release
  Provenance section; 8 details were opened for a second pass. No screenshot
  pixel audit or WCAG conformance certification is claimed.
- **Source-checkout only in the real runtime.** No packaged candidate exists;
  top-level status is Unknown / `verified:false` (only the `database` check is
  Verified). A real Verified release and the packaged path are not exercised or
  claimed. The forged Verified payloads are synthetic fixtures.
- **Emulated parts are labelled.** Loading hold, forged Verified payload,
  nested-report probe and 503 are Playwright-fulfilled; they do not prove
  server-side 503 production. 401/403 route answers and owner/non-owner sessions
  are real loopback runtime identities.
- **No external network / real secret / installer / codesign / notarytool /
  owner data.** Only 127.0.0.1 loopback origins were contacted. No real
  credential or release GO is involved.
- **Pre-existing baseline errors.** The temp-runtime owner Settings
  `/api/v1/updates/status` 503 and the documented non-owner
  `/api/v1/auth/migration/status` 403 (`migration/owner-required`) are
  pre-existing and unrelated to Release Provenance; they are recorded verbatim
  in the evidence `errors.summary`.
- **Not a release qualification.** UI consumer validation only; G1's packaged
  candidate / signature / receipt / real release verification remains outside
  this slice.
