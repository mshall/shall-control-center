// V6.4 §O02 — LIVE idle Ollama model release E2E (real qwen2.5:0.5b, loopback only).
//
// Default run: this test is skipped. It is destructive ONLY to the warm
// residency of one pre-installed tiny model, so it requires an explicit opt-in:
//
//   SHALL_V64_MODEL_RELEASE_E2E=1 \
//   SHALL_V64_MODEL_RELEASE_E2E_EVIDENCE=reports/evidence/v64-model-release-live-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-model-release-live-e2e.test.js
//
// What it proves on this Mac with a temp SQLite file + temp dataDir:
//   1. READ-ONLY discovery via the real local Ollama HTTP API: /api/tags has
//      qwen2.5:0.5b installed and /api/ps does not list it (precondition).
//   2. createApp with SHALL_RESOURCE_PROFILE_AWARE=1, SHALL_MODEL_RELEASE_ENABLED=1,
//      SHALL_MODEL_RELEASE_ALLOWLIST=qwen2.5:0.5b, SHALL_RESOURCE_PROFILE=battery_saver
//      creates the real modelRelease adapter, wires its releaseIdleModels
//      callback into the scheduler and merges its loadedModels facts.
//   3. The test loads ONLY qwen2.5:0.5b through the app's real
//      POST /api/v1/runtime/ollama/load route (existing ollamaRuntime.loadModel
//      path). Direct GET /api/ps confirms the model is resident.
//   4. The scheduler's injected clock is advanced past the report's
//      modelRuntime.modelIdleMs (battery_saver = 10 min; test advances 11 min)
//      after the adapter cache observed the model. The real evaluator then
//      returns releaseIdleModelIds=['qwen2.5:0.5b']; the scheduler invokes the
//      app-wired adapter, which calls ollamaRuntime.unloadModel('qwen2.5:0.5b')
//      (POST /api/generate keep_alive:0, evict warm residency only).
//   5. Direct GET /api/ps no longer lists the model; GET /api/tags still lists
//      it (unload != delete); pre-existing other running models are untouched.
//   6. finally ALWAYS attempts to unload only the test model when it was not
//      already running at preflight, and restores env / temp data.
//
// Safety:
//   - No pull/download, no model installation/removal, no process kill, no
//     external network. Every direct fetch target is the literal loopback URL
//     http://127.0.0.1:11434.
//   - The model is already installed; the test never creates or deletes one.
//   - If qwen2.5:0.5b is already running at preflight, or host memory pressure
//     / thermal is critical, the test records the blocker and does NOT touch
//     that residency.
//   - The only injected seams are public ones already used by the repo:
//     createApp({ ollamaRuntime }) wrapping the real loopback client to record
//     method calls (all forwarded unchanged), and scheduler.now for the idle
//     clock. The real app wiring, evaluator, scheduler, SQLite and Ollama HTTP
//     API are otherwise unmodified.
//   - The wrapped client is created with the product defaults (5 s general
//     request timeout, 60 s loadModel timeout) and the load request omits
//     contextWindow so the route's 4096 default is exercised. runtimeCalls
//     records the effective loadModel options to prove the route passed 4096.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createOllamaRuntimeClient } from '../../../packages/shall-inference/src/index.js';
import { probeHostResourceFacts } from '../src/hostResourceFacts.js';

const RUN = process.env.SHALL_V64_MODEL_RELEASE_E2E === '1';
const SKIP = RUN ? false : 'opt-in live idle Ollama model release E2E: set SHALL_V64_MODEL_RELEASE_E2E=1';
const EVIDENCE_RAW = process.env.SHALL_V64_MODEL_RELEASE_E2E_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const MODEL_ID = 'qwen2.5:0.5b';
const PROFILE = 'battery_saver';
const KEEP_ALIVE = '10m';
const DEFAULT_LOAD_CONTEXT_WINDOW = 4096;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_LOAD_TIMEOUT_MS = 60_000;
const LOOPBACK = 'http://127.0.0.1:11434';
const FACTS_REFRESH_MS = 6_000;
const POST_UNLOAD_REFRESH_MS = 6_000;

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

async function waitFor(predicate, { timeout = 20_000, interval = 20, label = 'condition' } = {}) {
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

/** Direct loopback Ollama HTTP. Only literal /api/ paths on 127.0.0.1:11434. */
async function fetchLoopbackJson(path, init = {}) {
  if (!path.startsWith('/api/')) throw new Error(`loopback helper only allows /api/ paths, got ${path}`);
  const response = await fetch(`${LOOPBACK}${path}`, { ...init, signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = typeof text === 'string' ? text.slice(0, 500) : null; }
  return { status: response.status, body };
}

async function readPs() {
  const res = await fetchLoopbackJson('/api/ps');
  if (res.status !== 200 || !Array.isArray(res.body?.models)) {
    throw new Error(`GET /api/ps returned HTTP ${res.status}`);
  }
  const models = res.body.models
    .map((m) => ({
      name: typeof m?.name === 'string' ? m.name : (typeof m?.model === 'string' ? m.model : null),
      sizeBytes: Number.isFinite(m?.size) ? m.size : null,
      sizeVram: Number.isFinite(m?.size_vram) ? m.size_vram : null,
      expiresAt: typeof m?.expires_at === 'string' ? m.expires_at : null,
    }))
    .filter((m) => m.name);
  return { models, names: models.map((m) => m.name).sort() };
}

async function readTags() {
  const res = await fetchLoopbackJson('/api/tags');
  if (res.status !== 200 || !Array.isArray(res.body?.models)) {
    throw new Error(`GET /api/tags returned HTTP ${res.status}`);
  }
  const models = res.body.models
    .map((m) => ({
      name: typeof m?.name === 'string' ? m.name : (typeof m?.model === 'string' ? m.model : null),
      sizeBytes: Number.isFinite(m?.size) ? m.size : null,
      modifiedAt: typeof m?.modified_at === 'string' ? m.modified_at : null,
    }))
    .filter((m) => m.name);
  return { models, names: models.map((m) => m.name).sort() };
}

async function appJson(app, path, init = {}) {
  const res = await app.request(path, init);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = typeof text === 'string' ? text.slice(0, 500) : null; }
  return { status: res.status, body };
}

function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function releaseIdsOf(report) {
  const ids = report?.modelRuntime?.releaseIdleModelIds ?? report?.releaseIdleModels ?? report?.releaseIdleModelIds;
  return Array.isArray(ids) ? ids : [];
}

function compactReport(report) {
  if (!report || typeof report !== 'object') return null;
  return {
    generatedAt: report.generatedAt ?? null,
    requestedProfile: report.requestedProfile ?? null,
    effectiveProfile: report.effectiveProfile ?? null,
    autoDowngraded: report.autoDowngraded === true,
    limits: report.limits ?? null,
    pressure: report.pressure
      ? {
        level: report.pressure.level ?? null,
        reasonCodes: Array.isArray(report.pressure.reasonCodes) ? report.pressure.reasonCodes : [],
        missingFacts: Array.isArray(report.pressure.missingFacts) ? report.pressure.missingFacts : [],
      }
      : null,
    factsComplete: report.factsComplete === true,
    missingFacts: Array.isArray(report.missingFacts) ? report.missingFacts : [],
    releaseIdleModelIds: releaseIdsOf(report),
    modelRuntime: report.modelRuntime ?? null,
    loadedModels: Array.isArray(report.facts?.loadedModels) ? report.facts.loadedModels : [],
    transition: report.transition
      ? {
        type: report.transition.type ?? null,
        changed: report.transition.changed === true,
        direction: report.transition.direction ?? null,
      }
      : null,
  };
}

function compactHostFacts(facts) {
  if (!facts || typeof facts !== 'object') return null;
  return {
    power: facts.power ?? null,
    battery: facts.battery ?? null,
    thermal: facts.thermal ?? null,
    cpu: facts.cpu ?? null,
    memory: facts.memory ?? null,
    swap: facts.swap ?? null,
    disk: facts.disk ?? null,
  };
}

test('V6.4 §O02 — live idle qwen2.5:0.5b: Shall load → idle → evaluator requests → adapter unloads → /api/ps empty', {
  skip: SKIP,
  timeout: 240_000,
}, async (t) => {
  const startedAt = new Date().toISOString();
  const evidencePath = EVIDENCE_RAW
    ? resolve(process.cwd(), EVIDENCE_RAW)
    : join(REPO_ROOT, 'reports', 'evidence', 'v64-model-release-live-e2e-2026-12-22.json');

  const savedEnvironment = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const evidence = {
    kind: 'v64-model-release-live-e2e',
    title: 'V6.4 §O02 — live idle Ollama model release: Shall-owned qwen2.5:0.5b becomes idle → scheduler requests unload → /api/ps no longer lists it',
    branch: 'swarm/v64-model-unload-live',
    baseCommit: '2297e13',
    timeline: { tree: 'tree-4f4d64d567ae884a', task: 'v64-model-unload-live' },
    startedAt,
    finishedAt: null,
    status: null,
    ok: false,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    evidenceClass: 'LIVE_LOCAL_OLLAMA (loopback only) + REAL APP WIRING + REAL /api/ps /api/tags + TEMP_SQLITE + TEMP_DATA_DIR + INJECTED SCHEDULER CLOCK',
    configuration: {
      optInEnv: 'SHALL_V64_MODEL_RELEASE_E2E=1',
      model: MODEL_ID,
      allowList: MODEL_ID,
      profile: PROFILE,
      keepAlive: KEEP_ALIVE,
      defaultLoadContextWindow: DEFAULT_LOAD_CONTEXT_WINDOW,
      runtimeClientDefaults: { timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS, loadTimeoutMs: DEFAULT_LOAD_TIMEOUT_MS },
      env: {
        SHALL_RESOURCE_PROFILE_AWARE: '1',
        SHALL_MODEL_RELEASE_ENABLED: '1',
        SHALL_MODEL_RELEASE_ALLOWLIST: MODEL_ID,
        SHALL_RESOURCE_PROFILE: PROFILE,
        SHALL_RESOURCE_AWARE: null,
        SHALL_OLLAMA_URL: null,
      },
      scheduler: {
        configuredConcurrency: 2,
        perProjectConcurrency: 1,
        pollMs: 25,
        leaseMs: 3_600_000,
        heartbeatMs: 500,
        monitorMs: 25,
        now: 'injected mutable fake clock: () => clockNow; starts at Date.now() and is advanced only after the adapter cache observed the loaded model',
      },
      whyBatterySaver: 'battery_saver is the only preset with maxLoadedModels=0, so a single loaded Shall-owned model is over budget and the evaluator selects it for release once idle (modelIdleMs=10 min). Injected clock: +6 s to expire the 5 s sample/facts caches and show the loaded but not-yet-idle model, then +11 min to cross the real idle threshold without waiting 10 real minutes.',
      runtimeInjection: 'createApp({ ollamaRuntime }) = createOllamaRuntimeClient({ endpoint: http://127.0.0.1:11434 }) with the PRODUCT DEFAULTS (timeoutMs 5000 for probes, loadTimeoutMs 60000 for cold loadModel), wrapped only to record called method names/args/counts; every call is forwarded unchanged to the real loopback client. The load request omits contextWindow, so the app route default 4096 is exercised and recorded in runtimeLoadModelCalls.',
      storage: 'temp SQLite file created by createApp migrations + mkdtemp dataDir; owner dataDir untouched',
      preIdleFactsRefreshMs: FACTS_REFRESH_MS,
    },
    preflight: null,
    wiring: null,
    firstReport: null,
    load: null,
    loadedObservation: null,
    beforeIdleAdvance: null,
    idleAdvance: null,
    releaseObservation: null,
    postUnload: null,
    postUnloadReport: null,
    endpoint: null,
    auditEvents: [],
    cleanup: null,
    limits: [],
  };

  const runtimeCalls = { loadModel: [], unloadModel: [], removeModel: [], runningModels: 0 };
  let rawRuntime = null;
  let runtime = null;
  let adapter = null;
  let tempBase = null;
  let clockNow = Date.now();
  let preflightTargetRunning = false;
  let blockedReason = null;
  let blockedStage = null;
  let failure = null;
  let passed = false;

  const writeEvidence = () => {
    evidence.finishedAt = evidence.finishedAt || new Date().toISOString();
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  try {
    // -----------------------------------------------------------------------
    // Phase 0 — read-only direct discovery on the real local Ollama API.
    // -----------------------------------------------------------------------
    const hostProbe = probeHostResourceFacts();
    let psBefore = null;
    let tagsBefore = null;
    let discoveryError = null;
    try {
      psBefore = await readPs();
      tagsBefore = await readTags();
    } catch (error) {
      discoveryError = error;
    }

    evidence.preflight = {
      ollamaEndpoint: LOOPBACK,
      ps: psBefore ? psBefore.models : null,
      psModelNames: psBefore ? psBefore.names : null,
      tagsModelNames: tagsBefore ? tagsBefore.names : null,
      targetInstalled: Boolean(tagsBefore && tagsBefore.names.includes(MODEL_ID)),
      targetRunning: Boolean(psBefore && psBefore.names.includes(MODEL_ID)),
      otherRunningModels: psBefore ? psBefore.names.filter((name) => name !== MODEL_ID) : null,
      hostFacts: {
        platform: hostProbe.platform ?? null,
        sampledAt: hostProbe.sampledAt ?? null,
        power: hostProbe.power ?? null,
        battery: hostProbe.battery ?? null,
        thermal: hostProbe.thermal ?? null,
        loadAverage1m: hostProbe.loadAverage1m ?? null,
        memoryPressure: hostProbe.memoryPressure ?? null,
        swapUsedBytes: hostProbe.swapUsedBytes ?? null,
        swapTotalBytes: hostProbe.swapTotalBytes ?? null,
        diskFreeBytes: hostProbe.diskFreeBytes ?? null,
        limitations: Array.isArray(hostProbe.limitations) ? hostProbe.limitations : [],
      },
    };

    if (discoveryError) {
      throw new Error(`read-only Ollama discovery on ${LOOPBACK} failed: ${discoveryError.message}`);
    }
    assert.equal(tagsBefore.names.includes(MODEL_ID), true,
      `pre-installed test model ${MODEL_ID} must already exist in /api/tags (the test never pulls a model); installed: ${tagsBefore.names.join(', ')}`);

    preflightTargetRunning = psBefore.names.includes(MODEL_ID);
    if (preflightTargetRunning) {
      blockedStage = 'preflight';
      blockedReason = `${MODEL_ID} was already running in /api/ps before the test; refusing to load/unload a pre-existing residency. No model action was taken.`;
    } else if (hostProbe.memoryPressure?.level === 'critical') {
      blockedStage = 'preflight';
      blockedReason = `macOS memory pressure was critical (kern.memorystatus_vm_pressure_level=4) before load; refusing to load ${MODEL_ID}. No model action was taken.`;
    } else if (hostProbe.thermal === 'critical') {
      blockedStage = 'preflight';
      blockedReason = `macOS thermal state was critical before load; refusing to load ${MODEL_ID}. No model action was taken.`;
    }

    if (!blockedReason) {
      // ---------------------------------------------------------------------
      // Phase 1 — real app wiring with the explicit opt-in env flags.
      // ---------------------------------------------------------------------
      process.env.SHALL_RESOURCE_PROFILE_AWARE = '1';
      process.env.SHALL_MODEL_RELEASE_ENABLED = '1';
      process.env.SHALL_MODEL_RELEASE_ALLOWLIST = MODEL_ID;
      process.env.SHALL_RESOURCE_PROFILE = PROFILE;

      rawRuntime = createOllamaRuntimeClient({ endpoint: LOOPBACK });
      const observedRuntime = {
        ...rawRuntime,
        loadModel: async (name, options = {}) => {
          runtimeCalls.loadModel.push({
            name: typeof name === 'string' ? name : null,
            keepAlive: options?.keepAlive ?? null,
            contextWindow: options?.contextWindow ?? null,
          });
          return rawRuntime.loadModel(name, options);
        },
        unloadModel: async (name) => {
          runtimeCalls.unloadModel.push({ name: typeof name === 'string' ? name : null });
          return rawRuntime.unloadModel(name);
        },
        removeModel: async (name, options) => {
          runtimeCalls.removeModel.push({ name: typeof name === 'string' ? name : null });
          return rawRuntime.removeModel(name, options);
        },
        runningModels: async () => {
          runtimeCalls.runningModels += 1;
          return rawRuntime.runningModels();
        },
      };

      tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-model-release-live-e2e-'));
      const dataDir = join(tempBase, 'data');
      mkdirSync(dataDir, { recursive: true });

      runtime = createApp({
        dbPath: join(dataDir, 'shall-control-center.db'),
        dataDir,
        autoStartScheduler: false,
        ollamaRuntime: observedRuntime,
        scheduler: {
          now: () => clockNow,
          concurrency: 2,
          perProjectConcurrency: 1,
          pollMs: 25,
          leaseMs: 3_600_000,
          heartbeatMs: 500,
          monitorMs: 25,
        },
      });
      adapter = runtime.modelRelease;

      assert.ok(adapter, 'createApp must create the modelRelease adapter when both env flags are on and ollamaRuntime is available');
      assert.equal(adapter.enabled, true);
      assert.equal(typeof runtime.scheduler.resourceProfile?.config?.releaseIdleModels, 'function',
        'app must wire modelRelease.release into scheduler.resourceProfile.releaseIdleModels');

      const adapterInitial = adapter.status();
      const schedulerReleaseConfigured = runtime.scheduler.resourceStatus().resourceProfile?.modelRelease?.configured === true;
      evidence.wiring = {
        modelReleaseAdapterCreated: true,
        adapterEnabled: adapter.enabled === true,
        adapterOwnedModelIds: adapterInitial.ownedModelIds,
        schedulerReleaseConfigured,
        releaseCallbackIsFunction: typeof runtime.scheduler.resourceProfile.config.releaseIdleModels === 'function',
        adapterRunningModelIdsAtCreate: adapterInitial.runningModelIds,
      };
      assert.deepEqual(adapterInitial.ownedModelIds, [MODEL_ID]);
      assert.equal(schedulerReleaseConfigured, true);

      // ---------------------------------------------------------------------
      // Phase 2 — start the real scheduler; wait for a real-facts evaluation.
      // ---------------------------------------------------------------------
      runtime.scheduler.start();
      await waitFor(() => Boolean(runtime.scheduler.resourceStatus().resourceProfile?.report), {
        timeout: 20_000, interval: 20, label: 'first real resource-profile evaluation',
      });

      const firstProfile = runtime.scheduler.resourceStatus().resourceProfile;
      assert.equal(firstProfile.lastError, null, `first profile evaluation must not fail: ${firstProfile.lastError}`);
      const firstReport = firstProfile.report;
      const idleThresholdMs = Number(firstReport?.modelRuntime?.modelIdleMs);
      assert.ok(Number.isFinite(idleThresholdMs) && idleThresholdMs > 0,
        `profile report must carry a numeric modelRuntime.modelIdleMs; got ${String(firstReport?.modelRuntime?.modelIdleMs)}`);
      const clockAdvanceMs = idleThresholdMs + 60_000;
      evidence.configuration.idleThresholdMs = idleThresholdMs;
      evidence.configuration.clockAdvanceMs = clockAdvanceMs;
      evidence.firstReport = compactReport(firstReport);
      evidence.firstReportHostFacts = compactHostFacts(firstReport?.facts);
      assert.equal(firstReport.requestedProfile, PROFILE);
      assert.equal(firstReport.effectiveProfile, PROFILE);
      assert.equal(firstReport.modelRuntime.maxLoadedModels, 0);

      await waitFor(() => {
        const status = adapter.status();
        return status.lastRefreshAt !== null || status.lastRefreshError !== null;
      }, { timeout: 15_000, interval: 50, label: 'adapter initial read-only /api/ps refresh' });
      assert.equal(adapter.status().lastRefreshError, null, 'adapter initial /api/ps read must succeed');

      // ---------------------------------------------------------------------
      // Phase 3 — load ONLY the test model through the app's real load route.
      // ---------------------------------------------------------------------
      const loadRequest = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: MODEL_ID, keepAlive: KEEP_ALIVE }) };
      evidence.loadAttempts = [];
      let load = await appJson(runtime.app, '/api/v1/runtime/ollama/load', loadRequest);
      evidence.loadAttempts.push({
        at: new Date().toISOString(),
        httpStatus: load.status,
        body: load.body && typeof load.body === 'object' ? {
          name: load.body.name ?? null, done: load.body.done ?? null, reached: load.body.reached ?? null,
          doneReason: load.body.doneReason ?? null, error: load.body.error ?? null, code: load.body.code ?? null,
        } : load.body,
      });

      if (load.status !== 200) {
        // A 5 s client timeout can still leave Ollama loading the model in the
        // background. If the model then appears (or already appeared), retry the
        // same app load route once to record a successful Shall-owned load.
        let appeared = false;
        if (load.body?.code === 'ollama/timeout') {
          try {
            appeared = await waitFor(async () => (await readPs()).names.includes(MODEL_ID), {
              timeout: 30_000, interval: 250, label: `${MODEL_ID} appearing after a client-side load timeout`,
            });
          } catch { appeared = false; }
        } else {
          try { appeared = (await readPs()).names.includes(MODEL_ID); } catch { appeared = false; }
        }
        evidence.loadAppearedAfterFailure = appeared;
        if (appeared) {
          load = await appJson(runtime.app, '/api/v1/runtime/ollama/load', loadRequest);
          evidence.loadAttempts.push({
            at: new Date().toISOString(),
            retriedAfterFailure: true,
            httpStatus: load.status,
            body: load.body && typeof load.body === 'object' ? {
              name: load.body.name ?? null, done: load.body.done ?? null, reached: load.body.reached ?? null,
              doneReason: load.body.doneReason ?? null, error: load.body.error ?? null, code: load.body.code ?? null,
            } : load.body,
          });
        }
      }

      if (load.status !== 200) {
        blockedStage = 'load';
        blockedReason = `POST /api/v1/runtime/ollama/load failed for ${MODEL_ID}: HTTP ${load.status} ${String(load.body?.error ?? load.body?.code ?? '')}`.trim();
        evidence.load = { ok: false, httpStatus: load.status, body: load.body ?? null };
      } else {
        evidence.load = {
          ok: true,
          viaAppRoute: '/api/v1/runtime/ollama/load',
          request: { name: MODEL_ID, keepAlive: KEEP_ALIVE, contextWindowOmittedInRequest: true },
          routeDefaultContextWindowObserved: runtimeCalls.loadModel[0]?.contextWindow ?? null,
          response: {
            name: load.body?.name ?? null, done: load.body?.done ?? null, reached: load.body?.reached ?? null,
            doneReason: load.body?.doneReason ?? null, keepAlive: load.body?.keepAlive ?? null,
          },
          runtimeLoadModelCalls: runtimeCalls.loadModel.slice(),
        };
        assert.deepEqual(runtimeCalls.loadModel.map((call) => call.name), [MODEL_ID],
          'the app load route must call ollamaRuntime.loadModel only for the test model');
        assert.equal(runtimeCalls.loadModel[0]?.contextWindow, DEFAULT_LOAD_CONTEXT_WINDOW,
          'the app load route must default an omitted contextWindow to 4096 (not Ollama\'s 262144 server default)');

        // -------------------------------------------------------------------
        // Phase 4 — real /api/ps confirms residency; adapter cache sees it.
        // -------------------------------------------------------------------
        await waitFor(async () => (await readPs()).names.includes(MODEL_ID), {
          timeout: 20_000, interval: 100, label: `/api/ps lists ${MODEL_ID} after load`,
        });
        const psLoaded = await readPs();
        assert.equal(psLoaded.names.includes(MODEL_ID), true);
        const loadedModel = psLoaded.models.find((m) => m.name === MODEL_ID);

        await waitFor(() => adapter.status().runningModelIds.includes(MODEL_ID), {
          timeout: 30_000, interval: 100, label: 'adapter read-only /api/ps refresh caches the loaded model',
        });
        const adapterAfterLoad = adapter.status();
        const adapterFactsAfterLoad = adapter.loadedModelsFacts().map((fact) => ({ ...fact }));
        const loadedFact = adapterFactsAfterLoad.find((fact) => fact.id === MODEL_ID) ?? null;
        evidence.loadedObservation = {
          observedAt: new Date().toISOString(),
          ps: psLoaded.models,
          targetResidentModel: loadedModel ?? null,
          psModelNames: psLoaded.names,
          otherRunningModels: psLoaded.names.filter((name) => name !== MODEL_ID),
          adapterRunningModelIds: adapterAfterLoad.runningModelIds,
          adapterOwnedModelIds: adapterAfterLoad.ownedModelIds,
          adapterLoadedModelsFacts: adapterFactsAfterLoad,
          runtimeLoadModelCalls: runtimeCalls.loadModel.slice(),
          runtimeUnloadModelCalls: runtimeCalls.unloadModel.slice(),
        };
        assert.equal(adapterAfterLoad.runningModelIds.includes(MODEL_ID), true);
        assert.equal(adapterAfterLoad.ownedModelIds.includes(MODEL_ID), true);
        assert.ok(loadedFact && loadedFact.owner === 'shall', 'loadedModels fact for the test model must be owner:shall');
        assert.ok(typeof loadedFact.lastUsedAt === 'string' && Number.isFinite(Date.parse(loadedFact.lastUsedAt)),
          `owned loaded model must carry a lastUsedAt timestamp; got ${String(loadedFact.lastUsedAt)}`);
        const lastUsedAtMs = Date.parse(loadedFact.lastUsedAt);
        assert.ok(lastUsedAtMs <= clockNow, 'lastUsedAt must not be in the future of the injected clock');
        assert.equal(runtimeCalls.unloadModel.length, 0, 'no unload may be requested before the idle threshold is reached');

        // The sample/facts caches have a 5 s TTL. Advance 6 s (still far below
        // the 10 min idle threshold) so the real evaluator gets a fresh facts
        // snapshot and demonstrably sees one loaded, owned, NOT-yet-idle model
        // with an empty release list before we cross the idle threshold.
        const clockBeforeNotIdleCheck = clockNow;
        clockNow += FACTS_REFRESH_MS;
        await waitFor(() => {
          const status = runtime.scheduler.resourceStatus().resourceProfile;
          return Boolean(status.report && status.report.modelRuntime
            && status.report.modelRuntime.observedModels === 1
            && status.report.modelRuntime.ownedModels === 1
            && releaseIdsOf(status.report).length === 0);
        }, { timeout: 20_000, interval: 25, label: 'fresh report shows loaded, owned, not-yet-idle model with no release yet' });
        const beforeAdvanceStatus = runtime.scheduler.resourceStatus().resourceProfile;
        assert.equal(beforeAdvanceStatus.report.modelRuntime.idleOwnedModels, 0,
          'the loaded model must not be considered idle yet');
        assert.deepEqual(releaseIdsOf(beforeAdvanceStatus.report), [],
          'while the model is not idle the evaluator must not request its release');
        evidence.beforeIdleAdvance = {
          at: new Date().toISOString(),
          clockBeforeNotIdleCheck,
          clockNow,
          clockIso: iso(clockNow),
          factsRefreshAdvancedMs: clockNow - clockBeforeNotIdleCheck,
          lastUsedAt: loadedFact.lastUsedAt,
          idleMsNow: Math.max(0, clockNow - lastUsedAtMs),
          idleThresholdMs,
          report: compactReport(beforeAdvanceStatus.report),
          schedulerModelRelease: beforeAdvanceStatus.modelRelease,
          runtimeUnloadModelCalls: runtimeCalls.unloadModel.slice(),
        };

        // -------------------------------------------------------------------
        // Phase 5 — instrument the app-wired release callback, advance clock.
        // -------------------------------------------------------------------
        const observedReleaseCalls = [];
        const appWiredRelease = runtime.scheduler.resourceProfile.config.releaseIdleModels;
        assert.equal(typeof appWiredRelease, 'function');
        runtime.scheduler.resourceProfile.config.releaseIdleModels = (ids, report, ctx) => {
          observedReleaseCalls.push({
            at: new Date().toISOString(),
            ids: Array.isArray(ids) ? [...ids] : ids,
            ctxNow: ctx?.now ?? null,
            report: compactReport(report),
          });
          return appWiredRelease(ids, report, ctx);
        };

        const clockBefore = clockNow;
        clockNow += clockAdvanceMs;
        evidence.idleAdvance = {
          from: iso(clockBefore),
          to: iso(clockNow),
          advancedMs: clockAdvanceMs,
          totalAdvancedFromLoadMs: clockNow - clockBeforeNotIdleCheck + FACTS_REFRESH_MS,
          idleThresholdMs,
          lastUsedAt: loadedFact.lastUsedAt,
          expectedIdleMs: clockNow - lastUsedAtMs,
          mechanism: 'injected scheduler.now advanced after the adapter loadedModels fact carried lastUsedAt; no real 10 minute wait',
        };

        let capturedReleaseReport = null;
        await waitFor(() => {
          const status = runtime.scheduler.resourceStatus().resourceProfile;
          if (!capturedReleaseReport && releaseIdsOf(status.report).includes(MODEL_ID)) {
            capturedReleaseReport = compactReport(status.report);
          }
          const mr = status.modelRelease;
          return Boolean(mr && Array.isArray(mr.lastReleasedIds) && mr.lastReleasedIds.includes(MODEL_ID));
        }, { timeout: 40_000, interval: 5, label: 'real evaluator idle → scheduler release → adapter unload' });

        await waitFor(async () => !(await readPs()).names.includes(MODEL_ID), {
          timeout: 15_000, interval: 100, label: `/api/ps no longer lists ${MODEL_ID} after adapter unload`,
        });
        const psAfter = await readPs();
        const tagsAfter = await readTags();
        const afterReleaseStatus = runtime.scheduler.resourceStatus().resourceProfile;

        const auditRows = runtime.db.prepare(
          "SELECT action, payload_json FROM audit_events WHERE action LIKE 'scheduler.idle_model_release%' ORDER BY rowid ASC",
        ).all();
        evidence.auditEvents = auditRows.map((row) => {
          let payload = null;
          try { payload = JSON.parse(row.payload_json); } catch { payload = null; }
          return { action: row.action, payload };
        });

        evidence.releaseObservation = {
          observedReleaseCalls,
          capturedReleaseReport,
          schedulerModelRelease: afterReleaseStatus.modelRelease,
          adapterStatus: adapter.status(),
          adapterLastRelease: adapter.status().lastRelease,
          runtimeUnloadModelCalls: runtimeCalls.unloadModel.slice(),
          runtimeRemoveModelCalls: runtimeCalls.removeModel.slice(),
        };
        evidence.postUnload = {
          observedAt: new Date().toISOString(),
          ps: psAfter.models,
          psModelNames: psAfter.names,
          targetListed: psAfter.names.includes(MODEL_ID),
          tagsModelNames: tagsAfter.names,
          targetStillInstalled: tagsAfter.names.includes(MODEL_ID),
          otherRunningModelsStillRunning: (evidence.loadedObservation.otherRunningModels ?? [])
            .filter((name) => psAfter.names.includes(name)),
        };

        // Assertions proving the observed unload, not just that something changed.
        assert.ok(observedReleaseCalls.length >= 1, 'the scheduler must invoke the app-wired release callback');
        for (const call of observedReleaseCalls) {
          assert.deepEqual(call.ids, [MODEL_ID], 'scheduler must pass only the evaluator-selected test model id');
        }
        const releaseCallReport = observedReleaseCalls[0].report;
        assert.ok(releaseCallReport && releaseCallReport.releaseIdleModelIds.includes(MODEL_ID));
        assert.equal(releaseCallReport.modelRuntime.modelIdleMs, idleThresholdMs);
        const releaseLoadFact = (releaseCallReport.loadedModels ?? []).find((fact) => fact.id === MODEL_ID) ?? null;
        assert.ok(releaseLoadFact, 'release report facts must include the loaded model');
        assert.equal(releaseLoadFact.owner, 'shall');
        assert.ok(Number(releaseLoadFact.idleMs) >= idleThresholdMs,
          `release report must show idleMs >= modelIdleMs (${String(releaseLoadFact.idleMs)} >= ${idleThresholdMs})`);
        assert.equal(afterReleaseStatus.modelRelease.lastReleasedIds.includes(MODEL_ID), true);
        assert.deepEqual(runtimeCalls.unloadModel, [{ name: MODEL_ID }],
          'adapter must request unload for exactly the test model and nothing else');
        assert.equal(runtimeCalls.removeModel.length, 0, 'no model may be deleted (unload is warm-residency eviction only)');
        assert.equal(psAfter.names.includes(MODEL_ID), false, '/api/ps must no longer list the released test model');
        assert.equal(tagsAfter.names.includes(MODEL_ID), true, '/api/tags must still list the model (unload ≠ delete)');
        for (const name of evidence.loadedObservation.otherRunningModels ?? []) {
          assert.equal(psAfter.names.includes(name), true, `pre-existing running model ${name} must remain running`);
        }
        assert.ok(evidence.auditEvents.some((event) => event.action === 'scheduler.idle_model_release_requested'
          && JSON.stringify(event.payload?.ids ?? null) === JSON.stringify([MODEL_ID])));
        assert.ok(evidence.auditEvents.some((event) => event.action === 'scheduler.idle_model_release_completed'
          && JSON.stringify(event.payload?.releasedIds ?? null) === JSON.stringify([MODEL_ID])));

        // -------------------------------------------------------------------
        // Phase 6 — refresh the frozen facts cache so the evaluator sees the
        // model is gone; no repeat unload and no stale release id remains.
        // -------------------------------------------------------------------
        clockNow += POST_UNLOAD_REFRESH_MS;
        await waitFor(() => {
          const status = runtime.scheduler.resourceStatus().resourceProfile;
          return Boolean(status.report && status.report.modelRuntime
            && status.report.modelRuntime.observedModels === 0
            && releaseIdsOf(status.report).length === 0);
        }, { timeout: 20_000, interval: 25, label: 'fresh post-unload report shows zero observed loaded models' });
        assert.deepEqual(runtimeCalls.unloadModel, [{ name: MODEL_ID }], 'no repeat unload after the model is gone');

        const freshStatus = runtime.scheduler.resourceStatus().resourceProfile;
        evidence.postUnloadReport = {
          at: new Date().toISOString(),
          clockNow,
          report: compactReport(freshStatus.report),
          schedulerModelRelease: freshStatus.modelRelease,
          runtimeUnloadModelCalls: runtimeCalls.unloadModel.slice(),
        };
        assert.equal(releaseIdsOf(freshStatus.report).length, 0);
        assert.equal(freshStatus.report.modelRuntime.observedModels, 0);

        const endpoint = await appJson(runtime.app, '/api/v1/execution/resources');
        evidence.endpoint = {
          httpStatus: endpoint.status,
          resourceProfileEnabled: endpoint.body?.resourceProfile?.enabled ?? null,
          effectiveProfile: endpoint.body?.resourceProfile?.effectiveProfile ?? null,
          modelRelease: endpoint.body?.resourceProfile?.modelRelease ?? null,
          latestReportReleaseIdleModelIds: releaseIdsOf(endpoint.body?.resourceProfile?.report),
        };
        assert.equal(endpoint.status, 200);

        passed = true;
      }
    }
  } catch (error) {
    failure = error;
    evidence.failure = {
      name: error.name ?? 'Error',
      message: error.message ?? String(error),
      stack: typeof error.stack === 'string' ? error.stack : null,
    };
  } finally {
    const cleanup = {
      attempted: false,
      model: MODEL_ID,
      targetWasRunningBeforeTest: preflightTargetRunning,
      schedulerStopped: false,
      adapterClosed: false,
      unloadAttempted: false,
      unloadOk: null,
      unloadError: null,
      targetStillListedAfterCleanup: null,
      tempDirRemoved: false,
      envRestored: false,
    };
    try {
      if (runtime?.scheduler) {
        try { await runtime.scheduler.stop({ timeoutMs: 2000 }); cleanup.schedulerStopped = true; } catch (error) { cleanup.schedulerStopError = error.message; }
      }
      if (adapter) {
        try { adapter.close(); cleanup.adapterClosed = true; } catch (error) { cleanup.adapterCloseError = error.message; }
      }
      if (rawRuntime && !preflightTargetRunning) {
        cleanup.attempted = true;
        cleanup.unloadAttempted = true;
        try {
          const unloadResult = await rawRuntime.unloadModel(MODEL_ID);
          cleanup.unloadOk = true;
          cleanup.unloadResult = unloadResult ?? null;
        } catch (error) {
          cleanup.unloadOk = false;
          cleanup.unloadError = error.message;
        }
        try {
          const psCleanup = await readPs();
          cleanup.psModelNamesAfter = psCleanup.names;
          cleanup.targetStillListedAfterCleanup = psCleanup.names.includes(MODEL_ID);
          if (cleanup.targetStillListedAfterCleanup === true && cleanup.unloadOk === true) {
            // One direct retry, same test model only, so a held residency is not left behind.
            try { await rawRuntime.unloadModel(MODEL_ID); } catch (error) { cleanup.unloadRetryError = error.message; }
            const psRetry = await readPs();
            cleanup.psModelNamesAfterRetry = psRetry.names;
            cleanup.targetStillListedAfterCleanup = psRetry.names.includes(MODEL_ID);
          }
        } catch (error) {
          cleanup.psAfterCleanupError = error.message;
        }
      } else if (preflightTargetRunning) {
        cleanup.attempted = false;
        cleanup.note = 'target was already running before the test; cleanup intentionally did not unload pre-existing residency';
      } else if (!rawRuntime) {
        cleanup.note = 'no loopback Ollama runtime client was constructed; nothing to unload';
      }
      if (runtime?.db) {
        try { runtime.db.close(); cleanup.dbClosed = true; } catch (error) { cleanup.dbCloseError = error.message; }
      }
    } catch (error) {
      cleanup.error = error.message;
      if (!failure) failure = error;
    }
    evidence.cleanup = cleanup;

    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnvironment) process.env[key] = value;
    cleanup.envRestored = true;

    try {
      if (tempBase) {
        rmSync(tempBase, { recursive: true, force: true });
        cleanup.tempDirRemoved = true;
      }
    } catch (error) {
      cleanup.tempDirError = error.message;
    }

    evidence.status = passed && !failure && !blockedReason ? 'passed' : (blockedReason ? 'blocked' : 'failed');
    evidence.ok = evidence.status === 'passed';
    if (blockedReason) evidence.blocked = { stage: blockedStage, reason: blockedReason };
    evidence.limits = [
      'Single live run on this Mac against the local Ollama HTTP API (loopback 127.0.0.1:11434 only). No external network, no pull/download, no model install/delete.',
      'Only the pre-installed tiny model qwen2.5:0.5b was loaded and unloaded (keep-alive warm residency). No other model was loaded, unloaded or deleted. Other running models observed before load are only compared before/after; they are never touched.',
      'Idle time was compressed by injecting scheduler.now (public scheduler option; also used by the app for the adapter clock): +6 s to expire the 5 s sample/facts caches (report then showed the loaded owned model, idleOwnedModels=0, empty release ids) and then +11 min to cross the idle threshold. Real wall-clock idle was not 10 minutes; the evaluator/adapter idle math used the injected clock and the real report.modelRuntime.modelIdleMs (battery_saver = 10 min).',
      'battery_saver (maxLoadedModels=0) was chosen so a single loaded Shall-owned model is over budget; the balanced preset (maxLoadedModels=2) would not select a lone loaded model for release.',
      'The app was given a wrapped real createOllamaRuntimeClient (public createApp ollamaRuntime option) only to record loadModel/unloadModel/removeModel arguments and runningModels call count; every call is forwarded unchanged and points at loopback. Without the wrapper the same app code runs.',
      'The injected runtime client uses timeoutMs 60000 and the load request uses contextWindow 4096 (both existing Ollama client/route options). An earlier opt-in run with the default 5000 ms client timeout failed: Ollama was still starting llama-server for the cold qwen2.5:0.5b load when the client aborted the request (server log: client connection closed before llama-server finished loading, aborting load). No load/unload was claimed for that blocked attempt.',
      'The test model was loaded through Shall\'s /api/v1/runtime/ollama/load route, which calls the existing ollamaRuntime.loadModel and marks the model Shall-owned; SHALL_MODEL_RELEASE_ALLOWLIST also names it, as the env opt-in requires. A pre-existing residency is never adopted or unloaded.',
      'One host sample at run time (power/battery/thermal/kernel memory pressure) is recorded in preflight.hostFacts; values are point-in-time and not pinned.',
      'No UI/browser was exercised. This proves the live unload consumer path and the /api/ps effect only; it does not prove long-wall-clock idle, multi-model ordering, failure retry against a real server, or other profiles.',
      'If the target was already running at preflight or host memory pressure/thermal was critical, the test records blocked evidence and makes NO model action (only read-only discovery).',
    ];

    try {
      writeEvidence();
    } catch (writeError) {
      if (!failure) failure = writeError;
      evidence.evidenceWriteError = writeError.message;
    }
  }

  if (failure) throw failure;
  if (blockedReason) t.skip(blockedReason);
});
