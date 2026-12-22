// V6.4 §O02 — REAL-host resource facts → scheduler claim behavior E2E.
//
// Default test runs skip this (opt-in live probe). Run it explicitly:
//
//   SHALL_V64_RESOURCE_CLAIMS_E2E=1 \
//   SHALL_V64_RESOURCE_CLAIMS_E2E_EVIDENCE=reports/evidence/v64-resource-claims-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-resource-claims-e2e.test.js
//
// What it proves on THIS Mac with a temp SQLite file + temp dataDir and a
// deterministic blocking worker seam (no model, provider or network call):
//   1. Flag OFF baseline: SHALL_RESOURCE_PROFILE_AWARE unset. The scheduler
//      claims up to its configured concurrency (4) across 3 projects x 2
//      per-project lanes, GET /api/v1/execution/resources reports the
//      unchanged shape (resourceProfile.enabled false, report null), and no
//      resource-profile state file is written.
//   2. Flag ON, real host facts (SHALL_RESOURCE_PROFILE_AWARE=1,
//      SHALL_RESOURCE_PROFILE=performance, no injected sample): the bounded
//      read-only macOS probe supplies power/battery/thermal + kernel memory
//      pressure/load/swap/disk; the evaluator report is complete; the claim
//      ceiling actually applied equals the reported effectiveConcurrency and
//      equals the independent min(configured, profileCap, cpuShareCap)
//      derivation; the GET endpoint returns the same report/limits/facts.
//      Observed active workers never exceed the cap at any claim gate.
//   3. Live tightening with the SAME real host facts: an explicit profile
//      switch to battery_saver immediately lowers the cap to 1 without
//      aborting already-running claims; after they drain, at most one new
//      claim runs at a time. The state file is rewritten with the new state.
//   4. No unrelated process is signalled (process.kill calls = 0); no child
//      process is left behind by the probe. It does NOT observe model unload or
//      indexing deferral: no such consumer exists in this base (the report only
//      surfaces hints).
//
// The fixture deliberately does not pin live magnitudes that change per
// sample (load average, memory pressure band, battery %, swap). It pins the
// stable facts (cpu count = os.cpus().length, disk total from statfs) and
// checks the ceiling against the evaluator's own report so a real memory
// warning that yields 1 slot is an honest observation, not a test failure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import {
  createResourceSchedulerProfile,
  resourceProfileStatePath,
  RESOURCE_PROFILE_SCHEDULER_STATE_FILE,
} from '../src/resourceSchedulerAdapter.js';
import { createHostResourceFacts, probeHostResourceFacts } from '../src/hostResourceFacts.js';
import { parseResourceProfileState } from '../../../packages/shall-product/src/resourceProfiles.js';

const RUN = process.env.SHALL_V64_RESOURCE_CLAIMS_E2E === '1';
const SKIP = RUN ? false : 'opt-in real-host resource claims E2E: set SHALL_V64_RESOURCE_CLAIMS_E2E=1';
const EVIDENCE_RAW = process.env.SHALL_V64_RESOURCE_CLAIMS_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const CONFIGURED_CONCURRENCY = 4;
const PER_PROJECT_CONCURRENCY = 2;
const PROJECT_COUNT = 3;
const RUNS_PER_PROJECT = 3;
const SEEDED_RUNS = PROJECT_COUNT * RUNS_PER_PROJECT;
const OBSERVATION_WINDOW_MS = 600;
const QUIET_WINDOW_MS = 200;

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

async function waitFor(predicate, { timeout = 15_000, interval = 5, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) { lastError = error; }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    }
    await sleep(interval);
  }
}

async function appJson(app, path) {
  const res = await app.request(path);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

async function createProject(app, name) {
  const listed = await appJson(app, '/api/v1/workspaces');
  assert.equal(listed.status, 200);
  const workspaceId = listed.body.workspaces[0].id;
  const res = await app.request('/api/v1/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, workspaceId }),
  });
  assert.equal(res.status, 201, `create project ${name}`);
  const body = await res.json();
  return body.project;
}

/** A deterministic blocking worker seam: claims stay active until the test
 *  explicitly releases them. It records the gate (cap, active) seen at every
 *  claim, the running peak, and every abort reason. */
function createBlockingWorker() {
  const state = {
    started: [],
    active: 0,
    maxActive: 0,
    aborted: [],
    pending: new Map(),
    claimLog: [],
    gateViolations: [],
  };
  const worker = (run, { signal, scheduler }) => new Promise((resolvePromise) => {
    const status = scheduler.resourceStatus();
    const claim = {
      id: run.id,
      projectId: run.project_id,
      activeAtClaim: scheduler.active.size,
      capAtClaim: status.effectiveConcurrency,
    };
    state.claimLog.push(claim);
    if (!(claim.activeAtClaim <= claim.capAtClaim)) state.gateViolations.push(claim);
    state.active += 1;
    state.maxActive = Math.max(state.maxActive, state.active);
    state.started.push(run.id);
    let done = false;
    const finish = (outcome) => {
      if (done) return;
      done = true;
      state.pending.delete(run.id);
      state.active -= 1;
      resolvePromise(outcome);
    };
    state.pending.set(run.id, { complete: () => finish({ status: 'completed' }) });
    signal.addEventListener('abort', () => {
      state.aborted.push(String(signal.reason ?? 'aborted'));
      finish({ status: 'cancelled', error: String(signal.reason ?? 'aborted') });
    }, { once: true });
  });
  const releaseAll = () => {
    for (const entry of [...state.pending.values()]) entry.complete();
  };
  return { worker, state, releaseAll };
}

function seedQueuedPromptRuns(db, projectIds) {
  const ids = [];
  let seed = 0;
  for (const projectId of projectIds) {
    for (let i = 0; i < RUNS_PER_PROJECT; i += 1) {
      seed += 1;
      const id = `rc_e2e_${seed}`;
      const at = new Date(Date.UTC(2026, 0, 1) + seed * 1000).toISOString();
      db.prepare(`INSERT INTO prompt_runs
          (id, project_id, prompt_text, title, status, priority, position, created_at, updated_at, mode)
          VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(id, projectId, `resource claims e2e prompt ${seed}`, id, 'queued', 'medium', seed, at, at, 'ask');
      ids.push(id);
    }
  }
  return ids;
}

function makeRuntime({ dbPath, dataDir, worker }) {
  return createApp({
    dbPath,
    dataDir,
    autoStartScheduler: false,
    scheduler: {
      worker: worker.worker,
      concurrency: CONFIGURED_CONCURRENCY,
      perProjectConcurrency: PER_PROJECT_CONCURRENCY,
      pollMs: 5,
      leaseMs: 3_600_000,
      heartbeatMs: 500,
      monitorMs: 25,
    },
  });
}

async function disposeRuntime(runtime) {
  if (!runtime) return;
  try { await runtime.scheduler.stop({ timeoutMs: 2000 }); } catch { /* already stopped */ }
  try { runtime.db.close(); } catch { /* already closed */ }
}

/** Sample scheduler.active, prompt_runs running rows and the effective cap at
 *  a steady cadence for a bounded window. */
async function observeWindow(runtime, worker, { windowMs = OBSERVATION_WINDOW_MS, pollMs = 10 } = {}) {
  const from = Date.now();
  let samples = 0;
  let maxActive = 0;
  let maxWorkerActive = 0;
  let maxRunningRows = 0;
  const caps = new Set();
  const activeValues = new Set();
  while (Date.now() - from < windowMs) {
    const status = runtime.scheduler.resourceStatus();
    const active = runtime.scheduler.active.size;
    const runningRows = Number(runtime.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'running'").get().c);
    caps.add(status.effectiveConcurrency);
    activeValues.add(active);
    maxActive = Math.max(maxActive, active);
    maxWorkerActive = Math.max(maxWorkerActive, worker.state.active);
    maxRunningRows = Math.max(maxRunningRows, runningRows);
    samples += 1;
    await sleep(pollMs);
  }
  return {
    windowMs: Date.now() - from,
    pollMs,
    samples,
    maxActive,
    maxWorkerActive,
    maxRunningRows,
    capsSeen: [...caps].sort((a, b) => a - b),
    activeValuesSeen: [...activeValues].sort((a, b) => a - b),
  };
}

async function waitForQuiet(worker, { quietMs = QUIET_WINDOW_MS, timeout = 3000 } = {}) {
  const deadline = Date.now() + timeout;
  let lastCount = worker.state.started.length;
  let lastChange = Date.now();
  while (Date.now() < deadline) {
    await sleep(10);
    const count = worker.state.started.length;
    if (count !== lastCount) {
      lastCount = count;
      lastChange = Date.now();
    } else if (Date.now() - lastChange >= quietMs) {
      return true;
    }
  }
  return false;
}

/** The scheduler's cpuShareCap rule, re-derived here from the endpoint's own
 *  report facts (no resourcePolicy → activeLocalModels is 0). */
function expectedCpuShareCap(facts, cpuShare) {
  const cpu = facts?.cpu;
  if (!Number.isFinite(cpuShare) || cpuShare <= 0) return null;
  if (!cpu || !Number.isInteger(cpu.count) || cpu.count <= 0) return null;
  if (typeof cpu.loadAverage1m !== 'number' || !Number.isFinite(cpu.loadAverage1m) || cpu.loadAverage1m < 0) return null;
  const headroom = cpu.count * cpuShare - cpu.loadAverage1m;
  return headroom >= 1 ? Math.floor(headroom) : 1;
}

function reportSummary(report) {
  if (!report) return null;
  return {
    generatedAt: report.generatedAt,
    requestedProfile: report.requestedProfile,
    effectiveProfile: report.effectiveProfile,
    autoDowngraded: report.autoDowngraded,
    factsComplete: report.factsComplete,
    missingFacts: report.missingFacts,
    invalidFacts: report.invalidFacts,
    limits: report.limits,
    pressure: { level: report.pressure?.level, reasonCodes: report.pressure?.reasonCodes },
    indexing: report.indexing,
    transition: report.transition
      ? { type: report.transition.type, changed: report.transition.changed, direction: report.transition.direction, reasonCodes: report.transition.reasonCodes }
      : null,
    facts: report.facts,
  };
}

function childProcesses() {
  try {
    const out = execFileSync('/bin/ps', ['-ax', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' });
    return out.split('\n').map((line) => line.trim().split(/\s+/)).filter((parts) => (
      parts.length >= 3 && Number(parts[1]) === process.pid && !/\/ps$/.test(parts[2])
    )).map((parts) => ({ pid: Number(parts[0]), comm: parts[2] }));
  } catch {
    return null;
  }
}

function withEnv(overrides, fn) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined;
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('V6.4 §O02 — real host facts cap scheduler claims: flag-off baseline vs flag-on claims and live tightening', { skip: SKIP }, async () => {
  const startedAt = new Date().toISOString();
  const evidencePath = EVIDENCE_RAW
    ? resolve(process.cwd(), EVIDENCE_RAW)
    : join(REPO_ROOT, 'reports', 'evidence', 'v64-resource-claims-2026-12-22.json');

  // Isolate the owner's SHALL_* configuration; capture what we need first.
  const savedEnvironment = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    kind: 'v64-resource-claims-e2e',
    title: 'V6.4 §O02 — REAL macOS host resource facts → scheduler claim ceiling; flag-off baseline, live claims and live tightening',
    branch: 'swarm/v64-resource-claims',
    base: '01b6711',
    timeline: { tree: 'tree-4f4d64d567ae884a', task: 'v64-resource-claims' },
    startedAt,
    finishedAt: null,
    ok: false,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    evidenceClass: 'LIVE_REAL_HOST_FACTS + TEMP_SQLITE + TEMP_DATA_DIR + DETERMINISTIC_BLOCKING_WORKER (opt-in E2E)',
    configuration: {
      optInEnv: 'SHALL_V64_RESOURCE_CLAIMS_E2E=1',
      flagOffEnv: { SHALL_RESOURCE_PROFILE_AWARE: null, SHALL_RESOURCE_PROFILE: null, SHALL_RESOURCE_AWARE: null },
      flagOnEnv: { SHALL_RESOURCE_PROFILE_AWARE: '1', SHALL_RESOURCE_PROFILE: 'performance', SHALL_RESOURCE_AWARE: null },
      scheduler: {
        configuredConcurrency: CONFIGURED_CONCURRENCY,
        perProjectConcurrency: PER_PROJECT_CONCURRENCY,
        pollMs: 5,
        leaseMs: 3_600_000,
        heartbeatMs: 500,
        monitorMs: 25,
      },
      projects: PROJECT_COUNT,
      queuedPromptRunsSeeded: SEEDED_RUNS,
      worker: 'deterministic blocking promise seam; claims only complete when the test releases them',
      storage: 'temp SQLite file (real migrations through createApp) + temp dataDir (mkdtemp); owner dataDir untouched',
      stateFileName: RESOURCE_PROFILE_SCHEDULER_STATE_FILE,
    },
    baselineFlagOff: null,
    flagOnRealHostFacts: null,
    processSafety: null,
    limits: [],
  };

  const killCalls = [];
  const realProcessKill = process.kill;
  process.kill = function patchedProcessKill(pid, signal) {
    killCalls.push({ pid: String(pid), signal: signal === undefined ? 'SIGTERM' : String(signal) });
    return realProcessKill.call(process, pid, signal);
  };

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-resource-claims-e2e-'));
  let liveRuntime = null;
  let failure = null;
  let childrenBefore = childProcesses();

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  try {
    // -----------------------------------------------------------------------
    // Phase 1 — flag OFF baseline. The scheduler must use the configured
    // concurrency only: 4 claims across 3 projects x 2 per-project lanes.
    // -----------------------------------------------------------------------
    const offDir = join(tempBase, 'off');
    mkdirSync(offDir, { recursive: true });
    const offStatePath = resourceProfileStatePath(offDir);
    const offWorker = createBlockingWorker();
    let offRuntime = makeRuntime({
      dbPath: join(offDir, 'shall-control-center.db'),
      dataDir: offDir,
      worker: offWorker,
    });
    liveRuntime = offRuntime;

    const offProjects = [];
    for (let i = 0; i < PROJECT_COUNT; i += 1) offProjects.push(await createProject(offRuntime.app, `Claims off project ${i + 1}`));
    const offSeeded = seedQueuedPromptRuns(offRuntime.db, offProjects.map((project) => project.id));
    assert.equal(offSeeded.length, SEEDED_RUNS);
    assert.equal(existsSync(offStatePath), false, 'flag off: no profile state file before start');

    offRuntime.scheduler.start();
    await waitFor(() => offWorker.state.maxActive >= 2, { label: 'flag-off baseline allows >= 2 concurrent claims' });
    await waitForQuiet(offWorker, { quietMs: QUIET_WINDOW_MS });
    const offWindow = await observeWindow(offRuntime, offWorker);
    const offEndpoint = await appJson(offRuntime.app, '/api/v1/execution/resources');
    const offSchedulerStatus = offRuntime.scheduler.resourceStatus();
    assert.equal(offEndpoint.status, 200);
    assert.equal(offEndpoint.body.resourceProfile.enabled, false, 'flag off: resourceProfile gate not installed');
    assert.equal(offEndpoint.body.resourceProfile.report, null);
    assert.equal(offEndpoint.body.enabled, false, 'flag off: resource scheduler reports disabled');
    assert.equal(offEndpoint.body.effectiveConcurrency, CONFIGURED_CONCURRENCY);
    assert.equal(offEndpoint.body.configuredConcurrency, CONFIGURED_CONCURRENCY);
    assert.equal(offEndpoint.body.effectiveConcurrency, offSchedulerStatus.effectiveConcurrency);
    const offCapacity = PROJECT_COUNT * PER_PROJECT_CONCURRENCY;
    const expectedOffPeak = Math.min(CONFIGURED_CONCURRENCY, offCapacity);
    assert.equal(offWindow.maxActive, expectedOffPeak, 'flag off: all configured lanes are used (no resource ceiling)');
    assert.ok(offWindow.maxActive >= 2, 'flag off baseline permits multiple concurrent claims');
    assert.equal(offWorker.state.aborted.length, 0, 'no aborts during the baseline observation');
    assert.deepEqual(offWorker.state.gateViolations, []);
    assert.equal(existsSync(offStatePath), false, 'flag off: no profile state file written during claims');

    evidence.baselineFlagOff = {
      flag: 'SHALL_RESOURCE_PROFILE_AWARE unset',
      expectedOffPeak,
      configuredConcurrency: CONFIGURED_CONCURRENCY,
      perProjectConcurrency: PER_PROJECT_CONCURRENCY,
      projects: PROJECT_COUNT,
      seededPromptRuns: SEEDED_RUNS,
      observed: {
        ...offWindow,
        claimsStarted: offWorker.state.started.length,
        aborted: offWorker.state.aborted.length,
        claimLog: offWorker.state.claimLog.slice(0, 8),
      },
      endpoint: {
        httpStatus: offEndpoint.status,
        enabled: offEndpoint.body.enabled,
        configuredConcurrency: offEndpoint.body.configuredConcurrency,
        effectiveConcurrency: offEndpoint.body.effectiveConcurrency,
        resourceProfileEnabled: offEndpoint.body.resourceProfile.enabled,
        resourceProfileReport: offEndpoint.body.resourceProfile.report,
        recommendedConcurrency: offEndpoint.body.recommendedConcurrency,
      },
      stateFile: {
        fileName: RESOURCE_PROFILE_SCHEDULER_STATE_FILE,
        existsBeforeStart: false,
        existsAfterObservation: false,
        existsAfterStop: null,
      },
    };

    await disposeRuntime(offRuntime);
    liveRuntime = null;
    evidence.baselineFlagOff.stateFile.existsAfterStop = existsSync(offStatePath);
    assert.equal(evidence.baselineFlagOff.stateFile.existsAfterStop, false, 'flag off: still no profile state file after stop');

    // -----------------------------------------------------------------------
    // Phase 2 — flag ON with REAL macOS host facts (no injected sample).
    // -----------------------------------------------------------------------
    const onDir = join(tempBase, 'on');
    mkdirSync(onDir, { recursive: true });
    const onStatePath = resourceProfileStatePath(onDir);
    const onWorker = createBlockingWorker();
    const onRuntime = withEnv({
      SHALL_RESOURCE_PROFILE_AWARE: '1',
      SHALL_RESOURCE_PROFILE: 'performance',
      SHALL_RESOURCE_AWARE: undefined,
    }, () => makeRuntime({
      dbPath: join(onDir, 'shall-control-center.db'),
      dataDir: onDir,
      worker: onWorker,
    }));
    liveRuntime = onRuntime;
    assert.ok(onRuntime.scheduler.resourceProfile.config, 'flag on: app installed the resourceProfile gate');
    assert.equal(onRuntime.scheduler.resourceStatus().resourceProfile.report, null, 'no evaluation before start');
    assert.equal(existsSync(onStatePath), false, 'flag on: no state file before the first evaluation');

    const onProjects = [];
    for (let i = 0; i < PROJECT_COUNT; i += 1) onProjects.push(await createProject(onRuntime.app, `Claims on project ${i + 1}`));
    const onSeeded = seedQueuedPromptRuns(onRuntime.db, onProjects.map((project) => project.id));
    assert.equal(onSeeded.length, SEEDED_RUNS);

    const arrivedAt = Date.now();
    onRuntime.scheduler.start();
    await waitFor(() => {
      const status = onRuntime.scheduler.resourceStatus();
      return status.resourceProfile.report !== null
        && status.resourceProfile.report.factsComplete === true
        && status.resourceProfile.report.missingFacts.length === 0;
    }, { timeout: 20_000, label: 'real macOS host facts fill a complete resource-profile report' });

    const firstStatus = onRuntime.scheduler.resourceStatus();
    const firstReport = firstStatus.resourceProfile.report;
    assert.equal(firstReport.requestedProfile, 'performance');
    assert.deepEqual(firstReport.missingFacts, [], 'real probe supplied power/battery/thermal + cpu/memory/swap/disk');
    assert.deepEqual(firstReport.invalidFacts, []);
    assert.equal(firstReport.factsComplete, true);

    // The GET endpoint must carry the same report, facts and ceiling.
    const onEndpoint = await appJson(onRuntime.app, '/api/v1/execution/resources');
    const afterEndpointStatus = onRuntime.scheduler.resourceStatus();
    assert.equal(onEndpoint.status, 200);
    const onBody = onEndpoint.body;
    assert.equal(onBody.effectiveConcurrency, afterEndpointStatus.effectiveConcurrency);
    assert.equal(onBody.effectiveConcurrency, firstStatus.effectiveConcurrency, 'cap stable between scheduler and endpoint read');
    assert.equal(onBody.resourceProfile.enabled, true);
    assert.equal(onBody.resourceProfile.requestedProfile, 'performance');
    assert.deepEqual(onBody.resourceProfile.missingFacts, []);
    assert.deepEqual(onBody.resourceProfile.invalidFacts, []);
    assert.equal(onBody.resourceProfile.report.factsComplete, true);
    assert.deepEqual(onBody.resourceProfile.limits, onBody.resourceProfile.report.limits);
    assert.equal(onBody.resourceProfile.profileCap, onBody.resourceProfile.report.limits.maxConcurrency);
    const derivedCpuShareCap = expectedCpuShareCap(onBody.resourceProfile.report.facts, onBody.resourceProfile.report.limits.cpuShare);
    assert.equal(onBody.resourceProfile.cpuShareCap, derivedCpuShareCap, 'cpuShareCap re-derived from the report facts');
    const derivedCap = Math.min(
      onBody.configuredConcurrency,
      onBody.resourceProfile.profileCap,
      derivedCpuShareCap === null ? Infinity : derivedCpuShareCap,
    );
    assert.equal(onBody.effectiveConcurrency, derivedCap, 'effectiveConcurrency = min(configured, profileCap, cpuShareCap)');
    assert.equal(onBody.resourceProfile.effectiveCap, Math.min(onBody.resourceProfile.profileCap, derivedCpuShareCap ?? Infinity));

    // Shape / stable-value checks on the real facts (no unstable magnitudes pinned).
    const facts = onBody.resourceProfile.report.facts;
    assert.equal(typeof facts.power.onAc, 'boolean');
    assert.equal(typeof facts.power.lowPowerMode, 'boolean');
    assert.ok(['nominal', 'fair', 'serious', 'critical'].includes(facts.thermal));
    assert.equal(typeof facts.battery.present, 'boolean');
    if (facts.battery.present) {
      assert.ok(Number.isFinite(facts.battery.percent) && facts.battery.percent >= 0 && facts.battery.percent <= 100);
      assert.ok(facts.battery.charging === null || typeof facts.battery.charging === 'boolean');
    }
    assert.ok(Number.isInteger(facts.cpu.count) && facts.cpu.count > 0);
    assert.ok(Number.isFinite(facts.cpu.loadAverage1m) && facts.cpu.loadAverage1m >= 0);
    assert.ok(['normal', 'warning', 'critical'].includes(facts.memory.pressure));
    assert.ok(Number.isFinite(facts.swap.usedBytes) && facts.swap.usedBytes >= 0);
    assert.ok(Number.isFinite(facts.swap.totalBytes) && facts.swap.totalBytes >= 0);
    assert.ok(Number.isFinite(facts.disk.freeBytes) && facts.disk.freeBytes >= 0);
    assert.ok(Number.isFinite(facts.disk.totalBytes) && facts.disk.totalBytes > 0);
    const liveProbe = probeHostResourceFacts();
    assert.equal(liveProbe.platform, 'darwin');
    assert.equal(facts.cpu.count, liveProbe.cpuCount, 'report cpu count matches the real sysctl probe');
    assert.equal(facts.cpu.count, cpus().length, 'hw.ncpu matches os.cpus().length');
    assert.equal(facts.disk.totalBytes, liveProbe.diskTotalBytes, 'report disk total matches statfs');

    const capOn = afterEndpointStatus.effectiveConcurrency;
    assert.ok(Number.isInteger(capOn) && capOn >= 1 && capOn <= CONFIGURED_CONCURRENCY,
      `real host facts yield a sane ceiling (observed ${capOn})`);
    assert.equal(capOn, derivedCap);

    // Wait for the scheduler to fill the ceiling with blocked claims, then
    // observe a bounded window at a steady cadence.
    await waitFor(() => onWorker.state.maxActive >= capOn, { timeout: 5000, label: `claims fill the real-facts cap ${capOn}` });
    await waitForQuiet(onWorker, { quietMs: QUIET_WINDOW_MS });
    const onWindow = await observeWindow(onRuntime, onWorker);
    const afterWindowStatus = onRuntime.scheduler.resourceStatus();
    assert.equal(afterWindowStatus.effectiveConcurrency, capOn, 'ceiling stable across the short observation window');
    assert.equal(onWindow.maxActive, capOn, 'observed active workers reach but never exceed the cap');
    assert.equal(onWindow.maxWorkerActive, capOn);
    assert.equal(onWindow.maxRunningRows, capOn, 'prompt_runs rows marked running match observed active workers');
    assert.deepEqual(onWindow.capsSeen, [capOn]);
    assert.deepEqual(onWorker.state.gateViolations, [], 'every claim happened while active < effectiveConcurrency');
    assert.equal(onWorker.state.aborted.length, 0, 'no claim was aborted during the real-facts observation');
    assert.equal(onWorker.state.claimLog.length, onWorker.state.started.length);
    for (const claim of onWorker.state.claimLog) {
      assert.ok(claim.activeAtClaim <= claim.capAtClaim, `claim ${claim.id} active ${claim.activeAtClaim} <= cap ${claim.capAtClaim}`);
    }

    const onEndpointAfter = await appJson(onRuntime.app, '/api/v1/execution/resources');
    assert.equal(onEndpointAfter.status, 200);
    assert.equal(onEndpointAfter.body.effectiveConcurrency, capOn);
    assert.equal(onEndpointAfter.body.resourceProfile.report.limits.maxConcurrency, onEndpointAfter.body.resourceProfile.limits.maxConcurrency);
    assert.equal(onEndpointAfter.body.resourceProfile.limits.maxConcurrency, onBody.resourceProfile.limits.maxConcurrency,
      'report limits stayed consistent across the run');

    // The adapter persisted the evaluator state beside the runtime data.
    await waitFor(() => existsSync(onStatePath), { timeout: 5000, label: 'resource-profile state file persisted' });
    const savedState1 = parseResourceProfileState(readFileSync(onStatePath, 'utf8'));
    assert.equal(savedState1.requestedProfile, 'performance');
    assert.equal(savedState1.limits.maxConcurrency, onBody.resourceProfile.limits.maxConcurrency);

    evidence.flagOnRealHostFacts = {
      flag: 'SHALL_RESOURCE_PROFILE_AWARE=1 SHALL_RESOURCE_PROFILE=performance (no injected sample)',
      realHostFacts: {
        source: 'bounded read-only macOS probe via createHostResourceFacts() through app.js wiring',
        probeAtTestTime: liveProbe,
        reportFacts: facts,
        crossCheck: {
          cpuCountEqualsOsCpus: facts.cpu.count === cpus().length,
          cpuCountEqualsLiveProbe: facts.cpu.count === liveProbe.cpuCount,
          diskTotalEqualsLiveProbe: facts.disk.totalBytes === liveProbe.diskTotalBytes,
        },
      },
      beforeTighten: {
        endpointHttpStatus: onEndpoint.status,
        schedulerEffectiveConcurrency: firstStatus.effectiveConcurrency,
        endpointEffectiveConcurrency: onBody.effectiveConcurrency,
        configuredConcurrency: onBody.configuredConcurrency,
        profileCap: onBody.resourceProfile.profileCap,
        cpuShareCap: onBody.resourceProfile.cpuShareCap,
        derivedCpuShareCap,
        effectiveCap: onBody.resourceProfile.effectiveCap,
        report: reportSummary(onBody.resourceProfile.report),
        indexingPostpone: onBody.resourceProfile.indexingPostpone,
        releaseIdleModelIds: onBody.resourceProfile.releaseIdleModelIds,
        observation: {
          ...onWindow,
          claimsStarted: onWorker.state.started.length,
          claimsStartedIds: onWorker.state.started.slice(),
          aborted: onWorker.state.aborted.length,
          gateViolations: onWorker.state.gateViolations.length,
          claimLog: onWorker.state.claimLog.slice(),
        },
        stateFileAfterFirstReport: {
          fileName: RESOURCE_PROFILE_SCHEDULER_STATE_FILE,
          exists: existsSync(onStatePath),
          requestedProfile: savedState1.requestedProfile,
          effectiveProfile: savedState1.effectiveProfile,
          limits: savedState1.limits,
        },
        elapsedToFirstReportMs: Date.now() - arrivedAt,
      },
      tightening: null,
    };

    // -----------------------------------------------------------------------
    // Phase 3 — live tightening with the SAME real host facts. Switching to
    // the battery_saver profile must lower the cap to 1 immediately and never
    // abort claims already running. After they drain only one new claim runs.
    // -----------------------------------------------------------------------
    const beforeTighten = {
      cap: onRuntime.scheduler.resourceStatus().effectiveConcurrency,
      active: onRuntime.scheduler.active.size,
      started: onWorker.state.started.length,
      aborted: onWorker.state.aborted.length,
      workerActive: onWorker.state.active,
      effectiveProfile: onRuntime.scheduler.resourceStatus().resourceProfile.report.effectiveProfile,
    };
    assert.equal(beforeTighten.active, capOn);

    const tightenOption = createResourceSchedulerProfile({
      dataDir: onDir,
      profile: 'battery_saver',
      facts: createHostResourceFacts(),
    });
    onRuntime.scheduler.setResourceProfile(tightenOption);
    const immediately = {
      active: onRuntime.scheduler.active.size,
      aborted: onWorker.state.aborted.length,
      cap: onRuntime.scheduler.resourceStatus().effectiveConcurrency,
    };
    assert.equal(immediately.active, beforeTighten.active, 'setResourceProfile never aborts running claims');
    assert.equal(immediately.aborted, beforeTighten.aborted);

    await waitFor(() => {
      const status = onRuntime.scheduler.resourceStatus();
      return status.resourceProfile.report?.requestedProfile === 'battery_saver'
        && status.resourceProfile.report?.effectiveProfile === 'battery_saver'
        && status.effectiveConcurrency === 1
        && status.resourceProfile.report?.limits?.maxConcurrency === 1;
    }, { timeout: 10_000, label: 'battery_saver profile tightens the real-facts cap to 1' });

    const afterTransitionStatus = onRuntime.scheduler.resourceStatus();
    const afterTransition = {
      cap: afterTransitionStatus.effectiveConcurrency,
      active: onRuntime.scheduler.active.size,
      aborted: onWorker.state.aborted.length,
      started: onWorker.state.started.length,
      workerActive: onWorker.state.active,
    };
    assert.equal(afterTransition.active, beforeTighten.active, 'already-running claims survive the tighter cap');
    assert.equal(afterTransition.aborted, beforeTighten.aborted, 'tightening abort list unchanged');
    assert.equal(afterTransition.cap, 1);
    assert.equal(afterTransition.started, beforeTighten.started, 'no new claim during the tightening transition');

    const tightenTightening = {
      action: 'scheduler.setResourceProfile(createResourceSchedulerProfile({ dataDir, profile: "battery_saver", facts: createHostResourceFacts() }))',
      capBefore: beforeTighten.cap,
      capAfter: afterTransition.cap,
      effectiveProfileBefore: beforeTighten.effectiveProfile,
      effectiveProfileAfter: afterTransitionStatus.resourceProfile.report.effectiveProfile,
      requestedProfileAfter: afterTransitionStatus.resourceProfile.report.requestedProfile,
      limitsAfter: { ...afterTransitionStatus.resourceProfile.report.limits },
      activeBefore: beforeTighten.active,
      activeImmediatelyAfterSet: immediately.active,
      activeAfterTransition: afterTransition.active,
      abortedBefore: beforeTighten.aborted,
      abortedImmediatelyAfterSet: immediately.aborted,
      abortedAfterTransition: afterTransition.aborted,
      startedBefore: beforeTighten.started,
      startedAfterTransition: afterTransition.started,
      transition: afterTransitionStatus.resourceProfile.transition
        ? { type: afterTransitionStatus.resourceProfile.transition.type, changed: afterTransitionStatus.resourceProfile.transition.changed, direction: afterTransitionStatus.resourceProfile.transition.direction }
        : null,
      reasonCodes: afterTransitionStatus.resourceProfile.pressure?.reasonCodes,
      capWasLowered: afterTransition.cap < beforeTighten.cap,
    };

    // Hold window: old claims keep running and are not replaced by new ones.
    const holdFrom = Date.now();
    let holdSamples = 0;
    let holdMaxActive = 0;
    while (Date.now() - holdFrom < 400) {
      holdSamples += 1;
      holdMaxActive = Math.max(holdMaxActive, onRuntime.scheduler.active.size);
      assert.equal(onWorker.state.started.length, beforeTighten.started, 'no new claim starts while active >= tighter cap');
      assert.equal(onWorker.state.aborted.length, beforeTighten.aborted, 'running claims stay alive under the tighter cap');
      await sleep(10);
    }
    assert.equal(onRuntime.scheduler.active.size, beforeTighten.active);
    tightenTightening.holdWindow = {
      windowMs: Date.now() - holdFrom,
      samples: holdSamples,
      maxActive: holdMaxActive,
      newClaimsStarted: onWorker.state.started.length - beforeTighten.started,
      aborted: onWorker.state.aborted.length - beforeTighten.aborted,
    };

    // Release the pre-tightening claims; the scheduler may now start exactly
    // one new claim (cap 1) and no more while it runs.
    onWorker.releaseAll();
    await waitFor(() => (
      onWorker.state.started.length >= beforeTighten.started + 1
      && onRuntime.scheduler.active.size === 1
    ), { timeout: 5000, label: 'first new claim after the old claims drained' });
    const postTightenClaim1 = onWorker.state.claimLog[onWorker.state.claimLog.length - 1];
    assert.equal(postTightenClaim1.capAtClaim, 1, 'new claim was admitted under cap 1');
    assert.equal(postTightenClaim1.activeAtClaim, 1);
    const tightWindow1 = await observeWindow(onRuntime, onWorker, { windowMs: 500 });
    assert.equal(tightWindow1.maxActive, 1, 'after tightening at most one new claim is active');
    assert.equal(tightWindow1.maxWorkerActive, 1);
    assert.equal(tightWindow1.maxRunningRows, 1);
    assert.deepEqual(tightWindow1.capsSeen, [1]);
    assert.equal(onWorker.state.started.length, beforeTighten.started + 1);
    assert.equal(onWorker.state.aborted.length, beforeTighten.aborted);

    // One more release → one more single claim, still never two at once.
    onWorker.releaseAll();
    await waitFor(() => (
      onWorker.state.started.length >= beforeTighten.started + 2
      && onRuntime.scheduler.active.size === 1
    ), { timeout: 5000, label: 'second new claim after tightening' });
    const postTightenClaim2 = onWorker.state.claimLog[onWorker.state.claimLog.length - 1];
    assert.equal(postTightenClaim2.capAtClaim, 1);
    assert.equal(postTightenClaim2.activeAtClaim, 1);
    const tightWindow2 = await observeWindow(onRuntime, onWorker, { windowMs: 300 });
    assert.equal(tightWindow2.maxActive, 1);
    assert.equal(onWorker.state.started.length, beforeTighten.started + 2);
    assert.equal(onWorker.state.aborted.length, beforeTighten.aborted);
    assert.deepEqual(onWorker.state.gateViolations, [], 'no claim gate violation for the whole run (both caps)');

    const onEndpointTight = await appJson(onRuntime.app, '/api/v1/execution/resources');
    assert.equal(onEndpointTight.status, 200);
    assert.equal(onEndpointTight.body.effectiveConcurrency, 1);
    assert.equal(onEndpointTight.body.resourceProfile.effectiveProfile, 'battery_saver');
    assert.equal(onEndpointTight.body.resourceProfile.requestedProfile, 'battery_saver');
    assert.equal(onEndpointTight.body.resourceProfile.report.limits.maxConcurrency, 1);
    assert.equal(onEndpointTight.body.resourceProfile.profileCap, 1);
    assert.equal(onEndpointTight.body.resourceProfile.report.factsComplete, true);
    assert.deepEqual(onEndpointTight.body.resourceProfile.missingFacts, []);

    await waitFor(() => {
      try {
        const parsed = parseResourceProfileState(readFileSync(onStatePath, 'utf8'));
        return parsed.requestedProfile === 'battery_saver' && parsed.limits.maxConcurrency === 1;
      } catch { return false; }
    }, { timeout: 5000, label: 'state file rewritten after tightening' });
    const savedState2 = parseResourceProfileState(readFileSync(onStatePath, 'utf8'));
    assert.equal(savedState2.requestedProfile, 'battery_saver');
    assert.equal(savedState2.effectiveProfile, 'battery_saver');
    assert.equal(savedState2.limits.maxConcurrency, 1);

    tightenTightening.afterRelease = {
      newClaimsStarted: onWorker.state.started.length - beforeTighten.started,
      newClaimIds: onWorker.state.started.slice(beforeTighten.started),
      claimGateLog: onWorker.state.claimLog.slice(-2),
      firstClaimWindow: tightWindow1,
      secondClaimWindow: tightWindow2,
      abortedTotal: onWorker.state.aborted.length,
      gateViolations: onWorker.state.gateViolations.length,
    };
    tightenTightening.endpointAfter = {
      httpStatus: onEndpointTight.status,
      effectiveConcurrency: onEndpointTight.body.effectiveConcurrency,
      requestedProfile: onEndpointTight.body.resourceProfile.requestedProfile,
      effectiveProfile: onEndpointTight.body.resourceProfile.effectiveProfile,
      limits: onEndpointTight.body.resourceProfile.limits,
      profileCap: onEndpointTight.body.resourceProfile.profileCap,
      indexingPostpone: onEndpointTight.body.resourceProfile.indexingPostpone,
    };
    tightenTightening.stateFileAfter = {
      fileName: RESOURCE_PROFILE_SCHEDULER_STATE_FILE,
      exists: existsSync(onStatePath),
      requestedProfile: savedState2.requestedProfile,
      effectiveProfile: savedState2.effectiveProfile,
      limits: savedState2.limits,
    };
    evidence.flagOnRealHostFacts.tightening = tightenTightening;

    // Stop the scheduler; stop() aborts active claims with 'shutdown' by
    // design, so record those separately from caps-driven aborts.
    const abortsBeforeStop = onWorker.state.aborted.length;
    await disposeRuntime(onRuntime);
    liveRuntime = null;
    evidence.flagOnRealHostFacts.shutdown = {
      abortsBeforeStop,
      abortsAfterStop: onWorker.state.aborted.length,
      abortReasonsAfterStop: onWorker.state.aborted.slice(),
      activeAfterStop: onRuntime.scheduler.active.size,
    };

    evidence.processSafety = {
      processKillCallsObserved: killCalls.length,
      processKillCallLog: killCalls.slice(),
      childProcessesBefore: childrenBefore,
      childProcessesAfter: childProcesses(),
      schedulerSourceHasKillOrSpawn: /process\.kill|child_process|execFile|spawnSync/.test(
        readFileSync(join(REPO_ROOT, 'packages/shall-execute/src/scheduler.js'), 'utf8'),
      ),
      adapterSourceHasKillOrSpawn: /process\.kill|child_process|execFile|spawnSync/.test(
        readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/resourceSchedulerAdapter.js'), 'utf8'),
      ),
      modelUnloadObserved: false,
      indexingDeferralObserved: false,
      note: 'scheduler/adapter never signal a process; the only child processes are the fixed read-only host-facts probe commands, which exit synchronously. No model unload or indexing consumer was exercised (none exists at this base).',
    };
    assert.equal(killCalls.length, 0, 'no unrelated process was signalled by the scheduler or adapter');
    assert.equal(evidence.processSafety.schedulerSourceHasKillOrSpawn, false);
    assert.equal(evidence.processSafety.adapterSourceHasKillOrSpawn, false);
    const afterChildren = evidence.processSafety.childProcessesAfter;
    if (childrenBefore !== null && afterChildren !== null) {
      const beforePids = new Set(childrenBefore.map((child) => child.pid));
      const leaked = afterChildren.filter((child) => !beforePids.has(child.pid));
      evidence.processSafety.leftoverNewChildren = leaked;
      assert.deepEqual(leaked, [], 'no child process left behind by the host-facts probe');
    } else {
      evidence.processSafety.leftoverNewChildren = null;
    }

    evidence.limits = [
      'Single live run on this Mac; the real facts (load average, kernel memory-pressure band, battery %, swap) are point-in-time observations and are recorded verbatim in report.facts, not pinned to constants.',
      'The worker seam is a deterministic blocking promise (no model, provider or network call); claims/running rows are real scheduler rows in a temp SQLite file with real migrations.',
      'Tightening is an explicit profile switch to battery_saver made through scheduler.setResourceProfile with the same real host facts provider; it is not a natural pressure transition on the host.',
      'No model unload and no indexing deferral were observed: there is no model runtime / indexing worker consumer in this base. The report only surfaces releaseIdleModelIds / indexingPostpone hints and they are recorded, not claimed as effects.',
      'Flag-on used SHALL_RESOURCE_PROFILE=performance; balanced was not separately exercised in this run (the evaluator unit tests cover the balanced profile).',
      'No UI/API beyond GET /api/v1/execution/resources was exercised; no owner data, owner dataDir or owner SQLite database was read or written.',
    ];
    evidence.ok = true;
  } catch (error) {
    failure = error;
    evidence.failure = { name: error.name, message: error.message, stack: typeof error.stack === 'string' ? error.stack : null };
    throw error;
  } finally {
    process.kill = realProcessKill;
    if (liveRuntime) {
      try { await disposeRuntime(liveRuntime); } catch { /* best effort */ }
    }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnvironment) process.env[key] = value;
    try {
      writeEvidence();
    } catch (writeError) {
      if (!failure) throw writeError;
      evidence.evidenceWriteError = writeError.message;
    }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});
