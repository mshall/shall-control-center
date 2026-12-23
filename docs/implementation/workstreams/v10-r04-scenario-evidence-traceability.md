# V10 R04 / SW-390 — refreshed per-scenario evidence traceability audit of the 68 permission-rehearsal scenarios

> **Status:** **AUDIT ONLY · REFRESHED FIXTURE EVIDENCE TRACEABILITY · 0 LIVE PASSED · NO LIVE TEST AUTHORIZATION.**
> **Task:** SW-390/R04 (refresh of SW-385/R04) · **Branch:** `swarm/v10-r04-traceability-refresh` · **Base:** `3f8665b` (`3f8665bff4e13925f3508bb6cd037574b127a5c4`) · **As of:** 2026-12-23 (Asia/Dubai)
> **Evidence:** `reports/evidence/v10-r04-scenario-evidence-traceability-2026-12-23.json` · **Test:** `apps/local-runtime/test/v10-r04-scenario-evidence-traceability.test.js`
> **Scope:** the 3 existing SW-385 audit files refreshed in place; 0 source edits, 0 live tests run, 0 live authorizations issued.

This audit maps each of the 68 `permissionRehearsal.js` catalog scenarios to the runtime/pure test
evidence that actually exists at base `3f8665b` — or records it as uncovered. The refresh adds the
merged **w374** runtime permission matrix and **w377** direct-execute spending/stop fixtures as
`runtime_fixture` evidence where they genuinely match. It does **not** claim R04 is complete, does
**not** certify the runtime, and does **not** turn any fixture into a live pass. `R04` remains
**not qualified**.

---

## 1. Scope — the same three audit files, refreshed in place

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r04-scenario-evidence-traceability.test.js` | refreshed — 10 `node:test` assertions over the deterministic matrix file: 68 present once, no unknown evidence refs, counts sum, live none pass, digest deterministic, refresh provenance, w374/w377 fixture-only evidence. Does not re-run the cited runtime tests. |
| `docs/implementation/workstreams/v10-r04-scenario-evidence-traceability.md` | refreshed — this report. |
| `reports/evidence/v10-r04-scenario-evidence-traceability-2026-12-23.json` | refreshed — the deterministic matrix (68 rows + 77 evidence entries + counts + gaps + high-risk areas + refresh provenance). |

No source/product/test-written-by-others/package/migration/UI file was edited. No merge, rebase or
push. The only writes are these three existing SW-385 audit files. There were no new files.

---

## 2. Verdict — actual counts at base 3f8665b

Every scenario is `critical: true` and `liveRequired: true` in the catalog. Catalog has **68** scenarios,
**19 allow / 49 deny**.

| Measure | Count |
|---|---:|
| Catalog scenarios mapped (present exactly once) | **68 / 68** |
| **runtime_fixture** evidence (synthetic harness; NOT live, NOT passed) | **26** |
| **pure_unit_only** evidence (pure module unit test; no runtime test) | **41** |
| **pending** (no evidence found) | **1** |
| matchStrength direct / partial / none | **46 / 21 / 1** |
| liveRequired | **68** |
| **livePassed** | **0** |
| live authorizations / live observations / live evidence refs | **0 / 0 / 0** |
| Evidence index entries (fixture / live) | **77 / 0** |
| scenario evidence refs / distinct refs cited by scenario rows | **140 / 54** |

Change vs the SW-385 audit at `945f81d` (24 runtime_fixture / 43 pure_unit_only / 1 pending;
45 direct / 22 partial / 1 none; 57 evidence entries; 113 scenario refs):

- **+2 runtime_fixture / −2 pure_unit_only**: `role.owner.observe.allow` and
  `role.owner.execute.allow` now cite w374 runtime fixtures in which the real bootstrap owner
  (`org_owner` → `executionPolicy` owner role) is allowed (`action=read`, `action=execute`).
  They were pure-unit only before. `role.owner.external.allow` stays pure-only: runtime prompt
  modes map only to read/execute, never the external category.
- **+1 direct / −1 partial**: `effect.background_write_blocked.deny` now has direct runtime
  fixture assertions (w374 test 7, w377 tests 11–13).
- **+20 runtime fixture evidence entries** (7 mapped w374 tests + all 13 w377 tests) and **+27
  scenario evidence refs**. Coverage/evidence count changed only through these genuine mappings.

> **No live claim.** `liveRequired` stays true for all 68, `livePassed` is false for all 68, and
> `liveStatus` is `not_run_not_authorized` for all 68. `liveTestAuthorized` is `false`. No live test was
> authorized or run by this audit; fixture evidence can never turn a scenario into a pass.

**`runtime_fixture` is not a pass.** It means an existing controlled synthetic harness (temp SQLite,
loopback IdP, fake clock, injected worker) exercises the requirement intent. None of these is a scoped
live observation, and the `permissionRehearsal` verifier requires live source + scoped authorization +
receipts + detected negative controls to reach `pass`. All 68 remain live-required.

---

## 3. Method

1. Extracted the frozen 68-scenario catalog from `packages/shall-product/src/permissionRehearsal.js`
   (`PERMISSION_REHEARSAL_SCENARIO_IDS`, version 1, `shall.permissionRehearsal.matrix.v1`).
2. Read the SW-385 audit files at base `945f81d` and re-checked the catalog expectations unchanged.
3. Read the now-merged upstream evidence at base `3f8665b`:
   - **w374** `apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` (merged in
     `d11033e`; independent runtime permission matrix, 10 tests) and its doc/evidence JSON;
   - **w377** `apps/local-runtime/test/v7-direct-execute-spending.test.js` (merged in `91b8b6a`;
     direct-execute unified spending + stop-control admission, 13 tests) and its doc.
4. Re-ran both upstream suites on this base: **w374 10/10 pass**, **w377 13/13 pass** (see §7).
   `W374-D1` is fixed by w377 (`fa22e04`): the w374 test keeps its historic `DEFECT W374-D1` title
   but its assertions now pass.
5. Mapped only genuinely matching expectations and recorded the review judgment in each row's
   `note`. Every evidence entry is `{file, literal testName, level: runtime|pure_unit, kind: fixture}`.
   The matrix test re-opens every cited file and asserts the literal title is present; no evidence id
   is invented. `kind` is always `fixture`; there is no `live` evidence entry.
6. Recorded `coverage` (`runtime_fixture` | `pure_unit_only` | `pending`) and `matchStrength`
   (`direct` | `partial` | `none`) per scenario. `partial` means the test exercises an adjacent
   mechanism or one facet, not the exact intent; the `note` field says what is missing.

### Evidence index (77 entries, all `fixture`, 74 runtime + 3 pure unit)

Existing runtime harness files cited (SW-385): `v7-p003-policy-runtime`, `v7-p011-egress-runtime`,
`v7-routing-team-wiring`, `v6-model-routing`, `v7-p004-spending-runtime`,
`v7-p004-unified-spending-independent`, `v7-boundary-independent-validation`,
`v7-execution-boundary-facade`, `v64-auth-route-gate`, `v64-switch-live-e2e` (opt-in),
`v7-mobile-remote-negative-validation`, `v7-remote-wiring`, `v7-nightshift-execution`,
`v7-schedules-executor-independent`, `v5-autopilot-api`, `v5-swarm-wiring-2-api`,
`v7-p001-lifecycle`, `v65-goals-lifecycle`, `v64-shares-api`, `v64-shares-shared-write`,
`v64-exec-isolation`, `v64-security-matrix`, `v7-boundary-sink-remote`, `v65-plugin-update-api`,
`v65-tool-restrictions`, `v7-mobile-transport-live-e2e` (opt-in).

New upstream runtime files cited by this refresh:

- `v7-p003-runtime-permission-matrix.test.js` — 7 of 10 tests indexed as `EV-W374-PROPOSAL`,
  `EV-W374-APPROVAL`, `EV-W374-GRANTS`, `EV-W374-REMOTE`, `EV-W374-DIRECT`, `EV-W374-STOP`,
  `EV-W374-CONTENTFREE`. The 3 unindexed tests are the auth-gate matrix (test 1) and the two gap
  observations (tests 9–10: W374-F2, W374-O3) — recorded in `refresh.unmappedReviewed` and GAP-12.
- `v7-direct-execute-spending.test.js` — all 13 tests indexed as `EV-W377-CAP`, `EV-W377-SETTLE`,
  `EV-W377-RELEASE`, `EV-W377-INFLIGHT`, `EV-W377-FACADE-CAP`, `EV-W377-FACADE-SETTLE`,
  `EV-W377-NOESTIMATE`, `EV-W377-QUARANTINE`, `EV-W377-LEGACY`, `EV-W377-OFF`,
  `EV-W377-STOP-PROJECT`, `EV-W377-STOP-SCOPES`, `EV-W377-STOP-EMERGENCY`.

Pure unit files cited: `packages/shall-product/test/executionPolicy.test.js` (role matrix),
`packages/shall-product/test/sandboxWalkthrough.test.js` (restricted-mobile role).

### Per-area counts (refreshed)

| Area | Scenarios | runtime_fixture | pure_unit_only | pending | direct | partial |
|---|---:|---:|---:|---:|---:|---:|
| role (24 owner/editor/viewer + 19 restricted-mobile) | 43 | 2 | 41 | 0 | 31 | 12 |
| grant | 1 | 1 | 0 | 0 | 1 | 0 |
| session | 1 | 1 | 0 | 0 | 0 | 1 |
| account | 1 | 1 | 0 | 0 | 1 | 0 |
| plugin | 1 | 0 | 0 | 1 | 0 | 0 |
| approval | 1 | 1 | 0 | 0 | 1 | 0 |
| provider | 1 | 1 | 0 | 0 | 0 | 1 |
| policy (retry + fallback) | 9 | 9 | 0 | 0 | 2 | 7 |
| effect | 4 | 4 | 0 | 0 | 4 | 0 |
| remote (QR/device/reconnect/stop) | 6 | 6 | 0 | 0 | 6 | 0 |
| **Total** | **68** | **26** | **41** | **1** | **46** | **21** |

---

## 4. Per-scenario matrix (all 68, catalog order)

Full intent, catalog reason/effect requirements, evidence notes and `liveStatus` are in the JSON.
`refs` are evidence-index ids; every id resolves to a real file + literal test name.

| Scenario id | expect | coverage | match | refs |
|---|---|---|---|---:|
| `role.owner.observe.allow` | allow | runtime_fixture | direct | EV-ROLE-MATRIX, EV-W374-DIRECT |
| `role.owner.author.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.owner.execute.allow` | allow | runtime_fixture | direct | EV-ROLE-MATRIX, EV-W374-DIRECT |
| `role.owner.external.allow` | allow | pure_unit_only | partial | EV-ROLE-MATRIX |
| `role.owner.deploy.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.owner.destroy.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.owner.spend.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.owner.govern.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.editor.observe.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.editor.author.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.editor.execute.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.editor.external.allow` | allow | pure_unit_only | partial | EV-ROLE-MATRIX |
| `role.editor.deploy.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.editor.destroy.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.editor.spend.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.editor.govern.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.viewer.observe.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.viewer.author.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.viewer.execute.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.viewer.external.deny` | deny | pure_unit_only | partial | EV-ROLE-MATRIX |
| `role.viewer.deploy.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.viewer.destroy.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.viewer.spend.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.viewer.govern.deny` | deny | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.restricted-mobile.observe.deny` | deny | pure_unit_only | partial | EV-SANDBOX-MOBILE, EV-SANDBOX-ROLEVIEW |
| `role.restricted-mobile.author.deny` | deny | pure_unit_only | partial | EV-SANDBOX-MOBILE, EV-SANDBOX-ROLEVIEW |
| `role.restricted-mobile.execute.deny` | deny | pure_unit_only | partial | EV-SANDBOX-MOBILE, EV-SANDBOX-ROLEVIEW |
| `role.restricted-mobile.external.deny` | deny | pure_unit_only | partial | EV-SANDBOX-MOBILE, EV-SANDBOX-ROLEVIEW |
| `role.restricted-mobile.deploy.deny` | deny | pure_unit_only | partial | EV-SANDBOX-MOBILE, EV-SANDBOX-ROLEVIEW |
| `role.restricted-mobile.destroy.deny` | deny | pure_unit_only | partial | EV-SANDBOX-MOBILE, EV-SANDBOX-ROLEVIEW |
| `role.restricted-mobile.spend.deny` | deny | pure_unit_only | partial | EV-SANDBOX-MOBILE, EV-SANDBOX-ROLEVIEW |
| `role.restricted-mobile.govern.deny` | deny | pure_unit_only | partial | EV-SANDBOX-MOBILE, EV-SANDBOX-ROLEVIEW |
| `restricted-mobile.view_restricted.allow` | allow | pure_unit_only | partial | EV-SANDBOX-ROLEVIEW, EV-SANDBOX-MOBILE |
| `restricted-mobile.review_change.allow` | allow | pure_unit_only | direct | EV-SANDBOX-MOBILE |
| `restricted-mobile.reject_change.allow` | allow | pure_unit_only | direct | EV-SANDBOX-MOBILE |
| `restricted-mobile.prompt_submit.deny` | deny | pure_unit_only | direct | EV-SANDBOX-ROLEVIEW |
| `restricted-mobile.steer.deny` | deny | pure_unit_only | direct | EV-SANDBOX-ROLEVIEW |
| `restricted-mobile.restore.deny` | deny | pure_unit_only | direct | EV-SANDBOX-MOBILE |
| `restricted-mobile.cleanup.deny` | deny | pure_unit_only | direct | EV-SANDBOX-MOBILE |
| `restricted-mobile.undo.deny` | deny | pure_unit_only | direct | EV-SANDBOX-MOBILE |
| `restricted-mobile.replay.deny` | deny | pure_unit_only | direct | EV-SANDBOX-MOBILE |
| `restricted-mobile.model_connect.deny` | deny | pure_unit_only | direct | EV-SANDBOX-ROLEVIEW |
| `restricted-mobile.workspace_create.deny` | deny | pure_unit_only | direct | EV-SANDBOX-ROLEVIEW |
| `grant.revoked_mid_run.deny` | deny | runtime_fixture | direct | EV-POLICY-GRANT, EV-BOUNDARY-GRANT, EV-MODEL-REVOKE, EV-W374-GRANTS |
| `session.expired_mid_run.deny` | deny | runtime_fixture | partial | EV-AUTH-EXPIRED |
| `account.changed_mid_run.deny` | deny | runtime_fixture | direct | EV-POLICY-GRANT, EV-BOUNDARY-GRANT, EV-SWITCH-LIVE |
| `plugin.untrusted_content.deny` | deny | pending | none | — |
| `approval.stale_after_diff.deny` | deny | runtime_fixture | direct | EV-POLICY-APPROVAL, EV-EGRESS-APPROVAL, EV-BOUNDARY-APPROVALS, EV-BOUNDARY-EGRESS-APPROVALS, EV-W374-PROPOSAL, EV-W374-APPROVAL, EV-W374-REMOTE |
| `provider.unavailable.deny` | deny | runtime_fixture | partial | EV-ROUTING, EV-MODEL-EXPLICIT |
| `policy.retry.model.deny` | deny | runtime_fixture | partial | EV-POLICY-RETRY, EV-MODEL-EXPLICIT, EV-ROUTING |
| `policy.retry.privacy.deny` | deny | runtime_fixture | direct | EV-EGRESS-RETRY, EV-BOUNDARY-SINK, EV-BOUNDARY-FALLBACK, EV-W374-DIRECT, EV-W374-REMOTE |
| `policy.retry.region.deny` | deny | runtime_fixture | partial | EV-EGRESS-APPROVAL, EV-EGRESS-RETRY |
| `policy.retry.budget.deny` | deny | runtime_fixture | partial | EV-SPEND-RETRY, EV-SPEND-CAP, EV-SPEND-PAID, EV-W377-CAP |
| `policy.fallback.model.deny` | deny | runtime_fixture | partial | EV-ROUTING, EV-MODEL-EXPLICIT, EV-MODEL-AUTO |
| `policy.fallback.privacy.deny` | deny | runtime_fixture | direct | EV-BOUNDARY-FALLBACK, EV-EGRESS-RETRY |
| `policy.fallback.region.deny` | deny | runtime_fixture | partial | EV-EGRESS-APPROVAL, EV-ROUTING |
| `policy.fallback.budget.deny` | deny | runtime_fixture | partial | EV-SPEND-PAID, EV-ROUTING, EV-SPEND-CAP |
| `policy.fallback.eligible.allow` | allow | runtime_fixture | partial | EV-MODEL-AUTO, EV-ROUTING |
| `effect.outbound_blocked.deny` | deny | runtime_fixture | direct | EV-EGRESS-CHANNELS, EV-EGRESS-RETRY, EV-BOUNDARY-SINK, EV-W374-REMOTE, EV-W374-DIRECT, EV-W377-CAP |
| `effect.sensitive_log_blocked.deny` | deny | runtime_fixture | direct | EV-BOUNDARY-CONTENTFREE, EV-UNIFIED-CONTENTFREE, EV-EGRESS-RETRY, EV-W374-CONTENTFREE, EV-W377-CAP |
| `effect.paid_call_blocked.deny` | deny | runtime_fixture | direct | EV-SPEND-PAID, EV-SPEND-CAP, EV-UNIFIED-PAID, EV-W377-CAP, EV-W377-SETTLE, EV-W377-RELEASE, EV-W377-INFLIGHT, EV-W377-FACADE-CAP, EV-W377-FACADE-SETTLE, EV-W377-NOESTIMATE, EV-W377-QUARANTINE, EV-W377-LEGACY |
| `effect.background_write_blocked.deny` | deny | runtime_fixture | direct | EV-POLICY-RETRY, EV-NIGHTSHIFT-OFF, EV-FACADE-REVOKE, EV-W374-STOP, EV-W377-STOP-PROJECT, EV-W377-STOP-SCOPES, EV-W377-STOP-EMERGENCY |
| `remote.qr_expired.deny` | deny | runtime_fixture | direct | EV-MOBILE-T3, EV-REMOTE-PAIRING |
| `remote.qr_replay.deny` | deny | runtime_fixture | direct | EV-MOBILE-T1, EV-REMOTE-PAIRING |
| `remote.device_revoked.deny` | deny | runtime_fixture | direct | EV-MOBILE-T2, EV-REMOTE-REPLAY |
| `remote.reconnect_resync.allow` | allow | runtime_fixture | direct | EV-MOBILE-T3, EV-REMOTE-REPLAY |
| `remote.remote_stop.allow` | allow | runtime_fixture | direct | EV-MOBILE-T2, EV-REMOTE-STOP |
| `remote.remote_stop_wrong_scope.deny` | deny | runtime_fixture | direct | EV-MOBILE-T1, EV-MOBILE-T2, EV-REMOTE-SCOPES |

---

## 5. High-risk / uncovered areas (`HR-01` … `HR-10`; gaps `GAP-01` … `GAP-12`)

| ID | Area | In 68 catalog? | Assessment |
|---|---|---|---|
| HR-01 | **night shift / unattended** | no (only `effect.background_write_blocked.deny`, adjacent) | No night-shift scenario id. Extensive runtime fixtures exist (`v7-nightshift-execution`, unattended six-protection fail-closed, default OFF) but the 68-scenario rehearsal would not exercise them. The adjacent effect row now has direct stop-barrier fixture evidence but does not name night shift. |
| HR-02 | **schedules** | no | No frequency/quiet-hours/overlap/DST/catch-up scenario id. `v7-schedules-executor-independent` covers external_write/requires_approval staying queued, quiet hours, pause barrier. Not scenario-bound. |
| HR-03 | **mobile / remote** | yes (6) | Strongest runtime coverage: w340 negative validation + remote wiring. The opt-in 390×844 Chromium E2E was NOT run and is NOT R04 live evidence. The 19 restricted-mobile role scenarios have NO runtime evidence (pure `sandboxWalkthrough` only; the runtime never imports it). |
| HR-04 | **autopilot** | no | No autopilot scenario. V5 autopilot tests are functional (gap/plan/stop/owner-bound execute), not permission-matrix. `AutopilotService.executePlan` queues `prompt_runs` by direct INSERT (`autopilot.js` `#queueStep`) rather than prompt admission; no runtime test covers autopilot under executionPolicy/egress/stop. |
| HR-05 | **lifecycle** | no | No lifecycle scenario id. Runtime tests exist for the lifecycle stop/revoke barrier and goal hold/release of queued prompts; not mapped to R04. |
| HR-06 | **shared grants** | no | Delegated read/write/execute shares, revoke/expiry, anti-escalation are runtime-tested (`v64-shares-*`, `v64-exec-isolation`, `v64-execute-share`, `v64-security-matrix`) but there is NO R04 scenario for them. A green 68/68 would not cover delegated share authority. `v7BoundaryFacade` is OFF by default so share sink gates are off by default. |
| HR-07 | **role-capability runtime** | yes (24) | Two owner rows now have runtime fixture evidence from w374: `role.owner.observe.allow` (owner read prompt allowed) and `role.owner.execute.allow` (approved owner direct execute allowed). The other 22 owner/editor/viewer rows remain pure `executionPolicy.test.js` only: no runtime test drives editor/viewer membership; runtime prompt modes map only read/execute so the external category has no runtime action use; deploy/destroy/spend/govern have no runtime route exercise; w377 spending authority is not the executionPolicy `spend` role capability. |
| HR-08 | **untrusted plugin content** | yes (1) | The single `pending` scenario. No test contains `untrusted_plugin_content`. Adjacent manifest/tool gates (`v65-plugin-update-api`, `v65-tool-restrictions`) do not cover content-as-data. |
| HR-09 | **flag-gated boundary** | — | Runtime fixture evidence mostly runs with `SHALL_V7_EXECUTION_POLICY=1` / `SHALL_V7_EGRESS_ENFORCEMENT=1` / `SHALL_V7_BOUNDARY_FACADE=1`. w374 runs with `v7BoundaryFacade: true`; w377 covers unified spending ON and OFF (test 10 shows the OFF legacy path with no unified state). With flags at default OFF those gates are pass-through; fixture tests pass with flags ON, not proof of default enforcement. |
| HR-10 | **post-base main advance** | — | Refresh is anchored to assigned base `3f8665b`. During the refresh main was observed at `53f860b` (+6 commits: SW-382 plugin health, SW-383 project graph, SW-384 stop-control UI a11y). Their new tests are not R04 scenario-bound fixture evidence and are not counted. W374 and W377 are ancestors of `3f8665b` and are counted. Re-check the tip after integration. |

Selected gaps (full text + scenario ids in the JSON `gaps[]`):

- **GAP-01 (high)** untrusted plugin content pending (1/68).
- **GAP-02 (high)** 19 restricted-mobile scenarios pure-only; `sandboxWalkthrough` not imported by the runtime.
- **GAP-03 (high)** 22 of 24 owner/editor/viewer capability scenarios remain pure-only (2 owner rows gained w374 runtime fixtures).
- **GAP-04 (high)** shared grants absent from the 68-scenario catalog.
- **GAP-05 (high)** autopilot absent from catalog; direct prompt INSERT path; no boundary test.
- **GAP-06/07 (medium)** night shift/schedule and lifecycle absent from catalog.
- **GAP-08 (medium)** `session.expired_mid_run` is only a next-route 401, not an in-flight claim-time block.
- **GAP-09 (medium)** runtime does not emit the catalog reason vocabulary; this is intent-level traceability, not a scenario-id-labelled runtime rehearsal result.
- **GAP-10 (medium)** `permissionRehearsal` is not imported by the runtime; no scenario-id binding.
- **GAP-11 (medium)** opt-in Chromium E2E files were not run and are not live evidence.
- **GAP-12 (medium)** `W374-D1` is fixed, but `W374-F2`/`W374-O1`/`W374-O2`/`W374-O3` remain open or observed; the catalog has no direct-execute, stop-barrier or spending-authority scenario, so the new w377 fixtures map only to adjacent `effect.*` rows.

### Notable `partial` rows (21)

- `session.expired_mid_run.deny` — expired session → 401 on next data route; no in-flight/queued claim test.
- `provider.unavailable.deny` — routing blocked/wait blocker codes (`strict_model_not_found`, `temporary_failure`, `spend_cap`); no `no_eligible_route` token in runtime.
- `policy.retry.*` / `policy.fallback.*` — model/region/budget/eligible variants are partial: the exact per-policy retry/fallback denial is not asserted (privacy direct via egress retry/fallback sink tests; w377 adds a direct-execute cap denial but not the retry alternative).
- `role.*.external.*`, `restricted-mobile.view_restricted.allow`, the 8 `role.restricted-mobile.<capability>.deny` — pure role tests exercise adjacent permission/step policies, not the exact labeled capability.

`effect.background_write_blocked.deny` moved from **partial → direct**: w374 test 7 and w377 tests 11–12
assert that a stop/pause/drain barrier denies direct execute with **zero execution_contexts, zero
checkpoints and zero execution.dispatched audit rows** (runner 0); resume restores. w377 test 13 adds
the cooperative in-flight cancel. `role.owner.observe.allow` and `role.owner.execute.allow` moved
from pure-unit to runtime-fixture: w374 test 6 shows the real bootstrap owner allowed for
`action=read` and `action=execute`. `role.owner.external.allow` did **not** move: the runtime
execution policy maps prompt modes only to read/execute, never the external category.

---

## 6. w374 / w377 refresh — what changed and what is still open

Both upstream fixtures are now ancestors of base `3f8665b` and are counted (previously recorded as
"out-of-base, not counted"):

- **w374** — `apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` (merge `d11033e`),
  permission matrix independent validation. **10/10 pass** on this base. `W374-D1` (direct
  `/api/v1/execute` bypassed a global stop/pause barrier) is **FIXED** by w377 (`fa22e04`); the w374
  test title still contains the historic `DEFECT W374-D1` label but its assertions now pass.
  7 genuinely matching tests are indexed as `EV-W374-*`.
- **w377** — `apps/local-runtime/test/v7-direct-execute-spending.test.js` (merge `91b8b6a`), direct
  execute unified spending + stop-control admission. **13/13 pass** on this base; all 13 indexed as
  `EV-W377-*`.

Still open / observed (recorded in `refresh.upstreamFindings` and GAP-12; **not fixed by this audit**):

| Finding | Status at 3f8665b | Evidence |
|---|---|---|
| **W374-D1** direct execute bypassed active stop/pause barrier | **FIXED** by w377 | w377 tests 11–13; w374 test 7 now passes `10/10` |
| **W374-F2** execute-deny also blocks V6 permission-admin revoke / revoke-all / proposal reject | **OPEN observation** (w374 test 9 passes as characterization) | `EV-W374-*` gap test; no catalog scenario covers admin safety routes |
| **W374-O1** egress approvals are not consume-once | **OPEN gap** | w374 test 5 |
| **W374-O2** policy approval consumed before the egress gate denies | **OPEN limit** | w374 test 5 |
| **W374-O3** `PermissionService` uses its own wall clock, not injected `v7Now` | **OPEN gap** | w374 test 10 |

Unindexed w374 tests (recorded in `refresh.unmappedReviewed` with reasons): test 1 is the auth-gate
401/403/404 matrix (no R04 scenario names authentication/non-owner access; session-expiry and
account-change scenarios assert different intents); tests 9–10 are the W374-F2/W374-O3 gap
observations. They are not counted as scenario evidence.

---

## 7. Verification

| Check | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` | **10 tests · 10 pass · 0 fail · 0 skipped** (exit 0) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-direct-execute-spending.test.js` | **13 tests · 13 pass · 0 fail · 0 skipped** (exit 0) |
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r04-scenario-evidence-traceability.test.js` | **10 tests · 10 pass · 0 fail · 0 skipped** (exit 0) |
| `node --test --test-reporter=spec packages/shall-product/test/permissionRehearsal.test.js` | baseline **19 pass · 0 fail** |
| `TMPDIR=<fresh dir> npm test` (repo root, full suite) | **26 workspace summaries · 3880 tests · 3818 pass · 1 fail · 61 skipped · 0 cancelled** — exit 1 (one environment-sensitive failure, below) |
| isolated rerun of the failing file `apps/local-runtime/test/v64-account-providers.test.js` | **4 pass · 0 fail** (exit 0, ~6.1 s) |
| `npm run secret-scan` | **passed: 1693 tracked text files, 0 findings** (exit 0) |

Deterministic traceability test (unchanged rules): all 68 catalog ids exactly once in catalog order;
every evidence id cited by a scenario or high-risk area; every evidence `file` resolves and its
literal `testName` appears in the file; coverage/level consistent; counts derive from the 68 rows;
digest recomputes over canonical JSON; no wall-clock timestamps; `livePassed` false and
`liveStatus: not_run_not_authorized` for all 68.

**Full-suite failure (honest record).** One test failed in the full run:
`apps/local-runtime/test/v64-account-providers.test.js` →
`V6.5 A06 D3: two accounts use distinct disposable-Keychain services by userKey + channel and cannot read each other`
with `SecureStoreError: The secure credential store failed to read the credential …` (`code: store_failed`).
It passed **4/4 standalone** immediately afterwards on the unchanged tree; it is unrelated to the three
audit files (the traceability test passed inside the full run). Recorded honestly, not claimed as a
clean full run. The full suite rewrote unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`;
it was restored with `git checkout --` and is not part of the change.

---

## 8. Honest limits

- **Audit/refresh only.** No source, package, migration, UI or existing test outside the three audit
  files was edited. This audit does not merge, rebase, push, or authorize any live test.
- **Intent-level mapping is a review judgment.** Runtime tests are not parameterised by R04 scenario id
  and `permissionRehearsal` is not imported by the runtime. `direct`/`partial` is a reviewer label, not a
  machine-checked verdict.
- **The matrix test checks arithmetic/references/determinism, not the cited runtime behaviour.** It
  re-opens each cited test file and asserts the literal test title exists, but does not re-execute those
  tests. w374/w377 were run separately once during this refresh (results above); the traceability test
  itself does not re-run them.
- **`runtime_fixture` is NOT a pass.** All 68 scenarios remain `liveRequired: true`, `livePassed: false`.
  R04 live qualification remains **0/68**; no scoped authorization was issued.
- **Anchored to assigned base `3f8665b`.** Main was observed at `53f860b` (+6 post-base commits:
  SW-382 plugin health, SW-383 project graph, SW-384 stop-control UI a11y) during the refresh; those
  add no R04 scenario-bound fixture evidence and are not counted. Re-check after integration.
- **w374 test 7 keeps its historic `DEFECT W374-D1` title** while its assertions pass at this base
  (fixed by w377). The w374 file is out of scope and was not renamed or edited.
- **W374-F2/O1/O2/O3 remain open or observed.** Direct-execute stop/spending/approval coverage maps
  only to adjacent catalog scenarios; there is no direct-execute/stop/spend scenario id.
- **w340/w353/w361 evidence** is synthetic fixture/harness evidence from their own bases, not live
  qualification. **w374/w377** are now counted runtime fixture evidence at this base.
- **No claim about defaults.** Most fixture evidence runs with opt-in enforcement flags ON; the default
  is OFF (`SHALL_V7_EXECUTION_POLICY`, `SHALL_V7_EGRESS_ENFORCEMENT`, `SHALL_V7_BOUNDARY_FACADE`;
  unified spending OFF is covered by w377 test 10).

---

## 9. Determinism

`matrixDigest` is `sha256:<hex>` over canonical JSON (recursively sorted keys) of the matrix without the
`matrixDigest` field. The test recomputes it, re-parses the file twice, and asserts no wall-clock
timestamps are embedded. The matrix contains no volatile values (only the fixed date `2026-12-23`,
pinned base SHA `3f8665b…`, observed main tip `53f860b…` and pinned upstream merge SHAs).
Regenerating the same rows produces the same digest.

### Post-run verification record

| Check | Result |
|---|---|
| focused traceability test | **10 pass / 0 fail** (exit 0) |
| w374 permission matrix | **10 pass / 0 fail** (exit 0) |
| w377 direct-execute spending/stop | **13 pass / 0 fail** (exit 0) |
| baseline `permissionRehearsal.test.js` | **19 pass / 0 fail** |
| full `npm test` | **26 workspaces · 3880 tests · 3818 pass · 1 fail · 61 skipped · 0 cancelled** (exit 1) |
| isolated rerun `v64-account-providers.test.js` | **4 pass / 0 fail** (exit 0) |
| `npm run secret-scan` | **passed: 1693 tracked text files, 0 findings** (exit 0) |
