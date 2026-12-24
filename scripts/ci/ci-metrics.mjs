#!/usr/bin/env node
// Read-only CI metrics for baseline/after steering.
//
// The collector issues GET requests only:
//   GET /repos/{repo}/actions/runs?created={since}..{until}&per_page=100&page=N
//   GET /repos/{repo}/actions/runs/{run_id}/attempts/{run_attempt}/jobs?per_page=100&page=N
//
// Repository names are never hardcoded. Sources (first match wins):
//   --repo owner/name (repeatable; role primary)
//   env SHALL_METRICS_REPOS = comma list or JSON array of strings / {repo, role}
//   local config (--config | SHALL_METRICS_CONFIG | <git-dir>/shall-metrics-config.json)
//     { "repos": ["owner/name", {"repo": "owner/other", "role": "primary"}],
//       "priorityRepos": ["owner/priority"], "comparableRepos": ["owner/comparable"] }
//   role is one of primary | priority | comparable (default primary).
// The default config path lives inside the git dir and is never tracked. A
// snapshot or config that contains other repositories' names is LOCAL only.
//
// Auth: GITHUB_TOKEN or GH_TOKEN, sent as a Bearer header and never printed.
// Every response body is untrusted input; only numeric counts/timestamps are
// kept from it. Errors are reduced to fixed codes / HTTP status values.
//
// Metric definitions (also documented in
// docs/implementation/workstreams/v10-ci-metrics-baseline-after.md):
//   runs.total       workflow runs returned by the API-side created=since..until filter
//   runs.failures    COMPLETED runs whose conclusion is not success/cancelled/skipped
//                    (includes failure, timed_out, startup_failure, neutral, ...)
//   cancelled/skipped are counted separately, never as failures; non-completed
//                    runs are inProgress / queued / unknownIncomplete, not failures
//   runs.byWorkflow  total + the same outcome buckets per workflow name
//   runs.byConclusion raw conclusion counts ('none' when conclusion is null)
//   wallRunnerMinutes sum of (completed_at - started_at) over jobs with
//                    status=completed, a valid non-negative interval, and
//                    conclusion !== skipped. This is WALL-CLOCK runner time,
//                    not GitHub billing (no per-minute rounding/multipliers).
//                    Queued, in-progress, skipped and timestamp-less jobs are excluded.
//   jobConcurrency   max overlap of [started_at, completed_at) job intervals
//                    (only jobs with both timestamps); back-to-back = no overlap
//   runConcurrency   max overlap of run execution intervals: [run_started_at,
//                    updated_at) for completed runs, [run_started_at, window end]
//                    for runs still in flight. Runs without run_started_at are ignored.
//   queueLatencySeconds   job started_at - created_at percentiles (seconds);
//                    jobs without a valid start (queued/never started) are excluded.
//   runQueueLatencySeconds run_started_at - created_at (may be ~0 on GitHub).
//   p50/p95          linear interpolation between order statistics (R-7):
//                    rank = (n - 1) * p; null when there are no samples.
//   samples          sorted queue samples are kept so role aggregates can be
//                    recomputed exactly; snapshots are local files.
//
// CLI:
//   node scripts/ci/ci-metrics.mjs collect --repo owner/name --hours 48 --out /tmp/baseline.json
//   node scripts/ci/ci-metrics.mjs collect --since <iso> --until <iso> --config <path>
//   node scripts/ci/ci-metrics.mjs compare --baseline baseline.json --after after.json --out compare.json
//   node scripts/ci/ci-metrics.mjs help
//
// Exit codes: 0 ok, 1 collection incomplete / IO failure, 2 usage or invalid input.
// A snapshot with complete:false is diagnostic only and compare rejects it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGitDir } from './capacity-gate.mjs';

export const SNAPSHOT_SCHEMA = 'shall.ci-metrics.snapshot.v1';
export const COMPARISON_SCHEMA = 'shall.ci-metrics.compare.v1';
export const ROLES = Object.freeze(['primary', 'priority', 'comparable']);
export const NON_FAILURE_CONCLUSIONS = Object.freeze(['success', 'cancelled', 'skipped']);
export const DEFAULTS = Object.freeze({
  apiBase: 'https://api.github.com',
  perPage: 100,
  maxConcurrency: 2,
  hours: 48,
  delayMs: 100,
  maxPages: 1000,
  maxRetries: 2,
  maxRetryWaitMs: 60000,
  requestTimeoutMs: 30000,
  userAgent: 'shall-ci-metrics',
});

const NON_FAILURE_SET = new Set(NON_FAILURE_CONCLUSIONS);
const QUEUED_STATUSES = new Set(['queued', 'waiting', 'requested', 'pending']);
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const OUTCOME_FIELDS = Object.freeze([
  'total', 'success', 'failures', 'cancelled', 'skipped',
  'inProgress', 'queued', 'unknownIncomplete',
]);

export class CiMetricsError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'CiMetricsError';
    this.code = code;
    for (const [key, value] of Object.entries(details)) {
      if (value !== undefined) this[key] = value;
    }
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function round3(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function toMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

export function toIsoSeconds(value) {
  const ms = toMs(value);
  if (ms == null) return null;
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function cleanApiBase(value) {
  return String(value || DEFAULTS.apiBase).replace(/\/+$/, '');
}

// ---------------------------------------------------------------------------
// Repository sources
// ---------------------------------------------------------------------------

/**
 * Normalize strings / {repo, role} / {repo, priority:true}. Invalid input,
 * an unknown role, or one repo with conflicting roles returns null.
 */
export function normalizeRepos(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  const seen = new Map();
  for (const raw of list) {
    let repo;
    let role = 'primary';
    if (typeof raw === 'string') {
      repo = raw.trim();
    } else if (isPlainObject(raw) && typeof raw.repo === 'string') {
      repo = raw.repo.trim();
      if (raw.role !== undefined) role = String(raw.role);
      else if (raw.priority === true) role = 'priority';
    } else {
      return null;
    }
    if (!REPO_RE.test(repo) || !ROLES.includes(role)) return null;
    if (seen.has(repo)) {
      if (seen.get(repo) !== role) return null;
      continue;
    }
    seen.set(repo, role);
    out.push({ repo, role });
  }
  return out;
}

export function reposFromConfig(config) {
  if (Array.isArray(config)) return normalizeRepos(config);
  if (!isPlainObject(config)) return null;
  const combined = [];
  if (config.repos !== undefined) {
    if (!Array.isArray(config.repos)) return null;
    combined.push(...config.repos);
  }
  for (const role of ['priority', 'comparable']) {
    const extra = config[`${role}Repos`];
    if (extra === undefined) continue;
    if (!Array.isArray(extra)) return null;
    for (const name of extra) combined.push({ repo: name, role });
  }
  return normalizeRepos(combined);
}

function reposFromEnv(value) {
  const text = String(value).trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    try {
      return normalizeRepos(JSON.parse(text));
    } catch {
      return null;
    }
  }
  return normalizeRepos(text.split(',').map((part) => part.trim()).filter(Boolean));
}

export function defaultMetricsConfigPath(cwd = process.cwd()) {
  return path.join(resolveGitDir(cwd), 'shall-metrics-config.json');
}

/** Env first, then local config. Returns {repos, source, error}; error is a fixed code. */
export function resolveConfiguredRepos({ env = {}, configPath } = {}) {
  if (env.SHALL_METRICS_REPOS !== undefined && String(env.SHALL_METRICS_REPOS).trim() !== '') {
    const repos = reposFromEnv(env.SHALL_METRICS_REPOS);
    if (!repos) return { repos: [], source: 'env', error: 'invalid-env-repos' };
    return { repos, source: 'env', error: null };
  }
  if (!configPath || !existsSync(configPath)) return { repos: [], source: 'none', error: null };
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    const repos = reposFromConfig(config);
    if (!repos) return { repos: [], source: 'config', error: 'invalid-config' };
    return { repos, source: 'config', error: null };
  } catch {
    return { repos: [], source: 'config', error: 'invalid-config' };
  }
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

/**
 * Pure window resolver. Either explicit since+until or --hours (default 48)
 * ending at `now`. Timestamps are truncated to whole seconds because the
 * GitHub `created` filter is second-granular.
 */
export function resolveWindow({ since, until, hours, now = Date.now() } = {}) {
  const hasSince = since !== undefined && since !== null && since !== '';
  const hasUntil = until !== undefined && until !== null && until !== '';
  const nowMs = toMs(now);
  let sinceMs;
  let untilMs;
  if (hasSince || hasUntil) {
    if (!hasSince || !hasUntil) return { error: 'window-requires-since-and-until' };
    const s = toMs(since);
    const u = toMs(until);
    if (s == null || u == null) return { error: 'invalid-window-time' };
    sinceMs = Math.floor(s / 1000) * 1000;
    untilMs = Math.floor(u / 1000) * 1000;
    if (sinceMs > untilMs) return { error: 'window-reversed' };
  } else {
    const h = hours === undefined || hours === null || hours === '' ? DEFAULTS.hours : Number(hours);
    if (!Number.isFinite(h) || h <= 0) return { error: 'invalid-hours' };
    if (nowMs == null) return { error: 'invalid-now' };
    untilMs = Math.floor(nowMs / 1000) * 1000;
    sinceMs = Math.floor((untilMs - h * 3600 * 1000) / 1000) * 1000;
  }
  return {
    sinceMs,
    untilMs,
    since: toIsoSeconds(sinceMs),
    until: toIsoSeconds(untilMs),
    hours: round3((untilMs - sinceMs) / 3600000),
  };
}

// ---------------------------------------------------------------------------
// Pure aggregation primitives
// ---------------------------------------------------------------------------

/**
 * Linear-interpolation percentile (R-7): rank = (n - 1) * p. Returns null for
 * an empty / non-numeric sample set.
 */
export function percentile(values, p) {
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) {
    throw new RangeError('percentile p must be between 0 and 1');
  }
  const sorted = (Array.isArray(values) ? values : [])
    .filter((value) => typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = (sorted.length - 1) * p;
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
}

/**
 * Maximum overlap of half-open [start, end) intervals. Accepts ms numbers or
 * ISO strings in {start, end}. Intervals without a valid positive duration are
 * ignored; back-to-back intervals do not overlap.
 */
export function maxConcurrency(intervals) {
  const events = [];
  for (const interval of Array.isArray(intervals) ? intervals : []) {
    if (!interval) continue;
    const start = toMs(interval.start);
    const end = toMs(interval.end);
    if (start == null || end == null || end <= start) continue;
    events.push([start, 1], [end, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let peak = 0;
  for (const [, delta] of events) {
    current += delta;
    if (current > peak) peak = current;
  }
  return peak;
}

export function buildJobIntervals(jobs) {
  const out = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const start = toMs(job?.started_at);
    const end = toMs(job?.completed_at);
    if (start == null || end == null || end < start) continue;
    out.push({ start, end });
  }
  return out;
}

/**
 * Run intervals: [run_started_at, updated_at) for completed runs; for a run
 * still in flight, [run_started_at, until] (window end). Runs without
 * run_started_at or a usable end are ignored.
 */
export function buildRunIntervals(runs, until) {
  const untilMs = toMs(until);
  const out = [];
  for (const run of Array.isArray(runs) ? runs : []) {
    const start = toMs(run?.run_started_at);
    if (start == null) continue;
    const status = typeof run?.status === 'string' ? run.status : '';
    const conclusion = typeof run?.conclusion === 'string' && run.conclusion !== '' ? run.conclusion : null;
    const completed = status === 'completed' || (status === '' && conclusion != null);
    const end = completed ? toMs(run?.updated_at) : untilMs;
    if (end == null || end < start) continue;
    out.push({ start, end });
  }
  return out;
}

/** Queue latency in seconds: startedField - createdField, safe about missing timestamps. */
export function computeQueueLatency(items, { createdField = 'created_at', startedField = 'started_at' } = {}) {
  const samples = [];
  let excluded = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const created = toMs(item?.[createdField]);
    const started = toMs(item?.[startedField]);
    if (created == null || started == null || started < created) {
      excluded += 1;
      continue;
    }
    samples.push(round3((started - created) / 1000));
  }
  samples.sort((a, b) => a - b);
  return {
    count: samples.length,
    p50: round3(percentile(samples, 0.5)),
    p95: round3(percentile(samples, 0.95)),
    max: samples.length ? round3(samples[samples.length - 1]) : null,
    samples,
    excluded,
  };
}

/**
 * Wall-clock runner minutes. Counts completed jobs with a valid non-negative
 * started_at..completed_at span and conclusion !== skipped. Not GitHub billing.
 */
export function computeRunnerMinutes(jobs) {
  let totalMs = 0;
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || job.status !== 'completed') continue;
    if (job.conclusion === 'skipped') continue;
    const start = toMs(job.started_at);
    const end = toMs(job.completed_at);
    if (start == null || end == null || end < start) continue;
    totalMs += end - start;
  }
  return round3(totalMs / 60000);
}

// ---------------------------------------------------------------------------
// Outcome summaries
// ---------------------------------------------------------------------------

function emptyOutcomeSummary() {
  return {
    total: 0,
    success: 0,
    failures: 0,
    cancelled: 0,
    skipped: 0,
    inProgress: 0,
    queued: 0,
    unknownIncomplete: 0,
    byConclusion: {},
    byStatus: {},
  };
}

function emptyWorkflowBucket() {
  return {
    total: 0, success: 0, failures: 0, cancelled: 0, skipped: 0,
    inProgress: 0, queued: 0, unknownIncomplete: 0,
  };
}

function classifyOutcome(item) {
  const status = typeof item?.status === 'string' && item.status ? item.status : '';
  const conclusion = typeof item?.conclusion === 'string' && item.conclusion ? item.conclusion : null;
  const completed = status === 'completed' || (status === '' && conclusion !== null);
  let bucket;
  if (completed) {
    if (NON_FAILURE_SET.has(conclusion) && conclusion !== 'success') bucket = conclusion;
    else if (conclusion === 'success') bucket = 'success';
    else bucket = 'failures';
  } else if (status === 'in_progress') {
    bucket = 'inProgress';
  } else if (QUEUED_STATUSES.has(status)) {
    bucket = 'queued';
  } else {
    bucket = 'unknownIncomplete';
  }
  return {
    status: status || 'unknown',
    conclusionKey: conclusion || 'none',
    bucket,
    completed,
  };
}

/**
 * Run counts: total, success, failures (completed and conclusion not
 * success/cancelled/skipped), cancelled, skipped, inProgress, queued,
 * unknownIncomplete, byConclusion, byStatus and byWorkflow buckets.
 */
export function summarizeRuns(runs) {
  const list = Array.isArray(runs) ? runs : [];
  const out = emptyOutcomeSummary();
  out.byWorkflow = {};
  for (const run of list) {
    const outcome = classifyOutcome(run);
    out.total += 1;
    out[outcome.bucket] += 1;
    out.byStatus[outcome.status] = finiteNumber(out.byStatus[outcome.status]) + 1;
    out.byConclusion[outcome.conclusionKey] = finiteNumber(out.byConclusion[outcome.conclusionKey]) + 1;
    const workflow = (run && (run.name || run.path)) || 'unknown';
    if (!out.byWorkflow[workflow]) out.byWorkflow[workflow] = emptyWorkflowBucket();
    out.byWorkflow[workflow].total += 1;
    out.byWorkflow[workflow][outcome.bucket] += 1;
  }
  return out;
}

export function summarizeJobs(jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  const out = emptyOutcomeSummary();
  for (const job of list) {
    const outcome = classifyOutcome(job);
    out.total += 1;
    out[outcome.bucket] += 1;
    out.byStatus[outcome.status] = finiteNumber(out.byStatus[outcome.status]) + 1;
    out.byConclusion[outcome.conclusionKey] = finiteNumber(out.byConclusion[outcome.conclusionKey]) + 1;
  }
  return out;
}

function mergeSummaries(summaries) {
  const out = emptyOutcomeSummary();
  let byWorkflow = null;
  for (const source of Array.isArray(summaries) ? summaries : []) {
    if (!source) continue;
    for (const field of OUTCOME_FIELDS) out[field] += finiteNumber(source[field]);
    for (const [key, value] of Object.entries(source.byConclusion || {})) {
      out.byConclusion[key] = finiteNumber(out.byConclusion[key]) + finiteNumber(value);
    }
    for (const [key, value] of Object.entries(source.byStatus || {})) {
      out.byStatus[key] = finiteNumber(out.byStatus[key]) + finiteNumber(value);
    }
    if (isPlainObject(source.byWorkflow)) {
      if (!byWorkflow) byWorkflow = {};
      for (const [name, bucket] of Object.entries(source.byWorkflow)) {
        if (!byWorkflow[name]) byWorkflow[name] = emptyWorkflowBucket();
        for (const field of OUTCOME_FIELDS) {
          byWorkflow[name][field] += finiteNumber(bucket?.[field]);
        }
      }
    }
  }
  if (byWorkflow) out.byWorkflow = byWorkflow;
  return out;
}

function combineLatencies(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const samples = [];
  let excluded = 0;
  for (const item of items) {
    if (!item || !Array.isArray(item.samples)) return null;
    for (const value of item.samples) {
      if (typeof value === 'number' && Number.isFinite(value)) samples.push(value);
    }
    excluded += finiteNumber(item.excluded);
  }
  samples.sort((a, b) => a - b);
  return {
    count: samples.length,
    p50: round3(percentile(samples, 0.5)),
    p95: round3(percentile(samples, 0.95)),
    max: samples.length ? round3(samples[samples.length - 1]) : null,
    samples,
    excluded,
  };
}

/**
 * Pure repo metric builder. `includeJobs:false` makes all job-derived values
 * null (runs-only snapshot); run counts/queue/concurrency stay available.
 */
export function summarizeRepoMetrics({ runs = [], jobs = [], includeJobs = true, until } = {}) {
  const runList = Array.isArray(runs) ? runs : [];
  const jobList = Array.isArray(jobs) ? jobs : [];
  const runIntervals = buildRunIntervals(runList, until);
  const jobIntervals = includeJobs ? buildJobIntervals(jobList) : [];
  return {
    runs: summarizeRuns(runList),
    jobs: includeJobs ? summarizeJobs(jobList) : null,
    wallRunnerMinutes: includeJobs ? computeRunnerMinutes(jobList) : null,
    jobConcurrency: includeJobs
      ? { max: maxConcurrency(jobIntervals), intervals: jobIntervals.length }
      : null,
    runConcurrency: { max: maxConcurrency(runIntervals), intervals: runIntervals.length },
    queueLatencySeconds: includeJobs ? computeQueueLatency(jobList) : null,
    runQueueLatencySeconds: computeQueueLatency(runList, { startedField: 'run_started_at' }),
  };
}

/**
 * Sum counts across repo metrics, combine queue samples and sum wall runner
 * minutes. Concurrency maxima are only meaningful for a single repo (a max of
 * maxima is not a combined concurrency): for >1 repo max is null. Per-repo
 * entries always carry their own maxima.
 */
export function aggregateMetrics(metricsList) {
  const list = (Array.isArray(metricsList) ? metricsList : []).filter((m) => isPlainObject(m));
  const runs = mergeSummaries(list.map((m) => m.runs));
  const withJobs = list.length > 0 && list.every((m) =>
    m.jobs != null && m.jobConcurrency != null && m.queueLatencySeconds != null && m.wallRunnerMinutes != null);
  let jobs = null;
  let wallRunnerMinutes = null;
  let jobConcurrency = null;
  let queueLatencySeconds = null;
  if (withJobs) {
    jobs = mergeSummaries(list.map((m) => m.jobs));
    wallRunnerMinutes = round3(list.reduce((sum, m) => sum + finiteNumber(m.wallRunnerMinutes), 0));
    queueLatencySeconds = combineLatencies(list.map((m) => m.queueLatencySeconds));
    const intervals = list.reduce((sum, m) => sum + finiteNumber(m.jobConcurrency?.intervals), 0);
    jobConcurrency = list.length === 1 ? list[0].jobConcurrency : { max: null, intervals };
  }
  const runQueueLatencySeconds = combineLatencies(list.map((m) => m.runQueueLatencySeconds));
  let runConcurrency = null;
  if (list.length === 1) runConcurrency = list[0].runConcurrency || null;
  else if (list.length > 1) {
    runConcurrency = {
      max: null,
      intervals: list.reduce((sum, m) => sum + finiteNumber(m.runConcurrency?.intervals), 0),
    };
  }
  return {
    runs,
    jobs,
    wallRunnerMinutes,
    jobConcurrency,
    runConcurrency,
    queueLatencySeconds,
    runQueueLatencySeconds,
  };
}

/** Aggregate snapshot repo entries by role (primary | priority | comparable). */
export function summarizeRoles(entries) {
  const out = {};
  for (const role of ROLES) {
    const list = (Array.isArray(entries) ? entries : []).filter((entry) =>
      entry && entry.role === role && isPlainObject(entry.metrics));
    if (list.length === 0) continue;
    out[role] = {
      repoCount: list.length,
      complete: list.every((entry) => entry.complete === true),
      ...aggregateMetrics(list.map((entry) => entry.metrics)),
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Read-only request
// ---------------------------------------------------------------------------

export function buildRunsUrl({ apiBase = DEFAULTS.apiBase, repo, since, until, page = 1, perPage = DEFAULTS.perPage }) {
  const base = cleanApiBase(apiBase);
  return `${base}/repos/${repo}/actions/runs?created=${encodeURIComponent(`${since}..${until}`)}&per_page=${perPage}&page=${page}`;
}

export function buildJobsUrl({ apiBase = DEFAULTS.apiBase, repo, runId, attempt = 1, page = 1, perPage = DEFAULTS.perPage }) {
  const base = cleanApiBase(apiBase);
  return `${base}/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=${perPage}&page=${page}`;
}

function normalizeHeaders(headers) {
  const out = {};
  try {
    if (headers && typeof headers.forEach === 'function') {
      headers.forEach((value, key) => { out[String(key).toLowerCase()] = String(value); });
    } else if (headers && typeof headers === 'object') {
      for (const [key, value] of Object.entries(headers)) out[key.toLowerCase()] = String(value);
    }
  } catch {
    // headers are best-effort only
  }
  return out;
}

function rateLimitWaitMs(status, headers) {
  if (status !== 403 && status !== 429) return null;
  const retryAfter = Number(headers['retry-after']);
  if (Number.isFinite(retryAfter) && retryAfter >= 0) return Math.min(retryAfter, 3600) * 1000;
  if (headers['x-ratelimit-remaining'] === '0') {
    const reset = Number(headers['x-ratelimit-reset']);
    if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - Date.now());
  }
  return null;
}

/**
 * Build the read-only GitHub request function. `request({method:'GET', url})`
 * returns {status, data, headers}. Any other method is rejected before fetch.
 * Rate-limit responses with a short Retry-After / reset wait are retried a
 * bounded number of times via injectable sleep; the token is only ever put in
 * the Authorization header and is never included in a returned value.
 */
export function createGitHubRequest({
  token,
  apiBase = DEFAULTS.apiBase,
  fetchImpl = globalThis.fetch,
  userAgent = DEFAULTS.userAgent,
  maxRetries = DEFAULTS.maxRetries,
  maxRetryWaitMs = DEFAULTS.maxRetryWaitMs,
  requestTimeoutMs = DEFAULTS.requestTimeoutMs,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (typeof fetchImpl !== 'function') throw new CiMetricsError('fetch-unavailable');
  if (!token) throw new CiMetricsError('missing-token');
  const base = cleanApiBase(apiBase);
  return async function request({ method = 'GET', url } = {}) {
    if (method !== 'GET') throw new CiMetricsError('read-only-get-only');
    const target = /^https?:\/\//i.test(String(url)) ? String(url) : `${base}${String(url).startsWith('/') ? '' : '/'}${url}`;
    if (target !== base && !target.startsWith(`${base}/`)) throw new CiMetricsError('url-not-allowed');
    for (let attempt = 0; ; attempt += 1) {
      let response;
      try {
        const init = {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': userAgent,
          },
        };
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' && requestTimeoutMs > 0) {
          init.signal = AbortSignal.timeout(requestTimeoutMs);
        }
        response = await fetchImpl(target, init);
      } catch {
        throw new CiMetricsError('request-failed');
      }
      const headers = normalizeHeaders(response?.headers);
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      const status = Number.isInteger(response?.status) ? response.status : 0;
      const waitMs = rateLimitWaitMs(status, headers);
      if (waitMs != null && waitMs <= maxRetryWaitMs && attempt < maxRetries) {
        await sleep(waitMs);
        continue;
      }
      return { status, data, headers };
    }
  };
}

// ---------------------------------------------------------------------------
// Collection
// ---------------------------------------------------------------------------

function errorRecord(error) {
  if (error instanceof CiMetricsError) {
    const record = { code: error.code };
    if (Number.isInteger(error.status)) record.status = error.status;
    if (Number.isInteger(error.expected)) record.expected = error.expected;
    if (Number.isInteger(error.got)) record.got = error.got;
    return record;
  }
  return { code: 'request-failed' };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertResponse(response, label) {
  if (!response || !Number.isInteger(response.status)) {
    throw new CiMetricsError(`${label}-request-failed`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new CiMetricsError(`${label}-http-${response.status}`, { status: response.status });
  }
  return response.data;
}

/**
 * Collect a snapshot with a read-only request function. All data access goes
 * through `request` (or a token + fetch implementation). Requests are GET only,
 * at most `concurrency` (hard cap 2) are in flight, and each GET is followed by
 * `delayMs` of pacing. Pagination follows total_count; if fewer items than
 * total_count are obtained the repo is marked complete:false with a structured
 * error (never silently truncated).
 */
export async function collectSnapshot({
  repos,
  since,
  until,
  request,
  token,
  fetchImpl,
  apiBase = DEFAULTS.apiBase,
  includeJobs = true,
  concurrency = DEFAULTS.maxConcurrency,
  perPage = DEFAULTS.perPage,
  maxPages = DEFAULTS.maxPages,
  delayMs = DEFAULTS.delayMs,
  sleep = defaultSleep,
  now = Date.now(),
} = {}) {
  const repoSpecs = normalizeRepos(repos);
  if (!repoSpecs || repoSpecs.length === 0) throw new CiMetricsError('no-repos');
  const nowMs = typeof now === 'function' ? toMs(now()) : toMs(now);
  if (nowMs == null) throw new CiMetricsError('invalid-now');
  const win = resolveWindow({ since, until, now: nowMs });
  if (win.error) throw new CiMetricsError(win.error);
  let limit = Number(concurrency);
  if (!Number.isInteger(limit) || limit < 1) limit = DEFAULTS.maxConcurrency;
  if (limit > DEFAULTS.maxConcurrency) limit = DEFAULTS.maxConcurrency;
  const requestedPerPage = Number(perPage);
  const pageSize = Number.isInteger(requestedPerPage) && requestedPerPage >= 1 && requestedPerPage <= 100
    ? requestedPerPage
    : DEFAULTS.perPage;
  const maxPageCount = Number.isInteger(Number(maxPages)) && Number(maxPages) > 0 ? Number(maxPages) : DEFAULTS.maxPages;
  const paceMs = Number.isFinite(Number(delayMs)) && Number(delayMs) >= 0 ? Number(delayMs) : DEFAULTS.delayMs;
  const base = cleanApiBase(apiBase);
  const req = request || createGitHubRequest({ token, apiBase: base, fetchImpl, sleep });
  if (typeof req !== 'function') throw new CiMetricsError('missing-request');
  const pause = typeof sleep === 'function' ? sleep : defaultSleep;

  async function requestJson(url, label) {
    let response;
    try {
      response = await req({ method: 'GET', url });
    } catch (error) {
      if (error instanceof CiMetricsError) throw error;
      throw new CiMetricsError(`${label}-request-failed`);
    }
    if (paceMs > 0) await pause(paceMs);
    return assertResponse(response, label);
  }

  async function fetchAllRuns(repo) {
    const seen = new Set();
    const runs = [];
    let totalCount = null;
    for (let page = 1; page <= maxPageCount; page += 1) {
      const url = buildRunsUrl({ apiBase: base, repo, since: win.since, until: win.until, page, perPage: pageSize });
      const data = await requestJson(url, 'runs');
      if (!data || !Array.isArray(data.workflow_runs) || !Number.isInteger(data.total_count) || data.total_count < 0) {
        throw new CiMetricsError('runs-malformed');
      }
      if (totalCount === null) totalCount = data.total_count;
      else if (data.total_count !== totalCount) {
        // The window can end at "now", so GitHub may count new boundary-second
        // runs between pages. A total_count that moves mid-pagination means the
        // collected set is not a consistent snapshot: never mark it complete.
        throw new CiMetricsError('runs-truncated', { expected: data.total_count, got: runs.length });
      }
      const before = runs.length;
      for (const run of data.workflow_runs) {
        if (!isPlainObject(run)) throw new CiMetricsError('runs-malformed');
        if (run.id !== undefined) {
          if (seen.has(run.id)) continue;
          seen.add(run.id);
        }
        runs.push(run);
      }
      if (data.workflow_runs.length === 0) break;
      // A page that adds nothing new (e.g. an API ignoring ?page) must not spin
      // to maxPages; treat it as a short result and fail closed below.
      if (runs.length === before) break;
      // Do not stop on runs.length >= totalCount: that count was reported by an
      // earlier page. Only a short/empty page (or no progress) ends the list; a
      // full page is always followed by the next page, whose total_count is
      // re-checked above.
      if (data.workflow_runs.length < pageSize) break;
    }
    if (totalCount === null) totalCount = 0;
    if (runs.length < totalCount) {
      throw new CiMetricsError('runs-truncated', { expected: totalCount, got: runs.length });
    }
    return runs;
  }

  async function fetchJobsForRun(repo, run) {
    if (!isPlainObject(run) || !Number.isFinite(Number(run.id))) throw new CiMetricsError('jobs-malformed');
    const runId = Number(run.id);
    const attempt = Number.isInteger(run.run_attempt) && run.run_attempt > 0 ? run.run_attempt : 1;
    const seen = new Set();
    const jobs = [];
    let totalCount = null;
    for (let page = 1; page <= maxPageCount; page += 1) {
      const url = buildJobsUrl({ apiBase: base, repo, runId, attempt, page, perPage: pageSize });
      const data = await requestJson(url, 'jobs');
      if (!data || !Array.isArray(data.jobs) || !Number.isInteger(data.total_count) || data.total_count < 0) {
        throw new CiMetricsError('jobs-malformed');
      }
      if (totalCount === null) totalCount = data.total_count;
      else if (data.total_count !== totalCount) {
        throw new CiMetricsError('jobs-truncated', { expected: data.total_count, got: jobs.length });
      }
      const before = jobs.length;
      for (const job of data.jobs) {
        if (!isPlainObject(job)) throw new CiMetricsError('jobs-malformed');
        if (job.id !== undefined) {
          if (seen.has(job.id)) continue;
          seen.add(job.id);
        }
        jobs.push(job);
      }
      if (data.jobs.length === 0) break;
      if (jobs.length === before) break;
      if (data.jobs.length < pageSize) break;
    }
    if (totalCount === null) totalCount = 0;
    if (jobs.length < totalCount) {
      throw new CiMetricsError('jobs-truncated', { expected: totalCount, got: jobs.length });
    }
    return jobs;
  }

  async function fetchAllJobs(repo, runs) {
    const jobs = [];
    const errors = [];
    if (!includeJobs || runs.length === 0) return { jobs, errors };
    let next = 0;
    let stopped = false;
    const worker = async () => {
      while (!stopped) {
        const index = next;
        next += 1;
        if (index >= runs.length) return;
        const run = runs[index];
        try {
          const runJobs = await fetchJobsForRun(repo, run);
          for (const job of runJobs) jobs.push(job);
        } catch (error) {
          errors.push({ ...errorRecord(error), runId: Number.isFinite(Number(run?.id)) ? Number(run.id) : null });
          stopped = true;
          return;
        }
      }
    };
    const workerCount = Math.min(limit, runs.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return { jobs, errors };
  }

  const entries = [];
  for (const spec of repoSpecs) {
    const errors = [];
    let runs = null;
    let jobs = [];
    let metrics = null;
    let complete = false;
    try {
      runs = await fetchAllRuns(spec.repo);
    } catch (error) {
      errors.push({ stage: 'runs', ...errorRecord(error) });
    }
    if (runs !== null) {
      if (includeJobs) {
        const result = await fetchAllJobs(spec.repo, runs);
        jobs = result.jobs;
        for (const error of result.errors) errors.push({ stage: 'jobs', ...error });
      }
      metrics = summarizeRepoMetrics({ runs, jobs, includeJobs, until: win.untilMs });
      complete = errors.length === 0;
    }
    entries.push({ repo: spec.repo, role: spec.role, complete, errors, metrics });
  }

  const errors = [];
  for (const entry of entries) {
    for (const error of entry.errors) errors.push({ repo: entry.repo, ...error });
  }
  const snapshot = {
    schema: SNAPSHOT_SCHEMA,
    kind: 'ci-metrics',
    generatedAt: new Date(nowMs).toISOString(),
    window: { since: win.since, until: win.until, hours: win.hours },
    options: { includeJobs, perPage: pageSize, maxConcurrency: limit, delayMs: paceMs },
    complete: entries.length > 0 && entries.every((entry) => entry.complete === true),
    errors,
    repos: entries,
    roles: summarizeRoles(entries),
  };
  return snapshot;
}

// ---------------------------------------------------------------------------
// Compare
// ---------------------------------------------------------------------------

const METRIC_DEFS = Object.freeze([
  ['runCount', 'runs', 'runs.total'],
  ['successCount', 'runs', 'runs.success'],
  ['failureCount', 'runs', 'runs.failures'],
  ['cancelledCount', 'runs', 'runs.cancelled'],
  ['skippedCount', 'runs', 'runs.skipped'],
  ['inProgressRuns', 'runs', 'runs.inProgress'],
  ['queuedRuns', 'runs', 'runs.queued'],
  ['runConcurrencyMax', 'runs', 'runConcurrency.max'],
  ['runQueueLatencyP50Seconds', 'seconds', 'runQueueLatencySeconds.p50'],
  ['runQueueLatencyP95Seconds', 'seconds', 'runQueueLatencySeconds.p95'],
  ['jobCount', 'jobs', 'jobs.total'],
  ['jobFailureCount', 'jobs', 'jobs.failures'],
  ['jobCancelledCount', 'jobs', 'jobs.cancelled'],
  ['inProgressJobs', 'jobs', 'jobs.inProgress'],
  ['queuedJobs', 'jobs', 'jobs.queued'],
  ['wallRunnerMinutes', 'minutes', 'wallRunnerMinutes'],
  ['jobConcurrencyMax', 'jobs', 'jobConcurrency.max'],
  ['queueLatencyP50Seconds', 'seconds', 'queueLatencySeconds.p50'],
  ['queueLatencyP95Seconds', 'seconds', 'queueLatencySeconds.p95'],
  ['queueLatencyMaxSeconds', 'seconds', 'queueLatencySeconds.max'],
]);

function atPath(value, dotPath) {
  let current = value;
  for (const key of dotPath.split('.')) {
    if (current == null || typeof current !== 'object') return null;
    current = current[key];
  }
  return current;
}

function buildDelta(baselineValue, afterValue, unit) {
  const before = typeof baselineValue === 'number' && Number.isFinite(baselineValue) ? baselineValue : null;
  const after = typeof afterValue === 'number' && Number.isFinite(afterValue) ? afterValue : null;
  if (before === null || after === null) {
    return { baseline: before, after, delta: null, reductionPct: null, unit, available: false };
  }
  return {
    baseline: before,
    after,
    delta: round3(after - before),
    reductionPct: before > 0 ? round3(((before - after) / before) * 100) : null,
    unit,
    available: true,
  };
}

/** Compare two metrics objects (repo or aggregated). reductionPct is null when baseline <= 0. */
export function compareMetricObjects(baselineMetrics, afterMetrics) {
  const out = {};
  for (const [key, unit, dotPath] of METRIC_DEFS) {
    out[key] = buildDelta(atPath(baselineMetrics, dotPath), atPath(afterMetrics, dotPath), unit);
  }
  return out;
}

function buildWorkflowComparison(beforeRuns, afterRuns) {
  const before = beforeRuns?.byWorkflow || {};
  const after = afterRuns?.byWorkflow || {};
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].map((name) => {
    const b = before[name] || {};
    const a = after[name] || {};
    const baselineRuns = finiteNumber(b.total);
    const afterRunsCount = finiteNumber(a.total);
    return {
      workflow: name,
      baselineRuns,
      afterRuns: afterRunsCount,
      deltaRuns: afterRunsCount - baselineRuns,
      baselineFailures: finiteNumber(b.failures),
      afterFailures: finiteNumber(a.failures),
      runReductionPct: baselineRuns > 0 ? round3(((baselineRuns - afterRunsCount) / baselineRuns) * 100) : null,
    };
  }).sort((a, b) => b.baselineRuns - a.baselineRuns || a.workflow.localeCompare(b.workflow));
}

/**
 * Compare two complete snapshots (same repo set and roles, same job-collection
 * mode). Returns {schema, ok:true, ...} or a structured {ok:false, error:{code}}.
 * All reductions are MEASURED; no target verdict is encoded here.
 */
export function compareSnapshots(baseline, after, { now = Date.now() } = {}) {
  const nowMs = toMs(typeof now === 'function' ? now() : now);
  const generatedAt = new Date(nowMs == null ? Date.now() : nowMs).toISOString();
  const failure = (code, extra = {}) => ({
    schema: COMPARISON_SCHEMA,
    ok: false,
    generatedAt,
    error: { code, ...extra },
  });

  const snapshots = { baseline, after };
  for (const label of ['baseline', 'after']) {
    const snapshot = snapshots[label];
    if (!isPlainObject(snapshot) || snapshot.schema !== SNAPSHOT_SCHEMA || !Array.isArray(snapshot.repos)) {
      return failure(`invalid-${label}-snapshot`);
    }
    if (snapshot.complete !== true) return failure(`${label}-incomplete`);
  }
  if ((baseline.options?.includeJobs === false) !== (after.options?.includeJobs === false)) {
    return failure('job-collection-mismatch');
  }

  const maps = { baseline: new Map(), after: new Map() };
  for (const label of ['baseline', 'after']) {
    for (const entry of snapshots[label].repos) {
      if (!isPlainObject(entry) || typeof entry.repo !== 'string' || !ROLES.includes(entry.role)
        || !isPlainObject(entry.metrics)) {
        return failure(`invalid-${label}-snapshot`);
      }
      if (entry.complete !== true || (Array.isArray(entry.errors) && entry.errors.length > 0)) {
        return failure(`${label}-incomplete`, { repo: entry.repo });
      }
      if (maps[label].has(entry.repo)) return failure(`invalid-${label}-snapshot`);
      maps[label].set(entry.repo, entry);
    }
  }

  const onlyInBaseline = [...maps.baseline.keys()].filter((repo) => !maps.after.has(repo));
  const onlyInAfter = [...maps.after.keys()].filter((repo) => !maps.baseline.has(repo));
  if (onlyInBaseline.length > 0 || onlyInAfter.length > 0) {
    return failure('repo-set-mismatch', { onlyInBaseline, onlyInAfter });
  }
  for (const repo of maps.baseline.keys()) {
    if (maps.baseline.get(repo).role !== maps.after.get(repo).role) {
      return failure('repo-role-mismatch', { repo });
    }
  }

  const warnings = [];
  const baselineWindow = baseline.window || {};
  const afterWindow = after.window || {};
  const baselineHours = typeof baselineWindow.hours === 'number' ? baselineWindow.hours : null;
  const afterHours = typeof afterWindow.hours === 'number' ? afterWindow.hours : null;
  if (baselineHours !== null && afterHours !== null && Math.abs(baselineHours - afterHours) > 0.01) {
    warnings.push('window-duration-mismatch');
  }
  const baselineSinceMs = toMs(baselineWindow.since);
  const baselineUntilMs = toMs(baselineWindow.until);
  const afterSinceMs = toMs(afterWindow.since);
  if (afterSinceMs != null && baselineUntilMs != null && afterSinceMs < baselineUntilMs) {
    warnings.push('windows-overlap');
  }
  if (afterSinceMs != null && baselineSinceMs != null && afterSinceMs <= baselineSinceMs) {
    warnings.push('after-window-not-later');
  }

  const roles = {};
  const baselineEntries = [...maps.baseline.values()];
  const afterEntries = [...maps.after.values()];
  for (const role of ROLES) {
    const beforeEntries = baselineEntries.filter((entry) => entry.role === role);
    if (beforeEntries.length === 0) continue;
    const afterRoleEntries = afterEntries.filter((entry) => entry.role === role);
    const beforeAggregate = aggregateMetrics(beforeEntries.map((entry) => entry.metrics));
    const afterAggregate = aggregateMetrics(afterRoleEntries.map((entry) => entry.metrics));
    roles[role] = {
      repoCount: beforeEntries.length,
      metrics: compareMetricObjects(beforeAggregate, afterAggregate),
      workflows: buildWorkflowComparison(beforeAggregate.runs, afterAggregate.runs),
    };
  }

  const repos = baselineEntries.map((entry) => ({
    repo: entry.repo,
    role: entry.role,
    metrics: compareMetricObjects(entry.metrics, maps.after.get(entry.repo).metrics),
  }));

  return {
    schema: COMPARISON_SCHEMA,
    ok: true,
    generatedAt,
    windows: {
      baseline: baseline.window || null,
      after: after.window || null,
    },
    warnings,
    roles,
    repos,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export const USAGE = `shall CI metrics — read-only baseline/after collector

Usage:
  node scripts/ci/ci-metrics.mjs collect [options]
  node scripts/ci/ci-metrics.mjs compare --baseline <snapshot.json> --after <snapshot.json> [--out <comparison.json>]
  node scripts/ci/ci-metrics.mjs help

collect options:
  --repo owner/name         Repository to measure (repeatable; role primary).
                            Default: env SHALL_METRICS_REPOS (comma list or JSON array of
                            strings / {repo, role}) or a local config file.
  --config <path>           Local JSON config (--config | SHALL_METRICS_CONFIG |
                            <git-dir>/shall-metrics-config.json). Never commit it.
  --hours <n>               Window ending now (default 48). Alternative to --since/--until.
  --since <iso> --until <iso>  Explicit UTC window (both required).
  --no-jobs                 Skip job metadata. Runner minutes, queue latency and job
                            concurrency become null (runs-only snapshot).
  --out <path>              Also write the JSON snapshot to a file.
  --api-base <url>          GitHub API base (default env GITHUB_API_URL or https://api.github.com).
  --concurrency <1|2>       Maximum in-flight GET requests (default/cap 2).
  --delay-ms <n>            Pause after each GET for rate-limit friendliness (default 100).
  --help                    Show this text.

compare options:
  --baseline <path>         Complete snapshot collected for the baseline window.
  --after <path>            Complete snapshot collected for a comparable after window.
  --out <path>              Also write the JSON comparison to a file.

Auth: GITHUB_TOKEN or GH_TOKEN is read from the environment and sent only as a
Bearer header. It is never printed or written. Only GET requests are issued.
Exit codes: 0 ok, 1 collection incomplete / IO failure, 2 usage or invalid input.
`;

export function parseCliArgs(argv = []) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    let name;
    let value;
    if (eq > 0) {
      name = token.slice(2, eq);
      value = token.slice(eq + 1);
    } else {
      name = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        value = next;
        i += 1;
      } else {
        value = true;
      }
    }
    if (name === 'repo') {
      if (!Array.isArray(flags.repo)) flags.repo = [];
      if (value !== true) flags.repo.push(...String(value).split(',').map((part) => part.trim()).filter(Boolean));
      continue;
    }
    flags[name] = value;
  }
  return { command: positional[0] || '', positional, flags };
}

function writeJsonFile(outPath, value) {
  const absolute = path.resolve(String(outPath));
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, `${JSON.stringify(value, null, 2)}\n`);
}

function readJsonFile(filePath) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(String(filePath), 'utf8')) };
  } catch {
    return { ok: false };
  }
}

function resolveNowMs(now) {
  const value = typeof now === 'function' ? now() : now;
  return toMs(value === undefined ? Date.now() : value);
}

/**
 * CLI entry. Injectable deps: env, now, request, fetchImpl, sleep, cwd, stdout,
 * stderr. Tests can pass `request` to avoid the network entirely.
 */
export async function runCiMetricsCli(argv = [], deps = {}) {
  const env = deps.env || process.env;
  const stdout = deps.stdout || ((line) => process.stdout.write(line));
  const stderr = deps.stderr || ((line) => process.stderr.write(line));
  const cwd = deps.cwd || process.cwd();
  const { command, flags } = parseCliArgs(argv);
  const emit = (value) => stdout(`${JSON.stringify(value)}\n`);
  const fail = (code, extra = {}, exitCode = 2) => {
    emit({ ok: false, error: { code, ...extra } });
    return exitCode;
  };

  if (!command || command === 'help' || flags.help === true) {
    stdout(USAGE);
    return 0;
  }

  const nowMs = resolveNowMs(deps.now);

  try {
    if (command === 'collect') {
      let repos = null;
      let source = 'cli';
      if (Array.isArray(flags.repo) && flags.repo.length > 0) {
        repos = normalizeRepos(flags.repo);
        if (!repos) return fail('invalid-repos');
      } else {
        const configPath = (typeof flags.config === 'string' && flags.config)
          || env.SHALL_METRICS_CONFIG
          || defaultMetricsConfigPath(cwd);
        const resolved = resolveConfiguredRepos({ env, configPath });
        if (resolved.error) return fail(resolved.error);
        repos = resolved.repos;
        source = resolved.source;
      }
      if (!repos || repos.length === 0) {
        return fail('no-repos', {
          hint: 'pass --repo owner/name, set SHALL_METRICS_REPOS, or write a local config file',
        });
      }
      if (nowMs == null) return fail('invalid-now');
      const win = resolveWindow({
        since: flags.since,
        until: flags.until,
        hours: flags.hours,
        now: nowMs,
      });
      if (win.error) return fail(win.error);
      let concurrency = DEFAULTS.maxConcurrency;
      if (flags.concurrency !== undefined) {
        const parsed = Number(flags.concurrency);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > DEFAULTS.maxConcurrency) {
          return fail('invalid-concurrency');
        }
        concurrency = parsed;
      }
      let delayMs = DEFAULTS.delayMs;
      if (flags['delay-ms'] !== undefined) {
        const parsed = Number(flags['delay-ms']);
        if (!Number.isFinite(parsed) || parsed < 0) return fail('invalid-delay-ms');
        delayMs = parsed;
      }
      const includeJobs = flags['no-jobs'] !== true;
      const token = env.GITHUB_TOKEN || env.GH_TOKEN || '';
      if (!deps.request && !token) return fail('missing-token');
      const apiBase = cleanApiBase(flags['api-base'] || env.GITHUB_API_URL || DEFAULTS.apiBase);
      const request = deps.request || createGitHubRequest({
        token,
        apiBase,
        fetchImpl: deps.fetchImpl || globalThis.fetch,
        sleep: deps.sleep,
      });
      let snapshot;
      try {
        snapshot = await collectSnapshot({
          repos,
          since: win.since,
          until: win.until,
          request,
          apiBase,
          includeJobs,
          concurrency,
          delayMs,
          sleep: deps.sleep,
          now: nowMs,
        });
      } catch (error) {
        return fail(error?.code || 'collect-failed', {}, 1);
      }
      snapshot.source = source;
      if (flags.out !== undefined) {
        if (flags.out === true) return fail('missing-out-path');
        try {
          writeJsonFile(flags.out, snapshot);
        } catch {
          return fail('out-write-failed', {}, 1);
        }
      }
      emit(snapshot);
      if (!snapshot.complete) {
        const codes = [...new Set(snapshot.errors.map((error) => error.code))].join(', ');
        stderr(`ci-metrics: snapshot incomplete (${codes}); do not use it for comparisons\n`);
        return 1;
      }
      return 0;
    }

    if (command === 'compare') {
      if (typeof flags.baseline !== 'string' || typeof flags.after !== 'string') {
        return fail('missing-compare-inputs');
      }
      const baselineRead = readJsonFile(flags.baseline);
      if (!baselineRead.ok) return fail('invalid-baseline-file');
      const afterRead = readJsonFile(flags.after);
      if (!afterRead.ok) return fail('invalid-after-file');
      if (nowMs == null) return fail('invalid-now');
      const comparison = compareSnapshots(baselineRead.value, afterRead.value, { now: nowMs });
      if (comparison.ok !== true) {
        emit(comparison);
        return 2;
      }
      if (flags.out !== undefined) {
        if (flags.out === true) return fail('missing-out-path');
        try {
          writeJsonFile(flags.out, comparison);
        } catch {
          return fail('out-write-failed', {}, 1);
        }
      }
      emit(comparison);
      return 0;
    }

    return fail('unknown-command');
  } catch (error) {
    return fail(typeof error?.code === 'string' ? error.code : 'unexpected-error', {}, 1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCiMetricsCli(process.argv.slice(2));
}
