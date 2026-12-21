// V5 Universal Context Graph — project-scoped nodes/edges from canonical records
// plus explicit links. Observed vs inferred relationships stay distinct.
//
// Incremental indexing: every canonical record is fingerprinted from the exact
// content it contributes to the graph. A re-index reads the canonical records
// but only writes nodes/edges that are new, whose observed content changed, or
// that return after being stale. Observed rows that disappeared from canonical
// stores are flagged stale (never deleted); inferred links are never touched.
import { createHash, randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
export const CONTEXT_RELATIONS = ['depends_on','implements','supersedes','conflicts_with','verified_by','changed_by','related_to','regressed_by','approved_by','blocked_by','assigned_to','contains','part_of'];
export const CONTEXT_INDEX_MODES = ['incremental', 'full'];
export const CONTEXT_SEARCH_BOUNDARY = 'Literal case-insensitive substring matching over node labels, summaries and source ids only; no embeddings, vector index or semantic search.';
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};

// Canonical source tables read by index(); the order is also the result key order.
const CANONICAL_SOURCES = ['prompt_runs','acceptance_criteria','prompt_requirements','verification_runs','verification_findings','objectives','specifications','spec_requirements','reality_capabilities'];
const SOURCE_BY_NODE_TYPE = {
  prompt: 'prompt_runs',
  acceptance_criterion: 'acceptance_criteria',
  requirement: 'prompt_requirements',
  verification_run: 'verification_runs',
  verification_finding: 'verification_findings',
  mission: 'objectives',
  specification: 'specifications',
  spec_requirement: 'spec_requirements',
  capability: 'reality_capabilities',
};

// Stable JSON so object key order never changes a fingerprint.
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}
const contentFingerprint = (value) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const nodeIdentity = (nodeType, sourceId) => `${nodeType}\u0000${sourceId}`;
const edgeIdentity = (fromNodeId, toNodeId, relation, provenance) => [fromNodeId, toNodeId, relation, provenance].join('\u0000');

// Fingerprints cover observed content only — never timestamps — so unchanged
// rows (including rows written before incremental indexing existed) match.
function storedNodeFingerprint(row) {
  return contentFingerprint({
    nodeType: row.node_type, sourceId: row.source_id, label: row.label, summary: row.summary ?? null,
    sourceRef: row.source_ref ?? null, metadata: parse(row.metadata_json, {}),
    observed: Boolean(row.observed), stale: Boolean(row.stale),
  });
}
function storedEdgeFingerprint(row) {
  return contentFingerprint({
    fromNodeId: row.from_node_id, toNodeId: row.to_node_id, relation: row.relation, provenance: row.provenance,
    confidence: row.confidence, evidence: row.evidence ?? null, sourceRef: row.source_ref ?? null, stale: Boolean(row.stale),
  });
}
const emptySourceStats = () => ({ scanned: 0, created: 0, updated: 0, unchanged: 0, stale: 0, edges: { created: 0, updated: 0, unchanged: 0 } });
const emptyChangeCounts = () => ({ nodes: { created: 0, updated: 0, unchanged: 0, revived: 0 }, edges: { created: 0, updated: 0, unchanged: 0, revived: 0 } });

export class ContextGraphService {
  constructor(db) { this.db = db; }
  #upsertEdge(projectId, fromNodeId, toNodeId, relation, provenance, confidence, evidence, sourceRef, at, verifiedAt = null) {
    const existing = this.db.prepare('SELECT id FROM context_edges WHERE project_id=? AND from_node_id=? AND to_node_id=? AND relation=? AND provenance=?').get(projectId, fromNodeId, toNodeId, relation, provenance);
    if (existing) {
      this.db.prepare('UPDATE context_edges SET confidence=?, evidence=?, source_ref=?, stale=0, last_seen_at=?, verified_at=COALESCE(?, verified_at) WHERE id=?')
        .run(confidence, evidence ?? null, sourceRef ?? null, at, verifiedAt, existing.id);
      return existing.id;
    }
    const id = `ce_${randomUUID().slice(0, 12)}`;
    this.db.prepare(`INSERT INTO context_edges (id,project_id,from_node_id,to_node_id,relation,provenance,confidence,evidence,source_ref,stale,first_seen_at,last_seen_at,verified_at)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?)`).run(id, projectId, fromNodeId, toNodeId, relation, provenance, confidence, evidence ?? null, sourceRef ?? null, at, at, verifiedAt);
    return id;
  }
  #assertProject(projectId) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
  }
  #assertMode(mode) {
    if (!CONTEXT_INDEX_MODES.includes(mode)) throw new Error(`mode must be one of: ${CONTEXT_INDEX_MODES.join(', ')}`);
  }
  // Run synchronously in one transaction unless the caller already owns one.
  #atomically(work) {
    if (this.db.isTransaction === true) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; } catch (error) { try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ } throw error; }
  }
  // Read-only diff: which nodes/edges would be written or marked stale. No writes.
  #plan(projectId, mode) {
    const full = mode === 'full';
    const nodeRows = this.db.prepare('SELECT id, node_type, source_id, label, summary, source_ref, metadata_json, observed, stale FROM context_nodes WHERE project_id = ?').all(projectId);
    const existingNodes = new Map();
    for (const row of nodeRows) existingNodes.set(nodeIdentity(row.node_type, row.source_id), row);
    const edgeRows = this.db.prepare('SELECT id, from_node_id, to_node_id, relation, provenance, confidence, evidence, source_ref, stale FROM context_edges WHERE project_id = ?').all(projectId);
    const existingEdges = new Map();
    for (const row of edgeRows) existingEdges.set(edgeIdentity(row.from_node_id, row.to_node_id, row.relation, row.provenance), row);

    const sources = Object.fromEntries(CANONICAL_SOURCES.map((source) => [source, emptySourceStats()]));
    const nodes = new Map(); const edges = new Map();

    const addNode = (source, nodeType, sourceId, label, summary, sourceRef, metadata = {}) => {
      sources[source].scanned++;
      const key = nodeIdentity(nodeType, sourceId);
      if (nodes.has(key)) return nodes.get(key);
      const existing = existingNodes.get(key) ?? null;
      const desired = { nodeType, sourceId, label, summary: summary ?? null, sourceRef: sourceRef ?? null, metadata: metadata ?? {} };
      const draft = {
        key, id: existing?.id ?? `cn_${randomUUID().slice(0, 12)}`, ...desired, existing,
        fingerprint: contentFingerprint({ ...desired, observed: true, stale: false }),
        status: 'unchanged', revived: false,
      };
      if (!existing) draft.status = 'created';
      else if (full || storedNodeFingerprint(existing) !== draft.fingerprint) draft.status = 'updated';
      draft.revived = Boolean(existing && existing.stale);
      nodes.set(key, draft); sources[source][draft.status]++;
      return draft;
    };
    const addEdge = (source, from, to, relation, evidence = null) => {
      if (!from || !to) return null;
      const key = edgeIdentity(from.id, to.id, relation, 'observed');
      if (edges.has(key)) return edges.get(key);
      const existing = existingEdges.get(key) ?? null;
      const desired = { fromNodeId: from.id, toNodeId: to.id, relation, provenance: 'observed', confidence: 1, evidence: evidence ?? null, sourceRef: 'context-graph:index' };
      const draft = {
        key, id: existing?.id ?? `ce_${randomUUID().slice(0, 12)}`, ...desired, existing,
        fingerprint: contentFingerprint({ ...desired, stale: false }),
        status: 'unchanged', revived: false,
      };
      if (!existing) draft.status = 'created';
      else if (full || storedEdgeFingerprint(existing) !== draft.fingerprint) draft.status = 'updated';
      draft.revived = Boolean(existing && existing.stale);
      edges.set(key, draft); sources[source].edges[draft.status]++;
      return draft;
    };

    const prompts = new Map();
    for (const p of this.db.prepare('SELECT id, title, prompt_text, status, mode, priority FROM prompt_runs WHERE project_id = ?').all(projectId)) {
      prompts.set(p.id, addNode('prompt_runs', 'prompt', p.id, p.title?.trim() || p.prompt_text.trim().slice(0, 90), p.prompt_text.slice(0, 1000), `prompt:${p.id}`, { status: p.status, mode: p.mode ?? null, priority: p.priority }));
    }
    for (const c of this.db.prepare('SELECT id, prompt_id, criterion, status, scope_state FROM acceptance_criteria WHERE project_id = ?').all(projectId)) {
      const n = addNode('acceptance_criteria', 'acceptance_criterion', c.id, c.criterion.slice(0, 160), `status: ${c.status}`, `acceptance_criterion:${c.id}`, { promptId: c.prompt_id, status: c.status, scopeState: c.scope_state });
      addEdge('acceptance_criteria', prompts.get(c.prompt_id), n, 'contains', `acceptance criterion ${c.id} belongs to prompt ${c.prompt_id}`);
    }
    const requirements = new Map();
    for (const r of this.db.prepare('SELECT id, prompt_id, project_id, requirement_key, wording, status FROM prompt_requirements WHERE project_id = ?').all(projectId)) {
      const n = addNode('prompt_requirements', 'requirement', r.id, `${r.requirement_key}: ${r.wording.slice(0, 140)}`, r.wording, `prompt_requirement:${r.id}`, { promptId: r.prompt_id, status: r.status, key: r.requirement_key });
      requirements.set(r.id, n);
      addEdge('prompt_requirements', prompts.get(r.prompt_id), n, 'contains', `requirement ${r.requirement_key} belongs to prompt ${r.prompt_id}`);
    }
    const runs = new Map();
    for (const v of this.db.prepare('SELECT id, prompt_id, title, status, reviewer FROM verification_runs WHERE project_id = ?').all(projectId)) {
      const n = addNode('verification_runs', 'verification_run', v.id, v.title || `Verification ${v.id}`, `status: ${v.status}`, `verification_run:${v.id}`, { promptId: v.prompt_id ?? null, status: v.status, reviewer: v.reviewer ?? null });
      runs.set(v.id, n);
      if (v.prompt_id && prompts.has(v.prompt_id)) addEdge('verification_runs', prompts.get(v.prompt_id), n, 'verified_by', `verification run ${v.id} references prompt ${v.prompt_id}`);
    }
    for (const f of this.db.prepare('SELECT f.id, f.run_id, f.title, f.status, f.severity FROM verification_findings f JOIN verification_runs r ON r.id = f.run_id WHERE r.project_id = ?').all(projectId)) {
      const n = addNode('verification_findings', 'verification_finding', f.id, f.title, `severity ${f.severity} · status ${f.status}`, `verification_finding:${f.id}`, { runId: f.run_id, status: f.status, severity: f.severity });
      addEdge('verification_findings', runs.get(f.run_id), n, 'contains', `finding ${f.id} belongs to run ${f.run_id}`);
    }
    const missions = new Map();
    for (const o of this.db.prepare('SELECT id, title, status, mission_status, business_justification, autonomy_level FROM objectives WHERE project_id = ?').all(projectId)) {
      missions.set(o.id, addNode('objectives', 'mission', o.id, o.title, o.business_justification ?? '', `objective:${o.id}`, { status: o.status, missionStatus: o.mission_status, autonomyLevel: o.autonomy_level }));
    }
    const specNodes = new Map();
    for (const sp of this.db.prepare('SELECT id, title, idea, status, mission_id FROM specifications WHERE project_id = ?').all(projectId)) {
      const n = addNode('specifications', 'specification', sp.id, sp.title, sp.idea.slice(0, 500), `specification:${sp.id}`, { status: sp.status, missionId: sp.mission_id ?? null });
      specNodes.set(sp.id, n);
      if (sp.mission_id && missions.has(sp.mission_id)) addEdge('specifications', n, missions.get(sp.mission_id), 'implements', `specification ${sp.id} linked to mission ${sp.mission_id}`);
    }
    for (const r of this.db.prepare('SELECT r.id, r.spec_id, r.requirement_key, r.wording, r.classification FROM spec_requirements r JOIN specifications s ON s.id = r.spec_id WHERE s.project_id = ?').all(projectId)) {
      const n = addNode('spec_requirements', 'spec_requirement', r.id, `${r.requirement_key}: ${r.wording.slice(0, 140)}`, `classification: ${r.classification}`, `spec_requirement:${r.id}`, { specId: r.spec_id, classification: r.classification, key: r.requirement_key });
      addEdge('spec_requirements', specNodes.get(r.spec_id), n, 'contains', `specification requirement ${r.requirement_key}`);
    }
    for (const cap of this.db.prepare('SELECT id, name, feature_key, business_outcome, requirement_ids_json FROM reality_capabilities WHERE project_id = ?').all(projectId)) {
      const n = addNode('reality_capabilities', 'capability', cap.id, cap.name, cap.business_outcome ?? cap.feature_key, `reality_capability:${cap.id}`, { featureKey: cap.feature_key });
      for (const reqId of parse(cap.requirement_ids_json, [])) if (requirements.has(reqId)) addEdge('reality_capabilities', n, requirements.get(reqId), 'depends_on', `capability ${cap.id} references requirement ${reqId}`);
    }

    // Observed rows that are not in the current canonical snapshot become
    // stale; inferred/manual links are never touched by indexing.
    const staleNodeIds = [];
    for (const row of nodeRows) {
      if (!row.observed || row.stale) continue;
      if (nodes.has(nodeIdentity(row.node_type, row.source_id))) continue;
      staleNodeIds.push(row.id);
      const source = SOURCE_BY_NODE_TYPE[row.node_type];
      if (source) sources[source].stale++;
    }
    const staleEdgeIds = [];
    for (const row of edgeRows) {
      if (row.provenance !== 'observed' || row.stale) continue;
      if (edges.has(edgeIdentity(row.from_node_id, row.to_node_id, row.relation, row.provenance))) continue;
      staleEdgeIds.push(row.id);
    }

    const changes = emptyChangeCounts();
    for (const n of nodes.values()) { changes.nodes[n.status]++; if (n.revived) changes.nodes.revived++; }
    for (const e of edges.values()) { changes.edges[e.status]++; if (e.revived) changes.edges.revived++; }
    const changedSources = CANONICAL_SOURCES.filter((source) => {
      const s = sources[source];
      return s.created + s.updated + s.stale + s.edges.created + s.edges.updated > 0;
    });
    return { nodes, edges, sources, changes, changedSources, staleNodeIds, staleEdgeIds };
  }
  #apply(projectId, plan, at) {
    const insertNode = this.db.prepare(`INSERT INTO context_nodes (id,project_id,node_type,source_id,label,summary,source_ref,metadata_json,observed,stale,first_seen_at,last_seen_at)
      VALUES (?,?,?,?,?,?,?,?,1,0,?,?)`);
    const updateNode = this.db.prepare('UPDATE context_nodes SET label=?, summary=?, source_ref=?, metadata_json=?, observed=1, stale=0, last_seen_at=? WHERE id=?');
    const insertEdge = this.db.prepare(`INSERT INTO context_edges (id,project_id,from_node_id,to_node_id,relation,provenance,confidence,evidence,source_ref,stale,first_seen_at,last_seen_at,verified_at)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,?,NULL)`);
    const updateEdge = this.db.prepare('UPDATE context_edges SET confidence=?, evidence=?, source_ref=?, stale=0, last_seen_at=? WHERE id=?');
    for (const n of plan.nodes.values()) {
      if (n.status === 'created') insertNode.run(n.id, projectId, n.nodeType, n.sourceId, n.label, n.summary, n.sourceRef, JSON.stringify(n.metadata), at, at);
      else if (n.status === 'updated') updateNode.run(n.label, n.summary, n.sourceRef, JSON.stringify(n.metadata), at, n.id);
    }
    for (const e of plan.edges.values()) {
      if (e.status === 'created') insertEdge.run(e.id, projectId, e.fromNodeId, e.toNodeId, e.relation, e.provenance, e.confidence, e.evidence, e.sourceRef, at, at);
      else if (e.status === 'updated') updateEdge.run(e.confidence, e.evidence, e.sourceRef, at, e.id);
    }
    const markNodeStale = this.db.prepare('UPDATE context_nodes SET stale = 1 WHERE id = ?');
    for (const id of plan.staleNodeIds) markNodeStale.run(id);
    const markEdgeStale = this.db.prepare('UPDATE context_edges SET stale = 1 WHERE id = ?');
    for (const id of plan.staleEdgeIds) markEdgeStale.run(id);
  }
  index({ projectId, mode = 'incremental' } = {}) {
    this.#assertProject(projectId); this.#assertMode(mode);
    const at = now();
    return this.#atomically(() => {
      const plan = this.#plan(projectId, mode);
      this.#apply(projectId, plan, at);
      return {
        projectId, mode, indexedAt: at,
        nodesSeen: plan.nodes.size, edgesSeen: plan.edges.size,
        staleNodes: plan.staleNodeIds.length, staleEdges: plan.staleEdgeIds.length,
        changes: plan.changes, sources: plan.sources, changedSources: plan.changedSources,
        summary: this.summary({ projectId }),
      };
    });
  }
  // Read-only preview of what index({ projectId, mode }) would change right now.
  previewIndex({ projectId, mode = 'incremental' } = {}) {
    this.#assertProject(projectId); this.#assertMode(mode);
    const plan = this.#plan(projectId, mode);
    const pending = plan.changes.nodes.created + plan.changes.nodes.updated + plan.changes.edges.created + plan.changes.edges.updated + plan.staleNodeIds.length + plan.staleEdgeIds.length;
    return {
      projectId, mode, upToDate: pending === 0,
      nodesSeen: plan.nodes.size, edgesSeen: plan.edges.size,
      staleNodes: plan.staleNodeIds.length, staleEdges: plan.staleEdgeIds.length,
      changes: plan.changes, sources: plan.sources, changedSources: plan.changedSources,
      summary: this.summary({ projectId }),
    };
  }
  // Explicit capability boundary: literal search and incremental indexing only.
  capabilities() {
    return {
      incrementalIndex: true, indexModes: [...CONTEXT_INDEX_MODES], staleDetection: true,
      semanticSearch: false, embeddings: false, savedViews: false,
      note: CONTEXT_SEARCH_BOUNDARY,
    };
  }
  #nodeView(row) {
    return { id: row.id, projectId: row.project_id, nodeType: row.node_type, sourceId: row.source_id, label: row.label, summary: row.summary ?? null, sourceRef: row.source_ref ?? null, metadata: parse(row.metadata_json, {}), observed: Boolean(row.observed), stale: Boolean(row.stale), firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at };
  }
  #edgeView(row) {
    return { id: row.id, projectId: row.project_id, fromNodeId: row.from_node_id, toNodeId: row.to_node_id, relation: row.relation, provenance: row.provenance, confidence: row.confidence, evidence: row.evidence ?? null, sourceRef: row.source_ref ?? null, stale: Boolean(row.stale), firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at, verifiedAt: row.verified_at ?? null, ...(row.from_label !== undefined ? { fromLabel: row.from_label, toLabel: row.to_label } : {}) };
  }
  nodes({ projectId, nodeType = null, query = null, includeStale = false } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    let sql = 'SELECT * FROM context_nodes WHERE project_id = ?'; const args = [projectId];
    if (!includeStale) sql += ' AND stale = 0';
    if (nodeType) { sql += ' AND node_type = ?'; args.push(nodeType); }
    if (query) { sql += ' AND (lower(label) LIKE ? OR lower(summary) LIKE ? OR lower(source_id) LIKE ?)'; const q = `%${String(query).toLowerCase()}%`; args.push(q, q, q); }
    sql += ' ORDER BY node_type ASC, label ASC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#nodeView(r));
  }
  node(id) { const row = this.db.prepare('SELECT * FROM context_nodes WHERE id = ?').get(id); return row ? this.#nodeView(row) : null; }
  edges({ projectId, fromNodeId = null, toNodeId = null, relation = null, provenance = null, includeStale = false } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    let sql = `SELECT e.*, fn.label AS from_label, tn.label AS to_label FROM context_edges e JOIN context_nodes fn ON fn.id = e.from_node_id JOIN context_nodes tn ON tn.id = e.to_node_id WHERE e.project_id = ?`;
    const args = [projectId];
    if (!includeStale) sql += ' AND e.stale = 0';
    if (fromNodeId) { sql += ' AND e.from_node_id = ?'; args.push(fromNodeId); }
    if (toNodeId) { sql += ' AND e.to_node_id = ?'; args.push(toNodeId); }
    if (relation) { sql += ' AND e.relation = ?'; args.push(relation); }
    if (provenance) { sql += ' AND e.provenance = ?'; args.push(provenance); }
    sql += ' ORDER BY e.provenance DESC, e.relation ASC LIMIT 1000';
    return this.db.prepare(sql).all(...args).map((r) => this.#edgeView(r));
  }
  link({ projectId, fromNodeId, toNodeId, relation, provenance = 'inferred', confidence = 0.7, evidence = null, sourceRef = null } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (!CONTEXT_RELATIONS.includes(relation)) throw new Error('invalid context relation');
    if (!['observed','inferred'].includes(provenance)) throw new Error('provenance must be observed or inferred');
    const from = this.node(fromNodeId); const to = this.node(toNodeId);
    if (!from || from.projectId !== projectId || !to || to.projectId !== projectId) throw new Error('both nodes must exist in the explicit project');
    if (from.stale || to.stale) throw new Error('cannot link a stale node; re-index or refresh first');
    if (!Number.isFinite(Number(confidence)) || Number(confidence) < 0 || Number(confidence) > 1) throw new Error('confidence must be between 0 and 1');
    const ev = text(evidence, 'evidence', 4000);
    if (provenance === 'inferred' && !ev) throw new Error('inferred links require evidence');
    const at = now(); const id = this.#upsertEdge(projectId, fromNodeId, toNodeId, relation, provenance, Number(confidence), ev, text(sourceRef, 'sourceRef', 1000), at, provenance === 'observed' ? at : null);
    return this.edges({ projectId }).find((e) => e.id === id) ?? this.#edgeView(this.db.prepare('SELECT * FROM context_edges WHERE id = ?').get(id));
  }
  impact({ projectId, nodeId, depth = 2 } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const d = Number(depth); if (!Number.isInteger(d) || d < 1 || d > 4) throw new Error('depth must be an integer between 1 and 4');
    const rootRow = this.db.prepare('SELECT * FROM context_nodes WHERE id = ? AND project_id = ?').get(nodeId, projectId);
    if (!rootRow) throw new Error('node not found in the explicit project');
    const allEdges = this.edges({ projectId });
    const adj = new Map(); for (const e of allEdges) {
      if (!adj.has(e.fromNodeId)) adj.set(e.fromNodeId, []); if (!adj.has(e.toNodeId)) adj.set(e.toNodeId, []);
      adj.get(e.fromNodeId).push({ edge: e, other: e.toNodeId, direction: 'out' });
      adj.get(e.toNodeId).push({ edge: e, other: e.fromNodeId, direction: 'in' });
    }
    const visited = new Set([nodeId]); const queue = [{ id: nodeId, depth: 0 }]; const parents = new Map(); const affectedIds = []; const usedEdges = new Set();
    while (queue.length) {
      const cur = queue.shift(); if (cur.depth >= d) continue;
      for (const step of adj.get(cur.id) ?? []) {
        usedEdges.add(step.edge.id);
        if (!visited.has(step.other)) { visited.add(step.other); parents.set(step.other, { from: cur.id, relation: step.edge.relation, edgeId: step.edge.id, provenance: step.edge.provenance, confidence: step.edge.confidence }); affectedIds.push(step.other); queue.push({ id: step.other, depth: cur.depth + 1 }); }
      }
    }
    const affected = affectedIds.map((id) => { const n = this.node(id); return n ? { ...n, via: parents.get(id) } : null; }).filter(Boolean);
    const edges = allEdges.filter((e) => usedEdges.has(e.id));
    return { projectId, nodeId, depth: d, root: this.#nodeView(rootRow), affectedNodes: affected, edges, provenanceSummary: { observed: edges.filter((e) => e.provenance === 'observed').length, inferred: edges.filter((e) => e.provenance === 'inferred').length }, excludedStaleEdges: this.db.prepare('SELECT COUNT(*) c FROM context_edges WHERE project_id = ? AND stale = 1').get(projectId).c, note: 'Observed links are derived from canonical records; inferred links are explicit, evidence-bearing hypotheses and not proven dependencies.' };
  }
  search({ projectId, q } = {}) {
    const query = text(q, 'query', 200, true);
    return { projectId, query, nodes: this.nodes({ projectId, query }), note: CONTEXT_SEARCH_BOUNDARY, semanticSearch: false };
  }
  summary({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const nodes = this.db.prepare('SELECT node_type, COUNT(*) c, SUM(stale) stale FROM context_nodes WHERE project_id = ? GROUP BY node_type').all(projectId);
    const edges = this.db.prepare('SELECT relation, provenance, COUNT(*) c, SUM(stale) stale FROM context_edges WHERE project_id = ? GROUP BY relation, provenance').all(projectId);
    const byType = {}; let staleNodes = 0; for (const n of nodes) { byType[n.node_type] = n.c; staleNodes += n.stale ?? 0; }
    const byRelation = {}; let staleEdges = 0; for (const e of edges) { byRelation[e.relation] = (byRelation[e.relation] ?? 0) + e.c; staleEdges += e.stale ?? 0; }
    return { projectId, nodeCount: nodes.reduce((n, r) => n + r.c, 0), edgeCount: edges.reduce((n, r) => n + r.c, 0), staleNodes, staleEdges, byType, byRelation, lastIndexedAt: this.db.prepare('SELECT MAX(last_seen_at) t FROM context_nodes WHERE project_id = ? AND observed = 1').get(projectId).t ?? null };
  }
}
