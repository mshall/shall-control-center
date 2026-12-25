#!/usr/bin/env node
// w811 — independent arm64 capture for the fourth real Device B commit
// 81035bf0 (DEVICE-B-CHANGE-IMPACT-PLANNER). LOCAL ONLY: runs in the
// throwaway candidate worktree under /tmp, no network, no install, no
// product edits.
//
// Usage:
//   node scripts/local/w811-device-b-change-gate-capture-arm64.mjs \
//     --worktree=/tmp/w811-candidate-arm64
//
// The candidate worktree must be a detached worktree at the exact candidate
// commit with a lead-provided ignored node_modules symlink (offline). Results
// and exact timestamps are written under
// reports/evidence/device-b-git-gate-2026-12-25-r233/arm64/.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r233');
const ARM = join(EV, 'arm64');
const RAW = join(ARM, 'raw');
const CANDIDATE = '81035bf0c7baee3bab464322489255ac1abb0bcc';
const CANDIDATE_TREE = 'd15cfe923c977c11f5cc7ccb39c422c2aad87b86';
const BASE = '3b1a9711345012051f69f26cd3ddb6799babdef3';
const BASE_TREE = '2f204a56b81b3ce30f0141116a54c964bf275438';
const DEVICE_ID = 'm5-controller';
const EXPECTED_OS = 'macOS 27.0.1';
const EXPECTED_BUILD = '26A434';
const SOURCE_REL = 'packages/shall-product/src/changeImpactPlanner.js';
const TEST_REL = 'packages/shall-product/test/changeImpactPlanner.test.js';
const EXPECTED_TESTS = 50;
const EXPECTED_SCAN_FILES = 3018;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const worktreeArg = process.argv.find((arg) => arg.startsWith('--worktree='))?.slice('--worktree='.length);
const WT = resolve(worktreeArg ?? '/tmp/w811-candidate-arm64');
assert(WT.startsWith('/tmp/w811-'), `refusing candidate worktree outside /tmp/w811-*: ${WT}`);

function git(args) {
  return execFileSync('git', ['-C', WT, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();
}
function capture(argv) {
  const res = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (res.error) throw res.error;
  return res.stdout.trim();
}

// ---------------------------------------------------------------------------
// 0. Candidate worktree identity and host facts.
// ---------------------------------------------------------------------------
mkdirSync(RAW, { recursive: true });
assert(git(['rev-parse', 'HEAD']) === CANDIDATE, 'worktree HEAD is the candidate');
assert(git(['rev-parse', 'HEAD^{tree}']) === CANDIDATE_TREE, 'candidate tree');
assert(git(['rev-parse', 'HEAD^']) === BASE, 'candidate parent is base');
assert(git(['rev-parse', `${BASE}^{tree}`]) === BASE_TREE, 'base tree');
assert(git(['status', '--porcelain=v1', '--untracked-files=no']) === '', 'candidate tracked worktree clean');
const statusUntracked = git(['status', '--porcelain=v1']).split('\n').filter(Boolean);
assert(statusUntracked.every((line) => line === '?? node_modules'), `unexpected untracked entries: ${statusUntracked.join(', ')}`);

const nodeModules = join(WT, 'node_modules');
assert(existsSync(nodeModules), 'lead node_modules symlink/copy is present (offline)');
const nodeModulesReal = realpathSync(nodeModules);
const nodeModulesSymlink = lstatSync(nodeModules).isSymbolicLink();
assert(nodeModulesReal.includes('/.worktrees/lead-local-first/node_modules'), `node_modules source is lead-local-first: ${nodeModulesReal}`);

const osProductVersion = capture(['sw_vers', '-productVersion']);
const osBuildVersion = capture(['sw_vers', '-buildVersion']);
const uname = capture(['uname', '-a']);
const unameMachine = capture(['uname', '-m']);
const gitVersion = capture(['git', '--version']);
assert(process.arch === 'arm64' && unameMachine === 'arm64', 'running on arm64');
assert(process.version === 'v24.15.0', `node version ${process.version}`);
assert(`macOS ${osProductVersion}` === EXPECTED_OS, `unexpected OS ${osProductVersion}`);
assert(osBuildVersion === EXPECTED_BUILD, `unexpected build ${osBuildVersion}`);

const hostFacts = {
  schema: 'w811.device-b-change-impact-gate.host-facts.v1',
  collectedAt: new Date().toISOString(),
  deviceId: DEVICE_ID,
  hostname: hostname(),
  uname,
  unameMachine,
  osProductVersion,
  osBuildVersion,
  node: process.version,
  nodeProcessArch: process.arch,
  nodePlatform: process.platform,
  git: gitVersion,
  candidate: { sha: CANDIDATE, tree: CANDIDATE_TREE, parent: BASE, baseTree: BASE_TREE },
  candidateWorktree: WT,
  nodeModules: { path: nodeModulesReal, symlink: nodeModulesSymlink, source: 'lead-local-first (ignored, no install)' },
  statusUntracked,
};
writeFileSync(join(ARM, 'host-facts.json'), JSON.stringify(hostFacts, null, 2) + '\n');

// ---------------------------------------------------------------------------
// 1. Capture commands with exact UTC start/end timestamps and raw stdout/stderr.
// ---------------------------------------------------------------------------
function run(id, argv) {
  const startedAt = new Date().toISOString();
  const t0 = process.hrtime.bigint();
  const res = spawnSync(argv[0], argv.slice(1), {
    cwd: WT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const endedAt = new Date().toISOString();
  if (res.error) throw res.error;
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  writeFileSync(join(RAW, `${id}.stdout.txt`), stdout);
  writeFileSync(join(RAW, `${id}.stderr.txt`), stderr);
  return {
    id,
    command: argv.join(' '),
    startedAt,
    endedAt,
    elapsedMs: Math.round(elapsedMs * 1000) / 1000,
    exitCode: res.status,
    signal: res.signal ?? null,
    stdout: `raw/${id}.stdout.txt`,
    stderr: `raw/${id}.stderr.txt`,
    stdoutBytes: Buffer.byteLength(stdout),
    stderrBytes: Buffer.byteLength(stderr),
    stdoutSha256: sha256(Buffer.from(stdout)),
    stderrSha256: sha256(Buffer.from(stderr)),
  };
}
function parseNodeTest(text) {
  const out = {};
  for (const key of ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const m = text.match(new RegExp(`^\\u2139 ${key} (\\d+)\\s*$`, 'm'));
    if (m) out[key] = Number(m[1]);
  }
  const d = text.match(/^\u2139 duration_ms ([0-9.]+)\s*$/m);
  if (d) out.durationMs = Number(d[1]);
  return out;
}

const runs = [];
const unit = run('change-impact-planner-unit', ['node', '--test', TEST_REL]);
Object.assign(unit, parseNodeTest(readFileSync(join(RAW, 'change-impact-planner-unit.stdout.txt'), 'utf8')));
assert(unit.exitCode === 0, `unit exit ${unit.exitCode}`);
assert(unit.tests === EXPECTED_TESTS && unit.pass === EXPECTED_TESTS && unit.fail === 0 && unit.cancelled === 0 && unit.skipped === 0 && unit.todo === 0,
  `unexpected unit counts: ${JSON.stringify({ tests: unit.tests, pass: unit.pass, fail: unit.fail, skipped: unit.skipped })}`);
assert(Number.isFinite(unit.durationMs), 'unit duration parsed');
runs.push(unit);

for (const [id, rel] of [['syntax-check-src', SOURCE_REL], ['syntax-check-test', TEST_REL]]) {
  const rec = run(id, ['node', '--check', rel]);
  rec.partOf = 'syntax-check';
  rec.file = rel;
  assert(rec.exitCode === 0, `${id} exit ${rec.exitCode}`);
  assert(rec.stdoutBytes === 0 && rec.stderrBytes === 0, `${id} produced no output`);
  runs.push(rec);
}

const secret = run('secret-scan', ['node', 'scripts/secret-scan.mjs']);
const secretMatch = readFileSync(join(RAW, 'secret-scan.stdout.txt'), 'utf8').match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(secret.exitCode === 0 && secretMatch, 'secret-scan exit 0 and parseable stdout');
secret.scannedFiles = Number(secretMatch[1]);
secret.findings = Number(secretMatch[2]);
assert(secret.findings === 0, `secret-scan findings ${secret.findings}`);
assert(secret.scannedFiles === EXPECTED_SCAN_FILES, `secret-scan files ${secret.scannedFiles} != ${EXPECTED_SCAN_FILES}`);
runs.push(secret);

// ---------------------------------------------------------------------------
// 2. Purity static check on the candidate module (comments stripped).
// ---------------------------------------------------------------------------
function stripComments(src) {
  let out = '';
  let i = 0;
  let mode = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += '\n'; }
      i += 1;
      continue;
    }
    if (mode === 'block') {
      if (c === '*' && n === '/') { mode = 'code'; i += 2; continue; }
      if (c === '\n') out += '\n';
      i += 1;
      continue;
    }
    if (mode === 'single' || mode === 'double' || mode === 'template') {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if ((mode === 'single' && c === "'") || (mode === 'double' && c === '"') || (mode === 'template' && c === '`')) mode = 'code';
      i += 1;
      continue;
    }
    if (c === '/' && n === '/') { mode = 'line'; i += 2; continue; }
    if (c === '/' && n === '*') { mode = 'block'; i += 2; continue; }
    out += c;
    if (c === "'") mode = 'single';
    else if (c === '"') mode = 'double';
    else if (c === '`') mode = 'template';
    i += 1;
  }
  return out;
}
const PURITY_PATTERNS = [
  // The graph edge-type table in this module legitimately has an object
  // property named `import` (`  import: 'dependsOn',`), which is data, not
  // module syntax. Exclude property keys via the negative lookahead; a real
  // ESM import statement never has a colon directly after the keyword.
  ['import declaration', /^\s*import(?!\s*:)\b/m],
  ['dynamic import', /\bimport\s*\(/],
  ['require()', /\brequire\s*\(/],
  ['Date.now', /\bDate\s*\.\s*now\b/],
  ['no-arg new Date()', /\bnew\s+Date\s*\(\s*\)/],
  ['Math.random', /\bMath\s*\.\s*random\b/],
  ['timer API', /\b(?:setTimeout|setInterval|setImmediate)\s*\(/],
  ['fetch()', /\bfetch\s*\(/],
  ['process', /\bprocess\b/],
  ['child_process', /\bchild_process\b/],
  ['node I/O builtin specifier', /['"](?:node:)?(?:fs|child_process|net|http|https|timers|dns|tls|worker_threads)['"]/],
];
const purityStartedAt = new Date().toISOString();
const p0 = process.hrtime.bigint();
const sourceText = readFileSync(join(WT, SOURCE_REL), 'utf8');
const sourceSha256 = sha256(Buffer.from(sourceText));
const codeText = stripComments(sourceText);
const purityHits = [];
for (const [name, re] of PURITY_PATTERNS) {
  if (re.test(codeText)) purityHits.push(name);
}
const purityElapsedMs = Number(process.hrtime.bigint() - p0) / 1e6;
const purityEndedAt = new Date().toISOString();
const sideEffectsFalseLiteral = /\bsideEffects:\s*false\b/.test(codeText);
const planExport = /\bexport\s+function\s+planChangeImpact\s*\(/.test(codeText);
const defaultExport = /\bexport\s+default\s+planChangeImpact\s*;?/.test(codeText);
const purityOk = purityHits.length === 0 && sideEffectsFalseLiteral && planExport && defaultExport;
const purityText = [
  'w811 independent purity static check (comments stripped before matching)',
  `file: ${SOURCE_REL}`,
  `sha256: ${sourceSha256}`,
  `forbidden patterns checked: ${PURITY_PATTERNS.map(([name]) => name).join(', ')}`,
  `hits: ${purityHits.length}`,
  `hit names: ${purityHits.length ? purityHits.join(', ') : 'NONE'}`,
  `sideEffects_false_literal: ${sideEffectsFalseLiteral ? 'present' : 'MISSING'}`,
  `plan_export: ${planExport ? 'present' : 'MISSING'}`,
  `default_export: ${defaultExport ? 'present' : 'MISSING'}`,
  `result: ${purityOk ? 'PASS' : 'FAIL'}`,
  'note: comments (including the module-header purity documentation) are excluded; deterministic conversions from the injected now (Date.parse(value), new Date(nowMs).toISOString()) are allowed, not clock reads.',
  'note: the `import` object-property key in the graph edge-type table (import: \'dependsOn\', 2-space indented) is data, not module syntax; the import-declaration pattern excludes property keys via (?!\\s*:). The test suite regex /^\\s*import\\s/m also matches nothing in the raw source.',
  `esm_import_statement_test_regex_match: ${/^\s*import\s/m.test(sourceText)}`,
  '',
].join('\n');
writeFileSync(join(RAW, 'purity-check.txt'), purityText);
assert(purityOk, `purity check failed: hits ${purityHits.join(', ')}, exports sideEffects=${sideEffectsFalseLiteral} plan=${planExport} default=${defaultExport}`);
runs.push({
  id: 'purity-static',
  command: `w811 in-process static scan of ${SOURCE_REL} (comments stripped)`,
  startedAt: purityStartedAt,
  endedAt: purityEndedAt,
  elapsedMs: Math.round(purityElapsedMs * 1000) / 1000,
  exitCode: 0,
  signal: null,
  stdout: 'raw/purity-check.txt',
  puritySha256: sha256(Buffer.from(purityText)),
  hits: purityHits.length,
  file: SOURCE_REL,
  sourceSha256,
});

// ---------------------------------------------------------------------------
// 3. Deterministic combined arm64 log + runs.json.
// ---------------------------------------------------------------------------
const logParts = [
  '# w811 independent arm64 verification log',
  `# candidate ${CANDIDATE} tree ${CANDIDATE_TREE} base ${BASE} (base tree ${BASE_TREE})`,
  `# device ${DEVICE_ID} hostname ${hostname()} node ${process.version} arch ${process.arch} os ${EXPECTED_OS} (${osBuildVersion})`,
  `# worktree ${WT}`,
  '',
];
for (const rec of runs) {
  logParts.push(`===== ${rec.id} =====`);
  logParts.push(`command: ${rec.command}`);
  logParts.push(`startedAt: ${rec.startedAt} endedAt: ${rec.endedAt} exitCode: ${rec.exitCode}`);
  logParts.push('--- stdout ---');
  logParts.push(readFileSync(join(ARM, rec.stdout), 'utf8'));
  if (rec.stderr) {
    logParts.push('--- stderr ---');
    logParts.push(readFileSync(join(ARM, rec.stderr), 'utf8'));
  }
  logParts.push('');
}
writeFileSync(join(ARM, 'run.log'), logParts.join('\n'));

const runsDoc = {
  schema: 'w811.device-b-change-impact-gate.arm64-runs.v1',
  recordedAt: new Date().toISOString(),
  deviceId: DEVICE_ID,
  worktree: WT,
  candidateSha: CANDIDATE,
  candidateTree: CANDIDATE_TREE,
  baseSha: BASE,
  baseTree: BASE_TREE,
  node: process.version,
  nodeArch: process.arch,
  os: EXPECTED_OS,
  osBuildVersion,
  hostname: hostname(),
  runs,
};
writeFileSync(join(ARM, 'runs.json'), JSON.stringify(runsDoc, null, 2) + '\n');

console.log(JSON.stringify({
  deviceId: DEVICE_ID,
  candidate: CANDIDATE,
  tests: unit.tests,
  pass: unit.pass,
  fail: unit.fail,
  durationMs: unit.durationMs,
  syntax: runs.filter((r) => r.partOf === 'syntax-check').map((r) => ({ id: r.id, exitCode: r.exitCode })),
  secretScan: { scannedFiles: secret.scannedFiles, findings: secret.findings },
  purityHits: purityHits.length,
  purityOk,
  runLogSha256: sha256(readFileSync(join(ARM, 'run.log'))),
  startedAt: runs.map((r) => r.startedAt).sort()[0],
  endedAt: runs.map((r) => r.endedAt).sort().at(-1),
}, null, 2));
