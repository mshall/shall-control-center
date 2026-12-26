# W873 — local-AI runtime admission gate: evidence index

- **Task:** P0 Wave A G1 · tree `tree-5b69afa374319480` · worker `w873-local-admission-runtime`
- **Branch / worktree:** `swarm/local-ai-admission-runtime-gate` · `.worktrees/worker-873-local-admission-runtime`
- **Verified HEAD before slice:** `70d31fb43d8909693f831cd2e58f088146cbe538`
- **As of:** 2026-12-26 ~15:40 GST (11:40 UTC) · Node v24.15.0 · darwin arm64
- **Scope:** LOCAL-ONLY, inference-free, offline. Fake clock/telemetry/quality fixtures only; no model call, no worker spawn, no timer added by the coordinator, no network/Kiorly/provider/credential, no DB writes, no full L4, no pins/R01 edits, `app.js`/`packages/shall-inference` untouched (w872 ownership).

## Result

| Check | Result | Raw |
|---|---|---|
| W873 coordinator tests (`apps/local-runtime/test/w873-local-ai-runtime-admission.test.js`) | 27 tests · 27 pass · 0 fail · exit 0 | [`raw/w873-coordinator-tests.txt`](raw/w873-coordinator-tests.txt) |
| W873 goalPromptWorker gate tests (`apps/local-runtime/test/w873-local-ai-admission-worker.test.js`) | 9 tests · 9 pass · 0 fail · exit 0 | [`raw/w873-worker-tests.txt`](raw/w873-worker-tests.txt) |
| Existing regression: `w794-global-swarm-admission-worker`, `v7-p002-goal-worker-extraction`, `v10-r05-watchdog-recovery-low-fixes`, `v7-p002-queue-goals-extraction`, `privacy-scan` | 40 tests · 40 pass · 0 fail · exit 0 | [`raw/existing-worker-regression.txt`](raw/existing-worker-regression.txt) |
| Existing pure local-model/swarm modules: `localModelPoolController`, `localModelConcurrencyPolicy`, `localModelWorkerBroker`, `localAIResourceScheduler`, `localModelQualityLedger`, `localModelTaskRouter`, `globalSwarmAdmission` | 418 tests · 418 pass · 0 fail · exit 0 | [`raw/pure-local-model-swarm.txt`](raw/pure-local-model-swarm.txt) |
| `node scripts/secret-scan.mjs` | passed · 0 findings · exit 0 | [`raw/secret-scan.txt`](raw/secret-scan.txt) |
| `git diff --check` | clean · exit 0 | [`raw/git-diff-check.txt`](raw/git-diff-check.txt) |

Structured summary: [`test-results.json`](test-results.json). Workstream record with wiring contract, decision vocabulary, residuals: [`docs/implementation/workstreams/w873-local-ai-runtime-admission.md`](../../../docs/implementation/workstreams/w873-local-ai-runtime-admission.md).

## Not runnable in this fresh worktree (environment limitation)

App-level tests importing `app.js` fail at import with `Cannot find package '@shall/shall-marketplace'` because this fresh worktree has no `node_modules/@shall/*` workspace links (same limitation recorded by the W868 audit). Observed for `w799-admission-crash-recovery.test.js`, `v62-prompt-queue.test.js`, `v7-p002-queue-goals-characterization.test.js`, `v7-context-prompt.test.js`, `safety.test.js`; `w794-global-swarm-admission-app.test.js` is likewise app-level. This is not a product assertion failure; no app-level `createApp` integration test result is claimed here. Full L4 was not run.

## What this evidence does / does not prove

- **Proves (fixture tests):** the coordinator correctly delegates to the existing pool/concurrency/broker/quality modules and returns fail-closed allowed/queued/deferred/blocked decisions, fenced leases, expiry/stale rejection, idempotent acquire, slot caps 1..4, fairness, cancel/error release, quality boundary (no evidence / w818 0/16 / untrusted → `model_qualification_unknown`; trusted report/observations → allowed; gpt-oss not auto-enabled).
- **Proves (worker integration):** with the optional `env.localAIAdmission` gate injected in governed mode, `goalPromptWorker` acquires before swarm/Goal/innerWorker, blocks/defer before any innerWorker call, releases the claim reservation on block/defer, schedules retry via `deferRetry`, releases the lease on success/failure/cancel/throw/swarm-deferral, and piggybacks renewal on the existing swarm interval. With the gate absent/inert, existing worker tests are unchanged.
- **Does NOT prove live operational enforcement:** `app.js` does not yet construct/inject the gate (w872-owned), there is no real telemetry snapshot builder or persisted trusted quality evidence in this slice, and the per-call model seams (`app.js:4836` chat, `app.js:5069`→`codingAgent.js:526/534` coding) are not fenced yet. The worker seam is dormant until injection lands. No live model prompt was executed.
- **Process-local only:** leases/pending requests/fencing watermarks are in memory; restart/cross-process residuals are documented in §6 of the workstream doc.
