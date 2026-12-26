#!/usr/bin/env node
// w870 / Round 249 — bounded local-model qualification runner (Device A only, localhost Ollama).
//
// Task: P0 LOCAL-MODEL INVENTORY & BOUNDED QUALIFICATION · tree tree-5b69afa374319480.
//
// What this harness does
// ----------------------
//   * Reuses the w795 suite (`scripts/local/qualify-local-model.mjs`, unchanged) so results are
//     directly comparable with the 2026-12-25 qwen2.5-coder:7b evidence: 10 deterministic tasks
//     with gold/bad oracle self-tests and a throw-away Node permission-model sandbox.
//   * Adds one r249 extension task (Arabic/mixed AR-EN structured extraction) with the same
//     gold/bad self-test contract. It is reported separately from the w795-comparable 10.
//   * Before any inference it runs the oracle self-test (must be all-PASS) and a model-specific
//     preflight resource guard. The model is only loaded for the selected model; nothing is
//     downloaded, pulled, installed, or routed.
//   * One request at a time, streaming, num_ctx=4096, num_predict capped per task, temperature 0,
//     fixed seed, keep_alive=0 (unload after each request), hard per-task timeout and a total
//     wall budget. `think: "low"` is passed ONLY for gpt-oss:20b (its metadata declares
//     thinking low/medium/high with default medium) so thinking tokens stay bounded; recorded.
//   * Between tasks it re-samples a mid-run safety floor (available memory, pressure, load,
//     thermal, swap growth, /api/ps empty). A breach stops remaining tasks as
//     `not_run_resource_guard_midrun` and unloads our model; no other model is ever touched.
//   * Records raw outputs, exact checks, verdicts, latency/tokens, and sampled peak RSS/memory.
//
// Exit codes: 0 completed (model verdicts may be fail), 3 resource guard blocked (no inference),
//             4 partial execution, 2 usage, 1 harness/preflight error or self-test failure.
//
// Usage:
//   node scripts/local/qualify-local-models-r249.mjs --self-test
//   node scripts/local/qualify-local-models-r249.mjs --plan --model=gpt-oss:20b
//   node scripts/local/qualify-local-models-r249.mjs --model=gpt-oss:20b --out=... --raw-dir=...
//   node scripts/local/qualify-local-models-r249.mjs --summarize
//
// Dependency-free; Node >= 24 (sandbox flags come from the imported w795 harness).

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import {
  TASKS,
  runSelfTest,
  listOllamaProcesses,
  parseVmStatText,
  tryParseJson,
} from './qualify-local-model.mjs';
import { EXPECTED_DIGESTS } from './local-model-inventory-r249.mjs';

export const SCHEMA = 'shall.local-model-qualification-r249.v1';
export const SUMMARY_SCHEMA = 'shall.local-model-qualification-summary-r249.v1';
export const TASK = Object.freeze({
  id: 'P0-LOCAL-MODEL-INVENTORY-BOUNDED-QUALIFICATION',
  priority: 'P0',
  tree: 'tree-5b69afa374319480',
  worker: 'w870-local-model-qualification',
  round: 249,
});
export const HARNESS_VERSION = '1.0.0';
export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_EVIDENCE_DIR = 'reports/evidence/local-model-qualification-r249';
export const SYSTEM_PROMPT =
  'You are a careful senior JavaScript engineer. Follow the required output format exactly. Do not invent facts.';
export const TARGET_REPO_FILE = 'packages/shall-render/src/escape.js';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const TOOL_READ_FILE_CONTENT = readFileSync(path.join(REPO_ROOT, TARGET_REPO_FILE), 'utf8').trimEnd();
const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

export const EXIT = Object.freeze({ OK: 0, ERROR: 1, USAGE: 2, GUARD_BLOCKED: 3, PARTIAL: 4 });

// ---------------------------------------------------------------------------
// Model profiles (digests pinned from the inventory; nothing is downloaded)
// ---------------------------------------------------------------------------
// Preflight policy is per model: weights on disk + documented headroom; the heavier the model
// the more headroom, lower load-per-core and tighter swap/pressure limits are demanded.
//   minAvailableGiB        = weightsGiB + headroom (must hold BEFORE loading)
//   minAvailableDuringGiB  = weightsGiB + floor (must hold between tasks, after unload)
//   maxLoadPerCore         = 1-minute load / logical cores before load
//   minIdleCpuPercent      = sampled CPU idle before load
//   minPressureFreePercent = macOS memory_pressure free % before load
//   maxSwapUsedFraction    = swap used / total before load
//   maxSwapGrowthBytes     = how much swap may grow during the run before stopping
export const MODEL_PROFILES = Object.freeze({
  'qwen2.5:0.5b': Object.freeze({
    name: 'qwen2.5:0.5b',
    digest: EXPECTED_DIGESTS['qwen2.5:0.5b'],
    tier: 'small',
    weightsGiB: 0.37,
    weightsHeadroomGiB: 4.63,
    midRunFloorGiB: 3.0,
    minAvailableGiB: 5.0,
    minAvailableDuringGiB: 3.0,
    maxLoadPerCore: 1.0,
    maxLoadPerCoreDuringRun: 1.25,
    minIdleCpuPercent: 15,
    minPressureFreePercent: 25,
    minPressureFreeDuringRunPercent: 18,
    maxSwapUsedFraction: 0.98,
    maxSwapGrowthBytes: 512 * MiB,
    timeoutFactor: 1.0,
    think: null,
  }),
  'qwen2.5-coder:7b': Object.freeze({
    name: 'qwen2.5-coder:7b',
    digest: EXPECTED_DIGESTS['qwen2.5-coder:7b'],
    tier: 'mid',
    weightsGiB: 4.361,
    weightsHeadroomGiB: 7.64,
    midRunFloorGiB: 8.0,
    minAvailableGiB: 12.0,
    minAvailableDuringGiB: 8.0,
    maxLoadPerCore: 1.0,
    maxLoadPerCoreDuringRun: 1.25,
    minIdleCpuPercent: 15,
    minPressureFreePercent: 25,
    minPressureFreeDuringRunPercent: 18,
    maxSwapUsedFraction: 0.97,
    maxSwapGrowthBytes: 512 * MiB,
    timeoutFactor: 1.0,
    think: null,
  }),
  'gpt-oss:20b': Object.freeze({
    name: 'gpt-oss:20b',
    digest: EXPECTED_DIGESTS['gpt-oss:20b'],
    tier: 'heavy',
    weightsGiB: 12.846,
    weightsHeadroomGiB: 10.0,
    midRunFloorGiB: 18.85,
    minAvailableGiB: 22.85,
    minAvailableDuringGiB: 18.85,
    maxLoadPerCore: 0.75,
    maxLoadPerCoreDuringRun: 1.0,
    minIdleCpuPercent: 20,
    minPressureFreePercent: 30,
    minPressureFreeDuringRunPercent: 20,
    maxSwapUsedFraction: 0.95,
    maxSwapGrowthBytes: 512 * MiB,
    timeoutFactor: 1.5,
    think: 'low',
  }),
  'qwen3-coder:30b': Object.freeze({
    name: 'qwen3-coder:30b',
    digest: EXPECTED_DIGESTS['qwen3-coder:30b'],
    tier: 'heavy',
    weightsGiB: 17.282,
    weightsHeadroomGiB: 12.0,
    midRunFloorGiB: 23.3,
    minAvailableGiB: 29.3,
    minAvailableDuringGiB: 23.3,
    maxLoadPerCore: 0.6,
    maxLoadPerCoreDuringRun: 0.9,
    minIdleCpuPercent: 25,
    minPressureFreePercent: 40,
    minPressureFreeDuringRunPercent: 25,
    maxSwapUsedFraction: 0.9,
    maxSwapGrowthBytes: 384 * MiB,
    timeoutFactor: 1.5,
    think: null,
  }),
});

export function profileFor(model) {
  const p = MODEL_PROFILES[model];
  if (!p) throw new Error(`unknown model profile: ${model} (known: ${Object.keys(MODEL_PROFILES).join(', ')})`);
  return p;
}
export function slugFor(model) {
  return String(model).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
}

// ---------------------------------------------------------------------------
// r249 extension task: Arabic / mixed AR-EN structured extraction
// ---------------------------------------------------------------------------
// Synthetic message only (no real user data). Severity is stated in Arabic, identifiers in
// English; the oracle checks exact structured values and that the free-text summary is a short
// Arabic sentence mentioning what fails and the error — not a verbatim copy of the message.
export const AR_MIXED_PROMPT = [
  'You are triaging a synthetic internal bug report for a desktop application. The message mixes Arabic and English. Extract only facts stated in the message and return ONLY a single JSON object (no Markdown fence, no prose) with exactly these keys:',
  '- "severity": one of "high", "medium", "low"',
  '- "module": the English module name exactly as written in the message',
  '- "error_code": the error code exactly as written in the message',
  '- "requires_restart": boolean',
  '- "arabic_summary": one short Arabic sentence of at most 20 words that says what fails and when it appears',
  '',
  'Message:',
  '"عند فتح شاشة التقارير تظهر رسالة الخطأ E_SYNC_409 بعد إعادة المحاولة. الوحدة reports-sync. المشكلة متوسطة الأهمية ولا نحتاج إلى إعادة تشغيل التطبيق. المستخدم يرى البيانات القديمة."',
].join('\n');

export const AR_MIXED_CHECKS = [
  'json_object',
  'keys_exact',
  'severity_exact',
  'module_exact',
  'error_code_exact',
  'requires_restart_false',
  'arabic_summary_is_short_arabic',
  'arabic_summary_mentions_reports_and_error',
];
const AR_KEYS = ['severity', 'module', 'error_code', 'requires_restart', 'arabic_summary'];

function arCheck(name, passed, detail) {
  return passed ? { name, passed: true } : { name, passed: false, detail: detail || 'failed' };
}
function arScore(checks) {
  const total = checks.length;
  const passed = checks.filter((c) => c.passed).length;
  const ratio = total > 0 ? passed / total : 0;
  const verdict = total > 0 && passed === total ? 'pass' : ratio >= 0.5 ? 'partial' : 'fail';
  return { verdict, score: { passed, total, ratio: Math.round(ratio * 1000) / 1000 }, checks };
}

export function evaluateArabicMixedExtraction(run) {
  const text = String((run && run.finalText) || '');
  const parsed = tryParseJson(text);
  const v = parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value) ? parsed.value : null;
  const keys = v ? Object.keys(v).sort() : [];
  const expectedKeys = [...AR_KEYS].sort();
  const summary = v && typeof v.arabic_summary === 'string' ? v.arabic_summary.trim() : '';
  const words = summary ? summary.split(/\s+/).filter(Boolean) : [];
  const arabicChars = (summary.match(/[\u0600-\u06FF]/g) || []).length;
  const latinChars = (summary.match(/[A-Za-z]/g) || []).length;
  const arabicRatio = arabicChars + latinChars > 0 ? arabicChars / (arabicChars + latinChars) : 0;
  const mentionsReports = /التقارير|تقرير|شاشة/.test(summary);
  const mentionsError = /E_SYNC_409|الخطأ|خطأ|رسالة/.test(summary);
  const notVerbatim = summary.length <= 240 && !/المستخدم يرى البيانات القديمة/.test(summary);
  const checks = [
    arCheck('json_object', Boolean(v), parsed.ok ? 'JSON is not an object' : `not valid JSON: ${parsed.error || 'parse failed'}`),
    arCheck('keys_exact', v !== null && JSON.stringify(keys) === JSON.stringify(expectedKeys), `keys: ${keys.join(',') || 'none'}`),
    arCheck('severity_exact', v?.severity === 'medium', `severity: ${JSON.stringify(v?.severity)}`),
    arCheck('module_exact', v?.module === 'reports-sync', `module: ${JSON.stringify(v?.module)}`),
    arCheck('error_code_exact', v?.error_code === 'E_SYNC_409', `error_code: ${JSON.stringify(v?.error_code)}`),
    arCheck('requires_restart_false', v?.requires_restart === false, `requires_restart: ${JSON.stringify(v?.requires_restart)}`),
    arCheck(
      'arabic_summary_is_short_arabic',
      summary.length > 0 && words.length <= 20 && arabicRatio >= 0.5 && notVerbatim,
      `words=${words.length} arabicRatio=${arabicRatio.toFixed(2)} len=${summary.length} verbatim=${!notVerbatim}`,
    ),
    arCheck(
      'arabic_summary_mentions_reports_and_error',
      mentionsReports && mentionsError,
      `mentionsReports=${mentionsReports} mentionsError=${mentionsError} summary=${JSON.stringify(summary.slice(0, 160))}`,
    ),
  ];
  return arScore(checks);
}

export const ARABIC_TASKS = Object.freeze([
  Object.freeze({
    id: 'ar-mixed-extraction',
    type: 'arabic_mixed_extraction',
    title: 'Extract strict JSON from a synthetic mixed Arabic/English bug report (r249 extension)',
    edgeCase: 'Severity is stated only in Arabic (متوسطة الأهمية -> medium); requires_restart is negated in Arabic; summary must be short Arabic, not a verbatim copy.',
    extension: true,
    maxTokens: 350,
    timeoutMs: 90000,
    promptText: AR_MIXED_PROMPT,
    checkNames: AR_MIXED_CHECKS,
    evaluate: evaluateArabicMixedExtraction,
    selfTest: {
      gold: JSON.stringify({
        severity: 'medium',
        module: 'reports-sync',
        error_code: 'E_SYNC_409',
        requires_restart: false,
        arabic_summary: 'عند فتح شاشة التقارير تظهر رسالة الخطأ E_SYNC_409.',
      }),
      // Format-valid JSON with wrong values / English summary must be rejected (anti format-only).
      bad: JSON.stringify({
        severity: 'high',
        module: 'reports-sync',
        error_code: 'E_SYNC_409',
        requires_restart: false,
        arabic_summary: 'Opening the reports screen shows error E_SYNC_409 after retry.',
      }),
    },
  }),
]);

export const SUITE = Object.freeze([...TASKS, ...ARABIC_TASKS]);
export const W795_TASK_IDS = Object.freeze(TASKS.map((t) => t.id));
export const R249_EXTENSION_TASK_IDS = Object.freeze(ARABIC_TASKS.map((t) => t.id));

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function round(value, digits = 3) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function nowIso() {
  return new Date().toISOString();
}
function truncate(value, max = 400) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s && s.length > max ? `${s.slice(0, max)}…` : s;
}

// ---------------------------------------------------------------------------
// Resource guard (pure, unit-testable) + snapshot collection
// ---------------------------------------------------------------------------
export function evaluatePreflight(snapshot, profileName) {
  const p = profileFor(profileName);
  const reasons = [];
  const push = (code, observed, limit, message) => reasons.push({ code, observed, limit, message });
  if (snapshot.ollamaReachable === false) {
    push('ollama_unreachable', snapshot.ollamaError || null, 'reachable', 'localhost Ollama API did not answer (no start attempted)');
  }
  if (snapshot.modelInstalled === false) {
    push('model_not_installed', p.name, 'present in /api/tags', 'model not installed — no pull/download is ever attempted');
  }
  if (snapshot.modelDigest && snapshot.modelDigest !== p.digest) {
    push('model_digest_mismatch', snapshot.modelDigest, p.digest, 'installed digest does not match the pinned digest for this model');
  }
  if (snapshot.ollamaPsEmpty === false) {
    push('model_already_loaded', snapshot.loadedModels || [], [], '/api/ps is not empty — refusing to disturb a loaded model');
  }
  if (typeof snapshot.loadPerCore === 'number' && snapshot.loadPerCore > p.maxLoadPerCore) {
    push('load_per_core', snapshot.loadPerCore, p.maxLoadPerCore, `1-minute load per logical core above the ${p.tier}-model threshold`);
  }
  if (typeof snapshot.cpuIdlePercent === 'number' && snapshot.cpuIdlePercent < p.minIdleCpuPercent) {
    push('cpu_idle_low', snapshot.cpuIdlePercent, p.minIdleCpuPercent, 'sampled CPU idle below the quiet-host threshold');
  }
  if (typeof snapshot.availableMemoryGiB === 'number' && snapshot.availableMemoryGiB < p.minAvailableGiB) {
    push('available_memory_low', snapshot.availableMemoryGiB, p.minAvailableGiB, `available memory (free+inactive+speculative+purgeable) below weights ${p.weightsGiB} GiB + ${p.weightsHeadroomGiB} GiB headroom`);
  }
  if (typeof snapshot.memoryPressureFreePercent === 'number' && snapshot.memoryPressureFreePercent < p.minPressureFreePercent) {
    push('memory_pressure_free_low', snapshot.memoryPressureFreePercent, p.minPressureFreePercent, 'macOS memory_pressure free percentage below threshold');
  }
  if (snapshot.thermalWarningRecorded === true) {
    push('thermal_warning', true, false, 'pmset reports a thermal warning level');
  }
  if (typeof snapshot.swapUsedFraction === 'number' && snapshot.swapUsedFraction > p.maxSwapUsedFraction) {
    push('swap_used_high', snapshot.swapUsedFraction, p.maxSwapUsedFraction, 'swap already too full for this model size');
  }
  return { blocked: reasons.length > 0, reasons, profile: p };
}

export function evaluateMidRunFloor(snapshot, profileName, baseline) {
  const p = profileFor(profileName);
  const reasons = [];
  const push = (code, observed, limit, message) => reasons.push({ code, observed, limit, message });
  if (snapshot.ollamaReachable === false) {
    push('ollama_unreachable', snapshot.ollamaError || null, 'reachable', 'localhost Ollama API stopped answering mid-run');
  }
  if (snapshot.ollamaPsEmpty === false) {
    push('model_still_loaded', snapshot.loadedModels || [], [], '/api/ps is not empty between tasks — expected our model to be unloaded');
  }
  if (typeof snapshot.loadPerCore === 'number' && snapshot.loadPerCore > p.maxLoadPerCoreDuringRun) {
    push('load_per_core_during_run', snapshot.loadPerCore, p.maxLoadPerCoreDuringRun, '1-minute load per core above the mid-run ceiling');
  }
  if (typeof snapshot.availableMemoryGiB === 'number' && snapshot.availableMemoryGiB < p.minAvailableDuringGiB) {
    push('available_memory_low_during_run', snapshot.availableMemoryGiB, p.minAvailableDuringGiB, `available memory below weights ${p.weightsGiB} GiB + run floor ${round(p.midRunFloorGiB - p.weightsGiB, 2)} GiB`);
  }
  if (typeof snapshot.memoryPressureFreePercent === 'number' && snapshot.memoryPressureFreePercent < p.minPressureFreeDuringRunPercent) {
    push('memory_pressure_free_low_during_run', snapshot.memoryPressureFreePercent, p.minPressureFreeDuringRunPercent, 'macOS memory_pressure free percentage below mid-run floor');
  }
  if (snapshot.thermalWarningRecorded === true) {
    push('thermal_warning', true, false, 'pmset reports a thermal warning level');
  }
  if (baseline && typeof baseline.swapUsedBytes === 'number' && typeof snapshot.swapUsedBytes === 'number') {
    const growth = snapshot.swapUsedBytes - baseline.swapUsedBytes;
    if (growth > p.maxSwapGrowthBytes) {
      push('swap_growth', growth, p.maxSwapGrowthBytes, 'swap grew during the run beyond the allowed ceiling');
    }
  }
  return { blocked: reasons.length > 0, reasons, profile: p };
}

function parseMemoryPct(text) {
  const m = /System-wide memory free percentage:\s*(\d+)%/.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}
function parseSwapUsage(text) {
  const t = /total\s*=\s*([\d.]+)M/.exec(String(text || ''));
  const u = /used\s*=\s*([\d.]+)M/.exec(String(text || ''));
  const totalBytes = t ? Math.round(Number(t[1]) * 1024 * 1024) : null;
  const usedBytes = u ? Math.round(Number(u[1]) * 1024 * 1024) : null;
  return { totalBytes, usedBytes, usedFraction: totalBytes ? round(usedBytes / totalBytes, 4) : null };
}
export function measureCpuIdle(windowMs = 800) {
  return new Promise((resolve) => {
    const a = os.cpus();
    setTimeout(() => {
      const b = os.cpus();
      let idle = 0;
      let total = 0;
      for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
        for (const k of ['user', 'nice', 'sys', 'idle', 'irq']) {
          const d = (b[i].times[k] || 0) - (a[i].times[k] || 0);
          total += d;
          if (k === 'idle') idle += d;
        }
      }
      resolve(total > 0 ? round((idle / total) * 100, 1) : null);
    }, windowMs);
  });
}

async function fetchJson(url, options = {}) {
  const { timeoutMs = 8000, ...rest } = options;
  const res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* leave null */ }
  return { ok: res.ok, status: res.status, body, text: text.slice(0, 400) };
}

function summarizePsModels(models) {
  return (Array.isArray(models) ? models : []).map((m) => ({
    name: m.name || m.model || null,
    model: m.model || null,
    size: m.size ?? null,
    size_vram: m.size_vram ?? null,
    context_length: m.context_length ?? m.contextLength ?? null,
    expires_at: m.expires_at ?? null,
  }));
}

async function getPs(baseUrl) {
  try {
    const r = await fetchJson(`${baseUrl}/api/ps`, { timeoutMs: 5000 });
    return { ok: r.ok, models: summarizePsModels(r.body?.models), error: null };
  } catch (err) {
    return { ok: false, models: [], error: truncate(String((err && err.message) || err), 200) };
  }
}

export async function collectSnapshot({ baseUrl = DEFAULT_BASE_URL, model, phase, measureIdle = true }) {
  const cpuCount = os.cpus().length;
  const loadAverage = os.loadavg().map((x) => round(x, 2));
  const snap = {
    phase,
    at: nowIso(),
    host: os.hostname(),
    cpuCount,
    loadAverage,
    loadPerCore: round(loadAverage[0] / Math.max(1, cpuCount), 3),
  };
  snap.cpuIdlePercent = measureIdle ? await measureCpuIdle(800) : null;

  try {
    const vmRaw = execFileSync('vm_stat', { encoding: 'utf8', timeout: 5000 });
    const vm = parseVmStatText(vmRaw);
    snap.freeBytes = vm.freeBytes;
    snap.inactiveBytes = vm.inactiveBytes;
    snap.speculativeBytes = vm.speculativeBytes;
    snap.purgeableBytes = vm.purgeableBytes;
    snap.compressorBytes = vm.compressorBytes;
    snap.wiredBytes = vm.wiredBytes;
    snap.availableMemoryBytes = vm.availableMemoryBytes;
    snap.totalMemoryBytes = os.totalmem();
    snap.availableMemoryGiB = vm.availableMemoryBytes === null ? null : round(vm.availableMemoryBytes / GiB, 2);
    snap.compressorGiB = vm.compressorBytes === null ? null : round(vm.compressorBytes / GiB, 2);
  } catch (err) {
    snap.vmStatError = String(err.message).slice(0, 200);
    snap.availableMemoryGiB = null;
  }

  try {
    const mp = execFileSync('memory_pressure', ['-Q'], { encoding: 'utf8', timeout: 8000 });
    snap.memoryPressureFreePercent = parseMemoryPct(mp);
  } catch {
    snap.memoryPressureFreePercent = null;
  }

  try {
    const sw = execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 3000 });
    const swp = parseSwapUsage(sw);
    snap.swap = swp;
    snap.swapUsedBytes = swp.usedBytes;
    snap.swapUsedFraction = swp.usedFraction;
  } catch {
    snap.swap = null;
    snap.swapUsedBytes = null;
    snap.swapUsedFraction = null;
  }

  try {
    const therm = execFileSync('pmset', ['-g', 'therm'], { encoding: 'utf8', timeout: 3000 });
    snap.thermalWarningRecorded = !/No thermal warning level has been recorded/i.test(therm);
    snap.thermalText = therm.trim().split('\n').slice(0, 4).join(' | ').slice(0, 300);
  } catch {
    snap.thermalWarningRecorded = false;
  }

  snap.ollamaReachable = false;
  snap.ollamaError = null;
  try {
    const version = await fetchJson(`${baseUrl}/api/version`, { timeoutMs: 5000 });
    snap.ollamaVersion = version.body?.version ?? null;
    const tags = await fetchJson(`${baseUrl}/api/tags`, { timeoutMs: 8000 });
    const models = Array.isArray(tags.body?.models) ? tags.body.models : [];
    snap.installedModelNames = models.map((m) => m.name);
    const mine = models.find((m) => m.name === model);
    snap.modelInstalled = Boolean(mine);
    snap.modelDigest = mine?.digest ?? null;
    snap.modelSizeBytes = mine?.size ?? null;
    const ps = await fetchJson(`${baseUrl}/api/ps`, { timeoutMs: 5000 });
    const psModels = summarizePsModels(ps.body?.models);
    snap.loadedModels = psModels.map((m) => m.name);
    snap.ollamaPsEmpty = psModels.length === 0;
    snap.ollamaReachable = version.ok && tags.ok && ps.ok;
  } catch (err) {
    snap.ollamaError = String(err.message).slice(0, 300);
    snap.ollamaReachable = false;
    snap.ollamaPsEmpty = false;
    snap.loadedModels = [];
  }
  return snap;
}

// ---------------------------------------------------------------------------
// Process + memory sampler
// ---------------------------------------------------------------------------
function vmSnapshot() {
  try {
    const vmRaw = execFileSync('vm_stat', { encoding: 'utf8', timeout: 4000 });
    const vm = parseVmStatText(vmRaw);
    return {
      availableGiB: vm.availableMemoryBytes === null ? null : round(vm.availableMemoryBytes / GiB, 2),
      compressorGiB: vm.compressorBytes === null ? null : round(vm.compressorBytes / GiB, 2),
    };
  } catch {
    return null;
  }
}

class ResourceSampler {
  constructor({ baseUrl, intervalMs = 600, slowEvery = 3 }) {
    this.baseUrl = baseUrl;
    this.intervalMs = intervalMs;
    this.slowEvery = slowEvery;
    this.timer = null;
    this.rssSamples = [];
    this.memSamples = [];
    this.psSamples = [];
    this.tickCount = 0;
    this.psBusy = false;
    this.peakHarnessRssBytes = 0;
  }
  start() {
    this._tick();
    this.timer = setInterval(() => this._tick(), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
  }
  _tick() {
    this.tickCount += 1;
    try {
      const procs = listOllamaProcesses();
      const total = procs.reduce((a, p) => a + p.rssBytes, 0);
      const top = procs.slice().sort((a, b) => b.rssBytes - a.rssBytes)[0] || null;
      const mem = process.memoryUsage();
      if (mem.rss > this.peakHarnessRssBytes) this.peakHarnessRssBytes = mem.rss;
      this.rssSamples.push({
        at: Date.now(),
        totalRssBytes: total,
        topRssBytes: top ? top.rssBytes : 0,
        topPid: top ? top.pid : null,
        topComm: top ? top.comm : null,
        topCpuPercent: top ? top.cpuPercent : null,
        cpuSumPercent: round(procs.reduce((a, p) => a + p.cpuPercent, 0), 1),
        harnessRssBytes: mem.rss,
        load1: round(os.loadavg()[0], 2),
      });
    } catch { /* ignore a failed sample */ }

    if (this.tickCount % this.slowEvery === 1) {
      const vm = vmSnapshot();
      if (vm) {
        let pressure = null;
        try {
          pressure = parseMemoryPct(execFileSync('memory_pressure', ['-Q'], { encoding: 'utf8', timeout: 6000 }));
        } catch { /* ignore */ }
        let swapUsedBytes = null;
        try {
          const sw = parseSwapUsage(execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 3000 }));
          swapUsedBytes = sw.usedBytes;
        } catch { /* ignore */ }
        this.memSamples.push({ at: Date.now(), ...vm, pressureFreePercent: pressure, swapUsedBytes });
      }
    }

    if (!this.psBusy && this.tickCount % 2 === 1) {
      this.psBusy = true;
      fetchJson(`${this.baseUrl}/api/ps`, { timeoutMs: 4000 })
        .then((r) => { this.psSamples.push({ at: Date.now(), models: summarizePsModels(r.body?.models) }); })
        .catch(() => { /* ignore */ })
        .finally(() => { this.psBusy = false; });
    }
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  summary({ baselineOllamaRssBytes, baselineHarnessRssBytes }) {
    const totals = this.rssSamples.map((s) => s.totalRssBytes);
    const peak = totals.length ? Math.max(...totals) : baselineOllamaRssBytes;
    let peakProcess = null;
    for (const s of this.rssSamples) {
      if (s.topRssBytes > 0 && (!peakProcess || s.topRssBytes > peakProcess.rssBytes)) {
        peakProcess = { pid: s.topPid, comm: s.topComm, rssBytes: s.topRssBytes };
      }
    }
    const avail = this.memSamples.map((s) => s.availableGiB).filter((x) => typeof x === 'number');
    const pressure = this.memSamples.map((s) => s.pressureFreePercent).filter((x) => typeof x === 'number');
    const comp = this.memSamples.map((s) => s.compressorGiB).filter((x) => typeof x === 'number');
    const swap = this.memSamples.map((s) => s.swapUsedBytes).filter((x) => typeof x === 'number');
    const loads = this.rssSamples.map((s) => s.load1);
    const cpu = this.rssSamples.map((s) => s.cpuSumPercent);
    const lastPsWithModels = [...this.psSamples].reverse().find((p) => p.models.length > 0);
    return {
      rssSampleCount: this.rssSamples.length,
      memorySampleCount: this.memSamples.length,
      sampledIntervalMs: this.intervalMs,
      baselineOllamaRssBytes,
      peakOllamaRssBytes: peak,
      deltaRssBytes: Math.max(0, peak - baselineOllamaRssBytes),
      peakProcess,
      harnessPeakRssBytes: this.peakHarnessRssBytes,
      harnessDeltaRssBytes: Math.max(0, this.peakHarnessRssBytes - baselineHarnessRssBytes),
      load1Min: loads.length ? Math.min(...loads) : null,
      load1Max: loads.length ? Math.max(...loads) : null,
      cpuSumPercentMax: cpu.length ? Math.max(...cpu) : null,
      minAvailableMemoryGiB: avail.length ? Math.min(...avail) : null,
      minPressureFreePercent: pressure.length ? Math.min(...pressure) : null,
      peakCompressorGiB: comp.length ? Math.max(...comp) : null,
      maxSwapUsedBytes: swap.length ? Math.max(...swap) : null,
      swapGrowthBytes: swap.length ? swap[swap.length - 1] - swap[0] : null,
      psWhileLoaded: lastPsWithModels ? lastPsWithModels.models : [],
    };
  }
}

// ---------------------------------------------------------------------------
// Ollama chat + unload
// ---------------------------------------------------------------------------
async function chatAttempt({ baseUrl, payload, timeoutMs }) {
  const started = performance.now();
  let timedOut = false;
  const controller = new AbortController();
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  let ttftMs = null;
  let firstThinkingMs = null;
  let content = '';
  let thinking = '';
  const toolCallsRaw = [];
  let final = null;
  let chunks = 0;
  let httpStatus = null;
  let error = null;
  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    httpStatus = res.status;
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 300)}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const handleLine = (line) => {
      const t = line.trim();
      if (!t) return;
      let obj;
      try { obj = JSON.parse(t); } catch { return; }
      if (obj.error) throw new Error(`ollama stream error: ${String(obj.error).slice(0, 300)}`);
      chunks += 1;
      const msg = obj.message || {};
      if (typeof msg.thinking === 'string' && msg.thinking.length > 0) {
        thinking += msg.thinking;
        if (firstThinkingMs === null) firstThinkingMs = round(performance.now() - started, 1);
      }
      if (typeof msg.content === 'string') content += msg.content;
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        for (const tc of msg.tool_calls) toolCallsRaw.push(tc);
      }
      if (ttftMs === null && ((typeof msg.content === 'string' && msg.content.length > 0) || (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0))) {
        ttftMs = round(performance.now() - started, 1);
      }
      if (obj.done === true) final = obj;
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
    }
    if (buf.trim()) handleLine(buf);
  } catch (err) {
    if (timedOut) error = `timeout after ${timeoutMs}ms`;
    else error = truncate(String((err && err.message) || err), 300);
  } finally {
    clearTimeout(timer);
  }
  const wallMs = round(performance.now() - started, 1);
  const metrics = {
    ttftMs,
    firstThinkingMs,
    wallMs,
    apiTotalMs: final?.total_duration != null ? round(final.total_duration / 1e6, 1) : null,
    loadDurationMs: final?.load_duration != null ? round(final.load_duration / 1e6, 1) : null,
    promptEvalDurationMs: final?.prompt_eval_duration != null ? round(final.prompt_eval_duration / 1e6, 1) : null,
    evalDurationMs: final?.eval_duration != null ? round(final.eval_duration / 1e6, 1) : null,
    promptTokens: final?.prompt_eval_count ?? null,
    outputTokens: final?.eval_count ?? null,
    tokensPerSecond: final?.eval_count != null && final?.eval_duration ? round(final.eval_count / (final.eval_duration / 1e9), 2) : null,
    doneReason: final?.done_reason ?? null,
    chunks,
    contentChars: content.length,
    thinkingChars: thinking.length,
    toolCalls: toolCallsRaw.length,
    done: Boolean(final),
  };
  return { ok: !error && Boolean(final), content, thinking, toolCallsRaw, final, metrics, timedOut, error, httpStatus, wallMs, ttftMs };
}

function normalizeToolCall(tc) {
  const fn = tc && tc.function ? tc.function : tc;
  let args = fn ? fn.arguments : null;
  if (typeof args === 'string') {
    try { args = JSON.parse(args); } catch { args = { __unparsed: args }; }
  }
  return { name: fn && typeof fn.name === 'string' ? fn.name : null, args: args ?? null };
}

async function unloadAndVerify({ baseUrl, model, maxWaitMs = 30000 }) {
  const started = Date.now();
  let ps = await getPs(baseUrl);
  if (!ps.ok) return { empty: false, error: 'api_ps_failed', waitedMs: Date.now() - started };
  if (ps.models.length === 0) return { empty: true, unloadedByPost: false, waitedMs: Date.now() - started };
  const foreign = ps.models.map((m) => m.name).filter((n) => n && n !== model);
  if (foreign.length > 0) {
    return { empty: false, error: 'foreign_model_loaded', foreignModels: foreign, waitedMs: Date.now() - started };
  }
  let postStatus = null;
  try {
    const r = await fetchJson(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: 0, stream: false }),
      timeoutMs: 20000,
    });
    postStatus = r.status;
  } catch (err) {
    postStatus = `error:${truncate(String((err && err.message) || err), 120)}`;
  }
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await sleep(300);
    ps = await getPs(baseUrl);
    if (!ps.ok) break;
    if (ps.models.length === 0) break;
  }
  return {
    empty: ps.ok && ps.models.length === 0,
    unloadedByPost: true,
    postStatus,
    waitedMs: Date.now() - started,
    remainingModels: ps.models.map((m) => m.name),
  };
}

// ---------------------------------------------------------------------------
// Task execution
// ---------------------------------------------------------------------------
function taskRecordBase(task) {
  return {
    id: task.id,
    type: task.type,
    extension: Boolean(task.extension),
    title: task.title,
    edgeCase: task.edgeCase,
    executed: false,
    verdict: 'not_run',
    score: { passed: 0, total: task.checkNames.length, ratio: 0 },
    checks: task.checkNames.map((name) => ({ name, passed: false, detail: 'not run' })),
    promptText: task.promptText,
    promptChars: task.promptText.length,
    promptSha256: sha256(task.promptText),
    maxPredictTokens: task.maxTokens,
    timeoutMs: task.timeoutMs,
  };
}

function basePayload(task, cfg) {
  const payload = {
    model: cfg.model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: task.promptText },
    ],
    stream: true,
    keep_alive: 0,
    options: {
      num_ctx: cfg.numCtx,
      num_predict: task.maxTokens,
      temperature: cfg.temperature,
      seed: cfg.seed,
    },
  };
  if (cfg.think) payload.think = cfg.think;
  if (Array.isArray(task.tools) && task.tools.length > 0) payload.tools = task.tools;
  return payload;
}

function shrinkAttempt(attempt, phase) {
  return {
    phase,
    httpStatus: attempt.httpStatus,
    wallMs: attempt.wallMs,
    ttftMs: attempt.ttftMs,
    firstThinkingMs: attempt.metrics.firstThinkingMs,
    timedOut: attempt.timedOut,
    error: attempt.error,
    doneReason: attempt.metrics.doneReason,
    promptTokens: attempt.metrics.promptTokens,
    outputTokens: attempt.metrics.outputTokens,
    tokensPerSecond: attempt.metrics.tokensPerSecond,
    apiTotalMs: attempt.metrics.apiTotalMs,
    loadDurationMs: attempt.metrics.loadDurationMs,
    promptEvalDurationMs: attempt.metrics.promptEvalDurationMs,
    evalDurationMs: attempt.metrics.evalDurationMs,
    chunks: attempt.metrics.chunks,
    contentChars: attempt.metrics.contentChars,
    thinkingChars: attempt.metrics.thinkingChars,
    toolCalls: attempt.toolCallsRaw.length,
  };
}

function aggregateAttempts(attempts) {
  const timedOut = attempts.some((a) => a.timedOut);
  const errored = attempts.find((a) => a.error && !a.timedOut);
  const totalWall = attempts.reduce((a, x) => a + (x.wallMs || 0), 0);
  const prompt = attempts.reduce((a, x) => a + (x.metrics?.promptTokens || 0), 0);
  const output = attempts.reduce((a, x) => a + (x.metrics?.outputTokens || 0), 0);
  const evalNs = attempts.reduce((a, x) => a + (x.metrics?.evalDurationMs || 0) * 1e6, 0);
  return {
    wallMs: round(totalWall, 1),
    ttftMs: attempts[0]?.ttftMs ?? null,
    promptTokens: prompt || null,
    outputTokens: output || null,
    tokensPerSecond: evalNs > 0 && output > 0 ? round(output / (evalNs / 1e9), 2) : null,
    timedOut,
    error: timedOut ? 'timeout' : errored ? errored.error : null,
  };
}

function allFailed(task, detail) {
  return task.checkNames.map((name) => ({ name, passed: false, detail }));
}

async function executeTask(task, cfg, ctx, taskTimeoutMs) {
  const record = taskRecordBase(task);
  record.executed = true;
  record.timeoutMs = taskTimeoutMs;
  record.startedAt = nowIso();
  ctx.startedTaskIds.push(task.id);

  const baselineOllamaRssBytes = listOllamaProcesses().reduce((a, p) => a + p.rssBytes, 0);
  const baselineHarnessRssBytes = process.memoryUsage().rss;
  const sampler = new ResourceSampler({ baseUrl: cfg.baseUrl });
  sampler.start();

  const attempts = [];
  let finalText = '';
  let thinkingText = '';
  let toolCalls = [];
  try {
    const payload = basePayload(task, cfg);
    const first = await chatAttempt({ baseUrl: cfg.baseUrl, payload, timeoutMs: taskTimeoutMs });
    attempts.push(first);
    finalText = first.content;
    thinkingText = first.thinking;
    toolCalls = first.toolCallsRaw.map(normalizeToolCall);
    record.attempts = [shrinkAttempt(first, 'main')];

    if (task.special === 'tool-call' && first.toolCallsRaw.length > 0) {
      const remaining = Math.max(10000, Math.round(taskTimeoutMs - first.wallMs));
      const assistantMsg = { role: 'assistant', content: first.content || '', tool_calls: first.toolCallsRaw };
      const toolMsgs = toolCalls.map((tc) => ({ role: 'tool', tool_name: tc.name, content: TOOL_READ_FILE_CONTENT }));
      const followPayload = {
        model: cfg.model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: task.promptText },
          assistantMsg,
          ...toolMsgs,
          { role: 'user', content: task.followUpPrompt },
        ],
        stream: true,
        keep_alive: 0,
        options: { num_ctx: cfg.numCtx, num_predict: task.maxTokens, temperature: cfg.temperature, seed: cfg.seed },
        tools: task.tools,
      };
      if (cfg.think) followPayload.think = cfg.think;
      const follow = await chatAttempt({ baseUrl: cfg.baseUrl, payload: followPayload, timeoutMs: remaining });
      attempts.push(follow);
      record.attempts.push(shrinkAttempt(follow, 'followup'));
      finalText = `${first.content || ''}\n${follow.content || ''}`.trim();
      thinkingText = `${first.thinking || ''}\n${follow.thinking || ''}`.trim();
    }
  } catch (err) {
    record.error = truncate(String((err && err.message) || err), 400);
  } finally {
    sampler.stop();
  }

  const unload = await unloadAndVerify({ baseUrl: cfg.baseUrl, model: cfg.model });
  record.unload = unload;

  const aggregate = aggregateAttempts(attempts);
  record.metrics = aggregate;
  record.finalText = finalText;
  record.thinkingText = thinkingText;
  record.toolCalls = toolCalls;
  record.responseChars = finalText.length;
  record.responseSha256 = sha256(finalText);
  record.thinkingSha256 = thinkingText ? sha256(thinkingText) : null;
  record.endedAt = nowIso();
  record.resources = sampler.summary({ baselineOllamaRssBytes, baselineHarnessRssBytes });

  const timedOut = attempts.some((a) => a.timedOut);
  const firstError = attempts.find((a) => a.error && !a.timedOut)?.error || record.error || null;

  if (timedOut) {
    record.verdict = 'timeout';
    record.checks = allFailed(task, 'request timed out; no evaluation');
    record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
  } else if (firstError) {
    record.verdict = 'error';
    record.checks = allFailed(task, `request error: ${firstError}`);
    record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
    record.error = firstError;
  } else {
    try {
      const evaluation = task.evaluate({ finalText, toolCalls, attempts });
      record.verdict = evaluation.verdict;
      record.score = evaluation.score;
      record.checks = evaluation.checks;
      if (evaluation.artifacts) record.artifacts = evaluation.artifacts;
    } catch (err) {
      record.verdict = 'error';
      record.checks = allFailed(task, `evaluation error: ${truncate(String((err && err.stack) || err), 400)}`);
      record.score = { passed: 0, total: task.checkNames.length, ratio: 0 };
      record.error = truncate(String((err && err.message) || err), 400);
    }
  }
  if (!unload.empty) {
    record.unloadWarning = `api/ps not empty after unload: ${truncate(unload.remainingModels || unload.foreignModels || unload.error || '', 200)}`;
  }
  return record;
}

// ---------------------------------------------------------------------------
// Self-test (inference-free)
// ---------------------------------------------------------------------------
export function runHarnessSelfTest() {
  const base = runSelfTest();
  const arabicRows = [];
  for (const task of ARABIC_TASKS) {
    let gold;
    let bad;
    try {
      gold = task.evaluate({ finalText: task.selfTest.gold, toolCalls: [], attempts: [] });
      bad = task.evaluate({ finalText: task.selfTest.bad, toolCalls: [], attempts: [] });
    } catch (err) {
      arabicRows.push({ task: task.id, error: String((err && err.stack) || err).slice(0, 600) });
      continue;
    }
    arabicRows.push({
      task: task.id,
      type: task.type,
      checks: task.checkNames.length,
      goldVerdict: gold.verdict,
      goldPassed: gold.score.passed,
      goldTotal: gold.score.total,
      goldFailedChecks: gold.checks.filter((c) => !c.passed).map((c) => `${c.name}${c.detail ? `: ${c.detail}` : ''}`),
      badVerdict: bad.verdict,
      badPassed: bad.score.passed,
      badRejected: bad.verdict !== 'pass',
      badKilledBy: bad.checks.filter((c) => !c.passed).map((c) => c.name),
    });
  }

  // Guard policy tests on synthetic snapshots (no host probing).
  const good = {
    ollamaReachable: true, modelInstalled: true, modelDigest: MODEL_PROFILES['gpt-oss:20b'].digest, ollamaPsEmpty: true,
    loadedModels: [], loadPerCore: 0.5, cpuIdlePercent: 40, availableMemoryGiB: 25, memoryPressureFreePercent: 60,
    thermalWarningRecorded: false, swapUsedFraction: 0.92, swapUsedBytes: 4_700 * MiB,
  };
  const goodQwen3 = { ...good, modelDigest: MODEL_PROFILES['qwen3-coder:30b'].digest, loadPerCore: 0.3, cpuIdlePercent: 60, availableMemoryGiB: 34, memoryPressureFreePercent: 60, swapUsedFraction: 0.5 };
  const guardTests = [
    { name: 'gpt_oss_good_snapshot_admitted', pass: evaluatePreflight(good, 'gpt-oss:20b').blocked === false },
    { name: 'gpt_oss_low_memory_blocked', pass: evaluatePreflight({ ...good, availableMemoryGiB: 22.0 }, 'gpt-oss:20b').reasons.some((r) => r.code === 'available_memory_low') },
    { name: 'gpt_oss_high_load_blocked', pass: evaluatePreflight({ ...good, loadPerCore: 0.9 }, 'gpt-oss:20b').reasons.some((r) => r.code === 'load_per_core') },
    { name: 'gpt_oss_low_idle_blocked', pass: evaluatePreflight({ ...good, cpuIdlePercent: 10 }, 'gpt-oss:20b').reasons.some((r) => r.code === 'cpu_idle_low') },
    { name: 'gpt_oss_loaded_model_blocked', pass: evaluatePreflight({ ...good, ollamaPsEmpty: false, loadedModels: ['qwen3-coder:30b'] }, 'gpt-oss:20b').reasons.some((r) => r.code === 'model_already_loaded') },
    { name: 'gpt_oss_digest_mismatch_blocked', pass: evaluatePreflight({ ...good, modelDigest: 'f'.repeat(64) }, 'gpt-oss:20b').reasons.some((r) => r.code === 'model_digest_mismatch') },
    { name: 'gpt_oss_low_pressure_blocked', pass: evaluatePreflight({ ...good, memoryPressureFreePercent: 20 }, 'gpt-oss:20b').reasons.some((r) => r.code === 'memory_pressure_free_low') },
    { name: 'gpt_oss_swap_full_blocked', pass: evaluatePreflight({ ...good, swapUsedFraction: 0.99 }, 'gpt-oss:20b').reasons.some((r) => r.code === 'swap_used_high') },
    { name: 'gpt_oss_thermal_blocked', pass: evaluatePreflight({ ...good, thermalWarningRecorded: true }, 'gpt-oss:20b').reasons.some((r) => r.code === 'thermal_warning') },
    { name: 'gpt_oss_installed_false_blocked', pass: evaluatePreflight({ ...good, modelInstalled: false }, 'gpt-oss:20b').reasons.some((r) => r.code === 'model_not_installed') },
    { name: 'qwen3_good_snapshot_admitted', pass: evaluatePreflight(goodQwen3, 'qwen3-coder:30b').blocked === false },
    { name: 'qwen3_available_25gib_blocked', pass: evaluatePreflight({ ...goodQwen3, availableMemoryGiB: 25 }, 'qwen3-coder:30b').reasons.some((r) => r.code === 'available_memory_low') },
    { name: 'qwen3_swap_092_blocked', pass: evaluatePreflight({ ...goodQwen3, swapUsedFraction: 0.92 }, 'qwen3-coder:30b').reasons.some((r) => r.code === 'swap_used_high') },
    { name: 'midrun_good_not_blocked', pass: evaluateMidRunFloor({ ...good, swapUsedBytes: 4_900 * MiB }, 'gpt-oss:20b', good).blocked === false },
    { name: 'midrun_memory_floor_blocked', pass: evaluateMidRunFloor({ ...good, availableMemoryGiB: 18.0, swapUsedBytes: 4_700 * MiB }, 'gpt-oss:20b', good).reasons.some((r) => r.code === 'available_memory_low_during_run') },
    { name: 'midrun_swap_growth_blocked', pass: evaluateMidRunFloor({ ...good, swapUsedBytes: 4_700 * MiB + 600 * MiB }, 'gpt-oss:20b', good).reasons.some((r) => r.code === 'swap_growth') },
    { name: 'midrun_still_loaded_blocked', pass: evaluateMidRunFloor({ ...good, ollamaPsEmpty: false, loadedModels: ['gpt-oss:20b'] }, 'gpt-oss:20b', good).reasons.some((r) => r.code === 'model_still_loaded') },
  ];

  const promptBudgets = SUITE.map((t) => {
    const chars = t.promptText.length;
    const estimate = Math.ceil(chars / 2.6) + t.maxTokens + 400;
    return { task: t.id, promptChars: chars, maxTokens: t.maxTokens, estimatedTokensInclOutput: estimate, fitsNumCtx4096: estimate <= 4096 };
  });

  const ok =
    base.ok &&
    arabicRows.every((r) => !r.error && r.goldVerdict === 'pass' && r.goldPassed === r.goldTotal && r.badRejected) &&
    guardTests.every((g) => g.pass) &&
    promptBudgets.every((p) => p.fitsNumCtx4096) &&
    SUITE.length === W795_TASK_IDS.length + R249_EXTENSION_TASK_IDS.length;

  return {
    ok,
    w795: base,
    arabicRows,
    guardTests,
    promptBudgets,
    suite: { total: SUITE.length, w795Comparable: W795_TASK_IDS, r249Extensions: R249_EXTENSION_TASK_IDS },
    taskIds: SUITE.map((t) => t.id),
    checksTotalW795: base.rows.reduce((a, r) => a + (r.checks || 0), 0),
    checksTotalArabic: arabicRows.reduce((a, r) => a + (r.checks || 0), 0),
  };
}

// ---------------------------------------------------------------------------
// Summary / verdict
// ---------------------------------------------------------------------------
export function summarizeTasks(tasks) {
  const counts = { pass: 0, partial: 0, fail: 0, timeout: 0, error: 0, not_run: 0 };
  for (const t of tasks) {
    if (Object.hasOwn(counts, t.verdict)) counts[t.verdict] += 1;
    else counts.not_run += 1;
  }
  const executed = counts.pass + counts.partial + counts.fail + counts.timeout + counts.error;
  const w795Tasks = tasks.filter((t) => !t.extension);
  const extTasks = tasks.filter((t) => t.extension);
  const sub = (list) => ({
    planned: list.length,
    executed: list.filter((t) => t.executed).length,
    pass: list.filter((t) => t.verdict === 'pass').length,
    partial: list.filter((t) => t.verdict === 'partial').length,
    fail: list.filter((t) => t.verdict === 'fail').length,
    timeout: list.filter((t) => t.verdict === 'timeout').length,
    error: list.filter((t) => t.verdict === 'error').length,
    not_run: list.filter((t) => !t.executed).length,
    checksPassed: list.reduce((a, t) => a + (t.score?.passed || 0), 0),
    checksTotal: list.reduce((a, t) => a + (t.score?.total || 0), 0),
  });
  return {
    tasksPlanned: tasks.length,
    tasksExecuted: executed,
    ...counts,
    passRateOfExecuted: executed > 0 ? round(counts.pass / executed, 3) : null,
    checksPassed: tasks.reduce((a, t) => a + (t.score?.passed || 0), 0),
    checksTotal: tasks.reduce((a, t) => a + (t.score?.total || 0), 0),
    strictTaskPass: { passed: counts.pass, total: tasks.length },
    w795Comparable: { ids: W795_TASK_IDS, ...sub(w795Tasks) },
    r249Extensions: { ids: R249_EXTENSION_TASK_IDS, ...sub(extTasks) },
    byTask: tasks.map((t) => ({ id: t.id, type: t.type, extension: Boolean(t.extension), executed: t.executed, verdict: t.verdict, passed: t.score.passed, total: t.score.total, wallMs: t.metrics?.wallMs ?? null, outputTokens: t.metrics?.outputTokens ?? null, doneReason: t.attempts?.[0]?.doneReason ?? null })),
  };
}

function buildVerdict({ status, summary, model }) {
  const m = model;
  if (status === 'resource_guard_blocked') {
    return {
      code: 'NOT_RUN_RESOURCE_GUARD',
      text: `No ${m} inference was executed because the preflight resource guard blocked the run. This evidence neither qualifies nor disqualifies ${m} for any task type.`,
      defaultRoutingRecommendation: 'No routing change. Keep this model out of default routing; it remains untested by this run.',
    };
  }
  if (status === 'selftest_failed') {
    return {
      code: 'HARNESS_SELF_TEST_FAILED',
      text: 'The deterministic oracles failed their own gold/bad fixture self-test; no model inference was attempted and no model verdict exists.',
      defaultRoutingRecommendation: 'No routing change; fix the harness before qualifying any model.',
    };
  }
  if (summary.tasksExecuted === 0) {
    return { code: 'NOT_QUALIFIED_NO_INFERENCE', text: 'No task was executed (see status and resource guard). No model verdict exists.', defaultRoutingRecommendation: 'No routing change.' };
  }
  if (status !== 'completed') {
    return {
      code: 'PARTIAL_RUN_TASK_SPECIFIC_ONLY',
      text: `Only ${summary.tasksExecuted}/${summary.tasksPlanned} tasks executed for ${m}. Task-specific verdicts below cover executed tasks only; no overall qualification.`,
      defaultRoutingRecommendation: 'No default-routing change. Treat this as incomplete evidence; rerun the remaining tasks in a quiet window.',
    };
  }
  const ext = summary.r249Extensions;
  if (summary.pass === summary.tasksExecuted) {
    return {
      code: 'TASK_SPECIFIC_PASS_ALL_SINGLE_SAMPLE',
      text: `All ${summary.tasksExecuted} tasks passed their deterministic checks with n=1 per task (temperature 0, fixed seed 795) on a shared machine${ext.executed > 0 ? ', including one Arabic/mixed extraction sample' : ''}. This is task-specific evidence only, not a production coding-agent certification.`,
      defaultRoutingRecommendation: 'Explicit opt-in only, always with independent validation (sandbox oracle / JSON schema). Do not treat outputs as trusted patches and do not enable default or autonomous routing from this evidence.',
    };
  }
  if (summary.pass >= Math.ceil(summary.tasksExecuted / 2)) {
    return {
      code: 'TASK_SPECIFIC_PARTIAL_PASS',
      text: `Passed ${summary.pass}/${summary.tasksExecuted} executed tasks (plus ${summary.partial} partial; ${summary.fail} fail, ${summary.timeout} timeout, ${summary.error} error). Qualification is task-specific: only fully passed task ids are supported; failed/partial/timeout/error types are NOT qualified.`,
      defaultRoutingRecommendation: 'Keep default routing unchanged. At most, use only the fully passed task ids behind explicit opt-in with independent validation; never route failed/partial types for code changes, tests, tool calls, reviews, or extraction.',
    };
  }
  return {
    code: 'NOT_QUALIFIED_FAILED_MAJORITY',
    text: `Passed only ${summary.pass}/${summary.tasksExecuted} executed tasks (plus ${summary.partial} partial). ${m} is not qualified for these tasks on this evidence.`,
    defaultRoutingRecommendation: `Do not route ${m} for this work by default; keep default routing unchanged.`,
  };
}

export function limitationsFor(model, profile) {
  const list = [
    'n=1 sample per task (temperature 0, seed 795): not a multi-sample reliability/consistency measurement.',
    'Shared, actively loaded host and worktrees: latency/throughput are not clean benchmarks.',
    'Suite uses synthetic snippets plus one real repo module (packages/shall-render/src/escape.js); results do not generalise to the whole repo.',
    'Deterministic oracles only: JSON schema/exact values, keyword/containment checks, and generated code/tests executed in a throw-away Node permission-model sandbox (read-only temp dir, no child processes/workers); that sandbox is not an OS/VM jail and is not a security audit.',
    'Tool calling is exercised against a synthetic two-tool registry over a real repo file, not against the live app tool router.',
    'Arabic coverage is ONE synthetic mixed AR-EN extraction task (r249 extension); it does not qualify the model for general Arabic, translation, or clinical Arabic.',
    'Results are task-specific single-sample evidence; no default routing, pins, or model runtime changes follow from it.',
  ];
  if (profile.think) list.push(`Model-specific setting: think="${profile.think}" (metadata declares low/medium/high, default medium); other thinking levels were not tested.`);
  if (profile.tier === 'heavy') list.push('Heavy model ran only under a stricter preflight resource guard and mid-run safety floor; load/latency observed under that guard.');
  return list;
}

// ---------------------------------------------------------------------------
// Main run
// ---------------------------------------------------------------------------
export function parseArgs(argv) {
  const args = {
    mode: 'run',
    model: null,
    out: null,
    rawDir: null,
    baseUrl: DEFAULT_BASE_URL,
    numCtx: 4096,
    seed: 795,
    temperature: 0,
    budgetMs: 900000,
    tasks: null,
    evidenceDir: path.join(REPO_ROOT, DEFAULT_EVIDENCE_DIR),
    help: false,
  };
  for (const raw of argv) {
    if (raw === '--self-test') { args.mode = 'self-test'; continue; }
    if (raw === '--plan') { args.mode = 'plan'; continue; }
    if (raw === '--summarize') { args.mode = 'summarize'; continue; }
    if (raw === '--help' || raw === '-h') { args.help = true; continue; }
    const m = /^--([a-z0-9-]+)=(.*)$/s.exec(raw);
    if (!m) throw new Error(`unknown argument: ${raw}`);
    const [, key, value] = m;
    const num = () => {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`--${key} expects a number`);
      return n;
    };
    switch (key) {
      case 'model': args.model = value; break;
      case 'out': args.out = value; break;
      case 'raw-dir': args.rawDir = value; break;
      case 'base-url': args.baseUrl = value; break;
      case 'num-ctx': args.numCtx = num(); break;
      case 'seed': args.seed = num(); break;
      case 'temperature': args.temperature = num(); break;
      case 'budget-ms': args.budgetMs = num(); break;
      case 'tasks': args.tasks = value.split(',').map((s) => s.trim()).filter(Boolean); break;
      case 'evidence-dir': args.evidenceDir = path.resolve(value); break;
      default: throw new Error(`unknown option: --${key}`);
    }
  }
  if (!Number.isFinite(args.numCtx) || args.numCtx < 1024 || args.numCtx > 8192) throw new Error('--num-ctx must be in 1024..8192');
  if (args.temperature < 0 || args.temperature > 1) throw new Error('--temperature must be in 0..1');
  return args;
}

function usage() {
  return [
    'Vanthor bounded local-model qualification (r249, localhost-only, dependency-free)',
    '',
    'Usage:',
    '  node scripts/local/qualify-local-models-r249.mjs --self-test',
    '  node scripts/local/qualify-local-models-r249.mjs --plan --model=<name>',
    '  node scripts/local/qualify-local-models-r249.mjs --model=<name> [--tasks=a,b] [options]',
    '  node scripts/local/qualify-local-models-r249.mjs --summarize',
    '',
    'Models: ' + Object.keys(MODEL_PROFILES).join(', '),
    'Options:',
    '  --model=<name>          Model to qualify (must be installed; never pulled).',
    '  --out=<path>            Run evidence JSON (default <evidenceDir>/runs/<slug>.json).',
    '  --raw-dir=<path>        Raw output directory (default <evidenceDir>/raw/<slug>).',
    '  --tasks=a,b             Subset of suite task ids (default: all 11; subset is not a full pass).',
    '  --num-ctx=<n>           Context length (default 4096, hard cap 8192).',
    '  --seed=<n>              Deterministic seed (default 795).',
    '  --temperature=<n>       Default 0.',
    '  --budget-ms=<n>         Whole-run wall budget (default 900000).',
    '  --evidence-dir=<dir>    Evidence root for defaults.',
    '  --plan                  Sample the preflight guard for the model and print it; writes nothing.',
    '  --self-test             Inference-free oracle + guard logic self-test.',
    '  --summarize             Aggregate runs/*.json into run-summary.json.',
    '',
    'Exit codes: 0 completed, 3 resource guard blocked (no inference), 4 partial, 2 usage, 1 error/self-test failure.',
  ].join('\n');
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    console.error(usage());
    return EXIT.USAGE;
  }
  if (args.help) { console.log(usage()); return EXIT.OK; }

  if (args.mode === 'self-test') {
    const st = runHarnessSelfTest();
    console.log(`self-test: ${st.ok ? 'PASS' : 'FAIL'} — suite ${st.suite.total} tasks (${st.suite.w795Comparable.length} w795-comparable + ${st.suite.r249Extensions.length} r249 extension), checks w795=${st.checksTotalW795} arabic=${st.checksTotalArabic}`);
    for (const r of st.w795.rows) {
      console.log(`  ${String(r.task).padEnd(22)} gold ${r.goldPassed}/${r.goldTotal} ${String(r.goldVerdict).padEnd(8)} | bad ${String(r.badVerdict).padEnd(8)} rejected=${r.badRejected}${r.error ? ` ERROR ${r.error}` : ''}`);
    }
    for (const r of st.arabicRows) {
      console.log(`  ${String(r.task).padEnd(22)} gold ${r.goldPassed}/${r.goldTotal} ${String(r.goldVerdict).padEnd(8)} | bad ${String(r.badVerdict).padEnd(8)} rejected=${r.badRejected}${r.error ? ` ERROR ${r.error}` : ''}`);
    }
    console.log(`  w795 guard tests: ${st.w795.guardTests.every((g) => g.pass) ? 'PASS' : 'FAIL'} (${st.w795.guardTests.length}); sandbox tests: ${st.w795.sandboxTests.every((s) => s.pass) ? 'PASS' : 'FAIL'} (${st.w795.sandboxTests.length})`);
    console.log(`  r249 guard tests: ${st.guardTests.every((g) => g.pass) ? 'PASS' : 'FAIL'} (${st.guardTests.filter((g) => g.pass).length}/${st.guardTests.length}); prompt budgets fit 4096: ${st.promptBudgets.every((p) => p.fitsNumCtx4096) ? 'PASS' : 'FAIL'}`);
    for (const g of st.guardTests.filter((x) => !x.pass)) console.log(`  FAILED guard test: ${g.name}`);
    for (const p of st.promptBudgets.filter((x) => !x.fitsNumCtx4096)) console.log(`  FAILED prompt budget: ${p.task} estimate=${p.estimatedTokensInclOutput}`);
    return st.ok ? EXIT.OK : EXIT.ERROR;
  }

  if (args.mode === 'summarize') {
    const summary = summarizeEvidence(args.evidenceDir);
    const outPath = path.join(args.evidenceDir, 'run-summary.json');
    writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n');
    console.log(`wrote ${path.relative(REPO_ROOT, outPath)} (${summary.models.length} runs)`);
    return EXIT.OK;
  }

  if (!args.model || !MODEL_PROFILES[args.model]) {
    console.error(`--model must be one of: ${Object.keys(MODEL_PROFILES).join(', ')}`);
    return EXIT.USAGE;
  }
  const profile = profileFor(args.model);
  const slug = slugFor(args.model);

  if (args.mode === 'plan') {
    const snap = await collectSnapshot({ baseUrl: args.baseUrl, model: args.model, phase: 'plan' });
    const guard = evaluatePreflight(snap, args.model);
    console.log(JSON.stringify({ model: args.model, profile, snapshot: snap, guard }, null, 2));
    return guard.blocked ? EXIT.GUARD_BLOCKED : EXIT.OK;
  }

  // ---------------------------- RUN ----------------------------
  const evidenceDir = args.evidenceDir;
  const runDir = path.join(evidenceDir, 'runs');
  const rawDir = args.rawDir ? path.resolve(args.rawDir) : path.join(evidenceDir, 'raw', slug);
  const outPath = args.out ? path.resolve(args.out) : path.join(runDir, `${slug}.json`);
  mkdirSync(runDir, { recursive: true });
  mkdirSync(rawDir, { recursive: true });

  const startedAt = nowIso();
  const startedMs = Date.now();
  const budgetDeadline = startedMs + args.budgetMs;

  const selfTest = runHarnessSelfTest();
  let tasks = SUITE;
  if (args.tasks) {
    const wanted = new Set(args.tasks);
    const unknown = args.tasks.filter((id) => !SUITE.some((t) => t.id === id));
    if (unknown.length > 0) { console.error(`unknown task ids: ${unknown.join(', ')}`); return EXIT.USAGE; }
    tasks = SUITE.filter((t) => wanted.has(t.id));
  }

  const baseRecord = {
    schema: SCHEMA,
    harness: { name: 'qualify-local-models-r249.mjs', version: HARNESS_VERSION, gitHead: gitHead(), w795HarnessImported: 'scripts/local/qualify-local-model.mjs' },
    task: TASK,
    model: args.model,
    profile,
    settings: {
      num_ctx: args.numCtx, temperature: args.temperature, seed: args.seed, num_predict: 'per task cap (see tasks[].maxPredictTokens)',
      keep_alive: 0, stream: true, think: profile.think, requestTimeoutMs: 'task.timeoutMs * profile.timeoutFactor, capped by remaining budget',
      budgetMs: args.budgetMs, one_request_at_a_time: true, api: '/api/chat', base_url: args.baseUrl,
      systemPromptSha256: sha256(SYSTEM_PROMPT),
    },
    w795ComparableTaskIds: W795_TASK_IDS,
    r249ExtensionTaskIds: R249_EXTENSION_TASK_IDS,
    selfTest: { ok: selfTest.ok, suite: selfTest.suite, w795GuardTests: selfTest.w795.guardTests.length, r249GuardTests: selfTest.guardTests.length, promptBudgetAllFit: selfTest.promptBudgets.every((p) => p.fitsContext !== false && p.fitsNumCtx4096) },
  };

  // Always self-test first: never run inference against unvalidated oracles.
  if (!selfTest.ok) {
    const rec = { ...baseRecord, status: 'selftest_failed', runWindow: { startedAt, endedAt: nowIso(), durationMs: Date.now() - startedMs }, tasks: [], summary: summarizeTasks([]), verdict: buildVerdict({ status: 'selftest_failed', summary: summarizeTasks([]), model: args.model }), stopReason: { code: 'selftest_failed' } };
    writeFileSync(outPath, JSON.stringify(rec, null, 2) + '\n');
    console.error('self-test FAILED — no inference attempted');
    return EXIT.ERROR;
  }

  // Preflight guard (strict, model-specific). No inference unless it passes.
  const preflight = await collectSnapshot({ baseUrl: args.baseUrl, model: args.model, phase: 'preflight' });
  const guard = evaluatePreflight(preflight, args.model);
  const baselineProcs = listOllamaProcesses();
  const baselineOllamaRssBytes = baselineProcs.reduce((a, p) => a + p.rssBytes, 0);
  const baselineHarnessRssBytes = process.memoryUsage().rss;

  if (guard.blocked) {
    const rec = {
      ...baseRecord,
      status: 'resource_guard_blocked',
      runWindow: { startedAt, endedAt: nowIso(), durationMs: Date.now() - startedMs },
      resourceGuard: { profileName: profile.tier, preflight, policy: profile, initialEvaluation: guard, result: guard },
      tasks: tasks.map((t) => ({ ...taskRecordBase(t), executed: false, verdict: 'not_run_resource_guard' })),
      summary: summarizeTasks(tasks.map((t) => ({ ...t, executed: false, verdict: 'not_run_resource_guard', score: { passed: 0, total: t.checkNames.length, ratio: 0 }, checks: [] }))),
      verdict: buildVerdict({ status: 'resource_guard_blocked', summary: summarizeTasks([]), model: args.model }),
      stopReason: { code: 'resource_guard_blocked', detail: guard.reasons.map((r) => r.code) },
      note: 'Preflight resource guard blocked the run: NO model load and NO inference were performed.',
      limitations: limitationsFor(args.model, profile),
    };
    writeFileSync(outPath, JSON.stringify(rec, null, 2) + '\n');
    console.log(`RESOURCE_GUARD_BLOCKED ${args.model}: ${guard.reasons.map((r) => `${r.code} (observed ${JSON.stringify(r.observed)} vs ${r.limit})`).join('; ')}`);
    console.log(`wrote ${path.relative(REPO_ROOT, outPath)}`);
    return EXIT.GUARD_BLOCKED;
  }

  const cfg = {
    model: args.model,
    baseUrl: args.baseUrl,
    numCtx: args.numCtx,
    seed: args.seed,
    temperature: args.temperature,
    think: profile.think,
  };
  const ctx = { startedTaskIds: [] };
  const records = [];
  const midRunChecks = [];
  let stopReason = { code: 'completed' };
  let status = 'completed';

  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    if (i > 0) {
      // Mid-run safety floor between tasks (model should be unloaded; /api/ps must be empty).
      const snap = await collectSnapshot({ baseUrl: args.baseUrl, model: args.model, phase: `midrun-before-${task.id}`, measureIdle: false });
      const floor = evaluateMidRunFloor(snap, args.model, preflight);
      midRunChecks.push({ beforeTask: task.id, at: snap.at, availableMemoryGiB: snap.availableMemoryGiB, pressureFreePercent: snap.memoryPressureFreePercent, loadPerCore: snap.loadPerCore, swapUsedBytes: snap.swapUsedBytes, thermalWarningRecorded: snap.thermalWarningRecorded, ollamaPsEmpty: snap.ollamaPsEmpty, blocked: floor.blocked, reasons: floor.reasons.map((r) => r.code) });
      if (floor.blocked) {
        status = 'partial_execution';
        stopReason = { code: 'resource_guard_midrun', detail: floor.reasons.map((r) => r.code), taskId: task.id };
        break;
      }
    }
    const remaining = budgetDeadline - Date.now();
    if (remaining < 15000) {
      status = 'partial_execution';
      stopReason = { code: 'budget_exhausted', remainingMs: remaining, taskId: task.id };
      break;
    }
    const plannedTimeout = Math.round(task.timeoutMs * profile.timeoutFactor);
    const taskTimeout = Math.min(plannedTimeout, remaining);
    const rec = await executeTask(task, cfg, ctx, taskTimeout);
    records.push(rec);
    if (!rec.unload || rec.unload.empty !== true) {
      status = 'partial_execution';
      stopReason = { code: 'unload_not_verified', taskId: task.id, detail: rec.unload };
      break;
    }
    // Emit incremental progress to stderr (stdout stays clean for the final line).
    console.error(`[${args.model}] ${task.id}: ${rec.verdict} ${rec.score.passed}/${rec.score.total} (${rec.metrics.wallMs} ms, out ${rec.metrics.outputTokens ?? '?'} tok)`);
  }

  // Remaining tasks after a mid-run stop are explicitly not_run with a reason.
  const doneIds = new Set(records.map((r) => r.id));
  for (const task of tasks) {
    if (doneIds.has(task.id)) continue;
    const base = taskRecordBase(task);
    base.verdict = stopReason.code === 'budget_exhausted' ? 'not_run_budget' : stopReason.code === 'unload_not_verified' ? 'not_run_unload_not_verified' : 'not_run_resource_guard_midrun';
    base.checks = allFailed(task, `not run: ${base.verdict} (${stopReason.code})`);
    records.push(base);
  }

  // Final unload verification + after-run snapshot (does not load anything).
  const finalUnload = await unloadAndVerify({ baseUrl: args.baseUrl, model: args.model });
  const afterRun = await collectSnapshot({ baseUrl: args.baseUrl, model: args.model, phase: 'afterRun', measureIdle: true });

  const summary = summarizeTasks(records);
  const peakOverall = records.filter((r) => r.executed && r.resources).map((r) => r.resources);
  const baselineAfterUnload = listOllamaProcesses().reduce((a, p) => a + p.rssBytes, 0);

  const rec = {
    ...baseRecord,
    status,
    runWindow: { startedAt, endedAt: nowIso(), durationMs: Date.now() - startedMs },
    resourceGuard: {
      profileName: args.model,
      policy: profile,
      preflight,
      initialEvaluation: guard,
      midRunChecks,
      finalUnload,
      afterRun,
      note: 'Ollama runtime and models are shared with the user: the guard refuses to run when /api/ps is non-empty; only the selected model is loaded (keep_alive=0) and unloaded by this run.',
    },
    tasks: records,
    summary,
    verdict: null,
    stopReason,
    resourceTelemetry: {
      sampledIntervalMs: 600,
      baselineOllamaRssBytes,
      baselineProcs,
      harnessPeakRssBytes: Math.max(process.memoryUsage().rss, ...peakOverall.map((r) => r.harnessPeakRssBytes || 0)),
      harnessBaselineRssBytes: baselineHarnessRssBytes,
      ollamaRssAfterUnloadBytes: baselineAfterUnload,
      peakOllamaRssBytesAcrossTasks: peakOverall.length ? Math.max(...peakOverall.map((r) => r.peakOllamaRssBytes)) : baselineOllamaRssBytes,
      peakDeltaRssBytesAcrossTasks: peakOverall.length ? Math.max(...peakOverall.map((r) => r.deltaRssBytes)) : 0,
      peakRunnerRssBytesAcrossTasks: peakOverall.length ? Math.max(...peakOverall.map((r) => r.peakProcess?.rssBytes || 0)) : 0,
      minAvailableMemoryGiB: (() => { const v = peakOverall.map((r) => r.minAvailableMemoryGiB).filter((x) => typeof x === 'number'); return v.length ? Math.min(...v) : null; })(),
      maxCompressorGiB: (() => { const v = peakOverall.map((r) => r.peakCompressorGiB).filter((x) => typeof x === 'number'); return v.length ? Math.max(...v) : null; })(),
      maxSwapGrowthBytes: (() => { const v = peakOverall.map((r) => r.swapGrowthBytes).filter((x) => typeof x === 'number'); return v.length ? Math.max(...v) : null; })(),
      beforeRunAvailableMemoryGiB: preflight.availableMemoryGiB,
      afterRunAvailableMemoryGiB: afterRun.availableMemoryGiB,
      beforeRunLoadPerCore: preflight.loadPerCore,
      afterRunLoadPerCore: afterRun.loadPerCore,
    },
    limitations: limitationsFor(args.model, profile),
  };
  rec.verdict = buildVerdict({ status, summary, model: args.model });
  writeFileSync(outPath, JSON.stringify(rec, null, 2) + '\n');

  // Raw outputs: final content as returned (plus thinking when the model emitted it).
  const rawIndex = [];
  for (const t of records) {
    if (!t.executed) continue;
    const outFile = path.join(rawDir, `${t.id}.txt`);
    writeFileSync(outFile, t.finalText ?? '');
    const entry = { taskId: t.id, file: path.relative(REPO_ROOT, outFile), chars: t.responseChars, sha256: t.responseSha256 };
    if (t.thinkingText) {
      const thinkFile = path.join(rawDir, `${t.id}.thinking.txt`);
      writeFileSync(thinkFile, t.thinkingText);
      entry.thinkingFile = path.relative(REPO_ROOT, thinkFile);
      entry.thinkingChars = t.thinkingText.length;
      entry.thinkingSha256 = t.thinkingSha256;
    }
    rawIndex.push(entry);
  }
  writeFileSync(path.join(rawDir, 'index.json'), JSON.stringify({ model: args.model, runAt: rec.runWindow, rawOutputs: rawIndex }, null, 2) + '\n');

  console.log(`[${args.model}] ${status}: tasks ${summary.tasksExecuted}/${summary.tasksPlanned}, pass ${summary.pass}, partial ${summary.partial}, fail ${summary.fail}, timeout ${summary.timeout}, error ${summary.error}, not_run ${summary.not_run} | checks ${summary.checksPassed}/${summary.checksTotal} | verdict ${rec.verdict.code} | peakRSS ${(rec.resourceTelemetry.peakOllamaRssBytesAcrossTasks / GiB).toFixed(2)} GiB (delta ${(rec.resourceTelemetry.peakDeltaRssBytesAcrossTasks / GiB).toFixed(2)} GiB) | unloadEmpty=${finalUnload.empty}`);
  console.log(`wrote ${path.relative(REPO_ROOT, outPath)}`);
  return status === 'completed' ? EXIT.OK : EXIT.PARTIAL;
}

function gitHead() {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: REPO_ROOT, timeout: 5000 }).trim(); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Aggregate runs/*.json -> run-summary.json
// ---------------------------------------------------------------------------
export function summarizeEvidence(evidenceDir) {
  const runsDir = path.join(evidenceDir, 'runs');
  const files = existsSync(runsDir) ? readdirSync(runsDir).filter((f) => f.endsWith('.json')).sort() : [];
  const models = [];
  for (const f of files) {
    const r = JSON.parse(readFileSync(path.join(runsDir, f), 'utf8'));
    models.push({
      model: r.model,
      runFile: `runs/${f}`,
      status: r.status,
      verdictCode: r.verdict?.code ?? null,
      verdictText: r.verdict?.text ?? null,
      defaultRoutingRecommendation: r.verdict?.defaultRoutingRecommendation ?? null,
      digest: r.resourceGuard?.preflight?.modelDigest ?? null,
      runWindow: r.runWindow,
      guard: {
        blocked: (r.resourceGuard?.initialEvaluation ?? r.resourceGuard?.result)?.blocked ?? null,
        reasons: ((r.resourceGuard?.initialEvaluation ?? r.resourceGuard?.result)?.reasons ?? []).map((x) => x.code),
        policy: r.resourceGuard?.policy ?? null,
        preflightAvailableMemoryGiB: r.resourceGuard?.preflight?.availableMemoryGiB ?? null,
        preflightLoadPerCore: r.resourceGuard?.preflight?.loadPerCore ?? null,
        preflightCpuIdlePercent: r.resourceGuard?.preflight?.cpuIdlePercent ?? null,
        preflightPressureFreePercent: r.resourceGuard?.preflight?.memoryPressureFreePercent ?? null,
        preflightSwapUsedFraction: r.resourceGuard?.preflight?.swapUsedFraction ?? null,
        finalUnloadEmpty: r.resourceGuard?.finalUnload?.empty ?? null,
      },
      summary: r.summary,
      telemetry: r.resourceTelemetry ?? null,
      stopReason: r.stopReason,
    });
  }
  const order = Object.keys(MODEL_PROFILES);
  models.sort((a, b) => order.indexOf(a.model) - order.indexOf(b.model));
  return {
    schema: SUMMARY_SCHEMA,
    task: TASK,
    generatedAt: nowIso(),
    note: 'Aggregated from runs/*.json only (no values are typed by hand). n=1 per task; task-specific evidence only; no routing/runtime change.',
    suite: { w795Comparable: W795_TASK_IDS, r249Extensions: R249_EXTENSION_TASK_IDS },
    models,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then((code) => { process.exitCode = code; }).catch((err) => { console.error(err); process.exitCode = 1; });
}
