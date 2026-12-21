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
- `reports/screenshots/v5-qa-command.png`
- `reports/screenshots/v5-qa-command-dark.png`
- `reports/screenshots/v5-qa-mobile-dark.png`
- `reports/screenshots/v5-qa-simple.png`
- `reports/screenshots/v5-qa-professional.png`

## Honest limits of this QA

- This is a **layout/navigation smoke audit with an empty project**, not populated-data end-to-end coverage for all 33 views. Prior slice-specific browser audits cover populated flows for the newer V5 modules; older V4/V3 flows have unit/integration coverage and prior screenshots.
- It does **not** validate WCAG conformance, full keyboard/screen-reader flows, Arabic localisation or RTL direction, colour contrast measurements, mobile touch interactions, performance budgets or Safari/Firefox.
- **No Arabic/RTL localisation** has been implemented/audited; the UI shell and V5 module labels are English-only.
- Audit viewports: 1440×1000 and 390×844 only (no tablet/4K).

## Remaining V5 gaps after this QA

- Real Computer Use / live browser or desktop preview streaming, screenshot interpretation and captured visual annotation flows.
- Actual worker installation/auth, repository/artifact transfer, task execution and automatic scheduling for the compute network.
- Payment/license/key/seat enforcement and automatic endpoint gating for commercial editions.
- Populated-data acceptance for every V5/V4 workflow, Arabic/RTL and fuller accessibility/responsive QA.
