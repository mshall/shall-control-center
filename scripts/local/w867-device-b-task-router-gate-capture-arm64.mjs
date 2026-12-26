#!/usr/bin/env node
// w867 — independent arm64 capture for the twelfth real Device B candidate
// 21047311 (DEVICE-B-LOCAL-MODEL-TASK-ROUTER). LOCAL ONLY: runs in the
// throwaway candidate worktree under /tmp, no network, no install, no
// product edits.
//
// Usage:
//   node scripts/local/w867-device-b-task-router-gate-capture-arm64.mjs \
//     --worktree=/tmp/w867-candidate-arm64
//
// The candidate worktree must be a detached worktree at the exact candidate
// commit with a lead-provided ignored node_modules symlink (offline). Results
// and exact timestamps are written under
// reports/evidence/device-b-git-gate-2026-12-25-r248/arm64/.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r248');
const ARM = join(EV, 'arm64');
const RAW = join(ARM, 'raw');
const CANDIDATE = '2104731190df27498564d02f44b447a86c88e771';
const CANDIDATE_TREE = '7c7f61ea9d76cb483c6a5688da325e348d23598f';
const PARENT = '974ae35d0ea7e9bad11ed9d934affa0dfcc42939';
const BASE = '974ae35d0ea7e9bad11ed9d934affa0dfcc42939';
const BASE_TREE = 'abfb3e5b25779d141c041317e9f61743a0bfb0a2';
const DEVICE_ID = 'm5-controller';
const EXPECTED_OS = 'macOS 27.0.1';
const EXPECTED_BUILD = '26A434';
const SOURCE_REL = 'packages/shall-product/src/localModelTaskRouter.js';
const TEST_REL = 'packages/shall-product/test/localModelTaskRouter.test.js';
const QUALITY_LEDGER_TEST_REL = 'packages/shall-product/test/localModelQualityLedger.test.js';
const CONCURRENCY_TEST_REL = 'packages/shall-product/test/localModelConcurrencyPolicy.test.js';
const BROKER_TEST_REL = 'packages/shall-product/test/localModelWorkerBroker.test.js';
const POOL_TEST_REL = 'packages/shall-product/test/localModelPoolController.test.js';
const EXPECTED_TESTS = 76;
const EXPECTED_COMBINED_TESTS = 353;
const EXPECTED_SCAN_FILES = 4079;

function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const worktreeArg = process.argv.find((arg) => arg.startsWith('--worktree='))?.slice('--worktree='.length);
const WT = resolve(worktreeArg ?? '/tmp/w867-candidate-arm64');
assert(WT.startsWith('/tmp/w867-'), `refusing candidate worktree outside /tmp/w867-*: ${WT}`);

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
assert(git(['rev-parse', 'HEAD^']) === PARENT, 'candidate parent is base 70d9f591');
assert(git(['rev-parse', `${BASE}^{tree}`]) === BASE_TREE, 'base tree');
assert(git(['rev-list', '--count', `${BASE}..HEAD`]) === '1', 'candidate is exactly one commit above base');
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

const changed = git(['diff', '--name-status', BASE, CANDIDATE]).split('\n').filter(Boolean).sort();
assert(changed.length === 2 && changed[0] === `A\t${SOURCE_REL}` && changed[1] === `A\t${TEST_REL}`, `unexpected candidate diff: ${JSON.stringify(changed)}`);
// Sibling pure modules and tests used by the candidate must be unchanged from base.
for (const rel of [
  'packages/shall-product/src/localModelQualityLedger.js',
  'packages/shall-product/src/localModelConcurrencyPolicy.js',
  'packages/shall-product/src/localModelWorkerBroker.js',
  'packages/shall-product/src/localModelPoolController.js',
  QUALITY_LEDGER_TEST_REL,
  CONCURRENCY_TEST_REL,
  BROKER_TEST_REL,
  POOL_TEST_REL,
]) {
  assert(git(['diff', '--name-only', BASE, CANDIDATE, '--', rel]) === '', `${rel} unchanged between base and candidate`);
}

const hostFacts = {
  schema: 'w867.device-b-local-model-task-router.gate.host-facts.v1',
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
  candidate: { sha: CANDIDATE, tree: CANDIDATE_TREE, parent: PARENT, base: BASE, baseTree: BASE_TREE },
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
const unit = run('local-model-task-router-unit', ['node', '--test', TEST_REL]);
Object.assign(unit, parseNodeTest(readFileSync(join(RAW, 'local-model-task-router-unit.stdout.txt'), 'utf8')));
assert(unit.exitCode === 0, `unit exit ${unit.exitCode}`);
assert(unit.tests === EXPECTED_TESTS && unit.pass === EXPECTED_TESTS && unit.fail === 0 && unit.cancelled === 0 && unit.skipped === 0 && unit.todo === 0,
  `unexpected unit counts: ${JSON.stringify({ tests: unit.tests, pass: unit.pass, fail: unit.fail, skipped: unit.skipped })}`);
assert(Number.isFinite(unit.durationMs), 'unit duration parsed');
assert((readFileSync(join(RAW, 'local-model-task-router-unit.stdout.txt'), 'utf8').match(/^✔ /gm) || []).length === EXPECTED_TESTS, `expected ${EXPECTED_TESTS} check-mark lines`);
runs.push(unit);

// Combined sibling suite: router (76) + ledger (60) + policy (69) + broker (77) + pool controller (71) = 353.
const combined = run('local-model-task-router-combined', ['node', '--test', TEST_REL, QUALITY_LEDGER_TEST_REL, CONCURRENCY_TEST_REL, BROKER_TEST_REL, POOL_TEST_REL]);
Object.assign(combined, parseNodeTest(readFileSync(join(RAW, 'local-model-task-router-combined.stdout.txt'), 'utf8')));
assert(combined.exitCode === 0, `combined exit ${combined.exitCode}`);
assert(combined.tests === EXPECTED_COMBINED_TESTS && combined.pass === EXPECTED_COMBINED_TESTS && combined.fail === 0 && combined.cancelled === 0 && combined.skipped === 0 && combined.todo === 0,
  `unexpected combined counts: ${JSON.stringify({ tests: combined.tests, pass: combined.pass, fail: combined.fail, skipped: combined.skipped })}`);
assert(Number.isFinite(combined.durationMs), 'combined duration parsed');
assert((readFileSync(join(RAW, 'local-model-task-router-combined.stdout.txt'), 'utf8').match(/^✔ /gm) || []).length === EXPECTED_COMBINED_TESTS, `expected ${EXPECTED_COMBINED_TESTS} check-mark lines`);
runs.push(combined);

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
  ['dynamic import call', /\bimport\s*\(/],
  ['require()', /\brequire\s*\(/],
  ['Math.random', /\bMath\s*\.\s*random\b/],
  ['Date.now', /\bDate\s*\.\s*now\b/],
  ['new Date', /\bnew\s+Date\b/],
  ['timer API', /\b(?:setTimeout|setInterval|setImmediate|queueMicrotask)\b/],
  ['network API', /\b(?:fetch|XMLHttpRequest|WebSocket)\b/],
  ['process', /\bprocess\b/],
  ['node builtin import', /\bfrom\s+['"]node:/],
  ['node I/O builtin specifier', /['"](?:node:)?(?:fs|child_process|net|http|https|timers|dns|tls|worker_threads)['"]/],
  ['performance.now', /\bperformance\s*\.\s*now\b/],
  ['crypto', /\bcrypto\b/],
  ['localStorage', /\blocalStorage\b/],
  ['misc global access', /\b(?:globalThis|document|navigator|Buffer|eval|Function|atob|btoa|Deno|Bun)\b/],
  ['global window access', /\bwindow\s*(?:\.|\[)/],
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
const importBlocks = [...codeText.matchAll(/^[\t ]*import\s+[\s\S]*?from\s*['"]([^'"]+)['"]\s*;?/gm)];
const importSources = importBlocks.map((m) => m[1]);
const importLineCount = (codeText.match(/^\s*import\b/gm) || []).length;
// The only `window` token is a function-local `let window = null` holding the
// model context window (line ~900). It never reads the browser/global window.
const windowTokenCount = (codeText.match(/\bwindow\b/g) || []).length;
const windowShadowOnly = windowTokenCount === 0
  || (/\blet window\b/.test(codeText) && !/\bwindow\s*(?:\.|\[)/.test(codeText));
// Both statically-imported sibling modules must themselves be pure (no
// imports and no forbidden ambient access). They are unchanged from base.
const SIBLING_SOURCES = [
  'packages/shall-product/src/localModelQualityLedger.js',
  'packages/shall-product/src/localModelConcurrencyPolicy.js',
];
let siblingsNoImports = true;
let siblingsNoForbiddenTokens = true;
for (const rel of SIBLING_SOURCES) {
  const sibCode = stripComments(readFileSync(join(WT, rel), 'utf8'));
  if (/^\s*import\b/m.test(sibCode) || /\bfrom\s*['"]/.test(sibCode) || /\brequire\s*\(/.test(sibCode)) siblingsNoImports = false;
  for (const [, re] of PURITY_PATTERNS) if (re.test(sibCode)) siblingsNoForbiddenTokens = false;
}
const checks = {
  importsOnlyPureSiblings: importLineCount === importSources.length && importSources.length === 2
    && importSources.every((s) => s === './localModelQualityLedger.js' || s === './localModelConcurrencyPolicy.js'),
  noDynamicImport: !/\bimport\s*\(/.test(codeText),
  noReexportsFrom: !/^\s*export\s+(?:\*|\{[^}]*\})\s+from\b/m.test(codeText),
  noRequire: !/\brequire\s*\(/.test(codeText),
  noClockOrRandomness: !/\bDate\s*\.\s*now\b|\bnew\s+Date\b|\bMath\s*\.\s*random\b|\bperformance\s*\.\s*now\b/.test(codeText),
  noTimers: !/\b(?:setTimeout|setInterval|setImmediate|queueMicrotask)\b/.test(codeText),
  noNetwork: !/\b(?:fetch|XMLHttpRequest|WebSocket)\b/.test(codeText),
  noFilesystem: !/['"](?:node:)?fs['"]|\b(?:readFileSync|writeFileSync|existsSync)\b/.test(codeText),
  noSubprocess: !/\bchild_process\b|(?:^|[^.\w])(?:spawn|exec|execFile|execFileSync|spawnSync)\s*\(/m.test(codeText),
  noProcessApi: !/\bprocess\b/.test(codeText),
  noMiscGlobalAccess: !/\b(?:globalThis|document|navigator|Buffer|eval|Function|atob|btoa|Deno|Bun)\b/.test(codeText) && !/\bwindow\s*(?:\.|\[)/.test(codeText),
  windowShadowIsLocal: windowShadowOnly,
  siblingsNoImports,
  siblingsNoForbiddenTokens,
  declaresAdvisoryOnly: /\badvisoryOnly:\s*true\b/.test(codeText),
  declaresSideEffectsFalse: /\bsideEffects:\s*false\b/.test(codeText),
  declaresPerformsModelCallsFalse: /\bperformsModelCalls:\s*false\b/.test(codeText),
  declaresReadsClockFalse: /\breadsClock:\s*false\b/.test(codeText),
  declaresMutatesInputsFalse: /\bmutatesInputs:\s*false\b/.test(codeText),
  declaresCompositionNotAutomatic: /\bappliesAutomatically:\s*false\b/.test(codeText),
  exportsRoute: /\bexport\s+function\s+routeLocalModelTasks\s*\(/.test(codeText),
  exportsResolver: /\bexport\s+function\s+resolveLocalModelTaskRouterPolicy\s*\(/.test(codeText),
  exportsErrorClass: /\bexport\s+class\s+LocalModelTaskRouterError\s+extends\s+Error\b/.test(codeText),
  injectsNow: /\binput\.now\b/.test(codeText) && !/\bDate\b/.test(codeText),
};
const purityElapsedMs = Number(process.hrtime.bigint() - p0) / 1e6;
const purityEndedAt = new Date().toISOString();
const purityOk = purityHits.length === 0 && Object.values(checks).every(Boolean);
const purityDoc = {
  schema: 'w867.device-b-local-model-task-router.gate.purity-check.v1',
  file: SOURCE_REL,
  sha256: sourceSha256,
  bytes: Buffer.byteLength(sourceText),
  lines: sourceText.split('\n').length - (sourceText.endsWith('\n') ? 1 : 0),
  importSources,
  forbiddenTokensChecked: PURITY_PATTERNS.map(([name]) => name),
  forbiddenHits: purityHits,
  checks,
  pass: purityOk,
  note: 'comments stripped before matching; strings retained. Imports only the two pure siblings ./localModelQualityLedger.js and ./localModelConcurrencyPolicy.js (each statically pure, no imports). No clock/randomness/timers/network/filesystem/subprocess/process/misc-global access. The only window token is a function-local let window (context window); no global window access. The injected clock is input.now. Boundary flags advisoryOnly/sideEffects/performsModelCalls/readsClock/mutatesInputs are declared false/true as required.',
};
const purityText = JSON.stringify(purityDoc, null, 2) + '\n';
writeFileSync(join(RAW, 'purity-check.json'), purityText);
assert(purityOk, `purity check failed: hits ${purityHits.join(', ')}, checks ${JSON.stringify(checks)}`);
runs.push({
  id: 'purity-static',
  command: `w867 in-process static scan of ${SOURCE_REL} (comments stripped)`,
  startedAt: purityStartedAt,
  endedAt: purityEndedAt,
  elapsedMs: Math.round(purityElapsedMs * 1000) / 1000,
  exitCode: 0,
  signal: null,
  stdout: 'raw/purity-check.json',
  puritySha256: sha256(Buffer.from(purityText)),
  hits: purityHits.length,
  file: SOURCE_REL,
  sourceSha256,
  pass: purityOk,
});

// ---------------------------------------------------------------------------
// 3. Deterministic combined arm64 log + runs.json.
// ---------------------------------------------------------------------------
const logParts = [
  '# w867 independent arm64 verification log',
  `# candidate ${CANDIDATE} tree ${CANDIDATE_TREE} parent/base ${BASE} (base tree ${BASE_TREE})`,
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
// Not named `.log`: this repo's .gitignore ignores *.log, and the evidence
// dir must be fully tracked so digests.json can bind every file.
const runLogName = 'run.log.txt';
writeFileSync(join(ARM, runLogName), logParts.join('\n'));

const runsDoc = {
  schema: 'w867.device-b-local-model-task-router.gate.arm64-runs.v1',
  recordedAt: new Date().toISOString(),
  deviceId: DEVICE_ID,
  worktree: WT,
  candidateSha: CANDIDATE,
  candidateTree: CANDIDATE_TREE,
  parentSha: PARENT,
  baseSha: BASE,
  baseTree: BASE_TREE,
  node: process.version,
  nodeArch: process.arch,
  os: EXPECTED_OS,
  osBuildVersion,
  hostname: hostname(),
  runLog: runLogName,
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
  combined: { tests: combined.tests, pass: combined.pass, fail: combined.fail, durationMs: combined.durationMs },
  syntax: runs.filter((r) => r.partOf === 'syntax-check').map((r) => ({ id: r.id, exitCode: r.exitCode })),
  secretScan: { scannedFiles: secret.scannedFiles, findings: secret.findings },
  purityHits: purityHits.length,
  purityOk,
  runLogSha256: sha256(readFileSync(join(ARM, runLogName))),
  startedAt: runs.map((r) => r.startedAt).sort()[0],
  endedAt: runs.map((r) => r.endedAt).sort().at(-1),
}, null, 2));
