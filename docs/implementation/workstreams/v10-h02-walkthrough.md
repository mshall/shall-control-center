# V10 H02 / H03 / H05 — pure safe sandbox walkthrough state machine

> **Status:** BUILT · FIXTURE_TESTED — pure deterministic core and tests only. No UI, route, onboarding wiring, persistence, scheduler, provider call or `index.js` export. **Not merged.**
> **Branch:** `swarm/v10-h02-walkthrough` · **Worktree:** `.worktrees/worker-302-walkthrough` · **Base:** `5e8e476` (`5e8e476`)
> **Task:** `SW-302/H02` · **Timeline:** tree `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · **Worker:** `w302-walkthrough`
> **Directive anchors:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 H02 (plus H03 workflow coverage, H05 accessibility/privacy constraints); sibling `docs/implementation/workstreams/v10-help-core.md` (H01 help source/inventory).

This change does **not** touch Kiorly or any real project, account, credential, owner environment or private data. It never creates, reads, writes or deletes anything: every step is a data-only descriptor the caller host must perform, and progress only records host receipts. All descriptor content is synthetic.

---

## 1. Scope files (exactly three new files, nothing else)

| File | Change |
|---|---|
| `packages/shall-product/src/sandboxWalkthrough.js` | NEW — pure walkthrough state machine: role policies/views, 8 step descriptors with expected result + recovery, receipt-gated advance, idempotency, checkpoints, undo/replay, JSON snapshot serialize/deserialize, SHA-256 digest, injected clock. |
| `packages/shall-product/test/sandboxWalkthrough.test.js` | NEW — 23 tests covering contracts/purity, all five role paths and views, happy path, receipt gates, failed-receipt recovery, idempotency, undo/replay, serialization/restart, tamper detection, determinism, clock injection, descriptor safety. |
| `docs/implementation/workstreams/v10-h02-walkthrough.md` | NEW — this handoff. |

No edit to `app.js`, `v3-client.js`, `index.js`, routes, migrations, package manifests, other tests or docs. `node_modules` was copied locally from the repository root only to run tests; it is git-ignored and untracked. No merge, push or main-branch edit.

> **Import now:** `import { createSandboxWalkthrough, getNextSandboxWalkthroughAction, advanceSandboxWalkthrough } from '@shall/shall-product/src/sandboxWalkthrough.js';`
> **Not wired:** no caller exists in this change. The requirement "first-time safe path launch→verified result" is designed here as a fixture-only core; the UI/onboarding/help surface remains pending.

---

## 2. What landed

### 2.1 First-time safe path, as descriptor steps (receipt-gated)

Canonical order (role paths are filtered subsets, in this order):

| # | Step id | Permission | Descriptor (host must perform) | Expected result |
|---|---|---|---|---|
| 1 | `create-workspace` | `workspace.create` | Disposable synthetic workspace `sandbox-<walkthroughId>` with one synthetic `hello.txt` | Host receipt confirms creation; no real workspace/project/user file touched |
| 2 | `connect-local-model` | `model.connect` | Pre-approved local descriptor (`provider: local`, `approved: true`, `networkEgress: false`, no credentials, no remote) | Host receipt confirms local selection with no network call |
| 3 | `submit-prompt` | `prompt.submit` | Harmless fixed prompt `"Say hello in one short sentence."` (`synthetic: true`, `cost: 0`) | Host receipt confirms the sandbox run observed a response |
| 4 | `steer` | `steer.submit` | Bounded follow-up `"Keep the answer to one short sentence."` for the current synthetic run; `submissionIsNotDelivery: true` | Host receipt confirms submission, **delivery and incorporation** (not submission alone) |
| 5 | `review-change` | `change.review` | Proposed synthetic diff on `hello.txt` (`before`/`after`, `applied: false`) + last safe checkpoint | Host receipt confirms the diff was shown; change becomes `proposed`; nothing written |
| 6 | `reject-change` | `change.reject` | Host rejects/discards the proposed diff | Host receipt moves change to `rejected` and `safeState: true` |
| 7 | `restore-state` | `state.restore` | Host restores the synthetic workspace from the pre-change checkpoint | Host receipt moves change to `restored`; state matches baseline |
| 8 | `cleanup` | `workspace.cleanup` | Host deletes only the disposable synthetic workspace | Host receipt is the **only** way `cleanup.confirmed` becomes `true`; walkthrough completes |

Every step carries a non-empty `expectedResult` and at least two recovery alternatives (`id` + `description`) in the exported `SANDBOX_WALKTHROUGH_STEPS` metadata, in each `getNextSandboxWalkthroughAction()` descriptor and in each visible step of `getSandboxWalkthroughView()`. Failure alternatives are specific to the step: retry after fixing the host-side cause; restart/replay from the previous checkpoint; stay local (never substitute a remote/unapproved/paid model); reject + restore when a diff is unexpected; report a leftover synthetic workspace rather than claim cleanup.

> **Steer honesty:** the steer step is a walkthrough descriptor only. The H01 help source records that no shipped Steer control/route exists at this base; this core does not claim one exists or enable one.

### 2.2 Role-based paths and permission descriptors

`getSandboxWalkthroughRole(role)` / `listSandboxWalkthroughRoles()` return the role descriptor: `steps` (visible path), `permissions` (all 10 permissions explicit booleans), `disabledCapabilities[]` (capability + reason), `restrictions[]`.

| Role | Visible steps | Key restrictions |
|---|---|---|
| `owner` | all 8 | Full path; still synthetic/descriptor-only |
| `developer` | 7 — all except `cleanup` | `workspace.cleanup` disabled (owner/operator only); ends after `restore-state` |
| `reviewer` | `review-change`, `reject-change`, `restore-state` | Starts at review; no workspace/model/prompt/steer/cleanup/undo/replay; review is baselined on the initial checkpoint |
| `operator` | `create-workspace`, `restore-state`, `cleanup` | Environment lifecycle only; no model/prompt/steer/review/reject; may undo/replay |
| `restricted-mobile` | `review-change`, `reject-change` | Only narrow view + reject; hides workspace/model/prompt/steer/restore/cleanup; no undo/replay |

`getSandboxWalkthroughView(snapshot)` returns only role-visible steps (each with expected result, recovery, enabled state, progress state), the `hiddenSteps[]` with reasons, permission booleans, disabled capabilities, restrictions, change/cleanup state, checkpoints, `canUndo`/`canReplay`, `lastFailure`, `nextAction` and progress counts. The view never executes anything.

**`status: 'completed'` means "no more steps on this role's path".** It is *not* a cleanup claim: `cleanup.confirmed` (plus `cleanup.receiptId`/`at`) is authoritative. So the developer/reviewer/restricted-mobile paths can be `completed` with `cleanup.confirmed: false`.

### 2.3 Pure transitions, receipts and failure recovery

- `createSandboxWalkthrough({ role='owner', walkthroughId, now | clock })` starts at revision 0, stepIndex 0, one `initial` checkpoint `cp-00-000`, clean change/cleanup state. No timestamp → `walkthrough/clock-required`; bad role/id → typed errors; role defaults to owner.
- `getNextSandboxWalkthroughAction(snapshot)` returns the current action descriptor: deterministic `actionId = swk:<walkthroughId>:<stepId>:r<revision>`, `attempt`, `requiresHostExecution: true`, `corePerformsAction: false`, `receiptRequired: true`, `receiptShape`, descriptor payload, expected result and recovery. `null` when the role path is complete. Building it changes nothing. In the descriptor `stepIndex` is the zero-based role-path cursor (same as `snapshot.stepIndex`), `position` is the 1-based position on the role path, and `stepOrder` is the canonical global order.
- `advanceSandboxWalkthrough(snapshot, { stepId, revision, receipt, now | clock })` applies one host receipt to the current step. A receipt is `{ receiptId, actionId, stepId, status: 'succeeded' | 'failed' }` (optionally `walkthroughId`, `revision` which must match). Missing/malformed → `walkthrough/receipt-invalid`; step/action/walkthrough/revision mismatch → `walkthrough/receipt-mismatch`. Nothing changes on any rejected call.
- A **success** receipt increments stepIndex and revision, confirms the step, appends a checkpoint and history entry, and applies the step's state effect (only here). `progress[i].attempts` counts attempts; `progress[i].receiptId`/`confirmedAt`/`checkpointId` store evidence.
- A **failed** receipt is accepted as an observation but never advances: snapshots keep the step at `state: 'failed'`, `status: 'needs_recovery'`, increment revision, set `lastFailure { stepId, receiptId, at, attempt, recovery[] }`, append a `step-failed` history entry and `applied` record with outcome `failed`. No checkpoint. Retry the same step with the **new revision** and a fresh receipt; success sets attempt 2, clears `lastFailure` and returns to `active`.
- State effects are receipt-locked: review only makes change `proposed` (and sets `safeState: false`); reject only makes it `rejected` (`safeState: true`); restore only makes it `restored` with the baseline checkpoint id; cleanup only then sets `cleanup.confirmed: true` and `status: 'completed'`. Failed receipts at any of these steps leave the previous state untouched (tested).
- With the exception of `review-change` → `proposed`, `change.safeState` stays `true`; a proposed-but-not-rejected change is the only unsafe-decision state, and it is only a descriptor (`proposedChange.applied: false`).
- Errors returned by transitions: `walkthrough/receipt-invalid`, `walkthrough/receipt-mismatch`, `walkthrough/step-mismatch` (with `expectedStepId`), `walkthrough/revision-conflict` (with `expectedRevision`), `walkthrough/permission-denied`, `walkthrough/idempotency-conflict`, `walkthrough/already-completed`, `walkthrough/unknown-checkpoint`, `walkthrough/checkpoint-irreversible`, `walkthrough/digest-mismatch`, `walkthrough/invalid-snapshot`.

### 2.4 Idempotent advance via step/revision

`applied[]` records every applied `{ stepId, revision, receiptId, outcome, appliedAt, checkpointId }`. The lookup happens **before** step/revision guards:

- Retrying an already-applied step/revision against the advanced snapshot returns `{ ok: true, idempotent: true, advanced: false, outcome, checkpointId }` with the snapshot unchanged — no second advance, no new checkpoint, no extra history.
- Same applied step/revision with a **different receiptId** → `walkthrough/idempotency-conflict`.
- Re-running the same pure call on the same pre-advance snapshot with the same clock reproduces deep-equal state (a reducer, not a side effect).
- A new revision with a fresh receipt is the real next advance. Revision only increases (also across undo/replay), so old step/revision pairs never re-advance after a checkpoint restore.

### 2.5 Checkpoints: undo and replay only from a recorded checkpoint

Checkpoints are appended automatically on every success (`cp-<stepIndex>-<revision>`, stepIndex zero-padded 2, revision zero-padded 3, e.g. `cp-04-004`) and include the restore state they captured. Initial checkpoint is `cp-00-000`.

- `undoSandboxWalkthrough(snapshot, { checkpointId, expectedRevision, now | clock })` restores `stepIndex`, `progress`, `change`, `cleanup` from that checkpoint's recorded state; truncates later checkpoints; increments revision/updatedAt; appends a `undo-to-checkpoint` history entry; increments `undoCount`; clears `lastFailure`; keeps `applied` and history for audit. Requires exact `expectedRevision`, an existing `checkpointId` (otherwise `walkthrough/unknown-checkpoint`), and role permission `walkthrough.undo`.
- `replaySandboxWalkthrough(...)` does the same restore but records `replay-from-checkpoint` / increments `replayCount`: a host can re-run the walkthrough from a known-safe point, with new action ids/revisions and fresh receipts. Missing checkpoint → `walkthrough/unknown-checkpoint`.
- **No arbitrary revision restore**: there is no API to restore a bare revision, and an absent checkpoint id is refused. After a restore the next action has a new revision, so an old receipt cannot be replayed as a fresh confirmation.
- `cleanup.confirmed === true` is irreversible: undo/replay return `walkthrough/checkpoint-irreversible`. Reviewer and restricted-mobile roles lack undo/replay permission (`walkthrough/permission-denied`). Before cleanup, developer (has permission) can undo even after its seven-step path is `completed`.
- `listSandboxWalkthroughCheckpoints(snapshot)` exposes only `{ checkpointId, stepIndex, revision, at, label, stepId }` (no embedded state copies).

### 2.6 Serializable snapshot, exact restart, digest, injected clock

- Snapshots are plain JSON (deep-frozen in memory). `serializeSandboxWalkthrough(snapshot)` → JSON string; `deserializeSandboxWalkthrough(string)` parses, verifies schema/version/digest and returns a frozen snapshot. Tampered state, wrong schema or invalid JSON throws a typed `SandboxWalkthroughError`; `verifySandboxWalkthrough(snapshot)` returns `{ ok, error? }`.
- `computeSandboxWalkthroughDigest(snapshot)` is SHA-256 over canonical JSON (sorted keys) excluding the digest field; the only import is `node:crypto`'s `createHash` (deterministic hash for the digest, not a security boundary). The snapshot digest changes on any state change.
- **Resume exactly:** the tests round-trip between every step and compare a full run with a deserialized snapshot at each step; continuing both original and deserialized copies with the same receipt yields deep-equal snapshots.
- **No ambient clock:** no `Date.now()`/`new Date()` anywhere. Creation requires `now` (string) or `clock()`; state changes take `now`/`clock()`. A continuation with neither falls back to the last injected `updatedAt` (deterministic). Invalid/missing clock at creation → `walkthrough/clock-required`.
- Like every peer pure core, the digest detects accidental corruption, not a malicious editor who recomputes it. Receipts record what the host observed; they are not proof the host told the truth (see limits).

---

## 3. Public API (named exports)

```js
// constants
SANDBOX_WALKTHROUGH_SCHEMA            // 'shall.sandboxWalkthrough.v1'
SANDBOX_WALKTHROUGH_ACTION_SCHEMA     // 'shall.sandboxWalkthrough.action.v1'
SANDBOX_WALKTHROUGH_VERSION           // 1
SANDBOX_WALKTHROUGH_CAPABILITIES      // all action/IO/date flags false; host-required descriptors true
SANDBOX_WALKTHROUGH_ERRORS            // stable 'walkthrough/*' codes
SANDBOX_WALKTHROUGH_RECEIPT_STATUSES  // ['succeeded', 'failed']
SANDBOX_WALKTHROUGH_STEPS             // frozen metadata for 8 steps (title/summary/permission/expectedResult/recovery)
SANDBOX_WALKTHROUGH_STEP_IDS          // canonical step order
SANDBOX_WALKTHROUGH_PERMISSIONS       // 8 step permissions + walkthrough.undo + walkthrough.replay
SANDBOX_WALKTHROUGH_ROLES             // owner, developer, reviewer, operator, restricted-mobile
SandboxWalkthroughError               // Error with .code
// role + views
getSandboxWalkthroughRole(role)
listSandboxWalkthroughRoles()
getSandboxWalkthroughView(snapshot)
getNextSandboxWalkthroughAction(snapshot)
listSandboxWalkthroughCheckpoints(snapshot)
// transitions (return result objects; never throw for rejected transitions)
createSandboxWalkthrough({ role?, walkthroughId, now?, clock? })
advanceSandboxWalkthrough(snapshot, { stepId, revision, receipt, now?, clock? })
undoSandboxWalkthrough(snapshot, { checkpointId, expectedRevision, now?, clock? })
replaySandboxWalkthrough(snapshot, { checkpointId, expectedRevision, now?, clock? })
// persistence / digest
computeSandboxWalkthroughDigest(snapshot)
verifySandboxWalkthrough(snapshot)
serializeSandboxWalkthrough(snapshot)
deserializeSandboxWalkthrough(string)
```

Result shapes: success advance `{ ok:true, advanced:true, outcome:'confirmed', stepId, receiptId, checkpointId, expectedRevision, nextAction, snapshot }`; failed-receipt observation `{ ok:true, advanced:false, outcome:'failed', stepId, receiptId, recovery, failure, expectedRevision, snapshot }`; rejected call `{ ok:false, error, message, snapshot, ...expected* }`; undo/replay `{ ok:true, undone|replayed:true, checkpointId, restoredStepIndex, expectedRevision, nextAction, snapshot }`; idempotent retry `{ ok:true, idempotent:true, advanced:false, outcome, receiptId, checkpointId, applied, snapshot }`.

---

## 4. Safety invariants (test-enforced)

1. Core source has exactly one import (`node:crypto` `createHash`); no `node:fs`, `node:net`, `node:http`, `child_process`, `fetch(`, `Date.now`, `new Date`, `Math.random`, timers, `process.env/cwd`, file writers. **No network, no fs, synthetic only.**
2. All action/IO capability flags are `false`; every descriptor has `corePerformsAction: false` and `hostMustPerform: true`; no executable fields anywhere in an action object.
3. A step is never confirmed by copying or replaying its step id/revision: only a matching success receipt moves progress. Missing/malformed/mismatched receipts and stale/mismatched step/revision leave the snapshot untouched.
4. A failed receipt never advances, never sets a change/cleanup flag, never creates a checkpoint; `lastFailure` + step-specific recovery alternatives are recorded and the retry needs a new revision.
5. `change.proposed` only after a review receipt; `rejected`/`safeState` only after a reject receipt; `restored` only after a restore receipt; `cleanup.confirmed` and `status:'completed'` only after a cleanup receipt.
6. Undo/replay only via an existing checkpoint id with exact `expectedRevision` and role permission; after cleanup confirmed both are refused.
7. View/action builders and transition inputs are not mutated; snapshots and nested collections are frozen; identical inputs/clock give identical digests; descriptors contain no URL, absolute path or secret.
8. Role restrictions are data, not UI glue: `restricted-mobile`/`reviewer` cannot undo/replay; `developer` cannot cleanup; `operator` has no prompt/steer/review; each role's view hides non-path steps with reasons.

---

## 5. Verification

Commands from the worktree root (Node v24.15.0; `node_modules` local/git-ignored):

| Command | Result |
|---|---|
| `node --test packages/shall-product/test/sandboxWalkthrough.test.js` | **23 tests, 23 pass, 0 fail, 0 skipped** |
| `node --test packages/shall-product/test/*.test.js` | **882 tests, 882 pass, 0 fail, 0 skipped** (859 existing + 23 new) |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **2836 tests, 2789 pass, 0 fail, 47 skipped** (47 pre-existing opt-in/uninitialized skips; +23 over base 2813 tests) |
| `node scripts/secret-scan.mjs` | **passed: 1439 tracked text files, 0 findings** (current tree only) |

Test file map (23 tests): contracts/capabilities; source purity scan; five role policies; role-filtered views; owner 8-step happy path with descriptors/state per step; completed guard + idempotent old step/revision; missing/malformed/mismatched receipts never advance; failed receipt recovery + retry; failed receipts at review/reject/restore/cleanup don't claim changes; idempotent double-advance + conflict; undo from checkpoint + audit + old-receipt idempotency + fresh revision; undo to initial checkpoint; replay from checkpoint + fresh receipts; undo/replay permissions and post-cleanup refusal (incl. operator/developer paths); developer path; reviewer path; operator path; restricted-mobile path; serialize/deserialize and restart-exact; tamper detection across all entry points; deterministic digest + input immutability + frozen snapshots; injected clock + no-clock refusal + validations; descriptor data-only scan.

---

## 6. Limits, evidence labels and next steps

- **BUILT / FIXTURE_TESTED only.** H02 is **PARTIAL**: the pure state machine, role paths, expected results/recovery, checkpoints, persistence contract are in place; there is **no UI/onboarding surface, no route, no runtime wiring, no real host receipt producer, no packaged walkthrough**. No run used the owner's environment; all receipts are fixtures.
- **H03/H05 are not delivered here.** The step metadata provides the content hooks (expected result, recovery alternatives, permission descriptors, restricted-mobile path) that a later accessible help/onboarding UI can consume; keyboard/screen-reader/focus/zoom/reduced-motion/RTL/narrow-touch UI, screenshots, a11y matrix and real workflow coverage remain pending with the H01/H04/H05 UI work. This core never triggers an action and help never submits anything.
- **Steer descriptor ≠ shipped Steer.** H01's source scan found no Steer control at this base; the walkthrough exposes a descriptor only and asserts nothing about an existing `steer` control.
- **Receipts are observations, not authority.** The core cannot prove the host performed a step, that files really were restored, or that cleanup really happened; it guarantees the snapshot never claims success without a matching observed receipt. `verifySandboxWalkthrough` detects accidental corruption, not a recomputed malicious digest. No cryptographic signing, tenant isolation, storage or expiry policy is implemented.
- **No real qualification claim.** No Kiorly access, no real project/patient data, no provider/OAuth/device/Dock checks; R01–R08 remain untouched/deferred. This is not a GO verdict.
- **Next:** wire this core behind an opt-in onboarding/Help surface after the extraction boundaries; let the host implement real receipt producers for create/connect/prompt/steer/review/reject/restore/cleanup; add accessible UI (H04/H05) consuming `getSandboxWalkthroughView`; keep it optional and never point it at owner projects; then collect packaged UI evidence and update §16 status honestly.
