import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SNAPSHOT_SCHEMA,
  COMPARISON_SCHEMA,
  DEFAULTS,
  aggregateMetrics,
  buildJobsUrl,
  buildRunsUrl,
  collectSnapshot,
  compareSnapshots,
  computeQueueLatency,
  computeRunnerMinutes,
  createGitHubRequest,
  maxConcurrency,
  normalizeRepos,
  parseCliArgs,
  percentile,
  reposFromConfig,
  resolveConfiguredRepos,
  resolveWindow,
  runCiMetricsCli,
  summarizeJobs,
  summarizeRepoMetrics,
  summarizeRoles,
  summarizeRuns,
} from '../../../scripts/ci/ci-metrics.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FIXED_NOW_MS = Date.parse('2026-12-23T19:09:57.789Z');
const FIXED_NOW_ISO = new Date(FIXED_NOW_MS).toISOString();
const DAY1 = Date.parse('2026-12-01T00:00:00Z');
const DAY5 = Date.parse('2026-12-05T00:00:00Z');

const isoAt = (baseMs, seconds) => new Date(baseMs + seconds * 1000).toISOString();

function runFixture({
  id,
  name = 'ci',
  status = 'completed',
  conclusion = 'success',
  created = '2026-12-01T00:00:00Z',
  runStarted = '2026-12-01T00:01:00Z',
  updated = '2026-12-01T00:05:00Z',
  attempt = 1,
} = {}) {
  return {
    id,
    name,
    path: `.github/workflows/${name}.yml`,
    status,
    conclusion,
    created_at: created,
    run_started_at: runStarted,
    updated_at: updated,
    run_attempt: attempt,
  };
}

function jobFixture({
  id,
  name = 'test',
  status = 'completed',
  conclusion = 'success',
  created = '2026-12-01T00:00:00Z',
  started = '2026-12-01T00:01:00Z',
  completed = '2026-12-01T00:02:00Z',
} = {}) {
  return {
    id,
    name,
    status,
    conclusion,
    created_at: created,
    started_at: started,
    completed_at: completed,
  };
}

// Jobs with known durations / queue waits / overlaps:
//   j1 2m   queue 60s    j2 4m queue 120s   j3 skipped 0m queue 180s
//   j4 cancelled 1m queue 240s   j5 in-progress (no completion)
//   j6 queued (no start)   j7 completed but started_at null
//   j8 2m queue 420s
const OVERLAP_JOBS = [
  jobFixture({ id: 'j1', created: isoAt(DAY1, 0), started: isoAt(DAY1, 60), completed: isoAt(DAY1, 180) }),
  jobFixture({ id: 'j2', status: 'completed', conclusion: 'failure', created: isoAt(DAY1, 0), started: isoAt(DAY1, 120), completed: isoAt(DAY1, 360) }),
  jobFixture({ id: 'j3', status: 'completed', conclusion: 'skipped', created: isoAt(DAY1, 0), started: isoAt(DAY1, 180), completed: isoAt(DAY1, 180) }),
  jobFixture({ id: 'j4', status: 'completed', conclusion: 'cancelled', created: isoAt(DAY1, 0), started: isoAt(DAY1, 240), completed: isoAt(DAY1, 300) }),
  { id: 'j5', name: 'in-flight', status: 'in_progress', conclusion: null, created_at: isoAt(DAY1, 0), started_at: isoAt(DAY1, 300), completed_at: null },
  { id: 'j6', name: 'waiting', status: 'queued', conclusion: null, created_at: isoAt(DAY1, 0), started_at: null, completed_at: null },
  jobFixture({ id: 'j7', created: isoAt(DAY1, 0), started: null, completed: isoAt(DAY1, 600) }),
  jobFixture({ id: 'j8', created: isoAt(DAY1, 0), started: isoAt(DAY1, 420), completed: isoAt(DAY1, 540) }),
];

function overlapRuns() {
  return [
    runFixture({ id: 'rA', name: 'ci', created: isoAt(DAY1, -60), runStarted: isoAt(DAY1, 0), updated: isoAt(DAY1, 600) }),
    runFixture({ id: 'rB', name: 'ci', conclusion: 'failure', created: isoAt(DAY1, 240), runStarted: isoAt(DAY1, 300), updated: isoAt(DAY1, 900) }),
    runFixture({ id: 'rC', name: 'security', status: 'in_progress', conclusion: null, created: isoAt(DAY1, 900), runStarted: isoAt(DAY1, 1000), updated: isoAt(DAY1, 1010) }),
    runFixture({ id: 'rD', name: 'ci', status: 'queued', conclusion: null, created: isoAt(DAY1, 1000), runStarted: null, updated: isoAt(DAY1, 1000) }),
  ];
}

function buildSnapshot({
  repo = 'owner/example',
  role = 'primary',
  runs = [],
  jobs = [],
  since,
  until,
  includeJobs = true,
  complete = true,
  errors = [],
} = {}) {
  const window = {
    since,
    until,
    hours: (Date.parse(until) - Date.parse(since)) / 3600000,
  };
  const metrics = summarizeRepoMetrics({ runs, jobs, includeJobs, until: Date.parse(until) });
  const entry = { repo, role, complete, errors, metrics };
  return {
    schema: SNAPSHOT_SCHEMA,
    kind: 'ci-metrics',
    generatedAt: until,
    window,
    options: { includeJobs, perPage: 100, maxConcurrency: 2, delayMs: 0 },
    complete,
    errors,
    repos: [entry],
    roles: summarizeRoles([entry]),
  };
}

/** Baseline (4 runs, 2 jobs, 20 runner-min, runConc 3, jobConc 2) and after (1 run, 1 job, 10 min). */
function comparisonFixtures() {
  const baseRuns = [
    runFixture({ id: 1, created: isoAt(DAY1, 0), runStarted: isoAt(DAY1, 0), updated: isoAt(DAY1, 600) }),
    runFixture({ id: 2, conclusion: 'failure', created: isoAt(DAY1, 0), runStarted: isoAt(DAY1, 300), updated: isoAt(DAY1, 900) }),
    runFixture({ id: 3, conclusion: 'cancelled', created: isoAt(DAY1, 0), runStarted: isoAt(DAY1, 480), updated: isoAt(DAY1, 1200) }),
    runFixture({ id: 4, created: isoAt(DAY1, 600), runStarted: isoAt(DAY1, 600), updated: isoAt(DAY1, 1800) }),
  ];
  const baseJobs = [
    jobFixture({ id: 11, created: isoAt(DAY1, 0), started: isoAt(DAY1, 60), completed: isoAt(DAY1, 660) }),
    jobFixture({ id: 12, created: isoAt(DAY1, 0), started: isoAt(DAY1, 120), completed: isoAt(DAY1, 720) }),
  ];
  const afterRuns = [
    runFixture({ id: 21, created: isoAt(DAY5, 0), runStarted: isoAt(DAY5, 0), updated: isoAt(DAY5, 600) }),
  ];
  const afterJobs = [
    jobFixture({ id: 31, created: isoAt(DAY5, 0), started: isoAt(DAY5, 60), completed: isoAt(DAY5, 660) }),
  ];
  const baseline = buildSnapshot({
    runs: baseRuns,
    jobs: baseJobs,
    since: '2026-12-01T00:00:00Z',
    until: '2026-12-03T00:00:00Z',
  });
  const after = buildSnapshot({
    runs: afterRuns,
    jobs: afterJobs,
    since: '2026-12-05T00:00:00Z',
    until: '2026-12-07T00:00:00Z',
  });
  return { baseline, after };
}

function fakeGitHub({ runs, jobsByRun }) {
  const calls = [];
  async function request({ method = 'GET', url } = {}) {
    if (method !== 'GET') throw new Error('unexpected non-GET request');
    calls.push(url);
    const parsed = new URL(url);
    const page = Number(parsed.searchParams.get('page') || '1');
    const perPage = Number(parsed.searchParams.get('per_page') || '100');
    const jobsMatch = parsed.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/);
    if (jobsMatch) {
      const jobs = jobsByRun.get(Number(jobsMatch[2])) || [];
      return {
        status: 200,
        data: { total_count: jobs.length, jobs: jobs.slice((page - 1) * perPage, page * perPage) },
      };
    }
    if (/\/repos\/[^/]+\/[^/]+\/actions\/runs$/.test(parsed.pathname)) {
      return {
        status: 200,
        data: { total_count: runs.length, workflow_runs: runs.slice((page - 1) * perPage, page * perPage) },
      };
    }
    return { status: 404, data: { message: 'not found' } };
  }
  return { request, calls };
}

function paginatedFixture() {
  const startMs = Date.parse('2026-12-23T10:00:00Z');
  const created = new Date(startMs).toISOString();
  const started = new Date(startMs + 10_000).toISOString();
  const completed = new Date(startMs + 70_000).toISOString();
  const runs = Array.from({ length: 101 }, (_, index) => ({
    id: index + 1,
    name: 'ci',
    status: 'completed',
    conclusion: 'success',
    created_at: created,
    run_started_at: created,
    updated_at: new Date(startMs + 60_000).toISOString(),
    run_attempt: 1,
  }));
  const jobsByRun = new Map();
  let nextJobId = 1;
  for (const run of runs) {
    const count = run.id === 1 ? 105 : 1;
    const jobs = [];
    for (let i = 0; i < count; i += 1) {
      jobs.push({
        id: nextJobId,
        name: 'test',
        status: 'completed',
        conclusion: 'success',
        created_at: created,
        started_at: started,
        completed_at: completed,
      });
      nextJobId += 1;
    }
    jobsByRun.set(run.id, jobs);
  }
  return { runs, jobsByRun };
}

async function captureCli(argv, deps = {}) {
  let stdout = '';
  let stderr = '';
  const code = await runCiMetricsCli(argv, {
    ...deps,
    stdout: (chunk) => { stdout += chunk; },
    stderr: (chunk) => { stderr += chunk; },
  });
  return { code, stdout, stderr };
}

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'v10-ci-metrics-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('window resolver: --hours 48 ends now; explicit since/until; invalid inputs are structured', () => {
  const window = resolveWindow({ hours: 48, now: FIXED_NOW_MS });
  assert.equal(window.until, '2026-12-23T19:09:57Z');
  assert.equal(window.since, '2026-12-21T19:09:57Z');
  assert.equal(window.hours, 48);
  assert.equal(new Date(window.until).getTime() - new Date(window.since).getTime(), 48 * 3600 * 1000);

  const explicit = resolveWindow({ since: '2026-12-01T00:00:00Z', until: '2026-12-03T00:00:00Z' });
  assert.equal(explicit.hours, 48);
  assert.equal(explicit.since, '2026-12-01T00:00:00Z');
  assert.equal(explicit.until, '2026-12-03T00:00:00Z');

  assert.equal(resolveWindow({ since: '2026-12-01T00:00:00Z' }).error, 'window-requires-since-and-until');
  assert.equal(resolveWindow({ until: '2026-12-03T00:00:00Z' }).error, 'window-requires-since-and-until');
  assert.equal(resolveWindow({ since: 'not-a-date', until: '2026-12-03T00:00:00Z' }).error, 'invalid-window-time');
  assert.equal(resolveWindow({ since: '2026-12-03T00:00:00Z', until: '2026-12-01T00:00:00Z' }).error, 'window-reversed');
  assert.equal(resolveWindow({ hours: -1 }).error, 'invalid-hours');
  assert.equal(resolveWindow({ hours: 'nope' }).error, 'invalid-hours');
  assert.equal(resolveWindow({ since: '2026-12-01T00:00:00Z', until: '2026-12-01T00:00:00Z' }).hours, 0);
});

test('percentile: linear interpolation over order statistics, odd and even sample counts', () => {
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([7], 0.5), 7);
  assert.equal(percentile([3, 1, 2], 0.5), 2);
  assert.equal(percentile([4, 1, 3, 2], 0.5), 2.5);
  assert.equal(Math.round(percentile([1, 2, 3, 4], 0.95) * 1000) / 1000, 3.85);
  assert.equal(Math.round(percentile([1, 2, 3, 4, 5], 0.95) * 1000) / 1000, 4.8);
  assert.equal(percentile([5, 10], 0), 5);
  assert.equal(percentile([5, 10], 1), 10);
  assert.throws(() => percentile([1], 1.5), RangeError);
});

test('concurrency: maximum overlap with half-open intervals; back-to-back and invalid spans excluded', () => {
  assert.equal(maxConcurrency([]), 0);
  assert.equal(maxConcurrency([{ start: 0, end: 10 }, { start: 10, end: 20 }]), 1);
  assert.equal(maxConcurrency([{ start: 0, end: 10 }, { start: 5, end: 15 }, { start: 9, end: 12 }]), 3);
  assert.equal(maxConcurrency([{ start: 0, end: 10 }, { start: 5, end: 15 }, { start: 15, end: 20 }]), 2);
  assert.equal(maxConcurrency([{ start: 10, end: 10 }, { start: 0, end: 10 }]), 1);
  assert.equal(maxConcurrency([{ start: 5, end: 4 }, { start: null, end: 2 }, { start: 0, end: 1 }]), 1);
  assert.equal(maxConcurrency([
    { start: '2026-12-20T00:00:00Z', end: '2026-12-20T00:01:00Z' },
    { start: '2026-12-20T00:00:30Z', end: '2026-12-20T00:02:00Z' },
  ]), 2);
});

test('run outcome counts: failures are completed non-success/non-cancelled/non-skipped; cancelled is separate', () => {
  const runs = [
    runFixture({ id: 1, name: 'ci', conclusion: 'success' }),
    runFixture({ id: 2, name: 'ci', conclusion: 'failure' }),
    runFixture({ id: 3, name: 'ci', conclusion: 'timed_out' }),
    runFixture({ id: 4, name: 'ci', conclusion: 'cancelled' }),
    runFixture({ id: 5, name: 'ci', conclusion: 'skipped' }),
    runFixture({ id: 6, name: 'ci', status: 'in_progress', conclusion: null }),
    runFixture({ id: 7, name: 'ci', status: 'queued', conclusion: null }),
    runFixture({ id: 8, name: 'security', conclusion: 'startup_failure' }),
    runFixture({ id: 9, name: 'security', conclusion: 'neutral' }),
    runFixture({ id: 10, name: 'release', conclusion: 'success' }),
  ];
  const summary = summarizeRuns(runs);
  assert.equal(summary.total, 10);
  assert.equal(summary.success, 2);
  assert.equal(summary.failures, 4);
  assert.equal(summary.cancelled, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.inProgress, 1);
  assert.equal(summary.queued, 1);
  assert.equal(summary.unknownIncomplete, 0);
  assert.equal(
    summary.success + summary.failures + summary.cancelled + summary.skipped
      + summary.inProgress + summary.queued + summary.unknownIncomplete,
    summary.total,
  );
  assert.deepEqual(summary.byConclusion, { success: 2, failure: 1, timed_out: 1, cancelled: 1, skipped: 1, none: 2, startup_failure: 1, neutral: 1 });
  assert.equal(summary.byStatus.completed, 8);
  assert.equal(summary.byStatus.in_progress, 1);
  assert.equal(summary.byStatus.queued, 1);
  assert.deepEqual(summary.byWorkflow.ci, {
    total: 7, success: 1, failures: 2, cancelled: 1, skipped: 1,
    inProgress: 1, queued: 1, unknownIncomplete: 0,
  });
  assert.deepEqual(summary.byWorkflow.security, {
    total: 2, success: 0, failures: 2, cancelled: 0, skipped: 0,
    inProgress: 0, queued: 0, unknownIncomplete: 0,
  });
  assert.equal(summary.byWorkflow.release.total, 1);

  const empty = summarizeRuns([]);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.byConclusion, {});
  assert.deepEqual(empty.byWorkflow, {});
  assert.equal(empty.failures, 0);
});

test('job outcome summary classifies success, failures, cancelled, skipped, in-progress and queued', () => {
  const summary = summarizeJobs(OVERLAP_JOBS);
  assert.equal(summary.total, 8);
  assert.equal(summary.success, 3);
  assert.equal(summary.failures, 1);
  assert.equal(summary.cancelled, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.inProgress, 1);
  assert.equal(summary.queued, 1);
  assert.equal(summary.unknownIncomplete, 0);
  assert.equal(summary.byStatus.completed, 6);
  assert.equal(summary.byConclusion.failure, 1);
  assert.equal(summary.byConclusion.none, 2);
});

test('wall runner minutes: completed non-skipped job durations; queued/in-progress/timestamp-less excluded', () => {
  assert.equal(computeRunnerMinutes(OVERLAP_JOBS), 9);
  assert.equal(computeRunnerMinutes([]), 0);
  assert.equal(computeRunnerMinutes([
    jobFixture({ id: 'x', status: 'completed', conclusion: 'skipped', started: isoAt(DAY1, 0), completed: isoAt(DAY1, 600) }),
  ]), 0);
  assert.equal(computeRunnerMinutes([
    jobFixture({ id: 'y', status: 'completed', conclusion: 'success', started: isoAt(DAY1, 10), completed: isoAt(DAY1, 5) }),
  ]), 0);
});

test('job concurrency uses completed_at durations only; queue latency uses valid started_at - created_at samples', () => {
  const repo = summarizeRepoMetrics({ runs: [], jobs: OVERLAP_JOBS, includeJobs: true, until: isoAt(DAY1, 1200) });
  assert.equal(repo.jobConcurrency.max, 2);
  assert.equal(repo.jobConcurrency.intervals, 5);

  const queue = repo.queueLatencySeconds;
  assert.equal(queue.count, 6);
  assert.equal(queue.excluded, 2);
  assert.deepEqual(queue.samples, [60, 120, 180, 240, 300, 420]);
  assert.equal(queue.p50, 210);
  assert.equal(queue.p95, 390);
  assert.equal(queue.max, 420);

  const missing = computeQueueLatency([
    { created_at: isoAt(DAY1, 10), started_at: null },
    { created_at: null, started_at: isoAt(DAY1, 20) },
    { created_at: isoAt(DAY1, 30), started_at: isoAt(DAY1, 20) },
    { created_at: isoAt(DAY1, 0), started_at: isoAt(DAY1, 5) },
  ]);
  assert.deepEqual(missing.samples, [5]);
  assert.equal(missing.count, 1);
  assert.equal(missing.excluded, 3);
  assert.equal(missing.p50, 5);
  assert.equal(missing.p95, 5);
});

test('run intervals/queue: completed uses updated_at, in-flight uses window end, unstarted runs ignored', () => {
  const runs = overlapRuns();
  const metrics = summarizeRepoMetrics({ runs, jobs: [], includeJobs: false, until: isoAt(DAY1, 1200) });
  assert.equal(metrics.runConcurrency.max, 2);
  assert.equal(metrics.runConcurrency.intervals, 3);
  assert.equal(metrics.runQueueLatencySeconds.count, 3);
  assert.equal(metrics.runQueueLatencySeconds.excluded, 1);
  assert.deepEqual(metrics.runQueueLatencySeconds.samples, [60, 60, 100]);
  assert.equal(metrics.runQueueLatencySeconds.p50, 60);
  assert.equal(metrics.runQueueLatencySeconds.p95, 96);
  assert.equal(metrics.runs.total, 4);
  assert.equal(metrics.runs.inProgress, 1);
  assert.equal(metrics.runs.queued, 1);
});

test('summarizeRepoMetrics: full metric shape, and --no-jobs nulls job-derived values only', () => {
  const until = isoAt(DAY1, 1200);
  const full = summarizeRepoMetrics({ runs: overlapRuns(), jobs: OVERLAP_JOBS, includeJobs: true, until });
  assert.equal(full.runs.total, 4);
  assert.equal(full.runs.failures, 1);
  assert.equal(full.runs.cancelled, 0);
  assert.equal(full.jobs.total, 8);
  assert.equal(full.wallRunnerMinutes, 9);
  assert.equal(full.jobConcurrency.max, 2);
  assert.equal(full.runConcurrency.max, 2);
  assert.equal(full.queueLatencySeconds.p50, 210);
  assert.equal(full.queueLatencySeconds.p95, 390);

  const runsOnly = summarizeRepoMetrics({ runs: overlapRuns(), includeJobs: false, until });
  assert.equal(runsOnly.jobs, null);
  assert.equal(runsOnly.wallRunnerMinutes, null);
  assert.equal(runsOnly.jobConcurrency, null);
  assert.equal(runsOnly.queueLatencySeconds, null);
  assert.equal(runsOnly.runConcurrency.max, 2);
  assert.equal(runsOnly.runs.total, 4);
});

test('aggregateMetrics: sums counts, combines queue samples; single-repo concurrency passes through', () => {
  const one = summarizeRepoMetrics({ runs: overlapRuns(), jobs: OVERLAP_JOBS, includeJobs: true, until: isoAt(DAY1, 1200) });
  const two = summarizeRepoMetrics({
    runs: [runFixture({ id: 'x', created: isoAt(DAY1, 0), runStarted: isoAt(DAY1, 30), updated: isoAt(DAY1, 90) })],
    jobs: [jobFixture({ id: 'y', created: isoAt(DAY1, 0), started: isoAt(DAY1, 10), completed: isoAt(DAY1, 130) })],
    includeJobs: true,
    until: isoAt(DAY1, 1200),
  });
  const single = aggregateMetrics([one]);
  assert.equal(single.runs.total, one.runs.total);
  assert.equal(single.wallRunnerMinutes, one.wallRunnerMinutes);
  assert.deepEqual(single.jobConcurrency, one.jobConcurrency);
  assert.deepEqual(single.runConcurrency, one.runConcurrency);
  assert.equal(single.queueLatencySeconds.p50, 210);

  const combined = aggregateMetrics([one, two]);
  assert.equal(combined.runs.total, one.runs.total + two.runs.total);
  assert.equal(combined.runs.failures, one.runs.failures + two.runs.failures);
  assert.equal(combined.jobs.total, one.jobs.total + two.jobs.total);
  assert.equal(combined.wallRunnerMinutes, one.wallRunnerMinutes + two.wallRunnerMinutes);
  assert.equal(combined.queueLatencySeconds.count, 7);
  assert.equal(combined.queueLatencySeconds.p50, 180);
  assert.equal(combined.queueLatencySeconds.p95, 384);
  assert.equal(combined.jobConcurrency.max, null);
  assert.equal(combined.runConcurrency.max, null);
  assert.equal(combined.jobConcurrency.intervals, one.jobConcurrency.intervals + two.jobConcurrency.intervals);
});

test('repo config/env: generic role model primary/priority/comparable, invalid input rejected', () => {
  assert.deepEqual(normalizeRepos(['a/b']), [{ repo: 'a/b', role: 'primary' }]);
  assert.deepEqual(normalizeRepos([{ repo: 'a/b', role: 'priority' }, { repo: 'c/d', role: 'comparable' }]), [
    { repo: 'a/b', role: 'priority' },
    { repo: 'c/d', role: 'comparable' },
  ]);
  assert.equal(normalizeRepos(['not-a-repo']), null);
  assert.equal(normalizeRepos([{ repo: 'a/b', role: 'nope' }]), null);
  assert.equal(normalizeRepos([{ repo: 'a/b', role: 'primary' }, { repo: 'a/b', role: 'comparable' }]), null);
  assert.deepEqual(normalizeRepos(['a/b', 'a/b']), [{ repo: 'a/b', role: 'primary' }]);

  assert.deepEqual(
    reposFromConfig({
      repos: ['a/b', { repo: 'c/d', role: 'comparable' }],
      priorityRepos: ['e/f'],
    }),
    [{ repo: 'a/b', role: 'primary' }, { repo: 'c/d', role: 'comparable' }, { repo: 'e/f', role: 'priority' }],
  );
  assert.equal(reposFromConfig({ repos: 'a/b' }), null);
  assert.equal(reposFromConfig({ priorityRepos: ['bad'] }), null);
  assert.equal(reposFromConfig(null), null);

  const fromEnv = resolveConfiguredRepos({ env: { SHALL_METRICS_REPOS: 'a/b, c/d' }, configPath: '/nonexistent' });
  assert.equal(fromEnv.error, null);
  assert.equal(fromEnv.source, 'env');
  assert.deepEqual(fromEnv.repos, [{ repo: 'a/b', role: 'primary' }, { repo: 'c/d', role: 'primary' }]);
  const envJson = resolveConfiguredRepos({ env: { SHALL_METRICS_REPOS: '[{"repo":"a/b","role":"priority"}]' } });
  assert.deepEqual(envJson.repos, [{ repo: 'a/b', role: 'priority' }]);
  assert.equal(resolveConfiguredRepos({ env: { SHALL_METRICS_REPOS: 'bad' } }).error, 'invalid-env-repos');
  assert.deepEqual(resolveConfiguredRepos({ env: {}, configPath: '/nonexistent' }), { repos: [], source: 'none', error: null });
});

test('resolveConfiguredRepos reads a local config file and reports invalid JSON as a fixed code', (t) => {
  const dir = tempDir(t);
  const configPath = path.join(dir, 'shall-metrics-config.json');
  writeFileSync(configPath, JSON.stringify({ repos: ['owner/example'], comparableRepos: ['owner/other'] }));
  const resolved = resolveConfiguredRepos({ env: {}, configPath });
  assert.equal(resolved.error, null);
  assert.equal(resolved.source, 'config');
  assert.deepEqual(resolved.repos, [
    { repo: 'owner/example', role: 'primary' },
    { repo: 'owner/other', role: 'comparable' },
  ]);
  writeFileSync(configPath, '{not json');
  assert.equal(resolveConfiguredRepos({ env: {}, configPath }).error, 'invalid-config');
});

test('URL builders use only the documented read-only runs and jobs endpoints', () => {
  const runsUrl = new URL(buildRunsUrl({
    apiBase: 'https://api.github.com/',
    repo: 'owner/name',
    since: '2026-12-21T19:09:57Z',
    until: '2026-12-23T19:09:57Z',
    page: 2,
    perPage: 100,
  }));
  assert.equal(runsUrl.origin + runsUrl.pathname, 'https://api.github.com/repos/owner/name/actions/runs');
  assert.equal(runsUrl.searchParams.get('created'), '2026-12-21T19:09:57Z..2026-12-23T19:09:57Z');
  assert.equal(runsUrl.searchParams.get('per_page'), '100');
  assert.equal(runsUrl.searchParams.get('page'), '2');

  const jobsUrl = new URL(buildJobsUrl({ repo: 'owner/name', runId: 42, attempt: 3, page: 2, perPage: 100 }));
  assert.equal(jobsUrl.pathname, '/repos/owner/name/actions/runs/42/attempts/3/jobs');
  assert.equal(jobsUrl.searchParams.get('per_page'), '100');
  assert.equal(jobsUrl.searchParams.get('page'), '2');
});

test('compareSnapshots: measured run/runner/failure/concurrency/queue deltas; reductions are percentages when baseline > 0', () => {
  const { baseline, after } = comparisonFixtures();
  const comparison = compareSnapshots(baseline, after, { now: FIXED_NOW_MS });
  assert.equal(comparison.ok, true);
  assert.equal(comparison.schema, COMPARISON_SCHEMA);
  assert.equal(comparison.generatedAt, FIXED_NOW_ISO);
  assert.deepEqual(comparison.warnings, []);
  assert.equal(comparison.roles.primary.repoCount, 1);
  const metrics = comparison.roles.primary.metrics;

  assert.equal(metrics.runCount.baseline, 4);
  assert.equal(metrics.runCount.after, 1);
  assert.equal(metrics.runCount.delta, -3);
  assert.equal(metrics.runCount.reductionPct, 75);
  assert.equal(metrics.failureCount.baseline, 1);
  assert.equal(metrics.failureCount.after, 0);
  assert.equal(metrics.failureCount.delta, -1);
  assert.equal(metrics.cancelledCount.baseline, 1);
  assert.equal(metrics.cancelledCount.after, 0);
  assert.equal(metrics.cancelledCount.reductionPct, 100);
  assert.equal(metrics.wallRunnerMinutes.baseline, 20);
  assert.equal(metrics.wallRunnerMinutes.after, 10);
  assert.equal(metrics.wallRunnerMinutes.delta, -10);
  assert.equal(metrics.wallRunnerMinutes.reductionPct, 50);
  assert.equal(metrics.jobConcurrencyMax.baseline, 2);
  assert.equal(metrics.jobConcurrencyMax.after, 1);
  assert.equal(metrics.jobConcurrencyMax.delta, -1);
  assert.equal(metrics.runConcurrencyMax.baseline, 3);
  assert.equal(metrics.runConcurrencyMax.after, 1);
  assert.equal(metrics.runConcurrencyMax.delta, -2);
  assert.equal(metrics.queueLatencyP50Seconds.baseline, 90);
  assert.equal(metrics.queueLatencyP50Seconds.after, 60);
  assert.equal(metrics.queueLatencyP50Seconds.reductionPct, 33.333);
  assert.equal(metrics.queueLatencyP95Seconds.baseline, 117);
  assert.equal(metrics.queueLatencyP95Seconds.after, 60);
  assert.equal(metrics.queueLatencyP95Seconds.reductionPct, 48.718);
  assert.equal(metrics.queueLatencyMaxSeconds.baseline, 120);
  assert.equal(metrics.queueLatencyMaxSeconds.after, 60);
  assert.equal(metrics.runQueueLatencyP50Seconds.baseline, 150);
  assert.equal(metrics.runQueueLatencyP50Seconds.after, 0);
  assert.equal(metrics.inProgressRuns.baseline, 0);
  assert.equal(metrics.inProgressRuns.available, true);
  // Zero baseline => percentage is undefined (null), never 0/0 or Infinity.
  assert.equal(metrics.skippedCount.baseline, 0);
  assert.equal(metrics.skippedCount.after, 0);
  assert.equal(metrics.skippedCount.reductionPct, null);
  assert.equal(metrics.queuedRuns.reductionPct, null);

  assert.equal(comparison.repos.length, 1);
  assert.equal(comparison.repos[0].repo, 'owner/example');
  assert.equal(comparison.repos[0].metrics.runCount.reductionPct, 75);
  const workflows = comparison.roles.primary.workflows;
  assert.equal(workflows.find((w) => w.workflow === 'ci').baselineRuns, 4);
  assert.equal(workflows.find((w) => w.workflow === 'ci').afterRuns, 1);
  assert.equal(workflows.find((w) => w.workflow === 'ci').runReductionPct, 75);
});

test('compareSnapshots: fail closed on invalid, incomplete, repo-set, role and job-mode mismatches', () => {
  const { baseline, after } = comparisonFixtures();
  assert.equal(compareSnapshots(null, after).error.code, 'invalid-baseline-snapshot');
  assert.equal(compareSnapshots(baseline, { ...after, schema: 'other' }).error.code, 'invalid-after-snapshot');
  assert.equal(compareSnapshots({ ...baseline, complete: false }, after).error.code, 'baseline-incomplete');

  const incompleteEntry = JSON.parse(JSON.stringify(baseline));
  incompleteEntry.repos[0].complete = false;
  assert.equal(compareSnapshots(incompleteEntry, after).error.code, 'baseline-incomplete');
  const erroredEntry = JSON.parse(JSON.stringify(after));
  erroredEntry.repos[0].errors = [{ stage: 'jobs', code: 'jobs-http-500' }];
  assert.equal(compareSnapshots(baseline, erroredEntry).error.code, 'after-incomplete');

  const differentRepo = JSON.parse(JSON.stringify(after));
  differentRepo.repos[0].repo = 'owner/other';
  const setMismatch = compareSnapshots(baseline, differentRepo);
  assert.equal(setMismatch.error.code, 'repo-set-mismatch');
  assert.deepEqual(setMismatch.error.onlyInBaseline, ['owner/example']);
  assert.deepEqual(setMismatch.error.onlyInAfter, ['owner/other']);

  const differentRole = JSON.parse(JSON.stringify(after));
  differentRole.repos[0].role = 'comparable';
  assert.equal(compareSnapshots(baseline, differentRole).error.code, 'repo-role-mismatch');

  const runsOnlyAfter = JSON.parse(JSON.stringify(after));
  runsOnlyAfter.options.includeJobs = false;
  runsOnlyAfter.repos[0].metrics = summarizeRepoMetrics({
    runs: [runFixture({ id: 21, created: isoAt(DAY5, 0), runStarted: isoAt(DAY5, 0), updated: isoAt(DAY5, 600) })],
    includeJobs: false,
    until: Date.parse('2026-12-07T00:00:00Z'),
  });
  assert.equal(compareSnapshots(baseline, runsOnlyAfter).error.code, 'job-collection-mismatch');
});

test('compareSnapshots: zero-baseline percentages stay null and window caveats are warnings, not fabricated data', () => {
  const empty = buildSnapshot({ since: '2026-12-01T00:00:00Z', until: '2026-12-03T00:00:00Z' });
  const emptyAfter = buildSnapshot({ since: '2026-12-05T00:00:00Z', until: '2026-12-07T00:00:00Z' });
  const zero = compareSnapshots(empty, emptyAfter, { now: FIXED_NOW_MS });
  assert.equal(zero.ok, true);
  assert.equal(zero.roles.primary.metrics.runCount.baseline, 0);
  assert.equal(zero.roles.primary.metrics.runCount.after, 0);
  assert.equal(zero.roles.primary.metrics.runCount.reductionPct, null);
  assert.equal(zero.roles.primary.metrics.runCount.delta, 0);
  assert.equal(zero.roles.primary.metrics.wallRunnerMinutes.baseline, 0);
  assert.equal(zero.roles.primary.metrics.queueLatencyP50Seconds.baseline, null);
  assert.equal(zero.roles.primary.metrics.queueLatencyP50Seconds.available, false);

  const { baseline, after } = comparisonFixtures();
  const shorter = JSON.parse(JSON.stringify(after));
  shorter.window = { since: '2026-12-05T00:00:00Z', until: '2026-12-06T00:00:00Z', hours: 24 };
  const warning = compareSnapshots(baseline, shorter);
  assert.equal(warning.ok, true);
  assert.ok(warning.warnings.includes('window-duration-mismatch'));

  const overlapping = JSON.parse(JSON.stringify(after));
  overlapping.window = { since: '2026-12-02T00:00:00Z', until: '2026-12-04T00:00:00Z', hours: 48 };
  const overlap = compareSnapshots(baseline, overlapping);
  assert.equal(overlap.ok, true);
  assert.ok(overlap.warnings.includes('windows-overlap'));
});

test('createGitHubRequest: GET-only, token only in the Auth header, bounded rate-limit retry', async () => {
  const token = 'ci-metrics-test-token-DO-NOT-PRINT';
  const calls = [];
  const sleeps = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) {
      return new Response('{"message":"secondary rate limit"}', {
        status: 403,
        headers: { 'retry-after': '0' },
      });
    }
    return new Response(JSON.stringify({ total_count: 0, workflow_runs: [] }), { status: 200 });
  };
  const request = createGitHubRequest({
    token,
    fetchImpl,
    sleep: async (ms) => { sleeps.push(ms); },
  });
  const result = await request({ method: 'GET', url: '/repos/owner/example/actions/runs?per_page=1' });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { total_count: 0, workflow_runs: [] });
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [0]);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${token}`);
  assert.ok(calls[0].url.includes('/repos/owner/example/actions/runs'));
  assert.ok(calls[0].url.startsWith('https://api.github.com/'));
  assert.ok(!JSON.stringify(result).includes(token));

  await assert.rejects(
    () => request({ method: 'POST', url: '/repos/owner/example/actions/runs' }),
    (error) => error.code === 'read-only-get-only',
  );
  assert.equal(calls.length, 2);
  await assert.rejects(
    () => request({ url: 'https://evil.example/repos/owner/example/actions/runs' }),
    (error) => error.code === 'url-not-allowed',
  );
  assert.throws(() => createGitHubRequest({ token: '' }), (error) => error.code === 'missing-token');
});

test('createGitHubRequest: a rate-limit wait longer than the bound is not retried', async () => {
  let calls = 0;
  const sleeps = [];
  const fetchImpl = async () => {
    calls += 1;
    return new Response('{}', { status: 429, headers: { 'retry-after': '3600' } });
  };
  const request = createGitHubRequest({
    token: 'secret-value',
    fetchImpl,
    maxRetryWaitMs: 1000,
    sleep: async (ms) => { sleeps.push(ms); },
  });
  const result = await request({ url: '/repos/owner/example/actions/runs' });
  assert.equal(result.status, 429);
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
});

test('CLI collect: paginates runs and jobs, GET only, writes --out, emits snapshot JSON', async (t) => {
  const dir = tempDir(t);
  const outPath = path.join(dir, 'baseline.json');
  const { runs, jobsByRun } = paginatedFixture();
  const fake = fakeGitHub({ runs, jobsByRun });
  const result = await captureCli(
    ['collect', '--repo', 'owner/example', '--hours', '48', '--out', outPath, '--delay-ms', '0'],
    { env: {}, now: FIXED_NOW_MS, request: fake.request, cwd: dir, sleep: async () => {} },
  );
  assert.equal(result.code, 0, result.stderr);
  const snapshot = JSON.parse(result.stdout);
  assert.equal(snapshot.schema, SNAPSHOT_SCHEMA);
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.source, 'cli');
  assert.equal(snapshot.window.since, '2026-12-21T19:09:57Z');
  assert.equal(snapshot.window.until, '2026-12-23T19:09:57Z');
  assert.equal(snapshot.window.hours, 48);
  assert.equal(snapshot.options.includeJobs, true);
  assert.equal(snapshot.options.maxConcurrency, 2);
  assert.equal(snapshot.repos.length, 1);
  assert.equal(snapshot.repos[0].repo, 'owner/example');
  assert.equal(snapshot.repos[0].role, 'primary');
  assert.equal(snapshot.repos[0].complete, true);
  const metrics = snapshot.repos[0].metrics;
  assert.equal(metrics.runs.total, 101);
  assert.equal(metrics.runs.success, 101);
  assert.equal(metrics.runs.failures, 0);
  assert.equal(metrics.jobs.total, 205);
  assert.equal(metrics.wallRunnerMinutes, 205);
  assert.equal(metrics.queueLatencySeconds.count, 205);
  assert.equal(metrics.queueLatencySeconds.p50, 10);
  assert.equal(metrics.queueLatencySeconds.p95, 10);
  assert.equal(metrics.jobConcurrency.max, 205);
  assert.equal(metrics.runConcurrency.max, 101);
  assert.equal(snapshot.roles.primary.runs.total, 101);
  assert.equal(snapshot.roles.primary.wallRunnerMinutes, 205);
  assert.equal(snapshot.errors.length, 0);

  // 101 runs => 2 runs pages. Run 1 has 105 jobs => 2 job pages; the other 100 runs => 1 page each.
  assert.equal(fake.calls.length, 2 + 2 + 100);
  const runCalls = fake.calls.filter((url) => /\/actions\/runs\?/.test(url));
  assert.equal(runCalls.length, 2);
  assert.equal(new URL(runCalls[0]).searchParams.get('created'), '2026-12-21T19:09:57Z..2026-12-23T19:09:57Z');
  assert.equal(new URL(runCalls[0]).searchParams.get('per_page'), '100');
  assert.deepEqual(runCalls.map((url) => new URL(url).searchParams.get('page')), ['1', '2']);
  const jobCalls = fake.calls.filter((url) => url.includes('/jobs?'));
  assert.ok(jobCalls.length > 0);
  for (const url of jobCalls) {
    assert.match(new URL(url).pathname, /\/actions\/runs\/\d+\/attempts\/1\/jobs$/);
    assert.equal(new URL(url).searchParams.get('per_page'), '100');
  }
  const written = JSON.parse(readFileSync(outPath, 'utf8'));
  assert.deepEqual(written, snapshot);
});

test('CLI collect --no-jobs: no jobs requests; job-derived metrics are null, runs metrics remain', async (t) => {
  const dir = tempDir(t);
  const { runs } = paginatedFixture();
  const fake = fakeGitHub({ runs, jobsByRun: new Map() });
  const result = await captureCli(
    ['collect', '--repo', 'owner/example', '--hours', '48', '--no-jobs', '--delay-ms', '0'],
    { env: {}, now: FIXED_NOW_MS, request: fake.request, cwd: dir, sleep: async () => {} },
  );
  assert.equal(result.code, 0, result.stderr);
  const snapshot = JSON.parse(result.stdout);
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.options.includeJobs, false);
  assert.equal(snapshot.repos[0].metrics.runs.total, 101);
  assert.equal(snapshot.repos[0].metrics.jobs, null);
  assert.equal(snapshot.repos[0].metrics.wallRunnerMinutes, null);
  assert.equal(snapshot.repos[0].metrics.jobConcurrency, null);
  assert.equal(snapshot.repos[0].metrics.queueLatencySeconds, null);
  assert.ok(snapshot.repos[0].metrics.runConcurrency.max >= 1);
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.calls.filter((url) => url.includes('/jobs')).length, 0);
});

test('CLI collect: an empty window yields zero metrics and exit 0 (no crash, no fabricated failures)', async (t) => {
  const fake = fakeGitHub({ runs: [], jobsByRun: new Map() });
  const result = await captureCli(
    ['collect', '--repo', 'owner/example', '--hours', '1', '--delay-ms', '0'],
    { env: {}, now: FIXED_NOW_MS, request: fake.request, cwd: tempDir(t), sleep: async () => {} },
  );
  assert.equal(result.code, 0, result.stderr);
  const snapshot = JSON.parse(result.stdout);
  assert.equal(snapshot.complete, true);
  const metrics = snapshot.repos[0].metrics;
  assert.equal(metrics.runs.total, 0);
  assert.equal(metrics.runs.failures, 0);
  assert.equal(metrics.runs.inProgress, 0);
  assert.equal(metrics.jobs.total, 0);
  assert.equal(metrics.wallRunnerMinutes, 0);
  assert.equal(metrics.jobConcurrency.max, 0);
  assert.equal(metrics.runConcurrency.max, 0);
  assert.equal(metrics.queueLatencySeconds.count, 0);
  assert.equal(metrics.queueLatencySeconds.p50, null);
  assert.equal(metrics.queueLatencySeconds.p95, null);
  assert.equal(metrics.queueLatencySeconds.max, null);
  assert.equal(snapshot.roles.primary.runs.total, 0);
  assert.equal(fake.calls.length, 1);
});

test('CLI collect fail-closed paths: missing token, invalid repo, missing repos, bad flags, unknown command', async (t) => {
  const base = { env: {}, now: FIXED_NOW_MS, cwd: tempDir(t), stdout: () => {}, stderr: () => {} };
  const noToken = await captureCli(['collect', '--repo', 'owner/example', '--hours', '1'], base);
  assert.equal(noToken.code, 2);
  assert.equal(JSON.parse(noToken.stdout).error.code, 'missing-token');

  const invalidRepo = await captureCli(['collect', '--repo', 'not-a-repo', '--hours', '1'], base);
  assert.equal(invalidRepo.code, 2);
  assert.equal(JSON.parse(invalidRepo.stdout).error.code, 'invalid-repos');

  const noRepos = await captureCli(['collect', '--hours', '1'], base);
  assert.equal(noRepos.code, 2);
  assert.equal(JSON.parse(noRepos.stdout).error.code, 'no-repos');

  const badHours = await captureCli(['collect', '--repo', 'owner/example', '--hours', '0', '--base'], base);
  assert.equal(badHours.code, 2);
  assert.equal(JSON.parse(badHours.stdout).error.code, 'invalid-hours');

  const badConcurrency = await captureCli(
    ['collect', '--repo', 'owner/example', '--hours', '1', '--concurrency', '3'],
    base,
  );
  assert.equal(badConcurrency.code, 2);
  assert.equal(JSON.parse(badConcurrency.stdout).error.code, 'invalid-concurrency');

  const unknown = await captureCli(['nope'], base);
  assert.equal(unknown.code, 2);
  assert.equal(JSON.parse(unknown.stdout).error.code, 'unknown-command');

  const help = await captureCli(['help'], base);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /read-only baseline\/after collector/);
  assert.match(help.stdout, /--no-jobs/);
});

test('CLI collect: token from env stays out of stdout/stderr/out; SHALL_METRICS_REPOS JSON roles are honored', async (t) => {
  const dir = tempDir(t);
  const outPath = path.join(dir, 'snapshot.json');
  const token = 'ci-metrics-test-SECRET-token-0001';
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ total_count: 0, workflow_runs: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const result = await captureCli(
    ['collect', '--hours', '1', '--no-jobs', '--out', outPath, '--delay-ms', '0'],
    {
      env: {
        GITHUB_TOKEN: token,
        SHALL_METRICS_REPOS: '[{"repo":"owner/env-repo","role":"priority"}]',
      },
      now: FIXED_NOW_MS,
      fetchImpl,
      cwd: dir,
      sleep: async () => {},
    },
  );
  assert.equal(result.code, 0, result.stderr);
  const combined = result.stdout + result.stderr + readFileSync(outPath, 'utf8');
  assert.ok(!combined.includes(token));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].init.method, 'GET');
  assert.equal(seen[0].init.headers.Authorization, `Bearer ${token}`);
  assert.ok(seen[0].url.includes('/repos/owner/env-repo/actions/runs?created='));
  const snapshot = JSON.parse(result.stdout);
  assert.equal(snapshot.source, 'env');
  assert.equal(snapshot.repos[0].repo, 'owner/env-repo');
  assert.equal(snapshot.repos[0].role, 'priority');
  assert.equal(snapshot.roles.priority.repoCount, 1);
  assert.equal(snapshot.roles.primary, undefined);
});

test('collectSnapshot: HTTP errors, malformed payloads and truncated pagination become structured incomplete errors', async () => {
  const window = { since: '2026-12-21T19:09:57Z', until: '2026-12-23T19:09:57Z' };
  const common = {
    repos: [{ repo: 'owner/example', role: 'primary' }],
    ...window,
    now: FIXED_NOW_MS,
    delayMs: 0,
  };

  const forbidden = await collectSnapshot({ ...common, request: async () => ({ status: 403, data: null }) });
  assert.equal(forbidden.complete, false);
  assert.equal(forbidden.errors[0].stage, 'runs');
  assert.equal(forbidden.errors[0].code, 'runs-http-403');
  assert.equal(forbidden.errors[0].status, 403);
  assert.equal(forbidden.repos[0].metrics, null);

  const malformed = await collectSnapshot({
    ...common,
    request: async () => ({ status: 200, data: { total_count: 1, workflow_runs: 'not-an-array' } }),
  });
  assert.equal(malformed.complete, false);
  assert.equal(malformed.errors[0].code, 'runs-malformed');

  const truncated = await collectSnapshot({
    ...common,
    request: async () => ({ status: 200, data: { total_count: 150, workflow_runs: [runFixture({ id: 1 })] } }),
  });
  assert.equal(truncated.complete, false);
  assert.equal(truncated.errors[0].code, 'runs-truncated');
  assert.equal(truncated.errors[0].expected, 150);
  assert.equal(truncated.errors[0].got, 1);
  assert.equal(truncated.repos[0].metrics, null);

  // An API ignoring ?page (same 100 runs on every page) must fail closed after
  // one no-progress page instead of looping to maxPages.
  let repeatedCalls = 0;
  const repeatedPage = Array.from({ length: 100 }, (_, index) => runFixture({ id: index + 1 }));
  const repeated = await collectSnapshot({
    ...common,
    request: async () => {
      repeatedCalls += 1;
      return { status: 200, data: { total_count: 150, workflow_runs: repeatedPage } };
    },
  });
  assert.equal(repeated.complete, false);
  assert.equal(repeatedCalls, 2);
  assert.equal(repeated.errors[0].code, 'runs-truncated');
  assert.equal(repeated.errors[0].expected, 150);

  const jobsFail = await collectSnapshot({
    ...common,
    request: async ({ url }) => {
      if (url.includes('/jobs?')) return { status: 500, data: null };
      return { status: 200, data: { total_count: 1, workflow_runs: [runFixture({ id: 7 })] } };
    },
  });
  assert.equal(jobsFail.complete, false);
  const jobError = jobsFail.errors.find((error) => error.stage === 'jobs');
  assert.equal(jobError.code, 'jobs-http-500');
  assert.equal(jobError.runId, 7);
  assert.ok(jobsFail.repos[0].metrics !== null);
  assert.equal(jobsFail.repos[0].metrics.jobs.total, 0);
  assert.deepEqual(jobsFail.repos[0].metrics.jobs, jobsFail.roles.primary.jobs);
  assert.equal(compareSnapshots(jobsFail, jobsFail).error.code, 'baseline-incomplete');

  const secret = 'never-print-this-token';
  const throwing = await collectSnapshot({
    ...common,
    request: async () => { throw new Error(`request failed for ${secret}`); },
  });
  assert.equal(throwing.complete, false);
  assert.equal(throwing.errors[0].code, 'runs-request-failed');
  assert.ok(!JSON.stringify(throwing).includes(secret));
});

test('CLI compare: writes measured comparison from snapshot files; invalid/incomplete inputs exit 2', async (t) => {
  const dir = tempDir(t);
  const { baseline, after } = comparisonFixtures();
  const baselinePath = path.join(dir, 'baseline.json');
  const afterPath = path.join(dir, 'after.json');
  const outPath = path.join(dir, 'compare.json');
  writeFileSync(baselinePath, JSON.stringify(baseline));
  writeFileSync(afterPath, JSON.stringify(after));

  const result = await captureCli(
    ['compare', '--baseline', baselinePath, '--after', afterPath, '--out', outPath],
    { env: {}, now: FIXED_NOW_MS, cwd: dir },
  );
  assert.equal(result.code, 0, result.stderr);
  const comparison = JSON.parse(result.stdout);
  assert.equal(comparison.ok, true);
  assert.equal(comparison.schema, COMPARISON_SCHEMA);
  assert.equal(comparison.roles.primary.metrics.runCount.baseline, 4);
  assert.equal(comparison.roles.primary.metrics.runCount.after, 1);
  assert.equal(comparison.roles.primary.metrics.runCount.reductionPct, 75);
  assert.equal(comparison.roles.primary.metrics.wallRunnerMinutes.reductionPct, 50);
  assert.equal(comparison.roles.primary.metrics.failureCount.delta, -1);
  assert.equal(comparison.roles.primary.metrics.runConcurrencyMax.baseline, 3);
  assert.equal(comparison.roles.primary.metrics.runConcurrencyMax.after, 1);
  assert.equal(comparison.roles.primary.metrics.jobConcurrencyMax.baseline, 2);
  assert.equal(comparison.roles.primary.metrics.jobConcurrencyMax.after, 1);
  assert.equal(comparison.roles.primary.metrics.queueLatencyP50Seconds.baseline, 90);
  assert.equal(comparison.roles.primary.metrics.queueLatencyP50Seconds.after, 60);
  assert.deepEqual(JSON.parse(readFileSync(outPath, 'utf8')), comparison);
  assert.deepEqual(comparison.roles.primary.workflows.map((w) => w.workflow), ['ci']);

  const missing = await captureCli(['compare', '--baseline', baselinePath], { env: {}, now: FIXED_NOW_MS, cwd: dir });
  assert.equal(missing.code, 2);
  assert.equal(JSON.parse(missing.stdout).error.code, 'missing-compare-inputs');

  const badFile = path.join(dir, 'bad.json');
  writeFileSync(badFile, '{oops');
  const invalid = await captureCli(
    ['compare', '--baseline', badFile, '--after', afterPath],
    { env: {}, now: FIXED_NOW_MS, cwd: dir },
  );
  assert.equal(invalid.code, 2);
  assert.equal(JSON.parse(invalid.stdout).error.code, 'invalid-baseline-file');

  const incompletePath = path.join(dir, 'incomplete.json');
  writeFileSync(incompletePath, JSON.stringify({ ...baseline, complete: false }));
  const incomplete = await captureCli(
    ['compare', '--baseline', incompletePath, '--after', afterPath],
    { env: {}, now: FIXED_NOW_MS, cwd: dir },
  );
  assert.equal(incomplete.code, 2);
  assert.equal(JSON.parse(incomplete.stdout).error.code, 'baseline-incomplete');
  assert.equal(JSON.parse(incomplete.stdout).ok, false);
});

test('CLI parsing: flags, repeated --repo, inline values and defaults', () => {
  const parsed = parseCliArgs(['collect', '--repo', 'owner/a', '--repo=owner/b,owner/c', '--hours=48', '--no-jobs']);
  assert.equal(parsed.command, 'collect');
  assert.deepEqual(parsed.flags.repo, ['owner/a', 'owner/b', 'owner/c']);
  assert.equal(parsed.flags.hours, '48');
  assert.equal(parsed.flags['no-jobs'], true);
  assert.equal(DEFAULTS.maxConcurrency, 2);
  assert.equal(DEFAULTS.perPage, 100);
  assert.equal(DEFAULTS.hours, 48);
});

test('ci-metrics source has no hardcoded owner/repo endpoint literals', () => {
  const source = readFileSync(path.join(ROOT, 'scripts/ci/ci-metrics.mjs'), 'utf8');
  assert.doesNotMatch(source, /repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions/);
  assert.doesNotMatch(source, /api\.github\.com\/repos\/[A-Za-z0-9_.-]+\//);
});
