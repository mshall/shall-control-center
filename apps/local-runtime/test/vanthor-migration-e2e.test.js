// VANTHOR-MIGRATION-E2E — real legacy profile → `vanthor migrate-data` → canonical
// runtime boot, all inside throwaway temp dirs. Local-only: loopback HTTP and
// local child processes only; no credentials, Keychain, OAuth, live data,
// network, deploy or real user data dirs.
//
// The core test proves the whole hand-off over the actual runtime/CLI:
//   1. `vanthor start` on a temp HOME boots the REAL local-runtime server and
//      creates/migrates its SQLite store at the platform-default legacy
//      profile data dir (<temp-home>/.../shall-control-center/data).
//   2. Synthetic memory + backlog records are created through the running
//      runtime's HTTP API; a synthetic brand.json setting and an attachment
//      file are added; the runtime is stopped cleanly (SQLite WAL checkpointed).
//   3. `vanthor migrate-data --plan --json --source <legacy> --target <new>`
//      is strictly read-only: snapshot (content/sha256/mode/mtime) unchanged,
//      no target, no lock/journal/staging.
//   4. `vanthor migrate-data --apply --yes --json ...` copies the manifest,
//      verifies it, keeps the legacy source byte-identical (same snapshot),
//      and a second apply is an idempotent `already-migrated` no-op.
//   5. `vanthor start` with canonical `VANTHOR_DATA_DIR=<target>` on a dynamic
//      loopback port serves `/api/v1/health` with app "Vanthor"; the synthetic
//      memory, backlog, migrated brand setting and DB readiness are read back
//      through the real runtime HTTP API. After a clean stop the WAL is
//      checkpointed and a copied DB passes `PRAGMA integrity_check`.
//   6. The legacy `SHALL_DATA_DIR=<target>` fallback boots the same data again.
//   7. Nothing under the temporary HOME changed after the legacy profile was
//      built (the platform-default canonical data dir was never created) and
//      synthetic secret env markers never reached stdout/stderr/journal/target.
//
// A second test covers safe refusals: a foreign non-empty target is untouched
// with ERR_TARGET_NOT_EMPTY, equal source/target is refused, relative paths are
// usage errors, and symlink / traversal-shaped entries block the plan.
//
// Run:
//   node --test apps/local-runtime/test/vanthor-migration-e2e.test.js
//
// Optional evidence (writes one JSON file; no secrets):
//   VANTHOR_MIGRATION_E2E_EVIDENCE=reports/evidence/vanthor-migration-e2e/vanthor-migration-e2e.json \
//     node --test apps/local-runtime/test/vanthor-migration-e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { platformCompatPaths, vanthorCompatWorkPaths } from '../src/vanthorDataCompat.js';
import { isLocalRuntimeCommand, isPidAlive, readProcessCommand } from '../../../scripts/shall.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const LAUNCHER = join(REPO, 'apps', 'local-runtime', 'bin', 'vanthor.mjs');

// Node >= 22.5 ships node:sqlite. On anything older the core test cannot open
// or migrate a real store; skip gracefully instead of mocking the runtime.
let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const SKIP = DatabaseSync
  ? false
  : 'Node.js >= 22.5 with node:sqlite is required for the real runtime migration E2E';

// Deliberately distinctive fixture-only marker. Never a credential.
const SYNTHETIC_SECRET = 'VANTHOR_MIGRATION_E2E_SYNTHETIC_NOT_A_SECRET_4f9c1d';
const MEMORY_TITLE = 'VANTHOR-E2E synthetic preference';
const MEMORY_CONTENT = 'VANTHOR-E2E synthetic memory content. Safe fixture only; not a real preference.';
const BACKLOG_NAME = 'VANTHOR-E2E synthetic backlog';
const BACKLOG_DESCRIPTION = 'VANTHOR-E2E synthetic migration fixture only';
const BRAND_TAGLINE = 'VANTHOR-E2E synthetic tagline';

const EVIDENCE_PATH = process.env.VANTHOR_MIGRATION_E2E_EVIDENCE
  ? (isAbsolute(process.env.VANTHOR_MIGRATION_E2E_EVIDENCE)
    ? process.env.VANTHOR_MIGRATION_E2E_EVIDENCE
    : resolve(REPO, process.env.VANTHOR_MIGRATION_E2E_EVIDENCE))
  : null;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/** Minimal environment for every child: the temp HOME is the only user root. */
function tempHomeEnv(home) {
  const env = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    SHALL_COCKPIT_AUTOSTART: '0',
  };
  if (process.platform === 'win32') {
    env.USERPROFILE = home;
    for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT']) {
      if (process.env[key]) env[key] = process.env[key];
    }
  }
  return env;
}

/** Run the real canonical CLI launcher (`vanthor`) and capture its output. */
function runLauncher(args, env, { timeoutMs = 90_000 } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [LAUNCHER, ...args], {
      cwd: REPO,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, timeoutMs);
    timer.unref();
    child.once('error', (error) => { clearTimeout(timer); rejectPromise(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

function parseJsonOutput(result, label) {
  assert.equal(result.signal, null, `${label}: child was signalled (${result.signal})\nstderr: ${result.stderr}`);
  const text = result.stdout.trim();
  assert.ok(text.length > 0, `${label}: expected one JSON object on stdout; got empty stdout\nstderr: ${result.stderr}`);
  assert.equal(text.split('\n').length, 1, `${label}: stdout must be exactly one JSON line\nstdout: ${result.stdout}`);
  try {
    return JSON.parse(text);
  } catch {
    assert.fail(`${label}: stdout was not JSON\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}

/**
 * Full recursive snapshot: type, permission mode, mtime and (for files)
 * size + sha256. Content is read, never printed; no mtime is changed by reads.
 */
function snapshotTree(root, { includeMtime = true } = {}) {
  const out = {};
  const timing = (stat) => (includeMtime ? { mtimeMs: stat.mtimeMs } : {});
  const walk = (absDir, relDir) => {
    const names = readdirSync(absDir).sort();
    for (const name of names) {
      const abs = join(absDir, name);
      const rel = relDir === '' ? name : `${relDir}/${name}`;
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink()) {
        out[rel] = { type: 'symlink' };
      } else if (stat.isDirectory()) {
        out[rel] = { type: 'dir', mode: stat.mode & 0o777, ...timing(stat) };
        walk(abs, rel);
      } else if (stat.isFile()) {
        out[rel] = {
          type: 'file', mode: stat.mode & 0o777, size: stat.size,
          sha256: sha256(readFileSync(abs)), ...timing(stat),
        };
      } else {
        out[rel] = { type: 'other' };
      }
    }
  };
  walk(root, '');
  return out;
}

function waitForPidExit(pid, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  return (async () => {
    while (Date.now() < deadline) {
      if (!isPidAlive(pid)) return true;
      await sleep(50);
    }
    return !isPidAlive(pid);
  })();
}

async function fetchJson(url, label) {
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  const text = await response.text();
  assert.equal(response.status, 200, `${label}: HTTP ${response.status}: ${text.slice(0, 400)}`);
  try {
    return JSON.parse(text);
  } catch {
    assert.fail(`${label}: response was not JSON: ${text.slice(0, 400)}`);
  }
}

function apiUrl(baseUrl, path) {
  return new URL(path, baseUrl).toString();
}

/**
 * Inspect a *copy* of the SQLite file so verification can never add -wal/-shm to
 * the real target. Returns only integrity/readiness booleans and row values.
 */
function inspectDatabaseCopy(dbPath, scratchDir, { memoryId, backlogId } = {}) {
  mkdirSync(scratchDir, { recursive: true });
  const copyPath = join(scratchDir, `integrity-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
  copyFileSync(dbPath, copyPath);
  const db = new DatabaseSync(copyPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
    const foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all().length;
    const journalMode = db.prepare('PRAGMA journal_mode').get().journal_mode;
    const memory = memoryId
      ? db.prepare('SELECT id, title, content, status, pinned FROM memory_entries WHERE id = ?').get(memoryId) ?? null
      : null;
    const backlog = backlogId
      ? db.prepare('SELECT id, name, description FROM backlogs WHERE id = ?').get(backlogId) ?? null
      : null;
    const migrations = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;
    return { integrity, foreignKeyViolations, journalMode, memory, backlog, migrations };
  } finally {
    db.close();
  }
}

function assertManifestMatchesTree(tree, entries, label) {
  const treePaths = Object.keys(tree).sort();
  const entryPaths = entries.map((entry) => entry.path).sort();
  assert.deepEqual(treePaths, entryPaths, `${label}: tree must contain exactly the planned manifest entries`);
  for (const entry of entries) {
    const actual = tree[entry.path];
    assert.ok(actual, `${label}: missing ${entry.path}`);
    if (entry.type === 'dir') {
      assert.equal(actual.type, 'dir', `${label}: ${entry.path} must be a directory`);
    } else {
      assert.equal(entry.type, 'file');
      assert.equal(actual.type, 'file', `${label}: ${entry.path} must be a file`);
      assert.equal(actual.size, entry.size, `${label}: size mismatch for ${entry.path}`);
      assert.equal(actual.sha256, entry.sha256, `${label}: sha256 mismatch for ${entry.path}`);
      assert.ok(actual.size > 0, `${label}: ${entry.path} should not be empty`);
    }
    if (process.platform !== 'win32') {
      assert.equal(actual.mode, entry.mode, `${label}: mode mismatch for ${entry.path}`);
    }
  }
}

/** Always stop only the runtime PIDs this test started, then remove its temp root. */
function registerRuntimeCleanup(t, root, active) {
  t.after(async () => {
    for (const [pid, env] of [...active.entries()]) {
      try {
        await runLauncher(['stop', '--json'], env, { timeoutMs: 20_000 });
      } catch { /* best effort; explicit ownership check below */ }
      if (isPidAlive(pid) && isLocalRuntimeCommand(readProcessCommand(pid), REPO)) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
      }
      active.delete(pid);
    }
    rmSync(root, { recursive: true, force: true });
  });
}

test('VANTHOR-MIGRATION-E2E: real legacy runtime profile → migrate-data plan/apply/idempotent → canonical & legacy env runtime boots', {
  skip: SKIP,
  timeout: 300_000,
}, async (t) => {
  const startedAt = Date.now();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vanthor-migration-e2e-')));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const baseEnv = tempHomeEnv(home);
  const paths = platformCompatPaths({ platform: process.platform, env: baseEnv, home });
  const legacyProfile = paths.legacy.find((profile) => profile.id === 'stable');
  const legacyData = legacyProfile.dataDir;
  const canonicalDefault = paths.canonicalDataDir;
  const target = join(root, 'migrated-vanthor-data');
  const active = new Map();
  registerRuntimeCleanup(t, root, active);

  // Synthetic secret markers are ONLY handed to migrate-data (never to the
  // runtime, where SHALL_API_TOKEN would turn on bearer auth).
  const secretEnv = {
    ...baseEnv,
    SHALL_API_TOKEN: SYNTHETIC_SECRET,
    SHALL_GOOGLE_CLIENT_SECRET: SYNTHETIC_SECRET,
    SHALL_BACKUP_PASSPHRASE: SYNTHETIC_SECRET,
    VANTHOR_E2E_SYNTHETIC_SENTINEL: SYNTHETIC_SECRET,
  };

  async function startRuntime(env, label) {
    const result = await runLauncher(['start', '--port', '0', '--json'], env);
    assert.equal(result.code, 0, `${label}: start failed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.equal(result.stderr, '', `${label}: start --json wrote to stderr: ${result.stderr}`);
    assert.equal(result.stdout.includes(SYNTHETIC_SECRET), false, `${label}: start output leaked a synthetic secret marker`);
    const json = parseJsonOutput(result, `${label} start`);
    assert.equal(json.ok, true, label);
    assert.equal(json.state, 'running', label);
    assert.equal(json.host, '127.0.0.1', label);
    assert.ok(Number.isInteger(json.pid) && json.pid > 1, `${label}: expected a real child pid`);
    assert.ok(Number.isInteger(json.port) && json.port > 0, `${label}: expected a dynamic loopback port`);
    assert.equal(json.url, `http://127.0.0.1:${json.port}/`, label);
    active.set(json.pid, env);
    return json;
  }

  async function stopRuntime(started, env, label) {
    const result = await runLauncher(['stop', '--json'], env);
    assert.equal(result.code, 0, `${label}: stop failed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.equal(result.stderr, '', `${label}: stop --json wrote to stderr: ${result.stderr}`);
    const json = parseJsonOutput(result, `${label} stop`);
    assert.equal(json.ok, true, label);
    assert.equal(json.state, 'stopped', label);
    assert.equal(json.stopped, true, label);
    assert.equal(json.pid, started.pid, label);
    assert.equal(json.forced, false, `${label}: stop must be graceful, not forced`);
    assert.equal(json.hardKilled, false, `${label}: stop must not SIGKILL`);
    assert.equal(json.healthVerified, true, `${label}: stop must verify health before signalling`);
    active.delete(started.pid);
    assert.equal(await waitForPidExit(started.pid), true, `${label}: runtime pid ${started.pid} is still alive`);
  }

  async function expectHealth(baseUrl, expectedDir, label) {
    const health = await fetchJson(apiUrl(baseUrl, 'api/v1/health'), `${label} health`);
    assert.equal(health.status, 'ok', label);
    assert.equal(health.app, 'Vanthor', `${label}: health.app must be the canonical Vanthor name`);
    assert.equal(health.dataProfile.dataDir, expectedDir, `${label}: runtime must read the expected data dir`);
    assert.equal(health.dataProfile.id, basename(expectedDir), `${label}: dataProfile.id is the data-dir basename`);
    return health;
  }

  // -------------------------------------------------------------------------
  // 1. Build a realistic legacy installed profile with the real CLI/runtime.
  // -------------------------------------------------------------------------
  assert.equal(existsSync(legacyData), false, 'precondition: legacy data dir must not exist yet');
  assert.equal(existsSync(canonicalDefault), false, 'precondition: platform-default canonical data dir must not exist');
  assert.equal(existsSync(target), false, 'precondition: explicit target must not exist');

  const legacyStart = await startRuntime(baseEnv, 'legacy');
  t.diagnostic(`legacy runtime: pid=${legacyStart.pid} port=${legacyStart.port}`);
  assert.equal(legacyStart.pidFile, join(legacyProfile.appRoot, 'run', 'local-runtime.json'), 'legacy startup must use the temp HOME default paths');
  assert.equal(legacyStart.logFile, join(legacyProfile.appRoot, 'logs', 'local-runtime.log'), 'legacy startup must use the temp HOME default log path');
  await expectHealth(legacyStart.url, legacyData, 'legacy');

  // Synthetic, non-sensitive rows created through the actual runtime HTTP API.
  const memoryResponse = await fetch(apiUrl(legacyStart.url, 'api/v1/memory'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      title: MEMORY_TITLE,
      content: MEMORY_CONTENT,
      scope: 'personal',
      kind: 'explicit_owner_instruction',
      pinned: true,
    }),
  });
  assert.equal(memoryResponse.status, 201, `memory create: HTTP ${memoryResponse.status}`);
  const memory = await memoryResponse.json();
  assert.equal(memory.title, MEMORY_TITLE);
  assert.equal(memory.status, 'approved');

  const backlogResponse = await fetch(apiUrl(legacyStart.url, 'api/v1/backlogs'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: BACKLOG_NAME,
      scopeType: 'workspace',
      scopeId: 'w_shall',
      description: BACKLOG_DESCRIPTION,
    }),
  });
  assert.equal(backlogResponse.status, 201, `backlog create: HTTP ${backlogResponse.status}`);
  const backlog = await backlogResponse.json();
  assert.equal(backlog.name, BACKLOG_NAME);

  const legacyMemories = await fetchJson(apiUrl(legacyStart.url, 'api/v1/memory'), 'legacy memory list');
  assert.ok(legacyMemories.memories.some((entry) => entry.id === memory.id && entry.status === 'approved' && entry.title === MEMORY_TITLE));
  const legacyBacklogs = await fetchJson(apiUrl(legacyStart.url, 'api/v1/backlogs'), 'legacy backlog list');
  assert.ok(legacyBacklogs.backlogs.some((entry) => entry.id === backlog.id && entry.name === BACKLOG_NAME));

  await stopRuntime(legacyStart, baseEnv, 'legacy');
  assert.equal(existsSync(join(legacyProfile.appRoot, 'run', 'local-runtime.json')), false, 'clean stop removes the PID metadata');
  assert.equal(existsSync(join(legacyData, 'shall-control-center.db')), true, 'runtime boot must have created the SQLite store');
  assert.equal(existsSync(join(legacyData, 'shall-control-center.db-wal')), false, 'clean stop must checkpoint the WAL');
  assert.equal(existsSync(join(legacyData, 'shall-control-center.db-shm')), false, 'clean stop must remove the WAL shm');

  // A synthetic config/setting file (read by the real runtime via /api/v1/brand)
  // and a plain attachment file, both non-secret and non-sensitive.
  const brandConfig = { tagline: BRAND_TAGLINE, defaultTheme: 'dark' };
  writeFileSync(join(legacyData, 'brand.json'), `${JSON.stringify(brandConfig, null, 2)}\n`);
  chmodSync(join(legacyData, 'brand.json'), 0o600);
  const noteRel = 'attachments/nested/note.txt';
  mkdirSync(join(legacyData, 'attachments', 'nested'), { recursive: true });
  writeFileSync(join(legacyData, ...noteRel.split('/')), 'VANTHOR-E2E synthetic attachment note. Safe fixture only.\n');
  chmodSync(join(legacyData, 'attachments', 'nested'), 0o750);
  chmodSync(join(legacyData, ...noteRel.split('/')), 0o640);

  // -------------------------------------------------------------------------
  // 2. Read-only plan: snapshot unchanged, no target, no work files.
  // -------------------------------------------------------------------------
  const sourceBefore = snapshotTree(legacyData);
  const homeBefore = snapshotTree(home);
  const rootBeforePlan = snapshotTree(root);
  const work = vanthorCompatWorkPaths(target);

  const planResult = await runLauncher([
    'migrate-data', '--plan', '--json', '--source', legacyData, '--target', target,
  ], secretEnv);
  assert.equal(planResult.code, 0, `plan failed\nstdout: ${planResult.stdout}\nstderr: ${planResult.stderr}`);
  assert.equal(planResult.stderr, '', 'plan --json must not write prose to stderr');
  assert.equal(planResult.stdout.includes(SYNTHETIC_SECRET), false, 'plan output must never print synthetic secret env values');
  const plan = parseJsonOutput(planResult, 'plan');
  assert.equal(plan.ok, true);
  assert.equal(plan.command, 'migrate-data');
  assert.equal(plan.mode, 'plan');
  assert.equal(plan.applied, false);
  assert.equal(plan.exitCode, 0);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.code, null);
  assert.equal(plan.sourceDir, legacyData);
  assert.equal(plan.targetDir, target);
  assert.match(plan.planId, /^mig_[0-9a-f]{24}$/);
  assert.equal(plan.counts.blocked, 0);
  assert.equal(plan.counts.excluded, 0);
  assert.deepEqual(plan.blocked, []);
  assert.deepEqual(plan.excluded, []);
  assert.equal(plan.entries.length, plan.counts.files + plan.counts.directories);
  assert.equal(plan.counts.files, Object.values(sourceBefore).filter((entry) => entry.type === 'file').length);
  assert.equal(plan.counts.directories, Object.values(sourceBefore).filter((entry) => entry.type === 'dir').length);
  assert.equal(plan.counts.bytes, Object.values(sourceBefore).filter((entry) => entry.type === 'file').reduce((sum, entry) => sum + entry.size, 0));
  assert.ok(plan.entries.some((entry) => entry.path === 'shall-control-center.db' && entry.type === 'file'), 'the real SQLite store must be in the manifest');
  assert.ok(plan.entries.some((entry) => entry.path === 'brand.json' && entry.type === 'file'), 'the synthetic brand setting must be in the manifest');
  assert.ok(plan.entries.some((entry) => entry.path === noteRel && entry.type === 'file'), 'the synthetic attachment must be in the manifest');
  assertManifestMatchesTree(sourceBefore, plan.entries, 'plan vs legacy source');
  assert.deepEqual(snapshotTree(root), rootBeforePlan, 'plan must be strictly read-only (full root snapshot incl. mode+mtime)');
  assert.equal(existsSync(target), false, 'plan must not create the target');
  assert.equal(existsSync(work.journalPath), false, 'plan must not create a journal');
  assert.equal(existsSync(work.stagingPath), false, 'plan must not create staging');
  assert.equal(existsSync(work.lockPath), false, 'plan must not leave a lock');

  // -------------------------------------------------------------------------
  // 3. Confirmed apply: verified copy, legacy source preserved byte-for-byte.
  // -------------------------------------------------------------------------
  const applyResult = await runLauncher([
    'migrate-data', '--apply', '--yes', '--json', '--source', legacyData, '--target', target,
  ], secretEnv);
  assert.equal(applyResult.code, 0, `apply failed\nstdout: ${applyResult.stdout}\nstderr: ${applyResult.stderr}`);
  assert.equal(applyResult.stderr, '', 'apply --json must not write prose to stderr');
  assert.equal(applyResult.stdout.includes(SYNTHETIC_SECRET), false, 'apply output must never print synthetic secret env values');
  const applied = parseJsonOutput(applyResult, 'apply');
  assert.equal(applied.ok, true);
  assert.equal(applied.mode, 'apply');
  assert.equal(applied.exitCode, 0);
  assert.equal(applied.status, 'migrated');
  assert.equal(applied.applied, true);
  assert.equal(applied.migrated, true);
  assert.equal(applied.verified, true);
  assert.equal(applied.phase, 'complete');
  assert.equal(applied.planId, plan.planId);
  assert.equal(applied.counts.entries, plan.entries.length);
  assert.equal(applied.counts.files, plan.counts.files);
  assert.equal(applied.counts.directories, plan.counts.directories);
  assert.equal(applied.counts.bytes, plan.counts.bytes);
  assert.equal(applied.counts.copied, plan.counts.files, 'every planned file must be copied on the first run');
  assert.equal(applied.counts.verifiedExisting, 0);
  assert.equal(applied.journalPath, work.journalPath);
  assert.equal(existsSync(work.journalPath), true, 'a complete journal must be recorded beside the target');
  assert.equal(existsSync(work.lockPath), false, 'the migration lock must be released');
  assert.equal(existsSync(work.stagingPath), false, 'staging must be renamed onto the target, not left behind');

  const journalText = readFileSync(work.journalPath, 'utf8');
  assert.equal(journalText.includes(SYNTHETIC_SECRET), false, 'journal must never contain synthetic secret env values');
  const journal = JSON.parse(journalText);
  assert.equal(journal.phase, 'complete');
  assert.equal(journal.planId, plan.planId);
  assert.equal(journal.entries.length, plan.entries.length);

  // Legacy source keeps content, sha256, mode and mtime — nothing written.
  assert.deepEqual(snapshotTree(legacyData), sourceBefore, 'legacy source must be byte/mode/mtime identical after apply');

  // Target contains exactly the manifest entries, each verified.
  const targetAfterApply = snapshotTree(target);
  assertManifestMatchesTree(targetAfterApply, plan.entries, 'target after apply');
  assert.equal(existsSync(join(target, 'shall-control-center.db-wal')), false, 'no WAL file may be copied');

  const dbAfterApply = inspectDatabaseCopy(join(target, 'shall-control-center.db'), join(root, 'inspect'), {
    memoryId: memory.id, backlogId: backlog.id,
  });
  assert.deepEqual(dbAfterApply.integrity, ['ok'], 'target SQLite integrity_check must be ok right after apply');
  assert.equal(dbAfterApply.foreignKeyViolations, 0);
  assert.equal(dbAfterApply.journalMode, 'wal');
  assert.equal(dbAfterApply.memory?.title, MEMORY_TITLE);
  assert.equal(dbAfterApply.memory?.content, MEMORY_CONTENT);
  assert.equal(dbAfterApply.memory?.status, 'approved');
  assert.equal(dbAfterApply.backlog?.name, BACKLOG_NAME);
  assert.ok(dbAfterApply.migrations > 0, 'the migrated DB must carry applied schema migrations');

  // -------------------------------------------------------------------------
  // 4. Idempotent second apply: verified no-op, source + target unchanged.
  // -------------------------------------------------------------------------
  const beforeRerun = { source: snapshotTree(legacyData), target: snapshotTree(target) };
  const rerunResult = await runLauncher([
    'migrate-data', '--apply', '--yes', '--json', '--source', legacyData, '--target', target,
  ], secretEnv);
  assert.equal(rerunResult.code, 0, `idempotent apply failed\nstdout: ${rerunResult.stdout}\nstderr: ${rerunResult.stderr}`);
  assert.equal(rerunResult.stderr, '', 'idempotent apply --json must not write prose to stderr');
  assert.equal(rerunResult.stdout.includes(SYNTHETIC_SECRET), false);
  const rerun = parseJsonOutput(rerunResult, 'idempotent apply');
  assert.equal(rerun.ok, true);
  assert.equal(rerun.exitCode, 0);
  assert.equal(rerun.status, 'already-migrated');
  assert.equal(rerun.applied, false);
  assert.equal(rerun.migrated, false);
  assert.equal(rerun.verified, true);
  assert.equal(rerun.planId, plan.planId);
  assert.equal(rerun.counts.copied, 0, 'idempotent rerun must copy nothing');
  assert.equal(rerun.counts.verifiedExisting, plan.counts.files);
  assert.deepEqual(snapshotTree(legacyData), beforeRerun.source, 'idempotent rerun must not touch the legacy source');
  assert.deepEqual(snapshotTree(target), beforeRerun.target, 'idempotent rerun must not touch the migrated target');

  // -------------------------------------------------------------------------
  // 5. Boot the migrated target through the canonical VANTHOR_DATA_DIR env.
  // -------------------------------------------------------------------------
  const canonicalEnv = { ...baseEnv, VANTHOR_DATA_DIR: target };
  const targetStart = await startRuntime(canonicalEnv, 'canonical-target');
  t.diagnostic(`canonical target runtime: pid=${targetStart.pid} port=${targetStart.port}`);
  assert.equal(targetStart.pidFile, join(target, 'run', 'local-runtime.json'), 'VANTHOR_DATA_DIR must select the target run dir');
  assert.equal(targetStart.logFile, join(target, 'logs', 'local-runtime.log'), 'VANTHOR_DATA_DIR must select the target log dir');
  await expectHealth(targetStart.url, target, 'canonical-target');

  const brand = await fetchJson(apiUrl(targetStart.url, 'api/v1/brand'), 'target brand');
  assert.equal(brand.appName, 'Vanthor');
  assert.equal(brand.tagline, BRAND_TAGLINE, 'migrated brand.json setting must be read by the real runtime');
  assert.equal(brand.defaultTheme, 'dark');

  const readiness = await fetchJson(apiUrl(targetStart.url, 'api/v1/readiness'), 'target readiness');
  assert.equal(readiness.ready, true);
  assert.ok(Array.isArray(readiness.migrations) && readiness.migrations.length > 0);

  const targetMemories = await fetchJson(apiUrl(targetStart.url, 'api/v1/memory'), 'target memory list');
  const migratedMemory = targetMemories.memories.find((entry) => entry.id === memory.id);
  assert.ok(migratedMemory, 'the synthetic memory must be readable through the migrated runtime API');
  assert.equal(migratedMemory.title, MEMORY_TITLE);
  assert.equal(migratedMemory.content, MEMORY_CONTENT);
  assert.equal(migratedMemory.scope, 'personal');
  assert.equal(migratedMemory.status, 'approved');
  assert.equal(migratedMemory.pinned, true);

  const targetBacklogs = await fetchJson(apiUrl(targetStart.url, 'api/v1/backlogs'), 'target backlog list');
  const migratedBacklog = targetBacklogs.backlogs.find((entry) => entry.id === backlog.id);
  assert.ok(migratedBacklog, 'the synthetic backlog must be readable through the migrated runtime API');
  assert.equal(migratedBacklog.name, BACKLOG_NAME);
  assert.equal(migratedBacklog.description, BACKLOG_DESCRIPTION);

  await stopRuntime(targetStart, canonicalEnv, 'canonical-target');
  assert.equal(existsSync(join(target, 'shall-control-center.db-wal')), false, 'clean stop of the migrated runtime must checkpoint the WAL');
  assert.equal(existsSync(join(target, 'shall-control-center.db-shm')), false, 'clean stop removes the WAL shm');

  const dbAfterBoot = inspectDatabaseCopy(join(target, 'shall-control-center.db'), join(root, 'inspect'), {
    memoryId: memory.id, backlogId: backlog.id,
  });
  assert.deepEqual(dbAfterBoot.integrity, ['ok'], 'target SQLite integrity_check must be ok after the migrated runtime stopped');
  assert.equal(dbAfterBoot.foreignKeyViolations, 0);
  assert.equal(dbAfterBoot.journalMode, 'wal');
  assert.equal(dbAfterBoot.memory?.status, 'approved');
  assert.equal(dbAfterBoot.backlog?.name, BACKLOG_NAME);

  // -------------------------------------------------------------------------
  // 6. Legacy SHALL_DATA_DIR fallback still boots the same migrated data.
  // -------------------------------------------------------------------------
  const fallbackEnv = { ...baseEnv, SHALL_DATA_DIR: target };
  assert.equal(Object.prototype.hasOwnProperty.call(fallbackEnv, 'VANTHOR_DATA_DIR'), false);
  const fallbackStart = await startRuntime(fallbackEnv, 'legacy-shall-data-dir');
  t.diagnostic(`SHALL_DATA_DIR fallback runtime: pid=${fallbackStart.pid} port=${fallbackStart.port}`);
  assert.equal(fallbackStart.pidFile, join(target, 'run', 'local-runtime.json'));
  await expectHealth(fallbackStart.url, target, 'legacy-shall-data-dir');
  const fallbackMemories = await fetchJson(apiUrl(fallbackStart.url, 'api/v1/memory'), 'fallback memory list');
  assert.ok(fallbackMemories.memories.some((entry) => entry.id === memory.id && entry.title === MEMORY_TITLE));
  const fallbackBacklogs = await fetchJson(apiUrl(fallbackStart.url, 'api/v1/backlogs'), 'fallback backlog list');
  assert.ok(fallbackBacklogs.backlogs.some((entry) => entry.id === backlog.id && entry.name === BACKLOG_NAME));
  await stopRuntime(fallbackStart, fallbackEnv, 'legacy-shall-data-dir');
  assert.equal(existsSync(join(target, 'shall-control-center.db-wal')), false, 'fallback clean stop must checkpoint the WAL');
  assert.equal(existsSync(join(target, 'shall-control-center.db-shm')), false);

  // -------------------------------------------------------------------------
  // 7. Defaults untouched + secret scan + result summary.
  // -------------------------------------------------------------------------
  assert.equal(existsSync(canonicalDefault), false, 'the platform-default canonical data dir must never be created by an explicit migration');
  assert.deepEqual(snapshotTree(home), homeBefore, 'nothing under the temp HOME outside the explicit work may change');
  assert.deepEqual(snapshotTree(legacyData), sourceBefore, 'legacy source must still be byte/mode/mtime identical after all boots');
  for (const result of [planResult, applyResult, rerunResult]) {
    assert.equal(`${result.stdout}${result.stderr}`.includes(SYNTHETIC_SECRET), false, 'no synthetic secret marker may be printed');
  }

  const durationMs = Date.now() - startedAt;
  t.diagnostic(`VANTHOR-MIGRATION-E2E completed in ${durationMs}ms`);
  if (EVIDENCE_PATH) {
    const evidence = {
      schema: 'vanthor.migration-e2e.evidence.v1',
      workstream: 'VANTHOR-MIGRATION-E2E',
      generatedAt: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      durationMs,
      legacyProfileBuiltByRuntime: true,
      plan: { status: plan.status, counts: plan.counts, planId: plan.planId },
      apply: {
        status: applied.status, verified: applied.verified, phase: applied.phase,
        counts: applied.counts, journalPhase: journal.phase,
      },
      idempotentRerun: {
        status: rerun.status, applied: rerun.applied, copied: rerun.counts.copied,
        verifiedExisting: rerun.counts.verifiedExisting,
      },
      targetBoot: {
        env: 'VANTHOR_DATA_DIR', healthApp: 'Vanthor', dataDirMatched: true,
        brandTaglineMigrated: true, brandDefaultTheme: 'dark',
        memoryReadable: true, backlogReadable: true, readiness: readiness.ready,
      },
      fallbackBoot: { env: 'SHALL_DATA_DIR', healthApp: 'Vanthor', dataDirMatched: true, memoryReadable: true, backlogReadable: true },
      integrity: {
        afterApply: dbAfterApply.integrity[0], afterBootStop: dbAfterBoot.integrity[0],
        foreignKeyViolations: dbAfterBoot.foreignKeyViolations,
        walCleanAfterStop: true, migrations: dbAfterBoot.migrations,
      },
      snapshots: {
        sourceUnchanged: true, planReadOnly: true, targetManifestMatchesPlan: true,
        idempotentRerunNoop: true, defaultCanonicalDataDirUntouched: true, tempHomeOutsideWorkUnchanged: true,
      },
      secrets: { syntheticEnvMarkerLeaked: false },
    };
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  }
});

test('VANTHOR-MIGRATION-E2E: refusals leave source and foreign targets untouched (foreign target, equal paths, relative path, symlink, traversal)', {
  skip: SKIP,
  timeout: 120_000,
}, async (t) => {
  const startedAt = Date.now();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vanthor-migration-e2e-refusal-')));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const baseEnv = tempHomeEnv(home);
  const secretEnv = { ...baseEnv, SHALL_API_TOKEN: SYNTHETIC_SECRET, SHALL_BACKUP_PASSPHRASE: SYNTHETIC_SECRET };
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const source = join(root, 'legacy-data');
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, 'shall-control-center.db'), 'not-a-real-db: synthetic refusal fixture\n');
  writeFileSync(join(source, 'config.json'), '{"synthetic":true}\n');
  const target = join(root, 'foreign-target');
  mkdirSync(target);
  writeFileSync(join(target, 'keep-me.txt'), 'foreign target sentinel: must never be overwritten\n');
  const sourceBefore = snapshotTree(source);
  const targetBefore = snapshotTree(target);

  // A non-empty foreign target is refused by apply and left untouched.
  const foreign = await runLauncher([
    'migrate-data', '--apply', '--yes', '--json', '--source', source, '--target', target,
  ], secretEnv);
  assert.equal(foreign.code, 4, `foreign target must exit 4\nstdout: ${foreign.stdout}\nstderr: ${foreign.stderr}`);
  assert.equal(foreign.stdout.includes(SYNTHETIC_SECRET), false);
  const foreignJson = parseJsonOutput(foreign, 'foreign target');
  assert.equal(foreignJson.ok, false);
  assert.equal(foreignJson.exitCode, 4);
  assert.equal(foreignJson.status, 'blocked');
  assert.equal(foreignJson.code, 'ERR_TARGET_NOT_EMPTY');
  assert.equal(foreignJson.applied, false);
  assert.equal(foreignJson.migrated, false);
  assert.deepEqual(snapshotTree(source), sourceBefore, 'refused apply must not touch the source');
  assert.deepEqual(snapshotTree(target), targetBefore, 'refused apply must not touch the foreign target');
  const work = vanthorCompatWorkPaths(target);
  assert.equal(existsSync(work.journalPath), false, 'refusal must not create a journal');
  assert.equal(existsSync(work.stagingPath), false, 'refusal must not create staging');
  assert.equal(existsSync(work.lockPath), false, 'refusal must release its lock');
  assert.equal(readdirSync(root).filter((name) => name.startsWith('.vanthor-data-compat.')).length, 0, 'refusal must leave no helper work files');

  // Equal source and target are refused before any filesystem work.
  const equal = await runLauncher([
    'migrate-data', '--plan', '--json', '--source', source, '--target', source,
  ], secretEnv);
  assert.equal(equal.code, 4, `equal paths must exit 4\nstdout: ${equal.stdout}\nstderr: ${equal.stderr}`);
  const equalJson = parseJsonOutput(equal, 'equal source/target');
  assert.equal(equalJson.ok, false);
  assert.equal(equalJson.exitCode, 4);
  assert.equal(equalJson.status, 'blocked');
  assert.equal(equalJson.code, 'ERR_SOURCE_EQUALS_TARGET');
  assert.deepEqual(snapshotTree(source), sourceBefore, 'equal-path refusal must not touch the source');

  // Relative --source is a usage error (exit 2) and writes nothing.
  const neverCreated = join(root, 'never-created');
  const relative = await runLauncher([
    'migrate-data', '--plan', '--json', '--source', 'legacy-data', '--target', neverCreated,
  ], secretEnv);
  assert.equal(relative.code, 2, `relative path must exit 2\nstdout: ${relative.stdout}\nstderr: ${relative.stderr}`);
  const relativeJson = parseJsonOutput(relative, 'relative source');
  assert.equal(relativeJson.ok, false);
  assert.equal(relativeJson.code, 2);
  assert.match(String(relativeJson.error), /absolute/i);
  assert.equal(relative.stdout.includes(SYNTHETIC_SECRET), false);
  assert.equal(existsSync(neverCreated), false, 'usage refusal must not create the target');

  if (process.platform !== 'win32') {
    // A symlink anywhere in the manifest blocks the plan (never followed).
    const symlinkSource = join(root, 'symlink-source');
    mkdirSync(symlinkSource);
    writeFileSync(join(symlinkSource, 'ok.txt'), 'ok\n');
    symlinkSync(join(symlinkSource, 'ok.txt'), join(symlinkSource, 'link.txt'));
    const symlinkTarget = join(root, 'symlink-target');
    const symlinkPlan = await runLauncher([
      'migrate-data', '--plan', '--json', '--source', symlinkSource, '--target', symlinkTarget,
    ], secretEnv);
    assert.equal(symlinkPlan.code, 4, `symlink source must exit 4\nstdout: ${symlinkPlan.stdout}\nstderr: ${symlinkPlan.stderr}`);
    const symlinkJson = parseJsonOutput(symlinkPlan, 'symlink source');
    assert.equal(symlinkJson.ok, false);
    assert.equal(symlinkJson.status, 'blocked');
    assert.equal(symlinkJson.code, 'ERR_SYMLINK_REFUSED');
    assert.ok(symlinkJson.blocked.some((entry) => entry.path === 'link.txt' && entry.code === 'ERR_SYMLINK_REFUSED'));
    assert.equal(existsSync(symlinkTarget), false, 'symlink-blocked plan must not create its target');

    // A relative path carrying a backslash / parent traversal is refused as
    // unsafe by the pure path classifier before any entry is copied.
    const traversalSource = join(root, 'traversal-source');
    mkdirSync(traversalSource);
    writeFileSync(join(traversalSource, 'ok.txt'), 'ok\n');
    writeFileSync(join(traversalSource, 'evil\\..\\escape.txt'), 'traversal-shaped filename fixture\n');
    const traversalTarget = join(root, 'traversal-target');
    const traversalPlan = await runLauncher([
      'migrate-data', '--plan', '--json', '--source', traversalSource, '--target', traversalTarget,
    ], secretEnv);
    assert.equal(traversalPlan.code, 4, `traversal-shaped name must exit 4\nstdout: ${traversalPlan.stdout}\nstderr: ${traversalPlan.stderr}`);
    const traversalJson = parseJsonOutput(traversalPlan, 'traversal source');
    assert.equal(traversalJson.ok, false);
    assert.equal(traversalJson.status, 'blocked');
    assert.equal(traversalJson.code, 'ERR_TRAVERSAL_REFUSED');
    assert.ok(traversalJson.blocked.some((entry) => entry.code === 'ERR_TRAVERSAL_REFUSED'));
    assert.equal(existsSync(traversalTarget), false, 'traversal-blocked plan must not create its target');
  }

  t.diagnostic(`VANTHOR-MIGRATION-E2E refusal checks completed in ${Date.now() - startedAt}ms`);
});
