#!/usr/bin/env node
// Pure, local, read-only capacity admission decision for the PR train.
// Input is a local snapshot JSON (never network):
//   { checkedAt, repos: [{ repo, priority?, queued, in_progress, known? }] }
// Unknown / missing / malformed / empty / stale metadata always defers.
// A priority repository that is busy or unknown always defers. Shared capacity
// is "tight" once total active >= maxJobs or in-progress >= maxInProgress.
//
// CLI exit codes: 0 = allow, 2 = defer, 1 = usage/configuration error.
// stdout is always a single decision JSON object; no network module is loaded.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CAPACITY_SCHEMA = 'shall.capacity-decision.v1';
export const CAPACITY_DEFAULTS = Object.freeze({
  maxJobs: 8,
  maxInProgress: 4,
  maxSnapshotAgeMs: 15 * 60_000,
  maxFutureSkewMs: 5 * 60_000,
});
export const CAPACITY_EXIT = Object.freeze({ allow: 0, defer: 2, error: 1 });

export function resolveGitDir(cwd = process.cwd()) {
  try {
    const out = execFileSync('git', ['rev-parse', '--git-dir'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out) return path.resolve(cwd, out);
  } catch {
    // fall through to the conventional location
  }
  return path.join(cwd, '.git');
}

export function defaultCapacitySnapshotPath(cwd = process.cwd()) {
  return path.join(resolveGitDir(cwd), 'shall-capacity-snapshot.json');
}

function normalizeThreshold(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error('capacity threshold must be a non-negative number');
  return n;
}

/** Pure decision: snapshot -> {decision, reason, ...}. Never throws for bad input. */
export function evaluateCapacity(snapshot, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  let maxJobs;
  let maxInProgress;
  let maxSnapshotAgeMs;
  try {
    maxJobs = normalizeThreshold(options.maxJobs, CAPACITY_DEFAULTS.maxJobs);
    maxInProgress = normalizeThreshold(options.maxInProgress, CAPACITY_DEFAULTS.maxInProgress);
    maxSnapshotAgeMs = normalizeThreshold(options.maxSnapshotAgeMs, CAPACITY_DEFAULTS.maxSnapshotAgeMs);
  } catch (error) {
    // Invalid configuration is a caller error, not a snapshot verdict.
    throw error;
  }
  const thresholds = { maxJobs, maxInProgress, maxSnapshotAgeMs };
  const base = {
    schema: CAPACITY_SCHEMA,
    checkedAt: null,
    evaluatedAt: new Date(now).toISOString(),
    reason: '',
    detail: null,
    blockers: [],
    totals: { repos: 0, queued: 0, inProgress: 0, active: 0 },
    thresholds,
  };
  const defer = (reason, extra = {}) => ({ decision: 'defer', ...base, reason, ...extra });
  const allow = (reason, extra = {}) => ({ decision: 'allow', ...base, reason, ...extra });

  if (snapshot === undefined || snapshot === null) return defer('snapshot-missing', { detail: 'no capacity snapshot supplied' });
  if (typeof snapshot !== 'object' || Array.isArray(snapshot)) return defer('snapshot-malformed', { detail: 'snapshot must be an object' });

  let checkedMs = NaN;
  if (typeof snapshot.checkedAt === 'number') checkedMs = snapshot.checkedAt;
  else if (typeof snapshot.checkedAt === 'string' && snapshot.checkedAt.trim()) checkedMs = Date.parse(snapshot.checkedAt);
  if (!Number.isFinite(checkedMs)) return defer('snapshot-malformed', { detail: 'checkedAt must be an ISO timestamp or epoch milliseconds' });
  const checkedAt = new Date(checkedMs).toISOString();
  Object.assign(base, { checkedAt });

  if (snapshot.unknown === true) return defer('snapshot-unknown', { detail: 'collector could not establish capacity metadata' });
  if (!Array.isArray(snapshot.repos)) return defer('snapshot-malformed', { detail: 'repos must be an array' });
  if (snapshot.repos.length === 0) return defer('snapshot-empty', { detail: 'no repositories in snapshot' });

  if (checkedMs - now > CAPACITY_DEFAULTS.maxFutureSkewMs) return defer('snapshot-clock-skew', { detail: 'checkedAt is in the future' });
  if (now - checkedMs > maxSnapshotAgeMs) return defer('snapshot-stale', { detail: 'capacity snapshot is older than the allowed age' });

  const entries = [];
  const seen = new Set();
  for (let i = 0; i < snapshot.repos.length; i += 1) {
    const raw = snapshot.repos[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return defer('snapshot-malformed', { detail: `repos[${i}] must be an object` });
    }
    if (typeof raw.repo !== 'string' || !/^[^\s/]+\/[^\s/]+$/.test(raw.repo)) {
      return defer('snapshot-malformed', { detail: `repos[${i}].repo must be owner/name` });
    }
    if (seen.has(raw.repo)) return defer('snapshot-malformed', { detail: `duplicate repository entry: ${raw.repo}` });
    seen.add(raw.repo);
    if (raw.priority !== undefined && typeof raw.priority !== 'boolean') {
      return defer('snapshot-malformed', { detail: `repos[${i}].priority must be boolean` });
    }
    if (raw.known !== undefined && typeof raw.known !== 'boolean') {
      return defer('snapshot-malformed', { detail: `repos[${i}].known must be boolean` });
    }
    const priority = raw.priority === true;
    if (raw.known === false) {
      entries.push({ repo: raw.repo, priority, known: false, queued: null, in_progress: null });
      continue;
    }
    const validCount = (value) => Number.isInteger(value) && value >= 0;
    if (!validCount(raw.queued) || !validCount(raw.in_progress)) {
      return defer('snapshot-malformed', { detail: `repos[${i}] needs non-negative integer queued/in_progress counts` });
    }
    entries.push({ repo: raw.repo, priority, known: true, queued: raw.queued, in_progress: raw.in_progress });
  }

  const totals = {
    repos: entries.length,
    queued: entries.reduce((sum, entry) => sum + (entry.queued || 0), 0),
    inProgress: entries.reduce((sum, entry) => sum + (entry.in_progress || 0), 0),
    active: 0,
  };
  totals.active = totals.queued + totals.inProgress;
  const payload = {
    schema: base.schema,
    checkedAt: base.checkedAt,
    evaluatedAt: base.evaluatedAt,
    totals,
    thresholds,
  };

  const unknownPriority = entries.filter((entry) => !entry.known && entry.priority);
  if (unknownPriority.length > 0) {
    return { decision: 'defer', ...payload, reason: 'priority-repo-unknown', blockers: unknownPriority, detail: 'priority repository status is unknown' };
  }
  const unknown = entries.filter((entry) => !entry.known);
  if (unknown.length > 0) {
    return { decision: 'defer', ...payload, reason: 'repo-status-unknown', blockers: unknown, detail: 'one or more repositories have unknown status' };
  }
  const busyPriority = entries.filter((entry) => entry.priority && entry.queued + entry.in_progress > 0);
  if (busyPriority.length > 0) {
    return { decision: 'defer', ...payload, reason: 'priority-repo-busy', blockers: busyPriority, detail: 'priority repository has queued or running work' };
  }
  if (totals.inProgress >= maxInProgress) {
    return { decision: 'defer', ...payload, reason: 'capacity-tight-running', blockers: entries.filter((e) => e.in_progress > 0), detail: 'shared in-progress capacity is tight' };
  }
  if (totals.active >= maxJobs) {
    return { decision: 'defer', ...payload, reason: 'capacity-tight-total', blockers: entries.filter((e) => e.queued + e.in_progress > 0), detail: 'shared queued+running capacity is tight' };
  }
  return allow('ok', payload);
}

function parseCliArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) { out[arg.slice(2, eq)] = arg.slice(eq + 1); continue; }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { out[arg.slice(2)] = next; i += 1; }
      else out[arg.slice(2)] = true;
    } else out._.push(arg);
  }
  return out;
}

function numberFrom(value, envValue) {
  const raw = value !== undefined ? value : envValue;
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error('invalid capacity threshold');
  return n;
}

/** CLI: reads a local snapshot, prints one decision JSON, never touches network. */
export function runCapacityCli(argv = [], deps = {}) {
  const env = deps.env || process.env;
  const stdout = deps.stdout || ((line) => process.stdout.write(line));
  const args = parseCliArgs(argv);
  try {
    const snapshotPath = args.snapshot || env.SHALL_CAPACITY_SNAPSHOT || defaultCapacitySnapshotPath(deps.cwd);
    const nowRaw = args.now;
    let now = Date.now();
    if (nowRaw !== undefined) {
      now = /^\d+$/.test(String(nowRaw)) ? Number(nowRaw) : Date.parse(String(nowRaw));
      if (!Number.isFinite(now)) throw new Error('--now must be ISO time or epoch ms');
    }
    const options = {
      now,
      maxJobs: numberFrom(args['max-jobs'], env.SHALL_CAPACITY_MAX_JOBS),
      maxInProgress: numberFrom(args['max-in-progress'], env.SHALL_CAPACITY_MAX_IN_PROGRESS),
      maxSnapshotAgeMs: (() => {
        const seconds = numberFrom(args['max-age-seconds'], env.SHALL_CAPACITY_MAX_AGE_SECONDS);
        return seconds === undefined ? undefined : seconds * 1000;
      })(),
    };
    let snapshot;
    if (!snapshotPath || !existsSync(snapshotPath)) {
      snapshot = undefined;
    } else {
      try {
        snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
      } catch {
        snapshot = { __malformed__: true };
      }
      if (snapshot && snapshot.__malformed__) snapshot = { checkedAt: new Date(now).toISOString(), repos: 'malformed-json' };
    }
    const decision = evaluateCapacity(snapshot, options);
    const text = `${JSON.stringify(decision)}\n`;
    stdout(text);
    if (args.out) {
      try {
        writeFileSync(String(args.out), `${JSON.stringify(decision, null, 2)}\n`);
      } catch {
        // stdout already carries the decision; a failed convenience write is not a gate bypass.
      }
    }
    return decision.decision === 'allow' ? CAPACITY_EXIT.allow : CAPACITY_EXIT.defer;
  } catch (error) {
    const payload = { schema: CAPACITY_SCHEMA, decision: 'defer', reason: 'configuration-error', detail: String(error?.message || 'invalid configuration').slice(0, 200) };
    stdout(`${JSON.stringify(payload)}\n`);
    return CAPACITY_EXIT.error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runCapacityCli(process.argv.slice(2));
}
