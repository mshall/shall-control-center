# V7.1 P1-08 / H05 — independent audit of the owner-only Context Quality UI (SW-469)

**Status:** **INDEPENDENT_FIXTURE_TESTED — PASS WITH TWO LOW/INFO OBSERVATIONS.** No functional, auth, read-only or fail-closed defect found in the w457 Context Quality UI. A real Chromium owner + signed-in observer run over a real temp runtime + loopback IdP confirms: zero CQ requests before click (including a full 15 s poll), exactly one zero-input GET per owner activation, all 15 issue counts / corrections / route hints / provenance / limitations rendered with zero report action controls, honest persisted-state-only `currentRequirements` copy while a REAL prompt requirement exists, a REAL corrupt-state 503 clearing the stale report, 9 forged/dishonest 200 payloads rejected, observer 0 requests / no CQ DOM, focus restored, dark/RTL/mobile no overflow, measured WCAG AA contrast, target sizes and ARIA wiring. Two non-blocking observations (wording + RTL layout typography) are recorded below; **no source was changed**.
**Task:** SW-469 / P1-08 / H05 · **Branch:** `swarm/v71-p108-context-quality-ui-validation` · **Base / HEAD:** `25413db8c6b7c12309c0b7ef49a54181be4e720f` (`25413db8`) · **Worktree:** `.worktrees/worker-469-context-ui-audit`
**Timeline:** `tree-5b69afa374319480` · task `SW-469/P1-08/H05` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin/arm64 · headless Chromium `161.0.8219.4`
**Under test (read only):** the w457 UI slice (`apps/local-runtime/src/v3-client.js` Context Quality block, `v3-style.css` `.v7-cq*` block), the w457 handoff `docs/implementation/workstreams/v71-p108-context-quality-ui.md`, its test/evidence (`v10-p108-context-quality-ui.test.js`, `v10-p108-context-quality-ui-2026-12-23.json`), the real wired route (`contextQualityRoute.js`, `contextQualityAdapter.js`, `v7ContextQualityWiring.js`), and `contextPrompt.js`.
**Evidence:** `reports/evidence/v71-p108-context-quality-ui-validation-2026-12-23.json` (`ok: true`; 16 check groups; 2 findings) · SHA-256 `b12c90766b433e719b8f16e06bbae261c385fe333e99d8d3bedf2961876098e2`
**Test:** `apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js` (NEW, 2 `node:test` tests — a static audit + an opt-in live Chromium audit)

> **Audit only:** no existing source, test, doc, route, UI, migration, dependency or lockfile was modified. The commit adds only the new test, this handoff, the evidence JSON and (optional) six screenshots. No merge/rebase/push. No provider, real owner data, real credential or external network was used; sockets are loopback only (runtime + loopback test IdP).

## 1. Scope (all NEW; independent of w457's harness)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js` | **NEW** — independent static audit + opt-in live Chromium audit (own runtime, own fixtures/sentinels, own assertions) |
| `docs/implementation/workstreams/v71-p108-context-quality-ui-validation.md` | **NEW** — this audit record |
| `reports/evidence/v71-p108-context-quality-ui-validation-2026-12-23.json` | **NEW** — machine-readable checks, findings, limits |
| `reports/screenshots/v71-p108-context-quality-ui-validation-*.png` | **NEW — 6 optional screenshots**: idle, report light, report dark, report RTL, mobile 390, real corrupt-state 503 |

`git status` before commit: only these files are untracked; `git diff` is empty.

## 2. Method — independent, live, real data

- **Own temp runtime:** `createApp({ dbPath: ':memory:', dataDir: <fresh temp dir>, autoStartScheduler: false, authTestIdp: <loopback IdP>, v7Now: () => 2026-12-23T00:00:00.000Z, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0 })`; dynamic loopback port; `serve(...)` on `127.0.0.1`.
- **Owner + real signed-in observer:** two synthetic users in the gated loopback test IdP. The owner is linked through `AccountMigrationService` and signs in via the real `POST /api/v1/auth/google/start` → IdP authorize → callback → `shall_web_session` cookie. A second real account (own org/workspace/project, linked identity) signs in with `test_user=1`; node-level it is a non-owner (403), in the browser it is the owner-blocked observer.
- **Real ContextManager state through real owner HTTP routes:** project + three context entries (`ctx-outdated` with a past `reviewAt`, `ctx-missing-topic` with no topic, `ctx-r1-memory` on topic `R1` with content differing from the requirement) + a **real prompt requirement**: `POST /api/v1/prompts` then `POST /api/v1/prompts/:id/requirements` (`key: R1`, sentinel wording) → 201; `prompt_requirements` row count = 1 and `promptCurrentRequirements(...)` returns 1 (topic `R1`). This real requirement is used to test the UI's persisted-state-only honesty.
- **Real browser flow:** sign in → gear → Settings → V7 Controls; wait for boot/V7 load/nav; observe **one full 15 s V7 poll tick** (status request count increases) with still 0 CQ requests; keyboard-focus the Context Quality button and press **Enter**; then drive the UI through dark, RTL, mobile 390/320, real corrupt-state 503, recovery, 9 forged 200 payload variants and a final recovery.
- **Measured probes (not just screenshots):** WCAG 2.x relative-luminance contrast over every rendered text element in the CQ section in light and dark (206 text elements each), focus-visible + computed outline, target rects, aria snapshots, duplicate-id / aria-ref resolution, overflow (`documentElement`, `#v3-view`, CQ section, per-element left/right rects), network origins, page errors.
- **Default gate:** the focused run runs only the static audit and skips the live test; the live test runs only with `SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION=1` (Playwright resolves via `SHALL_PLAYWRIGHT_CORE_PATH`, `playwright-core`, or the existing `/tmp/w47-pw/node_modules/playwright-core`).

## 3. What the evidence establishes (all measured live)

| Criterion | Result | Evidence anchor |
|---|---|---|
| Zero CQ requests before click | **PASS** — after sign-in, Settings, V7 Controls nav and **one full 15 s V7 poll tick** (`pollTicksObserved: 1`): 0 context-quality requests, idle state (`view:false`, `empty:true`, label "Check Context Quality") | `checks.onDemandBeforeClick` |
| Exactly one GET, no query/body | **PASS** — the explicit Enter produces one request: `GET http://127.0.0.1:<port>/api/v1/v7/context/quality`, `postData:null`. Across the full run exactly **13** CQ requests, all exact-path GET with no body (initial 1 + real 503 1 + recovery 1 + 9 forged + final recovery 1) | `checks.onDemandBeforeClick`, `checks.contextRequests` |
| Real report renders | **PASS** — real route 200 `shall.contextQualityRoute.response.v1`; 3 of 3 entries; issue counts: outdated 1, stale 1, coverageGaps 1, corrections 2 (rest 0); all **15** issue-count rows equal `summary.issueCounts` (formatted); all 2 corrections, 2 route hints (same order as corrections), **7** limitations rendered verbatim; provenance present (`shall.contextManager.state.v1`, revision, per-entry provenance, digest verified) | `checks.realRoute`, `checks.ownerUi` |
| Read-only, zero report actions | **PASS** — inside `[data-v7cq-view="1"]`: 0 buttons, 0 links, 0 forms, 0 input/select/textarea, 0 `role=button/link`, 0 extra `tabindex`, 0 click attrs, 0 contenteditable; the only interactive elements are 15 native `<details>/<summary>` disclosures (no handler attrs). Button labels stay "Check/Refresh Context Quality"; report text includes `autoApply: false`, `applied: false`, `requiresOwnerAction: true`, "never sends them", "not a provider token count" | `checks.ownerUi` |
| `currentRequirements` honesty with a REAL requirement | **PASS** — the real prompt requirement exists (`promptCurrentRequirements` returns 1 for R1), the route still reports `currentRequirements: []` and `provenance.requirements.total: 0`; the honesty paragraph says "currentRequirements is not observed", "persisted-state only", and "Requirement-override contradictions are therefore not assessed"; raw requirement wording and context sentinels never appear in the payload or UI | `checks.seed`, `checks.realRoute`, `checks.ownerUi.honesty`, `checks.ownerUi.kpiRequirements` |
| Real auth matrix | **PASS** — owner GET 200 `no-store`; real signed-in observer 403 `authz/route-not-wired` with no `report`; signed-out 401; owner POST 405 + `allow: GET` with no report; query spoof (`currentRequirements`,`now`,`workspaceId`,`projectId`) leaves report/routes deep-equal and never echoes | `checks.authMatrix`, `checks.requestInputRefused` |
| REAL 503 fail-closed removes stale | **PASS** — tampered the temp runtime `v7.context.state.v1` digest (first hex char), clicked: the **real** route answered **503** `{code:"context_quality_route/state_corrupt", error:...}` content-free; the previous report is removed (`view:false`), an alert (`role=alert`, status 503) remains, no stale entry id/digest text, button label returns to "Check Context Quality", focus returns. Row bytes remain tampered (no repair/write). Restoring the original row and clicking recovers 200 with the report | `checks.failClosed503` |
| Forged/dishonest 200 payloads rejected | **PASS — 9/9 variants**: top-level `autoApply:true`, `report.autoApply:true`, `report.readOnly:false`, correction `applied:true`, correction `autoApply:true`, correction `requiresOwnerAction:false`, route hint `autoApply:true`, truncated `correctionRoutes`, wrong report schema. Each emulated 200 becomes an `invalid` alert ("Unexpected runtime response"), the previous report is removed, the per-variant marker is never painted, the button returns to Check, focus returns; final unroute recovers 200 | `checks.forgedPayloads`, `emulatedResponses` |
| Non-owner observer | **PASS** — real signed-in second account: V7 Controls owner-blocked; no CQ section/button/view/idle DOM at all; body has no CQ path, no entry id, no sentinel; **0** CQ requests; 0 external requests; 0 page errors | `checks.nonOwnerBrowser` |
| Focus / a11y | **PASS** — after load, 503, every forged rejection and every recovery `document.activeElement.id === "v3-v7-context-quality-refresh"`. ARIA snapshot (185 lines) has `button "Refresh Context Quality"`, `heading "Context Quality" [level=4]`, findings heading and a status region; `aria-describedby` resolves; role=status/aria-live=polite; no duplicate ids; all aria-labelledby/describedby refs resolve; keyboard Enter toggles a `<details>`; focus ring `:focus-visible` = solid 2px (offset 2px); button 172×40 (desktop), summaries min height 28px; headings are h4 then h5s | `checks.a11y`, `checks.ownerUi` |
| Contrast | **PASS** — WCAG 2.x relative luminance over rendered text with all CQ details open: **light 206 text elements, minimum 5.02** (muted 12px on surface-2, need 4.5), 0 violations; **dark 206, minimum 6.40**, 0 violations. Controls: white-on-white 1.00, black-on-white 21.00 | `checks.contrast` |
| Dark / RTL / mobile no overflow | **PASS** — dark theme changes computed colour (`data-theme="dark"`), 0 contrast violations; RTL root direction `rtl`, no overflow, no rect left of viewport; mobile 390: doc 390/390, maxRight 361, button 332×40, KPI 2 columns, 0 contrast violations; extra 320: doc 320/320, maxRight 291, button height 40, KPI collapses to 1 column | `checks.responsive`, `checks.contrast.dark` |
| No external network / errors | **PASS** — all 96 HTTP requests stay on the runtime origin (95) or loopback IdP origin (1); 0 external; exactly one baseline `/api/v1/updates/status` 503 and one induced CQ 503; no page errors, no request failures, no unexpected console errors (only the allowed 503 resource log); observer 0 external/page errors | `checks.network`, `consoleErrors`, `serverErrors` |
| Negative controls | **PASS** — injecting a real `<button>` into the rendered report changes the action-control detector 0→1→0; the contrast function returns 1.00 for white-on-white and 21.00 for black-on-white; the origin filter flags `https://example.invalid/...`; the stale report text was present before the 503 and absent after | `checks.negativeControls`, `checks.failClosed503` |
| Read-only state | **PASS** — the persisted `v7.context.state.v1` row is byte-identical to the pre-browser snapshot after all phases (including the deliberate tamper → 503 → restore); real owner GETs also leave it unchanged | `checks.realRoute`, `checks.failClosed503`, test assertion |

## 4. Findings (open, for the Lead — no source edit in this audit)

| ID | Severity | Status | Finding | Recommendation / evidence |
|---|---|---|---|---|
| **W469-O1** | **Low** (wording / at-a-glance honesty) | **OPEN_OBSERVATION** | With a real prompt requirement persisted (`promptCurrentRequirements` sees 1 for R1), the route honestly sends `currentRequirements: []`; the KPI still shows the label **"Current prompt requirements observed"** directly above a bold **0**, followed only in muted small text by "currentRequirements is not observed by this route". The honesty paragraph ("currentRequirements is not observed (reported 0; provenance.requirements.total 0)"; "Requirement-override contradictions are therefore not assessed") is present and correct, so the honesty contract holds — but the prominent label/value pair can be read as a verified zero. | Future source slice: label it "observed by this route" or render `not observed` as the value; keep the existing honesty sentence. `checks.ownerUi.kpiRequirements`, `checks.ownerUi.honesty`, `checks.seed.promptRequirementObservedByServerReader=1`, `checks.realRoute.currentRequirements=0` |
| **W469-O2** | **Info** (RTL layout-only proof) | **OPEN_OBSERVATION** | At `dir=rtl` the CQ root computes `direction: rtl` with no overflow and no rect outside the viewport, but mixed LTR numeric phrases show bidi reordering (e.g. the review-policy KPI and fraction text "of 3 3"). w457 and this audit both declare RTL a layout proof only, not an Arabic translation/bidi-copy audit. | Localization follow-up (not this slice): bidi-isolate LTR numeric spans when offering an RTL locale. `checks.responsive.rtl`; `reports/screenshots/v71-p108-context-quality-ui-validation-report-rtl.png` |

**No new functional, authorization, read-only, fail-closed or leakage defect was found.** w457's F1 (stale "UI absent" tests) is already fixed at this base; w457's F2 (persisted-state-only `currentRequirements`) is confirmed still true and honestly surfaced; w457's F3 (emulated 503) is **upgraded here to a real corrupt-state 503**; w457's remaining limits (token estimate, unkeyed SHA-256 digest, no retrieval metadata) are inherited, not changed.

## 5. Focused runs / evidence

```bash
# default focused run: static audit only; live test is skipped; writes nothing
node --test apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js

# live audit + evidence + optional screenshots (this report)
SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION=1 \
SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION_EVIDENCE=reports/evidence/v71-p108-context-quality-ui-validation-2026-12-23.json \
SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js
```

- **Default run:** 1 pass · 1 skipped · 0 fail.
- **Live run:** **2 tests · 2 pass · 0 fail · 0 skipped** (≈24.5 s; Chromium `161.0.8219.4`; evidence `ok:true`). 16 check groups: seed, realRoute, authMatrix, requestInputRefused, onDemandBeforeClick, ownerUi, contrast, contrastDarkColors, responsive, a11y, negativeControls, failClosed503, forgedPayloads, contextRequests, network, nonOwnerBrowser.
- **Evidence JSON SHA-256:** `b12c90766b433e719b8f16e06bbae261c385fe333e99d8d3bedf2961876098e2` (38,167 bytes; the file records its own test/source SHA-256 under `underTest`).
- **Screenshots (6):** `v71-p108-context-quality-ui-validation-idle.png`, `-report-light.png`, `-report-dark.png`, `-report-rtl.png`, `-report-mobile-390.png`, `-state-corrupt-503.png` — in `reports/screenshots/`.
- **Pre-existing w457 checks re-run in this worktree:** see §6.

## 6. Full / package tests and secret scan

Run from this worktree at base `25413db8` (Node v24.15.0; no source file was modified):

- **Existing Context Quality suite (8 files read-only re-run):** `v7-p108-context-quality-adapter.test.js`, `-route.test.js`, `-route-wired.test.js`, `-route-validation.test.js`, `-runtime.test.js`, `-hints-fix.test.js`, `-corruption-revalidation.test.js` + w457 `v10-p108-context-quality-ui.test.js` → **65 tests · 64 pass · 0 fail · 1 skipped** (the w457 live E2E opt-in skip). The w457 live E2E was then run alone with `SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E=1`: **1 test · 1 pass · 0 fail** (≈10.5 s). No Context Quality test fails at this base.
- **Full local-runtime suite** — `cd apps/local-runtime && node --test test/*.test.js`: **exit 1 · 2,365 tests · 2,289 pass · 5 fail · 71 skipped · 0 cancelled** (≈234.6 s). The 5 failures are pre-existing/environmental and none of the four files contains `contextQuality`, `context-quality` or "Context Quality":
  - `test/v10-r01-real-source-manifest.test.js:467` — branch guard: "main-generated evidence must be checked on that main branch" (actual branch `swarm/v71-p108-context-quality-ui-validation`). Standalone: 5/6 pass, the same 1 fail.
  - `test/v10-r03-synthetic-portfolio-rehearsal.test.js` — 2 failures: committed `remainingSamePrefixEntries` is 2 while the fresh rehearsal observes 0 (os.tmpdir() concurrent-worker collision). **Standalone: 20/20 pass**, so environmental.
  - `test/v10-r05-additional-fault-evidence.test.js:1058` and `test/v10-r05-watchdog-quota-validation.test.js:709` — `fingerprint bytes mismatch for packages/shall-execute/src/runWatchdog.js  44741 !== 45352` (current file 45,352 bytes). Standalone: 7/8 and 12/13 (same one failure each, reproducible).
  - The full suite rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect; it was reverted with `git checkout --` and is **not** committed.
- **All package suites** — every `packages/*/test` (26 packages; `node --test test/*.test.js` per package, sequential): **26/26 exit 0 · 2,110 tests · 2,108 pass · 0 fail · 2 skipped**.
- **Secret scan** — `node scripts/secret-scan.mjs`: **passed — 1,912 tracked text files, 0 findings (current tree only)**.
- After the full run the only changes in the worktree are the new audit files (`git diff` empty). The default focused run of the new test writes nothing; the evidence JSON is written only with the env var.

## 7. Limits

1. **Headless Chromium only**: desktop 1440×900, mobile 390×844 and an extra 320×720 viewport; no physical phone, native WKWebView, real screen reader or Arabic translation/bidi copy audit.
2. **Contrast is a probe, not a certification**: WCAG 2.x relative luminance over rendered text (light/dark, all CQ details open, alpha-composited ancestor backgrounds, cumulative opacity, AA 4.5 normal / 3.0 large). It is not a full audit of every app surface or non-text contrast.
3. **The 503 is real in a temp runtime**: the in-memory `v7.context.state.v1` digest was tampered, the real route answered 503 `state_corrupt`; untouched bytes were restored before recovery. No emulated 503.
4. **Forged 200 payloads are emulated** via `page.route.fulfill` from the real payload with one dishonest field per variant (labelled in `emulatedResponses`); the real route never emits them.
5. **Persisted-state-only**: a real prompt requirement exists and is seen by `promptCurrentRequirements`, but the wired route supplies no observations; the UI says `currentRequirements` is not observed (W469-O1 wording observation).
6. **Synthetic temp runtime**: in-memory SQLite through all migrations + temp dataDir + loopback test IdP; no real owner data, provider, credential or external network.
7. **Scope of live assertions**: the scenario and viewports listed above; static audit checks source shape only. Unkeyed SHA-256 state digest, unknown token estimates and absent retrieval metadata remain inherited route limits.
8. **Full-suite and package results** are reported honestly in §6, including any pre-existing/environmental failures; none were fixed, weakened or suppressed by this audit.

## 8. Commit scope

The scoped commit contains only the NEW test, this handoff, the evidence JSON and the six optional screenshots; nothing pre-existing is modified. The commit SHA and the evidence SHA-256 are reported to the Lead in the completion message (the handoff does not embed the commit SHA to avoid self-reference).
