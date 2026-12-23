# V7.1 P0-05 — independent validation of the integration queue runtime and local git adapter (SW-359)

**Status:** Independent **FIXTURE_TESTED** validation — **3/3 new tests PASS**. **No source or product file was edited.**
**Task:** SW-359 / P0-05 / R05 · **Branch:** `swarm/v7-p005-integration-queue-runtime-validation` · **Base:** `942cf566cbf3d0d713c3301ca18d522dbad8b7d5`
**Worktree:** `.worktrees/worker-359-integration-queue` · **Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 (Darwin)

**Directives read:** `docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md` P0-05 (and P0-01 for the delivered receipt/audit), `docs/implementation/workstreams/v7-p005-integration-queue.md`, `docs/implementation/workstreams/v7-p001-integration.md`, `packages/shall-product/src/integrationQueue.js`, `apps/local-runtime/src/lifecycleIntegration.js`, `apps/local-runtime/src/lifecycleRuntime.js`, the owner integration routes in `app.js`, the pure queue tests and the prior `v7-p001-integration.test.js`.

> **Verdict for the Lead:** the local integration adapter behaves as claimed on its core path. The new tests observed owner-only enqueue/integrate through the real loopback IdP, real candidate commits in temp bare + working repositories, stale/out-of-scope artifact rejection, preserved dirty owner changes, a real CAS `update-ref` delivery of the exact verified SHA when `main` is not checked out, real accumulated `node --test` combined checks, base-drift requeue, a real rebase conflict, semantic conflict diagnostics with safe choices only, idempotent replay and persisted lifecycle/queue audit events. Two existing defects/limits are recorded: **W359-F1 (Medium)** — a shared-resource conflict is safely refused but leaves **no persisted conflict diagnostic/audit event and no owner API to release an integrated candidate's resource hold**, so a later overlapping candidate can stay permanently stuck; **W359-F2 (Low)** — the integration status API always returns `queueDigest: null`. Rollback/reverse is not supported (honestly refused after delivery). No push occurs.

## 1. Scope (new files only)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js` | **NEW** — independent runtime validation: 3 tests (CAS delivery/guards, semantic combined-check conflict, shared-resource overlap + base drift/rebase conflict). |
| `docs/implementation/workstreams/v7-p005-integration-queue-runtime.md` | **NEW** — this report. |
| `reports/evidence/v7-p005-integration-queue-runtime-2026-12-23.json` | **NEW** — machine-readable evidence, findings and commands. |

**No existing/source/product file was edited.** No `app.js`, `lifecycleIntegration.js`, `lifecycleRuntime.js`, `integrationQueue.js`, `lifecycleEvidence.js`, migration, package, lockfile, UI or another workstream file changed. No dependency or schema was added. No server/port/DB/temp repo/process is left running or open; every test closes its runtime and IdP in `finally` and removes its temp root (including any linked worktrees the adapter left).

## 2. Harness — real runtime, real git, only temp fixtures

Every test starts a fresh `createApp` with:

- **Temp SQLite** file through all **67 migrations**, temp data dir, `autoStartScheduler:false`; verified `schema_migrations` count = 67.
- **Gated loopback test IdP** (`startLoopbackTestIdentityProvider`) with a verified instance **owner** and a second verified **non-owner** account/org/workspace; real Google-start → callback → `shall_web_session` cookies. Signed-out requests carry no cookie.
- **Temp bare origin** (`git clone --bare`), a **temp working target repository** cloned from it and checked out on a separate `safeguard` branch so **`main` is not checked out** (this forces the adapter's atomic `git update-ref <ref> <new> <old>` CAS path rather than a checkout fast-forward), plus separate temp **workspace clones**. Real `git` commands only, all inside the test's temp root.
- Deterministic **scripted local model** through the real `LocalCodingAgent` tool loop (not a provider, not an LLM claim) and the real deterministic local review/evidence path to `ready_for_integration`.
- **Default real command runner** (no injected seam): combined checks are actual `node --test` child processes started by the adapter with `cwd` = its disposable detached `git worktree`, on the exact integrated commit. The adapter's candidate/integration worktrees live under the OS temp dir and are removed; assertions check `git worktree list` has one entry afterwards.
- `v7Now: Date.now()`, 10-minute integration lease, `v7HostResourceFacts: () => ({})`. No network, push, external provider or owner data. The "owner advance" in test 3 is a normal commit made in a separate temporary worktree of the fixture repo.
- Fixture secret-like files (`.env` and `memo.txt` with a synthetic marker) are untracked in the workspace; they are excluded from the reviewed evidence/candidate and survive unchanged. The marker is assembled from fragments and is not a credential.

## 3. New tests and observed coverage

Command: `node --test --test-reporter=spec test/v7-p005-integration-queue-runtime.test.js` in `apps/local-runtime` → **3 tests, 3 pass, 0 fail** (~17.8s).

### T1 — CAS delivery, auth, verification, dirty preservation, audit, idempotence, no rollback

`SW-359 independent validation: owner-only enqueue/integrate CAS-delivers the exact verified commit from a disposable worktree, preserves dirty changes and audit, replays idempotently, and cannot roll back`

- Signed-out integration status → **401**; verified non-owner `status`/`enqueue`/`integrate`/`lease`/`reject` → **403**; target `main` unchanged.
- Reviewed workspace artifact byte mismatch → **409 `integration/artifact-mismatch`**; extra unreviewed non-secret file → **409 `integration/workspace-drift`**; both refused before any candidate ref/worktree/`main` change.
- Enqueue builds a real candidate commit parented on the exact workspace/target base, only reviewed files (`feature.mjs`, `test.mjs`), no `.env`/`memo.txt`; candidate ref exists; target `main`/`safeguard`/HEAD untouched; workspace dirty status untouched.
- **Stale digest:** persisted reviewed bundle SHA altered → integrate **409 `integration/candidate-artifact-mismatch`** before a disposable workspace exists; restored afterwards.
- **Real dirty owner changes:** tracked file + untracked note in the target worktree → integrate **409 `integration/target-repo-dirty`**; both files byte-identical, exact `git status --porcelain` unchanged, refs/HEAD unchanged, no side worktree. (Test cleanup restores its own fixture after the refusal; the adapter did not.)
- **Stale writer:** release token 1 → acquire token 2 → old writer/token → **409 `integration_queue/stale_writer`**, ref unchanged, no workspace created, no lifecycle attempt event.
- **Exact CAS delivery:** token 2 integrate → 200 `integrated`; response `outcome.baseShaBefore == baseSha`, candidate SHA, integrated SHA, `verifiedRefSha == integratedSha == outcome.integratedSha == actual refs/heads/main`; the actual `main` parent is the base; `safeguard` branch and its checked-out files stay at the base; target worktree stays clean; the disposable worktree is gone. The branch was not checked out, so delivery used the adapter's atomic `update-ref` CAS path. Bare origin and `origin/main` are still at the base (no push).
- Lifecycle becomes `delivered` with `delivery.integratedSha == delivery.verifiedRefSha == integratedSha`, the exact real check name/passed result, `prDraft.integration == 'local_branch_ref_updated'`, one `integration_delivered` event carrying the base/integrated/verified SHAs and check name, and the same correlation ID on every event. Queue state/check accumulation/binding and `candidate_integrated`/`target_base_advanced`/`candidate_enqueued`/`candidate_claimed` events are persisted in the SQLite settings row.
- **Idempotent replay:** repeated integrate → 200 `idempotent:true`, identical SHA, same target commit count, same lifecycle revision, same queue `seq`, one delivered event, one worktree entry.
- **Rollback/reverse unsupported:** delivered `requeue`/`reject` → **409 `integration/already-delivered`**; post-delivery lease acquire → same; no `/integration/rollback` route (**404**); actual `main` still the integrated SHA, safeguard unchanged, bare origin unchanged. No reverse commit or ref rewind is implemented or silently simulated.

### T2 — semantic combined-check conflict, real joint failure, non-destructive owner choices

`SW-359 independent validation: a rebased individually green candidate is blocked by accumulated real combined checks (semantic conflict), target and owner edits stay unchanged, and owner decisions are audited non-destructively`

- A and B are separate lifecycle runs/workspaces on the same base. A (adds `test-a.mjs` asserting `value() === 1`) is delivered. B (changes `value()` to 2 and adds a passing `test-b.mjs`) is enqueued after A's delivery with `needsRebase:true` and the original base.
- Integrating B really rebases in a disposable worktree, then runs **both accumulated real `node --test` checks** on the exact integrated commit. B's check passes, A's previously-green check now fails → 200 `blocked`, `outcome.kind: combined_check_failed`; diagnostic has `semantic:true`, `combined:true`, `targetBranchUnchanged:true`, `ownerEditsPreserved:true`, `reportedPass:false`, `failedChecks == [A's check]`, B's passed check, and only `owner_repair_and_requeue` / `reject_candidate` / `leave_blocked` choices (no force/override/skip/rollback).
- Target `main` remains A's commit, commit count unchanged, origin unchanged; target/safeguard clean; B workspace dirty reviewed files and HEAD preserved; B lifecycle stays `ready_for_integration` with `delivery:null`; B queue candidate is `conflict` with the diagnostic; one `candidate_conflict` queue event records the failed check and one `integration_blocked` lifecycle event is recorded. A stays delivered.
- A blocked candidate cannot silently retry (`integration/candidate-blocked`); owner `reject`→200, `requeue`→200 are recorded as `integration_rejected`/`integration_requeued` with correlation ID, and never move the ref.

### T3 — shared-resource overlap, base drift requeue and real rebase conflict

`SW-359 independent validation: an equivalent shared-resource claim blocks an incompatible consumer without moving the ref, and an outdated candidate is requeued on owner base drift then blocked with a real rebase conflict preserving owner edits`

- C is delivered with `resourceKeys:['port:47359']`; its integrated candidate keeps the resource hold by design.
- D (a different lifecycle run/workspace) claims the **equivalent structured spelling** `resources:[{kind:'port', value:47359}]`; canonical keys match. Integrating D → **409 `integration_queue/resource_conflict`** with the conflicting key/holder candidate id/status. Target `main`/safeguard/worktree/status unchanged and no disposable workspace is created.
- **Finding W359-F1 evidence:** after that 409 the queue `seq` is unchanged and D's lifecycle revision is unchanged; D stays `queued` with `conflict:null`; there is no `candidate_conflict` event and no `candidate_claimed` event for D; no `integration_blocked` lifecycle event is recorded; the writer lease is still held. There is no owner `release-resources` route (**404**), so the integrated holder's retained port cannot be released through the API (only the pure core has `releaseCandidateResources`, not exposed by the adapter/routes).
- E is an outdated candidate (base = original base) enqueued while the target is at C. An owner actor then advances `main` in a separate temp worktree by committing a same-line change. First integrate E observes the live tip, persists `integration_requeued` with `reason:base_drift`/`code:integration/base-drift`, advances the queue base to the owner commit, and returns 200 `requeued` with `attempts:0`; target and owner edit unchanged. (E was already `needsRebase` from enqueue, so the pure queue advances the base without a second `candidate_requeued` event; the lifecycle requeue event and `target_base_advanced` event are present.)
- Second integrate E claims, really cherry-picks in the disposable workspace, hits a same-line **rebase conflict**, aborts and returns 200 `blocked` with `rebase_conflict` diagnostics (`feature.mjs`, stage `rebase`, `targetBranchUnchanged:true`, `ownerEditsPreserved:true`, no integrated SHA, safe resolution choices). `main` stays the owner commit; its parent is C; commit count has only the owner commit added; target/safeguard clean; E workspace and reviewed dirty files preserved; no delivered event; one `integration_blocked` lifecycle event and one `candidate_conflict` queue event; queue base is the owner commit; D remains queued; C remains delivered. No rollback of the owner commit occurred.

## 4. Findings (severity + remedy)

### W359-F1 — Medium — shared-resource conflict is refused safely but is not durably audited/diagnosed and cannot be resolved through the API

**Status:** OPEN — observed in T3; not fixed here (validation only, no source edits).

**Evidence:** `apps/local-runtime/src/lifecycleIntegration.js:952-962` pre-claims via `claimCandidate` before calling `integrateCandidate`. `packages/shall-product/src/integrationQueue.js:1234-1240` throws `integration_queue/resource_conflict` there. The throw escapes before `saveDoc(doc)` and before `persistOutcomeEvent` (`lifecycleIntegration.js:1088-1089`), so T3 observes: HTTP 409, queue `seq`/lifecycle revision unchanged, candidate still `queued` with `conflict:null`, no `candidate_conflict`, no `candidate_claimed`, no `integration_blocked` event, and the writer lease still held. The adapter return surface (`lifecycleIntegration.js:1191-1196`, routes at `app.js:10054-10058`) has no `releaseCandidateResources`; `releaseCandidateResources` exists only in the pure module. An integrated candidate's holds persist, so another run on the same target with an overlapping resource cannot proceed through any owner route.

**Impact:** safe target/ref protection works (no wrong integration), but the owner gets no persisted conflict diagnostic, resolution choices or correlation-linked audit of the rejected attempt, and an overlapping consumer on an integrated hold can be permanently stuck unless someone edits persisted state via the pure core. This weakens the P0-05 conflict-diagnostic/choices and audit expectations.

**Remedy:** catch `integration_queue/resource_conflict` in `integrate` and persist a durable blocked outcome/conflict diagnostic + correlation-linked audit event (or let `integrateCandidate` produce its existing `shared_resource_conflict` blocked outcome instead of pre-claim throwing), expose an owner-only release-resources operation (or define/implement deliberate post-delivery release), and consider releasing/clearing the lease or keeping it clearly visible in the returned error. Add a regression test asserting the event, candidate `conflict`, resolution choices and a path out of the blocked state.

### W359-F2 — Low — `queueDigest` is always `null` in the integration status view

**Status:** OPEN — observed in T1 and by inspection.

**Evidence:** `apps/local-runtime/src/lifecycleIntegration.js:687,704` builds `queueDigest: null` unconditionally for both no-binding and bound views; `integrationQueueDigest` is not imported/called. The owner status response in T1 has the real queue (`key`, `seq`, `candidate_integrated`) but `queueDigest === null`. The pure queue exports `integrationQueueDigest(state)` for deterministic state equality/audit.

**Impact:** consumers cannot use the advertised field to verify exact persisted queue state/digest changes; audit relies on raw events/bindings.

**Remedy:** import and return `integrationQueueDigest(doc.queue)` (or the target queue digest) in `buildStatus`, with a test proving it changes across enqueue/integrate and is stable on idempotent replay.

### W359-G1 — Scope gap (Medium if an approval gate is required) — no integration-specific approval/digest is bound before delivery

**Status:** documented gap, not a failed P0-05 queue state assertion.

The earlier lifecycle owner Run authorization (`run_authorized` with `grantId`, `authorizedBy`, plan/goal digests; `lifecycleRuntime.js:777-818,1426-1433`) plus the owner-authenticated `/integration/integrate` request is the effective approval. There is **no separate owner approval artifact bound to `candidateSha`/`baseSha`/changed-files/required-checks digest and consumed once at integrate**, and the P0-03 execution-policy approval path is not invoked by this adapter. The docs already list no unified P0-03 policy/ledger for this slice. If "approve + integrate" is expected as a separate approval gate/receipt, this is missing.

**Remedy:** add or integrate an approval decision whose digest covers candidate SHA, base SHA, target branch, changed files and required check set; enforce it immediately before the git claim/ref update, consume once, and record its decision in the delivery audit. Otherwise keep the P0-05 claim explicitly scoped to owner-authenticated integration, not a general approval gate.

### Rollback/reverse — explicitly unsupported (not a hidden capability)

There is no reverse/rollback operation: delivered `requeue`/`reject`/lease acquire are refused 409 `integration/already-delivered`, `/integration/rollback` is 404, and the T1 target ref is never rewound. Forward-only recovery before delivery is owner `requeue`/`reject` (T2/T3); after delivery the local commit is an ordinary git commit in the owner's repo. The docs' rollback section is code-revert only, not runtime reverse delivery. This is honest and was not simulated.

## 5. Test runs (this worktree, base `942cf56`)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec test/v7-p005-integration-queue-runtime.test.js` (in `apps/local-runtime`) | **3 tests / 3 pass / 0 fail** (~17.8s) |
| Focused regression: new test + `test/v7-p001-integration.test.js` + `packages/shall-product/test/integrationQueue.test.js` | See `reports/evidence/v7-p005-integration-queue-runtime-2026-12-23.json` |
| Root full suite: `npm test` | **exit 0 — 26 workspace summaries, 3597 tests / 3541 pass / 0 fail / 56 skipped / 0 cancelled** (sum of workspace durations 254,789 ms). Recorded after adding these files; it rewrote only the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` snapshot, which was restored to HEAD and is not part of this change. |
| `npm run secret-scan` | See evidence JSON (run after staging the three new files; 0 findings expected) |

Counts are test-run facts, not product completion. The prior existing integration/runtime/pure tests were read and re-run as regression; the new tests do not depend on their fixtures/helpers beyond the documented imports of product modules. No test edits source.

## 6. Honest limits / what this is NOT

1. **FIXTURE_TESTED only.** Temp SQLite, temp bare/work git repos, loopback IdP, deterministic scripted local model + deterministic local acceptance review. Not the installed/packaged app, not a real provider/LLM/independent reviewer, no external git host, no PR/remote CI, no signed attestation.
2. **Local-only, no push.** Delivery means the local target branch ref equals the integrated SHA; the bare origin stays at base. No remote fetch/push/PR/rollback. `main` was deliberately not checked out in the target work repo, so the tested CAS path is `git update-ref <ref> <new> <old>`; the clean-checkout fast-forward path is only exercised by the prior w268 tests, not this round.
3. **Single process / no mid-check heartbeat.** Adapter git and check execution are synchronous; leases are not renewed while long checks run (documented prior limit). Persistence is one SQLite row, no cross-process CAS/lock beyond the single connection.
4. **Resource claims are explicit input.** No automatic mapping of changed files to migration prefixes/generated files/ports; holders persist after integration. W359-F1 records the missing durable conflict/audit/release path in the adapter.
5. **Audit is local, not signed/tamper-evident.** Lifecycle event list + pure queue events persist correlation IDs and SHAs; no content-addressed or signed audit ledger, no P0-03 decision journal, no UI.
6. **No automatic conflict repair / rollback.** Blocked candidates require explicit owner requeue/reject; the candidate's rebase conflict is not auto-resolved. Delivered reversal is unsupported.
7. **This is independent validation of a slice, not closure of P0-05/P0-01.** No production source change, merge, push or PR by this worker.

## 7. Next actions for the Lead

1. Triage **W359-F1** (persist resource-conflict diagnostic/audit and expose a release path) and **W359-F2** (populate `queueDigest`); decide whether **W359-G1** approval binding is in this slice or explicitly out of scope.
2. Keep the documented local-only/no-mid-check-heartbeat/no-rollback limits in the P0-05 status.
3. Integrator: inspect the three new files, stage/commit the scoped validation, run the root full suite/secret scan on the integration result.
