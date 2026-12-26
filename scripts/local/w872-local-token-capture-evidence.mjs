#!/usr/bin/env node
// W872 — reproducible synthetic temp-DB evidence for G3 local token capture.
//
// Runs the REAL createApp / DurablePromptScheduler / runPromptRun default
// conversational worker against a TEMP SQLite file and an injected in-process
// fetch fixture that answers http://127.0.0.1:11434/api/chat with the exact
// JSON shape Ollama returns (`prompt_eval_count`, `eval_count`, durations).
// No real Ollama/model/network/credential/spend is involved.
//
// Usage:
//   node scripts/local/w872-local-token-capture-evidence.mjs [--out /abs/file.json]
// Prints the JSON sample to stdout (and writes --out when given).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../apps/local-runtime/src/app.js';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const git = (args) => { try { return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim(); } catch { return null; } };
const outArg = process.argv.indexOf('--out');
const outPath = outArg > 0 ? process.argv[outArg + 1] : null;

const callBody = {
  model: 'qwen2.5-local:evidence', created_at: '2026-12-26T12:00:00.000Z',
  message: { role: 'assistant', content: 'Synthetic evidence answer from a stubbed local Ollama response.' },
  done: true, done_reason: 'stop',
  total_duration: 2_000_000_000, load_duration: 250_000_000, prompt_eval_count: 321, prompt_eval_duration: 350_000_000,
  eval_count: 87, eval_duration: 900_000_000,
};
const originalFetch = globalThis.fetch;
let fixtureCalls = 0;
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'http://127.0.0.1:11434/api/chat') throw new Error(`W872 evidence fixture refused non-loopback/unexpected fetch: ${String(url)}`);
  const body = JSON.parse(init.body);
  if (body.model !== 'qwen2.5-local:evidence' || body.stream !== false) throw new Error('W872 evidence fixture received an unexpected chat request');
  fixtureCalls += 1;
  return new Response(JSON.stringify(callBody), { status: 200, headers: { 'content-type': 'application/json' } });
};

const dir = mkdtempSync(join(tmpdir(), 'w872-token-evidence-'));
let runtime = null;
try {
  runtime = createApp({
    dbPath: join(dir, 'runtime.sqlite'), dataDir: join(dir, 'data'), autoStartScheduler: true,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 3000, monitorMs: 15 },
  });
  const { app, db, bootstrap } = runtime;
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES ('m_w872','ollama','qwen2.5-local:evidence','active')").run();
  const request = async (path, method = 'GET', body = undefined) => {
    const res = await app.request(`http://localhost${path}`, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* non-json */ }
    return { status: res.status, json, text };
  };
  const project = (await request('/api/v1/projects', 'POST', { workspaceId: bootstrap.workspaceId, name: 'W872 Evidence Project', kind: 'greenfield' })).json.project;
  const beforeRows = db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c;
  const created = await request('/api/v1/prompts', 'POST', { projectId: project.id, promptText: 'Synthetic W872 measured-token question', mode: 'ask', modelId: 'm_w872' });
  if (created.status !== 201) throw new Error(`prompt create failed: ${created.status} ${created.text}`);
  const runId = created.json.id;
  let run = null;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    run = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(runId);
    if (run && !['queued', 'running'].includes(run.status)) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  if (!run || run.status !== 'completed') throw new Error(`prompt did not complete: ${run?.status} ${run?.error}`);
  const rows = db.prepare('SELECT * FROM resource_usage WHERE project_id = ? ORDER BY rowid ASC').all(project.id);
  const usageView = await request(`/api/v1/outcome-economics/usage?projectId=${project.id}`);
  const tokenAccounting = await request(`/api/v1/outcome-economics/token-accounting?projectId=${project.id}`);
  const view = tokenAccounting.json?.view ?? null;
  const sample = {
    schema: 'w872.localTokenCapture.evidence.v1',
    generatedAt: new Date().toISOString(),
    environment: { node: process.version, platform: process.platform, arch: process.arch, branch: git(['branch', '--show-current']), headAtCapture: git(['rev-parse', 'HEAD']), baseTip: '70d31fb43d8909693f831cd2e58f088146cbe538' },
    scope: { syntheticTempDb: true, realModelCall: false, network: 'none — globalThis.fetch replaced by in-process loopback fixture', fetchFixture: 'http://127.0.0.1:11434/api/chat response JSON with prompt_eval_count=321 eval_count=87' },
    before: {
      auditedCommit: '4ce0e86d50a3b8c3c8ae279295007d140c31c6c3',
      runPromptRunUsageCapture: false,
      adapters: 'defaultChatModel + ollamaCodingModel returned message content only; prompt_eval_count/eval_count discarded',
      resourceUsageWriters: 'explicit Outcome Economics HTTP routes only (POST usage / POST usage/capture)',
      devDbResourceUsageRows: 0,
      fixtureRowsBeforeRun: beforeRows,
    },
    after: {
      fixtureCalls,
      promptRun: { id: run.id, status: run.status, attempts: run.attempts, model: run.model, outputChars: (run.output_text ?? '').length },
      resourceUsageRowCount: rows.length,
      rows: rows.map((row) => ({ ...row, evidence: JSON.parse(row.evidence) })),
      outcomeUsageView: usageView.status === 200 ? { status: usageView.status, usage: usageView.json?.usage ?? null, usageCoverage: usageView.json?.usageCoverage ?? null } : { status: usageView.status },
      tokenAccountingView: view === null ? { status: tokenAccounting.status } : {
        status: tokenAccounting.status, ok: tokenAccounting.json?.ok, schema: tokenAccounting.json?.schema,
        provenance: view.provenance, provenanceSemantics: view.provenanceSemantics,
        recordsWithCounts: view.recordsWithCounts, recordsWithoutTokenCounts: view.recordsWithoutTokenCounts,
        totals: view.totals, fieldCoverage: view.fieldCoverage, source: view.source,
        groups: view.groups, limitations: view.limitations,
      },
    },
  };
  const json = JSON.stringify(sample, null, 2) + '\n';
  if (outPath) writeFileSync(outPath, json);
  process.stdout.write(json);
} finally {
  globalThis.fetch = originalFetch;
  try { await runtime?.scheduler?.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
  try { runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
}
