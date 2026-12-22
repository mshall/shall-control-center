# V8.1 G0 — Agent Studio portable contracts (design only)

**Status:** **BUILT · FIXTURE_TESTED — G0 pure contracts only. NOT wired, NOT delivery, NOT ready.**
**Branch:** `swarm/v8-as-g0-contracts` · **Base:** `9b70d45c565319323848cc788d0cbdc941636202`
**Worktree:** `.worktrees/worker-290-as-contracts` · **Task:** `v81-as-contracts`
**Timeline tree:** `tree-5b69afa374319480` (parent owns tree updates) · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Evidence label:** FIXTURE_TESTED. No runtime, route, scheduler, database, UI or deployment behaviour was added or exercised.

**Scope — four NEW files only:**

| File | Change |
|---|---|
| `packages/shall-agents/src/agentStudioContracts.js` | **NEW** — pure versioned schemas, validators, constructors, typed errors and pure link/digest helpers for 16 portable Agent Studio entities + a separate host-local HostConfig contract |
| `packages/shall-agents/test/agentStudioContracts.test.js` | **NEW** — 28 focused `node:test` tests |
| `docs/implementation/workstreams/v81-g0-agent-studio-contracts.md` | **NEW** — this handoff |
| `docs/implementation/V8_1_AGENT_STUDIO_IMPACT_REVIEW.md` | **NEW** — reuse-versus-new impact review, AS-01..AS-20 seams, G1 prerequisites and risks |

**No existing file was modified.** No `index.js` export change. No `app.js`, `v3-client.js`, route, dispatch, scheduler, spending/policy/egress runtime, plugin, mobile, native or Game Studio code was touched. No real external deployment exists or is claimed.

**Import until the Lead adds a re-export:**

```js
import {
  AGENT_STUDIO_SCHEMAS,
  validateDocument,
  validateRunGraph,
  createAgentVersion,
} from '@shall/shall-agents/src/agentStudioContracts.js';
```

The module imports **only** `createHash` from `node:crypto`. It does not import `fs`, HTTP, a store, `app.js` or any runtime. It has no `Date.now`, `new Date`, randomness or environment reads: all ids and timestamps are caller-supplied or deterministically derived.

## 1. Directive anchors read

- `Shall_Agent_Studio_V8.1_to_V8.5_DeepSeek_Steer.md` read in full (118 lines): §0.1–§0.6 steering, §1 gate order and G1 sequence, §2–§6 AS-01..AS-18, §7 AS-19..AS-20, §8 response rules. This work is **G0 only**; G1 remains the next gate and no G2+ build is implied.
- `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §14 (Agent Studio continuation, AS mapping and G0 bucket).
- `docs/implementation/V7_1_ARCHITECTURE_REASSESSMENT.md` (all sections): duplicate/overlapping authorities, one-boundary order, P0 dependency order.
- `packages/shall-agents/src/index.js` (AgentOrg role/assignment model, 102 lines), `packages/shall-product/src/goals.js`, `autoTeam.js`, `handoff.js`, `executionPolicy.js`, `egressPolicy.js`, `templates.js`, `packages/shall-flow/src/index.js`, `packages/shall-plugins/src/adapter-contract.js` / `catalog.js`, `packages/shall-policy/src/index.js` (`ApprovalService`), `apps/local-runtime/src/lifecycleRuntime.js`, `executionBoundaryFacade.js`, `packages/shall-execute/src/scheduler.js` / `cezarBridge.js`, plus native/mobile/Game Studio paths named in the impact review.

## 2. What G0 defines

All schemas are `shall.agentStudio.<entity>.v1`, `schemaVersion: 1`, at `AGENT_STUDIO_CONTRACT_VERSION = 1`.
Each entity validator is strict (unknown fields rejected), scope-aware, portable-content-scanned and exposed as a constructor that returns a deeply frozen document (or throws a typed error).

| # | Entity | Schema | Id prefix | Principal fields (abridged) |
|---|---|---|---|---|
| 1 | AgentDefinition | `shall.agentStudio.agentDefinition.v1` | `agf_` | scope, profile, identity/purpose/persona/instructions, typed I/O, model routing, skill/tool/knowledge refs, memory+retention, capabilities, risk, budget, schedule, channels, evaluation suite refs, lifecycle, owner, draftRevision |
| 2 | AgentVersion | `shall.agentStudio.agentVersion.v1` | `agv_` | agentDefinitionId, scope, semver, full definition snapshot, `contentDigest` (`sha256:<64hex>`), publishedAt/By, changeSummary, previousVersionId, provenance |
| 3 | Skill | `shall.agentStudio.skill.v1` | `skl_` | scope, semver, typed I/O, side effects, required permissions, test vectors, cost model, runtime compatibility window, provenance, pinned dependency refs, deprecation/replacement, rollbackVersion |
| 4 | ToolBinding | `shall.agentStudio.toolBinding.v1` | `tlb_` | scope, kind, provider-neutral adapterId+operation, typed I/O, side effects, permissions, `credentialRefs` (`secret://` only), risk, idempotent, timeout, destination allowlist, lifecycle |
| 5 | Workflow | `shall.agentStudio.workflow.v1` | `wfl_` | scope, semver, trigger, typed I/O, typed node graph (21 node kinds), costCeiling, maxSteps, lifecycle |
| 6 | Team | `shall.agentStudio.team.v1` | `tem_` | scope, supervisor agent version, unique member agent versions, delegation bounds (depth/fan-out/timeout), typed message protocol, reviewRequired, sharedBudget, lifecycle |
| 7 | KnowledgeSource | `shall.agentStudio.knowledgeSource.v1` | `kns_` | scope, kind, locator ref, credential refs, classification, required roles, retention, freshness, refresh mode, `trainingAllowed: false`, lifecycle |
| 8 | PolicyDecision | `shall.agentStudio.policyDecision.v1` | `pdc_` | scope, operationId/correlationId/traceId, runtimeContextId, phase, action, decision (`allow`/`requires_approval`/`deny`), code, reasons, obligations, operationDigest, approvalId, authority name+version, decidedBy/At, evidenceRefs |
| 9 | RuntimeContext | `shall.agentStudio.runtimeContext.v1` | `rtc_` | scope, runId, environment (`design`/`test`/`production`), executionOwner `{kind, ownerId, ownerEpoch}`, runtime adapter id+version, agentVersionId, deploymentManifestId, trace/correlation ids, capabilities, hostConfigDigest |
| 10 | Run | `shall.agentStudio.run.v1` | `run_` | scope, correlation/trace, typed target (agentVersionId or workflowId + digest), environment, executionOwner, runtimeContextId, status, revision, timestamps, deadline, costCeiling, operationId, attemptCount/currentAttemptId, evidenceRefs |
| 11 | Attempt | `shall.agentStudio.attempt.v1` | `att_` | scope, runId, attemptNumber, operationId+operationDigest, correlation/trace, runtimeContextId, agentVersionId, status, started/ended, idempotencyKey, input/outcome digests, evidenceRefs, error |
| 12 | ToolReceipt | `shall.agentStudio.toolReceipt.v1` | `rcp_` | scope, runId, attemptId, operationId, correlationId, toolBindingId, status (`succeeded`/`failed`/`unknown`), times, input/output digests, idempotencyKey, honest cost, evidenceRefs |
| 13 | Evaluation | `shall.agentStudio.evaluation.v1` | `evl_` | scope, typed subject, versioned suite+rubric, datasetSplit (dev/validation/held-out), locale, sampleSize, thresholdsPredeclared, metrics, criticalFailures, outcome, run/attempt refs, evaluator, evaluatedAt, evidenceRefs |
| 14 | Approval | `shall.agentStudio.approval.v1` | `apr_` | scope, runId, attemptId, exact operationId/operationRevision/operationDigest, correlationId, action, requestedBy/At, expiresAt, approverIds, status, decidedBy/At, consumedAt, `singleUse: true`, reason, evidenceRefs |
| 15 | DeploymentManifest | `shall.agentStudio.deploymentManifest.v1` | `dpm_` | scope, version, lifecycle, targetStage, pinned artifact (agent version+digest, skills, workflow), config/secret refs, hostConfig refs only, rollout, healthCheck, rollback, provenance, createdAt/By |
| 16 | UsageEvent | `shall.agentStudio.usageEvent.v1` | `usg_` | scope, nullable run/attempt/operation/correlation, kind, quantity+unit, cost (`amountMinor` null iff basis `unknown`), occurredAt, billingPeriod, idempotencyKey, agent/model/tool/provider refs, refundOf, evidenceRefs |

**Separate host-local record, not a portable definition:** `HostConfig` (`shall.agentStudio.hostConfig.v1`, prefix `hst_`) carries `hostId`, runtime adapter, optional absolute `executablePath` / `workingDirectory`, free-form host `settings`, environment entries with **exactly one** of a literal value or a `secretRef`, and `secretRefs`. Machine paths are legal only here. Inline secrets (literal token/password-like values or credential-named keys) are still rejected. `HostConfig` is deliberately excluded from `PORTABLE_ENTITY_KINDS`.

## 3. Rules the contracts enforce

### 3.1 Versioning, compatibility, migration, rollback

- `validateDocument(doc, {expectedSchema, expectedVersion})` dispatches by `doc.schema`. Unknown schema → `UNKNOWN_SCHEMA`; mismatched expected schema → `SCHEMA_MISMATCH`; `schemaVersion !== 1` → `SCHEMA_VERSION_UNSUPPORTED` with `{schema, received, supported}`. **Newer versions fail closed** (never best-effort read).
- `checkSchemaCompatibility(version, {currentVersion, migrationAvailable})` is pure: equal → accept; greater → reject; lower → migrate only when a migration exists, otherwise reject.
- `migrateDocument(doc, {migrations})` applies only caller-supplied explicit steps `{schema, fromVersion, toVersion, migrate}`; no implicit migrations, no input mutation. A step must return its declared schema version; the final document is validated. Missing step → `SCHEMA_VERSION_UNSUPPORTED`.
- **Rollback rule:** published `AgentVersion` documents are immutable (content digest + deep freeze). `assertPublishedRevisionCompatible(existing, candidate)` throws `IMMUTABLE_REVISION` when the same `agentVersionId` — or the same `(agentDefinitionId, version)` pair — is republished with a different digest. Rollback means **re-pointing to an existing immutable revision** (Skill `rollbackVersion`; DeploymentManifest `rollback.rollbackToVersionId`) or publishing a new version; never rewriting a published one. Rollback to the deployed same agent version is rejected by `validateDeploymentManifest`.
- `v1` is the first contract version: no legacy documents exist in this namespace, so there are **no built-in migrations yet**. The mechanism is tested with a synthetic v0→v1 step.

### 3.2 Tenant and workspace scope

- Every one of the 16 entities carries a strict `{tenantId, workspaceId}` scope (stable plain ids).
- `assertScopeMatches(doc, expectedScope)` / `isSameScope` compare **both** fields. Same workspace id under another tenant is a mismatch, and vice versa.
- `validateRunGraph` re-applies the scope check to the RuntimeContext, every Attempt, ToolReceipt, Approval, UsageEvent and PolicyDecision. A foreign-scope record is `SCOPE_MISMATCH`, not silently filtered.

### 3.3 Secret references, no machine paths, host separation

- `credentialRefs`, `secretRefs`, environment `secretRef` accept only `secret://<vault>/<name>` (lowercase vault, no `..`). `config://<scope>/<name>` and `hostconfig://<id>` are non-secret and also path-free.
- `assertPortable` recursively rejects: credential-named keys (password, token, apiKey, credentials, …), known token/key/PEM/Bearer shapes, credential-bearing URLs, `file://` and machine absolute paths (`/Users/…`, `/home/…`, `/var/…`, `/etc/…`, `/private/…`, `/tmp/…`, `/opt/…`, `/mnt/…`, `/Volumes/…`, `/Applications/…`, `~/…`, `C:\…`, UNC `\\…`), and host-only field names (`executablePath`, `binaryPath`, `workingDirectory`, …). URLs and URL paths such as `https://docs.example.test/faq` and `/healthz` remain valid.
- A portable content violation throws `INLINE_SECRET`, `ABSOLUTE_PATH` or `HOST_SPECIFIC_FIELD` with the offending path. The scan is a heuristic guard rail, **not** a full secret scanner or a substitute for managed secret storage (see limits).
- Host-local values live only in `HostConfig`. `DeploymentManifest` and `RuntimeContext` reference host kinds by `hostconfig://…` or `hostConfigDigest` — never by embedding paths or secrets.

### 3.4 Immutable published revisions and digests

- `createAgentVersion` snapshots the whole validated AgentDefinition and computes `contentDigest = digestOf(document without contentDigest)`; `validateAgentVersion` recomputes it (`DIGEST_MISMATCH` on tamper), requires the snapshot's `agentDefinitionId` and scope to match the envelope (`LINK_MISMATCH` / `SCOPE_MISMATCH`).
- Digest format is `sha256:<64 lowercase hex>`, matching the existing `executionPolicy` operation digest. `digestOf` uses `canonicalJson` (sorted object keys, undefined object members omitted).
- Constructors deep-freeze every returned document. There is no update helper: draft edits are new documents with a new `draftRevision`; published versions are never mutated.
- `newStableId(prefix, material)` derives deterministic ids (`<prefix>_<24 hex>`); same material yields the same id across processes. `newStableId('run', …)` differs from `newStableId('att', …)` for the same material.

### 3.5 Lifecycle: five distinct axes

`createLifecycleState()` returns five independent axes:

| Axis | Values |
|---|---|
| `implementation` | `stub` · `implemented` |
| `configuration` | `unconfigured` · `configured` · `incomplete` |
| `activation` | `inactive` · `active` · `suspended` |
| `verification` | `unverified` · `verified` · `failed` |
| `release` | `unreleased` · `testing` · `staging` · `canary` · `production` · `rolled_back` · `deprecated` |

`releaseReadiness(lifecycle)` only reports whether the first four axes are positive (`{ready, blockers, release}`); it is not a release. `validateDeploymentManifest` refuses to call a state `release: production` unless implementation/configuration/activation/verification are all positive, rollback is tested, at least one host target exists and a health check is present; achieved release may not exceed `targetStage`; `gradual` rollout must be 1–99%. **AgentVersion publication in the local registry is not an external release.**

### 3.6 One execution owner / runtime context

- A Run names exactly one `executionOwner {kind: 'shall' | 'standalone-host', ownerId, ownerEpoch}` and one `runtimeContextId`.
- `validateRunGraph` requires the RuntimeContext to name the same run, trace, correlation and **exact owner + epoch** (`EXECUTION_OWNER_CONFLICT` otherwise). For an agent target the context and every Attempt must carry the same `agentVersionId`.
- `RuntimeContext.adapter {id, version}` is provider-neutral; `environment` separates `design`/`test`/`production`. It never contains provider credentials or machine paths (`hostConfigDigest` is a digest only).
- The editor and a deployed host can never both dispatch: the schema allows one owner epoch for a Run; concurrent dispatch is a G1/G2 enforcement concern, not proved here.

### 3.7 Operation, correlation, trace and evidence links

- Run/Attempt carry `operationId`; Attempt carries a stable `operationDigest`; Run/Attempt/RuntimeContext share `correlationId` and `traceId`.
- `validateRunGraph` validates a whole Run graph in one call: RuntimeContext → Run; Attempts (unique attemptId + attemptNumber, sequential current latest, count equals Run.attemptCount); ToolReceipt → Attempt + same operationId; Approval → Attempt's **exact operationDigest** (`APPROVAL_BINDING_MISMATCH`), revision and expiry; UsageEvent → run/attempt/operation/correlation; PolicyDecision → runtimeContextId + run/attempt operationId. It returns frozen counts.
- Evidence references are typed `{kind, ref, digest?}`; `ref` must be a URI-like reference (`https://…`, `urn:…`, `evidence://…`) or a stable id — not a machine path.
- `validateRunGraph` checks link integrity only; it does not prove evidence truth, signature or chain of custody.

### 3.8 Approvals

`Approval` binds tenant/workspace, run, attempt (nullable for run-level), exact `action`, `operationId`, `operationRevision`, `operationDigest`, correlation, requester, expiry and allowed approvers; `singleUse` is the literal `true`.
Pure transitions return new frozen records and never mutate the source:

- `decideApproval(approval, {decision, decidedBy, at})` — only pending, before expiry, only an allowed approver, **requester cannot decide their own**; any prior decision is final (`APPROVAL_STATE_INVALID`).
- `consumeApproval(approval, {at, operationDigest})` — only approved, not expired, digest must match the exact operation (`APPROVAL_BINDING_MISMATCH`); consuming twice is refused.
- `revokeApproval`, `expireApproval` — explicit pure transitions; expired/revoked records cannot be consumed.
- Validation rejects inconsistent status/timestamps, out-of-window expiry, duplicate approvers and multi-use records.

### 3.9 Workflow graph, skills and evaluation guards

- `validateWorkflowGraph` (before any Run): unique node ids, every `next` edge resolves, terminals have no outgoing edges, at least one terminal exists and **every node can reach a terminal**, agent/skill/tool/subflow nodes need their typed ref, every cycle has at least one node with a finite `maxIterations` (`UNBOUNDED_CYCLE` otherwise). It does not type-check payloads or execute anything.
- `validateSkill` enforces pinned semver dependency refs (no self-dependency), `none` side effect exclusive, deprecated skills need a message/replacement, compatibility window ordered (`maximumRuntime >= minimumRuntime`). `isSkillCompatible(skill, runtimeVersion)` compares against an explicit version — no "latest"; no automatic production upgrade.
- `validateEvaluation`: a `passed` outcome requires `thresholdsPredeclared: true` and **zero critical failures**; attemptId requires runId; subject id prefix must match its kind; locale/sample size validated.

### 3.10 Usage economics

`UsageEvent` is idempotent by `usageDedupeKey(event)` = `tenantId:workspaceId:idempotencyKey`; quantities are explicit; unknown cost is represented only as `amountMinor: null, basis: 'unknown'` (never `0`), and measured/estimated/included require an amount. `billingPeriod` is `YYYY-MM`; agent/model/tool/provider refs are nullable; refund/credit is `kind: 'credit'` with `refundOf`, and self-refund is refused. Standalone (not run-bound) events are allowed with null run/attempt/operation/correlation; run-bound events require operationId + correlationId and validate links in the graph.

## 4. Typed errors

`AgentStudioContractError` (`instanceof`, `name`, `code`, `path`, `details`, `retryable: false`, `toJSON()`) uses these stable codes:
`INVALID_INPUT`, `INVALID_FORMAT`, `OUT_OF_RANGE`, `UNKNOWN_FIELD`, `MISSING_FIELD`, `UNKNOWN_SCHEMA`, `SCHEMA_MISMATCH`, `SCHEMA_VERSION_UNSUPPORTED`, `DIGEST_MISMATCH`, `SCOPE_MISMATCH`, `IMMUTABLE_REVISION`, `INLINE_SECRET`, `ABSOLUTE_PATH`, `HOST_SPECIFIC_FIELD`, `LINK_MISMATCH`, `EXECUTION_OWNER_CONFLICT`, `DUPLICATE_ID`, `LIFECYCLE_INCONSISTENT`, `POLICY_INCONSISTENT`, `GRAPH_INVALID`, `UNBOUNDED_CYCLE`, `APPROVER_NOT_ALLOWED`, `APPROVAL_STATE_INVALID`, `APPROVAL_BINDING_MISMATCH`.
Paths are JSON-pointer-like (`$.nodes[0].next[0]`). Import `ERROR_CODES` rather than string literals.

## 5. Test evidence

```bash
node --test packages/shall-agents/test/agentStudioContracts.test.js
# 28 tests / 28 pass / 0 fail / 0 skipped

npm test --workspace @shall/shall-agents
# 33 tests / 33 pass / 0 fail / 0 skipped (5 existing AgentOrg + 28 new)
```

Coverage in the new suite (28 tests):

- all 16 entities validate, JSON round-trip unchanged, deep-frozen, schema/version/prefix registry guard;
- strict rejection: unknown field, missing field, wrong type, bad enum, typed error shape;
- schema-version fail-closed for newer/unknown/mismatched; compatibility matrix; explicit v0→v1 migration (input immutable, missing step rejected);
- tenant vs workspace isolation in `assertScopeMatches` and every Run-graph child type; same workspace id across tenants rejected;
- inline secret detection (token shapes, credential-named nested keys, Bearer, credentialed URL, private key), absolute paths (Unix, Windows, `~`, `file://`), host-only field; valid `secret://` refs accepted, malformed refs/refs with `..` rejected;
- HostConfig separation: absolute host paths allowed there, inline secret/env values rejected, portable embedding rejected;
- AgentVersion digest immutability/tamper/frozen assignment, same-identity different-content `IMMUTABLE_REVISION`, identical revalidation allowed, next version allowed;
- five lifecycle axes independent, `releaseReadiness` blockers, overstated release blocked at manifest level, production manifest guards, stage bound, rollout percent, same-version rollback, duplicate hosts;
- workflow: dangling edge, missing terminal, terminal with outgoing edge, dead-end node, duplicate node id, missing typed ref, bounded vs unbounded cycle, non-manual trigger needing a reference;
- skill compatibility window, dependency self-ref, deprecated message, side-effect `none` exclusivity; team supervisor membership/duplicates; knowledge-source refresh, training literal false; AgentDefinition memory/schedule/duplicates/nested credential-key rejection; tool timeout;
- PolicyDecision scope/digest/decision/reasons + graph link; Approval pending→approved→consumed, approval twice refused, wrong digest bound, self-approval/unauthorized approver refused, expiry/revoke and inconsistent state; UsageEvent dedupe key tenant/workspace separation, unknown-cost honesty, refund kind/self-ref, period, standalone event; Evaluation critical-failure and predeclared-threshold guards;
- Run graph happy path counts plus negative links: foreign scope, wrong run/correlation/runtimeContext/trace, conflicting execution owner, duplicate attemptNumber, wrong attempt count/current attempt, receipt/approval/usage/decision link mismatches, approval digest binding; run/attempt state/time consistency;
- purity guard: source contains no `Date.now`, `new Date`, `Math.random`, `randomUUID`, `randomBytes`, `node:fs`, `node:http`, `node:https`, `fetch(`, `process.env`; only `node:crypto` import;
- `validateDocument` does not mutate or freeze caller data; constructors always return frozen records; mutations to a JSON copy fail digest validation rather than altering the original.

## 6. Limits — what this does NOT prove

- No runtime integration, no persistence, no database migration, no HTTP/API/UI, no scheduler hook, no policy/spending/egress call, no model/tool call, no provider, no release, no deployment. **Not wired = no enforcement.**
- Do not count these schemas, this document or passing tests as V8.1 delivery or as G1 completion. G2 remains gated on G1.
- Schema strictness means existing Goal/lifecycle/approval records are **not** these documents. A mapping/adapter (goal fields → Run/Attempt; `v7.lifecycle.run.v1` → Run/Attempt; existing executionPolicy/egress approvals → Approval) is G1+ work and has no runtime yet.
- The contract records an `executionOwner` and its epoch, but does **not** implement leases, fencing tokens, CAS or process-level exclusivity. Those are G1/G2 runtime obligations.
- Workflow validation is graph-structural only. It does not validate JSON Schema payload compatibility, fan-out/join type joins, node semantics, runtime step budgets or actual cost; `maxSteps`/`costCeiling` are declarations.
- Portable-content scanning is heuristic. It catches common token shapes, credential-like keys, credentialed URLs and machine-path patterns; it cannot prove a free-text instruction contains no secret, and it may reject instruction text that happens to look like a credential. Managed hosts must still use a secret manager and scan their own build artefacts.
- `PolicyDecision`, `UsageEvent`, `Evaluation`, `Approval`, `ToolReceipt` are **contract shapes**, not new stores or authorities. Creating these records must go through the existing single policy/spending/evidence authorities in G1+ adapters — never a parallel store.
- No code-only opaque block node kind, no cross-workspace share object, no marketplace template catalog, no metering ledger, no provider adapters. Those are later gates; a v2 schema/migration would be explicit.
- No claim about native shell, mobile, Game Studio or Cezar was implemented here; the impact review records reuse decisions and risks only.

## 7. Next steps (owner: Lead / G1)

1. Treat this module as **G0 design evidence**; do not wire Studio routes into `app.js`.
2. Keep the queue/Goals extraction (P0-02) and one execution boundary (P0-02/03) as the gating work; use `docs/implementation/V8_1_AGENT_STUDIO_IMPACT_REVIEW.md` for reuse decisions and G1 prerequisites.
3. Before G2 authoring UI: add a thin validation adapter at the intended module boundary, decide mapping from existing goal/lifecycle/approval records, and align Approval/PolicyDecision with the single facade rather than adding another approval store.
4. Rollback for this slice is deleting the two new source/test files and two new documents (no runtime or stored data has changed).
