import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { PluginService, validatePluginManifest, PLUGIN_TYPES, PLUGIN_PERMISSIONS } from '../src/index.js';

const baseManifest = { id: 'synthetic-observer', name: 'Synthetic Observer', version: '1.0.0', apiVersion: '1', type: 'automation', description: 'Synthetic test plugin', publisher: 'Synthetic', permissions: ['project:read', 'notification:send'] };
function setup() { const db = openStore(':memory:'); migrate(db); return db; }

test('plugin manifest validation: strict id/version/type/permissions, no wildcard or credential access', () => {
  const m = validatePluginManifest(baseManifest);
  assert.equal(m.id, 'synthetic-observer'); assert.equal(m.apiVersion, '1');
  assert.ok(PLUGIN_TYPES.includes(m.type)); assert.deepEqual(m.permissions, ['project:read', 'notification:send']);
  assert.throws(() => validatePluginManifest({ ...baseManifest, id: 'Bad ID' }), /plugin id/);
  assert.throws(() => validatePluginManifest({ ...baseManifest, version: '1.0' }), /semantic versioning/);
  assert.throws(() => validatePluginManifest({ ...baseManifest, type: 'rootkit' }), /plugin type/);
  assert.throws(() => validatePluginManifest({ ...baseManifest, permissions: ['*'] }), /unknown plugin permission/);
  assert.throws(() => validatePluginManifest({ ...baseManifest, permissions: ['credentials:read'] }), /unknown plugin permission/);
  assert.throws(() => validatePluginManifest({ ...baseManifest, apiVersion: '999' }), /apiVersion/);
  assert.throws(() => validatePluginManifest({ ...baseManifest, tools: [{ name: 'Bad Tool' }] }), /tools\[0\]\.name/);
  assert.ok(PLUGIN_PERMISSIONS.includes('project:read'));
});

test('plugin lifecycle: install disabled, permission review, configure, update, rollback, suspend and remove', () => {
  const svc = new PluginService(setup());
  const installed = svc.install(baseManifest);
  assert.equal(installed.plugin.enabled, false); assert.equal(installed.plugin.state, 'disabled');
  assert.equal(installed.idempotent, false);
  assert.equal(svc.install(baseManifest).idempotent, true);
  assert.throws(() => svc.enable('synthetic-observer'), /acknowledgement/);
  const enabled = svc.enable('synthetic-observer', { acknowledgePermissions: true });
  assert.equal(enabled.enabled, true); assert.equal(enabled.state, 'enabled');
  assert.equal(svc.assertPermission('synthetic-observer', 'project:read', { projectId: 'p1' }), true);
  assert.throws(() => svc.assertPermission('synthetic-observer', 'network:loopback'), /does not hold/);
  assert.throws(() => svc.assertPermission('synthetic-observer', 'unknown'), /unknown capability/);
  const configured = svc.configure('synthetic-observer', { interval: 60, quiet: true });
  assert.equal(configured.config.interval, 60);
  const v2 = svc.update('synthetic-observer', { ...baseManifest, version: '2.0.0', description: 'Updated synthetic plugin', permissions: ['project:read'] });
  assert.equal(v2.installedVersion, '2.0.0'); assert.equal(v2.enabled, false, 'permission change requires re-review');
  assert.equal(v2.state, 'disabled'); assert.equal(v2.versions.length, 2);
  const rolled = svc.rollback('synthetic-observer', '1.0.0');
  assert.equal(rolled.installedVersion, '1.0.0'); assert.equal(rolled.enabled, false);
  svc.enable('synthetic-observer', { acknowledgePermissions: true });
  assert.equal(svc.suspend('synthetic-observer').state, 'suspended');
  assert.equal(svc.disable('synthetic-observer').state, 'disabled');
  const events = svc.events('synthetic-observer').map((e) => e.type);
  for (const kind of ['installed', 'enabled', 'configured', 'rolled_back', 'suspended', 'disabled']) assert.ok(events.includes(kind), 'missing event ' + kind);
  assert.ok(events.includes('updated') || events.includes('updated_permissions_review_required'), 'missing update audit event');
  assert.equal(svc.remove('synthetic-observer').removed, true);
  assert.equal(svc.list().length, 0);
  assert.throws(() => svc.enable('missing', { acknowledgePermissions: true }), /not found/);
});

test('plugin update rejects incompatible API and invalid manifests without losing the installed version', () => {
  const svc = new PluginService(setup());
  svc.install(baseManifest);
  assert.throws(() => svc.update('synthetic-observer', { ...baseManifest, version: '2.0.0', apiVersion: '2' }), /apiVersion/);
  assert.equal(svc.get('synthetic-observer').installedVersion, '1.0.0');
  assert.throws(() => svc.rollback('synthetic-observer', '9.9.9'), /not found/);
});
