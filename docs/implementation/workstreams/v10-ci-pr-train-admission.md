# V10 CI PR-train admission (CI-TRAIN-ADMISSION)

**Status:** BUILT + FIXTURE_TESTED locally (targeted Node tests; no remote call,
no push/PR/merge made by this workstream). **Scope:** CI workflow, CI control
scripts, local coordinator policy, and tests. No product code, Help, ledger,
CP/README, R01 or release/security workflows were changed.

## 1. Problem

The previous `ci.yml` used one concurrency group (`ci-${{ github.ref }}`) for
every event and auto-cancelled it for both `pull_request` and `push`. On
`main`, that meant a newer push *replaced* a pending older run, so a main
push verification could disappear without ever running. Heavy test jobs also
had no admission limit: several PRs/main pushes could start the full Linux
suite at the same time and starve the shared capacity.

## 2. What changed

### 2.1 Top-level concurrency (`ci.yml`)

```yaml
concurrency:
  group: ci-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

* **Pull requests:** group by repository + PR number; a newer push to the same
  PR cancels the superseded PR run. This is the only automatic cancellation.
* **`push` to `main`:** `format('run-{0}', github.run_id)` is unique per run.
  No two main pushes share a group, so **every** main push run is preserved,
  including a pending/queued run while an older one is still running.
* **`workflow_dispatch`:** also unique per `run_id`, never cancelled.
* **Release workflow:** untouched; it keeps its own
  `release-${{ github.ref }}` group with `cancel-in-progress: false`.
* **No skip-ci bypass:** the trigger set is still `push: [main]`,
  `pull_request`, `workflow_dispatch`; there is no `[skip ci]` / `paths`
  filter and `FORCE_FULL` stays `'false'`.

### 2.2 Sequential job chain

```
changes ──▶ secret-scan ──▶ admission ──▶ test ──▶ release-lease
                 ▲                │
                 └── changes too ─┘   (admission reads needs.changes.outputs.code)
```

| Job | `needs` | `if` | timeout | permissions |
|---|---|---|---|---|
| `changes` | — | — | 5m | top-level `contents: read` |
| `secret-scan` | `changes` | — (always, docs-only included) | 5m | top-level `contents: read` |
| `admission` | `[changes, secret-scan]` | `needs.changes.outputs.code == 'true'` | 70m | **job-level `contents: write`** |
| `test` | `admission` | `needs.admission.outputs.admitted == 'true'` | 25m | inherits top-level `contents: read`; no token env |
| `release-lease` | `[admission, test]` | `always() && needs.admission.result == 'success' && needs.admission.outputs.admitted == 'true'` | 5m | **job-level `contents: write`** |

* The three gate jobs are sequential and only the heavy test job is
  lease-gated. Docs-only changes still run `secret-scan` but skip `admission`
  and `test` (and `release-lease`); no lease is acquired for docs-only.
* `GITHUB_TOKEN` is passed **only** to the `admission` and `release-lease`
  steps. `test` never receives it (no `env.GITHUB_TOKEN`, and checkouts use
  `persist-credentials: false`). Those are the only two jobs with
  `contents: write`; `test`/gate jobs inherit `contents: read`.
* `test` keeps the previous heavy work unchanged: Node 24, `fetch-depth: 0`,
  submodules, npm cache, Playwright cache, Chromium install on cache miss,
  Chrome detection, `CI_TEST_BUDGET_SECONDS: 900`,
  `run-budgeted-tests.mjs -- node --test --test-concurrency=2
  --test-timeout=120000 ...` for the full Linux suite. `secret-scan` is still
  the single tracked-tree credential scan.
* If `admission` fails (missing/read-only token, timeout, GitHub unavailable)
  the run is **red**: `test` is skipped (`needs.admission.outputs.admitted`
  is not `'true'` and its dependency failed) and `release-lease` is skipped
  (`needs.admission.result == 'success'` is false). There is no bypass.

## 3. Heavy-test admission lease (`scripts/ci/admission-lease.mjs`)

### 3.1 Bucket math

All numbers are fixed in `LEASE_POLICY` and mirrored by CI job timeouts so a
holder can always finish inside its bucket:

| Constant | Value | Meaning |
|---|---|---|
| bucket (window) | **45 min** | `bucket = floor(now / 45min)`; the slot ref is `refs/heads/ci-admission/heavy-<bucket>` |
| `minRemaining` | **30 min** | a run never acquires a bucket with less than 30 min left |
| heavy `test` timeout | **25 min** | enforced by `ci.yml`; lease verification asserts `minRemaining >= 25m` |
| `admission` job timeout | **70 min** | default wait is at most **55 min** (`CI_ADMISSION_MAX_WAIT_MINUTES`, capped 0–60) |
| `release-lease` timeout | **5 min** | best-effort own-holder release |

Because acquisition is refused when `bucketEnd - now < 30m`, the latest an
acquisition can happen is bucket start + 15 min. The heavy job is capped at
25 min, so it ends no later than bucket start + 40 min: **at least 5 min
before the bucket ends**. The release job (5 min cap) then runs after the
test; even if it spills past the bucket end, deleting our own ref is safe.
Its `expiresAt` metadata is the bucket end. Waiting/polling happens while the
bucket still has >= 30 min; in the last 30 min the script refuses that bucket
and sleeps to the next bucket boundary.

Bucket-slot refs are never reused after their bucket ends (bucket index is
an epoch window counter), so stale refs from crashed holders never block a
future run.

### 3.2 Ref + metadata protocol (GitHub REST only)

`POST /repos/{owner}/{repo}/git/refs` is atomic: exactly one of several
concurrent creators receives 201, all others receive 422 when the reference
already exists. The ref **is** the lock.

1. Compute the bucket from the injected clock. If `< 30m` remain, sleep to
   the next bucket boundary and retry (the current bucket is refused).
2. `GET` the slot ref.
   * exists and metadata `holder` is **ours** (same run re-acquire, e.g. a
     rerun): admitted, `reused: true`, same lease ref/commit.
   * exists and belongs to another holder or metadata is unreadable: sleep
     `pollIntervalMs` and retry. **Never force-update, never stale-break,
     never delete a foreign ref.**
   * absent: create an orphan metadata commit and race the atomic create:
     * `POST /git/blobs` — JSON metadata,
     * `POST /git/trees` — a one-file tree (`ci-admission-lease.json`),
     * `POST /git/commits` — orphan commit, parents `[]`,
     * `POST /git/refs` — `{ref: "refs/heads/ci-admission/heavy-<bucket>", sha: <commit>}`.
   * 201 → admitted. 422 → lost the create race; loop to read the winner and
     poll until it releases or the bucket rolls.
3. The metadata JSON is `{schema, holder, runId, runAttempt?, ref, sha,
   workflow, eventName?, acquiredAt, expiresAt, bucket, leaseRef}`. `holder`
   is deterministic for one run: `run-<runId>-<sha12>-<workflow salt>`.
4. Wait deadline: at 55 min the acquire fails with `admission-timeout`
   (structured error, exit 1, `admitted=false`). It never re-checks out
   without a lease.

`GITHUB_OUTPUT` (via the step `id: acquire`) gets `admitted`, `lease_ref`,
`holder`, `bucket`, `expires_at`; stdout is one JSON result. Secrets/tokens
are never logged; bearer strings and token occurrences are redacted.

### 3.3 Release (`admission-lease.mjs release`)

`release-lease` passes `LEASE_REF` and `LEASE_HOLDER` from the admission job
outputs. The CLI re-derives this run's holder and refuses (`holder-mismatch`)
if `LEASE_HOLDER` disagrees. Then:

1. `GET` the slot ref; if absent → `released: true, alreadyReleased: true`
   (idempotent). Read its commit → tree → blob metadata.
2. If metadata `holder`/`leaseRef`/`bucket`/`sha` is not ours → return
   `released: false, reason: "not-owner"` **without any DELETE**.
3. Re-read the raw ref and require it still points at our metadata commit
   (narrows the race), then `DELETE /git/refs/heads/ci-admission/heavy-<bucket>`.
4. 204 → released; 404 → already released; a 422/409 is re-read: if the ref
   vanished → already released, if it now belongs to a different holder → no
   delete; anything else fails closed with `release-failed`/`release-denied`.

The workflow's `release-lease` runs with `always()` after a *successful*
admission even when `test` failed, so a failed test still frees the slot.
If the run is cancelled or the runner dies before release, the bucket roll
recovers the slot for future buckets.

### 3.4 Failure modes (all fail closed)

| Situation | Result |
|---|---|
| missing `GITHUB_TOKEN` | `missing-token`, exit 1, `GITHUB_OUTPUT admitted=false`; no request |
| missing `GITHUB_REPOSITORY` / run identity | `missing-repository` / `missing-run-identity` |
| token is read-only / cannot write blobs, trees, commits or refs | `lease-write-denied` (401 → `token-rejected`) exit 1 |
| token cannot read the ref | `lease-read-denied` |
| wait deadline exhausted | `admission-timeout` exit 1 |
| 429/5xx/network | 3 retries, then `github-unavailable` exit 1 |
| foreign/unreadable/expired-within-bucket ref | treated as **busy**; poll or roll, never break |
| release ref not owned | `released:false, reason:not-owner`, no DELETE |

GitHub API config used by CI: `GITHUB_TOKEN`, `GITHUB_REPOSITORY`,
`GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, `GITHUB_SHA`, `GITHUB_REF`,
`GITHUB_WORKFLOW`, `GITHUB_EVENT_NAME`; optional
`CI_ADMISSION_MAX_WAIT_MINUTES`; `GITHUB_API_URL` for GHES. The script sends
`Authorization: Bearer <token>` only on its own request; it uses GitHub git
objects/refs read+write and no other API.

## 4. Capacity gate (`scripts/ci/capacity-gate.mjs`) — pure, local, no network

Input is a **local read-only snapshot** (path via `--snapshot`,
`SHALL_CAPACITY_SNAPSHOT`, or default `<git-dir>/shall-capacity-snapshot.json`):

```json
{
  "checkedAt": "2026-12-23T12:00:00.000Z",
  "repos": [
    { "repo": "owner/shared-repo", "queued": 1, "in_progress": 1 },
    { "repo": "owner/priority-repo", "priority": true, "queued": 0, "in_progress": 0 },
    { "repo": "owner/unreachable", "known": false, "queued": null, "in_progress": null }
  ]
}
```

`evaluateCapacity(snapshot, options)` is pure. `capacity-gate.mjs` CLI prints
one decision JSON: `{decision: "allow"|"defer", reason, checkedAt,
evaluatedAt, totals, thresholds, blockers, detail}`. **Exit 0 = allow; exit
2 = defer; exit 1 = usage/configuration error.**

Rules, in order:

1. missing / `null` → `snapshot-missing`; non-object / bad `checkedAt` /
   non-array `repos` / bad entry / negative or non-integer counts / duplicate
   repo / bad `priority` or `known` type → `snapshot-malformed`.
2. `unknown: true` → `snapshot-unknown`; empty `repos` → `snapshot-empty`.
3. `checkedAt` older than `maxSnapshotAgeMs` → `snapshot-stale`; more than
   5 min in the future → `snapshot-clock-skew`.
4. any **priority** repo with `known:false` → `priority-repo-unknown`; any
   other `known:false` → `repo-status-unknown`.
5. any priority repo with `queued + in_progress > 0` → `priority-repo-busy`
   (priority means *all* its queued/running work wins; the gate never looks
   at a repo name — only the snapshot's `priority: true` flag).
6. `sum(in_progress) >= maxInProgress` → `capacity-tight-running`;
   `sum(queued + in_progress) >= maxJobs` → `capacity-tight-total`
   (threshold itself defers).
7. else `allow` / `ok`.

Defaults (`CAPACITY_DEFAULTS`): `maxJobs = 8`, `maxInProgress = 4`,
`maxSnapshotAgeMs = 15 min`. Override per call/CLI with `--max-jobs`,
`--max-in-progress`, `--max-age-seconds` or `SHALL_CAPACITY_MAX_JOBS`,
`SHALL_CAPACITY_MAX_IN_PROGRESS`, `SHALL_CAPACITY_MAX_AGE_SECONDS`.

**Unknown policy:** unknown/missing/malformed/empty/stale/partial metadata
always yields `defer`; there is no optimistic default. The gate has no
network code and reads only the local snapshot. Priority repository names
are never hardcoded and no repository names are committed.

## 5. Read-only capacity collector (`scripts/ci/read-capacity-metadata.mjs`)

Separate from the gate; the gate never fetches.

**Local configuration** (never committed; default lives in the git dir,
which is untracked):

* `<git-dir>/shall-capacity-config.json` (default), or `--config`, or
  `SHALL_CAPACITY_CONFIG`:
  ```json
  {
    "repos": ["owner/shared-repo", { "repo": "owner/priority-repo", "priority": true }],
    "priorityRepos": ["owner/shared-repo"]
  }
  ```
* env alternative: `SHALL_CAPACITY_REPOS` = comma list or JSON array of
  strings/`{repo, priority}`; `SHALL_CAPACITY_PRIORITY_REPOS` = comma list or
  JSON array of repo names to mark priority.
* Missing config/repos or missing `GITHUB_TOKEN`/`GH_TOKEN` → an explicit
  **unknown snapshot** (`{unknown:true, reason:"no-capacity-config" |
  "missing-token" | ... , repos:[], checkedAt}`) and exit 0 (so the gate is
  the single decision point and returns defer/exit 2). Invalid config/env
  likewise yields an unknown snapshot with a fixed reason code.
* CLI: `node scripts/ci/read-capacity-metadata.mjs [--config <path>] [--out
  <path>] [--now <iso>] [--api-base <url>]`. Default output is
  `<git-dir>/shall-capacity-snapshot.json`; the snapshot is also printed on
  stdout.
* Network: **GET only** to
  `/repos/{owner}/{repo}/actions/runs?status=<status>&per_page=1` for
  `in_progress`, `queued`, `requested`, `waiting`, `pending`.
  `in_progress` = that count; `queued` = sum of the four queued-like
  statuses (conservative). `total_count` must be a non-negative integer.
  No POST/PATCH/PUT/DELETE, no cancel/re-run, no issues, no other repos.
* Any per-repo failure marks that entry `known:false` with only a redacted
  code (`http-403`, `http-404`, `request-failed`, ...). Response bodies,
  tokens and messages are never stored or printed.
* Pure/injectable exports: `buildCapacitySnapshot({checkedAt, entries,
  unknownReason})`, `collectCapacitySnapshot({repos, token, request, now})`
  (request is `({method:"GET", url}) -> {status, data}`),
  `resolveConfiguredRepos({env, configPath})`.

## 6. Local PR-train coordinator (`scripts/ci/pr-train.mjs`)

State is local and untracked: default `<git-dir>/shall-pr-train-state.json`,
or `--state` / `SHALL_PR_TRAIN_STATE`. Nothing in the state is ever written
to a tracked path. It is a **local discipline tool** (voluntary), not a
server-side enforcement mechanism.

### 6.1 Manifest (batch) schema

```json
{
  "id": "train-help-search-2026-12-23",
  "area": "help-search",
  "headSha": "<checked local train head sha>",
  "entries": [
    { "id": "SRC-1", "kind": "source", "area": "help-search", "topic": "help search tokenizer", "risk": "medium", "files": ["packages/help/src/a.js"] },
    { "id": "TEST-1", "kind": "test", "area": "help-search", "topic": "help search tokenizer", "risk": "medium", "files": ["apps/local-runtime/test/a.test.js"] },
    { "id": "REPORT-1", "kind": "report", "area": "help-search", "topic": "help search report refresh", "risk": "low", "files": ["docs/implementation/workstreams/help.md"] }
  ]
}
```

Rules (pure `validateManifest`):

* **5–10 entries**; fewer → `batch-too-small`, more → `batch-too-large`.
* each entry: unique non-empty `id`; `kind ∈ source|ci|test|docs|report|r01`;
  non-empty `area` and `topic`; `risk ∈ low|medium|high`; non-empty `files`
  array of unique relative paths (no absolute paths, no `..`).
* **one area per train**: more than one distinct `area` → `unrelated-areas`.
  (The area is the unit of relatedness; a train does not mix unrelated work.)
* **high-risk isolation**: if any entry is `risk: high`, every entry must be
  `risk: high` → otherwise `high-risk-mixed`. High-risk-only trains in one
  area are accepted.
* **evidence-only trains rejected**: at least one `source`, `ci`, or `test`
  entry is required → otherwise `evidence-only-train` (avoids recursive
  evidence-only CI).
* **source changes bundle a report/R01 refresh**: any `source` entry requires
  at least one `report` or `r01` entry → otherwise
  `source-missing-report-refresh`.
* `id` defaults to a hash of entry ids/kinds/areas if omitted; an explicit
  `id` must match `[A-Za-z0-9][A-Za-z0-9._-]{0,79}`.
* Optional `branch`, `title`, `body`, `mergeSha`, `headSha`.

### 6.2 Local checks schema

Passed via `--checks <file>` or inline `manifest.checks`:

```json
{
  "headSha": "<checked head sha, same as manifest.headSha when present>",
  "checkedAt": "2026-12-23T12:00:00.000Z",
  "entries": {
    "SRC-1": { "status": "passed", "sha": "<checked head sha>" },
    "TEST-1": { "status": "passed", "sha": "<checked head sha>" }
  }
}
```

`entries` may also be an array of `{id, status, sha, checkedAt}` records.
Every manifest entry must have a record with `status: "passed"`; optional
per-record `sha` must equal `checks.headSha`; `checks.headSha` must equal
`manifest.headSha` when that is set; `checkedAt` must parse and be no older
than `TRAIN_DEFAULTS.maxLocalCheckAgeMs` (**6 h**) and not in the future;
an optional per-record `checkedAt` is checked the same way. Missing records
→ `checks-missing-entry`; anything else invalid → manifest/checks errors.
All failures produce `decision: "defer"`, exit 2.

### 6.3 State, one-open-train and the rolling hour

```json
{
  "schema": "shall.pr-train.state.v1",
  "openTrain": { "id": "...", "area": "...", "entries": ["SRC-1"], "entryCount": 6,
                 "openedAt": "...", "updatedAt": "...", "prNumber": 42, "prUrl": "...",
                 "branch": "...", "checksHeadSha": "...", "manifestDigest": "..." },
  "lastOpenedAt": "2026-12-23T12:00:00.000Z",
  "lastMergedAt": null,
  "history": [{ "id": "...", "openedAt": "...", "updatedAt": "...", "mergedAt": null,
                "entryCount": 6, "prNumber": 42 }]
}
```

* **At most one open train**: a plan/publish for a different id while
  `openTrain` exists → `train-already-open`; `record-open` is refused too.
* **At most one NEW train per rolling hour**: when `openTrain` is null, a
  new train is `hourly-limit` until `now - lastOpenedAt >= 3600s`
  (exactly 3600s is allowed). `lastOpenedAt` is set by `record-open` (and by
  the gated `publish` after `gh pr create` succeeds).
* **Updating the open train inside the hour is allowed**: a plan for the
  open train id is `mode: "update"` regardless of elapsed time;
  `record-update` does not touch `lastOpenedAt`/`openedAt`.
* **Failed local validation does not consume the hour**: plan/validate and
  record-* are read-only until a state transition succeeds. Only a
  successful remote `gh pr create` followed by successful state recording
  (or an explicit successful `record-open`) sets `lastOpenedAt`. A rejected
  manifest/check/capacity never writes state.
* `record-merged` requires a green main run for the exact merge commit (see
  6.5/6.6): pass the merge SHA explicitly with `--merge-sha <sha>` (or set
  `mergeSha` in the manifest). A missing SHA → `merge-sha-required`, a
  different run `head_sha` → `main-run-sha-mismatch`; both defer (exit 2) and
  leave `openTrain` unchanged. On success it clears `openTrain`, sets
  `lastMergedAt`, and updates the history entry's `mergedAt`/`mergeSha`
  without changing `lastOpenedAt`. Repeating it for the already-merged id
  with the same merge SHA is idempotent.
* A corrupt/unreadable state file is `state-malformed` → defer; it is not
  silently reset. Missing state = initial empty state.

### 6.4 Admission decision (`evaluateTrain` / `plan`)

`plan` and `validate` are the same dry-run admission gate: manifest +
checks + state timing + **capacity-gate allow** are all required. Capacity is
a snapshot from `--capacity <path>`, `SHALL_CAPACITY_SNAPSHOT`, or default
`<git-dir>/shall-capacity-snapshot.json`; a missing/invalid snapshot is
`capacity:snapshot-missing` / `malformed` → **defer exit 2**. Busy, tight,
unknown, stale, empty, priority-busy → **defer exit 2** with the capacity
reason. Only `decision: "allow"` returns exit 0. The output JSON includes
`reasons`, `mode` (`new`/`update`), `manifest`, `checks`, `state`, and the
full `capacity` decision object.

### 6.5 CLI commands and exits

Exit codes: **0 allow**, **2 defer** (including any invalid admission),
**1 usage/IO/unexpected failure**. All commands print one JSON line.

| Command | Remote call? | Behaviour |
|---|---|---|
| `validate` / `plan` | none | full admission decision (manifest, checks, state, capacity); exit 0 only if allow |
| `record-open` | none | local state only: records an opened train after the PR exists (`--pr`); enforces one open train + rolling hour; validates manifest (and checks/capacity too if `--checks`/`--capacity` are supplied); idempotent for the same open id |
| `record-update` | none | local state only: updates the open train's entries/updatedAt/pr; requires matching open id; allowed inside the hour; never touches `lastOpenedAt`; validates manifest/checks/capacity when supplied |
| `record-merged` | none | local state only: requires `--main-run <json>` and the explicit merge SHA (`--merge-sha <sha>`, else `manifest.mergeSha`) that equals the green main push `ci` run's `head_sha`; missing → `merge-sha-required`, mismatched → `main-run-sha-mismatch`, both defer exit 2 with the open train unchanged; clears the open train on success; idempotent repeat with the same merge SHA |
| `status` | none | prints state + state path |
| `publish` | gated `gh pr create` | full plan must be `allow` and mode `new`; refuses `--branch main|master`; `--dry-run` prints the `gh` args without executing; after `gh pr create` succeeds it parses the PR number/URL and `record-open`s (state written only then). If `gh` fails/unparseable → non-zero, no state change |
| `merge` | gated `gh pr view`/`gh pr merge`/`gh run list` | full plan must be `allow`, open train + PR number required; reads PR checks and requires all green (≥1 real SUCCESS, no pending/failing), present `state: OPEN` (`pr-state-missing` / `pr-not-open` otherwise), present `headRefOid === plan.checks.headSha` (`pr-head-missing` / `pr-head-mismatch` otherwise), not conflicting; then always `gh pr merge --squash --match-head-commit <headRefOid>`; then resolves the merge commit (`gh pr view --json mergeCommit`) and polls `gh run list --branch main --event push` for the `ci` run whose `head_sha` is exactly that merge SHA (default up to 1800s) — only a green completed push run for that merge SHA records the merge; otherwise defer exit 2 and the train stays open |

`publish`/`merge` take the same `--manifest --checks --capacity --state
--now` arguments as `plan`. The remote command is never invoked before the
admission gate is `allow`; `--dry-run` never calls `gh`. `--branch` is
required (or from `manifest.branch`) for publish. `publish` never pushes:
it only calls `gh pr create --base main --head <branch> ...`; no command in
this coordinator pushes to `main`.

### 6.6 Merge verification helpers (pure)

* `evaluatePrChecks(rollup)`: `gh pr view --json statusCheckRollup` shape;
  CheckRuns need `status: COMPLETED` + conclusion `SUCCESS` (or
  `SKIPPED`/`NEUTRAL`, which never count as a success) and StatusContexts
  need `state: SUCCESS`. Green requires ≥1 real SUCCESS and no pending or
  failed checks; empty/missing/all-skipped is not green.
* `evaluateMainRun(run, {mergeSha})`: completed, conclusion success,
  `event: push`, `head_branch: main`, workflow `ci` (name or
  `.github/workflows/ci.yml`), and `head_sha === mergeSha`. `mergeSha` is
  **required**: missing/blank → `merge-sha-required`, a different `head_sha` →
  `main-run-sha-mismatch`. Anything else (pending, red, other
  branch/event/workflow/sha) fails closed. `record-merged` refuses while the
  train stays open.

### 6.7 How the lead uses the train (local, in order)

```bash
# 1) Local-only config (git dir, never committed): repos + priority flags.
#    e.g. <git-dir>/shall-capacity-config.json, or
#    SHALL_CAPACITY_REPOS='owner/a,owner/b' SHALL_CAPACITY_PRIORITY_REPOS='owner/b'

# 2) Collect a read-only snapshot (GET only; missing config/token => unknown snapshot)
node scripts/ci/read-capacity-metadata.mjs --out <git-dir>/shall-capacity-snapshot.json

# 3) Prepare manifest.json + checks.json on the train branch after local tests;
#    run the dry-run admission first. Must be exit 0 / decision "allow".
node scripts/ci/pr-train.mjs plan \
  --manifest manifest.json --checks checks.json \
  --capacity <git-dir>/shall-capacity-snapshot.json \
  --state <git-dir>/shall-pr-train-state.json --now <iso-time>

# 4) Publish only after allow (or create the PR yourself after allow, then record-open)
node scripts/ci/pr-train.mjs publish \
  --manifest manifest.json --checks checks.json --capacity <git-dir>/shall-capacity-snapshot.json \
  --state <git-dir>/shall-pr-train-state.json --branch train/<area> --title "<title>"

# 5) Update the open train within the hour: re-run plan (must allow) before pushing
#    commits to the PR branch, then record the local update:
node scripts/ci/pr-train.mjs record-update --manifest manifest.json --state <git-dir>/shall-pr-train-state.json

# 6) Merge: capacity allow + green PR checks are required, then the main `ci`
#    push run for the merge sha must be green before the train is recorded merged.
node scripts/ci/pr-train.mjs merge \
  --manifest manifest.json --checks checks.json --capacity <git-dir>/shall-capacity-snapshot.json \
  --state <git-dir>/shall-pr-train-state.json --pr <number>
# later (if merge polling timed out): save the main run JSON, resolve the merge
# commit sha and pass it EXPLICITLY (missing/mismatching sha => defer, train open)
#   SHA=$(gh pr view <number> --json mergeCommit --jq .mergeCommit.oid)
node scripts/ci/pr-train.mjs record-merged --manifest manifest.json --main-run main-run.json \
  --merge-sha <merge-commit-sha> --state <git-dir>/shall-pr-train-state.json

# 7) Inspect local state
node scripts/ci/pr-train.mjs status --state <git-dir>/shall-pr-train-state.json
```

`--now` accepts an ISO timestamp or epoch milliseconds for the pure clock.
When co-ordinating from several worktrees/machines, pass one shared
`--state`/`SHALL_PR_TRAIN_STATE` and `SHALL_CAPACITY_SNAPSHOT`; the default
per-git-dir state is not shared automatically. The coordinator never writes
to tracked files or to a remote unless the gate is `allow`.

## 7. Tests

`apps/local-runtime/test/v10-ci-train-admission.test.js` (keychain-free,
network-free; fake in-memory GitHub git-data API + virtual clock; fake `gh`
shell shim for CLI gating tests):

* workflow: PR-number cancellation only, unique `run_id` main groups, no
  `github.ref` shared group, release untouched, job chain/permissions/
  timeouts/outputs, token only in admission/release, preserved heavy-test
  and secret-scan behavior, no skip-ci filter;
* admission: bucket math/policy, metadata fields, atomic create, concurrent
  race (one winner; waiters recover after release), bucket roll for a
  stale/crashed holder with no foreign delete, insufficient-time refusal,
  timeout fail-closed, own re-acquire idempotency, wrong-holder release,
  read-only/missing token fail-closed, CLI `GITHUB_OUTPUT`;
* capacity gate: allow/defer for missing/null/malformed/empty/unknown/stale,
  priority busy/unknown, tight thresholds and boundary, CLI exit codes;
* collector: pure builder, GET-only URLs/count aggregation, missing token,
  redacted failure, config/env parsing, missing-config CLI → unknown → gate
  exit 2;
* train: batch size, mixed area, high-risk isolation, evidence-only,
  source+report/R01 bundling, checks required/current, one-open/rolling
  hour/update-allowed, capacity defer reasons, merge helpers, publish dry-run
  and fake-`gh` gating (deferred publish makes zero `gh` calls and writes no
  state), record-open/update/merged state transitions, main-run-required
  merge, state under git dir.

Run (targeted, no full suite):

```bash
node --test apps/local-runtime/test/v10-ci-train-admission.test.js apps/local-runtime/test/v10-ci-governance.test.js
git diff --check
```

The only change to `v10-ci-governance.test.js` is the two assertions whose
exact required behaviour changed: the old shared `ci-${github.ref}` /
push-cancelling concurrency regex and the old `test needs changes` regex
(now PR-number-only cancellation / unique main run groups, and sequential
`admission` → `test`). No assertion was weakened or removed.

## 8. Remaining gaps and risks

* **Token permissions for Dependabot/fork PRs.** GitHub gives these PRs a
  read-only `GITHUB_TOKEN` (or no write access under org policy). The
  admission job then fails closed (`lease-write-denied`) and the heavy tests
  do not run; the run is red, not silently green. A maintainer must re-run
  with an appropriately permitted token / trusted branch, or treat such PRs
  as outside the heavy gate for now.
* **Branch protection / rulesets.** The lease creates refs under
  `refs/heads/ci-admission/` and needs `contents: write` on the job token.
  A ruleset restricting branch creation, force-blocking this namespace, or
  capping `GITHUB_TOKEN` to read-only makes admission fail closed
  (`lease-write-denied` / `release-denied`); the namespace must stay allowed
  for the two write jobs. No ruleset or branch protection is added here.
* **Light gate jobs are outside the heavy lease.** `changes`, `secret-scan`,
  the admission job (including while it is polling/waiting), and
  `release-lease` still count as CI jobs. The lease caps **heavy test jobs at
  one at a time**; the "max two total concurrent Shall CI jobs" target is a
  lead discipline (one train at a time, no overlapping PR pushes), not a
  GitHub-enforced cap. Two different PRs can both have an admission waiter
  if the lead opens two trains; the local coordinator's one-open-train /
  rolling-hour rules are meant to prevent that.
* **Local coordinator is voluntary.** State is per git dir by default and
  can be overridden; another operator, another worktree without a shared
  `--state`, or a bypassed CLI can ignore it. Real enforcement would need
  branch protection/rulesets, required checks, or an external coordinator.
  This workstream adds no branch protection and does not modify release or
  security workflows.
* **Superseding a PR run that holds a lease.** PR auto-cancel may cancel the
  holder; its `release-lease` may not run (cancelled jobs). The bucket ref
  then blocks the rest of that bucket and the next run waits for the next
  bucket (the bucket roll), which can delay a PR rerun by up to the window.
  A crashed/cancelled holder is recovered only at the next bucket boundary;
  old bucket refs remain in the repo (they never block new buckets and are
  not auto-deleted, since deleting stale refs is exactly the unsafe
  operation this design avoids).
* **No compare-and-delete in the GitHub REST API.** Release verifies holder
  + leaseRef + bucket + sha and re-reads the ref immediately before DELETE,
  and never deletes a foreign holder; a theoretical same-holder duplicate
  release racing with a new same-bucket acquisition is not made atomic by
  the API (the workflow runs one release job per run, so it is not expected;
  any miss is recovered by the bucket roll). If absolute atomicity is ever
  needed, replace delete-release with a tombstone-commit CAS (force:false
  update) handoff.
* **Queue latency is bounded, not avoided.** `admission` waits at most 55m
  (default) then exits 1; it does not auto-defer green or skip the heavy
  test. Two waiters can wait a long time on a busy/shared capacity; that is
  by design (no bypass).
* **Local snapshot can be stale/wrong.** The gate is only as good as the
  local snapshot: stale (>15m default) is deferred; a wrong/forged snapshot
  could allow, but the collector is GET-only, priority names come only from
  the untracked local config, and the snapshot is never committed.
* **Update path is manual.** Only `publish` and `merge` are gated remote
  subcommands. Updating an open PR branch is: `plan` must allow → the lead
  pushes commits to that PR branch (never to main) → `record-update`. There
  is no remote `update` command here and no direct push to main anywhere.
* **Polling timing.** `merge` polls main-run status with `gh run list`
  (default 1800s wait, 15s poll); if it times out, the merge has happened
  but the train stays open until `record-merged --main-run ... --merge-sha
  <merge-commit-sha>` is run with the green main run JSON for that exact
  merge commit (`manifest.mergeSha` is the alternative to the flag).
  Main-run verification depends on the main push
  concurrency fix: every main push run has its own unique group and is
  preserved.
* **`gh` CLI is required for the gated remote subcommands.** Tests inject a
  fake `gh` (never a real network call); the coordinator itself does not use
  GitHub tokens outside the `gh` process it launches.

## 9. Priority-repository rules (no private metadata in tracked files)

Priority work is expressed **only** as `"priority": true` in the local,
untracked capacity config/snapshot. The gate checks `priority-repo-busy` /
`priority-repo-unknown` before shared thresholds, so any queued/running or
unknown priority work defers Shall train admission. No repository names,
tokens, run logs, or private metadata are written to tracked files or
printed; the collector only reads aggregate `total_count` from GET runs
endpoints for repos the local operator configured. No repository outside
that local config is contacted; the CI lease only touches its own repo's
git refs/objects.
