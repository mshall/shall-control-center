import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { GameStudioService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Workforce QA project','greenfield');
    INSERT INTO game_projects (id,project_id,name,concept,platforms_json,engine,status,created_at,updated_at) VALUES ('gp1','p1','Workforce QA Game','Original concept','["web"]','auto','concept','2026-12-21T00:00:00Z','2026-12-21T00:00:00Z');`);
  return db;
}

test('Game production workforce catalogue seeds planning roles; per-game assignments validate and remain planning metadata', () => {
  const db = setup(); const svc = new GameStudioService(db);
  const roles = svc.listGameRoles({ gameId: 'gp1' }); assert.ok(roles.length >= 12); assert.ok(roles.some((r) => r.slug === 'game_director' && r.discipline === 'Leadership')); assert.ok(roles.some((r) => r.slug === 'audio_designer' && r.responsibilities.length >= 2 && r.capabilities.includes('sound_design'))); assert.ok(roles.every((r) => r.assigned === false && r.assignment === null)); assert.equal(svc.listGameRoles().length, roles.length); // idempotent seed
  const assigned = svc.assignGameRole('gp1', { roleSlug: 'game_designer', assignee: 'Owner-planned', status: 'planned', notes: 'owner-reviewed plan' }); assert.equal(assigned.roleSlug, 'game_designer'); assert.equal(assigned.roleName, 'Game Designer'); assert.equal(assigned.status, 'planned'); assert.equal(assigned.assignee, 'Owner-planned'); assert.equal(assigned.notes, 'owner-reviewed plan');
  const active = svc.assignGameRole('gp1', { roleSlug: 'game_designer', status: 'active', assignee: 'unassigned planning slot' }); assert.equal(active.id, assigned.id); assert.equal(active.status, 'active'); assert.equal(svc.listGameAssignments('gp1').length, 1); assert.equal(svc.listGameRoles({ gameId: 'gp1' }).find((r) => r.slug === 'game_designer').assignment.status, 'active');
  assert.throws(() => svc.assignGameRole('gp1', { roleSlug: 'not_a_role' }), /game workforce role not found/); assert.throws(() => svc.assignGameRole('gp1', { roleSlug: 'qa_tester', status: 'hired' }), /assignment status must be/); assert.throws(() => svc.assignGameRole('missing', { roleSlug: 'qa_tester' }), /game project not found/); assert.throws(() => svc.listGameAssignments('missing'), /game project not found/);
  const removed = svc.removeGameRole('gp1', 'game_designer'); assert.equal(removed.removed, true); assert.equal(svc.listGameAssignments('gp1').length, 0); assert.equal(svc.removeGameRole('gp1', 'game_designer').removed, false); assert.equal(svc.listGameRoles({ gameId: 'gp1' }).find((r) => r.slug === 'game_designer').assigned, false);
});
