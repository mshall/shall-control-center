# V7.1 P0-03 W374-F2 + W374-O3 — independent validation (SW-523)

**Status:** **INDEPENDENT_FIXTURE_TESTED — PASS**, with two non-blocking observations (INFO-1, INFO-2).
No functional, authorization or fail-closed defect found in the validated fix.
**Task:** `SW-523 / P0-05 / W374-F2 / O3 / R05` · **Timeline:** `tree-5b69afa374319480`
**Branch:** `swarm/v7-p003-permission-admin-safety-validation`
**Base:** `e43b93f4ab39480bde99d1a153b8b8545d49c447` · **Worktree:** `.worktrees/worker-523-permission-admin-audit`
**Validated fix:** `36dd795c3478f69d9ddccb90dc1540685cdc6d60` (SW-513), merged by `f3c1c5c505e1443c9e8676452d9fc158fd993ae3`
**As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 · **Platform:** darwin arm64

This is an independent re-validation of the W374-F2 / W374-O3 fix recorded in
`docs/implementation/workstreams/v7-p003-permission-admin-safety.md`. It re-derives the
contract from the route source, `v7PermissionAdminWiring.js`, `PermissionService` and a fresh
real runtime; it does **not** accept the SW-513 fixtures as evidence. **No product source,
test, doc or shared evidence file was edited.** Only the three new validation files listed in §2
are added.

## 1. Result

- **W374-F2 confirmed fixed.** With the ONE execution boundary facade ON and a workspace
  `effect:'deny', action:'execute'` rule active, the owner's safety-reducing administration
  still takes effect: **grant revoke 200 + row revoked**, **revoke-all 200 `revoked:2`**,
  **proposal reject 200 + state `rejected` + prompt `cancelled`** for explicit `reject`,
  `rejected`, missing decision, `decision:null` and a body-less request (route default
  reject). **Grant creation and the approve/execute direction stay 403 `policy_denied` with
  no effect** (`approve_once`, `approved`, unknown decision). Signed-out is **401**, a
  verified non-owner is **403/404**, and none of those attempts changes a grant, proposal,
  prompt, permission event or boundary audit row.
- **W374-O3 confirmed fixed.** `PermissionService` runs on the injected `v7Now` clock: the
  60s grant and 1h proposal are created/expire at the exact injected instants. At
  `BASE+59,999` both are active/pending; at `BASE+60,000` the 60s grant is gone while the 1h
  proposal is still pending; at `BASE+3,599,999` the proposal is pending; at `BASE+3,600,000`
  it is `expired` and `approve_once` returns **400 /expired/**. `revokedAt`, `decidedAt`,
  `createdAt`, `expiresAt` and `permission_events.createdAt` all follow the injected clock.
  The real wall clock is months after the injected `BASE` (2026-06-01 vs 2026-12-23), so any
  `Date.now()` fallback would have expired these fixtures immediately — the assertions
  discriminate.
- **Facade OFF unchanged.** With the facade OFF, the same flows succeed (including with a
  persisted execute-deny policy rule and `v7ExecutionPolicy` ON) and write **zero**
  `v7.boundary.sink` audit rows.
- **Pre-fix sensitivity.** The same validation test file run against a `139107d5` snapshot
  (pre-fix `app.js`, plus only the new classifier module so the test can import it) fails
  **3/4**: the static contract (no `v7PermissionAdminWiring` import / no injected clock at
  the construction), F2 (revoke = **403 `policy_denied`**), and O3 (`createdAt` =
  **2026-12-23T08:21:25.142Z** wall clock instead of the injected 2026-06-01 instant). The
  facade-OFF case keeps passing. This shows the test is discriminating, not tautological.

## 2. Files in this validation

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p003-permission-admin-safety-validation.test.js` | **NEW** — 4 independent tests. |
| `docs/implementation/workstreams/v7-p003-permission-admin-safety-validation.md` | **NEW** — this report. |
| `reports/evidence/v7-p003-permission-admin-safety-validation-2026-12-23.json` | **NEW** — machine-readable evidence. |

**Not touched:** `app.js`, `v7PermissionAdminWiring.js`, `boundarySinks.js`,
`packages/shall-product/src/permissions.js`, the SW-513 tests/doc, any existing test,
migrations, UI/help files, package/lock files, shared evidence. `sourceEditsByValidation: 0`.
A test-generated rewrite of any tracked file was checked with `git status` and reverted if
present (see §5).

## 3. What the independent matrix asserts

All runtime cases use a fresh temp SQLite **file** through all **67 migrations**, a temp
`dataDir`, the gated loopback test IdP (verified owner + verified non-owner), a fixed
injected clock (`BASE = 2026-06-01T00:00:00.000Z`), a fake local model/agent and the real
HTTP routes. No real provider, network, model, owner data or secret is used.

### 3.1 F2 — owner / signed-out / non-owner matrix (facade ON, execute-deny rule)

| Attempt after the deny rule is created | Result | State check |
|---|---|---|
| signed-out revoke / revoke-all / reject | **401 `auth/not-signed-in`** | no grant/proposal change, no permission event, **no boundary row** |
| verified non-owner revoke / revoke-all | **403 `authz/route-not-wired`** | same: unchanged, no boundary row |
| verified non-owner reject of the owner's proposal | **404 `authz/not-found`** | proposal/prompt unchanged, no boundary row |
| owner grant create | **403 `policy_denied`** | grant count unchanged; gate deny audit row |
| owner proposal `approve_once` / `approved` / unknown `approve_please` | **403 `policy_denied`** | proposal stays `pending`, prompt `waiting` |
| owner grant revoke | **200**, `status:'revoked'`, `revokedAt` = injected instant | SQLite `revoked_at` set; `grant_revoked` event; gate deny row |
| owner revoke-all | **200**, `revoked:2` (both remaining grants) | `activeGrants:[]`; both SQLite rows revoked; `grant_revoked` events; gate deny row |
| owner proposal `reject` | **200**, proposal `rejected`, prompt `cancelled` | SQLite state `rejected` + prompt `cancelled`; `manual_proposal_rejected` event; gate deny row |
| owner proposal `rejected` variant | **200**, `rejected` | same SQLite state/event; gate deny row |
| owner proposal `{}` (missing decision, route default reject) | **200**, `rejected` | same; gate deny row |
| owner proposal `{decision:null}` (default reject) | **200**, `rejected` | same; gate deny row |
| owner proposal with **no request body at all** (default reject) | **200**, `rejected` | same; gate deny row |
| owner lifts the deny rule, then grant create | **201** | new active grant; boundary row now `allowed:true / decision:'allow'` |
| owner lifts the deny rule, then `approve_once` | **200**, proposal `approved`, prompt `queued` | boundary row now `allowed:true / decision:'allow'` |

Positive controls before the rule (same gate, no deny): grant revoke 200 and proposal reject
200 both write `allowed:true / decision:'allow'` boundary rows. After the rule is lifted the
same create/approve calls write allow rows again — so the 403s were caused by the deny rule
and the exemption is what restores the safety-reducing actions.

**Boundary audit honesty (checked, not assumed).** Under the deny rule the test counts
**11 `v7.boundary.sink` deny rows**: 1 grant create, 3 gated proposal decisions, 1 grant
revoke, 1 revoke-all and 5 successful reject directions. The 1+1+5 = **7 rows that accompany
an HTTP 200 with a really applied state change** still say
`allowed:false, decision:'deny', code:'policy_denied'`, with `at` = the injected clock.
They are the gate's policy decision, not the route outcome; `permission_events`
(`grant_revoked`, `manual_proposal_rejected`) records the effective result separately. This
matches the documented intentional semantics in SW-513 §3. It is honest **only if read with
that documented meaning** — see INFO-1.

### 3.2 O3 — exact injected-clock boundaries (facade ON)

| Injected instant | Assertion |
|---|---|
| `BASE` | 60s grant `createdAt`/`expiresAt` = `BASE` / `BASE+60s`, `status:'active'`; 1h proposal `pending`, `createdAt`/`expiresAt` = `BASE` / `BASE+1h` (a `Date.now()` fallback would already be expired because real now is 2026-12-23) |
| `BASE+59,999` | 60s grant still in `activeGrants` as `active`; 1h proposal still `pending` |
| `BASE+60,000` | 60s grant no longer active (**expired at exactly 60,000ms**); a 3600s grant still active; 1h proposal still `pending`; revoke at this instant sets `revokedAt` = `BASE+60,000`; reject sets `decidedAt` = `BASE+60,000`; their permission events carry the same injected instant |
| `BASE+3,599,999` | 1h proposal still `pending` |
| `BASE+3,600,000` | 1h proposal `expired`; `approve_once` = **400 /expired/**; stored proposal stays `pending` (no approval), prompt stays `waiting` |

Stored `permission_grants.created_at/expires_at` and
`permission_proposals.created_at/expires_at` equal the exact injected instants; every
`permission_events.createdAt` in the F2 flow equals `BASE` and in O3 equals the injected
instant of the action. The static test also pins the single `new PermissionService(db, {
now: () => new Date(v7NowFn()) })` construction, the `v7NowFn` declaration **before** it, and
the one remaining `v7NowFn` declaration.

### 3.3 Facade OFF

With `v7BoundaryFacade:false` (and `v7ExecutionPolicy:true` plus an execute-deny rule
persisted), grant create 201, `approve_once` 200/approved/queued, `rejected` 200/cancelled,
default reject 200, grant revoke 200 and revoke-all `revoked:1` all behave as before, and
`audit_events.action='v7.boundary.sink'` count is **0**.

## 4. Findings

No blocking, high, medium or new low defect found in the validated fix.

- **INFO-1 — boundary deny rows still say `allowed:false` for operations that succeed.**
  Verified by row counts: 7 deny rows trail HTTP-200 successes (1 revoke, 1 revoke-all, 5
  rejects) while 4 deny rows trail real 403 blocks (1 grant create, 3 proposal decisions).
  A reader/query that treats `allowed:false` as "operation blocked/failed" would be wrong;
  the row records the gate's policy decision, and the effective outcome is only in
  `permission_events`/DB state. SW-513 documents this explicitly, so it is not a hidden
  behaviour and not a test lie; it remains a semantic sharp edge. Suggested follow-up (not
  done here): give the exempted permission-admin kinds a governance action override in the
  policy evaluation (so the gate itself returns allow), or add an explicit
  `enforcing/applied` field to the audit payload. No source change in this validation.
- **INFO-2 — prompt-row timestamps on the decide route still use the wall clock.**
  Out of W374-O3's `PermissionService` scope: after `reject` at injected `BASE+60,000`, the
  proposal's `decidedAt`/`manual_proposal_rejected.createdAt` are `2026-06-01T00:01:00.000Z`
  (correct, injected), while `prompt_runs.updated_at/completed_at` were observed at
  `2026-12-23T08:21:38.193Z` / `2026-12-23T08:21:38.192Z` (route's `new Date().toISOString()`). This does not affect the
  grant/proposal TTL boundaries asserted by O3 and predates the fix; it is recorded as a
  separate whole-flow single-clock follow-up only.

Pre-fix sensitivity evidence is in §1/§7: the same 4-test file at the pre-fix source
(`139107d5`) gives **1 pass / 3 fail** with the expected failures (static, F2 403,
O3 wall-clock `createdAt`), so the new assertions are not vacuous.

## 5. Verification

All commands were run from this worktree on Node v24.15.0, `darwin arm64`, with a fresh
`TMPDIR` for the full run.

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p003-permission-admin-safety-validation.test.js` | **4 tests · 4 pass · 0 fail** (~2.5 s) |
| `node --test --test-reporter=spec` on the SW-513 safety test + runtime permission matrix + boundary sink coverage + boundary independent validation + `v6-permissions` + the five app.js `16,276`-line budget tests | **100 tests · 100 pass · 0 fail** (~62 s) |
| `TMPDIR=$(mktemp -d /tmp/w523-full.XXXXXX) npm test` | **exit 1 — 26 workspace summaries · 4690 tests / 4610 pass / 3 fail / 77 skipped**; local-runtime 2567 / 2489 pass / 3 fail / 75 skipped. The 3 failures are pre-existing at base and unrelated — see §6. The 4 new validation tests pass in this run. |
| `node scripts/secret-scan.mjs` | **passed: 2018 tracked text files, 0 findings** (current tree only, includes all three new files) |
| Pre-fix sensitivity (`git archive 139107d5` into `/tmp`, `cp -cR node_modules`, then only the new `v7PermissionAdminWiring.js` + this validation test) | **4 tests · 1 pass / 3 fail** — static contract, F2 (403 `policy_denied` on revoke) and O3 (`createdAt` wall clock) fail; OFF passes |

`git status --short` after the runs: only the three new files. Any test-generated rewrite of
unrelated tracked evidence was restored with `git checkout --` and is not part of the
commit.

## 6. Full suite, secret scan and commit

- **Full suite** — `TMPDIR=$(mktemp -d /tmp/w523-full.XXXXXX) npm test` → **exit 1 —
  26 workspace summaries: 4690 tests / 4610 pass / 3 fail / 77 skipped**
  (local-runtime: 2567 tests / 2489 pass / 3 fail / 75 skipped; it includes the 4 new
  validation tests, which pass). The three failures are **pre-existing at base `e43b93f4`
  and unrelated to this validation**: the same trio fails **22 pass / 3 fail** with the two
  new untracked files temporarily removed, and none of the assertions reads a file this
  validation owns.
  1. `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` — SW-500
     evidence pin `v3ClientSha256` expected `fd841b17…` vs actual `6ca115a9…`.
  2. `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` — recorded byte
     length of `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json`
     expected `57824`, actual `60029`.
  3. `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` — asserts the checkout
     branch is `main`; this work is on the required swarm branch.
  The full run rewrote the unrelated tracked evidence file
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with
  `git checkout --` and is not in this change.
- **Secret scan** — `node scripts/secret-scan.mjs` → **passed: 2018 tracked text files, 0
  findings** (current tree only; includes all three new files).
- **Commit** — three new files only on
  `swarm/v7-p003-permission-admin-safety-validation`. The commit SHA is reported to the lead
  and is not self-embedded in the committed evidence; `git status --short` after the commit
  was clean. `git diff --cached --check` was clean.
- **Fingerprints at validation:** `app.js` `461de4e5…` (16,276 lines, 999,014 bytes),
  `v7PermissionAdminWiring.js` `7718e603…`, `permissions.js` `af68017c…`,
  `boundarySinks.js` `1d6ffe70…`; more in the evidence JSON.

## 7. Limits

- **FIXTURE_TESTED only**: temp SQLite/dataDir, gated loopback test IdP, fixed injected
  clock, fake local model/agent; no real provider, network, model, owner data or secret; no
  production/HA guarantee.
- Validated at base `e43b93f4` (which already contains SW-513). A later merge/rebase may
  move line numbers or evidence pins; re-run the test after integration.
- The pre-fix sensitivity snapshot is `139107d5` `app.js` plus only the new classifier
  module (so the test can import it); it is a sensitivity probe, not a claim about any
  shipped historical build.
- No UI/help/v3-client path was exercised (the fix changed no UI); the permission routes are
  the real HTTP routes. No separate step-up examination was needed — these routes had none
  before or after (no auth code changed; signed-out 401, non-owner 403/404 still hold).
- Malformed non-object JSON bodies and wider permission-admin edge cases outside W374-F2/O3
  were not enumerated; the default-reject path was exercised with `{}`, `{decision:null}`
  and a body-less POST.
- All v7 flags remain default OFF; ON/OFF were exercised only through explicit
  `createApp` options in the temp runtime.
