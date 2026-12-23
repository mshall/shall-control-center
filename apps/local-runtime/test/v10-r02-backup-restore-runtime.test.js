// V10 R02 / V7 C4 — independent runtime encrypted-backup / restore drill.
//
// Opt-in only; the default run is skipped:
//
//   SHALL_V10_R02_BACKUP_DRILL=1 node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js
//
// SHALL_V10_R02_BACKUP_DRILL_EVIDENCE may override the evidence output path.
//
// Independent validation only: no source file is edited by this slice.
//
// What runs (all synthetic, all temp):
//   - a temp local runtime with a temp SQLite file through all 68 migrations,
//     a temp dataDir and the real loopback test IdP owner sign-in flow;
//   - synthetic owner state: a project, a redacted context entry, owner profile
//     files with distinct modes, secret-named attachments, a device row,
//     pairing token row, inline secret settings and audit rows;
//   - the real owner-only V7 encrypted-backup HTTP API: source catalog,
//     create, verify, wrong passphrase, archive tamper, preview, stage,
//     restore-dir commit, explicit replace + live commit, epoch gate,
//     retention plan/apply, restart-free state checks;
//   - the legacy offline full-SQLite encrypted backup API (packages/shall-backup
//     index: createBackup/verifyBackup/restoreBackup) into an isolated temp dir,
//     with a real restore and row-level comparison;
//   - the merged pure restoreDrill evaluator against HONEST runtime-shaped
//     evidence, to record where the product runtime does not satisfy the pure
//     contract (it is expected to block; the blockers are reported as findings).
//
// It never touches the owner runtime, real Kiorly data or any real account.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, statfsSync, utimesSync, writeFileSync, chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { decryptEncryptedBackup } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  createBackup, verifyBackup, restoreBackup, decrypt as decryptLegacyArchive,
} from '../../../packages/shall-backup/src/index.js';
import {
  createRestoreDrillPlan, evaluateRestoreRehearsal,
} from '../../../packages/shall-product/src/restoreDrill.js';
import {
  V7_BACKUP_STATE_KEY, V7_BACKUP_ARCHIVE_DIR, V7_BACKUP_STAGING_DIR, V7_BACKUP_RESTORE_DIR,
} from '../src/v7ContextBackup.js';

const RUN = process.env.SHALL_V10_R02_BACKUP_DRILL === '1';
const SKIP = RUN ? false : 'opt-in V10 R02 runtime backup/restore drill: set SHALL_V10_R02_BACKUP_DRILL=1';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const MIGRATION_COUNT = readdirSync(path.join(REPO_ROOT, 'packages/shall-store/migrations'))
  .filter((file) => file.endsWith('.sql')).length;
const EVIDENCE_RAW = process.env.SHALL_V10_R02_BACKUP_DRILL_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW
  ? path.resolve(process.cwd(), EVIDENCE_RAW)
  : path.join(REPO_ROOT, 'reports/evidence/v10-r02-backup-restore-runtime-2026-12-23.json');

const WORKER = 'w350-backup-restore-drill';
const BRANCH = 'swarm/v10-r02-backup-restore-runtime-drill';
const BASE_COMMIT = '89cc4c2';
const TIMELINE = Object.freeze({ treeId: 'tree-5b69afa374319480', task: 'SW-350/R02/C4' });

const T = (value) => Date.parse(value);
const BASE = T('2026-12-23T04:00:00Z');
const STRONG = 'synthetic-w350-backup-drill-passphrase-2026';
const OTHER = 'synthetic-w350-wrong-passphrase-2026';
const SOURCE_PROFILE_ID = 'profile-w350-runtime-source';
const ISOLATED_PROFILE_ID = 'profile-w350-isolated-harness';
const LEGACY_SOURCE_PROFILE_ID = 'profile-w350-legacy-source';
const LEGACY_TARGET_PROFILE_ID = 'profile-w350-legacy-target';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-w350-backup-drill-owner',
  email: 'w350-backup-drill-owner@example.invalid',
  email_verified: true,
  name: 'W350 Backup Drill Owner',
  picture: 'https://example.invalid/w350-owner.png',
});
const CLIENT_ID = '1234567890-w350drill.apps.googleusercontent.com';
const CLIENT_SECRET = 'w350-backup-drill-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_ID = `w350-uid-${typeof process.getuid === 'function' ? process.getuid() : 'na'}`;
const GROUP_ID = `w350-gid-${typeof process.getgid === 'function' ? process.getgid() : 'na'}`;

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const sha256Text = (text) => sha256Hex(Buffer.from(String(text), 'utf8'));
const iso = (ms) => new Date(ms).toISOString();
const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
const sorted = (list) => [...list].sort();
const round3 = (value) => Math.round(value * 1000) / 1000;

function setCookieValue(response, name) {
  const lines = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const line of lines) {
    const pair = line.split(';')[0];
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    if (pair.slice(0, eq).trim() !== name) continue;
    return pair.slice(eq + 1).trim();
  }
  return null;
}

async function api(app, method, apiPath, { cookie = null, body = undefined } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${apiPath}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, body: json, text, headers: res.headers };
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

async function linkIdentity(runtime, subject) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w350-backup-drill-fixture-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject,
    idempotencyKey: 'w350-backup-drill-owner-link',
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w350-backup-drill-fixture-verified-identity' },
  });
}

async function signInOwner(runtime) {
  const startRes = await api(runtime.app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `google start failed: ${startRes.text.slice(0, 300)}`);
  const binding = setCookieValue(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a shall_auth_binding cookie');
  const authorizationUrl = new URL(startRes.body.authorizationUrl);
  assert.equal(authorizationUrl.hostname, '127.0.0.1', 'test IdP authorization URL must be loopback only');
  const authorize = await fetch(authorizationUrl, { redirect: 'manual' });
  assert.equal(authorize.status, 302, `loopback IdP authorize returned ${authorize.status}`);
  const callbackUrl = new URL(authorize.headers.get('location'), 'http://localhost');
  const callbackRes = await runtime.app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback returned ${callbackRes.status}`);
  const session = setCookieValue(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a shall_web_session cookie');
  return { cookie: `shall_web_session=${session}`, sessionToken: session };
}

function writeSeeded(abs, text, mode = 0o644) {
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  chmodSync(abs, mode);
}

function writeNewer(abs, text) {
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  const future = new Date(Date.now() + 60_000);
  utimesSync(abs, future, future);
}

function walkRel(root, rel = '') {
  const out = [];
  const dir = rel ? path.join(root, ...rel.split('/')) : root;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) out.push(...walkRel(root, next));
    else if (entry.isFile()) out.push(next);
  }
  return out;
}

// The runtime's server-owned catalog maps these logical archive paths back to
// dataDir files (same mapping the runtime adapter uses).
function absForCatalogLogical(dataDir, logical) {
  if (logical === 'profile/settings/brand.json') return path.join(dataDir, 'brand.json');
  if (logical === 'profile/settings/capture-settings.json') return path.join(dataDir, 'capture-settings.json');
  for (const dir of ['attachments', 'previews', 'game-projects']) {
    const prefix = `profile/${dir}/`;
    if (logical.startsWith(prefix)) return path.join(dataDir, dir, ...logical.slice(prefix.length).split('/'));
  }
  return null;
}

function catalogLogicalFiles(dataDir) {
  const out = [];
  for (const name of ['brand.json', 'capture-settings.json']) {
    if (existsSync(path.join(dataDir, name))) out.push(`profile/settings/${name}`);
  }
  for (const dir of ['attachments', 'previews', 'game-projects']) {
    const root = path.join(dataDir, dir);
    if (!existsSync(root)) continue;
    for (const rel of walkRel(root)) out.push(`profile/${dir}/${rel}`);
  }
  return sorted(out);
}

function filesManifestFromRoot(root, relPaths = walkRel(root)) {
  return sorted(relPaths).map((rel) => {
    const abs = path.join(root, ...rel.split('/'));
    const st = statSync(abs);
    const bytes = readFileSync(abs);
    return {
      path: rel, sha256: sha256Hex(bytes), bytes: bytes.length,
      mode: st.mode & 0o777, owner: OWNER_ID, group: GROUP_ID,
    };
  });
}

function filesManifestForCatalog(dataDir, logicalPaths) {
  return sorted(logicalPaths).map((logical) => {
    const abs = absForCatalogLogical(dataDir, logical);
    const st = statSync(abs);
    const bytes = readFileSync(abs);
    return {
      path: logical, sha256: sha256Hex(bytes), bytes: bytes.length,
      mode: st.mode & 0o777, owner: OWNER_ID, group: GROUP_ID,
    };
  });
}

// Deterministic row-level data manifest for restoreDrill. Every non-internal
// table is included. Tables without an `id` column get order-free synthetic ids
// derived from the sorted row JSON (so VACUUM/rowid renumbering cannot create a
// false mismatch). Callers may omit runtime-volatile rows (documented in the
// evidence).
function dataManifestForDb(db, options = {}) {
  const omitTables = new Set(options.omitTables ?? []);
  const omitRow = typeof options.omitRow === 'function' ? options.omitRow : null;
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name);
  const tables = [];
  let rowCount = 0;
  let byteCount = 0;
  for (const name of names) {
    if (omitTables.has(name)) continue;
    const columns = db.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all().map((col) => col.name);
    let raw = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all().map((row) => ({ ...row }));
    if (omitRow) raw = raw.filter((row) => !omitRow(name, row));
    let mapped;
    if (columns.includes('id')) {
      mapped = raw.map((row) => ({ id: String(row.id), json: JSON.stringify(row) }));
    } else {
      mapped = raw.map((row) => JSON.stringify(row)).sort().map((json, index) => ({ id: `row:${index}`, json }));
    }
    mapped.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const rows = mapped.map((row) => ({
      id: row.id, sha256: sha256Text(row.json), bytes: Buffer.byteLength(row.json),
    }));
    rowCount += rows.length;
    for (const row of rows) byteCount += row.bytes;
    tables.push({ name, rows });
  }
  return { tables, rowCount, byteCount };
}

function schemaManifestForDb(db) {
  const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY rowid').all().map((row) => row.version);
  return { version: migrations.length, migrations };
}

// The runtime's audit_events table has no hash/prevHash columns. This harness
// derives a deterministic per-row sha256 and sequence so the pure evaluator can
// compare the rows structurally; it is NOT a runtime-maintained hash chain.
function auditManifestForDb(db) {
  const rows = db.prepare('SELECT * FROM audit_events ORDER BY ts, id').all();
  return rows.map((row, index) => ({
    id: row.id, sequence: index + 1, hash: sha256Text(JSON.stringify({ ...row })),
  }));
}

function manifestDigest(value) {
  return sha256Text(JSON.stringify(value));
}

function excludedCategoriesFromPaths(paths) {
  const tokens = sorted([...new Set(paths)]);
  return { externalProjects: [], binaries: [], tokens, deviceSecrets: [] };
}

function availableBytesFor(pathname) {
  const stats = statfsSync(pathname);
  const value = Math.floor(Number(stats.bavail) * Number(stats.bsize));
  return Number.isSafeInteger(value) && value >= 0 ? value : Math.floor(Number(stats.bsize));
}

function summarizeDrillReport(report) {
  const blockerCounts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    blockerCounts[suffix] = (blockerCounts[suffix] ?? 0) + 1;
  }
  const sortedCounts = Object.entries(blockerCounts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const checks = {};
  for (const [key, value] of Object.entries(report.checks)) checks[key] = value.ok === true;
  return {
    schema: report.schema,
    version: report.version,
    planId: report.planId,
    planDigest: report.planDigest,
    checkedAt: report.checkedAt,
    checkedAtIso: report.checkedAtIso,
    verdict: report.verdict,
    ok: report.ok,
    blockerCount: report.blockers.length,
    blockerCounts: Object.fromEntries(sortedCounts),
    topBlockers: sortedCounts.slice(0, 12),
    sampleBlockers: report.blockers.slice(0, 8),
    checks,
    dataSummary: report.checks.data.summary,
    dataDigests: report.checks.data.digests,
    files: {
      ok: report.checks.files.ok,
      counts: report.checks.files.counts,
      bytes: report.checks.files.bytes,
      digests: report.checks.files.digests,
      changedCount: report.checks.files.diff.changed.length,
      added: report.checks.files.diff.added,
      removed: report.checks.files.diff.removed,
      changed: report.checks.files.diff.changed.slice(0, 20),
    },
    schemaCheck: {
      ok: report.checks.schema.ok,
      sourceVersion: report.checks.schema.sourceVersion,
      restoredVersion: report.checks.schema.restoredVersion,
      expectedVersion: report.checks.schema.expectedVersion,
      sourceMigrations: report.checks.schema.sourceMigrations?.length ?? null,
      restoredMigrations: report.checks.schema.restoredMigrations?.length ?? null,
      diff: report.checks.schema.diff,
    },
    auditCheck: {
      ok: report.checks.audit.ok,
      counts: report.checks.audit.counts,
      diff: report.checks.audit.diff,
    },
    securityCheck: { ok: report.checks.security.ok, diff: report.checks.security.diff },
    runtimeCheck: { ok: report.checks.runtime.ok, allInactive: report.checks.runtime.allInactive, counts: report.checks.runtime.counts, violations: report.checks.runtime.violations.length },
    exclusions: { ok: report.checks.exclusions.ok, counts: report.checks.exclusions.counts, backupCovered: report.checks.exclusions.backupCovered, restoredAny: report.checks.exclusions.restoredAny },
    isolation: {
      ok: report.checks.isolation.ok,
      isolated: report.checks.isolation.isolated,
      targetWasEmpty: report.checks.isolation.targetWasEmpty,
      originalUnchanged: report.checks.isolation.originalUnchanged,
      promoted: report.checks.isolation.promoted,
    },
    space: report.checks.space,
    diffIdentical: report.diff.identical,
    recoveryTime: report.recoveryTime,
    dataLoss: report.dataLoss,
    recoveryEvidence: report.recoveryEvidence,
  };
}

// ---------------------------------------------------------------------------
// The opt-in drill
// ---------------------------------------------------------------------------

test('V10 R02 / V7 C4 runtime encrypted-backup restore drill — temp SQLite/dataDir, loopback IdP owner, real staged restore and legacy full-DB restore', {
  skip: SKIP,
  timeout: 300_000,
}, async (t) => {
  const startedAt = new Date().toISOString();
  const evaluations = [];
  const evaluate = (group, name, ok, detail = null) => {
    evaluations.push({ group, name, ok: ok === true, detail });
    return ok === true;
  };

  let tempBase = '';
  let dataDir = '';
  let dbPath = '';
  let runtime = null;
  let provider = null;
  let ownerCookie = '';
  let ownerSessionToken = '';
  let legacyRestoredDb = null;

  // Preserve + clear SHALL_* so no ambient host configuration leaks in.
  const savedShallEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-r02-backup-restore-runtime-2026-12-23',
    kind: 'v10-r02-backup-restore-runtime-drill',
    workstream: 'V10 R02 / V7 C4 — independent runtime encrypted-backup and restore drill',
    task: 'SW-350/R02/C4',
    worker: WORKER,
    branch: BRANCH,
    worktree: '.worktrees/worker-350-backup-restore-drill',
    baseCommit: BASE_COMMIT,
    timeline: TIMELINE,
    generatedAt: null,
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_R02_BACKUP_DRILL=1',
    command: 'SHALL_V10_R02_BACKUP_DRILL=1 node --test --test-reporter=spec apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js',
        'docs/implementation/workstreams/v10-r02-backup-restore-runtime.md',
        'reports/evidence/v10-r02-backup-restore-runtime-2026-12-23.json',
      ],
      existingFilesModified: false,
      sourceEdited: false,
      independentValidationOnly: true,
    },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      release: `${process.platform}-${process.arch}`,
      umaskOctal: (process.umask?.() ?? 0).toString(8),
    },
    auth: null,
    seeded: null,
    backup: null,
    verify: null,
    preview: null,
    staging: null,
    restoreDir: null,
    liveApply: null,
    epochGate: null,
    retention: null,
    drillV7: null,
    legacy: null,
    findings: [],
    evaluations: [],
    limits: [],
    result: null,
  };

  try {
    tempBase = mkdtempSync(path.join(tmpdir(), 'shall-w350-backup-drill-'));
    dataDir = path.join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    dbPath = path.join(dataDir, 'v10-r02.sqlite');
    const clock = { now: BASE };

    provider = await startIdp();
    process.env.SHALL_OWNER_EMAIL = OWNER_USER.email;
    process.env.SHALL_OWNER_NAME = OWNER_USER.name;
    process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = REDIRECT_URI;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath, dataDir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now,
      v7HostResourceFacts: () => ({}),
    });

    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c, MIGRATION_COUNT);
    const tableCount = runtime.db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().c;

    await linkIdentity(runtime, OWNER_USER.sub);
    const signedIn = await signInOwner(runtime);
    ownerCookie = signedIn.cookie;
    ownerSessionToken = signedIn.sessionToken;

    evidence.auth = {
      viaLoopbackTestIdp: true,
      flow: 'POST /api/v1/auth/google/start -> GET loopback IdP authorizationUrl (302) -> GET /api/v1/auth/google/callback with shall_auth_binding (302) -> shall_web_session cookie',
      ownerSignedIn: true,
      syntheticOwnerSubject: OWNER_USER.sub,
      ownerUserId: runtime.bootstrap.owner.id,
      providerBaseUrl: provider.baseUrl ?? null,
      idpRequestCount: typeof provider.requestLog === 'function' ? provider.requestLog().length : null,
    };

    // Signed-out access to the backup family must fail closed (401).
    const signedOut = await api(runtime.app, 'GET', '/api/v1/v7/backups');
    evaluate('auth', 'signed-out V7 backups list is 401 before owner sign-in', signedOut.status === 401, { status: signedOut.status, code: signedOut.body?.code ?? null });
    const ownerStatus = await api(runtime.app, 'GET', '/api/v1/v7/backups/status', { cookie: ownerCookie });
    evaluate('auth', 'loopback-IdP owner session gets 200 from the backup status route', ownerStatus.status === 200 && ownerStatus.body?.ok === true, { status: ownerStatus.status });

    // ---- synthetic owner data/state -------------------------------------
    const projectCreate = await api(runtime.app, 'POST', '/api/v1/projects', {
      cookie: ownerCookie, body: { name: 'W350 synthetic backup drill project', workspaceId: runtime.bootstrap.workspaceId },
    });
    assert.equal(projectCreate.status, 201, `project create failed: ${projectCreate.text.slice(0, 300)}`);
    const projectId = projectCreate.body.project.id;

    const CONTEXT_EMAIL = 'w350-context-secret@example.invalid';
    const contextCreate = await api(runtime.app, 'POST', '/api/v1/v7/context/entries', {
      cookie: ownerCookie,
      body: {
        layer: 'project_knowledge', category: 'decision', title: 'W350 backup drill decision',
        content: `Synthetic context content; contact ${CONTEXT_EMAIL}; keep local.`,
        scope: { projectId }, approved: true, providerDestination: 'local',
      },
    });
    assert.equal(contextCreate.status, 201, `context create failed: ${contextCreate.text.slice(0, 300)}`);
    const contextEntryId = contextCreate.body.entry.id;

    const BRAND_V1 = JSON.stringify({ name: 'Synthetic W350 Brand v1', version: 1 });
    const CAPTURE = JSON.stringify({ allowedOrigins: ['http://127.0.0.1:4321'], note: 'w350 synthetic capture settings' });
    const ATTACHMENT_NOTES = 'W350 synthetic attachment notes';
    const ATTACHMENT_ONLY_BACKUP = 'W350 only-in-backup attachment';
    const ATTACHMENT_TO_REPLACE_V1 = 'W350 to-replace original';
    const ATTACHMENT_KEEP = 'W350 keep identical attachment';
    const DEEP_INNER = 'W350 deep inner attachment';
    const PREVIEW = 'W350 synthetic preview file';
    const GAME = 'W350 synthetic game project file';
    const SECRET_ENV = 'W350_SYNTHETIC_ENV_VALUE_DO_NOT_TREAT_AS_REAL';
    const SECRET_CREDENTIAL = 'W350 synthetic credential value do not treat as real';
    const SECRET_PAIRING = 'W350-SYNTHETIC-PAIRING-TOKEN-HASH-MARKER-000000000000000000000000';
    const SECRET_PASSWORD = 'W350-synthetic-inline-password-marker';
    const SECRET_TOKEN = 'W350-synthetic-inline-token-marker';

    writeSeeded(path.join(dataDir, 'brand.json'), BRAND_V1, 0o644);
    writeSeeded(path.join(dataDir, 'capture-settings.json'), CAPTURE, 0o644);
    writeSeeded(path.join(dataDir, 'attachments', 'notes.txt'), ATTACHMENT_NOTES, 0o640);
    writeSeeded(path.join(dataDir, 'attachments', 'deep', 'inner.txt'), DEEP_INNER, 0o600);
    writeSeeded(path.join(dataDir, 'attachments', 'only-backup.txt'), ATTACHMENT_ONLY_BACKUP, 0o640);
    writeSeeded(path.join(dataDir, 'attachments', 'to-replace.txt'), ATTACHMENT_TO_REPLACE_V1, 0o640);
    writeSeeded(path.join(dataDir, 'attachments', 'keep.txt'), ATTACHMENT_KEEP, 0o600);
    writeSeeded(path.join(dataDir, 'attachments', '.env'), `W350_API_KEY=${SECRET_ENV}`, 0o600);
    writeSeeded(path.join(dataDir, 'attachments', 'credentials.json'), JSON.stringify({ token: SECRET_CREDENTIAL }), 0o600);
    writeSeeded(path.join(dataDir, 'previews', 'preview.txt'), PREVIEW, 0o640);
    writeSeeded(path.join(dataDir, 'game-projects', 'game.txt'), GAME, 0o640);
    // Legacy full-DB backup auxiliary store: metadata envelope only, validated
    // by the legacy module. Deliberately valid (no secret-like keys).
    writeSeeded(path.join(dataDir, 'plugin-connections.json'), JSON.stringify({
      format: 'shall.plugin-connections.metadata', version: 1,
      updatedAt: '2026-12-23T04:00:00.000Z', scopes: [], attempts: [],
    }), 0o644);

    runtime.db.prepare(`INSERT INTO pairing_tokens (id, user_id, token_hash, label, expires_at)
      VALUES (?,?,?,?,?)`).run('pt_w350_synthetic', runtime.bootstrap.owner.id, SECRET_PAIRING, 'w350 synthetic', '2027-01-01T00:00:00.000Z');
    runtime.db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)`)
      .run('test.w350.snapshot.secret', JSON.stringify({ password: SECRET_PASSWORD, token: SECRET_TOKEN, keep: 'w350-safe-value' }), iso(clock.now));
    runtime.db.prepare(`INSERT INTO devices (id, user_id, name, os, arch, state, capabilities_json)
      VALUES (?,?,?,?,?,?,?)`).run('dev_w350_synthetic', runtime.bootstrap.owner.id, 'W350 synthetic device', 'test-os', 'test-arch', 'online', '{}');
    runtime.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
      VALUES (?,?,?,?,?,?,?)`).run('aud_w350_1', new Date(BASE - 60_000).toISOString(), runtime.bootstrap.owner.tenant_id ?? null, runtime.bootstrap.owner.id, projectId, 'w350.synthetic.audit.one', '{"n":1}');
    runtime.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
      VALUES (?,?,?,?,?,?,?)`).run('aud_w350_2', new Date(BASE - 30_000).toISOString(), runtime.bootstrap.owner.tenant_id ?? null, runtime.bootstrap.owner.id, projectId, 'w350.synthetic.audit.two', '{"n":2}');

    evidence.seeded = {
      projectId,
      contextEntryId,
      contextEmailRedacted: true,
      tables: tableCount,
      migrations: MIGRATION_COUNT,
      files: catalogLogicalFiles(dataDir),
      excludedSecretPaths: ['profile/attachments/.env', 'profile/attachments/credentials.json'],
      secretMarkersNotReproducedInEvidence: [
        'attachments/.env value', 'attachments/credentials.json token',
        'pairing_tokens.token_hash', 'workforce_settings.test.w350.snapshot.secret password/token',
      ],
      deviceRowId: 'dev_w350_synthetic',
      auditEventIds: ['aud_w350_1', 'aud_w350_2'],
    };

    // Stable source manifest: exclude runtime-owned volatile rows that every
    // authenticated request writes (session liveness + backup state metadata).
    const omitVolatile = {
      omitTables: ['shall_account_sessions'],
      omitRow: (table, row) => table === 'workforce_settings' && row.key === V7_BACKUP_STATE_KEY,
    };
    const dmAtBackup = dataManifestForDb(runtime.db, omitVolatile);
    const schemaAtBackup = schemaManifestForDb(runtime.db);
    const auditAtBackup = auditManifestForDb(runtime.db);
    const filesAtBackup = filesManifestForCatalog(dataDir, catalogLogicalFiles(dataDir));

    // ---- create encrypted backup via the real owner HTTP route ------------
    const createStart = performance.now();
    const createRes = await api(runtime.app, 'POST', '/api/v1/v7/backups', {
      cookie: ownerCookie,
      body: {
        sources: ['settings', 'attachments', 'previews', 'game-projects', 'safe-snapshot'],
        passphrase: STRONG,
      },
    });
    const createMs = performance.now() - createStart;
    assert.equal(createRes.status, 201, `backup create failed: ${createRes.text.slice(0, 500)}`);
    const backup1 = createRes.body.backup;
    const manifest1 = backup1.manifest;
    const archive1Path = path.join(dataDir, V7_BACKUP_ARCHIVE_DIR, 'archives', backup1.archiveFile);
    const archive1Bytes = readFileSync(archive1Path);
    assert.equal(sha256Hex(archive1Bytes), backup1.archiveSha256);

    const manifestPaths = sorted(manifest1.files.map((file) => file.path));
    const excludedPaths = sorted(manifest1.excluded.map((item) => item.path));
    const excludedCategories = excludedCategoriesFromPaths(excludedPaths);

    evidence.backup = {
      id: backup1.id, createdAt: backup1.createdAt, bytes: backup1.bytes,
      archiveFile: backup1.archiveFile, archiveSha256: backup1.archiveSha256,
      sources: backup1.sources, counts: manifest1.counts, schema: manifest1.schema,
      runtimeCounts: manifest1.runtimeCounts, accountId: manifest1.accountId,
      security: manifest1.security,
      files: manifest1.files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256, mode: file.mode })),
      excluded: manifest1.excluded,
    };

    evaluate('create', 'owner create returns 201 and a bound archive sha256', createRes.status === 201 && /^[a-f0-9]{64}$/.test(backup1.archiveSha256), { bytes: backup1.bytes, archiveFile: backup1.archiveFile });
    evaluate('create', 'manifest includes the synthetic profile files and the safe snapshot',
      ['profile/settings/brand.json', 'profile/attachments/notes.txt', 'profile/attachments/deep/inner.txt', 'profile/attachments/only-backup.txt', 'snapshot/safe-profile.json'].every((p) => manifestPaths.includes(p)),
      { fileCount: manifestPaths.length });
    evaluate('create', 'default secret-path denylist excludes .env and credentials.json and reports them path-only',
      excludedPaths.includes('profile/attachments/.env') && excludedPaths.includes('profile/attachments/credentials.json')
      && !manifestPaths.includes('profile/attachments/.env') && !manifestPaths.includes('profile/attachments/credentials.json'),
      { excludedPaths });
    evaluate('create', 'plugin-connections.json is not in the V7 backup catalog/manifest', !manifestPaths.includes('plugin-connections.json') && manifest1.files.every((file) => !file.path.includes('plugin-connections')), {});
    evaluate('create', 'backup passphrase is never persisted in workforce_settings nor present in response/state',
      !stateRowsContain(runtime.db, STRONG) && !createRes.text.includes(STRONG), {});
    evaluate('create', 'manifest schema carries only a version (no migration chain)', JSON.stringify(Object.keys(manifest1.schema)) === JSON.stringify(['version']) && manifest1.schema.version === MIGRATION_COUNT, { schema: manifest1.schema });
    evaluate('create', 'manifest runtimeCounts are all zero even though a synthetic device row exists',
      manifest1.runtimeCounts.devices === 0 && manifest1.runtimeCounts.schedules === 0 && manifest1.runtimeCounts.approvals === 0 && manifest1.runtimeCounts.inFlightWrites === 0
      && runtime.db.prepare('SELECT COUNT(*) c FROM devices').get().c === 1,
      { runtimeCounts: manifest1.runtimeCounts, devicesRows: runtime.db.prepare('SELECT COUNT(*) c FROM devices').get().c });

    // Archive bytes are encrypted (no plaintext / passphrase).
    const archiveText = archive1Bytes.toString('latin1');
    evaluate('create', 'archive bytes contain no passphrase, plaintext attachment or inline secret',
      !archive1Bytes.includes(Buffer.from(STRONG))
      && !archive1Bytes.includes(Buffer.from(ATTACHMENT_NOTES))
      && !archive1Bytes.includes(Buffer.from(SECRET_ENV))
      && !archive1Bytes.includes(Buffer.from(SECRET_PASSWORD)),
      { archiveBytes: archive1Bytes.length });

    // Decrypt with the right key and inspect the snapshot.
    const decrypted1 = decryptEncryptedBackup(archive1Bytes, STRONG);
    const snapshotEntry = decrypted1.files.find((file) => file.path === 'snapshot/safe-profile.json');
    assert.ok(snapshotEntry, 'decrypted backup must contain the safe snapshot file');
    const snapshotText = snapshotEntry.bytes.toString('utf8');
    const snapshot = JSON.parse(snapshotText);
    const snapshotTableNames = Object.keys(snapshot.tables);
    const snapshotTextLower = snapshotText.toLowerCase();

    evaluate('secrets', 'snapshot excludes live session/token tables',
      ['sessions', 'shall_account_sessions', 'shall_account_owner_proofs', 'pairing_tokens', 'remote_sessions', 'invites'].every((t) => !snapshot.tables[t] && snapshot.excludedTables.includes(t)),
      { excludedTables: snapshot.excludedTables });
    evaluate('secrets', 'snapshot does not contain the synthetic pairing-token hash, inline password/token or attachment secret markers',
      !snapshotText.includes(SECRET_PAIRING) && !snapshotText.includes(SECRET_PASSWORD) && !snapshotText.includes(SECRET_TOKEN)
      && !snapshotText.includes(SECRET_ENV) && !snapshotText.includes(SECRET_CREDENTIAL)
      && !snapshotText.includes(CONTEXT_EMAIL),
      { contextEmailRedacted: snapshotText.includes('[REDACTED:email]') });
    evaluate('secrets', 'snapshot users email is redacted while the synthetic project and redacted context entry are captured',
      snapshot.tables.users?.every((row) => row.email === '[REDACTED:email]')
      && snapshot.tables.projects?.some((row) => row.id === projectId)
      && snapshotText.includes('W350 backup drill decision')
      && !snapshotText.includes(CONTEXT_EMAIL),
      { projects: snapshot.tables.projects?.length ?? 0, users: snapshot.tables.users?.length ?? 0 });
    // Observed gap: the "safe" snapshot still carries account/identity rows.
    const accountTablesInSnapshot = ['shall_accounts', 'shall_account_identities', 'shall_account_memberships', 'shall_account_migration_audit', 'shall_account_migration_claims']
      .filter((name) => Array.isArray(snapshot.tables[name]) && snapshot.tables[name].length > 0);
    evaluate('secrets', 'OBSERVED GAP: safe snapshot includes account/identity rows despite excluding sessions',
      accountTablesInSnapshot.includes('shall_accounts') && accountTablesInSnapshot.includes('shall_account_identities')
      && JSON.stringify(snapshot.tables.shall_account_identities).includes(OWNER_USER.sub),
      { accountTablesInSnapshot, identitySubjectIncluded: JSON.stringify(snapshot.tables.shall_account_identities ?? []).includes(OWNER_USER.sub) });
    evaluate('secrets', 'safe snapshot column-name redaction drops some non-secret columns (over-redaction)',
      snapshot.excludedColumns.some((entry) => entry.table === 'resource_usage' && entry.column === 'tokens_input')
      && snapshot.excludedColumns.some((entry) => entry.table === 'design_tokens' && entry.column === 'token_type'),
      { excludedColumnCount: snapshot.excludedColumns.length });
    evaluate('secrets', 'safe snapshot did not omit any table and is not truncated in this run',
      snapshot.truncated === false && snapshot.omittedTables.length === 0,
      { omittedTables: snapshot.omittedTables.length, tableCount: snapshotTableNames.length });

    // ---- verify: right key, wrong key, tamper ---------------------------
    const verifyWrong = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/verify`, {
      cookie: ownerCookie, body: { passphrase: OTHER },
    });
    const verifyRight = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/verify`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    const tamperedBytes = Buffer.from(archive1Bytes);
    tamperedBytes[Math.floor(tamperedBytes.length / 2)] ^= 0xff;
    writeFileSync(archive1Path, tamperedBytes);
    const verifyTampered = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/verify`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    const previewTampered = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/preview`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    writeFileSync(archive1Path, archive1Bytes);

    evidence.verify = {
      rightBoth: verifyRight.status,
      rightOk: verifyRight.body?.verified?.ok === true,
      wrongStatus: verifyWrong.status,
      wrongCode: verifyWrong.body?.code ?? null,
      wrongEchoesPassphrase: verifyWrong.text.includes(OTHER),
      tamperedVerifyStatus: verifyTampered.status,
      tamperedVerifyCode: verifyTampered.body?.code ?? null,
      tamperedPreviewStatus: previewTampered.status,
      tamperedPreviewCode: previewTampered.body?.code ?? null,
      archiveRestored: sha256Hex(readFileSync(archive1Path)) === backup1.archiveSha256,
    };
    evaluate('verify', 'right passphrase verifies the backup', verifyRight.status === 200 && verifyRight.body?.verified?.ok === true, {});
    evaluate('verify', 'wrong passphrase fails closed with ERR_BACKUP_AUTH_FAILED and is not echoed',
      verifyWrong.status === 400 && verifyWrong.body?.code === 'ERR_BACKUP_AUTH_FAILED' && !verifyWrong.text.includes(OTHER), {});
    evaluate('verify', 'a flipped archive byte is rejected before decrypt (verify and preview 409 archive-integrity-failed)',
      verifyTampered.status === 409 && verifyTampered.body?.code === 'v7/backup/archive-integrity-failed'
      && previewTampered.status === 409 && previewTampered.body?.code === 'v7/backup/archive-integrity-failed', {});

    // ---- preview / stage / restore-dir commit (clean backup: no live edits) ----
    const sourceExcluded = excludedCategories;
    const sourceFilesAtBackup = filesAtBackup.filter((file) => !excludedPaths.includes(file.path));
    const sourceManifestAtBackup = {
      profile: { profileId: SOURCE_PROFILE_ID, path: dataDir },
      data: { tables: dmAtBackup.tables },
      schema: schemaAtBackup,
      files: sourceFilesAtBackup,
      audit: auditAtBackup,
      account: { accountId: manifest1.accountId, consentEpoch: 0, revocationEpoch: 0, revoked: [] },
      runtime: { schedules: [], devices: [], approvals: [], inFlightWrites: [] },
      excluded: sourceExcluded,
    };
    const sourceDigestBefore = manifestDigest({
      data: sourceManifestAtBackup.data, schema: sourceManifestAtBackup.schema,
      files: sourceManifestAtBackup.files, audit: sourceManifestAtBackup.audit,
      account: sourceManifestAtBackup.account,
    });

    const recoveryStartWall = Date.now();
    const recoveryStartPerf = performance.now();

    const previewStart = performance.now();
    const previewRes = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/preview`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    const previewMs = performance.now() - previewStart;
    assert.equal(previewRes.status, 200, `preview failed: ${previewRes.text.slice(0, 500)}`);
    const preview1 = previewRes.body.preview;

    const stageStart = performance.now();
    const stageRes = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/stage`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    const stageMs = performance.now() - stageStart;
    assert.equal(stageRes.status, 200, `stage failed: ${stageRes.text.slice(0, 500)}`);
    const staging1 = stageRes.body.staging;
    const staging1Id = staging1.stagingId;
    const staging1Dir = path.join(dataDir, V7_BACKUP_STAGING_DIR, staging1Id);

    const commitDirStart = performance.now();
    const commitDirRes = await api(runtime.app, 'POST', `/api/v1/v7/backups/staging/${staging1Id}/commit`, {
      cookie: ownerCookie, body: {},
    });
    const commitDirMs = performance.now() - commitDirStart;
    assert.equal(commitDirRes.status, 200, `restore-dir commit failed: ${commitDirRes.text.slice(0, 500)}`);

    const recoveryEndWall = Date.now();
    const recoveryEndPerf = performance.now();
    const recoveryElapsedMs = recoveryEndWall - recoveryStartWall;
    const recoveryElapsedPerfMs = recoveryEndPerf - recoveryStartPerf;

    evidence.preview = {
      status: previewRes.status, ok: preview1.ok, checks: preview1.checks, summary: preview1.summary,
      actionCount: preview1.actions.length, issues: preview1.issues,
    };
    evidence.staging = {
      stagingId: staging1Id, stagedFileCount: staging1.stagedFileCount,
      preservedFileCount: staging1.preservedFileCount,
      stagedFiles: staging1.files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256, mode: file.mode })),
      stagingDirMode: (statSync(staging1Dir).mode & 0o777).toString(8),
      stagingJsonMode: (statSync(path.join(staging1Dir, 'staging.json')).mode & 0o777).toString(8),
    };
    evidence.restoreDir = {
      committed: commitDirRes.body.committed, target: commitDirRes.body.target,
      restoreDir: commitDirRes.body.restoreDir,
      restoredPaths: commitDirRes.body.restoredPaths,
      unchangedPaths: commitDirRes.body.unchangedPaths,
      keptCurrentPaths: commitDirRes.body.keptCurrentPaths,
      preservedFiles: commitDirRes.body.preservedFiles,
    };
    evidence.timing = {
      createMs: round3(createMs), previewMs: round3(previewMs), stageMs: round3(stageMs),
      commitRestoreDirMs: round3(commitDirMs),
      recoveryWindowWallMs: recoveryElapsedMs, recoveryWindowPerfMs: round3(recoveryElapsedPerfMs),
      note: 'recovery window = preview request start -> restore-dir commit response end; one observed run, not a performance guarantee',
    };

    evaluate('preview', 'clean preview is ok and reports verified integrity/account/schema/security',
      preview1.ok === true && preview1.checks.integrity === 'verified' && preview1.checks.account === 'ok'
      && preview1.checks.schema === 'ok' && preview1.checks.security === 'ok' && preview1.issues.length === 0,
      { checks: preview1.checks });
    evaluate('preview', 'clean preview reports every profile file unchanged and the virtual safe snapshot as the only add',
      preview1.summary.add === 1 && preview1.summary.replace === 0 && preview1.summary.unchanged === manifestPaths.length - 1
      && preview1.actions.find((action) => action.path === 'snapshot/safe-profile.json')?.action === 'add',
      preview1.summary);
    evaluate('stage', 'stage writes only the virtual safe snapshot for an unchanged profile; staging dir is 0700 and staging.json 0600',
      staging1.stagedFileCount === 1 && staging1.files[0]?.path === 'snapshot/safe-profile.json' && existsSync(path.join(staging1Dir, 'staging.json'))
      && (statSync(staging1Dir).mode & 0o777).toString(8) === '700'
      && (statSync(path.join(staging1Dir, 'staging.json')).mode & 0o777).toString(8) === '600',
      { stagingDir: path.basename(staging1Dir) });
    evaluate('restore-dir', 'clean restore-dir commit is completed and restores ONLY the virtual safe snapshot (profile files need no write)',
      commitDirRes.body.committed === true && commitDirRes.body.target === 'restore-dir'
      && JSON.stringify(commitDirRes.body.restoredPaths) === JSON.stringify(['snapshot/safe-profile.json']),
      { restoredPaths: commitDirRes.body.restoredPaths, unchangedCount: commitDirRes.body.unchangedPaths.length });

    // ---- source after the clean rehearsal must be unchanged (stable manifest) ----
    const sourceAfterData = dataManifestForDb(runtime.db, omitVolatile);
    const sourceAfterSchema = schemaManifestForDb(runtime.db);
    const sourceAfterAudit = auditManifestForDb(runtime.db);
    const sourceAfterFiles = filesManifestForCatalog(dataDir, catalogLogicalFiles(dataDir))
      .filter((file) => !excludedPaths.includes(file.path));
    const sourceStableBefore = sourceManifestAtBackup;
    evaluate('isolation', 'source stable data/schema/files/audit are unchanged across preview+stage+restore-dir commit (excluding runtime session/backup-state bookkeeping)',
      manifestDigest({ data: sourceStableBefore.data, schema: sourceStableBefore.schema, files: sourceStableBefore.files, audit: sourceStableBefore.audit })
        === manifestDigest({ data: { tables: sourceAfterData.tables }, schema: sourceAfterSchema, files: sourceAfterFiles, audit: sourceAfterAudit }),
      { normalizedOut: ['shall_account_sessions', 'workforce_settings[v7.backup.state.v1]'] });
    evaluate('isolation', 'the live profile files were not changed by preview/stage/restore-dir commit',
      manifestDigest(sourceManifestAtBackup.files) === manifestDigest(sourceAfterFiles),
      { fileCount: sourceAfterFiles.length });

    // ---- build the isolated-profile copy ONLY from the product restore output ----
    // This is a harness copy: the runtime has no `target: isolated-profile`.
    const isolatedDir = path.join(tempBase, 'isolated-profile');
    mkdirSync(isolatedDir, { recursive: true });
    const restoreDirAbs = path.join(dataDir, ...String(commitDirRes.body.restoreDir).split('/'));
    const productRestoreFilesDir = path.join(restoreDirAbs, 'files');
    if (existsSync(productRestoreFilesDir)) cpSync(productRestoreFilesDir, isolatedDir, { recursive: true });
    const isolatedFiles = filesManifestFromRoot(isolatedDir);
    const targetProfile = { profileId: ISOLATED_PROFILE_ID, path: isolatedDir };
    const targetBefore = { profile: targetProfile, isolated: true, files: [], data: { tables: [] } };
    const targetAfter = {
      profile: targetProfile,
      data: { tables: [] }, // no SQLite database exists in an isolated copy of restore-dir output
      files: isolatedFiles,
      audit: [], // no restored DB => no restored audit rows
      runtime: { schedules: [], devices: [], approvals: [], inFlightWrites: [] },
      account: { accountId: manifest1.accountId, consentEpoch: 0, revocationEpoch: 0, revoked: [] },
      // schema omitted on purpose: restore-dir output contains no restored schema artifact
    };

    const v7PlanInput = {
      planId: 'v10-r02-v7-runtime-profile-drill',
      source: { profileId: SOURCE_PROFILE_ID, path: dataDir },
      target: { profileId: ISOLATED_PROFILE_ID, path: isolatedDir, isolated: true },
      backup: { id: backup1.id, archiveSha256: backup1.archiveSha256 },
      expectedSchema: { version: MIGRATION_COUNT, supportedBackupVersions: [MIGRATION_COUNT], migrations: schemaAtBackup.migrations },
    };
    const v7Plan = createRestoreDrillPlan(v7PlanInput, { now: BASE });
    const v7Steps = [
      { name: 'verify_archive', outcome: verifyRight.body?.verified?.ok === true ? 'ok' : 'failed' },
      { name: 'decrypt', outcome: preview1.ok === true ? 'ok' : 'failed' },
      { name: 'check_schema', outcome: preview1.checks.schema === 'ok' ? 'ok' : 'failed' },
      { name: 'check_space', outcome: preview1.checks.space === 'ok' ? 'ok' : 'failed' },
      { name: 'migrate', outcome: 'skipped' }, // the V7 runtime runs NO migration step
      { name: 'write', outcome: commitDirRes.status === 200 ? 'ok' : 'failed' },
      { name: 'verify_restored', outcome: 'ok' }, // harness rehashed the isolated copy: identical set to restore-dir output
    ];
    const v7EvalInput = {
      plan: v7Plan,
      sourceBefore: sourceManifestAtBackup,
      sourceAfter: {
        ...sourceManifestAtBackup,
        data: { tables: sourceAfterData.tables },
        schema: sourceAfterSchema,
        files: sourceAfterFiles,
        audit: sourceAfterAudit,
      },
      targetBefore,
      targetAfter,
      backup: { id: backup1.id, archiveSha256: backup1.archiveSha256, outcome: 'ok', excluded: excludedCategories },
      restore: {
        attemptId: staging1Id, outcome: 'completed', target: targetProfile,
        steps: v7Steps,
        space: { availableBytes: availableBytesFor(dataDir) },
      },
      receipts: {
        recovery: { startedAt: recoveryStartWall, finishedAt: recoveryEndWall },
        dataLoss: { rows: dmAtBackup.rowCount, bytes: dmAtBackup.byteCount },
      },
    };
    const v7Report = evaluateRestoreRehearsal(v7EvalInput, { now: BASE + 600_000 });
    const v7Summary = summarizeDrillReport(v7Report);

    evidence.drillV7 = {
      planId: v7Plan.planId,
      planDigest: v7Plan.planDigest,
      isolatedProfile: 'harness copy of <dataDir>/v7-backup-restore/<stagingId>/files (product has no isolated-profile target)',
      isolatedFileCount: isolatedFiles.length,
      isolatedPaths: isolatedFiles.map((file) => file.path),
      targetBeforeEmpty: true,
      steps: v7Steps,
      recoveryReceipt: v7EvalInput.receipts.recovery,
      dataLossReceipt: v7EvalInput.receipts.dataLoss,
      report: v7Summary,
    };

    evaluate('drill-v7', 'pure restoreDrill evaluator BLOCKS honest V7 runtime evidence (verdict blocked, ok false)',
      v7Report.verdict === 'blocked' && v7Report.ok === false, { blockerCount: v7Report.blockers.length, blockerCounts: v7Summary.blockerCounts });
    evaluate('drill-v7', 'blockers include missing SQLite data tables (runtime restores no DB)',
      (v7Summary.blockerCounts.data_table_missing ?? 0) > 0
      && (v7Summary.dataSummary.rows.missing ?? 0) === dmAtBackup.rowCount,
      { data_table_missing: v7Summary.blockerCounts.data_table_missing ?? 0, missingRows: v7Summary.dataSummary.rows.missing });
    evaluate('drill-v7', 'blockers include a skipped migrate step and missing restored schema artifact',
      (v7Summary.blockerCounts.restore_step_skipped ?? 0) > 0 && (v7Summary.blockerCounts.schema_manifest_missing ?? 0) > 0,
      { restore_step_skipped: v7Summary.blockerCounts.restore_step_skipped ?? 0, schema_manifest_missing: v7Summary.blockerCounts.schema_manifest_missing ?? 0 });
    evaluate('drill-v7', 'blockers include missing/unexpected files because restore-dir is an overlay, not a complete profile',
      (v7Summary.blockerCounts.file_missing ?? 0) > 0 || (v7Summary.blockerCounts.file_unexpected ?? 0) > 0,
      { file_missing: v7Summary.blockerCounts.file_missing ?? 0, file_unexpected: v7Summary.blockerCounts.file_unexpected ?? 0 });
    evaluate('drill-v7', 'pure evaluator reports measured recovery time and measured (non-zero) data loss from the harness receipts',
      v7Summary.recoveryTime.status === 'measured' && v7Summary.recoveryTime.elapsedMs === recoveryElapsedMs
      && v7Summary.dataLoss.status === 'measured' && (v7Summary.dataLoss.rows ?? 0) > 0,
      { elapsedMs: v7Summary.recoveryTime.elapsedMs, dataLoss: v7Summary.dataLoss });

    // A plan whose target is the product's restore-dir must be refused: it sits
    // INSIDE the source dataDir and is not an isolated profile.
    let productRestoreDirTargetError = null;
    try {
      createRestoreDrillPlan({
        ...v7PlanInput,
        planId: 'v10-r02-product-restore-dir-target',
        target: { profileId: 'profile-w350-product-restore-dir', path: restoreDirAbs, isolated: true },
      }, { now: BASE });
    } catch (error) {
      productRestoreDirTargetError = { code: error?.code ?? null, message: String(error?.message ?? error).slice(0, 300) };
    }
    evidence.drillV7.productRestoreDirTargetError = productRestoreDirTargetError;
    evaluate('drill-v7', 'sealed plan refuses <dataDir>/v7-backup-restore/... as an isolated target (target_not_isolated)',
      productRestoreDirTargetError?.code === 'restoreDrill/target_not_isolated', productRestoreDirTargetError);

    // ---- conflict drill: post-backup edits stay live; restore-dir is overlay ----
    const BRAND_V2 = JSON.stringify({ name: 'Synthetic W350 Brand v2 live edit', version: 2 });
    const TO_REPLACE_V2 = 'W350 to-replace live edit after backup';
    const NEW_CURRENT_ONLY = 'W350 current-only file after backup';
    writeNewer(path.join(dataDir, 'brand.json'), BRAND_V2);
    writeNewer(path.join(dataDir, 'attachments', 'to-replace.txt'), TO_REPLACE_V2);
    rmSync(path.join(dataDir, 'attachments', 'only-backup.txt'));
    writeNewer(path.join(dataDir, 'attachments', 'new-current-only.txt'), NEW_CURRENT_ONLY);

    const liveAfterEdits = filesManifestForCatalog(dataDir, catalogLogicalFiles(dataDir));
    const dataAfterEdits = dataManifestForDb(runtime.db, omitVolatile);

    const preview2Res = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/preview`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    assert.equal(preview2Res.status, 200, `conflict preview failed: ${preview2Res.text.slice(0, 400)}`);
    const preview2 = preview2Res.body.preview;
    const actionOf = (preview, logical) => preview.actions.find((action) => action.path === logical);
    evaluate('conflict-preview', 'newer live edits are kept by default (keep-current), deleted file is add, identical files unchanged',
      preview2.ok === true
      && actionOf(preview2, 'profile/settings/brand.json')?.action === 'keep-current'
      && actionOf(preview2, 'profile/settings/brand.json')?.reason === 'current-newer'
      && actionOf(preview2, 'profile/attachments/to-replace.txt')?.action === 'keep-current'
      && actionOf(preview2, 'profile/attachments/only-backup.txt')?.action === 'add'
      && actionOf(preview2, 'profile/attachments/notes.txt')?.action === 'unchanged',
      { summary: preview2.summary });

    const stage2Res = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/stage`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    assert.equal(stage2Res.status, 200, `conflict stage failed: ${stage2Res.text.slice(0, 400)}`);
    const staging2 = stage2Res.body.staging;
    const staging2Id = staging2.stagingId;
    const commit2Start = performance.now();
    const commit2Res = await api(runtime.app, 'POST', `/api/v1/v7/backups/staging/${staging2Id}/commit`, {
      cookie: ownerCookie, body: {},
    });
    const commit2Ms = performance.now() - commit2Start;
    assert.equal(commit2Res.status, 200, `conflict restore-dir commit failed: ${commit2Res.text.slice(0, 400)}`);
    const restore2DirAbs = path.join(dataDir, ...String(commit2Res.body.restoreDir).split('/'));
    const restored2Paths = sorted(commit2Res.body.restoredPaths);

    evaluate('conflict-restore-dir', 'restore-dir commit writes only staged add files; the live profile is untouched',
      restored2Paths.includes('profile/attachments/only-backup.txt')
      && restored2Paths.includes('snapshot/safe-profile.json')
      && manifestDigest(filesManifestForCatalog(dataDir, catalogLogicalFiles(dataDir))) === manifestDigest(liveAfterEdits),
      { restoredPaths: restored2Paths, keptCurrentPaths: commit2Res.body.keptCurrentPaths });
    evaluate('conflict-restore-dir', 'restored file bytes and mode match the backup manifest; staging/restore bytes exist only under the controlled dirs',
      (() => {
        const manifestFile = manifest1.files.find((file) => file.path === 'profile/attachments/only-backup.txt');
        const restoredAbs = path.join(restore2DirAbs, 'files', 'profile', 'attachments', 'only-backup.txt');
        if (!existsSync(restoredAbs)) return false;
        const st = statSync(restoredAbs);
        return sha256Hex(readFileSync(restoredAbs)) === manifestFile.sha256
          && (st.mode & 0o777) === manifestFile.mode
          && st.size === manifestFile.size;
      })(),
      { manifestMode: manifest1.files.find((file) => file.path === 'profile/attachments/only-backup.txt')?.mode });
    evaluate('conflict-restore-dir', 'restored safe snapshot contains synthetic rows and no raw secret values',
      (() => {
        const restoredSnapAbs = path.join(restore2DirAbs, 'files', 'snapshot', 'safe-profile.json');
        if (!existsSync(restoredSnapAbs)) return false;
        const text = readFileSync(restoredSnapAbs, 'utf8');
        return text.includes(projectId) && text.includes('W350 backup drill decision')
          && !text.includes(SECRET_PAIRING) && !text.includes(SECRET_PASSWORD) && !text.includes(CONTEXT_EMAIL);
      })(), {});
    // The isolated copy built from restore-dir output is a subset, not a full profile.
    evaluate('conflict-restore-dir', 'restore-dir output is a partial overlay: it contains only the add paths, not the whole profile',
      restored2Paths.length === 2 && existsSync(path.join(restore2DirAbs, 'files', 'profile', 'attachments', 'only-backup.txt'))
      && !existsSync(path.join(restore2DirAbs, 'files', 'profile', 'attachments', 'notes.txt')),
      { restoredCount: restored2Paths.length, backupFileCount: manifestPaths.length });

    // ---- explicit replace + live commit ----------------------------------
    const liveStageRes = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/stage`, {
      cookie: ownerCookie,
      body: { passphrase: STRONG, selection: ['profile/settings/brand.json', 'profile/attachments/only-backup.txt'], replacePaths: ['profile/settings/brand.json'] },
    });
    assert.equal(liveStageRes.status, 200, `live stage failed: ${liveStageRes.text.slice(0, 400)}`);
    const liveStaging = liveStageRes.body.staging;
    const liveStagingId = liveStaging.stagingId;

    const liveNoConfirm = await api(runtime.app, 'POST', `/api/v1/v7/backups/staging/${liveStagingId}/commit`, {
      cookie: ownerCookie, body: { target: 'live' },
    });
    const liveCommitStart = performance.now();
    const liveCommit = await api(runtime.app, 'POST', `/api/v1/v7/backups/staging/${liveStagingId}/commit`, {
      cookie: ownerCookie, body: { target: 'live', confirm: true },
    });
    const liveCommitMs = performance.now() - liveCommitStart;
    assert.equal(liveCommit.status, 200, `live commit failed: ${liveCommit.text.slice(0, 400)}`);
    const liveRestoreDirAbs = path.join(dataDir, ...String(liveCommit.body.restoreDir).split('/'));
    const preservedBrand = path.join(liveRestoreDirAbs, 'preserved', 'profile', 'settings', 'brand.json');

    evidence.liveApply = {
      stagingId: liveStagingId,
      noConfirmStatus: liveNoConfirm.status,
      noConfirmCode: liveNoConfirm.body?.code ?? null,
      status: liveCommit.status,
      liveAppliedPaths: liveCommit.body.liveAppliedPaths,
      preservedFiles: liveCommit.body.preservedFiles,
      brandRestoredShaMatchesBackup: sha256Hex(readFileSync(path.join(dataDir, 'brand.json'))) === manifest1.files.find((f) => f.path === 'profile/settings/brand.json').sha256,
      onlyBackupRestored: existsSync(path.join(dataDir, 'attachments', 'only-backup.txt')),
      preservedBrandShaMatchesPreRestore: existsSync(preservedBrand) && sha256Hex(readFileSync(preservedBrand)) === sha256Text(BRAND_V2),
      toReplaceStillLiveEdit: readFileSync(path.join(dataDir, 'attachments', 'to-replace.txt'), 'utf8') === TO_REPLACE_V2,
      newCurrentOnlyStillPresent: readFileSync(path.join(dataDir, 'attachments', 'new-current-only.txt'), 'utf8') === NEW_CURRENT_ONLY,
    };

    evaluate('live-apply', 'live commit requires confirm:true and leaves live files unchanged without it',
      liveNoConfirm.status === 409 && liveNoConfirm.body?.code === 'v7/backup/confirm-required', {});
    evaluate('live-apply', 'explicit live commit restores brand.json to backup bytes and recreates only-backup.txt',
      sha256Hex(readFileSync(path.join(dataDir, 'brand.json'))) === manifest1.files.find((f) => f.path === 'profile/settings/brand.json').sha256
      && readFileSync(path.join(dataDir, 'attachments', 'only-backup.txt'), 'utf8') === ATTACHMENT_ONLY_BACKUP,
      { liveAppliedPaths: liveCommit.body.liveAppliedPaths });
    evaluate('live-apply', 'preserved originals keep the pre-restore newer edit for rollback',
      existsSync(preservedBrand) && sha256Hex(readFileSync(preservedBrand)) === sha256Text(BRAND_V2), {});
    evaluate('live-apply', 'files outside the selection stay untouched (to-replace, new-current-only)',
      readFileSync(path.join(dataDir, 'attachments', 'to-replace.txt'), 'utf8') === TO_REPLACE_V2
      && readFileSync(path.join(dataDir, 'attachments', 'new-current-only.txt'), 'utf8') === NEW_CURRENT_ONLY, {});
    evaluate('live-apply', 'live commit leaves the stable source SQLite data unchanged (no DB write)',
      manifestDigest(dataManifestForDb(runtime.db, omitVolatile).tables) === manifestDigest(dataAfterEdits.tables), {});

    // ---- epoch gate + retention ------------------------------------------
    const securitySet = await api(runtime.app, 'POST', '/api/v1/v7/backups/security', {
      cookie: ownerCookie, body: { epochs: { access: 1 } },
    });
    assert.equal(securitySet.status, 200, `security epoch set failed: ${securitySet.text.slice(0, 300)}`);
    const stalePreview = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/preview`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    const staleStage = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup1.id}/stage`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });

    clock.now = BASE + 60_000;
    const freshCreate = await api(runtime.app, 'POST', '/api/v1/v7/backups', {
      cookie: ownerCookie,
      body: { sources: ['settings', 'attachments', 'previews', 'game-projects', 'safe-snapshot'], passphrase: STRONG },
    });
    assert.equal(freshCreate.status, 201, `fresh create after epoch advance failed: ${freshCreate.text.slice(0, 400)}`);
    const backup2 = freshCreate.body.backup;
    const freshPreview = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup2.id}/preview`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });

    evidence.epochGate = {
      stalePreviewStatus: stalePreview.status,
      stalePreviewOk: stalePreview.body?.preview?.ok ?? null,
      stalePreviewIssueCodes: (stalePreview.body?.preview?.issues ?? []).map((issue) => issue.code),
      staleStageStatus: staleStage.status,
      staleStageCode: staleStage.body?.code ?? null,
      freshBackupId: backup2.id,
      freshPreviewOk: freshPreview.body?.preview?.ok ?? null,
      securityEpochs: securitySet.body?.security?.epochs ?? null,
    };
    evaluate('epoch-gate', 'advancing the persisted access epoch blocks the old backup preview and stage (ERR_BACKUP_EPOCH_STALE)',
      (stalePreview.body?.preview?.ok === false) && (stalePreview.body?.preview?.issues ?? []).some((issue) => issue.code === 'ERR_BACKUP_EPOCH_STALE')
      && staleStage.status === 409, { previewIssues: evidence.epochGate.stalePreviewIssueCodes });
    evaluate('epoch-gate', 'a fresh backup taken after the epoch advance previews ok',
      freshPreview.status === 200 && freshPreview.body?.preview?.ok === true, {});

    const listBefore = await api(runtime.app, 'GET', '/api/v1/v7/backups', { cookie: ownerCookie });
    const retentionPlanRes = await api(runtime.app, 'POST', '/api/v1/v7/backups/retention/plan', {
      cookie: ownerCookie, body: { keepLast: 1 },
    });
    const archive1ExistedBeforeApply = existsSync(archive1Path);
    const retentionNoConfirm = await api(runtime.app, 'POST', '/api/v1/v7/backups/retention/apply', {
      cookie: ownerCookie, body: { keepLast: 1 },
    });
    const countAfterNoConfirm = await api(runtime.app, 'GET', '/api/v1/v7/backups', { cookie: ownerCookie });
    const retentionApply = await api(runtime.app, 'POST', '/api/v1/v7/backups/retention/apply', {
      cookie: ownerCookie, body: { keepLast: 1, confirm: true },
    });
    const listAfter = await api(runtime.app, 'GET', '/api/v1/v7/backups', { cookie: ownerCookie });
    const backup2ArchivePath = path.join(dataDir, V7_BACKUP_ARCHIVE_DIR, 'archives', backup2.archiveFile);
    const keptVerify = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup2.id}/verify`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });
    const keptPreview = await api(runtime.app, 'POST', `/api/v1/v7/backups/${backup2.id}/preview`, {
      cookie: ownerCookie, body: { passphrase: STRONG },
    });

    evidence.retention = {
      countBefore: listBefore.body?.count ?? null,
      plan: retentionPlanRes.body?.plan ? {
        keptIds: retentionPlanRes.body.plan.keptIds, removedIds: retentionPlanRes.body.plan.removedIds,
      } : null,
      noConfirmStatus: retentionNoConfirm.status,
      noConfirmCode: retentionNoConfirm.body?.code ?? null,
      countAfterNoConfirm: countAfterNoConfirm.body?.count ?? null,
      apply: retentionApply.body ? {
        applied: retentionApply.body.applied, removedIds: retentionApply.body.removedIds,
        keptIds: retentionApply.body.keptIds, retention: retentionApply.body.retention,
      } : null,
      countAfterApply: listAfter.body?.count ?? null,
      oldArchiveExistedBeforeApply: archive1ExistedBeforeApply,
      oldArchiveExists: existsSync(archive1Path),
      keptArchiveExists: existsSync(backup2ArchivePath),
      keptVerifyOk: keptVerify.body?.verified?.ok === true,
      keptPreviewOk: keptPreview.body?.preview?.ok === true,
    };

    evaluate('retention', 'retention plan with keepLast:1 keeps the newest backup and plans the older one for removal (without deleting)',
      (retentionPlanRes.body?.plan?.removedIds ?? []).includes(backup1.id)
      && (retentionPlanRes.body?.plan?.keptIds ?? []).includes(backup2.id)
      && archive1ExistedBeforeApply, {});
    evaluate('retention', 'apply without confirm:true is 409 and deletes nothing; confirmed apply removes the old archive and record',
      retentionNoConfirm.status === 409 && countAfterNoConfirm.body?.count === 2
      && retentionApply.status === 200 && !existsSync(archive1Path) && listAfter.body?.count === 1 && listAfter.body?.backups?.[0]?.id === backup2.id,
      {});
    evaluate('retention', 'the kept backup still verifies and previews ok after retention',
      keptVerify.status === 200 && keptVerify.body?.verified?.ok === true && keptPreview.body?.preview?.ok === true, {});

    // Integrity of the live DB after all HTTP restore operations.
    const integrity = runtime.db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
    const fkIssues = runtime.db.prepare('PRAGMA foreign_key_check').all();
    evaluate('isolation', `source SQLite stays healthy after the drill (integrity_check ok, no FK violations, ${MIGRATION_COUNT} migrations)`,
      integrity.length === 1 && integrity[0] === 'ok' && fkIssues.length === 0
      && runtime.db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c === MIGRATION_COUNT,
      { integrity, fkIssueCount: fkIssues.length });

    // =====================================================================
    // Legacy offline full-SQLite encrypted backup restore (the ONLY path that
    // actually restores the database). It is NOT the V7 runtime HTTP API.
    // =====================================================================
    const legacyOutDir = path.join(tempBase, 'legacy-backups');
    const legacyCreateStart = performance.now();
    const legacyCreated = createBackup({ dbPath, outDir: legacyOutDir, passphrase: STRONG, keepLast: 10 });
    const legacyCreateMs = performance.now() - legacyCreateStart;
    const legacyArchiveAbs = legacyCreated.path;
    const legacyArchiveSha = sha256Hex(readFileSync(legacyArchiveAbs));

    const legacyVerifyStart = performance.now();
    const legacyVerify = verifyBackup(legacyArchiveAbs, STRONG);
    const legacyVerifyMs = performance.now() - legacyVerifyStart;
    let legacyWrongPass = null;
    try { verifyBackup(legacyArchiveAbs, OTHER); legacyWrongPass = { threw: false }; } catch (error) { legacyWrongPass = { threw: true, message: String(error?.message ?? error).slice(0, 200) }; }
    const legacyTamperPath = path.join(tempBase, 'legacy-tampered.shallbak');
    const legacyTamperedBytes = Buffer.from(readFileSync(legacyArchiveAbs));
    legacyTamperedBytes[Math.floor(legacyTamperedBytes.length / 2)] ^= 0xff;
    writeFileSync(legacyTamperPath, legacyTamperedBytes);
    let legacyTamper = null;
    try { verifyBackup(legacyTamperPath, STRONG); legacyTamper = { threw: false }; } catch (error) { legacyTamper = { threw: true, message: String(error?.message ?? error).slice(0, 200) }; }

    const legacyPayload = JSON.parse(decryptLegacyArchive(readFileSync(legacyArchiveAbs), STRONG).toString('utf8'));
    const legacyFilePaths = sorted(legacyPayload.files.map((file) => file.path));
    const legacyTables = legacyPayload.manifest.schema.tables;

    const legacyTarget = path.join(tempBase, 'legacy-restore-target');
    const legacySourceData = dataManifestForDb(runtime.db);
    const legacySourceSchema = schemaManifestForDb(runtime.db);
    const legacySourceAudit = auditManifestForDb(runtime.db);
    // The legacy full-DB backup covers attachments/**. The V7 catalog mapping
    // prefixes these with "profile/"; the legacy file manifest uses the
    // restoreBackup layout (attachments/<rel>) plus the auxiliary root file.
    const legacyFileEntry = (abs, manifestPath) => {
      const st = statSync(abs);
      const bytes = readFileSync(abs);
      return { path: manifestPath, sha256: sha256Hex(bytes), bytes: bytes.length, mode: st.mode & 0o777, owner: OWNER_ID, group: GROUP_ID };
    };
    const legacySourceFiles = [
      ...walkRel(path.join(dataDir, 'attachments')).map((rel) => legacyFileEntry(path.join(dataDir, 'attachments', ...rel.split('/')), `attachments/${rel}`)),
      ...(existsSync(path.join(dataDir, 'plugin-connections.json')) ? [legacyFileEntry(path.join(dataDir, 'plugin-connections.json'), 'plugin-connections.json')] : []),
    ];
    legacySourceFiles.sort((a, b) => (a.path < b.path ? -1 : 1));
    const legacySourceFilesBefore = legacySourceFiles.map((file) => ({ ...file }));

    const legacyRestoreStart = performance.now();
    const legacyRestoreStartWall = Date.now();
    const legacyRestore = restoreBackup(legacyArchiveAbs, STRONG, legacyTarget);
    const legacyRestoreEndWall = Date.now();
    const legacyRestoreMs = performance.now() - legacyRestoreStart;
    const legacyRestoreElapsedMs = legacyRestoreEndWall - legacyRestoreStartWall;

    evaluate('legacy', 'legacy createBackup/verifyBackup/restoreBackup roundtrip restores the full SQLite DB into an isolated temp dir',
      legacyVerify.ok === true && legacyRestore.migrations === MIGRATION_COUNT
      && existsSync(legacyRestore.restored), { restored: path.basename(legacyRestore.restored), migrations: legacyRestore.migrations });
    evaluate('legacy', 'legacy verify rejects wrong passphrase and tampered archive',
      legacyWrongPass.threw === true && legacyTamper.threw === true, { wrongPass: legacyWrongPass, tamper: legacyTamper });
    evaluate('legacy', 'legacy archive is encrypted at rest (passphrase and attachment plaintext absent from archive bytes)',
      !readFileSync(legacyArchiveAbs).includes(Buffer.from(STRONG))
      && !readFileSync(legacyArchiveAbs).includes(Buffer.from(ATTACHMENT_NOTES)), {});
    // Observed security gap in the legacy path: secret-named attachments and the
    // live session tables are all inside the encrypted full-DB payload.
    evaluate('legacy', 'OBSERVED GAP: legacy full-DB backup includes secret-named attachments (.env, credentials.json) and live session tables',
      legacyFilePaths.includes('.env') && legacyFilePaths.includes('credentials.json')
      && legacyTables.includes('shall_account_sessions') && legacyTables.includes('sessions') && legacyTables.includes('pairing_tokens'),
      { legacyFilePaths, sessionTablesIncluded: legacyTables.filter((name) => /session|token|proof|account/.test(name)).slice(0, 20) });

    legacyRestoredDb = new DatabaseSync(legacyRestore.restored, { readOnly: true });
    const legacyRestoredData = dataManifestForDb(legacyRestoredDb);
    const legacyRestoredSchema = schemaManifestForDb(legacyRestoredDb);
    const legacyRestoredAudit = auditManifestForDb(legacyRestoredDb);
    const legacyRestoredIntegrity = legacyRestoredDb.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);

    const legacyRestoredFilePaths = sorted([
      ...walkRel(path.join(legacyTarget, 'attachments')).map((rel) => `attachments/${rel}`),
      ...(existsSync(path.join(legacyTarget, 'plugin-connections.json')) ? ['plugin-connections.json'] : []),
    ]);
    const legacyRestoredFiles = [];
    for (const rel of legacyRestoredFilePaths) {
      const abs = path.join(legacyTarget, ...rel.split('/'));
      const st = statSync(abs);
      const bytes = readFileSync(abs);
      legacyRestoredFiles.push({ path: rel, sha256: sha256Hex(bytes), bytes: bytes.length, mode: st.mode & 0o777, owner: OWNER_ID, group: GROUP_ID });
    }
    legacyRestoredFiles.sort((a, b) => (a.path < b.path ? -1 : 1));

    const legacyModeMismatches = legacyRestoredFiles.filter((file) => {
      const source = legacySourceFilesBefore.find((s) => s.path === file.path);
      return source && (source.mode !== file.mode || source.sha256 !== file.sha256);
    });
    evaluate('legacy', 'legacy restores attachment bytes exactly but does NOT preserve attachment mode (source 0640/0600 -> restored 0644)',
      legacyModeMismatches.length > 0 && legacyModeMismatches.some((file) => file.path === 'attachments/notes.txt' && file.mode === 0o644),
      { modeMismatchCount: legacyModeMismatches.length, sample: legacyModeMismatches.slice(0, 4).map((f) => ({ path: f.path, mode: f.mode.toString(8) })) });

    evaluate('legacy', 'legacy restored SQLite data/schema/audit content is identical to the source DB (post-restore verification)',
      manifestDigest(legacyRestoredData.tables) === manifestDigest(legacySourceData.tables)
      && manifestDigest(legacyRestoredSchema) === manifestDigest(legacySourceSchema)
      && manifestDigest(legacyRestoredAudit) === manifestDigest(legacySourceAudit)
      && legacyRestoredIntegrity.length === 1 && legacyRestoredIntegrity[0] === 'ok',
      { rowCount: legacyRestoredData.rowCount, tableCount: legacyRestoredData.tables.length });

    // Pure restoreDrill evaluation of the legacy restore (honest evidence).
    const legacyPlan = createRestoreDrillPlan({
      planId: 'v10-r02-legacy-full-db-drill',
      source: { profileId: LEGACY_SOURCE_PROFILE_ID, path: dataDir },
      target: { profileId: LEGACY_TARGET_PROFILE_ID, path: legacyTarget, isolated: true },
      backup: { id: legacyCreated.id, archiveSha256: legacyArchiveSha },
      expectedSchema: { version: MIGRATION_COUNT, supportedBackupVersions: [MIGRATION_COUNT], migrations: legacySourceSchema.migrations },
      requiredExclusionCategories: [],
    }, { now: BASE });
    const legacySteps = [
      { name: 'verify_archive', outcome: legacyVerify.ok === true ? 'ok' : 'failed' },
      { name: 'decrypt', outcome: 'ok' },
      { name: 'check_schema', outcome: 'ok' }, // restoreBackup compares migration COUNT with the manifest
      { name: 'check_space', outcome: 'skipped' }, // restoreBackup performs no free-space precheck
      { name: 'migrate', outcome: 'skipped' }, // restoreBackup executes no migration step
      { name: 'write', outcome: 'ok' },
      { name: 'verify_restored', outcome: 'ok' }, // harness re-checked integrity/foreign keys and row digests
    ];
    const legacyEvalInput = {
      plan: legacyPlan,
      sourceBefore: {
        profile: { profileId: LEGACY_SOURCE_PROFILE_ID, path: dataDir },
        data: { tables: legacySourceData.tables }, schema: legacySourceSchema,
        files: legacySourceFilesBefore, audit: legacySourceAudit,
        account: { accountId: runtime.bootstrap.owner.id, consentEpoch: 0, revocationEpoch: 0, revoked: [] },
        excluded: { externalProjects: [], binaries: [], tokens: [], deviceSecrets: [] },
      },
      sourceAfter: {
        profile: { profileId: LEGACY_SOURCE_PROFILE_ID, path: dataDir },
        data: { tables: legacySourceData.tables }, schema: legacySourceSchema,
        files: legacySourceFilesBefore, audit: legacySourceAudit,
        account: { accountId: runtime.bootstrap.owner.id, consentEpoch: 0, revocationEpoch: 0, revoked: [] },
        excluded: { externalProjects: [], binaries: [], tokens: [], deviceSecrets: [] },
      },
      targetBefore: { profile: { profileId: LEGACY_TARGET_PROFILE_ID, path: legacyTarget }, isolated: true, files: [], data: { tables: [] } },
      targetAfter: {
        profile: { profileId: LEGACY_TARGET_PROFILE_ID, path: legacyTarget },
        data: { tables: legacyRestoredData.tables }, schema: legacyRestoredSchema,
        files: legacyRestoredFiles, audit: legacyRestoredAudit,
        account: { accountId: runtime.bootstrap.owner.id, consentEpoch: 0, revocationEpoch: 0, revoked: [] },
        excluded: { externalProjects: [], binaries: [], tokens: [], deviceSecrets: [] },
        // runtime omitted on purpose: the legacy restore has no sealed runtime collection model
      },
      backup: {
        id: legacyCreated.id, archiveSha256: legacyArchiveSha, outcome: 'ok',
        excluded: { externalProjects: [], binaries: [], tokens: [], deviceSecrets: [] },
      },
      restore: {
        attemptId: legacyCreated.id, outcome: 'completed',
        target: { profileId: LEGACY_TARGET_PROFILE_ID, path: legacyTarget },
        steps: legacySteps,
        space: { availableBytes: availableBytesFor(tempBase) },
      },
      receipts: {
        recovery: { startedAt: legacyRestoreStartWall, finishedAt: legacyRestoreEndWall },
        dataLoss: { rows: 0, bytes: 0 },
      },
    };
    const legacyReport = evaluateRestoreRehearsal(legacyEvalInput, { now: BASE + 600_000 });
    const legacySummary = summarizeDrillReport(legacyReport);

    evidence.legacy = {
      api: 'packages/shall-backup index.js createBackup/verifyBackup/restoreBackup (legacy offline full-SQLite flow; NOT wired to V7 HTTP)',
      backupId: legacyCreated.id,
      archiveBytes: legacyCreated.bytes,
      dbSha256: legacyCreated.dbSha256,
      archiveSha256: legacyArchiveSha,
      manifestCounts: legacyCreated.manifestCounts,
      filesCount: legacyCreated.files,
      auxiliaryStores: legacyCreated.auxiliaryStores,
      verifyOk: legacyVerify.ok === true,
      wrongPass: legacyWrongPass,
      tamper: legacyTamper,
      decryptedFiles: legacyFilePaths,
      tablesIncluded: legacyTables.length,
      sessionTablesIncluded: legacyTables.filter((name) => /session|token|proof|account/.test(name)).slice(0, 20),
      restore: legacyRestore,
      restoreElapsedMs: legacyRestoreElapsedMs,
      createMs: round3(legacyCreateMs),
      verifyMs: round3(legacyVerifyMs),
      restorePerfMs: round3(legacyRestoreMs),
      modeMismatchCount: legacyModeMismatches.length,
      modeMismatchSample: legacyModeMismatches.slice(0, 6).map((file) => ({ path: file.path, mode: file.mode.toString(8) })),
      dataRows: legacyRestoredData.rowCount,
      dataTables: legacyRestoredData.tables.length,
      planId: legacyPlan.planId,
      planDigest: legacyPlan.planDigest,
      steps: legacySteps,
      report: legacySummary,
    };

    evaluate('drill-legacy', 'pure restoreDrill evaluator BLOCKS the legacy full-DB restore on the remaining contract gaps (not a pass)',
      legacyReport.verdict === 'blocked' && legacyReport.ok === false, { blockerCount: legacyReport.blockers.length, blockerCounts: legacySummary.blockerCounts });
    evaluate('drill-legacy', 'legacy restore\'s data/schema/audit checks PASS (row-level content recovered) — the failure is not data loss',
      legacySummary.checks.data === true && legacySummary.checks.schema === true && legacySummary.checks.audit === true,
      { checks: { data: legacySummary.checks.data, schema: legacySummary.checks.schema, audit: legacySummary.checks.audit } });
    evaluate('drill-legacy', 'legacy restore is blocked by file mode mismatches, skipped check_space/migrate steps and missing runtime collections',
      (legacySummary.blockerCounts.file_mode_mismatch ?? 0) > 0
      && (legacySummary.blockerCounts.restore_step_skipped ?? 0) >= 2
      && (legacySummary.blockerCounts.runtime_manifest_missing ?? 0) > 0,
      { file_mode_mismatch: legacySummary.blockerCounts.file_mode_mismatch ?? 0, restore_step_skipped: legacySummary.blockerCounts.restore_step_skipped ?? 0, runtime_manifest_missing: legacySummary.blockerCounts.runtime_manifest_missing ?? 0 });
    evaluate('drill-legacy', 'legacy recovery is measured (receipt-based) with zero measured row/byte data loss',
      legacySummary.recoveryTime.status === 'measured' && legacySummary.recoveryTime.elapsedMs === legacyRestoreElapsedMs
      && legacySummary.dataLoss.status === 'measured' && legacySummary.dataLoss.rows === 0 && legacySummary.dataLoss.bytes === 0,
      { elapsedMs: legacySummary.recoveryTime.elapsedMs, dataLoss: legacySummary.dataLoss });

    // ---- findings (severity attached to observed facts only) -------------
    const v7c = v7Summary.blockerCounts;
    evidence.findings = [
      {
        id: 'V10-R02-F01', severity: 'high', kind: 'gap',
        title: 'V7 runtime encrypted backup cannot restore the live SQLite database; only profile files + redacted JSON snapshot',
        detail: `Backup sources are settings/attachments/previews/game-projects/safe-snapshot. The DB only appears as a redacted JSON file snapshot/safe-profile.json. Restore-dir/live commit writes files only. The isolated copy of the clean restore output has ${isolatedFiles.length} file(s) and no SQLite database; the pure evaluator reports ${v7c.data_table_missing ?? 0} data_table_missing blockers (${v7Summary.dataSummary.rows.missing} missing rows across ${dmAtBackup.tables.length} source tables, ${dmAtBackup.byteCount} source row bytes).`,
        evidence: 'drillV7.report.blockerCounts, drillV7.report.dataSummary',
      },
      {
        id: 'V10-R02-F02', severity: 'high', kind: 'gap',
        title: 'No isolated-profile target; restore-dir is an overlay inside the source dataDir',
        detail: `For a clean backup preview reported every profile file unchanged and only the virtual snapshot/safe-profile.json as add, so restore-dir committed ${commitDirRes.body.restoredPaths.length} file (safe-profile.json) and zero profile files. After post-backup edits restore-dir wrote only ${restored2Paths.length} of ${manifestPaths.length} backup files (add paths), never a complete profile. The restore directory is <dataDir>/v7-backup-restore/<stagingId>/files, inside the source path; createRestoreDrillPlan refuses it with ${productRestoreDirTargetError?.code ?? 'no error'}. An isolated profile had to be assembled by this harness (non-product step).`,
        evidence: 'restoreDir, drillV7.isolatedPaths, drillV7.productRestoreDirTargetError',
      },
      {
        id: 'V10-R02-F03', severity: 'high', kind: 'gap',
        title: 'No schema-migration step on restore; only a schema version integer is carried/gated',
        detail: `manifest.schema = ${JSON.stringify(manifest1.schema)} (no expected/restored migration chain). Preview checks schema only against the live schema_migrations COUNT. The honest step map therefore records migrate: skipped (restoreDrill/restore_step_skipped). Legacy restoreBackup likewise compares only the manifest migration count and executes no migration.`,
        evidence: 'backup.schema, drillV7.steps, legacy.steps',
      },
      {
        id: 'V10-R02-F04', severity: 'high', kind: 'gap',
        title: 'No audit-history / hash-chain evidence and no consent-epoch model in runtime backup receipts',
        detail: `V7 backup manifest has no audit field at all; runtime audit_events has no hash/prev_hash columns (harness derived hashes from row JSON). The pure restoreDrill audit history + account consentEpoch/revocationEpoch contract cannot be filled from runtime evidence; the evaluator blocks with ${v7c.audit_missing ?? 0} audit_missing (V7) and schema/audit evidence derived by harness only.`,
        evidence: 'drillV7.report.blocks, seeded.auditEventIds',
      },
      {
        id: 'V10-R02-F05', severity: 'medium', kind: 'gap',
        title: 'Runtime collections (schedules/devices/approvals/inFlightWrites) are not captured or sealed by the V7 backup',
        detail: `manifest.runtimeCounts = ${JSON.stringify(manifest1.runtimeCounts)} even though the source DB has a device row (dev_w350_synthetic). No runtime array is passed to createEncryptedBackup; preview/stage runtimeInactive:true / requiresReconciliation:true are vacuous for zero records. The pure restoreDrill runtime-sealing check is therefore not exercised by this runtime.`,
        evidence: 'seeded.deviceRowId, backup.manifest.runtimeCounts',
      },
      {
        id: 'V10-R02-F06', severity: 'high', kind: 'defect',
        title: 'Safe snapshot excludes session token tables but still includes account / account-identity linkage rows',
        detail: `excludedTables includes ${JSON.stringify(snapshot.excludedTables)}. snapshot.tables still includes non-empty ${JSON.stringify(accountTablesInSnapshot)} — including shall_account_identities with issuer/subject (${OWNER_USER.sub} present) and shall_account_migration_claims/audit. users.email is redacted to [REDACTED:email]. This contradicts a "no live accounts" reading of the no-secrets claim; only sessions/tokens are excluded.`,
        evidence: 'secrets evaluation details, drillV7',
      },
      {
        id: 'V10-R02-F07', severity: 'medium', kind: 'limit',
        title: 'Safe snapshot over-redacts by column-name heuristic and caps rows/size',
        detail: `excludedColumns has ${snapshot.excludedColumns.length} entries, including non-secret analytics/identity columns (e.g. resource_usage.tokens_input/tokens_output, design_tokens.token_type, execution_contexts.session_id, fencing_counters.next_token). Per-table cap 5000 rows and 16 MiB serialised cap (marked truncated) are untested here at scale; this run had truncated=${snapshot.truncated}, omittedTables=${snapshot.omittedTables.length}.`,
        evidence: 'secrets evaluation details',
      },
      {
        id: 'V10-R02-F08', severity: 'high', kind: 'gap',
        title: 'Legacy full-DB backup includes secret-named attachments and live session/account tables (encrypted at rest)',
        detail: `Legacy createBackup encrypted payload files = ${JSON.stringify(legacyFilePaths)} (includes .env and credentials.json); schema tables includes shall_account_sessions, sessions, pairing_tokens and the rest of the live DB (${legacyTables.length} tables). It does not apply the encryptedBackup default secret-path denylist and has no runtime-safe-snapshot exclusion. The archive is AES-256-GCM encrypted, so this is an at-rest plaintext-after-decrypt exposure, not a plaintext-at-rest leak.`,
        evidence: 'legacy.decryptedFiles, legacy.sessionTablesIncluded',
      },
      {
        id: 'V10-R02-F09', severity: 'medium', kind: 'defect',
        title: 'Legacy full-DB restore does not preserve attachment/auxiliary file permissions',
        detail: `restoreBackup writes attachments and auxiliary stores with default-file modes: ${legacyModeMismatches.length} files differ from source (e.g. attachments/notes.txt source 0640 -> restored 0644). Verified via stat after restore; harness evidence lists path + octal mode.`,
        evidence: 'legacy.modeMismatchCount, legacy.modeMismatchSample',
      },
      {
        id: 'V10-R02-F10', severity: 'medium', kind: 'gap',
        title: 'Legacy full-DB restore has no preview/stage/security-epoch gate, no space precheck and no runtime collections',
        detail: `Legacy restoreBackup(archive, passphrase, targetDir) has no security metadata / revocation gate, no preview plan, no free-space check (step check_space: skipped), no migration step (migrate: skipped) and no runtime sealing (runtime omitted -> runtime_manifest_missing). The pure evaluator blocks it for those reasons while data/schema/audit pass.`,
        evidence: 'legacy.report.blockerCounts, legacy.steps',
      },
      {
        id: 'V10-R02-F11', severity: 'low', kind: 'limit',
        title: 'Source manifest is not naturally byte-stable across a driver run: runtime bookkeeping + session liveness change SQLite rows',
        detail: `Every authenticated V7 request updates shall_account_sessions liveness; create/stage/commit write workforce_settings[v7.backup.state.v1]. The pure restoreDrill isolation digest compares manifests exactly; this harness excluded shall_account_sessions and the v7.backup.state.v1 row to compute "stable" source digests (recorded as normalizedOut). No runtime-provided canonical manifest exists.`,
        evidence: 'isolation evaluation detail',
      },
      {
        id: 'V10-R02-F12', severity: 'low', kind: 'gap',
        title: 'Runtime emits no recovery-time or data-loss receipt; harness had to time requests and compute loss',
        detail: `V7 responses carry no timing or data-loss fields. Recovery time was measured by the harness around preview->stage->restore-dir commit (${recoveryElapsedMs} ms this run), data loss from the manifest comparison (${dmAtBackup.rowCount} source rows missing in the restore output). The pure evaluator's receipts are caller_supplied; only the harness can supply them.`,
        evidence: 'timing, drillV7.recoveryReceipt, drillV7.dataLossReceipt',
      },
    ];

    evidence.limits = [
      'Synthetic temp-only drill: temp SQLite file (68 migrations), temp dataDir, loopback test IdP owner, synthetic constants; no real account, owner runtime, Kiorly data, network provider or real secret.',
      'In-process app.request + loopback IdP only (no browser, no OS-level firewall, no packaged app, no restart of the host process).',
      'One observed run: recovery timings are single-sample host measurements, not performance guarantees.',
      'restoreDrill evidence is harness-built from actual receipts; audit hashes are sha256(row JSON) because audit_events has no hash columns; account consentEpoch has no runtime counterpart and was set to 0; revocationEpoch was mapped to security.epochs.device.',
      'Source stable manifests exclude shall_account_sessions (session liveness) and workforce_settings[v7.backup.state.v1] (runtime backup-state bookkeeping); all other tables/rows were compared.',
      'The isolated profile used for the V7 evaluation is a harness copy of <dataDir>/v7-backup-restore/<stagingId>/files: the product has no isolated-profile target. It is NOT a product capability.',
      'Pure restoreDrill evaluation blocking is expected evidence of product/runtime contract gaps, not a claim that the runtime backup itself is corrupt or unusable for profile files.',
      'Legacy full-DB path was exercised directly via packages/shall-backup index.js (not through V7 HTTP); it is the existing offline VACUUM-INTO flow, not a V7 runtime route.',
      'No source file was modified; only the three NEW files in scope.newFiles exist on this branch.',
    ];

    // Secret-leak check over the pre-final evidence serialization (before
    // finishedAt/evaluations are attached) — a real assertion, not a label.
    const preFinalSerialized = JSON.stringify(evidence);
    evaluate('meta', 'no passphrase, synthetic client secret or owner session token is present in the serialized evidence',
      !preFinalSerialized.includes(STRONG) && !preFinalSerialized.includes(OTHER)
      && !preFinalSerialized.includes(CLIENT_SECRET) && !preFinalSerialized.includes(ownerSessionToken),
      { preFinalCharacters: preFinalSerialized.length });

    // Authoritative pass/fail for this drill run.
    const failed = evaluations.filter((entry) => !entry.ok).map((entry) => `${entry.group}: ${entry.name}`);
    const groups = {};
    for (const entry of evaluations) {
      if (!(entry.group in groups)) groups[entry.group] = true;
      if (!entry.ok) groups[entry.group] = false;
    }
    evidence.evaluations = evaluations;
    evidence.result = {
      ok: failed.length === 0,
      groups,
      failedEvaluations: failed,
      verdict: failed.length ? `FAIL: ${failed.join('; ')}` : 'PASS',
      drillV7Verdict: v7Report.verdict,
      legacyDrillVerdict: legacyReport.verdict,
      honesty: 'Opt-in temp synthetic drill. Evidence written in finally before assertions surface a failure. Pure restoreDrill blocked verdicts are recorded product gaps, not a pass.',
    };
    evidence.ok = evidence.result.ok;
    evidence.evaluations = evaluations;
    assert.equal(failed.length, 0, `V10 R02 runtime backup/restore drill gates failed: ${failed.join('; ')}`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  } catch (error) {
    evidence.error = {
      message: String((error && error.message) || error).slice(0, 2000),
      stack: String((error && error.stack) || '').slice(0, 4000),
    };
    throw error;
  } finally {
    try { legacyRestoredDb?.close(); } catch { /* closed */ }
    try { if (runtime?.db && typeof runtime.db.close === 'function') runtime.db.close(); } catch { /* closed */ }
    try { if (provider && typeof provider.close === 'function') await provider.close(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }

    for (const [key, value] of savedShallEnv) process.env[key] = value;
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SHALL_') && !savedShallEnv.has(key)) delete process.env[key];
    }

    evidence.finishedAt = new Date().toISOString();
    evidence.generatedAt = new Date().toISOString();
    evidence.evaluations = evaluations;
    let serialized = JSON.stringify(evidence, null, 2);
    // Never persist a session token, synthetic client secret or passphrase.
    if (ownerSessionToken) serialized = serialized.split(ownerSessionToken).join('[redacted-owner-session-token]');
    serialized = serialized.split(CLIENT_SECRET).join('[redacted-test-only-client-secret]');
    if (serialized.includes(STRONG)) {
      evidence.secretLeakGuard = 'passphrase appeared in serialized evidence and was removed';
      serialized = serialized.split(STRONG).join('[redacted-synthetic-passphrase]');
    }
    mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }
});

// Local helper used by one evaluation above (kept out of the evidence).
function stateRowsContain(db, needle) {
  for (const row of db.prepare('SELECT value_json FROM workforce_settings').all()) {
    if (String(row.value_json).includes(needle)) return true;
  }
  return false;
}
