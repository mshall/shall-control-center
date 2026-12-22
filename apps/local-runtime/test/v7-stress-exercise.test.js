// V7 E3 — synthetic scale, scheduler, and pressure exercise (w225), rerun
// after the w226 E3 fixes (w235).
//
// Opt-in only: SHALL_V7_STRESS_E2=1. With the flag absent the whole test is
// skipped and writes nothing. With the flag set it builds a temporary SQLite
// FILE database through all migrations and a temporary dataDir (both deleted
// in finally), seeds 1,000 queued prompt records plus 10,000 completed history
// messages, 60 conversations and 10,000 progress events with direct SQLite
// inserts (valid schema, no triggers bypassed), then exercises:
//   - the real HTTP list/queue/history APIs (in-process app.request) with
//     small sequential latency samples (p50/p95, nearest rank);
//   - the real DurablePromptScheduler over the seeded queue, with a
//     deterministic in-process worker (no model/provider/network call) and
//     explicit concurrency / per-project / lease settings;
//   - stale-lease recovery, a live lease that must not be stolen, duplicate
//     commandId submission, Goal create+attach/detach, and a separate
//     temp-DB disk-pressure probe using SQLite max_page_count;
//   - before/after memory, timer and active-resource snapshots.
//
// The rerun additionally EXERCISES the previously-broken findings end to end:
//   - the full conversation message history (>500 rows) is walked via offset
//     AND via the opaque cursor keyset and compared row-for-row with SQLite;
//   - SQLITE_FULL on POST /api/v1/prompts returns the safe 507 storage/full
//     JSON, with zero orphan prompt/conversation rows, then recovers;
//   - 320 synthetic terminal watchdog observations push watchdog.runs past its
//     cap and prove the persisted state plateaus while active (queued/running)
//     runs are retained;
//   - scheduler.stop() leaves no residual Timeout above the boot baseline.
// The pre-fix snapshot reports/evidence/v7-stress-exercise-2026-12-22.json is
// kept unchanged; this rerun writes reports/evidence/v7-stress-rerun-2026-12-22.json
// and records an explicit before/after comparison next to the observations.
//
// It is NOT a UI performance test, a 14-day qualification, a provider-outage
// or an interrupted-upgrade test. V7 initial targets are recorded as targets
// only; this harness does not claim any target is met unless measured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { cpus as osCpus, totalmem as osTotalMem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createApp } from '../src/app.js';
import { V7_MAX_WATCHDOG_RUNS, V7_RUNTIME_STATE_KEY } from '../src/v7Runtime.js';

const RUN = process.env.SHALL_V7_STRESS_E2 === '1';
const SKIP = RUN ? false : 'opt-in V7 E3 synthetic stress exercise: set SHALL_V7_STRESS_E2=1';
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const EVIDENCE_PATH = process.env.SHALL_V7_STRESS_E2_EVIDENCE
  || join(REPO_ROOT, 'reports/evidence/v7-stress-rerun-2026-12-22.json');
const PRE_FIX_EVIDENCE_PATH = join(REPO_ROOT, 'reports/evidence/v7-stress-exercise-2026-12-22.json');
const PRE_FIX_EVIDENCE_LABEL = 'reports/evidence/v7-stress-exercise-2026-12-22.json';

// Fixture shape — the constants add up exactly (asserted below).
const WORKSPACES = 4;
const WORKLOAD_PROJECTS = 12;
const QUEUED_COUNTS = [200, 150, ...Array(10).fill(65)];       // sum 1,000
const QUEUED_TOTAL = QUEUED_COUNTS.reduce((a, b) => a + b, 0);
const HISTORY_COUNTS = [4000, 1000, ...Array(10).fill(500)];   // sum 10,000
const HISTORY_TOTAL = HISTORY_COUNTS.reduce((a, b) => a + b, 0);
const CONVERSATIONS_PER_PROJECT = 5;
const HISTORY_EVENTS_TOTAL = 10_000;
const EVENTS_PER_PROMPT = 500;
const EVENT_PROMPT_COUNT = HISTORY_EVENTS_TOTAL / EVENTS_PER_PROMPT; // 20

// Scheduler exercise settings.
const CONCURRENCY = 3;
const PER_PROJECT_CONCURRENCY = 1;
const LEASE_MS = 800;
const HEARTBEAT_MS = 50;
const MONITOR_MS = 15;
const POLL_MS = 15;
const WORKER_MS = 4;
const CLAIM_TARGET = 120;

// Latency sampling: warm-up calls are not recorded; recorded samples are
// sequential in-process app.request calls including full body read + JSON.parse.
const BENCH_WARMUP = 3;
const BENCH_SAMPLES = 20;

// w226 E3 fix exercise: terminal watchdog observations after the scheduler
// claims. The cap is 200 inactive runs; 320 synthetics force pruning well
// past it so the persisted state must plateau and never drop active runs.
const WATCHDOG_TERMINAL_OBSERVATIONS = 320;

// Ambient env values that would change auth, scheduler concurrency or V7 gates.
// They are saved, removed for the duration of this opt-in run and restored in
// finally, so the fixture is deterministic on a developer machine.
const SENSITIVE_ENV = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE', 'SHALL_TEST_ONLY_IDP',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN', 'SHALL_OWNER_EMAIL', 'SHALL_OWNER_NAME',
  'SHALL_RESOURCE_AWARE', 'SHALL_RESOURCE_PROFILE', 'SHALL_RESOURCE_PROFILE_AWARE', 'SHALL_MODEL_RELEASE_ENABLED',
  'SHALL_PROMPT_CONCURRENCY', 'SHALL_PROJECT_CONCURRENCY', 'SHALL_PROMPT_POLL_MS',
  'SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
  'SHALL_V7_HARDWARE_PROFILE', 'SHALL_V7_WATCHDOG_TICK_MS', 'SHALL_V7_BUDGET_TIMEZONE', 'SHALL_V7_BUDGET_CURRENCY',
  'SHALL_PROACTIVE_SCAN_MS', 'SHALL_BACKUP_PASSPHRASE', 'SHALL_BACKUP_DIR', 'SHALL_ENABLE_HEALTH_REPAIRS',
  'SHALL_QUEUE_UNDO_MS', 'SHALL_QUEUE_CANCEL_ACK_MS',
];

assert.equal(QUEUED_TOTAL, 1000);
assert.equal(HISTORY_TOTAL, 10_000);
assert.equal(EVENT_PROMPT_COUNT, 20);

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const round3 = (n) => Math.round(n * 1000) / 1000;

async function waitFor(check, { timeoutMs = 8000, intervalMs = 5, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { last = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${last ? `: ${last.message}` : ''}`);
}

function summarizeSamples(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  return {
    n: samples.length,
    minMs: round3(sorted[0]),
    p50Ms: round3(rank(50)),
    p95Ms: round3(rank(95)),
    maxMs: round3(sorted[sorted.length - 1]),
    meanMs: round3(mean),
  };
}

function memorySnapshot(label, scheduler = null) {
  const mem = process.memoryUsage();
  const info = typeof process.getActiveResourcesInfo === 'function' ? process.getActiveResourcesInfo() : [];
  const counts = {};
  for (const name of info) counts[name] = (counts[name] ?? 0) + 1;
  return {
    label,
    at: new Date().toISOString(),
    rssBytes: mem.rss,
    heapTotalBytes: mem.heapTotal,
    heapUsedBytes: mem.heapUsed,
    externalBytes: mem.external,
    arrayBuffersBytes: mem.arrayBuffers,
    activeResourceCounts: counts,
    activeResourceTotal: info.length,
    scheduler: scheduler ? {
      active: scheduler.active.size,
      timer: scheduler.timer !== null,
      started: scheduler.started,
    } : null,
  };
}

function fileSizes(dbPath) {
  const result = { mainBytes: 0, walBytes: 0, shmBytes: 0, totalBytes: 0 };
  for (const [key, suffix] of [['mainBytes', ''], ['walBytes', '-wal'], ['shmBytes', '-shm']]) {
    try { result[key] = statSync(dbPath + suffix).size; } catch { /* absent file is 0 */ }
  }
  result.totalBytes = result.mainBytes + result.walBytes + result.shmBytes;
  return result;
}

test('V7 E3 — synthetic scale, scheduler, lease and pressure exercise (opt-in)', { skip: SKIP }, async () => {
  const startedAtWall = Date.now();
  const evidence = {
    schema: 'shall.v7E3.stress.v1',
    kind: 'v7-stress-exercise-rerun',
    title: 'V7.0 E3 synthetic scale / scheduler / pressure exercise — post-w226-fix rerun (honest synthetic observations)',
    startedAt: new Date(startedAtWall).toISOString(),
    ok: false,
    optInEnv: 'SHALL_V7_STRESS_E2=1',
    defaultSkipped: true,
    testFile: 'apps/local-runtime/test/v7-stress-exercise.test.js',
    evidencePath: 'reports/evidence/v7-stress-rerun-2026-12-22.json',
    rerunOf: {
      evidence: PRE_FIX_EVIDENCE_LABEL,
      note: 'The pre-fix w225 snapshot is kept unchanged. This run re-exercises the same fixture after the w226 E3 fixes (a30a4f8) and records before/after values in preFixComparison.',
      fixesWorkstream: 'docs/implementation/workstreams/v7-e3-fixes.md',
      fixesCommit: 'a30a4f8',
    },
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    host: {
      cpuCount: osCpus().length,
      cpuModel: osCpus()[0]?.model ?? null,
      totalMemoryBytes: osTotalMem(),
    },
    classification: 'synthetic_scale_fixture_only',
    scope: 'Temp SQLite FILE DB (all migrations) + temp dataDir; in-process app.request HTTP; real DurablePromptScheduler; deterministic synthetic worker; no real owner data, no provider/model call, no network, no external writes.',
    targets: {
      source: 'V7 master prompt §E3 (initial targets on the owner machine)',
      warmInteractionFeedbackP95Ms: 200,
      coldComposerP95Ms: 5000,
      persistedStopBarrierHostReceiptMs: 1000,
      note: 'These are targets only. This synthetic in-process fixture measures none of the three directly and does not mark them met.',
    },
    fixture: {
      workspaces: WORKSPACES,
      workloadProjects: WORKLOAD_PROJECTS,
      leaseProbeProjects: 1,
      queuedPromptRecordsSeeded: QUEUED_TOTAL,
      queuedCountsPerProject: QUEUED_COUNTS,
      historyMessagesSeeded: HISTORY_TOTAL,
      historyCountsPerProject: HISTORY_COUNTS,
      conversationsSeeded: WORKLOAD_PROJECTS * CONVERSATIONS_PER_PROJECT + 1,
      historyEventsSeeded: HISTORY_EVENTS_TOTAL,
      historyEventPrompts: EVENT_PROMPT_COUNT,
      eventsPerPrompt: EVENTS_PER_PROMPT,
      staleLeaseRowsSeeded: 2,
      liveLeaseRowsSeeded: 1,
      leaseBlockedQueuedRowsSeeded: 1,
    },
    memory: { checkpoints: [] },
    scheduler: {},
    benchmarks: {},
    variants: {},
    notTested: [
      'UI warm interaction feedback (browser input-to-paint) — not measured; the recorded API p95 values are not a substitute.',
      'Cold composer usable within 5 s p95 on a healthy local profile — not measured (no browser/UI cold start).',
      'Persisted stop barrier within 1 s of host receipt — not measured (no UI stop path, no host receipt timestamp, no network/remote cancellation split).',
      'Baseline vs candidate on the same hardware and fixture — only one candidate-state fixture was run; no baseline build was measured.',
      'CPU time (process CPU counters), streaming responsiveness, battery impact and failure-rate statistics — not measured.',
      'Provider outages, interrupted upgrades, real paired mobile reconnect, real Google login/session, accessibility/RTL/small-screen/dark theme.',
      'The planned 14-day real-use qualification log — 0 days observed; this accelerated synthetic run is separate and does not count as qualification.',
    ],
  };

  const savedEnv = new Map();
  const v7StateCheckpoints = {};
  let root = null;
  let runtime = null;
  let pressureRuntime = null;
  let clockLast = 0;
  let peakMemory = null;
  const observePeak = (tag) => {
    const mem = process.memoryUsage();
    if (!peakMemory || mem.rss > peakMemory.rssBytes) {
      peakMemory = { tag, rssBytes: mem.rss, heapUsedBytes: mem.heapUsed, at: new Date().toISOString() };
    }
  };

  try {
    for (const key of SENSITIVE_ENV) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }

    root = mkdtempSync(join(tmpdir(), 'shall-v7-e3-stress-'));
    const dataDir = join(root, 'data');
    mkdirSync(dataDir, { recursive: true });
    const dbPath = join(root, 'stress.sqlite');
    evidence.environment = {
      tempRoot: root,
      dataDir,
      dbPath,
      note: 'Synthetic only; the whole temp root is removed in finally. Paths are recorded for traceability only.',
      envReset: 'Auth/V7/resource/scheduler env vars were saved, removed for the test and restored in finally.',
    };

    // Scheduler clock: strictly increasing milliseconds so fairness timestamps
    // (projects.queue_last_dispatched_at) never tie within one claim loop.
    const schedulerNow = () => {
      const wall = Date.now();
      clockLast = Math.max(clockLast + 1, wall);
      return clockLast;
    };

    // The only non-real piece: deterministic worker body. Claims, leases,
    // heartbeats, finalize, routes, authz, SQLite and schema are production code.
    let hold = false;
    const claimLog = [];
    const heldIds = [];
    const projectInFlight = new Map();
    let inFlight = 0;
    let maxInFlight = 0;
    let maxPerProjectInFlight = 0;
    let workerCompleted = 0;
    const worker = async (run, ctx) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const perProject = (projectInFlight.get(run.project_id) ?? 0) + 1;
      projectInFlight.set(run.project_id, perProject);
      maxPerProjectInFlight = Math.max(maxPerProjectInFlight, perProject);
      const shouldHold = hold || claimLog.length + 1 >= CLAIM_TARGET;
      if (claimLog.length + 1 >= CLAIM_TARGET) hold = true;
      claimLog.push({
        index: claimLog.length,
        id: run.id,
        projectId: run.project_id,
        priority: run.priority,
        attempts: run.attempts,
        leaseOwner: run.lease_owner,
        leaseExpiresAt: run.lease_expires_at,
        heartbeatAt: run.heartbeat_at,
        held: shouldHold,
        startedAtWall: Date.now(),
      });
      try {
        if (shouldHold) {
          heldIds.push(run.id);
          await new Promise((resolvePromise) => {
            if (ctx.signal.aborted) return resolvePromise();
            ctx.signal.addEventListener('abort', resolvePromise, { once: true });
          });
          return { status: 'cancelled', error: 'w225 held synthetic worker released by shutdown' };
        }
        await sleep(WORKER_MS);
        if (ctx.signal.aborted) return { status: 'cancelled' };
        workerCompleted += 1;
        return { status: 'completed', output: 'synthetic stress completion (no model)', provider: 'w225-synthetic', model: 'none' };
      } finally {
        inFlight -= 1;
        projectInFlight.set(run.project_id, (projectInFlight.get(run.project_id) ?? 1) - 1);
      }
    };

    evidence.memory.checkpoints.push(memorySnapshot('before_createApp'));
    runtime = createApp({
      dbPath,
      dataDir,
      autoStartScheduler: false,
      proactiveScanIntervalMs: 0,
      scheduleTickMs: 0,
      v7WatchdogTickMs: 0,
      scheduler: {
        worker,
        concurrency: CONCURRENCY,
        perProjectConcurrency: PER_PROJECT_CONCURRENCY,
        pollMs: POLL_MS,
        leaseMs: LEASE_MS,
        heartbeatMs: HEARTBEAT_MS,
        monitorMs: MONITOR_MS,
        now: schedulerNow,
      },
    });
    const { app, db, scheduler } = runtime;
    evidence.memory.checkpoints.push(memorySnapshot('after_createApp_boot', scheduler));
    assert.equal(scheduler.started, false, 'autoStartScheduler:false must leave scheduler stopped');
    assert.equal(runtime.scheduleTickTimer, null);
    assert.equal(runtime.v7WatchdogTimer, null);
    const v7StateSummary = () => {
      try {
        const row = db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'v7.runtime.state.v1'").get();
        if (!row) return { present: false };
        const doc = JSON.parse(row.value_json);
        return {
          present: true,
          stateJsonBytes: Buffer.byteLength(row.value_json),
          watchdogRunCount: doc?.watchdog?.runs ? Object.keys(doc.watchdog.runs).length : 0,
          watchdogEventCount: Array.isArray(doc?.watchdogEvents) ? doc.watchdogEvents.length : 0,
          enforcementEscalationKeys: doc?.enforcement?.watchdogEscalations ? Object.keys(doc.enforcement.watchdogEscalations).length : 0,
        };
      } catch (error) {
        return { present: null, error: String(error?.message ?? error).slice(0, 300) };
      }
    };
    v7StateCheckpoints.after_createApp_boot = v7StateSummary();

    async function api(method, path, body) {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await app.request(`http://localhost${path}`, init);
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, body: json, text };
    }

    // ------------------------------------------------------------------
    // 1. Real APIs: 4 active workspaces + 12 workload projects + 1 lease probe.
    // ------------------------------------------------------------------
    const setupT0 = performance.now();
    const wsList = await api('GET', '/api/v1/workspaces');
    assert.equal(wsList.status, 200, wsList.text);
    assert.equal(wsList.body.workspaces.length, 1, 'fresh temp DB starts with only the default workspace');
    const organizationId = wsList.body.workspaces[0].organizationId;
    assert.ok(organizationId, 'workspace list must expose organizationId');
    const workspaceIds = [runtime.bootstrap.workspaceId];
    for (let i = 1; i < WORKSPACES; i += 1) {
      const created = await api('POST', '/api/v1/workspaces', { name: `w225 Stress Workspace ${i + 1}`, organizationId });
      assert.equal(created.status, 201, created.text);
      assert.equal(created.body.workspace.status, 'active');
      workspaceIds.push(created.body.workspace.id);
    }
    const projectIds = [];
    const projectWorkspace = new Map();
    for (let i = 0; i < WORKLOAD_PROJECTS; i += 1) {
      const created = await api('POST', '/api/v1/projects', {
        name: `w225 Stress Project ${String(i + 1).padStart(2, '0')}`,
        workspaceId: workspaceIds[i % WORKSPACES],
      });
      assert.equal(created.status, 201, created.text);
      assert.equal(created.body.project.status, 'active');
      projectIds.push(created.body.project.id);
      projectWorkspace.set(created.body.project.id, created.body.project.workspace_id);
    }
    const probeProject = await api('POST', '/api/v1/projects', {
      name: 'w225 Lease Probe Project', workspaceId: workspaceIds[0],
    });
    assert.equal(probeProject.status, 201, probeProject.text);
    const probeProjectId = probeProject.body.project.id;
    projectWorkspace.set(probeProjectId, probeProject.body.project.workspace_id);
    const setupMs = performance.now() - setupT0;
    assert.equal(projectWorkspace.size, WORKLOAD_PROJECTS + 1);

    // ------------------------------------------------------------------
    // 2. Bulk SQLite seeding in ONE transaction (valid schema + triggers).
    // ------------------------------------------------------------------
    const seedT0 = performance.now();
    const SEED_MS = Date.now();
    const HISTORY_BASE_MS = SEED_MS - 10 * 24 * 60 * 60 * 1000;
    const iso = (ms) => new Date(ms).toISOString();
    const conversationIds = Array.from({ length: WORKLOAD_PROJECTS + 1 }, () => []);

    const insertConversation = db.prepare(
      `INSERT INTO conversations (id, project_id, title, pinned, archived, temporary, created_at, updated_at, last_message_at, metadata_json)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    );
    const insertPrompt = db.prepare(
      `INSERT INTO prompt_runs (
         id, project_id, prompt_text, title, priority, status, steps_json, output_text,
         provider, model, error, position, created_at, started_at, completed_at, updated_at,
         mode, cancel_requested, attempts, lease_owner, lease_expires_at, heartbeat_at,
         context_json, role, requested_role, capacity_json, backlog_id, conversation_id,
         parent_prompt_id, scheduled_for, dependencies_json, metadata_json, version, permission_mode
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const insertEvent = db.prepare(
      `INSERT INTO progress_scope_events (id, prompt_id, criterion_id, kind, details_json, created_at)
       VALUES (?,?,?,?,?,?)`,
    );
    const blankPrompt = {
      steps: '[{"label":"Seeded","detail":"synthetic w225 fixture"}]',
      output: null, provider: null, model: null, error: null,
      startedAt: null, completedAt: null,
      mode: 'ask', attempts: 0, leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null,
      backlogId: 'bl_general', dependencies: '[]', metadata: '{}', permissionMode: 'auto',
    };
    try {
      db.exec('BEGIN IMMEDIATE');
      // conversations
      for (let p = 0; p < WORKLOAD_PROJECTS + 1; p += 1) {
        const count = p < WORKLOAD_PROJECTS ? CONVERSATIONS_PER_PROJECT : 1;
        const projectId = p < WORKLOAD_PROJECTS ? projectIds[p] : probeProjectId;
        for (let k = 0; k < count; k += 1) {
          const id = `conv_w225_${p}_${k}`;
          conversationIds[p].push(id);
          insertConversation.run(
            id, projectId, `w225 synthetic conversation ${p}/${k}`, 0, 0, 0,
            iso(HISTORY_BASE_MS), iso(HISTORY_BASE_MS), iso(SEED_MS - 60_000), '{}',
          );
        }
      }
      // 10,000 completed history messages (prompt_runs).
      let historyIndex = 0;
      for (let p = 0; p < WORKLOAD_PROJECTS; p += 1) {
        for (let j = 0; j < HISTORY_COUNTS[p]; j += 1) {
          const id = `pr_w225_h_${historyIndex}`;
          const at = iso(HISTORY_BASE_MS + historyIndex * 1000);
          const completedAt = iso(HISTORY_BASE_MS + historyIndex * 1000 + 500);
          insertPrompt.run(
            id, projectIds[p], `synthetic history message ${historyIndex}`, `History ${historyIndex}`,
            'medium', 'completed', blankPrompt.steps, 'synthetic stress history output',
            'w225-synthetic', 'none', null, j + 1,
            at, at, completedAt, completedAt,
            'ask', 0, 1, null, null, null,
            null, null, null, null, 'bl_general', conversationIds[p][j % CONVERSATIONS_PER_PROJECT],
            null, null, '[]', '{}', 1, 'auto',
          );
          historyIndex += 1;
        }
      }
      assert.equal(historyIndex, HISTORY_TOTAL);
      // 1,000 queued prompt records (interleaved creation order for fairness).
      let queuedIndex = 0;
      for (let round = 0; round < Math.max(...QUEUED_COUNTS); round += 1) {
        for (let p = 0; p < WORKLOAD_PROJECTS; p += 1) {
          if (round >= QUEUED_COUNTS[p]) continue;
          const id = `pr_w225_q_${p}_${round}`;
          const priority = ['critical', 'high', 'medium', 'low'][Math.floor(round / 2) % 4];
          const at = iso(SEED_MS + queuedIndex);
          insertPrompt.run(
            id, projectIds[p], `synthetic queued prompt ${p}/${round}`, `Queued ${p}/${round}`,
            priority, 'queued', blankPrompt.steps, null,
            null, null, null, round + 1,
            at, null, null, at,
            'ask', 0, 0, null, null, null,
            null, null, null, null, 'bl_general', conversationIds[p][round % CONVERSATIONS_PER_PROJECT],
            null, null, '[]', '{}', 1, 'auto',
          );
          queuedIndex += 1;
        }
      }
      assert.equal(queuedIndex, QUEUED_TOTAL);
      // 10,000 history events across 20 history prompts (500 each).
      for (let p = 0; p < EVENT_PROMPT_COUNT; p += 1) {
        const promptId = `pr_w225_h_${p}`;
        for (let e = 0; e < EVENTS_PER_PROMPT; e += 1) {
          insertEvent.run(
            `pse_w225_${p}_${e}`, promptId, null, 'synthetic_history_event',
            '{"synthetic":true}', iso(HISTORY_BASE_MS + p * 1000 + e),
          );
        }
      }
      // Two expired-lease running rows (projects 0 and 1) for recoverExpired().
      for (let j = 0; j < 2; j += 1) {
        const id = `pr_w225_stale_${j}`;
        const at = iso(SEED_MS - 100_000 + j * 10);
        insertPrompt.run(
          id, projectIds[j], `synthetic stale lease row ${j}`, `Stale lease ${j}`,
          'critical', 'running', blankPrompt.steps, null,
          null, null, null, 10_000 + j,
          at, at, null, at,
          'ask', 0, 1, 'w225-stale-owner', iso(SEED_MS - 60_000), iso(SEED_MS - 120_000),
          null, null, null, null, 'bl_general', conversationIds[j][0],
          null, null, '[]', '{}', 1, 'auto',
        );
      }
      // One live lease row + one queued critical row in the lease-probe project.
      const probeAt = iso(SEED_MS - 200_000);
      insertPrompt.run(
        'pr_w225_live_lease', probeProjectId, 'synthetic live lease row', 'Live lease',
        'critical', 'running', blankPrompt.steps, null,
        null, null, null, 1,
        probeAt, probeAt, null, probeAt,
        'ask', 0, 1, 'w225-live-owner', iso(SEED_MS + 600_000), iso(SEED_MS),
        null, null, null, null, 'bl_general', conversationIds[WORKLOAD_PROJECTS][0],
        null, null, '[]', '{}', 1, 'auto',
      );
      const blockedAt = iso(SEED_MS - 150_000);
      insertPrompt.run(
        'pr_w225_lease_blocked', probeProjectId, 'synthetic lease-blocked queue row', 'Lease blocked',
        'critical', 'queued', blankPrompt.steps, null,
        null, null, null, 2,
        blockedAt, null, null, blockedAt,
        'ask', 0, 0, null, null, null,
        null, null, null, null, 'bl_general', conversationIds[WORKLOAD_PROJECTS][0],
        null, null, '[]', '{}', 1, 'auto',
      );
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
    const seedMs = performance.now() - seedT0;
    try { db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all(); } catch { /* best effort */ }
    const dbSizeAfterSeed = fileSizes(dbPath);
    const countRow = (sql, ...args) => db.prepare(sql).get(...args).c;
    const seedCounts = {
      workspaces: countRow('SELECT COUNT(*) c FROM workspaces'),
      projects: countRow('SELECT COUNT(*) c FROM projects'),
      activeProjects: countRow("SELECT COUNT(*) c FROM projects WHERE status = 'active'"),
      queued: countRow("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'queued'"),
      queuedWorkload: countRow("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'queued' AND id LIKE 'pr_w225_q_%'"),
      completedHistory: countRow("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'completed'"),
      running: countRow("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'running'"),
      totalPromptRuns: countRow('SELECT COUNT(*) c FROM prompt_runs'),
      conversations: countRow('SELECT COUNT(*) c FROM conversations'),
      historyEvents: countRow('SELECT COUNT(*) c FROM progress_scope_events'),
      queuedProjects: countRow("SELECT COUNT(DISTINCT project_id) c FROM prompt_runs WHERE status = 'queued' AND id LIKE 'pr_w225_q_%'"),
      queuedWorkspaces: countRow(`SELECT COUNT(DISTINCT p.workspace_id) c FROM prompt_runs r JOIN projects p ON p.id = r.project_id
        WHERE r.status = 'queued' AND r.id LIKE 'pr_w225_q_%'`),
    };
    evidence.seed = { ms: round3(seedMs), counts: seedCounts, dbSizeBytes: dbSizeAfterSeed };
    assert.deepEqual(
      { w: seedCounts.workspaces, p: seedCounts.projects, q: seedCounts.queued, qw: seedCounts.queuedWorkload, h: seedCounts.completedHistory, r: seedCounts.running, c: seedCounts.conversations, e: seedCounts.historyEvents, qp: seedCounts.queuedProjects, qws: seedCounts.queuedWorkspaces },
      { w: WORKSPACES, p: WORKLOAD_PROJECTS + 1, q: 1001, qw: 1000, h: 10_000, r: 3, c: 61, e: 10_000, qp: 12, qws: 4 },
    );
    const quickCheckAfterSeed = db.prepare('PRAGMA quick_check').get().quick_check;
    assert.equal(quickCheckAfterSeed, 'ok');
    evidence.seed.integrityCheck = quickCheckAfterSeed;
    evidence.memory.checkpoints.push(memorySnapshot('after_seed', scheduler));

    // ------------------------------------------------------------------
    // 3. Stale-lease recovery: 2 expired rows only; live lease untouched.
    // ------------------------------------------------------------------
    const recovered = scheduler.recoverExpired();
    assert.equal(recovered, 2, 'recoverExpired must requeue exactly the 2 expired running rows');
    const staleAfterRecovery = db.prepare("SELECT id, status, lease_owner, lease_expires_at, heartbeat_at, attempts FROM prompt_runs WHERE id IN ('pr_w225_stale_0','pr_w225_stale_1') ORDER BY id").all();
    assert.deepEqual(staleAfterRecovery.map((r) => r.status), ['queued', 'queued']);
    for (const row of staleAfterRecovery) {
      assert.equal(row.lease_owner, null);
      assert.equal(row.lease_expires_at, null);
      assert.equal(row.heartbeat_at, null);
      assert.equal(row.attempts, 1);
    }
    const liveAfterRecovery = db.prepare("SELECT id, status, lease_owner, lease_expires_at FROM prompt_runs WHERE id = 'pr_w225_live_lease'").get();
    assert.equal(liveAfterRecovery.status, 'running');
    assert.equal(liveAfterRecovery.lease_owner, 'w225-live-owner');
    evidence.variants.staleLease = {
      recoveredByRecoverExpired: recovered,
      staleRows: staleAfterRecovery,
      liveLeaseUntouched: liveAfterRecovery,
    };
    assert.equal(countRow("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'queued'"), 1003);
    assert.equal(countRow("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'running'"), 1);

    // ------------------------------------------------------------------
    // 4. API correctness + measured latency (queue full / history present).
    // ------------------------------------------------------------------
    const p0 = projectIds[0];
    const projectTotal = countRow('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?', p0);
    const firstPage = await api('GET', `/api/v1/prompts?projectId=${p0}&limit=500&order=desc&offset=0`);
    assert.equal(firstPage.status, 200, firstPage.text);
    assert.equal(firstPage.body.total, projectTotal);
    assert.equal(firstPage.body.runs.length, 500);
    assert.equal(firstPage.body.hasMore, true);
    assert.equal(firstPage.body.nextOffset, 500);
    // Walk every page with order=desc and prove all rows are covered once.
    const seenIds = new Set();
    let pages = 0;
    let cursor = 0;
    let pageGuard = 0;
    while (cursor !== null && pageGuard < 30) {
      pageGuard += 1;
      const page = await api('GET', `/api/v1/prompts?projectId=${p0}&limit=500&order=desc&offset=${cursor}`);
      assert.equal(page.status, 200, page.text);
      assert.equal(page.body.total, projectTotal);
      assert.equal(page.body.offset, cursor);
      assert.ok(page.body.runs.length >= 1 && page.body.runs.length <= 500);
      for (const run of page.body.runs) {
        assert.ok(!seenIds.has(run.id), `duplicate prompt id across pages: ${run.id}`);
        seenIds.add(run.id);
      }
      for (let i = 1; i < page.body.runs.length; i += 1) {
        assert.ok(page.body.runs[i - 1].created_at >= page.body.runs[i].created_at, 'order=desc must be newest-first within page');
      }
      assert.equal(page.body.hasMore, page.body.nextOffset !== null);
      cursor = page.body.nextOffset;
      pages += 1;
    }
    assert.equal(cursor, null);
    assert.equal(pages, Math.ceil(projectTotal / 500));
    assert.equal(seenIds.size, projectTotal, 'full desc pagination must cover every project prompt once');
    const queuedWindow = await api('GET', `/api/v1/prompts?projectId=${p0}&limit=200`);
    assert.equal(queuedWindow.status, 200, queuedWindow.text);
    assert.equal(queuedWindow.body.runs.length, 200);
    assert.ok(queuedWindow.body.runs.every((run) => run.status === 'queued'), 'default newest window must expose queued prompts, not older history');
    assert.equal(queuedWindow.body.queued, countRow("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'queued'", p0));
    assert.equal(queuedWindow.body.running, countRow("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND status = 'running'", p0));
    const ascending = await api('GET', `/api/v1/prompts?projectId=${p0}&limit=50&order=asc&offset=0`);
    assert.equal(ascending.status, 200, ascending.text);
    for (let i = 1; i < ascending.body.runs.length; i += 1) {
      assert.ok(ascending.body.runs[i - 1].created_at <= ascending.body.runs[i].created_at, 'order=asc must be oldest-first within page');
    }
    const convList = await api('GET', `/api/v1/conversations?projectId=${p0}`);
    assert.equal(convList.status, 200, convList.text);
    assert.equal(convList.body.conversations.length, CONVERSATIONS_PER_PROJECT);
    for (const conversation of convList.body.conversations) {
      assert.equal(conversation.messageCount, countRow('SELECT COUNT(*) c FROM prompt_runs WHERE conversation_id = ?', conversation.id));
    }
    const hotConversation = conversationIds[0][0];
    const hotConversationDbCount = countRow('SELECT COUNT(*) c FROM prompt_runs WHERE conversation_id = ?', hotConversation);
    assert.ok(hotConversationDbCount > 500, `the hot conversation must exceed the legacy 500-row cap (got ${hotConversationDbCount})`);
    const expectedHotMessageIds = db.prepare('SELECT id FROM prompt_runs WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(hotConversation).map((row) => row.id);
    assert.equal(expectedHotMessageIds.length, hotConversationDbCount);
    const hotMessages = await api('GET', `/api/v1/conversations/${hotConversation}/messages?projectId=${p0}&limit=500`);
    assert.equal(hotMessages.status, 200, hotMessages.text);
    assert.equal(hotMessages.body.messages.length, 500);
    assert.equal(hotMessages.body.conversation.id, hotConversation);
    assert.equal(hotMessages.body.total, hotConversationDbCount);
    assert.equal(hotMessages.body.limit, 500);
    assert.equal(hotMessages.body.offset, 0);
    assert.equal(hotMessages.body.hasMore, true);
    assert.equal(hotMessages.body.nextOffset, 500);
    assert.equal(typeof hotMessages.body.nextCursor, 'string');
    assert.equal(new Set(hotMessages.body.messages.map((m) => m.id)).size, 500);
    // w226 E3 fix, exercised end to end: walk the WHOLE conversation (841
    // rows) via offset pages AND via the opaque keyset cursor, beyond the
    // legacy 500-row cap, and compare every page row-for-row with SQLite.
    const offsetWalkIds = [];
    const offsetPageSizes = [];
    let offsetWalkPages = 0;
    let nextOffset = 0;
    while (true) {
      const page = await api('GET', `/api/v1/conversations/${hotConversation}/messages?projectId=${p0}&limit=500&offset=${nextOffset}`);
      assert.equal(page.status, 200, page.text);
      assert.equal(page.body.total, hotConversationDbCount);
      assert.equal(page.body.limit, 500);
      assert.equal(page.body.offset, nextOffset);
      assert.ok(page.body.messages.length >= 1 && page.body.messages.length <= 500);
      offsetPageSizes.push(page.body.messages.length);
      for (const message of page.body.messages) offsetWalkIds.push(message.id);
      offsetWalkPages += 1;
      assert.equal(page.body.hasMore, page.body.nextOffset !== null);
      if (!page.body.hasMore) {
        assert.equal(page.body.nextOffset, null);
        assert.ok(page.body.nextCursor === null || page.body.nextCursor === undefined,
          'the last page must not advertise a next cursor');
        break;
      }
      assert.equal(page.body.nextOffset, nextOffset + page.body.messages.length);
      assert.equal(typeof page.body.nextCursor, 'string');
      nextOffset = page.body.nextOffset;
      assert.ok(offsetWalkPages < 20, 'offset walk must terminate');
    }
    assert.equal(offsetWalkPages, Math.ceil(hotConversationDbCount / 500));
    assert.equal(offsetWalkIds.length, hotConversationDbCount);
    assert.equal(new Set(offsetWalkIds).size, hotConversationDbCount, 'offset walk must not duplicate a message');
    assert.deepEqual(offsetWalkIds, expectedHotMessageIds, 'offset walk must return every message once, in DB order');
    const cursorWalkIds = [];
    let cursorNext = null;
    let cursorWalkPages = 0;
    let expectedCursorOffset = 0;
    while (true) {
      const query = cursorNext ? `&limit=500&cursor=${encodeURIComponent(cursorNext)}` : '&limit=500';
      const page = await api('GET', `/api/v1/conversations/${hotConversation}/messages?projectId=${p0}${query}`);
      assert.equal(page.status, 200, page.text);
      assert.equal(page.body.total, hotConversationDbCount);
      assert.equal(page.body.offset, expectedCursorOffset);
      assert.ok(page.body.messages.length >= 1 && page.body.messages.length <= 500);
      for (const message of page.body.messages) cursorWalkIds.push(message.id);
      cursorWalkPages += 1;
      if (!page.body.hasMore) {
        assert.equal(page.body.nextCursor ?? null, null);
        break;
      }
      assert.equal(typeof page.body.nextCursor, 'string');
      cursorNext = page.body.nextCursor;
      expectedCursorOffset += page.body.messages.length;
      assert.ok(cursorWalkPages < 20, 'cursor walk must terminate');
    }
    assert.equal(cursorWalkPages, offsetWalkPages);
    assert.equal(cursorWalkIds.length, hotConversationDbCount);
    assert.equal(new Set(cursorWalkIds).size, hotConversationDbCount, 'cursor walk must not duplicate a message');
    assert.deepEqual(cursorWalkIds, expectedHotMessageIds, 'cursor walk must return every message once, in DB order');
    assert.deepEqual(cursorWalkIds, offsetWalkIds, 'cursor pages must agree with offset pages for every page boundary');
    const firstPageIds = new Set(offsetWalkIds.slice(0, 500));
    const secondPageIds = offsetWalkIds.slice(500, 1000);
    assert.equal(secondPageIds.filter((id) => firstPageIds.has(id)).length, 0,
      'the second message page must not duplicate a first-page message');
    assert.equal(secondPageIds.length, Math.min(500, hotConversationDbCount - 500));
    assert.deepEqual(secondPageIds, expectedHotMessageIds.slice(500, 1000), 'the page after 500 must contain the correct rows');
    const hotEventPrompt = 'pr_w225_h_0';
    const hotEvents = await api('GET', `/api/v1/prompts/${hotEventPrompt}/events?projectId=${p0}`);
    assert.equal(hotEvents.status, 200, hotEvents.text);
    assert.equal(hotEvents.body.events.length, EVENTS_PER_PROMPT);
    const newestQueued = db.prepare("SELECT id FROM prompt_runs WHERE project_id = ? AND status = 'queued' AND id LIKE 'pr_w225_q_%' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(p0).id;
    const promptDetail = await api('GET', `/api/v1/prompts/${newestQueued}?projectId=${p0}`);
    assert.equal(promptDetail.status, 200, promptDetail.text);
    assert.equal(promptDetail.body.status, 'queued');
    assert.equal(typeof promptDetail.body.queuePosition, 'number');
    evidence.apiContract = {
      p0PromptTotal: projectTotal,
      pagesWalkedWithLimit500: pages,
      uniqueIdsCovered: seenIds.size,
      newestWindowQueuedRows: queuedWindow.body.runs.length,
      conversationCount: convList.body.conversations.length,
      hotConversationId: hotConversation,
      hotConversationMessageCount: hotConversationDbCount,
      messagesLimit500Returned: hotMessages.body.messages.length,
      hotEventPrompt,
      eventsReturned: hotEvents.body.events.length,
      newestQueuedPromptId: newestQueued,
      queuePositionSample: promptDetail.body.queuePosition,
      messagesOffsetWalkPages: offsetWalkPages,
      messagesOffsetWalkPageSizes: offsetPageSizes,
      messagesOffsetWalkRows: offsetWalkIds.length,
      messagesOffsetWalkUniqueRows: new Set(offsetWalkIds).size,
      messagesCursorWalkPages: cursorWalkPages,
      messagesCursorWalkRows: cursorWalkIds.length,
      messagesCursorWalkUniqueRows: new Set(cursorWalkIds).size,
      messagesSecondPageReturned: secondPageIds.length,
      messagesSecondPageOverlapWithFirst: secondPageIds.filter((id) => firstPageIds.has(id)).length,
      messagesBeyondFirst500RowsRead: offsetWalkIds.length - 500,
      messagesCursorMatchesOffset: JSON.stringify(cursorWalkIds) === JSON.stringify(offsetWalkIds),
      messagesOffsetWalkMatchesDbOrder: JSON.stringify(offsetWalkIds) === JSON.stringify(expectedHotMessageIds),
      messagesCursorWalkMatchesDbOrder: JSON.stringify(cursorWalkIds) === JSON.stringify(expectedHotMessageIds),
      note: 'w226 E3 fix exercised in full: conversations/:id/messages accepts offset and an opaque keyset cursor beyond 500. Both walks cover all rows exactly once in the same oldest-first (created_at, rowid) order as a direct SQLite query; no duplicate or missing id.',
    };

    // Goal created before the benchmarks so its history read is included.
    const goalCreate = await api('POST', '/api/v1/goals', {
      projectId: projectIds[2],
      title: 'w225 synthetic stress goal',
      objective: 'Synthetic E3 stress goal for history/link exercise',
      acceptanceCriteria: [{ id: 'w225_crit', text: 'Synthetic acceptance criterion', weight: 1 }],
    });
    assert.equal(goalCreate.status, 201, goalCreate.text);
    const goalId = goalCreate.body.goal.id;

    // Measured in-process API calls.
    const benchSpecs = [
      {
        key: 'prompts_queue_window_limit200',
        label: 'GET /api/v1/prompts?projectId=hot&limit=200 (default newest window, asc)',
        url: `/api/v1/prompts?projectId=${p0}&limit=200`,
        validate: (body) => { assert.equal(body.runs.length, 200); assert.equal(body.total, projectTotal); },
      },
      {
        key: 'prompts_history_page_limit500_offset0_desc',
        label: 'GET /api/v1/prompts?projectId=hot&limit=500&order=desc&offset=0',
        url: `/api/v1/prompts?projectId=${p0}&limit=500&order=desc&offset=0`,
        validate: (body) => { assert.equal(body.runs.length, 500); assert.equal(body.hasMore, true); },
      },
      {
        key: 'prompts_history_deep_page_limit500_offset3000_desc',
        label: 'GET /api/v1/prompts?projectId=hot&limit=500&order=desc&offset=3000',
        url: `/api/v1/prompts?projectId=${p0}&limit=500&order=desc&offset=3000`,
        validate: (body) => { assert.equal(body.runs.length, 500); assert.equal(body.offset, 3000); },
      },
      {
        key: 'prompts_last_page_limit500_after_deep_offset',
        label: 'GET /api/v1/prompts?projectId=hot&limit=500&order=desc&offset=4000',
        url: `/api/v1/prompts?projectId=${p0}&limit=500&order=desc&offset=4000`,
        validate: (body) => { assert.equal(body.hasMore, false); assert.equal(body.nextOffset, null); },
      },
      {
        key: 'conversations_list_hot_project',
        label: 'GET /api/v1/conversations?projectId=hot',
        url: `/api/v1/conversations?projectId=${p0}`,
        validate: (body) => { assert.equal(body.conversations.length, CONVERSATIONS_PER_PROJECT); },
      },
      {
        key: 'conversation_messages_limit500',
        label: 'GET /api/v1/conversations/:hot/messages?projectId=hot&limit=500',
        url: `/api/v1/conversations/${hotConversation}/messages?projectId=${p0}&limit=500`,
        validate: (body) => { assert.equal(body.messages.length, 500); },
      },
      {
        key: 'prompt_events_500',
        label: 'GET /api/v1/prompts/:hotEventPrompt/events?projectId=hot (500 events)',
        url: `/api/v1/prompts/${hotEventPrompt}/events?projectId=${p0}`,
        validate: (body) => { assert.equal(body.events.length, EVENTS_PER_PROMPT); },
      },
      {
        key: 'prompt_detail_queued',
        label: 'GET /api/v1/prompts/:newestQueued?projectId=hot',
        url: `/api/v1/prompts/${newestQueued}?projectId=${p0}`,
        validate: (body) => { assert.equal(body.status, 'queued'); assert.equal(typeof body.queuePosition, 'number'); },
      },
      {
        key: 'conversations_other_project_limit200',
        label: 'GET /api/v1/prompts?projectId=other&limit=200 (one of 11 smaller projects)',
        url: `/api/v1/prompts?projectId=${projectIds[5]}&limit=200`,
        validate: (body) => { assert.equal(body.runs.length, 200); },
      },
      {
        key: 'goal_history',
        label: 'GET /api/v1/goals/:goalId/history',
        url: `/api/v1/goals/${goalId}/history`,
        validate: (body) => { assert.ok(body && typeof body === 'object'); },
      },
    ];
    const benchT0 = performance.now();
    for (const spec of benchSpecs) {
      for (let i = 0; i < BENCH_WARMUP; i += 1) {
        const res = await app.request(`http://localhost${spec.url}`);
        assert.equal(res.status, 200, `${spec.key} warm-up returned ${res.status}`);
        await res.text();
      }
      const samples = [];
      let totalBytes = 0;
      let validated = false;
      for (let i = 0; i < BENCH_SAMPLES; i += 1) {
        const t0 = performance.now();
        const res = await app.request(`http://localhost${spec.url}`);
        const text = await res.text();
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* handled by validation/status below */ }
        const elapsed = performance.now() - t0;
        assert.equal(res.status, 200, `${spec.key} sample ${i} returned ${res.status}: ${text.slice(0, 200)}`);
        assert.ok(parsed !== null, `${spec.key} sample ${i} was not JSON`);
        if (!validated) { spec.validate(parsed); validated = true; }
        samples.push(elapsed);
        totalBytes += Buffer.byteLength(text);
        observePeak(`benchmark:${spec.key}`);
      }
      evidence.benchmarks[spec.key] = {
        label: spec.label,
        method: 'GET',
        urlTemplate: spec.url.replace(p0, ':hotProject').replace(projectIds[5], ':otherProject'),
        warmupCalls: BENCH_WARMUP,
        ...summarizeSamples(samples),
        meanResponseBytes: Math.round(totalBytes / BENCH_SAMPLES),
        note: 'in-process app.request + body read + JSON.parse; no socket, browser rendering or polling.',
      };
    }
    evidence.benchmarksMeta = {
      ms: round3(performance.now() - benchT0),
      samplesPerEndpoint: BENCH_SAMPLES,
      warmupPerEndpoint: BENCH_WARMUP,
      percentile: 'nearest-rank (p95 = sorted[ceil(0.95*n)-1])',
      order: 'sequential, single process, same warm app instance, before scheduler start (queue full, history present)',
      includesJsonParse: true,
      includesNetwork: false,
    };
    evidence.memory.checkpoints.push(memorySnapshot('after_api_benchmarks', scheduler));
    v7StateCheckpoints.after_api_benchmarks = v7StateSummary();

    // ------------------------------------------------------------------
    // 5. Real scheduler: concurrency, per-project limit, leases, fairness.
    // ------------------------------------------------------------------
    let schedulerStartedAtMs = null;
    let holdEngagedAtMs = null;
    schedulerStartedAtMs = Date.now();
    scheduler.start();
    await waitFor(
      () => heldIds.length === CONCURRENCY && inFlight === CONCURRENCY && scheduler.active.size === CONCURRENCY,
      { timeoutMs: 15_000, intervalMs: 2, label: 'held workers at the concurrency limit' },
    );
    holdEngagedAtMs = Date.now();
    const claimedAtHold = claimLog.length;
    assert.ok(claimedAtHold >= CLAIM_TARGET && claimedAtHold <= CLAIM_TARGET + CONCURRENCY,
      `expected between ${CLAIM_TARGET} and ${CLAIM_TARGET + CONCURRENCY} claims, got ${claimedAtHold}`);
    assert.equal(maxInFlight, CONCURRENCY, 'observed concurrent worker count must reach the configured limit');
    assert.equal(maxPerProjectInFlight, PER_PROJECT_CONCURRENCY, 'per-project worker overlap must respect the limit');
    assert.equal(scheduler.snapshot().concurrency, CONCURRENCY);
    assert.equal(scheduler.snapshot().perProjectConcurrency, PER_PROJECT_CONCURRENCY);
    assert.equal(scheduler.snapshot().active, CONCURRENCY);
    assert.equal(scheduler.snapshot().effectiveConcurrency, CONCURRENCY);
    assert.ok(claimLog.every((entry) => entry.leaseOwner === scheduler.ownerId), 'every claim must carry this scheduler owner lease');
    assert.ok(claimLog.every((entry) => entry.priority === 'critical'), 'priority band ordering: every claim must be critical while critical rows remain');
    assert.ok(!claimLog.some((entry) => entry.id === 'pr_w225_lease_blocked'), 'a queued row behind a live per-project lease must not be claimed');

    const leaseSelect = db.prepare(`SELECT id, project_id, lease_owner, lease_expires_at, heartbeat_at, attempts
      FROM prompt_runs WHERE status = 'running' AND lease_owner = ? ORDER BY id`);
    const leaseRowsBefore = leaseSelect.all(scheduler.ownerId);
    assert.equal(leaseRowsBefore.length, CONCURRENCY);
    assert.deepEqual([...new Set(leaseRowsBefore.map((r) => r.project_id))].length, CONCURRENCY, 'per-project concurrency 1 must spread claims across projects');
    for (const row of leaseRowsBefore) {
      assert.ok(Date.parse(row.lease_expires_at) > Date.now(), 'lease_expires_at must be in the future');
      assert.ok(row.heartbeat_at, 'heartbeat_at must be set at claim');
    }
    const runningByProjectBefore = db.prepare("SELECT project_id, COUNT(*) c FROM prompt_runs WHERE status = 'running' GROUP BY project_id").all();
    assert.ok(runningByProjectBefore.every((row) => row.c <= PER_PROJECT_CONCURRENCY), 'no project may exceed its running limit');
    const claimsBeforeTickProbe = claimLog.length;
    scheduler.tick();
    assert.equal(claimLog.length, claimsBeforeTickProbe, 'tick at the concurrency limit must not claim more work');
    // Real heartbeat: wait > 2 heartbeat intervals while the held workers wait.
    await sleep(HEARTBEAT_MS * 3);
    const leaseRowsAfter = leaseSelect.all(scheduler.ownerId);
    assert.equal(leaseRowsAfter.length, CONCURRENCY);
    for (const before of leaseRowsBefore) {
      const after = leaseRowsAfter.find((row) => row.id === before.id);
      assert.ok(after, `running row ${before.id} must still be leased`);
      assert.ok(after.heartbeat_at > before.heartbeat_at, 'heartbeat_at must advance while the worker is held');
      assert.ok(after.lease_expires_at > before.lease_expires_at, 'lease_expires_at must be extended by the real heartbeat');
    }
    evidence.memory.checkpoints.push(memorySnapshot('scheduler_active_at_concurrency_limit', scheduler));

    const stopT0 = performance.now();
    const stopResult = await scheduler.stop({ timeoutMs: 1000 });
    const schedulerStopMs = performance.now() - stopT0;
    assert.equal(stopResult.settled, true);
    assert.equal(stopResult.active, 0);
    assert.equal(scheduler.active.size, 0);
    assert.equal(scheduler.timer, null);
    assert.equal(scheduler.started, false);
    assert.equal(scheduler.stopping, true);
    assert.equal(heldIds.length, CONCURRENCY);
    assert.equal(workerCompleted, claimLog.length - heldIds.length, 'worker completion count must equal non-held claims');

    // Settled row states (held workers are aborted with shutdown → requeued by
    // the real scheduler finalize path).
    const claimIds = claimLog.map((entry) => entry.id);
    const placeholders = claimIds.map(() => '?').join(',');
    const settledRows = db.prepare(`SELECT id, project_id, status, priority, attempts, lease_owner, lease_expires_at, heartbeat_at, started_at, created_at
      FROM prompt_runs WHERE id IN (${placeholders})`).all(...claimIds);
    const settledById = new Map(settledRows.map((row) => [row.id, row]));
    for (const entry of claimLog) {
      const row = settledById.get(entry.id);
      assert.ok(row, `claimed row ${entry.id} must exist`);
      if (entry.held) {
        assert.equal(row.status, 'queued', 'shutdown-aborted held rows must return to queued');
        assert.equal(row.lease_owner, null);
        assert.equal(row.lease_expires_at, null);
      } else {
        assert.equal(row.status, 'completed', 'non-held claims must complete through scheduler finalize');
        assert.equal(row.lease_owner, null);
        assert.equal(row.lease_expires_at, null);
      }
    }
    const claimedRegular = claimLog.filter((entry) => entry.id.startsWith('pr_w225_q_'));
    const regularByProject = new Map();
    for (const entry of claimedRegular) regularByProject.set(entry.projectId, (regularByProject.get(entry.projectId) ?? 0) + 1);
    const regularCounts = [...regularByProject.values()];
    assert.equal(regularByProject.size, WORKLOAD_PROJECTS, 'all 12 workload projects must receive at least one claim (no starvation in the observation window)');
    assert.ok(Math.max(...regularCounts) - Math.min(...regularCounts) <= 1,
      `least-recently-served fairness must balance regular project claims (got ${JSON.stringify(regularCounts)})`);
    const claimsByWorkspace = {};
    for (const entry of claimedRegular) {
      const ws = projectWorkspace.get(entry.projectId);
      claimsByWorkspace[ws] = (claimsByWorkspace[ws] ?? 0) + 1;
    }
    assert.equal(Object.keys(claimsByWorkspace).length, WORKSPACES, 'all 4 workspaces must contribute claimed work');
    const countsAfterStop = Object.fromEntries(
      db.prepare('SELECT status, COUNT(*) c FROM prompt_runs GROUP BY status').all().map((row) => [row.status, row.c]),
    );
    const expectedCompleted = HISTORY_TOTAL + claimLog.length - CONCURRENCY;
    const expectedQueued = 1003 - (claimLog.length - CONCURRENCY);
    assert.equal(countsAfterStop.completed, expectedCompleted);
    assert.equal(countsAfterStop.queued, expectedQueued);
    assert.equal(countsAfterStop.running, 1, 'only the intentionally-live lease row remains running');
    const queuedByPriority = Object.fromEntries(
      db.prepare("SELECT priority, COUNT(*) c FROM prompt_runs WHERE status = 'queued' AND id LIKE 'pr_w225_q_%' GROUP BY priority ORDER BY priority").all()
        .map((row) => [row.priority, row.c]),
    );
    assert.ok((queuedByPriority.high ?? 0) > 0 && (queuedByPriority.medium ?? 0) > 0 && (queuedByPriority.low ?? 0) > 0,
      'lower priority bands must remain queued while the critical band is being served');
    // Queue latency = actual seed-created_at → scheduler started_at for regular
    // queued rows (includes the API benchmark window before the scheduler ran).
    const regularLatencies = [];
    for (const entry of claimedRegular) {
      const row = settledById.get(entry.id);
      const wait = Date.parse(row.started_at) - Date.parse(row.created_at);
      assert.ok(Number.isFinite(wait) && wait >= 0, `queue latency must be finite for ${entry.id}`);
      regularLatencies.push(wait);
    }
    const queueLatency = summarizeSamples(regularLatencies);
    const staleClaims = claimLog.filter((entry) => entry.id.startsWith('pr_w225_stale_'));
    assert.equal(staleClaims.length, 2, 'both recovered stale-lease rows must be claimed');
    assert.ok(staleClaims.every((entry) => entry.attempts === 2), 'recovered rows must be claimed with attempts incremented to 2');
    evidence.scheduler = {
      config: {
        concurrency: CONCURRENCY,
        perProjectConcurrency: PER_PROJECT_CONCURRENCY,
        pollMs: POLL_MS,
        leaseMs: LEASE_MS,
        heartbeatMs: HEARTBEAT_MS,
        monitorMs: MONITOR_MS,
        workerDelayMs: WORKER_MS,
        ownerId: scheduler.ownerId,
      },
      claimed: claimLog.length,
      completedByWorker: workerCompleted,
      requeuedByShutdown: heldIds.length,
      observedMaxInFlight: maxInFlight,
      observedMaxPerProjectInFlight: maxPerProjectInFlight,
      effectiveConcurrency: scheduler.snapshot().effectiveConcurrency,
      claimedByPriority: claimLog.reduce((acc, entry) => { acc[entry.priority] = (acc[entry.priority] ?? 0) + 1; return acc; }, {}),
      regularClaims: claimedRegular.length,
      regularClaimsByProject: Object.fromEntries([...regularByProject.entries()].map(([id, n]) => [id, n])),
      regularClaimsByWorkspace: claimsByWorkspace,
      fairness: {
        projectsClaimed: regularByProject.size,
        minRegularClaimsPerProject: Math.min(...regularCounts),
        maxRegularClaimsPerProject: Math.max(...regularCounts),
        maxMinusMin: Math.max(...regularCounts) - Math.min(...regularCounts),
        allTwelveProjectsServed: regularByProject.size === WORKLOAD_PROJECTS,
        noStarvationWithinObservationWindow: true,
        note: 'Least-recently-served project fairness inside the critical priority band. Rows below critical are intentionally not claimed yet (priority ordering), not evidence of starvation.',
      },
      ordering: {
        allClaimsCritical: true,
        lowerPriorityRowsRemainingQueued: queuedByPriority,
        firstClaims: claimLog.slice(0, 12).map((entry) => ({ index: entry.index, id: entry.id, projectId: entry.projectId, priority: entry.priority, held: entry.held })),
      },
      leases: {
        ownerId: scheduler.ownerId,
        observedRunningLeaseRows: leaseRowsBefore.length,
        distinctProjectsHoldingLeases: CONCURRENCY,
        allLeaseOwnersMatchScheduler: true,
        heartbeatAdvanced: leaseRowsBefore.map((before) => {
          const after = leaseRowsAfter.find((row) => row.id === before.id);
          return {
            id: before.id,
            heartbeatBefore: before.heartbeat_at,
            heartbeatAfter: after.heartbeat_at,
            leaseExpiresBefore: before.lease_expires_at,
            leaseExpiresAfter: after.lease_expires_at,
          };
        }),
        heartbeatWaitMs: HEARTBEAT_MS * 3,
        tickAtLimitDidNotClaim: true,
        runningByProjectAtHold: Object.fromEntries(runningByProjectBefore.map((row) => [row.project_id, row.c])),
      },
      queueLatencyFromSeedCreatedAtToStartedAtMs: queueLatency,
      schedulerStartToHoldEngagedMs: holdEngagedAtMs - schedulerStartedAtMs,
      schedulerStopMs: round3(schedulerStopMs),
      stopResult,
      settledCounts: countsAfterStop,
      expectedCounts: { completed: expectedCompleted, queued: expectedQueued, running: 1 },
      recoveredStaleClaims: staleClaims.map((entry) => ({ id: entry.id, attempts: entry.attempts })),
      claimLogLengthNote: `claim cap ${CLAIM_TARGET} plus up to ${CONCURRENCY - 1} claims already launched in the same synchronous tick loop`,
    };
    evidence.memory.checkpoints.push(memorySnapshot('after_scheduler_stop', scheduler));
    v7StateCheckpoints.after_scheduler_stop = v7StateSummary();
    const bootTimeoutCount = evidence.memory.checkpoints.find((snap) => snap.label === 'after_createApp_boot').activeResourceCounts.Timeout ?? 0;
    const timeoutsRightAfterStop = process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
    // w226 E3 fix: stop() clears its settle-vs-timeout timer in a finally
    // before returning, so the active-resource Timeout count must already be
    // back at the boot baseline at this point (no waitFor grace).
    assert.equal(timeoutsRightAfterStop, bootTimeoutCount,
      `scheduler.stop() must leave no residual Timeout above the boot baseline immediately after it returns (boot=${bootTimeoutCount}, after=${timeoutsRightAfterStop})`);
    const stopTimeoutClearT0 = Date.now();
    await waitFor(
      () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length <= bootTimeoutCount,
      { timeoutMs: 3000, intervalMs: 25, label: 'scheduler.stop race timeout to clear' },
    );
    const stopTimeoutClearWaitMs = Date.now() - stopTimeoutClearT0;
    evidence.scheduler.stopRaceTimeout = {
      residualTimeoutCountRightAfterStop: timeoutsRightAfterStop,
      bootTimeoutCount,
      clearedAfterMs: stopTimeoutClearWaitMs,
      note: timeoutsRightAfterStop <= bootTimeoutCount
        ? 'w226 E3 fix: scheduler.stop() cleared its settle-vs-timeout race timer before returning; no residual Timeout was observed in active resources.'
        : 'scheduler.stop() races settle() against a timeout; the losing timeout stays armed for timeoutMs then clears. scheduler.timer itself is null immediately after stop; this is not a leak but a short-lived residual timer observed in active resources.',
    };
    evidence.memory.checkpoints.push(memorySnapshot('after_stop_race_timeout_cleared', scheduler));
    v7StateCheckpoints.after_stop_race_timeout_cleared = v7StateSummary();

    // ------------------------------------------------------------------
    // 5b. w226 E3 fix: watchdog.runs is bounded after 320+ terminal
    // observations, and ACTIVE (queued/waiting/running) run records are
    // retained even when older than every retained terminal record.
    // ------------------------------------------------------------------
    const watchdogActiveIds = [...heldIds, 'pr_w225_live_lease'];
    for (const id of heldIds) {
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(id)?.status, 'queued',
        `shutdown-requeued run ${id} must be active (queued) before the retention exercise`);
    }
    assert.equal(db.prepare("SELECT status FROM prompt_runs WHERE id = 'pr_w225_live_lease'").get().status, 'running',
      'the live lease row must still be active (running) before the retention exercise');
    const liveLeaseObserved = runtime.v7Runtime.observePromptRun('pr_w225_live_lease');
    assert.ok(liveLeaseObserved?.decision, 'the still-running live lease row must produce a watchdog observation');
    const watchdogBefore = v7StateSummary();
    assert.equal(watchdogBefore.watchdogRunCount, claimLog.length + 1,
      'all 122 claimed runs plus the observed live lease must be in watchdog.runs before the 320 observations');
    v7StateCheckpoints.before_watchdog_plateau = watchdogBefore;
    const watchdogObservedAtBase = Date.now() + 1000;
    let watchdogAtCapCheckpoint = null;
    for (let i = 0; i < WATCHDOG_TERMINAL_OBSERVATIONS; i += 1) {
      const observed = runtime.v7Runtime.observeWatchdog({
        seq: 1,
        at: watchdogObservedAtBase + i,
        runId: `run_w235_terminal_${String(i).padStart(3, '0')}`,
        provider: 'w235-e3-rerun-fixture',
        progressTokens: 0,
        sideEffectState: 'none',
      });
      assert.ok(observed?.decision, `terminal watchdog observation ${i} must return a decision`);
      if (i === 199) {
        // 200 synthetic terminal records exist: the 200-inactive cap is in
        // force (together with the 119 older terminal claim records). This is
        // the first plateau checkpoint; the loop continues for 120 more
        // observations and must not keep growing by ~2.6 KB each.
        watchdogAtCapCheckpoint = v7StateSummary();
        v7StateCheckpoints.at_watchdog_plateau_200_observations = watchdogAtCapCheckpoint;
      }
    }
    const watchdogAfter = v7StateSummary();
    v7StateCheckpoints.after_watchdog_320_observations = watchdogAfter;
    const persistedWatchdogRow = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY);
    const persistedWatchdogDoc = JSON.parse(persistedWatchdogRow.value_json);
    const persistedWatchdogRunIds = Object.keys(persistedWatchdogDoc.watchdog.runs);
    assert.equal(persistedWatchdogRunIds.length, V7_MAX_WATCHDOG_RUNS + watchdogActiveIds.length,
      `watchdog.runs must be capped at ${V7_MAX_WATCHDOG_RUNS} inactive + ${watchdogActiveIds.length} active records, got ${persistedWatchdogRunIds.length}`);
    for (const id of watchdogActiveIds) {
      assert.ok(persistedWatchdogRunIds.includes(id), `active run ${id} must be retained regardless of the inactive-run cap`);
    }
    assert.ok(persistedWatchdogRunIds.includes('run_w235_terminal_319'), 'the newest terminal observation must be retained');
    assert.ok(!persistedWatchdogRunIds.includes('run_w235_terminal_000'), 'the oldest synthetic terminal observation must be evicted');
    assert.ok(!persistedWatchdogRunIds.includes(claimLog[0].id), 'the oldest terminal claim record must be evicted past the cap');
    assert.equal(persistedWatchdogRunIds.filter((id) => id.startsWith('run_w235_terminal_')).length, V7_MAX_WATCHDOG_RUNS,
      'exactly the capped number of inactive synthetic terminal records is retained');
    assert.ok(watchdogAtCapCheckpoint && watchdogAtCapCheckpoint.stateJsonBytes > 0);
    assert.ok(watchdogAfter.stateJsonBytes < 2_000_000, `watchdog state must not grow unbounded (${watchdogAfter.stateJsonBytes} bytes)`);
    assert.ok(watchdogAfter.stateJsonBytes <= watchdogAtCapCheckpoint.stateJsonBytes + 40_000,
      `watchdog state must plateau after the cap (${watchdogAtCapCheckpoint.stateJsonBytes} -> ${watchdogAfter.stateJsonBytes} bytes across 120 more observations)`);
    assert.ok(watchdogAfter.watchdogEventCount <= 500, 'watchdogEvents keeps its existing 500 cap');
    evidence.variants.watchdogRetention = {
      scope: 'Real v7.runtime.state.v1 on the stress temp DB: after 122 real scheduler claims (119 completed, 3 requeued active), one observePromptRun of the still-running live lease row, then 320 synthetic terminal observeWatchdog calls (~2.6 KB lastDecision records before the cap).',
      retentionCapInactiveRuns: V7_MAX_WATCHDOG_RUNS,
      terminalObservationsAdded: WATCHDOG_TERMINAL_OBSERVATIONS,
      runsBefore: watchdogBefore.watchdogRunCount,
      stateBytesBefore: watchdogBefore.stateJsonBytes,
      runsAtCapCheckpoint: watchdogAtCapCheckpoint.watchdogRunCount,
      stateBytesAtCapCheckpoint: watchdogAtCapCheckpoint.stateJsonBytes,
      observationsBeyondCapCheckpoint: WATCHDOG_TERMINAL_OBSERVATIONS - 200,
      runsAfter: watchdogAfter.watchdogRunCount,
      stateBytesAfter: watchdogAfter.stateJsonBytes,
      stateBytesDeltaAfterCapCheckpoint: watchdogAfter.stateJsonBytes - watchdogAtCapCheckpoint.stateJsonBytes,
      activeRunIds: watchdogActiveIds,
      activeRunIdsRetained: watchdogActiveIds.every((id) => persistedWatchdogRunIds.includes(id)),
      retainedInactiveSyntheticRuns: persistedWatchdogRunIds.filter((id) => id.startsWith('run_w235_terminal_')).length,
      newestTerminalRetained: persistedWatchdogRunIds.includes('run_w235_terminal_319'),
      oldestTerminalEvicted: !persistedWatchdogRunIds.includes('run_w235_terminal_000'),
      oldestClaimRecordEvicted: !persistedWatchdogRunIds.includes(claimLog[0].id),
      watchdogEventCount: watchdogAfter.watchdogEventCount,
      enforcementEscalationKeys: watchdogAfter.enforcementEscalationKeys,
      note: 'w226 E3 fix exercised beyond its cap: inactive runs are capped at 200, active runs (durable status queued/waiting/running or still in scheduler.active) are never pruned, and the persisted JSON stays ~flat across 120 observations after the cap checkpoint instead of growing ~2.6 KB per record.',
    };
    evidence.memory.checkpoints.push(memorySnapshot('after_watchdog_retention_observations', scheduler));

    // ------------------------------------------------------------------
    // 6. Live-lease variant: forced expiry, recoverExpired requeues it.
    // ------------------------------------------------------------------
    assert.equal(countRow("SELECT COUNT(*) c FROM prompt_runs WHERE id = 'pr_w225_live_lease' AND status = 'running' AND lease_owner = 'w225-live-owner'"), 1);
    assert.equal(countRow("SELECT COUNT(*) c FROM prompt_runs WHERE id = 'pr_w225_lease_blocked' AND status = 'queued'"), 1);
    const forcedExpiry = iso(Date.now() - 1000);
    db.prepare("UPDATE prompt_runs SET lease_expires_at = ? WHERE id = 'pr_w225_live_lease'").run(forcedExpiry);
    const recoveredExpiredLive = scheduler.recoverExpired();
    assert.equal(recoveredExpiredLive, 1, 'recoverExpired must requeue the row whose live lease was forced to expire');
    const liveAfterExpiry = db.prepare("SELECT id, status, lease_owner, lease_expires_at, heartbeat_at FROM prompt_runs WHERE id = 'pr_w225_live_lease'").get();
    assert.equal(liveAfterExpiry.status, 'queued');
    assert.equal(liveAfterExpiry.lease_owner, null);
    evidence.variants.liveLease = {
      stayedRunningDuringExercise: true,
      blockedQueuedRowWasNeverClaimed: !claimLog.some((entry) => entry.id === 'pr_w225_lease_blocked'),
      forcedExpiryLeaseExpiresAt: forcedExpiry,
      recoveredByRecoverExpired: recoveredExpiredLive,
      afterForcedExpiry: liveAfterExpiry,
    };

    // ------------------------------------------------------------------
    // 7. Duplicate prompt submission via commandId (mobile/relay replay key).
    // ------------------------------------------------------------------
    const dupProject = projectIds[2];
    const dupCountBefore = countRow('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?', dupProject);
    const dupBody = { projectId: dupProject, promptText: 'w225 duplicate-submission synthetic probe', commandId: 'w225-dup-1', priority: 'low' };
    const dupFirst = await api('POST', '/api/v1/prompts', dupBody);
    assert.equal(dupFirst.status, 201, dupFirst.text);
    const dupId = dupFirst.body.id;
    assert.ok(dupId);
    const dupSecond = await api('POST', '/api/v1/prompts', dupBody);
    assert.equal(dupSecond.status, 200, dupSecond.text);
    assert.equal(dupSecond.body.id, dupId);
    assert.equal(dupSecond.body.idempotent, true);
    const dupConflict = await api('POST', '/api/v1/prompts', { ...dupBody, promptText: 'w225 duplicate-submission DIFFERENT text' });
    assert.equal(dupConflict.status, 409, dupConflict.text);
    assert.equal(dupConflict.body.code, 'queue/command-conflict');
    assert.equal(countRow('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?', dupProject), dupCountBefore + 1);
    assert.equal(countRow("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.commandId') = 'w225-dup-1'", dupProject), 1);
    evidence.variants.duplicateCommandId = {
      scope: 'POST /api/v1/prompts with the queue commandId idempotency key (the replay-safe submission path used by mobile/relay). Not a paired-mobile transport test.',
      firstStatus: dupFirst.status,
      firstId: dupId,
      secondStatus: dupSecond.status,
      secondSameId: dupSecond.body.id === dupId,
      secondIdempotent: dupSecond.body.idempotent,
      conflictStatus: dupConflict.status,
      conflictCode: dupConflict.body.code,
      rowsAddedForDuplicateKey: 1,
      promptCountBefore: dupCountBefore,
      promptCountAfter: dupCountBefore + 1,
    };

    // ------------------------------------------------------------------
    // 8. Goal link: attach a queued prompt (draft goal must hold it), detach.
    // ------------------------------------------------------------------
    const linkPrompt = db.prepare("SELECT id, status FROM prompt_runs WHERE project_id = ? AND status = 'queued' AND id LIKE 'pr_w225_q_%' ORDER BY rowid LIMIT 1").get(projectIds[2]);
    assert.ok(linkPrompt, 'a queued workload prompt must be available for the goal link variant');
    const attach = await api('POST', `/api/v1/goals/${goalId}/attach`, { promptRunId: linkPrompt.id });
    assert.ok([200, 201].includes(attach.status), attach.text);
    const afterAttach = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(linkPrompt.id);
    const goalAfterAttach = await api('GET', `/api/v1/goals/${goalId}`);
    assert.equal(goalAfterAttach.status, 200, goalAfterAttach.text);
    const goalHistoryBeforeDetach = await api('GET', `/api/v1/goals/${goalId}/history`);
    assert.equal(goalHistoryBeforeDetach.status, 200, goalHistoryBeforeDetach.text);
    const detach = await api('POST', `/api/v1/goals/${goalId}/detach`, { promptRunId: linkPrompt.id });
    assert.ok([200, 201].includes(detach.status), detach.text);
    const afterDetach = db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(linkPrompt.id);
    evidence.variants.goalLink = {
      goalId,
      createdState: goalCreate.body.goal.state,
      linkedPromptId: linkPrompt.id,
      promptStatusBefore: linkPrompt.status,
      promptStatusAfterAttach: afterAttach.status,
      attachStatus: attach.status,
      attachHeldPromptIds: attach.body.heldPromptIds ?? [],
      detachStatus: detach.status,
      promptStatusAfterDetach: afterDetach.status,
      releasedPromptCount: detach.body.releasedPromptCount ?? null,
      goalHistoryStatus: goalHistoryBeforeDetach.status,
      goalHistoryTopLevelKeys: Object.keys(goalHistoryBeforeDetach.body ?? {}),
      note: 'A draft goal holds an attached queued prompt; detaching releases it back to the queue (real goal routes, temp DB).',
    };
    assert.ok(attach.body.heldPromptIds?.includes(linkPrompt.id) || afterAttach.status === 'waiting',
      'attaching a queued prompt to a draft goal must hold it');
    assert.equal(afterAttach.status, 'waiting');
    assert.equal(afterDetach.status, 'queued');

    evidence.memory.checkpoints.push(memorySnapshot('after_goal_and_duplicate_variants', scheduler));
    v7StateCheckpoints.after_goal_and_duplicate_variants = v7StateSummary();
    // Optional diagnostic: when the runner was started with --expose-gc, force
    // two collections and record a post-GC checkpoint so retained memory can
    // be distinguished (partly) from uncollected allocation churn. Without
    // --expose-gc this block is skipped and the evidence records that fact.
    let forcedGcSnapshot = null;
    if (typeof globalThis.gc === 'function') {
      globalThis.gc();
      await sleep(20);
      globalThis.gc();
      await sleep(20);
      forcedGcSnapshot = memorySnapshot('after_forced_gc_when_exposed', scheduler);
      evidence.memory.checkpoints.push(forcedGcSnapshot);
      v7StateCheckpoints.after_forced_gc_when_exposed = v7StateSummary();
    }
    await sleep(20);
    evidence.memory.checkpoints.push(memorySnapshot('idle_settling_20ms_after_variants', scheduler));
    v7StateCheckpoints.idle_settling_20ms_after_variants = v7StateSummary();

    // ------------------------------------------------------------------
    // 9. Disk pressure variant on a SEPARATE temp DB (SQLite max_page_count).
    // ------------------------------------------------------------------
    const pressureDir = join(root, 'pressure');
    mkdirSync(pressureDir, { recursive: true });
    pressureRuntime = createApp({
      dbPath: join(pressureDir, 'pressure.sqlite'),
      dataDir: pressureDir,
      autoStartScheduler: false,
      proactiveScanIntervalMs: 0,
      scheduleTickMs: 0,
      v7WatchdogTickMs: 0,
      scheduler: { worker: async () => ({ status: 'completed', output: 'synthetic pressure probe' }) },
    });
    const pApp = pressureRuntime.app;
    const pDb = pressureRuntime.db;
    const pApi = async (method, path, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await pApp.request(`http://localhost${path}`, init);
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, body: json, text };
    };
    const pWs = await pApi('GET', '/api/v1/workspaces');
    assert.equal(pWs.status, 200, pWs.text);
    const pProject = await pApi('POST', '/api/v1/projects', { name: 'w225 Disk Pressure Probe', workspaceId: pWs.body.workspaces[0].id });
    assert.equal(pProject.status, 201, pProject.text);
    const pProjectId = pProject.body.project.id;
    const pageCount = pDb.prepare('PRAGMA page_count').get().page_count;
    const pageSize = pDb.prepare('PRAGMA page_size').get().page_size;
    const pCount = (table) => pDb.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c;
    const pressurePromptBefore = pCount('prompt_runs');
    const pressureConversationsBefore = pCount('conversations');
    pDb.exec(`PRAGMA max_page_count = ${Number(pageCount)}`);
    let directWrite;
    try {
      pDb.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
        .run('ae_w225_disk_full_probe', 'w225.disk_full_probe', JSON.stringify({ pad: 'x'.repeat(2 * 1024 * 1024) }));
      directWrite = { threw: false };
    } catch (error) {
      directWrite = {
        threw: true,
        name: error?.name ?? null,
        code: error?.code ?? null,
        errcode: error?.errcode ?? null,
        errstr: error?.errstr ?? null,
        message: String(error?.message ?? error).slice(0, 200),
      };
    }
    assert.equal(directWrite.threw, true);
    assert.equal(directWrite.errcode, 13, 'SQLITE_FULL (13) must be the simulated disk-pressure error');
    const readUnderPressure = await pApi('GET', `/api/v1/prompts?projectId=${pProjectId}`);
    assert.equal(readUnderPressure.status, 200, 'a read must still work while SQLite refuses growth');
    const createUnderPressure = await pApi('POST', '/api/v1/prompts', {
      projectId: pProjectId, promptText: `pressure-${'x'.repeat(1024 * 1024)}`,
    });
    const pressurePromptAfter = pCount('prompt_runs');
    const pressureConversationsAfter = pCount('conversations');
    assert.equal(pressurePromptAfter, pressurePromptBefore, 'the failed write must not persist a prompt row');
    // w226 E3 fix: SQLITE_FULL is a safe JSON storage error and the
    // conversation row created by the same request is rolled back too.
    assert.equal(createUnderPressure.status, 507,
      `SQLITE_FULL must return 507 (got ${createUnderPressure.status}): ${createUnderPressure.text.slice(0, 200)}`);
    assert.equal(createUnderPressure.body?.code, 'storage/full');
    assert.equal(typeof createUnderPressure.body?.error, 'string');
    assert.match(createUnderPressure.body.error, /full/i);
    assert.equal(pressureConversationsAfter, pressureConversationsBefore,
      'the failed SQLITE_FULL prompt must roll back its conversation row (no orphan conversation)');
    pDb.exec('PRAGMA max_page_count = 1073741823');
    const createAfterRestore = await pApi('POST', '/api/v1/prompts', {
      projectId: pProjectId, promptText: 'w225 pressure recovery prompt after capacity restored',
    });
    assert.equal(createAfterRestore.status, 201, createAfterRestore.text);
    const pressureQuickCheck = pDb.prepare('PRAGMA quick_check').get().quick_check;
    assert.equal(pressureQuickCheck, 'ok');
    evidence.variants.diskPressure = {
      scope: 'Separate temp SQLite file (separate createApp); PRAGMA max_page_count = current page_count simulates a full disk for growth. No host disk was filled.',
      pageCount,
      pageSize,
      maxPageCountPerSet: pageCount,
      directInsert: directWrite,
      apiReadUnderPressureStatus: readUnderPressure.status,
      apiCreateUnderPressureStatus: createUnderPressure.status,
      apiCreateUnderPressureErrorCode: createUnderPressure.body?.code ?? null,
      apiCreateUnderPressureError: createUnderPressure.body?.error ?? null,
      apiCreateUnderPressureResponseWasJson: createUnderPressure.body !== null,
      apiCreateUnderPressureBodySnippet: createUnderPressure.text.slice(0, 120),
      promptRowsBefore: pressurePromptBefore,
      promptRowsAfterFailedCreate: pressurePromptAfter,
      orphanPromptRowsAfterFailedCreate: pressurePromptAfter - pressurePromptBefore,
      conversationsBefore: pressureConversationsBefore,
      conversationsAfterFailedCreate: pressureConversationsAfter,
      orphanConversationRowsAfterFailedCreate: pressureConversationsAfter - pressureConversationsBefore,
      observation: 'w226 E3 fix: POST /api/v1/prompts returned 507 with JSON code storage/full under SQLITE_FULL; the single prompt+conversation transaction rolled back, so zero orphan prompt or conversation rows persisted. The restored-capacity retry returned 201.',
      apiCreateAfterRestoreStatus: createAfterRestore.status,
      createAfterRestoreId: createAfterRestore.body?.id ?? null,
      quickCheckAfterRestore: pressureQuickCheck,
    };
    try { pressureRuntime.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { pressureRuntime.db.close(); } catch { /* best effort */ }
    pressureRuntime = null;

    // ------------------------------------------------------------------
    // 10. Growth assertions (bounded observation; not a proof of no leaks).
    // ------------------------------------------------------------------
    const checkpoints = Object.fromEntries(evidence.memory.checkpoints.map((snap) => [snap.label, snap]));
    const boot = checkpoints.after_createApp_boot;
    const afterScheduler = checkpoints.after_scheduler_stop;
    const afterTimeoutCleared = checkpoints.after_stop_race_timeout_cleared;
    const finalIdle = checkpoints.idle_settling_20ms_after_variants;
    for (const [name, snap] of Object.entries(checkpoints)) {
      assert.ok(snap, `memory checkpoint ${name} missing`);
    }
    assert.equal(boot.scheduler.started, false);
    assert.equal(boot.scheduler.active, 0);
    assert.equal(afterScheduler.scheduler.active, 0);
    assert.equal(afterScheduler.scheduler.timer, false);
    assert.equal(afterScheduler.scheduler.started, false);
    assert.equal(afterTimeoutCleared.scheduler.active, 0);
    assert.equal(afterTimeoutCleared.scheduler.timer, false);
    assert.equal(finalIdle.scheduler.active, 0);
    assert.equal(finalIdle.scheduler.timer, false);
    assert.ok(v7StateCheckpoints.after_scheduler_stop.watchdogRunCount >= claimLog.length - heldIds.length,
      'the V7 runtime watchdog state records every observed prompt run (growth observation)');
    assert.ok(v7StateCheckpoints.after_goal_and_duplicate_variants.watchdogRunCount <= V7_MAX_WATCHDOG_RUNS + watchdogActiveIds.length,
      'the bounded watchdog state must stay bounded through the remaining variants');
    const resourceNames = new Set([
      ...Object.keys(boot.activeResourceCounts),
      ...Object.keys(finalIdle.activeResourceCounts),
    ]);
    const resourceGrowth = {};
    for (const name of resourceNames) {
      const delta = (finalIdle.activeResourceCounts[name] ?? 0) - (boot.activeResourceCounts[name] ?? 0);
      if (delta !== 0) resourceGrowth[name] = { boot: boot.activeResourceCounts[name] ?? 0, finalIdle: finalIdle.activeResourceCounts[name] ?? 0, delta };
    }
    // The scheduler must not leave timers/handles behind. process-level active
    // resources include the test runner's own handles, so only assert there is
    // no large persistent growth (<= 4) and record the exact delta.
    assert.ok(finalIdle.activeResourceTotal <= boot.activeResourceTotal + 4,
      `unexpected persistent active-resource growth: boot=${boot.activeResourceTotal}, final=${finalIdle.activeResourceTotal} (${JSON.stringify(resourceGrowth)})`);
    evidence.growth = {
      bootCheckpoint: boot.label,
      finalCheckpoint: finalIdle.label,
      activeResourceDeltaFromBoot: resourceGrowth,
      bootActiveResourceTotal: boot.activeResourceTotal,
      finalActiveResourceTotal: finalIdle.activeResourceTotal,
      rssBytesDeltaFromBoot: finalIdle.rssBytes - boot.rssBytes,
      heapUsedBytesDeltaFromBoot: finalIdle.heapUsedBytes - boot.heapUsedBytes,
      externalBytesDeltaFromBoot: finalIdle.externalBytes - boot.externalBytes,
      forcedGcAvailable: typeof globalThis.gc === 'function',
      forcedGcCheckpoint: forcedGcSnapshot,
      nodeExecArgv: process.execArgv,
      schedulerActiveAfterStop: 0,
      schedulerTimerAfterStop: false,
      stopRaceTimeoutCleared: evidence.scheduler.stopRaceTimeout,
      v7WatchdogState: v7StateCheckpoints,
      v7WatchdogStateObservation: `v7.runtime.state.v1 watchdog.runs was ${v7StateCheckpoints.after_createApp_boot.watchdogRunCount} at boot and ${v7StateCheckpoints.after_scheduler_stop.watchdogRunCount} after ${claimLog.length} claims (state JSON ${v7StateCheckpoints.after_createApp_boot.stateJsonBytes} -> ${v7StateCheckpoints.after_scheduler_stop.stateJsonBytes} bytes; below the 200 inactive cap, so no pruning yet). After observing the still-running live lease row and adding ${WATCHDOG_TERMINAL_OBSERVATIONS} synthetic terminal observations, the cap is exercised: ${v7StateCheckpoints.after_watchdog_320_observations.watchdogRunCount} runs = ${V7_MAX_WATCHDOG_RUNS} inactive + ${watchdogActiveIds.length} active, and the persisted JSON went ${watchdogAtCapCheckpoint.stateJsonBytes} -> ${watchdogAfter.stateJsonBytes} bytes across the last ${WATCHDOG_TERMINAL_OBSERVATIONS - 200} observations (plateau, not ~2.6 KB per record). Active queued/running records (held/requeued claims + live lease) were retained; watchdogEvents stays capped at 500.`,
      peakObservedMemory: peakMemory,
      dbSizeAfterSeed: evidence.seed.dbSizeBytes,
      dbSizeAfterSchedulerStop: fileSizes(dbPath),
      observation: 'Single-run bounded observation: scheduler.active=0 and scheduler.timer=null immediately after stop; no residual stop() Timeout above the boot baseline immediately after stop() returned (w226 fix); final active resources returned to boot levels. V7 watchdog.runs is capped at 200 inactive records + active runs after 320+ terminal observations. Memory snapshots are not allocator-level leak proofs; a forced-GC checkpoint exists only when the runner was started with --expose-gc.',
      limitations: 'Process RSS/heap includes Node test runner and module state; single fixture, ~120 claims plus 320 synthetic terminal watchdog observations. Forced GC exists only when --expose-gc was passed (recorded as forcedGcAvailable). Not proof of absence of long-run leaks; no 14-day soak.',
    };

    evidence.observationsVsTargets = [
      {
        target: 'warm interaction feedback <= 200 ms p95',
        observedHere: `in-process API p95 values only (see benchmarks; e.g. prompts_queue_window_limit200 p95 = ${evidence.benchmarks.prompts_queue_window_limit200.p95Ms} ms, plus other endpoints in benchmarks).`,
        comparableToTarget: false,
        targetMetClaim: 'not_claimed',
        reason: 'No UI/browser event-to-paint measurement, no real client rendering, no network; in-process API latency is not warm interaction feedback.',
      },
      {
        target: 'cold composer usable <= 5 s p95',
        observedHere: 'not measured',
        comparableToTarget: false,
        targetMetClaim: 'not_claimed',
        reason: 'No browser cold start or composer interaction exercised.',
      },
      {
        target: 'persisted stop barrier <= 1 s of host receipt',
        observedHere: `not measured as a stop barrier; scheduler.stop() on an already-stopped/held synthetic scheduler measured ${evidence.scheduler.schedulerStopMs} ms in-process (not a UI stop request, host receipt or persisted barrier).`,
        comparableToTarget: false,
        targetMetClaim: 'not_claimed',
        reason: 'No emergency stop HTTP flow, host receipt timestamp, UI acknowledgement, network or remote cancellation latency measured.',
      },
      {
        target: 'large queues / multiple workspaces synthetic scale',
        observedHere: `seeded ${QUEUED_TOTAL} queued prompt records across 12 projects in 4 active workspaces, ${HISTORY_TOTAL} completed history messages, ${HISTORY_EVENTS_TOTAL} events, 60 workload conversations; scheduler observed ${evidence.scheduler.claimed} claims, max in-flight ${evidence.scheduler.observedMaxInFlight}, all 12 projects served fairly in the critical band.`,
        comparableToTarget: false,
        targetMetClaim: 'synthetic_exercise_only',
        reason: 'This is the E3 synthetic scale fixture requirement, not a pass/fail mark for any of the three latency targets.',
      },
      {
        target: 'baseline vs candidate same hardware/fixture (E3-02)',
        observedHere: 'single candidate-state synthetic run only',
        comparableToTarget: false,
        targetMetClaim: 'not_claimed',
        reason: 'No baseline build was run and no CPU/battery/streaming/failure-rate measurements were taken.',
      },
    ];

    // ------------------------------------------------------------------
    // 11. Before/after comparison against the kept pre-fix w225 evidence.
    // The pre-fix file is read only; it is never overwritten by this rerun.
    // ------------------------------------------------------------------
    let preFix = null;
    try { preFix = JSON.parse(readFileSync(PRE_FIX_EVIDENCE_PATH, 'utf8')); } catch { preFix = null; }
    if (preFix) {
      const preMsgs = preFix.apiContract ?? {};
      const preDisk = preFix.variants?.diskPressure ?? {};
      const preStop = preFix.scheduler?.stopRaceTimeout ?? {};
      const preWatchdog = preFix.growth?.v7WatchdogState?.after_scheduler_stop ?? {};
      const preSched = preFix.scheduler ?? {};
      const preGrowth = preFix.growth ?? {};
      const preBench = preFix.benchmarks ?? {};
      const preFinalIdle = (preFix.memory?.checkpoints ?? []).find((snap) => snap.label === 'idle_settling_20ms_after_variants') ?? null;
      const latencyKeys = [...new Set([...Object.keys(preBench), ...Object.keys(evidence.benchmarks)])];
      const latency = {};
      for (const key of latencyKeys) {
        const before = preBench[key] ?? {};
        const after = evidence.benchmarks[key] ?? {};
        latency[key] = {
          p50MsBefore: before.p50Ms ?? null,
          p50MsAfter: after.p50Ms ?? null,
          p95MsBefore: before.p95Ms ?? null,
          p95MsAfter: after.p95Ms ?? null,
          maxMsBefore: before.maxMs ?? null,
          maxMsAfter: after.maxMs ?? null,
          meanResponseBytesBefore: before.meanResponseBytes ?? null,
          meanResponseBytesAfter: after.meanResponseBytes ?? null,
        };
      }
      const beforeFairness = preSched.fairness ?? {};
      const afterFairness = evidence.scheduler.fairness;
      evidence.preFixComparison = {
        available: true,
        preFixEvidence: PRE_FIX_EVIDENCE_LABEL,
        preFixFinishedAt: preFix.finishedAt ?? null,
        rerunFinishedAt: new Date().toISOString(),
        preFixHost: preFix.host ?? null,
        rerunHost: evidence.host,
        caveat: 'Before/after are single-run observations on the same host model/Node. Timings and memory vary run to run; this is not a controlled A/B benchmark and establishes no V7 latency target or 14-day qualification.',
        fixedFindings: {
          conversationDeepPagination: {
            before: {
              reachableMessagesBeyond500: 0,
              hotConversationMessageCount: preMsgs.hotConversationMessageCount ?? null,
              messagesLimit500Returned: preMsgs.messagesLimit500Returned ?? null,
              note: preMsgs.note ?? null,
            },
            after: {
              hotConversationMessageCount: hotConversationDbCount,
              offsetWalkRows: offsetWalkIds.length,
              offsetWalkUniqueRows: new Set(offsetWalkIds).size,
              cursorWalkRows: cursorWalkIds.length,
              cursorWalkUniqueRows: new Set(cursorWalkIds).size,
              pagesPerWalk: offsetWalkPages,
              beyondFirst500RowsRead: offsetWalkIds.length - 500,
              secondPageRows: secondPageIds.length,
              matchesDbOrder: JSON.stringify(offsetWalkIds) === JSON.stringify(expectedHotMessageIds),
              cursorMatchesOffset: JSON.stringify(cursorWalkIds) === JSON.stringify(offsetWalkIds),
            },
            changed: true,
          },
          sqliteFullPromptPost: {
            before: {
              status: preDisk.apiCreateUnderPressureStatus ?? null,
              errorCode: null,
              conversationsBefore: preDisk.conversationsBefore ?? null,
              conversationsAfterFailedCreate: preDisk.conversationsAfterFailedCreate ?? null,
              promptRowsBefore: preDisk.promptRowsBefore ?? null,
              promptRowsAfterFailedCreate: preDisk.promptRowsAfterFailedCreate ?? null,
              bodySnippet: preDisk.apiCreateUnderPressureBodySnippet ?? null,
            },
            after: {
              status: createUnderPressure.status,
              errorCode: createUnderPressure.body?.code ?? null,
              conversationsBefore: pressureConversationsBefore,
              conversationsAfterFailedCreate: pressureConversationsAfter,
              promptRowsBefore: pressurePromptBefore,
              promptRowsAfterFailedCreate: pressurePromptAfter,
              orphanConversations: pressureConversationsAfter - pressureConversationsBefore,
              orphanPrompts: pressurePromptAfter - pressurePromptBefore,
            },
            changed: true,
          },
          watchdogRunsRetention: {
            before: {
              retentionCapInactiveRuns: null,
              runsAfterSchedulerStop: preWatchdog.watchdogRunCount ?? null,
              stateJsonBytesAfterSchedulerStop: preWatchdog.stateJsonBytes ?? null,
              note: 'No pruning/retention cap for watchdog.runs was found in the w225 slice; 122 claimed runs retained ~318.6 KB.',
            },
            after: {
              retentionCapInactiveRuns: V7_MAX_WATCHDOG_RUNS,
              runsAfterSchedulerStop: v7StateCheckpoints.after_scheduler_stop.watchdogRunCount,
              stateJsonBytesAfterSchedulerStop: v7StateCheckpoints.after_scheduler_stop.stateJsonBytes,
              runsBeforePlateau: watchdogBefore.watchdogRunCount,
              runsAtCapCheckpoint: watchdogAtCapCheckpoint.watchdogRunCount,
              stateJsonBytesAtCapCheckpoint: watchdogAtCapCheckpoint.stateJsonBytes,
              runsAfter320TerminalObservations: watchdogAfter.watchdogRunCount,
              stateJsonBytesAfter320TerminalObservations: watchdogAfter.stateJsonBytes,
              activeRunsRetained: watchdogActiveIds.every((id) => persistedWatchdogRunIds.includes(id)),
              activeRunCount: watchdogActiveIds.length,
              inactiveSyntheticRunsRetained: persistedWatchdogRunIds.filter((id) => id.startsWith('run_w235_terminal_')).length,
              oldestTerminalEvicted: !persistedWatchdogRunIds.includes('run_w235_terminal_000'),
            },
            changed: true,
          },
          schedulerStopTimer: {
            before: {
              residualTimeoutCountRightAfterStop: preStop.residualTimeoutCountRightAfterStop ?? null,
              bootTimeoutCount: preStop.bootTimeoutCount ?? null,
              clearedAfterMs: preStop.clearedAfterMs ?? null,
            },
            after: {
              residualTimeoutCountRightAfterStop: timeoutsRightAfterStop,
              bootTimeoutCount,
              clearedAfterMs: stopTimeoutClearWaitMs,
            },
            changed: true,
          },
        },
        reobservedUnchanged: {
          scheduler: {
            claimedBefore: preSched.claimed ?? null,
            claimedAfter: evidence.scheduler.claimed,
            completedByWorkerBefore: preSched.completedByWorker ?? null,
            completedByWorkerAfter: evidence.scheduler.completedByWorker,
            requeuedByShutdownBefore: preSched.requeuedByShutdown ?? null,
            requeuedByShutdownAfter: evidence.scheduler.requeuedByShutdown,
            observedMaxInFlightBefore: preSched.observedMaxInFlight ?? null,
            observedMaxInFlightAfter: evidence.scheduler.observedMaxInFlight,
            observedMaxPerProjectInFlightBefore: preSched.observedMaxPerProjectInFlight ?? null,
            observedMaxPerProjectInFlightAfter: evidence.scheduler.observedMaxPerProjectInFlight,
            minRegularClaimsPerProjectBefore: beforeFairness.minRegularClaimsPerProject ?? null,
            minRegularClaimsPerProjectAfter: afterFairness.minRegularClaimsPerProject,
            maxRegularClaimsPerProjectBefore: beforeFairness.maxRegularClaimsPerProject ?? null,
            maxRegularClaimsPerProjectAfter: afterFairness.maxRegularClaimsPerProject,
            projectsClaimedBefore: beforeFairness.projectsClaimed ?? null,
            projectsClaimedAfter: afterFairness.projectsClaimed,
            schedulerStopMsBefore: preSched.schedulerStopMs ?? null,
            schedulerStopMsAfter: evidence.scheduler.schedulerStopMs,
            schedulerStartToHoldEngagedMsBefore: preSched.schedulerStartToHoldEngagedMs ?? null,
            schedulerStartToHoldEngagedMsAfter: evidence.scheduler.schedulerStartToHoldEngagedMs,
          },
          memory: {
            forcedGcAvailableBefore: preGrowth.forcedGcAvailable ?? null,
            forcedGcAvailableAfter: evidence.growth.forcedGcAvailable,
            forcedGcHeapUsedBytesBefore: preGrowth.forcedGcCheckpoint?.heapUsedBytes ?? null,
            forcedGcHeapUsedBytesAfter: forcedGcSnapshot?.heapUsedBytes ?? null,
            forcedGcRssBytesBefore: preGrowth.forcedGcCheckpoint?.rssBytes ?? null,
            forcedGcRssBytesAfter: forcedGcSnapshot?.rssBytes ?? null,
            finalIdleRssBytesBefore: preFinalIdle?.rssBytes ?? null,
            finalIdleRssBytesAfter: finalIdle.rssBytes,
            finalIdleHeapUsedBytesBefore: preFinalIdle?.heapUsedBytes ?? null,
            finalIdleHeapUsedBytesAfter: finalIdle.heapUsedBytes,
            finalIdleActiveResourceTotalBefore: preFinalIdle?.activeResourceTotal ?? null,
            finalIdleActiveResourceTotalAfter: finalIdle.activeResourceTotal,
          },
          durationMsBefore: preFix.durationMs ?? null,
          durationMsAfter: Date.now() - startedAtWall,
        },
        latencySamplesMs: latency,
      };
    } else {
      evidence.preFixComparison = {
        available: false,
        preFixEvidence: PRE_FIX_EVIDENCE_LABEL,
        note: 'The pre-fix evidence file could not be read; before values are unavailable in this run.',
      };
    }
    evidence.finishedAt = new Date().toISOString();
    evidence.durationMs = Date.now() - startedAtWall;
    evidence.ok = true;
  } catch (error) {
    evidence.error = {
      name: error?.name ?? 'Error',
      message: String(error?.message ?? error).slice(0, 4000),
      code: error?.code ?? null,
      stack: String(error?.stack ?? '').split('\n').slice(0, 8).join('\n'),
    };
    evidence.ok = false;
    evidence.finishedAt = new Date().toISOString();
    evidence.durationMs = Date.now() - startedAtWall;
    throw error;
  } finally {
    try {
      if (runtime?.scheduler && (runtime.scheduler.started || runtime.scheduler.active?.size)) {
        await runtime.scheduler.stop({ timeoutMs: 500 });
      }
    } catch { /* already stopped */ }
    try { runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { runtime?.db?.close(); } catch { /* already closed */ }
    try { pressureRuntime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { pressureRuntime?.db?.close(); } catch { /* already closed */ }
    try { if (root) rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
    evidence.cleanup = {
      tempRootRemoved: root ? !existsSync(root) : null,
      schedulerStopped: true,
      dbClosed: true,
    };
    for (const [key, value] of savedEnv.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (!evidence.finishedAt) evidence.finishedAt = new Date().toISOString();
    try {
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
    } catch (writeError) {
      if (!evidence.error) evidence.error = { name: 'EvidenceWriteError', message: String(writeError?.message ?? writeError) };
    }
  }
});
