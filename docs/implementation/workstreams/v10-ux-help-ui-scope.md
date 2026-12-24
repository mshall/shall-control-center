# V10 UX-HELP-UI-SCOPE — wire the helpRuntime scoped search + context lookup into the Help Center UI (w695)

**Status:** BUILT · FOCUSED TESTS GREEN EXCEPT 4 STALE v3-client HASH PINS (not edited) · LIVE SYNTHETIC LOOPBACK PASS 71/71 · w699 LIVE A11Y PASS_WITH_FINDINGS (69/69, 4 fixed on top) · Help review state unchanged (RED)
**Task:** UX-HELP-UI-SCOPE · **Worker:** w695-help-ui-scope
**Branch:** `swarm/help-ui-scope` · **Base / verified start:** `1b20f10ffc3e042dc0e9b7a00949055cf0ff883b`
**Worktree:** `.worktrees/worker-695-help-ui-scope` · **As of:** 2026-12-24 (Asia/Dubai)

> **Headline:** the w667/w675 runtime capabilities (`/api/v1/help/context`, scoped `/api/v1/help/search`) now actually drive the v3-client Help Center. A contextual `?` open calls `GET /api/v1/help/context` with the current `helpId` (and a `screen` only when the article is verified for the current route) and renders the localized article/section/deep-link from that answer first. Help search in that session sends `helpId`/`screen`; a visible scope bar has **Search all help** to clear it. Unknown/invalid scopes fail closed with an explicit message; failures are retryable. Help source, helpRuntime, CSS, help JSON, pins, ledger, R01/R02 are untouched.

## 1. Files changed (final set)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | Help Center UI only (inside the existing Help block): new i18n strings (EN+AR) for scope/error/empty states; `HELP_UI_STATE.scope/contextData/contextError/contextLoading/contextSeq`; `helpScopeForHelpId` (verified screen only), `helpScopeParams` (URLSearchParams), `helpScopeBarHtml`; `helpContextualHtml` now renders the runtime match section/deep link first and keeps the embedded answer below; `helpContextErrorHtml`; `loadHelpContext`; `helpClearScope`; scoped search params; scope echo fail-closed check (`help/scope-missing`, `help/scope-mismatch`); invalid/empty scope states; retry/clear-scope buttons; stack/back saves+restores scope+context data; close/home resets them; context request is only made when a loaded Help data session exists. |
| `apps/local-runtime/test/v10-help-ui-scope-wiring.test.js` | **New** focused deterministic VM suite (13 tests: 9 original + 4 w699 follow-up regressions F1/F2/F2-empty/F3): real helpRuntime via in-process fetch stand-in; no server/socket. |
| `apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | Test-only: the audit counts the Help block `api()` call sites; 4 → 5 and asserts the new site is the read-only `/api/v1/help/context?` route. Nothing weakened. |
| `apps/local-runtime/test/v10-help-ui-wire.test.js` | Live harness maintenance only: stale expectations 26 → 30 home/nav articles and search total 14 → 21 (current v1.4.6 help source / w667 content; harness failed there on the base before what this slice changed). Added two w695 screenshots (contextual card at 390 px and dark theme) in the same harness. No assertion removed/loosened. |
| `apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | Live audit route allowlist: the four read-only help routes → the five now read (adds `/api/v1/help/context`); check key renamed `onlyReadOnlyHelpRoutesWereCalled`. Not run live in this slice (see limits). |
| `reports/evidence/v10-help-ui-scope/w695-help-ui-wire-live.json` | Live synthetic loopback evidence: 71/71 checks, 17 screenshots listed, help paths hit include `/api/v1/help/context`, no external origin. |
| `reports/evidence/v10-help-ui-scope/screenshots/` | 17 PNGs from the same harness, incl. contextual light desktop, contextual 390 px mobile, contextual dark theme. |
| `docs/implementation/workstreams/v10-ux-help-ui-scope.md` | This handoff. |

**Explicitly not touched:** `helpRuntime.js`, help JSON (`docs/help/shall-help.v1.json`), CSS (`v3-style.css`), `helpCenter.js`/bundle/contextual registry, `workspace*`, `rich*`, `promptQueue*`, R01/R02, ledger, pins/evidence from other workstreams, package files, workflows, credentials/Keychain/live data.

## 2. UI behaviour

- **Contextual `?` / `#help-id=` open:** `openHelpCenter({helpId})` loads status+bundle, then `GET /api/v1/help/context?helpId=<id>&locale=<en|ar>[&screen=<verified screen>]`. `openHelpContextual` (Help already open, loaded) does the same. The contextual card renders, in order: localized title, the runtime match block (localized article title, section heading, section text, deep link), then the existing embedded quick answer/ref so the pre-existing selectors and clear/read-only boundary stay. `Read the exact article section` uses the match `deepLink` and lands on `help-section-<slug>-<anchor>` as `is-active`; Back restores the contextual card with its scope/data.
- **Screen filter:** only the exact current `state.view` (plus `code-files` → `files`) when the contextual article's `screens` from the loaded bundle contains it. A guessed/unknown screen is never sent; otherwise only `helpId` is sent. Live evidence includes both `helpId`-only and `helpId+screen=settings` calls.
- **Scoped search:** in the same Help session `helpRunSearch` adds `helpId`/`screen` (URLSearchParams-encoded, so `&`, `=`, spaces are safe). An unscoped open (header, F1, palette) adds none, exactly the old request.
- **Scope bar:** rendered in the searchbar while a scope is active (`role="group"`, readable text `Search is limited to this context · Scope: helpId … screen …`) with **Search all help** (`data-help-scope-clear`). Clearing re-runs the current query unscoped; focus goes to the search input; the bar disappears. Empty/invalid contextual states also offer Search all help.
- **Fail closed:** a scoped search response must echo the requested scope; missing/mismatched echo throws a visible retryable error and shows no rows. `scope.invalid` renders a dedicated "This help scope is not valid" alert with invalid keys and a clear-scope button. Valid-but-unknown scope → "No help in this scope … not widened to all help", no unscoped suggestions. Unknown context helpId → empty state with clear-scope, no automatic unscoped search. A supplied-invalid context scope → `data-help-scope-invalid`, invalid keys, no widening.
- **Fetch errors:** context 503/network failure sets `contextError` and renders a `role="alert"` block with HTTP/code/reason, remedy, **Retry** (`data-help-retry-context`) and **Search all help**; embedded answer remains visible below. Search 503 renders the existing retryable search alert and no rows. Retry in the same scope works.
- **Safe HTML/RTL/a11y:** all match/section/deep-link/error/invalid-key text goes through the existing `esc()`; no raw runtime string becomes markup. `dir="auto"` for localized text, `dir="ltr"` for ids/deep links; dialog still sets dir/lang. Announcement via `helpAnnounce` on load/empty; focus returns to the title after a late context load (and to the error alert on failure); the scope clear button is a labelled native button inside the existing dialog.
- **Local-only fallback:** the two client-embedded extras not in `interactiveEntries` (`approvals.action-required`, `schedules.executor`) still show their local answer with an explicit "runtime context lookup returned no registry match… did not widen" note; no fake match is rendered.

## 3. New focused tests — `v10-help-ui-scope-wiring.test.js` (13/13 pass)

Deterministic Node VM of the real v3-client Help block; `fetch` is an in-process stand-in calling the real `createHelpRuntime()` functions (the same code the Hono routes call). No socket, browser, Keychain, credentials or external origin.

| Test | Covers |
| --- | --- |
| HELP-SCOPE-01 | contextual open calls GET `/help/context` with `helpId=queue.send-now` + verified `screen=queue`; localized section heading/body/deep link rendered before the embedded summary; GET-only, local-relative; legacy selectors preserved. |
| HELP-SCOPE-02 | current view `chat` for `queue-actions` is not sent as screen; helpId alone resolves. |
| HELP-SCOPE-03 | scoped search URL: `q/locale/limit/helpId/screen`; hostile `a&b=c d/e?f` helpId encoded and decoded exactly; unknown valid scope = scoped empty not unscoped rows; normal unscoped search has no extra params/context call/scope bar. |
| HELP-SCOPE-04 | deep link opens `/help/article?slug=queue-actions&locale=en` with `activeAnchor=send-now` and the target section class; Back restores contextual view + scope + loaded context data; unscoped search/back still works. |
| HELP-SCOPE-05 | clear scope re-runs the same query with no helpId/screen, scope null, no scope echo/bar, stays in search. |
| HELP-SCOPE-06 | unknown context helpId empty + no fallback search; scoped search zero uses scoped empty without recovery chips; invalid search scope (`scope.invalid`) alert; invalid context scope alert. |
| HELP-SCOPE-07 | context 503 graceful + escaped message + retry succeeds; search 503 graceful + retry succeeds in same scope; no widening while failing. |
| HELP-SCOPE-08 | injected `<img>/<script>/<b onmouseover>` in title/articleTitle/section/deepLink/invalidKeys all escaped, no raw tags; deep-link attribute fully escaped. |
| HELP-SCOPE-09 | embedded-only helpId keeps local answer with explicit no-match note; source identity 30/101 unchanged; HELP_CONTEXTUAL exactly the 101 pure-registry ids; Help block has no external URL, no raw `fetch`, no mutating helper, only the five `/api/v1/help/*` GET call sites; no new `data-help-trigger`/`data-help-id` in the contextual markup. |
| HELP-SCOPE-10 | **w699 F2**: invalid contextual scope → Search all help resets view/context/scope to normal unscoped Help home (no stale alert), then an unscoped search works with no helpId/screen params. |
| HELP-SCOPE-11 | **w699 F2-empty**: unknown contextual helpId empty state → Search all help resets context to home; unscoped search returns rows; a second clear is a harmless no-op. |
| HELP-SCOPE-12 | **w699 F1**: clearing scope with an active query re-runs the unscoped search and restores `document.activeElement` to `#v3-help-search`; contextual Search all help also focuses it. |
| HELP-SCOPE-13 | **w699 F3**: whitespace-only `#help-id=%20%20` (and direct whitespace helpId/contextual calls) normalizes to a non-loading unscoped home; no `/context` request; no data + not loading is never a loading loop. |

```
node --test apps/local-runtime/test/v10-help-ui-scope-wiring.test.js   → 13 tests · 13 pass · 0 fail
```

## 4. Verification

```
# focused V10 help/UI/a11y suites (incl. new file; live opt-in tests skipped by default)
cd apps/local-runtime && node --test test/v10-help*.test.js test/v10-h0*.test.js test/v10-ux-help-search*.test.js
→ 186 tests · 171 pass · 4 fail · 11 skipped
# the 4 failures are the pre-existing evidence pins that still record the PRE-change v3-client hash/size:
#   v10-h08-help-ui-inventory-validation.test.js  SW-527 validation evidence — v3ClientSha256
#   v10-help-new-ui-triggers.test.js             SW-527 pins — v3ClientSha256
#   v10-help-pwr-v145-independent.test.js        AUDIT-01 (client byte count 2847906 → 2865675)
#   v10-help-pwr-v145-independent.test.js        AUDIT-09 (v3ClientSha256)
# They are intentionally NOT refreshed: assignment says do not edit pins/evidence.
# Final client sha256 (after w699 follow-up) 906baa7656529a7c60d96d847ea0c17a46411fb2b8e4ebf3f2c827972f5c4f36, 2865675 bytes (base was 7a472df9… / 2847906 bytes).
node --check apps/local-runtime/src/v3-client.js      → OK
node scripts/secret-scan.mjs                           → passed: 2431 tracked text files, 0 findings (includes untracked via --others)
git diff --check                                       → clean
```

### Live synthetic loopback evidence (one harness, closed)

`SHALL_V10_HELP_UI_LIVE=1` + `SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core`
ran `apps/local-runtime/test/v10-help-ui-wire.test.js`: temp dataDir, temp SQLite, loopback test IdP only,
synthetic owner/project/goal/prompt, scheduler off. No real Google/auth/Keychain/live data/network/deploy.

```
node --test --test-reporter=spec test/v10-help-ui-wire.test.js
→ 6 tests · 6 pass · 0 fail   (live part 71/71 checks, ~19.5 s)
evidence → reports/evidence/v10-help-ui-scope/w695-help-ui-wire-live.json   (ok:true, 71/71)
helpPathsHit → help/status, help/bundle, help/search, help/article, help/context
help/context calls captured:
  helpId=settings.permissions.mode&locale=en
  helpId=chat.model&locale=en
  helpId=queue.send-now&locale=en
  helpId=settings.permissions.full-admin&locale=en&screen=settings
17 screenshots → reports/evidence/v10-help-ui-scope/screenshots/
  contextual: 04 desktop light, 05 mobile 390, 06 dark; plus article/queue/deep-link/503/403/mobile/dark etc.
```

The loopback runtime Server, IdP, Chromium, context and temp dirs are closed/removed in the harness `finally`.
A11y live Chromium audit was NOT run in this slice (at most one live loopback harness budget); only its
route allow-list was updated for the new read-only GET `/context`. Default a11y calibration test ran in the focused suites above.

## 5. Limits / follow-ups

- **4 stale evidence pins fail** until the lead/owner refreshes the v3-client SHA/byte pins (the assignment forbade editing pins). No product test failed; the other 171 focused tests (including all 13 new ones) pass.
- **27 other tests outside the help glob may also pin v3-client SHA** (e.g. `v10-pwr-readonly-ui`, `v10-p108-*-ui-validation`, `v10-qa01-*`, `v65-a11y-matrix`) — not run; plan a pin refresh in integration.
- **Not a human/VoiceOver accessibility certification**; automated DOM + existing a11y calibration only. A11y live Chromium run not executed here (harness allowlist updated but unverified live).
- **No help content / helpId / hook / review state change.** Help stays `reviewed:false`, 18 critical pending, RED, unreviewed; no claim of review/release.
- **No CSS change:** the new scope bar and resolved section use existing classes (`help-search-filters`, `help-context-*`, `help-state-actions`) and inline semantics; visual evidence is the 3 contextual screenshots. No dedicated visual regression diff was taken.
- Back restores a pushed view's own scope/context snapshot (by design, Back returns to the scoped context even after a clear in a later search view). Clearing scope while staying in the current search re-runs unscoped as described.
- Scope `screen` only reaches the request when the article is tagged for the current route; a route not tagged (or an unknown helpId) sends helpId only / fails closed as above.
- No external origins; all help requests are relative `/api/v1/help/*` GET via the shared `api()` wrapper; live evidence help paths contain only those five routes.


## 6. w699 independent live a11y follow-up (fix commit on top of 768e53f5)

w699 returned PASS_WITH_FINDINGS for 768e53f5: 69/69 live checks, 4 findings. All four are fixed in `v3-client.js` only, on top of the prior commit; no audit file, evidence pin, R01 or ledger was edited. Regressions: HELP-SCOPE-10..13 above (new suite 13/13 pass; focused suites 186 tests · 171 pass · 4 fail (same stale v3-client pins) · 11 skipped).

| w699 finding | Fix |
| --- | --- |
| **F2 Medium** invalid contextual scope `Search all help` only nulled `scope` — invalid alert stayed, scope bar vanished, remaining clear buttons inert | `helpClearScope` is now async and scope-aware of the view: from a `contextual` view (invalid, empty, error, ready) it calls `helpGoHome()` first — clearing contextual/contextData/contextError/contextLoading, stack, query, scope — then, if a query existed, re-runs it unscoped; otherwise shows normal Help home with the search input focused. No scope-less invalid card or inert control can remain. |
| **F2-empty Medium** same dead-end after unknown `#help-id=` empty state | Same `helpClearScope` reset; HELP-SCOPE-11 proves a normal unscoped search then returns the real corpus and a second clear is a no-op. |
| **F1 Low** clear scope with active query worked but focus fell to BODY | After `await helpRunSearch(query)` the clear path now calls `helpFocus('#v3-help-search')`; the contextual reset path also focuses the search input after `helpGoHome()`. HELP-SCOPE-12 installs a focus stub and asserts `document.activeElement.id === 'v3-help-search'`. |
| **F3 Low** whitespace-only `#help-id=%20%20` left a forever `loading` contextual state (no /context, no error/Retry) | `openHelpCenter`/`openHelpContextual` trim the helpId; a trimmed-empty id is treated as "no contextual id" (plain unscoped Help home; if Help open, go home + focus search). `loadHelpContext('')` clears loading and refreshes, and `helpContextualHtml` only shows `loading` when `contextLoading` is true (otherwise safe empty). HELP-SCOPE-13 covers hash + direct whitespace + loading fallback. |

Post-fix client sha256 `906baa7656529a7c60d96d847ea0c17a46411fb2b8e4ebf3f2c827972f5c4f36`, 2865675 bytes.
