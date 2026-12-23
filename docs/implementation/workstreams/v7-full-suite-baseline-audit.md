# V7 full-suite baseline audit — SW-485/R05/Q (base c2a23416)

**Status:** COMPLETE read-only baseline · **NOT GREEN** — `npm test` exit **1**: **4563 tests / 4485 pass / 4 fail / 74 skipped / 0 cancelled / 0 todo** across **26 workspaces**. All 4 failures reproduce in isolated single-file retries with fresh TMPDIR (deterministic); **0 load flakes observed**. **No source or test file was edited.**
**Task:** SW-485/R05/Q · **Branch:** `swarm/v7-full-suite-baseline-audit` · **Base:** `c2a2341601473e36350ca41fbe6d4aceed49df57` · **Worktree:** `.worktrees/worker-485-suite-baseline` · **Parent tree:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai) · **Node:** v24.15.0 / npm 11.12.1

> **Verdict for the Lead:** the clean base is deterministically red on four known pre-existing fixture failures, all in `@shall/local-runtime`: (F1) the R01 real-evidence test fails its `main` branch guard (and a read-only probe shows the recorded source manifest is also stale at this base), and (F2–F4) three W458 project-health defect probes still assert the pre-w455 open behaviour. None is a load flake; none is a new product regression from this audit. Nothing was fixed or weakened.

## 1. Commands, environment and totals

**Environment:** macOS 27.0.1, 18 CPUs (`os.availableParallelism()` 18), 68,719,476,736 bytes RAM, Node v24.15.0, npm 11.12.1. Fresh worktree at the assigned base with a clean `git status --porcelain`. **0 ambient `SHALL_*` environment variables** were set for the audit shell (verified before the full run).

| Step | Command (cwd = assigned worktree root unless stated) | Result |
|---|---|---|
| Dependencies | `npm ci --ignore-scripts --no-audit --no-fund --prefer-offline` | exit 0; `added 65 packages in 2s`; `node_modules/` is gitignored; installed only in this worktree; `package-lock.json` unchanged and git status still clean |
| Full suite | `TMPDIR=/tmp/w485-full-5o5Ncy/tmp TMP=/tmp/w485-full-5o5Ncy/tmp TEMP=/tmp/w485-full-5o5Ncy/tmp npm test` | **exit 1**, `06:23:12Z → 06:27:22Z` (**250.0 s** wall), **26 workspaces**, `sum(ℹ duration_ms) = 247,607.9 ms` |
| Side-effect restore | `git checkout -- reports/evidence/v64-app-bundle-updater-2026-12-22.json` | tracked report restored; `git status --porcelain` empty |
| Isolated retry 1 | `cd apps/local-runtime && node --test test/v10-r01-real-source-manifest.test.js` with a fresh private TMPDIR | **exit 1**; 6 tests / 5 pass / 1 fail |
| Isolated retry 2 | `cd apps/local-runtime && node --test test/v7-p108-project-health-route-wired-validation.test.js` with a fresh private TMPDIR | **exit 1**; 16 tests / 13 pass / 3 fail |
| Secret scan | `node scripts/secret-scan.mjs` | **passed** — 1944 tracked text files, 0 findings (current tree only); see §4 |
| Status check | `git status --porcelain=v1` | clean after restore and after retries/probe; only the two NEW files added for this audit |

The full run's TMPDIR was a fresh empty directory created by `mktemp -d` before the run. Each isolated retry got its own fresh directory via `fs.mkdtempSync(os.tmpdir() + '/w485-retry-…')`; TMP and TEMP were pointed at the same directory. The full run was a single sample; each failing file was retried once in isolation.

**Aggregate totals** (sum of the 26 per-workspace `node --test` summary blocks; `0` suites, `0` cancelled, `0` todo):

| Metric | Count |
|---|---:|
| Workspaces run | 26 |
| Tests | 4563 |
| Pass | 4485 |
| Fail | 4 |
| Skipped | 74 |
| Cancelled | 0 |
| Todo | 0 |
| Sum of workspace `duration_ms` | 247,607.9 |
| Wall clock (UTC, second resolution) | 250,000 ms (250 s) |

Reconciliation: `4485 + 4 + 74 = 4563`. `@shall/shall-collab` and `@shall/shall-workforce` have no `test` script (`--if-present` skips them); all other 26 workspaces ran. Only `@shall/local-runtime` failed.

| Workspace | Tests | Pass | Fail | Skipped | Duration (ms) |
|---|---:|---:|---:|---:|---:|
| `@shall/shall-agents` | 33 | 33 | 0 | 0 | 755.1 |
| `@shall/shall-artifacts` | 1 | 1 | 0 | 0 | 246.5 |
| `@shall/shall-backlog` | 8 | 8 | 0 | 0 | 806.5 |
| `@shall/shall-backup` | 65 | 65 | 0 | 0 | 6782.4 |
| `@shall/shall-benchmarks` | 12 | 12 | 0 | 0 | 819.1 |
| `@shall/shall-classification` | 7 | 7 | 0 | 0 | 56.7 |
| `@shall/shall-cloud` | 8 | 8 | 0 | 0 | 193.8 |
| `@shall/shall-device` | 6 | 6 | 0 | 0 | 791.5 |
| `@shall/shall-execute` | 149 | 148 | 0 | 1 | 10230.1 |
| `@shall/shall-flow` | 7 | 7 | 0 | 0 | 569.7 |
| `@shall/shall-identity` | 5 | 5 | 0 | 0 | 446.2 |
| `@shall/shall-inference` | 33 | 33 | 0 | 0 | 158.8 |
| `@shall/shall-knowledge` | 18 | 18 | 0 | 0 | 1605.6 |
| `@shall/shall-model-discovery` | 7 | 7 | 0 | 0 | 196.8 |
| `@shall/shall-onboard` | 6 | 6 | 0 | 0 | 1090.3 |
| `@shall/shall-outcomes` | 4 | 4 | 0 | 0 | 393.3 |
| `@shall/shall-plugins` | 73 | 72 | 0 | 1 | 5296.5 |
| `@shall/shall-policy` | 10 | 10 | 0 | 0 | 401.8 |
| `@shall/shall-product` | 1463 | 1463 | 0 | 0 | 16799.7 |
| `@shall/shall-providers` | 42 | 42 | 0 | 0 | 661.5 |
| `@shall/shall-remote` | 31 | 31 | 0 | 0 | 324.1 |
| `@shall/shall-render` | 45 | 45 | 0 | 0 | 87.3 |
| `@shall/shall-router` | 58 | 58 | 0 | 0 | 2031.5 |
| `@shall/shall-store` | 6 | 6 | 0 | 0 | 592.1 |
| `@shall/local-runtime` | 2440 | 2364 | **4** | 72 | 194736.8 |
| `@shall/remote-relay` | 26 | 26 | 0 | 0 | 1534.2 |
| **Total (26 workspaces)** | **4563** | **4485** | **4** | **74** | **247607.9** |

## 2. Failures — all four are deterministic

| ID | Failing file (test start line) | Failing test | Full-run failure vs expectation | Isolated retry | Classification |
|---|---|---|---|---|---|
| F1 | `apps/local-runtime/test/v10-r01-real-source-manifest.test.js:390` | `committed real evidence: digest verifies, source manifest re-hashes to the current tracked tree, and the gate is honestly blocked` | branch guard at test line 467: actual `swarm/v7-full-suite-baseline-audit`, expected `main` | same assertion, exit 1, 5/6 pass | **deterministic** — stale R01 evidence fixture |
| F2 | `apps/local-runtime/test/v7-p108-project-health-route-wired-validation.test.js:998` | `W458 content safety: … FINDING F4 remains open for /workspace, D:/, ~/ and file: labels` | test line 1051: expected **200**, actual **500** `project_health_route/unsafe_response` for persisted `/workspace/...` name | same assertion, exit 1, 13/16 pass in file | **deterministic** — stale W458 pre-w455 probe |
| F3 | same file `:1063` | `W458 FINDING F3 (open) through the wired runtime: …` | test line 1075: expected `project_health_route/internal_error`, actual `project_health_route/invalid_configuration` for out-of-range finite clock | same assertion | **deterministic** — stale W458 pre-w455 probe |
| F4 | same file `:1100` | `W458 FINDING F1/F2 (open) still reproduce at the framework-free handler boundary; …` | test line 1146: expected **200**, actual **500** for tampered report that keeps a format-valid digest | same assertion | **deterministic** — stale W458 pre-w455 probe |

Per-test durations in the full run: F1 280.4 ms, F2 1167.0 ms, F3 954.1 ms, F4 2770.9 ms. Full `npm test` failed the `@shall/local-runtime` npm lifecycle and exited 1; no other workspace failed.

### F1 — R01 real-source-manifest evidence: branch guard and stale source snapshot

- The committed `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` records `manifest.repo.branch = "main"`, `manifest.repo.commit = af52946e6b00b95fef67cc6ae76b77eb07788998`, `manifest.generatedAt = 2026-12-23T08:15:00.000Z`. This audit runs on the assigned topic branch, so the test fails its guard at `v10-r01-real-source-manifest.test.js:467`: `main-generated evidence must be checked on that main branch` (actual `swarm/v7-full-suite-baseline-audit`, expected `main`). The same assertion and line fail in the isolated retry.
- **The recorded source manifest is also stale at this base.** A read-only probe calling the exported `buildSourceManifestEvidence({root, now: manifest.assembledAt, channel: manifest.repo.channel, evidenceReference: DEFAULT_EVIDENCE_PATH})` at `c2a23416` and comparing it with the committed evidence found: `manifest.source` **DIFF** — recorded **1521 files / 49,761,445 bytes** vs fresh **1634 files / 53,491,025 bytes**; **113 added, 0 removed, 20 changed**. `af52946e` is an ancestor of HEAD; **116 commits** separate the recorded snapshot from this base.
- All other compared manifest keys are equal at this base: `runtime`, `toolchain`, `dependencies`, `schemaState`, `platforms`, `hardware`, `testProfile`, `effectiveFlags`, `artifacts`, `signing`, `buildEnvironment`, `releaseGates`; `helpSource` equal; `summary.blockCodes` equal. So the branch guard is what fails first here, but the "source must match the current checkout" deepEqual would also fail on `main`.
- **Classification:** deterministic; known pre-existing red fixture; no product/source/test change made. Example added source paths include `apps/local-runtime/src/projectHealthRoute.js`, `apps/local-runtime/src/projectGraphRoute.js`, `apps/local-runtime/src/releaseRoute.js`, `apps/local-runtime/src/v7PluginActionWiring.js`; the 20 changed paths include `apps/local-runtime/src/app.js`, `packages/shall-execute/src/runWatchdog.js`, `packages/shall-product/src/offlineOutbox.js`, `README.md` and `docs/implementation/CURRENT_CHECKPOINT.md`.

### F2–F4 — W458 project-health wired-validation probes: stale "finding open" expectations

- The w455 fix is merged in the base ancestry: `61eb5410 merge(v7.1): P1-08 fix project health route F1-F4 — recompute digest, bind bundle/path projectId, clock range, path safety; 5 tests from w455`; w462's validation `c7ec1259` confirmed F1–F4 fixed.
- The W458 validation file has only its creation commit in history: `0e917353 test(v7.1-p108): SW-458 independent validation of wired project health route — 16 real createApp runtime tests (67 migrations, file+memory, loopback-IdP owner/observer/nonmember/foreign, encoded path gate, snapshot minus session heartbeat, corrupt 503, bytes unchanged); F1–F4 carried open`. Its own comments say a handler fix would fail these probes and require updating the validation record.
- The refresh lane w474 is **not merged at `c2a23416`**: `git worktree list` at audit time showed `.worktrees/worker-474-health-wire-revalidation` on branch `swarm/v71-p108-project-health-wired-fixes-validation` at `a3a8a204`; `git log --all --grep=w474` returned no commits. The next 2026-12-23 checkpoint (`docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w461-w479.md`) already records these three stale probes at the earlier `63834e99` base and assigns their refresh to w474.
- Observed old-vs-new behaviour at this base:
  - **F2:** probe sets a project name to `/workspace/w458-private/persisted-label` and expects 200 + echo (F4 open). Actual: **500** `project_health_route/unsafe_response`, body `project health response withheld: unsafe content detected`.
  - **F3:** probe sets `clock.now` to out-of-range finite `8_640_000_000_000_001` / `1e20` and expects `project_health_route/internal_error`. Actual: **`project_health_route/invalid_configuration`**.
  - **F4:** probe tampers `report.status` while keeping a format-valid digest and expects the framework-free handler to return **200** (F1 open). Actual: **500** at `assert.equal(f1.status, 200)` (test line 1146).
- **Classification:** all three deterministic (same assertion/line in isolated retry); stale validation defects, not product regressions. No edits made; refresh belongs to w474 / the Lead.

## 3. Isolated retries — deterministic vs load flake

Each failing file was run alone from `apps/local-runtime` with a new empty private TMPDIR (`node --test test/<file>`); no other test files ran alongside.

| File | Fresh TMPDIR | Exit | Tests / pass / fail / skipped | Node `duration_ms` | Runner wall | Same failure? |
|---|---|---:|---|---:|---:|---|
| `apps/local-runtime/test/v10-r01-real-source-manifest.test.js` | yes (`…/T/w485-retry-v10-r01-real-source-manifest-vkR0kW`, started 06:28:00.709Z) | 1 | 6 / 5 / 1 / 0 | 3447.3 ms | 3479.1 ms | yes — line 467, actual branch vs `main` |
| `apps/local-runtime/test/v7-p108-project-health-route-wired-validation.test.js` | yes (`…/T/w485-retry-v7-p108-project-health-route-wired-validation-T9ROOX`, started 06:28:04.231Z) | 1 | 16 / 13 / 3 / 0 | 5523.7 ms | 5564.9 ms | yes — lines 1051, 1075, 1146 |

**Assessment:** **0 load flakes observed; 4/4 failures deterministic.** All four full-run failures reproduce standalone with the same assertion text and line. Earlier workers documented transient full-run failures by other tests (e.g. `v64-owner-migration` ECONNRESET, readiness/watchdog timeouts); none occurred in this run. One clean sample does not prove those transients cannot recur — only that none occurred here. No test was retried a second time and no classification relies on a pass that did not happen.

## 4. Side effects, hygiene and secret scan

- **Tracked report side effect:** the full suite modified exactly one tracked file, `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (`1 file changed, 14 insertions(+), 14 deletions(-)`; diff SHA-256 `c575f193db4caf0946d867d25b99edb7ace878fa8fd8e8f23615e4278beed754`). It was restored with `git checkout -- reports/evidence/v64-app-bundle-updater-2026-12-22.json`; `git status --porcelain` is empty. The file is **not** in this change.
- The isolated retries and the read-only manifest probe left the working tree clean; no other tracked file was modified. `node_modules/` is gitignored and was installed only inside this worktree; `package-lock.json` is unchanged.
- **Secret scan:** `node scripts/secret-scan.mjs` → `secret scan passed: 1944 tracked text files, 0 findings (current tree only)` (exit 0), run after both new files were written. No secrets or credentials are in the new files; no scan allowlist rule was touched.

## 5. Limits and non-claims

- **Concurrent swarm load was present.** The host is shared with other workers. Post-run observation at 10:28 local (about one minute after the run): load averages **22.08 / 32.85 / 37.17** on 18 cores (1/5/15 min); `git worktree list` registered **489** worktrees, **486** of them `worker-*`. Run-time load was not sampled at start, so these are nearest-observed limits. Timings are under that load, not a quiet-host benchmark.
- **One full sample.** `npm test` was run once for totals; each failing file was run once in isolation. Deterministic here means the same failure reproduced in that isolated fresh-TMPDIR run, not proof of infinite repeatability.
- **Branch dependence:** F1's branch guard would not fail on `main`; the separate read-only probe still shows the committed source manifest is stale at this base.
- **No fixes attempted:** no product, test, fixture, lockfile, migration, UI, CI or existing evidence file was edited; nothing was skipped or weakened. `74` skipped tests are the suites' own opt-in skips, not investigated here.
- **No release/GO claims** derive from this audit; it records a red baseline and its failure attribution only.

## 6. Files (new, scoped only)

| File | Purpose |
|---|---|
| `docs/implementation/workstreams/v7-full-suite-baseline-audit.md` | this audit record |
| `reports/evidence/v7-full-suite-baseline-audit-2026-12-23.json` | machine-readable evidence: commands, timestamps, totals, all 26 workspace summaries, 4 failures with assertions/lines, isolated retry results, read-only source-manifest probe, side-effect restore, limits |

**Next action:** the integrator/Lead decides whether to refresh the R01 source-manifest evidence and merge the w474 W458 probe refresh; this audit changes neither.
