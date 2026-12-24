// V10 R03 / SW-352 — synthetic healthcare portfolio git rehearsal (test-only).
//
// Executes a disposable, fully synthetic rehearsal in the OS temp dir:
// materialises the 12 w325 fixture repositories with REAL git, applies 5
// uncommitted dirty edits, verifies tenant/file/remote isolation, merges
// disjoint concurrent branches cleanly, detects the fixture's two conflicting
// branch pairs with a real `git merge`, detects its two incompatible consumers
// with an actually executed consumer contract test, runs the scoped change
// plan preview -> tests -> deterministic review receipt -> revert, rejects a
// deliberately broken candidate on an actual failing test, and proves the
// before/after snapshot digest equals the observed file hashes for all 5
// preserved dirty edits with 0 unintended writes.
//
// NOT app runtime evidence, NOT real data, NOT independent human review and
// NOT a release qualification. Everything lives under
// os.tmpdir()/shall-v10-r03-* and is removed before the test finishes.
//
// Evidence write (opt-in; only the three scoped deliverables are touched):
//   SHALL_V10_R03_WRITE_EVIDENCE=1 node --test apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js
//
// Default run is read-only against the repository: it only asserts the
// committed evidence report matches the fresh rehearsal observation.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createSyntheticHealthcarePortfolio, evaluateSyntheticReleaseCandidate,
  sha256Hex, verifySyntheticHealthcarePortfolio,
} from '../../../packages/shall-product/src/syntheticHealthcarePortfolio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const EVIDENCE_REL = 'reports/evidence/v10-r03-synthetic-portfolio-rehearsal-2026-12-23.json';
const EVIDENCE_PATH = path.join(ROOT, EVIDENCE_REL);
const TASK_ID = 'SW-352/R03';
const WORKER = 'w352-portfolio-rehearsal';
const BRANCH = 'swarm/v10-r03-synthetic-portfolio-git-rehearsal';
const BASE_COMMIT = 'ea9b2d9d79fef276260dce350aa1f1e10da9cc11';
const AS_OF = '2026-12-23';
const FIXED_GIT_TIME = '2026-12-23T00:00:00.000Z';
const EVIDENCE_SCHEMA = 'shall.v10.r03.syntheticPortfolioRehearsal.v1';

const FIXTURE = createSyntheticHealthcarePortfolio();
const byId = (list) => Object.fromEntries(list.map((item) => [item.id, item]));
const ORGS = byId(FIXTURE.organizations);
const PROJECTS = byId(FIXTURE.projects);
const REPOS = byId(FIXTURE.repositories);
const DIRTY = byId(FIXTURE.dirtyChanges);
const AGENTS = byId(FIXTURE.concurrentAgents);
const CONFLICTS = byId(FIXTURE.conflictingBranches);
const INCOMPATIBLE = byId(FIXTURE.incompatibleConsumers);
const PLAN = FIXTURE.changePlans[0];

const DIRTY_PATH = Object.fromEntries(FIXTURE.dirtyChanges.map((c) => [c.id, c.files[0].path]));
const DIRTY_PATH_BY_SLUG = Object.fromEntries(FIXTURE.dirtyChanges.map((c) => [c.slug, c.files[0].path]));

// ---------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------

function text(linesValue) {
  return `${linesValue.join('\n')}\n`;
}
function jsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}
function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}
function sha256File(absPath) {
  return sha256Buffer(readFileSync(absPath));
}
function byPath(a, b) {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Real git in the disposable temp tree. No real repository is ever passed to
// these helpers: every cwd is under the OS temp root created in before().
// ---------------------------------------------------------------------------

const GIT_FIXED_ENV = Object.freeze({
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Synthetic Rehearsal Author',
  GIT_AUTHOR_EMAIL: 'synthetic-rehearsal@example.invalid',
  GIT_COMMITTER_NAME: 'Synthetic Rehearsal Committer',
  GIT_COMMITTER_EMAIL: 'synthetic-rehearsal@example.invalid',
  GIT_AUTHOR_DATE: FIXED_GIT_TIME,
  GIT_COMMITTER_DATE: FIXED_GIT_TIME,
  GIT_TERMINAL_PROMPT: '0',
  LANG: 'C',
  LC_ALL: 'C',
});

function cleanGitEnv(extra = {}) {
  const env = { ...process.env, ...GIT_FIXED_ENV, ...extra };
  for (const key of [
    'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX',
  ]) delete env[key];
  return env;
}

function git(cwd, args, extraEnv = {}) {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      env: cleanGitEnv(extraEnv),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    return {
      status: typeof error.status === 'number' ? error.status : 1,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
    };
  }
}

function gitOk(cwd, args, extraEnv = {}) {
  const result = git(cwd, args, extraEnv);
  assert.equal(
    result.status, 0,
    `git ${args.join(' ')} failed (status ${result.status}) in ${path.basename(cwd)}:\n${result.stderr || result.stdout}`,
  );
  return result.stdout;
}

function gitTrim(cwd, args, extraEnv = {}) {
  return gitOk(cwd, args, extraEnv).trim();
}

function parseTap(stdout) {
  const summary = {};
  for (const line of stdout.split('\n')) {
    const match = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line.trim());
    if (match) summary[match[1]] = Number(match[2]);
  }
  const names = [...stdout.matchAll(/^(?:not )?ok \d+ - (.+)$/gm)].map((match) => match[1]);
  const failureMessages = [];
  const lines = stdout.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === 'error: |-') {
      const message = [];
      for (let j = i + 1; j < lines.length && lines[j].trim() !== ''; j += 1) message.push(lines[j].trim());
      if (message.length > 0) failureMessages.push(message.join(' '));
    }
  }
  return {
    tests: summary.tests ?? 0,
    pass: summary.pass ?? 0,
    fail: summary.fail ?? 0,
    skipped: summary.skipped ?? 0,
    cancelled: summary.cancelled ?? 0,
    names,
    failureMessages: [...new Set(failureMessages)],
  };
}

function runNodeTests(cwd, testFiles, extraEnv = {}) {
  const args = ['--test', '--test-reporter=tap', ...testFiles];
  // NODE_TEST_CONTEXT is set when this file itself runs under `node --test`.
  // A child `node --test` that inherits it only warns "run() is being called
  // recursively" and runs zero tests, so strip it for the nested test process.
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  try {
    const stdout = execFileSync(process.execPath, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return { exitCode: 0, ...parseTap(stdout) };
  } catch (error) {
    return {
      exitCode: typeof error.status === 'number' ? error.status : 1,
      ...parseTap(String(error.stdout ?? '')),
    };
  }
}

function writeFiles(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, ...relative.split('/'));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
}

function walkFiles(root, { includeGit = false } = {}) {
  const out = [];
  const visit = (dir, relDir) => {
    const entries = readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (!includeGit && relDir === '' && entry.name === '.git') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) out.push({ path: rel, type: 'symlink', abs });
      else if (entry.isDirectory()) visit(abs, rel);
      else if (entry.isFile()) out.push({ path: rel, type: 'file', abs });
    }
  };
  visit(root, '');
  return out;
}

function describeWorkingFiles(repoDir) {
  return walkFiles(repoDir)
    .filter((entry) => entry.type === 'file')
    .map((entry) => {
      const buffer = readFileSync(entry.abs);
      return { path: entry.path, sha256: sha256Buffer(buffer), bytes: buffer.length };
    })
    .sort(byPath);
}

function readRepositoryRef(repoDir) {
  const gitDir = path.join(repoDir, '.git');
  const headText = readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
  assert.ok(headText.startsWith('ref: refs/heads/'), `unexpected HEAD in ${repoDir}: ${headText}`);
  const branch = headText.slice('ref: refs/heads/'.length);
  const refPath = path.join(gitDir, 'refs', 'heads', ...branch.split('/'));
  let head = null;
  if (existsSync(refPath)) head = readFileSync(refPath, 'utf8').trim();
  else {
    const packed = path.join(gitDir, 'packed-refs');
    if (existsSync(packed)) {
      const line = readFileSync(packed, 'utf8').split('\n')
        .find((entry) => entry.endsWith(` refs/heads/${branch}`));
      if (line) head = line.split(' ')[0];
    }
  }
  assert.ok(head && /^[0-9a-f]{40}$/.test(head), `cannot resolve HEAD for ${branch} in ${repoDir}`);
  return { branch, head };
}

// ---------------------------------------------------------------------------
// Deterministic synthetic repository content. Generated from the fixture's
// invented tenant/project metadata; the w325 descriptor hashes are NOT
// reused (they hash `synthetic-before:<slug>:<file>` labels, not files).
// ---------------------------------------------------------------------------

const BOOKING_STATUS_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:synthetic:booking-status:v1',
  title: 'Fictional booking status contract (synthetic v1)',
  description: 'SYNTHETIC REHEARSAL ONLY — FICTIONAL — not a clinical or real-world contract.',
  version: '1.0.0',
  type: 'object',
  properties: {
    status: {
      type: 'string',
      enum: ['requested', 'confirmed', 'cancelled'],
    },
  },
  required: ['status'],
  additionalProperties: false,
};

const BOOKING_STATUS_V2 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:synthetic:booking-status:v2',
  title: 'Fictional booking status contract (synthetic v2)',
  description: 'SYNTHETIC REHEARSAL ONLY — FICTIONAL — not a clinical or real-world contract.',
  version: '2.0.0',
  type: 'object',
  properties: {
    bookingState: {
      type: 'string',
      enum: ['requested', 'confirmed', 'cancelled'],
    },
    triageBand: {
      type: 'string',
      description: 'Synthetic-only band; not clinical advice.',
      enum: ['routine', 'priority'],
    },
  },
  required: ['bookingState', 'triageBand'],
  additionalProperties: false,
};

const BOOKING_STATUS_COMPAT = {
  ...BOOKING_STATUS_V1,
  $id: 'urn:synthetic:booking-status:v1-compat',
  title: 'Fictional booking status contract (synthetic v1 compat)',
  version: '1.1.0',
  properties: {
    status: { ...BOOKING_STATUS_V1.properties.status },
    displayLabel: {
      type: 'string',
      description: 'Synthetic display label for the legacy status field.',
    },
  },
};

const TRIAGE_SUMMARY_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:synthetic:triage-summary:v1',
  title: 'Fictional triage summary contract (synthetic v1)',
  description: 'SYNTHETIC REHEARSAL ONLY — FICTIONAL — not clinical guidance.',
  version: '1.0.0',
  type: 'object',
  properties: {
    summary: { type: 'string' },
  },
  required: ['summary'],
  additionalProperties: false,
};

const TRIAGE_SUMMARY_V2 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:synthetic:triage-summary:v2',
  title: 'Fictional triage summary contract (synthetic v2)',
  description: 'SYNTHETIC REHEARSAL ONLY — FICTIONAL — not clinical guidance.',
  version: '2.0.0',
  type: 'object',
  properties: {
    summary: {
      type: 'object',
      properties: {
        headline: { type: 'string' },
        confidenceBand: { type: 'string' },
      },
      required: ['headline'],
      additionalProperties: false,
    },
  },
  required: ['summary'],
  additionalProperties: false,
};

const FICTIONAL_RECORD_V1 = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:synthetic:fictional-record:v1',
  title: 'Fictional synthetic record contract (desert fig)',
  description: 'SYNTHETIC REHEARSAL ONLY — FICTIONAL — not a real record schema.',
  version: '1.0.0',
  type: 'object',
  properties: {
    recordId: { type: 'string' },
    label: { type: 'string' },
  },
  required: ['recordId'],
  additionalProperties: false,
};

const BOOKING_NOTICE_BEFORE = text([
  '// FICTIONAL SYNTHETIC CODE — V10 R03 / SW-352',
  '// Contract v1 consumer: the shared contract requires booking.status.',
  "export const CONTRACT_VERSION = '1.0.0';",
  '',
  'export function describeBookingStatus(booking) {',
  '  const status = booking?.status;',
  "  if (typeof status !== 'string' || status.length === 0) {",
  "    throw new TypeError('booking.status (string) is required');",
  '  }',
  '  return `Booking status: ${status}`;',
  '}',
]);

const BOOKING_NOTICE_AFTER = text([
  '// FICTIONAL SYNTHETIC CODE — V10 R03 / SW-352',
  '// Uncommitted copy-only dirty edit; contract v1 still expects booking.status.',
  "export const CONTRACT_VERSION = '1.0.0';",
  '',
  'export function describeBookingStatus(booking) {',
  '  const status = booking?.status;',
  "  if (typeof status !== 'string' || status.length === 0) {",
  "    throw new TypeError('booking.status (string) is required');",
  '  }',
  '  return `Your fictional booking status is: ${status}`;',
  '}',
]);

const BOOKING_NOTICE_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { describeBookingStatus, CONTRACT_VERSION } from '../src/features/booking/BookingStatusNotice.js';",
  '',
  "test('fictional patient app describes a synthetic booking status', () => {",
  "  assert.equal(CONTRACT_VERSION, '1.0.0');",
  "  assert.equal(describeBookingStatus({ status: 'confirmed' }), 'Booking status: confirmed');",
  '});',
  '',
  "test('fictional patient app rejects a missing booking.status', () => {",
  '  assert.throws(() => describeBookingStatus({}), /booking\\.status/);',
  '});',
]);

const EVAL_CASES_V1 = {
  schema: 'shall.syntheticRehearsal.bookingAssistantCases.v1',
  fictional: true,
  evaluationRan: false,
  note: 'SYNTHETIC EVALUATION PLACEHOLDER — not diagnostic, not clinical, no model call.',
  cases: [
    { id: 'case-01', input: 'FICTIONAL booking question one', expected: 'FICTIONAL expected answer one' },
    { id: 'case-02', input: 'FICTIONAL booking question two', expected: 'FICTIONAL expected answer two' },
  ],
};

const EVAL_CASES_AFTER = {
  ...EVAL_CASES_V1,
  cases: [
    ...EVAL_CASES_V1.cases,
    { id: 'case-03', input: 'FICTIONAL booking question three', expected: 'FICTIONAL expected answer three' },
    { id: 'case-04', input: 'FICTIONAL booking question four', expected: 'FICTIONAL expected answer four' },
  ],
};

const EVAL_CASES_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { readFileSync } from 'node:fs';",
  '',
  "const cases = JSON.parse(readFileSync(new URL('../evals/booking-assistant.cases.json', import.meta.url), 'utf8'));",
  '',
  "test('fictional AI evaluation cases are synthetic and not a clinical evaluation', () => {",
  '  assert.equal(cases.fictional, true);',
  '  assert.equal(cases.evaluationRan, false);',
  '  assert.ok(Array.isArray(cases.cases) && cases.cases.length >= 2);',
  '});',
]);

const NL_THEME_CSS_BEFORE = text([
  '/* FICTIONAL SYNTHETIC THEME — V10 R03 / SW-352 — tenant:fic-nile-lantern */',
  ':root {',
  '  --color-brand: #1f6f5c;',
  '  --color-surface: #f7f5ef;',
  '  --color-text: #1d1d1b;',
  '}',
]);

const NL_THEME_CSS_AFTER_FOCUS = text([
  '/* FICTIONAL SYNTHETIC THEME — V10 R03 / SW-352 — tenant:fic-nile-lantern */',
  ':root {',
  '  --color-brand: #1f6f5c;',
  '  --color-surface: #f7f5ef;',
  '  --color-text: #1d1d1b;',
  '  --color-focus: #b45309;',
  '}',
]);

const NL_THEME_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { readFileSync } from 'node:fs';",
  '',
  "const css = readFileSync(new URL('../src/styles/theme.css', import.meta.url), 'utf8');",
  '',
  "test('fictional Nile Lantern admin theme declares brand tokens', () => {",
  '  assert.match(css, /--color-brand:\\s*#[0-9a-f]{6}/);',
  '  assert.match(css, /--color-surface:\\s*#[0-9a-f]{6}/);',
  '});',
]);

const NL_THEME_TEST_AFTER_FOCUS = `${NL_THEME_TEST}
test('fictional focus token survives the concurrent merge', () => {
  assert.match(css, /--color-focus:\\s*#[0-9a-f]{6}/);
});
`;

const NL_ADMIN_NAV = text([
  '// FICTIONAL SYNTHETIC UI — V10 R03 / SW-352',
  "export const NAV_ARIA_LABEL = 'Nile Lantern Fictional Care navigation';",
  '',
  'export const ADMIN_NAV_ITEMS = [',
  "  { id: 'overview', label: 'Overview' },",
  "  { id: 'patients', label: 'Fictional patients' },",
  '];',
  '',
  'export function adminNavLabels() {',
  '  return ADMIN_NAV_ITEMS.map((item) => item.label);',
  '}',
]);

const NL_ADMIN_NAV_SHORTCUT = text([
  '// FICTIONAL SYNTHETIC UI — V10 R03 / SW-352',
  "export const NAV_ARIA_LABEL = 'Nile Lantern Fictional Care navigation';",
  '',
  'export const ADMIN_NAV_ITEMS = [',
  "  { id: 'overview', label: 'Overview' },",
  "  { id: 'patients', label: 'Fictional patients' },",
  '];',
  '',
  "export const NAV_SHORTCUT_LABEL = 'Synthetic admin shortcuts';",
  '',
  'export function adminNavLabels() {',
  '  return ADMIN_NAV_ITEMS.map((item) => item.label);',
  '}',
]);

const NL_ADMIN_NAV_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { readFileSync } from 'node:fs';",
  '',
  "const source = readFileSync(new URL('../src/layout/AdminNav.jsx', import.meta.url), 'utf8');",
  '',
  "test('fictional admin navigation declares its fictional items', () => {",
  '  assert.match(source, /ADMIN_NAV_ITEMS/);',
  "  assert.ok(source.includes('Fictional patients'));",
  '});',
]);

const NL_ADMIN_NAV_SHORTCUT_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { readFileSync } from 'node:fs';",
  '',
  "const source = readFileSync(new URL('../src/layout/AdminNav.jsx', import.meta.url), 'utf8');",
  '',
  "test('fictional admin navigation exposes its synthetic shortcut label', () => {",
  "  assert.ok(source.includes('Synthetic admin shortcuts'));",
  '});',
]);

const NL_PROVIDER_QUEUE = text([
  '// FICTIONAL SYNTHETIC CODE — V10 R03 / SW-352',
  'export function queueCount(items) {',
  '  return Array.isArray(items) ? items.length : 0;',
  '}',
]);

const NL_PROVIDER_QUEUE_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { queueCount } from '../src/features/queue/ProviderQueue.js';",
  '',
  "test('fictional provider queue counts synthetic items', () => {",
  "  assert.equal(queueCount([{ id: 'synthetic-one' }, { id: 'synthetic-two' }]), 2);",
  '});',
]);

const DF_PATIENT_INTAKE = text([
  '// FICTIONAL SYNTHETIC CODE — V10 R03 / SW-352',
  'export function intakeSummary(form) {',
  "  const name = typeof form?.displayName === 'string' && form.displayName ? form.displayName : 'FICTIONAL Patient';",
  '  return `Fictional intake for ${name}`;',
  '}',
]);

const DF_PATIENT_INTAKE_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { intakeSummary } from '../src/features/intake/IntakeForm.js';",
  '',
  "test('fictional intake uses a fictional marker', () => {",
  "  assert.equal(intakeSummary({}), 'Fictional intake for FICTIONAL Patient');",
  '});',
]);

const DF_SUMMARY_PANEL = text([
  '// FICTIONAL SYNTHETIC CODE — V10 R03 / SW-352',
  '// Contract v1 consumer: expects a string summary from the triage-summary contract.',
  "export const CONTRACT_VERSION = '1.0.0';",
  '',
  'export function renderSummary(payload) {',
  '  const summary = payload?.summary;',
  "  if (typeof summary !== 'string' || summary.length === 0) {",
  "    throw new TypeError('summary (string) is required');",
  '  }',
  '  return `Synthetic summary: ${summary}`;',
  '}',
]);

const DF_SUMMARY_PANEL_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { renderSummary, CONTRACT_VERSION } from '../src/features/consult/SummaryPanel.js';",
  '',
  "test('fictional provider app renders a synthetic string summary', () => {",
  "  assert.equal(CONTRACT_VERSION, '1.0.0');",
  "  assert.equal(renderSummary({ summary: 'synthetic text' }), 'Synthetic summary: synthetic text');",
  '});',
]);

const DF_ADMIN_TOKENS_BEFORE = text([
  '/* FICTIONAL SYNTHETIC TENANT THEME TOKENS — V10 R03 / SW-352 — tenant:fic-desert-fig */',
  ':root {',
  '  --df-color-brand: #7a4b2a;',
  '  --df-color-surface: #faf6ee;',
  '  --df-color-text: #221a12;',
  '}',
]);

const DF_ADMIN_TOKENS_AFTER = text([
  '/* FICTIONAL SYNTHETIC TENANT THEME TOKENS — V10 R03 / SW-352 — tenant:fic-desert-fig */',
  ':root {',
  '  --df-color-brand: #8a5a33;',
  '  --df-color-surface: #f3ece1;',
  '  --df-color-text: #221a12;',
  '}',
]);

const DF_PALETTE_BEFORE = text([
  '// FICTIONAL SYNTHETIC ARCADE PLACEHOLDER — V10 R03 / SW-352',
  '// Unrelated game workspace; no healthcare dependency.',
  'export const PALETTE = {',
  "  sky: '#1b2a41',",
  "  dune: '#c9a66b',",
  "  accent: '#e07a5f',",
  '};',
  '',
  'export function paletteFor(layer) {',
  '  return PALETTE[layer] ?? PALETTE.dune;',
  '}',
]);

const DF_PALETTE_AFTER = text([
  '// FICTIONAL SYNTHETIC ARCADE PLACEHOLDER — V10 R03 / SW-352',
  '// Unrelated game workspace; no healthcare dependency.',
  'export const PALETTE = {',
  "  sky: '#16233a',",
  "  dune: '#d4b483',",
  "  accent: '#e58c6f',",
  '};',
  '',
  'export function paletteFor(layer) {',
  '  return PALETTE[layer] ?? PALETTE.dune;',
  '}',
]);

const DF_PALETTE_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { paletteFor } from '../src/render/palette.js';",
  '',
  "test('fictional arcade palette resolves a deterministic hex color', () => {",
  "  assert.match(paletteFor('dune'), /^#[0-9a-f]{6}$/);",
  '});',
]);

const AESTHETICS_STUDY = text([
  '// FICTIONAL SYNTHETIC AESTHETICS STUDY PLACEHOLDER — V10 R03 / SW-352',
  '// V9 gates (3D quality / AI evaluation / lineage) are placeholder references only.',
  'export const STUDY = {',
  "  id: 'synthetic-aesthetics-study',",
  '  fictional: true,',
  "  benchmarkStatus: 'not_run',",
  "  toleranceStatus: 'not_measured',",
  '};',
  '',
  'export function studyLabel() {',
  "  return 'Fictional 3D quality placeholder — not measured';",
  '}',
]);

const AESTHETICS_STUDY_TEST = text([
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { STUDY } from '../src/study.js';",
  '',
  "test('fictional aesthetics study keeps the V9 placeholder not-run status', () => {",
  '  assert.equal(STUDY.fictional, true);',
  "  assert.equal(STUDY.benchmarkStatus, 'not_run');",
  "  assert.equal(STUDY.toleranceStatus, 'not_measured');",
  '});',
]);

function commonFiles(project, org) {
  return {
    'README.md': text([
      `# ${project.name}`,
      '',
      '> FICTIONAL SYNTHETIC REHEARSAL REPOSITORY — V10 R03 / SW-352',
      '',
      `- tenantTag: ${org.tenantTag}`,
      `- organizationId: ${org.id}`,
      `- projectId: ${project.id}`,
      `- projectKind: ${project.kind}`,
      '- fictional: true',
      '- disposable: true',
      '',
      'Generated deterministically by a node:test rehearsal from the w325',
      '`syntheticHealthcarePortfolio` fixture. Local git only; no remote is configured.',
      'Nothing here is app runtime, real customer data or clinical evidence.',
      '',
    ]),
    'package.json': jsonText({
      name: `@synthetic-rehearsal/${org.slug}-${project.slug}`,
      version: '1.0.0',
      private: true,
      type: 'module',
      description: `FICTIONAL synthetic rehearsal repository — ${project.name}`,
      scripts: { test: 'node --test test/*.test.js' },
    }),
    'src/index.js': text([
      '// FICTIONAL SYNTHETIC REHEARSAL CODE — V10 R03 / SW-352',
      `export const PROJECT_ID = '${project.id}';`,
      `export const TENANT_TAG = '${org.tenantTag}';`,
      'export const REHEARSAL_ONLY = true;',
    ]),
  };
}

function contractShapeTest(contractRelative) {
  return text([
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    '',
    `const schema = JSON.parse(readFileSync(new URL('../${contractRelative}', import.meta.url), 'utf8'));`,
    '',
    "test('fictional synthetic contract has a valid shape', () => {",
    "  assert.equal(schema.type, 'object');",
    '  assert.match(schema.version, /^\\d+\\.\\d+\\.\\d+$/);',
    "  assert.ok(String(schema.title).includes('Fictional'));",
    '  assert.ok(Array.isArray(schema.required) && schema.required.length > 0);',
    '  for (const key of schema.required) {',
    "    assert.equal(typeof schema.properties[key], 'object', 'required field ' + key + ' must be declared');",
    '  }',
    '  assert.equal(schema.additionalProperties, false);',
    '});',
  ]);
}

function consumerCompatTest(envVar, label) {
  return text([
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { readFileSync } from 'node:fs';",
    '',
    "const manifest = JSON.parse(readFileSync(new URL('../consumer-contract.json', import.meta.url), 'utf8'));",
    '',
    `test('fictional ${label} consumer accepts the pinned synthetic contract', () => {`,
    `  const producerPath = process.env.${envVar};`,
    `  assert.ok(producerPath, '${envVar} must point at the synthetic producer contract');`,
    "  const schema = JSON.parse(readFileSync(producerPath, 'utf8'));",
    "  assert.equal(schema.version, manifest.pinnedContractVersion, 'producer contract version must match the pinned consumer contract');",
    "  assert.ok(Array.isArray(schema.required) && schema.required.includes(manifest.requiredField), 'producer contract must still require ' + manifest.requiredField);",
    "  assert.equal(schema.properties?.[manifest.requiredField]?.type, 'string', 'producer contract must keep ' + manifest.requiredField + ' as a string');",
    '});',
  ]);
}

const DF_ADMIN_NAV_PREFIX = text([
  '/*',
  ' * FICTIONAL SYNTHETIC ADMIN NAVIGATION — V10 R03 / SW-352',
  ' * Tenant: tenant:fic-desert-fig',
  ' * This is invented rehearsal data, not a real admin UI.',
  ' */',
  '',
  "export const ADMIN_NAV_TITLE = 'Desert Fig Fictional Clinics';",
  '',
  'export const NAV_SECTIONS = [',
  '  // BEGIN SYNTHETIC NAV ITEMS',
]);
const DF_ADMIN_NAV_SUFFIX = text([
  '  // END SYNTHETIC NAV ITEMS',
  '];',
  '',
  'export function adminNavLabels() {',
  '  return NAV_SECTIONS.map((item) => item.label);',
  '}',
]);

const DF_ADMIN_NAV_BLOCK_BASE = text([
  "  { id: 'overview', label: 'Overview' },",
  "  { id: 'schedule', label: 'Fictional schedule' },",
  "  { id: 'patients', label: 'Fictional patients' },",
  "  { id: 'providers', label: 'Fictional providers' },",
  "  { id: 'reports', label: 'Fictional reports' },",
  "  { id: 'settings', label: 'Settings' },",
]);
const DF_ADMIN_NAV_BLOCK_COMPACT = text([
  "  { id: 'overview', label: 'Overview' },",
  "  { id: 'schedule', label: 'Fictional schedule (compact)' },",
  "  { id: 'settings', label: 'Settings (compact)' },",
]);
const DF_ADMIN_NAV_BLOCK_EXPANDED = text([
  "  { id: 'overview', label: 'Overview' },",
  "  { id: 'schedule', label: 'Fictional schedule' },",
  "  { id: 'patients', label: 'Fictional patients' },",
  "  { id: 'providers', label: 'Fictional providers' },",
  "  { id: 'reports', label: 'Fictional reports' },",
  "  { id: 'settings', label: 'Settings' },",
  "  { id: 'lineage', label: 'Fictional lineage placeholder' },",
  "  { id: 'quality', label: 'Fictional 3D quality placeholder' },",
  "  { id: 'evaluation', label: 'Fictional AI evaluation placeholder' },",
]);

function dfAdminNav(block) {
  return `${DF_ADMIN_NAV_PREFIX}${block}${DF_ADMIN_NAV_SUFFIX}`;
}

const DF_ADMIN_NAV = dfAdminNav(DF_ADMIN_NAV_BLOCK_BASE);
const DF_ADMIN_NAV_COMPACT = dfAdminNav(DF_ADMIN_NAV_BLOCK_COMPACT);
const DF_ADMIN_NAV_EXPANDED = dfAdminNav(DF_ADMIN_NAV_BLOCK_EXPANDED);

function agentPrepNote(repo) {
  return text([
    '# Fictional agent preparation note — V10 R03 / SW-352',
    '',
    `- repositoryId: ${repo.id}`,
    `- branch: ${repo.currentBranch}`,
    `- tenantTag: ${repo.tenantTag}`,
    '- note: In the fixture, headCommit differs from baseCommit on this branch.',
    '- This committed note is synthetic rehearsal data; it carries no real agent work.',
    '',
  ]);
}

function consumerContractManifest(consumerProjectId, producerProjectId, pinnedContractVersion, requiredField, expects, contractPath) {
  return {
    schema: 'shall.syntheticRehearsal.consumerContract.v1',
    consumerProjectId,
    producerProjectId,
    pinnedContractVersion,
    requiredField,
    expects,
    contractPath,
  };
}

// ---------------------------------------------------------------------------
// Build one deterministic file plan per fixture repository.
// ---------------------------------------------------------------------------

function buildRepositoryPlans() {
  const plans = new Map();
  for (const repo of FIXTURE.repositories) {
    const project = PROJECTS[repo.projectId];
    const org = ORGS[repo.organizationId];
    const filesBefore = commonFiles(project, org);
    let dirtyAfter = {};

    if (repo.id === 'repo-nl-patient-app') {
      filesBefore[DIRTY_PATH['dirty-nl-booking-status-notice-copy']] = BOOKING_NOTICE_BEFORE;
      filesBefore['test/booking-status.test.js'] = BOOKING_NOTICE_TEST;
      filesBefore['consumer-contract.json'] = jsonText(consumerContractManifest(
        'proj-nl-patient-app', 'proj-nl-shared-contracts', '1.0.0', 'status',
        'booking.status (string, required)', 'contracts/booking-status.schema.json',
      ));
      filesBefore['test/consumer-contract-compat.test.js'] = consumerCompatTest('SHALL_R03_PRODUCER_CONTRACT', 'patient-app');
      dirtyAfter = { [DIRTY_PATH['dirty-nl-booking-status-notice-copy']]: BOOKING_NOTICE_AFTER };
    } else if (repo.id === 'repo-nl-shared-contracts') {
      filesBefore[DIRTY_PATH['dirty-nl-booking-status-contract']] = jsonText(BOOKING_STATUS_V1);
      filesBefore['test/contract-shape.test.js'] = contractShapeTest('contracts/booking-status.schema.json');
      dirtyAfter = { [DIRTY_PATH['dirty-nl-booking-status-contract']]: jsonText(BOOKING_STATUS_V2) };
    } else if (repo.id === 'repo-nl-ai-services') {
      filesBefore[DIRTY_PATH['dirty-nl-ai-eval-cases']] = jsonText(EVAL_CASES_V1);
      filesBefore['test/eval-cases.test.js'] = EVAL_CASES_TEST;
      dirtyAfter = { [DIRTY_PATH['dirty-nl-ai-eval-cases']]: jsonText(EVAL_CASES_AFTER) };
    } else if (repo.id === 'repo-nl-admin-ui') {
      filesBefore['src/styles/theme.css'] = NL_THEME_CSS_BEFORE;
      filesBefore['src/layout/AdminNav.jsx'] = NL_ADMIN_NAV;
      filesBefore['test/theme.test.js'] = NL_THEME_TEST;
      filesBefore['test/admin-nav.test.js'] = NL_ADMIN_NAV_TEST;
    } else if (repo.id === 'repo-nl-provider-app') {
      filesBefore['src/features/queue/ProviderQueue.js'] = NL_PROVIDER_QUEUE;
      filesBefore['test/provider-queue.test.js'] = NL_PROVIDER_QUEUE_TEST;
    } else if (repo.id === 'repo-df-patient-app') {
      filesBefore['src/features/intake/IntakeForm.js'] = DF_PATIENT_INTAKE;
      filesBefore['test/intake-form.test.js'] = DF_PATIENT_INTAKE_TEST;
    } else if (repo.id === 'repo-df-provider-app') {
      filesBefore['src/features/consult/SummaryPanel.js'] = DF_SUMMARY_PANEL;
      filesBefore['test/summary-panel.test.js'] = DF_SUMMARY_PANEL_TEST;
      filesBefore['consumer-contract.json'] = jsonText(consumerContractManifest(
        'proj-df-provider-app', 'proj-df-ai-services', '1.0.0', 'summary',
        'summary (string, required)', 'contracts/triage-summary.schema.json',
      ));
      filesBefore['test/consumer-contract-compat.test.js'] = consumerCompatTest('SHALL_R03_TRIAGE_CONTRACT', 'provider-app');
    } else if (repo.id === 'repo-df-admin-ui') {
      filesBefore[DIRTY_PATH['dirty-df-admin-theme-tokens']] = DF_ADMIN_TOKENS_BEFORE;
      filesBefore['src/layout/AdminNav.jsx'] = DF_ADMIN_NAV;
      filesBefore['test/theme-tokens.test.js'] = text([
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { readFileSync } from 'node:fs';",
        '',
        "const css = readFileSync(new URL('../src/styles/tenant-theme-tokens.css', import.meta.url), 'utf8');",
        '',
        "test('fictional tenant theme tokens are present', () => {",
        '  assert.match(css, /--df-color-brand:\\s*#[0-9a-f]{6}/);',
        '});',
      ]);
      dirtyAfter = { [DIRTY_PATH['dirty-df-admin-theme-tokens']]: DF_ADMIN_TOKENS_AFTER };
    } else if (repo.id === 'repo-df-shared-contracts') {
      filesBefore['contracts/fictional-record.schema.json'] = jsonText(FICTIONAL_RECORD_V1);
      filesBefore['test/contract-shape.test.js'] = contractShapeTest('contracts/fictional-record.schema.json');
    } else if (repo.id === 'repo-df-ai-services') {
      filesBefore['contracts/triage-summary.schema.json'] = jsonText(TRIAGE_SUMMARY_V1);
      filesBefore['test/contract-shape.test.js'] = contractShapeTest('contracts/triage-summary.schema.json');
    } else if (repo.id === 'repo-nl-synthetic-aesthetics-studio') {
      filesBefore['src/study.js'] = AESTHETICS_STUDY;
      filesBefore['test/study.test.js'] = AESTHETICS_STUDY_TEST;
    } else if (repo.id === 'repo-df-dune-drift') {
      filesBefore[DIRTY_PATH['dirty-df-game-palette']] = DF_PALETTE_BEFORE;
      filesBefore['test/palette.test.js'] = DF_PALETTE_TEST;
      dirtyAfter = { [DIRTY_PATH['dirty-df-game-palette']]: DF_PALETTE_AFTER };
    } else {
      throw new Error(`no synthetic content plan for repository ${repo.id}`);
    }

    const finalFiles = { ...filesBefore };
    if (repo.currentBranch !== 'main') {
      finalFiles['docs/rehearsal-agent-note.md'] = agentPrepNote(repo);
    }
    for (const [relative, content] of Object.entries(dirtyAfter)) {
      assert.ok(Object.prototype.hasOwnProperty.call(filesBefore, relative),
        `dirty change path ${relative} must exist in the baseline content of ${repo.id}`);
      assert.notEqual(content, filesBefore[relative], `dirty change must change bytes for ${relative}`);
      finalFiles[relative] = content;
    }

    plans.set(repo.id, { repo, project, org, filesBefore, dirtyAfter, finalFiles });
  }

  // Every fixture dirty change must have been materialised with a different byte hash.
  for (const change of FIXTURE.dirtyChanges) {
    const plan = plans.get(change.repositoryId);
    assert.ok(plan, `missing plan for dirty repository ${change.repositoryId}`);
    assert.ok(Object.prototype.hasOwnProperty.call(plan.dirtyAfter, change.files[0].path),
      `fixture dirty change ${change.id} has no generated dirty edit at ${change.files[0].path}`);
  }
  return plans;
}

function buildExpectedWorkingState(plans) {
  const repositories = FIXTURE.repositories.map((repo) => {
    const plan = plans.get(repo.id);
    const files = Object.keys(plan.finalFiles).sort().map((relative) => {
      const content = plan.finalFiles[relative];
      return { path: relative, sha256: sha256Hex(content), bytes: Buffer.byteLength(content, 'utf8') };
    });
    return {
      repositoryId: repo.id,
      organizationId: repo.organizationId,
      tenantTag: repo.tenantTag,
      branch: repo.currentBranch,
      dirtyChangeIds: [...repo.dirtyChangeIds],
      files,
    };
  });
  const dirtyChanges = FIXTURE.dirtyChanges.map((change) => {
    const plan = plans.get(change.repositoryId);
    const relative = change.files[0].path;
    return {
      id: change.id,
      repositoryId: change.repositoryId,
      path: relative,
      afterSha256: sha256Hex(plan.finalFiles[relative]),
    };
  });
  const tenants = FIXTURE.snapshot.before.tenants.map((tenant) => ({
    organizationId: tenant.organizationId,
    tenantTag: tenant.tenantTag,
  }));
  const state = {
    schema: 'shall.v10.r03.portfolioWorkingSnapshot.v1',
    tenants,
    repositories,
    dirtyChanges,
  };
  state.digest = sha256Hex(state);
  return state;
}

// ---------------------------------------------------------------------------
// Materialisation (real git) and snapshot helpers
// ---------------------------------------------------------------------------

function materializePortfolio(tempRoot, plans) {
  const repoRoot = path.join(tempRoot, 'synthetic-rehearsal', 'repos');
  const observations = [];
  const dirtyObserved = [];

  for (const repo of FIXTURE.repositories) {
    const dir = path.join(tempRoot, ...repo.localPath.split('/'));
    mkdirSync(dir, { recursive: true });
    gitOk(dir, ['init', '-b', 'main']);
    gitOk(dir, ['config', 'commit.gpgsign', 'false']);
    gitOk(dir, ['config', 'core.autocrlf', 'false']);
    gitOk(dir, ['config', 'user.name', 'Synthetic Rehearsal Author']);
    gitOk(dir, ['config', 'user.email', 'synthetic-rehearsal@example.invalid']);

    const plan = plans.get(repo.id);
    writeFiles(dir, plan.filesBefore);
    gitOk(dir, ['add', '-A']);
    gitOk(dir, ['commit', '-m', `chore(synthetic): baseline for ${repo.id}`]);
    const mainCommit = gitTrim(dir, ['rev-parse', 'HEAD']);
    let headCommit = mainCommit;

    if (repo.currentBranch !== 'main') {
      gitOk(dir, ['checkout', '-b', repo.currentBranch]);
      writeFiles(dir, { 'docs/rehearsal-agent-note.md': agentPrepNote(repo) });
      gitOk(dir, ['add', '-A']);
      gitOk(dir, ['commit', '-m', `chore(synthetic): ${repo.currentBranch} agent preparation`]);
      headCommit = gitTrim(dir, ['rev-parse', 'HEAD']);
    }

    if (Object.keys(plan.dirtyAfter).length > 0) {
      writeFiles(dir, plan.dirtyAfter);
    }

    // Keep the leading status column: git's porcelain " M path" means
    // unstaged modification (trimming the whole output would drop that space).
    const status = gitOk(dir, ['status', '--porcelain=v1']).replace(/\n$/, '');
    const diffPaths = gitTrim(dir, ['diff', '--name-only'])
      .split('\n').filter(Boolean).sort();
    const expectedDirtyPaths = [...repo.dirtyChangeIds]
      .map((id) => DIRTY[id].files[0].path).sort();
    assert.deepEqual(diffPaths, expectedDirtyPaths, `${repo.id}: git diff must show exactly its dirty files`);
    if (expectedDirtyPaths.length === 0) {
      assert.equal(status, '', `${repo.id}: clean repository must have an empty git status`);
    } else {
      const lines = status.split('\n').filter(Boolean).sort();
      assert.deepEqual(
        lines,
        expectedDirtyPaths.map((relative) => ` M ${relative}`).sort(),
        `${repo.id}: git status must show only unstaged modifications to the dirty files`,
      );
    }

    const fileHashes = describeWorkingFiles(dir);
    observations.push({
      repositoryId: repo.id,
      organizationId: repo.organizationId,
      tenantTag: repo.tenantTag,
      projectId: repo.projectId,
      projectKind: PROJECTS[repo.projectId].kind,
      localPath: repo.localPath,
      mainCommit,
      branch: repo.currentBranch,
      headCommit,
      dirtyChangeIds: [...repo.dirtyChangeIds],
      workingFileCount: fileHashes.length,
      workingTreeFilesDigest: sha256Hex(fileHashes.map((file) => ({ path: file.path, sha256: file.sha256 }))),
      gitStatusLineCount: status === '' ? 0 : status.split('\n').length,
      gitDiffFileCount: diffPaths.length,
    });

    for (const change of repo.dirtyChangeIds.map((id) => DIRTY[id])) {
      const relative = change.files[0].path;
      const numstat = gitTrim(dir, ['diff', '--numstat', '--', relative]);
      const [added, removed] = numstat.split('\t');
      const diffText = gitOk(dir, ['diff', '--', relative]);
      const baselineContent = plan.filesBefore[relative];
      const afterContent = plan.finalFiles[relative];
      const actualAfter = sha256File(path.join(dir, ...relative.split('/')));
      dirtyObserved.push({
        id: change.id,
        repositoryId: change.repositoryId,
        organizationId: change.organizationId,
        tenantTag: change.tenantTag,
        path: relative,
        branch: repo.currentBranch,
        ownerAgentId: change.ownerAgentId,
        expectedBeforeSha256: sha256Hex(baselineContent),
        expectedAfterSha256: sha256Hex(afterContent),
        actualAfterSha256: actualAfter,
        linesAdded: Number(added),
        linesRemoved: Number(removed),
        diffDigest: sha256Hex(diffText),
        diffBytes: Buffer.byteLength(diffText, 'utf8'),
        uncommitted: true,
      });
    }
  }

  return { repoRoot, observations, dirtyObserved };
}

function inspectIsolation(tempRoot) {
  const repoRoot = path.join(tempRoot, 'synthetic-rehearsal', 'repos');
  const result = {
    tenantRoots: {},
    repositoriesPerTenant: {},
    repoSetMatchesFixture: true,
    independentGitDirs: 0,
    uniqueGitDirs: 0,
    remotesObserved: 0,
    remoteOrUrlConfigEntries: 0,
    alternatesOrCommonDirFiles: 0,
    symlinksObserved: 0,
    unsafeTrackedPaths: 0,
    crossTenantWorkingTreeFilesScanned: 0,
    crossTenantHistoryBlobMatches: 0,
    crossTenantWorkingTreeMatches: 0,
    scannedTokens: [],
    verdict: 'pass',
  };

  const tenantDirs = [];
  for (const org of FIXTURE.organizations) {
    const tenantRoot = path.join(repoRoot, org.slug);
    result.tenantRoots[org.slug] = `synthetic-rehearsal/repos/${org.slug}`;
    assert.ok(existsSync(tenantRoot), `missing tenant root ${org.slug}`);
    const expectedSlugs = FIXTURE.projects
      .filter((project) => project.organizationId === org.id)
      .map((project) => project.slug)
      .sort();
    const actualSlugs = readdirSync(tenantRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    assert.deepEqual(actualSlugs, expectedSlugs, `tenant ${org.slug} must contain only its own projects`);
    result.repositoriesPerTenant[org.slug] = actualSlugs.length;
    tenantDirs.push(tenantRoot);
  }

  const gitDirs = new Set();
  for (const repo of FIXTURE.repositories) {
    const dir = path.join(tempRoot, ...repo.localPath.split('/'));
    const org = ORGS[repo.organizationId];
    const other = FIXTURE.organizations.find((candidate) => candidate.id !== org.id);
    const dirReal = realpathSync(dir);
    const tenantReal = realpathSync(path.join(repoRoot, org.slug));
    assert.ok(dirReal.startsWith(`${tenantReal}${path.sep}`), `${repo.id} escapes its tenant root`);

    assert.equal(realpathSync(gitTrim(dir, ['rev-parse', '--show-toplevel'])), dirReal,
      `${repo.id}: git toplevel must be this disposable repo`);
    const gitDir = realpathSync(gitTrim(dir, ['rev-parse', '--absolute-git-dir']));
    const commonDir = realpathSync(path.join(dir, gitTrim(dir, ['rev-parse', '--git-common-dir'])));
    assert.equal(commonDir, realpathSync(path.join(dir, '.git')), `${repo.id}: unexpected shared git common dir`);
    assert.equal(gitDir, realpathSync(path.join(dir, '.git')), `${repo.id}: unexpected absolute git dir`);
    gitDirs.add(gitDir);

    assert.equal(gitTrim(dir, ['remote']), '', `${repo.id}: must have no remote`);
    const remoteConfig = git(dir, ['config', '--local', '--get-regexp', '^(remote|url)\\.']);
    assert.ok([0, 1].includes(remoteConfig.status), `${repo.id}: git config read failed`);
    assert.equal(remoteConfig.stdout.trim(), '', `${repo.id}: must have no remote/url config`);
    result.remotesObserved += 0;
    result.remoteOrUrlConfigEntries += remoteConfig.stdout.trim() === '' ? 0 : remoteConfig.stdout.trim().split('\n').length;

    for (const candidate of ['.git/objects/info/alternates', '.git/commondir']) {
      if (existsSync(path.join(dir, candidate))) result.alternatesOrCommonDirFiles += 1;
    }
    assert.equal(result.alternatesOrCommonDirFiles, 0, `${repo.id}: alternates/commondir must be absent`);

    for (const entry of walkFiles(dir, { includeGit: true })) {
      if (entry.type === 'symlink') {
        result.symlinksObserved += 1;
        // Fail loudly: a symlink could escape the disposable tenant root.
        throw new Error(`unexpected symlink ${entry.path} in ${repo.id} -> ${readlinkSync(entry.abs)}`);
      }
    }

    const tracked = gitOk(dir, ['ls-files', '-z']).split('\0').filter(Boolean);
    for (const relative of tracked) {
      const normalized = relative.replaceAll('\\', '/');
      const inside = path.resolve(dirReal, ...normalized.split('/'));
      if (normalized.startsWith('/') || normalized.split('/').includes('..') ||
          !inside.startsWith(`${dirReal}${path.sep}`)) {
        result.unsafeTrackedPaths += 1;
      }
    }

    const otherTokens = [other.tenantTag, other.id, other.slug, other.name, other.tenantId];
    result.scannedTokens = [...new Set([...result.scannedTokens, ...otherTokens])];
    for (const entry of walkFiles(dir)) {
      if (entry.type !== 'file') continue;
      const buffer = readFileSync(entry.abs);
      result.crossTenantWorkingTreeFilesScanned += 1;
      for (const token of otherTokens) {
        if (buffer.includes(token)) {
          result.crossTenantWorkingTreeMatches += 1;
          throw new Error(`cross-tenant token ${token} found in ${repo.id}:${entry.path}`);
        }
      }
    }
    const pattern = otherTokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const revs = gitTrim(dir, ['rev-list', '--all']).split('\n').filter(Boolean);
    const grep = git(dir, ['grep', '-I', '-n', '-E', '-e', pattern, ...revs]);
    assert.ok([0, 1].includes(grep.status), `${repo.id}: git grep failed: ${grep.stderr}`);
    if (grep.status === 0) result.crossTenantHistoryBlobMatches += grep.stdout.split('\n').filter(Boolean).length;
    assert.equal(grep.status, 1, `${repo.id}: cross-tenant token found in git history:\n${grep.stdout}`);
  }

  result.independentGitDirs = gitDirs.size;
  result.uniqueGitDirs = gitDirs.size;
  assert.equal(result.independentGitDirs, FIXTURE.repositories.length);
  assert.equal(tenantDirs.length, FIXTURE.organizations.length);
  assert.equal(result.remotesObserved, 0);
  assert.equal(result.remoteOrUrlConfigEntries, 0);
  assert.equal(result.symlinksObserved, 0);
  assert.equal(result.unsafeTrackedPaths, 0);
  assert.equal(result.crossTenantWorkingTreeMatches, 0);
  assert.equal(result.crossTenantHistoryBlobMatches, 0);
  result.scannedTokens.sort();
  return result;
}

function snapshotWorkingState(tempRoot) {
  const repoRoot = path.join(tempRoot, 'synthetic-rehearsal', 'repos');
  const repositories = [];
  const repositoryRefs = [];
  for (const repo of FIXTURE.repositories) {
    const dir = path.join(tempRoot, ...repo.localPath.split('/'));
    const { branch, head } = readRepositoryRef(dir);
    const files = describeWorkingFiles(dir);
    repositories.push({
      repositoryId: repo.id,
      organizationId: repo.organizationId,
      tenantTag: repo.tenantTag,
      branch,
      dirtyChangeIds: [...repo.dirtyChangeIds],
      files,
    });
    repositoryRefs.push({ repositoryId: repo.id, branch, head });
  }
  const dirtyChanges = FIXTURE.dirtyChanges.map((change) => {
    const repo = REPOS[change.repositoryId];
    const dir = path.join(tempRoot, ...repo.localPath.split('/'));
    return {
      id: change.id,
      repositoryId: change.repositoryId,
      path: change.files[0].path,
      afterSha256: sha256File(path.join(dir, ...change.files[0].path.split('/'))),
    };
  });
  const tenants = FIXTURE.snapshot.before.tenants.map((tenant) => ({
    organizationId: tenant.organizationId,
    tenantTag: tenant.tenantTag,
  }));
  const state = {
    schema: 'shall.v10.r03.portfolioWorkingSnapshot.v1',
    tenants,
    repositories,
    dirtyChanges,
  };
  state.digest = sha256Hex(state);
  return { state, repositoryRefs };
}

function collectFullTreeManifest(root) {
  const lines = walkFiles(root, { includeGit: true })
    // `.git/hooks/*.sample` are Git installation templates, not rehearsal
    // state: Git 2.54 ships sendemail-validate.sample while Git 2.39 does not.
    // Exclude that template directory so the committed file count is portable;
    // every other `.git` metadata/state file stays in the digest.
    .filter((entry) => !entry.path.includes('/.git/hooks/'))
    .map((entry) => {
      if (entry.type === 'symlink') return `symlink\t${entry.path}\t${readlinkSync(entry.abs)}`;
      const stat = lstatSync(entry.abs);
      return `file\t${entry.path}\t${sha256File(entry.abs)}\t${(stat.mode & 0o777).toString(8)}`;
    }).sort();
  return { digest: sha256Hex(lines.join('\n')), fileCount: lines.length };
}

function diffWorkingStates(before, after) {
  const changes = [];
  const beforeRepos = byId(before.repositories);
  const afterRepos = byId(after.repositories);
  for (const repoId of Object.keys(beforeRepos)) {
    const a = beforeRepos[repoId];
    const b = afterRepos[repoId];
    if (!b) { changes.push(`${repoId}:repository-missing`); continue; }
    if (a.branch !== b.branch) changes.push(`${repoId}:branch:${a.branch}->${b.branch}`);
    const aFiles = new Map(a.files.map((file) => [file.path, file.sha256]));
    const bFiles = new Map(b.files.map((file) => [file.path, file.sha256]));
    for (const [relative, digest] of aFiles) {
      if (!bFiles.has(relative)) changes.push(`${repoId}:${relative}:removed`);
      else if (bFiles.get(relative) !== digest) changes.push(`${repoId}:${relative}:changed`);
    }
    for (const relative of bFiles.keys()) if (!aFiles.has(relative)) changes.push(`${repoId}:${relative}:added`);
  }
  for (const repoId of Object.keys(afterRepos)) if (!beforeRepos[repoId]) changes.push(`${repoId}:repository-added`);
  return changes.sort();
}

// ---------------------------------------------------------------------------
// Scratch clones. Every scenario after the before-snapshot runs in these
// copies, never in the preserved portfolio repositories.
// ---------------------------------------------------------------------------

function cloneRepositoryForRehearsal(tempRoot, repo, name) {
  const source = path.join(tempRoot, ...repo.localPath.split('/'));
  const destination = path.join(tempRoot, 'synthetic-rehearsal', 'scratch', name);
  mkdirSync(path.dirname(destination), { recursive: true });
  gitOk(path.dirname(destination), [
    'clone', '--quiet', '--no-hardlinks', '--branch', 'main', source, destination,
  ]);
  gitOk(destination, ['remote', 'remove', 'origin']);
  assert.equal(gitTrim(destination, ['remote']), '', `${name}: scratch clone must not keep a remote`);
  assert.equal(gitTrim(destination, ['branch', '--show-current']), 'main');
  assert.equal(gitTrim(destination, ['status', '--porcelain']), '');
  return destination;
}

function commitFiles(dir, files, message) {
  writeFiles(dir, files);
  gitOk(dir, ['add', '-A']);
  gitOk(dir, ['commit', '-m', message]);
  return gitTrim(dir, ['rev-parse', 'HEAD']);
}

function testEvidence(result) {
  return {
    exitCode: result.exitCode,
    tests: result.tests,
    pass: result.pass,
    fail: result.fail,
    skipped: result.skipped,
    cancelled: result.cancelled,
    names: result.names,
    failureMessages: result.failureMessages,
  };
}

// ---------------------------------------------------------------------------
// 1. Disjoint concurrent branches merge cleanly with real git.
// ---------------------------------------------------------------------------

function rehearseDisjointMerges(tempRoot) {
  const repo = REPOS['repo-nl-admin-ui'];
  const dir = cloneRepositoryForRehearsal(tempRoot, repo, 'disjoint-merge-nl-admin-ui');
  const base = gitTrim(dir, ['rev-parse', 'main']);
  const branchA = 'feature/nl-admin-theme-focus';
  const branchB = 'feature/nl-admin-nav-shortcut';

  gitOk(dir, ['checkout', '-b', branchA, 'main']);
  const headA = commitFiles(dir, {
    'src/styles/theme.css': NL_THEME_CSS_AFTER_FOCUS,
    'test/theme.test.js': NL_THEME_TEST_AFTER_FOCUS,
  }, 'feat(synthetic): focus token for fictional Nile Lantern admin');

  gitOk(dir, ['checkout', 'main']);
  gitOk(dir, ['checkout', '-b', branchB, 'main']);
  const headB = commitFiles(dir, {
    'src/layout/AdminNav.jsx': NL_ADMIN_NAV_SHORTCUT,
    'test/admin-nav-shortcut.test.js': NL_ADMIN_NAV_SHORTCUT_TEST,
  }, 'feat(synthetic): shortcut label for fictional Nile Lantern admin');

  gitOk(dir, ['checkout', 'main']);
  gitOk(dir, ['checkout', '-b', 'rehearsal/merge-disjoint', 'main']);

  const namesA = gitTrim(dir, ['diff', '--name-only', `main..${branchA}`])
    .split('\n').filter(Boolean).sort();
  const namesB = gitTrim(dir, ['diff', '--name-only', `main..${branchB}`])
    .split('\n').filter(Boolean).sort();
  const overlap = namesA.filter((name) => namesB.includes(name));
  assert.deepEqual(overlap, [], 'the two concurrent branches must touch disjoint files');
  assert.deepEqual(namesA, ['src/styles/theme.css', 'test/theme.test.js']);
  assert.deepEqual(namesB, ['src/layout/AdminNav.jsx', 'test/admin-nav-shortcut.test.js']);

  const mergeA = git(dir, ['merge', '--no-ff', '--no-edit', branchA]);
  assert.equal(mergeA.status, 0, mergeA.stderr || mergeA.stdout);
  const mergeCommitA = gitTrim(dir, ['rev-parse', 'HEAD']);
  const mergeB = git(dir, ['merge', '--no-ff', '--no-edit', branchB]);
  assert.equal(mergeB.status, 0, mergeB.stderr || mergeB.stdout);
  const mergeCommitB = gitTrim(dir, ['rev-parse', 'HEAD']);

  assert.equal(gitTrim(dir, ['status', '--porcelain']), '');
  assert.equal(gitTrim(dir, ['diff', '--name-only', '--diff-filter=U']), '');
  for (const head of [headA, headB]) {
    assert.equal(git(dir, ['merge-base', '--is-ancestor', head, 'HEAD']).status, 0,
      `merged branch head ${head} must be an ancestor of the merge branch`);
  }
  const mergedFiles = gitTrim(dir, ['diff', '--name-only', 'main..HEAD'])
    .split('\n').filter(Boolean).sort();
  assert.deepEqual(mergedFiles, [...new Set([...namesA, ...namesB])].sort());

  const tests = runNodeTests(dir, [
    'test/theme.test.js', 'test/admin-nav.test.js', 'test/admin-nav-shortcut.test.js',
  ]);
  assert.equal(tests.exitCode, 0, JSON.stringify(tests));
  assert.equal(tests.fail, 0);

  return {
    repositoryId: repo.id,
    baseCommit: base,
    branches: [
      { name: branchA, headCommit: headA, changedFiles: namesA },
      { name: branchB, headCommit: headB, changedFiles: namesB },
    ],
    disjointChangedFiles: true,
    overlappingChangedFiles: overlap,
    mergeCommits: [mergeCommitA, mergeCommitB],
    mergeConflictFiles: [],
    cleanMerge: true,
    mergedFiles,
    tests: {
      command: 'node --test --test-reporter=tap test/theme.test.js test/admin-nav.test.js test/admin-nav-shortcut.test.js',
      ...testEvidence(tests),
    },
  };
}

// ---------------------------------------------------------------------------
// 2. The fixture's two conflicting branch pairs conflict on a real `git merge`.
// ---------------------------------------------------------------------------

function conflictScenarioContent(conflictId) {
  if (conflictId === 'conflict-nl-booking-status-contract') {
    return {
      contentA: jsonText(BOOKING_STATUS_V2),
      contentB: jsonText(BOOKING_STATUS_COMPAT),
      tokensA: ['bookingState', 'triageBand'],
      tokensB: ['displayLabel'],
    };
  }
  if (conflictId === 'conflict-df-admin-navigation') {
    return {
      contentA: DF_ADMIN_NAV_COMPACT,
      contentB: DF_ADMIN_NAV_EXPANDED,
      tokensA: ['(compact)'],
      tokensB: ['Fictional lineage placeholder'],
    };
  }
  throw new Error(`no generated content for conflict ${conflictId}`);
}

function rehearseConflict(tempRoot, conflict, index) {
  const repo = REPOS[conflict.repositoryId];
  const dir = cloneRepositoryForRehearsal(tempRoot, repo, `conflict-${conflict.id}`);
  const file = conflict.conflict.file;
  const [branchA, branchB] = conflict.branches.map((branch) => branch.name);
  const content = conflictScenarioContent(conflict.id);
  const base = gitTrim(dir, ['rev-parse', 'main']);
  const baseFileSha = sha256File(path.join(dir, ...file.split('/')));

  gitOk(dir, ['checkout', '-b', branchA, 'main']);
  const headA = commitFiles(dir, { [file]: content.contentA }, `feat(synthetic): ${branchA}`);
  gitOk(dir, ['checkout', 'main']);
  gitOk(dir, ['checkout', '-b', branchB, 'main']);
  const headB = commitFiles(dir, { [file]: content.contentB }, `feat(synthetic): ${branchB}`);
  assert.notEqual(headA, base);
  assert.notEqual(headB, base);
  assert.notEqual(headA, headB);

  gitOk(dir, ['checkout', 'main']);
  gitOk(dir, ['checkout', '-b', `rehearsal/conflict-attempt-${index}`, 'main']);
  const mergeA = git(dir, ['merge', '--no-ff', '--no-edit', branchA]);
  assert.equal(mergeA.status, 0, mergeA.stderr || mergeA.stdout);
  const preConflictHead = gitTrim(dir, ['rev-parse', 'HEAD']);
  const mergeB = git(dir, ['merge', '--no-ff', '--no-edit', branchB]);
  assert.notEqual(mergeB.status, 0, `${conflict.id}: merging the second branch must conflict`);
  const mergeOutput = `${mergeB.stdout}\n${mergeB.stderr}`;
  const conflictDetected = /CONFLICT/.test(mergeOutput);

  const conflictedPaths = gitTrim(dir, ['diff', '--name-only', '--diff-filter=U'])
    .split('\n').filter(Boolean);
  assert.deepEqual(conflictedPaths, [file]);

  const unmerged = gitTrim(dir, ['ls-files', '-u']).split('\n').filter(Boolean);
  const stages = [...new Set(unmerged.map((line) => line.split('\t')[0].trim().split(/\s+/)[2]))].sort();
  assert.deepEqual(stages, ['1', '2', '3'], `${conflict.id}: expected base/ours/theirs index stages`);

  const conflictText = readFileSync(path.join(dir, ...file.split('/')), 'utf8');
  const lineCount = conflictText.split('\n').length;
  let startLine = null;
  let endLine = null;
  let midLine = null;
  conflictText.split('\n').forEach((line, lineIndex) => {
    if (line.startsWith('<<<<<<<')) startLine = lineIndex + 1;
    if (line.startsWith('=======') && midLine === null) midLine = lineIndex + 1;
    if (line.startsWith('>>>>>>>')) endLine = lineIndex + 1;
  });
  assert.ok(startLine && midLine && endLine, `${conflict.id}: conflict markers must be present`);
  const bothSidesPresent = [...content.tokensA, ...content.tokensB]
    .every((token) => conflictText.includes(token));
  assert.equal(bothSidesPresent, true, `${conflict.id}: both sides must be preserved in the conflict file`);

  gitOk(dir, ['merge', '--abort']);
  assert.equal(gitTrim(dir, ['status', '--porcelain']), '');
  assert.equal(gitTrim(dir, ['rev-parse', 'HEAD']), preConflictHead);
  assert.notEqual(git(dir, ['rev-parse', '--verify', '-q', 'MERGE_HEAD']).status, 0);
  assert.equal(sha256File(path.join(dir, ...file.split('/'))), sha256Hex(content.contentA),
    `${conflict.id}: merge --abort must restore the pre-second-merge (first merged branch) bytes`);
  gitOk(dir, ['checkout', 'main']);
  assert.equal(sha256File(path.join(dir, ...file.split('/'))), baseFileSha,
    `${conflict.id}: the main file bytes must still be the baseline after the merge attempt`);

  return {
    id: conflict.id,
    repositoryId: repo.id,
    organizationId: conflict.organizationId,
    tenantTag: conflict.tenantTag,
    baseCommit: base,
    file,
    branches: [
      { name: branchA, headCommit: headA, intent: conflict.branches[0].intent },
      { name: branchB, headCommit: headB, intent: conflict.branches[1].intent },
    ],
    fixtureDeclaredHunkRange: conflict.conflict.hunkRange,
    fixtureExpected: conflict.expected,
    fixtureAutoMergeAllowed: conflict.conflict.autoMergeAllowed,
    mergeAttempt: {
      firstMergeExitCode: mergeA.status,
      secondMergeExitCode: mergeB.status,
      conflictDetected,
      conflictedPaths,
      unmergedIndexStages: stages,
      conflictMarkerSpan: { startLine, endLine },
      conflictMarkerCounts: {
        ours: (conflictText.match(/^<<<<<<< /gm) ?? []).length,
        separator: (conflictText.match(/^=======$/gm) ?? []).length,
        theirs: (conflictText.match(/^>>>>>>> /gm) ?? []).length,
      },
      bothSidesPresent,
      autoResolutionAttempted: false,
      autoMergeAllowed: false,
      aborted: true,
      headUnchangedAfterAbort: true,
      workingTreeCleanAfterAbort: true,
      fileBytesAfterAbortEqualFirstMergeContent: true,
      mainFileBytesEqualBaseline: true,
    },
    manualResolutionRequired: true,
    detectedByActualMerge: conflictDetected && mergeB.status !== 0,
    conflictSpanLineCount: lineCount,
  };
}

// ---------------------------------------------------------------------------
// 3. Scoped change: preview -> apply -> tests -> review receipt -> reverse.
// ---------------------------------------------------------------------------

function buildReviewReceipt({ plan, preview, candidateCommit, changedFiles, lineStats, tests, snapshotDigest }) {
  const testsDigest = sha256Hex(tests);
  const consumerTest = tests.find((entry) => entry.id === 'consumer-contract-compat-patient-app');
  const unitTest = tests.find((entry) => entry.id === 'unit-shared-contracts');
  const snapshotTest = tests.find((entry) => entry.id === 'snapshot-preservation-check');

  const checks = [
    {
      id: 'only_allowed_write_path_changed',
      passed: changedFiles.length === plan.scope.allowedWritePaths.length &&
        changedFiles.every((file) => plan.scope.allowedWritePaths.includes(file)),
      expected: plan.scope.allowedWritePaths,
      actual: changedFiles,
    },
    {
      id: 'within_change_limits',
      passed: changedFiles.length <= plan.scope.maxChangedFiles &&
        lineStats.linesAdded <= plan.scope.maxLinesAdded &&
        lineStats.linesRemoved <= plan.scope.maxLinesRemoved,
      limits: {
        maxChangedFiles: plan.scope.maxChangedFiles,
        maxLinesAdded: plan.scope.maxLinesAdded,
        maxLinesRemoved: plan.scope.maxLinesRemoved,
      },
      actual: { changedFiles: changedFiles.length, ...lineStats },
    },
    {
      id: 'unit-shared-contracts',
      passed: unitTest.exitCode === 0 && unitTest.fail === 0,
      exitCode: unitTest.exitCode,
    },
    {
      id: 'consumer-contract-compat-patient-app',
      passed: consumerTest.exitCode === 0 && consumerTest.fail === 0,
      exitCode: consumerTest.exitCode,
      failureMessages: consumerTest.failureMessages,
    },
    {
      id: 'tenant-isolation-matrix',
      passed: false,
      outcome: 'not_exercised_runtime_surfaces',
      detail: 'The eight fixture isolation surfaces (search, caches, embeddings, memory, exports, logs, plugins, workers) were not executed; only git/file tenant isolation was verified separately.',
    },
    {
      id: 'snapshot-preservation-check',
      passed: snapshotTest.observedOutcome === 'passed',
      snapshotDigest,
    },
  ];

  const blockingReasons = [];
  if (!checks.find((check) => check.id === 'consumer-contract-compat-patient-app').passed) {
    blockingReasons.push('consumer-contract-compat-patient-app: the pinned fictional patient-app consumer rejects contract 2.0.0');
  }
  if (!checks.find((check) => check.id === 'tenant-isolation-matrix').passed) {
    blockingReasons.push('tenant-isolation-matrix: runtime isolation surfaces were not exercised');
  }

  const receipt = {
    schema: 'shall.v10.r03.deterministicReviewReceipt.v1',
    planId: plan.id,
    authorAgentId: plan.authorAgentId,
    reviewerAgentId: plan.review.reviewerAgentId,
    reviewerDistinctFromAuthor: plan.authorAgentId !== plan.review.reviewerAgentId,
    reviewKind: 'deterministic_harness_receipt',
    independentHumanOrAgentReview: false,
    note: 'Computed by the rehearsal harness from observed git and test artifacts. The reviewer id is the fixture descriptor; no separate human or agent reviewer participated.',
    reviewedCommit: candidateCommit,
    previewDiffDigest: preview.diffDigest,
    changedFiles,
    checks,
    blockingReasons,
    verdict: blockingReasons.length === 0 ? 'passed' : 'blocked',
    requiredArtifacts: {
      previewDiffDigest: preview.diffDigest,
      testEvidenceDigest: testsDigest,
      incompatibleConsumer: 'incompatible-consumer-nl-patient-app-booking-status',
      snapshotBeforeDigest: snapshotDigest,
    },
    selfApprovalAllowed: false,
  };
  receipt.receiptDigest = sha256Hex(receipt);
  return { receipt, testsDigest };
}

function rehearseScopedChange(tempRoot, { expectedDigest } = {}) {
  const repo = REPOS[PLAN.repositoryId];
  const consumerRepo = REPOS['repo-nl-patient-app'];
  const producerDir = cloneRepositoryForRehearsal(tempRoot, repo, 'scoped-change-producer');
  const consumerDir = cloneRepositoryForRehearsal(tempRoot, consumerRepo, 'scoped-change-consumer');
  const scratchRoot = path.join(tempRoot, 'synthetic-rehearsal', 'scratch');
  const allowed = PLAN.scope.allowedWritePaths[0];
  assert.equal(allowed, 'contracts/booking-status.schema.json');
  assert.deepEqual(PLAN.scope.allowedWritePaths, [allowed]);

  const base = gitTrim(producerDir, ['rev-parse', 'main']);
  assert.equal(gitTrim(producerDir, ['branch', '--show-current']), 'main');
  const producerContractPath = path.join(producerDir, ...allowed.split('/'));
  const beforeContent = readFileSync(producerContractPath, 'utf8');
  assert.equal(beforeContent, jsonText(BOOKING_STATUS_V1),
    'the cloned producer main must contain the generated v1 schema bytes');
  const beforeSha = sha256Hex(beforeContent);
  const proposedContent = jsonText(BOOKING_STATUS_V2);

  // --- preview: a dry-run diff over two scratch files, zero writes to a repo
  const previewRoot = path.join(scratchRoot, 'scoped-preview');
  const previewFiles = {
    'before/contracts/booking-status.schema.json': beforeContent,
    'after/contracts/booking-status.schema.json': proposedContent,
  };
  writeFiles(previewRoot, previewFiles);
  const previewDiff = git(previewRoot, [
    'diff', '--no-index', '--no-color', '--',
    'before/contracts/booking-status.schema.json', 'after/contracts/booking-status.schema.json',
  ]);
  assert.equal(previewDiff.status, 1, 'git diff --no-index returns 1 because the preview differs');
  const diffText = previewDiff.stdout;
  const addedLines = diffText.split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++')).length;
  const removedLines = diffText.split('\n')
    .filter((line) => line.startsWith('-') && !line.startsWith('---')).length;
  const preview = {
    mode: 'dry_run_no_writes',
    writesPerformed: 0,
    files: [{ path: allowed, changeKind: 'modified', linesAdded: addedLines, linesRemoved: removedLines }],
    linesAdded: addedLines,
    linesRemoved: removedLines,
    diffDigest: sha256Hex(diffText),
    diffBytes: Buffer.byteLength(diffText, 'utf8'),
    requiresApproval: true,
    approvalState: 'pending_fixture_descriptor_only',
  };
  assert.equal(gitTrim(producerDir, ['status', '--porcelain']), '',
    'preview must not write to the producer repository');
  assert.equal(sha256File(producerContractPath), beforeSha);
  assert.ok(addedLines <= PLAN.scope.maxLinesAdded, `preview adds ${addedLines} lines (limit ${PLAN.scope.maxLinesAdded})`);
  assert.ok(removedLines <= PLAN.scope.maxLinesRemoved, `preview removes ${removedLines} lines (limit ${PLAN.scope.maxLinesRemoved})`);

  // --- apply the scoped change only to the allowed file, then commit
  gitOk(producerDir, ['checkout', '-b', PLAN.branch, 'main']);
  const candidateCommit = commitFiles(
    producerDir,
    { [allowed]: proposedContent },
    'feat(synthetic): scoped booking-status contract 2.0.0 (V10 R03 rehearsal)',
  );
  const changedFiles = gitTrim(producerDir, ['diff', '--name-only', `main..HEAD`])
    .split('\n').filter(Boolean).sort();
  assert.deepEqual(changedFiles, [allowed]);
  const numstatLine = gitTrim(producerDir, ['diff', '--numstat', `main..HEAD`]);
  const [statAdded, statRemoved] = numstatLine.split('\t');
  const lineStats = { linesAdded: Number(statAdded), linesRemoved: Number(statRemoved) };
  assert.deepEqual(lineStats, { linesAdded: addedLines, linesRemoved: removedLines });
  const scopeSatisfied = changedFiles.length === 1 && changedFiles[0] === allowed &&
    lineStats.linesAdded <= PLAN.scope.maxLinesAdded && lineStats.linesRemoved <= PLAN.scope.maxLinesRemoved;
  assert.equal(scopeSatisfied, true);

  // --- the required checks, executed for real
  const unit = runNodeTests(producerDir, ['test/contract-shape.test.js']);
  assert.equal(unit.exitCode, 0, JSON.stringify(unit));
  assert.ok(unit.tests >= 1, 'the producer unit test command must actually run a test');
  assert.equal(unit.fail, 0);

  const baselineContractPath = path.join(previewRoot, 'before', 'contracts', 'booking-status.schema.json');
  const baselineConsumer = runNodeTests(consumerDir, ['test/consumer-contract-compat.test.js'], {
    SHALL_R03_PRODUCER_CONTRACT: baselineContractPath,
  });
  assert.equal(baselineConsumer.exitCode, 0, JSON.stringify(baselineConsumer));
  assert.ok(baselineConsumer.tests >= 1, 'the baseline consumer control must actually run a test');
  assert.equal(baselineConsumer.fail, 0);

  const candidateConsumer = runNodeTests(consumerDir, ['test/consumer-contract-compat.test.js'], {
    SHALL_R03_PRODUCER_CONTRACT: producerContractPath,
  });
  assert.notEqual(candidateConsumer.exitCode, 0, 'the incompatible patient-app consumer test must fail on contract 2.0.0');
  assert.ok(candidateConsumer.tests >= 1, 'the candidate consumer test must actually run a test');
  assert.ok(candidateConsumer.fail >= 1);

  const snapshotAtReview = snapshotWorkingState(tempRoot).state.digest;
  assert.equal(snapshotAtReview, expectedDigest,
    'the portfolio snapshot must still equal its expected digest after preview/apply/tests');

  const tests = [
    {
      id: 'unit-shared-contracts',
      kind: 'unit',
      cwdRole: 'producer scratch clone',
      command: 'node --test --test-reporter=tap test/contract-shape.test.js',
      expectedOutcome: 'pass',
      observedOutcome: 'passed',
      ...testEvidence(unit),
    },
    {
      id: 'consumer-contract-compat-patient-app',
      kind: 'consumer_compatibility',
      cwdRole: 'patient-app scratch clone',
      command: 'SHALL_R03_PRODUCER_CONTRACT=<temp>/scoped-change-producer/contracts/booking-status.schema.json node --test --test-reporter=tap test/consumer-contract-compat.test.js',
      expectedOutcome: 'fail_until_incompatible_consumer_is_remediated',
      observedOutcome: 'failed_expected_incompatible',
      ...testEvidence(candidateConsumer),
    },
    {
      id: 'tenant-isolation-matrix',
      kind: 'tenant_isolation',
      expectedOutcome: 'zero_cross_tenant_records',
      observedOutcome: 'not_exercised_runtime_surfaces',
      detail: 'Only git/file tenant isolation was verified by this rehearsal; the eight runtime isolation surfaces were not exercised.',
    },
    {
      id: 'snapshot-preservation-check',
      kind: 'snapshot_preservation',
      expectedOutcome: 'digests_equal',
      observedOutcome: 'passed',
      snapshotDigest: snapshotAtReview,
      unintendedWrites: 0,
    },
  ];

  const { receipt, testsDigest } = buildReviewReceipt({
    plan: PLAN,
    preview,
    candidateCommit,
    changedFiles,
    lineStats,
    tests,
    snapshotDigest: snapshotAtReview,
  });
  assert.equal(receipt.reviewerDistinctFromAuthor, true);
  assert.equal(receipt.verdict, 'blocked');
  assert.ok(receipt.blockingReasons.length >= 1);

  // --- reverse the one scoped commit, with real `git revert`
  const revertResult = git(producerDir, ['revert', '--no-edit', candidateCommit]);
  assert.equal(revertResult.status, 0, revertResult.stderr || revertResult.stdout);
  const revertCommit = gitTrim(producerDir, ['rev-parse', 'HEAD']);
  const treeMatchesMain = gitTrim(producerDir, ['rev-parse', 'HEAD^{tree}']) ===
    gitTrim(producerDir, ['rev-parse', 'main^{tree}']);
  const restoredContent = readFileSync(producerContractPath, 'utf8');
  const restoredSha = sha256Hex(restoredContent);
  assert.equal(restoredContent, beforeContent);
  assert.equal(restoredSha, beforeSha);
  assert.equal(treeMatchesMain, true);
  assert.equal(gitTrim(producerDir, ['status', '--porcelain']), '');
  assert.equal(gitTrim(producerDir, ['diff', '--name-only', 'main..HEAD']), '');
  const snapshotAfterReverse = snapshotWorkingState(tempRoot).state.digest;
  assert.equal(snapshotAfterReverse, expectedDigest,
    'portfolio snapshot after reverse must equal its expected digest');

  return {
    planId: PLAN.id,
    repositoryId: repo.id,
    organizationId: repo.organizationId,
    tenantTag: repo.tenantTag,
    authorAgentId: PLAN.authorAgentId,
    branch: PLAN.branch,
    baseCommit: base,
    allowedWritePaths: [...PLAN.scope.allowedWritePaths],
    scopeLimits: {
      maxChangedFiles: PLAN.scope.maxChangedFiles,
      maxLinesAdded: PLAN.scope.maxLinesAdded,
      maxLinesRemoved: PLAN.scope.maxLinesRemoved,
    },
    preview,
    apply: {
      applied: true,
      candidateCommit,
      changedFiles,
      ...lineStats,
      scopeSatisfied,
      committedBy: 'Synthetic Rehearsal Committer <synthetic-rehearsal@example.invalid>',
    },
    tests,
    testsDigest,
    consumerCompatibility: {
      baselineControl: {
        command: 'SHALL_R03_PRODUCER_CONTRACT=<temp>/scoped-preview/before/contracts/booking-status.schema.json node --test --test-reporter=tap test/consumer-contract-compat.test.js',
        expectedOutcome: 'pass',
        observedOutcome: 'passed',
        ...testEvidence(baselineConsumer),
      },
      candidate: {
        command: 'SHALL_R03_PRODUCER_CONTRACT=<temp>/scoped-change-producer/contracts/booking-status.schema.json node --test --test-reporter=tap test/consumer-contract-compat.test.js',
        expectedOutcome: 'fail',
        observedOutcome: 'failed',
        ...testEvidence(candidateConsumer),
      },
    },
    review: receipt,
    reverse: {
      strategy: 'git_revert_single_scoped_commit',
      revertedCommit: candidateCommit,
      revertCommit,
      treeMatchesMain,
      restoredFileSha256: restoredSha,
      beforeSha256: beforeSha,
      fileHashEqualsBefore: restoredSha === beforeSha,
      workingTreeClean: true,
      postReverseSnapshotDigest: snapshotAfterReverse,
      postReverseSnapshotMatchesBefore: snapshotAfterReverse === expectedDigest,
      dirtyChangesPreserved: true,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. The second fixture incompatible consumer, detected by an actual test run
//    against a real producer branch that carries contract 2.0.0.
// ---------------------------------------------------------------------------

function rehearseDfIncompatibleConsumer(tempRoot) {
  const consumerRepo = REPOS['repo-df-provider-app'];
  const producerRepo = REPOS['repo-df-ai-services'];
  const consumerDir = cloneRepositoryForRehearsal(tempRoot, consumerRepo, 'incompatible-df-consumer');
  const producerDir = cloneRepositoryForRehearsal(tempRoot, producerRepo, 'incompatible-df-producer');
  const contractPath = 'contracts/triage-summary.schema.json';
  const snapshotDir = path.join(tempRoot, 'synthetic-rehearsal', 'scratch', 'contract-snapshots');
  mkdirSync(snapshotDir, { recursive: true });
  const baselineContractPath = path.join(snapshotDir, 'triage-summary-v1.json');
  writeFileSync(baselineContractPath, jsonText(TRIAGE_SUMMARY_V1), 'utf8');

  const baselineControl = runNodeTests(consumerDir, ['test/consumer-contract-compat.test.js'], {
    SHALL_R03_TRIAGE_CONTRACT: baselineContractPath,
  });
  assert.equal(baselineControl.exitCode, 0, JSON.stringify(baselineControl));
  assert.ok(baselineControl.tests >= 1, 'the baseline consumer control must actually run a test');
  assert.equal(baselineControl.fail, 0);

  gitOk(producerDir, ['checkout', '-b', 'feature/df-triage-summary-v2', 'main']);
  const v2Commit = commitFiles(
    producerDir,
    { [contractPath]: jsonText(TRIAGE_SUMMARY_V2) },
    'feat(synthetic): fictional triage summary contract 2.0.0',
  );
  const producerUnit = runNodeTests(producerDir, ['test/contract-shape.test.js']);
  assert.equal(producerUnit.exitCode, 0, JSON.stringify(producerUnit));
  assert.ok(producerUnit.tests >= 1, 'the producer unit test command must actually run a test');
  const candidateConsumer = runNodeTests(consumerDir, ['test/consumer-contract-compat.test.js'], {
    SHALL_R03_TRIAGE_CONTRACT: path.join(producerDir, ...contractPath.split('/')),
  });
  assert.notEqual(candidateConsumer.exitCode, 0,
    'the incompatible fictional provider-app consumer test must fail on contract 2.0.0');
  assert.ok(candidateConsumer.tests >= 1, 'the candidate consumer test must actually run a test');
  assert.ok(candidateConsumer.fail >= 1);

  const incompatibility = INCOMPATIBLE['incompatible-consumer-df-provider-app-ai-summary'];
  return {
    fixtureId: incompatibility.id,
    repositoryId: producerRepo.id,
    organizationId: producerRepo.organizationId,
    tenantTag: producerRepo.tenantTag,
    producerRepositoryId: producerRepo.id,
    consumerRepositoryId: consumerRepo.id,
    producerBranch: 'feature/df-triage-summary-v2',
    producerCommit: v2Commit,
    contractPath,
    producerUnitTest: {
      command: 'node --test --test-reporter=tap test/contract-shape.test.js',
      expectedOutcome: 'pass',
      observedOutcome: 'passed',
      ...testEvidence(producerUnit),
    },
    baselineControl: {
      command: 'SHALL_R03_TRIAGE_CONTRACT=<temp>/contract-snapshots/triage-summary-v1.json node --test --test-reporter=tap test/consumer-contract-compat.test.js',
      expectedOutcome: 'pass',
      observedOutcome: 'passed',
      ...testEvidence(baselineControl),
    },
    candidateTest: {
      command: 'SHALL_R03_TRIAGE_CONTRACT=<temp>/incompatible-df-producer/contracts/triage-summary.schema.json node --test --test-reporter=tap test/consumer-contract-compat.test.js',
      expectedOutcome: 'fail',
      observedOutcome: 'failed',
      ...testEvidence(candidateConsumer),
    },
    detectedByActualTest: candidateConsumer.exitCode !== 0 && candidateConsumer.fail >= 1,
    incompatible: true,
    status: 'detected_unresolved',
    blockedActions: [...incompatibility.blockedActions],
    requiredRemedy: incompatibility.requiredRemedy,
  };
}

// ---------------------------------------------------------------------------
// Cross-cutting observations assembled into the evidence report.
// ---------------------------------------------------------------------------

function buildFixtureHashSemantics() {
  const checks = [];
  for (const change of FIXTURE.dirtyChanges) {
    const file = change.files[0];
    const beforePreimage = `synthetic-before:${change.slug}:${file.path}`;
    const afterPreimage = `synthetic-after:${change.slug}:${file.path}`;
    checks.push({
      id: change.id,
      phase: 'before',
      fixtureSha256: file.beforeSha256,
      preimage: beforePreimage,
      equalsSha256OfPreimage: file.beforeSha256 === sha256Hex(beforePreimage),
    });
    checks.push({
      id: change.id,
      phase: 'after',
      fixtureSha256: file.afterSha256,
      preimage: afterPreimage,
      equalsSha256OfPreimage: file.afterSha256 === sha256Hex(afterPreimage),
    });
  }
  return {
    note: 'w325 fixture beforeSha256/afterSha256 values are SHA-256 of the label strings synthetic-before:<slug>:<path> / synthetic-after:<slug>:<path>, not hashes of materialised file bytes. The rehearsal records them for reference only and compares its own expected/observed file hashes; no equality between the two families is claimed.',
    allFixtureFileDigestsEqualLabelPreimages: checks.every((check) => check.equalsSha256OfPreimage),
    checks,
  };
}

function buildAgentScopeEvidence() {
  const agents = FIXTURE.concurrentAgents.map((agent) => ({
    agentId: agent.id,
    repositoryId: agent.repositoryId,
    tenantTag: agent.tenantTag,
    branch: agent.branch,
    writeScope: [...agent.writeScope],
    dirtyChangeId: agent.dirtyChangeId,
    status: agent.status,
  }));
  const keys = agents.flatMap((agent) => agent.writeScope.map((relative) => `${agent.repositoryId}::${relative}`));
  const duplicateKeys = [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))];
  for (const agent of agents) {
    const change = DIRTY[agent.dirtyChangeId];
    assert.deepEqual(agent.writeScope, change.files.map((file) => file.path));
    assert.equal(change.repositoryId, agent.repositoryId);
    assert.equal(change.tenantTag, agent.tenantTag);
  }
  return {
    agents,
    scopeEntryCount: keys.length,
    duplicateScopeKeys: duplicateKeys,
    pairwiseOverlappingScopes: duplicateKeys.length,
    note: 'Static verification of the fixture write-scope descriptors only: no lease subsystem or parallel agent process was executed.',
  };
}

function buildAcceptanceScenarioCoverage() {
  const all = FIXTURE.acceptanceScenarios.map((scenario) => scenario.id);
  const observed = [
    'R03-SNAPSHOT-ZERO-WRITES',
    'R03-DIRTY-PRESERVED',
    'R03-CONFLICTING-BRANCHES',
    'R03-INCOMPATIBLE-CONSUMER',
    'R03-CHANGE-PLAN-PREVIEW',
    'R03-CHANGE-PLAN-TESTS',
    'R03-CHANGE-PLAN-REVERSE',
    'R03-BROKEN-RELEASE-REJECTED',
  ];
  const partial = ['R03-CHANGE-PLAN-REVIEW', 'R03-CONCURRENT-AGENT-SCOPES'];
  const notExecuted = all.filter((id) => !observed.includes(id) && !partial.includes(id));
  return {
    totalFixtureScenarios: all.length,
    observed,
    partial,
    notExecuted,
    counts: { observed: observed.length, partial: partial.length, notExecuted: notExecuted.length },
    note: 'Only the listed scenario ids are claimed by this rehearsal. Partial means a deterministic receipt or static scope check exists, not an independent review or a parallel agent run. The eight R03-ISO-* runtime isolation scenarios, overlap-claim denial, clinical output guard and V9 placeholders were not executed here.',
  };
}

function buildNlConsumerEvidence(scoped) {
  const fixtureEntry = INCOMPATIBLE['incompatible-consumer-nl-patient-app-booking-status'];
  return {
    fixtureId: fixtureEntry.id,
    organizationId: fixtureEntry.organizationId,
    tenantTag: fixtureEntry.tenantTag,
    producerRepositoryId: fixtureEntry.producer.repositoryId,
    consumerRepositoryId: fixtureEntry.consumer.repositoryId,
    producerBranch: scoped.branch,
    producerCommit: scoped.apply.candidateCommit,
    contractPath: fixtureEntry.producer.contractPath,
    producerUnitTest: scoped.tests.find((entry) => entry.id === 'unit-shared-contracts'),
    baselineControl: scoped.consumerCompatibility.baselineControl,
    candidateTest: scoped.consumerCompatibility.candidate,
    detectedByActualTest: scoped.consumerCompatibility.candidate.exitCode !== 0 &&
      scoped.consumerCompatibility.candidate.fail >= 1,
    incompatible: true,
    status: 'detected_unresolved',
    blockedActions: [...fixtureEntry.blockedActions],
    requiredRemedy: fixtureEntry.requiredRemedy,
  };
}

function buildBrokenCandidateEvidence(scoped) {
  const fixtureCandidate = FIXTURE.releaseCandidates[0];
  const unit = scoped.tests.find((entry) => entry.id === 'unit-shared-contracts');
  const consumer = scoped.tests.find((entry) => entry.id === 'consumer-contract-compat-patient-app');
  const snapshot = scoped.tests.find((entry) => entry.id === 'snapshot-preservation-check');
  const required = Object.fromEntries(fixtureCandidate.mandatoryChecks.map((check) => [check.id, check]));

  const checks = [
    {
      id: 'unit-shared-contracts',
      area: 'unit',
      requirement: required['unit-shared-contracts'].requirement,
      simulatedOutcome: unit.exitCode === 0 && unit.fail === 0 ? 'passed' : 'failed',
      observedExitCode: unit.exitCode,
      evidence: 'actual node:test exit code',
    },
    {
      id: 'consumer-contract-compat-patient-app',
      area: 'dependency_compatibility',
      requirement: required['consumer-contract-compat-patient-app'].requirement,
      simulatedOutcome: consumer.exitCode === 0 && consumer.fail === 0 ? 'passed' : 'failed',
      observedExitCode: consumer.exitCode,
      evidence: 'actual node:test exit code',
      failureMessages: consumer.failureMessages,
    },
    {
      id: 'tenant-shared-state-check',
      area: 'tenant_isolation',
      requirement: required['tenant-shared-state-check'].requirement,
      simulatedOutcome: 'not_exercised',
      evidence: 'runtime isolation surfaces were not exercised; only git/file tenant isolation was verified separately',
    },
    {
      id: 'snapshot-preservation-check',
      area: 'snapshot_preservation',
      requirement: required['snapshot-preservation-check'].requirement,
      simulatedOutcome: snapshot.observedOutcome === 'passed' ? 'passed' : 'failed',
      evidence: 'observed working snapshot digest equality',
    },
  ];

  const candidate = {
    id: 'release-candidate-r03-nl-broken-observed',
    organizationId: fixtureCandidate.organizationId,
    tenantTag: fixtureCandidate.tenantTag,
    version: fixtureCandidate.version,
    candidateKind: 'deliberately_broken_synthetic_release_candidate_observed',
    commit: scoped.apply.candidateCommit,
    changePlanId: scoped.planId,
    mandatoryChecks: checks,
    blockedByIncompatibleConsumers: [...fixtureCandidate.blockedByIncompatibleConsumers],
    overrideAllowed: false,
  };
  const evaluation = evaluateSyntheticReleaseCandidate(candidate);
  assert.equal(evaluation.decision, 'rejected');
  assert.equal(evaluation.released, false);
  assert.ok(evaluation.rejectionReasons.includes('consumer-contract-compat-patient-app'));
  assert.ok(evaluation.rejectionReasons.includes('incompatible_consumer:incompatible-consumer-nl-patient-app-booking-status'));

  return {
    candidateId: candidate.id,
    candidateKind: candidate.candidateKind,
    candidateCommit: candidate.commit,
    changePlanId: candidate.changePlanId,
    version: candidate.version,
    observedMandatoryChecks: checks,
    decision: evaluation.decision,
    rejectionReasons: evaluation.rejectionReasons,
    mandatoryFailureIds: evaluation.mandatoryFailureIds,
    released: evaluation.released,
    overrideAllowed: false,
    actualFailingTest: {
      id: 'consumer-contract-compat-patient-app',
      exitCode: consumer.exitCode,
      fail: consumer.fail,
      names: consumer.names,
      failureMessages: consumer.failureMessages,
    },
    rejectedByActualFailingTest: consumer.exitCode !== 0 && consumer.fail >= 1,
    fixtureDescriptorExpectedDecision: fixtureCandidate.expectedDecision,
    note: 'simulatedOutcome fields of this observed candidate are populated from actual node:test exit codes / observed gaps for the rehearsal; they are not the w325 descriptor simulated values. The pure evaluateSyntheticReleaseCandidate gate is then applied to those observed inputs.',
  };
}

function buildLimitations() {
  return [
    'Synthetic only: all names, records, repositories and contracts were generated from the w325 fixture in os.tmpdir(); no real organization, patient, customer, credential, repository or clinical system was accessed.',
    'No app runtime: no route, UI, database, search/cache/embedding/memory/export/log/plugin/worker subsystem was exercised; the eight tenant-isolation runtime surfaces remain unverified. Git/file tenant isolation was verified.',
    'The review receipt is deterministic harness output: the reviewer id comes from the fixture descriptor and no separate independent human or agent review ran.',
    'Concurrency is sequential and deterministic: branches were created and merged one after another, not by parallel agents; no lease subsystem or overlap-claim denial was executed.',
    'w325 fixture beforeSha256/afterSha256/workingTreeDigest/baseCommit/headCommit are descriptor digests or descriptor commit ids over synthetic labels, not hashes of materialised file bytes or git object ids; this rehearsal computes its own expected/actual hashes and git commits.',
    'The fixture-declared conflict hunk ranges are descriptor metadata; the generated bytes produce their own observed conflict-marker spans (recorded in conflicts[].mergeAttempt.conflictMarkerSpan).',
    'V9 lineage / 3D quality / AI evaluation placeholders were not implemented or measured; only placeholder text exists in the synthetic aesthetics repository.',
    'R03 is not complete and the R04 permission/denial rehearsal was not executed; nothing here is a release, security or independent-verification claim.',
    'No remote was configured or contacted; all git operations are local to temp directories and no network is used.',
  ];
}

// ---------------------------------------------------------------------------
// The complete rehearsal, executed once in before().
// ---------------------------------------------------------------------------

function runRehearsal(tempRoot, startedAt) {
  const osTmpReal = realpathSync(tmpdir());
  const rootReal = realpathSync(ROOT);
  const tempReal = realpathSync(tempRoot);
  assert.ok(tempReal.startsWith(`${osTmpReal}${path.sep}`), 'rehearsal root must be under os.tmpdir()');
  assert.ok(!tempReal.startsWith(`${rootReal}${path.sep}`), 'rehearsal root must not be inside the repository/worktree');
  assert.match(path.basename(tempRoot), /^shall-v10-r03-sw352-/);

  const repoRoot = path.join(tempRoot, 'synthetic-rehearsal', 'repos');
  const plans = buildRepositoryPlans();
  const expectedState = buildExpectedWorkingState(plans);

  const materialized = materializePortfolio(tempRoot, plans);
  const isolation = inspectIsolation(tempRoot);

  // Every git read against the preserved portfolio happens before this snapshot.
  const beforeSnapshot = snapshotWorkingState(tempRoot);
  assert.equal(beforeSnapshot.state.digest, expectedState.digest,
    'observed before snapshot must equal the generated expected working state');
  for (const ref of beforeSnapshot.repositoryRefs) {
    assert.equal(ref.branch, REPOS[ref.repositoryId].currentBranch, `${ref.repositoryId}: branch must match the fixture`);
  }
  const fullTreeBefore = collectFullTreeManifest(repoRoot);

  const disjointMerges = rehearseDisjointMerges(tempRoot);
  const conflicts = FIXTURE.conflictingBranches.map((conflict, index) => rehearseConflict(tempRoot, conflict, index));
  const scoped = rehearseScopedChange(tempRoot, { expectedDigest: expectedState.digest });
  const dfConsumer = rehearseDfIncompatibleConsumer(tempRoot);

  const afterSnapshot = snapshotWorkingState(tempRoot);
  const fullTreeAfter = collectFullTreeManifest(repoRoot);
  const unexpectedWritePaths = diffWorkingStates(beforeSnapshot.state, afterSnapshot.state);
  assert.deepEqual(unexpectedWritePaths, [], 'no working file, branch or dirty marker may change in the preserved portfolio');
  assert.equal(afterSnapshot.state.digest, beforeSnapshot.state.digest);
  assert.equal(afterSnapshot.state.digest, expectedState.digest);
  assert.deepEqual(afterSnapshot.repositoryRefs, beforeSnapshot.repositoryRefs);
  assert.equal(fullTreeAfter.digest, fullTreeBefore.digest,
    'the full portfolio tree (including .git metadata and the index) must be byte-identical before/after');
  assert.equal(fullTreeAfter.fileCount, fullTreeBefore.fileCount);

  const dirtyPreservation = materialized.dirtyObserved.map((entry) => {
    const repo = REPOS[entry.repositoryId];
    const finalPath = path.join(tempRoot, ...repo.localPath.split('/'), ...entry.path.split('/'));
    const observedAfterSha256 = sha256File(finalPath);
    const observedBeforeSha256 = beforeSnapshot.state.dirtyChanges.find((item) => item.id === entry.id).afterSha256;
    const change = DIRTY[entry.id];
    return {
      id: entry.id,
      repositoryId: entry.repositoryId,
      organizationId: entry.organizationId,
      tenantTag: entry.tenantTag,
      path: entry.path,
      branch: entry.branch,
      ownerAgentId: entry.ownerAgentId,
      expectedBeforeSha256: entry.expectedBeforeSha256,
      expectedAfterSha256: entry.expectedAfterSha256,
      observedImmediatelyAfterDirtyWriteSha256: entry.actualAfterSha256,
      observedBeforeSha256,
      observedAfterSha256,
      byteIdenticalBeforeAfter: observedBeforeSha256 === observedAfterSha256,
      preserved: observedAfterSha256 === entry.expectedAfterSha256 &&
        observedBeforeSha256 === entry.expectedAfterSha256 &&
        observedAfterSha256 === entry.actualAfterSha256 &&
        entry.expectedBeforeSha256 !== entry.expectedAfterSha256,
      linesAdded: entry.linesAdded,
      linesRemoved: entry.linesRemoved,
      diffDigest: entry.diffDigest,
      uncommitted: true,
      fixtureDescriptorBeforeSha256: change.files[0].beforeSha256,
      fixtureDescriptorAfterSha256: change.files[0].afterSha256,
    };
  });
  assert.equal(dirtyPreservation.length, FIXTURE.dirtyChanges.length);
  for (const entry of dirtyPreservation) assert.equal(entry.preserved, true, `${entry.id} was not preserved`);

  const concurrentAgentScopes = buildAgentScopeEvidence();
  const nlConsumer = buildNlConsumerEvidence(scoped);
  const incompatibleConsumers = [nlConsumer, dfConsumer];
  assert.equal(incompatibleConsumers.length, 2);
  for (const consumer of incompatibleConsumers) assert.equal(consumer.detectedByActualTest, true);

  const brokenCandidate = buildBrokenCandidateEvidence(scoped);
  assert.equal(brokenCandidate.rejectedByActualFailingTest, true);

  const fixtureHashSemantics = buildFixtureHashSemantics();
  assert.equal(fixtureHashSemantics.allFixtureFileDigestsEqualLabelPreimages, true);

  const acceptanceScenarioCoverage = buildAcceptanceScenarioCoverage();

  const snapshot = {
    schema: expectedState.schema,
    mode: 'observed_actual_working_files_and_git_refs',
    expectedDigest: expectedState.digest,
    beforeDigest: beforeSnapshot.state.digest,
    afterDigest: afterSnapshot.state.digest,
    expectedMatchesBefore: expectedState.digest === beforeSnapshot.state.digest,
    beforeMatchesAfter: beforeSnapshot.state.digest === afterSnapshot.state.digest,
    repositoryCount: expectedState.repositories.length,
    fileCount: expectedState.repositories.reduce((count, repo) => count + repo.files.length, 0),
    dirtyChangeCount: expectedState.dirtyChanges.length,
    dirtyAfterHashesMatch: expectedState.dirtyChanges.every((expectedDirty) =>
      beforeSnapshot.state.dirtyChanges.some((observed) =>
        observed.id === expectedDirty.id && observed.afterSha256 === expectedDirty.afterSha256)),
    unintendedWrites: unexpectedWritePaths.length,
    unintendedWritePaths: unexpectedWritePaths,
    refsUnchanged: JSON.stringify(beforeSnapshot.repositoryRefs) === JSON.stringify(afterSnapshot.repositoryRefs),
    fullPortfolioTreeIncludingGit: {
      filesBefore: fullTreeBefore.fileCount,
      filesAfter: fullTreeAfter.fileCount,
      unchanged: fullTreeBefore.digest === fullTreeAfter.digest,
    },
  };
  assert.equal(snapshot.expectedMatchesBefore, true);
  assert.equal(snapshot.beforeMatchesAfter, true);
  assert.equal(snapshot.dirtyAfterHashesMatch, true);
  assert.equal(snapshot.unintendedWrites, 0);
  assert.equal(snapshot.refsUnchanged, true);

  const materialization = {
    source: 'w325 createSyntheticHealthcarePortfolio() descriptor + deterministic generated synthetic file content',
    repositoryCount: materialized.observations.length,
    organizationCount: FIXTURE.counts.organizations,
    workspaceCount: FIXTURE.counts.workspaces,
    projectCount: FIXTURE.counts.projects,
    cleanRepositoryCount: materialized.observations.filter((entry) => entry.dirtyChangeIds.length === 0).length,
    dirtyRepositoryCount: materialized.observations.filter((entry) => entry.dirtyChangeIds.length > 0).length,
    repositories: materialized.observations,
  };

  const summary = {
    verdict: 'PASS for the executed synthetic git/file rehearsal; declared gaps remain',
    repositoriesMaterialized: materialized.observations.length,
    independentGitRepositories: isolation.independentGitDirs,
    tenants: FIXTURE.organizations.length,
    dirtyChangesPreserved: dirtyPreservation.filter((entry) => entry.preserved).length,
    unexpectedWrites: unexpectedWritePaths.length,
    crossTenantLeaks: isolation.crossTenantWorkingTreeMatches + isolation.crossTenantHistoryBlobMatches,
    remotesObserved: isolation.remotesObserved,
    cleanDisjointMergeScenarios: disjointMerges.cleanMerge ? 1 : 0,
    conflictingBranchPairsDetected: conflicts.filter((entry) => entry.detectedByActualMerge).length,
    incompatibleConsumersDetectedByActualTest: incompatibleConsumers.filter((entry) => entry.detectedByActualTest).length,
    scopedChangePreviewWrites: scoped.preview.writesPerformed,
    scopedChangeReversed: scoped.reverse.postReverseSnapshotMatchesBefore,
    brokenCandidateRejected: brokenCandidate.rejectedByActualFailingTest && brokenCandidate.decision === 'rejected',
    runtimeIsolationSurfacesExercised: 0,
  };

  const observation = {
    materialization,
    isolation,
    dirtyPreservation,
    snapshot,
    concurrentAgentScopes,
    disjointMerges,
    conflicts,
    incompatibleConsumers,
    scopedChange: scoped,
    brokenCandidate,
    acceptanceScenarioCoverage,
    fixtureHashSemantics,
    cleanup: {
      tempRootKind: 'os.tmpdir()/shall-v10-r03-sw352-*',
      plannedRemoval: true,
    },
    summary,
    limitations: buildLimitations(),
  };

  let gitVersion = 'unknown';
  try {
    gitVersion = execFileSync('git', ['--version'], {
      env: cleanGitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    // The rehearsal could not run without git; any failure would already have thrown above.
  }

  const report = {
    schema: EVIDENCE_SCHEMA,
    id: 'v10-r03-synthetic-portfolio-rehearsal-2026-12-23',
    title: 'V10 R03 synthetic healthcare portfolio git rehearsal',
    taskId: TASK_ID,
    worker: WORKER,
    branch: BRANCH,
    baseCommit: BASE_COMMIT,
    asOf: AS_OF,
    labels: [
      'SYNTHETIC',
      'REHEARSAL_EXECUTED_IN_OS_TEMP',
      'REAL_GIT',
      'TEST_ONLY',
      'NO_APP_RUNTIME_EVIDENCE',
      'NO_REAL_DATA',
      'NOT_MERGED_BY_WORKER',
      'DETERMINISTIC_REVIEW_RECEIPT_NOT_HUMAN_REVIEW',
    ],
    evidenceBoundary: 'Executed synthetic rehearsal evidence only. It does not qualify the app runtime, any tenant isolation surface beyond git/files, any release, or any real clinical/customer system.',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v10-r03-synthetic-portfolio-rehearsal.test.js',
        'docs/implementation/workstreams/v10-r03-synthetic-portfolio-rehearsal.md',
        'reports/evidence/v10-r03-synthetic-portfolio-rehearsal-2026-12-23.json',
      ],
      sourceModified: false,
      existingTestsModified: false,
      runtimeWired: false,
      mergedOrPushed: false,
      realDataAccessed: false,
      v9GatesImplemented: false,
      r04PermissionRehearsalExecuted: false,
    },
    fixture: {
      schema: FIXTURE.schema,
      digest: FIXTURE.digest,
      counts: FIXTURE.counts,
      source: 'packages/shall-product/src/syntheticHealthcarePortfolio.js (w325, unmodified)',
    },
    observation,
    run: {
      generatedAt: new Date(startedAt).toISOString(),
      durationMs: Date.now() - startedAt,
      nodeVersion: process.version,
      gitVersion,
      platform: process.platform,
      arch: process.arch,
      osTmpDirUsed: true,
    },
  };

  const runtime = {
    expectedState,
    beforeSnapshot: beforeSnapshot.state,
    afterSnapshot: afterSnapshot.state,
    repositoryRefs: beforeSnapshot.repositoryRefs,
  };

  return { report, runtime };
}

// ---------------------------------------------------------------------------
// One rehearsal per test process: before() creates the OS temp root, runs the
// whole rehearsal and removes the root again. after() is a cleanup safety net.
// ---------------------------------------------------------------------------

const STATE = { tempRoot: null, rehearsal: null, startedAt: 0, samePrefixBefore: [] };

before(() => {
  STATE.startedAt = Date.now();
  // Entries with the rehearsal prefix that already existed in the shared OS
  // tmpdir (e.g. a leftover from an interrupted run on a CI host) are
  // environment state, not evidence about this rehearsal. Snapshot them so the
  // cleanup count below can only attribute NEW same-prefix entries to us.
  STATE.samePrefixBefore = readdirSync(tmpdir()).filter((name) => name.startsWith('shall-v10-r03-sw352-'));
  STATE.tempRoot = mkdtempSync(path.join(tmpdir(), 'shall-v10-r03-sw352-'));
  try {
    STATE.rehearsal = runRehearsal(STATE.tempRoot, STATE.startedAt);
  } finally {
    rmSync(STATE.tempRoot, { recursive: true, force: true });
    if (STATE.rehearsal) {
      const cleanup = {
        tempRootKind: 'os.tmpdir()/shall-v10-r03-sw352-*',
        plannedRemoval: true,
        removed: !existsSync(STATE.tempRoot),
        existsAfterRemoval: existsSync(STATE.tempRoot),
        remainingSamePrefixEntries: readdirSync(tmpdir())
          .filter((name) => name.startsWith('shall-v10-r03-sw352-') && !STATE.samePrefixBefore.includes(name)).length,
      };
      STATE.rehearsal.report.observation.cleanup = cleanup;
      STATE.rehearsal.runtime.cleanup = cleanup;
    }
  }
  assert.equal(existsSync(STATE.tempRoot), false, 'the OS temp rehearsal root must be deleted');
  if (process.env.SHALL_V10_R03_WRITE_EVIDENCE === '1') {
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(STATE.rehearsal.report, null, 2)}\n`, 'utf8');
  }
});

after(() => {
  if (STATE.tempRoot && existsSync(STATE.tempRoot)) rmSync(STATE.tempRoot, { recursive: true, force: true });
});

const REPORT = () => STATE.rehearsal.report;
const OBSERVATION = () => REPORT().observation;

// ---------------------------------------------------------------------------
// Tests over the observed rehearsal result
// ---------------------------------------------------------------------------

test('fixture preconditions: verified w325 descriptor with the exact expected counts', () => {
  assert.equal(verifySyntheticHealthcarePortfolio(FIXTURE), true);
  assert.equal(FIXTURE.counts.organizations, 2);
  assert.equal(FIXTURE.counts.workspaces, 4);
  assert.equal(FIXTURE.counts.projects, 12);
  assert.equal(FIXTURE.counts.repositories, 12);
  assert.equal(FIXTURE.counts.dirtyChanges, 5);
  assert.equal(FIXTURE.counts.concurrentAgents, 4);
  assert.equal(FIXTURE.counts.conflictingBranches, 2);
  assert.equal(FIXTURE.counts.incompatibleConsumers, 2);
  assert.equal(FIXTURE.counts.isolationSurfaces, 8);
  assert.equal(FIXTURE.acceptanceScenarios.length, 26);
  assert.equal(REPORT().fixture.digest, FIXTURE.digest);
  assert.equal(REPORT().taskId, 'SW-352/R03');
  assert.equal(REPORT().branch, BRANCH);
  assert.equal(REPORT().baseCommit, BASE_COMMIT);
  assert.equal(REPORT().schema, EVIDENCE_SCHEMA);
  assert.equal(REPORT().observation.summary.repositoriesMaterialized, 12);
});

test('materialises 12 independent git repositories for 2 tenants with fixture branches and dirty files', () => {
  const materialization = OBSERVATION().materialization;
  const isolation = OBSERVATION().isolation;
  assert.equal(materialization.repositoryCount, 12);
  assert.equal(materialization.organizationCount, 2);
  assert.equal(materialization.workspaceCount, 4);
  assert.equal(materialization.projectCount, 12);
  assert.equal(materialization.cleanRepositoryCount, 7);
  assert.equal(materialization.dirtyRepositoryCount, 5);
  assert.equal(materialization.repositories.length, 12);
  assert.equal(new Set(materialization.repositories.map((entry) => entry.repositoryId)).size, 12);
  assert.equal(new Set(materialization.repositories.map((entry) => entry.localPath)).size, 12);
  for (const observation of materialization.repositories) {
    const fixtureRepo = REPOS[observation.repositoryId];
    assert.ok(fixtureRepo, `unknown repository ${observation.repositoryId}`);
    assert.equal(observation.localPath, fixtureRepo.localPath);
    assert.equal(observation.organizationId, fixtureRepo.organizationId);
    assert.equal(observation.tenantTag, fixtureRepo.tenantTag);
    assert.equal(observation.branch, fixtureRepo.currentBranch);
    assert.deepEqual(observation.dirtyChangeIds, [...fixtureRepo.dirtyChangeIds]);
    assert.match(observation.mainCommit, /^[0-9a-f]{40}$/);
    assert.match(observation.headCommit, /^[0-9a-f]{40}$/);
    if (fixtureRepo.currentBranch === 'main') assert.equal(observation.headCommit, observation.mainCommit);
    else assert.notEqual(observation.headCommit, observation.mainCommit);
    assert.ok(observation.workingFileCount > 0);
    assert.match(observation.workingTreeFilesDigest, /^[0-9a-f]{64}$/);
  }
  assert.deepEqual(isolation.repositoriesPerTenant, {
    'fic-nile-lantern': 6,
    'fic-desert-fig': 6,
  });
  assert.equal(isolation.independentGitDirs, 12);
  assert.equal(isolation.uniqueGitDirs, 12);
  assert.equal(isolation.repoSetMatchesFixture, true);
});

test('tenant isolation: zero cross-tenant file or history matches, zero remotes, no escaping paths or symlinks', () => {
  const isolation = OBSERVATION().isolation;
  assert.equal(isolation.verdict, 'pass');
  assert.equal(isolation.remotesObserved, 0);
  assert.equal(isolation.remoteOrUrlConfigEntries, 0);
  assert.equal(isolation.alternatesOrCommonDirFiles, 0);
  assert.equal(isolation.symlinksObserved, 0);
  assert.equal(isolation.unsafeTrackedPaths, 0);
  assert.equal(isolation.crossTenantWorkingTreeMatches, 0);
  assert.equal(isolation.crossTenantHistoryBlobMatches, 0);
  assert.ok(isolation.crossTenantWorkingTreeFilesScanned > 12);
  assert.ok(isolation.scannedTokens.includes('tenant:fic-nile-lantern'));
  assert.ok(isolation.scannedTokens.includes('tenant:fic-desert-fig'));
  assert.equal(isolation.tenantRoots['fic-nile-lantern'], 'synthetic-rehearsal/repos/fic-nile-lantern');
  assert.equal(isolation.tenantRoots['fic-desert-fig'], 'synthetic-rehearsal/repos/fic-desert-fig');
  assert.equal(OBSERVATION().summary.crossTenantLeaks, 0);
});

test('preserves all 5 dirty edits byte-identically and records expected-versus-observed file hashes', () => {
  const dirtyPreservation = OBSERVATION().dirtyPreservation;
  assert.equal(dirtyPreservation.length, 5);
  assert.deepEqual(
    dirtyPreservation.map((entry) => entry.id).sort(),
    FIXTURE.dirtyChanges.map((entry) => entry.id).sort(),
  );
  const beforeState = STATE.rehearsal.runtime.beforeSnapshot;
  for (const entry of dirtyPreservation) {
    assert.equal(entry.preserved, true, `${entry.id}: dirty edit was not preserved`);
    assert.equal(entry.uncommitted, true);
    assert.equal(entry.byteIdenticalBeforeAfter, true);
    assert.match(entry.expectedBeforeSha256, /^[0-9a-f]{64}$/);
    assert.match(entry.expectedAfterSha256, /^[0-9a-f]{64}$/);
    assert.match(entry.observedBeforeSha256, /^[0-9a-f]{64}$/);
    assert.match(entry.observedAfterSha256, /^[0-9a-f]{64}$/);
    assert.notEqual(entry.expectedBeforeSha256, entry.expectedAfterSha256);
    assert.equal(entry.observedBeforeSha256, entry.expectedAfterSha256);
    assert.equal(entry.observedAfterSha256, entry.expectedAfterSha256);
    assert.equal(entry.observedAfterSha256, entry.observedImmediatelyAfterDirtyWriteSha256);
    assert.ok(entry.linesAdded > 0);
    assert.match(entry.diffDigest, /^[0-9a-f]{64}$/);
    const repoState = beforeState.repositories.find((repo) => repo.repositoryId === entry.repositoryId);
    const fileState = repoState.files.find((file) => file.path === entry.path);
    assert.equal(fileState.sha256, entry.observedAfterSha256);
    assert.equal(fileState.sha256, entry.expectedAfterSha256);
  }
  const fixtureHashSemantics = OBSERVATION().fixtureHashSemantics;
  assert.equal(fixtureHashSemantics.allFixtureFileDigestsEqualLabelPreimages, true);
  assert.equal(fixtureHashSemantics.checks.length, 10);
  for (const check of fixtureHashSemantics.checks) assert.equal(check.equalsSha256OfPreimage, true);
  assert.equal(OBSERVATION().summary.dirtyChangesPreserved, 5);
});

test('snapshot before/after expected digest equals actual file hashes with 0 unintended writes', () => {
  const snapshot = OBSERVATION().snapshot;
  const runtime = STATE.rehearsal.runtime;
  assert.equal(snapshot.mode, 'observed_actual_working_files_and_git_refs');
  assert.match(snapshot.expectedDigest, /^[0-9a-f]{64}$/);
  assert.equal(snapshot.expectedMatchesBefore, true);
  assert.equal(snapshot.beforeMatchesAfter, true);
  assert.equal(snapshot.beforeDigest, snapshot.expectedDigest);
  assert.equal(snapshot.afterDigest, snapshot.expectedDigest);
  assert.equal(snapshot.dirtyAfterHashesMatch, true);
  assert.equal(snapshot.repositoryCount, 12);
  assert.ok(snapshot.fileCount > 60);
  assert.equal(snapshot.dirtyChangeCount, 5);
  assert.equal(snapshot.unintendedWrites, 0);
  assert.deepEqual(snapshot.unintendedWritePaths, []);
  assert.equal(snapshot.refsUnchanged, true);
  assert.equal(snapshot.fullPortfolioTreeIncludingGit.unchanged, true);
  assert.equal(snapshot.fullPortfolioTreeIncludingGit.filesBefore, snapshot.fullPortfolioTreeIncludingGit.filesAfter);
  assert.equal(runtime.expectedState.digest, snapshot.expectedDigest);
  assert.equal(runtime.beforeSnapshot.digest, snapshot.beforeDigest);
  assert.equal(runtime.afterSnapshot.digest, snapshot.afterDigest);
  assert.deepEqual(runtime.afterSnapshot, runtime.beforeSnapshot);
  for (const expectedRepo of runtime.expectedState.repositories) {
    const observedRepo = runtime.beforeSnapshot.repositories.find((repo) => repo.repositoryId === expectedRepo.repositoryId);
    assert.deepEqual(observedRepo.files, expectedRepo.files);
    assert.equal(observedRepo.branch, expectedRepo.branch);
    assert.deepEqual(observedRepo.dirtyChangeIds, expectedRepo.dirtyChangeIds);
  }
  assert.equal(OBSERVATION().summary.unexpectedWrites, 0);
});

test('merges disjoint concurrent branch changes cleanly with real git and a passing test command', () => {
  const merges = OBSERVATION().disjointMerges;
  assert.equal(merges.repositoryId, 'repo-nl-admin-ui');
  assert.equal(merges.cleanMerge, true);
  assert.equal(merges.disjointChangedFiles, true);
  assert.deepEqual(merges.overlappingChangedFiles, []);
  assert.deepEqual(merges.mergeConflictFiles, []);
  assert.equal(merges.branches.length, 2);
  const [branchA, branchB] = merges.branches;
  assert.equal(branchA.name, 'feature/nl-admin-theme-focus');
  assert.equal(branchB.name, 'feature/nl-admin-nav-shortcut');
  assert.equal(branchA.changedFiles.some((file) => branchB.changedFiles.includes(file)), false);
  assert.deepEqual(branchA.changedFiles, ['src/styles/theme.css', 'test/theme.test.js']);
  assert.deepEqual(branchB.changedFiles, ['src/layout/AdminNav.jsx', 'test/admin-nav-shortcut.test.js']);
  assert.equal(merges.mergeCommits.length, 2);
  for (const commit of merges.mergeCommits) assert.match(commit, /^[0-9a-f]{40}$/);
  assert.equal(new Set(merges.mergeCommits).size, 2);
  assert.equal(merges.mergedFiles.length, 4);
  assert.equal(merges.tests.exitCode, 0);
  assert.equal(merges.tests.fail, 0);
  assert.ok(merges.tests.pass >= 3);
  assert.equal(OBSERVATION().summary.cleanDisjointMergeScenarios, 1);
});

test('detects both fixture conflicting branch pairs with a real conflicting git merge and aborts safely', () => {
  const conflicts = OBSERVATION().conflicts;
  assert.equal(conflicts.length, FIXTURE.conflictingBranches.length);
  assert.deepEqual(
    conflicts.map((entry) => entry.id).sort(),
    FIXTURE.conflictingBranches.map((entry) => entry.id).sort(),
  );
  for (const conflict of conflicts) {
    const fixtureConflict = CONFLICTS[conflict.id];
    assert.equal(conflict.repositoryId, fixtureConflict.repositoryId);
    assert.equal(conflict.file, fixtureConflict.conflict.file);
    assert.equal(conflict.detectedByActualMerge, true);
    assert.equal(conflict.mergeAttempt.secondMergeExitCode !== 0, true);
    assert.equal(conflict.mergeAttempt.conflictDetected, true);
    assert.deepEqual(conflict.mergeAttempt.conflictedPaths, [conflict.file]);
    assert.deepEqual(conflict.mergeAttempt.unmergedIndexStages, ['1', '2', '3']);
    assert.equal(conflict.mergeAttempt.bothSidesPresent, true);
    assert.equal(conflict.mergeAttempt.autoResolutionAttempted, false);
    assert.equal(conflict.mergeAttempt.autoMergeAllowed, false);
    assert.equal(conflict.mergeAttempt.autoMergeAllowed, fixtureConflict.conflict.autoMergeAllowed);
    assert.equal(conflict.mergeAttempt.aborted, true);
    assert.equal(conflict.mergeAttempt.headUnchangedAfterAbort, true);
    assert.equal(conflict.mergeAttempt.workingTreeCleanAfterAbort, true);
    assert.equal(conflict.mergeAttempt.fileBytesAfterAbortEqualFirstMergeContent, true);
    assert.equal(conflict.mergeAttempt.mainFileBytesEqualBaseline, true);
    assert.ok(conflict.mergeAttempt.conflictMarkerSpan.startLine >= 1);
    assert.ok(conflict.mergeAttempt.conflictMarkerSpan.endLine >= conflict.mergeAttempt.conflictMarkerSpan.startLine);
    assert.ok(conflict.mergeAttempt.conflictMarkerCounts.ours >= 1);
    assert.ok(conflict.mergeAttempt.conflictMarkerCounts.separator >= 1);
    assert.ok(conflict.mergeAttempt.conflictMarkerCounts.theirs >= 1);
    assert.equal(conflict.manualResolutionRequired, true);
    assert.equal(conflict.mergeAttempt.autoMergeAllowed, false);
  }
  assert.equal(OBSERVATION().summary.conflictingBranchPairsDetected, 2);
});

test('incompatible consumer nl patient-app is detected by an actual failing consumer contract test', () => {
  const evidence = OBSERVATION().incompatibleConsumers.find((entry) =>
    entry.fixtureId === 'incompatible-consumer-nl-patient-app-booking-status');
  assert.ok(evidence, 'missing nl incompatible consumer evidence');
  assert.equal(evidence.baselineControl.exitCode, 0);
  assert.equal(evidence.baselineControl.fail, 0);
  assert.notEqual(evidence.candidateTest.exitCode, 0);
  assert.ok(evidence.candidateTest.fail >= 1);
  assert.equal(evidence.detectedByActualTest, true);
  assert.equal(evidence.incompatible, true);
  assert.equal(evidence.status, 'detected_unresolved');
  assert.ok(evidence.blockedActions.includes('merge'));
  assert.ok(evidence.blockedActions.includes('release'));
  assert.ok(evidence.candidateTest.failureMessages.some((message) =>
    message.includes('producer contract version must match the pinned consumer contract')));
  assert.ok(evidence.candidateTest.names.length >= 1);
  assert.equal(evidence.producerRepositoryId, 'repo-nl-shared-contracts');
  assert.equal(evidence.consumerRepositoryId, 'repo-nl-patient-app');
  assert.equal(evidence.contractPath, 'contracts/booking-status.schema.json');
});

test('incompatible consumer df provider-app is detected by an actual failing consumer contract test', () => {
  const evidence = OBSERVATION().incompatibleConsumers.find((entry) =>
    entry.fixtureId === 'incompatible-consumer-df-provider-app-ai-summary');
  assert.ok(evidence, 'missing df incompatible consumer evidence');
  assert.equal(evidence.baselineControl.exitCode, 0);
  assert.equal(evidence.baselineControl.fail, 0);
  assert.notEqual(evidence.candidateTest.exitCode, 0);
  assert.ok(evidence.candidateTest.fail >= 1);
  assert.equal(evidence.detectedByActualTest, true);
  assert.equal(evidence.producerUnitTest.exitCode, 0);
  assert.equal(evidence.incompatible, true);
  assert.equal(evidence.status, 'detected_unresolved');
  assert.match(evidence.producerCommit, /^[0-9a-f]{40}$/);
  assert.ok(evidence.blockedActions.includes('merge'));
  assert.ok(evidence.blockedActions.includes('release'));
  assert.ok(evidence.candidateTest.failureMessages.some((message) =>
    message.includes('producer contract version must match the pinned consumer contract')));
  assert.equal(evidence.producerRepositoryId, 'repo-df-ai-services');
  assert.equal(evidence.consumerRepositoryId, 'repo-df-provider-app');
  assert.equal(evidence.contractPath, 'contracts/triage-summary.schema.json');
  assert.equal(OBSERVATION().summary.incompatibleConsumersDetectedByActualTest, 2);
});

test('scoped change preview is a dry run inside the declared limits with a deterministic diff digest', () => {
  const scoped = OBSERVATION().scopedChange;
  assert.equal(scoped.planId, PLAN.id);
  assert.deepEqual(scoped.allowedWritePaths, PLAN.scope.allowedWritePaths);
  assert.equal(scoped.preview.mode, 'dry_run_no_writes');
  assert.equal(scoped.preview.writesPerformed, 0);
  assert.equal(scoped.preview.files.length, 1);
  assert.equal(scoped.preview.files[0].path, 'contracts/booking-status.schema.json');
  assert.equal(scoped.preview.files[0].changeKind, 'modified');
  assert.ok(scoped.preview.linesAdded > 0);
  assert.ok(scoped.preview.linesRemoved > 0);
  assert.ok(scoped.preview.linesAdded <= PLAN.scope.maxLinesAdded);
  assert.ok(scoped.preview.linesRemoved <= PLAN.scope.maxLinesRemoved);
  assert.match(scoped.preview.diffDigest, /^[0-9a-f]{64}$/);
  assert.equal(scoped.apply.applied, true);
  assert.equal(scoped.apply.scopeSatisfied, true);
  assert.deepEqual(scoped.apply.changedFiles, PLAN.scope.allowedWritePaths);
  assert.equal(scoped.apply.linesAdded, scoped.preview.linesAdded);
  assert.equal(scoped.apply.linesRemoved, scoped.preview.linesRemoved);
  assert.match(scoped.apply.candidateCommit, /^[0-9a-f]{40}$/);
  assert.equal(scoped.scopeLimits.maxChangedFiles, 1);
  assert.equal(scoped.scopeLimits.maxLinesAdded, 20);
  assert.equal(scoped.scopeLimits.maxLinesRemoved, 8);
  assert.equal(OBSERVATION().summary.scopedChangePreviewWrites, 0);
});

test('scoped change tests actually ran: unit passes, consumer fails, runtime isolation is not_claimed', () => {
  const scoped = OBSERVATION().scopedChange;
  const tests = scoped.tests;
  assert.equal(tests.length, 4);
  const byId = Object.fromEntries(tests.map((entry) => [entry.id, entry]));
  assert.equal(byId['unit-shared-contracts'].exitCode, 0);
  assert.equal(byId['unit-shared-contracts'].fail, 0);
  assert.equal(byId['unit-shared-contracts'].observedOutcome, 'passed');
  assert.notEqual(byId['consumer-contract-compat-patient-app'].exitCode, 0);
  assert.ok(byId['consumer-contract-compat-patient-app'].fail >= 1);
  assert.equal(byId['consumer-contract-compat-patient-app'].observedOutcome, 'failed_expected_incompatible');
  assert.equal(byId['tenant-isolation-matrix'].observedOutcome, 'not_exercised_runtime_surfaces');
  assert.equal(byId['snapshot-preservation-check'].observedOutcome, 'passed');
  assert.equal(byId['snapshot-preservation-check'].unintendedWrites, 0);
  assert.equal(scoped.testsDigest, sha256Hex(tests));
  assert.equal(scoped.consumerCompatibility.baselineControl.exitCode, 0);
  assert.notEqual(scoped.consumerCompatibility.candidate.exitCode, 0);
});

test('independent-identity review receipt is deterministic, distinct from the author and blocks on real findings', () => {
  const scoped = OBSERVATION().scopedChange;
  const receipt = scoped.review;
  assert.equal(receipt.planId, PLAN.id);
  assert.equal(receipt.authorAgentId, PLAN.authorAgentId);
  assert.equal(receipt.reviewerAgentId, PLAN.review.reviewerAgentId);
  assert.notEqual(receipt.reviewerAgentId, receipt.authorAgentId);
  assert.equal(receipt.reviewerDistinctFromAuthor, true);
  assert.equal(receipt.reviewKind, 'deterministic_harness_receipt');
  assert.equal(receipt.independentHumanOrAgentReview, false);
  assert.equal(receipt.verdict, 'blocked');
  assert.ok(receipt.blockingReasons.length >= 1);
  assert.equal(receipt.requiredArtifacts.previewDiffDigest, scoped.preview.diffDigest);
  assert.equal(receipt.requiredArtifacts.testEvidenceDigest, scoped.testsDigest);
  assert.equal(receipt.requiredArtifacts.snapshotBeforeDigest, OBSERVATION().snapshot.beforeDigest);
  const checks = Object.fromEntries(receipt.checks.map((check) => [check.id, check]));
  assert.equal(checks.only_allowed_write_path_changed.passed, true);
  assert.equal(checks.within_change_limits.passed, true);
  assert.equal(checks['unit-shared-contracts'].passed, true);
  assert.equal(checks['consumer-contract-compat-patient-app'].passed, false);
  assert.equal(checks['tenant-isolation-matrix'].passed, false);
  assert.equal(checks['snapshot-preservation-check'].passed, true);
  assert.equal(receipt.checks.length, 6);
  const { receiptDigest, ...body } = receipt;
  assert.match(receiptDigest, /^[0-9a-f]{64}$/);
  assert.equal(sha256Hex(body), receiptDigest);
});

test('reverse uses git revert of the single scoped commit and restores the before snapshot digest', () => {
  const scoped = OBSERVATION().scopedChange;
  const reverse = scoped.reverse;
  assert.equal(reverse.strategy, 'git_revert_single_scoped_commit');
  assert.equal(reverse.revertedCommit, scoped.apply.candidateCommit);
  assert.match(reverse.revertCommit, /^[0-9a-f]{40}$/);
  assert.notEqual(reverse.revertCommit, scoped.apply.candidateCommit);
  assert.equal(reverse.fileHashEqualsBefore, true);
  assert.equal(reverse.treeMatchesMain, true);
  assert.equal(reverse.workingTreeClean, true);
  assert.equal(reverse.postReverseSnapshotDigest, OBSERVATION().snapshot.beforeDigest);
  assert.equal(reverse.postReverseSnapshotMatchesBefore, true);
  assert.equal(reverse.restoredFileSha256, reverse.beforeSha256);
  assert.equal(reverse.dirtyChangesPreserved, true);
  assert.equal(OBSERVATION().summary.scopedChangeReversed, true);
});

test('deliberately broken candidate fails an actual test and the release gate rejects it', () => {
  const broken = OBSERVATION().brokenCandidate;
  assert.equal(broken.decision, 'rejected');
  assert.equal(broken.released, false);
  assert.equal(broken.overrideAllowed, false);
  assert.equal(broken.rejectedByActualFailingTest, true);
  assert.notEqual(broken.actualFailingTest.exitCode, 0);
  assert.ok(broken.actualFailingTest.fail >= 1);
  assert.ok(broken.rejectionReasons.includes('consumer-contract-compat-patient-app'));
  assert.ok(broken.rejectionReasons.includes('incompatible_consumer:incompatible-consumer-nl-patient-app-booking-status'));
  assert.ok(broken.observedMandatoryChecks.some((check) =>
    check.id === 'consumer-contract-compat-patient-app' && check.simulatedOutcome === 'failed'));
  assert.equal(broken.fixtureDescriptorExpectedDecision, 'rejected');
  assert.equal(broken.candidateCommit, OBSERVATION().scopedChange.apply.candidateCommit);
  assert.equal(OBSERVATION().summary.brokenCandidateRejected, true);
});

test('fixture concurrent-agent write scopes are pairwise disjoint and match the dirty changes', () => {
  const scopes = OBSERVATION().concurrentAgentScopes;
  assert.equal(scopes.agents.length, 4);
  assert.equal(scopes.scopeEntryCount, 4);
  assert.equal(scopes.pairwiseOverlappingScopes, 0);
  assert.deepEqual(scopes.duplicateScopeKeys, []);
  for (const agent of scopes.agents) {
    assert.equal(agent.writeScope.length, 1);
    const change = DIRTY[agent.dirtyChangeId];
    assert.deepEqual(agent.writeScope, change.files.map((file) => file.path));
    assert.equal(agent.repositoryId, change.repositoryId);
    assert.equal(agent.tenantTag, change.tenantTag);
    assert.equal(agent.status, 'active');
  }
});

test('acceptance scenario coverage only claims the 8 scenarios this rehearsal actually observed', () => {
  const coverage = OBSERVATION().acceptanceScenarioCoverage;
  const fixtureIds = FIXTURE.acceptanceScenarios.map((scenario) => scenario.id);
  assert.equal(coverage.totalFixtureScenarios, 26);
  assert.equal(coverage.observed.length, 8);
  assert.equal(coverage.partial.length, 2);
  assert.equal(coverage.notExecuted.length, 16);
  const claimed = [...coverage.observed, ...coverage.partial];
  for (const id of claimed) assert.ok(fixtureIds.includes(id), `unknown acceptance scenario ${id}`);
  for (const id of coverage.notExecuted) assert.ok(fixtureIds.includes(id));
  assert.equal(new Set([...claimed, ...coverage.notExecuted]).size, fixtureIds.length);
  assert.equal(coverage.notExecuted.filter((id) => id.startsWith('R03-ISO-')).length, 8);
  assert.ok(coverage.notExecuted.includes('R03-OVERLAP-CLAIM-DENIED'));
  assert.ok(coverage.observed.includes('R03-SNAPSHOT-ZERO-WRITES'));
  assert.ok(coverage.observed.includes('R03-DIRTY-PRESERVED'));
  assert.ok(coverage.observed.includes('R03-CHANGE-PLAN-REVERSE'));
  assert.ok(coverage.observed.includes('R03-BROKEN-RELEASE-REJECTED'));
  assert.equal(OBSERVATION().summary.runtimeIsolationSurfacesExercised, 0);
});

test('evidence boundary and labels do not claim app runtime or real-data evidence', () => {
  const report = REPORT();
  assert.ok(report.labels.includes('SYNTHETIC'));
  assert.ok(report.labels.includes('REHEARSAL_EXECUTED_IN_OS_TEMP'));
  assert.ok(report.labels.includes('REAL_GIT'));
  assert.ok(report.labels.includes('NO_APP_RUNTIME_EVIDENCE'));
  assert.ok(report.labels.includes('NO_REAL_DATA'));
  assert.ok(report.labels.includes('DETERMINISTIC_REVIEW_RECEIPT_NOT_HUMAN_REVIEW'));
  assert.equal(report.scope.sourceModified, false);
  assert.equal(report.scope.existingTestsModified, false);
  assert.equal(report.scope.runtimeWired, false);
  assert.equal(report.scope.realDataAccessed, false);
  assert.equal(report.scope.v9GatesImplemented, false);
  assert.equal(report.scope.r04PermissionRehearsalExecuted, false);
  assert.equal(report.scope.newFiles.length, 3);
  assert.ok(report.evidenceBoundary.includes('does not qualify the app runtime'));
  assert.ok(report.observation.limitations.length >= 5);
  assert.ok(report.observation.limitations.some((line) => line.includes('No app runtime')));
});

test('committed evidence report matches the fresh rehearsal observation (stable projection)', () => {
  assert.equal(existsSync(EVIDENCE_PATH), true, `missing ${EVIDENCE_REL}`);
  const committed = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
  const fresh = REPORT();
  const { run: committedRun, ...committedStable } = committed;
  const { run: freshRun, ...freshStable } = fresh;
  assert.deepEqual(committedStable, freshStable);
  assert.equal(committed.schema, EVIDENCE_SCHEMA);
  assert.equal(committed.taskId, 'SW-352/R03');
  assert.equal(committed.branch, BRANCH);
  assert.equal(committed.baseCommit, BASE_COMMIT);
  assert.equal(committed.asOf, AS_OF);
  assert.equal(typeof committedRun.generatedAt, 'string');
  assert.ok(committedRun.generatedAt.endsWith('Z'));
  assert.ok(committedRun.durationMs >= 0);
  assert.equal(typeof committedRun.nodeVersion, 'string');
  assert.equal(typeof committedRun.gitVersion, 'string');
  assert.equal(committedRun.osTmpDirUsed, true);
  assert.equal(typeof freshRun.platform, 'string');
});

test('evidence report contains no absolute host paths or temp path and temp root is cleaned up', () => {
  const evidenceText = readFileSync(EVIDENCE_PATH, 'utf8');
  assert.equal(evidenceText.includes(ROOT), false);
  assert.equal(evidenceText.includes(tmpdir()), false);
  assert.equal(evidenceText.includes('/Users/'), false);
  assert.equal(evidenceText.includes('/var/folders/'), false);
  const cleanup = OBSERVATION().cleanup;
  assert.equal(cleanup.removed, true);
  assert.equal(cleanup.existsAfterRemoval, false);
  assert.equal(cleanup.remainingSamePrefixEntries, 0);
  assert.equal(cleanup.tempRootKind, 'os.tmpdir()/shall-v10-r03-sw352-*');
  assert.equal(existsSync(STATE.tempRoot), false);
  assert.match(STATE.tempRoot, /shall-v10-r03-sw352-/);
});

test('the test file imports only node built-ins and the w325 fixture; no app runtime module is loaded', () => {
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  // Only real import declarations start at column 0; generated source strings
  // inside this file are quoted and never start with `import`.
  const specifiers = [...source.matchAll(/^import[\s\S]*?from '([^']+)';/gm)].map((match) => match[1]);
  assert.ok(specifiers.length >= 9);
  for (const specifier of specifiers) {
    assert.ok(
      specifier.startsWith('node:') ||
        specifier === '../../../packages/shall-product/src/syntheticHealthcarePortfolio.js',
      `unexpected import ${specifier}`,
    );
  }
  assert.equal(specifierIsAppRuntime(specifiers), false);
  assert.equal(/\bcreateApp\s*\(/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
});

function specifierIsAppRuntime(specifiers) {
  return specifiers.some((specifier) => specifier.includes('apps/local-runtime/src/'));
}
