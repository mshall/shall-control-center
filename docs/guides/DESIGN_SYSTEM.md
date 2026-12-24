# Vanthor Design System — implemented baseline and backlog

Brand identity is defined canonically under [`brand/vanthor/`](../../brand/vanthor/README.md): approved palette and semantic design tokens live in [`design-tokens.json`](../../brand/vanthor/design-tokens.json), with artwork and placement rules in [`brand-guidelines.md`](../../brand/vanthor/brand-guidelines.md). This guide records the interface baseline and backlog and does not override those tokens.

The existing Vanthor shell has CSS variables/themes and a branded header; this round did not redesign the product. Current verified interface behavior includes:

- Sidebar project switcher with active state and explicit project target on requests.
- Mode selector in Command Center (Ask default; Plan/Execute/Review/Research/Discuss).
- Agent discovery cards with status fields, checkbox, test/enable/disable, handoff workflow.
- Accessible labels/buttons for discovery controls; safe `esc()` escaping of dynamic strings.
- PWA manifest, icon and service worker already present; API calls bypass cache.

Not completed: full premium design-token overhaul, Midnight theme, density/reduced-motion/high-contrast controls, comprehensive responsive/RTL layout verification, complete keyboard/focus audit, WCAG 2.2 AA verification, virtualized histories, screenshot-driven visual QA.

The existing Vanthor UI is an operational shell, not a claim of completed premium redesign. Any design work must preserve explicit project/mode safety controls and never re-introduce active-project override of execution targets.
