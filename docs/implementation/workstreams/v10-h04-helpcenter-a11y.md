# V10 H04/H05/H08 — independent Help Center accessibility audit (SW-343)

> **Status:** **BUILT · FIXTURE_TESTED · audit verdict FINDINGS — 119 checks / 105 pass / 14 fail → 6 findings (4 medium, 2 low).** Only new files: test + this handoff + evidence JSON + optional screenshots. **NO product source edits, NO merges.**
> **Branch:** `swarm/v10-h04-helpcenter-a11y-audit` · **Worktree:** `.worktrees/worker-343-helpcenter-a11y` · **Base:** `1980d84`
> **Task:** SW-343 / H04 / H05 / H08 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w343-helpcenter-a11y`
> **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, headless Chromium 161.0.8219.4, Playwright 1.66.1

**Independent audit only.** No product source was touched (`v3-client.js`, `v3-style.css`, `v3-shell.js`, `helpRuntime.js`, `app.js`, registries, manifests and existing tests are unchanged). Inputs read: `docs/implementation/workstreams/v10-h01-h04-help-ui-wire.md` (SW-330 UI), `apps/local-runtime/test/v10-help-ui-wire.test.js` (w330 tests), `docs/implementation/workstreams/v10-h05-accessibility-audit.md` + its test (w326 audit), `docs/implementation/workstreams/v10-h04-contextual-help.md` (disabled-state contract), `apps/local-runtime/src/helpRuntime.js` and the Help Center block in `apps/local-runtime/src/v3-client.js`.

---

## 1. Headline

| Area | Result | Evidence |
|---|---|---|
| Dialog semantics | **PASS** — `role=dialog`, `aria-modal=true`, `aria-labelledby` resolves to “Help Center”, `aria-describedby` resolves to the visible honesty banner | `dialogRoleDialogAriaModalResolvedAccessibleNameAndDescription` |
| Focus on open | **PASS** — focus moves to `#v3-help-title` inside the dialog | `focusMovedInsideDialogToTitle` |
| App inert | **PARTIAL** — `#v3-app`, `#v3-bottom`, `#v3-modal`, `#v3-palette` are `inert`; **`a.skip-link` (body sibling of `#v3-app`) stays focusable/not inert** → finding 002 | `appAndOtherRootsInertWhileDialogOpen`, `noFocusableBackgroundControlOutsideDialogOrInert` |
| Tab trap | **PASS** — 50 tabbables, 50 stops, all inside dialog, wraps first↔last, Shift+Tab from first wraps to last, all named, all visible focus indicator | `tabTrapKeepsFocusInsideDialogAcrossFullCycle`, `tabCycleAndShiftTabWrapFirstToLast` |
| Escape + exact opener | **PARTIAL** — header, sidebar footer, F1 and palette return focus exactly (immediate **and** after the 1.8 s queue poll); **sidebar-nav opener and a contextual `queue.send-now` trigger lose their node to the background re-render and focus falls back to the header button** → finding 005 | `openers.*`, `contextualCloseAfterPollReturnsFocusToExactTrigger` |
| Snapshot | **PASS** — draft, selection (6–17 forward) and `#v3-view` scrollTop 80 preserved while open and restored on Escape, immediately **and** after a 2.7 s background poll | `snapshot.*` |
| Search | **PASS** — `<label for>` “Search help” (not placeholder), category label, `aria-controls` resolves, live `role=status` count + `aria-live=polite` announce region; “restore backup” → 14 total, 8 results, 8 snippets, 13 `<mark>`; announcement “14 results for restore backup” | `search.*` |
| Article headings | **PASS (structure) / PARTIAL (outline)** — article `h2` title → `h3` sections, no level skips, `aria-labelledby` resolves, target focused; but the visible outline (app inert) **starts at h2 / has no h1** → finding 003 | `articleTitleIsH2AndSectionsAreH3`, `articleHeadingOutlineStartsWithH1` |
| Anchors / deep links | **PASS** — anchor chip jump updates target, hash and focus + announces; reload `#help=queue-actions%23send-now` opens + focuses exact section; `#help-id=chat.model` opens contextual; close clears help hash | `article.*`, `deepLink.*`, `hashDeepLink.*` |
| Contextual `?` | **PASS** — all rendered `.help-q` have topic-specific `aria-label` (“Help: Permission mode”, …), `type=button`, not nested in label/button; exact ref `full-admin-access#what`; boundary “Help only…” | `contextual.*`, `triggers.*` |
| Disabled consequential control | **FINDING** — `queue.send-now` disabled row → trigger named, enabled, read-only, but opens `queue.send-now` (enabled answer) instead of the embedded `queue.send-now.disabled` → finding 006 | `disabledState.*` |
| RTL / Arabic | **PASS** — host+document `dir=rtl lang=ar`, title `مركز المساعدة`, label `ابحث في المساعدة`; `ازاي أوقف الوكيل؟` → 10 total / 8 results, Arabic titles, snippet `dir=auto`; Arabic article `dir=rtl locale=ar` h2→h3, target focused | `rtl.*` |
| Mobile 390×844 | **PASS** — dialog 390×844; html/host/dialog/content scrollWidth 390 for home, search and article; no overflow; nav hidden | `mobile.*` |
| Dark contrast sample | **PARTIAL** — dark: 0 failures (72 home, 59 article); **light: 4 failures per state — all 4 honesty chips at 4.47:1 vs required 4.5:1** → finding 004 | `contrast.*`, `dark.*` |
| Reduced motion | **PASS** — `prefers-reduced-motion: reduce` matched; 0 transitions / 0 animations in the Help dialog (normal also 0 — the Help UI adds no transition) | `reducedMotion.*` |
| 503 / errors | **PASS** — `role=alert` error, focus moved to it, assertive announce, no content, honesty hidden, dialog semantics kept; Retry recovers 23 articles. Search-503: `role=alert`, Retry, assertive announce, focus stays on search input, retry recovers | `failClosed.*` |
| Network / read-only | **PASS** — 59 help requests, all GET, exactly `/api/v1/help/{status,bundle,search,article}`; 0 mutating requests after seeding; goal `active`, prompt `queued` | `network.*`, `fixtureFinal` |
| Page errors | **PASS** — 0 page errors, 0 unexpected console errors | `zeroPageErrors`, `noUnexpectedConsoleErrors` |
| Negative control | **PASS** — injected nameless 40×40 `type=button` → nameless controls 0 → 1 (flagged as `#w343-negative-unnamed`) → 0 after removal | `negativeControl`, `negativeControlDeliberateNamelessButtonDetected` |
| **Total** | **119 checks — 105 pass, 14 fail; 6 findings (medium 4, low 2)** | `summary` in evidence JSON |

This is automated Chromium DOM / computed-style / real-keyboard evidence only. It is **not** a screen-reader (VoiceOver/NVDA) certification and **not** a WCAG conformance claim.

---

## 2. Scope files (all NEW)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | **NEW** — pure checker calibration (always on) + **opt-in** (`SHALL_V10_H04_HELPCENTER_A11Y=1`, default skip) real-Chromium audit; writes evidence JSON + optional screenshots. |
| `docs/implementation/workstreams/v10-h04-helpcenter-a11y.md` | **NEW** — this handoff. |
| `reports/evidence/v10-h04-helpcenter-a11y-2026-12-23.json` | **NEW** — 119 checks, 6 findings (severity/remedy/checks/selectors), opener/tab/snapshot/search/article/contextual/disabled-state/RTL/mobile/dark/contrast/motion/fail-closed/deep-link/negative-control/network evidence, limits. |
| `reports/screenshots/v10-h04-helpcenter-a11y-01…13-*.png` | **NEW (13)** — home desktop light, search EN, article EN, contextual permission, Arabic search RTL, Arabic article RTL, mobile 390 home/search/article, dark home/article, 503, deep link. |

No other path was edited. No migration, manifest, source, shared doc or existing test changed. No merge/push.

---

## 3. How to run

```bash
# default run: pure calibration passes, live Chromium audit is SKIPPED
node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js

# opt-in live audit: real headless Chromium, temp runtime, temp SQLite, temp dataDir, loopback test IdP
SHALL_V10_H04_HELPCENTER_A11Y=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE=reports/evidence/v10-h04-helpcenter-a11y-2026-12-23.json \
SHALL_V10_H04_HELPCENTER_A11Y_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js

# optional path overrides
SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE=/tmp/out.json \
SHALL_V10_H04_HELPCENTER_A11Y_SCREENSHOT_DIR= \
SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core
```

- Default output: evidence JSON only when the live run executes (`SHALL_V10_H04_HELPCENTER_A11Y_EVIDENCE` overrides; default `reports/evidence/v10-h04-helpcenter-a11y-2026-12-23.json`). Screenshots are written only when `SHALL_V10_H04_HELPCENTER_A11Y_SCREENSHOT_DIR` is set.
- Final live run: **2 tests, 2 pass, 0 fail, 0 skipped — 60.0 s**, exit 0.
- Actual run: started `2026-12-23T00:16:20.983Z`, finished `2026-12-23T00:17:20.981Z`; temp runtime on a dynamic `127.0.0.1` port, temp SQLite file (real migrations), temp `dataDir`, scheduler off; 59 help GET requests.
- **Important:** a `node:test` pass means the audit RAN and its live negative control detected the deliberately nameless button. The **audit verdict** is `evidence.summary.verdict` (`FINDINGS` here). Fail checks are recorded with their finding’s severity/remedy; they are not asserted away or turned into skips.

### What the live test does (ordered)

1. Saves then clears inherited `SHALL_*` env; temp dir; gated **loopback test IdP** (one synthetic owner; real Google never contacted); real `createApp` on a dynamic loopback port with temp **SQLite** + temp `dataDir`, scheduler off; owner link via `AccountMigrationService`; inserts one synthetic project.
2. Real `/v3` → Sign in → loopback IdP → callback; seeds one synthetic goal (activated) + one queued prompt via the signed-in owner cookie; navigates to chat with the queued prompt in the tray; sets `afterSeed` so every later non-GET request is recorded.
3. Header/sidebar-footer/sidebar-nav/F1/palette opener inventory + rendered `.help-q` trigger inventory.
4. Draft + selection + scroll snapshot via **F1** (1440×560): dialog semantics, initial focus, inert states, outline, contrast, target sizes; **full Tab cycle** (50 tabbables) and Shift+Tab wrap; **Escape** → snapshot restored, focus back to `#v3-input`, inert released, help DOM cleared, hash cleared.
5. Re-open via F1, wait 2.7 s past the 1.8 s queue poll → Escape → draft/selection/scroll/focus still restored (steady-state snapshot).
6. Header/footer/nav openers: **immediate** Escape focus return **and** after waiting **2.8 s** (poll re-render) focus return. F1 and palette openers likewise. This is what exposes finding 005 (w330 closed immediately).
7. Search: label/aria, query “restore backup” → results/snippets/marks, `role=status` count, polite announce text; light contrast/target audit.
8. Article: h2/h3 outline, target `aria-labelledby`, section focus/tabindex, deep-link hash; anchor chip jump; Back restores search without re-query; light contrast/target audit.
9. Contextual permission `?`: accessible label, focus to `#help-context-title`, plain answer/boundary/ref, permission value unchanged, “Read the exact article section” → `full-admin-access#what`, Back; Escape returns focus to the exact `?`.
10. **Disabled consequential control:** temporarily `UPDATE prompt_runs SET status='running'` in the **temp** SQLite (scheduler off) → tray shows disabled Send now; checks its trigger name, opens the contextual answer, records the (wrong) helpId; read-only; waits across a poll; Escape → focus return; restores the prompt to `queued` and waits for the enabled row.
11. Arabic: locale toggle → `html[lang=ar][dir=rtl]`; open Help; label/RTL; query `ازاي أوقف الوكيل؟`; Arabic result article; heading outline; toggle back to English.
12. Mobile 390×844: home / search / article fit and horizontal overflow measurements.
13. Light then dark theme (`document.documentElement.dataset.theme`) contrast sample (home + article); dark surface token change.
14. `prefers-reduced-motion: reduce` emulation: computed transitions/animations inside the Help dialog.
15. Intercept `/api/v1/help/status|bundle` → 503 structured unavailable → `role=alert`, focus moved to error, assertive announce, fail closed, Retry recovers. Intercept `/api/v1/help/search` → 503 → alert/Retry/announce recovers.
16. Reload deep links `#help=queue-actions%23send-now` and `#help-id=chat.model`.
17. **Negative control:** append a 40×40 `type=button` with no text/aria-label to `#v3-help-main`; the same accessible-name checker must see nameless 0 → 1 → 0 after removal.
18. Network/fixture/diagnostics final checks; evidence is written in `finally` even on failure; temp dir, browser, server, IdP, DB are closed; `SHALL_*` env restored. Evidence text is scrubbed of the synthetic test-only secret and the session cookie.

---

## 4. Findings (fail checks) — severity / selector / remedy

`evidence.findings` has the same 6 entries with `id`, `severity`, `category`, `title`, `detail`, `remedy`, `checks`, and the exact selectors/measurements in the failing `checkLog` rows. Counts: **medium 4, low 2**.

| ID | Severity | Check(s) / selector | Issue and remedy |
|---|---|---|---|
| **V10-H04-A11Y-001** | **medium** | `contextualHelpTriggerTargetsAtLeast24px`, `lightSearchTargetsAtLeast24px`; `.help-q` (22×22, 6 triggers), `.help-result-title` (8 result buttons, 21.7 px high) | **Target size below the WCAG 2.2 AA 24×24 CSS px minimum.** `.help-q` is `width/height:22px`; search-result title buttons are borderless `padding:0` 14 px text → 21.7 px high. **Remedy:** raise hit areas to ≥24×24 (44 advisory) — e.g. `.help-q { width:24px; height:24px; min-width:24px }`, `.help-result-title { min-height:24px; padding-block:2px }`. **Caveat:** the WCAG 2.5.8 *spacing* exception was **not evaluated**, so these are upper-bound findings pending a manual spacing check. Disabled controls were excluded; contextual view had 0 <24. |
| **V10-H04-A11Y-002** | **low** | `noFocusableBackgroundControlOutsideDialogOrInert`; `html > body > a.skip-link` | **Focusable content outside `#v3-app` is not inert while the Help modal is open.** `openHelpCenter` inerts `#v3-app`, `#v3-bottom`, `#v3-modal`, `#v3-palette`; the body-level `a.skip-link` (and the non-focusable `#v3-toast` `role=status` region) remains outside inert. **Remedy:** inert (or `aria-hidden`) every background sibling region while the dialog is open — e.g. wrap the shell + skip-link, or set `inert`/`aria-hidden` on `a.skip-link` and `#v3-toast` too — so only the dialog is in the accessibility tree. |
| **V10-H04-A11Y-003** | **low** | `homeHeadingOutlineStartsAtH1`, `articleHeadingOutlineStartsWithH1`, `arabicHomeHeadingOutlineCheck`; visible outline: `h2` “Help Center” → `h3` groups / `h2` article title → `h3` sections | **Visible outline starts at h2 and has no h1** because the only h1 (`#v3-view-title`) is inside the inert `#v3-app`. Article structure itself is correct (h2 title → h3 sections, no level skips). **Remedy:** when the modal is open use an `h1` for the dialog title (or the article title) and nest groups/sections below it; alternatively document the chosen dialog-heading strategy if a dialog h2 is intentional. |
| **V10-H04-A11Y-004** | **medium** | `lightContrastHomeNoFailures`, `lightContrastSearchNoFailures`, `lightContrastArticleNoFailures`, `lightContrastContextualNoFailures`; `#v3-help-honesty > span.help-honesty-chip.warn:nth-of-type(1..4)` | **4 honesty chips fail AA contrast in the light theme:** colour `rgb(154,74,12)` on `rgb(230,216,200)` = **4.47:1**, needed **4.5:1** at 11.5 px / 650 weight (not large text); texts “Unreviewed baseline”, “18 critical articles pending review”, “Coverage red”, “Not offline-packaged”. Reproduced in home (72 text nodes), search (80), article (62), contextual (48) states — same 4 chips. Dark theme: 0 failures (72 home / 59 article). **Remedy:** darken the `.help-honesty-chip.warn` text token or flatten its colour-mix background so the ratio is ≥4.5:1 (e.g. use `--orange` on `--surface-2` without the 10% tint, or a darker orange token). This is a marginal 4.47 vs 4.50 fail. |
| **V10-H04-A11Y-005** | **medium** | `opener_nav_immediateEscapeReturnsExactOpener` (this run), `opener_nav_steadyEscapeReturnsExactOpener`, `contextualCloseAfterPollReturnsFocusToExactTrigger`; `#v3-help-open-nav`, `.help-q[data-help-trigger="queue.send-now"]` → active `#v3-help-open-header` | **Escape/close does not return focus to the exact opener after the background queue poll re-renders it.** With a queued/running prompt the tray polls every 1.8 s: `renderSidebarModel` replaces `#v3-sidebar-groups.innerHTML` (the sidebar-nav Help opener) and `renderQueueUi` replaces the queue tray/contextual trigger. `closeHelpCenter` checks `document.contains(opener)` and otherwise falls back to `#v3-help-open-header` (or footer), so focus lands on the header `?` instead of the opener. Header, sidebar **footer**, F1 (`#v3-input`) and palette (`#v3-palette-open`) return exactly (immediate and after 2.8 s). The nav opener sometimes also fails immediately if the poll lands between open and Escape (observed both ways across runs — timing-dependent, same root cause); w330’s immediate Escape assertions did not wait past a poll. **Remedy:** on close re-resolve a disconnected opener by stable identity within the live DOM (`#v3-help-open-nav`, `[data-help-trigger="..."]`, `[data-help-open="sidebar"]`) and focus the equivalent node; or preserve focus across the innerHTML re-render; or pause polling/re-render of the opener’s region while Help is open. |
| **V10-H04-A11Y-006** | **medium** | `disabledSendNowHelpExplainsTheDisabledState`; `[data-queue-send-now][disabled]` + sibling `.help-q[data-help-trigger="queue.send-now"]` → contextual `data-help-context-id="queue.send-now"` | **Disabled consequential control gets the enabled-state contextual answer.** With the run `running` the Send now button is `disabled`, but its `?` is enabled with `aria-label="Help: Send now"` and opens helpId `queue.send-now` (“Send now asks the scheduler to claim this queued item next…”). The embedded disabled-state entry `queue.send-now.disabled` (“Send now is disabled for this item, so pressing it would do nothing…”, contract `CONTEXTUAL_HELP_REQUIRED_DISABLED_HELP_IDS`) exists in `HELP_CONTEXTUAL` but is never selected: `HELP_HOOK_SPECS` always maps the control to `queue.send-now`. Read-only did hold (boundary text present, prompt stayed `running`, no mutation). **Remedy:** select the disabled-state contextual entry when the hooked control is disabled (e.g. in `syncHelpHooks` set `data-help-trigger="queue.send-now.disabled"` while the button is disabled, or in `openHelpContextual` choose the `.disabled` entry when the opener is disabled); keep the trigger enabled and its label reflecting the disabled state. |

**Passed areas** (non-exhaustive): dialog role/aria-modal/name/description; initial focus; inert on the four roots; Tab trap + wrap + Shift+Tab + all 50 stops named + visible indicators (search input relies on `.help-search-row:focus-within` border; its own outline is 0); snapshot draft/selection/scroll immediate and after poll; search labels/ARIA/live region/14 results; article h2→h3, target aria-labelledby, focus, hash, anchor chip, back without re-query; contextual names/ref/read-only/focus; Arabic RTL search + article; mobile 390 no overflow; dark contrast 0 failures; reduced motion 0 transitions/animations; 503 alert+focus+retry, search-503 alert+retry; deep links; network only 4 GET help routes, 0 mutations after seed; 0 page errors; negative control; fixture goal active + prompt queued.

---

## 5. Checker negative control (pure + live)

**Always-on pure test** (default run, 1 pass): `headingOutlineIssues([h1,h2,h3]) === []`; `[h2,h4]` flagged with `h1-count` + `first-heading-not-h1` + `heading-level-skip`; black-on-white passes contrast while `#aaa` on white fails (<4.5); 22×22 is `under24`, 24×24 is `under44`, 44×44 is `ok`.

**Live DOM mutation** (same accessible-name checker, real dialog): appends a 40×40 `type=button` with empty text and no aria-label to `#v3-help-main`:

| Measure | baseline | mutated | restored |
|---|---:|---:|---:|
| visible controls in dialog | 50 | 51 | 50 |
| controls with no accessible name | **0** | **1** | **0** |

`negativeControl.detected = true`, `flagged` selector includes `w343-negative-unnamed`, `restoredToBaseline = true`. The node:test run asserts `detected === true`; the synthetic node is removed before the rest of the run ends.

---

## 6. Verification

| Check | Command | Result |
|---|---|---|
| Syntax | `node --check apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | pass |
| Default run | `node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | **tests 2 · pass 1 · fail 0 · skipped 1**; live skipped by opt-in gate |
| Nearby default tests | `node --test … v10-h04-helpcenter-a11y.test.js v10-help-ui-wire.test.js v10-h05-accessibility-audit.test.js` | **10 tests · 7 pass · 0 fail · 3 skipped** |
| Live Chromium audit | `SHALL_V10_H04_HELPCENTER_A11Y=1 … node --test --test-reporter=spec apps/local-runtime/test/v10-h04-helpcenter-a11y.test.js` | **2 tests · 2 pass · 0 fail · 0 skipped · 60.0 s**; evidence written; **audit verdict FINDINGS (119 checks, 105 pass / 14 fail, 6 findings: 4 medium, 2 low)**; negative control detected; 13 screenshots; 59 GET help requests; 0 page errors |
| Full workspace suite | `npm test` | see §6.1 |
| Secret scan | `node scripts/secret-scan.mjs` | see §6.1 |
| `git diff --check` | — | see §6.1 |

### 6.1 Full suite / secret scan

- **`npm test` (full workspace suite): exit 1 — 3,445 tests across 26 workspace test blocks: 3,391 pass, 1 fail, 53 skipped.** The single failure is an **unrelated, load-sensitive** Godot 4.8 headless external self-test in `packages/shall-product/test/godotReference.test.js` (`SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_FAIL cinematic starts on first panel`). No product source was changed by this audit; that test **passes standalone 3/3** (21.9 s), so the failure is environmental and unrelated. `@shall/local-runtime` package summary in the full run: **1,500 tests, 1,449 pass, 0 fail, 51 skipped** — including this audit’s 1 pure calibration pass + 1 skipped live test.
- **`node scripts/secret-scan.mjs`: passed — 1,562 tracked text files, 0 findings** (run after staging the scoped files).
- **`git diff --check`: pass.** The full suite rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored (`git checkout -- …`) and is not part of this diff.
- `tests.fullSuite` / `tests.secretScan` / `tests.defaultRun` / `tests.liveRun` are appended to the evidence JSON by the worker from the actual command summaries — not asserted by the audit test.

---

## 7. Limits / not claimed

1. **Automated Chromium only** — headless 161.0.8219.4 at 1440×900, 1440×560 (snapshot scroll) and 390×844, light/dark, reduced-motion emulation. No VoiceOver/NVDA screen-reader speech-order test, no native WKWebView, no physical phone, no real OS keyboard/pointer pass, no axe-core/WCAG conformance certification.
2. **Accessible names are a DOM approximation** (`aria-label` → `aria-labelledby` → `label` → text → `title` → `placeholder`), not the full W3C AccName algorithm nor an accessibility-tree announcement test.
3. **Contrast** covers visible direct text nodes inside the Help dialog (computed colour vs alpha-composited computed background) — gradients, images, SVG/canvas text and non-text UI contrast (borders/icons/focus-ring contrast) are not covered; it is a sample across home/search/article/contextual + light/dark (72/80/62/48 light; 72/59 dark), not every Help state. The 4.47:1 failures are real computed values at the 4.5:1 AA threshold.
4. **Target size** uses the WCAG 2.2 AA 24×24 minimum; 44×44 is advisory. The WCAG 2.5.8 *spacing exception* was **not evaluated**, so <24 findings are upper-bound pending a manual spacing check. Disabled controls are excluded.
5. **Reduced motion** is an emulated `prefers-reduced-motion: reduce` computed-style check (0 transitions/animations in the Help dialog; the normal case also had 0 transitions because the Help UI adds none), not a visual film or OS settings pass.
6. **503 fail-closed** is exercised by intercepting the real help routes in the browser; the real owner/non-owner/signed-out auth gate is covered by `apps/local-runtime/test/v10-h01-help-runtime.test.js` (w324). 403/401 were not re-driven here.
7. **Fixture is synthetic** (one project, one active goal, one queued prompt; scheduler off; temp SQLite/temp dataDir; loopback IdP only). The disabled-consequence check temporarily marks the prompt run `running` in the temp DB to render the disabled Send now row, then restores it to `queued`; final DB state asserted `goal=active`, `prompt=queued`.
8. **Arabic** checks cover dir/lang, localized accessible names/query/article headings and RTL fit; translation completeness is out of scope.
9. **Background polling (1.8 s while a queued/running prompt exists)** re-renders the composer/sidebar/queue. The steady-state opener checks deliberately wait past that poll; that is a DOM/Chromium observation, not a screen-reader test. The nav-opener immediate failure was timing-dependent across runs (same root cause; immediate passed in one run and failed in another).
10. Contextual answer content is the embedded snapshot data (per w330); this audit checked selection/labels/focus/refs, not all 45 answers or content review.

---

## 8. Suggested follow-ups (audit only — not implemented; NO source edits made)

1. Fix finding 005 first: after the 1.8 s poll replaces the sidebar-nav opener or the queue contextual trigger, `closeHelpCenter` cannot restore the exact opener and lands on the header button. Re-resolve by stable identity (`#v3-help-open-nav`, `data-help-trigger`, `data-help-open`) or pause the opener region’s re-render while Help is open. This is the only finding that breaks a stated modal requirement in normal use.
2. Select `queue.send-now.disabled` when the hooked Send now button is disabled (finding 006).
3. Raise the light honesty-chip contrast to ≥4.5:1 (finding 004, 4.47:1) and enlarge `.help-q` / `.help-result-title` hit areas to ≥24×24 (finding 001).
4. Optional: include the body-level `a.skip-link` (and non-focusable toast region) in the inert background (finding 002) and give the modal a visible h1 when the app h1 is inert (finding 003).
5. Re-run this audit after fixes — expected: findings 004/005/006 clear and checks `lightContrast*`, `opener_nav*`, `contextualCloseAfterPoll...`, `disabledSendNow...` pass; then optionally re-run w326’s broader audit.

---

## 9. Rollback

Delete the 4 new path groups (test, this doc, evidence JSON, `reports/screenshots/v10-h04-helpcenter-a11y-*.png`) or revert the single scoped commit. No product source exists in this diff, so there is nothing else to restore. Timeline tree `tree-5b69afa374319480` / task SW-343 H04/H05/H08.
