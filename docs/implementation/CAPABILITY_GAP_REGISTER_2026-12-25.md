# Phase Zero Capability Gap Register — capabilities 5–38 (authoritative aggregate)

> **Status:** AUTHORITATIVE AGGREGATE · **As of:** 2026-12-25 (Asia/Dubai) · **Tree:** tree-5b69afa374319480
> **Branch:** `swarm/capability-gap-register` · **Worktree:** `.worktrees/worker-774-cap-register` · **Base HEAD:** `f35ef0364e4b505e9e0b76bc1b38502ef7ce8732` · **Revision:** 1
> **Audit snapshot:** all five audits at `c6b887321a2b028ccdc5d95cddb178f881e04081` (audits ran in their own worktrees at that HEAD; see Post-audit HEAD delta)

**Machine-readable twin:** [CAPABILITY_GAP_REGISTER_2026-12-25.json](CAPABILITY_GAP_REGISTER_2026-12-25.json) — normative for structured consumers; this Markdown is generated from the same data. **Audit index:** [capability-gap-2026-12-25/README.md](capability-gap-2026-12-25/README.md) · **Source audits:** [A](capability-gap-2026-12-25/A-orchestration.md) · [B](capability-gap-2026-12-25/B-governance-foundations.md) · [C](capability-gap-2026-12-25/C-compute-git-platform.md) · [D](capability-gap-2026-12-25/D-experience-brand.md) · [E](capability-gap-2026-12-25/E-ecosystem.md)

> **READ THIS FIRST — coarse indicator only.** 34 capabilities, ids 5–38, each recorded once. State codes are the audit state at `c6b88732`, NOT new verification. The weighted indicator below (39.7%) is a coarse audit heuristic with explicitly documented state weights and equal weight per capability — not true completion, not % of work done, not release readiness. This register ran no capability tests and added no product/test/pin/R01 edits.

**At a glance:** 34 capabilities · state 3 = 4 · state 4 = 24 · state 5 = 3 · state 7 = 1 · state 8 = 1 · state 9 = 1 · P0 = 11 · P1 = 18 · P2 = 5 · coarse weighted indicator **39.7%**.

---

## Contents

- How to read this register
- At a glance — counts and weighted indicator
- Top cross-cutting critical path
- Top 10 P0/P1 immediate actionable gaps / quick wins
- Top 10 cross-cluster quick wins (≤ ~2 days)
- Reusable code inventory
- Duplication / consolidation list
- Genuine external blockers
- Decision gates (owner/founder choices, not resource blockers)
- Quick wins by cluster A–E (decision / next actions)
- Master capability table (34)
- Capability records (5–38)
- Audit data-quality notes
- Post-audit HEAD delta (c6b88732 → f35ef036)
- Update protocol and change control
- Validation record

---

## How to read this register

**Authority.** Single authoritative aggregate of the five Phase Zero capability-gap audits (Clusters A–E) for capabilities 5–38. It copies, normalizes and cross-references audit evidence only: it ran no capability tests, made no product/test/pin/R01 edits, used no network, credentials, Keychain or live data. Where this register and an audit disagree on a verbatim value, the audit is the evidence; where audits disagree with each other, the conflict is recorded in auditQualityNotes. The machine-readable twin (this JSON) is normative for structured consumers; the Markdown rendering is generated from the same data.

**State taxonomy — the founder 1–12 scale, verbatim.**

| Code | State name | Count |
|---|---|---:|
| 1 | Implemented + integrated + tested + operationally verified | 0 |
| 2 | Implemented + tested but not operationally verified | 0 |
| 3 | Implemented but not fully integrated | 4 |
| 4 | Partially implemented | 24 |
| 5 | Implemented but architecturally inadequate | 3 |
| 6 | Implemented with critical defects | 0 |
| 7 | Implemented but unavailable in installed application | 1 |
| 8 | Planned but not implemented | 1 |
| 9 | Missing entirely | 1 |
| 10 | Blocked by genuine external dependency | 0 |
| 11 | Intentionally deferred | 0 |
| 12 | Deprecated / redundant | 0 |
| **Total** | | **34** |

**Evidence labels (what a count means).**

- **MEASURED** — Executed by the named audit in its own worktree at audit HEAD c6b88732 (temporary /tmp resolver hook because node_modules was absent); node:test TAP totals, not coverage percentages. NOT re-run by this register.
- **STATIC** — Audit C counted test() declarations with grep; no tests executed by Audit C. Never read a static count as a pass count.
- **GATE** — Repository gate script exit code reported by Audit D at c6b88732 (legacy-brand guard exit 1; Help coverage gate exit 1). This register re-checked only those two gates read-only at f35ef036 as a delta note (both still exit 1).
- **RUNTIME/INSTALLED** — Evidence recorded in reports/evidence or docs at the SHA the audit cites (may predate audit HEAD); copied, not re-verified. No installed-app evidence exists at audit HEAD.
- **NOT RUN** — Explicitly not executed (eslint/L4/opt-in Chromium/live provider/Keychain). Unknown is not pass.

**Wave normalization 0–5 (aggregator ordering only; the verbatim audit proposal in each record stays authoritative).**

| Wave | Meaning | Count |
|---:|---|---:|
| 0 | Pre-wave gate closure (Audit D W-D0: pins, inventory, brand guard, help review prep) | 3 |
| 1 | First wave: Audit A/B/C Wave 1, Audit D W-D1, Audit E Wave E-1 — P0/default-on/release trust/experience closure | 14 |
| 2 | Second wave: Audit A/B/C Wave 2, Audit D W-D2, Audit E Wave E-2 — reliability/data/ecosystem P1 | 11 |
| 3 | Third wave: Audit A/B/C Wave 3, Audit E Wave E-3 (native desktop) — P2 / measured performance | 3 |
| 4 | Gate-dependent: audit proposes work only after the V8.1 Agent Studio G1 programme gate (Cap 17, 20) | 2 |
| 5 | Deferred / post-commercial gate (Cap 30; founder decision required; commercial release NO-GO) | 1 |

- Audit A gives no separate milestone; Audits D also only give wave proposals. Those records say so instead of inventing a milestone.
- Priority is the per-capability priority assigned by the audit that owns the capability (P0/P1/P2), not re-scored here. One audit-internal conflict (Cap 18) is flagged in Audit data-quality notes; the per-capability value is preserved.
- No CODEOWNERS exists at HEAD: **ownerArea is an audit-suggested area, not a named accountable DRI**.
- Every record links its source audit file and section (`auditSource` in JSON) and states the audit HEAD at which its evidence was gathered.

---

## At a glance — counts and weighted indicator

### State counts

| State | Name | Count | Share | Capability ids |
|---:|---|---:|---:|---|
| 1 | Implemented + integrated + tested + operationally verified | 0 | 0.0% | — |
| 2 | Implemented + tested but not operationally verified | 0 | 0.0% | — |
| 3 | Implemented but not fully integrated | 4 | 11.8% | 11, 26, 28, 36 |
| 4 | Partially implemented | 24 | 70.6% | 5, 6, 8, 9, 10, 13, 14, 16, 18, 19, 20, 21, 22, 23, 24, 27, 29, 30, 31, 32, 34, 35, 37, 38 |
| 5 | Implemented but architecturally inadequate | 3 | 8.8% | 7, 12, 33 |
| 6 | Implemented with critical defects | 0 | 0.0% | — |
| 7 | Implemented but unavailable in installed application | 1 | 2.9% | 25 |
| 8 | Planned but not implemented | 1 | 2.9% | 17 |
| 9 | Missing entirely | 1 | 2.9% | 15 |
| 10 | Blocked by genuine external dependency | 0 | 0.0% | — |
| 11 | Intentionally deferred | 0 | 0.0% | — |
| 12 | Deprecated / redundant | 0 | 0.0% | — |
| **Total** | | **34** | **100%** | 5–38 |

### Priority counts and state × priority matrix

| Priority | Capabilities | Share |
|---|---:|---:|
| P0 | 11 | 32.4% |
| P1 | 18 | 52.9% |
| P2 | 5 | 14.7% |
| **Total** | **34** | **100%** |

| State \ Priority | P0 | P1 | P2 | Total |
|---|---:|---:|---:|---:|
| 3 — Implemented but not fully integrated | 2 | 2 | 0 | 4 |
| 4 — Partially implemented | 5 | 14 | 5 | 24 |
| 5 — Implemented but architecturally inadequate | 3 | 0 | 0 | 3 |
| 7 — Implemented but unavailable in installed application | 1 | 0 | 0 | 1 |
| 8 — Planned but not implemented | 0 | 1 | 0 | 1 |
| 9 — Missing entirely | 0 | 1 | 0 | 1 |
| **Total** | **11** | **18** | **5** | **34** |

### By cluster, wave and complexity

| Cluster | Name | Capabilities | Ids | Weighted indicator (coarse) |
|---|---|---:|---|---:|
| A | Orchestration & autonomy | 6 | 5, 6, 8, 11, 24, 27 | 44.2% |
| B | Governance foundations | 7 | 7, 12, 31, 32, 33, 34, 35 | 33.6% |
| C | Compute, Git & platform | 7 | 9, 10, 13, 14, 23, 25, 38 | 41.4% |
| D | Experience & brand | 5 | 26, 28, 29, 36, 37 | 55.0% |
| E | Ecosystem | 9 | 15, 16, 17, 18, 19, 20, 21, 22, 30 | 31.7% |
| **Total** | | **34** | 5–38 | **39.7%** |

| Wave | 0 | 1 | 2 | 3 | 4 | 5 | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| Capabilities | 3 | 14 | 11 | 3 | 2 | 1 | 34 |

| Complexity | S | M | L | XL | Total |
|---|---:|---:|---:|---:|---:|
| Capabilities | 0 | 4 | 20 | 10 | 34 |

### Weighted progress model — transparent, coarse audit indicator only

**Definition:** indicator = sum(weight(state_i) for each non-excluded capability i) / count(non-excluded capabilities); equal weight per capability (all 34); no evidence-strength, effort or blast-radius weighting.

| State | Name | Weight | Count | Contribution |
|---:|---|---:|---:|---:|
| 1 | Implemented + integrated + tested + operationally verified | 1.00 | 0 | 0.00 |
| 2 | Implemented + tested but not operationally verified | 0.80 | 0 | 0.00 |
| 3 | Implemented but not fully integrated | 0.65 | 4 | 2.60 |
| 4 | Partially implemented | 0.40 | 24 | 9.60 |
| 5 | Implemented but architecturally inadequate | 0.25 | 3 | 0.75 |
| 6 | Implemented with critical defects | 0.10 | 0 | 0.00 |
| 7 | Implemented but unavailable in installed application | 0.50 | 1 | 0.50 |
| 8 | Planned but not implemented | 0.05 | 1 | 0.05 |
| 9 | Missing entirely | 0.00 | 1 | 0.00 |
| 10 | Blocked by genuine external dependency | 0.25 | 0 | 0.00 |
| 11 | Intentionally deferred | excluded | 0 | — (excluded) |
| 12 | Deprecated / redundant | 0.00 | 0 | 0.00 |
| **Total** | | | **34** | **13.50** |

**Formula / result:** indicator = Σ(weight × count) / count(excluding state 11) = **13.50 / 34 = 39.7%** (raw 0.397059).

**State 11 rule:** excluded (0 capabilities at this snapshot; no effect on the indicator).

| Group | Capabilities | Weight sum | Indicator (coarse) |
|---|---:|---:|---:|
| P0 | 11 | 4.55 | 41.4% |
| P1 | 18 | 6.95 | 38.6% |
| P2 | 5 | 2.00 | 40.0% |
| Cluster A | 6 | 2.65 | 44.2% |
| Cluster B | 7 | 2.35 | 33.6% |
| Cluster C | 7 | 2.90 | 41.4% |
| Cluster D | 5 | 2.75 | 55.0% |
| Cluster E | 9 | 2.85 | 31.7% |

**Caveats (binding on any use of this number):**

- The weights are ordinal placeholders chosen by the Lead brief (state1=1.0, state2=0.8, state3=0.65, state4=0.4, state5=0.25, state6=0.1, state7=0.5, state8=0.05, state9=0, state10=0.25, state11=excluded, state12=0). They are not measured completion and carry no empirical basis.
- All 34 capabilities have equal weight; P0 capabilities are NOT weighted higher here. State-5 'implemented but architecturally inadequate' scores lower than state-4 'partially implemented' on purpose, reflecting rework risk, not amount built.
- This is a coarse audit indicator only. It is NOT true completion, not % of engineering work done, not evidence of production readiness, not a release/GO signal, and not comparable across snapshots without re-auditing every capability.
- Percentages shown by priority inherit the same caveat and cover only 11/18/5 capabilities respectively.

---

## Top cross-cutting critical path

Ordered by what blocks the rest. Each step lists the capability ids that gate it, the exit criterion, owner area, effort and the external dependency. Source audits are cited inside the record entries and in the per-step `source`.

### CP-1 — Restore a truthful green baseline at the current HEAD (audit→HEAD delta)

- **Capabilities:** 11, 26, 28, 36, 37
- **Why it gates:** Audit D at c6b88732 found the blocking L0 legacy-brand guard exit 1 and 7 tests failing on stale v3-client pins (5 Help + 2 QA01), with the last green L4 20 commits earlier (6287effa). Post-audit commits refreshed the pins (now 7e6430b4… / 2,973,482 B / 35,363 lines = current v3-client) and added allowlist BG-476..478, but at f35ef036 the brand guard STILL exits 1 with 36 unallowed findings in 7 files (all new capability-gap audit docs), and no L4 has run at f35ef036.
- **Exit criterion:** brand guard exit 0 without weakening it; pin-refreshed suites re-run green; batched local L4 recorded at the delivered SHA; then deploy
- **Owner area:** Experience & UI platform; Brand & Design System (Lead integrator)
- **Effort (estimate):** S — ~1–2 days + one L4 run (~12 min historically)
- **External dependency:** none technical
- **Source:** D topGaps #1–2; D Verification log; postAuditHeadDelta

### CP-2 — Make authority default-on and isolation real

- **Capabilities:** 7, 12, 33
- **Why it gates:** Every autonomy expansion (planner, supervisor, workflow, event trigger, connector action) needs an enforceable policy boundary and a process/OS boundary. Unified boundary is default-off, authority is fragmented across five stores with no precedence table, policy changes have no audit/version history, and there is no OS sandbox (owner inherits host env).
- **Exit criterion:** fresh migrated DB with no flags → policy enforcement active; unapproved external/deploy/spend denied or requires_approval at admission, claim and pre-side-effect; policy mutations audited with immutable revisions; sentinel env secret never reaches a child; an allowed command cannot write outside its root or open a forbidden socket
- **Owner area:** Governance / runtime security; Execution runtime / platform security; Platform security
- **Effort (estimate):** L–XL — 8–15 + 15–30 + 10–20 engineer-days estimates (plus policy-audit quick wins)
- **External dependency:** founder decision on default-on and on local-trust boundary; macOS runner; Windows/mobile unavailable
- **Source:** B topActionableGaps G-B1, G-B2; B §7, §12, §33

### CP-3 — Enforce the independent evidence gate on completion, readiness and release

- **Capabilities:** 11
- **Why it gates:** A goal can be marked completed or a lifecycle candidate delivered without independent gate evidence, while the gate/dossier/qualification machinery already exists (evidenceGate 25 tests, verificationDossier 16 tests, qualificationRunner 30 tests). Without enforcement, every other capability's state-1/2 claim is unverifiable and self-approval is possible.
- **Exit criterion:** GoalService.complete precheck, lifecycle readiness/advance and release call evaluateEvidenceGate and block without evidence; same-actor verification rejected or a configured independent reviewer required; sealed-plan/dossier producer exists; reviewer bound to authenticated principal
- **Owner area:** Quality/verification authority
- **Effort (estimate):** L — 12–20 person-days (estimate)
- **External dependency:** human independent QA/acceptance and production attestation remain governance gates
- **Source:** A topGaps #1; A §11

### CP-4 — Supervised, fenced, observable execution core

- **Capabilities:** 8, 5, 24, 34, 32
- **Why it gates:** Supervision is advisory; the planner cannot decompose an objective or dispatch; checkpoint/replay is per-dispatch and the replay adapter is dead code; retry/fencing covers schedules only; there are no structured logs/request IDs/metrics/alerting. These share the DurablePromptScheduler + lease/fence/receipt seam and should be one programme, not five.
- **Exit criterion:** a typed supervisor decision drives an enforced scheduler action (block/cancel/requeue/reassign) with audit; planner produces a validated DAG from an objective and dispatches bound prompts; lifecycle replay exposed read-only; retries fenced/idempotent; request-ID JSON log + metrics live
- **Owner area:** Runtime reliability; Orchestration runtime + shall-product planning; Data recovery + runtime; Execution / scheduler reliability; Observability / diagnostics
- **Effort (estimate):** L–XL — 20–35 + 12–20 + 12–22 + 8–15 + 5–10 person-days estimates
- **External dependency:** none technical for local integration; second machine not available
- **Source:** A topGaps #2–5; B G-B4, G-B7; B §32, §34

### CP-5 — One cost authority and one routing source of truth

- **Capabilities:** 14, 13
- **Why it gates:** Prompt dispatch has no budget gate by default (both flags OFF), the Budget page 409s when the unified flag is on, there is no forecast, and cost ledgers disagree. Dispatch uses roleRouting while the V7 providerRouting inventory/policy/explain is planning-only; failoverRouting (34 tests) is never imported, so no automatic failover exists.
- **Exit criterion:** spending gate default-on by owner decision with flag-safe Budget UI, reservations/receipts/unknown quarantine and forecast from recorded usage; dispatch and explain use ONE routing core for the same inputs with the actual decision persisted on prompt_runs; bounded failover wired
- **Owner area:** Spending authority / cost governance; Model routing / provider integration
- **Effort (estimate):** L — 8–15 + 10–18 person-days estimates
- **External dependency:** owner decision for default-on spend gate; live provider credentials/invoice ingestion not available locally
- **Source:** C topGaps #2–3; C §13, §14; C QW-03

### CP-6 — Release trust path: signed bundle updater + deployment history

- **Capabilities:** 25, 33
- **Why it gates:** The shipped content updater refuses a real .app; the app-bundle updater is an unwired ad-hoc prototype; update routes require SHALL_UPDATE_ROOT + injected signing trust (no default → 503); installed Dev/Stable are 20/19 commits behind audit HEAD; there is no deployment ledger.
- **Exit criterion:** signed/notarised bundle updater behind owner routes with crash journal + launch/health verification and rollback, plus deployment-history ledger recording every guarded deploy; OR update claims remain explicitly disabled and no release claim is made
- **Owner area:** Release / deployment / updater
- **Effort (estimate):** XL — 15–30 person-days + Apple signing lead time (estimate)
- **External dependency:** Apple Developer ID Application certificate + notarization credentials/network (D-05 deferred); owner release GO absent
- **Source:** C topGaps #1; C §25; C QW-06

### CP-7 — Ecosystem acceleration only after CP-2/CP-3 and the Agent Studio G1 gate

- **Capabilities:** 21, 18, 20, 17, 19, 22, 16, 15, 30
- **Why it gates:** Connector Hub has no MCP runtime and only hard-coded connectors (P0); automation is time-only; four overlapping agent models with no evaluation/activation lifecycle; Workflow Studio and Agent Factory are gated on V8.1 Agent Studio G1; Marketplace visibility is not enforced on reads; Visual Computer Control lacks desktop execution; Research is absent; Enterprise is founder-deferred.
- **Exit criterion:** MCP client runtime + generic connector contract; event→action triggers/inbound webhook + delivery retry; canonical agent model ADR + evaluation/activation lifecycle; marketplace visibility authz; then the P1 waves
- **Owner area:** Integrations / Connector Platform; Runtime Platform – Scheduling & Automation; Agent Studio / Workforce; Knowledge / Context Platform; Marketplace / Ecosystem; Runtime Platform – Preview/Computer Control
- **Effort (estimate):** XL — 4–8 weeks (connector/agent), 3–5 weeks (automation), 3–5 weeks (graph), 6–10 weeks (computer control), 8–14 weeks (research) estimates
- **External dependency:** Agent Studio G1 gate; MCP server packages/egress approval; Windows/mobile host unavailability; live-web egress approval; founder commercial NO-GO
- **Source:** E topGaps #1–5; E §15–§22, §30

---

## Top 10 P0/P1 immediate actionable gaps / quick wins

Ranked cross-cluster. These are the actions that unblock the most capability movement for the least dependent effort; all cite the audit they come from. Effort ranges are audit estimates, not measured durations.

### 1. IMM-01 — Re-establish a truthful green baseline at f35ef036: re-run pin-refreshed tests, clear the 36 brand-guard findings in the new audit docs, run batched local L4

- **Priority / kind:** P0 · quick win + cross-cutting gate
- **Capabilities:** 11, 26, 28, 36, 37
- **Owner area:** Experience & UI platform; Brand & Design System (Lead integrator)
- **Effort (estimate):** S — ~0.5–1 day test re-run + allowlist/doc fix; one L4 run (~12 min historically)
- **Dependencies:** None technical; pins/allowlist already refreshed in the audit→HEAD delta; Help human review remains separately blocked
- **First action:** Re-run the 6 pin-refreshed files + QA01 pair at f35ef036; add reviewed allowlist entries for the 7 new audit docs or reword them; run batched local L4 and record it
- **Acceptance / exit:** brand guard exit 0 without weakening it; no stale-pin failures; L4 recorded green at the delivered SHA; then deploy
- **Source:** D topGaps #1–2; D Verification log; postAuditHeadDelta

### 2. IMM-02 — Enforce the independent evidence gate on goal completion, lifecycle readiness and release; reject same-actor verification

- **Priority / kind:** P0 · critical gap
- **Capabilities:** 11
- **Owner area:** Quality/verification authority
- **Effort (estimate):** L — 12–20 person-days (estimate)
- **Dependencies:** evidenceGate, verificationDossier, lifecycleEvidenceAdapter, GoalService.complete, lifecycle readiness/release, authenticated principal binding
- **First action:** Call evaluateEvidenceGate from GoalService.complete precheck, lifecycle readiness/advance and release; add sealed-plan/dossier producer; reject same-actor verification now as a 1-day quick win
- **Acceptance / exit:** goal completion / lifecycle ready / delivery blocked without independent gate evidence; reviewer bound to an authenticated principal
- **Source:** A topGaps #1; A §11; D verification log

### 3. IMM-03 — Make the unified policy + boundary default-on, publish one precedence table and append-only policy audit/history

- **Priority / kind:** P0 · critical gap
- **Capabilities:** 7, 33
- **Owner area:** Governance / runtime security; Platform security
- **Effort (estimate):** 5–10 engineer-days for default-on boundary + 3–6 engineer-days for policy audit history (estimates)
- **Dependencies:** executionPolicy/executionBoundaryFacade; seeded default owner policy state; founder/lead decision; permissions/principalAuthorization
- **First action:** Seed an explicit default owner policy, make the unified policy+boundary default-on, publish one precedence table, append every policy mutation to audit_events with immutable revisions and a history API
- **Acceptance / exit:** fresh migrated DB, no env flags: /api/v1/v7/policy/status reports enforcement active; unapproved external/deploy/spend denied or requires_approval at admission, claim and pre-side-effect; tamper fails closed
- **Source:** B G-B1, G-B3; B §7

### 4. IMM-04 — Default the owner execution path to isolated env and add an OS-level sandbox (or explicitly accept the local-trusted-code boundary and deny untrusted code)

- **Priority / kind:** P0 · critical gap + quick win
- **Capabilities:** 12, 33
- **Owner area:** Execution runtime / platform security; Platform security
- **Effort (estimate):** XL — 15–30 engineer-days (estimate; OS sandbox cross-platform work dominates)
- **Dependencies:** executionEnvironment, codingAgent, worktrees; macOS runner; founder decision on local-trust boundary
- **First action:** Change app.js:6015/10610 to always 'isolated' (quick win, rerun v64-exec-env); then add the OS-level sandbox boundary and adversarial tests
- **Acceptance / exit:** sentinel env secret never reaches a child; an allowed command cannot write outside its root or open a forbidden socket; plugin subprocesses allow-listed
- **Source:** B G-B2; B §12; B QW-1

### 5. IMM-05 — Release trust path: decide signed-bundle posture, add deployment-history ledger, re-deploy Dev/Stable from a fresh L4 at HEAD

- **Priority / kind:** P0 · critical gap
- **Capabilities:** 25, 33
- **Owner area:** Release / deployment / updater
- **Effort (estimate):** XL — 15–30 engineer-days + Apple signing lead time (estimate); deployment ledger alone 1–2 days
- **Dependencies:** Apple Developer ID + notarization (D-05 deferred; no purchases/credentials now); updateSigningGate, updateCenter, guarded deploy scripts
- **First action:** Decide signed-bundle posture now; add deployment-history ledger and record current Dev/Stable deploys; re-deploy from fresh L4 at HEAD in parallel
- **Acceptance / exit:** temp-copy real .app updates via signed/notarized bundle with crash journal + rollback; deployment history records channel/commit/tree/L4 digest/operator; or update claims stay explicitly disabled
- **Source:** C topGaps #1; C §25; C QW-06 / QW-10

### 6. IMM-06 — Give the supervisor enforced actions: typed decision + cancel/requeue/reassign via DurablePromptScheduler (default OFF, audited)

- **Priority / kind:** P0 · critical gap
- **Capabilities:** 8
- **Owner area:** Runtime reliability
- **Effort (estimate):** XL — 20–35 person-days (estimate)
- **Dependencies:** runWatchdog, watchdogRecovery, watchdogRecoveryWiring, goalPromptWorker, scheduler leases, fencing receipts
- **First action:** Run a synthetic watchdog-admission trial (flag on, temp DB) proving stall→block→owner-ack→retry; then add the typed decision/enforced action
- **Acceptance / exit:** stalled/looped/failed autonomous runs are blocked/recovered by the scheduler with an auditable decision record and no duplicate side effects
- **Source:** A topGaps #2; A §8; A QW-4

### 7. IMM-07 — Unblock the Help release gate: assign named human reviewers for the 18 critical articles and add an owner-only in-app review UI/API

- **Priority / kind:** P0 · critical gap + external blocker
- **Capabilities:** 37
- **Owner area:** Documentation & Help
- **Effort (estimate):** 1–3 engineer-days pins/inventory/gate repair + 2–5 engineer-days in-app review UI (estimate) + external human review time
- **Dependencies:** 18 named human reviewers; help review store; helpRuntime/helpQuality/helpCenter/helpUiController; 206 pass Help tests
- **First action:** Assign the 18 named reviewers now; open owner-only in-app review API/UI; add per-article screenshots+alt text; never set reviewed:true without a named human decision
- **Acceptance / exit:** Help gate RED only because of genuine human review (structural blockers 0); 18/18 critical reviewed by named humans; review state visible
- **Source:** D topGaps #3; D §37; gates

### 8. IMM-08 — Activate the spending authority by default, make the Budget UI flag-safe, add forecast and reconcile duplicate cost ledgers

- **Priority / kind:** P1 · high-priority gap
- **Capabilities:** 14
- **Owner area:** Spending authority / cost governance
- **Effort (estimate):** L — 8–15 person-days (estimate)
- **Dependencies:** spendingAuthority, budgetLedger, spendingRuntime; owner-approved default-on decision; Budget UI; forecast from recorded usage kinds
- **First action:** Decide default-on; make Settings → Budget flag-safe against /api/v1/v7/spending/* (1–2 days); add forecast; reconcile/retire duplicate usage ledgers
- **Acceptance / exit:** flag ON: Budget UI shows status/budgets/reservations/receipts/unknown without 409 dead-ends; unbounded paid prompt blocked when enforcement ON; bounded request exactly one reservation
- **Source:** C topGaps #2; C §14; C QW-03

### 9. IMM-09 — One routing source of truth for dispatch+explain; wire bounded failoverRouting; join live health/credential state; stop stamping arbitrary deviceId

- **Priority / kind:** P1 · high-priority gap
- **Capabilities:** 13
- **Owner area:** Model routing / provider integration
- **Effort (estimate):** L — 10–18 person-days (estimate)
- **Dependencies:** roleRouting/roleSelection vs providerRouting; failover.js/failoverRouting.js (34 pure tests, never imported); provider health/credentials
- **First action:** Unify dispatch and explain on one core behind a flag, persist the actual decision on prompt_runs, wire failoverRouting on provider failure
- **Acceptance / exit:** dispatch and explain return the same decision for the same inputs; bounded failover on provider failure; deviceId null unless a real executor exists
- **Source:** C topGaps #3; C §13; C QW-04 / QW-09

### 10. IMM-10 — Connector Hub: land the MCP runtime contract on the existing OAuth/vault lifecycle; stop implying MCP support until then

- **Priority / kind:** P0 · critical gap
- **Capabilities:** 21
- **Owner area:** Integrations / Connector Platform (proposed)
- **Effort (estimate):** XL — 4–8 engineer-weeks (MCP + generic connector subset 4–6 weeks) (estimate)
- **Dependencies:** connection lifecycle + secure-store contract; local adapter allowlists; design decision; MCP server packages/egress approval; non-macOS vault
- **First action:** Land a design decision + stub MCP client contract (allowlisted server, tool schema, permission mapping) reusing connection lifecycle + vault; meanwhile reject the 'mcp' plugin type or hide it and add a catalog test
- **Acceptance / exit:** MCP servers allowlisted and consent-gated; tool schema/permission mapping; no arbitrary stdio commands; vault persists per platform; catalog does not imply missing support
- **Source:** E topGaps #1; E §21; E QW-03

### Top 10 cross-cluster quick wins (≤ ~2 days each)

Cheap, concrete, low-dependency actions from the audits. They do not replace the critical path but reduce risk and restore gate truth immediately. Full per-cluster quick-win lists follow later in this register.

| ID | Quick win | Cap | Owner area | Effort | Dependencies | Source |
|---|---|---|---|---|---|---|
| TQW-01 | Add Approvals + Mission Control to sidebarModel arrays and SIDEBAR_VIEW_IDS with activeCount===1 test | 26, 28 | Experience & UI platform | 1–2 days | sidebarModel.js, v3-client.js, sidebar tests | D quickWins #3; D topGaps #5 |
| TQW-02 | Reject same-actor goal verification (actorId === evidence.added_by) or require a configured independent reviewer; add gate status to progress | 11 | Quality/verification authority | 1 day | goals.js, evidenceGate.js | A quickWins #2 |
| TQW-03 | Expose read-only lifecycle replay through the existing lifecycleReplayAdapter behind GET /api/v1/v7/lifecycle/runs/:runId/replay | 24 | Data recovery + runtime | 1–2 days | lifecycleReplayAdapter.js (already written, unreferenced outside tests), lifecycleRuntime.js | A quickWins #1 |
| TQW-04 | Default the owner execution path to isolated env (legacy only if explicit) | 12 | Execution runtime / platform security | S | app.js:6015/10610, v64-exec-env tests, threat model doc | B QW-1 |
| TQW-05 | Append every policy mutation to audit_events with actor, seq, before/after sha256; keep immutable revisions; expose GET history | 7 | Governance / runtime security | S (3–6 pd for the full history slice) | executionPolicyRuntime.js, audit_events (no schema change needed for append) | B QW-2; B G-B3 |
| TQW-06 | Request ID + one JSON log line for mutations (redacted; no body); add a test | 32 | Observability / diagnostics | S–M | Hono middleware in app.js; no schema change | B QW-3 |
| TQW-07 | Unit-test the D-03 collector (updateSummary/deriveFields/appendSample; NOT_EXERCISED is not success); add npm script | 32 | Observability / diagnostics | S | operational-observation.mjs exports | B QW-4 |
| TQW-08 | Fail-closed compute worker token: verifyNodeToken returns false when worker_token_hash is null; add legacy rotation path and tests | 9 | Distributed compute / runtime platform | S — 0.5–1 pd | computeNetwork.js:77-84; migration 0046 backfill/rotation | C QW-01 |
| TQW-09 | Verify device request signatures on the local-runtime heartbeat route; align the device agent header/payload contract | 9 | Distributed compute / runtime platform | S–M — 2–4 pd | shall-remote verifyDeviceRequest/deviceAuth; scripts/shall-device-agent.mjs | C QW-02 |
| TQW-10 | Flag-safe Budget UI: when unified spending is enabled render /api/v1/v7/spending/* instead of calling legacy /v7/budget (409) | 14 | Spending authority / cost governance | S — 1–2 pd | v3-client.js Budget UI; app.js spending routes | C QW-03 |
| TQW-11 | Enforce server-derived marketplace visibility on reads; stop accepting body.owner; hidden-by-id → 404; add visibility tests | 22 | Marketplace / Ecosystem (proposed) | 0.5–1 day | marketplaceRoutes.js; shall-marketplace registry get/list/collections | E QW-01 |
| TQW-12 | Schedule the existing incremental context graph reindex via ScheduleService/ScheduleExecutor; surface lastIndexedAt + stale counts | 19 | Knowledge / Context Platform (proposed) | 2–4 days | contextGraph.index; ScheduleService; opt-in ScheduleExecutor | E QW-07 |
| TQW-13 | Honesty/copy quick wins: /research mode says no retrieval; reject or hide the 'mcp' plugin type; mark notification-plan API-only; label routing decide/explain planning-only | 15, 21, 26, 13 | Knowledge & Research; Integrations; Mission Control; Model routing | 15 min – 0.5 day each | v3-client.js copy; plugins manifest validation; docs | E QW-02 / QW-03; D quickWins #6; C QW-04 |
| TQW-14 | Remove the design-token conformance branch hardcode at v10-p101-design-token-conformance.test.js:738 and rebase light/dark palettes to Vanthor tokens; rerun live lane | 36 | Brand & Design System | 0.5–2 engineer-days (audit D estimate) | designSystemTokens.js, v3-style.css, brand/vanthor tokens | D topGaps #4; D quickWins #4 |
| TQW-15 | Wire or explicitly defer search/shortcut islands: universalSearchAdapter (983 lines, zero production importers), shortcuts.js (1,615 lines, zero client refs), 26 VIEW_META views missing from sidebar | 28 | Experience & UI platform | decision + 0–2 days | sidebarModel.js, universalSearchAdapter.js, shortcuts.js | D topGaps #5; D quickWins #6 |

---

## Reusable code inventory

Merged from all five audits (`reusableCode`/`existingCodeToReuse`), 58 entries, each retaining its cluster attribution. The same asset can appear from more than one cluster; the merged list keeps the audit wording for traceability. "do not rebuild" is the audits' shared instruction.

| ID | Cluster | Asset | Where | Reuse for / evidence |
|---|---|---|---|---|
| RU-A-01 | A | Goal lifecycle, immutable revisions, evidence, checkpoints, approvals, round guard | packages/shall-product/src/goals.js:1262-1370,1660-1695; packages/shall-store/migrations/0063_v65_goals.sql | Goal contract, hashing, audit/immutability pattern, HTTP use cases |
| RU-A-02 | A | Prompt queue + scheduler + goal worker | packages/shall-execute/src/scheduler.js; apps/local-runtime/src/promptQueueUseCases.js; goalPromptWorker.js:95-375 | Single execution/claim path any planner/supervisor action must call; recoverExpired at scheduler.js:457-505 |
| RU-A-03 | A | Run watchdog and durable recovery seam | packages/shall-execute/src/runWatchdog.js; apps/local-runtime/src/watchdogRecovery.js; watchdogRecoveryWiring.js | Deterministic decisions, fences, idempotent receipts, already used by goalPromptWorker |
| RU-A-04 | A | Evidence gate + dossier + lifecycle adapter | packages/shall-product/src/evidenceGate.js:513,796; verificationDossier.js:503,1018,1656; apps/local-runtime/src/lifecycleEvidenceAdapter.js:748,1096; v7QualificationWiring.js:150 | One gate to enforce; do not create another verification schema |
| RU-A-05 | A | Restore drills + isolated restore + replay | packages/shall-product/src/restoreDrill.js:638,2512; apps/local-runtime/src/isolatedRestoreService.js; v7RestoreWiring.js:69-71,1177-1218; executionReplay.js:45-90,902; lifecycleReplayAdapter.js | Verified restore path, evidence checks, read-only reconstruction; replay adapter is already written but unreferenced outside tests |
| RU-A-06 | A | Persistent memory/context/graph | packages/shall-product/src/memory.js:186,399-443; contextManager.js:434,739,1043; contextGraph.js:15,65; apps/local-runtime/src/contextPrompt.js:1-37 | Approval/trust gates, non-authoritative prompt wrapper, citation metadata, append-only versions |
| RU-A-07 | A | Model evolution + router champion consumption | packages/shall-product/src/modelEvolution.js:1-160; packages/shall-router/src/index.js:87-118; roleRouting.js:59-77; 0028_model_evolution.sql | Working closed loop for model selection; extend the pattern instead of inventing another learning store |
| RU-B-01 | B | Pure unified decision core | packages/shall-product/src/executionPolicy.js | 18/18 tests; deny > require_approval > allow, 8 boundaries, digest-bound approvals, fail-closed unknown facts. |
| RU-B-02 | B | Tamper-evident state envelope | apps/local-runtime/src/executionPolicyRuntime.js:348-397 | Adjacent workforce_settings row + sha256 + schema/version + seq; can become keyed/signed & append-audited. |
| RU-B-03 | B | Boundary facade | apps/local-runtime/src/executionBoundaryFacade.js | Composes policy + spending + egress; reuse for all sinks. |
| RU-B-04 | B | Permission modes & grants | packages/shall-product/src/permissions.js | Auto/manual/full_admin, TTL grants, one-shot manual proposals (4/4 tests). |
| RU-B-05 | B | RBAC/ABAC service | packages/shall-product/src/principalAuthorization.js | 15/15 tests; roles matrix, accessibleIds, list pagination filtering; feed membership predicate to evaluateExecution. |
| RU-B-06 | B | Schedule approval binding | packages/shall-product/src/scheduleApproval.js; scheduleExecutor.js:492-556 | Digest-bound, single-use, expiry recheck pattern to generalise. |
| RU-B-07 | B | S-03 retry/backoff pure functions | packages/shall-product/src/scheduleRetry.js | 21 tests (policy 6 + backoff 15); reuse for prompt queue/outbox; no new retry module. |
| RU-B-08 | B | Scheduler leases | packages/shall-execute/src/scheduler.js:1111-1330 | BEGIN IMMEDIATE claim, lease_owner condition, heartbeat, recoverExpired, per-project fairness. |
| RU-B-09 | B | Durable outbox | packages/shall-product/src/offlineOutbox.js | Outbox ordering/idempotency/reconciliation patterns + commandId. |
| RU-B-10 | B | Store / migration / backup | packages/shall-store/src/migrate.js; packages/shall-backup | Transactional migration, WAL+FK, encrypted backup, restore verify (ran 6 + 38 + 11 here). |
| RU-B-11 | B | Restore hardening | apps/local-runtime/src/isolatedRestoreService.js | F4 39-table hardening lists; epoch gating; reuse patterns for retention. |
| RU-B-12 | B | Diagnostics | packages/shall-product/src/runtimeDiagnostics.js (34/34) + health.js | Whitelisted serialization/size cap; use as log-field allowlist. |
| RU-B-13 | B | D-03 collector | scripts/local/operational-observation.mjs | 19-field sampler, NOT_EXERCISED honesty vocabulary, attentionSignals; add tests/wiring. |
| RU-B-14 | B | Security matrix harness | apps/local-runtime/test/v64-security-matrix.test.js | 11/11 tests pass; temp createApp, loopback IdP, owner/second/third probes, table snapshots; extend for default-on tests. |
| RU-B-15 | B | Resource controller | packages/shall-execute/src/resources.js | sampleResources + recommendConcurrency with pressure/disk/swap/thermal gates. |
| RU-B-16 | B | Local pipeline budgets | scripts/local/pipeline.mjs | L0-L4 plan/execute + budget env; add perf thresholds. |
| RU-B-17 | B | Owner-only auth gate | apps/local-runtime/src/app.js:2217-3616 | Already per-resource authorize + default-deny; extend coverage list. |
| RU-C-01 | C | packages/shall-product/src/computeNetwork.js | packages/shall-product/src/computeNetwork.js | Lease/token/claim/receipt state machine and audit_events idempotency (cnclaim_/cnreceipt_ id). Reuse as the contract layer for a real worker; do not build a second lease ledger. |
| RU-C-02 | C | packages/shall-device/src/index.js + packages/shall-remote/src/index.js (verifyDeviceRequest, deviceAuth) | packages/shall-device/src/index.js + packages/shall-remote/src/index.js (verifyDeviceRequest, deviceAuth) | Existing Ed25519 request-signature verification, one-time pairing tokens, fencing tokens, device policies; mount/bridge to local-runtime and fix agent header/signature contract. |
| RU-C-03 | C | packages/shall-product/src/spendingAuthority.js + budgetLedger.js + apps/local-runtime/src/spendingRuntime.js | packages/shall-product/src/spendingAuthority.js + budgetLedger.js + apps/local-runtime/src/spendingRuntime.js | Scope hierarchy, reservation/reconcile/unknown quarantine, billing permissions and receipt binding. Already runtime-wired behind a flag; add UI/forecast rather than reimplementing. |
| RU-C-04 | C | packages/shall-router/src/failover.js + failoverRouting.js | packages/shall-router/src/failover.js + failoverRouting.js | Pure failure classification/cooldown/recovery-probe policy with 34 tests. Wire into the provider failure path; do not invent a new failover rule set. |
| RU-C-05 | C | packages/shall-product/src/providerRouting.js + apps/local-runtime/src/providerRoutingExplain.js | packages/shall-product/src/providerRouting.js + apps/local-runtime/src/providerRoutingExplain.js | Deterministic capability/health/cost route decision and ranked/excluded explanation. Use as the one routing core for dispatch after unifying inputs. |
| RU-C-06 | C | packages/shall-product/src/integrationQueue.js + apps/local-runtime/src/lifecycleIntegration.js | packages/shall-product/src/integrationQueue.js + apps/local-runtime/src/lifecycleIntegration.js | Writer lease/CAS/ref-update/combined-check validation/conflict diagnostics and real local git adapter; extend candidate intake and revert rather than adding another queue. |
| RU-C-07 | C | scripts/local/pipeline.mjs + scripts/ci/run-budgeted-tests.mjs + scripts/local/security-scan.mjs | scripts/local/pipeline.mjs + scripts/ci/run-budgeted-tests.mjs + scripts/local/security-scan.mjs | L0-L4 driver with isolation, exit-3 semantics, budget wrapper and scan wrapper. Add report persistence/aggregation here; do not fork a new CI runner. |
| RU-C-08 | C | scripts/local/worktree-inventory.mjs + scripts/local/worktree-hygiene.mjs | scripts/local/worktree-inventory.mjs + scripts/local/worktree-hygiene.mjs | Safe plan/apply hygiene with evidence; add tests and scheduling. Reuse its low-IO inventory and privacy hash ids. |
| RU-C-09 | C | packages/shall-inference/src/runtimeManagement.js + apps/local-runtime/src/modelMarketplace.js + modelReleaseAdapter.js | packages/shall-inference/src/runtimeManagement.js + apps/local-runtime/src/modelMarketplace.js + modelReleaseAdapter.js | Loopback-only Ollama client, runtime probes, install/release logic; build benchmark API and unified inventory on top. |
| RU-C-10 | C | apps/local-runtime/src/updateSigningGate.js + packages/shall-product/src/updateSigning.js + releaseRoute/releaseProvenanceAdapter | apps/local-runtime/src/updateSigningGate.js + packages/shall-product/src/updateSigning.js + releaseRoute/releaseProvenanceAdapter | Fail-closed signing gate, provenance mapping and read-only provenance route; reuse for signed bundle updater and deployment history rather than new trust logic. |
| RU-C-11 | C | scripts/deploy-macos-dev.sh + scripts/local/deploy-macos-dev-helpers.mjs | scripts/deploy-macos-dev.sh + scripts/local/deploy-macos-dev-helpers.mjs | Guarded local deployment with backups/L4 evidence/health checks; add deployment-history recording here; keep --dry-run. |
| RU-C-12 | C | apps/local-runtime/src/providerRoutingExplain.js | apps/local-runtime/src/providerRoutingExplain.js | Bounded query parser + pure projection pattern for explain UIs; also candidate to explain the actual stored prompt routing decision. |
| RU-D-01 | D | packages/shall-product/src/missionControl.js | packages/shall-product/src/missionControl.js | pure deterministic builders + redaction, viewer-scope-safe, no I/O `evidence`: 2,141 lines; 34 pure tests pass |
| RU-D-02 | D | packages/shall-product/src/missionControlNotificationPlan.js + apps/local-runtime/src/missionControlNotificationPlanRoutes.js | packages/shall-product/src/missionControlNotificationPlan.js + apps/local-runtime/src/missionControlNotificationPlanRoutes.js | dedupe/semantic key, quiet hours, timezone-local digest, bounds, strict query parser, no writes `evidence`: 333 + 234 lines; 2 route tests pass |
| RU-D-03 | D | apps/local-runtime/src/v3-client.js renderApprovalsView (7608+), filters/redaction/confirm/polling | apps/local-runtime/src/v3-client.js renderApprovalsView (7608+), filters/redaction/confirm/polling | working dedicated view against existing API only; extract into module next `evidence`: 12 VM tests + fresh live pass (17 groups) |
| RU-D-04 | D | sidebarModel.js + experienceRoute.js | sidebarModel.js + experienceRoute.js | pure deep-frozen route-derived active state, no duplicate destinations, keyboard/mobile drawer helpers `evidence`: 1,431 + 1,192 lines; part of 107-test pass |
| RU-D-05 | D | apps/local-runtime/src/universalSearchAdapter.js | apps/local-runtime/src/universalSearchAdapter.js | read-only viewer/workspace-scoped redacted search with provenance and injected clock; SELECT-only checked `evidence`: 983 lines; its test file passes inside the 107-test group |
| RU-D-06 | D | apps/local-runtime/src/shortcuts.js | apps/local-runtime/src/shortcuts.js | conflict-aware command registry with portable Mod, scopes, overrides, stable command ids `evidence`: 1,615 lines; v62-shortcuts 30 tests pass |
| RU-D-07 | D | packages/shall-product/src/helpBundle.js, helpCenter.js, helpQuality.js, helpStaticRenderer.js, helpUiController.js, contextualHelp.js + scripts/help-review.mjs | packages/shall-product/src/helpBundle.js, helpCenter.js, helpQuality.js, helpStaticRenderer.js, helpUiController.js, contextualHelp.js + scripts/help-review.mjs | validated bundle, search, quality gate, static export, review state machine with hash binding and human-attestation guard `evidence`: 8,510 lines; 206 pass Help tests |
| RU-D-08 | D | scripts/branding/generate-brand-assets.mjs, check-legacy-branding.mjs, allowlist.json, apps/local-runtime/src/vanthorIdentity.js | scripts/branding/generate-brand-assets.mjs, check-legacy-branding.mjs, allowlist.json, apps/local-runtime/src/vanthorIdentity.js | deterministic original-geometry asset generation, fail-closed tracked-text guard, shell/About/packaging identity mapping `evidence`: 129 assets, ownerApproved manifest; 112 pass |
| RU-D-09 | D | packages/shall-product/src/godotReference*.js + gameStudio.js + gameBuilds.js | packages/shall-product/src/godotReference*.js + gameStudio.js + gameBuilds.js | real Godot 4.8 reference pipeline with query validation/parity tests, path-safe export, checkpointed builds `evidence`: 1,681 production lines; 20 pass incl. real Godot run |
| RU-D-10 | D | packages/shall-product/src/designStudio.js evaluateContrast/analyzeTokenContrast + designSystemTokens.js audit functions | packages/shall-product/src/designStudio.js evaluateContrast/analyzeTokenContrast + designSystemTokens.js audit functions | reusable contrast math and token audit core (palette data stale — reuse math, not old palette) `evidence`: used by v5-design-contrast-api / v10-p101 tests |
| RU-E-01 | E | ScheduleService + ScheduleExecutor + scheduleRetry + scheduleApproval | packages/shall-product/src/schedules.js; apps/local-runtime/src/scheduleExecutor.js; scheduleRetry.js; scheduleApproval.js | Cap 17 execution, Cap 18 event triggers, Cap 19 scheduled reindex, Cap 20 evaluation/activation gates, Cap 16 per-action approvals · `lines`: schedules.js:50-105,670,1761; scheduleExecutor.js:98,660; scheduleRetry.js:100,241,298,340 `evidence`: 129 pass across 12 schedule files |
| RU-E-02 | E | OfflineOutbox (durable command delivery) | packages/shall-product/src/offlineOutbox.js | Outbound webhook retry/backoff (Cap 18), connector event delivery, workflow step delivery · `lines`: 1-30, 88-101 `evidence`: not run this audit (existing tests offlineOutbox.test.js) |
| RU-E-03 | E | CollabService durable agent events | packages/shall-collab/src/index.js | Event vocabulary/correlation/causation/dedupe basis for triggers (Cap 18), workflow/agent event timeline · `lines`: 5-22, 38-68, 71-110 `evidence`: not run this audit |
| RU-E-04 | E | ContextGraphService + ContextQuality + ProjectDependencyGraph | packages/shall-product/src/contextGraph.js; contextQuality.js; projectDependencyGraph.js; apps/local-runtime/src/projectGraphAdapter.js | Cap 15 provenance/claim graph; Cap 17 node graph; knowledge unification · `lines`: contextGraph.js:65,140-177,296-340; projectDependencyGraph.js:888,1101,1380 `evidence`: 104 pass across 9 graph files |
| RU-E-05 | E | PreviewService browser control + capturePolicy/captureService consent | packages/shall-product/src/previews.js; capturePolicy.js; apps/local-runtime/src/captureService.js | Cap 16 browser automation baseline, Cap 15 retrieval evidence, Cap 22 sandboxed preview · `lines`: previews.js:107-167,169,355-391,450-467; capturePolicy.js:628,1475; captureService.js:139 `evidence`: 28 pass (previews+capturePolicy) + 42 pass runtime preview/capture batch |
| RU-E-06 | E | Agent Studio contracts (16 portable versioned entities) | packages/shall-agents/src/agentStudioContracts.js | Cap 17 workflow definitions, Cap 20 canonical agent/version/evaluation/deployment, Cap 22 install manifest, Cap 21 toolBinding schema · `lines`: 108-158, 619-816, 964-1115, 1646-1810, 1883-1914, 2141-2267 `evidence`: 28 contract tests within the 73-test agent batch |
| RU-E-07 | E | Auto Team DAG validators + Workforce versioned roles | packages/shall-product/src/autoTeam.js; packages/shall-workforce/src/index.js | Cap 17 DAG validation, Cap 20 templates/versions · `lines`: autoTeam.js:406,498,538,590,816; workforce/index.js:97-167 `evidence`: 73 pass across 6 agent/autoteam files |
| RU-E-08 | E | shall-plugins connection lifecycle + secure-store contract + local policy | packages/shall-plugins/src/connection-lifecycle.js; secure-store-contract.js; local-adapters.js | Cap 21 MCP and generic connectors' OAuth/credential handling; allowlist policy · `lines`: connection-lifecycle.js:811; secure-store-contract.js:134; local-adapters.js:61-89 `evidence`: 115 pass / 1 skipped across 11 plugin files |
| RU-E-09 | E | MarketplaceRegistry | packages/shall-marketplace/src/index.js | Cap 22 foundation, sharing workflows/agents/plugins · `lines`: 34-145 `evidence`: 15 pass across 3 marketplace files |
| RU-E-10 | E | PrincipalAuthorization + ResourceShareService + workspaceLifecycle + audit_events | packages/shall-product/src/principalAuthorization.js; resourceShares.js; workspaceLifecycle.js | Cap 30 authorization, all new capability route authz · `lines`: principalAuthorization.js:64-105,289; resourceShares.js:165 `evidence`: 85 pass across 8 enterprise files |
| RU-E-11 | E | Knowledge provenance fields + Challenger taxonomy | packages/shall-knowledge/src/index.js; packages/shall-product/src/challenger.js | Cap 15 citations/claims/contradiction model · `lines`: knowledge/index.js:34-58; challenger.js:6-8,62 `evidence`: 27 pass across knowledge+challenger+flow batch |
| RU-E-12 | E | ProactiveService fingerprint dedupe + webhook allowlist/HMAC | packages/shall-product/src/proactive.js; proactiveWebhook.js | Cap 18 dedupe/signature patterns, Cap 19 freshness/candidate findings · `lines`: proactive.js:1-16,46; proactiveWebhook.js:5-47 `evidence`: not run this audit |

---

## Duplication / consolidation list

Consolidation order derived from the audits' `duplicationRisks` / bottleneck findings. Each item names the capabilities it touches and the single action that removes the overlap.

### DUP-01 — Policy / approval authority · caps 7, 14, 18, 26

- **Duplicate / overlap:** permissions.js grants + permission_proposals; executionPolicy grants + approvals; generic approvals table; schedule_events consumption markers; goal_approvals; shall-policy PolicyEngine approvals/authorizeSpending. Two full_admin grant stores/semantics (permissions vs executionPolicy).
- **Risk if left:** No precedence rule: the same request can decide differently by path or bypass a layer; spending authorization delegates approver verification to the caller; no policy-change audit history.
- **Consolidation action:** Publish one precedence table and make legacy layers adapters into evaluateExecution; one digest-bound approval store; migrate/alias the second full_admin store; append policy mutations to audit_events.
- **Source:** B §7.2 duplicationRisks/bottlenecks; B G-B1

### DUP-02 — Plan representations · caps 5, 11, 24

- **Duplicate / overlap:** AutoTeam plan, lifecycle run plan, qualification plan, Goal acceptance plan (four plan shapes); autoTeam.schedulePlan overlaps scheduler concerns.
- **Risk if left:** Plan/evidence does not round-trip between stores; execution evidence lives elsewhere; approvals on one shape do not bind another.
- **Consolidation action:** One plan schema/reference; AutoTeam extends to bind Goals+prompts via DurablePromptScheduler; qualification/acceptance plans reference the same task identity.
- **Source:** A §5 duplicationRisks/bottlenecks; A §11

### DUP-03 — Memory / context / knowledge stores · caps 6, 19

- **Duplicate / overlap:** memory_entries; Context Manager KV state; knowledge_records; context_nodes/context_edges; ContextGraph vs ProjectDependencyGraph; ContextQuality alongside.
- **Risk if left:** Prompt sees only some stores; retrieval is lexical-only; agent/role scopes are labels; duplication and inconsistency; no shared cross-agent intelligence view or semantic retrieval; two disconnected graphs.
- **Consolidation action:** One prompt-context assembler behind ContextManager trust wrapper with citations/trust/dedupe; one graph facade over context + project-dependency graphs; add semantic retrieval only after evaluation.
- **Source:** A §6; E §19; A topGaps #4

### DUP-04 — Checkpoint / restore vocabulary · caps 24, 31, 34

- **Duplicate / overlap:** 'checkpoint' overloaded: dispatch checkpoint/fence/receipt (watchdogRecovery), encrypted backup, restore drill, execution replay; backup/restore formats differ.
- **Risk if left:** Owner cannot snapshot/rewind goals/prompts/plans/context/workspace; replay adapter is dead code; restore is isolated-only with no live activation path.
- **Consolidation action:** One versioned snapshot/rewind model (rewind-as-new-revision) over existing evidence/digest/restore patterns; expose lifecycleReplayAdapter read-only; consolidate backup formats.
- **Source:** A §24 rationale/missing; A topGaps #5

### DUP-05 — Cost / usage ledgers · caps 14, 29

- **Duplicate / overlap:** SpendingAuthority receipts; outcomeEconomics usage; game-studio monthly budgets/cost events; /api/v1/cost cloud AWS forecast.
- **Risk if left:** Totals disagree; forecast cannot be trusted; unknown/unpriced handling differs per ledger.
- **Consolidation action:** Reconcile and retire duplicate ledgers into SpendingAuthority receipts; forecast only from recorded usage kinds; keep game-studio budget as a scoped budget, not a parallel ledger.
- **Source:** C §14 duplicationRisks; C topGaps #2

### DUP-06 — Model routing cores / failover · caps 13, 27

- **Duplicate / overlap:** roleRouting/roleSelection + routing_prefs (used by dispatch) vs V7 providerRouting inventory/policy/decide/explain (planning-only); failover.js/failoverRouting.js (34 tests) never imported; adaptiveRoutingScorecards has no production consumer.
- **Risk if left:** Dispatch and explain can disagree; no automatic failover despite tested policy; static capability tables not probed; arbitrary online remote device stamped as deviceId.
- **Consolidation action:** One routing core for dispatch+explain; persist actual decision on prompt_runs; wire failoverRouting with bounded attempts; deviceId null unless executed.
- **Source:** C §13; C topGaps #3; A §27

### DUP-07 — Device vs compute registries · caps 9

- **Duplicate / overlap:** DeviceService (pairing/heartbeat/fencing for remote-control devices) and ComputeNetworkService (nodes/leases/claims/receipts) both expose lease/heartbeat vocabulary with no shared id or FK.
- **Risk if left:** Two unrelated trust/capacity models; Ed25519 request auth is not mounted on local-runtime device routes and the device agent signs a different payload than verifyDeviceRequest expects; a null worker_token_hash node is fail-open.
- **Consolidation action:** One trust/capacity model or an explicit mapping; mount verifyDeviceRequest; fail-closed node tokens with rotation and expiry.
- **Source:** C §9 securityImplications; C QW-01/QW-02

### DUP-08 — Retry / backoff helpers · caps 18, 34, 32

- **Duplicate / overlap:** scheduleRetry.js retry/backoff policy (21 tests) vs offlineOutbox backoff; proactiveWebhook outbound has no retry/backoff.
- **Risk if left:** Three behaviours for one concern; outbound webhook loses delivery on transient failure; prompt queue has manual retry only.
- **Consolidation action:** Reuse one retry/backoff helper (scheduleRetry) for prompt queue, outbox and webhook; pipe webhook failures through OfflineOutbox or bounded retry with next-attempt persistence.
- **Source:** B §7; E §18; E QW-06

### DUP-09 — Agent identity models · caps 20, 17

- **Duplicate / overlap:** AgentOrg agent_definitions; Workforce agent_roles (versioned); AutoTeam team plans/agents; Agent Studio contracts (16 portable versioned entities, pure and unwired).
- **Risk if left:** Agent identities/permissions live in four incompatible stores; adding a fifth model or UI first would cement drift; no canonical identity, evaluation runner or activation lifecycle.
- **Consolidation action:** ADR declaring Agent Studio contracts canonical; map AgentOrg/Workforce/AutoTeam to it with adapters and migration tests; run contract validators at AgentOrg/Workforce write boundaries (E QW-05).
- **Source:** E §20; E topGaps #3; E QW-05

### DUP-10 — Approval-facing UI surfaces · caps 26, 7, 18

- **Duplicate / overlap:** Action Required inbox; legacy v7-approvals-ui inbox block; dedicated Approvals view; read-only Mission Control runtime approvals + Night Shift ledger.
- **Risk if left:** Four places to look/decide; consumed approvals keep table status approved; revoked is not an API status; one canonical Approvals view should own decisions while others link.
- **Consolidation action:** One canonical Approvals view owning decisions; other surfaces link to it; expose consumed/revoked/consumedAt in the list payload.
- **Source:** D §26 duplicationRisks; D topGaps #5

### DUP-11 — Workflow / team contract validators · caps 17, 20

- **Duplicate / overlap:** Pure Agent Studio workflow/team validators (unwired); AutoTeam plan DAG helpers; shall-flow stage state machine.
- **Risk if left:** Three validators with no runtime consumer; Workflow Studio has no definition CRUD, builder, dry-run, versioning or execution history.
- **Consolidation action:** Build Workflow Studio on the Agent Studio contracts + AutoTeam DAG helpers + existing scheduler; do not add another workflow validator.
- **Source:** E §17; E topGaps #2

### DUP-12 — Git integration / hygiene scripts · caps 10, 38

- **Duplicate / overlap:** integrationQueue + lifecycleIntegration (real local queue); worktree-inventory/hygiene scripts; pr-train (GitHub-dependent, dormant); worktree.mjs.
- **Risk if left:** pr-train is GitHub-dependent and dormant local-first; hygiene is manual/untested; integrated candidates cannot be rolled back; queue is owner-API-only with no UI.
- **Consolidation action:** Extend integrationQueue/lifecycleIntegration for candidate intake/revert and UI; schedule tested worktree hygiene; keep pr-train manual-only behind owner request.
- **Source:** C §10; C topGaps #5; C QW-05

### DUP-13 — Marketplace naming · caps 22, 23

- **Duplicate / overlap:** modelMarketplace.js (curated Ollama model catalog) vs Vanthor asset Marketplace (registry behind SHALL_MARKETPLACE=1).
- **Risk if left:** Users conflate a model catalog with an asset registry that has no install flow; the flag-off asset Marketplace is presented as a marketplace.
- **Consolidation action:** Label clearly: 'Model catalog (Ollama)' vs 'Asset registry (Phase 1, registry only – no installs)'; prevent cross-navigation confusion.
- **Source:** E QW-08

### DUP-14 — 'Sandbox' naming · caps 12

- **Duplicate / overlap:** sandboxWalkthrough onboarding state machine called 'sandbox' vs real execution isolation that does not exist (no OS sandbox primitive).
- **Risk if left:** Onboarding language implies containment that is absent; 23/23 sandboxWalkthrough tests are onboarding only, NOT isolation.
- **Consolidation action:** Rename to 'safe onboarding walkthrough'; keep 'sandbox' for real OS containment only; update docs/labels.
- **Source:** B QW-10; B §12 testCoverage

### DUP-15 — Local CI / reporting runners · caps 38

- **Duplicate / overlap:** scripts/local/pipeline.mjs L0–L4 driver + scripts/ci/run-budgeted-tests + GitHub workflows; no report persistence/aggregation.
- **Risk if left:** Forking another runner would duplicate exit-3 semantics and budgets; pipeline JSON is transient; no p50/p95 or failure-name aggregation; no caching.
- **Consolidation action:** Add report persistence/metrics/caching to the existing pipeline, not a new runner; GitHub Actions stays manual-only.
- **Source:** C §38; C QW-07

### DUP-16 — Model unload logic · caps 23

- **Duplicate / overlap:** Direct route unload logic, modelReleaseAdapter, v7 hardware unload path.
- **Risk if left:** Three unload paths with different ownership flags; power-aware unload is opt-in behind multiple flags and macOS-specific pmset probe, default OFF; not connected to compute selection.
- **Consolidation action:** One runtime lifecycle owner (runtimeManagement) with one opt-in power-aware policy; dedupe unload handlers.
- **Source:** C §23 duplicationRisks/bottlenecks

### DUP-17 — Search / shortcut / sidebar islands · caps 28, 26

- **Duplicate / overlap:** universalSearchAdapter.js (983 lines, zero production importers); shortcuts.js (1,615 lines, zero client/shell refs); sidebarModel SIDEBAR_VIEW_IDS 23 of 49 VIEW_META views (Approvals, Home, Settings, Remote, Compute, Missions absent); no /api/v1/search.
- **Risk if left:** Built/tested features are unreachable; Approvals has no sidebar destination; each UI edit invalidates hash pins in >=6 test files (35,363-line / 2.97 MB v3-client.js monolith).
- **Consolidation action:** Add the missing views to sidebarModel with active-state tests; decide-and-wire or explicitly defer universalSearchAdapter and shortcuts.js; record notification-plan API-only until a consumer exists.
- **Source:** D topGaps #5; D quickWins #3, #6

### DUP-18 — Verification schemas · caps 11, 24

- **Duplicate / overlap:** evidenceGate, verificationDossier (10 areas), qualificationRunner, faultLab, lifecycleEvidenceAdapter, v7QualificationWiring.
- **Risk if left:** One gate exists but is not enforced; a fourth verification schema would fragment evidence further; workflow refs are inert.
- **Consolidation action:** Enforce the existing evidenceGate/dossier as the one verification authority (do not create another schema); bind lifecycle evidence to it.
- **Source:** A §11; A reusableCode

### DUP-19 — Duplicate 'policy' / 'permission' engines in practice · caps 7, 33

- **Duplicate / overlap:** shall-policy PolicyEngine + ApprovalService vs shall-product executionPolicy + permissions + principalAuthorization + scheduleApproval; egressPolicy separate.
- **Risk if left:** Unkeyed SHA-256 state hash is corruption evidence, not authenticity against a DB writer; policy default-off; every enforced boundary re-parses+hashes whole state JSON.
- **Consolidation action:** Make executionPolicy the one decision core; policy engine/approvals become adapters; keyed/signed state + append-only audit; cache parsed state safely.
- **Source:** B §7; B §7.2

### DUP-20 — Deployment paths · caps 25

- **Duplicate / overlap:** scripts/shall-updates.mjs content updater (refuses app bundles) vs scripts/app-bundle-updater.mjs prototype vs deploy-macos-dev.sh / install/package scripts; workflow update routes.
- **Risk if left:** All refuse or are unwired for real .app bundles; no crash journal/notarization; no deployment ledger; installed app is older than HEAD.
- **Consolidation action:** One signed-bundle path behind owner routes reusing updateSigningGate/updateSigning/releaseRoute; one deployment ledger; keep content updater for what it supports.
- **Source:** C §25; C topGaps #1

---

## Genuine external blockers

Only items that cannot be closed by local code/tests. Founders' decisions are separated below as decision gates, not resource blockers.

### EXT-01 — Human review of Help content — 18 safety-critical articles, 30 total, need named human reviewers; 0 approved; agents may not set reviewed:true or pass human attestation.

- **Capabilities:** 37
- **What is blocked:** Help release gate and any 'reviewed' claim; state-1 Help
- **What can still proceed:** pins/inventory/gate repair, in-app review UI/API, article screenshots+alt text, structural gates (27/27 screens, 80/80 actions, 0 missing translations); human review can start now
- **Source:** D §37 External blockers; D gates; D topGaps #3; FOUNDER_DECISIONS D-02

### EXT-02 — Formal 14-day operational qualification has not started — 0 formal days. D-03 is development observation only; the formal 14-day qualifies only an identified stable candidate after requirements complete; never simulate days.

- **Capabilities:** 7, 26, 32, 33, 34
- **What is blocked:** every 'operationally verified' (state-1/state-2) claim; release qualification
- **What can still proceed:** code closure, local tests, development observation (3 samples/22.58 s baseline; fields NOT_EXERCISED: approval_enforcement, queue_persistence, agent_execution_reliability, goal_persistence, recovery_drill_outcomes; disk 95.64% used attention signal)
- **Source:** FOUNDER_DECISIONS D-03; B §32/§33 runtimeEvidence; C §38 operational baseline

### EXT-03 — Production signing / notarization deferred (D-05). No Developer ID Application identity, no TeamIdentifier, no notarization; ad-hoc signature only; owner decision on distribution signing absent; release GO absent.

- **Capabilities:** 25, 33, 36
- **What is blocked:** production / signed+notarized app-bundle update and distribution; trusted publisher signatures
- **What can still proceed:** signed-bundle updater architecture behind owner routes, deployment-history ledger, update-config persistence, allowlist/hashing verification without keys; keep ad-hoc clearly labelled not distribution-ready
- **Source:** FOUNDER_DECISIONS D-05; C §25 External blockers; B §33; D §36

### EXT-04 — Windows / mobile / native host availability — physical mobile and Windows hardware unavailable; Windows build network evidence missing; Windows/Linux native icon and credential-store checks unexercised; only Chromium viewport emulation (390×844) exists; macOS-host-only.

- **Capabilities:** 9, 12, 16, 21, 28, 29, 33, 35, 36, 38
- **What is blocked:** native Windows/mobile qualification; non-macOS persistent vault; OS-level sandbox cross-platform verification; physical device visual control
- **What can still proceed:** all macOS/localhost code and tests, fakes for platform branches, mobile responsive checks via viewport emulation; document unverified on other hosts
- **Source:** D §28/§36 External blockers; B §12/§33/§35; E §21; C §38

### EXT-05 — No second machine / second device for real multi-host remote execution proof; remote execution needs owner approval for cross-machine network/credentials; remote relay protocol unvalidated live.

- **Capabilities:** 9, 13
- **What is blocked:** real remote worker execution, failover/fencing proof across hosts, live provider/device routing
- **What can still proceed:** auth/coordinator hardening, token fail-closed fixes, in-memory/single-host lease tests, worker daemon + placement on this host
- **Source:** C §9 External blockers; C §13; C limits

### EXT-06 — macOS Keychain unlock / Keychain STOP — owner approval not given; the vault-dependent test is skipped and 5 Keychain tests are excluded; full macOS suite not rerun.

- **Capabilities:** 21, 33
- **What is blocked:** full macOS suite incl. temp-Keychain integration; Keychain vault live verification
- **What can still proceed:** credential vault contract with memory/file fakes; connection lifecycle tests (115 pass / 1 skip); everything except live Keychain
- **Source:** B §33; E §21 measuredTests; B limitations

### EXT-07 — macOS Screen Recording and Accessibility TCC prompts require a human 'Allow' on a signed app (D-04 manual lane); no remote desktop/VM automation authorised; live UI verification is a manual gate.

- **Capabilities:** 16, 28, 37
- **What is blocked:** native macOS desktop control executor and live visual verification; human/screen-reader accessibility acceptance
- **What can still proceed:** browser CDP control on allowlisted origins, consent state machine, fixture tests, screenshot capture; the human can grant TCC and run the manual lane
- **Source:** E §16 External blockers; D §28/§37 External blockers; FOUNDER_DECISIONS D-04

### EXT-08 — No live-web egress approval/budget for Autonomous Research; provider quota/credential policies apply to any research loop; live-web egress decision absent from founder decisions.

- **Capabilities:** 15
- **What is blocked:** any live retrieval/web research MVP; live provider-backed evaluation
- **What can still proceed:** spec + schema, fixture-only research loop on allowlisted/local content, deterministic offline tests, golden evaluation set; deny arbitrary URLs with audited policy error
- **Source:** E §15 External blockers; E §20 External blockers

### EXT-09 — No dedicated load-test machine; opt-in Chromium availability; dependency approval required for k6/autocannon (local OSS).

- **Capabilities:** 35
- **What is blocked:** reproducible load/endurance baseline at current SHA
- **What can still proceed:** perf targets/resources tests, worktree-bytes metric via D-03, local OSS harness once dependency approved
- **Source:** B §35 External blockers; B G-B8

### EXT-10 — Unity/Unreal are not installed or licensed; no paid providers per founder hard rule — engine parity intentionally limited; Windows/Android physical device unavailable.

- **Capabilities:** 29
- **What is blocked:** Unity/Unreal automation and device builds
- **What can still proceed:** Godot 4.8 path (installed here; real headless run passed), gameStudio/gameBuilds route work, UI/VM/E2E suite
- **Source:** D §29 External blockers

### EXT-11 — No cloud/hardware purchases or subscriptions authorised (D-04: 'No purchases/cloud/subscriptions'; D-05: 'No purchases, no production credentials requested now'); commercial release NO-GO (D-07); payment/KYC/tax/legal unavailable.

- **Capabilities:** 15, 25, 29, 30, 33, 35
- **What is blocked:** buying devices/cloud capacity, paid providers/models, Apple signing credentials, billing/payments, commercial enforcement
- **What can still proceed:** all local-first engineering, fixtures, local OSS, existing owner subscriptions; prepare precise founder requests for unavailable devices/interactions; defer commercial scope
- **Source:** FOUNDER_DECISIONS D-04, D-05, D-07; E §30; D §29

### EXT-12 — Founder/owner decision gates (not external resources): default-on unified policy & accepted local-trust boundary; W581 F2/F4 acceptance & backup passphrase handling; signed-bundle posture; Agent Studio G1 gate for workflow/agent runtime; Marketplace default-visibility/publish policy; notification-plan/UI and search/shortcut wire-or-defer.

- **Capabilities:** 7, 12, 17, 20, 22, 25, 26, 28, 31, 33
- **What is blocked:** choices that are policy, not code; audits explicitly flag them as decisions
- **What can still proceed:** implementation in branches/tests behind flags; be explicit where a decision is pending
- **Source:** B §7/§12/§31/§33; C §25; E §17/§20/§22; D §26

### Decision gates (owner/founder choices, not resource blockers)

| ID | Decision needed | Capabilities | Owner | Source |
|---|---|---|---|---|
| DEC-01 | Make the unified execution policy + boundary default-on and accept the local-trust boundary for auth-unconfigured local mode (or require auth). | 7, 12, 33 | Founder / Lead | B §7, §12, §33 |
| DEC-02 | Accept or reject W581 F2/F4 residuals and backup passphrase handling; choose retention/deletion policy. | 31, 33 | Founder / owner | B §31, §33 |
| DEC-03 | Signed-bundle distribution posture: obtain Apple Developer ID/notarization (D-05 deferred; purchases/credentials not authorised now) or keep the update feature explicitly disabled. | 25, 33 | Founder / owner | C §25; FOUNDER_DECISIONS D-05 |
| DEC-04 | Assign named accountable DRIs/owner areas (no CODEOWNERS at HEAD; owner areas are audit suggestions only). | 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38 | Lead | B limitations; E owner fields; audit owner fields |
| DEC-05 | Agent Studio contracts are canonical; pass the V8.1 Agent Studio G1 gate before Workflow Studio/Agent Factory runtime/UI. | 17, 20 | Founder / Lead | E §17, §20 External blockers |
| DEC-06 | Marketplace default visibility, auto-approval threshold and which project may publish to shared scope; trusted-publisher signature key decision. | 22 | Founder | E §22 External blockers |
| DEC-07 | Notification-plan: surface a read-only UI consumer or record API-only; universalSearchAdapter/shortcuts.js: wire or defer; sidebar placement for Approvals/Mission Control. | 26, 28 | Owner / Lead | D §26, §28; D quickWins #6 |
| DEC-08 | Authorise no purchases/cloud/subscriptions (D-04/D-05) — collect precise consolidated founder requests for unavailable devices, signing identity and paid providers; commercial release NO-GO (D-07). | 15, 25, 29, 30, 33, 35 | Founder | FOUNDER_DECISIONS D-04, D-05, D-07 |

---

## Quick wins by cluster A–E (decision / next actions)

Verbatim from each audit's own quickWins list; D-QW-1..7 are register convenience labels. Use these for the next scheduling decision per cluster; TQW-01..15 above is the cross-cluster pick.

### Cluster A — Orchestration & autonomy (6)

- **A-QW-1** — Expose read-only lifecycle replay via existing lifecycleReplayAdapter behind GET /api/v1/v7/lifecycle/runs/:runId/replay — *effort: 1-2 days*
- **A-QW-2** — Reject same-actor goal verification (actorId === evidence.added_by) or require configured independent reviewer for consequential criteria; add gate status to progress — *effort: 1 day*
- **A-QW-3** — Wrap memoryContextForProject injection in the ContextManager non-authoritative marker and add a test — *effort: 0.5 day*
- **A-QW-4** — Run synthetic watchdog-admission trial (flag on, temp DB) proving stall to block to owner-ack to retry; no default change — *effort: 1 day*
- **A-QW-5** — Export adaptiveRoutingScorecards and add read-only GET /api/v1/v7/routing/experiments using scorecardSqliteAdapter; autoSwitch false — *effort: 1-2 days*
- **A-QW-6** — Add cross-store context inventory/coverage report (counts only, no content) reusing context-quality route patterns — *effort: 1 day*

### Cluster B — Governance foundations (10)

- **QW-1** — Default the owner path to isolated env — *effort: S*. Change app.js:6015 and :10610 to always 'isolated' (legacy only explicit); rerun v64-exec-env; update docs/threat model.
- **QW-2** — Audit every policy mutation — *effort: S*. Wrap addRule/createGrant/createApproval/revoke/switchOwnerAccount/reset in executionPolicyRuntime.js to INSERT INTO audit_events (id, action, payload hash, seq). No schema change.
- **QW-3** — Request ID + one JSON log line for mutations — *effort: S-M*. Hono middleware sets x-request-id, logs {ts, requestId, method, path, status, durationMs} only (no body); add test.
- **QW-4** — Unit-test the D-03 collector — *effort: S*. updateSummary/deriveFields/appendSample are exported; test NOT_EXERCISED is not success and summary counts; add npm script local:observe.
- **QW-5** — Fix stale data-migration expectations for 0070/0071 — *effort: S*. 3 failing tests observed at HEAD compare an old migration list; product migrations succeed.
- **QW-6** — Show unified policy status in health/diagnostics — *effort: S*. Expose policyEnforcement inactive|active from v7Policy.status().
- **QW-7** — Publish route->gate coverage manifest — *effort: S*. Script enumerates app.<method>( routes and which have a boundary sink gate; add non-regression test.
- **QW-8** — Add migration checksum column + document 0068 gap — *effort: S-M*. schema_migrations.content_sha256 used at apply; note missing 0068 explicitly.
- **QW-9** — Fix plugin env to allow-list — *effort: S*. Replace localToolEnv denylist with SAFE_INHERIT_KEYS-style allow-list as in executionEnvironment.js.
- **QW-10** — Rename sandboxWalkthrough language to safe onboarding walkthrough — *effort: S*. Docs/labels only; avoids confusion with real sandbox.

### Cluster C — Compute, Git & platform (10)

- **QW-01** — [P1] Fail-closed compute worker token: verifyNodeToken must return false when worker_token_hash is null; add a rotation path for legacy rows and a test on heartbeat/lease acquire. — *effort: S (0.5-1 pd)* — files: packages/shall-product/src/computeNetwork.js:77-84
- **QW-02** — [P1] Device heartbeat trust: align scripts/shall-device-agent.mjs to send x-device-id + x-device-timestamp and sign method\npath\ntimestamp\nsha256(body); call verifyDeviceRequest on local-runtime device heartbeat route (or mount deviceAuth); add accept/reject/replay tests. — *effort: S-M (2-4 pd)* — files: apps/local-runtime/src/app.js:5631-5637, scripts/shall-device-agent.mjs:55-66, packages/shall-remote/src/index.js:33-77
- **QW-03** — [P1] Flag-safe Budget UI: when GET /v7/spending/status reports enabled or unified flag is on, render the unified spending status/budgets/reservations/receipts instead of calling legacy /v7/budget that returns 409. — *effort: S (1-2 pd)* — files: apps/local-runtime/src/v3-client.js:18564,18183-18250, apps/local-runtime/src/app.js:6876-6910
- **QW-04** — [P2] Label /api/v1/v7/routing/decide and /explain UI as planning-only (not used by dispatch) until unified; add one banner and a doc line; no behavioural change. — *effort: XS (0.5 pd)* — files: apps/local-runtime/src/v3-client.js:27929,27958, docs/implementation/workstreams/v7-routing-explain.md
- **QW-05** — [P1] Add temp-repo node:test for worktree-hygiene/inventory (plan only; temp apply; refuses dirty/unmerged/protected; branch refs preserved) and run hygiene --plan from the local observation loop. — *effort: S-M (2-3 pd)* — files: scripts/local/worktree-hygiene.mjs, scripts/local/worktree-inventory.mjs, scripts/local/operational-observation.mjs
- **QW-06** — [P1] Add deployment-history records starting with the current Dev 6287effa / Stable ece4f6b6 deploy: one JSON/table row (channel, commit, tree, L4 log sha, operator, timestamp, result); read API first. — *effort: S (1-2 pd)* — files: scripts/deploy-macos-dev.sh, apps/local-runtime/src/app.js
- **QW-07** — [P2] Add a small script that reads local pipeline JSON/L4 logs and prints/persists per-command p50/p95 and failure names; add npm script; no new runner. — *effort: S (1-2 pd)* — files: scripts/local/pipeline.mjs:387-475, scripts/local/README.md
- **QW-08** — [P2] Fix scripts/run-benchmarks.mjs to open the active dataDir (use DATA_DIR/brand config or --db) instead of cwd/data and accept --model; add a tiny fixture test for argument/path resolution. — *effort: S (1 pd)* — files: scripts/run-benchmarks.mjs:13-22
- **QW-09** — [P2] Set roleRouting local_model capacity.deviceId to null unless a real executor exists (or add an explicit executable:false flag); keeps status truthful until compute placement lands. — *effort: XS (0.5 pd)* — files: packages/shall-router/src/roleRouting.js:122-130
- **QW-10** — [P2] Re-deploy Dev and Stable from audited HEAD after a fresh local L4 with the existing guarded deploy script; verify tree equality and health; record L4 SHA. — *effort: S (same-day operational)* — files: scripts/deploy-macos-dev.sh, docs/implementation/CURRENT_CHECKPOINT.md

### Cluster D — Experience & brand (7)

- **D-QW-1** — Refresh the 6 stale-pin test files to 7e6430b4... / 2,973,482 (plus changed Help digests); turns 7 failing tests green and unblocks next L4
- **D-QW-2** — Brand guard: fix the 3 files / 19 occurrences (or reviewed allowlist entries); restore blocking L0 exit 0
- **D-QW-3** — Add Approvals to sidebarModel.js arrays + SIDEBAR_VIEW_IDS (e.g. work: { id: approvals, view: approvals, label: Approvals }); add activeCount===1 VM test
- **D-QW-4** — Remove branch hardcode at v10-p101-design-token-conformance.test.js:738; rebase COLOR_PALETTES light/dark to Vanthor inks + runtime surface mapping; run live lane
- **D-QW-5** — Rerun W761 browser lane (94 targets) after fixes so remaining 21 failures are fixed or classified
- **D-QW-6** — Record /api/v1/v7/notification-plan API-only until a consumer exists; mark universalSearchAdapter.js and shortcuts.js to-wire or deferred
- **D-QW-7** — Once deployed at HEAD capture installed-app screenshots for Approvals, Mission Control and Help review, light+dark+390px

### Cluster E — Ecosystem (8)

- **QW-01** — [cap 22] Enforce server-derived marketplace visibility on reads — *effort: 0.5-1 day* — marketplaceRoutes GET assets must build viewer from authContext+workspace (ignore query scope/scopeId); registry.get/list/collection reads accept viewer and 404 hidden; POST owner = actorFor only. Add private/project/workspace/shared visibility tests. — files: apps/local-runtime/src/marketplaceRoutes.js, packages/shall-marketplace/src/index.js
- **QW-02** — [cap 15] Make /research mode honest — *effort: 15 minutes* — Change MODE_HELP.research (v3-client.js:633) to state 'gathers existing local context only; no web retrieval, citations or freshness'; remove misleading 'summarizes' implication until engine exists. — files: apps/local-runtime/src/v3-client.js
- **QW-03** — [cap 21] Stop implying MCP support — *effort: 0.5 day* — Either reject 'mcp' plugin type in validatePluginManifest with a clear 'MCP runtime not available' error, or hide it from UI; add a catalog coverage test that records 0 MCP entries. — files: packages/shall-plugins/src/index.js, packages/shall-plugins/src/catalog.js
- **QW-04** — [cap 16] Make preview routes' owner-only rule explicit + gate agent use — *effort: 0.5 day* — Add an explicit /api/v1/previews* branch to authGateAuthorizeRequest (owner-only now), or call assertAgentCanOperate for agent actors when introduced; add a test asserting method/gate. Document that captureService dispatch has no executor. — files: apps/local-runtime/src/app.js, packages/shall-product/src/previews.js
- **QW-05** — [cap 20] Run Agent Studio contract validators at AgentOrg/Workforce write boundaries — *effort: 1-2 days* — Call validateAgentDefinition / validateToolBinding on AgentOrg.define and WorkforceService.createRole/updateRole inputs; port fields (scope, toolBinding) rather than pass-through unknown fields; reject inline secrets/absolute paths per contracts. — files: packages/shall-agents/src/index.js, packages/shall-workforce/src/index.js, packages/shall-agents/src/agentStudioContracts.js
- **QW-06** — [cap 18] Set tenant_id/user_id on proactive webhook audit rows + reuse retry helper — *effort: 0.5-2 days* — ProactiveWebhookDeliverer.#audit should accept tenant/user context (from proactive finding/project) and include them; pipe failures through OfflineOutbox or at least add bounded retry with next-attempt persistence. — files: packages/shall-product/src/proactiveWebhook.js
- **QW-07** — [cap 19] Schedule the existing incremental context graph reindex — *effort: 2-4 days* — Add an internal, owner-triggered schedule recipe (per active project or all) that calls contextGraph.index({projectId, mode:'incremental'}) on an interval using existing ScheduleService/ScheduleExecutor; surface lastIndexedAt and stale counts in summary. — files: apps/local-runtime/src/app.js, packages/shall-product/src/contextGraph.js, packages/shall-product/src/schedules.js
- **QW-08** — [cap 22] Rename/label modelMarketplace vs asset marketplace clearly — *effort: 1 hour* — In Settings Models vs Marketplace experience help strings label 'Model catalog (Ollama)' vs 'Asset registry (Phase 1, registry only - no installs)'; prevent cross-navigation confusion. — files: apps/local-runtime/src/v3-client.js, docs/implementation/workstreams/v8-shall-marketplace-phase1-status-2026-12-25.md

---

## Master capability table (34)

One row per capability, ids 5–38, each exactly once. State code/name follows the 1–12 taxonomy; priority is verbatim per-capability audit priority; wave is the normalized 0–5 ordinal (proposal in the record).

| ID | Capability | Cluster | State | Priority | Wave | Complexity | Effort (estimate) |
|---|---|---|---|---|---:|---|---|---|
| 5 | Intelligent Execution Planner | A | 4 — Partially implemented | P1 | 1 | L | 12–20 person-days (estimate, not measured) |
| 6 | Persistent Shared Intelligence/memory | A | 4 — Partially implemented | P1 | 2 | L | 15–25 person-days (estimate, not measured) |
| 7 | Agent Governance & Policy Engine | B | 5 — Implemented but architecturally inadequate | P0 | 1 | L | 8-15 engineer-days (estimate, not scheduled) |
| 8 | Autonomous Agent Supervisor | A | 4 — Partially implemented | P0 | 1 | XL | 20–35 person-days (estimate, not measured) |
| 9 | Distributed Compute Orchestrator | C | 4 — Partially implemented | P1 | 2 | XL | 25–45 person-days |
| 10 | Intelligent Git Orchestration | C | 4 — Partially implemented | P1 | 2 | L | 10–20 person-days |
| 11 | Independent Quality & Verification Engine | A | 3 — Implemented but not fully integrated | P0 | 1 | L | 12–20 person-days (estimate, not measured) |
| 12 | Secure Sandbox & Execution Isolation | B | 5 — Implemented but architecturally inadequate | P0 | 1 | XL | 15-30 engineer-days (estimate; OS sandbox cross-platform work dominates) |
| 13 | Intelligent Model Router | C | 4 — Partially implemented | P1 | 2 | L | 10–18 person-days |
| 14 | AI Cost Intelligence | C | 4 — Partially implemented | P1 | 1 | L | 8–15 person-days |
| 15 | Autonomous Research Engine | E | 9 — Missing entirely | P1 | 2 | XL | 8-14 engineer-weeks (estimate; spec + schema first, fixture-only MVP 3-5 weeks) |
| 16 | Visual Computer Control | E | 4 — Partially implemented | P1 | 1 | XL | 6-10 engineer-weeks for full closure (browser/agent-on-browser subset 2-3 weeks; native macOS desktop executor 3-5 weeks) |
| 17 | Workflow Studio | E | 8 — Planned but not implemented | P1 | 4 | XL | 8-12 engineer-weeks for builder + runtime (service/dry-run/execution MVP 3-5 weeks) |
| 18 | Event-Driven Automation | E | 4 — Partially implemented | P0 | 1 | L | 3-5 engineer-weeks (event-trigger layer + inbound webhook + webhook retry; estimates) |
| 19 | Knowledge Graph | E | 4 — Partially implemented | P1 | 1 | L | 3-5 engineer-weeks (estimate; scheduled reindex + source extension first 1.5-2 weeks) |
| 20 | Agent Factory | E | 4 — Partially implemented | P0 | 4 | L | 4-8 engineer-weeks (canonical model + lifecycle MVP 3-5 weeks; evaluation runner + marketplace later) |
| 21 | Universal Connector Hub | E | 4 — Partially implemented | P0 | 1 | L | 4-8 engineer-weeks (MCP + generic connector subset 4-6 weeks) |
| 22 | Vanthor Marketplace | E | 4 — Partially implemented | P1 | 1 | L | 4-6 engineer-weeks (authz fix 2-3 days; install/integrity/compat MVP 3-4 weeks) |
| 23 | Self-Hosted AI Runtime | C | 4 — Partially implemented | P1 | 2 | L | 6–12 person-days |
| 24 | Checkpoint/Recovery & Time Travel | A | 4 — Partially implemented | P1 | 2 | L | 12–22 person-days (estimate, not measured) |
| 25 | Intelligent Deployment Engine | C | 7 — Implemented but unavailable in installed application | P0 | 1 | XL | 15–30 person-days + Apple signing lead time |
| 26 | Vanthor Mission Control | D | 3 — Implemented but not fully integrated | P1 | 1 | L | L — 3–6 engineer-days (estimate) |
| 27 | Self-Improvement Engine | A | 4 — Partially implemented | P2 | 3 | L | 10–18 person-days (estimate, not measured) |
| 28 | Unified Desktop / Mobile / Web / CLI experience | D | 3 — Implemented but not fully integrated | P1 | 0 | XL | XL — 8–15 engineer-days for P1 integration closure (estimate) |
| 29 | Game Studio & Creative Intelligence | D | 4 — Partially implemented | P2 | 2 | XL | 6–12 engineer-days for P1 closure (estimate); XL for Unity/Unreal automation |
| 30 | Enterprise Foundation | E | 4 — Partially implemented | P2 | 5 | XL | Bookkeeping/audit/role consolidation 1-2 weeks; SSO+SCIM 4-8 weeks; billing 6-12+ weeks (all estimates, founder-gated) |
| 31 | Data Architecture & Integrity | B | 4 — Partially implemented | P1 | 2 | L | 8-15 engineer-days |
| 32 | Observability & Operational Intelligence | B | 4 — Partially implemented | P1 | 2 | M | 5-10 engineer-days |
| 33 | Security & Privacy Hardening | B | 5 — Implemented but architecturally inadequate | P0 | 1 | L | 10-20 engineer-days (excludes certificate acquisition and third-party pentest) |
| 34 | Reliability & Distributed Execution Correctness | B | 4 — Partially implemented | P1 | 2 | L | 8-15 engineer-days |
| 35 | Performance & Resource Efficiency | B | 4 — Partially implemented | P2 | 3 | M | 4-8 engineer-days |
| 36 | Vanthor Branding & Design System | D | 3 — Implemented but not fully integrated | P0 | 0 | M | 0.5–2 engineer-days (estimate) |
| 37 | Documentation & Interactive Help | D | 4 — Partially implemented | P0 | 0 | L | 1–3 engineer-days for pins/inventory/gate repair + 2–5 engineer-days for in-app review UI (estimate); human review time external, not estimated |
| 38 | Local CI & Engineering Productivity | C | 4 — Partially implemented | P2 | 3 | M | 5–10 person-days |

Cross-check: 34 rows; ids 5–38 with no gaps or duplicates; states 3×4, 4×24, 5×3, 7×1, 8×1, 9×1; priority P0×11, P1×18, P2×5; wave 0×3, 1×14, 2×11, 3×3, 4×2, 5×1.

---

## Capability records (5–38)

Full authoritative record per capability. Fields are audit-derived; the register only adds the condensed purpose, the wave ordinal, the complexity code normalization and `postAuditHeadNote`. Additional unstructured audit detail (feature flags, persistence schema, sub-states, components) is preserved in the JSON record under `additionalDetail`.

### 5 · Intelligent Execution Planner

| Field | Value |
|---|---|
| ID / name | **5 — Intelligent Execution Planner** |
| Cluster | A — Orchestration & autonomy |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P1** |
| Wave | 1 — *audit proposal:* Wave 1 (Phase Zero follow-up; proposed 2026-12-27 to 2027-01-03) |
| Milestone | Not separately named by Audit A; the wave proposal stands as the milestone. |
| Module / repo | packages/shall-product/src/autoTeam.js; apps/local-runtime/src/v7RoutingTeamRuntime.js; apps/local-runtime/src/lifecycleRuntime.js; apps/local-runtime/src/lifecycleIntegration.js |
| Owner area | Orchestration runtime + shall-product planning — V7 B3 Auto Team planning; V7.1 P0-01 lifecycle; V7.1 P0-05 integration queue |
| Dependencies | Workspace team config in workforce_settings; Registered agents; Permission and ownership records; GoalService; DurablePromptScheduler; Lifecycle run/evidence records |
| Complexity | **L** |
| Effort estimate range | 12–20 person-days (estimate, not measured) |
| External blockers | — |
| Audit source | `docs/implementation/capability-gap-2026-12-25/A-orchestration.md` § “5. Intelligent Execution Planner” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Turn captured intent/goals into a bounded plan of roles, tasks, dependencies and concurrency that actually drives execution. Engineering: deterministic objective-to-plan-to-wave scheduling, validation, ownership/handoff, progress and replanning.

**State rationale (audit, 4 — Partially implemented):** AutoTeam has a deterministic plan data model, validation, dependency graph, wave scheduler, ownership and handoff records, all routed. It is not an intelligent planner: buildTeamPlan requires a non-empty caller-supplied tasks array (autoTeam.js:613); there is no objective decomposition, no cost/ability inference, and no execution consumer.

**Primary source files:**

- `packages/shall-product/src/autoTeam.js: 406-576,590-656,848-976,1199-1348,1415-1613 — Dependency/plan validation; buildTeamPlan (tasks required); deterministic wave schedule; handoff; independent review state.`
- `packages/shall-product/src/autoTeam.js: 124-137 — Default planning envelope is read-only, zero-spend, no-delegation and explicitly not an execution authorization.`
- `apps/local-runtime/src/v7RoutingTeamRuntime.js: 10-18,62-64,951-993,1061-1100 — Team runtime: plans NEVER dispatch; KV state keys; createPlan calls buildTeamPlan; activate/schedule.`
- `apps/local-runtime/src/app.js: 9938-9981 — Owner-gated /api/v1/v7/team/plans and review/handoff routes.`
- `apps/local-runtime/src/lifecycleRuntime.js: 1-31 — Separate durable lifecycle run/plan record.`
- `apps/local-runtime/src/lifecycleIntegration.js: 1-28 — Real local git integration/queue for lifecycle candidates, not fed by AutoTeam.`

**Test / evidence summary — measured-audit-executed:** Audit A executed 43 tests across 2 reported group(s) for this capability: 43 pass, 0 fail, 0 skipped. Shared suites are included where the audit lists them (not additive across capabilities); counts are node:test TAP totals, not a coverage percentage.

- Counts copied from audit: tests **43**, pass **43**, fail **0**, skipped **0**.
- Label: MEASURED — node:test executed by Audit A at its worktree HEAD c6b88732 (runtime groups via temporary /tmp resolver shim); NOT re-run by this register
- Audit-listed groups / notes:
  - packages/shall-product/test/autoTeam.test.js: 19 tests / 19 pass / 0 fail / 0 skipped
  - apps/local-runtime/test/v7-routing-team-wiring.test.js, apps/local-runtime/test/v10-b3-autoteam-explain.test.js, apps/local-runtime/test/v65-goals-lifecycle.test.js, apps/local-runtime/test/v7-p001-lifecycle.test.js: 24 tests / 24 pass / 0 fail / 0 skipped (shared group: related goals/lifecycle/execution coverage)
- Not run / static caveat:
  - Full L4 at HEAD not run by Audit A (targeted tests only).
  - No coverage percentage claimed.
  - Opt-in flags were not behaviourally verified live; installed-app evidence is repository-recorded only.

**Runtime / installed evidence:**

- Automated tests only; backend source identical to installed Dev 6287effa
- Documented L4 at 6287effa: 6184 tests / 6014 pass / 0 fail / 170 skip
- No formal operational qualification (0 days); no evidence a real team plan drove real execution

**Security notes:**

- Safety is partly by non-integration; ownership tokens/grants are planning records only and no execution path enforces them
- A future dispatch adapter must authenticate task ownership, enforce the envelope and re-check permissions; never treat plan approval as execution authorization (autoTeam.js:124-127)
- issueHandoff redacts secret-looking values (autoTeam.js:1199+)

**Known critical defects:**

- No objective-to-task decomposition; buildTeamPlan throws plan/tasks-required without tasks
- schedulePlan returns waves but does not schedule
- No assignment-to-worker binding, no plan-to-goal/prompt linkage, no actual progress/settlement/retry/replan path
- Workflow refs are inert; plan ownership is not consumed by execution

**Missing functionality:**

- Objective decomposition
- Effort/cost/resource-aware estimation
- Real capability/availability matching
- Dispatch through DurablePromptScheduler/GoalService
- Execution progress readback and failure-driven replan
- Delegation/swarm and review/verification completion loop

**Duplication risks:**

- Four plan representations already exist: AutoTeam plan, lifecycle run plan, qualification plan, Goal acceptance plan
- autoTeam.schedulePlan overlaps pure scheduling concerns; dispatch must stay through DurablePromptScheduler

**Bottlenecks:**

- Whole team document rewritten as one JSON KV row under a single SQLite writer
- No cross-process lock/CAS; synchronous validation in HTTP; embedded plan history only; execution evidence in another store

**Remediation recommendation:**

- extend: Extend AutoTeam + lifecycle with a validated plan compiler, bound Goal+prompt tasks for ready waves, scheduler progress writeback/replan, and an owner-approved envelope/idempotent dispatch adapter. Reuse existing validateDependencyGraph/schedulePlan and DurablePromptScheduler.

**Acceptance criteria:**

- Goal/objective with zero supplied tasks produces a validated DAG
- Plan dispatch creates exactly one bound prompt+goal per ready task respecting maxParallel, role/owner caps and allowed files
- Owner envelope enforced; progress/settlement/replan written back
- Restart/replay creates no duplicate execution; planning-only wording removed only after this passes

**Required validation:**

- Unit: cycles, determinism, role caps, shared-write exclusion, secret redaction
- Integration: real HTTP + temp SQLite + scheduler, authorize/deny, crash-restart duplicate check, malformed/oversize plan, scheduler fault

---

### 6 · Persistent Shared Intelligence/memory

| Field | Value |
|---|---|
| ID / name | **6 — Persistent Shared Intelligence/memory** |
| Cluster | A — Orchestration & autonomy |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* Wave 2 (proposed 2026-12-29 to 2027-01-06) |
| Milestone | Not separately named by Audit A; the wave proposal stands as the milestone. |
| Module / repo | packages/shall-product/src/memory.js; packages/shall-product/src/contextManager.js; packages/shall-product/src/contextGraph.js; packages/shall-product/src/contextQuality.js; packages/shall-knowledge/src/index.js; packages/shall-knowledge/src/governance.js; apps/local-runtime/src/contextPrompt.js; apps/local-runtime/src/v7ContextBackup.js; apps/local-runtime/src/contextQualityAdapter.js; apps/local-runtime/src/contextGovernanceDiagnostics.js |
| Owner area | Context/memory runtime + shall-product + shall-knowledge — V7 C3 Context Manager; V7 C4 encrypted backup; V7.1 P1-08 context quality; V5 memory/context graph; V6.4 memory session scoping |
| Dependencies | SQLite and workforce_settings; Project/workspace ACL and session principal; Owner approval state; prompt_runs.metadata_json; Token budget; Knowledge governance; Optional embedding model (not present) |
| Complexity | **L** |
| Effort estimate range | 15–25 person-days (estimate, not measured) |
| External blockers | — |
| Audit source | `docs/implementation/capability-gap-2026-12-25/A-orchestration.md` § “6. Persistent Shared Intelligence/memory” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Durable, scoped, shared preferences, decisions, knowledge and validated outcomes across sessions and agents. Engineering: provenance/approval-gated persistence, trust/scope enforcement, token-budget retrieval, safe prompt injection and conflict resolution.

**State rationale (audit, 4 — Partially implemented):** Four separate persisted stores exist with different schemas/gates: memory_entries, Context Manager KV state, knowledge_records, and context_nodes/context_edges. Retrieval is lexical only; there is no shared cross-agent intelligence view.

**Primary source files:**

- `packages/shall-product/src/memory.js: 186,399-404,406-443 — MemoryService; resolve shape; lexical all-terms retrieve with no semantic mode.`
- `packages/shall-product/src/contextManager.js: 24-70,434,739,1043,1482 — Layers/trust/scope vocabulary; approve; retrieve; factory.`
- `packages/shall-product/src/contextGraph.js: 15,65 — Literal case-insensitive substring boundary; graph service.`
- `apps/local-runtime/src/contextPrompt.js: 1-19,33-37 — Prompt bridge; 20-entry/1200-char/12000-total caps; non-authoritative markers.`
- `apps/local-runtime/src/app.js: 8408-8494,13918-14057,14114-14143,10334-10490,6171-6178,6303-6324,6420-6423,5840-5855 — Context/memory/graph/knowledge routes; prompt injection sites; memory injection helper.`
- `apps/local-runtime/src/v7ContextBackup.js: 45-47,17-21 — KV state key shall.v7Context.state.v1; unkeyed digest caveat.`
- `packages/shall-store/migrations/0023_personal_memory.sql: 5-45 — memory_entries and append-only memory_versions.`
- `packages/shall-store/migrations/0025_context_graph.sql: 5-28 — context_nodes and context_edges schema.`

**Test / evidence summary — measured-audit-executed:** Audit A executed 95 tests across 6 reported group(s) for this capability: 94 pass, 0 fail, 1 skipped. Shared suites are included where the audit lists them (not additive across capabilities); counts are node:test TAP totals, not a coverage percentage.

- Counts copied from audit: tests **95**, pass **94**, fail **0**, skipped **1**.
- Label: MEASURED — node:test executed by Audit A at its worktree HEAD c6b88732 (runtime groups via temporary /tmp resolver shim); NOT re-run by this register
- Audit-listed groups / notes:
  - packages/shall-product/test/memory.test.js: 7 tests / 7 pass / 0 fail / 0 skipped
  - packages/shall-product/test/contextManager.test.js: 24 tests / 24 pass / 0 fail / 0 skipped
  - packages/shall-product/test/contextGraph.test.js: 8 tests / 8 pass / 0 fail / 0 skipped
  - packages/shall-product/test/contextQuality.test.js: 18 tests / 18 pass / 0 fail / 0 skipped
  - apps/local-runtime/test/v5-memory-api.test.js, apps/local-runtime/test/v5-memory-integration.test.js, apps/local-runtime/test/v64-memory-scope.test.js, apps/local-runtime/test/v5-context-graph-api.test.js, apps/local-runtime/test/v7-context-prompt.test.js, apps/local-runtime/test/v7-context-backup-wiring.test.js, apps/local-runtime/test/v10-p108-context-quality-route-wired.test.js: 19 tests / 19 pass / 0 fail / 0 skipped
  - apps/local-runtime/test/v7-p108-context-quality-adapter.test.js, apps/local-runtime/test/v10-p108-context-quality-requirements.test.js, apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js: 19 tests / 18 pass / 0 fail / 1 skipped
- Not run / static caveat:
  - Full L4 at HEAD not run by Audit A (targeted tests only).
  - No coverage percentage claimed.
  - Opt-in flags were not behaviourally verified live; installed-app evidence is repository-recorded only.

**Runtime / installed evidence:**

- Automated tests only; backend source identical to installed Dev 6287effa
- Documented L4 at 6287effa; formal qualification days 0
- Tests use temp SQLite and a real local worker path

**Security notes:**

- Context Manager wraps injected text as NON-AUTHORITATIVE DATA and enforces trust/provenance/destination (contextPrompt.js:36-43; contextManager.js)
- memoryContextForProject prefixes plain lines with 'apply unless it conflicts...' (app.js:5847) without the non-authoritative wrapper
- memory.resolve selects every approved project row plus global_engineering (memory.js:399-404) without filtering agent/role/conversation scopes or session principal; scopes are labels, not resolution boundaries
- Unkeyed SHA-256 digests detect accidental corruption, not a MAC

**Known critical defects:**

- Lexical substring retrieval only; no cross-store conflict/supersession precedence
- knowledge_records never enter prompt context
- No semantic/vector index; memory.retrieve scans all rows
- No outcome-based writeback; context quality is diagnostics only
- Prompt injection duplicated at chat/coding/provider sites

**Missing functionality:**

- One retrieval/fusion service with citations, scores, dedupe
- Principal/agent/role-aware resolution and shared memory ACL
- Semantic/hybrid retrieval evaluated for recall
- Token-aware budgeting and conflict resolution
- Learning from verified outcomes; cross-store retention/expiry
- Context/memory conflict-review UI

**Duplication risks:**

- Four stores plus prompt_runs.metadata_json.contextInjection copy
- contextQuality/contextGovernanceDiagnostics re-derive provenance checks
- Memory/knowledge/context graph conceptually overlap; context backup state adds another KV copy

**Bottlenecks:**

- Single-process SQLite and whole-JSON workforce_settings writes
- Fixed char caps instead of token/model budgeting
- No vector index; multiple prompt injection sites invite drift
- Separate packages/contracts for memory vs knowledge

**Remediation recommendation:**

- consolidate+extend: One read-only prompt-context assembler over Memory + ContextManager + ContextGraph/Knowledge with citations/trust/dedupe/scope/principal checks and token budget; reuse ContextManager wrapper. Only then add semantic retrieval behind an evaluated flag. Do not add a fifth store.

**Acceptance criteria:**

- One prompt context envelope with citations/score/source/trust, deterministic ordering and token budget serves chat/coding/provider destinations
- Unapproved/revoked/cross-project/agent-scope entries never leak
- Same content from two stores dedupes; memory injection is non-authoritative-tagged; knowledge is explicitly retrievable
- Real end-to-end via prompt worker

**Required validation:**

- Scope/ACL adversarial tests; revoked/expired/tamper tests
- Prompt snapshot/golden tests; retrieval quality evaluation if embeddings added (no invented recall numbers)
- Token/latency budgets; migration/roundtrip; cross-store conflict cases

---

### 7 · Agent Governance & Policy Engine

| Field | Value |
|---|---|
| ID / name | **7 — Agent Governance & Policy Engine** |
| Cluster | B — Governance foundations |
| State | **5 — Implemented but architecturally inadequate** (audit label: implemented but architecturally inadequate) |
| Priority | **P0** |
| Wave | 1 — *audit proposal:* W1 - default-on authority (recommended, proposed) |
| Milestone | M1 - Governance & isolation hardening (recommended, proposed) |
| Module / repo | packages/shall-policy; packages/shall-product (permissions, executionPolicy, principalAuthorization, scheduleApproval); apps/local-runtime (executionPolicyRuntime, executionBoundaryFacade, v7PermissionAdminWiring, app, promptQueueOperations, goalPromptWorker, scheduleExecutor) |
| Owner area | Governance / runtime security — Local-runtime composition root apps/local-runtime/src/app.js + @shall/shall-product policy core. No CODEOWNERS at HEAD; suggested area = platform governance / runtime-security. |
| Dependencies | node:sqlite store; migrations 0001,0048,0050,0067; workforce_settings; audit_events; schedule_events; auth session/principal via accountMigration (auth configured) or bootstrap owner (legacy); shall-classification; scheduler prompt rows and execution contexts; owner policy routes require instance-owner principal |
| Complexity | **L** |
| Effort estimate range | 8-15 engineer-days (estimate, not scheduled) |
| External blockers | None technical for audit/versioning.; Founder/Lead decision on making policy default-on and on the accepted trust boundary for auth-unconfigured local mode.; No confirmed code owner (no CODEOWNERS). |
| Audit source | `docs/implementation/capability-gap-2026-12-25/B-governance-foundations.md` § “2. Capability 7 — Agent Governance & Policy Engine” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Let the owner delegate autonomy safely through deterministic, visible policy over spend, execution, changes and approvals. Engineering: one fail-closed decision at every execution boundary with digest-bound approvals and tamper-evident persisted state.

**State rationale (audit, 5 — Implemented but architecturally inadequate):** Strong pure/fixture core (18/18 executionPolicy tests, 24/24 boundary+permission matrix etc.) but the unified boundary is off by default and authority is split across five overlapping stores with no precedence table; no policy-change audit/version history. Nearest alternative 3: many pieces are wired, but the defect is architectural (default-off + fragmented authority), not just wiring.

**Primary source files:**

- `packages/shall-product/src/permissions.js:9-13 (modes), :38-80 (grants), :62-70 (resolvePromptPermission), :99-137 (proposals), :129 (claimManualProposal)`
- `packages/shall-product/src/executionPolicy.js:58 (version), :66 (boundaries), :192 (full-admin grantable actions), :649/:712 (issue/consume), :944 (evaluateExecution)`
- `packages/shall-product/src/principalAuthorization.js:82-102 (roles matrix / roleCan)`
- `packages/shall-policy/src/index.js:46-109 PolicyEngine, :140-208 ApprovalService`
- `packages/shall-product/src/scheduleApproval.js:1-34,130-232 (S-01 binding)`
- `apps/local-runtime/src/executionPolicyRuntime.js:17-19 (OFF default), :265, :348-397 (state hash), :458-530, :602-710`
- `apps/local-runtime/src/executionBoundaryFacade.js:135,237,254,296,312,403,521`
- `apps/local-runtime/src/app.js:887,893,5964-5978,6055,6294,8601-8646,10589`
- `apps/local-runtime/src/promptQueueOperations.js:235,313,341-374`
- `apps/local-runtime/src/goalPromptWorker.js:151-177`
- `apps/local-runtime/src/scheduleExecutor.js:492-556`
- `packages/shall-product/src/schedules.js:947,1340,1428,1452,1484,1530`

**Test / evidence summary — measured-audit-executed:** Audit B reported these executed groups for this capability: 133 test executions, 133 pass (shared suites appear in more than one capability and are NOT additive). Audit B cluster aggregate: 347 tests / 347 pass / 0 fail / 0 skipped, 31 files, 17,224.5 ms.

- Counts copied from audit: tests **133**, pass **133**, fail **0**, skipped **0** (shared suites; not additive across capabilities).
- Label: MEASURED — Audit B executed 347 tests at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - executionPolicy.test.js 18/18 pass
  - permissions.test.js 4/4 pass
  - principalAuthorization.test.js 15/15 pass
  - shall-policy policy.test.js + approvals.test.js 10/10 pass
  - v7-execution-boundary-facade + v7-p003-runtime-permission-matrix + v7-p003-permission-admin-safety + v6-permissions 24/24 pass
  - v7-schedule-run-now-approval + v7-schedule-grid-approval + v10-w745-schedule-owner-authz 31/31 pass
  - v7-schedule-retry-policy 6/6 + v7-schedule-retry-backoff 15/15 pass
  - v7-boundary-sink-coverage 10/10 pass (inside 17-test env+sink run)
- Not run / static caveat:
  - opt-in Chromium/UI suites
  - full L4 at HEAD
  - live OAuth / provider / model calls
- Operational evidence: D-03 baseline approval_enforcement=NOT_EXERCISED (0 approvals, 0 permission_events, 0 goal_approvals); agent_execution_reliability=NOT_EXERCISED (0 prompt_runs, 0 agent_events).

**Runtime / installed evidence:**

- Fresh in-memory sqlite DB at HEAD: 70 migrations -> 176 tables; approval/permission/policy tables present.
- Approval/policy fixture suites ran against real stores (347 aggregated tests pass).
- D-03 baseline at 1e87ea34: approval_enforcement NOT_EXERCISED; 0 approvals/permission events/goal approvals; not operational verification.
- No HTTP server/browser started in this audit.

**Security notes:**

- Fresh default instance has no unified policy enforcement until SHALL_V7_EXECUTION_POLICY=1 or state is persisted/tampered (isEnforced at executionPolicyRuntime.js:380).
- With auth unconfigured the legacy runtime treats loopback/origin-fence callers as bootstrap owner for many routes (app.js:1409,3662-3712,8509).
- State hash is unkeyed SHA-256: corruption evidence, not authenticity against a DB writer.
- auto permission resolves allowed:true with no boundary check (permissions.js:66-66).
- spending PolicyEngine.authorizeSpending delegates approver-authority verification to the caller (shall-policy/src/index.js:92).

**Known critical defects:**

- Unified boundary default-off: app.js:887/893 use === '1'; app.js:5964-5966 returns null unless v7Policy/v7Boundary isEnforced().
- Authority fragmented across permissions grants/proposals, executionPolicy grants/approvals, generic approvals, scheduleApproval consumption markers, goal_approvals and spending PolicyEngine; no precedence rule.
- No audit or version history for policy changes; saveDoc overwrites the single workforce_settings row (executionPolicyRuntime.js:371-378); seq only.
- No policy admin UI: 0 'v7/policy' occurrences in v3-client.js.
- No enumerated inventory proving all 847 app route declarations / 71 v7SinkGate call sites are covered.
- D-03 never exercised approval enforcement; no live HTTP policy evidence at HEAD.

**Missing functionality:**

- Default-on enforcement + seeded default owner policy state
- append-only policy revision history / rollback / diff
- policy-as-code bundle (only mutable DB state via HTTP)
- per-decision rationale history
- policy admin UI
- documented precedence and auth-unconfigured trust model

**Duplication risks:**

- Five overlapping permission/approval authorities: permissions.js grants+permission_proposals; executionPolicy grants+approvals; approvals table; schedule_events consumption markers; goal_approvals.
- Two different full_admin grant stores/semantics (permissions.js vs executionPolicy).
- Separate spending PolicyEngine (shall-policy) and separate scheduleRetry vs offlineOutbox backoff.

**Bottlenecks:**

- Every enforced boundary reads the whole state JSON and recomputes SHA-256 (admission, claim, pre-side-effect) -> repeated O(state) parse+hash.
- workforce_settings single row + SQLite single writer serialises policy mutations.
- Policy admin API-only.

**Remediation recommendation:**

- Make the unified policy + boundary default-on and seed an explicit default owner policy state.
- Define one precedence table and make legacy layers adapters into evaluateExecution.
- Append audit_events for every policy mutation and keep immutable revisions with history API.
- Expose policy enforcement status in health/diagnostics and add admin UI.
- Add an HTTP E2E matrix with the facade on across all eight boundaries.
- Publish a route->gate coverage manifest.

**Acceptance criteria:**

- Fresh migrated DB, no env flags: /api/v1/v7/policy/status reports enforcement active; an unapproved external/deploy/spend action is denied or requires_approval at admission, claim and pre-side-effect.
- Every policy mutation appends an audit event with actor, seq and before/after sha256; history endpoint returns prior states; tamper -> 503/fail closed.
- A single documented precedence table; an equivalence test shows the same request yields the same decision through permissions, execution policy and boundary.
- Full-Admin revocation aborts in-flight runs (existing test kept).
- No policy-mutating call succeeds from a signed-out/foreign session when auth is configured.

**Required validation:**

- Re-run the 18/4/15/10/24/31/6/15/10 suites + new HTTP E2E at real routes
- v7-boundary-sink-coverage and v64-security-matrix
- full L4 + pin/R01 refresh after merge

---

### 8 · Autonomous Agent Supervisor

| Field | Value |
|---|---|
| ID / name | **8 — Autonomous Agent Supervisor** |
| Cluster | A — Orchestration & autonomy |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P0** |
| Wave | 1 — *audit proposal:* Wave 1 (P0; proposed 2026-12-26 to 2026-12-31) |
| Milestone | Not separately named by Audit A; the wave proposal stands as the milestone. |
| Module / repo | packages/shall-execute/src/runWatchdog.js; packages/shall-execute/src/scheduler.js; packages/shall-product/src/promptSteer.js; packages/shall-product/src/scheduleRetry.js; apps/local-runtime/src/v7Runtime.js; apps/local-runtime/src/watchdogRecovery.js; apps/local-runtime/src/watchdogRecoveryWiring.js; apps/local-runtime/src/goalPromptWorker.js; apps/local-runtime/src/promptQueueUseCases.js; apps/local-runtime/src/promptSteerRuntime.js; apps/local-runtime/src/nightShiftExecutor.js; apps/local-runtime/src/v7Orchestration.js; apps/local-runtime/src/reliabilityDiagnostics.js; apps/local-runtime/src/recoveryDiagnostics.js |
| Owner area | Runtime reliability — V7 B4 run watchdog; V10 R05 watchdog recovery + queue steer; V7 C1 Night Shift executor; S-03 schedule retry; V7.1 P0-01 lifecycle admission |
| Dependencies | prompt_runs; DurablePromptScheduler; GoalService; Execution policy/boundary; Budget/spending; Stop control; Lifecycle admission; Approval state |
| Complexity | **XL** |
| Effort estimate range | 20–35 person-days (estimate, not measured) |
| External blockers | — |
| Audit source | `docs/implementation/capability-gap-2026-12-25/A-orchestration.md` § “8. Autonomous Agent Supervisor” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Keep autonomous work reliable by detecting stalls, loops and failures, recovering without duplicate side effects and escalating/stopping/reassigning. Engineering: observe runs, apply watchdog policy, gate admission, fence stale workers, retry, dispatch and expose auditable status.

**State rationale (audit, 4 — Partially implemented):** Real foundations exist (RunWatchdog, v7 observation + opt-in admission, durable checkpoint/fence/idempotent receipts on the goal prompt-worker boundary, prompt queue/scheduler/crash requeue, schedule retry, opt-in Night Shift executor). Supervision is advisory by default (v7Runtime.js:10-14); no kill/reassign consumer; no agent-level supervisor/delegation/swarm loop; auto-executors default OFF.

**Primary source files:**

- `packages/shall-execute/src/runWatchdog.js: 1-40,71-92,616-1115 — Deterministic watchdog state machine; never emits kill; safe side-effect gates; default policy; observation/decision.`
- `apps/local-runtime/src/v7Runtime.js: 10-14,532,1946-1947 — Advisory-only watchdog and opt-in admission decision; recovery runtime wiring.`
- `apps/local-runtime/src/watchdogRecovery.js: 1-30,168-192 — Durable dispatch checkpoint, fence epoch, idempotent receipts; tables lazily created in code, not migrations.`
- `apps/local-runtime/src/goalPromptWorker.js: 137-147,220-375 — Watchdog admission gate; checkpoint/fence/receipt around real prompt worker.`
- `apps/local-runtime/src/app.js: 803,807,826,7233,8352-8380,16284-16336,8947-9027 — Default-OFF flags; watchdog routes; tick; night-shift routes.`
- `packages/shall-execute/src/scheduler.js: 438-505 — recoverExpired crash requeue of running rows.`
- `packages/shall-product/src/promptSteer.js: 1-23 — Steer is queued/waiting only; no mid-run injection.`

**Test / evidence summary — measured-audit-executed:** Audit A executed 113 tests across 5 reported group(s) for this capability: 112 pass, 0 fail, 1 skipped. Shared suites are included where the audit lists them (not additive across capabilities); counts are node:test TAP totals, not a coverage percentage.

- Counts copied from audit: tests **113**, pass **112**, fail **0**, skipped **1**.
- Label: MEASURED — node:test executed by Audit A at its worktree HEAD c6b88732 (runtime groups via temporary /tmp resolver shim); NOT re-run by this register
- Audit-listed groups / notes:
  - packages/shall-execute/test/runWatchdog.test.js: 17 tests / 17 pass / 0 fail / 0 skipped
  - packages/shall-execute/test/scheduler-v3.test.js: 3 tests / 3 pass / 0 fail / 0 skipped
  - packages/shall-execute/test/scheduler-resource-aware.test.js: 14 tests / 14 pass / 0 fail / 0 skipped
  - apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js, apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js, apps/local-runtime/test/v10-r05-watchdog-recovery-runtime-wiring-validation.test.js, apps/local-runtime/test/v65-queue-recovery.test.js, apps/local-runtime/test/v62-prompt-queue.test.js, apps/local-runtime/test/v64-restart-recovery.test.js: 41 tests / 40 pass / 0 fail / 1 skipped
  - apps/local-runtime/test/v7-nightshift-execution.test.js, apps/local-runtime/test/v7-orchestration-wiring.test.js, apps/local-runtime/test/v7-p002-goal-worker-extraction.test.js, apps/local-runtime/test/v65-goals-queue-api.test.js: 38 tests / 38 pass / 0 fail / 0 skipped
- Not run / static caveat:
  - Full L4 at HEAD not run by Audit A (targeted tests only).
  - No coverage percentage claimed.
  - Opt-in flags were not behaviourally verified live; installed-app evidence is repository-recorded only.

**Runtime / installed evidence:**

- Automated only; audited source identical to Dev 6287effa
- Documented L4 at 6287effa; no formal operational qualification
- Code defaults show auto executors and watchdog admission block opt-in; repository record says all effective protection flags false in R01

**Security notes:**

- Default-OFF gates are the safety boundary
- Watchdog blocks admission only when SHALL_V7_WATCHDOG_ADMISSION_BLOCK=1
- Fencing uses persisted epoch checks and rejects stale owners
- Single owner can acknowledge escalation; no second-person separation
- Retry safety relies on caller-reported sideEffectState; uncertain/in-flight must stay non-retryable

**Known critical defects:**

- No consumer implements kill/cancel/reassign from watchdog decisions; automatic observations report reassignAllowed:false
- Watchdog admission block defaults OFF
- No automatic recovery for stalled prompt beyond manual retry/ack
- No agent-level supervision (only prompt runs); no delegation/swarm
- Steer cannot alter an in-flight run; no external watchdog process; observation tick only

**Missing functionality:**

- Typed supervisor action/decision ledger with real effects (safe cancel, reassign, requeue, pause goal)
- Worker/process lifecycle ownership and fencing consumer
- Agent-level leases, budget and deadline supervision
- Escalation/notification routing; automatic retry driver
- Supervisor-aware goal continuation, concurrency/hardware/budget enforcement
- Multi-agent delegation/orchestration

**Duplication risks:**

- Retry/circuit policy exists in runWatchdog.js and separately scheduleRetry.js
- Checkpoint/fence/receipt duplicates scheduler lease/recovery concepts
- Night Shift executor + schedule executor + prompt scheduler are three prompt-creating channels

**Bottlenecks:**

- Single Node process, single SQLite writer; watchdog and queue share same DB
- Synchronous observation path; no event bus; no OS-level worker isolation/kill boundary
- No durable per-agent supervisor state beyond prompt rows

**Remediation recommendation:**

- extend+reuse: Add a typed supervisor decision contract with an enforcing consumer inside scheduler claim/cancel/reassign, reusing runWatchdog decisions and watchdogRecovery fences/receipts; add explicit owner opt-in flags and audit; add agent/goal-level supervision over GoalService + prompt queue; keep default OFF until tested.

**Acceptance criteria:**

- With a flag on, a stalled/looped/failed run produces a durable supervisor action enforced by the scheduler, not just recorded
- Stale worker cannot complete/commit after reassignment (fence test); no duplicate side effect
- Owner ack and audit visible; flag-off behavior unchanged
- Supervisor covers at least prompt runs + goals; all default OFF and documented

**Required validation:**

- Fault injection for stall/heartbeat lost/repeated failure/loop/token cap
- Crash/restart; stale epoch race; duplicate receipt; safe vs uncertain side-effect
- Auto-schedule/nightshift E2E with synthetic temp DB; authz/flag tests; no kill for active progressing run; audit integrity

---

### 9 · Distributed Compute Orchestrator

| Field | Value |
|---|---|
| ID / name | **9 — Distributed Compute Orchestrator** |
| Cluster | C — Compute, Git & platform |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* Phase Zero Wave 2 — compute orchestration (V7.x follow-up; no committed wave at HEAD) |
| Milestone | Phase Zero Wave 2 — compute orchestration (V7.x follow-up; no committed wave at HEAD) |
| Module / repo | packages/shall-product/src/computeNetwork.js; packages/shall-product/src/index.js; packages/shall-store/migrations/0035_compute_network.sql; packages/shall-store/migrations/0046_compute_worker_tokens.sql; apps/local-runtime/src/app.js; apps/local-runtime/src/v3-client.js; packages/shall-device/src/index.js; packages/shall-remote/src/index.js; scripts/shall-device-agent.mjs; apps/local-runtime/src/resourceSchedulerAdapter.js; apps/local-runtime/src/hostResourceFacts.js |
| Owner area | Distributed compute / runtime platform — No named individual DRI at HEAD. Owner area: Distributed Compute / runtime platform (recent compute commits bfd5e93c, be960a34, 2c2deb14). |
| Dependencies | SQLite schema 0035 compute_nodes/compute_leases + 0011/0001 device tables + audit_events; Central auth gate: compute routes are instance-owner-only via the default-deny fallthrough (app.js:3616), devices use per-user authz write; bootstrap.owner / owner_user_id; audit_events (claim/receipt rows cnclaim_<leaseId>, cnreceipt_<leaseId>); Ollama/model metadata declared by node owner (not verified); resourceProfiles evaluator + hostResourceFacts (local, opt-in, not connected); Node.js runtime and @shall/shall-product export |
| Complexity | **XL** |
| Effort estimate range | 25–45 person-days |
| External blockers | No hard external dependency for the auth/coordinator hardening slice.; Real multi-host/remote execution proof needs a second machine/device and owner approval for cross-machine network/credentials; not available in this read-only audit.; Remote relay/tailnet transport is a separate package; no live device protocol validation was performed. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md` § “9 — Distributed Compute Orchestrator” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Give one host coordinator an authorised registry of worker compute nodes/trusted devices with declared capabilities, placement, expiring leases and real remote execution. Engineering: node registry/token auth, heartbeats, classification/capacity gates, leases, claim/receipt contract, failover, reconnection and power/thermal-aware admission.

**State rationale (audit, 4 — Partially implemented):** A real ComputeNetworkService exists and is wired to owner HTTP routes and a Compute Network UI: node registry with capabilities, bearer-token auth, heartbeats, classification/capacity gates, leases and worker-reported claim/receipt records. However no coordinator code schedules or dispatches work, no worker daemon claims leases, the claim contract itself is worker_reported_only (coordinatorExecutes:false), and there is no failover, reconnection driver, telemetry-rich scheduling or power/availability enforcement. A separate DeviceService has pairing/heartbeat/fencing for remote-control devices, but its Ed25519 request auth is not mounted on the local runtime device routes and the two registries are unrelated.

**Primary source files:**

- `packages/shall-product/src/computeNetwork.js: 56-283 — ComputeNetworkService: registerNode:66, verifyNodeToken:77, heartbeatNode:98, setNodeStatus:108, acquireLease:126, renewLease:142, releaseLease:151, claimLease:185, submitLeaseReceipt:208, recoverExpiredLeases:265, summary:275`
- `packages/shall-product/src/computeNetwork.js: 1-3,199 — Header: separate from remote-control devices; claim payload execution.mode='worker_reported_only', coordinatorExecutes:false`
- `packages/shall-product/src/index.js: 29 — export * from './computeNetwork.js'`
- `packages/shall-store/migrations/0035_compute_network.sql: 5-45 — compute_nodes, compute_leases, indexes`
- `packages/shall-store/migrations/0046_compute_worker_tokens.sql: 2-3 — nullable worker_token_hash / worker_token_issued_at; no backfill`
- `apps/local-runtime/src/app.js: 16021-16062 — 17 /api/v1/compute routes incl. owner routes and worker-token routes; denyWorker header check at 16021`
- `apps/local-runtime/src/app.js: 7584-7625 — computeNetwork.listLeases(active) is read for readiness/resource accounting; no scheduler dispatch here`
- `apps/local-runtime/src/v3-client.js: 14671-14729,31936-31945 — Compute Network view, register/lease modal, manual heartbeat/rotate/renew/release; token stored in localStorage at 14671-14672; modal copy says worker-reported only at ~14686`
- `packages/shall-device/src/index.js: 14-187 — DeviceService: pairing token:21, enroll:36, policy:67, heartbeat:92, reconcileOffline:106, lease+fencing:119-168, revoke:165`
- `apps/local-runtime/src/app.js: 5595-5650 — /api/v1/devices list/pairing/enroll/heartbeat/revoke routes; heartbeat calls devices.heartbeat directly without signature verification`
- `scripts/shall-device-agent.mjs: 1-87 — Agent enroll + 60s heartbeat loop; signs raw JSON payload (~59) and sends only x-device-signature (line 61)`
- `packages/shall-remote/src/index.js: 55-77 — deviceAuth middleware + verifyDeviceRequest over method/path/timestamp/sha256(body); not imported by local-runtime (grep)`
- `apps/local-runtime/src/resourceSchedulerAdapter.js: 1-26 — power/battery/thermal facts adapter; opt-in only, never called by compute network`
- `apps/local-runtime/src/hostResourceFacts.js: 34-49,105+ — bounded read-only macOS pmset/thermal probe used only behind resource profile flag`
- `docs/implementation/workstreams/compute-network.md: 1-30 — status BUILT + SCOPED-TESTED (service layer only); explicit remaining: no coordinator-side scheduling/dispatch/command channel, no execution/verification/attestation`

**Test / evidence summary — static-declared-not-executed:** Audit C statically counted 10 directly relevant test() declarations in 7 file(s), plus 33 adjacent device/remote tests for trust adjacency (not included in the direct count).

- STATIC test() declarations (not executed): **10** direct, 33 adjacent. The audit executed NO tests for this capability: a declaration is not a pass.
- Label: STATIC — Audit C counted 10 directly relevant test() declarations; Audit C executed NO tests (no node_modules, no install/network). NOT a coverage percentage; NOT re-run by this register
- Static files: packages/shall-product/test/computeNetwork.test.js: 5 test() declarations; apps/local-runtime/test/v5-compute-network-api.test.js: 1 test() declarations; apps/local-runtime/test/v5-compute-receipts-api.test.js: 2 test() declarations; apps/local-runtime/test/v5-compute-token-expiry.test.js: 2 test() declarations; apps/local-runtime/test/devices.test.js: 1 test() declarations; packages/shall-device/test/device.test.js: 6 test() declarations; packages/shall-remote/test/remoteControl.test.js: 26 test() declarations (remote relay/control contract tests; includes Ed25519 signature verification tests, but they do not cover local-runtime device routes)
- Not covered by any test (audit):
  - No scheduler→compute placement/dispatch tests (because no such code exists).
  - No worker daemon lifecycle / claim polling / lease execution tests.
  - No failover/requeue/reconnect tests for compute nodes.
  - No availabilitySchedule enforcement tests (stored field is not read).
  - No tests that verify a local-runtime device heartbeat rejects an invalid/missing Ed25519 signature (new tests needed).
  - No test that a null worker_token_hash node is rejected on heartbeat/lease acquire (current behaviour is fail-open).

**Runtime / installed evidence:**

- reports/evidence/v5-compute-receipt-live-smoke-2026-12-21.json: ok true, leaseId cl_5820fc9a-796, hasReceiptSummary true, hasWorkerReportedLimit true, hasOutcome true, consoleErrors []; limits: live Chromium smoke against temp runtime data dir; worker claim/receipt submitted through API with worker token; modal read-only and no token shown.
- reports/evidence/v5-compute-receipt-list-live-smoke-2026-12-21.json: ok true.
- reports/evidence/v5-compute-worker-token-2026-12-21.json exists (token rotation browser smoke); reports/evidence/v5-compute-visual-2026-12-21.json: hasNode/hasLease/hasReleased/hasNote true, overflow 0, consoleErrors [].
- No operational real worker execution evidence exists: computeNetwork.js:199 says execution.mode='worker_reported_only', coordinatorExecutes:false; docs/implementation/workstreams/compute-network.md explicitly says no coordinator-side scheduling/dispatch/command channel and no execution/verification/attestation.
- Repository-wide grep for compute/leases|compute/nodes|x-compute-worker-token outside app.js/v3-client.js/tests found no worker/daemon producer. The only caller of claim/receipt APIs is the read-only UI modal.
- Design is exercised in fixture/in-memory SQLite tests only; latest recorded L4 (CP-358, 6287effa) includes them, but that run predates HEAD by 20 commits.

**Security notes:**

- Fail-open legacy token check: verifyNodeToken returns true when worker_token_hash is null (computeNetwork.js:79). 0046 adds nullable columns with no backfill; heartbeat/acquireLease/renewLease/releaseLease rely on verifyNodeToken. Claim/receipt have an extra #requireNewWorkerAuth but other mutation routes do not. A pre-0046 node row could act without a token.
- Worker tokens have no max age by default: app.js:734 sets computeWorkerTokenMaxAgeMs=null unless SHALL_COMPUTE_WORKER_TOKEN_MAX_AGE_MS is set; computeNetwork.js:77-84 only checks age when non-null. Tokens are also never rotated automatically.
- Worker tokens are kept in browser localStorage under shall.v3.computeTokens (v3-client.js:14671-14672): any same-origin script/XSS or a person with that browser profile can read the plaintext bearer token. Tokens are returned once in API responses and displayed in a modal.
- Device Ed25519 signatures are collected at enrollment (public key stored; script generates a device-local keypair) but the local-runtime /api/v1/devices/:id/heartbeat route calls devices.heartbeat without verifying x-device-signature (app.js:5631-5637). deviceAuth()/verifyDeviceRequest() in packages/shall-remote/src/index.js:55-77 is only used by the remote-relay app, not local-runtime. The device agent also sends only x-device-signature and signs the raw payload, not the method/path/timestamp/body-hash contract verifyDeviceRequest expects (scripts/shall-device-agent.mjs:57-61 vs packages/shall-remote/src/index.js:33-50) — so replay-proof device auth is not operational for the local runtime.
- Heartbeat telemetry and capability fields (installedModels, localRuntimes, supportedTools, supportedClassifications, networkHealth, availableStorageGb) are self-declared by the registering owner/worker; no attestation or probing. A node can claim any classification/tool without evidence.
- Receipts/evidence/artifactRefs are self-reported strings; no attestation, signature or content verification (explicit worker_reported_only). Audit_events rows bind worker/node/project and are immutable, which limits repudiation only at the app level.
- Compute routes are instance-owner-only (default-deny fallthrough app.js:3616); there is no per-account/project delegation for compute nodes. Device routes use per-user authz write. If the runtime is ever bound beyond loopback, worker bearer tokens are the only node auth and there is no TLS requirement in this code.

**Known critical defects:**

- No execution plane: the coordinator records leases; a worker must independently call claim/receipt; no worker daemon exists in the repo, no command channel, no queue consumer. Actual compute cannot be credited from this code (computeNetwork.js:1-3,199; compute-network.md §1).
- No scheduling or placement: acquireLease takes a caller-supplied nodeId and only checks that node's status/heartbeat/classification/capacity (computeNetwork.js:126-140); nothing ranks nodes or selects a best fit; no work item/prompt-run link beyond opaque taskRef text.
- No failover or reconnection: expired leases are only lazily marked expired (computeNetwork.js:123,265-266); there is no requeue, worker retry, backoff, fencing-token handover, or ownership transfer. recoverExpiredLeases is a manual owner route (app.js:16030). Device reconcileOffline expires device task_leases only (shall-device index.js:106-115).
- availabilitySchedule is accepted/stored (computeNetwork.js:66-72) but never read by acquireLease or any scheduler. Power/battery/thermal facts exist only in the local resource-profile adapter behind SHALL_RESOURCE_PROFILE_AWARE=1 (default off, app.js:6535-6590) and are never connected to compute placement.
- Heartbeat is minimal and push-only: networkHealth, availableStorageGb and installedModels only (computeNetwork.js:98-106); no CPU/memory/GPU load, thermal, latency or queue depth; there is no scheduled heartbeat probe/driver on the server (nodes/tests must POST).
- Null-hash fail-open token check (computeNetwork.js:79); non-expiring worker tokens by default (app.js:734); plaintext localStorage token retention (v3-client.js:14671-14672).
- Local-runtime device routes do not verify the Ed25519 signature the device agent sends; agent's signed payload also does not match the shall-remote verification contract; devices.test.js only exercises session-owner route flow, not agent authentication.
- Two unrelated registries and lease models (DeviceService devices/task_leases vs ComputeNetworkService compute_nodes/compute_leases) both expose capabilities/leases/heartbeat with no linking id; roleRouting can pick an arbitrary online remote-control device as capacity.deviceId (packages/shall-router/src/roleRouting.js:122-130) even though no executor on that device is invoked.
- status/revoke etc. are owner-only default-deny routes; node registration binds to bootstrap.owner.id only (app.js:16022-16024), so there is no per-project/tenant compute-sharing model.

**Missing functionality:**

- Real worker daemon: poll/claim leases, execute allowlisted work in an isolated workspace, submit receipts with hashes/evidence; install/connect flow.
- Scheduler/placement integration: select node by capabilities, data classification, capacity, model availability, power/thermal/load, locality; link lease to prompt_runs/work items.
- Failover + reconnection: lease expiry requeue with attempt counters, fencing, reclaim, backoff, stale-node quarantine.
- Power-aware admission and availabilitySchedule enforcement; real telemetry (CPU/mem/GPU/thermal/load) and capability verification.
- Trust/pairing for compute nodes: device-style pairing codes, Ed25519 request signatures, revocation propagation, token TTL default/rotation.
- Cross-process scheduling/queue; compute worker auth audit events; max storage/lease policy.

**Duplication risks:**

- DeviceService (devices, pairing_tokens, device_policies, device_telemetry, device leases/fencing) vs ComputeNetworkService (compute_nodes, compute_leases) duplicate heartbeat/lease/revoke/capability concepts with separate tables and semantics.
- Three lease/ownership notions coexist: scheduler prompt_runs claims, DeviceService task_leases + fencing_counters, ComputeNetworkService compute_leases — readiness reads compute leases but scheduler does not.
- localRuntimes/installedModels/supportedTools declared on compute nodes duplicate canonical models/model_scores/provider inventories (may drift).
- resourceProfiles/hostResourceFacts (local host) and device_telemetry/compute heartbeat telemetry are separate unaggregated telemetry paths.

**Bottlenecks:**

- Everything is manual: owner must acquire/renew/release leases; no worker polling → no throughput; 5-minute hard-coded heartbeat staleness (HEARTBEAT_STALE_MS, computeNetwork.js:12) and 900s default TTL.
- SQLite single connection; list limits 200 nodes/500 leases/100 receipts; summary scans all receipt audit rows synchronously (computeNetwork.js:275-282).
- Per-node capacity capped at maxConcurrentLeases 1..32 (registerNode) with no cross-node scheduling → no parallelism.
- No automated recovery means failed workers hold capacity until lease expiry (up to 24h ttl max 86400s).

**Remediation recommendation:**

- {'step': 'Fix auth fail-closed immediately: verifyNodeToken returns false when worker_token_hash is null; add a migration-safe rotation path and require rotation before heartbeat/lease; set a finite token max age (or document/configure an explicit opt-out).', 'priority': 'P0', 'effort': 'S (1-2 pd)'}
- {'step': 'Unify device trust: mount/adapt verifyDeviceRequest/deviceAuth on local-runtime device routes; align scripts/shall-device-agent.mjs to send x-device-id, x-device-timestamp and sign method\\npath\\ntimestamp\\nsha256(body); test valid/invalid/replay/revoked.', 'priority': 'P1', 'effort': 'S-M (2-4 pd)'}
- {'step': 'Build the missing compute worker loop (poll leases → claim → execute in worktree with allowlisted argv → receipt with content hashes); add a fixture worker test; do not call it remote execution until run on a second host.', 'priority': 'P1', 'effort': 'L (10-20 pd)'}
- {'step': 'Wire scheduler placement to compute leases: pick node by capability/classification/capacity/health; link prompt/work item; add failover requeue with attempt/fencing; emit audit.', 'priority': 'P1', 'effort': 'L (8-15 pd)'}
- {'step': 'Enforce availabilitySchedule and power/thermal aware admission; integrate hostResourceFacts/resourceProfiles or node telemetry with explicit freshness; add telemetry fields.', 'priority': 'P1', 'effort': 'M (4-7 pd)'}
- {'step': 'UI honesty + token hygiene: move worker tokens out of localStorage (or memory-only/one-time display), add explicit registry separation banner, keep worker_reported_only label; add expiry/TTL controls.', 'priority': 'P1', 'effort': 'S-M (2-4 pd)'}

**Acceptance criteria:**

- A node with null/missing worker_token_hash cannot heartbeat/acquire/renew/release a lease; a test proves rejection and rotation restores access; token max-age is enforced when configured.
- A worker process exists that claims a real lease and executes a bounded allowlisted command in an isolated worktree, records receipt with objective hashes; lease never lets coordinator execute.
- Scheduler can place a work item on an eligible compute node (capability/classification/capacity/fresh heartbeat) and records the node/lease on the prompt run; ineligible nodes are excluded.
- Lease expiry or node revoke requeues the task once with attempt counter/fencing; stale worker cannot complete or duplicate; failover is tested.
- availabilitySchedule and power/thermal facts affect admission; stale/missing facts fail safe.
- Device heartbeat requests with missing/invalid/replayed Ed25519 signatures are rejected; a valid signed heartbeat from the supplied agent is accepted; the two registries have an explicit mapping or documented non-overlap.
- No worker token is persisted in localStorage in the browser UI after the change.

**Required validation:**

- node --test packages/shall-product/test/computeNetwork.test.js apps/local-runtime/test/v5-compute-network-api.test.js apps/local-runtime/test/v5-compute-receipts-api.test.js apps/local-runtime/test/v5-compute-token-expiry.test.js apps/local-runtime/test/devices.test.js packages/shall-device/test/device.test.js
- Add + run new tests: null-hash node rejected; worker loop claim/execute/receipt; placement/eligibility; lease-expiry requeue; signed device heartbeat accept/reject/replay; availabilitySchedule enforcement.
- npm run local:l0 (or L1 targeted) after edits; no full L4 rerun in this audit.
- Manual two-host validation (second machine) for remote execution; not available in this audit — record unverified until then.

---

### 10 · Intelligent Git Orchestration

| Field | Value |
|---|---|
| ID / name | **10 — Intelligent Git Orchestration** |
| Cluster | C — Compute, Git & platform |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* Phase Zero Wave 2 — Git integration hardening (V7.x follow-up) |
| Milestone | Phase Zero Wave 2 — Git integration hardening (V7.x follow-up) |
| Module / repo | packages/shall-execute/src/worktrees.js; packages/shall-product/src/integrationQueue.js; apps/local-runtime/src/lifecycleIntegration.js; apps/local-runtime/src/lifecycleRuntime.js; apps/local-runtime/src/app.js; apps/local-runtime/src/v3-client.js; scripts/local/worktree-inventory.mjs; scripts/local/worktree-hygiene.mjs; scripts/worktree.mjs; scripts/ci/pr-train.mjs; scripts/ci/admission-lease.mjs; scripts/ci/capacity-gate.mjs |
| Owner area | Git / worktree / integration platform — No named individual DRI at HEAD. Owner area: Git/worktree/integration platform (recent commit 81f4de0c v7.1-p005 integration queue; worktree hygiene D-06). |
| Dependencies | git binary + local repository fixtures; Node child_process; repositories, worktrees, projects, agent_definitions DB tables (0011_safe_execution.sql:57 etc.); v7 lifecycle run state (lifecycleRuntime.js) + integration binding fields; workforce_settings KV row v7.lifecycle.integration.state (no migration); validateAllowedArgv from packages/shall-execute/src/codingAgent.js + observeArtifact/parseCommandText from lifecycleEvidence.js; owner-only auth gate; project scoping helpers; lifecycleEvidence hashes; GitHub PR checks/capacity gate for scripts/ci/pr-train.mjs (network; dormant) |
| Complexity | **L** |
| Effort estimate range | 10–20 person-days |
| External blockers | GitHub PR/check/merge integration is intentionally not authorized in local-first mode until the owner explicitly requests final qualification (manual-only workflow trigger).; No genuine external blocker for local queue rollback/tests/quota.; A real PR host integration (if later wanted) needs owner decision + GitHub auth/network; not exercised here. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md` § “10 — Intelligent Git Orchestration” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Manage isolated worktree lifecycle safely, own branches and writer leases, queue/integrate candidates with drift rebase, combined checks, conflict diagnostics, rollback and cleanup; optional manual-only PR flow. Engineering: ref-safe git orchestration (no merge/rebase/push on vendor trees, argv-only).

**State rationale (audit, 4 — Partially implemented):** Real, tested local git orchestration exists: worktree lifecycle service+API, a pure deterministic integration queue (writer lease, shared-resource exclusivity, base drift, combined-check validation, conflict diagnostics), and a server-side lifecycle adapter that runs real git and allowlisted tests, then atomically updates the target branch ref. But it only integrates v7 lifecycle-run candidates, has no rollback of an integrated candidate, no PR/push path (manual-only by design), the worktree hygiene/inventory scripts are manual and untested, and merge trains/PR train tooling is GitHub-dependent and dormant.

**Primary source files:**

- `packages/shall-execute/src/worktrees.js: 1-17,338-624 — Safe lifecycle: getWorktree:338, listWorktrees:348, createIsolatedWorktree:382, releaseWorktree:517; header: never merges/rebase/push/vendor tree; argv-only execFile + timeout`
- `apps/local-runtime/src/app.js: 5385-5495 — GET/POST /api/v1/projects/:projectId/worktrees, POST /api/v1/worktrees/:worktreeId/release; project/repository/agent ownership checks; dirty 409 unless force`
- `packages/shall-product/src/integrationQueue.js: 1-41,1192-1498+,2023 — Pure deterministic queue: writer lease/token, shared-resource holders, enqueue/claim/integrate/requeue/reject, base drift, exact SHA echo checks; no git/fs/network/clock (honesty contract)`
- `apps/local-runtime/src/lifecycleIntegration.js: 1-31,43,196-260 — Only place lifecycle candidate meets real git; local-only real git, disposable worktrees, allowlisted test commands, atomic/ff ref update; never push/PR; dirty target refused; single process note lines 29-31`
- `apps/local-runtime/src/app.js: 10114-10128 — Owner-only /api/v1/v7/lifecycle/runs/:runId/integration routes: status, enqueue, integrate, approve, lease, release-resources, requeue, reject`
- `apps/local-runtime/src/app.js: 10124-10126 — integration actions call v7Integration.enqueue/integrate/lease/... via v7IntPost`
- `packages/shall-product/src/integrationQueue.js: 1119,1380 — base_rollback_refused and cannot_reject_integrated errors`
- `scripts/local/worktree-inventory.mjs: 1-22 — Read-only dry-run planner: allowlisted read-only git commands, GIT_OPTIONAL_LOCKS=0, hash ids; opt-in JSON evidence/cache only`
- `scripts/local/worktree-hygiene.mjs: 2-24 — D-06 fail-closed plan/apply; default plan read-only; --apply --yes; only git worktree remove (no force), never deletes branches; protected names, active hours, process checks, re-verification`
- `scripts/ci/pr-train.mjs: 1-22 — Local PR-train coordinator; rules use GitHub PR checks/main ci push; depends on capacity-gate and remote data; dormant manual-only`
- `.github/workflows/ci.yml: 1-17 — workflow_dispatch only (manual final qualification), comments: routine Actions/auto-push/capacity polling/train leases suspended`
- `docs/implementation/workstreams/v7-p001-integration.md: 1-40 — BUILT WIRED FIXTURE_TESTED partial; local git delivery only, explicit limits`
- `docs/implementation/workstreams/compute-network.md: 1-30 — adjacent compute lease contract; not a git queue`

**Test / evidence summary — static-declared-not-executed:** Audit C statically counted 41 directly relevant test() declarations in 6 file(s).

- STATIC test() declarations (not executed): **41** direct. The audit executed NO tests for this capability: a declaration is not a pass.
- Label: STATIC — Audit C counted 41 directly relevant test() declarations; Audit C executed NO tests (no node_modules, no install/network). NOT a coverage percentage; NOT re-run by this register
- Static files: packages/shall-execute/test/worktrees.test.js: 10 test() declarations; apps/local-runtime/test/worktree-api.test.js: 7 test() declarations; packages/shall-product/test/integrationQueue.test.js: 14 test() declarations; apps/local-runtime/test/v7-p001-integration.test.js: 4 test() declarations; apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js: 3 test() declarations; apps/local-runtime/test/v7-p005-integration-fixes.test.js: 3 test() declarations
- Not covered by any test (audit):
  - No dedicated node:test for scripts/local/worktree-hygiene.mjs or worktree-inventory.mjs (grep finds them only in the brand/evidence allowlist test vanthor-tests-compat-policy.test.js:179-180).
  - No tests for hygiene scheduled operation, concurrent apply, or path outside .worktrees/worker-*.
  - No rollback/revert-of-integrated test (behaviour is refusal by design).
  - No PR/GitHub integration tests; pr-train tests use fixtures with mocked GitHub responses only.
  - No UI test for integration queue (no v3-client client call for integration/* found by grep).

**Runtime / installed evidence:**

- reports/evidence/v10-worktree-inventory-2026-12-24.json (generated 2026-12-24T08:28:36Z): 669 registered worktrees (1 main + 668 linked); buckets clean-merged 477, ignored-only-merged 163, clean-unmerged-review 20, ignored-only-unmerged 1, dirty-unmerged 2, untracked-merged 1, untracked-unmerged 2, detached 2; disk measured for 668 linked worktrees totalKiB 98,978,543 (about 94.4 GiB), median 147,929 KiB, p95 223,002 KiB; wallMs 136,423; errors 0.
- reports/evidence/worktree-hygiene-2026-12-25.json (apply, generated 2026-12-25T14:15:26Z): before 741 registered, after 242; removed 500; skippedAtVerification 0; removeFailures 0; reclaimedKiB 79,925,084 (76.22 GiB); disk before 126,180,052 KiB, after 46,254,968 KiB; forceUsed false; branchDeletions 0; networkCalls 0; pruneExecuted false; 25 batches.
- Worktree count at audit time: git worktree list --porcelain count = 260 registered (read-only; 18 more than the post-hygiene 242, so cleanup is not continuous).
- L4 suite at 6287effa (CP-358) includes 41+ direct tests; tests use fixture repos/loopback IdP, not live GitHub. The v7-p001 integration doc states FIXTURE_TESTED with real temp git repos and real node --test child processes.
- GitHub/local-first: all four .github/workflows are workflow_dispatch only (checked ci.yml, ci-hygiene.yml, security.yml, release.yml); no hosted run is used for development. pr-train was not executed (network/GitHub-gated).

**Security notes:**

- Worktree lifecycle is argv-only execFile with a timeout (worktrees.js:1-17) and protects main/master (PROTECTED_BRANCHES) and repository paths; release is a soft state change and branch deletion requires explicit deleteBranch.
- Integration adapter is local-only and refuses dirty target checkouts; advances checked-out branch with git merge --ff-only or non-checked-out ref with compare-and-swap git update-ref <ref> <new> <old> (lifecycleIntegration.js:1-31). No push/fetch/PR/credentials.
- Integration commits set -c core.hooksPath=/dev/null -c commit.gpgsign=false (lifecycleIntegration.js:69): local git hooks and commit signing are bypassed; provenance relies on application audit not a signed commit.
- spawnSync git/test calls block the Node event loop for up to GIT_TIMEOUT_MS/CHECK_TIMEOUT_MS 120,000 ms each (lifecycleIntegration.js:63-65); owner-triggered integration can stall HTTP requests for minutes.
- Queue persistence is single-process/single-SQLite-connection with no cross-process lockfile (lifecycleIntegration.js:29-31): two runtime processes could race writer leases/ref updates. SQLite is the only serialization.
- Worktree hygiene strictly non-forced git worktree remove with --apply --yes and re-verification; no branch deletion/network/prune. It protects only listed worker-<n>-* under .worktrees and refuses unknown candidates (script header).
- Worktree creation path/branch validation exists, but there is no disk quota/cap; worktree disk can exhaust the host (94.4 GiB measured on 668 linked trees).

**Known critical defects:**

- Integration is not general Git orchestration: only a v7 lifecycle run (ready_for_integration) can enqueue via /api/v1/v7/lifecycle/runs/:runId/integration/enqueue; arbitrary branches/PRs/commits cannot be enqueued (lifecycleIntegration.js:1-31).
- No rollback/revert of an integrated candidate: integrationQueue.js:1119 base_rollback_refused and :1380 cannot_reject_integrated; only manual git revert or manual refs could undo. An integrated run cannot be rejected.
- No PR/push/fetch/GitHub merge: explicitly local-only and workflows are manual-only (founder steer). The PR train script relies on GitHub PR checks/main ci push (pr-train.mjs:1-22) so it cannot enforce a train in the current local-first mode.
- Worktree hygiene/inventory are standalone scripts with no runtime route, scheduler, or dedicated tests; cleanup is manual and already regrew 242→260 within hours. Disk pressure remains a real operational risk.
- Integration queue has no UI: grep of v3-client for integration/enqueue|status|integrate|requeue returns no matches; only API routes.
- Blocking spawnSync + no cross-process lock (see security) make concurrent/long integrates fragile; combined check tests can take 120s each.
- releaseWorktree only soft-marks state and optional branch deletion; no garbage collection of stale/prunable registrations (hygiene explicitly does not prune them).

**Missing functionality:**

- Generic integration candidates (commit/branch/PR) and preview of diff/conflicts before enqueue.
- Rollback/revert of integrated candidates through the queue with audit.
- Local merge train / batch admission that works offline (current pr-train needs GitHub).
- Scheduled worktree cleanup + worktree count/disk quota, plus tests for hygiene/inventory.
- Integration queue UI (enqueue status/requeue/reject/block reasons); richer conflict resolution workflow.
- Cross-process lock / asynchronous git operations; branch ownership registry enforced beyond writer lease/autoTeam planning.

**Duplication risks:**

- Multiple worktree managers: packages/shall-execute/src/worktrees.js, scripts/worktree.mjs, lifecycleIntegration disposable worktrees, scripts/local/worktree-inventory.mjs + worktree-hygiene.mjs.
- Three queue/ownership concepts: integrationQueue (writer lease + shared resource keys), lifecycleIntegration persistence adapter, scripts/ci/pr-train.mjs admission state, plus promptQueue/scheduler. Ownership also lives in autoTeam planning (claims, handoffs) — risk of drift.
- Branch ownership is enforced by integration queue writer lease, by autoTeam ownership (planning only) and by worktrees.agent_id; no single authority.

**Bottlenecks:**

- spawnSync git/check calls block the event loop (up to 120s per call); checks run sequentially.
- Manual worktree hygiene from 741 to 242 took ~7 minutes (14:14:02→14:21:11Z) and 500 removals; without scheduling the count regrows.
- Disk: 668 linked worktrees ~94.4 GiB (median ~144 MiB, p95 ~218 MiB) before cleanup; ~46.25 GiB after; no quota enforcement in createIsolatedWorktree.
- Real integration only for lifecycle runs and single process; no queue parallel workers.

**Remediation recommendation:**

- {'step': 'Add node:test coverage for worktree-hygiene/inventory using tiny temp git repos (plan only, apply with --yes on temp dirs, refusal of dirty/unmerged/protected, no branch deletion) and wire a local schedule/observation so cleanup is continuous.', 'priority': 'P1', 'effort': 'S-M (2-4 pd)'}
- {'step': 'Add an owner-approved revert path: create a new integration candidate that reverts a delivered SHA through the same queue, or expose a clearly audited git revert operation; never rewrite base history. Acceptance test with temp repo.', 'priority': 'P1', 'effort': 'M (3-5 pd)'}
- {'step': 'Generalise candidate intake (commit/branch -> queue) and add an integration queue UI showing queue/candidate/diagnostics. Keep local-only; do not add push/fetch.', 'priority': 'P1', 'effort': 'M (4-7 pd)'}
- {'step': 'Convert lifecycleIntegration synchronous git/test calls to async bounded child processes; add a cross-process lock/queue ownership check; add timeout telemetry.', 'priority': 'P1', 'effort': 'M (3-5 pd)'}
- {'step': 'Make a true offline merge-train or explicitly retire pr-train from the local-first claim; add local admission state + tests that do not call GitHub.', 'priority': 'P2', 'effort': 'M (3-5 pd)'}
- {'step': 'Add disk quota/warning on worktree creation and readiness; expose worktree count/disk; align with operational observation.', 'priority': 'P1', 'effort': 'S (1-2 pd)'}

**Acceptance criteria:**

- A lifecycle run candidate can be enqueued, leased, integrated via real git and target ref advanced atomically; the target is never left on conflict or failed combined check (existing tests hold).
- An integrated candidate has an explicit audited rollback/revert path that does not rewrite history or allow reject of integrated; test proves a revert candidate passes checks.
- Arbitrary local branch/commit candidates can be queued without touching remote; PR/push remains explicitly manual-only.
- Worktree hygiene/inventory have automated tests and are scheduled/thresholded; count and disk are observable; no branch deletion/force.
- Integration queue UI/API shows queued, conflicted, blocked, requeued, rejected and delivered states, and explains owner choices.
- Two simultaneous integration requests cannot both claim the same candidate; cross-process lock proven.

**Required validation:**

- node --test packages/shall-execute/test/worktrees.test.js apps/local-runtime/test/worktree-api.test.js packages/shall-product/test/integrationQueue.test.js apps/local-runtime/test/v7-p001-integration.test.js apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js apps/local-runtime/test/v7-p005-integration-fixes.test.js
- Add + run new tests for worktree-hygiene/inventory temp repos, revert-of-integrated, arbitrary branch candidate, concurrency lock.
- Run scripts/local/worktree-hygiene.mjs --plan (read-only) and compare evidence; never run --apply on real worktrees without owner approval.
- L0/L1 targeted; no full L4 rerun in this audit.

---

### 11 · Independent Quality & Verification Engine

| Field | Value |
|---|---|
| ID / name | **11 — Independent Quality & Verification Engine** |
| Cluster | A — Orchestration & autonomy |
| State | **3 — Implemented but not fully integrated** (audit label: Implemented but not fully integrated) |
| Priority | **P0** |
| Wave | 1 — *audit proposal:* Wave 1 (P0; proposed 2026-12-26 to 2026-12-31; aligns with crosswalk QA-01 to V9.0 G1) |
| Milestone | Not separately named by Audit A; the wave proposal stands as the milestone. |
| Module / repo | packages/shall-product/src/evidenceGate.js; packages/shall-product/src/verificationDossier.js; packages/shall-product/src/qualificationRunner.js; packages/shall-product/src/faultLab.js; packages/shall-product/src/autoTeam.js; packages/shall-product/src/goals.js; apps/local-runtime/src/lifecycleEvidenceAdapter.js; apps/local-runtime/src/lifecycleEvidence.js; apps/local-runtime/src/lifecycleRuntime.js; apps/local-runtime/src/qualificationRuntime.js; apps/local-runtime/src/v7QualificationWiring.js |
| Owner area | Quality/verification authority — V10 QA-01 / V7.1 P0-08 independent evidence gate; V7.1 P0-12 qualification runner; V10 R05 fault lab; Auto Team independent review |
| Dependencies | Lifecycle runs and evidence; Persisted qualification state/bundles; autoTeam change/reviewer records; Reviewer identity; Goal criteria/evidence tables; Release provenance |
| Complexity | **L** |
| Effort estimate range | 12–20 person-days (estimate, not measured) |
| External blockers | None for local integration; human independent QA/acceptance and production attestation remain governance/external gates |
| Audit source | `docs/implementation/capability-gap-2026-12-25/A-orchestration.md` § “11. Independent Quality & Verification Engine” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Independently prove a change meets measurable quality requirements before it counts as complete, ready or releasable; prevent self-approval and stale/unsupported evidence. Engineering: sealed predeclared criteria, evidence bound to exact source/deps/model/dataset/policy/build/env, thresholds, negative controls, freshness, independent review and a verdict that blocks delivery.

**State rationale (audit, 3 — Implemented but not fully integrated):** evidenceGate is a substantial pure gate (25 tests); verificationDossier adds 10-area dossiers (16 tests); qualification runtime + v7QualificationWiring expose read-only evidence status; lifecycle records emit evidence/review. The gate is not enforced on goal completion, lifecycle ready/delivery or release; dossier has no producer route/UI; goal verification allows same-actor verification.

**Primary source files:**

- `packages/shall-product/src/evidenceGate.js: 1-43,513,796-1509 — Pure evidence gate; predeclare sealed plan; evaluate thresholds/bindings/reviews/waivers; self-review at 1203-1205; self-waiver at 852-858.`
- `packages/shall-product/src/verificationDossier.js: 52-107,503,1018,1656 — 10-area dossier plan/evaluate/verify.`
- `apps/local-runtime/src/v7QualificationWiring.js: 1-78,150,278-286,2040 — Read-only evidence status route; explicitly not a release qualification; no producer route/UI for dossier.`
- `apps/local-runtime/src/app.js: 7798,7800-7990,10027-10105 — Register qualification evidence route; qualification and lifecycle routes.`
- `apps/local-runtime/src/lifecycleEvidenceAdapter.js: 1-40,748,1096 — Read-only lifecycle doc to evidenceGate adapter.`
- `apps/local-runtime/src/lifecycleEvidence.js: 238-280 — Local worker evidence builder and attempt-binding check.`
- `packages/shall-product/src/goals.js: 1262-1297,1341-1370 — Goal completion gate; verifyCriterion accepts any actor, no reviewer!=evidence author check.`
- `packages/shall-product/src/autoTeam.js: 1415-1435,1570-1613 — Independent review state machine; self-review blocked; caller-declared identities.`

**Test / evidence summary — measured-audit-executed:** Audit A executed 156 tests across 5 reported group(s) for this capability: 156 pass, 0 fail, 0 skipped. Shared suites are included where the audit lists them (not additive across capabilities); counts are node:test TAP totals, not a coverage percentage.

- Counts copied from audit: tests **156**, pass **156**, fail **0**, skipped **0**.
- Label: MEASURED — node:test executed by Audit A at its worktree HEAD c6b88732 (runtime groups via temporary /tmp resolver shim); NOT re-run by this register
- Audit-listed groups / notes:
  - packages/shall-product/test/evidenceGate.test.js: 25 tests / 25 pass / 0 fail / 0 skipped
  - packages/shall-product/test/verificationDossier.test.js: 16 tests / 16 pass / 0 fail / 0 skipped
  - packages/shall-product/test/qualificationRunner.test.js: 30 tests / 30 pass / 0 fail / 0 skipped
  - packages/shall-product/test/faultLab.test.js: 17 tests / 17 pass / 0 fail / 0 skipped
  - apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js, apps/local-runtime/test/v7-p108-lifecycle-evidence-gate.test.js, apps/local-runtime/test/v7-p108-lifecycle-replay.test.js, apps/local-runtime/test/v10-qa01-verification-dossier-wiring.test.js, apps/local-runtime/test/v10-qa01-faultlab-wiring.test.js, apps/local-runtime/test/v10-qa01-permission-rehearsal-wiring.test.js: 68 tests / 68 pass / 0 fail / 0 skipped
- Not run / static caveat:
  - Full L4 at HEAD not run by Audit A (targeted tests only).
  - No coverage percentage claimed.
  - Opt-in flags were not behaviourally verified live; installed-app evidence is repository-recorded only.

**Runtime / installed evidence:**

- Automated only; source identical to Dev 6287effa
- Documented L4 at 6287effa; formal qualification days 0
- No evidence the gate ever blocked a real goal/lifecycle/release in Dev

**Security notes:**

- Reviewer/implementer identities are caller-supplied strings; no cryptographic binding to a session principal or signature
- Digests are unkeyed SHA-256: a local DB writer can forge and recompute
- Goal verifyCriterion records verified_by but does not reject same actor as evidence author
- lifecycleEvidence reviewedBy derives from link.identity (runtime-set), not an independent authority

**Known critical defects:**

- No enforced gate in goal completion/lifecycle delivery/release
- Goal evidence binds criterion hash only, not candidate/source/dependency/environment
- Dossier exists only from externally seeded KV bundle; evidence wiring reports blocked/missing facts and is never a QA-01 pass
- Lifecycle evidence facts not persisted, so adapter blocks; unkeyed digests; waiver authority data-only

**Missing functionality:**

- End-to-end independent gate invocation and hard precondition for integration/delivery
- Authenticated reviewer identity and separation of duties
- Real evidence capture from test commands/negative controls bound to candidate digest
- Producer/UI for dossier, permissionRehearsal and faultLab inputs
- Gap/waiver workflow, per-domain reporting, retest scheduling

**Duplication risks:**

- Five related evidence/review vocabularies: goal_evidence/goal_verifications, evidenceGate, verificationDossier, qualification criteria, autoTeam review criteria
- lifecycleEvidenceAdapter and lifecycleReplayAdapter re-map lifecycle docs
- qualificationRunner and evidenceGate both judge quality; use evidenceGate as the verdict core

**Bottlenecks:**

- Pure evaluators need large caller-supplied inputs; persisted inputs in one KV JSON bundle re-evaluated per request
- No event-driven evidence capture, signing/trusted time or additive evidence table
- Lifecycle evidence producer is local-worker specific

**Remediation recommendation:**

- integrate+fix: Wire existing evidenceGate (and dossier) into goals.complete, lifecycle advance/ready-for-integration and release/delivery as a blocking precondition; add authenticated sealed-plan/dossier producer routes; bind reviewer identity to a verified principal distinct from implementer; fail closed on missing/stale/negative-control evidence; reuse adapters.

**Acceptance criteria:**

- A goal cannot complete and a lifecycle candidate cannot reach ready_for_integration/delivered without a passing gate against the exact candidate
- Same-actor review/waiver rejected end to end; missing/stale/skipped/flaky/failed tests block; negative controls must actually fail
- Dossier can be produced and independently verified; waiver cannot satisfy mandatory criteria
- Existing read-only evidence route never claims a pass it did not earn

**Required validation:**

- Unit positive/negative gate tests plus adversarial HTTP tests: self-review, stale evidence, wrong candidate, tampered digest, expired waiver
- Full E2E lifecycle run through gate; byte-identical verdict replay; access-control tests; no mutable side effects from read-only route

> **Post-audit HEAD note:** Audit D recorded 2 QA01 stale-pin failures at c6b88732; after ff085453 the QA01 pins statically match the current v3-client (7e6430b4… / 2,973,482 / 35,363) — not re-run by this register.

---

### 12 · Secure Sandbox & Execution Isolation

| Field | Value |
|---|---|
| ID / name | **12 — Secure Sandbox & Execution Isolation** |
| Cluster | B — Governance foundations |
| State | **5 — Implemented but architecturally inadequate** (audit label: implemented but architecturally inadequate) |
| Priority | **P0** |
| Wave | 1 — *audit proposal:* W1 - default-on authority (recommended, proposed) |
| Milestone | M1 - Governance & isolation hardening (recommended, proposed) |
| Module / repo | packages/shall-execute (executionEnvironment, codingAgent, index, worktrees, context); packages/shall-plugins/src/local-adapters.js; apps/local-runtime (app, egressRuntime, executionBoundaryFacade, captureService) |
| Owner area | Execution runtime / platform security — Execution runtime (apps/local-runtime/src/app.js + packages/shall-execute) / platform security. No CODEOWNERS. |
| Dependencies | node:child_process; git CLI; provider CLIs (codex, claude, ...); OS user account + temp dirs; shall-classification; egressRuntime |
| Complexity | **XL** |
| Effort estimate range | 15-30 engineer-days (estimate; OS sandbox cross-platform work dominates) |
| External blockers | Cross-platform sandbox work needs a macOS runner; Windows/mobile unavailable.; Founder decision if 'local owner code trusted' is accepted instead.; No packaging/signing required for env change. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/B-governance-foundations.md` § “3. Capability 12 — Secure Sandbox & Execution Isolation” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Run agent, provider-CLI, plugin and browser work without exposing host credentials, files, network or other tenants/projects. Engineering: enforce filesystem/cwd, environment, process, network and resource boundaries on every code-executing path, with escape attempts refused and evidenced.

**State rationale (audit, 5 — Implemented but architecturally inadequate):** The existing boundary is policy + argv validation + an env allow-list, not OS isolation. cwd/symlink path guards exist; owner/auth-unconfigured runs use the inherited host env; allowed test runners execute arbitrary repo code. No sandbox primitive exists in the execution path.

**Primary source files:**

- `packages/shall-execute/src/executionEnvironment.js:8-20,35,48,123-170`
- `packages/shall-execute/src/codingAgent.js:56-88,163-215,427`
- `packages/shall-execute/src/index.js:261-270,364-400`
- `apps/local-runtime/src/app.js:6015,6415-6419,10610`
- `packages/shall-plugins/src/local-adapters.js:33-48,110-135`
- `packages/shall-plugins/src/index.js:9 (declares mcp plugin type only)`
- `apps/local-runtime/src/egressRuntime.js:21-25`
- `packages/shall-product/src/sandboxWalkthrough.js:1-40 (onboarding state machine, NOT isolation)`

**Test / evidence summary — measured-audit-executed:** Audit B reported these executed groups for this capability: 51 test executions, 51 pass (shared suites appear in more than one capability and are NOT additive). Audit B cluster aggregate: 347 tests / 347 pass / 0 fail / 0 skipped, 31 files, 17,224.5 ms.

- Counts copied from audit: tests **51**, pass **51**, fail **0**, skipped **0** (shared suites; not additive across capabilities).
- Label: MEASURED — Audit B executed 347 tests at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - v64-exec-env.test.js 4/4 pass (includes assertions that owner legacy env stays inherited: test names at lines 296,388,478,562)
  - v64-exec-isolation.test.js 3/3 pass
  - packages/shall-execute/test/safety-units.test.js 11/11 pass
  - v7-boundary-sink-coverage 10/10 pass
  - sandboxWalkthrough.test.js 23/23 pass - onboarding state machine only, NOT isolation
- Not run / static caveat:
  - No OS containment test exists because no OS sandbox is implemented.
  - No live process/containment experiment.
- Operational evidence: None; D-03 baseline has no sandbox-isolation field.

**Runtime / installed evidence:**

- No runtime evidence of OS isolation; negative grep: 0 hits for sandbox-exec|bubblewrap|firejail|seatbelt|cgroup|nsjail|seccomp across packages/shall-execute/src, apps/local-runtime/src, packages/shall-plugins/src.
- All focused tests are fixture/unit tests.
- No HTTP server/browser started at HEAD.

**Security notes:**

- High: cwd/path checks are in-process; a repo's npm test can execute arbitrary code under the runtime user.
- Owner path passes legacy = exact copy of process.env (credentials in env visible to children).
- Provider CLIs and git run as the same OS user with home and network access.
- Plugin local-tool env uses a name denylist regex, not an allow-list.
- Egress enforcement is off by default (egressRuntime.js:21-25; app.js:877,958).

**Known critical defects:**

- app.js:6015 and :10610: only non-owner execution gets isolated; owner and auth-unconfigured legacy runtime use legacy (full inherited env); v64-exec-env tests 388/478 document this.
- codingAgent.js:163-200 allowlist permits npm test / pnpm/yarn test / node --test / pytest / go test / cargo test -> arbitrary repository code; not containment.
- local-adapters.js:33-48 localToolEnv uses SENSITIVE_ENV regex denylist; token-shaped names not matching bypass.
- No OS isolation primitives anywhere in execution/runtime/plugin sources (0 grep hits).
- MCP plugin type is declared (shall-plugins/src/index.js:9) but no MCP runtime exists in apps/local-runtime/src (0 mcp references in app.js).
- sandboxWalkthrough is unwired (0 imports in apps/local-runtime/src) and is onboarding data only.

**Missing functionality:**

- OS-level filesystem/network/process isolation (Seatbelt, namespaces/seccomp/bubblewrap, container)
- explicit trusted-vs-untrusted code policy
- per-execution resource limits (CPU/memory/PIDs)
- MCP server sandbox/broker
- plugin capability enforcement at exec boundary
- preview browser sandbox policy
- written threat model

**Duplication risks:**

- sandboxWalkthrough.js shares the word sandbox but is unrelated onboarding; not imported by runtime.
- Two env policies: executionEnvironment allow-list vs localToolEnv denylist.
- Two spawn paths: LocalCodingAgent vs ExecutionService provider runner; Egress is a third separate boundary.

**Bottlenecks:**

- Isolation is creation-time/cooperative only; no enforcement after process start.
- Provider CLI availability/cost.
- Per-execution temp dirs must be cleaned up.

**Remediation recommendation:**

- Default isolated env for ALL principals.
- Add an OS sandbox around coding agent + provider CLI + plugins (read-only allow-listed roots, no network unless policy allows).
- Replace plugin env denylist with an allow-list.
- Treat test runners as arbitrary code: run them inside the sandbox, not in-process.
- Add adversarial escape tests and a written threat model.
- Review/rename sandboxWalkthrough.

**Acceptance criteria:**

- A child process always receives an allow-listed env (a sentinel secret from process.env never appears), including the owner path.
- An adversarial fixture that writes outside the authorized root or opens a forbidden network socket via an allowed command is blocked by an OS boundary (tested).
- Plugin subprocesses receive the same allow-list.
- Missing sandbox capability fails closed for untrusted execution, not silently runs policy-only.
- A written threat model states what 'local trusted owner code' means.

**Required validation:**

- v64-exec-env, v64-exec-isolation, safety-units, boundary sink coverage
- new escape/containment tests on macOS + Linux container
- full L4 (Linux, offline) and macOS native lane

---

### 13 · Intelligent Model Router

| Field | Value |
|---|---|
| ID / name | **13 — Intelligent Model Router** |
| Cluster | C — Compute, Git & platform |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* Phase Zero Wave 2 — one router + failover wiring (V7.x follow-up) |
| Milestone | Phase Zero Wave 2 — one router + failover wiring (V7.x follow-up) |
| Module / repo | packages/shall-router/src/index.js; packages/shall-router/src/roleRouting.js; packages/shall-router/src/roleSelection.js; packages/shall-router/src/failover.js; packages/shall-router/src/failoverRouting.js; packages/shall-product/src/providerRouting.js; apps/local-runtime/src/providerRoutingExplain.js; apps/local-runtime/src/v7RoutingTeamRuntime.js; apps/local-runtime/src/app.js; packages/shall-providers/src/index.js; packages/shall-plugins/src/connection-lifecycle.js |
| Owner area | Model routing / provider integration — No named individual DRI at HEAD. Owner area: Model routing / provider integration (commit ea0b8b1b V6.6 provider routing core). |
| Dependencies | SQLite tables providers, models, model_scores, agent_roles, routing_prefs, work_items, routing_decisions, model_champions; providers adapters + model catalog; plugin connection lifecycle + secure vault for credentials; workforce_settings rows v7.routing.state.v1 and v7.team.state.v1 (revision/digest optimistic concurrency, single process); prompt worker + selectRoleForTask/routeForRole dispatch path (app.js:6267); owner-only auth gate (v7 routes) + loopback IdP tests |
| Complexity | **L** |
| Effort estimate range | 10–18 person-days |
| External blockers | No hard blocker for unifying routing/failover code (fixtures suffice).; Live credential/health/entitlement proof needs real provider CLIs/credentials + network; forbidden/not available in this local-only audit.; Real billing receipts need provider invoices/APIs; owner decision and credentials required; not exercised. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md` § “13 — Intelligent Model Router” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Choose the provider/model for each task/role from live inventory, capability registry, classification/local-only policy, health, benchmark and cost; explain why and fail over safely. Engineering: one deterministic routing decision wired into dispatch with bounded failover.

**State rationale (audit, 4 — Partially implemented):** Role routing is real and wired into prompt dispatch (routeForRole/selectRoleForTask at app.js:6267), with weighted eligibility gates and unit+runtime tests. A second V7 routing/team system has owner inventory/policy/runtime/decide/explain routes and UI with tests, but is explicitly planning/read-only and is NOT the dispatch path. Failover routing exists as a pure module but is explicitly not imported anywhere (failoverRouting.js says the lead must wire it). Provider health and credential status are owner-supplied observations, not live probes; no provider dispatch wiring exists for the v7 decision.

**Primary source files:**

- `packages/shall-router/src/roleRouting.js: 1-12,57-142 — decideForRole: mandatory gates then weighted scoring; historicalSuccess; local-only classes; deviceId from first online device at 122-130; writes routing_decisions at 140-142`
- `packages/shall-router/src/failoverRouting.js: 1-13 — header: planning layer only; intentionally NOT imported by app.js, index.js, roleRouting, scheduler or CLI; 'Until then no automatic failover is claimed'`
- `packages/shall-router/src/failover.js: 1-960 — pure failure classification/failover evaluation/recovery probe helpers (20 tests)`
- `packages/shall-router/src/roleSelection.js: 1-93 — selectRoleForTask used by prompt worker`
- `packages/shall-router/src/index.js: 1-6,102-120 — legacy router contract; gatherCandidates; unknown benchmark stays unknown`
- `packages/shall-product/src/providerRouting.js: 1-45,376-428,1020-1341 — V7 pure inventory/routing decision core: buildProviderInventory, decideProviderRoute:1020, recordRoutingOutcome:442, planProviderHandoff:1341; health/capability/credential blockers`
- `apps/local-runtime/src/providerRoutingExplain.js: 1-352 — strict bounded query parser + pure projection of decideProviderRoute into ranked[]/excluded[]`
- `apps/local-runtime/src/v7RoutingTeamRuntime.js: 1-24,256-300,760+ — durable routing/team state in workforce_settings; header lines 16-22: decisions/plans never dispatch work, call provider, install or spend; owner-supplied observations; unkeyed SHA-256 tamper-evidence`
- `apps/local-runtime/src/app.js: 9916-9935 — /api/v1/v7/routing/* owner routes: status/state/inventory/runtime/outcomes/policy/decide/explain/updates plan/checkpoint validate/handoff plan`
- `apps/local-runtime/src/app.js: 6267 — actual prompt worker dispatch calls routeForRole(db, wiId, selected.role, {})`
- `apps/local-runtime/src/app.js: 10289 — POST /api/v1/flow/:id/route-role calls routeForRole`
- `packages/shall-providers/src/index.js: 1-35,31-95 — static PROVIDER_ADAPTERS capability table (unattendedExec etc.) — declaration, not a runtime probe`
- `packages/shall-plugins/src/connection-lifecycle.js: 1-20,58,1240-1260 — credential-gated connection lifecycle; CREDENTIAL_MISSING at 58; verification/states live here, not in the router`
- `docs/implementation/workstreams/v7-routing-explain.md: 1-20 — explicit not-done: provider/CLI discovery, live credential/entitlement probing, actual provider dispatch wiring, installer/update layer, measured billing receipts`
- `docs/implementation/workstreams/v7-routing-team-wiring.md: 1-24 — BUILT WIRED FIXTURE_TESTED; no actual provider dispatch; no live probe`

**Test / evidence summary — static-declared-not-executed:** Audit C statically counted 126 directly relevant test() declarations in 15 file(s).

- STATIC test() declarations (not executed): **126** direct. The audit executed NO tests for this capability: a declaration is not a pass.
- Label: STATIC — Audit C counted 126 directly relevant test() declarations; Audit C executed NO tests (no node_modules, no install/network). NOT a coverage percentage; NOT re-run by this register
- Static files: packages/shall-router/test/failover.test.js: 20 test() declarations; packages/shall-router/test/failoverRouting.test.js: 14 test() declarations; packages/shall-router/test/roleRouting.test.js: 7 test() declarations; packages/shall-router/test/roleSelection.test.js: 4 test() declarations; packages/shall-router/test/router.test.js: 9 test() declarations; packages/shall-router/test/routerChampions.test.js: 4 test() declarations; packages/shall-product/test/providerRouting.test.js: 25 test() declarations; apps/local-runtime/test/v7-routing-explain.test.js: 6 test() declarations; apps/local-runtime/test/v7-routing-team-wiring.test.js: 5 test() declarations; apps/local-runtime/test/v7-routing-updates-plan.test.js: 5 test() declarations; apps/local-runtime/test/v7-routing-ui.test.js: 11 test() declarations; apps/local-runtime/test/v7-routing-ui-live-e2e.test.js: 1 test() declarations; apps/local-runtime/test/v6-model-routing.test.js: 4 test() declarations; apps/local-runtime/test/v7-p107-routing-experiment.test.js: 10 test() declarations; apps/local-runtime/test/v5-router-champion-api.test.js: 1 test() declarations
- Not covered by any test (audit):
  - No test that a V7 /routing/decide or /routing/explain result drives the actual prompt dispatch or matches roleRouting's actual decision.
  - No runtime dispatch failover test: failoverRouting is not imported anywhere.
  - No live provider health/credential probe tests (only owner-supplied state fixtures).
  - No provider CLI discovery/entitlement tests.

**Runtime / installed evidence:**

- reports/evidence/v7-routing-ui-live-e2e.json: ok true, defaultSkipped true env gated, real loopback IdP signed-in runtime; checks.signIn.signedIn true, inventoryCount 3, etc. (fixture state, not live provider call).
- reports/evidence/v71-p107-routing-experiment-2026-12-23.json exists (synthetic experiment evidence).
- Prompt dispatch wiring is real code at app.js:6267 with routeForRole decision→capacity_json persisted; explicit owner model override honoring (app.js:6268-6275) blocks if model ineligible, no substitution.
- V7 routing state is owner-supplied observation only: v7RoutingTeamRuntime header lines 16-22 says decisions never dispatch work, call a provider, install or spend; no probe.
- v7-routing-explain.md (lines 1-20) records not done: provider/CLI discovery, live credential/entitlement probing, actual provider dispatch wiring, installer/update layer, measured billing receipts.
- failoverRouting.js lines 10-13: intentionally not imported by app.js, index.js, roleRouting.js, scheduler or CLI; no automatic failover claimed.
- The latest recorded L4 at 6287effa (6184 tests/6014 pass/0 fail/170 skip, 707677ms) includes these suites; that run is 20 commits behind HEAD c6b88732.

**Security notes:**

- Routing has mandatory gates first (classification/local-only, unattended eligibility, min benchmark) in roleRouting.js:1-12; LOCAL_ONLY_CLASSES at roleRouting.js:10 prevents confidential/highly_confidential/restricted data going to non-local capacity. This is a strong safety property and must be preserved by any unified router.
- V7 routing state uses an unkeyed SHA-256 digest as tamper-evidence, not a MAC (v7RoutingTeamRuntime.js:17-19, 42+). Anyone who can write the SQLite row can rewrite state+digest. Optimistic revision prevents lost updates but not malicious rewrite.
- V7 routing/explain/decide/team routes are owner-only via the central auth gate; signed-out 401 and signed-in non-owner 403 (v7-routing-explain doc). No secret is stored in inventory (credential fields rejected/stripped).
- Handoff summaries strip credential-looking fields (providerRouting.js:822), invalid credential failure produces reauthenticate option (providerRouting.js:947-948) — good hygiene.
- Static PROVIDER_ADAPTERS capability claims ('verified, not marketing', shall-providers index.js:6) are hard-coded, not probed; a provider capability can be overstated. Router health/credential status is owner-supplied observation, so stale/false inventory could route work to an unavailable provider (then fail, not exfiltrate).
- roleRouting assigns a deviceId from the first online remote-control device (roleRouting.js:122-130) without checking compute execution; this can misreport placement and suggests capacity that is not actually usable on that device.

**Known critical defects:**

- Two incompatible routing truths: dispatch uses roleRouting/roleSelection + routing_prefs/models; V7 inventory/policy/decide/explain uses providerRouting + v7.routing.state.v1. /api/v1/v7/routing/explain explains the V7 state only, not what the prompt runner actually chose (no shared decision).
- Automatic failover is absent: failoverRouting.js (459 lines, 34 tests) is not imported by app/scheduler/worker; no failover attempt is executed after a provider failure. The module header says the lead must wire it.
- Provider health and credential verification are not live: inventory entries carry owner-supplied status; credential lifecycle exists in a separate module (credential_missing), no join to routing inventory or disqualification on credential_missing.
- No provider CLI discovery/entitlement probing for routing; no measured billing receipts; providerUpdates pure core not wired to HTTP/UI (v7-routing-explain.md 'Not done').
- Static capability table in shall-providers is treated as verified contract without a probe/evidence field; capability/entitlement can be false.
- roleRouting assigns an arbitrary online device (roleRouting.js:122-130); explicit owner model override sets deviceId:null (app.js:6268+), so placement metadata is inconsistent; no compute node is actually invoked.
- V7 routing state uses unkeyed digest, single-process optimistic concurrency only (no cross-process lock).

**Missing functionality:**

- One routing decision source of truth consumed by dispatch and explain; archive/deprecate the duplicate legacy/v7 paths.
- Failover/retry chain with failure classification, bounded attempts, cooldown/recovery probes and audit.
- Live provider health probes, credential verification, CLI discovery, entitlement/quota checks.
- Provider capability verification/evidence and provider update/rollback HTTP layer.
- Measured billing receipts feeding cost intelligence; per-prompt routing decision record with actual provider/model outcome.
- Real compute-node placement decision (or remove misleading deviceId).

**Duplication risks:**

- Legacy roleRouting/router vs V7 providerRouting/providerRoutingExplain — two inventory/policy/decision systems, two UIs; /routing/decide and routeForRole can disagree.
- State duplication: routing_prefs/model_champions/model_scores vs workforce_settings v7.routing.state.v1; provider capabilities in shall-providers static table vs owner-supplied routing inventory capabilities.
- Role selection (selectRoleForTask) + role routing (routeForRole) + failoverRouting + route export from shall-router (imported app.js:95) are adjacent decision layers with overlapping concepts.

**Bottlenecks:**

- Live inventory is manual/owner-supplied (no polling); health staleness is invisible unless owner updates; routing state single-writer with expectedRevision 409 conflicts.
- Per-dispatch synchronous SQLite candidate queries/scoring; no caching; no background refresh.
- Explain route recomputes the pure decision from persisted state; two views can diverge, increasing operator time to diagnose.

**Remediation recommendation:**

- {'step': 'Declare one source of truth. Add a flag to route prompt dispatch through providerRouting.decideProviderRoute (or bridge V7 state into roleRouting), persist the actual decision on prompt_runs, and make explain use that record. Keep local-only/classification gates first. Add an equivalence test.', 'priority': 'P1', 'effort': 'M (4-7 pd)'}
- {'step': 'Wire failoverRouting.routeForRoleWithFailover into the provider failure path with bounded retry/cooldown, write routing outcome events, and never auto-substitute away from local-only classes; test provider failure → fallback / wait.', 'priority': 'P1', 'effort': 'M (4-7 pd)'}
- {'step': 'Add live health/credential probes (CLI presence/version + vault credential presence; no secret values) that update inventory with testedAt; unknown/unhealthy blocks selection. Join connection lifecycle credential state to routing.', 'priority': 'P1', 'effort': 'M (3-5 pd)'}
- {'step': 'Verify capability claims: mark static adapter capabilities as declared, store evidence from probes/benchmarks; make missing capability explicit. Align deviceId with real executor or set null.', 'priority': 'P1', 'effort': 'S-M (2-4 pd)'}
- {'step': 'Add provider update/rollback HTTP surface + measured billing receipts from measured usage; retain local-only safety gates.', 'priority': 'P2', 'effort': 'M (3-5 pd)'}
- {'step': 'UI honesty: label /v7/routing/decide and explain as planning-only until dispatch is wired; add routing-decision source banner.', 'priority': 'P2', 'effort': 'S (1 pd)'}

**Acceptance criteria:**

- For a given prompt/work item, the same routing decision is used for dispatch and returned by explain; prompt_runs records chosen provider/model/route source and rationale.
- A provider failure triggers at most bounded failover attempts per policy; local-only classifications are never routed remote; fallback/wait is tested.
- Routing inventory health/credential/capability fields carry evidence timestamps and can block selection when stale/unknown; no live secret is read into state.
- Unknown benchmark values are excluded, not invented; capability claims are labelled declared vs verified.
- No path passes a deviceId for a node that cannot execute the work.

**Required validation:**

- node --test packages/shall-router/test/*.test.js packages/shall-product/test/providerRouting.test.js apps/local-runtime/test/v7-routing-explain.test.js apps/local-runtime/test/v7-routing-team-wiring.test.js apps/local-runtime/test/v7-routing-updates-plan.test.js apps/local-runtime/test/v7-routing-ui.test.js apps/local-runtime/test/v6-model-routing.test.js apps/local-runtime/test/v7-p107-routing-experiment.test.js
- Add + run: dispatch-uses-v7-decision equivalence test; provider failure→failover runtime test; stale inventory blocks; credential_missing excludes provider; deviceId null unless executor exists.
- Live provider probe validation where available (no credential/live provider call in this audit); record unverified otherwise.

---

### 14 · AI Cost Intelligence

| Field | Value |
|---|---|
| ID / name | **14 — AI Cost Intelligence** |
| Cluster | C — Compute, Git & platform |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P1** |
| Wave | 1 — *audit proposal:* Phase Zero Wave 1 — cost authority activation + UI (V7.x follow-up) |
| Milestone | Phase Zero Wave 1 — cost authority activation + UI (V7.x follow-up) |
| Module / repo | packages/shall-product/src/budgetLedger.js; packages/shall-product/src/spendingAuthority.js; apps/local-runtime/src/spendingRuntime.js; apps/local-runtime/src/app.js; apps/local-runtime/src/nightShiftExecutor.js; apps/local-runtime/src/v3-client.js; packages/shall-product/src/outcomeEconomics.js |
| Owner area | Spending authority / cost governance — No named individual DRI at HEAD. Owner area: Spending authority / cost governance (spendingAuthority commit e3f7bd66; v7 p004 runtime). |
| Dependencies | SQLite workforce_settings row v7.spending.state.v1 (+ legacy v7.runtime.state.v1 budget ledger); prompt_runs (status/attempts/metadata_json), night shift session budget, scheduler tick; budget scopes: account/workspace/project/team/provider/task/overnight_session ids from existing tables; v7BoundaryFacadeOn optional sink gate for billing permissions (app.js boundary hooks); owner-only auth gate; project cost authority via w58 for explicit project usage; injected clock/idFactory/estimator/actual-cost seams; no network |
| Complexity | **L** |
| Effort estimate range | 8–15 person-days |
| External blockers | No hard blocker for UI/forecast/reconciliation (fixtures).; Real provider invoice/billing ingestion needs provider API credentials and owner consent; not available here.; Enabling a default spend gate requires owner policy decision. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md` § “14 — AI Cost Intelligence” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Set hierarchical budgets, enforce spending authority at dispatch, distinguish measured/estimated/included/unpriced/unknown cost, attribute usage and forecast honestly. Engineering: reservation/reconcile/unknown-quarantine ledger bound to scope and receipts; never invent billing numbers.

**State rationale (audit, 4 — Partially implemented):** A substantial pure BudgetLedger + unified SpendingAuthority (reservations, reconciliation, unknown quarantine, billing permissions, subscription status, unattended profiles), durable runtime adapter, owner HTTP routes and scheduler/Night-Shift gate exist with 90 direct tests. But the unified spending gate is opt-in DEFAULT OFF in code and not set in packaging; the existing Budget UI still calls legacy /api/v1/v7/budget routes which are refused when unified is ON and there is no /v7/spending UI; there is no forecast; actual cost is caller-supplied (no live billing reconciliation); and separate objective/economic usage ledgers coexist.

**Primary source files:**

- `packages/shall-product/src/spendingAuthority.js: 1-70,111,1564-1976,2157-2280 — SpendingAuthority: kinds measured/estimated/included/unpriced/unknown at 111; check 1564, reserve 1578, reconcile 1754, release 1976, resolveUnknown 2157, snapshot 2280; scope hierarchy account→workspace→project→team→provider→task→overnight_session; reservations of estimated max; unknown quarantine`
- `packages/shall-product/src/budgetLedger.js: 1-1933 — BudgetLedger core: integer minor units, timezone daily/monthly windows, soft warnings, token/time limits, atomic reservation, overrun ack, unknown-cost quarantine, paid API permissions`
- `apps/local-runtime/src/spendingRuntime.js: 44-51,237-300,1725-1930 — Durable adapter: V7_SPENDING_STATE_KEY v7.spending.state.v1; one sha256 tamper-evident row; prompt reservation mapping; status/config methods; line 1725 legacy budget routes note`
- `apps/local-runtime/src/app.js: 8256-8340 — /api/v1/v7/spending/status|budgets|reservations|receipts|unknown/:usageId/resolve|quarantine|billing-permissions|unattended-profiles routes`
- `apps/local-runtime/src/app.js: 8043-8231 — legacy /api/v1/v7/budget/* routes (limits/preflight/reservations/quarantine/unknown/unattended-profiles/billing-permissions)`
- `apps/local-runtime/src/app.js: 831,6863,7088-7107,7232,7299-7350 — SHALL_V7_UNIFIED_SPENDING default false at 831; effective gate at 6863; prompt dispatch spending hooks; sweep/promotion on scheduler tick`
- `apps/local-runtime/src/app.js: 5549-5562 — GET /api/v1/cost — separate AWS Cost Explorer read-only passthrough with ForecastedSpend field; not the AI spend ledger`
- `apps/local-runtime/src/v3-client.js: 18183-18250,18564 — legacy v7 Budget & hard limits UI renders /api/v1/v7/budget; grep v3-client for v7/spending returns no matches`
- `packages/shall-product/src/outcomeEconomics.js: 125-141,377-389 — second usage ledger: recordUsage/listUsage (manual/captured) with amountUsd, separate from SpendingAuthority`
- `apps/local-runtime/src/app.js: 7080-7106 — v7NightShiftSpendingActual accepts optional v7NightShiftActualCost(input) seam; default null at 863`
- `docs/implementation/workstreams/v7-p004-spending-runtime.md: 1-50 — BUILT FIXTURE_TESTED VERIFIED_TEST; flag opt-in DEFAULT OFF; activation table; no migration from legacy limits`

**Test / evidence summary — static-declared-not-executed:** Audit C statically counted 90 directly relevant test() declarations in 5 file(s).

- STATIC test() declarations (not executed): **90** direct. The audit executed NO tests for this capability: a declaration is not a pass.
- Label: STATIC — Audit C counted 90 directly relevant test() declarations; Audit C executed NO tests (no node_modules, no install/network). NOT a coverage percentage; NOT re-run by this register
- Static files: packages/shall-product/test/budgetLedger.test.js: 22 test() declarations; packages/shall-product/test/spendingAuthority.test.js: 23 test() declarations; apps/local-runtime/test/v7-p004-spending-runtime.test.js: 15 test() declarations; apps/local-runtime/test/v7-p004-unified-spending-independent.test.js: 17 test() declarations; apps/local-runtime/test/v7-direct-execute-spending.test.js: 13 test() declarations
- Not covered by any test (audit):
  - No UI test for unified /v7/spending routes or flag-on Budget page (there is no /v7/spending UI code).
  - No forecast/variance tests.
  - No live provider invoice/billing reconciliation tests.
  - No test of budget gate default behaviour in packaged installed app (not configured).

**Runtime / installed evidence:**

- SHALL_V7_UNIFIED_SPENDING default false: app.js:824-832 sets v7UnifiedSpending = process.env.SHALL_V7_UNIFIED_SPENDING === '1'; legacy v7BudgetEnforcement also default false. grep of scripts/packaging/launch paths found no place setting either flag (only source manifest evidence lists them).
- With unified flag ON, legacy /api/v1/v7/budget routes are refused with a pointer to /api/v1/v7/spending (app.js around 6876-6910, 8139); the v3-client Budget section still calls /api/v1/v7/budget (v3-client.js:18564, 17783-17796) → enabling the flag would leave the only Budget UI on an error path.
- v7-p004-spending-runtime.md status: BUILT FIXTURE_TESTED VERIFIED_TEST; owner configuration required before paid work: POST /v7/spending/budgets + billing permission; no migration from legacy limits; with flag ON an unbounded prompt is denied unpriced_charge_blocked.
- No forecast code in spending modules: grep 'forecast' in packages/shall-product/src (spending/budget) and spendingRuntime found none; the only 'forecast' hit is AWS Cost Explorer passthrough at app.js:5561.
- Actual cost: app.js:7080-7106 passes optional v7NightShiftActualCost (default null) into nightShift spending actualCostMinor; main prompt reconcile uses estimator/reported usage; no provider billing API or invoice is imported anywhere.
- Separate usage ledger: outcomeEconomics.js:125-141 recordUsage/listUsage with amountUsd, manual/captured source flags; usage route at app.js:15816; no reconciliation with SpendingAuthority receipts.
- Latest recorded L4 at 6287effa includes the direct suites; L4 evidence is 20 commits older than HEAD.

**Security notes:**

- Default OFF means no prompt spending enforcement: with neither SHALL_V7_UNIFIED_SPENDING=1 nor SHALL_V7_BUDGET_ENFORCEMENT=1, goalAwarePromptWorker has no pre-dispatch budget gate (app.js:7232, 7299-7350; spending doc 'flag OFF: prompt gate is exactly the pre-existing one; otherwise skipped'). That is a governance gap, not a secret leak.
- When ON, the authority is fail-closed: unknown/unpriced cost has amountMinor null (never zero), paid use without a bounded ceiling is blocked unless billing permission exists, unresolved unknown blocks overlapping scope, reservations atomic before dispatch. This is the desired direction.
- State is an unkeyed sha256 envelope (spendingRuntime.js:10-11,267-305): tamper-evident against accidental edits, not a MAC; an attacker with write access can recompute it.
- Actual cost is caller/injected seam supplied (v7NightShiftActualCost default null); a compromised or buggy estimator can under-report. No provider-signed billing evidence exists.
- Owner-only routes; non-owner usage reads require tenant cost authority (w58 authz, app.js:3204-3216); budget mutations owner-only.
- Single JSON state row plus receipts stored together; unbounded growth/retention could cause DoS on every mutation full serialize (check retention policies before setting caps).

**Known critical defects:**

- Unified spending authority is default-off and not enabled by packaging: no enforcement unless an operator sets an env flag. Legacy budget enforcement is also opt-in.
- No unified spending UI: v3-client still renders legacy /api/v1/v7/budget; enabling unified mode returns 409/legacy refusal for that UI (app.js:8139; v3-client:18564).
- No forecast/projection: only cloud AWS Cost Explorer forecast passthrough (app.js:5561); no burn-rate or month-end spend forecast for AI usage.
- Multiple cost ledgers not reconciled: SpendingAuthority receipts vs outcomeEconomics usage (amountUsd, manual/captured) vs game studio monthly budget/cost events vs /api/v1/cost cloud; totals can disagree.
- Actual cost is optional/injected (default null) and no live provider invoice/billing integration; actual vs estimated coverage is seam-dependent.
- All usage/receipts live inline in one workforce_settings JSON state; no retention/archival policy verified; full-state digest/writes could be heavy.

**Missing functionality:**

- Owner-approved default-on enforcement configuration (or explicit documented opt-in) with migration/typing of legacy budgets.
- Spending settings UI: budgets/limits/reservations/receipts/unknown resolution/billing permissions/unattended profiles (API exists).
- Forecast/burn-rate/month-end projection using measured/estimated kinds and explicitly unknown.
- Provider actual billing ingestion/reconciliation and per-user/agent attribution beyond scope hierarchy.
- Reconcile outcome economics usage ledger and game studio budgets with spending authority (single source).
- Retention/pagination for receipts/usage entries; alerting on warnings.

**Duplication risks:**

- BudgetLedger legacy state (v7.runtime.state.v1 + /v7/budget) vs SpendingAuthority state (v7.spending.state.v1 + /v7/spending): both exist; code says never both gates active, but state/route/UI duplication remains.
- Outcome economics usage records with amountUsd duplicate cost data; no shared id/receipt reference to SpendingAuthority.
- Game studio monthly budgets/cost-events are a separate budget subsystem; /api/v1/cost cloud AWS forecast is yet another cost surface.

**Bottlenecks:**

- Opt-in flag + missing UI means the governance value is unrealized in the installed product.
- Single SQLite connection + synchronous full-state serialize/read on each prompt reserve/reconcile; scheduler tick preflight loop; no caching.
- No live estimate for providers: unpriced requests fail closed (intended) but require owner configuration before paid work; no estimator means blocked paid work.

**Remediation recommendation:**

- {'step': 'Owner decision + default-on gate behind a clear rollback flag; migrate/seed legacy budgets or explicitly retain legacy mode; add a startup warning if no estimator/budget exists.', 'priority': 'P1', 'effort': 'S-M (2-4 pd)'}
- {'step': 'Wire a unified spending UI to /api/v1/v7/spending/status|budgets|reservations|receipts|unknown|billing-permissions and make the legacy Budget panel redirect/adapt when unified is enabled (no 409 dead-end).', 'priority': 'P1', 'effort': 'M (3-5 pd)'}
- {'step': 'Add a forecast endpoint computed only from recorded measured/estimated usage (exclude unknown, label assumptions), with tests; show variance actual vs estimated.', 'priority': 'P1', 'effort': 'M (2-4 pd)'}
- {'step': 'Consolidate ledgers: reference SpendingAuthority receipt ids from outcome economics or mark one deprecated; align game studio budget or clearly scope; add reconciliation test.', 'priority': 'P1', 'effort': 'M (3-5 pd)'}
- {'step': 'Add actual-cost adapters (provider usage receipts/estimates) with explicit unknown when unavailable; add retention/archival for receipts.', 'priority': 'P2', 'effort': 'M (3-5 pd)'}

**Acceptance criteria:**

- Owner can enable unified spending without any UI 409/route mismatch; Settings Budget shows budgets, status, reservations, receipts, unknown and billing permissions; flag OFF path unchanged.
- An unbounded paid prompt is blocked when enforcement is on; a bounded budgeted request reserves exactly one hold atomically and reconciles/releases with no invented cost; unknown blocks overlapping scope until resolved (existing tests + new runtime test).
- Forecast output is derived only from recorded usage kinds and labels unknown data; no fabricated number exists.
- A single receipt id links spending use to attribution/ledger; outcome economics or game budget is marked deprecated or reconciled.
- Actual vs estimated vs unknown totals are visible and consistent across routes for a fixture scenario.

**Required validation:**

- node --test packages/shall-product/test/budgetLedger.test.js packages/shall-product/test/spendingAuthority.test.js apps/local-runtime/test/v7-p004-spending-runtime.test.js apps/local-runtime/test/v7-p004-unified-spending-independent.test.js apps/local-runtime/test/v7-direct-execute-spending.test.js packages/shall-product/test/outcomeEconomics.test.js
- Add + run UI tests for flag ON/OFF budget page; forecast unit tests; cross-ledger reconciliation tests.
- npm run local:l0/l1 targeted after changes; no live billing network call in this audit.

---

### 15 · Autonomous Research Engine

| Field | Value |
|---|---|
| ID / name | **15 — Autonomous Research Engine** |
| Cluster | E — Ecosystem |
| State | **9 — Missing entirely** (audit label: Missing entirely) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* Wave E-2 (proposed; Lead to confirm) - spec first, build after ecosystem P0/P1 closures |
| Milestone | Wave E-2 (proposed; Lead to confirm) - spec first, build after ecosystem P0/P1 closures |
| Module / repo | None dedicated. Adjacent reusable pieces: packages/shall-knowledge (provenance fields), packages/shall-product/src/challenger.js (claim/evidence taxonomy), packages/shall-plugins/src/local-adapters.js (approved-origin Playwright fetch), apps/local-runtime/src/captureService.js (consent boundary). |
| Owner area | Knowledge & Research (proposed) — No CODEOWNERS file exists in the repo; no writer is named for this capability. |
| Dependencies | Model provider execution (shall-execute prompt worker); Approved-origin retrieval (Playwright adapter / preview CDP or a new allowlisted HTTP fetcher); Knowledge store (shall-knowledge); Classification and egress policy (shall-classification, egressPolicy); Evidence/freshness primitives (Reality capability evidence, ChallengerService) |
| Complexity | **XL** |
| Effort estimate range | 8-14 engineer-weeks (estimate; spec + schema first, fixture-only MVP 3-5 weeks) |
| External blockers | No live-web egress approval/budget exists; do not access the network for this audit or the MVP.; Provider quota/credential policies still apply to any research loop. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “15. Autonomous Research Engine” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Plan and execute multi-source research, extract typed claims, keep source-backed citations and freshness, detect contradictions and produce an auditable evidence-based report. Engineering: allowlisted retrieval, source snapshots/hashes, claim/freshness model, contradiction detection and a bounded research loop.

**State rationale (audit, 9 — Missing entirely):** No research planner, retrieval, citation, claim, freshness or contradiction engine exists. The only 'research' artefacts are a chat-mode label, a static V7 routing example and unrelated Challenger/release provenance uses of the word claim/contradiction.

**Primary source files:**

- `apps/local-runtime/src/v3-client.js: 633, 4942 — MODE_HELP.research ('Gathers and summarizes context without edits.') and the /research slash-command mapping: presentation only, no engine behind it.`
- `apps/local-runtime/src/v3-client.js: 27531, 27538 — V7 routing UI static example task/agent ('Summarise the approved brief with citations.', capabilities:['research']); sample data, not an execution path.`
- `packages/shall-product/src/challenger.js: 6-8, 15, 62-70 — CHALLENGE_TYPES include supporting_evidence/contradictory_evidence/assumption; CHALLENGE_FACT_CLASSES fact/estimate/opinion/unknown; manual independent-review points with confidence. Reusable claim taxonomy, not automated research.`
- `packages/shall-knowledge/src/index.js: 34-58 — Knowledge upsert stores sourceUri, gitRev, docVersion, contentHash, verificationStatus, updatedAt: provenance storage exists, no retrieval/citation pipeline.`
- `packages/shall-product/src/reality.js: capability evidence freshness TTL model (used by v3-client.js:12171-12270) — Freshness TTL/observedAt/stale is modelled for capability evidence; reusable pattern for source freshness.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 0 dedicated tests for this capability (capability absent or contract-only); see note for adjacent reusable suites.

- Counts copied from audit: tests **0**, pass **0**, fail **0**, skipped **0**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - Zero dedicated research tests exist. Adjacent reusable suites measured separately: 27 pass / 0 fail across packages/shall-knowledge/test/knowledge.test.js, packages/shall-knowledge/test/governance.test.js, packages/shall-product/test/challenger.test.js and packages/shall-flow/test/flow.test.js (flow is unrelated; the 27 figure includes it).
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- No route, worker, schema, migration or seeded data for research planning/retrieval/citations was found by repo-wide grep across packages/*/src and apps/local-runtime/src.
- No claims/citations/research tables exist in packages/shall-store/migrations (grep found only shall_account_migration_claims and 0026_challenger).
- No runtime verification is possible because the capability is absent; the /research mode label is the only user-facing trace.

**Security notes:**

- Nothing implemented, so no direct attack surface yet.
- A future engine must treat fetched web content as untrusted: prompt-injection defence, SSRF/egress allowlist, page-size/time caps, source classification, redaction before storage, no secret/session leakage into fetched URLs.
- Citation integrity needs immutable source snapshots or content hashes and retrieval timestamps; otherwise 'cited' claims can silently drift.

**Known critical defects:**

- Capability absent while the /research mode label may imply retrieval that does not exist; there is no evidence, citation, freshness or contradiction output.

**Missing functionality:**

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

**Duplication risks:**

- ChallengerService already owns challenge/evidence types and fact classes; do not create a second claim taxonomy.
- Do not build another browser fetcher: the Playwright adapter and PreviewService already have origin allowlists and bounded evidence capture.
- Reality evidence freshness TTL should be reused rather than a parallel freshness field convention.

**Bottlenecks:**

- No agent-visible retrieval tool is exposed today (only read-only local tool adapters and preview browser routes).
- No research loop budget/guardrail implementation exists; model/provider quota handling would be needed.
- Any live-web path needs an explicit egress decision, which is not present in the repo's founder decisions.

**Remediation recommendation:**

- 1. Write a short spec and claim/citation schema that reuses CHALLENGE_FACT_CLASSES and knowledge provenance fields; decide whether citations are source snapshots + hashes or live links + hashes.
- 2. Add additive tables research_runs/research_sources/research_claims with project scope, status, budgets and timestamps.
- 3. Add one allowlisted retrieval adapter (reuse Playwright/CDP origin allowlist; never arbitrary URL/command) with size/time caps and egress audit.
- 4. Implement a planner->collector->extractor->verifier->synthesizer loop inside the existing prompt-queue worker lease/cancel model; cap iterations/cost.
- 5. Reuse ChallengerService types for assumptions/contradictions and the Reality TTL pattern for freshness; mark unsupported claims as unknown, never asserted.
- 6. Test with deterministic offline fixtures only; add a golden evaluation set before any live-web claim.

**Acceptance criteria:**

- A research run produces claims each linked to a source id with retrievedAt and content hash, or is explicitly marked unsourced.
- Freshness state is computed from a TTL and shown per source/claim; stale sources are flagged not silently reused.
- Contradicting sources are recorded as contradictions with both citations.
- Retrieval is allowlist-only; arbitrary URLs/hosts are refused with an audited policy error.
- Run has bounded iterations/cost and can be cancelled; no secret appears in a citation or report.
- Offline tests cover supported/unsupported/contradicted/stale claims and prompt-injection fixtures.

**Required validation:**

- Focused unit tests for claim typing, citation hash and freshness TTL
- Fixture-only end-to-end research run test
- Policy tests for disallowed origins/hosts and oversize pages
- Secret-scan/egress audit assertions
- Manual owner review of one synthetic report before any live-web use

---

### 16 · Visual Computer Control

| Field | Value |
|---|---|
| ID / name | **16 — Visual Computer Control** |
| Cluster | E — Ecosystem |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P1** |
| Wave | 1 — *audit proposal:* Wave E-1 (browser closure) then Wave E-3 (native desktop) - proposed, Lead to confirm — later: 3 |
| Wave note | Wave E-1 browser closure, then Wave E-3 native desktop. |
| Milestone | Wave E-1 (browser closure) then Wave E-3 (native desktop) - proposed, Lead to confirm |
| Module / repo | apps/local-runtime/src/captureService.js; apps/local-runtime/src/app.js preview/capture routes; packages/shall-product/src/previews.js; packages/shall-product/src/capturePolicy.js; packages/shall-plugins/src/local-adapters.js (playwright); migrations 0034-0042. |
| Owner area | Runtime Platform - Preview/Computer Control (proposed) — No CODEOWNERS; owner must be assigned before native work. |
| Dependencies | Chrome executable (resolveChromePath, SHALL_CHROME_PATH) and CDP WebSocket; playwright-core 1.66.1 (package.json:35) + Chromium binary; Owner session + project scope; macOS TCC Screen Recording/Accessibility for OS-level control (not implemented); approval store for external-write actions (reuse approvals) |
| Complexity | **XL** |
| Effort estimate range | 6-10 engineer-weeks for full closure (browser/agent-on-browser subset 2-3 weeks; native macOS desktop executor 3-5 weeks) |
| External blockers | macOS Screen Recording and Accessibility TCC prompts require a human 'Allow' on a signed app (D-04 manual lane); Windows/mobile hosts unavailable.; No remote desktop/VM automation is authorised; live UI verification is a manual gate. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “16. Visual Computer Control” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Let the owner or an approved agent safely observe and operate graphical apps/browsers: screenshots, DOM/accessibility, typed input, bounded multi-step actions, approvals, redaction and macOS permission handling. Engineering: consent-gated capture state machine, CDP browser runs over allowlisted hosts and a native desktop executor.

**State rationale (audit, 4 — Partially implemented):** Real browser capabilities exist (owner-triggered Chrome CDP script runs: navigate/click/fill/wait, screenshot capture, annotations, host allowlist, playwright-core adapter) and a consent/permission state machine exists. Missing: desktop/OS input and screenshot execution, agent-initiated loops, live streaming, screenshot interpretation, and an executor for the capture consent plan.

**Primary source files:**

- `packages/shall-product/src/previews.js: 1-15, 107-167 — PreviewService; runBrowserSteps launches headless Chrome via CDP; only navigate/click/fill/wait; Fetch.requestPaused blocks non-allowlisted HTTP(S) hosts; keeps up to 50 blocked URLs.`
- `packages/shall-product/src/previews.js: 169, 227, 251-305, 355-391, 450-467, 215 — Session create/takeover/returnControl, assertAgentCanOperate, runSteps (1-12 steps), capture browser screenshot; labels.streamingImplemented:false.`
- `packages/shall-product/src/capturePolicy.js: 1-27, 58-91, 628, 1475 — Pure capture consent state machine (preview -> permission_pending -> consented -> dispatched/completed/failed/cancelled/denied/revoked/expired); no I/O, no capture; requires exact preview digest + explicit confirm; finder + screenshot action catalog, crop/redaction metadata.`
- `apps/local-runtime/src/captureService.js: 1-33, 50-70, 139 — Host bridge: realpath/lstat root containment, authorize hook before preview and dispatch, opt-in default off, metadata-only dispatch plan; explicitly says executing crop/redaction pixels is a host/native executor job.`
- `apps/local-runtime/src/app.js: 14952-15439 — Capture routes: preview/permission/consent/dispatch/complete/fail/cancel/revoke/audit/opt-in behind withCaptureAuth and v7 sink gates.`
- `apps/local-runtime/src/app.js: 15978-16002 — Preview routes: sessions, takeover, instructions, capture, navigate, click, run, script-runs, captures, annotations; owner-only via auth-gate fallthrough at app.js:3615.`
- `apps/local-runtime/src/app.js: 2217, 2275, 3615 — authGateAuthorizeRequest: /api/v1/capture bypasses the generic gate because withCaptureAuth guards it; preview routes have no explicit branch and fall through to instance-owner-only.`
- `packages/shall-plugins/src/local-adapters.js: 984-1176 — playwright local adapter: loads playwright-core (optional configured path), runs one approved URL, returns status/title/console errors/bounded PNG screenshot; approved origin/path checks; missing tool reports remedy.`
- `packages/shall-plugins/src/catalog.js: 847-862 — Playwright catalog entry: prerequisite approved URL, limitation 'not a general test runner; opens one approved URL'; no arbitrary scripts.`
- `apps/local-runtime/src/v3-client.js: 16628, 16651, 16669 — Capture UI states 'No executor is wired to this plan' / no screen capture, clipboard read or writes, and lists metadata-only dispatch actions.`
- `packages/shall-store/migrations/0034_preview_sessions.sql: whole file — Preview session/control events schema; related 0037 captures, 0038 annotations, 0040 browser actions, 0041 script runs, 0042 blocked requests.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 70 tests for this capability: 70 pass / 0 fail / 0 skipped across 8 file(s).

- Counts copied from audit: tests **70**, pass **70**, fail **0**, skipped **0**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - 28 pass across previews.test.js + capturePolicy.test.js; 42 pass across the 6 runtime files. v65-playwright-live (4 tests) ran a real installed-playwright-core HTTP probe and a temp file:// page in this audit. The opt-in v64-capture-live-e2e.test.js (Chromium E2E) was not run.
- Audit-listed test files: `packages/shall-product/test/previews.test.js`, `packages/shall-product/test/capturePolicy.test.js`, `apps/local-runtime/test/v64-capture-service.test.js`, `apps/local-runtime/test/v64-capture-routes.test.js`, `apps/local-runtime/test/v64-capture-ui-polish.test.js`, `apps/local-runtime/test/v5-preview-api.test.js`, `apps/local-runtime/test/v10-r02-w581-f4-preview-hardening.test.js`, `apps/local-runtime/test/v65-playwright-live.test.js`
- Key tests: preview sessions enforce authorized scope and owner/agent control handover; preview captures are owner-triggered, authorized-domain bounded and stored as explicit screenshot evidence; preview script runs validate bounded steps and record completed/failed script evidence; V6.4 capture routes ... opt-in/permission digest/consent; playwright live: default npm-installed runtime runs the real HTTP probe (no module/executable overrides)
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- v65-playwright-live passed in this audit: default repo runtime resolved playwright-core and executed a real local HTTP probe plus a temp file:// page inside approved roots.
- Routes are wired in app.js (capture 15211-15439; previews 15984-16002) and covered by app-level tests.
- No desktop/OS input driver exists: no CGEvent/AXUIElement/clipboard/screen capture implementation was found; the macOS Swift host mentions no such APIs (packaging/macos/native/ShallHost.swift grep).
- captureService dispatch is a plan only; the UI says 'No executor is wired to this plan' (v3-client.js:16651) and captureService.js:24-28 defers pixel/crop/redaction work to a native executor.
- v64-capture-live-e2e.test.js:220 is opt-in (SHALL_V64_CAPTURE_E2E=1) and not part of the default suite.

**Security notes:**

- Good: preview scripts run in an isolated temp Chrome profile; only authorized hosts are navigated; HTTP(S) subresource requests outside the allowlist are failed via CDP Fetch; preview routes are owner-only by auth-gate fallthrough; capture routes use withCaptureAuth; consent is bound to a digest and requires explicit confirm.
- assertAgentCanOperate (previews.js:305) has no caller in app.js: agent-initiated gating is dead code; today every script/capture route is an owner action, but the existence of the method may mislead future wiring.
- CDP Fetch interception covers HTTP(S) request URLs only; WebSocket/non-HTTP traffic is not covered (documented V5 limit). Blocked URL evidence is capped at 50 per run.
- Preview routes rely on the generic owner-only fallthrough rather than explicit per-route wiring; a future auth-gate allowlist edit could widen them accidentally. Add an explicit branch.
- Capture consent covers Finder selection + screenshot metadata but no pixel capture/redaction is executed by this runtime; stored preview screenshots are raw PNGs in data/previews without automated redaction.
- Recorded screenshots may show secrets/personal data; access is project-scoped file serving and no-store, but there is no retention/expiry policy found.

**Known critical defects:**

- No executor consumes the capture consent dispatch: crop/redaction metadata is never applied; 'Mark complete' is manual (v3-client.js:16628).
- Only browser screenshot capture is supported (previews.js:453 rejects non-browser sessions) although PREVIEW_KINDS lists desktop, mobile_emulator, terminal, code_editor.
- No live stream: labels.streamingImplemented:false (previews.js:215); no screenshot interpretation, no automatic annotations.
- Agent operation gate method exists but is unused by routes (grep assertAgentCanOperate -> only its own definition).
- Browser steps are limited to 1-12 navigate/click/fill/wait; no hover/drag/upload/shortcut/touch; no conditions/loops; no desktop or emulator actions.
- No OS accessibility-tree reading, no clipboard, no multi-monitor, no TCC permission request execution; permission state is only a modelled state string.
- No test in the default suite executes the real Chrome capture E2E (opt-in test skipped by default).

**Missing functionality:**

- OS-level screenshot, keyboard/mouse injection, accessibility tree (macOS AX / Windows UIA)
- Native executor for capturePolicy dispatch + pixel redaction/crop application
- Agent-initiated bounded computer-use loop and tool exposure with per-action approval
- Real permission request/denial handling for macOS Screen Recording/Accessibility
- Live screenshot stream and screenshot interpretation
- Mobile emulator, terminal and code-editor previews
- Per-action rate limits, global stop kill switch for computer use
- Retention/expiry policy for captured screenshots

**Duplication risks:**

- Three browser/screenshot surfaces: PreviewService (CDP capture + runBrowserSteps), Playwright local adapter (one approved URL + optional screenshot), capturePolicy screenshot consent (metadata). They should share one allowlist/policy core rather than diverge.
- captureService.capture routes and /api/v1/previews/:id/capture both store screenshot evidence under different schemas; a unified evidence model is advisable.
- A new native desktop driver would be a fourth input path if not routed through the existing preview/session control model.

**Bottlenecks:**

- Chrome binary path/version availability; headless-only; one isolated temp profile per run (safer but slow, no session continuity).
- No cross-platform native driver or macOS TCC automation; human permission grant required.
- Script step count/time caps and 30s timeout bound usefulness for long workflows.
- Owner-only routes mean agents cannot use this today; enabling agents requires auth/approval changes, not just UI.

**Remediation recommendation:**

- 1. Decide scope: browser-only computer control vs OS desktop. Browser-only closure can reuse PreviewService, but wire explicit owner-only/agent auth branches and call assertAgentCanOperate for agent actors with per-session approval.
- 2. Build a native executor for capturePolicy dispatch (Swift host/Electron): real TCC permission request, screen capture, apply crop/redaction pixels, write to authorized destination, then complete()/fail(); add an E2E test with a synthetic local page.
- 3. Add per-action approval for external-write/OS actions, reuse approvals store with digest + single-use binding (same pattern as S-01).
- 4. Add a bounded observation->act loop with accessibility snapshot + screenshot, max steps/time/cost, and a kill switch; never allow arbitrary scripts.
- 5. Add screenshot retention/expiry and automatic redaction-on-capture; log network/egress evidence.
- 6. Extend tests: agent-gate negative tests, CDP egress coverage, permission state transitions, redaction pixel verification, cross-platform skip declarations.

**Acceptance criteria:**

- An agent-initiated action is refused unless the session is active with agent control, a scoped approval exists and the action is in allowedOperations.
- capturePolicy dispatch executes on the host: crop/redaction applied, destination confined to approved roots, complete() recorded; denial paths tested.
- macOS permission request/deny state is surfaced with real TCC behaviour (or documented manual grant).
- Every browser action run has a host allowlist, bounded steps/time and a blocked-request record; no out-of-host navigation.
- No screen/clipboard/file is captured or written before explicit opt-in + per-action consent; audit contains ids/codes only.

**Required validation:**

- Unit tests for preview control transitions and script validation
- Chrome/CDP live run on allowlisted + non-allowlisted origin with blocked log assertion
- Native executor integration test with synthetic files only (no user data)
- Negative security tests: expired/revoked consent, digest mismatch, foreign origin, owner-not-in-control
- Cross-platform capability declaration / skip reasons

---

### 17 · Workflow Studio

| Field | Value |
|---|---|
| ID / name | **17 — Workflow Studio** |
| Cluster | E — Ecosystem |
| State | **8 — Planned but not implemented** (audit label: Planned but not implemented) |
| Priority | **P1** |
| Wave | 4 — *audit proposal:* After V8.1 Agent Studio G1; proposed Wave E-2 |
| Wave note | Gate-dependent: audit proposes Wave E-2 only after V8.1 Agent Studio G1 gate. |
| Milestone | After V8.1 Agent Studio G1; proposed Wave E-2 |
| Module / repo | No studio module. Adjacent: packages/shall-agents/src/agentStudioContracts.js (pure workflow validation), packages/shall-product/src/autoTeam.js (plan DAG), packages/shall-flow/src/index.js (stage state machine), packages/shall-execute/src/scheduler.js (durable prompt queue), apps/local-runtime/src/scheduleExecutor.js. |
| Owner area | Agent Studio / Workflow Platform (proposed) — Depends on Agent Studio G1 gate; no owner assigned. |
| Dependencies | Agent Studio contracts G0 (pure) and G1 gate; shall-execute prompt queue scheduler + scheduleExecutor; Auto Team plan DAG validators; approval store and policy decision; shall-flow stage machine for work items; UI/design system for a builder surface |
| Complexity | **XL** |
| Effort estimate range | 8-12 engineer-weeks for builder + runtime (service/dry-run/execution MVP 3-5 weeks) |
| External blockers | Agent Studio G1 gate not passed (founder steer holds full Agent Studio UI/runtime/workflows/evaluation/deployment until then).; No external dependency otherwise; build on local prompt queue. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “17. Workflow Studio” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Visually author, validate, version, dry-run, template, import/export and execute multi-step workflows over a reusable execution engine. Engineering: workflow definition/DAG CRUD, run history and validation on the scheduler/prompt pipeline.

**State rationale (audit, 8 — Planned but not implemented):** No workflow definition CRUD, visual builder, DAG editor, dry-run, version/history/import/export or template gallery exists. Only pure Agent Studio workflow/team contract validators (unwired) and Auto Team plan DAG helpers exist; real execution primitives are reusable.

**Primary source files:**

- `packages/shall-agents/src/agentStudioContracts.js: 1-20 — Header explicitly says PURE contract layer, deliberately NOT wired into app.js, routes, dispatch, scheduler or any Agent Studio UI; G0 contracts are not delivery.`
- `packages/shall-agents/src/agentStudioContracts.js: 108-129, 1044-1165 — Schemas workflow/team; validateWorkflowGraph, validateWorkflow, createWorkflow, validateTeam, validateRunGraph (2141) - validated exit conditions/approval references but pure data contracts only.`
- `packages/shall-product/src/autoTeam.js: 406-536, 538-589, 590-816 — validateDependencyGraph (duplicate ids, unknown/self deps, cycle detection), topologicalLevels, validatePlan, buildTeamPlan; editPlan/assignPlan/activatePlan - team task plan helpers, not a generic workflow studio.`
- `packages/shall-flow/src/index.js: 8-38, 40-72, 74-130 — WorkflowService for Kanban work item stages with mandatory evidence and Definition of Done; a stage state machine, not a workflow definition/builder.`
- `apps/local-runtime/src/app.js: 9949-9977, 10500-10520 — Auto Team plan routes (create/edit/validate/activate/schedule/handoffs/reviews) and flow board/transition routes are wired; no /workflows routes exist.`
- `packages/shall-execute/src/scheduler.js: 1-20 — Durable prompt scheduler with atomic claims, leases, bounded concurrency - reusable execution substrate; it executes prompts, not workflow steps.`
- `apps/local-runtime/src/scheduleExecutor.js: 98, 660, 761 — ScheduleExecutor claims occurrences and materializes prompt runs; reusable for time-triggered steps; default OFF.`
- `scripts/ci/verify-workflow-triggers.mjs: whole file — CI workflow_dispatch-only validator tested by v10-local-workflow-triggers.test.js - GitHub CI policy, NOT a product Workflow Studio feature.`
- `apps/local-runtime/src/v3-client.js: 142, 4092 — Workflow appears as a marketplace category and in specs/templates copy; no workflow studio view/route.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 80 tests for this capability: 80 pass / 0 fail / 0 skipped across 7 file(s).

- Counts copied from audit: tests **80**, pass **80**, fail **0**, skipped **0**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - 73 pass across the 6 agent/autoteam files (shared with Capability 20) plus 7 pass in flow.test.js. No workflow-studio-specific tests exist: agentStudioContracts.test.js covers pure validation only; flow.test.js covers stage transitions only.
- Audit-listed test files: `packages/shall-agents/test/agents.test.js`, `packages/shall-agents/test/agentStudioContracts.test.js`, `packages/shall-workforce/test/workforce.test.js`, `packages/shall-product/test/autoTeam.test.js`, `apps/local-runtime/test/v7-routing-team-wiring.test.js`, `apps/local-runtime/test/v10-b3-autoteam-explain.test.js`, `packages/shall-flow/test/flow.test.js`
- Key tests: validateDependencyGraph/validatePlan cycle cases in autoTeam.test.js; Agent Studio contracts validation (28 tests); work items enforce evidence at stage transitions (flow tests)
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- No /api/v1/workflows*, workflow definition table, workflow run table or workflow studio UI exists (repo-wide grep for workflow/DAG/builder hits only unrelated modules, Agent Studio contracts, CI validator and copy).
- grep shows agentStudioContracts is imported only by its own test (no app.js/runtime import).
- Auto Team plan routes are wired and tested; scheduling a plan uses workforce_settings persistence and does not execute steps by itself.
- No visual canvas/node editor library or module is referenced in the repo.

**Security notes:**

- Pure Agent Studio contracts already reject inline credentials, absolute paths, unbounded cycles, invalid approval binding and execution-owner conflicts (tests present). Reuse these validators at every write boundary rather than inventing new rules.
- A builder must enforce per-workflow tool permissions + write-scope envelopes (AutoTeam allowedTools/writeFiles pattern), approval gates and a server-side dry-run that cannot execute side effects.
- Any import must be schema-validated and untrusted input; no arbitrary code/expressions in workflow definitions.

**Known critical defects:**

- Capability absent. Adjacent partial pieces must not be reported as Workflow Studio: Auto Team plan DAG is a team-task planning helper; Agent Studio workflow schema is pure and unwired; the CI workflow validator is unrelated.

**Missing functionality:**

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

**Duplication risks:**

- Multiple graph notions already exist: AutoTeam task dependency graph, Agent Studio workflow graph, shall-flow stage order, projectDependencyGraph. A Workflow Studio must reuse Agent Studio workflow schema + AutoTeam DAG validation instead of adding a fourth bespoke DAG engine.
- Do not create another executor: reuse durable prompt scheduler/worker lease or ScheduleExecutor materialization.
- Do not create another template system: Agent Studio team/workflow contracts + Auto Team workspace templates already define shapes.

**Bottlenecks:**

- Agent Studio G1 gate is not passed; UI/runtime work is held by crosswalk (AS-01..AS-20 pending).
- The prompt queue executes prompt materialisations, not generic typed steps; a step adapter layer is required.
- app.js has a large line-budget gate, so new work should live in its own module rather than adding routes inline.

**Remediation recommendation:**

- 1. Decide the canonical model: freeze Agent Studio `workflow` + `team` contracts as the definition format (G0), give each definition immutable content-digest revisions.
- 2. Build a `workflowStudio` service module (own file, own routes) with create/validate/dryRun/publish/list/get/delete and provenance/authz; reuse validateWorkflowGraph + validateDependencyGraph.
- 3. Adapter execution: map workflow steps to existing prompt queue tasks / ScheduleExecutor materialisation; no new queue. Add per-step retry via scheduleRetry semantics if needed.
- 4. Add JSON import/export with round-trip digest + schema/version compatibility reuse (checkSchemaCompatibility/migrateDocument in agentStudioContracts).
- 5. Add a small UI builder only after the service and dry-run are proven; gate behind a flag.
- 6. Tests: pure validator cases, dry-run no-side-effect assertions, version immutability, import/export round-trip, authz, cycle/unsafe-approval negative cases.

**Acceptance criteria:**

- A workflow definition is schema-validated (rejecting cycles, unknown tools, inline secrets, unscoped write steps) and stored as immutable content-digest revisions.
- Dry-run returns the planned steps/effects with zero writes, requests or side effects.
- Publish -> run -> history round trip uses the existing prompt queue/schedule executor and records per-step status/errors.
- Import/export round-trips without loss and rejects schema-version mismatch or tampered digest.
- Templates exist and are installable per workspace; permissions/approvals enforced server-side.
- Run history is queryable and cancellation/retry is bounded.

**Required validation:**

- Pure validation unit tests (reuse/add to agentStudioContracts.test.js and autoTeam.test.js)
- Dry-run side-effect absence test (spy/no DB writes, no network)
- App-level route/authz tests for owner/member/observer
- Execution integration test using a temp SQLite runtime + prompt queue stub
- Import/export fixture tests incl. tampered/unknown version refusal

---

### 18 · Event-Driven Automation

| Field | Value |
|---|---|
| ID / name | **18 — Event-Driven Automation** |
| Cluster | E — Ecosystem |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P0** |
| Wave | 1 — *audit proposal:* Wave E-1 (next available ecosystem wave) - proposed, Lead to confirm |
| Milestone | Wave E-1 (next available ecosystem wave) - proposed, Lead to confirm |
| Module / repo | packages/shall-product/src/schedules.js, scheduleRetry.js, scheduleApproval.js, proactive.js, proactiveWebhook.js, offlineOutbox.js; packages/shall-collab/src/index.js; apps/local-runtime/src/scheduleExecutor.js, scheduleRunNowHttp.js, resourceSchedulerAdapter.js, app.js schedule routes/timer. |
| Owner area | Runtime Platform - Scheduling & Automation (proposed) — S-01/S-03 had named workers historically; no CODEOWNERS exists. |
| Dependencies | SQLite canonical store (prompt_runs, schedules, schedule_* tables); DurablePromptScheduler + prompt worker (shall-execute scheduler.js); approvals store for external_write/grid per-run approvals; owner authz + v7 boundary sink gates; provider worker lease/heartbeat and stop-control barrier; optional outbound network only for allowlisted webhook ORIGINS |
| Complexity | **L** |
| Effort estimate range | 3-5 engineer-weeks (event-trigger layer + inbound webhook + webhook retry; estimates) |
| External blockers | None for local event triggers. Inbound webhook exposure to the internet needs an explicit host/exposure decision and is not required for local-only mode. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “18. Event-Driven Automation” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Run automations from time, events, triggers and webhooks with durable scheduling, dedupe, retry/backoff, approvals, idempotency and observability. Engineering: reuse ScheduleService/ScheduleExecutor, add a trigger registry/ingress and bounded outbound delivery.

**State rationale (audit, 4 — Partially implemented):** Time-based automation is mature: recurring schedules (timezone/DST/quiet hours/overlap/failure/missed-run policies), opt-in ScheduleExecutor materialising real prompt runs, S-03 persistent retry/backoff/budget/breaker, S-01 per-run approvals, outbound proactive webhook with HMAC. Missing: generic event->action triggers, inbound webhook receiver, event bus/subscribers, event conditions/filters, trigger registry, event replay. Outbound webhook has no retry/backoff.

**Primary source files:**

- `packages/shall-product/src/schedules.js: 50-105 — Vocabulary: SCHEDULE_FREQUENCIES hourly/daily/weekly/monthly (no cron/event), actions, overlap/failure/missed-run policies, date/timezone/history/delivery limits.`
- `packages/shall-product/src/schedules.js: 296, 670, 1191, 1336, 1425-1481, 1573, 1675, 1761, 2902 — enumerateOccurrenceSlots; ScheduleService with create/update/pause/resume/skip/history/delivery/tick/runNow; real persisted occurrence/run/event ledgers.`
- `packages/shall-product/src/scheduleRetry.js: 28-68, 100, 241, 269, 298, 340 — S-03 retry policy defaults/validation; failure classification; dead-letter reasons; deterministic exponential backoff with downward jitter; circuit-breaker state.`
- `packages/shall-product/src/scheduleApproval.js: 37-49, 81-118 — S-01/S-02 approval kind 'schedule.run_now', deterministic marker prefix, single-use binding of approval to the exact schedule snapshot/plan digest.`
- `apps/local-runtime/src/scheduleExecutor.js: 1-33, 98, 468, 660, 737, 761 — Claims eligible occurrences and materialises one real prompt run inside a SQLite transaction; stale-claim reconciliation; retry gate nextRetryAt; passes approval gate; wraps the real prompt worker.`
- `apps/local-runtime/src/app.js: 11552-11670 — All schedule routes: list/create/preview/get/update/pause/resume/skip/run-now/approval-request/approval-revoke/retry/delete/history/delivery; v7 sink gates and owner/authz checks.`
- `apps/local-runtime/src/app.js: 798-803, 16268-16347 — scheduleTickMs default 30_000; autoRunSchedules = SHALL_SCHEDULE_EXECUTOR === '1' (opt-in, default OFF); setInterval ticks the executor only when enabled; timer unref'd.`
- `packages/shall-product/src/proactive.js: 1-16, 46-60, 376-442 — ProactiveService: fingerprint-deduplicated findings, scan run with dryRun; proactive scan has its own persisted schedule.`
- `packages/shall-product/src/proactiveWebhook.js: 1-47 — Outbound webhook: owner allowlist from SHALL_PROACTIVE_WEBHOOK_ORIGINS, optional HMAC sha256 body signature, no redirects, 5s timeout, success dedupe by audit id, failure audit row (timestamped id), no retry/backoff.`
- `packages/shall-product/src/offlineOutbox.js: 1-30, 88-101 — Durable owner-action outbox: commandId idempotency, inflight/acked/failed/conflict states, deterministic exponential backoff, auth pauses, status reconciliation before retry. Reusable delivery substrate; not wired to webhooks.`
- `packages/shall-collab/src/index.js: 5-22, 38-68, 71-110 — Durable agent events (22 types), dedupe by dedup_key, delegation-depth/volume caps, markDelivered, feed/timeline. Event log only: no trigger dispatch/subscription engine.`
- `packages/shall-store/migrations/0067_v66_schedules.sql: 35, 86, 113, 135 — schedules, schedule_occurrences, schedule_runs, schedule_events tables.`
- `apps/local-runtime/src/app.js: 13438-13515 — Proactive scan schedule routes, webhook capabilities (allowlist/hidden secret) and finding webhook delivery route.`
- `apps/local-runtime/src/app.js: 9699, 10296, 14738 — remote-control/events, collab/events, outbox/events endpoints exist as event logs; none is a generic trigger ingress.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 129 tests for this capability: 129 pass / 0 fail / 0 skipped across 12 file(s).

- Counts copied from audit: tests **129**, pass **129**, fail **0**, skipped **0**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - Measured this audit: 9 pass (v7-schedule-run-now.test.js) + 120 pass (remaining 11 files). All tests in these files passed. Not run here: v7-schedules-ui*, live browser, proactive-webhook suites, collab tests.
- Audit-listed test files: `apps/local-runtime/test/v7-schedule-run-now.test.js`, `apps/local-runtime/test/v7-schedule-retry-policy.test.js`, `apps/local-runtime/test/v7-schedule-retry-backoff.test.js`, `apps/local-runtime/test/v7-schedule-run-now-approval.test.js`, `apps/local-runtime/test/v7-schedule-grid-approval.test.js`, `apps/local-runtime/test/v7-schedule-executor.test.js`, `apps/local-runtime/test/v7-schedules-executor-independent.test.js`, `apps/local-runtime/test/v7-schedules-defect-fixes.test.js`, `apps/local-runtime/test/v7-schedules-history-pagination.test.js`, `apps/local-runtime/test/v7-schedules-delivery-projection.test.js`, `apps/local-runtime/test/v66-schedules.test.js`, `apps/local-runtime/test/v10-w745-schedule-owner-authz.test.js`
- Key tests: S-03 classification: transient / rate_limit retryable; auth / approval / validation / permanent never; S-03: retry gate persists across restart; concurrent finish and ticks create exactly one retry run/prompt; S-03: circuit breaker opens on consecutive failures, denies retries during cooldown, probes once after cooldown and closes on success; S-01 grid approval concurrency: Promise.all request replay returns one approval; Promise.all and a raced executor tick claim/materialize/consume exactly once; V7 run-now auth: signed-out 401, same-org observer 403, non-owner writer 403 owner-only, cross-tenant/missing 404
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- app.js wires the full schedule API and an opt-in tick timer; schedule executor tests exercise the real app with temp SQLite and real prompt materialisation.
- The schedule executor is OFF by default: `autoRunSchedules = process.env.SHALL_SCHEDULE_EXECUTOR === '1'` (app.js:803); the delivery route reports executorEnabled/executorTimerActive (app.js:11670).
- FOUNDER_DECISIONS_2026-12-25 records S-03 as IMPLEMENTED + VERIFIED + DEPLOYED (P0) and S-01 as IMPLEMENTED + VERIFIED + DEPLOYED; our tests confirm wiring in this worktree.
- No SSE/WebSocket or inbound webhook route exists in app.js (grep). 'Events' endpoints are read/append logs for remote control, collab, outbox, prompt runs; none dispatches an automation.
- ProactiveWebhookDeliverer is only for proactive finding notifications and requires an explicit owner-allowlisted origin.

**Security notes:**

- Positive: owner-only schedule mutations with authz + cross-tenant 404/403 tests; per-run grid approvals bind exact run/schedule snapshot and are single-use; approval required for external_write; retry classification never auto-retries auth/approval/validation/permanent failures; retry gate persists across restart and concurrent claim tests protect exactly-once.
- Outbound webhook origin allowlist + optional HMAC sha256 over the body; redirects manual; 5s timeout; secret never returned. But signature has no timestamp/nonce (outbound only) and no retry policy.
- ProactiveWebhookDeliverer.#audit inserts audit_events without tenant_id/user_id (proactiveWebhook.js:25) unlike ScheduleService audits that set tenant_id/user_id (schedules.js:1081): multi-tenant audit attribution gap.
- Any future inbound webhook must add signature verification, timestamp/replay window, dedupe key persistence, size/rate limits and owner allowlist; currently none exists.
- Schedule events and payloads contain prompt text; access is owner-only, history is paginated; ensure project scope and redaction rules before exposing more broadly.

**Known critical defects:**

- Schedule executor is opt-in and OFF by default, so a schedule created in the default app will not execute until SHALL_SCHEDULE_EXECUTOR=1 (delivery route exposes the flag state).
- Recurrence vocabulary is only hourly/daily/weekly/monthly - no cron expression, no minute-level granularity, no event trigger condition.
- Failure classification is regex-based (scheduleRetry.js:142-143) and the circuit breaker gates retry admission only; manual external_write recovery requires re-admission via run-now.
- Outbound proactive webhook has no retry/backoff and success-only dedupe; failure rows use Date.now()-suffixed ids; no tenant/user attribution on audit rows.
- FOUNDER_DECISIONS notes S-01 grid approval request/revoke is API-only UI pending (S-02 panel not wired); S-03 has no UI; classification heuristic.
- No generic event bus: collab events are not delivered to subscribers; offline outbox is not used for webhook delivery.

**Missing functionality:**

- Generic event->action trigger engine (event types, filters/conditions, actions)
- Inbound webhook receiver endpoints with signature verification, replay protection, dedupe and rate limits
- Trigger/automation registry and enable/disable UI
- Event schema registry, correlation/causation and replay
- Outbound delivery retries + dead-letter for webhooks (reuse offlineOutbox)
- Notifications/escalation policies beyond proactive finding webhook/OS notify
- Cron expression support or arbitrary intervals
- Unified automation observability (runs across schedules/triggers/webhooks)

**Duplication risks:**

- There are already two tick loops (DurablePromptScheduler in shall-execute and ScheduleExecutor's timer in app.js) plus proactive scan scheduling and autopilot/nightShift: adding a new event bus/scheduler would create a third engine. Build triggers as an adapter into ScheduleExecutor/prompt queue.
- offlineOutbox and collab event log both provide durable event/delivery primitives; choose one for webhook retry rather than a third outbox.
- proactiveWebhook is an outbound notification channel, not a general automation engine; do not conflate.

**Bottlenecks:**

- 30s default schedule tick; tick work runs in the single Node process/DB; no horizontal scale (local-first).
- SQLite write contention between scheduler and prompt worker during ticks.
- Opt-in executor and no UI for retry policies/dead letters limit operator use.
- All mutations go through the large app.js route block and v7 sink gate; adding many trigger routes inline threatens the file-size budget.

**Remediation recommendation:**

- 1. Specify event triggers as a thin layer over the existing ScheduleExecutor: persist automation_triggers (owner/project/scope, event type, filter expression validated JSON, action = schedule/prompt template, enabled) and a durable trigger_deliveries log.
- 2. Emit a small fixed event vocabulary from existing services (prompt_run.failed/succeeded, goal.state_changed, verification.finding_opened, schedule.run_failed). Reuse collab/agent_events or an outbox row; do not build a message broker.
- 3. Add an inbound webhook route with per-trigger secret + HMAC signature + timestamp/replay window, dedupe key and bounded rate limit; route matching must be allowlist/owner-created only; never auto-approve external_write.
- 4. Pipe outbound webhook failures through OfflineOutbox retry semantics (bounded attempts/dead-letter) and include tenant_id/user_id in audit rows.
- 5. Expose dead-letter/retry visibility in schedule history + UI; wire grid approval request/revoke into S-02 panel.
- 6. Tests: signature/replay negative tests, concurrent trigger delivery exactly-once, retry/backoff persistence across restart, authz cross-tenant 404.

**Acceptance criteria:**

- An owner-configured event trigger fires exactly one durable prompt/action when its source event occurs; duplicates/replays are deduped by persisted key.
- An inbound webhook is accepted only for a configured trigger with valid HMAC signature + timestamp within replay window; invalid/expired/replayed requests are 401/409 and audited.
- Outbound webhook failures retry with bounded exponential backoff and dead-letter; no storm; restart preserves next attempt.
- No trigger can perform an external_write action without the existing approval gate.
- Trigger/authz tests pass for owner/member/observer/cross-tenant and all mutations are audited with tenant_id.

**Required validation:**

- App-level temp-SQLite tests for event->action exactly-once + replay/dup
- Webhook signature/timestamp/oversize/rate-limit negative tests
- Restart persistence for retry gate and trigger deliveries
- App-level authz and cross-tenant tests
- No-network fixture tests for outbound retry

---

### 19 · Knowledge Graph

| Field | Value |
|---|---|
| ID / name | **19 — Knowledge Graph** |
| Cluster | E — Ecosystem |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P1** |
| Wave | 1 — *audit proposal:* Wave E-1 (scheduled reindex + source extension) then Wave E-2 (facade/conflict) - proposed — later: 2 |
| Wave note | Wave E-1 scheduled reindex + source extension, then Wave E-2 facade/conflict. |
| Milestone | Wave E-1 (scheduled reindex + source extension) then Wave E-2 (facade/conflict) - proposed |
| Module / repo | packages/shall-product/src/contextGraph.js; packages/shall-product/src/contextQuality.js; packages/shall-product/src/projectDependencyGraph.js; apps/local-runtime/src/projectGraphAdapter.js; apps/local-runtime/src/v7ProjectGraphWiring.js; apps/local-runtime/src/contextQualityRoute.js; apps/local-runtime/src/workspaceTreeStore.js (adjacent layout tree, not a graph). |
| Owner area | Knowledge / Context Platform (proposed) — No CODEOWNERS; graph work spans product + runtime. |
| Dependencies | SQLite canonical store (context_nodes/edges, canonical tables) |
| Complexity | **L** |
| Effort estimate range | 3-5 engineer-weeks (estimate; scheduled reindex + source extension first 1.5-2 weeks) |
| External blockers | None for SQLite-based improvements. Embedding models would be a provider/model decision; do not assume embedding availability. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “19. Knowledge Graph” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** A provenance-aware, fresh, queryable graph of project knowledge, evidence, dependencies and impact for agents and humans. Engineering: context/project graphs with incremental indexing, quality metrics, semantic query and contradiction detection.

**State rationale (audit, 4 — Partially implemented):** Two real graphs exist: project-scoped ContextGraph (observed/inferred nodes+edges from 9 canonical sources, stale flags, incremental index, impact, literal search; API + UI) and the pure/read-only ProjectDependencyGraph (package/contract dependency graph + change impact via a single owner GET route). ContextQuality exists. Missing: event/scheduled reindex, broader sources, semantic search, cross-project links, unified graph view, contradiction detection.

**Primary source files:**

- `packages/shall-product/src/contextGraph.js: 1-16, 24-64, 65, 140-177, 296-340 — ContextGraphService: CONTEXT_RELATIONS, canonical source list (9 tables), stable fingerprint/incremental indexing, stale flags, same-project nodes/edges, impact (default depth 2, max? validated), literal substring search boundary (no embeddings/semantics).`
- `packages/shall-store/migrations/0025_context_graph.sql: whole file — context_nodes + context_edges with project_id, observed, stale, provenance, confidence, evidence, source_ref, first/last seen; indexes; observed/inferred distinct.`
- `apps/local-runtime/src/app.js: 14114-14143 — Context-graph routes: preview, index, summary, nodes, node detail, edges, search, links, impact; auth gate at 3355-3390 uses project read/write.`
- `apps/local-runtime/src/app.js: 3361-3390 — Auth gate: index/link require project write; node detail resolves node.project_id then authorizes project read; list/read/impact require explicit projectId read; missing projectId keeps handler 400.`
- `apps/local-runtime/src/app.js: 14138-14140 — POST /api/v1/context-graph/links - explicit inferred links.`
- `apps/local-runtime/src/v3-client.js: 12766-12780, 32068-32075 — Context Graph UI: loads summary/nodes/edges/preview, runs index, impact lookup; no scheduled reindex.`
- `packages/shall-product/src/contextQuality.js: 35-97, 628, 724, 1877 — Context quality monitor/report/correction (27 tests); separate quality layer, not graph query.`
- `apps/local-runtime/src/contextQualityRoute.js: 1-40, 151-172 — Route adapter for persisted ContextManager -> contextQuality.`
- `packages/shall-product/src/projectDependencyGraph.js: 47-141, 888, 942, 1101, 1330, 1387 — Pure project dependency graph: node/edge kinds, confidence levels pinned/declared/inferred/unknown, change compat matrix, build/digest/assess/search/correct; no I/O.`
- `apps/local-runtime/src/projectGraphAdapter.js: 1-40, 431, 1080, 1207, 1269 — Read-only SQLite loader + manifest/contract observations -> graph; adapter header states runtime persists no dependency/package-json/contract metadata; missing evidence never invented; read-only.`
- `apps/local-runtime/src/v7ProjectGraphWiring.js: 34, 154-162 — Registers GET /api/v1/v7/projects/:projectId/graph; explicit auth-gate branch; single-project owner/observer read.`
- `apps/local-runtime/src/app.js: 8499 — registerV7ProjectGraphRoute wiring after project health.`
- `apps/local-runtime/src/workspaceTreeStore.js: 1-20 — Workspace tree is a layout/overlay store (folders/pins/placement) over canonical entities, not a semantic knowledge graph. Do not count it as graph coverage.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 104 tests for this capability: 104 pass / 0 fail / 0 skipped across 9 file(s).

- Counts copied from audit: tests **104**, pass **104**, fail **0**, skipped **0**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - All 104 executed in this audit. Key route tests use temp SQLite and real handlers (auth 401/403/404, read-only file reader, no writes).
- Audit-listed test files: `packages/shall-product/test/contextGraph.test.js`, `packages/shall-product/test/contextQuality.test.js`, `packages/shall-product/test/projectDependencyGraph.test.js`, `apps/local-runtime/test/v5-context-graph-api.test.js`, `apps/local-runtime/test/v7-p108-project-graph-adapter.test.js`, `apps/local-runtime/test/v7-p108-project-graph-route.test.js`, `apps/local-runtime/test/v7-p108-project-graph-route-wired.test.js`, `apps/local-runtime/test/v7-p108-project-graph-route-fixes.test.js`, `apps/local-runtime/test/v7-p108-project-graph-route-root-names.test.js`
- Key tests: V5 Context Graph HTTP: index, nodes/edges, manual link, impact, search and project isolation; W531 owner GET is wired: real single-project graph, digest, provenance, injected v7Now clock, no data writes; W531 auth gate: signed-out 401, observer 200, same-tenant non-member and foreign 404, role without read 403; W531 the wired file reader opens SQLite read-only: repeated helper reads leave db/WAL bytes unchanged and the handle refuses INSERT
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- Context graph routes are registered and UI calls them; auth gate checks exist per route; tests executed this audit confirm index/link/read/impact/isolation behaviour.
- Project graph route is registered once after project health (app.js:8499) as an owner/observer GET; it is read-only by design and loads SQLite read-only.
- No callers scheduled contextGraph.index: grep shows only routes and UI button; no tick/schedule integration.
- Live dev profile has zero rows for goals/prompt_runs per FOUNDER_DECISIONS D-03, so graph content in the running Dev instance is effectively empty; not verified live here.

**Security notes:**

- Positive: every graph read/write is project-authorized; cross-project node lookup resolves project_id before authorizing; unauthorized returns 404; project graph opens SQLite read-only with WAL bytes unchanged (test); adapter drops unauthorized observations before reading content.
- Provenance distinguishes observed vs inferred with confidence/evidence; inferred links are hypotheses and the impact response says so.
- Inferred links can mislead decisions if UI overstates confidence; there is no automatic contradiction detection, only the conflicts_with relation type.
- Context quality reports may include excerpts of canonical records; project scoping and auth still apply. Graph data may carry secrets if canonical text carries them; indexer copies labels/summaries from canonical rows - add redaction before scaling.
- Literal LIKE queries are bounded? query is passed into SQL param safely; test covers search. No embeddings means no vector DB data leakage, but also no semantic privacy filtering.

**Known critical defects:**

- Context graph indexes only 9 canonical tables (prompt_runs, acceptance_criteria, prompt_requirements, verification_runs, verification_findings, objectives, specifications, spec_requirements, reality_capabilities): no conversations, memory, handoffs, files, artifacts, plugins, schedules or workspace tree.
- No automatic/scheduled reindex or watcher: index/preview only via API call or UI button; stale detection happens only when index runs.
- Search is literal case-insensitive substring matching (declared boundary, no semantic/embedding search).
- Two disconnected graph implementations: ContextGraph (/api/v1/context-graph) and ProjectDependencyGraph (GET /api/v1/v7/projects/:projectId/graph) with separate schemas/routes; no unified traversal, no context<->dependency links.
- Project dependency graph depends on caller-supplied package/contract observations; runtime persists no dependency metadata, so graph is unknown/empty unless a caller supplies it.
- No cross-project sharing/link; no graph of graphs; impact depth only default 2 with bounds; no temporal/history view.

**Missing functionality:**

- Scheduled/event-driven incremental indexing (freshness automation)
- Broader ingestion: conversations, memory, handoffs, artifacts, files, plugins, work items, schedules
- Freshness TTL + verifiedAt + stale UI semantics beyond stale flag
- Automatic contradiction/conflict detection (conflicts_with relation exists but no detection)
- Semantic/hybrid search and natural-language query
- Cross-project/workspace graph and shared entity resolution
- Unified query layer across context graph + project dependency graph + workspace tree
- Graph UI interactions: filters, saved views, path finding, timeline
- Audit/history of manual link provenance changes

**Duplication risks:**

- ContextGraph vs ProjectDependencyGraph vs workspaceTree semantics overlap; three node/edge models risk three UIs. Add one facade/query layer; do not add a dedicated graph database or a third graph store at this scale.
- ContextQuality is another per-context model; ensure it references nodes rather than creating a parallel graph.
- Inferred-edge storage in context_edges vs manual project graph corrections could diverge; single edge provenance contract is safer.

**Bottlenecks:**

- Index reads up to 9 tables per project and recomputes fingerprints in process; no bulk/batched job or FTS index.
- SQLite LIKE scan over nodes for search; fine at current data size, degrades with many nodes.
- No scheduled trigger means graph goes stale silently between manual reindexes.
- Project dependency graph requires external observations; no persistence path for manifests/contracts.

**Remediation recommendation:**

- 1. Add scheduled incremental reindex: create an internal schedule/trigger calling contextGraph.index(mode='incremental') for active projects (use existing ScheduleService/ScheduleExecutor; no new timer). Record last indexed/stale summary.
- 2. Extend CANONICAL_SOURCES to memory_entries, session handoffs, artifacts, work_items/checkpoints, approvals (all project-scoped) with stable fingerprints; add redaction before copying labels/summaries.
- 3. Add freshness fields/TTL and verifiedAt semantics + stale reasons; surface lastIndexedAt and stale counts in summary/UI.
- 4. Add conflict detection using ChallengerService fact types or a light rule over conflicting nodes and evidence; keep conflicts_with inferred and evidence-bearing.
- 5. Introduce a read-only `knowledgeGraphFacade` that merges ContextGraph and ProjectDependencyGraph views for one project (return provenance-tagged results); use SQLite FTS5 for search optionally.
- 6. Tests: reindex incremental idempotence, stale transition, source coverage, authz, facade union, conflict fixture.

**Acceptance criteria:**

- An active project's graph refreshes incrementally on a schedule without reindexing unchanged rows; stale nodes are flagged and visible in summary.
- New sources (at least memory, handoffs, work_items) appear as project-scoped nodes with provenance.
- A single read facade returns context + dependency graph results for a project with provenance and stale flags; no second graph store introduced.
- Search supports at least FTS-ranked text or documented literal-only boundary remains honest in UI; semantic claims are not made without an index.
- Contradiction fixtures produce conflicts_with links with evidence; authz isolation tests pass.

**Required validation:**

- Unit tests for incremental idempotence/fingerprints/stale transitions
- App-level authz + cross-project tests
- Scheduled reindex integration test (temp SQLite, fake timer)
- Facade union provenance test
- FTS/query tests if added; redaction test for labels/summaries

---

### 20 · Agent Factory

| Field | Value |
|---|---|
| ID / name | **20 — Agent Factory** |
| Cluster | E — Ecosystem |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P0** |
| Wave | 4 — *audit proposal:* V8.1 Agent Studio G1 onward; Wave E-2 - proposed |
| Wave note | Gate-dependent: audit proposes V8.1 Agent Studio G1 onward / Wave E-2; audit priority remains P0. |
| Milestone | V8.1 Agent Studio G1 onward; Wave E-2 - proposed |
| Module / repo | packages/shall-agents/src/index.js + agentStudioContracts.js; packages/shall-workforce/src/index.js + catalogue.js; packages/shall-product/src/autoTeam.js; apps/local-runtime/src/v7RoutingTeamRuntime.js + autoTeamExplain.js; app.js agent/workforce/team routes; migrations 0001/0009/0056/0058. |
| Owner area | Agent Studio / Workforce (proposed) — Agent Studio G0 was w290; G1 gate remains; no CODEOWNERS. |
| Dependencies | Agent Studio G0 contracts + G1 gate; Workforce roles/versions and AutoTeam plan DAG; principalAuthorization / policy decisions / approvals; prompt queue worker + provider/model routing (shall-execute, shall-router); marketplace registry for distribution; shall-knowledge for knowledge sources |
| Complexity | **L** |
| Effort estimate range | 4-8 engineer-weeks (canonical model + lifecycle MVP 3-5 weeks; evaluation runner + marketplace later) |
| External blockers | Agent Studio G1 gate has not passed (founder crosswalk holds full UI/runtime).; Provider budget is needed for live evaluation; start fixture-only. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “20. Agent Factory” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Define, configure, version, evaluate, activate and share reusable agents (templates, tools, permissions, knowledge, evaluation gates, deployment lifecycle) under one canonical identity. Engineering: canonical Agent Studio contracts plus an evaluation runner and activation lifecycle API/UI.

**State rationale (audit, 4 — Partially implemented):** Four overlapping agent models exist: AgentOrg agent_definitions (roles/assignments, only GET+bootstrap API), Workforce agent_roles (versioned roles/templates/routing matrix, wired), Auto Team team plans (DAG/templates/allowed tools/write scopes, wired), and Agent Studio contracts (16 portable versioned entities incl. agentDefinition/agentVersion/toolBinding/evaluation/deploymentManifest, pure and deliberately unwired). No canonical identity, no agent evaluation runner, no activation lifecycle API or UI.

**Primary source files:**

- `packages/shall-agents/src/index.js: 8-18, 22-44, 49-69, 85-102 — AgentOrg: 9 roles, define/list/assign/unassign/team/bootstrapStandardOrg; no update/version/evaluate/delete methods.`
- `apps/local-runtime/src/app.js: 10644-10646 — Only agent API surface: GET /api/v1/agents and POST /api/v1/agents/bootstrap. No CRUD, versioning, evaluation or activation route.`
- `packages/shall-agents/src/agentStudioContracts.js: 1-20, 108-129, 154-158 — Header: pure design-only contract layer, deliberately NOT wired into app.js/routes/dispatch/scheduler/UI; 16 portable entity kinds (agentDefinition...usageEvent) + host-only config.`
- `packages/shall-agents/src/agentStudioContracts.js: 619-816, 964-1004, 1044-1115, 1646-1810, 1883-1914, 2141-2267 — Agent definition/version (immutable revision + schema compatibility), tool binding (kind mcp/http/sdk/builtin/adapter), workflow graph, evaluation, approval decide/consume/revoke/expire, deployment manifest, validateRunGraph; pure validators.`
- `packages/shall-workforce/src/index.js: 1-3, 97-99, 115-135, 144-167 — WorkforceService: versioned agent_roles (snapshot per version), update increments version, clone, archive, restore version; roles have permissions/quality/escalation/concurrency.`
- `packages/shall-workforce/src/catalogue.js: 5, 140-187 — DEFAULT_DEPARTMENTS/ROLES/DEFAULT_TEAM_TEMPLATES, routing prefs, workload targets, seeds.`
- `packages/shall-product/src/autoTeam.js: 32-38, 71-139, 181-212, 406-589, 590-839 — AutoTeam schemas, roles, role capabilities, templates (manual/automatic), envelope (allowedTools/write scope), validateDependencyGraph/topologicalLevels/validatePlan/buildTeamPlan/edit/assign/activate.`
- `packages/shall-product/src/autoTeam.js: 13-24 — Header scope: planning templates only; does not execute agents, spend money, grant runtime permissions or tool authority.`
- `apps/local-runtime/src/v7RoutingTeamRuntime.js: 1-25, 427-460, 968-1210 — V7 routing/team runtime: plans persisted under workforce_settings KV (no migration), workspace-scoped validation, agents list, ownership, handoffs, reviews; routes in app.js 9916-9977.`
- `apps/local-runtime/src/app.js: 9916-9977, 10204-10262 — Real routes for v7 routing/team plans and workforce roles/matrix/targets; these are the wired agent/workforce surfaces.`
- `apps/local-runtime/src/autoTeamExplain.js: 3, 40 — GET-only read-only Auto Team explanation route.`
- `packages/shall-store/migrations/0001_init.sql: 147-161 — agent_definitions + agent_assignments (agent org).`
- `packages/shall-store/migrations/0009_workforce.sql: 15-103 — agent_roles, agent_role_versions, routing/matrix/targets tables; actor_role_id references in agent_events.`
- `apps/local-runtime/src/v3-client.js: 27476-27538 — V7 routing/team UI uses sample agent/task fixtures (agent-researcher) - not an Agent Factory UI; no Agent Studio UI found.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 73 tests for this capability: 73 pass / 0 fail / 0 skipped across 6 file(s).

- Counts copied from audit: tests **73**, pass **73**, fail **0**, skipped **0**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - All 73 tests passed this audit (includes 28 Agent Studio contract tests). Agent Studio contract tests are pure; no evaluation runner/agent lifecycle integration test exists.
- Audit-listed test files: `packages/shall-agents/test/agents.test.js`, `packages/shall-agents/test/agentStudioContracts.test.js`, `packages/shall-workforce/test/workforce.test.js`, `packages/shall-product/test/autoTeam.test.js`, `apps/local-runtime/test/v7-routing-team-wiring.test.js`, `apps/local-runtime/test/v10-b3-autoteam-explain.test.js`
- Key tests: Agent Studio: 16 portable contracts validate agentDefinition/version, toolBinding, workflow graph, evaluation, approval, deploymentManifest, run graph (28 tests); Auto Team: dependency graph validation rejects unknown/self/duplicate/cyclic deps; topological levels; plan validation; tool envelope and write scope; Workforce: versioned roles, clone, archive, restore version; templates apply idempotently; routing matrix/workload targets; V7 team wiring: routes & workspace scoping
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- Agent Studio contracts have zero non-test imports (grep): not integrated by design (header lines 7-9).
- AgentOrg is wired only for bootstrapStandardOrg and list; no agent definition write path exists in app.js.
- Workforce + V7 team runtime routes are wired and covered by 73 passing tests; v7RoutingTeam persists plans in workforce_settings JSON (line 9).
- No Agent Factory/Agent Studio UI exists in v3-client (grep: only V7 routing team UI and static sample agent).
- No evaluation execution: no evaluation runner route or worker found; Agent Studio evaluation is a schema only.

**Security notes:**

- Agent Studio contracts enforce portable secret references (secret://config://hostconfig://), reject inline credentials/credential-like keys/absolute paths, immutable published revisions, approval binding and run-graph ownership constraints (tests). Reuse at write boundaries.
- AutoTeam validates allowedTools envelope and requires writeFiles scope for write tools; but the header says it does not grant runtime permissions/tool authority - enforcement still relies on existing permission/spend gates.
- Four agent identity stores can drift permissions: e.g. an agent_roles permissions_json role vs AutoTeam plan allowedTools vs AgentOrg scopes/budgets vs Agent Studio toolBinding policyDecision. A canonical identity is required before granting agent authority.
- No evaluation gate/activation means nothing stops an unvalidated agent config from being used by name in plans; but plans do not execute directly.
- Workforce roles are org-scoped and owner-only mutations; V7 team routes workspace-scoped with auth; agent_definitions tied to legacy org id via bootstrap owner only.

**Known critical defects:**

- Four overlapping agent representations with no shared id or migration: agent_definitions, agent_roles, AutoTeam plan agents, Agent Studio agentDefinition/agentVersion.
- AgentOrg CRUD/define/assign are not exposed by HTTP (only GET list + bootstrap POST); orgId() uses bootstrap owner's org_members row.
- Agent Studio contracts are pure and unwired; evaluation/deployment/activation are schemas only.
- No evaluation runner: no synthetic test execution, no pass threshold, no regression comparison.
- No immutable agent version/rollback API for AgentOrg; only Workforce roles have versions.
- No agent marketplace listing/install/activation path (marketplace categories only).
- Tool bindings are declarative strings; no enforcement mapping to plugin/permission decisions at run time.

**Missing functionality:**

- Canonical agent definition model with versioning/immutable revisions
- Agent template gallery and per-workspace instantiation
- Agent CRUD/publish/activate/deprecate API + UI
- Tool binding ingestion from plugin/MCP tool schemas with permission manifests
- Evaluation harness (fixtures, runs, assertions, pass thresholds, regression history)
- Activation gate tying evaluation + approval to deployment manifest
- Agent marketplace listing/install/version compat/activation
- Knowledge-source binding and scope inheritance
- Budget/quota and per-agent observability

**Duplication risks:**

- HIGH: agent_definitions vs agent_roles vs AutoTeam plan agents vs agentStudioContracts agentDefinition. Any new Agent Factory must pick one canonical contract (suggest Agent Studio) and adapt the others, never add a fifth.
- AutoTeam's validateDependencyGraph overlaps Agent Studio validateWorkflowGraph; unify DAG validation.
- Workforce 'roles' (org roles, versioned) are often confused with identity ROLES/Permissions in shall-identity and principalAuthorization; keep separate and document.
- Marketplace ai_skill/agent categories are not agent registry; do not count them as factory output.

**Bottlenecks:**

- Agent Studio G1 gate not passed; founder crosswalk holds Agent Studio UI/runtime/workflows/evaluation/deployment until G1.
- Everything in the app is one Node process/SQLite; evaluation runs would need provider budget and queue leases.
- app.js is at its line-budget gate, so new agent routes must be extracted into modules.
- No single id means handoffs/ownership/reviews and agent roles can fragment across surfaces.

**Remediation recommendation:**

- 1. ADR/decision: declare Agent Studio portable contracts (agentDefinition, agentVersion, toolBinding, policyDecision, evaluation, deploymentManifest, run/attempt) as the canonical agent model; map AgentOrg/Workforce/AutoTeam to it through adapters (do not drop existing data).
- 2. Add a canonical `agentFactory` module (new file/routes, not app.js inline): createDraft, addVersion(immutable digest), validate, evaluate, publish/activate, deprecate, list/get; enforce workspace/org scope via principalAuthz.
- 3. Wire evaluation MVP: synthetic fixture transcripts/tool calls -> assertions -> evaluation record; no live provider call required initially; threshold recorded in deploymentManifest.
- 4. Map toolBinding to policy decision + permission manifests (reuse approvals/principalAuthorization; plugin tool schemas where available).
- 5. Add marketplace integration only after activation exists (install=instantiate version into workspace; compatibility via checkSchemaCompatibility/migrateDocument).
- 6. Tests: migration of existing agent rows to canonical ids, immutable revision conflict, evaluation pass/fail gating, permission negative tests, authz cross-workspace.

**Acceptance criteria:**

- Exactly one canonical agent identity/version model exists; legacy AgentOrg/Workforce/AutoTeam rows are mapped or clearly deprecated with no duplicate writes.
- An agent version is immutable and content-digested; rollback to a previous version is possible and audited.
- Evaluation records pass/fail per criterion and activation is refused when the threshold is unmet or an approval is missing.
- Tool bindings are mapped to declared permissions; no tool is usable outside its binding/policy decision.
- No inline secrets/absolute paths accepted; contract validator rejects them (existing tests reused).
- Authz: only workspace writers can create/publish; readers can browse; cross-tenant 404.

**Required validation:**

- Contract tests (reuse agentStudioContracts.test.js) plus lifecycle integration tests with temp SQLite
- Evaluation fixture/run tests incl. failing threshold
- Authz cross-workspace tests
- Migration/round-trip compatibility tests
- Negative security tests: inline secret, absolute path, unscoped tool, unapproved activation

---

### 21 · Universal Connector Hub

| Field | Value |
|---|---|
| ID / name | **21 — Universal Connector Hub** |
| Cluster | E — Ecosystem |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P0** |
| Wave | 1 — *audit proposal:* Wave E-1 (MCP + vault parity + integrity) - proposed |
| Milestone | Wave E-1 (MCP + vault parity + integrity) - proposed |
| Module / repo | packages/shall-plugins/src/{index.js,catalog.js,connection-lifecycle.js,connection-store.js,secure-store-contract.js,adapters.js,adapter-contract.js,local-adapters.js,saas-adapters.js,saas-providers.js}; apps/local-runtime/src/app.js plugin routes; apps/local-runtime/src/pluginDiscover.js, pluginHealth* wiring; scripts/macos-keychain-vault.mjs. |
| Owner area | Integrations / Connector Platform (proposed) — No CODEOWNERS; repo also has plugin health/connection UI modules in runtime. |
| Dependencies | macOS Keychain via scripts/macos-keychain-vault.mjs (default); memory reference store elsewhere; Node fetch + provider specs; provider OAuth app configuration (SHALL_PLUGIN_CONNECTION_FLOWS and env redirect URIs); plugin catalog + manifest registry schema (0015 migration); auth session/workspace authz and v7 sink gate; process.env allowlists: SHALL_PLUGIN_APPROVED_ROOTS, SHALL_PLUGIN_APPROVED_ORIGINS, SHALL_PLUGIN_APPROVED_CONTEXTS; playwright-core 1.66.1 (optional Chromium for playwright adapter) |
| Complexity | **L** |
| Effort estimate range | 4-8 engineer-weeks (MCP + generic connector subset 4-6 weeks) |
| External blockers | Real OAuth providers require owner consent/credentials and network - not used here.; Windows/Linux native credential stores unavailable on this macOS host; tests must use fakes.; MCP server packages/versions and egress policy need explicit approval. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “21. Universal Connector Hub” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** One connector subsystem for MCP servers, plugins, REST/GraphQL APIs, webhooks and OAuth: catalog, tool schemas, connection lifecycle/health, credential isolation, scopes and safe invocation. Engineering: manifest registry, OAuth PKCE lifecycle, vault contract, allowlisted adapters and a tool schema catalog.

**State rationale (audit, 4 — Partially implemented):** Strong v6.5 plugin/connector slice: 40-entry catalog (33 cloud/SaaS HTTP adapters incl. AWS SigV4 + 7 local read-only adapters), manifest registry with versions/rollback/permission ack, OAuth PKCE connection lifecycle with state/nonce/verified identity, macOS Keychain vault, connection metadata store, health probes, local allowlist policy and reviewed tool schemas. Missing: MCP runtime (none despite PLUGIN_TYPES including 'mcp'), generic REST/GraphQL connector definition, inbound webhooks, manifest signature/integrity, non-macOS persistent vault, third-party code execution (registry only by design).

**Primary source files:**

- `packages/shall-plugins/src/index.js: 6-25, 88-110, 112-131, 133-150, 152-178 — PLUGIN_TYPES includes 'mcp' (enum only); PLUGIN_PERMISSIONS capability strings; install/update/rollback/enable/disable/suspend/remove/configure; install is local manifest registration (no code execution), enable requires explicit permission acknowledgement; permissions change disables plugin.`
- `packages/shall-plugins/src/catalog.js: 23-24, 847-862, 925-926 — CATALOG_VERSION 6.5.0 / asOf 2026-12-21; 40 CATALOG_ENTRIES measured via Node import: 6 cloud, 5 source-control-ci, 5 delivery-infrastructure, 5 planning-design, 5 collaboration, 5 knowledge-storage, 4 observability, 5 local-tools; auth methods measured: cli-profile 5, token 27, oauth 22, app 2, none 6 (an entry can offer several); playwright entry at 847-862.`
- `packages/shall-plugins/src/adapters.js: 1-30, 68 — createCatalogAdapters: one validated adapter per 40 entries = 33 cloud/SaaS (32 declarative HTTP specs + AWS SigV4) + 7 local (git, playwright, sqlite, docker, kubernetes, blender, ollama).`
- `packages/shall-plugins/src/connection-lifecycle.js: 1-28, 32-68, 506-553, 811, 2111 — OAuth PKCE S256 + state + nonce attempt bound to provider/user/workspace/window; single-use, expiry, identity+scopes verification before Connected; Connected/Connected Limited; multiple accounts + default per scope; refresh dedupe; disconnect deletes credential; redacted audit; provider flows.`
- `packages/shall-plugins/src/connection-store.js: 34-38, 78-131, 194-262 — 0600 JSON safe-metadata store (hash-only attempt index; never secrets), versioned format, sanitize/hydrate.`
- `packages/shall-plugins/src/secure-store-contract.js: 1-17, 24-29, 134-148 — Injected credential vault contract (get/set/delete by opaque connection id); memory reference implementation for tests; ships no persistent store itself.`
- `packages/shall-plugins/src/adapter-contract.js: whole file — defineAdapter/ok/fail/ERROR_CODES/redactSecrets/validateAdapterContract; unified adapter contract and error model.`
- `packages/shall-plugins/src/local-adapters.js: 1-20, 61-89, 984-1176 — Read-only local adapters; assertApprovedPath lexical+realpath checks; localToolEnv sanitization; playwright allowed-origin probe; missing-tool errors with remedy.`
- `packages/shall-plugins/src/saas-adapters.js: 1-20, 490, 545 — Credential-gated read-only SaaS adapters (token/auth profile); GraphQL/rest specs for specific providers; no writes.`
- `packages/shall-plugins/src/saas-providers.js: 1-40 — Declarative per-provider HTTP request builders (32) including GraphQL queries for Linear/GitHub etc.; provider-specific code, not a generic OpenAPI connector.`
- `apps/local-runtime/src/app.js: 11788-11967 — GET /api/v1/plugins/catalog; GET /api/v1/plugins/adapters/status (enabled-only tool discovery); POST /api/v1/plugins/:id/action - only local read-only adapter IDs allowed; enabled+manifest tool declaration+permission checks; approved roots/origins/contexts from server env only.`
- `apps/local-runtime/src/app.js: 12038-12135, 12734-12961 — Connection lifecycle comment/contract; vault selection (macOS Keychain default; other platforms memory reference); metadata file persistence; GET connections/status, POST :provider/begin, GET callback, POST disconnect/default; w58 workspace auth; binding cookie admission.`
- `apps/local-runtime/src/app.js: 13111-13193 — GET /api/v1/plugins, POST /install, PATCH config, enable/disable/suspend/update/rollback/events/remove routes.`
- `packages/shall-store/migrations/0015_plugin_artifacts.sql: whole file — plugins, plugin_versions, plugin_events schema.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 116 tests for this capability: 115 pass / 0 fail / 1 skipped across 11 file(s).

- Counts copied from audit: tests **116**, pass **115**, fail **0**, skipped **1**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - 115 pass / 1 skipped / 0 fail. The skipped test is the macOS temp-Keychain integration test at apps/local-runtime/test/v65-plugin-connection-api.test.js:1300 (Keychain is excluded by the local-only/Keychain STOP rule for this audit).
- Audit-listed test files: `packages/shall-plugins/test/plugins.test.js`, `packages/shall-plugins/test/v65-catalog.test.js`, `packages/shall-plugins/test/v65-connection-lifecycle.test.js`, `packages/shall-plugins/test/v65-contract.test.js`, `packages/shall-plugins/test/v65-local-adapters.test.js`, `packages/shall-plugins/test/v65-saas-adapters.test.js`, `apps/local-runtime/test/v65-plugin-connection-api.test.js`, `apps/local-runtime/test/v7-p106-plugin-health.test.js`, `apps/local-runtime/test/v7-p106-plugin-health-route.test.js`, `apps/local-runtime/test/v7-p106-plugin-health-runtime.test.js`, `apps/local-runtime/test/v7-p106-plugin-oauth-error-redaction.test.js`
- Key tests: connection lifecycle PKCE/state/nonce/replay/identity verification; plugin health checks: credential-gated probes run real request builders (fixtures); plugin catalog counts/auth coverage/health snapshot; plugin OAuth error redaction; local adapters approved path/origin policy and missing-tool remedies
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- Catalog counts measured by importing packages/shall-plugins/src/catalog.js in Node (40 entries; groups/auth mix above) - not taken from comments.
- Plugin routes are wired (app.js 11788+, 12038+, 13111+); connection lifecycle is configured at boot (app.js 12337).
- Vault selection: macOS -> createMacosKeychainVault; other platforms -> createCredentialVault({store: createMemoryCredentialStore()}) i.e. credentials are not persisted (app.js:12102-12128).
- No MCP client/transport/handshake code exists: repo grep for mcp finds only PLUGIN_TYPES enum, Agent Studio contract enums and unrelated words.
- Connection metadata persists in 0600 JSON; credential bundles go to vault; no route returns tokens (comments + code).

**Security notes:**

- Positive: OAuth uses PKCE S256, state, nonce, single-use attempt, verified identity+scopes before Connected; connection metadata store excludes secrets; tokens never in routes; redacted audit; local adapter policy uses approved roots/origins with realpath containment; only read-only local adapter actions invokable via the single action route; permission acknowledgement required before enable.
- macOS Keychain is default; on Windows/Linux the vault falls back to process memory -> OAuth credentials are lost on restart (connection appears broken) - a functional/security gap, not caught by tests.
- Plugin manifest install accepts a caller-supplied manifest with no signature or content hash verification; update/rollback trust the caller and local DB. There is no integrity check tying manifest/version to an artifact. The registry stores declared permissions/tools but does not run third-party code.
- There is no MCP transport, so no MCP server allowlist/tool-schema validation/invocation sandbox exists. Adding MCP must not permit arbitrary stdio commands or remote servers without owner consent and egress policy.
- Connection callback relies on SameSite=Lax binding cookie + session re-check + state index (documented in app.js); ensure the new connector types reuse this lifecycle rather than duplicating token handling.
- `PLUGIN_TYPES` includes 'mcp' although no MCP support exists - catalog/UI must not imply it.

**Known critical defects:**

- No MCP runtime despite 'mcp' being a declared plugin type: no client, server config, tool discovery schema ingest, permission mapping or invocation.
- No generic REST/GraphQL connector: only 40 hard-coded adapters (33 SaaS specs + 7 local); adding a connector requires code changes.
- Non-macOS credential vault is memory-only (app.js:12102-12128) -> connections don't survive restart; no Windows Credential Manager/libsecret implementation found.
- No manifest signature/integrity verification on install/update/rollback; no artifact download/execution pipeline (registry only).
- No inbound webhook connectors; no polling/webhook subscription lifecycle for connectors.
- One catalog entry per action; service action endpoint allows only read-only local adapters; SaaS adapter invocation path is not through /plugins/:id/action (credential-gated via lifecycle, but where called?); connector tool invocation coverage is narrow.

**Missing functionality:**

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

**Duplication risks:**

- 'Connector' concepts: plugin catalog (40), plugin/connection lifecycle, provider OAuth flows, `agent-integrations` CLI agent providers (app.js 10686+), LLM providers (shall-providers), and DSH native MCP (outside Vanthor). A new MCP layer must plug into the plugin/connection lifecycle rather than add another auth/token store.
- Local adapter invocation has its own permission check (app.js 11989-12003) that duplicates plugin permission declarations; a unified policy decision is safer.
- Marketplace plugin_integration category and plugin catalog overlap: unify when marketplace install exists.

**Bottlenecks:**

- Only 7 local adapters can be invoked through the HTTP action route; SaaS adapters depend on connected credentials and provider-specific request specs.
- Provider OAuth flow setup is manual env config; provider availability varies.
- Connection lifecycle is a large single module (2111 lines) plus a huge app.js route block; adding transports must be modular.
- No MCP means any agent-ecosystem integrations need bespoke adapter code.

**Remediation recommendation:**

- 1. Decide product scope for MCP vs Claude-style connectors: implement an MCP client only with owner-configured allowlisted servers (stdio commands explicitly approved/hashed, or remote HTTP with host allowlist), capability discovery, JSON-schema tool registry and permission mapping. Reuse connection lifecycle + vault; never expose arbitrary command input.
- 2. Make connector credentials persistent on all platforms (Windows Credential Manager / libsecret or encrypted file store with OS key protection); test platform branches with fakes; keep memory store only for tests.
- 3. Add manifest integrity: signed content digest pinned per version; verify on install/update/rollback, surface verification state in UI; treat unsigned as unverified.
- 4. Add a generic REST/GraphQL connector spec (declarative, allowlisted hosts, no arbitrary JS) validated by a common connector schema shared with MCP tool bindings.
- 5. Add connector tool schema registry consumed by Agent Studio toolBindings; unify permission checks to one policy function.
- 6. Tests: MCP schema/permission negatives, signature mismatch, vault persistence on temp keychain (excluded in this audit), health/allowlist tests.

**Acceptance criteria:**

- An owner can configure an allowlisted MCP server, discover typed tools, grant permissions and invoke a read-only tool with audit; unallowlisted servers/commands refused.
- No connector token is ever stored outside the injected vault; non-macOS uses a persistent OS-protected store.
- Install/update/rollback verifies manifest content digest/signature and records verification state; tampered manifest refused.
- A generic declarative REST/GraphQL connector can be defined, validated and invoked without code changes, with host allowlist and rate limits.
- A unified connector tool schema is available to Agent Studio; permission negatives pass.

**Required validation:**

- MCP protocol fixture tests (stdio/HTTP, tool schema, malformed responses)
- Permission/allowlist negative tests; no arbitrary command
- Vault platform-branch tests with temp stores/Keychain (when allowed)
- Manifest tamper/signature tests
- Generic connector validation and SSRF/allowlist tests
- Health/error redaction tests

---

### 22 · Vanthor Marketplace

| Field | Value |
|---|---|
| ID / name | **22 — Vanthor Marketplace** |
| Cluster | E — Ecosystem |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P1** |
| Wave | 1 — *audit proposal:* Wave E-1 (authz + validation honesty) then Wave E-2 (install/integrity) - proposed — later: 2 |
| Wave note | Wave E-1 authz + validation honesty, then Wave E-2 install/integrity. |
| Milestone | Wave E-1 (authz + validation honesty) then Wave E-2 (install/integrity) - proposed |
| Module / repo | packages/shall-marketplace/src/{index.js,providers.js,fixture-adapter.js}; apps/local-runtime/src/marketplaceRoutes.js; app.js (flag-gated registration); migrations 0070/0071; apps/local-runtime/src/modelMarketplace.js (separate curated Ollama model marketplace - not asset marketplace). |
| Owner area | Marketplace / Ecosystem (proposed) — Phase 1 owner recorded as DeepSeek in workstream docs; no CODEOWNERS. |
| Dependencies | SQLite store (migrations 0070/0071); SHALL_MARKETPLACE=1 feature flag; goalActorFor(authContext principal) for owner/collection identity; Doc-level provider descriptors and the external DSH MCP sessions (outside Vanthor) for any future provider calls; shall-plugins registry for plugin_integration install path (not wired) |
| Complexity | **L** |
| Effort estimate range | 4-6 engineer-weeks (authz fix 2-3 days; install/integrity/compat MVP 3-4 weeks) |
| External blockers | Provider adapters depend on DSH MCP sessions and provider quotas (external to Vanthor; do not call them in tests).; Founder decisions open: default visibility policy, auto-approval threshold, which project may publish to shared scope.; Signing/notarization of packages not available locally; hashing verification can be implemented without keys but trusted publisher signatures need a key decision. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “22. Vanthor Marketplace” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Discover, search, preview, install, version, verify, permission and assign reusable assets/connectors/agents/workflows into workspaces with a local private catalog and security review. Engineering: registry with visibility authz, install/integrity/compatibility pipeline and security review.

**State rationale (audit, 4 — Partially implemented):** Phase 1 asset registry (13 categories, metadata, visibility strings, search LIKE, duplicate detection by provider+source_ref, favorites, collections) + 6 provider DESCRIPTORS (no provider I/O) + HTTP routes + Marketplace 4th experience, all behind SHALL_MARKETPLACE=1 (off by default). No install/download/preview/version migration/compatibility/integrity verification/security review/permission enforcement/workspace assignment. Visibility is not enforced on by-id reads and list trusts client-supplied scope.

**Primary source files:**

- `packages/shall-marketplace/src/index.js: 1-23, 34-81, 83-106, 107-145 — Registry-only header (no provider calls, downloads or code execution); 13 ASSET_CATEGORIES; 5 VISIBILITY_SCOPES; candidate/validated/published/deprecated; register with metadata + sha256 content_hash + duplicate (source_provider/source_ref) idempotence; get; list with optional viewer filter; setStatus; favorites/collections/stats.`
- `packages/shall-marketplace/src/index.js: 89-105 — list(): viewer filter is applied only if a viewer object is passed; query is LIKE over name/description/tags with LIMIT up to 500; no visibility enforcement when viewer omitted.`
- `packages/shall-marketplace/src/index.js: 137-145 — setStatus accepts any valid status without checks; 'validated'/'published' are just labels.`
- `packages/shall-marketplace/src/providers.js: 1-53 — Phase 2 provider layer: 6 provider descriptors (21st, ui8, horizonx, uberdesigner, spline, forge-ui8), structural adapter check list/get/preview/fetch; ProviderRegistry empty by default (no adapters registered); no network calls.`
- `packages/shall-marketplace/src/fixture-adapter.js: 1-12 — Fixture adapter sample only.`
- `apps/local-runtime/src/marketplaceRoutes.js: 1-72 — Thin HTTP routes behind flag: stats, providers (descriptors), assets list/get/register/status, favorites, collections. Viewer taken from query.scope/scopeId (client-controlled); GET /assets/:id returns registry.get without scope check; POST register owner = body.owner ?? actorFor(c).`
- `apps/local-runtime/src/app.js: 11546-11547 — Routes registered only when process.env.SHALL_MARKETPLACE === '1' (flag off by default).`
- `packages/shall-store/migrations/0070_v8_marketplace_assets.sql: whole file — marketplace_assets table with version, visibility scope CHECK, status CHECK, validation/accessibility/performance status, license, content_hash, metadata; unique source index.`
- `packages/shall-store/migrations/0071_v8_marketplace_favorites_collections.sql: whole file — favorites, collections, collection_items tables.`
- `apps/local-runtime/src/v3-client.js: 4092, 4051, 31805 — Marketplace view: search/filter/register, detail, Validate button sets status 'validated' via POST /status, favorites/collections. Flag off => UI unreachable in default launch.`
- `apps/local-runtime/src/modelMarketplace.js: 1-24, 255, 60 — Separate curated offline Ollama model install marketplace (allowlisted models, spawn ollama pull, in-memory jobs); unrelated to asset marketplace and a naming-collision risk.`
- `docs/implementation/workstreams/v8-shall-marketplace-phase1-status-2026-12-25.md: whole doc — Existing record: Phase 1 merged, provider calls none, not deployed; 'Not done yet' lists Phase 2-4.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 15 tests for this capability: 15 pass / 0 fail / 0 skipped across 3 file(s).

- Counts copied from audit: tests **15**, pass **15**, fail **0**, skipped **0**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - 15 pass / 0 fail for asset marketplace tests measured this audit. A separate 28-test batch also included v65-models-marketplace.test.js (13 tests, separate Ollama marketplace) - not counted here.
- Audit-listed test files: `packages/shall-marketplace/test/marketplace.test.js`, `packages/shall-marketplace/test/providers.test.js`, `apps/local-runtime/test/marketplace-routes.test.js`
- Key tests: registry register/list visibility/duplicate/status/favorites/collections; stats returns real counts only; six providers are registered read-only; adapter shape is enforced and registry is explicit; fixture adapter satisfies the contract
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- Routes are wired only when SHALL_MARKETPLACE=1; default startup does not register them (app.js:11546).
- Provider registry has zero default adapters (providers.js docs) - /api/v1/marketplace/providers returns descriptors only, not live provider catalogs.
- No install/download/preview endpoint or version migration code exists: repo grep found none; the route file is 72 lines of registry CRUD only.
- No marketplace browser E2E was run in this audit; existing Phase 1 docs say UI exists but not deployed.
- Node import of shall-marketplace confirmed categories/scopes/registry behaviour covered by 15 passing tests.

**Security notes:**

- Visibility is not an authorization boundary: GET /api/v1/marketplace/assets/:id returns any asset regardless of scope; GET list without viewer returns all rows; viewer is taken from query (scope/scopeId) not from authenticated principal, so a caller can request/see any scope.
- POST /assets takes owner from body.owner when supplied (spoofing) instead of always actorFor(c).
- Routes are owner-only by generic auth-gate fallthrough when auth is enabled; in legacy no-auth mode loopback callers are unrestricted by design (SHALL_API_TOKEN optional).
- content_hash is computed from name/description/metadata at register, never verified against any downloaded content because there is no content pipeline; it must not be presented as integrity verification.
- Untrusted provider code/metadata requires sandboxed preview, permission manifest and security review - none exist. Do not connect provider adapters until these exist.
- No license/attribution enforcement or validation; fields validationStatus/license are free-form, not verified.

**Known critical defects:**

- Visibility scoping broken at read boundaries (by-id and unfiltered list); viewer taken from client query; owner accepted from body.
- Validation is a status label: UI 'Validate' calls POST /status {status:'validated'} with no checks (v3-client.js:31805, marketplace index.js setStatus).
- No install, download, preview, version migration, compatibility, dependency or integrity verification paths.
- ProviderRegistry has no adapters registered; provider descriptors are static only; external calls require DSH MCP tools outside this runtime.
- Flag SHALL_MARKETPLACE off by default -> implemented pieces unreachable in default installed app; docs say not deployed.
- Private-scope claim is strongest: schema default is private, but reads ignore scope.

**Missing functionality:**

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

**Duplication risks:**

- modelMarketplace.js (Ollama model install marketplace) vs shall-marketplace (asset registry) share the name 'marketplace' but nothing else: navigation, metrics and docs must label them distinctly.
- marketplace plugin_integration/workflow/ai_skill categories duplicate plugin registry/Workflow Studio/Agent Factory concepts without linkage; define one install/activation handshake.
- providers.js (asset provider descriptors) vs shall-plugins catalog (connector providers) are separate provider registries; avoid a third adapter registry.
- Favorites/collections identity uses goalActorFor; marketplace registry has its own owner field - unify identity/ownership source.

**Bottlenecks:**

- No provider adapters/wired MCP session: all discovery is manual registration; provider quota live only in DSH MCP (external).
- Registry queries LIKE + JS hydrate; fine for small catalogs.
- Feature flag and lack of UI tests block adoption.
- Founder decisions still open per workstream doc: default visibility policy, auto-approval threshold, which project may publish to shared scope.

**Remediation recommendation:**

- 1. Fix authorization first: derive viewer from the authenticated principal + workspace in marketplaceRoutes; pass viewer into registry.get/list/collection reads; deny by 404 for hidden scopes; never trust query scope or body.owner. Add tests for private/project/workspace/shared scopes.
- 2. Make validated/published an effect of a validation workflow with evidence, not a free counter: require checks + reviewer + approval; record validation_status and artifact hash.
- 3. Add a content-addressed package store + manifest signature/hash verification and install/uninstall into workspace with provenance and rollback; reuse plugin registry install gates for plugin_integration and Agent Studio deploymentManifest for agents.
- 4. Add compatibility (schema/version) using checkSchemaCompatibility/migrateDocument patterns; block incompatible installs.
- 5. Add a sandboxed preview (PreviewService/Chrome isolated) only; never execute provider code in the privileged app.
- 6. Add provider adapter registration only through an owner-approved MCP session with quota/entitlement handling; keep local private catalog default (private-workspace).
- 7. Decide the flag/enable path and write UI tests; update help/README with 'registry only' status.

**Acceptance criteria:**

- Every read applies server-derived visibility and returns 404 for hidden assets; tests cover private/project/workspace/shared and spoofed query/owner attempts.
- Installing an asset records version, content hash/signature verification, permissions consent and workspace assignment; uninstall/rollback work.
- Published/validated states are produced only by a recorded validation workflow with evidence; no free status POST.
- Incompatible version/dependency is refused with a clear error; hash tamper is refused.
- Provider adapters are absent by default and only usable after explicit owner configuration; local private catalog works with no network.
- UI is reachable in a supported mode and tested with the flag documented.

**Required validation:**

- Registry visibility/authz unit tests and app-level route tests (403/404, spoofed scope/owner, no leak in list totals)
- Install/rollback/incompatible/hash-tamper tests with temp SQLite and synthetic package
- Validation-workflow tests incl. approval
- No-network default test; provider mock tests
- Flag-on/off startup test and UI helper tests

---

### 23 · Self-Hosted AI Runtime

| Field | Value |
|---|---|
| ID / name | **23 — Self-Hosted AI Runtime** |
| Cluster | C — Compute, Git & platform |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* Phase Zero Wave 2 — local runtime benchmark/placement/inventory (V7.x follow-up) |
| Milestone | Phase Zero Wave 2 — local runtime benchmark/placement/inventory (V7.x follow-up) |
| Module / repo | packages/shall-inference/src/index.js; packages/shall-inference/src/runtimeManagement.js; packages/shall-model-discovery/src/index.js; packages/shall-benchmarks/src/index.js; packages/shall-benchmarks/src/runner.js; scripts/run-benchmarks.mjs; apps/local-runtime/src/modelMarketplace.js; apps/local-runtime/src/modelReleaseAdapter.js; apps/local-runtime/src/app.js; apps/local-runtime/src/v3-client.js; apps/local-runtime/src/hostResourceFacts.js |
| Owner area | Local inference runtime — No named individual DRI at HEAD. Owner area: Local inference runtime (commits f8233cc7 load timeout, 962e0be5 inference runtime management). |
| Dependencies | Ollama binary + loopback HTTP endpoint (http://127.0.0.1:11434); SQLite tables models, model_scores, benchmark_definitions, benchmark_runs, model_installations; SHALL_OLLAMA_URL (loopback only), model marketplace curated catalogue, hardware fit assessor; boundary gate v7BoundaryFacadeOn for load/unload/remove/install/sync (default off); resource profile / hostResourceFacts + modelReleaseAdapter for idle unload (opt-in); v3-client Settings → Models UI; /api/v1/settings/models* routes |
| Complexity | **L** |
| Effort estimate range | 6–12 person-days |
| External blockers | Real live model execution depends on a running local Ollama and available model weights (host-dependent; not run in this audit).; Ollama binary presence/version is host-dependent; baseline detected 0.40.18; no guarantee at other hosts.; No external blocker for benchmark API/inventory refactor (fixtures/fake runtime). |
| Audit source | `docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md` § “23 — Self-Hosted AI Runtime” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Discover, install and activate local models, run them via a loopback self-hosted runtime (Ollama), health-check, load/unload within bounds, benchmark and place models on compute nodes. Engineering: loopback-only client, runtime probes, verified benchmark scores, lifecycle limits and release adapter.

**State rationale (audit, 4 — Partially implemented):** The Ollama runtime path is substantial and live-verified on this Mac (loopback-only client, health/list/show/load/unload/remove routes, model marketplace install/sync/toggle UI, real benchmark runner CLI, model release/unload adapter). But benchmark is CLI-only (not API/UI) and points at a legacy data path; distributed placement does not exist (roleRouting only stamps an arbitrary online deviceId); only Ollama is supported; power-aware unload is opt-in; several inventory/health paths are duplicated.

**Primary source files:**

- `packages/shall-inference/src/index.js: 1-10,49,102 — OllamaClient; only loopback endpoints allowed; lifecycle enum; NEEDS_BENCHMARK requires_benchmarking`
- `packages/shall-inference/src/runtimeManagement.js: 1-35,62,285+ — createOllamaRuntimeClient: health/list/show/load/unload/remove; loopback only; limits (context window 512..262144, keepAlive <=7d); loadTimeoutMs 60s`
- `apps/local-runtime/src/app.js: 1065-1071 — ollamaRuntime = createOllamaRuntimeClient({ endpoint: SHALL_OLLAMA_URL ?? http://127.0.0.1:11434 }); catch returns null`
- `apps/local-runtime/src/app.js: 11087-11265 — /api/v1/runtime/ollama/health|models|show|load|unload|remove; /api/v1/models/installed-local,sync-local,install,install/:jobId; /api/v1/settings/models* routes`
- `apps/local-runtime/src/app.js: 11185-11220 — install spawns ollama pull hf.co/<publisher/repo>; in-memory installJobs map; regex identifier validation`
- `apps/local-runtime/src/modelMarketplace.js: 1-60,257-360,478-501 — curated offline catalogue, hardware fit heuristic, runtime probe, installed upsert, lifecycle toggle, installer job runner`
- `apps/local-runtime/src/v3-client.js: 28702-28848,29023-29066 — Settings Models UI + install polling; grep runtime/ollama/load|unload in v3-client returns no matches`
- `scripts/run-benchmarks.mjs: 1-45 — CLI benchmark: openStore(join(process.cwd(),'data','legacy-branded local database filename (see Audit C §23)')); default models qwen2.5-coder:7b,gpt-oss:20b; runSuite; recordSuiteResult; discovery.recordScore; no API`
- `packages/shall-benchmarks/src/runner.js: 83-90 — writes benchmark_definitions/benchmark_runs`
- `apps/local-runtime/src/modelReleaseAdapter.js: 1-30,125-142 — release idle model via ollamaRuntime.runningModels/unloadModel; owner allow-list`
- `packages/shall-store/migrations/0001_init.sql: 106,132-141 — models lifecycle enum; benchmark_definitions, benchmark_runs`
- `docs/implementation/workstreams/v65-models-marketplace.md: 1-30 — Settings Models detection/toggle/install UI; live e2e; limits`

**Test / evidence summary — static-declared-not-executed:** Audit C statically counted 93 directly relevant test() declarations in 10 file(s).

- STATIC test() declarations (not executed): **93** direct. The audit executed NO tests for this capability: a declaration is not a pass.
- Label: STATIC — Audit C counted 93 directly relevant test() declarations; Audit C executed NO tests (no node_modules, no install/network). NOT a coverage percentage; NOT re-run by this register
- Static files: packages/shall-inference/test/inference.test.js: 5 test() declarations; packages/shall-inference/test/runtimeManagement.test.js: 28 test() declarations; packages/shall-model-discovery/test/discovery.test.js: 7 test() declarations; packages/shall-benchmarks/test/benchmarks.test.js: 12 test() declarations; apps/local-runtime/test/v65-models-marketplace.test.js: 13 test() declarations; apps/local-runtime/test/v65-models-live-e2e.test.js: 1 test() declarations; apps/local-runtime/test/v64-model-release.test.js: 13 test() declarations; apps/local-runtime/test/v64-model-release-live-e2e.test.js: 1 test() declarations; apps/local-runtime/test/v7-hardware-unload.test.js: 12 test() declarations; apps/local-runtime/test/v65-real-model-queue-e2e.test.js: 1 test() declarations
- Not covered by any test (audit):
  - No benchmark API/UI test and no runtime test of scripts/run-benchmarks.mjs data path.
  - No distributed placement tests (no placement implementation).
  - No non-Ollama local engine tests (MLX/llama.cpp absent).
  - No load/unload UI flow test found (API tests only).

**Runtime / installed evidence:**

- reports/evidence/v64-model-release-live-e2e-2026-12-22.json: ok true; live qwen2.5:0.5b load→idle→release→/api/ps [] (CP-168/174), 4 tags intact.
- reports/evidence/v65-models-marketplace-live-e2e.json exists; v65-models-live-e2e.test.js 1/1 gated live (per workstream doc).
- reports/evidence/v65-real-model-queue-e2e-2026-12-22.json: ok true (real model queue E2E).
- reports/evidence/v6-real-ollama-qa-2026-12-21.json exists; baseline MATURITY_BASELINE: Ollama 0.40.18 installed, not running at baseline; qwen2.5:0.5b live evidence recorded later.
- Runtime defaults: SHALL_OLLAMA_URL default 127.0.0.1:11434 (app.js:1066); loopback-only enforced by createOllamaRuntimeClient (runtimeManagement.js; index.js:7-9).
- Benchmark CLI exists only (scripts/run-benchmarks.mjs); no /api route matched 'benchmark' in app.js route registrations (grep).

**Security notes:**

- Loopback-only is enforced at client construction (index.js:7-9: URL must match 127.0.0.1|localhost|::1; runtimeManagement assertLoopbackEndpoint). Remote inference endpoints are refused — good boundary.
- Model installs spawn ollama pull hf.co/<identifier> with identifier regex ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ (app.js:11185-11193); this is network egress and disk usage. The v7 boundary gate (sink gate for model_install, remote:true) only runs when SHALL_V7_BOUNDARY_FACADE is explicitly enabled (default false).
- Load/unload/remove boundaries are wrapped by v7 boundary gate only when facade enabled; owner-only default-deny routes protect them otherwise. Remove delegates to Ollama DELETE only after explicit exact-name confirm (runtimeManagement header).
- Install job state is an in-memory Map (installJobs) keyed by jobId and only polled through owner route: jobs are lost on restart, map can grow for the process lifetime.
- Model unload impacts a shared Ollama server used by other local apps; modelReleaseAdapter restricts automatic unload to allow-listed Shall-owned models (owner:'shall') and only with flags; direct owner /runtime/ollama/unload can unload any named model — intentional owner action.
- Benchmark script writes to a data DB path under cwd data/, potentially a different DB than the configured runtime dataDir; could update scores in unintended DB when run from repo root.

**Known critical defects:**

- Distributed placement is absent: roleRouting uses first online remote-control device id for a local_model capacity (roleRouting.js:122-130) but the local coding/model call runs on the host; explicit model selection sets deviceId null (app.js:6268+). No compute node model placement/scheduling exists.
- Benchmark is CLI-only: scripts/run-benchmarks.mjs opens join(process.cwd(),'data','legacy-branded local database filename (see Audit C §23)') (not the active dataDir/profile) and defaults models qwen2.5-coder:7b,gpt-oss:20b; no owner API/UI to trigger/observe benchmarks; no benchmark route found in app.js.
- No UI wiring for /api/v1/runtime/ollama/load|unload|health (grep v3-client finds no calls); Models UI covers detection/toggle/install only. Loaded-model state comes via /settings/models probe (not necessarily real-time).
- Install jobs are in-memory only (no persistence/restart recovery), unbounded map; no concurrency cap on installs across different identifiers (only duplicate same-identifier running check at 11188).
- Power-aware unload is opt-in multiple flags (SHALL_RESOURCE_PROFILE_AWARE=1 and SHALL_MODEL_RELEASE_ENABLED=1; SHALL_V7_HARDWARE_UNLOAD=1 for v7 cycle) and hostResourceFacts probe is macOS pmset-specific; default OFF (app.js:6535-6590).
- Only Ollama is supported; MLX/llama.cpp/other local engines were not detected at baseline. No model activation scheduling/queue.
- Model state is copied across models/model_scores, modelMarketplace, routing inventory; no single source of truth; stale running/loaded status possible when Ollama crashes.

**Missing functionality:**

- Benchmark API/UI + correct active dataDir + persisted benchmark job/scheduling; period/compare.
- Distributed placement of local models on compute nodes with health/capacity/power constraints.
- Unified model inventory/health truth across marketplace, model registry, routing inventory.
- Load/unload/keep-alive lifecycle controls in the UI and safe model warm-up eviction policy defaults (owner decision on flags).
- Multi-engine local runtime support; persistent installer job state; concurrent install limits; disk quota checks before pull.

**Duplication risks:**

- Model inventory duplicated: models table + modelMarketplace catalogue/installed view + v7 routing inventory (owner-supplied capabilities) + modelDiscovery discovery rows.
- Health/running probes duplicated across runtime/ollama/health, settings/models runtime probe, plugin health adapter ollama probe, modelReleaseAdapter runningModels.
- Benchmark evidence written twice: benchmark_runs rows and model_scores records (discovery.recordScore) by the CLI script; risk of divergence.
- Model unload logic appears in direct route and modelReleaseAdapter + v7 hardware unload; ownership flags differ.

**Bottlenecks:**

- Single Ollama loopback server; a load can take 60s+ (loadTimeoutMs 60_000) and no load concurrency control; large model weights cause disk/load pressure (disk pressure audit exists).
- Installer jobs are memory-only and polled; process restart loses them.
- No periodic health loop: health is checked on request; UI may show stale model running state.
- Benchmark runs use a local model sequentially; no parallel benchmark scheduling.

**Remediation recommendation:**

- {'step': 'Add owner benchmark API + UI, write benchmark_runs + model_scores using the active dataDir (fix scripts/run-benchmarks.mjs path), show scores in Models; add tests.', 'priority': 'P1', 'effort': 'M (3-5 pd)'}
- {'step': 'Fix placement semantics: set deviceId null unless a real compute-node executor is selected; when compute orchestration lands, place local models based on capacity/health (avoid first-online-device stamping).', 'priority': 'P1', 'effort': 'S-M (2-4 pd)'}
- {'step': 'Unify model inventory/health: one read model (models + model_scores + runtime state) used by marketplace, routing and readiness; add single periodic health probe with TTL.', 'priority': 'P1', 'effort': 'M (3-5 pd)'}
- {'step': 'Persist install jobs / add restart recovery and concurrent-install cap; surface runtime health/unload/load in UI; document flag-gated idle unload.', 'priority': 'P2', 'effort': 'M (2-4 pd)'}
- {'step': 'Decide default posture for power-aware unload (currently opt-in); add non-macOS facts fallback/fail-safe.', 'priority': 'P2', 'effort': 'S (1-2 pd)'}

**Acceptance criteria:**

- Owner can trigger a benchmark for a selected installed model from API/UI; results are written to the active profile DB and displayed; no invented scores when unavailable.
- A local-model routing decision never reports a deviceId for a device that will not execute it; real placement is only asserted when a compute node lease exists.
- One health probe/inventory truth is used by UI, routing and readiness; stale/unknown is labelled and blocks routing.
- Installer jobs survive restart or explicitly report lost; concurrent installs are bounded; pull paths are loopback/owner-gated.
- Loopback-only safety and no-secret guarantees remain (no remote endpoint accepted).

**Required validation:**

- node --test packages/shall-inference/test/*.test.js packages/shall-model-discovery/test/discovery.test.js packages/shall-benchmarks/test/benchmarks.test.js apps/local-runtime/test/v65-models-marketplace.test.js apps/local-runtime/test/v64-model-release.test.js apps/local-runtime/test/v7-hardware-unload.test.js
- Live opt-in tests only where intentionally enabled (SHALL_V65_MODELS_MARKETPLACE_E2E / SHALL_V64_MODEL_RELEASE_E2E) — not run in this audit; no live model call here.
- Add + run benchmark API/UI tests, placement-null test, inventory unification tests; npm run local:l0/l1 targeted.

---

### 24 · Checkpoint/Recovery & Time Travel

| Field | Value |
|---|---|
| ID / name | **24 — Checkpoint/Recovery & Time Travel** |
| Cluster | A — Orchestration & autonomy |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* Wave 2 (proposed 2026-12-29 to 2027-01-06) |
| Milestone | Not separately named by Audit A; the wave proposal stands as the milestone. |
| Module / repo | packages/shall-execute/src/scheduler.js; packages/shall-product/src/restoreDrill.js; packages/shall-product/src/executionReplay.js; packages/shall-backup; apps/local-runtime/src/watchdogRecovery.js; apps/local-runtime/src/watchdogRecoveryWiring.js; apps/local-runtime/src/isolatedRestoreService.js; apps/local-runtime/src/restoreEvidenceAdapter.js; apps/local-runtime/src/v7RestoreWiring.js; apps/local-runtime/src/v7ContextBackup.js; apps/local-runtime/src/lifecycleReplayAdapter.js; apps/local-runtime/src/recoveryDiagnostics.js |
| Owner area | Data recovery + runtime — V10 R02 / C4 isolated restore; V10 R05 watchdog recovery; V7 C4 encrypted backup; V7.1 P0-01 lifecycle |
| Dependencies | SQLite store and WAL; Encrypted backups/passphrase; File system profile; Evidence adapters; Scheduler; Watchdog recovery; Qualification lifecycle |
| Complexity | **L** |
| Effort estimate range | 12–22 person-days (estimate, not measured) |
| External blockers | None for local snapshot/time-travel; production off-site backup/escrow/key management would need later storage decisions |
| Audit source | `docs/implementation/capability-gap-2026-12-25/A-orchestration.md` § “24. Checkpoint/Recovery & Time Travel” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Resume safely after crash or stop, restore verified data after corruption/loss, preserve evidence and inspect/rewind earlier states. Engineering: durable checkpoint/fence/receipt, crash-consistent backup/restore with verification and audited receipts, restore drills, read-only replay and retention/activation rules.

**State rationale (audit, 4 — Partially implemented):** Real pieces exist: scheduler crash requeue, durable dispatch checkpoint/fence/idempotent receipts, encrypted backup/staged restore, isolated full-SQLite restore with evidence, restore drill evaluator and read-only execution replay. Missing: generic user-facing snapshot/rewind/time travel of goals/prompts/plans/context/workspace; replay adapter is dead code; no live restore activation path. 'Checkpoint' is overloaded across four concepts.

**Primary source files:**

- `packages/shall-execute/src/scheduler.js: 438-505 — recoverExpired crash requeue and stale lease cleanup.`
- `apps/local-runtime/src/watchdogRecovery.js: 1-30,168-192 — Dispatch checkpoint/fence/receipt, tables lazily created.`
- `apps/local-runtime/src/v7RestoreWiring.js: 1-33,47-54,69-71,1177-1218 — Owner-only restore readiness/preview/apply; imports isolatedRestoreService; new isolated target only; no auto-start/promotion.`
- `apps/local-runtime/src/isolatedRestoreService.js: 1-26,67-87 — Full isolated restore service; header is stale about no wiring; no live restore/promotion.`
- `packages/shall-product/src/restoreDrill.js: 39-56,638,2512,2612 — Restore drill plan/evaluation and receipts.`
- `packages/shall-product/src/executionReplay.js: 45-90,902 — Read-only execution replay; all action capabilities false.`
- `apps/local-runtime/src/lifecycleReplayAdapter.js: 1-40,895-976 — Lifecycle-to-replay adapter; only imported by v7-p108-lifecycle-replay.test.js:28; no production consumer.`
- `apps/local-runtime/src/v7ContextBackup.js: 1-30 — Encrypted backups + staged restore; no background backups/key management/cross-process lock; routes app.js:8822-8917.`

**Test / evidence summary — measured-audit-executed:** Audit A executed 124 tests across 4 reported group(s) for this capability: 122 pass, 0 fail, 2 skipped. Shared suites are included where the audit lists them (not additive across capabilities); counts are node:test TAP totals, not a coverage percentage.

- Counts copied from audit: tests **124**, pass **122**, fail **0**, skipped **2**.
- Label: MEASURED — node:test executed by Audit A at its worktree HEAD c6b88732 (runtime groups via temporary /tmp resolver shim); NOT re-run by this register
- Audit-listed groups / notes:
  - packages/shall-product/test/restoreDrill.test.js: 45 tests / 45 pass / 0 fail / 0 skipped
  - packages/shall-product/test/executionReplay.test.js: 23 tests / 23 pass / 0 fail / 0 skipped
  - apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js, apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js, apps/local-runtime/test/v10-r02-isolated-restore.test.js, apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js, apps/local-runtime/test/v64-backup-recovery.test.js: 15 tests / 14 pass / 0 fail / 1 skipped
  - apps/local-runtime/test/v10-r05-watchdog-recovery-wiring.test.js, apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js, apps/local-runtime/test/v10-r05-watchdog-recovery-runtime-wiring-validation.test.js, apps/local-runtime/test/v65-queue-recovery.test.js, apps/local-runtime/test/v62-prompt-queue.test.js, apps/local-runtime/test/v64-restart-recovery.test.js: 41 tests / 40 pass / 0 fail / 1 skipped (shared group: shared with capability 8; not added to primary total)
- Not run / static caveat:
  - Full L4 at HEAD not run by Audit A (targeted tests only).
  - No coverage percentage claimed.
  - Opt-in flags were not behaviourally verified live; installed-app evidence is repository-recorded only.

**Runtime / installed evidence:**

- Automated only; audited source identical to Dev 6287effa
- Documented L4 at 6287effa; formal qualification 0 days
- No completed restore or restart drill on live Dev profile evidenced; tests use synthetic temp state

**Security notes:**

- Restore path enforces owner-only, body-only paths/passphrase, fail-closed preview digest, new isolated target, WAL checkpoint verification, no auto-start/promotion
- Backup passphrase never persisted/returned; no key management/escrow/key rotation
- State digests unkeyed SHA-256; passphrase-based HMAC restore authenticity symmetric
- Stored DB is plaintext at rest; time-travel snapshots if added must copy approval/trust/redaction rules or leak

**Known critical defects:**

- No time-travel/rewind/snapshot API; replay adapter has no route/consumer
- Stale isolatedRestoreService header claims no runtime wiring
- Three backup paths: legacy createBackup for health repairs (app.js:1044-1056), v7 encrypted backup, isolated restore
- watchdog_recovery tables absent from migration chain (restore hardening lists them)
- No live restore activation/reapproval UI/API; no background backup scheduler; no cross-process lock; no dispatch checkpoint retention

**Missing functionality:**

- Generic append-only state snapshot + restore/rewind with diff and audit
- Workspace/file state snapshot and branch-from-past-state
- Read-only replay route/UI
- Post-restore fresh-owner reapproval/reconciliation flow
- Automated restore drills/scheduling; key rotation/escrow; pre-danger snapshots

**Duplication risks:**

- Legacy createBackup, v7ContextBackup encrypted backups, isolated full restore all produce distinct backup/restore artifacts
- restoreDrill evidence vs isolatedRestoreService receipts overlap; unify on isolated restore + restoreDrill

**Bottlenecks:**

- Restore needs exclusive WAL checkpoint on live handle and writes whole new profile; full DB copy O(size)
- Single SQLite writer; no event-sourced snapshot log; no cross-process coordination
- Restore does not activate runtime (by design); replay rebuild is heavy with no streaming/route

**Remediation recommendation:**

- extend+consolidate: Expose the already-built read-only replay adapter via a lifecycle replay route; add append-only versioned snapshot table/API for goal/prompt/plan/context using the same evidence/binding/redaction rules and explicit owner restore; reuse isolated restore/restoreDrill; define common checkpoint vocabulary; add live promote/reapproval as explicit owner workflow.

**Acceptance criteria:**

- Owner can view prompt/goal/lifecycle state at a prior revision and restore it as a new audited revision without destructive in-place rewrite
- Replay route returns deterministic read-only timeline with all capability flags false
- Crash/recovery restore still passes tamper/replay tests; no secret/path leak; new snapshot schema has migration coverage

**Required validation:**

- Crash/kill during claim to reclaim; stale fence
- Restore tamper/expiry/replay/digest tests; whole DB restore drill
- Snapshot/rewind round-trip + authorization; concurrent writers; ensure no approval/budget consumption on replay

---

### 25 · Intelligent Deployment Engine

| Field | Value |
|---|---|
| ID / name | **25 — Intelligent Deployment Engine** |
| Cluster | C — Compute, Git & platform |
| State | **7 — Implemented but unavailable in installed application** (audit label: implemented but unavailable in installed application) |
| Priority | **P0** |
| Wave | 1 — *audit proposal:* Phase Zero Wave 1 — P0 release/update trust path + deployment history |
| Milestone | Phase Zero Wave 1 — P0 release/update trust path + deployment history |
| Module / repo | scripts/shall-updates.mjs; packages/shall-product/src/updatePolicy.js; packages/shall-product/src/updateSigning.js; apps/local-runtime/src/updateSigningGate.js; apps/local-runtime/src/updateCenter.js; apps/local-runtime/src/releaseRoute.js; apps/local-runtime/src/releaseProvenanceAdapter.js; apps/local-runtime/src/runtimeBuildInfo.js; scripts/app-bundle-updater.mjs; scripts/shall-app-bundle-update.mjs; scripts/deploy-macos-dev.sh; scripts/local/deploy-macos-dev-helpers.mjs; scripts/package-macos-dmg.sh; scripts/install-macos-app.sh; .github/workflows/release.yml |
| Owner area | Release / deployment / updater — No named individual DRI at HEAD. Owner area: Release / deployment / updater (commit f1848a66 app-bundle prototype; D-05 signing deferred per FOUNDER_DECISIONS). |
| Dependencies | SHALL_UPDATE_ROOT managed install dir + SHALL_UPDATE_SOURCE_DIR; state/install.json receipts and candidate manifests; updateSigningTrust injected (trustedKeys with signerId/teamId); no bundled trust; SHALL_UPDATE_CHANNEL stable/development (beta unsupported per ledger), install state, backup/journal dirs; macOS /usr/bin/codesign + /usr/bin/plutil; Apple signing identity/notarization (external); release provenance observations: health, database readiness, migration count, readiness latest, runtime root/package.json/scripts/shall.mjs VERSION; deploy-macos-dev.sh: git, L4 log evidence, sqlite3, plutil, Dock prefs, loopback health; package-macos-dmg.sh/build staging; D-05 signing/notarization deferred (FOUNDER_DECISIONS), owner release GO required |
| Complexity | **XL** |
| Effort estimate range | 15–30 person-days + Apple signing lead time |
| External blockers | Apple Developer ID Application certificate + notarization credentials/network; currently no signing identity/TeamIdentifier. Owner decision on distribution signing (D-05 deferred).; Owner release GO / final qualification authorization is absent; workflows remain manual-only until owner explicitly requests final qualification.; No genuine blocker for deployment-history ledger or update-config persistence (code only). |
| Audit source | `docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md` § “25 — Intelligent Deployment Engine” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Build and promote artefacts, stage release candidates, install/update/rollback, keep Dev/Stable consistent with provenance/history and honest signing limits — including real installed macOS .app bundles. Engineering: signed/notarised bundle updater behind owner routes with crash journal and a deployment ledger.

**State rationale (audit, 7 — Implemented but unavailable in installed application):** A gated content-file updater exists with manifest/hash/channel/consent/backup/journal/rollback and 299 test() declarations; a release provenance route and a guarded Dev deploy script exist and have been operated (Dev running, Stable synced at the same tree). But the shipped updater explicitly refuses a real .app bundle (unsupported_app_bundle / unsupported_symlink), the app-bundle updater is an unwired prototype (ad-hoc only), update routes are unavailable without SHALL_UPDATE_ROOT plus injected updateSigningTrust (no bundled trust), and there is no deployment-history or release-candidate ledger. So deployment capability is implemented as code but unavailable in the installed app, and the installed build lags HEAD.

**Primary source files:**

- `scripts/shall-updates.mjs: 1-60,334,420-491 — Content updater engine; app bundles refused: APP_BUNDLE_REFUSAL_CODE unsupported_app_bundle at 334; appBundleSafetyForRoot at 483; manifest/hash/consent/backup/journal/rollback`
- `packages/shall-product/src/updatePolicy.js: 29 — AUTO_INSTALL_SUPPORTED = false`
- `apps/local-runtime/src/updateCenter.js: 45-46,202,321,427 — APP_BUNDLE_DISABLED_STATEMENT; unsupported_app_bundle message; requiredCapability signed_app_bundle_updater; pure browser-safe UI controller`
- `apps/local-runtime/src/updateSigningGate.js: 1-40,154 — route-level fail-closed signing gate for check/preview/apply; trust injected via createApp({updateSigningTrust}); no bundled key/default trust -> 503 update_signing_unavailable`
- `apps/local-runtime/src/app.js: 13019-13105 — /api/v1/updates/status|check|preview|apply|rollback|channel; updateRoot required (503 if unset); updateSigning.verify* before engine; server-derived activeTasks`
- `apps/local-runtime/src/app.js: 12972 — createUpdateSigningGate(updateSigningTrust)`
- `apps/local-runtime/src/releaseRoute.js: 1-30,197,317 — owner-only read-only GET /api/v1/v7/release/provenance; server-derived observations only; no network/child process/write; source checkout Unknown, never Verified; 503 if runtime root unobservable`
- `apps/local-runtime/src/releaseProvenanceAdapter.js: 1-40,1337 total — maps observed build/install/migration facts into release provenance; contradictions build/commit/channel/artifact hashes`
- `scripts/app-bundle-updater.mjs: 1-23,49-58 — PROTOTYPE not wired to routes/engine: ad-hoc codesign only, no Developer ID/hardened runtime/notarization, no publisher trust anchor, unsigned candidate, no nested Mach-O, no crash journal; plan/apply/rollback API`
- `scripts/shall-app-bundle-update.mjs: 1-495 — CLI for the prototype only`
- `scripts/deploy-macos-dev.sh: 1-70+ — guarded local Dev deploy: clean committed tree, matching L4 evidence (or loud --skip-l4-check), build staging package, backup app/DB/config/Dock prefs, SIGTERM/restart, rename replace, LaunchServices, open, health/title/package-info verify, rollback on failure`
- `scripts/package-macos-dmg.sh: 288 — DMG staging; channels separate app/bundle ids; ad-hoc signing only (per docs)`
- `.github/workflows/release.yml: 1-20+ — workflow_dispatch only with required approval + approved_sha inputs; no tags/publish step; manual final qualification`
- `docs/implementation/STEER_ACCEPTANCE_REBRAND_NATIVE_STATUS_2026-12-25.md: 138-165 — installed app facts: Dev/Stable identity, commits, ad-hoc codesign (flags=0x2(adhoc), TeamIdentifier not set), tree match, notarization absent`
- `docs/implementation/CURRENT_CHECKPOINT.md: 1-12 — CP-358: Dev running 6287effa; Stable installed ece4f6b6; local L4 PASSED 6287effa 6184/6014/0/170 707677ms; guarded deploy; no GitHub Actions; no release GO`
- `docs/implementation/workstreams/v64-app-bundle-update.md: 1-30 — D08 characterization: real .app copy refused status not_initialized; symlink payload refused unsupported_symlink; content-only minimal signed app apply breaks codesign; rollback restores`

**Test / evidence summary — static-declared-not-executed:** Audit C statically counted 299 directly relevant test() declarations in 10 file(s).

- STATIC test() declarations (not executed): **299** direct. The audit executed NO tests for this capability: a declaration is not a pass.
- Label: STATIC — Audit C counted 299 directly relevant test() declarations; Audit C executed NO tests (no node_modules, no install/network). NOT a coverage percentage; NOT re-run by this register
- Static files: apps/local-runtime/test/v64-updates.test.js: 18 test() declarations; apps/local-runtime/test/v64-update-center-ui.test.js: 22 test() declarations; apps/local-runtime/test/v64-app-bundle-updater.test.js: 10 test() declarations; apps/local-runtime/test/v64-appbundle-refuse.test.js: 9 test() declarations; apps/local-runtime/test/v64-bundle-status.test.js: 5 test() declarations; apps/local-runtime/test/v64-bundle-ui.test.js: 12 test() declarations; apps/local-runtime/test/v64-updater-cli.test.js: 7 test() declarations; apps/local-runtime/test/v64-updates-apply-e2e.test.js: 3 test() declarations; apps/local-runtime/test/v64-app-bundle-update-e2e.test.js: 1 test() declarations (opt-in SHALL_V64_APP_BUNDLE_E2E=1, uses copy of real installed app); apps/local-runtime/test/v7-p010-release-*.test.js: 0 test() declarations (glob family (provenance adapter/route/failclosed/build observation etc.) contributes the remaining cases in the 299 total)
- Not covered by any test (audit):
  - No test of an end-to-end signed+notarized app-bundle update in the installed app (does not exist).
  - No deployment history/ledger tests (no implementation).
  - No test that update routes work in the packaged installed app without SHALL_UPDATE_ROOT/trust (default is 503).
  - No crash/power-loss test for the real bundle swap (prototype has no crash journal).

**Runtime / installed evidence:**

- CP-358 (CURRENT_CHECKPOINT.md:1-12): Dev running Vanthor Dev 0.1.0 (301) commit 6287effa; Stable installed (not running) main tree ece4f6b6; local L4 PASSED verified 6287effa: 6184 tests / 6014 pass / 0 fail / 170 skip / 707677ms; guarded deploy with backups; Stable synced; PR #72 merged main ece4f6b6; no GitHub Actions; no commercial release/signing.
- Audit verification: git rev-parse 6287effa^{tree} = git rev-parse ece4f6b6^{tree} = 417a08d9e06af4536bc2f563fa6f99669a3d430e (Dev and Stable installed content tree equal). HEAD c6b88732 is 20 commits after 6287effa and 19 after ece4f6b6.
- STEER doc lines 151-165: Dev running Vanthor Dev 0.1.0 (301) 1e87ea34 at loopback 3996/Stable 73515bc7 (earlier checkpoint); both codesign --verify --deep --strict valid; flags=0x2(adhoc), Signature=adhoc, TeamIdentifier not set; tree match; Gatekeeper/notarization absent; manual UX checklist pending.
- D08 real-bundle characterization: real installed app copy as root => status {ok:false,code:'not_initialized'}; staged as <root>/app + valid receipt => preview refuses unsupported_symlink (30 symlinks in installed bundle); minimal signed symlink-free app allows content-only apply, modifies files, codesign --verify then exits 1; rollback byte-exact restores.
- update routes: default no SHALL_UPDATE_ROOT => 503 update_root_not_configured; updateSigningGate has no bundled trust => 503 update_signing_unavailable before engine calls. No packaging/launch grep hit sets these (docs confirm 'no managed update root by default').
- No deployment-history table/route found: grep deployments/deployment_history/release_candidate in runtime source/migrations returns only unrelated integrationQueue candidate resource release and synthetic portfolio fixtures.
- Latest L4 at 6287effa (707677ms, 6184 tests) predates HEAD; no L4 at HEAD in this audit.

**Security notes:**

- Ad-hoc signing only: codesign --verify passes locally but there is no Developer ID Application identity, hardened runtime, secure timestamp or notarization. TeamIdentifier not set. A quarantined download on another Mac would be blocked. This is not a production distribution path (FOUNDER D-05 deferred; release GO absent).
- App bundle updater prototype manifest is an integrity manifest (sha256 of payload bytes), not a publisher signature/trust anchor — anyone able to rewrite the candidate directory can rewrite its manifest (header AD_HOC_LIMITATIONS). No network/revocation/notarization check.
- Prototype re-signs outer bundle ad-hoc only; candidate must be unsigned (no Contents/_CodeSignature); nested Mach-O (helpers/frameworks/dylib/bundled Node/native host) is not re-signed; exercised only on template minimal .app. No crash journal across power loss between the two renames.
- Real .app update by content updater must be refused: applying content files to a real bundle would leave codesign --verify failing (a sealed resource modified). The engine refuses bundle-shaped roots/targets. Good fail-closed, but no usable bundle update path.
- Update signing gate: no bundled key; trust injected via createApp({updateSigningTrust}); missing/invalid returns 503 before any lock/audit/consent/staging/backup/app write. Candidate integrity hash alone (without signing) is integrity not authenticity.
- Deploy script is guarded: clean committed tree, L4 log must contain '[L4] PASSED (verified)' and the deployed SHA; active prompt run/child model process conflict refuses; backs up app/DB/config/Dock prefs; rollback on post-replace failure. --skip-l4-check is an explicit loud bypass.
- Serving update routes with SHALL_UPDATE_ROOT configured grants local filesystem write reach under root; only owner-gated; channel validation and path allowlists exist in updatePolicy.

**Known critical defects:**

- Installed-app update path is not usable: shipped content updater refuses a real .app (unsupported_app_bundle / unsupported_symlink), the app-bundle updater prototype is unwired and ad-hoc-only. updateCenter.js says 'App bundle updates are disabled in this build — a signed app-bundle updater is required' but there is no way to satisfy it.
- Default packaged runtime has no managed update root and no update signing trust: /api/v1/updates routes return 503 by default; no persisted owner config path to set them (env + createApp injection only).
- No deployment history / release-candidate ledger: no table, route or script record for deployment events (commit, artifact sha, l4 evidence sha, operator, timestamp, result). Release provenance is a point-in-time observation, not history.
- Installed builds lag HEAD: Dev 6287effa is 20 commits behind c6b88732; Stable ece4f6b6 is 19 behind. Deploy-to-Dev is manual script; Stable synced manually.
- No signed/notarized release artifacts. No Developer ID evidence; release GO absent; 0 qualification days. beta channel unsupported (CHANNELS stable/development per ledger).
- Release path manual-only and CI-hosted workflow_dispatch-gated; release.yml has no publish step; no automated build→signed artifact→candidate chain.
- No automatic rollback for a failed installed-app launch after update; no crash-safe journal for real .app swap (prototype only handles thrown errors inside one process).

**Missing functionality:**

- Signed+notarized app-bundle update path wired into /api/v1/updates and Settings (or formally remove the update feature from installed UX while keeping honesty).
- Persisted owner update configuration (update root, trusted signing keys) and a way to initialize/adopt a real app install.
- Deployment history ledger + API/UI; release candidate promotion and approvals tied to source manifest/L4 evidence.
- Crash-safe bundle swap/journal, nested Mach-O re-sign, rollback for launch failures.
- Automated Dev/Stable deploy after fresh L4 (still guarded) and installed-build-at-HEAD verification; Windows/mobile packaging beyond macOS.
- Beta channel support if required; key management for update signatures.

**Duplication risks:**

- Three deployment/update paths coexist: scripts/shall-updates.mjs content updater, scripts/app-bundle-updater.mjs prototype, scripts/deploy-macos-dev.sh installer; each has its own manifest/backup/rollback logic; updateCenter.js the UI.
- Release provenance (releaseRoute/releaseProvenanceAdapter/runtimeBuildInfo) overlaps installed/running consistency facts in deploy script and package-info; no shared vocabulary.
- Backup/rollback implemented in content updater journal, app-bundle prototype, deploy script and DB backup scripts — duplication of recovery logic.

**Bottlenecks:**

- Manual deployment requires a preceding full local L4 (latest 707677 ms ≈ 11.8 min), human approval, backups and relaunch; no automation.
- Apple Developer signing/notarization needs credentials/network and lead time (external).
- Installed apps lag HEAD; re-deploy consumes a big L4 run and manual intervention.
- Content-update apply copies whole candidate files and uses synchronous backups; no incremental patching.

**Remediation recommendation:**

- {'step': 'Decide distribution posture: obtain Apple Developer ID/notarization (owner/Apple external), then wire app-bundle-updater behind owner routes with full bundle re-sign + crash journal + launch/health verification; otherwise remove/disable update claims clearly (current disabled statement remains). P0 to avoid a false installed-app update expectation.', 'priority': 'P0', 'effort': 'XL (15-30 pd + signing lead time)'}
- {'step': 'Add deployment history ledger and record every guarded Dev/Stable deploy and update apply/rollback: commit SHA, tree, artifact sha256, channel, L4 evidence sha256, operator, timestamp, outcome, rollback target; expose owner read API + UI. No history exists today.', 'priority': 'P1', 'effort': 'M (2-4 pd)'}
- {'step': 'Re-deploy Dev and Stable from audited HEAD after fresh local L4 with guarded deploy; record SHA/L4; verify tree equality and health.', 'priority': 'P0', 'effort': 'S (same-day operational)'}
- {'step': 'Make update root/trust owner-configurable persistently (initialised via explicit CLI/owner action, never default), and surface exact unavailable reasons in UI (currently many 503s).', 'priority': 'P1', 'effort': 'M (2-4 pd)'}
- {'step': 'Add release-candidate promotion: build artifact -> signed candidate -> preview/consent -> apply -> verify -> rollback; bind to release workflow (manual-only) and source manifest.', 'priority': 'P1', 'effort': 'L (6-10 pd)'}

**Acceptance criteria:**

- On a temp copy of a REAL installed .app, a signed candidate can be previewed, consented, applied, verified (codesign --verify --deep --strict exit 0, app launches, health OK) and rolled back byte-exactly; no real installed app is modified without explicit owner action.
- Deployment history exists and records each Dev/Stable deploy and update apply/rollback with commit/artifact/L4 digest/outcome; owner can list it; a test proves recording.
- Installed Dev and Stable report the same observed tree at an audited HEAD; installed/running/channel contradictions surface in release provenance.
- Update routes fail closed with honest reason codes when update root/trust are unset; configuring them is an explicit owner action, not an env undocumented side effect.
- Signing limits are stated in UI/route: ad-hoc is not presented as distribution-ready; no release GO claim without Developer ID/notarization evidence.

**Required validation:**

- node --test apps/local-runtime/test/v64-updates.test.js apps/local-runtime/test/v64-update-center-ui.test.js apps/local-runtime/test/v64-app-bundle-updater.test.js apps/local-runtime/test/v64-appbundle-refuse.test.js apps/local-runtime/test/v7-p010-release-provenance-route.test.js ... (full update/release families).
- SHALL_V64_APP_BUNDLE_E2E=1 node --test apps/local-runtime/test/v64-app-bundle-update-e2e.test.js (macOS only; copies real installed app to temp; uses codesign/plutil).
- New: deployment-history recording test; flag on/off release provenance route; temp real-bundle apply/rollback codesign verify test once signer exists.
- scripts/deploy-macos-dev.sh --dry-run with fresh L4 log; never run a real deploy from this audit.

---

### 26 · Vanthor Mission Control

| Field | Value |
|---|---|
| ID / name | **26 — Vanthor Mission Control** |
| Cluster | D — Experience & brand |
| State | **3 — Implemented but not fully integrated** (audit label: implemented but not fully integrated) |
| Priority | **P1** |
| Wave | 1 — *audit proposal:* V7.1 owner-experience closure — W-D1 (gate/pin sub-tasks W-D0) |
| Wave note | W-D1; gate/pin sub-tasks are W-D0 (recorded at wave 0 on the cluster gate list). |
| Milestone | Not separately named by Audit D; the wave proposal stands as the milestone. |
| Module / repo | monorepo — @shall/shall-product (pure domain) + @shall/local-runtime (HTTP + UI); no new package |
| Owner area | Mission Control / Approvals (Owner Experience) — Mission Control / Approvals (Owner Experience); Lead is integrator/merge owner |
| Dependencies | missionControl* pure modules; goals, criteria/steps, goal events/evidence, approvals tables; v7Orchestration.missionControl() and .morningReport(); ApprovalService via missionControlUseCases; S-01 schedule approval-request/approve/revoke + schedule history; Night Shift ledger/executor; central auth gate; settingsRegistry and settings search; sidebarModel (currently has no Approvals dependency) |
| Complexity | **L** |
| Effort estimate range | L — 3–6 engineer-days (estimate) |
| External blockers | None for code closure; Installed-app screenshot/operational acceptance needs the Lead deploy window and unlocked desktop; Owner/product acceptance of sidebar placement is a decision, not a technical blocker |
| Audit source | `docs/implementation/capability-gap-2026-12-25/D-experience-brand.md` § “26 — Vanthor Mission Control” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** One owner-facing executive snapshot of verified progress, blockers, spend, next action and pending owner decisions, plus morning report, notification plan and decision centre. Engineering: deterministic pure builders over goals/evidence/approvals with owner-only routes and the dedicated Approvals view.

**State rationale (audit, 3 — Implemented but not fully integrated):** Pure domain, owner-only routes, a 1,102-line Settings card, the dedicated Approvals view and S-01 grid-approval hooks are implemented and tested (121 local pass, fresh HEAD live Chromium pass for both Mission Control and Approvals). Not state 1: Approvals has no V6.5 unified-sidebar entry; Mission Control is only a Settings card; notification plan has no UI consumer, delivery or persistence; Mission Control is not real-time; no installed-app evidence at HEAD.

**Primary source files:**

- `packages/shall-product/src/missionControl.js (2,141 lines; buildMissionControl L1604, buildMorningReport L1680, buildNotificationPlan L1942, redactMissionControlText L220)`
- `packages/shall-product/src/missionControlNotificationPlan.js (333 lines)`
- `apps/local-runtime/src/missionControlRoutes.js (73 lines)`
- `apps/local-runtime/src/missionControlUseCases.js (552 lines)`
- `apps/local-runtime/src/missionControlRepository.js (46 lines)`
- `apps/local-runtime/src/missionControlPresenter.js (47 lines)`
- `apps/local-runtime/src/missionControlNotificationPlanRoutes.js (234 lines)`
- `apps/local-runtime/src/v3-client.js: V7 Mission block L24174-25275 (~1,102 lines); renderApprovalsView L7608; APPROVALS_POLL_MS=15000 L6982; polling L7712-7730; approvals VIEW_META L135; NAV approvals L575; SETTINGS_V7_MISSION_SEARCH L14938`
- `tests: missionControl.test.js, missionControlNotificationPlan.test.js, v7-mission-notification-plan.test.js, v7-mission-ui.test.js, v7-p002-mission-extraction.test.js, s01-grid-ui.test.js, v7-approvals-ui.test.js, s02-approval-panel-ui.test.js, v7-approvals.test.js, v7-schedule-grid-approval.test.js, v7-schedule-run-now-approval.test.js, v7-nightshift-execution.test.js`

**Test / evidence summary — measured-audit-executed-plus-gates:** 121 pass / 0 fail across 12 files at HEAD (scoped, executed cases; no coverage-instrumentation percentage exists).

- Counts copied from audit: tests **121**, pass **121**, fail **0**, skipped **0**.
- Label: MEASURED — Audit D executed scoped node:test/node suites + fresh temp-runtime Chromium lanes at its worktree HEAD c6b88732; also cluster gates (brand guard EXIT 1, Help gate EXIT 1 at c6b88732); NOT re-run by this register
- Audit-listed groups / notes:
  - missionControl.test.js + missionControlNotificationPlan.test.js: 34 tests / 34 pass / 0 skip / 0 fail
  - v7-mission-notification-plan.test.js: 2 tests / 2 pass / 0 skip / 0 fail
  - v7-mission-ui.test.js + v7-p002-mission-extraction.test.js + s01-grid-ui.test.js + v7-approvals-ui.test.js: 30 tests / 30 pass / 0 skip / 0 fail
  - s02-approval-panel-ui.test.js: 12 tests / 12 pass / 0 skip / 0 fail
  - v7-approvals.test.js + v7-schedule-grid-approval.test.js + v7-schedule-run-now-approval.test.js: 31 tests / 31 pass / 0 skip / 0 fail
  - v7-nightshift-execution.test.js: 12 tests / 12 pass / 0 skip / 0 fail
- Fresh live lanes at audit HEAD:
  - v7-mission-ui-live-e2e.test.js: 1 pass, 15 checks, 7 screenshots (temp runtime, loopback IdP, synthetic data; output under /tmp)
  - s02-approvals-live-e2e.test.js: 1 pass, 17 check groups, 16 screenshots, evidence ok:true, gitHead c6b88732... (temp runtime, loopback IdP; output under /tmp)
- Not run / static caveat:
  - No full L4 at audit HEAD; last green L4 was 6287effa, 20 commits before audit HEAD (6184 tests / 6014 pass / 0 fail / 170 skip / 707,677 ms).
  - No installed-app evidence at audit HEAD (installed Dev is older).
  - No human / screen-reader / physical mobile or Windows validation performed.

**Runtime / installed evidence:**

- Fresh temp-runtime Chromium at HEAD for Mission Control and Approvals (this audit)
- reports/evidence/v7-mission-ui-live-e2e.json: ok true, 15 checks, 7 screenshots, 2026-12-22
- reports/evidence/v7-approvals-ui-live-e2e.json: ok true, 9 checks, 4 screenshots, 2026-12-22
- reports/evidence/s02-approvals-live-e2e-2026-12-25.json: ok true, 17 groups, 16 screenshots, gitHead 676ea6d4
- Installed app: vanthor-live-deployment-2026-12-25 is at 4d19bb5f, Code view only; no Mission Control/Approvals screenshot; CP-358 last L4/deploy 6287effa; HEAD is 20 commits later

**Security notes:**

- Owner-only central auth gate (401 signed-out / 403 non-owner); service bound to bootstrap owner; actor derived server-side; body actor/tenant ignored
- Decision requires server-side digest/expiry/finality/binding; canDecide is a display hint only
- Redaction of secrets/patient-shaped text/emails in pure module and at render/search boundary; S-02 limit: raw decorated context is sent to client and stored before render-time redaction
- Notification plan reads owner-scoped snapshot only; out-of-scope/denied candidates never enter; sends/writes/persists nothing
- Approvals polling is visibility-aware 15 s timer, cleared on hidden/pagehide/leave view
- Night Shift decisions go only to its ledger

**Known critical defects:**

- approvals missing from sidebarModel.js; ensureSidebarUi() deletes legacy #v3-nav (v3-client.js:2736-2745) -> dedicated view has no sidebar destination and zero active state
- Stale v3-client pins after S-02/S-01/W761 edits cause 5 Help + 2 QA01 test failures (cross-cutting)
- Mission Control has no timer/real-time refresh (on-demand only)
- Consumed approvals keep table status approved; S-01 UI infers consumption from schedule history read
- Missing API fields (risk/environment/external target/requested permission) show not recorded; revoked is not an API status

**Missing functionality:**

- real-time/push Mission Control
- persistent notification delivery, quiet-hours state and UI consumer for /api/v1/v7/notification-plan
- first-class Mission Control destination in unified IA
- combined agent-ops/compute-ops executive surface
- consumed/revoked state in the approvals list instead of history probing

**Duplication risks:**

- Four approval-facing surfaces: Action Required inbox, legacy v7-approvals-ui inbox block, dedicated Approvals view, read-only Mission Control runtime approvals + Night Shift ledger; one canonical Approvals view should own decisions while others link

**Bottlenecks:**

- One 35,363-line / 2.97 MB v3-client.js; each UI edit invalidates hash pins in >=6 test files (current break)
- app.js 16,374-line assertion budget; settings/search + views coupled in the same file
- Night Shift real-DB tests take seconds each; full L4 historically ~700 s

**Remediation recommendation:**

- Add Approvals and Mission Control to sidebarModel.js (work or Governance group), SIDEBAR_VIEW_IDS and tests with exactly one active entry
- Surface notification-plan read-only in Mission Control with no-send/no-persist copy + tests, or record it as API-only
- Add a real-time refresh decision (visibility-aware poll) or state plainly it is manual
- Expose consumed/revoked/consumedAt in list payload or record a single status truth
- Refresh pins, rerun affected suites + L4 at HEAD, deploy and capture installed-app screenshots

**Acceptance criteria:**

- Approvals and Mission Control appear as named destinations in the V6.5 unified sidebar; exactly one active entry via createSidebarModel
- existing 121 tests + new sidebar tests pass
- fresh Mission/Approvals live Chromium at HEAD pass
- notification plan either rendered/tested or explicitly API-only in the register
- no new client-side authority
- local L4 green at the delivered SHA and installed-app screenshot of Approvals

**Required validation:**

- node --test the 12 mission/approval files + sidebar model/UI tests
- fresh SHALL_V7_MISSION_UI_E2E=1 and SHALL_S02_APPROVALS_LIVE_E2E=1 temp-output runs
- light/dark + 390px checks (in suites)
- node scripts/secret-scan.mjs
- batched local L4 at HEAD
- R01 refresh
- guarded Dev deploy + health/title/sourceCommit check + screenshot

> **Post-audit HEAD note:** Audit D state is at c6b88732. At f35ef036, 27 test files + pins/allowlist were refreshed in the audit->HEAD delta; the D audit's stale-pin regression and brand-guard findings must be re-verified by re-run before any state change. No state promoted here.

---

### 27 · Self-Improvement Engine

| Field | Value |
|---|---|
| ID / name | **27 — Self-Improvement Engine** |
| Cluster | A — Orchestration & autonomy |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P2** |
| Wave | 3 — *audit proposal:* Wave 3 (P2; proposed 2027-01 after P0/P1 waves) |
| Milestone | Not separately named by Audit A; the wave proposal stands as the milestone. |
| Module / repo | packages/shall-product/src/modelEvolution.js; packages/shall-product/src/adaptiveRoutingScorecards.js; packages/shall-product/src/challenger.js; packages/shall-product/src/outcomeEconomics.js; packages/shall-product/src/performanceEvidence.js; packages/shall-router/src/index.js; packages/shall-router/src/roleRouting.js; apps/local-runtime/src/scorecardSqliteAdapter.js; apps/local-runtime/src/scorecardOutcomeAdapter.js; packages/shall-workforce/src/catalogue.js |
| Owner area | Adaptive routing / learning and evaluation — V5 Intelligent Model Evolution; V7.1 P1-07 adaptive routing scorecards; outcome economics/product intelligence |
| Dependencies | Model benchmarking/telemetry; Task categories and router scoring; Owner approval/identity; Outcome and cost capture; Qualification/defect data; Provider/model catalogue |
| Complexity | **L** |
| Effort estimate range | 10–18 person-days (estimate, not measured) |
| External blockers | None for local model-routing loop; real production A/B/canary evidence needs real workloads/accounts later |
| Audit source | `docs/implementation/capability-gap-2026-12-25/A-orchestration.md` § “27. Self-Improvement Engine” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Improve models, prompts, routing and engineering workflows from verified outcomes without regressions, with rollback on failure. Engineering: observe outcomes/cost/quality, generate evidence-backed improvement candidates, evaluate against a champion with regression gates, promote only qualified changes, audit and roll back.

**State rationale (audit, 4 — Partially implemented):** One narrow closed loop works: model-evolution reviews evaluate/promote/rollback model champions, and both routers consume the champion. adaptiveRoutingScorecards (ledger, experiments, observation-only recommendations, explicit promotion) is pure + adapters + tests but has no production consumer. No general engine learns from outcomes and proposes/validates improvements to prompts, goals, plans or workflows.

**Primary source files:**

- `packages/shall-product/src/modelEvolution.js: 1-2,95-126,130-147,148-159 — Champion/challenger review, measurements, evaluate, promote, rollback.`
- `apps/local-runtime/src/app.js: 14251-14294 — Model-evolution routes and owner-triggered promote/rollback.`
- `packages/shall-store/migrations/0028_model_evolution.sql: 1-35,50 — model_evolution_* tables and model_champions.`
- `packages/shall-router/src/index.js: 87-118 — Work-item router prefers live-eligible champion.`
- `packages/shall-router/src/roleRouting.js: 59-77 — Role router applies champion boost while enforcing role gates.`
- `packages/shall-product/src/adaptiveRoutingScorecards.js: 1-42,276,1102 — Pure scorecard ledger/experiments, observation-only, autoSwitch false; not exported by package index; no runtime route.`
- `apps/local-runtime/src/scorecardOutcomeAdapter.js: 52 — Imports adaptiveRoutingScorecards, but no production import of this adapter.`
- `packages/shall-product/src/challenger.js: 1-104 — Challenger review service; routes app.js:14147-14175.`
- `packages/shall-product/src/outcomeEconomics.js: 7-10,88 — Outcome/cost economics service; routes app.js:15796-15841.`
- `packages/shall-workforce/src/catalogue.js: 136 — Self-Improvement Agent role is catalogue text only.`

**Test / evidence summary — measured-audit-executed:** Audit A executed 110 tests across 7 reported group(s) for this capability: 110 pass, 0 fail, 0 skipped. Shared suites are included where the audit lists them (not additive across capabilities); counts are node:test TAP totals, not a coverage percentage.

- Counts copied from audit: tests **110**, pass **110**, fail **0**, skipped **0**.
- Label: MEASURED — node:test executed by Audit A at its worktree HEAD c6b88732 (runtime groups via temporary /tmp resolver shim); NOT re-run by this register
- Audit-listed groups / notes:
  - packages/shall-product/test/modelEvolution.test.js: 2 tests / 2 pass / 0 fail / 0 skipped
  - packages/shall-product/test/challenger.test.js: 2 tests / 2 pass / 0 fail / 0 skipped
  - packages/shall-product/test/adaptiveRoutingScorecards.test.js: 22 tests / 22 pass / 0 fail / 0 skipped
  - packages/shall-product/test/outcomeEconomics.test.js: 9 tests / 9 pass / 0 fail / 0 skipped
  - packages/shall-product/test/performanceEvidence.test.js: 31 tests / 31 pass / 0 fail / 0 skipped
  - packages/shall-router/test/roleRouting.test.js: 7 tests / 7 pass / 0 fail / 0 skipped
  - apps/local-runtime/test/v5-model-evolution-api.test.js, apps/local-runtime/test/v5-challenger-api.test.js, apps/local-runtime/test/v5-outcome-economics-api.test.js, apps/local-runtime/test/v7-p107-routing-experiment.test.js, apps/local-runtime/test/v7-p107-scorecard-adapter.test.js, packages/shall-router/test/routerChampions.test.js: 37 tests / 37 pass / 0 fail / 0 skipped
- Not run / static caveat:
  - Full L4 at HEAD not run by Audit A (targeted tests only).
  - No coverage percentage claimed.
  - Opt-in flags were not behaviourally verified live; installed-app evidence is repository-recorded only.

**Runtime / installed evidence:**

- Automated only; audited source identical to Dev 6287effa
- Documented L4 at 6287effa; formal qualification 0 days
- No production consumer of adaptive routing scorecards; router champion tests pass

**Security notes:**

- Model evolution measurements/evidence are caller-supplied strings/numbers; no independent evidence binding or reviewer separation
- A caller with API/DB access could fabricate a promote review; promotion changes routing with real cost/privacy impact
- Owner-only routes help but no second-party approval or signature
- Scorecard autoSwitch:false is safe by design; future auto-apply must require explicit owner action with reason/evidence

**Known critical defects:**

- Adaptive scorecards, adapters and runtime tests not wired into any route/job; recommendations never feed model evolution or routing
- modelEvolution has only 2 pure tests
- No capture link from outcomeEconomics, qualification defects, failure events or performanceEvidence
- No scheduled review/learning loop; no prompt/plan/goal improvement loop
- Champion rollback has no time retention/snapshot; no verified real production outcome learning

**Missing functionality:**

- End-to-end learning loop: outcome capture, proposals, independent evaluation, owner approval, staged rollout/canary, rollback
- Prompt/workflow/agent improvement candidate pipeline; improvement backlog
- Experiment assignment/monitoring; regression detection; automatic measurement ingestion
- Model evolution from scorecards/real outcomes; self-development guardrails for code-changing agents

**Duplication risks:**

- Two overlapping learning systems: model champion (live, simple) and adaptive scorecards (pure, richer)
- Both track accept/reject/cost outcomes separately from outcomeEconomics; challenger review is separate again
- Consolidate on one evaluation ledger/adapter; make scorecards feed model evolution

**Bottlenecks:**

- KV/JSON review records and manual API mutation; no background evaluation/measurement collector
- No experiment registry/statistical service in runtime
- Outcome metrics split across outcome economics/qualification/performance evidence with no common task/candidate identity
- No lineage from promotion to observed performance

**Remediation recommendation:**

- extend: Wire adaptiveRoutingScorecards/adapters into a read-only recommendations API and one scheduled improvement worker; feed outcomeEconomics + qualification defects/performance evidence into candidate proposals; require verified evidence and independent review; keep owner-only explicit promote/rollback; reuse scorecard autoSwitch:false semantics.

**Acceptance criteria:**

- Real verified outcomes from prompt/lifecycle runs produce scorecard entries
- Candidate improvement requires predeclared acceptance criteria and independently verified evidence
- Owner-only promotion with reason; automatic fallback/rollback on regression; every promotion/rollback audited
- Router consumes only eligible champions; scorecards endpoint exposed; no auto-switch

**Required validation:**

- Unit round-trip for scorecard ledger/experiment, evidence gate, champion rollback
- Integration through router decision with temp DB; authorization tests; privacy (scorecards accept synthetic/public only); cost leakage checks; no mutation by read-only endpoint

---

### 28 · Unified Desktop / Mobile / Web / CLI experience

| Field | Value |
|---|---|
| ID / name | **28 — Unified Desktop / Mobile / Web / CLI experience** |
| Cluster | D — Experience & brand |
| State | **3 — Implemented but not fully integrated** (audit label: implemented but not fully integrated) |
| Priority | **P1** |
| Wave | 0 — *audit proposal:* W-D0 pin/lane closure -> W-D1 unified IA/search/shortcut integration — later: 1 |
| Wave note | W-D0 pin/lane closure first, then W-D1 unified IA integration. |
| Milestone | Not separately named by Audit D; the wave proposal stands as the milestone. |
| Module / repo | monorepo — @shall/local-runtime UI shell + pure route/sidebar/search/shortcut models; remote-mobile PWA assets; CLI bin; @shall/shall-product Help stack |
| Owner area | Experience & UI platform — Experience & UI platform (Lead integrator) |
| Dependencies | experienceRoute + sidebarModel pure route/IA; workspaceTree* (V7-A1-06 adapts/hides sidebar groups); central auth gate; settingsRegistry; Help runtime/UI controller; remoteMobile + paired-device auth; v7 state from /api/v1/*; macOS native host packaging; CLI launch metadata/PID files |
| Complexity | **XL** |
| Effort estimate range | XL — 8–15 engineer-days for P1 integration closure (estimate) |
| External blockers | Physical mobile/Windows hardware and native screen-reader/human acceptance unavailable; Windows build network evidence missing; Code/test/integration fixes have no external blocker |
| Audit source | `docs/implementation/capability-gap-2026-12-25/D-experience-brand.md` § “28 — Unified Desktop / Mobile / Web / CLI experience” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** One coherent Vanthor experience across macOS desktop, browser /v3, paired-phone remote PWA and CLI: shared state/route model, discoverable navigation, search/palette, keyboard, accessible at phone width. Engineering: unified sidebar model, route-derived active state and search/shortcut registries wired into the shell.

**State rationale (audit, 3 — Implemented but not fully integrated):** Surfaces are real and locally tested (188 audit tests; sidebar/queue/goals/remote/CLI/help wired). But the V6.5 unified sidebar covers 23 of 49 VIEW_META views (no approvals/home/settings/remote/compute/missions...); the 983-line universal search adapter is imported by no runtime file; the 1,615-line shortcut registry is served but loaded by neither shell nor client; CLI is operational only; browser opt-in lane has unresolved failures with no post-fix rerun; 7 tests fail on stale pins.

**Primary source files:**

- `apps/local-runtime/src/v3-client.js (35,363 lines / 2,973,482 B / sha256 7e6430b4...; VIEW_META L114-163 49 views; NAV L569-604 34 items; ensureSidebarUi L2729-2750; renderSidebarModel L3029; loadCurrentView L4245; buildPaletteItems L31730; Approvals view L7608; polling L6982/7712-7730)`
- `apps/local-runtime/src/v3-shell.js (242), shell.js (2,791), v3-style.css (2,512 lines / 205,083 B)`
- `apps/local-runtime/src/sidebarModel.js (1,431; SIDEBAR_VIEW_IDS L145; modes L96, work L106, tools L114)`
- `apps/local-runtime/src/experienceRoute.js (1,192; EXPERIENCES L15 = chat/code/game/marketplace)`
- `apps/local-runtime/src/settingsRegistry.js (1,973)`
- `apps/local-runtime/src/universalSearchAdapter.js (983; zero production importers)`
- `apps/local-runtime/src/shortcuts.js (1,615; served only, zero client/shell references)`
- `apps/local-runtime/src/remoteMobile.js (770) + remote-mobile/{index.html 11,217 B, app.js 40,771 B, style.css 8,776 B, manifest.webmanifest 933 B, sw.js 1,827 B}`
- `scripts/shall.mjs (2,534) + apps/local-runtime/bin/vanthor.mjs (26)`
- `apps/local-runtime/src/helpRuntime.js (924), helpPackagedProvenance.js (226)`
- `tests: 22 experience files (7+14+1) listed in the report verification log`

**Test / evidence summary — measured-audit-executed-plus-gates:** 188 tests / 187 pass / 1 skip / 0 fail across 22 files at HEAD (scoped, executed cases; no coverage percentage). Does NOT include 7 stale-pin failures counted cross-cutting under Help/QA01.

- Counts copied from audit: tests **188**, pass **187**, fail **0**, skipped **1**.
- Label: MEASURED — Audit D executed scoped node:test/node suites + fresh temp-runtime Chromium lanes at its worktree HEAD c6b88732; also cluster gates (brand guard EXIT 1, Help gate EXIT 1 at c6b88732); NOT re-run by this register
- Audit-listed groups / notes:
  - v62-experience-route, v62-shortcuts, v65-sidebar-model, v65-sidebar-ui, v65-queue-goals-ui, v7-p108-universal-search-adapter, v701-sidebar-roving-scope (7): 107 tests / 107 pass / 0 skip / 0 fail
  - v62-prompt-queue, v65-queue-recovery, v65-goals-lifecycle, v65-goals-queue-api, v7-mobile-commands, v7-mobile-transport, v7-mobile-remote-negative-validation, v7-remote-ui, v7-remote-wiring, ops-cli, vanthor-data-cli, v10-ux-mobile-polish, v7-p002-queue-goals-characterization, v7-p002-queue-goals-extraction (14): 79 tests / 78 pass / 1 skip / 0 fail
  - v10-w761-owner-only-load-gating (W761-F2/F3): 2 tests / 2 pass / 0 skip / 0 fail
- Not run / static caveat:
  - No full L4 at audit HEAD; last green L4 was 6287effa, 20 commits before audit HEAD (6184 tests / 6014 pass / 0 fail / 170 skip / 707,677 ms).
  - No installed-app evidence at audit HEAD (installed Dev is older).
  - No human / screen-reader / physical mobile or Windows validation performed.

**Runtime / installed evidence:**

- reports/evidence/vanthor-live-deployment-2026-12-25/README.md + running-vanthor-dev-code-4d19bb5f.png: actual running Vanthor Dev (Code view, unified sidebar modes/work, Code tiles) at 4d19bb5f; Dock icon + About dialog; not at HEAD
- CP-358: last L4/deploy code 6287effa (6,184 tests / 6,014 pass / 0 fail / 170 skip / 707,677 ms); HEAD 20 commits later
- reports/evidence/v7-mobile-transport-live-e2e.json ok true / 15 checks; v7-mobile-commands-live-e2e.json ok true
- v6-pwa-installability-qa-2026-12-21.json predates Vanthor rebrand (manifest name the retired product name, /assets/brand icons) — not a current-brand verification
- reports/evidence/browser-optin-skipped-lane-2026-12-25.json at base 676ea6d4 before W761 fixes

**Security notes:**

- W761-F2/F3 fixed and tested: legacy/local/pending/non-owner sends zero owner-only account-security/workspace-tree requests
- Client visibility is never authority; server routes still gate
- Palette/search use only already-loaded authorized data (no server search endpoint); adapter lookup must pass viewer/workspace scope + redaction (tested but unwired)
- Remote PWA service worker caches only static /remote/ shell, never /api/* (no stale receipt); paired session required
- CLI loopback-only, refuses non-loopback hosts, verifies PID+command before signalling, never dumps env, migrate-data explicit opt-in
- No new network/credential paths in tested UI models

**Known critical defects:**

- 7 tests fail at HEAD on stale v3-client pins (6 files) -> no green L4; last L4 6287effa
- W761 lane fix commits landed after it: F1-F3 d4a8fe13 (contrast + owner-only gating), F4 candidate c6b88732 (richPatch duplicate assistant node), F5 test TTL 84876e57; none rerun in the lane. F6-F12 (18 stale test + 1 branch hardcode) and F13 (2 Help UI timeouts) have no recorded fix or rerun; 21 of 31 failures unverified
- 26 of 49 VIEW_META views have no unified-sidebar entry: home, approvals, intelligence, missions, reality, autopilot, handoffs, memory, specs, graph, challenger, templates, modelevolution, variants, synthetic, outcomes, market, design, previews, compute, commercial, objectives, verify, traceability, remote, settings -> sidebarModel.activeCount = 0 for these routes
- universalSearchAdapter.js has zero production importers; no /api/v1/search route exists
- shortcuts.js has zero references from client/shell (served static only)
- PWA installability evidence is pre-rebrand
- Legacy NAV (34) and sidebarModel (23) are divergent IA lists

**Missing functionality:**

- cross-source global search
- user-rebindable shortcut registry wiring
- desktop-native parity beyond the macOS host
- CLI commands for Goals/Queue/search/approvals (ops-only CLI)
- top-level Devices destination
- Windows/Linux native qualification
- installed-app evidence at HEAD
- mobile hardware validation (Chromium viewport emulation only)

**Duplication risks:**

- Two IA registries (NAV in v3-client.js vs sidebarModel.js); two search implementations (local palette filter vs tested universal adapter); two shortcut systems (inline key handlers vs tested command registry)
- route allow-list strings repeated in app.js; two web manifests with shared icon mapping; consolidate or delete dead code, do not just wire blindly

**Bottlenecks:**

- 35,363-line / 2.97 MB single-file client and 16,374-line app.js
- any edit to v3-client.js invalidates hash pins in >=6 tests (current 7-test break)
- 94-target opt-in browser lane (~18 min serial per prior report) and ~10-12 min L4
- no bundler/component boundary

**Remediation recommendation:**

- Fix pins + rerun W761 lane to close 21 remaining target failures (update stale expectations, remove branch hardcode)
- Extend sidebarModel.js to cover every user-facing destination (at least Approvals, Home, Settings, Remote, Compute, Missions); derive legacy NAV and model from one list; active-state tests
- Decide and wire universalSearchAdapter + /api/v1/search + palette results, or mark deferred and remove duplicate-surface risk; same for shortcuts.js
- Refresh PWA installability evidence under Vanthor; add installed-app screenshot at HEAD
- Record CLI parity gap explicitly; do not claim CLI parity

**Acceptance criteria:**

- All 49 views reachable with a truthful active state from unified sidebar (or recorded exclusion list); Approvals/Home/Settings not dead-end
- universal search wired via scoped API with redaction tests OR explicitly deferred
- shortcut registry loaded or removed from claim
- W761 browser lane rerun at HEAD with every remaining failure classified
- 0 failing tests in scoped suites; L4 green; installed-app screenshot at HEAD

**Required validation:**

- Re-run the 22 scoped experience files, v10-w761-*, browser opt-in lane (94 targets) at HEAD, L4, secret scan, R01 refresh, Dev deploy + health/sourceCommit + screenshot, mobile 390 + keyboard/a11y checks

> **Post-audit HEAD note:** Audit D state is at c6b88732. At f35ef036, 27 test files + pins/allowlist were refreshed in the audit->HEAD delta; the D audit's stale-pin regression and brand-guard findings must be re-verified by re-run before any state change. No state promoted here.

---

### 29 · Game Studio & Creative Intelligence

| Field | Value |
|---|---|
| ID / name | **29 — Game Studio & Creative Intelligence** |
| Cluster | D — Experience & brand |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P2** |
| Wave | 2 — *audit proposal:* W-D2 (UI tests and copy W-D1) |
| Milestone | Not separately named by Audit D; the wave proposal stands as the milestone. |
| Module / repo | monorepo — @shall/shall-product (gameStudio, gameBuilds, six Godot reference modules) + @shall/local-runtime (39 route registrations, game subview UI) + game/reference sample game |
| Owner area | Game Studio / Creative Engineering — Game Studio / Creative Engineering |
| Dependencies | node:sqlite via @shall/shall-store migrations; filesystem under <dataDir>/game-projects/<gameId> with resolved-path guards; local installed Godot 4.8 binary + export templates; game_engine_registry; game_build_jobs durable job table (own state machine); project/agent registry for workforce assign; spawnSync for Godot; node:crypto; external providers disabled; prov_external_marketplace disabled; no network |
| Complexity | **XL** — Audit D: XL for engine parity; L for current Godot closure. |
| Effort estimate range | 6–12 engineer-days for P1 closure (estimate); XL for Unity/Unreal automation |
| External blockers | Godot install/templates must exist on the test host (present here); Unity/Unreal not installed or licensed; no paid providers per founder hard rule -> engine parity limited intentionally; Windows/Android physical device unavailable |
| Audit source | `docs/implementation/capability-gap-2026-12-25/D-experience-brand.md` § “29 — Game Studio & Creative Intelligence” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Turn a concept into a game project: GDD authority, original local creative assets, engine registry/detection, real Godot scaffold/reference/export, checkpointed build jobs, playable slices and workforce planning — no paid providers. Engineering: deterministic Godot reference pipeline with path-safe export and build checkpoints.

**State rationale (audit, 4 — Partially implemented):** Real top-level mode with 6 subviews and working Godot 4.8 reference pipeline (real headless pass at HEAD; prior web QA 20/20 and 44/44); projects/GDD/assets/builds/play/workforce/monetization with 39 route registrations. But engine parity is Godot-only (Unity/Unreal detection-only, automationVerified:false), only 2 local procedural creative providers are connected, build targets limited (web_reference, ios_simulator, godot_web), workforce/roles are planning metadata only, and there is no dedicated Game UI test file.

**Primary source files:**

- `packages/shall-product/src/gameStudio.js (433 lines; GAME_ENGINES L24; engine detection L56-74; Godot project/reference/export L175-249; importCreativeAsset L335; creative providers ~L24-40; workforce L414-431)`
- `packages/shall-product/src/gameBuilds.js (88; GAME_BUILD_TARGETS web_reference/ios_simulator/godot_web)`
- `packages/shall-product/src/godotReference.js (875), godotReferenceQuery.js (261), godotReferenceExternalVerify.js (143), godotReferenceWorld.js (349), godotReferenceQueryFixtures.js (53)`
- `migrations 0047_v6_game_studio.sql, 0049_v6_game_production.sql, 0052_v6_game_monetization.sql, 0053_v6_game_build_jobs.sql, 0054_v6_game_play_defaults.sql, 0056_v6_game_workforce.sql`
- `apps/local-runtime/src/app.js L13365-13430 (39 route registrations / 34 distinct path templates)`
- `apps/local-runtime/src/v3-client.js: loadGameStudio L3889, creative studios L3970-3999, loadGameSubView L4222-4257, GDD/builds/workforce/monetization modals L3905-4014`
- `game/reference/src (44,346 B JS/HTML/CSS/SW; dist + Android/iOS wrappers)`
- `tests: gameStudio.test.js, gameBuilds.test.js, gameWorkforce.test.js, godotReference.test.js, v6-godot-web-route.test.js, v6-game-reference.test.js`

**Test / evidence summary — measured-audit-executed-plus-gates:** 20 pass / 0 fail at HEAD: 15 product (gameStudio+gameBuilds+gameWorkforce), 3 godotReference incl. real Godot 4.8 headless run (10.4 s), 2 route/reference tests. NO dedicated Game Studio UI/VM/E2E file exists.

- Counts copied from audit: tests **20**, pass **20**, fail **0**, skipped **0**.
- Label: MEASURED — Audit D executed scoped node:test/node suites + fresh temp-runtime Chromium lanes at its worktree HEAD c6b88732; also cluster gates (brand guard EXIT 1, Help gate EXIT 1 at c6b88732); NOT re-run by this register
- Not run / static caveat:
  - No full L4 at audit HEAD; last green L4 was 6287effa, 20 commits before audit HEAD (6184 tests / 6014 pass / 0 fail / 170 skip / 707,677 ms).
  - No installed-app evidence at audit HEAD (installed Dev is older).
  - No human / screen-reader / physical mobile or Windows validation performed.

**Runtime / installed evidence:**

- Real Godot 4.8 headless run at HEAD passes (this audit)
- reports/evidence/godot-reference-parity-headless-2026-12-21.json PASS (5/5), godot-reference-parity-web-2026-12-21.json PASS (20/20)
- reports/evidence/godot-reference-polish-headless-2026-12-21.json PASS (9/9), godot-reference-polish-web-2026-12-21.json PASS (44/44)
- reports/evidence/v6-shell-game-studio-2026-12-21.json, v6-game-studio-production-qa-2026-12-21.json (providers shown, GDD approved, budget 1000 / denied 500 / spent 0, workspace files)
- reports/screenshots/v6-game-production-page.png; no installed-app Game Studio screenshot; no live Chromium run at HEAD

**Security notes:**

- Engine binary path from owner-configured local registry; detection reads /Applications etc and plist versions only — local, no network
- Export paths resolved under <dataDir>/game-projects, escape refused; Godot runs only on explicit owner export
- SVG import accepts only 30-40,000-char <svg> with denylist; generated worlds travel as validated base64url query (bounds, caps 40 fireflies / 80 walls / <=640x360)
- Monetization sandbox-only (realPaymentsEnabled default false); must not become real billing
- Game list is project-scoped for non-owner; route auth via central gate

**Known critical defects:**

- Unity & Unreal are detection-only; capabilities.automationVerified:false for ALL engines including Godot (L60-74); no project/adapter/export for them
- prov_owner_assets note says Import pipeline not implemented yet while importCreativeAsset + POST .../assets/import exist — stale catalogue copy
- Workforce roles/assignments are planning metadata only; no dispatch link
- No dedicated Game Studio UI tests; top-level UI not rerun live at HEAD
- Build targets limited; game_build_jobs is a second job/checkpoint lifecycle outside prompt Queue
- createGameFromPrompt GDD is deterministic placeholder scaffold (generationMode deterministic_scaffold), not authored design; no goalId linkage

**Missing functionality:**

- Unity/Unreal engine automation
- broader build/export targets (Android/iOS device, Linux/Windows engine export)
- real creative generation (only local procedural canvas/WebAudio; external provider disabled)
- general asset import beyond SVG
- production analytics/store release pipeline
- unified build/queue visibility
- Game-specific help coverage evidence
- Game UI/VM/E2E test suite

**Duplication risks:**

- JS reference game (game/reference/src/game.js) and Godot port (godotReference*.js GDScript) duplicate gameplay/parity logic (parity tests for reference slice only)
- minimal scaffold vs 3-level reference modes overlap
- roles list in code + DB
- separate build-job lifecycle vs prompt Queue
- Godot version/export logic in gameStudio.js and gameBuilds

**Bottlenecks:**

- single engine depends on installed Godot binary/templates (external availability; ~10 s headless test)
- app.js carries 39 Game routes with no module split
- Game UI inside 35k-line client
- no dedicated UI tests; regressions only caught by manual/QA evidence
- gameStudio.js is 433 very dense lines

**Remediation recommendation:**

- Record Godot-only parity explicitly; set automationVerified truthfully for Godot after real run or leave false and fix the claim
- Add a Game Studio UI VM/E2E test for six subviews + new project/GDD approval/asset approve/play
- Fix stale creative-provider copy; add route-level asset-import security tests
- Decide: wire GameBuildService jobs into Queue/Goals or document the island
- Gate Unity/Unreal behind a scoped decision (P2); do not half-wire

**Acceptance criteria:**

- dedicated Game Studio UI suite covers project -> GDD draft/approve -> asset generation/approval -> build -> play for Godot path
- engine capabilities truthful (Godot automation only after real run)
- Godot tests pass at HEAD; no stale provider copy; Queue/Goals linkage documented or implemented; no network/paid provider introduced

**Required validation:**

- node --test game product tests + godotReference (real Godot) + routes
- new UI VM/live test
- secret scan
- L4
- optional Godot web QA rerun
- screenshots at 1440x900 + 390px for each game subview

> **Post-audit HEAD note:** Audit D state is at c6b88732; no post-audit verification re-run by this register.

---

### 30 · Enterprise Foundation

| Field | Value |
|---|---|
| ID / name | **30 — Enterprise Foundation** |
| Cluster | E — Ecosystem |
| State | **4 — Partially implemented** (audit label: Partially implemented) |
| Priority | **P2** |
| Wave | 5 — *audit proposal:* Deferred / post commercial gate: bookkeeping+audit cleanup in Wave E-2; SSO/SCIM/billing only after founder decision |
| Wave note | Deferred / post-commercial gate: bookkeeping+audit cleanup proposed at Wave E-2; SSO/SCIM/billing only after founder decision (commercial release NO-GO, D-07). |
| Milestone | Deferred / post commercial gate: bookkeeping+audit cleanup in Wave E-2; SSO/SCIM/billing only after founder decision |
| Module / repo | packages/shall-identity/src/index.js; packages/shall-product/src/{authIdentity.js,accountMigration.js,accountSecurity.js,principalAuthorization.js,workspaceLifecycle.js,resourceShares.js,commercialReadiness.js,budgetLedger.js}; apps/local-runtime/src/app.js auth/authz routes; migrations 0001/0009/0036/0062/0064/0069. |
| Owner area | Identity, Authz & Administration (proposed) — No CODEOWNERS; commercial decisions are founder-owned. |
| Dependencies | SQLite canonical store + normalized account tables (migration 0062); Google OIDC client configuration + local callback; principalAuthorization + resourceShares + workspaceLifecycle; audit_events; commercialReadiness/budgetLedger (bookkeeping); SHALL_API_TOKEN optional static fence; auth gate enablement |
| Complexity | **XL** |
| Effort estimate range | Bookkeeping/audit/role consolidation 1-2 weeks; SSO+SCIM 4-8 weeks; billing 6-12+ weeks (all estimates, founder-gated) |
| External blockers | Founder commercial release NO-GO (D-07) and deferred production signing (D-05): billing/payments and commercial enforcement cannot be built/deployed without founder decision.; Enterprise IdP tenant credentials/config required for SSO; SCIM requires a customer IdP; no such credentials in scope.; Payment provider/KYC/tax/legal not available. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/E-ecosystem.md` § “30. Enterprise Foundation” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Organisation/team administration, strong tenant isolation, SSO/SCIM identity lifecycle, audit, quotas/entitlements and billing for self-hosted/enterprise deployments while preserving local-first operation. Engineering: identity, organisation/membership schema, per-resource authz, resource shares, audit_events and entitlement bookkeeping.

**State rationale (audit, 4 — Partially implemented):** Real foundations exist: tenants/organizations/memberships schema, Google OIDC account sign-in with sessions/lock/revoke, a per-resource principal authorization service (role/action matrix, workspace lifecycle, resource shares), legacy IdentityService invites (not exposed), audit_events writes and entitlement bookkeeping. Missing: team/org admin API/UI, SSO/SAML, SCIM, enforced seat/quota limits, billing/payments (intentionally deferred, commercial release NO-GO), central audit read/append-only. Founder decisions intentionally defer commercial release; SSO/SCIM are absent with no recorded deferral.

**Primary source files:**

- `packages/shall-identity/src/index.js: 10-28, 40-60, 62-90, 92-118 — Legacy IdentityService: 9 org/project roles + permission map; bootstrapOwner creates default tenant/org/workspace/owner; invite-only createInvite/acceptInvite; session create/resolve/revoke; can(). Runtime uses only bootstrapOwner (app.js:1077); no routes call createInvite/acceptInvite.`
- `apps/local-runtime/src/app.js: 8, 970, 1077, 1298, 10642 — IdentityService import/instantiation/boostrap; orgId() reads the bootstrap owner's first org_members row; legacy membership fallbacks remain.`
- `packages/shall-product/src/principalAuthorization.js: 1-40, 64-105, 289 — Account-derived principal model (never trusts caller identity), 10 authz actions, 15 resource types, 8 membership roles -> action map; live reload each call; per-parent authorization; shares; fail-closed cross-tenant 404; legacyBootstrapContext only explicit migration.`
- `packages/shall-product/src/authIdentity.js: 62-90 — GOOGLE_OIDC provider constant, AUTH_CHANNELS, Google ID-token verification helpers - only Google OIDC sign-in provider exists.`
- `packages/shall-product/src/accountMigration.js: 1-40, 287-313, 666 — Account migration/dry-run/replay-safe linking of legacy owner to Google account; proof/ticket; no tenant provisioning.`
- `packages/shall-product/src/accountSecurity.js: 1-40 — Account security lifecycle (lock/revoke/delete/terminal state).`
- `apps/local-runtime/src/app.js: 3832-4235 — Auth routes: status, google/start+callback, logout, lock, sessions list/revoke, me; auth-gate optional (authRouteGateEnabled) with legacy local behaviour intact.`
- `apps/local-runtime/src/app.js: 2217, 3615 — Central auth gate: explicit per-resource branches; everything unwired is instance-owner-only (fail closed for other signed-in accounts).`
- `packages/shall-product/src/resourceShares.js: 34-60, 165 — Explicit least-privilege resource shares + append-only share audit (shall_resource_shares, shall_resource_share_audit); routes app.js 5131-5223.`
- `packages/shall-product/src/workspaceLifecycle.js: whole file — Workspace archive/restore/delete lifecycle and authorisation state; 85-test batch includes it.`
- `packages/shall-product/src/commercialReadiness.js: 1-12, 28-55, 78-90 — Edition templates (personal/founder/team/enterprise/self_hosted) + plan assignment + feature entitlement bookkeeping; header explicitly: no payments, invoices or license-key enforcement; overview note says no global endpoint enforcement, helpers for future gating. seatLimit is data only.`
- `packages/shall-product/src/budgetLedger.js: 1-10, 41, 156, 751 — Pure budget ledger: limits/reservations/usage/billingPermissions/scopeSnapshots - spending controls, not tenant quotas or invoices; no network/billing.`
- `packages/shall-store/migrations/0001_init.sql: 5-25, 147-161, 230-236 — tenants, organizations, workspaces, org_members, users, invites; agent definitions; audit_events (tenant_id/user_id/device_id/project_id/work_item_id/action/payload_json) - no immutability triggers found on audit_events.`
- `packages/shall-store/migrations/0062_v64_accounts_identity.sql: whole file — Normalized accounts/identities/sessions/owner proofs/migration claims; 0069 account security; 0064 resource shares; 0036 commercial readiness.`
- `apps/local-runtime/src/app.js: 16065-16105 — Commercial routes: templates, editions, plan, overview, check, overrides; tenant cost authorization helpers.`
- `docs/implementation/FOUNDER_DECISIONS_2026-12-25.md: FOUNDER_DECISIONS D-07 — Commercial release NO-GO; production signing/notarization deferred (D-05); local-first development continues.`

**Test / evidence summary — measured-audit-executed:** Audit E executed 85 tests for this capability: 85 pass / 0 fail / 0 skipped across 8 file(s).

- Counts copied from audit: tests **85**, pass **85**, fail **0**, skipped **0**.
- Label: MEASURED — Audit E executed focused node:test suites at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - 85 pass / 0 fail measured this audit. Not run here: app-level account/security runtime/UI suites (distinct from these pure tests) and commercial API tests.
- Audit-listed test files: `packages/shall-identity/test/identity.test.js`, `packages/shall-product/test/authIdentity.test.js`, `packages/shall-product/test/accountMigration.test.js`, `packages/shall-product/test/principalAuthorization.test.js`, `packages/shall-product/test/commercialReadiness.test.js`, `packages/shall-product/test/budgetLedger.test.js`, `packages/shall-product/test/resourceShares.test.js`, `packages/shall-product/test/workspaceLifecycle.test.js`
- Key tests: principalAuthorization: active membership role/action matrix; cross-tenant 404; no cache: revocation effective on next call; resource shares creation/revocation/audit; accountMigration dry-run/link/idempotence; commercialReadiness entitlement bookkeeping, budgetLedger limits/reservations
- Not run / static caveat:
  - Audit E ran focused suites only; opt-in Chromium E2E, schedule UI E2E, proactive webhook tests, collab/outbox tests and account/security app-level runtime suites were not run (existing-test evidence only).
  - No persistent live runtime/profile was started for Audit E.

**Runtime / installed evidence:**

- Auth/session routes exist (app.js 3832-4235) and the auth gate is wired at 3668-3830; it is optional, so legacy local behaviour remains when auth is unconfigured.
- Only Google OIDC is configured as a sign-in provider (authIdentity GOOGLE_OIDC); no SAML/SCIM/single-sign-on code matched any source path (repo-wide grep).
- Legacy IdentityService createInvite/acceptInvite are not called from app.js (grep shows only bootstrapOwner + orgId + identity session helpers used by auth status).
- Seat limits not enforced outside commercialReadiness (grep seatLimit only commercialReadiness/v3-client).
- Commercial release is explicitly NO-GO / production signing deferred (FOUNDER_DECISIONS D-05, D-07); entitlement endpoints return bookkeeping not payment.
- audit_events has no append-only trigger (grep found no trigger referencing audit_events); no unified audit query route found.

**Security notes:**

- Positive: principal is DB-derived, headers cannot self-assert identity; per-call membership reload (revocation immediate); project/workspace authorization enforced through parents; cross-tenant ID guesses return 404; shares have audit; sessions can lock/revoke; hashed invite tokens; auth gate denies non-owner signed-in accounts on unwired routes (fail closed).
- audit_events is append-only only by convention: no trigger prevents UPDATE/DELETE; direct app writes happen across many modules and some (proactiveWebhook.js:25) omit tenant_id/user_id - audit is not a complete enterprise evidence trail.
- Entitlements/seat limits are declarative only: commercial.getPlanFeature exists but is not a global gate; an owner could assign 'enterprise' tiers with no enforcement; no seat counting or quota guard at service boundaries.
- SSO absent: only Google OIDC; SCIM absent: no automated provisioning/deprovisioning - offboarding is manual via account security; this is a genuine enterprise-blocking gap.
- Local-first multi-user: single Node process, SQLite, optional loopback/token fence; remote exposure requires explicit hosts/trusted origins; no tenant-isolated DB or per-tenant encryption.
- Legacy IdentityService role map and principalAuthorization role map are duplicated and can diverge (identity ROLES 9 vs authz 8 roles); new code must use principalAuthorization.

**Known critical defects:**

- No org/team/member management API or UI: only bootstrap creates org/workspace; invites exist only in legacy library.
- No SSO/SAML/OIDC IdP configuration (only Google sign-in), no SCIM provisioning, no domain verification.
- No enforced quotas or seats; entitlement is bookkeeping only (commercialReadiness.js:90); billing/payments/invoices absent by design.
- audit_events lacks immutability enforcement and a central read/export API; some writers omit tenant attribution.
- Two role/permission maps (shall-identity PERMISSIONS vs principalAuthorization AUTHZ_ROLE_ACTIONS) risk divergence; users.role is display data per principalAuthorization.
- Legacy identity invite/session paths are untested dead code from runtime routes (may confuse security review).

**Missing functionality:**

- Organization/workspace/member administration API + UI (invite, role change, remove, audit)
- SSO: SAML/OIDC enterprise IdP with workspace-level config and JIT provisioning
- SCIM 2.0 users/groups provisioning and deprovisioning
- Enforced seat/usage quotas and plan gating at service boundaries
- Billing: subscriptions, invoices, payment methods, tax, license keys (deferred)
- Global tenant-scoped audit query/export and WORM/append-only enforcement
- Tenant-level data isolation/export/delete and residency controls
- Policy administration UI, approval workflow for role grants
- Per-tenant resource limits (CPU/RSS/storage) and quotas

**Duplication risks:**

- shall-identity PERMISSIONS/ROLES vs principalAuthorization AUTHZ_ROLE_ACTIONS; users.role (display) vs org_members/memberships role; consolidated role map needed.
- Legacy invites/sessions vs account sessions/account migration: two session/identity stacks; ensure only account sessions authorize.
- EDITION_TEMPLATES (commercialReadiness.js) vs seeded commercial_editions in DB: template vs records can drift; one source of truth for plan definitions.
- budgetLedger billingPermissions vs commercialReadiness entitlements vs provider quotas: distinct concepts that may be conflated in UI/API.

**Bottlenecks:**

- identity and authorization live in large app.js route blocks plus pure services; route-level coverage gaps default to owner-only.
- Google OIDC requires credentials/network not available in local-only audits; SSO requires enterprise tenant cooperation.
- Single SQLite database for all tenants; no RLS (SQLite): isolation is application-level authorization only.
- No payment provider, no signing infrastructure (D-05) - commercial release blocked.

**Remediation recommendation:**

- 1. Founder decision first for enterprise scope: which of SSO/SCIM/quotas/billing are committed vs deferred; do not build billing under current NO-GO.
- 2. Close bookkeeping gaps now (P2, low risk): enforce entitlements with one helper at route/service boundaries; count seats against active memberships; fail closed when over limit. Or explicitly label as not enforced in UI/API.
- 3. Make audit enterprise-grade: SQLite trigger preventing audit_events UPDATE/DELETE, ensure every writer sets tenant_id/user_id/project_id, add tenant-scoped paginated read/export route with authorization.
- 4. Wire the invite/member administration path (or delete legacy invites) and expose role management using principalAuthorization role map; consolidate role/permission definitions to one module and have shall-identity import it.
- 5. Only after founder approval: add SAML/OIDC SSO via a vetted IdP library and SCIM 2.0 endpoints; add seat/quota enforcement tests; then billing integration with a chosen provider.
- 6. Tests: seat/quota enforcement, audit immutability/tenant filter, invite/role-change authz (owner/admin/member), SSO/SCIM negative tests when built.

**Acceptance criteria:**

- Single canonical role/permission map is used by identity + principal authorization; tests prove parity.
- audit_events rows are immutable (SQLite trigger) and every audit writer records tenant_id/user_id; a tenant-scoped read/export API exists and is authorized.
- Plan/seat entitlements are either enforced at service boundaries with tests or explicitly labelled 'not enforced' in every API/UI response.
- Member administration (invite/role change/remove) works with audit and authz, or legacy dead paths are removed.
- SSO/SCIM/billing are only built after explicit founder decision; scoped in separate records.

**Required validation:**

- Policy unit tests for role map parity, seat quota enforcement, audit immutability + tenant filter
- Authz integration tests for member admin (owner/admin/member/cross-tenant)
- Negative tests for SSO/SCIM only when those exist
- Migration/regression tests for normalized accounts + legacy bootstrap

---

### 31 · Data Architecture & Integrity

| Field | Value |
|---|---|
| ID / name | **31 — Data Architecture & Integrity** |
| Cluster | B — Governance foundations |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* W2 - data lifecycle (recommended, proposed) |
| Milestone | M2 - Integrity & observability hardening (recommended, proposed) |
| Module / repo | packages/shall-store (70 SQL migration files, 176 tables), packages/shall-backup (index.js, encryptedBackup.js), apps/local-runtime/src (v7ContextBackup.js, isolatedRestoreService.js), packages/shall-product/src/restoreDrill.js, offlineOutbox.js |
| Owner area | Store / backup-restore subsystem — Store + backup/restore subsystem (packages/shall-store, packages/shall-backup, apps/local-runtime/src/isolatedRestoreService.js). No CODEOWNERS. |
| Dependencies | Node >=22.5 node:sqlite; node:crypto AES-256-GCM + scrypt; filesystem; SQLite WAL; owner passphrase (env/in-memory only); schema_migrations; workforce_settings; node:os temp dirs |
| Complexity | **L** |
| Effort estimate range | 8-15 engineer-days |
| External blockers | Founder/owner decision on W581 F4 residual and backup passphrase handling.; No external network needed. Keychain-free tests only (STOP respected). |
| Audit source | `docs/implementation/capability-gap-2026-12-25/B-governance-foundations.md` § “4. Capability 31 — Data Architecture & Integrity” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** One durable, recoverable, auditable local system of record: no lost, duplicated or silently corrupted work or approvals. Engineering: versioned schema, atomic transactions, idempotent writes, outbox, encrypted backup + verified restore, explicit retention/deletion.

**State rationale (audit, 4 — Partially implemented):** Strong SQLite/WAL/FK/transactions/encrypted backup/restore core (all tested here), but no scheduled backup, narrow retention, no migration checksum, F4 restore-hardening acceptance open, stale migration-list test drift observed.

**Primary source files:**

- `packages/shall-store/src/migrate.js:13-42; migrations/ 70 files; missing 0068; latest 0071`
- `packages/shall-store/migrations/0016_command_idempotency.sql:1-7; 0009_workforce.sql:96-115; 0001_init.sql:201-235; 0063_v65_goals.sql:140-151`
- `packages/shall-store/test/store.test.js:5,17,23,33,43,53`
- `packages/shall-backup/src/index.js; encryptedBackup.js (AES-256-GCM+scrypt header)`
- `apps/local-runtime/src/v7ContextBackup.js:1398-1443 (retention)`
- `apps/local-runtime/src/isolatedRestoreService.js (4936 L; F4 hardening)`
- `packages/shall-product/src/restoreDrill.js (2625 L)`
- `apps/local-runtime/src/app.js:1044-1057 (backup runner requires passphrase)`
- `apps/local-runtime/src/promptQueueOperations.js:341-374,380-470`
- `packages/shall-product/src/offlineOutbox.js:1-45`
- `docs/implementation/D01_W581_F2_F4_ENGINEERING_CLOSURE_2026-12-25.md:76-95`

**Test / evidence summary — measured-audit-executed:** Audit B reported these executed groups for this capability: 65 test executions, 65 pass (shared suites appear in more than one capability and are NOT additive). Audit B cluster aggregate: 347 tests / 347 pass / 0 fail / 0 skipped, 31 files, 17,224.5 ms.

- Counts copied from audit: tests **65**, pass **65**, fail **0**, skipped **0** (shared suites; not additive across capabilities).
- Label: MEASURED — Audit B executed 347 tests at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - packages/shall-store/test/store.test.js 6/6 pass
  - packages/shall-backup/test/backup.test.js 7/7 pass
  - packages/shall-backup/test/encryptedBackup.test.js + auxiliary-profile-stores.test.js 31/31 pass
  - packages/shall-backup/test/app-state-roundtrip.test.js 11/11 pass
  - shall-policy policy+approvals 10/10 pass
  - fresh in-memory migrate: 70 files -> 176 tables, 410 indexes, 63 triggers, quick_check ok, foreign_key_check empty
- Not run / static caveat:
  - full L4
  - opt-in browser tests
  - live restore drill at HEAD

**Runtime / installed evidence:**

- Fresh-DB in-memory migration verified locally (see testCoverageMeasured).
- D-03 baseline data_integrity=OBSERVED via PRAGMA integrity_check=ok, foreignKeyViolationRows=0 (structural SQLite only).
- D-03 recovery_drill_outcomes=NOT_EXERCISED (0 recovery_tests rows); queue_persistence=NOT_EXERCISED.
- No live restore at HEAD.

**Security notes:**

- Restore is the highest-risk write path: F4 39-table hardening is in code but 124 classified remainder tables exist and owner acceptance is OPEN (D01:93-95).
- Symmetric backup-passphrase HKDF/HMAC: a passphrase holder can re-tag a report-only lie; no host/OS attestation (D01-9-R1 OPEN).
- SQLite DB is not encrypted at rest (backups are); OS file access = full DB read.
- Audit/event tables grow forever (retention gap).
- Copying metadata e.g. preview_sessions.status='active' is covered by hardening list.

**Known critical defects:**

- No automatic/scheduled encrypted backup: only a repair runner when allowHealthRepairs===true and a >=12-char SHALL_BACKUP_PASSPHRASE is set (app.js:1044-1057); no timing/schedule found.
- Retention only knowledge + manually applied backup retention (v7ContextBackup.js:1398-1443); no retention for audit_events, prompt_runs.steps_json, agent_events, attachments, history.
- migrate.js records version + applied_at only, no content checksum; a changed applied migration is undetected.
- 70 migration files, latest 0071, 0068 missing (numbering gap); schema-count arithmetic drift had to be pinned (v10-r02-restore-drill-real-receipts.test.js:96-101).
- data-migration.test.js: 3 stale expected-migration-list failures observed at HEAD.
- Single-writer SQLite only; no PITR or off-device copy.

**Missing functionality:**

- scheduled backup + verify + restore rehearsal automation
- generalized retention/deletion jobs with dry-run and confirm
- hard-delete cascade for account erasure
- migration checksum manifest
- backup key rotation/recovery policy
- documented RPO/RTO
- DB-level tenant isolation

**Duplication risks:**

- Three backup/restore stacks: shall-backup, v7ContextBackup, isolatedRestoreService+restoreDrill.
- Retry/backoff in offlineOutbox and separately in scheduleRetry.
- Two idempotency namespaces: prompt_runs.metadata_json.commandId unique index vs outbox commandId.

**Bottlenecks:**

- SQLite single writer
- whole steps_json rewritten per step
- worktree du/copy 46.6s mean in hygiene evidence
- no vacuum/retention; JSON extract indexes on metadata only; large audit tables lack pagination/retention

**Remediation recommendation:**

- Schedule encrypted backup + verify + restore drill (alert on failure).
- Add dry-run retention engine covering events/prompts/attachments.
- Add migration checksum column + 0068 tombstone/note; fix 3 stale data-migration expectations.
- Close the F4 owner decision and enumerate the 124 tables.
- Document RPO/RTO and key recovery.

**Acceptance criteria:**

- A scheduled backup runs, verifies (sha256 + decrypt) and alerts on failure; a restore drill passes on a fresh DB.
- Retention policy can prune audit/event/prompt data with dry-run counts, explicit confirm, and an audit record.
- A changed applied migration is detected by checksum before running.
- Migration gap documented/pinned; data-migration tests green.
- F4 owner decision recorded (accept with limits, or the 124 tables addressed).

**Required validation:**

- store 6/6, backup 38/38, encrypted 31/31, app-state 11/11, data-migration 16/16 after fix, W581 focused 37/37, new restore drill on a fresh temp DB
- full L4 at final SHA

---

### 32 · Observability & Operational Intelligence

| Field | Value |
|---|---|
| ID / name | **32 — Observability & Operational Intelligence** |
| Cluster | B — Governance foundations |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* W2 - data lifecycle (recommended, proposed) |
| Milestone | M2 - Integrity & observability hardening (recommended, proposed) |
| Module / repo | apps/local-runtime/src/app.js (health :3818; runtime diagnostics :15579), packages/shall-product/src/runtimeDiagnostics.js, health.js, packages/shall-collab/src/index.js, scripts/local/operational-observation.mjs (D-03, 1524 L) |
| Owner area | Observability / diagnostics — Diagnostics/observability area (runtimeDiagnostics/health + local-runtime composition). No CODEOWNERS. |
| Dependencies | audit_events; agent_events; prompt_runs.steps_json; SQLite; loopback /api/v1/health; OS ps/du/git for D-03; no telemetry backend |
| Complexity | **M** |
| Effort estimate range | 5-10 engineer-days |
| External blockers | None for local logs/metrics/alert.; No external telemetry service without a founder/privacy decision. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/B-governance-foundations.md` § “5. Capability 32 — Observability & Operational Intelligence” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Know whether the local system is healthy, why an agent/prompt failed, what changed and whether reliability is improving — from real signals, not guesses. Engineering: structured logs, metrics, tracing/correlation IDs, health, alerting, incident history and a real observation collector.

**State rationale (audit, 4 — Partially implemented):** Health/diagnostics and collab event correlation exist with good pure tests; but no structured logs, request trace IDs, metrics, alerting or unified incident history; the new D-03 collector has no functional tests and is outside the runtime.

**Primary source files:**

- `apps/local-runtime/src/app.js:3818-3825 (/api/v1/health,/readiness), :15579-15610 (runtime diagnostics, health diagnose), :5799-5810 (pushStep), :6228,6277,6331,6348,6374,6479,6494 (collab.publish)`
- `packages/shall-product/src/runtimeDiagnostics.js:113,127 (privacy whitelist)`
- `packages/shall-product/src/health.js (546 L)`
- `apps/local-runtime/src/server.js:22-64 (only 5 console lines)`
- `packages/shall-store/migrations/0009_workforce.sql:96-115 (agent_events incl. correlation_id)`
- `packages/shall-collab/src/index.js:44-76 (publish; correlationId defaults to event id)`
- `scripts/local/operational-observation.mjs:1-47 (19 fields), :1498 (append loop)`
- `reports/evidence/d03-operational-observation-baseline-2026-12-25.json`

**Test / evidence summary — measured-audit-executed:** Audit B reported these executed groups for this capability: 49 test executions, 49 pass (shared suites appear in more than one capability and are NOT additive). Audit B cluster aggregate: 347 tests / 347 pass / 0 fail / 0 skipped, 31 files, 17,224.5 ms.

- Counts copied from audit: tests **49**, pass **49**, fail **0**, skipped **0** (shared suites; not additive across capabilities).
- Label: MEASURED — Audit B executed 347 tests at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - runtimeDiagnostics.test.js 34/34 pass
  - health.test.js 15/15 pass (inside 44-test health+outbox run)
  - offlineOutbox remainder of that run
- Not run / static caveat:
  - No functional tests exist for operational-observation.mjs (only 4 mention lines in vanthor-tests-compat-policy.test.js:176-185).
  - opt-in Chromium; full L4.
- Operational evidence: D-03 baseline (base 1e87ea34, 3 samples / 22.58s): health ok (3/3 HTTP 200, latency 3.08/1.04/1.16 ms); RSS host 84.6MB + runtime 94.3MB; disk 95.64% used (41.99GB free) -> attention signal disk_used_percent_high (threshold 90); worktrees 741; approval_enforcement/queue_persistence/agent_execution_reliability/goal_persistence/recovery_drill_outcomes = NOT_EXERCISED; security_incidents = UNAVAILABLE.

**Runtime / installed evidence:**

- D-03 baseline: health ok; disk 95.64% attention; many fields NOT_EXERCISED or UNAVAILABLE; formal 14-day qualification 0 days/not started.
- No HTTP server started at HEAD.

**Security notes:**

- New logging must not write prompt text, tool output or secrets (runtimeDiagnostics whitelist :113,127).
- pushStep persists free-text details in prompt_runs.steps_json unbounded (privacy + retention concern).
- No incident classifier -> absence of observed incidents is not assurance.

**Known critical defects:**

- No request/trace/correlation ID in HTTP; 0 console.* in app.js; only 5 console lines in server.js.
- No JSON log schema; no metrics endpoint/histograms; no OpenTelemetry/Prometheus/traceparent.
- No alert evaluator (only D-03 attentionSignals); no unified incident ledger (only qualification/reality domain incidents at app.js:7941-7953,13755-13763).
- D-03 collector not in npm scripts; no tests for the collector.
- pushStep read-modify-write entire steps_json per step (O(n)).
- Multiple overlapping diagnostics surfaces with different status vocabularies.

**Missing functionality:**

- structured logs + request IDs
- metrics/counters/latencies for queue/scheduler/approvals/policy denies
- tracing
- alert thresholds + routing
- incident history/audit
- collector tests and integration with health/diagnostics
- retention for logs/events

**Duplication risks:**

- Diagnostics across runtimeDiagnostics (2078L), health (546L), governanceDiagnostics (818L), contextGovernanceDiagnostics (642L), recoveryDiagnostics (871L), reliabilityDiagnostics, ownerReadinessDiagnostics, v7ReadinessWiring.
- steps_json and agent_events both carry progress; no single timeline.

**Bottlenecks:**

- pushStep reads+rewrites the full JSON array; steps_json unbounded.
- agent_events volume caps but no retention.
- D-03 samples SQLite with an 8s timeout every 60s and shells out for OS facts.

**Remediation recommendation:**

- Request ID middleware + JSON log on every state mutation (content-free).
- Expose /api/v1/metrics (counts/latencies from scheduler/queue/approvals).
- Alert evaluator reusing D-03 attentionSignals and thresholds (disk/memory/queue age).
- incident ledger + API.
- Tests for D-03 summary and correlation propagation.
- Unify diagnostics status vocabulary and bound steps_json.

**Acceptance criteria:**

- A mutating request emits a structured JSON log line with requestId, route, status, durationMs; no prompt text/secrets (test asserts).
- /api/v1/metrics (or health extension) returns live queue/scheduler/approval counts; a test proves they change after a claim.
- A threshold breach (e.g. disk > 90%) produces an alert record and an incident row; incident history is queryable.
- D-03 collector has unit tests for field statuses and summary monotonicity; invoked by an npm script.
- steps_json growth is bounded or split.

**Required validation:**

- runtimeDiagnostics 34/34, health 15/15; new HTTP/log tests via temp createApp; short D-03 dry run against temp DB; full L4

---

### 33 · Security & Privacy Hardening

| Field | Value |
|---|---|
| ID / name | **33 — Security & Privacy Hardening** |
| Cluster | B — Governance foundations |
| State | **5 — Implemented but architecturally inadequate** (audit label: implemented but architecturally inadequate) |
| Priority | **P0** |
| Wave | 1 — *audit proposal:* W1 - default-on authority (recommended, proposed) |
| Milestone | M1 - Governance & isolation hardening (recommended, proposed) |
| Module / repo | apps/local-runtime/src/app.js (auth/authz gates, host/origin fence), packages/shall-product/src/principalAuthorization.js, egressRuntime.js, updateSigningGate.js, updateSigning.js, encryptedBackup.js, isolatedRestoreService.js, v64-security-matrix.test.js |
| Owner area | Platform security — Platform security (local-runtime auth composition + shall-product security modules). No CODEOWNERS. |
| Dependencies | OAuth/OIDC config (Google client id/secret/redirect), sessions in DB, accountMigration; SHALL_API_TOKEN, SHALL_HOST, SHALL_ALLOW_REMOTE, SHALL_TRUSTED_ORIGINS; updateSigningTrust injection; OS code-signing keys (absent); egress policy state; restore passphrase; updatePolicy/updateSigning modules |
| Complexity | **L** |
| Effort estimate range | 10-20 engineer-days (excludes certificate acquisition and third-party pentest) |
| External blockers | Founder/owner decision on W581 F2/F4 acceptance & local-trust boundary; Apple Developer signing/notarization credentials/identity; macOS Keychain unlock; Windows/mobile hardware; human security review/pentest |
| Audit source | `docs/implementation/capability-gap-2026-12-25/B-governance-foundations.md` § “6. Capability 33 — Security & Privacy Hardening” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Protect owner/tenant data and authority: prevent cross-tenant access, secret leakage, unauthorised mutation, supply-chain/update compromise and unsafe restore. Engineering: authn/authz gates, origin/CSRF/host fences, egress classification/enforcement, secret scanning, update signature/provenance, encrypted backup and hardening tests.

**State rationale (audit, 5 — Implemented but architecturally inadequate):** Broad control set + large passing security matrix, but the auth gate is enabled only when OAuth is configured, egress and unified policy are default-off, no production update-signing trust exists, and W581 F2/F4 acceptance decisions remain open.

**Primary source files:**

- `apps/local-runtime/src/app.js:815 (updateSigningTrust=null), :877 (egress flag), :1168 (authConfigured), :1409 (authRouteGateEnabled), :2217-3616 (authGateAuthorizeRequest; default-deny :3616), :3662-3712 (host/origin + self-asserted identity fences), :3719-3765 (session gate), :12972 (update routes)`
- `apps/local-runtime/src/server.js:15-23 (refuses non-loopback unless SHALL_ALLOW_REMOTE=1 + SHALL_API_TOKEN)`
- `apps/local-runtime/src/egressRuntime.js:21-25 (OFF default)`
- `apps/local-runtime/src/updateSigningGate.js:13-16 (no bundled key/default trust)`
- `packages/shall-product/src/updateSigning.js`
- `packages/shall-product/src/principalAuthorization.js:82-102`
- `apps/local-runtime/test/v64-security-matrix.test.js (11 tests; docs: 270 probes / 33 groups at 2026-12-22)`
- `docs/implementation/D01_W581_F2_F4_ENGINEERING_CLOSURE_2026-12-25.md:76-95`

**Test / evidence summary — measured-audit-executed:** Audit B reported these executed groups for this capability: 71 test executions, 71 pass (shared suites appear in more than one capability and are NOT additive). Audit B cluster aggregate: 347 tests / 347 pass / 0 fail / 0 skipped, 31 files, 17,224.5 ms.

- Counts copied from audit: tests **71**, pass **71**, fail **0**, skipped **0** (shared suites; not additive across capabilities).
- Label: MEASURED — Audit B executed 347 tests at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - v64-security-matrix.test.js 11/11 pass (includes evidence-ledger consistency test; doc reports 270/270 probes at 2026-12-22 — not re-simulated here)
  - egressPolicy.test.js 19/19 pass
  - v64-exec-env 4/4, v64-exec-isolation 3/3, v7-p003-* + boundary facade 24/24, boundary sink 10/10
- Not run / static caveat:
  - update-signing suites (4 files; declared, not executed here)
  - security matrix with SHALL_SECURITY_MATRIX_EVIDENCE (no evidence written here)
  - opt-in Chromium, Keychain-dependent tests (STOP), full L4
- Operational evidence: D-03 security_incidents=UNAVAILABLE (no dedicated incident feed); no live auth/penetration test at HEAD; no production signing artifact.

**Runtime / installed evidence:**

- D-03 baseline: security_incidents UNAVAILABLE — 0 observed is not a clean bill.
- No updated production signing artifact exists; update signing trust not injected in server.js/packaging (grep only tests).
- Keychain STOP preserved: 5 Keychain tests excluded from L4 lane; full local macOS suite not rerun after the prompt.
- No live auth/penetration test at HEAD.

**Security notes:**

- Auth gate enabled only when OAuth configured or gated test mode: authRouteGateEnabled = authConfigured || authTestMode (app.js:1409); else legacy local trust = any local process passing loopback host/origin checks is treated as owner for many routes.
- Egress enforcement off by default (egressRuntime.js:21-25; app.js:877,958).
- Update signing trust has no production injection: app.js:815 updateSigningTrust=null; updateSigningGate.js:13-16 says no bundled key/default trust -> owner update routes answer 503; grep finds no non-test injection in server.js/packaging.
- Tokenless legacy mode has no per-request auth; origin fence helps browser CSRF but not local processes.
- W581-F2/F4 acceptance open; unkeyed evidence seals; 124 restore-remainder tables.

**Known critical defects:**

- Default-off auth gate in legacy/local mode and default-off egress.
- No production signing/notarization or update-signing trust anchor.
- W581-F2 keyed boundary acceptance / F4 124 remainder + no goal_approvals reconciliation UI/API (D01-9-R3) + symmetric passphrase MAC no host attestation (D01-9-R1).
- Keychain STOP: full macOS suite not rerun; 5 Keychain tests excluded; Windows/mobile unavailable.
- D-03 cannot detect security incidents (no event feed/classifier).
- No new code defect found in this read-only pass.

**Missing functionality:**

- production signing identities + notarization + published artifacts
- owner decision on legacy local-trust boundary
- default-on egress
- security incident store/classifier
- privacy retention/erasure
- secret-rotation policy
- documented threat model
- independent penetration test
- W581 F2/F4 acceptance closure

**Duplication risks:**

- Two egress/classification layers (shall-classification guard vs egressRuntime policy).
- Two update-signing implementations intentionally mirrored (updateSigningGate route gate vs scripts/shall-updates.mjs engine gate).
- Auth checks duplicated in central middleware + per-route authIsInstanceOwner checks; v64-security-matrix overlaps smaller security suites.

**Bottlenecks:**

- OAuth depends on external Google configuration; no local session bootstrap when auth not configured.
- In-process origin/host checks only.
- Security matrix is expensive and not in default L4.

**Remediation recommendation:**

- Decide/enforce readiness mode: default local = explicit single-user trust or require auth.
- Enable egress enforcement by default after migrating default policy.
- Inject production signing trust + ship signed/notarized artifact.
- Record W581 F2/F4 owner acceptance and address 124-table remainder.
- Lift Keychain STOP on owner approval, run full suite.
- Add incident ledger/alert; run security matrix at HEAD with evidence.

**Acceptance criteria:**

- A documented default threat model; when auth is unconfigured the UI/status explicitly says local-owner trust; auth-configured tests prove 401/403 on all data routes.
- Egress default-deny with remote allow-list active on fresh state (test).
- updateSigningTrust injected by the packaged entrypoint with real trusted keys; unsigned/missing-sig refused; signed candidate verifies.
- W581 F2/F4 decision recorded; 5 Keychain tests run or explicit waiver recorded; security matrix green at HEAD with evidence.
- No secret scan findings.

**Required validation:**

- v64 security matrix 11/11 (+evidence at HEAD), egressPolicy 19/19, boundary/permission suites, update-signing suites (4 files), Keychain tests where allowed, full L4 + macOS lane, secret-scan

---

### 34 · Reliability & Distributed Execution Correctness

| Field | Value |
|---|---|
| ID / name | **34 — Reliability & Distributed Execution Correctness** |
| Cluster | B — Governance foundations |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P1** |
| Wave | 2 — *audit proposal:* W2 - reliability (recommended, proposed) |
| Milestone | M2 - Integrity & observability hardening (recommended, proposed) |
| Module / repo | packages/shall-execute/src/scheduler.js (leases), packages/shall-product/src/scheduleRetry.js, schedules.js, apps/local-runtime/src/scheduleExecutor.js, promptQueueOperations.js, goalPromptWorker.js, offlineOutbox.js |
| Owner area | Execution / scheduler reliability — Execution/scheduler reliability (packages/shall-execute + prompt queue runtime). No CODEOWNERS. |
| Dependencies | SQLite BEGIN IMMEDIATE; prompt_runs lease columns; schedule_events append-only retry state; schedule_runs; outbox tables; system clock; single scheduler process |
| Complexity | **L** |
| Effort estimate range | 8-15 engineer-days |
| External blockers | None technical.; Real multi-machine distributed execution is out of scope for the local-first architecture (document as deferred). |
| Audit source | `docs/implementation/capability-gap-2026-12-25/B-governance-foundations.md` § “7. Capability 34 — Reliability & Distributed Execution Correctness” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Work survives crashes, restarts and concurrency; retries stay bounded; no duplicated side effects; the owner can recover stuck work. Engineering: locks/leases, heartbeats, fencing, idempotency keys, retry/backoff/classification, dead-letter/manual recovery and outbox ordering.

**State rationale (audit, 4 — Partially implemented):** Leases/heartbeats/recovery and S-03 schedule retry are real and tested; retry applies to schedules only; no monotonic fencing/external-effect idempotency; single-writer SQLite; no crash/restart tests at HEAD.

**Primary source files:**

- `packages/shall-execute/src/scheduler.js:4-18,149,199-205,457-504,1111-1215,1262-1300`
- `packages/shall-product/src/scheduleRetry.js:28-45,100-132,241-340`
- `packages/shall-product/src/schedules.js:3044 L; schedule retry event state`
- `apps/local-runtime/src/scheduleExecutor.js:492-556,687-698`
- `apps/local-runtime/src/promptQueueOperations.js:646 (manual retryPrompt)`
- `packages/shall-product/src/offlineOutbox.js:1-45`

**Test / evidence summary — measured-audit-executed:** Audit B reported these executed groups for this capability: 106 test executions, 106 pass (shared suites appear in more than one capability and are NOT additive). Audit B cluster aggregate: 347 tests / 347 pass / 0 fail / 0 skipped, 31 files, 17,224.5 ms.

- Counts copied from audit: tests **106**, pass **106**, fail **0**, skipped **0** (shared suites; not additive across capabilities).
- Label: MEASURED — Audit B executed 347 tests at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - scheduler-v3.test.js + recovery-concurrency.test.js 10/10 pass
  - v7-schedule-retry-policy.test.js 6/6 + v7-schedule-retry-backoff 15/15 pass
  - schedule run-now/grid/owner-authz 31/31 pass
  - offlineOutbox (+health) 44/44 pass
- Not run / static caveat:
  - stress/load/opt-in crash suites; full L4
- Operational evidence: D-03 baseline: queue_persistence NOT_EXERCISED (0 prompt_runs, 0 schedule_runs); agent_recovery NOT_EXERCISED; recovery_drill_outcomes NOT_EXERCISED (0 recovery_tests).

**Runtime / installed evidence:**

- D-03 baseline shows no queue/recovery exercise; no killed-process/restart experiment at HEAD.
- No HTTP server started.

**Security notes:**

- Stale lease reclaimed without a monotonic fencing token; only ownership check is lease_owner = this.ownerId (scheduler.js:1266,1296).
- Lost-lease worker's external side effect cannot be undone; cooperative abort only.
- Retry must never auto-run auth/approval/permanent failures (enforced in scheduleRetry.js:44 and scheduleExecutor F4).

**Known critical defects:**

- S-03 retry only for schedule_runs; prompt_runs has no automatic retry/backoff (retryPrompt is manual, promptQueueOperations.js:646).
- No monotonic fencing token; external side effects not idempotent/fenced.
- SQLite single-writer/single-process assumption; 'distributed' is same-DB only.
- Outbox ordering head-of-line per scope blocks later entries.
- No chaos/kill/restart tests in default suite at HEAD.
- scheduleRetry treats unknown errors as retryable (bounded) - judgment call.

**Missing functionality:**

- unified retry/backoff for prompt queue and outbox
- fencing token + idempotency key per side-effect operation
- DLQ UI/API beyond schedules
- circuit breaker outside schedules
- worker liveness watchdog integration (admission only)
- multi-process claim protocol for other DB backends
- queue age/latency metrics

**Duplication risks:**

- Two retry implementations (scheduleRetry vs offlineOutbox backoff).
- Two claim mechanisms (DurablePromptScheduler.#claimNext vs promptQueueOperations send-now/send-really).
- Retry state in schedule_events while prompt attempts live in prompt_runs.attempts; multiple stop/abort paths.

**Bottlenecks:**

- Single SQLite writer.
- Claim scan includes json_each(dependencies_json) + correlated subqueries per tick (5 s default poll, scheduler.js:30).
- Heartbeat writes every <=5 s; resource sampling invokes OS commands.

**Remediation recommendation:**

- Apply scheduleRetry pure policy to prompt queue + outbox via one shared store.
- Add fencing token + idempotency keys on side effects.
- Crash/restart and duplicate-side-effect tests.
- Dead-letter/recovery UI.
- Document a concurrency model.

**Acceptance criteria:**

- A failed prompt run is retried with bounded exponential backoff, budget, breaker, Retry-After, dead-letter + manual recovery; auth/approval/validation never auto-retried.
- A reclaimed-lease worker's late state writes cannot overwrite the new owner and external effects are deduped by an operation idempotency key.
- Kill-and-restart test: exactly one finalization and no duplicate prompt for the same commandId.
- Queue age / retry count metrics exposed.

**Required validation:**

- scheduler-v3 + recovery-concurrency 10/10; retry policy 6 + backoff 15; new crash/fence tests; full L4 at final SHA

---

### 35 · Performance & Resource Efficiency

| Field | Value |
|---|---|
| ID / name | **35 — Performance & Resource Efficiency** |
| Cluster | B — Governance foundations |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P2** |
| Wave | 3 — *audit proposal:* W3 (recommended, proposed) |
| Milestone | M3 - Measured performance baseline (recommended, proposed) |
| Module / repo | packages/shall-execute/src/resources.js, apps/local-runtime/test/v7-perf-targets.test.js, scripts/a11y-perf-audit.mjs, packages/shall-benchmarks, scripts/local/pipeline.mjs, scripts/local/worktree-hygiene.mjs, scripts/local/operational-observation.mjs |
| Owner area | Performance / resource efficiency — Performance/resource efficiency area (scheduler resource controller + local pipeline). No CODEOWNERS. |
| Dependencies | os.freemem/os.cpus, vm_stat/ps; performance.now; Playwright + Chromium for opt-in perf test; Go toolchain for model benchmark checks; du/git for worktree hygiene; D-03 collector |
| Complexity | **M** |
| Effort estimate range | 4-8 engineer-days |
| External blockers | No dedicated load-test machine; opt-in Chromium must be available; Windows/mobile not available.; Dependency approval required for k6/autocannon (local OSS). |
| Audit source | `docs/implementation/capability-gap-2026-12-25/B-governance-foundations.md` § “8. Capability 35 — Performance & Resource Efficiency” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Keep the local app responsive and resource-bounded; avoid disk/RAM exhaustion and regressions; give release decisions real numbers. Engineering: reproducible measured baselines, benchmark/perf scripts, budgets, resource sampling/adaptive concurrency, worktree/L4 duration metrics.

**State rationale (audit, 4 — Partially implemented):** Three opt-in latency targets measured on 2026-12-22; resource-aware scheduler and hygiene timings exist; but no load/endurance suite, no current-HEAD baseline, no regression gate; model benchmarks are not system performance.

**Primary source files:**

- `packages/shall-execute/src/resources.js:87-222,452-709 (sampleResources/recommendConcurrency)`
- `packages/shall-execute/src/scheduler.js:284,519-543 (resource gate per claim)`
- `apps/local-runtime/test/v7-perf-targets.test.js:4-10,60,101,194 (opt-in)`
- `scripts/a11y-perf-audit.mjs:1-60`
- `packages/shall-benchmarks/src/runner.js; packages/shall-benchmarks/src/fixtures.js`
- `scripts/local/pipeline.mjs:44-48 (L4 budget env)`
- `scripts/local/worktree-hygiene.mjs`
- `scripts/local/operational-observation.mjs`
- `reports/evidence/v7-perf-targets-2026-12-22.json`
- `reports/evidence/worktree-hygiene-2026-12-25.json`

**Test / evidence summary — measured-audit-executed:** Audit B reported these executed groups for this capability: 28 test executions, 28 pass (shared suites appear in more than one capability and are NOT additive). Audit B cluster aggregate: 347 tests / 347 pass / 0 fail / 0 skipped, 31 files, 17,224.5 ms.

- Counts copied from audit: tests **28**, pass **28**, fail **0**, skipped **0** (shared suites; not additive across capabilities).
- Label: MEASURED — Audit B executed 347 tests at its worktree HEAD c6b88732 using a temporary /tmp ESM resolve hook; NOT re-run by this register
- Audit-listed groups / notes:
  - Pure cores used by performance (executionPolicy 18/18, scheduler 10/10) were run as part of the 347 aggregate.
- Not run / static caveat:
  - resources.test.js / resource-profile.test.js declared but not executed here (no numbers claimed)
  - v7-perf-targets opt-in skipped by default; not run here
  - a11y-perf-audit requires PLAYWRIGHT_CORE_PATH/AXE_CORE_PATH; not run

**Runtime / installed evidence:**

- Perf artifact above is from an earlier SHA and single machine/run; its limits explicitly say scheduler not started (no model/provider), no large history, no CPU/battery/load measurements.
- No fresh perf run at HEAD.
- D-03 disk 95.64% attention signal at 1e87ea34.

**Security notes:**

- Disk exhaustion (95.64% observed) can break SQLite writes; there is a disk-full retry path.
- Perf measurements use temp fixtures only.
- shall-benchmarks spawns npm/go/python child processes with process.env - supply-chain/perf consideration.
- No secrets in perf artifacts.

**Known critical defects:**

- No k6/autocannon/load harness.
- No continuous latency metric; no large-queue/long-history test; no CPU/battery or peak Chromium memory numbers.
- Perf evidence predates HEAD and is opt-in.
- shall-benchmarks measures model coding score, NOT product throughput.
- No per-route API p95; no regression gate in L4.
- a11y-perf-audit depends on external Playwright/axe paths.

**Missing functionality:**

- committed reproducible perf suite (load/endurance/soak + p50/p95/p99 at API/queue/DB level)
- baseline per SHA stored with CI gating/thresholds
- large dataset generator (10k+ prompts)
- resource metrics export, memory-leak checks, disk-growth budget, browser memory/CPU

**Duplication risks:**

- Three separate measurement sources (v7-perf-targets, a11y-perf-audit, shall-benchmarks) with different conditions and no shared baseline schema.
- D-03 repeats CPU/RSS/disk sampling with different semantics than scheduler resources.js.

**Bottlenecks:**

- No load harness -> unknown behaviour under concurrency; SQLite claim SQL; single writer; D-03 only checks; du-worktrees expensive (46.6 s per call); disk 95.64%.

**Remediation recommendation:**

- Commit a baseline run at HEAD with hardware/conditions.
- Add a load harness (k6 or autocannon) for queue/API.
- Add regression thresholds to pipeline.
- Extend D-03 to measure worktree bytes and load.
- Profile scheduler claim/heartbeat.
- Keep model benchmarks separate and labelled.

**Acceptance criteria:**

- A rerunnable benchmark at current SHA for the three E3 targets (cached/mock model, not opt-in only).
- At least one load test: N queued prompts / concurrency 2 with p95 claim->start, error rate, RSS, CPU; thresholds in the pipeline.
- Regression gate fails L4 on an owner-set % regression.
- D-03 tracks worktree bytes and throughput under load.
- Model-benchmark results separated from system performance.

**Required validation:**

- Run perf targets + new load harness on temp DB, capture hardware/commit/date; run resources tests; run L4 with new budget/thresholds; rerun D-03 baseline

---

### 36 · Vanthor Branding & Design System

| Field | Value |
|---|---|
| ID / name | **36 — Vanthor Branding & Design System** |
| Cluster | D — Experience & brand |
| State | **3 — Implemented but not fully integrated** (audit label: implemented but not fully integrated) |
| Priority | **P0** |
| Wave | 0 — *audit proposal:* W-D0 |
| Milestone | Not separately named by Audit D; the wave proposal stands as the milestone. |
| Module / repo | monorepo — brand/vanthor authoritative assets; scripts/branding generator+guard; @shall/local-runtime identity/CSS; @shall/shall-product design-token core; packaging icon wiring |
| Owner area | Brand & Design System — Brand & Design System (Lead integrator) |
| Dependencies | brand/vanthor generator inputs/SVG masters; vanthorIdentity.js used by app manifest, HTML title, host packaging; v3-style.css theme variables; designSystemTokens + designTokenCss generated bridge; packaging scripts and app icon assets; brand guard scans tracked text via git, allowlist metadata |
| Complexity | **M** |
| Effort estimate range | 0.5–2 engineer-days (estimate) |
| External blockers | Human/screen-reader accessibility acceptance and Windows/Linux native host checks unavailable; commercial signing/notarization deferred (D-05); Code closure has no external blocker |
| Audit source | `docs/implementation/capability-gap-2026-12-25/D-experience-brand.md` § “36 — Vanthor Branding & Design System” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Apply the founder-approved VANTHOR identity everywhere (Collective symbol, custom wordmark, Obsidian/Warm Ivory/Graphite/Platinum palette, cross-platform icons), keep light/dark WCAG-accessible, and guard against the retired identity — no redesign. Engineering: owner-approved manifest, generated assets, design tokens and a blocking legacy-brand guard.

**State rationale (audit, 3 — Implemented but not fully integrated):** Identity/assets exist (129 files, ownerApproved manifest), UI/shell/runtime use them, 112 scoped brand tests pass, running app screenshot shows approved lockup. But the blocking brand guard exits 1 with 19 unallowed findings in 3 files; the live design-token conformance lane cannot pass (branch hardcode + pre-Vanthor DESIGN_TOKENS); three palette sources disagree (design-tokens.json, designSystemTokens.js, CSS override).

**Primary source files:**

- `brand/vanthor/ 129 files — manifest.json 63.5 KB (ownerApproved:true, assetVersion VANTHOR-1, palette obsidian #141614 / warmIvory #F4F3EF / graphite #292B32 / platinum #DADCE5), design-tokens.json (2,199 B), brand-guidelines.md (16.5 KB), README.md (24.4 KB), app-icons/{macos,ios,android,linux,windows,windows-store,pwa,svg}, favicon, social, splash, tray`
- `scripts/branding/generate-brand-assets.mjs (976), check-legacy-branding.mjs (811; allowlist 475 entries)`
- `apps/local-runtime/src/brand.js (65), branding.js (49), vanthorIdentity.js (254)`
- `apps/local-runtime/src/v3-style.css (2,512 lines; old generated bridge L116/L177 + Vanthor override L310-344; light --shall-color-bg #F4F3EF, --shall-color-surface #DADCE5 L313-314)`
- `packages/shall-product/src/designSystemTokens.js (880; old palette L149 bg #f5f1e9, L150 surface #fffdf8, old accent #963d1e)`
- `packages/shall-product/src/designTokenCss.js (901)`
- `tests: vanthor-brand-assets, vanthor-ui-brand, vanthor-brand-guard, branding, v10-p101-design-token-conformance, v10-p101-token-integration, v10-p101-token-integration-independent-audit, v65-icon-integration, vanthor-visual-a11y-acceptance, vanthor-rebrand-security-independent-audit, v10-w761-status-chip-contrast, vanthor-packaging-identity, vanthor-docs-identity, vanthor-runtime-identity`

**Test / evidence summary — measured-audit-executed-plus-gates:** 113 tests / 110 pass / 3 skip / 0 fail across 14 files at HEAD (skips are opt-in live). Forced live design-token conformance fails (branch gate then background mismatch). CLI brand guard exit 1.

- Counts copied from audit: tests **113**, pass **110**, fail **0**, skipped **3**.
- Label: MEASURED — Audit D executed scoped node:test/node suites + fresh temp-runtime Chromium lanes at its worktree HEAD c6b88732; also cluster gates (brand guard EXIT 1, Help gate EXIT 1 at c6b88732); NOT re-run by this register
- Not run / static caveat:
  - No full L4 at audit HEAD; last green L4 was 6287effa, 20 commits before audit HEAD (6184 tests / 6014 pass / 0 fail / 170 skip / 707,677 ms).
  - No installed-app evidence at audit HEAD (installed Dev is older).
  - No human / screen-reader / physical mobile or Windows validation performed.

**Runtime / installed evidence:**

- reports/evidence/vanthor-live-deployment-2026-12-25/: running-vanthor-dev-code-4d19bb5f.png (Collective + VANTHOR lockup, dark palette, unified sidebar), about-vanthor-dev-commit.png (0.1.0 (301), commit 4d19bb5f, Product Vanthor), dock-icon-vanthor.png; running-light-1a6c8272.png earlier; Dev bundle com.shall.controlcenter.dev, 127.0.0.1:3996
- No installed-app screenshot at HEAD
- Prior live: vanthor-visual-a11y-acceptance report PASS 12/12 tests, 92/92 live checks, 20 surface states, 27 screenshots at Wave 2 (older SHA)
- Browser lane had light-contrast failures F1 (4 targets) at 676ea6d4; W761 fix in HEAD; not rerun

**Security notes:**

- Brand guard scans only tracked text, skips binary/symlink/large/non-regular entries, validates exact-path allowlist metadata, fails closed (exit 2) on invalid/expired allowlist; blocking L0 step (scripts/local/pipeline.mjs:966-1005)
- Assets are original local geometry, no third-party licences or network
- Token contrast is accessibility-critical; status colours are independent and never used for brand artwork
- Palette override adds 38 palette hex literals inside theme blocks (pinned in static audit)

**Known critical defects:**

- Brand guard exit 1: 19 unallowed in 3 files — apps/local-runtime/test/v10-w761-owner-only-load-gating.test.js:195 (1), docs/implementation/DISK_PRESSURE_AUDIT_2026-12-25.md (5), reports/evidence/disk-pressure-audit-2026-12-25.json (13); 3,951 allowlisted of 3,970
- Live conformance v10-p101-design-token-conformance.test.js:738 asserts branch equals swarm/v10-p101-token-css-integration (fails on any integrated branch); temp bypass fails realBodyBackground because DESIGN_TOKENS.colors.light.bg #f5f1e9 vs runtime #F4F3EF; whole COLOR_PALETTES core is pre-Vanthor
- brand/vanthor/design-tokens.json light surface #F4F3EF + surfaceAlt #DADCE5 vs runtime --shall-color-surface #DADCE5 (dark likewise) -> semantic role drift
- Light chip contrast regression was real (4.22 / 4.01 etc.); W761-F1 CSS ink fix in HEAD + unit contrast tests pass; 4 affected Chromium targets not rerun
- W761-F7 old palette assertions stale

**Missing functionality:**

- rebased single token source (Vanthor only) and revalidated live WCAG conformance
- green blocking brand guard at HEAD
- fresh installed-app light/dark verification at HEAD
- Windows/Linux native icon verification (packaging tests pass, OS not exercised)
- human/screen-reader a11y acceptance
- No redesign is desired — do not add a new visual identity

**Duplication risks:**

- Three palettes: brand/vanthor/design-tokens.json, designSystemTokens.js frozen COLOR_PALETTES (+ generated designTokenCss bridge), CSS Vanthor override block
- two contrast systems (designStudio token contrast math + designSystemTokens audit)
- raw hex values counted in tests (181/168/13/166) make any CSS edit a pin update

**Bottlenecks:**

- single 2,512-line CSS file with embedded 9,123-char generated bridge + later override
- static baseline counts couple unrelated edits
- only live WCAG lane is 100% opt-in and cannot pass on main
- guard gate red blocks every L0 run

**Remediation recommendation:**

- W-D0: make brand guard exit 0 — replace the 19 legacy literals in the 3 files, else add reviewed exact-path allowlist entries with schema metadata (do not weaken the guard)
- Remove branch assertion from live conformance (record real SHA/branch in evidence); rebase COLOR_PALETTES (and generated bridge) to Vanthor palette or make audit read brand/vanthor/design-tokens.json; align surface/surfaceAlt; re-baseline static counts only with same measured contract
- Rerun live conformance + 4 contrast targets at HEAD light/dark; capture fresh installed screenshots
- Single source of tokens; mark legacy bridge clearly deprecated

**Acceptance criteria:**

- node scripts/branding/check-legacy-branding.mjs --json exits 0 at HEAD
- live design-token conformance passes light and dark at the integrated branch and records real branch/SHA
- DESIGN_TOKENS, design-tokens.json and CSS agree (no pre-Vanthor values)
- the 4 light-contrast Chromium targets pass; brand tests green; guard not weakened; no redesign

**Required validation:**

- brand guard exit 0
- forced live conformance (SHALL_V10_P101_DESIGN_TOKEN_CONFORMANCE=1) at HEAD
- the 4 contrast-failing targets
- vanthor-brand-assets --check determinism
- packaging identity
- secret scan
- L4
- fresh installed screenshot

> **Post-audit HEAD note:** Audit D state is at c6b88732. At f35ef036 the legacy-brand guard exits 1 with 36 unallowed findings in 7 files — all in the NEW capability-gap audit docs (original 3 files / 19 findings are now allowlisted BG-476..478). State unchanged pending re-verify.

---

### 37 · Documentation & Interactive Help

| Field | Value |
|---|---|
| ID / name | **37 — Documentation & Interactive Help** |
| Cluster | D — Experience & brand |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P0** |
| Wave | 0 — *audit proposal:* W-D0 pins/inventory -> W-D1 in-app review UI + screenshots; human review can start immediately — later: 1 |
| Wave note | W-D0 pins/inventory -> W-D1 in-app review UI + screenshots; human review can start immediately. |
| Milestone | Not separately named by Audit D; the wave proposal stands as the milestone. |
| Module / repo | monorepo — NO packages/shall-help at this HEAD; Help lives in @shall/shall-product (helpBundle, helpCenter, helpQuality, helpStaticRenderer, helpUiController, contextualHelp), @shall/local-runtime (helpRuntime, helpPackagedProvenance), scripts/, docs/help/ |
| Owner area | Documentation & Help — Documentation & Help |
| Dependencies | Help source JSON -> validated bundle / static export / packaged payload; helpQuality + helpCenter; helpUiController + v3-client contextual embed; central auth gate; helpBundle.helpSourceHash; review store + reviewer attestation CLI; helpPackagedProvenance; Windows/macOS packaging; 262-query benchmark; inventory screens/actions |
| Complexity | **L** — Audit D: L for current closure (review UI medium; gate/pin fixes small). |
| Effort estimate range | 1–3 engineer-days for pins/inventory/gate repair + 2–5 engineer-days for in-app review UI (estimate); human review time external, not estimated |
| External blockers | Genuine human review by named reviewers (18 critical articles) — D-02; Human/screen-reader accessibility acceptance; No agent may set reviewed:true |
| Audit source | `docs/implementation/capability-gap-2026-12-25/D-experience-brand.md` § “37 — Documentation & Interactive Help” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Owner-facing in-app Help Centre: 30 bilingual EN/AR articles (18 safety-critical), search, contextual hooks, static export, packaged payload and the technical/editorial review workflow that turns reviewed:false into real human sign-off. Engineering: validated bundle, quality gate, review state machine with hash binding and human-attestation guard.

**State rationale (audit, 4 — Partially implemented):** Content and interactive help exist and are well tested (206 pass; 30/30 localized; structural gate passes: screens 27/27, actions 80/80, missingTranslations 0, static export PASS). But release gate is RED by design with 0/18 human review decisions; no in-app review UI/API (CLI/review store only); no per-article screenshot assets; 5 Help tests fail on stale pins at HEAD; 14 opt-in live; prior browser help lane failures F8/F13 unresolved.

**Primary source files:**

- `docs/help/shall-help.v1.json 624,421 B; schema shall.help.source.v1; version 1.4.6; reviewed:false; sourceStatus baseline-authored-unreviewed; sha256 0258c2a9...; semantic hash d6a55877...; 30 articles / 18 criticalSafety / 160 EN + 160 AR sections / 60 examples / 101 interactiveEntries / 72 errorCodes / 20 flags / 262 benchmark queries`
- `docs/help/review/help-review-prep.v1.json, help-review-state.v1.json (30 pending, 0 events)`
- `packages/shall-product/src/helpBundle.js (1,450), helpCenter.js (1,415), helpQuality.js (2,357), helpStaticRenderer.js (1,844), helpUiController.js (1,444), contextualHelp.js`
- `apps/local-runtime/src/helpRuntime.js (924; 9 GET routes L804-915), helpPackagedProvenance.js (226)`
- `scripts/build-help-bundle.mjs (807), check-help-coverage.mjs (688), help-review.mjs (803)`
- `reports/help-review-prep-2026-12-25.{md,json}`

**Test / evidence summary — measured-audit-executed-plus-gates:** 225 tests / 206 pass / 5 fail / 14 skip (opt-in) across 32 *help*.test.js files at HEAD. 5 failures are stale v3-client pins only. Gate exit 1. Outside this set v10-qa01-* adds 2 stale-pin failures (25 tests: 23 pass/2 fail).

- Counts copied from audit: tests **225**, pass **206**, fail **5**, skipped **14**.
- Label: MEASURED — Audit D executed scoped node:test/node suites + fresh temp-runtime Chromium lanes at its worktree HEAD c6b88732; also cluster gates (brand guard EXIT 1, Help gate EXIT 1 at c6b88732); NOT re-run by this register
- Not run / static caveat:
  - No full L4 at audit HEAD; last green L4 was 6287effa, 20 commits before audit HEAD (6184 tests / 6014 pass / 0 fail / 170 skip / 707,677 ms).
  - No installed-app evidence at audit HEAD (installed Dev is older).
  - No human / screen-reader / physical mobile or Windows validation performed.

**Runtime / installed evidence:**

- reports/help-review-prep-2026-12-25.md: D-02 technical/editorial pre-review of 18 critical articles + review store + CLI; 0/18 approved; gate unchanged RED; source v1.4.6 unchanged
- 75 Help-named entries under reports/screenshots/ are test evidence, not article-embedded screenshots
- reports/evidence/help-review-prep-2026-12-25.json
- earlier live Help: v10-h04-helpcenter-a11y 1 pass, v10-help-ui-wire 1 pass, v10-help-ui-scope-independent-live-audit fail (F13); no full live Help pass at HEAD

**Security notes:**

- Help routes owner-gated: signed-out 401, invalid 401, non-owner 403, owner 200; non-GET 405 + Allow GET; malformed/missing source structured 503; path never from request; no network; no external URLs in help source; no-store
- Review CLI: --human-attestation + named non-placeholder reviewer is a process guard, NOT authentication; decisions content-hash bound and stale after source change; never mutates source and cannot make gate green
- No secrets/credentials; 101 contextual answers embedded client-side stay in sync (tested)

**Known critical defects:**

- Help release gate RED: reviewed:false, 18 critical pending / 0 independent, benchmark unreviewed; structural blockers 0
- No in-app review UI/API: helpRuntime GET-only; no review workflow in v3-client; review only as repo CLI/store
- 5 Help tests fail on stale v3-client pins (+2 QA01) -> red at HEAD
- Browser lane help: F13 timeouts (F1-opened home article; blank-scope #help-id=%20%20) and F8 stale inventory (source version 1.4.6 vs expected 1.2.0, 1,045 vs 1,039 controls, contextual pending claim) unresolved
- No per-article screenshot/alt assets — screens is inventory screen-ID list, not screenshots; source has no image field
- VIEW_META 49 views; Help audit F-006 records 24 views with no inventory row

**Missing functionality:**

- in-app human review UI + review API (owner-only, separate store)
- review state visibility in Help Center
- per-article screenshots/alt for 18 critical articles
- screenshot-based review verification
- human sign-off
- fresh H08 inventory/hook counts after new UI (S-02 view, W761 gating)
- resolve F13
- packages/shall-help was named in the assignment but does not exist at this HEAD

**Duplication risks:**

- Help content in docs/help JSON + 101 embedded HELP_CONTEXTUAL entries in v3-client (sync-tested)
- generated bundle/static export not tracked
- multiple audit tests duplicate same counts/digests (SW-527, H08, v7-help-pwr-v144, v10-help-pwr-v145) — 5 failures are copies of the same stale pin
- Help hooks and H08 inventory repeat V3 control ids

**Bottlenecks:**

- 624 KB monolithic JSON
- several Help suites take 10-33 s each (benchmark/review tests); full 32-file run took minutes
- gate uses wall-clock asOf (non-deterministic without --now)
- 14 opt-in live lanes out of default L4
- human review is serial per article and gates release
- pin churn on every v3-client.js edit

**Remediation recommendation:**

- W-D0: refresh 5 Help pins to 7e6430b4... / 2,973,482 and changed Help digests; rerun Help suites; refresh H08 inventory counts and stale anchor checks
- Add owner-only in-app review page backed by a review API around existing store (per-article approve/reject/request-changes/comments/progress, hash-bound, human-attestation equivalent) OR record decision that review is CLI-only; do not make agents pass human attestation
- Add per-article screenshot + alt text for 18 critical articles from a Vanthor-branded current build
- Schedule named human reviewers for 18 articles; after decisions update source flags honestly and rerun gate
- Resolve F13 blank-scope

**Acceptance criteria:**

- all Help tests green at HEAD; gate RED only because of genuine human review with structural blockers 0
- reviewed:false until a named human approves; review store state visible (CLI or UI)
- 18/18 critical reviewed by named humans and verified flags updated; 30/30 locale parity; missingTranslations 0
- article screenshots exist for all 18 with alt text; no external URLs

**Required validation:**

- node --test the 32 Help files; check-help-coverage.mjs strict + --structural-only; help-review progress --json
- node --test review CLI; help runtime owner-gate tests; v10-h04 a11y live; secret scan; L4; packaging help payload checks

> **Post-audit HEAD note:** Audit D state is at c6b88732. At f35ef036 the 5 Help stale-pin tests now statically reference the current v3-client hash; the Help release gate was re-checked read-only by this register and is STILL RED (criticalUnreviewed=18, independent review 0/18, structural blockers=0). State unchanged pending re-run.

---

### 38 · Local CI & Engineering Productivity

| Field | Value |
|---|---|
| ID / name | **38 — Local CI & Engineering Productivity** |
| Cluster | C — Compute, Git & platform |
| State | **4 — Partially implemented** (audit label: partially implemented) |
| Priority | **P2** |
| Wave | 3 — *audit proposal:* Phase Zero Wave 3 — local CI metrics/caching + worktree hygiene (V7.x follow-up) |
| Milestone | Phase Zero Wave 3 — local CI metrics/caching + worktree hygiene (V7.x follow-up) |
| Module / repo | scripts/local/pipeline.mjs; scripts/local/README.md; scripts/local/l4-container.sh; scripts/local/l4.Dockerfile; scripts/local/security-scan.mjs; scripts/local/operational-observation.mjs; scripts/local/worktree-inventory.mjs; scripts/local/worktree-hygiene.mjs; scripts/ci/run-budgeted-tests.mjs; scripts/ci/verify-workflow-triggers.mjs; scripts/ci/classify-changes.mjs; scripts/ci/admission-lease.mjs; scripts/ci/capacity-gate.mjs; scripts/ci/ci-metrics.mjs; scripts/ci/pr-train.mjs; scripts/ci/stale-run-audit.mjs; .github/ci-budget.json; .github/workflows/ci.yml |
| Owner area | Engineering productivity / local CI — No named individual DRI at HEAD. Owner area: Engineering productivity / local CI (workstreams w657/w658/w748 plus CI metrics). |
| Dependencies | Node >=22.5, git, npm; Docker/Podman only for L4 execute; Chromium + playwright-core for browser E2E; .github/ci-budget.json, scripts/ci/run-budgeted-tests.mjs, scripts/secret-scan.mjs, scripts/privacy-scan.mjs, scripts/branding/check-legacy-branding.mjs; local git worktrees and temp directories; /tmp cache for worktree inventory; GitHub API + GITHUB_TOKEN for scripts/ci/ci-metrics.mjs / pr-train / stale-run-audit (dormant; not used locally); Docker daemon/container image for L4 execute; no network inside (--network none) |
| Complexity | **M** |
| Effort estimate range | 5–10 person-days |
| External blockers | No external blocker for local report/caching/hygiene tests.; Docker/Podman daemon + container image needed for real L4 execute; GitHub API/token needed for ci-metrics/pr-train (not used local-first).; Owner permission required to resume any hosted workflow/final qualification; GitHub Actions remains manual-only.; Windows/mobile verification unavailable on this host. |
| Audit source | `docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md` § “38 — Local CI & Engineering Productivity” (audit HEAD `c6b88732`) |

**Purpose (condensed business + engineering):** Reproducible local L0–L4 pipeline (lint/security/migrations/build/tests/browser), test budgets, admission/merge trains, timing metrics and worktree/disk hygiene; GitHub Actions manual-only. Engineering: budgeted test runner, change classification, admission lease/capacity gate, metrics persistence and cleanup.

**State rationale (audit, 4 — Partially implemented):** A real local pipeline exists (scripts/local/pipeline.mjs with L0-L4, explicit selections, isolation, exit codes 0/1/2/3, budget wrapper, L4 container plan/execute, security scan) with 144 direct tests, plus real L4 PASSED evidence at 6287effa (6184 tests, 6014 pass, 0 fail, 170 skip over 707677 ms), worktree hygiene/inventory (741→242 worktrees, ~76 GiB reclaimed) and operational observation. Missing: caching, local p50/p95 timings (only GitHub queue latency baseline), structured test-failure/flake reporting, local merge train (pr-train is GitHub-dependent/dormant), scheduled hygiene; 170 skips and heavy L4 remain.

**Primary source files:**

- `scripts/local/pipeline.mjs: 1-56,58-134,387-475 — PIPELINE_SCHEMA, LEVELS L0..L4, exit codes, safety defaults, budgets L4 900..7200; report fields durationMs; usage/level list; no caching`
- `scripts/local/pipeline.mjs: 705-710,709-760,1395+ — testArgv node --test --test-concurrency/timeout; createIsolation temp HOME/TMPDIR/XDG/SHALL_DATA_DIR/KEYCHAIN_VAULT_TEST=0; L4_CHECKOUT_BRANCH l4-candidate`
- `scripts/local/README.md: 1-40,60-125,120-190 — L0-L4 commands, exit codes, L1/L2 selection, L3 steps, L4 plan/default budget, report contract, isolation/no network`
- `scripts/local/l4-container.sh: 1-72 — container entry: validate CI_TEST_BUDGET_SECONDS, secret scan, budgeted full node --test, packaging smoke`
- `scripts/local/l4.Dockerfile: 1-22 — node:24-bookworm, node user, pinned Playwright cache HOME, workdir`
- `scripts/local/security-scan.mjs: 1-40,487-492 — blocking secret-scan; advisory privacy scan; offline deps; npm audit opt-in only; exit 0/1/2/3`
- `scripts/ci/run-budgeted-tests.mjs: 1-78 — wall budget wrapper shared by L3/L4 and CI; CI_TEST_BUDGET_SECONDS`
- `scripts/ci/verify-workflow-triggers.mjs: 1-558 — offline workflow_dispatch event matrix validator; used by L0 when present`
- `scripts/ci/ci-metrics.mjs: 1-60,134-309 — GitHub Actions GET-only metrics; p50/p95 R-7 percentile; queueLatencySeconds; wallRunnerMinutes; needs GITHUB_TOKEN; network`
- `scripts/ci/pr-train.mjs: 1-22 — local PR-train control; remote/GitHub checks; requires capacity-gate allow; state in git-dir; dormant local-first`
- `scripts/ci/capacity-gate.mjs: 234 — capacity gate used by pr-train/admission; busy/tight/unknown/stale => defer exit 2`
- `.github/ci-budget.json: 1-13 — maxTestWallSeconds 900; testConcurrency 2; testCommand node --test ...`
- `.github/workflows/ci.yml: 1-17 — workflow_dispatch only; local-first manual final-qualification mode`
- `scripts/local/worktree-hygiene.mjs: 2-24 — D-06; default plan; --apply --yes; non-forced remove only; no branch deletion`
- `scripts/local/operational-observation.mjs: 1-30 — read-only operational collector baseline (2026-12-25); loop observation only, 0 formal 14-day days (CP-358)`

**Test / evidence summary — static-declared-not-executed:** Audit C statically counted 144 directly relevant test() declarations in 7 file(s).

- STATIC test() declarations (not executed): **144** direct. The audit executed NO tests for this capability: a declaration is not a pass.
- Label: STATIC — Audit C counted 144 directly relevant test() declarations; Audit C executed NO tests (no node_modules, no install/network). NOT a coverage percentage; NOT re-run by this register
- Static files: apps/local-runtime/test/v10-local-pipeline.test.js: 19 test() declarations; apps/local-runtime/test/v10-ci-governance.test.js: 7 test() declarations; apps/local-runtime/test/v10-ci-metrics.test.js: 27 test() declarations; apps/local-runtime/test/v10-ci-train-admission.test.js: 32 test() declarations; apps/local-runtime/test/v10-ci-train-independent-audit.test.js: 22 test() declarations; apps/local-runtime/test/v10-ci-train-revalidation.test.js: 28 test() declarations; apps/local-runtime/test/v10-local-workflow-triggers.test.js: 9 test() declarations
- Not covered by any test (audit):
  - No behaviour tests for worktree-hygiene.mjs / worktree-inventory.mjs (only allowlist path mentions).
  - No caching implementation to test; no local percentile aggregation tests.
  - No structured per-test failure/flake parser tests.
  - No active after-local-first CI metrics measurement (48h after not measured).

**Runtime / installed evidence:**

- CP-358 (CURRENT_CHECKPOINT.md:5): local L4 PASSED verified at 6287effa — 6184 tests / 6014 pass / 0 fail / 170 skip / 707677ms; Development GO, commercial release NO-GO.
- L4_SKIPPED_TEST_CLASSIFICATION_2026-12-25.md:18 / reports/evidence/l4-skipped-test-classification-2026-12-25.json: earlier L4 at 1e87ea34 totals tests 6120, pass 5950, fail 0, skipped 170, duration_ms 454253.989208; env node:24-bookworm linux/arm64 Node v24.24.0, CI=1, docker run --network none, concurrency 2, budget 1800. 170/170 skips classified: 111 opt-in, 54 non-darwin, 5 missing tool/cache (0 unconditional).
- CI metrics baseline (docs/implementation/workstreams/v10-ci-metrics-baseline-after.md:290-310, window 2026-12-21T19:15Z→2026-12-23T19:15Z, pre local-first): 582 runs, 605 jobs, 333 runs failures, 52 cancelled, wallRunnerMinutes 4289.233, jobConcurrency max 20, runConcurrency 48; queueLatencySeconds p50 7 s, p95 957.6 s, max 4278 s. After-48h NOT MEASURED (local-first stop of hosted workload).
- Worktree hygiene evidence (reports/evidence/worktree-hygiene-2026-12-25.json): 741→242 registered, removed 500, 0 failures, 79,925,084 KiB reclaimed (~76.22 GiB), 25 batches, forceUsed false, branchDeletions 0, networkCalls 0; audit-time git worktree list --porcelain = 260 registered.
- reports/evidence/v10-worktree-inventory-2026-12-24.json: 669 registered; linked disk total 98,978,543 KiB; median 147,929 KiB; p95 223,002 KiB; wallMs 136,423.
- No cache: grep 'cache' in scripts/local/pipeline.mjs hits only XDG_CACHE_HOME isolation temp path and Dockerfile Playwright cache assertions; no task/test result cache exists.
- Per-command durationMs is recorded in JSON report (pipeline.mjs:387-475; README report contract), but no percentile aggregation across runs is written; p50/p95 exist only in GitHub ci-metrics.mjs.
- operational-observation baseline: reports/evidence/d03-operational-observation-baseline-2026-12-25.json (D-03 lane; loop only, 0 formal 14-day days); worktree/disk pressure flagged.

**Security notes:**

- Safety defaults are strong: L0-L4 isolation gives throwaway HOME/TMPDIR/XDG/SHALL_DATA_DIR; SHALL_KEYCHAIN_VAULT_TEST=0; credential env names removed; L2 refuses main checkout and needs linked non-main worktree; L4 network none, resource caps; L4 default is plan-only; exit 3 for skipped/missing never verified.
- L4 --execute needs explicit owner flag and all prerequisites; default plan does not run heavy suite (pipeline README). CI_TEST_BUDGET_SECONDS validated 60..7200.
- Escape hatches are explicit and auditable but can weaken assurance: --allow-glob for glob/full selection, --allow-dirty for SHA checks, deploy --skip-l4-check; they print warnings and leave report fields (workingTreeDirty etc.).
- ci-metrics/pr-train emit GitHub GETs with GITHUB_TOKEN/GH_TOKEN (Bearer, never printed); snapshot files local. They are network/credential paths and not run in local-first. GitHub workflows have workflow_dispatch only (manual).
- worktree-hygiene removes dirs (only git worktree remove non-forced) after safety probes; no rm -rf/force/branch delete. It only processes .worktrees/worker-<n>-* worktrees and protects active owner names (DEFAULT_PROTECTED_NAMES). Its standalone script has no dedicated tests, so regression risk is untested.
- worktree inventory README: output privacy — stable path-hash ids by default; --local-paths emits absolute paths, do not commit.

**Known critical defects:**

- No caching: pipeline.mjs has no test/task result cache (grep cache = isolation paths only); every run repeats all selected work. Caching is a named requirement and is absent.
- Local timings lack percentiles: per-run durationMs exists, but p50/p95 aggregation exists only for GitHub queue latency (ci-metrics.mjs) and the after-local-first 48h measurement is NOT MEASURED. Local history is not persisted by default beyond terminal output/optional JSON.
- Structured test failure/flake reporting is minimal: report.failures records stepId/message/exitCode only; no per-test failure parsing/TAP aggregation/flake history. L4 170 skipped tests classified but opt-in/browser gates are not part of default pipeline.
- No working local merge train: pr-train.mjs requires GitHub PR checks + green main ci push run + capacity gate; with workflows workflow_dispatch only and local-first stop, that state cannot be produced; it is dormant/discipline only (state in git-dir, never committed).
- Worktree hygiene/inventory scripts are not wired into pipeline/scheduler and have no dedicated behaviour tests (only allowlisted evidence paths in vanthor-tests-compat-policy.test.js:179-180); cleanup is manual and worktree count regrew 242→260.
- L4 is heavy: latest recorded 707,677 ms (≈11.8 min) for 6184 tests with 170 skip and needs a Docker container; 111 opt-in tests (94 browser) are skipped by default. Skipped/browser/platform coverage is invisible in a green run (exit 0 with 170 skip).
- Local-first transition intentionally stopped hosted Actions; pre-rollout metrics are baseline only; no after measurement. CI docs baseline uses pre-rollout data with 57% run failures.

**Missing functionality:**

- Result caching (test/step cache keyed by tree/inputs) — absent.
- Local p50/p95 timing aggregation + historical trend store; flake/retry analytics.
- Structured per-test failure report (JUnit/TAP parsing) and triage summary.
- Local merge train / queue that works without GitHub; capacity/admission offline equivalents.
- Scheduled worktree hygiene + disk quota; tests for hygiene/inventory.
- Local schedule for opt-in gates (111) and platform/macOS lane; after-change metrics.

**Duplication risks:**

- L3 and L4 both reuse run-budgeted-tests.mjs; security-scan wrapper repeats secret-scan/privacy-scan; verify-workflow-triggers vs v10-local-workflow-triggers tests cover same policy — small duplication is intentional but drift risk exists.
- scripts/ci/ci-metrics.mjs GitHub queue latency definitions vs local pipeline timings; two timing systems with no shared schema.
- operational-observation.mjs may overlap diagnostics/readiness routes; worktree-inventory vs worktree-hygiene vs git worktree list each re-enumerate worktree state; pr-train vs integrationQueue ownership/admission concepts.

**Bottlenecks:**

- Latest L4 707,677 ms / 6184 tests; container-only; --l4 --execute heavy; re-running full L4 required before each guarded deploy.
- No cache → every targeted or full run repeats work.
- 170 skip with 111 opt-in means default green runs omit many security/behavior paths; verifying those needs explicit env and time.
- 260 worktrees registered at audit; disk pressure (baseline ~98% volume use per MATURITY_BASELINE; 76 GiB reclaimed once); manual hygiene.
- GitHub metrics/train path needs network/token and cannot operate in local-first.

**Remediation recommendation:**

- {'step': 'Persist local pipeline reports (JSON per run) and aggregate per-command durations into p50/p95 + failure summary; parse node --test output for per-test failures. Add a small read-only report script + tests.', 'priority': 'P2', 'effort': 'S-M (2-3 pd)'}
- {'step': 'Add opt-in local result cache keyed by tree SHA + command + env; include hits/misses in report; never treat a cache hit as a fresh verified pass without label.', 'priority': 'P2', 'effort': 'M (3-5 pd)'}
- {'step': 'Schedule/check worktree hygiene via operational observation with threshold alerts; add node:test coverage for worktree-hygiene/inventory; expose count/disk in readiness.', 'priority': 'P1', 'effort': 'S-M (2-4 pd)'}
- {'step': 'Make a local merge train feasible (drop GitHub dependency or mark pr-train dormant/unavailable; add offline queue/admission) and measure after-local-first baseline from new runs.', 'priority': 'P2', 'effort': 'M (3-5 pd)'}
- {'step': 'Add a lighter changed-files lane and rotating opt-in gate schedule; report skip coverage explicitly in every green output. Keep manual-only GitHub.', 'priority': 'P2', 'effort': 'S-M (1-3 pd)'}

**Acceptance criteria:**

- A local run writes a persisted report with per-command/per-test durations, failure names and p50/p95 across recent runs (no invented numbers; unknown labelled).
- Optional cache reports hit/miss and never promotes skipped/cached data to verified.
- Worktree hygiene/inventory have tests and a scheduled or thresholded check; worktree count/disk appear in operational evidence.
- A local-only merge-train/admission flow exists or pr-train is explicitly marked dormant/unavailable; no remote requirement in the local path.
- Default L0-L4 output continues to distinguish passed vs not-verified (exit 3) and preserves no-network/keychain isolation.

**Required validation:**

- node --test apps/local-runtime/test/v10-local-pipeline.test.js apps/local-runtime/test/v10-ci-governance.test.js apps/local-runtime/test/v10-ci-metrics.test.js apps/local-runtime/test/v10-ci-train-admission.test.js apps/local-runtime/test/v10-ci-train-independent-audit.test.js apps/local-runtime/test/v10-ci-train-revalidation.test.js apps/local-runtime/test/v10-local-workflow-triggers.test.js
- Run npm run local:l0 and a targeted npm run local:l1 -- --test-files ... at HEAD after edits; record output. Do not rerun full L4 in this audit.
- Add + run new tests for report aggregation, cache labels, hygiene/inventory temp repos.

---

## Audit data-quality notes

Recorded so the counts are reproducible and audit conflicts are not hidden.

- **AQ-01 (material to aggregate counts)** — Audit E summary fields disagree with its own capabilities array: summary.capabilityCount=8 and summary.stateCounts={4:6,8:1,9:1}, while capabilities[] has 9 entries with states 4×7, 8×1, 9×1 (summary.statesById itself lists 9 ids). This register uses the per-capability entries: total 34 capabilities and state-4 count 24. Do not use Audit E summary.stateCounts for aggregation. *Source: E-ecosystem.json summary vs capabilities[]; E-ecosystem.md §1 at a glance vs capability sections*
- **AQ-02 (low)** — Audit E topGaps rank 2 records Capability 18 priority P1 while the same audit's capability entry for 18 has priority P0. This register preserves the per-capability priority P0 and flags the conflict. *Source: E-ecosystem.json topGaps[1].priority vs capabilities[3].priority*
- **AQ-03 (material to evidence reading)** — Audit C executed NO tests (no node_modules; install/network out of scope). Every test count in cluster C is a static test() declaration count, not a pass count; no coverage percentage is claimed. *Source: C method.testCounts; C §4 Method; C limits*
- **AQ-04 (material to evidence reading)** — Audits A, B and E executed focused suites at audit worktree HEAD c6b88732 through temporary /tmp resolver hooks because node_modules was absent; counts are node:test TAP totals and are not full L4, not coverage, and shared suites are listed against more than one capability (not additive). Audit B cluster aggregate: 347/347 pass, 31 files. *Source: A measurementCaveat; B measuredRuns; E methodology*
- **AQ-05 (material to state reading)** — All five audits wrote evidence at audit HEAD c6b88732, while this register is committed at branch HEAD f35ef036. 16 commits lie between (31 modified files, 10 added = the 10 audit files). 27 test files, scripts/branding/allowlist.json and two evidence artifacts changed after the audit snapshot; see postAuditHeadDelta. No state was promoted here. *Source: git diff --name-status c6b88732..f35ef036; register head*
- **AQ-06 (material to gate reading)** — Audit D recorded the legacy-brand guard exit 1 with 19 unallowed findings in 3 files at c6b88732. At f35ef036 the 3 files are allowlisted (BG-476..BG-478) but a read-only guard run by this register exits 1 with 36 unallowed findings across 7 files — all 7 are the new capability-gap audit docs (B/C/D/E .md/.json) containing the retired repository name. The gate is still RED; the cause changed. This register avoids that phrase so it adds no findings. *Source: postAuditHeadDelta.brandGuardRecheck; scripts/branding/allowlist.json diff*
- **AQ-07 (low)** — Audit D's 692-test local summary (667 pass / 7 fail / 18 skip / 88 files) includes two cross-cutting stale-pin QA01 test files (25 tests, 23 pass, 2 fail) outside the five capability groups; the per-capability totals in this register are from Audit D's own verification table and include only that capability group. *Source: D verification.defaultScopedRuns*
- **AQ-08 (low)** — State names differ only in capitalization across audits ('implemented but…' vs 'Implemented but…'). This register canonicalizes the 12 names once in stateTaxonomy and keeps each audit's verbatim label in state.auditLabel. *Source: A classificationStates; B stateDefinitions; C stateLegend; D stateScale; E stateScale*
- **AQ-09 (low)** — Audit A has no separate milestone field; Audits D also only give wave proposals. For those clusters the register sets milestone to a sentence saying so and keeps waveProposal verbatim; no milestone was invented. *Source: A schema; D schema*
- **AQ-10 (info)** — No CODEOWNERS exists at HEAD; every ownerArea is an audit-suggested area, not a named accountable DRI. Several cluster E owner areas are explicitly '(proposed)'. *Source: B limitations; B §7; E owner fields*
- **AQ-11 (info)** — Audit D installed-app evidence is from older Dev/Stable shas; Audit C evidence dates/commits differ (1e87ea34, 6287effa, ece4f6b6, 2026-12-24/25). Evidence at an earlier SHA is labelled as such in runtimeInstalledEvidence; it is not relabelled as HEAD verification. *Source: C limits; D runtimeEvidence*
- **AQ-12 (info)** — Some audit counts were not executable by the auditor: B (v63-diagnostics-api+v5-health-api 6/7, one CLI spawn failed for missing node_modules — environmental); B data-migration.test.js 13/16 with 3 failures from stale 0070/0071 expectations; A runtime groups needed a resolver shim. Pasted verbatim; not counted as passes here. *Source: B testCoverageMeasured.notCountedAsPass/observedStaleTest; A measurementCaveat*

---

## Post-audit HEAD delta (c6b88732 → f35ef036)

All five audits gathered evidence at `c6b887321a2b028ccdc5d95cddb178f881e04081`. This register is committed at `f35ef0364e4b505e9e0b76bc1b38502ef7ce8732`; `git diff --name-status` between them shows **16 commits, 31 modified files, 10 added, 0 deleted**.

- Modified: 27 test files under apps/local-runtime/test/, docs/implementation/workstreams/v10-current-pins-ux.md, reports/evidence/v10-r01-real-source-manifest-2026-12-23.json, reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json, scripts/branding/allowlist.json
- Added: 10 audit files = docs/implementation/capability-gap-2026-12-25/{A-orchestration,B-governance-foundations,C-compute-git-platform,D-experience-brand,E-ecosystem}.{md,json}
- **Ground rule:** Static git observations + two read-only gate re-checks at f35ef036 only. No capability test re-run by this register; no state promoted.
- **Verdict:** HEAD f35ef036 has moved past the audit snapshot and partially remediated the audit-D regression; it is not verified green. Preserve audit states, do not claim L4 green at f35ef036, and re-run before promoting.

### DELTA-01 — Stale v3-client pins refreshed in the post-audit commits (ff085453, 2b51c6ff, ca936ff1 and the current-pins workstream).

- **Static/read-only evidence:** Current apps/local-runtime/src/v3-client.js = sha256 7e6430b4f5cb7eda86e4155db3d7a1c9958e6a6f3ebdc26fa5afc705b19e051a / 2,973,482 bytes / 35,363 lines. Grep of the 6 formerly failing test files (v10-help-new-ui-triggers, v10-h08-help-ui-inventory-validation, v10-help-pwr-v145-independent, v7-help-pwr-v144, v10-qa01-faultlab-wiring-independent-audit, v10-qa01-permission-rehearsal-wiring-independent-audit) now shows assertions on 7e6430b4… / 2,973,482 / 35,363.
- **Impact on this register:** Audit D at c6b88732 recorded 7 failing tests on stale pins (5 Help + 2 QA01). The pin values now statically match HEAD; the tests were NOT re-run here, so the failures are likely resolved but unverified. Re-run before updating any state.

### DELTA-02 — Legacy-brand allowlist extended with BG-476, BG-477, BG-478 (+30 lines) covering the 3 files Audit D identified (19 unallowed findings at c6b88732).

- **Static/read-only evidence:** scripts/branding/allowlist.json diff c6b88732..f35ef036.
- **Impact on this register:** The 19 original unallowed findings are now allowlisted. The gate is still RED at f35ef036 for a new reason: 36 unallowed findings in 7 files, all NEW capability-gap audit docs. See DELTA-03.

### DELTA-03 — Read-only legacy-brand guard re-check at f35ef036 (this register; not a capability test).

- **Static/read-only evidence:** node scripts/branding/check-legacy-branding.mjs --json → exit 1; scan: filesListed 3715, filesScanned 2623, filesWithFindings 485, filesWithUnallowedFindings 7, findings 4006, allowlisted 3970, unallowed 36, allowlistEntries 478, allowlistErrors 0. The 7 files are docs/implementation/capability-gap-2026-12-25/{B-governance-foundations.md, B-governance-foundations.json, C-compute-git-platform.md, C-compute-git-platform.json, D-experience-brand.md, D-experience-brand.json, E-ecosystem.md}; match is the retired three-word repository name.
- **Impact on this register:** Gate still RED; cause = audit docs added after allowlist update. This register avoids the retired phrase and adds no findings. Closing DELTA-03 (allowlist entries for the 7 docs or rewording) is a P0 quick win.

### DELTA-04 — Read-only Help coverage gate re-check at f35ef036 (this register).

- **Static/read-only evidence:** node scripts/check-help-coverage.mjs → exit 1: failures 38, warnings 20, coverageOk false, reviewReady false, criticalUnreviewed 18, structural blockers 0, independent review 0/18, benchmark reviewed:false, designed 30 articles/18 critical, 27/27 screens, 80/80 actions, missingTranslations 0, static export PASS.
- **Impact on this register:** Matches Audit D. Human review remains the true blocker (EXT-01); no state change.

### DELTA-05 — R01 real-source manifest and Help H08 inventory evidence refreshed; docs/implementation/workstreams/v10-current-pins-ux.md updated.

- **Static/read-only evidence:** 29 other modified files are test files/pins; reports/evidence/v10-r01-real-source-manifest-2026-12-23.json and reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json modified.
- **Impact on this register:** Evidence artifacts newer than the audit snapshot; state unchanged pending re-run.

### DELTA-06 — Audits themselves were committed in this delta (10 added files).

- **Static/read-only evidence:** git diff --name-status c6b88732..f35ef036 → 10 A (5 .md + 5 .json audit files), 31 M.
- **Impact on this register:** Audit state codes are snapshots at c6b88732; every capability record carries auditSource.auditHead=c6b88732. No capability state was promoted by this register.

---

## Update protocol and change control

Revision **1** · asOf 2026-12-25 · base HEAD `f35ef0364e4b505e9e0b76bc1b38502ef7ce8732`.

1. This file and CAPABILITY_GAP_REGISTER_2026-12-25.json are the ONE authoritative aggregate. Update both in the same commit; never edit one alone.
2. Each state change requires new evidence at a named SHA (audit, test, or runtime record) recorded in the record rationale and changelog; no state is promoted by narrative or by unverified post-audit commits.
3. Bump revision and append a changelog entry {revision,date,baseHead,change} for every material update; re-derive counts and weighted indicator mechanically from capabilities[].
4. Priority, complexity, effort, acceptance, validation and external blockers stay verbatim audit-derived unless a new audit supersedes them; note supersession in the record.
5. New audits must append under docs/implementation/capability-gap-<date>/ and be referenced in sourceAudits; this register cites audit file + section per record and never replaces audit evidence.
6. Re-run the register validators (counts=34, ids unique 5..38, state/priority matrix, MD/JSON consistency, legacy-brand phrase scan, secret scan, git diff --check) before commit; record the result in validation.
7. Do not add capability records outside ids 5..38 without a new directive; gaps outside this range belong in another register.

Changelog:

- rev 1 · 2026-12-25 · base `f35ef0364e4b505e9e0b76bc1b38502ef7ce8732` — Initial authoritative aggregate of the five Phase Zero cluster audits (capabilities 5–38).

---

## Validation record

**Status:** PASS — 37 automated consistency checks + secret scan + legacy-brand scan + git diff --check (this register; no capability tests executed)

| Check | Result | Evidence |
|---|---|---|
| JSON parses | PASS | 605001 bytes, schema=shall.capabilityGapRegister.v1 |
| capabilities count == 34 | PASS | 34 |
| ids unique and exactly 5..38 | PASS | 5..38 |
| names unique | PASS | 34 |
| five audits union == 5..38, each once | PASS | A=6 B=7 C=7 D=5 E=9 |
| cluster A membership matches audit | PASS | [5, 6, 8, 11, 24, 27] |
| cluster B membership matches audit | PASS | [7, 12, 31, 32, 33, 34, 35] |
| cluster C membership matches audit | PASS | [9, 10, 13, 14, 23, 25, 38] |
| cluster D membership matches audit | PASS | [26, 28, 29, 36, 37] |
| cluster E membership matches audit | PASS | [15, 16, 17, 18, 19, 20, 21, 22, 30] |
| state/priority/name equal source audit per capability | PASS | 34/34 compared |
| state taxonomies exact: 12 codes and canonical names | PASS | all record state names match stateTaxonomy |
| all required fields present and non-empty (externalBlockers may be []) | PASS | 34×28 fields checked |
| enums valid (state 1..12, priority P0/P1/P2, complexity S/M/L/XL, wave 0..5) | PASS | all 34 valid |
| top-level state counts equal capabilities[] | PASS | {'1': 0, '2': 0, '3': 4, '4': 24, '5': 3, '6': 0, '7': 1, '8': 1, '9': 1, '10': 0, '11': 0, '12': 0} |
| top-level priority counts equal capabilities[] | PASS | {'P0': 11, 'P1': 18, 'P2': 5} |
| top-level cluster counts equal capabilities[] | PASS | {'A': 6, 'B': 7, 'C': 7, 'D': 5, 'E': 9} |
| top-level wave counts equal capabilities[] | PASS | {'0': 3, '1': 14, '2': 11, '3': 3, '4': 2, '5': 1} |
| top-level complexity counts equal capabilities[] | PASS | {'S': 0, 'M': 4, 'L': 20, 'XL': 10} |
| state×priority matrix equals capabilities[] | PASS | 12×3 cells |
| weighted indicator recomputes from weightMap and equals stored 39.7% | PASS | 13.500000000000002/34 -> 39.7% stored 39.7% |
| weightMap documents all 12 states with state 11 excluded | PASS | COARSE AUDIT INDICATOR ONLY — NOT TRUE COMPLETION |
| equal weight per capability documented (all 34 in denominator) | PASS | denominator 34 |
| topImmediateActions has 10 unique ranked entries with owner/effort/deps | PASS | IMM-01, IMM-02, IMM-03, IMM-04, IMM-05, IMM-06, IMM-07, IMM-08, IMM-09, IMM-10 |
| topQuickWins has 15 entries | PASS | 15 |
| reusable code inventory count 58 | PASS | 58 |
| duplication list non-empty + external blockers + decision gates + audit quality notes | PASS | 20 dup, 12 ext, 8 dec, 12 notes |
| quick wins present for all five clusters A-E | PASS | {'A': 6, 'B': 10, 'C': 10, 'D': 7, 'E': 8} |
| MD has exactly one capability heading per id 5..38 | PASS | 34 headings |
| MD capability heading names equal JSON names | PASS | 34 names compared |
| MD master table has 34 data rows for ids 5..38 | PASS | 34 |
| MD master table fields equal JSON (name,cluster,state,priority,wave,complexity,effort) | PASS | 34 rows matched |
| MD per-capability records contain state/priority/wave/complexity equal JSON | PASS | 34 records matched |
| MD has all required field sections for 34 records | PASS | {'**Primary source files:**': 34, '**Test / evidence summary': 34, '**Runtime / installed evidence:**': 34, '**Security notes:**': 34, '**Known critical defects:**': 34, '**Missing functionality:**': 34, '**Duplication risks:**': 34, '**Bottlenecks:**': 34, '**Remediation recommendation:**': 34, '**Acceptance criteria:**': 34, '**Required validation:**': 34} |
| MD state-count table equals JSON counts (all 12 rows) | PASS | 12 rows matched |
| MD states At-a-glance / indicator line matches stored 39.7% | PASS | at-a-glance line + formula row present |
| legacy-brand phrase scan: 0 in JSON and MD (register adds no unallowed findings) | PASS | json=0 md=0 |
| secret scan (repo script) | PASS | node scripts/secret-scan.mjs exit 0 — "secret scan passed: 2623 tracked text files, 0 findings (current tree only)" |
| legacy-brand guard: new register files add zero unallowed findings | PASS | node scripts/branding/check-legacy-branding.mjs --json exit 1, 36 unallowed in 7 files — all 7 pre-existing new audit docs under capability-gap-2026-12-25/; 0 findings in the 3 new register files (scanned 2623 files, 4006 findings, 3970 allowlisted, allowlistErrors 0) |
| git diff --cached --check (whitespace / blank-line errors) | PASS | exit 0 after trimming one trailing blank markdown line |
| scope: only new register files staged | PASS | git status --short: A docs/implementation/CAPABILITY_GAP_REGISTER_2026-12-25.{json,md}; A docs/implementation/capability-gap-2026-12-25/README.md — no product/test/pin/R01 edits |
| no capability test run by this register | NOTE | Only two read-only gate scripts were executed (legacy-brand guard, Help coverage gate) to describe the post-audit HEAD delta. No node:test/L4/Chromium suite was run. |

Validation plan applied to this artifact:

1. JSON parse of CAPABILITY_GAP_REGISTER_2026-12-25.json; ids sorted == range(5,39); unique names; each id once; cluster membership matches audit scope lists.
2. Each record carries every required field (id,name,purposeCondensed,state,priority,wave,milestone,moduleRepo,primarySourceFiles,ownerArea,dependencies,evidence,runtimeInstalledEvidence,securityImplications,knownDefects,missingFunctionality,duplicationRisks,bottlenecks,remediation,complexity,effortEstimate,acceptanceCriteria,requiredValidation,externalBlockers,auditSource).
3. Counts derived from capabilities[] equal the top-level counts block (state, priority, state×priority, cluster, wave, complexity). Weighted indicator recomputed == 39.7%.
4. Markdown master table + per-capability headings match JSON ids/names/state/priority/wave/complexity exactly; state/priority tables equal JSON counts; total = 34.
5. Legacy-brand phrase scan of both new files returns 0 (this register adds no unallowed findings); secret scan via node scripts/secret-scan.mjs; git diff --check clean.
6. git status shows only the new register files (and optional README index); no product/test/pin/R01 edits.

All counts in this file are audit-derived; no capability test was executed by this register. Gate re-checks at f35ef036 and secret/diff/consistency checks are recorded above and in the commit message.
