// W870 — P0 local-model inventory & bounded qualification (Round 249, tree tree-5b69afa374319480).
//
// Inference-free unit tests for the new r249 harness. No Ollama request, no model load,
// no SSH and no application code is touched here: only pure oracles/guards and parsers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MODEL_PROFILES,
  SUITE,
  W795_TASK_IDS,
  R249_EXTENSION_TASK_IDS,
  runHarnessSelfTest,
  evaluatePreflight,
  evaluateMidRunFloor,
  evaluateArabicMixedExtraction,
  summarizeTasks,
  profileFor,
  slugFor,
} from '../../../scripts/local/qualify-local-models-r249.mjs';
import { EXPECTED_DIGESTS, parseDeviceBRaw, deviceBRemoteCommand, SCHEMA as INVENTORY_SCHEMA } from '../../../scripts/local/local-model-inventory-r249.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'reports', 'evidence', 'local-model-qualification-r249');

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const goodHeavySnapshot = {
  ollamaReachable: true,
  modelInstalled: true,
  modelDigest: MODEL_PROFILES['gpt-oss:20b'].digest,
  ollamaPsEmpty: true,
  loadedModels: [],
  loadPerCore: 0.5,
  cpuIdlePercent: 40,
  availableMemoryGiB: 25,
  memoryPressureFreePercent: 60,
  thermalWarningRecorded: false,
  swapUsedFraction: 0.92,
  swapUsedBytes: 4700 * MIB,
};

test('inventory digests are pinned for all four installed models and profiles match them', () => {
  assert.deepEqual(Object.keys(EXPECTED_DIGESTS).sort(), ['gpt-oss:20b', 'qwen2.5-coder:7b', 'qwen2.5:0.5b', 'qwen3-coder:30b'].sort());
  for (const [name, digest] of Object.entries(EXPECTED_DIGESTS)) {
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(MODEL_PROFILES[name].digest, digest, `${name} profile digest must equal the pinned inventory digest`);
  }
  assert.equal(profileFor('gpt-oss:20b').think, 'low');
  assert.equal(profileFor('qwen2.5-coder:7b').think, null);
  assert.equal(slugFor('gpt-oss:20b'), 'gpt-oss-20b');
  assert.equal(slugFor('qwen2.5:0.5b'), 'qwen2-5-0-5b');
});

test('suite is the 10 w795-comparable tasks plus exactly one r249 Arabic/mixed extension', () => {
  assert.equal(W795_TASK_IDS.length, 10);
  assert.deepEqual(R249_EXTENSION_TASK_IDS, ['ar-mixed-extraction']);
  assert.equal(SUITE.length, 11);
  assert.deepEqual(SUITE.slice(0, 10).map((t) => t.id), W795_TASK_IDS);
  assert.equal(SUITE[10].id, 'ar-mixed-extraction');
});

test('every oracle passes its gold fixture and rejects its bad fixture; guard logic self-test passes', () => {
  const st = runHarnessSelfTest();
  assert.equal(st.ok, true, JSON.stringify({ failedGuard: st.guardTests.filter((g) => !g.pass), arabic: st.arabicRows }));
  assert.equal(st.w795.ok, true);
  assert.equal(st.guardTests.length, 17);
  assert.ok(st.guardTests.every((g) => g.pass));
  assert.ok(st.arabicRows.every((r) => r.goldVerdict === 'pass' && r.goldPassed === r.goldTotal && r.badRejected));
  assert.ok(st.promptBudgets.every((p) => p.fitsNumCtx4096));
});

test('Arabic/mixed task: valid exact JSON accepted; format-only or wrong values rejected', () => {
  const gold = {
    severity: 'medium', module: 'reports-sync', error_code: 'E_SYNC_409', requires_restart: false,
    arabic_summary: 'عند فتح شاشة التقارير تظهر رسالة الخطأ E_SYNC_409.',
  };
  const ok = evaluateArabicMixedExtraction({ finalText: JSON.stringify(gold) });
  assert.equal(ok.verdict, 'pass');
  assert.equal(ok.score.passed, 8);

  // Format-only: exact keys + valid JSON, but wrong severity and English summary -> never accepted.
  const formatOnly = evaluateArabicMixedExtraction({ finalText: JSON.stringify({
    severity: 'high', module: 'reports-sync', error_code: 'E_SYNC_409', requires_restart: false,
    arabic_summary: 'Opening the reports screen shows error E_SYNC_409 after retry.',
  }) });
  assert.notEqual(formatOnly.verdict, 'pass');
  assert.ok(formatOnly.checks.filter((c) => !c.passed).length >= 3);

  // Extra key must fail keys_exact even when all values are right.
  const extraKey = evaluateArabicMixedExtraction({ finalText: JSON.stringify({ ...gold, confidence: 0.9 }) });
  assert.equal(extraKey.verdict, 'partial');
  assert.ok(extraKey.checks.find((c) => c.name === 'keys_exact' && !c.passed));

  // Verbatim copy of the whole message as summary must be rejected by the short-Arabic check.
  const verbatim = evaluateArabicMixedExtraction({ finalText: JSON.stringify({
    ...gold,
    arabic_summary: 'عند فتح شاشة التقارير تظهر رسالة الخطأ E_SYNC_409 بعد إعادة المحاولة. الوحدة reports-sync. المشكلة متوسطة الأهمية ولا نحتاج إلى إعادة تشغيل التطبيق. المستخدم يرى البيانات القديمة.',
  }) });
  assert.notEqual(verbatim.verdict, 'pass');
  assert.ok(verbatim.checks.find((c) => c.name === 'arabic_summary_is_short_arabic' && !c.passed));

  // Prose around the JSON is tolerated only if the JSON itself is complete and exact (same leniency as w795).
  const prose = evaluateArabicMixedExtraction({ finalText: `Here is the JSON:\n${JSON.stringify(gold)}\nDone.` });
  assert.equal(prose.verdict, 'pass');

  // Truncated / non-JSON output must fail cleanly, never throw.
  const truncated = evaluateArabicMixedExtraction({ finalText: '{"severity":"medium","module":"reports-sy' });
  assert.equal(truncated.verdict, 'fail');
  assert.equal(truncated.score.passed, 0);
  assert.equal(evaluateArabicMixedExtraction({ finalText: '' }).verdict, 'fail');
});

const goodQwen3Snapshot = {
  ollamaReachable: true, modelInstalled: true, modelDigest: MODEL_PROFILES['qwen3-coder:30b'].digest, ollamaPsEmpty: true,
  loadedModels: [], loadPerCore: 0.3, cpuIdlePercent: 60, availableMemoryGiB: 34, memoryPressureFreePercent: 60,
  thermalWarningRecorded: false, swapUsedFraction: 0.5, swapUsedBytes: 2500 * MIB,
};

test('heavy-model preflight guard: admits only when memory headroom, load, idle, pressure, swap and /api/ps all pass', () => {
  assert.equal(evaluatePreflight(goodHeavySnapshot, 'gpt-oss:20b').blocked, false);

  const blockedBy = (overrides, code, model = 'gpt-oss:20b') => {
    const r = evaluatePreflight({ ...(model === 'gpt-oss:20b' ? goodHeavySnapshot : goodQwen3Snapshot), ...overrides }, model);
    assert.equal(r.blocked, true, `expected blocked for ${code}`);
    assert.ok(r.reasons.some((x) => x.code === code), `expected reason ${code}, got ${r.reasons.map((x) => x.code)}`);
  };
  blockedBy({ availableMemoryGiB: 22.0 }, 'available_memory_low');
  blockedBy({ loadPerCore: 0.9 }, 'load_per_core');
  blockedBy({ cpuIdlePercent: 10 }, 'cpu_idle_low');
  blockedBy({ ollamaPsEmpty: false, loadedModels: ['qwen3-coder:30b'] }, 'model_already_loaded');
  blockedBy({ modelDigest: 'f'.repeat(64) }, 'model_digest_mismatch');
  blockedBy({ modelInstalled: false }, 'model_not_installed');
  blockedBy({ memoryPressureFreePercent: 20 }, 'memory_pressure_free_low');
  blockedBy({ swapUsedFraction: 0.99 }, 'swap_used_high');
  blockedBy({ thermalWarningRecorded: true }, 'thermal_warning');
  blockedBy({ ollamaReachable: false }, 'ollama_unreachable');

  // 30B candidate needs 29.3 GiB available + swap <= 0.90 + load/core <= 0.60: a 25 GiB host snapshot blocks it.
  const qwen3 = evaluatePreflight({ modelDigest: MODEL_PROFILES['qwen3-coder:30b'].digest, modelInstalled: true, ollamaReachable: true, ollamaPsEmpty: true, loadedModels: [], loadPerCore: 0.45, cpuIdlePercent: 60, availableMemoryGiB: 25.5, memoryPressureFreePercent: 70, thermalWarningRecorded: false, swapUsedFraction: 0.80 }, 'qwen3-coder:30b');
  assert.equal(qwen3.blocked, true);
  assert.ok(qwen3.reasons.some((r) => r.code === 'available_memory_low'));
});

test('mid-run safety floor: stops on memory floor, pressure, load, thermal, swap growth or still-loaded model', () => {
  const baseline = { swapUsedBytes: 4700 * MIB };
  assert.equal(evaluateMidRunFloor({ ...goodHeavySnapshot, swapUsedBytes: 4900 * MIB }, 'gpt-oss:20b', baseline).blocked, false);

  const floorBlockedBy = (overrides, code) => {
    const r = evaluateMidRunFloor({ ...goodHeavySnapshot, ...overrides }, 'gpt-oss:20b', baseline);
    assert.ok(r.reasons.some((x) => x.code === code), `expected ${code}, got ${r.reasons.map((x) => x.code)}`);
  };
  floorBlockedBy({ availableMemoryGiB: 18.0 }, 'available_memory_low_during_run');
  floorBlockedBy({ memoryPressureFreePercent: 15 }, 'memory_pressure_free_low_during_run');
  floorBlockedBy({ loadPerCore: 1.1 }, 'load_per_core_during_run');
  floorBlockedBy({ thermalWarningRecorded: true }, 'thermal_warning');
  floorBlockedBy({ swapUsedBytes: 4700 * MIB + 513 * MIB }, 'swap_growth');
  floorBlockedBy({ ollamaPsEmpty: false, loadedModels: ['gpt-oss:20b'] }, 'model_still_loaded');
  floorBlockedBy({ ollamaReachable: false }, 'ollama_unreachable');
});

test('summarizeTasks counts only strict pass verdicts and separates w795-comparable from r249 extension', () => {
  const task = (id, verdict, passed, total, extension = false, executed = true) => ({ id, type: id, extension, executed, verdict, score: { passed, total, ratio: total ? passed / total : 0 } });
  const records = [
    task('repo-understanding', 'pass', 8, 8),
    task('documentation', 'partial', 6, 7),
    task('tool-calling', 'fail', 1, 5),
    task('debugging', 'timeout', 0, 4),
    task('context-compression', 'error', 0, 9),
    task('ar-mixed-extraction', 'pass', 8, 8, true),
    task('independent-review', 'not_run_resource_guard_midrun', 0, 4, false, false),
  ];
  const s = summarizeTasks(records);
  assert.equal(s.tasksPlanned, 7);
  assert.equal(s.tasksExecuted, 6);
  assert.equal(s.pass, 2);
  assert.equal(s.partial, 1);
  assert.equal(s.fail, 1);
  assert.equal(s.timeout, 1);
  assert.equal(s.error, 1);
  assert.equal(s.not_run, 1);
  assert.equal(s.strictTaskPass.passed, 2);
  assert.equal(s.strictTaskPass.total, 7);
  assert.equal(s.w795Comparable.planned, 6);
  assert.equal(s.w795Comparable.pass, 1);
  assert.equal(s.w795Comparable.not_run, 1);
  assert.equal(s.r249Extensions.planned, 1);
  assert.equal(s.r249Extensions.pass, 1);
  assert.equal(s.checksPassed, 23);
  assert.equal(s.checksTotal, 45);
  assert.equal(s.passRateOfExecuted, Math.round((2 / 6) * 1000) / 1000);
});

test('device B raw parser verifies manifest digests/blob hashes and derives no false facts', () => {
  const digestModel = EXPECTED_DIGESTS['qwen2.5:0.5b'];
  const layerDigest = 'c5396e06af294bd101b30dce59131a76d2b773e76950acc870eda801d3ab0515';
  const manifest = JSON.stringify({ schemaVersion: 2, layers: [
    { mediaType: 'application/vnd.ollama.image.model', digest: `sha256:${layerDigest}`, size: 397807936 },
    { mediaType: 'application/vnd.ollama.image.template', digest: 'sha256:' + 'b'.repeat(64), size: 10 },
  ] });
  const raw = [
    '== hostname ==', 'test-b',
    '== uname ==', 'Darwin test-b 25.5.0 x86_64',
    '== sw_vers ==', 'ProductName: macOS', 'ProductVersion: 26.5.2',
    '== cpu ==', '17179869184', '12', 'Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz',
    '== load ==', '{ 1.20 1.50 1.80 }',
    '== uptime ==', 'up 1 day',
    '== swap ==', 'total = 2048.00M  used = 1024.00M  free = 1024.00M  (encrypted)',
    '== pressure ==', 'System-wide memory free percentage: 70%',
    '== vm_stat ==', 'Mach Virtual Memory Statistics: (page size of 4096 bytes)', 'Pages free: 1000.', 'Pages active: 100.', 'Pages inactive: 2000.', 'Pages speculative: 500.', 'Pages purgeable: 100.', 'Pages wired down: 10.', 'Pages occupied by compressor: 50.',
    '== therm ==', 'Note: No thermal warning level has been recorded',
    '== model manifest ==', manifest,
    '== model blobs sha256 ==', `${layerDigest}  sha256-${layerDigest}`, `${'b'.repeat(64)}  sha256-${'b'.repeat(64)}`, `${digestModel}  sha256-${digestModel}`,
    '== model tree ==', '/Users/shall/vanthor/ai/ollama-models/blobs/sha256-' + layerDigest,
    '== metadata head ==', '{"partial":',
    '== sizes ==', '388528\t/Users/shall/vanthor/ai/ollama-models',
    '== default ollama store ==', 'ls: /Users/shall/.ollama: No such file or directory',
    '== ollama procs ==',
    '== listeners 11434/11500 ==',
    '== end ==',
  ].join('\n');
  const b = parseDeviceBRaw(raw);
  assert.equal(b.host, 'test-b');
  assert.equal(b.arch, 'x64');
  assert.equal(b.logicalCpus, 12);
  assert.equal(b.totalMemoryGiB, 16);
  assert.equal(b.cpuModel, 'Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz');
  assert.equal(b.loadPerCore, 0.1);
  assert.equal(b.snapshot.availableMemoryGiB, Math.round(((1000 + 2000 + 500 + 100) * 4096) / GIB * 100) / 100);
  assert.equal(b.snapshot.memoryPressureFreePercent, 70);
  assert.equal(b.snapshot.swap.usedBytes, 1024 * MIB);
  assert.equal(b.ollama.serverRunning, false);
  assert.equal(b.ollama.defaultHomeStoreExists, false);
  assert.equal(b.models.length, 1);
  assert.equal(b.models[0].name, 'qwen2.5:0.5b');
  assert.equal(b.models[0].manifestDigestMatchesExpected, true);
  assert.equal(b.models[0].allLayersVerifiedBySha256, true);
  assert.equal(b.models[0].layerCount, 2);

  // A server process or a listener must be surfaced as running.
  const running = parseDeviceBRaw(raw.replace('== ollama procs ==', '== ollama procs ==\n123 1 01:00 1000 0.0 /tmp/ollama'));
  assert.equal(running.ollama.serverRunning, true);

  // A mismatched blob hash (the file on B hashes differently from the manifest digest) must fail verification.
  const badHash = parseDeviceBRaw(raw.replace(`${layerDigest}  sha256-${layerDigest}`, `${'c'.repeat(64)}  sha256-${layerDigest}`));
  assert.equal(badHash.models[0].allLayersVerifiedBySha256, false);

  // The remote command is read-only: no pull/run/serve/start/restart/rm/download tokens.
  const cmd = deviceBRemoteCommand();
  assert.doesNotMatch(cmd, /\b(ollama\s+(pull|run|serve|start|stop|rm|cp)|curl|wget|kill|shutdown|reboot)\b/);
  assert.equal(INVENTORY_SCHEMA, 'shall.local-model-inventory-r249.v1');
});

test('committed evidence (when present) is internally consistent with the run summary', () => {
  let summary;
  try {
    summary = JSON.parse(readFileSync(path.join(EVIDENCE_DIR, 'run-summary.json'), 'utf8'));
  } catch {
    return; // evidence is produced after the harness; the test does not invent it
  }
  assert.equal(summary.schema, 'shall.local-model-qualification-summary-r249.v1');
  for (const m of summary.models) {
    const run = JSON.parse(readFileSync(path.join(EVIDENCE_DIR, m.runFile), 'utf8'));
    assert.equal(run.model, m.model);
    assert.equal(run.status, m.status);
    assert.equal(run.summary.pass, m.summary.pass);
    assert.equal(run.summary.tasksExecuted, m.summary.tasksExecuted);
    assert.equal(run.verdict.code, m.verdictCode);
    if (run.status === 'resource_guard_blocked') {
      assert.equal(run.summary.tasksExecuted, 0);
      assert.equal(run.tasks.every((t) => t.executed === false && t.verdict === 'not_run_resource_guard'), true);
      assert.ok(run.resourceGuard.initialEvaluation.reasons.length > 0);
      assert.equal(run.resourceGuard.preflight.ollamaPsEmpty, true);
      continue;
    }
    for (const t of run.tasks) {
      if (!t.executed) continue;
      // No invalid/partial/format-only output may be counted as accepted.
      if (t.verdict === 'pass') {
        assert.equal(t.score.passed, t.score.total, `${m.model}/${t.id} pass must have all checks passed`);
        assert.ok(t.checks.every((c) => c.passed));
      } else {
        assert.ok(t.checks.some((c) => !c.passed), `${m.model}/${t.id} non-pass must have a failed check`);
      }
    }
    assert.equal(run.resourceGuard.finalUnload.empty, true, `${m.model} must unload its own model and leave /api/ps empty`);
  }
});
