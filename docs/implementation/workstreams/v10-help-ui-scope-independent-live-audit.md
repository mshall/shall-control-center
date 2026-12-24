# V10 UX-HELP-UI-SCOPE — independent live audit (w699 / HELP-UI-LIVE-AUDIT)

**Status:** PASS_WITH_FINDINGS · INDEPENDENT AUDIT ONLY · no product source edited · Help remains `reviewed:false` / 18 pending / coverage RED
**Task:** HELP-UI-LIVE-AUDIT · **Worker:** w699-help-ui-a11y
**Branch:** `swarm/help-ui-live-audit` · **Worktree:** `.worktrees/worker-699-help-ui-a11y`
**Audited candidate:** `314e0471cd92708639e2bb4819e7040c747de2a8` (current local L4-green candidate)
**Audited slice:** w695 UX-HELP-UI-SCOPE (commit `768e53f5`) — Help UI scope wiring in `apps/local-runtime/src/v3-client.js`
**As of:** 2026-12-24 (Asia/Dubai)

> **Verdict: PASS_WITH_FINDINGS.** The live Chromium audit ran to completion: **69/69 checks passed**, **4 findings** (**2 medium, 2 low**), **21 screenshots**. The main w695 scope wiring (context lookup, localized section first, scope bar, scoped search, fail-closed echoes, retry, RTL/mobile/dark, XSS escaping, read-only GET/no external origin, honesty) is verified live. The findings are report-only: this audit changed no product code, existing test, pin, evidence file or R01.

## 1. New files only

| File | Purpose |
| --- | --- |
| `apps/local-runtime/test/v10-help-ui-scope-independent-live-audit.test.js` | New independent audit test: always-on pure source-facts test (`W699-SCOPE-STATIC`) + opt-in real Chromium synthetic-loopback live audit (`W699-SCOPE-LIVE`) |
| `reports/evidence/v10-help-ui-scope-independent-live-audit/audit.json` | Full evidence: 69-checks log, findings, request list, layout measurements, ARIA/focus reads, verdict |
| `reports/evidence/v10-help-ui-scope-independent-live-audit/screenshots/` | 21 PNGs from the final run (listed in `audit.json.screenshots`; directory set equals the listed set) |
| `docs/implementation/workstreams/v10-help-ui-scope-independent-live-audit.md` | This report |

Explicitly **not** touched: `apps/local-runtime/src/v3-client.js`, `helpRuntime.js`, help source/content, CSS, `helpCenter.js`/bundle, any existing test, any pin/evidence from other workstreams, R01/R02, workflow files, package files.

## 2. Verification method

Final run (one harness/server/browser, left a clean temp dir and closed server, IdP, browser, context, page and DB):

```
SHALL_V10_HELP_UI_SCOPE_AUDIT_LIVE=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test --test-reporter=spec apps/local-runtime/test/v10-help-ui-scope-independent-live-audit.test.js
→ 2 tests · 2 pass · 0 fail  (live part 69/69 checks, ~20 s)
```

- Real headless **Chromium 161.0.8219.4**, real v3-client Help block, real read-only `helpRuntime` routes.
- Temp dataDir + temp SQLite (real migrations), scheduler off, one synthetic project row, synthetic owner signed in through the **gated loopback test IdP** only. No real Google/account/model/network/deploy, no Keychain/credentials/live data.
- No goal/prompt seeded (not needed for this scope audit; keeps background queue polling out of the focus measurements).
- Default (no env) run: `1 pass · 1 skipped` (the live test is opt-in and skipped).
- The only loopback origins allowed were the app origin and the synthetic IdP origin (both `http://127.0.0.1:<port>`); any other origin was collected as `externalRequests`. **0 external origins.**

Focused keychain-free Help suites (same final tree, one command):

```
cd apps/local-runtime && node --test --test-reporter=spec \
  test/v10-help*.test.js test/v10-h0*.test.js test/v10-ux-help-search*.test.js
→ 184 tests · 172 pass · 0 fail · 12 skipped (opt-in live) · ~26 s
```

Also: `node scripts/secret-scan.mjs` → passed (current tree incl. untracked), 0 findings; `git diff --check` → clean (and `--cached --check` after staging). No `npm test`, no GitHub Actions/dispatch/polling, no push/PR/merge/fetch.

## 3. What the final live run verified

| Requirement | Live evidence (checks in `audit.json.checkLog`) |
| --- | --- |
| Contextual `?` opens `/api/v1/help/context` with the current helpId | Chat view `settings.permissions.mode`: **one** GET `/api/v1/help/context?helpId=settings.permissions.mode&locale=en`, **no `screen`** (the article is not tagged `chat`). Settings view `settings.permissions.full-admin`: GET `?helpId=settings.permissions.full-admin&locale=en&screen=settings`. |
| Localized article/section/deep-link first | Ready state `data-help-context-state="ready"`; `resolved.compareDocumentPosition(answer) & FOLLOWING` proves the runtime block is before `.help-context-answer`. Runtime-made section heading/text, article title and deep link equal the `/context` response: EN `The three permission modes` / `full-admin-access#what` (chat) and `Hard boundaries that remain` / `full-admin-access#boundaries` (settings); h2 = pure-answer title (`Permission mode` / `Full Admin hard boundaries`). AR: h2 `حدود الوصول الكامل Admin`, runtime article title/section from AR `/context`, deep link unchanged. |
| Deep link / Back / Escape | `[data-help-context-article]` → article `full-admin-access`, target section `what` with DOM id `help-section-full-admin-access-what` focused; hash decodes to `help=full-admin-access#what`. Back → contextual ready restored with its scope/data and **no extra `/context` request**; focus `v3-help-title` inside the dialog. Escape → host hidden, `innerHTML.length===0`, app inert released, focus back on the exact composer `?` trigger `settings.permissions.mode` (and after another flow, on `settings.permissions.full-admin`). |
| Scope bar + clear scope | Bar `[data-help-scope="1"]` has `role="group"`, aria-label `Scope` (AR `النطاق`), `data-help-scope-help-id`, `data-help-scope-screen`, visible native button text `Search all help` (AR `ابحث في كل المساعدة`); chat bar has helpId only and no `screen` text. Scoped search `q=admin&locale=en&limit=8&helpId=settings.permissions.full-admin&screen=settings` → runtime total 1 (unscoped 3); UI total 1, one row whose link/title equal the runtime scoped result; focus stays in `#v3-help-search`. Clear → one unscoped request `q=admin&locale=en&limit=8` (no helpId/screen), total 3, scope bar gone, view stays search; MutationObserver saw `Scope cleared — searching all help` then `3 results for admin` in `#v3-help-announce`. AR scoped search at 390 → runtime total 1, Arabic title row matches runtime, both scope params sent. |
| Fail closed: invalid / mismatch / unknown (search) | Intercepted scoped search with the real body but **no `scope`** → `[data-help-search-error]` code `help/scope-missing`, role alert, message `…did not include its scope…`, zero rows, no results list, Retry present, scope bar kept. **Mismatch** echo (`helpId`, `screen` changed) → code `help/scope-mismatch`, message `…did not confirm the requested scope…`, zero rows; Retry (same scope) → scoped total 1 restored. **Invalid** echo → `[data-help-scope-invalid]`, role alert, `This help scope is not valid`, invalid key `helpId` shown, zero rows, clear offered; clear → unscoped query `settings` results. Unknown+hostile helpId via real `#help-id=` load → `/context` empty, no auto `/help/search`, scoped search `[data-help-empty-scope="1"]`, 0 rows, 0 recovery chips, no widened list. |
| Context errors / 503 + retry | Context 503 (intercepted once) → `[data-help-context-error]` `data-help-error-status=503`, code `help/source-unavailable`, reason `source-missing`, role alert, **focused** (`tabindex=-1`), embedded answer still present, no invented match, scope bar kept, retry offered, announcer `aria-live=assertive` + `role=alert`. Retry → 2nd request same helpId/screen, ready section `full-admin-access#boundaries`, focus back on `#help-context-title`, announcer back to polite. Search 503 once → role alert `Search failed`, status 503, code, zero rows, scope kept, Retry; Retry in same scope (`grant`) recovered rows. Invalid-scope `/context` echo → `data-help-context-state="invalid"`, role alert, invalid key shown, no invented match, embedded answer + clear offered. |
| Contextual `?` / scope do not mutate | All 54 help requests are `GET`; all five paths exercised (status, bundle, search, article, context; 15 context + 15 search). No non-GET request after help usage started. The context data is read-only text; the composer `?` never changes the control. |
| Keyboard / focus trap / names / live regions | Dialog: `role=dialog`, `aria-modal=true`, labelled by `Help Center`, `aria-describedby` target exists, `#v3-app.inert === true`, page background other focusables stay inside the dialog. **Delayed `/context`** (700 ms) → loading state `data-help-context-state="loading"`, h2 = localized pure-answer title, loading note role `status`; when the late answer arrives activeElement is `#help-context-title`. Error → activeElement is the error alert; retry → context title. **Tab**: 37 visible stops; sequence starts 35,36 then wraps to 0..36 (all stops covered, every active element inside the dialog); **Shift+Tab** from last → 35, focus first then Shift+Tab → wraps to 36 (last). Escape after cycle → exact settings trigger, focus no longer in dialog. Search input has a label, category has a label, scope clear is a named native button; loaded announcement is in `#v3-help-announce` role=status aria-live=polite (localized in AR). |
| AR RTL | Request `…&locale=ar&screen=settings`; host `dir=rtl` `lang=ar`; localized h2 (`…حدود الوصول الكامل Admin`), runtime article title/section from AR `/context`; section heading/text `dir=auto`, scope code/deep-link code `dir=ltr`; scope aria-label and clear label Arabic, computed direction rtl; announcement Arabic in polite live region. |
| 390px mobile + light/dark, no overflow/clipping | Layouts measured in EN 390 light (contextual), AR 390 light (contextual + scoped results), AR desktop 1440, AR 390 dark (scoped results): `documentElement.scrollWidth === clientWidth` (390/390; 1440/1440), dialog rect exactly 0..390 × 0..844 at 390, `#v3-help-content`/scope box/`dialog` scrollWidth === clientWidth, 0 visible elements outside the viewport (dialog query, width>0/height>0, display not none), 0 clipped text boxes (overflow hidden/clip with scrollWidth>clientWidth). Dark toggles dialog surface `rgb(255,253,248)` → `rgb(33,30,26)` at 390 with the same zero overflow/clipping. Honesty stays reviewed:false / 18 pending / red / not packaged in AR+dark. |
| No XSS (live) | Intercepted real `/context` body with hostile `articleTitle`, `section.heading`, `section.text`, `deepLink` (`<img onerror>`, `<script>`, `<b onmouseover>`): all rendered as literal text (textContent equals payload), no `<img>`/`<script>` created in Help Center, `window.__w699Xss` undefined, data/attribute values equal the hostile deep-link string. Hostile `#help-id=<img src=x onerror=window.__w699HashXss=1>` → scope `code.textContent` equals the literal id, 0 img/script, hash flag undefined. |
| No external origins / no external DOM refs | `externalRequests = []` over the whole session (allowed loopback app + synthetic IdP); Help Center has 0 external `href/src` refs and 0 `script/iframe/link/object/embed` elements. |
| Unreviewed honesty | Live `/api/v1/help/status` → `reviewed:false`, `pendingReview:18`, `coverageStatus:'red'`, `offlinePackaged:false`, equal to the DOM attrs/visible copy (`Unreviewed baseline`, `18 critical articles pending review`, `Coverage red`, `Not offline-packaged`); no `fully reviewed` text. AR honesty also `reviewed:false/18/red/false`. |
| Hygiene | 0 uncaught page errors, 0 unexpected console errors (expected: injected 503s; pre-existing `GET /api/v1/updates/status` 503). Help host cleared (`innerHTML` length 0) after final close. |

## 4. Findings (reported to Lead; **not fixed** — no product edits)

### W699-SCOPE-AUDIT-F1 — low — clearing scope with an active query drops focus to `<body>`

**Scenario:** Settings contextual scope; query `admin`, scoped results showing; click scope-bar **Search all help**.
**Observed:** unscoped search ran and unscoped total 3 rendered, bar removed — but `document.activeElement` was `BODY` (`activeId:null`, `activeIsSearch:false`), not `#v3-help-search`. The bar's clear button was inside the scope host that `helpRefresh()` replaces (`apps/local-runtime/src/v3-client.js:32328-32329`); the query branch of `helpClearScope()` does `return helpRunSearch(query)` without a focus call (`apps/local-runtime/src/v3-client.js:32681-32691`). The no-query branch does call `helpFocus('#v3-help-search')`.
**Expected:** `docs/implementation/workstreams/v10-ux-help-ui-scope.md` states: “Clearing re-runs the current query unscoped; focus goes to the search input; the bar disappears.”
**Remedy:** after the clear-scope query branch (or directly after refresh), call `helpFocus('#v3-help-search')`.
**Evidence:** `audit.json.sections.clearScopeAfterQuery.ui` (`activeTag:"BODY"`, `activeId:null`, `activeIsSearch:false`), check `clearScopeRerunsSameQueryUnscopedAndRemovesScopeBar` (functional part passes), screenshot `w699-help-scope-audit-07-scope-cleared-unscoped-en.png`.

### W699-SCOPE-AUDIT-F2 — medium — contextual invalid-scope “Search all help” only nulls the scope; alert remains and the remaining clear button is inert

**Scenario:** `/context` returns `scopeInvalid:true`; card shows the invalid alert with **Search all help** (`data-help-scope-clear`); click it.
**Observed:** `scope=null`; scope bar disappears; dialog **stays `data-help-context-state="invalid"`** with the same invalid block; one `data-help-scope-clear` button remains (inside the contextual card) but a second click changes nothing and issues no request — `helpClearScope()` returns early once `!s.scope` (`32681-32691`). The invalid branch keeps rendering while `contextData.scopeInvalid` is true (`32238-32245`). Remedy was not run by this audit.
**Expected:** a button labelled **Search all help** should lead to a usable all-help state (home or unscoped search), not an invalid scoped card with a dead button.
**Remedy:** when clearing scope from contextual invalid/empty/error with no query, leave the contextual view and reset `contextData`/`contextError` (or rerun an unscoped search if a query is non-empty), then focus the search input/dialog title. Do not leave an in-context `data-help-scope-clear` that early-returns.
**Evidence:** `audit.json.sections.contextInvalidScopeClear.afterFirstClick/.afterSecondClick`, checks `invalidContextScopeShowsExplicitAlertWithKeysAndNoInventedMatch` + `clearingScopeFromEmptyContext…`, screenshot `w699-help-scope-audit-14-context-invalid-scope-alert-en.png`.

### W699-SCOPE-AUDIT-F2-empty — medium — contextual empty “Search all help” only removes the bar; empty card and inert button remain

**Scenario:** unknown valid helpId via `#help-id=` → `data-help-context-state="empty"`; click **Search all help** with an empty query.
**Observed:** `scope=null`, scope bar gone, but the “No help topic is mapped…” empty block stays (`state:"empty"`, `emptyBlock:true`, `clearButtons:1`, focus `v3-help-search`); calling the remaining clear button again is a no-op until a query is typed. Same lines: `helpClearScope()` (`32681-32691`) only nulls scope and refreshes when query is empty; empty branch (`32230-32237`) keeps rendering from unchanged `contextData`.
**Expected:** the action labelled **Search all help** should present unscoped all-help content (home or unscoped search), not an empty scoped card with a dead button.
**Remedy:** same as F2 (reset contextual state / go home or unscoped search on clear), focus search input.
**Evidence:** `audit.json.sections.unknownContextAfterClear`, screenshot `w699-help-scope-audit-15-unknown-help-id-empty-fail-closed.png`.

### W699-SCOPE-AUDIT-F3 — low — whitespace-only `#help-id=` lands in permanent “loading” with no request, error or Retry

**Scenario:** `…&audit=blank#help-id=%20%20`.
**Observed:** after 1.5 s `data-help-context-state="loading"`, loading note visible (AR because locale persisted), no scope bar, no error, no Retry, **0 new `/context` requests**. `helpScopeForHelpId` trims the blank id to null (`31917-31920`), `openHelpCenter` sets `contextLoading=true` for any truthy helpId (`32822`), and `loadHelpContext` does `const id=String(helpId||'').trim(); if(!id) return;` before issuing a request or resetting `contextLoading` (`32518-32525`). `helpFocus('#help-context-title')` at the end leaves the pointer on the loading h2 `جارٍ تحميل المساعدة…`.
**Expected:** a supplied-but-invalid/blank scope fails closed with an explicit invalid state and a recovery action (as the invalid echo path does), not a stranded loading state.
**Remedy:** trim/validate the helpId before setting `contextLoading` in `openHelpCenter`; render the invalid-scope error with clear-scope (or ignore the hash open).
**Evidence:** `audit.json.sections.blankHashHelpId` (`state:"loading"`, `contextRequestsDelta:0`, `errorBlock:false`, `retryButton:false`, `scopeBar:false`), check `blankHashHelpIdObservationRecorded`.

## 5. Not counted as findings (observations)

- **Initial contextual open loading focus is on `<body>`.** After clicking an opaque `?` with Help closed, `openHelpCenter` sets `#v3-app` inert (`32828`) before the awaited `ensureHelpData()` / `loadHelpContext()` (`32832-32835`), and only then calls `helpFocus('#help-context-title')` (`32840`). The delayed-load read is `loadingUi.activeId:null, activeInDialog:false`, while the loading note role=status and embedding title are present. Once the late response lands, focus is correctly on `#help-context-title` (and Tab still enters the dialog via the trap). This is likely a pre-existing modal-open loading pattern (same shape as non-contextual home); not counted as a new w695 finding.
- **Back lands focus on the dialog title `#v3-help-title`** (inside the dialog), not the context title; the context view, scope and runtime data are restored with no refetch. Acceptable focus placement, recorded in `audit.json.sections.backToContext`.
- `httpErrors` contains the injected 503s plus the unrelated pre-existing `GET /api/v1/updates/status` 503; unexpected console errors are 0.

## 6. Evidence map (final run)

- `reports/evidence/v10-help-ui-scope-independent-live-audit/audit.json` — `verdict:PASS_WITH_FINDINGS`, `ok:true`, `counts:{checks:69,passed:69,failed:0,findings:4,screenshots:21,helpRequests:54}`, `findingsBySeverity:{medium:2,low:2}`, full `checkLog` + every `sections.*` read.
- 21 screenshots in `reports/evidence/v10-help-ui-scope-independent-live-audit/screenshots/` (`*01-context-loading-chat-en.png` … `*21-scoped-search-ar-rtl-mobile-390-dark.png`), including:
  - `04 …context-ready-settings-scoped-en.png` — scope bar with helpId+screen, localized runtime section first, embedded answer below;
  - `06 …scoped-search-en-settings.png`, `07 …scope-cleared-unscoped-en.png`;
  - `08/09/11` missing-echo, mismatch, invalid-scope fail-closed; `10 …search-503-fail-closed.png`; `12/13` context 503 error → retry; `14` context invalid scope;
  - `15/16` unknown helpId empty + scoped-empty search; `17` XSS payload escaped;
  - `18–21` AR RTL desktop, AR 390 light contextual, AR 390 scoped search light and dark.

## 7. Limits (no overclaim)

- Headless Chromium automated DOM/computed-style/keyboard evidence only — **not** a human or screen-reader (VoiceOver/NVDA) certification and **not** a WCAG conformance claim. No native WKWebView / physical device.
- AR/mobile checks cover the w695-added contextual card, scope bar and scoped search; translation completeness and WCAG 2.5.8 spacing-exception evaluation are out of scope.
- 503 and scope-echo faults are injected by browser-level interception of the real help routes; the real owner-gate/helper auth boundary stays covered by existing Help runtime tests.
- XSS is a live intercept of one `/context` payload plus a hostile `#help-id=` hash; the full field fuzz stays in the w695 VM test (`HELP-SCOPE-08`).
- Synthetic fixture only: one project row, a gated loopback test IdP owner, scheduler off. No goal/prompt/queue seeded; no real account, model, network, deploy, credential, Keychain or live data.
- **Help content stays an unreviewed baseline: `reviewed:false`, 18 critical articles pending review, coverage red, `offlinePackaged:false`.** A test pass is not review/release readiness.
- Verdict applies only to the w695 scope wiring audit. Findings are reported to the Lead and not fixed in product code.
