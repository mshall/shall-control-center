# V10 CI metrics - 48h baseline / after comparison (CI-METRICS)

**Status:** BUILT + FIXTURE_TESTED locally; one real read-only Shall baseline
collected with GET requests only. **After measurement: NOT MEASURED** - it
needs a comparable 48h window after the steer lands. No workflow run, PR,
merge or GitHub write was made by this workstream.

**Files:** `scripts/ci/ci-metrics.mjs`,
`apps/local-runtime/test/v10-ci-metrics.test.js`, this document. No existing
workflow, admission, PR-train, capacity or test file was changed.

## 1. Purpose and steer target

The steer's numeric target is **80-90% fewer Shall workflow runs** in an
after window compared with the 48h baseline below. That target is stated for
**run count** only; runner-minute reduction, failure delta and concurrency are
reported as measured secondary outcomes, with no invented target.

Baseline: **582 runs** in `2026-12-21T19:15:24Z .. 2026-12-23T19:15:24Z`.

| Target | After-window run count |
|---|---:|
| 80% fewer | <= 116 runs (582 x 0.20 = 116.4) |
| 90% fewer | <= 58 runs (582 x 0.10 = 58.2) |

Those rows are **targets for a future measurement**, not results. The tool's
`compare` command prints measured reductions only; it does not encode a target
verdict. Do not fill in after numbers until a complete after snapshot exists.

## 2. The tool: `scripts/ci/ci-metrics.mjs`

### 2.1 Read-only API calls

Only these two GET shapes are issued (never POST/PUT/PATCH/DELETE):

```
GET /repos/{repo}/actions/runs?created={since}..{until}&per_page=100&page=N
GET /repos/{repo}/actions/runs/{run_id}/attempts/{run_attempt}/jobs?per_page=100&page=N
```

- Pagination follows the response `total_count` until all items are obtained.
  Every requested page's `total_count` is compared with the first page's: if
  it changes mid-pagination (new boundary-second runs/jobs can be counted while
  the window ends at `now`), the repo is `complete:false` with
  `runs-truncated` / `jobs-truncated` even if enough items happened to arrive.
  A full page (page length == `per_page`) is always followed by the next page
  regardless of the first page's `total_count`; only a short/empty page (or a
  no-progress page / the page cap) ends the list. If fewer items than
  `total_count` arrive the repo is `complete:false` with the same structured
  errors - never silently truncated data.
- Requests are GET-only in the injected request function as well: a non-GET
  method raises `read-only-get-only` before any fetch.
- **Concurrency** is bounded: default 2 in-flight requests and a hard cap of
  2. `--concurrency` accepts only 1 or 2. After each GET the collector pauses
  `--delay-ms` (default 100 ms) to stay rate-limit friendly.
- A 403/429 rate-limit response with a short `Retry-After` (or
  `x-ratelimit-remaining: 0` with a near reset) is retried at most 2 times
  using an injectable sleep; waits over 60 s are not waited out. Ongoing
  limit exhaustion surfaces as `runs-http-403` / `jobs-http-429` and
  `complete:false`.
- **Auth** comes only from the local environment: `GITHUB_TOKEN`, else
  `GH_TOKEN`. The token is sent only as an `Authorization: Bearer` header,
  never in a URL, message, snapshot or stdout/stderr. Errors are reduced to
  fixed codes plus HTTP status / expected / got numbers.
- `--api-base` (or `GITHUB_API_URL`) exists for GitHub Enterprise-style APIs;
  default `https://api.github.com`.

### 2.2 CLI

```
# baseline (first run; after the steer, repeat with the same options/shape)
GITHUB_TOKEN="$(gh auth token)" node scripts/ci/ci-metrics.mjs collect \
  --repo mshall/shall-control-center --hours 48 --delay-ms 100 \
  --out /tmp/w640-ci-metrics-baseline.json

# after window: same repo/options, or the local config path you used
GITHUB_TOKEN="$(gh auth token)" node scripts/ci/ci-metrics.mjs collect \
  --repo mshall/shall-control-center --hours 48 --delay-ms 100 \
  --out /tmp/w640-ci-metrics-after.json

node scripts/ci/ci-metrics.mjs compare \
  --baseline /tmp/w640-ci-metrics-baseline.json \
  --after /tmp/w640-ci-metrics-after.json \
  --out /tmp/w640-ci-metrics-compare.json
```

`GITHUB_TOKEN="$(gh auth token)"` is a local convenience for an
already-authenticated `gh`; it puts the token in the child process environment,
not in argv or a file. Do not paste tokens into chat, docs, commits or argv.

| Option | Meaning |
|---|---|
| `--repo owner/name` | Repository to measure; repeatable or comma list. Role defaults to `primary`. |
| `--hours n` | Window ending at the collection clock (`now` truncated to seconds); default 48. |
| `--since iso --until iso` | Explicit UTC window (both required; `--hours` is then ignored). Seconds granularity. |
| `--no-jobs` | Runs-only snapshot: one runs-list pagination, no jobs requests. Job-derived values become `null`. |
| `--out path` | Also write pretty JSON; stdout always receives the compact JSON snapshot/comparison. |
| `--config path` | Local JSON config (usually unnecessary when `--repo` is used). |
| `--api-base url` | Override GitHub API base. |
| `--concurrency 1\|2` | In-flight GET cap; default 2 and max 2. |
| `--delay-ms n` | Pause after each GET; default 100. |
| `--help` | Usage text (`help` as a command also works). |

Without `--repo`, repositories come from env `SHALL_METRICS_REPOS` (comma list
or JSON array of strings / `{repo, role}`), else a local config file
(`--config`, else `SHALL_METRICS_CONFIG`, else
`<git-dir>/shall-metrics-config.json`, which is inside the git directory and
never tracked). Missing token is `missing-token`; no repos is `no-repos`.

Exit codes: **0** complete success, **1** collection incomplete / IO failure
(a snapshot is still emitted with `complete:false`), **2** usage or invalid
input, including any rejected `compare`.

### 2.3 Repository roles and optional impact repos

No repository names are hardcoded in the script. A local config or env value
may give each repo a role:

```json
{
  "repos": ["owner/primary-repo"],
  "priorityRepos": ["owner/priority-repo"],
  "comparableRepos": ["owner/comparable-repo"]
}
```

Strings default to `primary`; objects may be `{ "repo": "owner/other",
"role": "priority" }`. Roles are `primary` | `priority` | `comparable`.
`SHALL_METRICS_REPOS='[{"repo":"owner/other","role":"comparable"}]'` is the env
equivalent. A repo may appear only once with one role.

`snapshot.roles.<role>` sums `runs`/`jobs` outcome counts and
in-progress/queued counts, sums wall runner minutes, and recomputes queue
p50/p95/max from the combined sorted queue samples for every repo in that
role. Concurrency is a per-repo maximum: for a role with exactly one repo it
is passed through; with more than one repo `jobConcurrency.max` /
`runConcurrency.max` are `null` (a max of maxima is not an aggregate peak).
Per-repo maxima are always present under `repos[].metrics`.

These roles are generic and optional. **No priority/comparable repository was
configured or accessed for this workstream.** Snapshots and configs that
name such repos are LOCAL files only: the CLI output includes repo keys, so
keep `/tmp/...` files and the git-dir config out of git and out of public
reports. Public artifacts (including this doc) carry only public Shall
numbers or role-level aggregates without names.

### 2.4 Exact metric definitions

| Field | Definition |
|---|---|
| `runs.total` | Workflow runs returned by the API-side `created=since..until` filter (UTC, second granularity). |
| `runs.success` | Completed runs with conclusion `success`. |
| `runs.failures` | **Completed** runs whose conclusion is **not** `success`, `cancelled` or `skipped` - includes `failure`, `timed_out`, `startup_failure`, `neutral`, ... `byConclusion.failure` is the plain-`failure` narrower count. |
| `runs.cancelled`, `runs.skipped` | Counted separately and never included in `failures`. |
| `runs.inProgress`, `runs.queued`, `runs.unknownIncomplete` | Non-completed runs: `in_progress`; `queued`/`waiting`/`requested`/`pending`; any other non-completed state. They are not failures. |
| `runs.byConclusion` | Raw conclusion counts over all runs; `none` means conclusion is null (e.g. the one in-progress baseline run). |
| `runs.byStatus` | Raw status counts. |
| `runs.byWorkflow.<name>` | `total` plus `success`, `failures`, `cancelled`, `skipped`, `inProgress`, `queued`, `unknownIncomplete` for that workflow name (`run.name`, falling back to `run.path`). |
| `jobs.*` | The same outcome buckets over job objects, without `byWorkflow`. `jobs.failures` is completed jobs whose conclusion is not success/cancelled/skipped. |
| `wallRunnerMinutes` | **Wall-clock** sum of `completed_at - started_at` over jobs with `status == completed`, a valid non-negative span, and `conclusion != skipped`. Queued, in-progress, skipped and timestamp-less jobs are excluded. Not GitHub billing: no per-minute rounding, runner multipliers or plan discounts. |
| `jobConcurrency.max` | Maximum overlap of half-open `[started_at, completed_at)` job intervals for jobs with both timestamps. Back-to-back intervals do not overlap; zero-length and invalid spans contribute no overlap. Only 604 of the 605 baseline jobs had a completed interval (one job was in progress). |
| `jobConcurrency.intervals` | Number of job intervals considered. |
| `runConcurrency.max` | Maximum overlap of run intervals. Completed run: `[run_started_at, updated_at)` (`updated_at` is GitHub's last-update time used as observed completion). Still in flight: `[run_started_at, window until]`. Runs with no `run_started_at` or invalid end are ignored. On GitHub `run_started_at` is normally `created_at`, so this includes waiting time; see limitations. |
| `queueLatencySeconds` | Job queue latency `started_at - created_at` in seconds for jobs with both timestamps and `started_at >= created_at`; `count`, `p50`, `p95`, `max`, `samples` (sorted, ms-rounded to 3 dp) and `excluded` (jobs without a valid start, e.g. queued/never started). |
| `runQueueLatencySeconds` | `run_started_at - created_at` over runs, same percentile shape (`run_started_at` is null for never-started runs). |

Percentiles are **linear interpolation over order statistics (R-7)**:
`rank = (n - 1) * p`, interpolate between the adjacent sorted values. Empty
samples return `null` for p50/p95/max and `count: 0`. `percentile()` on
`[1,2,3,4]` gives p50 2.5 and p95 3.85 (before the field-level 3-dp rounding).

`--no-jobs` sets `jobs`, `wallRunnerMinutes`, `jobConcurrency` and
`queueLatencySeconds` to `null`; run counts, run concurrency and run-queue
latency remain available.

### 2.5 Snapshot JSON shape

```json
{
  "schema": "shall.ci-metrics.snapshot.v1",
  "kind": "ci-metrics",
  "generatedAt": "<iso>",
  "window": { "since": "<iso-second>", "until": "<iso-second>", "hours": 48 },
  "options": { "includeJobs": true, "perPage": 100, "maxConcurrency": 2, "delayMs": 100 },
  "complete": true,
  "errors": [],
  "repos": [
    {
      "repo": "owner/name", "role": "primary", "complete": true, "errors": [],
      "metrics": {
        "runs": { "total": 0, "success": 0, "failures": 0, "cancelled": 0, "skipped": 0,
                  "inProgress": 0, "queued": 0, "unknownIncomplete": 0,
                  "byConclusion": {}, "byStatus": {}, "byWorkflow": {} },
        "jobs": { "...": "same buckets without byWorkflow, or null with --no-jobs" },
        "wallRunnerMinutes": 0,
        "jobConcurrency": { "max": 0, "intervals": 0 },
        "runConcurrency": { "max": 0, "intervals": 0 },
        "queueLatencySeconds": { "count": 0, "p50": null, "p95": null, "max": null, "samples": [], "excluded": 0 },
        "runQueueLatencySeconds": { "count": 0, "p50": null, "p95": null, "max": null, "samples": [], "excluded": 0 }
      }
    }
  ],
  "roles": { "primary": { "repoCount": 1, "complete": true, "runs": {}, "jobs": {}, "wallRunnerMinutes": 0,
                          "jobConcurrency": {}, "runConcurrency": {}, "queueLatencySeconds": {}, "runQueueLatencySeconds": {} } }
}
```

The CLI adds `"source": "cli" | "env" | "config"`. Any `repos[].complete:false`
(with an `errors[]` entry) makes top-level `complete:false`; such a snapshot is
diagnostic only. `compare` rejects incomplete snapshots and incomplete entries.

### 2.6 Comparison JSON shape

`compare --baseline a.json --after b.json [--out c.json]` reads two complete
snapshots and emits `shall.ci-metrics.compare.v1`. Shape only (illustrative
values, not a measurement):

```json
{
  "schema": "shall.ci-metrics.compare.v1",
  "ok": true,
  "generatedAt": "<iso>",
  "windows": { "baseline": { "since": "…", "until": "…", "hours": 48 },
               "after": { "since": "…", "until": "…", "hours": 48 } },
  "warnings": [],
  "roles": {
    "primary": {
      "repoCount": 1,
      "metrics": {
        "runCount": { "baseline": 0, "after": 0, "delta": 0, "reductionPct": 0,
                      "unit": "runs", "available": true },
        "successCount": {}, "failureCount": {}, "cancelledCount": {}, "skippedCount": {},
        "inProgressRuns": {}, "queuedRuns": {}, "runConcurrencyMax": {},
        "runQueueLatencyP50Seconds": {}, "runQueueLatencyP95Seconds": {},
        "jobCount": {}, "jobFailureCount": {}, "jobCancelledCount": {},
        "inProgressJobs": {}, "queuedJobs": {}, "wallRunnerMinutes": {},
        "jobConcurrencyMax": {}, "queueLatencyP50Seconds": {},
        "queueLatencyP95Seconds": {}, "queueLatencyMaxSeconds": {}
      },
      "workflows": [ { "workflow": "ci", "baselineRuns": 0, "afterRuns": 0, "deltaRuns": 0,
                       "baselineFailures": 0, "afterFailures": 0, "runReductionPct": null } ]
    }
  },
  "repos": [ { "repo": "owner/name", "role": "primary", "metrics": { "…": "same metric map" } } ]
}
```

For every measured metric: `delta = after - baseline` and
`reductionPct = (baseline - after) / baseline * 100` **only when baseline > 0**
(positive means a reduction). When the baseline is 0, `reductionPct` is
`null` even if the after value is larger; when either side is `null`
(e.g. `--no-jobs`), `available:false`, `delta:null`, `reductionPct:null`.
`repos[]` gives every repo's own metric map; `roles.<role>` aggregates by role
(counts and minutes summed, queue percentiles recomputed from combined
samples). `workflows[]` shows per-workflow run counts/failures for the role.

`compare` **fails closed** with `{ok:false, error:{code}}` when a snapshot is
invalid or incomplete, the repo set or role assignments differ, one side has
jobs and the other does not (`job-collection-mismatch`), or inputs are missing.
It emits warnings (not errors) when windows differ in duration
(`window-duration-mismatch`), overlap (`windows-overlap`) or the after window
is not later (`after-window-not-later`).

## 3. Actual baseline (read-only; Shall public data)

Command actually run on 2026-12-23 (authenticated with the local `gh` token
via environment; no token printed):

```
GITHUB_TOKEN="$(gh auth token)" node scripts/ci/ci-metrics.mjs collect \
  --repo mshall/shall-control-center --hours 48 --delay-ms 100 \
  --out /tmp/w640-ci-metrics-baseline.json
```

Result: exit 0, `complete:true`, `errors:[]`, one `primary` repo, jobs
included. Saved **only** to `/tmp/w640-ci-metrics-baseline.json` (not
committed).

| Window field | Value |
|---|---|
| `window.since` (UTC) | `2026-12-21T19:15:24Z` |
| `window.until` (UTC) | `2026-12-23T19:15:24Z` |
| `window.hours` | 48 |
| `generatedAt` | `2026-12-23T19:15:24.012Z` |

### 3.1 Headline counts

| Metric | Baseline value |
|---|---:|
| Runs (`runs.total`) | **582** |
| Runs success | 196 (33.7%) |
| Runs failures (`runs.failures`) | **333** (57.2%) |
| Runs cancelled | 52 (8.9%) |
| Runs skipped | 0 |
| Runs in progress at acquisition | 1 (0.2%) |
| Runs queued at acquisition | 0 |
| Jobs (`jobs.total`) | 605 |
| Jobs success | 222 |
| Jobs failures | 328 |
| Jobs cancelled | 54 |
| Jobs skipped | 0 |
| Jobs in progress at acquisition | 1 |
| Jobs queued at acquisition | 0 |
| **`wallRunnerMinutes`** | **4,289.233** (71.49 runner-hours) |
| **`jobConcurrency.max`** | **20** (604 intervals; 1 in-progress job has no completed interval) |
| **`runConcurrency.max`** | **48** (582 run intervals) |
| `queueLatencySeconds.count` / excluded | 605 / 0 |
| `queueLatencySeconds.p50` | 7 s |
| `queueLatencySeconds.p95` | 957.6 s (15.96 min) |
| `queueLatencySeconds.max` | 4,278 s (71.3 min) |
| `runQueueLatencySeconds.count` / excluded | 582 / 0 |
| `runQueueLatencySeconds.p50` / p95 | 0 s / 0 s |
| `runQueueLatencySeconds.max` | 8,259 s (137.65 min) |

Run conclusions: `success` 196, `cancelled` 52, `failure` 333, `none` 1
(the in-progress run). Statuses: `completed` 581, `in_progress` 1. Job
conclusions: `success` 222, `cancelled` 54, `failure` 328, `none` 1.

### 3.2 Baseline runs by workflow

13 distinct workflow names were observed. To keep the table readable, the
long tail of Dependabot dynamic update workflow names is grouped.

| Workflow group | Runs | Success | Failures | Cancelled | In progress |
|---|---:|---:|---:|---:|---:|
| `ci` | 291 | 6 | 233 | 51 | 1 |
| `security` | 277 | 181 | 95 | 1 | 0 |
| Path-named `.github/workflows/*.yml` runs (5 runs across 2 names) | 5 | 0 | 5 | 0 | 0 |
| Dependabot dynamic update workflows (9 runs across 9 names) | 9 | 9 | 0 | 0 | 0 |
| **Total** | **582** | **196** | **333** | **52** | **1** |

The complete 13-name breakdown is in `repos[0].metrics.runs.byWorkflow` of the
local snapshot (not committed). The path-named workflow runs are all
`conclusion:failure`; the Dependabot runs are all `conclusion:success`.

### 3.3 Read-only verification and API cost

- The run listing was re-fetched independently (6 GET pages, created filter
  unchanged) and re-counted: 582 runs, same conclusions, and an independent
  sweep reproduced `runConcurrency.max = 48` (peak at
  `2026-12-23T14:14:41Z`). A 30-run sample of jobs endpoints averaged 1.03
  jobs/run, consistent with the 605 job total.
- The baseline used 6 runs-list pages plus at least one jobs page for each of
  the 582 runs (about 588 GETs; extra pages would apply whenever a run's
  `total_count` exceeds 100). The core REST limit is 5,000 requests/hour;
  4,304 remained when checked right after collection.
- The baseline was taken at `2026-12-23T19:15:24Z` and is valid for a future
  **comparable** 48h after window taken after the steer change is live.

## 4. How to measure the after window

1. Wait until the steer change has been live for a full 48h window. Do not
   compare against a window that overlaps the baseline or that is not 48h
   long (compare warns; claims need equal, later, non-overlapping windows).
2. Run the same `collect` command with `--hours 48` (or explicit
   `--since`/`--until`), the same repo set/roles and **the same job mode**.
   Keep the after snapshot local (e.g. `/tmp/w640-ci-metrics-after.json`).
3. Run `compare --baseline ... --after ... --out ...`. Read
   `roles.primary.metrics`:
   - `runCount.reductionPct` -> compare with the 80-90% target (baseline 582:
     after <= 116 is 80% fewer, after <= 58 is 90% fewer);
   - `wallRunnerMinutes.reductionPct` and `.delta`;
   - `failureCount.baseline`, `.after`, `.delta` and `.reductionPct`;
   - `cancelledCount`, `skippedCount`, `successCount` deltas;
   - `jobConcurrencyMax` / `runConcurrencyMax` baseline vs after;
   - `queueLatencyP50Seconds`, `queueLatencyP95Seconds`,
     `queueLatencyMaxSeconds` (plus run-queue variants);
   - `inProgressRuns` / `queuedRuns` / `inProgressJobs` / `queuedJobs`;
   - `roles.primary.workflows[]` and `repos[]` for per-workflow/per-repo detail.
4. Report only the values that the real after snapshot contains.

**After-window result: NOT MEASURED.** It will be filled from a real
`compare` output after the 48h after window; no after numbers are fabricated
here.

## 5. Limitations and interpretation

- **Jobs metadata is required for runner/queue/concurrency metrics.** The API
  has no bulk jobs endpoint here, so the collector makes one jobs GET per run
  (plus one extra page per 100 jobs). This is why a 48h baseline cost about
  588 GETs. `--no-jobs` is cheaper (6 pages for 582 runs) but loses
  wall-runner minutes, job queue latency and job concurrency.
- **Only the run's current attempt is counted.** The jobs endpoint is called
  with the run's `run_attempt`; jobs from earlier attempts of a re-run are not
  fetched. Runner minutes are therefore a lower bound versus all attempts.
- **Wall runner minutes are not GitHub billing.** The tool sums wall-clock.
  GitHub's billing rounds per-minute and applies runner multipliers/discounts;
  do not equate this number with a bill. Skipped jobs are excluded; queued and
  still-running jobs have no completed duration and are excluded.
- **Concurrency is interval-overlap**, computed from completed job timestamps
  only. Jobs still in progress (no `completed_at`) or never started are not
  in the job interval set, so job concurrency can be understated at the
  snapshot edge. `runConcurrency` uses `[run_started_at, updated_at)` for
  completed runs and truncates still-running runs at the window end
  (`updated_at` is GitHub's last-update time, used as observed completion).
  On this repository `run_started_at == created_at` for 581/582 runs, so run
  concurrency includes queued/waiting time and is **not** a pure
  runner-execution measure. Use `jobConcurrency` for actual concurrent job
  execution and `queueLatencySeconds` for queue delay. (Starting the interval
  at `created_at` instead gives 49 rather than 48 on this baseline.)
- **Run-queue latency is mostly not observable here.** `run_started_at`
  equals `created_at` for 581/582 baseline runs (p50 = p95 = 0); the 8,259 s
  max is one delayed run. GitHub's run record does not expose when a run
  actually began executing, so treat `runQueueLatencySeconds` as advisory;
  job queue latency is the useful queue signal.
- **Point-in-time status.** `inProgress`/`queued` counts are the state
  observed at acquisition for runs/jobs whose run was created in the window.
  A run created before the window that is still running is not included. The
  one in-progress baseline run and job have no final conclusion (`none`).
  Jobs are counted from the same run window; job created_at can be slightly
  outside the run window boundary.
- **Window filter is `created`**, evaluated by GitHub in UTC with whole
  seconds (`since..until`, inclusive endpoints). The tool truncates explicit
  times to whole seconds. An after window should be equal length and not
  overlap the baseline.
- **Fail-closed on partial data.** A short page, empty page while
  `total_count` is larger, a `total_count` that changes between pages,
  malformed payload, HTTP error, or exhausted rate limit produces
  `complete:false` and a structured fixed error code.
  Such snapshots may contain partial metrics for diagnosis but `compare`
  rejects them. Re-run after resolving the cause; do not hand-edit counts.
- **Workflow naming.** Counts use GitHub's `run.name`, falling back to
  `run.path`; GitHub can emit path-named runs and many one-off Dependabot
  dynamic workflow names (13 distinct names in this baseline). If comparing
  "CI runs", use the workflow table or filter by the workflow field; the
  headline `runs.total` is all workflows returned by the repo's runs
  endpoint (including security and Dependabot), as the steer's baseline does.
- **No CI effects.** The tool never triggers workflows, cancels runs, writes
  checks, opens PRs or touches repo settings. No private/priority/comparable
  repo was queried. No private identifiers are hardcoded in the script or
  tests; config and snapshots with repo keys stay local only.

## 6. Verification (local, network-free tests)

```
node --test apps/local-runtime/test/v10-ci-metrics.test.js
node --test --test-concurrency=2 \
  apps/local-runtime/test/v10-ci-governance.test.js \
  apps/local-runtime/test/v10-ci-train-admission.test.js
node scripts/secret-scan.mjs
git diff --check
```

The new suite covers: window parsing (hours / explicit / invalid), outcome
counts and the exact failure/cancelled/skipped definition, wall runner minutes,
completed-job intervals, odd/even percentiles, overlap concurrency (back-to-back
and invalid spans), queue latency with missing/invalid timestamps, runs-only
metrics, role aggregation, repo config/env roles, GET-only request behavior,
bounded rate-limit retry, pagination of runs and jobs, `--no-jobs`, empty
window zero metrics, incomplete/malformed/HTTP/truncated snapshots, token
fixtures only (no real token), compare reductions including
zero-baseline nulls and fail-closed cases, and CLI file I/O. All test network
access is injected; no real network is used by the tests.
