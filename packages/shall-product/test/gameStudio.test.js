import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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


test('Game Studio GDD approval, owner traceability, isolated workspace scaffold and budgets fail closed', () => {
  const db = setup(); const dataDir = mkdtempSync(join(tmpdir(), 'shall-game-scaffold-')); try {
    const svc = new GameStudioService(db, { dataDir });
    const game = svc.createGame({ projectId: 'p1', name: 'Approval Test Game', concept: 'A lantern carrying fox crosses three quiet meadows.' });
    assert.equal(game.budget.monthlyLimitCents, 0); assert.equal(game.budget.remainingCents, 0);
    assert.equal(game.workspaceRef, `game-projects/${game.id}`);
    const dir = join(dataDir, 'game-projects', game.id);
    assert.ok(existsSync(join(dir, 'game-project.json'))); assert.ok(existsSync(join(dir, 'README.md'))); assert.ok(existsSync(join(dir, 'GDD-v1.md')));
    const manifest = JSON.parse(readFileSync(join(dir, 'game-project.json'), 'utf8')); assert.equal(manifest.id, game.id); assert.match(manifest.boundary, /no engine project/);
    assert.equal(game.latestGdd.status, 'draft'); assert.equal(game.latestGdd.traceability.source, 'owner_concept_prompt'); assert.equal(game.latestGdd.traceability.gameId, game.id);
    const approved = svc.approveGdd(game.latestGdd.id, { userId: 'u1', note: 'Owner approved GDD v1 for validation' });
    assert.equal(approved.status, 'approved'); assert.equal(approved.approvedBy, 'u1'); assert.equal(approved.ownerNote, 'Owner approved GDD v1 for validation'); assert.ok(approved.approvedAt);
    assert.equal(svc.getGame(game.id).status, 'gdd_approved'); assert.equal(svc.getGame(game.id).latestGdd.status, 'approved');
    assert.match(readFileSync(join(dir, 'latest-gdd.json'), 'utf8'), /"status": "approved"/);
    const v2 = svc.generateGdd(game.id); assert.equal(v2.status, 'draft'); assert.throws(() => svc.approveGdd(approved.id, { userId: 'u1' }), /only the latest GDD draft/); assert.equal(svc.approveGdd(v2.id, { userId: 'u1' }).status, 'approved');
    assert.throws(() => svc.approveGdd(v2.id, { userId: 'missing' }), /approving owner not found/);
    const denied = svc.checkCostIntent(game.id, { amountCents: 500, category: '3d_assets', description: 'Paid 3D asset estimate' }); assert.equal(denied.allowed, false); assert.equal(denied.decision, 'deny'); assert.match(denied.reason, /no paid provider was called/);
    assert.equal(svc.listCostEvents(game.id).filter((e) => e.kind === 'denied').length, 1);
    assert.equal(svc.setBudget(game.id, { monthlyLimitCents: 1000 }).remainingCents, 1000);
    const allowed = svc.checkCostIntent(game.id, { amountCents: 500, category: 'audio', description: 'Within cap estimate' }); assert.equal(allowed.allowed, true); assert.equal(allowed.decision, 'allow_estimate'); assert.equal(allowed.budget.spentCents, 0); assert.equal(allowed.budget.remainingCents, 1000);
    assert.equal(svc.checkCostIntent(game.id, { amountCents: 1500 }).allowed, false); assert.ok(svc.listCostEvents(game.id).some((e) => e.kind === 'denied'));
    assert.throws(() => svc.setBudget(game.id, { monthlyLimitCents: -1 }), /monthlyLimitCents/); assert.throws(() => svc.checkCostIntent(game.id, { amountCents: 0 }), /amountCents/); assert.throws(() => svc.getBudget('missing'), /game project not found/);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('Game Studio creative provider catalogue distinguishes local kits from unconnected catalog entries', () => {
  const db = setup(); const svc = new GameStudioService(db);
  const providers = svc.listCreativeProviders(); const canvas = providers.find((p) => p.integrationKey === 'local_canvas'); const external = providers.find((p) => p.id === 'prov_external_marketplace');
  assert.equal(canvas.connected, true); assert.equal(canvas.costClass, 'free'); assert.equal(external.connected, false); assert.equal(external.costClass, 'metered'); assert.ok(external.status === 'disabled');
  assert.ok(providers.some((p) => p.integrationKey === 'webaudio_synth' && p.connected));
  const registered = svc.registerCreativeProvider({ name: 'Owner pixel atlas', categories: ['2d_visuals','assets'], license: 'Owner-created; rights recorded', costClass: 'free', notes: 'Not connected yet' });
  assert.equal(registered.status, 'catalog_only'); assert.equal(registered.connected, false);
  assert.throws(() => svc.registerCreativeProvider({ name: 'Bad category', categories: ['magic'] }), /categories must be/);
  assert.throws(() => svc.registerCreativeProvider({ name: 'Bad cost', categories: ['audio'], costClass: 'free-unlimited' }), /costClass must be/);
  assert.throws(() => svc.registerCreativeProvider({ name: 'Owner pixel atlas', categories: ['audio'] }), /already exists/);
  assert.equal(svc.listCreativeProviders().length, providers.length + 1);
});
