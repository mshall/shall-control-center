#!/usr/bin/env node
// w816 — Device B ci-cache-policy candidate (b294191a, gate-fixed) Local CI
// evidence builder + deterministic gate evaluation.
//
// LOCAL ONLY. Reads the raw arm64 capture written by
// w816-device-b-cache-gate-capture-arm64.mjs plus the copied Device B
// (x86_64) w814 evidence and the Lead-run Device B secret-scan raw file.
// Builds two commit-bound shall.localCI.evidence.v1 records, evaluates the
// locally-owned w816 policy with an explicit `now`, and writes
// policy/candidate/decision JSON under
// reports/evidence/device-b-git-gate-2026-12-25-r234/.
//
// Every count is re-parsed from raw output and asserted. No network, no
// GitHub, no push/fetch, no product edits.
//
// Usage:
//   node scripts/local/w816-device-b-cache-gate-evidence.mjs --now=<ISO-8601>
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
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r234');

const CANDIDATE = 'b294191a4555944f57e6d35d3b4af67ae066b571';
const CANDIDATE_TREE = '023d434538984d0fcecf00c1648586c6d509f1d0';
const PARENT = '788633a252c7267647997dde94e6c408f84180e1';
const BASE = '45f42ad8ba80e03b0d4d9aa3fa47806c3870e4d9';
const BASE_TREE = '8956a17913f68f66045ae4f27c773a64f442fb5c';
const BRANCH = 'swarm/device-b-ci-cache-policy';
const CANDIDATE_ID = 'cand-device-b-ci-cache-policy-b294191a';
const POLICY_ID = 'w816-device-b-ci-cache-policy-local-gate-2026-12-26';
const TASK_ID = 'DEVICE-B-CI-CACHE-POLICY';
const OWNER_ID = 'device-b-w814';
const REVIEWER_ID = 'w816-independent-verifier';
const OWNER_ACTOR = 'local-owner-w816';
const X86_SUITE = 'device-b-ci-cache-policy-x86_64';
const ARM_SUITE = 'device-b-ci-cache-policy-arm64-w816';
const SOURCE_REL = 'packages/shall-product/src/ciCachePolicy.js';
const TEST_REL = 'packages/shall-product/test/ciCachePolicy.test.js';
const X86_SECRET_SCAN_SHA256 = 'a9c8f5b41ca67bd6cbd9dce1756f11604cc645527e3c6173dd936cf7e86a549b';
const X86_TEST_STDOUT_SHA256 = '4ac747f80a02575bcb93a98c6f25c69eae2fe389e3a8fddc758da3bf774f1e9f';
const SOURCE_SHA256 = 'bbde58e7473f89b05f52dd391240e30b117b43818aac5a5033e159350de37a91';
const TEST_SHA256 = '25358ce02d685b1023b5ea80fd9096dc60a7ad30ffd19d76b8742bf5d4d62a87';
const SOURCE_LINES = 1319;
const TEST_LINES = 1175;

const CONFIG_PATHS = ['package.json', 'apps/local-runtime/package.json', 'packages/shall-policy/package.json', 'packages/shall-product/package.json'];
const LOCK_PATHS = ['package-lock.json'];
const FRESHNESS_MS = 24 * 60 * 60 * 1000;
const AUTH_TTL_MS = 12 * 60 * 60 * 1000;
const RUNTIME = Object.freeze({ node: 'v24.15.0' });

const nowArg = process.argv.find((arg) => arg.startsWith('--now='))?.slice('--now='.length);
if (!nowArg) {
  console.error('usage: node scripts/local/w816-device-b-cache-gate-evidence.mjs --now=<ISO-8601>');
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
const candGrandparent = git(['rev-parse', `${CANDIDATE}^^`]).toString().trim();
const baseTree = git(['rev-parse', `${BASE}^{tree}`]).toString().trim();
assert(candTree === CANDIDATE_TREE, `candidate tree ${candTree}`);
assert(candParent === PARENT, `candidate parent ${candParent}`);
assert(candGrandparent === BASE, `candidate grandparent ${candGrandparent}`);
assert(baseTree === BASE_TREE, `base tree ${baseTree}`);
assert(git(['rev-parse', `${CANDIDATE}^{commit}`]).toString().trim() === CANDIDATE, 'candidate resolves to commit');
assert(git(['rev-list', '--count', `${BASE}..${CANDIDATE}`]).toString().trim() === '2', 'candidate is exactly two commits above base (788633a2 then b294191a)');
assert(git(['rev-parse', `${PARENT}^`]).toString().trim() === BASE, 'gate-fix parent 788633a2 is one commit above base');
const changed = git(['diff', '--name-status', BASE, CANDIDATE]).toString().trim().split('\n').filter(Boolean).sort();
assert(changed.length === 2 && changed[0] === `A\t${SOURCE_REL}` && changed[1] === `A\t${TEST_REL}`, `unexpected candidate diff: ${JSON.stringify(changed)}`);
const sourceAtCandidate = git(['show', `${CANDIDATE}:${SOURCE_REL}`]);
const testAtCandidate = git(['show', `${CANDIDATE}:${TEST_REL}`]);
assert(sha256Hex(sourceAtCandidate) === SOURCE_SHA256, 'candidate source sha256');
assert(sha256Hex(testAtCandidate) === TEST_SHA256, 'candidate test sha256');
assert(sourceAtCandidate.toString('utf8').split('\n').length - (sourceAtCandidate.at(-1) === 10 ? 1 : 0) === SOURCE_LINES, 'source line count');
assert(testAtCandidate.toString('utf8').split('\n').length - (testAtCandidate.at(-1) === 10 ? 1 : 0) === TEST_LINES, 'test line count');
console.log(`worktree HEAD ${head} (${headBranch}); candidate ${CANDIDATE} tree ${CANDIDATE_TREE} parent ${PARENT} grandparent ${BASE}`);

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
assert(armRunsDoc.deviceId === 'm5-controller' && armRunsDoc.node === 'v24.15.0' && armRunsDoc.nodeArch === 'arm64' && armRunsDoc.os === 'macOS 27.0.1', 'arm64 runs.json host binding');
const armRuns = armRunsDoc.runs.map((run) => ({
  ...run,
  _stdout: readFileSync(join(armDir, run.stdout), 'utf8'),
  _stderr: run.stderr ? readFileSync(join(armDir, run.stderr), 'utf8') : '',
}));
for (const run of armRuns) assert(run.exitCode === 0, `arm64 run ${run.id} exit ${run.exitCode}`);

const armUnit = armRuns.find((run) => run.id === 'ci-cache-policy-unit');
assert(armUnit, 'arm64 unit run present');
const armUnitParsed = parseNodeTestCounts(armUnit._stdout);
assert(armUnitParsed.tests === 106 && armUnitParsed.pass === 106 && armUnitParsed.fail === 0 && armUnitParsed.cancelled === 0 && armUnitParsed.skipped === 0 && armUnitParsed.todo === 0, `arm64 parsed unit counts: ${JSON.stringify(armUnitParsed)}`);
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
assert(armSecret.scannedFiles === 3081, `arm64 secret-scan files ${armSecret.scannedFiles}`);
assert(armSecret.exitCode === 0 && armSecret.stderrBytes === 0, 'arm64 secret-scan exit 0');

const armPurity = armRuns.find((run) => run.id === 'purity-static');
assert(armPurity && armPurity.hits === 0 && armPurity.exitCode === 0, 'arm64 purity static check pass');
assert(readFileSync(join(armDir, armPurity.stdout), 'utf8').includes('hits: 0'), 'arm64 purity raw says 0 hits');

const armHost = JSON.parse(readFileSync(join(armDir, 'host-facts.json'), 'utf8'));
assert(armHost.unameMachine === 'arm64' && armHost.nodeProcessArch === 'arm64' && armHost.nodePlatform === 'darwin', 'arm64 host facts arch');
assert(armHost.osProductVersion === '27.0.1' && armHost.osBuildVersion === '26A434' && armHost.node === 'v24.15.0', 'arm64 host facts OS/node');
assert(armHost.candidate.sha === CANDIDATE && armHost.candidate.tree === CANDIDATE_TREE && armHost.candidate.parent === PARENT && armHost.candidate.grandparent === BASE, 'arm64 host-facts candidate binding');
assert(armHost.candidate.baseTree === BASE_TREE, 'arm64 host-facts base tree binding');

const armStartedAt = armRuns.map((r) => r.startedAt).sort()[0];
const armEndedAt = armRuns.map((r) => r.endedAt).sort().at(-1);
const armLogDigest = sha256(readFileSync(join(armDir, 'run.log')));

const armChecks = [
  { id: 'ci-cache-policy-unit', category: 'test', status: 'pass', mandatory: true,
    message: `node --test ${TEST_REL}; tests 106; pass 106; fail 0; skipped 0; duration_ms ${armUnit.durationMs}; exit 0 (arm64/raw/ci-cache-policy-unit.stdout.txt)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'arm64 node --check on both new files exit 0 (src rc=0; test rc=0); no stdout/stderr (arm64/raw/syntax-check-src.*, arm64/raw/syntax-check-test.*)' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `node scripts/secret-scan.mjs exit 0; ${armSecret.scannedFiles} tracked text files scanned, ${armSecret.findings} findings (arm64/raw/secret-scan.stdout.txt)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: `w816 purity static check (comments stripped): 0 forbidden code hits in ciCachePolicy.js sha256 ${SOURCE_SHA256}; sideEffects:false, planCICache/deriveCICacheKey/default exports present (arm64/raw/purity-check.txt)` },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: `arm64 host facts: uname -m ${armHost.unameMachine}; node process.arch ${armHost.nodeProcessArch}; macOS ${armHost.osProductVersion} (${armHost.osBuildVersion}); node ${armHost.node}; hostname ${armHost.hostname}; worktree HEAD verified ${CANDIDATE}` },
];
armChecks.forEach(assertMessageFits);

const evidenceArm = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-b294191a-arm64-m5-controller',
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
//    w814 raw evidence plus the Lead-run Device B secret-scan raw file.
// ---------------------------------------------------------------------------
const x86Dir = join(EV, 'x86_64');
const x86Raw = join(x86Dir, 'raw');
const x86Evidence = JSON.parse(readFileSync(join(x86Raw, 'evidence.json'), 'utf8'));
assert(x86Evidence.commit.sha === CANDIDATE && x86Evidence.commit.tree === CANDIDATE_TREE && x86Evidence.commit.parent === PARENT, 'w814 evidence candidate/parent binding');
assert(x86Evidence.base.commit === BASE && x86Evidence.base.tree === BASE_TREE, 'w814 evidence base binding');
assert(x86Evidence.deviceB.node === '/usr/local/bin/node v24.15.0' && x86Evidence.deviceB.os.includes('x86_64') && x86Evidence.deviceB.host === 'Mohameds-MBP', 'w814 evidence device facts');
assert(x86Evidence.deviceB.sshAlias === 'vanthor-intel-worker', 'w814 evidence ssh alias');
assert(x86Evidence.deviceB.branch === BRANCH && x86Evidence.deviceB.headAfterCommit === CANDIDATE, 'w814 evidence branch/head binding');

const x86Manifest = JSON.parse(readFileSync(join(x86Raw, 'manifest.json'), 'utf8'));
assert(x86Manifest.deviceBCommit === CANDIDATE && x86Manifest.deviceBTree === CANDIDATE_TREE && x86Manifest.deviceBParent === PARENT && x86Manifest.baseCommit === BASE, 'w814 manifest candidate binding');
assert(x86Manifest.bundleSha256 === '32ba746fe4ebfa2235bde04493b50fda996f81b65211df60a0ff62a20db4e98c', 'w814 manifest bundle sha256');
for (const f of x86Manifest.files) {
  const buf = readFileSync(join(x86Raw, f.path));
  assert(sha256Hex(buf) === f.sha256 && buf.length === f.bytes, `w814 manifest file hash/size ${f.path}`);
}
assert(x86Manifest.files.length === 18, `w814 manifest file count ${x86Manifest.files.length}`);
assert(sha256Hex(readFileSync(join(x86Dir, 'device-b-ci-cache-policy.bundle'))) === x86Manifest.bundleSha256, 'copied x86 bundle equals manifest bundle sha256');
assert(sha256Hex(readFileSync(join(x86Raw, 'device-b-ci-cache-policy.bundle'))) === x86Manifest.bundleSha256, 'raw x86 bundle equals manifest bundle sha256');

const x86TestStdout = readFileSync(join(x86Raw, 'exact-command-stdout.txt'), 'utf8');
assert(sha256Hex(Buffer.from(x86TestStdout, 'utf8')) === X86_TEST_STDOUT_SHA256, 'x86 test-stdout sha256 equals w814 manifest');
const x86TestParsed = parseNodeTestCounts(x86TestStdout);
assert(x86TestParsed.tests === 106 && x86TestParsed.pass === 106 && x86TestParsed.fail === 0 && x86TestParsed.cancelled === 0 && x86TestParsed.skipped === 0 && x86TestParsed.todo === 0, `x86 parsed unit counts: ${JSON.stringify(x86TestParsed)}`);
assert(x86TestParsed.durationMs === x86Evidence.tests.durationMs, 'x86 duration equals evidence.json');
assert(x86Evidence.tests.exitCode === 0 && x86Evidence.tests.stdoutFile === 'exact-command-stdout.txt', 'x86 evidence records exit 0 for the exact command run');
assert(x86Evidence.tests.command === '/usr/local/bin/node --test packages/shall-product/test/ciCachePolicy.test.js', 'x86 evidence exact command');
assert(x86Evidence.tests.tests === 106 && x86Evidence.tests.pass === 106 && x86Evidence.tests.fail === 0 && x86Evidence.tests.skipped === 0 && x86Evidence.tests.todo === 0 && x86Evidence.tests.cancelled === 0, 'x86 evidence exact-command counts');
assert(x86Evidence.tests.passedTestMarkers === 106, 'x86 evidence passed test markers 106');
assert(x86Evidence.tests.stdoutSha256 === X86_TEST_STDOUT_SHA256, 'x86 evidence stdout sha256');
assert(x86Evidence.tests.stderrBytes === 0 && x86Evidence.tests.stderrSha256 === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'x86 evidence stderr empty');
assert(readFileSync(join(x86Raw, 'exact-command-stderr.txt')).length === 0, 'x86 raw stderr file empty');

const x86NodeCheck = readFileSync(join(x86Raw, 'node-check.txt'), 'utf8');
assert(x86NodeCheck.includes('NODE_CHECK_SRC_OK') && x86NodeCheck.includes('NODE_CHECK_TEST_OK'), 'x86 node-check both files OK');
assert(x86NodeCheck.includes('v24.15.0') && x86NodeCheck.includes(CANDIDATE), 'x86 node-check node/sha binding');

const x86Purity = readFileSync(join(x86Raw, 'purity-check.txt'), 'utf8');
assert(x86Purity.includes('forbidden_code_hits=NONE'), 'x86 purity check reports NONE hits');
assert(x86Purity.includes('purity_ok=true'), 'x86 purity check purity_ok=true');
assert(x86Purity.includes('imports_found=0') && x86Purity.includes('sideEffects_false_literal=present') && x86Purity.includes('planCICache_export=present') && x86Purity.includes('default_export=present'), 'x86 purity export/import facts present');

const x86SecretBuffer = readFileSync(join(x86Raw, 'w816-b-secret-scan.txt'));
const x86SecretDigest = sha256Hex(x86SecretBuffer);
assert(x86SecretDigest === X86_SECRET_SCAN_SHA256, `x86 secret-scan sha256 ${x86SecretDigest}`);
const x86Secret = x86SecretBuffer.toString('utf8');
assert(x86Secret.includes(`COMMIT=${CANDIDATE} TREE=${CANDIDATE_TREE}`), 'x86 secret-scan candidate/tree binding');
assert(/^HOST=Mohameds-MBP ARCH=x86_64 NODE=v24\.15\.0$/m.test(x86Secret), 'x86 secret-scan host binding');
const x86SecretMatch = x86Secret.match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(x86SecretMatch && Number(x86SecretMatch[2]) === 0 && Number(x86SecretMatch[1]) === 3081, 'x86 secret-scan 0 findings / 3081 files');
const x86SecretStart = x86Secret.match(/^START_UTC=(.+)$/m)?.[1]?.trim();
const x86SecretEnd = x86Secret.match(/^END_UTC=(.+)$/m)?.[1]?.trim();
assert(x86SecretStart === '2026-12-26T00:16:00Z' && x86SecretEnd === '2026-12-26T00:16:01Z', 'x86 secret-scan START/END UTC');
assert(/^SECRET_SCAN_RC=0$/m.test(x86Secret), 'x86 secret-scan rc line');
assert(x86Evidence.secretScan.exitCode === 0 && x86Evidence.secretScan.findings === 0 && x86Evidence.secretScan.trackedTextFiles === 3081, 'w814 evidence secretScan counts');
assert(x86Evidence.secretScan.sha256 === 'f95d86eaa7f900719f78899e55140d85f26b83fb90957e6fe5a600d6ca343dd4', 'w814 evidence secretScan raw file sha256');
assert(sha256Hex(readFileSync(join(x86Raw, 'secret-scan.txt'))) === x86Evidence.secretScan.sha256, 'w814 secret-scan raw sha256 matches evidence.json');

const x86CommitRaw = readFileSync(join(x86Raw, 'device-b-commit.txt'), 'utf8');
assert(x86CommitRaw.match(/^commit ([0-9a-f]{40})$/m)?.[1] === CANDIDATE, 'x86 commit raw candidate sha');
assert(x86CommitRaw.match(/^tree ([0-9a-f]{40})$/m)?.[1] === CANDIDATE_TREE, 'x86 commit raw candidate tree');
assert(x86CommitRaw.match(/^parent ([0-9a-f]{40})$/m)?.[1] === PARENT, 'x86 commit raw candidate parent');
assert(x86CommitRaw.includes(`${SOURCE_SHA256}  ${SOURCE_REL}`), 'x86 commit raw source sha256');
assert(x86CommitRaw.includes(`${TEST_SHA256}  ${TEST_REL}`), 'x86 commit raw test sha256');
const x86CommitDate = x86CommitRaw.match(/^commitDate\s+(.+)$/m)?.[1]?.trim();
assert(x86CommitDate, 'x86 CommitDate anchor present');
assert(iso(Date.parse(x86CommitDate)) === iso(Date.parse(x86Evidence.commit.commitDate)), 'x86 CommitDate raw equals evidence.json commitDate');
// Device B original stdout has no wall-clock start/end. Use actual recorded
// anchors for a documented bracket: commit time (after unit/syntax runs) and
// the Lead's Device B secret-scan END_UTC (last x86 check).
const x86StartedAt = iso(Date.parse(x86CommitDate));
const x86EndedAt = x86SecretEnd;
assert(x86StartedAt === '2026-12-26T00:14:26.000Z' && x86EndedAt === '2026-12-26T00:16:01Z', 'x86 bracket anchors');
assert(NOW_MS >= Date.parse(x86EndedAt), 'x86 evidence ended before gate now');
assert(NOW_MS - Date.parse(x86EndedAt) <= FRESHNESS_MS, 'x86 evidence within 24h');
assert(NOW_MS - Date.parse(armEndedAt) <= FRESHNESS_MS, 'arm64 evidence within 24h');

const x86Checks = [
  { id: 'ci-cache-policy-unit', category: 'test', status: 'pass', mandatory: true,
    message: `Device B w814: node --test ${TEST_REL}; tests 106; pass 106; fail 0; skipped 0; duration_ms ${x86TestParsed.durationMs}; exit 0 (x86_64/raw/exact-command-stdout.txt sha256 ${X86_TEST_STDOUT_SHA256.slice(0, 12)}…)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w814: node --check both new files exit 0: NODE_CHECK_SRC_OK, NODE_CHECK_TEST_OK (x86_64/raw/node-check.txt)' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `Lead-run Device B secret scan at exact candidate/tree: node scripts/secret-scan.mjs exit 0; START_UTC ${x86SecretStart} END_UTC ${x86SecretEnd}; ${x86SecretMatch[1]} tracked text files, 0 findings (x86_64/raw/w816-b-secret-scan.txt sha256 ${x86SecretDigest.slice(0, 12)}…)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w814 purity static check: forbidden_code_hits=NONE; imports_found=0; sideEffects_false_literal=present; planCICache_export=present; default_export=present; purity_ok=true (x86_64/raw/purity-check.txt)' },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: 'Device B x86_64 host: uname Darwin ... x86_64 (host=Mohameds-MBP); node v24.15.0; git 2.50.1; x86_64 raw evidence.json / device-b-commit.txt / w816-b-secret-scan.txt (HOST=Mohameds-MBP ARCH=x86_64)' },
];
x86Checks.forEach(assertMessageFits);

const evidenceX86 = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-b294191a-x86_64-vanthor-intel-worker',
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
  requiredTests: ['ci-cache-policy-unit'],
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
    id: 'review-w816-independent-verifier-b294191a',
    reviewerId: REVIEWER_ID, role: 'independent-verifier', state: 'approved',
    commitSha: CANDIDATE, at: NOW,
    kind: 'local-independent-verification',
    humanReview: false,
    basis: 'w816 independent arm64 reproduction of ci-cache-policy-unit (106/106), both node --check, secret-scan (3081 files, 0 findings), purity static check (0 hits); plus Device B w814 x86_64 evidence and Lead-run Device B secret-scan at the exact candidate/tree. Not a human review, not a signature.',
  }],
  mergeAuthorization: {
    authorizationId: 'owner-auth-w816-device-b-ci-cache-policy-b294191a',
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
  schema: 'w816.device-b-ci-cache-policy-gate.evidence-validation.v1',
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
  schema: 'w816.device-b-ci-cache-policy-gate.digests.v1',
  generatedAt: new Date().toISOString(),
  candidate: { sha: CANDIDATE, tree: CANDIDATE_TREE, parent: PARENT, base: BASE, baseTree: BASE_TREE, branch: BRANCH, candidateId: CANDIDATE_ID },
  sourceFiles: {
    [SOURCE_REL]: { sha256: SOURCE_SHA256, lines: SOURCE_LINES, bytes: sourceAtCandidate.length },
    [TEST_REL]: { sha256: TEST_SHA256, lines: TEST_LINES, bytes: testAtCandidate.length },
  },
  bundle: { file: 'x86_64/device-b-ci-cache-policy.bundle', sha256: sha256Hex(readFileSync(join(x86Dir, 'device-b-ci-cache-policy.bundle'))) },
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
  w814ManifestSha256: sha256Hex(readFileSync(join(x86Raw, 'manifest.json'))),
  files: null,
};

const summary = {
  schema: 'w816.device-b-ci-cache-policy-gate.gate-evaluation.v1',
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
    x86_64: { deviceId: evidenceX86.deviceId, os: evidenceX86.os, node: RUNTIME.node, tests: 106, pass: 106, fail: 0, durationMs: x86TestParsed.durationMs, secretScannedFiles: Number(x86SecretMatch[1]), secretFindings: 0, startedAt: x86StartedAt, endedAt: x86EndedAt },
    arm64: { deviceId: evidenceArm.deviceId, os: evidenceArm.os, node: RUNTIME.node, tests: armUnitParsed.tests, pass: armUnitParsed.pass, fail: armUnitParsed.fail, durationMs: armUnitParsed.durationMs, secretScannedFiles: armSecret.scannedFiles, secretFindings: armSecret.findings, startedAt: armStartedAt, endedAt: armEndedAt },
  },
  x86TimestampBasis: {
    startedAt: x86StartedAt,
    endedAt: x86EndedAt,
    note: 'Device B original stdout has no explicit wall-clock start/end. startedAt is the actual Device B commit timestamp (w814 device-b-commit.txt commitDate 2026-12-26T04:14:26+04:00 = 00:14:26Z; the unit/syntax runs completed before the commit). endedAt is END_UTC from the Lead-run Device B secret-scan raw output (the last x86 check; START_UTC 2026-12-26T00:16:00Z). This is a documented bracket of actual recorded anchors, not exact per-command wall-clock times. Node reports duration_ms 180.652362; the secret scan ran 00:16:00Z..00:16:01Z.',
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
      'package-wide test suites (not run; w814 and w816 ran only the new test file)',
    ],
  },
  notes: [
    'Policy coverage is per declared required checks only; the gate PASS is not a full-suite green claim.',
    'w814 Device B evidence covered ci-cache-policy-unit (106/106), node --check both files and purity; Lead supplied the actual Device B secret-scan rerun at the exact candidate/tree 2026-12-26T00:16:00Z..00:16:01Z (3081 files, 0 findings, sha256 a9c8f5b4…).',
    'Reviews/authorization are explicit local synthetic records: reviewer w816-independent-verifier (modeled independent arm64 verification, not a human) and local owner actor local-owner-w816; not external identities, not signatures.',
    'Evidence digest proves self-consistency only (no hardware/device signature).',
    'Candidate b294191a is the gate-fixed successor of 788633a2 (one-line synthetic fixture change in the test only; source byte-identical). The cumulative base..candidate diff is two added files; the gate-fixed candidate is two commits above base.',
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
