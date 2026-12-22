// V5 Startup Templates — reusable generic project configurations with
// preview/version/export/import, safe project instantiation and deterministic
// starter repository file-map generation (no filesystem writes).
import { createHash, randomUUID } from 'node:crypto';
import { SpecService, SPEC_CLASSIFICATIONS } from './specs.js';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
export const TEMPLATE_CATEGORIES = ['healthcare_platform','banking_fintech','saas','marketplace','ecommerce','mobile_app','enterprise_app','ai_product','internal_platform','personal_app','custom'];
export const SCAFFOLD_FORMAT = 'shall-template-scaffold-v1';
export const SCAFFOLD_LIMITS = Object.freeze({ maxFiles: 64, maxFileBytes: 256 * 1024, maxTotalBytes: 1024 * 1024, maxPathLength: 160 });
const SCAFFOLD_PURPOSES = Object.freeze({
  '.env.example': 'Non-secret environment variable example',
  '.github/workflows/ci.yml': 'CI skeleton for install and test',
  '.gitignore': 'Ignore local secrets, dependencies and build output',
  'AGENTS.md': 'Working agreement for AI-assisted contributors',
  'README.md': 'Project overview and starter file map',
  'config/README.md': 'Configuration rules and environment structure',
  'docs/decisions/0001-architecture.md': 'Initial architecture decision record (proposed)',
  'docs/operations/README.md': 'Operations, CI/CD, cost and recovery notes',
  'package.json': 'Minimal dependency-free Node.js package skeleton',
  'src/index.js': 'Placeholder source entry point',
  'test/smoke.test.js': 'Runnable smoke test for the starter package',
});
const SCAFFOLD_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const SCAFFOLD_CONTROL = /[\u0000-\u001f\u007f]/;

/** Return whether a relative POSIX path is safe for a generated starter file map. */
export function isSafeScaffoldPath(path, limits = SCAFFOLD_LIMITS) {
  const maxPathLength = limits?.maxPathLength ?? SCAFFOLD_LIMITS.maxPathLength;
  if (typeof path !== 'string' || path.length === 0 || path.length > maxPathLength) return false;
  if (path.startsWith('/') || path.includes('\\') || SCAFFOLD_CONTROL.test(path)) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  const segments = path.split('/');
  if (segments.length > 16) return false;
  for (const segment of segments) {
    if (!segment || segment.length > 80 || segment === '.' || segment === '..' || segment.endsWith('.')) return false;
    if (!/^[A-Za-z0-9._-]+$/.test(segment) || SCAFFOLD_RESERVED.test(segment)) return false;
  }
  if (segments[0].toLowerCase() === '.git') return false;
  return true;
}

/**
 * Validate a generated file map before anyone trusts or consumes it.
 * Paths are relative POSIX allowlisted names; content must be text and bounded.
 */
export function validateScaffoldFiles(files, limits = SCAFFOLD_LIMITS) {
  const caps = { ...SCAFFOLD_LIMITS, ...(limits && typeof limits === 'object' ? limits : {}) };
  for (const key of ['maxFiles', 'maxFileBytes', 'maxTotalBytes', 'maxPathLength']) {
    if (!Number.isInteger(caps[key]) || caps[key] < 1) throw new Error('invalid scaffold limits');
  }
  if (!Array.isArray(files) || files.length === 0) throw new Error('scaffold file map must be a non-empty array');
  if (files.length > caps.maxFiles) throw new Error(`scaffold file map exceeds maxFiles (${caps.maxFiles})`);
  const lowerPaths = new Set();
  let totalBytes = 0;
  for (const file of files) {
    if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error('scaffold file entry must be an object with text path and content');
    if (typeof file.path !== 'string' || typeof file.content !== 'string') throw new Error('scaffold file entry must have text path and content');
    if (!isSafeScaffoldPath(file.path, caps)) throw new Error(`unsafe scaffold path: ${JSON.stringify(file.path)}`);
    if (file.content.includes('\u0000')) throw new Error(`scaffold file content must be text: ${file.path}`);
    const lower = file.path.toLowerCase();
    if (lowerPaths.has(lower)) throw new Error(`duplicate or case-colliding scaffold path: ${file.path}`);
    lowerPaths.add(lower);
    const bytes = Buffer.byteLength(file.content, 'utf8');
    if (bytes > caps.maxFileBytes) throw new Error(`scaffold file exceeds maxFileBytes (${caps.maxFileBytes}): ${file.path}`);
    totalBytes += bytes;
  }
  for (const file of files) {
    const segments = file.path.split('/');
    for (let i = 1; i < segments.length; i++) {
      const ancestor = segments.slice(0, i).join('/').toLowerCase();
      if (lowerPaths.has(ancestor)) throw new Error(`scaffold path conflicts with file path: ${file.path}`);
    }
  }
  if (totalBytes > caps.maxTotalBytes) throw new Error(`scaffold file map exceeds maxTotalBytes (${caps.maxTotalBytes})`);
  return { ok: true, fileCount: files.length, totalBytes, limits: { ...caps } };
}

const scaffoldText = (value) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const scaffoldLines = (value) => {
  const raw = Array.isArray(value) ? value : (typeof value === 'string' ? [value] : []);
  return raw.flatMap((item) => typeof item === 'string' ? item.split(/\r?\n/) : []).map((line) => line.trim()).filter(Boolean);
};
const scaffoldParagraph = (value, fallback) => {
  const lines = scaffoldLines(value);
  return lines.length ? lines.join('\n\n') : fallback;
};
const scaffoldBullets = (value, fallback) => {
  const lines = scaffoldLines(value);
  return lines.length ? lines.map((line) => `- ${scaffoldText(line)}`).join('\n') : `- ${fallback}`;
};
const scaffoldCompact = (value, fallback) => {
  const lines = scaffoldLines(value);
  return lines.length ? scaffoldText(lines.join('; ')) : fallback;
};
const scaffoldProjectName = (value, fallback) => {
  const raw = value == null ? fallback : value;
  if (typeof raw !== 'string') throw new Error('project name must be text');
  const clean = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 160) throw new Error('project name must be text of at most 160 characters');
  return clean;
};
const scaffoldPackageName = (projectName) => projectName.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-').slice(0, 64).replace(/-+$/g, '') || 'starter-project';
const scaffoldDigest = (files) => {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
    hash.update(`file\0${file.path}\0${Buffer.byteLength(file.content, 'utf8')}\0`);
    hash.update(file.content);
  }
  return hash.digest('hex');
};

// Build a deterministic, technology-light starter repository file map from a
// template/version. It uses no timestamps, random ids or current environment
// facts; the same template version, config and projectName yield equal bytes.
const buildStarterScaffold = (template, config, projectNameInput) => {
  const cfg = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  const projectName = scaffoldProjectName(projectNameInput, template.name);
  const packageName = scaffoldPackageName(projectName);
  const templateName = scaffoldText(template.name) || 'Startup Template';
  const version = Number.isInteger(template.version) ? template.version : 1;
  const category = scaffoldText(template.category) || 'custom';
  const label = `${templateName} v${version}`;
  const requirements = Array.isArray(cfg.requirements) ? cfg.requirements.filter((r) => r && typeof r.wording === 'string') : [];
  const requirementLines = requirements.length
    ? requirements.map((r) => `- \`${scaffoldText(r.classification) || 'suggested_improvement'}\` — ${scaffoldText(r.wording)}`).join('\n')
    : 'No template requirements were recorded.';
  const fileTable = Object.keys(SCAFFOLD_PURPOSES).sort().map((path) => `| \`${path}\` | ${SCAFFOLD_PURPOSES[path]} |`);
  const files = [];
  const add = (path, lines) => files.push({ path, content: `${lines.join('\n')}\n` });

  add('README.md', [
    `# ${projectName}`,
    '',
    `Starter repository file map generated deterministically from the **${templateName}** startup template, version ${version} (${category}).`,
    '',
    '> This is a previewable starter file map only. No repository was created, no files were written, no dependencies were installed, no CI was run and nothing was deployed. Review and adapt every file before use.',
    '',
    '## Template brief',
    '',
    scaffoldParagraph(cfg.productBrief, 'No product brief was recorded with this template.'),
    '',
    '## Objectives to validate',
    '',
    scaffoldBullets(cfg.objectives, 'Record a measurable objective before build work starts.'),
    '',
    '## Acceptance criteria to confirm',
    '',
    scaffoldBullets(cfg.acceptanceCriteria, 'Record acceptance criteria before approval.'),
    '',
    '## Template requirements — suggestions only',
    '',
    requirementLines,
    '',
    '## Starter file map',
    '',
    '| Path | Purpose |',
    '| --- | --- |',
    ...fileTable,
    '',
    '## First steps',
    '',
    '1. Review `AGENTS.md` and `docs/decisions/0001-architecture.md`; the architecture record is proposed, not approved.',
    '2. Confirm scope, requirement classifications and acceptance criteria in the project specification.',
    '3. Replace the placeholder `src/index.js` and `test/smoke.test.js` with the first vertical slice, then run `npm test`.',
    '',
    `The starter uses a dependency-free Node.js package only as a minimal default. Replace it if the project selects another stack. Source: ${label}.`,
  ]);

  add('AGENTS.md', [
    '# Working agreement',
    '',
    `Generated from the **${templateName}** startup template, version ${version}. This is generic starter guidance for AI-assisted contributors; the owner should edit it to match the real team.`,
    '',
    '## Scope discipline',
    scaffoldBullets(cfg.engineeringStandards, 'Keep project boundaries explicit; do not silently expand scope.'),
    '',
    '## Verification',
    scaffoldBullets(cfg.testingStrategy, 'Run relevant tests and record evidence before claiming verification.'),
    '',
    '## Documentation',
    scaffoldBullets(cfg.documentation, 'Maintain README, architecture decisions and operating notes.'),
    '',
    '## Guardrails',
    '- Treat template requirements as suggestions until the owner includes them in approved scope.',
    '- Do not claim tests, builds, deployments or reviews ran without dated evidence.',
    '- Never commit secrets. Do not add paid services, external publishing or production access without explicit owner approval.',
    '- Preserve unrelated user changes and existing history; never force-push or bypass review controls.',
    '',
    '## Where to look',
    '- `README.md` — project overview and the starter file map.',
    '- `docs/decisions/0001-architecture.md` — proposed architecture direction awaiting owner review.',
    '- `docs/operations/README.md` — environment, CI/CD, data and cost notes.',
    '- `config/README.md` and `.env.example` — configuration rules; no secrets are included.',
  ]);

  add('docs/decisions/0001-architecture.md', [
    '# ADR 0001 — Initial architecture proposal',
    '',
    '- Status: Proposed — owner review required',
    `- Source: ${templateName} startup template, version ${version}`,
    '- Decision owner: project owner (no decision has been recorded)',
    '',
    '## Context',
    '',
    scaffoldParagraph(cfg.productBrief, 'No product brief was recorded with this template.'),
    '',
    '> This file is a generated, unapproved starter. It describes a direction for review, not a decision already made.',
    '',
    '## Proposed direction',
    '',
    scaffoldParagraph(cfg.architectureProposal, 'Record the architecture direction here before implementation commits to it.'),
    '',
    '## Boundaries to keep explicit',
    '',
    `- Repository structure: ${scaffoldCompact(cfg.repositoryStructure, 'not yet recorded')}`,
    `- API conventions: ${scaffoldCompact(cfg.apiConventions, 'not yet recorded')}`,
    `- Data conventions: ${scaffoldCompact(cfg.databaseConventions, 'not yet recorded')}`,
    `- Design system: ${scaffoldCompact(cfg.designSystem, 'not yet recorded')}`,
    '',
    '## Consequences',
    '',
    '- The proposal becomes a decision only when the owner accepts it; replace this file with the reviewed decision.',
    '- Record later decisions as numbered ADR files under `docs/decisions/`.',
    '- Requirement classification and acceptance criteria remain as recorded in the project specification until approved.',
  ]);

  add('docs/operations/README.md', [
    '# Operations notes',
    '',
    `Starter operations notes generated from the **${templateName}** template, version ${version}. Nothing in this file has been executed or verified.`,
    '',
    '## Environment structure',
    scaffoldBullets(cfg.environmentStructure, 'Separate local, test, staging and production configuration.'),
    '',
    '## CI/CD expectations',
    scaffoldBullets(cfg.ciCd, 'Run lint, type checks and relevant tests on pull requests; never force-push or bypass review controls.'),
    '',
    '## Data and recovery',
    scaffoldBullets(cfg.databaseConventions, 'Use forward-only migrations and backup before destructive changes.'),
    '',
    '## Testing expectations',
    scaffoldBullets(cfg.testingStrategy, 'Cover unit, integration and user-journey behavior, with recorded evidence.'),
    '',
    '## Cost assumptions',
    scaffoldBullets(cfg.costAssumptions, 'Zero additional spending by default; paid APIs or external publishing require explicit owner approval.'),
    '',
    '## Release checklist',
    '- [ ] Owner approved scope and acceptance criteria.',
    '- [ ] Required tests ran and evidence is attached.',
    '- [ ] Secrets and real user data are excluded from fixtures and logs.',
    '- [ ] Backup and recovery notes exist for persistent data.',
    '- [ ] Any paid, publishing or production action has explicit owner approval.',
  ]);

  add('config/README.md', [
    '# Configuration',
    '',
    'Keep configuration explicit and environment-specific. This starter contains no secrets and no real environment values.',
    '',
    '## Environment structure',
    scaffoldBullets(cfg.environmentStructure, 'Separate local, test, staging and production configuration.'),
    '',
    '## Rules',
    '- Commit only non-secret examples such as `.env.example`; never commit real credentials, tokens or keys.',
    '- Use local, test, staging and production separation; do not point local work at production data by default.',
    '- Document each new setting where it is read and validate configuration at the boundary.',
  ]);

  const ciExpectations = scaffoldLines(cfg.ciCd).map((line) => `# - ${scaffoldText(line)}`);
  add('.github/workflows/ci.yml', [
    `# Starter CI for the ${templateName} template, version ${version}.`,
    '# No dependencies or lockfile are generated; commit your lockfile before switching to npm ci.',
    '# Review the commands and pin actions to full commit SHAs before relying on this workflow.',
    ...(ciExpectations.length ? ['# Template CI/CD expectations:', ...ciExpectations] : []),
    'name: CI',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  verify:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-node@v4',
    '        with:',
    "          node-version: '22'",
    '      - name: Install dependencies',
    '        run: npm install --no-audit --no-fund',
    '      - name: Test',
    '        run: npm test',
  ]);

  add('.gitignore', [
    '# Dependencies and build output',
    'node_modules/',
    'dist/',
    'coverage/',
    '',
    '# Local environment files',
    '.env',
    '.env.*',
    '!.env.example',
    '',
    '# Local tooling and logs',
    '*.log',
    '.DS_Store',
  ]);

  add('.env.example', [
    '# Copy this file to .env for local development and fill in your own values.',
    '# Never commit real secrets. Add only the environment variable names the project actually uses.',
  ]);

  const pkg = {
    name: packageName,
    version: '0.1.0',
    private: true,
    type: 'module',
    description: `Starter scaffold for ${projectName} from the ${templateName} template v${version}. Replace these placeholders.`,
    scripts: { test: 'node --test' },
  };
  add('package.json', [JSON.stringify(pkg, null, 2)]);

  add('src/index.js', [
    `// Placeholder entry point generated from the ${templateName} template, version ${version}.`,
    '// Replace this with the first vertical slice of the product.',
    `export const starter = Object.freeze(${JSON.stringify({ name: packageName, template: templateName, templateVersion: version }, null, 2)});`,
  ]);

  add('test/smoke.test.js', [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    "import { starter } from '../src/index.js';",
    '',
    "test('starter package metadata is consistent', () => {",
    "  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));",
    '  assert.equal(pkg.name, starter.name);',
    '  assert.equal(pkg.private, true);',
    "  assert.equal(pkg.type, 'module');",
    "  assert.equal(pkg.scripts.test, 'node --test');",
    `  assert.equal(starter.templateVersion, ${version});`,
    '});',
  ]);

  return {
    projectName,
    packageName,
    files: files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  };
};

const CONFIG_KEYS = ['productBrief','businessModelAssumptions','objectives','personas','requirements','architectureProposal','repositoryStructure','engineeringStandards','designSystem','apiConventions','databaseConventions','testingStrategy','ciCd','environmentStructure','workforce','initialBacklog','roadmap','documentation','costAssumptions','acceptanceCriteria'];
const LIST_KEYS = ['objectives','personas','workforce','initialBacklog','roadmap','acceptanceCriteria'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
// V6.4 A05: per-account ownership (migration 0066). Caller-supplied ownership is
// only accepted on the package-level API (the HTTP route derives it from the
// verified session); both ids are present together or both NULL (legacy).
const ownershipId = (value, name) => {
  if (value == null) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new Error(`${name} must be text of at most 200 characters`);
  return value.trim();
};
const ownershipPair = (accountId, tenantId) => {
  const account = ownershipId(accountId, 'accountId');
  const tenant = ownershipId(tenantId, 'tenantId');
  if ((account === null) !== (tenant === null)) throw new Error('template ownership requires accountId and tenantId together');
  return { accountId: account, tenantId: tenant };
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
  #scaffoldFor(row, projectName = undefined) {
    if (!row) throw new Error('template not found');
    const t = this.#view(row);
    const built = buildStarterScaffold({ name: t.name, version: t.version, category: t.category }, t.config, projectName);
    const files = built.files.map((file) => ({ path: file.path, content: file.content, bytes: Buffer.byteLength(file.content, 'utf8') }));
    const validation = validateScaffoldFiles(files);
    return {
      format: SCAFFOLD_FORMAT,
      template: { id: t.id, name: t.name, version: t.version, category: t.category },
      projectName: built.projectName, packageName: built.packageName,
      deterministic: true, files,
      validation: { ok: true, fileCount: validation.fileCount, totalBytes: validation.totalBytes },
      limits: { ...SCAFFOLD_LIMITS }, contentDigest: scaffoldDigest(files),
      writes: 'none', sideEffects: 'none',
      note: 'Deterministic starter file map for review. No repository, directory, file, dependency, CI run, deployment or external resource was created. Export/download the JSON if you want to extract it yourself after review.',
    };
  }
  list({ category = null } = {}) {
    this.#builtins();
    // Latest version per (name, builtin, account_id, tenant_id) family. Another
    // account's same-name custom template (or a custom row named like a
    // builtin) must not shadow a family the caller can see; SQLite `IS` gives
    // NULL-safe ownership equality (legacy/builtin NULL rows form one family).
    let sql = `SELECT t.* FROM startup_templates t WHERE t.version = (
      SELECT MAX(x.version) FROM startup_templates x
      WHERE x.name = t.name AND x.builtin = t.builtin
        AND x.account_id IS t.account_id AND x.tenant_id IS t.tenant_id)`;
    const args = []; if (category) { sql += ' AND t.category = ?'; args.push(category); }
    sql += ' ORDER BY t.builtin DESC, t.name ASC';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  get(id) { return this.#view(this.#row(id)); }
  preview(id) {
    const t = this.get(id); if (!t) throw new Error('template not found');
    const scaffold = this.#scaffoldFor(this.#row(id), t.name);
    const scaffoldSummary = {
      format: scaffold.format, projectName: scaffold.projectName, packageName: scaffold.packageName,
      fileCount: scaffold.validation.fileCount, totalBytes: scaffold.validation.totalBytes,
      contentDigest: scaffold.contentDigest, files: scaffold.files.map((file) => ({ path: file.path, bytes: file.bytes })),
      writes: 'none', sideEffects: 'none',
    };
    return { template: t, wouldCreate: { project: { kind: 'greenfield', name: '<owner-supplied name>' }, specificationDraft: { sections: Object.keys(t.config).filter((k) => !['requirements'].includes(k)), requirementCount: t.config.requirements?.length ?? 0 }, starterFileCount: scaffold.validation.fileCount }, scaffold: scaffoldSummary, sideEffects: 'none', note: 'Preview reads the template only. No project, workspace, repository or external resource is created. The scaffold summary lists a deterministic starter file map; no files are written.' };
  }
  create({ name, category, description = null, config, createdBy = 'owner', accountId = null, tenantId = null } = {}) {
    const safeName = text(name, 'name', 160, true); const safeCategory = category;
    if (!TEMPLATE_CATEGORIES.includes(safeCategory)) throw new Error('invalid template category');
    const normalized = normalizeConfig(config); const version = this.#latestVersion(safeName) + 1;
    const owner = ownershipPair(accountId, tenantId);
    const id = `tpl_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO startup_templates (id,name,category,description,version,builtin,config_json,created_by,created_at,updated_at,account_id,tenant_id) VALUES (?,?,?,?,?,0,?,?,?,?,?,?)').run(id, safeName, safeCategory, text(description, 'description', 1000), version, JSON.stringify(normalized), createdBy || 'owner', at, at, owner.accountId, owner.tenantId);
    return this.get(id);
  }
  createVersion(id, { config, description = undefined, category = undefined, actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('template not found');
    if (!config) throw new Error('config is required for a new version');
    const normalized = normalizeConfig(config); const version = this.#latestVersion(row.name) + 1;
    const nextCategory = category ?? row.category; if (!TEMPLATE_CATEGORIES.includes(nextCategory)) throw new Error('invalid template category');
    const newId = `tpl_${randomUUID().slice(0, 12)}`; const at = now();
    // A new version stays in the source template family: ownership is inherited
    // from the source row and never widened (legacy NULL stays owner-only).
    this.db.prepare('INSERT INTO startup_templates (id,name,category,description,version,builtin,config_json,created_by,created_at,updated_at,account_id,tenant_id) VALUES (?,?,?,?,?,0,?,?,?,?,?,?)').run(newId, row.name, nextCategory, text(description ?? row.description, 'description', 1000), version, JSON.stringify(normalized), actor || 'owner', at, at, row.account_id ?? null, row.tenant_id ?? null);
    return this.get(newId);
  }
  duplicate(id, { name, actor = 'owner', accountId = null, tenantId = null } = {}) {
    const row = this.#row(id); if (!row) throw new Error('template not found');
    return this.create({ name, category: row.category, description: row.description, config: parse(row.config_json, {}), createdBy: actor || 'owner', accountId, tenantId });
  }
  exportTemplate(id) {
    const t = this.get(id); if (!t) throw new Error('template not found');
    return { format: 'shall-template-v1', exportedAt: now(), name: t.name, category: t.category, description: t.description, version: t.version, config: t.config };
  }
  scaffold(id, { projectName = undefined } = {}) {
    return this.#scaffoldFor(this.#row(id), projectName);
  }
  // Deliberately identical to scaffold(): no exportedAt timestamp, so the
  // downloadable JSON and its contentDigest are reproducible for a version.
  exportScaffold(id, { projectName = undefined } = {}) {
    return this.scaffold(id, { projectName });
  }
  importTemplate({ template, name = undefined, actor = 'owner', accountId = null, tenantId = null } = {}) {
    const payload = template ?? null;
    if (!payload || payload.format !== 'shall-template-v1') throw new Error('template export must use format shall-template-v1');
    return this.create({ name: name ?? payload.name, category: payload.category, description: payload.description ?? null, config: payload.config, createdBy: actor || 'owner', accountId, tenantId });
  }
  instantiate(id, { name, workspaceId, kind = 'greenfield', actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('template not found');
    const safeName = text(name, 'project name', 160, true);
    if (!workspaceId || !this.db.prepare('SELECT id FROM workspaces WHERE id = ?').get(workspaceId)) throw new Error('workspace not found');
    if (!['greenfield','existing'].includes(kind)) throw new Error('kind must be greenfield or existing');
    const config = parse(row.config_json, {}); const at = now(); const projectId = `p_${randomUUID().slice(0, 8)}`;
    const scaffold = this.#scaffoldFor(row, safeName);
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
    return { project: this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId), specification, template: { id: row.id, name: row.name, version: row.version }, roadmap: config.roadmap ?? [], initialBacklog: config.initialBacklog ?? [], scaffold, note: 'Project and draft specification created. Template requirements remain classified suggestions/dependencies; review the specification before approval. No repository, paid service or external resource was created. A starter scaffold file map is returned for review/export only; no repository files were written.' };
  }
}
