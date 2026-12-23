#!/usr/bin/env node
// Local, read-only capacity metadata collector. It is the ONLY script here
// that speaks to other repositories, and it issues GET requests only against
// the GitHub Actions runs endpoints configured in a LOCAL, GITIGNORED config.
//
// Config (never committed):
//   default:  <git-dir>/shall-capacity-config.json
//   env:      SHALL_CAPACITY_CONFIG=<path>
//   or env:   SHALL_CAPACITY_REPOS='owner/repo,owner/other'  |  JSON array
//             SHALL_CAPACITY_PRIORITY_REPOS='owner/repo' (comma list or JSON)
//   config:   { "repos": ["owner/repo", { "repo": "owner/other", "priority": true }],
//               "priorityRepos": ["owner/repo"] }
// No repository names are hardcoded. Missing/invalid config or token produces
// an explicit unknown snapshot (never a guess); capacity-gate then defers.
// Errors are redacted to HTTP status codes / fixed strings; tokens and
// response bodies are never printed or stored.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGitDir } from './capacity-gate.mjs';

export const SNAPSHOT_SCHEMA = 'shall.capacity-snapshot.v1';
export const COLLECTOR_DEFAULTS = Object.freeze({ apiBase: 'https://api.github.com', queuedStatuses: ['queued', 'requested', 'waiting', 'pending'] });

const REPO_RE = /^[^\s/]+\/[^\s/]+$/;

export function defaultCapacityConfigPath(cwd = process.cwd()) {
  return path.join(resolveGitDir(cwd), 'shall-capacity-config.json');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function splitList(value) {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  const text = String(value).trim();
  if (!text) return [];
  if (text.startsWith('[')) {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('repo list JSON must be an array');
    return parsed.map((v) => (typeof v === 'string' ? v.trim() : v)).filter(Boolean);
  }
  return text.split(',').map((v) => v.trim()).filter(Boolean);
}

/** Normalize strings/objects to [{repo, priority}]. Returns null when invalid. */
export function normalizeRepos(list, priorityNames = []) {
  if (!Array.isArray(list)) return null;
  const priority = new Set();
  try {
    for (const raw of splitList(priorityNames)) {
      if (typeof raw !== 'string' || !REPO_RE.test(raw)) return null;
      priority.add(raw);
    }
  } catch {
    return null;
  }
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    let repo;
    let itemPriority = false;
    if (typeof raw === 'string') repo = raw.trim();
    else if (isPlainObject(raw) && typeof raw.repo === 'string') {
      repo = raw.repo.trim();
      itemPriority = raw.priority === true;
    } else return null;
    if (!REPO_RE.test(repo)) return null;
    if (seen.has(repo)) continue;
    seen.add(repo);
    out.push({ repo, priority: itemPriority || priority.has(repo) });
  }
  return out;
}

export function reposFromConfig(config) {
  if (Array.isArray(config)) return normalizeRepos(config, []);
  if (!isPlainObject(config)) return null;
  if (!Array.isArray(config.repos)) return null;
  return normalizeRepos(config.repos, config.priorityRepos || []);
}

/**
 * Resolve repo list from env first, then the local config file.
 * Returns { repos, source, error }. error is a fixed code, never raw content.
 */
export function resolveConfiguredRepos({ env = {}, configPath } = {}) {
  const envRepos = env.SHALL_CAPACITY_REPOS;
  if (envRepos !== undefined && String(envRepos).trim() !== '') {
    try {
      const parsed = String(envRepos).trim().startsWith('[') ? JSON.parse(String(envRepos)) : splitList(envRepos);
      const repos = normalizeRepos(parsed, env.SHALL_CAPACITY_PRIORITY_REPOS || []);
      if (!repos) return { repos: [], source: 'env', error: 'invalid-env-repos' };
      return { repos, source: 'env', error: null };
    } catch {
      return { repos: [], source: 'env', error: 'invalid-env-repos' };
    }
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

/** Pure snapshot builder. `unknownReason` marks the whole snapshot unknown. */
export function buildCapacitySnapshot({ checkedAt = new Date().toISOString(), entries = [], unknownReason = null } = {}) {
  const repos = (Array.isArray(entries) ? entries : []).map((entry) => {
    const known = entry.known !== false
      && Number.isInteger(entry.in_progress) && entry.in_progress >= 0
      && Number.isInteger(entry.queued) && entry.queued >= 0;
    return {
      repo: entry.repo,
      priority: entry.priority === true,
      known,
      queued: known ? entry.queued : null,
      in_progress: known ? entry.in_progress : null,
      ...(entry.error ? { error: String(entry.error).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 60) } : {}),
    };
  });
  const snapshot = { schema: SNAPSHOT_SCHEMA, checkedAt, complete: repos.length > 0 && repos.every((r) => r.known), repos };
  if (unknownReason) {
    snapshot.unknown = true;
    snapshot.reason = String(unknownReason).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 60);
  }
  return snapshot;
}

export function createReadOnlyRequest({ token, apiBase = COLLECTOR_DEFAULTS.apiBase, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');
  const base = String(apiBase).replace(/\/+$/, '');
  return async function request({ method = 'GET', url }) {
    if (method !== 'GET') throw new Error('capacity collector is read-only');
    const target = /^https?:\/\//i.test(url) ? url : `${base}${url}`;
    const response = await fetchImpl(target, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'shall-capacity-metadata',
      },
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    return { status: response.status, data };
  };
}

async function countRuns(request, repo, status, apiBase) {
  const url = `${apiBase}/repos/${repo}/actions/runs?status=${encodeURIComponent(status)}&per_page=1`;
  let response;
  try {
    response = await request({ method: 'GET', url });
  } catch (error) {
    throw Object.assign(new Error('request-failed'), { status: 0 });
  }
  if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300) {
    throw Object.assign(new Error('http-error'), { status: Number.isInteger(response?.status) ? response.status : 0 });
  }
  const count = response.data?.total_count;
  if (!Number.isInteger(count) || count < 0) throw Object.assign(new Error('malformed-response'), { status: 0 });
  return count;
}

/**
 * Read-only collector with an injectable request: request({method:'GET', url})
 * -> {status, data}. Only GETs are ever issued. Failed repos surface as
 * known:false with a redacted error code.
 */
export async function collectCapacitySnapshot({
  repos,
  token,
  request,
  now = Date.now(),
  apiBase = COLLECTOR_DEFAULTS.apiBase,
  fetchImpl,
} = {}) {
  const checkedAt = new Date(now).toISOString();
  if (!Array.isArray(repos) || repos.length === 0) {
    return buildCapacitySnapshot({ checkedAt, entries: [], unknownReason: 'no-capacity-repos' });
  }
  if (!token) return buildCapacitySnapshot({ checkedAt, entries: [], unknownReason: 'missing-token' });
  const req = request || createReadOnlyRequest({ token, apiBase, fetchImpl });
  const entries = [];
  for (const spec of repos) {
    if (!spec || typeof spec.repo !== 'string' || !REPO_RE.test(spec.repo)) {
      entries.push({ repo: typeof spec?.repo === 'string' ? spec.repo : 'invalid', priority: spec?.priority === true, known: false, error: 'invalid-repo' });
      continue;
    }
    try {
      const inProgress = await countRuns(req, spec.repo, 'in_progress', apiBase);
      let queued = 0;
      for (const status of COLLECTOR_DEFAULTS.queuedStatuses) queued += await countRuns(req, spec.repo, status, apiBase);
      entries.push({ repo: spec.repo, priority: spec.priority === true, known: true, in_progress: inProgress, queued });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 0;
      entries.push({
        repo: spec.repo,
        priority: spec.priority === true,
        known: false,
        error: status > 0 ? `http-${status}` : 'request-failed',
      });
    }
  }
  return buildCapacitySnapshot({ checkedAt, entries });
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 0) { out[arg.slice(2, eq)] = arg.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { out[arg.slice(2)] = next; i += 1; }
    else out[arg.slice(2)] = true;
  }
  return out;
}

function writeSnapshot(outPath, snapshot) {
  if (!outPath) return;
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`);
}

/**
 * CLI entry: deps.env, deps.now, deps.request, deps.fetchImpl, deps.cwd,
 * deps.stdout, deps.stderr. Writes the snapshot (stdout + --out) and returns 0
 * whenever a snapshot was produced (even an unknown one: capacity-gate defers).
 */
export async function runReadCapacityCli(argv = [], deps = {}) {
  const env = deps.env || process.env;
  const args = parseCliArgs(argv);
  const stdout = deps.stdout || ((line) => process.stdout.write(line));
  const stderr = deps.stderr || ((line) => process.stderr.write(line));
  const cwd = deps.cwd || process.cwd();
  const now = args.now
    ? (/^\d+$/.test(String(args.now)) ? Number(args.now) : Date.parse(String(args.now)))
    : (typeof deps.now === 'function' ? deps.now() : (deps.now || Date.now()));
  if (!Number.isFinite(now)) {
    stdout(`${JSON.stringify({ ok: false, error: { code: 'invalid-now' } })}\n`);
    return 1;
  }
  const configPath = args.config || env.SHALL_CAPACITY_CONFIG || defaultCapacityConfigPath(cwd);
  const outPath = args.out || env.SHALL_CAPACITY_OUT || path.join(resolveGitDir(cwd), 'shall-capacity-snapshot.json');
  const apiBase = String(args['api-base'] || env.GITHUB_API_URL || COLLECTOR_DEFAULTS.apiBase).replace(/\/+$/, '');
  const checkedAt = new Date(now).toISOString();
  const resolved = resolveConfiguredRepos({ env, configPath });
  const token = env.GITHUB_TOKEN || env.GH_TOKEN || '';
  let snapshot;
  if (resolved.error) {
    snapshot = buildCapacitySnapshot({ checkedAt, entries: [], unknownReason: resolved.error });
  } else if (resolved.repos.length === 0) {
    snapshot = buildCapacitySnapshot({ checkedAt, entries: [], unknownReason: resolved.source === 'none' ? 'no-capacity-config' : 'no-capacity-repos' });
  } else if (!token) {
    snapshot = buildCapacitySnapshot({ checkedAt, entries: [], unknownReason: 'missing-token' });
  } else {
    try {
      snapshot = await collectCapacitySnapshot({
        repos: resolved.repos,
        token,
        request: deps.request,
        now,
        apiBase,
        fetchImpl: deps.fetchImpl,
      });
    } catch {
      snapshot = buildCapacitySnapshot({ checkedAt, entries: [], unknownReason: 'collector-error' });
    }
  }
  try {
    writeSnapshot(outPath, snapshot);
  } catch {
    stdout(`${JSON.stringify({ ok: false, error: { code: 'snapshot-write-failed' } })}\n`);
    return 1;
  }
  stdout(`${JSON.stringify(snapshot)}\n`);
  if (snapshot.unknown) stderr(`capacity snapshot unknown: ${snapshot.reason}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runReadCapacityCli(process.argv.slice(2));
}
