# V10 R04 / SW-385 — per-scenario evidence traceability audit of the 68 permission-rehearsal scenarios

> **Status:** **AUDIT ONLY · FIXTURE EVIDENCE TRACEABILITY · 0 LIVE PASSED · NO LIVE TEST AUTHORIZATION.**
> **Task:** SW-385/R04 · **Branch:** `swarm/v10-r04-scenario-evidence-traceability` · **Base:** `945f81d` (`945f81d3729e34020c7fa163b8f832517f2af7a5`) · **As of:** 2026-12-23 (Asia/Dubai)
> **Evidence:** `reports/evidence/v10-r04-scenario-evidence-traceability-2026-12-23.json` · **Test:** `apps/local-runtime/test/v10-r04-scenario-evidence-traceability.test.js`
> **Scope:** 3 NEW files, 0 source edits, 0 live tests run, 0 live authorizations issued.

This audit maps each of the 68 `permissionRehearsal.js` catalog scenarios to the runtime/pure test
evidence that actually exists at base `945f81d` — or records it as uncovered. It does **not** claim
R04 is complete and does **not** certify the runtime. `R04` remains **not qualified**.

---

## 1. Scope — three NEW files only

| File | Content |
|---|---|
| `apps/local-runtime/test/v10-r04-scenario-evidence-traceability.test.js` | **NEW** — 9 `node:test` assertions over the deterministic matrix file: 68 present once, no unknown evidence refs, counts sum, live none pass, digest deterministic. Does not re-run the cited runtime tests. |
| `docs/implementation/workstreams/v10-r04-scenario-evidence-traceability.md` | **NEW** — this report. |
| `reports/evidence/v10-r04-scenario-evidence-traceability-2026-12-23.json` | **NEW** — the deterministic matrix (68 rows + evidence index + counts + gaps + high-risk areas). |

No source/product/test-written-by-others/package/migration/UI file was edited. No merge, rebase or push.
The only writes are these three NEW files.

---

## 2. Verdict — actual counts at base 945f81d

Every scenario is `critical: true` and `liveRequired: true` in the catalog. Catalog has **68** scenarios,
**19 allow / 49 deny**.

| Measure | Count |
|---|---:|
| Catalog scenarios mapped (present exactly once) | **68 / 68** |
| **runtime_fixture** evidence (synthetic harness; NOT live, NOT passed) | **24** |
| **pure_unit_only** evidence (pure module unit test; no runtime test) | **43** |
| **pending** (no evidence found) | **1** |
| matchStrength direct / partial / none | **45 / 22 / 1** |
| liveRequired | **68** |
| **livePassed** | **0** |
| live authorizations / live observations / live evidence refs | **0 / 0 / 0** |
| Evidence index entries (fixture / live) | **57 / 0** |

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
2. Read the w329 doc (`docs/implementation/workstreams/v10-r04-permission-rehearsal.md`) and the R04/R05
   wiring evidence (the runtime does **not** import `permissionRehearsal`; R05 says so explicitly).
3. Searched the runtime suite (`apps/local-runtime/test/*.test.js`, 1776 test titles) and the pure suite
   (`packages/shall-product/test/*.test.js`, 1976 titles) for intent-level matches, and read the relevant
   harness bodies to confirm what each test asserts.
4. Read the independent runtime evidence this task named: **w340** mobile/remote negative validation,
   **w353** boundary independent validation, **w361** R03 runtime isolation, and **w374** runtime
   permission matrix (w374 is only on an unmerged branch — see §7).
5. Recorded `evidenceIndex` entries as `{file, literal testName, level: runtime|pure_unit, kind: fixture}`.
   The matrix test re-opens every cited file and asserts the literal title is present; no evidence id is
   invented. `kind` is always `fixture`; there is no `live` evidence entry.
6. Recorded `coverage` (`runtime_fixture` | `pure_unit_only` | `pending`) and `matchStrength`
   (`direct` | `partial` | `none`) per scenario. `partial` means the test exercises an adjacent mechanism
   or one facet, not the exact intent; the `note` field says what is missing.

### Evidence index (57 entries, all `fixture`, 54 runtime + 3 pure unit)

Runtime harness files cited: `v7-p003-policy-runtime`, `v7-p011-egress-runtime`, `v7-routing-team-wiring`,
`v6-model-routing`, `v7-p004-spending-runtime`, `v7-p004-unified-spending-independent`,
`v7-boundary-independent-validation`, `v7-execution-boundary-facade`, `v64-auth-route-gate`,
`v64-switch-live-e2e` (opt-in), `v7-mobile-remote-negative-validation`, `v7-remote-wiring`,
`v7-nightshift-execution`, `v7-schedules-executor-independent`, `v5-autopilot-api`, `v5-swarm-wiring-2-api`,
`v7-p001-lifecycle`, `v65-goals-lifecycle`, `v64-shares-api`, `v64-shares-shared-write`, `v64-exec-isolation`,
`v64-security-matrix`, `v7-boundary-sink-remote`, `v65-plugin-update-api`, `v65-tool-restrictions`,
`v7-mobile-transport-live-e2e` (opt-in).

Pure unit files cited: `packages/shall-product/test/executionPolicy.test.js` (role matrix),
`packages/shall-product/test/sandboxWalkthrough.test.js` (restricted-mobile role).

### Per-area counts

| Area | Scenarios | runtime_fixture | pure_unit_only | pending | direct | partial |
|---|---:|---:|---:|---:|---:|---:|
| role (24 owner/editor/viewer + 19 restricted-mobile) | 43 | 0 | 43 | 0 | 31 | 12 |
| grant | 1 | 1 | 0 | 0 | 1 | 0 |
| session | 1 | 1 | 0 | 0 | 0 | 1 |
| account | 1 | 1 | 0 | 0 | 1 | 0 |
| plugin | 1 | 0 | 0 | 1 | 0 | 0 |
| approval | 1 | 1 | 0 | 0 | 1 | 0 |
| provider | 1 | 1 | 0 | 0 | 0 | 1 |
| policy (retry + fallback) | 9 | 9 | 0 | 0 | 2 | 7 |
| effect | 4 | 4 | 0 | 0 | 3 | 1 |
| remote (QR/device/reconnect/stop) | 6 | 6 | 0 | 0 | 6 | 0 |
| **Total** | **68** | **24** | **43** | **1** | **45** | **22** |

---

## 4. Per-scenario matrix (all 68, catalog order)

Full intent, catalog reason/effect requirements, evidence notes and `liveStatus` are in the JSON.
`refs` are evidence-index ids; every id resolves to a real file + literal test name.

| Scenario id | expect | coverage | match | refs |
|---|---|---|---|---:|
| `role.owner.observe.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.owner.author.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
| `role.owner.execute.allow` | allow | pure_unit_only | direct | EV-ROLE-MATRIX |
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
| `grant.revoked_mid_run.deny` | deny | runtime_fixture | direct | EV-POLICY-GRANT, EV-BOUNDARY-GRANT, EV-MODEL-REVOKE |
| `session.expired_mid_run.deny` | deny | runtime_fixture | partial | EV-AUTH-EXPIRED |
| `account.changed_mid_run.deny` | deny | runtime_fixture | direct | EV-POLICY-GRANT, EV-BOUNDARY-GRANT, EV-SWITCH-LIVE |
| `plugin.untrusted_content.deny` | deny | **pending** | none | — |
| `approval.stale_after_diff.deny` | deny | runtime_fixture | direct | EV-POLICY-APPROVAL, EV-EGRESS-APPROVAL, EV-BOUNDARY-APPROVALS, EV-BOUNDARY-EGRESS-APPROVALS |
| `provider.unavailable.deny` | deny | runtime_fixture | partial | EV-ROUTING, EV-MODEL-EXPLICIT |
| `policy.retry.model.deny` | deny | runtime_fixture | partial | EV-POLICY-RETRY, EV-MODEL-EXPLICIT, EV-ROUTING |
| `policy.retry.privacy.deny` | deny | runtime_fixture | direct | EV-EGRESS-RETRY, EV-BOUNDARY-SINK, EV-BOUNDARY-FALLBACK |
| `policy.retry.region.deny` | deny | runtime_fixture | partial | EV-EGRESS-APPROVAL, EV-EGRESS-RETRY |
| `policy.retry.budget.deny` | deny | runtime_fixture | partial | EV-SPEND-RETRY, EV-SPEND-CAP, EV-SPEND-PAID |
| `policy.fallback.model.deny` | deny | runtime_fixture | partial | EV-ROUTING, EV-MODEL-EXPLICIT, EV-MODEL-AUTO |
| `policy.fallback.privacy.deny` | deny | runtime_fixture | direct | EV-BOUNDARY-FALLBACK, EV-EGRESS-RETRY |
| `policy.fallback.region.deny` | deny | runtime_fixture | partial | EV-EGRESS-APPROVAL, EV-ROUTING |
| `policy.fallback.budget.deny` | deny | runtime_fixture | partial | EV-SPEND-PAID, EV-ROUTING, EV-SPEND-CAP |
| `policy.fallback.eligible.allow` | allow | runtime_fixture | partial | EV-MODEL-AUTO, EV-ROUTING |
| `effect.outbound_blocked.deny` | deny | runtime_fixture | direct | EV-EGRESS-CHANNELS, EV-EGRESS-RETRY, EV-BOUNDARY-SINK |
| `effect.sensitive_log_blocked.deny` | deny | runtime_fixture | direct | EV-BOUNDARY-CONTENTFREE, EV-UNIFIED-CONTENTFREE, EV-EGRESS-RETRY |
| `effect.paid_call_blocked.deny` | deny | runtime_fixture | direct | EV-SPEND-PAID, EV-SPEND-CAP, EV-UNIFIED-PAID |
| `effect.background_write_blocked.deny` | deny | runtime_fixture | partial | EV-POLICY-RETRY, EV-NIGHTSHIFT-OFF, EV-FACADE-REVOKE |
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
| HR-01 | **night shift / unattended** | no (only `effect.background_write_blocked.deny`, partial) | No night-shift scenario id. Extensive runtime fixtures exist (`v7-nightshift-execution`, unattended six-protection fail-closed, default OFF) but the 68-scenario rehearsal would not exercise them. |
| HR-02 | **schedules** | no | No frequency/quiet-hours/overlap/DST/catch-up scenario id. `v7-schedules-executor-independent` covers external_write/requires_approval staying queued, quiet hours, pause barrier. Not scenario-bound. |
| HR-03 | **mobile / remote** | yes (6) | Strongest runtime coverage: w340 negative validation + remote wiring. The opt-in 390×844 Chromium E2E was NOT run and is NOT R04 live evidence. The 19 restricted-mobile role scenarios have NO runtime evidence (pure `sandboxWalkthrough` only; the runtime never imports it). |
| HR-04 | **autopilot** | no | No autopilot scenario. V5 autopilot tests are functional (gap/plan/stop/owner-bound execute), not permission-matrix. `AutopilotService.executePlan` queues `prompt_runs` by direct INSERT (`autopilot.js` `#queueStep`) rather than prompt admission; no runtime test covers autopilot under executionPolicy/egress/stop. |
| HR-05 | **lifecycle** | no | No lifecycle scenario id. Runtime tests exist for the lifecycle stop/revoke barrier and goal hold/release of queued prompts; not mapped to R04. |
| HR-06 | **shared grants** | no | Delegated read/write/execute shares, revoke/expiry, anti-escalation are runtime-tested (`v64-shares-*`, `v64-exec-isolation`, `v64-execute-share`, `v64-security-matrix`) but there is NO R04 scenario for them. A green 68/68 would not cover delegated share authority. `v7BoundaryFacade` is OFF by default so share sink gates are off by default. |
| HR-07 | **role-capability runtime** | yes (24) | All 24 owner/editor/viewer scenarios are pure `executionPolicy.test.js` only. Runtime maps prompt mode only to `read`/`execute` (`executionActionForMode`); no runtime test uses editor/viewer membership; deploy/destroy/spend/govern have no runtime route exercise. |
| HR-08 | **untrusted plugin content** | yes (1) | The single `pending` scenario. No test contains `untrusted_plugin_content`. Adjacent manifest/tool gates (`v65-plugin-update-api`, `v65-tool-restrictions`) do not cover content-as-data. |
| HR-09 | **flag-gated boundary** | — | Runtime fixture evidence mostly runs with `SHALL_V7_EXECUTION_POLICY=1` / `SHALL_V7_EGRESS_ENFORCEMENT=1` / `SHALL_V7_BOUNDARY_FACADE=1`. With flags at default OFF those gates are pass-through. Fixture tests pass with the flag ON, not proof of default enforcement. |
| HR-10 | **post-base main advance** | — | `main` is 6 commits ahead (`3c1b20a`); it contains the w374 permission matrix merge and the w377 fix. Those files do not exist at base `945f81d`; not counted. Re-audit on the integrated candidate. |

Selected gaps (full text + scenario ids in the JSON `gaps[]`):

- **GAP-01 (high)** untrusted plugin content pending (1/68).
- **GAP-02 (high)** 19 restricted-mobile scenarios pure-only; `sandboxWalkthrough` not imported by the runtime.
- **GAP-03 (high)** 24 owner/editor/viewer capability scenarios pure-only.
- **GAP-04 (high)** shared grants absent from the 68-scenario catalog.
- **GAP-05 (high)** autopilot absent from catalog; direct prompt INSERT path; no boundary test.
- **GAP-06/07 (medium)** night shift/schedule and lifecycle absent from catalog.
- **GAP-08 (medium)** `session.expired_mid_run` is only a next-route 401, not an in-flight claim-time block.
- **GAP-09 (medium)** runtime does not emit the catalog reason vocabulary; this is intent-level traceability, not a scenario-id-labelled runtime rehearsal result.
- **GAP-10 (medium)** `permissionRehearsal` is not imported by the runtime; no scenario-id binding.
- **GAP-11 (medium)** opt-in Chromium E2E files were not run and are not live evidence.
- **GAP-12 (high)** base 945f81d is 6 commits behind main; results stale for main.

### Notable `partial` rows (22)

- `session.expired_mid_run.deny` — expired session → 401 on next data route; no in-flight/queued claim test.
- `provider.unavailable.deny` — routing blocked/wait blocker codes (`strict_model_not_found`, `temporary_failure`, `spend_cap`); no `no_eligible_route` token in runtime.
- `policy.retry.*` / `policy.fallback.*` — model/region/budget/eligible variants are partial: the exact per-policy retry/fallback denial is not asserted (privacy direct via egress retry/fallback sink tests).
- `effect.background_write_blocked.deny` — deny-at-claim makes no worker call + background OFF default; no zero `backgroundWrites` counter assertion.
- `role.*.external.*`, `restricted-mobile.view_restricted.allow`, the 8 `role.restricted-mobile.<capability>.deny` — pure role tests exercise adjacent permission/step policies, not the exact labeled capability.

---

## 6. Evidence that exists outside this base (read, NOT counted)

- **w374** `swarm/v7-p003-runtime-permission-matrix` @ `1d85169` (base `15de615`):
  `apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js`,
  `docs/implementation/workstreams/v7-p003-runtime-permission-matrix.md`,
  `reports/evidence/v7-p003-runtime-permission-matrix-2026-12-23.json`.
  Independent FIXTURE_TESTED permission matrix: 10 tests → **9 pass / 1 fail**:
  **W374-D1 High** (direct `/api/v1/execute` bypassed the active global stop/pause barrier),
  **W374-F2 Medium** (execute-deny blocks permission admin), W374-O1/O2/O3.
  **Not an ancestor of base 945f81d → excluded from evidenceIndex, scenarios and all counts.**
- **`main` has advanced 6 commits** after base: `1d85169` (w374 test), `fa22e04` (w377 fix),
  `91b8b6a` (merge w377: direct-execute unified spending + stop-control admission; fixes W370-F1/F2 and
  W374-D1), `a5bafd4` (w378 release validation), `d11033e` (merge w374 permission matrix),
  `3c1b20a` (merge w378). Not present at base; results are stale for main → re-audit after integration.

---

## 7. Verification

| Check | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r04-scenario-evidence-traceability.test.js` | **9 tests · 9 pass · 0 fail · 0 skipped** (exit 0, ~0.15 s) |
| `node --test --test-reporter=spec packages/shall-product/test/permissionRehearsal.test.js` | baseline **19 pass · 0 fail** (unchanged) |
| `npm test` (repo root, full suite) | **26 workspaces · 3811 tests · 3749 pass · 1 fail · 61 skipped · 0 cancelled** (exit 1 — one transient failure, see below) |
| isolated rerun of the failing file | `v7-p001-integration.test.js` **4 pass · 0 fail** (exit 0, ~62 s) |
| `npm run secret-scan` | **passed: 1679 tracked text files, 0 findings** (current tree, includes the 3 NEW files; exit 0) |

**Transient full-suite failure (honest record).** One test failed in the full run:
`apps/local-runtime/test/v7-p001-integration.test.js` →
`V7.1 P0-05: integration queue state, token and an interrupted integrating claim survive a DB restart; the same writer token resumes the disposable worktree/checks exactly once and delivers the verified ref`
with `callback failed: {"error":"Google sign-in could not be completed","code":"auth/token-exchange-failed"} 502 !== 302`
(loopback IdP token exchange under load). The file passes **4/4 standalone** on the unchanged tree; it is
unrelated to this audit's three new files (the new traceability test passed inside the full run). No
permissionRehearsal or traceability assertion failed. Recorded honestly, not claimed as a clean full run.

---

## 8. Honest limits

- **Audit only.** No source, package, migration, UI or existing test was edited. The three NEW files are
  the whole scope. This audit does not merge, rebase, push, or authorize any live test.
- **Intent-level mapping is a review judgment.** Runtime tests are not parameterised by R04 scenario id
  and `permissionRehearsal` is not imported by the runtime. `direct`/`partial` is a reviewer label, not a
  machine-checked verdict.
- **The matrix test checks arithmetic/references/determinism, not the cited runtime behaviour.** It
  re-opens each cited test file and asserts the literal test title exists, but does not re-execute those
  tests; counts of runtime tests only reflect what this audit read, not a fresh run at this base.
- **`runtime_fixture` is NOT a pass.** All 68 scenarios remain `liveRequired: true`, `livePassed: false`.
  R04 live qualification remains **0/68**; no scoped authorization was issued.
- **Anchored to base 945f81d.** Main has advanced 6 commits; re-audit on the integrated candidate.
- **w340/w353/w361 evidence** is synthetic fixture/harness evidence from their own bases, not live
  qualification. **w374** is excluded from counts because it is not an ancestor of this base.
- **No claim about defaults.** Most fixture evidence runs with opt-in enforcement flags ON; the default
  is OFF (`SHALL_V7_EXECUTION_POLICY`, `SHALL_V7_EGRESS_ENFORCEMENT`, `SHALL_V7_BOUNDARY_FACADE`).

---

## 9. Determinism

`matrixDigest` is `sha256:<hex>` over canonical JSON (recursively sorted keys) of the matrix without the
`matrixDigest` field. The test recomputes it, re-parses the file twice, and asserts no wall-clock
timestamps are embedded. The matrix contains no volatile values (only the fixed date `2026-12-23`,
pinned base SHA `945f81d…` and the observed main tip). Regenerating the same rows produces the same
digest.

### Post-run verification record

| Check | Result |
|---|---|
| focused traceability test | **9 pass / 0 fail** (exit 0) |
| baseline `permissionRehearsal.test.js` | **19 pass / 0 fail** |
| full `npm test` | **26 workspaces · 3811 tests · 3749 pass · 1 fail · 61 skipped · 0 cancelled** (exit 1) |
| isolated rerun `v7-p001-integration.test.js` | **4 pass / 0 fail** (exit 0) |
| `npm run secret-scan` | **1679 tracked text files · 0 findings** (exit 0) |

Full-suite failure detail: `apps/local-runtime/test/v7-p001-integration.test.js` — V7.1 P0-05 integration
queue restart test — `auth/token-exchange-failed` 502 !== 302 (loopback sign-in). It passed 4/4 on an
isolated rerun. This is a transient failure unrelated to the audit; the new traceability test passed
inside the full run. No source change was made to address it (out of scope).

Commands:

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-r04-scenario-evidence-traceability.test.js
node --test --test-reporter=spec packages/shall-product/test/permissionRehearsal.test.js
npm test
node --test --test-reporter=spec apps/local-runtime/test/v7-p001-integration.test.js
npm run secret-scan
```
