import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../src/app.js';

async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: res.status, body: data };
}

test('V5 Operational Trust: owner-enabled refresh_backup uses real encrypted backup runner and records a fresh completed backup', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-backup-repair-test-'));
  const runtime = createApp({ dataDir: dir, dbPath: join(dir, 'shall-control-center.db'), autoStartScheduler: false, allowHealthRepairs: true, backupPassphrase: 'synthetic-backup-passphrase' });
  try {
    const { app, db } = runtime;
    const project = (await req(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: 'Backup repair project' } })).body.project;
    const old = new Date(Date.now() - 9 * 86400000).toISOString();
    db.prepare("INSERT INTO backups (id,ts,destination,manifest_json,integrity_hash,status) VALUES ('bkp_old',?,'synthetic','{}','sha256','completed')").run(old);
    const caps = await req(app, '/api/v1/health/repairs/capabilities'); assert.equal(caps.status, 200); assert.equal(caps.body.ownerEnabled, true); assert.equal(caps.body.backupRunnerConfigured, true);
    const plan = await req(app, '/api/v1/health/repairs/plans', { method: 'POST', body: { projectId: project.id, actions: ['refresh_backup'], reason: 'refresh stale encrypted backup' } });
    assert.equal(plan.status, 201, JSON.stringify(plan.body)); assert.equal(plan.body.persisted, true); assert.equal(plan.body.items.some((i) => i.kind === 'refresh_backup'), true);
    const applied = await req(app, `/api/v1/health/repairs/${plan.body.planId}/apply`, { method: 'POST', body: { confirm: true, reason: 'owner approved backup refresh' } });
    assert.equal(applied.status, 200, JSON.stringify(applied.body)); assert.equal(applied.body.status, 'completed'); assert.equal(applied.body.backupFreshAfter, true); assert.equal(applied.body.outcomes.some((o) => o.kind === 'refresh_backup' && o.outcome === 'executed'), true);
    const fresh = db.prepare("SELECT id, destination, status FROM backups WHERE id != 'bkp_old' AND status='completed'").get();
    assert.ok(fresh, 'new completed backup row exists'); assert.ok(existsSync(fresh.destination), 'encrypted archive exists'); assert.match(fresh.destination, /\.shallbak$/);
    const status = await req(app, `/api/v1/health/repairs/${plan.body.planId}`); assert.equal(status.status, 200); assert.equal(status.body.state, 'completed');
    // Disabled/in-memory/absent-passphrase stays unconfigured rather than exposing a fake runner.
    const mem = createApp({ dbPath: ':memory:', autoStartScheduler: false, allowHealthRepairs: true, backupPassphrase: 'synthetic-backup-passphrase' });
    try { const c = await req(mem.app, '/api/v1/health/repairs/capabilities'); assert.equal(c.body.backupRunnerConfigured, false); } finally { mem.db.close(); }
    const off = createApp({ dbPath: ':memory:', autoStartScheduler: false }); try { const c = await req(off.app, '/api/v1/health/repairs/capabilities'); assert.equal(c.body.backupRunnerConfigured, false); } finally { off.db.close(); }
  } finally { runtime.db.close(); rmSync(dir, { recursive: true, force: true }); }
});
