#!/usr/bin/env node
// w849 — Device B local-model pool controller candidate (99ae873f) Local CI
// evidence builder + deterministic gate evaluation.
//
// LOCAL ONLY. Reads the raw arm64 capture written by
// w849-device-b-pool-gate-capture-arm64.mjs plus the copied Device B
// (x86_64) w848 evidence and the Lead-run Device B secret-scan raw file.
// Builds two commit-bound shall.localCI.evidence.v1 records, evaluates the
// locally-owned w849 policy with an explicit `now`, and writes
// policy/candidate/decision JSON under
// reports/evidence/device-b-git-gate-2026-12-25-r243/.
//
// Every count is re-parsed from raw output and asserted. No network, no
// GitHub, no push/fetch, no product edits.
//
// Usage:
//   node scripts/local/w849-device-b-pool-gate-evidence.mjs --now=<ISO-8601>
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
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r243');

const CANDIDATE = '99ae873f3a131a23aa8c0a4d6522431452d15c76';
const CANDIDATE_TREE = '095b59947051617ad9f8d68e3404e9efa742ede8';
const PARENT = 'aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5';
const BASE = 'aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5';
const BASE_TREE = 'ebe1eb78a7aaa310363fe9eca2bdbc7a230fa54e';
const BRANCH = 'swarm/device-b-local-model-pool-controller';
const VERIFY_REF = 'refs/w849-verify/device-b-local-model-pool-controller';
const CANDIDATE_ID = 'cand-device-b-local-model-pool-controller-99ae873f';
const POLICY_ID = 'w849-device-b-local-model-pool-controller-local-gate-2026-12-26';
const TASK_ID = 'DEVICE-B-LOCAL-MODEL-POOL-CONTROLLER';
const OWNER_ID = 'device-b-w848';
const REVIEWER_ID = 'w849-independent-verifier';
const OWNER_ACTOR = 'local-owner-w849';
const X86_SUITE = 'device-b-local-model-pool-controller-x86_64';
const ARM_SUITE = 'device-b-local-model-pool-controller-arm64-w849';
const SOURCE_REL = 'packages/shall-product/src/localModelPoolController.js';
const TEST_REL = 'packages/shall-product/test/localModelPoolController.test.js';
const CONCURRENCY_TEST_REL = 'packages/shall-product/test/localModelConcurrencyPolicy.test.js';
const BROKER_TEST_REL = 'packages/shall-product/test/localModelWorkerBroker.test.js';
const X86_SECRET_SCAN_SHA256 = '8db9a1ed2ccbc449f08ae8d16b91ba16954b0f7693c909f85c8481ee4f8fc486';
const X86_TEST_STDOUT_SHA256 = '4cd71b8b06a92373e37bc5d6108a772d05f89041d7c5506bcd6c8c927b28121e';
const X86_ALL_SUITES_STDOUT_SHA256 = '78103e2e797f0b808c95e671680b6b12eda5e21a7a24830ffa582cd2b12917c6';
const X86_BUNDLE_SHA256 = 'ca901b61919a54738569bc643e303c23cce633fa1f5156cfda361362b8a13be7';
const X86_EVIDENCE_SHA256 = '8a3381547dcf48181e1d06aaaa9d69d78d38074c19240ab4cbd84a7b176882b0';
const X86_MANIFEST_SHA256 = '95c3017b6993de5d7d18637e2290d8d636dd845719e0c1c7c1f098fa3a0c49c5';
const X86_DIFF_SHA256 = '038f5302154ec190d6f78dab2a548d6d83fb37428a8603ee952872256be31ef9';
const SOURCE_SHA256 = 'b6423a987fb483c812f8a9a52f636ec0b31f16b81c7082cef25f43dde1b55209';
const TEST_SHA256 = 'a76e91d531fc0d93b43ce79fb4abf5ae02b81448695887b9500d84fd61fb856e';
const SOURCE_LINES = 1149;
const TEST_LINES = 1451;
const SOURCE_BYTES = 51281;
const TEST_BYTES = 58169;
const EXPECTED_TESTS = 71;
const EXPECTED_COMBINED_TESTS = 217;
const EXPECTED_SCAN_FILES = 3693;
const X86_TEST_DURATION_MS = 173.013621;
const X86_TEST_WALL_MS = 243;
const X86_COMBINED_DURATION_MS = 193.564354;
const X86_COMBINED_WALL_MS = 581;

const CONFIG_PATHS = ['package.json', 'apps/local-runtime/package.json', 'packages/shall-policy/package.json', 'packages/shall-product/package.json'];
const LOCK_PATHS = ['package-lock.json'];
const FRESHNESS_MS = 24 * 60 * 60 * 1000;
const AUTH_TTL_MS = 12 * 60 * 60 * 1000;
const RUNTIME = Object.freeze({ node: 'v24.15.0' });
const PURITY_CHECK_NAMES = [
  'importsOnlySiblingPureModules', 'importsConcurrencyPlanner', 'importsWorkerBroker',
  'noDynamicImport', 'noReexportsFrom', 'noRequire', 'noClockOrRandomness', 'noTimers',
  'noNetwork', 'noFilesystem', 'noSubprocess', 'noMiscGlobalAccess',
  'declaresSideEffectsFalse', 'declaresAdvisoryOnly', 'declaresSpawnsWorkersFalse',
  'declaresPerformsActionsFalse', 'declaresMeasuredSpeedupNull',
  'exportsTick', 'exportsResolver', 'exportsAlias', 'injectsNow',
];

const nowArg = process.argv.find((arg) => arg.startsWith('--now='))?.slice('--now='.length);
if (!nowArg) {
  console.error('usage: node scripts/local/w849-device-b-pool-gate-evidence.mjs --now=<ISO-8601>');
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
assert(headBranch === 'swarm/device-b-pool-controller-gate', `worker branch ${headBranch}`);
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

const armUnit = armRuns.find((run) => run.id === 'local-model-pool-controller-unit');
assert(armUnit, 'arm64 unit run present');
const armUnitParsed = parseNodeTestCounts(armUnit._stdout);
assert(armUnitParsed.tests === EXPECTED_TESTS && armUnitParsed.pass === EXPECTED_TESTS && armUnitParsed.fail === 0 && armUnitParsed.cancelled === 0 && armUnitParsed.skipped === 0 && armUnitParsed.todo === 0, `arm64 parsed unit counts: ${JSON.stringify(armUnitParsed)}`);
assert(armUnit.tests === armUnitParsed.tests && armUnit.pass === armUnitParsed.pass && armUnit.fail === armUnitParsed.fail && armUnit.skipped === armUnitParsed.skipped && armUnit.todo === armUnitParsed.todo, 'arm64 runs.json counts equal raw stdout');
assert(Math.abs(armUnit.durationMs - armUnitParsed.durationMs) < 0.001, `arm64 duration ${armUnit.durationMs} vs ${armUnitParsed.durationMs}`);
assert((armUnit._stdout.match(/^✔ /gm) || []).length === EXPECTED_TESTS, `arm64 raw stdout has ${EXPECTED_TESTS} check-mark lines`);
assert(armUnit.command === `node --test ${TEST_REL}`, `arm64 unit command ${armUnit.command}`);

const armCombined = armRuns.find((run) => run.id === 'local-model-pool-controller-combined');
assert(armCombined, 'arm64 combined sibling run present');
const armCombinedParsed = parseNodeTestCounts(armCombined._stdout);
assert(armCombinedParsed.tests === EXPECTED_COMBINED_TESTS && armCombinedParsed.pass === EXPECTED_COMBINED_TESTS && armCombinedParsed.fail === 0 && armCombinedParsed.cancelled === 0 && armCombinedParsed.skipped === 0 && armCombinedParsed.todo === 0, `arm64 parsed combined counts: ${JSON.stringify(armCombinedParsed)}`);
assert(armCombined.tests === armCombinedParsed.tests && armCombined.pass === armCombinedParsed.pass && armCombined.fail === armCombinedParsed.fail, 'arm64 runs.json combined counts equal raw stdout');
assert(Math.abs(armCombined.durationMs - armCombinedParsed.durationMs) < 0.001, `arm64 combined duration ${armCombined.durationMs} vs ${armCombinedParsed.durationMs}`);
assert((armCombined._stdout.match(/^✔ /gm) || []).length === EXPECTED_COMBINED_TESTS, `arm64 combined raw stdout has ${EXPECTED_COMBINED_TESTS} check-mark lines`);
assert(armCombined.command === `node --test ${CONCURRENCY_TEST_REL} ${BROKER_TEST_REL} ${TEST_REL}`, `arm64 combined command ${armCombined.command}`);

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
const armPurityChecks = armPurityDoc.checks;
for (const name of PURITY_CHECK_NAMES) assert(armPurityChecks[name] === true, `arm64 purity check ${name} true`);
assert(armPurityDoc.importSources.length === 2 && armPurityDoc.importSources.includes('./localModelConcurrencyPolicy.js') && armPurityDoc.importSources.includes('./localModelWorkerBroker.js'), 'arm64 purity records only the two sibling imports');

const armHost = JSON.parse(readFileSync(join(armDir, 'host-facts.json'), 'utf8'));
assert(armHost.unameMachine === 'arm64' && armHost.nodeProcessArch === 'arm64' && armHost.nodePlatform === 'darwin', 'arm64 host facts arch');
assert(armHost.osProductVersion === '27.0.1' && armHost.osBuildVersion === '26A434' && armHost.node === 'v24.15.0', 'arm64 host facts OS/node');
assert(armHost.candidate.sha === CANDIDATE && armHost.candidate.tree === CANDIDATE_TREE && armHost.candidate.parent === PARENT && armHost.candidate.base === BASE, 'arm64 host-facts candidate binding');
assert(armHost.candidate.baseTree === BASE_TREE, 'arm64 host-facts base tree binding');

const armStartedAt = armRuns.map((r) => r.startedAt).sort()[0];
const armEndedAt = armRuns.map((r) => r.endedAt).sort().at(-1);
const armLogDigest = sha256(readFileSync(join(armDir, armRunsDoc.runLog)));

const armChecks = [
  { id: 'local-model-pool-controller-unit', category: 'test', status: 'pass', mandatory: true,
    message: `node --test ${TEST_REL}; tests ${EXPECTED_TESTS}; pass ${EXPECTED_TESTS}; fail 0; skipped 0; duration_ms ${armUnit.durationMs}; exit 0 (arm64/raw/local-model-pool-controller-unit.stdout.txt)` },
  { id: 'local-model-pool-controller-combined-suite', category: 'test', status: 'pass', mandatory: true,
    message: `node --test ${CONCURRENCY_TEST_REL} ${BROKER_TEST_REL} ${TEST_REL}; tests ${EXPECTED_COMBINED_TESTS}; pass ${EXPECTED_COMBINED_TESTS}; fail 0; skipped 0; duration_ms ${armCombined.durationMs}; exit 0; 69+77+71 (arm64/raw/local-model-pool-controller-combined.stdout.txt)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'arm64 node --check on both new files exit 0 (src rc=0; test rc=0); no stdout/stderr (arm64/raw/syntax-check-src.*, arm64/raw/syntax-check-test.*)' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `node scripts/secret-scan.mjs exit 0; ${armSecret.scannedFiles} tracked text files scanned, ${armSecret.findings} findings (arm64/raw/secret-scan.stdout.txt)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: `w849 purity static (comments stripped): 0 forbidden hits; localModelPoolController.js sha256 ${SOURCE_SHA256}; only the 2 unchanged pure sibling imports; sideEffects=false, advisoryOnly=true, spawnsWorkers=false, performsActions=false, measuredSpeedup=null; exports tickLocalModelPool + resolveLocalModelPoolPolicy + planLocalModelPool; injected input.now; no clock/random/timers/network/fs/subprocess/misc-global access (arm64/raw/purity-check.json)` },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: `arm64 host facts: uname -m ${armHost.unameMachine}; node process.arch ${armHost.nodeProcessArch}; macOS ${armHost.osProductVersion} (${armHost.osBuildVersion}); node ${armHost.node}; hostname ${armHost.hostname}; worktree HEAD verified ${CANDIDATE}` },
];
armChecks.forEach(assertMessageFits);

const evidenceArm = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-99ae873f-arm64-m5-controller',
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
//    w848 evidence plus the Lead-run Device B secret-scan raw file.
// ---------------------------------------------------------------------------
const x86Dir = join(EV, 'x86_64');
const x86Raw = join(x86Dir, 'raw');
const x86EvidenceBuf = readFileSync(join(x86Raw, 'evidence.json'));
assert(sha256Hex(x86EvidenceBuf) === X86_EVIDENCE_SHA256, 'w848 evidence.json sha256');
const x86Evidence = JSON.parse(x86EvidenceBuf.toString('utf8'));
assert(x86Evidence.candidate.commit === CANDIDATE && x86Evidence.candidate.tree === CANDIDATE_TREE && x86Evidence.candidate.parent === PARENT, 'w848 evidence candidate/parent binding');
assert(x86Evidence.candidate.baseCommit === BASE && x86Evidence.candidate.commitsInRange === 1, 'w848 evidence base/commits binding');
assert(x86Evidence.candidate.branch === BRANCH, 'w848 evidence branch binding');
assert(x86Evidence.candidate.filesChanged === 2 && x86Evidence.candidate.insertions === 2600 && x86Evidence.candidate.deletions === 0 && x86Evidence.candidate.newFilesOnly === true, 'w848 evidence diff summary binding');
assert(x86Evidence.tests.runner === `/usr/local/bin/node --test ${TEST_REL}`, 'w848 evidence exact runner command');
assert(x86Evidence.tests.exitCode === 0 && x86Evidence.tests.tests === EXPECTED_TESTS && x86Evidence.tests.pass === EXPECTED_TESTS && x86Evidence.tests.fail === 0 && x86Evidence.tests.cancelled === 0 && x86Evidence.tests.skipped === 0 && x86Evidence.tests.todo === 0, 'w848 evidence unit counts');
assert(x86Evidence.tests.nodeVersion === 'v24.15.0', 'w848 evidence node version');
assert(x86Evidence.tests.stderrBytes === 0, 'w848 evidence unit stderr bytes');
assert(x86Evidence.tests.durationMs === X86_TEST_DURATION_MS, `w848 evidence duration ${x86Evidence.tests.durationMs}`);
assert(x86Evidence.tests.wallMs === X86_TEST_WALL_MS, `w848 evidence wall ${x86Evidence.tests.wallMs}`);
assert(x86Evidence.allSuites.command === `/usr/local/bin/node --test ${CONCURRENCY_TEST_REL} ${BROKER_TEST_REL} ${TEST_REL}`, 'w848 evidence combined command');
assert(x86Evidence.allSuites.tests === EXPECTED_COMBINED_TESTS && x86Evidence.allSuites.pass === EXPECTED_COMBINED_TESTS && x86Evidence.allSuites.fail === 0 && x86Evidence.allSuites.cancelled === 0 && x86Evidence.allSuites.skipped === 0 && x86Evidence.allSuites.todo === 0, 'w848 evidence combined counts');
assert(x86Evidence.allSuites.exitCode === 0 && x86Evidence.allSuites.stderrBytes === 0, 'w848 evidence combined exit/stderr');
assert(x86Evidence.allSuites.durationMs === X86_COMBINED_DURATION_MS && x86Evidence.allSuites.wallMs === X86_COMBINED_WALL_MS, 'w848 evidence combined duration/wall');
assert(x86Evidence.allSuites.suiteTests['localModelConcurrencyPolicy.test.js'] === 69 && x86Evidence.allSuites.suiteTests['localModelWorkerBroker.test.js'] === 77 && x86Evidence.allSuites.suiteTests['localModelPoolController.test.js'] === 71, 'w848 evidence per-suite counts 69/77/71');
assert(x86Evidence.nodeCheck.sourceExit === 0 && x86Evidence.nodeCheck.testExit === 0, 'w848 evidence nodeCheck exits');
assert(x86Evidence.nodeCheck.outputBytes === 0, 'w848 evidence nodeCheck empty output');
assert(x86Evidence.purityStatic.sha256 === SOURCE_SHA256 && x86Evidence.purityStatic.bytes === SOURCE_BYTES, 'w848 evidence purity sha/bytes');
assert(Array.isArray(x86Evidence.purityStatic.forbiddenHits) && x86Evidence.purityStatic.forbiddenHits.length === 0, 'w848 evidence purity no forbidden hits');
assert(x86Evidence.purityStatic.importsOnlySiblingPureModules === true, 'w848 evidence purity sibling-only imports');
assert(x86Evidence.purityStatic.imports.length === 2 && x86Evidence.purityStatic.imports.includes('./localModelConcurrencyPolicy.js') && x86Evidence.purityStatic.imports.includes('./localModelWorkerBroker.js'), 'w848 evidence purity import list');
for (const [name, value] of Object.entries(x86Evidence.purityStatic.checks)) assert(value === true, `w848 evidence purity check ${name} true`);
assert(['declaredAdvisoryOnly', 'declaredSideEffectsFalse', 'declaredMeasuredSpeedupNull', 'exportedTick', 'exportedResolver', 'explicitNow', 'noAmbientIo'].every((n) => x86Evidence.purityStatic.checks[n] === true), 'w848 evidence purity check names present');
assert(x86Evidence.secretScan.exitCode === 0 && x86Evidence.secretScan.findings === 0 && x86Evidence.secretScan.output.includes(`${EXPECTED_SCAN_FILES} tracked text files, 0 findings`), 'w848 evidence secret scan facts');
assert(x86Evidence.bundle.sha256 === X86_BUNDLE_SHA256 && x86Evidence.bundle.headCommit === CANDIDATE && x86Evidence.bundle.requires === BASE && x86Evidence.bundle.bytes === 23544, 'w848 evidence bundle binding');
assert(x86Evidence.bundle.headRef === `refs/heads/${BRANCH}` && x86Evidence.bundle.verifiedLocally === true, 'w848 evidence bundle ref binding');
assert(x86Evidence.files.length === 2 && x86Evidence.files[0].path === SOURCE_REL && x86Evidence.files[0].sha256 === SOURCE_SHA256
  && x86Evidence.files[0].bytes === SOURCE_BYTES && x86Evidence.files[0].lines === SOURCE_LINES
  && x86Evidence.files[1].path === TEST_REL && x86Evidence.files[1].sha256 === TEST_SHA256
  && x86Evidence.files[1].bytes === TEST_BYTES && x86Evidence.files[1].lines === TEST_LINES, 'w848 evidence file hashes/lines/bytes');

const x86ManifestBuf = readFileSync(join(x86Raw, 'manifest.json'));
assert(sha256Hex(x86ManifestBuf) === X86_MANIFEST_SHA256, 'w848 manifest sha256');
const x86Manifest = JSON.parse(x86ManifestBuf.toString('utf8'));
assert(x86Manifest.deviceBCommit === CANDIDATE && x86Manifest.deviceBTree === CANDIDATE_TREE && x86Manifest.deviceBParent === PARENT && x86Manifest.baseCommit === BASE, 'w848 manifest candidate binding');
assert(x86Manifest.bundleSha256 === X86_BUNDLE_SHA256, 'w848 manifest bundle sha256');
assert(x86Manifest.files.length === 36, `w848 manifest file count ${x86Manifest.files.length}`);
const x86ManifestTestStdout = x86Manifest.files.find((f) => f.path === 'test-stdout.txt');
assert(x86ManifestTestStdout && x86ManifestTestStdout.sha256 === X86_TEST_STDOUT_SHA256 && x86ManifestTestStdout.bytes === 5738, 'w848 manifest test-stdout sha256/bytes');
const x86ManifestAllSuites = x86Manifest.files.find((f) => f.path === 'all-suites-stdout.txt');
assert(x86ManifestAllSuites && x86ManifestAllSuites.sha256 === X86_ALL_SUITES_STDOUT_SHA256, 'w848 manifest all-suites-stdout sha256');
for (const f of x86Manifest.files) {
  const buf = readFileSync(join(x86Raw, f.path));
  assert(sha256Hex(buf) === f.sha256 && buf.length === f.bytes, `w848 manifest file hash/size ${f.path}`);
}
assert(sha256Hex(readFileSync(join(x86Dir, 'device-b-local-model-pool-controller.bundle'))) === X86_BUNDLE_SHA256, 'copied x86 bundle equals manifest bundle sha256');
assert(sha256Hex(readFileSync(join(x86Raw, 'device-b-local-model-pool-controller.bundle'))) === X86_BUNDLE_SHA256, 'raw x86 bundle equals manifest bundle sha256');
assert(sha256Hex(readFileSync(join(x86Raw, 'diff.patch'))) === X86_DIFF_SHA256 && readFileSync(join(x86Raw, 'diff.patch')).length === 113151, 'w848 diff sha256/bytes');

const x86TestStdout = readFileSync(join(x86Raw, 'test-stdout.txt'), 'utf8');
assert(sha256Hex(Buffer.from(x86TestStdout, 'utf8')) === X86_TEST_STDOUT_SHA256, 'x86 test-stdout sha256 equals w848 manifest');
const x86TestParsed = parseNodeTestCounts(x86TestStdout);
assert(x86TestParsed.tests === EXPECTED_TESTS && x86TestParsed.pass === EXPECTED_TESTS && x86TestParsed.fail === 0 && x86TestParsed.cancelled === 0 && x86TestParsed.skipped === 0 && x86TestParsed.todo === 0, `x86 parsed unit counts: ${JSON.stringify(x86TestParsed)}`);
assert(x86TestParsed.durationMs === x86Evidence.tests.durationMs, 'x86 duration equals evidence.json');
assert((x86TestStdout.match(/^✔ /gm) || []).length === EXPECTED_TESTS, `x86 raw stdout has ${EXPECTED_TESTS} check-mark lines`);
assert(x86Evidence.tests.wallMs === X86_TEST_WALL_MS && readFileSync(join(x86Raw, 'test-wall-ms.txt'), 'utf8').trim() === String(X86_TEST_WALL_MS), `x86 wall ms ${X86_TEST_WALL_MS}`);
assert(readFileSync(join(x86Raw, 'test-exit.txt'), 'utf8').trim() === '0', 'x86 test-exit.txt says 0');
assert(readFileSync(join(x86Raw, 'test-stderr.txt')).length === 0, 'x86 raw stderr file empty');

const x86AllSuitesStdout = readFileSync(join(x86Raw, 'all-suites-stdout.txt'), 'utf8');
assert(sha256Hex(Buffer.from(x86AllSuitesStdout, 'utf8')) === X86_ALL_SUITES_STDOUT_SHA256, 'x86 all-suites-stdout sha256 equals w848 manifest');
const x86AllSuitesParsed = parseNodeTestCounts(x86AllSuitesStdout);
assert(x86AllSuitesParsed.tests === EXPECTED_COMBINED_TESTS && x86AllSuitesParsed.pass === EXPECTED_COMBINED_TESTS && x86AllSuitesParsed.fail === 0 && x86AllSuitesParsed.cancelled === 0 && x86AllSuitesParsed.skipped === 0 && x86AllSuitesParsed.todo === 0, `x86 parsed combined counts: ${JSON.stringify(x86AllSuitesParsed)}`);
assert(x86AllSuitesParsed.durationMs === x86Evidence.allSuites.durationMs, 'x86 combined duration equals evidence.json');
assert((x86AllSuitesStdout.match(/^✔ /gm) || []).length === EXPECTED_COMBINED_TESTS, `x86 combined raw stdout has ${EXPECTED_COMBINED_TESTS} check-mark lines`);
assert(readFileSync(join(x86Raw, 'all-suites-exit.txt'), 'utf8').trim() === '0', 'x86 all-suites-exit.txt says 0');
assert(readFileSync(join(x86Raw, 'all-suites-stderr.txt')).length === 0, 'x86 all-suites stderr file empty');
assert(readFileSync(join(x86Raw, 'all-suites-wall-ms.txt'), 'utf8').trim() === String(X86_COMBINED_WALL_MS), 'x86 all-suites wall ms');

const x86NodeCheck = readFileSync(join(x86Raw, 'node-check.txt'), 'utf8');
assert(x86NodeCheck === 'source_exit=0\ntest_exit=0\n', 'x86 node-check.txt exact content');
assert(x86Evidence.nodeCheck.sourceExit === 0 && x86Evidence.nodeCheck.testExit === 0 && x86Evidence.nodeCheck.outputBytes === 0, 'x86 nodeCheck evidence facts');

const x86Purity = JSON.parse(readFileSync(join(x86Raw, 'purity-check.txt'), 'utf8'));
assert(x86Purity.sha256 === SOURCE_SHA256 && x86Purity.bytes === SOURCE_BYTES, 'x86 purity source binding');
assert(Array.isArray(x86Purity.forbiddenHits) && x86Purity.forbiddenHits.length === 0, 'x86 purity forbiddenHits []');
assert(x86Purity.importsOnlySiblingPureModules === true && x86Purity.imports.length === 2, 'x86 purity sibling-only imports');
for (const name of ['declaredAdvisoryOnly', 'declaredSideEffectsFalse', 'declaredMeasuredSpeedupNull', 'exportedTick', 'exportedResolver', 'explicitNow', 'noAmbientIo']) {
  assert(x86Purity.checks[name] === true, `x86 purity check ${name} true`);
}
assert(readFileSync(join(x86Raw, 'purity-check-exit.txt'), 'utf8').trim() === '0', 'x86 purity-check exit 0');
assert(readFileSync(join(x86Raw, 'purity-check-stderr.txt')).length === 0, 'x86 purity stderr empty');

const x86SecretLocalRaw = readFileSync(join(x86Raw, 'secret-scan.txt'), 'utf8');
assert(x86SecretLocalRaw.includes(`secret scan passed: ${EXPECTED_SCAN_FILES} tracked text files, 0 findings (current tree only)`), 'x86 local secret-scan raw counts');
assert(readFileSync(join(x86Raw, 'secret-scan-exit.txt'), 'utf8').trim() === '0', 'x86 secret-scan exit file 0');
assert(readFileSync(join(x86Raw, 'secret-scan-stderr.txt')).length === 0, 'x86 secret-scan stderr empty');

const x86SecretBuffer = readFileSync(join(x86Raw, 'w849-b-secret-scan.txt'));
const x86SecretDigest = sha256Hex(x86SecretBuffer);
assert(x86SecretDigest === X86_SECRET_SCAN_SHA256, `x86 secret-scan sha256 ${x86SecretDigest}`);
const x86Secret = x86SecretBuffer.toString('utf8');
assert(x86Secret.includes(`COMMIT=${CANDIDATE} TREE=${CANDIDATE_TREE}`), 'x86 secret-scan candidate/tree binding');
assert(/^HOST=Mohameds-MBP ARCH=x86_64 NODE=v24\.15\.0$/m.test(x86Secret), 'x86 secret-scan host binding');
const x86SecretMatch = x86Secret.match(/^secret scan passed: (\d+) tracked text files, (\d+) findings \(current tree only\)\s*$/m);
assert(x86SecretMatch && Number(x86SecretMatch[2]) === 0 && Number(x86SecretMatch[1]) === EXPECTED_SCAN_FILES, `x86 secret-scan 0 findings / ${EXPECTED_SCAN_FILES} files`);
const x86SecretStart = x86Secret.match(/^START_UTC=(.+)$/m)?.[1]?.trim();
const x86SecretEnd = x86Secret.match(/^END_UTC=(.+)$/m)?.[1]?.trim();
assert(x86SecretStart === '2026-12-26T06:32:40Z' && x86SecretEnd === '2026-12-26T06:32:42Z', 'x86 secret-scan START/END UTC');
assert(/^SECRET_SCAN_RC=0$/m.test(x86Secret), 'x86 secret-scan rc line');

// Device B commit timestamp anchor from raw commit.txt (recorded by w848).
const x86CommitRaw = readFileSync(join(x86Raw, 'commit.txt'), 'utf8');
assert(x86CommitRaw.includes(CANDIDATE) && x86CommitRaw.includes(CANDIDATE_TREE) && x86CommitRaw.includes(PARENT), 'x86 commit raw candidate/tree/parent');
const x86CommitDateRaw = x86CommitRaw.split('\n').find((line) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/.test(line.trim()));
assert(x86CommitDateRaw, 'x86 CommitDate line present');
assert(iso(Date.parse(x86CommitDateRaw)) === iso(Date.parse(x86Evidence.candidate.committedAt)), `x86 raw date ${x86CommitDateRaw} equals evidence.json committedAt`);
assert(iso(Date.parse(x86CommitDateRaw)) === '2026-12-26T06:30:51.000Z', 'x86 commit time normalized');
// Device B original stdout has no wall-clock start/end. Use actual recorded
// anchors for a documented bracket: commit time (after unit/syntax runs) and
// the Lead's Device B secret-scan END_UTC (last x86 check).
const x86StartedAt = iso(Date.parse(x86CommitDateRaw));
const x86EndedAt = x86SecretEnd;
assert(x86StartedAt === '2026-12-26T06:30:51.000Z' && Date.parse(x86EndedAt) === Date.parse('2026-12-26T06:32:42Z'), `x86 bracket anchors ${x86StartedAt} ${x86EndedAt}`);
assert(NOW_MS >= Date.parse(x86EndedAt), 'x86 evidence ended before gate now');
assert(NOW_MS - Date.parse(x86EndedAt) <= FRESHNESS_MS, 'x86 evidence within 24h');
assert(NOW_MS - Date.parse(armEndedAt) <= FRESHNESS_MS, 'arm64 evidence within 24h');
assert(Date.parse(armStartedAt) >= Date.parse(x86EndedAt), 'arm64 capture happened after the Lead B scan');

const x86Checks = [
  { id: 'local-model-pool-controller-unit', category: 'test', status: 'pass', mandatory: true,
    message: `Device B w848: node --test ${TEST_REL}; tests ${EXPECTED_TESTS}; pass ${EXPECTED_TESTS}; fail 0; skipped 0; duration_ms ${x86TestParsed.durationMs}; exit 0 (x86_64/raw/test-stdout.txt sha256 ${X86_TEST_STDOUT_SHA256.slice(0, 12)}…)` },
  { id: 'local-model-pool-controller-combined-suite', category: 'test', status: 'pass', mandatory: true,
    message: `Device B w848: node --test ${CONCURRENCY_TEST_REL} ${BROKER_TEST_REL} ${TEST_REL}; tests ${EXPECTED_COMBINED_TESTS}; pass ${EXPECTED_COMBINED_TESTS}; fail 0; skipped 0; duration_ms ${x86AllSuitesParsed.durationMs}; exit 0; 69+77+71 (x86_64/raw/all-suites-stdout.txt sha256 ${X86_ALL_SUITES_STDOUT_SHA256.slice(0, 12)}…)` },
  { id: 'syntax-check', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w848: node --check both new files exit 0 (node-check.txt source_exit=0 test_exit=0); evidence nodeCheck.outputBytes 0; no stdout/stderr captured' },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true,
    message: `Lead-run Device B secret scan at exact candidate/tree: node scripts/secret-scan.mjs exit 0; START_UTC ${x86SecretStart} END_UTC ${x86SecretEnd}; ${EXPECTED_SCAN_FILES} tracked text files, 0 findings (x86_64/raw/w849-b-secret-scan.txt sha256 ${x86SecretDigest.slice(0, 12)}…)` },
  { id: 'purity-static', category: 'security', status: 'pass', mandatory: true,
    message: 'Device B w848 purity static: forbiddenHits [], importsOnlySiblingPureModules true; imports only ./localModelConcurrencyPolicy.js + ./localModelWorkerBroker.js (unchanged siblings); declared advisoryOnly/sideEffects false/measuredSpeedup null; exportedTick + exportedResolver + explicitNow + noAmbientIo true (x86_64/raw/purity-check.txt)' },
  { id: 'native-architecture-confirmed', category: 'architecture', status: 'pass', mandatory: true,
    message: 'Device B x86_64 host: Mohameds-MBP (vanthor-intel-worker); node v24.15.0; x86_64 raw evidence.json / commit.txt / w849-b-secret-scan.txt (HOST=Mohameds-MBP ARCH=x86_64)' },
];
x86Checks.forEach(assertMessageFits);

const evidenceX86 = createLocalCIEvidence({
  schema: 'shall.localCI.evidence.v1', version: 1,
  evidenceId: 'ev-99ae873f-x86_64-vanthor-intel-worker',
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
  requiredTests: ['local-model-pool-controller-unit'],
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
    id: 'review-w849-independent-verifier-99ae873f',
    reviewerId: REVIEWER_ID, role: 'independent-verifier', state: 'approved',
    commitSha: CANDIDATE, at: NOW,
    kind: 'local-independent-verification',
    humanReview: false,
    basis: 'w849 independent arm64 reproduction of local-model-pool-controller-unit (71/71) and the combined sibling suite (69+77+71=217/217), both node --check, secret-scan (3693 files, 0 findings), purity static check (0 hits, 21/21 true); plus Device B w848 x86_64 evidence and Lead-run Device B secret-scan at the exact candidate/tree. Not a human review, not a signature.',
  }],
  mergeAuthorization: {
    authorizationId: 'owner-auth-w849-device-b-local-model-pool-controller-99ae873f',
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
  assert(c && c.evidence >= 1 && c.tests['local-model-pool-controller-unit'] === true
    && c.security['syntax-check'] === true && c.security['secret-scan'] === true
    && c.architecture['native-architecture-confirmed'] === true, `required coverage true for ${arch}: ${JSON.stringify(c)}`);
}
assert(decision.decision === 'pass' && decision.allowed === true, `gate decision ${decision.decision}: ${JSON.stringify(decision.findingCodes)}`);

const evidenceValidation = {
  schema: 'w849.device-b-local-model-pool-controller-gate.evidence-validation.v1',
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
  schema: 'w849.device-b-local-model-pool-controller-gate.digests.v1',
  generatedAt: new Date().toISOString(),
  candidate: { sha: CANDIDATE, tree: CANDIDATE_TREE, parent: PARENT, base: BASE, baseTree: BASE_TREE, branch: BRANCH, candidateId: CANDIDATE_ID },
  sourceFiles: {
    [SOURCE_REL]: { sha256: SOURCE_SHA256, lines: SOURCE_LINES, bytes: SOURCE_BYTES },
    [TEST_REL]: { sha256: TEST_SHA256, lines: TEST_LINES, bytes: TEST_BYTES },
  },
  bundle: { file: 'x86_64/device-b-local-model-pool-controller.bundle', sha256: X86_BUNDLE_SHA256 },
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
  w848ManifestSha256: X86_MANIFEST_SHA256,
  files: null,
};

const summary = {
  schema: 'w849.device-b-local-model-pool-controller-gate.gate-evaluation.v1',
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
    note: 'Device B original stdout has no explicit wall-clock start/end. startedAt is the actual Device B commit timestamp (w848 commit.txt date 2026-12-26T10:30:51+04:00 = 2026-12-26T06:30:51Z; the unit/combined/syntax runs completed before the commit). endedAt is END_UTC from the Lead-run Device B secret-scan raw output (the last x86 check; START_UTC 2026-12-26T06:32:40Z). This is a documented bracket of actual recorded anchors, not exact per-command wall-clock times. Node reports duration_ms 173.013621 (unit) / 193.564354 (combined); the scan ran 06:32:40Z..06:32:42Z. w848 evidence recordedAt is 2026-12-26T06:32:08Z.',
  },
  policyScope: {
    requiredTests: policy.requiredTests,
    requiredSecurityChecks: policy.requiredSecurityChecks,
    requiredArchitectureChecks: policy.requiredArchitectureChecks,
    requiredArchitectures: policy.requiredArchitectures,
    requiredSuites: policy.requiredSuites,
    extraEvidenceChecksNotRequiredByPolicy: ['purity-static', 'local-model-pool-controller-combined-suite'],
    excludedFromPolicy: [
      'full L4 suite (not run; task instruction says no full L4)',
      'line-pin/static tests (not run; candidate adds two new files only, no existing tracked file changed)',
      'runtime/API wiring tests (module is a new pure standalone library, not imported by runtime code)',
      'package-wide test suites (not run; w848 ran only the new test file plus the three-suite sibling combination)',
    ],
  },
  notes: [
    'Policy coverage is per declared required checks only; the gate PASS is not a full-suite green claim.',
    'w848 Device B evidence covered local-model-pool-controller-unit (71/71), the sibling combined suite (217/217), node --check both files, purity and secret scan; Lead supplied the actual Device B secret-scan rerun at the exact candidate/tree 2026-12-26T06:32:40Z..06:32:42Z (3693 files, 0 findings, sha256 8db9a1ed…).',
    'w849 independent arm64 capture covered the same new suite 71/71 and combined 217/217, both node --check, actual secret-scan 3693 files / 0 findings, and purity 0 hits.',
    'Reviews/authorization are explicit local synthetic records: reviewer w849-independent-verifier (modeled independent arm64 verification, not a human) and local owner actor local-owner-w849; not external identities, not signatures.',
    'Evidence digest proves self-consistency only (no hardware/device signature).',
    'Candidate 99ae873f is one commit above base; its cumulative base..candidate diff is two added files (1149-line pure pool controller module + 1451-line test). It imports only the unchanged sibling pure modules localModelConcurrencyPolicy.js and localModelWorkerBroker.js.',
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
