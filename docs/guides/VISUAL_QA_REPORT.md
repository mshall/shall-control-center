# Visual QA Report — 2026-12-21 synthetic smoke

## What was actually run

Headless Google Chrome via a temporary `playwright-core` client (not added as a product dependency) against an **isolated synthetic database** (`SHALL_DATA_DIR=/tmp/shall-visual/data`, port 3996). Two synthetic projects (“Synthetic Atlas”, “Synthetic Beacon”), synthetic initiatives and one synthetic mixed Arabic/English prompt were created. No live project data was used.

Artifacts in `reports/screenshots/`:

- `maturation-desktop-overview-light.png` (1440×1000)
- `maturation-desktop-command-center-light.png`
- `maturation-desktop-agents-light.png`
- `maturation-desktop-agents-dark.png`
- `maturation-mobile-agents-dark.png` (390×844)
- `maturation-mobile-command-center-dark.png`
- `maturation-visual-smoke.json` — measured metrics, console/page error capture, discovery/save state.

## Verified in this smoke

- Desktop: sidebar/project active state, tab switch to Command Center, mode selector contains ask/plan/execute/review/research/discuss; synthetic Arabic/mixed prompt renders in user bubble with `waiting for capacity` and honest no-local-model error; action log present.
- Integrations → **Discover installed agents** renders 11 adapter cards, reports 7 installed and 0 enabled (read-only discovery). Ticking DeepSeek and **Save selected agents** persisted selection, showed “Saved and verified · 1 selected · 1 enabled…”, and displayed card enabled state.
- Display path is redacted to `~/…` for home directories; page contains no `/Users/shall` path in agent grid.
- Mobile 390×844: discovery + save and Command Center layouts inspected; measured `scrollWidth === innerWidth` (390) on both (after fix), no horizontal page overflow; theme switch visible; composer usable.
- Console errors: 0; page errors: 0; mobile page errors/console errors: 0.
- Dark and light theme switching captured on desktop Integrations; mobile dark captured.

## Defects found and fixed during smoke

1. Module-scoped tab loaders were unreachable from the classic tab switcher; exposed loaders and deep-link retry.
2. Mobile layout had no breakpoint: sidebar squeezed main content, horizontal overflow 590px on 390px viewport. Added responsive CSS; now scrollWidth 390/390.
3. Mobile composer editor collapsed to a narrow column due to inline flex; forced full-row editor on small screens; inspected corrected screenshot.
4. Agent cards exposed full `/Users/<owner>` paths in screenshots; redacted to `~/…` in UI.
5. Rendered shell module had a template-literal apostrophe escaping syntax break; fixed and re-ran `node --check` on all 3 rendered scripts.
6. Agent table/list server tab loading bug also would have blocked deep links; fixed alongside loader exposure.

## Not yet verified visually

This is a **smoke subset**, not full visual acceptance. Still open: all required synthetic conversations (large/technical financial tables, nested task lists, complex code diff, test report, Mermaid/architecture, citations, handoff/approval/recovery UI), tablet breakpoint (e.g. 768px), Arabic RTL layout-wide checks beyond a mixed user bubble, sidebar expanded/collapsed states, long-conversation virtualization, empty/loading/error/offline states, keyboard-only traversal/focus, contrast/WCAG 2.2 AA audit, reduced motion/high contrast, layout shift/scroll stability. Do not claim full premium visual acceptance.
