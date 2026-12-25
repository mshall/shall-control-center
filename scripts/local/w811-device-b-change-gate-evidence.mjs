#!/usr/bin/env node
// w811 — Device B change-impact-planner candidate (81035bf0) Local CI
// evidence builder + deterministic gate evaluation.
//
// LOCAL ONLY. Reads the raw arm64 capture written by
// w811-device-b-change-impact-gate-capture-arm64.mjs plus the copied Device B
// (x86_64) evidence and the Lead-run Device B secret-scan raw file. Builds
// two commit-bound shall.localCI.evidence.v1 records, evaluates the
// locally-owned w811 policy with an explicit `now`, and writes
// policy/candidate/decision JSON under
// reports/evidence/device-b-git-gate-2026-12-25-r233/.
//
// Every count is re-parsed from raw output and asserted. No network, no
// GitHub, no push/fetch, no product edits.
//
// Usage:
//   node scripts/local/w811-device-b-change-impact-gate-evidence.mjs --now=<ISO-8601>
//
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createLocalCIEvidence,
  createLocalCIPolicy,
  validateLocalCIEvidence,
  evaluateLocalCIMergeGate,
} from '../../packages/shall-product/src/localCIEvidenceGate.js';
import { deriveLocalCIRepoId } from '../../apps/local-runtime/src/localCIMergeGateIntegrator.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r233');

const CANDIDATE = '81035bf0c7baee3bab464322489255ac1abb0bcc';
const CANDIDATE_TREE = 'd15cfe923c977c11f5cc7ccb39c422c2aad87b86';
const BASE = '3b1a9711345012051f69f26cd3ddb6799babdef3';
const BASE_TREE = '2f204a56b81b3ce30f0141116a54c964bf275438';
const BRANCH = 'swarm/device-b-change-impact-planner';
const CANDIDATE_ID = 'cand-device-b-change-impact-planner-81035bf0';
const POLICY_ID = 'w811-device-b-change-impact-planner-local-gate-2026-12-25';
const TASK_ID = 'DEVICE-B-CHANGE-IMPACT-PLANNER';
const OWNER_ID = 'device-b-w810';
const REVIEWER_ID = 'w811-independent-verifier';
const OWNER_ACTOR = 'local-owner-w811';
const X86_SUITE = 'device-b-change-impact-planner-x86_64';
const ARM_SUITE = 'device-b-change-impact-planner-arm64-w811';
const SOURCE_REL = 'packages/shall-product/src/changeImpactPlanner.js';
const TEST_REL = 'packages/shall-product/test/changeImpactPlanner.test.js';
const X86_SECRET_SCAN_SHA256 = '1e4d886f21b6ae0d4c9756e77b72700342c00e2ad4d34016c3bf9c7058ff8aa3';
const X86_TEST_STDOUT_SHA256 = '89fa50590e427653c3a7e28eaad16fe735fbeb0af5d5c8d753a02fa9cd5ed76a';
const SOURCE_SHA256 = 'e64e7ec41e3a9f3240aeb9464c4bf58a629d4cfc286f445ca871051d1995fe78';
const TEST_SHA256 = 'cbfe3650092e1d64adef54a8be032a39064ee185d55c2c7ac42f918b7da4bfd1';
const SOURCE_LINES = 2902;
const TEST_LINES = 1154;

const CONFIG_PATHS = ['package.json', 'apps/local-runtime/package.json', 'packages/shall-policy/package.json', 'packages/shall-product/package.json'];
const LOCK_PATHS = ['package-lock.json'];
const FRESHNESS_MS = 24 * 60 * 60 * 1000;
const AUTH_TTL_MS = 12 * 60 * 60 * 1000;
const RUNTIME = Object.freeze({ node: 'v24.15.0' });

const nowArg = process.argv.find((arg) => arg.startsWith('--now='))?.slice('--now='.length);
if (!nowArg) {
  console.error('usage: node scripts/local/w811-device-b-change-impact-gate-evidence.mjs --now=<ISO-8601>');
  process.exit(2);
}
const NOW = new Date(nowArg).toISOString();
const NOW_MS = Date.parse(NOW);
if (!Number.isFinite(NOW_MS)) throw new Error(`invalid --now: ${nowArg}`);

const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex');
const sha256 = (buf) => `sha256:${sha256Hex(buf)}`;
const git = (args) => execFileSync('git', ['-C', ROOT, ...args], { maxBuffer: 256 * 1024 * 1024 });
function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT: ${message}`);
}
const iso = (ms) => new Date(ms).toISOString();
function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else if (st.isFile()) out.push(full);
  }
  return out;
}
function walkHashes(dir) {
  const out = {};
  for (const file of walkFiles(dir)) out[relative(EV, file).split(sep).join('/')] = sha256(readFileSync(file));
  return out;
}
function parseNodeTestCounts(text) {
  const out = {};
  for (const key of ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const m = text.match(new RegExp(`^\\u2139 ${key} (\\d+)\\s*$`, 'm'));
    if (m) out[key] = Number(m[1]);
  }
  const d = text.match(/^\u2139 duration_ms ([0-9.]+)\s*$/m);
  if (d) out.durationMs = Number(d[1]);
  return out;
}
function assertMessageFits(check) {
  assert(typeof check.message === 'string' && check.message.length <= 500, `check ${check.id} message too long (${check.message.length})`);
}

// ---------------------------------------------------------------------------
// 0. Verify the exact candidate object in the local repo.
// ---------------------------------------------------------------------------
const head = git(['rev-parse', 'HEAD']).toString().trim();
const headBranch = git(['branch', '--show-current']).toString().trim();
const candTree = git(['rev-parse', `${CANDIDATE}^{tree}`]).toString().trim();
const candParent = git(['rev-parse', `${CANDIDATE}^`]).toString().trim();
const baseTree = git(['rev-parse', `${BASE}^{tree}`]).toString().trim();
assert(candTree === CANDIDATE_TREE, `candidate tree ${candTree}`);
assert(candParent === BASE, `candidate parent ${candParent}`);
assert(baseTree === BASE_TREE, `base tree ${baseTree}`);
assert(git(['rev-parse', `${CANDIDATE}^{commit}`]).toString().trim() === CANDIDATE, 'candidate resolves to commit');
assert(git(['rev-list', '--count', `${BASE}..${CANDIDATE}`]).toString().trim() === '1', 'candidate is exactly one commit above base');
const changed = git(['diff', '--name-status', BASE, CANDIDATE]).toString().trim().split('\n').filter(Boolean).sort();
assert(changed.length === 2 && changed[0] === `A\t${SOURCE_REL}` && changed[1] === `A\t${TEST_REL}`, `unexpected candidate diff: ${JSON.stringify(changed)}`);
const sourceAtCandidate = git(['show', `${CANDIDATE}:${SOURCE_REL}`]);
const testAtCandidate = git(['show', `${CANDIDATE}:${TEST_REL}`]);
assert(sha256Hex(sourceAtCandidate) === SOURCE_SHA256, 'candidate source sha256');
assert(sha256Hex(testAtCandidate) === TEST_SHA256, 'candidate test sha256');
assert(sourceAtCandidate.toString('utf8').split('\n').length - (sourceAtCandidate.at(-1) === 10 ? 1 : 0) === SOURCE_LINES, 'source line count');
assert(testAtCandidate.toString('utf8').split('\n').length - (testAtCandidate.at(-1) === 10 ? 1 : 0) === TEST_LINES, 'test line count');
console.log(`worktree HEAD ${head} (${headBranch}); candidate ${CANDIDATE} tree ${CANDIDATE_TREE} parent ${BASE}`);

const repoId = deriveLocalCIRepoId({ repoRoot: ROOT, commitSha: CANDIDATE });
console.log(`repoId ${repoId}`);

// ---------------------------------------------------------------------------
// 1. Config / lockfile hashes read from the candidate commit (not the checkout).
// ---------------------------------------------------------------------------
const configHashes = {};
for (const rel of CONFIG_PATHS) configHashes[rel] = sha256(git(['show', `${CANDIDATE}:${rel}`]));
const lockfileHashes = {};
for (const rel of LOCK_PATHS) lockfileHashes[rel] = sha256(git(['show', `${CANDIDATE}:${rel}`]));

// ---------------------------------------------------------------------------
// 2. Arm64 (m5-controller) run facts — parsed from raw capture.
// ---------------------------------------------------------------------------
const armDir = join(EV, 'arm64');
const armRunsDoc = JSON.parse(readFileSync(join(armDir, 'runs.json'), 'utf8'));
assert(armRunsDoc.candidateSha === CANDIDATE && armRunsDoc.candidateTree === CANDIDATE_TREE && armRunsDoc.baseSha === BASE, 'arm64 runs.json candidate binding');
assert(armRunsDoc.deviceId === 'm5-controller' && armRunsDoc.node === 'v24.15.0' && armRunsDoc.nodeArch === 'arm64' && armRunsDoc.os === 'macOS 27.0.1', 'arm64 runs.json host binding');
const armRuns = armRunsDoc.runs.map((run) => ({
  ...run,
  _stdout: readFileSync(join(armDir, run.stdout), 'utf8'),
  _stderr: run.stderr ? readFileSync(join(armDir, run.stderr), 'utf8') : '',
}));
for (const run of armRuns) assert(run.exitCode === 0, `arm64 run ${run.id} exit ${run.exitCode}`);

const armUnit = armRuns.find((run) => run.id === 'change-impact-planner-unit');
assert(armUnit, 'arm64 unit run present');
const armUnitParsed = parseNodeTestCounts(armUnit._stdout);
assert(armUnitParsed.tests === 50 && armUnitParsed.pass === 50 && armUnitParsed.fail === 0 && armUnitParsed.cancelled === 0 && armUnitParsed.skipped === 0 && armUnitParsed.todo === 0, `arm64 parsed unit counts: ${JSON.stringify(armUnitParsed)}`);
assert(armUnit.tests === armUnitParsed.tests && armUnit.pass === armUnitParsed.pass && armUnit.fail === armUnitParsed.fail && armUnit.skipped === armUnitParsed.skipped && armUnit.todo === armUnitParsed.todo, 'arm64 runs.json counts equal raw stdout');
assert(Math.abs(armUnit.durationMs - armUnitParsed.durationMs) < 0.001, `arm64 duration ${armUnit.durationMs} vs ${armUnitParsed.durationMs}`);

const armSyntax = armRuns.filter((run) => run.partOf === 'syntax-check');
assert(armSyntax.length === 2 && armSyntax.every((run) => run.file === SOURCE_REL || run.file === TEST_REL), 'arm64 syntax-check runs cover both new files');
assert(armSyntax.every((run) => run.exitCode === 0 && run.stdoutBytes === 0 && run.stderrBytes === 0), 'arm64 node --check clean');

const armSecret = armRuns.find((run) => run.id === 'secret-scan');
assert(armSecret, 'arm64 secret-scan run present');
const armSecretMatch = armSecret._stdout.match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(armSecretMatch, 'arm64 secret-scan stdout parseable');
assert(Number(armSecretMatch[1]) === armSecret.scannedFiles && Number(armSecretMatch[2]) === armSecret.findings && armSecret.findings === 0, 'arm64 secret-scan counts match raw stdout');
assert(armSecret.scannedFiles === 3018, `arm64 secret-scan files ${armSecret.scannedFiles}`);
assert(armSecret.exitCode === 0 && armSecret.stderrBytes === 0, 'arm64 secret-scan exit 0');

const armPurity = armRuns.find((run) => run.id === 'purity-static');
assert(armPurity && armPurity.hits === 0 && armPurity.exitCode === 0, 'arm64 purity static check pass');
assert(readFileSync(join(armDir, armPurity.stdout), 'utf8').includes('hits: 0'), 'arm64 purity raw says 0 hits');

const armHost = JSON.parse(readFileSync(join(armDir, 'host-facts.json'), 'utf8'));
assert(armHost.unameMachine === 'arm64' && armHost.nodeProcessArch === 'arm64' && armHost.nodePlatform === 'darwin', 'arm64 host facts arch');
assert(armHost.osProductVersion === '27.0.1' && armHost.osBuildVersion === '26A434' && armHost.node === 'v24.15.0', 'arm64 host facts OS/node');
assert(armHost.candidate.sha === CANDIDATE && armHost.candidate.tree === CANDIDATE_TREE && armHost.candidate.parent === BASE, 'arm64 host-facts candidate binding');

const armStartedAt = armRuns.map((r) => r.startedAt).sort()[0];
const armEndedAt = armRuns.map((r) => r.endedAt).sort().at(-1);
const armLogDigest = sha256(readFileSync(join(armDir, 'run.log')));

const armChecks = [
  { id: 'change-impact-planner-unit', category: 'test', status: 'pass', mandatory: true,
    message: `node --test ${TEST_REL}; tests 50; pass 50; fail 0; skipped 0; duration_ms ${armUnit.durationMs}; exit 0 (arm64/raw/change-impact-planner-unit.stdout.txt)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'arm64 node --check on both new files exit 0 (src rc=0; test rc=0); no stdout/stderr (arm64/raw/syntax-check-src.*, arm64/raw/syntax-check-test.*)' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `node scripts/secret-scan.mjs exit 0; ${armSecret.scannedFiles} tracked text files scanned, ${armSecret.findings} findings (arm64/raw/secret-scan.stdout.txt)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: `w811 purity static check (comments stripped): 0 forbidden code-line hits in changeImpactPlanner.js sha256 ${SOURCE_SHA256}; sideEffects:false, plan and default export present (arm64/raw/purity-check.txt)` },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: `arm64 host facts: uname -m ${armHost.unameMachine}; node process.arch ${armHost.nodeProcessArch}; macOS ${armHost.osProductVersion} (${armHost.osBuildVersion}); node ${armHost.node}; hostname ${armHost.hostname}; worktree HEAD verified ${CANDIDATE}` },
];
armChecks.forEach(assertMessageFits);

const evidenceArm = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-81035bf0-arm64-m5-controller',
  repoId, branch: BRANCH, commitSha: CANDIDATE, treeHash: CANDIDATE_TREE, baseSha: BASE,
  candidateId: CANDIDATE_ID, mergeTrainId: null,
  deviceId: 'm5-controller', os: 'macOS 27.0.1', architecture: 'arm64',
  runtimeVersions: { ...RUNTIME }, toolchainVersions: {},
  lockfileHashes, configHashes,
  suiteId: ARM_SUITE,
  startedAt: armStartedAt, endedAt: armEndedAt,
  checks: armChecks,
  artifactHashes: walkHashes(armDir),
  logDigest: armLogDigest,
  policyId: POLICY_ID, policyVersion: 1,
});

// ---------------------------------------------------------------------------
// 3. x86_64 (Device B, vanthor-intel-worker) run facts — parsed from copied
//    w810 raw evidence plus the Lead-run Device B secret-scan raw file.
// ---------------------------------------------------------------------------
const x86Dir = join(EV, 'x86_64');
const x86Raw = join(x86Dir, 'raw');
const x86Evidence = JSON.parse(readFileSync(join(x86Raw, 'evidence.json'), 'utf8'));
assert(x86Evidence.commit.sha === CANDIDATE && x86Evidence.commit.tree === CANDIDATE_TREE && x86Evidence.commit.parent === BASE, 'w810 evidence candidate binding');
assert(x86Evidence.deviceB.node === '/usr/local/bin/node v24.15.0' && x86Evidence.deviceB.os.includes('x86_64') && x86Evidence.deviceB.host === 'Mohameds-MBP', 'w810 evidence device facts');
assert(x86Evidence.deviceB.sshAlias === 'vanthor-intel-worker', 'w810 evidence ssh alias');

const x86TestStdout = readFileSync(join(x86Raw, 'exact-command-stdout.txt'), 'utf8');
assert(sha256Hex(Buffer.from(x86TestStdout, 'utf8')) === X86_TEST_STDOUT_SHA256, 'x86 test-stdout sha256 equals w810 manifest');
const x86TestParsed = parseNodeTestCounts(x86TestStdout);
assert(x86TestParsed.tests === 50 && x86TestParsed.pass === 50 && x86TestParsed.fail === 0 && x86TestParsed.cancelled === 0 && x86TestParsed.skipped === 0 && x86TestParsed.todo === 0, `x86 parsed unit counts: ${JSON.stringify(x86TestParsed)}`);
assert(x86TestParsed.durationMs === x86Evidence.tests.exactCommandRun.durationMs, 'x86 duration equals evidence.json');
assert(x86Evidence.tests.exactCommandRun.exitCode === 0 && x86Evidence.tests.exactCommandRun.stdoutFile === 'exact-command-stdout.txt', 'x86 evidence records exit 0 for the exact command run');
assert(x86Evidence.tests.exactCommandRun.tests === 50 && x86Evidence.tests.exactCommandRun.pass === 50 && x86Evidence.tests.exactCommandRun.fail === 0, 'x86 evidence exactCommandRun counts');

const x86NodeCheck = readFileSync(join(x86Raw, 'node-check.txt'), 'utf8');
assert(x86NodeCheck.includes('NODE_CHECK_SRC_OK') && x86NodeCheck.includes('NODE_CHECK_TEST_OK'), 'x86 node-check both files OK');
assert(x86NodeCheck.includes('v24.15.0') && x86NodeCheck.includes(CANDIDATE), 'x86 node-check node/sha binding');

const x86Purity = readFileSync(join(x86Raw, 'purity-check.txt'), 'utf8');
assert(x86Purity.includes('forbidden_code_hits=NONE'), 'x86 purity check reports NONE hits');
assert(x86Purity.includes('purity_ok=true'), 'x86 purity check purity_ok=true');
assert(x86Purity.includes('imports_found=0') && x86Purity.includes('sideEffects_false_literal=present') && x86Purity.includes('plan_export=present') && x86Purity.includes('default_export=present'), 'x86 purity export/import facts present');

const x86SecretBuffer = readFileSync(join(x86Raw, 'w811-b-secret-scan.txt'));
const x86SecretDigest = sha256Hex(x86SecretBuffer);
assert(x86SecretDigest === X86_SECRET_SCAN_SHA256, `x86 secret-scan sha256 ${x86SecretDigest}`);
const x86Secret = x86SecretBuffer.toString('utf8');
assert(x86Secret.includes(`COMMIT=${CANDIDATE} TREE=${CANDIDATE_TREE}`), 'x86 secret-scan candidate/tree binding');
assert(/^HOST=Mohameds-MBP ARCH=x86_64 NODE=v24\.15\.0$/m.test(x86Secret), 'x86 secret-scan host binding');
const x86SecretMatch = x86Secret.match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(x86SecretMatch && Number(x86SecretMatch[2]) === 0 && Number(x86SecretMatch[1]) === 3018, 'x86 secret-scan 0 findings / 3018 files');
const x86SecretStart = x86Secret.match(/^START_UTC=(.+)$/m)?.[1]?.trim();
const x86SecretEnd = x86Secret.match(/^END_UTC=(.+)$/m)?.[1]?.trim();
assert(x86SecretStart === '2026-12-25T22:36:02Z' && x86SecretEnd === '2026-12-25T22:36:04Z', 'x86 secret-scan START/END UTC');
assert(/^SECRET_SCAN_RC=0$/m.test(x86Secret), 'x86 secret-scan rc line');

const x86CommitRaw = readFileSync(join(x86Raw, 'device-b-commit.txt'), 'utf8');
assert(x86CommitRaw.includes(`HEAD=${CANDIDATE}`) && x86CommitRaw.includes(`TREE=${CANDIDATE_TREE}`) && x86CommitRaw.includes(`PARENT=${BASE}`), 'x86 commit raw candidate binding');
assert(x86CommitRaw.includes(`BRANCH=${BRANCH}`) && /^STATUS=0$/m.test(x86CommitRaw), 'x86 commit raw branch/status');
const x86CommitDate = x86CommitRaw.match(/^CommitDate:\s+(.+)$/m)?.[1]?.trim();
assert(x86CommitDate, 'x86 CommitDate anchor present');
assert(iso(Date.parse(x86CommitDate)) === iso(Date.parse(x86Evidence.commit.commitDate)), 'x86 CommitDate raw equals evidence.json commitDate');
// Device B original stdout has no wall-clock start/end. Use actual recorded
// anchors for a documented bracket: commit time (after unit/syntax runs) and
// the Lead's Device B secret-scan END_UTC (last x86 check).
const x86StartedAt = iso(Date.parse(x86CommitDate));
const x86EndedAt = x86SecretEnd;
assert(NOW_MS >= Date.parse(x86EndedAt), 'x86 evidence ended before gate now');
assert(NOW_MS - Date.parse(x86EndedAt) <= FRESHNESS_MS, 'x86 evidence within 24h');
assert(NOW_MS - Date.parse(armEndedAt) <= FRESHNESS_MS, 'arm64 evidence within 24h');

const x86Checks = [
  { id: 'change-impact-planner-unit', category: 'test', status: 'pass', mandatory: true,
    message: `Device B w810: node --test packages/shall-product/test/changeImpactPlanner.test.js; tests 50; pass 50; fail 0; skipped 0; duration_ms ${x86TestParsed.durationMs}; exit 0 (x86_64/raw/exact-command-stdout.txt sha256 ${X86_TEST_STDOUT_SHA256.slice(0, 12)}…)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w810: node --check both new files exit 0: both syntax checks OK (x86_64/raw/node-check.txt)' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `Lead-run Device B secret scan at exact candidate/tree: node scripts/secret-scan.mjs exit 0; START_UTC ${x86SecretStart} END_UTC ${x86SecretEnd}; ${x86SecretMatch[1]} tracked text files, 0 findings (x86_64/raw/w811-b-secret-scan.txt sha256 ${x86SecretDigest.slice(0, 12)}…)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w810 purity static check: forbidden_code_hits=NONE; imports_found=0; sideEffects_false_literal=present; plan_export=present; default_export=present; purity_ok=true (x86_64/raw/purity-check.txt)' },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: 'Device B x86_64 host: uname Darwin ... x86_64 (host=Mohameds-MBP); node v24.15.0; git 2.50.1; x86_64 raw evidence.json / device-b-commit.txt / w811-b-secret-scan.txt (HOST=Mohameds-MBP ARCH=x86_64)' },
];
x86Checks.forEach(assertMessageFits);

const evidenceX86 = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-81035bf0-x86_64-vanthor-intel-worker',
  repoId, branch: BRANCH, commitSha: CANDIDATE, treeHash: CANDIDATE_TREE, baseSha: BASE,
  candidateId: CANDIDATE_ID, mergeTrainId: null,
  deviceId: 'vanthor-intel-worker', os: 'macOS (Darwin x86_64; host Mohameds-MBP)', architecture: 'x86_64',
  runtimeVersions: { ...RUNTIME }, toolchainVersions: {},
  lockfileHashes, configHashes,
  suiteId: X86_SUITE,
  startedAt: x86StartedAt, endedAt: x86EndedAt,
  checks: x86Checks,
  artifactHashes: walkHashes(x86Dir),
  logDigest: `sha256:${X86_TEST_STDOUT_SHA256}`,
  policyId: POLICY_ID, policyVersion: 1,
});

const x86Validation = validateLocalCIEvidence(evidenceX86);
const armValidation = validateLocalCIEvidence(evidenceArm);
assert(x86Validation.valid, `x86 evidence invalid: ${JSON.stringify(x86Validation)}`);
assert(armValidation.valid, `arm64 evidence invalid: ${JSON.stringify(armValidation)}`);

// ---------------------------------------------------------------------------
// 4. Locally-owned policy + candidate + synthetic local review/authorization.
// ---------------------------------------------------------------------------
const policy = createLocalCIPolicy({
  policyId: POLICY_ID, version: 1,
  requiredTests: ['change-impact-planner-unit'],
  requiredSecurityChecks: ['syntax-check', 'secret-scan'],
  requiredArchitectureChecks: ['native-architecture-confirmed'],
  requiredArchitectures: ['x86_64', 'arm64'],
  requiredSuites: [X86_SUITE, ARM_SUITE],
  freshness: { maxEvidenceAgeMs: FRESHNESS_MS, maxFutureSkewMs: 60_000 },
  review: { minimumApprovals: 1, requiredReviewers: [REVIEWER_ID], requiredRoles: ['independent-verifier'], prohibitSelfApproval: true },
  ownership: { requiredOwnerId: OWNER_ID, requiredTaskId: TASK_ID, requiredBranch: BRANCH, allowedStatuses: ['active'] },
  mergeAuthorization: { authorizedActors: [OWNER_ACTOR], authorizedRoles: ['local-owner'], prohibitSelfAuthorization: true },
  requiredRuntimeVersions: { node: RUNTIME.node },
  requiredToolchainVersions: {},
  expectedConfigHashes: { ...configHashes },
  expectedLockfileHashes: { ...lockfileHashes },
});

const candidate = {
  candidateId: CANDIDATE_ID, repoId, branch: BRANCH,
  commitSha: CANDIDATE, treeHash: CANDIDATE_TREE, baseSha: BASE, targetTipSha: BASE,
  mergeTrainId: null, taskId: TASK_ID,
  configHashes: { ...configHashes }, lockfileHashes: { ...lockfileHashes },
  runtimeVersions: { ...RUNTIME }, toolchainVersions: {},
  ownership: { ownerId: OWNER_ID, taskId: TASK_ID, branch: BRANCH, status: 'active' },
  reviews: [{
    id: 'review-w811-independent-verifier-81035bf0',
    reviewerId: REVIEWER_ID, role: 'independent-verifier', state: 'approved',
    commitSha: CANDIDATE, at: NOW,
    kind: 'local-independent-verification',
    humanReview: false,
    basis: 'w811 independent arm64 reproduction of change-impact-planner-unit (50/50), both node --check, secret-scan (3018 files, 0 findings), purity static check (0 hits); plus Device B w810 x86_64 evidence and Lead-run Device B secret-scan at the exact candidate/tree. Not a human review, not a signature.',
  }],
  mergeAuthorization: {
    authorizationId: 'owner-auth-w811-device-b-change-impact-planner-81035bf0',
    actorId: OWNER_ACTOR, role: 'local-owner',
    commitSha: CANDIDATE, baseSha: BASE, policyId: POLICY_ID, policyVersion: 1,
    issuedAt: NOW, expiresAt: iso(NOW_MS + AUTH_TTL_MS),
    kind: 'synthetic-local-owner-authorization',
    note: 'Explicit local owner authorization supplied by the delegating Lead instructions for this local-only gate; not an external identity, not a signature.',
  },
  blockingFindings: [],
  knownOutOfPolicyFailures: [],
};

// ---------------------------------------------------------------------------
// 5. Deterministic gate evaluation with an explicit now.
// ---------------------------------------------------------------------------
const requirements = { now: NOW };
const decision = evaluateLocalCIMergeGate({ candidate, evidenceSet: [evidenceX86, evidenceArm], policy, requirements, now: NOW });

const evidenceValidation = {
  schema: 'w811.device-b-change-impact-gate.evidence-validation.v1',
  x86_64: x86Validation,
  arm64: armValidation,
};

writeFileSync(join(EV, 'policy.json'), JSON.stringify(policy, null, 2) + '\n');
writeFileSync(join(EV, 'candidate.json'), JSON.stringify(candidate, null, 2) + '\n');
writeFileSync(join(EV, 'requirements.json'), JSON.stringify(requirements, null, 2) + '\n');
writeFileSync(join(EV, 'evidence-x86_64.json'), JSON.stringify(evidenceX86, null, 2) + '\n');
writeFileSync(join(EV, 'evidence-arm64.json'), JSON.stringify(evidenceArm, null, 2) + '\n');
writeFileSync(join(EV, 'evidence-validation.json'), JSON.stringify(evidenceValidation, null, 2) + '\n');
writeFileSync(join(EV, 'gate-decision.json'), JSON.stringify(decision, null, 2) + '\n');

const digests = {
  schema: 'w811.device-b-change-impact-gate.digests.v1',
  generatedAt: new Date().toISOString(),
  candidate: { sha: CANDIDATE, tree: CANDIDATE_TREE, base: BASE, baseTree: BASE_TREE, branch: BRANCH, candidateId: CANDIDATE_ID },
  sourceFiles: {
    [SOURCE_REL]: { sha256: SOURCE_SHA256, lines: SOURCE_LINES, bytes: sourceAtCandidate.length },
    [TEST_REL]: { sha256: TEST_SHA256, lines: TEST_LINES, bytes: testAtCandidate.length },
  },
  bundle: { file: 'x86_64/device-b-change-impact.bundle', sha256: sha256Hex(readFileSync(join(x86Dir, 'device-b-change-impact.bundle'))) },
  bindings: {
    policyDigest: decision.policyDigest,
    candidateDigest: decision.candidateDigest,
    evidenceDigest: decision.evidenceDigest,
    bindingDigest: decision.bindingDigest,
  },
  evidence: {
    x86_64: { evidenceId: evidenceX86.evidenceId, digest: evidenceX86.digest, logDigest: evidenceX86.logDigest, artifactHashes: evidenceX86.artifactHashes },
    arm64: { evidenceId: evidenceArm.evidenceId, digest: evidenceArm.digest, logDigest: evidenceArm.logDigest, artifactHashes: evidenceArm.artifactHashes },
  },
  x86SecretScanSha256: x86SecretDigest,
  files: null,
};

const summary = {
  schema: 'w811.device-b-change-impact-gate.gate-evaluation.v1',
  evaluatedAt: decision.evaluatedAt,
  now: NOW,
  decision: decision.decision,
  allowed: decision.allowed,
  code: decision.code,
  findingCodes: decision.findingCodes,
  findings: decision.findings,
  acceptedEvidenceIds: decision.acceptedEvidenceIds,
  coverage: decision.coverage,
  binding: decision.binding,
  policyDigest: decision.policyDigest,
  candidateDigest: decision.candidateDigest,
  evidenceDigest: decision.evidenceDigest,
  bindingDigest: decision.bindingDigest,
  evidenceDigests: { x86_64: evidenceX86.digest, arm64: evidenceArm.digest },
  evidenceLogDigests: { x86_64: evidenceX86.logDigest, arm64: evidenceArm.logDigest },
  evidenceFacts: {
    x86_64: { deviceId: evidenceX86.deviceId, os: evidenceX86.os, node: RUNTIME.node, tests: 50, pass: 50, fail: 0, durationMs: x86TestParsed.durationMs, secretScannedFiles: Number(x86SecretMatch[1]), secretFindings: 0, startedAt: x86StartedAt, endedAt: x86EndedAt },
    arm64: { deviceId: evidenceArm.deviceId, os: evidenceArm.os, node: RUNTIME.node, tests: armUnitParsed.tests, pass: armUnitParsed.pass, fail: armUnitParsed.fail, durationMs: armUnitParsed.durationMs, secretScannedFiles: armSecret.scannedFiles, secretFindings: armSecret.findings, startedAt: armStartedAt, endedAt: armEndedAt },
  },
  x86TimestampBasis: {
    startedAt: x86StartedAt,
    endedAt: x86EndedAt,
    note: 'Device B original stdout has no explicit wall-clock start/end. startedAt is the actual Device B commit timestamp (w810 device-b-commit.txt commitDate; the unit/syntax runs completed before the commit). endedAt is END_UTC from the Lead-run Device B secret-scan raw output (the last x86 check; START_UTC 2026-12-25T22:36:02Z). This is a documented bracket of actual recorded anchors, not exact per-command wall-clock times. Node reports duration_ms 157.337594; the secret scan ran 22:36:02Z..22:36:04Z.',
  },
  policyScope: {
    requiredTests: policy.requiredTests,
    requiredSecurityChecks: policy.requiredSecurityChecks,
    requiredArchitectureChecks: policy.requiredArchitectureChecks,
    requiredArchitectures: policy.requiredArchitectures,
    requiredSuites: policy.requiredSuites,
    extraEvidenceChecksNotRequiredByPolicy: ['purity-static'],
    excludedFromPolicy: [
      'full L4 suite (not run; task instruction says no full L4)',
      'line-pin/static tests (not run; candidate adds two new files only, no existing tracked file changed)',
      'runtime/API wiring tests (module is a new pure standalone library, not imported by runtime code)',
      'package-wide test suites (not run; w810 and w811 ran only the new test file)',
    ],
  },
  notes: [
    'Policy coverage is per declared required checks only; the gate PASS is not a full-suite green claim.',
    'w810 Device B evidence covered change-impact-planner-unit (50/50), node --check both files and purity; Lead supplied the actual Device B secret-scan rerun at the exact candidate/tree 2026-12-25T22:36:02Z..22:36:04Z (3018 files, 0 findings, sha256 1e4d886f…).',
    'Reviews/authorization are explicit local synthetic records: reviewer w811-independent-verifier (modeled independent arm64 verification, not a human) and local owner actor local-owner-w811; not external identities, not signatures.',
    'Evidence digest proves self-consistency only (no hardware/device signature).',
  ],
};
writeFileSync(join(EV, 'gate-summary.json'), JSON.stringify(summary, null, 2) + '\n');

// Final file manifest after every gate artefact exists; digests.json itself is
// the one file not listed (it changes when this manifest is written).
const allHashes = walkHashes(EV);
delete allHashes['digests.json'];
digests.files = allHashes;
writeFileSync(join(EV, 'digests.json'), JSON.stringify(digests, null, 2) + '\n');

if (decision.decision !== 'pass') {
  console.error('GATE REJECT', JSON.stringify(decision.findingCodes), JSON.stringify(decision.findings.slice(0, 12), null, 2));
  process.exit(1);
}
console.log('GATE PASS', JSON.stringify({
  policyDigest: decision.policyDigest,
  candidateDigest: decision.candidateDigest,
  evidenceDigest: decision.evidenceDigest,
  bindingDigest: decision.bindingDigest,
  acceptedEvidenceIds: decision.acceptedEvidenceIds,
  coverage: decision.coverage,
  evidenceDigests: { x86_64: evidenceX86.digest, arm64: evidenceArm.digest },
  evidenceLogDigests: { x86_64: evidenceX86.logDigest, arm64: evidenceArm.logDigest },
}, null, 2));
