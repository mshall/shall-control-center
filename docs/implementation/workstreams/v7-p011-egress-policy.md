# V7.1 P0-11 — pure deterministic egress / privacy policy core (no runtime wiring)

**Status:** **BUILT · FIXTURE_TESTED — pure core only, NOT WIRED; P0-11 service slice only.**
**Branch:** `swarm/v7-p011-egress` · **Base:** `bd0f70c` · **Task:** `v71-p0-11` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-269-egress-policy` (work only there; no merge/rebase/push).

**Directives read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` row **P0-11** (end-to-end egress/privacy classification from every source through prompt revision, derived summaries, retrieval, attachments, logs, cached outputs, tools, fallback, reviewer handoffs; final outbound enforcement; quarantine unknown; prove synthetic confidential markers cannot leave local scope including retries/telemetry/preview/secondary reviewer; redacted outbound ledger), the V7 C3 context-manager contract (`docs/implementation/workstreams/v7-context-manager.md`), the prompt-context bridge (`docs/implementation/workstreams/v7-context-prompt.md`) and the E2 row 4 evidence (`docs/implementation/workstreams/v7-e2-local-summary.md` §2–§3, §7).

> **Evidence label:** FIXTURE_TESTED. Everything here is a deterministic in-memory decision. No network, filesystem, database, process, provider dispatch, UI, installed app or real agent was involved. This is not MERGED and not a live egress service.

## 1. Why this slice exists (directive gap)

E2 row 4 (w229) sent a synthetic HIGHLY_CONFIDENTIAL note through the real local model. The evidence recorded a **classification discrepancy**: the real worker's `Classification` step was `INTERNAL · allowed` because the prompt worker only auto-classifies (`classifyContent` → INTERNAL for that note) and explicit `dataClass` is not honoured by the prompt worker. The `HIGHLY_CONFIDENTIAL → local_model allow / remote deny` result was exercised only through `/api/v1/classification/guard` + pure `decideProviderRoute`. There is no final outbound enforcement and no aggregation of classifications across prompt revision, retrieval, summaries, attachments, handoffs, cache, tools, retry/fallback, telemetry or previews.

This slice supplies the **pure decision core** for that missing enforcement:

**effective classification = max over every source → destination policy → exact binding → final outbound decision → redacted ledger.**

It does **not** wire itself into `app.js`, the worker, provider dispatch, Context Manager, the router or the DB.

## 2. Scope files (only these three NEW files)

| File | Change |
|---|---|
| `packages/shall-product/src/egressPolicy.js` | **NEW** — pure deterministic classification aggregation, destination policy, approval binding, final outbound decision, redaction helper, content-free outbound ledger, exact operation digest. |
| `packages/shall-product/test/egressPolicy.test.js` | **NEW** — 19 focused fake-clock tests. |
| `docs/implementation/workstreams/v7-p011-egress-policy.md` | **NEW** — this handoff. |

**No existing file was modified.** No `index.js` export change, no runtime wiring, no route, no scheduler, no migration, no UI, no dependency change, no package-lock change. Parallel w268 (`app.js` / lifecycle) is untouched.

> **Import (until the Lead adds a re-export):**
> `import { createEgressState, grantApproval, decideOutbound, recordOutbound } from '@shall/shall-product/src/egressPolicy.js';`

## 3. Constants and shapes

### 3.1 Classifications (ascending rank)

| Level | Rank | Remote |
|---|---|---|
| `public` | 0 | possible only via allowlist + exact approval |
| `internal` | 1 | possible only via allowlist + exact approval |
| `confidential` | 2 | **never** (local-only) |
| `highly_confidential` | 3 | **never** (local-only) |
| `unknown` | 4 | **quarantine** — blocked until owner resolution |

`EGRESS_LOCAL_ONLY_CLASSIFICATIONS = ['confidential','highly_confidential','unknown']`.
`unknown` is a quarantine sentinel that ranks above `highly_confidential`; `maxClassification([])` is `unknown` (fail closed, never `public`).

### 3.2 Source kinds (`EGRESS_SOURCE_KINDS`)

`prompt_revision`, `retrieved_memory`, `context_entry`, `attachment`, `derived_summary`, `reviewer_handoff`, `cached_output`, `tool_output`, `telemetry`, `file_preview`, `log` — plus free `sources` entries.

Each source descriptor: `{ id, kind, classification, sourceType?, tags?, derivedFrom?, resolution? }`.
Normalised source: `{ id, kind, tag: '<kind>:<id>', classification, classificationRank, classificationBasis: 'declared'|'inherited'|'unknown'|'owner_resolution', classificationRaised, sourceType, tags, derivedFrom: [{id,kind,tag,classification}], resolution }`.

- `sourceType` ∈ `owner | current_requirement | system | file | email | webpage | plugin | model | tool | reviewer | derived | unknown` (aligned with Context Manager provenance).
- `tags` are validated safe tokens (no free text), sorted, deduped (≤24).
- Unknown descriptor fields are **rejected** — e.g. a raw `content`/`text` field on a source is an error, not silently stored.
- Missing `classification` becomes **`unknown`**.
- A **derived summary** with `derivedFrom` inherits the maximum of its inputs; a lower declared value is raised (`classificationRaised: true`) and is never honoured. A summary may raise the class; it can never lower it.
- `applyOwnerResolution(source, { classification, resolvedBy:'owner', resolvedAt, basis })` is the only resolution path: only owner, only an `unknown` source, only to a concrete class (not `unknown`). The resolution provenance is stored on the source.

### 3.3 Operation descriptor (`analyzeOperation`)

```js
analyzeOperation({
  id: 'op-1',
  digest: 'sha256:<64 hex>',          // exact operation digest (required)
  classification?, dataClass?,         // optional declared class (participates in the max)
  content?,                            // optional raw content; hashed for verification, never retained
  promptRevision?, retrievedMemory?, contextEntries?, attachments?,
  derivedSummaries?, reviewerHandoffs?, cachedOutputs?, toolOutputs?,
  telemetry?, filePreviews?, logs?, sources?,
}) // → { id, digest, sources: [normalised], classification: {
   //      level, rank, sourceCount, counts, contributors, tags, quarantined, localOnly, declared } }
```

Buckets accept one descriptor or an array. A bucket entry without `kind` gets the bucket kind. Duplicate source ids are rejected. `content` is never returned or stored.

`effectiveClassification(sources)` returns the same aggregate (`level`, `rank`, `sourceCount`, `counts`, `contributors`, `tags`, `quarantined`, `localOnly`) over any list.
`deriveSummarySource({ id, derivedFrom, classification?, sourceType?, tags? })` is the convenience constructor.

### 3.4 Destination and policy

Destination: `{ id?, locality: 'local'|'remote', providerId?, region?, fallback?: [destination…] }`.

- A **remote** destination must explicitly name both `providerId` and `region` (missing → `egress_policy/invalid_destination`).
- `fallback` is explicit metadata only; it is **never auto-selected**. `decideDestinationChain` evaluates each candidate separately; a candidate is selected only if its own decision is `allow`.
- Policy (`normalizePolicy(policy)`, `DEFAULT_EGRESS_POLICY`):
  `{ localOnly?: boolean (default true), allowedDestinations: [{ id?, providerId, region, maxClassification?: 'public' (default), channels?: all }] }`.
  A missing policy is **local-only** (fail closed). Allowlist entries require `providerId`+`region`; `maxClassification: 'unknown'` is rejected; duplicate destination ids are rejected.
- `EGRESS_OUTBOUND_CHANNELS`: `dispatch`, `retry`, `fallback`, `secondary_reviewer`, `telemetry`, `file_preview`, `tool_call`, `log`. All go through the same decision; channel is separately allowlisted by the policy entry and covered by the approval's `channels`.

### 3.5 Approvals

`grantApproval(state, { now, approvalId?, basis, approvedBy, operationDigest, classification, destination, channels?, expiresAt })`

Approval record: `{ schema, id, approvalSeq, basis, approvedBy, operationDigest, classification, destination:{id,locality,providerId,region}, channels, grantedAt, expiresAt, revokedAt:null, revokedBy:null, revocationReason:null }`.

- `basis` ∈ `EGRESS_APPROVAL_BASES = ['owner_explicit_authorization','owner_policy_allowlist','owner_resolution']`.
- `approvedBy` is a validated safe id (caller-supplied; this module has no authentication).
- `expiresAt` is **required** and must be in the future of `now`; expired at the boundary (`now >= expiresAt`).
- `channels` default `['dispatch']`, canonical order, must be a non-empty subset of the channel list.
- `classification: 'unknown'` cannot be approved (resolve first). `confidential`/`highly_confidential` approvals may be granted but never satisfy a remote decision.
- `revokeApproval(state, { now, approvalId, revokedBy?, reason? })` sets `revokedAt`/`revokedBy`/`revocationReason`; idempotent; prior ledger entries are never rewritten; unknown id → `egress_policy/approval_not_found`.

### 3.6 Decision and ledger

`decideOutbound(state, { now, operation, destination, channel?, policy? })` → frozen decision:

```js
{
  schema: 'shall.egressPolicy.decision.v1',
  evaluatedAt, operationId, operationDigest, channel,
  destination: { id, locality, providerId, region },  // exact
  classification, classificationRank, sourceTags, sourceCount, contributors,
  quarantined, decision: 'allow'|'deny'|'quarantine', allowed,
  code, reason, ownerAction, basis, approvedBy, approvalId, approvalExpiresAt,
}
```

Decision codes (`EGRESS_DECISION_CODES`, all exported):

| Code | Meaning |
|---|---|
| `allow_local` | local destination allowed (all classes) |
| `allow_local_quarantined` | local allowed; unknown remains quarantined from remote until owner resolution |
| `allow_remote_with_basis` | allowlisted + class/channel admitted + valid approval basis |
| `quarantine_unknown_classification` | unknown classification: every remote destination blocked |
| `deny_classification_remote_prohibited` | confidential / highly_confidential cannot go remote |
| `deny_local_only_policy` | local-only policy: no remote / remote fallback |
| `deny_destination_not_allowed` | remote destination not in allowlist |
| `deny_classification_exceeds_destination` | class above the allowlist entry's maxClassification |
| `deny_channel_not_allowed` | channel not allowed for that destination |
| `deny_approval_required` | remote needs an approval record |
| `deny_approval_digest_mismatch` | no approval for this exact digest |
| `deny_approval_destination_mismatch` | no approval for this exact destination |
| `deny_approval_classification_mismatch` | no approval for this exact classification |
| `deny_approval_channel_mismatch` | approval does not cover the channel |
| `deny_approval_revoked`, `deny_approval_expired`, `deny_approval_not_yet_valid` | approval lifecycle |
| `deny_operation_digest_mismatch` | supplied digest ≠ digest recomputed from destination-independent content when `content` is carried |

**Decision order (fail closed):** exact operation digest check (when `content` present) → local allow → unknown quarantine → confidential/highly_confidential remote deny → local-only policy → destination allowlist → max classification → channel → approval filtering (digest → destination → classification → channel → revoked → not-yet-valid → expired) → allow.

`recordOutbound(state, request)` runs `decideOutbound` and appends a whitelisted, **content-free** ledger entry:

`{ schema, seq, at, decision, code, reason, operationId, operationDigest, channel, classification, destination, approvedBy, approvalId, basis, quarantined }`

It contains destination, class, decision, reason, approvedBy, digest and time; it **never** contains raw prompt text, `content`, source titles or secret markers. `state = { schema:'shall.egressPolicy.state.v1', approvalSeq, ledgerSeq, approvals: [], ledger: [] }` (frozen; pure; every mutation returns a new state).

### 3.7 Exact operation digest

`computeOperationDigest({ operationId, classification, content })` → `sha256:<64 hex>` over canonical JSON of `{ schema:'shall.egressPolicy.operationDigest.v1', operationId, classification, contentDigest: 'sha256:<canonical content>' }`.

- Deterministic across object key order (`egressStableStringify` sorts keys recursively).
- **Binds** operation id, effective classification and the canonical content.
- The **exact destination** is bound by the approval record (id + locality + providerId + region) and is carried on every decision and ledger entry; channel is bound by `approval.channels`. The digest deliberately excludes destination so the same operation can be re-evaluated for an explicit fallback destination against *that* destination's own policy and approval.
- When the raw operation carries `content`, `decideOutbound` recomputes the digest from the actual destination class/content and denies `deny_operation_digest_mismatch` on any mismatch (even for a local destination). Without `content` the caller-supplied digest is trusted as the exact digest input.

### 3.8 Redaction helper

`redactEgressText(text, { markers?: string[] })` → `{ text, count, kinds, counts }` (frozen, deterministic).

- Explicit literal markers: replaced longest-first, every occurrence, with `[REDACTED:explicit_marker]` (empty markers rejected).
- Pattern secrets: private-key blocks, AWS access keys, GitHub tokens, `sk-…` API keys, JWTs, `Bearer …` tokens, labelled `api_key/secret/password/token` assignments → `[REDACTED:<kind>]`.
- Idempotent on its own output; `redactEgressString(text, options)` returns just the string.
- Redaction is **defence in depth**, not a proof for unlabelled free-text PHI/names (same limit as C3).
- The ledger does not need redaction: it never stores content at all.

## 4. What the pure core guarantees (proven by tests)

1. **Max across all sources**: prompt revision + retrieved memory + context entries + attachments + derived summaries + reviewer handoffs (+ cached outputs, tool outputs, telemetry, file previews, logs, explicit declared class) — highest wins; missing → `unknown`.
2. **Derived summary inheritance**: summary cannot lower the classification of its inputs (raised + marked); retrieval of any source still maxes it back up.
3. **Quarantine unknown**: every remote channel is `quarantine` while any source is `unknown`; local is allowed but flagged `quarantined`; only owner resolution to a concrete class unblocks remote (then still requires policy + exact approval).
4. **Confidential markers cannot leave local scope**: `confidential` / `highly_confidential` deny on all channels (`dispatch`, `retry`, `fallback`, `secondary_reviewer`, `telemetry`, `file_preview`, `tool_call`, `log`) even with an open policy and a matching approval; local is allowed. The synthetic E2 marker is asserted absent from the ledger/state.
5. **Local-only policy**: every remote channel and remote fallback denied (`deny_local_only_policy`) even with an allowlist + approval; missing policy defaults to local-only; chain selects nothing.
6. **Allowed public remote only with basis**: explicit destination allowlist + matching max classification + allowed channel + valid approval on the exact digest/classification/destination/channel/expiry; decision reports `basis`, `approvedBy`, `approvalId`, exact digest/destination.
7. **Approval expiry / revocation / binding**: exact-boundary expiry, not-yet-valid, revoked (idempotent), digest / classification / destination / channel mismatches all deny with distinct codes; revocation never rewrites earlier ledger entries.
8. **Every outbound path is evaluated and ledgered**: retry/fallback/secondary reviewer/telemetry/file preview/tool call/log each produce a decision and a sequential redacted ledger entry.
9. **Redacted ledger**: whitelisted keys only; no raw prompt, `content` key or synthetic marker in `JSON.stringify(state)`; detached/frozen.
10. **Determinism / purity**: injected `now` is mandatory (`egress_policy/invalid_time` otherwise); source has one import (`node:crypto`), no `Date.now`, no `Math.random`, no timers, no fetch, no fs/net; same inputs → deep-equal decisions; inputs never mutated; state/approvals/ledger frozen.

## 5. Public API (all exports from `packages/shall-product/src/egressPolicy.js`)

**Schemas / constants:** `EGRESS_STATE_SCHEMA`, `EGRESS_APPROVAL_SCHEMA`, `EGRESS_DECISION_SCHEMA`, `EGRESS_LEDGER_ENTRY_SCHEMA`, `EGRESS_POLICY_SCHEMA`, `EGRESS_OPERATION_DIGEST_SCHEMA`, `EGRESS_CLASSIFICATIONS`, `EGRESS_CLASSIFICATION_RANK`, `EGRESS_LOCAL_ONLY_CLASSIFICATIONS`, `EGRESS_SOURCE_KINDS`, `EGRESS_SOURCE_TYPES`, `EGRESS_OUTBOUND_CHANNELS`, `EGRESS_APPROVAL_BASES`, `EGRESS_DESTINATION_LOCALITIES`, `EGRESS_DECISIONS`, `EGRESS_DECISION_CODES`, `DEFAULT_EGRESS_POLICY`, `EgressPolicyError`.

**Classification / sources:** `normalizeClassification`, `classificationRank`, `maxClassification`, `normalizeSource`, `sourceTag`, `effectiveClassification`, `deriveSummarySource`, `applyOwnerResolution`.

**Destination / operation / digest:** `normalizeDestination`, `normalizePolicy`, `analyzeOperation`, `computeOperationDigest`, `normalizeOperationDigest`, `egressStableStringify`.

**Redaction:** `redactEgressText`, `redactEgressString`.

**State / decisions / ledger:** `createEgressState`, `grantApproval`, `revokeApproval`, `decideOutbound`, `decideDestinationChain`, `recordOutbound`.

```js
let state = createEgressState();
const digest = computeOperationDigest({ operationId: 'op-1', classification: 'public', content: outboundText });
state = grantApproval(state, {
  now, basis: 'owner_explicit_authorization', approvedBy: 'owner',
  operationDigest: digest, classification: 'public',
  destination: { id: 'provider-alpha', locality: 'remote', providerId: 'provider-alpha', region: 'eu-west-1' },
  channels: ['dispatch', 'retry'], expiresAt: nextHourIso,
}).state;
const { state: next, decision, entry } = recordOutbound(state, {
  now,
  operation: {
    id: 'op-1', digest,
    promptRevision: { id: 'rev-1', classification: 'internal' },
    retrievedMemory: [{ id: 'mem-1', classification: 'public', sourceType: 'file' }],
    attachments: [{ id: 'att-1', classification: 'internal', sourceType: 'file' }],
    derivedSummaries: [{ id: 'sum-1', classification: 'internal' }],
    reviewerHandoffs: [{ id: 'rh-1', classification: 'public', sourceType: 'reviewer' }],
    content: outboundText,
  },
  destination: DESTINATION,
  channel: 'dispatch',
  policy: { localOnly: false, allowedDestinations: [{ id: DESTINATION.id, providerId: DESTINATION.providerId, region: DESTINATION.region, maxClassification: 'internal', channels: ['dispatch', 'retry'] }] },
});
if (!decision.allowed) { /* show decision.code / ownerAction; do NOT dispatch */ }
// else dispatch only when decision.destination and decision.operationDigest equal the exact attempt;
// append `next` as the new ledger state.
```

> Note: the source list in the example is abbreviated; every bucket source needs a unique `id` + valid `kind` (bucket default) + `classification`. Use `deriveSummarySource` for a real `derivedFrom` inheritance check.

## 6. Verification (Node v24.15.0, run from the worktree)

```bash
node --test packages/shall-product/test/egressPolicy.test.js
# tests 19 · pass 19 · fail 0

npm test --workspace=@shall/shall-product
# tests 676 · pass 676 · fail 0  (19 new + 657 existing)

npm test
# full suite: tests 2516 · pass 2472 · fail 0 · cancelled 0 · skipped 44 · exit 0 (26 workspaces; includes the 19 new tests)
```

### Test coverage map (19 tests)

| Requirement | Test |
|---|---|
| Five levels, rank order, unknown maximum, fail-closed empty max | “classification levels: canonical normalization…unknown as the fail-closed maximum” |
| Source tags, every bucket aggregated, declared dataClass, strict source validation | “source tags and effective classification = max over prompt revision, retrieved memory, context entries, attachments, derived summaries and reviewer handoffs” |
| Summary cannot lower input class; retrieval keeps the max | “a derived summary and retrieval can never lower the maximum classification” |
| Unknown quarantine on all remote channels; local flagged; owner resolution only | “unknown classification is quarantined from every remote channel and only an owner resolution unblocks it” |
| Local allowed without approval for every class/channel | “local destinations are allowed without any approval for every classification” |
| Confidential/highly_confidential never remote even with open policy+approval, all channels | “confidential and highly_confidential data can never leave local-only…” |
| Local-only policy denies all remote channels/fallback despite approval | “a local-only policy denies remote dispatch, retry, fallback, secondary reviewer, telemetry, file preview, tool calls and logs even with an approval” |
| Public remote allow only with allowlist + max class + channel + approval basis | “public remote dispatch is allowed only with an explicit allowlist entry, max classification, channel and approval basis” |
| Approval binds digest, classification, destination | “an approval binds the exact operation digest, classification and destination” |
| Approval channel coverage | “an approval covers only the channels it names” |
| Expiry boundary, past expiry rejected, not-yet-valid | “approval expiry is enforced at the exact boundary and a past expiry cannot be granted” |
| Revocation immediate; prior ledger preserved; idempotent | “revoking an approval immediately invalidates it and never rewrites prior ledger entries” |
| All channels evaluated + redacted ledger full shape/no marker | “every channel is evaluated and recorded in a redacted outbound ledger containing no raw prompt or secret marker” |
| Deterministic marker/secret redaction | “redactEgressText deterministically removes explicit markers and common secret shapes” |
| Canonical digest binds content/class/id, stale digest denied | “operation digest is canonical, deterministic and binds content, classification and operation id” |
| Purity: injected clock only, no wall clock/fs/net/random | “the module is pure: injected clock only, no wall clock, network, filesystem or randomness” |
| Immutable state, approval fields, input not mutated, validation | “state is immutable, approvals bind basis/digest/classification/destination/channels/expiry, and inputs are never mutated” |
| Explicit fallback chain: only own policy+approval wins; confidential/unknown never | “a fallback is selected only when its own destination, classification policy and approval pass” |
| Remote requires providerId+region; fallback metadata not authorisation; policy defaults | “remote destinations require explicit providerId and region; fallback metadata never authorises its own route” |

## 7. Limits / not claimed (honest)

1. **No runtime wiring.** `app.js`, `runPromptRun`, `guardAiRequest`, `decideProviderRoute`, Context Manager, `contextPrompt.js`, DB, HTTP routes, worker, UI and `index.js` are untouched. Nothing reads this module yet, so real prompts are not protected by it until the Lead wires it. E2 row 4's explicit-`dataClass` gap remains in the real worker.
2. **Caller-supplied identity.** `approvedBy`/`revokedBy` are validated safe id strings, not authenticated principals; approvals and `now` are supplied by the caller. Real auth/actor allowlists must sit in front (as with Context Manager). Anyone with direct module access can pass `owner`.
3. **Pure decision, no I/O.** No network, DB, ledger persistence, signature/MAC, revocation eventing, TTL sweeper or clock read. `now` must be passed explicitly; persistence of `state` is the caller's job (single writer), and the state is not a tamper-evident seal.
4. **Pattern redaction is defence in depth.** It replaces explicit markers + common secret shapes only; it cannot guarantee detection of unlabelled free-text PHI, names, paraphrases or novel secret formats. The ledger never stores text at all; use `redactEgressText` for telemetry/log/preview payloads that do carry text.
5. **Approval granularity is exact.** Changing content, classification (including owner-resolution changes), destination, channel set or expiry requires a new/extended approval; there is no wildcard or standing approval. This is deliberate but may cause operationally frequent regrants.
6. **Digest is unkeyed SHA-256**, not a signature. Collision resistance is standard SHA-256; integrity against a malicious writer requires an authenticated channel/MAC upstream. `operationId` and `classification` are validated tokens; content must be JSON-serialisable (canonical JSON).
7. **Channel allowlist defaults are permissive for an allowlisted remote destination** (all eight explicit channels if `channels` omitted), while the **approval** default is only `['dispatch']`. Owners should set explicit `channels` in both policy and approvals; confidential/unknown still deny regardless.
8. **Local is always allowed** (including for `unknown`, flagged quarantined) — quarantine blocks remote only. There is no "block all use" state in this slice.
9. **`decideDestinationChain` returns the attempt list but does not write ledger entries.** Wiring should call `recordOutbound` for the actual attempt(s) it makes; the helper never selects a destination that did not independently `allow`. A fallback destination needs its own allowlist entry + its own approval (same digest is fine).
10. **No semantic classification.** The maximum over declared/classified source labels is deterministic but not an ML classifier; unlabelled sensitive text is not auto-detected. Classification of retrieved context entries comes from the Context Manager (`classification` does not exist there yet — the wiring must synthesise it or map sensitivity).
11. **Audit/ledger retention** is unbounded in memory (caller may trim/persist externally). No DB migration, no UI, no `index.js` re-export, no tests for real provider dispatch.

## 8. Handoff / next wiring steps (Lead, separate slice)

1. Re-export from `packages/shall-product/src/index.js` if desired (not done here).
2. At prompt creation/revision and worker claim, build source descriptors from the real prompt revision, Context Manager `retrieve()` items, attachments, derived summaries, reviewer handoff, cached outputs, tool outputs, telemetry/file preview/log. Map existing `shall-classification` classes: `PUBLIC|INTERNAL|CONFIDENTIAL|HIGHLY_CONFIDENTIAL` → lower-case; `RESTRICTED` is **not** one of the five P0-11 levels — represent it as `highly_confidential` or `unknown` (documented decision required).
3. Call `analyzeOperation`/`decideOutbound` **at the actual dispatch boundary** with the chosen destination (`providerId` + `region`; `local_model` → locality `local`). On `!allowed`, do not dispatch/retry/fallback/emit telemetry/preview; surface `code` + `ownerAction` to the owner.
4. Persist `state` (approvals + ledger) at safe checkpoints via the caller's store; never put raw prompt/content into state or ledger.
5. Wire approvals to existing owner authorization/approval events; bind digest from the exact outbound payload via `computeOperationDigest`; set explicit `channels` and short `expiresAt`.
6. Route every outbound path (dispatch, retry, fallback, secondary reviewer, telemetry, file preview, tool call, log) through `recordOutbound`; evaluate fallback candidates via `decideDestinationChain`.

---

*Created 2026-12-22 on the V7.1 P0-11 directive. Evidence labels only: BUILT · FIXTURE_TESTED, NOT WIRED, not MERGED, not a production privacy guarantee.*
