import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK_IDS,
  CHECK_TITLES,
  CHECK_STATUSES,
  OVERALL_LABELS,
  OVERALL_STATUSES,
  RUNTIME_DIAGNOSTICS_KIND,
  RUNTIME_DIAGNOSTICS_SCHEMA_VERSION,
  RUNTIME_DIAGNOSTICS_LIMITS,
  RuntimeDiagnosticsError,
  evaluateRuntimeDiagnostics,
  validateRuntimeSnapshot,
  validateRuntimeDiagnosticsReport,
  serializeRuntimeDiagnostics,
  parseRuntimeDiagnostics,
} from '../src/runtimeDiagnostics.js';

// Synthetic paths only. Spaces are intentional; the Unicode test uses the same
// strings in NFC/NFC-expected vs NFD-observed form.
const CAPTURED_AT = '2026-12-21T10:00:00.000Z';
const REPO_ROOT = '/Users/owner/Shall Control Center';
const ENTRY = `${REPO_ROOT}/apps/local-runtime/src/server.js`;
const DATA_DIR = '/Users/owner/Library/Application Support/shall-control-center/data';
const STATE_DIR = '/Users/owner/Library/Application Support/shall-control-center';
const BUNDLE_ROOT = '/Users/owner/Applications/Shall Control Center.app';
const RUNTIME_PID = 4242;
const EXPECTED_NODE = '/usr/local/bin/node';
const EXPECTED_BUNDLE_ID = 'com.shall.controlcenter.personal';

function healthySnapshot() {
  return {
    schemaVersion: RUNTIME_DIAGNOSTICS_SCHEMA_VERSION,
    capturedAt: CAPTURED_AT,
    expected: {
      appName: 'Vanthor',
      runtimeVersion: '0.1.0',
      repoRoot: REPO_ROOT,
      dataDir: DATA_DIR,
      stateDir: STATE_DIR,
      profile: { id: 'default', host: '127.0.0.1', port: 3995 },
      node: { minimum: '22.5.0', executable: EXPECTED_NODE },
      dependencies: [
        { name: '@shall/shall-store', version: '0.1.0' },
        { name: 'hono', version: '4.6.0' },
      ],
      bundle: {
        root: BUNDLE_ROOT,
        bundleId: EXPECTED_BUNDLE_ID,
        executableName: 'Shall',
        entries: [
          { role: 'executable', path: 'Contents/MacOS/Shall' },
          { role: 'infoPlist', path: 'Contents/Info.plist' },
          { role: 'icon', path: 'Contents/Resources/AppIcon.icns', minBytes: 1024 },
          { role: 'config', path: 'Contents/Resources/runtime-config' },
        ],
      },
      database: { requiredMigrations: ['0001_initial', '0060_prompt_runs'] },
      startup: { loginItem: 'disabled' },
      recovery: { windowMs: 300000, crashThreshold: 3 },
    },
    observed: {
      runtime: {
        metadata: {
          exists: true,
          valid: true,
          pid: RUNTIME_PID,
          state: 'running',
          host: '127.0.0.1',
          port: 3995,
          repoRoot: REPO_ROOT,
          entry: ENTRY,
        },
        process: {
          pid: RUNTIME_PID,
          alive: true,
          argv: ['/usr/local/bin/node', ENTRY, '--port', '3995'],
        },
        profile: { id: 'default', host: '127.0.0.1', port: 3995, dataDir: DATA_DIR, stateDir: STATE_DIR },
        lock: { exists: false },
      },
      version: { runtime: '0.1.0', packageVersion: '0.1.0' },
      node: { version: 'v22.12.0' },
      dependencies: [
        { name: '@shall/shall-store', version: '0.1.0', present: true },
        { name: 'hono', version: '4.6.0', present: true },
      ],
      port: {
        host: '127.0.0.1',
        port: 3995,
        availability: 'in_use',
        listeners: [{ pid: RUNTIME_PID, address: '127.0.0.1', port: 3995 }],
      },
      bundle: {
        root: BUNDLE_ROOT,
        exists: true,
        entries: [
          { role: 'executable', path: `${BUNDLE_ROOT}/Contents/MacOS/Shall`, exists: true, readable: true, bytes: 200000 },
          { role: 'infoPlist', path: `${BUNDLE_ROOT}/Contents/Info.plist`, exists: true, readable: true, bytes: 1500 },
          { role: 'icon', path: `${BUNDLE_ROOT}/Contents/Resources/AppIcon.icns`, exists: true, readable: true, bytes: 50000 },
          { role: 'config', path: `${BUNDLE_ROOT}/Contents/Resources/runtime-config`, exists: true, readable: true, bytes: 200 },
        ],
        info: { bundleId: EXPECTED_BUNDLE_ID, executableName: 'Shall', iconFile: 'AppIcon.icns' },
        config: {
          exists: true,
          readable: true,
          values: { SHALL_ROOT: REPO_ROOT, SHALL_NODE_BIN: EXPECTED_NODE, SHALL_PORT: '3995' },
        },
      },
      endpoint: {
        url: 'http://127.0.0.1:3995/api/v1/health',
        reachable: true,
        httpStatus: 200,
        redirected: false,
        body: { status: 'ok', app: 'Vanthor', version: '0.1.0', time: CAPTURED_AT },
        dataProfile: { id: 'default', dataDir: DATA_DIR },
      },
      database: {
        path: `${DATA_DIR}/shall-control-center.db`,
        exists: true,
        readable: true,
        integrity: 'ok',
        readiness: { ready: true, migrations: ['0001_initial', '0060_prompt_runs', '0061_later'] },
      },
      startup: {
        platform: 'darwin',
        loginItem: { status: 'disabled' },
        items: [{ id: EXPECTED_BUNDLE_ID, kind: 'login-item', enabled: false }],
      },
      recovery: { crashes: [], state: 'idle', attempts: 0, maxAttempts: 5, nextRetryAt: null },
      instances: {
        runtimes: [
          { pid: RUNTIME_PID, alive: true, isRuntimeCommand: true, repoRoot: REPO_ROOT, profileId: 'default', port: 3995 },
        ],
        schedulers: [{ runtimePid: RUNTIME_PID, active: true, authoritative: true }],
      },
    },
  };
}

const clone = (value) => JSON.parse(JSON.stringify(value));
const checkOf = (report, id) => report.checks.find((check) => check.id === id);
const codesOf = (report, id) => checkOf(report, id).details.codes ?? [];

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function reverseKeys(value) {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).reverse()) out[key] = reverseKeys(value[key]);
    return out;
  }
  return value;
}

function remapRoots(snapshot, roots) {
  const replacements = [
    [DATA_DIR, roots.dataDir],
    [BUNDLE_ROOT, roots.bundleRoot],
    [REPO_ROOT, roots.repoRoot],
    [STATE_DIR, roots.stateDir],
  ].sort((a, b) => b[0].length - a[0].length);
  let text = JSON.stringify(snapshot);
  for (const [from, to] of replacements) text = text.split(from).join(to);
  return JSON.parse(text);
}

function collectKeys(value, out = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      out.add(key);
      collectKeys(value[key], out);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Healthy baseline, determinism, serialization
// ---------------------------------------------------------------------------

test('healthy snapshot: all ten checks pass and the report is Ready, ordered and immutable', () => {
  const snapshot = healthySnapshot();
  const report = evaluateRuntimeDiagnostics(snapshot);

  assert.equal(report.schemaVersion, RUNTIME_DIAGNOSTICS_SCHEMA_VERSION);
  assert.equal(report.kind, RUNTIME_DIAGNOSTICS_KIND);
  assert.equal(report.capturedAt, CAPTURED_AT);
  assert.deepEqual(report.overall.status, 'ready');
  assert.equal(report.overall.label, 'Ready');
  assert.deepEqual(OVERALL_LABELS, { ready: 'Ready', needs_attention: 'Needs attention', untested: 'Untested' });
  assert.deepEqual(report.counts, { pass: 10, warn: 0, fail: 0, untested: 0, total: 10 });
  assert.deepEqual(report.checks.map((c) => c.id), [...CHECK_IDS]);
  assert.equal(report.checks.length, 10);
  for (const check of report.checks) {
    assert.equal(check.status, 'pass', `${check.id}: ${check.summary}`);
    assert.equal(check.title, CHECK_TITLES[check.id]);
    assert.equal(CHECK_STATUSES.includes(check.status), true);
    assert.equal(typeof check.summary, 'string');
    assert.ok(check.summary.length > 0 && check.summary.length <= 500);
    assert.equal(Object.getPrototypeOf(check.details), Object.prototype);
    assert.equal(check.remediation, null);
    assert.equal(check.details.codes, undefined);
  }
  assert.equal(report.checks.flatMap((check) => check.details.codes ?? []).length, 0);
  assert.deepEqual(report.limits, [...RUNTIME_DIAGNOSTICS_LIMITS]);
  assert.ok(report.limits.some((line) => /sign-in/i.test(line)));
  assert.ok(report.limits.some((line) => /HTTP 200/i.test(line)));

  // Deterministic and side-effect free.
  assert.deepEqual(evaluateRuntimeDiagnostics(snapshot), report);
  assert.deepEqual(evaluateRuntimeDiagnostics(reverseKeys(snapshot)), report);
  const frozenSnapshot = deepFreeze(healthySnapshot());
  assert.deepEqual(evaluateRuntimeDiagnostics(frozenSnapshot), report);
  assert.deepEqual(snapshot, healthySnapshot());

  // Deep-frozen report and canonical round-trip.
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.checks[0]), true);
  assert.equal(Object.isFrozen(report.checks[0].details), true);
  assert.equal(Object.isFrozen(report.limits), true);
  const json = serializeRuntimeDiagnostics(report);
  assert.equal(typeof json, 'string');
  assert.deepEqual(JSON.parse(json), report);
  assert.deepEqual(parseRuntimeDiagnostics(json), report);
  assert.equal(JSON.stringify(JSON.parse(json)), json);
  assert.equal(validateRuntimeDiagnosticsReport(report).valid, true);
  assert.equal(validateRuntimeSnapshot(snapshot).valid, true);
});

test('unknown or missing observations become Untested, never a guessed pass', () => {
  const minimal = { schemaVersion: RUNTIME_DIAGNOSTICS_SCHEMA_VERSION, capturedAt: CAPTURED_AT };
  assert.equal(validateRuntimeSnapshot(minimal).valid, true);
  const report = evaluateRuntimeDiagnostics(minimal);
  assert.equal(report.overall.status, 'untested');
  assert.equal(report.overall.label, 'Untested');
  assert.deepEqual(report.counts, { pass: 0, warn: 0, fail: 0, untested: 10, total: 10 });
  assert.equal(report.checks.every((check) => check.status === 'untested'), true);
  assert.equal(report.checks.every((check) => check.remediation !== null), true);
  for (const check of report.checks) {
    assert.ok(check.details.codes.length > 0, `${check.id} reports why it is untested`);
  }
  assert.equal(validateRuntimeDiagnosticsReport(report).valid, true);
  assert.equal(parseRuntimeDiagnostics(serializeRuntimeDiagnostics(report)).overall.status, 'untested');

  // Empty observed with full expectations is still Untested, never Ready.
  const noObservations = healthySnapshot();
  noObservations.observed = {};
  const none = evaluateRuntimeDiagnostics(noObservations);
  assert.equal(none.overall.status, 'untested');
  assert.equal(none.counts.untested, 10);
});

test('invalid snapshots are rejected with a typed error before any report exists', () => {
  const invalidCases = [
    null,
    [],
    'snapshot',
    { ...healthySnapshot(), schemaVersion: 2 },
    { ...healthySnapshot(), capturedAt: 'today' },
    { ...healthySnapshot(), capturedAt: '2026-12-21T10:00:00' },
    { ...healthySnapshot(), expected: 'not-an-object' },
    { ...healthySnapshot(), observed: [] },
    { ...healthySnapshot(), expected: { ...healthySnapshot().expected, expectRunning: 'yes' } },
  ];
  for (const snapshot of invalidCases) {
    const validation = validateRuntimeSnapshot(snapshot);
    assert.equal(validation.valid, false);
    assert.ok(validation.errors.length > 0);
    assert.throws(
      () => evaluateRuntimeDiagnostics(snapshot),
      (error) => error instanceof RuntimeDiagnosticsError && error.code === 'diagnostics/invalid-snapshot' && Array.isArray(error.details.errors),
    );
  }
});

test('malformed nested observations do not crash the evaluator: the affected check is Untested', () => {
  const snapshot = healthySnapshot();
  snapshot.observed.endpoint = 'oops';
  snapshot.observed.bundle = ['not', 'an', 'object'];
  snapshot.observed.instances = 42;
  snapshot.observed.runtime = { metadata: 'bad', process: 7, profile: [], lock: 'none' };
  snapshot.extra = { ignored: true };
  const report = evaluateRuntimeDiagnostics(snapshot);
  assert.equal(checkOf(report, 'runtime_ownership').status, 'untested');
  assert.equal(checkOf(report, 'bundle').status, 'untested');
  assert.equal(checkOf(report, 'endpoint_identity').status, 'untested');
  assert.equal(checkOf(report, 'single_runtime_scheduler').status, 'untested');
  assert.equal(checkOf(report, 'runtime_version').status, 'pass');
  assert.equal(validateRuntimeDiagnosticsReport(report).valid, true);
});

// ---------------------------------------------------------------------------
// 1. Runtime ownership, stale PID/lock, profile identity, paths
// ---------------------------------------------------------------------------

test('runtime ownership rejects a different checkout, entry or profile identity', () => {
  const wrongCheckout = healthySnapshot();
  wrongCheckout.observed.runtime.metadata.repoRoot = '/Users/owner/Other Checkout';
  let report = evaluateRuntimeDiagnostics(wrongCheckout);
  let check = checkOf(report, 'runtime_ownership');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'runtime_ownership'), ['checkout-mismatch']);
  assert.equal(check.details.repoRootMatches, false);
  assert.equal(check.details.processAlive, true);
  assert.equal(report.overall.status, 'needs_attention');
  assert.equal(report.overall.label, 'Needs attention');
  assert.equal(check.remediation.automatic, false);
  assert.ok(check.remediation.steps.length > 0);

  const wrongEntry = healthySnapshot();
  wrongEntry.observed.runtime.metadata.entry = `${REPO_ROOT}/apps/local-runtime/src/other.js`;
  report = evaluateRuntimeDiagnostics(wrongEntry);
  assert.equal(checkOf(report, 'runtime_ownership').status, 'fail');
  assert.ok(codesOf(report, 'runtime_ownership').includes('entry-mismatch'));
  assert.equal(checkOf(report, 'runtime_ownership').details.entryMatches, false);

  const wrongProfileId = healthySnapshot();
  wrongProfileId.observed.runtime.profile.id = 'staging';
  report = evaluateRuntimeDiagnostics(wrongProfileId);
  assert.ok(codesOf(report, 'runtime_ownership').includes('profile-id-mismatch'));
  assert.equal(checkOf(report, 'runtime_ownership').details.profileMatches, false);

  const wrongDataDir = healthySnapshot();
  wrongDataDir.observed.runtime.profile.dataDir = '/Users/owner/Other Data/data';
  report = evaluateRuntimeDiagnostics(wrongDataDir);
  assert.ok(codesOf(report, 'runtime_ownership').includes('profile-data-dir-mismatch'));
  assert.equal(checkOf(report, 'runtime_ownership').details.dataDirMatches, false);

  const wrongProfilePort = healthySnapshot();
  wrongProfilePort.observed.runtime.profile.port = 3996;
  report = evaluateRuntimeDiagnostics(wrongProfilePort);
  assert.ok(codesOf(report, 'runtime_ownership').includes('profile-port-mismatch'));

  const wrongProfileHost = healthySnapshot();
  wrongProfileHost.observed.runtime.profile.host = '10.0.0.5';
  report = evaluateRuntimeDiagnostics(wrongProfileHost);
  assert.ok(codesOf(report, 'runtime_ownership').includes('non-loopback-host'));

  const wrongStateDir = healthySnapshot();
  wrongStateDir.observed.runtime.profile.stateDir = '/Users/owner/Other State';
  report = evaluateRuntimeDiagnostics(wrongStateDir);
  assert.ok(codesOf(report, 'runtime_ownership').includes('profile-state-dir-mismatch'));

  const missingProfile = healthySnapshot();
  delete missingProfile.observed.runtime.profile;
  report = evaluateRuntimeDiagnostics(missingProfile);
  assert.equal(checkOf(report, 'runtime_ownership').status, 'untested');
  assert.deepEqual(codesOf(report, 'runtime_ownership'), ['profile-unobserved']);
});

test('runtime ownership detects stale PID metadata, missing metadata and invalid metadata', () => {
  const stale = healthySnapshot();
  stale.observed.runtime.process.alive = false;
  let report = evaluateRuntimeDiagnostics(stale);
  let check = checkOf(report, 'runtime_ownership');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'runtime_ownership').includes('stale-pid'));
  assert.equal(check.details.processAlive, false);
  assert.match(check.summary, /stale/i);

  const invalid = healthySnapshot();
  invalid.observed.runtime.metadata.valid = false;
  report = evaluateRuntimeDiagnostics(invalid);
  check = checkOf(report, 'runtime_ownership');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'runtime_ownership'), ['metadata-invalid']);
  assert.equal(check.details.metadataState, 'invalid');
  assert.equal(check.details.metadataPid, null);

  const notRunning = healthySnapshot();
  notRunning.observed.runtime.metadata = { exists: false };
  notRunning.observed.runtime.process = { pid: RUNTIME_PID, alive: false };
  report = evaluateRuntimeDiagnostics(notRunning);
  check = checkOf(report, 'runtime_ownership');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'runtime_ownership').includes('runtime-not-running'));
  assert.equal(check.details.metadataState, 'missing');

  const missingButAlive = healthySnapshot();
  missingButAlive.observed.runtime.metadata = { exists: false };
  report = evaluateRuntimeDiagnostics(missingButAlive);
  check = checkOf(report, 'runtime_ownership');
  assert.ok(codesOf(report, 'runtime_ownership').includes('unmanaged-runtime'));
  assert.ok(codesOf(report, 'runtime_ownership').includes('runtime-not-running'));

  const starting = healthySnapshot();
  starting.observed.runtime.metadata.state = 'starting';
  report = evaluateRuntimeDiagnostics(starting);
  check = checkOf(report, 'runtime_ownership');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'runtime_ownership'), ['runtime-starting']);
  assert.equal(check.details.metadataState, 'starting');

  const pidMismatch = healthySnapshot();
  pidMismatch.observed.runtime.process.pid = 5555;
  pidMismatch.observed.port.listeners[0].pid = 5555;
  pidMismatch.observed.instances.runtimes[0].pid = 5555;
  pidMismatch.observed.instances.schedulers[0].runtimePid = 5555;
  report = evaluateRuntimeDiagnostics(pidMismatch);
  assert.ok(codesOf(report, 'runtime_ownership').includes('pid-mismatch'));
});

test('runtime ownership detects stale and busy operations locks', () => {
  const staleLock = healthySnapshot();
  staleLock.observed.runtime.lock = { exists: true, ownerPid: 7777, ownerAlive: false };
  let report = evaluateRuntimeDiagnostics(staleLock);
  let check = checkOf(report, 'runtime_ownership');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'runtime_ownership'), ['stale-lock']);
  assert.equal(check.details.lockStale, true);
  assert.equal(report.overall.status, 'needs_attention');
  assert.match(check.summary, /7777/);

  const agedLock = healthySnapshot();
  agedLock.observed.runtime.lock = { exists: true, createdAt: '2026-12-21T09:59:00.000Z' };
  report = evaluateRuntimeDiagnostics(agedLock);
  assert.ok(codesOf(report, 'runtime_ownership').includes('stale-lock'));
  assert.equal(checkOf(report, 'runtime_ownership').details.lockStale, true);

  const freshLock = healthySnapshot();
  freshLock.observed.runtime.lock = { exists: true, createdAt: CAPTURED_AT };
  report = evaluateRuntimeDiagnostics(freshLock);
  assert.equal(checkOf(report, 'runtime_ownership').status, 'untested');
  assert.deepEqual(codesOf(report, 'runtime_ownership'), ['lock-unobserved']);

  const busyLock = healthySnapshot();
  busyLock.observed.runtime.lock = { exists: true, ownerPid: 1234, ownerAlive: true };
  report = evaluateRuntimeDiagnostics(busyLock);
  check = checkOf(report, 'runtime_ownership');
  assert.equal(check.status, 'warn');
  assert.equal(check.details.lockBusy, true);
  assert.deepEqual(codesOf(report, 'runtime_ownership'), ['lock-busy']);
});

test('runtime ownership honours expectRunning=false and still flags an unmanaged live process', () => {
  const stopped = healthySnapshot();
  stopped.expected.expectRunning = false;
  stopped.observed.runtime.metadata = { exists: false };
  delete stopped.observed.runtime.process;
  stopped.observed.runtime.lock = { exists: false };
  const report = evaluateRuntimeDiagnostics(stopped);
  const check = checkOf(report, 'runtime_ownership');
  assert.equal(check.status, 'pass', JSON.stringify(check));
  assert.equal(check.details.expectRunning, false);
  assert.equal(check.details.metadataState, 'missing');

  const unmanaged = healthySnapshot();
  unmanaged.expected.expectRunning = false;
  unmanaged.observed.runtime.metadata = { exists: false };
  const unmanagedReport = evaluateRuntimeDiagnostics(unmanaged);
  assert.ok(codesOf(unmanagedReport, 'runtime_ownership').includes('unmanaged-runtime'));
});

test('runtime ownership verifies quoted process commands with spaces and NFC/NFD Unicode paths', () => {
  const nfc = {
    repoRoot: '/Users/owner/Café Shall/Shall Control Center',
    dataDir: '/Users/owner/Café Shall/data',
    stateDir: '/Users/owner/Café Shall/state',
    bundleRoot: '/Users/owner/Applications/Shall Café.app',
  };
  const nfd = Object.fromEntries(Object.entries(nfc).map(([key, value]) => [key, value.normalize('NFD')]));
  assert.notEqual(nfc.repoRoot, nfd.repoRoot, 'NFC and NFD spellings must differ at the code-unit level');
  assert.equal(nfc.repoRoot.normalize('NFD'), nfd.repoRoot);
  assert.equal(nfd.repoRoot.includes('\u0301'), true);

  const snapshot = remapRoots(healthySnapshot(), nfc);
  snapshot.observed.runtime.metadata.repoRoot = nfd.repoRoot;
  snapshot.observed.runtime.metadata.entry = `${nfd.repoRoot}/apps/local-runtime/src/server.js`;
  snapshot.observed.runtime.profile.dataDir = nfd.dataDir;
  snapshot.observed.runtime.profile.stateDir = nfd.stateDir;
  snapshot.observed.bundle.root = nfd.bundleRoot;
  for (const entry of snapshot.observed.bundle.entries) {
    entry.path = entry.path.split(nfc.bundleRoot).join(nfd.bundleRoot);
  }
  snapshot.observed.bundle.config.values.SHALL_ROOT = nfd.repoRoot;
  snapshot.observed.endpoint.dataProfile.dataDir = nfd.dataDir;
  snapshot.observed.database.path = `${nfd.dataDir}/shall-control-center.db`;
  snapshot.observed.instances.runtimes[0].repoRoot = nfd.repoRoot;
  delete snapshot.observed.runtime.process.argv;
  snapshot.observed.runtime.process.command =
    `"/usr/local/bin/node" "${nfd.repoRoot}/apps/local-runtime/src/server.js" --port 3995`;

  const report = evaluateRuntimeDiagnostics(snapshot);
  const failed = report.checks.filter((check) => check.status !== 'pass');
  assert.equal(report.overall.status, 'ready', JSON.stringify(failed, null, 2));
  assert.equal(checkOf(report, 'runtime_ownership').details.commandOwned, true);
  assert.equal(checkOf(report, 'bundle').details.rootMatches, true);

  // Same path, but a command that does not run this checkout's entry is rejected.
  const foreignCommand = clone(snapshot);
  delete foreignCommand.observed.runtime.process.command;
  foreignCommand.observed.runtime.process.argv = ['/usr/local/bin/node', '/tmp/unrelated.js', `${nfd.repoRoot}/apps/local-runtime/src/server.js`];
  assert.ok(codesOf(evaluateRuntimeDiagnostics(foreignCommand), 'runtime_ownership').includes('command-mismatch'));

  const notNode = clone(snapshot);
  delete notNode.observed.runtime.process.command;
  notNode.observed.runtime.process.argv = ['python3', `${nfd.repoRoot}/apps/local-runtime/src/server.js`];
  assert.ok(codesOf(evaluateRuntimeDiagnostics(notNode), 'runtime_ownership').includes('command-mismatch'));

  // A boolean computed by a host collector is honoured when no argv/command exists.
  const booleanOnly = healthySnapshot();
  booleanOnly.observed.runtime.process = { pid: RUNTIME_PID, alive: true, commandMatches: true };
  assert.equal(checkOf(evaluateRuntimeDiagnostics(booleanOnly), 'runtime_ownership').status, 'pass');
  booleanOnly.observed.runtime.process.commandMatches = false;
  assert.ok(codesOf(evaluateRuntimeDiagnostics(booleanOnly), 'runtime_ownership').includes('command-mismatch'));
});

test('invalid expected paths are reported as invalid-path failures', () => {
  const relativeRepo = healthySnapshot();
  relativeRepo.expected.repoRoot = 'relative/checkout';
  let report = evaluateRuntimeDiagnostics(relativeRepo);
  assert.equal(checkOf(report, 'runtime_ownership').status, 'fail');
  assert.ok(codesOf(report, 'runtime_ownership').includes('invalid-path'));

  const controlChars = healthySnapshot();
  controlChars.expected.dataDir = '/Users/owner/bad\npath';
  report = evaluateRuntimeDiagnostics(controlChars);
  assert.ok(codesOf(report, 'runtime_ownership').includes('invalid-path'));

  const dbPath = healthySnapshot();
  dbPath.expected.database.path = 'not-absolute';
  dbPath.expected.dataDir = 'also-relative';
  report = evaluateRuntimeDiagnostics(dbPath);
  assert.ok(codesOf(report, 'database').includes('invalid-path'));
});

// ---------------------------------------------------------------------------
// 2. Runtime version
// ---------------------------------------------------------------------------

test('runtime version mismatch warns; unobservable versions stay Untested', () => {
  const mismatch = healthySnapshot();
  mismatch.observed.version.runtime = '0.0.9';
  let report = evaluateRuntimeDiagnostics(mismatch);
  let check = checkOf(report, 'runtime_version');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'runtime_version'), ['version-mismatch']);
  assert.equal(check.details.match, false);
  assert.equal(check.details.observedRuntime, '0.0.9');
  assert.equal(check.remediation.automatic, false);

  const packageMismatch = healthySnapshot();
  packageMismatch.observed.version.packageVersion = '0.2.0';
  report = evaluateRuntimeDiagnostics(packageMismatch);
  check = checkOf(report, 'runtime_version');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'runtime_version'), ['package-version-mismatch']);

  const noVersion = healthySnapshot();
  delete noVersion.observed.version;
  report = evaluateRuntimeDiagnostics(noVersion);
  assert.equal(checkOf(report, 'runtime_version').status, 'untested');
  assert.deepEqual(codesOf(report, 'runtime_version'), ['version-unobserved']);

  const noExpected = healthySnapshot();
  delete noExpected.expected.runtimeVersion;
  report = evaluateRuntimeDiagnostics(noExpected);
  assert.equal(checkOf(report, 'runtime_version').status, 'untested');
  assert.deepEqual(codesOf(report, 'runtime_version'), ['version-expectation-missing']);

  const noRunningVersion = healthySnapshot();
  delete noRunningVersion.observed.version.runtime;
  report = evaluateRuntimeDiagnostics(noRunningVersion);
  assert.equal(checkOf(report, 'runtime_version').status, 'untested');
  assert.deepEqual(codesOf(report, 'runtime_version'), ['runtime-version-unobserved']);
});

// ---------------------------------------------------------------------------
// 3. Node and dependencies
// ---------------------------------------------------------------------------

test('Node.js and dependency checks cover too-old, missing, mismatched and unobserved', () => {
  const oldNode = healthySnapshot();
  oldNode.observed.node.version = 'v20.11.0';
  let report = evaluateRuntimeDiagnostics(oldNode);
  let check = checkOf(report, 'node_dependencies');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'node_dependencies').includes('node-too-old'));
  assert.equal(check.details.node.ok, false);
  assert.equal(report.overall.status, 'needs_attention');

  const exactMinimum = healthySnapshot();
  exactMinimum.observed.node.version = 'v22.5.0';
  assert.equal(checkOf(evaluateRuntimeDiagnostics(exactMinimum), 'node_dependencies').status, 'pass');

  const noNode = healthySnapshot();
  delete noNode.observed.node;
  report = evaluateRuntimeDiagnostics(noNode);
  assert.equal(checkOf(report, 'node_dependencies').status, 'untested');
  assert.ok(codesOf(report, 'node_dependencies').includes('node-unobserved'));

  const missingDep = healthySnapshot();
  missingDep.observed.dependencies = missingDep.observed.dependencies.filter((entry) => entry.name !== 'hono');
  report = evaluateRuntimeDiagnostics(missingDep);
  check = checkOf(report, 'node_dependencies');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'node_dependencies').includes('dependency-missing'));
  assert.deepEqual(check.details.dependencies.missing, ['hono']);

  const mismatchedDep = healthySnapshot();
  mismatchedDep.observed.dependencies[1].version = '4.5.0';
  report = evaluateRuntimeDiagnostics(mismatchedDep);
  check = checkOf(report, 'node_dependencies');
  assert.equal(check.status, 'warn');
  assert.ok(codesOf(report, 'node_dependencies').includes('dependency-version-mismatch'));
  assert.deepEqual(check.details.dependencies.mismatched, ['hono']);
  assert.equal(check.details.dependencies.ok, 1);

  const noDepsObserved = healthySnapshot();
  delete noDepsObserved.observed.dependencies;
  report = evaluateRuntimeDiagnostics(noDepsObserved);
  assert.equal(checkOf(report, 'node_dependencies').status, 'untested');
  assert.deepEqual(codesOf(report, 'node_dependencies'), ['dependencies-unobserved']);

  const extraObserved = healthySnapshot();
  extraObserved.observed.dependencies.push({ name: 'not-in-expected', version: '9.9.9' });
  assert.equal(checkOf(evaluateRuntimeDiagnostics(extraObserved), 'node_dependencies').status, 'pass');
});

// ---------------------------------------------------------------------------
// 4. Port availability and conflict
// ---------------------------------------------------------------------------

test('port conflict with a foreign listener fails, including anonymous holders', () => {
  const foreign = healthySnapshot();
  foreign.observed.port.listeners = [{ pid: 9999, address: '127.0.0.1', port: 3995 }];
  let report = evaluateRuntimeDiagnostics(foreign);
  let check = checkOf(report, 'port');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'port'), ['port-conflict']);
  assert.equal(check.details.ownedByRuntime, false);
  assert.equal(check.details.conflict, true);
  assert.match(check.summary, /9999/);
  assert.equal(check.remediation.automatic, false);

  const anonymous = healthySnapshot();
  anonymous.observed.port.listeners = [];
  report = evaluateRuntimeDiagnostics(anonymous);
  check = checkOf(report, 'port');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'port'), ['port-in-use-unidentified']);

  const noPid = healthySnapshot();
  noPid.observed.port.listeners = [{ address: '127.0.0.1', port: 3995 }];
  report = evaluateRuntimeDiagnostics(noPid);
  assert.deepEqual(codesOf(report, 'port'), ['port-holder-unknown']);
});

test('port availability covers free/denied/drift/non-loopback states', () => {
  const free = healthySnapshot();
  free.observed.port = { host: '127.0.0.1', port: 3995, availability: 'available', listeners: [] };
  let report = evaluateRuntimeDiagnostics(free);
  assert.equal(checkOf(report, 'port').status, 'fail');
  assert.deepEqual(codesOf(report, 'port'), ['not-listening']);

  free.expected.expectRunning = false;
  report = evaluateRuntimeDiagnostics(free);
  assert.equal(checkOf(report, 'port').status, 'pass');
  assert.equal(checkOf(report, 'port').details.ownedByRuntime, false);

  const denied = healthySnapshot();
  denied.observed.port = { host: '127.0.0.1', port: 3995, availability: 'denied' };
  report = evaluateRuntimeDiagnostics(denied);
  assert.deepEqual(codesOf(report, 'port'), ['port-permission']);

  const error = healthySnapshot();
  error.observed.port = { host: '127.0.0.1', port: 3995, availability: 'error' };
  report = evaluateRuntimeDiagnostics(error);
  assert.deepEqual(codesOf(report, 'port'), ['port-error']);

  const drifted = healthySnapshot();
  drifted.observed.port = {
    host: '127.0.0.1', port: 3996, availability: 'in_use',
    listeners: [{ pid: RUNTIME_PID, address: '127.0.0.1', port: 3996 }],
  };
  report = evaluateRuntimeDiagnostics(drifted);
  assert.equal(checkOf(report, 'port').status, 'warn');
  assert.deepEqual(codesOf(report, 'port'), ['port-drift']);
  assert.equal(checkOf(report, 'port').details.port, 3996);

  const nonLoopbackListener = healthySnapshot();
  nonLoopbackListener.observed.port.listeners[0].address = '0.0.0.0';
  report = evaluateRuntimeDiagnostics(nonLoopbackListener);
  assert.equal(checkOf(report, 'port').status, 'warn');
  assert.deepEqual(codesOf(report, 'port'), ['non-loopback-listener']);

  const nonLoopbackHost = healthySnapshot();
  nonLoopbackHost.observed.port.host = '0.0.0.0';
  report = evaluateRuntimeDiagnostics(nonLoopbackHost);
  assert.ok(codesOf(report, 'port').includes('non-loopback-port-host'));

  const noObservation = healthySnapshot();
  delete noObservation.observed.port;
  report = evaluateRuntimeDiagnostics(noObservation);
  assert.equal(checkOf(report, 'port').status, 'untested');
  assert.deepEqual(codesOf(report, 'port'), ['port-unobserved']);
});

// ---------------------------------------------------------------------------
// 5. Bundle resources, icon and config
// ---------------------------------------------------------------------------

test('bundle checks catch missing/modified resources, icon, identity and config', () => {
  const missing = healthySnapshot();
  missing.observed.bundle.exists = false;
  let report = evaluateRuntimeDiagnostics(missing);
  let check = checkOf(report, 'bundle');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'bundle').includes('bundle-missing'));

  const missingIcon = healthySnapshot();
  missingIcon.observed.bundle.entries = missingIcon.observed.bundle.entries.filter((entry) => entry.role !== 'icon');
  report = evaluateRuntimeDiagnostics(missingIcon);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'bundle'), ['bundle-entry-missing']);
  assert.deepEqual(check.details.entriesMissing, ['icon']);

  const tinyIcon = healthySnapshot();
  tinyIcon.observed.bundle.entries[2].bytes = 10;
  report = evaluateRuntimeDiagnostics(tinyIcon);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'bundle').includes('bundle-entry-too-small'));
  assert.deepEqual(check.details.entriesModified, ['icon']);

  const emptyIcon = healthySnapshot();
  delete emptyIcon.expected.bundle.entries[2].minBytes;
  emptyIcon.observed.bundle.entries[2].bytes = 0;
  report = evaluateRuntimeDiagnostics(emptyIcon);
  assert.ok(codesOf(report, 'bundle').includes('bundle-entry-empty'));

  const unreadableConfig = healthySnapshot();
  unreadableConfig.observed.bundle.config.readable = false;
  report = evaluateRuntimeDiagnostics(unreadableConfig);
  check = checkOf(report, 'bundle');
  assert.equal(check.details.configReadable, false);
  assert.ok(codesOf(report, 'bundle').includes('config-unreadable'));
  assert.equal(check.status, 'fail');

  const wrongRoot = healthySnapshot();
  wrongRoot.observed.bundle.root = '/Users/owner/Applications/Other.app';
  report = evaluateRuntimeDiagnostics(wrongRoot);
  assert.equal(checkOf(report, 'bundle').details.rootMatches, false);
  assert.ok(codesOf(report, 'bundle').includes('bundle-root-mismatch'));

  const wrongConfigRoot = healthySnapshot();
  wrongConfigRoot.observed.bundle.config.values.SHALL_ROOT = '/Users/owner/Other Checkout';
  report = evaluateRuntimeDiagnostics(wrongConfigRoot);
  assert.ok(codesOf(report, 'bundle').includes('config-root-mismatch'));
  assert.equal(checkOf(report, 'bundle').details.configRootMatches, false);

  const wrongConfigPort = healthySnapshot();
  wrongConfigPort.observed.bundle.config.values.SHALL_PORT = '3996';
  report = evaluateRuntimeDiagnostics(wrongConfigPort);
  assert.ok(codesOf(report, 'bundle').includes('config-port-mismatch'));

  const badNodeBin = healthySnapshot();
  badNodeBin.observed.bundle.config.values.SHALL_NODE_BIN = 'node';
  report = evaluateRuntimeDiagnostics(badNodeBin);
  assert.ok(codesOf(report, 'bundle').includes('invalid-path'));
  assert.equal(checkOf(report, 'bundle').details.configNodeBinValid, false);

  const nodeBinMismatch = healthySnapshot();
  nodeBinMismatch.expected.node.executable = '/opt/homebrew/bin/node';
  report = evaluateRuntimeDiagnostics(nodeBinMismatch);
  assert.ok(codesOf(report, 'bundle').includes('config-node-bin-mismatch'));

  const wrongBundleId = healthySnapshot();
  wrongBundleId.observed.bundle.info.bundleId = 'com.example.other';
  report = evaluateRuntimeDiagnostics(wrongBundleId);
  assert.ok(codesOf(report, 'bundle').includes('bundle-identity-mismatch'));
  assert.equal(checkOf(report, 'bundle').details.identityMatches, false);

  const wrongExe = healthySnapshot();
  wrongExe.observed.bundle.info.executableName = 'Other';
  report = evaluateRuntimeDiagnostics(wrongExe);
  assert.ok(codesOf(report, 'bundle').includes('bundle-identity-mismatch'));
});

test('bundle checks verify hashes and reject relative/traversal paths before trusting resources', () => {
  const hashMismatch = healthySnapshot();
  hashMismatch.expected.bundle.entries[0].sha256 = 'a'.repeat(64);
  hashMismatch.observed.bundle.entries[0].sha256 = 'b'.repeat(64);
  let report = evaluateRuntimeDiagnostics(hashMismatch);
  let check = checkOf(report, 'bundle');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'bundle').includes('bundle-entry-modified'));
  assert.deepEqual(check.details.entriesModified, ['executable']);

  const hashMissing = healthySnapshot();
  hashMissing.expected.bundle.entries[0].sha256 = 'a'.repeat(64);
  report = evaluateRuntimeDiagnostics(hashMissing);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'bundle'), ['bundle-hash-unobserved']);

  const sizeMissing = healthySnapshot();
  delete sizeMissing.observed.bundle.entries[2].bytes;
  report = evaluateRuntimeDiagnostics(sizeMissing);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'bundle'), ['bundle-size-unobserved']);

  const escaping = healthySnapshot();
  escaping.expected.bundle.entries[2].path = '../Outside/AppIcon.icns';
  report = evaluateRuntimeDiagnostics(escaping);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'bundle').includes('invalid-path'));
  assert.equal(check.details.entriesChecked, 3);

  const relativeRoot = healthySnapshot();
  relativeRoot.expected.bundle.root = 'Applications/Shall.app';
  report = evaluateRuntimeDiagnostics(relativeRoot);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'bundle'), ['invalid-path']);
});

test('bundle observations that are missing become Untested rather than passing', () => {
  const noBundle = healthySnapshot();
  delete noBundle.observed.bundle;
  let report = evaluateRuntimeDiagnostics(noBundle);
  let check = checkOf(report, 'bundle');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'bundle'), ['bundle-unobserved']);

  const noExpectation = healthySnapshot();
  delete noExpectation.expected.bundle;
  report = evaluateRuntimeDiagnostics(noExpectation);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'bundle'), ['bundle-expectation-missing']);

  const noInfo = healthySnapshot();
  delete noInfo.observed.bundle.info;
  report = evaluateRuntimeDiagnostics(noInfo);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'bundle'), ['bundle-info-unobserved']);

  const noConfig = healthySnapshot();
  delete noConfig.observed.bundle.config;
  report = evaluateRuntimeDiagnostics(noConfig);
  assert.equal(checkOf(report, 'bundle').status, 'untested');
  assert.deepEqual(codesOf(report, 'bundle'), ['config-unobserved']);

  const emptyConfigValues = healthySnapshot();
  emptyConfigValues.observed.bundle.config.values = {};
  report = evaluateRuntimeDiagnostics(emptyConfigValues);
  check = checkOf(report, 'bundle');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'bundle'), ['config-root-unreported', 'config-port-unreported', 'config-node-bin-unreported']);

  const noEntries = healthySnapshot();
  delete noEntries.observed.bundle.entries;
  report = evaluateRuntimeDiagnostics(noEntries);
  assert.equal(checkOf(report, 'bundle').status, 'untested');
  assert.ok(codesOf(report, 'bundle').includes('bundle-entries-unobserved'));
});

// ---------------------------------------------------------------------------
// 6. Endpoint identity and health
// ---------------------------------------------------------------------------

test('HTTP 200 from an unrelated service is rejected and its content is never echoed', () => {
  const foreign = healthySnapshot();
  foreign.observed.endpoint.body = {
    status: 'ok',
    app: 'Foreign Invoice Portal',
    version: '0.1.0',
    prompt: 'private prompt that must not leak',
  };
  const report = evaluateRuntimeDiagnostics(foreign);
  const check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['foreign-service']);
  assert.equal(check.details.appMatches, false);
  assert.equal(report.overall.status, 'needs_attention');
  const json = serializeRuntimeDiagnostics(report);
  assert.equal(json.includes('Foreign Invoice Portal'), false);
  assert.equal(json.includes('private prompt'), false);
  assert.equal(Object.hasOwn(check.details, 'body'), false);
  assert.ok(check.remediation.steps.length > 0);
  assert.equal(check.remediation.automatic, false);

  for (const body of [null, '<html>hello</html>', 'not json', ['array'], 42]) {
    const malformed = healthySnapshot();
    malformed.observed.endpoint.body = body;
    const malformedReport = evaluateRuntimeDiagnostics(malformed);
    assert.equal(checkOf(malformedReport, 'endpoint_identity').status, 'fail');
    assert.ok(codesOf(malformedReport, 'endpoint_identity').includes('foreign-service'));
  }

  const degraded = healthySnapshot();
  degraded.observed.endpoint.body.status = 'degraded';
  const degradedReport = evaluateRuntimeDiagnostics(degraded);
  assert.equal(checkOf(degradedReport, 'endpoint_identity').status, 'fail');
  assert.ok(codesOf(degradedReport, 'endpoint_identity').includes('endpoint-unhealthy'));
});

test('endpoint identity defaults to the canonical Vanthor application name when expected.appName is absent', () => {
  const snapshot = healthySnapshot();
  delete snapshot.expected.appName;
  const report = evaluateRuntimeDiagnostics(snapshot);
  const check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'pass');
  assert.equal(check.details.appMatches, true);

  const foreign = healthySnapshot();
  delete foreign.expected.appName;
  foreign.observed.endpoint.body.app = 'Other Service';
  const foreignReport = evaluateRuntimeDiagnostics(foreign);
  assert.deepEqual(codesOf(foreignReport, 'endpoint_identity'), ['foreign-service']);
  assert.ok(serializeRuntimeDiagnostics(foreignReport).includes('not Vanthor'));
});

test('endpoint HTTP, reachability, redirect and URL identity failures', () => {
  const http503 = healthySnapshot();
  http503.observed.endpoint.httpStatus = 503;
  let report = evaluateRuntimeDiagnostics(http503);
  let check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-http-error']);
  assert.match(check.summary, /503/);

  const unreachable = healthySnapshot();
  unreachable.observed.endpoint.reachable = false;
  report = evaluateRuntimeDiagnostics(unreachable);
  check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-unreachable']);
  assert.equal(check.details.reachable, false);

  const redirected = healthySnapshot();
  redirected.observed.endpoint.redirected = true;
  report = evaluateRuntimeDiagnostics(redirected);
  assert.ok(codesOf(report, 'endpoint_identity').includes('endpoint-redirect'));
  assert.equal(checkOf(report, 'endpoint_identity').status, 'fail');

  const remoteUrl = healthySnapshot();
  remoteUrl.observed.endpoint.url = 'http://192.168.1.20:3995/api/v1/health';
  report = evaluateRuntimeDiagnostics(remoteUrl);
  check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['invalid-url']);
  assert.equal(check.details.url, null);

  const credentialUrl = healthySnapshot();
  credentialUrl.observed.endpoint.url = 'http://user:pass@127.0.0.1:3995/api/v1/health';
  report = evaluateRuntimeDiagnostics(credentialUrl);
  check = checkOf(report, 'endpoint_identity');
  assert.ok(codesOf(report, 'endpoint_identity').includes('invalid-url'));
  assert.equal(check.details.url, null);
  assert.equal(serializeRuntimeDiagnostics(report).includes('user:pass'), false);

  const wrongPortUrl = healthySnapshot();
  wrongPortUrl.observed.endpoint.url = 'http://127.0.0.1:3996/api/v1/health';
  report = evaluateRuntimeDiagnostics(wrongPortUrl);
  check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-port-mismatch']);

  const wrongPathUrl = healthySnapshot();
  wrongPathUrl.observed.endpoint.url = 'http://127.0.0.1:3995/health';
  report = evaluateRuntimeDiagnostics(wrongPathUrl);
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-path-unexpected']);

  const noObservation = healthySnapshot();
  delete noObservation.observed.endpoint;
  report = evaluateRuntimeDiagnostics(noObservation);
  assert.equal(checkOf(report, 'endpoint_identity').status, 'untested');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-unobserved']);

  // A reported HTTP status is enough to establish reachability.
  const statusImpliesReachable = healthySnapshot();
  delete statusImpliesReachable.observed.endpoint.reachable;
  report = evaluateRuntimeDiagnostics(statusImpliesReachable);
  assert.equal(report.overall.status, 'ready');
  assert.equal(checkOf(report, 'endpoint_identity').details.reachable, true);
});

test('endpoint version and data-profile identity must match', () => {
  const versionMismatch = healthySnapshot();
  versionMismatch.observed.endpoint.body.version = '0.0.9';
  let report = evaluateRuntimeDiagnostics(versionMismatch);
  let check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-version-mismatch']);
  assert.equal(check.details.versionMatches, false);

  const missingVersion = healthySnapshot();
  delete missingVersion.observed.endpoint.body.version;
  report = evaluateRuntimeDiagnostics(missingVersion);
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-version-missing']);

  const noProfile = healthySnapshot();
  delete noProfile.observed.endpoint.dataProfile;
  report = evaluateRuntimeDiagnostics(noProfile);
  check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-profile-unreported']);
  assert.equal(check.details.dataProfile, 'unknown');

  const wrongProfileId = healthySnapshot();
  wrongProfileId.observed.endpoint.dataProfile.id = 'staging';
  report = evaluateRuntimeDiagnostics(wrongProfileId);
  check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-profile-mismatch']);
  assert.equal(check.details.dataProfile, 'mismatch');

  const wrongDataDir = healthySnapshot();
  wrongDataDir.observed.endpoint.dataProfile.dataDir = '/Users/owner/Other Data';
  report = evaluateRuntimeDiagnostics(wrongDataDir);
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-profile-mismatch']);

  const incomplete = healthySnapshot();
  delete incomplete.observed.endpoint.dataProfile.dataDir;
  report = evaluateRuntimeDiagnostics(incomplete);
  check = checkOf(report, 'endpoint_identity');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'endpoint_identity'), ['endpoint-profile-incomplete']);
  assert.equal(check.details.dataProfile, 'incomplete');

  // The health body itself may report the data profile.
  const fromBody = healthySnapshot();
  fromBody.observed.endpoint.body.dataProfile = fromBody.observed.endpoint.dataProfile;
  delete fromBody.observed.endpoint.dataProfile;
  assert.equal(evaluateRuntimeDiagnostics(fromBody).overall.status, 'ready');
});

// ---------------------------------------------------------------------------
// 7. Database readiness
// ---------------------------------------------------------------------------

test('database readiness failures: missing, unreadable, corrupt, not ready, missing migrations', () => {
  const missing = healthySnapshot();
  missing.observed.database.exists = false;
  let report = evaluateRuntimeDiagnostics(missing);
  let check = checkOf(report, 'database');
  assert.equal(check.status, 'fail');
  assert.ok(codesOf(report, 'database').includes('database-missing'));

  const unreadable = healthySnapshot();
  unreadable.observed.database.readable = false;
  report = evaluateRuntimeDiagnostics(unreadable);
  assert.ok(codesOf(report, 'database').includes('database-unreadable'));

  const corrupt = healthySnapshot();
  corrupt.observed.database.integrity = '*** database disk image is malformed ***';
  report = evaluateRuntimeDiagnostics(corrupt);
  check = checkOf(report, 'database');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'database'), ['database-integrity']);
  assert.equal(check.details.integrityOk, false);
  assert.equal(serializeRuntimeDiagnostics(report).includes('*** database'), false);

  const notReady = healthySnapshot();
  notReady.observed.database.readiness.ready = false;
  report = evaluateRuntimeDiagnostics(notReady);
  assert.deepEqual(codesOf(report, 'database'), ['database-not-ready']);

  const missingRequired = healthySnapshot();
  missingRequired.observed.database.readiness.migrations = ['0001_initial'];
  report = evaluateRuntimeDiagnostics(missingRequired);
  check = checkOf(report, 'database');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'database'), ['database-migrations-missing']);
  assert.deepEqual(check.details.requiredMigrationsMissing, ['0060_prompt_runs']);
  assert.match(check.summary, /0060_prompt_runs/);

  const noMigrations = healthySnapshot();
  noMigrations.observed.database.readiness.migrations = [];
  report = evaluateRuntimeDiagnostics(noMigrations);
  assert.ok(codesOf(report, 'database').includes('database-migrations-missing'));

  const wrongPath = healthySnapshot();
  wrongPath.observed.database.path = '/Users/owner/Other Data/shall-control-center.db';
  report = evaluateRuntimeDiagnostics(wrongPath);
  check = checkOf(report, 'database');
  assert.deepEqual(codesOf(report, 'database'), ['database-path-mismatch']);
  assert.equal(check.details.pathMatches, false);
});

test('database observations that are missing become Untested', () => {
  const noObservation = healthySnapshot();
  delete noObservation.observed.database;
  let report = evaluateRuntimeDiagnostics(noObservation);
  let check = checkOf(report, 'database');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'database'), ['database-unobserved']);

  const noReadiness = healthySnapshot();
  delete noReadiness.observed.database.readiness;
  report = evaluateRuntimeDiagnostics(noReadiness);
  check = checkOf(report, 'database');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'database'), ['database-readiness-unobserved']);

  const noIntegrity = healthySnapshot();
  delete noIntegrity.observed.database.integrity;
  report = evaluateRuntimeDiagnostics(noIntegrity);
  assert.deepEqual(codesOf(report, 'database'), ['database-unobserved']);

  const noMigrations = healthySnapshot();
  delete noMigrations.observed.database.readiness.migrations;
  report = evaluateRuntimeDiagnostics(noMigrations);
  assert.deepEqual(codesOf(report, 'database'), ['database-migrations-unobserved']);
});

// ---------------------------------------------------------------------------
// 8. Startup items / login registration
// ---------------------------------------------------------------------------

test('login registration status is compared with the preference and never overclaims sign-in', () => {
  const enabledWhenDisabled = healthySnapshot();
  enabledWhenDisabled.observed.startup.loginItem.status = 'enabled';
  let report = evaluateRuntimeDiagnostics(enabledWhenDisabled);
  let check = checkOf(report, 'startup_login');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'startup_login'), ['login-item-mismatch']);
  assert.equal(check.details.matches, false);
  assert.equal(check.details.signInVerified, false);

  const enabledWhenEnabled = healthySnapshot();
  enabledWhenEnabled.expected.startup.loginItem = 'enabled';
  enabledWhenEnabled.observed.startup.loginItem.status = 'enabled';
  report = evaluateRuntimeDiagnostics(enabledWhenEnabled);
  check = checkOf(report, 'startup_login');
  assert.equal(check.status, 'pass');
  assert.equal(check.details.matches, true);
  assert.equal(check.details.signInVerified, false);
  assert.match(check.summary, /not verified/i);

  const disabledWhenEnabled = healthySnapshot();
  disabledWhenEnabled.expected.startup.loginItem = 'enabled';
  report = evaluateRuntimeDiagnostics(disabledWhenEnabled);
  assert.deepEqual(codesOf(report, 'startup_login'), ['login-item-mismatch']);

  const anyPreference = healthySnapshot();
  delete anyPreference.expected.startup;
  report = evaluateRuntimeDiagnostics(anyPreference);
  check = checkOf(report, 'startup_login');
  assert.equal(check.status, 'pass');
  assert.equal(check.details.preference, 'any');

  const approval = healthySnapshot();
  approval.observed.startup.loginItem.status = 'requires_approval';
  report = evaluateRuntimeDiagnostics(approval);
  assert.deepEqual(codesOf(report, 'startup_login'), ['login-item-approval']);

  const unknownStatus = healthySnapshot();
  unknownStatus.observed.startup.loginItem.status = 'unknown';
  report = evaluateRuntimeDiagnostics(unknownStatus);
  check = checkOf(report, 'startup_login');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'startup_login'), ['login-item-unknown']);

  const signInRecorded = healthySnapshot();
  signInRecorded.observed.startup.signInVerified = true;
  report = evaluateRuntimeDiagnostics(signInRecorded);
  check = checkOf(report, 'startup_login');
  assert.equal(check.status, 'pass');
  assert.equal(check.details.signInVerified, true);
  assert.match(check.summary, /recorded/i);

  const nonMac = healthySnapshot();
  nonMac.observed.startup.platform = 'linux';
  report = evaluateRuntimeDiagnostics(nonMac);
  check = checkOf(report, 'startup_login');
  assert.equal(check.status, 'untested');
  assert.ok(codesOf(report, 'startup_login').includes('platform-unsupported'));

  const noObservation = healthySnapshot();
  delete noObservation.observed.startup;
  report = evaluateRuntimeDiagnostics(noObservation);
  assert.equal(checkOf(report, 'startup_login').status, 'untested');
  assert.deepEqual(codesOf(report, 'startup_login'), ['startup-unobserved']);
});

test('startup items: duplicate, stale, unexpected and missing registrations', () => {
  const duplicate = healthySnapshot();
  duplicate.expected.startup.loginItem = 'enabled';
  duplicate.observed.startup.loginItem.status = 'enabled';
  duplicate.observed.startup.items = [
    { id: 'com.shall.controlcenter.personal', kind: 'login-item', enabled: true },
    { id: 'com.shall.controlcenter.legacy', kind: 'login-item', enabled: true },
  ];
  let report = evaluateRuntimeDiagnostics(duplicate);
  let check = checkOf(report, 'startup_login');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'startup_login'), ['duplicate-login-items']);
  assert.equal(check.details.enabledLoginItems, 2);
  assert.equal(check.details.duplicateLoginItems, 1);

  const stale = healthySnapshot();
  stale.observed.startup.items.push({ id: 'com.shall.controlcenter.old', kind: 'launch-agent', enabled: true, stale: true });
  report = evaluateRuntimeDiagnostics(stale);
  check = checkOf(report, 'startup_login');
  assert.deepEqual(codesOf(report, 'startup_login'), ['stale-startup-item']);
  assert.deepEqual(check.details.staleItemIds, ['com.shall.controlcenter.old']);

  const unexpected = healthySnapshot();
  unexpected.expected.startup.allowedItemIds = [EXPECTED_BUNDLE_ID];
  unexpected.observed.startup.items.push({ id: 'com.other.agent', kind: 'launch-agent', enabled: true });
  report = evaluateRuntimeDiagnostics(unexpected);
  check = checkOf(report, 'startup_login');
  assert.deepEqual(codesOf(report, 'startup_login'), ['unexpected-startup-item']);
  assert.deepEqual(check.details.unexpectedItemIds, ['com.other.agent']);

  const missing = healthySnapshot();
  missing.expected.startup.requiredItemIds = [EXPECTED_BUNDLE_ID];
  report = evaluateRuntimeDiagnostics(missing);
  check = checkOf(report, 'startup_login');
  assert.deepEqual(codesOf(report, 'startup_login'), ['startup-item-missing']);
  assert.deepEqual(check.details.missingItemIds, [EXPECTED_BUNDLE_ID]);
});

// ---------------------------------------------------------------------------
// 9. Crash loops / recovery state
// ---------------------------------------------------------------------------

test('crash loops are computed from crash timestamps relative to capturedAt', () => {
  const loop = healthySnapshot();
  loop.observed.recovery.crashes = [
    { at: '2026-12-21T09:59:00.000Z' },
    '2026-12-21T09:58:00.000Z',
    { at: '2026-12-21T09:56:00.000Z' },
  ];
  let report = evaluateRuntimeDiagnostics(loop);
  let check = checkOf(report, 'crash_recovery');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['crash-loop']);
  assert.equal(check.details.recentCrashes, 3);
  assert.equal(check.details.crashLoop, true);
  assert.match(check.summary, /crash loop/i);
  assert.equal(check.remediation.automatic, false);

  const two = healthySnapshot();
  two.observed.recovery.crashes = ['2026-12-21T09:59:00.000Z', '2026-12-21T09:58:00.000Z'];
  report = evaluateRuntimeDiagnostics(two);
  check = checkOf(report, 'crash_recovery');
  assert.equal(check.status, 'warn');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['recent-crashes']);
  assert.equal(check.details.recentCrashes, 2);
  assert.equal(check.details.crashLoop, false);

  const old = healthySnapshot();
  old.observed.recovery.crashes = ['2026-12-21T09:00:00.000Z', '2026-12-20T23:00:00.000Z'];
  report = evaluateRuntimeDiagnostics(old);
  check = checkOf(report, 'crash_recovery');
  assert.equal(check.status, 'pass');
  assert.equal(check.details.recentCrashes, 0);

  const future = healthySnapshot();
  future.observed.recovery.crashes = ['2026-12-21T10:01:00.000Z'];
  assert.equal(checkOf(evaluateRuntimeDiagnostics(future), 'crash_recovery').status, 'pass');

  const boundary = healthySnapshot();
  boundary.expected.recovery.crashThreshold = 1;
  boundary.observed.recovery.crashes = ['2026-12-21T09:55:00.000Z'];
  report = evaluateRuntimeDiagnostics(boundary);
  assert.equal(checkOf(report, 'crash_recovery').status, 'fail');
  assert.ok(codesOf(report, 'crash_recovery').includes('crash-loop'));
});

test('recovery state: in-progress, failed, exhausted, failed attempt, disabled', () => {
  const recovering = healthySnapshot();
  recovering.observed.recovery.state = 'recovering';
  let report = evaluateRuntimeDiagnostics(recovering);
  assert.equal(checkOf(report, 'crash_recovery').status, 'warn');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['recovery-in-progress']);

  const backoff = healthySnapshot();
  backoff.observed.recovery.state = 'backoff';
  assert.deepEqual(codesOf(evaluateRuntimeDiagnostics(backoff), 'crash_recovery'), ['recovery-in-progress']);

  const failed = healthySnapshot();
  failed.observed.recovery.state = 'failed';
  report = evaluateRuntimeDiagnostics(failed);
  assert.equal(checkOf(report, 'crash_recovery').status, 'fail');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['recovery-failed']);

  const exhausted = healthySnapshot();
  exhausted.observed.recovery.attempts = 5;
  report = evaluateRuntimeDiagnostics(exhausted);
  assert.equal(checkOf(report, 'crash_recovery').status, 'fail');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['recovery-exhausted']);
  assert.equal(checkOf(report, 'crash_recovery').details.recoveryExhausted, true);

  const lastFailed = healthySnapshot();
  lastFailed.observed.recovery.lastRecovery = { at: '2026-12-21T09:50:00.000Z', result: 'failed' };
  report = evaluateRuntimeDiagnostics(lastFailed);
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['last-recovery-failed']);

  const disabledWithCrash = healthySnapshot();
  disabledWithCrash.observed.recovery.state = 'disabled';
  disabledWithCrash.observed.recovery.crashes = ['2026-12-21T09:59:00.000Z'];
  report = evaluateRuntimeDiagnostics(disabledWithCrash);
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['recent-crashes', 'recovery-disabled']);
  assert.equal(checkOf(report, 'crash_recovery').details.recoveryState, 'disabled');

  const disabledClean = healthySnapshot();
  disabledClean.observed.recovery.state = 'disabled';
  assert.equal(checkOf(evaluateRuntimeDiagnostics(disabledClean), 'crash_recovery').status, 'pass');
});

test('missing or malformed crash/recovery observations stay Untested', () => {
  const noRecovery = healthySnapshot();
  delete noRecovery.observed.recovery;
  let report = evaluateRuntimeDiagnostics(noRecovery);
  assert.equal(checkOf(report, 'crash_recovery').status, 'untested');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['recovery-unobserved']);

  const noCrashes = healthySnapshot();
  delete noCrashes.observed.recovery.crashes;
  report = evaluateRuntimeDiagnostics(noCrashes);
  assert.equal(checkOf(report, 'crash_recovery').status, 'untested');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['crash-history-unobserved']);

  const junkCrash = healthySnapshot();
  junkCrash.observed.recovery.crashes = ['not-a-date'];
  report = evaluateRuntimeDiagnostics(junkCrash);
  assert.equal(checkOf(report, 'crash_recovery').status, 'untested');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['crash-history-invalid']);

  const noState = healthySnapshot();
  delete noState.observed.recovery.state;
  report = evaluateRuntimeDiagnostics(noState);
  assert.equal(checkOf(report, 'crash_recovery').status, 'untested');
  assert.deepEqual(codesOf(report, 'crash_recovery'), ['recovery-state-unobserved']);
});

// ---------------------------------------------------------------------------
// 10. Duplicate runtimes / schedulers
// ---------------------------------------------------------------------------

test('duplicate live runtimes and schedulers fail; dead/duplicate entries do not double count', () => {
  const duplicateRuntime = healthySnapshot();
  duplicateRuntime.observed.instances.runtimes.push({ pid: 5555, alive: true, isRuntimeCommand: true, repoRoot: REPO_ROOT, profileId: 'default', port: 3996 });
  let report = evaluateRuntimeDiagnostics(duplicateRuntime);
  let check = checkOf(report, 'single_runtime_scheduler');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['duplicate-runtime']);
  assert.equal(check.details.liveRuntimes, 2);
  assert.equal(check.details.duplicateRuntimes, 1);
  assert.equal(check.remediation.automatic, false);

  const duplicateScheduler = healthySnapshot();
  duplicateScheduler.observed.instances.schedulers.push({ runtimePid: RUNTIME_PID, active: true, authoritative: true });
  report = evaluateRuntimeDiagnostics(duplicateScheduler);
  check = checkOf(report, 'single_runtime_scheduler');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['duplicate-schedulers']);
  assert.equal(check.details.activeSchedulers, 2);

  const foreignScheduler = healthySnapshot();
  foreignScheduler.observed.instances.schedulers[0].runtimePid = 5555;
  report = evaluateRuntimeDiagnostics(foreignScheduler);
  check = checkOf(report, 'single_runtime_scheduler');
  assert.equal(check.status, 'fail');
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['scheduler-runtime-mismatch']);
  assert.equal(check.details.schedulerOwnedByRuntime, false);

  const deadDuplicate = healthySnapshot();
  deadDuplicate.observed.instances.runtimes.push({ pid: 5555, alive: false, isRuntimeCommand: true });
  assert.equal(checkOf(evaluateRuntimeDiagnostics(deadDuplicate), 'single_runtime_scheduler').status, 'pass');

  const samePidTwice = healthySnapshot();
  samePidTwice.observed.instances.runtimes.push({ ...samePidTwice.observed.instances.runtimes[0] });
  assert.equal(checkOf(evaluateRuntimeDiagnostics(samePidTwice), 'single_runtime_scheduler').status, 'pass');

  const notRuntimeCommand = healthySnapshot();
  notRuntimeCommand.observed.instances.runtimes.push({ pid: 6000, alive: true, isRuntimeCommand: false });
  assert.equal(checkOf(evaluateRuntimeDiagnostics(notRuntimeCommand), 'single_runtime_scheduler').status, 'pass');
});

test('scheduler/liveness observations: non-authoritative, unknown owner, none, missing inventory', () => {
  const nonAuthoritative = healthySnapshot();
  nonAuthoritative.observed.instances.schedulers[0].authoritative = false;
  let report = evaluateRuntimeDiagnostics(nonAuthoritative);
  assert.equal(checkOf(report, 'single_runtime_scheduler').status, 'warn');
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['non-authoritative-scheduler']);

  const unknownOwner = healthySnapshot();
  delete unknownOwner.observed.instances.schedulers[0].runtimePid;
  report = evaluateRuntimeDiagnostics(unknownOwner);
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['scheduler-owner-unknown']);
  assert.equal(checkOf(report, 'single_runtime_scheduler').status, 'warn');

  const noScheduler = healthySnapshot();
  noScheduler.observed.instances.schedulers = [];
  report = evaluateRuntimeDiagnostics(noScheduler);
  assert.equal(checkOf(report, 'single_runtime_scheduler').status, 'warn');
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['no-active-scheduler']);
  assert.equal(checkOf(report, 'single_runtime_scheduler').details.activeSchedulers, 0);

  const activeFromStarted = healthySnapshot();
  activeFromStarted.observed.instances.schedulers = [{ runtimePid: RUNTIME_PID, started: true, authoritative: true }];
  assert.equal(checkOf(evaluateRuntimeDiagnostics(activeFromStarted), 'single_runtime_scheduler').status, 'pass');

  const noRuntimeInventory = healthySnapshot();
  noRuntimeInventory.observed.instances.runtimes = [];
  report = evaluateRuntimeDiagnostics(noRuntimeInventory);
  let check = checkOf(report, 'single_runtime_scheduler');
  assert.equal(check.status, 'untested');
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['runtime-inventory-empty']);
  assert.equal(check.details.liveRuntimes, 0);

  const missingSchedulers = healthySnapshot();
  delete missingSchedulers.observed.instances.schedulers;
  report = evaluateRuntimeDiagnostics(missingSchedulers);
  assert.equal(checkOf(report, 'single_runtime_scheduler').status, 'untested');
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['scheduler-inventory-unobserved']);

  const noInstances = healthySnapshot();
  delete noInstances.observed.instances;
  report = evaluateRuntimeDiagnostics(noInstances);
  assert.equal(checkOf(report, 'single_runtime_scheduler').status, 'untested');
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['instances-unobserved']);

  const mismatchPid = healthySnapshot();
  mismatchPid.observed.instances.runtimes[0].pid = 5555;
  report = evaluateRuntimeDiagnostics(mismatchPid);
  assert.deepEqual(codesOf(report, 'single_runtime_scheduler'), ['runtime-pid-mismatch']);
  assert.equal(checkOf(report, 'single_runtime_scheduler').status, 'warn');
});

// ---------------------------------------------------------------------------
// Privacy, serialization validation, remediation safety
// ---------------------------------------------------------------------------

test('report never copies secrets, prompts, raw bodies, commands or repository contents', () => {
  const markers = [
    'MARKER-SECRET-9f2',
    'MARKER-PROMPT-3c1',
    'MARKER-REPOS-7a4',
    'MARKER-LOG-8d0',
  ];
  const snapshot = healthySnapshot();
  snapshot.notes = markers[2];
  snapshot.expected.apiToken = markers[0];
  snapshot.observed.runtime.process.argv.push('--token', markers[0]);
  snapshot.observed.runtime.metadata.rawLog = markers[3];
  snapshot.observed.endpoint.body.prompt = markers[1];
  snapshot.observed.endpoint.body.repoContents = markers[2];
  snapshot.observed.endpoint.body.token = markers[0];
  snapshot.observed.endpoint.body.headers = { authorization: `Bearer ${markers[0]}` };
  snapshot.observed.bundle.config.values.SHALL_API_TOKEN = markers[0];
  snapshot.observed.bundle.extra = markers[1];
  snapshot.observed.database.rows = [{ prompt: markers[1], contents: markers[2] }];
  snapshot.observed.database.lastLog = markers[3];
  snapshot.observed.startup.items[0].prompt = markers[1];
  snapshot.observed.instances.schedulers[0].prompt = markers[1];

  const report = evaluateRuntimeDiagnostics(snapshot);
  assert.equal(report.overall.status, 'ready', JSON.stringify(report.checks.filter((check) => check.status !== 'pass')));
  const json = serializeRuntimeDiagnostics(report);
  for (const marker of markers) assert.equal(json.includes(marker), false, `${marker} leaked into the report`);
  assert.equal(json.includes('MARKER-'), false);
  assert.equal(/Bearer/i.test(json), false);

  const keys = collectKeys(report);
  for (const forbidden of ['body', 'token', 'secret', 'prompt', 'contents', 'command', 'argv', 'headers', 'env', 'log']) {
    assert.equal(keys.has(forbidden), false, `forbidden report key ${forbidden}`);
  }
  assert.ok(json.length < 64 * 1024);
  assert.equal(validateRuntimeDiagnosticsReport(JSON.parse(json)).valid, true);
});

test('every non-pass check carries static, manual, safe remediation and pass checks carry none', () => {
  const snapshot = healthySnapshot();
  snapshot.observed.version.runtime = '0.0.9';
  snapshot.observed.port.listeners = [{ pid: 9999, address: '127.0.0.1', port: 3995 }];
  snapshot.observed.endpoint.body.app = 'Not Shall';
  snapshot.observed.database.readiness.ready = false;
  snapshot.observed.recovery.crashes = ['2026-12-21T09:59:00.000Z'];
  snapshot.observed.instances.schedulers.push({ runtimePid: RUNTIME_PID, active: true, authoritative: true });
  snapshot.observed.bundle.entries = snapshot.observed.bundle.entries.filter((entry) => entry.role !== 'icon');
  const report = evaluateRuntimeDiagnostics(snapshot);
  const nonPass = report.checks.filter((check) => check.status !== 'pass');
  assert.ok(nonPass.length >= 5);
  assert.equal(report.counts.fail + report.counts.warn + report.counts.untested, nonPass.length);
  for (const check of nonPass) {
    assert.ok(check.remediation, `${check.id} has remediation`);
    assert.equal(typeof check.remediation.code, 'string');
    assert.notEqual(check.remediation.code, 'review-diagnostics', `${check.id} maps to a specific remediation group`);
    assert.equal(check.remediation.automatic, false);
    assert.ok(Array.isArray(check.remediation.steps));
    assert.ok(check.remediation.steps.length >= 1 && check.remediation.steps.length <= 8);
    for (const step of check.remediation.steps) assert.ok(typeof step === 'string' && step.length > 0 && step.length <= 600);
    assert.ok(check.details.codes.includes(check.remediation.forIssue));
    assert.equal(validateRuntimeDiagnosticsReport(report).valid, true);
  }
  for (const check of report.checks.filter((entry) => entry.status === 'pass')) assert.equal(check.remediation, null);
});

test('report validation rejects tampered structure, unsafe keys and non-serializable values', () => {
  const report = evaluateRuntimeDiagnostics(healthySnapshot());
  const failures = [];
  const expectInvalid = (mutate, wantedCode) => {
    const bad = clone(report);
    mutate(bad);
    const result = validateRuntimeDiagnosticsReport(bad);
    assert.equal(result.valid, false);
    if (wantedCode) assert.ok(result.errors.some((error) => error.code === wantedCode), JSON.stringify(result.errors));
    failures.push(bad);
  };

  expectInvalid((bad) => { bad.overall.status = 'needs_attention'; bad.overall.label = 'Needs attention'; }, 'overall-mismatch');
  expectInvalid((bad) => { bad.overall.label = 'Fine'; }, 'wrong-label');
  expectInvalid((bad) => { bad.counts.pass = 9; }, 'count-mismatch');
  expectInvalid((bad) => { bad.checks.pop(); }, 'wrong-check-count');
  expectInvalid((bad) => { bad.checks[0].status = 'ok'; }, 'invalid-enum');
  expectInvalid((bad) => { bad.checks[0].title = 'Something else'; }, 'wrong-title');
  expectInvalid((bad) => { bad.checks[0].remediation = { code: 'x', summary: 'x', steps: ['x'], automatic: false }; }, 'unexpected-remediation');
  expectInvalid((bad) => {
    bad.checks[1].status = 'warn';
    bad.counts.pass -= 1; bad.counts.warn += 1;
    bad.overall.status = 'needs_attention'; bad.overall.label = 'Needs attention';
    bad.checks[1].remediation = { code: 'x', summary: 'x', steps: ['x'], automatic: true };
  }, 'unsafe-remediation');
  expectInvalid((bad) => { bad.checks[0].details.token = 'x'; }, 'forbidden-key');
  expectInvalid((bad) => { bad.checks[0].details.ratio = Number.NaN; }, 'non-finite-number');
  expectInvalid((bad) => { bad.checks[0].details.run = () => {}; }, 'not-json');
  expectInvalid((bad) => { bad.checks[0].details.missing = undefined; }, 'not-json');
  expectInvalid((bad) => { bad.cycle = bad; }, 'cycle');
  expectInvalid((bad) => { bad.capturedAt = 'yesterday'; }, 'invalid-timestamp');
  expectInvalid((bad) => { bad.checks[0].details = new Map(); }, 'not-plain-object');
  expectInvalid((bad) => { bad.limits = []; }, 'invalid-limits');

  for (const bad of failures) {
    assert.throws(
      () => serializeRuntimeDiagnostics(bad),
      (error) => error instanceof RuntimeDiagnosticsError && error.code === 'diagnostics/invalid-report',
    );
  }
  // A valid report still serializes; malformed JSON never parses.
  assert.equal(typeof serializeRuntimeDiagnostics(report), 'string');
  assert.throws(
    () => parseRuntimeDiagnostics('{not json'),
    (error) => error instanceof RuntimeDiagnosticsError && error.code === 'diagnostics/invalid-report',
  );
  assert.throws(
    () => parseRuntimeDiagnostics(JSON.stringify({ schemaVersion: 1 })),
    (error) => error instanceof RuntimeDiagnosticsError && error.code === 'diagnostics/invalid-report',
  );
  assert.throws(
    () => parseRuntimeDiagnostics('x'.repeat(70 * 1024)),
    (error) => error instanceof RuntimeDiagnosticsError && error.code === 'diagnostics/invalid-report',
  );
});

test('status vocabulary and counts cover pass/warn/fail/untested transitions', () => {
  assert.deepEqual([...OVERALL_STATUSES], ['ready', 'needs_attention', 'untested']);
  assert.deepEqual([...CHECK_STATUSES], ['pass', 'warn', 'fail', 'untested']);

  const warned = healthySnapshot();
  warned.observed.version.runtime = '0.0.9';
  let report = evaluateRuntimeDiagnostics(warned);
  assert.equal(report.overall.status, 'needs_attention');
  assert.equal(report.counts.warn, 1);
  assert.equal(report.counts.fail, 0);
  assert.equal(report.overall.label, 'Needs attention');

  const failed = healthySnapshot();
  failed.observed.endpoint.body.app = 'Foreign';
  report = evaluateRuntimeDiagnostics(failed);
  assert.equal(report.overall.status, 'needs_attention');
  assert.equal(report.counts.fail, 1);

  const mixed = healthySnapshot();
  mixed.observed.endpoint.body.app = 'Foreign';
  mixed.observed.version.runtime = '0.0.9';
  delete mixed.observed.startup;
  report = evaluateRuntimeDiagnostics(mixed);
  assert.equal(report.overall.status, 'needs_attention');
  assert.equal(report.counts.fail, 1);
  assert.equal(report.counts.warn, 1);
  assert.equal(report.counts.untested, 1);
  assert.equal(report.overall.summary, '1 failed, 1 warned and 1 untested (7 passed).');

  const withUntested = healthySnapshot();
  delete withUntested.observed.startup;
  report = evaluateRuntimeDiagnostics(withUntested);
  assert.equal(report.overall.status, 'untested');
  assert.equal(report.overall.label, 'Untested');
  assert.equal(report.counts.untested, 1);
  assert.equal(report.counts.pass, 9);
});
