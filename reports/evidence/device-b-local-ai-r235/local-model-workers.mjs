#!/usr/bin/env node
// local-model-workers.mjs — bounded concurrency experiment against ONE locally loaded Ollama model.
//
// Task: DEVICE-B-LOCAL-AI-CONCURRENCY · tree tree-5b69afa374319480 · worker w818
//
// What this is
// ------------
// N independent **local model worker clients** (plain Node HTTP clients, no DSH session, no
// agent account, no cloud) each send a real Vanthor repository task to the SAME Ollama model
// instance at the same time. It measures wall time, per-request latency, token throughput,
// request-interval overlap, memory/CPU/load samples, /api/ps state (one model, CPU only) and
// grades every output with a deterministic oracle.
//
// Bounds / safety
// ---------------
//   * BASE_URL must be loopback (127.0.0.1 / localhost / ::1). No non-loopback endpoint accepted.
//   * One model, num_ctx fixed, temperature 0, fixed seed, capped num_predict, hard timeout.
//   * Escalation stops if any request fails/times out or available memory falls below the floor
//     (default 4 GiB, the device-b scheduler floor).
//   * It never loads a second model and never calls /api/pull. It does NOT unload/stop the server
//     (the operator does that explicitly after capturing evidence).
//
// Usage (run on Device B):
//   /usr/local/bin/node local-model-workers.mjs --tasks ./tasks.json --out ./run-evidence.json
//   /usr/local/bin/node local-model-workers.mjs --self-test --tasks ./tasks.json
//
// Exit codes: 0 experiment completed (quality verdicts may fail), 2 usage/preflight problem, 1 error.

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import vm from 'node:vm';

const SCHEMA = 'shall.device-b-local-ai-concurrency.evidence.v1';
const KEEP_ALIVE = '5m';
const SYSTEM_PROMPT =
  'You are a precise local software-engineering worker running on one shared on-device model. Follow the requested output format exactly. Do not invent facts.';

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (k.includes('=')) {
      const [kk, ...rest] = k.split('=');
      out[kk] = rest.join('=');
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      out[k] = argv[++i];
    } else {
      out[k] = true;
    }
  }
  return out;
}

const ARGS = parseArgs(process.argv.slice(2));
const SELF_TEST = Boolean(ARGS['self-test']);

const BASE_URL = String(ARGS['base-url'] ?? 'http://127.0.0.1:11500').replace(/\/+$/, '');
const MODEL = String(ARGS.model ?? 'qwen2.5:0.5b');
const TASKS_PATH = path.resolve(String(ARGS.tasks ?? './tasks.json'));
const OUT_PATH = path.resolve(String(ARGS.out ?? './run-evidence.json'));
const NUM_CTX = Number(ARGS['num-ctx'] ?? 2048);
const SEED = Number(ARGS.seed ?? 42);
const TIMEOUT_MS = Number(ARGS['timeout-ms'] ?? 240000);
const SAMPLE_MS = Number(ARGS['sample-ms'] ?? 500);
const MIN_AVAILABLE_BYTES = Number(ARGS['min-available-gb'] ?? 4) * 2 ** 30;
const LEVELS = String(ARGS.levels ?? '1,2,3,4')
  .split(',')
  .map(Number)
  .filter((n) => Number.isInteger(n) && n > 0 && n <= 8);
const WARMUP = ARGS.warmup !== 'false';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (n) => Math.round(n);
const nowIso = () => new Date().toISOString();

function die(code, msg) {
  console.error(msg);
  process.exit(code);
}

// ---------------------------------------------------------------------------
// Local host telemetry (macOS userland tools only)
// ---------------------------------------------------------------------------

function safeExec(cmd, args, timeout = 30000) {
  try {
    const stdout = execFileSync(cmd, args, { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024 });
    return { ok: true, stdout };
  } catch (e) {
    return {
      ok: false,
      stdout: e.stdout ? e.stdout.toString() : '',
      stderr: e.stderr ? e.stderr.toString() : '',
      error: String(e.message).slice(0, 400),
    };
  }
}

function parseVmStat(text) {
  const m = text.match(/page size of (\d+) bytes/);
  const pageSize = m ? Number(m[1]) : 4096;
  const pages = {};
  for (const line of text.split('\n')) {
    const mm = line.match(/^([^:]+):\s+(\d+)\.?\s*$/);
    if (mm) pages[mm[1].trim()] = Number(mm[2]);
  }
  const availablePages =
    (pages['Pages free'] ?? 0) +
    (pages['Pages inactive'] ?? 0) +
    (pages['Pages speculative'] ?? 0) +
    (pages['Pages purgeable'] ?? 0);
  return { pageSize, pages, availableBytes: availablePages * pageSize };
}

function listOllamaProcs() {
  const r = safeExec('/bin/ps', ['-axo', 'pid=,rss=,pcpu=,etime=,command='], 15000);
  if (!r.ok) return [];
  const rows = [];
  for (const line of r.stdout.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const command = m[5];
    if (!/vanthor\/ai\/ollama|ollama serve|llama-server/.test(command)) continue;
    if (/bash -c|ssh |ps -axo|grep/.test(command)) continue;
    rows.push({
      pid: Number(m[1]),
      rssKb: Number(m[2]),
      rssMb: Math.round(Number(m[2]) / 1024),
      cpuPercent: Number(m[3]),
      etime: m[4],
      command: command.slice(0, 260),
    });
  }
  return rows;
}

function fullMemorySnapshot() {
  const vm = safeExec('/usr/bin/vm_stat', []);
  const parsed = vm.ok ? parseVmStat(vm.stdout) : null;
  const swap = safeExec('/usr/sbin/sysctl', ['-n', 'vm.swapusage']);
  const pressure = safeExec('/usr/bin/memory_pressure', ['-Q']);
  return {
    at: nowIso(),
    loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
    totalMemBytes: os.totalmem(),
    availableBytes: parsed ? parsed.availableBytes : null,
    availableGb: parsed ? Number((parsed.availableBytes / 2 ** 30).toFixed(2)) : null,
    vmStat: parsed ?? { error: vm.error },
    swap: swap.ok ? swap.stdout.trim() : swap.error,
    memoryPressure: pressure.ok ? pressure.stdout.trim() : pressure.error,
    ollamaProcs: listOllamaProcs(),
  };
}

function fastSnapshot() {
  const vm = safeExec('/usr/bin/vm_stat', [], 5000);
  const parsed = vm.ok ? parseVmStat(vm.stdout) : null;
  return {
    at: nowIso(),
    tMs: round(performance.now()),
    loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
    availableBytes: parsed ? parsed.availableBytes : null,
    ollamaProcs: listOllamaProcs(),
  };
}

function startSampler(intervalMs) {
  const samples = [];
  let stopped = false;
  const take = () => {
    if (stopped) return;
    samples.push(fastSnapshot());
  };
  take();
  const timer = setInterval(take, intervalMs);
  return {
    samples,
    stop() {
      stopped = true;
      clearInterval(timer);
      samples.push(fastSnapshot());
      return samples;
    },
  };
}

// ---------------------------------------------------------------------------
// HTTP (loopback only)
// ---------------------------------------------------------------------------

async function httpJson(method, route, body, timeoutMs = 30000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(BASE_URL + route, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* leave json null */
    }
    return { status: res.status, ok: res.ok, json, text: text.slice(0, 50000) };
  } catch (e) {
    return { status: 0, ok: false, json: null, text: '', error: String(e && e.message ? e.message : e).slice(0, 300) };
  } finally {
    clearTimeout(t);
  }
}

// ---------------------------------------------------------------------------
// Deterministic oracles
// ---------------------------------------------------------------------------

function check(name, ok, detail) {
  return { name, ok: Boolean(ok), detail: String(detail).slice(0, 500) };
}

function j(v) {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.slice(0, 300);
  } catch {
    return String(v);
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function extractJsonObject(text) {
  if (typeof text !== 'string') return { ok: false, error: 'no text' };
  const raw = text.trim();
  const fence = raw.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  const candidates = [];
  if (fence) candidates.push(fence[1].trim());
  candidates.push(raw);
  for (const c of candidates) {
    try {
      const v = JSON.parse(c);
      if (isPlainObject(v)) return { ok: true, value: v, source: c === raw ? 'direct' : 'fence' };
    } catch {
      /* try next */
    }
  }
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try {
      const v = JSON.parse(raw.slice(a, b + 1));
      if (isPlainObject(v)) return { ok: true, value: v, source: 'brace_slice' };
    } catch (e) {
      return { ok: false, error: String(e.message).slice(0, 300), raw: raw.slice(0, 400) };
    }
  }
  return { ok: false, error: 'no JSON object found', raw: raw.slice(0, 400) };
}

function wordCount(s) {
  return String(s).trim().split(/\s+/).filter(Boolean).length;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function gradeSummaryJson(oracle, v) {
  const checks = [];
  const got = Object.keys(v).sort();
  const req = [...oracle.requiredKeys].sort();
  checks.push(check('exact_keys', sameJson(got, req), `got keys: ${got.join(',')}`));
  checks.push(check('path', v.path === oracle.expected.path, `got ${j(v.path)}`));
  const lang = typeof v.language === 'string' ? v.language.toLowerCase() : '';
  checks.push(check('language', lang === 'javascript' || lang === 'js', `got ${j(v.language)}`));
  checks.push(check('loc', Number.isInteger(v.loc) && v.loc === oracle.expected.loc, `got ${j(v.loc)} expected ${oracle.expected.loc}`));
  checks.push(check('exports', sameJson(v.exports, oracle.expected.exports), `got ${j(v.exports)}`));
  const purpose = typeof v.purpose === 'string' ? v.purpose : '';
  const words = wordCount(purpose);
  const pats = (oracle.purposePatterns ?? []).map((p) => new RegExp(p, 'i'));
  const patOk = pats.every((p) => p.test(purpose));
  checks.push(check('purpose', words >= 5 && words <= 45 && patOk, `words=${words} patterns=${patOk} got ${j(purpose).slice(0, 200)}`));
  return { pass: checks.every((c) => c.ok), jsonParsed: true, checks };
}

function gradeStructuredExtraction(oracle, v) {
  const checks = [];
  const got = Object.keys(v).sort();
  const req = [...oracle.requiredKeys].sort();
  checks.push(check('exact_keys', sameJson(got, req), `got keys: ${got.join(',')}`));
  for (const [k, expected] of Object.entries(oracle.expected)) {
    checks.push(check(k, sameJson(v[k], expected), `got ${j(v[k])} expected ${j(expected)}`));
  }
  return { pass: checks.every((c) => c.ok), jsonParsed: true, checks };
}

function gradeReviewPrep(oracle, v) {
  const checks = [];
  const got = Object.keys(v).sort();
  const req = [...oracle.requiredKeys].sort();
  checks.push(check('exact_keys', sameJson(got, req), `got keys: ${got.join(',')}`));
  const summary = typeof v.summary === 'string' ? v.summary : '';
  const words = wordCount(summary);
  const pats = (oracle.summaryPatterns ?? []).map((p) => new RegExp(p, 'i'));
  checks.push(
    check('summary', words >= 5 && words <= 45 && pats.every((p) => p.test(summary)), `words=${words} got ${j(summary).slice(0, 200)}`),
  );
  checks.push(check('env_vars', sameJson(v.env_vars, oracle.expected.env_vars), `got ${j(v.env_vars)}`));
  checks.push(check('imports', sameJson(v.imports, oracle.expected.imports), `got ${j(v.imports)}`));
  checks.push(
    check(
      'missing_passphrase_exit_code',
      v.missing_passphrase_exit_code === oracle.expected.missing_passphrase_exit_code,
      `got ${j(v.missing_passphrase_exit_code)}`,
    ),
  );
  const risks = Array.isArray(v.review_risks) ? v.review_risks : null;
  const riskText = risks ? risks.join(' ') : '';
  const riskPat = new RegExp(oracle.riskPattern, 'i');
  const risksOk =
    risks !== null &&
    risks.length >= 1 &&
    risks.length <= 2 &&
    risks.every((r) => typeof r === 'string' && r.trim().length >= 8) &&
    riskPat.test(riskText);
  checks.push(check('review_risks', risksOk, `got ${j(v.review_risks).slice(0, 250)}`));
  return { pass: checks.every((c) => c.ok), jsonParsed: true, checks };
}

function gradeCodegen(oracle, output) {
  const checks = [];
  const fence = output.match(/```(?:js|javascript|mjs)?\s*\n([\s\S]*?)```/i) || output.match(/```\s*\n?([\s\S]*?)```/);
  const code = fence ? fence[1] : output;
  checks.push(check('fenced_code_block', Boolean(fence), fence ? 'found' : 'no fenced block; raw text evaluated for behaviour only'));
  checks.push(check('has_function', /function\s+normalizeLanguage\s*\(/.test(code), 'contains normalizeLanguage declaration'));

  const normalized = code
    .replace(/\bexport\s+default\s+function\s+/g, 'function ')
    .replace(/\bexport\s+async\s+function\s+/g, 'async function ')
    .replace(/\bexport\s+function\s+/g, 'function ')
    .replace(/\bexport\s+(const|let|var)\s+/g, '$1 ')
    .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '');

  let fn = null;
  try {
    fn = vm.runInNewContext(
      '"use strict";\n' + normalized + '\n; (typeof normalizeLanguage === "function") ? normalizeLanguage : undefined;',
      Object.create(null),
      { timeout: 1000 },
    );
    checks.push(check('evaluates', true, 'evaluated in vm.runInNewContext (1000 ms timeout, no node globals)'));
  } catch (e) {
    checks.push(check('evaluates', false, String(e && e.message ? e.message : e).slice(0, 300)));
  }
  if (typeof fn !== 'function') {
    checks.push(check('is_function', false, `typeof normalizeLanguage = ${typeof fn}`));
    return { pass: false, behaviorPass: false, candidateCode: code.slice(0, 4000), checks };
  }
  checks.push(check('is_function', true, 'typeof normalizeLanguage === "function"'));
  const tests = [];
  let passed = 0;
  for (const t of oracle.tests) {
    let actual;
    let error = null;
    try {
      actual = fn(t.input);
    } catch (e) {
      error = String(e && e.message ? e.message : e).slice(0, 200);
    }
    const ok = error === null && Object.is(actual, t.expected);
    if (ok) passed++;
    tests.push({
      label: t.label,
      input: typeof t.input === 'string' ? t.input.slice(0, 80) : t.input,
      expected: typeof t.expected === 'string' ? t.expected.slice(0, 80) : t.expected,
      actual: typeof actual === 'string' ? actual.slice(0, 80) : actual === undefined ? '<undefined>' : actual,
      ok,
      error,
    });
  }
  checks.push(check('oracle_tests', passed === oracle.tests.length, `${passed}/${oracle.tests.length} tests passed`));
  return {
    pass: checks.every((c) => c.ok),
    behaviorPass: passed === oracle.tests.length,
    candidateCode: code.slice(0, 4000),
    tests,
    checks,
  };
}

function grade(task, output) {
  const oracle = task.oracle;
  if (oracle.kind === 'codegen_normalize_language') return gradeCodegen(oracle, output);
  const ext = extractJsonObject(output);
  if (!ext.ok) {
    return {
      pass: false,
      jsonParsed: false,
      jsonSource: null,
      checks: [check('valid_json', false, ext.error)],
      rawHead: typeof output === 'string' ? output.slice(0, 400) : String(output),
    };
  }
  let g;
  if (oracle.kind === 'summary_json') g = gradeSummaryJson(oracle, ext.value);
  else if (oracle.kind === 'structured_extraction') g = gradeStructuredExtraction(oracle, ext.value);
  else if (oracle.kind === 'review_prep') g = gradeReviewPrep(oracle, ext.value);
  else return { pass: false, jsonParsed: true, checks: [check('oracle', false, `unknown oracle kind ${oracle.kind}`)] };
  return { ...g, jsonSource: ext.source };
}

// ---------------------------------------------------------------------------
// One worker request (streaming /api/chat)
// ---------------------------------------------------------------------------

async function runOne(task, meta) {
  const startMs = performance.now();
  const startedAt = nowIso();
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, TIMEOUT_MS);

  const rec = {
    taskId: task.id,
    title: task.title,
    level: meta.level,
    batchId: meta.batchId,
    slot: meta.slot,
    startedAt,
    startMs: round(startMs),
    endMs: null,
    durationMs: null,
    status: 'error',
    error: null,
    httpStatus: null,
    firstTokenMs: null,
    chunkCount: 0,
    promptEvalCount: null,
    evalCount: null,
    totalDurationNs: null,
    loadDurationNs: null,
    promptEvalDurationNs: null,
    evalDurationNs: null,
    evalTokensPerSec: null,
    doneReason: null,
    output: '',
    grade: null,
  };

  try {
    const res = await fetch(BASE_URL + '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: task.prompt },
        ],
        stream: true,
        options: {
          num_ctx: NUM_CTX,
          temperature: 0,
          seed: SEED,
          num_predict: task.maxTokens ?? 320,
          top_k: 40,
          top_p: 0.9,
          repeat_penalty: 1.1,
        },
        keep_alive: KEEP_ALIVE,
      }),
      signal: ac.signal,
    });
    rec.httpStatus = res.status;

    if (!res.ok) {
      let errText = '';
      try {
        errText = await res.text();
      } catch {
        /* ignore */
      }
      rec.error = `HTTP ${res.status}: ${errText.slice(0, 500)}`;
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let first = false;

      const handleLine = (line) => {
        const t = line.trim();
        if (!t) return;
        let obj;
        try {
          obj = JSON.parse(t);
        } catch {
          rec.error = `bad_json_line: ${t.slice(0, 160)}`;
          return;
        }
        if (obj.error) rec.error = String(obj.error).slice(0, 500);
        const piece = obj.message && typeof obj.message.content === 'string' ? obj.message.content : '';
        if (piece) {
          if (!first) {
            first = true;
            rec.firstTokenMs = round(performance.now() - startMs);
          }
          rec.chunkCount += 1;
          rec.output += piece;
        }
        if (obj.done) {
          rec.doneReason = obj.done_reason ?? null;
          rec.totalDurationNs = obj.total_duration ?? null;
          rec.loadDurationNs = obj.load_duration ?? null;
          rec.promptEvalCount = obj.prompt_eval_count ?? null;
          rec.promptEvalDurationNs = obj.prompt_eval_duration ?? null;
          rec.evalCount = obj.eval_count ?? null;
          rec.evalDurationNs = obj.eval_duration ?? null;
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          handleLine(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      }
      if (buf.trim()) handleLine(buf);

      rec.status = rec.error ? 'error' : 'ok';
    }
  } catch (e) {
    rec.error = timedOut ? `timeout after ${TIMEOUT_MS} ms` : `request failed: ${String(e && e.message ? e.message : e).slice(0, 300)}`;
    rec.status = 'error';
  } finally {
    clearTimeout(timer);
  }

  rec.endMs = round(performance.now());
  rec.durationMs = round(rec.endMs - startMs);
  rec.completedAt = nowIso();
  if (rec.evalCount !== null && rec.evalDurationNs > 0) {
    rec.evalTokensPerSec = Number(((rec.evalCount / rec.evalDurationNs) * 1e9).toFixed(2));
  }
  rec.grade = grade(task, rec.output);
  return rec;
}

// ---------------------------------------------------------------------------
// Concurrency / summary arithmetic
// ---------------------------------------------------------------------------

function sweepMaxConcurrent(intervals) {
  const events = [];
  for (const r of intervals) {
    events.push([r.startMs, 1]);
    events.push([r.endMs, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let cur = 0;
  let max = 0;
  for (const [, d] of events) {
    cur += d;
    if (cur > max) max = cur;
  }
  return max;
}

function summarizeBatch(recs, wallMs) {
  const sumReqMs = recs.reduce((s, r) => s + r.durationMs, 0);
  const pairs = [];
  for (let i = 0; i < recs.length; i++) {
    for (let k = i + 1; k < recs.length; k++) {
      const a = recs[i];
      const b = recs[k];
      const overlap = Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs);
      if (overlap > 0) pairs.push({ a: a.taskId, b: b.taskId, overlapMs: round(overlap) });
    }
  }
  return {
    wallMs: round(wallMs),
    sumRequestMs: sumReqMs,
    speedup: Number((sumReqMs / wallMs).toFixed(2)),
    maxConcurrent: sweepMaxConcurrent(recs),
    overlappingPairs: pairs.length,
    pairs,
  };
}

function summarizeLevel(levelRec) {
  const recs = levelRec.batches.flatMap((b) => b.requests);
  const wallMs = levelRec.batches.reduce((s, b) => s + (b.summary ? b.summary.wallMs : 0), 0);
  const sumReqMs = recs.reduce((s, r) => s + r.durationMs, 0);
  const okRecs = recs.filter((r) => r.status === 'ok');
  const outputTokens = okRecs.reduce((s, r) => s + (r.evalCount ?? 0), 0);
  const promptTokens = okRecs.reduce((s, r) => s + (r.promptEvalCount ?? 0), 0);
  const sumEvalDurationNs = okRecs.reduce((s, r) => s + (r.evalDurationNs ?? 0), 0);
  return {
    level: levelRec.level,
    batches: levelRec.batches.length,
    wallMs,
    sumRequestMs: sumReqMs,
    speedup: Number((sumReqMs / wallMs).toFixed(2)),
    maxConcurrent: Math.max(...levelRec.batches.map((b) => b.summary.maxConcurrent)),
    requests: recs.length,
    okRequests: okRecs.length,
    failedRequests: recs.length - okRecs.length,
    outputTokens,
    promptTokens,
    aggregateOutputTokensPerSec: wallMs > 0 ? Number(((outputTokens / wallMs) * 1000).toFixed(2)) : null,
    aggregateEvalTokensPerSec: sumEvalDurationNs > 0 ? Number(((outputTokens / sumEvalDurationNs) * 1e9).toFixed(2)) : null,
    sumEvalDurationNs,
    meanRequestDurationMs: Math.round(sumReqMs / recs.length),
    meanEvalTokensPerSec: (() => {
      const withRate = okRecs.filter((r) => r.evalTokensPerSec !== null);
      return withRate.length ? Number((withRate.reduce((s, r) => s + r.evalTokensPerSec, 0) / withRate.length).toFixed(2)) : null;
    })(),
    qualityPass: recs.filter((r) => r.grade && r.grade.pass).length,
    qualityPassFraction: recs.length ? Number((recs.filter((r) => r.grade && r.grade.pass).length / recs.length).toFixed(2)) : 0,
    requestStatuses: recs.map((r) => ({ taskId: r.taskId, slot: r.slot, status: r.status, durationMs: r.durationMs, pass: Boolean(r.grade && r.grade.pass) })),
  };
}

// ---------------------------------------------------------------------------
// Self-test (oracles only, no network)
// ---------------------------------------------------------------------------

function goldAnswer(task) {
  const o = task.oracle;
  if (o.kind === 'summary_json') {
    return JSON.stringify({
      path: o.expected.path,
      language: 'javascript',
      loc: o.expected.loc,
      exports: o.expected.exports,
      purpose: 'Escaping and link-safety helpers for safe HTML output.',
    });
  }
  if (o.kind === 'structured_extraction') return JSON.stringify(o.expected);
  if (o.kind === 'review_prep') {
    return JSON.stringify({
      summary: 'Creates an encrypted local backup using the passphrase from the environment and lists retained archives.',
      env_vars: o.expected.env_vars,
      imports: o.expected.imports,
      missing_passphrase_exit_code: o.expected.missing_passphrase_exit_code,
      review_risks: ['The passphrase is read from an environment variable and could leak.'],
    });
  }
  if (o.kind === 'codegen_normalize_language') {
    return [
      '```js',
      'export function normalizeLanguage(value) {',
      "  if (typeof value !== 'string') return '';",
      '  const language = value.trim().toLowerCase();',
      '  return /^[a-z0-9][a-z0-9_+#.-]{0,31}$/.test(language) ? language : \'\';',
      '}',
      '```',
    ].join('\n');
  }
  throw new Error('unknown oracle kind ' + o.kind);
}

function selfTest(tasksDoc) {
  let failures = 0;
  for (const task of tasksDoc.tasks) {
    const gold = grade(task, goldAnswer(task));
    if (!gold.pass) {
      failures++;
      console.error(`SELFTEST FAIL gold ${task.id}: ${JSON.stringify(gold.checks.filter((c) => !c.ok))}`);
    } else {
      console.log(`SELFTEST gold PASS ${task.id}`);
    }
    let bad;
    if (task.oracle.kind === 'codegen_normalize_language') {
      bad = '```js\nexport function normalizeLanguage(value) { return typeof value === "string" ? value.trim().toLowerCase() : ""; }\n```';
    } else {
      const obj = JSON.parse(goldAnswer(task));
      const firstKey = Object.keys(obj)[0];
      delete obj[firstKey];
      bad = JSON.stringify(obj);
    }
    const badGrade = grade(task, bad);
    if (badGrade.pass) {
      failures++;
      console.error(`SELFTEST FAIL bad ${task.id}: was accepted`);
    } else {
      console.log(`SELFTEST bad REJECTED ${task.id}`);
    }
  }
  console.log(failures === 0 ? 'SELFTEST OK' : `SELFTEST FAILED (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function assertLoopback() {
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(BASE_URL)) {
    die(2, `refusing non-loopback base URL: ${BASE_URL}`);
  }
}

function hostInfo() {
  const uname = safeExec('/usr/bin/uname', ['-a']);
  const sw = safeExec('/usr/bin/sw_vers', []);
  return {
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    cpus: (os.cpus() || []).slice(0, 1).map((c) => c.model),
    cpuCount: os.cpus().length,
    totalMemBytes: os.totalmem(),
    node: process.version,
    execPath: process.execPath,
    uname: uname.ok ? uname.stdout.trim() : uname.error,
    swVers: sw.ok ? sw.stdout.trim() : sw.error,
  };
}

const tasksDoc = JSON.parse(readFileSync(TASKS_PATH, 'utf8'));
const tasks = tasksDoc.tasks;
if (SELF_TEST) selfTest(tasksDoc);
assertLoopback();

const run = {
  schema: SCHEMA,
  task: tasksDoc.task ?? 'DEVICE-B-LOCAL-AI-CONCURRENCY',
  tree: tasksDoc.tree ?? 'tree-5b69afa374319480',
  worker: tasksDoc.worker ?? 'w818-device-b-local-ai',
  commit: tasksDoc.commit ?? null,
  generatedAt: nowIso(),
  host: hostInfo(),
  config: {
    baseUrl: BASE_URL,
    model: MODEL,
    numCtx: NUM_CTX,
    seed: SEED,
    temperature: 0,
    topK: 40,
    topP: 0.9,
    repeatPenalty: 1.1,
    keepAlive: KEEP_ALIVE,
    timeoutMs: TIMEOUT_MS,
    levels: LEVELS,
    minAvailableGb: Number((MIN_AVAILABLE_BYTES / 2 ** 30).toFixed(2)),
    sampleMs: SAMPLE_MS,
    stream: true,
    systemPrompt: SYSTEM_PROMPT,
    taskIds: tasks.map((t) => t.id),
    maxTokens: Object.fromEntries(tasks.map((t) => [t.id, t.maxTokens])),
    tasksSha256: null,
  },
  preflight: {},
  baseline: null,
  warmup: null,
  psAfterWarmup: null,
  levels: [],
  stopReason: null,
  final: {},
  summary: {},
};

run.config.tasksSha256 = (() => {
  try {
    return execFileSync('/usr/bin/shasum', ['-a', '256', TASKS_PATH], { encoding: 'utf8' }).split(/\s/)[0];
  } catch {
    return null;
  }
})();

function writeOut() {
  writeFileSync(OUT_PATH, JSON.stringify(run, null, 2));
}

async function boundary() {
  const ps = await httpJson('GET', '/api/ps', undefined, 15000);
  return { at: nowIso(), memory: fullMemorySnapshot(), ps: ps.json ?? { error: ps.error ?? ps.text } };
}

async function main() {
  console.log(`[w818] local-model-workers: base=${BASE_URL} model=${MODEL} num_ctx=${NUM_CTX} levels=${LEVELS.join(',')} tasks=${tasks.length}`);

  const version = await httpJson('GET', '/api/version', undefined, 15000);
  const tags = await httpJson('GET', '/api/tags', undefined, 15000);
  const ps0 = await httpJson('GET', '/api/ps', undefined, 15000);
  run.preflight = { version: version.json ?? version, tags: tags.json ?? tags, ps: ps0.json ?? ps0 };
  if (!version.ok) die(2, `Ollama not reachable at ${BASE_URL}: ${version.error ?? version.text}`);
  const models = (tags.json && tags.json.models) || [];
  const m = models.find((x) => x.name === MODEL || x.model === MODEL);
  if (!m) die(2, `model ${MODEL} not listed by /api/tags (${models.map((x) => x.name).join(', ')})`);
  run.preflight.modelDigest = m.digest;
  run.preflight.modelDetails = m.details;
  run.preflight.capabilities = m.capabilities ?? null;
  run.baseline = fullMemorySnapshot();
  writeOut();

  if (WARMUP) {
    const t0 = performance.now();
    const startedAt = nowIso();
    const w = await httpJson(
      'POST',
      '/api/generate',
      {
        model: MODEL,
        prompt: 'Reply with the single word: ready',
        stream: false,
        options: { num_ctx: NUM_CTX, num_predict: 8, temperature: 0, seed: SEED },
        keep_alive: KEEP_ALIVE,
      },
      TIMEOUT_MS,
    );
    run.warmup = {
      startedAt,
      wallMs: round(performance.now() - t0),
      status: w.status,
      ok: w.ok,
      response: w.json
        ? {
            response: w.json.response,
            done: w.json.done,
            done_reason: w.json.done_reason,
            total_duration: w.json.total_duration,
            load_duration: w.json.load_duration,
            prompt_eval_count: w.json.prompt_eval_count,
            eval_count: w.json.eval_count,
            eval_duration: w.json.eval_duration,
          }
        : null,
      error: w.error ?? (w.ok ? null : w.text.slice(0, 500)),
    };
    const psW = await httpJson('GET', '/api/ps', undefined, 15000);
    run.psAfterWarmup = psW.json ?? { error: psW.error ?? psW.text };
    writeOut();
    if (!w.ok || !w.json || w.json.error) {
      run.stopReason = 'warmup_failed: ' + String(run.warmup.error ?? (w.json && w.json.error));
      writeOut();
      die(1, `warmup failed: ${run.stopReason}`);
    }
    console.log(`[w818] warmup ok (${run.warmup.wallMs} ms); ps shows ${(run.psAfterWarmup.models || []).length} model(s)`);
  }

  let stop = false;
  for (const level of LEVELS) {
    if (stop) break;
    const beforeLevel = await boundary();
    if (beforeLevel.memory.availableBytes !== null && beforeLevel.memory.availableBytes < MIN_AVAILABLE_BYTES) {
      run.stopReason = `memory_floor_before_level_${level}: available ${beforeLevel.memory.availableBytes} < ${MIN_AVAILABLE_BYTES}`;
      break;
    }
    const levelRec = {
      level,
      startedAt: nowIso(),
      batches: [],
      beforeLevel,
      afterLevel: null,
      summary: null,
    };
    run.levels.push(levelRec);
    const batches = [];
    for (let i = 0; i < tasks.length; i += level) batches.push(tasks.slice(i, i + level));

    for (let bi = 0; bi < batches.length; bi++) {
      const batchTasks = batches[bi];
      const batchId = `L${level}B${bi + 1}`;
      const before = await boundary();
      const sampler = startSampler(SAMPLE_MS);
      const t0 = performance.now();
      console.log(`[w818] level ${level} batch ${bi + 1}/${batches.length}: ${batchTasks.map((t) => t.id).join(', ')}`);
      const recs = await Promise.all(batchTasks.map((task, idx) => runOne(task, { level, batchId, slot: idx })));
      const wallMs = performance.now() - t0;
      const samples = sampler.stop();
      const after = await boundary();
      const summary = summarizeBatch(recs, wallMs);
      const batchRec = {
        batchId,
        level,
        taskIds: batchTasks.map((t) => t.id),
        before,
        after,
        summary,
        samplerSamples: samples,
        requests: recs,
      };
      levelRec.batches.push(batchRec);
      console.log(
        `[w818]   wall=${summary.wallMs}ms sumReq=${summary.sumRequestMs}ms speedup=${summary.speedup} maxConcurrent=${summary.maxConcurrent} ` +
          `quality=${recs.filter((r) => r.grade && r.grade.pass).length}/${recs.length}`,
      );
      writeOut();
    }

    levelRec.afterLevel = await boundary();
    levelRec.finishedAt = nowIso();
    levelRec.summary = summarizeLevel(levelRec);
    writeOut();

    const recs = levelRec.batches.flatMap((b) => b.requests);
    const failed = recs.filter((r) => r.status !== 'ok');
    const avail = levelRec.afterLevel.memory.availableBytes;
    if (failed.length > 0) {
      run.stopReason = `request_failure_at_level_${level}: ${failed.length}/${recs.length} failed; escalation stopped`;
      stop = true;
    } else if (avail !== null && avail < MIN_AVAILABLE_BYTES) {
      run.stopReason = `memory_floor_after_level_${level}: available ${avail} < ${MIN_AVAILABLE_BYTES}; escalation stopped`;
      stop = true;
    }
    writeOut();
  }

  const psFinal = await httpJson('GET', '/api/ps', undefined, 15000);
  run.final = {
    at: nowIso(),
    ps: psFinal.json ?? { error: psFinal.error ?? psFinal.text },
    memory: fullMemorySnapshot(),
  };
  run.summary = {
    levelsTested: run.levels.map((l) => l.level),
    stopReason: run.stopReason,
    maxLevelCompleted: run.levels.length ? Math.max(...run.levels.map((l) => l.level)) : 0,
    totalRequests: run.levels.reduce((s, l) => s + l.summary.requests, 0),
    totalOkRequests: run.levels.reduce((s, l) => s + l.summary.okRequests, 0),
    levels: run.levels.map((l) => ({
      level: l.level,
      wallMs: l.summary.wallMs,
      speedup: l.summary.speedup,
      maxConcurrent: l.summary.maxConcurrent,
      okRequests: l.summary.okRequests,
      requests: l.summary.requests,
      aggregateOutputTokensPerSec: l.summary.aggregateOutputTokensPerSec,
      aggregateEvalTokensPerSec: l.summary.aggregateEvalTokensPerSec,
      meanEvalTokensPerSec: l.summary.meanEvalTokensPerSec,
      qualityPass: l.summary.qualityPass,
      qualityPassFraction: l.summary.qualityPassFraction,
    })),
    finalPsModels: ((run.final.ps && run.final.ps.models) || []).map((x) => ({
      name: x.name,
      size: x.size,
      size_vram: x.size_vram,
      context_length: x.context_length,
      digest: x.digest,
    })),
  };
  writeOut();
  console.log(`[w818] done. stopReason=${run.stopReason ?? 'none'}`);
  console.log(JSON.stringify(run.summary, null, 2));
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : String(e));
  process.exit(1);
});
