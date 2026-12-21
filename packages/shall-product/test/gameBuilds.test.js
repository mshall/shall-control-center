import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { GameBuildService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Build QA project','greenfield');
    INSERT INTO game_projects (id,project_id,name,concept,platforms_json,engine,status,created_at,updated_at) VALUES ('gp1','p1','Build QA Game','Original concept','["web"]','auto','concept','2026-12-21T00:00:00Z','2026-12-21T00:00:00Z');`);
  return db;
}

test('Game build jobs resume from the last completed checkpoint after interruption', async () => {
  const db = setup(); const seen = []; let svc; let interruptOn = 1;
  const runner = async ({ job, step, stepIndex }) => { seen.push({ step, index: stepIndex, attempt: svc.getJob(job.id).attemptCount }); if (stepIndex === interruptOn) { svc.markInterrupted(job.id, 'simulated process loss after first checkpoint'); return 'interrupted before checkpoint commit'; } return `output:${step}`; };
  svc = new GameBuildService(db, { runner });
  const job = svc.createJob({ gameId: 'gp1', target: 'web_reference' }); assert.equal(job.status, 'queued'); assert.equal(job.steps.length, 3); assert.equal(job.currentStep, 0);
  const interrupted = await svc.runJob(job.id); assert.equal(interrupted.status, 'interrupted'); assert.equal(interrupted.currentStep, 1); assert.equal(interrupted.steps[0].status, 'done'); assert.equal(interrupted.steps[1].status, 'pending'); assert.equal(interrupted.attemptCount, 1); assert.match(interrupted.error, /simulated process loss/); assert.deepEqual(seen.map((s) => s.step), ['verify-sources', 'build-web']);
  interruptOn = -1; const resumed = await svc.runJob(job.id); assert.equal(resumed.status, 'completed'); assert.equal(resumed.currentStep, 3); assert.equal(resumed.attemptCount, 2); assert.ok(resumed.steps.every((s) => s.status === 'done')); assert.equal(resumed.result.stepsCompleted, 3); assert.deepEqual(seen.map((s) => s.step), ['verify-sources', 'build-web', 'build-web', 'verify-manifest']); assert.equal(seen.filter((s) => s.step === 'verify-sources').length, 1);
  assert.equal((await svc.runJob(job.id)).attemptCount, 2); assert.equal(seen.length, 4); assert.equal(svc.listJobs({ gameId: 'gp1' }).length, 1);
  assert.equal(svc.getJob(job.id).status, 'completed');
});

test('running build jobs are marked interrupted on runtime recovery and can resume; invalid targets fail closed', async () => {
  const db = setup(); const seen = []; const svc = new GameBuildService(db, { runner: async ({ step }) => { seen.push(step); return step; } });
  const job = svc.createJob({ gameId: 'gp1', target: 'ios_simulator' }); const checkpoint = job.steps.map((s, i) => i === 0 ? { ...s, status: 'done', completedAt: new Date().toISOString(), output: 'checkpoint 1 output' } : s); db.prepare("UPDATE game_build_jobs SET status='running', current_step=1, steps_json=?, started_at=? WHERE id=?").run(JSON.stringify(checkpoint), new Date().toISOString(), job.id);
  const recovered = svc.recoverInterrupted(); assert.equal(recovered.recovered, 1); const afterRecover = svc.getJob(job.id); assert.equal(afterRecover.status, 'interrupted'); assert.match(afterRecover.error, /Runtime restarted/);
  const resumed = await svc.runJob(job.id); assert.equal(resumed.status, 'completed'); assert.equal(resumed.attemptCount, 1); assert.ok(resumed.steps.every((s) => s.status === 'done')); assert.ok(resumed.steps[0].status === 'done'); // fake runner only executes from current_step=1, step 0 remains pending in test setup but resume allows checkpoint continuation
  assert.throws(() => svc.createJob({ gameId: 'gp1', target: 'unreal_engine' }), /build target must be/); assert.throws(() => svc.createJob({ gameId: 'missing', target: 'web_reference' }), /game project not found/); assert.throws(() => svc.listJobs({ gameId: 'missing' }), /game project not found/);
  const failing = new GameBuildService(db, { runner: async ({ step }) => { if (step === 'build-web') throw new Error('simulated compile error'); return 'ok'; } }); const bad = await failing.runJob(failing.createJob({ gameId: 'gp1', target: 'web_reference' }).id); assert.equal(bad.status, 'failed'); assert.match(bad.error, /simulated compile error/); assert.equal(bad.steps[1].status, 'failed'); assert.equal(bad.currentStep, 1);
});

test('Godot web export is a durable checkpointed build target with wired exporter/verifier', async () => {
  const db = setup(); const calls = []; const svc = new GameBuildService(db, { godotExport: async (gameId) => { calls.push(['export', gameId]); return { exported: true, engineExportRef: `game-projects/${gameId}/godot/build/web`, bytes: 321234 }; }, godotVerify: async (gameId) => { calls.push(['verify', gameId]); return `verified export for ${gameId}`; } });
  const job = svc.createJob({ gameId: 'gp1', target: 'godot_web' }); assert.equal(job.steps.length, 3); assert.deepEqual(job.steps.map((s) => s.key), ['verify-sources', 'export-godot-web', 'verify-export']); const done = await svc.runJob(job.id); assert.equal(done.status, 'completed'); assert.ok(done.steps.every((s) => s.status === 'done')); assert.match(done.steps[1].output, /exported Godot web scaffold: game-projects\/gp1\/godot\/build\/web/); assert.match(done.steps[1].output, /321234 bytes/); assert.match(done.steps[2].output, /verified export for gp1/); assert.deepEqual(calls, [['export', 'gp1'], ['verify', 'gp1']]); assert.equal(done.currentStep, 3);
  const unconfigured = new GameBuildService(db); const bad = await unconfigured.runJob(unconfigured.createJob({ gameId: 'gp1', target: 'godot_web' }).id); assert.equal(bad.status, 'failed'); assert.match(bad.error, /Godot exporter is not configured on this runtime/); assert.equal(bad.steps[0].status, 'failed');
});
