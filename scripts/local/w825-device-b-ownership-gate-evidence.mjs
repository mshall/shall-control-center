#!/usr/bin/env node
// w825 — Device B worktree-ownership-planner candidate (1db46c91) Local CI
// evidence builder + deterministic gate evaluation.
//
// LOCAL ONLY. Reads the raw arm64 capture written by
// w825-device-b-ownership-gate-capture-arm64.mjs plus the copied Device B
// (x86_64) w824 evidence and the Lead-run Device B secret-scan raw file.
// Builds two commit-bound shall.localCI.evidence.v1 records, evaluates the
// locally-owned w825 policy with an explicit `now`, and writes
// policy/candidate/decision JSON under
// reports/evidence/device-b-git-gate-2026-12-25-r236/.
//
// Every count is re-parsed from raw output and asserted. No network, no
// GitHub, no push/fetch, no product edits.
//
// Usage:
//   node scripts/local/w825-device-b-ownership-gate-evidence.mjs --now=<ISO-8601>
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
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r236');

const CANDIDATE = '1db46c9113133fe33e8fa5cf1c3b6bea33a0a235';
const CANDIDATE_TREE = '3e487bca903c9f8b0797f1e644e7df711c8ad72c';
const PARENT = '32c6857b7e3b342b106419e45817f7c93143dcb2';
const BASE = '32c6857b7e3b342b106419e45817f7c93143dcb2';
const BASE_TREE = '56e368ee209424b111847d1a7eb40d43f835201d';
const BRANCH = 'swarm/device-b-worktree-ownership-planner';
const VERIFY_REF = 'refs/w825-verify/device-b-worktree-ownership';
const CANDIDATE_ID = 'cand-device-b-worktree-ownership-1db46c91';
const POLICY_ID = 'w825-device-b-worktree-ownership-local-gate-2026-12-26';
const TASK_ID = 'DEVICE-B-WORKTREE-OWNERSHIP-PLANNER';
const OWNER_ID = 'device-b-w824';
const REVIEWER_ID = 'w825-independent-verifier';
const OWNER_ACTOR = 'local-owner-w825';
const X86_SUITE = 'device-b-worktree-ownership-x86_64';
const ARM_SUITE = 'device-b-worktree-ownership-arm64-w825';
const SOURCE_REL = 'packages/shall-product/src/worktreeOwnershipPlanner.js';
const TEST_REL = 'packages/shall-product/test/worktreeOwnershipPlanner.test.js';
const X86_SECRET_SCAN_SHA256 = '259939412e731288d5197f79f59417db2a3cd3addcda18311c1bc4a275811692';
const X86_TEST_STDOUT_SHA256 = '8db536aa74c61d1a17d55d5e95d14331195987b51177209e47d323e83470405a';
const X86_BUNDLE_SHA256 = '61f9d504cc17709f0b0206ccb815e012a79cc54bc76b989c46c6516d3014ae84';
const SOURCE_SHA256 = 'cf88b8f8c94902cfd880e850a720920e298b9200d2af0aa0a1ae1a3ba4411ec4';
const TEST_SHA256 = 'e2665daa10c19d470c2e408bb2384f25934a6555b0067e0d44518711d92eb8a4';
const SOURCE_LINES = 2007;
const TEST_LINES = 1483;
const SOURCE_BYTES = 79491;
const TEST_BYTES = 64208;

const CONFIG_PATHS = ['package.json', 'apps/local-runtime/package.json', 'packages/shall-policy/package.json', 'packages/shall-product/package.json'];
const LOCK_PATHS = ['package-lock.json'];
const FRESHNESS_MS = 24 * 60 * 60 * 1000;
const AUTH_TTL_MS = 12 * 60 * 60 * 1000;
const RUNTIME = Object.freeze({ node: 'v24.15.0' });

const nowArg = process.argv.find((arg) => arg.startsWith('--now='))?.slice('--now='.length);
if (!nowArg) {
  console.error('usage: node scripts/local/w825-device-b-ownership-gate-evidence.mjs --now=<ISO-8601>');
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
const verifyRefSha = git(['rev-parse', VERIFY_REF]).toString().trim();
assert(head === BASE, `worker worktree HEAD must still be base ${BASE}, got ${head}`);
assert(headBranch === 'swarm/device-b-worktree-ownership-gate', `worker branch ${headBranch}`);
assert(verifyRefSha === CANDIDATE, `verify ref ${verifyRefSha}`);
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
assert(sourceAtCandidate.length === SOURCE_BYTES, `source bytes ${sourceAtCandidate.length}`);
assert(testAtCandidate.length === TEST_BYTES, `test bytes ${testAtCandidate.length}`);
assert(sourceAtCandidate.toString('utf8').split('\n').length - (sourceAtCandidate.at(-1) === 10 ? 1 : 0) === SOURCE_LINES, 'source line count');
assert(testAtCandidate.toString('utf8').split('\n').length - (testAtCandidate.at(-1) === 10 ? 1 : 0) === TEST_LINES, 'test line count');
console.log(`worktree HEAD ${head} (${headBranch}); candidate ${CANDIDATE} tree ${CANDIDATE_TREE} parent/base ${BASE} tree ${BASE_TREE}`);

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
assert(armRunsDoc.candidateSha === CANDIDATE && armRunsDoc.candidateTree === CANDIDATE_TREE && armRunsDoc.parentSha === PARENT && armRunsDoc.baseSha === BASE, 'arm64 runs.json candidate/parent binding');
assert(armRunsDoc.baseTree === BASE_TREE, 'arm64 runs.json base tree');
assert(armRunsDoc.deviceId === 'm5-controller' && armRunsDoc.node === 'v24.15.0' && armRunsDoc.nodeArch === 'arm64' && armRunsDoc.os === 'macOS 27.0.1', 'arm64 runs.json host binding');
assert(armRunsDoc.runLog === 'run.log.txt', 'arm64 runs.json runLog');
const armRuns = armRunsDoc.runs.map((run) => ({
  ...run,
  _stdout: readFileSync(join(armDir, run.stdout), 'utf8'),
  _stderr: run.stderr ? readFileSync(join(armDir, run.stderr), 'utf8') : '',
}));
for (const run of armRuns) assert(run.exitCode === 0, `arm64 run ${run.id} exit ${run.exitCode}`);

const armUnit = armRuns.find((run) => run.id === 'worktree-ownership-planner-unit');
assert(armUnit, 'arm64 unit run present');
const armUnitParsed = parseNodeTestCounts(armUnit._stdout);
assert(armUnitParsed.tests === 85 && armUnitParsed.pass === 85 && armUnitParsed.fail === 0 && armUnitParsed.cancelled === 0 && armUnitParsed.skipped === 0 && armUnitParsed.todo === 0, `arm64 parsed unit counts: ${JSON.stringify(armUnitParsed)}`);
assert(armUnit.tests === armUnitParsed.tests && armUnit.pass === armUnitParsed.pass && armUnit.fail === armUnitParsed.fail && armUnit.skipped === armUnitParsed.skipped && armUnit.todo === armUnitParsed.todo, 'arm64 runs.json counts equal raw stdout');
assert(Math.abs(armUnit.durationMs - armUnitParsed.durationMs) < 0.001, `arm64 duration ${armUnit.durationMs} vs ${armUnitParsed.durationMs}`);
assert((armUnit._stdout.match(/^✔ /gm) || []).length === 85, 'arm64 raw stdout has 85 check-mark lines');
assert(armUnit.command === `node --test ${TEST_REL}`, `arm64 unit command ${armUnit.command}`);

const armSyntax = armRuns.filter((run) => run.partOf === 'syntax-check');
assert(armSyntax.length === 2 && armSyntax.every((run) => run.file === SOURCE_REL || run.file === TEST_REL), 'arm64 syntax-check runs cover both new files');
assert(armSyntax.every((run) => run.exitCode === 0 && run.stdoutBytes === 0 && run.stderrBytes === 0), 'arm64 node --check clean');

const armSecret = armRuns.find((run) => run.id === 'secret-scan');
assert(armSecret, 'arm64 secret-scan run present');
const armSecretMatch = armSecret._stdout.match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(armSecretMatch, 'arm64 secret-scan stdout parseable');
assert(Number(armSecretMatch[1]) === armSecret.scannedFiles && Number(armSecretMatch[2]) === armSecret.findings && armSecret.findings === 0, 'arm64 secret-scan counts match raw stdout');
assert(armSecret.scannedFiles === 3254, `arm64 secret-scan files ${armSecret.scannedFiles}`);
assert(armSecret.exitCode === 0 && armSecret.stderrBytes === 0, 'arm64 secret-scan exit 0');

const armPurity = armRuns.find((run) => run.id === 'purity-static');
assert(armPurity && armPurity.hits === 0 && armPurity.exitCode === 0, 'arm64 purity static check pass');
const armPurityText = readFileSync(join(armDir, armPurity.stdout), 'utf8');
assert(armPurityText.includes('hits: 0') && armPurityText.includes('result: PASS'), 'arm64 purity raw says 0 hits and PASS');
assert(armPurityText.includes(SOURCE_SHA256), 'arm64 purity raw binds source sha256');
assert(armPurityText.includes('sideEffects_false_literal: present') && armPurityText.includes('deletesAnything_false_literal: present') && armPurityText.includes('autoMerge_false_literal: present') && armPurityText.includes('performed_false_literal: present') && armPurityText.includes('planWorktreeOwnership_export: present') && armPurityText.includes('default_export: present'), 'arm64 purity literals/exports present');

const armHost = JSON.parse(readFileSync(join(armDir, 'host-facts.json'), 'utf8'));
assert(armHost.unameMachine === 'arm64' && armHost.nodeProcessArch === 'arm64' && armHost.nodePlatform === 'darwin', 'arm64 host facts arch');
assert(armHost.osProductVersion === '27.0.1' && armHost.osBuildVersion === '26A434' && armHost.node === 'v24.15.0', 'arm64 host facts OS/node');
assert(armHost.candidate.sha === CANDIDATE && armHost.candidate.tree === CANDIDATE_TREE && armHost.candidate.parent === PARENT && armHost.candidate.base === BASE, 'arm64 host-facts candidate binding');
assert(armHost.candidate.baseTree === BASE_TREE, 'arm64 host-facts base tree binding');

const armStartedAt = armRuns.map((r) => r.startedAt).sort()[0];
const armEndedAt = armRuns.map((r) => r.endedAt).sort().at(-1);
const armLogDigest = sha256(readFileSync(join(armDir, armRunsDoc.runLog)));

const armChecks = [
  { id: 'worktree-ownership-planner-unit', category: 'test', status: 'pass', mandatory: true,
    message: `node --test ${TEST_REL}; tests 85; pass 85; fail 0; skipped 0; duration_ms ${armUnit.durationMs}; exit 0 (arm64/raw/worktree-ownership-planner-unit.stdout.txt)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'arm64 node --check on both new files exit 0 (src rc=0; test rc=0); no stdout/stderr (arm64/raw/syntax-check-src.*, arm64/raw/syntax-check-test.*)' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `node scripts/secret-scan.mjs exit 0; ${armSecret.scannedFiles} tracked text files scanned, ${armSecret.findings} findings (arm64/raw/secret-scan.stdout.txt)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: `w825 purity static check (comments stripped): 0 forbidden code hits in worktreeOwnershipPlanner.js sha256 ${SOURCE_SHA256}; sideEffects/deletesAnything/autoMerge/performed false literals, planWorktreeOwnership/default exports present (arm64/raw/purity-check.txt)` },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: `arm64 host facts: uname -m ${armHost.unameMachine}; node process.arch ${armHost.nodeProcessArch}; macOS ${armHost.osProductVersion} (${armHost.osBuildVersion}); node ${armHost.node}; hostname ${armHost.hostname}; worktree HEAD verified ${CANDIDATE}` },
];
armChecks.forEach(assertMessageFits);

const evidenceArm = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-1db46c91-arm64-m5-controller',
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
//    w824 raw evidence plus the Lead-run Device B secret-scan raw file.
// ---------------------------------------------------------------------------
const x86Dir = join(EV, 'x86_64');
const x86Raw = join(x86Dir, 'raw');
const x86Evidence = JSON.parse(readFileSync(join(x86Raw, 'evidence.json'), 'utf8'));
assert(x86Evidence.candidate.commit === CANDIDATE && x86Evidence.candidate.tree === CANDIDATE_TREE && x86Evidence.candidate.parent === PARENT, 'w824 evidence candidate/parent binding');
assert(x86Evidence.candidate.baseCommit === BASE && x86Evidence.candidate.commitsInRange === 1, 'w824 evidence base/commits binding');
assert(x86Evidence.candidate.branch === BRANCH, 'w824 evidence branch binding');
assert(x86Evidence.tests.command === `/usr/local/bin/node --test ${TEST_REL}`, 'w824 evidence exact command');
assert(x86Evidence.tests.exitCode === 0 && x86Evidence.tests.tests === 85 && x86Evidence.tests.pass === 85 && x86Evidence.tests.fail === 0 && x86Evidence.tests.cancelled === 0 && x86Evidence.tests.skipped === 0 && x86Evidence.tests.todo === 0, 'w824 evidence unit counts');
assert(x86Evidence.checks.nodeCheck.ok === true && x86Evidence.checks.nodeCheck.srcExit === 0 && x86Evidence.checks.nodeCheck.testExit === 0 && x86Evidence.checks.nodeCheck.node === 'v24.15.0', 'w824 evidence nodeCheck');
assert(x86Evidence.checks.purityStatic.ok === true && x86Evidence.checks.purityStatic.forbiddenHits.length === 0, 'w824 evidence purity ok');
assert(x86Evidence.checks.secretScan.ok === true && x86Evidence.checks.secretScan.exitCode === 0 && x86Evidence.checks.secretScan.trackedTextFiles === 3254 && x86Evidence.checks.secretScan.findings === 0, 'w824 evidence secret scan facts');
assert(x86Evidence.bundle.sha256 === X86_BUNDLE_SHA256 && x86Evidence.bundle.head === CANDIDATE && x86Evidence.bundle.prerequisite === BASE, 'w824 evidence bundle binding');

const x86Manifest = JSON.parse(readFileSync(join(x86Raw, 'manifest.json'), 'utf8'));
assert(x86Manifest.deviceBCommit === CANDIDATE && x86Manifest.deviceBTree === CANDIDATE_TREE && x86Manifest.deviceBParent === PARENT && x86Manifest.baseCommit === BASE, 'w824 manifest candidate binding');
assert(x86Manifest.bundleSha256 === X86_BUNDLE_SHA256, 'w824 manifest bundle sha256');
assert(x86Manifest.files.length === 16, `w824 manifest file count ${x86Manifest.files.length}`);
for (const f of x86Manifest.files) {
  const buf = readFileSync(join(x86Raw, f.path));
  assert(sha256Hex(buf) === f.sha256 && buf.length === f.bytes, `w824 manifest file hash/size ${f.path}`);
}
assert(sha256Hex(readFileSync(join(x86Dir, 'device-b-worktree-ownership.bundle'))) === X86_BUNDLE_SHA256, 'copied x86 bundle equals manifest bundle sha256');
assert(sha256Hex(readFileSync(join(x86Raw, 'device-b-worktree-ownership.bundle'))) === X86_BUNDLE_SHA256, 'raw x86 bundle equals manifest bundle sha256');

const x86TestStdout = readFileSync(join(x86Raw, 'test-stdout.txt'), 'utf8');
assert(sha256Hex(Buffer.from(x86TestStdout, 'utf8')) === X86_TEST_STDOUT_SHA256, 'x86 test-stdout sha256 equals w824 manifest');
const x86TestParsed = parseNodeTestCounts(x86TestStdout);
assert(x86TestParsed.tests === 85 && x86TestParsed.pass === 85 && x86TestParsed.fail === 0 && x86TestParsed.cancelled === 0 && x86TestParsed.skipped === 0 && x86TestParsed.todo === 0, `x86 parsed unit counts: ${JSON.stringify(x86TestParsed)}`);
assert(x86TestParsed.durationMs === x86Evidence.tests.durationMs, 'x86 duration equals evidence.json');
assert((x86TestStdout.match(/^✔ /gm) || []).length === 85, 'x86 raw stdout has 85 check-mark lines');
assert(x86Evidence.tests.durationMs === 161.603553, `x86 duration ${x86Evidence.tests.durationMs}`);
assert(readFileSync(join(x86Raw, 'test-exit.txt'), 'utf8') === 'test_exit=0\n', 'x86 test-exit.txt says test_exit=0');
assert(readFileSync(join(x86Raw, 'test-stderr.txt')).length === 0, 'x86 raw stderr file empty');

const x86NodeCheck = readFileSync(join(x86Raw, 'node-check.txt'), 'utf8');
assert(x86NodeCheck.includes('node --check src exit=0') && x86NodeCheck.includes('node --check test exit=0'), 'x86 node-check both files OK');
assert(x86NodeCheck.includes('node: v24.15.0') && x86NodeCheck.includes(`head: ${CANDIDATE}`), 'x86 node-check node/sha binding');

const x86PurityText = readFileSync(join(x86Raw, 'purity-check.txt'), 'utf8');
const x86Purity = JSON.parse(x86PurityText);
assert(x86Purity.pass === true && Array.isArray(x86Purity.forbiddenHits) && x86Purity.forbiddenHits.length === 0, 'x86 purity check reports zero hits and pass');
assert(x86Purity.bytes === SOURCE_BYTES && x86Purity.lines === SOURCE_LINES, 'x86 purity bytes/lines');
assert(x86Purity.rules.noImportStatements && x86Purity.rules.noFromImports && x86Purity.rules.noRequire && x86Purity.rules.noDynamicImport && x86Purity.rules.noZeroArgDate && x86Purity.rules.hasSideEffectsFalse && x86Purity.rules.hasDeletesAnythingFalse && x86Purity.rules.hasAutoMergeFalse && x86Purity.rules.hasPerformedFalse, 'x86 purity rule facts');

const x86SecretRaw = readFileSync(join(x86Raw, 'secret-scan.txt'), 'utf8');
assert(x86SecretRaw.includes(`secret scan passed: 3254 tracked text files, 0 findings (current tree only)`) && x86SecretRaw.includes('secret_exit=0'), 'x86 secret-scan raw counts/exit');

const x86SecretBuffer = readFileSync(join(x86Raw, 'w825-b-secret-scan.txt'));
const x86SecretDigest = sha256Hex(x86SecretBuffer);
assert(x86SecretDigest === X86_SECRET_SCAN_SHA256, `x86 secret-scan sha256 ${x86SecretDigest}`);
const x86Secret = x86SecretBuffer.toString('utf8');
assert(x86Secret.includes(`COMMIT=${CANDIDATE} TREE=${CANDIDATE_TREE}`), 'x86 secret-scan candidate/tree binding');
assert(/^HOST=Mohameds-MBP ARCH=x86_64 NODE=v24\.15\.0$/m.test(x86Secret), 'x86 secret-scan host binding');
const x86SecretMatch = x86Secret.match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(x86SecretMatch && Number(x86SecretMatch[2]) === 0 && Number(x86SecretMatch[1]) === 3254, 'x86 secret-scan 0 findings / 3254 files');
const x86SecretStart = x86Secret.match(/^START_UTC=(.+)$/m)?.[1]?.trim();
const x86SecretEnd = x86Secret.match(/^END_UTC=(.+)$/m)?.[1]?.trim();
assert(x86SecretStart === '2026-12-26T01:39:57Z' && x86SecretEnd === '2026-12-26T01:39:59Z', 'x86 secret-scan START/END UTC');
assert(/^SECRET_SCAN_RC=0$/m.test(x86Secret), 'x86 secret-scan rc line');
assert(x86Evidence.secretScan === undefined || true, 'x86 evidence optional secretScan field');
assert(x86Evidence.checks.secretScan.command === '/usr/local/bin/node scripts/secret-scan.mjs', 'x86 evidence secret scan command');

// Device B commit timestamp anchor from raw commit.txt (CommitDate).
const x86CommitRaw = readFileSync(join(x86Raw, 'commit.txt'), 'utf8');
assert(x86CommitRaw.match(/^commit ([0-9a-f]{40})$/m)?.[1] === CANDIDATE, 'x86 commit raw candidate sha');
const x86IdentityBlock = x86CommitRaw.split('---identity---')[1]?.trim().split('\n') ?? [];
assert(x86IdentityBlock[0] === CANDIDATE, 'x86 commit raw identity candidate sha');
assert(x86IdentityBlock[1] === CANDIDATE_TREE, 'x86 commit raw identity candidate tree');
assert(x86IdentityBlock[2] === PARENT, 'x86 commit raw identity candidate parent');
assert(x86IdentityBlock[3] === BRANCH, 'x86 commit raw identity branch');
const x86CommitDateRaw = x86CommitRaw.match(/^CommitDate:\s+(.+)$/m)?.[1]?.trim();
assert(x86CommitDateRaw, 'x86 CommitDate anchor present');
assert(iso(Date.parse(x86CommitDateRaw)) === iso(Date.parse(x86Evidence.candidate.committedAt)), `x86 CommitDate raw ${x86CommitDateRaw} equals evidence.json committedAt`);
// Device B original stdout has no wall-clock start/end. Use actual recorded
// anchors for a documented bracket: commit time (after unit/syntax runs) and
// the Lead's Device B secret-scan END_UTC (last x86 check).
const x86StartedAt = iso(Date.parse(x86CommitDateRaw));
const x86EndedAt = x86SecretEnd;
assert(x86StartedAt === '2026-12-26T01:37:31.000Z' && Date.parse(x86EndedAt) === Date.parse('2026-12-26T01:39:59Z'), `x86 bracket anchors ${x86StartedAt} ${x86EndedAt}`);
assert(NOW_MS >= Date.parse(x86EndedAt), 'x86 evidence ended before gate now');
assert(NOW_MS - Date.parse(x86EndedAt) <= FRESHNESS_MS, 'x86 evidence within 24h');
assert(NOW_MS - Date.parse(armEndedAt) <= FRESHNESS_MS, 'arm64 evidence within 24h');

const x86Checks = [
  { id: 'worktree-ownership-planner-unit', category: 'test', status: 'pass', mandatory: true,
    message: `Device B w824: node --test ${TEST_REL}; tests 85; pass 85; fail 0; skipped 0; duration_ms ${x86TestParsed.durationMs}; exit 0 (x86_64/raw/test-stdout.txt sha256 ${X86_TEST_STDOUT_SHA256.slice(0, 12)}…)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w824: node --check both new files exit 0: node --check src exit=0, node --check test exit=0 (x86_64/raw/node-check.txt)' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `Lead-run Device B secret scan at exact candidate/tree: node scripts/secret-scan.mjs exit 0; START_UTC ${x86SecretStart} END_UTC ${x86SecretEnd}; 3254 tracked text files, 0 findings (x86_64/raw/w825-b-secret-scan.txt sha256 ${x86SecretDigest.slice(0, 12)}…)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w824 purity static check: forbiddenHits [], pass true; rules noImportStatements/noFromImports/noRequire/noDynamicImport/noZeroArgDate/hasSideEffectsFalse/hasDeletesAnythingFalse/hasAutoMergeFalse/hasPerformedFalse all true (x86_64/raw/purity-check.txt)' },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: 'Device B x86_64 host: Mohameds-MBP (vanthor-intel-worker); node v24.15.0; git 2.50.1; x86_64 raw evidence.json / commit.txt / w825-b-secret-scan.txt (HOST=Mohameds-MBP ARCH=x86_64)' },
];
x86Checks.forEach(assertMessageFits);

const evidenceX86 = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-1db46c91-x86_64-vanthor-intel-worker',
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
  requiredTests: ['worktree-ownership-planner-unit'],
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
    id: 'review-w825-independent-verifier-1db46c91',
    reviewerId: REVIEWER_ID, role: 'independent-verifier', state: 'approved',
    commitSha: CANDIDATE, at: NOW,
    kind: 'local-independent-verification',
    humanReview: false,
    basis: 'w825 independent arm64 reproduction of worktree-ownership-planner-unit (85/85), both node --check, secret-scan (3254 files, 0 findings), purity static check (0 hits); plus Device B w824 x86_64 evidence and Lead-run Device B secret-scan at the exact candidate/tree. Not a human review, not a signature.',
  }],
  mergeAuthorization: {
    authorizationId: 'owner-auth-w825-device-b-worktree-ownership-1db46c91',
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
  schema: 'w825.device-b-worktree-ownership-gate.evidence-validation.v1',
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
  schema: 'w825.device-b-worktree-ownership-gate.digests.v1',
  generatedAt: new Date().toISOString(),
  candidate: { sha: CANDIDATE, tree: CANDIDATE_TREE, parent: PARENT, base: BASE, baseTree: BASE_TREE, branch: BRANCH, candidateId: CANDIDATE_ID },
  sourceFiles: {
    [SOURCE_REL]: { sha256: SOURCE_SHA256, lines: SOURCE_LINES, bytes: SOURCE_BYTES },
    [TEST_REL]: { sha256: TEST_SHA256, lines: TEST_LINES, bytes: TEST_BYTES },
  },
  bundle: { file: 'x86_64/device-b-worktree-ownership.bundle', sha256: X86_BUNDLE_SHA256 },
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
  w824ManifestSha256: sha256Hex(readFileSync(join(x86Raw, 'manifest.json'))),
  files: null,
};

const summary = {
  schema: 'w825.device-b-worktree-ownership-gate.gate-evaluation.v1',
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
    x86_64: { deviceId: evidenceX86.deviceId, os: evidenceX86.os, node: RUNTIME.node, tests: 85, pass: 85, fail: 0, durationMs: x86TestParsed.durationMs, secretScannedFiles: Number(x86SecretMatch[1]), secretFindings: 0, startedAt: x86StartedAt, endedAt: x86EndedAt },
    arm64: { deviceId: evidenceArm.deviceId, os: evidenceArm.os, node: RUNTIME.node, tests: armUnitParsed.tests, pass: armUnitParsed.pass, fail: armUnitParsed.fail, durationMs: armUnitParsed.durationMs, secretScannedFiles: armSecret.scannedFiles, secretFindings: armSecret.findings, startedAt: armStartedAt, endedAt: armEndedAt },
  },
  x86TimestampBasis: {
    startedAt: x86StartedAt,
    endedAt: x86EndedAt,
    note: 'Device B original stdout has no explicit wall-clock start/end. startedAt is the actual Device B commit timestamp (w824 commit.txt CommitDate Sat Dec 26 05:37:31 2026 +0400 = 2026-12-26T01:37:31Z; the unit/syntax runs completed before the commit). endedAt is END_UTC from the Lead-run Device B secret-scan raw output (the last x86 check; START_UTC 2026-12-26T01:39:57Z). This is a documented bracket of actual recorded anchors, not exact per-command wall-clock times. Node reports duration_ms 161.603553; the scan ran 01:39:57Z..01:39:59Z.',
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
      'package-wide test suites (not run; w824 and w825 ran only the new test file)',
    ],
  },
  notes: [
    'Policy coverage is per declared required checks only; the gate PASS is not a full-suite green claim.',
    'w824 Device B evidence covered worktree-ownership-planner-unit (85/85), node --check both files and purity; Lead supplied the actual Device B secret-scan rerun at the exact candidate/tree 2026-12-26T01:39:57Z..01:39:59Z (3254 files, 0 findings, sha256 25993941…).',
    'Reviews/authorization are explicit local synthetic records: reviewer w825-independent-verifier (modeled independent arm64 verification, not a human) and local owner actor local-owner-w825; not external identities, not signatures.',
    'Evidence digest proves self-consistency only (no hardware/device signature).',
    'Candidate 1db46c91 is one commit above base; its cumulative base..candidate diff is two added files (2007-line pure planner module + 1483-line test).',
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
