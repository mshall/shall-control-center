#!/usr/bin/env node
// Run a finite test command under an explicit wall-clock budget. CI job
// timeouts remain the hard backstop; this wrapper records the measured wall
// time, writes a job summary, and kills the whole process group on budget
// exhaustion so a hung test cannot monopolize a shared runner.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULTS = Object.freeze({ maxTestWallSeconds: 900, testConcurrency: 2 });

export function parseBudget(jsonText) {
  let parsed = {};
  try { parsed = JSON.parse(jsonText); } catch { parsed = {}; }
  const seconds = Number(parsed.maxTestWallSeconds);
  const concurrency = Number(parsed.testConcurrency);
  return {
    maxTestWallSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULTS.maxTestWallSeconds,
    testConcurrency: Number.isInteger(concurrency) && concurrency > 0 ? concurrency : DEFAULTS.testConcurrency,
  };
}

export function loadBudget(filePath) {
  try { return parseBudget(readFileSync(filePath, 'utf8')); } catch { return parseBudget('{}'); }
}

export function budgetFrom(argv = process.argv.slice(2), env = process.env) {
  const sep = argv.indexOf('--');
  if (sep === -1 || sep === argv.length - 1) return { error: 'usage: run-budgeted-tests.mjs -- <command> [args...]' };
  const command = argv[sep + 1];
  const args = argv.slice(sep + 2);
  const filePath = env.CI_BUDGET_FILE || path.join(process.cwd(), '.github', 'ci-budget.json');
  const cfg = loadBudget(filePath);
  const envSeconds = Number(env.CI_TEST_BUDGET_SECONDS);
  const maxSeconds = Number.isFinite(envSeconds) && envSeconds > 0 ? envSeconds : cfg.maxTestWallSeconds;
  return { command, args, maxSeconds, testConcurrency: cfg.testConcurrency, budgetPath: filePath };
}

function summaryLine(summary, text) {
  if (summary) { try { appendFileSync(summary, `${text}\n`); } catch { /* summary is optional */ } }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const spec = budgetFrom();
  if (spec.error) { console.error(spec.error); process.exit(2); }
  const started = Date.now();
  let timedOut = false;
  console.log(`[ci-budget] command=${spec.command}; budget=${spec.maxSeconds}s; testConcurrency=${spec.testConcurrency}`);
  const child = spawn(spec.command, spec.args, {
    stdio: 'inherit', env: process.env, detached: process.platform !== 'win32',
  });
  const timer = setTimeout(() => {
    timedOut = true;
    console.error(`[ci-budget] wall-clock budget exhausted (${spec.maxSeconds}s); terminating test process group`);
    try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch { /* already gone */ }
    setTimeout(() => {
      try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* already gone */ }
    }, 3000).unref();
  }, spec.maxSeconds * 1000);
  let spawnError = null;
  child.on('error', (error) => { spawnError = error; });
  child.on('close', (code, signal) => {
    clearTimeout(timer);
    const elapsedMs = Date.now() - started;
    const status = timedOut ? 'budget-exceeded' : (code === 0 ? 'passed' : 'failed');
    const summary = {
      schema: 'shall.ci-budget-result.v1', status, command: [spec.command, ...spec.args].join(' '),
      budgetSeconds: spec.maxSeconds, elapsedMs, elapsedSeconds: Number((elapsedMs / 1000).toFixed(2)),
      exitCode: timedOut ? 124 : (code ?? 1), signal: signal || null,
      testConcurrency: spec.testConcurrency, timedOut,
    };
    console.log(`[ci-budget] ${JSON.stringify(summary)}`);
    summaryLine(process.env.GITHUB_STEP_SUMMARY, `### CI test budget\n\n| measured | value |\n|---|---|\n| status | ${status} |\n| elapsed | ${summary.elapsedSeconds}s |\n| budget | ${spec.maxSeconds}s |\n| concurrency | ${spec.testConcurrency} |\n`);
    if (spawnError) { console.error(`[ci-budget] spawn error: ${spawnError.message}`); process.exitCode = 1; return; }
    process.exitCode = timedOut ? 124 : (code === 0 ? 0 : (code ?? 1));
  });
}
