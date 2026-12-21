# Accessibility and Local Interaction Performance Baseline — 2026-12-21

> **Status:** Headless synthetic baseline · **Branch:** `swarm/accessibility-performance-audit` (based on `f01ae33`) · **Impact:** serious contrast defects, a modal focus-containment/Escape failure, and a composer naming gap; no page-level horizontal overflow and low local interaction timings in the measured states.
>
> **Evidence:** [machine-readable JSON](../../reports/evidence/a11y-perf-baseline-2026-12-21.json) · [generated summary](../../reports/evidence/a11y-perf-baseline-2026-12-21.md) · **Reproduce:** [a11y-perf-audit.mjs](../../scripts/a11y-perf-audit.mjs)
>
> **Scope boundary:** This is a measured baseline on an isolated synthetic local app, not production acceptance or full WCAG conformance. No app/source files were changed by this audit; defects below are for the lead to schedule.

## 1. Bottom line

- **Axe:** 15 rendered-state runs (3 viewport/theme modes × 5 screens) returned **12 screen runs with violations**, **64 violating nodes**, all under **one rule: `color-contrast` (serious)**. There were **311 rule-pass entries** and **7 incomplete rules / 26 nodes** that need manual verification.
- **Contrast:** Failures are in existing theme/component styles: dark-theme `.btn.primary` (3.52:1), `.badge.ok` and `.badge.warn` in both themes (3.21–4.42:1), and the orange waiting/error text in light theme (3.66:1). Details and selectors are in §3.
- **Keyboard:** In 10 screen runs (desktop-dark and mobile-dark × 5 screens), every visible enabled focusable was reached; **no focus trap and no unreachable primary control** were detected in the normal screen cycle. However, the **new-project modal** has no dialog semantics, **Escape does not close it**, focus escapes to controls behind it at Tab 5, and focus does not return to the trigger on close. The composer editor has no explicit `role` or accessible-name attributes (§4–§5).
- **Layout:** **0 px page-level horizontal overflow** and no overflowing visible elements outside scroll containers in all 15 runs. At 390 px, `#tabs` and `#project-list` are internal horizontal scroll regions (992/366 px and 567/366 px) on every mobile screen.
- **Performance:** 20 sequential local GETs each: `/api/v1/projects` p50 **1.139 ms**, p95 **2.027 ms**, max **3.042 ms**; `/api/v1/prompts?projectId=` p50 **1.178 ms**, p95 **1.901 ms**, max **2.244 ms**. Eager-shell navigation: DCL **66.0 ms**, load **67.1 ms**. Ten cached switches per tab: synchronous handler p50 **0.4 ms**, forced-layout p50 **1.5–5.1 ms**, next-rAF p50 **14.5–14.8 ms**. One forced-GC heap pair after five cached switches changed by **+1,016 bytes (+0.03%)** — a single sample, not a leak claim.
- **Runtime:** 0 console errors, 0 page errors, 0 request failures, and 0 HTTP ≥400 responses across the four monitored contexts (three axe-matrix variants + performance context). TipTap loaded from `esm.sh` in this run; that CDN dependency remains a condition/risk.

## 2. Method and isolation

### Environment

| Item | Value |
|---|---|
| Runtime | Node v24.15.0 on macOS (arm64, kernel 27.0.0) |
| Browser | Headless Google Chrome `159.0.8154.108`, device scale 1, locale `en-US`, timezone UTC, reduced motion not requested |
| Drivers | Temporary `playwright-core@1.66.1`, temporary `axe-core@4.10.3`; no product dependency added |
| App | `node apps/local-runtime/src/server.js` from the worktree, loopback, ephemeral port (`PORT=0`) |
| Isolation env | `SHALL_DATA_DIR=<per-run temp dir>`, `SHALL_COCKPIT_AUTOSTART=0`, `SHALL_PROMPT_POLL_MS=50` |
| Cleanup | Temp data dir removed; worker-owned server/browser stopped. Pre-existing unrelated local runtime was not touched. |

### Synthetic fixture

- Fresh temporary database seeded through the local API with **3 synthetic projects**, **8 synthetic work items**, and **1 synthetic mixed Arabic/English prompt** in `ask` mode. The prompt run completed its scheduler pass into `waiting` because the fixture has no local conversational model.
- The Command Center state contains the thread entry (user bubble, waiting badge, cancel action, four-step action log in `<details>`) and the composer. Prompt text is deliberately not persisted in the evidence files.
- Integration data is isolated in the browser with synthetic JSON for `GET /api/v1/agent-integrations/discover`, `GET /api/v1/integrations`, and `GET /api/v1/integrations/adapters`. This exercises the real shell renderers (`renderAgentCard`, `renderLlm`, discovery grid) without rendering host CLI inventory, account identifiers, or static storage details. **Counts for provider-specific cards are therefore fixture counts, not a census of the owner's machine.**
- The Models screen is the **empty-state** view (fresh temp store has no models). The model discovery panel was not opened.

### Screens and states

Five screens were audited after the seeded data and async loaders settled:

1. **Overview** — seeded metrics, owner/status, policy.
2. **Command Center** — thread + composer with TipTap ProseMirror active.
3. **Integrations** — after clicking **Discover installed agents**, with 10 synthetic adapter cards plus synthetic provider/cloud/storage sections.
4. **Workforce** — default seeded overview.
5. **Models** — empty-state catalog, discovery panel closed.

### Axe setup

- `axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })` on the real rendered DOM.
- Matrix: **desktop light 1440×1000**, **desktop dark 1440×1000**, **mobile dark 390×844**. Mobile light and tablet sizes were not in this budget.
- Evidence stores rule id, impact, WCAG tags, node counts, CSS target selectors, and selected colour/contrast values. Node HTML, prompt text, and form values are not stored.
- Axe `incomplete` results are reported separately and are **not counted as violations or passes**.

### Keyboard, overflow, and performance setup

- Keyboard: real `Tab` presses after explicitly focusing body to reset Chrome's sequential-focus starting point; both **desktop-dark 1440×1000** and **mobile-dark 390×844**; traversal records the first 30 targets (or through the first wrap when shorter), stops on the first repeated target, and continues through a transient outside-document/body focus. The 16 common global targets are `#new-project-btn`, three `.proj-del` buttons, all 11 `nav#tabs button`s, and `#theme`.
- Modal: opened by focusing `#new-project-btn` and pressing Enter, then inspected role/ARIA/background state, pressed Escape, tabbed eight times, and clicked Cancel to inspect focus restoration.
- Overflow: compared `scrollWidth`/`clientWidth` of document/body and scanned visible elements outside scroll containers for every axe state.
- Performance: API benchmark in Node (`performance.now()` around request + full body read, loopback, first request included, no discarded warm-ups, server process already initialized by seeding). Page navigation and tab switches ran in a fresh desktop-dark 1440×1000 browser context. All tab-switch targets were preloaded. Heap used CDP `Performance`/`HeapProfiler.collectGarbage`.

## 3. Axe results

### Matrix summary

| Mode / viewport | Screen | Violation rules | Violating nodes | Rule passes | Incomplete rules | Page overflow px |
|---|---|---:|---:|---:|---:|---:|
| desktop-light 1440×1000 | overview | 0 | 0 | 24 | 0 | 0 |
| desktop-light | compose | 1 | 2 | 19 | 1 | 0 |
| desktop-light | integrations | 1 | 14 | 23 | 0 | 0 |
| desktop-light | workforce | 0 | 0 | 18 | 0 | 0 |
| desktop-light | models | 0 | 0 | 18 | 0 | 0 |
| desktop-dark 1440×1000 | overview | 1 | 1 | 24 | 0 | 0 |
| desktop-dark | compose | 1 | 2 | 19 | 1 | 0 |
| desktop-dark | integrations | 1 | 18 | 23 | 0 | 0 |
| desktop-dark | workforce | 1 | 1 | 18 | 0 | 0 |
| desktop-dark | models | 1 | 2 | 18 | 0 | 0 |
| mobile-dark 390×844 | overview | 1 | 1 | 25 | 1 | 0 |
| mobile-dark | compose | 1 | 2 | 20 | 1 | 0 |
| mobile-dark | integrations | 1 | 18 | 24 | 1 | 0 |
| mobile-dark | workforce | 1 | 1 | 19 | 1 | 0 |
| mobile-dark | models | 1 | 2 | 19 | 1 | 0 |

**Totals:** 64 violating nodes (light 16, dark 24, mobile dark 24) across 12 screen runs; 311 rule-pass entries; 7 incomplete rules / 26 nodes. The only violated rule is `color-contrast` with impact `serious` (WCAG tag `wcag2aa` / `wcag143`).

### Violation breakdown and source locations

| Pattern | Nodes | Measured contrast | Where it appears |
|---|---:|---|---|
| `.btn.primary`: white `#ffffff` on dark accent `#5b83f0` | 18 | **3.52:1** (needs 4.5:1; 12.5–13.5 px normal text) | `#new-project-btn` on every dark screen; `#agents-discover`; two synthetic provider Connect buttons; `#discover-toggle` |
| `.badge.ok`: green `#0a9d4b` on tinted green surface | 27 | **3.21:1** light (`#ebf7f1`); **4.42:1** dark (`#172626`) | Integrations agent/provider/cloud/storage status badges in all three modes (9 per mode with this fixture) |
| `.badge.warn`: orange `#c26a00` on tinted orange surface | 18 | **3.34–3.56:1** light; **4.02–4.40:1** dark | Integrations warning badges (5 per mode) and the Command Center waiting badge (1 per mode) |
| Orange feedback text `#c26a00` on light background `#f7f7f9` | 1 | **3.66:1** (13.5 px) | Command Center waiting-state reply text in desktop-light |

Source rule locations:

- Theme tokens: [shell.js:6–12](../../apps/local-runtime/src/shell.js#L6-L12) (light accent `#2f5fe0`; dark accent `#5b83f0`).
- `.btn.primary { ... color: #fff; }`: [shell.js:66](../../apps/local-runtime/src/shell.js#L66).
- `.badge.ok` / `.badge.warn`: [shell.js:71–72](../../apps/local-runtime/src/shell.js#L71-L72).
- Orange waiting/error text: [shell.js:2083](../../apps/local-runtime/src/shell.js#L2083).
- Example targets from the evidence: `#new-project-btn`, `#agents-discover`, `#discover-toggle`, `button[data-connect="synthetic-two"]`, `.warn.badge`, `.ok.badge`, `#thread > div > div:nth-child(2) > div:nth-child(2)`.

The dark-theme primary-button issue is the clearest single source defect: one token/pair affects several primary actions. The badge ratios are close to the threshold in dark mode (4.42:1, 4.40:1) but fail; light-mode failures are material. These are WCAG 1.4.3 AA contrast failures for normal text. **They were not fixed by this audit.**

### Incomplete checks (manual follow-up, not violations)

| Mode / screen | Nodes | Axe message/state | Targets |
|---|---:|---|---|
| desktop-light compose; desktop-dark compose; mobile-dark compose | 3 runs × 1 | `nonBmp` (axe could not resolve contrast for the glyph) | `#submit-initiative` |
| mobile-dark overview | 7 | `elmPartiallyObscured` (contrast 0) | offscreen `nav#tabs` buttons: Kanban, Models, Workforce, Agents & Devices, Integrations, Outcomes, Cost |
| mobile-dark compose | 7 offscreen tabs + `#submit-initiative` | `elmPartiallyObscured` + `nonBmp` | same tab set plus submit |
| mobile-dark integrations | 1 | `elmPartiallyObscured` | Workforce tab |
| mobile-dark workforce | 4 | `elmPartiallyObscured` | Command Center, Integrations, Outcomes, Cost tabs |
| mobile-dark models | 4 | `elmPartiallyObscured` | Command Center, Integrations, Outcomes, Cost tabs |

The submit arrow is a non-BMP glyph; the primary-button style is itself failing in dark theme, so `#submit-initiative` warrants explicit manual checking. Offscreen mobile tabs should be checked after scrolling/focus. None of these 26 nodes is included in the 64 violating-node count.

## 4. Keyboard, focus, and modal results

### Normal screen traversal

Both dark variants had identical target order. At the end of each cycle Tab left the document (`document.activeElement === body`) and then re-entered the first focusable; this is recorded as a wrap, **not an internal focus trap**.

| Screen | Focusable candidates | Tab presses through wrap | First-30 / sequence summary | Trap or unreachable primary |
|---|---:|---:|---|---|
| Overview | 22 | 24 | `#new-project-btn` → 3 × `.proj-del` → 11 tab buttons (Overview…Cost) → `#theme` → 6 `[data-detail]` metric cards → body → repeat | none |
| Command Center | 23 | 25 | same 16 global controls → thread **Cancel** button → **Action log (4 steps)** summary → `#attach-btn` → `.ProseMirror` editor → `#mode` → `#priority` → `#submit-initiative` → body → repeat | none |
| Integrations (10 synthetic cards) | 60 | 62 | same 16 global controls → `#agents-discover` → `#agents-save` → `#agents-refresh` → agent checkbox → Test connection / Disable / Create handoff → next checkbox/actions… (first 30 end inside the third card); full cycle visits all 60 | none |
| Workforce | 22 | 24 | same 16 global controls → six `#wf-subnav` buttons (Overview, Organization, Role Catalogue, LLM Assignment Matrix, Workload Distribution, Collaboration Center) → body → repeat | none |
| Models (empty state) | 17 | 19 | same 16 global controls → `#discover-toggle` → body → repeat | none |

All declared primary-control groups were reached in both variants, including every tab button, theme select, metric card, composer control (attach, editor, mode, priority, submit), discovery/save/refresh buttons, all 9 enabled synthetic-agent checkboxes, and all 22 synthetic-agent action buttons. Full target records are in `keyboard.runs[].first30FocusTargets` in the JSON evidence.

**Observation, not a trap:** Integrations is a long tab sequence — 60 targets for 10 fixture cards (44 panel targets after the 16 global controls). This is a usability burden for keyboard users and becomes worse as real inventory grows. A group skip/landmark or collapse pattern should be considered by the lead.

### New-project modal — manual keyboard result (not covered by the axe matrix)

Measured on desktop-dark 1440×1000:

1. Focusing `#new-project-btn` and pressing **Enter** opens the modal and moves focus to `#np-name` (positive).
2. **Missing dialog semantics:** both `#modal-overlay` and `#modal-box` have `role = null`, `aria-modal = null`, `aria-label = null`, `aria-labelledby = null`. `#app` is neither inert nor `aria-hidden`.
3. **Escape does not close it:** after Escape the overlay remains `display:flex` (`closedModal: false`) and focus stays on `#np-name`.
4. **No focus trap:** Tab 1–4 goes `#np-desc` → `#np-kind` → `#modal-cancel` → `#np-create`; **Tab 5 leaves the modal to `#new-project-btn` behind the still-visible overlay**, then to background project-delete buttons.
5. **No focus restoration:** after Cancel closes the modal, `document.activeElement` is the now-hidden `#modal-cancel`, not the trigger (`focusReturnedToTriggerAfterClose: false`).

Responsible implementation: `openModal` / `closeModal` at [shell.js:1421–1426](../../apps/local-runtime/src/shell.js#L1421-L1426), with the new-project form at [shell.js:529–556](../../apps/local-runtime/src/shell.js#L529-L556). The same helpers serve delete, install, worker-edit, and info/error modals, so the defect is shared.

### Composer editor naming gap — manual DOM observation

TipTap ProseMirror rendered and was keyboard reachable in this run (`proseMirrorContentEditable: true`, `tabIndex: 0`), but its DOM has **no explicit role or accessible name**: `proseMirrorRole = null`, `proseMirrorAriaLabel = null`, `proseMirrorAriaLabelledby = null`, `proseMirrorAriaPlaceholder = null`; the `#editor` container has the same null attributes. The recorded focus label for the ProseMirror node was empty.

This was not an axe violation in the run, but it is a screen-reader identification gap. The editor is created in [shell.js:1969–1981](../../apps/local-runtime/src/shell.js#L1969-L1981). Add an explicit textbox/multiline role and a stable accessible name/label; do not rely on the visual composer layout.

### Mixed Arabic/English prompt — localization note

The synthetic mixed prompt rendered in the thread and was not persisted in evidence. The document is `<html lang="en">` and the user-bubble renderer at [shell.js:2074–2077](../../apps/local-runtime/src/shell.js#L2074-L2077) adds no `dir="auto"` or per-message `lang` attribute. This audit did not score bidi visual appearance; direction/language semantics are a follow-up for the localization scope.

## 5. Overflow from existing styles

- **All 15 runs:** `pageHorizontalOverflowPx = 0`; no visible element extended outside the viewport without a scrollable ancestor.
- **Desktop (light and dark):** no horizontal scroll regions detected in the audited screens.
- **Mobile-dark 390×844, all five screens:** expected internal regions exist:
  - `#tabs`: `scrollWidth 992` vs `clientWidth 366` (626 px hidden; `overflow-x:auto`). The 11-button workspace nav overflows horizontally by design.
  - `#project-list`: `scrollWidth 567` vs `clientWidth 366` (201 px hidden; `overflow-x:auto`) with three synthetic projects.
- This is **not a page-overflow failure**, but the mobile tab strip shows only a few of 11 destinations at once and has no visible scroll affordance in these states. Keyboard traversal still reached every tab and the browser scrolled focused targets into view.

## 6. Performance measurements

### 6.1 API latency — 20 sequential requests per endpoint

Conditions: Node fetch over loopback, HTTP/1.1 keep-alive default, server process already initialized by seeding, **first request included**, no warm-up requests discarded. Percentile is nearest-rank over the 20 samples. Timer covers request + complete response-body read; JSON parsing is outside the timer. All 40 responses were HTTP 200 and shape-validated.

| Endpoint | Response bytes | Min ms | p50 ms | p95 ms | Max ms | Mean ms |
|---|---:|---:|---:|---:|---:|---:|
| `GET /api/v1/projects` | 675 | 0.665 | **1.139** | **2.027** | **3.042** | 1.314 |
| `GET /api/v1/prompts?projectId=<synthetic active>` | 2,719 | 0.839 | **1.178** | **1.901** | **2.244** | 1.299 |

These are warm local loopback timings for one small fixture; they are not cold-start, concurrent-load, large-dataset, or production SLAs.

### 6.2 Eager-shell page navigation

Desktop-dark 1440×1000, fresh browser context, **server process warm** from seeding/API/audit pages, `waitUntil: 'load'`:

| Metric | Value |
|---|---:|
| TTFB | 23.6 ms |
| DOM Interactive | 64.0 ms |
| DOMContentLoaded end | **66.0 ms** |
| loadEventEnd | **67.1 ms** |
| Navigation transfer size | 165,062 bytes |
| Resources at first timing read | 3 (3,178 transfer bytes); no external origins at that read |
| Resources after warmups | 145; external origin `https://esm.sh` |

The page uses a large inline shell and imports TipTap dynamically from `esm.sh`. DCL/load above describe the **eager shell**, not TipTap/composer readiness. In this run TipTap was present (`engine: tiptap-prosemirror`); if the CDN is slow or unavailable the app falls back after its watchdog, changing both accessibility and timing conditions. No console/page/request errors occurred in the monitored contexts.

### 6.3 Cached tab-switch latency

After preloading all three screens, 10 rounds of `Compose → Integrations → Overview` were measured in-page with `performance.now()` (n=10 per tab, 30 switches). Definitions:

- **Sync:** from `button.click()` through the synchronous `showTab` handler.
- **Layout:** sync plus `getComputedStyle(panel).display` and `getBoundingClientRect()` forced layout.
- **Next rAF:** from click through the next `requestAnimationFrame` callback (in milliseconds). This is a frame callback, **not** a paint, FCP, or visual-completeness trace.

| Tab | Sync p50 / p95 / max | Layout p50 / p95 / max | Next-rAF p50 / p95 / max |
|---|---:|---:|---:|
| Compose | 0.4 / 0.5 / 0.5 ms | 1.5 / 1.7 / 1.7 ms | 14.6 / 14.8 / 14.8 ms |
| Integrations | 0.4 / 0.6 / 0.6 ms | 5.1 / 5.8 / 5.8 ms | 14.8 / 15.3 / 15.3 ms |
| Overview | 0.4 / 0.5 / 0.5 ms | 1.5 / 1.6 / 1.6 ms | 14.5 / 14.9 / 14.9 ms |

All 30 switches ended with the target panel active/displayed and correct hash. These are **already-loaded cached switches**, not first data loads. Integrations has the largest layout read (5.1 ms p50) consistent with its larger rendered panel (2,775.8px tall in samples vs 354.9px Compose; raw sample panel dimensions are in JSON). Next-rAF is hardware/frame dependent and headless.

### 6.4 JS heap — single before/after pair, no leak-trend claim

Sequence: preloaded tabs → Overview → forced GC → sample → five cached switches `Compose → Integrations → Overview → Compose → Integrations` → forced GC → sample. CDP `Performance.getMetrics` values:

| Metric | Before | After | Delta |
|---|---:|---:|---:|
| `JSHeapUsedSize` | 3,686,712 B | 3,687,728 B | **+1,016 B (+0.03%)** |
| `JSHeapTotalSize` | 4,358,144 B | 4,358,144 B | 0 |
| DOM `Nodes` | 1,726 | 1,732 | +6 |
| `JSEventListeners` | 130 | 130 | 0 |

`performance.memory.usedJSHeapSize` also moved from 4,180,156 to 4,181,088 B (+932 B). This is **one pair of samples** with a background thread poll (6 s cadence in [shell.js:2123](../../apps/local-runtime/src/shell.js#L2123)); it cannot prove absence of a leak or establish a trend. It does establish that this short synthetic sequence did not produce a large retained-heap jump.

## 7. Defects and follow-ups for the lead (not fixed here)

| Priority | Finding | Evidence | Suggested follow-up |
|---|---|---|---|
| **High — serious** | Dark-theme `.btn.primary` fails 1.4.3 AA contrast | 18 nodes, 3.52:1 (`#fff` on `#5b83f0`); affects New project, Discover agents, provider Connect, Discover models | Adjust dark accent foreground/background pair in [shell.js:8](../../apps/local-runtime/src/shell.js#L8) / [shell.js:66](../../apps/local-runtime/src/shell.js#L66), then rerun contrast; include `#submit-initiative` manual check |
| **High — serious** | `.badge.ok`, `.badge.warn`, and light-theme orange feedback text fail contrast | 27 `.badge.ok` nodes (3.21 light / 4.42 dark); 18 `.badge.warn` nodes (3.34–4.40); 1 light thread text (3.66) | Choose semantic colours that meet 4.5:1 on their actual tinted/solid backgrounds in both themes; rerun matrix |
| **High** | Modal lacks dialog semantics, Escape close, focus containment, and focus restoration | Manual desktop-dark: role/aria-modal none, Escape false, Tab 5 escapes, post-close focus stays on hidden Cancel | Add accessible dialog naming/role/aria-modal, Escape handler, focus trap and background inertness, and restore focus in `openModal`/`closeModal` ([shell.js:1421–1426](../../apps/local-runtime/src/shell.js#L1421-L1426)); recheck all modal call sites |
| **Medium** | Composer contenteditable has no explicit role or accessible name | TipTap present, tabIndex 0; role/aria-label/labelledby/placeholder null on ProseMirror and container | Add a labelled multiline textbox role/name in [shell.js:1969–1981](../../apps/local-runtime/src/shell.js#L1969-L1981); verify with screen-reader/manual audit |
| **Medium — usability** | Integrations discovery grid creates a long keyboard sequence | 60 focusable targets for 10 fixture cards (44 after global controls); all reachable, no trap | Consider card-level grouping/skip, collapse, or roving focus while keeping every action reachable |
| **Verification gap** | Axe incomplete checks remain unresolved | 26 nodes: `#submit-initiative` non-BMP in 3 compose runs; offscreen mobile tabs partially obscured in 5 mobile runs | Manually check submit in dark theme and mobile tabs after scroll/focus; do not mark as passes |
| **Low — localization** | Mixed Arabic bubble has no direction/language semantics; page declares `lang=en` | Source observation at [shell.js:18](../../apps/local-runtime/src/shell.js#L18) and [shell.js:2074–2077](../../apps/local-runtime/src/shell.js#L2074-L2077); not a scored bidi test | Add `dir="auto"`/appropriate `lang` handling for message content when localization is scoped |

Positive results worth preserving: no page-level horizontal overflow in any measured state; seeded content and async loaders settled; desktop and mobile dark keyboard order reached all candidates; the modal does move initial focus to the name input; no console/page/request failures in the monitored contexts; local API and cached switch timings are low in this environment.

## 8. Limitations and what was not verified

- **Not a conformance audit:** axe covers only automated DOM rules in the listed states; it does not substantiate full WCAG 2.2 AA, screen-reader announcements, cognitive load, zoom/reflow, high contrast, or reduced-motion behavior.
- **Not exhaustive:** only five screens/states; not tested: Structure, Cockpit, Kanban, Agents & Devices, Outcomes, Cost, live host integration discovery, the models discovery panel, empty/error/offline states, modals other than New project, tablet/mobile-light, zoom 200%/400%, high-contrast mode, reduced motion, or RTL visual correctness.
- **Fixture-dependent counts:** the Integrations violations were measured with synthetic provider/adapter data rendered through the real templates. Exact counts will vary with host inventory; the shared style ratios are source-backed. Host CLI/storage data was intentionally not rendered.
- **Input isolation:** synthetic fixture only; no owner project data, provider execution, network login, or live-data changes. The only external page resource was the app's existing TipTap CDN import (`https://esm.sh`), which loaded successfully in this run.
- **Performance single-run:** one machine, one run, warm server/process caches for the API/page load, small data, cached tab switches, single 2-sample heap pair; no confidence intervals, cold-process baseline, concurrency, long-session soak, or paint/FCP trace.
- **Dependency condition:** TipTap is dynamically imported from `esm.sh`; future offline/blocked/slow CDN behavior invokes a fallback and changes editor accessibility/keyboard/perf results.
- **No source fixes** were applied in this audit branch.

## 9. Reproduce

The script is self-contained: it spawns the local server on an ephemeral port with a fresh temp data dir and `SHALL_COCKPIT_AUTOSTART=0`, seeds fixtures, runs the measurements, writes JSON + summary Markdown, and stops the server/browser and deletes its temp data dir in `finally`. It does not change package manifests or add dependencies.

```bash
npm install --prefix /tmp/shall-a11y-axe --no-save --no-package-lock axe-core@4.10.3

PLAYWRIGHT_CORE_PATH=/tmp/shall-visual/node_modules/playwright-core \
AXE_CORE_PATH=/tmp/shall-a11y-axe/node_modules/axe-core/axe.min.js \
node scripts/a11y-perf-audit.mjs --stem a11y-perf-baseline-2026-12-21
```

`PLAYWRIGHT_CORE_PATH` must point to a temporary `playwright-core` package; `CHROME_PATH` can override the default macOS Google Chrome executable. The run writes [a11y-perf-baseline-2026-12-21.json](../../reports/evidence/a11y-perf-baseline-2026-12-21.json) and [a11y-perf-baseline-2026-12-21.md](../../reports/evidence/a11y-perf-baseline-2026-12-21.md). Use a new `--stem` for a fresh dated run.

## Post-fix recheck (lead integration)

After merging the visual fixes, status colors were moved to per-theme tokens with computed contrast ≥4.5:1 for all five themes, modal `dialog`/focus-trap/Escape/focus-return semantics were added, and the rich renderer's diff colors got explicit code-background declarations. A fresh isolated headless-Chrome axe scan on a constructed rich-response page now reports **0 violations**; modal open/close semantics all pass. Evidence: `reports/evidence/visual-fixes-2026-12-21.json`. This is a targeted recheck, not a full repeat of the 15-run audit matrix; the baseline report above remains the fuller measurement record.
