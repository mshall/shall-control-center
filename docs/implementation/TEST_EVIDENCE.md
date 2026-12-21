# Test Evidence — 2026-12-21

## V3.0 addendum slice

### V4.0 governance slice

Recorded result after V4 root-shell, inbox, traceability, objectives and verification: **504 tests, 503 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/v4.test.js` (4) and `apps/local-runtime/test/v4-product-api.test.js` (3). Full suite includes migration 0017, backup fixture rows for all five new tables, and tests for root `/` vs `/classic`, requirement evidence gates, objective milestone evidence gates, verification independence/readiness, and inbox aggregation of action items + approvals. No V4-specific browser screenshot audit yet; prior V3 screenshots are unchanged.

### V5.0 adaptive experience slice

Still **504 tests, 503 pass, 0 fail, 1 skipped** after adding mode assertions to `v4-product-api.test.js`. Headless Chrome synthetic audit (`reports/evidence/v5-adaptive-visual-2026-12-21.json`): simple default nav = Home, Chat, Backlog, Progress, Action Required, Settings; professional adds Agents/Plugins/Artifacts/Automations/Remote; command adds Objectives/Verify Everything/Traceability; active project preserved across all switches; objective creation, verification run creation and traceability table (2 rows) work through the UI; zero console errors; 1440×1000 zero horizontal overflow. Screenshots: `reports/screenshots/v5-command-center-light.png`, `v5-objectives-light.png`, `v5-verify-light.png`, `v5-traceability-light.png`. No dark/mobile/Arabic audit for V5 yet.

### V5.0 Proactive Intelligence slice

**508 tests, 507 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/proactive.test.js` (3) and `apps/local-runtime/test/v5-product-api.test.js` (1). Full suite includes migration `0018_proactive_intelligence`, backup fixture row for `proactive_findings`, dedupe/auto-resolve/policy/evidence action tests and project-scoped HTTP isolation. Headless Chrome synthetic audit (`reports/evidence/v5-proactive-visual-2026-12-21.json`): detected blocked prompt, rendered evidence, scan re-run did not duplicate, response policy changed to `recommend`, zero console errors, 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-proactive-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Missions lifecycle slice

**513 tests, 512 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/missions.test.js` (4) and `apps/local-runtime/test/v5-missions-api.test.js` (1); full suite covers migration `0019_missions`, backup fixture mission fields + `mission_events` row, immutable history triggers, lifecycle evidence/reason gates, replan before/after history, project isolation, and legacy objective status sync. Headless Chrome synthetic audit (`reports/evidence/v5-missions-visual-2026-12-21.json`): UI created mission draft with explicit exclusions; moved draft→assessing; expanded history contained created + status_changed; active project preserved; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-missions-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Engineering Reality Engine slice

**518 tests, 517 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/reality.test.js` (4) and `apps/local-runtime/test/v5-reality-api.test.js` (1); full suite covers migration `0020_reality_engine`, backup fixture capability/evidence rows, seven-dimension state progression, TTL/revision/environment staleness, requirement-blocker cap, proof evidence, incidents/readiness and HTTP project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-reality-visual-2026-12-21.json`): created capability proposed; added requirements evidence → specified; `SHOW ME PROOF` displayed reference; revision change made evidence stale and state proposed; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-reality-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Prompt Autopilot slice

**521 tests, 520 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/autopilot.test.js` (2) and `apps/local-runtime/test/v5-autopilot-api.test.js` (1); full suite covers migration `0021_prompt_autopilot`, backup fixture run/gap rows, exact gap detection with verified/superseded exclusions, config $0 spend rejection, evidence-gated `corrected`/`verified`, stop semantics, plan-only output and HTTP isolation. Headless Chrome synthetic audit (`reports/evidence/v5-autopilot-visual-2026-12-21.json`): analyzed project with a pending criterion, gap displayed, bounded plan modal showed `plan_only_not_executed` and `maxSpendUsd`, gap verified with evidence, zero console errors, 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-autopilot-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Session Handoff slice

**524 tests, 523 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/handoff.test.js` (2) and `apps/local-runtime/test/v5-context-handoff-api.test.js` (1); full suite covers migration `0022_session_handoff`, backup fixture handoff/event rows, versioning, explicit exclusions/permission-not-granted, $0 budget rejection, claim/reservation/revoke/events, tamper detection and coexistence with existing `/api/v1/handoffs` routes. Headless Chrome synthetic audit (`reports/evidence/v5-handoff-visual-2026-12-21.json`): created versioned handoff from prompt with $0 budget; claimed as target agent; verified hash; revoked with reason; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-handoff-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Personal AI Memory slice

**527 tests, 526 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/memory.test.js` (2) and `apps/local-runtime/test/v5-memory-api.test.js` (1); full suite covers migration `0023_personal_memory`, backup fixture entry/version rows, scope isolation, explicit vs inferred approval, approval/rejection/expiry/soft delete, append-only version triggers, project resolution and HTTP isolation. Headless Chrome synthetic audit (`reports/evidence/v5-memory-visual-2026-12-21.json`): inferred memory created proposed, approved, pinned, version history visible; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-memory-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Smart Spec Builder slice

**530 tests, 529 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/specs.test.js` (2) and `apps/local-runtime/test/v5-spec-api.test.js` (1); full suite covers migration `0024_smart_specs`, backup fixture spec/requirement/version rows, six classifications, workflow gates, owner-only approval, immutable version triggers, mission conversion scope/exclusions, append-only versions and HTTP project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-specs-visual-2026-12-21.json`): created classified spec, REVIEW→APPROVE, created mission linked with owner scope, suggestion excluded and out-of-scope exclusion carried; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-specs-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Universal Context Graph slice

**533 tests, 532 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/contextGraph.test.js` (2) and `apps/local-runtime/test/v5-context-graph-api.test.js` (1); full suite covers migration `0025_context_graph`, backup fixture node/edge rows, canonical index counts/provenance, idempotent re-index, impact across canonical record types, inferred evidence requirement, stale observed handling, manual link, search and HTTP project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-graph-visual-2026-12-21.json`): indexed prompt/requirement/criteria graph, observed `contains` relationships shown, impact modal opened with affected nodes/provenance summary, zero console errors, 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-graph-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 AI Challenger slice

**536 tests, 535 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/challenger.test.js` (2) and `apps/local-runtime/test/v5-challenger-api.test.js` (1); full suite covers migration `0026_challenger`, backup fixture review/point rows, structured point types/fact classes/confidence, independent reviewer gate, decision outcomes/conditions, immutable decided reviews, summary and HTTP project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-challenger-visual-2026-12-21.json`): created challenge, added opinion-classified assumption with evidence, submitted via independent reviewer, decided revise with condition; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-challenger-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 memory context injection slice

**537 tests, 536 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `apps/local-runtime/test/v5-memory-integration.test.js` (1): seeded active local Ollama model and stub `codingModelCall`; created project, global_engineering, personal and other-project memories; submitted an `ask` prompt; scheduler completed it; the local chat system message contained project + global approved memory and never personal/other-project memory; original prompt_text remained unchanged; output and `Memory` step confirmed. No migration or new browser UI in this slice.

### V5.0 Startup Templates slice

**540 tests, 539 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/templates.test.js` (2) and `apps/local-runtime/test/v5-templates-api.test.js` (1); full suite covers migration `0027_startup_templates`, backup fixture template row, five built-ins, preview no side effects, custom create/version/duplicate/export/import, instantiate project+spec, non-owner template suggestions, workspace validation and HTTP isolation. Headless Chrome synthetic audit (`reports/evidence/v5-templates-visual-2026-12-21.json`): built-in preview showed sideEffects none; use created Synthetic Template Co with 1 DRAFT spec and switched active project; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-templates-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Intelligent Model Evolution slice

**543 tests, 542 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/modelEvolution.test.js` (2) and `apps/local-runtime/test/v5-model-evolution-api.test.js` (1); full suite covers migration `0028_model_evolution`, backup fixture review/measurement/champion/event rows, qualification gates, required metrics, promotions only on measured improvements, keep-champion path, manual promotion/rollback, append-only event triggers and HTTP validation. Headless Chrome synthetic audit (`reports/evidence/v5-modelevolution-visual-2026-12-21.json`): candidate created, five required measurements recorded, evaluated promote (wins 4, ties 1), promoted with previous champion, rolled back with reason; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-modelevolution-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Operational Trust slice (Diagnose Shall)

**546 tests, 545 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/health.test.js` (2) and `apps/local-runtime/test/v5-health-api.test.js` (1); covers database integrity/migrations, backup freshness warning/ok, failed prompt warnings, stale lease critical classification, QA/proactive/action facts, project isolation and HTTP validation. Headless Chrome synthetic audit (`reports/evidence/v5-diagnose-visual-2026-12-21.json`): from Settings opened Diagnose Shall; modal rendered status, DB integrity, backup freshness, checks, no-score policy and repair suggestions; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-diagnose-light.png`. No migration in this slice; still schema 28.

### V5.0 Parallel Variants slice

**549 tests, 548 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/variants.test.js` (2) and `apps/local-runtime/test/v5-variants-api.test.js` (1); full suite covers migration `0029_variants`, backup fixture group/variant/measurement/decision rows, worktree project validation, subjective flags/direction/leaders, missing metrics, reason-required selection/rejection, append-only decisions and HTTP project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-variants-visual-2026-12-21.json`): created group, two candidates, subjective usability measurements, comparison policy/values, selected variant with reason and decision history; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-variants-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Synthetic Personas & Journey Testing slice

**552 tests, 551 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/syntheticUsers.test.js` (2) and `apps/local-runtime/test/v5-synthetic-api.test.js` (1); full suite covers migration `0030_synthetic_personas`, backup fixture persona/run rows, persona configuration/validation, planned-run result gates, evidence requirement, synthetic labels, summary numerator/denominator, mean calculations and HTTP project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-synthetic-visual-2026-12-21.json`): created persona with accessibility/permissions/test-data, planned onboarding run, recorded result with evidence and accessibility finding, summary 1/1 and human-research disclaimer visible; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-synthetic-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Engineering Cost per Outcome slice

**555 tests, 554 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/outcomeEconomics.test.js` (2) and `apps/local-runtime/test/v5-outcome-economics-api.test.js` (1); full suite covers migration `0031_outcome_economics`, backup fixture outcome/usage rows, evidence/verifier gates, class rules (allocation method, unavailable amount), class-separated sums, paid cost-per-outcome basis, tokens/retries/unknowns and project/time filtering. Headless Chrome synthetic audit (`reports/evidence/v5-outcomes-visual-2026-12-21.json`): recorded verified requirement and actual-billed usage $1.5 with tokens/duration/retry; UI showed verified outcome, $1.5 paid cost/outcome, actual_billed class, cost basis and data limitations; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-outcomes-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Product Intelligence slice

**558 tests, 557 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/productIntelligence.test.js` (2) and `apps/local-runtime/test/v5-product-intelligence-api.test.js` (1); full suite covers migration `0032_product_intelligence`, backup fixture source/observation/opportunity rows, URL/date/source-type validation, duplicate URL rejection, observation evidence/price/confidence/review, opportunity owner-decision gate, landscape disclaimers and project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-market-visual-2026-12-21.json`): recorded pricing source, $10/month observation, marked reviewed, proposed opportunity, accepted with owner decision; disclaimers visible; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-market-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Shall Design Studio slice

**560 tests, 559 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/designStudio.test.js` (1) and `apps/local-runtime/test/v5-design-studio-api.test.js` (1); full suite covers migration `0033_design_studio`, backup fixture system/token/component/annotation rows, token upsert/direction, component notes/status, annotation lifecycle, explicit checklist readiness, approval/export and HTTP project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-design-visual-2026-12-21.json`): created system, color token light/dark, Button with accessibility/RTL/source, annotation resolved, review checks cleared, system approved; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-design-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Managed Preview / Computer Use control-state slice

**563 tests, 562 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/previews.test.js` (2) and `apps/local-runtime/test/v5-preview-api.test.js` (1); full suite covers migration `0034_preview_sessions`, backup fixture session/event rows, browser domain and desktop/mobile app gates, takeover/handover, instruction, pause/resume, end/revoke reason, agent-operation assertion, append-only event triggers and project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-previews-visual-2026-12-21.json`): created scoped browser preview, takeover, instruction, returned control, paused/resumed, ended; event sequence matched; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-previews-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Multi-Device Compute Network slice

**566 tests, 565 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/computeNetwork.test.js` (2) and `apps/local-runtime/test/v5-compute-network-api.test.js` (1); full suite covers migration `0035_compute_network`, backup fixture node/lease rows, node capability validation, heartbeat/network health, classification/capacity gates, worker-owned renew/release, expiry recovery, pause/revoke and project isolation. Headless Chrome synthetic audit (`reports/evidence/v5-compute-visual-2026-12-21.json`): registered node with specs/runtimes/model/tools, heartbeat online, acquired/renewed/released lease; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-compute-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 Commercial Readiness slice

**569 tests, 568 pass, 0 fail, 1 skipped** (`vendor/cezar` submodule in local symlink setup). Added `packages/shall-product/test/commercialReadiness.test.js` (2) and `apps/local-runtime/test/v5-commercial-api.test.js` (1); full suite covers migration `0036_commercial_readiness`, backup fixture edition/plan/override/event rows, edition validation, plan assignment, feature defaults/overrides/expiry/clear, 22-feature overview, append-only events and boundary notes. Headless Chrome synthetic audit (`reports/evidence/v5-commercial-visual-2026-12-21.json`): created edition with features + seat 1, assigned plan, added contract override limit 2, cleared override; zero console errors; 1440×1000 zero overflow. Screenshot `reports/screenshots/v5-commercial-light.png`. No dark/mobile/Arabic audit for this view yet.

### V5.0 cross-view QA (CP-059)

**569 tests, 568 pass, 0 fail, 1 skipped** after the QA fix. Headless Chrome audits over isolated temp runtime (fresh empty project): Command light desktop, Command dark desktop, Command dark mobile 390×844 (all 33 views each), Simple light (6 visible views) and Professional light (18 visible views). Zero console/page errors and zero document/view horizontal overflow after fixing Plugins runtime-boundary text with `overflow-wrap:anywhere` (4px view overflow at 390px dark). Evidence `reports/evidence/v5-qa-command-2026-12-21.json`, `v5-qa-responsive-2026-12-21.json`, `v5-qa-modes-2026-12-21.json`; screenshots `reports/screenshots/v5-qa-command.png`, `v5-qa-command-dark.png`, `v5-qa-mobile-dark.png`. Limits: empty-project layout/navigation smoke QA; no populated all-view acceptance, WCAG, Arabic/RTL, contrast, touch or cross-browser coverage. Report: `V5_QA_REPORT.md`.

### V5.0 automated WCAG/accessibility QA (CP-061)

**569 tests, 568 pass, 0 fail, 1 skipped** after accessibility shell fixes. axe-core tags `wcag2a`,`wcag2aa`,`wcag21a`,`wcag21aa` across all 33 views in three Command states (light desktop, dark desktop, dark mobile 390×844; 99 view-states). Initial 87 nodes from `label-content-name-mismatch` (brand, palette) and `scrollable-region-focusable` (conversations list); fixed in `v3-shell.js`; re-audit **0 nodes / 0 types in all 99**. Evidence `reports/evidence/v5-qa-axe-2026-12-21.json`. Automated empty-project, closed-modal checks only; not full WCAG/manual keyboard/screen-reader or Arabic/RTL coverage.

### V5.0 open-modal axe audit (CP-062)

**569 tests, 568 pass, 0 fail, 1 skipped** (no code change this round). axe-core WCAG 2A/AA 2.1 tags audit of 20 open V5 modal forms in Command light desktop with a seeded synthetic project (missions, reality, memory, specs, variants, synthetic persona/run, outcome/usage, market source/observation/opportunity, design, previews, compute node/lease, commercial edition/plan/override, plugins create): **0 violation nodes/types**. Evidence `reports/evidence/v5-qa-axe-modals-2026-12-21.json`. Limits: empty defaults, light desktop, no validation error/toast/dropdown or manual focus-trap/screen-reader QA.

### V5.0 modal keyboard focus-trap verification (CP-063)

**569 tests, 568 pass, 0 fail, 1 skipped** after adding modal Tab focus trap. Playwright on Record verified outcome modal: focus opens inside, 10 focusables; Shift+Tab first→last, Tab last→first; full 10-Tab cycle stays inside and returns to first; Escape closes and returns focus to trigger. Evidence `reports/evidence/v5-qa-modal-keyboard-2026-12-21.json`. One modal only; no screen-reader/palette/error-announcement audit.

### V5.0 all-modal keyboard focus-trap sweep (CP-064)

**569 tests, 568 pass, 0 fail, 1 skipped** (no code change). Playwright over all 20 V5 modal forms (with seeded synthetic persona/source/node/edition): focus opens inside, Shift+Tab first→last wrap, Tab last→first wrap, Escape closes and returns focus to exact trigger — **20/20 pass, 0 page errors**. Evidence `reports/evidence/v5-qa-modal-keyboard-all-2026-12-21.json`. Limits: boundary wrap/Escape only; no per-control full sweep, screen-reader/announcements, palette or validation states.

### V5.0 command palette keyboard/focus verification (CP-065)

**569 tests, 568 pass, 0 fail, 1 skipped** after palette focus containment change. Playwright: app inert/aria-hidden while palette open, 19 focusables cycle forward and backward within palette, Escape restores background/focus, Cmd+K over open modal is ignored. Evidence `reports/evidence/v5-qa-palette-keyboard-2026-12-21.json`. One state/set; no screen-reader or typeahead announcement audit.

### V5.0 palette typeahead and toast announcements (CP-066)

**569 tests, 568 pass, 0 fail, 1 skipped** after typeahead/live-region changes. Playwright verified active descendant reset/arrow movement, result-count and no-match live status text, removed descendant/empty list on nonsense filter, and validation toast with role=status/polite/atomic visible while modal stays open. Evidence `reports/evidence/v5-qa-palette-typeahead-2026-12-21.json`. Re-ran axe all views: zero violations in 99 view-states. Limits: no actual screen-reader runtime or per-command keyboard sweep.

### V5.0 populated-data view + axe audit (CP-068)

**569 tests, 568 pass, 0 fail, 1 skipped** after fixing two populated-state select labels. Fresh seeded synthetic project spanning missions, reality, memory, handoff, autopilot, proactive, specs, challenger, model evolution, variants, synthetic journeys, outcomes, product intelligence, design, previews, compute, commercial and context graph; axe-core WCAG 2A/AA 2.1 + layout across all 33 Command views → 0 console errors, 0 overflow, 0 violation nodes after fixes. Initial run found critical `select-name` in Missions and Specs transition selects; added aria-labels; re-run clean. Evidence `reports/evidence/v5-qa-populated-2026-12-21.json`; 8 populated screenshots in `reports/screenshots/v5-qa-populated-*.png`. Limits: view rendering, not every interaction; V4 objectives/verify/traceability not populated here; dark/mobile populated, validation/error, screen-reader and cross-browser pending.

### V5.0 router champion consumption (CP-069)

**574 tests, 573 pass, 0 fail, 1 skipped** after router integration. Added `packages/shall-router/test/routerChampions.test.js` (4 tests) and `apps/local-runtime/test/v5-router-champion-api.test.js` (1). Covers main-router champion preference, non-live champion fallback, category inference/explicit override/invalid rejection, persisted routing audit metadata, role routing champion boost with benchmark gates retained, and API `taskCategory`/champion capacity roundtrip. Full router suite 58 pass.

### V5.0 populated dark desktop + mobile QA (CP-070)

**574 tests, 573 pass, 0 fail, 1 skipped** after mobile fixes. Re-seeded synthetic V5 project; axe-core WCAG 2A/AA 2.1 + layout across all 33 views at dark 1440×1000 and dark 390×844. Initial mobile findings: Graph 43px view overflow from long metadata; Traceability scroll table region not focusable. Fixed grid min-width/overflow-wrap CSS and traceability region `tabindex=0` + label. Re-run: both states all 33 views 0 errors/overflow/violations. Evidence `reports/evidence/v5-qa-populated-responsive-2026-12-21.json`; four dark-mobile screenshots. Limits: render-only, no validation/error/SR/RTL/touch/cross-browser.

### V5.0 validation/error-state axe audit (CP-071)

**574 tests, 573 pass, 0 fail, 1 skipped** (no code change). Submitted 20 open V5 modals with empty/default values; 18 error states remained open with concrete validation toast (role=status, aria-live=polite, aria-atomic=true); 2 valid-default configuration modals succeeded. axe-core WCAG 2A/AA 2.1 across all 20 states: 0 violation nodes. Evidence `reports/evidence/v5-qa-validation-2026-12-21.json`. Limits: light desktop, empty values only, no partial-format/server failure, keyboard error focus or screen-reader runtime.

### V5.0 populated V4 governance views audit (CP-072)

**574 tests, 573 pass, 0 fail, 1 skipped** (no code change). Seeded V4 governance APIs: 2 requirements (1 verified, 1 implemented), active objective + evidence-bearing milestone, completed verification run with verified finding, decision action + pending approval; readiness true. axe WCAG 2A/AA 2.1 + layout on Objectives, Verify Everything, Traceability, Actions in light desktop, dark desktop, dark mobile → all 12 view-states 0 console errors/overflow/axe violations. Evidence `reports/evidence/v5-qa-v4-populated-2026-12-21.json`; four screenshots. Limits: seeded rendering only; no interactive transitions, validation errors, screen-reader, RTL, tablet/cross-browser.

### V5.0 Arabic/RTL localisation foundation (CP-073)

**574 tests, 573 pass, 0 fail, 1 skipped** after locale/RTL changes. Playwright: Settings en→ar switch sets lang=ar/dir=rtl/storage=ar, all 33 nav labels + header/view h2 Arabic, shell labels/placeholder Arabic; reload persists; 33 Arabic views light desktop 0 errors/overflow/axe and mobile home/settings 0 errors/overflow/axe; en switch restores ltr/English. Evidence `reports/evidence/v5-qa-arabic-2026-12-21.json`; 2 screenshots. English axe re-audit still zero in 99 view-states. Limits: partial localisation (detailed UI English), no native review, typography/rich-content/SR audit.

### V5.0 one-shot authorized preview screenshot capture (CP-074)

**575 tests, 574 pass, 0 fail, 1 skipped** after preview capture feature. Added `previews.test.js` capture test with mock runner + full browser QA using real Chrome headless: authorized local URL captured 1280×900 PNG (100896 bytes), stored under data/previews with temporary profile cleanup, served project-scoped image/png, UI displayed img naturalWidth 1280; unauthorized host rejected 400 with no new capture. API capture/list/file routes; UI action added. Evidence `reports/evidence/v5-preview-capture-2026-12-21.json`; screenshots `reports/screenshots/v5-preview-capture-ui.png`, `v5-preview-capture.png`. Limits: owner-triggered one-shot only; no live stream/automation/interpretation/automatic annotation.

### V5.0 preview capture annotations (CP-075)

**575 tests, 574 pass, 0 fail, 1 skipped** after preview annotation feature. Extended preview unit test for annotation validation/status. Playwright: real capture → Annotate modal with 40%/60%, severity high, comment → API/UI show open annotation and coordinates; Resolve → status resolved/UI button gone; missing Y and X=140 → 400; no console errors/overflow. Evidence `reports/evidence/v5-preview-annotations-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-annotations-ui.png`. Limits: manual annotations only; no overlay burn-in/edit/delete/AI interpretation/finding creation.

### V5.0 preview annotation marker overlays (CP-076)

**575 tests, 574 pass, 0 fail, 1 skipped** after marker overlay change. Playwright real capture+annotation: marker left/top 40%/60%, measured center 40.0%/60.0%; numbered text 1; role note/tabindex 0/aria-label+title include comment; resolved class after Resolve; zero console errors/overflow. Evidence `reports/evidence/v5-preview-markers-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-markers-ui.png`. Limits: non-destructive static overlay only; no list interaction, burning, edit/delete, conversion or AI interpretation.

### V5.0 preview annotation → Action Required (CP-077)

**575 tests, 574 pass, 0 fail, 1 skipped** after annotation→action link. Extended preview unit test for link/idempotency. Playwright real captured/annotated UI: Create action… confirmed, annotation actionItemId set, UI shows action created/no create button; action item open kind review with full detail/options fix,dismiss; resolved and duplicate conversions 400; zero errors/overflow. Evidence `reports/evidence/v5-preview-annotation-action-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-annotation-action-ui.png`. Limits: single explicit manual review item, no auto-fix/assignment/bulk/unlink or resolution from Previews.

### V5.0 multi-viewport preview capture modal (CP-078)

**575 tests, 574 pass, 0 fail, 1 skipped** after modal/UI change. Playwright real Chrome: modal preset defaults 1280×900 same-origin URL incl. port; captured desktop 1280×900 and mobile 390×844; UI images naturalWidth 1280/390, two captures displayed; width 100 → 400 and count unchanged; zero errors/overflow. Evidence `reports/evidence/v5-preview-multiviewport-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-multiviewport-ui.png`. Limits: static capture only; no live responsive preview, touch/DPR emulation, tablet run or interaction.

### V5.0 preview annotation edit/delete (CP-079)

**575 tests, 574 pass, 0 fail, 1 skipped** after edit/delete changes. Extended preview unit test for edit validation/delete/linked immutability. Playwright real capture with editable+linked annotations: 1 edit/delete button each; edit prefill matched; changed 55%/45%/high/comment reflected and old removed; delete worked while linked note remained; linked PATCH/DELETE 400; zero errors/overflow. Evidence `reports/evidence/v5-preview-annotation-edit-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-annotation-edit-ui.png`. Limits: no edit history/undo/bulk, linked immutable.

### V5.0 controlled preview browser actions (CP-080)

**576 tests, 575 pass, 0 fail, 1 skipped** after preview actions. Added preview unit test for injected action runner (authorized-host enforcement, current URL, navigate/click recording, post-run URL recheck, revoked session rejection). Real Chrome/CDP browser QA: navigate → `#chat`, click `[data-view="settings"]` → `#settings`, title/text snippets recorded, UI Current page and Page actions (2); unauthorized host 400/action count unchanged; zero errors/overflow. Evidence `reports/evidence/v5-preview-actions-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-actions-ui.png`. Limits: one owner-triggered action per isolated run; no autonomous loop/type/form fill/streaming/agents/network-level interception.

### V5.0 bounded multi-step preview script runs (CP-081)

**577 tests, 576 pass, 0 fail, 1 skipped** after script-run feature. Added preview unit test for injected script runner covering validation bounds, navigate/fill/click/wait normalization, current URL use, unauthorized host, failed run audit. Real Chrome QA on local form page: UI Run steps modal executed navigate→fill `Shall`→click→wait; completed run snippet `Form preview / Submit / Hello Shall`, UI Script runs (1); unauthorized navigate 400/no new run; missing selector 400 with failed run recorded; zero errors/overflow. Evidence `reports/evidence/v5-preview-scripts-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-scripts-ui.png`. Limits: one bounded batch, no loops/conditionals/agent initiation/network-level host interception/upload/hover/drag.

### V5.0 preview HTTP(S) host interception (CP-082)

**577 tests, 576 pass, 0 fail, 1 skipped** after Fetch guard hardening (unit assertions check allowedHosts passed to injected runners). Real Chrome QA: allowed 127.0.0.1 page fetching `http://localhost:3943/data` (Node control fetch 200) yielded run snippet `Network guard QA / Fetch localhost / blocked`; UI Script runs (1); zero errors/overflow. Prior navigate/click and form script QA re-run successfully. Evidence `reports/evidence/v5-preview-network-guard-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-network-guard-ui.png`. Limits: HTTP(S) CDP Fetch guard only; not firewall/WebSocket/non-HTTP; no blocked-request panel.

### V5.0 blocked preview request audit (CP-083)

**577 tests, 576 pass, 0 fail, 1 skipped** after blocked audit columns. Unit script-run mock asserts `blocked` URL list persisted. Real Chrome QA re-run: blocked fetch yields `blocked: ["http://localhost:3943/data"]`, UI shows `blocked 1`; zero errors/overflow. Evidence `reports/evidence/v5-preview-blocked-audit-2026-12-21.json`; screenshot `reports/screenshots/v5-preview-blocked-audit-ui.png`. Limits: URL list capped at 50 per run/action, not a filterable log; no per-request allowlist/WebSocket/non-HTTP coverage.

### V5.0 background Proactive scan scheduler (CP-084)

**578 tests, 577 pass, 0 fail, 1 skipped** after scheduler + unit test (completed/failed run persistence, background ticks, stop). Real runtime QA with `SHALL_PROACTIVE_SCAN_MS=1000`: status enabled with no run early; after 1.4s last completed with started/finished timestamps, trigger scheduled, created 1; UI interval and last completed counts shown; zero errors/overflow. Evidence `reports/evidence/v5-proactive-scheduler-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-scheduler-ui.png`. Limits: in-process unref setInterval, not OS daemon; no UI schedule/pause, manual-run recording/serialization, notifications or remediation.

### V5.0 Proactive schedule controls + manual scan serialization (CP-085)

**578 tests, 577 pass, 0 fail, 1 skipped** after controls; scheduler/API tests assert manual project run recorded and configure bounds/enabled state. Real browser QA: 1s initial; Pause → disabled + recent count unchanged after 1.3s; Resume → enabled/1000ms; Interval 2s → enabled/2000ms UI; manual scan recorded trigger manual/projectId recent 1→2; DB settings row enabled=1/interval=2000; zero errors/overflow. Backup fixture required new settings row; fixed. Evidence `reports/evidence/v5-proactive-controls-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-controls-ui.png`. Limits: in-process timer not daemon, no cron/timezone, synchronous manual scan, controls owner-global, no notifications/backlog/remediation.

### V5.0 Proactive scan run history UI (CP-086)

**578 tests, 577 pass, 0 fail, 1 skipped** after UI-only history. Re-ran controls QA: expanded history shows `Scan run history (2)`, manual/project p_867ed653 +0/1/0 and scheduled +1/0/0 rows; zero errors/overflow. Evidence `reports/evidence/v5-proactive-history-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-history-ui.png`. Limits: display-only, latest 20 shown of 100 retained, in-process scheduler.

### V5.0 proactive finding → Action Required (CP-087)

**578 tests, 577 pass, 0 fail, 1 skipped** after finding-action link (extended proactive unit/API assertions for link, duplicate, inactive restriction). Real browser QA: blocked prompt → Proactive Scan now → Create action… → finding.actionItemId matches open review action item with detail/options; UI action created/no button; duplicate 400; zero errors/overflow. Evidence `reports/evidence/v5-proactive-finding-action-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-finding-action-ui.png`. Limits: explicit manual single conversion; no policy-driven auto creation, unlink/bulk/backlog creation.

### V5.0 proactive linked-action status + resolve (CP-088)

**578 tests, 577 pass, 0 fail, 1 skipped** after linked status query/join and UI resolve control; unit assertions cover actionItem open→resolved. Real browser QA: Create action → UI action open + Resolve action → note accepted → UI action resolved/no button; action-item resolved with decision/by/note and finding.actionItem resolved; zero errors/overflow. Evidence `reports/evidence/v5-proactive-action-status-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-action-status-ui.png`. Limits: only note+resolved from Proactive, no reject/defer/reopen/unlink/bulk/auto-resolve.

### V5.0 Proactive action decision modal + reopen (CP-089)

**578 tests, 577 pass, 0 fail, 1 skipped** after UI decision modal/reopen handlers (no new unit test). Real browser QA: Create→Resolve modal deferred+note→UI action deferred+Reopen→Reopen→action open→Resolve modal resolved+note→UI action resolved/no Resolve+Reopen; final action resolved decision/by/note; zero errors/overflow. Evidence `reports/evidence/v5-proactive-action-decisions-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-action-decisions-ui.png`. Limits: no expired decision, required note, no unlink/bulk/auto-resolve.

### V5.0 expired decision + auto-resolve linked action (CP-090)

**578 tests, 577 pass, 0 fail, 1 skipped** after expired option and auto-resolve SQL (unit test extended for linked action resolution). Real browser QA: deferred/reopen/resolved then expired modal→UI action expired; reopened then fixed blocked prompt DB + Scan now→No active findings; action resolved by proactive_scan with note; zero errors/overflow. Evidence `reports/evidence/v5-proactive-action-auto-resolve-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-action-auto-resolve-ui.png`. Limits: only open linked actions auto-close on scan clear; no manual finding-action sync/unlink/bulk.

### V5.0 Arabic/RTL Proactive localisation (CP-091)

**578 tests, 577 pass, 0 fail, 1 skipped** after UI localisation only. Real Playwright Arabic mode (1440 light, 1000ms scheduler): lang ar/dir rtl, Arabic title/desc, scan/active/acknowledge/create action/technical impact labels, scan history, action open badge; modal Arabic title/labels/options/buttons; expired+Arabic note→action expired/reopen; overflow 0; zero console errors. Evidence `reports/evidence/v5-proactive-arabic-2026-12-21.json`; screenshot `reports/screenshots/v5-proactive-arabic-ui.png`. Limits: Proactive view/modal only; other views/forms, confirms/prompts, policy/category/stored text remain English; no native review.

### V5.0 compute worker token auth + rotation (CP-092)

**578 tests, 577 pass, 0 fail, 1 skipped** after token auth (API test extended for registration token, 401 missing/wrong, rotation invalidation, token-authenticated lifecycle). Real browser QA: UI register → modal token wt_ prefix; missing/wrong heartbeat 401/correct 200; reload persisted token heartbeat works; UI lease acquire/renew/release; rotate old 401/new 200; zero errors/overflow. Evidence `reports/evidence/v5-compute-worker-token-2026-12-21.json`; screenshot `reports/screenshots/v5-compute-worker-token-ui.png`. Limits: localStorage bearer token, legacy no-hash nodes allowed, no cryptographic signing/approval expiry/install/transfer/execution.

### V6.0 first slice — primary tabs + Game Studio project/GDD/engine foundation (CP-093)

**579 tests, 578 pass, 0 fail, 1 skipped** after adding `gameStudio.test.js` (project + deterministic GDD versions/assumptions, engine discover/configure/not-detected validation). Real Playwright 1440×1000 light: three primary tabs visible; Code/Game Studio views open with shared composer; permission options exactly Auto/Manual/Full Admin Access; model first option AUTO; original concept entered from Game Studio created game project + draft GDD v1; GDD modal shows 35 sections + assumptions; engine discovery reports Godot/Unity/Unreal not_detected on this Mac; Chat return + reload state; zero console errors/overflow. Evidence `reports/evidence/v6-shell-game-studio-2026-12-21.json`; screenshot `reports/screenshots/v6-shell-game-studio.png`. Limits: permission enforcement/model invocation not wired; no engine integration/build/creative studio/playable game/mobile/store yet; GDD deterministic only.

### V6.1 owner-approved 53B branding (CP-094)

**583 tests, 582 pass, 0 fail, 1 skipped** after adding `branding.test.js` (4 tests: originals/hashes/XML safety; legacy override migration+backup+custom preservation; shared resolver/theme/surface-tone/a11y/mixed tone; routes/icon dimensions/manifest/packaging/missing-source/mismatch) and extending relay PWA assertions. Real Playwright `v61-branding-qa-2026-12-21.json`: expanded light/dark/midnight/high-contrast/system wordmark correct (`logo-light`/`logo-dark`), collapsed mark 28 px, mobile topbar mark 24 px across 1440/1728/768/393/430/landscape, 200% zoom no overflow, mixed-tone light panel in dark theme uses light wordmark, Arabic RTL no mirror/overflow, welcome official mark/old S absent, service worker cache migration removes old `shall-shell-v2`, keeps `unrelated-keep`, has `shall-shell-v6-brand-53B`; zero console errors. `node scripts/build-brand-assets.mjs --check` produced 20 derivatives. Evidence `reports/screenshots/v61-branding-contact-sheet.png` + selected `v61-*.png`; guide `docs/guides/BRANDING.md`. Limits: actual Dock/Finder, browser-tab strip/home-screen install/PWA relaunch, real device/screen-reader, GitHub README render and PDF/report branding unverified; Windows/Linux/iOS/Android targets not present.

### V6 composer authority — permissions + explicit model selection (CP-095)

**588 tests, 587 pass, 0 fail, 1 skipped** after adding `permissions.test.js` (3 service tests: mode mapping/defaults, scoped grant expiry/revocation/audit, invalid inputs fail closed), `v6-permissions.test.js` (2 API tests: Manual read-only rejection + Full Admin grant lifecycle/revoke/audit; explicit local model binding and unsupported/missing model 400), plus migration count/fixture updates. Browser QA `reports/evidence/v6-permissions-qa-2026-12-21.json`: Auto/Manual/Full Admin labels; Manual execution rejected and no prompt row; Full Admin modal shows project scope + protected boundaries + 5 durations; cancel restores Manual; session grant creates active backend grant, status/expiry shown, stored preference full_admin; sent prompt row has `permission_mode=full_admin`, `permission_grant_id` matching active grant; Settings shows grant + revoke; revoke returns active grants 0 with `grant_created`/`grant_revoked` audit. One expected browser console 400 from negative Manual rejection (no unexpected app errors). Screenshots `v6-permissions-scope-modal.png`, `v6-permissions-granted-chat.png`, `v6-permissions-settings-granted.png`. Limits: no Manual reviewable-proposal approve-once workflow; revoke mid-provider-CLI not interruptive; no actual local-model execution run for explicit execution model/full-admin edit path.

### V6 Game Studio production foundation (CP-096)

**590 tests, 589 pass, 0 fail, 1 skipped** after adding 2 `gameStudio.test.js` cases (GDD traceability/approval/isolated workspace scaffold/$0-default budget/cost denial/provider catalogue; provider catalogue local vs unconnected). Browser QA `reports/evidence/v6-game-studio-production-qa-2026-12-21.json`: created Lantern Meadows via guided modal, creative provider catalogue shown, GDD v1 approved through modal (status approved), default $0 denied $5 estimate, raising budget to $10 allowed $5 estimate with spent remaining $0, cost events include denied+estimate, workspace files `game-project.json`, `README.md`, latest-gdd JSON created, zero console errors. Screenshots `v6-game-production-page.png`, `v6-game-budget-denied.png`, `v6-game-budget-allowed.png`. Limits: no asset generation/import, engine project/build, actual charge, editable GDD sections; budget checks are non-charging estimates/denials only.

### V6 playable reference game — Lantern Meadows (CP-097)

**591 tests, 590 pass, 0 fail, 1 skipped** after adding `v6-game-reference.test.js`: deterministic src/dist identity + SHA manifest, no external URLs/network in game files, runtime validation/routes/MIME/manifest, missing/corrupt build errors. Playwright `reports/evidence/v6-game-reference-qa-2026-12-21.json`: real keyboard movement; collection + WebAudio running/soundEvents=2; reload save restored position/firefly f0; all 3 levels completed to `all_complete`; 3 distinct levels with shadows in levels 2/3; measured 60 fps / 16.67 ms avg / ~200 frames; mute toggles; Classic→Twilight reset and palette state; Arabic title/HUD + RTL; SW controller/ready and offline reload with zero failed requests; mobile D-pad visible and touch moved player; zero console errors; zero external requests. Screenshots 8 × `v6-game-reference-*.png`. Build command `node scripts/build-game-reference.mjs`. Docs `docs/guides/V6_REFERENCE_GAME.md`, `game/reference/README.md`. Limits: web slice only — Android adb/gradle absent; Xcode 27.2 simulator SDK exists but no iOS wrapper/signing/build; engines not detected; actual low-end device perf/store/monetization/multiplayer/native-speaker review pending.

### V6 Manual action proposals (CP-098)

**592 tests, 591 pass, 0 fail, 1 skipped** after adding a `permissions.test.js` proposal lifecycle test and updating `v6-permissions.test.js` (Manual execute now stages a proposal; inbox lists exact action; approve once queues/consumes; reject cancels; Auto needs no proposal). Browser QA `reports/evidence/v6-manual-proposals-qa-2026-12-21.json`: Manual execute created waiting prompt/proposal (context workspace-write gated), Chat showed Awaiting manual approval, Action Required showed exact requested action and project scope, Approve once consumed approval at execution start and left no pending inbox item, reject set proposal rejected + prompt cancelled, Auto execute queued with permission_mode=auto and proposal count 0, zero console errors. Screenshots `v6-manual-proposal-pending-chat.png`, `v6-manual-proposal-actions.png`. Limits: action-scope proposal, not code-diff preview; no per-tool approval inside approved run; provider CLI in-flight revocation pending.

### V6 model invocation / AUTO fallback / strict explicit selection (CP-099)

**595 tests, 594 pass, 0 fail, 1 skipped** after adding `v6-model-routing.test.js` (3 tests using a real createApp scheduler + `codingModelCall` stub): explicit local model id invoked and answer completed; explicit failure calls only that model and reports no automatic substitution; AUTO local exhaustion falls back from `a-bad-model` to `b-good-model`, records fallback/failure steps, never calls discovered `z-discovered-model`, and has no paid provider path. Real Ollama is not installed here, so actual HTTP model transport and real execution-mode model override remain unverified; these tests prove app wiring/selection behavior without claiming a live model run.

### V6 iOS native simulator wrapper (CP-100)

**596 tests, 595 pass, 0 fail, 1 skipped** after adding `v6-ios-wrapper.test.js` (WKWebView/scheme handler/no remote origin/path traversal/build script/evidence/screenshot checks). Real build: Xcode 27.2 simulator SDK, target arm64-apple-ios17.0-simulator, ad-hoc signed `LanternMeadows.app` with bundled game assets; installed and launched on booted iPhone 18 Pro simulator; screenshot `reports/screenshots/v6-game-reference-ios-simulator.png` shows the game at 60 fps. Build evidence `reports/evidence/v6-reference-ios-build-2026-12-21.json`, script `node scripts/build-lantern-ios.mjs`. Retina canvas sizing bug found and fixed (backing store W*DPR/H*DPR). Limits: simulator only; no device provisioning/App Store/icon asset catalog, no Android (adb/gradle absent), no engine build.

### V6 Creative Studios (CP-101)

**597 tests, 596 pass, 0 fail, 1 skipped** after adding a `gameStudio.test.js` Creative Studios test (deterministic Character/World/Animation generation, version increment, world bounds/shape, animation validation/approval, safe SVG import accept/reject matrix). Real Playwright QA `reports/evidence/v6-creative-studios-qa-2026-12-21.json`: generated Ember Fox character, Generated Meadow world (seed 42), Hop Clip animation via modal; two SVG previews loaded; animation check valid + approved; safe owner SVG uploaded/imported; zero console errors. Screenshot `v6-creative-studios.png`. Limits: local procedural art/spec only; not production asset-quality, no AI/3D/audio studios, not wired into playable game/engine or game workforce roles.

### V6 monetization sandbox + remote game review (CP-102)

**598 tests, 597 pass, 0 fail, 1 skipped** after adding a `gameStudio.test.js` sandbox test and relay game-review assertions. Browser QA `reports/evidence/v6-monetization-qa-2026-12-21.json`: default sandbox off/0/real payments false/ads false; enabled; earned 3+3 virtual sparks; purchased Twilight Frame for 6; balance 0; entitlement owned; ledger spend6/earn3/earn3; real-payment attempt 400; zero console errors. Screenshot `v6-monetization-sandbox.png`. Remote relay test: authenticated GET `/game/` and `/game/game.js` through authoritative proxy; unauthenticated `/game/` 401. Limits: virtual currency/entitlements only; not applied to playable game/store/revenue; remote review in-process relay, not real phone.

### V6 revocation in flight + shell continuity (CP-103/104)

**599 tests, 598 pass, 0 fail, 1 skipped** after adding the `v6-model-routing.test.js` mid-turn revocation test. It starts an abortable Full Admin model call, revokes the grant during the call, observes `abortedRuns:1`, aborted signal, blocked prompt with `permission/grant-revoked-in-flight`, no stored answer, one call and `grant_revoked` audit. Provider CLI receives the same combined signal and post-dispatch guard but was not run with a real provider. Browser QA `reports/evidence/v6-shell-continuity-qa-2026-12-21.json`: distinct Chat/Code/Game drafts preserved across switches, waiting Manual prompt visible in Chat + Code active work, reload while Game restores tab + draft, switching to Chat restores conversation/waiting message + Chat draft, 3 draft keys, zero console errors. Limits: waiting prompt not live model turn; no persisted scroll/unsent attachments/contextual subnav.

### V6 durable checkpointed builds (CP-105)

**601 tests, 600 pass, 0 fail, 1 skipped** after adding `gameBuilds.test.js` (2 tests: simulated interruption after first checkpoint resumes remaining steps without repeating verify-sources; startup recovery marks running interrupted, resume completes, invalid targets/missing game fail closed, failed step recorded). Browser QA `reports/evidence/v6-build-jobs-qa-2026-12-21.json`: started real `web_reference` build from Game Studio Builds modal, completed with all three checkpoints + output `verified 5 web build files`, zero console errors; screenshot `v6-build-jobs.png`. Limits: only static web/iOS simulator wrapper targets; no engine/Android build, no in-flight process cancel, no cross-process lease, no upload/store.

### V6 generated world play binding (CP-106)

Browser QA `reports/evidence/v6-generated-world-qa-2026-12-21.json`: world asset seed 42 created via API, Creative Studios UI link `/game/?world=…` present, opening it loaded a single generated level with matching wall/firefly geometry and 4 fireflies; all four collected and exit reached → `all_complete`, `runComplete=true`; zero console errors. Screenshot `v6-generated-world-play.png`. Existing `v6-game-reference.test.js` extended; deterministic dist rebuilt. Limits: explicit query link only, no engine export or default-level binding.

### V6 generated character + animation play binding (CP-107)

Browser QA `reports/evidence/v6-character-animation-qa-2026-12-21.json`: generated Ember Fox character and Hop Clip animation; Creative Studios links expose `/game/?character=…` and `/game/?character=…&anim=…`; opening animation link produced `hasCharacter=true`, `characterLoaded=true`, `animationClip=hop`, `animationFrames=4`, level meadow; real ArrowRight movement still moved player; zero console errors. Screenshot `v6-character-animation-bound.png`. Reference test extended for validators/transform; dist rebuilt deterministically. Limits: URL-query play binding only, no engine graph/persisted default.

### V6 persisted play defaults (CP-108)

**602 tests, 601 pass, 0 fail, 1 skipped** after adding a `gameStudio.test.js` play-defaults test (same-game/kind validation, partial merge, animation-character rule/auto-clear, base64 URL round trip, clear). Browser QA `reports/evidence/v6-play-defaults-qa-2026-12-21.json`: three active buttons clicked; profile complete with world/character/animation names and query params; modal shows active IDs; Play this game popup loaded generated world + character + `glide` animation (4 fireflies, playing); zero console errors. Screenshots `v6-play-defaults-modal.png`, `v6-play-defaults-game.png`. Limits: local per-game play defaults only, not engine export/cloud sharing.

### V6 Android wrapper prepared (CP-109)

**603 tests, 602 pass, 0 fail, 1 skipped** after adding `v6-android-wrapper.test.js` static source/asset/evidence assertions. Offline Android WebView wrapper project, Gradle files, manifest (no INTERNET permission), MainActivity host-limited asset interception and bundled validated game assets are prepared. Evidence `reports/evidence/v6-reference-android-build-2026-12-21.json`: `apkBuilt=false`, `status=prepared_toolchain_missing`, missing gradle/adb/ANDROID_HOME/sdkmanager. **No APK, emulator or device run exists**; Android remains partial.

### V6 Audio + Cinematic Studios (CP-110)

**604 tests, 603 pass, 0 fail, 1 skipped** after adding a `gameStudio.test.js` Audio/Cinematic test (specs, frequency calculation, validation, versioning, preview SVG, list). Browser QA `reports/evidence/v6-audio-cinematic-qa-2026-12-21.json`: generated Lantern Chime (triangle 330Hz [0,4,7] → 330/415.77/494.44), clicked WebAudio preview (count=1 + toast), generated Shadow Beat 3-shot storyboard with character asset, zero console errors; screenshot `v6-audio-cinematic-studios.png`. Limits: specs/previews only — no sample library, rendered video/timeline/engine export or game audio binding.

### V6 generated audio cue binding (CP-111)

Browser QA `reports/evidence/v6-audio-binding-qa-2026-12-21.json`: Bound Chime audio asset created, UI `Play with audio` link exposed `/game/?audio=…`, game loaded `hasAudioCue=true` / 3 frames, focused keyboard + moved/teleported onto a firefly → f0 collected, soundEvents=1, audioState=running; zero console errors. Existing reference test extended; dist rebuilt. Limits: URL-query cue only; only collect uses custom cue; no engine audio bank/persisted default.

### V6 game workforce planning (CP-112)

**605 tests, 604 pass, 0 fail, 1 skipped** after adding `gameWorkforce.test.js` (12-role seed/idempotence, game-scoped assignment/update/validation/removal). Browser QA `reports/evidence/v6-workforce-qa-2026-12-21.json`: 12 roles, planning boundary text, Game Designer planned → `Owner-planned`, then activated (`active · Owner-planned`); zero console errors; screenshot `v6-game-workforce.png`. Limits: planning metadata only — no AgentOrg/task execution, hiring/payment/permissions/workload.

### V6 full five-asset play defaults (CP-113)

Browser QA `reports/evidence/v6-play-defaults-full-qa-2026-12-21.json`: active world, character, glide animation, audio cue and cinematic storyboard set on a game; profile `fullSet=true` with `world/character/anim/audio/cine` params; Play this game popup reported generated level, characterLoaded, glide, hasAudioCue 3 frames, hasCinematic 3 shots/lantern, intro caption shown; zero console errors; screenshot `v6-play-defaults-five-assets.png`. Product test extended for audio/cinematic defaults and fullSet. Limits: query play only; cinematic only shows first caption, not rendered sequence/video; no engine export.

### V6 workforce AgentOrg planning link (CP-114)

Browser QA `reports/evidence/v6-workforce-agent-qa-2026-12-21.json`: standard AgentOrg bootstrap created 6 agents; workforce dropdown offered 7 options incl. planning slot; linked Game Designer planning role to Architect (ag_11dd3128) → assignment agentId/agentName/assignee=Architect, modal displays agent; zero console errors; screenshot `v6-game-workforce-agent.png`. Product test extended for same-org link, foreign/missing agent rejection, unlink. Limits: optional link is planning metadata only; no work-item assignment/execution/scheduling/permissions/payment.

### V6 real Android debug APK (CP-115)

Direct Android SDK 35 build (cmdline-tools installed locally, platform 35/build-tools 35 via sdkmanager): javac --release 17 → aapt2 compile/link with bundled assets → d8 (including inner class) → zip classes.dex → zipalign → debug keystore/apksigner. `apksigner verify` passes v2/v3; `aapt2 dump badging` confirms package/version/min 24/target 35/MainActivity/label/icon; `aapt2 dump permissions` lists no permissions; APK contains classes.dex + assets/www files. Evidence `reports/evidence/v6-reference-android-build-2026-12-21.json`, artifact `reports/builds/LanternMeadows-debug.apk` 37,980 bytes SHA abdb…; `v6-android-wrapper.test.js` extended. Limits: **no emulator/device run**, no release signing/store, no device performance; Gradle wrapper and adb absent.

### V6 Android offline emulator run (CP-116)

Installed platform-tools/emulator 37.3.10/system image `android-35;google_apis;arm64-v8a`; created AVD `shall_api35`, booted headless. Updated stale boundary copy, rebuilt dist + signed debug APK (37,980 bytes, SHA f957d037…4455c), clean-uninstalled/reinstalled and verified on-device APK hash matched. WiFi/data disabled (`wifi_on=0`), no INTERNET permission; cold launch topResumed MainActivity; screenshot First Light 46 fps/21.7ms; six touch-right taps moved fox right, timer advanced, 47 fps/21.3ms; logcat no fatal/AndroidRuntime/Chromium console errors. Evidence `reports/evidence/v6-android-emulator-qa-2026-12-21.json`; screenshots `v6-android-emulator-initial.png` + `v6-android-emulator-moved.png`. Emulator killed after QA. Limits: emulator only — no physical device, other API levels, release signing/store, battery/thermal; no engine builds.

### V6 game modal axe audit (CP-117)

Axe WCAG 2 A/AA 2.1 on Budget & cost, Creative Studios, Monetization sandbox, Builds, Workforce modals in light desktop, dark desktop, and dark mobile (15 states). Initial: 12 `select-name` violations in Workforce agent selects; fixed with per-role `aria-label`. Re-audit: 0 violation nodes/types in all 15 states, zero console errors. Evidence `reports/evidence/v6-qa-axe-modals-{light-desktop,dark-desktop,dark-mobile}-2026-12-21.json`. Limits: automated checks only; no screen-reader/full keyboard/dynamic error-state coverage or WCAG conformance claim.

### V6 real Godot engine discovery/configure (CP-118)

Installed Godot 4.8 locally; isolated API/browser QA: before discovery engines empty; discover returned Godot `detected` v4.8 at `/Applications/Godot.app` plus Unity/Unreal `not_detected`; UI showed v4.8 and Configure action, configure persisted `status=configured`, capabilities `automationVerified=false`; creating a game with engine `godot` succeeded; zero console errors. Evidence `reports/evidence/v6-godot-discovery-qa-2026-12-21.json` + `v6-godot-engine-detected.png`. Limits: real detection/registration only — no Godot project/import/export/engine automation or build verified.

### V6 Godot project scaffold headless-run (CP-119)

**606 tests, 605 pass, 0 fail, 1 skipped** after adding a Game Studio test for `createGodotProject` (configured-engine/game preconditions, generated project.godot/main.tscn/main.gd/README content, project ref persistence, auto engine/missing-dataDir rejection, refresh). Browser QA `reports/evidence/v6-godot-scaffold-qa-2026-12-21.json`: configured Godot, clicked Create/refresh Godot project, four files existed and card showed ref. Real engine run: `/Applications/Godot.app/Contents/MacOS/Godot --headless --path <temp>/game-projects/<id>/godot --quit-after 8` → exit 0, marker `SHALL_GODOT_SCAFFOLD_OK: Godot Lantern Trial`, no timeout; zero browser console errors. Screenshot `v6-godot-scaffold-created.png`. Limits: minimal editable 2D lights demo, not a full engine version/export of Lantern Meadows; no export presets/templates, store build, automated completion or runtime input test; only headless load marker verified.

### V6 Godot scaffold with active generated world (CP-120)

Generated + pinned Godot Lantern World; create/refresh generated 5 files incl. world.json (`source=active_generated_world`), main.gd with walls/fireflies/start/exit; browser QA `reports/evidence/v6-godot-scaffold-world-qa-2026-12-21.json` + `v6-godot-scaffold-world.png`; real Godot 4.8 headless exit 0 with marker `SHALL_GODOT_SCAFFOLD_OK`, no timeout; zero browser errors. Product test extended (worldUsed, 4 fireflies, 6 walls, GDScript geometry, world.json/README). Limits: minimal 2D demo with generated geometry, not full reference engine game/export/build; no automated input/completion run in engine.

### V6 Godot scaffold headless scripted self-test (CP-121)

Browser QA `reports/evidence/v6-godot-scaffold-selftest-qa-2026-12-21.json` + `v6-godot-scaffold-selftest.png`: 6 generated files incl. verify.gd; Godot 4.8 `--headless --quit-after 8` exit 0 marker; `--headless --script res://verify.gd` exit 0, `SHALL_GODOT_SCAFFOLD_COMPLETE after 0.1s`, `SHALL_GODOT_SELFTEST_DONE done=true collected=4`, timedOut false; zero browser errors. Product test extended. Limits: scripted logic test only — not real input automation/human play; minimal demo, no engine export/build; 606 tests unchanged.

After the V3.0 foundation + plugin/artifact registries + command idempotency + factual briefing: **497 tests, 496 pass, 0 fail, 1 skipped** on the local repository (`vendor/cezar` submodule test skipped because the local checkout links the frozen vendor directory). Added tests: `packages/shall-product/test/product.test.js` (8), `apps/local-runtime/test/v3-product-api.test.js` (4), `apps/local-runtime/test/v3-remote-relay.test.js` (2), `packages/shall-remote/test/session.test.js` (2), `packages/shall-execute/test/scheduler-v3.test.js` (3), `packages/shall-plugins/test/plugins.test.js` (3), `packages/shall-artifacts/test/artifacts.test.js` (1), plus V3 browser audit (`reports/evidence/v3-visual-2026-12-21.json`, `v3-extras-visual-2026-12-21.json`): rich chat table/diff/callout/tasks, 0 axe violations, progress rows collapsed by default (0 open), mobile 390/390 no overflow, palette 18 commands, plugins/artifacts lifecycle UI, 0 console errors. Pure module tests are synthetic; remote UI is not a physical-device away-from-home test.

## Full automated suite

Command (same as CI):

```bash
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
```

Recorded result after all 20 swarm branches were integrated and wired: **474 tests, 474 pass, 0 fail, 0 skipped** (duration about 8.7 s on the owner's Mac; Node v24.15.0).

Key new regression files:

- `apps/local-runtime/test/safety.test.js` — P0-001/002/003/005/007/008/009, crash-recovery checkpoint dedupe.
- `apps/local-runtime/test/agents-discovery.test.js` — checkbox discovery persistence/restart, DeepSeek handoff open/import/cancel/isolation.
- `packages/shall-execute/test/safety-units.test.js` — scheduler concurrency/fairness/lease recovery/cancel, provider runner abort, explicit context, self-dev guard, controlled coding-agent tools/path safety/verification.
- `packages/shall-router/test/roleSelection.test.js` — explicit/agent/project-policy/inferred role selection.
- `packages/shall-providers/test/discovery.test.js` — read-only discovery, selection persistence/enable gating, handoff semantics.
- `packages/shall-onboard/test/workspace.test.js` — idempotent Shall workspace/project reuse.
- `packages/shall-execute/test/worktrees.test.js`, `scheduler-resource-aware.test.js`, `resources.test.js`, `cezarBridge.test.js` — worktree safety, resource-gated scheduling, host telemetry, truthful Cezar probe.
- `apps/local-runtime/test/worktree-api.test.js`, `project-scope.test.js`, `privacy-scan.test.js`, `ops-cli.test.js`, `integration-wiring.test.js` — worktree API/UI, cross-project routes, privacy scan, PID/port-safe ops CLI, knowledge/handoff/runtime/custom-adapter/render wiring.
- `packages/shall-router/test/failover*.test.js`, `packages/shall-providers/test/customAdapters.test.js`, `packages/shall-knowledge/test/governance.test.js`, `packages/shall-backup/test/data-migration.test.js` + `app-state-roundtrip.test.js`, `packages/shall-render/test/*.test.js`, `packages/shall-inference/test/runtimeManagement.test.js` — merged module suites (all green).

Updated expectations in existing store/backup/app tests for migrations through `0013_knowledge_governance`.

## Real vs simulated execution

| Evidence | Real or simulated |
|---|---|
| Local coding agent writes `calc.js`, runs real `npm test`, real `node --test` child, real Git diff/checkpoint | **Live local model verified**: Ollama 0.40.18 + qwen2.5-coder:7b, 2/2 runs, 13.85s/11.60s, real diff and passing tests; synthetic fixture only. |
| Local coding agent returns “Done” without change → failed, no verified checkpoint | Scripted model response + real filesystem/git snapshot comparison. |
| Provider runner abort kills detached child group | Real `/bin/sh sleep` child process, signal-aborted; measured prompt settlement ~122 ms in test. |
| Role routing, scheduler, context, discovery/handoff unit/app tests | Automated/simulated providers and temp fixtures. |
| Live runtime smoke | Real server bound 127.0.0.1:3995, real migrated app-support DB, real HTTP discovery; no prompts executed against live DB. |
| Real discovery inventory | Real installed commands/apps: DeepSeek Harness 0.3.0-rc.3 (handoff), Claude 2.1.332, Codex 0.172.0, Cursor 2026.11.22, Kimi 2.8.1, Ollama 0.40.18 installed-not-running, bundled llama-server; no real inference call. |
| Direct open DeepSeek | Injected opener tested; actual desktop app not opened. |
| Cezar / real commercial provider live task dispatch | **Not performed.** Cezar probe is read-only; actual pinned vendor source shows no external claim API and no runnable local runtime in the worktree; vendor port mismatch 4321 vs shell 5467 documented. |

## Shell and static checks

- `node --check` passed on modified runtime/execute/router/onboard/provider modules.
- Rendered HTML script extraction: classic scripts + module script all passed `node --check` after fixing a template-literal quote defect and exposing module tab loaders to the classic tab switcher.
- `node scripts/secret-scan.mjs` passed in a fresh local clone of pushed HEAD: 258 tracked text files, 0 findings (current tree only). `scripts/privacy-scan.mjs --report-only` on that clone at HEAD 2983462 reports **211 findings across 7 rules and 46 binary/image paths requiring manual review**; the initial audit with the two owner-known private tokens reported 119 findings in 52 files across 8 rules. Repository visibility PRIVATE and package license UNLICENSED remain release blockers; `--history=all` did not complete due slow iCloud git objects — bounded probe recorded, full history audit pending from a local clone/CI.
- SQLite `PRAGMA integrity_check` ok before/after live data migration; table counts matched; 33 attachments hash-verified.
- Synthetic headless Chrome smoke (Playwright-core temp client, isolated `/tmp` DB): desktop light/dark overview/Command Center/Integrations discovery, mobile 390×844 discovery+save+Command Center; 0 console/page errors; mobile horizontal overflow fixed to 390/390; screenshots and metrics in `reports/screenshots/maturation-*`. See `VISUAL_QA_REPORT.md` — this is a subset, not full visual acceptance.
- Post-fix synthetic audit with wired rich renderer (table/diff/callout/tasks/Arabic/blocked link) + modal: 0 axe violations on the constructed light page, dialog/focus/Escape/restore pass, cost fresh-DB 200, 0 console errors, mobile 390/390. Evidence `reports/evidence/visual-fixes-2026-12-21.json`.
- Accessibility/performance baseline: 15 axe runs/64 violating nodes before fix (contrast only); API p50 ~1.14 ms `/projects`, ~1.18 ms `/prompts`; tab switch rAF p50 ~14.6 ms; details in `docs/guides/ACCESSIBILITY_PERFORMANCE_REPORT.md`.
- Full app-state backup/restore drill: 37/37 checks, 59/59 tables, 95 rows, encrypted attachments included, 1 low manifest-breadth limitation remains; `docs/implementation/BACKUP_RESTORE_EVIDENCE.md`.

## Not yet evidenced

- Full visual acceptance across every required theme/viewport/state and full WCAG/keyboard audit (targeted post-fix recheck only; baseline 15-run axe audit exists).
- Real commercial provider subscription-exhaustion/failover, real DeepSeek automated session, real GitHub PR/CI merge, live candidate-upgrade rollback.
- Full history privacy/secret audit; Cezar scheduler delegation; live recovery from a real interrupted OS process (automated expiry/shutdown tests only).
- The fresh-clone full suite is 474 tests: 473 pass, 0 fail, **1 skipped** because `vendor/cezar` submodule is not initialized in a plain clone. The owner's original checkout with the vendored submodule reports 474 pass.


### V6 Godot web export launched in Chromium (CP-122)

**607 tests, 606 pass, 0 fail, 1 skipped** after adding a `gameStudio.test.js` web-export test (prerequisites, fake runner command/args, export preset, required output validation/failure messages, persisted engineExportRef). Browser QA `reports/evidence/v6-godot-web-export-qa-2026-12-21.json`: app created Godot scaffold with active generated world; clicked Export Godot web; card showed export ref; files exist (index.html 5,443 B, index.js 282,807 B, index.wasm 32,012,415 B, index.pck 5,484 B; ~32.3 MB total). Served exported dir over local HTTP, loaded in Chromium: title Godot Web Trial, 1 canvas, console marker `SHALL_GODOT_SCAFFOLD_OK: Godot Web Trial`, zero page errors, zero app console errors. Screenshots `v6-godot-web-export-game-card.png` and `v6-godot-web-export-play.png`. Limits: minimal Godot 2D generated-world scaffold export, not full Lantern Meadows feature parity/release/store/Android/iOS engine build; tested in Chromium only; WebGL warnings present.

### V6 exported Godot web real keyboard input (CP-123)

Browser QA after export: clicked canvas, held ArrowRight 700ms; console logged `SHALL_GODOT_PLAYER_MOVED: (75.33333, 212.0)` (previously start position), title Godot Web Trial, 1 canvas, zero page errors/app console errors. Re-ran headless scaffold selftest: Godot 4.8 exit 0 with `SHALL_GODOT_SELFTEST_DONE done=true collected=4` and player-moved marker. Evidence refreshed: `reports/evidence/v6-godot-web-export-qa-2026-12-21.json` (arrowMovedMarker=true), `v6-godot-scaffold-selftest-qa-2026-12-21.json`; screenshots refreshed. Limits: real key movement only, not completion via manual input; minimal Godot demo/Chromium only; WebGL warnings.

### V6 real Ollama invocation (CP-124)

Installed Ollama 0.40.25 + pulled real `qwen2.5:0.5b`. Temp-server QA (manual qualified row) explicit ask returned `REAL_LOCAL_MODEL_OK` (Answered 0.89s) and real AUTO ask returned `4` for 2+2 (Answered 0.033s), dispatch steps name qwen2.5:0.5b via Ollama chat, no stub call. Copied-live-DB QA with no manual model rows: active local models qwen3-coder:30b/qwen2.5-coder:7b/gpt-oss:20b; explicit modelId m_792e2627 → real qwen2.5-coder:7b ask returned `REAL_LOCAL_MODEL_OK`, completed, Answered 9.07s. Evidence `reports/evidence/v6-real-ollama-qa-2026-12-21.json`, `reports/evidence/v6-real-ollama-live-model-qa-2026-12-21.json`. Limits: read-only ask/AUTO only; full-admin code-edit/work-item, provider CLI/paid/device execution and real multi-model exhaustion not induced; simple-response check is not model quality evaluation.

### V6 real full-admin coding edit (CP-125)

Copied live DB temp runtime; git fixture calc.js a−b with test expecting 5; project+repoPath; Full Admin session grant; `mode:execute role:backend-engineer modelId:m_792e2627 permissionMode:full_admin` prompt. Real qwen2.5-coder:7b run completed: output fixed add(), 5 agent turns, read_file/replace_text/write_file/run_command, npm test exit 0, stage testing, checkpoint verified/changed [calc.js], file now `return a + b;`; direct npm test pass 1. Evidence `reports/evidence/v6-real-full-admin-coding-qa-2026-12-21.json`. Acceptance 07 → Pass (real full-admin code edit). Limits: one tiny fixture/model/edit; no large repo, human review, device/paid provider or autonomous production run; Ollama stopped after QA.

### V6 exported Godot web trace telemetry (CP-126)

Refreshed Chromium QA on real Godot 4.8 web export: `window.__shallGodotTrace` before ArrowRight `{x:68,y:212,collected:0,done:false,remaining:[0,1,2,3]}` → after real ArrowRight hold `{x:163.333,y:212,collected:0,done:false,remaining:[0,1,2,3]}`, traceMoved=true; title/canvas/marker/arrow movement all verified, zero page/app console errors; export 32,306,757 bytes (index.pck 6,092). Evidence refreshed `reports/evidence/v6-godot-web-export-qa-2026-12-21.json`; product test asserts trace/JavaScriptBridge. Attempted Playwright closed-loop real-input completion: one run collected all 4 lights but stopped outside exit; retry got stuck earlier — **not reliably completed manually**, not claimed; scripted verify.gd completion still passes. Limits: telemetry is Web-only QA aid; minimal Godot demo/Chromium only.

### V6 served Godot web export route (CP-127)

**608 tests, 607 pass, 0 fail, 1 skipped** after adding `v6-godot-web-route.test.js` (persisted-export gating, MIME html/wasm/js, no-store, traversal/unknown file/missing game 404). Browser QA `reports/evidence/v6-godot-export-served-qa-2026-12-21.json`: `/godot-web/<id>/index.html` 200 HTML, traversal 404, card **Play Godot web export** link present; Chromium loaded route directly: canvas 1, title Godot Web Trial, trace moved 68→163.333 after ArrowRight, marker/arrow movement true, zero page/app console errors. Screenshots refreshed `v6-godot-web-export-game-card.png`, `v6-godot-web-export-play.png`. Limits: local runtime route only (no remote relay-auth test for this route), minimal Godot scaffold, Chromium only, WebGL warnings; manual full completion still not reliably verified.

### V6 Godot export remote relay review (CP-128)

Extended `v3-remote-relay.test.js` (2 tests pass): authenticated operator cookie requests for `/godot-web/<id>/index.html` + wasm through relay return 200 with `x-shall-runtime: authoritative-proxy`; unauthenticated request 401; authenticated traversal 404. Acceptance 32 → Pass (relay proxy; physical phone not rerun). Tests remain 608 (607 pass, 1 skip). Limits: in-process relay test, no physical phone/mobile network; minimal Godot export only.

### V6 living owner report (CP-129)

Docs-only: `docs/implementation/V6_OWNER_REPORT.md` created/linked; acceptance snapshot 42 Pass / 1 Partial (#35) / 1 Pending (BR-09) / 1 N/A (BR-10); delivered evidence summary, honest remaining gaps and six owner decision areas. Tests remain 608 (607 pass, 1 skip); not final-complete.

### V6 blank icon derivative fix (CP-130)

Found transparent web/maskable/macOS/Android/packaged icons were blank because sips/ImageIO failed on nested data-URI `<image>` wrappers. Fixed `scripts/build-brand-assets.mjs` to inline the approved mark vector content (originals byte-intact, hashes verified), regenerated 20 derivatives. Pixel proof: icon-192 6,314 visible/5,966 orange; icon-512 44,080/41,329; favicon-32 202/200; apple-touch-180 32,400/3,063; maskable-192 36,864/3,487; macOS icon_256 11,256/10,598. Added PNG-decoder regression test to `branding.test.js` (**609 tests, 608 pass, 0 fail, 1 skip**). Rebuilt dist/APK (54,364 B SHA 42121701…22b2, v2/v3 verified), re-ran final APK offline on API35 emulator: 50fps · 20ms initial, six touch-right taps moved fox, 48fps · 20.8ms, isolated app log no errors (`v6-android-emulator-iconfix-qa-2026-12-21.json`, screenshots `v6-android-emulator-fixed-icons{,-moved}.png`); rebuilt iOS wrapper; installed macOS ICNS hash matches derivative; NSWorkspace system app icon rendered showing 53B mascot (`v6-brand-icon-macos-system.png`). Evidence `reports/evidence/v6-brand-icon-derivative-fix-2026-12-21.json`; BR-06 updated, BR-09 → Partial; owner report counts 42 Pass, 2 Partial (#35, BR-09), 1 N/A. Limits: no live Dock hover screenshot/PWA install/relaunch/screen-reader/GitHub README/report-PDF; prior f957… APK is historical, current 42121701….

### V6 branded owner report / PDF (CP-131)

**610 tests, 609 pass, 0 fail, 1 skipped** after adding `v6-owner-report.test.js` (route 200 HTML, no-store, approved logo/favicon links, print CSS/button, count labels, honest boundary, docs link). Browser QA `reports/evidence/v6-owner-report-qa-2026-12-21.json` from copied live DB: title `Shall Control Center — owner report`, approved logo img loaded, counts/boundaries present, Settings link present, zero console errors; screenshot `v6-owner-report-desktop.png`. Chromium PDF export `reports/exports/v6-owner-report-2026-12-21.pdf` 136,874 B, 2 pages, pypdf text confirms report/counts/boundaries. BR-09 remains Partial (report/PDF verified; browser-tab install/PWA relaunch/screen-reader/GitHub README still unverified). Limits: live snapshot not acceptance proof; Chrome PDF only; no Arabic report/localization.

### V6 GitHub README render (CP-132)

Fetched GitHub API README HTML (`Accept: application/vnd.github.html+json`) for pushed branch `maturation/safety-foundation-2026-12-21`: 12,382 bytes rendered HTML includes `<picture>`, approved light/dark logo paths, current `610 tests`/`609 pass`, owner report and acceptance links. Remote content blob hashes for three 53B masters + icon-192 match local `git hash-object`; branch head matched remote. Evidence `reports/evidence/v6-github-readme-render-2026-12-21.json`. BR-09 remains Partial (GitHub README render verified; browser-tab install/PWA relaunch/screen-reader still unverified). Tests remain 610 (609 pass, 1 skip).

### V6 PWA installability/offline (CP-133)

Persistent Chrome profile on isolated temp runtime: manifest errors [], Chrome `Page.getInstallabilityErrors` → **[]**, `Page.getManifestIcons` primary icon 2,803 B (144×144 nonblank 53B mascot) saved `v6-pwa-manifest-icon.png`. After SW-ready online reload, context offline reload succeeded: title `Shall Control Center — Workspace`, branded shell sidebar/tabs/logo loaded (`v6-pwa-offline-shell.png`); 4 expected offline `/api/` `ERR_INTERNET_DISCONNECTED` console entries, no page errors. Evidence `reports/evidence/v6-pwa-installability-qa-2026-12-21.json`. BR-09 remains Partial (actual home-screen install UI click + real screen-reader unverified). Tests unchanged 610 (609 pass, 1 skip).

### V6 iOS simulator AppIcon (CP-134)

iOS build script now compiles `AppIcon.appiconset` from the approved 53B 1024 derivative with `xcrun actool` into `Assets.car` (50,552 B) + AppIcon PNGs and adds `CFBundleIconName`/`CFBundleIcons` keys. Installed on iPhone 18 Pro simulator; home-screen screenshot `v6-ios-home-icon.png` shows the approved orange mascot icon; relaunch pid 96365 renders First Light at 60 fps · 16.7 ms (`v6-ios-app-launched.png`). Evidence `reports/evidence/v6-ios-app-icon-qa-2026-12-21.json`; build evidence refreshed; iOS static test extended. Tests remain 610 (609 pass, 1 skip). Limits: simulator-only ad-hoc app; no physical device/Apple App Store submission/icon review.

### V6 Android home-screen icon (CP-135)

Final APK (54,364 B SHA 4212170…322b2) installed on API35 arm64 emulator, launched once then HOME → `com.google.android.apps.nexuslauncher/.NexusLauncherActivity`; screenshot `v6-android-home-icon.png` shows home-screen dock icon with approved orange 53B mascot on warm rounded surface. Evidence `reports/evidence/v6-android-home-icon-qa-2026-12-21.json`. Acceptance 28/BR-06 + owner report mobile/icon notes updated. Tests unchanged 610. Limits: emulator only; no physical device/launcher variant/store icon review; plain drawable icon (no adaptive-icon XML).

### V6 durable Godot web build target (CP-136)

**611 tests, 610 pass, 0 fail, 1 skipped** after adding a `gameBuilds.test.js` test for the checkpointed `godot_web` target (3 steps, exporter/verifier calls, persisted completed job, unconfigured runtime fail-closed). Migration 0061 preserves build rows and widens target CHECK. Browser QA `reports/evidence/v6-godot-build-job-qa-2026-12-21.json` + `v6-godot-build-job.png`: engine-godot game + configured Godot + scaffold/world; Builds modal listed godot_web; Start build completed `bld_66b16d84-4be` with `verify-sources → export-godot-web → verify-export` all done, currentStep 3, attempts 1, exported 32,356,100 bytes, engineExportRef persisted, modal shows completed, zero console errors. Limits: exports minimal Godot scaffold only; not full engine reference game/human completion/Android/iOS/desktop/store build.

### V6 real Ollama fallback and strict explicit failure (CP-137)

Isolated temp runtime with active model rows `000-missing:1b` (not installed) and real `qwen2.5:0.5b`. Real AUTO `pr_2e84bd78`: Dispatch missing → Ollama HTTP 404 → `Model attempt failed` → `Automatic routing fallback` to qwen2.5:0.5b → completed `REAL_FALLBACK_OK` (Answered 0.614s), still local-only. Real explicit missing model `pr_402f7d31`: failed with `Automatic fallback is disabled for explicit model selection.`, no second dispatch. Evidence `reports/evidence/v6-real-ollama-fallback-qa-2026-12-21.json`; acceptance 11/12 strengthened; owner report/requirements/roadmap updated; tests unchanged 611. Ollama stopped after QA. Limits: two-model isolated case; real all-fail waiting and paid/provider/device paths untested.

### V6 Android adaptive launcher icon (CP-138)

Added `mipmap-anydpi-v26/ic_launcher.xml` adaptive icon: approved maskable-512 as foreground drawable + #F5F1E9 background color, approved icon-192 as mipmap legacy fallback; manifest icon/roundIcon `@mipmap/ic_launcher`. Rebuilt signed debug APK 62,733 B SHA db48d4e1…62e6 (v2/v3 verified, no permissions); aapt2 badging reports `res/mipmap-anydpi-v26/ic_launcher.xml`; wrapper test extended. Emulator QA `reports/evidence/v6-android-adaptive-icon-qa-2026-12-21.json`: installed/launched API35 (TotalTime 1501ms), HOME NexusLauncher; screenshot `v6-android-adaptive-home-icon.png` shows adaptive home-screen dock icon with approved mascot. Tests remain 611. Limits: emulator-only, no themed/monochrome icon/physical device/store review.

### V6 local Ollama model sync (CP-139)

Added `POST /api/v1/models/sync-local` and Settings **Local models → Sync installed local models** card. Extended injected-runtime integration test: first sync inserts 1, second updates 1, catalog shows active qwen2.5-coder:7b. Real Ollama QA `reports/evidence/v6-local-model-sync-qa-2026-12-21.json` + screenshot: temp DB 0 local models → button click → toast `Synced 4 installed local model(s): 4 new, 0 known.`; catalog had gpt-oss:20b, qwen2.5-coder:7b, qwen2.5:0.5b, qwen3-coder:30b all active; zero console errors. Ollama stopped after QA. Tests remain 611 (610 pass, 1 skip). Limits: all installed marked active without benchmark; Ollama path only; no disable/remove catalog UI; not a download/licensing workflow.

### V6 composer model dropdown refresh after sync (CP-140)

Refactored `refreshModelOptions()` and wired Settings sync to await it. Real Ollama QA `reports/evidence/v6-local-model-sync-composer-refresh-qa-2026-12-21.json` + screenshot: fresh DB 0 models → Settings Sync → toast 4 new; `#v3-model` options immediately 5 (AUTO + qwen2.5:0.5b, qwen3-coder:30b, gpt-oss:20b, qwen2.5-coder:7b · local) with no reload; hasQwenSmall=true, zero console errors. Ollama stopped after QA. Tests remain 611 (610 pass, 1 skip). Limits: no disable/remove catalog UI, no benchmark; Ollama-only sync.

### V5 Smart Spec Markdown export (CP-141)

**612 tests, 611 pass, 0 fail, 1 skipped** after adding a specs test for Markdown export (title/status/classified requirements/sections/counts/evidence boundary/id+version/missing spec). Browser QA `reports/evidence/v6-spec-markdown-export-qa-2026-12-21.json` + screenshot: Spec Builder UI exposes download href; GET 200 `text/markdown; charset=utf-8`, attachment spec-<id>.md, 826 bytes; title/classifications/sections/boundary true; format=pdf 400; zero console errors. Limits: Markdown only, no PDF layout/AI drafting/collaboration/signatures or implementation proof.

### V5 Model Evolution category filter (CP-142)

Browser QA `reports/evidence/v6-model-evolution-filter-qa-2026-12-21.json` + `v6-model-evolution-filter.png`: two populating reviews created (code_generation candidate-a, testing candidate-b); default list showed both; filter code_generation showed only candidate-a/hid candidate-b; testing showed only candidate-b; All restored both; view copy says promoted champions are consumed by router when live-eligible, not guarantee/download; zero console errors. Tests remain 612 (611 pass, 1 skip). Limits: client filter query only; no composer router-category override UI; no benchmark automation/download/license verification.

### V6 real keyboard completion of exported Godot web scaffold (CP-143)

QA script (BFS 8px valid-cell grid from trace + world.json, real Playwright Arrow holds 18–70ms, align+replan) completed fresh exported minimal Godot scaffold: start {x:68,y:212,collected:0,done:false,remaining:[0,1,2,3]} → final {x:548.333,y:153.333,collected:4,done:true,remaining:[]}; 163 loops, 189 real Arrow key holds, 12.66s QA elapsed; console `SHALL_GODOT_SCAFFOLD_COMPLETE after 17.9s`; zero console/page errors. Evidence `reports/evidence/v6-godot-web-real-keyboard-completion-qa-2026-12-21.json` + screenshot `v6-godot-web-real-keyboard-complete.png`. Acceptance 15/35, owner report, V6-09 updated; supersedes CP-126 failure caveat; tests remain 612. Limits: minimal generated-world Godot scaffold only; not full reference parity/engine mobile/desktop/store; QA automation with real keyboard events (not human playtest/autoplay); one successful run, headless Chromium only.

### V6 Godot completion overlay and real-keyboard rerun (CP-144)

Generated GDScript draws a warm completion panel behind "Lights complete!" + "Press Esc to quit · close and reopen to replay" when done; gameStudio test extended for overlay. Fresh export + rerun CP-143 controller: 163 loops, 191 real Arrow holds, final {x:548.322,y:153.338,collected:4,done:true,remaining:[]}, 12.837s QA, log COMPLETE after 18.2s, zero errors; screenshot shows readable overlay. Evidence `reports/evidence/v6-godot-web-completion-overlay-qa-2026-12-21.json` + `v6-godot-web-keyboard-complete-overlay.png`; CP-143 preserved. Third seed-11 successful run (one before overlay + two after); no multi-seed matrix. Tests 612 (611 pass, 1 skip). Limits: text overlay only; no replay button, saved score, sound/animation/localization, full parity/engine builds or human/accessibility playtest.

### V6 Godot real-keyboard completion seed matrix (CP-145)

Three fresh isolated temp games/worlds seeds 11/23/47 each exported real Godot 4.8 Web and completed in headless Chromium via the trace-driven 8px BFS controller using real Playwright Arrow key holds. Seeds: 11 → 163 loops/191 holds/12.79s, exit (554,86), final (548.333,153.333) collected 4 done true; 23 → 225/265/17.54s, exit (554,249), final (547.255,239.139), 4 done true; 47 → 258/298/19.89s, exit (554,155), final (548.326,219.431), 4 done true. All realKeyboardCompletion=true, completedLog=true, zero errors; each 4 fireflies/6 walls. Evidence `reports/evidence/v6-godot-web-keyboard-seed-matrix-qa-2026-12-21.json` + screenshots `v6-godot-web-keyboard-seed-{11,23,47}.png`; CP-143/144 preserved. Tests remain 612. Limits: three seeds only, headless Chromium/SwiftShader, automated real keyboard events not human/accessibility, minimal generated-world scaffold only, no full parity/engine builds/store.

### V6 Godot R-to-replay and final-template seed matrix (CP-146)

Generated GDScript adds start_fireflies snapshot and `_restart()`; done state holds R (150ms) to reset in place, with `SHALL_GODOT_SCAFFOLD_REPLAY` log; panel hint `Press R to replay · Esc to quit`. A duplicated `_draw` declaration found by real Godot parse error was fixed. Browser QA `reports/evidence/v6-godot-web-replay-qa-2026-12-21.json` + 3 screenshots: seed 11 run1 163 loops/189 holds/12.496s complete → R reset trace {x:68,y:212,collected:0,done:false,remaining:[0,1,2,3]} with REPLAY log → run2 163/189/12.524s complete → two COMPLETE logs, zero errors. Final-template seed matrix 11/23/47: 3/3 complete, 4/4 lights, done=true; 189/267/298 holds, 12.655/17.694/19.886s, zero errors; matrix JSON + screenshots refreshed. Tests 612 (611 pass, 1 skip). Limits: in-memory replay only, no persistence/score/audio/localization; keyboard focus required; automated real keyboard QA, not human/accessibility; minimal scaffold only, no full parity/engine builds/store.

### V5 Design Studio token preview (CP-147)

System cards render two preview panels from recorded light/dark tokens + safe radius, swatches, and browser-approximation boundary copy. Browser QA `reports/evidence/v6-design-preview-qa-2026-12-21.json` + screenshot: created surface/text/primary/border/radius tokens and unsafe `red;background:url(evil)`; computed light bg rgb(245,241,233), text rgb(51,41,31), accent rgb(201,107,50), radius 16px; dark bg rgb(36,30,25), text rgb(241,231,216), accent rgb(226,150,97), radius 16px; previewCount 2; unsafe CSS not applied; zero console errors. V5 roadmap + owner report updated. Tests remain 612 (611 pass, 1 skip). Limits: browser approximation only; no streaming/screenshot annotation/diff/regression/design-to-code/tool integration; motion/shadow/typography tokens not previewed.

### V5 Smart Spec branded print HTML/PDF (CP-148)

**613 tests, 612 pass, 0 fail, 1 skipped** after runtime test asserting print HTML branding/escaping/boundary/sections/format handling. Browser + PDF QA `reports/evidence/v6-spec-print-report-qa-2026-12-21.json` + screenshot + `reports/exports/v6-spec-print-report.pdf`: UI Print/PDF link; HTML 200 text/html inline, no-store; logoLoaded true; title/boundary/classifications/sections true; zero console errors; Chromium PDF 2 pages / 1,110 text chars, pypdf checks title/owner_requested/suggested_improvement/Acceptance Criteria/boundary all true. Limits: print HTML/Chromium PDF only; no server PDF lib, signed PDF, AI drafting/collaboration, or implementation proof; brand assets referenced from runtime.

### V6 Settings Install Shall PWA affordance (CP-149)

Client catches real `beforeinstallprompt` (deferred event), unhides Settings Install Shall card; button calls prompt()/userChoice and handles accepted/dismissed/appinstalled. Headless persistent Chrome QA `reports/evidence/v6-pwa-install-button-qa-2026-12-21.json` + `v6-pwa-install-button.png`: bipSeen=1; Settings card hidden=false, visible=true; button "Install app"; installabilityErrors=[]; boundary copy present; zero console errors. Prompt not clicked (headless native dialog hangs); native install choice/home-screen install/standalone launch and real screen-reader remain unverified. Tests 613 (612 pass, 1 skip); BR-09 remains Partial.

### Final goal-scope audit (CP-150)

At pushed HEAD `6a0e5b1`: full suite 613 tests (612 pass, 0 fail, 1 skipped); git working tree clean and local HEAD matches `origin/maturation/safety-foundation-2026-12-21`; live runtime readiness true with 61 migrations (0001–0061); acceptance register 42 Pass / 2 Partial (#35, BR-09) / 0 Pending / 1 N/A (BR-10); owner report snapshot updated to 613 tests/61 migrations and status "Goal scope delivered; owner-dependent gaps documented". Remaining gaps are #35 full engine parity/store/physical release, BR-09 native install prompt choice/home-screen install/screen-reader, paid capacity, automation execution, monetization and wider V5 partial modules; no further unrequested in-scope increments this round.

### V6 full three-level Godot reference project — core increment (CP-151)

**614 tests, 613 pass, 0 fail, 1 skipped** after adding product test for explicit reference project create/validation/export-clear/files/levels/gaps. Real API QA `reports/evidence/v6-godot-reference-project-qa-2026-12-21.json`: `POST …/godot-reference` 201, engineProjectRef `game-projects/<id>/godot-reference`, 3 levels, gaps listed; Godot 4.8 real headless selftest exit 0 `SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=3 completed=3 runComplete=true stumbles=0`; real Godot Web export 201 mode godot_reference 32,365,522 B. Chromium browser QA `reports/evidence/v6-godot-reference-browser-qa-2026-12-21.json` + screenshot: loaded export, trace level 0/meadow total 3, real ArrowRight x 76→150.797 movedRight true, zero console/page errors; HUD overlap caught/fixed. Limits: only selftest + one movement on reference build; no full real-keyboard 3-level playthrough/save/variant/shadow-hit QA; Arabic UI, sound, creative/cinematic query, touch d-pad, FPS HUD still missing; #35 remains Partial. CUA desktop session locked; native install/screen-reader blocked on user unlock.

### V6 Godot reference Arabic UI + FPS increment (CP-152)

Added repo `assets/fonts/NotoSansArabic-Regular.ttf` (235KB, SIL OFL license included) copied into reference project; I18N en/ar, language saved in ConfigFile, L toggle, localized titles/HUD/completion messages, FPS/ms readout. Real failures caught/fixed: missing glyph boxes first, then exported-PCK `res://NotoSansArabic-Regular.ttf` open error; fixed via imported Font resource loading with default fallback + raw fallback + export include_filter `*.ttf,*.txt`; final Web log ARABIC_FONT_OK, trace language ar/fps 59, zero console errors; Arabic screenshot shows shaped UI. Real Godot headless selftest exit 0 completed=3 runComplete=true. Product test extended; 614 tests (613 pass, 1 skip). Remaining: sound, creative/cinematic query, touch d-pad, Arabic mixed-direction polish, full real-keyboard 3-level/save/variant/shadow QA, engine mobile/desktop/store/release. BR-09 native prompt/screen-reader still blocked on locked desktop.

### V6 Godot reference synthesized audio + mute (CP-153)

Reference main.gd adds AudioStreamWAV synthesis (sine/triangle/sawtooth, 22,050 Hz 16-bit mono, decay envelope), collect two-tone cue, complete/all-complete chords, stumble sawtooth, saved muted state and M toggle; trace includes soundEvents/muted. Headless Dummy driver counts synthesis but skips AudioStreamPlayer (leak warning fixed); Web creates real players. Real Godot headless selftest exit 0: levels=3 completed=3 runComplete=true soundEvents=32, zero stderr. Real Chromium QA: player moved to (171,110), collected=1/3, soundEvents=2, remaining [1,2]; L language ar; M muted true while Arabic preserved; FPS ~59-60; zero console/page errors. Evidence JSON + Arabic-muted screenshot refreshed. Product test extended; 614 tests (613 pass, 1 skip). Limits: no audio recording/audible pitch verification; cues approximate/no delayed second tone; mute persistence reload not re-tested; creative/cinematic query, touch, bidi polish, full real-keyboard 3-level/save/variant/shadow QA, engine builds/store remain.

### V6 Godot reference touch/mouse d-pad (CP-154)

Viewport now 640×460 with 100px lower control strip; four arrow buttons drawn and handled via `_dpad_at`, InputEventScreenTouch and InputEventMouseButton using viewport mouse position; movement sums keyboard + normalized touch dirs. Real Godot run caught/fixed Vector2 type inference. Headless selftest exit 0 levels=3 completed=3 runComplete=true soundEvents=32 zero stderr. Real Chromium touch context hold moved x76→263.495; desktop mouse context hold moved x76→240.995; both zero errors. Refreshed browser QA collected a light (soundEvents=2), Arabic and mute toggles, FPS ~59-60, zero errors. Evidence dpad/browser/project JSON + English/Arabic/muted/touch screenshots. Product test extended; 614 tests (613 pass, 1 skip). Limits: one button per input, no diagonal/multitouch/long-route edge; mouse not in hasTouch context; creative/cinematic query, Arabic bidi polish, full real-keyboard 3-level/save/variant/shadow QA, engine builds/store/release remain.

### V6 Godot reference shadow-hit selftest (CP-155)

verify.gd shadow-hit path verified in real Godot 4.8: after 3-level completion, fresh run, load brook, player=shadow_pos, `_process(0.016)` → stumbles=1, player reset start; `shadowHit=true`. Selftest exit 0 `levels=3 completed=3 runComplete=true soundEvents=32 shadowHit=true`, zero stderr. Test assertions extended. Full real-keyboard three-level QA not yet passing (naive controller stuck by shadow); no success claimed. 614 tests (613 pass, 1 skip).

### Swarm wave integrated verification (CP-156)

22 exclusive worktree workers merged sequentially; integrated HEAD full suite **742 tests, 741 pass, 0 fail, 1 skipped**. Key real QA: Godot reference real-keyboard all-3-level pass after fixing WASD: `reports/evidence/godot-reference-keyboard-qa.json` (meadow/brook/grove complete, 0 stumbles, 144 key events, WASD d/w + Arrows, reload/N/R/V/L/M, mute/unmute, zero console/page errors); creative query pipeline Web QA 44/44 + headless selftest; world/Arabic-RTL/trace polish Web QA 44/44; `verify.gd` selftest exit 0 with shadowHit=true. UI fixture browser smokes: Wave-1 PASS 7 groups (46 fixture requests) and Wave-2 PASS 6 groups (92 fixture requests), 0 page errors/0 missing fixtures; XSS fixtures in Wave-1. API wiring tests 6 + 7 pass. All service tests green; handoffs in docs/implementation/workstreams/. Remaining: real screen-reader/native install prompt choice (BR-09), engine mobile/desktop/store/physical release and monetization, provider/agent execution, external notifications and wider V5 gaps. These are honest limits, not completion claims.

### CP-157 — Android wrapper release-signed APK (external owner key)

Owner-approved (item 9) release-signing step: generated a 4096-bit RSA PKCS#12 keystore **outside the repository** at `~/.shall-control-center/android-release/shall-release.p12`; credentials live only in `~/.shall-control-center/android-release.env` (mode 600, not committed). Added `scripts/build-lantern-android-release.mjs`: builds the same offline WebView wrapper via SDK 35 direct tools, signs with `apksigner --ks-pass env:… --key-pass env:…`, records cert digest and v2/v3 verification, never prints key material or downloads an SDK. Built **`reports/builds/LanternMeadows-release.apk` 66,829 B, SHA-256 `7cb8e80a1fb548392a45efc2509ecc0f896552a43d335b206f11702a0a1e40c8`**, signer cert SHA-256 `4fe074f18a40bd4fb13353c500976451d9728b8c41b07115f7ab1eeb66a428d5`, `apksigner verify --verbose --print-certs`: v2 true, v3 true, v1 false; no INTERNET permission; evidence `reports/evidence/v6-reference-android-release-2026-12-21.json` + `game/reference/android/LanternMeadows/android-release-build-evidence.json`; new regression `apps/local-runtime/test/v6-android-release.test.js` passes. Full suite **743 tests, 742 pass, 0 fail, 1 skipped**. Limits: release-signed WebView wrapper only — not an engine build, not Play Store submission, no physical-device run, no real monetization; release keystore is external and must be backed up; wrapper is not a Play app bundle (AAB).

### CP-158 — BR-09 native PWA install prompt + standalone app launch

Accessibility permission became true (systemInput true, screenRecording still false). Using approved Chrome CUA, opened a new tab at http://127.0.0.1:3995/#chat, invoked Chrome toolbar button **Install Shall Control Center**, observed native dialog **Install app** ("Access this site in a dedicated window on your computer", Shall Control Center, 127.0.0.1:3995), chose **Next → Install**, observed **Successfully installed** with actions Show in Finder / Open tab in app, clicked **Open tab in app**. Verified `/Users/shall/Applications/Chrome Apps.localized/Shall Control Center.app` (CFBundleIdentifier com.google.Chrome.app.bpmfckkdbffblamdhgppcgdmhngbicea) and running app_mode_loader process pid 7819 launched by Chrome pid 693. Evidence `reports/evidence/v6-br09-native-install-2026-12-21.json`. Limits: standalone window not directly inspected because CUA access approval for the new app timed out; no new screenshot (screenRecording=false); real screen-reader still unverified. BR-09 remains Partial; native-install gap is closed for the Chrome desktop prompt/install/standalone launch path.

### CP-159 — Godot scaffold Web export excludes the world-verify test script

Fixed `packages/shall-product/src/gameStudio.js` export preset `exclude_filter` from `verify.gd,verify_external.gd` to `verify.gd,verify_external.gd,verify_world.gd`, so the world-override verify script is not shipped in the generated Web export. Extended `packages/shall-product/test/gameStudio.test.js` to require the third exclusion; `gameStudio.test.js` + `godotReference.test.js` 13/13 pass (including real Godot 4.8 headless selftests). Full suite 743 tests · 742 pass · 0 fail · 1 skip. Limits: test scripts remain in the source project and are needed for local selftests; this only keeps `verify_world.gd` out of the exported Web package.

### CP-160 — Design Studio contrast API + UI wiring

Added `GET /api/v1/design/systems/:id/tokens/contrast` (explicit project scope; comma-separated `themes`; optional JSON `pairs` query; read-only) and Design Studio **Contrast** button/modal in `v3-client.js` rendering deterministic token contrast summary + per-pair conformance and policy. New `apps/local-runtime/test/v5-design-contrast-api.test.js` (2 tests) passes: HTTP success with explicit pairs (`ink`/`paper` #000/#fff => ratio 21, normal AA+AAA), other-project 404, invalid theme 400, no token writes, and static UI wiring literals. Full suite **745 tests · 744 pass · 0 fail · 1 skipped**. Limits: static UI test only (no live browser click/screenshot); token-level WCAG math over recorded values, not a DOM/screenshot/full accessibility audit.

### CP-161 — Compute lease claim/receipt API + read-only claim/receipt UI

Added `POST /api/v1/compute/leases/:id/claim` and `POST …/receipt` (worker auth only via `x-compute-worker-token`; body `workerToken` rejected; service claim-before-receipt, replay/conflict, completion statuses), plus owner-scoped `GET …/claim` and `GET …/receipt`. Added read-only **Claim & receipt** button/modal in Compute UI (explicit worker-reported/no-execution/no-independent-verification limits; no token collection in this modal). New `apps/local-runtime/test/v5-compute-receipts-api.test.js` 2/2 pass; full suite **747 tests · 746 pass · 0 fail · 1 skipped**. Limits: static UI wiring test only; no live browser click/screenshot; worker execution and independent verification remain out of scope.

### CP-162 — Operational Trust repair API + owner-enabled Diagnose UI

Added `createApp({ allowHealthRepairs })` (default env `SHALL_ENABLE_HEALTH_REPAIRS === '1'`, otherwise off) to construct `HealthService(db, { allowRepairs })`. Wired capabilities `GET /api/v1/health/repairs/capabilities`, audit, `POST /plans` (preview/executable), `GET /:planId`, `POST /:planId/apply` (confirm required), `POST /:planId/rollback` (confirm required), with server-owned actor. Diagnose Shall now shows owner-enabled repair controls (requeue stale leases; refresh backup only when runner configured; reason; preview; create plan; apply; rollback) or explicit diagnose-only notice. New `v5-health-repairs-api.test.js` 2/2 pass (disabled default, enable opt-in, preview, executable plan, apply, rollback, audit, static UI). Full suite **749 tests · 748 pass · 0 fail · 1 skipped**. Limits: static UI test only; backup refresh requires a configured safe backup runner; no live browser click/screenshot.

### CP-163 — Synthetic deterministic journey runner HTTP wiring

Added project-scoped routes under `/api/v1/synthetic/runs/:id/journey`: read, plan steps, record step (passes only provided observed/evidence/note), skip step, finish. No browser/network/emulator/shell execution; observations/evidence remain owner/agent-supplied and labeled synthetic-only. New `apps/local-runtime/test/v5-synthetic-journey-api.test.js` passes (plan, observed check, evidence step, skip, derived `taskSuccess=false` when a step is skipped, finish/read, project scope 404, legacy result rejection after completed journey). Full suite **750 tests · 749 pass · 0 fail · 1 skipped**. Limits: API wiring only, no dedicated journey form in Synthetic UI; no real browser runner.

### CP-164 — Synthetic journey UI modal

Added Synthetic Journeys **Journey…** modal (`openSyntheticJourneyModal`) wiring the CP-163 API: JSON step planning, record pending step (observed JSON + optional evidence), skip with reason, finish with explicit not-a-browser-run confirm, status/list display and synthetic-only limits. Extended `v5-synthetic-journey-api.test.js` with static UI assertions; tests 2/2 pass. Full suite **751 tests · 750 pass · 0 fail · 1 skipped**. Limits: static UI test only (no live browser click/screenshot); local deterministic checks only.

### CP-165 — Proactive finding external webhook delivery

Added `ProactiveWebhookDeliverer` and `POST /api/v1/intelligence/findings/:id/webhook`. Explicit owner allowlist via `SHALL_PROACTIVE_WEBHOOK_ORIGINS` (empty = refuse), optional HMAC-SHA256 via `SHALL_PROACTIVE_WEBHOOK_SECRET`, dry-run preview (no network), redirect manual, 5s timeout, only 2xx success, idempotent success audit id `pweb_<hash>`, failure audit, active finding gate, no automatic remediation. New `apps/local-runtime/test/v5-proactive-webhook-api.test.js` passes with a real local HTTP receiver: HMAC header/body verified, unlisted origin/inactive finding rejected, replay skipped, 500 leaves no success audit. Full suite **752 tests · 751 pass · 0 fail · 1 skipped**. Limits: API only (no UI/destination-management screen); webhook is notification, not execution or remediation.

### CP-166 — Proactive webhook UI modal

Added **Webhook…** button on active Proactive finding cards and `openProactiveWebhookModal`: allowlisted destination URL input, dry-run preview checked by default, explicit confirm before real send, JSON result preview; states no remediation/no arbitrary URL fetch and references `SHALL_PROACTIVE_WEBHOOK_ORIGINS`. Static UI assertions added to `v5-proactive-webhook-api.test.js`; tests 2/2 pass. Full suite **753 tests · 752 pass · 0 fail · 1 skipped**. Limits: static UI test only (no live browser click/screenshot); server allowlist/HMAC remain required.

### CP-167 — Live Chromium smoke for Design contrast + Synthetic journey UI

Temporary local runtime (`SHALL_DATA_DIR`, port 3979) + real headless Chromium: opened Design Studio → Contrast modal for `text.primary`/`surface.base` tokens; modal showed ratio **21:1**, token-only policy, overflow 0, screenshot `reports/screenshots/v5-design-contrast-ui.png`. Opened Synthetic Journeys → Journey…, planned the default check+evidence steps, recorded two owner-observed steps via UI prompts and finished the journey as **completed**; five dialogs observed, overflow 0, screenshot `reports/screenshots/v5-synthetic-journey-ui.png`. Evidence `reports/evidence/v5-wave3-ui-live-smoke-2026-12-21.json`: `ok=true`, `consoleErrors=[]`. This is a real browser click smoke, not a full accessibility or human review; contrast remains token-only deterministic math and synthetic journey remains local deterministic checks, not a browser/emulator run. Full suite unchanged **753 tests · 752 pass · 0 fail · 1 skipped**.

### CP-168 — Live Chromium smoke: Proactive webhook modal + Diagnose repair preview

Temporary runtime with `SHALL_ENABLE_HEALTH_REPAIRS=1` + local HTTP receiver allowlisted via `SHALL_PROACTIVE_WEBHOOK_ORIGINS`. Real Chromium: Proactive **Webhook…** modal dry-run preview made zero requests; then unchecked dry-run, confirmed send, received one local delivery and UI result contained `"delivered": true`; screenshot `reports/screenshots/v5-proactive-webhook-ui.png`. Diagnose Shall repair **Preview** displayed requeue plan details (`requeue_stale_leases`); screenshot `reports/screenshots/v5-health-repair-ui.png`. Evidence `reports/evidence/v5-ops-ui-live-smoke-2026-12-21.json`: `ok=true`, `receivedCount=1`, `consoleErrors=[]`. Limits: preview only (no apply/rollback); local receiver and synthetic finding fixture; temporary runtime data. Full suite unchanged **753 tests · 752 pass · 0 fail · 1 skipped**.

### CP-169 — Live Chromium smoke: Compute claim/receipt modal

Temporary runtime + real Chromium: node registration/heartbeat/lease + worker-header claim/receipt through API; UI Compute → **Claim & receipt** modal displayed succeeded receipt summary and explicit worker-reported/no-execution/no-independent-verification notice; 0 console errors; screenshot `reports/screenshots/v5-compute-receipt-ui.png`. Evidence `reports/evidence/v5-compute-receipt-live-smoke-2026-12-21.json` (`ok=true`, `hasReceiptSummary=true`, `hasOutcome=true`, `consoleErrors=[]`). Full suite unchanged **753 tests · 752 pass · 0 fail · 1 skipped**. Limits: temporary data dir; API-submitted worker flow; modal read-only and does not show worker tokens.

### CP-170 — Repair UI apply/rollback refinement + live Chromium end-to-end smoke

Diagnose repair UI now displays **Apply result** JSON without closing/replacing the result, and keeps a reachable **Rollback…** button; rollback displays **Rollback result** JSON. Live Chromium smoke against a temp runtime with prompt scheduler disabled and a synthetic stale `prompt_run`: create plan → apply → DB status `queued` → rollback → DB status `running`; zero console errors. Evidence `reports/evidence/v5-repair-apply-live-smoke-2026-12-21.json` (`ok=true`, `appliedStatus=queued`, `rolledStatus=running`); screenshots `reports/screenshots/v5-health-repair-applied.png` and `v5-health-repair-rolledback.png`. Initial harness attempt failed because the temp server scheduler auto-claimed the requeued run before rollback; the harness now starts `createApp({ autoStartScheduler:false })` so the repair behavior itself is deterministic. Target health test 2/2 and full suite **753 tests · 752 pass · 0 fail · 1 skipped**. Limits: synthetic temp data; live UI smoke not full accessibility review; rollback restores only untouched requeued rows.

### CP-171 — Operational Trust refresh_backup encrypted backup runner

Wired `HealthService` backupRunner in `createApp`: requires owner repairs enabled, a real file DB, `SHALL_BACKUP_PASSPHRASE` >=12 chars (or `backupPassphrase` option), optional `SHALL_BACKUP_DIR`/`backupDir` (default `<dataDir>/backups`). Runner calls existing `createBackup`, records a completed `backups` row (archive path/db SHA/counts/bytes), returns result; passphrase never persisted or returned; in-memory/disabled/absent/short passphrase leaves runner unconfigured. New `v5-health-backup-runner.test.js` passes: stale backup → plan refresh_backup → confirm apply → `backupFreshAfter=true`, new `.shallbak` archive + completed row; in-memory/disabled capabilities false. Full suite **754 tests · 753 pass · 0 fail · 1 skipped**. Limits: no off-device restore drill in this increment; local encrypted backup only.

### CP-172 — Live Chromium smoke: encrypted backup repair via Diagnose UI

Scheduler-disabled temp runtime with `SHALL_ENABLE_HEALTH_REPAIRS=1`, a synthetic old completed backup row, `SHALL_BACKUP_PASSPHRASE` (>=12 chars) and `SHALL_BACKUP_DIR`. Real Chromium: Diagnose Shall showed refresh_backup checkbox enabled; unchecked requeue, checked refresh, created plan, applied; UI showed `executed` and `backupFreshAfter` true; DB had a new completed `bkp_...` row and the `.shallbak` archive existed; 0 console errors. Evidence `reports/evidence/v5-backup-repair-live-smoke-2026-12-21.json` (`ok=true`, `newBackupExists=true`, `newBackupStatus=completed`); screenshot `reports/screenshots/v5-health-backup-repair-ui.png`. Full suite unchanged **754 tests · 753 pass · 0 fail · 1 skipped**. Limits: temp runtime; local encrypted backup only; no off-device restore drill.

### CP-173 — Optional compute worker-token max-age enforcement

`ComputeNetworkService` now accepts `workerTokenMaxAgeMs` (positive integer ≤ one year or null); `createApp` accepts `computeWorkerTokenMaxAgeMs` defaulting to `SHALL_COMPUTE_WORKER_TOKEN_MAX_AGE_MS` (unset = null, opt-in). `verifyNodeToken` compares hash first, then rejects missing/old `worker_token_issued_at` when max age is configured; rotation updates issued_at. New `apps/local-runtime/test/v5-compute-token-expiry.test.js` 2/2 pass (aged token 401, rotated new token 200, old 401; null max age keeps legacy aged token accepted). Full suite **756 tests · 755 pass · 0 fail · 1 skipped**. Limits: off by default; no one-time token consumption, cleanup job or OS keychain.

### CP-174 — Proactive local macOS desktop notification API

Added `ProactiveOsNotifier` (`packages/shall-product/src/proactiveOsNotify.js`) and `POST /api/v1/intelligence/findings/:id/os-notify`: explicit owner-triggered local macOS notification via escaped `osascript display notification`; injectable sender for tests; dry-run preview, active-finding gate, idempotent success audit id `posn_<hash>`, failure audit; no network/external provider. New `v5-proactive-os-notify.test.js` passes (dry-run no send, one send, replay skipped, resolved rejected, failure audit only). Full suite **757 tests · 756 pass · 0 fail · 1 skipped**. Limits: API-only (no UI button yet); only macOS desktop notification transport; no claim of delivered-to-user viewing or notification settings enforcement.

### CP-175 — Proactive desktop notification UI modal

Added **Notify desktop…** button on active Proactive finding cards and `openProactiveOsNotifyModal`: dry-run preview checked by default, explicit confirmation before real send, JSON result preview; states local macOS osascript/no network/no external provider/notification-only/no remediation. Extended `v5-proactive-os-notify.test.js` with static UI assertions; tests 2/2 pass. Full suite **758 tests · 757 pass · 0 fail · 1 skipped**. Limits: static UI test only (no live browser click; osascript delivery tested via injectable sender, not actual user notification display).

### CP-176 — Live Chromium smoke: desktop notification UI with injected sender

Temp runtime with `proactiveOsSender` writing payloads to a log; real Chromium: Proactive finding **Notify desktop…** dry-run preview sent 0; unchecking dry-run + confirming sent exactly 1 payload; UI result showed delivered; 0 console errors. Evidence `reports/evidence/v5-os-notify-ui-live-smoke-2026-12-21.json` (`ok=true`, `sentCount=1`, `dryRunNoSend=true`); screenshot `reports/screenshots/v5-proactive-os-notify-ui.png`. Full suite unchanged **758 tests · 757 pass · 0 fail · 1 skipped**. Limits: OS sender replaced with in-process test sender; real osascript/desktop notification display not exercised.

### CP-177 — Compute receipt list read API

Added `GET /api/v1/compute/receipts?projectId=&nodeId=&outcome=&limit=` over `ComputeNetworkService.listLeaseReceipts`; missing project 404; invalid filters/limit return 400 via service validation. Extended `v5-compute-receipts-api.test.js` (list contains succeeded receipt, project 404, limit=0 400; 2/2 pass). Full suite **758 tests · 757 pass · 0 fail · 1 skipped**. Limits: API-only, no receipt list UI yet; owner-scoped via normal runtime access, no worker-token data returned.

### CP-178 — Compute page recent worker receipts list

`loadCompute` now fetches `GET /api/v1/compute/receipts` with project scope and renders up to 20 recent receipts: outcome badge, taskRef/leaseId, workerId, summary, recorded time, and explicit worker-reported-only note; empty state when none. Static UI assertions extended in `v5-compute-receipts-api.test.js`; tests 2/2 pass. Full suite **758 tests · 757 pass · 0 fail · 1 skipped**. Limits: static UI wiring only; no live browser click/screenshot for the list yet.

### CP-179 — Live Chromium smoke: Compute recent worker receipts list

Temp runtime + real Chromium: worker-header API claim/receipt for `receipt-list-task`; Compute page showed **Recent worker receipts**, summary text, taskRef and worker-reported-only/no-independent-verification note; 0 console errors. Evidence `reports/evidence/v5-compute-receipt-list-live-smoke-2026-12-21.json` (`ok=true`); screenshot `reports/screenshots/v5-compute-receipt-list-ui.png`. Full suite unchanged **758 tests · 757 pass · 0 fail · 1 skipped**. Limits: temp runtime; API-submitted worker receipt; no execution/verification claim.

### CP-180 — Signed Play-format Android App Bundle (AAB) for WebView wrapper

Downloaded bundletool 1.18.1 jar to an owner tools directory OUTSIDE the repo (not committed). Added `scripts/build-lantern-android-aab.mjs`: copies validated assets, aapt2 proto-format compile/link, d8 dex, module zip (`base/manifest/AndroidManifest.xml`, `base/resources.pb`, `base/dex/classes.dex`, `base/assets/www/*`, `base/res/*`), bundletool build-bundle + validate, jarsigner with env-based external release keystore credentials. Artifact `reports/builds/LanternMeadows-release.aab` **51,731 B**, SHA-256 `0229cec0a840c45730ce84155debadbf62a497aea4c51d5d70ba960b62cf8d7b`, same release cert SHA-256 `4fe074f18a40bd4fb13353c500976451d9728b8c41b07115f7ab1eeb66a428d5`; `jarsignerVerified=true`, `bundletoolValidated=true`; evidence `reports/evidence/v6-reference-android-aab-2026-12-21.json` + project evidence; extended `v6-android-release.test.js` (hash/bytes/entries/cert/boundary). Full suite **758 tests · 757 pass · 0 fail · 1 skipped**. Limits: signed AAB built/validated locally; no Play Console upload/review, no physical-device run, no monetization, not an engine build.

### CP-181 — Signed-AAB universal APK on API35 emulator

Using bundletool 1.18.1, built a universal APK set from `reports/builds/LanternMeadows-release.aab` with the external owner release keystore (`universal.apk` 58,479 B, SHA-256 `37e3c923…e249`). Headless AVD `shall_api35` cold boot + install Success; launched `com.shall.controlcenter.lanternmeadows/.MainActivity` and observed `topResumedActivity` matching. Screenshot `reports/screenshots/v6-aab-emulator-initial.png` shows First Light gameplay 0/3 fireflies, 0:02, 0 stumbles, 44 fps · 22.7 ms; no FATAL EXCEPTION/AndroidRuntime matches in the sampled logcat. Evidence `reports/evidence/v6-aab-emulator-qa-2026-12-21.json` (`ok=true`). Limits: local emulator only, not physical device; no Play Console upload/review; no monetization; single launch smoke, no full-level or extended battery/performance test. Full suite unchanged 758.

### CP-182 — AAB-derived universal APK touch movement on API35 emulator

Reinstalled `/tmp/shall-aab-apks/universal.apk` (from signed AAB) on cold-boot headless AVD `shall_api35`; UIAutomator reported `Move right` bounds `[294,1774][417,1890]`. Issued six `adb shell input tap 355 1832` taps 0.25s apart: timer advanced `0:01 → 0:08`, measured changed `15 fps · 33.3 ms → 36 fps · 27.8 ms`; screenshot `reports/screenshots/v6-aab-emulator-moved.png` shows fox moved right and right-arrow focus outline; `topResumedActivity` MainActivity; no fatal logcat matches. Evidence `reports/evidence/v6-aab-emulator-touch-qa-2026-12-21.json` (`ok=true`). Limits: emulator only; touch smoke only; no physical device, full-level completion, long-run performance/battery/monetization, Play upload/review. Full suite unchanged 758.

### CP-183 — Proactive webhook allowlist capabilities API + modal display

Added `GET /api/v1/intelligence/webhook/capabilities` → `{configuredOrigins, secretConfigured, note}` (never returns the secret value). `openProactiveWebhookModal` (now async) fetches capabilities and shows allowlisted origins or an explicit none-allowlisted hint. Extended `v5-proactive-webhook-api.test.js` with caps assertions (origins, secretConfigured, secret value absent) and UI literals; 2/2 pass. Full suite **758 tests · 757 pass · 0 fail · 1 skipped**. Limits: owner-facing local runtime read; static UI assertions only, no live browser click for this change.

### CP-184 — Real Godot 4.8 macOS desktop app export

Downloaded official Godot 4.8 export templates (1.3 GB tpz to /tmp, not committed) and installed only `macos.zip` + version under `~/Library/Application Support/Godot/export_templates/4.8.stable/`. Built a temp copy of the full three-level reference project, wrote combined Web+macOS presets, ran `Godot --headless --export-release macOS build/macos/LanternMeadows.app`. Result: `LanternMeadows.app` 143 MB bundle; executable 149,260,672 B SHA-256 `31bf2616…adf`, pck 245,768 B SHA-256 `84502851…1d2e`, bundle id `com.shall.controlcenter.lanternmeadows` v1.0.0; `codesign --verify --deep --strict` valid on disk / satisfies designated requirement (ad-hoc identity `-`). Added `GameStudioService.exportGodotMacOS`, route, UI button, and unit test in `gameStudio.test.js` (11/11 pass). Full suite **759 tests · 758 pass · 0 fail · 1 skipped**. Limits: local ad-hoc only, not Developer ID/notarized; not interacted with; bundle left in /tmp and not committed; other engine platforms pending.

### CP-187 — V6.2 structural rich prompt editor (w25 merged)

Merged `f9642aa` as `af4d1a5`: `prompt-editor-core.js` + shell wiring. TipTap JSON → structural text (bullets, ordered markers respecting start, two-space nesting, hard breaks, code blocks, blockquotes); rich Enter splits non-empty list items/exits empty list items; Shift+Enter hard break; IME composition guard; single stable prompt getter for normal/button/fallback/watchdog/agent-handoff paths; fallback textarea with list/ordered marker handling; per-project localStorage draft save/restore/clear; late rich boot cannot replace active fallback. `v62-rich-editor.test.js` 18/18 pass. Full suite **783 tests · 782 pass · 0 fail · 1 skipped**. Limits: no live browser E2E; TipTap CDN-loaded; marks not serialized as markup; drafts local-only and exclude attachments.

### CP-188 — V6.2 approval-gated QR pairing bootstrap (w27 merged)

Merged `a5a0716` as `ad67959`: `apps/remote-relay/src/qr-code.js` pure QR byte-mode encoder/SVG and `qr-pairing.js` `QrPairingService`/routes. SQLite-backed single-use expiring challenge atomically consumed at claim, approval via existing ApprovalService, device/session issued only on approved complete, hashed session cookie, tamper/wrong-decider/expiry/reuse tests. `node --test apps/remote-relay/test/*.test.js` -> 17 pass, 0 fail; added remote-relay test script. Limits: NOT wired into running relay/server.js/PAIR_PAGE; legacy browser `/api/v1/remote/pair` bypass still active until gated; runtime QR still uses external qrcode; no physical iPhone/cellular verification. Main full suite unchanged 783 tests (782 pass, 1 skip).

### CP-189 — V6.2 prompt queue API ordering/pagination and queuePosition (w24 merged)

Merged `4a3a646` as `4cd7539`: GET `/api/v1/prompts` now newest-edge paging (default 200, 1–500, offset, order asc/desc) with `total/limit/offset/order/hasMore/nextOffset` and per-run live `queuePosition` (project-relative rank among queued non-cancel-requested runs in scheduler order); POST position uses `MAX(position)+1` per project and replays original position. Workspace default deterministic for omitted `workspaceId`; explicit non-empty validated. `v62-prompt-queue.test.js` 5/5 pass. Full suite **788 tests · 787 pass · 0 fail · 1 skipped**. Limits: offset not keyset cursor; legacy shell still prints insertion ordinal; no tray/reorder/edit UI; POST projects still allows omitted workspaceId until strict wiring; no 10k benchmark.

### CP-190 — V6.2 keyboard shortcut command registry (w26 merged)

Merged `9eb7d77` as `c397c09`: new `apps/local-runtime/src/shortcuts.js` with 21 stable command IDs / 6 categories, platform Mod resolution, scope priorities, conflict/reserved detection with replace/swap/cancel, clear/disable/reassign/restore command/category/defaults, versioned `shall-shortcut-keymap` import/export, per-device preferences, cheat sheet query data. `v62-shortcuts.test.js` 30/30 pass. Full suite **818 tests · 817 pass · 0 fail · 1 skipped**. Limits: pure module only; no keydown listener/UI/Settings/live hints; old ad-hoc handlers not reconciled; single combos only; curated reserved list.

### CP-191 — V6.2 Travel Mode readiness engine (w29 merged)

Merged `69b26e5` as `9db4e5b`: pure `packages/shall-product/src/travelMode.js` with 14 checks (power, battery, sleep/lid, network, secure URL, device enrollment, host runtime, worker health, queue durability, disk, recovery, last backup, provider availability, last external test); statuses Ready/Needs attention/Untested, remediation, fail-closed stale/malformed evidence, localhost cannot prove external, desktop-host authority, explicit AC-only time-limited keep-awake plan + limitations, report serialization/tamper checks. 12/12 tests pass. Full suite **830 tests · 829 pass · 0 fail · 1 skipped**. Limits: module only, not wired to host facts/OS controls; no battery/lid adapter; no live restore or external connectivity test.

### CP-194 — V6.2 settings registry and relocation inventory (w30 merged)

Merged `9ff256a` as `4f1892d`: `settingsRegistry.js` pure module with 15 sections, 59 definitions, 39 controls, 9 legacy links; normalized search, deep-link build/parse/resolve, default→owner→workspace→project scope resolution with restriction-only clamping, set/clear/reset/validate, stable error codes; no `full_admin` setting. Inventory documents current location/proposed/rationale/redundancy and finds existing `/classic#settings` link has no target. `v62-settings-registry.test.js` 17/17 pass. Full suite **866 tests · 865 pass · 0 fail · 1 skipped**. Limits: no Settings UI, HTTP persistence/migration or browser test; proposed definitions are not current behavior.

### CP-195 — V6.3 runtime profile and single-runtime CLI (w32 merged)

Merged `2bbcd6d` as `d6d91fd`: safe profile parser accepts KEY=VALUE plus shell quoting/legacy %q/$'...' without eval; validates root/Node/port; precedence explicit --port > profile SHALL_PORT > env PORT > 3985; all commands accept --profile-config/SHALL_PROFILE_CONFIG and attach effective profile; duplicate healthy runtime returns exit 3 alreadyRunning with actual port 3995 even if caller requested 3985 and never spawns. `v63-runtime-profile.test.js` 3/3 + ops-cli 6/6 pass. Verified installed legacy runtime-config read-only via `status --profile-config`: ok true, state running, pid 84072, port 3995, root active checkout. Full suite **869 tests · 868 pass · 0 fail · 1 skipped**. Limits: profile not set host/data dir; same SHALL_DATA_DIR/run env required; different data dirs independent; no unmanaged-server detection; installer/native host tests pending.

### CP-198 — V6.2 unified /v3 navigation UI + workspace picker (w35 merged), live smoke

Merged `4512d53` as `4393ee9`: single experienceRoute-backed nav state, workspace picker from GET /api/v1/workspaces and explicit ?workspaceId project scoping, sidebar tabs + compact header tabs from one selector, URL/pushState/popstate/deep-link normalization, unauthorized route recovery, draft retention, useTemplate explicit workspaceId. `v62-nav-ui.test.js` 15/15 + route tests 12/12 pass. Live Chromium (temp runtime, 1280×900): explicit w1/chat/p1 opened; Game Studio click set experience=game; workspace switch to Beta set workspaceId=w2 and project options ["All projects","Beta Project"], one aria-current tab in each strip, zero console errors. Evidence `reports/evidence/v62-nav-ui-live-smoke-2026-12-21.json`; screenshot `reports/screenshots/v62-navigation-unified.png`. Full suite **925 tests · 924 pass · 0 fail · 1 skipped**. Limits: headless only; no Safari/Firefox, real streaming/build switch, real pointer/keyboard, 7-viewport matrix, full folder UI.
