# V10 H05 — independent accessibility, keyboard, RTL and theming audit (SW-326 / R04)

> **Status:** BUILT · FIXTURE_TESTED (opt-in real Chromium against an isolated temp runtime) · audit verdict **FINDINGS** — **166 pass / 8 fail checks**, **8 findings** (3 medium, 5 low). Only touch-target findings; all language, heading, name, focus, dialog, contrast, zoom, RTL, reduced-motion and hover-only checks pass.
> **Scope:** NEW test + this handoff + evidence JSON + 18 screenshots only — **no product source edits, no merges**.
> **Branch:** `swarm/v10-h05-a11y-ui-audit` · **Worktree:** `.worktrees/worker-326-a11y-audit` · **Base:** `0ec3002`
> **Timeline:** tree `tree-5b69afa374319480` · task **SW-326 / H05 / R04** · **Worker:** `w326-a11y-audit`
> **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, headless Chromium 161.0.8219.4, Playwright 1.66.1

**Independent audit only.** No product source was touched (`app.js`, `v3-client.js`, `v3-style.css`, `v3-shell.js`, registries, manifests and existing tests are unchanged). Inputs read: `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 H05/H06, the w306 H05/H06 help-quality handoff, the w303 rendered help-hook inventory (`docs/implementation/workstreams/v10-h08-help-ui-inventory.md` + its evidence JSON), the v65 real-browser a11y matrix, and the H08 opt-in Chromium + loopback-IdP harness pattern.

---

## 1. Headline

| Area | Result | Evidence |
|---|---|---|
| Document `lang`/`dir` | **PASS** — `en/ltr` on landing/chat/settings/queue/mobile/zoom; `ar/rtl` after the Settings language toggle and `en/ltr` after toggling back | `rtl.*`, `*.document-lang-dir` |
| Heading hierarchy | **PASS** — exactly one h1 first, no level skips: landing `h1→h2`, chat `h1→h2`, queue `h1→h2`, settings `h1→h2→h3→h4…` in light, dark, Arabic and 640px zoom | `*.heading-hierarchy`, `rtl.arabic-heading-outline` |
| Accessible names | **PASS** — 0 nameless visible controls: landing 6, chat 54, settings 338, queue 40, 390px chat 20 / drawer 30 / settings 279 / queue 7; 0 placeholder-only labels; 0 dangling `aria-labelledby` | `*.accessible-names`, `*.placeholder-only-labels`, `*.aria-labelledby-resolves` |
| Focus visible + Tab traversal | **PASS** — 124 unique Tab stops across landing (6), chat (30), settings (76), queue (12): all visible, all named, all with a ≥2px outline / box-shadow / auto ring | `tab.*` |
| Dialog semantics, trap, Escape, focus return | **PASS** — 3 real dialogs (queue delete confirm, emergency controls, diagnostics & safe repairs): `role=dialog` + `aria-modal=true` + resolved `aria-labelledby`; focus moves inside; `#v3-app` inert + aria-hidden; Shift+Tab/Tab wrap; Escape closes and restores the exact opener; inert released; no dialog overflow | 27 `dialog.*` checks |
| Light/dark contrast sample | **PASS** — **10,299** visible text nodes checked across landing/chat/settings/queue/mobile/zoom/RTL/light/dark, **0** below the WCAG AA text threshold; composer placeholder 6.02:1 light / 7.06:1 dark | `*.contrast` |
| 200% zoom equivalent | **PASS** — 1280×800 → 640×400 CSS px viewport: chat, settings and queue have `documentElement.scrollWidth == innerWidth` (no horizontal page scroll); tables stay inside their own scroll wrappers | `zoom-200-*.no-horizontal-overflow` |
| Reduced motion CSS | **PASS** — `@media (prefers-reduced-motion: reduce)` present; under emulation: 0 transitions/animations left (normal context: 8 transitions, 4 animations), `#v3-view scroll-behavior:auto`, sidebar transition 0s | `reduced-motion.*` |
| No hover-only critical actions | **PASS** — queue tray `edit`, `send-now`, `delete` are visible/focusable before any hover (keyboard-opened); hovering adds 0 controls; `v3-style.css` has 39 `:hover` refs and **0** that set display/visibility/opacity | `hover.*` |
| Arabic RTL toggle | **PASS** — clicking `[data-locale-set="ar"]` sets `html[lang=ar][dir=rtl]`, `#v3-sidebar[dir=rtl]`, computed direction `rtl`; heading levels and contrast hold; `[data-locale-set="en"]` restores LTR | `rtl.*`, `settings-rtl-ar.*` |
| Narrow-mobile touch targets | **FINDINGS** — 3 medium <24×24 (WCAG 2.2 AA) categories, 5 low <44×44 advisories | findings 001–008 |
| Help hooks | **CONFIRMED 0** — 0 `data-help-id` in live DOM across every audited surface; 0 in the 5 client source files; matches w303 (0 / 824 controls, 74 surfaces) | `help-hooks.*` |
| Checker negative control | **PASS** — synthetic in-page DOM mutation (nameless button, low-contrast text, 16×16 button, h4 heading skip) all detected and counts restored after removal | `negative-control.*` |
| **Total** | **174 checks — 166 pass, 8 fail; 8 findings (medium 3, low 5)** | `summary` in evidence JSON |

This is automated Chromium DOM / computed-style / real-keyboard evidence only. It is **not** a screen-reader (VoiceOver/NVDA) certification and **not** a WCAG conformance claim.

---

## 2. Scope files (all NEW)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | **NEW** — always-on pure checker negative control + **opt-in** (`SHALL_V10_H05_ACCESSIBILITY_AUDIT=1`) real-Chromium audit; writes the evidence JSON + 18 screenshots. Default run: 1 pass, 1 skipped. |
| `docs/implementation/workstreams/v10-h05-accessibility-audit.md` | **NEW** — this handoff. |
| `reports/evidence/v10-h05-accessibility-audit-2026-12-23.json` | **NEW** — full machine-readable results: 174 checks, 8 findings (severity/selector/remedy), per-surface metrics, dialogs, Tab traversal, targets, contrast, zoom, RTL, reduced motion, help-hook cross-check, negative control, limits. No secrets/session cookies; synthetic fixture only. |
| `reports/screenshots/v10-h05-a11y-01…18-*.png` | **NEW (18)** — landing (1440 + 390), chat light/dark, settings light/dark/Arabic-RTL, queue dark, 3 dialogs, mobile chat/drawer/settings/queue, 3 zoom-200% surfaces. |

No other path was edited. No migration, manifest, source, shared doc or existing test changed. No merge/push.

---

## 3. How to run

```bash
# default run: pure negative control passes, live Chromium audit is skipped
node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js

# opt-in live audit: real headless Chromium, temp SQLite, temp dataDir, loopback test IdP
SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 \
node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js

# optional path overrides
SHALL_V10_H05_ACCESSIBILITY_AUDIT_EVIDENCE=/tmp/out.json \
SHALL_V10_H05_ACCESSIBILITY_AUDIT_SCREENSHOT_DIR=/tmp/shots \
SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core \
SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 node --test apps/local-runtime/test/v10-h05-accessibility-audit.test.js
```

- Default output: `reports/evidence/v10-h05-accessibility-audit-2026-12-23.json` and `reports/screenshots/v10-h05-a11y-*.png` (set `…_SCREENSHOT_DIR=` empty to disable screenshots; set `…_EVIDENCE` to redirect JSON).
- Final live run: **2 tests, 2 pass, 0 fail, 0 skipped, 30.1 s**, exit 0.
- Actual run: started `2026-12-22T23:29:59.824Z`, finished `2026-12-22T23:30:29.583Z`, temp runtime on a dynamic `127.0.0.1` port, temp SQLite file (real migrations), scheduler off.

### What the live test actually does

1. Saves then clears inherited `SHALL_*` env; creates a fresh temp dir.
2. Starts the gated **loopback test IdP** (`SHALL_TEST_ONLY_IDP=1`, `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`) with one synthetic owner; real Google is never contacted.
3. Starts the **real local runtime** (`createApp`) on a dynamic loopback port with a temp **SQLite file**, temp **dataDir**, scheduler off, IdP seam; links the owner subject through `AccountMigrationService`; inserts one synthetic project.
4. Launches **headless Chromium 161.0.8219.4** at 1440×900 light and audits the **signed-out landing** `/v3` (desktop + 390×844 mobile).
5. Signs the owner in through the **real landing → Sign in with Google → loopback IdP → callback → `/v3`** flow, confirms `principal.email` via `/api/v1/auth/me`, keeps the HttpOnly session cookie out of the evidence.
6. Seeds **one synthetic goal** (activated) and **one queued prompt** through the signed-in owner session; writes only synthetic IDs into evidence.
7. Audits **Chat**, **Settings**, **Queue view**, the composer **queue tray**, **3 modal dialogs**, **light/dark**, **Arabic RTL**, **390×844 narrow mobile**, **200% zoom equivalent (640×400)**, **reduced motion** (fresh context with the owner cookie) and the help-hook cross-check. Dialogs are never confirmed; the seeded goal stays `active` and the prompt stays `queued` (asserted).
8. Runs the in-page **negative control** by DOM mutation, then removes the fixture host and confirms counts return to baseline.
9. Writes evidence even on failure in `finally`; removes temp dir, closes browser/context/server/IdP/DB; restores `SHALL_*` env.

The audit never uses real owner data, credentials, projects, models, external services or the user's main checkout. Evidence text is scrubbed of the synthetic test-only client secret and the session cookie value.

---

## 4. Findings (fail checks) — severity / selector / remedy

All 8 findings are narrow-viewport touch-target issues. Per WCAG 2.2 SC 2.5.8 (Target Size Minimum) the pass threshold is **24×24 CSS px**; the **44×44** numbers are the mobile (iOS/Android) recommendation and are reported **advisory (low)**. Inline links inside `<p>/<li>` and disabled controls are exempted. A checkbox/radio's clickable `<label>` was measured as its effective target (24 labels in settings). **The WCAG 2.5.8 "spacing" exception was NOT evaluated, so the <24 candidates are upper-bound findings pending a manual spacing check.** No source was changed.

| ID | Severity | Selector (first) | Issue / remedy |
|---|---|---|---|
| **V10-H05-A11Y-002** | **medium** | `#v3-queue-rows > ol.queue-list > li.queue-row > div.queue-row-head:nth-of-type(1) > button.queue-row-toggle` | Chat 390px: the queue-tray row toggle is **190.4×23.4** (height < 24). **Remedy:** give the row toggle `min-height:24px` (44 recommended) or move padding to the button. |
| **V10-H05-A11Y-004** | **medium** | `#sidebar-section-recents > div.sidebar-conversation-row > button.conv-more.sidebar-conversation-more:nth-of-type(2)` | Mobile drawer: the conversation "More" button is **22.7×26.6** (width < 24). **Remedy:** `min-width:24px; min-height:24px` (or 32–44) on `.conv-more`. |
| **V10-H05-A11Y-006** | **medium** | `#v3-font-scale` | Settings 390px: **31** enabled controls below 24 high — font-scale range `#v3-font-scale` **213.7×16**; 9 share-permission checkbox labels **310×18**; 9 `<details>` summaries **310–332×19.4**; 7 schedule weekday labels **~68×19**; 4 remote scope labels **~55–127×19**; "Include soft-deleted" **160.8×22.5**. **Remedy:** add `min-height:24px` (44 recommended) + vertical padding to the range input, the wrapped checkbox labels, and `summary`, e.g. `.v7-details > summary, .permission-helper > summary { min-height:24px; padding-block:3px; }`, `.share-action-option { min-height:24px; align-items:center }`, `.font-scale-input { min-height:24px }`. |
| **V10-H05-A11Y-001** | low (advisory) | `html > body > a.skip-link` | Landing 390px: 7/7 enabled controls are below 44×44 — skip link 126.9×40.5, sign-in/account buttons 219×40 and settings gear/menu 32×32. **Remedy:** raise narrow-viewport hit areas to 44×44 where layout allows. |
| **V10-H05-A11Y-003** | low (advisory) | `html > body > a.skip-link` | Chat 390px: 20/20 enabled controls below 44×44 — skip link 40.5 tall, menu/emergency 32–33 wide, project select 106×27, palette 38.5×32, suggestions etc. **Remedy:** same 44×44 mobile target guidance. |
| **V10-H05-A11Y-005** | low (advisory) | `#v3-sidebar > div.side-head:nth-of-type(1) > div.brand-cluster > a.brand` | Mobile drawer: 26/30 controls below 44×44 — brand 93.9×30, quick theme/locale 36×36, selects 265×31, nav rows 36–38 tall. **Remedy:** 44×44 hit areas in the drawer at `≤980px`. |
| **V10-H05-A11Y-007** | low (advisory) | `html > body > a.skip-link` | Settings 390px: 238/265 enabled controls below 44×44 (many `.btn.small`, checkboxes, summaries). **Remedy:** progressively enlarge the most-used Settings controls and nav rows to 44×44 at mobile widths. |
| **V10-H05-A11Y-008** | low (advisory) | `html > body > a.skip-link` | Queue 390px: 7/7 enabled controls below 44×44 — skip link 126.9×40.5, header controls 32×32, project select 106×27, "Open chat composer" 136.2×27.8, "Progress & evidence" 135×28. **Remedy:** same 44×44 mobile guidance. |

The full selector lists (up to 15 per finding), widths, heights, names and per-surface counts are in the evidence JSON under `findings`, `surfaces[*].targets`, and `narrowMobile`.

---

## 5. Checker negative control (live + pure)

**Always-on pure test** (runs in the default suite, 1 pass): builds a clean h1→h2→h3 outline and asserts no issues; a mutated outline `[h2, h4]` is flagged with `first-heading-not-h1`, `h1-count`, `heading-level-skip`; `#ffffff/#000000` passes contrast while `#aaaaaa/#ffffff` fails; 24×24 is classified as AA-pass / 44-advisory, 23×24 as below-minimum; focus indicators, and `:hover`-only `display`/`opacity` reveal rules are detected.

**Live in-page mutation** (same checker, real DOM, after all surface audits): appends one host into `#v3-view` containing a nameless 40×40 button, a 14px `#aaaaaa`-on-`#ffffff` paragraph, a 16×16 aria-labelled button, and an `h4` after the chat `h2`:

| Measure | baseline | mutated | restored after removal |
|---|---:|---:|---:|
| nameless interactive controls | 0 | **1** | 0 |
| contrast failures | 0 | **2** | 0 |
| <24 targets | 2 | **3** | 2 |
| heading issues | 0 | **1** | 0 |

`negativeControl.detected` = `{namelessDetected:true, contrastDetected:true, tinyTargetDetected:true, headingSkipDetected:true}`. The synthetic fixture is removed and counts return to baseline (`negative-control.restored` pass). The test fails if any of the four is not detected.

---

## 6. w303 help-hook cross-check (still 0)

| Measure | Value |
|---|---:|
| `data-help-id` elements in final live DOM | **0** |
| Visible controls with a hook across all audited surfaces | **0** (landing 6, chat 54, settings 338, queue 40, mobile snapshots …) |
| `aria-describedby` → a `data-help-id` target | **0** |
| `data-help-id` occurrences in the 5 inspected client source files | **0** |
| w303 H08 baseline (evidence file at base) | **0 / 824** rendered controls, 74 surfaces, helpHookCoverage 0%, Help Center navigation false, "?" triggers 0 |

This is a **confirmed baseline gap**, not a new regression: the rendered UI still has no stable help hook, no `?` help trigger, and no Help Center navigation. Suggested follow-up (not done here, audit-only): add stable `data-help-id` hooks to primary controls/settings/dialogs (H04/H08) and re-run this audit to confirm the hook count becomes non-zero.

---

## 7. Verification commands and results

| Command | Result |
|---|---|
| `node --check apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | pass |
| default `node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | **tests 2 · pass 1 · fail 0 · skipped 1** (live audit skipped by default) |
| `SHALL_V10_H05_ACCESSIBILITY_AUDIT=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | **tests 2 · pass 2 · fail 0 · skipped 0 · 30.1 s**; evidence written; **174 checks / 166 pass / 8 fail / 8 findings**; negative control all true |
| `npm test` (full workspace suite) | see §7.1 below |
| `npm run secret-scan` | **passed: 1509 tracked text files, 0 findings** (re-run after commit on the committed tree) |
| `git diff --check` | pass |

### 7.1 Full-suite / secret-scan verification

- **`npm test` (full workspace suite): exit 1 — 3,177 tests across 26 workspace test blocks: 3,126 pass, 1 fail, 50 skipped.** The single failure is a **pre-existing load-sensitive** test outside this audit: `apps/local-runtime/test/v64-owner-migration.test.js` › "V6.4 owner migration: identity collision, missing/expired ticket and verifier failure fail closed" (`TypeError: fetch failed` → `read ECONNRESET`). It **passes standalone 14/14**. The same failure reproduces with this new audit file excluded (`apps/local-runtime` 1,413 tests: 1,365 pass, 1 fail, 47 skipped), so it is not caused by this change. Everything else passes, including the always-on pure negative control in the new file (the live opt-in test is skipped by default). The audit made no product source change.
- **Clean serial local-runtime rerun: exit 0 — 1,415 tests, 1,367 pass, 0 fail, 48 skipped** (`cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js`, 1,069.9 s). The concurrency-driven ECONNRESET did not recur, confirming the full-suite failure is load-sensitive and unrelated to this diff.
- **`npm run secret-scan`: passed — 1,510 tracked text files, 0 findings** (current tree only, re-run after the scoped commit).
- These numbers are appended to the evidence JSON `tests.fullSuite` / `tests.secretScan` fields by the worker from the actual command summaries — they are not asserted by the audit test.

---

## 8. Limits / not claimed

1. **Automated Chromium only** — headless 161.0.8219.4 at 1440×900, 390×844 and 640×400. No VoiceOver/NVDA/screen-reader speech-order test, no native WKWebView, no physical phone, no real OS keyboard/pointer pass, no axe-core/WCAG conformance certification.
2. **Accessible names are a DOM approximation** (`aria-label` → `aria-labelledby` → label → text → title → placeholder), not the full W3C AccName algorithm nor an accessibility-tree announcement test. Names on the 124 Tab stops use the same approximation (fixed to include `<label>` associations during calibration).
3. **Contrast** = visible direct text nodes inside `#v3-main` / `#v3-sidebar` / `#v3-header`, computed colour vs alpha-composited computed background. Gradients, images, SVG/canvas text and non-text UI contrast (borders/icons/focus-ring contrast) are **not** covered. 10,299 nodes is a sample across surfaces/states, not the whole app.
4. **200% zoom** is emulated by halving the CSS viewport (1280×800 → 640×400); Chromium exposes no page-zoom API. It exercises the same reflow, not OS text scaling or pinch-zoom. 400% (320 CSS px) was not tested.
5. **Touch targets** measured at 390×844 only; 24×24 is the WCAG 2.2 AA minimum used for pass/fail, 44×44 is advisory (low). Inline text links and disabled controls are exempted; checkbox/radio labels are the effective target; the WCAG 2.5.8 **spacing exception is not evaluated**. Other viewports (e.g. 320×700) were not audited for targets.
6. **Scope** = the key surfaces listed: signed-out landing, Chat, Settings (appearance/language/diagnostics cards plus the full rendered settings page — all cards are rendered in this build), Queue view, composer queue tray, 3 modal dialogs (queue delete, emergency, diagnostics & safe repairs), and their light/dark/Arabic/mobile/zoom variants. Other views (Goals, Backlog, Plugins, Sharing card interactions beyond rendered state, etc.), other dialogs and other seed datasets are **not** claimed covered.
7. **Reduced motion** = emulated `prefers-reduced-motion: reduce` with computed transition/animation durations (normal 8 transitions/4 animations → reduced 0/0) plus the stylesheet media rule; JS-driven logo-motion is sampled only via computed animation properties. `animationPlayState: running` with `animationName: none`/0s is reported but inert.
8. **Arabic is partially localized at this commit**; the RTL audit checks `lang`/`dir`, sidebar dir, computed direction, heading levels and overflow — not translation completeness (several settings headings remain English).
9. **The seeded fixture is synthetic** (one project, one active goal, one queued prompt via the signed-in owner session; scheduler off so it stays queued). No real account, credential, project, model, external service or main-checkout edit.
10. The **negative-control fixture** is injected via DOM mutation only for checker sensitivity and removed before the run ends.
11. Help-hook count is a cross-check against the w303 evidence file at base; it is an inventory comparison, not help-UI implementation.
12. The mobile **drawer** snapshot skips the heading-outline check: while the drawer is open `#v3-main` is inert (its h1 is not in the accessibility tree), and the sidebar is a labelled `<aside>/<nav>` without headings. Its 30 visible controls were still checked for accessible names, target sizes, contrast and overflow.

---

## 9. Suggested follow-ups (audit only — not implemented)

1. Fix the three <24 touch targets (queue-row toggle height, `.conv-more` width, Settings range/checkbox-label/summary heights); re-run this opt-in audit and expect the medium findings to clear.
2. Optionally raise the most-used mobile controls to 44×44 (advisory) — not a WCAG 2.2 AA blocker.
3. Wire `data-help-id` hooks (H04/H08) and re-run both the w303 inventory and this audit.
4. Add a screen-reader/native pass outside this automated evidence if H05 needs that assurance.

---

## 10. Rollback

Revert the single scoped commit (or delete the 4 new path groups: the test, this doc, the evidence JSON and `reports/screenshots/v10-h05-a11y-*.png`). No product source exists in this diff, so there is nothing else to restore. Timeline tree `tree-5b69afa374319480` / task SW-326 H05 R04.
