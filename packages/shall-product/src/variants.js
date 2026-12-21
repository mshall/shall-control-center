// V5 Parallel Implementation Variants — isolated candidates and measured
// side-by-side comparison. Selection is recorded; merging is never automatic.
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const VARIANT_TYPES = ['ui_design','architecture_design','code_implementation','performance_optimization','product_workflow','documentation','business_proposal'];
export const VARIANT_METRICS = { visual_quality: true, usability: true, accessibility: true, functional_correctness: true, acceptance_criteria: true, performance: true, maintainability: true, component_reuse: true, test_coverage: true, implementation_complexity: false, incremental_cost: false, execution_time: false };
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';

export class VariantService {
  constructor(db) { this.db = db; }
  #groupRow(id) { return this.db.prepare('SELECT * FROM variant_groups WHERE id = ?').get(id) ?? null; }
  #variantRows(groupId) { return this.db.prepare('SELECT * FROM variants WHERE group_id = ? ORDER BY created_at ASC, rowid ASC').all(groupId); }
  #measurements(variantId) {
    return this.db.prepare('SELECT * FROM variant_measurements WHERE variant_id = ? ORDER BY metric ASC').all(variantId).map((m) => ({
      id: m.id, variantId: m.variant_id, metric: m.metric, value: m.value, unit: m.unit ?? null,
      higherIsBetter: Boolean(m.higher_is_better), subjective: Boolean(m.subjective), evidence: m.evidence,
      measuredAt: m.measured_at ?? null, createdAt: m.created_at,
    }));
  }
  #decisionView(d) {
    return { id: d.id, groupId: d.group_id, variantId: d.variant_id ?? null, action: d.action, reason: d.reason, actor: d.actor, createdAt: d.created_at };
  }
  #view(row) {
    if (!row) return null;
    const variants = this.#variantRows(row.id).map((v) => ({
      id: v.id, groupId: v.group_id, projectId: v.project_id, label: v.label, agentName: v.agent_name ?? null, providerName: v.provider_name ?? null,
      worktreeId: v.worktree_id ?? null, branch: v.branch ?? null, commitRef: v.commit_ref ?? null, previewUrl: v.preview_url ?? null,
      notes: v.notes ?? null, status: v.status, measurements: this.#measurements(v.id), createdAt: v.created_at, updatedAt: v.updated_at,
    }));
    return {
      id: row.id, projectId: row.project_id, title: row.title, objective: row.objective, variantType: row.variant_type,
      status: row.status, selectedVariantId: row.selected_variant_id ?? null, createdBy: row.created_by,
      variants, decisions: this.decisions(row.id), createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  createGroup({ projectId, title, objective, variantType = 'code_implementation', createdBy = 'owner' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (!VARIANT_TYPES.includes(variantType)) throw new Error('invalid variant type');
    const id = `vg_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO variant_groups (id,project_id,title,objective,variant_type,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, projectId, text(title, 'title', 240, true), text(objective, 'objective', 8000, true), variantType, createdBy || 'owner', at, at);
    return this.getGroup(id);
  }
  getGroup(id) { return this.#view(this.#groupRow(id)); }
  listGroups({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM variant_groups WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY updated_at DESC LIMIT 200';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  addVariant(groupId, { label, agentName = null, providerName = null, worktreeId = null, branch = null, commitRef = null, previewUrl = null, notes = null } = {}) {
    const group = this.#groupRow(groupId); if (!group) throw new Error('variant group not found');
    if (['selected','archived'].includes(group.status)) throw new Error(`variant group is ${group.status}; new variants cannot be added`);
    const safeLabel = text(label, 'label', 120, true);
    let worktree = null;
    if (worktreeId) {
      worktree = this.db.prepare('SELECT w.id, w.state, w.branch, r.project_id FROM worktrees w JOIN repositories r ON r.id = w.repository_id WHERE w.id = ?').get(worktreeId);
      if (!worktree || worktree.project_id !== group.project_id) throw new Error('worktree not found in the explicit project');
      if (worktree.state !== 'active') throw new Error(`worktree is ${worktree.state}; an isolated active worktree is required`);
    }
    const id = `var_${randomUUID().slice(0, 12)}`; const at = now();
    try {
      this.db.prepare('INSERT INTO variants (id,group_id,project_id,label,agent_name,provider_name,worktree_id,branch,commit_ref,preview_url,notes,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, groupId, group.project_id, safeLabel, text(agentName, 'agentName', 160), text(providerName, 'providerName', 160), worktreeId, text(branch ?? worktree?.branch, 'branch', 240), text(commitRef, 'commitRef', 200), text(previewUrl, 'previewUrl', 2000), text(notes, 'notes', 4000), 'proposed', at, at);
    } catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('variant label already exists in this group'); throw error; }
    this.db.prepare('UPDATE variant_groups SET updated_at=? WHERE id=?').run(at, groupId);
    return this.getGroup(groupId);
  }
  #variantRow(id) { return this.db.prepare('SELECT * FROM variants WHERE id = ?').get(id) ?? null; }
  recordMeasurement(variantId, { metric, value, unit = null, higherIsBetter = undefined, subjective = false, evidence, measuredAt = null } = {}) {
    const variant = this.#variantRow(variantId); if (!variant) throw new Error('variant not found');
    const group = this.#groupRow(variant.group_id);
    if (['selected','archived'].includes(group.status)) throw new Error(`variant group is ${group.status}; measurements cannot be changed`);
    if (!Object.keys(VARIANT_METRICS).includes(metric)) throw new Error('invalid variant metric');
    const val = Number(value); if (!Number.isFinite(val)) throw new Error('value must be a number');
    const ev = text(evidence, 'evidence', 8000, true);
    const higher = higherIsBetter === undefined ? VARIANT_METRICS[metric] : bool(higherIsBetter);
    let measured = null; if (measuredAt != null) { const ms = Date.parse(measuredAt); if (!Number.isFinite(ms)) throw new Error('measuredAt must be an ISO timestamp'); measured = new Date(ms).toISOString(); }
    const at = now(); const existing = this.db.prepare('SELECT id FROM variant_measurements WHERE variant_id = ? AND metric = ?').get(variantId, metric);
    if (existing) this.db.prepare('UPDATE variant_measurements SET value=?, unit=?, higher_is_better=?, subjective=?, evidence=?, measured_at=? WHERE id=?').run(val, text(unit, 'unit', 60), higher ? 1 : 0, bool(subjective) ? 1 : 0, ev, measured, existing.id);
    else this.db.prepare('INSERT INTO variant_measurements (id,variant_id,metric,value,unit,higher_is_better,subjective,evidence,measured_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(`vm_${randomUUID().slice(0, 12)}`, variantId, metric, val, text(unit, 'unit', 60), higher ? 1 : 0, bool(subjective) ? 1 : 0, ev, measured, at);
    this.db.prepare('UPDATE variants SET updated_at=? WHERE id=?').run(at, variantId);
    this.db.prepare('UPDATE variant_groups SET updated_at=? WHERE id=?').run(at, group.id);
    return this.getGroup(group.id);
  }
  compare(groupId) {
    const group = this.getGroup(groupId); if (!group) throw new Error('variant group not found');
    const metrics = Object.keys(VARIANT_METRICS); const comparisons = [];
    for (const metric of metrics) {
      const values = group.variants.map((v) => { const m = v.measurements.find((x) => x.metric === metric); return m ? { variantId: v.id, label: v.label, value: m.value, unit: m.unit, higherIsBetter: m.higherIsBetter, subjective: m.subjective, evidence: m.evidence } : null; }).filter(Boolean);
      if (!values.length) continue;
      const higher = values[0].higherIsBetter; const best = higher ? Math.max(...values.map((v) => v.value)) : Math.min(...values.map((v) => v.value));
      comparisons.push({ metric, higherIsBetter: higher, subjective: values.some((v) => v.subjective), leaders: values.filter((v) => v.value === best).map((v) => v.variantId), values });
    }
    const missing = Object.fromEntries(group.variants.map((v) => [v.id, metrics.filter((m) => !v.measurements.some((x) => x.metric === m))]));
    return { groupId: group.id, title: group.title, variantType: group.variantType, status: group.status, variants: group.variants.map((v) => ({ id: v.id, label: v.label, agentName: v.agentName, worktreeId: v.worktreeId, branch: v.branch, status: v.status, measurementCount: v.measurements.length })), comparisons, missingMetricsByVariant: missing, policy: 'Side-by-side actual measurements only; subjective metrics are flagged. No aggregate score or automatic winner is computed.' };
  }
  decisions(groupId) {
    if (!this.#groupRow(groupId)) throw new Error('variant group not found');
    return this.db.prepare('SELECT * FROM variant_decisions WHERE group_id = ? ORDER BY created_at ASC, rowid ASC').all(groupId).map((d) => this.#decisionView(d));
  }
  #decision(groupId, variantId, action, reason, actor) {
    this.db.prepare('INSERT INTO variant_decisions (id,group_id,variant_id,action,reason,actor,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(`vd_${randomUUID().slice(0, 12)}`, groupId, variantId, action, reason, actor || 'owner', now());
  }
  select(groupId, { variantId, reason, actor = 'owner' } = {}) {
    const group = this.#groupRow(groupId); if (!group) throw new Error('variant group not found');
    if (['selected','archived'].includes(group.status)) throw new Error(`variant group is ${group.status}; selection cannot be changed`);
    const variant = this.#variantRow(variantId); if (!variant || variant.group_id !== groupId) throw new Error('variant not found in this group');
    if (variant.status === 'rejected') throw new Error('a rejected variant cannot be selected');
    const why = text(reason, 'reason', 2000, true); const at = now();
    this.db.prepare("UPDATE variant_groups SET status='selected', selected_variant_id=?, updated_at=? WHERE id=?").run(variantId, at, groupId);
    this.db.prepare("UPDATE variants SET status='selected', updated_at=? WHERE id=?").run(at, variantId);
    this.#decision(groupId, variantId, 'selected', why, actor);
    return { group: this.getGroup(groupId), note: 'Selection is recorded only. No branch was merged or deployed; resolve conflicts and validate separately before adoption.' };
  }
  rejectVariant(variantId, { reason, actor = 'owner' } = {}) {
    const variant = this.#variantRow(variantId); if (!variant) throw new Error('variant not found');
    const group = this.#groupRow(variant.group_id);
    if (['selected','archived'].includes(group.status)) throw new Error(`variant group is ${group.status}; variants cannot be rejected`);
    const why = text(reason, 'reason', 2000, true); const at = now();
    this.db.prepare("UPDATE variants SET status='rejected', updated_at=? WHERE id=?").run(at, variantId);
    this.db.prepare('UPDATE variant_groups SET updated_at=? WHERE id=?').run(at, group.id);
    this.#decision(group.id, variantId, 'rejected', why, actor);
    return this.getGroup(group.id);
  }
}
