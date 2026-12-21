// V5 Startup Templates — reusable generic project configurations with
// preview/version/export/import and safe project instantiation.
import { randomUUID } from 'node:crypto';
import { SpecService, SPEC_CLASSIFICATIONS } from './specs.js';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
export const TEMPLATE_CATEGORIES = ['healthcare_platform','banking_fintech','saas','marketplace','ecommerce','mobile_app','enterprise_app','ai_product','internal_platform','personal_app','custom'];
const CONFIG_KEYS = ['productBrief','businessModelAssumptions','objectives','personas','requirements','architectureProposal','repositoryStructure','engineeringStandards','designSystem','apiConventions','databaseConventions','testingStrategy','ciCd','environmentStructure','workforce','initialBacklog','roadmap','documentation','costAssumptions','acceptanceCriteria'];
const LIST_KEYS = ['objectives','personas','workforce','initialBacklog','roadmap','acceptanceCriteria'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const stringList = (value, name, max = 100) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string' || v.length > 1000)) throw new Error(`${name} must be an array of strings`);
  return value.map((v) => v.trim()).filter(Boolean);
};
const normalizeConfig = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('template config must be an object');
  const out = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!CONFIG_KEYS.includes(key)) throw new Error(`unknown template config key: ${key}`);
    if (key === 'requirements') {
      if (!Array.isArray(raw) || raw.length > 200) throw new Error('requirements must be an array of at most 200 items');
      out.requirements = raw.map((r) => {
        const obj = typeof r === 'string' ? { wording: r } : r;
        if (!obj || typeof obj !== 'object') throw new Error('template requirement must be text or object');
        const classification = obj.classification ?? 'suggested_improvement';
        if (!SPEC_CLASSIFICATIONS.includes(classification)) throw new Error('invalid template requirement classification');
        return { wording: text(obj.wording, 'requirement wording', 2000, true), classification };
      });
    } else if (LIST_KEYS.includes(key)) out[key] = stringList(raw, key);
    else if (typeof raw === 'string') out[key] = raw.trim();
    else if (Array.isArray(raw) && raw.every((x) => typeof x === 'string')) out[key] = raw.map((x) => x.trim()).filter(Boolean);
    else throw new Error(`${key} must be text or an array of strings`);
  }
  if (JSON.stringify(out).length > 50000) throw new Error('template config is too large');
  return out;
};
const basePractices = {
  engineeringStandards: ['Keep project boundaries explicit; do not silently expand scope.', 'Preserve unrelated user changes and existing history.', 'Require evidence before verification claims.'],
  designSystem: ['Use reusable semantic tokens and components.', 'Design for accessible contrast, keyboard use and RTL/Arabic support.'],
  apiConventions: ['Version APIs and validate input at the boundary.', 'Return structured errors; never expose secrets.'],
  databaseConventions: ['Use forward-only migrations and backup before destructive changes.', 'Use parameterized queries and explicit indexes.'],
  testingStrategy: ['Cover unit, integration and browser user-journey behavior.', 'Record failing reproductions and independent verification evidence.'],
  ciCd: ['Run lint, type checks and relevant tests on pull requests.', 'Never force-push or bypass review controls.'],
  environmentStructure: ['Separate local/test/staging/production configuration; no paid or production action without explicit authorization.'],
  documentation: ['Maintain README, architecture decisions and operating/recovery notes.'],
  costAssumptions: ['Zero additional spending by default; local-first where practical.', 'Paid APIs or external publishing require explicit owner approval.'],
};
const builtin = (name, category, description, productBrief, overrides = {}) => ({
  name, category, description,
  config: {
    productBrief,
    businessModelAssumptions: 'Validate willingness to pay with synthetic or approved research before commitments; no revenue projection is asserted.',
    objectives: ['Define a measurable launch outcome', 'Protect users and company data by project scope'],
    personas: ['Primary operator', 'Business owner / decision maker'],
    requirements: [
      { wording: 'Define the first measurable end-to-end user journey', classification: 'suggested_improvement' },
      { wording: 'Persist required state and support explicit recovery', classification: 'derived_technical_dependency' },
      { wording: 'Document permissions and data boundaries', classification: 'assumption' },
    ],
    architectureProposal: 'Start as a modular monolith with explicit module boundaries; split only when measured operational need justifies it.',
    repositoryStructure: 'apps/ for user-facing applications, packages/ for shared domain/services, docs/ for decisions and operations, tests/ for cross-cutting journeys.',
    workforce: ['Product Manager', 'Solution Architect', 'Engineer', 'QA Engineer', 'Independent Reviewer'],
    initialBacklog: ['Confirm scope and explicit exclusions', 'Define acceptance criteria and evidence', 'Build the first end-to-end vertical slice'],
    roadmap: ['Discovery and specification', 'Vertical slice and tests', 'Independent verification and pilot'],
    acceptanceCriteria: ['The first user journey is verified with evidence', 'Access permissions and project isolation are tested'],
    ...basePractices, ...overrides,
  },
});
const BUILTINS = [
  builtin('SaaS Starter', 'saas', 'Generic multi-tenant subscription SaaS foundation', 'Create a B2B SaaS product with accounts, subscription plans and a clear onboarding journey.'),
  builtin('Mobile App Starter', 'mobile_app', 'Generic mobile-first product foundation', 'Create a mobile-first product with a focused core journey, responsive interface and offline-friendly states.'),
  builtin('AI Product Starter', 'ai_product', 'Generic AI product with privacy and evaluation guardrails', 'Create an AI product that keeps local-first operation, explicit provider policy and evidence-based evaluation.'),
  builtin('Healthcare Platform Starter', 'healthcare_platform', 'Generic healthcare workflow foundation; synthetic testing only', 'Create a healthcare workflow product with strict permissions, audit records and synthetic test data only.', { requirements: [{ wording: 'Use synthetic data outside explicit production authorization', classification: 'assumption' }, { wording: 'Record audit events for sensitive actions', classification: 'suggested_improvement' }], testingStrategy: ['Use synthetic patient records in isolated test environments only.', 'Independently verify privacy, permission and audit behavior.'] }),
  builtin('Internal Platform Starter', 'internal_platform', 'Generic internal tools and operations platform', 'Create an internal platform that simplifies a recurring operational workflow with measurable completions.'),
];

export class TemplateService {
  constructor(db) { this.db = db; this.specs = new SpecService(db); this.#builtins(); }
  #builtins() {
    const stmt = this.db.prepare('INSERT OR IGNORE INTO startup_templates (id,name,category,description,version,builtin,config_json,created_by,created_at,updated_at) VALUES (?,?,?,?,1,1,?,?,?,?)');
    const at = now();
    for (const b of BUILTINS) stmt.run(`tpl_builtin_${b.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, b.name, b.category, b.description, JSON.stringify(b.config), 'builtin', at, at);
  }
  #row(id) { return this.db.prepare('SELECT * FROM startup_templates WHERE id = ?').get(id) ?? null; }
  #view(row) {
    if (!row) return null;
    return { id: row.id, name: row.name, category: row.category, description: row.description ?? null, version: row.version, builtin: Boolean(row.builtin), config: parse(row.config_json, {}), createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at };
  }
  #latestVersion(name) { return this.db.prepare('SELECT COALESCE(MAX(version),0) v FROM startup_templates WHERE name = ?').get(name).v; }
  list({ category = null } = {}) {
    this.#builtins();
    let sql = `SELECT t.* FROM startup_templates t WHERE t.version = (SELECT MAX(x.version) FROM startup_templates x WHERE x.name = t.name)`;
    const args = []; if (category) { sql += ' AND t.category = ?'; args.push(category); }
    sql += ' ORDER BY t.builtin DESC, t.name ASC';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  get(id) { return this.#view(this.#row(id)); }
  preview(id) {
    const t = this.get(id); if (!t) throw new Error('template not found');
    return { template: t, wouldCreate: { project: { kind: 'greenfield', name: '<owner-supplied name>' }, specificationDraft: { sections: Object.keys(t.config).filter((k) => !['requirements'].includes(k)), requirementCount: t.config.requirements?.length ?? 0 } }, sideEffects: 'none', note: 'Preview reads the template only. No project, workspace, repository or external resource is created.' };
  }
  create({ name, category, description = null, config, createdBy = 'owner' } = {}) {
    const safeName = text(name, 'name', 160, true); const safeCategory = category;
    if (!TEMPLATE_CATEGORIES.includes(safeCategory)) throw new Error('invalid template category');
    const normalized = normalizeConfig(config); const version = this.#latestVersion(safeName) + 1;
    const id = `tpl_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO startup_templates (id,name,category,description,version,builtin,config_json,created_by,created_at,updated_at) VALUES (?,?,?,?,?,0,?,?,?,?)').run(id, safeName, safeCategory, text(description, 'description', 1000), version, JSON.stringify(normalized), createdBy || 'owner', at, at);
    return this.get(id);
  }
  createVersion(id, { config, description = undefined, category = undefined, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('template not found');
    if (!config) throw new Error('config is required for a new version');
    const normalized = normalizeConfig(config); const version = this.#latestVersion(row.name) + 1;
    const nextCategory = category ?? row.category; if (!TEMPLATE_CATEGORIES.includes(nextCategory)) throw new Error('invalid template category');
    const newId = `tpl_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO startup_templates (id,name,category,description,version,builtin,config_json,created_by,created_at,updated_at) VALUES (?,?,?,?,?,0,?,?,?,?)').run(newId, row.name, nextCategory, text(description ?? row.description, 'description', 1000), version, JSON.stringify(normalized), actor || 'owner', at, at);
    return this.get(newId);
  }
  duplicate(id, { name, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('template not found');
    return this.create({ name, category: row.category, description: row.description, config: parse(row.config_json, {}), createdBy: actor || 'owner' });
  }
  exportTemplate(id) {
    const t = this.get(id); if (!t) throw new Error('template not found');
    return { format: 'shall-template-v1', exportedAt: now(), name: t.name, category: t.category, description: t.description, version: t.version, config: t.config };
  }
  importTemplate({ template, name = undefined, actor = 'owner' } = {}) {
    const payload = template ?? null;
    if (!payload || payload.format !== 'shall-template-v1') throw new Error('template export must use format shall-template-v1');
    return this.create({ name: name ?? payload.name, category: payload.category, description: payload.description ?? null, config: payload.config, createdBy: actor || 'owner' });
  }
  instantiate(id, { name, workspaceId, kind = 'greenfield', actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('template not found');
    const safeName = text(name, 'project name', 160, true);
    if (!workspaceId || !this.db.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspaceId)) throw new Error('workspace not found');
    if (!['greenfield','existing'].includes(kind)) throw new Error('kind must be greenfield or existing');
    const config = parse(row.config_json, {}); const at = now(); const projectId = `p_${randomUUID().slice(0, 8)}`;
    this.db.prepare('INSERT INTO projects (id,workspace_id,name,kind,description,template_id,template_version) VALUES (?,?,?,?,?,?,?)').run(projectId, workspaceId, safeName, kind, (config.productBrief ?? row.description ?? '').slice(0, 2000) || null, row.id, row.version);
    const requirements = (config.requirements ?? []).map((r) => ({ key: undefined, wording: r.wording, classification: SPEC_CLASSIFICATIONS.includes(r.classification) ? r.classification : 'suggested_improvement' }));
    const join = (v) => Array.isArray(v) ? v.join('\n') : (typeof v === 'string' ? v : '');
    const sections = {
      objective: config.productBrief ?? '', businessJustification: join(config.businessModelAssumptions),
      personas: config.personas ?? [], functionalRequirements: (config.requirements ?? []).filter((r) => r.classification === 'owner_requested').map((r) => r.wording),
      acceptanceCriteria: config.acceptanceCriteria ?? [], testing: join(config.testingStrategy), documentation: join(config.documentation), rollout: config.roadmap ?? [],
      uxRequirements: join(config.designSystem),
    };
    let specification = null;
    try {
      specification = this.specs.create({ projectId, title: `${safeName} — initial specification`, idea: config.productBrief ?? row.description ?? safeName, sections, requirements, actor: actor || 'owner' });
    } catch (error) { throw new Error(`project created but initial specification failed: ${error.message}`); }
    return { project: this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId), specification, template: { id: row.id, name: row.name, version: row.version }, roadmap: config.roadmap ?? [], initialBacklog: config.initialBacklog ?? [], note: 'Project and draft specification created. Template requirements remain classified suggestions/dependencies; review the specification before approval. No repository, paid service or external resource was created.' };
  }
}
