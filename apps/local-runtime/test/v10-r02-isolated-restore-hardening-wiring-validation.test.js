// V10 R02 / SW-581 — independent validation of the isolated-restore hardening
// (w574) + runtime/API/UI wiring (w575) + account model (w562).
//
// Validation-only: this file does not modify product source. It builds its own
// temp fixtures (own ids, own seed rows, own mutations) and drives the real
// createApp runtime + temp SQLite/dataDir + gated loopback synthetic IdP, the
// owner-only HTTP restore routes, the real isolated restore service, the
// evidence adapter and the product restoreDrill evaluator.
//
// TARGETED, KEYCHAIN-FREE ONLY. No Keychain/SecureStore/credentials test is
// imported or run and the full `npm test` suite is never run. Synthetic temp
// dirs only; no live owner dataDir is touched.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  ISOLATED_RESTORE_ERROR_CODES as E,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAccountEvidence,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  V7_RESTORE_APPLY_PATH,
  V7_RESTORE_PREVIEW_PATH,
  V7_RESTORE_READINESS_PATH,
  V7_RESTORE_SCHEMA,
  createV7RestoreCoordinator,
} from '../src/v7RestoreWiring.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  ensureAccountSecurityState,
  grantAccountConsent,
  revokeAccount,
  withdrawAccountConsent,
} from '../../../packages/shall-product/src/accountSecurity.js';
import { OfflineOutboxService } from '../../../packages/shall-product/src/offlineOutbox.js';
import {
  createEncryptedBackup,
  decryptEncryptedBackup,
} from '../../../packages/shall-backup/src/encryptedBackup.js';

// ---------------------------------------------------------------------------
// Constants (all synthetic; unique to this w581 validation)
// ---------------------------------------------------------------------------

const PASSPHRASE = 'w581-independent-validation-synthetic-passphrase';
const WRONG_PASSPHRASE = 'w581-independent-validation-wrong-passphrase';
const ACCOUNT = 'acc_w581';
const AT = '2026-12-23T08:00:00.000Z';
const T_GRANT = '2026-12-23T08:00:01.000Z';
const T_LATER = '2026-12-23T08:05:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const NOW = Date.parse('2026-12-23T12:00:00.000Z');

const TOKEN_ACTIVE = 'W581_WORKER_TOKEN_ACTIVE_MARKER_0000000000000000000000000000000000';
const TOKEN_REVOKED = 'W581_WORKER_TOKEN_REVOKED_MARKER_000000000000000000000000000000000';
const OUTBOX_LEASE = 'W581_OFFLINE_OUTBOX_LEASE_TOKEN_MARKER_000000000000000000000000000';

const CLIENT_ID = '1234567890-w581validation.apps.googleusercontent.com';
const CLIENT_SECRET = ['w581', 'validation', 'only', 'client', 'secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43181/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w581-owner-1', email: 'w581-owner@example.invalid', email_verified: true,
  name: 'W581 Owner', picture: 'https://example.invalid/w581-owner.png',
});
const NONOWNER_USER = Object.freeze({
  sub: 'google-sub-w581-nonowner-2', email: 'w581-nonowner@example.invalid', email_verified: true,
  name: 'W581 Nonowner', picture: 'https://example.invalid/w581-nonowner.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

// ---------------------------------------------------------------------------
// Shared helpers — deliberately independent of any existing w56x/w57x test helper
// ---------------------------------------------------------------------------

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function safeName(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

/** Logical (content) fingerprint of every user table in a SQLite DB. */
function logicalDbFingerprint(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const names = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all().map((row) => row.name);
    const parts = [];
    const perTable = {};
    let totalRows = 0;
    for (const name of names) {
      const rows = db.prepare(`SELECT * FROM ${safeName(name)}`).all()
        .map((row) => JSON.stringify(row)).sort();
      totalRows += rows.length;
      const hash = sha256Hex(rows.join('\n'));
      perTable[name] = { rows: rows.length, sha256: hash };
      parts.push(`${name}\u0000${hash}`);
    }
    return {
      tables: names.length,
      rows: totalRows,
      sha256: sha256Hex(parts.join('\n')),
      perTable,
    };
  } finally {
    db.close();
  }
}

function captureThrow(fn) {
  try {
    const value = fn();
    return { threw: false, value, code: null, status: null, message: null };
  } catch (error) {
    return {
      threw: true,
      value: null,
      code: error?.code ?? null,
      status: Number.isInteger(error?.status) ? error.status : null,
      message: String(error?.message ?? error),
      extra: error?.extra ?? null,
      details: error?.details ?? null,
    };
  }
}

function assertWiringError(result, code, status, label) {
  assert.equal(result.threw, true, `${label}: expected a refusal, but the call succeeded`);
  assert.equal(result.code, code, `${label}: expected code ${code}, got ${result.code}`);
  if (status !== undefined) assert.equal(result.status, status, `${label}: expected HTTP status ${status}, got ${result.status}`);
}

// ---------------------------------------------------------------------------
// Temp fixture for coordinator-level negative gates (migration-only DB)
// ---------------------------------------------------------------------------

function seedMinimalLedgerFixture(db, { ledgerState }) {
  db.exec('BEGIN');
  try {
    const insert = (sql, ...params) => db.prepare(sql).run(...params);
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't_w581', 'w581-validation', 'W581 Validation Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o_w581', 't_w581', 'W581 Validation Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w_w581', 'o_w581', 'W581 Validation Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u_w581', 't_w581', 'owner@w581.invalid', 'W581 Validation Owner', 'org_owner', 'active');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)',
      'p_w581', 'w_w581', 'W581 Validation Project', 'existing', 'active');

    if (ledgerState !== 'none') {
      insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)',
        ACCOUNT, 'u_w581', 'active', AT, AT);
      ensureAccountSecurityState(db, { accountId: ACCOUNT, at: AT });
      if (ledgerState !== 'not_recorded') {
        grantAccountConsent(db, { accountId: ACCOUNT, actor: 'owner:w581-validation', at: T_GRANT });
      }
      if (ledgerState === 'withdrawn') {
        withdrawAccountConsent(db, { accountId: ACCOUNT, actor: 'owner:w581-validation', at: T_LATER });
      }
      if (ledgerState === 'revoked') {
        revokeAccount(db, { accountId: ACCOUNT, actor: 'owner:w581-validation', at: T_LATER });
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createCoordinatorFixture(t, { ledgerState = 'granted' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w581-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const applied = migrate(db);
  assert.ok(applied.length > 0, 'fixture must migrate through the shipped chain');
  seedMinimalLedgerFixture(db, { ledgerState });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  writeFileSync(join(live, 'brand.json'), '{"name":"W581 validation brand"}\n');
  chmodSync(join(live, 'brand.json'), 0o600);
  return { root, live, dbPath, ledgerState, archivePath: null, targetDir: join(root, 'isolated-target') };
}

function backupCoordinatorFixture(fixture) {
  const outDir = join(fixture.root, 'archives');
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const created = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir,
    passphrase: PASSPHRASE, now: new Date(BACKUP_ISO),
  });
  fixture.archivePath = created.archivePath;
  return created;
}

function coordinatorFor(fixture, overrides = {}) {
  return createV7RestoreCoordinator({
    liveDataDir: fixture.live,
    databasePath: fixture.dbPath,
    now: () => NOW,
    ...overrides,
  });
}

function previewBody(fixture, extra = {}) {
  return { archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: fixture.targetDir, ...extra };
}

function applyBody(fixture, preview, extra = {}) {
  return {
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: fixture.targetDir,
    confirm: true, previewDigest: preview.previewDigest, ...extra,
  };
}

function mutateDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    fn(db);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
}

function assertTargetAbsent(fixture, label) {
  assert.equal(existsSync(fixture.targetDir), false, `${label}: target must not exist after a fail-closed refusal`);
}

// ---------------------------------------------------------------------------
// Real createApp runtime + loopback synthetic IdP
// ---------------------------------------------------------------------------

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${(await start.clone().text()).slice(0, 400)}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${(await callbackResponse.clone().text()).slice(0, 400)}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date(NOW).toISOString(), method: 'w581-synthetic-validation-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w581-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w581-synthetic-validation-identity' },
  });
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    get: (path, headers) => call('GET', path, undefined, headers),
    post: (path, body, headers) => call('POST', path, body === undefined ? {} : body, headers),
  };
}

async function bootRuntime(t) {
  const savedEnv = new Map(Object.keys(process.env)
    .filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_TEST_ONLY_IDP = '1';
  const dir = mkdtempSync(join(tmpdir(), 'shall-w581-api-'));
  let provider = null;
  let runtime = null;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, NONOWNER_USER], issuer: ISSUER,
      // Deterministic iat/exp/code expiry: the IdP must use the same frozen
      // clock as the runtime's authNow, otherwise the wall clock eventually
      // overtakes NOW and a freshly minted ID token has iat > now
      // (id_token_issued_in_future). This does not weaken any auth check.
      clock: () => NOW,
    });
    Object.assign(process.env, AUTH_ENV);
    const liveDir = join(dir, 'live');
    mkdirSync(liveDir, { mode: 0o700 });
    const dbPath = join(liveDir, 'runtime.sqlite');
    const clock = { now: NOW };
    runtime = createApp({
      dbPath, dataDir: liveDir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, authNow: () => clock.now,
      scheduleNow: () => clock.now, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;
    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const ownerTenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id).tenant_id;
    const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(bootstrap.workspaceId).org_id;
    const nonownerId = 'u_w581_nonowner';
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run(nonownerId, ownerTenantId, NONOWNER_USER.email, 'W581 Nonowner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)').run(ownerOrgId, nonownerId, 'org_owner');
    await linkIdentity(runtime, { subject: NONOWNER_USER.sub, ownerUserId: nonownerId });

    const owner = await signIn(app);
    const nonowner = await signIn(app, { params: { test_user: '1' } });
    const ownerApi = clientFor(app, owner.cookie);
    const nonownerApi = clientFor(app, nonowner.cookie);
    const anonApi = clientFor(app, '');

    // The account security ledger the restore gate requires. Sign-in already
    // ran ensureAccountForUser (creating a not_recorded state); consent is an
    // explicit grant transition, never inferred.
    const ownerAccountRow = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(bootstrap.owner.id);
    assert.ok(ownerAccountRow, 'signed-in owner has a real product-db account');
    const accountId = ownerAccountRow.id;
    ensureAccountSecurityState(db, { accountId, at: AT });
    grantAccountConsent(db, { accountId, actor: 'owner:w581-validation', at: T_GRANT });

    const ctx = {
      runtime, app, db, bootstrap, dir, liveDir, dbPath, clock, provider,
      owner, nonowner, ownerApi, nonownerApi, anonApi, accountId,
      savedEnv,
      close: async () => {
        try { runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
        try { await runtime?.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
        try { runtime?.db?.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
        try { await provider?.close(); } catch { /* best effort */ }
        for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
        for (const [key, value] of savedEnv) process.env[key] = value;
      },
    };
    t.after(async () => { await ctx.close(); });
    return ctx;
  } catch (error) {
    try { runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { runtime?.db?.close(); } catch { /* best effort */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    try { await provider?.close(); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
    throw error;
  }
}

/**
 * Seed a broad synthetic runtime dataset in the real createApp DB.
 * Includes the runtime hardening targets and the remaining job tables the
 * w574 handoff explicitly records as NOT in the hardening policy.
 */
function seedRuntimeRows(runtime, projectId) {
  const { db, bootstrap } = runtime;
  const ownerUserId = bootstrap.owner.id;
  const tenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(ownerUserId).tenant_id;
  db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
    .run(projectId, bootstrap.workspaceId, 'W581 Validation Project', 'existing', 'active');

  const insert = (sql, ...params) => db.prepare(sql).run(...params);
  db.exec('BEGIN');
  try {
    // Schedules: one active, one already paused.
    insert(`INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    'sch_w581_active', ownerUserId, tenantId, bootstrap.workspaceId, 'W581 active schedule', 'UTC', '{"kind":"daily"}',
    '2026-12-23T00:00:00.000Z', ownerUserId, AT, AT);
    insert(`INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at,state,paused_at,pause_reason,revision)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    'sch_w581_paused', ownerUserId, tenantId, bootstrap.workspaceId, 'W581 paused schedule', 'UTC', '{"kind":"weekly"}',
    '2026-12-23T00:00:00.000Z', ownerUserId, AT, AT, 'paused', AT, 'owner_pause', 2);

    // Occurrences/runs: queued, running, pending (left alone by design), succeeded.
    insert(`INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at,completed_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'occ_w581_queued', 'sch_w581_active', AT, AT, 'queued', 0, AT, AT, null);
    insert(`INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at,completed_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'occ_w581_running', 'sch_w581_active', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', 'running', 0, AT, AT, null);
    insert(`INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at,completed_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'occ_w581_pending', 'sch_w581_active', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'pending', 0, AT, AT, null);
    insert(`INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at,completed_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'occ_w581_done', 'sch_w581_active', '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z', 'succeeded', 0, AT, AT, AT);

    insert(`INSERT INTO schedule_runs(id,schedule_id,occurrence_id,attempt,status,idempotency_key,catch_up,requires_approval,queued_at,started_at,finished_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, 'run_w581_queued', 'sch_w581_active', 'occ_w581_queued', 1, 'queued', 'w581-idem-queued', 0, 0, AT, null, null);
    insert(`INSERT INTO schedule_runs(id,schedule_id,occurrence_id,attempt,status,idempotency_key,catch_up,requires_approval,queued_at,started_at,finished_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, 'run_w581_running', 'sch_w581_active', 'occ_w581_running', 1, 'running', 'w581-idem-running', 0, 0, AT, AT, null);
    insert(`INSERT INTO schedule_runs(id,schedule_id,occurrence_id,attempt,status,idempotency_key,catch_up,requires_approval,queued_at,started_at,finished_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, 'run_w581_done', 'sch_w581_active', 'occ_w581_done', 1, 'succeeded', 'w581-idem-done', 0, 0, AT, AT, AT);

    // Devices: online, pending, offline-with-revoked_at, already revoked.
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)', 'dev_w581_online', ownerUserId, 'W581 Online', 'online');
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)', 'dev_w581_pending', ownerUserId, 'W581 Pending', 'pending_enrollment');
    insert('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)', 'dev_w581_offline', ownerUserId, 'W581 Offline', 'offline', AT);
    insert('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)', 'dev_w581_revoked', ownerUserId, 'W581 Revoked', 'revoked', AT);

    // Approvals: pending/approved must be invalidated; rejected/expired stay inert.
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap_w581_pending', 'external_write', 'project', projectId, 'w581-hash-pending', 'pending', ownerUserId);
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap_w581_approved', 'external_write', 'project', projectId, 'w581-hash-approved', 'approved', ownerUserId);
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap_w581_rejected', 'external_write', 'project', projectId, 'w581-hash-rejected', 'rejected', ownerUserId);
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap_w581_expired', 'external_write', 'project', projectId, 'w581-hash-expired', 'expired', ownerUserId);

    // Permissions / spending grants: active rows revoked, prior revocations preserved.
    insert(`INSERT INTO permission_grants(id,user_id,project_id,mode,scope_type,scope_id,ttl_seconds,metadata_json,created_at,expires_at,revoked_at,revoked_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, 'pg_w581_active', ownerUserId, projectId, 'full_admin', 'project_policy', projectId, 3600, '{}', AT, '2030-01-01T00:00:00.000Z', null, null);
    insert(`INSERT INTO permission_grants(id,user_id,project_id,mode,scope_type,scope_id,ttl_seconds,metadata_json,created_at,expires_at,revoked_at,revoked_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, 'pg_w581_revoked', ownerUserId, projectId, 'full_admin', 'project_policy', projectId, 3600, '{}', AT, '2030-01-01T00:00:00.000Z', AT, 'W581_PRIOR_REVOKE');
    insert(`INSERT INTO spending_authorizations(id,scope,scope_id,category,max_amount_cents,expires_at,approved_by,created_at,revoked_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'sp_w581_active', 'project', projectId, 'C', 100, '2030-01-01T00:00:00.000Z', ownerUserId, AT, null);
    insert(`INSERT INTO spending_authorizations(id,scope,scope_id,category,max_amount_cents,expires_at,approved_by,created_at,revoked_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'sp_w581_revoked', 'project', projectId, 'C', 100, '2030-01-01T00:00:00.000Z', ownerUserId, AT, AT);

    // Compute nodes with worker-token columns that must be scrubbed.
    insert(`INSERT INTO compute_nodes(id,owner_user_id,name,os,arch,status,last_heartbeat_at,worker_token_hash,worker_token_issued_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'cn_w581_token', ownerUserId, 'W581 Node Token', 'macos', 'arm64', 'enrolled', AT, TOKEN_ACTIVE, AT);
    insert(`INSERT INTO compute_nodes(id,owner_user_id,name,os,arch,status,last_heartbeat_at,worker_token_hash,worker_token_issued_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'cn_w581_revoked', ownerUserId, 'W581 Node Revoked', 'macos', 'arm64', 'revoked', AT, TOKEN_REVOKED, AT);
    insert(`INSERT INTO compute_nodes(id,owner_user_id,name,os,arch,status,last_heartbeat_at)
      VALUES (?,?,?,?,?,?,?)`, 'cn_w581_none', ownerUserId, 'W581 Node None', 'linux', 'x64', 'paused', AT);

    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'audit_w581_1', AT, tenantId, ownerUserId, 'w581.validation.event', '{"n":1}');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'audit_w581_2', AT, tenantId, ownerUserId, 'w581.validation.event', '{"n":2}');

    // ---- Residual job tables explicitly NOT in the w574 hardening policy ----
    insert(`INSERT INTO compute_leases(id,node_id,project_id,worker_id,task_ref,classification,status,lease_expires_at,last_heartbeat_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, 'lease_w581_compute', 'cn_w581_token', projectId, 'worker_w581', 'task_w581', 'project_internal', 'active', '2030-01-01T00:00:00.000Z', AT, AT, AT);
    insert(`INSERT INTO work_items(id,project_id,kind,title) VALUES (?,?,?,?)`, 'wi_w581', projectId, 'task', 'W581 work item');
    insert(`INSERT INTO task_leases(id,work_item_id,device_id,fencing_token,operation_id,state,acquired_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?)`, 'lease_w581_task', 'wi_w581', 'dev_w581_online', 1, 'op_w581', 'held', AT, '2030-01-01T00:00:00.000Z');
    insert(`INSERT INTO game_projects(id,project_id,name,concept,created_at,updated_at) VALUES (?,?,?,?,?,?)`,
      'gp_w581', projectId, 'W581 Game', 'Validation synthetic game', AT, AT);
    insert(`INSERT INTO game_build_jobs(id,game_id,target,status,current_step,steps_json,result_json,attempt_count,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, 'job_w581_game', 'gp_w581', 'web_reference', 'queued', 0, '[]', '{}', 0, AT, AT);
    insert(`INSERT INTO autopilot_runs(id,project_id,scope,status,cycle,config_json,gap_count,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, 'auto_w581', projectId, 'project', 'open', 1, '{}', 0, AT, AT);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function seedOutbox(runtime, projectId) {
  const outbox = runtime.offlineOutbox;
  outbox.enqueue({
    commandId: 'outbox_w581_pending', kind: 'prompt.create', scopeType: 'project', scopeId: projectId,
    payload: { text: 'w581 synthetic pending outbox row' }, now: new Date('2026-12-23T08:02:00.000Z'),
  });
  outbox.enqueue({
    commandId: 'outbox_w581_inflight', kind: 'prompt.create', scopeType: 'project', scopeId: projectId,
    payload: { text: 'w581 synthetic inflight outbox row' }, now: new Date('2026-12-23T08:02:00.000Z'),
  });
  runtime.db.prepare(`UPDATE shall_offline_outbox SET state = 'inflight', lease_token = ?, lease_expires_at = ?,
    needs_reconcile = 0, next_attempt_at = ? WHERE command_id = ?`).run(
    OUTBOX_LEASE, '2026-12-23T09:30:00.000Z', '2026-12-23T09:02:00.000Z', 'outbox_w581_inflight',
  );
}

function assertNoSecretOrPath(value, needles, label) {
  const text = JSON.stringify(value);
  for (const needle of needles) {
    assert.equal(text.includes(needle), false, `${label}: leaked secret/path substring ${needle}`);
  }
  for (const key of ['archivePath', 'targetDir', 'liveDataDir', 'canonicalPath', 'passphrase']) {
    assert.equal(text.includes(`"${key}"`), false, `${label}: leaked path/secret key ${key}`);
  }
}

// ---------------------------------------------------------------------------
// TEST 1 — real createApp end-to-end owner-only API + genuine ledger + hardening
// ---------------------------------------------------------------------------

test('W581 independent validation — real temp createApp + loopback synthetic IdP owner/nonowner: 401/403/405/query spoof, explicit confirm + single-use digest, hardened target rows, verified account evidence, live source unchanged, runtime not started, measured recovery/loss', {
  timeout: 300_000,
}, async (t) => {
  const ctx = await bootRuntime(t);
  const { app, db, bootstrap, liveDir, dbPath, dir, clock, ownerApi, nonownerApi, anonApi } = ctx;
  const projectId = 'p_w581_validation';
  seedRuntimeRows(ctx.runtime, projectId);
  seedOutbox(ctx.runtime, projectId);

  writeFileSync(join(liveDir, 'brand.json'), '{"name":"W581 Runtime Validation Brand"}\n');
  chmodSync(join(liveDir, 'brand.json'), 0o600);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');

  const accountId = ctx.accountId;
  assert.equal(db.prepare('SELECT consent_state FROM shall_account_security_state WHERE account_id = ?').get(accountId).consent_state, 'granted');

  const backup = createFullDatabaseBackup({
    dbPath, dataDir: liveDir, outDir: join(dir, 'archives'),
    passphrase: PASSPHRASE, now: new Date(clock.now),
  });
  const targetDir = join(dir, 'isolated-target-w581');
  const previewRequest = { archivePath: backup.archivePath, passphrase: PASSPHRASE, targetDir, accountId };
  const applyRequest = (preview, extra = {}) => ({
    ...previewRequest, confirm: true, previewDigest: preview.previewDigest, ...extra,
  });

  // ----- auth gates -----
  const anonReadiness = await anonApi.get(V7_RESTORE_READINESS_PATH);
  assert.equal(anonReadiness.status, 401);
  assert.equal(anonReadiness.body.code, 'auth/not-signed-in');
  const anonPreview = await anonApi.post(V7_RESTORE_PREVIEW_PATH, previewRequest);
  assert.equal(anonPreview.status, 401);
  const nonownerReadiness = await nonownerApi.get(V7_RESTORE_READINESS_PATH);
  assert.equal(nonownerReadiness.status, 403);
  assert.equal(nonownerReadiness.body.code, 'authz/route-not-wired');
  const nonownerPreview = await nonownerApi.post(V7_RESTORE_PREVIEW_PATH, previewRequest);
  assert.equal(nonownerPreview.status, 403);
  const nonownerApplyDenied = await nonownerApi.post(V7_RESTORE_APPLY_PATH, {
    ...previewRequest, confirm: true, previewDigest: '0'.repeat(64),
  });
  assert.equal(nonownerApplyDenied.status, 403);
  assert.equal(nonownerApplyDenied.body.code, 'authz/route-not-wired');

  // ----- owner readiness: read-only, query spoof ignored, no target created -----
  const readiness = await ownerApi.get(`${V7_RESTORE_READINESS_PATH}?ready=false&owner=spoof&targetDir=${encodeURIComponent(join(liveDir, 'spoof-target'))}`);
  assert.equal(readiness.status, 200, readiness.text.slice(0, 400));
  assert.equal(readiness.body.schema, V7_RESTORE_SCHEMA);
  assert.equal(readiness.body.operation, 'readiness');
  assert.equal(readiness.body.ready, true, JSON.stringify(readiness.body.blockers));
  assert.equal(readiness.body.autoRun, false);
  assert.equal(readiness.body.ownerOnly, true);
  assert.equal(readiness.body.restoredRuntimeStarted, false);
  assert.equal(readiness.body.lastOutcome, null, 'nothing has been applied by this runtime process yet');
  assert.equal(readiness.headers.get('cache-control'), 'no-store');
  assert.equal(existsSync(targetDir), false, 'readiness must not create a target');
  assert.equal(existsSync(join(liveDir, 'spoof-target')), false, 'query spoof target is never used');

  // ----- method gates (authenticated owner gets an explicit 405 + allow) -----
  for (const [path, method] of [
    [V7_RESTORE_PREVIEW_PATH, 'GET'], [V7_RESTORE_APPLY_PATH, 'GET'], [V7_RESTORE_READINESS_PATH, 'POST'],
  ]) {
    const response = method === 'GET'
      ? await ownerApi.get(path)
      : await ownerApi.post(path, {});
    assert.equal(response.status, 405, `${method} ${path} must be 405 for an owner`);
    assert.equal(response.body.code, 'restore/method-not-allowed');
    assert.equal(response.body.allow, method === 'GET' ? 'POST' : 'GET');
  }

  // ----- malformed body / unknown field / invalid JSON -----
  const rawBadJson = await app.request(`http://localhost${V7_RESTORE_PREVIEW_PATH}`, {
    method: 'POST', headers: { cookie: ctx.owner.cookie, 'content-type': 'application/json' }, body: '{"archivePath":',
  });
  assert.equal(rawBadJson.status, 400);
  assert.equal((await rawBadJson.json()).code, 'restore/invalid-body');
  const unknownField = await ownerApi.post(V7_RESTORE_PREVIEW_PATH, { ...previewRequest, ownerId: 'spoof' });
  assert.equal(unknownField.status, 400);
  assert.equal(unknownField.body.code, 'restore/invalid-input');
  const noPassphrase = await ownerApi.post(V7_RESTORE_PREVIEW_PATH, { archivePath: backup.archivePath, targetDir });
  assert.equal(noPassphrase.status, 400);
  assert.equal(noPassphrase.body.code, 'restore/invalid-input');

  // ----- preview: explicit owner action; query spoof is ignored; writes nothing -----
  const preview = await ownerApi.post(
    `${V7_RESTORE_PREVIEW_PATH}?targetDir=${encodeURIComponent(join(dir, 'spoof-target'))}&archivePath=/spoof&passphrase=spoofed`,
    previewRequest,
  );
  assert.equal(preview.status, 200, preview.text.slice(0, 500));
  assert.equal(preview.body.schema, V7_RESTORE_SCHEMA);
  assert.equal(preview.body.operation, 'preview');
  assert.equal(preview.body.ok, true);
  assert.match(preview.body.previewDigest, /^[0-9a-f]{64}$/);
  assert.equal(preview.body.confirmRequired, true);
  assert.equal(preview.body.confirmField, 'confirm');
  assert.equal(preview.body.target.isNew, true);
  assert.equal(preview.body.target.exists, false);
  assert.equal(preview.body.recoveryTime.status, 'not_measured');
  assert.equal(preview.body.accountEvidence.status, 'not_evaluated');
  assert.equal(preview.body.autoRun, false);
  assert.equal(preview.body.restoredRuntimeStarted, false);
  assert.equal(preview.body.ownerOnly, true);
  assert.equal(existsSync(targetDir), false, 'preview must not create the target');
  assert.equal(preview.text.includes(PASSPHRASE), false, 'passphrase never echoed');
  assert.equal(preview.text.includes(dir), false, 'filesystem paths never echoed');
  assert.equal(preview.text.includes('spoof-target'), false, 'query spoof never echoed');
  assertNoSecretOrPath(preview.body, [PASSPHRASE, dir, liveDir, backup.archivePath, targetDir], 'preview');

  // ----- apply gates that must not consume the preview or create the target -----
  const noConfirm = await ownerApi.post(V7_RESTORE_APPLY_PATH, { ...previewRequest, previewDigest: preview.body.previewDigest });
  assert.equal(noConfirm.status, 409);
  assert.equal(noConfirm.body.code, 'restore/confirmation-required');
  const stringConfirm = await ownerApi.post(V7_RESTORE_APPLY_PATH, { ...previewRequest, confirm: 'true', previewDigest: preview.body.previewDigest });
  assert.equal(stringConfirm.status, 409);
  assert.equal(stringConfirm.body.code, 'restore/confirmation-required');
  const noDigest = await ownerApi.post(V7_RESTORE_APPLY_PATH, { ...previewRequest, confirm: true });
  assert.equal(noDigest.status, 409);
  assert.equal(noDigest.body.code, 'restore/preview-required');
  const badDigest = await ownerApi.post(V7_RESTORE_APPLY_PATH, {
    ...previewRequest, confirm: true, previewDigest: 'a'.repeat(64),
  });
  assert.equal(badDigest.status, 409);
  assert.equal(badDigest.body.code, 'restore/preview-required');
  const mismatchedTarget = await ownerApi.post(V7_RESTORE_APPLY_PATH, {
    ...previewRequest, targetDir: join(dir, 'isolated-target-other'), confirm: true, previewDigest: preview.body.previewDigest,
  });
  assert.equal(mismatchedTarget.status, 409);
  assert.equal(mismatchedTarget.body.code, 'restore/preview-mismatch');
  const mismatchedScope = await ownerApi.post(V7_RESTORE_APPLY_PATH, {
    ...previewRequest, accountId: 'acc_w581_wrong', confirm: true, previewDigest: preview.body.previewDigest,
  });
  assert.equal(mismatchedScope.status, 409);
  assert.equal(mismatchedScope.body.code, 'restore/preview-mismatch');
  assert.equal(existsSync(targetDir), false, 'refused apply calls must not create a target');
  assert.equal(existsSync(join(dir, 'isolated-target-other')), false, 'mismatched target must not be created');
  assert.equal(ctx.runtime.scheduleTickTimer, null, 'no schedule timer was started');
  assert.equal(ctx.runtime.v7WatchdogTimer, null, 'no watchdog timer was started');

  // Two product accounts exist in this runtime's ledger (owner + linked
  // non-owner, both created by ensureAccountForUser). Without an explicit
  // accountId the multi-account archive must be refused, not auto-selected.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_account_security_state').get().c, 2,
    'the runtime carries two account ledger rows (owner + linked non-owner)');
  const noScopeTarget = join(dir, 'isolated-target-noscope');
  const noScopePreview = await ownerApi.post(V7_RESTORE_PREVIEW_PATH, {
    archivePath: backup.archivePath, passphrase: PASSPHRASE, targetDir: noScopeTarget,
  });
  assert.equal(noScopePreview.status, 200, 'preview does not preflight the account ledger');
  const noScopeApply = await ownerApi.post(V7_RESTORE_APPLY_PATH, {
    archivePath: backup.archivePath, passphrase: PASSPHRASE, targetDir: noScopeTarget,
    confirm: true, previewDigest: noScopePreview.body.previewDigest,
  });
  assert.equal(noScopeApply.status, 409);
  assert.equal(noScopeApply.body.code, 'ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_REQUIRED');
  assert.equal(existsSync(noScopeTarget), false, 'ambiguous multi-account scope leaves no target');

  // ----- live source BEFORE the successful apply (logical content: no auth-slide
  // because authNow is fixed to the same clock as the frozen runtime clock) -----
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  const liveBefore = logicalDbFingerprint(dbPath);
  const brandBefore = sha256Hex(readFileSync(join(liveDir, 'brand.json')));

  // ----- explicit confirm:true + the previewed single-use digest -----
  const apply = await ownerApi.post(V7_RESTORE_APPLY_PATH, applyRequest(preview.body));
  assert.equal(apply.status, 200, apply.text.slice(0, 800));
  assert.equal(apply.body.schema, V7_RESTORE_SCHEMA);
  assert.equal(apply.body.operation, 'apply');
  assert.equal(apply.body.restored, true);
  assert.equal(apply.body.ok, true, JSON.stringify(apply.body.blockers));
  assert.equal(apply.body.verdict, 'pass');
  assert.equal(apply.body.verification.verdict, 'pass');
  assert.deepEqual(apply.body.blockers, []);
  assert.equal(apply.body.verification.ok, true);
  assert.equal(apply.body.verification.diff.identical, true);
  for (const [name, ok] of Object.entries(apply.body.verification.checks)) {
    assert.equal(ok, true, `verification check ${name} must be true on a pass`);
  }
  for (const required of ['security', 'runtime', 'data', 'audit', 'isolation', 'measured']) {
    assert.equal(apply.body.verification.checks[required], true, `expected verification check ${required}`);
  }
  assert.equal(apply.body.accountEvidence.status, 'verified');
  assert.equal(apply.body.accountEvidence.verified, true);
  assert.equal(apply.body.accountEvidence.accountId, accountId);
  assert.equal(apply.body.accountEvidence.provenance.evidenceSource, 'product-db');
  assert.equal(apply.body.accountEvidence.provenance.productModel, 'present');
  assert.equal(apply.body.accountEvidence.sourceAccount.consentEpoch, 1);
  assert.equal(apply.body.accountEvidence.targetAccount.consentEpoch, 1);
  assert.equal(apply.body.receipts.ok, true);
  assert.equal(apply.body.receipts.count, 2);
  assert.equal(apply.body.receipts.tipEpoch, 2);
  assert.equal(apply.body.runtimeManifest.ok, true);
  assert.equal(apply.body.runtimeManifest.sealed, true);
  assert.equal(apply.body.restoredRuntimeStarted, false);
  assert.equal(apply.body.autoRun, false);
  assert.equal(apply.body.liveDataReplaced, false);
  assert.equal(apply.body.ownerOnly, true);
  assert.equal(apply.body.sourceCheckpoint.performed, true);
  assert.equal(apply.body.sourceCheckpoint.busy, 0);
  assert.equal(apply.body.report.restoreComplete, true);
  assert.equal(apply.body.report.schemaResult.verified, true);
  assert.equal(apply.body.report.target.isolated, true);
  assert.equal(apply.body.report.target.createdNew, true);
  assertNoSecretOrPath(apply.body, [PASSPHRASE, dir, liveDir, backup.archivePath, targetDir], 'apply');
  assert.equal(apply.text.includes(PASSPHRASE), false, 'passphrase never echoed');
  assert.equal(apply.text.includes(dir), false, 'filesystem paths never echoed');
  assert.equal(apply.text.includes(backup.archivePath), false, 'archive path never echoed');

  // ----- measured recovery time / data loss -----
  assert.equal(apply.body.recoveryTime.status, 'measured');
  assert.ok(Number.isFinite(apply.body.recoveryTime.elapsedMs) && apply.body.recoveryTime.elapsedMs >= 0);
  assert.equal(apply.body.dataLoss.status, 'measured');
  assert.equal(apply.body.dataLoss.unintendedRows, 0);
  assert.equal(apply.body.dataLoss.unintendedBytes, 0);
  assert.ok(apply.body.dataLoss.intentionalRows > 0, 'policy exclusions are measured as intentional, not silent');
  assert.equal(apply.body.report.dataComparison.unintendedLoss.rows, 0);
  assert.equal(apply.body.report.dataComparison.unintendedLoss.bytes, 0);

  // ----- target exists and passes independent receipt/manifest/account checks -----
  assert.equal(existsSync(targetDir), true, 'the isolated target must now exist');
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  const runtimeVerified = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.equal(runtimeVerified.ok, true);
  const accountVerified = verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE });
  assert.equal(accountVerified.ok, true);
  assert.equal(accountVerified.accountId, accountId);
  assert.equal(accountVerified.ledgerDigest, apply.body.accountEvidence.ledgerDigest);
  const targetDbPath = join(targetDir, 'runtime.sqlite');
  assert.equal(existsSync(targetDbPath), true, 'restored DB file keeps the source basename');

  const report = JSON.parse(readFileSync(join(targetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));
  assert.equal(report.hardening.applied, true);
  assert.equal(report.hardening.transactional, true);
  assert.equal(report.hardening.credentialScan.scrubbedColumns.includes('shall_offline_outbox.lease_token'), true);
  const transform = (table) => report.hardening.transformations.find((entry) => entry.table === table);
  assert.equal(transform('schedules').changedCount, 1);
  assert.equal(transform('schedule_runs').changedCount, 2);
  assert.equal(transform('schedule_occurrences').changedCount, 2);
  assert.equal(transform('devices').changedCount, 3);
  assert.equal(transform('approvals').changedCount, 2);
  assert.equal(transform('permission_grants').changedCount, 1);
  assert.equal(transform('spending_authorizations').changedCount, 1);
  assert.equal(transform('compute_nodes').changedCount, 2);
  assert.equal(transform('shall_offline_outbox').changedCount, 2);
  // w582 expanded the hardening policy from 9 to 19 tables; W581-F4 adds
  // preview_sessions (20) and the w680 remaining-authority slice adds six more
  // (39 tables in policy). Four of the w582-added tables are seeded active in
  // this fixture and must change; preview_sessions and the six w680 tables
  // have no rows in this fixture (their own focused test covers populated rows).
  assert.equal(transform('compute_leases').changedCount, 1);
  assert.equal(transform('task_leases').changedCount, 1);
  assert.equal(transform('game_build_jobs').changedCount, 1);
  assert.equal(transform('autopilot_runs').changedCount, 1);
  assert.equal(transform('preview_sessions').changedCount, 0);
  assert.equal(report.hardening.transformations.length, 39, 'all 39 hardening-policy tables are reported');
  assert.equal(report.hardening.totals.tablesInPolicy, 39);
  assert.equal(report.hardening.totals.rowsChanged, 20);
  assert.equal(report.hardening.totals.tablesChanged, 13);
  const reportEvidence = JSON.stringify(report);
  for (const marker of [TOKEN_ACTIVE, TOKEN_REVOKED, OUTBOX_LEASE]) {
    assert.equal(reportEvidence.includes(marker), false, 'a credential/lease marker leaked into the recovery report');
  }

  // ----- actual restored target rows (not only the sealed manifest copies) -----
  const target = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const scheduleRows = target.prepare('SELECT id, state, paused_at, pause_reason, paused_by, revision FROM schedules ORDER BY id').all();
    const activeSched = scheduleRows.find((row) => row.id === 'sch_w581_active');
    assert.equal(activeSched.state, 'paused');
    assert.ok(activeSched.paused_at, 'paused_at is set on the restored active schedule');
    assert.equal(activeSched.pause_reason, 'isolated restore: pending owner reconciliation');
    assert.equal(activeSched.paused_by, null);
    assert.equal(activeSched.revision, 2);
    const pausedSched = scheduleRows.find((row) => row.id === 'sch_w581_paused');
    assert.equal(pausedSched.state, 'paused');
    assert.equal(pausedSched.pause_reason, 'owner_pause', 'the pre-existing pause reason is preserved');
    assert.equal(target.prepare("SELECT COUNT(*) c FROM schedules WHERE state = 'active'").get().c, 0);

    const runs = Object.fromEntries(target.prepare('SELECT id, status, finished_at, error FROM schedule_runs').all().map((row) => [row.id, row]));
    assert.equal(runs.run_w581_queued.status, 'cancelled');
    assert.equal(runs.run_w581_running.status, 'cancelled');
    assert.ok(runs.run_w581_queued.finished_at, 'cancelled run gets a finished_at');
    assert.ok(runs.run_w581_running.finished_at, 'cancelled run gets a finished_at');
    assert.ok(runs.run_w581_queued.error, 'cancelled run records a reconciliation reason');
    assert.equal(runs.run_w581_done.status, 'succeeded');
    assert.equal(target.prepare("SELECT COUNT(*) c FROM schedule_runs WHERE status IN ('queued','running')").get().c, 0);

    const occ = Object.fromEntries(target.prepare('SELECT id, status, completed_at FROM schedule_occurrences').all().map((row) => [row.id, row]));
    assert.equal(occ.occ_w581_queued.status, 'cancelled');
    assert.equal(occ.occ_w581_running.status, 'cancelled');
    assert.ok(occ.occ_w581_queued.completed_at);
    assert.equal(occ.occ_w581_pending.status, 'pending', 'pending occurrences stay pending by documented design');
    assert.equal(occ.occ_w581_done.status, 'succeeded');
    assert.equal(target.prepare("SELECT COUNT(*) c FROM schedule_occurrences WHERE status IN ('queued','running')").get().c, 0);

    const devices = target.prepare('SELECT id, state, revoked_at FROM devices').all();
    assert.equal(devices.length, 4);
    for (const device of devices) {
      assert.equal(device.state, 'revoked', `device ${device.id} must be revoked`);
      assert.ok(device.revoked_at, `device ${device.id} must carry revoked_at`);
    }
    assert.equal(target.prepare("SELECT COUNT(*) c FROM devices WHERE state <> 'revoked' OR revoked_at IS NULL").get().c, 0);

    const approvals = Object.fromEntries(target.prepare('SELECT id, status FROM approvals').all().map((row) => [row.id, row.status]));
    assert.equal(approvals.ap_w581_pending, 'invalidated');
    assert.equal(approvals.ap_w581_approved, 'invalidated');
    assert.equal(approvals.ap_w581_rejected, 'rejected');
    assert.equal(approvals.ap_w581_expired, 'expired');
    assert.equal(target.prepare("SELECT COUNT(*) c FROM approvals WHERE status IN ('pending','approved')").get().c, 0);

    assert.equal(target.prepare('SELECT COUNT(*) c FROM permission_grants WHERE revoked_at IS NULL').get().c, 0);
    const priorGrant = target.prepare('SELECT revoked_at, revoked_reason FROM permission_grants WHERE id = ?').get('pg_w581_revoked');
    assert.equal(priorGrant.revoked_reason, 'W581_PRIOR_REVOKE', 'prior revocation reason is preserved');
    const activeGrant = target.prepare('SELECT revoked_at, revoked_reason FROM permission_grants WHERE id = ?').get('pg_w581_active');
    assert.ok(activeGrant.revoked_at);
    assert.equal(activeGrant.revoked_reason, 'isolated restore: pending owner reconciliation');
    assert.equal(target.prepare('SELECT COUNT(*) c FROM spending_authorizations WHERE revoked_at IS NULL').get().c, 0);

    assert.equal(target.prepare('SELECT COUNT(*) c FROM compute_nodes WHERE worker_token_hash IS NOT NULL OR worker_token_issued_at IS NOT NULL').get().c, 0);
    const tokenRows = target.prepare('SELECT id, worker_token_hash, worker_token_issued_at FROM compute_nodes ORDER BY id').all();
    assert.equal(tokenRows.length, 3);
    assert.ok(tokenRows.every((row) => row.worker_token_hash === null && row.worker_token_issued_at === null));

    const outbox = target.prepare('SELECT command_id, state, needs_reconcile, next_attempt_at, lease_token, lease_expires_at FROM shall_offline_outbox ORDER BY command_id').all()
      .map((row) => ({ ...row }));
    assert.deepEqual(outbox, [
      { command_id: 'outbox_w581_inflight', state: 'pending', needs_reconcile: 1, next_attempt_at: null, lease_token: null, lease_expires_at: null },
      { command_id: 'outbox_w581_pending', state: 'pending', needs_reconcile: 1, next_attempt_at: null, lease_token: null, lease_expires_at: null },
    ]);
    assert.equal(target.prepare("SELECT COUNT(*) c FROM shall_offline_outbox WHERE state = 'inflight' OR lease_token IS NOT NULL OR lease_expires_at IS NOT NULL").get().c, 0);

    // Account-security ledger rows are real retained evidence and match the source.
    assert.deepEqual({ ...target.prepare('SELECT consent_state, consent_epoch, revocation_epoch, lifecycle_state FROM shall_account_security_state WHERE account_id = ?').get(accountId) },
      { consent_state: 'granted', consent_epoch: 1, revocation_epoch: 0, lifecycle_state: 'active' });
    assert.equal(target.prepare('SELECT COUNT(*) c FROM shall_account_security_audit WHERE account_id = ?').get(accountId).c, 1);
    const sourceLedger = db.prepare('SELECT consent_state, consent_epoch, revocation_epoch, lifecycle_state FROM shall_account_security_state WHERE account_id = ?').get(accountId);
    assert.deepEqual({ ...sourceLedger }, { consent_state: 'granted', consent_epoch: 1, revocation_epoch: 0, lifecycle_state: 'active' });

    // w582 durable-job hardening: the four previously-observed residual work
    // rows are now physically neutralised and their invariants hold.
    const computeLease = target.prepare('SELECT status FROM compute_leases WHERE id = ?').get('lease_w581_compute');
    assert.equal(computeLease.status, 'released');
    const taskLease = target.prepare('SELECT state, fencing_token FROM task_leases WHERE id = ?').get('lease_w581_task');
    assert.equal(taskLease.state, 'fenced');
    assert.equal(taskLease.fencing_token, 1, 'the task fencing token is preserved (monotonic counter)');
    const gameJob = target.prepare('SELECT status, error, completed_at FROM game_build_jobs WHERE id = ?').get('job_w581_game');
    assert.equal(gameJob.status, 'cancelled');
    assert.ok(gameJob.error, 'a cancelled build job carries a reconciliation reason');
    assert.ok(gameJob.completed_at, 'a cancelled build job carries completed_at');
    const autopilot = target.prepare('SELECT status, stopped_reason FROM autopilot_runs WHERE id = ?').get('auto_w581');
    assert.equal(autopilot.status, 'stopped');
    assert.ok(autopilot.stopped_reason, 'a stopped autopilot run carries a reason');
    assert.equal(target.prepare("SELECT COUNT(*) c FROM compute_leases WHERE status = 'active'").get().c, 0);
    assert.equal(target.prepare("SELECT COUNT(*) c FROM task_leases WHERE state = 'held'").get().c, 0);
    assert.equal(target.prepare("SELECT COUNT(*) c FROM game_build_jobs WHERE status IN ('queued','running')").get().c, 0);
    assert.equal(target.prepare("SELECT COUNT(*) c FROM autopilot_runs WHERE status IN ('open','drafted','correcting','verifying')").get().c, 0);
  } finally {
    target.close();
  }
  assert.equal(readFileSync(targetDbPath).includes(Buffer.from(TOKEN_ACTIVE)), false, 'active worker token marker must not survive in target DB bytes');
  assert.equal(readFileSync(targetDbPath).includes(Buffer.from(TOKEN_REVOKED)), false, 'revoked worker token marker must not survive in target DB bytes');
  assert.equal(readFileSync(targetDbPath).includes(Buffer.from(OUTBOX_LEASE)), false, 'outbox lease marker must not survive in target DB bytes');

  // ----- sealed hardening runtime manifest carries durable jobs + outbox zeros -----
  const manifest = report.runtimeManifest;
  assert.equal(manifest.runtime.outbox.present, true);
  assert.equal(manifest.runtime.outbox.sealed, true);
  assert.deepEqual(runtimeVerified.outboxCounts, manifest.runtime.outbox.counts);
  assert.equal(manifest.runtime.outbox.counts.inflight, 0);
  assert.equal(manifest.runtime.outbox.counts.leased, 0);
  assert.equal(manifest.runtime.outbox.counts.dispatchable, 0);
  assert.equal(manifest.runtime.outbox.counts.entries, 2);
  assert.equal(manifest.runtime.outbox.counts.pending, 2);
  assert.equal(manifest.runtime.durableJobs.counts.schedule_runs, 3);
  assert.equal(manifest.runtime.durableJobs.counts.schedule_occurrences, 4);
  assert.deepEqual(Object.keys(manifest.runtime.durableJobs.counts).sort(), [
    'agent_assignments', 'autopilot_runs', 'compute_leases', 'game_build_jobs', 'goals', 'handoff_packages',
    'prompt_runs', 'schedule_occurrences', 'schedule_runs', 'task_leases', 'watchdog_recovery_checkpoints', 'worktrees',
  ], 'the v582 manifest seals all 12 durable-job collections');
  assert.equal(manifest.runtime.durableJobs.counts.compute_leases, 1);
  assert.equal(manifest.runtime.durableJobs.counts.task_leases, 1);
  assert.equal(manifest.runtime.durableJobs.counts.game_build_jobs, 1);
  assert.equal(manifest.runtime.durableJobs.counts.autopilot_runs, 1);
  assert.equal(manifest.runtime.blockingControls.sealed, true);
  assert.equal(manifest.runtime.blockingControls.preserved, true);
  for (const record of manifest.runtime.durableJobs.collections.schedule_runs) {
    assert.equal(record.state, 'pending_reconciliation');
    assert.equal(record.active, false);
    assert.equal(record.inFlight, false);
    assert.equal(record.replayable, false);
  }

  // ----- the restored outbox cannot dispatch: no candidate, zero executor calls -----
  const dispatchDb = new DatabaseSync(targetDbPath);
  let executorCalls = 0;
  try {
    const restoredOutbox = new OfflineOutboxService(dispatchDb);
    const result = await restoredOutbox.dispatchNext({
      now: '2026-12-23T12:00:00.000Z',
      executor: { execute: async () => { executorCalls += 1; return { status: 'acked' }; } },
    });
    assert.equal(result.dispatched, false);
    assert.equal(executorCalls, 0);
    assert.equal(dispatchDb.prepare('SELECT COUNT(*) c FROM shall_offline_outbox WHERE state = ?').get('inflight').c, 0);
    assert.equal(dispatchDb.prepare('SELECT COUNT(*) c FROM shall_offline_outbox WHERE lease_token IS NOT NULL').get().c, 0);
  } finally {
    dispatchDb.close();
  }

  // ----- live source DB rows are unchanged; only the in-memory outcome changes -----
  const liveAfter = logicalDbFingerprint(dbPath);
  assert.equal(liveAfter.sha256, liveBefore.sha256, 'live source rows must be byte-identical after the isolated restore');
  assert.equal(liveAfter.rows, liveBefore.rows);
  assert.equal(sha256Hex(readFileSync(join(liveDir, 'brand.json'))), brandBefore, 'live profile file unchanged');
  assert.equal(db.prepare("SELECT state FROM schedules WHERE id = 'sch_w581_active'").get().state, 'active', 'live active schedule stays active');
  assert.equal(db.prepare('SELECT worker_token_hash FROM compute_nodes WHERE id = ?').get('cn_w581_token').worker_token_hash, TOKEN_ACTIVE, 'live worker token stays');
  assert.equal(db.prepare('SELECT state FROM shall_offline_outbox WHERE command_id = ?').get('outbox_w581_inflight').state, 'inflight', 'live outbox row stays inflight');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_account_security_state').get().c, liveBefore.perTable.shall_account_security_state.rows);

  // ----- runtime was not started: timers still absent, no extra schedule run -----
  assert.equal(ctx.runtime.scheduleTickTimer, null, 'restore must not start the schedule timer');
  assert.equal(ctx.runtime.v7WatchdogTimer, null, 'restore must not start the watchdog timer');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM schedule_runs').get().c, liveBefore.perTable.schedule_runs.rows, 'the live source gained no schedule run');

  // ----- single-use preview digest: replay is refused -----
  const replay = await ownerApi.post(V7_RESTORE_APPLY_PATH, applyRequest(preview.body));
  assert.equal(replay.status, 409);
  assert.equal(replay.body.code, 'restore/preview-required');

  // ----- same target now exists: a fresh preview refuses it; no overwrite -----
  const previewAgain = await ownerApi.post(V7_RESTORE_PREVIEW_PATH, previewRequest);
  assert.equal(previewAgain.status, 409);
  assert.equal(previewAgain.body.code, 'ERR_RESTORE_TARGET_EXISTS');
  assert.equal(previewAgain.text.includes(PASSPHRASE), false);
  assert.equal(previewAgain.text.includes(dir), false);

  // ----- readiness now reports the sanitized last outcome (still no paths) -----
  const readinessAfter = await ownerApi.get(V7_RESTORE_READINESS_PATH);
  assert.equal(readinessAfter.status, 200);
  assert.equal(readinessAfter.body.lastOutcome.verdict, 'pass');
  assert.equal(readinessAfter.body.lastOutcome.ok, true);
  assert.equal(readinessAfter.body.lastOutcome.restoredRuntimeStarted, false);
  assert.equal(readinessAfter.body.lastOutcome.blockers.length, 0);
  assert.equal(readinessAfter.text.includes(dir), false);

  t.diagnostic(`W581 e2e measured: ${JSON.stringify({
    recoveryTimeMs: apply.body.recoveryTime.elapsedMs,
    dataLoss: {
      status: apply.body.dataLoss.status,
      rows: apply.body.dataLoss.rows,
      bytes: apply.body.dataLoss.bytes,
      intentionalRows: apply.body.dataLoss.intentionalRows,
      intentionalBytes: apply.body.dataLoss.intentionalBytes,
      unintendedRows: apply.body.dataLoss.unintendedRows,
      unintendedBytes: apply.body.dataLoss.unintendedBytes,
    },
    hardeningTotals: report.hardening.totals,
    durableJobCounts: manifest.runtime.durableJobs.counts,
    blockingControlCounts: manifest.runtime.blockingControls.counts,
    verificationChecks: apply.body.verification.checks,
    receipts: { ok: apply.body.receipts.ok, count: apply.body.receipts.count, tipEpoch: apply.body.receipts.tipEpoch },
    accountEvidence: {
      status: apply.body.accountEvidence.status,
      accountId: apply.body.accountEvidence.accountId,
      provenance: apply.body.accountEvidence.provenance,
      consentEpoch: apply.body.accountEvidence.sourceAccount.consentEpoch,
    },
    sourceRowsFingerprint: { tables: liveBefore.tables, rows: liveBefore.rows },
    targetSourceIdenticalAfterApply: liveAfter.sha256 === liveBefore.sha256,
  })}`);
});

// ---------------------------------------------------------------------------
// TEST 2 — account-ledger gates fail closed, leave no target, touch nothing
// ---------------------------------------------------------------------------

test('W581 independent validation — account ledger gates (wrong account, not_recorded/withdrawn consent, revoked, epoch regressed, corrupt ledger, ledger missing) fail closed with no target and no live change', {
  timeout: 300_000,
}, (t) => {
  const observed = [];

  function expectGate(label, { ledgerState = 'granted', mutateAfterBackup = null, accountId = null }, expectedCode) {
    const fixture = createCoordinatorFixture(t, { ledgerState });
    backupCoordinatorFixture(fixture);
    if (mutateAfterBackup) mutateDb(fixture.dbPath, mutateAfterBackup);
    const liveBefore = logicalDbFingerprint(fixture.dbPath);
    const archiveShaBefore = sha256Hex(readFileSync(fixture.archivePath));
    const co = coordinatorFor(fixture);
    const body = { ...previewBody(fixture), ...(accountId === null ? {} : { accountId }) };
    const preview = co.preview(body);
    assert.equal(preview.ok, true, `${label}: preview before the service-side gate should succeed`);
    assert.equal(existsSync(fixture.targetDir), false, `${label}: preview must not create a target`);
    const outcome = captureThrow(() => co.apply(applyBody(fixture, preview, accountId === null ? {} : { accountId })));
    assertWiringError(outcome, expectedCode, 409, label);
    assertTargetAbsent(fixture, label);
    assert.equal(logicalDbFingerprint(fixture.dbPath).sha256, liveBefore.sha256, `${label}: live source rows unchanged`);
    assert.equal(sha256Hex(readFileSync(fixture.archivePath)), archiveShaBefore, `${label}: archive bytes untouched`);
    assert.equal(co.readiness().lastOutcome, null, `${label}: a refused apply records no lastOutcome`);
    observed.push({ label, code: outcome.code, status: outcome.status, targetAbsent: true });
    return fixture;
  }

  // Consent state exists (not_recorded) but was never granted.
  expectGate('not_recorded', { ledgerState: 'not_recorded' }, E.ACCOUNT_SECURITY_CONSENT_REQUIRED);

  // Consent explicitly granted, then explicitly withdrawn.
  expectGate('withdrawn', { ledgerState: 'withdrawn' }, E.ACCOUNT_SECURITY_CONSENT_REQUIRED);

  // Terminal revoked lifecycle state.
  expectGate('revoked', { ledgerState: 'revoked' }, E.ACCOUNT_SECURITY_REVOKED);

  // Archive is stale: source consent epoch advanced after the backup.
  expectGate('epoch_regressed', {
    ledgerState: 'granted',
    mutateAfterBackup: (db) => {
      withdrawAccountConsent(db, { accountId: ACCOUNT, actor: 'owner:w581-validation', at: '2026-12-23T08:20:00.000Z' });
      grantAccountConsent(db, { accountId: ACCOUNT, actor: 'owner:w581-validation', at: '2026-12-23T08:20:01.000Z' });
    },
  }, E.ACCOUNT_SECURITY_EPOCH_REGRESSED);

  // Explicit wrong account scope (archive/source ledger holds only ACCOUNT).
  expectGate('wrong_account_scope', { ledgerState: 'granted', accountId: 'acc_w581_wrong' }, E.ACCOUNT_SECURITY_SCOPE_MISMATCH);

  // Corrupt ledger: audit rows removed with the append-only trigger dropped.
  expectGate('corrupt_ledger', {
    ledgerState: 'granted',
    mutateAfterBackup: (db) => {
      db.exec('DROP TRIGGER trg_shall_account_security_audit_no_delete');
      db.prepare('DELETE FROM shall_account_security_audit WHERE account_id = ?').run(ACCOUNT);
    },
  }, E.ACCOUNT_SECURITY_LEDGER_INVALID);

  // Ledger state row removed from the live source after the backup.
  expectGate('ledger_missing', {
    ledgerState: 'granted',
    mutateAfterBackup: (db) => {
      db.exec('PRAGMA foreign_keys = OFF;');
      db.exec('DROP TRIGGER trg_shall_account_security_state_no_delete');
      db.prepare('DELETE FROM shall_account_security_state WHERE account_id = ?').run(ACCOUNT);
    },
  }, E.ACCOUNT_SECURITY_SCOPE_MISMATCH);

  t.diagnostic(`W581 account gates: ${JSON.stringify(observed)}`);
});

// ---------------------------------------------------------------------------
// TEST 3 — archive corruption / tamper / truncation / partial / wrong key
//          fail closed; existing targets are never overwritten; clean retry
// ---------------------------------------------------------------------------

function rebuildArchive({ decrypted, verified, dropPaths = [], mutateFiles = null }) {
  let files = decrypted.files.map((file) => ({
    path: file.path, bytes: file.bytes, mode: file.mode, mtimeMs: file.mtimeMs,
  }));
  for (const excluded of verified.meta.profile.excluded) {
    files.push({ path: excluded.path, bytes: Buffer.alloc(0), mode: 0 });
  }
  if (dropPaths.length > 0) files = files.filter((file) => !dropPaths.includes(file.path));
  if (typeof mutateFiles === 'function') {
    files = files.map((file) => mutateFiles(file) ?? file);
  }
  const built = createEncryptedBackup({
    files,
    passphrase: PASSPHRASE,
    now: decrypted.createdAt,
    security: decrypted.security,
    schema: decrypted.schema,
    backupId: decrypted.backupId,
    accountId: decrypted.accountId,
  });
  return built.archive;
}

test('W581 independent validation — wrong passphrase, tampered, truncated, empty, garbage, partial-missing-entry and corrupt archives fail closed (no target): clean retry succeeds; existing target never overwritten; target post-seal tamper is rejected', {
  timeout: 300_000,
}, (t) => {
  const fixture = createCoordinatorFixture(t, { ledgerState: 'granted' });
  const backup = backupCoordinatorFixture(fixture);
  const originalBytes = readFileSync(fixture.archivePath);
  const originalSha = sha256Hex(originalBytes);
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  const decrypted = decryptEncryptedBackup(originalBytes, PASSPHRASE);
  const negDir = join(fixture.root, 'w581-negatives');
  mkdirSync(negDir, { mode: 0o700 });

  const rebuilt = (options) => rebuildArchive({ decrypted, verified, ...options });
  const mutated = [
    {
      name: 'tamperedLastByte',
      bytes: (() => { const b = Buffer.from(originalBytes); b[b.length - 1] ^= 0x01; return b; })(),
      expectedCodes: ['ERR_BACKUP_AUTH_FAILED'],
    },
    {
      name: 'truncatedHalf',
      bytes: originalBytes.subarray(0, Math.floor(originalBytes.length / 2)),
      expectedPrefix: 'ERR_BACKUP_',
    },
    {
      name: 'emptyFile',
      bytes: Buffer.alloc(0),
      expectedCodes: ['ERR_BACKUP_MALFORMED'],
    },
    {
      name: 'garbageBytes',
      bytes: Buffer.from('this is not a shallenc archive\n'.repeat(4), 'utf8'),
      expectedCodes: ['ERR_BACKUP_MALFORMED'],
    },
    {
      name: 'partialMissingDatabaseEntry',
      bytes: rebuilt({ dropPaths: ['restore-meta/database.sqlite'] }),
      expectedCodes: [E.ARCHIVE_NOT_FULL_DATABASE],
    },
    {
      name: 'partialMissingMetaEntry',
      bytes: rebuilt({ dropPaths: ['restore-meta/manifest.json'] }),
      expectedCodes: [E.ARCHIVE_NOT_FULL_DATABASE],
    },
    {
      name: 'corruptDatabasePayload',
      bytes: rebuilt({
        mutateFiles: (file) => (file.path === 'restore-meta/database.sqlite'
          ? { ...file, bytes: file.bytes.subarray(0, Math.max(1, file.bytes.length - 199)) }
          : null),
      }),
      expectedPrefix: 'ERR_RESTORE_',
    },
    {
      name: 'corruptMetaJson',
      bytes: rebuilt({
        mutateFiles: (file) => (file.path === 'restore-meta/manifest.json'
          ? { ...file, bytes: Buffer.from('{"format":', 'utf8') }
          : null),
      }),
      expectedCodes: [E.ARCHIVE_META_MISMATCH],
    },
  ];

  const cases = [
    { name: 'wrongPassphrase', archivePath: fixture.archivePath, passphrase: WRONG_PASSPHRASE, expectedCodes: ['ERR_BACKUP_AUTH_FAILED'] },
  ];
  for (const item of mutated) {
    const archivePath = join(negDir, `${item.name}.shallenc`);
    writeFileSync(archivePath, item.bytes, { mode: 0o600 });
    cases.push({ name: item.name, archivePath, passphrase: PASSPHRASE, expectedCodes: item.expectedCodes, expectedPrefix: item.expectedPrefix });
  }

  const co = coordinatorFor(fixture);
  const observed = [];
  let failedTarget = null;
  for (const item of cases) {
    const targetDir = join(fixture.root, `w581-negative-target-${item.name}`);
    if (failedTarget === null) failedTarget = targetDir;
    const outcome = captureThrow(() => co.preview({
      archivePath: item.archivePath, passphrase: item.passphrase, targetDir,
    }));
    assert.equal(outcome.threw, true, `${item.name}: preview must refuse`);
    if (item.expectedCodes) {
      assert.ok(item.expectedCodes.includes(outcome.code),
        `${item.name}: expected ${item.expectedCodes.join('/')}, got ${outcome.code}`);
    } else {
      assert.match(String(outcome.code), new RegExp(`^${item.expectedPrefix}`),
        `${item.name}: unexpected code ${outcome.code}`);
    }
    assert.equal(outcome.status, 400, `${item.name}: archive refusal maps to HTTP 400`);
    assert.equal(existsSync(targetDir), false, `${item.name}: no target after refusal`);
    assert.equal(logicalDbFingerprint(fixture.dbPath).sha256, liveBefore.sha256, `${item.name}: live source rows unchanged`);
    assert.equal(sha256Hex(readFileSync(fixture.archivePath)), originalSha, `${item.name}: original archive bytes untouched`);
    observed.push({ name: item.name, code: outcome.code, status: outcome.status, targetAbsent: true });
  }
  t.diagnostic(`W581 archive negatives: ${JSON.stringify(observed)}`);

  // ---- existing target should never be overwritten ----
  const existing = join(fixture.root, 'w581-existing-target');
  mkdirSync(existing, { mode: 0o700 });
  writeFileSync(join(existing, 'sentinel.txt'), 'W581_EXISTING_TARGET_SENTINEL', { mode: 0o600 });
  const existingBefore = sha256Hex(readFileSync(join(existing, 'sentinel.txt')));
  const existingPreview = captureThrow(() => co.preview({
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: existing,
  }));
  assertWiringError(existingPreview, E.TARGET_EXISTS, 409, 'existing target preview');
  assert.equal(sha256Hex(readFileSync(join(existing, 'sentinel.txt'))), existingBefore, 'existing target content untouched');

  // ---- target appearing after preview must fail apply (no overwrite) ----
  const raceTarget = join(fixture.root, 'w581-race-target');
  const racePreview = co.preview({ archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: raceTarget });
  mkdirSync(raceTarget, { mode: 0o700 });
  writeFileSync(join(raceTarget, 'sentinel.txt'), 'W581_RACE_TARGET_SENTINEL', { mode: 0o600 });
  const raceApply = captureThrow(() => co.apply({
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: raceTarget,
    confirm: true, previewDigest: racePreview.previewDigest,
  }));
  assertWiringError(raceApply, E.TARGET_EXISTS, 409, 'target appeared after preview');
  assert.equal(readFileSync(join(raceTarget, 'sentinel.txt'), 'utf8'), 'W581_RACE_TARGET_SENTINEL');

  // ---- target inside live data / missing parent fail closed ----
  const inside = captureThrow(() => co.preview({
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: join(fixture.live, 'w581-inside-target'),
  }));
  assertWiringError(inside, E.TARGET_NOT_ISOLATED, 400, 'target inside live data');
  assert.equal(existsSync(join(fixture.live, 'w581-inside-target')), false);
  const noParent = captureThrow(() => co.preview({
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: join(fixture.root, 'w581-no-parent', 'target'),
  }));
  assertWiringError(noParent, E.TARGET_PARENT_INVALID, 400, 'missing target parent');
  assert.equal(existsSync(join(fixture.root, 'w581-no-parent', 'target')), false);

  // ---- clean retry at the same path a failing preview was aimed at ----
  const retryPreview = co.preview({ archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: failedTarget });
  assert.equal(retryPreview.ok, true);
  const retryApply = co.apply({
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: failedTarget,
    confirm: true, previewDigest: retryPreview.previewDigest,
  });
  assert.equal(retryApply.ok, true);
  assert.equal(retryApply.restored, true);
  assert.equal(retryApply.verdict, 'pass');
  assert.deepEqual(retryApply.blockers, []);
  assert.equal(retryApply.accountEvidence.status, 'verified');
  assert.equal(existsSync(failedTarget), true, 'clean retry created the previously unavailable target');
  assert.equal(verifyRestoreAuditChain({ targetDir: failedTarget }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: failedTarget, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir: failedTarget, passphrase: PASSPHRASE }).ok, true);
  assert.equal(logicalDbFingerprint(fixture.dbPath).sha256, liveBefore.sha256, 'clean retry did not touch the live source');

  // ---- post-seal target-row tamper: the sealed runtime manifest must reject it ----
  const targetDbPath = join(failedTarget, 'shall-control-center.db');
  mutateDb(targetDbPath, (db) => {
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run('W581 TAMPERED PROJECT NAME', 'p_w581');
  });
  const tamperedManifest = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: failedTarget }));
  assert.equal(tamperedManifest.threw, true, 'a post-seal target row change must be rejected');
  assert.equal(tamperedManifest.code, E.RUNTIME_MANIFEST_TAMPERED);

  // ---- post-seal receipt-chain tamper is rejected as well ----
  const receiptsPath = join(failedTarget, 'restore-audit', 'receipts.jsonl');
  const receiptLines = readFileSync(receiptsPath, 'utf8').trim().split('\n');
  const firstReceipt = JSON.parse(receiptLines[0]);
  firstReceipt.kind = 'W581-TAMPERED-KIND';
  receiptLines[0] = JSON.stringify(firstReceipt);
  writeFileSync(receiptsPath, `${receiptLines.join('\n')}\n`);
  const tamperedChain = captureThrow(() => verifyRestoreAuditChain({ targetDir: failedTarget }));
  assert.equal(tamperedChain.threw, true, 'a mutated receipt must be rejected');
  assert.equal(tamperedChain.code, E.AUDIT_TAMPERED);
});

// ---------------------------------------------------------------------------
// TEST 4 — legacy no-ledger archive: restore succeeds but verdict stays blocked
//          with exactly the two honest account_manifest_missing blockers
// ---------------------------------------------------------------------------

test('W581 independent validation — legacy no-ledger archive is restored, verdict blocked with exactly two account_manifest_missing blockers, no account evidence fabricated, hardening still applied', {
  timeout: 300_000,
}, (t) => {
  const fixture = createCoordinatorFixture(t, { ledgerState: 'none' });
  backupCoordinatorFixture(fixture);
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  const co = coordinatorFor(fixture);
  const preview = co.preview(previewBody(fixture));
  assert.equal(preview.ok, true);
  const applied = co.apply(applyBody(fixture, preview));

  assert.equal(applied.restored, true);
  assert.equal(applied.ok, false, 'a blocked verdict must never be reported as ok/pass');
  assert.equal(applied.verdict, 'blocked');
  assert.equal(applied.verification.verdict, 'blocked');
  assert.equal(applied.verification.ok, false);
  assert.equal(applied.blockers.length, 2, `expected exactly two blockers, got ${JSON.stringify(applied.blockers)}`);
  assert.deepEqual(
    applied.blockers.map((item) => item.code.replace(/^restoreDrill\//, '')).sort(),
    ['account_manifest_missing', 'account_manifest_missing'],
  );
  assert.equal(applied.accountEvidence.status, 'missing');
  assert.equal(applied.accountEvidence.verified, false);
  assert.equal(applied.verification.checks.security, false);
  for (const name of ['isolation', 'data', 'runtime', 'audit', 'measured']) {
    assert.equal(applied.verification.checks[name], true, `non-account check ${name} should still pass`);
  }
  assert.equal(applied.verification.diff.identical, false, 'a blocked verdict is never reported as an identical (passing) diff');
  assert.equal(applied.report.restoreComplete, true);
  assert.equal(applied.report.schemaResult.verified, true);
  assert.equal(applied.recoveryTime.status, 'measured');
  assert.ok(Number.isFinite(applied.recoveryTime.elapsedMs) && applied.recoveryTime.elapsedMs >= 0);
  assert.equal(applied.dataLoss.status, 'measured');
  assert.equal(applied.dataLoss.unintendedRows, 0);
  assert.equal(applied.dataLoss.unintendedBytes, 0);
  assert.equal(applied.receipts.ok, true);
  assert.equal(applied.receipts.count, 2);
  assert.equal(applied.receipts.tipEpoch, 2);
  assert.equal(applied.runtimeManifest.ok, true);
  assert.equal(applied.restoredRuntimeStarted, false);
  assert.equal(existsSync(fixture.targetDir), true);
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(logicalDbFingerprint(fixture.dbPath).sha256, liveBefore.sha256, 'live source rows unchanged');
  assert.equal(co.readiness().lastOutcome.verdict, 'blocked');
  assert.equal(co.readiness().lastOutcome.ok, false);
  assert.equal(co.readiness().lastOutcome.blockers.length, 2);

  const report = JSON.parse(readFileSync(join(fixture.targetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));
  assert.equal(report.accountEvidence, null, 'no account evidence is fabricated for a no-ledger archive');
  assert.equal(report.hardening.applied, true, 'hardening still runs without account evidence');
  const targetDb = new DatabaseSync(join(fixture.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT COUNT(*) c FROM shall_account_security_state').get().c, 0, 'no ledger row is invented');
    assert.equal(targetDb.prepare('SELECT COUNT(*) c FROM shall_account_security_audit').get().c, 0);
  } finally { targetDb.close(); }
});

// ---------------------------------------------------------------------------
// TEST 5 — interrupted migration writes partial schema then throws: target is
//          removed (fail closed); clean retry at the same path succeeds
// ---------------------------------------------------------------------------

test('W581 independent validation — interrupted migration (partial schema write + throw) fails closed with target removed; clean retry at the same path succeeds without the probe table', {
  timeout: 300_000,
}, (t) => {
  const fixture = createCoordinatorFixture(t, { ledgerState: 'granted' });
  backupCoordinatorFixture(fixture);
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  const archiveShaBefore = sha256Hex(readFileSync(fixture.archivePath));
  const targetDir = fixture.targetDir;

  const interrupted = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: fixture.archivePath,
    passphrase: PASSPHRASE,
    targetDir,
    liveDataDir: fixture.live,
    confirm: true,
    accountId: ACCOUNT,
    now: new Date(RESTORE_ISO),
    migrations(db) {
      db.exec('CREATE TABLE w581_interrupted_probe (id TEXT PRIMARY KEY)');
      db.prepare('INSERT INTO w581_interrupted_probe(id) VALUES (?)').run('partial-write');
      db.prepare('INSERT INTO schema_migrations(version) VALUES (?)').run('9999_w581_interrupted');
      throw new Error('w581 synthetic migration interrupted after partial write');
    },
  }));
  assert.equal(interrupted.threw, true);
  assert.equal(interrupted.code, E.MIGRATION_FAILED);
  assert.equal(existsSync(targetDir), false, 'the partially migrated target directory is removed');
  assert.equal(logicalDbFingerprint(fixture.dbPath).sha256, liveBefore.sha256, 'live source rows unchanged after the failed migration');
  assert.equal(sha256Hex(readFileSync(fixture.archivePath)), archiveShaBefore, 'archive untouched after the failed migration');

  // Clean retry through the real owner coordinator at the same (now absent) path.
  const co = coordinatorFor(fixture);
  const preview = co.preview(previewBody(fixture));
  assert.equal(preview.ok, true);
  assert.equal(existsSync(targetDir), false, 'preview does not create the target');
  const retried = co.apply(applyBody(fixture, preview));
  assert.equal(retried.ok, true, JSON.stringify(retried.blockers));
  assert.equal(retried.verdict, 'pass');
  assert.deepEqual(retried.blockers, []);
  assert.equal(retried.accountEvidence.status, 'verified');
  assert.equal(existsSync(targetDir), true, 'clean retry created the same target path');
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  const targetDb = new DatabaseSync(join(targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type = 'table' AND name = 'w581_interrupted_probe'").get().c, 0,
      'the clean retry target contains no probe table from the failed attempt');
  } finally { targetDb.close(); }
  assert.equal(logicalDbFingerprint(fixture.dbPath).sha256, liveBefore.sha256, 'clean retry leaves live source unchanged');
});

// ---------------------------------------------------------------------------
// TEST 6 — W581-F3 fixed: content-aware credential value scan. The column-name
//          scan is no longer the only gate. A credential-shaped value inside
//          workforce_settings.value_json is detected by JSON path, preview
//          reports the refusal without echoing the value, and no target DB is
//          published. After removing the probe the remaining preview_sessions
//          row is hardened by the (now 39-table) policy: the restored open
//          session is revoked and no longer operable.
// ---------------------------------------------------------------------------

test('W581-F3 fixed — a credential-shaped JSON value is refused fail-closed by preview/restore with a redacted table/column/path report and never published; 39-table hardening revokes the restored preview session', {
  timeout: 300_000,
}, (t) => {
  const fixture = createCoordinatorFixture(t, { ledgerState: 'granted' });
  const SECRET_SHAPED_VALUE = 'W581_JSON_COLUMN_SECRET_SHAPED_MARKER_0000000000000000000000000000000000';
  mutateDb(fixture.dbPath, (db) => {
    // A real active preview session (not in EXCLUDED_TABLE_ROWS; it IS in the
    // hardening policy) and a token-shaped string inside a JSON column.
    db.prepare(`INSERT INTO preview_sessions(id,project_id,title,preview_kind,environment,last_activity_at,status)
      VALUES (?,?,?,?,?,?,?)`).run('preview_w581_active', 'p_w581', 'W581 active preview', 'browser', 'synthetic', AT, 'active');
    db.prepare('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)')
      .run('w581.json_secret_probe', JSON.stringify({ api_key: SECRET_SHAPED_VALUE }), AT);
  });
  backupCoordinatorFixture(fixture);
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  const co = coordinatorFor(fixture);

  // Preview must not present the archive as safe: it returns a structured 409
  // naming the table/column/JSON path/kind, with no previewDigest, and never
  // echoes the matched value.
  const refusedPreview = captureThrow(() => co.preview(previewBody(fixture)));
  assertWiringError(refusedPreview, 'restore/credential-shaped-value', 409, 'W581-F3 credential-shaped JSON preview');
  assert.match(refusedPreview.message, /workforce_settings\.value_json/);
  assert.match(refusedPreview.message, /\$\.api_key/);
  assert.equal(refusedPreview.message.includes(SECRET_SHAPED_VALUE), false, 'preview refusal does not echo the secret value');
  assert.equal(JSON.stringify(refusedPreview.extra ?? {}).includes(SECRET_SHAPED_VALUE), false,
    'structured preview refusal does not echo the secret value');
  assert.equal(refusedPreview.extra.credentialScan.findings.length, 1);
  assert.equal(refusedPreview.extra.credentialScan.findings[0].table, 'workforce_settings');
  assert.equal(refusedPreview.extra.credentialScan.findings[0].column, 'value_json');
  assert.equal(refusedPreview.extra.credentialScan.findings[0].path, '$.api_key');
  assert.equal(refusedPreview.extra.credentialScan.findings[0].kind, 'json-secret-key-value');
  assert.equal(existsSync(fixture.targetDir), false, 'refused preview creates no target');

  // The service also fails closed when called directly: no target directory or
  // database is published and the live source is untouched.
  const direct = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: fixture.targetDir,
    liveDataDir: fixture.live, confirm: true, now: new Date(RESTORE_ISO),
  }));
  assert.equal(direct.threw, true);
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.equal(direct.message.includes(SECRET_SHAPED_VALUE), false, 'service refusal does not echo the secret value');
  assert.equal(JSON.stringify(direct.details ?? {}).includes(SECRET_SHAPED_VALUE), false,
    'structured service refusal does not echo the secret value');
  assert.equal(direct.details.credentialScan.ok, false);
  assert.equal(direct.details.credentialScan.findingCount, 1);
  assert.equal(direct.details.credentialScan.findings[0].column, 'value_json');
  assert.equal(existsSync(fixture.targetDir), false, 'fail-closed restore publishes no target DB containing the secret');
  assert.equal(logicalDbFingerprint(fixture.dbPath).sha256, liveBefore.sha256, 'live source rows unchanged after refusal');

  // Remove only the credential-shaped probe. The clean archive must restore,
  // the preview_sessions row is now covered by the hardening policy, and the
  // 39-table policy reports it alongside the w582 tables.
  mutateDb(fixture.dbPath, (db) => db.prepare('DELETE FROM workforce_settings WHERE key = ?').run('w581.json_secret_probe'));
  const liveAfterProbeRemoved = logicalDbFingerprint(fixture.dbPath);
  const firstArchivePath = fixture.archivePath;
  backupCoordinatorFixture(fixture);
  assert.notEqual(fixture.archivePath, firstArchivePath, 'a fresh archive was created after removing the probe');
  const preview = co.preview(previewBody(fixture));
  assert.equal(preview.ok, true);
  assert.equal(existsSync(fixture.targetDir), false, 'preview does not create the target');
  const applied = co.apply(applyBody(fixture, preview));
  assert.equal(applied.verdict, 'pass', JSON.stringify(applied.blockers));
  assert.equal(applied.restored, true);
  assert.equal(logicalDbFingerprint(fixture.dbPath).sha256, liveAfterProbeRemoved.sha256);

  const reportRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'recovery-report.json'), 'utf8');
  const report = JSON.parse(reportRaw);
  assert.equal(report.hardening.applied, true);
  assert.equal(report.hardening.totals.tablesInPolicy, 39);
  assert.deepEqual(report.hardening.transformations.map((entry) => entry.table).sort(), [
    'agent_assignments', 'agent_definitions', 'agent_handoffs', 'agent_integrations', 'approvals',
    'autopilot_runs', 'compute_leases', 'compute_nodes', 'device_policies', 'devices',
    'feature_overrides', 'game_budgets', 'game_build_jobs', 'game_monetization_policies',
    'game_sandbox_entitlements', 'game_sandbox_wallets', 'goals', 'handoff_packages',
    'model_champions', 'model_installations', 'objectives', 'permission_grants',
    'permission_proposals', 'plugins', 'preview_sessions', 'proactive_scan_settings',
    'project_agent_availability', 'project_devices', 'prompt_runs', 'providers',
    'schedule_occurrences', 'schedule_runs', 'schedules', 'shall_offline_outbox',
    'spending_authorizations', 'task_leases', 'tenant_plans', 'watchdog_recovery_checkpoints',
    'worktrees',
  ], 'exactly the thirty-nine hardening-policy tables are reported');
  const previewTransform = report.hardening.transformations.find((entry) => entry.table === 'preview_sessions');
  assert.equal(previewTransform.changedCount, 1);
  assert.deepEqual(previewTransform.changedRows, ['preview_w581_active']);
  assert.equal(report.hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.hardening.credentialScan.valueScan.findingCount, 0);
  assert.ok(report.hardening.credentialScan.valueScan.scanned.textValues > 0, 'the content scan really scanned text values');
  assert.match(report.hardening.credentialScan.heuristic, /content-aware value scan/);
  assert.equal(report.hardening.credentialScan.heuristic.includes('not credential-scanned'), false,
    'the heuristic no longer claims values are not scanned');
  assert.equal(report.hardening.totals.credentialValuesFound, 0);
  assert.equal(report.hardening.totals.credentialValuesScanned, report.hardening.credentialScan.valueScan.scanned.textValues);
  assert.equal(report.hardening.credentialScan.scrubbedColumns.includes('workforce_settings.value_json'), false);
  assert.equal(report.runtimeManifest.restoredState.credentialScan.ok, true,
    'the sealed runtime manifest records the completed zero-finding content scan');

  const receiptRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8');
  const receiptLines = receiptRaw.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(receiptLines[1].hardening.credentialScan.valueScan.ok, true);
  assert.match(receiptLines[1].hardening.credentialScan.heuristic, /content-aware value scan/);
  assert.equal(reportRaw.includes(SECRET_SHAPED_VALUE), false, 'the secret value is not in the recovery report');
  assert.equal(receiptRaw.includes(SECRET_SHAPED_VALUE), false, 'the secret value is not in any receipt');
  assert.equal(JSON.stringify(report.runtimeManifest).includes(SECRET_SHAPED_VALUE), false,
    'the secret value is not in the sealed manifest');
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);

  const targetDb = new DatabaseSync(join(fixture.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    const previewRow = targetDb.prepare('SELECT status, control_owner, current_operation, ended_at, ended_reason, updated_at FROM preview_sessions WHERE id = ?')
      .get('preview_w581_active');
    assert.equal(previewRow.status, 'revoked', 'restored open preview session is revoked by the hardening policy');
    assert.equal(previewRow.control_owner, 'owner');
    assert.equal(previewRow.current_operation, null);
    assert.equal(previewRow.ended_at, report.hardening.at);
    assert.equal(previewRow.updated_at, report.hardening.at);
    assert.equal(previewRow.ended_reason, 'isolated restore: pending owner reconciliation');
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get('w581.json_secret_probe').c, 0);
  } finally { targetDb.close(); }
});
