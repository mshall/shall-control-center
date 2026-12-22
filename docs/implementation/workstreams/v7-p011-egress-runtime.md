# V7.1 P0-11 — egress runtime wiring (final outbound enforcement)

**Status:** **BUILT · WIRED · FIXTURE_TESTED** — pending Lead integration; not MERGED.
**Branch:** `swarm/v7-p011-egress-runtime` · **Base:** `effea2d` · **Task:** `v71-p0-11` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-270-egress-runtime` (work only there; no merge/rebase/push).
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0

**Directive read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` row **P0-11**, the merged pure core handoff `docs/implementation/workstreams/v7-p011-egress-policy.md`, the V7 C3 prompt-context handoff `docs/implementation/workstreams/v7-context-prompt.md`, and E2 row 4 evidence `docs/implementation/workstreams/v7-e2-local-summary.md` §2–§3, §7.

> **Evidence label:** FIXTURE_TESTED. Everything runs in temp SQLite (all 67 migrations) + temp dataDir + gated loopback IdP owner + fixed clock + fake local model + injected controlled remote sinks (no real provider, external network, owner data or secret). This is not MERGED and not a production privacy guarantee; see §9 limits.

## 1. Scope files (only these four)

| File | Change |
|---|---|
| `apps/local-runtime/src/egressRuntime.js` | **NEW** — runtime bridge around the merged pure `egressPolicy.js`: persistent state, source classification derivation, owner API service methods, final provider-CLI runner check, blocked-outcome/checkpoint cleanup, external webhook fetch guard, shared remaining-channel gate. |
| `apps/local-runtime/src/app.js` | **modified** — instantiate the runtime; wrap the real `ExecutionService` provider runner + dispatch; guard the real `ProactiveWebhookDeliverer` fetch; push a visible `Egress blocked` step; add owner-only `/api/v1/v7/egress/*` routes; expose `v7Egress`. |
| `apps/local-runtime/test/v7-p011-egress-runtime.test.js` | **NEW** — 5 integration tests (owner loopback IdP, temp SQLite 67 migrations, controlled sinks). |
| `docs/implementation/workstreams/v7-p011-egress-runtime.md` | **NEW** — this handoff. |

No migration (state lives in `workforce_settings`), no `v3-client`/UI change, no package index change, no dependency change, no other shared file touched.

## 2. Activation / default (honest)

| Condition | State | Remote behavior |
|---|---|---|
| Default: no `SHALL_V7_EGRESS_ENFORCEMENT=1`, no persisted `v7.egress.state.v1` row | **inactive**, transparent pass-through | Existing behaviour unchanged (all existing provider/local-model tests keep running). |
| `SHALL_V7_EGRESS_ENFORCEMENT=1` (or `createApp({ v7EgressEnforcement: true })`) and no persisted state | **active**, pure default policy `localOnly:true`, `allowedDestinations:[]` | **Fail closed for every remote destination** (`deny_local_only_policy` / unknown quarantine); local model untouched. First decision persists a state row. |
| Any owner write through `/api/v1/v7/egress/*` (policy / classification / approval) | **active** even without the env flag (owner persisted egress state) | Conservative default unless the owner allowlists an exact destination. |
| Corrupt/tampered state | **active corrupt fail-closed** | Every remote decision is denied `egress_runtime/state_corrupt`; no sink call; status reports `corrupt:true`. An explicit owner policy write resets to a fresh trusted state. |

- Env flags: `SHALL_V7_EGRESS_ENFORCEMENT=1`; `SHALL_V7_EGRESS_REGION` (default `provider-default`; a safe allowlist binding label, not a claim of geographic location).
- `createApp` options: `v7EgressEnforcement`, `v7EgressRegion`, test-only `v7EgressWebhookFetch` (never HTTP-supplied).
- Policy is **global** (one owner instance) and scoped by exact destination; there is no per-project policy in this slice.
- Legal legacy tests and default deployment are intentionally **not** silently enforcing by default; an owner who wants enforcement sets the env flag (or writes the owner policy). The tests prove both the inactive pass-through and the active fail-closed modes.

## 3. Where the final decision runs (real runtime boundaries)

### 3.1 Real provider CLI dispatch (and every retry)

- `createApp` constructs the existing `ExecutionService` with a runner wrapped by `v7Egress.wrapProviderCliRunner(executionRunner ?? defaultRunner)`, then wraps the executor with `v7Egress.wrapExecutor(...)`.
- The wrapper sits **inside `ExecutionService.dispatch`, immediately at the real runner invocation**, after provider/budget/context/directory gates. It receives the **exact final `prompt` string** the provider CLI would see (the service builds its template itself), so the operation digest binds the actual outbound payload bytes — not a caller-supplied preview or the work-item description shortcut.
- Destination for this adapter: `{ locality:'remote', providerId:'provider_cli:<kind>', region:<configured region> }`; channel is `dispatch` on attempt 1 and **`retry`** when the prompt row's persisted `attempts > 1` (owner `/api/v1/prompts/:id/retry` or scheduler retry). Every retry re-evaluates the exact digest on the `retry` channel.
- On deny/quarantine: the real runner/sink is **never called**. `wrapExecutor` turns the service result into the existing visible `blocked` outcome (`status:'blocked'`, safe `reason`, `code`, `egress` summary); `runPromptRun` pushes an `Egress blocked` step and moves the work item to `blocked`. The failed checkpoint row the service wrote for the blocked attempt is removed so an owner retry after policy/approval changes can dispatch again (verified in tests). Audit events/ledger remain content-free.
- When inactive, both wrappers are transparent pass-throughs to the same runner (including the injected test runner).
- The same wrapped executor is used by `POST /api/v1/execute/:workItemId`; there is no prompt metadata for those items, so a work-item source is `unknown` unless the owner declares `workItemId`/`operationId: work-item:<id>` via `/classifications`.

### 3.2 External webhook adapter = `telemetry` channel

- `ProactiveWebhookDeliverer` now gets `fetchImpl: v7Egress.wrapWebhookFetch(...)`. The guard runs immediately before the real fetch with the **exact JSON body** and URL; destination is `providerId:'webhook'`, `region:'origin-<sha256(origin)[0..16]>'` (`webhookDestination(url)`); channel is `telemetry`.
- On deny the guarded fetch returns a non-2xx sentinel (`status:403`); the deliverer records only its existing failure audit and throws, the route returns an error, and the real fetch sink is never called.
- On allow (owner exact policy entry + exact approval) the real fetch proceeds once. `ProactiveWebhookDeliverer`'s `now` comes from the runtime clock, so a fixed test clock keeps the payload (including `at`) identical between the deny and approved retry; with a real clock a fresh payload time needs a fresh exact approval (see §9 limits).
- Owner declarations for this adapter use source id `finding:<findingId>` or operation id `webhook:<findingId>`.

### 3.3 Remaining channels: `fallback`, `secondary_reviewer`, `file_preview`, `tool_call`, `log` (and shared `dispatch`/`retry`/`telemetry`)

There is **no existing runtime path that sends prompt/attachment content to a remote fallback provider, secondary reviewer, file-preview service or generic remote telemetry/tool/log sink** in this slice. No fake new remote feature was invented. Instead `v7Egress.attemptRemote({ operationId, content, destination, channel, sourceId, sourceKind, sourceType }, sink)` is the one shared final gate for those channels (and any future remote adapter): it derives sources/declarations, calls pure `recordOutbound`, persists the whitelisted ledger entry and calls the supplied sink **only when allowed**; the test drives a controlled sink for all 8 channels and proves a confidential marker gets zero calls. Future remote adapters must call this (or the same `evaluateAndRecord`) before their sink. This is an honest limit, not a claim those remote features exist.

### 3.4 Local model

The local model path (`ask` Ollama chat / local coding agent) is unchanged and is **allowed** under active enforcement even with an unknown/unclassified prompt (unknown is quarantined from *remote* only). The test proves a local `ask` completes while visibility/protection is active; local calls are not written to the outbound ledger because they never leave the local scope.

## 4. Source classification derivation (content-free)

Every prompt-run operation always includes a `prompt_revision` source for the prompt itself, then the max over all available sources is taken by the **pure** core:

| Source | Derived classification | Notes |
|---|---|---|
| Prompt metadata | `metadata.egress.classification`, `metadata.egressClassification`, `metadata.dataClass` (also `egress.classification` inside `egress`), else `unknown` | Invalid/`RESTRICTED` → `unknown` (quarantine), never lowered |
| Prompt metadata `metadata.egress.sources[]` | source descriptor `classification` (or unknown); only metadata fields, raw `content`/`text` is rejected by the pure normaliser → unknown | supports `derived_summary`, `reviewer_handoff`, `cached_output`, `tool_output`, `file_preview`, `log`, …; a derived summary with `derivedFrom` inherits the pure max |
| `metadata.contextInjection.provenance[]` (worker-recorded) | explicit provenance `classification` if present; else maps the Context Manager project policy sensitivity: `standard→internal`, `sensitive→confidential`, `restricted→highly_confidential`; no policy → `unknown` | real worker injection tested; provenance never has text |
| Attachments linked by `prompt_run_id` | `unknown` by default | owner resolves by `sourceId: <attachmentId>` |
| `prompt_requirements` for the prompt | inherits the prompt's declared class; else `unknown` | owner can raise with `sourceId: <requirementId>` (`current_requirement` source type) |
| Explicit owner declaration | `POST /api/v1/v7/egress/classifications` with `promptId` / `workItemId` / `operationId` / `sourceId` | source-scoped declaration resolves an unknown source; a concrete source can only be raised, never lowered; `declaredBy` is server-derived; revocable |

Effective classification is the max over all of them (pure `effectiveClassification`); `unknown` ranks above `highly_confidential` → remote quarantine; `confidential`/`highly_confidential` → remote prohibited (local-only) regardless of policy/approval; `public`/`internal` can be remote only with an exact destination allowlist entry **and** an exact valid approval.

## 5. Operation digest, destination, channel, approval

- `computeOperationDigest({ operationId, classification, content })` is computed from the **exact outbound content** and effective classification; `operationId` is `prompt-run:<promptId>` (retries share it), `work-item:<id>` for direct execute, or `webhook:<findingId>`. The digest and non-reversible content digest never contain raw content in state/ledger.
- Approval binds `operationDigest + classification + destination{id,locality,providerId,region} + channels[] + expiresAt`; the decision also uses the exact `channel` (`dispatch`, `retry`, `telemetry`, …).
- `now` is injected from the existing `v7Now` seam (tests move it to exercise expiry). Expiry at the boundary, not-yet-valid, revoked, digest/destination/classification/channel mismatch all deny with their pure codes.
- `approvedBy` / `revokedBy` / `declaredBy` are **always server-derived** from the owner session (the owner user id; legacy auth-unconfigured runtime uses the bootstrap owner). Body-supplied `approvedBy` is ignored (tested).
- Approval grant/revoke/list are persisted in the same state row as the ledger.

## 6. Owner-only HTTP surface

All routes are under `/api/v1/v7/egress/`; the existing central auth gate gives signed-out `401` and signed-in non-owner `403 authz/route-not-wired`; the handler re-derives the instance owner and also denies a non-owner itself. The test covers 401 unauthenticated, 403 signed-in non-owner, and owner 200/201.

| Method + path | Body / result |
|---|---|
| `GET /api/v1/v7/egress/status` | `{ schema, enabled, enforcement, flagEnabled, statePresent, corrupt, corruptReason, policy, policyUpdatedAt, policyUpdatedBy, approvalCount, ledgerCount, classificationCount, channels, providerRegion, activation }` |
| `GET /api/v1/v7/egress/policy` | `{ policy, updatedAt, updatedBy, corrupt }` |
| `POST /api/v1/v7/egress/policy` | body is `{ localOnly:boolean, allowedDestinations:[{providerId,region,maxClassification?,channels?}] }` (or `{policy:…}`); pure `normalizePolicy` validates; saves + returns `{ policy, updatedAt, updatedBy }`; also resets a corrupt state |
| `GET /api/v1/v7/egress/approvals` | `{ total, approvals }` (content-free) |
| `POST /api/v1/v7/egress/approvals` | `{ operationDigest, classification, destination, channels?, basis, expiresAt }`; server sets `approvedBy`; returns 201 `{ approval }` |
| `POST /api/v1/v7/egress/approvals/:id/revoke` | `{ reason? }` safe token; server sets `revokedBy`; returns `{ approval, changed }` |
| `GET /api/v1/v7/egress/classifications` | `{ total, classifications }` (metadata only) |
| `POST /api/v1/v7/egress/classifications` | `{ classification, promptId?, workItemId?, operationId?, sourceId?, note? }`; returns 201 `{ classification }` |
| `POST /api/v1/v7/egress/classifications/:id/revoke` | returns `{ declaration, changed }` |
| `GET /api/v1/v7/egress/ledger?limit=100` | `{ total, entries }` newest-N (limit 1–500) whitelisted ledger entries |

No request body ever supplies the actor/owner. Error responses map pure `egress_policy/*` and `egress_runtime/*` codes (4xx for invalid, 404 for not-found, 409 for corrupt-on-write).

## 7. Persistence and ledger

- `workforce_settings['v7.egress.state.v1']` — **no migration**. Shape:
  `{ schema:'shall.v7.egressRuntime.state.v1', version:1, policy:<normalized pure policy>, policyUpdatedAt, policyUpdatedBy, classificationSeq, classifications:[owner declarations], egress:{schema:'shall.egressPolicy.state.v1', approvalSeq, ledgerSeq, approvals, ledger}, integrity:'sha256:<canonical state digest>' }`.
- Integrity is a SHA-256 over `egressStableStringify` of the state body (tamper-evident, not a MAC). Any parse/schema/digest/shape failure is corrupt → fail closed. The owner reset path creates a fresh trusted state (old unreadable ledger is not carried forward).
- The outbound ledger is the pure core's exact whitelist (asserted in tests):
  `{schema, seq, at, decision, code, reason, operationId, operationDigest, channel, classification, destination, approvedBy, approvalId, basis, quarantined}`.
  It never contains raw prompt/attachment/context content, source descriptors, titles or markers. Tests assert the marker is absent from the ledger JSON, persisted `workforce_settings` state, `audit_events` payloads, and `prompt_runs.steps_json` (raw prompt/attachment bytes and work-item description remain local canonical store data by design).
- Every final remote attempt appends one entry: allow → `allow_remote_with_basis`; unknown → `quarantine_unknown_classification`; confidential/high → `deny_classification_remote_prohibited`; local-only → `deny_local_only_policy`; mismatch/missing/expired/revoked approvals → their pure deny codes. Denied attempts do not call the sink; allowed ones record the approval id/basis/actor.

## 8. Tests (`apps/local-runtime/test/v7-p011-egress-runtime.test.js`, 5 tests)

All harness tests: temp SQLite **file** through **67 migrations**, temp `dataDir`, gated loopback IdP owner session + linked identity, second non-owner account (one test), fixed `v7Now`, fake local model, injected controlled `executionRunner`/webhook fetch/`attemptRemote` sinks that only count/capture calls. No real provider/network.

1. **Owner API + provider dispatch** — 401 signed out / 403 signed-in non-owner / owner status/policy; unknown prompt → `quarantine_unknown_classification`, zero sink; policy allowlist; highly_confidential and confidential markers never reach the sink on dispatch or retry, even with an approval (approval cannot override local-only); internal with policy but no approval denied; exact approval with server-derived `approvedBy` (spoofed body value ignored) then owner retry (`retry` channel) calls sink once with the exact marker payload; ledger whitelist, digest/destination/channel binding, approval id; markers absent from ledger/state/audit/steps.
2. **Approval lifecycle + local allowed** — expired at boundary (`deny_approval_expired`), wrong digest (`deny_approval_digest_mismatch`), wrong destination (`deny_approval_destination_mismatch`), revoked (`deny_approval_revoked`) each denied with zero sink calls; local `ask` model completes under active enforcement (unknown prompt, no approval, remote sink untouched, not ledgered).
3. **Source derivation** — prompt metadata internal; owner `promptId` declaration; metadata `derived_summary` source raises max; attachment linked → unknown quarantine then owner `sourceId` resolution → internal; requirement raised to confidential via `sourceId`; real context injection for `provider_cli:codex` with restricted project sensitivity → highly_confidential + blocked; owner classification view/revoke; markers absent from ledger/state.
4. **All channels + webhook telemetry** — `attemptRemote` with a counted fake sink for all 8 channels: confidential marker denied, sink 0, per-channel ledger channel; unknown quarantine on `fallback`; real webhook adapter denies a highly_confidential finding before real fetch; internal webhook with policy but no approval denied; exact approval (channels `['telemetry']`, fixed clock) then allowed and real injected fetch called exactly once, ledger allow. Markers content-free in ledger.
5. **State integrity + activation** — tampered persisted policy fails integrity (`corrupt:true`, `active_corrupt_fail_closed`); next internal prompt blocked with `egress_runtime/state_corrupt`, zero sink, corrupt raw row left untouched/not silently rewritten; owner policy reset → valid state, fresh ledger; separate default (`v7EgressEnforcement:false`, no state) status `enabled:false`/`inactive`, `attemptRemote` transparent pass-through with one sink call and no state row created.

Commands (from the worktree):

```bash
node --test --test-reporter=spec apps/local-runtime/test/v7-p011-egress-runtime.test.js
# tests 5 · pass 5 · fail 0 · skipped 0
```

Full suite / secret scan: `npm test` → **tests 2525 · pass 2481 · fail 0 · cancelled 0 · skipped 44 · todo 0 · exit 0**; `npm run secret-scan` → **1359 tracked text files, 0 findings** (after staging the new files).

## 9. Limits / what is NOT claimed (honest)

1. **No real remote fallback, secondary-reviewer, file-preview, generic tool/log sink exists in this runtime slice.** Those channels are enforced only through the shared `attemptRemote` gate and its injected-sink test; only provider CLI dispatch/retry and the proactive external webhook adapter are real wired remote boundaries here.
2. **Source classification is declared/metadata-derived, not semantic.** No ML/PHI classifier was added; unlabelled sensitive free text in prompt text (without metadata/declaration/source) is `unknown` → remote quarantine, but this is fail-closed behavior, not detection. Context sensitivity mapping (`standard/sensitive/restricted`) is a project-level heuristic; per-entry classification remains absent.
3. **Exact-digest approval is strict/frequent.** Changing prompt bytes, context injection, classification, destination, channel set or expiry requires a new approval. An owner must make a denied attempt (or otherwise compute the digest) to discover the exact `operationDigest` from the ledger before approving; there is no "approve next payload" wildcard. Once any approval exists, a new operation with no matching digest reports `deny_approval_digest_mismatch` rather than `deny_approval_required` (pure core behavior).
4. **Webhook `at` is part of the exact payload.** With a real clock, each webhook attempt changes `at`, so the exact digest changes; approve only against the digest recorded at the attempt you intend to allow (tests use a fixed clock). No semantic equivalence or wildcard approval is claimed.
5. **Digest is unkeyed SHA-256; state integrity is SHA-256, not a MAC.** A malicious DB writer could rewrite both state and digest; owner authentication/permission boundaries protect the API path. Single-process synchronous writes; no concurrent writer protocol beyond SQLite serialization. No retention/trim policy for the ledger (owner may cap via API; state grows).
6. **Policy/approvals are instance-global**, not per project/workspace/user. Only the instance owner is authorized; shared principals are denied on `/api/v1/v7/egress/*`.
7. **Legacy default is off** (unless env flag or persisted owner state). Until the owner activates it, prompts are not protected by this layer. No UI, no v3-client, no migration, no remote push/PR/merge.
8. **`RESTRICTED` maps to `unknown`** (quarantine), not to a concrete level; `unknown` cannot be approved until a concrete class is set by owner declaration/metadata. A declaration revoke removes its resolution; the source falls back to unknown if it had no other declaration.
9. **Local storage is not "never stored locally".** Raw prompts, attachment bytes, work-item descriptions and checkpoint/audit metadata remain in the local canonical store as before; the guarantee here is that they are not sent to a remote sink and the egress ledger/state/audit/steps contain no raw marker. Denied attempts still appear as content-free local audit/checkpoint/step records (checkpoint row for a denied provider attempt is removed to permit retry).
10. **Provider CLI destination region is a configured label** (`SHALL_V7_EGRESS_REGION`, default `provider-default`), not a discovered cloud region. Webhook destination is `providerId:'webhook'` + `region:'origin-<hash>'`.
11. **No correctness proof beyond these tests**; not a certification, not production-readiness, not MERGED.

## 10. Verification evidence (this worktree, final run)

- Focused test: `node --test --test-reporter=spec apps/local-runtime/test/v7-p011-egress-runtime.test.js` → **tests 5 · pass 5 · fail 0 · cancelled 0 · skipped 0**.
- Regression smoke: `v7-context-prompt.test.js` (3) + `v5-proactive-webhook-api.test.js` (2) + `app.test.js` (19) → **24 pass / 0 fail**.
- Full suite: `npm test` → **tests 2525 · pass 2481 · fail 0 · cancelled 0 · skipped 44 · todo 0 · exit 0** (includes the 5 new tests; the run rewrote an unrelated existing evidence file, which was restored to HEAD before commit).
- Secret scan: `npm run secret-scan` → **1359 tracked text files, 0 findings** (current tree after staging; exit 0).
