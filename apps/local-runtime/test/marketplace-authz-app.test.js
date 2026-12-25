// P0-MARKETPLACE-AUTHZ — app-level integration: central auth gate + marketplace
// routes + DB-derived principal. Synthetic temp SQLite only; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_TEST_ONLY_IDP', 'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
  'SHALL_MARKETPLACE',
];

function authEnv() {
  return {
    SHALL_GOOGLE_CLIENT_ID: '1234567890-w772test.apps.googleusercontent.com',
    SHALL_GOOGLE_CLIENT_SECRET: 'w772-test-only-client-secret',
    SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43172/api/v1/auth/google/callback',
  };
}

async function withEnv(overrides, fn) {
  const saved = {};
  for (const key of AUTH_ENV_KEYS) saved[key] = process.env[key];
  try {
    for (const key of AUTH_ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) process.env[key] = value;
    }
    return await fn();
  } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function makeRuntime() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w772-marketplace-authz-'));
  const runtime = createApp({
    dbPath: join(dir, 'marketplace-authz.db'), dataDir: dir, autoStartScheduler: false,
  });
  return { runtime, dir, db: runtime.db };
}

function closeRuntime(ctx) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx.runtime?.scheduleExecutor?.stop?.(); } catch { /* ignore */ }
  try { ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  rmSync(ctx.dir, { recursive: true, force: true });
}

function addMember(ctx, id, orgRole) {
  ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`).run(id, ctx.runtime.bootstrap.tenantId, `${id}@example.invalid`, id, orgRole, 'active');
  ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(ctx.runtime.bootstrap.orgId, id, orgRole);
}

function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}

async function api(runtime, path, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await runtime.app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json, text };
}

test('marketplace remains unregistered by default (SHALL_MARKETPLACE off) and signed-out/other-account requests cannot reach it', async () => {
  await withEnv({}, async () => {
    const ctx = makeRuntime();
    try {
      const res = await api(ctx.runtime, '/api/v1/marketplace/assets');
      assert.equal(res.status, 404, 'default flag-off creates no marketplace routes');
    } finally { closeRuntime(ctx); }
  });
});

test('auth-enabled app: signed-out 401; a non-owner workspace member reaches the route and sees only its visibility; reviewer validation and owner publish work', async () => {
  await withEnv({ ...authEnv(), SHALL_MARKETPLACE: '1' }, async () => {
    const ctx = makeRuntime();
    try {
      const { runtime } = ctx;
      addMember(ctx, 'u_app_member', 'engineer');
      addMember(ctx, 'u_app_reviewer', 'reviewer');
      const ownerCookie = sessionCookie(runtime, runtime.bootstrap.owner.id);
      const memberCookie = sessionCookie(runtime, 'u_app_member');
      const reviewerCookie = sessionCookie(runtime, 'u_app_reviewer');

      // Signed-out and bogus-session callers are stopped by the central gate before any handler.
      for (const options of [{}, { cookie: 'shall_web_session=not-a-real-session' }]) {
        const denied = await api(runtime, '/api/v1/marketplace/assets', options);
        assert.equal(denied.status, 401, JSON.stringify(denied.body));
        assert.ok(!denied.text.includes('HIDDEN') && !denied.text.includes('SECRET'));
      }

      // A non-instance-owner signed-in member is no longer denied by the gate's
      // "route-not-wired" fallthrough: the route authorizes per-resource.
      const memberList = await api(runtime, '/api/v1/marketplace/assets', { cookie: memberCookie });
      assert.equal(memberList.status, 200, JSON.stringify(memberList.body));
      assert.equal(memberList.body.total, 0);

      // Owner registers a workspace-visible candidate; spoofed owner/status are ignored.
      const created = await api(runtime, '/api/v1/marketplace/assets', {
        method: 'POST', cookie: ownerCookie,
        body: {
          name: 'W772 workspace asset', category: 'ui_component', description: 'W772_OWNER_SENTINEL',
          visibilityScope: 'workspace', scopeId: runtime.bootstrap.workspaceId,
          owner: 'u_app_member', status: 'validated', validationStatus: 'validated',
        },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const assetId = created.body.id;
      const row = ctx.db.prepare('SELECT * FROM marketplace_assets WHERE id = ?').get(assetId);
      assert.equal(row.owner, runtime.bootstrap.owner.id, 'body.owner is ignored');
      assert.equal(row.status, 'candidate');
      assert.equal(row.validation_status, 'unvalidated');

      // Member sees the workspace asset; owner's separate private asset is hidden from the member.
      const privateCreated = await api(runtime, '/api/v1/marketplace/assets', {
        method: 'POST', cookie: ownerCookie,
        body: { name: 'W772 owner private', category: 'ui_component', description: 'W772_PRIVATE_SENTINEL', visibilityScope: 'private' },
      });
      assert.equal(privateCreated.status, 201);
      const memberGetPrivate = await api(runtime, `/api/v1/marketplace/assets/${privateCreated.body.id}`, { cookie: memberCookie });
      assert.equal(memberGetPrivate.status, 404);
      assert.ok(!memberGetPrivate.text.includes('W772_PRIVATE_SENTINEL'));
      const memberListAfter = await api(runtime, '/api/v1/marketplace/assets', { cookie: memberCookie });
      assert.deepEqual(memberListAfter.body.items.map((a) => a.id), [assetId]);
      assert.ok(!memberListAfter.text.includes('W772_PRIVATE_SENTINEL'));
      // Query spoofing does not widen the member's view.
      const memberSpoof = await api(runtime, '/api/v1/marketplace/assets?scope=shared&scopeId=nope', { cookie: memberCookie });
      assert.deepEqual(memberSpoof.body.items.map((a) => a.id), [assetId]);

      // Owner self-approval refused; non-reviewer member refused; reviewer (non-owner) succeeds.
      const selfValidate = await api(runtime, `/api/v1/marketplace/assets/${assetId}/status`, {
        method: 'POST', cookie: ownerCookie, body: { status: 'validated' },
      });
      assert.equal(selfValidate.status, 403);
      assert.equal(selfValidate.body.code, 'marketplace/self-approval-forbidden');
      const memberValidate = await api(runtime, `/api/v1/marketplace/assets/${assetId}/status`, {
        method: 'POST', cookie: memberCookie, body: { status: 'validated' },
      });
      assert.equal(memberValidate.status, 403);
      assert.equal(memberValidate.body.code, 'marketplace/reviewer-required');
      const validated = await api(runtime, `/api/v1/marketplace/assets/${assetId}/status`, {
        method: 'POST', cookie: reviewerCookie, body: { status: 'validated' },
      });
      assert.equal(validated.status, 200, JSON.stringify(validated.body));
      assert.equal(validated.body.status, 'validated');
      assert.equal(validated.body.validation_status, 'validated');
      const audit = ctx.db.prepare("SELECT * FROM audit_events WHERE action = 'marketplace.asset.status_changed' AND payload_json LIKE ?").get(`%${assetId}%`);
      assert.ok(audit);
      assert.equal(audit.user_id, 'u_app_reviewer');

      const published = await api(runtime, `/api/v1/marketplace/assets/${assetId}/status`, {
        method: 'POST', cookie: ownerCookie, body: { status: 'published' },
      });
      assert.equal(published.status, 200, JSON.stringify(published.body));
      assert.equal(published.body.status, 'published');

      // Reviewer cannot self-validate an asset they own. Reviewer has no write
      // role, so it creates a private asset (allowed) and still cannot validate it.
      const reviewerOwn = await api(runtime, '/api/v1/marketplace/assets', {
        method: 'POST', cookie: reviewerCookie,
        body: { name: 'W772 reviewer own', category: 'ui_component', visibilityScope: 'private' },
      });
      assert.equal(reviewerOwn.status, 201);
      const reviewerSelf = await api(runtime, `/api/v1/marketplace/assets/${reviewerOwn.body.id}/status`, {
        method: 'POST', cookie: reviewerCookie, body: { status: 'validated' },
      });
      assert.equal(reviewerSelf.status, 403);
      assert.equal(reviewerSelf.body.code, 'marketplace/self-approval-forbidden');

      // Collections are actor-scoped through the gate.
      const collection = await api(runtime, '/api/v1/marketplace/collections', {
        method: 'POST', cookie: memberCookie, body: { name: 'W772 kit', owner: runtime.bootstrap.owner.id },
      });
      assert.equal(collection.status, 201);
      assert.equal(collection.body.owner, 'u_app_member');
      const adminRead = await api(runtime, `/api/v1/marketplace/collections/${collection.body.id}`, { cookie: ownerCookie });
      assert.equal(adminRead.status, 404);
    } finally { closeRuntime(ctx); }
  });
});

test('legacy auth-unconfigured local owner still works when the flag is explicitly enabled (visibility still derived)', async () => {
  await withEnv({ SHALL_MARKETPLACE: '1' }, async () => {
    const ctx = makeRuntime();
    try {
      const { runtime } = ctx;
      const created = await api(runtime, '/api/v1/marketplace/assets', {
        method: 'POST', body: { name: 'W772 legacy asset', category: 'ui_component', visibilityScope: 'private', owner: 'spoofed' },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const row = ctx.db.prepare('SELECT owner, scope_id FROM marketplace_assets WHERE id = ?').get(created.body.id);
      assert.equal(row.owner, runtime.bootstrap.owner.id);
      assert.equal(row.scope_id, runtime.bootstrap.owner.id);
      const listed = await api(runtime, '/api/v1/marketplace/assets');
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body.items.map((a) => a.id), [created.body.id]);
      // Legacy local owner still cannot self-validate (same state machine).
      const selfValidate = await api(runtime, `/api/v1/marketplace/assets/${created.body.id}/status`, {
        method: 'POST', body: { status: 'validated' },
      });
      assert.equal(selfValidate.status, 403);
      assert.equal(selfValidate.body.code, 'marketplace/self-approval-forbidden');
    } finally { closeRuntime(ctx); }
  });
});
