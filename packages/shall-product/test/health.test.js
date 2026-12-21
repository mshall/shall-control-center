import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { HealthService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Health project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const check = (result, id) => result.checks.find((c) => c.id === id);

test('Diagnose Shall returns explicit checks/repairs, not arbitrary scores', () => {
  const db = setup(); const svc = new HealthService(db);
  let r = svc.diagnose({ runtime: { scheduler: { started: false, active: 0 } } });
  assert.equal(check(r, 'database_integrity').status, 'ok');
  assert.equal(check(r, 'backup').status, 'warning');
  assert.equal(r.status, 'attention');
  assert.ok(r.repairs.some((x) => x.id === 'backup')); assert.match(r.policy, /no arbitrary score/);
  assert.equal(r.facts.migrations, 31);
  db.prepare("INSERT INTO backups (id,ts,destination,manifest_json,integrity_hash,status) VALUES ('b1',?,'synthetic','{}','sha256','completed')").run(new Date().toISOString());
  r = svc.diagnose({ runtime: { scheduler: { started: true, active: 0 } } });
  assert.equal(check(r, 'backup').status, 'ok'); assert.equal(r.status, 'healthy');
  assert.ok(check(r, 'storage').detail.includes('MiB'));
});

test('Diagnose Shall surfaces failed work, stale leases, QA findings and project isolation', () => {
  const db = setup(); const svc = new HealthService(db);
  db.prepare("INSERT INTO backups (id,ts,destination,manifest_json,integrity_hash,status) VALUES ('b1',?,'synthetic','{}','sha256','completed')").run(new Date().toISOString());
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode) VALUES ('bad1','p1','Failed health fixture','failed','execute')").run();
  let r = svc.diagnose({ projectId: 'p1' });
  assert.equal(check(r, 'work_failures').status, 'warning');
  assert.equal(check(r, 'work_failures').value.failed, 1);
  assert.ok(r.repairs.some((x) => x.id === 'work_failures'));
  assert.equal(svc.diagnose({ projectId: 'p2' }).status, 'healthy');
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,status,mode,lease_expires_at) VALUES ('stale1','p1','Stale lease fixture','running','execute','2020-01-01T00:00:00.000Z')").run();
  r = svc.diagnose({ projectId: 'p1' });
  assert.equal(check(r, 'stale_leases').status, 'critical'); assert.equal(r.status, 'critical');
  assert.ok(r.repairs.some((x) => x.id === 'stale_leases'));
  db.prepare("INSERT INTO verification_runs (id,project_id,prompt_id,title,status) VALUES ('vr1','p1','bad1','Health QA','completed')").run();
  db.prepare("INSERT INTO verification_findings (id,run_id,severity,title,reproducible_evidence,status) VALUES ('vf1','vr1','high','Open health finding','Repro','open')").run();
  db.prepare("INSERT INTO proactive_findings (id,fingerprint,project_id,category,severity,title,status) VALUES ('pf1','health:fixture','p1','test','critical','Critical finding','open')").run();
  db.prepare("INSERT INTO action_items (id,project_id,title,kind,status) VALUES ('ai1','p1','Owner decision fixture','decision','open')").run();
  r = svc.diagnose({ projectId: 'p1' });
  assert.equal(check(r, 'verification_findings').status, 'warning');
  assert.equal(check(r, 'proactive_findings').status, 'warning');
  assert.equal(check(r, 'owner_actions').status, 'info');
  assert.equal(check(r, 'owner_actions').value, 1);
  assert.throws(() => svc.diagnose({ projectId: 'missing' }), /project not found/);
});
