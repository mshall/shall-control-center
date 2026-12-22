# V6.5 concurrency fixes — follow-ups for OBS-1, OBS-2, OBS-3 (w160)

**Status:** BUILT + VERIFIED_TEST (new regression file 3/3; `v65-concurrency-stress` 16/16; full local-runtime suite 948 tests / 925 pass / 0 fail / 23 skipped; root `npm test` exit 0)
**Branch:** `swarm/v65-concurrency-fixes` · **Base:** `95b26545efe5cab6b1130be04b03aee841b0d2d5` · **Worktree:** `.worktrees/worker-160-concurrency-fixes`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, macOS arm64
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-concurrency-fixes`
**Commit:** HEAD of this branch (the commit containing this handoff; SHA reported in the worker completion message)

**Scope files (only these were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | OBS-1 winner attribution; OBS-2 `dispatch_frozen` blocker + claim fallback; OBS-3 `queue/command-conflict` codes + outbox code mapping |
| `apps/local-runtime/test/v65-concurrency-stress.test.js` | minimal expectation updates for T6 / T11 / T16 |
| `apps/local-runtime/test/v65-concurrency-fixes.test.js` | NEW — 3 deterministic regression tests (OBS-1, OBS-2, OBS-3) |
| `docs/implementation/workstreams/v65-concurrency-fixes.md` | this handoff |

`packages/shall-execute/src/scheduler.js` was **not changed**. Its `cancel()` reason write is
shared by owner cancel, emergency stop, queue delete and replace; the replace attribution is
corrected in the send-now route once the winning replacer actually owns the lease (§2). No
migration, other test, other doc, packaging or UI file was touched. Nothing was merged,
pushed or rebased. `node_modules` was installed locally only (`npm ci --ignore-scripts
--no-audit --no-fund`, 65 packages, git-ignored).

---

## 1. Observations fixed

| ID | Before (w159 matrix) | Fix | Evidence |
|---|---|---|---|
| **OBS-1** | Concurrent `onBusy:'replace'` (B, C) both called `scheduler.cancel(A, 'replaced by send-now of <contender>')`; last writer won the `cancel_reason` text, which could name the contender that then lost the claim (4/4 observed). | After the winning claim is observed, `attributeReplacementWinner(A, winner)` rewrites A's `cancel_reason` to `replaced by send-now of <winnerId>` (only when A is cancelled, `cancel_requested=1`, and the current reason is replace-authored). | New test OBS-1: 2-way ×6 + 3-way ×4 seeded-order races → `cancel_reason` names the winner every time, never the loser; stress T6 now asserts equality (not "winner-or-loser"). |
| **OBS-2** | `send-now` during an emergency `pause_workspace` freeze returned generic 409 `queue/claim-not-acquired` (`reasons:[{code:'claim_not_acquired'}]`), because the DB trigger rejected the claim and `promptDispatchBlockers` had no emergency check. | `emergencyDispatchBlockers(run)` wraps `emergencyControl.checkDispatch({promptRunId})` blockers as `{...blocker, code:'dispatch_frozen', message}` and is part of `promptDispatchBlockers`. `send-now` now returns 409 `queue/blocked` with the precise `dispatch_frozen` reason before the lane/groom/claim step. Both claim-not-acquired fallbacks re-check the freeze and map to the same `queue/blocked` payload. | New test OBS-2: freeze-first → 409 `queue/blocked`, `reasons[].code='dispatch_frozen'` with `stopId`, `control:'pause_workspace'`, `status`, `scope`; no worker, attempts/priority/created_at/version unchanged, no `sendNowGroom`; list + single `blockedReasons` show it; resume → 200 claimed. Stress T16 frozen-first branch updated. |
| **OBS-3** | Prompt-create with an already-used `commandId` and different `promptText` returned 409 `{error}` with no `code`. | Both conflict paths (existing-row check and the `UNIQUE constraint` fallback) now add `code: 'queue/command-conflict'` and keep the original message. The offline-outbox executor maps that queue-level code back to its own `command_conflict` conflict code so `v64-outbox-runtime`'s pinned contract/UI stays unchanged. | New test OBS-3: sequential + `Idempotency-Key` header + concurrent 6-request mixed-text batches → 409 `queue/command-conflict`, one row per commandId, winner text preserved, no extra conversation. Stress T11 adds the code assertion. |

---

## 2. Implementation details (`apps/local-runtime/src/app.js`)

### 2.1 OBS-1 — winner-attributed `cancel_reason`

```js
const attributeReplacementWinner = (replacedPromptId, winnerPromptId) => {
  try {
    db.prepare(`UPDATE prompt_runs SET cancel_reason = ?, updated_at = ?
        WHERE id = ? AND status = 'cancelled' AND cancel_requested = 1
          AND cancel_reason LIKE 'replaced by send-now of %'`)
      .run(`replaced by send-now of ${winnerPromptId}`, queueNowIso(), replacedPromptId);
  } catch { /* audit attribution only; the claim already succeeded */ }
};
```

- Called in both success branches of the `onBusy:'replace'` handler: `replaced_and_claimed`
  (fresh claim after cancellation) and `claimed` (the selected prompt already holds this
  scheduler's lease, e.g. a same-prompt concurrent replace).
- The update is conditional on a replace-authored reason and a cancelled row, so an emergency
  stop / owner cancel reason is never rewritten, and the failed-attribution path cannot fail
  an already-successful claim.
- `scheduler.cancel()` keeps its generic "latest cancel request writes the reason" behavior
  (emergency stop and owner cancel rely on it); only the replace audit text is corrected.

### 2.2 OBS-2 — precise `dispatch_frozen` blocker

- `emergencyDispatchBlockers(run)` calls `emergencyControl.checkDispatch({ promptRunId: run.id })`
  (the existing pure DB read; `checkDispatch` also evaluates `paid_only` correctly per prompt)
  and returns each blocker as `{ ...blocker, code: 'dispatch_frozen', message: 'dispatch is
  frozen by emergency stop <stopId> (<control>)' }`.
- Appended to `promptDispatchBlockers(run)`. `dedupeBlockers` now includes `stopId` in its key
  so two stops on the same scope are both reported.
- Consequences (all additive):
  - `POST /api/v1/prompts/:id/send-now` pre-check → 409
    `{ error:'prompt is blocked from dispatch', code:'queue/blocked', reasons:[dispatch_frozen...] }`
    before lane inspection, `sendNowGroom`, or `scheduler.tick()`; the freeze's DB trigger is
    therefore not hit and no attempt/priority/created_at/version churn occurs.
  - `GET /api/v1/prompts?projectId=` and `GET /api/v1/prompts/:id?projectId=` `blockedReasons`
    include the same `dispatch_frozen` object for queued/waiting prompts.
  - The send-now-next watcher and the goal-aware worker's `inFlight` gate already use
    `promptDispatchBlockers`, so they now also see the freeze.
  - Both former `queue/claim-not-acquired` return points use `claimNotAcquiredConflict()`:
    re-read the row after a failed claim; if a `dispatch_frozen` blocker exists → 409
    `queue/blocked` with those reasons (plus `replacedPromptId` where applicable); otherwise
    the previous `queue/claim-not-acquired` reason shape is returned.
- Non-frozen behavior is unchanged: lane-busy/block/next/parallel/replace and the generic
  claim-not-acquired error still apply when no freeze is active.

### 2.3 OBS-3 — stable command-conflict code

- `POST /api/v1/prompts` existing-`commandId` different-text path and the UNIQUE-constraint
  fallback both return `{ error: 'idempotency key was already used with a different prompt',
  code: 'queue/command-conflict' }` with HTTP 409. Message text is unchanged.
- The offline-outbox prompt-create executor's 409 branch maps `queue/command-conflict` to
  `command_conflict` (its own taxonomy; `v64-outbox-runtime.test.js` pins that code). Other
  409 codes pass through as before.

---

## 3. Minimal expectation updates in `v65-concurrency-stress.test.js`

| Test | Change |
|---|---|
| T6 (concurrent replace) | removed "winner OR loser" reason acceptance and the loser counter; now asserts `cancel_reason === 'replaced by send-now of <winnerId>'` and that it is not the loser's name; diagnostic text updated. |
| T11 (duplicate prompt create) | mixed-text 409 additionally asserts `body.code === 'queue/command-conflict'`. |
| T16 (emergency freeze vs send-now) | frozen-first sends now assert 409 `queue/blocked` with `reasons[].code === 'dispatch_frozen'`, `stopId === stopId`, `control === 'pause_workspace'`, and **no** `claim_not_acquired`; the claim-first branch is unchanged. |

No other assertion in the stress matrix was changed.

---

## 4. New regression file (`apps/local-runtime/test/v65-concurrency-fixes.test.js`)

Self-contained copy of the w159 harness patterns (loopback test IdP owner sign-in, temp-file
SQLite `createApp`, real scheduler with a Promise-gate worker, response recorder that fails on
any ≥500 or SQLite busy text). No model/provider/network call. Iterations:
`SHALL_V65_CONCURRENCY_FIXES_ITERATIONS` (default 6, clamp 1..40).

| Test | What it does |
|---|---|
| **OBS-1** `concurrent onBusy:replace attributes the cancelled run to the actual claim winner` | Per iteration: create project + A/B/C, claim A via send-now, run 2 concurrent `onBusy:'replace'` requests in a seeded-shuffled order → exactly 1 × 200 `replaced_and_claimed` + 1 × 409 `queue/lane-busy` (`cancel_acknowledged`, `project_lane_busy`); assert A `cancel_reason` names the winner only, winner running/lease owner, loser queued, worker starts `[A, winner]`, counts/list consistent, no `sendNowGroom`, drain. Adds a 3-contender (B/C/D) batch per SMALL iterations with the same attribution assertions. |
| **OBS-2** `send-now during a pause_workspace freeze reports dispatch_frozen before claiming` | Per iteration: freeze workspace (201 confirmed), `scheduler.tick()` twice → no worker, send-now → 409 `queue/blocked` with `dispatch_frozen` (`stopId`, `control`, `status`, `scope`), no `claim_not_acquired`, row unchanged (version/priority/created_at/attempts/lease/no groom), single + list `blockedReasons` carry it, counts/list consistent; resume → `send-now` 200 claimed → drain. Then SMALL concurrent freeze-vs-send-now races (alternating a 30 ms delayed stop body / immediate bodies) asserting either claim-then-emergency-cancel (`stop requested`, reconcile confirms) or freeze-first 409 `queue/blocked` `dispatch_frozen`, never both, no 5xx. |
| **OBS-3** `prompt-create commandId text conflicts carry queue/command-conflict` | Sequential create → 201; same text replay → 200 `idempotent:true`; different text (body `commandId` and `Idempotency-Key` header forms) → 409 `queue/command-conflict`, message unchanged, one row, winner text preserved, no extra conversation. Then per iteration 6 concurrent mixed-text creates (A/B) → one 201, same-text peers 200, other text 409 `queue/command-conflict`, one row with winner text, list/DB consistent. |

---

## 5. Verification evidence (final code in this worktree)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/app.js` and both test files | pass |
| `node --test apps/local-runtime/test/v65-concurrency-fixes.test.js` ×3 consecutive | **3 tests · 3 pass · 0 fail** each |
| `SHALL_V65_CONCURRENCY_FIXES_ITERATIONS=15 node --test apps/local-runtime/test/v65-concurrency-fixes.test.js` | **3 tests · 3 pass · 0 fail** (15 × 2-way + 4 × 3-way replace races, 15 × 6 mixed creates, 15 freezes + 4 freeze/send races) |
| `node --test apps/local-runtime/test/v65-concurrency-stress.test.js` | **16 tests · 16 pass · 0 fail · 0 skipped** |
| `SHALL_V65_CONCURRENCY_ITERATIONS=15 node --test apps/local-runtime/test/v65-concurrency-stress.test.js` | **16 tests · 16 pass · 0 fail · 0 skipped** |
| `node --test apps/local-runtime/test/v65-goals-queue-api.test.js apps/local-runtime/test/v64-emergency-api.test.js` | **22 tests · 22 pass · 0 fail** |
| `node --test apps/local-runtime/test/v64-outbox-runtime.test.js` | **8 tests · 8 pass · 0 fail** |
| `cd apps/local-runtime && node --test test/*.test.js` | **948 tests · 925 pass · 0 fail · 23 skipped · 60.4 s** (skips = pre-existing opt-in Chromium/live gates) |
| root `npm test` | **exit 0** (all workspace `node --test` summaries passed; local-runtime summary 948/925/0 fail/23 skipped, remote-relay 26/26) |

> **Note:** the full local-runtime suite rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json`
> as a pre-existing test side effect (same as w159). It was reverted with `git checkout --`
> after each full run so the commit contains only the four scoped files.

---

## 6. Limits / honest non-claims

- **Attribution timing:** the winner rewrite is a second conditional UPDATE executed
  synchronously after the winning claim is observed and before the 200 response is returned
  (not inside the scheduler's claim transaction). A concurrent GET in the short window between
  A's finalize and the winner's attribution could still observe an interim contender name; all
  post-response assertions (T6 and the new OBS-1 test) see the winning replacer.
- **Failed replacement:** if a replace cancels A but no contender eventually claims (e.g. the
  selected prompt is deleted/blocked or the lane is taken by another actor), `cancel_reason`
  keeps whichever cancel call wrote last (pre-existing behavior; not attributed). Only a
  successful replacement is winner-attributed.
- **scheduler.cancel unchanged:** non-replace concurrent cancels (owner cancel vs emergency
  stop etc.) keep last-writer semantics; the emergency stop reason still supersedes.
- **OBS-2 scope:** the freeze check is the existing `emergencyControl.checkDispatch` pure DB
  read and applies to queued/waiting prompts via `promptDispatchBlockers`; running prompts are
  still never mutated by send-now. Queue list reads now do one extra indexed emergency lookup
  per queued/waiting row (no caching added). Freeze-first is proven for a committed stop; the
  claim-not-acquired fallback re-check is covered by code path, not by a deterministic way to
  slip a freeze between the synchronous pre-check and `scheduler.tick()` (single event loop).
- **Harness:** single-process, in-process Hono `app.request`, one temp-file SQLite database,
  single loopback-IdP owner session; the worker body is a Promise gate (no model/provider/tool
  call). No multi-process / WAL / busy-timeout contention is claimed. Same limits as w159.
- **Outbox mapping** is specific to `queue/command-conflict` → `command_conflict`; other 409
  codes pass through unchanged.
- No new migrations, no API field removals/renames; claim-not-acquired reasons now also carry
  the existing `message` field.

---

## 7. Integration notes for the Lead

- `app.js` diff is additive and localized: `dedupeBlockers` key (`stopId`), new
  `emergencyDispatchBlockers` + one `reasons.push` in `promptDispatchBlockers`, prompt create
  409 code on both paths, outbox 409 conflict-code mapping, two helpers + calls in the
  send-now route. `scheduler.js` untouched.
- New test file is standalone and needs no env vars (loopback IdP started per test with
  `SHALL_TEST_ONLY_IDP=1` only around start; all env saved/restored).
- Suggested merge order: after w159 (`v65-concurrency-stress`); the expectation edits in
  `v65-concurrency-stress.test.js` are required for the fixed behavior (without them T16's
  frozen-first branch fails on `queue/blocked` vs `queue/claim-not-acquired`).
