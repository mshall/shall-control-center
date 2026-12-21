// V5 Parallel Implementation Variants — isolated candidates and measured
// side-by-side comparison. Selection is recorded; merging is never automatic.
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname } from 'node:path';

const now = () => new Date().toISOString();
export const VARIANT_TYPES = ['ui_design','architecture_design','code_implementation','performance_optimization','product_workflow','documentation','business_proposal'];
export const VARIANT_METRICS = { visual_quality: true, usability: true, accessibility: true, functional_correctness: true, acceptance_criteria: true, performance: true, maintainability: true, component_reuse: true, test_coverage: true, implementation_complexity: false, incremental_cost: false, execution_time: false };
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';
const READ_ONLY_CAPABILITIES = Object.freeze({
  readOnly: true,
  sourceDiffComputed: false,
  browserPreviewExecuted: false,
  previewUrlChecked: false,
  mergeConflictChecked: false,
  branchOperationsPerformed: false,
  worktreeCreated: false,
  mergePerformed: false,
  filesystemChecked: false,
});
const PREVIEW_POLICY = 'Deterministic summary of recorded variant metadata and measurements only. No browser preview, URL fetch, source diff, merge, branch or worktree operation is performed.';
const DIFF_POLICY = 'Deterministic comparison of recorded measurements and metadata only. Missing measurements, unit mismatches and direction mismatches are reported explicitly; no source diff, browser preview, aggregate score or merge is performed.';
const ADOPTION_POLICY = 'Readiness is a boolean gate over recorded selection, measurements, metadata and linked-worktree state. Passing means ready for human-led adoption only: no branch, worktree or database mutation is performed, and merge conflicts or previews are not verified.';
const LINK_PLAN_POLICY = 'Plan only: suggested link metadata is deterministic from recorded ids and labels and is never created, checked out or persisted. Collisions are checked only against recorded variants and worktrees, not the filesystem or git refs.';
const slug = (value, max) => {
  const cleaned = String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/g, '');
  return cleaned || 'variant';
};
const shortHash = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 8);
// Conservative subset of `git check-ref-format --branch` rules for suggested branch names.
const safeBranchName = (value) => {
  if (typeof value !== 'string' || !value || value.length > 240) return false;
  if (/[\u0000-\u0020\u007f~^:?*\[\\]/.test(value)) return false;
  if (value === '@' || value.includes('..') || value.includes('@{') || value.includes('//')) return false;
  if (value.startsWith('/') || value.endsWith('/') || value.startsWith('-') || value.endsWith('.')) return false;
  if (value.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))) return false;
  return true;
};

export class VariantService {
  constructor(db) { this.db = db; }
  #groupRow(id) { return this.db.prepare('SELECT * FROM variant_groups WHERE id = ?').get(id) ?? null; }
  #variantRows(groupId) { return this.db.prepare('SELECT * FROM variants WHERE group_id = ? ORDER BY created_at ASC, rowid ASC').all(groupId); }
  #worktreeInfo(v, projectId) {
    if (!v.worktreeId) return { linked: false, exists: null, id: null, state: null, active: null, branch: null, branchMatches: null, projectMatches: null, path: null, repositoryId: null, repositoryName: null };
    const row = this.db.prepare('SELECT w.id, w.repository_id, w.path, w.branch, w.state, r.name AS repository_name, r.project_id FROM worktrees w JOIN repositories r ON r.id = w.repository_id WHERE w.id = ?').get(v.worktreeId);
    if (!row) return { linked: true, exists: false, id: v.worktreeId, state: null, active: false, branch: null, branchMatches: null, projectMatches: null, path: null, repositoryId: null, repositoryName: null };
    return {
      linked: true, exists: true, id: row.id, state: row.state, active: row.state === 'active',
      branch: row.branch ?? null, branchMatches: v.branch && row.branch ? row.branch === v.branch : null,
      projectMatches: projectId == null ? null : row.project_id === projectId,
      path: row.path, repositoryId: row.repository_id, repositoryName: row.repository_name,
    };
  }
  #repositoryRow(id) { return this.db.prepare('SELECT id, project_id, name, default_branch, local_path FROM repositories WHERE id = ?').get(id) ?? null; }
  #repositoryView(row) {
    if (!row) return null;
    return { id: row.id, projectId: row.project_id, name: row.name, defaultBranch: row.default_branch ?? null, localPath: row.local_path ?? null };
  }
  #metricSelection(requiredMetrics) {
    if (requiredMetrics == null) return null;
    if (!Array.isArray(requiredMetrics)) throw new Error('requiredMetrics must be an array of known variant metrics');
    const requested = new Set();
    for (const metric of requiredMetrics) {
      if (typeof metric !== 'string' || !Object.hasOwn(VARIANT_METRICS, metric)) throw new Error(`invalid required metric: ${String(metric)}`);
      requested.add(metric);
    }
    return Object.keys(VARIANT_METRICS).filter((metric) => requested.has(metric));
  }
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
  // --- Read-only preview / diff / adoption groundwork (no git, fs, network or DB writes) ---
  candidatePreview(groupId, { variantId = null, requiredMetrics = null } = {}) {
    const group = this.getGroup(groupId); if (!group) throw new Error('variant group not found');
    if (variantId != null && !group.variants.some((v) => v.id === variantId)) throw new Error('variant not found in this group');
    const required = this.#metricSelection(requiredMetrics) ?? [];
    const allMetrics = Object.keys(VARIANT_METRICS);
    const cards = (variantId ? group.variants.filter((v) => v.id === variantId) : group.variants).map((v) => {
      const recorded = new Set(v.measurements.map((m) => m.metric));
      const worktree = this.#worktreeInfo(v, group.projectId);
      const gaps = [];
      if (!v.branch) gaps.push({ code: 'branch_missing', message: 'no branch is recorded' });
      if (!v.commitRef) gaps.push({ code: 'commit_ref_missing', message: 'no commit reference is recorded' });
      if (!v.worktreeId) gaps.push({ code: 'worktree_not_linked', message: 'no isolated worktree is linked' });
      else if (!worktree.exists) gaps.push({ code: 'worktree_not_found', message: `linked worktree ${v.worktreeId} no longer exists` });
      else if (worktree.projectMatches === false) gaps.push({ code: 'worktree_wrong_project', message: 'linked worktree belongs to a different project' });
      else if (worktree.state !== 'active') gaps.push({ code: 'worktree_not_active', message: `linked worktree is ${worktree.state}` });
      if (!v.previewUrl) gaps.push({ code: 'preview_not_recorded', message: 'no preview URL is recorded' });
      if (!v.measurements.length) gaps.push({ code: 'no_measurements', message: 'no measurements are recorded' });
      for (const metric of required) if (!recorded.has(metric)) gaps.push({ code: 'required_metric_missing', metric, message: `required metric "${metric}" is not recorded` });
      return {
        id: v.id, label: v.label, status: v.status, agentName: v.agentName, providerName: v.providerName,
        source: { branch: v.branch ?? null, commitRef: v.commitRef ?? null, worktreeId: v.worktreeId ?? null },
        worktree,
        preview: { url: v.previewUrl ?? null, recorded: Boolean(v.previewUrl), runtimeChecked: false },
        evidence: {
          measurementCount: v.measurements.length,
          recordedMetrics: allMetrics.filter((metric) => recorded.has(metric)),
          missingMetrics: allMetrics.filter((metric) => !recorded.has(metric)),
          subjectiveMetrics: v.measurements.filter((m) => m.subjective).map((m) => m.metric),
          requiredMetrics: [...required],
          missingRequiredMetrics: required.filter((metric) => !recorded.has(metric)),
          evidenceComplete: v.measurements.length > 0 && v.measurements.every((m) => typeof m.evidence === 'string' && m.evidence.trim().length > 0),
        },
        measurements: v.measurements.map((m) => ({ id: m.id, metric: m.metric, value: m.value, unit: m.unit ?? null, higherIsBetter: m.higherIsBetter, subjective: m.subjective, evidence: m.evidence, measuredAt: m.measuredAt ?? null })),
        gaps,
      };
    });
    return {
      groupId: group.id, title: group.title, variantType: group.variantType, status: group.status, selectedVariantId: group.selectedVariantId,
      generatedFrom: 'recorded_metadata_and_measurements', requiredMetrics: [...required], variants: cards,
      capabilities: { ...READ_ONLY_CAPABILITIES }, policy: PREVIEW_POLICY,
    };
  }
  diffSummary(groupId, { baseVariantId, candidateVariantId = null, requiredMetrics = null } = {}) {
    const group = this.getGroup(groupId); if (!group) throw new Error('variant group not found');
    if (!baseVariantId) throw new Error('baseVariantId is required');
    const base = group.variants.find((v) => v.id === baseVariantId); if (!base) throw new Error('base variant not found in this group');
    const candidateId = candidateVariantId ?? group.selectedVariantId;
    if (!candidateId) throw new Error('candidateVariantId is required unless the group has a selected variant');
    const candidate = group.variants.find((v) => v.id === candidateId); if (!candidate) throw new Error('candidate variant not found in this group');
    if (candidate.id === base.id) throw new Error('base and candidate variants must be different');
    const required = this.#metricSelection(requiredMetrics);
    const scope = new Set([...base.measurements.map((m) => m.metric), ...candidate.measurements.map((m) => m.metric), ...(required ?? [])]);
    const metrics = Object.keys(VARIANT_METRICS).filter((metric) => scope.has(metric));
    const side = (m) => (m ? { id: m.id, value: m.value, unit: m.unit ?? null, higherIsBetter: m.higherIsBetter, subjective: m.subjective, evidence: m.evidence, measuredAt: m.measuredAt ?? null } : null);
    const summary = { compared: 0, missingBase: 0, missingCandidate: 0, missingBoth: 0, unitMismatch: 0, directionMismatch: 0 };
    const metricDiffs = metrics.map((metric) => {
      const bm = base.measurements.find((m) => m.metric === metric) ?? null;
      const cm = candidate.measurements.find((m) => m.metric === metric) ?? null;
      let status = 'compared'; let comparable = true; let delta = null; let better = null;
      if (!bm && !cm) { status = 'missing_both'; comparable = false; }
      else if (!bm) { status = 'missing_base'; comparable = false; }
      else if (!cm) { status = 'missing_candidate'; comparable = false; }
      else if ((bm.unit ?? null) !== (cm.unit ?? null)) { status = 'unit_mismatch'; comparable = false; }
      else if (bm.higherIsBetter !== cm.higherIsBetter) { status = 'direction_mismatch'; comparable = false; }
      const key = { missing_both: 'missingBoth', missing_base: 'missingBase', missing_candidate: 'missingCandidate', unit_mismatch: 'unitMismatch', direction_mismatch: 'directionMismatch' }[status];
      if (key) summary[key] += 1; else summary.compared += 1;
      if (status === 'compared') { delta = cm.value - bm.value; better = delta === 0 ? 'tie' : ((delta > 0) === bm.higherIsBetter ? 'candidate' : 'base'); }
      return {
        metric, status, comparable, delta, better,
        higherIsBetter: bm?.higherIsBetter ?? cm?.higherIsBetter ?? VARIANT_METRICS[metric],
        unit: bm?.unit ?? cm?.unit ?? null,
        subjective: Boolean(bm?.subjective || cm?.subjective),
        base: side(bm), candidate: side(cm),
      };
    });
    const metadataFields = ['status', 'agentName', 'providerName', 'branch', 'commitRef', 'worktreeId', 'previewUrl', 'notes'];
    const metadataDiff = metadataFields.map((field) => ({ field, base: base[field] ?? null, candidate: candidate[field] ?? null, changed: (base[field] ?? null) !== (candidate[field] ?? null) }));
    return {
      groupId: group.id, title: group.title, variantType: group.variantType, groupStatus: group.status,
      base: { id: base.id, label: base.label, status: base.status },
      candidate: { id: candidate.id, label: candidate.label, status: candidate.status },
      requiredMetrics: [...(required ?? [])], metricDiffs, summary,
      missingEvidence: {
        base: metrics.filter((metric) => !base.measurements.some((m) => m.metric === metric)),
        candidate: metrics.filter((metric) => !candidate.measurements.some((m) => m.metric === metric)),
      },
      metadataDiff,
      previews: {
        base: { url: base.previewUrl ?? null, recorded: Boolean(base.previewUrl), runtimeChecked: false },
        candidate: { url: candidate.previewUrl ?? null, recorded: Boolean(candidate.previewUrl), runtimeChecked: false },
        runtimeCheck: 'not_performed',
      },
      sourceDiff: { performed: false, changedFiles: null, reason: 'No source snapshots or file-level diff artifacts are recorded for variants; no git diff was executed.' },
      capabilities: { ...READ_ONLY_CAPABILITIES }, policy: DIFF_POLICY,
    };
  }
  adoptionReadiness(groupId, { variantId = null, requiredMetrics = null } = {}) {
    const group = this.getGroup(groupId); if (!group) throw new Error('variant group not found');
    let target = null;
    if (variantId != null) {
      target = group.variants.find((v) => v.id === variantId) ?? null;
      if (!target) throw new Error('variant not found in this group');
    } else if (group.selectedVariantId) {
      target = group.variants.find((v) => v.id === group.selectedVariantId) ?? null;
    }
    const explicit = this.#metricSelection(requiredMetrics);
    const union = new Set(group.variants.flatMap((v) => v.measurements.map((m) => m.metric)));
    const required = explicit ?? Object.keys(VARIANT_METRICS).filter((metric) => union.has(metric));
    const requiredMetricsSource = explicit != null ? 'explicit' : 'group_union';
    const checks = [];
    const check = (id, status, message) => checks.push({ id, status, message });
    check('group_not_archived', group.status === 'archived' ? 'block' : 'pass', group.status === 'archived' ? 'variant group is archived; adoption is not available' : 'variant group is not archived');
    const selected = group.status === 'selected' && group.selectedVariantId != null && target != null && group.selectedVariantId === target.id;
    if (selected) check('variant_selected', 'pass', `"${target.label}" is the recorded selection`);
    else if (!target) check('variant_selected', 'block', 'no variant has been selected for this group');
    else if (group.status !== 'selected') check('variant_selected', 'block', `variant group is ${group.status}; record a reasoned selection before adoption`);
    else check('variant_selected', 'block', `variant "${target.label}" is not the recorded selection`);
    const worktree = target ? this.#worktreeInfo(target, group.projectId) : null;
    if (target) {
      const selectedDecision = group.decisions.find((d) => d.action === 'selected' && d.variantId === target.id) ?? null;
      check('selection_decision_recorded', selectedDecision && selectedDecision.reason?.trim() ? 'pass' : 'block', selectedDecision && selectedDecision.reason?.trim() ? 'a reasoned selection decision is recorded for this variant' : 'no reasoned selection decision is recorded for this variant');
      if (target.status === 'rejected') check('variant_eligible', 'block', 'a rejected variant cannot be adopted');
      else if (selected && target.status !== 'selected') check('variant_eligible', 'block', `selected variant status is ${target.status}; expected selected`);
      else check('variant_eligible', 'pass', 'the variant is eligible for adoption review');
      const measurementCount = target.measurements.length;
      check('measurements_recorded', measurementCount > 0 ? 'pass' : 'block', measurementCount > 0 ? `${measurementCount} measurement(s) are recorded` : 'the variant has no recorded measurements; record evidence before adoption');
      const missingRequired = required.filter((metric) => !target.measurements.some((m) => m.metric === metric));
      check('required_metrics_recorded', missingRequired.length ? 'block' : 'pass', missingRequired.length ? `missing required measurement(s): ${missingRequired.join(', ')}` : required.length ? `all ${required.length} required metric(s) are recorded` : 'no metrics are required for this check');
      const unevidenced = target.measurements.filter((m) => typeof m.evidence !== 'string' || !m.evidence.trim()).map((m) => m.metric);
      check('measurement_evidence_present', unevidenced.length ? 'block' : 'pass', unevidenced.length ? `measurement(s) without evidence: ${unevidenced.join(', ')}` : 'all recorded measurements carry evidence text');
      check('commit_ref_recorded', target.commitRef ? 'pass' : 'block', target.commitRef ? `commit reference ${target.commitRef} is recorded` : `variant "${target.label}" has no recorded commit reference; the adoption target is not pinned`);
      check('branch_recorded', target.branch ? 'pass' : 'block', target.branch ? `branch ${target.branch} is recorded` : `variant "${target.label}" has no recorded branch`);
      if (!target.worktreeId) check('linked_worktree_state', 'warn', 'no worktree is linked; adoption must locate the recorded branch and commit manually');
      else if (!worktree.exists) check('linked_worktree_state', 'block', `linked worktree ${target.worktreeId} no longer exists`);
      else if (worktree.projectMatches === false) check('linked_worktree_state', 'block', 'linked worktree belongs to a different project');
      else if (worktree.state !== 'active') check('linked_worktree_state', 'block', `linked worktree is ${worktree.state}; an active isolated worktree is required`);
      else if (worktree.branchMatches === false) check('linked_worktree_state', 'warn', `linked worktree branch "${worktree.branch}" differs from the recorded variant branch "${target.branch}"`);
      else check('linked_worktree_state', 'pass', 'linked worktree is active');
      check('preview_evidence', target.previewUrl ? 'pass' : 'warn', target.previewUrl ? 'a preview URL is recorded but was not fetched or rendered by this check' : 'no preview URL is recorded; visual preview evidence is absent');
      const subjective = target.measurements.filter((m) => m.subjective).map((m) => m.metric);
      check('subjective_metrics_flagged', subjective.length ? 'warn' : 'pass', subjective.length ? `subjective evidence recorded for: ${subjective.join(', ')}` : 'no subjective metrics are recorded');
    }
    check('merge_conflicts_unverified', 'warn', 'no source diff or merge-conflict check was performed');
    check('preview_runtime_unverified', 'warn', 'no preview URL was fetched or rendered; runtime preview availability is unverified');
    const blockers = checks.filter((c) => c.status === 'block').map((c) => ({ code: c.id, message: c.message }));
    const warnings = checks.filter((c) => c.status === 'warn').map((c) => ({ code: c.id, message: c.message }));
    const manualSteps = [
      { order: 1, action: 'Clear any blocker listed in checks and re-evaluate this readiness gate after the recorded evidence changes.', performedBy: 'human', executed: false },
      { order: 2, action: 'Review the selection reason, every recorded measurement and its evidence, including subjective flags, with the owner.', performedBy: 'human', executed: false },
      { order: 3, action: 'Confirm an isolated worktree at the recorded commit, re-run tests/validation and inspect the source diff against the intended base branch. This service performs none of these actions.', performedBy: 'human', executed: false },
      { order: 4, action: 'Obtain explicit human approval and perform the merge/adoption outside this service; record the outcome separately.', performedBy: 'human', executed: false },
    ];
    const digestInput = {
      groupId: group.id, groupStatus: group.status, selectedVariantId: group.selectedVariantId ?? null, targetId: target?.id ?? null, requiredMetrics: [...required],
      worktree: target ? worktree : null,
      decisions: group.decisions.map((d) => ({ id: d.id, variantId: d.variantId ?? null, action: d.action, reason: d.reason, actor: d.actor, createdAt: d.createdAt })),
      target: target ? {
        status: target.status, branch: target.branch ?? null, commitRef: target.commitRef ?? null, worktreeId: target.worktreeId ?? null, previewUrl: target.previewUrl ?? null,
        measurements: target.measurements.map((m) => ({ id: m.id, metric: m.metric, value: m.value, unit: m.unit ?? null, higherIsBetter: m.higherIsBetter, subjective: m.subjective, evidence: m.evidence, measuredAt: m.measuredAt ?? null })),
      } : null,
    };
    const planDigest = createHash('sha256').update(JSON.stringify(digestInput)).digest('hex');
    return {
      groupId: group.id, title: group.title, variantType: group.variantType, groupStatus: group.status, selectedVariantId: group.selectedVariantId ?? null,
      target: target ? { id: target.id, label: target.label, status: target.status, branch: target.branch ?? null, commitRef: target.commitRef ?? null, worktreeId: target.worktreeId ?? null, previewUrl: target.previewUrl ?? null, measurementCount: target.measurements.length } : null,
      ready: blockers.length === 0,
      status: blockers.length === 0 ? 'ready_for_manual_adoption' : 'blocked',
      manualOnly: true,
      requiredMetrics: [...required], requiredMetricsSource,
      checks, blockers, warnings, manualSteps,
      planDigest, planDigestAlgorithm: 'sha256',
      capabilities: { ...READ_ONLY_CAPABILITIES }, policy: ADOPTION_POLICY,
    };
  }
  worktreeLinkPlan(groupId, { variantId = null, repositoryId = null, worktreeRoot = null } = {}) {
    const group = this.getGroup(groupId); if (!group) throw new Error('variant group not found');
    let target = null;
    if (variantId != null) {
      target = group.variants.find((v) => v.id === variantId) ?? null;
      if (!target) throw new Error('variant not found in this group');
    } else if (group.selectedVariantId) {
      target = group.variants.find((v) => v.id === group.selectedVariantId) ?? null;
    }
    if (!target) throw new Error('variantId is required unless the group has a selected variant');
    if (worktreeRoot != null && (typeof worktreeRoot !== 'string' || !worktreeRoot.startsWith('/') || worktreeRoot.includes('\0') || worktreeRoot.split('/').includes('..'))) {
      throw new Error('worktreeRoot must be an absolute path without parent segments');
    }
    const preview = { url: target.previewUrl ?? null, recorded: Boolean(target.previewUrl), runtimeChecked: false, createsPreview: false };
    const capabilities = { ...READ_ONLY_CAPABILITIES };
    if (target.worktreeId) {
      const existing = this.#worktreeInfo(target, group.projectId);
      const repoRow = existing.repositoryId ? this.#repositoryRow(existing.repositoryId) : null;
      const blockers = [];
      if (!existing.exists) blockers.push({ code: 'linked_worktree_not_found', message: `linked worktree ${target.worktreeId} no longer exists` });
      else if (existing.state !== 'active') blockers.push({ code: 'linked_worktree_not_active', message: `linked worktree is ${existing.state}; an active isolated worktree is required` });
      else if (existing.projectMatches === false) blockers.push({ code: 'linked_worktree_wrong_project', message: 'linked worktree belongs to a different project' });
      const warnings = [{ code: 'not_checked_against_filesystem_or_git', message: 'no filesystem path or git ref was inspected' }];
      return {
        groupId: group.id, projectId: group.projectId, variantId: target.id, label: target.label,
        alreadyLinked: true, action: blockers.length ? 'resolve_existing_link' : 'none', ready: blockers.length === 0, readyForManualCreation: false,
        existingWorktree: existing, repository: this.#repositoryView(repoRow), repositoryOptions: [],
        branch: { suggested: target.branch ?? existing.branch ?? null, source: 'existing_worktree', collision: false, conflicts: { variants: [], worktrees: [] } },
        worktreePath: { suggested: existing.path ?? null, root: null, rootSource: 'existing_worktree', collision: false, conflicts: [], checkedOnFilesystem: false },
        commitRef: target.commitRef ?? null, preview, blockers, warnings,
        capabilities, policy: LINK_PLAN_POLICY,
      };
    }
    const blockers = []; const warnings = [];
    let repoRow = null;
    if (repositoryId != null) {
      repoRow = this.#repositoryRow(repositoryId);
      if (!repoRow || repoRow.project_id !== group.projectId) throw new Error('repository not found in the explicit project');
    }
    const repos = this.db.prepare('SELECT id, project_id, name, default_branch, local_path FROM repositories WHERE project_id = ? ORDER BY created_at ASC, rowid ASC').all(group.projectId);
    if (!repoRow) {
      if (repos.length === 1) repoRow = repos[0];
      else if (!repos.length) blockers.push({ code: 'no_repository', message: 'project has no recorded repository' });
      else blockers.push({ code: 'repository_not_selected', message: `${repos.length} repositories are recorded for this project; pass repositoryId to choose one` });
    }
    const groupSlug = slug(group.title, 24); const variantSlug = slug(target.label, 24); const hash = shortHash(`${group.id}:${target.id}`);
    const generationSlug = `${groupSlug}-${variantSlug}-${hash}`;
    const recordedBranch = target.branch ?? null;
    const suggestedBranch = recordedBranch ?? `variant/${generationSlug}`;
    const branchSource = recordedBranch ? 'recorded_variant_branch' : 'generated';
    const variantConflicts = this.db.prepare('SELECT v.id, v.label FROM variants v JOIN variant_groups g ON g.id = v.group_id WHERE g.project_id = ? AND v.branch = ? AND v.id <> ? ORDER BY v.created_at ASC, v.rowid ASC').all(group.projectId, suggestedBranch, target.id).map((r) => ({ id: r.id, label: r.label }));
    const worktreeConflicts = this.db.prepare('SELECT w.id, w.state FROM worktrees w JOIN repositories r ON r.id = w.repository_id WHERE r.project_id = ? AND w.branch = ? ORDER BY w.created_at ASC, w.rowid ASC').all(group.projectId, suggestedBranch).map((r) => ({ id: r.id, state: r.state }));
    const branchCollision = variantConflicts.length > 0 || worktreeConflicts.length > 0;
    if (branchCollision) blockers.push({ code: 'branch_collision', message: `branch "${suggestedBranch}" is already recorded on another variant or worktree in this project` });
    if (!safeBranchName(suggestedBranch)) blockers.push({ code: 'unsafe_branch_name', message: `branch "${suggestedBranch}" is not a safe git branch name` });
    let root = null; let rootSource = null;
    if (worktreeRoot != null) { root = worktreeRoot.replace(/\/+$/, '') || '/'; rootSource = 'explicit_worktreeRoot'; }
    else if (repoRow?.local_path) {
      const localPath = repoRow.local_path;
      if (typeof localPath === 'string' && localPath.startsWith('/') && !localPath.includes('\0') && !localPath.split('/').includes('..')) {
        const parent = dirname(localPath); const repoName = basename(localPath);
        root = `${parent === '/' ? '' : parent}/.worktrees/${repoName}`;
        rootSource = 'derived_from_repository_local_path';
      }
    }
    let pathSuggested = null;
    if (root) pathSuggested = `${root.replace(/\/+$/, '')}/${generationSlug}`;
    if (!pathSuggested) blockers.push({ code: 'worktree_root_unavailable', message: repoRow?.local_path ? 'repository local_path is not an absolute path; pass worktreeRoot' : 'repository local_path is not recorded and no worktreeRoot was supplied; no worktree path can be proposed' });
    const pathConflicts = pathSuggested ? this.db.prepare('SELECT id, state FROM worktrees WHERE path = ?').all(pathSuggested).map((r) => ({ id: r.id, state: r.state })) : [];
    if (pathConflicts.length) blockers.push({ code: 'worktree_path_collision', message: `suggested worktree path "${pathSuggested}" is already recorded` });
    if (!target.commitRef) warnings.push({ code: 'commit_ref_missing', message: 'no commit reference is recorded; pin the candidate before creating a worktree' });
    if (!target.previewUrl) warnings.push({ code: 'preview_not_recorded', message: 'no preview URL is recorded' });
    warnings.push({ code: 'not_checked_against_filesystem_or_git', message: 'no filesystem path or git ref was inspected' });
    return {
      groupId: group.id, projectId: group.projectId, variantId: target.id, label: target.label,
      alreadyLinked: false, action: 'create_isolated_worktree', ready: blockers.length === 0, readyForManualCreation: blockers.length === 0,
      existingWorktree: null, repository: this.#repositoryView(repoRow), repositoryOptions: repos.map((r) => ({ id: r.id, name: r.name })),
      branch: { suggested: suggestedBranch, source: branchSource, collision: branchCollision, conflicts: { variants: variantConflicts, worktrees: worktreeConflicts } },
      worktreePath: { suggested: pathSuggested, root, rootSource, collision: pathConflicts.length > 0, conflicts: pathConflicts, checkedOnFilesystem: false },
      commitRef: target.commitRef ?? null, preview, blockers, warnings,
      capabilities, policy: LINK_PLAN_POLICY,
    };
  }
}
