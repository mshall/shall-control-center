// Shall Control Center — local runtime app (Hono).
// Serves the branded shell, brand config, health/readiness, and exposes
// verified platform state (never fabricated) from the canonical store.
import { Hono } from 'hono';
import { openStore, migrate } from '@shall/shall-store';
import { IdentityService } from '@shall/shall-identity';
import { PolicyEngine, DEFAULT_EXECUTION_POLICIES, ApprovalService } from '@shall/shall-policy';
import { checkFlow, guardAiRequest, classifyContent, DATA_CLASSES } from '@shall/shall-classification';
import { DeviceService } from '@shall/shall-device';
import { loadBrand, DATA_DIR } from './brand.js';
import { renderShell } from './shell.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function createApp({ dbPath } = {}) {
  mkdirSync(DATA_DIR, { recursive: true });
  const db = openStore(dbPath ?? join(DATA_DIR, 'shall-control-center.db'));
  migrate(db);
  const identity = new IdentityService(db);
  const policy = new PolicyEngine(db);
  const approvals = new ApprovalService(db);
  const devices = new DeviceService(db);
  const brand = loadBrand(DATA_DIR);

  // First-run: bootstrap the owner from environment or leave for the setup UI.
  const ownerEmail = process.env.SHALL_OWNER_EMAIL || 'owner@shall.local';
  const ownerName = process.env.SHALL_OWNER_NAME || 'Shall';
  const bootstrap = identity.bootstrapOwner({ email: ownerEmail, displayName: ownerName, orgName: brand.organizationName });

  const app = new Hono();

  app.get('/', (c) => c.html(renderShell({ brand, bootstrap })));

  app.get('/api/v1/brand', (c) => c.json(brand));

  app.get('/api/v1/health', (c) => c.json({
    status: 'ok',
    app: brand.appName,
    version: '0.1.0',
    time: new Date().toISOString(),
  }));

  app.get('/api/v1/readiness', (c) => {
    const tables = db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c;
    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(r => r.version);
    return c.json({ ready: tables > 0, migrations });
  });

  // Verified platform state only — counts derived from the canonical store, never invented.
  app.get('/api/v1/state/summary', (c) => {
    const count = (sql) => db.prepare(sql).get().c;
    return c.json({
      owner: { email: bootstrap.owner.email, displayName: bootstrap.owner.display_name, role: bootstrap.owner.role, bootstrapped: bootstrap.created },
      projects: count('SELECT COUNT(*) c FROM projects'),
      devices: count('SELECT COUNT(*) c FROM devices'),
      providers: count('SELECT COUNT(*) c FROM providers'),
      models: count('SELECT COUNT(*) c FROM models'),
      workItems: count('SELECT COUNT(*) c FROM work_items'),
      pendingApprovals: count("SELECT COUNT(*) c FROM approvals WHERE status='pending'"),
      executionPolicies: DEFAULT_EXECUTION_POLICIES,
      spendingPolicy: (() => { const p = policy.getPolicy('tenant', 'personal'); return { monthlyAdditionalBudgetCents: p.monthly_additional_budget_cents, categoriesEnabled: p.categoriesEnabled }; })(),
      cockpit: process.env.SHALL_COCKPIT_URL || 'http://localhost:4321/p/cezar/',
    });
  });

  // --- My Devices (spec §20–23). Local single-owner bootstrap: pairing codes are
  // issued to the bootstrapped owner; full auth middleware lands with Phase 3 UI. ---
  app.get('/api/v1/devices', (c) => {
    devices.reconcileOffline();
    return c.json({ devices: devices.listForUser(bootstrap.owner.id).map((d) => ({ ...d, public_key: undefined })) });
  });

  app.post('/api/v1/devices/pairing', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(devices.createPairingToken({ userId: bootstrap.owner.id, label: body.label ?? null }), 201);
  });

  app.post('/api/v1/devices/enroll', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = devices.enroll({ code: body.code, name: body.name, os: body.os, arch: body.arch, agentVersion: body.agentVersion });
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  app.post('/api/v1/devices/:id/heartbeat', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(devices.heartbeat({ deviceId: c.req.param('id'), state: body.state, telemetry: body.telemetry }));
    } catch (err) {
      return c.json({ error: err.message }, 403);
    }
  });

  app.post('/api/v1/devices/:id/revoke', (c) => {
    try {
      devices.revoke(c.req.param('id'));
      return c.json({ revoked: true });
    } catch (err) {
      return c.json({ error: err.message }, 404);
    }
  });

  // --- Local Models (spec §49–67). Catalog entries from the canonical store only;
  // scores are the latest recorded per model (never estimated here). ---
  app.get('/api/v1/models', (c) => {
    const rows = db.prepare(`
      SELECT m.id, m.source, m.identifier, m.publisher, m.family, m.params_total, m.params_active,
             m.quantization, m.context_window, m.license, m.lifecycle, m.verified_at,
             (SELECT json(ms.categories_json) FROM model_scores ms
              WHERE ms.model_id = m.id ORDER BY ms.scored_at DESC LIMIT 1) AS latest_score_json,
             (SELECT ms.total FROM model_scores ms
              WHERE ms.model_id = m.id ORDER BY ms.scored_at DESC LIMIT 1) AS latest_score_total,
             (SELECT json_group_array(json_object('device_id', mi.device_id, 'engine', mi.engine, 'state', mi.state))
              FROM model_installations mi WHERE mi.model_id = m.id) AS installations_json
      FROM models m ORDER BY m.discovered_at DESC`).all();
    return c.json({
      models: rows.map((r) => ({
        ...r,
        latest_score_json: undefined,
        installations_json: undefined,
        latestScore: r.latest_score_json ? { total: r.latest_score_total, categories: JSON.parse(r.latest_score_json) } : null,
        installations: JSON.parse(r.installations_json ?? '[]'),
      })),
      note: 'Catalog data only. Benchmark scores appear here once Phase 14 verification runs.',
    });
  });

  // --- Data classification enforcement (spec §135) — decisions made in code. ---
  app.post('/api/v1/classification/check-flow', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(checkFlow({ dataClass: body.dataClass, channel: body.channel }));
  });

  app.post('/api/v1/classification/guard', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(guardAiRequest({ payload: body.payload, dataClass: body.dataClass, channel: body.channel, contentClassifier: classifyContent }));
  });

  app.get('/api/v1/classification/classes', (c) => c.json({ dataClasses: DATA_CLASSES }));

  // --- Approval workflow (spec §45–§46). Pending items surface on the shell. ---
  app.get('/api/v1/approvals', (c) => c.json({ approvals: approvals.list({ status: c.req.query('status') ?? null }) }));

  app.post('/api/v1/approvals', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.kind || !body.scope || !body.scopeId) return c.json({ error: 'kind, scope and scopeId are required' }, 400);
    const r = approvals.request({ kind: body.kind, scope: body.scope, scopeId: body.scopeId, payload: body.payload, requestedBy: bootstrap.owner.id, ttlMs: body.ttlMs });
    return c.json(r, 201);
  });

  app.post('/api/v1/approvals/:id/decide', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      return c.json(approvals.decide(c.req.param('id'), { decision: body.decision, decidedBy: bootstrap.owner.id, payload: body.payload }));
    } catch (err) {
      return c.json({ error: err.message }, 400);
    }
  });

  return { app, db, identity, policy, approvals, devices, brand, bootstrap };
}
