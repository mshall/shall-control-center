# V7.1 P1-08 / P0-08 — lifecycle execution-replay adapter

**Status:** **BUILT · FIXTURE_TESTED — pure read-only adapter and tests only. No app.js/HTTP/UI/schema wiring, no persistence, no execution authority, no mutation of lifecycle state, approvals or budget.**
**Branch:** `swarm/v71-p108-lifecycle-replay-adapter` · **Base:** `5dc0bef` · **Worktree:** `.worktrees/worker-318-replay-adapter`
**Task ID:** SW-318/P1-08/P0-08 · **Timeline:** tree-5b69afa374319480
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/workstreams/v71-execution-replay.md`, `docs/implementation/workstreams/v7-p001-lifecycle.md`, `docs/implementation/workstreams/v7-p001-integration.md`, `packages/shall-product/src/executionReplay.js`

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/lifecycleReplayAdapter.js` | NEW — pure mapper from a persisted lifecycle run document + optional persisted integration state into `executionReplay.buildExecutionReplay` input; a frozen adapter bundle with the replay DTO, derived delivery check and notes; a read-only SQLite source loader |
| `apps/local-runtime/test/v7-p108-lifecycle-replay.test.js` | NEW — 11 tests using real `createV7LifecycleRuntime` + temp SQLite state for a complete defect→correction→re-review→delivery run, stop/resume, revocation, stale outcome, missing receipt/verifiedRefSha, redaction, queue mismatch, reruns and the read-only loader |
| `docs/implementation/workstreams/v71-p108-lifecycle-replay-adapter.md` | NEW — this handoff |

No `app.js`, route, schema/migration, `index.js`, UI/client, scheduler, `lifecycleRuntime.js`,
`lifecycleIntegration.js`, `executionReplay.js`, or package manifest was touched by this slice.
The adapter is not imported anywhere else yet.

## 2. Public API

```js
import {
  LIFECYCLE_REPLAY_ADAPTER_SCHEMA,          // 'shall.lifecycleReplayAdapter.v1'
  LIFECYCLE_REPLAY_ADAPTER_VERSION,         // 1
  LIFECYCLE_REPLAY_LIFECYCLE_SCHEMA,        // 'shall.v7Lifecycle.run.v1'
  LIFECYCLE_REPLAY_LIFECYCLE_KEY_PREFIX,    // 'v7.lifecycle.run.'
  LIFECYCLE_REPLAY_INTEGRATION_SETTINGS_KEY,// 'v7.lifecycle.integration.state'
  LIFECYCLE_REPLAY_CAPABILITIES,            // same read-only capability flags as the core
  LIFECYCLE_REPLAY_EVENT_TYPE_REMAP,        // the three stage-class remaps (see §3.1)
  LifecycleReplayAdapterError,
  mapLifecycleReplayInput,                  // (lifecycleDoc, integrationState?, options?) -> core input
  buildLifecycleReplay,                     // (lifecycleDoc, integrationState?, options?) -> frozen core DTO
  buildLifecycleReplayBundle,               // (lifecycleDoc, integrationState?, options?) -> frozen bundle
  verifyLifecycleReplayDelivery,            // (replay DTO) -> frozen delivery proof check
  loadLifecycleReplaySources,               // (db handle, runId) -> { lifecycleDoc, integrationDoc }
  replayLifecycleRunFromSqlite,             // (dbPath, runId, options?) -> frozen bundle (readOnly connection)
} from './apps/local-runtime/src/lifecycleReplayAdapter.js';
```

`options` accepts `{ sensitiveMarkers?: string[] }` and is passed to the pure replay
core's scrubber. The adapter also collects long literal `token`/`ownershipToken`
values found in the source and adds them to the marker set; these are never
copied into mapped refs.

`buildLifecycleReplayBundle` returns:

```js
{
  schema: 'shall.lifecycleReplayAdapter.v1', version: 1, readOnly: true,
  capabilities: { ... same readOnly/can*:false flags as executionReplay ... },
  lifecycle: { runId, correlationId, finalStatus, revision, eventCount, receiptCount },
  replay: { ...deeply frozen shall.executionReplay.v1 DTO... },
  delivery: {
    verified, outcomeConfirmed, outcomeStatus,
    integratedSha, verifiedRefSha, receiptId, eventSeq, reason,
    queue: null | { corroborated, candidateId, integratedSha, candidateSha, baseSha, reasons[] },
  },
  notes: [ ...deterministic adapter/source notes... ],
}
```

The bundle deliberately does **not** contain the unredacted mapped input: the core DTO is
the redacted product, while `mapLifecycleReplayInput` is an intermediate for callers that
want to invoke the core themselves. Treat that intermediate as source data (apply the
core's `sensitiveMarkers` when building a DTO from it, and do not expose it as a viewer).

## 3. Mapping contract (lifecycle persisted doc → replay core)

### 3.1 Events and stage reconstruction

`lifecycleDoc.events` is passed through with the persisted `seq`, `at`, `type`,
`attempt`, `taskId` and an allowlisted content-free `refs` subset. Unknown event
types are left to the core (`unknown_event_type`); they are never inferred as
success. Invalid/non-object records are omitted with an adapter note.

Three lifecycle event types are re-classified for the replay core's canonical
prerequisite order. The persisted type is always kept in `refs.originalType`, and
the mapping count is reported in `notes`:

| Persisted lifecycle type | Replay type | Why |
|---|---|---|
| `task_dispatch_intent` | `claim` | Lifecycle persists the task dispatch intent **before** `run_started`; as a claim-stage intent it satisfies `claim → execute` without changing the persisted sequence |
| `review_dispatch_intent` | `review` | It is the start of the independent review stage; lifecycle persists it before the later review outcome/correction events |
| `integration_integrating` | `integration` | Emitted by `lifecycleIntegration.js`, absent from the replay core's event catalogue; it is an integration-stage event |

Every other lifecycle type already exists in the replay core's catalogue. This
mapping is what makes the real lifecycle stream
`plan → authorize → claim → execute → evidence → review → correction → re-review →
ready_for_integration → integration → delivery` reconstruct without false
prerequisite errors. The core still reports real gaps/conflicts/unknown types.

`attempt` is passed for task/review events (so stale outcomes become
`stale_attempt`). Integration events use a **separate** integration attempt counter,
so their attempt is exposed only as `refs.integrationAttempt`, never as the core's
task/review attempt (avoiding a false stale attempt after review attempt 2).

`run_planned`/`plan_edited` carry a run-level `status` payload, not an event claim;
it is preserved as `refs.lifecycleRunStatus` and is not fed to the core as an event
status. The lifecycle ledger has no per-event `runStatus` snapshot. The adapter
derives a deterministic run-status transition only at lifecycle append points that
imply a state change (authorization, run start, review dispatch/outcome,
re-review, review pass, integration delivery, stops, resume, plan edits). It emits
`event.runStatus` only when the core's own `EXECUTION_REPLAY_STATUS_TRANSITIONS`
allows the transition; on an unsupported edge it stops deriving run statuses and
adds a note (it never converts a state-graph gap into a clean replay). The final
persisted `lifecycleDoc.status` is on `bundle.lifecycle.finalStatus`.

`run_authorized` references the current authorization grant through
`refs.approvalId` so a revoked current grant produces `approval_not_granted`
uncertainty. Grants invalidated by a later plan edit/resume are not treated as
current approvals.

### 3.2 Receipts (prompt outcomes)

Lifecycle receipts are `doc.receipts[]` records with
`{ id, at, kind:'prompt_outcome', phase, taskId, attempt, promptId, promptStatus,
accepted, verdict, evidenceDigest, outputDigest, ... }`. They are linked to the
specific outcome event(s) they support:

- by `promptId` when both carry it; or
- by `evidenceDigest` (+ attempt, taskId and review/task phase class) when the
  success event has no `promptId` (`task_evidence_matched`,
  `ready_for_integration`, etc.).

One prompt outcome can support more than one replay success claim (for example
`task_evidence_recorded` **and** `task_evidence_matched`, or `review_passed`
**and** `ready_for_integration`). The adapter therefore emits one derived receipt
per supported event, with a deterministic id (`<sourceId>@seq-<eventSeq>`) and the
original receipt id in `refs.sourceReceiptId`. `sourceCounts.receipts` is the
derived count, not `doc.receipts.length`. This is what allows the core's
receipt-required confirmation rule to pass on a real healthy lifecycle run.

Receipt status is normalised from `promptStatus`/`accepted` into the core
vocabulary: completed → success; failed/cancelled/denied → failure;
pending/unknown → uncertain. `accepted:false` on a completed prompt
(self-review refusal, stopped outcome) is a failed receipt, never confirmation.
Receipts with no matching outcome event are kept (unlinked) and surface a core
`unlinked_receipt` warning.

### 3.3 Delivery is confirmed only by delivery record + verifiedRefSha

The adapter creates a delivery receipt for the latest valid
`integration_delivered` event only when **all** of these source conditions hold:

- `lifecycleDoc.delivery` exists with `status:'delivered'` and commit SHAs
  `integratedSha` / `verifiedRefSha`;
- `verifiedRefSha === integratedSha` (both full 40- or 64-hex commit ids);
- `lifecycleDoc.status === 'delivered'`;
- the latest `integration_delivered` event has the same `integratedSha` (and, when
  present, the same `verifiedRefSha` / candidate);
- the lifecycle integration binding has the same candidate;
- when integration state is supplied, the queue candidate is `integrated` and
  its `integrated.integratedSha` (plus candidate/base SHAs when present) agrees.

Only then is the receipt `completed` with `refs.verified:true`; otherwise it is
`uncertain` (if a delivery record exists but failed validation) or absent (if no
delivery record exists), so the core reports `ambiguous_receipt` / `missing_receipt`.
`lifecycleDoc.status === 'delivered'` or an `integration_delivered` event alone is
never sufficient.

`verifyLifecycleReplayDelivery(replay)` re-checks the DTO: a successful,
`integration_delivered`-linked receipt with `refs.lifecycleDelivery === true`,
`refs.verified === true`, `verifiedRefSha === integratedSha`, a completed confirmed
delivery stage, and event refs that agree. It returns
`{ verified, outcomeConfirmed, outcomeStatus, integratedSha, verifiedRefSha, receiptId,
eventSeq, reason }`; `verified` is delivery proof only (it grants no authority),
and `outcomeConfirmed` additionally requires the whole replay to be clean
(`outcome.status === 'delivered' && outcome.confirmed`).

### 3.4 Artifacts, approvals and integration queue state

- **Artifacts** are content-free. File SHA-256s come from `doc.evidence[].observed`
  (`sha256`, bytes), test-output digests from `observed.outputSha256`, fallbacks
  from `tasks[].attemptArtifacts` (file + test-output hashes only), and file hashes
  from `doc.integration.bundle`. Only 64-lowercase-hex hashes are emitted; no
  `command`, test output, instructions, findings statements, conversations or raw
  content is copied. `refs` retain criterion/evidence ids, phase, satisfaction,
  stale flag and exit-code metadata only. Duplicate name+hash artifacts are
  collapsed.
- **Approvals** map the current `doc.authorization` grant to one core approval
  (`approvalId: grantId`, status `granted` or `revoked`, scope with
  planRevision/planDigest/goalDigest/mode, owner actor). Revocation also emits the
  lifecycle `authorization_revoked` stop event (`stop.revoked`).
- **Integration queue state** may be either the persisted integration doc
  (`{ schema:'shall.v7Lifecycle.integration.state.v1', queue, bindings }`) or a raw
  queue state (`{ queues }`). The adapter locates the binding/queue candidate by
  `doc.integration`/binding target + candidate id and cross-checks
  `candidate.status === 'integrated'`, integrated/candidate/base SHAs and queue
  checks (names/passed flags only; check `message`/output is never copied). When
  state is supplied but cannot corroborate, delivery is not verified and the
  reason codes are reported in `delivery.queue.reasons`/`notes`. When state is
  omitted, delivery relies on the lifecycle delivery record and its verifiedRefSha
  (note emitted).
- **Checkpoints:** lifecycle persists no checkpoint records; `checkpoints` is `[]`.

### 3.5 Redaction and immutability

The mapper allowlists event/receipt refs and strips `token`, `ownershipToken`,
`lease` tokens, diagnostic messages and other raw/free-text fields. `token` /
`ownershipToken` values (and supplied `sensitiveMarkers`) are also added to the
core's marker list. The core output scrubs credential-shaped strings and sensitive
keys, and reports counts only. The input doc and integration state are only read;
all emitted records/arrays are new objects. The replay DTO and bundle are deeply
frozen. Rerunning produces the same digest because no clock/wall-time fields are
included in the replay DTO.

### 3.6 Optional read-only SQLite loader

`loadLifecycleReplaySources(db, runId)` only calls
`db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?')` for
`v7.lifecycle.run.<runId>` and `v7.lifecycle.integration.state`; it does not
construct the lifecycle/integration runtimes. `replayLifecycleRunFromSqlite(dbPath,
runId)` opens `new DatabaseSync(dbPath, { readOnly: true })`, loads, builds the
bundle and closes the handle. Missing run → typed
`lifecycle_replay/run_not_found`. A missing integration row is allowed (`null`).

## 4. Tests / evidence

Run:

```bash
cd apps/local-runtime
node --test test/v7-p108-lifecycle-replay.test.js
```

Observed in this worktree (Node v24.15.0):

| Command | Result |
|---|---|
| `node --test test/v7-p108-lifecycle-replay.test.js` | **11 tests, 11 pass, 0 fail** |
| `node --test test/*.test.js` (full local-runtime package) | **1399 tests, 1352 pass, 0 fail, 47 skipped** (pre-existing opt-in skips), exit 0 |
| `npm test` (full workspace) | **3076 tests, 3027 pass, 0 fail, 49 skipped** (pre-existing opt-in skips), exit 0 |
| `npm run secret-scan` | **passed: 1489 tracked/untracked text files, 0 findings** |

Coverage:

1. A **real** `createV7LifecycleRuntime` run through
   plan→authorize→execute→evidence→review(defect)→correction→re-review(pass)→
   ready_for_integration→integration→delivered maps to a clean replay:
   all 33 events, stage statuses/confirmation, permitted status transitions
   (`plan>authorized>executing>review>correction>re_review>ready_for_integration>delivered`),
   receipt-confirmed evidence/review/delivery, expected approvals/artifacts,
   `outcome.status:'delivered'`, `confirmed:true`, and `delivery.verified:true`.
2. A real owner **stop** maps to `stop.requested/resolved`, completed stop stage,
   stopped outcome, no delivery verification; a real **resume** archives
   `stopHistory`, clears the current stop, drops the authorization grant and
   transitions `cancelled→plan`.
3. A real **authorization revocation** maps `stop.revoked:true`, approval status
   `revoked`, `approval_not_granted` at `authorize`, authorize `uncertain`, and an
   uncertain stopped outcome (never confirmed success).
4. A real **stale late worker outcome** (`outcome_rejected`,
   `lifecycle/stale-attempt`) maps to timeline `stale:true`, `applied:false`,
   `stale_attempt`, exactly one stale attempt, and leaves the evidence stage
   completed and the delivered outcome confirmed.
5. Missing `delivery` → delivery `uncertain` + `missing_receipt`; wrong
   `verifiedRefSha` → delivery `uncertain` + `ambiguous_receipt`;
   `doc.status:'delivered'` alone is insufficient.
6. Removing the review pass prompt receipt → review `uncertain` + `missing_receipt`,
   outcome `uncertain` (claimed `delivered`), `outcome.confirmed:false` even though
   the independent delivery receipt remains verified.
7. Two runs produce the same digest/bundle JSON; source doc JSON is byte-equal
   before/after; returned objects are deeply frozen; mutating a mapped input does
   not touch the source; `mapLifecycleReplayInput` yields fresh objects.
8. Redaction test injects `Bearer` title text, ownership tokens, an integration
   event token, a custom sensitive marker, a queue binding secret and a check
   message; none appear in the mapped input/DTO; redaction counts > 0; delivery
   still verifies with matching queue state.
9. Integration queue state corroborates delivery when integrated SHA matches; a
   queue integrated SHA mismatch makes delivery uncertain
   (`integration_queue_integrated_sha_mismatch`, `ambiguous_receipt`).
10. Temp SQLite file: full real lifecycle doc + integration state written, DB
    closed; `replayLifecycleRunFromSqlite` reproduces the direct bundle/digest;
    SHA-256 of the database file is unchanged before/after the readOnly loader and
    after injected readOnly source reads; missing run returns typed error.
11. Malformed lifecycle doc/options fail with typed `LifecycleReplayAdapterError`
    codes; `verifyLifecycleReplayDelivery(null).verified === false`.

The test lifecycle documents are produced by the real runtime with a deterministic
local prompt/worker fixture over a minimal SQLite schema containing the canonical
`workforce_settings` table and the owner/project scope rows. No provider, network
or real repository is used.

## 5. Honest limits / not delivered

1. **Unwired.** No app.js route, HTTP API, UI viewer, scheduler hook, package export
   map or runtime import uses this adapter yet. It is an additive, pure bridge
   only. P1-08/P0-08 remain Partial overall (onboarding, project health, dependency
   graph and the rest of those requirements are still absent).
2. **Receipts are re-attached, not re-created.** One lifecycle prompt receipt may
   become several replay receipts (one per success claim it supports). This is
   deterministic and backed by source `refs.sourceReceiptId`, but the counts are
   not a one-to-one census of `doc.receipts`.
3. **Event stage re-classification is semantic.** The three event types in §3.1 use
   a replay stage class that differs from the core's literal catalogue; the
   persisted type is in `refs.originalType`. If a future lifecycle event type is
   not in the core catalogue it stays unknown and cannot confirm anything.
4. **Derived run status is a reconstruction.** The lifecycle event ledger does not
   store per-event runStatus snapshots. The adapter derives them from append
   semantics for the common path and stops deriving on any transition the core's
   graph does not allow (with a note). It does not claim per-event status history
   for exotic paths; `bundle.lifecycle.finalStatus` is the persisted final value.
5. **Only the current authorization is an approval record.** Older grants that were
   reset by plan edit/resume are not synthesized as historical approvals. Expiry
   is never evaluated (no clock).
6. **Delivery is trusted as recorded after consistency checks.** The adapter
   re-checks the lifecycle delivery record's `verifiedRefSha` and event/queue SHA
   agreement, but it does not re-open git, re-read `refs/heads/<branch>`, re-run
   combined checks, verify artifact bytes, authenticate actors or detect a forged
   lifecycle record. The digest is a DTO computation, not a signature.
7. **Integration state corroboration is optional but strict when supplied.** If
   state is supplied and the run's binding/queue/candidate cannot be located or
   disagrees, delivery is not verified. If state is omitted, confirmation relies
   on the lifecycle delivery record alone (noted in `bundle.notes`).
8. **Truncated history is surfaced, not reconstructed.** The lifecycle runtime caps
   events at 2000; if the first observed `seq` is > 1 the adapter adds a note and
   the core adds a gap only between observed seqs (it does not invent missing
   events). Missing prompt receipts become `missing_receipt`, never inferred.
9. **Adapter input is intermediate.** `mapLifecycleReplayInput` returns source-shaped
   values (title/reason text may still contain user text); only the core replay
   DTO/bundle is redacted. Do not expose the mapped input as a viewer.
10. **Single run per replay.** The adapter maps one run id/correlation id and one
    integration binding; it does not merge multiple runs or multiple queues.

## 6. Handoff

- Import: `import { buildLifecycleReplayBundle, replayLifecycleRunFromSqlite } from
  './apps/local-runtime/src/lifecycleReplayAdapter.js';`
- Suggested future wiring (not in this slice): an owner-only GET route calls
  `replayLifecycleRunFromSqlite(dbPath, runId)` (or injected read-only DB) and
  returns `bundle.replay` / `bundle`; no mutating capability is exposed.
- Verification command: `cd apps/local-runtime && node --test
  test/v7-p108-lifecycle-replay.test.js`.
- Base for integrator: branch `swarm/v71-p108-lifecycle-replay-adapter`, commit
  recorded in the worker completion report. No shared files were edited, so this
  branch can be merged in any order with other new-file work.
