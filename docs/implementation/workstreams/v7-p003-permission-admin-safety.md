# V7.1 P0-03 W374-F2 + W374-O3 — permission-admin safety actions and injected clock

**Status:** **FIXTURE_TESTED** — W374-F2 and W374-O3 fixed in the scoped runtime files. New safety test
4/4, updated W374 matrix 10/10, updated boundary tests 10/10 and 22/22.
**Task:** `SW-513 / P0-05 / W374-F2 / W374-O3` · **Branch:** `swarm/v7-p003-permission-admin-safety-actions`
**Base:** `139107d5` · **Worktree:** `.worktrees/worker-513-permission-admin`
**As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · **Platform:** darwin arm64

This document supersedes the W374-F2 and W374-O3 findings in
`docs/implementation/workstreams/v7-p003-runtime-permission-matrix.md`. That file is a historical
validation report and is intentionally left unchanged; its D1 contract test is already green on this
base (the D1 fix landed in later commits). W374-F2 and W374-O3 are fixed here and the two old
characterization probes were updated to their fixed contract.

## 1. Result

- **W374-F2 fixed.** With the ONE execution boundary facade ON and an active workspace
  `effect:'deny', action:'execute'` policy rule, the owner can still **revoke a V6 Full Admin grant**,
  **revoke-all** and **reject** a pending manual proposal. **Grant creation** and the
  **proposal approve_once / execute direction** remain gated (`403 policy_denied`). Auth and
  ownership are unchanged: signed-out is 401, a verified non-owner is 403 on the grant routes and
  404 on another user's proposal, and no state changes.
- **W374-O3 fixed.** `PermissionService` is constructed with the injected app clock
  (`v7NowFn`), so a 60s V6 grant and a 1h manual proposal expire at the exact injected-clock
  boundary instead of on the wall clock. With no injected `v7Now` the clock is `Date.now()`, exactly
  the old behaviour.
- **Facade OFF unchanged.** Without the boundary facade the same permission-admin flows behave as
  before and write **zero** `v7.boundary.sink` audit rows;
  `apps/local-runtime/src/app.js` remains exactly **16,276 lines** (five tests assert that exact
  count).

## 2. Files in this change

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **MINIMAL** — inject `v7NowFn` into `PermissionService`; W374-F2 exemption decision on the three permission-admin routes. Still exactly 16,276 lines. |
| `apps/local-runtime/src/v7PermissionAdminWiring.js` | **NEW** — pure classification: which permission-admin actions/decisions are safety-reducing. |
| `apps/local-runtime/test/v7-p003-permission-admin-safety.test.js` | **NEW** — 4 tests: pure classification, F2 facade ON + unauth/non-owner, O3 fixed clock, facade OFF unchanged. |
| `apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` | **MINIMAL** — tests 9/10 rewritten from GAP OBSERVATION to FIXED W374-F2 / FIXED W374-O3; two stale wall-clock comments in tests 2/4 updated. |
| `apps/local-runtime/test/v7-boundary-sink-coverage.test.js` | **MINIMAL** — §3 permission-admin deny assertions updated to the fixed contract (revoke/revoke-all now succeed under execute-deny; grant create + approve_once stay denied). |
| `apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **MINIMAL** — S3 permission-admin deny assertion for revoke-all updated to the fixed contract. |
| `docs/implementation/workstreams/v7-p003-permission-admin-safety.md` | **NEW** — this document. |

**Not touched:** `boundarySinks.js`, egress, `executionBoundaryFacade.js`, `executionPolicyRuntime.js`,
`packages/shall-product/src/permissions.js`, v3-client, help/UI files, package/lock files, migrations,
shared evidence. No v3-client or boundarySinks behaviour was changed.

## 3. W374-F2 — design and why it is safe

The shared boundary sink gate synthesises a prompt row with `mode:'execute'` for every owner sink, so
`boundarySinks.gate` evaluates every permission-admin kind as execution action `execute`. That is
why a workspace execute-deny rule also denied grant revoke / revoke-all / proposal reject. The gate
input has no action override and `boundarySinks.js` was out of scope.

`app.js` now treats the gate decision as follows:

| Route | Gate call | Gate deny blocks? |
|---|---|---|
| `POST /api/v1/permissions/grants` (create) | unchanged | **YES** — unchanged `return v7SinkBlocked(c, gate)` |
| `POST /api/v1/permissions/grants/:id/revoke` | still called (still audited) | **NO** — W374-F2 safety-reducing exemption |
| `POST /api/v1/permissions/revoke-all` | still called (still audited) | **NO** — W374-F2 safety-reducing exemption |
| `POST /api/v1/permission-proposals/:id/decide` `approve_once`/`approved` | unchanged | **YES** — unchanged |
| `POST /api/v1/permission-proposals/:id/decide` `reject`/`rejected` | still called (still audited) | **NO** — W374-F2 safety-reducing exemption |
| `POST /api/v1/permission-proposals/:id/decide` missing/null (route default `reject`) | still called (still audited) | **NO** — the route's default decision is reject |
| `POST /api/v1/permission-proposals/:id/decide` any unknown decision | unchanged | **YES** — remains gated (fail closed; PermissionService would also reject it) |

The single classification lives in **`apps/local-runtime/src/v7PermissionAdminWiring.js`**:
`isSafetyReducingPermissionAdmin(action)` is true only for `grant_revoke`, `revoke_all` and
`proposal_reject`, and `proposalDecisionRequiresSinkGate(decision)` is false only for
`reject`, `rejected`, and the route default (missing/null). `app.js` changes only the proposal route
condition (`if (!gate.allowed && proposalDecisionRequiresSinkGate(body.decision)) return
v7SinkBlocked(c, gate);`); grant revoke / revoke-all no longer return the blocked response.

**Auth/ownership/step-up preserved:** no auth code changed. The routes stay on the existing
instance-owner-only auth fallthrough (signed-out 401, verified non-owner 403), the proposal route
keeps its owner/proposal-owner check (non-owner on another user's proposal 404) and
`authzRequire(..., 'approve')`, and `PermissionService.revokeGrant`/`decideProposal` still check the
user id. These permission-admin routes had no separate step-up challenge before this change and none
was added or removed. The `v7BoundaryFacadeOn` switch still gates every branch: with the facade OFF
there is no permission-admin code path change at all.

**Honest audit semantics (intentional W374-F2 design):** the gate is still evaluated and writes its
`v7.boundary.sink` audit row. Under an execute-deny rule that row is
`{ allowed:false, decision:'deny', code:'policy_denied' }` for all three exempted kinds, even though
the HTTP route then succeeds. The row records the **gate's policy decision**, not the effective
outcome; the actual effect is recorded by the permission audit (`permission_events`:
`grant_revoked`, `manual_proposal_rejected`). Do not read a permission-admin sink deny row as proof
that revocation/rejection failed. This was chosen so the default allow-audit rows stay intact and
the existing gate contract/`boundarySinks.js` is untouched. If a future change gives
`boundarySinks.gate` a governance action override, the exemption should move into that evaluation
and stop overriding a deny result.

## 4. W374-O3 — design

`app.js` now declares the one runtime-clock function **before** `PermissionService` is constructed
and removes its later duplicate declaration:

```js
const v7NowFn = typeof v7Now === 'function' ? v7Now : () => Date.now();
const permissions = new PermissionService(db, { now: () => new Date(v7NowFn()) });
```

No PermissionService source change: its constructor already accepts `{ now }` and uses it for
status, createdAt/expiresAt, revokedAt/decidedAt/consumedAt and permission event timestamps. Policy
and egress runtimes already use `v7NowFn`; all permission TTLs now share the same injected clock.
Without `v7Now` injected, `v7NowFn` is `Date.now` (old behaviour).

Verified exact boundaries in the new test: at `BASE + 59,999` the 60s grant is still active and the
1h proposal pending; at `BASE + 60,000` the grant is gone from active grants while the proposal is
still pending; at `BASE + 3,600,000` the proposal state is `expired` and approve_once is 400
`expired`. The grant/proposal `createdAt`/`expiresAt` equal the injected-clock instants.

## 5. Tests and evidence

All commands run from the worktree on Node v24.15.0. Temp SQLite file through all 67 migrations +
temp dataDir; gated loopback test IdP owner + verified non-owner; fixed injected clock; fake local
model/agent; real HTTP routes; no real provider/network/model/owner data/secret.

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p003-permission-admin-safety.test.js` | **4 tests · 4 pass · 0 fail** — pure classification; F2 facade ON with execute-deny (owner revoke/revoke-all/reject/default-reject succeed; grant create + approve_once + unknown decision still 403; signed-out 401 / non-owner 403/404 with no state change; allow-direction gate restored after rule revoke); O3 exact boundaries; facade OFF unchanged with zero boundary audit rows. ~12.4 s |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` | **10 tests · 10 pass · 0 fail** (previously 9 pass / 1 fail for the now-fixed D1 contract test). Tests 9/10 now assert fixed W374-F2 / W374-O3. ~31.5 s |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-sink-coverage.test.js` | **10 tests · 10 pass · 0 fail** — §3 updated: execute-deny still blocks approve_once + grant creation; revoke / revoke-all now 200 and remove the active grants; after rule revoke grant creation and approve once again. ~34.9 s |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-independent-validation.test.js` | **22 tests · 22 pass · 0 fail** — S3 updated: revoke-all now 200 with the grant revoked; all other S3 deny families unchanged. ~74.3 s |
| `node --test ... v6-permissions + the five app.js 16,276-line-budget tests` | **38 tests · 38 pass · 0 fail** — includes the exact-line-count guards. ~18.8 s |
| Full repository suite / secret scan | see §6 below |

### Superseded old assertions (only these were updated)

- `v7-boundary-sink-coverage.test.js` §3: old `403 policy_denied` expectations for
  `permissions/grants/:id/revoke` and `permissions/revoke-all` were replaced by `200` + revoked
  grant assertions; a second active grant was seeded before the rule so revoke-all still proves
  `revoked:1`; a new grant is created after the rule is revoked before the restored revoke-all.
  Grant create + approve_once denials and their `v7.boundary.sink` deny audit rows are unchanged.
- `v7-boundary-independent-validation.test.js` S3: the `permission_revoke_all` sink-blocked
  assertion was replaced by `200` + `revoked:1` + seeded grant no longer active. All other S3 deny
  families and their audit assertions are unchanged. S2's default allow-audit row for
  `permission_revoke_all` still passes because the gate is still called.
- `v7-p003-runtime-permission-matrix.test.js` tests 9/10: rewritten from gap characterization to
  fixed contract (plus the new non-blocking gate-audit evidence and exact-clock boundaries). Two
  comments in tests 2/4 that said "PermissionService uses its own Date" were corrected; their
  expiry assertions still pass unchanged.

## 6. Full suite and limits

- **Full repository suite:**
  `TMPDIR=$(mktemp -d /tmp/w513-full.XXXXXX) npm test` → **exit 1 — 26 workspace summaries,
  4665 tests / 4584 pass / 4 fail / 77 skipped**. The 4 failures are **not** functional permission
  failures and are outside this branch's approved scope:
  1. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` ("main-generated evidence must be
     checked on that main branch") — asserts the checkout branch is `main`; this worktree is the
     required `swarm/v7-p003-permission-admin-safety-actions` branch. Green when merged to main.
  2-4. Three evidence tests (`v10-r05-additional-fault-evidence.test.js`,
     `v10-r05-evidence-chain-validation.test.js`, `v10-r05-watchdog-quota-validation.test.js`)
     compare `apps/local-runtime/src/app.js` bytes/SHA-256 with pins recorded by the historical
     SW-417/W434/W436/W480/W496 evidence JSONs (`expected 999,014 bytes, actual 998,704 bytes`).
     Any app.js edit invalidates those pins; the standard fix is the SW-496-style fingerprint
     re-pin (4 evidence JSON `fingerprintRefresh*` blocks + their 4 owning tests/docs). It was not
     authorised for this task and was **not** done here; the integrator/next refresh task owns it.
     The other local-runtime tests — including the updated boundary tests and the new safety
     test — are green in the same run (local-runtime: 2542 tests / 2463 pass / 4 fail / 75 skipped).
  The full run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it
  was restored with `git checkout --` and is not in this change.
- **Secret scan:** `node scripts/secret-scan.mjs` → **passed: 2006 tracked text files, 0 findings**
  (includes the new untracked source/test/doc files; current tree only).
- **Limits:** (1) the gate deny row is still emitted but non-blocking for the three exempted actions
  (see §3) — this is the deliberate minimal fix without editing `boundarySinks.js`; (2) W374-O3
  changes the injected clock for **all** `PermissionService` timestamps; the full suite is the
  evidence that this does not break existing wall-clock assumptions; (3) no v3-client/UI/help copy
  changed; the UI still calls the same endpoints; (4) no real provider/network/owner data was used —
  evidence is fixture-tested only; (5) unrelated open defects (e.g. W374-O1 egress approvals not
  consume-once) are not in this task and remain as documented in the matrix report.
