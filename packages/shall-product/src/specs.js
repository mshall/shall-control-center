// V5 Smart Spec Builder — structured, classified, versioned specifications.
// Suggestions/assumptions never silently become owner-requested scope.
import { randomUUID } from 'node:crypto';
import { MissionService } from './missions.js';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const CLASSIFICATIONS = ['owner_requested','derived_technical_dependency','suggested_improvement','assumption','unresolved_decision','out_of_scope'];
const STATUSES = ['DRAFT','REVIEW','REFINE','APPROVE','PLAN','EXECUTE','VERIFY'];
const TRANSITIONS = { DRAFT: ['REVIEW'], REVIEW: ['REFINE','APPROVE','DRAFT'], REFINE: ['REVIEW','APPROVE'], APPROVE: ['PLAN'], PLAN: ['EXECUTE'], EXECUTE: ['VERIFY'], VERIFY: [] };
const SECTIONS = ['objective','businessJustification','customerSegment','personas','userStories','businessRules','functionalRequirements','nonFunctionalRequirements','uxRequirements','edgeCases','applicationStates','dataModel','apiContracts','integrationDependencies','permissions','localization','accessibility','failureHandling','recovery','monitoring','analytics','testing','acceptanceCriteria','rollout','migration','documentation'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const normalizeSections = (value) => {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('sections must be an object');
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!SECTIONS.includes(key)) throw new Error(`unknown specification section: ${key}`);
    if (typeof raw === 'string') out[key] = raw.trim();
    else if (Array.isArray(raw) && raw.length <= 200 && raw.every((x) => typeof x === 'string' && x.length <= 4000)) out[key] = raw.map((x) => x.trim());
    else throw new Error(`section ${key} must be text or an array of text`);
  }
  if (JSON.stringify(out).length > 60000) throw new Error('sections are too large');
  return out;
};
const normalizeRequirements = (value, { requireClassification = true } = {}) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 300) throw new Error('requirements must be an array of at most 300 items');
  const out = []; const keys = new Set();
  for (const raw of value) {
    const obj = typeof raw === 'string' ? { wording: raw, classification: 'owner_requested' } : raw;
    if (!obj || typeof obj !== 'object') throw new Error('each requirement must be a string or object');
    const wording = text(obj.wording, 'requirement wording', 4000, true);
    if (obj.classification === undefined && requireClassification && typeof raw !== 'string') throw new Error('requirement classification is required');
    const classification = obj.classification ?? 'owner_requested';
    if (!CLASSIFICATIONS.includes(classification)) throw new Error('invalid requirement classification');
    let key = obj.key ? String(obj.key) : `R${out.length + 1}`;
    if (!/^[A-Za-z0-9_.:-]{1,40}$/.test(key)) throw new Error('requirement key is invalid');
    if (keys.has(key)) throw new Error(`duplicate requirement key ${key}`);
    keys.add(key);
    out.push({ key, wording, classification, section: text(obj.section, 'requirement section', 120) });
  }
  return out;
};
const sectionLines = (value) => Array.isArray(value) ? value.filter(Boolean) : typeof value === 'string' ? value.split('\n').map((s) => s.trim()).filter(Boolean) : [];

export class SpecService {
  constructor(db) { this.db = db; this.missions = new MissionService(db); }
  #row(id) { return this.db.prepare('SELECT * FROM specifications WHERE id = ?').get(id) ?? null; }
  // APPROVE used to accept only the literal legacy actor sentinel `owner`.
  // A verified session principal is now accepted when the HTTP authorization
  // layer has already granted the w58 `approve` action on this row's own
  // project and passes that decision as an explicit principal context:
  //   { allowed: true, action: 'approve', projectId, userId, accountId }
  // Without such a context the legacy sentinel rule is unchanged. The actor
  // recorded as approved_by / changed_by is the verified user id, never a
  // literal owner string supplied for a non-owner session.
  #approvedBy(row, actor, approval) {
    if (actor === 'owner') return 'owner';
    if (!approval || typeof approval !== 'object' || Array.isArray(approval)) return null;
    if (approval.allowed !== true || approval.action !== 'approve') return null;
    if (typeof approval.projectId !== 'string' || approval.projectId !== row.project_id) return null;
    if (typeof approval.userId !== 'string' || !approval.userId.trim()) return null;
    if (actor !== approval.userId) return null;
    if (approval.accountId !== undefined
      && (typeof approval.accountId !== 'string' || !approval.accountId.trim())) return null;
    return actor;
  }
  #requirements(id) {
    return this.db.prepare('SELECT id, spec_id, project_id, requirement_key, wording, classification, section, created_at, updated_at FROM spec_requirements WHERE spec_id = ? ORDER BY created_at ASC, rowid ASC').all(id).map((r) => ({
      id: r.id, specId: r.spec_id, projectId: r.project_id, key: r.requirement_key, wording: r.wording, classification: r.classification, section: r.section ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
    }));
  }
  #view(row, includeVersions = true) {
    if (!row) return null;
    const requirements = this.#requirements(row.id);
    const classificationCounts = Object.fromEntries(CLASSIFICATIONS.map((c) => [c, requirements.filter((r) => r.classification === c).length]));
    const out = {
      id: row.id, projectId: row.project_id, title: row.title, idea: row.idea, status: row.status, version: row.version,
      sections: parse(row.sections_json, {}), requirements, classificationCounts, evidence: row.evidence ?? null,
      missionId: row.mission_id ?? null, createdBy: row.created_by, approvedBy: row.approved_by ?? null, approvedAt: row.approved_at ?? null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
    if (includeVersions) out.versions = this.versions(row.id);
    return out;
  }
  #snapshot(row, actor, reason) {
    const requirements = this.#requirements(row.id);
    this.db.prepare('INSERT INTO spec_versions (id,spec_id,version,title,idea,status,sections_json,requirements_json,changed_by,change_reason,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(`sv_${randomUUID().slice(0, 12)}`, row.id, row.version, row.title, row.idea, row.status, row.sections_json, JSON.stringify(requirements), actor || 'owner', reason, now());
  }
  #insertRequirements(specId, projectId, requirements, at) {
    const stmt = this.db.prepare('INSERT INTO spec_requirements (id,spec_id,project_id,requirement_key,wording,classification,section,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
    for (const r of requirements) stmt.run(`sr_${randomUUID().slice(0, 12)}`, specId, projectId, r.key, r.wording, r.classification, r.section ?? null, at, at);
  }
  create({ projectId, title, idea, sections = {}, requirements = [], actor = 'owner' } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const safeTitle = text(title, 'title', 240, true); const safeIdea = text(idea, 'idea', 8000, true);
    const safeSections = normalizeSections(sections); const reqs = normalizeRequirements(requirements); const id = `spec_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO specifications (id,project_id,title,idea,status,version,sections_json,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, projectId, safeTitle, safeIdea, 'DRAFT', 1, JSON.stringify(safeSections), actor || 'owner', at, at);
    this.#insertRequirements(id, projectId, reqs, at);
    this.#snapshot(this.#row(id), actor || 'owner', 'created');
    return this.get(id);
  }
  exportMarkdown(id) {
    const spec = this.get(id); if (!spec) throw new Error('spec not found');
    const label = (key) => key.replace(/([A-Z])/g, ' $1').replace(/^./, (ch) => ch.toUpperCase());
    const lines = [`# ${spec.title}`, '', `- Status: ${spec.status}`, `- Version: ${spec.version}`, `- Project: ${spec.projectId}`, `- Created by: ${spec.createdBy}`, spec.approvedBy ? `- Approved by: ${spec.approvedBy}${spec.approvedAt ? ` at ${spec.approvedAt}` : ''}` : null, spec.missionId ? `- Linked mission: ${spec.missionId}` : null, '', '## Idea', '', spec.idea, '', '## Classified requirements', ''].filter((x) => x !== null);
    if (!spec.requirements.length) lines.push('_No requirements recorded._'); else for (const r of spec.requirements) lines.push(`- **${r.key}** [${r.classification}]${r.section ? ` (${r.section})` : ''}: ${r.wording}`);
    lines.push('', '## Classification counts', ''); for (const c of CLASSIFICATIONS) lines.push(`- ${c}: ${spec.classificationCounts[c] ?? 0}`);
    lines.push('', '## Sections', ''); for (const key of SECTIONS) { const value = spec.sections[key]; if (value && (!Array.isArray(value) || value.length)) { lines.push(`### ${label(key)}`, ''); if (Array.isArray(value)) for (const v of value) lines.push(`- ${v}`); else lines.push(String(value)); lines.push(''); } }
    if (spec.evidence) lines.push('## Verification evidence', '', spec.evidence, '');
    lines.push('---', '', `Exported from Shall Control Center Smart Spec Builder · ${now()} · specification ${spec.id} v${spec.version}. This is an owner-authored structured spec export, not a PDF/print layout or a claim that the specification is implemented.`, '');
    return lines.join('\n');
  }
  get(id) { return this.#view(this.#row(id), true); }
  list({ projectId = null, status = null } = {}) {
    let sql = 'SELECT * FROM specifications WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY updated_at DESC LIMIT 300';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r, false));
  }
  versions(id) {
    if (!this.#row(id)) throw new Error('spec not found');
    return this.db.prepare('SELECT * FROM spec_versions WHERE spec_id = ? ORDER BY version ASC').all(id).map((v) => ({
      id: v.id, specId: v.spec_id, version: v.version, title: v.title, idea: v.idea, status: v.status,
      sections: parse(v.sections_json, {}), requirements: parse(v.requirements_json, []), changedBy: v.changed_by, changeReason: v.change_reason ?? null, createdAt: v.created_at,
    }));
  }
  update(id, { title, idea, sections, requirements, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('spec not found');
    if (!['DRAFT','REVIEW','REFINE'].includes(row.status)) throw new Error(`spec is ${row.status}; approved or later specifications cannot be edited (create a new draft)`);
    const nextTitle = title === undefined ? row.title : text(title, 'title', 240, true);
    const nextIdea = idea === undefined ? row.idea : text(idea, 'idea', 8000, true);
    const nextSections = sections === undefined ? row.sections_json : JSON.stringify(normalizeSections(sections));
    const nextReqs = requirements === undefined ? null : normalizeRequirements(requirements);
    const at = now(); const nextVersion = row.version + 1;
    this.db.prepare('UPDATE specifications SET title=?, idea=?, sections_json=?, version=?, updated_at=? WHERE id=?').run(nextTitle, nextIdea, nextSections, nextVersion, at, id);
    if (nextReqs) { this.db.prepare('DELETE FROM spec_requirements WHERE spec_id = ?').run(id); this.#insertRequirements(id, row.project_id, nextReqs, at); }
    this.#snapshot(this.#row(id), actor || 'owner', 'edited');
    return this.get(id);
  }
  transition(id, { to, actor = 'owner', note = null, evidence = null, approval = null } = {}) {
    const row = this.#row(id); if (!row) throw new Error('spec not found');
    if (!STATUSES.includes(to)) throw new Error(`invalid spec status: ${to}`);
    if (!TRANSITIONS[row.status]?.includes(to)) throw new Error(`invalid spec transition ${row.status} → ${to}`);
    const noteText = text(note, 'note', 2000); const evidenceText = text(evidence, 'evidence', 8000);
    const reqs = this.#requirements(id);
    let approver = null;
    if (to === 'APPROVE') {
      approver = this.#approvedBy(row, actor, approval);
      if (!approver) throw new Error('specification approval requires the owner or an authorized project approver');
      if (reqs.filter((r) => r.classification === 'unresolved_decision').length) throw new Error('resolve all unresolved_decision requirements or move them out_of_scope before approval');
      if (!reqs.some((r) => r.classification === 'owner_requested')) throw new Error('approval requires at least one owner_requested requirement');
    }
    if (to === 'VERIFY' && !evidenceText) throw new Error('VERIFY requires evidence');
    const at = now(); const version = row.version + 1;
    if (to === 'APPROVE') this.db.prepare('UPDATE specifications SET status=?, version=?, approved_by=?, approved_at=?, updated_at=? WHERE id=?').run(to, version, approver, at, at, id);
    else this.db.prepare('UPDATE specifications SET status=?, version=?, evidence=COALESCE(?, evidence), updated_at=? WHERE id=?').run(to, version, evidenceText, at, id);
    this.#snapshot(this.#row(id), actor || 'owner', noteText || `status ${row.status} → ${to}`);
    return this.get(id);
  }
  createMission(id, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('spec not found');
    if (row.mission_id) throw new Error('a mission is already linked to this specification');
    if (!['APPROVE','PLAN','EXECUTE','VERIFY'].includes(row.status)) throw new Error('mission creation requires an approved specification');
    const reqs = this.#requirements(id); const sections = parse(row.sections_json, {});
    const ownerReqs = reqs.filter((r) => r.classification === 'owner_requested');
    if (!ownerReqs.length) throw new Error('no owner_requested requirements to promote');
    const outOfScope = reqs.filter((r) => r.classification === 'out_of_scope').map((r) => r.wording);
    const successCriteria = sectionLines(sections.acceptanceCriteria);
    const mission = this.missions.create({
      projectId: row.project_id, title: row.title,
      businessJustification: (typeof sections.businessJustification === 'string' ? sections.businessJustification : null) || row.idea.slice(0, 2000),
      scope: [typeof sections.objective === 'string' ? sections.objective : null, ...sectionLines(sections.functionalRequirements), ...ownerReqs.map((r) => `${r.key}: ${r.wording}`)].filter(Boolean).join('\n').slice(0, 4000) || row.idea.slice(0, 4000),
      exclusions: outOfScope.join('\n').slice(0, 4000) || 'Only the owner_requested requirements approved in this specification; suggestions, assumptions and unresolved decisions are not promoted.',
      successCriteria, dependencies: reqs.filter((r) => r.classification === 'derived_technical_dependency').map((r) => r.wording),
      owner: actor || 'owner', verificationPolicy: 'Independent verification required', stopConditions: 'Owner denies scope; additional spend > $0; repeated failures', escalationPolicy: 'Ask owner for unresolved decisions or scope changes', resourceLimits: { maxSpendUsd: 0 }, autonomyLevel: 'L1', actor,
    });
    const at = now(); const version = row.version + 1;
    this.db.prepare('UPDATE specifications SET mission_id=?, version=?, updated_at=? WHERE id=?').run(mission.id, version, at, id);
    this.#snapshot(this.#row(id), actor || 'owner', `mission ${mission.id} linked from approved scope`);
    return { spec: this.get(id), mission };
  }
}

export const SPEC_SECTIONS = SECTIONS;
export const SPEC_CLASSIFICATIONS = CLASSIFICATIONS;
