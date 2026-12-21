// V5 Universal Context Graph — project-scoped nodes/edges from canonical records
// plus explicit links. Observed vs inferred relationships stay distinct.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
export const CONTEXT_RELATIONS = ['depends_on','implements','supersedes','conflicts_with','verified_by','changed_by','related_to','regressed_by','approved_by','blocked_by','assigned_to','contains','part_of'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};

export class ContextGraphService {
  constructor(db) { this.db = db; }
  #upsertNode(projectId, nodeType, sourceId, label, summary, sourceRef, metadata, at) {
    const existing = this.db.prepare('SELECT id FROM context_nodes WHERE project_id = ? AND node_type = ? AND source_id = ?').get(projectId, nodeType, sourceId);
    if (existing) {
      this.db.prepare('UPDATE context_nodes SET label=?, summary=?, source_ref=?, metadata_json=?, observed=1, stale=0, last_seen_at=? WHERE id=?')
        .run(label, summary ?? null, sourceRef ?? null, JSON.stringify(metadata ?? {}), at, existing.id);
      return existing.id;
    }
    const id = `cn_${randomUUID().slice(0, 12)}`;
    this.db.prepare(`INSERT INTO context_nodes (id,project_id,node_type,source_id,label,summary,source_ref,metadata_json,observed,stale,first_seen_at,last_seen_at)
      VALUES (?,?,?,?,?,?,?,?,1,0,?,?)`).run(id, projectId, nodeType, sourceId, label, summary ?? null, sourceRef ?? null, JSON.stringify(metadata ?? {}), at, at);
    return id;
  }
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
  index({ projectId } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const at = now(); const seenNodes = new Set(); const seenEdges = new Set();
    const node = (type, sourceId, label, summary, sourceRef, metadata = {}) => { const id = this.#upsertNode(projectId, type, sourceId, label, summary, sourceRef, metadata, at); seenNodes.add(id); return id; };
    const edge = (from, to, relation, evidence = null, sourceRef = 'context-graph:index') => { if (!from || !to) return null; const id = this.#upsertEdge(projectId, from, to, relation, 'observed', 1, evidence, sourceRef, at); seenEdges.add(id); return id; };
    const prompts = new Map();
    for (const p of this.db.prepare('SELECT id, title, prompt_text, status, mode, priority FROM prompt_runs WHERE project_id = ?').all(projectId)) {
      const id = node('prompt', p.id, p.title?.trim() || p.prompt_text.trim().slice(0, 90), p.prompt_text.slice(0, 1000), `prompt:${p.id}`, { status: p.status, mode: p.mode ?? null, priority: p.priority });
      prompts.set(p.id, id);
    }
    for (const c of this.db.prepare('SELECT id, prompt_id, criterion, status, scope_state FROM acceptance_criteria WHERE project_id = ?').all(projectId)) {
      const id = node('acceptance_criterion', c.id, c.criterion.slice(0, 160), `status: ${c.status}`, `acceptance_criterion:${c.id}`, { promptId: c.prompt_id, status: c.status, scopeState: c.scope_state });
      edge(prompts.get(c.prompt_id), id, 'contains', `acceptance criterion ${c.id} belongs to prompt ${c.prompt_id}`);
    }
    const requirements = new Map();
    for (const r of this.db.prepare('SELECT id, prompt_id, project_id, requirement_key, wording, status FROM prompt_requirements WHERE project_id = ?').all(projectId)) {
      const id = node('requirement', r.id, `${r.requirement_key}: ${r.wording.slice(0, 140)}`, r.wording, `prompt_requirement:${r.id}`, { promptId: r.prompt_id, status: r.status, key: r.requirement_key });
      requirements.set(r.id, id);
      edge(prompts.get(r.prompt_id), id, 'contains', `requirement ${r.requirement_key} belongs to prompt ${r.prompt_id}`);
    }
    const runs = new Map(); const findings = new Map();
    for (const v of this.db.prepare('SELECT id, prompt_id, title, status, reviewer FROM verification_runs WHERE project_id = ?').all(projectId)) {
      const id = node('verification_run', v.id, v.title || `Verification ${v.id}`, `status: ${v.status}`, `verification_run:${v.id}`, { promptId: v.prompt_id ?? null, status: v.status, reviewer: v.reviewer ?? null });
      runs.set(v.id, id);
      if (v.prompt_id && prompts.has(v.prompt_id)) edge(prompts.get(v.prompt_id), id, 'verified_by', `verification run ${v.id} references prompt ${v.prompt_id}`);
    }
    for (const f of this.db.prepare('SELECT f.id, f.run_id, f.title, f.status, f.severity FROM verification_findings f JOIN verification_runs r ON r.id = f.run_id WHERE r.project_id = ?').all(projectId)) {
      const id = node('verification_finding', f.id, f.title, `severity ${f.severity} · status ${f.status}`, `verification_finding:${f.id}`, { runId: f.run_id, status: f.status, severity: f.severity });
      findings.set(f.id, id);
      edge(runs.get(f.run_id), id, 'contains', `finding ${f.id} belongs to run ${f.run_id}`);
    }
    const missions = new Map();
    for (const o of this.db.prepare('SELECT id, title, status, mission_status, business_justification, autonomy_level FROM objectives WHERE project_id = ?').all(projectId)) {
      const id = node('mission', o.id, o.title, o.business_justification ?? '', `objective:${o.id}`, { status: o.status, missionStatus: o.mission_status, autonomyLevel: o.autonomy_level });
      missions.set(o.id, id);
    }
    const specNodes = new Map();
    for (const sp of this.db.prepare('SELECT id, title, idea, status, mission_id FROM specifications WHERE project_id = ?').all(projectId)) {
      const id = node('specification', sp.id, sp.title, sp.idea.slice(0, 500), `specification:${sp.id}`, { status: sp.status, missionId: sp.mission_id ?? null });
      specNodes.set(sp.id, id);
      if (sp.mission_id && missions.has(sp.mission_id)) edge(id, missions.get(sp.mission_id), 'implements', `specification ${sp.id} linked to mission ${sp.mission_id}`);
    }
    for (const r of this.db.prepare('SELECT r.id, r.spec_id, r.requirement_key, r.wording, r.classification FROM spec_requirements r JOIN specifications s ON s.id = r.spec_id WHERE s.project_id = ?').all(projectId)) {
      const id = node('spec_requirement', r.id, `${r.requirement_key}: ${r.wording.slice(0, 140)}`, `classification: ${r.classification}`, `spec_requirement:${r.id}`, { specId: r.spec_id, classification: r.classification, key: r.requirement_key });
      edge(specNodes.get(r.spec_id), id, 'contains', `specification requirement ${r.requirement_key}`);
    }
    for (const cap of this.db.prepare('SELECT id, name, feature_key, business_outcome, requirement_ids_json FROM reality_capabilities WHERE project_id = ?').all(projectId)) {
      const id = node('capability', cap.id, cap.name, cap.business_outcome ?? cap.feature_key, `reality_capability:${cap.id}`, { featureKey: cap.feature_key });
      for (const reqId of parse(cap.requirement_ids_json, [])) if (requirements.has(reqId)) edge(id, requirements.get(reqId), 'depends_on', `capability ${cap.id} references requirement ${reqId}`);
    }
    // Mark observed records that disappeared from canonical stores as stale; inferred/manual links are untouched.
    let staleNodes = 0, staleEdges = 0;
    for (const n of this.db.prepare('SELECT id FROM context_nodes WHERE project_id = ? AND observed = 1 AND stale = 0').all(projectId)) {
      if (!seenNodes.has(n.id)) { this.db.prepare('UPDATE context_nodes SET stale = 1 WHERE id = ?').run(n.id); staleNodes++; }
    }
    for (const e of this.db.prepare('SELECT id FROM context_edges WHERE project_id = ? AND provenance = \'observed\' AND stale = 0').all(projectId)) {
      if (!seenEdges.has(e.id)) { this.db.prepare('UPDATE context_edges SET stale = 1 WHERE id = ?').run(e.id); staleEdges++; }
    }
    return { projectId, indexedAt: at, nodesSeen: seenNodes.size, edgesSeen: seenEdges.size, staleNodes, staleEdges, summary: this.summary({ projectId }) };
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
    return { projectId, query, nodes: this.nodes({ projectId, query }), note: 'Literal label/summary/source matching; not semantic search.' };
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
