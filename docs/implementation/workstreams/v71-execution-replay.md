# V7.1 P1-08 — read-only execution replay (pure core)

**Status:** **BUILT · FIXTURE_TESTED — pure deterministic module and tests only. No runtime/UI wiring, no HTTP route, no persistence, no `index.js` re-export, no tool invocation, no execution authority.**
**Branch:** `swarm/v7-p108-execution-replay` · **Base:** `bba100e` · **Worktree:** `.worktrees/worker-283-execution-replay`
**Timeline:** tree-5b69afa374319480 · task `v71-p1-08`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-08 (+ P0-08, P0-11 criteria), `docs/implementation/workstreams/v7-p001-lifecycle.md`, `docs/implementation/workstreams/v7-p001-integration.md`, and the owner steer that the consolidated V7.1→V8.0 prompt is governing.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/executionReplay.js` | NEW — pure read-only execution replay core: timeline/stage reconstruction, issue detection, receipt confirmation, redaction, deterministic digest, read-only viewer |
| `packages/shall-product/test/executionReplay.test.js` | NEW — 23 tests: reorder, duplicates/conflicts, gaps, unknown events, inconsistent transitions, stale attempts, uncertain receipts, stop state, redaction, no side effects, fresh execution identity, digest |
| `docs/implementation/workstreams/v71-execution-replay.md` | NEW — this handoff |

No `app.js`, migration, `index.js`, UI/client, scheduler, prompt bridge, execution-policy runtime or integration runtime was touched. The module is not imported anywhere yet.

> **Import now:** `import { buildExecutionReplay, createExecutionReplayViewer } from '@shall/shall-product/src/executionReplay.js';`

## 2. Public API

```js
import {
  EXECUTION_REPLAY_SCHEMA,                 // 'shall.executionReplay.v1'
  EXECUTION_REPLAY_VERSION,                // 1
  EXECUTION_REPLAY_REDACTED,               // '[REDACTED]'
  EXECUTION_REPLAY_STAGES,                 // plan..stop (10, frozen)
  EXECUTION_REPLAY_CAPABILITIES,           // readOnly:true + all can*:false
  EXECUTION_REPLAY_RECEIPT_REQUIRED_STAGES,
  EXECUTION_REPLAY_EVENT_TYPES,            // known lifecycle event catalogue
  EXECUTION_REPLAY_STATUS_TRANSITIONS,     // runStatus transition graph
  ExecutionReplayError,
  buildExecutionReplay,                    // (input, options?) -> frozen DTO
  digestExecutionReplay,                   // (replay) -> 64 hex chars
  createExecutionReplayViewer,             // (defaultOptions?) -> frozen { schema, version, capabilities, replay }
  checkFreshExecutionIdentity,             // (replay, { operationId, authorizationId }) -> frozen check
} from './packages/shall-product/src/executionReplay.js';
```

- `buildExecutionReplay(input, options?)` is pure: no filesystem, network, timer, process, clock or randomness. The only dependency is deterministic SHA-256 over canonical JSON.
- `options`: `correlationId?`, `runId?` (scope selection), `sensitiveMarkers?: string[]` (literal strings removed from every emitted string). Without a selected scope a single run/correlation in the input is derived; multiple distinct values throw `scope_ambiguous_run_id` / `scope_ambiguous_correlation_id`.
- `ExecutionReplayError` carries `.code`: `invalid_input`, `invalid_replay`, `scope_ambiguous_run_id`, `scope_ambiguous_correlation_id`.
- The returned DTO is deeply frozen and never references input objects. The input is never mutated (tests compare a byte snapshot before/after and assert approvals/budget/ledger are unchanged).
- `createExecutionReplayViewer()` returns a frozen **viewer** with exactly `schema`, `version`, `capabilities`, `replay(input, options?)`. It has no `execute`, `cancel`, `retry`, `approve`, `reserveBudget`, `mutateLedger` or `run` member.
- `EXECUTION_REPLAY_CAPABILITIES`: `readOnly: true`, `requiresFreshAuthorizationOutsideReplay: true`, and **false** for `canExecute`, `canCancel`, `canRetry`, `canApprove`, `canInvokeTools`, `canWrite`, `canReserveBudget`, `canMutateLedger`, `canConsumeApproval`, `canCreateOperation`.

## 3. Input contract (single-run replay)

`input`: `{ correlationId?, runId?, title?, events?, receipts?, artifacts?, checkpoints?, approvals? }`.
All record arrays default to `[]`; a record missing `correlationId`/`runId` inherits the selected scope and raises a `missing_scope_field` warning. Records whose `runId`/`correlationId` differs from the selected scope are **excluded** and counted (`integrity.excludedRecords`, `excluded_out_of_scope`).

### Events (`events[]`)

Every event: `{ correlationId, runId, seq, timestamp, actor, type, status?, runStatus?, refs? }` plus optional `taskId`, `attempt`, `operationId`. `timestamp` may be ISO/epoch (`at` alias accepted). `actor` may be a string or `{ id/userId/actorId/name, role/type/kind }`. `seq` must be a positive integer; invalid events are dropped and counted (`invalid_event_seq`). Unknown fields are dropped (raw `content`, `body`, `output`, `prompt`, `messages`, `instructions` etc. are never copied and are counted in `redactions.strippedContentFields`).

- `type` is lower-cased and classified: a **stage name** (`plan`, `authorize`, `claim`, `execute`, `evidence`, `review`, `correction`, `integration`, `delivery`, `stop`) or a known lifecycle type in `EXECUTION_REPLAY_EVENT_TYPES` (for example `run_planned`, `run_authorized`, `attempt_claimed`, `prompt_queued`, `task_evidence_recorded`, `review_passed`, `review_defect`, `integration_enqueued`, `integration_delivered`, `stop_requested`, `run_cancelled`, `authorization_revoked`, `run_blocked`, `run_status`). Types that are neither are **unknown events**: they stay in `timeline` with `knownType:false`, `stage:null`, `applied:false`, plus `unknown_event_type` warning. Generic `run_status`/`status_changed` events carry `runStatus` (or use `status` as runStatus).
- `status` is the event claim outcome (lower-cased): success (`succeeded`, `success`, `completed`, `passed`, `ready`, `delivered`, `integrated`, `confirmed`, `ok`, `matched`, `accepted`, `verified`, …), failure (`failed`, `rejected`, `denied`, `expired`, `incomplete`, …), blocked, stopped, or started/pending (`started`, `pending`, `in_progress`, `requested`, `authorized`, `claimed`, `queued`, …). Unknown status → `unknown_event_status` warning and the type default claim is used. A stage-name event without a status defaults to `started`.
- `runStatus` is the **run-level lifecycle state snapshot**; only these values are accepted and transitions are checked against `EXECUTION_REPLAY_STATUS_TRANSITIONS` (ask, plan, authorized, executing, review, re_review, correction, ready_for_integration, blocked, stopping, cancelled, delivered). Unknown value → `unknown_run_status`; illegal transition → `inconsistent_status_transition` error and an `allowed:false` entry in `statusTransitions`.
- `attempt` + `taskId` drive stale-attempt detection. After a higher attempt is seen for the same task, a lower attempt is marked `stale:true`, `applied:false`, `stale_attempt` warning and cannot change stage state. `run_planned`, `plan_edited` and `run_resumed_to_plan` reset the attempt high-water mark.
- `refs` is recursively sanitized. Common top-level fields (`promptId`, `grantId`, `planRevision`, `phase`, `reason`, `approvalId`, `approvalIds`, `receiptId`, `receiptIds`, `artifactId`, `artifactId(s)`, `integrationId`, digests, `operationId`, etc.) are folded into `refs`; an ordinary `refs` object is recommended.

### Receipts (`receipts[]`)

`{ receiptId, correlationId?, runId?, seq?, timestamp?, actor?, action|kind?, status, eventSeq?, attempt?, taskId?, operationId?, refs? }`.

- Linking: `eventSeq`/`forSeq` (top-level or `refs`), or an event's `refs.receiptId`/`refs.receiptIds`, or a unique `operationId` match. A receipt with no link → `unlinked_receipt`; a link to a missing seq → `orphan_receipt`; multiple candidate matches → `receipt_link_ambiguous`. None of those can confirm anything.
- Receipt status is classified: success (`succeeded`, `success`, `completed`, `ok`, `confirmed`, `accepted`, `done`, `verified`), failure (`failed`, `error`, `denied`, `rejected`, `cancelled`, `expired`, …), pending/ambiguous (`pending`, `started`, `in_progress`, `unknown`, `ambiguous`, `timeout`, `unconfirmed`, `uncertain`) or unknown. Unknown → `unknown_receipt_status` and treated as ambiguous.
- Duplicate `receiptId`: identical payload is collapsed (`duplicate_receipt`, `duplicateCount`); differing payloads are both kept with `conflict:true` and `duplicate_receipt_conflict` error — neither can confirm.
- An attempt or operationId mismatch between receipt and linked event raises `receipt_attempt_mismatch` / `receipt_operation_mismatch` and the receipt cannot confirm.

### Confirm rule (never infer success)

For success claims in **execute, evidence, review, integration, delivery** (the `EXECUTION_REPLAY_RECEIPT_REQUIRED_STAGES`), the stage becomes `completed`/`confirmed:true` only when at least one linked success receipt exists and no linked receipt is failed, pending, unknown, conflicted, ambiguous or mismatched. Otherwise:

- no linked receipt → stage `uncertain`, `confirmed:false`, issue `missing_receipt`;
- pending/ambiguous/conflicting/mismatched receipt → stage `uncertain`, issue `ambiguous_receipt`;
- a linked receipt reports failure → stage `failed`, issue `receipt_contradicts_event`.

Plan / authorize / claim / correction are ledger stages: their success claim is trusted as recorded (authorization additionally checks referenced approvals, below). A failed or blocked claim sets the stage `failed` / `blocked`. An unknown event never contributes success.

### Artifacts (`artifacts[]`)

`{ artifactId|id, name?, ref?, mediaType?, sha256, bytes?, status?, timestamp|createdAt, actor?, seq?, taskId?, attempt?, operationId?, refs? }`.
Output is **content-free**: allowlisted metadata plus `ref`, `sha256`, `bytes`, `hashValid`. `sha256` must be 64 lowercase hex; anything else yields `sha256:null`, `hashValid:false` and `invalid_artifact_hash`. Any raw `content`/`body`/`text`/`data` is never copied. Artifacts are evidence context only — they do not confirm a stage by themselves. Duplicate ids are collapsed/flagged (`duplicate_artifact`, `duplicate_artifact_conflict`).

### Checkpoints (`checkpoints[]`)

`{ checkpointId|id, label?, name?, status?, timestamp?, actor?, seq?, lastEventSeq?, digest?, refs? }`.
Ordered by `lastEventSeq` then timestamp/id. `lastEventSeq` beyond the observed event stream → `checkpoint_beyond_stream` warning. Duplicate ids collapse/flag. A checkpoint is a read-only marker; it never mutates state.

### Approvals (`approvals[]`)

`{ approvalId|id, status: granted|approved|active|pending|denied|rejected|revoked|expired|..., scope?, actor?/approvedBy?, timestamp?, seq?, expiresAt?, digest?, operationId?, refs? }`.
Status normalized to `granted|pending|denied|revoked|expired|unknown`; unknown → `unknown_approval_status` warning. An authorization success event that references `approvalId`/`approvalIds` is checked against these records: missing/conflicted id → `missing_approval` and authorize stage `uncertain`; non-granted status → `approval_not_granted` and `uncertain`. An authorization that references no approval id is a trusted ledger record. Replay never marks an approval consumed/used and never evaluates wall-clock expiry (no clock); `expiresAt` is display metadata only. A supplied approval is reproduced read-only in `replay.approvals`.

## 4. Replay DTO (`shall.executionReplay.v1`)

```
{
  schema, version, readOnly:true, capabilities:{...},
  scope:{ correlationId, runId }, title,
  sourceCounts:{ events, receipts, artifacts, checkpoints, approvals, timelineEvents, excluded:{...} },
  timeline:[ { position, seq, timestamp, actor, type, status, runStatus, stage, knownType,
               taskId, attempt, operationId, refs, recordDigest, conflict, duplicateCount,
               applied, stale, afterStop, confirmed, uncertain, claim, receiptIds } ],
  stages:[ { stage, status, confirmed, uncertain, firstSeq, lastSeq, eventCount,
             attempts[], receiptIds[], issueCodes[] } ],           // exactly the 10 stages, in order
  outcome:{ status, claimedStatus, confirmed, uncertain, terminal, lastStage, lastSeq, observedStatus },
  stop:{ requested, resolved, pending, revoked, reason, requestedAtSeq, resolvedAtSeq, requestedBy },
  stopHistory[], statusTransitions:[ { seq, from, to, allowed } ],
  receipts[], artifacts[], checkpoints[], approvals[],
  integrity:{ complete, clean, errorCount, warningCount, gaps[], outOfOrderEvents,
              timestampOutOfOrder, duplicateEvents, duplicateEventConflicts, unknownEventTypes,
              unknownEventStatuses, unknownRunStatuses, invalidRecords, staleAttempts,
              inconsistentStageTransitions, inconsistentStatusTransitions, inconsistentTransitions,
              uncertainEvents, uncertainStages, missingReceipts, ambiguousReceipts,
              missingApprovals, excludedRecords },
  issues:[ { code, severity, message, seq?, stage?, ...numeric details } ],
  redactions:{ redactedFields, redactedValues, strippedContentFields, truncatedStrings },
  executionBoundary:{...}, observation:{ observedOperationIds[], observedAuthorizationIds[] },
  digest:'sha256:<64 hex>'
}
```

### Stage semantics and ordering

Stages are reconstructured in canonical event seq order (input array order is irrelevant to state). Prerequisites:
`plan → authorize → claim → execute → evidence → review → integration → delivery`;
`correction` requires `review`; `stop` can occur at any time. A missing prerequisite is an error `inconsistent_stage_transition` (when a sequence gap precedes the event it is a warning `stage_prerequisite_not_observed` instead). After a delivery has been seen, non-delivery/non-stop events are `transition_after_delivery` and not applied. `success` claims after a stop barrier are marked `afterStop:true`, `applied:false`, issue `success_after_stop`. `run_resumed_to_plan` clears the stop barrier and archives it in `stopHistory`.

Stage `status`: `not_started | started | completed | failed | blocked | uncertain | stopped`. `confirmed` is true only for a confirmed completion (or a trusted ledger completion). `uncertain` is true for an unconfirmed receipt-required success. Each stage carries first/last seq, event count, attempts, receipt ids and issue codes.

### Stop state

`stop` is the current barrier: `requested` (any stop/revoke/pending event or runStatus stopping/cancelled), `resolved` (`run_cancelled`, a `stop` success, or runStatus cancelled), `pending = requested && !resolved`, `revoked`, `reason` (`stop_requested` refs.reason), seqs and requestedBy. Pending stop → outcome `stopping`; resolved stop → `stopped`; a later late success cannot make it success. Completed `stop` stage = resolved; `started` = pending.

### Outcome and integrity

- Candidate outcome order: confirmed delivered → `delivered`; stop requested → `stopping`/`stopped`; otherwise from the last applied stage (`failed`, `blocked`, `uncertain`, `in_progress`; generic `run_blocked` → `blocked`); no applied events → `empty`.
- `integrity.clean = no gaps && no error-severity issues`. `complete = no gaps`.
- `outcome.confirmed = baseConfirmed && integrity.clean`. If the base outcome is `delivered` or `stopped` but integrity is not clean, `outcome.status` becomes `uncertain` with `claimedStatus` preserving the claim; `claimedStatus` is null otherwise.
- Warnings do not make the replay unclean: exact duplicates, out-of-order input, timestamp inversion, unknown event type/status/runStatus, stale attempts, orphan/unlinked receipts, invalid artifact hash, checkpoint beyond stream. Errors (missing/ambiguous receipt, contradictions, conflicts, gaps, stale evidence after stop, inconsistent transitions, missing approval, invalid records, …) do.
- `issues[]` is de-duplicated and sorted by seq/code/stage/canonical JSON. Messages are static text (no raw record values).
- `integrity.gaps[]`: `{ afterSeq, beforeSeq, missingCount, missingSeqs (capped at 100), truncated }`. Gaps are only between observed seqs — a stream starting at seq 5 is not classified as a gap before 5.
- Same seq with different payloads: `duplicate_event_conflict` error; both/all variants stay in `timeline` with `conflict:true` and none are applied to state. Same seq identical payload: collapsed, `duplicateCount`, warning.
- Out-of-order input (arrival order not monotonic by seq) → `out_of_order_event` warning + `integrity.outOfOrderEvents`; canonical timeline is still sorted by seq. A later seq with an earlier timestamp → `timestamp_out_of_order` warning.

### Deterministic digest

`replay.digest = 'sha256:' + digestExecutionReplay(replay)` where `digestExecutionReplay` returns the plain 64-hex SHA-256 of canonical JSON (object keys recursively sorted) of the DTO excluding `digest`. Identical input → identical DTO and digest; key order in input objects does not change the digest; meaningful changes (for example an artifact hash) do. Re-orderings that change the reported `outOfOrderEvents`/issues naturally produce a different digest. `digestExecutionReplay` can be used to verify a DTO. No wall clock is recorded (no timestamp of replay generation), so the digest is stable over time.

### Redaction

Output is constructed from explicit allowlists; unknown top-level fields are dropped. Raw content keys (`content`, `body`, `text`, `output`, `prompt`, `messages`, `attachments`, `instructions`, `stdout`, `stderr`, `data`, …) are stripped and counted. Sensitive keys (`token`, `secret`, `password`, `authorization`, `cookie`, `apiKey`, `privateKey`, `credential`, `session`, …) in retained `refs`/`scope` objects are replaced with `[REDACTED]` (key stays, value is gone). Every emitted string is scrubbed for `Bearer`/`Basic` credentials, JWT-looking values, `ghp_`/`github_pat_`/`AKIA`/`sk-` shaped tokens, `password=…`/`token:…` assignments, private-key blocks, and the literal `options.sensitiveMarkers`; matched values become `[REDACTED]`. IDs/status/type/actor are scrubbed too. `redactions` reports counts only (no values). The digest is over the redacted DTO.

## 5. Fresh execution boundary

`replay.executionBoundary` repeats the read-only flags and declares:

```js
newExecution: {
  operationId: null, authorization: null,
  freshOperationIdRequired: true, freshAuthorizationRequired: true,
  issuedOutsideReplay: true, reusable: false,
}
```

`replay.observation = { observedOperationIds, observedAuthorizationIds }` (sorted unique ids seen in events/receipts/artifacts/approvals: `operationId`, grant ids, approval ids). `checkFreshExecutionIdentity(replay, { operationId, authorizationId })` is a pure, read-only **check**, not a grant: it returns `{ fresh, reasons, operationId, authorizationId, grantsAuthorization:false, mustBeAuthorizedOutsideReplay:true }`. Reasons: `missing_operation_id`, `operation_id_reused`, `missing_authorization_id`, `authorization_id_reused`. A new execution must present a fresh operationId and fresh authorization from outside replay; nothing in the DTO can be consumed/reserved/replayed as authority. There is no function that executes, cancels, retries, approves or reserves budget.

## 6. Tests / evidence

Run (in `packages/shall-product`):

```bash
node --test test/executionReplay.test.js
npm test
```

Observed in this worktree (`swarm/v7-p108-execution-replay`, base `bba100e`):

- `node --test test/executionReplay.test.js` → **23 tests, 23 pass, 0 fail**.
- `npm test` (shall-product package) → **823 tests, 823 pass, 0 fail** (includes the 23 new).
- Full workspace `npm test` → observed totals are recorded in the worker commit report; shared checkpoint/register docs were not edited in this scoped worktree.

Coverage highlights:
- complete lifecycle: 8-event plan→authorize→claim→execute→evidence→review→integration→delivery stream with linked receipts/approval/artifact/checkpoint → all stages completed & confirmed, outcome `delivered` confirmed, 5 allowed status transitions, digest recomputes.
- reorder: reversed events/receipts → timeline sorted by seq, `out_of_order_event` warning, same stage state, deterministic on rerun.
- duplicates: exact seq duplicate collapses; conflicting seq duplicate keeps both with `conflict:true`, neither applied, unconfirmed outcome.
- gaps: seq 4–5 removed → gap record `[4,5]`, complete false, prerequisite warning, outcome `uncertain` + claimedStatus delivered, confirmed false.
- unknown events: kept in timeline, not applied, `outcome` still delivered.
- inconsistent stage transitions; illegal/unknown runStatus transitions.
- stale attempt: attempt 1 after attempt 2 → stale, not applied, current state intact; plan edit resets high-water mark so attempt 1 is fresh.
- uncertain receipts: missing, pending, conflicting duplicates, failed-contradicting, attempt mismatch, orphan/unlinked receipts; missing/ungranted approval.
- stop: pending `stopping`, resolved `stopped` confirmed, late success `afterStop` not applied; resume archives stop history.
- redaction: synthetic marker across event/receipt/artifact/approval + credential-shaped Bearer value → absent from `JSON.stringify(replay)`; `[REDACTED]` present; counts >0; artifact keys content-free; digest over redacted DTO.
- no side effects: input byte snapshot unchanged, repeated replay same digest, approvals still granted/not consumed, input budget/ledger fields not copied, viewer has only replay.
- fresh execution: reused operationId/authorization rejected; fresh pair accepted but `grantsAuthorization:false`; missing ids rejected.
- empty/malformed input handling, out-of-scope exclusion, ambiguous scope error.

## 7. Honest limits / not delivered

1. **Pure core only, unwired.** No runtime/HTTP/UI/DB/Scheduler integration, no viewer screens, no persistence. Nothing imports this module yet (no `index.js` re-export).
2. **P1-08 remains Partial.** This replay slice covers only the replay part; guided workspace onboarding, project health, versioned dependency graph and the rest of P1-08 remain absent. The register text was not rewritten.
3. **P0-08 / P0-11 are not complete.** Replay surfaces missing/ambiguous receipts and redacts secrets, but it is not an independent evidence gate and not the unified egress classifier/outbound ledger. It does not verify hashes against real artifacts, re-run tests or authenticate actors/approvals. Approval status is caller-supplied metadata.
4. **No semantic inference.** Event types/statuses/transition graph are a fixed known catalogue; anything else is surfaced as unknown. Stage prerequisites are heuristic structural rules, not a proof of correctness.
5. **Single-run scope per replay.** Multi-run correlation grouping, cross-run ordering and merge of concurrent attempts are not implemented; selecting one run/correlation is required when ambiguous.
6. **No clock/time checks.** No wall-clock expiry evaluation of approvals/leases, no "stale now" logic; timestamps are as recorded. No mutation means no lease expiry handling here.
7. **Redaction is pattern/allowlist based.** It cannot guarantee removal of arbitrary custom secret formats unless supplied as `sensitiveMarkers`; secrets embedded in unusual fields that were not allowlisted are dropped, but unusual *allowed* free-text fields are only pattern-scrubbed. `evidence`/prompt content is not part of the input contract at all — only refs/hashes/receipts.
8. **Receipts are trusted as recorded** once linked with a success status; the module cannot detect a forged receipt. Approval identity/authorization is not verified here (policy/owner routes are outside scope).
9. **Not tamper-evident.** The digest is integrity of the replay DTO computation only, not a signature/MAC of the source ledger. The caller must trust the source records.
10. **No reconnect/streaming.** Input is a finite in-memory snapshot; no event-store subscription, pagination or live updates.

**Prior claims reopened:** none. This adds an unwired pure core only; existing P1-08/P0-08/P0-11 Partial labels remain accurate and no runtime/UI claim is made.
