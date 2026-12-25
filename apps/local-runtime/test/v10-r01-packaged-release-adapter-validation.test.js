// V10 R01 / P0-10 — independent packaged release-provenance adapter validation (SW-415).
//
// Opt-in only; the default run is skipped:
//
//   SHALL_V10_PACKAGED_RELEASE_ADAPTER=1 node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js
//
// SHALL_V10_PACKAGED_RELEASE_ADAPTER_EVIDENCE may override the evidence path.
//
// Independent validation only: no source, packaging script, adapter, evaluator
// or existing test is modified. New files only.
//
// What it does:
//   - builds a disposable REAL macOS Development app in a temp directory with
//     scripts/package-macos-dmg.sh --channel development --no-dmg --port <temp>
//     (explicit temp output + explicit free loopback port, no DMG, no install);
//   - verifies package manifest / package-info / bundled package.json /
//     Info.plist / live health all report version 0.1.0 and the source was clean
//     at build time;
//   - starts the packaged runtime briefly with the app's OWN bundled Node and
//     fetches the real loopback /api/v1/health payload (no external network);
//   - runs a driver with the app's OWN bundled Node that imports the PACKAGED
//     releaseProvenanceAdapter.js (not the repo copy) and calls
//     collectReleaseProvenanceObservations + mapReleaseProvenanceInput +
//     evaluateReleaseProvenanceFromObservations against the real package files:
//     runtimeKind packaged, help packaged true, all present version facts
//     0.1.0, zero contradictions, overall status Unknown/Limited/Blocked (never
//     Verified) because artifact/migration/flags/available/tested/test receipt
//     are absent, and signing is honestly Limited / signing_ad_hoc;
//   - tampers copies of help metadata (unverified-package + contradiction) and
//     version metadata (version_disagreement + Mismatched/unverified);
//   - runs the repo-checkout observer: source-checkout / Unknown / never
//     Verified, with build/commit/channel/artifact/signing/test receipt missing;
//   - proves the package tree is unchanged after collection, the packaged
//     adapter source has no write/network/child-process/ambient-clock call and
//     the driver's guarded fetch is never called;
//   - stops the runtime, removes the temp package/app/home and writes evidence
//     before assertions carry out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  collectReleaseProvenanceObservations,
  mapReleaseProvenanceInput,
  evaluateReleaseProvenanceFromObservations,
} from '../src/releaseProvenanceAdapter.js';
import { CHANNELS } from '../../../scripts/v64-package-helpers.mjs';

const RUN = process.env.SHALL_V10_PACKAGED_RELEASE_ADAPTER === '1';
const SKIP = RUN
  ? false
  : 'opt-in V10 R01 packaged release-provenance adapter validation: set SHALL_V10_PACKAGED_RELEASE_ADAPTER=1';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const PACKAGE_SCRIPT = path.join(REPO_ROOT, 'scripts/package-macos-dmg.sh');
const EVIDENCE_RAW = process.env.SHALL_V10_PACKAGED_RELEASE_ADAPTER_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW
  ? path.resolve(process.cwd(), EVIDENCE_RAW)
  : path.join(REPO_ROOT, 'reports/evidence/v10-r01-packaged-release-adapter-validation-2026-12-23.json');

const BASE_COMMIT = 'd064e956cfc678736efa69cd7dfbd54c528d9721';
const TIMELINE = Object.freeze({ treeId: 'tree-5b69afa374319480', tasks: Object.freeze(['SW-415', 'P0-10', 'R01']) });
const WORKTREE_NAME = path.basename(REPO_ROOT);

const EXPECTED_VERSION = '0.1.0';
const EXPECTED_BUILD = '301';
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const APP_NAME = 'Vanthor Dev';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sha256File = (filePath) => sha256(readFileSync(filePath));
const tail = (value, n = 4000) => (typeof value === 'string' ? value.slice(-n) : '');

// Run-environment identity: the expected branch and worktree path come from the
// checkout this test actually runs in -- never an author-specific branch or
// worktree name. The positive gates and the tamper-negative controls below use
// these same two predicates, so a wrong branch/path is proven to fail.
function branchMatchesRun(declaredBranch, actualBranch) {
  return typeof actualBranch === 'string' && declaredBranch === actualBranch;
}

function worktreeMatchesActualRoot(candidateRoot, actualTopLevel) {
  if (typeof candidateRoot !== 'string' || candidateRoot.length === 0) return false;
  if (typeof actualTopLevel !== 'string' || actualTopLevel.length === 0) return false;
  try {
    return realpathSync(candidateRoot) === realpathSync(actualTopLevel);
  } catch {
    return false;
  }
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => {
    probe.once('error', rejectListen);
    probe.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

function portBindable(port) {
  return new Promise((resolve) => {
    const probe = createNetServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Deterministic, content-free snapshot (path + type + size + mtime). */
function snapshotTree(root) {
  const entries = [];
  const visit = (dir, rel) => {
    const children = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of children) {
      const full = path.join(dir, entry.name);
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      const info = lstatSync(full);
      if (info.isSymbolicLink()) {
        entries.push({ path: next, type: 'symlink', target: readlinkSync(full) });
      } else if (info.isDirectory()) {
        entries.push({ path: next, type: 'dir' });
        visit(full, next);
      } else {
        entries.push({ path: next, type: 'file', size: info.size, mtimeMs: Math.floor(info.mtimeMs) });
      }
    }
  };
  visit(root, '');
  return entries;
}

function snapshotSummary(entries) {
  return {
    entryCount: entries.length,
    fileCount: entries.filter((entry) => entry.type === 'file').length,
    symlinkCount: entries.filter((entry) => entry.type === 'symlink').length,
    digest: sha256(JSON.stringify(entries)),
  };
}

// Executed by the PACKAGED bundled Node binary (Contents/Helpers/node). It
// imports the PACKAGED adapter module; no repo source path is loaded there.
const DRIVER_SOURCE = [
  '// V10 R01 SW-415 - packaged release-provenance adapter driver (bundled Node).',
  "import { readFileSync, writeFileSync } from 'node:fs';",
  "import path from 'node:path';",
  "import { pathToFileURL } from 'node:url';",
  '',
  'const configPath = process.argv[2];',
  "const config = JSON.parse(readFileSync(configPath, 'utf8'));",
  '',
  'let fetchCalls = 0;',
  'globalThis.fetch = async () => {',
  '  fetchCalls += 1;',
  "  throw new Error('fetch is disabled in the SW-415 packaged-release adapter driver');",
  '};',
  '',
  "const adapterUrl = pathToFileURL(path.join(config.moduleRoot, 'apps', 'local-runtime', 'src', 'releaseProvenanceAdapter.js')).href;",
  'const adapter = await import(adapterUrl);',
  '',
  'function versionFactsOf(o) {',
  '  return {',
  '    packageJson: o.runtime?.packageJsonVersion ?? null,',
  '    cli: o.runtime?.cliVersion ?? null,',
  '    health: o.health?.version ?? null,',
  '    diagnosticsRuntime: o.diagnostics?.runtimeVersion?.observedRuntime ?? null,',
  '    diagnosticsPackage: o.diagnostics?.runtimeVersion?.observedPackage ?? null,',
  '    packageInfo: o.packageInfo?.version ?? null,',
  '    packageManifest: o.packageManifest?.version ?? null,',
  '  };',
  '}',
  '',
  'const results = {};',
  'for (const scenario of config.scenarios) {',
  '  const collectOptions = {',
  '    now: config.now,',
  '    runtimeRoot: scenario.runtimeRoot,',
  '    health: scenario.health,',
  '    executablePath: scenario.executablePath,',
  '    packageManifestPath: scenario.packageManifestPath,',
  '  };',
  '  if (scenario.packageInfoPath) collectOptions.packageInfoPath = scenario.packageInfoPath;',
  '  if (scenario.helpMetadataPath) collectOptions.helpMetadataPath = scenario.helpMetadataPath;',
  '  const observations = adapter.collectReleaseProvenanceObservations(collectOptions);',
  '  const mapped = adapter.mapReleaseProvenanceInput(observations, { now: config.now });',
  '  const evaluated = adapter.evaluateReleaseProvenanceFromObservations(observations, {',
  '    now: config.now,',
  '    ...(scenario.policy ? { policy: scenario.policy } : {}),',
  '  });',
  '  results[scenario.name] = {',
  '    observations: {',
  '      schema: observations.schema,',
  '      version: observations.version,',
  '      capturedAt: observations.capturedAt,',
  '      runtimeKind: observations.runtimeKind,',
  '      runtime: observations.runtime,',
  '      help: observations.help,',
  '      packageInfo: observations.packageInfo,',
  '      packageManifest: observations.packageManifest,',
  '      packageManifestSha256: observations.packageManifestSha256,',
  '      artifact: observations.artifact,',
  '      health: observations.health,',
  '      diagnostics: observations.diagnostics,',
  '      readiness: observations.readiness,',
  '      updateStatus: observations.updateStatus,',
  '      backupReceipts: observations.backupReceipts,',
  '      channelSettings: observations.channelSettings,',
  '      executablePath: observations.executablePath,',
  '      attestations: observations.attestations,',
  '    },',
  '    versionFacts: versionFactsOf(observations),',
  '    mapped: {',
  '      schema: mapped.schema,',
  '      version: mapped.version,',
  '      readOnly: mapped.readOnly,',
  '      runtimeKind: mapped.runtimeKind,',
  '      capturedAt: mapped.capturedAt,',
  '      evaluatedAt: mapped.evaluatedAt,',
  '      input: mapped.input,',
  '      contradictions: mapped.contradictions,',
  '      missing: mapped.missing,',
  '      limitationCount: mapped.limitations.length,',
  '    },',
  '    status: evaluated.status,',
  '    verified: evaluated.verified,',
  '    reportStatus: evaluated.report.status,',
  '    reportVerified: evaluated.report.verified,',
  '    exactCandidateMatch: evaluated.report.exactCandidateMatch,',
  '    checks: evaluated.report.checks.map((check) => ({',
  '      id: check.id,',
  '      status: check.status,',
  '      reasonCode: check.reasonCode ?? null,',
  '      findingCodes: check.findings.map((finding) => finding.code),',
  '    })),',
  '    remedies: evaluated.report.remedies.map((remedy) => ({ checkId: remedy.checkId, code: remedy.code })),',
  '  };',
  '}',
  '',
  "writeFileSync(config.resultPath, JSON.stringify({ schema: 'shall.w415.releaseProvenancePackagedDriver.v1', fetchCalls, resultCount: Object.keys(results).length, results }, null, 2));",
  '',
  'process.exit(0);',
].join('\n') + '\n';

test('V10 R01 packaged release-provenance adapter validation — real temp Development app, packaged module, tamper + source-checkout controls', {
  skip: SKIP,
  timeout: 900_000,
}, async (t) => {
  const startedAt = new Date().toISOString();
  const evaluations = [];
  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-r01-packaged-release-adapter-validation-2026-12-23',
    kind: 'v10-r01-packaged-release-adapter-validation',
    workstream: 'V10 R01 / P0-10 — independent packaged macOS Development release-provenance adapter validation',
    task: 'SW-415 / P0-10 / R01',
    worker: WORKTREE_NAME,
    branch: null,
    worktree: WORKTREE_NAME,
    baseCommit: BASE_COMMIT,
    timeline: TIMELINE,
    generatedAt: null,
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_PACKAGED_RELEASE_ADAPTER=1',
    command: 'SHALL_V10_PACKAGED_RELEASE_ADAPTER=1 node --test --test-reporter=spec apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js',
        'docs/implementation/workstreams/v10-r01-packaged-release-adapter-validation.md',
        'reports/evidence/v10-r01-packaged-release-adapter-validation-2026-12-23.json',
      ],
      existingFilesModified: false,
      sourceEdits: false,
      runtimeCodeModified: false,
      packagingScriptModified: false,
      independentVerificationOnly: true,
    },
    environment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      release: os.release(),
      arch: os.arch(),
      cpu: (os.cpus()[0]?.model ?? 'unknown').trim(),
      logicalCpus: os.cpus().length,
      availableParallelism: typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length,
      totalMemoryGiB: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
      loadAvgAtStart: os.loadavg().map((v) => Math.round(v * 10_000) / 10_000),
    },
    tests: {
      file: 'apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js',
      optIn: RUN,
      defaultRun: 'node --test apps/local-runtime/test/v10-r01-packaged-release-adapter-validation.test.js (1 skipped, exit 0 without SHALL_V10_PACKAGED_RELEASE_ADAPTER=1)',
      thisRun: 'opt-in real temp Development app build + packaged bundled-Node release-provenance adapter validation (SHALL_V10_PACKAGED_RELEASE_ADAPTER=1)',
    },
    repository: null,
    packageBuild: null,
    package: null,
    packagedRuntime: null,
    driver: null,
    cleanPackage: null,
    tamper: null,
    missingFactsControl: null,
    repoCheckout: null,
    readOnly: null,
    network: null,
    cleanup: null,
    evaluations,
    result: null,
    error: null,
    limits: [
      'Disposable macOS Development --channel development --no-dmg temp app built from this worktree (a descendant of base d064e956): not a DMG, not notarized, not a clean-install/upgrade target, not a Windows claim.',
      'The validation exercises only the read-only release-provenance adapter + pure evaluator. The adapter remains unwired into app routes/UI and this is not a release qualification.',
      'The temp app was built on an explicit free loopback port. Evaluation passes policy.channelPlan.development.port = that same temp port (bundleId/profileName defaults unchanged); with the default port 3996 the port_channel_mismatch check would fire even though the build is a legitimate temp-port Development build.',
      'Only the real /api/v1/health payload was captured from the briefly started packaged runtime over loopback. Owner-auth routes, diagnostics/readiness payloads, native WKWebView/launcher UI and GUI behaviour are not exercised.',
      'Build/commit/channel on the clean package come only from the observed package-info.json / package-manifest.json bytes. On the repo checkout observer those facts (and artifact/signing/test receipt) remain missing; nothing is inferred.',
      'Ad-hoc signed only: no Developer ID, notarization, Gatekeeper or signature-team identity. The manifest codesignVerified=true is the packaging script\'s existing ad-hoc verify result, not release approval.',
      'The package source commit recorded in the manifest is the actual HEAD of this worktree at build time (trackedDirty=false); it is not a release tag or qualification.',
      'No DMG means artifactSha256/manifestDmgSha256 are null; there is no test receipt, available/tested attestation, database migration or effective-flags observation. Those gaps keep the overall status Unknown/Limited/Blocked and never Verified.',
    ],
  };

  let tempBase = '';
  let port = null;
  let runtimePid = null;
  let runtimeStarted = false;
  let runtimeStop = null;
  let realNode = '';
  let cliPath = '';
  let cliProfilePath = '';
  let runtimeEnv = null;
  let snapshotBefore = null;
  let snapshotAfter = null;

  const hostTokens = () => {
    const tokens = [REPO_ROOT];
    if (tempBase) {
      tokens.push(tempBase);
      try { tokens.push(realpathSync(tempBase)); } catch { /* not present yet */ }
    }
    try {
      tokens.push(os.tmpdir());
      tokens.push(realpathSync(os.tmpdir()));
    } catch { /* best-effort */ }
    return [...new Set(tokens)]
      .filter((token) => typeof token === 'string' && token.length > 1)
      .sort((a, b) => b.length - a.length);
  };

  const scrubString = (value) => {
    let out = value;
    for (const token of hostTokens()) {
      out = out.split(token).join(token === REPO_ROOT ? '<repo>' : '<temp>');
    }
    return out;
  };

  const scrubValue = (value) => {
    if (typeof value === 'string') return scrubString(value);
    if (Array.isArray(value)) return value.map(scrubValue);
    if (value && typeof value === 'object') {
      const out = {};
      for (const [key, entry] of Object.entries(value)) out[key] = scrubValue(entry);
      return out;
    }
    return value;
  };

  const evaluate = (group, name, ok, detail = null) => {
    evaluations.push({
      group,
      name,
      ok: ok === true,
      detail: detail === null || detail === undefined ? null : scrubValue(detail),
    });
    return ok === true;
  };

  const git = (args) => spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 });
  const checkOf = (scenario, id) => (scenario.checks ?? []).find((check) => check.id === id) ?? null;
  const codesOf = (scenario, id) => checkOf(scenario, id)?.findingCodes ?? [];
  const contradiction = (scenario, code) => (scenario.mapped?.contradictions ?? []).find((entry) => entry.code === code) ?? null;

  try {
    // ---- 0. Environment + clean starting point ----------------------------
    // Expected identity is derived from THIS checkout: the real git top-level
    // and `git branch --show-current`, not an author branch/worktree name.
    const head = git(['rev-parse', 'HEAD']);
    const branch = git(['branch', '--show-current']);
    const toplevel = git(['rev-parse', '--show-toplevel']);
    const trackedDirtyStart = git(['status', '--porcelain', '--untracked-files=no']);
    const headSha = head.status === 0 ? head.stdout.trim() : '';
    const actualBranch = branch.status === 0 ? branch.stdout.trim() : '';
    const gitTopLevel = toplevel.status === 0 ? toplevel.stdout.trim() : '';
    const worktreeVerified = worktreeMatchesActualRoot(REPO_ROOT, gitTopLevel);
    const baseIsAncestor = git(['merge-base', '--is-ancestor', BASE_COMMIT, 'HEAD']).status === 0;
    // Negative controls: the same predicates that gate the real manifest/run
    // must reject a branch or path other than the one this run observes.
    const wrongBranchRejected = branchMatchesRun(`${actualBranch}-not-this-run`, actualBranch) === false;
    const wrongWorktreeRejected = worktreeMatchesActualRoot(path.dirname(REPO_ROOT), gitTopLevel) === false
      && worktreeMatchesActualRoot(path.join(path.dirname(REPO_ROOT), 'worker-000-not-this-worktree'), gitTopLevel) === false;
    evidence.branch = actualBranch;
    evidence.repository = {
      worktreeVerified,
      worktreeBasename: path.basename(REPO_ROOT),
      gitTopLevelBasename: gitTopLevel ? path.basename(gitTopLevel) : null,
      headAtStart: headSha,
      branchAtStart: actualBranch,
      baseCommit: BASE_COMMIT,
      baseIsAncestor,
      trackedDirtyAtStart: trackedDirtyStart.stdout.trim().length > 0,
      negativeControls: { wrongBranchRejected, wrongWorktreeRejected },
    };
    evaluate('repository', 'worktree is the actual git top-level/checked-out branch (base d064e956 is an ancestor) with no tracked modifications; wrong branch/path negative controls are rejected',
      head.status === 0
        && /^[0-9a-f]{40}$/.test(headSha)
        && baseIsAncestor
        && branch.status === 0
        && worktreeVerified
        && wrongBranchRejected
        && wrongWorktreeRejected
        && trackedDirtyStart.stdout.trim().length === 0,
      evidence.repository);
    const swiftc = spawnSync('/usr/bin/xcrun', ['--find', 'swiftc'], { encoding: 'utf8' });
    const npm = spawnSync('npm', ['--version'], { encoding: 'utf8' });
    evaluate('environment', 'darwin with swiftc and npm available for the real Development package build',
      process.platform === 'darwin' && swiftc.status === 0 && npm.status === 0,
      { platform: process.platform, swiftc: swiftc.status, npm: npm.status });

    tempBase = mkdtempSync(path.join(os.tmpdir(), 'shall-w415-release-adapter-'));
    const outputDir = path.join(tempBase, 'out');
    const homeDir = path.join(tempBase, 'home');
    mkdirSync(homeDir, { recursive: true });
    port = await reserveLoopbackPort();

    // ---- 1. REAL temp Development app build (--no-dmg, explicit temp) ----
    const buildStarted = Date.now();
    const build = spawnSync('/bin/bash', [
      PACKAGE_SCRIPT,
      '--channel', 'development',
      '--output', outputDir,
      '--port', String(port),
      '--no-dmg',
      '--node', process.execPath,
    ], { cwd: REPO_ROOT, encoding: 'utf8', timeout: 600_000, maxBuffer: 12 * 1024 * 1024 });
    const buildTimedOut = build.error?.code === 'ETIMEDOUT';
    evidence.packageBuild = {
      tool: 'scripts/package-macos-dmg.sh',
      command: 'bash scripts/package-macos-dmg.sh --channel development --output <temp>/out --port <free loopback port> --no-dmg --node <build-time node>',
      exitCode: build.status,
      signal: build.signal ?? null,
      timedOut: buildTimedOut,
      durationMs: Date.now() - buildStarted,
      outputWasExplicitTempDirectory: true,
      portWasExplicitFreeLoopbackPort: true,
      dmgRequested: false,
      stdoutTail: scrubString(tail(build.stdout, 4000)),
      stderrTail: scrubString(tail(build.stderr, 4000)),
    };
    evaluate('package', 'package-macos-dmg.sh --channel development --no-dmg exits 0', build.status === 0 && !buildTimedOut,
      { exitCode: build.status, signal: build.signal ?? null, timedOut: buildTimedOut });
    evaluate('package', 'build printed only --no-dmg / staging summary (no DMG, no install)',
      !buildTimedOut
        && /DMG: not created \(--no-dmg\)/.test(build.stdout || '')
        && /Staging artifact only/.test(build.stdout || ''),
      { stdoutTail: scrubString(tail(build.stdout, 1200)) });
    if (build.status !== 0 || buildTimedOut) {
      throw new Error(`packaging failed (exit ${build.status}, timedOut=${buildTimedOut}): ${tail(build.stderr || build.stdout, 2000)}`);
    }

    // ---- 2. Package facts from the real files on disk --------------------
    const appDir = path.join(outputDir, CHANNELS.development.appFileName);
    const realAppDir = realpathSync(appDir);
    const realOutputDir = realpathSync(outputDir);
    const manifestPath = path.join(realOutputDir, 'package-manifest.json');
    const packageInfoPath = path.join(realAppDir, 'Contents', 'Resources', 'package-info.json');
    const runtimeRoot = realpathSync(path.join(realAppDir, 'Contents', 'Resources', 'runtime'));
    const launcherPath = path.join(realAppDir, 'Contents', 'MacOS', 'Shall');
    realNode = realpathSync(path.join(realAppDir, 'Contents', 'Helpers', 'node'));
    const helpMetadataPath = path.join(runtimeRoot, 'help', 'help-package.json');
    const helpSourcePath = path.join(runtimeRoot, 'docs', 'help', 'shall-help.v1.json');
    const helpBundlePath = path.join(runtimeRoot, 'help', 'help-bundle.json');
    const runtimePackageJsonPath = path.join(runtimeRoot, 'package.json');
    const adapterInPackagePath = path.join(runtimeRoot, 'apps', 'local-runtime', 'src', 'releaseProvenanceAdapter.js');
    const evaluatorInPackagePath = path.join(runtimeRoot, 'packages', 'shall-product', 'src', 'releaseProvenance.js');

    const manifestText = readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(manifestText);
    const manifestSha256 = sha256(manifestText);
    const packageInfoText = readFileSync(packageInfoPath, 'utf8');
    const packageInfo = JSON.parse(packageInfoText);
    const packagedPackageJson = JSON.parse(readFileSync(runtimePackageJsonPath, 'utf8'));
    const helpMetadataText = readFileSync(helpMetadataPath, 'utf8');
    const helpMetadata = JSON.parse(helpMetadataText);
    const plistRun = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(realAppDir, 'Contents', 'Info.plist')], { encoding: 'utf8' });
    const plist = plistRun.status === 0 ? JSON.parse(plistRun.stdout) : null;
    const cliSource = readFileSync(path.join(runtimeRoot, 'scripts', 'shall.mjs'), 'utf8');
    const cliVersionLiteral = /export\s+const\s+VERSION\s*=\s*['"]([^'"]+)['"]/.exec(cliSource)?.[1] ?? null;
    const dmgFiles = readdirSync(realOutputDir).filter((name) => name.endsWith('.dmg'));

    evidence.package = {
      channel: manifest.channel,
      appName: manifest.appName,
      bundleId: manifest.bundleId,
      version: manifest.version,
      build: manifest.build,
      port: manifest.port,
      profileName: manifest.profileName,
      manifestVersion: manifest.version,
      packageInfoVersion: packageInfo.version,
      runtimePackageJsonVersion: packagedPackageJson.version,
      cliVersionLiteral,
      plistShortVersion: plist?.CFBundleShortVersionString ?? null,
      plistBundleId: plist?.CFBundleIdentifier ?? null,
      plistBundleVersion: plist?.CFBundleVersion ?? null,
      manifestSigning: manifest.signing,
      manifestStagingOnly: manifest.stagingOnly,
      packageInfoSigning: packageInfo.signing,
      packageInfoStaging: packageInfo.staging,
      packageInfoDeveloperId: packageInfo.developerId,
      packageInfoNotarized: packageInfo.notarized,
      manifestCodesignVerified: manifest.verification?.codesignVerified ?? null,
      manifestHelpBundleVerified: manifest.verification?.helpBundle ?? null,
      manifestDmg: manifest.dmg ?? null,
      dmgFilesInOutput: dmgFiles,
      source: manifest.source,
      nodeVersion: manifest.node?.version ?? null,
      fileCount: manifest.app?.fileCount ?? null,
      totalBytes: manifest.app?.totalBytes ?? null,
      manifestSha256,
      packageInfoSha256: sha256(packageInfoText),
      helpMetadataSha256: sha256(helpMetadataText),
      helpMetadata: {
        schema: helpMetadata.schema,
        version: helpMetadata.version,
        sourceVersion: helpMetadata.source?.version ?? null,
        bundleVersion: helpMetadata.bundle?.version ?? null,
        exportDigest: helpMetadata.bundle?.exportDigest ?? null,
      },
      packagedAdapterSha256: sha256File(adapterInPackagePath),
      packagedEvaluatorSha256: sha256File(evaluatorInPackagePath),
      repoAdapterSha256: sha256File(path.join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'releaseProvenanceAdapter.js')),
      repoEvaluatorSha256: sha256File(path.join(REPO_ROOT, 'packages', 'shall-product', 'src', 'releaseProvenance.js')),
    };

    evaluate('package',
      'manifest / package-info / bundled runtime package.json / Info.plist / CLI literal all report 0.1.0',
      manifest.version === EXPECTED_VERSION
        && packageInfo.version === EXPECTED_VERSION
        && packagedPackageJson.version === EXPECTED_VERSION
        && plist?.CFBundleShortVersionString === EXPECTED_VERSION
        && cliVersionLiteral === EXPECTED_VERSION,
      {
        manifest: manifest.version, packageInfo: packageInfo.version,
        runtimePackageJson: packagedPackageJson.version, plist: plist?.CFBundleShortVersionString ?? null,
        cliLiteral: cliVersionLiteral,
      });
    const manifestBranchIsActual = branchMatchesRun(manifest.source?.branch, actualBranch);
    const tamperedManifestBranch = { ...manifest, source: { ...manifest.source, branch: `${actualBranch}-not-this-run` } };
    const wrongManifestBranchRejected = branchMatchesRun(tamperedManifestBranch.source.branch, actualBranch) === false;
    evaluate('package',
      'Development identity: channel development, app dev, bundle id dev, build 301, stagingOnly true, clean source declares the actual run branch and HEAD',
      manifest.channel === 'development'
        && manifest.appName === APP_NAME
        && manifest.bundleId === 'com.shall.controlcenter.dev'
        && manifest.build === EXPECTED_BUILD
        && manifest.stagingOnly === true
        && manifest.source?.trackedDirty === false
        && manifest.source?.commit === headSha
        && manifestBranchIsActual
        && wrongManifestBranchRejected,
      {
        channel: manifest.channel, appName: manifest.appName, build: manifest.build,
        source: manifest.source,
        actualRun: { branch: actualBranch, headSha },
        negativeControls: { wrongBranchRejected, wrongManifestBranchRejected, wrongWorktreeRejected },
      });
    evaluate('package',
      'staged ad-hoc signing is honest: manifest/package-info ad-hoc, developerId=false, notarized=false, staging=true, codesignVerified=true',
      manifest.signing?.mode === 'ad-hoc'
        && manifest.signing?.developerId === false
        && manifest.signing?.notarized === false
        && packageInfo.signing === 'ad-hoc'
        && packageInfo.developerId === false
        && packageInfo.notarized === false
        && packageInfo.staging === true
        && manifest.verification?.codesignVerified === true,
      { manifestSigning: manifest.signing, packageInfoSigning: packageInfo.signing, staging: packageInfo.staging, codesignVerified: manifest.verification?.codesignVerified });
    evaluate('package',
      'no DMG / artifact exists for this --no-dmg temp build (artifactSha256 must stay missing)',
      manifest.dmg === null && dmgFiles.length === 0,
      { manifestDmg: manifest.dmg ?? null, dmgFilesInOutput: dmgFiles });
    evaluate('package',
      'packaged adapter and evaluator bytes equal the repo sources under validation (packaged module is what runs)',
      evidence.package.packagedAdapterSha256 === evidence.package.repoAdapterSha256
        && evidence.package.packagedEvaluatorSha256 === evidence.package.repoEvaluatorSha256,
      {
        packagedAdapterSha256: evidence.package.packagedAdapterSha256,
        repoAdapterSha256: evidence.package.repoAdapterSha256,
        packagedEvaluatorSha256: evidence.package.packagedEvaluatorSha256,
        repoEvaluatorSha256: evidence.package.repoEvaluatorSha256,
      });

    // ---- 3. Start the REAL packaged runtime with its bundled Node -------
    const env = { HOME: homeDir, PATH: SYSTEM_PATH, LANG: 'en_US.UTF-8', TMPDIR: tempBase };
    const printed = spawnSync(launcherPath, ['--print-config'], { encoding: 'utf8', env, timeout: 60_000 });
    const configPath = (printed.stdout || '').trim();
    const stateDir = path.dirname(configPath);
    cliProfilePath = path.join(stateDir, 'cli-profile-config');
    const configText = printed.status === 0 && existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    evaluate('runtime', 'launcher --print-config writes an isolated temp-HOME profile pointing at the bundled runtime and node',
      printed.status === 0
        && configPath.startsWith(path.join(homeDir, 'Library', 'Application Support', 'shall-control-center-dev'))
        && existsSync(path.join(stateDir, 'cli-profile-config'))
        && configText.includes(`SHALL_ROOT='${runtimeRoot}'`)
        && configText.includes(`SHALL_NODE_BIN='${realNode}'`)
        && configText.includes(`SHALL_PORT='${port}'`)
        && !configText.includes(REPO_ROOT),
      { exitCode: printed.status, configUnderTempHome: configPath.startsWith(homeDir), profileExists: existsSync(cliProfilePath) });
    if (printed.status !== 0 || !existsSync(cliProfilePath)) {
      throw new Error(`launcher --print-config failed (exit ${printed.status}): ${tail(printed.stderr, 1500)}`);
    }

    cliPath = path.join(runtimeRoot, 'scripts', 'shall.mjs');
    runtimeEnv = { ...env, SHALL_STATE_DIR: stateDir };
    const start = spawnSync(realNode, [
      cliPath, 'start', '--profile-config', cliProfilePath, '--port', String(port), '--timeout', '30000', '--json',
    ], { cwd: runtimeRoot, encoding: 'utf8', env: runtimeEnv, timeout: 90_000 });
    let started = null;
    try { started = JSON.parse((start.stdout || '').trim()); } catch { started = null; }
    if (started?.ok === true && started.state === 'running' && Number.isInteger(started.pid)) {
      runtimeStarted = true;
      runtimePid = started.pid;
    }
    evaluate('runtime', 'packaged runtime starts with its bundled Node on the explicit temp loopback port',
      start.status === 0
        && started?.ok === true
        && started?.state === 'running'
        && started?.port === port
        && realpathSync(started?.nodePath ?? '') === realNode
        && realpathSync(started?.repoRoot ?? '') === runtimeRoot
        && started?.pidFile?.startsWith(path.join(homeDir, 'Library', 'Application Support', 'shall-control-center-dev')),
      { exitCode: start.status, ok: started?.ok ?? null, state: started?.state ?? null, port: started?.port ?? null });
    if (!runtimeStarted) {
      throw new Error(`packaged runtime did not start (exit ${start.status}): ${tail(start.stderr || start.stdout, 2000)}`);
    }

    const healthResponse = await fetch(`http://127.0.0.1:${port}/api/v1/health`, {
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    const healthText = await healthResponse.text();
    let health = null;
    try { health = JSON.parse(healthText); } catch { health = null; }
    evaluate('runtime', 'live loopback /api/v1/health returns 200 with status ok, Development app name and version 0.1.0',
      healthResponse.status === 200
        && health?.status === 'ok'
        && health?.app === APP_NAME
        && health?.version === EXPECTED_VERSION,
      { httpStatus: healthResponse.status, status: health?.status ?? null, app: health?.app ?? null, version: health?.version ?? null });
    if (healthResponse.status !== 200 || health?.version !== EXPECTED_VERSION) {
      throw new Error(`packaged runtime health did not answer as expected (HTTP ${healthResponse.status})`);
    }
    evidence.packagedRuntime = {
      started: true,
      pid: runtimePid,
      port,
      bundledNodeIsBundledPath: true,
      runtimeRootIsPackagedRuntime: true,
      health: {
        httpStatus: healthResponse.status,
        status: health.status,
        app: health.app,
        version: health.version,
        time: health.time ?? null,
      },
    };

    // ---- 4. Tamper copies + driver config (never mutate the clean package) --
    const tamperDir = path.join(tempBase, 'tamper');
    const copyRuntimeSubset = (destRoot) => {
      mkdirSync(path.join(destRoot, 'scripts'), { recursive: true });
      mkdirSync(path.join(destRoot, 'docs'), { recursive: true });
      copyFileSync(runtimePackageJsonPath, path.join(destRoot, 'package.json'));
      copyFileSync(path.join(runtimeRoot, 'scripts', 'shall.mjs'), path.join(destRoot, 'scripts', 'shall.mjs'));
      cpSync(path.join(runtimeRoot, 'help'), path.join(destRoot, 'help'), { recursive: true });
      cpSync(path.join(runtimeRoot, 'docs', 'help'), path.join(destRoot, 'docs', 'help'), { recursive: true });
    };

    const helpTamperRoot = path.join(tamperDir, 'help-tamper', 'runtime');
    copyRuntimeSubset(helpTamperRoot);
    const helpTamperMetadataPath = path.join(helpTamperRoot, 'help', 'help-package.json');
    const helpTamperMetadata = JSON.parse(readFileSync(helpTamperMetadataPath, 'utf8'));
    const originalExportDigest = helpTamperMetadata.bundle.exportDigest;
    helpTamperMetadata.bundle.exportDigest = '0'.repeat(64);
    writeFileSync(helpTamperMetadataPath, `${JSON.stringify(helpTamperMetadata, null, 2)}\n`);

    const versionTamperRoot = path.join(tamperDir, 'version-tamper', 'runtime');
    copyRuntimeSubset(versionTamperRoot);
    const versionTamperPackageJsonPath = path.join(versionTamperRoot, 'package.json');
    const versionTamperPackageJson = JSON.parse(readFileSync(versionTamperPackageJsonPath, 'utf8'));
    versionTamperPackageJson.version = '9.9.9';
    writeFileSync(versionTamperPackageJsonPath, `${JSON.stringify(versionTamperPackageJson, null, 2)}\n`);

    const packageInfoTamperPath = path.join(tamperDir, 'package-info-9.9.9.json');
    const packageInfoTamper = JSON.parse(packageInfoText);
    packageInfoTamper.version = '9.9.9';
    writeFileSync(packageInfoTamperPath, `${JSON.stringify(packageInfoTamper, null, 2)}\n`);
    // Deliberately absent metadata paths: a real packaged runtime + real help
    // payload + real health, but no package-info/manifest observations at all.
    const absentPackageInfoPath = path.join(tamperDir, 'absent-package-info.json');
    const absentPackageManifestPath = path.join(tamperDir, 'absent-package-manifest.json');

    const now = new Date().toISOString();
    const policy = { channelPlan: { development: { port } } };
    const executablePath = launcherPath;
    const scenarios = [
      {
        name: 'clean-package',
        runtimeRoot,
        packageInfoPath,
        packageManifestPath: manifestPath,
        health,
        executablePath,
        policy,
      },
      {
        name: 'help-metadata-tampered',
        runtimeRoot: helpTamperRoot,
        packageInfoPath,
        packageManifestPath: manifestPath,
        health,
        executablePath,
        policy,
      },
      {
        name: 'runtime-package-json-version-tampered',
        runtimeRoot: versionTamperRoot,
        packageInfoPath,
        packageManifestPath: manifestPath,
        health,
        executablePath,
        policy,
      },
      {
        name: 'package-info-version-tampered',
        runtimeRoot,
        packageInfoPath: packageInfoTamperPath,
        packageManifestPath: manifestPath,
        health,
        executablePath,
        policy,
      },
      {
        name: 'packaged-without-package-metadata',
        runtimeRoot,
        packageInfoPath: absentPackageInfoPath,
        packageManifestPath: absentPackageManifestPath,
        health,
        executablePath,
        policy,
      },
    ];
    const driverSourcePath = path.join(tempBase, 'release-provenance-driver.mjs');
    const driverConfigPath = path.join(tempBase, 'release-provenance-driver-config.json');
    const driverResultPath = path.join(tempBase, 'release-provenance-driver-result.json');
    writeFileSync(driverSourcePath, DRIVER_SOURCE);
    writeFileSync(driverConfigPath, JSON.stringify({
      now,
      moduleRoot: runtimeRoot,
      resultPath: driverResultPath,
      scenarios,
    }, null, 2));

    // ---- 5. Read-only proof + packaged-module driver run -----------------
    snapshotBefore = snapshotSummary(snapshotTree(realAppDir));
    const repoStatusBeforeDriver = sha256(git(['status', '--porcelain', '--untracked-files=all']).stdout || '');
    const driverStarted = Date.now();
    const driverRun = spawnSync(realNode, [driverSourcePath, driverConfigPath], {
      cwd: tempBase,
      encoding: 'utf8',
      env: { HOME: homeDir, PATH: SYSTEM_PATH, LANG: 'en_US.UTF-8', TMPDIR: tempBase },
      timeout: 120_000,
      maxBuffer: 20 * 1024 * 1024,
    });
    let driverResult = null;
    try { driverResult = JSON.parse(readFileSync(driverResultPath, 'utf8')); } catch { driverResult = null; }
    snapshotAfter = snapshotSummary(snapshotTree(realAppDir));
    const repoStatusAfterDriver = sha256(git(['status', '--porcelain', '--untracked-files=all']).stdout || '');
    evidence.driver = {
      executedBy: 'Contents/Helpers/node (packaged bundled Node)',
      exitCode: driverRun.status,
      signal: driverRun.signal ?? null,
      durationMs: Date.now() - driverStarted,
      stdoutTail: scrubString(tail(driverRun.stdout, 2000)),
      stderrTail: scrubString(tail(driverRun.stderr, 3000)),
      moduleImportedFromPackagedRuntime: true,
      resultSchema: driverResult?.schema ?? null,
      resultCount: driverResult?.resultCount ?? null,
      fetchCalls: driverResult?.fetchCalls ?? null,
    };
    evaluate('driver', 'bundled-Node driver exits 0 and writes the packaged-module result',
      driverRun.status === 0 && driverResult?.resultCount === scenarios.length,
      { exitCode: driverRun.status, resultCount: driverResult?.resultCount ?? null });
    if (driverRun.status !== 0 || !driverResult) {
      throw new Error(`packaged adapter driver failed (exit ${driverRun.status}): ${tail(driverRun.stderr || driverRun.stdout, 2500)}`);
    }
    const clean = driverResult.results['clean-package'];
    const helpTampered = driverResult.results['help-metadata-tampered'];
    const versionTampered = driverResult.results['runtime-package-json-version-tampered'];
    const packageInfoTampered = driverResult.results['package-info-version-tampered'];
    const noMeta = driverResult.results['packaged-without-package-metadata'];
    evidence.cleanPackage = scrubValue(clean);
    evidence.tamper = {
      helpMetadata: { originalExportDigest, tamperedExportDigest: '0'.repeat(64), result: scrubValue(helpTampered) },
      runtimePackageJsonVersion: { tamperedVersion: '9.9.9', result: scrubValue(versionTampered) },
      packageInfoVersion: { tamperedVersion: '9.9.9', result: scrubValue(packageInfoTampered) },
    };
    evidence.missingFactsControl = scrubValue(noMeta);

    // ---- 6. Clean-package expectations ------------------------------------
    evaluate('clean-package', 'runtimeKind is packaged and help is packaged=true / verified with no problems',
      clean.observations.runtimeKind === 'packaged'
        && clean.mapped.runtimeKind === 'packaged'
        && clean.observations.help.metadataPresent === true
        && clean.observations.help.packaged === true
        && clean.observations.help.reason === 'verified'
        && clean.observations.help.problems.length === 0,
      { runtimeKind: clean.observations.runtimeKind, help: clean.observations.help });
    evaluate('clean-package', 'mapReleaseProvenanceInput is readOnly and preserves runtimeKind packaged',
      clean.mapped.readOnly === true && clean.mapped.runtimeKind === 'packaged',
      { readOnly: clean.mapped.readOnly, runtimeKind: clean.mapped.runtimeKind });

    const expectedVersionFacts = ['packageJson', 'cli', 'health', 'packageInfo', 'packageManifest'];
    const allExpectedFactsZeroOneZero = expectedVersionFacts.every((key) => clean.versionFacts[key] === EXPECTED_VERSION);
    const nonNullFacts = Object.entries(clean.versionFacts).filter(([, value]) => value !== null);
    evaluate('clean-package',
      'all present version facts (package.json, CLI, live health, package-info, package-manifest) are 0.1.0',
      allExpectedFactsZeroOneZero
        && nonNullFacts.every(([, value]) => value === EXPECTED_VERSION)
        && clean.versionFacts.diagnosticsRuntime === null
        && clean.versionFacts.diagnosticsPackage === null,
      clean.versionFacts);
    evaluate('clean-package', 'zero contradictions; no version_disagreement on the clean package',
      clean.mapped.contradictions.length === 0 && contradiction(clean, 'version_disagreement') === null,
      { contradictions: clean.mapped.contradictions });

    evaluate('clean-package', 'missing records are exactly available, tested and testReceipt (installed/running observed)',
      JSON.stringify(clean.mapped.missing.records) === JSON.stringify(['available', 'tested', 'testReceipt']),
      { records: clean.mapped.missing.records });
    evaluate('clean-package',
      'installed and running are missing exactly artifactSha256, databaseMigrationVersion and effectiveFlags',
      JSON.stringify(clean.mapped.missing.fields.installed) === JSON.stringify(['artifactSha256', 'databaseMigrationVersion', 'effectiveFlags'])
        && JSON.stringify(clean.mapped.missing.fields.running) === JSON.stringify(['artifactSha256', 'databaseMigrationVersion', 'effectiveFlags']),
      { installed: clean.mapped.missing.fields.installed, running: clean.mapped.missing.fields.running });

    evaluate('clean-package',
      'artifact / test receipt / available / tested / migration / flags stay missing (nothing is inferred)',
      clean.observations.artifact.sha256 === null
        && clean.observations.artifact.manifestDmgSha256 === null
        && clean.mapped.input.installed.artifactSha256 === undefined
        && clean.mapped.input.running.artifactSha256 === undefined
        && clean.mapped.input.installed.databaseMigrationVersion === undefined
        && clean.mapped.input.installed.effectiveFlags === undefined
        && clean.mapped.input.available === undefined
        && clean.mapped.input.tested === undefined
        && clean.mapped.input.testReceipt === undefined
        && clean.mapped.input.dockPin === undefined
        && manifest.dmg === null,
      {
        artifact: clean.observations.artifact,
        installedArtifactSha256: clean.mapped.input.installed.artifactSha256 ?? null,
        inputKeys: Object.keys(clean.mapped.input),
        inputInstalledKeys: Object.keys(clean.mapped.input.installed),
      });
    evaluate('clean-package',
      'build/commit/channel are present only from real package metadata (301 / manifest source commit / development)',
      clean.mapped.input.installed.build === EXPECTED_BUILD
        && clean.mapped.input.installed.commit === manifest.source.commit
        && clean.mapped.input.installed.channel === 'development'
        && clean.mapped.input.running.build === EXPECTED_BUILD
        && clean.mapped.input.running.commit === manifest.source.commit
        && clean.mapped.input.running.channel === 'development',
      {
        installed: {
          build: clean.mapped.input.installed.build,
          commit: clean.mapped.input.installed.commit,
          channel: clean.mapped.input.installed.channel,
        },
        manifestSource: manifest.source,
      });

    const cleanSigning = clean.mapped.input.installed.signing;
    evaluate('clean-package',
      'installed/running signing is honestly ad-hoc: developerId=false, notarized=false, codesign verified=true',
      cleanSigning?.kind === 'ad-hoc'
        && cleanSigning?.developerId === false
        && cleanSigning?.notarized === false
        && cleanSigning?.verified === true
        && clean.mapped.input.installed.signing?.kind === 'ad-hoc',
      { signing: cleanSigning });
    evaluate('clean-package', 'signing check is Limited with signing_ad_hoc and never Verified/unsigned',
      checkOf(clean, 'signing')?.status === 'Limited'
        && codesOf(clean, 'signing').includes('signing_ad_hoc')
        && !codesOf(clean, 'signing').includes('signing_unsigned'),
      checkOf(clean, 'signing'));

    evaluate('clean-package',
      'overall release status remains Unknown/Limited/Blocked and verified=false (never Verified)',
      ['Unknown', 'Limited', 'Blocked'].includes(clean.status)
        && clean.verified === false
        && clean.reportStatus !== 'Verified'
        && clean.reportVerified === false,
      { status: clean.status, verified: clean.verified, reportStatus: clean.reportStatus, reportVerified: clean.reportVerified });
    evaluate('clean-package',
      'observations check is Unknown with two observation_missing findings (available + tested)',
      checkOf(clean, 'observations')?.status === 'Unknown'
        && codesOf(clean, 'observations').filter((code) => code === 'observation_missing').length === 2,
      checkOf(clean, 'observations'));
    evaluate('clean-package',
      'update check is Unknown with available_missing (no available candidate was inferred)',
      checkOf(clean, 'update')?.status === 'Unknown'
        && codesOf(clean, 'update').includes('available_missing'),
      checkOf(clean, 'update'));
    evaluate('clean-package',
      'identity check is Unknown with candidate_incomplete (artifact/migration/flags gaps)',
      checkOf(clean, 'identity')?.status === 'Unknown'
        && codesOf(clean, 'identity').includes('candidate_incomplete'),
      checkOf(clean, 'identity'));
    evaluate('clean-package',
      'testReceipt check is Unknown with test_receipt_missing',
      checkOf(clean, 'testReceipt')?.status === 'Unknown'
        && codesOf(clean, 'testReceipt').includes('test_receipt_missing'),
      checkOf(clean, 'testReceipt'));
    evaluate('clean-package',
      'database check is Unknown with database_migration_missing',
      checkOf(clean, 'database')?.status === 'Unknown'
        && codesOf(clean, 'database').includes('database_migration_missing'),
      checkOf(clean, 'database'));
    evaluate('clean-package',
      'source check is Verified on the clean worktree and has no source_dirty finding',
      checkOf(clean, 'source')?.status === 'Verified'
        && clean.mapped.input.installed.source?.dirty === false
        && !codesOf(clean, 'source').includes('source_dirty'),
      { source: clean.mapped.input.installed.source, check: checkOf(clean, 'source') });
    evaluate('clean-package',
      'channelIsolation check is Verified under the recorded temp-port policy override',
      checkOf(clean, 'channelIsolation')?.status === 'Verified',
      checkOf(clean, 'channelIsolation'));

    evaluate('clean-package',
      'packageManifestSha256 / help metadata / source / bundle hashes equal the real on-disk package bytes',
      clean.observations.packageManifestSha256 === manifestSha256
        && clean.observations.help.metadataSha256 === sha256File(helpMetadataPath)
        && clean.observations.help.sourceSha256 === sha256File(helpSourcePath)
        && clean.observations.help.bundleSha256 === sha256File(helpBundlePath)
        && clean.observations.help.exportDigest === manifest.help.bundle.exportDigest,
      {
        packageManifestSha256Matches: clean.observations.packageManifestSha256 === manifestSha256,
        helpMetadataSha256Matches: clean.observations.help.metadataSha256 === sha256File(helpMetadataPath),
        helpSourceSha256Matches: clean.observations.help.sourceSha256 === sha256File(helpSourcePath),
        helpBundleSha256Matches: clean.observations.help.bundleSha256 === sha256File(helpBundlePath),
      });

    // ---- 7. Tamper expectations ------------------------------------------
    const helpTamperContradiction = contradiction(helpTampered, 'help_packaging_unverified');
    evaluate('tamper',
      'tampered help metadata yields runtimeKind unverified-package, help packaged=false with problems, contradiction help_packaging_unverified, status Mismatched and verified=false',
      helpTampered.observations.runtimeKind === 'unverified-package'
        && helpTampered.observations.help.metadataPresent === true
        && helpTampered.observations.help.packaged === false
        && helpTampered.observations.help.problems.length > 0
        && helpTampered.observations.help.problems.includes('bundle-digest-mismatch')
        && helpTamperContradiction !== null
        && helpTampered.status === 'Mismatched'
        && helpTampered.verified === false,
      {
        runtimeKind: helpTampered.observations.runtimeKind,
        help: helpTampered.observations.help,
        contradictions: helpTampered.mapped.contradictions,
        status: helpTampered.status,
        verified: helpTampered.verified,
      });
    const versionTamperContradiction = contradiction(versionTampered, 'version_disagreement');
    evaluate('tamper',
      'tampered runtime package.json version 9.9.9 yields version_disagreement (versions.packageJson=9.9.9), status Mismatched and verified=false',
      versionTamperContradiction !== null
        && versionTamperContradiction.versions?.packageJson === '9.9.9'
        && versionTampered.observations.help.packaged === true
        && versionTampered.status === 'Mismatched'
        && versionTampered.verified === false,
      {
        versions: versionTamperContradiction?.versions ?? null,
        contradictions: versionTampered.mapped.contradictions,
        status: versionTampered.status,
        verified: versionTampered.verified,
      });
    const packageInfoTamperContradiction = contradiction(packageInfoTampered, 'version_disagreement');
    evaluate('tamper',
      'tampered package-info version 9.9.9 yields version_disagreement (versions.packageInfo=9.9.9), status Mismatched and verified=false',
      packageInfoTamperContradiction !== null
        && packageInfoTamperContradiction.versions?.packageInfo === '9.9.9'
        && packageInfoTampered.status === 'Mismatched'
        && packageInfoTampered.verified === false,
      {
        versions: packageInfoTamperContradiction?.versions ?? null,
        contradictions: packageInfoTampered.mapped.contradictions,
        status: packageInfoTampered.status,
        verified: packageInfoTampered.verified,
      });

    // ---- 7b. Missing package metadata stays missing (no invented facts) ---
    evaluate('missing-facts',
      'real packaged runtime without package-info/manifest: build/commit/channel/artifact/signing/test receipt stay missing (installed absent)',
      noMeta.observations.runtimeKind === 'packaged'
        && noMeta.observations.help.packaged === true
        && noMeta.observations.packageInfo === null
        && noMeta.observations.packageManifest === null
        && noMeta.observations.packageManifestSha256 === null
        && noMeta.observations.artifact.sha256 === null
        && noMeta.observations.artifact.manifestDmgSha256 === null
        && noMeta.mapped.input.installed === undefined
        && ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'databaseMigrationVersion', 'effectiveFlags', 'signing']
          .every((field) => (noMeta.mapped.missing.fields.running ?? []).includes(field))
        && ['installed', 'available', 'tested', 'testReceipt'].every((role) => noMeta.mapped.missing.records.includes(role))
        && noMeta.mapped.input.testReceipt === undefined
        && noMeta.mapped.input.available === undefined
        && noMeta.mapped.input.tested === undefined
        && noMeta.mapped.contradictions.length === 0,
      {
        runtimeKind: noMeta.observations.runtimeKind,
        helpPackaged: noMeta.observations.help.packaged,
        versionFacts: noMeta.versionFacts,
        missing: noMeta.mapped.missing,
        contradictions: noMeta.mapped.contradictions,
        inputKeys: Object.keys(noMeta.mapped.input),
      });
    evaluate('missing-facts',
      'the missing-metadata packaged case is Unknown / verified=false and has no version_disagreement',
      noMeta.versionFacts.packageJson === EXPECTED_VERSION
        && noMeta.versionFacts.cli === EXPECTED_VERSION
        && noMeta.versionFacts.health === EXPECTED_VERSION
        && noMeta.versionFacts.packageInfo === null
        && noMeta.versionFacts.packageManifest === null
        && noMeta.mapped.contradictions.every((entry) => entry.code !== 'version_disagreement')
        && noMeta.status === 'Unknown'
        && noMeta.verified === false,
      { versionFacts: noMeta.versionFacts, status: noMeta.status, verified: noMeta.verified });

    // ---- 8. Repo-checkout observer (source-checkout / Unknown) -----------
    const repoNow = new Date().toISOString();
    const repoObs = collectReleaseProvenanceObservations({ now: repoNow, runtimeRoot: REPO_ROOT, health });
    const repoMapped = mapReleaseProvenanceInput(repoObs, { now: repoNow });
    const repoEvaluated = evaluateReleaseProvenanceFromObservations(repoObs, { now: repoNow });
    const repoFacts = {
      packageJson: repoObs.runtime.packageJsonVersion,
      cli: repoObs.runtime.cliVersion,
      health: repoObs.health?.version ?? null,
      packageInfo: repoObs.packageInfo?.version ?? null,
      packageManifest: repoObs.packageManifest?.version ?? null,
    };
    const repoRunningMissing = repoMapped.missing.fields.running ?? [];
    evidence.repoCheckout = scrubValue({
      runtimeRoot: repoObs.runtime.root,
      runtimeKind: repoObs.runtimeKind,
      help: repoObs.help,
      runtime: repoObs.runtime,
      versionFacts: repoFacts,
      contradictions: repoMapped.contradictions,
      missing: repoMapped.missing,
      inputKeys: Object.keys(repoMapped.input),
      installedPresent: repoMapped.input.installed !== undefined,
      running: repoMapped.input.running ? {
        version: repoMapped.input.running.version,
        hasBuild: repoMapped.input.running.build !== undefined,
        hasCommit: repoMapped.input.running.commit !== undefined,
        hasChannel: repoMapped.input.running.channel !== undefined,
        hasArtifactSha256: repoMapped.input.running.artifactSha256 !== undefined,
        hasSigning: repoMapped.input.running.signing !== undefined,
      } : null,
      status: repoEvaluated.status,
      verified: repoEvaluated.verified,
      checks: repoEvaluated.report.checks.map((check) => ({
        id: check.id,
        status: check.status,
        reasonCode: check.reasonCode ?? null,
        findingCodes: check.findings.map((finding) => finding.code),
      })),
    });
    evaluate('repo-checkout',
      'repo checkout observer returns runtimeKind source-checkout, help packaged=false, status Unknown and verified=false',
      repoObs.runtimeKind === 'source-checkout'
        && repoObs.help.packaged === false
        && repoEvaluated.status === 'Unknown'
        && repoEvaluated.verified === false,
      { runtimeKind: repoObs.runtimeKind, helpPackaged: repoObs.help.packaged, status: repoEvaluated.status, verified: repoEvaluated.verified });
    evaluate('repo-checkout',
      'no package-info/manifest is observed in the source checkout (installed absent, no version_disagreement)',
      repoObs.packageInfo === null
        && repoObs.packageManifest === null
        && repoObs.packageManifestSha256 === null
        && repoMapped.input.installed === undefined
        && repoMapped.contradictions.length === 0
        && repoFacts.packageInfo === null
        && repoFacts.packageManifest === null,
      { packageInfo: repoObs.packageInfo, packageManifest: repoObs.packageManifest, contradictions: repoMapped.contradictions });
    evaluate('repo-checkout',
      'missing build/commit/channel/artifact/signing/test receipt stay missing in the source-checkout running record',
      ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'databaseMigrationVersion', 'effectiveFlags', 'signing']
        .every((field) => repoRunningMissing.includes(field))
        && repoMapped.missing.records.includes('installed')
        && repoMapped.missing.records.includes('available')
        && repoMapped.missing.records.includes('tested')
        && repoMapped.missing.records.includes('testReceipt')
        && repoMapped.input.testReceipt === undefined
        && repoMapped.input.available === undefined
        && repoMapped.input.tested === undefined,
      { runningMissing: repoRunningMissing, missingRecords: repoMapped.missing.records });
    evaluate('repo-checkout',
      'present repo version facts are 0.1.0 and the source checkout has no version_disagreement',
      repoFacts.packageJson === EXPECTED_VERSION
        && repoFacts.cli === EXPECTED_VERSION
        && repoFacts.health === EXPECTED_VERSION
        && repoMapped.contradictions.every((entry) => entry.code !== 'version_disagreement'),
      repoFacts);

    // ---- 9. Read-only + zero-network evidence ----------------------------
    const adapterSource = readFileSync(adapterInPackagePath, 'utf8');
    const repoAdapterSource = readFileSync(path.join(REPO_ROOT, 'apps', 'local-runtime', 'src', 'releaseProvenanceAdapter.js'), 'utf8');
    const forbiddenAdapterApi = /writeFileSync|appendFileSync|mkdirSync|renameSync|unlinkSync|rmSync|openSync|createWriteStream|child_process|node:sqlite|node:http|node:net|Date\.now|new Date\(\s*\)|Math\.random|fetch\s*\(/;
    const adapterScan = {
      packagedAdapterHasNoWriteNetworkChildProcessOrAmbientClockCall: !forbiddenAdapterApi.test(adapterSource),
      repoAdapterHasNoWriteNetworkChildProcessOrAmbientClockCall: !forbiddenAdapterApi.test(repoAdapterSource),
    };
    const snapshotUnchanged = snapshotBefore.digest === snapshotAfter.digest
      && snapshotBefore.entryCount === snapshotAfter.entryCount;
    evidence.readOnly = {
      appSnapshotBefore: snapshotBefore,
      appSnapshotAfter: snapshotAfter,
      appSnapshotUnchanged: snapshotUnchanged,
      repoStatusDigestBeforeDriver: repoStatusBeforeDriver,
      repoStatusDigestAfterDriver: repoStatusAfterDriver,
      repoStatusUnchangedDuringDriver: repoStatusBeforeDriver === repoStatusAfterDriver,
      adapterSourceScan: adapterScan,
    };
    evaluate('read-only', 'entire packaged app tree is unchanged after collect/map/evaluate (no file writes)', snapshotUnchanged,
      { before: snapshotBefore, after: snapshotAfter });
    evaluate('read-only', 'repo git status is unchanged across the driver run', repoStatusBeforeDriver === repoStatusAfterDriver,
      { before: repoStatusBeforeDriver, after: repoStatusAfterDriver });
    evaluate('read-only', 'packaged and repo adapter sources contain no write/network/child-process/sqlite/ambient-clock call',
      adapterScan.packagedAdapterHasNoWriteNetworkChildProcessOrAmbientClockCall
        && adapterScan.repoAdapterHasNoWriteNetworkChildProcessOrAmbientClockCall,
      adapterScan);
    evidence.network = {
      adapterFetchCallsUnderThrowingFetch: driverResult.fetchCalls,
      driverFetchGuarded: true,
      networkCallsObservedByAdapter: driverResult.fetchCalls,
      onlyNetworkUsedByValidation: 'loopback GET http://127.0.0.1:<temp port>/api/v1/health',
      externalNetworkWrites: 0,
    };
    evaluate('network', 'packaged adapter makes zero fetch calls (guarded throwing fetch never invoked)',
      driverResult.fetchCalls === 0,
      { fetchCalls: driverResult.fetchCalls });
  } catch (error) {
    evidence.error = {
      name: error && error.name ? String(error.name) : 'Error',
      message: scrubString(String(error && error.message ? error.message : error)).slice(0, 4000),
    };
  } finally {
    // ---- 10. Stop runtime + cleanup the disposable package/app/home ------
    if (runtimeStarted && runtimePid) {
      const stop = spawnSync(realNode, [
        cliPath, 'stop', '--profile-config', cliProfilePath, '--timeout', '10000', '--json',
      ], { encoding: 'utf8', env: runtimeEnv, timeout: 40_000 });
      let stopJson = null;
      try { stopJson = JSON.parse((stop.stdout || '').trim()); } catch { stopJson = null; }
      runtimeStop = {
        exitCode: stop.status,
        ok: stopJson?.ok ?? null,
        stopped: stopJson?.stopped ?? null,
        pid: stopJson?.pid ?? runtimePid,
      };
      if (pidAlive(runtimePid)) {
        try { process.kill(runtimePid, 'SIGTERM'); } catch { /* best-effort only */ }
      }
      runtimeStarted = false;
    }
    let removed = false;
    try {
      if (tempBase) rmSync(tempBase, { recursive: true, force: true });
      removed = !tempBase || !existsSync(tempBase);
    } catch {
      removed = false;
    }
    let portFree = null;
    try { portFree = port ? await portBindable(port) : null; } catch { portFree = false; }
    const stoppedAlive = runtimePid ? pidAlive(runtimePid) : false;
    evidence.cleanup = {
      runtimeStop,
      runtimePidAliveAfterStop: stoppedAlive,
      tempBaseRemoved: removed === true,
      tempBaseExistsAfterCleanup: tempBase ? existsSync(tempBase) : false,
      appPathExistsAfterCleanup: tempBase ? existsSync(path.join(tempBase, 'out')) : false,
      homePathExistsAfterCleanup: tempBase ? existsSync(path.join(tempBase, 'home')) : false,
      portBindableAfterCleanup: portFree,
      lingeringListenerObserved: portFree === false,
      note: 'Runtime was stopped with the packaged CLI; the explicit temp directory (package/app/home/state) was removed recursively; the reserved loopback port is bindable again.',
    };
    evaluate('cleanup', 'packaged runtime stopped and the loopback port is bindable again',
      runtimePid === null || (runtimeStop?.ok === true && stoppedAlive === false && portFree === true),
      { stop: runtimeStop, pidAlive: stoppedAlive, portBindable: portFree });
    evaluate('cleanup', 'temp package/app/home directory is removed after the run',
      removed === true && tempBase !== '' && !existsSync(tempBase),
      { tempBaseRemoved: removed === true });

    // ---- 11. Evidence hygiene, then write before assertions --------------
    evidence.finishedAt = new Date().toISOString();
    evidence.generatedAt = evidence.finishedAt;
    evidence.environment.loadAvgAtEnd = os.loadavg().map((v) => Math.round(v * 10_000) / 10_000);

    const serializedForCheck = scrubString(JSON.stringify(evidence));
    const noHostPaths = !serializedForCheck.includes(REPO_ROOT)
      && !serializedForCheck.includes('/Users/')
      && !serializedForCheck.includes('/var/folders/')
      && !serializedForCheck.includes('/private/var/');
    const credentialPattern = /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[A-Za-z0-9]{20,})/;
    evaluate('evidence', 'serialized evidence contains no host temp/repo absolute path and no credential-like token',
      noHostPaths && !credentialPattern.test(serializedForCheck),
      { noHostPaths, credentialPatternPresent: credentialPattern.test(serializedForCheck) });

    const failed = evaluations.filter((entry) => !entry.ok);
    evidence.evaluations = evaluations;
    evidence.result = {
      ok: evidence.error === null && failed.length === 0,
      failedEvaluations: failed.map((entry) => `${entry.group}: ${entry.name}`),
      verdict: evidence.error !== null
        ? `ERROR: ${evidence.error.message}`
        : failed.length
          ? `FAIL: ${failed.map((entry) => `${entry.group}: ${entry.name}`).join('; ')}`
          : 'PASS',
      totalEvaluations: evaluations.length,
      failedEvaluationCount: failed.length,
      driverResultCount: evidence.driver?.resultCount ?? 0,
      honesty: 'Independent read-only adapter validation only; not a release qualification, signature, notarization or install claim.',
    };
    evidence.ok = evidence.result.ok;
    mkdirSync(path.dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${scrubString(JSON.stringify(evidence, null, 2))}\n`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }

  if (evidence.error) {
    throw new Error(`V10 R01 packaged release-provenance adapter validation error: ${evidence.error.message}`);
  }
  assert.equal(evidence.result.failedEvaluationCount, 0,
    `V10 R01 packaged release-provenance adapter validation gates failed: ${evidence.result.failedEvaluations.join('; ')}`);
});
