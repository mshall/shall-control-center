# W787 — Wire the Local CI merge gate into the lifecycle integration path + stale-heartbeat projection

**Status:** BUILT · FIXTURE_TESTED (real temp git + in-memory/temp SQLite + loopback test IdP; no network beyond loopback).
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/wire-ci-merge-gate` · **Base HEAD:** `40b35a3237d4591bddf0a23b06adc6fad9394417`.
**Scope:** owner-only Local CI evidence/policy HTTP surface, governed-by-default gate wired into `lifecycleIntegration.integrate` after combined checks and before any ref update, deterministic stale-heartbeat projection on compute node views. No design tokens, v3-client, remote worker scripts, merge-train or scheduler edits. No pins/R01 edits. No push/PR/fetch/network/credentials.

---

## 1. Durable evidence / policy store — `apps/local-runtime/src/localCIEvidenceStore.js`

Additive lazy tables (CREATE TABLE IF NOT EXISTS; no migration edits, no existing table touched):

| Table | Purpose |
|---|---|
| `local_ci_evidence_v1` | Immutable validated evidence records. PK `digest`; UNIQUE `evidence_id`; candidate/commit/tree/arch/policy metadata columns + the exact sealed `record_json`; `ingested_at/by` from server clock + session actor. |
| `local_ci_policy_v1` | ONE row (`id = 1`): normalized policy JSON + `digest = localCISha256(policy)` + `updated_at/by`. |
| `local_ci_gate_decisions_v1` | Bounded history (last 50) of sanitised decisions: codes, finding codes, digests, runId/attempt, timestamps. No messages, no evidence bodies. |

- Ingest validates with the w781 `validateLocalCIEvidence` (digest recomputed), then enforces a strict field allowlist: unknown top-level fields, unknown check fields and unknown outcome keys are rejected with `evidence/unknown_field` even if the record was re-sealed with a self-consistent digest. Unknown/narrative fields (`approvedByLLM`, `approvalText`, etc.) can never enter.
- Same digest ⇒ idempotent (no second row). Same `evidenceId` with a different digest ⇒ `409 evidence/conflict`. Invalid ⇒ `400 evidence/...`. Records are never rewritten.
- Policy is **owner-configured**: no implicit policy exists. `createLocalCIPolicy` normalises/validates; unknown top-level/nested fields are rejected (`local_ci_policy/unknown_field`); invalid policy ⇒ `400 local_ci_policy/invalid`. On every read the stored row is re-normalised and its digest re-checked; a tampered/corrupt row fails closed with `local_ci_policy/corrupt` (503).
- `status` returns `{ schema, version, mode, policy: {configured,policyId,version,digest,updatedAt,updatedBy} | {configured:false}, evidenceCount, decisionCount, lastDecisions(10) }`.

## 2. Owner-only HTTP routes (registered by `registerLocalCIEvidenceRoutes`, called from `app.js`)

All routes sit behind the existing central auth gate and an explicit `/api/v1/v7/local-ci/` owner-only branch (`authIsInstanceOwner`): signed-out **401**, signed-in non-owner **403**, owner session allowed; legacy no-auth local mode behaves as bootstrap owner. The actor is derived only from the verified session (`authContext.principal.userId`); a request body can never name an actor.

| Method + path | Behaviour |
|---|---|
| `POST /api/v1/v7/local-ci/evidence` | Body = ONE sealed evidence record (no wrapper). Byte limit **256 KiB** (`413 local_ci/body_too_large`); strict allowlist; 201 new, 200 idempotent; 409 conflict; 400 invalid/digest mismatch/unknown field. Success returns `{ok,idempotent,digest,evidence:<metadata>}` — never the raw record/check messages. Error bodies are fixed content-free code/message pairs (no request echo). |
| `GET /api/v1/v7/local-ci/evidence?candidateId=&commitSha=&treeHash=&limit=` | Bounded metadata list (default 50, max 200; `applicable filters` exact). Unknown query key, invalid SHA, bad limit ⇒ 400. Metadata only (no raw record, no check messages). |
| `GET /api/v1/v7/local-ci/policy` | `{ok, configured:false, policy:null}` when absent; otherwise the normalized policy + digest/updatedAt/updatedBy. |
| `PUT /api/v1/v7/local-ci/policy` | Body = strict policy object (replaces row atomically). 400 on unknown field/invalid policy; returns saved policy + digest. There is no LLM/body actor field and no narrative acceptance. |
| `GET /api/v1/v7/local-ci/status` | Gate mode, policy metadata, evidence count and sanitised last decisions. |

CSRF/host/origin/cross-site fences are the existing central middleware: a cross-site header or bad `Origin` returns 403 before the handler (tested). No new middleware/limit was invented.

## 3. Governed-by-default lifecycle merge gate

`createV7LifecycleIntegration({ ..., localCIMergeGateMode, localCIGateProvider, localCIEvidenceStore })`:

- **Mode resolution:** explicit option > `SHALL_V7_LOCAL_CI_MERGE_GATE_MODE` env > **`governed`**. Only `governed|compat` are accepted (`local_ci_gate/invalid_mode`). `createApp` option `v7LocalCIMergeGateMode` (default undefined → env → governed). `app.js` always constructs the store + trusted provider and injects them.
- `integrate()` passes a `mergeGate` callback into the pure `integrateCandidate`; it runs **after `runCombinedChecks` reports a pass and before the candidate is marked integrated / before any target ref update**.
- Trusted candidate binding built only from server-side facts:
  `candidateId = queue candidate id`, `taskId = candidate id`, `branch = targetBranch`,
  `commitSha = integratedSha` (must equal candidateSha in the fast-forward lifecycle flow),
  `treeHash = git rev-parse <integratedSha>^{tree}`, `baseSha = queue base`,
  `targetTipSha = live readTargetRef(targetBranch)`, `repoId = deriveLocalCIRepoId(integratedSha)`,
  `configHashes = { 'lifecycle:checks': localCISha256(sorted combined check {name,argv,expectExitCode}) }`,
  `lockfileHashes = { 'git:tree': treeHash }`, `runtimeVersions = { node: process.version }`, `toolchainVersions = {}`, `mergeTrainId = null`.
- Requirements from trusted state: ownership = the queue candidate's author + candidateId + branch (active); reviews = the lifecycle independent review receipt bound to the exact commit built from the verified artifact hashes (only when `reviewState.lastResult.verdict === 'pass'`, not needing re-review); authorization = structured grant derived from the verified owner actor, the current policy id/version, exact commit/base, role `owner`, id `lifecycle-owner-merge:<runId>:<candidateId>:<attempt>`; unresolved lifecycle findings are blocking findings. No request narrative is consulted.
- The provider loads the owner policy, selects evidence for the **exact candidateId + commitSha + treeHash + current policyId/version** and calls the pure w781 `evaluateLocalCIMergeGate` with the explicit integration `now`. Missing policy ⇒ `local_ci_policy/missing`; missing provider ⇒ `local_ci_merge_gate/unavailable`; both fail closed. Every decision is recorded (sanitised).
- **Rejection:** the target ref is never updated and no delivery is recorded. The in-memory `result.state` is **not** persisted: the adapter calls the pure `requeueCandidate()` on the persisted pre-integrateCandidate claim `state`, so the candidate returns to `queued` (same writer lease) with its integration attempt isolated; if the live target moved, `observeTargetBase` records the new base from the requeued state. It appends audit `type: local_ci_merge_gate_rejected` (codes + digests + candidate/base/integratedSha only), records lifecycle event `integration_blocked` with sanitised `mergeGate {allowed:false, code, findingCodes, bindingDigest}`, and returns `integrationStatus:'blocked'`, `outcome.kind:'local_ci_merge_gate_rejected'`, `refUpdated:false`. The owner can post fresh evidence for the exact commit/tree/policy and retry with the same token.
- **Compat opt-out (explicit, documented):** `createApp({ v7LocalCIMergeGateMode: 'compat' })` or `SHALL_V7_LOCAL_CI_MERGE_GATE_MODE=compat`, or `createV7LifecycleIntegration({ localCIMergeGateMode: 'compat' })`. Compat passes no gate callback at all (legacy ungated merge) and is labelled `localCIMergeGateMode: 'compat'` in the integration status/API. Legacy compatibility fixtures opt out explicitly; production/default stays governed.
- **Non-fast-forward:** governed binding is to the exact integrated commit/tree. The lifecycle flow's rebase path produces a fast-forward candidate (new candidateSha); a merge commit cannot be evidenced in the same attempt, so a non-FF merge attempt is rejected (fail closed). Rebase + fresh evidence for the new commit is the supported recovery.
- Evidence for another commit/tree or an old policy is not part of this decision; evidence for the same identity with a wrong base stays in the set and rejects (`evidence/base_mismatch`). Multiple evidence records for one architecture are unioned by the gate (e.g. split suites).

## 4. Stale-heartbeat projection (`packages/shall-product/src/computeNetwork.js`)

`ComputeNetworkService` constructor accepts `{ heartbeatStaleMs = 5 min, now = () => Date.now() }` (validated). Every node view (`getNode`, `listNodes`, heartbeat/status responses, and therefore `GET /api/v1/compute/nodes` and `GET /api/v1/compute/nodes/:id`) adds a deterministic projection:

- `heartbeatStale: boolean` — false only for a parseable timestamp no older than `heartbeatStaleMs` (age == TTL is still fresh; stale is age > TTL). Missing/blank/malformed timestamps or a timestamp more than 60 s in the future are stale=true, `heartbeatAgeMs:null`, `heartbeatStatus:'missing'|'invalid'`.
- `heartbeatAgeMs: number|null`, `heartbeatStatus: 'fresh'|'stale'|'missing'|'invalid'`.
- `networkHealth` is projected: a raw `online` with a stale/missing/invalid heartbeat becomes **`offline`** (never false online). Raw explicit `offline`, `degraded`, `unknown` are preserved unchanged. `reportedNetworkHealth` exposes the raw stored value.
- **Read-only:** the DB `network_health` / `last_heartbeat_at` values are not mutated by the projection. `status` (enrolled/paused/revoked) is untouched; node status endpoints keep working. A successful heartbeat refresh flips `networkHealth` back to `online`/`heartbeatStale:false`.
- Node/lease freshness gates (`acquireLease`, `claimLease`) use the same injected clock + TTL, still refuse stale nodes, and writes (`registerNode`, heartbeat, lease timestamps) use the same clock.

## 5. Tests

New: `apps/local-runtime/test/w787-local-ci-evidence-store.test.js` (5), `w787-local-ci-merge-gate-wiring.test.js` (12 real-temp-git governed scenarios), `w787-local-ci-routes-app.test.js` (1 loopback-IdP/e2e), `w787-compute-heartbeat-http.test.js` (1), `packages/shall-product/test/computeNetworkHeartbeatProjection.test.js` (3). Existing lifecycle integration legacy fixtures were updated ONLY with explicit compat (`localCIMergeGateMode:'compat'` / env), labelled as legacy tests. Pins/R01 untouched — app.js bytes changed so pin-based tests are expected to fail until the integrator refreshes R01/pins.

## 6. Residuals / honest limits

- No automatic evidence production: an external/local CI run must seal evidence via `createLocalCIEvidence` and POST it (owner session). The owner must PUT a policy first (no default policy ⇒ governed fail closed). `ownerUserId`/`policyId`/commit/tree/base/config hashes must be reproduced by the producer (the documented derivation above is the contract).
- Evidence `digest` is self-consistency, not a signature (w781 limitation). Actor/provenance is the owner session that posts it. No hardware/TEE attestation.
- Lifecycle review → gate review mapping binds the recorded independent review of the exact verified artifact hashes to the candidate commit built from them; it is an adapter binding, not a new signature.
- Policy defaults are the conservative w781 defaults; in a single-owner local flow the owner must explicitly allow `prohibitSelfAuthorization:false` (or authorize a role) to merge as owner.
- No UI; no migration; no R01/pin refresh; no full L4 run; no push/merge. Compat mode remains an explicit legacy path only.
