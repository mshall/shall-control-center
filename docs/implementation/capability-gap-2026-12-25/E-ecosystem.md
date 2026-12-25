# Capability Gap Analysis - Cluster E: Ecosystem (15-22, 30)

> **Status:** READ-ONLY audit of actual code, routes, migrations, tests and wiring at HEAD `c6b88732` (`c6b887321a2b028ccdc5d95cddb178f881e04081`).
> **Scope:** Cluster E - 15 Autonomous Research Engine, 16 Visual Computer Control, 17 Workflow Studio, 18 Event-Driven Automation, 19 Knowledge Graph, 20 Agent Factory, 21 Universal Connector Hub, 22 Vanthor Marketplace, 30 Enterprise Foundation.
> **Tree:** `tree-5b69afa374319480` - cluster E. **Worktree:** `.worktrees/worker-771-gap-e`. **Branch:** `swarm/gap-e-ecosystem`. **Audit date:** 2026-12-25.
> **Evidence rule:** States use the founder 1-12 scale. A capability state is the lowest common maturity of its material components; component states are listed separately so a mature sub-system is not hidden by a missing sibling. No percentages are fabricated. Measured counts are from commands executed in this worktree on 2026-12-25; everything else is labelled existing-evidence or unverified.

## 1. At a glance

| Capability | State | Priority | Complexity | Effort (estimate) | Owner area |
|---|---|---|---|---|---|
| **15 Autonomous Research Engine** | **9 - Missing entirely** | P1 | XL | 8-14 engineer-weeks (estimate; spec + schema first, fixture-only MVP 3-5 weeks) | Knowledge & Research (proposed) |
| **16 Visual Computer Control** | **4 - Partially implemented** | P1 | XL | 6-10 engineer-weeks for full closure (browser/agent-on-browser subset 2-3 weeks; native macOS desktop executor 3-5 weeks) | Runtime Platform - Preview/Computer Control (proposed) |
| **17 Workflow Studio** | **8 - Planned but not implemented** | P1 | XL | 8-12 engineer-weeks for builder + runtime (service/dry-run/execution MVP 3-5 weeks) | Agent Studio / Workflow Platform (proposed) |
| **18 Event-Driven Automation** | **4 - Partially implemented** | P0 | L | 3-5 engineer-weeks (event-trigger layer + inbound webhook + webhook retry; estimates) | Runtime Platform - Scheduling & Automation (proposed) |
| **19 Knowledge Graph** | **4 - Partially implemented** | P1 | L | 3-5 engineer-weeks (estimate; scheduled reindex + source extension first 1.5-2 weeks) | Knowledge / Context Platform (proposed) |
| **20 Agent Factory** | **4 - Partially implemented** | P0 | L | 4-8 engineer-weeks (canonical model + lifecycle MVP 3-5 weeks; evaluation runner + marketplace later) | Agent Studio / Workforce (proposed) |
| **21 Universal Connector Hub** | **4 - Partially implemented** | P0 | L | 4-8 engineer-weeks (MCP + generic connector subset 4-6 weeks) | Integrations / Connector Platform (proposed) |
| **22 Vanthor Marketplace** | **4 - Partially implemented** | P1 | L | 4-6 engineer-weeks (authz fix 2-3 days; install/integrity/compat MVP 3-4 weeks) | Marketplace / Ecosystem (proposed) |
| **30 Enterprise Foundation** | **4 - Partially implemented** | P2 | XL | Bookkeeping/audit/role consolidation 1-2 weeks; SSO+SCIM 4-8 weeks; billing 6-12+ weeks (all estimates, founder-gated) | Identity, Authz & Administration (proposed) |

**One-line result:** Six ecosystem capabilities are partial; two are absent/contract-only. The strongest ready-made assets are the schedule/retry/approval engine, preview + consent primitives, Agent Studio contracts, the plugin connection lifecycle and context/project graphs. The biggest holes are MCP/generic connectors, event triggers, agent evaluation/versioning and marketplace install/integrity.

State histogram (capability level): 4 (Partially implemented) x 6; 8 (Planned but not implemented) x 1; 9 (Missing entirely) x 1.

State scale (founder 1-12):

| Code | State |
|---|---|
| 1 | Implemented + integrated + tested + operationally verified |
| 2 | Implemented + tested but not operationally verified |
| 3 | Implemented but not fully integrated |
| 4 | Partially implemented |
| 5 | Implemented but architecturally inadequate |
| 6 | Implemented with critical defects |
| 7 | Implemented but unavailable in installed application |
| 8 | Planned but not implemented |
| 9 | Missing entirely |
| 10 | Blocked by genuine external dependency |
| 11 | Intentionally deferred |
| 12 | Deprecated / redundant |

## 2. Top 5 actionable P0/P1 gaps

| # | Capability | Priority | Gap | Why now / first step | Effort |
|---|---|---|---|---|---|
| 1 | 21 Universal Connector Hub | **P0** | **Connector Hub has no MCP runtime and only hard-coded connectors** | The catalog advertises plugin type 'mcp' and 40 connectors, but there is no MCP client/transport/tool schema and no generic REST/GraphQL connector. Every agent/workflow integration would otherwise become bespoke code. The OAuth/vault/permission substrate already exists to build on. **First step:** Land a design decision + stub MCP client contract (allowlisted server, tool schema, permission mapping) that reuses connection lifecycle + vault; do not expose arbitrary commands. | 4-8 engineer-weeks |
| 2 | 18 Event-Driven Automation | **P1** | **Automation is time-only: no event->action triggers, no inbound webhook receiver, outbound webhook has no retry** | Schedule engine + ScheduleExecutor + retry/approval are ready and tested; the missing piece is a thin trigger/ingress layer. Building a new event bus would duplicate the two existing tick loops. **First step:** Spec automation_triggers + durable trigger_deliveries, start with one internal event (prompt_run.failed) -> create a schedule occurrence; reuse ScheduleExecutor. | 3-5 engineer-weeks |
| 3 | 20 Agent Factory | **P0** | **Agent Factory sprawl: four agent models, no evaluation/activation lifecycle** | Agent identities/permissions exist in four incompatible stores and Agent Studio contracts are pure/unwired. Adding a fifth model or building UI first would cement drift; declare one canonical model and adapt. **First step:** ADR declaring Agent Studio contracts canonical; map AgentOrg agent_definitions / Workforce agent_roles / AutoTeam plan agents to it; add an integration adapter and migration tests. | 4-8 engineer-weeks |
| 4 | 19 Knowledge Graph | **P1** | **Knowledge graph is manual, narrowly sourced and two disconnected graphs** | The graph exists and is authorized, but only 9 canonical tables are indexed, indexing is manual (no scheduled reindex), search is literal substring, and the project dependency graph is disconnected. Scheduled reindex can reuse ScheduleService. **First step:** Wire a scheduled incremental contextGraph.index for active projects via existing scheduler; extend sources to memory_entries/session_handoffs/work_items; add lastIndexedAt/stale to UI. | 3-5 engineer-weeks |
| 5 | 22 Vanthor Marketplace | **P1** | **Marketplace is a registry only, flag-off, with visibility not enforced on reads** | Reads can bypass scope (by-id; list without viewer) and the Validate button is a free status flip. Install/version/integrity/security review are absent. Fix the authorization boundary before building any distribution on it. **First step:** Derive viewer server-side from principal+workspace; enforce scope in get/list/collections; stop accepting body.owner; add visibility tests. | 4-6 engineer-weeks (authz fix 2-3 days) |

## 3. Capability findings

### 15. Autonomous Research Engine

> **State 9 - Missing entirely.** No research planner, retrieval, citation, claim, freshness or contradiction engine exists. The only 'research' artefacts are a chat-mode label, a static V7 routing example and unrelated Challenger/release provenance uses of the word claim/contradiction.

**Purpose.** Plan and execute multi-source research, extract typed claims, keep source-backed citations and freshness, detect contradictions and produce an auditable evidence-based report without unverified assertion.

| Field | Value |
|---|---|
| Priority | **P1** |
| Complexity | **XL** |
| Effort (estimate) | 8-14 engineer-weeks (estimate; spec + schema first, fixture-only MVP 3-5 weeks) |
| Owner | Unassigned - No CODEOWNERS file exists in the repo; no writer is named for this capability. |
| Owner area (proposed) | Knowledge & Research (proposed) |
| Target milestone / wave | Wave E-2 (proposed; Lead to confirm) - spec first, build after ecosystem P0/P1 closures |
| Measured tests (this audit) | 0 tests / 0 pass / 0 fail / 0 skipped |

**Module(s).** None dedicated. Adjacent reusable pieces: packages/shall-knowledge (provenance fields), packages/shall-product/src/challenger.js (claim/evidence taxonomy), packages/shall-plugins/src/local-adapters.js (approved-origin Playwright fetch), apps/local-runtime/src/captureService.js (consent boundary).

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `apps/local-runtime/src/v3-client.js` | 633, 4942 | MODE_HELP.research ('Gathers and summarizes context without edits.') and the /research slash-command mapping: presentation only, no engine behind it. |
| `apps/local-runtime/src/v3-client.js` | 27531, 27538 | V7 routing UI static example task/agent ('Summarise the approved brief with citations.', capabilities:['research']); sample data, not an execution path. |
| `packages/shall-product/src/challenger.js` | 6-8, 15, 62-70 | CHALLENGE_TYPES include supporting_evidence/contradictory_evidence/assumption; CHALLENGE_FACT_CLASSES fact/estimate/opinion/unknown; manual independent-review points with confidence. Reusable claim taxonomy, not automated research. |
| `packages/shall-knowledge/src/index.js` | 34-58 | Knowledge upsert stores sourceUri, gitRev, docVersion, contentHash, verificationStatus, updatedAt: provenance storage exists, no retrieval/citation pipeline. |
| `packages/shall-product/src/reality.js` | capability evidence freshness TTL model (used by v3-client.js:12171-12270) | Freshness TTL/observedAt/stale is modelled for capability evidence; reusable pattern for source freshness. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| Research chat mode label | 9 - Missing entirely | v3-client.js:633,4942 is static text; no execution. |
| Claim/evidence taxonomy | 2 - Implemented + tested but not operationally verified | ChallengerService manual review points; 27 adjacent tests pass; not automated research. |
| Citation/source ledger | 9 - Missing entirely | knowledge_records has sourceUri/hash only; no citation or claim linkage. |
| Freshness / contradiction detection | 9 - Missing entirely | Reality TTL pattern exists for capabilities; no research-freshness or contradiction engine. |

#### Integration points and dependencies

- **Integration:** Composer /research mode
- **Integration:** Knowledge records
- **Integration:** Challenger points and owner decisions
- **Integration:** Reality capability evidence TTL
- **Integration:** Screenshot/browser evidence and reports/artifacts
- **Dependency:** Model provider execution (shall-execute prompt worker)
- **Dependency:** Approved-origin retrieval (Playwright adapter / preview CDP or a new allowlisted HTTP fetcher)
- **Dependency:** Knowledge store (shall-knowledge)
- **Dependency:** Classification and egress policy (shall-classification, egressPolicy)
- **Dependency:** Evidence/freshness primitives (Reality capability evidence, ChallengerService)

#### Measured tests (this audit, from this worktree)

- **Result:** 0 tests / 0 pass / 0 fail / 0 skipped.
- **Notes:** Zero dedicated research tests exist. Adjacent reusable suites measured separately: 27 pass / 0 fail across packages/shall-knowledge/test/knowledge.test.js, packages/shall-knowledge/test/governance.test.js, packages/shall-product/test/challenger.test.js and packages/shall-flow/test/flow.test.js (flow is unrelated; the 27 figure includes it).

#### Runtime evidence

- No route, worker, schema, migration or seeded data for research planning/retrieval/citations was found by repo-wide grep across packages/*/src and apps/local-runtime/src.
- No claims/citations/research tables exist in packages/shall-store/migrations (grep found only shall_account_migration_claims and 0026_challenger).
- No runtime verification is possible because the capability is absent; the /research mode label is the only user-facing trace.

#### Security implications

- Nothing implemented, so no direct attack surface yet.
- A future engine must treat fetched web content as untrusted: prompt-injection defence, SSRF/egress allowlist, page-size/time caps, source classification, redaction before storage, no secret/session leakage into fetched URLs.
- Citation integrity needs immutable source snapshots or content hashes and retrieval timestamps; otherwise 'cited' claims can silently drift.

#### Known defects

- Capability absent while the /research mode label may imply retrieval that does not exist; there is no evidence, citation, freshness or contradiction output.

#### Missing functionality

- Research run/plan/task model and loop guardrails
- Query planning and source selection
- Allowlisted retrieval (HTTP/browser) with robots/egress policy
- Source snapshot/hash and citation ledger
- Claim typing and extraction (fact/estimate/opinion/unknown, supported/unsupported/contradicted)
- Freshness TTL and re-verification policy
- Contradiction/duplicate-source detection
- Report synthesis with per-claim citations
- Budget, cancellation and stop controls
- Evaluation fixtures and golden research tasks

#### Duplication risks

- ChallengerService already owns challenge/evidence types and fact classes; do not create a second claim taxonomy.
- Do not build another browser fetcher: the Playwright adapter and PreviewService already have origin allowlists and bounded evidence capture.
- Reality evidence freshness TTL should be reused rather than a parallel freshness field convention.

#### Bottlenecks

- No agent-visible retrieval tool is exposed today (only read-only local tool adapters and preview browser routes).
- No research loop budget/guardrail implementation exists; model/provider quota handling would be needed.
- Any live-web path needs an explicit egress decision, which is not present in the repo's founder decisions.

#### Remediation

- 1. Write a short spec and claim/citation schema that reuses CHALLENGE_FACT_CLASSES and knowledge provenance fields; decide whether citations are source snapshots + hashes or live links + hashes.
- 2. Add additive tables research_runs/research_sources/research_claims with project scope, status, budgets and timestamps.
- 3. Add one allowlisted retrieval adapter (reuse Playwright/CDP origin allowlist; never arbitrary URL/command) with size/time caps and egress audit.
- 4. Implement a planner->collector->extractor->verifier->synthesizer loop inside the existing prompt-queue worker lease/cancel model; cap iterations/cost.
- 5. Reuse ChallengerService types for assumptions/contradictions and the Reality TTL pattern for freshness; mark unsupported claims as unknown, never asserted.
- 6. Test with deterministic offline fixtures only; add a golden evaluation set before any live-web claim.

#### Acceptance criteria

- [ ] A research run produces claims each linked to a source id with retrievedAt and content hash, or is explicitly marked unsourced.
- [ ] Freshness state is computed from a TTL and shown per source/claim; stale sources are flagged not silently reused.
- [ ] Contradicting sources are recorded as contradictions with both citations.
- [ ] Retrieval is allowlist-only; arbitrary URLs/hosts are refused with an audited policy error.
- [ ] Run has bounded iterations/cost and can be cancelled; no secret appears in a citation or report.
- [ ] Offline tests cover supported/unsupported/contradicted/stale claims and prompt-injection fixtures.

#### Required validation

- Focused unit tests for claim typing, citation hash and freshness TTL
- Fixture-only end-to-end research run test
- Policy tests for disallowed origins/hosts and oversize pages
- Secret-scan/egress audit assertions
- Manual owner review of one synthetic report before any live-web use

#### External blockers

- No live-web egress approval/budget exists; do not access the network for this audit or the MVP.
- Provider quota/credential policies still apply to any research loop.

---

### 16. Visual Computer Control

> **State 4 - Partially implemented.** Real browser capabilities exist (owner-triggered Chrome CDP script runs: navigate/click/fill/wait, screenshot capture, annotations, host allowlist, playwright-core adapter) and a consent/permission state machine exists. Missing: desktop/OS input and screenshot execution, agent-initiated loops, live streaming, screenshot interpretation, and an executor for the capture consent plan.

**Purpose.** Let the owner or an approved agent observe and operate graphical applications/browsers safely: screenshots, accessibility/DOM input, typed/keyboard/mouse control, bounded multi-step actions, approvals, privacy redaction and macOS permission handling.

| Field | Value |
|---|---|
| Priority | **P1** |
| Complexity | **XL** |
| Effort (estimate) | 6-10 engineer-weeks for full closure (browser/agent-on-browser subset 2-3 weeks; native macOS desktop executor 3-5 weeks) |
| Owner | Unassigned - No CODEOWNERS; owner must be assigned before native work. |
| Owner area (proposed) | Runtime Platform - Preview/Computer Control (proposed) |
| Target milestone / wave | Wave E-1 (browser closure) then Wave E-3 (native desktop) - proposed, Lead to confirm |
| Measured tests (this audit) | 70 tests / 70 pass / 0 fail / 0 skipped |

**Module(s).** apps/local-runtime/src/captureService.js; apps/local-runtime/src/app.js preview/capture routes; packages/shall-product/src/previews.js; packages/shall-product/src/capturePolicy.js; packages/shall-plugins/src/local-adapters.js (playwright); migrations 0034-0042.

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `packages/shall-product/src/previews.js` | 1-15, 107-167 | PreviewService; runBrowserSteps launches headless Chrome via CDP; only navigate/click/fill/wait; Fetch.requestPaused blocks non-allowlisted HTTP(S) hosts; keeps up to 50 blocked URLs. |
| `packages/shall-product/src/previews.js` | 169, 227, 251-305, 355-391, 450-467, 215 | Session create/takeover/returnControl, assertAgentCanOperate, runSteps (1-12 steps), capture browser screenshot; labels.streamingImplemented:false. |
| `packages/shall-product/src/capturePolicy.js` | 1-27, 58-91, 628, 1475 | Pure capture consent state machine (preview -> permission_pending -> consented -> dispatched/completed/failed/cancelled/denied/revoked/expired); no I/O, no capture; requires exact preview digest + explicit confirm; finder + screenshot action catalog, crop/redaction metadata. |
| `apps/local-runtime/src/captureService.js` | 1-33, 50-70, 139 | Host bridge: realpath/lstat root containment, authorize hook before preview and dispatch, opt-in default off, metadata-only dispatch plan; explicitly says executing crop/redaction pixels is a host/native executor job. |
| `apps/local-runtime/src/app.js` | 14952-15439 | Capture routes: preview/permission/consent/dispatch/complete/fail/cancel/revoke/audit/opt-in behind withCaptureAuth and v7 sink gates. |
| `apps/local-runtime/src/app.js` | 15978-16002 | Preview routes: sessions, takeover, instructions, capture, navigate, click, run, script-runs, captures, annotations; owner-only via auth-gate fallthrough at app.js:3615. |
| `apps/local-runtime/src/app.js` | 2217, 2275, 3615 | authGateAuthorizeRequest: /api/v1/capture bypasses the generic gate because withCaptureAuth guards it; preview routes have no explicit branch and fall through to instance-owner-only. |
| `packages/shall-plugins/src/local-adapters.js` | 984-1176 | playwright local adapter: loads playwright-core (optional configured path), runs one approved URL, returns status/title/console errors/bounded PNG screenshot; approved origin/path checks; missing tool reports remedy. |
| `packages/shall-plugins/src/catalog.js` | 847-862 | Playwright catalog entry: prerequisite approved URL, limitation 'not a general test runner; opens one approved URL'; no arbitrary scripts. |
| `apps/local-runtime/src/v3-client.js` | 16628, 16651, 16669 | Capture UI states 'No executor is wired to this plan' / no screen capture, clipboard read or writes, and lists metadata-only dispatch actions. |
| `packages/shall-store/migrations/0034_preview_sessions.sql` | whole file | Preview session/control events schema; related 0037 captures, 0038 annotations, 0040 browser actions, 0041 script runs, 0042 blocked requests. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| Preview session control + browser script runs (CDP) | 2 - Implemented + tested but not operationally verified | previews.js + /api/v1/previews; previews.test.js + capturePolicy.test.js (28) pass; runtime preview/capture batch (42) pass; no new browser E2E in this audit. |
| Screenshot capture + annotations (Chrome headless) | 2 - Implemented + tested but not operationally verified | previews.js:450-467, routes 15993-16002; unit tests pass; existing live evidence only. |
| Playwright approved-URL probe adapter | 2 - Implemented + tested but not operationally verified | local-adapters.js:984-1176; v65-playwright-live passed 4/4 in this audit (real Chromium probe). |
| capturePolicy consent/permission state machine + captureService host bridge | 3 - Implemented but not fully integrated | pure policy + /api/v1/capture routes; no executor consumes the dispatch; UI says so. |
| OS desktop input/screenshot (keyboard, mouse, AX tree) | 9 - Missing entirely | No native automation driver or TCC integration found. |
| Agent-initiated bounded computer-use loop | 9 - Missing entirely | assertAgentCanOperate defined but not called; no tool exposure; owner-only routes. |

#### Integration points and dependencies

- **Integration:** PreviewService sessions used by /api/v1/previews/*
- **Integration:** captureService used by /api/v1/capture/* behind withCaptureAuth
- **Integration:** Playwright plugin adapter used by /api/v1/plugins/playwright/action
- **Integration:** Screenshot annotations can be linked to Action Required items
- **Integration:** Owner UI Settings > Capture & consent and Managed Previews
- **Dependency:** Chrome executable (resolveChromePath, SHALL_CHROME_PATH) and CDP WebSocket
- **Dependency:** playwright-core 1.66.1 (package.json:35) + Chromium binary
- **Dependency:** Owner session + project scope
- **Dependency:** macOS TCC Screen Recording/Accessibility for OS-level control (not implemented)
- **Dependency:** approval store for external-write actions (reuse approvals)

#### Measured tests (this audit, from this worktree)

- **Result:** 70 tests / 70 pass / 0 fail / 0 skipped.
- **Files:** `packages/shall-product/test/previews.test.js`, `packages/shall-product/test/capturePolicy.test.js`, `apps/local-runtime/test/v64-capture-service.test.js`, `apps/local-runtime/test/v64-capture-routes.test.js`, `apps/local-runtime/test/v64-capture-ui-polish.test.js`, `apps/local-runtime/test/v5-preview-api.test.js`, `apps/local-runtime/test/v10-r02-w581-f4-preview-hardening.test.js`, `apps/local-runtime/test/v65-playwright-live.test.js`.
- **Notes:** 28 pass across previews.test.js + capturePolicy.test.js; 42 pass across the 6 runtime files. v65-playwright-live (4 tests) ran a real installed-playwright-core HTTP probe and a temp file:// page in this audit. The opt-in v64-capture-live-e2e.test.js (Chromium E2E) was not run.
- **Key test names:**
  - `preview sessions enforce authorized scope and owner/agent control handover`
  - `preview captures are owner-triggered, authorized-domain bounded and stored as explicit screenshot evidence`
  - `preview script runs validate bounded steps and record completed/failed script evidence`
  - `V6.4 capture routes ... opt-in/permission digest/consent`
  - `playwright live: default npm-installed runtime runs the real HTTP probe (no module/executable overrides)`

#### Runtime evidence

- v65-playwright-live passed in this audit: default repo runtime resolved playwright-core and executed a real local HTTP probe plus a temp file:// page inside approved roots.
- Routes are wired in app.js (capture 15211-15439; previews 15984-16002) and covered by app-level tests.
- No desktop/OS input driver exists: no CGEvent/AXUIElement/clipboard/screen capture implementation was found; the macOS Swift host mentions no such APIs (packaging/macos/native/ShallHost.swift grep).
- captureService dispatch is a plan only; the UI says 'No executor is wired to this plan' (v3-client.js:16651) and captureService.js:24-28 defers pixel/crop/redaction work to a native executor.
- v64-capture-live-e2e.test.js:220 is opt-in (SHALL_V64_CAPTURE_E2E=1) and not part of the default suite.

#### Security implications

- Good: preview scripts run in an isolated temp Chrome profile; only authorized hosts are navigated; HTTP(S) subresource requests outside the allowlist are failed via CDP Fetch; preview routes are owner-only by auth-gate fallthrough; capture routes use withCaptureAuth; consent is bound to a digest and requires explicit confirm.
- assertAgentCanOperate (previews.js:305) has no caller in app.js: agent-initiated gating is dead code; today every script/capture route is an owner action, but the existence of the method may mislead future wiring.
- CDP Fetch interception covers HTTP(S) request URLs only; WebSocket/non-HTTP traffic is not covered (documented V5 limit). Blocked URL evidence is capped at 50 per run.
- Preview routes rely on the generic owner-only fallthrough rather than explicit per-route wiring; a future auth-gate allowlist edit could widen them accidentally. Add an explicit branch.
- Capture consent covers Finder selection + screenshot metadata but no pixel capture/redaction is executed by this runtime; stored preview screenshots are raw PNGs in data/previews without automated redaction.
- Recorded screenshots may show secrets/personal data; access is project-scoped file serving and no-store, but there is no retention/expiry policy found.

#### Known defects

- No executor consumes the capture consent dispatch: crop/redaction metadata is never applied; 'Mark complete' is manual (v3-client.js:16628).
- Only browser screenshot capture is supported (previews.js:453 rejects non-browser sessions) although PREVIEW_KINDS lists desktop, mobile_emulator, terminal, code_editor.
- No live stream: labels.streamingImplemented:false (previews.js:215); no screenshot interpretation, no automatic annotations.
- Agent operation gate method exists but is unused by routes (grep assertAgentCanOperate -> only its own definition).
- Browser steps are limited to 1-12 navigate/click/fill/wait; no hover/drag/upload/shortcut/touch; no conditions/loops; no desktop or emulator actions.
- No OS accessibility-tree reading, no clipboard, no multi-monitor, no TCC permission request execution; permission state is only a modelled state string.
- No test in the default suite executes the real Chrome capture E2E (opt-in test skipped by default).

#### Missing functionality

- OS-level screenshot, keyboard/mouse injection, accessibility tree (macOS AX / Windows UIA)
- Native executor for capturePolicy dispatch + pixel redaction/crop application
- Agent-initiated bounded computer-use loop and tool exposure with per-action approval
- Real permission request/denial handling for macOS Screen Recording/Accessibility
- Live screenshot stream and screenshot interpretation
- Mobile emulator, terminal and code-editor previews
- Per-action rate limits, global stop kill switch for computer use
- Retention/expiry policy for captured screenshots

#### Duplication risks

- Three browser/screenshot surfaces: PreviewService (CDP capture + runBrowserSteps), Playwright local adapter (one approved URL + optional screenshot), capturePolicy screenshot consent (metadata). They should share one allowlist/policy core rather than diverge.
- captureService.capture routes and /api/v1/previews/:id/capture both store screenshot evidence under different schemas; a unified evidence model is advisable.
- A new native desktop driver would be a fourth input path if not routed through the existing preview/session control model.

#### Bottlenecks

- Chrome binary path/version availability; headless-only; one isolated temp profile per run (safer but slow, no session continuity).
- No cross-platform native driver or macOS TCC automation; human permission grant required.
- Script step count/time caps and 30s timeout bound usefulness for long workflows.
- Owner-only routes mean agents cannot use this today; enabling agents requires auth/approval changes, not just UI.

#### Remediation

- 1. Decide scope: browser-only computer control vs OS desktop. Browser-only closure can reuse PreviewService, but wire explicit owner-only/agent auth branches and call assertAgentCanOperate for agent actors with per-session approval.
- 2. Build a native executor for capturePolicy dispatch (Swift host/Electron): real TCC permission request, screen capture, apply crop/redaction pixels, write to authorized destination, then complete()/fail(); add an E2E test with a synthetic local page.
- 3. Add per-action approval for external-write/OS actions, reuse approvals store with digest + single-use binding (same pattern as S-01).
- 4. Add a bounded observation->act loop with accessibility snapshot + screenshot, max steps/time/cost, and a kill switch; never allow arbitrary scripts.
- 5. Add screenshot retention/expiry and automatic redaction-on-capture; log network/egress evidence.
- 6. Extend tests: agent-gate negative tests, CDP egress coverage, permission state transitions, redaction pixel verification, cross-platform skip declarations.

#### Acceptance criteria

- [ ] An agent-initiated action is refused unless the session is active with agent control, a scoped approval exists and the action is in allowedOperations.
- [ ] capturePolicy dispatch executes on the host: crop/redaction applied, destination confined to approved roots, complete() recorded; denial paths tested.
- [ ] macOS permission request/deny state is surfaced with real TCC behaviour (or documented manual grant).
- [ ] Every browser action run has a host allowlist, bounded steps/time and a blocked-request record; no out-of-host navigation.
- [ ] No screen/clipboard/file is captured or written before explicit opt-in + per-action consent; audit contains ids/codes only.

#### Required validation

- Unit tests for preview control transitions and script validation
- Chrome/CDP live run on allowlisted + non-allowlisted origin with blocked log assertion
- Native executor integration test with synthetic files only (no user data)
- Negative security tests: expired/revoked consent, digest mismatch, foreign origin, owner-not-in-control
- Cross-platform capability declaration / skip reasons

#### External blockers

- macOS Screen Recording and Accessibility TCC prompts require a human 'Allow' on a signed app (D-04 manual lane); Windows/mobile hosts unavailable.
- No remote desktop/VM automation is authorised; live UI verification is a manual gate.

---

### 17. Workflow Studio

> **State 8 - Planned but not implemented.** No workflow definition CRUD, visual builder, DAG editor, dry-run, version/history/import/export or template gallery exists. Only pure Agent Studio workflow/team contract validators (unwired) and Auto Team plan DAG helpers exist; real execution primitives are reusable.

**Purpose.** Visual authoring, validation, versioning, dry-run, templating, import/export and execution-history of multi-step workflows over a reusable execution engine.

| Field | Value |
|---|---|
| Priority | **P1** |
| Complexity | **XL** |
| Effort (estimate) | 8-12 engineer-weeks for builder + runtime (service/dry-run/execution MVP 3-5 weeks) |
| Owner | Unassigned - Depends on Agent Studio G1 gate; no owner assigned. |
| Owner area (proposed) | Agent Studio / Workflow Platform (proposed) |
| Target milestone / wave | After V8.1 Agent Studio G1; proposed Wave E-2 |
| Measured tests (this audit) | 80 tests / 80 pass / 0 fail / 0 skipped |

**Module(s).** No studio module. Adjacent: packages/shall-agents/src/agentStudioContracts.js (pure workflow validation), packages/shall-product/src/autoTeam.js (plan DAG), packages/shall-flow/src/index.js (stage state machine), packages/shall-execute/src/scheduler.js (durable prompt queue), apps/local-runtime/src/scheduleExecutor.js.

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `packages/shall-agents/src/agentStudioContracts.js` | 1-20 | Header explicitly says PURE contract layer, deliberately NOT wired into app.js, routes, dispatch, scheduler or any Agent Studio UI; G0 contracts are not delivery. |
| `packages/shall-agents/src/agentStudioContracts.js` | 108-129, 1044-1165 | Schemas workflow/team; validateWorkflowGraph, validateWorkflow, createWorkflow, validateTeam, validateRunGraph (2141) - validated exit conditions/approval references but pure data contracts only. |
| `packages/shall-product/src/autoTeam.js` | 406-536, 538-589, 590-816 | validateDependencyGraph (duplicate ids, unknown/self deps, cycle detection), topologicalLevels, validatePlan, buildTeamPlan; editPlan/assignPlan/activatePlan - team task plan helpers, not a generic workflow studio. |
| `packages/shall-flow/src/index.js` | 8-38, 40-72, 74-130 | WorkflowService for Kanban work item stages with mandatory evidence and Definition of Done; a stage state machine, not a workflow definition/builder. |
| `apps/local-runtime/src/app.js` | 9949-9977, 10500-10520 | Auto Team plan routes (create/edit/validate/activate/schedule/handoffs/reviews) and flow board/transition routes are wired; no /workflows routes exist. |
| `packages/shall-execute/src/scheduler.js` | 1-20 | Durable prompt scheduler with atomic claims, leases, bounded concurrency - reusable execution substrate; it executes prompts, not workflow steps. |
| `apps/local-runtime/src/scheduleExecutor.js` | 98, 660, 761 | ScheduleExecutor claims occurrences and materializes prompt runs; reusable for time-triggered steps; default OFF. |
| `scripts/ci/verify-workflow-triggers.mjs` | whole file | CI workflow_dispatch-only validator tested by v10-local-workflow-triggers.test.js - GitHub CI policy, NOT a product Workflow Studio feature. |
| `apps/local-runtime/src/v3-client.js` | 142, 4092 | Workflow appears as a marketplace category and in specs/templates copy; no workflow studio view/route. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| Agent Studio workflow/team contracts (pure validators) | 3 - Implemented but not fully integrated | agentStudioContracts.js:1-20 pure/unwired; 28 contract tests pass. |
| Auto Team plan DAG validation + topological levels | 2 - Implemented + tested but not operationally verified | autoTeam.js:406-589; routes 9949-9977; tests pass. |
| shall-flow stage workflow engine (Kanban/evidence) | 2 - Implemented + tested but not operationally verified | shall-flow/src/index.js; 7 flow tests pass; app routes 10500-10520. |
| Visual workflow builder / canvas | 9 - Missing entirely | No UI view, route or module found. |
| Workflow dry-run / versioning / import-export / templates | 9 - Missing entirely | No workflow definition store or endpoints exist. |
| Reusable prompt-queue/schedule execution engine | 2 - Implemented + tested but not operationally verified | shall-execute scheduler + ScheduleExecutor; schedule tests pass. |

#### Integration points and dependencies

- **Integration:** Auto Team plans (/api/v1/v7/team/plans/*)
- **Integration:** Agent Studio workflow/team contract entities
- **Integration:** prompt queue worker + ScheduleExecutor (step execution)
- **Integration:** shall-flow stage gates
- **Integration:** approvals and ownership checks
- **Integration:** marketplace category 'workflow' (catalog only today)
- **Dependency:** Agent Studio contracts G0 (pure) and G1 gate
- **Dependency:** shall-execute prompt queue scheduler + scheduleExecutor
- **Dependency:** Auto Team plan DAG validators
- **Dependency:** approval store and policy decision
- **Dependency:** shall-flow stage machine for work items
- **Dependency:** UI/design system for a builder surface

#### Measured tests (this audit, from this worktree)

- **Result:** 80 tests / 80 pass / 0 fail / 0 skipped.
- **Files:** `packages/shall-agents/test/agents.test.js`, `packages/shall-agents/test/agentStudioContracts.test.js`, `packages/shall-workforce/test/workforce.test.js`, `packages/shall-product/test/autoTeam.test.js`, `apps/local-runtime/test/v7-routing-team-wiring.test.js`, `apps/local-runtime/test/v10-b3-autoteam-explain.test.js`, `packages/shall-flow/test/flow.test.js`.
- **Notes:** 73 pass across the 6 agent/autoteam files (shared with Capability 20) plus 7 pass in flow.test.js. No workflow-studio-specific tests exist: agentStudioContracts.test.js covers pure validation only; flow.test.js covers stage transitions only.
- **Key test names:**
  - `validateDependencyGraph/validatePlan cycle cases in autoTeam.test.js`
  - `Agent Studio contracts validation (28 tests)`
  - `work items enforce evidence at stage transitions (flow tests)`

#### Runtime evidence

- No /api/v1/workflows*, workflow definition table, workflow run table or workflow studio UI exists (repo-wide grep for workflow/DAG/builder hits only unrelated modules, Agent Studio contracts, CI validator and copy).
- grep shows agentStudioContracts is imported only by its own test (no app.js/runtime import).
- Auto Team plan routes are wired and tested; scheduling a plan uses workforce_settings persistence and does not execute steps by itself.
- No visual canvas/node editor library or module is referenced in the repo.

#### Security implications

- Pure Agent Studio contracts already reject inline credentials, absolute paths, unbounded cycles, invalid approval binding and execution-owner conflicts (tests present). Reuse these validators at every write boundary rather than inventing new rules.
- A builder must enforce per-workflow tool permissions + write-scope envelopes (AutoTeam allowedTools/writeFiles pattern), approval gates and a server-side dry-run that cannot execute side effects.
- Any import must be schema-validated and untrusted input; no arbitrary code/expressions in workflow definitions.

#### Known defects

- Capability absent. Adjacent partial pieces must not be reported as Workflow Studio: Auto Team plan DAG is a team-task planning helper; Agent Studio workflow schema is pure and unwired; the CI workflow validator is unrelated.

#### Missing functionality

- Workflow definition CRUD + immutable versions
- Visual node/edge editor or form-based builder
- Step/trigger/condition catalog with typed JSON-schema inputs/outputs
- DAG + cycle validation at save (reuse AutoTeam helpers + Agent Studio workflow validator)
- Dry-run/simulation with mocked effects and visible planned side effects
- Templates gallery (reuse Agent Studio team/workflow + AutoTeam workspace templates)
- Import/export (JSON/YAML) with schema validation and round-trip digest
- Run history, per-step logs, retries, cancellation, resume
- Publish/deprecate/version rollback
- Approval checkpoints and budget/limit controls

#### Duplication risks

- Multiple graph notions already exist: AutoTeam task dependency graph, Agent Studio workflow graph, shall-flow stage order, projectDependencyGraph. A Workflow Studio must reuse Agent Studio workflow schema + AutoTeam DAG validation instead of adding a fourth bespoke DAG engine.
- Do not create another executor: reuse durable prompt scheduler/worker lease or ScheduleExecutor materialization.
- Do not create another template system: Agent Studio team/workflow contracts + Auto Team workspace templates already define shapes.

#### Bottlenecks

- Agent Studio G1 gate is not passed; UI/runtime work is held by crosswalk (AS-01..AS-20 pending).
- The prompt queue executes prompt materialisations, not generic typed steps; a step adapter layer is required.
- app.js has a large line-budget gate, so new work should live in its own module rather than adding routes inline.

#### Remediation

- 1. Decide the canonical model: freeze Agent Studio `workflow` + `team` contracts as the definition format (G0), give each definition immutable content-digest revisions.
- 2. Build a `workflowStudio` service module (own file, own routes) with create/validate/dryRun/publish/list/get/delete and provenance/authz; reuse validateWorkflowGraph + validateDependencyGraph.
- 3. Adapter execution: map workflow steps to existing prompt queue tasks / ScheduleExecutor materialisation; no new queue. Add per-step retry via scheduleRetry semantics if needed.
- 4. Add JSON import/export with round-trip digest + schema/version compatibility reuse (checkSchemaCompatibility/migrateDocument in agentStudioContracts).
- 5. Add a small UI builder only after the service and dry-run are proven; gate behind a flag.
- 6. Tests: pure validator cases, dry-run no-side-effect assertions, version immutability, import/export round-trip, authz, cycle/unsafe-approval negative cases.

#### Acceptance criteria

- [ ] A workflow definition is schema-validated (rejecting cycles, unknown tools, inline secrets, unscoped write steps) and stored as immutable content-digest revisions.
- [ ] Dry-run returns the planned steps/effects with zero writes, requests or side effects.
- [ ] Publish -> run -> history round trip uses the existing prompt queue/schedule executor and records per-step status/errors.
- [ ] Import/export round-trips without loss and rejects schema-version mismatch or tampered digest.
- [ ] Templates exist and are installable per workspace; permissions/approvals enforced server-side.
- [ ] Run history is queryable and cancellation/retry is bounded.

#### Required validation

- Pure validation unit tests (reuse/add to agentStudioContracts.test.js and autoTeam.test.js)
- Dry-run side-effect absence test (spy/no DB writes, no network)
- App-level route/authz tests for owner/member/observer
- Execution integration test using a temp SQLite runtime + prompt queue stub
- Import/export fixture tests incl. tampered/unknown version refusal

#### External blockers

- Agent Studio G1 gate not passed (founder steer holds full Agent Studio UI/runtime/workflows/evaluation/deployment until then).
- No external dependency otherwise; build on local prompt queue.

---

### 18. Event-Driven Automation

> **State 4 - Partially implemented.** Time-based automation is mature: recurring schedules (timezone/DST/quiet hours/overlap/failure/missed-run policies), opt-in ScheduleExecutor materialising real prompt runs, S-03 persistent retry/backoff/budget/breaker, S-01 per-run approvals, outbound proactive webhook with HMAC. Missing: generic event->action triggers, inbound webhook receiver, event bus/subscribers, event conditions/filters, trigger registry, event replay. Outbound webhook has no retry/backoff.

**Purpose.** Run automations from time, events, triggers and webhooks with durable scheduling, dedupe, retry/backoff, approvals, idempotency, observability and one reusable execution engine.

| Field | Value |
|---|---|
| Priority | **P0** |
| Complexity | **L** |
| Effort (estimate) | 3-5 engineer-weeks (event-trigger layer + inbound webhook + webhook retry; estimates) |
| Owner | Unassigned - S-01/S-03 had named workers historically; no CODEOWNERS exists. |
| Owner area (proposed) | Runtime Platform - Scheduling & Automation (proposed) |
| Target milestone / wave | Wave E-1 (next available ecosystem wave) - proposed, Lead to confirm |
| Measured tests (this audit) | 129 tests / 129 pass / 0 fail / 0 skipped |

**Module(s).** packages/shall-product/src/schedules.js, scheduleRetry.js, scheduleApproval.js, proactive.js, proactiveWebhook.js, offlineOutbox.js; packages/shall-collab/src/index.js; apps/local-runtime/src/scheduleExecutor.js, scheduleRunNowHttp.js, resourceSchedulerAdapter.js, app.js schedule routes/timer.

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `packages/shall-product/src/schedules.js` | 50-105 | Vocabulary: SCHEDULE_FREQUENCIES hourly/daily/weekly/monthly (no cron/event), actions, overlap/failure/missed-run policies, date/timezone/history/delivery limits. |
| `packages/shall-product/src/schedules.js` | 296, 670, 1191, 1336, 1425-1481, 1573, 1675, 1761, 2902 | enumerateOccurrenceSlots; ScheduleService with create/update/pause/resume/skip/history/delivery/tick/runNow; real persisted occurrence/run/event ledgers. |
| `packages/shall-product/src/scheduleRetry.js` | 28-68, 100, 241, 269, 298, 340 | S-03 retry policy defaults/validation; failure classification; dead-letter reasons; deterministic exponential backoff with downward jitter; circuit-breaker state. |
| `packages/shall-product/src/scheduleApproval.js` | 37-49, 81-118 | S-01/S-02 approval kind 'schedule.run_now', deterministic marker prefix, single-use binding of approval to the exact schedule snapshot/plan digest. |
| `apps/local-runtime/src/scheduleExecutor.js` | 1-33, 98, 468, 660, 737, 761 | Claims eligible occurrences and materialises one real prompt run inside a SQLite transaction; stale-claim reconciliation; retry gate nextRetryAt; passes approval gate; wraps the real prompt worker. |
| `apps/local-runtime/src/app.js` | 11552-11670 | All schedule routes: list/create/preview/get/update/pause/resume/skip/run-now/approval-request/approval-revoke/retry/delete/history/delivery; v7 sink gates and owner/authz checks. |
| `apps/local-runtime/src/app.js` | 798-803, 16268-16347 | scheduleTickMs default 30_000; autoRunSchedules = SHALL_SCHEDULE_EXECUTOR === '1' (opt-in, default OFF); setInterval ticks the executor only when enabled; timer unref'd. |
| `packages/shall-product/src/proactive.js` | 1-16, 46-60, 376-442 | ProactiveService: fingerprint-deduplicated findings, scan run with dryRun; proactive scan has its own persisted schedule. |
| `packages/shall-product/src/proactiveWebhook.js` | 1-47 | Outbound webhook: owner allowlist from SHALL_PROACTIVE_WEBHOOK_ORIGINS, optional HMAC sha256 body signature, no redirects, 5s timeout, success dedupe by audit id, failure audit row (timestamped id), no retry/backoff. |
| `packages/shall-product/src/offlineOutbox.js` | 1-30, 88-101 | Durable owner-action outbox: commandId idempotency, inflight/acked/failed/conflict states, deterministic exponential backoff, auth pauses, status reconciliation before retry. Reusable delivery substrate; not wired to webhooks. |
| `packages/shall-collab/src/index.js` | 5-22, 38-68, 71-110 | Durable agent events (22 types), dedupe by dedup_key, delegation-depth/volume caps, markDelivered, feed/timeline. Event log only: no trigger dispatch/subscription engine. |
| `packages/shall-store/migrations/0067_v66_schedules.sql` | 35, 86, 113, 135 | schedules, schedule_occurrences, schedule_runs, schedule_events tables. |
| `apps/local-runtime/src/app.js` | 13438-13515 | Proactive scan schedule routes, webhook capabilities (allowlist/hidden secret) and finding webhook delivery route. |
| `apps/local-runtime/src/app.js` | 9699, 10296, 14738 | remote-control/events, collab/events, outbox/events endpoints exist as event logs; none is a generic trigger ingress. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| Recurring schedule service (recurrence/timezone/quiet hours/history/delivery) | 2 - Implemented + tested but not operationally verified | schedules.js + routes 11552-11670; v66/v7 schedule tests pass. |
| ScheduleExecutor + opt-in timer (materialise real prompts) | 2 - Implemented + tested but not operationally verified | scheduleExecutor.js; app.js 16268-16347; tests pass; default OFF. |
| S-03 retry/backoff/circuit breaker/dead-letter | 2 - Implemented + tested but not operationally verified | scheduleRetry.js; 21+ S-03 tests pass incl. restart/concurrency. |
| S-01 per-run grid approvals + manual run-now approval | 2 - Implemented + tested but not operationally verified | scheduleApproval.js; grid approval tests pass. |
| Proactive finding webhook (outbound, allowlist, optional HMAC) | 2 - Implemented + tested but not operationally verified | proactiveWebhook.js; not re-run here; no retry/backoff. |
| Durable collab event log + offline outbox | 3 - Implemented but not fully integrated | collab feed/timeline + outbox routes; not wired to automation triggers. |
| Generic event bus / event->action triggers | 9 - Missing entirely | No trigger registry, subscription dispatcher or bus found. |
| Inbound webhook receiver | 9 - Missing entirely | Only outbound proactive delivery exists. |

#### Integration points and dependencies

- **Integration:** Prompt queue worker through ScheduleExecutor.wrapWorker
- **Integration:** owner-only /api/v1/schedules UI (Settings > Schedules)
- **Integration:** approved operations/approvals and stop control
- **Integration:** proactive findings + webhook + OS notify
- **Integration:** collab event log and offline outbox (reusable, not wired)
- **Integration:** v7 boundary sink gate for every schedule mutation route
- **Dependency:** SQLite canonical store (prompt_runs, schedules, schedule_* tables)
- **Dependency:** DurablePromptScheduler + prompt worker (shall-execute scheduler.js)
- **Dependency:** approvals store for external_write/grid per-run approvals
- **Dependency:** owner authz + v7 boundary sink gates
- **Dependency:** provider worker lease/heartbeat and stop-control barrier
- **Dependency:** optional outbound network only for allowlisted webhook ORIGINS

#### Measured tests (this audit, from this worktree)

- **Result:** 129 tests / 129 pass / 0 fail / 0 skipped.
- **Files:** `apps/local-runtime/test/v7-schedule-run-now.test.js`, `apps/local-runtime/test/v7-schedule-retry-policy.test.js`, `apps/local-runtime/test/v7-schedule-retry-backoff.test.js`, `apps/local-runtime/test/v7-schedule-run-now-approval.test.js`, `apps/local-runtime/test/v7-schedule-grid-approval.test.js`, `apps/local-runtime/test/v7-schedule-executor.test.js`, `apps/local-runtime/test/v7-schedules-executor-independent.test.js`, `apps/local-runtime/test/v7-schedules-defect-fixes.test.js`, `apps/local-runtime/test/v7-schedules-history-pagination.test.js`, `apps/local-runtime/test/v7-schedules-delivery-projection.test.js`, `apps/local-runtime/test/v66-schedules.test.js`, `apps/local-runtime/test/v10-w745-schedule-owner-authz.test.js`.
- **Notes:** Measured this audit: 9 pass (v7-schedule-run-now.test.js) + 120 pass (remaining 11 files). All tests in these files passed. Not run here: v7-schedules-ui*, live browser, proactive-webhook suites, collab tests.
- **Key test names:**
  - `S-03 classification: transient / rate_limit retryable; auth / approval / validation / permanent never`
  - `S-03: retry gate persists across restart; concurrent finish and ticks create exactly one retry run/prompt`
  - `S-03: circuit breaker opens on consecutive failures, denies retries during cooldown, probes once after cooldown and closes on success`
  - `S-01 grid approval concurrency: Promise.all request replay returns one approval; Promise.all and a raced executor tick claim/materialize/consume exactly once`
  - `V7 run-now auth: signed-out 401, same-org observer 403, non-owner writer 403 owner-only, cross-tenant/missing 404`

#### Runtime evidence

- app.js wires the full schedule API and an opt-in tick timer; schedule executor tests exercise the real app with temp SQLite and real prompt materialisation.
- The schedule executor is OFF by default: `autoRunSchedules = process.env.SHALL_SCHEDULE_EXECUTOR === '1'` (app.js:803); the delivery route reports executorEnabled/executorTimerActive (app.js:11670).
- FOUNDER_DECISIONS_2026-12-25 records S-03 as IMPLEMENTED + VERIFIED + DEPLOYED (P0) and S-01 as IMPLEMENTED + VERIFIED + DEPLOYED; our tests confirm wiring in this worktree.
- No SSE/WebSocket or inbound webhook route exists in app.js (grep). 'Events' endpoints are read/append logs for remote control, collab, outbox, prompt runs; none dispatches an automation.
- ProactiveWebhookDeliverer is only for proactive finding notifications and requires an explicit owner-allowlisted origin.

#### Security implications

- Positive: owner-only schedule mutations with authz + cross-tenant 404/403 tests; per-run grid approvals bind exact run/schedule snapshot and are single-use; approval required for external_write; retry classification never auto-retries auth/approval/validation/permanent failures; retry gate persists across restart and concurrent claim tests protect exactly-once.
- Outbound webhook origin allowlist + optional HMAC sha256 over the body; redirects manual; 5s timeout; secret never returned. But signature has no timestamp/nonce (outbound only) and no retry policy.
- ProactiveWebhookDeliverer.#audit inserts audit_events without tenant_id/user_id (proactiveWebhook.js:25) unlike ScheduleService audits that set tenant_id/user_id (schedules.js:1081): multi-tenant audit attribution gap.
- Any future inbound webhook must add signature verification, timestamp/replay window, dedupe key persistence, size/rate limits and owner allowlist; currently none exists.
- Schedule events and payloads contain prompt text; access is owner-only, history is paginated; ensure project scope and redaction rules before exposing more broadly.

#### Known defects

- Schedule executor is opt-in and OFF by default, so a schedule created in the default app will not execute until SHALL_SCHEDULE_EXECUTOR=1 (delivery route exposes the flag state).
- Recurrence vocabulary is only hourly/daily/weekly/monthly - no cron expression, no minute-level granularity, no event trigger condition.
- Failure classification is regex-based (scheduleRetry.js:142-143) and the circuit breaker gates retry admission only; manual external_write recovery requires re-admission via run-now.
- Outbound proactive webhook has no retry/backoff and success-only dedupe; failure rows use Date.now()-suffixed ids; no tenant/user attribution on audit rows.
- FOUNDER_DECISIONS notes S-01 grid approval request/revoke is API-only UI pending (S-02 panel not wired); S-03 has no UI; classification heuristic.
- No generic event bus: collab events are not delivered to subscribers; offline outbox is not used for webhook delivery.

#### Missing functionality

- Generic event->action trigger engine (event types, filters/conditions, actions)
- Inbound webhook receiver endpoints with signature verification, replay protection, dedupe and rate limits
- Trigger/automation registry and enable/disable UI
- Event schema registry, correlation/causation and replay
- Outbound delivery retries + dead-letter for webhooks (reuse offlineOutbox)
- Notifications/escalation policies beyond proactive finding webhook/OS notify
- Cron expression support or arbitrary intervals
- Unified automation observability (runs across schedules/triggers/webhooks)

#### Duplication risks

- There are already two tick loops (DurablePromptScheduler in shall-execute and ScheduleExecutor's timer in app.js) plus proactive scan scheduling and autopilot/nightShift: adding a new event bus/scheduler would create a third engine. Build triggers as an adapter into ScheduleExecutor/prompt queue.
- offlineOutbox and collab event log both provide durable event/delivery primitives; choose one for webhook retry rather than a third outbox.
- proactiveWebhook is an outbound notification channel, not a general automation engine; do not conflate.

#### Bottlenecks

- 30s default schedule tick; tick work runs in the single Node process/DB; no horizontal scale (local-first).
- SQLite write contention between scheduler and prompt worker during ticks.
- Opt-in executor and no UI for retry policies/dead letters limit operator use.
- All mutations go through the large app.js route block and v7 sink gate; adding many trigger routes inline threatens the file-size budget.

#### Remediation

- 1. Specify event triggers as a thin layer over the existing ScheduleExecutor: persist automation_triggers (owner/project/scope, event type, filter expression validated JSON, action = schedule/prompt template, enabled) and a durable trigger_deliveries log.
- 2. Emit a small fixed event vocabulary from existing services (prompt_run.failed/succeeded, goal.state_changed, verification.finding_opened, schedule.run_failed). Reuse collab/agent_events or an outbox row; do not build a message broker.
- 3. Add an inbound webhook route with per-trigger secret + HMAC signature + timestamp/replay window, dedupe key and bounded rate limit; route matching must be allowlist/owner-created only; never auto-approve external_write.
- 4. Pipe outbound webhook failures through OfflineOutbox retry semantics (bounded attempts/dead-letter) and include tenant_id/user_id in audit rows.
- 5. Expose dead-letter/retry visibility in schedule history + UI; wire grid approval request/revoke into S-02 panel.
- 6. Tests: signature/replay negative tests, concurrent trigger delivery exactly-once, retry/backoff persistence across restart, authz cross-tenant 404.

#### Acceptance criteria

- [ ] An owner-configured event trigger fires exactly one durable prompt/action when its source event occurs; duplicates/replays are deduped by persisted key.
- [ ] An inbound webhook is accepted only for a configured trigger with valid HMAC signature + timestamp within replay window; invalid/expired/replayed requests are 401/409 and audited.
- [ ] Outbound webhook failures retry with bounded exponential backoff and dead-letter; no storm; restart preserves next attempt.
- [ ] No trigger can perform an external_write action without the existing approval gate.
- [ ] Trigger/authz tests pass for owner/member/observer/cross-tenant and all mutations are audited with tenant_id.

#### Required validation

- App-level temp-SQLite tests for event->action exactly-once + replay/dup
- Webhook signature/timestamp/oversize/rate-limit negative tests
- Restart persistence for retry gate and trigger deliveries
- App-level authz and cross-tenant tests
- No-network fixture tests for outbound retry

#### External blockers

- None for local event triggers. Inbound webhook exposure to the internet needs an explicit host/exposure decision and is not required for local-only mode.

---

### 19. Knowledge Graph

> **State 4 - Partially implemented.** Two real graphs exist: project-scoped ContextGraph (observed/inferred nodes+edges from 9 canonical sources, stale flags, incremental index, impact, literal search; API + UI) and the pure/read-only ProjectDependencyGraph (package/contract dependency graph + change impact via a single owner GET route). ContextQuality exists. Missing: event/scheduled reindex, broader sources, semantic search, cross-project links, unified graph view, contradiction detection.

**Purpose.** A provenance-aware, fresh, queryable graph of project knowledge, evidence, dependencies and impact, used by agents and humans for context, contradiction and change-impact reasoning.

| Field | Value |
|---|---|
| Priority | **P1** |
| Complexity | **L** |
| Effort (estimate) | 3-5 engineer-weeks (estimate; scheduled reindex + source extension first 1.5-2 weeks) |
| Owner | Unassigned - No CODEOWNERS; graph work spans product + runtime. |
| Owner area (proposed) | Knowledge / Context Platform (proposed) |
| Target milestone / wave | Wave E-1 (scheduled reindex + source extension) then Wave E-2 (facade/conflict) - proposed |
| Measured tests (this audit) | 104 tests / 104 pass / 0 fail / 0 skipped |

**Module(s).** packages/shall-product/src/contextGraph.js; packages/shall-product/src/contextQuality.js; packages/shall-product/src/projectDependencyGraph.js; apps/local-runtime/src/projectGraphAdapter.js; apps/local-runtime/src/v7ProjectGraphWiring.js; apps/local-runtime/src/contextQualityRoute.js; apps/local-runtime/src/workspaceTreeStore.js (adjacent layout tree, not a graph).

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `packages/shall-product/src/contextGraph.js` | 1-16, 24-64, 65, 140-177, 296-340 | ContextGraphService: CONTEXT_RELATIONS, canonical source list (9 tables), stable fingerprint/incremental indexing, stale flags, same-project nodes/edges, impact (default depth 2, max? validated), literal substring search boundary (no embeddings/semantics). |
| `packages/shall-store/migrations/0025_context_graph.sql` | whole file | context_nodes + context_edges with project_id, observed, stale, provenance, confidence, evidence, source_ref, first/last seen; indexes; observed/inferred distinct. |
| `apps/local-runtime/src/app.js` | 14114-14143 | Context-graph routes: preview, index, summary, nodes, node detail, edges, search, links, impact; auth gate at 3355-3390 uses project read/write. |
| `apps/local-runtime/src/app.js` | 3361-3390 | Auth gate: index/link require project write; node detail resolves node.project_id then authorizes project read; list/read/impact require explicit projectId read; missing projectId keeps handler 400. |
| `apps/local-runtime/src/app.js` | 14138-14140 | POST /api/v1/context-graph/links - explicit inferred links. |
| `apps/local-runtime/src/v3-client.js` | 12766-12780, 32068-32075 | Context Graph UI: loads summary/nodes/edges/preview, runs index, impact lookup; no scheduled reindex. |
| `packages/shall-product/src/contextQuality.js` | 35-97, 628, 724, 1877 | Context quality monitor/report/correction (27 tests); separate quality layer, not graph query. |
| `apps/local-runtime/src/contextQualityRoute.js` | 1-40, 151-172 | Route adapter for persisted ContextManager -> contextQuality. |
| `packages/shall-product/src/projectDependencyGraph.js` | 47-141, 888, 942, 1101, 1330, 1387 | Pure project dependency graph: node/edge kinds, confidence levels pinned/declared/inferred/unknown, change compat matrix, build/digest/assess/search/correct; no I/O. |
| `apps/local-runtime/src/projectGraphAdapter.js` | 1-40, 431, 1080, 1207, 1269 | Read-only SQLite loader + manifest/contract observations -> graph; adapter header states runtime persists no dependency/package-json/contract metadata; missing evidence never invented; read-only. |
| `apps/local-runtime/src/v7ProjectGraphWiring.js` | 34, 154-162 | Registers GET /api/v1/v7/projects/:projectId/graph; explicit auth-gate branch; single-project owner/observer read. |
| `apps/local-runtime/src/app.js` | 8499 | registerV7ProjectGraphRoute wiring after project health. |
| `apps/local-runtime/src/workspaceTreeStore.js` | 1-20 | Workspace tree is a layout/overlay store (folders/pins/placement) over canonical entities, not a semantic knowledge graph. Do not count it as graph coverage. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| ContextGraph service (nodes/edges/index/stale/impact/search) | 2 - Implemented + tested but not operationally verified | contextGraph.js; contextGraph.test.js included in the 104-test graph batch; API routes wired. |
| Context graph HTTP API + UI | 2 - Implemented + tested but not operationally verified | app.js:14114-14143; v3-client:12766-12780,32068-32075; auth gate 3361-3390. |
| ContextQuality monitor/report | 2 - Implemented + tested but not operationally verified | contextQuality.js + route; included in 104-test batch. |
| ProjectDependencyGraph core + read-only adapter + single GET route | 2 - Implemented + tested but not operationally verified | projectDependencyGraph.js; projectGraphAdapter.js; v7ProjectGraphWiring.js; tests pass. |
| Scheduled/event-driven incremental reindex + freshness automation | 9 - Missing entirely | No callers of contextGraph.index outside routes/UI. |
| Unified graph query facade + cross-graph links | 9 - Missing entirely | Two disconnected graph APIs/schemas. |
| Dedicated graph database | 12 - Deprecated / redundant (not adopted; SQLite sufficient at this scale) | No graph DB dependency; not needed; recommendation is to keep SQLite. |

#### Integration points and dependencies

- **Integration:** ContextGraphService in app.js:1030
- **Integration:** contextQuality + ContextManager
- **Integration:** projectDependencyGraph adapter/route (single project graph)
- **Integration:** workspaceTree/workspace lifecycle (adjacent only)
- **Integration:** checkpoint/work item/verification/objectives/specification data flows
- **Integration:** v3-client Context Graph UI
- **Dependency:** SQLite canonical store (context_nodes/edges, canonical tables)

#### Measured tests (this audit, from this worktree)

- **Result:** 104 tests / 104 pass / 0 fail / 0 skipped.
- **Files:** `packages/shall-product/test/contextGraph.test.js`, `packages/shall-product/test/contextQuality.test.js`, `packages/shall-product/test/projectDependencyGraph.test.js`, `apps/local-runtime/test/v5-context-graph-api.test.js`, `apps/local-runtime/test/v7-p108-project-graph-adapter.test.js`, `apps/local-runtime/test/v7-p108-project-graph-route.test.js`, `apps/local-runtime/test/v7-p108-project-graph-route-wired.test.js`, `apps/local-runtime/test/v7-p108-project-graph-route-fixes.test.js`, `apps/local-runtime/test/v7-p108-project-graph-route-root-names.test.js`.
- **Notes:** All 104 executed in this audit. Key route tests use temp SQLite and real handlers (auth 401/403/404, read-only file reader, no writes).
- **Key test names:**
  - `V5 Context Graph HTTP: index, nodes/edges, manual link, impact, search and project isolation`
  - `W531 owner GET is wired: real single-project graph, digest, provenance, injected v7Now clock, no data writes`
  - `W531 auth gate: signed-out 401, observer 200, same-tenant non-member and foreign 404, role without read 403`
  - `W531 the wired file reader opens SQLite read-only: repeated helper reads leave db/WAL bytes unchanged and the handle refuses INSERT`

#### Runtime evidence

- Context graph routes are registered and UI calls them; auth gate checks exist per route; tests executed this audit confirm index/link/read/impact/isolation behaviour.
- Project graph route is registered once after project health (app.js:8499) as an owner/observer GET; it is read-only by design and loads SQLite read-only.
- No callers scheduled contextGraph.index: grep shows only routes and UI button; no tick/schedule integration.
- Live dev profile has zero rows for goals/prompt_runs per FOUNDER_DECISIONS D-03, so graph content in the running Dev instance is effectively empty; not verified live here.

#### Security implications

- Positive: every graph read/write is project-authorized; cross-project node lookup resolves project_id before authorizing; unauthorized returns 404; project graph opens SQLite read-only with WAL bytes unchanged (test); adapter drops unauthorized observations before reading content.
- Provenance distinguishes observed vs inferred with confidence/evidence; inferred links are hypotheses and the impact response says so.
- Inferred links can mislead decisions if UI overstates confidence; there is no automatic contradiction detection, only the conflicts_with relation type.
- Context quality reports may include excerpts of canonical records; project scoping and auth still apply. Graph data may carry secrets if canonical text carries them; indexer copies labels/summaries from canonical rows - add redaction before scaling.
- Literal LIKE queries are bounded? query is passed into SQL param safely; test covers search. No embeddings means no vector DB data leakage, but also no semantic privacy filtering.

#### Known defects

- Context graph indexes only 9 canonical tables (prompt_runs, acceptance_criteria, prompt_requirements, verification_runs, verification_findings, objectives, specifications, spec_requirements, reality_capabilities): no conversations, memory, handoffs, files, artifacts, plugins, schedules or workspace tree.
- No automatic/scheduled reindex or watcher: index/preview only via API call or UI button; stale detection happens only when index runs.
- Search is literal case-insensitive substring matching (declared boundary, no semantic/embedding search).
- Two disconnected graph implementations: ContextGraph (/api/v1/context-graph) and ProjectDependencyGraph (GET /api/v1/v7/projects/:projectId/graph) with separate schemas/routes; no unified traversal, no context<->dependency links.
- Project dependency graph depends on caller-supplied package/contract observations; runtime persists no dependency metadata, so graph is unknown/empty unless a caller supplies it.
- No cross-project sharing/link; no graph of graphs; impact depth only default 2 with bounds; no temporal/history view.

#### Missing functionality

- Scheduled/event-driven incremental indexing (freshness automation)
- Broader ingestion: conversations, memory, handoffs, artifacts, files, plugins, work items, schedules
- Freshness TTL + verifiedAt + stale UI semantics beyond stale flag
- Automatic contradiction/conflict detection (conflicts_with relation exists but no detection)
- Semantic/hybrid search and natural-language query
- Cross-project/workspace graph and shared entity resolution
- Unified query layer across context graph + project dependency graph + workspace tree
- Graph UI interactions: filters, saved views, path finding, timeline
- Audit/history of manual link provenance changes

#### Duplication risks

- ContextGraph vs ProjectDependencyGraph vs workspaceTree semantics overlap; three node/edge models risk three UIs. Add one facade/query layer; do not add a dedicated graph database or a third graph store at this scale.
- ContextQuality is another per-context model; ensure it references nodes rather than creating a parallel graph.
- Inferred-edge storage in context_edges vs manual project graph corrections could diverge; single edge provenance contract is safer.

#### Bottlenecks

- Index reads up to 9 tables per project and recomputes fingerprints in process; no bulk/batched job or FTS index.
- SQLite LIKE scan over nodes for search; fine at current data size, degrades with many nodes.
- No scheduled trigger means graph goes stale silently between manual reindexes.
- Project dependency graph requires external observations; no persistence path for manifests/contracts.

#### Remediation

- 1. Add scheduled incremental reindex: create an internal schedule/trigger calling contextGraph.index(mode='incremental') for active projects (use existing ScheduleService/ScheduleExecutor; no new timer). Record last indexed/stale summary.
- 2. Extend CANONICAL_SOURCES to memory_entries, session handoffs, artifacts, work_items/checkpoints, approvals (all project-scoped) with stable fingerprints; add redaction before copying labels/summaries.
- 3. Add freshness fields/TTL and verifiedAt semantics + stale reasons; surface lastIndexedAt and stale counts in summary/UI.
- 4. Add conflict detection using ChallengerService fact types or a light rule over conflicting nodes and evidence; keep conflicts_with inferred and evidence-bearing.
- 5. Introduce a read-only `knowledgeGraphFacade` that merges ContextGraph and ProjectDependencyGraph views for one project (return provenance-tagged results); use SQLite FTS5 for search optionally.
- 6. Tests: reindex incremental idempotence, stale transition, source coverage, authz, facade union, conflict fixture.

#### Acceptance criteria

- [ ] An active project's graph refreshes incrementally on a schedule without reindexing unchanged rows; stale nodes are flagged and visible in summary.
- [ ] New sources (at least memory, handoffs, work_items) appear as project-scoped nodes with provenance.
- [ ] A single read facade returns context + dependency graph results for a project with provenance and stale flags; no second graph store introduced.
- [ ] Search supports at least FTS-ranked text or documented literal-only boundary remains honest in UI; semantic claims are not made without an index.
- [ ] Contradiction fixtures produce conflicts_with links with evidence; authz isolation tests pass.

#### Required validation

- Unit tests for incremental idempotence/fingerprints/stale transitions
- App-level authz + cross-project tests
- Scheduled reindex integration test (temp SQLite, fake timer)
- Facade union provenance test
- FTS/query tests if added; redaction test for labels/summaries

#### External blockers

- None for SQLite-based improvements. Embedding models would be a provider/model decision; do not assume embedding availability.

---

### 20. Agent Factory

> **State 4 - Partially implemented.** Four overlapping agent models exist: AgentOrg agent_definitions (roles/assignments, only GET+bootstrap API), Workforce agent_roles (versioned roles/templates/routing matrix, wired), Auto Team team plans (DAG/templates/allowed tools/write scopes, wired), and Agent Studio contracts (16 portable versioned entities incl. agentDefinition/agentVersion/toolBinding/evaluation/deploymentManifest, pure and deliberately unwired). No canonical identity, no agent evaluation runner, no activation lifecycle API or UI.

**Purpose.** Define, configure, version, evaluate, activate and share reusable agents (templates, tools, permissions, knowledge, evaluation gates, deployment lifecycle, marketplace), with a single canonical agent identity.

| Field | Value |
|---|---|
| Priority | **P0** |
| Complexity | **L** |
| Effort (estimate) | 4-8 engineer-weeks (canonical model + lifecycle MVP 3-5 weeks; evaluation runner + marketplace later) |
| Owner | Unassigned - Agent Studio G0 was w290; G1 gate remains; no CODEOWNERS. |
| Owner area (proposed) | Agent Studio / Workforce (proposed) |
| Target milestone / wave | V8.1 Agent Studio G1 onward; Wave E-2 - proposed |
| Measured tests (this audit) | 73 tests / 73 pass / 0 fail / 0 skipped |

**Module(s).** packages/shall-agents/src/index.js + agentStudioContracts.js; packages/shall-workforce/src/index.js + catalogue.js; packages/shall-product/src/autoTeam.js; apps/local-runtime/src/v7RoutingTeamRuntime.js + autoTeamExplain.js; app.js agent/workforce/team routes; migrations 0001/0009/0056/0058.

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `packages/shall-agents/src/index.js` | 8-18, 22-44, 49-69, 85-102 | AgentOrg: 9 roles, define/list/assign/unassign/team/bootstrapStandardOrg; no update/version/evaluate/delete methods. |
| `apps/local-runtime/src/app.js` | 10644-10646 | Only agent API surface: GET /api/v1/agents and POST /api/v1/agents/bootstrap. No CRUD, versioning, evaluation or activation route. |
| `packages/shall-agents/src/agentStudioContracts.js` | 1-20, 108-129, 154-158 | Header: pure design-only contract layer, deliberately NOT wired into app.js/routes/dispatch/scheduler/UI; 16 portable entity kinds (agentDefinition...usageEvent) + host-only config. |
| `packages/shall-agents/src/agentStudioContracts.js` | 619-816, 964-1004, 1044-1115, 1646-1810, 1883-1914, 2141-2267 | Agent definition/version (immutable revision + schema compatibility), tool binding (kind mcp/http/sdk/builtin/adapter), workflow graph, evaluation, approval decide/consume/revoke/expire, deployment manifest, validateRunGraph; pure validators. |
| `packages/shall-workforce/src/index.js` | 1-3, 97-99, 115-135, 144-167 | WorkforceService: versioned agent_roles (snapshot per version), update increments version, clone, archive, restore version; roles have permissions/quality/escalation/concurrency. |
| `packages/shall-workforce/src/catalogue.js` | 5, 140-187 | DEFAULT_DEPARTMENTS/ROLES/DEFAULT_TEAM_TEMPLATES, routing prefs, workload targets, seeds. |
| `packages/shall-product/src/autoTeam.js` | 32-38, 71-139, 181-212, 406-589, 590-839 | AutoTeam schemas, roles, role capabilities, templates (manual/automatic), envelope (allowedTools/write scope), validateDependencyGraph/topologicalLevels/validatePlan/buildTeamPlan/edit/assign/activate. |
| `packages/shall-product/src/autoTeam.js` | 13-24 | Header scope: planning templates only; does not execute agents, spend money, grant runtime permissions or tool authority. |
| `apps/local-runtime/src/v7RoutingTeamRuntime.js` | 1-25, 427-460, 968-1210 | V7 routing/team runtime: plans persisted under workforce_settings KV (no migration), workspace-scoped validation, agents list, ownership, handoffs, reviews; routes in app.js 9916-9977. |
| `apps/local-runtime/src/app.js` | 9916-9977, 10204-10262 | Real routes for v7 routing/team plans and workforce roles/matrix/targets; these are the wired agent/workforce surfaces. |
| `apps/local-runtime/src/autoTeamExplain.js` | 3, 40 | GET-only read-only Auto Team explanation route. |
| `packages/shall-store/migrations/0001_init.sql` | 147-161 | agent_definitions + agent_assignments (agent org). |
| `packages/shall-store/migrations/0009_workforce.sql` | 15-103 | agent_roles, agent_role_versions, routing/matrix/targets tables; actor_role_id references in agent_events. |
| `apps/local-runtime/src/v3-client.js` | 27476-27538 | V7 routing/team UI uses sample agent/task fixtures (agent-researcher) - not an Agent Factory UI; no Agent Studio UI found. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| AgentOrg definitions/assignments (bootstrap/list only) | 3 - Implemented but not fully integrated | agents/index.js; app.js only GET /agents + POST bootstrap; no CRUD. |
| Workforce role templates, permissions, versioning + routing matrix | 2 - Implemented + tested but not operationally verified | workforce/index.js, catalogue.js; routes 10204+; workforce tests pass. |
| Auto Team planning: templates/DAG/allowed tools/activation | 2 - Implemented + tested but not operationally verified | autoTeam.js; routes 9949-9977; 73-test batch pass. |
| Agent Studio contracts (16 portable versioned entities) | 3 - Implemented but not fully integrated | agentStudioContracts.js pure/unwired; 28 tests pass. |
| Agent evaluation harness | 9 - Missing entirely | Evaluation contract schema exists; no runner/route found. |
| Agent activation/version lifecycle API + UI | 9 - Missing entirely | No deployment manifest route, no Agent Studio UI. |
| Agent templates/marketplace install | 9 - Missing entirely | Only marketplace asset categories; no agent listing/install. |

#### Integration points and dependencies

- **Integration:** Workforce routes (/api/v1/workforce*)
- **Integration:** V7 routing/team routes (/api/v1/v7/routing*, /api/v1/v7/team*)
- **Integration:** Auto Team explain GET
- **Integration:** AgentOrg bootstrap/list
- **Integration:** Agent Studio contracts (pure, no integration)
- **Integration:** marketplace asset categories (ai_skill etc.) but no install/activation path
- **Dependency:** Agent Studio G0 contracts + G1 gate
- **Dependency:** Workforce roles/versions and AutoTeam plan DAG
- **Dependency:** principalAuthorization / policy decisions / approvals
- **Dependency:** prompt queue worker + provider/model routing (shall-execute, shall-router)
- **Dependency:** marketplace registry for distribution
- **Dependency:** shall-knowledge for knowledge sources

#### Measured tests (this audit, from this worktree)

- **Result:** 73 tests / 73 pass / 0 fail / 0 skipped.
- **Files:** `packages/shall-agents/test/agents.test.js`, `packages/shall-agents/test/agentStudioContracts.test.js`, `packages/shall-workforce/test/workforce.test.js`, `packages/shall-product/test/autoTeam.test.js`, `apps/local-runtime/test/v7-routing-team-wiring.test.js`, `apps/local-runtime/test/v10-b3-autoteam-explain.test.js`.
- **Notes:** All 73 tests passed this audit (includes 28 Agent Studio contract tests). Agent Studio contract tests are pure; no evaluation runner/agent lifecycle integration test exists.
- **Key test names:**
  - `Agent Studio: 16 portable contracts validate agentDefinition/version, toolBinding, workflow graph, evaluation, approval, deploymentManifest, run graph (28 tests)`
  - `Auto Team: dependency graph validation rejects unknown/self/duplicate/cyclic deps; topological levels; plan validation; tool envelope and write scope`
  - `Workforce: versioned roles, clone, archive, restore version; templates apply idempotently; routing matrix/workload targets`
  - `V7 team wiring: routes & workspace scoping`

#### Runtime evidence

- Agent Studio contracts have zero non-test imports (grep): not integrated by design (header lines 7-9).
- AgentOrg is wired only for bootstrapStandardOrg and list; no agent definition write path exists in app.js.
- Workforce + V7 team runtime routes are wired and covered by 73 passing tests; v7RoutingTeam persists plans in workforce_settings JSON (line 9).
- No Agent Factory/Agent Studio UI exists in v3-client (grep: only V7 routing team UI and static sample agent).
- No evaluation execution: no evaluation runner route or worker found; Agent Studio evaluation is a schema only.

#### Security implications

- Agent Studio contracts enforce portable secret references (secret://config://hostconfig://), reject inline credentials/credential-like keys/absolute paths, immutable published revisions, approval binding and run-graph ownership constraints (tests). Reuse at write boundaries.
- AutoTeam validates allowedTools envelope and requires writeFiles scope for write tools; but the header says it does not grant runtime permissions/tool authority - enforcement still relies on existing permission/spend gates.
- Four agent identity stores can drift permissions: e.g. an agent_roles permissions_json role vs AutoTeam plan allowedTools vs AgentOrg scopes/budgets vs Agent Studio toolBinding policyDecision. A canonical identity is required before granting agent authority.
- No evaluation gate/activation means nothing stops an unvalidated agent config from being used by name in plans; but plans do not execute directly.
- Workforce roles are org-scoped and owner-only mutations; V7 team routes workspace-scoped with auth; agent_definitions tied to legacy org id via bootstrap owner only.

#### Known defects

- Four overlapping agent representations with no shared id or migration: agent_definitions, agent_roles, AutoTeam plan agents, Agent Studio agentDefinition/agentVersion.
- AgentOrg CRUD/define/assign are not exposed by HTTP (only GET list + bootstrap POST); orgId() uses bootstrap owner's org_members row.
- Agent Studio contracts are pure and unwired; evaluation/deployment/activation are schemas only.
- No evaluation runner: no synthetic test execution, no pass threshold, no regression comparison.
- No immutable agent version/rollback API for AgentOrg; only Workforce roles have versions.
- No agent marketplace listing/install/activation path (marketplace categories only).
- Tool bindings are declarative strings; no enforcement mapping to plugin/permission decisions at run time.

#### Missing functionality

- Canonical agent definition model with versioning/immutable revisions
- Agent template gallery and per-workspace instantiation
- Agent CRUD/publish/activate/deprecate API + UI
- Tool binding ingestion from plugin/MCP tool schemas with permission manifests
- Evaluation harness (fixtures, runs, assertions, pass thresholds, regression history)
- Activation gate tying evaluation + approval to deployment manifest
- Agent marketplace listing/install/version compat/activation
- Knowledge-source binding and scope inheritance
- Budget/quota and per-agent observability

#### Duplication risks

- HIGH: agent_definitions vs agent_roles vs AutoTeam plan agents vs agentStudioContracts agentDefinition. Any new Agent Factory must pick one canonical contract (suggest Agent Studio) and adapt the others, never add a fifth.
- AutoTeam's validateDependencyGraph overlaps Agent Studio validateWorkflowGraph; unify DAG validation.
- Workforce 'roles' (org roles, versioned) are often confused with identity ROLES/Permissions in shall-identity and principalAuthorization; keep separate and document.
- Marketplace ai_skill/agent categories are not agent registry; do not count them as factory output.

#### Bottlenecks

- Agent Studio G1 gate not passed; founder crosswalk holds Agent Studio UI/runtime/workflows/evaluation/deployment until G1.
- Everything in the app is one Node process/SQLite; evaluation runs would need provider budget and queue leases.
- app.js is at its line-budget gate, so new agent routes must be extracted into modules.
- No single id means handoffs/ownership/reviews and agent roles can fragment across surfaces.

#### Remediation

- 1. ADR/decision: declare Agent Studio portable contracts (agentDefinition, agentVersion, toolBinding, policyDecision, evaluation, deploymentManifest, run/attempt) as the canonical agent model; map AgentOrg/Workforce/AutoTeam to it through adapters (do not drop existing data).
- 2. Add a canonical `agentFactory` module (new file/routes, not app.js inline): createDraft, addVersion(immutable digest), validate, evaluate, publish/activate, deprecate, list/get; enforce workspace/org scope via principalAuthz.
- 3. Wire evaluation MVP: synthetic fixture transcripts/tool calls -> assertions -> evaluation record; no live provider call required initially; threshold recorded in deploymentManifest.
- 4. Map toolBinding to policy decision + permission manifests (reuse approvals/principalAuthorization; plugin tool schemas where available).
- 5. Add marketplace integration only after activation exists (install=instantiate version into workspace; compatibility via checkSchemaCompatibility/migrateDocument).
- 6. Tests: migration of existing agent rows to canonical ids, immutable revision conflict, evaluation pass/fail gating, permission negative tests, authz cross-workspace.

#### Acceptance criteria

- [ ] Exactly one canonical agent identity/version model exists; legacy AgentOrg/Workforce/AutoTeam rows are mapped or clearly deprecated with no duplicate writes.
- [ ] An agent version is immutable and content-digested; rollback to a previous version is possible and audited.
- [ ] Evaluation records pass/fail per criterion and activation is refused when the threshold is unmet or an approval is missing.
- [ ] Tool bindings are mapped to declared permissions; no tool is usable outside its binding/policy decision.
- [ ] No inline secrets/absolute paths accepted; contract validator rejects them (existing tests reused).
- [ ] Authz: only workspace writers can create/publish; readers can browse; cross-tenant 404.

#### Required validation

- Contract tests (reuse agentStudioContracts.test.js) plus lifecycle integration tests with temp SQLite
- Evaluation fixture/run tests incl. failing threshold
- Authz cross-workspace tests
- Migration/round-trip compatibility tests
- Negative security tests: inline secret, absolute path, unscoped tool, unapproved activation

#### External blockers

- Agent Studio G1 gate has not passed (founder crosswalk holds full UI/runtime).
- Provider budget is needed for live evaluation; start fixture-only.

---

### 21. Universal Connector Hub

> **State 4 - Partially implemented.** Strong v6.5 plugin/connector slice: 40-entry catalog (33 cloud/SaaS HTTP adapters incl. AWS SigV4 + 7 local read-only adapters), manifest registry with versions/rollback/permission ack, OAuth PKCE connection lifecycle with state/nonce/verified identity, macOS Keychain vault, connection metadata store, health probes, local allowlist policy and reviewed tool schemas. Missing: MCP runtime (none despite PLUGIN_TYPES including 'mcp'), generic REST/GraphQL connector definition, inbound webhooks, manifest signature/integrity, non-macOS persistent vault, third-party code execution (registry only by design).

**Purpose.** One connector subsystem for MCP servers, plugins, REST/GraphQL APIs, webhooks and OAuth: catalog, tool schemas, connection lifecycle/health, credential isolation, permission scopes and safe invocation.

| Field | Value |
|---|---|
| Priority | **P0** |
| Complexity | **L** |
| Effort (estimate) | 4-8 engineer-weeks (MCP + generic connector subset 4-6 weeks) |
| Owner | Unassigned - No CODEOWNERS; repo also has plugin health/connection UI modules in runtime. |
| Owner area (proposed) | Integrations / Connector Platform (proposed) |
| Target milestone / wave | Wave E-1 (MCP + vault parity + integrity) - proposed |
| Measured tests (this audit) | 116 tests / 115 pass / 0 fail / 1 skipped |

**Module(s).** packages/shall-plugins/src/{index.js,catalog.js,connection-lifecycle.js,connection-store.js,secure-store-contract.js,adapters.js,adapter-contract.js,local-adapters.js,saas-adapters.js,saas-providers.js}; apps/local-runtime/src/app.js plugin routes; apps/local-runtime/src/pluginDiscover.js, pluginHealth* wiring; scripts/macos-keychain-vault.mjs.

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `packages/shall-plugins/src/index.js` | 6-25, 88-110, 112-131, 133-150, 152-178 | PLUGIN_TYPES includes 'mcp' (enum only); PLUGIN_PERMISSIONS capability strings; install/update/rollback/enable/disable/suspend/remove/configure; install is local manifest registration (no code execution), enable requires explicit permission acknowledgement; permissions change disables plugin. |
| `packages/shall-plugins/src/catalog.js` | 23-24, 847-862, 925-926 | CATALOG_VERSION 6.5.0 / asOf 2026-12-21; 40 CATALOG_ENTRIES measured via Node import: 6 cloud, 5 source-control-ci, 5 delivery-infrastructure, 5 planning-design, 5 collaboration, 5 knowledge-storage, 4 observability, 5 local-tools; auth methods measured: cli-profile 5, token 27, oauth 22, app 2, none 6 (an entry can offer several); playwright entry at 847-862. |
| `packages/shall-plugins/src/adapters.js` | 1-30, 68 | createCatalogAdapters: one validated adapter per 40 entries = 33 cloud/SaaS (32 declarative HTTP specs + AWS SigV4) + 7 local (git, playwright, sqlite, docker, kubernetes, blender, ollama). |
| `packages/shall-plugins/src/connection-lifecycle.js` | 1-28, 32-68, 506-553, 811, 2111 | OAuth PKCE S256 + state + nonce attempt bound to provider/user/workspace/window; single-use, expiry, identity+scopes verification before Connected; Connected/Connected Limited; multiple accounts + default per scope; refresh dedupe; disconnect deletes credential; redacted audit; provider flows. |
| `packages/shall-plugins/src/connection-store.js` | 34-38, 78-131, 194-262 | 0600 JSON safe-metadata store (hash-only attempt index; never secrets), versioned format, sanitize/hydrate. |
| `packages/shall-plugins/src/secure-store-contract.js` | 1-17, 24-29, 134-148 | Injected credential vault contract (get/set/delete by opaque connection id); memory reference implementation for tests; ships no persistent store itself. |
| `packages/shall-plugins/src/adapter-contract.js` | whole file | defineAdapter/ok/fail/ERROR_CODES/redactSecrets/validateAdapterContract; unified adapter contract and error model. |
| `packages/shall-plugins/src/local-adapters.js` | 1-20, 61-89, 984-1176 | Read-only local adapters; assertApprovedPath lexical+realpath checks; localToolEnv sanitization; playwright allowed-origin probe; missing-tool errors with remedy. |
| `packages/shall-plugins/src/saas-adapters.js` | 1-20, 490, 545 | Credential-gated read-only SaaS adapters (token/auth profile); GraphQL/rest specs for specific providers; no writes. |
| `packages/shall-plugins/src/saas-providers.js` | 1-40 | Declarative per-provider HTTP request builders (32) including GraphQL queries for Linear/GitHub etc.; provider-specific code, not a generic OpenAPI connector. |
| `apps/local-runtime/src/app.js` | 11788-11967 | GET /api/v1/plugins/catalog; GET /api/v1/plugins/adapters/status (enabled-only tool discovery); POST /api/v1/plugins/:id/action - only local read-only adapter IDs allowed; enabled+manifest tool declaration+permission checks; approved roots/origins/contexts from server env only. |
| `apps/local-runtime/src/app.js` | 12038-12135, 12734-12961 | Connection lifecycle comment/contract; vault selection (macOS Keychain default; other platforms memory reference); metadata file persistence; GET connections/status, POST :provider/begin, GET callback, POST disconnect/default; w58 workspace auth; binding cookie admission. |
| `apps/local-runtime/src/app.js` | 13111-13193 | GET /api/v1/plugins, POST /install, PATCH config, enable/disable/suspend/update/rollback/events/remove routes. |
| `packages/shall-store/migrations/0015_plugin_artifacts.sql` | whole file | plugins, plugin_versions, plugin_events schema. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| Plugin manifest registry (install/update/rollback/permission ack) | 2 - Implemented + tested but not operationally verified | index.js; routes 13111+; package tests pass. |
| Connector catalog (40 entries, 8 groups) + adapters + health | 2 - Implemented + tested but not operationally verified | catalog.js measured 40; adapters.js 33 SaaS + 7 local; health tests pass. |
| OAuth PKCE connection lifecycle + metadata store + redacted audit | 2 - Implemented + tested but not operationally verified | connection-lifecycle.js; routes + lifecycle tests pass; one Keychain test skipped policy. |
| Credential vault (macOS Keychain default; non-macOS memory fallback) | 4 - Partially implemented | app.js 12102-12128: darwin keychain, else memory-only. |
| Reviewed adapter tool declarations + local policy adapters | 2 - Implemented + tested but not operationally verified | adapter-contract.js; local-adapters allowlist policy; tests pass. |
| MCP client/runtime/tool schema | 9 - Missing entirely | Only PLUGIN_TYPES enum 'mcp'; no transport/client; agentStudio toolBinding kind is contract-only. |
| Generic REST/GraphQL connector builder | 9 - Missing entirely | Provider-specific SaaS specs only. |
| Inbound webhook connectors | 9 - Missing entirely | No inbound webhook route/provider. |

#### Integration points and dependencies

- **Integration:** v3-client Plugins view + Settings connections
- **Integration:** plugin health adapters/routes
- **Integration:** plugin Discover / Tools picker
- **Integration:** adapter registry invocation in app.js plugins/:id/action
- **Integration:** OAuth callback route (GET) with binding cookie
- **Integration:** plugin_events audit table
- **Integration:** marketplace plugin_integration category (no install pipeline yet)
- **Dependency:** macOS Keychain via scripts/macos-keychain-vault.mjs (default); memory reference store elsewhere
- **Dependency:** Node fetch + provider specs; provider OAuth app configuration (SHALL_PLUGIN_CONNECTION_FLOWS and env redirect URIs)
- **Dependency:** plugin catalog + manifest registry schema (0015 migration)
- **Dependency:** auth session/workspace authz and v7 sink gate
- **Dependency:** process.env allowlists: SHALL_PLUGIN_APPROVED_ROOTS, SHALL_PLUGIN_APPROVED_ORIGINS, SHALL_PLUGIN_APPROVED_CONTEXTS
- **Dependency:** playwright-core 1.66.1 (optional Chromium for playwright adapter)

#### Measured tests (this audit, from this worktree)

- **Result:** 116 tests / 115 pass / 0 fail / 1 skipped.
- **Files:** `packages/shall-plugins/test/plugins.test.js`, `packages/shall-plugins/test/v65-catalog.test.js`, `packages/shall-plugins/test/v65-connection-lifecycle.test.js`, `packages/shall-plugins/test/v65-contract.test.js`, `packages/shall-plugins/test/v65-local-adapters.test.js`, `packages/shall-plugins/test/v65-saas-adapters.test.js`, `apps/local-runtime/test/v65-plugin-connection-api.test.js`, `apps/local-runtime/test/v7-p106-plugin-health.test.js`, `apps/local-runtime/test/v7-p106-plugin-health-route.test.js`, `apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js`, `apps/local-runtime/test/v7-p106-plugin-oauth-error-redaction.test.js`.
- **Notes:** 115 pass / 1 skipped / 0 fail. The skipped test is the macOS temp-Keychain integration test at apps/local-runtime/test/v65-plugin-connection-api.test.js:1300 (Keychain is excluded by the local-only/Keychain STOP rule for this audit).
- **Key test names:**
  - `connection lifecycle PKCE/state/nonce/replay/identity verification`
  - `plugin health checks: credential-gated probes run real request builders (fixtures)`
  - `plugin catalog counts/auth coverage/health snapshot`
  - `plugin OAuth error redaction`
  - `local adapters approved path/origin policy and missing-tool remedies`

#### Runtime evidence

- Catalog counts measured by importing packages/shall-plugins/src/catalog.js in Node (40 entries; groups/auth mix above) - not taken from comments.
- Plugin routes are wired (app.js 11788+, 12038+, 13111+); connection lifecycle is configured at boot (app.js 12337).
- Vault selection: macOS -> createMacosKeychainVault; other platforms -> createCredentialVault({store: createMemoryCredentialStore()}) i.e. credentials are not persisted (app.js:12102-12128).
- No MCP client/transport/handshake code exists: repo grep for mcp finds only PLUGIN_TYPES enum, Agent Studio contract enums and unrelated words.
- Connection metadata persists in 0600 JSON; credential bundles go to vault; no route returns tokens (comments + code).

#### Security implications

- Positive: OAuth uses PKCE S256, state, nonce, single-use attempt, verified identity+scopes before Connected; connection metadata store excludes secrets; tokens never in routes; redacted audit; local adapter policy uses approved roots/origins with realpath containment; only read-only local adapter actions invokable via the single action route; permission acknowledgement required before enable.
- macOS Keychain is default; on Windows/Linux the vault falls back to process memory -> OAuth credentials are lost on restart (connection appears broken) - a functional/security gap, not caught by tests.
- Plugin manifest install accepts a caller-supplied manifest with no signature or content hash verification; update/rollback trust the caller and local DB. There is no integrity check tying manifest/version to an artifact. The registry stores declared permissions/tools but does not run third-party code.
- There is no MCP transport, so no MCP server allowlist/tool-schema validation/invocation sandbox exists. Adding MCP must not permit arbitrary stdio commands or remote servers without owner consent and egress policy.
- Connection callback relies on SameSite=Lax binding cookie + session re-check + state index (documented in app.js); ensure the new connector types reuse this lifecycle rather than duplicating token handling.
- `PLUGIN_TYPES` includes 'mcp' although no MCP support exists - catalog/UI must not imply it.

#### Known defects

- No MCP runtime despite 'mcp' being a declared plugin type: no client, server config, tool discovery schema ingest, permission mapping or invocation.
- No generic REST/GraphQL connector: only 40 hard-coded adapters (33 SaaS specs + 7 local); adding a connector requires code changes.
- Non-macOS credential vault is memory-only (app.js:12102-12128) -> connections don't survive restart; no Windows Credential Manager/libsecret implementation found.
- No manifest signature/integrity verification on install/update/rollback; no artifact download/execution pipeline (registry only).
- No inbound webhook connectors; no polling/webhook subscription lifecycle for connectors.
- One catalog entry per action; service action endpoint allows only read-only local adapters; SaaS adapter invocation path is not through /plugins/:id/action (credential-gated via lifecycle, but where called?); connector tool invocation coverage is narrow.

#### Missing functionality

- MCP client runtime (stdio/Streamable HTTP/SSE), server allowlist, transport sandboxing, tool schema discovery and invocation
- Generic REST/GraphQL connector definition (OpenAPI import?) and custom connector creation
- Inbound webhook event connectors and subscription management
- Connector tool schema catalog for agents (beyond manifest.tools names)
- Manifest signature/content-integrity and trusted publisher verification
- Persistent OS keychain backends for Windows/Linux
- Token refresh for all providers + rotation/expiry UI (partly present)
- Connector marketplace/install from Capability 22
- Connector-level egress quota/rate-limit dashboards
- Third-party connector code execution sandbox (explicitly refused today by design)

#### Duplication risks

- 'Connector' concepts: plugin catalog (40), plugin/connection lifecycle, provider OAuth flows, `agent-integrations` CLI agent providers (app.js 10686+), LLM providers (shall-providers), and DSH native MCP (outside Vanthor). A new MCP layer must plug into the plugin/connection lifecycle rather than add another auth/token store.
- Local adapter invocation has its own permission check (app.js 11989-12003) that duplicates plugin permission declarations; a unified policy decision is safer.
- Marketplace plugin_integration category and plugin catalog overlap: unify when marketplace install exists.

#### Bottlenecks

- Only 7 local adapters can be invoked through the HTTP action route; SaaS adapters depend on connected credentials and provider-specific request specs.
- Provider OAuth flow setup is manual env config; provider availability varies.
- Connection lifecycle is a large single module (2111 lines) plus a huge app.js route block; adding transports must be modular.
- No MCP means any agent-ecosystem integrations need bespoke adapter code.

#### Remediation

- 1. Decide product scope for MCP vs Claude-style connectors: implement an MCP client only with owner-configured allowlisted servers (stdio commands explicitly approved/hashed, or remote HTTP with host allowlist), capability discovery, JSON-schema tool registry and permission mapping. Reuse connection lifecycle + vault; never expose arbitrary command input.
- 2. Make connector credentials persistent on all platforms (Windows Credential Manager / libsecret or encrypted file store with OS key protection); test platform branches with fakes; keep memory store only for tests.
- 3. Add manifest integrity: signed content digest pinned per version; verify on install/update/rollback, surface verification state in UI; treat unsigned as unverified.
- 4. Add a generic REST/GraphQL connector spec (declarative, allowlisted hosts, no arbitrary JS) validated by a common connector schema shared with MCP tool bindings.
- 5. Add connector tool schema registry consumed by Agent Studio toolBindings; unify permission checks to one policy function.
- 6. Tests: MCP schema/permission negatives, signature mismatch, vault persistence on temp keychain (excluded in this audit), health/allowlist tests.

#### Acceptance criteria

- [ ] An owner can configure an allowlisted MCP server, discover typed tools, grant permissions and invoke a read-only tool with audit; unallowlisted servers/commands refused.
- [ ] No connector token is ever stored outside the injected vault; non-macOS uses a persistent OS-protected store.
- [ ] Install/update/rollback verifies manifest content digest/signature and records verification state; tampered manifest refused.
- [ ] A generic declarative REST/GraphQL connector can be defined, validated and invoked without code changes, with host allowlist and rate limits.
- [ ] A unified connector tool schema is available to Agent Studio; permission negatives pass.

#### Required validation

- MCP protocol fixture tests (stdio/HTTP, tool schema, malformed responses)
- Permission/allowlist negative tests; no arbitrary command
- Vault platform-branch tests with temp stores/Keychain (when allowed)
- Manifest tamper/signature tests
- Generic connector validation and SSRF/allowlist tests
- Health/error redaction tests

#### External blockers

- Real OAuth providers require owner consent/credentials and network - not used here.
- Windows/Linux native credential stores unavailable on this macOS host; tests must use fakes.
- MCP server packages/versions and egress policy need explicit approval.

---

### 22. Vanthor Marketplace

> **State 4 - Partially implemented.** Phase 1 asset registry (13 categories, metadata, visibility strings, search LIKE, duplicate detection by provider+source_ref, favorites, collections) + 6 provider DESCRIPTORS (no provider I/O) + HTTP routes + Marketplace 4th experience, all behind SHALL_MARKETPLACE=1 (off by default). No install/download/preview/version migration/compatibility/integrity verification/security review/permission enforcement/workspace assignment. Visibility is not enforced on by-id reads and list trusts client-supplied scope.

**Purpose.** Discover, search, preview, install, version, verify, permission and assign reusable assets/connectors/agents/workflows into workspaces, with a local private catalog and security review.

| Field | Value |
|---|---|
| Priority | **P1** |
| Complexity | **L** |
| Effort (estimate) | 4-6 engineer-weeks (authz fix 2-3 days; install/integrity/compat MVP 3-4 weeks) |
| Owner | Unassigned - Phase 1 owner recorded as DeepSeek in workstream docs; no CODEOWNERS. |
| Owner area (proposed) | Marketplace / Ecosystem (proposed) |
| Target milestone / wave | Wave E-1 (authz + validation honesty) then Wave E-2 (install/integrity) - proposed |
| Measured tests (this audit) | 15 tests / 15 pass / 0 fail / 0 skipped |

**Module(s).** packages/shall-marketplace/src/{index.js,providers.js,fixture-adapter.js}; apps/local-runtime/src/marketplaceRoutes.js; app.js (flag-gated registration); migrations 0070/0071; apps/local-runtime/src/modelMarketplace.js (separate curated Ollama model marketplace - not asset marketplace).

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `packages/shall-marketplace/src/index.js` | 1-23, 34-81, 83-106, 107-145 | Registry-only header (no provider calls, downloads or code execution); 13 ASSET_CATEGORIES; 5 VISIBILITY_SCOPES; candidate/validated/published/deprecated; register with metadata + sha256 content_hash + duplicate (source_provider/source_ref) idempotence; get; list with optional viewer filter; setStatus; favorites/collections/stats. |
| `packages/shall-marketplace/src/index.js` | 89-105 | list(): viewer filter is applied only if a viewer object is passed; query is LIKE over name/description/tags with LIMIT up to 500; no visibility enforcement when viewer omitted. |
| `packages/shall-marketplace/src/index.js` | 137-145 | setStatus accepts any valid status without checks; 'validated'/'published' are just labels. |
| `packages/shall-marketplace/src/providers.js` | 1-53 | Phase 2 provider layer: 6 provider descriptors (21st, ui8, horizonx, uberdesigner, spline, forge-ui8), structural adapter check list/get/preview/fetch; ProviderRegistry empty by default (no adapters registered); no network calls. |
| `packages/shall-marketplace/src/fixture-adapter.js` | 1-12 | Fixture adapter sample only. |
| `apps/local-runtime/src/marketplaceRoutes.js` | 1-72 | Thin HTTP routes behind flag: stats, providers (descriptors), assets list/get/register/status, favorites, collections. Viewer taken from query.scope/scopeId (client-controlled); GET /assets/:id returns registry.get without scope check; POST register owner = body.owner ?? actorFor(c). |
| `apps/local-runtime/src/app.js` | 11546-11547 | Routes registered only when process.env.SHALL_MARKETPLACE === '1' (flag off by default). |
| `packages/shall-store/migrations/0070_v8_marketplace_assets.sql` | whole file | marketplace_assets table with version, visibility scope CHECK, status CHECK, validation/accessibility/performance status, license, content_hash, metadata; unique source index. |
| `packages/shall-store/migrations/0071_v8_marketplace_favorites_collections.sql` | whole file | favorites, collections, collection_items tables. |
| `apps/local-runtime/src/v3-client.js` | 4092, 4051, 31805 | Marketplace view: search/filter/register, detail, Validate button sets status 'validated' via POST /status, favorites/collections. Flag off => UI unreachable in default launch. |
| `apps/local-runtime/src/modelMarketplace.js` | 1-24, 255, 60 | Separate curated offline Ollama model install marketplace (allowlisted models, spawn ollama pull, in-memory jobs); unrelated to asset marketplace and a naming-collision risk. |
| `docs/implementation/workstreams/v8-shall-marketplace-phase1-status-2026-12-25.md` | whole doc | Existing record: Phase 1 merged, provider calls none, not deployed; 'Not done yet' lists Phase 2-4. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| Asset registry (13 categories, metadata, duplicate detection, stats) | 2 - Implemented + tested but not operationally verified | shall-marketplace index.js; 15 tests pass; flag-gated routes. |
| Search/filter + favorites/collections | 2 - Implemented + tested but not operationally verified | registry list/favorites/collections; route tests pass; literal LIKE search; viewer optional. |
| Visibility scopes + workspace permission enforcement | 4 - Partially implemented | schema visibility_scope/scope_id exists; reads not enforced by-id/list-without-viewer; route trusts query. |
| Provider descriptors (6) + adapter interface | 4 - Partially implemented | providers.js descriptors + shape check; ProviderRegistry empty; no provider I/O. |
| Preview engine | 9 - Missing entirely | No preview endpoint/module; details are metadata text only. |
| Install/version/compat/integrity/security review | 9 - Missing entirely | No install route, no package store, content_hash never verified; Validate is a status label. |
| Local private catalog | 4 - Partially implemented | private scope + local SQLite registry exist; no real read enforcement/encryption. |

#### Integration points and dependencies

- **Integration:** Flag-gated /api/v1/marketplace/* routes
- **Integration:** v3-client Marketplace experience (4th mode + sidebar)
- **Integration:** marketplace categories include workflow, plugin_integration, ai_skill - all future integration points
- **Integration:** goalActorFor auth-derived actor
- **Integration:** modelMarketplace (separate Ollama feature) - naming overlap only
- **Dependency:** SQLite store (migrations 0070/0071)
- **Dependency:** SHALL_MARKETPLACE=1 feature flag
- **Dependency:** goalActorFor(authContext principal) for owner/collection identity
- **Dependency:** Doc-level provider descriptors and the external DSH MCP sessions (outside Vanthor) for any future provider calls
- **Dependency:** shall-plugins registry for plugin_integration install path (not wired)

#### Measured tests (this audit, from this worktree)

- **Result:** 15 tests / 15 pass / 0 fail / 0 skipped.
- **Files:** `packages/shall-marketplace/test/marketplace.test.js`, `packages/shall-marketplace/test/providers.test.js`, `apps/local-runtime/test/marketplace-routes.test.js`.
- **Notes:** 15 pass / 0 fail for asset marketplace tests measured this audit. A separate 28-test batch also included v65-models-marketplace.test.js (13 tests, separate Ollama marketplace) - not counted here.
- **Key test names:**
  - `registry register/list visibility/duplicate/status/favorites/collections`
  - `stats returns real counts only`
  - `six providers are registered read-only; adapter shape is enforced and registry is explicit; fixture adapter satisfies the contract`

#### Runtime evidence

- Routes are wired only when SHALL_MARKETPLACE=1; default startup does not register them (app.js:11546).
- Provider registry has zero default adapters (providers.js docs) - /api/v1/marketplace/providers returns descriptors only, not live provider catalogs.
- No install/download/preview endpoint or version migration code exists: repo grep found none; the route file is 72 lines of registry CRUD only.
- No marketplace browser E2E was run in this audit; existing Phase 1 docs say UI exists but not deployed.
- Node import of shall-marketplace confirmed categories/scopes/registry behaviour covered by 15 passing tests.

#### Security implications

- Visibility is not an authorization boundary: GET /api/v1/marketplace/assets/:id returns any asset regardless of scope; GET list without viewer returns all rows; viewer is taken from query (scope/scopeId) not from authenticated principal, so a caller can request/see any scope.
- POST /assets takes owner from body.owner when supplied (spoofing) instead of always actorFor(c).
- Routes are owner-only by generic auth-gate fallthrough when auth is enabled; in legacy no-auth mode loopback callers are unrestricted by design (SHALL_API_TOKEN optional).
- content_hash is computed from name/description/metadata at register, never verified against any downloaded content because there is no content pipeline; it must not be presented as integrity verification.
- Untrusted provider code/metadata requires sandboxed preview, permission manifest and security review - none exist. Do not connect provider adapters until these exist.
- No license/attribution enforcement or validation; fields validationStatus/license are free-form, not verified.

#### Known defects

- Visibility scoping broken at read boundaries (by-id and unfiltered list); viewer taken from client query; owner accepted from body.
- Validation is a status label: UI 'Validate' calls POST /status {status:'validated'} with no checks (v3-client.js:31805, marketplace index.js setStatus).
- No install, download, preview, version migration, compatibility, dependency or integrity verification paths.
- ProviderRegistry has no adapters registered; provider descriptors are static only; external calls require DSH MCP tools outside this runtime.
- Flag SHALL_MARKETPLACE off by default -> implemented pieces unreachable in default installed app; docs say not deployed.
- Private-scope claim is strongest: schema default is private, but reads ignore scope.

#### Missing functionality

- Server-derived viewer + enforced visibility on every read (list, get, collection items, favorites)
- Install/uninstall and workspace assignment with recorded provenance
- Version upgrade/compatibility/dependency resolution and rollback
- Content-addressed package store + signature/hash integrity verification
- Preview engine (sandboxed render/screenshot for UI templates)
- Security review/validation workflow with evidence and approval gate
- Permissions manifest + owner consent on install; per-project/workspace ACL
- Local private catalog with encryption or per-owner separation
- Provider adapters with quota/entitlement-aware retrieval and auth
- Contribution workflow (candidate -> duplicate/classification/compatibility/security/preview/approval/publish)
- Multi-device sync/analytics (later phases)
- Marketplace UI tests and flag/enable path

#### Duplication risks

- modelMarketplace.js (Ollama model install marketplace) vs shall-marketplace (asset registry) share the name 'marketplace' but nothing else: navigation, metrics and docs must label them distinctly.
- marketplace plugin_integration/workflow/ai_skill categories duplicate plugin registry/Workflow Studio/Agent Factory concepts without linkage; define one install/activation handshake.
- providers.js (asset provider descriptors) vs shall-plugins catalog (connector providers) are separate provider registries; avoid a third adapter registry.
- Favorites/collections identity uses goalActorFor; marketplace registry has its own owner field - unify identity/ownership source.

#### Bottlenecks

- No provider adapters/wired MCP session: all discovery is manual registration; provider quota live only in DSH MCP (external).
- Registry queries LIKE + JS hydrate; fine for small catalogs.
- Feature flag and lack of UI tests block adoption.
- Founder decisions still open per workstream doc: default visibility policy, auto-approval threshold, which project may publish to shared scope.

#### Remediation

- 1. Fix authorization first: derive viewer from the authenticated principal + workspace in marketplaceRoutes; pass viewer into registry.get/list/collection reads; deny by 404 for hidden scopes; never trust query scope or body.owner. Add tests for private/project/workspace/shared scopes.
- 2. Make validated/published an effect of a validation workflow with evidence, not a free counter: require checks + reviewer + approval; record validation_status and artifact hash.
- 3. Add a content-addressed package store + manifest signature/hash verification and install/uninstall into workspace with provenance and rollback; reuse plugin registry install gates for plugin_integration and Agent Studio deploymentManifest for agents.
- 4. Add compatibility (schema/version) using checkSchemaCompatibility/migrateDocument patterns; block incompatible installs.
- 5. Add a sandboxed preview (PreviewService/Chrome isolated) only; never execute provider code in the privileged app.
- 6. Add provider adapter registration only through an owner-approved MCP session with quota/entitlement handling; keep local private catalog default (private-workspace).
- 7. Decide the flag/enable path and write UI tests; update help/README with 'registry only' status.

#### Acceptance criteria

- [ ] Every read applies server-derived visibility and returns 404 for hidden assets; tests cover private/project/workspace/shared and spoofed query/owner attempts.
- [ ] Installing an asset records version, content hash/signature verification, permissions consent and workspace assignment; uninstall/rollback work.
- [ ] Published/validated states are produced only by a recorded validation workflow with evidence; no free status POST.
- [ ] Incompatible version/dependency is refused with a clear error; hash tamper is refused.
- [ ] Provider adapters are absent by default and only usable after explicit owner configuration; local private catalog works with no network.
- [ ] UI is reachable in a supported mode and tested with the flag documented.

#### Required validation

- Registry visibility/authz unit tests and app-level route tests (403/404, spoofed scope/owner, no leak in list totals)
- Install/rollback/incompatible/hash-tamper tests with temp SQLite and synthetic package
- Validation-workflow tests incl. approval
- No-network default test; provider mock tests
- Flag-on/off startup test and UI helper tests

#### External blockers

- Provider adapters depend on DSH MCP sessions and provider quotas (external to Vanthor; do not call them in tests).
- Founder decisions open: default visibility policy, auto-approval threshold, which project may publish to shared scope.
- Signing/notarization of packages not available locally; hashing verification can be implemented without keys but trusted publisher signatures need a key decision.

---

### 30. Enterprise Foundation

> **State 4 - Partially implemented.** Real foundations exist: tenants/organizations/memberships schema, Google OIDC account sign-in with sessions/lock/revoke, a per-resource principal authorization service (role/action matrix, workspace lifecycle, resource shares), legacy IdentityService invites (not exposed), audit_events writes and entitlement bookkeeping. Missing: team/org admin API/UI, SSO/SAML, SCIM, enforced seat/quota limits, billing/payments (intentionally deferred, commercial release NO-GO), central audit read/append-only. Founder decisions intentionally defer commercial release; SSO/SCIM are absent with no recorded deferral.

**Purpose.** Organization/team administration, strong tenant isolation, SSO/SCIM identity lifecycle, audit, quotas/entitlements and billing for self-hosted/enterprise deployments while preserving local-first operation.

| Field | Value |
|---|---|
| Priority | **P2** |
| Complexity | **XL** |
| Effort (estimate) | Bookkeeping/audit/role consolidation 1-2 weeks; SSO+SCIM 4-8 weeks; billing 6-12+ weeks (all estimates, founder-gated) |
| Owner | Unassigned - No CODEOWNERS; commercial decisions are founder-owned. |
| Owner area (proposed) | Identity, Authz & Administration (proposed) |
| Target milestone / wave | Deferred / post commercial gate: bookkeeping+audit cleanup in Wave E-2; SSO/SCIM/billing only after founder decision |
| Measured tests (this audit) | 85 tests / 85 pass / 0 fail / 0 skipped |

**Module(s).** packages/shall-identity/src/index.js; packages/shall-product/src/{authIdentity.js,accountMigration.js,accountSecurity.js,principalAuthorization.js,workspaceLifecycle.js,resourceShares.js,commercialReadiness.js,budgetLedger.js}; apps/local-runtime/src/app.js auth/authz routes; migrations 0001/0009/0036/0062/0064/0069.

#### Source evidence (file:line)

| File | Lines | Evidence |
|---|---|---|
| `packages/shall-identity/src/index.js` | 10-28, 40-60, 62-90, 92-118 | Legacy IdentityService: 9 org/project roles + permission map; bootstrapOwner creates default tenant/org/workspace/owner; invite-only createInvite/acceptInvite; session create/resolve/revoke; can(). Runtime uses only bootstrapOwner (app.js:1077); no routes call createInvite/acceptInvite. |
| `apps/local-runtime/src/app.js` | 8, 970, 1077, 1298, 10642 | IdentityService import/instantiation/boostrap; orgId() reads the bootstrap owner's first org_members row; legacy membership fallbacks remain. |
| `packages/shall-product/src/principalAuthorization.js` | 1-40, 64-105, 289 | Account-derived principal model (never trusts caller identity), 10 authz actions, 15 resource types, 8 membership roles -> action map; live reload each call; per-parent authorization; shares; fail-closed cross-tenant 404; legacyBootstrapContext only explicit migration. |
| `packages/shall-product/src/authIdentity.js` | 62-90 | GOOGLE_OIDC provider constant, AUTH_CHANNELS, Google ID-token verification helpers - only Google OIDC sign-in provider exists. |
| `packages/shall-product/src/accountMigration.js` | 1-40, 287-313, 666 | Account migration/dry-run/replay-safe linking of legacy owner to Google account; proof/ticket; no tenant provisioning. |
| `packages/shall-product/src/accountSecurity.js` | 1-40 | Account security lifecycle (lock/revoke/delete/terminal state). |
| `apps/local-runtime/src/app.js` | 3832-4235 | Auth routes: status, google/start+callback, logout, lock, sessions list/revoke, me; auth-gate optional (authRouteGateEnabled) with legacy local behaviour intact. |
| `apps/local-runtime/src/app.js` | 2217, 3615 | Central auth gate: explicit per-resource branches; everything unwired is instance-owner-only (fail closed for other signed-in accounts). |
| `packages/shall-product/src/resourceShares.js` | 34-60, 165 | Explicit least-privilege resource shares + append-only share audit (shall_resource_shares, shall_resource_share_audit); routes app.js 5131-5223. |
| `packages/shall-product/src/workspaceLifecycle.js` | whole file | Workspace archive/restore/delete lifecycle and authorisation state; 85-test batch includes it. |
| `packages/shall-product/src/commercialReadiness.js` | 1-12, 28-55, 78-90 | Edition templates (personal/founder/team/enterprise/self_hosted) + plan assignment + feature entitlement bookkeeping; header explicitly: no payments, invoices or license-key enforcement; overview note says no global endpoint enforcement, helpers for future gating. seatLimit is data only. |
| `packages/shall-product/src/budgetLedger.js` | 1-10, 41, 156, 751 | Pure budget ledger: limits/reservations/usage/billingPermissions/scopeSnapshots - spending controls, not tenant quotas or invoices; no network/billing. |
| `packages/shall-store/migrations/0001_init.sql` | 5-25, 147-161, 230-236 | tenants, organizations, workspaces, org_members, users, invites; agent definitions; audit_events (tenant_id/user_id/device_id/project_id/work_item_id/action/payload_json) - no immutability triggers found on audit_events. |
| `packages/shall-store/migrations/0062_v64_accounts_identity.sql` | whole file | Normalized accounts/identities/sessions/owner proofs/migration claims; 0069 account security; 0064 resource shares; 0036 commercial readiness. |
| `apps/local-runtime/src/app.js` | 16065-16105 | Commercial routes: templates, editions, plan, overview, check, overrides; tenant cost authorization helpers. |
| `docs/implementation/FOUNDER_DECISIONS_2026-12-25.md` | FOUNDER_DECISIONS D-07 | Commercial release NO-GO; production signing/notarization deferred (D-05); local-first development continues. |

#### Component states

| Component | State | Evidence |
|---|---|---|
| Tenants/organizations/memberships schema + bootstrap | 2 - Implemented + tested but not operationally verified | 0001_init.sql; IdentityService.bootstrapOwner; app.js 1077; tests pass. |
| Google OIDC sign-in, sessions, lock/revoke, account security | 2 - Implemented + tested but not operationally verified | authIdentity.js; app.js 3832-4235; accountSecurity/accountMigration tests pass. |
| Principal authorization matrix + resource shares + workspace lifecycle | 2 - Implemented + tested but not operationally verified | principalAuthorization.js; resourceShares; workspaceLifecycle; 85 tests pass; app routes wired. |
| Legacy invite-only registration + IdentityService sessions | 3 - Implemented but not fully integrated | shall-identity createInvite/acceptInvite exist with tests but no runtime route calls them. |
| Audit events | 4 - Partially implemented | audit_events table + many writers; no immutability trigger; no central query/export; some writers omit tenant_id. |
| Quotas / seat entitlements | 4 - Partially implemented | commercialReadiness bookkeeping + budgetLedger spending controls; seatLimit not enforced; no tenant quotas. |
| Billing / payments / invoices / tax | 11 - Intentionally deferred | commercialReadiness.js:1-2,90; FOUNDER_DECISIONS D-07 NO-GO/D-05. |
| Enterprise SSO (SAML/OIDC IdP) | 9 - Missing entirely | Only Google OIDC exists; repo grep for SCIM/SAML/single sign-on is empty. |
| SCIM 2.0 provisioning | 9 - Missing entirely | No SCIM endpoints/models. |
| Org/team administration API + UI | 9 - Missing entirely | No membership management routes/UI; only bootstrap. |

#### Integration points and dependencies

- **Integration:** Auth gate for every non-public API route (app.js:3668-3830)
- **Integration:** principalAuthz used by all new route families
- **Integration:** resource shares API
- **Integration:** commercial/entitlement routes + overview
- **Integration:** audit_events written by many modules
- **Integration:** workspace lifecycle used across scheduler/preview/etc.
- **Dependency:** SQLite canonical store + normalized account tables (migration 0062)
- **Dependency:** Google OIDC client configuration + local callback
- **Dependency:** principalAuthorization + resourceShares + workspaceLifecycle
- **Dependency:** audit_events
- **Dependency:** commercialReadiness/budgetLedger (bookkeeping)
- **Dependency:** SHALL_API_TOKEN optional static fence; auth gate enablement

#### Measured tests (this audit, from this worktree)

- **Result:** 85 tests / 85 pass / 0 fail / 0 skipped.
- **Files:** `packages/shall-identity/test/identity.test.js`, `packages/shall-product/test/authIdentity.test.js`, `packages/shall-product/test/accountMigration.test.js`, `packages/shall-product/test/principalAuthorization.test.js`, `packages/shall-product/test/commercialReadiness.test.js`, `packages/shall-product/test/budgetLedger.test.js`, `packages/shall-product/test/resourceShares.test.js`, `packages/shall-product/test/workspaceLifecycle.test.js`.
- **Notes:** 85 pass / 0 fail measured this audit. Not run here: app-level account/security runtime/UI suites (distinct from these pure tests) and commercial API tests.
- **Key test names:**
  - `principalAuthorization: active membership role/action matrix; cross-tenant 404; no cache: revocation effective on next call`
  - `resource shares creation/revocation/audit`
  - `accountMigration dry-run/link/idempotence`
  - `commercialReadiness entitlement bookkeeping, budgetLedger limits/reservations`

#### Runtime evidence

- Auth/session routes exist (app.js 3832-4235) and the auth gate is wired at 3668-3830; it is optional, so legacy local behaviour remains when auth is unconfigured.
- Only Google OIDC is configured as a sign-in provider (authIdentity GOOGLE_OIDC); no SAML/SCIM/single-sign-on code matched any source path (repo-wide grep).
- Legacy IdentityService createInvite/acceptInvite are not called from app.js (grep shows only bootstrapOwner + orgId + identity session helpers used by auth status).
- Seat limits not enforced outside commercialReadiness (grep seatLimit only commercialReadiness/v3-client).
- Commercial release is explicitly NO-GO / production signing deferred (FOUNDER_DECISIONS D-05, D-07); entitlement endpoints return bookkeeping not payment.
- audit_events has no append-only trigger (grep found no trigger referencing audit_events); no unified audit query route found.

#### Security implications

- Positive: principal is DB-derived, headers cannot self-assert identity; per-call membership reload (revocation immediate); project/workspace authorization enforced through parents; cross-tenant ID guesses return 404; shares have audit; sessions can lock/revoke; hashed invite tokens; auth gate denies non-owner signed-in accounts on unwired routes (fail closed).
- audit_events is append-only only by convention: no trigger prevents UPDATE/DELETE; direct app writes happen across many modules and some (proactiveWebhook.js:25) omit tenant_id/user_id - audit is not a complete enterprise evidence trail.
- Entitlements/seat limits are declarative only: commercial.getPlanFeature exists but is not a global gate; an owner could assign 'enterprise' tiers with no enforcement; no seat counting or quota guard at service boundaries.
- SSO absent: only Google OIDC; SCIM absent: no automated provisioning/deprovisioning - offboarding is manual via account security; this is a genuine enterprise-blocking gap.
- Local-first multi-user: single Node process, SQLite, optional loopback/token fence; remote exposure requires explicit hosts/trusted origins; no tenant-isolated DB or per-tenant encryption.
- Legacy IdentityService role map and principalAuthorization role map are duplicated and can diverge (identity ROLES 9 vs authz 8 roles); new code must use principalAuthorization.

#### Known defects

- No org/team/member management API or UI: only bootstrap creates org/workspace; invites exist only in legacy library.
- No SSO/SAML/OIDC IdP configuration (only Google sign-in), no SCIM provisioning, no domain verification.
- No enforced quotas or seats; entitlement is bookkeeping only (commercialReadiness.js:90); billing/payments/invoices absent by design.
- audit_events lacks immutability enforcement and a central read/export API; some writers omit tenant attribution.
- Two role/permission maps (shall-identity PERMISSIONS vs principalAuthorization AUTHZ_ROLE_ACTIONS) risk divergence; users.role is display data per principalAuthorization.
- Legacy identity invite/session paths are untested dead code from runtime routes (may confuse security review).

#### Missing functionality

- Organization/workspace/member administration API + UI (invite, role change, remove, audit)
- SSO: SAML/OIDC enterprise IdP with workspace-level config and JIT provisioning
- SCIM 2.0 users/groups provisioning and deprovisioning
- Enforced seat/usage quotas and plan gating at service boundaries
- Billing: subscriptions, invoices, payment methods, tax, license keys (deferred)
- Global tenant-scoped audit query/export and WORM/append-only enforcement
- Tenant-level data isolation/export/delete and residency controls
- Policy administration UI, approval workflow for role grants
- Per-tenant resource limits (CPU/RSS/storage) and quotas

#### Duplication risks

- shall-identity PERMISSIONS/ROLES vs principalAuthorization AUTHZ_ROLE_ACTIONS; users.role (display) vs org_members/memberships role; consolidated role map needed.
- Legacy invites/sessions vs account sessions/account migration: two session/identity stacks; ensure only account sessions authorize.
- EDITION_TEMPLATES (commercialReadiness.js) vs seeded commercial_editions in DB: template vs records can drift; one source of truth for plan definitions.
- budgetLedger billingPermissions vs commercialReadiness entitlements vs provider quotas: distinct concepts that may be conflated in UI/API.

#### Bottlenecks

- identity and authorization live in large app.js route blocks plus pure services; route-level coverage gaps default to owner-only.
- Google OIDC requires credentials/network not available in local-only audits; SSO requires enterprise tenant cooperation.
- Single SQLite database for all tenants; no RLS (SQLite): isolation is application-level authorization only.
- No payment provider, no signing infrastructure (D-05) - commercial release blocked.

#### Remediation

- 1. Founder decision first for enterprise scope: which of SSO/SCIM/quotas/billing are committed vs deferred; do not build billing under current NO-GO.
- 2. Close bookkeeping gaps now (P2, low risk): enforce entitlements with one helper at route/service boundaries; count seats against active memberships; fail closed when over limit. Or explicitly label as not enforced in UI/API.
- 3. Make audit enterprise-grade: SQLite trigger preventing audit_events UPDATE/DELETE, ensure every writer sets tenant_id/user_id/project_id, add tenant-scoped paginated read/export route with authorization.
- 4. Wire the invite/member administration path (or delete legacy invites) and expose role management using principalAuthorization role map; consolidate role/permission definitions to one module and have shall-identity import it.
- 5. Only after founder approval: add SAML/OIDC SSO via a vetted IdP library and SCIM 2.0 endpoints; add seat/quota enforcement tests; then billing integration with a chosen provider.
- 6. Tests: seat/quota enforcement, audit immutability/tenant filter, invite/role-change authz (owner/admin/member), SSO/SCIM negative tests when built.

#### Acceptance criteria

- [ ] Single canonical role/permission map is used by identity + principal authorization; tests prove parity.
- [ ] audit_events rows are immutable (SQLite trigger) and every audit writer records tenant_id/user_id; a tenant-scoped read/export API exists and is authorized.
- [ ] Plan/seat entitlements are either enforced at service boundaries with tests or explicitly labelled 'not enforced' in every API/UI response.
- [ ] Member administration (invite/role change/remove) works with audit and authz, or legacy dead paths are removed.
- [ ] SSO/SCIM/billing are only built after explicit founder decision; scoped in separate records.

#### Required validation

- Policy unit tests for role map parity, seat quota enforcement, audit immutability + tenant filter
- Authz integration tests for member admin (owner/admin/member/cross-tenant)
- Negative tests for SSO/SCIM only when those exist
- Migration/regression tests for normalized accounts + legacy bootstrap

#### External blockers

- Founder commercial release NO-GO (D-07) and deferred production signing (D-05): billing/payments and commercial enforcement cannot be built/deployed without founder decision.
- Enterprise IdP tenant credentials/config required for SSO; SCIM requires a customer IdP; no such credentials in scope.
- Payment provider/KYC/tax/legal not available.

---

## 4. Reusable code (do not rebuild)

| Code | Path:lines | Reuse for | Measured in audit |
|---|---|---|---|
| **ScheduleService + ScheduleExecutor + scheduleRetry + scheduleApproval** | `packages/shall-product/src/schedules.js; apps/local-runtime/src/scheduleExecutor.js; scheduleRetry.js; scheduleApproval.js` - schedules.js:50-105,670,1761; scheduleExecutor.js:98,660; scheduleRetry.js:100,241,298,340 | Cap 17 execution, Cap 18 event triggers, Cap 19 scheduled reindex, Cap 20 evaluation/activation gates, Cap 16 per-action approvals | 129 pass across 12 schedule files |
| **OfflineOutbox (durable command delivery)** | `packages/shall-product/src/offlineOutbox.js` - 1-30, 88-101 | Outbound webhook retry/backoff (Cap 18), connector event delivery, workflow step delivery | not run this audit (existing tests offlineOutbox.test.js) |
| **CollabService durable agent events** | `packages/shall-collab/src/index.js` - 5-22, 38-68, 71-110 | Event vocabulary/correlation/causation/dedupe basis for triggers (Cap 18), workflow/agent event timeline | not run this audit |
| **ContextGraphService + ContextQuality + ProjectDependencyGraph** | `packages/shall-product/src/contextGraph.js; contextQuality.js; projectDependencyGraph.js; apps/local-runtime/src/projectGraphAdapter.js` - contextGraph.js:65,140-177,296-340; projectDependencyGraph.js:888,1101,1380 | Cap 15 provenance/claim graph; Cap 17 node graph; knowledge unification | 104 pass across 9 graph files |
| **PreviewService browser control + capturePolicy/captureService consent** | `packages/shall-product/src/previews.js; capturePolicy.js; apps/local-runtime/src/captureService.js` - previews.js:107-167,169,355-391,450-467; capturePolicy.js:628,1475; captureService.js:139 | Cap 16 browser automation baseline, Cap 15 retrieval evidence, Cap 22 sandboxed preview | 28 pass (previews+capturePolicy) + 42 pass runtime preview/capture batch |
| **Agent Studio contracts (16 portable versioned entities)** | `packages/shall-agents/src/agentStudioContracts.js` - 108-158, 619-816, 964-1115, 1646-1810, 1883-1914, 2141-2267 | Cap 17 workflow definitions, Cap 20 canonical agent/version/evaluation/deployment, Cap 22 install manifest, Cap 21 toolBinding schema | 28 contract tests within the 73-test agent batch |
| **Auto Team DAG validators + Workforce versioned roles** | `packages/shall-product/src/autoTeam.js; packages/shall-workforce/src/index.js` - autoTeam.js:406,498,538,590,816; workforce/index.js:97-167 | Cap 17 DAG validation, Cap 20 templates/versions | 73 pass across 6 agent/autoteam files |
| **shall-plugins connection lifecycle + secure-store contract + local policy** | `packages/shall-plugins/src/connection-lifecycle.js; secure-store-contract.js; local-adapters.js` - connection-lifecycle.js:811; secure-store-contract.js:134; local-adapters.js:61-89 | Cap 21 MCP and generic connectors' OAuth/credential handling; allowlist policy | 115 pass / 1 skipped across 11 plugin files |
| **MarketplaceRegistry** | `packages/shall-marketplace/src/index.js` - 34-145 | Cap 22 foundation, sharing workflows/agents/plugins | 15 pass across 3 marketplace files |
| **PrincipalAuthorization + ResourceShareService + workspaceLifecycle + audit_events** | `packages/shall-product/src/principalAuthorization.js; resourceShares.js; workspaceLifecycle.js` - principalAuthorization.js:64-105,289; resourceShares.js:165 | Cap 30 authorization, all new capability route authz | 85 pass across 8 enterprise files |
| **Knowledge provenance fields + Challenger taxonomy** | `packages/shall-knowledge/src/index.js; packages/shall-product/src/challenger.js` - knowledge/index.js:34-58; challenger.js:6-8,62 | Cap 15 citations/claims/contradiction model | 27 pass across knowledge+challenger+flow batch |
| **ProactiveService fingerprint dedupe + webhook allowlist/HMAC** | `packages/shall-product/src/proactive.js; proactiveWebhook.js` - proactive.js:1-16,46; proactiveWebhook.js:5-47 | Cap 18 dedupe/signature patterns, Cap 19 freshness/candidate findings | not run this audit |

## 5. Quick wins

| ID | Capability | Change | Files | Effort | Validation | Risk |
|---|---|---|---|---|---|---|
| QW-01 | 22 | **Enforce server-derived marketplace visibility on reads** - marketplaceRoutes GET assets must build viewer from authContext+workspace (ignore query scope/scopeId); registry.get/list/collection reads accept viewer and 404 hidden; POST owner = actorFor only. Add private/project/workspace/shared visibility tests. | `apps/local-runtime/src/marketplaceRoutes.js`<br>`packages/shall-marketplace/src/index.js` | 0.5-1 day | route tests with spoofed scope/owner, hidden-by-id 404, list totals not leaking | low - tests exist for registry; route contract change for caller-supplied viewer |
| QW-02 | 15 | **Make /research mode honest** - Change MODE_HELP.research (v3-client.js:633) to state 'gathers existing local context only; no web retrieval, citations or freshness'; remove misleading 'summarizes' implication until engine exists. | `apps/local-runtime/src/v3-client.js` | 15 minutes | static copy review + existing UI tests | none |
| QW-03 | 21 | **Stop implying MCP support** - Either reject 'mcp' plugin type in validatePluginManifest with a clear 'MCP runtime not available' error, or hide it from UI; add a catalog coverage test that records 0 MCP entries. | `packages/shall-plugins/src/index.js`<br>`packages/shall-plugins/src/catalog.js` | 0.5 day | manifest validation unit test; catalog snapshot test | low - may break future-looking manifests; document |
| QW-04 | 16 | **Make preview routes' owner-only rule explicit + gate agent use** - Add an explicit /api/v1/previews* branch to authGateAuthorizeRequest (owner-only now), or call assertAgentCanOperate for agent actors when introduced; add a test asserting method/gate. Document that captureService dispatch has no executor. | `apps/local-runtime/src/app.js`<br>`packages/shall-product/src/previews.js` | 0.5 day | app-level authz test; agent-gate negative unit test | low |
| QW-05 | 20 | **Run Agent Studio contract validators at AgentOrg/Workforce write boundaries** - Call validateAgentDefinition / validateToolBinding on AgentOrg.define and WorkforceService.createRole/updateRole inputs; port fields (scope, toolBinding) rather than pass-through unknown fields; reject inline secrets/absolute paths per contracts. | `packages/shall-agents/src/index.js`<br>`packages/shall-workforce/src/index.js`<br>`packages/shall-agents/src/agentStudioContracts.js` | 1-2 days | contract validator tests + new define/createRole rejection tests | medium - existing rows may fail stricter validation; validate on new writes only |
| QW-06 | 18 | **Set tenant_id/user_id on proactive webhook audit rows + reuse retry helper** - ProactiveWebhookDeliverer.#audit should accept tenant/user context (from proactive finding/project) and include them; pipe failures through OfflineOutbox or at least add bounded retry with next-attempt persistence. | `packages/shall-product/src/proactiveWebhook.js` | 0.5-2 days | audit row attribution test; retry/backoff test with injected clock | low |
| QW-07 | 19 | **Schedule the existing incremental context graph reindex** - Add an internal, owner-triggered schedule recipe (per active project or all) that calls contextGraph.index({projectId, mode:'incremental'}) on an interval using existing ScheduleService/ScheduleExecutor; surface lastIndexedAt and stale counts in summary. | `apps/local-runtime/src/app.js`<br>`packages/shall-product/src/contextGraph.js`<br>`packages/shall-product/src/schedules.js` | 2-4 days | scheduled reindex test with fake timer, idempotence, authz | medium - schedule executor is opt-in; document |
| QW-08 | 22 | **Rename/label modelMarketplace vs asset marketplace clearly** - In Settings Models vs Marketplace experience help strings label 'Model catalog (Ollama)' vs 'Asset registry (Phase 1, registry only - no installs)'; prevent cross-navigation confusion. | `apps/local-runtime/src/v3-client.js`<br>`docs/implementation/workstreams/v8-shall-marketplace-phase1-status-2026-12-25.md` | 1 hour | copy review | none |

## 6. Concrete immediate improvement tasks for Lead

| ID | Task | Capability | Pri | Do | Files | Acceptance | Validation | Estimate |
|---|---|---|---|---|---|---|---|---|
| E-01 | **Marketplace read-authorization fix (P0 authz bug)** | 22 | P0 | In marketplaceRoutes derive viewer from auth context + explicitly selected workspace; never from query scope/scopeId. Make registry.get/list/collection reads accept viewer and 404 hidden scopes; stop body.owner override. Add tests: hidden by-id, unfiltered list, spoofed owner/scope, cross-workspace, favorites/collections. | `apps/local-runtime/src/marketplaceRoutes.js`<br>`packages/shall-marketplace/src/index.js`<br>`apps/local-runtime/test/marketplace-routes.test.js` | Hidden assets 404 for non-scope callers; list totals exclude hidden; owner is authenticated actor; tests pass. | app-level route tests + registry unit tests; no network | 0.5-1 day |
| E-02 | **Capture/agent gating quick fix** | 16 | P1 | Add explicit /api/v1/previews* owner-only auth gate branch (no reliance on fallthrough). Decide assertAgentCanOperate use: call it for any agent-actor route or delete dead method and document owner-only. Document capturePolicy dispatch has no executor; do not imply completion. | `apps/local-runtime/src/app.js`<br>`packages/shall-product/src/previews.js` | Auth-gate test proves previews owner-only; no unused agent-gate dead code; UI/docs honest. | app-level authz test; unit test for assertAgentCanOperate if kept | 0.5-1 day |
| E-03 | **Connector Hub MCP decision + contract stub** | 21 | P0 | Write a short decision record: MCP client with allowlisted servers (stdio/HTTP), tool schema discovery, permission mapping; reuse connection-lifecycle + vault. Add failing-fixture contract tests for MCP tool discovery/permission denial before implementation. Fix honest catalog/type: do not advertise 'mcp' until supported. | `packages/shall-plugins/src/index.js`<br>`packages/shall-plugins/src/adapter-contract.js`<br>`docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` | Approved scope + fixtures exist; no arbitrary command path; permission model defined. | design review by Lead; fixture tests compile/run | 2-3 days |
| E-04 | **Event trigger spec + first internal event->schedule vertical** | 18 | P1 | Spec automation_triggers + trigger_deliveries with dedupe key, enabled, scope, event filter, action. Emit one internal event (prompt_run.failed or verification.finding_opened) into the trigger dispatcher; action creates a prompt via existing ScheduleExecutor/prompt queue. Add signature/timestamp settings for future inbound webhook; tests for exactly-once and replay. | `packages/shall-product/src/schedules.js`<br>`apps/local-runtime/src/scheduleExecutor.js`<br>`apps/local-runtime/src/app.js` | One event produces one durable prompt run; duplicate event deduped; disabled trigger no-op; audit tenant fields present. | temp-SQLite app test with fake clock; concurrency test | 4-6 days |
| E-05 | **Wire scheduled context graph reindex + honest status** | 19 | P1 | Use existing ScheduleService recipe to call contextGraph.index(mode='incremental') for active projects. Add lastIndexedAt/stale count to context-graph summary/UI badge; no new timer. Extend at least memory_entries and session_handoffs as sources (project-scoped) with redaction. | `packages/shall-product/src/contextGraph.js`<br>`apps/local-runtime/src/app.js`<br>`apps/local-runtime/src/v3-client.js` | Index runs on schedule, unchanged rows not rewritten, UI shows freshness; new sources appear. | unit + scheduled fake-timer test + authz tests | 2-4 days |
| E-06 | **Agent canonical model ADR + adapter mapping** | 20 | P0 | ADR: Agent Studio contracts are canonical; AgentOrg, Workforce roles, AutoTeam plan agents become projections/adapters. Define stable mapping/id strategy and a read-only adapter function; do not migrate tables yet. Add tests proving the same agent yields the same canonical digest across the three representations (fixture). | `packages/shall-agents/src/agentStudioContracts.js`<br>`packages/shall-agents/src/index.js`<br>`packages/shall-workforce/src/index.js`<br>`packages/shall-product/src/autoTeam.js` | Single documented canonical identity; adapter tests pass; no new agent store. | contract/adapter unit tests; design review | 2-3 days |
| E-07 | **Marketplace validation honesty + integrity scaffolding** | 22 | P1 | Remove/gate the free Validate status POST; make validated require recorded checks/reviewer (or relabel button 'Mark candidate'). Add a manifest hash verification helper and install-plan schema (no provider download yet). Add tests for status transition rules and tamper refusal. | `apps/local-runtime/src/marketplaceRoutes.js`<br>`packages/shall-marketplace/src/index.js`<br>`apps/local-runtime/src/v3-client.js` | No free validated/published; tampered hash refused; UI copy honest. | registry route tests + UI helper tests | 2-3 days |
| E-08 | **Agent evaluation harness MVP (fixture-only)** | 20 | P1 | Implement an evaluation runner over AgentStudio evaluation schema using synthetic fixture prompts/tool calls; record pass/fail per criterion and threshold. Expose read/write owner-only routes in a new module (not app.js inline). Gate activation manifest on threshold; tests for fail/pass. | `packages/shall-agents/src/agentStudioContracts.js`<br>`packages/shall-agents/src/ (new evaluation module)`<br>`apps/local-runtime/src/ (new routes)` | An agent version with an unmet evaluation cannot be activated; evaluation record persisted and auditable. | fixture evaluation integration test; authz test | 4-6 days |
| E-09 | **Workflow definition schema freeze + JSON import/export validator** | 17 | P1 | Freeze Agent Studio workflow graph as canonical definition; add JSON import/export validate + digest endpoint in its own module. Add dry-run that validates plan and returns steps with zero side effects. Do not build UI yet; reuse AutoTeam DAG validators. | `packages/shall-agents/src/agentStudioContracts.js`<br>`packages/shall-product/src/autoTeam.js` | Import/export round-trip validated; invalid graph/cycle refused; dry-run zero writes. | unit tests + API-level temp route test | 3-5 days |
| E-10 | **Enterprise audit + entitlement truth pass** | 30 | P2 | Add append-only triggers on audit_events and ensure writers set tenant_id/user_id (fix proactiveWebhook). Add tenant-scoped paginated audit read/export route with authz. Either enforce seat/entitlement checks via one helper or label bookkeeping-only in API/UI. | `packages/shall-store/migrations/ (new)`<br>`packages/shall-product/src/proactiveWebhook.js`<br>`packages/shall-product/src/commercialReadiness.js`<br>`apps/local-runtime/src/app.js` | audit rows immutable and tenant-attributed; audit read API is authorized; quota enforcement or honest label. | migration test, authz test, audit writer attribution test | 3-5 days |

- **E-01 depends on:** nothing.
- **E-02 depends on:** nothing.
- **E-03 depends on:** nothing.
- **E-04 depends on:** nothing.
- **E-05 depends on:** nothing.
- **E-06 depends on:** nothing.
- **E-07 depends on:** `E-01`.
- **E-08 depends on:** `E-06`.
- **E-09 depends on:** `E-06`.
- **E-10 depends on:** nothing.

## 7. Measurement log (executed in this worktree, 2026-12-25)

All focused suites were run with `node --test` from this worktree using a temporary `/tmp` ESM resolve hook that maps `@shall/*` to THIS worktree's `packages/*` (the worktree has no `node_modules`; nothing was installed or written inside the worktree apart from these two docs). Exit status was observed in the command output; failure count is as reported by node:test.

| ID | Capabilities | Tests | Pass | Fail | Skip | Command (abbrev.) / notes |
|---|---|---|---|---|---|---|
| M-01 | 19 | 104 | 104 | 0 | 0 | node --import data:... --test packages/shall-product/test/contextGraph.test.js contextQuality.test.js projectDependencyGraph.test.js apps/local-runtime/test/v5-context-graph-api.test.js v7-p108-project-graph-adapter/route/route-wired/route-fixes/route-root-names.test.js |
| M-02 | 16 | 28 | 28 | 0 | 0 | node --test packages/shall-product/test/previews.test.js capturePolicy.test.js |
| M-03 | 16 | 42 | 42 | 0 | 0 | node --test apps/local-runtime/test/v64-capture-service.test.js v64-capture-routes.test.js v64-capture-ui-polish.test.js v5-preview-api.test.js v10-r02-w581-f4-preview-hardening.test.js v65-playwright-live.test.js |
| M-04 | 18 | 129 | 129 | 0 | 0 | node --test apps/local-runtime/test/v7-schedule-run-now.test.js + v7-schedule-retry-policy/retry-backoff/run-now-approval/grid-approval/executor/schedules-executor-independent/defect-fixes/history-pagination/delivery-projection/v66-schedules/w745-owner-authz.test.js |
| M-05 | 20, 17 | 73 | 73 | 0 | 0 | node --test packages/shall-agents/test/agents.test.js agentStudioContracts.test.js packages/shall-workforce/test/workforce.test.js packages/shall-product/test/autoTeam.test.js apps/local-runtime/test/v7-routing-team-wiring.test.js v10-b3-autoteam-explain.test.js |
| M-06 | 17 | 7 | 7 | 0 | 0 | node --test packages/shall-flow/test/flow.test.js |
| M-07 | 21 | 116 | 115 | 0 | 1 | node --test packages/shall-plugins/test/{plugins,v65-catalog,v65-connection-lifecycle,v65-contract,v65-local-adapters,v65-saas-adapters}.test.js apps/local-runtime/test/v65-plugin-connection-api.test.js v7-p106-plugin-health.test.js v7-p106-plugin-health-route.test.js v7-p106-plugin-health-runtime.test.js v7-p106-plugin-oauth-error-redaction.test.js - macOS Keychain test skipped by local-only/Keychain policy (v65-plugin-connection-api.test.js:1300) |
| M-08 | 22 | 15 | 15 | 0 | 0 | node --test packages/shall-marketplace/test/marketplace.test.js providers.test.js apps/local-runtime/test/marketplace-routes.test.js |
| M-09 | 22 | 13 | 13 | 0 | 0 | node --test apps/local-runtime/test/v65-models-marketplace.test.js (included in the 28-test batch; separate feature) |
| M-10 | 30 | 85 | 85 | 0 | 0 | node --test packages/shall-identity/test/identity.test.js packages/shall-product/test/{authIdentity,accountMigration,principalAuthorization,commercialReadiness,budgetLedger,resourceShares,workspaceLifecycle}.test.js |
| M-11 | 15 | 27 | 27 | 0 | 0 | node --test packages/shall-knowledge/test/{knowledge,governance}.test.js packages/shall-product/test/challenger.test.js packages/shall-flow/test/flow.test.js (adjacent reusable; flow unrelated) |
| M-12 | 21 | - | - | - | 0 | node -e import('./packages/shall-plugins/src/catalog.js') count entries/groups/auth methods - 40 entries; groups cloud 6, source-control-ci 5, delivery-infrastructure 5, planning-design 5, collaboration 5, knowledge-storage 5, observability 4, local-tools 5; auth methods cli-profile 5, token 27, oauth 22, app 2, none 6. |

> **Do not double count.** Batches overlap where the same reusable pure suite serves two capabilities (e.g. agent contracts serve both 17 and 20); each row is a separate command result, not additive coverage.

## 8. Audit limitations / what was not verified

- No persistent live runtime/profile was started for this audit: runtime evidence is code wiring + app-level temp-SQLite tests + the real Playwright local probe test executed by node:test. No browser UI E2E or dev-profile data inspection was performed.
- Worktree had no node_modules; a temporary /tmp ESM loader mapped @shall/* to this worktree's packages. This avoids testing the sibling checkout and installed nothing. Tests needing Chromium/Keychain/network beyond v65-playwright-live were not run.
- The opt-in v64-capture-live-e2e Chromium test, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run in this audit (existing-test evidence only).
- No live OAuth/provider calls were made; connector counts are from catalog import, not from remote providers.
- Existing docs were read for deferral decisions (FOUNDER_DECISIONS, workstream status), not trusted for implementation claims; all implementation claims above are backed by source/routes/tests.
- The targetMilestone/wave labels are proposals for Lead scheduling, not committed dates. Effort ranges are estimates and labelled as such.
- No CODEOWNERS exists, so 'owner' is unassigned and ownerArea is a proposed functional owner.

## 9. Open questions for Lead / founder

- Is OS-level desktop CUA in scope for this product wave, or is browser-only computer control sufficient? This decides Capability 16 scope and effort.
- Should MCP be built inside Vanthor (Capability 21) or remain a DSH-level integration? If inside, which transports/servers are allowed?
- Which agent model is canonical for Capability 20 - Agent Studio contracts (recommended) or Workforce agent_roles?
- Does founder want enterprise SSO/SCIM now given commercial release NO-GO, or is Capability 30 to remain partial/deferred?
- For Capability 22, what are the default visibility policy, auto-approval threshold and who may publish to shared scope (still open in workstream docs)?

## 10. JSON companion

Machine-readable: `docs/implementation/capability-gap-2026-12-25/E-ecosystem.json` (same data; required per-capability fields: capabilityId, name, purpose, state, module, sourceFiles, owner, ownerArea, dependencies, integrationPoints, measuredTests, runtimeEvidence, securityImplications, knownDefects, missingFunctionality, duplicationRisks, bottlenecks, remediation, priority, complexity, effortRange, acceptanceCriteria, requiredValidation, externalBlockers, targetMilestone, components).
