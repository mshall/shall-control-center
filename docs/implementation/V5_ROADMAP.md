# Shall Control Center V5.0 — unified capability roadmap

**Posture:** V5 is **partial**. Feasible foundations for every named V5 module are implemented and tested (migrations 0017–0036), but the capabilities below are not all complete. No unfunded spending, external publishing, variant auto-merge or production data is enabled. Detailed evidence and caveats live in `V5_ADDENDUM_TRACEABILITY.md`; the test/evidence trail is in `TEST_EVIDENCE.md`.

## Capability map

| Capability | Status | Delivered foundation | Remaining (not claimed complete) |
|---|---|---|---|
| Adaptive modes | Partial | Simple/Professional/Command persisted UI modes, palette shortcuts, mode-safe nav | No full role/permission grants from modes; no premium editor/terminal panels |
| Proactive Intelligence | Partial | Deduped scan findings, evidence, response policy, acknowledge/dismiss/snooze/resolve; in-process scheduled background scans (`SHALL_PROACTIVE_SCAN_MS`, default 5m) with persisted completed/failed run audit and status UI; persisted enabled/interval schedule, UI Pause/Resume/Interval… controls and expandable scan-run history (latest 20), manual scan serialized/audited with projectId; explicit active-finding→Action Required review item conversion (manual, one at a time) | No OS daemon/service, cron/timezone/working-hours, per-project schedules, policy-driven automatic action/notification delivery, auto-remediation or backlog creation, linked-action status/unlink/bulk conversion |
| Missions | Partial | Lifecycle, evidence gates, autonomy/resource metadata, replan immutable history | No autonomous execution/decomposition/assignment or enforced budget |
| Engineering Reality | Partial | 7+ dimension evidence matrix, TTL/revision/environment staleness, SHOW ME PROOF, incidents | Evidence manually recorded; no automated test/browser collection or watcher |
| Prompt Autopilot | Partial | Gap analysis, bounded $0 plan, evidence-gated gap workflow | Plan only: no queueing/execution, cycles or auto-verification |
| Context continuity / Handoff | Partial | Versioned hash-sealed packages, exclusions, claim/revoke/verify, events | Receiving agent is not executed/authenticated; no active conversation transfer |
| Personal Memory | Partial | Scopes, approvals, immutable versions, expiry, project resolve, local chat/coding injection | No provider CLI injection, embeddings/semantic search, org inheritance, plugin exposure |
| Smart Spec Builder | Partial | 26 sections, 6 classifications, review/approval, mission conversion from owner scope | Manual content only; no AI drafting, PDF/Markdown export or collaboration |
| Context Graph | Partial | On-demand canonical index, observed/inferred provenance, explicit links, impact BFS | No scheduled incremental indexing, visual canvas/filters/saved views or semantic search |
| Challenger | Partial | 14 structured point types, factClass, independent-reviewer gate, owner decisions | Manual points; no AI reviewer, council integration or experiment execution |
| Startup Templates | Partial | 5 generic built-ins, custom versions, preview/export/import, project+draft spec | No repository scaffolds, CI/files generation or full template editor UI |
| Model Evolution | Partial | Gates, measured metrics, evidence recommendations, manual champion promotion/rollback; router consumes live-eligible champions (main preference, role +0.05 boost after gates) with task-category inference/override and honest fallback | No automated benchmark execution, license/source verification or model downloads; category inference heuristic; no UI task-category selector |
| Operational Trust | Partial | Diagnose health checks + suggestions-only repairs in UI | No automatic backup/reload/lease repair or deep system telemetry |
| Variants | Partial | Groups, candidate/worktree linkage, 12 metrics, comparison, reason-required decisions | No automatic worktree creation/previews/diffs, side-by-side rendering, adoption/merge |
| Synthetic Personas / Journeys | Partial | Persona config, planned runs, evidence-bearing results, denominators, synthetic labels | No actual browser/emulator runner or automatic corrective backlog |
| Outcome Economics | Partial | Verified outcome events, classed usage, paid-cost-per-outcome basis | Facts are manual; no token/invoice capture, rework/first-pass/provider-efficiency joins |
| Product Intelligence | Partial | Source-bound observations, review state, opportunity backlog, owner decisions | Manual only; no web monitoring, price refresh, historical diff or automatic work |
| Design Studio | Partial | Systems, tokens (light/dark), component inventory, annotations, explicit checks, export | No live preview, screenshot annotation capture, diff/regression, design-to-code edits or tool integrations |
| Managed Preview / Computer Use | Partial | Scoped sessions (domains/app/profile/ops), owner takeover/instruction/handover, append-only events; owner-triggered one-shot Chrome screenshot capture for authorized-domain active browser sessions with desktop/mobile/tablet/custom viewport modal (PNG evidence, API + UI); controlled owner-triggered headless-Chrome navigate + single CSS click via CDP with action audit/current URL; bounded multi-step navigate/fill/click/wait script runs in one isolated profile with CDP Fetch host guard; manual capture annotations with optional percentage coordinates, severity and open/resolved status; non-destructive numbered overlay markers on screenshot frames; open annotations can be explicitly converted into Action Required review items; unlinked annotations are editable/deletable while linked ones are immutable | **No live browser/desktop stream, loops/conditions/agent-initiated automation, upload/hover/drag/shortcut actions, desktop actions, screenshot interpretation, automatic annotation or real manual takeover; no auto-fix/assignment, bulk/unlink, annotation revision history/undo or automatic work creation; HTTP(S) requests are domain-guarded via CDP Fetch with up to 50 blocked URLs retained/showed per action/run, but WebSocket/non-HTTP traffic and OS-level isolation are not covered and there is no filterable network log or per-request allowlist UI** |
| Compute Network | Partial | Authorized worker nodes, specs/capabilities, heartbeats, expiring TTL leases, expiry recovery | No worker install/auth, LAN discovery, repo/artifact transfer, task execution or auto-scheduling |
| Commercial Readiness | Partial | Five templates, tenant editions, plan assignment, overrides/expiry, 22 feature checks, append-only events | **No payments/checkout/invoices/tax, license keys, seats/invites or global endpoint gating** |
| Cross-view QA | Partial | All 33 views empty-project smoke in Command light/dark desktop + dark mobile; axe WCAG 2A/AA zero violations across 99 view-states, 20 open modal forms, 20 validation/error states, populated light desktop and populated dark desktop/mobile (18 V5 module areas seeded), and populated V4 Objectives/Verify/Traceability/Actions; mobile Context Graph overflow + Traceability focus fixed; modal focus trap all 20; command palette focus/typeahead/live status verified; Arabic/RTL shell + nav + 33 headings verified light desktop/mobile | Detailed forms/buttons/validation/data labels remain English in Arabic mode; no native review/RTL rich-content audit; no partial-format/network failure states, interactive V4 flow acceptance, real screen-reader, touch/tablet or cross-browser QA |

## Delivery phases

| Phase | Outcome | Status |
|---|---|---|
| V5.0 foundations | Additive migrations 0017–0036, service/API/UI for modules above, backup fixtures, targeted + full suites | Delivered on private branch `maturation/safety-foundation-2026-12-21`; 569 tests (568 pass, 1 skip) |
| V5.1 populated acceptance & accessibility | Seed representative data and exercise each view end-to-end; keyboard/screen-reader, contrast, Arabic/RTL, touch/tablet, Safari/Firefox | In progress — populated V5 + V4 governance views passed axe/layout in light/dark/mobile; validation errors audited; Arabic/RTL shell + headings foundation verified; detailed localisation, interactive flows, screen-reader and cross-browser remain |
| V5.2 real execution / integrations | Actual computer-use preview stream and annotation capture; worker enrollment/auth/transfer/execution and scheduling; model-champion router integration | In progress — router champion consumption CP-069; one-shot authorized preview screenshot capture CP-074; controlled navigate/single CSS click preview actions CP-080; bounded multi-step preview scripts CP-081; agent-initiated/live streaming automation and worker execution remain pending (require separate security/feasibility gate) |
| V5.3 commercial readiness | Payment/license/seat lifecycle and deliberate endpoint gating if owner authorizes | Pending (owner decision; no paid spending enabled) |

## Roadmap rules

- Nothing in the foundations above may be cited as a completed real-world outcome: records are explicit, evidence-bearing and manual where noted.
- Missing capabilities are not replaced with fabricated telemetry, costs, scores, streams or execution claims.
- The V5 goal stays active until the remaining phases are addressed or the owner accepts a narrower scope.

## Execution window close — round 30 status

At round 30, code state `7d503c7` (pushed to `origin/maturation/safety-foundation-2026-12-21`): 569 tests (568 pass, 1 skip), live runtime at migration 36 with integrity `ok`, root HTTP 200. The goal was later raised to **500 rounds** and resumed (round 31 continued with populated-data QA, CP-068). Foundations and evidence are delivered; phases V5.1–V5.3 above remain **open** and the goal is not marked complete.
