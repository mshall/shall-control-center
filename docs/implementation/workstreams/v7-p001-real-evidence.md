# V7.1 P0-01 / P0-08 — real local worker evidence for the lifecycle

**Status:** **BUILT · WIRED · FIXTURE_TESTED — PARTIAL**.
**Branch:** `swarm/v7-p001-evidence` · **Base:** `22d363c` · **Task:** `v71-p0-01` · **Timeline tree:** `tree-5b69afa374319480`
**Worktree:** `.worktrees/worker-266-lifecycle-evidence` (work only there; no merge/rebase/push).

> **Evidence label: FIXTURE_TESTED only.** The lifecycle is driven end-to-end by a
> **deterministic local fake model** (scripted JSON tool calls — not a real provider,
> not an LLM with judgement) through the real `LocalCodingAgent` tool loop, real
> temp git repository, real child test processes, temp SQLite through all 67
> migrations and the loopback test IdP owner. The reviewer is a deterministic
> local acceptance checker, not an independent LLM reviewer, and this is not the
> installed/packaged app. No claim of provider diversity, real qualification or
> delivery.

## 1. Scope files (only these changed)

| File | Change |
|---|---|
| `apps/local-runtime/src/lifecycleEvidence.js` | **NEW** — pure evidence module (no DB/app state): canonical-containment artifact hashing, secret path/content exclusion, command-receipt-to-criterion binding, evidence-bound review verdict/findings, stale-attempt binding check, bounded review workspace copy. |
| `apps/local-runtime/src/app.js` | **modified** — lifecycle-only hooks in `runPromptRun`: wraps the `LocalCodingAgent` command runner to capture real command receipts; after a coding attempt derives `outcome.lifecycleResult` from actual changed files + real command exits; lifecycle `mode:'review'` prompts run the deterministic local acceptance check in a fresh workspace copy instead of trusting chat text. Non-lifecycle prompts keep the previous behaviour (same construction, same returns). No new scheduler/queue. |
| `apps/local-runtime/src/lifecycleRuntime.js` | **modified** — rejects lifecyle evidence whose embedded run/plan/attempt/phase/task binding does not match the authenticated prompt link (`evidence_rejected` event, `lifecycle/stale-evidence`, evidence ignored → criteria stay unmet). Rest of the durable state machine unchanged. |
| `apps/local-runtime/test/v7-p001-real-evidence.test.js` | **NEW** — 5 tests: positive real LocalCodingAgent → evidence → local review → ready; seeded failing test → finding → correction → fresh attempt-2 evidence → re-review → ready; stale-attempt reviewer evidence rejected; no-test-receipt claim cannot reach ready; pure module containment/secret/binding checks. |
| `docs/implementation/workstreams/v7-p001-real-evidence.md` | **NEW** — this handoff. |

No migration, new table, new scheduler/queue, UI/client change, provider call or
spend. `packages/shall-execute/src/codingAgent.js` and the routes were **not**
changed: the existing `LocalCodingAgent` constructor already accepts a
`commandRunner`, and the existing exported `runAllowedCommand` /
`captureWorkspaceSnapshot` / `validateAllowedArgv` are reused from `app.js`.

## 2. What is emitted, and from what

`buildLifecycleResult()` returns the payload the existing lifecycle runtime
already consumes as `outcome.lifecycleResult`:

```js
{
  schema: 'shall.v7Lifecycle.evidence.v1', producer: 'local-coding-agent',
  runId, correlationId, planRevision, phase, attempt, taskId,   // authenticated-attempt binding
  evidence: {
    artifacts: [{ name: 'feature.mjs', sha256: '<actual file bytes>', bytes: 44 }],
    tests: [{ name: 'feature-tests', command: 'node --test test.mjs',
              exitCode: 0, outputSha256: '<sha256 of the captured command output>' }],
  },
  // review only — derived ONLY from evidence:
  verdict: 'pass' | 'defect', reviewedBy: '<review identity>',
  findings: [{ criterionId, taskId, severity, statement }],
}
```

### 2.1 Coding / correction attempts

- The lifecycle link is read from the prompt's `metadata_json.lifecycle`
  (`lifecycleLinkFromRun`). Non-lifecycle prompts skip every new branch.
- For a lifecycle attempt `app.js` constructs
  `new LocalCodingAgent({ modelCall, commandRunner })` where the wrapper calls
  the same allowlisted `runAllowedCommand` and records **actual** `argv` /
  `exitCode` / `outputSha256` of every `run_command` tool call and every harness
  verification run in this attempt. Receipts are in-memory per attempt and
  never reused across attempts.
- After `agent.run()` finishes, `buildLifecycleResult` hashes the **actual
  bytes** of the changed/created files reported by the attempt
  (`agentResult.changedFiles`, or a fresh `captureWorkspaceSnapshot` when the
  agent failed before returning a file list) inside the canonical authorized
  workspace root. It never reads a model claim, summary text or `declared`
  field.
- A test criterion's `name` is only emitted with the exit code of a receipt
  whose command matches the criterion's predeclared `command` (or whose command
  text equals the criterion name when no `command` was declared). No receipt →
  no test entry → `test-evidence-missing` (criteria stay unsatisfied).
- If the coding agent's own finish gate does not pass but real evidence exists
  (the seeded failing test: `LocalCodingAgent` hits its iteration limit after
  real failing verifications), the lifecycle-linked prompt outcome is
  `completed` **with** that objective evidence. The runtime records the unmet
  criterion and the review pass raises the finding. A worker with no real
  evidence keeps the original `failed` / `waiting` outcome, which the scheduler
  wrapper records as a lifecycle block — nothing is fabricated.
- `outcome.lifecycleResult` is only attached to lifecycle-linked outcomes. It is
  the existing `runPromptRun` result plus that one field; no other return value
  changed.

### 2.2 Lifecycle review prompts

`mode:'review'` lifecycle prompts no longer use conversational model text.
In `runPromptRun` (only when `metadata_json.lifecycle.phase === 'review'`):

1. `resolveExecutionDirectory` re-derives the authorized workspace.
2. `copyWorkspaceForReview` creates a **distinct reviewer execution context** — a
   fresh temp copy of the workspace excluding `.git`, dependency/build dirs,
   symlinks and secret-like paths/content (file-count/byte bounded).
3. For every criterion's predeclared `command` (allowlist-validated with
   `validateAllowedArgv`), the reviewer really executes the command in the copy
   with `runAllowedCommand`, one receipt per distinct command.
   `artifact_sha256` criteria are hashed from the actual bytes in the copy.
4. `buildLifecycleResult(..., review: true)` derives `verdict` and `findings`
   **only** from that reviewer-observed evidence; `reviewedBy` is the configured
   reviewer identity. All criteria satisfied → `pass`, otherwise `defect` with
   findings. There is no conversational fallback and no model claim is read.
5. The lifecycle runtime still independently checks the review evidence against
   every task criterion and downgrades a `pass` with missing evidence.

The review prompt's clean-context text/metadata is unchanged (still built by
the existing whitelist in `lifecycleRuntime.js`). The reviewer copy is deleted
in a `finally` block.

### 2.3 Stale-attempt guard (P0-08)

`lifecycleEvidenceBindingMismatch(link, lifecycleResult)` checks `runId`,
`correlationId`, `planRevision`, `attempt`, `phase`, `taskId` against the
authenticated prompt link. Schema-tagged evidence must declare every binding
field; legacy fixture payloads are compared on the fields they declare (so the
existing fixture tests still pass). On mismatch the runtime appends an
`evidence_rejected` event with `code:'lifecycle/stale-evidence'` and the
mismatched field, records `evidenceRejected` on the outcome/receipt, and treats
the evidence as absent — so criteria stay unsatisfied and a `pass` verdict
becomes a defect. Late prompt deliveries are still rejected wholesale by the
existing `stale-attempt` / `duplicate-delivery` checks.

## 3. Negative controls proven by tests

- **Claimed fields only / no test receipt:** a local fake model writes the
  expected artifact, never runs a test command and its summary says all
  criteria passed — the implementation records the artifact hash but
  `crit-tests` stays `test-evidence-missing`; review finds the defect and the
  run is **blocked**, never `ready_for_integration`. The claimed summary text is
  not persisted in lifecycle evidence.
- **Path escape:** `../outside.txt`, an absolute path, a `..` path through a
  subdirectory, a symlink to an outside file, `.env`, `credentials.json`, a
  secret-content `memo.txt` and a missing path in the changed-file list →
  `collectArtifactEvidence` returns only in-workspace safe regular files
  (`feature.mjs`, `sub/nested.txt`); every other entry is skipped with a reason.
  The outside bytes / secret marker never appear in evidence JSON.
- **Secrets:** secret-like path names are rejected before any read or hash;
  content that matches conservative private-key / cloud-key / password
  patterns is skipped; review workspace copy also skips both. A secret marker
  placed in an untracked `.env` and `memo.txt` before a lifecycle run does not
  appear in the run view, evidence, receipt, or prompt metadata.
- **Stale-attempt reviewer evidence:** the test wraps `recordPromptOutcome` for
  the review phase and changes the `attempt` binding to `0` while the
  authenticated review link is attempt `1`. The runtime rejects it
  (`evidence_rejected`, `lifecycle/stale-evidence`), the review result is
  `defect` with `acceptance-evidence-not-verified` findings, and the run is
  `blocked` with no `prDraft`.
- **Seeded failing test → correction:** attempt 1 produces the buggy artifact
  hash and `exitCode: 1` from a real `node --test test.mjs`; review reports an
  artifact + test finding; bounded correction attempt 2 produces fresh
  `attempt: 2` evidence with the correct hash and `exitCode: 0`; re-review
  observes its own passing evidence; status becomes `ready_for_integration`
  with draft metadata only. A late attempt-1 delivery after that is rejected
  (`lifecycle/stale-attempt`).
- **Review cannot pass without evidence:** the pure test also builds a review
  result with no command receipt → `verdict:'defect'`, `evidence.tests: []`,
  finding for `crit-tests`; a receipt with the wrong exit code is a defect too.

## 4. Tests / evidence

Run in `apps/local-runtime`:

```bash
node --test test/v7-p001-real-evidence.test.js
node --test test/v7-p001-lifecycle.test.js test/v7-context-prompt.test.js test/safety.test.js test/v6-model-routing.test.js
node --test test/v64-exec-env.test.js test/v64-exec-isolation.test.js test/v65-real-model-queue-e2e.test.js
```

Observed in this worktree (branch `swarm/v7-p001-evidence`, base `22d363c`):

- `v7-p001-real-evidence.test.js`: **5 tests, 5 pass, 0 fail** — temp SQLite
  through all 67 migrations, temp dataDir, temp git repo, loopback IdP owner,
  deterministic local fake model (labeled, no external provider).
- `v7-p001-lifecycle.test.js`: **3/3 pass** (existing fixture lifecycle slice
  still works; legacy fixture payloads without a binding are accepted).
- `v7-context-prompt.test.js` + `safety.test.js` + `v6-model-routing.test.js`:
  **14/14 pass**.
- `v64-exec-env.test.js` + `v64-exec-isolation.test.js` +
  `v65-real-model-queue-e2e.test.js`: **7 pass, 1 skipped** (opt-in real-model
  env-gated test remained skipped; no real model called).
- Root full `npm test`: **exit 0** — aggregate **2483 tests, 2439 pass, 0 fail, 44 skipped**
  (26 workspace summaries, includes the 5 new tests). The unrelated
  `reports/evidence/v64-app-bundle-updater-2026-12-22.json` snapshot the suite
  rewrote was reverted and is not part of this commit. Counts are test-run
  facts, not product completion.

The local fake model is a scripted JSON tool-call fixture:
`write_file feature.mjs`, `write_file test.mjs`, `run_command ["node","--test","test.mjs"]`,
`finish`. The child test runner is real; in this test environment
`NODE_TEST_CONTEXT` is temporarily removed so a nested `node --test` actually
runs its tests instead of inheriting the outer runner's child context.
`node test.mjs` is not on the coding-agent allowlist; the declared criterion
command is the allowlisted `node --test test.mjs`.

## 5. Honest limits / what this is NOT

1. **Still not complete P0-01.** No integration queue / one-writer branch /
   disposable merge workspace / merged-state verification / delivery. Ready
   still means `prDraft` metadata only (`integration:'not_performed'`,
   `mergeRequested:false`). No branch/commit/push/PR/merge was created.
2. **The worker/reviewer is deterministic and local, not an independent LLM.**
   The coding model in tests is a scripted local fake (no provider). The review
   verdict is a deterministic local acceptance check over actual hashes/exit
   codes, not an independent reviewer's judgement and not a second real agent.
   P0-06 tiers are not met.
3. **Evidence is trusted in-process receipts, not signed attestations.** The
   command receipts and file hashes are produced by the same local runtime
   process that ran the allowlisted command; a compromised runtime or DB could
   alter them. No external sandbox, signed receipt, nonce or cross-process
   attestation exists. The runtime still trusts a worker that returns a
   well-formed `lifecycleResult` (fixture seam); the new binding check only
   catches mismatched run/plan/attempt/phase/task values.
4. **Allowlist limits the review.** The reviewer can only execute commands the
   coding-agent allowlist accepts (`npm test/run …`, `node --test/--check`,
   pytest, go test, cargo test, read-only git). A criterion whose `command`
   is missing or not allowlisted produces no receipt → remains unsatisfied.
   Commands are matched as declared text; there is no stored shell script
   digest.
5. **Review workspace is a copy with exclusions.** `.git`, `node_modules`,
   `.next`, `dist`, `build`, `coverage`, `.worktrees`, `.cache`, symlinks and
   secret-like paths/content are not copied. A test suite that needs installed
   dependencies or git metadata will fail in the reviewer copy → defect /
   blocked, not a false pass. The copy is bounded (file count/total bytes).
6. **Secret filtering is heuristic.** It covers `.env*`, credential/secret
   names, private-key/cloud-key/password-like content patterns and protected
   dirs (`.git`, `.ssh`, `.aws`, `.gnupg`); it is not a full DLP classifier.
   Hashes only expose a value if it is guessable from a known file; no file
   content is put in evidence metadata.
7. **No provider CLI / external reviewer evidence.** Provider CLI workers
   (`provider_cli:*`) still do not emit `lifecycleResult`; only the local
   coding-agent path is wired. The existing fixture `scheduler.worker` seam
   (which returns `lifecycleResult` directly) remains for the previous tests.
8. **No P0-03 unified policy / P0-11 egress ledger / P0-09 full stop work.**
   The existing owner/tenant/workspace/account/lease guards, whitelisted review
   prompt and stop/revoke/resume behaviour are unchanged. Evidence is local
   only and no new outbound path was added. Review bypasses conversational
   model calls for lifecycle prompts; non-lifecycle prompts are untouched.
9. **Changed files come from the workspace's git status** (agent result or
   snapshot) and may include pre-existing dirty files from an earlier attempt;
   the hash is still the current actual bytes, and criteria decide. The attempt
   binding prevents accepting a payload tagged for another attempt; it cannot
   detect a deliberately forged fresh receipt.
10. **Single-process, single SQLite connection serialization only** (unchanged
    from the first slice). No cross-process concurrency claims, no new migration.

## 6. Rollback

Revert the `app.js` import additions, the lifecycle review branch, the
lifecycle command-runner wrapper / evidence collection / evidence-bearing
returns, the `lifecycleRuntime.js` binding import + `evidence_rejected` block,
and delete `apps/local-runtime/src/lifecycleEvidence.js`, the new test and this
doc. Existing `workforce_settings` lifecycle rows and `prompt_runs` are normal
data; lifecycle-linked prompts with no evidence simply remain unsatisfied as
before. No schema/table to undo.

## 7. Next slice

1. Independent reviewer agent identity/attestation (not deterministic checker
   in the same process); signed receipts that can be checked by the lifecycle
   runtime after restart.
2. Integration queue / one-writer branch ownership / disposable merge workspace
   / exact-candidate tests / merged-state verification before delivery.
3. Provider CLI evidence adapter (`provider_cli` currently has no
   `lifecycleResult`); truthful mapping for provider diffs/tests.
4. Broaden secret/content classification; unify with P0-11 egress ledger and
   P0-03 policy at final dispatch; record the evidence digest in audit/telemetry.
5. Surface lifecycle evidence/review state in owner Mission Control/UI.
