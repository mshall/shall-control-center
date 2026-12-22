# Shall Control Center — Shared Swarm Task & Dependency Board

**Owner/Lead coordinator:** Lead agent · **Active goal:** `goal-598fc364-edae-4346-adb4-4cc2e2ba2281` revision 18 · **Governing directives:** V7.1–V8.0, Agent Studio V8.1–V8.5 (G0–G6), V9–V10 final scope (FR-01 freeze), V10 Help & Release (H01–H08 / R01–R08).
**Concurrency strategy:** owner directive requests up to 20 concurrent workers. Harness reports **Subagent capacity limit = 8**. We keep **8/8 active** where safe; requested target **8 / 20**, harness ceiling **8 / 8**. Do not bypass limits or incur spend. On each completion, capture handoff, review/merge or return, immediately refill a free slot with next independent ready task.
**Rules:** isolated worktrees/branches; exclusive write scopes below; separate temp DB/dataDir/ports; one writer per overlapping resource; Worker never merges/pushes; Lead integrates/tests/pushes; preserve uncommitted owner work; no real Kiorly/patient data/external deployment/paid services/credential changes; synthetic only; current critical P0/G1 and extraction boundaries before new feature growth; no agent cancels/overwrites another's work.

**Current base:** product main `64fea9e` (w291 extraction) + merged help core `f1324b8`; docs later. **Last integrated core suite:** 2795 tests / 2748 pass / 0 fail / 47 skipped at w292 worktree (base + help; main 64fea9e core 2777/2730/0/47 before help). Re-run after merges.

## Active assignments (8 / 8)

| Task ID | Worker | Base revision | Exclusive write scope | Prerequisites / contracts | Status | Tests / evidence | Blockers | Handoff |
|---|---|---|---|---|---|---|---|---|
| SW-293 / QA-01 / P0-08 | w293-evidence-gate | 64fea9e | NEW `packages/shall-product/src/evidenceGate.js`, `packages/shall-product/test/evidenceGate.test.js`, `docs/implementation/workstreams/v10-qa01-evidence-gate.md` | Pure only; inputs predeclared criteria/evidence/reviewer/diff/test receipts; no runtime wiring | RUNNING | Focused + package/full + secret scan expected | None notified | worktree `.worktrees/worker-293-evidence-gate` |
| SW-294 / P0-09 | w294-stop-control | 64fea9e | NEW `packages/shall-product/src/stopControl.js`, `packages/shall-product/test/stopControl.test.js`, `docs/implementation/workstreams/v71-p009-stop-control.md` | Pure stop/pause/drain/cancel/emergency barrier core; injected clock | RUNNING | Focused + package/full + secret scan expected | None notified | `.worktrees/worker-294-stop-control` |
| SW-295 / P0-10 | w295-release-provenance | 64fea9e | NEW `packages/shall-product/src/releaseProvenance.js`, `packages/shall-product/test/releaseProvenance.test.js`, `docs/implementation/workstreams/v71-p010-release-provenance.md` | Pure provenance evaluator; no fs/network | RUNNING | Focused + package/full + secret scan expected | None notified | `.worktrees/worker-295-release-provenance` |
| SW-296 / H04/H05 | w296-contextual-help | 64fea9e | NEW `packages/shall-product/src/contextualHelp.js`, `packages/shall-product/test/contextualHelp.test.js`, `docs/implementation/workstreams/v10-h04-contextual-help.md` | Pure registry/answer contract; MUST NOT touch w292 helpCenter/docs/help | RUNNING | Focused + package/full + secret scan expected | None notified | `.worktrees/worker-296-contextual-help` |
| SW-297 / P1-08 | w297-project-graph | 64fea9e | NEW `packages/shall-product/src/projectDependencyGraph.js`, `packages/shall-product/test/projectDependencyGraph.test.js`, `docs/implementation/workstreams/v71-p108-project-graph.md` | Pure authorized project graph; no V9 UI | RUNNING | Focused + package/full + secret scan expected | None notified | `.worktrees/worker-297-project-graph` |
| SW-298 / R04 / P0-03/04/11 | w298-boundary-validation | 64fea9e | NEW test/doc/evidence only | Independent black-box negatives; NO source edits | **DONE — HELD for fix** | 11 tests: 10 pass/1 intentional RED; related 78/78; secret 0 | **Open High W298-D1** direct `/api/v1/execute` loses confidential work-item class; branch `1dfdffb` not merged green | `.worktrees/worker-298-boundary-validation` |
| SW-301 / W298-D1 fix / P0-11 | w301-boundary-fix | 1dfdffb | `executionBoundaryFacade.js`, `egressRuntime.js`, optional `executionPolicyRuntime.js`; new fix test/doc (NO app.js — w299 owner) | w298 RED negative control; preserve policy/spending/egress contracts | **RUNNING** | Must make unchanged w298 test 11/11 + regressions/full core/secret | If app.js edit unavoidable, report Lead instead of editing | `.worktrees/worker-301-boundary-fix` |
| SW-299 / P0-02 | w299-goal-worker-extract | 64fea9e | `apps/local-runtime/src/app.js` minimal wiring, NEW `goalPromptWorker.js`, NEW test + handoff | Only app.js owner; preserve characterization/static markers | RUNNING | Characterization/extraction + full suite expected | None notified | `.worktrees/worker-299-goal-worker-extract` |
| SW-300 / H03/H07/H08 | w300-help-coverage | f1324b8 | `docs/help/shall-help.v1.json`, NEW docs/workstream + evidence; existing helpCenter.test only if baseline counts need updating without weakening | Fill 14 screen/13 action gaps; no self-certified critical reviews | RUNNING | Help tests/full suite/secret scan; coverage before/after | Independent review remains pending | `.worktrees/worker-300-help-coverage` |

## Recently merged (integrated)

| Task | Worker | Commit | Coverage / limits |
|---|---|---|---|
| P0-02 first + second extraction | w289 + w291 | `3173d99`, `64fea9e` | all 43 prompt+Goals routes moved; `promptQueueRepository` SQL only, presenter HTTP only, operations SQL/HTTP-free; `app.js` 16,455; characterization 5 tests/423 asserts unchanged; partial: goal-aware worker still in app.js (w299 targeting) and services call own SQL |
| V10 H01/H06/H07/H08 help core | w292 | `f1324b8` | 12 bilingual high-risk articles/104 sections; offline search core; provisional 154-query benchmark top1/top3 154/154, in-process warm p95 5.54ms; coverage gate deliberately RED (36 failures: 27 missing mappings + 9 missing critical verification); no UI/bundle/independent review yet |
| Agent Studio G0 contracts | w290 | `f92c040` | 16 portable entity contracts + host-only config; 28 tests; pure/unwired; G1 gate remains |
| ExecutionBoundaryFacade | w287 | `232ff8f` | opt-in single policy→spending→egress; prompt/mobile/direct execute/NightShift marker/webhook; 8 tests; egress approvals separate, direct execute no reservation |
| Single spending authority fix | w286 | `4ef33ca` | legacy budget routes unified when ON, old holds refused, pre-existing fail closed; 13 tests |
| V9–V10 scope & V10 Help/Release incorporation | Lead | `9bdfd08`,`706e94a`,`4ad2f65` | goal rev 18; crosswalk §15/§16; FR-01 freeze; H01–H08/R01–R08 incorporated; not delivery |

## Dependency / gate map (current)

1. **Current critical (G1/P0):** queue/Goals extraction parity (done; third worker gate extraction w299), unified enforcement P0-03/04/11 (facade opt-in; remaining boundaries/approval unification), real distinct worker/reviewer evidence P0-01/06/08, integration/recovery P0-05/09, packaged provenance/readiness P0-07/10, qualification P0-12 (0 real days).
2. **Parallel independent now:** pure QA/evidence (w293), stop core (w294), release provenance core (w295), contextual help contract (w296), project graph core (w297), independent boundary validation (w298), help coverage content (w300).
3. **After extraction/G1:** Help Center UI/offline bundle/contextual ?/a11y; R01–R08 final release qualification; Agent Studio G2–G6 after G1; V9.0–V9.5 after current milestones; V10 FR-02–FR-04.
4. **Held / owner-gated:** real Google/vendor credentials, CUA/native, Developer ID/notarization, Windows host, physical phone/TLS/off-LAN, real qualification windows, V9 external/cloud/patient-data work; **no real Kiorly access even read-only; synthetic only.**

## Integration protocol

- Worker commits only scoped files to own branch; reports SHA, tests, line counts, limits, blockers.
- Lead reviews diff, checks overlap, runs affected tests before merge; merges sequentially; full integrated suite/secret scan; push.
- Contract changes over shared interface require Lead coordination before dependent implementation.
- Any worker finding defect in another scope reports root cause; no edits outside scope. Integration owner resolves.
- Free slot refilled immediately from next independent ready task on this board; actual vs target counts shown per checkpoint.
