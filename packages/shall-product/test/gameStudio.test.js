import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { GameStudioService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic game project','greenfield');`);
  return db;
}

test('Game Studio creates project + deterministic draft GDD versions and engine registry', () => {
  const db = setup();
  const svc = new GameStudioService(db, { engineDiscover: () => [
    { adapterKey: 'unity', name: 'Unity', version: '6000.1.2f1', installPath: '/synthetic/Unity.app', status: 'detected', capabilities: { adapter: 'unity', automationVerified: false } },
    { adapterKey: 'godot', name: 'Godot', version: null, installPath: '', status: 'not_detected', capabilities: { adapter: 'godot' } },
  ] });
  const game = svc.createGame({ projectId: 'p1', name: 'Original Test Game', concept: 'A small original test concept about a lantern and a quiet forest.', genre: 'adventure', platforms: ['android','ios'], engine: 'auto' });
  assert.equal(game.projectId, 'p1'); assert.equal(game.status, 'concept'); assert.equal(game.latestGdd.version, 1); assert.equal(game.latestGdd.status, 'draft');
  assert.equal(game.latestGdd.sections.gameTitle, 'Original Test Game'); assert.match(game.latestGdd.sections.concept, /lantern/); assert.ok(game.latestGdd.assumptions.length >= 1);
  const v2 = svc.generateGdd(game.id); assert.equal(v2.version, 2); assert.equal(svc.getGame(game.id).gddVersions.length, 2);
  const listed = svc.listGames({ projectId: 'p1' }); assert.equal(listed.length, 1); assert.equal(listed[0].gddVersionCount, 2); assert.equal(listed[0].latestGdd.version, 2);
  const engines = svc.discoverEngines(); const unity = engines.find((e) => e.adapterKey === 'unity'); const godot = engines.find((e) => e.adapterKey === 'godot');
  assert.equal(unity.status, 'detected'); assert.equal(unity.version, '6000.1.2f1'); assert.equal(godot.status, 'not_detected');
  assert.equal(svc.setEngineConfigured(unity.id, true).status, 'configured'); assert.equal(svc.setEngineConfigured(unity.id, false).status, 'detected');
  assert.throws(() => svc.setEngineConfigured(godot.id, true), /undetected engine cannot be configured/);
  assert.throws(() => svc.createGame({ projectId: 'missing', name: 'X', concept: 'X' }), /project not found/);
  assert.throws(() => svc.createGame({ projectId: 'p1', name: 'X', concept: 'X', platforms: ['ios','ios2'] }), /platforms must be/);
  assert.throws(() => svc.createGame({ projectId: 'p1', name: 'X', concept: 'X', engine: 'unknown' }), /engine must be/);
  assert.equal(svc.getGdd('missing'), null);
  db.close();
});
