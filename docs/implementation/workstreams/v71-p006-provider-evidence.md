# V7.1 P0-06 — pure deterministic real-provider / agent evidence tier ledger

> **Status:** BUILT · FIXTURE_TESTED — pure deterministic core and tests only. **No runtime, UI, route, persistence, provider call, collector or index export. No real provider receipt exists; P0-06 stays Pending (owner-gated).** **Not merged.**
> **Branch:** `swarm/v71-p006-provider-evidence` · **Worktree:** `.worktrees/worker-310-provider-evidence` · **Base:** `ae0fa5a`
> **Task:** `SW-310/P0-06` · **Worker:** `w310-provider-evidence`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
> **Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-06; `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` P0-06 row, §16 R01/R07 and QA-01; sibling pure core `docs/implementation/workstreams/v10-qa01-evidence-gate.md` (`evidenceGate.js`).

This change does **not** touch Kiorly, a real account, credential, provider, owner environment or private project. Every provider/model/account alias in the tests is synthetic. It makes no network request, reads no filesystem, calls no provider and collects nothing: callers must supply honest, sealed receipts.

---

## 1. Scope files (exactly three new files, nothing else)

| File | Change |
|---|---|
| `packages/shall-product/src/providerEvidence.js` | NEW — pure evidence-tier ledger: receipt sealing/digests, tier qualification, ledger evaluation, handoff verification, queries, injected clock. |
| `packages/shall-product/test/providerEvidence.test.js` | NEW — 28 top-level tests / 35 cases (7 per-tier subtests) covering all tiers, fixture escalation block, hash/source tamper, missing fields, expiry/staleness, self-review, handoff/distinct agents/reviewer, loopback exclusion, unavailable packaged/physical pending, queries, purity. |
| `docs/implementation/workstreams/v71-p006-provider-evidence.md` | NEW — this handoff. |

No edit to `index.js`, `app.js`, `v3-client.js`, routes, migrations, package manifests, other tests, the crosswalk or any existing doc. No merge, push or main-branch edit.

> **Import now:** `import { sealProviderReceipt, validateProviderReceipt, evaluateProviderEvidence, queryProviderEvidence, sealAgentHandoff, verifyAgentHandoff, createProviderEvidenceLedger } from '@shall/shall-product/src/providerEvidence.js';`
> **Not wired:** nothing imports this module yet.

---

## 2. The seven-rung evidence ladder

`PROVIDER_EVIDENCE_TIERS` (ascending; `PROVIDER_EVIDENCE_TIER_RANK` maps name → 0…6):

| Rank | Tier | Additional qualification a receipt must carry to count at that tier |
|---|---|---|
| 0 | `deterministic_module` | Base receipt only. |
| 1 | `runtime_fixture` | Base receipt only (a fixture is honest about being a fixture). |
| 2 | `real_local_tool` | Base receipt only. |
| 3 | `authenticated_live_provider` | `authenticated: true`, external `identityProvider.kind: 'external'`, `endpoint` with `scheme: 'https'` and a public host, a non-stub `provider` name and non-fixture `provenance.source`. |
| 4 | `packaged_desktop` | All of rank 3 **plus** `package { buildId, digest, installed: true }` with a `sha256:` digest. |
| 5 | `physical_device` | All of rank 4 **plus** `device { id, kind: 'physical' }`. |
| 6 | `sustained` | All of rank 5 **plus** `sustained { windowId, startedAt, endedAt }` where `endedAt > startedAt`, `endedAt <= observedAt`, and elapsed ≥ the requirement's `minSustainedMs`. |

**Ladder semantics.** A receipt satisfies a tier requirement only when its own tier rank is **≥** the required rank, so higher-rung evidence also covers lower-rung requirements, and a lower rank never covers a higher one. In addition, a `runtime_fixture` (or `deterministic_module`) receipt matched against a requirement at rank ≥ 3 is reported with both `tier_below_required` and **`fixture_cannot_satisfy_tier`** and can never verify a live / packaged / physical / sustained criterion.

**Not external is not live.** A receipt at rank ≥ 3 is invalid for its claimed tier when any of these hold: `authenticated !== true` (`not_authenticated`), no identity provider (`identity_provider_missing`), `identityProvider.kind` is `loopback` (`loopback_identity_not_external`) or any other non-external kind (`identity_provider_not_external`), missing endpoint (`endpoint_missing`), non-HTTPS (`insecure_endpoint`), a loopback/private host — `localhost`, `*.localhost`, `*.local`, `127.*`, `10.*`, `192.168.*`, `172.16–31.*`, `::1`, `0.0.0.0`, `host.docker.internal` (`non_external_endpoint`), a local/stub/fixture/deterministic provider name (`stub_provider_not_external`), or fixture/deterministic provenance source (`fixture_provenance_not_live`). A local loopback IdP therefore never counts as a live external provider.

---

## 3. Receipt contract

A **sealed receipt** is produced only by `sealProviderReceipt(input, { now | clock })`. It normalizes, validates and freezes:

| Field | Rule |
|---|---|
| `schema` / `version` | `shall.providerEvidence.receipt.v1` / `1` (set by seal). |
| `receiptId` | unique non-empty id (duplicate ids in a ledger throw `providerEvidence/duplicate-receipt-id`). |
| `tier` | one of the seven tiers. |
| `provider`, `model`, `accountAlias` | non-empty strings — the **actual** provider, model and account **alias**. Never a secret; the account alias is not a credential. |
| `runtime`, `revision`, `action` | non-empty strings: runtime, source revision, and an already **redacted** action description. |
| `artifactHash` | string; must be `sha256:<64 hex>` to qualify (`artifact_hash_invalid` otherwise). |
| `evidenceHash` | computed by seal: `sha256:` + SHA-256 of canonical JSON of the normalized body (everything except `evidenceHash`). |
| `reviewer` | `{ id, cleanContext, verdict: 'approved' \| 'rejected', reviewedAt, notes? }` — required on every receipt. |
| `observedAt` | timestamp (epoch ms / ISO / Date); defaults to the injected `now` at seal time. |
| `expiresAt` | timestamp strictly after `observedAt`; required expiry. |
| `provenance` | `{ source, method, collectedBy, runId?, host?, notes? }` (e.g. `provider_api`, `module_test`, `fixture`). |
| `scope` | non-empty string (e.g. `workspace:demo`). |
| `binding` | **exactly** `{ sourceDigest, testDigest, candidateId }` — all non-empty. |
| `agentId`, `executionId` | optional strings; used to reject self-review and to bind a handoff party to its receipt. |
| `endpoint`, `authenticated`, `identityProvider` | required validation inputs for rank ≥ 3 (see ladder). |
| `package`, `device`, `sustained` | required validation inputs for rank ≥ 4 / 5 / 6 (see ladder). |
| `notes`, `evidenceRef` | optional strings, part of the sealed hash. |

`sealProviderReceipt` refuses a supplied `evidenceHash` (`seal-input-has-evidence-hash`), refuses unknown fields, and refuses credential-like fields/values anywhere in the receipt (`secret-field-forbidden`, `secret-like-value`; e.g. an `apiKey`/`token` key or a value matching common `sk-…`, GitHub, AWS, Google, Slack, bearer or private-key patterns). Timestamps: `observedAt` may not be later than the seal clock (`observed-in-future`).

`digestProviderReceipt(receipt)` re-hashes everything except `evidenceHash`. `digestProviderBinding(binding)` hashes the binding. `canonicalJson` is the deterministic (sorted-key) encoder.

Minimal sealing:

```js
const receipt = sealProviderReceipt({
  receiptId: 'rcpt-live-1',
  tier: 'authenticated_live_provider',
  provider: 'openai', model: 'gpt-5.2-codex', accountAlias: 'owner-test-alias',
  runtime: 'macos-26.2/node-24.15.0', revision: 'rev-abc',
  action: 'redacted: one authenticated completion',
  artifactHash: 'sha256:…64hex…',
  reviewer: { id: 'reviewer-1', cleanContext: true, verdict: 'approved', reviewedAt: REVIEWED_AT },
  observedAt: OBSERVED_AT, expiresAt: EXPIRES_AT,
  provenance: { source: 'provider_api', method: 'provider_api_call', collectedBy: 'worker-310' },
  scope: 'workspace:demo',
  binding: { sourceDigest: '…', testDigest: '…', candidateId: 'candidate-v1' },
  authenticated: true,
  identityProvider: { id: 'provider-oauth', kind: 'external' },
  endpoint: { host: 'api.openai.com', scheme: 'https' },
}, { now: NOW });
```

### 3.1 Validation (`validateProviderReceipt(receipt, { now | clock, binding?, minSustainedMs? })`)

Returns `{ ok, valid, status, reasonCodes, issues[], receiptId, tier, provider, model, accountAlias, runtime, revision, scope, observedAt, expiresAt, artifactHash, agentId, executionId, reviewerId, sustainedElapsedMs }`, frozen. A structurally malformed receipt is **returned** (`ok:false, status:'invalid', reasonCodes:['invalid_input']`), never thrown at the caller. Status is one of `valid | expired | stale | rejected | invalid`.

Fail-closed rules (each has a `reasonCode`, plain `reason` and `remedy`):

- **Integrity:** recomputed digest ≠ `evidenceHash` → `evidence_hash_mismatch` (status `rejected`); bad artifact digest shape → `artifact_hash_invalid`.
- **Time:** `now >= expiresAt` → `expired`; `observedAt > now` → `observed_in_future`; `reviewedAt` before `observedAt` → `reviewed_before_observed`; `reviewedAt > now` → `reviewed_in_future`.
- **Reviewer:** `verdict !== 'approved'` → `reviewer_rejected`; `cleanContext !== true` → `reviewer_not_clean_context`; reviewer id equals `agentId` or `executionId` (NFKC/case/space-normalized) → `self_review_rejected`.
- **Exact binding:** when `binding` is supplied, any of the three fields differs → `binding_mismatch` (status `stale`) naming every mismatched field. The ledger always supplies its binding.
- **Tier qualification:** rules in §2.
- **Sustained window:** missing (`sustained_window_missing`), reversed (`sustained_window_invalid`), ends after observation (`sustained_window_after_observation`), shorter than `minSustainedMs` (`sustained_window_too_short`).

**Boundary/limit:** hashes are unkeyed SHA-256 — tamper-evidence, not signatures. A caller that can fabricate every field can compute a consistent hash; this core rejects inconsistent/missing/unbound evidence, not an all-powerful forger.

---

## 4. Ledger evaluation (`evaluateProviderEvidence(input, { now | clock })`)

```js
const report = evaluateProviderEvidence({
  requirements: [
    { id: 'tier-deterministic', tier: 'deterministic_module' },
    { id: 'live-openai', tier: 'authenticated_live_provider', provider: 'openai', scope: 'workspace:demo' },
    { id: 'packaged', tier: 'packaged_desktop' },
    { id: 'two-real-agents', kind: 'agent_handoff', tier: 'authenticated_live_provider', handoffId: 'handoff-1' },
  ],
  receipts: [receipt1, receipt2],
  handoffs: [handoff],
  binding: { sourceDigest, testDigest, candidateId },
}, { now });
```

**Requirement keys** (unknown keys fail closed): `id` (unique), `title?`, `kind` (`'tier'` default | `'agent_handoff'`), `tier` (required for `tier`; optional minimum for handoffs), `provider?`, `model?`, `scope?` (normalized equality filter on receipts; on handoffs `provider`/`model` match either party and `scope` must match), `mandatory` (default `true`), `handoffId` (required for `agent_handoff`), `minSustainedMs?` (sustained requirement), `maxAgeMs?` (receipt older than this is `stale_by_age`), `description?`.

**Requirement result:** `{ id, title, kind, tier, provider, model, scope, mandatory, path, verified, status, receiptId, reasonCodes[], issues[], remedy }` with `status ∈ { verified, pending, stale, expired, rejected, invalid }`. Status precedence is rejected → stale → expired → invalid → pending. When a receipt qualifies, the selected one is the highest rank, then latest `observedAt`, then `receiptId` ascending. When none qualifies, all candidate issues are aggregated and deduped by code.

**Paths.** `path = providerEvidence/<kind>/<tier|any>/<requirementId>`. The report lists every non-verified requirement (mandatory and optional) in `missingPaths[]` (each with `path, requirementId, kind, tier, provider, scope, mandatory, status, reasonCodes, remedy`) and as plain strings in `unverifiedPaths[]`. So "packaged desktop / physical device unavailable" is explicit: the requirement stays `pending` with `missing_evidence` (or `tier_below_required` when only a weaker receipt exists), the tier ledger entry is `pending` with `validReceiptCount: 0`, and the path is listed.

**Report (frozen, deterministic):**

```
{ schema:'shall.providerEvidence.ledger.v1', version:1, evaluatedAt, binding, bindingDigest,
  verdict:'complete'|'incomplete', complete,
  requirements[], receipts[], handoffs[],
  tiers:[{ tier, rank, requirementCount, mandatoryRequirementCount, verifiedCount,
           unverifiedCount, validReceiptCount, receiptCount,
           status:'verified'|'pending'|'not_required' } × 7],
  missingPaths[], unverifiedPaths[],
  counts:{ requirements, mandatoryRequirements, optionalRequirements, verifiedRequirements,
           unverifiedRequirements, mandatoryUnverified, receipts, validReceipts,
           invalidReceipts, handoffs, verifiedHandoffs },
  reportDigest }
```

`complete`/`verdict:'complete'` only when there is at least one requirement **and** every mandatory requirement is verified. Optional unverified requirements are listed but do not block. Empty requirements → `incomplete`. `reportDigest` is SHA-256 over canonical JSON of the report without `reportDigest`. Requirements and receipts are sorted by id internally, so evaluation is independent of input array order; inputs are never mutated and the whole report is deeply frozen.

`report.receipts[]` holds one validation summary per supplied receipt (`ok/valid/status/reasonCodes/issues/…`) so a forged/tampered receipt is visible and never silently dropped.

---

## 5. Two real agents, actual handoff, independent reviewer

`sealAgentHandoff(input, { now | clock })` → frozen handoff:

```
{ schema:'shall.providerEvidence.handoff.v1', version:1, handoffId, tier, scope,
  from:{ agentId, executionId, provider, model, accountAlias, receiptId },
  to:  { agentId, executionId, provider, model, accountAlias, receiptId },
  emittedAt, deliveredAt, acceptedAt, artifactHash, delivered:true,
  reviewer:{ id, cleanContext, verdict, reviewedAt, artifactHash, handoffId },
  binding:{ sourceDigest, testDigest, candidateId }, evidenceHash }
```

`verifyAgentHandoff({ handoff, receipts, binding }, { now | clock })` returns `{ verified, status, checks[], reasonCodes[], issues[], handoffId, tier, scope, fromAgentId, toAgentId, fromProvider, toProvider, fromModel, toModel, reviewerId, artifactHash }`. It checks, each as a named `check`:

| Check | Requirement |
|---|---|
| `handoff_integrity` | handoff evidence hash matches (else `evidence_hash_mismatch` → status `rejected`). |
| `handoff_binding` | handoff binding equals the ledger binding (`binding_mismatch` → `stale`). |
| `handoff_delivered` | `delivered === true` (`handoff_not_delivered`). |
| `handoff_time_order` | `emittedAt <= deliveredAt <= acceptedAt <= now`. |
| `distinct_agent_identity` | normalized `from.agentId !== to.agentId` (`agents_not_distinct`). |
| `distinct_execution_identity` | normalized `from.executionId !== to.executionId` (`execution_identities_not_distinct`). |
| `executor_receipts_verified` | both `receiptId`s resolve to supplied receipts that validate under `now` + `binding`, are at the handoff's tier or higher, and match the party on `agentId`, `executionId`, `provider`, `model`, `accountAlias`, `artifactHash`. |
| `reviewer_distinct` | reviewer id differs from both agents' `agentId`, `executionId` and account alias (`self_review_rejected`). |
| `reviewer_clean_context` | `cleanContext === true` (`reviewer_not_clean_context`). |
| `reviewer_approved` | `verdict === 'approved'` (`reviewer_rejected`). |
| `reviewer_binding` | reviewer binds this exact `handoffId` and `artifactHash` (`reviewer_subject_mismatch`). |
| `reviewer_time_order` | `acceptedAt <= reviewedAt <= now` (`reviewer_time_order`). |

A ledger requirement with `kind: 'agent_handoff'` verifies only when the named `handoffId` exists, `verifyAgentHandoff` is `verified`, and its tier/scope/provider filters match; otherwise it is `pending` with `missing_handoff` (or the verification's reason codes) and its path is listed. Verified handoffs appear in `report.handoffs` / `counts.verifiedHandoffs`.

**Trust boundary:** agent and reviewer ids are caller-supplied metadata; this core enforces distinctness, clean-context flag, ordering, binding and consistency — it does not authenticate a human or agent identity.

---

## 6. Queries

`queryProviderEvidence(report, filter)` filters a report without recomputation and returns frozen `{ filter, at, requirementCount, receiptCount, requirements[], receipts[] }`.

| Filter | Effect |
|---|---|
| `tier` | exact tier (requirements and receipts). |
| `minTier` | tier rank ≥ this tier. |
| `provider`, `model`, `scope` | normalized equality on requirement fields and receipt fields. |
| `status` | requirement status (`verified|pending|stale|expired|rejected|invalid`). |
| `receiptStatus` | receipt validation status (`valid|expired|stale|rejected|invalid`). |
| `mandatory`, `kind` | requirement filters. |
| `at` | injected time for expiry filters (defaults to `report.evaluatedAt`). |
| `expired` | receipts where `at >= expiresAt` (true) or still live (false). |
| `expiresBefore` / `expiresAfter` | receipts with `expiresAt <= t` / `expiresAt > t`. |

Unknown filter keys throw `providerEvidence/invalid-input`; a non-ledger object is rejected.

---

## 7. Public API

```js
import {
  PROVIDER_EVIDENCE_VERSION,
  PROVIDER_EVIDENCE_RECEIPT_SCHEMA, PROVIDER_EVIDENCE_LEDGER_SCHEMA,
  PROVIDER_EVIDENCE_HANDOFF_SCHEMA, PROVIDER_EVIDENCE_HANDOFF_RESULT_SCHEMA,
  PROVIDER_EVIDENCE_TIERS, PROVIDER_EVIDENCE_TIER_RANK,
  PROVIDER_EVIDENCE_STATUSES, PROVIDER_EVIDENCE_RECEIPT_STATUSES,
  PROVIDER_EVIDENCE_REVIEW_VERDICTS, PROVIDER_EVIDENCE_IDENTITY_KINDS,
  PROVIDER_EVIDENCE_DEVICE_KINDS, PROVIDER_EVIDENCE_REQUIREMENT_KINDS,
  PROVIDER_EVIDENCE_BINDING_FIELDS, PROVIDER_EVIDENCE_RECEIPT_KEYS,
  ProviderEvidenceError,
  canonicalJson, digestProviderBinding,
  sealProviderReceipt, digestProviderReceipt, validateProviderReceipt,
  sealAgentHandoff, digestAgentHandoff, verifyAgentHandoff,
  evaluateProviderEvidence, queryProviderEvidence,
  createProviderEvidenceLedger,
} from './packages/shall-product/src/providerEvidence.js';
```

- All returned data is deeply frozen; input objects are never mutated.
- **Injected clock only**: every seal/validate/verify/evaluate call needs `{ now }` (epoch ms / ISO / Date) or `{ clock: () => ms }`; otherwise `ProviderEvidenceError` with code `providerEvidence/missing-clock` is thrown. `createProviderEvidenceLedger({ clock })` is a stateless wrapper exposing `sealReceipt, sealHandoff, validateReceipt, verifyHandoff, evaluate, query`.
- `ProviderEvidenceError.code` always starts `providerEvidence/` (e.g. `invalid-input`, `missing-clock`, `duplicate-requirement-id`, `duplicate-receipt-id`, `duplicate-handoff-id`, `seal-input-has-evidence-hash`, `observed-in-future`, `secret-field-forbidden`, `secret-like-value`). Reason codes inside results use snake_case (`evidence_hash_mismatch`, `binding_mismatch`, …).
- The module imports only `node:crypto` (`createHash`). No filesystem, network, database, child process, timer or randomness API is referenced.

---

## 8. Tests and verification

Commands run from the worktree:

| Verification | Result |
|---|---|
| `node --test packages/shall-product/test/providerEvidence.test.js` | **35 tests, 35 pass, 0 fail, 0 skipped** (28 top-level, 7 per-tier subtests) |
| `npm test -w @shall/shall-product` | **1011 tests, 1011 pass, 0 fail, 0 skipped** |
| `npm test` (full workspace) | **3003 tests, 2956 pass, 0 fail, 47 skipped, exit 0** (26 workspace summaries; `EXIT:0`) |
| `npm run secret-scan` | passed: 1464 tracked text files, 0 findings (current tree only) |

Test list (28 top-level):

1. exports the seven-rung evidence ladder, rank map and frozen constants
2. sealProviderReceipt records every required field, is deterministic and frozen
3. every tier validates and satisfies a requirement at its own tier (7 subtests: one per tier)
4. receipts missing account alias, runtime, provider, model, expiry, provenance, scope or binding are rejected
5. a tampered or forged evidence hash is rejected and never satisfies a requirement
6. receipt binding must equal the exact source, test and candidate
7. expired receipts, future observations and maxAge staleness fail closed
8. self-review is rejected and the reviewer must be approved with clean context
9. a fixture receipt can never satisfy a live, packaged, physical or sustained criterion
10. a loopback identity provider, local endpoint, stub provider or fixture provenance is not live external
11. packaged desktop and physical device evidence require the matching qualification
12. sustained evidence requires a long enough real elapsed window
13. two distinct real agents with an actual handoff and independent clean-context reviewer are accepted
14. two agents sharing an execution identity or an agent identity are not distinct
15. a handoff must actually be delivered in order and bind the same artifact
16. the handoff reviewer must be independent, clean-context, approving and bound to the subject
17. a forged or stale-binding handoff is rejected, and executor receipts must be present and qualifying
18. a handoff requirement without a matching handoff stays pending with a missing path
19. missing and unverified paths are listed with their tier, scope and remedy
20. packaged desktop and physical device requirements with no evidence stay pending
21. queryProviderEvidence filters by tier, provider, scope, status and kind
22. queryProviderEvidence answers expiry questions at a supplied time
23. ledger evaluation is deterministic, order independent, frozen and leaves inputs untouched
24. pure core never reads a wall clock or uses randomness and imports only node:crypto
25. a missing clock is rejected; the configured ledger wrapper injects one and is stateless
26. credential-like fields and secret-looking values are refused in receipts
27. unknown fields, duplicate ids and malformed requirements fail closed
28. report verdict is complete only when every mandatory requirement is verified

The purity test monkeypatches `Date.now`/`Math.random` to count calls (zero during seal + evaluate), asserts exactly one `clock()` call per evaluation, checks a deep-frozen input is not mutated, and source-scans the module for forbidden reads/imports. No test is skipped. All fixture identities and account aliases are synthetic.

---

## 9. Limits — what this is NOT

- **Not runtime wiring and not evidence collection.** No provider call, browser/OAuth flow, installer inspection, device probe, scheduler, HTTP route, UI, SQLite/persistence, `index.js` export or collector calls this module. No real receipts were produced; **P0-06 remains Pending (owner-gated for real accounts)**. A green suite here means the pure ledger behaves as specified on fixtures only.
- **Not a qualification claim.** The packaged-desktop, physical-device and sustained rungs are structurally modelled and tested on synthetic receipts only. In this environment they remain `pending`/`missing_evidence` — the module never invents tier progress.
- **Not authentication.** Evidence hashes and bindings are unkeyed SHA-256 (tamper-evidence, not signatures/attestation). Reviewer/agent identities, `cleanContext`, `authenticated`, `identityProvider`, package/device/window fields and timestamps are caller-supplied metadata validated for internal consistency. A caller able to fabricate every input can produce a consistent ledger.
- **Strict ladder choice.** `packaged_desktop` / `physical_device` / `sustained` receipts must also satisfy the live-external fields (rank 3), package (rank 4), device (rank 5) and window (rank 6) requirements in order; a lower rung never substitutes. `minSustainedMs` is a caller-supplied requirement (no default window); the ledger never fabricates elapsed time. If a caller wants packaged evidence without live-provider claims, that is a policy choice outside this strict ladder.
- **No automatic revalidation/persistence.** Each call re-evaluates supplied receipts against the caller's injected clock and binding. Nothing is stored; callers must persist and re-run the ledger for a new candidate. Time and expiry are number comparisons only.
- **Expiry boundary:** `now >= expiresAt` is expired; `maxAgeMs` uses `now - observedAt > maxAgeMs` (equal is still fresh).
- **Query scope:** filters are normalized exact equality except tier rank; there is no full-text/provider-alias search and no UI.
- **No waivers / reviewer quorum / weighted score / risk acceptance.** This core complements, does not replace, `evidenceGate.js` (QA-01 predeclared criteria, thresholds, negative controls, independent review, waivers) or any independent installed-candidate verification (R01/R02/R07).
- **No status/ledger doc updates.** The crosswalk, checkpoint and requirement statuses are not edited; P0-06 stays Pending.

---

## 10. Next integration seam (not done)

A separately scoped runtime worker would have to emit real receipts from actual provider calls (collecting provider/model/account alias/runtime/revision/redacted action/artifact hash/window/package/device facts), persist them with the exact current `binding`, and call `evaluateProviderEvidence` for the real candidate. That needs owner credentials, authorization, audit design and real packaging/device access — none of which this pure core touches. Until then the honest report is: deterministic through real-local-tool behaviour is fixture-tested; the live/packaged/physical/sustained requirements are listed as missing paths, not claimed.
