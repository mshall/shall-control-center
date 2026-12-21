// V5 Session Handoff — versioned, project-scoped context packages built from
// authorized canonical records. A package transfers context, never permission.
import { randomUUID, createHash } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const plainObject = (value, name) => {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be a JSON object`);
  if (JSON.stringify(value).length > 4000) throw new Error(`${name} is too large`);
  return JSON.parse(JSON.stringify(value));
};
const hashOf = (packageJson) => createHash('sha256').update(packageJson).digest('hex');
const CLASSIFICATIONS = ['project_internal','project_confidential','local_only'];

export class SessionHandoffService {
  constructor(db) { this.db = db; }
  #row(id) { return this.db.prepare('SELECT * FROM handoff_packages WHERE id = ?').get(id) ?? null; }
  #meta(row) {
    return {
      id: row.id, projectId: row.project_id, promptId: row.prompt_id ?? null, version: row.version, status: row.status,
      targetAgent: row.target_agent ?? null, targetProvider: row.target_provider ?? null, dataClassification: row.data_classification,
      objective: row.objective, exclusions: row.exclusions ?? null, packageHash: row.package_hash,
      resourceBudget: parse(row.resource_budget_json, {}), createdBy: row.created_by, claimedAt: row.claimed_at ?? null,
      revokedAt: row.revoked_at ?? null, revokedReason: row.revoked_reason ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  #view(row) {
    if (!row) return null;
    const pkg = parse(row.package_json, null);
    const hashValid = hashOf(row.package_json) === row.package_hash;
    return { ...this.#meta(row), package: pkg, packageHashValid: hashValid };
  }
  #event(handoffId, type, actor, detail = {}) {
    this.db.prepare('INSERT INTO handoff_events (id,handoff_id,type,actor,detail_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(`he_${randomUUID().slice(0, 12)}`, handoffId, type, actor || 'owner', JSON.stringify(detail), now());
  }
  create({ projectId, promptId = null, targetAgent = null, targetProvider = null, dataClassification = 'project_confidential', exclusions = null, resourceBudget = {}, actor = 'owner' } = {}) {
    const project = this.db.prepare('SELECT id, name FROM projects WHERE id = ?').get(projectId);
    if (!project) throw new Error('project not found');
    let prompt = null;
    if (promptId) { prompt = this.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId); if (!prompt || prompt.project_id !== projectId) throw new Error('prompt not found in the explicit project'); }
    if (!CLASSIFICATIONS.includes(dataClassification)) throw new Error('dataClassification is invalid');
    const budget = plainObject(resourceBudget, 'resourceBudget');
    if (budget.maxSpendUsd !== undefined && Number(budget.maxSpendUsd) !== 0) throw new Error('handoff cannot authorize additional spending; maxSpendUsd must be 0');
    if (budget.maxSpendUsd === undefined) budget.maxSpendUsd = 0;
    const targetA = text(targetAgent, 'targetAgent', 160); const targetP = text(targetProvider, 'targetProvider', 160);
    const promptClause = promptId ? 'prompt_id = ?' : 'prompt_id IS NULL';
    const version = (this.db.prepare(`SELECT COALESCE(MAX(version),0) v FROM handoff_packages WHERE project_id = ? AND ${promptClause}`).get(projectId, ...(promptId ? [promptId] : [])).v ?? 0) + 1;
    const objective = prompt ? (prompt.title?.trim() || prompt.prompt_text.trim().slice(0, 200)) : `Project handoff: ${project.name}`;
    const requirements = promptId ? this.db.prepare('SELECT id, requirement_key, wording, human_readable, status, assigned_agent, evidence, verified_by, tests_json, files_json, commits_json, updated_at FROM prompt_requirements WHERE prompt_id = ? AND project_id = ? ORDER BY created_at ASC').all(promptId, projectId) : [];
    const criteria = promptId ? this.db.prepare("SELECT id, criterion, why_it_matters, weight, status, evidence, verified_by, verified_at, scope_state FROM acceptance_criteria WHERE prompt_id = ? AND project_id = ? AND scope_state <> 'removed' ORDER BY created_at ASC").all(promptId, projectId) : [];
    const revisions = promptId ? this.db.prepare('SELECT id, version, title, prompt_text, changed_by, created_at FROM prompt_revisions WHERE prompt_id = ? ORDER BY version ASC').all(promptId) : [];
    const actions = this.db.prepare(`SELECT id, prompt_id, title, kind, detail, status, created_at FROM action_items
      WHERE project_id = ? AND status = 'open' ${promptId ? 'AND prompt_id = ?' : ''} ORDER BY created_at ASC LIMIT 50`).all(projectId, ...(promptId ? [promptId] : []));
    const checkpoints = this.db.prepare(`SELECT c.id, c.work_item_id, c.status, c.milestone, c.git_rev, c.branch, c.worktree, c.changed_files_json, c.summary_json, c.created_at
      FROM checkpoints c JOIN work_items wi ON wi.id = c.work_item_id WHERE wi.project_id = ? ORDER BY c.created_at DESC LIMIT 10`).all(projectId).map((c) => ({ ...c, changed_files: parse(c.changed_files_json, []), summary: parse(c.summary_json, {}) }));
    const runs = this.db.prepare(`SELECT r.id, r.prompt_id, r.title, r.status, r.reviewer, r.independence_confirmed, r.summary, r.completed_at, r.created_at,
        (SELECT COUNT(*) FROM verification_findings f WHERE f.run_id = r.id AND f.status IN ('open','fixed')) open_or_unverified_findings
      FROM verification_runs r WHERE r.project_id = ? ${promptId ? 'AND r.prompt_id = ?' : ''} ORDER BY r.created_at DESC LIMIT 10`).all(projectId, ...(promptId ? [promptId] : []));
    const openCriteria = criteria.filter((c) => c.status !== 'verified');
    const openRequirements = requirements.filter((r) => !['verified','superseded'].includes(r.status));
    const nextRecommendedAction = actions.length ? `Resolve owner action: ${actions[0].title}`
      : openCriteria.length ? `Address unverified acceptance criterion: ${openCriteria[0].criterion}`
        : openRequirements.length ? `Address requirement ${openRequirements[0].requirement_key}: ${openRequirements[0].wording}`
          : 'Review the package and continue from the latest recorded state within separately authorized permissions.';
    const pkg = {
      schemaVersion: 1, generatedAt: now(), project: { id: project.id, name: project.name },
      objective, ownerInstructions: prompt?.prompt_text ?? null,
      prompt: prompt ? { id: prompt.id, title: prompt.title ?? null, status: prompt.status, mode: prompt.mode ?? null, priority: prompt.priority, error: prompt.error ?? null, outputText: prompt.output_text ?? null, createdAt: prompt.created_at, updatedAt: prompt.updated_at ?? prompt.created_at } : null,
      revisions,
      requirements: requirements.map((r) => ({ ...r, tests: parse(r.tests_json, []), files: parse(r.files_json, []), commits: parse(r.commits_json, []), tests_json: undefined, files_json: undefined, commits_json: undefined })),
      acceptanceCriteria: criteria,
      decisions: [], // no decision register is linked in this slice; never invent decisions
      completedSteps: prompt ? parse(prompt.steps_json, []) : [],
      outstandingWork: { acceptanceCriteria: openCriteria, requirements: openRequirements, actionItems: actions },
      failedAttempts: prompt?.error ? [{ promptId: prompt.id, status: prompt.status, error: prompt.error }] : [],
      checkpoints,
      verificationRuns: runs,
      testResultsAndEvidence: { criteriaEvidence: criteria.filter((c) => c.evidence).map((c) => ({ id: c.id, evidence: c.evidence, verifiedBy: c.verified_by })), requirementEvidence: requirements.filter((r) => r.evidence).map((r) => ({ id: r.id, key: r.requirement_key, evidence: r.evidence, verifiedBy: r.verified_by })) },
      nextRecommendedAction,
      permissions: { authorizationGranted: false, projectId, dataClassification, note: 'This package transfers context only. The receiving agent must be separately authorized by runtime project, tool and cost policy.' },
      excludedByPolicy: ['hidden provider reasoning', 'secrets and credentials', 'unrelated project information', 'unauthorized conversation history'],
      exclusions: text(exclusions, 'exclusions', 4000),
      resourceBudget: budget,
    };
    const packageJson = JSON.stringify(pkg); const hash = hashOf(packageJson); const id = `ho_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare(`INSERT INTO handoff_packages (id,project_id,prompt_id,version,status,target_agent,target_provider,data_classification,objective,exclusions,package_json,package_hash,resource_budget_json,created_by,created_at,updated_at)
      VALUES (?,?,?,?,'ready',?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, promptId, version, targetA, targetP, dataClassification, objective, text(exclusions, 'exclusions', 4000), packageJson, hash, JSON.stringify(budget), actor || 'owner', at, at);
    this.#event(id, 'created', actor || 'owner', { version, targetAgent: targetA, targetProvider: targetP, dataClassification, packageHash: hash });
    return this.get(id);
  }
  get(id) { return this.#view(this.#row(id)); }
  list({ projectId = null, promptId = null, status = null } = {}) {
    let sql = 'SELECT * FROM handoff_packages WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (promptId) { sql += ' AND prompt_id = ?'; args.push(promptId); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    sql += ' ORDER BY created_at DESC, version DESC LIMIT 200';
    return this.db.prepare(sql).all(...args).map((r) => this.#meta(r));
  }
  events(id) {
    if (!this.#row(id)) throw new Error('handoff not found');
    return this.db.prepare('SELECT * FROM handoff_events WHERE handoff_id = ? ORDER BY created_at ASC, rowid ASC').all(id).map((e) => ({ id: e.id, handoffId: e.handoff_id, type: e.type, actor: e.actor, detail: parse(e.detail_json, {}), createdAt: e.created_at }));
  }
  claim(id, { agent, provider = null } = {}) {
    const row = this.#row(id); if (!row) throw new Error('handoff not found');
    const who = text(agent, 'agent', 160, true);
    if (row.status !== 'ready') throw new Error(`handoff is ${row.status}; only a ready package can be claimed`);
    if (row.target_agent && row.target_agent !== who) throw new Error(`handoff is reserved for ${row.target_agent}`);
    const at = now();
    this.db.prepare("UPDATE handoff_packages SET status='claimed', target_agent=?, target_provider=COALESCE(?, target_provider), claimed_at=?, updated_at=? WHERE id=?").run(who, text(provider, 'provider', 160), at, at, id);
    this.#event(id, 'claimed', who, { agent: who, provider: provider ?? row.target_provider ?? null });
    return this.get(id);
  }
  revoke(id, { reason, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('handoff not found');
    if (row.status === 'revoked') throw new Error('handoff is already revoked');
    const why = text(reason, 'reason', 2000, true); const at = now();
    this.db.prepare("UPDATE handoff_packages SET status='revoked', revoked_at=?, revoked_reason=?, updated_at=? WHERE id=?").run(at, why, at, id);
    this.#event(id, 'revoked', actor, { reason: why });
    return this.get(id);
  }
  assertOwner(id, { agent } = {}) {
    const row = this.#row(id); if (!row) throw new Error('handoff not found');
    if (row.status !== 'claimed') throw new Error(`handoff is ${row.status}; execution ownership is not claimed`);
    if (!agent || row.target_agent !== agent) throw new Error('agent does not hold execution ownership for this handoff');
    return { valid: true, handoffId: id, agent, projectId: row.project_id };
  }
  verify(id) {
    const row = this.#row(id); if (!row) throw new Error('handoff not found');
    const actualHash = hashOf(row.package_json); const pkg = parse(row.package_json, null);
    const required = ['schemaVersion','generatedAt','project','objective','permissions','excludedByPolicy','resourceBudget'];
    const missing = required.filter((k) => !pkg || pkg[k] === undefined || pkg[k] === null);
    return { handoffId: id, valid: actualHash === row.package_hash && missing.length === 0, expectedHash: row.package_hash, actualHash, missingFields: missing };
  }
}
