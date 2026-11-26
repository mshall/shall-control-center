// shall-workforce — the AI Engineering Organization (WORKFORCE_EXTENSION_SPEC §2–§8).
// Deterministic and provider-independent: roles never bind to a specific LLM,
// routing preferences are soft and overridable, everything is versioned.
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_DEPARTMENTS, DEFAULT_ROLES, DEFAULT_TEAM_TEMPLATES,
  DEFAULT_ROUTING_PREFS, DEFAULT_WORKLOAD_TARGETS, DEFAULT_WORKFORCE_SETTINGS,
} from './catalogue.js';

const id = (p) => `${p}_${randomUUID().slice(0, 8)}`;
const now = () => new Date().toISOString();

export class WorkforceService {
  constructor(db) { this.db = db; }

  /** Idempotent seed of departments, roles, templates, routing prefs, targets, settings. */
  seed({ changedBy = 'system' } = {}) {
    const db = this.db;
    const depIns = db.prepare(`INSERT INTO departments (id, slug, name, mission, position) VALUES (?,?,?,?,?)
      ON CONFLICT(slug) DO NOTHING`);
    const depId = {};
    for (const d of DEFAULT_DEPARTMENTS) {
      depIns.run(id('dep'), d.slug, d.name, d.mission, d.position);
      depId[d.slug] = db.prepare('SELECT id FROM departments WHERE slug = ?').get(d.slug).id;
    }
    const roleIns = db.prepare(`INSERT INTO agent_roles
      (id, department_id, slug, name, icon, summary, responsibilities, skills)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(slug) DO NOTHING`);
    const roleId = {};
    for (const r of DEFAULT_ROLES) {
      roleIns.run(id('role'), depId[r.department], r.slug, r.name, r.icon, r.summary, r.summary, JSON.stringify(r.skills));
      roleId[r.slug] = db.prepare('SELECT id FROM agent_roles WHERE slug = ?').get(r.slug).id;
    }
    const tplIns = db.prepare(`INSERT INTO team_templates (id, slug, name, description, role_slugs) VALUES (?,?,?,?,?)
      ON CONFLICT(slug) DO NOTHING`);
    for (const t of DEFAULT_TEAM_TEMPLATES) tplIns.run(id('tpl'), t.slug, t.name, t.description, JSON.stringify(t.roles));
    const prefIns = db.prepare(`INSERT INTO routing_prefs (id, role_id, preferred, alternatives) VALUES (?,?,?,?)
      ON CONFLICT(role_id) DO NOTHING`);
    for (const [slug, preferred, alts] of DEFAULT_ROUTING_PREFS) {
      if (roleId[slug]) prefIns.run(id('rp'), roleId[slug], preferred, JSON.stringify(alts));
    }
    const tgtIns = db.prepare(`INSERT INTO workload_targets (id, scope, scope_id, provider, pct) VALUES (?,?,?,?,?)
      ON CONFLICT(scope, scope_id, provider) DO NOTHING`);
    for (const [provider, pct] of DEFAULT_WORKLOAD_TARGETS) tgtIns.run(id('wt'), 'global', '*', provider, pct);
    const setIns = db.prepare('INSERT INTO workforce_settings (key, value_json) VALUES (?,?) ON CONFLICT(key) DO NOTHING');
    for (const [k, v] of Object.entries(DEFAULT_WORKFORCE_SETTINGS)) setIns.run(k, JSON.stringify(v));
    return this.stats();
  }

  stats() {
    const db = this.db;
    return {
      departments: db.prepare('SELECT COUNT(*) c FROM departments WHERE enabled = 1').get().c,
      roles: db.prepare('SELECT COUNT(*) c FROM agent_roles WHERE archived = 0').get().c,
      rolesEnabled: db.prepare('SELECT COUNT(*) c FROM agent_roles WHERE enabled = 1 AND archived = 0').get().c,
      templates: db.prepare('SELECT COUNT(*) c FROM team_templates').get().c,
      routingPrefs: db.prepare('SELECT COUNT(*) c FROM routing_prefs').get().c,
    };
  }

  // --- Org structure -------------------------------------------------------
  orgChart() {
    const db = this.db;
    const deps = db.prepare('SELECT * FROM departments ORDER BY position').all();
    const roles = db.prepare(`SELECT r.*, (SELECT COUNT(*) FROM project_teams pt WHERE pt.role_id = r.id) projects
      FROM agent_roles r WHERE r.archived = 0 ORDER BY r.name`).all();
    const byDep = {};
    for (const r of roles) (byDep[r.department_id] ??= []).push({ ...r, skills: JSON.parse(r.skills) });
    return {
      owner: { kind: 'human', name: 'Owner', note: 'ultimate decision-maker; production authorization' },
      orchestrator: roles.find((r) => r.slug === 'chief-orchestrator') ?? null,
      departments: deps.map((d) => ({ ...d, roles: byDep[d.id] ?? [] })),
    };
  }

  listRoles({ department, includeArchived = false } = {}) {
    let sql = `SELECT r.*, d.slug department, d.name department_name FROM agent_roles r
      JOIN departments d ON d.id = r.department_id`;
    const args = [];
    const where = [];
    if (!includeArchived) where.push('r.archived = 0');
    if (department) { where.push('d.slug = ?'); args.push(department); }
    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    return this.db.prepare(sql + ' ORDER BY d.position, r.name').all(...args)
      .map((r) => ({ ...r, skills: JSON.parse(r.skills) }));
  }

  getRole(slugOrId) {
    const r = this.db.prepare(`SELECT r.*, d.slug department FROM agent_roles r JOIN departments d ON d.id = r.department_id
      WHERE r.slug = ? OR r.id = ?`).get(slugOrId, slugOrId);
    if (!r) throw new Error(`role not found: ${slugOrId}`);
    return { ...r, skills: JSON.parse(r.skills) };
  }

  #snapshot(roleId, changedBy) {
    const r = this.db.prepare('SELECT * FROM agent_roles WHERE id = ?').get(roleId);
    // One snapshot per version; the earliest capture of a version wins.
    this.db.prepare('INSERT INTO agent_role_versions (id, role_id, version, snapshot_json, changed_by) VALUES (?,?,?,?,?) ON CONFLICT(role_id, version) DO NOTHING')
      .run(id('rv'), roleId, r.version, JSON.stringify(r), changedBy);
  }

  createRole({ departmentSlug, slug, name, icon = '🤖', summary = '', responsibilities = '', skills = [], promptTemplate = '', changedBy = 'owner' }) {
    const dep = this.db.prepare('SELECT id FROM departments WHERE slug = ?').get(departmentSlug);
    if (!dep) throw new Error(`department not found: ${departmentSlug}`);
    if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('slug must be lowercase-kebab');
    const rid = id('role');
    this.db.prepare(`INSERT INTO agent_roles (id, department_id, slug, name, icon, summary, responsibilities, skills, prompt_template)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(rid, dep.id, slug, name, icon, summary, responsibilities, JSON.stringify(skills), promptTemplate);
    this.#snapshot(rid, changedBy);
    return this.getRole(rid);
  }

  updateRole(slugOrId, patch, { changedBy = 'owner' } = {}) {
    const r = this.getRole(slugOrId);
    this.#snapshot(r.id, changedBy); // preserve pre-change version
    const fields = {
      name: 'name', icon: 'icon', summary: 'summary', responsibilities: 'responsibilities',
      promptTemplate: 'prompt_template', maxConcurrency: 'max_concurrency',
    };
    const sets = [], args = [];
    for (const [k, col] of Object.entries(fields)) {
      if (patch[k] !== undefined) { sets.push(`${col} = ?`); args.push(patch[k]); }
    }
    if (patch.skills !== undefined) { sets.push('skills = ?'); args.push(JSON.stringify(patch.skills)); }
    if (patch.permissions !== undefined) { sets.push('permissions_json = ?'); args.push(JSON.stringify(patch.permissions)); }
    if (patch.quality !== undefined) { sets.push('quality_json = ?'); args.push(JSON.stringify(patch.quality)); }
    if (patch.enabled !== undefined) { sets.push('enabled = ?'); args.push(patch.enabled ? 1 : 0); }
    if (!sets.length) return r;
    sets.push("version = version + 1", "updated_at = ?");
    args.push(now(), r.id);
    this.db.prepare(`UPDATE agent_roles SET ${sets.join(', ')} WHERE id = ?`).run(...args);
    return this.getRole(r.id);
  }

  cloneRole(slugOrId, { slug, name, changedBy = 'owner' } = {}) {
    const r = this.getRole(slugOrId);
    return this.createRole({
      departmentSlug: r.department, slug, name: name ?? `${r.name} (copy)`,
      icon: r.icon, summary: r.summary, responsibilities: r.responsibilities,
      skills: r.skills, promptTemplate: r.prompt_template, changedBy,
    });
  }

  archiveRole(slugOrId, { changedBy = 'owner' } = {}) {
    const r = this.getRole(slugOrId);
    this.#snapshot(r.id, changedBy);
    this.db.prepare('UPDATE agent_roles SET archived = 1, enabled = 0, version = version + 1, updated_at = ? WHERE id = ?').run(now(), r.id);
    return this.getRole(r.id);
  }

  restoreRoleVersion(slugOrId, version, { changedBy = 'owner' } = {}) {
    const r = this.getRole(slugOrId);
    const v = this.db.prepare('SELECT * FROM agent_role_versions WHERE role_id = ? AND version = ?').get(r.id, version);
    if (!v) throw new Error(`version ${version} not found for role ${r.slug}`);
    const s = JSON.parse(v.snapshot_json);
    this.#snapshot(r.id, changedBy);
    this.db.prepare(`UPDATE agent_roles SET name=?, icon=?, summary=?, responsibilities=?, skills=?, prompt_template=?,
      permissions_json=?, quality_json=?, escalation_json=?, max_concurrency=?, enabled=?, archived=0,
      version = version + 1, updated_at = ? WHERE id = ?`)
      .run(s.name, s.icon, s.summary, s.responsibilities, s.skills, s.prompt_template,
        s.permissions_json, s.quality_json, s.escalation_json, s.max_concurrency, s.enabled, now(), r.id);
    return this.getRole(r.id);
  }

  roleVersions(slugOrId) {
    const r = this.getRole(slugOrId);
    return this.db.prepare('SELECT version, changed_by, changed_at FROM agent_role_versions WHERE role_id = ? ORDER BY version DESC').all(r.id);
  }

  // --- Team templates & project teams --------------------------------------
  listTemplates() {
    return this.db.prepare('SELECT * FROM team_templates ORDER BY name').all()
      .map((t) => ({ ...t, role_slugs: JSON.parse(t.role_slugs) }));
  }

  /** Apply a template to a project (idempotent). Shared roles keep isolated contexts. */
  applyTemplate(projectId, templateSlug) {
    const t = this.db.prepare('SELECT * FROM team_templates WHERE slug = ?').get(templateSlug);
    if (!t) throw new Error(`template not found: ${templateSlug}`);
    const roleSlugs = JSON.parse(t.role_slugs);
    const ins = this.db.prepare('INSERT INTO project_teams (id, project_id, template_id, role_id) VALUES (?,?,?,?) ON CONFLICT(project_id, role_id) DO NOTHING');
    let added = 0;
    for (const slug of roleSlugs) {
      const role = this.db.prepare('SELECT id FROM agent_roles WHERE slug = ? AND archived = 0').get(slug);
      if (!role) continue;
      try {
        added += ins.run(id('pt'), projectId, t.id, role.id).changes;
      } catch (e) {
        throw new Error(`applyTemplate insert failed for slug=${slug} project=${projectId} tpl=${t.id} role=${role.id}: ${e.message}`);
      }
    }
    return { projectId, template: templateSlug, rolesAdded: added, rolesTotal: roleSlugs.length };
  }

  projectTeam(projectId) {
    return this.db.prepare(`SELECT pt.*, r.slug, r.name, r.icon, d.slug department FROM project_teams pt
      JOIN agent_roles r ON r.id = pt.role_id JOIN departments d ON d.id = r.department_id
      WHERE pt.project_id = ? ORDER BY d.position, r.name`).all(projectId);
  }

  // --- Routing preferences (soft, never hard-coupled) ----------------------
  getRoutingPref(slugOrId) {
    const r = this.getRole(slugOrId);
    const p = this.db.prepare('SELECT * FROM routing_prefs WHERE role_id = ?').get(r.id);
    return p ? { ...p, alternatives: JSON.parse(p.alternatives) } : null;
  }

  setRoutingPref(slugOrId, patch) {
    const r = this.getRole(slugOrId);
    const existing = this.db.prepare('SELECT * FROM routing_prefs WHERE role_id = ?').get(r.id);
    const cur = existing ?? { preferred: null, alternatives: '[]', local_only: 0, routing_mode: 'automatic', min_benchmark: null, max_cost_class: null, max_classification: null };
    const next = {
      preferred: patch.preferred !== undefined ? patch.preferred : cur.preferred,
      alternatives: patch.alternatives !== undefined ? JSON.stringify(patch.alternatives) : cur.alternatives,
      local_only: patch.localOnly !== undefined ? (patch.localOnly ? 1 : 0) : cur.local_only,
      routing_mode: patch.routingMode ?? cur.routing_mode,
      min_benchmark: patch.minBenchmark !== undefined ? patch.minBenchmark : cur.min_benchmark,
      max_cost_class: patch.maxCostClass !== undefined ? patch.maxCostClass : cur.max_cost_class,
      max_classification: patch.maxClassification !== undefined ? patch.maxClassification : cur.max_classification,
    };
    this.db.prepare(`INSERT INTO routing_prefs (id, role_id, preferred, alternatives, local_only, routing_mode, min_benchmark, max_cost_class, max_classification, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(role_id) DO UPDATE SET preferred=excluded.preferred, alternatives=excluded.alternatives,
        local_only=excluded.local_only, routing_mode=excluded.routing_mode, min_benchmark=excluded.min_benchmark,
        max_cost_class=excluded.max_cost_class, max_classification=excluded.max_classification, updated_at=excluded.updated_at`)
      .run(existing?.id ?? id('rp'), r.id, next.preferred, next.alternatives, next.local_only, next.routing_mode,
        next.min_benchmark, next.max_cost_class, next.max_classification, now());
    return this.getRoutingPref(r.id);
  }

  /** The full LLM assignment matrix: every enabled role × its pref + live eligibility flags. */
  assignmentMatrix(providerStatus = {}) {
    const roles = this.listRoles().filter((r) => r.enabled);
    const prefStmt = this.db.prepare('SELECT * FROM routing_prefs WHERE role_id = ?');
    return roles.map((r) => {
      const p = prefStmt.get(r.id);
      const pref = p ? { ...p, alternatives: JSON.parse(p.alternatives) } : null;
      const candidates = [pref?.preferred, ...(pref?.alternatives ?? [])].filter(Boolean);
      return {
        role: { id: r.id, slug: r.slug, name: r.name, icon: r.icon, department: r.department },
        pref: pref ? { preferred: pref.preferred, alternatives: pref.alternatives, localOnly: !!pref.local_only, routingMode: pref.routing_mode, minBenchmark: pref.min_benchmark, maxCostClass: pref.max_cost_class, maxClassification: pref.max_classification } : null,
        eligibility: candidates.map((k) => ({ provider: k, status: providerStatus[k] ?? 'unknown' })),
      };
    });
  }

  restoreRecommendedRouting() {
    const roleId = {};
    for (const row of this.db.prepare('SELECT id, slug FROM agent_roles').all()) roleId[row.slug] = row.id;
    const up = this.db.prepare(`UPDATE routing_prefs SET preferred = ?, alternatives = ?, local_only = 0, routing_mode = 'automatic', updated_at = ? WHERE role_id = ?`);
    let restored = 0;
    for (const [slug, preferred, alts] of DEFAULT_ROUTING_PREFS) {
      if (roleId[slug]) restored += up.run(preferred, JSON.stringify(alts), now(), roleId[slug]).changes;
    }
    return { restored };
  }

  // --- Workload targets -----------------------------------------------------
  listTargets(scope = null, scopeId = null) {
    let sql = 'SELECT * FROM workload_targets';
    const args = [];
    if (scope) { sql += ' WHERE scope = ?'; args.push(scope); }
    if (scopeId) { sql += (args.length ? ' AND' : ' WHERE') + ' scope_id = ?'; args.push(scopeId); }
    return this.db.prepare(sql + ' ORDER BY scope, scope_id, pct DESC').all(...args);
  }

  setTarget({ scope = 'global', scopeId = '*', provider, pct }) {
    if (!(pct >= 0 && pct <= 100)) throw new Error('pct must be 0–100');
    this.db.prepare(`INSERT INTO workload_targets (id, scope, scope_id, provider, pct) VALUES (?,?,?,?,?)
      ON CONFLICT(scope, scope_id, provider) DO UPDATE SET pct = excluded.pct`).run(id('wt'), scope, scopeId, provider, pct);
    return this.listTargets(scope, scopeId);
  }

  /** Actual allocation from real dispatch history (routing_decisions), never estimated. */
  actualAllocation() {
    const rows = this.db.prepare(`SELECT json_extract(capacity_json, '$.kind') provider, COUNT(*) n
      FROM routing_decisions WHERE json_extract(capacity_json, '$.kind') IS NOT NULL GROUP BY 1`).all();
    const total = rows.reduce((s, r) => s + r.n, 0);
    return { total, byProvider: rows.map((r) => ({ provider: r.provider, count: r.n, pct: total ? Math.round((r.n / total) * 1000) / 10 : 0 })) };
  }

  // --- Settings -------------------------------------------------------------
  getSetting(key) {
    const r = this.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key);
    return r ? JSON.parse(r.value_json) : null;
  }
  setSetting(key, value) {
    this.db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(key, JSON.stringify(value), now());
    return value;
  }
}

export {
  DEFAULT_DEPARTMENTS, DEFAULT_ROLES, DEFAULT_TEAM_TEMPLATES,
  DEFAULT_ROUTING_PREFS, DEFAULT_WORKLOAD_TARGETS, DEFAULT_WORKFORCE_SETTINGS,
};
