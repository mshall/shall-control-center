# W876 — evidence: local-AI runtime admission injected into authoritative app.js

> **Tree:** `tree-5b69afa374319480` · **Worker:** `w876-g1-app-injection` · **Branch:** `swarm/g1-local-ai-runtime-app-injection`
> **Worktree:** `.worktrees/worker-876-g1-app-injection` · **Base HEAD verified:** `8e0ebf6f6ce5c897ded6b8546a237d12c8411c29`
> **As of:** 2026-12-26 16:19 GST (12:19 UTC) · Node v24.15.0 · darwin arm64
> **Status:** BUILT + FIXTURE_TESTED (temp/in-memory SQLite + in-process Ollama-shaped fetch fixture + synthetic trusted quality/telemetry fixtures). No live model call, no network, no Kiorly. No full L4. Pins/R01 not edited.
> **Workstream report:** [`docs/implementation/workstreams/w876-g1-local-ai-app-injection.md`](../../../docs/implementation/workstreams/w876-g1-local-ai-app-injection.md)

## Raw logs

| File | Run | Result |
|---|---|---|
| `raw/w876-g1-app-injection-tests.txt` | `node --test apps/local-runtime/test/w876-g1-local-ai-app-injection.test.js` | **12 tests, 12 pass, 0 fail, exit 0** |
| `raw/w872-token-capture-regression.txt` | `node --test apps/local-runtime/test/w872-local-token-cost-runtime.test.js` (boot supplies synthetic trusted fixture; assertions unchanged) | **9 tests, 9 pass, 0 fail, exit 0** |
| `raw/w873-w870-admission-tests.txt` | W873 coordinator + W873 worker seam + W870 qualification tests | **45 tests, 45 pass, 0 fail, exit 0** |
| `raw/pure-local-model-policy-modules.txt` | `localModelConcurrencyPolicy`, `localModelPoolController`, `localModelWorkerBroker`, `localModelQualityLedger`, `localAIResourceScheduler`, `globalSwarmAdmission` | **342 tests, 342 pass, 0 fail, exit 0** |
| `raw/swarm-admission-app-worker-crash.txt` | `w794-global-swarm-admission-app`, `w794-global-swarm-admission-worker`, `w799-admission-crash-recovery` | **19 tests, 19 pass, 0 fail, exit 0** |
| `raw/prompt-model-regression.txt` | `safety`, `v5-memory-integration`, `v6-model-routing`, `v7-context-prompt`, `v64-model-release`, `v7-p001-integration`, `v7-p005-integration-queue-runtime`, `v7-p011-egress-runtime`, `v64-exec-env`, `v62-prompt-queue` | **49 tests, 49 pass, 0 fail, exit 0** |
| `raw/outcome-swarm-orchestration.txt` | `v5-outcome-economics-api`, `v5-swarm-wiring-api`, `v7-orchestration-wiring`, `w833`, `w834` (x2), `w857`, `w860`, `w863`, `w865` (x2) | **84 tests, 82 pass, 0 fail, 2 skipped (pre-existing), exit 0** |
| `raw/app-prompt-133-triage.txt` | 133 `createApp` test files that create prompts, each run individually (parallel triage) | **131 files PASS; 2 files fail only on Round-250 app.js line-budget pins** (see next row) |
| `raw/round250-appjs-line-pins-not-refreshed.txt` | `v7-p007-readiness-history` (asserts app.js < 14783) + `v7-schedule-grid-approval` (asserts exactly 14782 lines) | **expected fail: 2 pin assertions** after app.js moved 14782 → 14962 lines. NOT refreshed (pins out of scope); no local-admission assertion fails. |
| `raw/secret-scan.txt` | `node scripts/secret-scan.mjs` (after staging all new files) | **passed — 0 findings** |
| `raw/w876-vanthor-appjs-brand-followups.txt` | `node --test apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js` (follow-up w878/w881/w882: Vanthor game icons + legacy-copy scan) | **2 tests, 2 pass, 0 fail, exit 0** |
| `raw/vanthor-rebrand-suites.txt` | Vanthor packaging identity, rebrand security audit, runtime identity, UI brand, brand guard, docs identity, tests compat policy + new follow-up test | **100 tests, 100 pass, 0 fail, exit 0** |
| `raw/w876-w872-final-after-rebrand.txt` | new W876 suite + W872 re-run after the rebrand follow-up | **21 tests, 21 pass, 0 fail, exit 0** |
| `raw/diff-check.txt` | `git diff --cached --check` | **exit 0 (empty)** |
| `raw/diff-stat.txt` | `git diff --cached --stat` + name-status | committed diff inventory |

## What the evidence shows (and does not)

- **Shown:** real `createApp` → durable scheduler → `goalPromptWorker` claim gate → `runPromptRun` per-call fence → local Ollama adapter path with synthetic trusted fixtures: claim lease acquired/replayed/renewed/completed; W872 token capture rows intact; per-call fail-closed without trusted evidence (no HTTP call, no usage row, no agent turn); deferrals written to `prompt_runs.scheduled_for`; CI/Kiorly/thermal/battery policy defers; provider-classified run untouched; explicit `localAIAdmissionMode:'off'` restores the legacy path; invalid/untrusted evidence fails closed.
- **Follow-up (same branch, separate commit):** `/game/icon.svg`, `/game/icon-192.png`, `/game/icon-512.png` now serve exact approved `brand/vanthor` artwork with unchanged 200/content-type/no-cache semantics; the last stale "Control Center" comment in app.js is Vanthor; no other active legacy product-name copy remains in app.js (stable identifiers kept; v3-client untouched).
- **Not shown / not claimed:** live local model run; real persisted qualification evidence (none exists in repo); real Kiorly or CI telemetry feed (never inspected/collected); cross-process/restart state; operational default allowance (with default options unqualified runs are blocked; on this arm64 device-a host even qualified runs defer on missing Kiorly telemetry); full L4; pin/R01 refresh.

## Reproduce

```bash
cd .worktrees/worker-876-g1-app-injection
node --test apps/local-runtime/test/w876-g1-local-ai-app-injection.test.js
node --test apps/local-runtime/test/w872-local-token-cost-runtime.test.js
node --test apps/local-runtime/test/w873-local-ai-runtime-admission.test.js apps/local-runtime/test/w873-local-ai-admission-worker.test.js apps/local-runtime/test/w870-local-model-qualification.test.js
node --test apps/local-runtime/test/w794-global-swarm-admission-app.test.js apps/local-runtime/test/w794-global-swarm-admission-worker.test.js apps/local-runtime/test/w799-admission-crash-recovery.test.js
node --test apps/local-runtime/test/safety.test.js apps/local-runtime/test/v5-memory-integration.test.js apps/local-runtime/test/v6-model-routing.test.js apps/local-runtime/test/v7-context-prompt.test.js apps/local-runtime/test/v64-model-release.test.js apps/local-runtime/test/v7-p001-integration.test.js apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js apps/local-runtime/test/v7-p011-egress-runtime.test.js apps/local-runtime/test/v64-exec-env.test.js apps/local-runtime/test/v62-prompt-queue.test.js
node scripts/secret-scan.mjs
git diff --check
```
