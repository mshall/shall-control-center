import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ContextGraphService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Graph project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode) VALUES ('pr1','p1','Implement booking','Booking graph prompt','completed','execute')").run();
  db.prepare("INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,weight,baseline_weight,status) VALUES ('ac1','pr1','p1','Booking prevents conflicts',100,100,'verified')").run();
  db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('req1','pr1','p1','R1','Booking must persist', 'verified')").run();
  db.prepare("INSERT INTO verification_runs (id,project_id,prompt_id,title,status,reviewer) VALUES ('vr1','p1','pr1','Booking verification','completed','reviewer')").run();
  db.prepare("INSERT INTO verification_findings (id,run_id,severity,title,reproducible_evidence,status) VALUES ('vf1','vr1','high','Finding for graph','Synthetic reproduction','verified')").run();
  db.prepare("INSERT INTO objectives (id,project_id,title,status,mission_status,business_justification) VALUES ('obj1','p1','Launch booking','active','active','Revenue')").run();
  db.prepare("INSERT INTO specifications (id,project_id,title,idea,status,version) VALUES ('spec1','p1','Booking spec','Book appointments','APPROVE',1)").run();
  db.prepare("INSERT INTO spec_requirements (id,spec_id,project_id,requirement_key,wording,classification) VALUES ('sreq1','spec1','p1','R1','Book appointments', 'owner_requested')").run();
  db.prepare("UPDATE specifications SET mission_id='obj1' WHERE id='spec1'").run();
  db.prepare("INSERT INTO reality_capabilities (id,project_id,feature_key,name,claimed_state,requirement_ids_json) VALUES ('cap1','p1','booking','Booking','journey_verified','[\"req1\"]')").run();
  return db;
}

test('context graph indexes canonical project records with observed provenance and searches them', () => {
  const svc = new ContextGraphService(setup());
  const indexed = svc.index({ projectId: 'p1' });
  assert.equal(indexed.nodesSeen, 9); assert.equal(indexed.edgesSeen, 7);
  assert.equal(indexed.summary.nodeCount, 9); assert.equal(indexed.summary.edgeCount, 7);
  assert.equal(indexed.summary.byType.prompt, 1); assert.equal(indexed.summary.byType.capability, 1);
  assert.ok(indexed.summary.lastIndexedAt);
  assert.equal(svc.summary({ projectId: 'p2' }).nodeCount, 0);
  const nodes = svc.nodes({ projectId: 'p1', nodeType: 'prompt' });
  assert.equal(nodes.length, 1); assert.equal(nodes[0].label, 'Booking graph prompt');
  assert.equal(svc.search({ projectId: 'p1', q: 'Booking' }).nodes.length >= 3, true);
  const edges = svc.edges({ projectId: 'p1', relation: 'contains' });
  assert.ok(edges.some((e) => e.fromLabel === 'Booking graph prompt' && e.toLabel === 'Booking prevents conflicts'));
  const again = svc.index({ projectId: 'p1' });
  assert.equal(again.nodesSeen, 9); assert.equal(svc.summary({ projectId: 'p1' }).nodeCount, 9);
});

test('context graph impact analysis distinguishes observed vs inferred and flags stale records', () => {
  const db = setup(); const svc = new ContextGraphService(db);
  svc.index({ projectId: 'p1' });
  const capability = svc.nodes({ projectId: 'p1', nodeType: 'capability' })[0];
  const impact = svc.impact({ projectId: 'p1', nodeId: capability.id, depth: 4 });
  assert.equal(impact.root.id, capability.id);
  const types = new Set(impact.affectedNodes.map((n) => n.nodeType));
  for (const t of ['requirement','prompt','acceptance_criterion','verification_run','verification_finding']) assert.ok(types.has(t), 'missing affected type ' + t);
  assert.equal(impact.provenanceSummary.inferred, 0); assert.equal(impact.provenanceSummary.observed, impact.edges.length);
  assert.match(impact.note, /inferred links are explicit/);
  const mission = svc.nodes({ projectId: 'p1', nodeType: 'mission' })[0];
  const prompt = svc.nodes({ projectId: 'p1', nodeType: 'prompt' })[0];
  assert.throws(() => svc.link({ projectId: 'p1', fromNodeId: mission.id, toNodeId: prompt.id, relation: 'related_to', provenance: 'inferred' }), /require evidence/);
  const linked = svc.link({ projectId: 'p1', fromNodeId: mission.id, toNodeId: prompt.id, relation: 'related_to', provenance: 'inferred', evidence: 'Owner said launch booking is the objective', sourceRef: 'owner-channel:synthetic', confidence: 0.8 });
  assert.equal(linked.provenance, 'inferred'); assert.equal(linked.confidence, 0.8);
  const impact2 = svc.impact({ projectId: 'p1', nodeId: mission.id, depth: 1 });
  assert.equal(impact2.provenanceSummary.inferred, 1);
  assert.throws(() => svc.link({ projectId: 'p2', fromNodeId: mission.id, toNodeId: prompt.id, relation: 'related_to', provenance: 'inferred', evidence: 'x' }), /without evidence|must exist|inferred links require evidence|explicit project/);
  // Removing a canonical source makes its observed nodes/edges stale; inferred links stay intact.
  db.prepare("DELETE FROM reality_capabilities WHERE id = 'cap1'").run();
  const reindexed = svc.index({ projectId: 'p1' });
  assert.ok(reindexed.staleNodes >= 1); assert.ok(reindexed.staleEdges >= 1);
  assert.equal(svc.nodes({ projectId: 'p1', nodeType: 'capability' }).length, 0);
  assert.equal(svc.nodes({ projectId: 'p1', includeStale: true, nodeType: 'capability' }).length, 1);
  assert.ok(svc.edges({ projectId: 'p1' }).some((e) => e.provenance === 'inferred'), 'inferred link remains after re-index');
  assert.equal(svc.edges({ projectId: 'p1' }).some((e) => e.stale), false, 'stale observed edges excluded by default');
  assert.equal(svc.edges({ projectId: 'p1', includeStale: true }).some((e) => e.stale && e.provenance === 'observed'), true);
  assert.equal(svc.impact({ projectId: 'p1', nodeId: capability.id, depth: 2 }).excludedStaleEdges >= 1, true);
});
