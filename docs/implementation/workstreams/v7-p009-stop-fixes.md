# V7.1 P0-09 stop-control — W356 defect fixes (SW-363)

**Status:** **FIXTURE_TESTED — W356-D1, W356-D2, W356-D3 and W356-D4 fixed. The unchanged
independent W356 validation file is 20 / 20 green. NOT MERGED.**
**Task:** `SW-363/P0-09` · **Branch:** `swarm/v7-p009-stop-defect-fixes` · **Base:** `8b0a57f`
(W356 independent validation commit, four intentionally red tests)
**Worktree:** `.worktrees/worker-363-stop-fixes` · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0

**Governing evidence read:** `docs/implementation/workstreams/v7-p009-stop-independent-validation.md`,
`v7-p009-stop-runtime.md`, `v71-p009-stop-control.md`, the W356 evidence JSON, the pure
`packages/shall-product/src/stopControl.js`, the runtime `apps/local-runtime/src/stopControlRuntime.js`,
the scheduler claim/tick code and the existing W312 tests.

## 1. Scope — four files only

| File | Change |
|---|---|
| `apps/local-runtime/src/stopControlRuntime.js` | **modified** — per-boot gate SQL builder; legacy-owner account fallback in the gate; ledger taskId in the task gate branch; scheduler tick guard (pre-claim health validation + gate-aware candidate skip). No new table, no new migration. |
| `packages/shall-product/src/stopControl.js` | **modified (additive)** — a task scope keyed by a prompt-run id is a conservative view / resume alias over every attempt of that prompt; only the exact ledger taskId emits a per-attempt signal. |
| `apps/local-runtime/test/v7-p009-stop-fixes.test.js` | **NEW** — four black-box regression tests, one per defect, using the real app / scheduler / temp SQLite through all 67 migrations. |
| `docs/implementation/workstreams/v7-p009-stop-fixes.md` | **NEW** — this handoff. |

**No `app.js`, `scheduler.js`, package, UI or lockfile change. No migration added:** the gate table
and the `prompt_runs` triggers are the existing runtime schema created by
`createV7StopControlRuntime`; the SQL is now rebuilt with `DROP TRIGGER ...; CREATE TRIGGER ...`
on every boot so upgraded trigger definitions take effect. `schema_migrations` stays at 67 (the
W356 baseline asserts exactly 67).

## 2. Fixes

### W356-D1 — scoped barrier head-of-line starvation (High)

**Root cause (confirmed):** the trigger correctly aborts a blocked claim, but the scheduler's
candidate SELECT is gate-blind. `tick()` catches the abort, audits `scheduler.tick_failed` and
stops claiming for that poll; the next poll selects the same blocked row forever, so an eligible
out-of-scope queued prompt is never reached.

**Fix in `stopControlRuntime.js`:**
- `db.exec(stopControlRuntimeSql(ownerUserId))` shares one `gateMatchSql(alias, ...)` expression
  between the trigger (`NEW`) and the scheduler candidate SELECT (`r`).
- The runtime installs a thin guard around the injected scheduler's `tick`. It first validates the
  durable ledger (D4) and runs the real tick. If that tick recorded a stop-control trigger abort
  (`scheduler.tick_failed` with `stop control barrier active`), the guard activates the gate
  predicate on the scheduler's candidate SELECT (via the shared SQLite `prepare`) and synchronously
  retries the same tick once. Blocked candidates are excluded from the candidate set, so an
  eligible out-of-scope candidate is claimed and the blocked candidate is not reselected in a
  tight `tick_failed` loop.
- The predicate reads the same `stop_control_gates` projection as the trigger: releasing the
  barrier makes the row claimable again with no extra state. The trigger stays as the fail-closed
  floor and still produces the `scheduler.tick_failed` audit evidence.
- The lazy activation (only after the first trigger abort) keeps the W356 evidence expectation
  (`tickFailures > 0`) intact; the retry is synchronous in the same guarded call, so there is no
  poll delay after the first blocked selection.

### W356-D2 — account-scoped barrier in a fresh legacy runtime (High)

**Root cause (confirmed):** `resolveOwnerAccountId()` falls back to `acc_<ownerUserId>` when the
runtime has no `shall_accounts` row, and admission uses that id, but the `GATE_MATCH` account
branch only joined `shall_account_memberships` (zero rows before normalization). The claim passed
the DB gate, then the worker wrapper denied it and returned `cancelled`, losing the queued prompt.

**Fix:** `gateMatchSql` adds an account fallback for the instance owner's deterministic legacy
account id: `g.scope_id = 'acc_<ownerUserId>'` and the project's workspace belongs to an
`org_members` organization of that owner (the legacy relation created by `bootstrapOwner`). The
account/membership rows are **not** created and nothing is normalized. Normalized accounts keep
using the active-membership join. In the fresh legacy runtime an account-scoped barrier now keeps
the prompt `queued` (`tick_failed >= 1`, base worker 0 calls, `accounts = memberships = 0`) and a
fresh digest-bound resume lets the same scheduler claim it.

### W356-D3 — task scope keyed by prompt-run id false Stopped/resume (High)

**Root cause (confirmed):** the DB gate treated `task` scope as a prompt id / work-item id, while
the pure ledger task matching used the ledger `taskId` (`prompt:<runId>:<attempt>`). A barrier
keyed by the prompt-run id therefore matched zero ledger tasks: the view reported `stopped=true`
and resume was allowed while the ledger task was still active.

**Fix (pure core, additive):**
- `barrierAppliesToTask` (used by the view / resume analysis) accepts a task scope whose id is the
  prompt-run id of a ledger task `prompt:<runId>:<attempt>` as a **conservative alias** over every
  attempt of that prompt. `stopped` is false, `display='stopping'`, `unresolvedTaskIds` contains
  the active ledger task and preview/resume is blocked with `unresolved_tasks` /
  `stop/resume-blocked`.
- `barrierSignalsTask` keeps per-attempt signalling strict: only the exact ledger taskId emits a
  cooperative `cancel_requested` signal. A prompt-run id is ambiguous across attempts, so a
  `cancel` keyed by the prompt id emits zero signals (matching the W356 expectation) and cannot
  claim to have stopped the attempt.
- The runtime gate now also matches the canonical ledger taskId
  (`prompt:<id>:<attempts>`, using the post-increment attempt on the claim UPDATE; the candidate
  SELECT uses `attempts + 1`). The old prompt-run-id match is kept as a fail-closed alias.
- The exact ledger taskId path is unchanged and still emits one acknowledged signal
  (W356 test 14 remains green).

### W356-D4 — tamper fail-closed at claim time (Medium)

**Root cause (confirmed):** the fail-closed `__state_corrupt__/global` gate was installed based
on boot/lazy detection only (`expectHealthy` on a route, admission or the worker wrapper). With no
active barrier (empty gate table) and tamper after a resume, the first scheduler tick claimed the
first queued prompt; the worker wrapper then detected corruption and returned `cancelled`, losing
the prompt instead of blocking the claim.

**Fix:** the guarded scheduler `tick` (D1 guard) calls the existing `expectHealthy()` **before**
the scheduler's claim transaction. On a corrupt / missing / diverged ledger `expectHealthy` writes
the fail-closed global gate (`__state_corrupt__/global`) and throws `stop_control/state_corrupt`;
the guard swallows only that code so the original tick still runs, the trigger then rejects the
UPDATE and the `scheduler.tick_failed` audit remains. Result: the first post-tamper queued prompt
stays `queued` (not cancelled), second stays queued, base worker 0 calls, gate corruption is
persisted before the route is called, and the subsequent `GET status` answers 503. The existing
tampered-after-active-barrier path (W356 test 13, including restart) remains green.

### W356-O1 — idempotent create replay during a pause (observation)

Deliberately **not changed**: the independent W356 observation test pins the current
characterisation (`200` replay before the barrier, `409 stop/claim-revoked` during the pause). No
new prompt row is created by the replay; this is an observation, not an admission violation.
Changing it would require changing the unchanged acceptance test; recorded as a follow-up.

## 3. Verification

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p009-stop-independent-validation.test.js` | **20 tests · 20 pass · 0 fail · exit 0** (was 16 pass / 4 red) |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p009-stop-runtime.test.js` | **8 tests · 8 pass · 0 fail · exit 0** |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-p009-stop-fixes.test.js` | **4 tests · 4 pass · 0 fail · exit 0** |
| `node --test --test-reporter=spec packages/shall-product/test/stopControl.test.js` | **18 tests · 18 pass · 0 fail · exit 0** |
| `node --test --test-reporter=spec apps/local-runtime/test/v7-boundary-sink-remote.test.js` | **9 tests · 9 pass · 0 fail · exit 0** |
| `node --check apps/local-runtime/src/stopControlRuntime.js` / `packages/shall-product/src/stopControl.js` / `apps/local-runtime/test/v7-p009-stop-fixes.test.js` | OK |
| `node --test test/*.test.js` (cwd `apps/local-runtime`) | **1586 tests · 1533 pass · 0 fail · 53 skipped · exit 0** |
| Root `npm test` (all workspaces, 26 summaries aggregated) | **3572 tests · 3517 pass · 0 fail · 55 skipped · exit 0** |
| `node scripts/secret-scan.mjs` (staged) | **passed — 1600 tracked text files, 0 findings, exit 0** |

## 4. Limits / honesty

- **FIXTURE_TESTED only.** Temp SQLite file through all 67 migrations, temp dataDir, injected fixed
  clock, deterministic gated synthetic worker, real app routes and real `DurablePromptScheduler`.
  No model / provider / network / phone / real OS process; no pid; `process.kill` is never used.
- **D1 scheduler guard placement.** `scheduler.js` and `app.js` were outside this workstream's
  write scope, so the gate-aware candidate SELECT is injected from `stopControlRuntime.js` by
  matching the scheduler's candidate SELECT text and wrapping the injected scheduler's `tick`.
  If that scheduler query text changes, the guard degrades safely to the trigger-only behavior
  (fail-closed, but starvation can reappear). The durable follow-up is a native gate-aware claim
  query (or per-candidate catch and continue) in `scheduler.js`, owned by the scheduler workstream.
  The runtime assertion is exercised by the W356 and new fix tests.
- **D1 filter activation is lazy** (after the first stop-control trigger abort) so the
  `scheduler.tick_failed` evidence is preserved; it then retries synchronously in the same tick.
  After a restart the first tick repeats one abort before the filter is armed again.
- **D2 fallback is scoped to the instance owner's deterministic `acc_<ownerUserId>` legacy id**
  via the owner's `org_members` → workspaces → projects relation. Other account ids still rely on
  normalized membership rows. No account / membership row is created by the barrier.
- **D3 prompt-id task alias is conservative:** it affects `getView()` / preview / resume across all
  attempts of that prompt and emits no signal (the attempt is ambiguous). Use the canonical ledger
  taskId to emit a cooperative cancel. The alias becomes resumable once its ledger attempts are
  terminal.
- **D4 tamper model is unchanged:** the SHA-256 is unkeyed and tamper-evident, not tamper-proof;
  the `stop_control_gates` table is outside the state envelope and was not tampered with here.
- The full-suite run may rewrite the pre-existing
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json` timestamps; if so it is restored with
  `git checkout --` and not committed.
