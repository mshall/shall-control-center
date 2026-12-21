# V6 durable checkpointed game builds

**Targets are deliberately limited to feasible local builds:** `web_reference`
(rebuilds the validated Lantern Meadows static web build) and `ios_simulator`
(rebuilds the SwiftUI/WKWebView arm64 simulator wrapper). **No engine build
target is enabled** because Godot/Unity/Unreal are not installed/detected.

## Persistence and recovery

Migration `0053_v6_game_build_jobs` stores game-scoped build jobs:

- target, status (`queued/running/completed/failed/cancelled/interrupted`),
  `current_step`, ordered `steps_json` with per-step status/output, result,
  attempt count and timestamps.
- `GameBuildService.createJob` creates pending checkpoints; `runJob` executes
  sequentially, advancing `current_step` only after a step finishes; a failed
  step marks the job failed and preserves earlier checkpoints.
- At app startup `recoverInterrupted()` marks any `running` job `interrupted`
  with a resume message. `markInterrupted` can be applied by an executor and
  leaves already-completed checkpoints untouched.
- `runJob` resumes queued/interrupted/failed jobs from `current_step`; completed
  steps are not repeated. Concurrency guard prevents duplicate runs in-process;
  completed jobs return unchanged.
- API: list/create jobs under a game, get job, `POST .../builds/:id/run`.
  Factory accepts a `buildRunner` injection for deterministic tests; default
  runner executes only the two repo build scripts.

## UI

Game card **Builds** modal lists target selector, checkpoint states, output,
status, attempt count and **Start build / Resume from checkpoint**. It polls the
job until terminal and refreshes the modal if still open.

## Verification

- Product tests `gameBuilds.test.js`: simulated interruption after checkpoint 1
  → job interrupted/current_step=1; resume runs only remaining steps (no repeat
  of `verify-sources`), completes 3/3; startup recovery marks running job
  interrupted; invalid targets/missing game fail closed; step failure records
  failed step/error.
- Real Playwright QA `reports/evidence/v6-build-jobs-qa-2026-12-21.json` +
  `v6-build-jobs.png`: created a game, started `web_reference` build via modal,
  job completed with `verify-sources`, `build-web`, `verify-manifest` all done
  and output `verified 5 web build files`; zero console errors.

**Limits:** only static web/iOS simulator wrapper builds exist; web build
actually rewrites dist deterministically; iOS build is simulator-only ad-hoc;
no Android/engine builds, no cancellation of an in-flight child process, no
cross-process queue/lease (recovery is startup/explicit), no artifacts upload.
