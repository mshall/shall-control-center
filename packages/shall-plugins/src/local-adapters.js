// shall-plugins / V6.5 — real, bounded, read-only local adapters.
//
// Seven local integrations from the V6.5 catalog: Git, Playwright, SQLite,
// Docker, Kubernetes, Blender, Ollama. Every action is a read. External
// binaries are invoked with execFile (no shell), with a timeout, a bounded
// output buffer, a sanitized environment and an explicit approved-root check.
// Missing tools produce `missing_tool` with an actionable remedy; missing
// context/configuration produces `configuration_required`.
//
// Live-verification status lives in catalog.js (entry.verification). Nothing in
// this file claims a live state at runtime.

import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
  AdapterError, ERROR_CODES, actionInput, defineAdapter, ok, fail, prepareParams, ADAPTER_API_VERSION,
} from './adapter-contract.js';
import { getCatalogEntry } from './catalog.js';

export const LOCAL_ADAPTER_VERSION = '6.5.0';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_MS = 60_000;

// ---------------------------------------------------------------------------
// File-system approvals and process helpers
// ---------------------------------------------------------------------------

const SENSITIVE_ENV = /(TOKEN|SECRET|PASSW|PASSWORD|API_KEY|APIKEY|CREDENTIAL|PRIVATE_KEY|SESSION)/i;

/** Minimal environment for local tools: never forward token/secret-like env vars. */
export function localToolEnv(extra = {}) {
  const clean = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || SENSITIVE_ENV.test(key)) continue;
    clean[key] = value;
  }
  return {
    ...clean,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
    ...extra,
  };
}

function realOrNull(p) {
  try { return realpathSync(p); } catch { return null; }
}

function isInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolve a target path and require it to live inside one of the approved
 * roots (after resolving symlinks). Throws policy_denied / invalid_request.
 */
export function assertApprovedPath(target, approvedRoots, { kind = 'path', mustExist = true, directory = false } = {}) {
  const roots = Array.isArray(approvedRoots) ? approvedRoots.filter((r) => typeof r === 'string' && r.length) : [];
  if (!roots.length) {
    throw new AdapterError(ERROR_CODES.POLICY_DENIED, `No approved directory covers this ${kind}.`, { remedy: 'Approve the specific directory/file in this workspace before running the tool.' });
  }
  if (typeof target !== 'string' || !target.trim() || target.includes('\0')) {
    throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `A valid ${kind} is required.`);
  }
  const abs = path.resolve(target);
  const real = realOrNull(abs);
  if (!real) {
    if (mustExist) throw new AdapterError(ERROR_CODES.NOT_FOUND, `The selected ${kind} does not exist.`, { remedy: 'Choose an existing file or directory.' });
    throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `The selected ${kind} cannot be resolved.`);
  }
  const realRoots = roots.map(realOrNull).filter(Boolean);
  const covered = realRoots.some((root) => isInside(root, real));
  if (!covered) {
    throw new AdapterError(ERROR_CODES.POLICY_DENIED, `The selected ${kind} is outside the approved directory for this workspace.`, { remedy: 'Approve the specific directory that contains it; paths are never followed outside an approval.' });
  }
  const st = statSync(real);
  if (directory && !st.isDirectory()) throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `The selected ${kind} is not a directory.`);
  return { abs: real, stat: st };
}

/** Locate an executable on PATH (or accept an explicit absolute path). */
export function findExecutable(nameOrPath) {
  if (typeof nameOrPath !== 'string' || !nameOrPath) return null;
  if (nameOrPath.includes(path.sep) || nameOrPath.startsWith('.')) {
    const abs = path.resolve(nameOrPath);
    try {
      const st = statSync(abs);
      if (st.isFile()) return abs;
    } catch { /* not found */ }
    return null;
  }
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, nameOrPath);
    try {
      const st = statSync(candidate);
      if (st.isFile()) return candidate;
    } catch { /* next */ }
  }
  return null;
}

function baseEnv() {
  return localToolEnv();
}

/**
 * Run a binary without a shell. Resolves with the raw result; spawn-level
 * failures (missing executable, timeout, output overflow) throw AdapterError.
 */
function runTool(bin, args, { signal, timeoutMs = DEFAULT_TIMEOUT_MS, cwd, env, maxBuffer = 1024 * 1024, label = path.basename(String(bin)) } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    let child;
    try {
      child = execFile(bin, args, {
        timeout: timeoutMs,
        maxBuffer,
        cwd,
        env: env ?? baseEnv(),
        encoding: 'utf8',
        windowsHide: true,
        signal,
      }, (error, stdout, stderr) => {
        if (!error) return finish({ ok: true, code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), signal: null });
        const code = typeof error.code === 'string' ? error.code : null;
        if (code === 'ENOENT' || code === 'EACCES' || code === 'EPERM') {
          return finish({ ok: false, spawnError: 'missing_tool', code, stdout: '', stderr: '' });
        }
        if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          return finish({ ok: false, spawnError: 'overflow', code, stdout: '', stderr: '' });
        }
        if (error.name === 'AbortError' || code === 'ABORT_ERR' || error.killed === true || error.signal === 'SIGTERM' || error.signal === 'SIGKILL') {
          return finish({ ok: false, spawnError: 'timeout', code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), signal: null });
        }
        return finish({ ok: false, code: typeof error.code === 'number' ? error.code : null, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), signal: error.signal ?? null });
      });
    } catch (error) {
      return finish({ ok: false, spawnError: error?.code === 'ENOENT' ? 'missing_tool' : 'spawn', code: error?.code ?? null, stdout: '', stderr: '' });
    }
    // If the caller's signal was already aborted, execFile reports AbortError.
    if (!child) finish({ ok: false, spawnError: 'spawn', stdout: '', stderr: '' });
  });
}

function spawnFailure(result, label, remedy, timeoutMs) {
  if (result.spawnError === 'missing_tool') {
    return new AdapterError(ERROR_CODES.MISSING_TOOL, `${label} executable was not found or is not executable.`, { remedy });
  }
  if (result.spawnError === 'overflow') {
    return new AdapterError(ERROR_CODES.INVALID_RESPONSE, `${label} output exceeded the bounded buffer.`, { remedy: 'Narrow the request or lower the limit.' });
  }
  if (result.spawnError === 'timeout') {
    return new AdapterError(ERROR_CODES.TIMEOUT, `${label} did not finish within ${timeoutMs} ms.`, { remedy: 'Retry with a smaller scope or a longer time budget.' });
  }
  return new AdapterError(ERROR_CODES.ADAPTER_ERROR, `${label} could not be started.`);
}

function firstLine(text, max = 240) {
  return String(text ?? '').split(/\r?\n/).map((s) => s.trim()).find(Boolean)?.slice(0, max) ?? '';
}

function boundedInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function bytesSlice(text, maxBytes) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return { text, truncated: false, bytes: buf.length };
  return { text: buf.subarray(0, maxBytes).toString('utf8'), truncated: true, bytes: buf.length };
}

function localFailure(error) {
  if (error instanceof AdapterError) return fail(error.code, error.message, { remedy: error.remedy, retryable: error.retryable, details: error.details });
  return fail(ERROR_CODES.ADAPTER_ERROR, 'The local adapter failed before completing the action.', { remedy: 'Check the tool version and approved target, then retry.' });
}

function localDisconnect() {
  return ok({
    disconnected: true,
    credentialsRemoved: false,
    externalRevocationRequired: false,
    note: 'Local adapters hold no stored provider credentials. Remove the approved directory/file or binary from the approval list to revoke local access.',
  });
}

function localAccounts() {
  return ok([{ id: 'local-device', kind: 'device', label: 'This device', connected: true, note: 'Local adapters run on this device only.' }]);
}

function describeLocal(id, actions, extra = {}) {
  const e = getCatalogEntry(id);
  return defineAdapter({
    id,
    apiVersion: ADAPTER_API_VERSION,
    version: LOCAL_ADAPTER_VERSION,
    name: e.name,
    category: e.group,
    description: e.description,
    aliases: [...e.aliases],
    icon: e.icon,
    prerequisites: [...e.prerequisites],
    environments: [...e.environments],
    authMethods: e.authMethods.map((m) => ({ ...m })),
    scopes: [...e.scopes],
    actions,
    risk: 'low',
    timeouts: { defaultMs: extra.defaultTimeoutMs ?? 20_000, maxMs: extra.maxTimeoutMs ?? 90_000 },
    capabilities: { local: true, readOnly: true, ...(extra.capabilities ?? {}) },
    healthCheck: extra.healthCheck,
    discoverAccounts: localAccounts,
    disconnect: localDisconnect,
    execute: extra.execute,
  });
}

// ---------------------------------------------------------------------------
// 1. Git — status / diff in an approved worktree (read-only)
// ---------------------------------------------------------------------------

export function createGitAdapter({ bin = null } = {}) {
  const actions = [
    {
      id: 'status', title: 'Show worktree status', access: 'read', risk: 'low',
      description: 'Read branch, tracking state and changed/untracked files with git status --porcelain=v1.',
      input: actionInput({
        repoPath: { type: 'string', maxLength: 4096, description: 'Repository directory inside approvedRoots (optional when exactly one root is approved).' },
        limit: { type: 'integer', min: 1, max: 500, default: 200 },
      }),
    },
    {
      id: 'diff', title: 'Show worktree diff', access: 'read', risk: 'low',
      description: 'Read a bounded unified diff (unstaged or staged) inside the approved worktree.',
      input: actionInput({
        repoPath: { type: 'string', maxLength: 4096 },
        staged: { type: 'boolean', default: false },
        file: { type: 'string', maxLength: 1024, description: 'Optional path spec relative to the repository.' },
        maxBytes: { type: 'integer', min: 1024, max: 524288, default: 65536 },
      }),
    },
  ];

  const gitBin = (ctx) => bin ?? ctx?.gitBin ?? 'git';
  const remedy = 'Install Git and make `git` available on PATH (or configure gitBin).';

  async function git(args, ctx, { timeoutMs = DEFAULT_TIMEOUT_MS, maxBuffer = 1024 * 1024 } = {}) {
    const executable = gitBin(ctx);
    const result = await runTool(executable, args, {
      signal: ctx?.signal, timeoutMs: Math.min(Number(ctx?.timeoutMs) || timeoutMs, timeoutMs), maxBuffer, env: baseEnv(), label: 'git',
    });
    if (result.spawnError) throw spawnFailure(result, 'git', remedy, timeoutMs);
    return result;
  }

  async function resolveRepo(params, ctx) {
    const roots = ctx?.approvedRoots;
    let target = params.repoPath;
    if (!target && Array.isArray(roots) && roots.length === 1) target = roots[0];
    if (!target) throw new AdapterError(ERROR_CODES.INVALID_REQUEST, 'A repoPath (or exactly one approved root) is required.', { remedy: 'Pass the approved repository path.' });
    const approved = assertApprovedPath(target, roots, { kind: 'repository', directory: true });
    const top = await git(['-C', approved.abs, 'rev-parse', '--show-toplevel'], ctx, { timeoutMs: 8000 });
    if (top.code !== 0) {
      throw new AdapterError(ERROR_CODES.INVALID_REQUEST, 'The approved directory is not a Git worktree.', { remedy: 'Select the root of a Git repository you own.' });
    }
    const realTop = realOrNull(top.stdout.trim());
    const realRoots = (Array.isArray(roots) ? roots : []).map(realOrNull).filter(Boolean);
    if (!realTop || !realRoots.some((r) => isInside(r, realTop))) {
      throw new AdapterError(ERROR_CODES.POLICY_DENIED, 'The Git worktree root is outside the approved directory.', { remedy: 'Approve the worktree root explicitly.' });
    }
    return realTop;
  }

  function parseStatus(stdout) {
    const records = stdout.split('\0').filter((r) => r.length > 0);
    let header = '';
    if (records[0]?.startsWith('## ')) header = records.shift().slice(3);
    let branch = null;
    let upstream = null;
    let ahead = 0;
    let behind = 0;
    let detached = false;
    if (header) {
      if (header.startsWith('HEAD (no branch)')) detached = true;
      else {
        const noCommits = header.match(/^No commits yet on (.+)$/);
        let rest = noCommits ? noCommits[1] : header;
        const bracket = rest.match(/ \[(.+)\]$/);
        const trackState = bracket ? bracket[1] : '';
        if (bracket) rest = rest.slice(0, -bracket[0].length);
        const dots = rest.indexOf('...');
        branch = dots >= 0 ? rest.slice(0, dots) : rest;
        upstream = dots >= 0 ? rest.slice(dots + 3) : null;
        if (upstream === null && header.startsWith('Initial commit on ')) branch = header.slice('Initial commit on '.length);
        const a = trackState.match(/ahead (\d+)/); if (a) ahead = Number(a[1]);
        const b = trackState.match(/behind (\d+)/); if (b) behind = Number(b[1]);
      }
    }
    return { header, branch, upstream, ahead, behind, detached, records };
  }

  async function execute(actionId, params, ctx = {}) {
    try {
      const action = actions.find((a) => a.id === actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `Git action ${actionId} is not supported.`);
      const p = prepareParams(action, params);
      const top = await resolveRepo(p, ctx);

      if (actionId === 'status') {
        const result = await git(['--no-optional-locks', '-C', top, '-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z', '--branch', '--untracked-files=normal', '--no-renames'], ctx, { maxBuffer: 2 * 1024 * 1024 });
        if (result.code !== 0) {
          return fail(ERROR_CODES.ADAPTER_ERROR, 'git status failed.', { details: { exitCode: result.code } });
        }
        const parsed = parseStatus(result.stdout);
        const limit = p.limit ?? 200;
        const changes = parsed.records.slice(0, limit).map((rec) => {
          const x = rec[0]; const y = rec[1]; const file = rec.slice(3);
          return {
            path: file,
            indexStatus: x === ' ' ? null : x,
            worktreeStatus: y === ' ' ? null : y,
            staged: x !== ' ' && x !== '?',
            untracked: x === '?' && y === '?',
          };
        });
        return ok({
          repository: path.basename(top),
          branch: parsed.branch,
          upstream: parsed.upstream,
          ahead: parsed.ahead,
          behind: parsed.behind,
          detached: parsed.detached,
          clean: parsed.records.length === 0,
          changes,
          totalChanges: parsed.records.length,
          truncated: parsed.records.length > limit,
        }, { adapterId: 'git', actionId, bounded: true, readOnly: true });
      }

      // diff
      if (p.file !== undefined) {
        const file = p.file;
        if (file.includes('\0') || path.isAbsolute(file) || file.split('/').some((seg) => seg === '..')) {
          return fail(ERROR_CODES.INVALID_REQUEST, 'file must be a relative path inside the repository.', { remedy: 'Pass a repository-relative file path without "..".' });
        }
      }
      const maxBytes = boundedInt(p.maxBytes, 65536, 1024, 524288);
      const args = ['--no-optional-locks', '-C', top, '-c', 'core.quotepath=false', '--no-pager', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3'];
      if (p.staged) args.push('--cached');
      args.push('--');
      if (p.file !== undefined) args.push(p.file);
      const result = await git(args, ctx, { maxBuffer: Math.min(4 * 1024 * 1024, maxBytes + 1024 * 1024) });
      if (result.code !== 0) {
        return fail(ERROR_CODES.ADAPTER_ERROR, 'git diff failed.', { details: { exitCode: result.code } });
      }
      const sliced = bytesSlice(result.stdout, maxBytes);
      return ok({
        repository: path.basename(top),
        staged: Boolean(p.staged),
        file: p.file ?? null,
        diff: sliced.text,
        truncated: sliced.truncated,
        bytes: sliced.bytes,
        maxBytes,
      }, { adapterId: 'git', actionId, bounded: true, readOnly: true, excluded: ['ext-diff', 'textconv'] });
    } catch (error) {
      return localFailure(error);
    }
  }

  async function healthCheck(ctx = {}) {
    try {
      const executable = gitBin(ctx);
      const result = await runTool(executable, ['--version'], { signal: ctx.signal, timeoutMs: 8000, env: baseEnv(), label: 'git' });
      if (result.spawnError) throw spawnFailure(result, 'git', remedy, 8000);
      if (result.code !== 0) {
        return fail(ERROR_CODES.BLOCKED, 'git is present but did not answer --version.', { remedy: 'Repair the Git installation and retry.' });
      }
      return ok({ available: true, version: firstLine(result.stdout || result.stderr).slice(0, 120) });
    } catch (error) {
      return localFailure(error);
    }
  }

  return describeLocal('git', actions, { execute, healthCheck, defaultTimeoutMs: 15_000, maxTimeoutMs: 45_000, capabilities: { filesystem: true } });
}

// ---------------------------------------------------------------------------
// 2. SQLite — read-only schema inspection with node:sqlite
// ---------------------------------------------------------------------------

export function createSqliteAdapter() {
  const actions = [{
    id: 'schema.read', title: 'Read database schema', access: 'read', risk: 'low',
    description: 'Open the database read-only and return tables, views, indexes, triggers and column definitions.',
    input: actionInput({
      databasePath: { type: 'string', maxLength: 4096, description: 'Database file inside approvedRoots (optional when exactly one root is approved).' },
      maxObjects: { type: 'integer', min: 1, max: 500, default: 200 },
    }, []),
  }];

  function quoteId(name) { return `"${String(name).replace(/"/g, '""')}"`; }

  async function execute(actionId, params, ctx = {}) {
    let db = null;
    try {
      const action = actions.find((a) => a.id === actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `SQLite action ${actionId} is not supported.`);
      const p = prepareParams(action, params);
      const roots = ctx.approvedRoots;
      let target = p.databasePath;
      if (!target && Array.isArray(roots) && roots.length === 1) target = roots[0];
      if (!target) return fail(ERROR_CODES.INVALID_REQUEST, 'A databasePath (or exactly one approved root) is required.', { remedy: 'Pass the approved SQLite file path.' });
      const approved = assertApprovedPath(target, roots, { kind: 'database file' });
      if (!approved.stat.isFile()) return fail(ERROR_CODES.INVALID_REQUEST, 'The selected database path is not a file.');

      let DatabaseSync;
      try {
        ({ DatabaseSync } = await import('node:sqlite'));
      } catch {
        return fail(ERROR_CODES.MISSING_TOOL, 'node:sqlite is not available in this Node.js runtime.', { remedy: 'Use Node.js 22.5 or newer (this repository targets Node 24).' });
      }

      try {
        db = new DatabaseSync(approved.abs, { readOnly: true });
        db.exec('PRAGMA query_only = 1');
      } catch (error) {
        const msg = String(error?.message ?? '');
        return fail(ERROR_CODES.INVALID_REQUEST, /not a database|malformed|encrypted/i.test(msg) ? 'The file is not a readable SQLite database.' : 'The SQLite database could not be opened read-only.', { remedy: 'Select an unencrypted SQLite database file you own.' });
      }

      const maxObjects = p.maxObjects ?? 200;
      let rows;
      try {
        rows = db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_schema
          WHERE type IN ('table','view','index','trigger') AND name NOT LIKE 'sqlite_%'
          ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 WHEN 'index' THEN 2 ELSE 3 END, name
          LIMIT ?`).all(maxObjects + 1);
      } catch (error) {
        const msg = String(error?.message ?? '');
        if (/not a database|malformed|encrypted/i.test(msg)) {
          return fail(ERROR_CODES.INVALID_REQUEST, 'The file is not a readable SQLite database.', { remedy: 'Select an unencrypted SQLite database file you own.' });
        }
        return fail(ERROR_CODES.INVALID_RESPONSE, 'The SQLite schema catalog could not be read.', { remedy: 'Check that the file is a complete SQLite database.' });
      }
      const truncated = rows.length > maxObjects;
      const objects = rows.slice(0, maxObjects).map((row) => {
        const item = { type: row.type, name: row.name, tableName: row.tbl_name ?? null };
        if (row.type === 'table' || row.type === 'view') {
          try {
            const cols = db.prepare('SELECT cid, name, type, "notnull" AS is_not_null, dflt_value, pk FROM pragma_table_info(?) ORDER BY cid').all(row.name);
            item.columns = cols.map((c) => ({ name: c.name, type: c.type ?? null, notNull: Boolean(c.is_not_null), primaryKey: Boolean(c.pk), defaultValue: c.dflt_value == null ? null : String(c.dflt_value).slice(0, 200) }));
          } catch { item.columns = null; }
        }
        if (row.sql) item.sql = String(row.sql).slice(0, 4000);
        return item;
      });
      const counts = { tables: 0, views: 0, indexes: 0, triggers: 0 };
      for (const o of objects) counts[`${o.type}s`] = (counts[`${o.type}s`] ?? 0) + 1;
      return ok({
        database: path.basename(approved.abs),
        objects,
        counts,
        truncated,
        readOnly: true,
        pragmas: { query_only: 1 },
      }, { adapterId: 'sqlite', actionId, bounded: true, readOnly: true, note: 'Table rows are never read; only sqlite_schema and pragma_table_info are queried.' });
    } catch (error) {
      return localFailure(error);
    } finally {
      if (db) { try { db.close(); } catch { /* already closed */ } }
    }
  }

  async function healthCheck() {
    try {
      const mod = await import('node:sqlite');
      if (typeof mod.DatabaseSync !== 'function') throw new Error('missing DatabaseSync');
      return ok({ available: true, runtime: `node:sqlite (Node ${process.version})`, readOnlySupported: true });
    } catch {
      return fail(ERROR_CODES.MISSING_TOOL, 'node:sqlite is not available in this Node.js runtime.', { remedy: 'Use Node.js 22.5 or newer.' });
    }
  }

  return describeLocal('sqlite', actions, { execute, healthCheck, defaultTimeoutMs: 15_000, maxTimeoutMs: 30_000, capabilities: { filesystem: true } });
}

// ---------------------------------------------------------------------------
// 3. Ollama — loopback runtime discovery + installed models
// ---------------------------------------------------------------------------

export const OLLAMA_DEFAULT_BASE_URL = 'http://127.0.0.1:11434';

function isLoopbackHost(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export function assertLoopbackOllamaUrl(baseUrl) {
  let url;
  try { url = new URL(String(baseUrl)); } catch { throw new AdapterError(ERROR_CODES.INVALID_REQUEST, 'baseUrl is not a valid URL.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new AdapterError(ERROR_CODES.INVALID_REQUEST, 'Only http(s) loopback URLs are allowed for Ollama.');
  if (!isLoopbackHost(url.hostname)) throw new AdapterError(ERROR_CODES.POLICY_DENIED, 'Only the local loopback Ollama runtime may be used.', { remedy: 'Use http://127.0.0.1:11434 on this device; remote hosts are refused.' });
  if (url.username || url.password) throw new AdapterError(ERROR_CODES.INVALID_REQUEST, 'Credentials in the Ollama URL are not accepted.');
  return url.origin;
}

async function fetchJson(url, { ctx, timeoutMs = 4000 } = {}) {
  const fetchImpl = ctx?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new AdapterError(ERROR_CODES.ADAPTER_ERROR, 'No fetch implementation is available.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  const signals = [controller.signal];
  if (ctx?.signal) signals.push(ctx.signal);
  const signal = typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : controller.signal;
  try {
    const res = await fetchImpl(url, { method: 'GET', headers: { Accept: 'application/json' }, signal });
    if (!res.ok) {
      return { ok: false, status: res.status, reason: 'http_status' };
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { return { ok: false, status: res.status, reason: 'invalid_json' }; }
    return { ok: true, status: res.status, data };
  } catch (error) {
    const aborted = error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || controller.signal.aborted;
    return { ok: false, status: 0, reason: aborted ? 'timeout' : 'unreachable', code: error?.cause?.code ?? error?.code ?? null };
  } finally {
    clearTimeout(timer);
  }
}

export function createOllamaAdapter({ bin = null } = {}) {
  const actions = [
    {
      id: 'runtime.discover', title: 'Discover local runtime', access: 'read', risk: 'low',
      description: 'Find the Ollama executable on PATH and probe the loopback server version.',
      input: actionInput({
        baseUrl: { type: 'string', maxLength: 200, default: OLLAMA_DEFAULT_BASE_URL, description: 'Loopback Ollama base URL.' },
      }),
    },
    {
      id: 'models.list', title: 'List installed models', access: 'read', risk: 'low',
      description: 'Call GET /api/tags on the local Ollama server and list installed models with size and family.',
      input: actionInput({
        baseUrl: { type: 'string', maxLength: 200, default: OLLAMA_DEFAULT_BASE_URL, description: 'Loopback Ollama base URL.' },
      }),
    },
  ];

  const ollamaBin = (ctx) => bin ?? ctx?.ollamaBin ?? 'ollama';
  const remedy = 'Install Ollama from https://ollama.com/download and make sure `ollama` is on PATH.';

  async function discoverRuntime(ctx = {}, baseUrlInput) {
    const base = assertLoopbackOllamaUrl(baseUrlInput ?? OLLAMA_DEFAULT_BASE_URL);
    const executable = findExecutable(ollamaBin(ctx));
    let cliVersion = null;
    let cliError = null;
    if (executable) {
      const r = await runTool(executable, ['--version'], { signal: ctx.signal, timeoutMs: 5000, env: baseEnv(), label: 'ollama' });
      if (r.spawnError === 'missing_tool') cliError = 'missing_tool';
      else if (r.spawnError === 'timeout') cliError = 'timeout';
      else {
        const match = `${r.stdout}\n${r.stderr}`.match(/(\d+\.\d+\.\d+)/);
        cliVersion = match ? match[1] : null;
      }
    }
    const probe = await fetchJson(`${base}/api/version`, { ctx, timeoutMs: 3000 });
    return {
      baseUrl: base,
      executable: executable ?? null,
      cliVersion,
      cliError,
      server: probe.ok
        ? { reachable: true, version: typeof probe.data?.version === 'string' ? probe.data.version : null }
        : { reachable: false, reason: probe.reason, status: probe.status ?? null },
    };
  }

  function runtimeRemedy(info) {
    if (!info.executable && !info.server.reachable) {
      return 'Install Ollama, start it (open the app or run `ollama serve`), then retry.';
    }
    if (info.executable && !info.server.reachable) {
      return 'The Ollama CLI was found but no local server is listening. Start the Ollama app or run `ollama serve`, then retry.';
    }
    if (!info.executable && info.server.reachable) {
      return 'A local Ollama server is reachable, but the `ollama` CLI was not found on PATH. Install the CLI for runtime discovery.';
    }
    return null;
  }

  async function execute(actionId, params, ctx = {}) {
    try {
      const action = actions.find((a) => a.id === actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `Ollama action ${actionId} is not supported.`);
      const p = prepareParams(action, params);

      if (actionId === 'runtime.discover') {
        const info = await discoverRuntime(ctx, p.baseUrl);
        const available = Boolean(info.server.reachable);
        return ok({ available, ...info, remedy: available ? null : runtimeRemedy(info) }, { adapterId: 'ollama', actionId, bounded: true, loopbackOnly: true });
      }

      // models.list
      const base = assertLoopbackOllamaUrl(p.baseUrl ?? OLLAMA_DEFAULT_BASE_URL);
      const result = await fetchJson(`${base}/api/tags`, { ctx, timeoutMs: 5000 });
      if (!result.ok) {
        const info = await discoverRuntime(ctx, base);
        const msg = result.reason === 'timeout'
          ? `The local Ollama server at ${base} did not answer within the time budget.`
          : result.reason === 'http_status'
            ? `The local Ollama server at ${base} answered HTTP ${result.status}.`
            : `No Ollama server is reachable at ${base}.`;
        return fail(ERROR_CODES.CONFIGURATION_REQUIRED, msg, { remedy: runtimeRemedy(info) ?? 'Start the Ollama app or run `ollama serve`, then retry.', details: { baseUrl: base, executableFound: Boolean(info.executable), serverReachable: info.server.reachable } });
      }
      const list = Array.isArray(result.data?.models) ? result.data.models : null;
      if (!list) return fail(ERROR_CODES.INVALID_RESPONSE, 'Ollama /api/tags did not return a models array.', { remedy: 'Check that the local runtime is a supported Ollama version.' });
      const models = list.slice(0, 500).map((m) => ({
        name: String(m?.name ?? m?.model ?? ''),
        model: String(m?.model ?? m?.name ?? ''),
        sizeBytes: Number.isFinite(m?.size) ? m.size : null,
        modifiedAt: m?.modified_at ?? null,
        digest: typeof m?.digest === 'string' ? m.digest.slice(0, 128) : null,
        family: m?.details?.family ?? null,
        parameterSize: m?.details?.parameter_size ?? null,
        quantizationLevel: m?.details?.quantization_level ?? null,
      })).filter((m) => m.name.length > 0).sort((a, b) => a.name.localeCompare(b.name));
      return ok({ baseUrl: base, count: models.length, totalReturned: list.length, models, truncated: list.length > 500 }, { adapterId: 'ollama', actionId, bounded: true, loopbackOnly: true });
    } catch (error) {
      return localFailure(error);
    }
  }

  async function healthCheck(ctx = {}) {
    try {
      const info = await discoverRuntime(ctx, OLLAMA_DEFAULT_BASE_URL);
      const executableFound = Boolean(info.executable);
      if (!executableFound && !info.server.reachable) {
        return fail(ERROR_CODES.CONFIGURATION_REQUIRED, 'Ollama executable was not found on PATH and no local server is reachable.', { remedy: runtimeRemedy(info), details: { executableFound, serverReachable: false } });
      }
      if (!info.server.reachable) {
        return fail(ERROR_CODES.CONFIGURATION_REQUIRED, `Ollama CLI ${info.cliVersion ? `v${info.cliVersion} ` : ''}was found, but the local server at ${info.baseUrl} is not reachable.`, { remedy: runtimeRemedy(info), details: { executableFound, serverReachable: false } });
      }
      return ok({ available: true, executableFound, cliVersion: info.cliVersion, serverVersion: info.server.version, baseUrl: info.baseUrl });
    } catch (error) {
      return localFailure(error);
    }
  }

  return describeLocal('ollama', actions, { execute, healthCheck, defaultTimeoutMs: 15_000, maxTimeoutMs: 30_000, capabilities: { network: 'loopback' } });
}

// ---------------------------------------------------------------------------
// 4. Docker — engine info + container metadata (read-only CLI)
// ---------------------------------------------------------------------------

const DOCKER_INFO_FORMAT = '{{.ServerVersion}}|{{.OperatingSystem}}|{{.OSType}}|{{.Architecture}}|{{.NCPU}}|{{.MemTotal}}|{{.Containers}}|{{.ContainersRunning}}|{{.ContainersPaused}}|{{.ContainersStopped}}|{{.Images}}|{{.Name}}|{{.DockerRootDir}}';

export function createDockerAdapter({ bin = null } = {}) {
  const actions = [
    {
      id: 'engine.info', title: 'Show engine status', access: 'read', risk: 'low',
      description: 'Read selected engine version, OS/architecture, CPU/memory and container counts.',
      input: actionInput({}),
    },
    {
      id: 'containers.list', title: 'List containers', access: 'read', risk: 'low',
      description: 'List container metadata (name, image, state, status, ports) from the selected engine.',
      input: actionInput({
        limit: { type: 'integer', min: 1, max: 200, default: 100 },
        all: { type: 'boolean', default: false, description: 'Include stopped containers (docker ps --all).' },
      }),
    },
  ];

  const dockerBin = (ctx) => bin ?? ctx?.dockerBin ?? 'docker';
  const remedy = 'Install Docker Desktop / Docker Engine and make sure `docker` is on PATH.';

  async function docker(args, ctx, { timeoutMs = 10_000, maxBuffer = 1024 * 1024 } = {}) {
    const result = await runTool(dockerBin(ctx), args, { signal: ctx?.signal, timeoutMs: Math.min(Number(ctx?.timeoutMs) || timeoutMs, timeoutMs), env: baseEnv(), maxBuffer, label: 'docker' });
    if (result.spawnError) throw spawnFailure(result, 'docker', remedy, timeoutMs);
    return result;
  }

  function engineFailure(result) {
    const line = firstLine(result.stderr || result.stdout, 200);
    if (/cannot connect|is the docker daemon running|error during connect|connect.*docker_engine|no such file or directory.*docker\.sock/i.test(line)) {
      return fail(ERROR_CODES.CONFIGURATION_REQUIRED, 'The Docker engine is not running or not reachable from this CLI context.', { remedy: 'Start Docker Desktop / the Docker service, then test the connection again.', details: { exitCode: result.code } });
    }
    if (/permission denied/i.test(line)) {
      return fail(ERROR_CODES.FORBIDDEN, 'This user is not permitted to talk to the Docker engine.', { remedy: 'Allow the current user to access the Docker socket, or select an authorized Docker context.' });
    }
    return fail(ERROR_CODES.ADAPTER_ERROR, 'The Docker CLI returned an error.', { remedy: 'Check `docker info` in a terminal, then retry.', details: { exitCode: result.code } });
  }

  async function execute(actionId, params, ctx = {}) {
    try {
      const action = actions.find((a) => a.id === actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `Docker action ${actionId} is not supported.`);
      const p = prepareParams(action, params);

      if (actionId === 'engine.info') {
        const result = await docker(['info', '--format', DOCKER_INFO_FORMAT], ctx);
        if (result.code !== 0) return engineFailure(result);
        const parts = result.stdout.replace(/\r?\n$/, '').split('|').map((s) => s.trim());
        if (parts.length < 13) return fail(ERROR_CODES.INVALID_RESPONSE, 'Unexpected docker info output.', { remedy: 'Check that the Docker CLI version supports formatted info output.' });
        const numeric = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
        return ok({
          serverVersion: parts[0] || null,
          operatingSystem: parts[1] || null,
          osType: parts[2] || null,
          architecture: parts[3] || null,
          cpus: numeric(parts[4]),
          memoryBytes: numeric(parts[5]),
          containers: numeric(parts[6]),
          containersRunning: numeric(parts[7]),
          containersPaused: numeric(parts[8]),
          containersStopped: numeric(parts[9]),
          images: numeric(parts[10]),
          engineName: parts[11] || null,
          dockerRootDir: parts[12] || null,
        }, { adapterId: 'docker', actionId, bounded: true, readOnly: true, note: 'Only selected fields are requested; environment variables and auth config are never read.' });
      }

      const args = ['ps', '--no-trunc', '--format', '{{json .}}'];
      if (p.all) args.push('--all');
      const result = await docker(args, ctx, { maxBuffer: 2 * 1024 * 1024 });
      if (result.code !== 0) return engineFailure(result);
      const limit = p.limit ?? 100;
      const lines = result.stdout.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
      const total = lines.length;
      const containers = [];
      for (const line of lines.slice(0, limit)) {
        try {
          const row = JSON.parse(line);
          containers.push({
            id: String(row.ID ?? '').slice(0, 64),
            name: String(row.Names ?? '').slice(0, 200),
            image: String(row.Image ?? '').slice(0, 300),
            state: String(row.State ?? '').slice(0, 40),
            status: String(row.Status ?? '').slice(0, 120),
            ports: String(row.Ports ?? '').slice(0, 300),
            createdAt: row.CreatedAt ?? null,
            networks: row.Networks ?? null,
          });
        } catch { /* skip malformed line */ }
      }
      return ok({ total, returned: containers.length, truncated: total > limit, containers }, { adapterId: 'docker', actionId, bounded: true, readOnly: true, note: 'Labels and environment variables are intentionally not returned.' });
    } catch (error) {
      return localFailure(error);
    }
  }

  async function healthCheck(ctx = {}) {
    try {
      const result = await docker(['info', '--format', '{{.ServerVersion}}'], ctx);
      if (result.code !== 0) return engineFailure(result);
      const version = firstLine(result.stdout, 80);
      if (!version) return fail(ERROR_CODES.CONFIGURATION_REQUIRED, 'The Docker engine answered without a server version.', { remedy: 'Check `docker info` and your Docker context.', details: { exitCode: result.code } });
      return ok({ available: true, serverVersion: version });
    } catch (error) {
      return localFailure(error);
    }
  }

  return describeLocal('docker', actions, { execute, healthCheck, defaultTimeoutMs: 15_000, maxTimeoutMs: 40_000, capabilities: { process: true } });
}

// ---------------------------------------------------------------------------
// 5. Kubernetes — explicit context/namespace deployment status
// ---------------------------------------------------------------------------

const K8S_NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

export function createKubernetesAdapter({ bin = null } = {}) {
  const actions = [
    {
      id: 'contexts.list', title: 'List kubeconfig contexts', access: 'read', risk: 'low',
      description: 'List context names from the local kubeconfig (no cluster contact).',
      input: actionInput({}),
    },
    {
      id: 'deployments.list', title: 'List deployments', access: 'read', risk: 'low',
      description: 'List deployments in a namespace of the selected context with replica readiness.',
      input: actionInput({
        context: { type: 'string', minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,252}$', description: 'Kubeconfig context name (explicit, never the implicit current context).' },
        namespace: { type: 'string', minLength: 1, maxLength: 63, pattern: '^[a-z0-9]([-a-z0-9]*[a-z0-9])?$', default: 'default' },
      }, ['context']),
    },
  ];

  const kubectlBin = (ctx) => bin ?? ctx?.kubectlBin ?? 'kubectl';
  const remedy = 'Install kubectl and make sure `kubectl` is on PATH.';

  async function kubectl(args, ctx, { timeoutMs = 12_000, maxBuffer = 2 * 1024 * 1024 } = {}) {
    const result = await runTool(kubectlBin(ctx), args, { signal: ctx?.signal, timeoutMs: Math.min(Number(ctx?.timeoutMs) || timeoutMs, timeoutMs), env: baseEnv(), maxBuffer, label: 'kubectl' });
    if (result.spawnError) throw spawnFailure(result, 'kubectl', remedy, timeoutMs);
    return result;
  }

  async function execute(actionId, params, ctx = {}) {
    try {
      const action = actions.find((a) => a.id === actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `Kubernetes action ${actionId} is not supported.`);
      const p = prepareParams(action, params);

      if (actionId === 'contexts.list') {
        const result = await kubectl(['config', 'get-contexts', '-o', 'name'], ctx, { timeoutMs: 8000 });
        if (result.code !== 0) return fail(ERROR_CODES.CONFIGURATION_REQUIRED, 'kubeconfig could not be read.', { remedy: 'Create or select a kubeconfig context you are authorized to use.', details: { exitCode: result.code } });
        const contexts = result.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 200);
        return ok({ contexts, count: contexts.length, currentContext: null }, { adapterId: 'kubernetes', actionId, bounded: true, note: 'Read from the local kubeconfig only; no cluster was contacted.' });
      }

      // deployments.list
      const context = p.context;
      const namespace = p.namespace ?? 'default';
      if (!K8S_NAME.test(namespace)) return fail(ERROR_CODES.INVALID_REQUEST, 'namespace must be a DNS label (lowercase letters, digits, hyphens).');
      if (Array.isArray(ctx.approvedContexts) && !ctx.approvedContexts.includes(context)) {
        return fail(ERROR_CODES.POLICY_DENIED, 'The selected Kubernetes context is not approved for this workspace.', { remedy: 'Approve the context explicitly, then retry.' });
      }
      const args = ['--context', context, '--namespace', namespace, 'get', 'deployments', '-o', 'json', '--request-timeout=8s'];
      const result = await kubectl(args, ctx);
      if (result.code !== 0) {
        const line = firstLine(result.stderr, 240);
        if (/no context exists|context .* does not exist/i.test(line)) {
          return fail(ERROR_CODES.CONFIGURATION_REQUIRED, 'The selected kubeconfig context does not exist.', { remedy: 'Run kubectl config get-contexts and choose an existing authorized context.' });
        }
        if (/Unauthorized|must be logged in|credentials.*expired/i.test(line)) {
          return fail(ERROR_CODES.UNAUTHORIZED, 'The Kubernetes credentials for this context were rejected.', { remedy: 'Re-authenticate the context (for example refresh the OIDC token), then retry.' });
        }
        if (/forbidden/i.test(line)) {
          return fail(ERROR_CODES.FORBIDDEN, 'This identity may not list deployments in that namespace.', { remedy: 'Choose a namespace where you have get/list deployments permission.' });
        }
        return fail(ERROR_CODES.PROVIDER_UNAVAILABLE, 'The Kubernetes API did not answer for this context.', { remedy: 'Check that the cluster is reachable and the context is valid.', details: { exitCode: result.code, stderrLine: line.slice(0, 120) } });
      }
      let doc;
      try { doc = JSON.parse(result.stdout); } catch { return fail(ERROR_CODES.INVALID_RESPONSE, 'kubectl returned output that was not JSON.'); }
      const items = Array.isArray(doc.items) ? doc.items : [];
      const deployments = items.slice(0, 500).map((d) => {
        const spec = d.spec ?? {};
        const status = d.status ?? {};
        const containers = spec.template?.spec?.containers ?? [];
        return {
          name: d.metadata?.name ?? null,
          namespace: d.metadata?.namespace ?? namespace,
          desiredReplicas: Number.isFinite(spec.replicas) ? spec.replicas : 1,
          readyReplicas: Number.isFinite(status.readyReplicas) ? status.readyReplicas : 0,
          availableReplicas: Number.isFinite(status.availableReplicas) ? status.availableReplicas : 0,
          updatedReplicas: Number.isFinite(status.updatedReplicas) ? status.updatedReplicas : 0,
          generation: d.metadata?.generation ?? null,
          observedGeneration: status.observedGeneration ?? null,
          images: containers.map((c) => String(c.image ?? '')).slice(0, 10),
          createdAt: d.metadata?.creationTimestamp ?? null,
        };
      });
      return ok({ context, namespace, count: deployments.length, truncated: items.length > 500, deployments }, { adapterId: 'kubernetes', actionId, bounded: true, readOnly: true, context });
    } catch (error) {
      return localFailure(error);
    }
  }

  async function healthCheck(ctx = {}) {
    try {
      const client = await kubectl(['version', '--client', '-o', 'json'], ctx, { timeoutMs: 8000 });
      if (client.code !== 0) return fail(ERROR_CODES.BLOCKED, 'kubectl is present but did not answer its client version.', { remedy: 'Repair the kubectl installation and retry.' });
      let clientVersion = null;
      try { clientVersion = JSON.parse(client.stdout)?.clientVersion?.gitVersion ?? null; } catch { /* leave null */ }
      const current = await kubectl(['config', 'current-context'], ctx, { timeoutMs: 8000 });
      if (current.code !== 0 || !current.stdout.trim()) {
        return fail(ERROR_CODES.CONFIGURATION_REQUIRED, 'kubectl is installed but no Kubernetes context is selected.', { remedy: 'Select an authorized context with `kubectl config use-context <name>`, then pass it explicitly to the deployments action.', details: { clientVersion } });
      }
      return ok({ available: true, clientVersion, currentContext: current.stdout.trim() });
    } catch (error) {
      return localFailure(error);
    }
  }

  return describeLocal('kubernetes', actions, { execute, healthCheck, defaultTimeoutMs: 20_000, maxTimeoutMs: 45_000, capabilities: { process: true } });
}

// ---------------------------------------------------------------------------
// 6. Blender — fixed read-only scene inspection, automatic scripts disabled
// ---------------------------------------------------------------------------

export const BLENDER_MARKER = 'SHALL_BLENDER_JSON:';
// Fixed, read-only expression. No caller-supplied Python is accepted.
export const BLENDER_INSPECT_EXPR = [
  'import bpy,json',
  's=bpy.context.scene',
  'out={"scene":s.name,"frameStart":s.frame_start,"frameEnd":s.frame_end,"engine":s.render.engine,',
  '"objects":[{"name":o.name,"type":o.type,"parent":(o.parent.name if o.parent else None)} for o in list(bpy.data.objects)[:500]],',
  '"collections":[{"name":c.name,"objects":len(c.all_objects)} for c in list(bpy.data.collections)[:200]]}',
  `print(${JSON.stringify(BLENDER_MARKER)}+json.dumps(out))`,
].join(';');

export function createBlenderAdapter({ bin = null } = {}) {
  const actions = [{
    id: 'scene.inspect', title: 'Inspect scene', access: 'read', risk: 'low',
    description: 'Run Blender in background with auto-execution disabled and return scene name, frame range, collections and objects.',
    input: actionInput({
      filePath: { type: 'string', minLength: 1, maxLength: 4096, description: '.blend file inside approvedRoots.' },
    }, ['filePath']),
  }];

  const blenderBin = (ctx) => bin ?? ctx?.blenderBin ?? 'blender';
  const remedy = 'Install Blender and make `blender` available on PATH (or configure binaryPath for this adapter).';

  async function execute(actionId, params, ctx = {}) {
    try {
      const action = actions.find((a) => a.id === actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `Blender action ${actionId} is not supported.`);
      const p = prepareParams(action, params);
      const approved = assertApprovedPath(p.filePath, ctx.approvedRoots, { kind: 'Blender file' });
      if (!approved.stat.isFile()) return fail(ERROR_CODES.INVALID_REQUEST, 'The selected Blender project is not a file.');
      if (!/\.blend$/i.test(approved.abs)) return fail(ERROR_CODES.INVALID_REQUEST, 'Only .blend files can be inspected.', { remedy: 'Select a .blend project file.' });

      const args = [
        '--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
        approved.abs,
        '--python-expr', BLENDER_INSPECT_EXPR,
      ];
      const result = await runTool(blenderBin(ctx), args, {
        signal: ctx.signal, timeoutMs: Math.min(Number(ctx.timeoutMs) || 25_000, 25_000), env: baseEnv(), maxBuffer: 2 * 1024 * 1024, label: 'blender',
      });
      if (result.spawnError) throw spawnFailure(result, 'blender', remedy, 25_000);
      if (result.code !== 0) {
        return fail(ERROR_CODES.ADAPTER_ERROR, 'Blender could not inspect the scene.', { remedy: 'Confirm the .blend file opens in Blender and the installed version supports --disable-autoexec.', details: { exitCode: result.code } });
      }
      const line = result.stdout.split(/\r?\n/).find((l) => l.startsWith(BLENDER_MARKER));
      if (!line) return fail(ERROR_CODES.INVALID_RESPONSE, 'Blender did not return the expected inspection marker.');
      let scene;
      try { scene = JSON.parse(line.slice(BLENDER_MARKER.length)); } catch { return fail(ERROR_CODES.INVALID_RESPONSE, 'Blender returned an unreadable inspection payload.'); }
      return ok({
        file: path.basename(approved.abs),
        scene: scene.scene ?? null,
        frameStart: scene.frameStart ?? null,
        frameEnd: scene.frameEnd ?? null,
        engine: scene.engine ?? null,
        collections: Array.isArray(scene.collections) ? scene.collections : [],
        objects: Array.isArray(scene.objects) ? scene.objects : [],
        objectCount: Array.isArray(scene.objects) ? scene.objects.length : 0,
        safeMode: { factoryStartup: true, autoExecDisabled: true, fixedScriptOnly: true },
      }, { adapterId: 'blender', actionId, bounded: true, readOnly: true, arguments: ['--background', '--factory-startup', '--disable-autoexec'] });
    } catch (error) {
      return localFailure(error);
    }
  }

  async function healthCheck(ctx = {}) {
    try {
      const result = await runTool(blenderBin(ctx), ['--version'], { signal: ctx.signal, timeoutMs: 8000, env: baseEnv(), label: 'blender' });
      if (result.spawnError) throw spawnFailure(result, 'blender', remedy, 8000);
      if (result.code !== 0) return fail(ERROR_CODES.BLOCKED, 'Blender is present but did not answer --version.', { remedy: 'Repair the Blender installation and retry.' });
      const version = firstLine(result.stdout || result.stderr, 120);
      return ok({ available: true, version });
    } catch (error) {
      return localFailure(error);
    }
  }

  return describeLocal('blender', actions, { execute, healthCheck, defaultTimeoutMs: 25_000, maxTimeoutMs: 60_000, capabilities: { filesystem: true, process: true } });
}

// ---------------------------------------------------------------------------
// 7. Playwright — one approved URL, headless Chromium, bounded evidence
// ---------------------------------------------------------------------------

const PLAYWRIGHT_TIMEOUT = { min: 1000, max: 60_000, default: 15_000 };

export function createPlaywrightAdapter({ loadModule = null } = {}) {
  const actions = [{
    id: 'run', title: 'Run approved browser check', access: 'read', risk: 'low',
    description: 'Open an approved URL in headless Chromium, return status, title, console errors and optional bounded screenshot.',
    input: actionInput({
      url: { type: 'string', minLength: 1, maxLength: 2000, description: 'http(s) URL whose origin is approved, or a file:// URL inside approvedRoots.' },
      timeoutMs: { type: 'integer', min: PLAYWRIGHT_TIMEOUT.min, max: PLAYWRIGHT_TIMEOUT.max, default: PLAYWRIGHT_TIMEOUT.default },
      screenshot: { type: 'boolean', default: false, description: 'Save a PNG into ctx.screenshotDir (must be inside approvedRoots).' },
    }, ['url']),
  }];

  const remedy = 'Install playwright-core and its Chromium browser (npm i -D playwright-core && npx playwright install chromium), or configure the module path in the approved adapter settings.';

  async function loadPlaywright(ctx = {}) {
    if (typeof loadModule === 'function') {
      const mod = await loadModule(ctx);
      if (mod) return mod;
      throw new AdapterError(ERROR_CODES.MISSING_TOOL, 'playwright-core could not be loaded from the configured loader.', { remedy });
    }
    const configured = ctx.playwrightModulePath;
    let entry = null;
    let resolvedFrom = null;
    if (typeof configured === 'string' && configured.length) {
      if (ctx.approvedRoots?.length) {
        // A module path is host configuration, not user data; still require it to exist.
      }
      const abs = path.resolve(configured);
      try {
        const st = statSync(abs);
        entry = st.isDirectory() ? path.join(abs, 'index.js') : abs;
        resolvedFrom = 'configured';
      } catch {
        throw new AdapterError(ERROR_CODES.MISSING_TOOL, 'The configured playwright-core module path does not exist.', { remedy: 'Point playwrightModulePath at an installed playwright-core package directory, or install it in the runtime.' });
      }
      if (!existsSync(entry)) {
        // package directory without index.js at root: use its package.json main via createRequire
        try { entry = createRequire(path.join(abs, 'package.json')).resolve('playwright-core'); } catch { /* handled below */ }
      }
    } else {
      try {
        entry = createRequire(import.meta.url).resolve('playwright-core');
        resolvedFrom = 'runtime';
      } catch {
        throw new AdapterError(ERROR_CODES.MISSING_TOOL, 'playwright-core is not installed for this runtime.', { remedy, details: { module: 'playwright-core' } });
      }
    }
    let mod;
    try { mod = await import(pathToFileURL(entry).href); } catch (error) {
      throw new AdapterError(ERROR_CODES.MISSING_TOOL, 'playwright-core could not be imported.', { remedy, details: { resolvedFrom } });
    }
    const chromium = mod?.chromium ?? mod?.default?.chromium;
    if (!chromium || typeof chromium.launch !== 'function') {
      throw new AdapterError(ERROR_CODES.MISSING_TOOL, 'The loaded module does not expose Playwright chromium.', { remedy });
    }
    return { chromium, resolvedFrom };
  }

  function isApprovedUrl(url, ctx) {
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      const approvedOrigins = new Set((ctx.approvedOrigins ?? []).map((o) => { try { return new URL(o).origin; } catch { return null; } }).filter(Boolean));
      if (approvedOrigins.has(url.origin)) return true;
      const approvedUrls = (ctx.approvedUrls ?? []).map((u) => { try { return new URL(u); } catch { return null; } }).filter(Boolean);
      return approvedUrls.some((a) => a.origin === url.origin && (a.pathname === url.pathname || a.href === url.href));
    }
    if (url.protocol === 'file:') {
      try {
        const filePath = decodeURIComponent(url.pathname);
        if (ctx.approvedRoots?.length) {
          assertApprovedPath(filePath, ctx.approvedRoots, { kind: 'file URL target' });
          return true;
        }
      } catch { return false; }
    }
    return false;
  }

  async function execute(actionId, params, ctx = {}) {
    try {
      const action = actions.find((a) => a.id === actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `Playwright action ${actionId} is not supported.`);
      const p = prepareParams(action, params);
      let url;
      try { url = new URL(p.url); } catch { return fail(ERROR_CODES.INVALID_REQUEST, 'url is not a valid URL.'); }
      if (!['http:', 'https:', 'file:'].includes(url.protocol)) return fail(ERROR_CODES.INVALID_REQUEST, 'Only http, https and file URLs are supported.');
      if (url.username || url.password) return fail(ERROR_CODES.INVALID_REQUEST, 'Credentials in the URL are not accepted.');
      if (!isApprovedUrl(url, ctx)) {
        return fail(ERROR_CODES.POLICY_DENIED, 'The requested URL is not approved for browser access in this workspace.', { remedy: 'Approve this URL or its origin explicitly (approvedUrls / approvedOrigins), or choose a file inside approvedRoots.' });
      }

      let screenshotDir = null;
      if (p.screenshot) {
        if (!ctx.screenshotDir) return fail(ERROR_CODES.INVALID_REQUEST, 'Screenshot output requires ctx.screenshotDir inside an approved directory.', { remedy: 'Choose an approved artifact directory.' });
        const dir = assertApprovedPath(ctx.screenshotDir, ctx.approvedRoots, { kind: 'screenshot directory', directory: true });
        screenshotDir = dir.abs;
      }

      const { chromium, resolvedFrom } = await loadPlaywright(ctx);
      let chromiumExecutable = null;
      if (typeof ctx.playwrightExecutablePath === 'string' && ctx.playwrightExecutablePath.length) {
        chromiumExecutable = path.resolve(ctx.playwrightExecutablePath);
        if (!existsSync(chromiumExecutable)) {
          return fail(ERROR_CODES.MISSING_TOOL, 'The configured Chromium executable does not exist.', { remedy: 'Point playwrightExecutablePath at an installed Chromium/Chrome-headless-shell binary, or remove it so playwright-core uses its own browser.', details: { browser: 'chromium' } });
        }
      } else if (typeof chromium.executablePath === 'function') {
        chromiumExecutable = chromium.executablePath();
        if (chromiumExecutable && !existsSync(chromiumExecutable)) {
          return fail(ERROR_CODES.MISSING_TOOL, 'The Chromium browser binary for playwright-core is not installed.', { remedy: 'Run `npx playwright install chromium` for the installed playwright-core version, or configure playwrightExecutablePath to an existing Chromium binary.', details: { browser: 'chromium' } });
        }
      }

      const timeoutMs = p.timeoutMs ?? PLAYWRIGHT_TIMEOUT.default;
      const approvedOrigins = new Set((ctx.approvedOrigins ?? []).map((o) => { try { return new URL(o).origin; } catch { return null; } }).filter(Boolean));
      if (url.protocol !== 'file:') approvedOrigins.add(url.origin);

      let browser;
      const consoleErrors = [];
      const pageErrors = [];
      let blockedRequests = 0;
      let screenshotPath = null;
      try {
        browser = await chromium.launch({ headless: true, ...(chromiumExecutable ? { executablePath: chromiumExecutable } : {}) });
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
        await context.route('**/*', (route) => {
          let reqUrl; try { reqUrl = new URL(route.request().url()); } catch { return route.abort(); }
          if (reqUrl.protocol === 'data:' || reqUrl.protocol === 'blob:') return route.continue();
          if (reqUrl.protocol === 'file:' && ctx.approvedRoots?.length) {
            try { assertApprovedPath(decodeURIComponent(reqUrl.pathname), ctx.approvedRoots, { kind: 'file URL target' }); return route.continue(); } catch { blockedRequests++; return route.abort(); }
          }
          if ((reqUrl.protocol === 'http:' || reqUrl.protocol === 'https:') && approvedOrigins.has(reqUrl.origin)) return route.continue();
          blockedRequests++;
          return route.abort();
        });
        const page = await context.newPage();
        page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(String(msg.text()).slice(0, 300)); });
        page.on('pageerror', (err) => { pageErrors.push(String(err?.message ?? err).slice(0, 300)); });
        const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
        let title = '';
        try { title = await page.title(); } catch { /* ignore */ }
        let textExcerpt = '';
        try { textExcerpt = (await page.locator('body').innerText({ timeout: Math.min(3000, timeoutMs) })).slice(0, 2000); } catch { /* empty page */ }
        if (screenshotDir) {
          screenshotPath = path.join(screenshotDir, `playwright-${Date.now()}.png`);
          await page.screenshot({ path: screenshotPath, type: 'png' });
        }
        return ok({
          url: url.href,
          finalUrl: page.url(),
          status: response ? response.status() : null,
          title: title.slice(0, 300),
          textExcerpt,
          consoleErrors: consoleErrors.slice(0, 20),
          pageErrors: pageErrors.slice(0, 20),
          blockedRequests,
          screenshotPath,
          timeoutMs,
        }, { adapterId: 'playwright', actionId, bounded: true, readOnly: true, moduleSource: resolvedFrom, headless: true, blockedRequests });
      } catch (error) {
        if (error instanceof AdapterError) throw error;
        const msg = String(error?.message ?? '');
        if (/timeout.*exceeded|Timeout .* exceeded/i.test(msg)) {
          return fail(ERROR_CODES.TIMEOUT, `The page did not finish loading within ${timeoutMs} ms.`, { remedy: 'Retry with a larger timeoutMs (up to 60000) or choose a lighter local page.' });
        }
        if (/Executable doesn't exist|browserType.launch/i.test(msg)) {
          return fail(ERROR_CODES.MISSING_TOOL, 'The Chromium browser binary for playwright-core is not installed.', { remedy: 'Run `npx playwright install chromium`, then retry.' });
        }
        return fail(ERROR_CODES.ADAPTER_ERROR, 'The browser check could not be completed.', { remedy: 'Confirm the approved URL answers and playwright-core matches the installed browser.', details: { errorName: error?.name ?? 'Error' } });
      } finally {
        if (browser) { try { await browser.close(); } catch { /* ignore */ } }
      }
    } catch (error) {
      return localFailure(error);
    }
  }

  async function healthCheck(ctx = {}) {
    try {
      const { chromium, resolvedFrom } = await loadPlaywright(ctx);
      if (typeof ctx.playwrightExecutablePath === 'string' && ctx.playwrightExecutablePath.length) {
        const configured = path.resolve(ctx.playwrightExecutablePath);
        if (!existsSync(configured)) {
          return fail(ERROR_CODES.MISSING_TOOL, 'The configured Chromium executable does not exist.', { remedy: 'Point playwrightExecutablePath at an installed Chromium/Chrome-headless-shell binary, or remove it so playwright-core uses its own browser.', details: { moduleSource: resolvedFrom } });
        }
        return ok({ available: true, moduleSource: resolvedFrom, chromiumInstalled: true, executableSource: 'configured' });
      }
      let executable = null;
      try { executable = typeof chromium.executablePath === 'function' ? chromium.executablePath() : null; } catch { executable = null; }
      if (executable && !existsSync(executable)) {
        return fail(ERROR_CODES.MISSING_TOOL, 'playwright-core is installed but its Chromium browser binary is missing.', { remedy: 'Run `npx playwright install chromium` for that playwright-core version, or configure playwrightExecutablePath to an existing Chromium binary.', details: { moduleSource: resolvedFrom } });
      }
      return ok({ available: true, moduleSource: resolvedFrom, chromiumInstalled: true, executableSource: 'playwright-default' });
    } catch (error) {
      return localFailure(error);
    }
  }

  return describeLocal('playwright', actions, { execute, healthCheck, defaultTimeoutMs: 30_000, maxTimeoutMs: 75_000, capabilities: { network: 'approved-origins', process: true } });
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/** All seven local adapters, in catalog order (36–40 + docker/kubernetes). */
export function createLocalAdapters() {
  return [
    createGitAdapter(),
    createPlaywrightAdapter(),
    createSqliteAdapter(),
    createDockerAdapter(),
    createKubernetesAdapter(),
    createBlenderAdapter(),
    createOllamaAdapter(),
  ];
}

export { os as _os };
