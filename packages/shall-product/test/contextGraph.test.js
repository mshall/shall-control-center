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

test('incremental re-index leaves unchanged sources untouched and preserves node/edge identity', () => {
  const db = setup(); const svc = new ContextGraphService(db);
  const first = svc.index({ projectId: 'p1' });
  assert.equal(first.mode, 'incremental');
  const nodesBefore = svc.nodes({ projectId: 'p1', includeStale: true });
  const edgesBefore = svc.edges({ projectId: 'p1', includeStale: true });
  // Sentinel timestamps prove unchanged rows are not rewritten at all.
  db.prepare("UPDATE context_nodes SET last_seen_at = '2000-01-01T00:00:00.000Z' WHERE project_id = 'p1'").run();
  db.prepare("UPDATE context_edges SET last_seen_at = '2000-01-01T00:00:00.000Z' WHERE project_id = 'p1'").run();
  const again = svc.index({ projectId: 'p1' });
  assert.equal(again.nodesSeen, 9); assert.equal(again.edgesSeen, 7);
  assert.equal(again.staleNodes, 0); assert.equal(again.staleEdges, 0);
  assert.deepEqual(again.changes.nodes, { created: 0, updated: 0, unchanged: 9, revived: 0 });
  assert.deepEqual(again.changes.edges, { created: 0, updated: 0, unchanged: 7, revived: 0 });
  assert.deepEqual(again.changedSources, []);
  for (const stats of Object.values(again.sources)) {
    assert.equal(stats.created, 0); assert.equal(stats.updated, 0); assert.equal(stats.stale, 0);
    assert.equal(stats.edges.created, 0); assert.equal(stats.edges.updated, 0);
  }
  assert.equal(again.sources.prompt_runs.unchanged, 1);
  assert.equal(again.sources.acceptance_criteria.unchanged, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM context_nodes WHERE project_id='p1' AND last_seen_at='2000-01-01T00:00:00.000Z'").get().c, 9, 'unchanged node rows are not rewritten');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM context_edges WHERE project_id='p1' AND last_seen_at='2000-01-01T00:00:00.000Z'").get().c, 7, 'unchanged edge rows are not rewritten');
  const nodesAfter = svc.nodes({ projectId: 'p1', includeStale: true });
  const edgesAfter = svc.edges({ projectId: 'p1', includeStale: true });
  assert.deepEqual(nodesAfter.map((n) => n.id).sort(), nodesBefore.map((n) => n.id).sort());
  assert.deepEqual(edgesAfter.map((e) => e.id).sort(), edgesBefore.map((e) => e.id).sort());
  assert.deepEqual(nodesBefore.map((n) => [n.id, n.firstSeenAt, n.metadata]), nodesAfter.map((n) => [n.id, n.firstSeenAt, n.metadata]));
  assert.deepEqual(svc.summary({ projectId: 'p1' }), again.summary);
});

test('incremental re-index rewrites only changed source records and reconciles edges', () => {
  const db = setup(); const svc = new ContextGraphService(db);
  svc.index({ projectId: 'p1' });
  const before = svc.nodes({ projectId: 'p1' });
  const criterionBefore = before.find((n) => n.nodeType === 'acceptance_criterion');
  const promptBefore = before.find((n) => n.nodeType === 'prompt');
  db.prepare("UPDATE acceptance_criteria SET status = 'failed' WHERE id = 'ac1'").run();
  const changed = svc.index({ projectId: 'p1' });
  assert.deepEqual(changed.changes.nodes, { created: 0, updated: 1, unchanged: 8, revived: 0 });
  assert.deepEqual(changed.changes.edges, { created: 0, updated: 0, unchanged: 7, revived: 0 });
  assert.deepEqual(changed.changedSources, ['acceptance_criteria']);
  assert.equal(changed.sources.acceptance_criteria.updated, 1);
  assert.equal(changed.sources.prompt_runs.unchanged, 1);
  assert.equal(changed.staleNodes, 0); assert.equal(changed.staleEdges, 0);
  const criterionAfter = svc.node(criterionBefore.id);
  assert.equal(criterionAfter.id, criterionBefore.id);
  assert.equal(criterionAfter.firstSeenAt, criterionBefore.firstSeenAt);
  assert.equal(criterionAfter.summary, 'status: failed');
  assert.equal(criterionAfter.metadata.status, 'failed');
  assert.equal(svc.summary({ projectId: 'p1' }).nodeCount, 9, 'no duplicate node rows after a changed re-index');
  assert.equal(svc.summary({ projectId: 'p1' }).edgeCount, 7, 'no duplicate edge rows after a changed re-index');
  // A new prompt plus moving the criterion changes one node and its edge endpoint.
  db.prepare("INSERT INTO prompt_runs (id,project_id,prompt_text,title,status,mode) VALUES ('pr2','p1','Second prompt','Second prompt','completed','execute')").run();
  db.prepare("UPDATE acceptance_criteria SET prompt_id='pr2' WHERE id='ac1'").run();
  const moved = svc.index({ projectId: 'p1' });
  assert.deepEqual(moved.changes.nodes, { created: 1, updated: 1, unchanged: 8, revived: 0 });
  assert.equal(moved.staleEdges, 1);
  assert.deepEqual(moved.changes.edges, { created: 1, updated: 0, unchanged: 6, revived: 0 });
  assert.equal(moved.staleNodes, 0);
  assert.deepEqual(moved.changedSources.slice().sort(), ['acceptance_criteria', 'prompt_runs']);
  const active = svc.edges({ projectId: 'p1', relation: 'contains', toNodeId: criterionBefore.id });
  assert.equal(active.length, 1);
  assert.equal(active[0].fromLabel, 'Second prompt');
  assert.notEqual(active[0].fromNodeId, promptBefore.id);
  const stale = svc.edges({ projectId: 'p1', relation: 'contains', toNodeId: criterionBefore.id, includeStale: true }).filter((e) => e.stale);
  assert.equal(stale.length, 1);
  assert.equal(stale[0].fromNodeId, promptBefore.id);
  assert.equal(svc.summary({ projectId: 'p1' }).nodeCount, 10);
  assert.equal(svc.summary({ projectId: 'p1' }).edgeCount, 8);
});

test('incremental index marks removed sources stale, revives them, and never touches inferred links', () => {
  const db = setup(); const svc = new ContextGraphService(db);
  svc.index({ projectId: 'p1' });
  const cap = svc.nodes({ projectId: 'p1', nodeType: 'capability' })[0];
  const mission = svc.nodes({ projectId: 'p1', nodeType: 'mission' })[0];
  const prompt = svc.nodes({ projectId: 'p1', nodeType: 'prompt' })[0];
  const link = svc.link({ projectId: 'p1', fromNodeId: mission.id, toNodeId: prompt.id, relation: 'related_to', provenance: 'inferred', evidence: 'Owner note', confidence: 0.6 });
  db.prepare("DELETE FROM reality_capabilities WHERE id = 'cap1'").run();
  const removed = svc.index({ projectId: 'p1' });
  assert.equal(removed.staleNodes, 1); assert.equal(removed.staleEdges, 1);
  assert.equal(removed.sources.reality_capabilities.stale, 1);
  assert.deepEqual(removed.changedSources, ['reality_capabilities']);
  assert.deepEqual(removed.changes.nodes, { created: 0, updated: 0, unchanged: 8, revived: 0 });
  assert.deepEqual(removed.changes.edges, { created: 0, updated: 0, unchanged: 6, revived: 0 });
  assert.equal(svc.nodes({ projectId: 'p1', nodeType: 'capability' }).length, 0);
  assert.equal(svc.node(cap.id).stale, true);
  assert.equal(svc.edges({ projectId: 'p1' }).some((e) => e.provenance === 'inferred' && e.id === link.id), true);
  assert.equal(svc.edges({ projectId: 'p1', provenance: 'inferred' })[0].confidence, 0.6);
  // Restoring the source revives the same rows instead of creating duplicates.
  db.prepare("INSERT INTO reality_capabilities (id,project_id,feature_key,name,claimed_state,requirement_ids_json) VALUES ('cap1','p1','booking','Booking','journey_verified','[\"req1\"]')").run();
  const revived = svc.index({ projectId: 'p1' });
  assert.deepEqual(revived.changes.nodes, { created: 0, updated: 1, unchanged: 8, revived: 1 });
  assert.deepEqual(revived.changes.edges, { created: 0, updated: 1, unchanged: 6, revived: 1 });
  assert.deepEqual(revived.changedSources, ['reality_capabilities']);
  assert.equal(revived.staleNodes, 0); assert.equal(revived.staleEdges, 0);
  assert.equal(svc.node(cap.id).stale, false);
  assert.equal(svc.node(cap.id).firstSeenAt, cap.firstSeenAt);
  assert.equal(svc.nodes({ projectId: 'p1', nodeType: 'capability' }).length, 1);
  assert.equal(svc.summary({ projectId: 'p1' }).nodeCount, 9);
  assert.equal(svc.summary({ projectId: 'p1' }).edgeCount, 8, '7 observed edges plus 1 inferred link');
  assert.equal(svc.edges({ projectId: 'p1' }).find((e) => e.id === link.id).stale, false, 'inferred link survives stale and revival');
});

test('empty projects index without fabricating observations', () => {
  const db = setup(); const svc = new ContextGraphService(db);
  const empty = svc.index({ projectId: 'p2' });
  assert.equal(empty.nodesSeen, 0); assert.equal(empty.edgesSeen, 0);
  assert.deepEqual(empty.changes.nodes, { created: 0, updated: 0, unchanged: 0, revived: 0 });
  assert.deepEqual(empty.changes.edges, { created: 0, updated: 0, unchanged: 0, revived: 0 });
  assert.deepEqual(empty.changedSources, []);
  assert.equal(empty.summary.nodeCount, 0); assert.equal(empty.summary.edgeCount, 0);
  assert.equal(svc.nodes({ projectId: 'p2' }).length, 0);
  assert.equal(svc.edges({ projectId: 'p2' }).length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM context_nodes WHERE project_id='p2'").get().c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM context_edges WHERE project_id='p2'").get().c, 0);
  const search = svc.search({ projectId: 'p2', q: 'Booking' });
  assert.deepEqual(search.nodes, []);
  assert.equal(search.semanticSearch, false);
  assert.equal(svc.previewIndex({ projectId: 'p2' }).upToDate, true);
  const again = svc.index({ projectId: 'p2' });
  assert.equal(again.nodesSeen, 0); assert.equal(again.edgesSeen, 0);
});

test('search stays literal and exposes an explicit no-semantic-search boundary', () => {
  const svc = new ContextGraphService(setup());
  svc.index({ projectId: 'p1' });
  assert.ok(svc.search({ projectId: 'p1', q: 'booking' }).nodes.length >= 3);
  const synonym = svc.search({ projectId: 'p1', q: 'reservation' });
  assert.equal(synonym.nodes.length, 0, 'no semantic expansion of the query');
  assert.equal(synonym.semanticSearch, false);
  assert.match(synonym.note, /no embeddings, vector index or semantic search/i);
  const caps = svc.capabilities();
  assert.equal(caps.semanticSearch, false); assert.equal(caps.embeddings, false); assert.equal(caps.savedViews, false);
  assert.equal(caps.incrementalIndex, true); assert.deepEqual(caps.indexModes, ['incremental', 'full']);
  assert.throws(() => svc.index({ projectId: 'p1', mode: 'smart' }), /mode/);
  assert.throws(() => svc.index({ projectId: 'missing' }), /project not found/);
  assert.throws(() => svc.previewIndex({ projectId: 'missing' }), /project not found/);
});

test('previewIndex reports pending work without writing and full mode refreshes every observed row', () => {
  const db = setup(); const svc = new ContextGraphService(db);
  svc.index({ projectId: 'p1' });
  assert.equal(svc.previewIndex({ projectId: 'p1' }).upToDate, true);
  db.prepare("UPDATE verification_findings SET title = 'Updated finding' WHERE id = 'vf1'").run();
  const preview = svc.previewIndex({ projectId: 'p1' });
  assert.equal(preview.upToDate, false);
  assert.deepEqual(preview.changes.nodes, { created: 0, updated: 1, unchanged: 8, revived: 0 });
  assert.deepEqual(preview.changes.edges, { created: 0, updated: 0, unchanged: 7, revived: 0 });
  assert.deepEqual(preview.changedSources, ['verification_findings']);
  assert.equal(svc.nodes({ projectId: 'p1', nodeType: 'verification_finding' })[0].label, 'Finding for graph', 'preview writes nothing');
  const applied = svc.index({ projectId: 'p1' });
  assert.equal(applied.changes.nodes.updated, 1);
  assert.equal(svc.nodes({ projectId: 'p1', nodeType: 'verification_finding' })[0].label, 'Updated finding');
  assert.equal(svc.previewIndex({ projectId: 'p1' }).upToDate, true);
  // 'full' restores the pre-incremental heartbeat rewrite for every observed row.
  db.prepare("UPDATE context_nodes SET last_seen_at = '2000-01-01T00:00:00.000Z' WHERE project_id='p1'").run();
  db.prepare("UPDATE context_edges SET last_seen_at = '2000-01-01T00:00:00.000Z' WHERE project_id='p1'").run();
  const full = svc.index({ projectId: 'p1', mode: 'full' });
  assert.equal(full.mode, 'full');
  assert.deepEqual(full.changes.nodes, { created: 0, updated: 9, unchanged: 0, revived: 0 });
  assert.deepEqual(full.changes.edges, { created: 0, updated: 7, unchanged: 0, revived: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM context_nodes WHERE project_id='p1' AND last_seen_at='2000-01-01T00:00:00.000Z'").get().c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM context_edges WHERE project_id='p1' AND last_seen_at='2000-01-01T00:00:00.000Z'").get().c, 0);
  assert.equal(svc.summary({ projectId: 'p1' }).nodeCount, 9);
  assert.equal(svc.summary({ projectId: 'p1' }).edgeCount, 7);
});
