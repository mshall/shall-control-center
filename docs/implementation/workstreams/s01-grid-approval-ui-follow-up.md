# S-01 grid approval UI follow-up (worker w759-grid-ui)

Status: **BUILT + FIXTURE_TESTED (local VM only) · UNMERGED**

- Worktree: `.worktrees/worker-759-grid-ui` · branch `swarm/s01-grid-approval-ui`
- Base: `676ea6d4fc12d171b95a03b35113fcf3bfda35cc` (origin/main)
- Tree: `tree-5b69afa374319480` (S-01 P0 / S-02 P1)
- Product file changed: `apps/local-runtime/src/v3-client.js` only.
- New test: `apps/local-runtime/test/s01-grid-ui.test.js` (14 VM tests).
- Not edited: `app.js`, backend, help, pins, R01, `v3-style.css`, existing tests.

## What the UI now does

### Schedules → History (queued grid runs)

- When a loaded `/history` read contains a `queued` run with `requiresApproval: true`,
  the panel also reads `GET /api/v1/schedules/:id/delivery?limit=50` and renders the
  read-only delivery blockers, executor state, queued run ids, occurrence/attempt and
  `approval_required` badges.
- The **Request approval** button is offered only when the schedule is active, the run
  is queued and approval-required, it is not a manual `occ_now_*` occurrence, the
  viewer is the schedule owner (local/legacy or the verified signed-in owner), the
  delivery projection says `approval_required`, and no hard blocker is listed
  (`schedule_deleted`, `schedule_paused`, `schedule_expired`, `no_project_target`,
  `destination_archived`, `stop_control_barrier`). `executor_disabled`,
  `executor_timer_inactive` and `retry_backoff` do not block a request.
- Clicking it sends exactly `POST /api/v1/schedules/:id/approval-request` with
  `{ runId }` (no `ttlMs`, no actor/client authority). Loading text/disabled state is
  shown while in flight; success includes the returned `approvalId`/`status` and is
  explicit that the request only creates a pending approval (nothing is approved or
  executed). An `idempotent: true` response is reported as an existing request, not a
  new one.
- Failures show the mapped backend code/message and clear the optimistic busy state;
  no approval is assumed. The schedule list, history and delivery projection are
  re-read after every success or failure. A blocked/non-owner run shows an honest
  explanation instead of a button.

### Approvals → scheduled grid-run detail (revoke)

- Normalisation now carries only the allow-listed additive binding fields
  `runId`, `occurrenceId`, `attempt` from the approval context (still no raw payload).
- A grid approval (`kind: schedule.run_now` plus context/detail showing a scheduled
  run approval) shows its schedule / run / occurrence / attempt binding in the detail.
- Because `GET /api/v1/approvals` keeps status `approved` after consumption, the detail
  checks the schedule's append-only history (`GET /api/v1/schedules/:id/history`) for a
  matching `run_now_approval_consumed` or `run_approval_revoked` event. Revoke is not
  offered while that check is loading or errored, for consumed/revoked events, for
  `invalidated`/`rejected`/`expired` rows, for pending rows past expiry, for a missing
  run binding, for manual run-now rows, or for a non-owner viewer.
- For an unconsumed `pending`/`approved` grid approval owned by the viewer, **Revoke
  approval…** opens an in-app confirmation naming the schedule, run, occurrence,
  attempt, status and payload digest. Back closes the confirmation without sending.
  Confirm sends exactly `POST /api/v1/schedules/:id/approval-revoke` with
  `{ runId, approvalId }` and nothing else.
- Success refreshes `GET /api/v1/approvals`, invalidates the cached history (the next
  open re-reads it) and, when the Schedules panel is showing that schedule, reloads its
  history. The row is shown as the recorded `invalidated` status (never relabelled
  "revoked"). A `revoked: false` idempotent reply is reported honestly.
- Backend refusals are shown in the modal and as a "Revoke not recorded." banner; the
  approval list and history are re-read, no optimistic invalidation is kept, and a row
  the refreshed history reports consumed no longer offers revoke.
- A history read failure fails closed with a message and an explicit "Check schedule
  history again" button. Redaction covers the new operation text and binding fields.

## Verification

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/s01-grid-ui.test.js` | **14 pass / 0 fail** |
| `node --test apps/local-runtime/test/s02-approval-panel-ui.test.js` | **12 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-schedules-ui.test.js` | **7 pass / 0 fail** |
| `node --test apps/local-runtime/test/v10-h03-ui-copy-accuracy.test.js` | **7 pass / 0 fail** |
| `node --test apps/local-runtime/test/v7-approvals-ui.test.js` | **2 pass / 0 fail** |
| Combined focused run | **42 pass / 0 fail** (the two backend suites listed below could not be loaded) |
| `node --check apps/local-runtime/src/v3-client.js` | pass |
| `node scripts/secret-scan.mjs` | pass: 2602 tracked text files, 0 findings |
| `git diff --check` | pass |

Not run / limitation: `v7-schedule-grid-approval.test.js` and
`v7-schedule-run-now-approval.test.js` could not be imported in this worktree because
the workspace package link `@shall/shall-marketplace` is missing (ERR_MODULE_NOT_FOUND).
No backend file was changed. No browser/L4/live runtime test was run; all S-01 UI
evidence is synthetic Node-VM fetch-mock coverage.

## Stats / expected pins (no pins edited)

| File | Before | After |
|---|---|---|
| `apps/local-runtime/src/v3-client.js` | 34,805 lines · 2,937,681 B · `5c9922ddaea6bf157f2fa2a4937bedc7127ec41a896be815c12004604b6eaa55` | **35,330 lines · 2,970,898 B · `fb779aa9e8913e5ef666caca59e63dd1f1c388ff497a9056fa6764b7a83af947`** |
| `apps/local-runtime/test/s01-grid-ui.test.js` | new | 832 lines · 47,586 B · `1b2c981132188cc89a28972a8d2be2be8b4e2dfab2ca3b2f5612a27228958f81` |
| `apps/local-runtime/src/app.js` | 16,374 lines · 1,015,407 B · `4cf7faef504f6650d8ddd09418822bc3f673d8f8a62a3e7d7cf6f887fe1986f4` | unchanged |

The existing hash pins for `v3-client.js` are expected to be refreshed by the Lead
after integration; this branch did not touch any pin, R01, help or manifest file.

## Limits

- UI gates are convenience/fail-closed checks only. The backend remains the authority
  for schedule ownership, run binding, status, expiry and consumption.
- Consumption detection depends on the unpaginated schedule history response containing
  the matching `run_now_approval_consumed` event; a failed/unknown history read never
  offers revoke.
- Delivery is read only when history has queued approval-required runs; it is requested
  with `limit=50`, and runs outside a truncated window are shown as not offered.
