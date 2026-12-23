# V7.1 P0-05 — independent validation: egress approval consume-once (W374-O1) and the W374-O2 honest limit

> **Status:** **INDEPENDENT_FIXTURE_TESTED** — **PASS, no blocking findings.** W374-O1 is independently confirmed fixed at base `60bbdf46`; **W374-O2 remains a documented honest limit** (confirmed observed, not fixed). **No source edits by this validation.**
> **Task:** `SW-518 / P0-05 / W374-O1 / R05` · **Validated fix:** SW-514, commit `8d9f19061acd5139ea0b66b1e6dc047731a994ac`
> **Base:** `60bbdf46bf3e0a442a86ac60ddfb08d4fb95b66c` · **Branch:** `swarm/v7-p003-egress-approval-consume-once-validation` · **Worktree:** `.worktrees/worker-518-egress-audit`
> **Timeline:** tree `tree-5b69afa374319480`, task `SW-518/P0-05/W374-O1/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

**Verdict for the Lead:** every W374-O1 acceptance point holds under an
independent harness. An exact egress approval is consumed at allow with the
approval id, operation digest, operation id and channel recorded in the same
persisted state as the allowed ledger entry; an identical replay is denied
`deny_approval_consumed` and the sink is called exactly once. Wrong-scope
attempts (digest, operation, channel, classification, expired, revoked) deny
without consuming a valid approval. Concurrent identical attempts (both
in-process `Promise.all` and six separate SQLite connections from
`worker_threads`) produce exactly one allow and one sink call. A refreshed
approval allows the next dispatch once; the pure `decideOutbound` read is
non-mutating; the execution-policy approval's consume-once behaviour is
unchanged; the W374-O2 limit is still observed (policy approval consumed
before the egress gate denies, zero provider calls, fresh policy approval
needed next). The same runtime test fails against the pre-fix files read with
`git show`.

## 1. Scope — NEW files only

| File | Content |
|---|---|
| `apps/local-runtime/test/v7-p003-egress-consume-once-validation.test.js` | **NEW** — 9 independent `node:test` tests (fixture-only). |
| `docs/implementation/workstreams/v7-p003-egress-consume-once-validation.md` | **NEW** — this report. |
| `reports/evidence/v7-p003-egress-consume-once-validation-2026-12-23.json` | **NEW** — machine-readable claims, verification, findings, limits and fingerprints. |

No existing file was modified (`sourceEditsByValidation: 0`; no source, test,
doc, evidence, package, lockfile or migration edit). No merge, rebase, push,
server or lasting background process is part of this work.

## 2. Inputs read (read-only)

- `docs/implementation/workstreams/v7-p003-egress-approval-consume-once.md` (SW-514 report)
- `apps/local-runtime/test/v7-p003-egress-approval-consume-once.test.js` (SW-514 regression, 3 tests)
- `apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js` (W374 matrix incl. O1/O2 tests)
- `packages/shall-product/src/egressPolicy.js` (pure core; approval decisions, `consumeApproval`, `recordOutbound`)
- `packages/shall-product/test/egressPolicy.test.js` (pure-library contract)
- `apps/local-runtime/src/egressRuntime.js` (`evaluateAndRecord` atomic wrapper, owner routes, `attemptRemote`)
- `apps/local-runtime/src/executionBoundaryFacade.js` (`attemptRemote` delegates to the egress final gate)
- Git diff `139107d5..8d9f1906` for the three fixed source files and SW-514's added test/report
- Pre-fix files at `139107d5c5914a062ddc7c894fad35c39a73b165` via `git show` (see §5)
- W374-O1/O2 records in `docs/implementation/workstreams/v10-r04-scenario-evidence-traceability.md`

## 3. Independent method

The new test file was authored from the documented W374 contract and the SW-514
report, not copied from the SW-514 regression test. It uses its own fixture
names (`w518-*`), its own operation ids, its own policy/destination shape and
its own assertions.

- **Real app / fresh temp store**: `createApp` with a fresh temp SQLite file
  through all 67 real migrations, temp dataDir, fixed injected clock
  (`BASE = 2026-06-01T00:00:00Z`), legacy local-instance owner, the ONE
  execution boundary facade ON, a synthetic local model and a counted fake
  sink. Approvals and classifications are created through the real owner
  routes; dispatch goes through `v7Boundary.attemptRemote(args, sink)`.
- **Consume-at-allow proof**: after the first allow the new test reads the
  persisted `workforce_settings['v7.egress.state.v1']` JSON and requires the
  allowed ledger entry and the approval's `consumedAt`/`consumedOperationId`/
  `consumedOperationDigest`/`consumedChannel` in the **same** persisted state
  object. The replay check is placed before those post-allow assertions so a
  pre-fix child fails on the consume-once assertion, not on a missing field.
- **Wrong-scope proof**: one valid dispatch approval is kept pending while
  wrong channel, wrong digest (same operation id, mutated content), wrong
  operation, and wrong classification attempts are denied with zero sink
  calls. For expired and revoked, a still-valid dispatch approval coexists
  with a telemetry-only expired/revoked approval; the telemetry attempt is
  denied `deny_approval_expired` / `deny_approval_revoked` and the valid
  dispatch approval remains unconsumed and later allows exactly once.
- **Concurrency proof**: (a) `Promise.all` of six `attemptRemote` calls on the
  in-process connection; (b) six `worker_threads` workers, each with its own
  `DatabaseSync` connection to the temp DB and `PRAGMA busy_timeout=10000`,
  released together by a `SharedArrayBuffer` barrier. Each worker reports its
  allow/deny code and whether its own sink was invoked.
- **Savepoint proof**: `attemptRemote` is called while the harness holds an
  open `BEGIN IMMEDIATE` caller transaction; the allow/consume must be visible
  after `COMMIT` and the replay after commit must be denied.
- **Pure-library proof**: repeated `decideOutbound` calls on the same state
  are allowed and leave the state/request byte-identical and the approval
  unconsumed; `recordOutbound(..., {consumeApproval:true})` consumes in the
  same returned state as the allow ledger entry; `consumeApproval` binding
  mismatches, expiry and revocation fail closed; a second consume is an
  idempotent `changed:false`.
- **Policy approval / O2 proof**: a `requires_approval` rule gates a prompt;
  its exact policy approval allows one local side effect and a replay of the
  same immutable operation revision is blocked with `approval_consumed`.
  The O2 test uses an execute-mode prompt with a fixture git repo, a fake
  provider runner and no egress approval: the egress gate denies with zero
  provider calls after the policy approval is already consumed; adding the
  exact egress approval still requires a **fresh** policy approval for
  revision 2; the next allowed remote run consumes the egress approval.
- **Pre-fix sensitivity only uses temp files**: see §5. The worktree source is
  never modified or overlaid.

## 4. Verified claims (all PASS on fixed base `60bbdf46`)

| ID | Claim | Independent result |
|---|---|---|
| W518-C1 | An exact egress approval is consumed **at allow**, bound to approval id + digest + operation + channel, in the same persisted state as the allowed ledger entry. | **PASS** — persisted JSON contains one allowed ledger entry with `approvalId` and the approval with `consumedAt=iso(clock)`, `consumedOperationId=operationId`, `consumedOperationDigest=operationDigest`, `consumedChannel=dispatch`; `decideOutbound`/decision fields match. |
| W518-C2 | An identical replay is denied `deny_approval_consumed` with exactly one sink call, and the deny ledger entry has no approval basis. | **PASS** — replay `allowed:false`, `code:'deny_approval_consumed'`; sink count stays 1; last ledger entry is `deny` / `deny_approval_consumed` / `approvalId:null`; consumption time and fields are unchanged. |
| W518-C3 | A new exact approval for the same digest/channel allows the next dispatch once. | **PASS** — new approval id (unconsumed at grant), next attempt allowed and consumed, following replay denied `deny_approval_consumed`; sink count increments 1→2 only. |
| W518-C4 | Wrong digest / operation / channel / classification / expired / revoked attempts are denied without consuming a valid approval. | **PASS** — codes `deny_approval_channel_mismatch`, `deny_approval_digest_mismatch` (mutated content and other operation), `deny_approval_classification_mismatch`, `deny_approval_expired`, `deny_approval_revoked`; zero sink for each wrong attempt; valid approvals stay `consumedAt:null` and the valid dispatch approval later allows exactly once. |
| W518-C5 | Concurrent identical attempts on a fresh temp store allow exactly once (exactly one sink call). | **PASS** — `Promise.all` (6): 1 allow / 5 `deny_approval_consumed` / sink 1. Six separate worker-thread SQLite connections on the same fresh temp DB file (barrier + busy timeout): 1 allow / 5 `deny_approval_consumed`; exactly one allowed ledger entry and five consumed-deny entries; worker sinks sum to 1. |
| W518-C6 | The runtime's in-caller-transaction path uses a savepoint and still consumes at allow. | **PASS** — `BEGIN IMMEDIATE` → `attemptRemote` allowed with the savepoint branch → caller `COMMIT` → replay denied `deny_approval_consumed`, sink 1, consumed fields persist; `db.isTransaction` is still true immediately after the call (the savepoint did not commit the caller transaction). |
| W518-C7 | Pure `decideOutbound` is read-only/non-mutating and reusable; `consumeApproval` is bound+idempotent; `recordOutbound` consumes only with the explicit runtime opt-in. | **PASS** — three `decideOutbound` calls allow, state/request JSON unchanged, approval unconsumed; opt-in record consumes and replay is `deny_approval_consumed`; default no-opt-in record remains reusable (documented limit); wrong digest/channel throw `egress_policy/approval_binding_mismatch` without mutating; expired/revoked throw; second consume `changed:false` preserves the first consumption time. |
| W518-C8 | The execution-policy approval's consume-once behaviour is unchanged. | **PASS** — `requires_approval` prompt + one policy approval completes exactly one local model call; approval consumed; forcing the same operation revision to run again is `blocked` with `approval_consumed`; local call count stays 1. |
| W518-C9 | The W374-O2 honest limit is recorded and still observed. | **PASS** — SW-514 report §4 records it. Independent fixture: policy approval consumed before the egress gate denial (`policy/approvals` consumed list), zero provider calls, egress ledger `deny_approval_required`/`deny_approval_digest_mismatch`; exact egress approval + **fresh policy approval for operationRevision 2** then allow one remote run and consume the egress approval. O2 is **not fixed** and this report makes no such claim. |
| W518-C10 | Pre-fix sensitivity: the validation is sensitive to the actual consume-once fix. | **PASS** — pure: pre-fix `egressPolicy.js` has no `consumeApproval`/`deny_approval_consumed`, ignores the opt-in and returns a second allow with no `consumedAt` field. Runtime: the same test copied into a temp tree with the two pre-fix files from `git show 139107d5:...` exits **1** on `W518 replay must be denied deny_approval_consumed`; temp tree removed. |

## 5. Pre-fix sensitivity (git show into temp only)

- **Pure policy**: `git show 139107d5:packages/shall-product/src/egressPolicy.js`
  is written to a temp `.mjs` file and imported. The pre-fix module has no
  `consumeApproval` and no `deny_approval_consumed`; it ignores the
  `consumeApproval:true` field, returns `allowed:true` twice and its approvals
  have no `consumedAt`. Fixed code denies the second allow.
- **Same runtime test, pre-fix source**: the full worktree (minus `.git`,
  `.worktrees`, `node_modules`) is copied to a temp tree; `node_modules` is
  symlinked to the main checkout; the two files changed by SW-514
  (`packages/shall-product/src/egressPolicy.js` and
  `apps/local-runtime/src/egressRuntime.js`) are overwritten with
  `git show 139107d5:<path>`; the same NEW test file is copied in and run with
  `node --test --test-reporter=tap --test-name-pattern='W518-O1 runtime consume-once'`.
  Result: **exit 1**, TAP failure `W518 replay must be denied
  deny_approval_consumed` (the second identical attempt is allowed on pre-fix).
  The temp tree is removed in `finally`. The worktree source is untouched.
- `NODE_TEST_CONTEXT` is removed from the child environment so the nested
  `node --test` actually runs (otherwise Node skips the nested file). The test
  file imports the egress policy as a namespace so the pre-fix module (missing
  the new named export) can load; the runtime test under the pattern does not
  use the new export.

## 6. Verification results

| Check | Command | Result |
|---|---|---|
| New independent validation | `node --test --test-reporter=spec apps/local-runtime/test/v7-p003-egress-consume-once-validation.test.js` | **9 tests · pass 9 · fail 0 · skipped 0 · exit 0** |
| SW-514 regression + W374 matrix + egress runtime + boundary/facade + pure policy | `node --test apps/local-runtime/test/v7-p003-egress-approval-consume-once.test.js apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js apps/local-runtime/test/v7-boundary-sink-remote.test.js apps/local-runtime/test/v7-execution-boundary-facade.test.js packages/shall-product/test/egressPolicy.test.js` | **54 tests · pass 54 · fail 0 · skipped 0 · exit 0** |
| Full `@shall/local-runtime` package suite | `cd apps/local-runtime && node --test test/*.test.js` (fresh `TMPDIR`) | **2556 tests · pass 2480 · fail 1 · cancelled 0 · skipped 75 · todo 0 · exit 1 · 100,728 ms** (includes the new 9 tests). The single fail is the branch-only `v10-r01-real-source-manifest.test.js` guard “main-generated evidence must be checked on that main branch” (actual `swarm/...`, expected `main`); same known workspace-swarm guard as SW-514, unrelated to egress. |
| Full `@shall/shall-product` package suite | `cd packages/shall-product && node --test test/*.test.js` (fresh `TMPDIR`) | **1463 tests · pass 1463 · fail 0 · cancelled 0 · skipped 0 · todo 0 · exit 0 · 31,564 ms** |
| Secret scan | `npm run secret-scan` | **passed: 2010 tracked text files, 0 findings** (current tree, includes the three new files) |
| Pre-fix mutation check | see §5 (inside the new test file) | **child exit 1** at the consume-once replay assertion on pre-fix source |

The full **workspace** suite was not re-run; the assignment asked for
full/package tests and the secret scan. This report makes no workspace-wide
green claim. The full local-runtime suite has the one branch-only
evidence-guard failure also noted by SW-514 (checked-out branch must be
`main`); it is reported here, not hidden.

## 7. Findings

**No blocking, medium or high findings.** W374-O1 is fixed and independently
reproducible at base `60bbdf46`; W374-O2 remains a recorded honest limit, not a
new defect of SW-514.

| ID | Severity | Status | Note |
|---|---|---|---|
| W518-OBS-1 | Info — recorded limit | Not a defect (documented in SW-514 §6) | The pure library default (`decideOutbound` + `recordOutbound` without the opt-in) remains reusable so the existing pure policy tests stay valid. Only `egressRuntime.evaluateAndRecord` passes `consumeApproval:true`. A repo-wide grep shows no other production caller of `recordOutbound`/`decideOutbound`; any future non-runtime caller must opt in explicitly. |
| W518-OBS-2 | Info — non-blocking ordering note | Not fixed (validation only) | `consumeApproval` returns the idempotent `changed:false` early (for an already-consumed approval) before the digest/channel binding checks. An already-consumed approval called with a wrong binding therefore returns `changed:false` instead of throwing. No authorization impact: `evaluateApprovals` excludes consumed approvals before any decision, so the runtime never selects it. |
| W518-OBS-3 | Info — structural note | Not a bypass | The approval has no separate `operationId` column; the operation binding is transitive through the digest, because `computeOperationDigest` includes the operationId. `consumeApproval` records `consumedOperationId` from the decision but does not take an independent expected-operationId to compare. The runtime always passes the decision's operationId/digest/channel; confirmed `consumedOperationId` and `consumedOperationDigest` match in the allowed-state assertions. |

No blocking action is requested from the Lead for W518-OBS-1..3. W374-O2 is
unchanged and documented in the SW-514 report (no source fix in this scope).

## 8. Limits / non-claims

- **Fixture only**: temp SQLite through all 67 real migrations, temp dataDir,
  injected fixed clock, synthetic legacy owner, fake counted sink, fake local
  model and fake provider runner. No network, real provider, owner data,
  secret, live server or UI.
- **Concurrency**: the cross-connection test uses separate `worker_threads`
  `DatabaseSync` connections in the same process against one WAL temp file with
  `busy_timeout=10000`; it is not a multi-host / multi-user / OS-process
  contention or HA claim. `Promise.all` alone is sequential in one Node event
  loop; the worker case is the stronger SQLite-lock evidence.
- **Failure injection not exercised**: a failed `saveState`/commit rollback
  path (the synthetic fail-closed denial and zero sink call) was not injected;
  it is code-inspection only. All exercised paths commit successfully.
- **Enclosing-transaction caveat**: the savepoint path commits with the caller
  transaction. If a future caller wrapped a sink call inside a transaction and
  later rolled that transaction back after the side effect, the consumption
  would roll back too; no production caller in this scope wraps `attemptRemote`
  that way, and this transaction semantics is not changed by SW-514.
- **Pure library default remains reusable** (documented limit, W518-OBS-1).
- **W374-O2 remains an honest limit**: the execution-policy approval is
  consumed before the egress gate decides; this validation confirms it and
  does **not** fix it. A fresh policy approval is needed for the next attempt.
- No workspace-wide suite; only the package suites + focused files + secret
  scan are reported. Evidence JSON fingerprints are a snapshot at base
  `60bbdf46` and become stale if later commits touch those files.
- This is independent fixture validation, not a merge, not a full
  qualification and not self-certification of SW-514.

## 9. Deliverables

- `apps/local-runtime/test/v7-p003-egress-consume-once-validation.test.js` — NEW, 9 tests.
- `docs/implementation/workstreams/v7-p003-egress-consume-once-validation.md` — NEW, this report.
- `reports/evidence/v7-p003-egress-consume-once-validation-2026-12-23.json` — NEW.

Commit: see the completion message to the Lead (the validation commit SHA cannot
be embedded in its own tree).
