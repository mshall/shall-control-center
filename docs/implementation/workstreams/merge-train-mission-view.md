# W823 — Merge Train Mission Control projection (read-only UI model)

**Status:** BUILT · FIXTURE_TESTED — pure deterministic projection + 31 synthetic tests
(31/31 pass). **No live UI or route wiring yet**; this is the projection module only.
**Task:** MERGE-TRAIN-MISSION-VIEW P1 · **Tree:** `tree-5b69afa374319480` ·
**Worker:** `w823-merge-train-mission-view` · **Branch:** `swarm/merge-train-mission-view` ·
**Base HEAD:** `32c6857b7e` · **Date:** 2026-12-26.
**Mode:** local-only — no push/PR/fetch/`origin`/gh, no Kiorly, zero spend/credentials/network;
synthetic tests only; no full L4; no pins/R01 edits; no edits to `app.js`,
`v3-client.js`, `lifecycleIntegration.js`, provider code or other workers' files.

**Files added (three; no existing file changed):**

- `packages/shall-product/src/mergeTrainMissionView.js` — pure projection module
- `packages/shall-product/test/mergeTrainMissionView.test.js` — 31 synthetic tests
- `docs/implementation/workstreams/merge-train-mission-view.md` — this document

`packages/shall-product/src/index.js` was **not** edited: import the module by its direct source
path (see §5) until a later wiring change adds the export.

**Read for the input contract:** `docs/implementation/workstreams/w805-merge-train-runtime-wiring.md`,
`w808-merge-train-provider.md`, `w813-merge-train-governed-evidence.md`,
`w820-governed-merge-train-independent-audit.md`, `w821-governed-merge-train-audit-fixes.md`, and
the actual `lifecycleIntegration.mergeTrainStatus()` payload plus `mergeTrainProviderRuntime`
`describe()`/preflight shapes.

---

## 1. What this is (and what it is not)

A read-only, content-free, bounded **Mission Control projection** of the owner-only
`GET /api/v1/v7/local-ci/merge-train/status` payload. It turns the raw lifecycle-integration
status into a UI-safe model with mode flags, queue summary, composed-review and delivery-evidence
authorization summaries, pending-seal validation states, last-run summary, severity-tagged
alerts and actionable blockers. It is the input side of the Mission Control/merge-train gap.

It is:

- **Pure** — no `fetch`, no filesystem, no timers, no randomness, no persistence, no mutation.
- **Clock-free** — time comes ONLY from the caller's explicit `options.now`; `Date.now()` is
  never called (verified by a test that makes `Date.now` throw).
- **Read-only** — `readOnly:true`, `actionsAvailable:false` on every model, including the
  `unavailable` fallback. `ownerRoutes` is a static, content-free catalogue of existing owner
  route names for the UI's future links only; this module never calls them.
- **Content-free** — output is assembled from an explicit whitelist per field. Raw status fields
  are never spread or copied. Diffs, command output, criteria text, changed-file lists, policy
  bodies, seal `options`, writer ids/tokens and unknown properties are not read. Token-like
  property names (e.g. `token`, `idempotencyKey`, `secret`) are never copied.
- **Bounded** — arrays and strings are capped; counts are computed before truncation; truncation
  sets `diagnostics.truncated` (and lowers `state` to `degraded`).
- **Deterministic / frozen** — identical input + explicit now yields byte-identical JSON;
  ordering is fixed by sort keys; the returned object graph is deep-frozen and the input is
  neither mutated nor frozen.

It is **not** the live UI, a route change, or a server reconciliation engine. It does not verify
git trees/parents/ancestry, does not read the persisted integration doc, and never fabricates
progress, percentages or ETA. See §6.

---

## 2. Public API

```js
import {
  buildMergeTrainMissionView,
  MERGE_TRAIN_MISSION_VIEW_SCHEMA,     // 'shall.missionControl.mergeTrainView.v1'
  MERGE_TRAIN_MISSION_VIEW_VERSION,    // 1
  MERGE_TRAIN_STATUS_SCHEMA,           // 'shall.v7Lifecycle.mergeTrain.status.v1'
  MERGE_TRAIN_PENDING_SEAL_SCHEMA,     // 'shall.v7Lifecycle.mergeTrain.deliveryPendingSeal.v1'
  MERGE_TRAIN_OWNER_ROUTES,
  MERGE_TRAIN_MISSION_VIEW_LIMITS,
} from '/path/to/repo/packages/shall-product/src/mergeTrainMissionView.js';

const view = buildMergeTrainMissionView(rawStatus, { now: new Date().toISOString() });
```

`buildMergeTrainMissionView(rawStatus, options = {})` **never throws on bad input**: it returns a
deep-frozen `unavailable` model with fixed reason codes instead.

| option | meaning |
|---|---|
| `now` | Explicit clock (`ISO string`, epoch ms number, or `Date`). Required for TTL math. Omitted ⇒ TTL fields are `null` and authorization states become `unknown`; invalid ⇒ `diagnostics.codes` gets `now_invalid`. **No wall clock is read.** |
| `pendingSeals` | Optional owner-supplied array of `mergeTrainDeliveryPendingSeals` snapshots. Current GET status does **not** expose them (§4). Also accepted from an additive `rawStatus.pendingSeals` array if a route later adds it. |
| `runSummaries` | Optional owner lifecycle-run summaries (e.g. from `GET /api/v1/v7/lifecycle/runs/:runId`) used only to count `evidenceGate.verdict` values. Current GET status does not expose per-run verdicts (§4). |
| `lastRun` | Optional last-run summary override. Defaults to `rawStatus.lastRun`; `null` is allowed. |

### 2.1 Top-level shape

```
{
  schema, version, sourceSchema, readOnly: true, actionsAvailable: false,
  state: 'ready' | 'degraded' | 'unavailable',   // projection health, not train health
  reasonCodes: [...],                            // = diagnostics.codes
  now: '<ISO>' | null,                           // normalised explicit now
  mode: { providerConfigured, missingProducers, mergeTrainGate, w781GovernedAlways,
          localCIGateMode, lifecycleEvidencePolicy, lifecycleEvidenceCompat,
          lifecycleEvidenceRequired },
  queue: { digest, countsByStatus, totalQueues, returnedQueues, queuesTruncated,
           totalCandidates, returnedCandidates, truncated, queues, candidates },
  composedReview: { required, exists, state, invalidReasons, latest },
  deliveryEvidence: { requiredForGovernedDelivery, state, invalidReasons, latest },
  pendingSeals: { exposed, source, state, count, validCount, invalidCount, returned,
                  truncated, validationScope, seals, reasonCodes },
  lastRun: { ... } | null,
  alerts: [{ code, severity }],
  blockers: [{ code, severity, needed, routeId, ... }],
  ownerRoutes: [{ id, method, path, purpose }],
  diagnostics: { codes, redactions, truncated },
}
```

`state` describes the **projection**: `ready` = no field diagnostics/truncation;
`degraded` = at least one field was unknown/malformed/redacted/truncated (see
`diagnostics.codes`); `unavailable` = the whole payload was invalid (see §3.1). Operational
signals are in `alerts`/`blockers`, not in `state`.

Enums: alert/blocker severity is `critical | warning | info` (alerts sorted critical → warning →
info, then by code). Queue candidate status is one of `queued`, `integrating`, `integrated`,
`conflict`, `rejected`, or `unknown` for anything unexpected. Train status is `completed`,
`blocked`, `round_limit_exceeded`, `failed`, `cancelled`, or `unknown`. Dispositions are the
adapter vocabulary (`merged`, `isolated`, `deferred`, `skipped`, `invalid`, `incomplete`,
`blocked`, `stale_target_pending`) or `unknown`.

### 2.2 `mode` — honest flags

| field | value |
|---|---|
| `providerConfigured` | raw `configured` boolean (`null` when absent, `unavailable` when malformed) |
| `missingProducers` | bounded, sorted, sanitised raw list (e.g. `['admission','ciRunner','gateInputFor']` when provider is null) |
| `mergeTrainGate` | raw `mergeTrainGate` only when it is exactly `'w781-governed-always'`; otherwise `null` (absent) or `unavailable` (unexpected) |
| `w781GovernedAlways` | `true` only for that exact string; `false` for another string; `null` when absent |
| `localCIGateMode` | sanitised raw `localCIMergeGateMode` (e.g. `governed`) |
| `lifecycleEvidencePolicy` | raw `evidenceGatePolicy` when `governed`/`compat`; `null` absent; `unknown` if unexpected (never assumed governed) |
| `lifecycleEvidenceCompat` | `true` for `compat`, `false` for `governed`, else `null` |
| `lifecycleEvidenceRequired` | raw `deliveryEvidence.requiredForGovernedDelivery` when boolean; else derived from policy (`governed` ⇒ true, `compat` ⇒ false, unknown ⇒ null) |

`lifecycleEvidencePolicy: 'compat'` or `lifecycleEvidenceRequired: false` always adds the
`governed_compat_mode` **warning** alert. The w781 gate flag stays as reported; the projection
never converts a compat delivery setting into a governed claim or vice versa.

### 2.3 `queue` — base SHA / head digest / bounded candidates

- `digest` is the raw `queueDigest` (validated `sha256:<64 hex>`), the queue-state head digest.
- `countsByStatus` counts **all** candidates across all queues before any truncation (keys:
  `queued`, `integrating`, `integrated`, `conflict`, `rejected`, `unknown`).
- `queues[]` (bounded to 20, sorted by queue key): `key`, `repository`, `targetBranch`,
  `baseSha`, `baseShaShort`, `baseGeneration`, `seq`, `candidateCount`, `returnedCandidates`,
  `countsByStatus`, `candidates[]`.
- `candidates[]` (flattened; bounded to 50 overall): `queueKey`, `candidateId`, `branch`,
  `targetBranch`, `commitShortSha` (12 hex chars), `status`, `reason`, `stage`,
  `findingCodes`, `disposition`, `runId`, `position`.
  - `reason` comes from the last-run candidate outcome (`isolationReason`/first `reasonCode`)
    when the candidate is in `lastRun.candidates`, else from the candidate's own sanitised
    `reason` / `conflict.code`, else a status word (`conflict`/`rejected`/`integrated`).
  - `findingCodes` are sanitised codes only (bounded 8, sorted, deduped).
- `totalCandidates`/`returnedCandidates`/`truncated` and `queuesTruncated` make the bound
  explicit. A truncated list is never presented as the whole queue.

> **Branch limit:** the current status candidate summary has **no per-candidate branch**.
> `branch` is copied only when a future additive `candidate.branch` is supplied; otherwise it is
> `null` and the UI should label `targetBranch` (the queue target) rather than invent
> `lifecycle/<candidateId>`.

### 2.4 `composedReview` — authorization summary

`required` is `true` for raw `required:'owner-explicit-exact-queue-state'`. `exists` shows whether
`latest` exists. `latest` (null or bounded summary): `authorizationId`, `approvedAt`, `expiresAt`,
`ttlRemainingMs`, `candidateIds` (bounded, sorted), `candidateCount`, `queueDigestMatches`.

`state`: `valid | expired | pending | invalid | unknown | not_required | unavailable`.

- Missing `latest` with **queued candidates > 0** ⇒ `state:'pending'`, `invalidReasons:
  ['composed_review_missing']`.
- Missing `latest` with no queued candidates ⇒ `state:'not_required'` (no alert/blocker).
- `now` omitted with no other problem ⇒ `state:'unknown'` and `ttlRemainingMs:null`.
- `now === expiresAt` ⇒ `expired` (authorization is valid only while `now < expiresAt`);
  `ttlRemainingMs` clamps to 0. One millisecond before expiry is `valid` with `ttlRemainingMs:1`.
- `now < approvedAt` ⇒ `pending` with `composed_review_not_yet_valid`.

Fixed `invalidReasons`: `composed_review_missing`, `composed_review_expired`,
`composed_review_not_yet_valid`, `composed_review_approval_time_invalid`,
`composed_review_expiry_invalid`, `composed_review_queue_digest_mismatch`,
`composed_review_queue_digest_unavailable`. `queueDigestMatches` is `null` when either digest is
unavailable (the reason list then says so — fail closed). Only the latest authorization is
summarised; `actorUserId` is not copied.

### 2.5 `deliveryEvidence` — authorization summary

`requiredForGovernedDelivery` mirrors the raw boolean (or the honest policy fallback).
`state`: `valid | expired | pending | invalid | unknown | not_required | unavailable`.
`latest` (null or): `authorizationId`, `reviewAuthorizationId`, `approvedAt`, `expiresAt`,
`ttlRemainingMs`, `state`, `queueDigestMatches`, `reviewAuthorizationMatches`, `candidateIds`,
`candidateCount`, `criterionMappingCount`, `negativeControlCount`.

- Governed + no authorization ⇒ `state:'pending'`, `invalidReasons:['delivery_evidence_missing']`.
- TTL boundary has the same semantics as §2.4; expired at `now === expiresAt`.
- `reviewAuthorizationMatches` compares `latest.reviewAuthorizationId` with
  `composedReview.latest.authorizationId`; mismatch ⇒ `delivery_evidence_review_mismatch`.
- `queueDigestMatches` compares `latest.queueDigest` with the status `queueDigest`; mismatch is
  `delivery_evidence_queue_digest_mismatch`.
- `criterionMappingCount` / `negativeControlCount` come from the status counts; when only an
  array is supplied the array **length** is used. Array items (criterion text, negative-control
  content) are never copied.
- Compat (`requiredForGovernedDelivery:false`) ⇒ overall `state:'not_required'` and no delivery
  evidence blocker; the `latest.state` and expiry alert are still reported honestly.

Fixed `invalidReasons`: `delivery_evidence_missing`, `delivery_evidence_expired`,
`delivery_evidence_not_yet_valid`, `delivery_evidence_approval_time_invalid`,
`delivery_evidence_expiry_invalid`, `delivery_evidence_queue_digest_mismatch`,
`delivery_evidence_queue_digest_unavailable`, `delivery_evidence_review_mismatch`.

### 2.6 `pendingSeals` — count + structural validation only

The current GET status does **not** include `doc.mergeTrainDeliveryPendingSeals`. Therefore:

- default (no supplied snapshots): `exposed:false`, `state:'unavailable'`, `count:null`,
  `validCount:null`, `invalidCount:null`, `seals:[]`,
  `reasonCodes:['pending_seals_not_exposed']`. **Do not show 0** — it is unknown, not empty.
- with `options.pendingSeals` (or additive `rawStatus.pendingSeals`): `exposed:true`,
  `source:'caller_supplied'|'status'`, `state:'none'|'present'|'invalid'`, `count` (raw length),
  `validCount`, `invalidCount`, `returned`, `truncated` (bounded to 50 seals),
  `validationScope:'structural_only'`, and per-seal:
  `pendingId`, `candidateId`, `runId`, `trainId`, `round`, `appliedCommitSha`, `commitShortSha`,
  `gateCapturedAt`, `authorizationExpiresAt`, `validation:'structurally_valid'|'invalid'`,
  `validationCodes[]`.
- **Never copied:** `options`, `checks`, `criterionChecks`, actor ids, review/policy details.
  The seal's options/checks content is not in the model (asserted by tests).
- Structural validation mirrors the pure parts of `governedGateCaptureBlockers` + binding
  presence: pending-seal schema, `status:'pending'` if stated, id/binding fields, capture time
  (`gateCapturedAt < authorizationExpiresAt`, approval not more than 60 s after capture).
  Fixed codes: `pending_seal_record_invalid`, `pending_seal_missing_id`,
  `pending_seal_schema_invalid`, `pending_seal_status_invalid`, `pending_seal_missing_binding`,
  `pending_seal_capture_time_invalid`, `pending_seal_expired_at_capture`,
  `pending_seal_capture_before_approval`.
- **Gate-time semantics:** validation is not re-evaluated against `now`. A pending snapshot is
  captured after the governed gate passed; per W821 its TTL is not re-read after that capture,
  so a snapshot remains `structurally_valid` even when the explicit `now` is after
  `authorizationExpiresAt` (the review/delivery authorization summary still reports its own
  expiry).
- **`structurally_valid` is not "safe to reconcile".** Real git tree/parent/ancestry, policy,
  config, actor and review bindings are verified only by the server at delivery/reconciliation.
  `validationScope:'structural_only'` states this limit.

### 2.7 `lastRun` — last invocation summary (or `null`)

`lastRun` is the last persisted invocation (same as `mergeTrainStatus.lastRun`), never a claim
about the current queue. Fields: `trainId`, `status`, `stopReason`, `rounds`, `ciRuns`,
`idempotent`, `at`, `mergedCandidates`, `isolatedCandidates`, `deferredCandidates`,
`counts:{merged,isolated,deferred,delivered,deliveryPending}`, `candidates` (bounded candidate
outcomes: `candidateId`, `disposition`, `reason`, `stage`, `findingCodes`, `runId`; bounded 25),
`candidatesTruncated`, `delivered` (`runId`, `candidateId`, `commitShortSha`), `deliveryPending`
(`runId`, `candidateId`, `reason`; bounded 25), `deliveryPendingCount`, `deliveryPendingReasons`,
`deliveryPendingTruncated`, `blockedRunCount`, `queueDigestBefore`, `queueDigestAfter`,
`evidenceGate`, `timings:{at, durationMs}`.

- `deferredCandidates` includes candidate outcomes with `disposition:'deferred'` (and an
  additive `deferredCandidates` array if ever supplied).
- `isolatedCandidates` includes the outcome list and any `isolatedCandidates` array; a detailed
  failed candidate keeps its code (`ci_failed`, `gate_rejected`, …), stage and finding codes.
- `timings.at` is the raw `at` timestamp; optional `durationMs` is accepted only when it is a
  finite number in `0..24h` (bounded, never computed). **No fake ETA / percent / progress.**
- `evidenceGate`: `{ state:'available'|'unavailable', verdicts:{pass,fail,not_evaluated,unknown},
  total, reasonCodes }`. Verdict counts come only from `options.runSummaries` (bounded to 50
  summaries). `pass` counts `'pass'`; `fail` counts `fail|blocked|rejected|defect`; a summary
  without `evidenceGate.verdict` is `not_evaluated`; anything else is `unknown`. Without
  summaries: `state:'unavailable'`, `reasonCodes:['evidence_gate_verdicts_unavailable']`.

### 2.8 Alerts and blockers

All alerts have a severity based on real data. Alerts are the wider signal catalogue; blockers
carry what the owner/server needs to do. `routeId` refers to an entry in `ownerRoutes`.

| alert code | severity | when |
|---|---|---|
| `provider_missing` | critical | `configured:false` (or configured with non-empty `missingProducers`) |
| `governed_compat_mode` | warning | lifecycle evidence policy `compat` or `requiredForGovernedDelivery:false` |
| `composed_review_expired` | warning | review state/latest expired (also when queue is empty) |
| `composed_review_missing` | warning | queued > 0 and no latest authorization |
| `composed_review_not_yet_valid` | warning | queued > 0 and `approvedAt > now` |
| `composed_review_invalid` | warning | queued > 0 and digest mismatch / malformed fields |
| `composed_review_unverifiable` | warning | queued > 0 and state `unknown`/`unavailable` |
| `delivery_evidence_authorization_expired` | warning | delivery-evidence latest/state expired (even compat) |
| `delivery_evidence_required` | warning | governed required and latest missing |
| `delivery_evidence_not_yet_valid` | warning | governed required and `approvedAt > now` |
| `delivery_evidence_invalid` | warning | governed required and invalid/unverifiable fields |
| `delivery_evidence_unverifiable` | warning | governed required but state `unknown` (e.g. no explicit now) |
| `queue_conflicts` | warning | `queue.countsByStatus.conflict > 0` |
| `delivery_pending` | critical | `lastRun.deliveryPendingCount > 0` |
| `pending_seals_present` | warning | exposed pending seal count > 0 |
| `pending_seals_invalid` | critical | exposed invalid pending seal count > 0 |
| `isolated_candidates` | warning | `lastRun.counts.isolated > 0` |
| `deferred_candidates` | info | `lastRun.counts.deferred > 0` |
| `last_run_blocked` | warning | lastRun status `blocked|failed|round_limit_exceeded` |
| `evidence_gate_verdicts_unavailable` | info | lastRun exists and no run summaries were supplied |
| `evidence_gate_verdicts_failed` | warning | counted failing evidence-gate verdicts > 0 |
| `status_degraded` | info | any diagnostics code |

| blocker code | severity | needed | routeId |
|---|---|---|---|
| `provider_unconfigured` | critical | `trusted_ci_config` | `null` (includes `missingProducers[]`) |
| `owner_composed_review_required` | warning | `owner_explicit_composed_review` | `merge_train_review` |
| `owner_composed_review_expired` | warning | `owner_explicit_composed_review` | `merge_train_review` |
| `owner_composed_review_not_yet_valid` | warning | `owner_explicit_composed_review` | `merge_train_review` |
| `owner_composed_review_invalid` | warning | `owner_explicit_composed_review` | `merge_train_review` |
| `owner_composed_review_unverifiable` | warning | `owner_explicit_composed_review` | `merge_train_review` |
| `delivery_evidence_required` | warning | `owner_delivery_evidence_mapping` | `merge_train_delivery_evidence` |
| `delivery_evidence_expired` | warning | `owner_delivery_evidence_mapping` | `merge_train_delivery_evidence` |
| `delivery_evidence_not_yet_valid` | warning | `owner_delivery_evidence_mapping` | `merge_train_delivery_evidence` |
| `delivery_evidence_invalid` | warning | `owner_delivery_evidence_mapping` | `merge_train_delivery_evidence` |
| `delivery_evidence_unverifiable` | warning | `owner_delivery_evidence_mapping` | `merge_train_delivery_evidence` |
| `queue_candidates_conflict` | warning | `owner_conflict_resolution` | `null` (includes `count`) |
| `pending_seals_invalid` | critical | `server_pending_seal_reconciliation` | `null` |
| `delivery_pending` | critical | `server_delivery_reconciliation` | `null` (includes `reasonCodes[]`) |
| `status_unavailable` | critical | `valid_owner_status_payload` | `null` (unavailable model only) |

Review/evidence blockers include `reasonCodes` (the corresponding `invalidReasons`). The static
`ownerRoutes` catalogue is: GET merge-train status, POST merge-train review, POST merge-train
delivery-evidence, POST merge-train run, GET/PUT `/api/v1/v7/local-ci/policy`.

---

## 3. Fail-closed, redaction, limits and ordering

### 3.1 Whole-payload failure modes (`state:'unavailable'`)

| `reasonCodes[0]` | cause |
|---|---|
| `status_invalid` | raw status is not a plain object |
| `status_schema_unsupported` | `schema !== 'shall.v7Lifecycle.mergeTrain.status.v1'` or `version !== 1` |
| `status_unserializable` | JSON serialisation throws (cycle, BigInt, …) |
| `status_oversized` | serialised bytes of status + supplied options exceed 512 KiB (`maxInputBytes`) |
| `status_projection_failed` | unexpected internal error (fail closed, fixed code only) |

An unavailable model still has `schema`, `version`, `readOnly:true`, `actionsAvailable:false`,
`state:'unavailable'`, the fixed reason, a critical `status_unavailable` alert/blocker, the static
owner routes and the diagnostics code — with no raw input echoed. `options.now` is still
normalised when valid (invalid now adds `now_invalid`).

### 3.2 Field-level failure modes

- **Explicit whitelist only** — every output field is built from named raw fields via
  sanitising helpers; object spread of raw records does not occur. Unknown/token-like property
  names are never read or copied.
- **Secret-like values** — strings matching secret patterns (Bearer, `token=`/`secret:`/etc.,
  `ghp_…`, `sk-…`, `xox…`, `AKIA…`, JWT shape) are replaced with the fixed string
  **`unavailable`**; `diagnostics.redactions` counts this. Malformed ids/codes/digests/SHAs/
  timestamps also become `unavailable` (or `null` for numbers/booleans) with a fixed diagnostic
  code such as `candidate_id_invalid`, `queue_digest_invalid`, `composed_review_expired` etc.
- **Diagnostics** — `diagnostics.codes` is a bounded (24), sorted, deduped list of fixed codes;
  `diagnostics.redactions` and `diagnostics.truncated` are booleans/counts. Codes never contain
  raw values. `state` becomes `degraded` when any code exists or truncation happened.
- **Unknown statuses** — candidate/train status not in the documented vocabulary becomes
  `unknown`; unknown values are never echoed. Queue counts put them in `countsByStatus.unknown`.
- **Optional fields absent** — sections absent/malformed become `null`/`unavailable` states
  with fixed codes (`queues_unavailable`, `composed_review_unavailable`,
  `delivery_evidence_unavailable`, `last_run_invalid`, …), never a throw.

### 3.3 Bounds (`MERGE_TRAIN_MISSION_VIEW_LIMITS`)

`maxInputBytes 512 KiB` · `maxQueues 20` · `maxCandidates 50` (flattened and per returned queue)
· `maxCandidateIds 50` (review/evidence/delivered/merged/isolated/deferred id arrays) ·
`maxSeals 50` · `maxDeliveryPending 25` · `maxCandidateOutcomes 25` · `maxFindingCodes 8` ·
`maxDiagnostics 24` · `maxRunSummaries 50` · `maxTextLength 160` · `maxDurationMs 24 h`.

Counts (queue `countsByStatus`, `totalCandidates`, `totalQueues`, `pendingSeals.count`,
`lastRun.counts`) are computed **before** truncation; `truncated`/`returned*` fields say what
was actually returned. Arrays are sorted before limits where order is not semantic (ids, queues
by key, seals, candidates within a queue keep their status-provided `position`).

### 3.4 Time semantics (explicit `now` only)

- `now` normalises to ISO (`view.now`); accepts ISO string, epoch-ms number, or `Date`.
- Missing `now` ⇒ all TTL-derived fields `null`, authorization state `unknown`; no expiry alert
  is claimed (and blockers say `*_unverifiable`). Invalid `now` ⇒ `now_invalid` diagnostic.
- Authorization window is `[approvedAt, expiresAt)`: valid 1 ms before expiry; expired at
  `expiresAt` exactly; `ttlRemainingMs = max(0, expiresAt − now)` or `null` without valid `now`.
- Pending-seal structural validation intentionally does not use `now` (gate-time snapshot, §2.6).

---

## 4. Data gaps in the current GET status (honest limits)

`GET /api/v1/v7/local-ci/merge-train/status` (`app.js:10168`, owner-only) returns:
`ok`, `schema`, `version`, `configured`, `missingProducers`, `localCIMergeGateMode`,
`mergeTrainGate`, `evidenceGatePolicy`, `queueDigest`, `queues[]` (key/target/baseSha/
baseGeneration/seq/candidateOrder/candidates/writerLease), `lastRun`, `providerInfo`,
`composedReview{required,latest}`, `deliveryEvidence{requiredForGovernedDelivery,latest}`.
It does **not** return:

| gap | effect | how to supply it now |
|---|---|---|
| `mergeTrainDeliveryPendingSeals` records | no pending seal count/validation | owner-supplied `options.pendingSeals` (or additive `status.pendingSeals` in a future route change) |
| per-run evidence-gate verdicts | `lastRun.evidenceGate.state:'unavailable'` + info alert | owner-supplied `options.runSummaries` built from `GET /api/v1/v7/lifecycle/runs/:runId` `evidenceGate.verdict` (only for the run ids referenced by `lastRun.delivered` / `deliveryPending` / candidate `runId`) |
| per-candidate branch | candidate `branch:null` | future additive `candidate.branch`; show `targetBranch` meanwhile |
| policy existence (`owner_policy`) | no direct field in status | it manifests as a run preflight 409; no invented blocker here |
| live target tip / queue liveness / git verification | not checked by this pure module | only server preflight/reconciliation can verify |
| run started/ended time | only `lastRun.at` (+ optional bounded `durationMs` if supplied) exists | do not fabricate durations/progress |

Nothing in this module queries the network, owner API or filesystem. The caller supplies the
status payload (and optional summaries) — it never fetches anything.

---

## 5. Wiring instructions (for a later change; none done here)

### 5.1 Where the existing route lives

- Server route: `apps/local-runtime/src/app.js:10168` —
  `app.get('/api/v1/v7/local-ci/merge-train/status', ...)`, owner-only under the central
  `/api/v1/v7/local-ci/` auth branch; calls `v7Integration.mergeTrainStatus({ actor })`.
  It is **unchanged**.
- UI: `apps/local-runtime/src/v3-client.js` — the V7 Mission Control client section
  (route map around `V7_MISSION` at ~line 24174; existing supplied-panel around ~24765).
  It is **unchanged**.

### 5.2 Minimal safe UI wiring (future change)

1. Add `mergeTrainStatus: '/api/v1/v7/local-ci/merge-train/status'` to the client route map
   (near `V7_MISSION.missionControl`) and read it with the existing same-origin owner fetch
   helper (the endpoint is owner-only: 401 anon / 403 non-owner; no token in the body).
2. Import the pure module directly:
   `import { buildMergeTrainMissionView } from '../../../packages/shall-product/src/mergeTrainMissionView.js';`
   (or, once a wiring change adds the export, from `@shall/shall-product`). It has no Node-only
   dependencies (`TextEncoder` only) and can run in the browser bundle.
3. Call `buildMergeTrainMissionView(statusPayload, { now: new Date().toISOString(), pendingSeals?, runSummaries? })`
   and render the model read-only: mode badges (provider configured / `w781-governed-always` /
   governed|compat), queue digest + counts + bounded candidate rows (`candidateId`, branch or
   `targetBranch`, `commitShortSha`, status + reason), review/evidence state + `ttlRemainingMs`,
   last-run summary (`trainId`, status, rounds, ciRuns, merged/isolated/deferred ids,
   deliveryPending reasons, `evidenceGate.verdicts`), then **alerts → blockers** with their
   severity rendered.
4. **No mutation UI from this model.** `actionsAvailable:false`; `ownerRoutes` is only a static
   link catalogue. Owner actions still need fresh reads and strict bodies:
   `POST …/review` and `POST …/delivery-evidence` require the current queue digest, current
   writer id/token/lease, `confirm:true`, TTL and the owner's explicit choice; `POST …/run`
   requires the live writer lease. This projection deliberately exposes none of those secrets
   (no writer ids/tokens, no authorization secrets).
5. **Pending seals:** until the server exposes them, do not display a count; render the
   `pendingSeals.state:'unavailable'` / `pending_seals_not_exposed` reason. A future additive
   owner read (e.g. an extra owner-only field on status or a read route built from
   `doc.mergeTrainDeliveryPendingSeals`) can be passed as `options.pendingSeals`.
6. **Evidence verdicts:** after the status read, fetch owner
   `GET /api/v1/v7/lifecycle/runs/:runId` for the run ids referenced by `lastRun` and pass
   `runSummaries: [{ runId, evidenceGate: run.evidenceGate }]`. If that fetch is skipped/fails,
   leave the model's `evidenceGate.state:'unavailable'`; never assume pass.
7. **Explicit now:** pass the UI's current time as `now` (or, in a server-side wrapper, the
   server's `new Date().toISOString()`); never let the module read a clock. TTL/expiry decisions must be shown with `ttlRemainingMs`/states from that same `now`.
8. **Server-side alternative:** in an owner route handler, after
   `const status = v7Integration.mergeTrainStatus({ actor })`, call
   `buildMergeTrainMissionView(status, { now: new Date().toISOString() })` and return it as an
   additive field/route while keeping the existing status contract untouched. If pending seals
   are needed, the owner-only server wrapper (not the pure module) would have to read the
   persisted doc's `mergeTrainDeliveryPendingSeals` and pass only the structural snapshot fields
   it wants projected — never `options`.

### 5.3 What NOT to do

- Do not import this module into or edit `lifecycleIntegration.js`, `app.js`,
  `v3-client.js`, or provider code in this task; those files are unmodified here.
- Do not treat `structurally_valid` pending seals as reconciled/deliverable; the server must
  still verify real git tree/parent/ancestry and bound policy/config/review/actor state.
- Do not show `pendingSeals.count:null` as zero, `evidenceGate.verdicts` zeros without
  `state:'available'`, or any fake progress/percent/ETA.
- Do not add a token/idempotency key/raw diff/check output to the model or pass secrets into
  `now`/other options.

---

## 6. Tests and verification (this worktree, 2026-12-26)

New tests — `packages/shall-product/test/mergeTrainMissionView.test.js` (31 deterministic tests,
synthetic only, no network/filesystem/wall clock):

- schema/version/readOnly/actionsAvailable/frozen contract;
- happy governed configured merged+delivered run (mode, queue, lastRun, evidence verdicts, no
  alerts/blockers);
- compat mode flagged warning; provider missing with `missingProducers` critical alert +
  `provider_unconfigured` / `trusted_ci_config`;
- review TTL boundary (1 ms before valid, exact expiry expired, TTL clamps to 0), approval
  boundary (at `approvedAt` valid, before it pending), queue-digest mismatch invalid, missing
  review with queued candidates, missing review with empty queue (`not_required`);
- pending seals: caller-supplied count/valid states + no options content; absent status is
  explicitly `unavailable` (not 0); structural validation codes for capture-time expiry,
  missing binding, bad schema, bad record → critical alert/blocker; gate-time validation does
  not re-check current TTL; queues accepted from an additive status field;
- `deliveryPending` non-empty → critical alert/blocker with reason codes, no raw extras;
- delivery evidence TTL boundary, missing under governed → required blocker on the
  delivery-evidence owner route, compat + mapping counts from arrays + excluded raw criteria;
- failed/isolated candidate outcome (reason/stage/finding codes, conflict blocker), deferred
  candidates + info alert;
- secret-like values + token-like properties denied/redacted (`unavailable`), diagnostics, no
  raw payload content in JSON output; unknown statuses → `unknown` bucket;
- bounded truncation (60 candidates → 50 returned, counts preserved), 25 queues → 20 returned,
  60 isolated ids → 50 returned; oversized input → `status_oversized` unavailable, no echo;
- invalid schema/version/non-object/cycle/BigInt → fixed unavailable codes; missing optional
  sections + absent lastRun graceful;
- determinism (repeated calls, queue reorder, merged ids reorder → byte-identical; input not
  mutated/frozen); explicit-now only (Date.now throws while building; missing/invalid now → TTL
  null / unknown / `now_invalid`; ISO/number/Date equivalence + exact TTL);
- evidence-gate verdict counts (`pass/fail/not_evaluated/unknown`), unavailable when not
  supplied + info alert; optional branch only (never fabricated), 12-hex `commitShortSha`;
- raw payload content never reaches model; static owner routes = `MERGE_TRAIN_OWNER_ROUTES`.

Commands run (worktree root):

```bash
node --check packages/shall-product/src/mergeTrainMissionView.js
node --test packages/shall-product/test/mergeTrainMissionView.test.js
# tests 31 / pass 31 / fail 0
node scripts/secret-scan.mjs
git diff --check            # after staging the three new files: git diff --cached --check
```

The secret scan found 0 findings and diff-check is clean (recorded in the commit report). No full
L4 was run. No pins/R01 were edited (no pinned file changed; app.js line count untouched).

---

## 7. Residual / next steps (not done in this task)

1. Live UI wiring in `apps/local-runtime/src/v3-client.js` (fetch the existing owner status
   route, render this projection; no DOM/UI was added here).
2. Additive owner read for pending seals (`mergeTrainDeliveryPendingSeals`) and per-run
   evidence verdicts / candidate branch — currently `options.*`/`candidate.branch` only.
3. Any server-side wrapper route or export from `packages/shall-product/src/index.js` —
   intentionally untouched here to avoid shared-file conflicts.
4. UI action flows (review/delivery-evidence/run buttons) with fresh strict bodies and the
   current writer lease — not built; the model flags `actionsAvailable:false` and only lists
   static owner route names.
5. Full L4 / UI e2e and pin/R01 refresh remain for the integrator/later waves.
