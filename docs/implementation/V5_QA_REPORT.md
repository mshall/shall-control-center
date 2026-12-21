# Shall Control Center V5.0 — cross-view QA report (2026-12-21)

## Scope

Headless Google Chrome audits against an isolated temporary runtime (fresh empty project, no production data) covering every registered navigation view:

- **Command mode, warm light, 1440×1000**: all 33 views.
- **Command mode, refined dark, 1440×1000**: all 33 views.
- **Command mode, refined dark, 390×844**: all 33 views.
- **Simple mode, warm light, 1440×1000**: visible core views only.
- **Professional mode, warm light, 1440×1000**: visible advanced views only.

For every view the audit recorded document horizontal overflow, view internal overflow, console/page errors and a text sample; it also verified loaded theme and visible navigation per mode. Evidence JSON files are listed below.

## Results

| Audit | Views | Console/page errors | Horizontal overflow | Result |
|---|---:|---:|---:|---|
| Command light desktop | 33 | 0 | 0 | Pass |
| Command dark desktop | 33 | 0 | 0 | Pass |
| Command dark mobile 390×844 | 33 | 0 | 0 | Pass after fix |
| Simple light desktop | 6 visible | 0 | 0 | Pass |
| Professional light desktop | 18 visible | 0 | 0 | Pass |

### Finding fixed

- **Plugins view at 390px dark**: view internal overflow of 4px caused by a long unbreakable slash-separated lifecycle phrase in the Runtime boundary text. Fixed with `overflow-wrap:anywhere` on that text. Re-audit: zero view overflow, zero document overflow, zero console errors.

### Mode navigation observed

- **Simple**: `home, chat, backlog, progress, actions, settings`.
- **Professional**: `home, chat, backlog, progress, actions, intelligence, memory, specs, templates, modelevolution, variants, synthetic, outcomes, market, design, previews, compute, commercial, agents, plugins, artifacts, automations, remote, settings`.
- **Command**: all 33 registered views, including objectives/verify/traceability, missions, reality, autopilot, handoffs, graph, challenger and the rest of the command workspace.

## Evidence

- `reports/evidence/v5-qa-command-2026-12-21.json`
- `reports/evidence/v5-qa-responsive-2026-12-21.json`
- `reports/evidence/v5-qa-modes-2026-12-21.json`
- `reports/evidence/v5-qa-axe-2026-12-21.json`
- `reports/evidence/v5-qa-axe-modals-2026-12-21.json`
- `reports/evidence/v5-qa-modal-keyboard-2026-12-21.json`
- `reports/evidence/v5-qa-modal-keyboard-all-2026-12-21.json`
- `reports/evidence/v5-qa-palette-keyboard-2026-12-21.json`
- `reports/evidence/v5-qa-palette-typeahead-2026-12-21.json`
- `reports/evidence/v5-qa-populated-2026-12-21.json`
- `reports/evidence/v5-qa-populated-responsive-2026-12-21.json`
- `reports/evidence/v5-qa-validation-2026-12-21.json`
- `reports/evidence/v5-qa-v4-populated-2026-12-21.json`
- `reports/evidence/v5-qa-arabic-2026-12-21.json`
- `reports/evidence/v5-preview-capture-2026-12-21.json`
- `reports/evidence/v5-preview-annotations-2026-12-21.json`
- `reports/evidence/v5-preview-markers-2026-12-21.json`
- `reports/evidence/v5-preview-annotation-action-2026-12-21.json`
- `reports/evidence/v5-preview-multiviewport-2026-12-21.json`
- `reports/evidence/v5-preview-annotation-edit-2026-12-21.json`
- `reports/evidence/v5-preview-actions-2026-12-21.json`
- `reports/evidence/v5-preview-scripts-2026-12-21.json`
- `reports/evidence/v5-preview-network-guard-2026-12-21.json`
- `reports/evidence/v5-preview-blocked-audit-2026-12-21.json`
- `reports/evidence/v5-proactive-scheduler-2026-12-21.json`
- `reports/evidence/v5-proactive-controls-2026-12-21.json`
- `reports/evidence/v5-proactive-history-2026-12-21.json`
- `reports/evidence/v5-proactive-finding-action-2026-12-21.json`
- `reports/evidence/v5-proactive-action-status-2026-12-21.json`
- `reports/evidence/v5-proactive-action-decisions-2026-12-21.json`
- `reports/evidence/v5-proactive-action-auto-resolve-2026-12-21.json`
- `reports/evidence/v5-proactive-arabic-2026-12-21.json`
- `reports/evidence/v5-compute-worker-token-2026-12-21.json`
- `reports/screenshots/v5-qa-command.png`
- `reports/screenshots/v5-qa-command-dark.png`
- `reports/screenshots/v5-qa-mobile-dark.png`
- `reports/screenshots/v5-qa-simple.png`
- `reports/screenshots/v5-qa-professional.png`

## Honest limits of this QA

- This is a **layout/navigation smoke audit with an empty project**, not populated-data end-to-end coverage for all 33 views. Prior slice-specific browser audits cover populated flows for the newer V5 modules; older V4/V3 flows have unit/integration coverage and prior screenshots.
- It does **not** validate full WCAG conformance, full keyboard/screen-reader flows, Arabic localisation or RTL direction, manual colour contrast review, mobile touch interactions, performance budgets or Safari/Firefox.
- **No Arabic/RTL localisation** has been implemented/audited; the UI shell and V5 module labels are English-only.
- Audit viewports: 1440×1000 and 390×844 only (no tablet/4K).

## Automated WCAG/accessibility audit (axe-core)

Added an axe-core audit of every registered view in **three states**: Command mode warm light 1440×1000, Command mode refined dark 1440×1000 and Command mode refined dark 390×844 (33 views × 3 = 99 view-states). Tags scanned: `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`.

**Initial run:** 87 affected nodes from two serious rule types — `label-content-name-mismatch` (brand link, command-palette button) and `scrollable-region-focusable` (`#v3-conversations` scrollable Recent list without keyboard focus).

**Fixes in `v3-shell.js`:**

- derived the brand link's accessible name from its content (removed conflicting `aria-label`);
- command-palette button now uses its title as accessible name (matching visible ⌘K) instead of a shorter label;
- sidebar collapse/theme/panel buttons now include their visible glyph in the accessible name;
- Recent conversations list is keyboard focusable (`tabindex="0"`) and labelled `role="navigation"` / `aria-label="Recent conversations"`.

**Re-audit:** **0 violation nodes / 0 violation types in all 99 view-states**. Evidence: `reports/evidence/v5-qa-axe-2026-12-21.json`.

**Limits of axe audit:** automated checks only, with an empty project and without open modals/palettes/forms; they do not prove WCAG conformance, screen-reader usability, full keyboard interaction paths, meaningful focus order, or dynamic-state accessibility. Contrast was checked by axe on visible empty states only.

## Open-modal axe audit (20 modal forms)

Audited open modal states with axe-core using the same WCAG 2A/AA 2.1 tags, in Command light desktop. A small synthetic project was seeded through APIs so data-dependent modals could open.

**Audited modals (20):** missions-new, reality-new, memory-new, specs-new, variants-new, synthetic-persona, synthetic-run, outcome-new, outcome-usage, market-source, market-observation, market-opportunity, design-new, previews-new, compute-node, compute-lease, commercial-edition, commercial-plan, commercial-override, plugins-create.

**Result:** 0 violation nodes / 0 violation types in all 20 open modal states. Each modal title was present via the shared `role="dialog"` container, and Escape closed the modal during the audit.

**Limits:** empty form defaults only (no validation error states, populated form controls, dropdown-open states, toast/error states or confirmation dialogs); light desktop only; no manual keyboard focus-trap test or screen-reader check. Evidence: `reports/evidence/v5-qa-axe-modals-2026-12-21.json`.

## Modal keyboard focus-trap verification

Added an explicit Tab focus trap to `#v3-modal` in `v3-client.js`. Playwright verification on the **Record verified outcome** modal (10 focusable controls):

- modal opens with focus inside (`#oe-agent`);
- Shift+Tab from the first control (`#oe-type`) wraps to the last (`#oe-save`);
- Tab from the last control wraps to the first (`#oe-type`);
- a full 10-Tab cycle visits only modal controls and returns to the first;
- Escape closes the modal and returns focus to the invoking `＋ Record verified outcome` trigger.

Evidence: `reports/evidence/v5-qa-modal-keyboard-2026-12-21.json` (`pass: true`). **Limit:** one modal/tab sequence verified; not all 20 modals, no screen-reader test, palette focus trap or validation/error announcements.

## All-modal focus-trap sweep (20 modal forms)

Extended the Playwright check to all 20 V5 modal forms audited above (seeded synthetic persona/source/node/edition so data-dependent forms open). For each modal: focus opens inside; Shift+Tab from first control wraps to last; Tab from last wraps to first; Escape closes; focus returns to the exact invoking trigger.

**Result: 20/20 pass, 0 page errors** — including missions (15 focusables), commercial edition (29), plugins create (17), synthetic persona (14) and compute node (14). Evidence: `reports/evidence/v5-qa-modal-keyboard-all-2026-12-21.json`.

**Limit:** boundary-wrap and Escape return verified programmatically; full tab sequence not recorded for every control, no screen-reader/announcement testing, palette focus trap not covered, and no validation-error states.

## Command palette keyboard/focus verification

Added palette focus containment in `v3-client.js`: opening marks `#v3-app` inert and `aria-hidden` while the palette dialog is open; Tab/Shift+Tab cycles between the palette input and visible command buttons; closing restores the background and returns focus to the opener; Cmd/Ctrl+K is ignored while a modal is already open.

**Playwright result:** 19 palette focusables (input + 18 commands); input → commands → input cycle stays inside; Shift+Tab from input wraps to last command (17); Tab from last wraps to input; Escape closes, clears `inert`/`aria-hidden`, and returns focus to `#v3-palette-open`; Cmd+K over an open modal leaves palette closed and modal open. Evidence: `reports/evidence/v5-qa-palette-keyboard-2026-12-21.json`.

**Limit:** one command set/viewport verified; no screen-reader, typeahead announcement or palette error-state audit.

## Palette typeahead and toast announcements

Improved typeahead/status semantics:

- palette input now has `aria-controls="v3-palette-list"` and `aria-autocomplete="list"`;
- active command has an id and `aria-activedescendant` points to it, updating on ArrowUp/ArrowDown;
- palette result count / no-match message is exposed through a `role="status"` sr-only live region (`aria-live="polite" aria-atomic="true"`);
- toast now explicitly has `role="status" aria-live="polite" aria-atomic="true"`.

**Playwright result:** initial 18 commands available with `aria-activedescendant="palette-opt-0"`; ArrowDown moves active item/descendant to `palette-opt-1`; typing `missions` shows "1 command available" and resets active descendant to 0; typing nonsense shows "No matching command", removes active descendant and shows no command buttons. Empty outcome save surfaced a validation error in the visible polite/atomic status toast while the modal stayed open. Zero page errors. Evidence: `reports/evidence/v5-qa-palette-typeahead-2026-12-21.json`.

**Limit:** programmatic DOM attributes/status text verified; no actual screen-reader runtime or full keyboard run per command tested. Re-ran view axe audit after the change: zero violations in all 99 view-states.

## Populated-data view and axe audit (Command light desktop)

Seeded a fresh synthetic project through APIs/direct fixture state across: missions, reality evidence, memory (approved + proposed), handoff, autopilot prompt/gaps, proactive blocked finding, spec, challenger, model evolution review/measurements/evaluation, variants candidates/measurements/selection, synthetic persona/run/result, outcome + actual-billed usage, product source/observation/opportunity, design system/tokens/components/annotation, managed preview scope, compute node/heartbeat/lease, commercial edition/plan/override and context graph index. Then ran axe-core WCAG 2A/AA 2.1 and layout checks over all 33 Command views.

**Result after fixes:** all 33 views — **0 console errors, 0 document overflow, 0 view internal overflow, 0 axe violation nodes**. Eight populated screenshots captured: `reports/screenshots/v5-qa-populated-{missions,specs,outcomes,market,design,compute,commercial,synthetic}.png`. Evidence: `reports/evidence/v5-qa-populated-2026-12-21.json`.

**Findings fixed:** initial populated run showed one critical `select-name` violation each in **Missions** and **Smart Spec Builder** — transition category selects had no accessible name. Added `aria-label="Transition mission <title>"` and `aria-label="Transition specification <title>"`; re-run clean.

**Limits:** this audits view rendering with synthetic data, not every create/edit/transition flow; Objectives/Verify/Traceability and some older V4/V3 views were not populated in this seed; dark/mobile populated states, validation/error states, actual screen reader and cross-browser checks remain open.

## Populated dark desktop + mobile audit

Re-seeded the same synthetic project and ran axe-core WCAG 2A/AA 2.1 + layout over all 33 views in **refined dark** at 1440×1000 and 390×844.

**Initial mobile findings:**
- **Context Graph**: 43px internal horizontal overflow at 390px from long, unbreakable node `sourceRef`/metadata strings inside grid cards.
- **Traceability**: `scrollable-region-focusable` on the horizontally scrollable requirements table card (not keyboard reachable).

**Fixes:**
- CSS: `.setting-grid > * { min-width: 0; }` and `.view-inner .card { min-width: 0; overflow-wrap: anywhere; }` so grid cards can shrink and long technical metadata wraps.
- Traceability scroll card: `role="region" aria-label="Requirements traceability table" tabindex="0"`.

**Re-run result:** populated dark desktop and dark mobile — all 33 views each: **0 console errors, 0 document/view overflow, 0 axe violations**. Four dark-mobile populated screenshots published. Evidence: `reports/evidence/v5-qa-populated-responsive-2026-12-21.json`.

**Limits:** view rendering with seeded data only; no validation/error states, screen-reader runtime, Arabic/RTL, touch gestures, tablet/4K or Safari/Firefox coverage.

## Validation/error-state axe audit (20 modal forms)

Submitted each seeded modal with its default (empty) values and audited the resulting state with axe-core WCAG 2A/AA 2.1 and checked the toast semantics. (Two configuration modals had valid defaults and therefore succeeded rather than erroring.)

**Result:** 18 modals stayed open with a visible validation toast; 2 configuration modals succeeded and closed. **0 axe violation nodes across all 20 states.** Every visible toast carried `role="status"`, `aria-live="polite"`, `aria-atomic="true"` and a concrete validation message (for example: missing mission title, missing evidence, missing browser authorized domain, invalid edition key, invalid plugin slug, non-negative amount required). Evidence: `reports/evidence/v5-qa-validation-2026-12-21.json`.

**Limits:** light desktop, default field values only; no partial/invalid formats beyond empty required values, no server-side race/network failure states, no keyboard focus behavior in error states, no screen-reader runtime.

## Populated V4 governance views audit (Objectives / Verify / Traceability / Actions)

Seeded a fresh project through the V4 governance APIs: prompt with two requirements, one requirement verified with tests/commits/evidence and one implemented, an active objective with evidence-bearing done milestone, completed independent verification run with one verified finding, plus one decision action and pending approval. Verification readiness computed `ready: true`; traceability counts verified 1, implemented 1.

Ran axe-core WCAG 2A/AA 2.1 + layout on **Objectives, Verify Everything, Traceability and Actions** in:
- warm light desktop 1440×1000
- refined dark desktop 1440×1000
- refined dark mobile 390×844

**Result:** all 12 view-states — 0 console errors, 0 document/view overflow, 0 axe violations. Screenshots: `reports/screenshots/v5-qa-v4-objectives-light.png`, `v5-qa-v4-verify-light.png`, `v5-qa-v4-traceability-light.png`, `v5-qa-v4-traceability-dark-mobile.png`. Evidence: `reports/evidence/v5-qa-v4-populated-2026-12-21.json`.

**Limits:** rendering-only of these seeded governance states; no interactive transition flows, validation errors, screen-reader runtime, Arabic/RTL, tablet or cross-browser coverage.

## Arabic/RTL localisation foundation QA

Added a persisted shell locale preference (`shall.v3.locale`), document `lang`/`dir`, Arabic navigation labels, Arabic view headings/descriptions for all 33 views, Arabic shell labels (new chat, search, projects, recents, local workspace, composer placeholder), direction-aware sidebar/RTL CSS, and a Language & direction card in Settings. Core detailed form/body content remains English.

**Playwright result (desktop + mobile):**
- default English: `lang=en`, `dir=ltr`, English navigation/header;
- switch to العربية in Settings → `lang=ar`, `dir=rtl`, `localStorage=ar`, all 33 nav labels Arabic, all 33 header titles and available view `<h2>` headings Arabic, shell label and composer placeholder Arabic;
- reload preserves Arabic/RTL and all 33 Arabic nav labels;
- all 33 Command views in Arabic light desktop: 0 console errors, 0 document/view overflow, 0 axe WCAG 2A/AA violations;
- mobile 390×844 Arabic home + settings: `dir=rtl`, 0 overflow, 0 axe violations, 0 console errors;
- switch back to English → `lang=en`, `dir=ltr`, stored `en`, original English labels restored.

Evidence: `reports/evidence/v5-qa-arabic-2026-12-21.json`; screenshots `reports/screenshots/v5-qa-arabic-settings.png` and `v5-qa-arabic-mobile-settings.png`. Re-ran English view axe audit: still 0 violations in all 99 view-states.

**Limits:** **partial localisation** — navigation, shell labels and view headings/descriptions only; detailed forms, buttons, validation messages, data values and many panel labels stay English. Not reviewed by a native Arabic translator; no Arabic font/typography audit, no RTL check for charts/tables/rich messaging content, no screen-reader runtime.

## Authorized preview screenshot capture QA

Created a Managed Preview browser session authorizing host `127.0.0.1`, then triggered `Capture screenshot…` from the Previews UI for `http://127.0.0.1:3956/`. The runtime spawned Chrome headless and stored an explicit PNG evidence record; UI showed the capture and image.

**Result:** capture metadata width 1280 / height 900, PNG 100896 bytes, file endpoint HTTP 200 `image/png`, UI `img.naturalWidth = 1280`, zero console errors/overflow. An unauthorized host `https://evil.invalid/` was rejected with HTTP 400 and **no new capture**. Evidence: `reports/evidence/v5-preview-capture-2026-12-21.json`; screenshots `reports/screenshots/v5-preview-capture-ui.png` and `v5-preview-capture.png`.

**Limits:** one-shot owner-triggered capture only; no continuous live stream, UI automation, screenshot interpretation, automatic annotation, desktop/mobile emulator capture or click-through. Requires an installed Chrome (`SHALL_CHROME_PATH`); capture retains manual evidence only.

## Preview capture annotation QA

Captured an authorized local preview screenshot, then used the new Previews **Annotate…** modal to add coordinates (40%, 60%), severity `high` and a comment. UI showed the annotation and open status; Resolve moved it to resolved and removed the Resolve button.

**Checks:** missing Y coordinate → 400; X=140 out of range → 400; valid annotation stored open with x=40/y=60/severity=high/comment; UI displayed comment, coordinates, severity, open status; API and UI status resolved after click; zero console errors and zero overflow. Evidence: `reports/evidence/v5-preview-annotations-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-annotations-ui.png`.

**Limits:** annotations are manual text + optional percentage coordinates; no visual marker overlay burned into the image, no editing/deleting, no automatic backlog/finding creation, no screenshot interpretation or AI-generated annotations.

## Preview annotation marker overlay QA

Rendered annotation markers as numbered, focusable overlay chips on the screenshot frame (non-destructive; image file untouched). Playwright with a real captured preview: marker `left:40%`, `top:60%`, measured center **40.0%, 60.0%** of image; marker text `1`, role `note`, tabindex 0, aria-label/title contained the comment; after Resolve the marker gained the resolved style; zero console errors/overflow. Evidence: `reports/evidence/v5-preview-markers-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-markers-ui.png`.

**Limits:** static overlay markers only; no wiring to list item selection, no image-burning, no edit/delete or conversion to findings/backlog, no AI interpretation.

## Preview annotation → Action Required QA

Added explicit owner action **Create action…** on open preview annotations. Playwright on a real captured/annotated preview clicked the UI action and confirmed the dialog: annotation gained `actionItemId`, UI showed "action created" and removed the Create button, and an open Action Required item appeared with title `Review preview note: Increase spacing above the primary action`, kind `review`, custom detail (image URL, severity high, 40%/60%, comment) and options `fix`/`dismiss`. A second request for the same annotation returned 400; converting a resolved annotation returned 400; zero console errors/overflow. Evidence: `reports/evidence/v5-preview-annotation-action-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-annotation-action-ui.png`.

**Limits:** conversion creates one review item manually and does not edit code, auto-assign, or auto-fix. No bulk conversion, unlink, action resolution from the Previews view, edit/delete of annotations or AI interpretation.

## Multi-viewport preview capture modal QA

Replaced the capture URL prompt with a modal offering URL, viewport presets (desktop 1280×900, mobile 390×844, tablet 820×1180) and custom bounded width/height. Same-host default URL includes the runtime port. Playwright with real Chrome captured desktop then mobile from the same authorized preview session.

**Result:** captures 1280×900 (100835 bytes) and 390×844 (47892 bytes); UI images naturalWidth 1280 and 390 matching heights; two captures displayed; width 100 rejected 400 with capture count unchanged; zero console errors/overflow. Evidence: `reports/evidence/v5-preview-multiviewport-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-multiviewport-ui.png`.

**Limits:** one-shot static screenshots only; no live responsive preview, device emulation features (touch/DPR), tablet preset was not exercised in this run, no mobile emulator or interactive automation.

## Preview annotation edit/delete QA

Added **Edit…** (prefilled modal updating comment, severity optional X/Y) and **Delete…** (confirmation) for annotations not linked to an action item; linked annotations refuse edit/delete with HTTP 400. Playwright with a real captured preview containing one editable and one linked annotation: only 1 edit/delete button shown; Edit modal prefill matched values; changed to 55%/45%, high, updated comment and UI/API reflected new values with old comment removed; Delete removed the annotation while linked note stayed and edit/delete buttons became 0; linked PATCH/DELETE → 400; zero console errors/overflow. Evidence: `reports/evidence/v5-preview-annotation-edit-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-annotation-edit-ui.png`.

**Limits:** linked annotations remain immutable from Previews; no history/audit trail of annotation edits, restore/undo, bulk edit/delete or editing after action linking.

## Controlled preview browser actions QA (navigate + click)

Added owner-triggered **Navigate…** and **Click element…** actions driving isolated Chrome headless through the Chrome DevTools Protocol (temporary profile per action; URL host restricted to session-authorized domains; click selector validated; final URL rechecked). New preview actions table records type, target, status, final URL/title/text snippet; UI shows Current page and Page actions history.

**Playwright real run:** navigate default local URL → final `http://127.0.0.1:3949/#chat`, title `Shall Control Center — Workspace`, text snippet captured; Click element with `[data-view="settings"]` → final `…/#settings`, UI Current page updated and Page actions (2) shown. Unauthorized `https://evil.invalid/` navigate → HTTP 400, action count stayed 2; zero console errors/overflow. Evidence: `reports/evidence/v5-preview-actions-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-actions-ui.png`.

**Limits:** one owner-triggered navigate or single CSS click per isolated browser run; no multi-step autonomous loop, typing/form fill, hover/drag, screenshot interpretation, streaming or agent-initiated computer use. No network-level host blocking beyond URL validation (a clicked page could theoretically navigate externally inside the ephemeral profile before recheck); no touch/DPR emulation or desktop/emulator actions. Chrome required.

## Bounded multi-step preview script run QA (navigate / fill / click / wait)

Added **Run steps…** modal and `POST /api/v1/previews/:id/run`: owner-triggered 1–12 JSON steps (`navigate`, `click`, `fill`, `wait` ≤3000ms) executed sequentially in one isolated headless Chrome profile; validated URLs/selectors/values; stores completed/failed script runs and updates current URL. No autonomous scheduling/agent trigger.

**Playwright with a local form page:** Run steps modal executed navigate → fill `#name` with `Shall` → click `#go` → wait 100ms; recorded run completed, title `Preview Form QA`, text snippet `Form preview / Submit / Hello Shall`, UI Script runs (1) completed, current URL form page, zero console errors/overflow. Unauthorized navigate step → 400 and run count stayed 1; missing selector click → 400 and a failed script run was recorded with the selector error. Evidence: `reports/evidence/v5-preview-scripts-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-scripts-ui.png`.

**Limits:** one bounded owner-triggered batch, no loops/conditionals/scripting language/agent initiation, no file upload/hover/drag/keyboard shortcuts, no scheduled/repeated runs; Chrome required and stderr can appear in failure detail.

## Preview browser HTTP(S) host interception QA

Hardened both navigate/click and script runners with CDP `Fetch.enable`: every HTTP(S) request is continued only when its hostname is in the session's authorized domains, otherwise failed with `BlockedByClient`. Runners now start on `about:blank`, enable the guard before navigating to the target, and still recheck the final URL host.

**Real Chrome QA:** allowed page at `http://127.0.0.1:3943/` clicked a button doing `fetch('http://localhost:3943/data')` (Node control fetch to the same endpoint returned 200). Recorded script run completed with snippet `Network guard QA / Fetch localhost / blocked`, proving the unauthorized-host request was blocked; UI Script runs (1) completed; zero console errors/overflow. Evidence: `reports/evidence/v5-preview-network-guard-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-network-guard-ui.png`. Prior navigate/click and form-script Playwright QA were re-run successfully after the guard change.

**Limits:** guard applies to CDP-intercepted HTTP(S) requests from the preview page; it is not an OS-level firewall, and non-HTTP schemes/WebSocket traffic are not covered by this rule. No per-request allowlist UI or blocked-request log/panel; authorization remains domain-level.

## Preview blocked-request audit QA

Migration `0042_preview_blocked_requests` adds `blocked_json` to preview actions and script runs. Runners now return the blocked URL list (up to 50) alongside count; views expose `blocked: [...]`; Page actions and Script runs history show `blocked N: <first 3 URLs>`.

**Real Chrome QA re-run:** allowed 127.0.0.1 page fetched `http://localhost:3943/data` (Node control fetch 200); script run recorded `blocked: ["http://localhost:3943/data"]` and UI showed `blocked 1`; zero console errors/overflow. Evidence: `reports/evidence/v5-preview-blocked-audit-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-blocked-audit-ui.png`.

**Limits:** audit stores up to 50 denied URLs per action/script run; there is no dedicated filterable network log, request timestamps/methods/headers, per-request allowlist, or WebSocket/non-HTTP coverage.

## Background Proactive scan scheduler QA

Added `ProactiveScanScheduler` (`SHALL_PROACTIVE_SCAN_MS`, default 300000ms) started with the runtime scheduler when autoStart is enabled; migration `0043_proactive_scan_runs` stores completed/failed scan runs (started/finished, status, trigger scheduled, counts, error; latest 100 retained). API `GET /api/v1/intelligence/scan/status`; Proactive view shows interval, last completed time/counts or last error.

**Real runtime QA with `SHALL_PROACTIVE_SCAN_MS=1000`:** early status enabled true, last null; after 1.4s status last completed with started/finished timestamps, trigger scheduled, created 1; UI `Background scan every 1s · last completed Dec 21, 02:10 PM: +0 new, 1 seen, 0 resolved`; zero console errors/overflow. Unit test covers completed runs, two background ticks, stop, and failed scan persistence. Evidence: `reports/evidence/v5-proactive-scheduler-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-scheduler-ui.png`.

**Limits:** in-process `setInterval` (unref timer) tied to runtime lifetime, not an OS daemon/service; minimum interval 50ms, no UI schedule editor or pause control, no run-now serialization with the manual scan endpoint, no notifications/backlog/remediation from background scans.

## Proactive schedule controls + manual scan serialization QA

Migration `0044_proactive_scan_controls` adds `project_id` to scan runs and persisted `proactive_scan_settings` (enabled, interval_ms). `ProactiveScanScheduler.configure` changes interval/enabled state and restarts or stops the timer; startup reads saved schedule before env default. API `POST /api/v1/intelligence/scan/schedule` validates interval 50–86400000ms and persists. Manual `POST /intelligence/scan` now goes through the same scheduler (`trigger: manual`, projectId recorded) and returns 404 before scheduling for missing project. UI adds Pause background/Resume background, Interval… prompt and reflects saved interval.

**Real browser QA (1s initial interval):** initial enabled true/1000ms; Pause → UI `Background scan disabled` + Resume button, API enabled false and recent count 1 unchanged after 1.3s; Resume → enabled true/1000ms; Interval… 2s → UI `Background scan every 2s`/API 2000ms; manual Scan now added an audit run with trigger manual/projectId and counts (recent 1→2); DB `proactive_scan_settings` row enabled=1 interval_ms=2000; zero console errors/overflow. Evidence: `reports/evidence/v5-proactive-controls-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-controls-ui.png`.

**Limits:** still an in-process timer tied to runtime lifetime (not OS daemon); no cron/timezone/working-hours schedule; manual scan still synchronous HTTP and may take as long as the scan; schedule controls are owner-global (not per project); no notifications/backlog/remediation.

## Proactive scan run history UI QA

Proactive view now renders an expandable **Scan run history (N)** from `scan.recent` (latest 20 shown): timestamp, trigger, optional projectId, status, created/updated/resolved counts and error. Re-ran browser controls QA with 1s→pause→resume→2s→manual scan: history summary `Scan run history (2)`; rows `Dec 21, 02:13 PM · manual · project p_867ed653 · completed · +0/1/0` and `… · scheduled · completed · +1/0/0`; zero console errors/overflow. Evidence: `reports/evidence/v5-proactive-history-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-history-ui.png`.

**Limits:** history is display-only within Proactive view (no filter/pagination/export/delete); still latest 20 of 100 retained runs; scheduler remains in-process and manual scan synchronous.

## Proactive finding → Action Required QA

Migration `0045_proactive_finding_actions` adds `action_item_id` to proactive findings. `POST /api/v1/intelligence/findings/:id/action` creates an open Action Required **review** item for a project-scoped active finding (title `Review proactive finding: …`, detail with severity/category/impacts/recommended response/evidence, options investigate/acknowledge/dismiss, requestedBy `proactive_finding`) and links it. Duplicate conversion, inactive findings and findings without project scope are rejected 400. UI shows **Create action…** for active project findings and `action created` badge once linked.

**Real browser QA:** seeded a blocked prompt via temp DB, clicked Scan now in Proactive view, saw finding, clicked Create action… and confirmed; UI showed `action created` and no Create button; finding.actionItemId matched the new open review action item with full detail/options; duplicate request 400; zero console errors/overflow. Evidence: `reports/evidence/v5-proactive-finding-action-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-finding-action-ui.png`.

**Limits:** explicit single finding→Action Required review item only; no automatic creation driven by response policy, no linked-action status shown in Proactive, no unlink, bulk conversion, auto-remediation or backlog work-item creation.

## Proactive linked-action status + resolve QA

Finding views now include `actionItem` (id, title, status, resolution, resolvedAt/By) from the linked ActionCenter item; Proactive UI shows `action open` / other statuses instead of the generic created badge and offers **Resolve action…** for an open linked item. Resolving prompts for a note and calls the existing action-item resolve endpoint.

**Real browser QA:** blocked prompt → Scan → Create action → UI `action open` with Resolve action button; supplied note `Verified from Proactive QA`; UI changed to `action resolved` with no resolve button; action item status resolved with resolution note and resolvedBy; finding view actionItem showed resolved status; zero console errors/overflow. Unit assertions cover linked action open/resolved status. Evidence: `reports/evidence/v5-proactive-action-status-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-action-status-ui.png`.

**Limits:** only the linked review action is shown/resolvable from Proactive; no resolution options beyond note+resolved, reopen/reject/defer controls, unlink, bulk operations, or automatic resolution of linked action when a finding auto-resolves.

## Proactive linked-action decision modal + reopen QA

Proactive **Resolve action…** now opens a modal with decision select (`resolved` / `rejected` / `deferred`) and required resolution note, posting the selected status + `{decision, by:'owner', note}` to the existing action-item resolve endpoint. Closed, rejected or deferred linked actions show **Reopen action** (existing action-item reopen endpoint).

**Real browser QA:** Create action → Resolve action modal → deferred + note `Deferred pending owner review` → UI `action deferred` with Reopen button → Reopen action → UI `action open` with Resolve button → Resolve action modal → resolved + note `Verified from Proactive QA` → UI `action resolved`, no Resolve button, Reopen button present; final action status resolved with decision/by/note; zero console errors/overflow. Evidence: `reports/evidence/v5-proactive-action-decisions-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-action-decisions-ui.png`.

**Limits:** decisions are limited to resolved/rejected/deferred with required note; no expired status selection, unlink, bulk conversion, or automatic resolution of linked action when a finding auto-resolves.

## Proactive expired decision + linked-action auto-resolve QA

The linked-action decision modal now includes `expired`. When a background/manual scan auto-resolves a finding because its condition disappeared, any linked **open** Action Required item is now set to resolved with `resolvedBy: proactive_scan` and resolution note `Finding condition no longer detected by proactive scan`; non-open linked actions are left untouched.

**Real browser QA:** after deferred→reopen→resolved flow, reopened action → selected `expired` + note → UI `action expired` + Reopen button → reopened → fixed the blocked prompt in temp DB → clicked Scan now → UI showed `No active findings`; linked action became resolved by `proactive_scan` with the auto-resolve note; zero console errors/overflow. Unit test covers auto-resolve linked action closure. Evidence: `reports/evidence/v5-proactive-action-auto-resolve-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-action-auto-resolve-ui.png`.

**Limits:** auto-resolve only closes a linked action still in `open` status; it does not reopen, reject/defer, unlink, bulk-convert, create backlog work or auto-remediate. Only manual/background proactive scans trigger the sync; resolving a finding via dismiss/acknowledge does not alter the linked action.

## Arabic/RTL Proactive view + linked-action modal localisation QA

The Proactive view now localises its title/description (existing view metadata), scan controls, background status/history labels, finding card impact/response/evidence/policy labels, finding status/severity labels, action-status badges, action buttons, empty state and policy footer when locale is Arabic. The linked-action decision modal (title, explanation, decision labels, options, note label, Cancel/Save buttons) and required-note toast are localised too. `loadIntelligence` now calls `localizeRenderedView()` so direct re-renders after actions keep Arabic title/description.

**Playwright real QA in Arabic/RTL mode (1440 light, scheduler 1000ms):** html lang=ar, dir=rtl; title `الاستباقية`, Arabic description; `افحص الآن`, `نشطة`, `إقرار`, `إنشاء إجراء…`, `الأثر التقني:` and scan history displayed; overflow 0. Created action from finding → badge `إجراء مفتوح`; modal title `حل الإجراء المرتبط`, labels `القرار`/`ملاحظة الحل`, options `محلول/مرفوض/مؤجل/منتهي`, buttons `إلغاء/حفظ القرار`; selected expired + Arabic note → `إجراء منتهي` + `إعادة فتح الإجراء`, no resolve button; zero console errors. Evidence: `reports/evidence/v5-proactive-arabic-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-arabic-ui.png`.

**Limits:** localisation is scoped to the Proactive view and its linked-action modal; other views/forms, confirm/prompt strings (e.g., Create action confirmation, interval prompt), policy names/categories and dynamically stored finding text remain English. No native-speaker review or Arabic locale formatting beyond existing shell.

## Compute worker token registration/auth/rotation QA

Migration `0046_compute_worker_tokens` adds `worker_token_hash` + `worker_token_issued_at` to compute nodes. Node registration now issues a one-time `wt_…` worker token (hash stored; token returned once and shown in a modal with copy button). Worker heartbeat, lease acquire, renew and release require `x-compute-worker-token` when the node has a token hash; pre-token legacy nodes remain allowed for compatibility. Owner-only node status/token-rotation endpoints stay owner-scoped. UI stores the per-node token in browser local storage for its own heartbeat/lease actions and offers **Rotate token…** (new token shown once, old invalidated).

**Real browser QA:** registered node via UI → token modal (`wt_` prefix) saved; missing and wrong tokens on heartbeat → 401, correct token → 200; reload persisted token and UI heartbeat worked; UI acquired lease (worker-1/token-auth-qa), renewed and released it; rotated token → returned token differs, old token 401, new token 200; zero console errors/overflow. Unit/API test extended for registration token, token-rotation invalidation, 401 without/wrong token and token-authenticated heartbeat/acquire/renew/release flow. Evidence: `reports/evidence/v5-compute-worker-token-2026-12-21.json`; screenshot `reports/screenshots/v5-compute-worker-token-ui.png`.

**Limits:** token auth is per-node bearer token in local-storage UI (not OS keychain/short-lived credential), no worker enrollment approval/expiry/revocation-only-token flow beyond node status; legacy nodes without token hashes remain allowed; no transport encryption beyond existing local runtime; no worker install/LAN discovery/repo transfer/task execution/auto-scheduling.

## Remaining V5 gaps after this QA

- Real Computer Use / live browser or desktop preview streaming, screenshot interpretation and captured visual annotation flows.
- Actual worker installation/auth, repository/artifact transfer, task execution and automatic scheduling for the compute network.
- Payment/license/key/seat enforcement and automatic endpoint gating for commercial editions.
- Populated-data acceptance for every V5/V4 workflow, Arabic/RTL and fuller accessibility/responsive QA.


## V6 game modal accessibility audit (CP-117)

Axe-core WCAG 2 A/AA 2.1 audit of five newer V6 game modals — **Budget & cost, Creative Studios, Monetization sandbox, Builds, Workforce** — in three states: Command warm light desktop 1440×1000, Command dark desktop 1440×1000 and Command dark mobile 390×844 (15 modal-states total).

- **Initial result:** Workforce modal had **12 `select-name` violations** — the per-role AgentOrg dropdowns had no accessible name. Fixed in `v3-client.js` by adding `aria-label="AgentOrg agent for <role name>"` to every agent select.
- **Re-audit:** **0 violation nodes / 0 violation types in all 15 modal-states**; zero console errors. Evidence: `reports/evidence/v6-qa-axe-modals-light-desktop-2026-12-21.json`, `...dark-desktop...json`, `...dark-mobile...json`.
- **Limits:** automated axe checks only on those five modals; no screen-reader, dynamic validation/error states, full keyboard/trap testing for these new modals, or other V6 states. Existing V5 audit limits still apply.
