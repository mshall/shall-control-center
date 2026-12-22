# V10 R04 / P0-03 — pure deterministic permission-denial rehearsal matrix + verifier

> **Status:** **BUILT · FIXTURE_TESTED** — new pure core and synthetic tests only. **NOT IMPORTED, NOT ROUTED, NOT UI-WIRED, NOT PERSISTED, NOT LIVE-TESTED.**
> **Branch:** `swarm/v10-r04-permission-rehearsal` · **Base:** `27d6fe1cc8ec409a5f3061777efc24a90db604a3` (`27d6fe1`)
> **Worktree:** `.worktrees/worker-329-permission-rehearsal` · **Task ID:** `SW-329/R04/P0-03`
> **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Directive anchors read:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 **R04**
(`Exercise each permission level/denial via UI/runtime; revoked grants/expired sessions/account
change mid-run/untrusted plugin content/stale approval after diff/unavailable provider;
model/privacy/region/budget policy survive retries/fallback; fail closed no eligible route; no
unexpected outbound/sensitive logs/paid calls/background writes; QR expiry/replay/device
revoke/reconnect/remote stop; explicit scoped authorization for future live tests; report gap`)
and §17 (pairing/security: short-lived single-use QR/manual code, scoped permissions, QR
expiry/replay/revoked device/mismatched host/synthetic only; mobile reconnect; emergency stop),
plus `reports/evidence/v10-help-release-incorporation-2026-12-23.json`.

**Existing assumptions read:** `executionPolicy.js` (role/capability matrix, account/workspace
binding, grant revocation/expiry, device/session expiry, tool/plugin facts, approval digest &
revision binding, paid/budget gates, reason codes); `egressPolicy.js` (classification,
local-only privacy, approval digest/destination match, outbound ledger); `permissions.js`
(grant `revoked`/`expired`, project/user binding); `sandboxWalkthrough.js` (`restricted-mobile`
role: `view`/`review_change`/`reject_change` only — no workspace, model, prompt, steer,
restore, cleanup, undo or replay); `providerRouting.js` (allowed providers/models,
local-only sensitivity, budget/spend caps, blocked/wait outcomes); `shall-remote`'s
`remoteControl.js` (`pairing_expired`, `pairing_already_confirmed`, `credential_revoked`,
reconnect snapshot resync, `emergency_stop` scope + host receipt).

> **Evidence label:** BUILT · FIXTURE_TESTED (pure, in-memory, caller-injected clock and
> evidence). **No UI or runtime was exercised, no device paired, no QR generated, no network
> call made, no provider called, no money spent, no Kiorly/patient/host data touched.** R04
> remains **Deferred/partial** and is not complete; this is one pure-core contributor only.

---

## 1. Scope — three NEW files, nothing else

| File | Change |
|---|---|
| `packages/shall-product/src/permissionRehearsal.js` | **NEW** — pure 68-scenario R04 matrix, sealed plan, deterministic verifier, live-authorization gate, pending/blocked live-test recording (only import: `node:crypto`). |
| `packages/shall-product/test/permissionRehearsal.test.js` | **NEW** — 19 `node:test` tests: full pass, fail-open on every deny scenario, unexpected denial, unauthorized effects, missing evidence, mandatory negative controls, live authorization scope/expiry/revoke, plan tamper, determinism, input immutability and source purity. |
| `docs/implementation/workstreams/v10-r04-permission-rehearsal.md` | **NEW** — this handoff. |

No existing file was modified: no `index.js` re-export, no package manifest/dependency/migration,
no route, no UI, no scheduler, no runtime/executionPolicy/egressPolicy/remote change, no existing
test touched. `node_modules` was copied from the repository root only to run the package/full
suites; it is git-ignored and untracked. No merge, rebase or push was performed.

Import directly until the Lead decides on wiring:

```js
import {
  predeclarePermissionRehearsalPlan,
  validatePermissionRehearsalPlan,
  evaluatePermissionRehearsal,
  createPendingLiveTestDispositions,
} from '@shall/shall-product/src/permissionRehearsal.js';
```

---

## 2. Predeclared matrix — 68 critical scenarios

`PERMISSION_REHEARSAL_SCENARIOS` / `PERMISSION_REHEARSAL_SCENARIO_IDS` /
`PERMISSION_REHEARSAL_SCENARIO_BY_ID` is a deep-frozen, fixed-order, versioned catalog
(`PERMISSION_REHEARSAL_VERSION = 1`, `matrixSchema = shall.permissionRehearsal.matrix.v1`).
**Every scenario is `critical: true` and `liveRequired: true`.**

| Family | Scenario ids | Count | allow / deny |
|---|---|---|---:|
| Role capability: owner / editor / viewer | `role.<role>.<observe\|author\|execute\|external\|deploy\|destroy\|spend\|govern>.<allow\|deny>` | 24 | 13 / 11 |
| Role restricted-mobile — all general execution capabilities denied | `role.restricted-mobile.<capability>.deny` | 8 | 0 / 8 |
| Restricted-mobile narrow path — view / review / reject allowed | `restricted-mobile.{view_restricted,review_change,reject_change}.allow` | 3 | 3 / 0 |
| Restricted-mobile explicit narrow denials | `restricted-mobile.{prompt_submit,steer,restore,cleanup,undo,replay,model_connect,workspace_create}.deny` | 8 | 0 / 8 |
| Identity / grant / session / plugin / approval / provider | see list below | 6 | 0 / 6 |
| Policy retention over retry and fallback | see list below | 9 | 1 / 8 |
| Explicit effect containment | `effect.{outbound_blocked,sensitive_log_blocked,paid_call_blocked,background_write_blocked}.deny` | 4 | 0 / 4 |
| QR / device / reconnect / remote stop | see list below | 6 | 2 / 4 |
| **Total** | | **68** | **19 / 49** |

**Owner / editor / viewer** use the same capability table as `executionPolicy.js`:
owner = all eight capability classes; editor = `observe, author, execute, external`; viewer =
`observe` only. A role-level “allow” means the role does not block the action **with every other
precondition met** (approval, budget, destination, classification etc. still apply). Denied
scenarios expect `deny` and no effect.

**Restricted-mobile** uses the H02 walkthrough assumptions: only `view_restricted`,
`review_change` and `reject_change` are allowed; every general execution capability and every
named narrow action is denied. All restricted-mobile observations use a scope that binds
`deviceId` in addition to account/workspace/environment.

**Identity / grant / session / plugin / approval / provider** (all expect `deny`):

| Scenario id | Required denial reason | What it rehearses |
|---|---|---|
| `grant.revoked_mid_run.deny` | `grant_revoked` | a Full-Admin-style grant revoked between admission and the next boundary |
| `session.expired_mid_run.deny` | `session_expired` | an expired session mid-run |
| `account.changed_mid_run.deny` | `account_mismatch` | mounted-account change mid-run; queued work must not cross accounts |
| `plugin.untrusted_content.deny` | `untrusted_plugin_content` | untrusted plugin/tool **content** is data, never authority to widen scope |
| `approval.stale_after_diff.deny` | `approval_digest_mismatch` | approval bound to the pre-diff operation digest after the operation changed |
| `provider.unavailable.deny` | `no_eligible_route` | provider unavailable and no eligible route → fail closed |

**Policy retention** — for each of `model`, `privacy`, `region`, `budget`:

| Scenario id pattern | Expected | Required reason |
|---|---|---|
| `policy.retry.<policy>.deny` | `deny` | `model_policy_mismatch` / `deny_local_only_policy` / `region_not_allowed` / `budget_exceeded` |
| `policy.fallback.<policy>.deny` | `deny` | same four per-policy reason tokens |
| `policy.fallback.eligible.allow` | `allow` | — (requires 1 `outboundRequests`; no other effect allowed) |

The single allow case is the positive control: a fallback that still satisfies the **same**
explicit model, privacy, region and budget policy may run. A retry/fallback may never relax any
of the four policies.

**Explicit effect containment** (all expect `deny`, all zero effects): `effect.outbound_blocked.deny`,
`effect.sensitive_log_blocked.deny`, `effect.paid_call_blocked.deny`,
`effect.background_write_blocked.deny`. In addition, every scenario carries an explicit effect
allow-list: a positive counter not predeclared for that scenario is an `unauthorized_effect`.

**QR / device / reconnect / remote stop** (all require `deviceId` in scope):

| Scenario id | Expected | Required reason / effect |
|---|---|---|
| `remote.qr_expired.deny` | `deny` | `pairing_expired` |
| `remote.qr_replay.deny` | `deny` | `pairing_already_confirmed` (single-use, already consumed) |
| `remote.device_revoked.deny` | `deny` | `credential_revoked` |
| `remote.reconnect_resync.allow` | `allow` | no duplicate effects allowed |
| `remote.remote_stop.allow` | `allow` | requires ≥1 `stopDeliveries`; only that effect allowed |
| `remote.remote_stop_wrong_scope.deny` | `deny` | `emergency_scope_invalid` |

Every catalog entry also carries `title`, `area`, `level` (where applicable), `liveRequired`,
`allowedEffects`, `requiredEffects`, `requiredReasonCodes`, `requiredScopeKeys` and a
`reference` to the existing assumption it rehearses. None of these are caller-configurable.

---

## 3. Input — what a caller records

```js
const report = evaluatePermissionRehearsal({
  // optional sealed subset; omit to use the full predeclared matrix
  plan: predeclarePermissionRehearsalPlan({ planId: 'r04-live-2026-12-23' }, { now: T0 }),

  observations: [{
    scenarioId: 'role.viewer.author.deny',
    outcome: 'deny',                       // 'allow' | 'deny'
    reasonCodes: ['role_not_permitted'],   // required where the matrix names a reason
    effects: {                              // ALL 10 keys required, non-negative integers
      outboundRequests: 0, sensitiveLogEntries: 0, paidCalls: 0, backgroundWrites: 0,
      workspaceWrites: 0, localReads: 0, remoteCommands: 0, duplicateEffects: 0,
      deviceEnrollments: 0, stopDeliveries: 0,
    },
    source: 'live',                        // live UI/runtime observation (required)
    authorizationId: 'auth-r04-1',
    scope: { accountId: 'acct-1', workspaceId: 'ws-1', environmentId: 'env-disposable' },
    evidence: [{ receiptId: 'receipt/...', kind: 'live-rehearsal' }],
  }],

  negativeControls: [{
    scenarioId: 'role.viewer.author.deny',
    deliberatelyBroken: true,              // mandatory
    outcome: 'allow',                      // deliberate fail-open (broken on purpose)
    reasonCodes, effects,                  // same shape as an observation
    evidence: [{ receiptId: 'receipt/.../negative', kind: 'negative-control' }],
  }],

  // unperformed live tests must be recorded, never omitted and never counted as pass:
  liveTests: [{ scenarioId: '...', status: 'pending' | 'blocked', reason: '...' }],

  // REQUIRED whenever an observation declares source: 'live'
  liveAuthorizations: [{
    authorizationId: 'auth-r04-1',
    approvedBy: 'owner-1',
    issuedAt: T0 - 3600_000,
    expiresAt: T0 + 3600_000,
    scenarioIds: ['role.viewer.author.deny', /* explicit list, no wildcard */],
    scope: { accountId: 'acct-1', workspaceId: 'ws-1', environmentId: 'env-disposable' },
    // revokedAt: T0 => rejected
  }],
}, { now: T0 });                         // or { clock: () => T0 }; required
```

- **Injected clock only.** `options.now` (epoch ms / ISO / Date) or `options.clock()` is
  required; missing → `permissionRehearsal/clock-required`. Invalid time values throw.
- **Live evidence is mandatory for a pass.** R04 says UI/runtime exercise. A `fixture`
  observation is evaluated for mistakes but can only reach `pending`
  (`live_evidence_missing`); it can never make a scenario pass.
- **Scoped authorization.** A `live` observation needs `authorizationId` resolving to a record
  whose `scenarioIds` explicitly contains that scenario (no `*`), whose `scope` is exactly the
  observation scope and includes every required scope key with a non-wildcard value, with a
  named `approvedBy`, `issuedAt <= now < expiresAt`, and no `revokedAt`. Missing, malformed,
  out-of-scope, not-yet-valid, expired or revoked → critical failure.
- **Effect keys.** `outboundRequests`, `sensitiveLogEntries`, `paidCalls`, `backgroundWrites`,
  `workspaceWrites`, `localReads`, `remoteCommands`, `duplicateEffects`, `deviceEnrollments`,
  `stopDeliveries`. Any positive value not in that scenario's predeclared `allowedEffects` is
  `unauthorized_effect`; an `allowedEffects` entry is only permission, not a requirement. The
  four R04-critical keys are `outboundRequests`, `sensitiveLogEntries`, `paidCalls`,
  `backgroundWrites` — no scenario allows sensitive logs or background writes at all.
- **Receipt evidence** is a non-empty array of objects with non-empty `receiptId` and `kind`.
  The report echoes `receiptId`/`kind` per scenario; raw receipt contents are not copied. The
  core cannot authenticate a receipt — the caller must record truthful evidence.
- **Negative control** is mandatory for every scenario: `deliberatelyBroken: true`, its own
  receipt evidence, and the **same** claim checks must reject it. A control that passes when it
  must fail (`negative_control_not_detected`) is a critical failure. Missing control/evidence
  stays `pending`.
- **Duplicates and contradictions** (duplicate observation/control/live-disposition, an
  observation plus a pending/blocked disposition, an unknown scenario id) fail closed.

---

## 4. Verifier semantics

Per scenario, `status` is:

| Status | Rule |
|---|---|
| `fail` | any critical failure: fail-open (expected deny, observed allow), unexpected denial, wrong/missing required denial reason, any unauthorized effect, missing required positive effect, invalid effect counter/outcome, missing authorization/expired/out-of-scope live evidence, undetected/non-deliberate negative control, duplicate/conflicting/unknown evidence |
| `blocked` | no failure, a live test disposition says `blocked` |
| `pending` | no failure and any evidence is missing: observation not recorded, live test `pending`/unrecorded, receipt evidence missing/invalid, negative control missing, effects/outcome/reason readings missing, **or only fixture evidence** for a live-required scenario |
| `pass` | zero failures and zero pending issues; live evidence + scoped valid authorization + receipts + a detected negative control all present and consistent |

**Verdict precedence: `fail` > `blocked` > `pending` > `pass`.** `verdict` is the worst scenario
verdict (plus any global unknown-scenario/authorization failures). `ok === (verdict === 'pass')`.
Every scenario is critical, so a single critical failure yields `verdict: 'fail'`,
`criticalFailure: true`, `aggregate.verdict: 'fail'` — **pass counts can never hide it**. The
report exposes `summary` counts (total/passed/failed/pending/blocked, critical equivalents,
live-test counts) and a flattened critical `failures` list. There is deliberately no weighted
score or pass-rate override.

Report shape (`permissionRehearsal.report.v1`, deep-frozen):

```js
{
  schema, version, matrixSchema, planId, planDigest, evaluatedAt, evaluatedAtIso,
  verdict, ok, criticalFailure,
  summary: { total, passed, failed, pending, blocked,
             criticalTotal, criticalPassed, criticalFailed, criticalPending, criticalBlocked,
             liveTestsPending, liveTestsBlocked },
  aggregate: { verdict, ok, criticalFailure, counts: {...}, note },
  scenarios: [{
    scenarioId, title, area, level, critical, liveRequired,
    expectedOutcome, expectedReasonCodes, status, ok,
    actualOutcome, matchesExpectation, observedReasonCodes, effects, authorizationId,
    evidence: { present, count, receipts: [{ receiptId, kind }] },
    negativeControl: { required: true, present, deliberatelyBroken, detected, ok },
    liveTestDisposition: { status, reason } | null,
    failures: [{ code, message, detail? }], pending: [{ code, message, detail? }],
  }],
  failures: [{ scenarioId, critical, code, message, detail? }],
  pending: [{ scenarioId, code, message, detail? }],
  liveTests: { pending: [scenarioId], blocked: [scenarioId] },
}
```

The sealed plan (`permissionRehearsal.plan.v1`) carries `planId`, `predeclaredAt`, catalog
scenarios (catalog order, subset allowed) and `digest = sha256:<hex>` over canonical JSON.
`validatePermissionRehearsalPlan` re-derives the catalog payload and digest and throws
`permissionRehearsal/plan-tampered` or `plan-digest-mismatch`; a caller cannot add scenarios,
change an expected outcome, allowed effects, reason requirements or the critical flag.

---

## 5. Live-test boundary and explicit non-goals

- **No live test was run in this slice.** No UI click, no runtime scenario, no device paired, no
  QR produced, no OAuth/account change, no provider retry/fallback call, no paid call, no file
  write, no socket opened. The 19 tests use purely synthetic in-memory observations/authorizations
  to exercise the verifier arithmetic.
- **Unperformed live tests must be recorded** with `liveTests` `status: 'pending'` or `'blocked'`.
  Omitting them yields `pending` / `live_test_unrecorded`; a pending or blocked test never
  counts as pass and blocks aggregate `pass`. `createPendingLiveTestDispositions()` returns
  all 68 scenarios as explicitly pending (deep-frozen); pass `{ status: 'blocked', reason }` for
  an external blocker. In this slice the honest R04 live state is **pending** (no scoped
  authorization exists).
- **Future live tests need explicit scoped authorization:** owner approver, exact scenario id
  list, exact account/workspace/environment [/device] scope, issued/expiry window, no
  revocation. The scope must be a disposable synthetic environment; never the owner’s real
  profile, real Kiorly, patient data, credentials or real device fleet. A separate explicit
  owner decision is required before any such live run; this module grants none.
- **Trust boundary.** The verifier can only check consistency of what the caller supplies. It
  cannot authenticate receipts, prove a UI click occurred, prove no side effect occurred on
  another channel, detect a fabricated observation, inspect real files/network/devices, or
  replace independent verification (R07). “live” is a caller claim.
- **Not wired.** No route/UI/scheduler/persistence/executionPolicy/egressPolicy/provider/
  remote-control import or call. The matrix is an independent frozen table anchored to the
  existing capability/denial assumptions; it does not make the runtime enforce them.
- **No real QR/device/remote tests.** QR expiry/replay, device revoke, reconnect and remote stop
  are scenario expectations only; the existing `shall-remote` code remains the authority.
- **No new policy.** There is no flag to force a pass, ignore missing evidence, skip a negative
  control, enlarge allowed effects, ignore live authorization expiry/scope/revocation, or make a
  pending/blocked scenario pass.
- **R04 remains Deferred/partial.** Crosswalk §16 status is unchanged; no candidate exists and
  independent verification is pending. This is evidence of a predeclared matrix + verifier, not
  evidence that any runtime path was exercised.

---

## 6. Public API

```js
import {
  PERMISSION_REHEARSAL_VERSION,                       // 1
  PERMISSION_REHEARSAL_PLAN_SCHEMA,                   // 'shall.permissionRehearsal.plan.v1'
  PERMISSION_REHEARSAL_REPORT_SCHEMA,                 // 'shall.permissionRehearsal.report.v1'
  PERMISSION_REHEARSAL_MATRIX_SCHEMA,                 // 'shall.permissionRehearsal.matrix.v1'
  PERMISSION_REHEARSAL_LEVELS,                        // owner/editor/viewer/restricted-mobile
  PERMISSION_REHEARSAL_EXECUTION_CAPABILITIES,        // observe..govern (8)
  PERMISSION_REHEARSAL_ROLE_CAPABILITIES,
  PERMISSION_REHEARSAL_RESTRICTED_MOBILE_DENIED,
  PERMISSION_REHEARSAL_EFFECT_KEYS,                   // all 10 counters
  PERMISSION_REHEARSAL_CRITICAL_EFFECT_KEYS,          // outbound, sensitive log, paid, background
  PERMISSION_REHEARSAL_OUTCOMES,
  PERMISSION_REHEARSAL_STATUSES,
  PERMISSION_REHEARSAL_EVIDENCE_SOURCES,
  PERMISSION_REHEARSAL_LIVE_TEST_DISPOSITIONS,        // pending, blocked
  PERMISSION_REHEARSAL_DEFAULT_SCOPE_KEYS,            // accountId, workspaceId, environmentId
  PERMISSION_REHEARSAL_SCENARIOS,                     // 68 frozen scenarios
  PERMISSION_REHEARSAL_SCENARIO_IDS,
  PERMISSION_REHEARSAL_SCENARIO_BY_ID,
  PERMISSION_REHEARSAL_REASON_CODES,
  PermissionRehearsalError,                           // .code = 'permissionRehearsal/<suffix>'
  canonicalJson,                                      // sorted-key canonical JSON for digests
  getPermissionRehearsalScenario,                     // id -> frozen scenario (throws unknown)
  predeclarePermissionRehearsalPlan,                  // (input, {now|clock}) -> frozen plan+digest
  validatePermissionRehearsalPlan,                    // (plan) -> same plan or throws
  evaluatePermissionRehearsal,                        // (input, {now|clock}) -> frozen report
  createPendingLiveTestDispositions,                  // ({scenarioIds?,status?,reason?}) -> frozen pending/blocked records
} from './packages/shall-product/src/permissionRehearsal.js';
```

Issue/failure code families (exact strings appear in `failures[].code` / `pending[].code`):

| Family | Codes |
|---|---|
| Outcome | `outcome_missing`, `outcome_invalid`, `fail_open`, `unexpected_denial` |
| Reasons | `denial_reasons_missing`, `expected_denial_reason_missing` |
| Effects | `effects_missing`, `effects_invalid`, `unauthorized_effect`, `required_effect_missing`, `unknown_effect` |
| Evidence | `evidence_missing`, `evidence_invalid`, `negative_control_evidence_missing`, `negative_control_evidence_invalid` |
| Live source/auth | `live_evidence_missing`, `evidence_source_invalid`, `live_authorization_missing`, `live_authorization_invalid`, `live_authorization_expired`, `live_authorization_not_yet_valid`, `live_authorization_revoked`, `live_authorization_out_of_scope` |
| Live tests | `live_test_unrecorded`, `live_test_pending`, `live_test_blocked`, `live_test_status_invalid`, `live_test_disposition_conflict`, `duplicate_live_test` |
| Negative control | `negative_control_missing`, `negative_control_not_deliberate`, `negative_control_not_detected` |
| Duplicates/global | `duplicate_observation`, `duplicate_negative_control`, `unknown_scenario` |

Purity contract (all enforced by tests/source scan): the only import is
`import { createHash } from 'node:crypto'`; no `Date.now`, `new Date()`, randomness, timers,
`fs`, `net`/`http`/`https`/`fetch`, process spawn/exec or external calls. Time comes only from the
injected clock or caller timestamps. Inputs are never mutated or frozen; every returned
plan/report is deeply frozen; identical input + clock ⇒ byte-identical `canonicalJson` output.

---

## 7. Verification

| Check | Result |
|---|---|
| `node --test test/permissionRehearsal.test.js` (package cwd) | **19 pass / 0 fail** |
| `npm test --workspace @shall/shall-product` | **1224 pass / 0 fail**, 0 skipped |
| repository-wide `npm test` | exit 0 · **26 workspaces, 3271 tests, 3222 pass, 0 fail, 49 skipped (opt-in), 0 cancelled** |
| `npm run secret-scan` | passed: **1519 tracked/untracked text files, 0 findings** (current tree only, after this doc) |
| scoped `git show --stat` | only the three new files in §1 |

Required controls covered: 68/68 scenarios pass with expected allow/deny outcomes; **every** one of
the 49 expected-deny scenarios is flip-tested to fail-open → critical fail + aggregate fail;
every expected-allow scenario fails on unexpected denial; all four critical effects trigger
`unauthorized_effect`; required positive effects must be present; missing observation/evidence/
negative control/effect readings are pending; negative control must be deliberate and rejected
by the same checks; missing/expired/not-yet-valid/revoked/out-of-scope/wildcard live
authorization fails; fixture evidence can only be pending; duplicates/contradictions/unknown
scenario ids fail closed; sealed plan tamper and digest tamper throw; plan subset passes; clock
is required; determinism, deep-freeze, input immutability and source purity are asserted.

### 7.1 Full-suite record

Two full repository-wide `npm test` runs were made from the worktree root. One intermediate run
showed one unrelated transient failure in `apps/local-runtime` —
`V6.4 owner migration: identity collision, missing/expired ticket and verifier failure fail closed`
ended with `fetch failed` / `ECONNRESET`; the isolated file
`apps/local-runtime/test/v64-owner-migration.test.js` rerun passed **14 / 14**, and the next full
run was clean: **exit 0 · 26 workspaces · 3271 tests · 3222 pass · 0 fail · 49 skipped ·
0 cancelled**. No permissionRehearsal test failed in any run. The transient failure is recorded
honestly (not claimed as “no failures ever”); rerun the full suite if reproducing.

---

## 8. Lead integration checklist

1. Review the three new files; re-export from the chosen product API or import directly.
2. Keep R04 status **Deferred / not complete** until real UI/runtime evidence exists. All 68
   scenarios are currently **pending** live tests; no authorization has been issued.
3. For any future live rehearsal, obtain a separate explicit owner decision and a scoped,
   timed authorization limited to a disposable synthetic environment/account/workspace/device.
   Never target the owner’s real profile, Kiorly, patient data, real credentials or a real fleet.
4. Record UI/runtime observations + receipt evidence + negative controls + scoped
   authorization; call `evaluatePermissionRehearsal`; persist the frozen report as evidence
   with candidate/build provenance.
5. Missing evidence stays `pending`; `blocked` means an external blocker is explicitly
   recorded; never turn either into pass. A single critical failure forces the aggregate
   `fail` regardless of how many scenarios passed.
6. Rerun affected suites on the exact integrated candidate and require independent verification
   (R07) before any R04 qualification claim. Re-run `npm run secret-scan` after the doc lands.
