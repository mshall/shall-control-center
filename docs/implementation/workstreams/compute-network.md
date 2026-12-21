# Compute Network — lease claim + worker-reported execution receipt contract (V5 gap increment)

> **Status:** BUILT + SCOPED-TESTED (service layer only, not API/UI wired) · **Scope:** `packages/shall-product/src/computeNetwork.js` (+ test, this doc) · **As of:** 2026-12-21 (Asia/Dubai) · **Impact:** Medium
>
> Adds an explicit **claim → worker-reported receipt** contract on top of the existing compute leases. A bound worker with its current bearer token can claim an active, unexpired lease and later submit one immutable, idempotent receipt (`succeeded` / `failed` / `cancelled`) carrying a bounded summary, evidence references and artifact references. The coordinator records the contract; it **never sends or runs a command, never executes remote shell and makes no network call.**

## 1. Gap closed vs. remaining

| | In this increment | Remaining / explicitly out of scope |
| --- | --- | --- |
| Lease claim | `claimLease` lets the lease-bound worker claim an active, unexpired lease on an enrolled node with a fresh heartbeat, using its worker token. Writes an immutable `compute.lease_claim` audit row and returns the execution contract. | No coordinator-side scheduling/dispatch, no command/channel to the worker, no queue or callback. |
| Execution receipt | `submitLeaseReceipt` accepts a worker-reported terminal outcome with required summary, optional evidence/artifact references and optional start/finish timestamps. `succeeded` completes the lease; `failed`/`cancelled` release it (freeing capacity). | **No execution, verification or attestation.** Receipt content is self-reported by the worker and is not validated against real command output, artifacts or tests. No output logs are uploaded (references only). |
| Auth on the new boundary | Both writes re-verify the per-node bearer token in the service (`timingSafeEqual` hash comparison), and additionally require the node to have a configured token hash. Invalid, missing and other-node tokens are rejected; rotation invalidates the old token. | No enrollment approval, token expiry/TTL, one-time token consumption, OS keychain, cryptographic signing or device-attested identity. See §6. |
| Idempotency / immutability | Deterministic IDs `cnclaim_<leaseId>` and `cnreceipt_<leaseId>` in the existing `audit_events` table. Replaying an identical claim/receipt returns the stored record with no second write; a different receipt for the same lease is refused. Receipt insert + lease transition share one SQLite transaction. | No separate receipts table/index, no retention policy, no deletion API. Audit rows are not FK-bound to leases and remain after a lease row is deleted. |
| Lease lifecycle integration | Claimed leases remain `active` (still counted against capacity and renewable). Receipt transitions the lease to `completed` (succeeded) or `released` (failed/cancelled). Paused/revoked nodes still expire active leases. Late receipts cannot complete an expired lease. Existing `releaseLease` remains available for claim-free legacy flows. | No new lease statuses (`claimed`/`failed`), no schema migration, no change to `acquireLease`/`renewLease`/`releaseLease` behavior. |
| Read surfaces | `getLeaseClaim`, `getLeaseReceipt` and `listLeaseReceipts({ projectId, nodeId, outcome, limit })`. `summary()` adds `receipts` and `byReceiptOutcome`. | No HTTP routes or UI yet (see §7). Existing summary fields and note are unchanged. |
| Limits | Summary ≤ 4,000 chars; evidence ≤ 50 non-empty strings ≤ 1,000 chars each; artifactRefs ≤ 100 non-empty strings ≤ 1,000 chars each; list limit 1–500 (default 100). Duplicate list entries are trimmed/deduplicated. | No cumulative storage quota per project/worker. Evidence is stored inline as JSON text in `audit_events.payload_json`. |

Existing heartbeat, node-token, rotation, lease acquire/renew/release/expiry, pause/revoke and recovery behavior is unchanged.

## 2. Contract flow and state transitions

```
acquireLease (existing)                claimLease                        submitLeaseReceipt
  node enrolled + fresh heartbeat  ──▶  bound worker + current token  ──▶  bound worker + current token
  active lease, capacity available       active, unexpired lease            claim exists, lease still active + unexpired
                                         fresh node heartbeat               node enrolled
                                         no existing claim                  outcome: succeeded → completed
                                                                                     failed/cancelled → released
```

| Trigger | Preconditions on first write | Lease status after | Audit/result |
| --- | --- | --- | --- |
| `claimLease` | Token matches node hash; node has hash; `workerId === lease.worker_id`; lease `active`; `lease_expires_at > now`; node `enrolled`; node heartbeat fresh (< 5 min) | `active` (unchanged) | `compute.lease_claim` payload; id `cnclaim_<leaseId>` |
| `submitLeaseReceipt` outcome `succeeded` | Token matches node hash; node has hash; `workerId === lease.worker_id`; existing claim for lease; lease `active`; not expired; node `enrolled` | `completed` | `compute.lease_receipt` payload; id `cnreceipt_<leaseId>` |
| `submitLeaseReceipt` outcome `failed` or `cancelled` | Same as above | `released` | Same audit row; `leaseStatusAfter: 'released'` |
| Replay of identical claim/receipt | Token still matches the node's **current** hash; `workerId` matches lease | Unchanged | Original record returned; no second audit row |
| Receipt with different content after a receipt exists | Token/worker valid | Unchanged | Throws `a different execution receipt is already recorded for this lease` |
| Claim/receipt without configured node token hash (legacy) | — | Unchanged | Throws `compute worker token auth is required for lease claims and receipts` |
| Receipt without a claim | Token/worker valid, normalized payload valid | Unchanged | Throws `lease must be claimed before a receipt can be submitted` |
| Receipt on a lease that expired in the meantime | — | `expired` (lazily set) | Throws `lease expired; receipt not accepted`; no receipt row written |

Idempotent replay of a claim/receipt is allowed even after the lease has reached a terminal status, as long as the caller still authenticates as the bound worker with the current node token and the receipt content matches. This makes worker retries safe without resurrecting or re-completing a lease. `getLeaseClaim`/`getLeaseReceipt` are unauthenticated service reads, matching `getLease`/`listLeases`; HTTP routes must apply owner authorization (see §7).

## 3. Service API (`@shall/shall-product`; exported via existing `export * from './computeNetwork.js'`)

```js
import { ComputeNetworkService, LEASE_RECEIPT_OUTCOMES } from '@shall/shall-product';
const svc = new ComputeNetworkService(db);

// Both mutations require the lease-bound workerId and the current per-node worker token.
const claim = svc.claimLease(leaseId, { workerId: 'worker-1', workerToken });
const receipt = svc.submitLeaseReceipt(leaseId, {
  workerId: 'worker-1',
  workerToken,
  outcome: 'succeeded',                         // LEASE_RECEIPT_OUTCOMES: succeeded | failed | cancelled
  summary: 'Unit tests passed on the worker.',  // required, trimmed, <= 4000 chars
  evidence: ['test: node --test passed'],       // optional, <= 50 strings <= 1000 chars
  artifactRefs: ['reports/local-test.log'],     // optional, <= 100 strings <= 1000 chars
  startedAt: '2026-12-21T10:00:00.000Z',        // optional ISO-8601
  finishedAt: '2026-12-21T10:05:00.000Z',       // optional ISO-8601; not before startedAt
});

svc.getLeaseClaim(leaseId);                              // claim object | null
svc.getLeaseReceipt(leaseId);                            // receipt object | null
svc.listLeaseReceipts({ projectId, nodeId, outcome, limit }); // receipts[] (newest first, max 500)
svc.summary();                                           // + receipts, byReceiptOutcome
```

**Claim object** (`compute.lease_claim` payload, also returned by `claimLease` / `getLeaseClaim`):

```
{ id: 'cnclaim_<leaseId>', leaseId, nodeId, projectId, workerId, taskRef, classification,
  leaseExpiresAt, claimedAt,
  execution: {
    mode: 'worker_reported_only', coordinatorExecutes: false, workerExecutesLocally: true,
    outcomes: ['succeeded','failed','cancelled'],
    limits: { summaryMaxChars: 4000, evidenceMaxItems: 50, evidenceMaxChars: 1000,
              artifactRefsMaxItems: 100, artifactRefMaxChars: 1000 }
  } }
```

**Receipt object** (`compute.lease_receipt` payload, also returned by `submitLeaseReceipt` / `getLeaseReceipt` / `listLeaseReceipts`):

```
{ id: 'cnreceipt_<leaseId>', leaseId, nodeId, projectId, workerId, taskRef, classification,
  claimId: 'cnclaim_<leaseId>', outcome, summary, evidence: [...], artifactRefs: [...],
  startedAt, finishedAt, fingerprint: '<sha256 hex>', recordedAt,
  leaseStatusAfter: 'completed' | 'released' }
```

`fingerprint` is the SHA-256 of canonical JSON (`outcome`, `summary`, trimmed/deduped lists, normalized timestamps). It is a content-equality/idempotency aid only — **not a signature or attestation**.

Validation throws before any write: missing/invalid token, wrong worker, unknown lease; invalid outcome; blank/oversized summary; non-array/oversized/blank evidence or artifactRefs entries; malformed or reversed timestamps; invalid list outcome/limit.

`summary()` adds:

```
receipts: <number of compute.lease_receipt rows>,
byReceiptOutcome: { succeeded?: n, failed?: n, cancelled?: n }
```

It counts all receipt audit rows (same unscoped lease-count behavior as existing `summary`), and its note remains `… no task execution is started by a lease record.`

## 4. Validation and gate order

1. Lease exists (`compute lease not found`).
2. Node exists.
3. Node has a configured token hash and the supplied token matches it (`compute worker token auth is required…` / `compute worker token is missing or invalid`).
4. `workerId` is non-empty text ≤ 160 chars and equals `lease.worker_id` (`worker does not hold this lease`).
5. For receipts: normalize/validate outcome, summary, evidence, artifactRefs, timestamps and compute fingerprint.
6. If a claim/receipt already exists: return it when identical (receipt fingerprint equal), otherwise throw conflict. This happens before current-status checks so retries are safe after terminal states.
7. First claim only: lease `active`; `lease_expires_at > now` (otherwise lazily expire and throw); node `enrolled`; node heartbeat fresh (< 5 min).
8. First receipt only: claim must exist; lease `active`; `lease_expires_at > now` (otherwise lazily expire and throw); node `enrolled`.
9. Transaction re-checks existing receipt/lease state before inserting the audit row and updating the lease with `WHERE status = 'active'`.

Claim writes do not re-check node classification/permissions (those gates remain at `acquireLease`); the receipt path does not require a fresh heartbeat at completion — only an active, unexpired lease on an enrolled node.

## 5. Storage, idempotency and concurrency

- **No migration.** Both record types live in existing `audit_events` (`id`, `ts`, `user_id` = node owner, `project_id`, `action`, `payload_json`). Actions: `compute.lease_claim`, `compute.lease_receipt`. IDs are deterministic per lease, so a lease can have at most one claim and one receipt.
- **Atomicity.** Claim insert and receipt insert + lease status update run inside `BEGIN IMMEDIATE … COMMIT` (or a caller's existing transaction via `db.isTransaction`). Any thrown error rolls back the partial write. Expiry found inside the receipt transaction is committed as `expired` (returned sentinel) before the error is thrown, so no receipt row is stored.
- **Replay safety.** Identical receipt content → stored receipt returned, lease `updated_at` unchanged, one audit row. Different content → error. Different worker → error. Rotated token → old token fails auth; new token can replay an identical receipt or claim.
- **Capacity.** Claimed leases remain `active`, so `acquireLease` capacity still counts them. Only a terminal receipt or existing release/expiry/pause/revoke frees the slot. `failed`/`cancelled` receipts set lease status to `released` so capacity is freed without claiming success.

## 6. Security boundary and limitations

- **No execution and no network.** This service never builds, validates or dispatches shell commands; it stores what a worker reports. There is no OS sandbox, command allowlist, working-directory boundary, env filtering, process launch, log streaming or artifact transfer in this increment. A worker receiving a lease is trusted to enforce its own execution permissions locally.
- **Auth scope.** New claim/receipt methods enforce the existing per-node hash token in the service and **do not honor the legacy "no hash means allowed" fallback**. Legacy no-hash nodes may still use existing heartbeat/acquire/renew/release; they must be rotated (`rotateNodeToken`) before claiming or submitting receipts. Existing routes' `denyWorker` helper currently returns true for legacy no-hash nodes, so new routes need a strict check (see §7).
- **Not implemented / remains open:** enrollment approval and expiry, token TTL/one-time consumption, cryptographic signing or worker attestation, OS keychain, worker install/bootstrap manifest, LAN discovery, repository/artifact transfer, automatic scheduling, coordinator execution, receipt verification and dedicated schema/index. These are documented V5 gaps still open after this increment.
- **Trust model.** Evidence/artifact references and timestamps are worker-supplied strings, length-bounded and deduplicated, not verified. Treat them as untrusted text when rendering (escape HTML in UI). A SHA-256 content fingerprint does not prove who ran anything.

## 7. API / UI wiring still needed (out of this worker's scope: `apps/local-runtime/src/app.js`, client, shared docs)

1. **Strict worker auth helper** in `app.js` for the new routes, e.g. look up the lease → node and require `node.workerAuthConfigured && computeNetwork.verifyNodeToken(node.id, c.req.header('x-compute-worker-token') ?? null)`, returning `401` otherwise. Do not reuse only the legacy-allowing `denyWorker` for these two writes. The service re-verifies regardless.
2. Suggested routes (all under existing auth middleware; owner checks for reads):
   - `POST /api/v1/compute/leases/:id/claim` — worker token header; body `{ workerId }`; strict worker check for the lease's node; `computeNetwork.claimLease(id, { workerId: body.workerId, workerToken })` → `200` claim object.
   - `POST /api/v1/compute/leases/:id/receipt` — worker token header; body `{ workerId, outcome, summary, evidence?, artifactRefs?, startedAt?, finishedAt? }`; strict worker check; `computeNetwork.submitLeaseReceipt(...)` → `200` receipt object (validation errors via `productError` 400; consider mapping receipt-conflict errors to 409).
   - `GET /api/v1/compute/leases/:id/claim` and `GET /api/v1/compute/leases/:id/receipt` — owner-authorized read (`getLeaseClaim` / `getLeaseReceipt`), 404 when absent.
   - `GET /api/v1/compute/receipts?projectId=&nodeId=&outcome=&limit=` — owner-authorized `{ receipts: computeNetwork.listLeaseReceipts(...) }`. **The service method is not owner-scoped**, so the route must validate that the requested project/node belongs to the owner (or pass only owner-visible project ids) before returning.
   - Existing `GET /api/v1/compute/summary` automatically gains `receipts` and `byReceiptOutcome` (no route change required); existing lease list/status endpoints are unchanged.
3. **UI (Compute Network view):** show per-lease claim state (`getLeaseClaim`) and terminal receipt outcome/recordedAt; add an owner-readable receipt detail (outcome badge, summary as text, evidence and artifact refs rendered as text/links only with escaping, no HTML injection). Summary cards can show receipt counts by outcome. Receipt/claim submission is a **worker-side** action using the worker-held bearer token; an owner browser should not be the primary submitter. If a manual simulation control is added, reuse the existing token modal/localStorage pattern, pass `workerId` exactly as bound to the lease, and label the result worker-reported — never imply the coordinator ran the task.
4. **Tests to add with wiring:** HTTP tests that new claim/receipt routes reject missing/wrong tokens (401), reject legacy no-hash nodes for new routes, accept the bound worker's token for claim + receipt, and leave existing `/api/v1/compute` flows unchanged; client/browser evidence for receipt display (not produced here).
5. **Shared docs/traceability:** update `ARCHITECTURE_DECISIONS.md`, `V5_ADDENDUM_TRACEABILITY.md`, `CURRENT_CHECKPOINT.md`, `NEXT_ACTIONS.md`, `TEST_EVIDENCE.md` after integration to record migration-free `audit_events` storage and remaining V5 compute gaps (enrollment approval/expiry, token TTL/keychain, install/discovery, artifact transfer, real execution/scheduling).

## 8. Verification

Run from the worktree root:

```bash
node --test packages/shall-product/test/computeNetwork.test.js
node --test packages/shall-product/test/*.test.js
node --test apps/local-runtime/test/v5-compute-network-api.test.js
```

- `packages/shall-product/test/computeNetwork.test.js`: **5/5 pass** — 2 existing tests unchanged + 3 new tests covering:
  - claim auth (missing/wrong/other-node token, legacy no-hash refusal, rotation enabling auth), bound-worker and active/unexpired/fresh-heartbeat gates, idempotent repeat claim with one audit row, missing lease;
  - receipt validation (outcome, summary bounds, evidence/artifactRefs bounds/types, timestamp format and order), receipt-before-claim refusal, successful completion with normalized evidence/fingerprint and lease `updatedAt`, duplicate replay returning the same record with no extra audit row, differing-content conflict, list filters and invalid filters, rotation invalidating old token while allowing replay with the new token, capacity not reopened by receipt, summary receipt counts;
  - `failed`/`cancelled` receipts releasing capacity (`released`), late receipt rejection leaving the lease `expired` with no receipt row, receipt after claim-free release refusal, legacy no-hash refusal on both new operations, cross-node token refusal.
- `packages/shall-product/test/*.test.js`: **150/150 pass**.
- `apps/local-runtime/test/v5-compute-network-api.test.js`: **1/1 pass** (existing HTTP flow — registration, token rotation, heartbeat, lease lifecycle, expiry, pause/revoke, summary — unchanged).

**Limits of this evidence:** service-layer unit/integration tests only. No HTTP route, client/UI, browser, real worker process, OS sandbox, network transfer or cryptographic attestation exists for this increment; no migration was added; no enrollment approval/expiry or one-time token consumption is implemented.
