# Browser opt-in skipped-test lane — 2026-12-25

> **Status:** EXECUTED — local macOS arm64 browser lane complete (report-only) · **Task:** BROWSER-SKIP-LANE (founder §12 / D-04; tree `tree-5b69afa374319480`) · **Worktree:** `.worktrees/worker-761-browser-skips` @ `swarm/skipped-browser-lane` / `676ea6d4fc12d171b95a03b35113fcf3bfda35cc` · **As of:** 2026-12-25 (Asia/Dubai)

**Headline:** all **94** L4 opt-in live-Chromium skipped entries (81 test files) were executed on the real macOS host with the cached Chromium: **63 pass / 31 fail / 0 skipped / 0 excluded**. With the 196 always-on tests in those files the TAP totals are **259 pass / 31 fail / 0 skip = 290**. Failures split into **8 product-side**, **2 suspected product (unresolved)**, **18 stale-test drift**, **1 branch-identity harness gate**, **2 unresolved help-UI checks**. No environment/tooling blocker stopped a test. No product, test, pin or R01 file was edited.

**Machine-readable evidence (94 targets + 290 per-test rows):** [browser-optin-skipped-lane-2026-12-25.json](../../reports/evidence/browser-optin-skipped-lane-2026-12-25.json)

---

## 1. Basis, environment, isolation

| Item | Value |
| --- | --- |
| Classification source | `reports/evidence/l4-skipped-test-classification-2026-12-25.json` (sha256 `c5a57156cde7f892ca044f149d05c3b5308ebc5e255292949d78ef4e27484701`), 170 skipped items → 94 `optin_browser_e2e` items in 81 files |
| Worktree check | `git rev-parse --show-toplevel` = `.worktrees/worker-761-browser-skips`; branch `swarm/skipped-browser-lane`; HEAD `676ea6d4fc12d171b95a03b35113fcf3bfda35cc`; clean before adding the two new files |
| Host / runtime | macOS 27.0.1 (Darwin 27.0.0 arm64), Node `v24.15.0`, npm `11.12.1` |
| Browser | cached Playwright Chromium `1260` / Google Chrome for Testing `161.0.8219.4`, `~/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/…`; `playwright-core 1.66.1` |
| Dependencies | ignored `node_modules` (72 MB) copied from `.worktrees/worker-756-r05-journey-test` whose `package-lock.json` sha256 is identical (`a1dea3f42f9d14d4da3c0c84e15b3e1364a1eefe02374be50fc96bbf9cbcc697`); no lockfile/dependency changed, no network install |
| Runner | `node --test --test-reporter=tap --test-timeout=180000 <file>`; one file per process, 300 s outer timeout (none hit). TAP captured to `/tmp/w761/logs/<stem>.tap` |
| Gate / env | for each file the w747 `envDependency` gate variable was set to `1` (e.g. `SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1`); every other inherited `SHALL_*` was stripped; `SHALL_PLAYWRIGHT_CORE_PATH=node_modules/playwright-core` |
| Evidence isolation | every output env (`*_EVIDENCE`, `*_EVIDENCE_OUT`, `*_SCREENSHOT_DIR`, `*_SCREENSHOT_PREFIX`, `*_OUT`, `SHALL_VANTHOR_VISUAL_A11Y_OUT`, …) redirected to `/tmp/w761/out/<stem>/…`. Tracked `reports/evidence` defaults were **not** written; `git status` was clean after all runs |
| Safety boundaries | no external network (loopback `127.0.0.1` port 0 + loopback test IdP only); no Keychain/`/usr/bin/security`/codesign call; no real data; no provider; update tests used temp managed installs only; mobile is Chromium viewport emulation only; no Windows paths; no Kiorly; no push/PR/fetch/gh |
| Scope discipline | only two new files: this report + the evidence JSON. No product/test/pin/R01 edit |
| Temp cleanup | all test child processes exited; no `shall-*` temp dirs left; no Playwright profiles created today remain; `/tmp/w761` removed after the report was built (runner logs were temp-only) |

## 2. Result at a glance

| Metric | Count |
| --- | ---: |
| L4 browser opt-in entries in w747 classification | **94** |
| browser test files executed | **81** |
| executed targets / pass / fail / skipped | **94 / 63 / 31 / 0** |
| excluded (no test was found to require a forbidden resource) | **0** |
| top-level tests in those files (target + always-on) | **290** : 259 pass / 31 fail / 0 skip |
| timeout-blocked targets | **0** |
| sum of per-run wall time | **~1082 s (~18 min)** |
| w747 securityRelevant targets (flag) | 40 → **31 pass / 9 fail** |
| w747 releaseRelevant targets (flag) | 8 → 4 pass / 4 fail |

Failure buckets (one bucket per failing target):

| Bucket | Count | Meaning |
| --- | ---: | --- |
| product bug (observed failure contradicts current product/a11y expectation) | **8** | W761-F1, F2, F3 |
| suspected product bug — deterministic, not root-caused | **2** | W761-F4, F5 |
| stale test / harness drift | **18** | W761-F6..F11 |
| branch-identity harness gate | **1** | W761-F12 |
| unresolved help-UI checks (possible product or drift) | **2** | W761-F13 |
| **fail total** | **31** | |

### Coverage by w747 risk domain

| riskDomain | targets | pass | fail |
| --- | ---: | ---: | ---: |
| `ui-correctness` | 39 | 25 | 14 |
| `auth` | 16 | 14 | 2 |
| `help-accessibility` | 11 | 4 | 7 |
| `approval-consent` | 5 | 5 | 0 |
| `data-integrity` | 4 | 3 | 1 |
| `stop-control` | 4 | 4 | 0 |
| `isolation` | 3 | 1 | 2 |
| `release-provenance` | 3 | 1 | 2 |
| `install-update` | 2 | 0 | 2 |
| `platform-environment` | 2 | 1 | 1 |
| `remote-device-trust` | 2 | 2 | 0 |
| `migration` | 1 | 1 | 0 |
| `performance` | 1 | 1 | 0 |
| `scheduling` | 1 | 1 | 0 |

The five approval-consent targets, all four stop-control targets, both remote-device-trust targets, the one migration target, the one scheduling target and the one performance target **pass**.

## 3. Findings (report-only — nothing fixed here)

| finding | bucket | ids | title |
| --- | --- | --- | --- |
| **W761-F1** | product bug · a11y · high | L4S-013, L4S-015, L4S-019, L4S-021 (also seen in L4S-010) | Vanthor light palette drops green/orange status badges below WCAG AA 4.5:1 |
| **W761-F2** | product bug · medium | L4S-090, L4S-075, L4S-108 | Legacy/local Settings auto-loads owner-only `account-security/status` and gets 401 |
| **W761-F3** | product bug · medium | L4S-089 | Non-owner shell fires owner-only `workspace-tree` GETs and gets 3×403 |
| **W761-F4** | suspected product · medium | L4S-096 | Account-switch E2E: B conversation shows 2 user bubbles for one prompt |
| **W761-F5** | suspected product · medium | L4S-150 | Qualification UI observe returns 200 but checkpoint never becomes `observed` |
| **W761-F6** | test drift · medium | L4S-093, 094, 110, 115, 009, 010, 126, 129 | Unified workspace tree supersedes sidebar rows; `.wt-scope-label` class now shared |
| **W761-F7** | test drift · medium | L4S-017, 121, 123 | Old palette/accent assertions after the Vanthor rebrand |
| **W761-F8** | test drift · medium | L4S-001, 007, 136 | Help source version / inventory size / contextual claim stale |
| **W761-F9** | test drift · low | L4S-024, 025 | Power-recovery read-only tests count contextual-help `?` triggers as actions (36 vs 1) |
| **W761-F10** | test drift · medium | L4S-104 | Updates-apply E2E does not inject `updateSigningTrust` (new signing gate) |
| **W761-F11** | test drift · medium | L4S-149 | Readiness enabled scenario lacks the budget limit now required by SW-401 F2 |
| **W761-F12** | harness gate · low | L4S-016 | Design-token conformance test hardcodes its author branch |
| **W761-F13** | unresolved · medium | L4S-003, 011 | Help UI checks time out (F1-opened home article; whitespace `#help-id=`) |

### 3.1 Product-side findings — exact evidence

**W761-F1 — light-theme badge contrast regression (4 target failures, 5 files affected in total).**
`v10-p010-release-provenance-ui-validation.test.js` fails on
`light contrast failures: [{"selector":"section.v7-release-block…span.badge.green","text":"Verified","ratio":4.22,"need":4.5,"fontSize":10.5,"fontWeight":650,"color":"rgb(11,107,58)","background":"rgb(197,209,212)"}]`.
`v10-p010-release-ui-nested-forgery-validation.test.js` fails with the identical ratio.
`v10-p108-context-quality-ui-validation.test.js` reports light-theme violations: orange `partial hint — check before use` **4.01** and green `digest verified` **4.22**.
`v10-p108-project-health-ui-validation.test.js` reports orange `degraded` / `warning` **4.01**.
`v10-help-hooks-remaining.test.js` also reports light honesty chips **3.34** (orange on a light tint) alongside its drift errors.
Cause traced to `apps/local-runtime/src/v3-style.css:446-449`: `.badge.green/.badge.orange` background is `color-mix(in srgb, <status> 10%, var(--surface))`; the Vanthor rebrand moved light `--shall-color-surface` to `#DADCE5` (line 314; previously `#fffdf8`), lowering the ratios below 4.5:1 for 10.5 px / 650 weight text. The contrast probe is internal to the tests; the CSS values match the measured backgrounds. Not fixed (report-only).

**W761-F2 — legacy/local Settings sends an owner-only account-security request and gets 401 (3 target failures).**
- `v64-repair-live-e2e.test.js:702`: unexpected server error list = `['401 GET /api/v1/v7/account-security/status']` (expected only the deliberate 409 + pre-existing `503 GET /api/v1/updates/status`).
- `v64-bundle-ui.test.js:1082`: 2 browser console `401 (Unauthorized)` errors → console-error count 2 ≠ 0; all functional D08 bundle checks passed before this assertion and evidence was written with `ok:false`.
- `v65-a11y-matrix.test.js`: first viewport (1440×900 light en) fails on `http 401: …/api/v1/v7/account-security/status` + console error before any a11y check runs.
Cause traced to `v3-client.js` `loadSettingsAccountSecurity()`: it gates on `ownerOnlyUiAllowed()`, which returns true when auth is neither configured nor signed-in (legacy/local mode), so Settings auto-load issues `GET /api/v1/v7/account-security/status`; the 401 is swallowed only after the request and is not marked blocked. These E2E files predate the R02 account-security wiring. Not fixed.

**W761-F3 — non-owner shell fires owner-only workspace-tree GETs → 3×403 (1 target failure).**
`v64-provider-ui-live-e2e.test.js:828`: `A non-owner Plugins load issued no denied requests: 403 GET /api/v1/workspace-tree | 403 GET /api/v1/workspace-tree | 403 GET /api/v1/workspace-tree` plus 3 matching console errors. The runtime gate correctly refuses the non-owner, so no data leaked. `loadWorkspaceTree()` in `v3-client.js` checks `workspaceTreeUiAvailable() && authContentAllowed()` only, not `ownerOnlyUiAllowed()` (used by the other owner-only loaders); the shell calls it on route render (`v3-client.js:3635`). Not fixed.

**W761-F4 — switch E2E sees a duplicate user bubble (1 target failure, deterministic).**
`v64-switch-live-e2e.test.js:985`: `B conversation has one message (its own prompt) — 2 !== 1`. The immediately preceding A-marker check passed (no A data in B UI); `queueRows == [bPromptId]` and sidebar counts passed. Rerun produced the same failure (7.55 s). `.bubble-user` has one renderer (`v3-client.js:4711`), so `state.messages` likely contains a duplicate B prompt row/bubble. Not root-caused; needs a DOM dump of both bubbles (`textContent` + `data-message-id`).

**W761-F5 — qualification observe 200 but no `observed` checkpoint status (1 target failure, deterministic).**
`v7-p012-qualification-ui-live-e2e.test.js:494` `observeAt('30m-cp-01', …)`: `page.waitForFunction` 20 s timeout waiting for `[data-v7q-checkpoint="30m-cp-01"][data-v7q-checkpoint-status="observed"]`. The observe POST assertion returned 200 before the wait; serverErrors only contain the pre-existing 503 updates and deliberate 409s; the same failure recurred on rerun (29.99 s). `v7QualificationPost()` awaits `loadSettingsV7Qualification()` after success, so the re-read or its rendering is not surfacing the new status. Not root-caused.

### 3.2 Test / harness drift — concise evidence

**W761-F6 — unified workspace tree (8 targets).** `v3-client.js` `workspaceTreeAdaptSidebarModel()` hides the `pinned`, `projects` and `recents` sidebar groups when the tree is active, and `renderSidebarGroupsHtml()` skips them.
- L4S-093 `v64-shares-live-e2e`: `ownerSidebar.projectEntries` is `[]`, expected `['project:p_…']`.
- L4S-094 `v64-simname-isolation`: 30 s timeout on `[data-sidebar-id="project:…"]`; L4S-110 `v65-draft-live-e2e`: 30 s timeout on `[data-sidebar-id="conversation:…"]`.
- L4S-115 `v65-live-ui-e2e`: sidebar group order has no `projects`/`recents`.
- L4S-009 `v10-help-hooks-expansion`: `noDuplicateTriggerSiblings: [["DIV#|workspace.tree",4],["DIV#|workspace.tree.smart-views",8]]`, `w326DrawerMoreMin24: null`.
- L4S-010 `v10-help-hooks-remaining`: `projectRow:null convRow:null convMenu:null`, `helpQCount 20 < 24` (plus the F1 contrast finding).
- L4S-126/129 tree RTL: `scopeLabel` reads `بحث` (the search label) instead of `نطاق الشجرة`. `workspaceTreeUi.js:419` new search markup reuses class `.wt-scope-label` and renders before the scope row (`…:371`), so `host.querySelector('.wt-scope-label')` now hits the search label. Root commit for tree: `bbe6e420`; the sidebar adaption is V7-A1-06.

**W761-F7 — rebrand token expectations (3 targets).**
- L4S-017 token audit: expected `--shall-color-bg #f5f1e9`, `surface #fffdf8`, `surface-2 #eee8dd`, `surface-3 #e5ddcf`; observed `#F4F3EF`, `#DADCE5`, `color-mix(...)` after the monochrome brand palette (`v3-style.css:312+`).
- L4S-121 settings live: `light theme default accent restored` expected `#963d1e`, got `#141614`.
- L4S-123 rich live wiring: `assert.notEqual(light contrast, dark contrast)` fails because both are exactly **16.38** — symmetric `#141614` on `#F4F3EF` and inverse. This is a test assumption, not an a11y failure.

**W761-F8 — help fixtures stale (3 targets).**
- L4S-001 `sourceSchemaAndVersionV120`: help source version is `1.4.6` (`docs/help/shall-help.v1.json`), test expects `1.2.0`.
- L4S-007 live help inventory: 1045 controls vs 1039 ±2 expected (six controls added since the snapshot; missing hooks stays 42).
- L4S-136 `v7-help-independent-review`: `contextualHasPendingWiringClaim` false — the rich.response contextual answer no longer contains `/pending|still pending/`.

**W761-F9 — power-recovery read-only button count (2 targets).** Both `v10-pwr-readonly-ui` (`en1440.buttonCount === 1`) and `v10-pwr-readonly-wiring-validation` (`only the Refresh button`) report **36** buttons because they count `panel.querySelectorAll('button')`; the H04/H08 help hook map now injects per-control `?` trigger buttons (`data-help-trigger`) inside the panel (36 matches for checks/capabilities/models). They are read-only help triggers, not action controls.

**W761-F10 — update signing gate (1 target).** `v64-updates-apply-e2e.test.js:595`: `POST /api/v1/updates/check` returned **503** instead of 200. The file has no `updateSigningTrust` injection (grep). `updateSigningGate.js` answers `503 update_signing_unavailable` before any engine work; `v64-bundle-ui.test.js` injects `TEST_TRUST` and its functional update checks pass. The test predates the V7.1 P0-12 gate.

**W761-F11 — readiness budget limit (1 target).** `v7-p007-readiness-live-e2e.test.js:355`: `ui.allowed` `'false' !== 'true'` for `enabled-createapp-options` (options set `v7UnifiedSpending: true`, backup seeded, no budget limit). Commit `eb4da531` (SW-401 F2/F3) made budget readiness require a configured limit (zero limits → Disabled blocker) and added egress to required; the test was last touched at `b3e3c5ac` before that fix.

**W761-F12 — branch-identity harness gate (1 target).** `v10-p101-design-token-conformance.test.js:738` asserts the worktree is `swarm/v10-p101-token-css-integration`; actual branch is `swarm/skipped-browser-lane` (same class as W753-F4). The file's other test passes.

### 3.3 Unresolved help-UI checks (2 targets)

- **L4S-003** `v10-h05-accessibility-audit`: after focusing `#v3-input` and pressing F1, waiting for `#v3-help-center:not([hidden]) .help-home-article` times out (20 s). Earlier Help Center open/Escape checks in the same test passed; the F1 handler exists (`handleHelpDocumentKeydown`), so this needs a focused state/DOM capture to tell regression from drift.
- **L4S-011** `v10-help-ui-scope-independent-live-audit`: whitespace-only `#help-id=%20%20` never shows `.help-context` within 30 s (blank-scope edge). Same follow-up: inspect contextual loading/fail-closed path.

## 4. What ran — all 81 files / 94 targets

All 81 commands used `SHALL_<gate>=1 SHALL_PLAYWRIGHT_CORE_PATH=… node --test --test-reporter=tap --test-timeout=180000 apps/local-runtime/test/<stem>.test.js` with evidence/screenshot envs redirected to `/tmp/w761/out/<stem>/…`. Counts below: targets (opt-in ids in that file) pass/fail; file pass/fail (all top-level tests, including always-on); `rc` exit code.

| # | file (stem) | gate env | targets | target pass/fail | file pass/fail | s | rc |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | `v10-h01-help-static-browser` | `SHALL_V10_HELP_STATIC_BROWSER` | 1 | 0/1 | 0/1 | 0.26 | 1 |
| 2 | `v10-h04-helpcenter-a11y` | `SHALL_V10_H04_HELPCENTER_A11Y` | 1 | 1/0 | 2/0 | 78.71 | 0 |
| 3 | `v10-h05-accessibility-audit` | `SHALL_V10_H05_ACCESSIBILITY_AUDIT` | 1 | 0/1 | 1/1 | 46.31 | 1 |
| 4 | `v10-h08-help-ui-inventory-validation` | `SHALL_H08_INVENTORY_VALIDATION_LIVE` | 1 | 0/1 | 9/1 | 51.83 | 1 |
| 5 | `v10-h08-help-ui-inventory` | `SHALL_V10_HELP_UI_INVENTORY` | 1 | 1/0 | 2/0 | 51.45 | 0 |
| 6 | `v10-help-hooks-expansion` | `SHALL_V10_HELP_HOOKS_LIVE` | 1 | 0/1 | 6/1 | 26.42 | 1 |
| 7 | `v10-help-hooks-remaining` | `SHALL_V10_HELP_HOOKS_REMAINING_LIVE` | 1 | 0/1 | 5/1 | 19.02 | 1 |
| 8 | `v10-help-ui-scope-independent-live-audit` | `SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE` | 1 | 0/1 | 1/1 | 48.64 | 1 |
| 9 | `v10-help-ui-wire` | `SHALL_V10_HELP_UI_LIVE` | 1 | 1/0 | 6/0 | 18.7 | 0 |
| 10 | `v10-p010-release-provenance-ui-validation` | `SHALL_V10_P010_RELEASE_UI_VALIDATION` | 1 | 0/1 | 1/1 | 21.01 | 1 |
| 11 | `v10-p010-release-provenance-ui` | `SHALL_V10_P010_RELEASE_UI_E2E` | 1 | 1/0 | 6/0 | 6.44 | 0 |
| 12 | `v10-p010-release-ui-nested-forgery-validation` | `SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION` | 1 | 0/1 | 7/1 | 2.82 | 1 |
| 13 | `v10-p101-design-token-conformance` | `SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE` | 1 | 0/1 | 1/1 | 0.36 | 1 |
| 14 | `v10-p101-token-integration-independent-audit` | `SHALL_V10_P101_TOKEN_INTEGRATION_INDEPENDENT_AUDIT` | 1 | 0/1 | 1/1 | 9.44 | 1 |
| 15 | `v10-p106-plugin-health-canonical-browser` | `SHALL_V10_P106_PLUGIN_HEALTH_CANONICAL_BROWSER` | 1 | 1/0 | 1/0 | 6.68 | 0 |
| 16 | `v10-p108-context-quality-ui-validation` | `SHALL_V10_P108_CONTEXT_QUALITY_UI_VALIDATION` | 1 | 0/1 | 1/1 | 17.88 | 1 |
| 17 | `v10-p108-context-quality-ui` | `SHALL_V10_P108_CONTEXT_QUALITY_UI_E2E` | 1 | 1/0 | 6/0 | 6.2 | 0 |
| 18 | `v10-p108-project-health-ui-validation` | `SHALL_V10_P108_PROJECT_HEALTH_UI_VALIDATION` | 1 | 0/1 | 1/1 | 18.0 | 1 |
| 19 | `v10-p108-project-health-ui` | `SHALL_V10_P108_PROJECT_HEALTH_UI_E2E` | 1 | 1/0 | 8/0 | 8.14 | 0 |
| 20 | `v10-product-proof-durable-context-journey` | `SHALL_V10_PRODUCT_PROOF_JOURNEY` | 1 | 1/0 | 1/0 | 3.37 | 0 |
| 21 | `v10-pwr-readonly-ui` | `SHALL_V10_PWR_UI_E2E` | 1 | 0/1 | 7/1 | 2.74 | 1 |
| 22 | `v10-pwr-readonly-wiring-validation` | `SHALL_W629_PWR_UI_E2E` | 1 | 0/1 | 13/1 | 2.86 | 1 |
| 23 | `v10-r02-account-security-browser-e2e` | `SHALL_V10_R02_ACCOUNT_SECURITY_E2E` | 4 | 4/0 | 4/0 | 12.72 | 0 |
| 24 | `v10-r02-account-security-runtime-ui-validation` | `SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E` | 4 | 4/0 | 10/0 | 13.37 | 0 |
| 25 | `v10-r02-account-terminal-rtl-validation` | `SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E` | 4 | 4/0 | 8/0 | 17.07 | 0 |
| 26 | `v10-r05-steer-browser-e2e` | `SHALL_V10_R05_STEER_E2E` | 1 | 1/0 | 1/0 | 1.17 | 0 |
| 27 | `v10-r05-steer-route-ui-validation` | `SHALL_V10_R05_W590_BROWSER` | 1 | 1/0 | 5/0 | 2.08 | 0 |
| 28 | `v10-stop-control-help-hooks` | `SHALL_V10_STOP_CONTROL_HELP_E2E` | 1 | 1/0 | 5/0 | 23.18 | 0 |
| 29 | `v10-stop-control-ui-a11y` | `SHALL_V10_STOP_UI_A11Y` | 1 | 1/0 | 2/0 | 33.48 | 0 |
| 30 | `v10-stop-control-ui-live-e2e` | `SHALL_V10_STOP_CONTROL_UI_E2E` | 1 | 1/0 | 1/0 | 9.61 | 0 |
| 31 | `v10-ux-live-evidence` | `SHALL_V10_UX_LIVE_EVIDENCE` | 1 | 1/0 | 1/0 | 25.64 | 0 |
| 32 | `v10-ux-mobile-polish` | `SHALL_V10_UX_MOBILE_POLISH` | 1 | 1/0 | 3/0 | 6.83 | 0 |
| 33 | `v10-ux-responsive-shell-independent-audit` | `SHALL_V10_UX_INDEPENDENT_BROWSER` | 1 | 1/0 | 12/0 | 1.05 | 0 |
| 34 | `v10-ux-responsive-shell` | `SHALL_V10_UX_RESPONSIVE_BROWSER` | 1 | 1/0 | 8/0 | 2.38 | 0 |
| 35 | `v10-ux-rich-responses-browser` | `SHALL_V10_UX_RICH_E2E` | 1 | 1/0 | 1/0 | 6.2 | 0 |
| 36 | `v64-auth-ui-reload` | `SHALL_V64_AUTH_UI_E2E` | 1 | 1/0 | 11/0 | 3.09 | 0 |
| 37 | `v64-bundle-ui` | `SHALL_V64_BUNDLE_UI_E2E` | 1 | 0/1 | 11/1 | 2.69 | 1 |
| 38 | `v64-capture-live-e2e` | `SHALL_V64_CAPTURE_E2E` | 1 | 1/0 | 1/0 | 6.89 | 0 |
| 39 | `v64-emergency-e2e` | `SHALL_V64_EMERGENCY_E2E` | 1 | 1/0 | 1/0 | 4.84 | 0 |
| 40 | `v64-myshares-live-e2e` | `SHALL_V64_MYSHARES_E2E` | 1 | 1/0 | 1/0 | 4.92 | 0 |
| 41 | `v64-outbox-live-e2e` | `SHALL_V64_OUTBOX_E2E` | 1 | 1/0 | 1/0 | 41.47 | 0 |
| 42 | `v64-owner-migration-live-e2e` | `SHALL_V64_MIGRATION_E2E` | 1 | 1/0 | 1/0 | 3.87 | 0 |
| 43 | `v64-provider-ui-live-e2e` | `SHALL_V64_PROVIDER_UI_E2E` | 1 | 0/1 | 0/1 | 1.38 | 1 |
| 44 | `v64-repair-live-e2e` | `SHALL_V64_REPAIR_E2E` | 1 | 0/1 | 0/1 | 3.17 | 1 |
| 45 | `v64-shares-live-e2e` | `SHALL_V64_SHARES_E2E` | 1 | 0/1 | 0/1 | 1.34 | 1 |
| 46 | `v64-simname-isolation` | `SHALL_V64_SIMNAME_E2E` | 1 | 0/1 | 9/1 | 34.27 | 1 |
| 47 | `v64-switch-live-e2e` | `SHALL_V64_SWITCH_E2E` | 1 | 0/1 | 1/1 | 7.78 | 1 |
| 48 | `v64-updates-apply-e2e` | `SHALL_V64_UPDATES_E2E` | 1 | 0/1 | 2/1 | 1.73 | 1 |
| 49 | `v65-a11y-matrix` | `SHALL_V65_A11Y_E2E` | 1 | 0/1 | 0/1 | 2.98 | 1 |
| 50 | `v65-connections-live-e2e` | `SHALL_V65_CONNECTIONS_E2E` | 1 | 1/0 | 1/0 | 4.17 | 0 |
| 51 | `v65-draft-live-e2e` | `SHALL_V65_DRAFT_LIVE_E2E` | 1 | 0/1 | 0/1 | 41.8 | 1 |
| 52 | `v65-goals-lifecycle-e2e` | `SHALL_V65_GOALS_LIFECYCLE_E2E` | 1 | 1/0 | 1/0 | 2.73 | 0 |
| 53 | `v65-icon-live-e2e` | `SHALL_V65_ICON_E2E` | 1 | 1/0 | 1/0 | 19.61 | 0 |
| 54 | `v65-live-ui-e2e` | `SHALL_V65_LIVE_UI_E2E` | 1 | 0/1 | 0/1 | 1.17 | 1 |
| 55 | `v65-models-live-e2e` | `SHALL_V65_MODELS_MARKETPLACE_E2E` | 1 | 1/0 | 1/0 | 7.49 | 0 |
| 56 | `v65-queue-browser-e2e` | `SHALL_V65_QUEUE_E2E` | 1 | 1/0 | 1/0 | 11.54 | 0 |
| 57 | `v65-settings-live-e2e` | `SHALL_V65_SETTINGS_UX_E2E` | 1 | 0/1 | 0/1 | 3.66 | 1 |
| 58 | `v7-a1-06-rich-live-validation` | `SHALL_V7_A1_06_RICH_VALIDATION_E2E` | 1 | 1/0 | 6/0 | 26.94 | 0 |
| 59 | `v7-a1-06-rich-live-wiring-browser` | `SHALL_V7_A1_06_RICH_LIVE_E2E` | 1 | 0/1 | 0/1 | 4.56 | 1 |
| 60 | `v7-a1-06-rich-scroll-stability` | `SHALL_V7_A1_06_SCROLL_E2E` | 1 | 1/0 | 3/0 | 8.53 | 0 |
| 61 | `v7-a1-06-workspace-tree-dnd-rtl-live-e2e` | `SHALL_W610_WORKSPACE_TREE_DND_RTL` | 2 | 1/1 | 1/1 | 5.66 | 1 |
| 62 | `v7-a1-06-workspace-tree-dnd-rtl-validation` | `SHALL_W615_WORKSPACE_TREE_DND_RTL` | 4 | 3/1 | 6/1 | 11.32 | 1 |
| 63 | `v7-a1-06-workspace-tree-runtime-ui-validation` | `SHALL_W591_WORKSPACE_TREE_UI` | 1 | 1/0 | 4/0 | 7.95 | 0 |
| 64 | `v7-a1-06-workspace-tree-ui-live-e2e` | `SHALL_V7_WORKSPACE_TREE_UI_E2E` | 1 | 1/0 | 1/0 | 3.08 | 0 |
| 65 | `v7-approvals-ui-live-e2e` | `SHALL_V7_APPROVALS_UI_E2E` | 1 | 1/0 | 1/0 | 2.85 | 0 |
| 66 | `v7-context-backup-ui-live-e2e` | `SHALL_V7_CONTEXT_BACKUP_UI_E2E` | 1 | 1/0 | 1/0 | 11.67 | 0 |
| 67 | `v7-controls-live-e2e` | `SHALL_V7_CONTROLS_UI_E2E` | 1 | 1/0 | 1/0 | 6.48 | 0 |
| 68 | `v7-help-independent-review` | `SHALL_W607_HELP_REVIEW_LIVE` | 1 | 0/1 | 12/1 | 32.45 | 1 |
| 69 | `v7-help-s614-live-embeds-terminal-lows` | `SHALL_V7_HELP_S614_E2E` | 1 | 1/0 | 4/0 | 2.45 | 0 |
| 70 | `v7-mission-ui-live-e2e` | `SHALL_V7_MISSION_UI_E2E` | 1 | 1/0 | 1/0 | 7.18 | 0 |
| 71 | `v7-mobile-commands-live-e2e` | `SHALL_V7_MOBILE_COMMANDS_E2E` | 1 | 1/0 | 1/0 | 2.51 | 0 |
| 72 | `v7-mobile-transport-live-e2e` | `SHALL_V7_MOBILE_E2E` | 1 | 1/0 | 1/0 | 14.48 | 0 |
| 73 | `v7-p007-readiness-independent` | `SHALL_V7_P007_READINESS_INDEPENDENT_UI` | 1 | 1/0 | 8/0 | 6.72 | 0 |
| 74 | `v7-p007-readiness-live-e2e` | `SHALL_V7_P007_READINESS_UI_E2E` | 1 | 0/1 | 0/1 | 8.66 | 1 |
| 75 | `v7-p012-qualification-ui-live-e2e` | `SHALL_V7_P012_QUALIFICATION_UI_E2E` | 1 | 0/1 | 0/1 | 30.19 | 1 |
| 76 | `v7-p106-plugin-health-live-e2e` | `SHALL_V7_P106_PLUGIN_HEALTH_E2E` | 1 | 1/0 | 1/0 | 8.37 | 0 |
| 77 | `v7-perf-targets` | `SHALL_V7_PERF_TARGETS_E2` | 1 | 1/0 | 1/0 | 6.52 | 0 |
| 78 | `v7-remote-ui-live-e2e` | `SHALL_V7_REMOTE_UI_E2E` | 1 | 1/0 | 1/0 | 7.38 | 0 |
| 79 | `v7-routing-ui-live-e2e` | `SHALL_V7_ROUTING_UI_E2E` | 1 | 1/0 | 1/0 | 12.56 | 0 |
| 80 | `v7-schedules-ui-live-e2e` | `SHALL_V7_SCHEDULES_UI_E2E` | 1 | 1/0 | 1/0 | 6.38 | 0 |
| 81 | `vanthor-visual-a11y-acceptance` | `SHALL_VANTHOR_VISUAL_A11Y` | 1 | 1/0 | 12/0 | 32.91 | 0 |

Totals: **94 targets → 63 pass / 31 fail / 0 skip**; **290 top-level tests → 259 pass / 31 fail / 0 skip**; sum wall time ~1082 s.
The two files rerun to test determinism (`v64-switch-live-e2e`, `v7-p012-qualification-ui-live-e2e`) - both failed identically on rerun; the JSON keeps the rerun numbers.

## 5. Exclusions and safety review

**Excluded: 0.** Every one of the 94 entries was run. Source review of all 81 files found no real call to `/usr/bin/security`, Keychain APIs, codesign/notarytool, real providers/Ollama, external network, a physical phone, or Windows. Files that mention those terms do so in comments or use the sanctioned seams:

- provider/connection UI tests: injected per-account **memory vault** seam, not the login Keychain; loopback OAuth provider only (`v64-provider-ui-live-e2e`, `v65-connections-live-e2e`).
- `v65-models-live-e2e`: injected `ollamaRuntime` + fake `modelInstallerSpawn` (no real Ollama/model download; endpoint is `http://127.0.0.1:11434` in the fake state).
- all auth flows: loopback test IdP + synthetic `SHALL_GOOGLE_CLIENT_SECRET` test-only values (cleared per test); no vendor network.
- mobile tests: Chromium viewport emulation only (`v7-mobile-*`, `v10-ux-mobile-polish`, etc.).
- update tests: fresh `mkdtemp` managed install/source roots only (`SHALL_UPDATE_ROOT` points into tmp); no `/Applications`, no real installed app.
- `execFileSync` in the suite is `git` only (e.g. provenance `git rev-parse HEAD`, plugin-health temp git repo); no codesign/security CLI.

## 6. Integrity and cleanup

- `git status --short` is clean except the two **new** files (this report + JSON). No tracked evidence, product, test, pin or R01 file changed.
- No test child processes remained after the runs; no `shall-*` temp directory remained under the host TMPDIR; no Playwright profile/artifact directory was created today by this lane (all profiles were removed by the tests). `/tmp/w761` was removed after the JSON was generated; runner TAP logs were temp-only.
- Every test used a temp SQLite/dataDir, loopback `127.0.0.1`, dynamic port 0 (tests themselves use reserveLoopbackPort or `serve(..., port: 0)`), and synthetic data.
- The worktree `node_modules` is ignored; the shared lockfile hash stayed identical.

## 7. Next lane (priority order)

1. **W761-F1** — fix light-theme green/orange badge contrast (probably lower the surface-mix percentage or adjust the status colour tokens for `#DADCE5`); rerun the three provenance files, the two P108 validation files, and `v10-help-hooks-remaining`. 5 target tests.
2. **W761-F2/F3** — gate `loadSettingsAccountSecurity()` for auth-unconfigured/signed-out local mode and gate `loadWorkspaceTree()` with `ownerOnlyUiAllowed()`; rerun `v64-repair-live-e2e`, `v64-bundle-ui`, `v65-a11y-matrix`, `v64-provider-ui-live-e2e`.
3. **W761-F4/F5** — focused DOM/state capture: duplicate B user bubble (`v64-switch-live-e2e`) and qualification observe DOM not updating (`v7-p012-qualification-ui-live-e2e`).
4. **Refresh stale browser-E2E fixtures** (report-only here): workspace-tree selectors + `.wt-scope-label` label selector (F6); rebrand token/accent/ratio assertions (F7); help source 1.4.6 / inventory 1045 / contextual wording (F8); exclude `[data-help-trigger]` buttons from PWR counts (F9); inject `updateSigningTrust` (F10); seed a budget limit for readiness (F11); relax branch gate or rerun on author branch (F12).
5. **W761-F13** — inspect F1-opened Help Center and whitespace-only `#help-id` path after fixes.

---

### Appendix — per-test classification pointers

The JSON `items[]` has one row for each of the 94 w747 ids with `status`, `durationMs`, `bucket`, `findingId`, `failureCause`, and the full TAP `error` text (trimmed). `perTest[]` has all 290 top-level TAP checks (name/file/status/durationMs/targetId/error). `runGroups[]` has file, gate env, exit code, elapsed seconds, runner summary and command. `findings[]` carries the consolidated causes and next actions.

*Report-only worker: nothing here was fixed; all findings are OPEN. Evidence labels: EXECUTED, PASSED_TEST, FAILED_TEST, UNVERIFIED (product fixes).*
