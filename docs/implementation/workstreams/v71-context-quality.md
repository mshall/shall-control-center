# V7.1 P1-08 — Context Quality Monitor (pure core)

**Status:** BUILT · FIXTURE_TESTED — pure deterministic module and tests only. **No runtime/UI/ContextManager wiring, no HTTP route, no persistence, no `index.js` re-export, no automatic deletion/approval/editing.**
**Branch:** `swarm/v7-p108-context-quality` · **Base:** `82fafee` · **Worktree:** `.worktrees/worker-281-context-quality`
**Timeline:** tree-5b69afa374319480 · task `v71-p1-08`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Directive anchors:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P1-08; `docs/implementation/V7_REQUIREMENTS_REGISTER.md` V7-C3-01..04; `docs/implementation/workstreams/v7-context-manager.md`; `docs/implementation/workstreams/v7-context-prompt.md`; `docs/implementation/workstreams/v7-context-backup-wiring.md`.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-product/src/contextQuality.js` | NEW — pure Context Quality Monitor, report builder and pure owner correction descriptors |
| `packages/shall-product/test/contextQuality.test.js` | NEW — 18 tests covering the quality, privacy, determinism and correction contract |
| `docs/implementation/workstreams/v71-context-quality.md` | NEW — this handoff |

No `app.js`, migration, `index.js`, `contextManager.js`, Context Manager runtime adapter, UI, scheduler, prompt bridge, backup or provider code was touched. The module is not imported anywhere yet.

> **Import now:** `import { assessContextQuality, createContextQualityMonitor, ownerCorrectionDescriptor } from '@shall/shall-product/src/contextQuality.js';`

## 2. Public API

```js
import {
  CONTEXT_QUALITY_SCHEMA,          // 'shall.contextQuality.report.v1'
  CONTEXT_QUALITY_VERSION,         // 1
  CONTEXT_QUALITY_MONITOR_SCHEMA,  // 'shall.contextQuality.monitor.v1'
  CONTEXT_QUALITY_CORRECTION_SCHEMA, // 'shall.contextQuality.ownerAction.v1'
  CONTEXT_QUALITY_STATUSES,
  CONTEXT_QUALITY_TRUST_LEVELS,    // untrusted, low, reviewed, trusted
  CONTEXT_QUALITY_ACTIONS,         // edit, review, set_trust, pin, unpin, revoke, expire, delete, rebuild_index
  CONTEXT_QUALITY_EDITABLE_FIELDS, // metadata patch fields; no body content
  CONTEXT_QUALITY_ISSUE_KEYS,
  DEFAULT_CONTEXT_QUALITY_POLICY,
  ContextQualityError,
  createContextQualityMonitor,
  assessContextQuality,
  contextQualityScopeKey,
  ownerCorrectionDescriptor,
} from './packages/shall-product/src/contextQuality.js';

const monitor = createContextQualityMonitor({
  clock: () => Date.now(),       // injected clock: Date, epoch ms or ISO string; OR pass `now`
  reviewIntervalDays: 90,        // 1..3650, default 90
  staleAfterDays: 90,            // 1..3650, default 90
  lowTrustLevels: ['untrusted', 'low'], // default
});
const report = monitor.assess({ entries, requirements, retrievals, coverage });

// One-shot equivalent with explicit injected clock:
const report2 = assessContextQuality({ entries }, { now: NOW, reviewIntervalDays: 90 });
```

- `clock` is called once per `assess`; `now` is the fixed alternative. **No wall-clock fallback exists** — calling `assessContextQuality(input)` without `now`/`clock` throws `contextQuality/missing-clock`.
- `createContextQualityMonitor` returns a frozen `{ schema, policy, assess }`. Options are validated; unknown options throw `contextQuality/invalid-options`.
- Reports and descriptors are deeply frozen. Inputs are never mutated.
- `ContextQualityError` carries `.code`; codes: `contextQuality/missing-clock`, `contextQuality/invalid-options`, `contextQuality/invalid-input`, `contextQuality/invalid-entry`, `contextQuality/duplicate-entry-id`, `contextQuality/invalid-requirement`, `contextQuality/duplicate-requirement-id`, `contextQuality/invalid-retrieval`, `contextQuality/invalid-scope`, `contextQuality/invalid-coverage`, `contextQuality/invalid-correction`.

### 2.1 `assess(input)` input contract

Top-level keys: `entries`, `requirements` **or** `currentRequirements`, `retrievals` **or** `retrievalMetadata`, `coverage`. Unknown top-level keys fail closed; supplying both aliases for requirements or retrievals fails.

#### Entry metadata (`entries[]`)

The fields read are `id`, `scope`, `topic`, `trust`/`trustLevel`, `source`, `updatedAt`, `reviewedAt`/`lastReviewedAt`, `reviewAt`, `reviewIntervalDays`, `expiresAt`, `pinned`, `authority`/`instructionalAuthority`, `tokenEstimate`, `contentHash`, `supersedes`, `contradicts`, `status`.

- `status` defaults to `approved`; allowed: `approved | proposed | excluded | expired | revoked | deleted`.
- `scope` is a non-empty string or non-empty object (nested arrays/objects are allowed); object keys are canonicalised. Findings that are topic/source comparisons are **scope-isolated**.
- `topic` is trimmed; comparison uses a case-folded, whitespace-collapsed topic key.
- `source` may be a string, `{ type?, ref?, status?, deleted?, revoked?, exists? }` or null. `status: active|available|ok|present|verified` means available; `deleted|removed` → source deleted; `revoked` → source revoked; `missing|absent` → missing; other statuses → unavailable.
- Dates may be ISO strings, epoch ms or `Date` values. Invalid/unparseable values are **not** treated as expiry or staleness facts: they appear in `unknownDates` and get correction recommendations. A missing `reviewedAt` falls back to `updatedAt` for review scheduling.
- `tokenEstimate` is a caller-supplied non-negative integer; missing means 0.
- `contentHash` is an opaque caller-supplied string (for example a hash the persistence layer computed); it is only compared for equality. The monitor never reads, returns or hashes body content.
- `supersedes` and `contradicts` are entry ids (string or string array). Only ids for active approved entries participate.
- Extra fields on entries (for example `title`, `content`, `excerpt`, `tags` from a Context Manager view) are tolerated but **never copied into the report**. Passing them is safe; tests prove the sentinels do not leak.
- Deleted/revoked/proposed/excluded entries become `{ id, reason }` only. They are never included in quality findings, scope/topic/source maps, token sums, contradiction groups, duplicates or the item-level corrections payload. See §5.

#### Current requirements (`requirements[]`)

Fields read: `id`, `topic`, `scope`, `contentHash`, `source`, `authorized`, `authorizedBy`, `authorizedAt`, `updatedAt`, `reviewedAt`/`lastReviewedAt`, `reviewAt`, `expiresAt`, `supersedes`, `contradicts`, `status`.

- A requirement is **current** only when `authorized === true`, `status` is `current` (default) and `expiresAt` is absent or in the future. Unauthorised, expired, superseded, revoked or expired-status requirements go to `ignoredRequirements` as `{ id, reason }` only.
- A scoped requirement (`scope` present) only overrides memory in its own scope; a requirement without scope is a global requirement for its topic. Current requirements are listed in `currentRequirements`.
- Authorization is the caller-supplied flag, not an identity proof; `authorizedBy` is metadata copied into the report when supplied. The monitor does not authenticate anyone.

#### Retrieval metadata (`retrievals[]`)

Each record: `{ id?, at?, scope, entryIds, tokenCounts?, scopes? }`.

- `scope` is the retrieval scope label; `entryIds` is the list of returned entry ids (required to be unique within the record).
- `tokenCounts` is either an object keyed by returned entry id or an array aligned with `entryIds` (`tokens` is accepted as an alias). Missing counts fall back to the entry's `tokenEstimate`. Negative/non-integer or unknown-id counts fail.
- `scopes` is optional and either an object keyed by returned id or an array aligned with `entryIds`; it sets the per-entry returned scope used for the summary (otherwise the entry's own scope is used). This lets a report reflect cross-layer retrieval across workspace/project scopes.
- `id` is optional (defaults to `retrieval-0001…`) and unique. `at` is echoed only in the internal normalised metadata.

#### Coverage input (`coverage`)

`{ expectedTopics?: string[], expectedScopes?: Scope[], minEntriesPerScope?: positiveInteger }`.

### 2.2 Report shape (`shall.contextQuality.report.v1`)

```
{
  schema, version, assessedAt, readOnly: true, autoApply: false,
  policy: { reviewIntervalDays, staleAfterDays, lowTrustLevels },
  summary: {
    entries, assessedEntries,
    excludedEntries: { deleted, revoked, proposed, excluded },
    issueCounts: { outdated, expired, missingEvidence, superseded, lowTrust, missingTrust,
                   stale, unknownDates, contradictoryEntries, contradictionGroups,
                   exactDuplicateGroups, nearDuplicateGroups, crossScopeDuplicateGroups,
                   coverageGaps, corrections },
    tokenImpact: { tokens, activeTokens, flaggedTokens, recoverableTokens, cleanTokens },
    retrieval: { retrievals, returnedRefs, ignoredRefs, tokens, flaggedTokens, recoverableTokens },
    rebuildIndexRecommended
  },
  outdated[], expired[], missingEvidence[], superseded[], staleLowTrust[], unknownDates[],
  contradictions[], duplicates: { exact[], near[], crossScope[] },
  tokenImpact: { byScope[], totals },
  retrievedScopeSummary: { byScope[], totals, ignored[], ineligibleEntryIds[],
                           emptyRetrievalIds[], retrievalScopes[] },
  coverageGaps[],
  currentRequirements[], ignoredRequirements[],
  corrections[],
  excluded: [{ id, reason }],
  audit[],
  digest: 'sha256:<64 hex>'
}
```

- **`outdated[]`**: `id`, `topic`, `scope`, `scopeKey`, `trust`, `source`, `updatedAt`, `reviewedAt`, `reviewAt`, `reviewIntervalDays`, `reviewBasis` (`reviewAt` | `reviewedAt` | `updatedAt`), `dueAt`, `ageDays`, `overdueDays`, `pinned`, `authority`, `tokenEstimate`, `contentHash`.
  - Due precedence: explicit `reviewAt` → `reviewedAt + reviewIntervalDays` → `updatedAt + reviewIntervalDays`.
  - `outdated` when the due time is at or before the injected now. Pinning, trust and current requirements never hide an overdue flag.
- **`expired[]`**: `status: expired` or a valid `expiresAt <= now`; `expiredBy` is `status` | `date` | `status_and_date`, with `expiredDays` when a date applies. Expired entries are not fed into active outdated/stale lists.
- **`superseded[]`**: active entries whose ids appear in another active entry's `supersedes`; includes `supersededBy` ids.This is treated as obsolete, resolves same-topic conflict in favour of the successor and recommends expiry.
- **`staleLowTrust[]`**: active entries that are stale (age since last review/update exceeds `staleAfterDays`, or overdue) or below the configured trust threshold; `reasons` uses `outdated` | `stale`, `low_trust` | `missing_trust`.
- **`unknownDates[]`**: `{ entity: 'entry' | 'requirement', id, fields[], reasons[] }`. Reasons include `invalid_date`, `missing_review_basis`, `missing_review_history`. Unknown dates never become expired/outdated facts.
- **`missingEvidence[]`**: `reason` is `missing_source` | `source_deleted` | `source_revoked` | `source_unavailable`; includes sanitised `source`, dates, trust, token estimate.
- **`contradictions[]`**: each has `contradictionId`, `kind`, `topic`, `topics[]`, `priority`, `resolution`, `winnerType`, `winnerId`, `requirement` (or null), `requirements[]`, `entries[]`, `recommendedAction`.
  - `current_requirement_overrides_memory`: a current requirement with the same topic has a different `contentHash` (or explicitly contradicts/supersedes an id); `priority: 'current_requirement'`, `resolution: 'current_requirement_wins'`, winner is a current requirement. Current requirements always outrank stale, pinned or trusted memory. Both records expose dates and sources.
  - `current_requirement_conflict`: two or more current requirements on the same (scope, topic) have different hashes; unresolved, `winnerId: null`, no automatic winner.
  - `memory_conflict`: same-scope topic has multiple differing non-null hashes, or explicit `contradicts` ids connect active entries (including cross-topic links); unresolved, `winnerId: null`.
  - Scope isolation: same topic in different scopes is not a contradiction. A scoped requirement applies only to that scope; a global requirement applies wherever its topic occurs. `supersedes` removes the obsolete entry from conflict candidates. Same-topic/same-hash entries are duplicates, not contradictions.
- **`duplicates`**:
  - `exact[]`: same scope + same `contentHash` (non-null). `keepId` chosen by pinned → trust rank → newest `reviewedAt`/`updatedAt` → id; other ids are `duplicateIds`; includes `tokenEstimate`, `recoverableTokens`.
  - `near[]`: same-scope topic with at least two content-hash representatives. One representative per distinct hash (or per entry when the hash is null) is taken, then a best `keepId` and `candidateIds`; includes `possibleSavingsTokens`. Same-hash-only groups are exact duplicates and not also near duplicates.
  - `crossScope[]`: same hash appearing in multiple scopes; informational only, never counted as recoverable token savings.
  - Groups have deterministic `groupId`s (`exact-0001`, `near-0001`, `cross-0001`).
- **`tokenImpact`**: per scope and totals. Counts approved + expired statuses only; deleted/revoked/proposed/excluded entries contribute zero. `activeTokens` excludes expired; `flaggedTokens`/`cleanTokens` partition entries with/without at least one issue flag. `tokensByIssue` is an **overlapping** attribution (an entry may have several flags); `recoverableTokens` is unique and covers expired, superseded and exact-duplicate non-keep entries, with sorted `recoverableEntryIds`. `issueCounts` counts entries per flag.
- **`retrievedScopeSummary`**: per returned entry scope, plus totals. Per-occurrence token counts come from retrieval metadata; `retrievalCount` is distinct retrievals, `returnedRefs` is occurrences, `uniqueEntryCount` is distinct ids. Issue attribution uses the entry's current quality flags. `ignored[]` records only `{ id, reason }` for ids that are deleted/revoked/proposed/excluded/unknown. Their tokens are **excluded from all retrieval counts** (totals, by-scope, issue attribution). `ineligibleEntryIds` includes those ids plus expired entries that were returned; `emptyRetrievalIds` records retrievals with no returned ids for coverage. `rebuildIndexRecommended` is true when any ineligible id was returned.
- **`coverageGaps[]`**: `kind` is one of `missing_expected_topic`, `missing_expected_scope`, `scope_below_minimum_entries`, `requirement_without_memory`, `entry_missing_topic`, `scope_without_healthy_memory`, `retrieval_without_eligible_entries`. Scope coverage is scoped where the requirement is scoped. "Healthy" means a current (active, non-superseded) entry with zero issue flags.
- **`corrections[]`**: pure recommendation descriptors, ordered deterministically by `entryId` (null first), action, reason; `correctionId` is `corr-000001…`. Each has `{ schema, correctionId, action, entryId, reason, payload, requiresOwnerAction: true, autoApply: false, applied: false }`.
  - Produced actions include `review` (review overdue/stale/low trust/unknown date/contradiction), `expire` (past expiry, superseded), `delete` (expired status retained, exact duplicate, revoked retained), `edit` (suggested metadata fields for missing evidence/topic/invalid dates) and `rebuild_index` (retrieval contained deleted/revoked/proposed/excluded/expired entries).
  - Report payloads contain only ids, suggested field names, review intervals and dates — never titles/content/topics of deleted/revoked entries.
  - `rebuild_index` payload `entryIds` lists only ids; its `entryId` is null.
- **`excluded[]`**: sorted `{ id, reason }` for deleted/revoked/proposed/excluded. For deleted/revoked records exactly two keys exist. No topic, scope, source, hash, token estimate or content is included anywhere for these entries.
- **`audit[]`**: content-free `assess_context_quality` summary, `exclude_entry` events (`entryId`, `reason` only for excluded ids) and `recommend_correction` events (`entryId`, `recommendation`, `reason`). No title/content/excerpt/topic/source is written.
- **`digest`**: SHA-256 over the canonical sorted-key JSON of the report core (everything except `digest`). Deterministic reproducibility aid; it is not an authenticated tamper seal (no key).

### 2.3 `ownerCorrectionDescriptor(input)`

Pure action-descriptor builder for an owner to apply later through the existing Context Manager APIs. It never mutates input and never applies anything.

Supported actions (`CONTEXT_QUALITY_ACTIONS`, no `approve` exists):

| Action | Required input | `payload` |
|---|---|---|
| `edit` | `entryId`, `patch` | `{ patch }` — allowed metadata keys: `topic`, `source`, `reviewIntervalDays`, `reviewedAt`, `reviewAt`, `expiresAt`, `contentHash` only |
| `review` | `entryId` | `{ reviewedAt?, reviewIntervalDays? }` — this is the review-date action |
| `set_trust` | `entryId`, `trust` | `{ trust }` — one of `untrusted/low/reviewed/trusted` |
| `pin` / `unpin` | `entryId` | `{ pinned: true | false }` |
| `revoke` | `entryId` | `{}` |
| `expire` | `entryId` | `{}` |
| `delete` | `entryId` | `{}` |
| `rebuild_index` | optional `scope`; no `entryId` | `{ scope? }` |

Optional `reason`, `at` (→ `requestedAt`) and `actor` (metadata only; no authentication). The descriptor has `schema: CONTEXT_QUALITY_CORRECTION_SCHEMA`, `requiresOwnerAction: true`, `autoApply: false`, `applied: false`; it is deeply frozen. It clones owner-supplied patch/source objects so descriptor freezing never freezes the caller's input. Invalid action, unknown field, forbidden edit field, invalid interval/date/trust or missing entry id throws `contextQuality/invalid-correction`. There is intentionally **no apply function** in this slice.

## 3. Determinism, purity and privacy invariants

- No `Date.now`, `new Date()` (zero-arg), `Math.random`, `setTimeout`/`setInterval`, `process.*`, filesystem, network, child-process or fetch use. Only `node:crypto` is imported, solely for the SHA-256 report digest.
- The clock is injected through `clock` (function called once per assess) or fixed `now`; no implicit wall-clock read.
- Lists are sorted by stable string comparison so a report for the same inputs is byte-identical; reversing entry input order produces the same digest (tested). Scope objects are canonically key-sorted.
- All arrays/objects returned by the report are deep-frozen; assessment does not mutate inputs, including excluded entries and raw input content fields.
- Deleted/revoked entries are represented only by id/reason. They never add to token/retrieval totals, never appear in findings or cross-scope maps, and are absent from the report's content (extra fields such as `content`, `title`, `excerpt`, `tags`, `topic`, `source` are never copied). Tests inject unique secret sentinels on those entries and assert none appears in `JSON.stringify(report)`.
- The monitor never deletes, approves, edits, pins, revokes, expires or rebuilds anything. The report is `readOnly: true`, `autoApply: false`; every correction has `applied: false` and `autoApply: false`; `CONTEXT_QUALITY_ACTIONS` has no approve action.

## 4. Test coverage (`packages/shall-product/test/contextQuality.test.js`, 18 tests)

| Area | What is asserted |
|---|---|
| Clean report | schema/version/clock, frozen deep copies, zero findings, token bucket counters, digest shape |
| Outdated | review interval, explicit reviewAt, updatedAt fallback, per-entry interval, pinned still flagged, future review ignored |
| Expired | date and status expiry, expiry days, active token exclusion, recoverable tokens, corrections |
| Missing evidence | missing/null, source deleted, source revoked, unavailable; edit recommendations |
| Requirements override | current authorised requirement outranks stale pinned trusted memory; dates/sources/winner; matching hash does not conflict; unauthorised/expired requirements inactive |
| Contradictions | unresolved same-scope memory conflicts and conflicting current requirements; no invented winner |
| Supersession / explicit contradicts | successor resolves conflict; cross-topic explicit contradicts surfaces |
| Duplicates | exact hash per scope, keep selection, near-duplicate topic representatives, cross-scope informational, recoverable token savings, no mutation/no auto-delete |
| Scope isolation / policy | same topic in different scopes is not a contradiction; scoped requirement only overrides own scope; configured review/stale/low-trust thresholds |
| Token impact & retrieval | per-scope token buckets; retrieval metadata arity/maps; per-entry scopes honoured; deleted/revoked/expired excluded or flagged appropriately; rebuild index; ignored id/reason |
| Deleted/revoked privacy | only id/reason records; excluded from retrieval/token counts; no sentinel content/title/topic/source/hash in serialized report |
| Unknown dates | invalid reviewedAt/expiresAt and fully missing dates flagged, not crashed or treated as facts; edit/review recommendations |
| Corrections | all descriptor flags; review/expire/delete/rebuild present; builder covers edit/review date/set_trust/pin/unpin/revoke/expire/delete/rebuild; invalid descriptors throw |
| Coverage gaps | expected topics/scopes, minimum entries, requirement topics, missing topic, unhealthy scope |
| Low trust | untrusted/low/missing trust flagged for review; reviewed/trusted not; no auto-promotion |
| Determinism & clock | same input byte-identical, reversed entry order same digest, mutable injected clock changes result, fixed now works, missing clock throws |
| Validation | structured errors for malformed input, duplicate ids, bad scope/trust/token/topic/supersedes, requirement/retrieval/coverage errors |
| Purity | source has no wall clock/random/fs/network/process; only `node:crypto`; no approve action |

### Commands and results (run from the worktree)

```bash
node --test packages/shall-product/test/contextQuality.test.js
# tests 18 · pass 18 · fail 0  (duration ~70 ms)

npm test --workspace=@shall/shall-product
# tests 800 · pass 800 · fail 0  (18 new + 782 existing)

npm test
# 26 workspaces · tests 2693 · pass 2647 · fail 0 · cancelled 0 · skipped 46 · exit 0
```

The full-suite run rewrote the known unrelated timestamp churn in `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was reverted with `git checkout --` and is not part of this commit. No servers, watchers or background jobs were started.

## 5. Limits / not claimed

- **Pure core only.** No app.js, Context Manager runtime adapter, owner HTTP routes, UI, DB/persistence, scheduler, prompt bridge, provider dispatch, scheduler or package `index.js` export was changed. Wiring the monitor to real persisted `v7.context.state.v1` entries, retrieval metadata and owner UI remains Lead follow-up work.
- **No semantic inference.** Contradiction and duplicate detection use normalised topic, caller-supplied `contentHash` and explicit ids only. Same-topic/different-hash entries are both suspected near-duplicates and unresolved contradictions; the report never chooses truth among memories. Missing hashes weaken detection; equal hashes are assumed equal content (no re-hash or collision check).
- **Caller-supplied metadata.** `contentHash`, `tokenEstimate`, retrieval `tokenCounts`, review dates, trust, source status, `authorized` and `authorizedBy` are not verified by this module. Requirements are "current" because the caller marked them authorized and unexpired; this is not an authentication or actor-allowlist check. Entry fields are tolerated extras and are never copied, but inputs are trusted as metadata.
- **Token impact is estimate-based.** `tokenEstimate` and retrieval `tokenCounts` are caller numbers, not measured provider tokens. `tokensByIssue` overlaps across issues; only `recoverableTokens` is unique (expired, superseded, exact-duplicate non-keep). A `tokenCounts` total that includes an excluded entry is not honoured — per-entry counts are required to subtract excluded ids; unknown ids are ignored from counts.
- **Retrieval metadata is declared, not observed.** The monitor cannot prove what a runtime dispatched; it reports the metadata supplied. `retrievalScopes`/`emptyRetrievalIds` extras expose only retrieval ids and scopes; unknown returned ids are `{ id, reason: 'unknown_entry' }` and excluded from all counts.
- **Unknown dates are conservative.** They are surfaced in `unknownDates` with recommended review/edit corrections, not silently treated as fresh or expired; entries with no review basis are neither outdated nor automatically renewed.
- **Review/staleness semantics.** Default interval and stale-after both 90 days; `reviewAt` takes precedence if present. `stale` means overdue or older than `staleAfterDays` since last review/update; `issueCounts.stale` counts all stale entries (including overdue). Policy values are caller-configurable 1..3650.
- **Corrections are descriptors, not executed actions.** No apply helper exists here. Owner identity/confirmation, transition legality (for example revoking already deleted entries, approving), persistence and audit writes must be enforced by the caller/Context Manager. Edit descriptors are restricted to metadata fields and do not include body content edits; richer Context Manager edits remain its own API.
- **Digest is unkeyed SHA-256.** It aids deterministic comparison and basic integrity checks but is not a MAC/signature and does not protect against an attacker who can recompute it. The report/audit is not persisted or tamper-evident beyond this digest.
- **No persistence/retention policy.** Reports are returned in memory only; no storage, cross-replica locking, scheduled scan, background expiry sweep or historical comparison exists. Scope/topic/trust values are caller data and may reveal sensitive labels — the redaction duties remain with the Context Manager/persistence layer.
- **No content redaction claim for active metadata.** Active findings deliberately include topic/source refs/dates/hashes as required; they are assumed already redacted by Context Manager. This module never sees or copies body content. It cannot guarantee unlabelled sensitive metadata is non-sensitive.

## 6. Handoff

- Lead: review and merge this pure core as `swarm/v7-p108-context-quality`; wiring is a separate slice (map persisted Context Manager entry views to the metadata input, compute/store `contentHash` and `tokenEstimate`, record retrieval ids/scopes/token counts, route owner correction descriptors through the existing authorization/approval and Context Manager APIs).
- No shared files, runtime/UI files, branches, merges or pushes were touched by this worker. Commit contains only these three NEW files.
