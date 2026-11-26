// Benchmark runner — executes fixtures against a local model through an
// injected client (OllamaClient in production, stub in tests) and runs every
// check in a real Node.js child process. Produces verified-level evidence
// with measured performance metrics (§62, §70).

import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { extractCode, stripGoMain } from './fixtures.js';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';

// User-space Go toolchain (same pattern as the Ollama install); PATH fallback.
const GO_DEFAULT = join(homedir(), 'Library/Application Support/shall-control-center/tools/go/bin/go');
export const GO_BIN = process.env.SHALL_GO_BIN ?? (existsSync(GO_DEFAULT) ? GO_DEFAULT : 'go');

export function runCheck({ code, entry, check, timeoutMs, runtime = 'node' }) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-bench-'));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  writeFileSync(join(dir, entry), code);
  const isPy = runtime === 'python';
  const isGo = runtime === 'go';
  // NB: the Go tool ignores files whose name starts with "_" — hence check_main.go.
  const checkFile = isPy ? '__check.py' : isGo ? 'check_main.go' : '__check.js';
  writeFileSync(join(dir, checkFile), check.run);
  if (isGo) writeFileSync(join(dir, 'go.mod'), 'module bench\n\ngo 1.27\n');
  return new Promise((resolve) => {
    const child = isPy
      ? spawn('python3', [checkFile], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
      : isGo
        // Go checks run in-module cache mode so no network is ever needed ($0, offline).
        ? spawn(GO_BIN, ['run', '.'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GOFLAGS: '-mod=mod', GOPATH: join(dir, '.gopath'), GOCACHE: join(dir, '.gocache') } })
        : spawn(process.execPath, [checkFile], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let done = false;
    const finish = (result) => { if (!done) { done = true; clearTimeout(timer); cleanup(); resolve(result); } };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish({ id: check.id, pass: false, error: 'timeout' }); }, timeoutMs);
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (exitCode) => {
      finish({ id: check.id, pass: exitCode === 0, error: exitCode === 0 ? null : (stderr.slice(0, 300) || `exit ${exitCode}`) });
    });
  });
}

export async function runFixture({ fixture, model, client, options = {} }) {
  const started = Date.now();
  const gen = await client.generate({ model, prompt: fixture.prompt, options: { num_predict: 2048, ...options } });
  const latencyMs = Date.now() - started;
  const response = gen.response ?? '';
  let code = extractCode(response, fixture.runtime ?? 'node');
  if (code && fixture.runtime === 'go') code = stripGoMain(code);
  const perf = {
    latencyMs,
    promptTokens: gen.prompt_eval_count ?? null,
    completionTokens: gen.eval_count ?? null,
    tokensPerSecond: gen.eval_count && gen.eval_duration ? Math.round((gen.eval_count / (gen.eval_duration / 1e9)) * 10) / 10 : null,
  };
  if (!code) {
    return { model, fixture: fixture.name, version: fixture.version, techCategory: fixture.techCategory, score: 0, checks: [], perf, failure: 'no extractable code in response' };
  }
  const checks = [];
  for (const check of fixture.checks) {
    checks.push(await runCheck({ code, entry: fixture.entry, check, timeoutMs: fixture.timeoutMs, runtime: fixture.runtime ?? 'node' }));
  }
  const passed = checks.filter((c) => c.pass).length;
  const score = Math.round((passed / fixture.checks.length) * 100);
  return { model, fixture: fixture.name, version: fixture.version, techCategory: fixture.techCategory, score, checks, perf, failure: null };
}

/** Run a full fixture suite for one model. */
export async function runSuite({ fixtures, model, client, options }) {
  const results = [];
  for (const fixture of fixtures) results.push(await runFixture({ fixture, model, client, options }));
  const total = Math.round(results.reduce((a, r) => a + r.score, 0) / (results.length || 1));
  return { model, total, results, completedAt: new Date().toISOString() };
}

/** Persist a suite result as verified benchmark evidence in the canonical store. */
export function recordSuiteResult(db, { suite, modelId, deviceId = null }) {
  for (const r of suite.results) {
    db.prepare(`INSERT INTO benchmark_definitions (id, name, version, tech_category, definition_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (name, version) DO NOTHING`).run(
      `bd_${r.fixture}_${r.version}`, r.fixture, r.version, r.techCategory, JSON.stringify({ checks: r.checks.map((c) => c.id) }));
    const def = db.prepare('SELECT id FROM benchmark_definitions WHERE name=? AND version=?').get(r.fixture, r.version);
    db.prepare(`INSERT INTO benchmark_runs (id, model_id, device_id, definition_id, metrics_json, status, started_at, finished_at)
      VALUES (?, ?, ?, ?, ?, 'completed', ?, ?)`).run(
      `br_${randomUUID().slice(0, 8)}`, modelId, deviceId, def.id,
      JSON.stringify({ score: r.score, checks: r.checks, perf: r.perf, failure: r.failure }),
      suite.completedAt, new Date().toISOString());
  }
  return { recorded: suite.results.length };
}
