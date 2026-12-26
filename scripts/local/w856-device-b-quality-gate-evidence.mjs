#!/usr/bin/env node
// w856 — Device B local-model quality ledger candidate (684b53b1) Local CI
// evidence builder + deterministic gate evaluation.
//
// LOCAL ONLY. Reads the raw arm64 capture written by
// w856-device-b-quality-gate-capture-arm64.mjs plus the copied Device B
// (x86_64) w855 evidence and the Lead-run Device B secret-scan raw file.
// Builds two commit-bound shall.localCI.evidence.v1 records, evaluates the
// locally-owned w856 policy with an explicit `now`, and writes
// policy/candidate/decision JSON under
// reports/evidence/device-b-git-gate-2026-12-25-r245/.
//
// Every count is re-parsed from raw output and asserted. No network, no
// GitHub, no push/fetch, no product edits.
//
// Usage:
//   node scripts/local/w856-device-b-quality-gate-evidence.mjs --now=<ISO-8601>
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
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r245');

const CANDIDATE = '684b53b12d84bd81d3d66a9d62b3112400ffe52f';
const CANDIDATE_TREE = 'da4e4c646aab0aab82e1d34094ebb600ca32c860';
const PARENT = '70d9f5915d8833230736845c516f2c4a5ade18ea';
const BASE = '70d9f5915d8833230736845c516f2c4a5ade18ea';
const BASE_TREE = '49b36781546322d132d7f235de779a0b681b9285';
const BRANCH = 'swarm/device-b-local-model-quality-ledger';
const VERIFY_REF = 'refs/w856-verify/device-b-local-model-quality-ledger';
const CANDIDATE_ID = 'cand-device-b-local-model-quality-ledger-684b53b1';
const POLICY_ID = 'w856-device-b-local-model-quality-ledger-local-gate-2026-12-26';
const TASK_ID = 'DEVICE-B-LOCAL-MODEL-QUALITY-LEDGER';
const OWNER_ID = 'device-b-w855';
const REVIEWER_ID = 'w856-independent-verifier';
const OWNER_ACTOR = 'local-owner-w856';
const X86_SUITE = 'device-b-local-model-quality-ledger-x86_64';
const ARM_SUITE = 'device-b-local-model-quality-ledger-arm64-w856';
const SOURCE_REL = 'packages/shall-product/src/localModelQualityLedger.js';
const TEST_REL = 'packages/shall-product/test/localModelQualityLedger.test.js';
const CONCURRENCY_TEST_REL = 'packages/shall-product/test/localModelConcurrencyPolicy.test.js';
const BROKER_TEST_REL = 'packages/shall-product/test/localModelWorkerBroker.test.js';
const POOL_TEST_REL = 'packages/shall-product/test/localModelPoolController.test.js';
const X86_SECRET_SCAN_SHA256 = '9e238e008f63dc3b5aaf13310cff9dea06dac128ba98776b92892a65fd89cf70';
const X86_TEST_STDOUT_SHA256 = '57a689a59ee01bb5608eb5a4079a98034091d7bd29288a646d03af68c642735f';
const X86_ALL_SUITES_STDOUT_SHA256 = '670e50fe018e3fbde40c6a8d1bf48173575d9566865742c30b886594a35c01ab';
const X86_BUNDLE_SHA256 = '21461537e7f2560f6f1f8456583d9a9ac884023dd6f9a9a4419f89cf9fbe6727';
const X86_EVIDENCE_SHA256 = '509e0bec87564558e287135f9897e3b112f72ff901ff503415976d1b0a3d7be4';
const X86_MANIFEST_SHA256 = '5b7d2c06e09c756bd1354d001e4afe57de228ab525f155e09f81d3935cb24591';
const X86_DIFF_SHA256 = '73ad29909978eec10ff5920cd7545acfe5e4793b6c27d3e134fd55ee87b85536';
const SOURCE_SHA256 = '580229a96d569427f1b37e0347f743aead3acbc422e623e28453022edd6f5c82';
const TEST_SHA256 = '22f23f698b7bcf63fc43a08aa89a17770201c838641a89a82e9013b12c24026a';
const SOURCE_LINES = 850;
const TEST_LINES = 1028;
const SOURCE_BYTES = 34620;
const TEST_BYTES = 46270;
const EXPECTED_TESTS = 60;
const EXPECTED_COMBINED_TESTS = 277;
const EXPECTED_SCAN_FILES = 3851;
const X86_TEST_DURATION_MS = 147.591429;
const X86_TEST_WALL_MS = 267;
const X86_COMBINED_DURATION_MS = 191.083559;
const X86_COMBINED_WALL_MS = 316;

const CONFIG_PATHS = ['package.json', 'apps/local-runtime/package.json', 'packages/shall-policy/package.json', 'packages/shall-product/package.json'];
const LOCK_PATHS = ['package-lock.json'];
const FRESHNESS_MS = 24 * 60 * 60 * 1000;
const AUTH_TTL_MS = 12 * 60 * 60 * 1000;
const RUNTIME = Object.freeze({ node: 'v24.15.0' });
const PURITY_CHECK_NAMES = [
  'zeroImports', 'noDynamicImport', 'noReexportsFrom', 'noRequire', 'noClockOrRandomness',
  'noTimers', 'noNetwork', 'noFilesystem', 'noSubprocess', 'noProcessApi',
  'noMiscGlobalAccess', 'declaresAdvisoryOnly', 'declaresSideEffectsFalse',
  'declaresPerformsModelCallsFalse', 'declaresReadsClockFalse', 'declaresMutatesInputsFalse',
  'declaresCompositionNotAutomatic', 'exportsEvaluate', 'exportsResolver', 'exportsErrorClass',
  'injectsNow',
];

const nowArg = process.argv.find((arg) => arg.startsWith('--now='))?.slice('--now='.length);
if (!nowArg) {
  console.error('usage: node scripts/local/w856-device-b-quality-gate-evidence.mjs --now=<ISO-8601>');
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
assert(headBranch === 'swarm/device-b-quality-ledger-gate', `worker branch ${headBranch}`);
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

const armUnit = armRuns.find((run) => run.id === 'local-model-quality-ledger-unit');
assert(armUnit, 'arm64 unit run present');
const armUnitParsed = parseNodeTestCounts(armUnit._stdout);
assert(armUnitParsed.tests === EXPECTED_TESTS && armUnitParsed.pass === EXPECTED_TESTS && armUnitParsed.fail === 0 && armUnitParsed.cancelled === 0 && armUnitParsed.skipped === 0 && armUnitParsed.todo === 0, `arm64 parsed unit counts: ${JSON.stringify(armUnitParsed)}`);
assert(armUnit.tests === armUnitParsed.tests && armUnit.pass === armUnitParsed.pass && armUnit.fail === armUnitParsed.fail && armUnit.skipped === armUnitParsed.skipped && armUnit.todo === armUnitParsed.todo, 'arm64 runs.json counts equal raw stdout');
assert(Math.abs(armUnit.durationMs - armUnitParsed.durationMs) < 0.001, `arm64 duration ${armUnit.durationMs} vs ${armUnitParsed.durationMs}`);
assert((armUnit._stdout.match(/^✔ /gm) || []).length === EXPECTED_TESTS, `arm64 raw stdout has ${EXPECTED_TESTS} check-mark lines`);
assert(armUnit.command === `node --test ${TEST_REL}`, `arm64 unit command ${armUnit.command}`);

const armCombined = armRuns.find((run) => run.id === 'local-model-quality-ledger-combined');
assert(armCombined, 'arm64 combined sibling run present');
const armCombinedParsed = parseNodeTestCounts(armCombined._stdout);
assert(armCombinedParsed.tests === EXPECTED_COMBINED_TESTS && armCombinedParsed.pass === EXPECTED_COMBINED_TESTS && armCombinedParsed.fail === 0 && armCombinedParsed.cancelled === 0 && armCombinedParsed.skipped === 0 && armCombinedParsed.todo === 0, `arm64 parsed combined counts: ${JSON.stringify(armCombinedParsed)}`);
assert(armCombined.tests === armCombinedParsed.tests && armCombined.pass === armCombinedParsed.pass && armCombined.fail === armCombinedParsed.fail, 'arm64 runs.json combined counts equal raw stdout');
assert(Math.abs(armCombined.durationMs - armCombinedParsed.durationMs) < 0.001, `arm64 combined duration ${armCombined.durationMs} vs ${armCombinedParsed.durationMs}`);
assert((armCombined._stdout.match(/^✔ /gm) || []).length === EXPECTED_COMBINED_TESTS, `arm64 combined raw stdout has ${EXPECTED_COMBINED_TESTS} check-mark lines`);
assert(armCombined.command === `node --test ${TEST_REL} ${CONCURRENCY_TEST_REL} ${BROKER_TEST_REL} ${POOL_TEST_REL}`, `arm64 combined command ${armCombined.command}`);

const armSyntax = armRuns.filter((run) => run.partOf === 'syntax-check');
assert(armSyntax.length === 2 && armSyntax.every((run) => run.file === SOURCE_REL || run.file === TEST_REL), 'arm64 syntax-check runs cover both new files');
assert(armSyntax.every((run) => run.exitCode === 0 && run.stdoutBytes === 0 && run.stderrBytes === 0), 'arm64 node --check clean');
assert(armSyntax.some((run) => run.id === 'syntax-check-src' && run.file === SOURCE_REL), 'arm64 syntax src file');
assert(armSyntax.some((run) => run.id === 'syntax-check-test' && run.file === TEST_REL), 'arm64 syntax test file');

const armSecret = armRuns.find((run) => run.id === 'secret-scan');
assert(armSecret, 'arm64 secret-scan run present');
const armSecretMatch = armSecret._stdout.match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(armSecretMatch, 'arm64 secret-scan stdout parseable');
assert(Number(armSecretMatch[1]) === armSecret.scannedFiles && Number(armSecretMatch[2]) === armSecret.findings && armSecret.findings === 0, 'arm64 secret-scan counts match raw stdout');
assert(armSecret.scannedFiles === EXPECTED_SCAN_FILES, `arm64 secret-scan files ${armSecret.scannedFiles}`);
assert(armSecret.exitCode === 0 && armSecret.stderrBytes === 0, 'arm64 secret-scan exit 0');

const armPurityRun = armRuns.find((run) => run.id === 'purity-static');
assert(armPurityRun && armPurityRun.hits === 0 && armPurityRun.exitCode === 0 && armPurityRun.pass === true, 'arm64 purity static check pass');
const armPurityDoc = JSON.parse(readFileSync(join(armDir, armPurityRun.stdout), 'utf8'));
assert(armPurityDoc.sha256 === SOURCE_SHA256 && armPurityDoc.bytes === SOURCE_BYTES && armPurityDoc.lines === SOURCE_LINES, 'arm64 purity raw binds source sha256/bytes/lines');
assert(Array.isArray(armPurityDoc.forbiddenHits) && armPurityDoc.forbiddenHits.length === 0 && armPurityDoc.pass === true, 'arm64 purity raw says 0 hits and PASS');
for (const name of PURITY_CHECK_NAMES) assert(armPurityDoc.checks[name] === true, `arm64 purity check ${name} true`);
assert(Array.isArray(armPurityDoc.importSources) && armPurityDoc.importSources.length === 0, 'arm64 purity records zero imports');

const armHost = JSON.parse(readFileSync(join(armDir, 'host-facts.json'), 'utf8'));
assert(armHost.unameMachine === 'arm64' && armHost.nodeProcessArch === 'arm64' && armHost.nodePlatform === 'darwin', 'arm64 host facts arch');
assert(armHost.osProductVersion === '27.0.1' && armHost.osBuildVersion === '26A434' && armHost.node === 'v24.15.0', 'arm64 host facts OS/node');
assert(armHost.candidate.sha === CANDIDATE && armHost.candidate.tree === CANDIDATE_TREE && armHost.candidate.parent === PARENT && armHost.candidate.base === BASE, 'arm64 host-facts candidate binding');
assert(armHost.candidate.baseTree === BASE_TREE, 'arm64 host-facts base tree binding');

const armStartedAt = armRuns.map((r) => r.startedAt).sort()[0];
const armEndedAt = armRuns.map((r) => r.endedAt).sort().at(-1);
const armLogDigest = sha256(readFileSync(join(armDir, armRunsDoc.runLog)));

const armChecks = [
  { id: 'local-model-quality-ledger-unit', category: 'test', status: 'pass', mandatory: true,
    message: `node --test ${TEST_REL}; tests ${EXPECTED_TESTS}; pass ${EXPECTED_TESTS}; fail 0; skipped 0; duration_ms ${armUnit.durationMs}; exit 0 (arm64/raw/local-model-quality-ledger-unit.stdout.txt)` },
  { id: 'local-model-quality-ledger-combined-suite', category: 'test', status: 'pass', mandatory: true,
    message: `node --test ${TEST_REL} ${CONCURRENCY_TEST_REL} ${BROKER_TEST_REL} ${POOL_TEST_REL}; tests ${EXPECTED_COMBINED_TESTS}; pass ${EXPECTED_COMBINED_TESTS}; fail 0; skipped 0; duration_ms ${armCombined.durationMs}; exit 0; 60+69+77+71 (arm64/raw/local-model-quality-ledger-combined.stdout.txt)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'arm64 node --check on both new files exit 0 (src rc=0; test rc=0); no stdout/stderr (arm64/raw/syntax-check-src.*, arm64/raw/syntax-check-test.*)' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `node scripts/secret-scan.mjs exit 0; ${armSecret.scannedFiles} tracked text files scanned, ${armSecret.findings} findings (arm64/raw/secret-scan.stdout.txt)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: `w856 purity static (comments stripped): 0 forbidden hits; localModelQualityLedger.js sha256 ${SOURCE_SHA256}; zero imports; advisoryOnly=true, sideEffects=false, performsModelCalls=false, readsClock=false, mutatesInputs=false; exports evaluateLocalModelQuality + resolveLocalModelQualityPolicy + LocalModelQualityLedgerError; injected input.now; no clock/random/timers/network/fs/subprocess/misc-global access (arm64/raw/purity-check.json)` },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: `arm64 host facts: uname -m ${armHost.unameMachine}; node process.arch ${armHost.nodeProcessArch}; macOS ${armHost.osProductVersion} (${armHost.osBuildVersion}); node ${armHost.node}; hostname ${armHost.hostname}; worktree HEAD verified ${CANDIDATE}` },
];
armChecks.forEach(assertMessageFits);

const evidenceArm = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-684b53b1-arm64-m5-controller',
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
//    w855 evidence plus the Lead-run Device B secret-scan raw file.
// ---------------------------------------------------------------------------
const x86Dir = join(EV, 'x86_64');
const x86Raw = join(x86Dir, 'raw');
const x86EvidenceBuf = readFileSync(join(x86Raw, 'evidence.json'));
assert(sha256Hex(x86EvidenceBuf) === X86_EVIDENCE_SHA256, 'w855 evidence.json sha256');
const x86Evidence = JSON.parse(x86EvidenceBuf.toString('utf8'));
assert(x86Evidence.candidate.commit === CANDIDATE && x86Evidence.candidate.tree === CANDIDATE_TREE && x86Evidence.candidate.parent === PARENT, 'w855 evidence candidate/parent binding');
assert(x86Evidence.candidate.baseCommit === BASE && x86Evidence.candidate.commitsInRange === 1, 'w855 evidence base/commits binding');
assert(x86Evidence.candidate.branch === BRANCH, 'w855 evidence branch binding');
assert(x86Evidence.candidate.filesChanged === 2 && x86Evidence.candidate.insertions === 1878 && x86Evidence.candidate.deletions === 0 && x86Evidence.candidate.newFilesOnly === true, 'w855 evidence diff summary binding');
assert(x86Evidence.tests.runner === `/usr/local/bin/node --test ${TEST_REL}`, 'w855 evidence exact runner command');
assert(x86Evidence.tests.exitCode === 0 && x86Evidence.tests.tests === EXPECTED_TESTS && x86Evidence.tests.pass === EXPECTED_TESTS && x86Evidence.tests.fail === 0 && x86Evidence.tests.cancelled === 0 && x86Evidence.tests.skipped === 0 && x86Evidence.tests.todo === 0, 'w855 evidence unit counts');
assert(x86Evidence.tests.nodeVersion === 'v24.15.0', 'w855 evidence node version');
assert(x86Evidence.tests.stderrBytes === 0, 'w855 evidence unit stderr bytes');
assert(x86Evidence.tests.durationMs === X86_TEST_DURATION_MS, `w855 evidence duration ${x86Evidence.tests.durationMs}`);
assert(x86Evidence.tests.wallMs === X86_TEST_WALL_MS, `w855 evidence wall ${x86Evidence.tests.wallMs}`);
assert(x86Evidence.allSuites.command === `/usr/local/bin/node --test ${TEST_REL} ${CONCURRENCY_TEST_REL} ${BROKER_TEST_REL} ${POOL_TEST_REL}`, 'w855 evidence combined command');
assert(x86Evidence.allSuites.tests === EXPECTED_COMBINED_TESTS && x86Evidence.allSuites.pass === EXPECTED_COMBINED_TESTS && x86Evidence.allSuites.fail === 0 && x86Evidence.allSuites.cancelled === 0 && x86Evidence.allSuites.skipped === 0 && x86Evidence.allSuites.todo === 0, 'w855 evidence combined counts');
assert(x86Evidence.allSuites.exitCode === 0 && x86Evidence.allSuites.stderrBytes === 0, 'w855 evidence combined exit/stderr');
assert(x86Evidence.allSuites.durationMs === X86_COMBINED_DURATION_MS && x86Evidence.allSuites.wallMs === X86_COMBINED_WALL_MS, 'w855 evidence combined duration/wall');
assert(x86Evidence.allSuites.suiteTests['localModelQualityLedger.test.js'] === 60 && x86Evidence.allSuites.suiteTests['localModelConcurrencyPolicy.test.js'] === 69 && x86Evidence.allSuites.suiteTests['localModelWorkerBroker.test.js'] === 77 && x86Evidence.allSuites.suiteTests['localModelPoolController.test.js'] === 71, 'w855 evidence per-suite counts 60/69/77/71');
assert(x86Evidence.nodeCheck.sourceExit === 0 && x86Evidence.nodeCheck.testExit === 0, 'w855 evidence nodeCheck exits');
assert(x86Evidence.nodeCheck.output === 'src_check_exit=0\ntest_check_exit=0', 'w855 evidence nodeCheck captured output');
assert(x86Evidence.purityStatic.files.length === 2
  && x86Evidence.purityStatic.files[0].file === SOURCE_REL && x86Evidence.purityStatic.files[0].sha256 === SOURCE_SHA256 && x86Evidence.purityStatic.files[0].bytes === SOURCE_BYTES
  && x86Evidence.purityStatic.files[1].file === TEST_REL && x86Evidence.purityStatic.files[1].sha256 === TEST_SHA256 && x86Evidence.purityStatic.files[1].bytes === TEST_BYTES, 'w855 evidence purity file sha/bytes');
assert(x86Evidence.purityStatic.forbiddenHits !== null && typeof x86Evidence.purityStatic.forbiddenHits === 'object' && Object.keys(x86Evidence.purityStatic.forbiddenHits).length === 0, 'w855 evidence purity no forbidden hits');
assert(Array.isArray(x86Evidence.purityStatic.sourceImports) && x86Evidence.purityStatic.sourceImports.length === 0, 'w855 evidence purity zero imports');
for (const [name, value] of Object.entries(x86Evidence.purityStatic.checks)) assert(value === true, `w855 evidence purity check ${name} true`);
assert(['zeroImports', 'noAmbientClock', 'noRandomness', 'noTimers', 'noNetwork', 'noProcessApi', 'declaredAdvisoryOnly', 'declaredSideEffectsFalse', 'declaredPerformsModelCallsFalse'].every((n) => x86Evidence.purityStatic.checks[n] === true), 'w855 evidence purity check names present');
assert(x86Evidence.secretScan.exitCode === 0 && x86Evidence.secretScan.findings === 0 && x86Evidence.secretScan.output.includes(`${EXPECTED_SCAN_FILES} tracked text files, 0 findings`), 'w855 evidence secret scan facts');
assert(x86Evidence.bundle.sha256 === X86_BUNDLE_SHA256 && x86Evidence.bundle.headCommit === CANDIDATE && x86Evidence.bundle.requires === BASE && x86Evidence.bundle.bytes === 18946, 'w855 evidence bundle binding');
assert(x86Evidence.bundle.headRef === `refs/heads/${BRANCH}` && x86Evidence.bundle.verifiedLocally === true && x86Evidence.bundle.verifiedOnDeviceB === true, 'w855 evidence bundle ref binding');
assert(x86Evidence.files.length === 2 && x86Evidence.files[0].path === SOURCE_REL && x86Evidence.files[0].sha256 === SOURCE_SHA256
  && x86Evidence.files[0].bytes === SOURCE_BYTES && x86Evidence.files[0].lines === SOURCE_LINES
  && x86Evidence.files[1].path === TEST_REL && x86Evidence.files[1].sha256 === TEST_SHA256
  && x86Evidence.files[1].bytes === TEST_BYTES && x86Evidence.files[1].lines === TEST_LINES, 'w855 evidence file hashes/lines/bytes');

const x86ManifestBuf = readFileSync(join(x86Raw, 'manifest.json'));
assert(sha256Hex(x86ManifestBuf) === X86_MANIFEST_SHA256, 'w855 manifest sha256');
const x86Manifest = JSON.parse(x86ManifestBuf.toString('utf8'));
assert(x86Manifest.deviceBCommit === CANDIDATE && x86Manifest.deviceBTree === CANDIDATE_TREE && x86Manifest.deviceBParent === PARENT && x86Manifest.baseCommit === BASE, 'w855 manifest candidate binding');
assert(x86Manifest.bundleSha256 === X86_BUNDLE_SHA256, 'w855 manifest bundle sha256');
assert(x86Manifest.files.length === 37, `w855 manifest file count ${x86Manifest.files.length}`);
const x86ManifestTestStdout = x86Manifest.files.find((f) => f.path === 'test-stdout.txt');
assert(x86ManifestTestStdout && x86ManifestTestStdout.sha256 === X86_TEST_STDOUT_SHA256, 'w855 manifest test-stdout sha256');
const x86ManifestAllSuites = x86Manifest.files.find((f) => f.path === 'all-suites-stdout.txt');
assert(x86ManifestAllSuites && x86ManifestAllSuites.sha256 === X86_ALL_SUITES_STDOUT_SHA256, 'w855 manifest all-suites-stdout sha256');
for (const f of x86Manifest.files) {
  const buf = readFileSync(join(x86Raw, f.path));
  assert(sha256Hex(buf) === f.sha256 && buf.length === f.bytes, `w855 manifest file hash/size ${f.path}`);
}
assert(sha256Hex(readFileSync(join(x86Dir, 'device-b-local-model-quality-ledger.bundle'))) === X86_BUNDLE_SHA256, 'copied x86 bundle equals manifest bundle sha256');
assert(sha256Hex(readFileSync(join(x86Raw, 'device-b-local-model-quality-ledger.bundle'))) === X86_BUNDLE_SHA256, 'raw x86 bundle equals manifest bundle sha256');
assert(sha256Hex(readFileSync(join(x86Raw, 'diff.patch'))) === X86_DIFF_SHA256 && readFileSync(join(x86Raw, 'diff.patch')).length === 83313, 'w855 diff sha256/bytes');

const x86TestStdout = readFileSync(join(x86Raw, 'test-stdout.txt'), 'utf8');
assert(sha256Hex(Buffer.from(x86TestStdout, 'utf8')) === X86_TEST_STDOUT_SHA256, 'x86 test-stdout sha256 equals w855 manifest');
const x86TestParsed = parseNodeTestCounts(x86TestStdout);
assert(x86TestParsed.tests === EXPECTED_TESTS && x86TestParsed.pass === EXPECTED_TESTS && x86TestParsed.fail === 0 && x86TestParsed.cancelled === 0 && x86TestParsed.skipped === 0 && x86TestParsed.todo === 0, `x86 parsed unit counts: ${JSON.stringify(x86TestParsed)}`);
assert(x86TestParsed.durationMs === x86Evidence.tests.durationMs, 'x86 duration equals evidence.json');
assert((x86TestStdout.match(/^✔ /gm) || []).length === EXPECTED_TESTS, `x86 raw stdout has ${EXPECTED_TESTS} check-mark lines`);
assert(x86Evidence.tests.wallMs === X86_TEST_WALL_MS && readFileSync(join(x86Raw, 'test-wall-ms.txt'), 'utf8').trim() === String(X86_TEST_WALL_MS), `x86 wall ms ${X86_TEST_WALL_MS}`);
assert(readFileSync(join(x86Raw, 'test-exit.txt'), 'utf8').trim() === '0', 'x86 test-exit.txt says 0');
assert(readFileSync(join(x86Raw, 'test-stderr.txt')).length === 0, 'x86 raw stderr file empty');

const x86AllSuitesStdout = readFileSync(join(x86Raw, 'all-suites-stdout.txt'), 'utf8');
assert(sha256Hex(Buffer.from(x86AllSuitesStdout, 'utf8')) === X86_ALL_SUITES_STDOUT_SHA256, 'x86 all-suites-stdout sha256 equals w855 manifest');
const x86AllSuitesParsed = parseNodeTestCounts(x86AllSuitesStdout);
assert(x86AllSuitesParsed.tests === EXPECTED_COMBINED_TESTS && x86AllSuitesParsed.pass === EXPECTED_COMBINED_TESTS && x86AllSuitesParsed.fail === 0 && x86AllSuitesParsed.cancelled === 0 && x86AllSuitesParsed.skipped === 0 && x86AllSuitesParsed.todo === 0, `x86 parsed combined counts: ${JSON.stringify(x86AllSuitesParsed)}`);
assert(x86AllSuitesParsed.durationMs === x86Evidence.allSuites.durationMs, 'x86 combined duration equals evidence.json');
assert((x86AllSuitesStdout.match(/^✔ /gm) || []).length === EXPECTED_COMBINED_TESTS, `x86 combined raw stdout has ${EXPECTED_COMBINED_TESTS} check-mark lines`);
assert(readFileSync(join(x86Raw, 'all-suites-exit.txt'), 'utf8').trim() === '0', 'x86 all-suites-exit.txt says 0');
assert(readFileSync(join(x86Raw, 'all-suites-stderr.txt')).length === 0, 'x86 all-suites stderr file empty');
assert(readFileSync(join(x86Raw, 'all-suites-wall-ms.txt'), 'utf8').trim() === String(X86_COMBINED_WALL_MS), 'x86 all-suites wall ms');

const x86NodeCheck = readFileSync(join(x86Raw, 'node-check.txt'), 'utf8');
assert(x86NodeCheck === 'src_check_exit=0\ntest_check_exit=0\n', 'x86 node-check.txt exact content');
assert(x86Evidence.nodeCheck.sourceExit === 0 && x86Evidence.nodeCheck.testExit === 0, 'x86 nodeCheck evidence facts');

const x86Purity = JSON.parse(readFileSync(join(x86Raw, 'purity-static.json'), 'utf8'));
assert(x86Purity.schema === 'w855.device-b-local-model-quality-ledger.purity-static.v1', 'x86 purity-static.json schema');
assert(x86Purity.commit === CANDIDATE, 'x86 purity commit binding');
assert(x86Purity.files.length === 2 && x86Purity.files[0].file === SOURCE_REL && x86Purity.files[0].sha256 === SOURCE_SHA256 && x86Purity.files[0].bytes === SOURCE_BYTES && x86Purity.files[0].lines === SOURCE_LINES
  && x86Purity.files[1].file === TEST_REL && x86Purity.files[1].sha256 === TEST_SHA256 && x86Purity.files[1].bytes === TEST_BYTES && x86Purity.files[1].lines === TEST_LINES, 'x86 purity source/test bindings');
assert(Array.isArray(x86Purity.sourceImports) && x86Purity.sourceImports.length === 0, 'x86 purity zero imports');
assert(x86Purity.forbiddenHits !== null && typeof x86Purity.forbiddenHits === 'object' && Object.keys(x86Purity.forbiddenHits).length === 0, 'x86 purity forbiddenHits empty object');
for (const name of ['zeroImports', 'noAmbientClock', 'noRandomness', 'noTimers', 'noNetwork', 'noProcessApi', 'declaredAdvisoryOnly', 'declaredSideEffectsFalse', 'declaredPerformsModelCallsFalse']) {
  assert(x86Purity.checks[name] === true, `x86 purity check ${name} true`);
}
assert(readFileSync(join(x86Raw, 'purity-check-exit.txt'), 'utf8').trim() === 'purity_check_exit=0', 'x86 purity-check exit 0');
assert(readFileSync(join(x86Raw, 'purity-check-stderr.txt')).length === 0, 'x86 purity stderr empty');

const x86SecretLocalRaw = readFileSync(join(x86Raw, 'secret-scan.txt'), 'utf8');
assert(x86SecretLocalRaw.includes(`secret scan passed: ${EXPECTED_SCAN_FILES} tracked text files, 0 findings (current tree only)`), 'x86 local secret-scan raw counts');
assert(readFileSync(join(x86Raw, 'secret-scan-exit.txt'), 'utf8').trim() === 'secret_scan_exit=0', 'x86 secret-scan exit file 0');
assert(readFileSync(join(x86Raw, 'secret-scan-stderr.txt')).length === 0, 'x86 secret-scan stderr empty');

const x86SecretBuffer = readFileSync(join(x86Raw, 'w856-b-secret-scan.txt'));
const x86SecretDigest = sha256Hex(x86SecretBuffer);
assert(x86SecretDigest === X86_SECRET_SCAN_SHA256, `x86 secret-scan sha256 ${x86SecretDigest}`);
const x86Secret = x86SecretBuffer.toString('utf8');
assert(x86Secret.includes(`COMMIT=${CANDIDATE} TREE=${CANDIDATE_TREE}`), 'x86 secret-scan candidate/tree binding');
assert(/^HOST=Mohameds-MBP ARCH=x86_64 NODE=v24\.15\.0$/m.test(x86Secret), 'x86 secret-scan host binding');
const x86SecretMatch = x86Secret.match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(x86SecretMatch && Number(x86SecretMatch[2]) === 0 && Number(x86SecretMatch[1]) === EXPECTED_SCAN_FILES, `x86 secret-scan 0 findings / ${EXPECTED_SCAN_FILES} files`);
const x86SecretStart = x86Secret.match(/^START_UTC=(.+)$/m)?.[1]?.trim();
const x86SecretEnd = x86Secret.match(/^END_UTC=(.+)$/m)?.[1]?.trim();
assert(x86SecretStart === '2026-12-26T07:46:57Z' && x86SecretEnd === '2026-12-26T07:46:59Z', 'x86 secret-scan START/END UTC');
assert(/^SECRET_SCAN_RC=0$/m.test(x86Secret), 'x86 secret-scan rc line');

// Device B commit timestamp anchor from raw commit.txt (recorded by w855).
const x86CommitRaw = readFileSync(join(x86Raw, 'commit.txt'), 'utf8');
assert(x86CommitRaw.includes(CANDIDATE) && x86CommitRaw.includes(CANDIDATE_TREE) && x86CommitRaw.includes(PARENT), 'x86 commit raw candidate/tree/parent');
const x86CommitDateRaw = x86CommitRaw.split('\n').find((line) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(line.trim()));
assert(x86CommitDateRaw, 'x86 date line present');
assert(iso(Date.parse(x86CommitDateRaw)) === iso(Date.parse(x86Evidence.candidate.committedAt)), `x86 raw date ${x86CommitDateRaw} equals evidence.json committedAt`);
assert(iso(Date.parse(x86CommitDateRaw)) === '2026-12-26T07:44:56.000Z', 'x86 commit time normalized');
// Device B original stdout has no wall-clock start/end. Use actual recorded
// anchors for a documented bracket: commit time (after unit/syntax runs) and
// the Lead's Device B secret-scan END_UTC (last x86 check).
const x86StartedAt = iso(Date.parse(x86CommitDateRaw));
const x86EndedAt = x86SecretEnd;
assert(x86StartedAt === '2026-12-26T07:44:56.000Z' && Date.parse(x86EndedAt) === Date.parse('2026-12-26T07:46:59Z'), `x86 bracket anchors ${x86StartedAt} ${x86EndedAt}`);
assert(NOW_MS >= Date.parse(x86EndedAt), 'x86 evidence ended before gate now');
assert(NOW_MS - Date.parse(x86EndedAt) <= FRESHNESS_MS, 'x86 evidence within 24h');
assert(NOW_MS - Date.parse(armEndedAt) <= FRESHNESS_MS, 'arm64 evidence within 24h');
assert(Date.parse(armStartedAt) >= Date.parse(x86EndedAt), 'arm64 capture happened after the Lead B scan');

const x86Checks = [
  { id: 'local-model-quality-ledger-unit', category: 'test', status: 'pass', mandatory: true,
    message: `Device B w855: node --test ${TEST_REL}; tests ${EXPECTED_TESTS}; pass ${EXPECTED_TESTS}; fail 0; skipped 0; duration_ms ${x86TestParsed.durationMs}; exit 0 (x86_64/raw/test-stdout.txt sha256 ${X86_TEST_STDOUT_SHA256.slice(0, 12)}…)` },
  { id: 'local-model-quality-ledger-combined-suite', category: 'test', status: 'pass', mandatory: true,
    message: `Device B w855: node --test ${TEST_REL} ${CONCURRENCY_TEST_REL} ${BROKER_TEST_REL} ${POOL_TEST_REL}; tests ${EXPECTED_COMBINED_TESTS}; pass ${EXPECTED_COMBINED_TESTS}; fail 0; skipped 0; duration_ms ${x86AllSuitesParsed.durationMs}; exit 0; 60+69+77+71 (x86_64/raw/all-suites-stdout.txt sha256 ${X86_ALL_SUITES_STDOUT_SHA256.slice(0, 12)}…)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w855: node --check both new files exit 0 (node-check.txt src_check_exit=0 test_check_exit=0); evidence nodeCheck.sourceExit 0 testExit 0; no stdout/stderr captured' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `Lead-run Device B secret scan at exact candidate/tree: node scripts/secret-scan.mjs exit 0; START_UTC ${x86SecretStart} END_UTC ${x86SecretEnd}; ${EXPECTED_SCAN_FILES} tracked text files, 0 findings (x86_64/raw/w856-b-secret-scan.txt sha256 ${x86SecretDigest.slice(0, 12)}…)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w855 purity static: forbiddenHits {}, zero sourceImports; checks zeroImports/noAmbientClock/noRandomness/noTimers/noNetwork/noProcessApi all true; declared advisoryOnly/sideEffects false/performsModelCalls false; source sha256 580229a9… (x86_64/raw/purity-static.json)' },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: 'Device B x86_64 host: Mohameds-MBP (vanthor-intel-worker); node v24.15.0; x86_64 raw evidence.json / commit.txt / w856-b-secret-scan.txt (HOST=Mohameds-MBP ARCH=x86_64)' },
];
x86Checks.forEach(assertMessageFits);

const evidenceX86 = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-684b53b1-x86_64-vanthor-intel-worker',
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
  requiredTests: ['local-model-quality-ledger-unit'],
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
    id: 'review-w856-independent-verifier-684b53b1',
    reviewerId: REVIEWER_ID, role: 'independent-verifier', state: 'approved',
    commitSha: CANDIDATE, at: NOW,
    kind: 'local-independent-verification',
    humanReview: false,
    basis: 'w856 independent arm64 reproduction of local-model-quality-ledger-unit (60/60) and the combined sibling suite (60+69+77+71=277/277), both node --check, secret-scan (3851 files, 0 findings), purity static check (0 hits, 21/21 true); plus Device B w855 x86_64 evidence and Lead-run Device B secret-scan at the exact candidate/tree. Not a human review, not a signature.',
  }],
  mergeAuthorization: {
    authorizationId: 'owner-auth-w856-device-b-local-model-quality-ledger-684b53b1',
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
for (const arch of ['x86_64', 'arm64']) {
  const c = decision.coverage[arch];
  assert(c && c.evidence >= 1 && c.tests['local-model-quality-ledger-unit'] === true
    && c.security['syntax-check'] === true && c.security['secret-scan'] === true
    && c.architecture['native-architecture-confirmed'] === true, `required coverage true for ${arch}: ${JSON.stringify(c)}`);
}
assert(decision.decision === 'pass' && decision.allowed === true, `gate decision ${decision.decision}: ${JSON.stringify(decision.findingCodes)}`);

const evidenceValidation = {
  schema: 'w856.device-b-local-model-quality-ledger.gate.evidence-validation.v1',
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
  schema: 'w856.device-b-local-model-quality-ledger.gate.digests.v1',
  generatedAt: new Date().toISOString(),
  candidate: { sha: CANDIDATE, tree: CANDIDATE_TREE, parent: PARENT, base: BASE, baseTree: BASE_TREE, branch: BRANCH, candidateId: CANDIDATE_ID },
  sourceFiles: {
    [SOURCE_REL]: { sha256: SOURCE_SHA256, lines: SOURCE_LINES, bytes: SOURCE_BYTES },
    [TEST_REL]: { sha256: TEST_SHA256, lines: TEST_LINES, bytes: TEST_BYTES },
  },
  bundle: { file: 'x86_64/device-b-local-model-quality-ledger.bundle', sha256: X86_BUNDLE_SHA256 },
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
  w855ManifestSha256: X86_MANIFEST_SHA256,
  files: null,
};

const summary = {
  schema: 'w856.device-b-local-model-quality-ledger.gate.gate-evaluation.v1',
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
    x86_64: { deviceId: evidenceX86.deviceId, os: evidenceX86.os, node: RUNTIME.node, tests: EXPECTED_TESTS, pass: EXPECTED_TESTS, fail: 0, durationMs: x86TestParsed.durationMs, combinedTests: EXPECTED_COMBINED_TESTS, combinedPass: EXPECTED_COMBINED_TESTS, combinedDurationMs: x86AllSuitesParsed.durationMs, secretScannedFiles: Number(x86SecretMatch[1]), secretFindings: 0, startedAt: x86StartedAt, endedAt: x86EndedAt },
    arm64: { deviceId: evidenceArm.deviceId, os: evidenceArm.os, node: RUNTIME.node, tests: armUnitParsed.tests, pass: armUnitParsed.pass, fail: armUnitParsed.fail, durationMs: armUnitParsed.durationMs, combinedTests: armCombinedParsed.tests, combinedPass: armCombinedParsed.pass, combinedDurationMs: armCombinedParsed.durationMs, secretScannedFiles: armSecret.scannedFiles, secretFindings: armSecret.findings, startedAt: armStartedAt, endedAt: armEndedAt },
  },
  x86TimestampBasis: {
    startedAt: x86StartedAt,
    endedAt: x86EndedAt,
    note: 'Device B original stdout has no explicit wall-clock start/end. startedAt is the actual Device B commit timestamp (w855 commit.txt date 2026-12-26T11:44:56+04:00 = 2026-12-26T07:44:56Z; the unit/combined/syntax runs completed before the commit). endedAt is END_UTC from the Lead-run Device B secret-scan raw output (the last x86 check; START_UTC 2026-12-26T07:46:57Z). This is a documented bracket of actual recorded anchors, not exact per-command wall-clock times. Node reports duration_ms 147.591429 (unit) / 191.083559 (combined); the scan ran 07:46:57Z..07:46:59Z. w855 evidence recordedAt is 2026-12-26T07:46:29Z.',
  },
  policyScope: {
    requiredTests: policy.requiredTests,
    requiredSecurityChecks: policy.requiredSecurityChecks,
    requiredArchitectureChecks: policy.requiredArchitectureChecks,
    requiredArchitectures: policy.requiredArchitectures,
    requiredSuites: policy.requiredSuites,
    extraEvidenceChecksNotRequiredByPolicy: ['purity-static', 'local-model-quality-ledger-combined-suite'],
    excludedFromPolicy: [
      'full L4 suite (not run; task instruction says no full L4)',
      'line-pin/static tests (not run; candidate adds two new files only, no existing tracked file changed)',
      'runtime/API wiring tests (module is a new pure standalone library, not imported by runtime code)',
      'package-wide test suites (not run; w855 ran only the new test file plus the four-suite sibling combination)',
    ],
  },
  notes: [
    'Policy coverage is per declared required checks only; the gate PASS is not a full-suite green claim.',
    'w855 Device B evidence covered local-model-quality-ledger-unit (60/60), the sibling combined suite (277/277), node --check both files, purity and secret scan; Lead supplied the actual Device B secret-scan rerun at the exact candidate/tree 2026-12-26T07:46:57Z..07:46:59Z (3851 files, 0 findings, sha256 9e238e00…).',
    'w856 independent arm64 capture covered the same new suite 60/60 and combined 277/277, both node --check, actual secret-scan 3851 files / 0 findings, and purity 0 hits (21/21 checks true).',
    'Reviews/authorization are explicit local synthetic records: reviewer w856-independent-verifier (modeled independent arm64 verification, not a human) and local owner actor local-owner-w856; not external identities, not signatures.',
    'Evidence digest proves self-consistency only (no hardware/device signature).',
    'Candidate 684b53b1 is one commit above base; its cumulative base..candidate diff is two added files (850-line pure quality ledger module + 1028-line test). It has zero imports and depends on no sibling module at run time; the unchanged localModelConcurrencyPolicy only consumes qualifiedTaskClasses when a caller passes it explicitly.',
  ],
};
writeFileSync(join(EV, 'gate-summary.json'), JSON.stringify(summary, null, 2) + '\n');

// Final file manifest after every gate artefact exists; digests.json itself is
// the one file not listed (it changes when this manifest is written).
const allHashes = walkHashes(EV);
delete allHashes['digests.json'];
digests.files = allHashes;
writeFileSync(join(EV, 'digests.json'), JSON.stringify(digests, null, 2) + '\n');

console.log('GATE PASS', JSON.stringify({
  policyDigest: decision.policyDigest,
  candidateDigest: decision.candidateDigest,
  evidenceDigest: decision.evidenceDigest,
  bindingDigest: decision.bindingDigest,
  acceptedEvidenceIds: decision.acceptedEvidenceIds,
  coverage: decision.coverage,
  evidenceDigests: { x86_64: evidenceX86.digest, arm64: evidenceArm.digest },
  evidenceLogDigests: { x86_64: evidenceX86.logDigest, arm64: evidenceArm.logDigest },
  armFacts: summary.evidenceFacts.arm64,
  x86Facts: summary.evidenceFacts.x86_64,
}, null, 2));
