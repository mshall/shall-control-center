#!/usr/bin/env node
// W857 adversarial audit — deterministic reproductions for the confirmed
// findings F1..F7 in docs/implementation/workstreams/w857-new-surfaces-adversarial-audit.md.
//
// Read-only / synthetic only: temp dirs, in-memory SQLite and the repo's
// read-only Help source/template (copied into a temp dir before any write).
// No product source is modified; no network/credentials/spend; the real
// docs/help/review store and Help source are only read.
//
// Usage: node scripts/audit/w857-new-surfaces-adversarial-repro.mjs
// Exit 0 = every finding reproduced; exit 1 = a finding no longer reproduces.
// (The script asserts the BUGGY behaviour so a future fix naturally flips it.)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { createApp } from '../../apps/local-runtime/src/app.js';
import {
  buildBudgetForecastView, parseBudgetForecastQuery,
} from '../../apps/local-runtime/src/budgetForecastApi.js';
import { buildStorageAdmissionReport } from '../../apps/local-runtime/src/storageAdmissionApi.js';
import { scanStorageInventory } from '../../apps/local-runtime/src/storageInventoryScanner.js';
import {
  validateReviewStore,
} from '../../scripts/help-review-promote.mjs';
import {
  loadHelpSource, recordDecision,
} from '../../scripts/help-review.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const HELP_SOURCE = path.join(REPO, 'docs/help/shall-help.v1.json');
const HELP_STORE = path.join(REPO, 'docs/help/review/help-review-state.v1.json');
const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
const GIB = 1024 ** 3;

const findings = [];
function reproduced(id, title, data) {
  findings.push({ id, title, ...data });
  console.log(`\n[${id}] ${title}`);
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'object') console.log(`  ${key}: ${JSON.stringify(value)}`);
    else console.log(`  ${key}: ${value}`);
  }
}
function check(condition, message) {
  if (!condition) {
    console.error(`  NOT REPRODUCED / CHANGED: ${message}`);
    process.exitCode = 1;
  }
}
function tempDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `shall-w857-repro-${label}-`));
  return dir;
}
function addProject(runtime, id, workspaceId = runtime.bootstrap.workspaceId) {
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, workspaceId, `W857 repro ${id}`, 'greenfield', 'active');
  return id;
}
function writeFile(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes, 1));
}
function policyFor(categories) {
  return {
    schema: 'shall.storagePolicy.v1', version: 1, defaultDevice: 'device-a',
    devices: { 'device-a': {
      budgetBytes: 100 * GIB, minFreeBytes: 20 * GIB,
      pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
      categories,
    } },
  };
}

// ---------------------------------------------------------------------------
// F1 — budget forecast GET: O(applicable budgets × forecasts × all usage rows)
//      synchronous event-loop block; no usage cap; source.truncated stays false
// ---------------------------------------------------------------------------
{
  const n = 20000;
  const budgets = [];
  for (let i = 0; i < 100; i += 1) {
    budgets.push({ id: `b${String(i).padStart(3, '0')}`, scope: 'workspace', scopeId: 'w1',
      currency: 'USD', resetTimezone: 'UTC', dailyMinor: 1_000_000, monthlyMinor: 5_000_000 });
  }
  const usage = [];
  for (let i = 0; i < n; i += 1) {
    usage.push({ id: `u${i}`, at: NOW_MS - 3_600_000, kind: 'measured', amountMinor: 1, tokens: 1,
      category: 'prompt', scope: { projectId: 'p1', workspaceId: 'w1' } });
  }
  const query = parseBudgetForecastQuery(new URLSearchParams('projectId=p1')).query;
  const authority = { kind: 'legacy-budget-ledger', currency: 'USD', timezone: 'UTC', budgets, usage, unknownResolutions: {} };
  const started = performance.now();
  const view = buildBudgetForecastView({
    project: { id: 'p1', workspaceId: 'w1' }, authority, ownerUserId: 'owner', nowMs: NOW_MS, query,
  });
  const elapsedMs = Math.round(performance.now() - started);
  reproduced('F1', 'budget forecast compute amplifies usage rows × applicable budgets (synchronous GET)', {
    usageRows: n, applicableBudgets: view.source.applicableBudgets,
    forecasts: view.forecasts.length, truncated: view.source.truncated, elapsedMs,
  });
  check(view.forecasts.length === 200 && view.source.truncated === false, 'expected 200 forecasts / truncated false');
  check(elapsedMs > 1000, 'the 20k-row × 100-budget view is expected to block for seconds');
}

// ---------------------------------------------------------------------------
// F2 — unsafe-integer token value: POST returns 400 AFTER inserting the row,
//      then token-accounting GET permanently 500s for that project
// ---------------------------------------------------------------------------
{
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS });
  try {
    addProject(runtime, 'p_w857_f2');
    const unsafe = 9007199254740992; // 2^53, Number.isInteger true, Number.isSafeInteger false
    const post = await runtime.app.request('http://localhost/api/v1/outcome-economics/usage', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p_w857_f2', costClass: 'actual_billed', amountUsd: 0,
        tokensInput: unsafe, evidence: 'W857 repro' }),
    });
    const postBody = await post.text();
    const rowCount = runtime.db.prepare('SELECT count(*) AS n FROM resource_usage').get().n;
    const token = await runtime.app.request('http://localhost/api/v1/outcome-economics/token-accounting?projectId=p_w857_f2');
    const tokenBody = await token.text();
    reproduced('F2', 'unsafe-integer token POST reports 400 but commits an unreadable resource_usage row; token accounting then 500s', {
      postStatus: post.status, postBody: postBody.slice(0, 180),
      committedRows: rowCount, tokenAccountingStatus: token.status, tokenBody: tokenBody.slice(0, 150),
    });
    check(post.status === 400 && rowCount === 1, 'expected the 400 response with the row already committed');
    check(token.status === 500 && tokenBody.includes('token_accounting/unavailable'), 'expected permanent token-accounting 500');
  } finally { runtime.db.close(); }
}

// ---------------------------------------------------------------------------
// F3 — scanner time budget silently disabled when `now` is a number and clock
//      is omitted; an injected backwards clock likewise resets elapsed to 0
// ---------------------------------------------------------------------------
{
  const base = tempDir('f3');
  try {
    const root = path.join(base, 'root');
    for (let i = 0; i < 20000; i += 1) writeFile(path.join(root, `f${i}.bin`), 1);
    const policy = policyFor({ caches: { capBytes: 5 * GIB, reservedBytes: 0, roots: [root] } });
    const limits = { maxEntriesPerCategory: 50000, maxEntriesTotal: 50000, maxDepth: 4, maxDurationMs: 1 };
    const numericNow = scanStorageInventory({ policy, deviceId: 'device-a', now: 1, limits });
    const wallClock = scanStorageInventory({ policy, deviceId: 'device-a', now: 1, clock: () => Date.now(), limits });
    let calls = 0;
    const rollback = scanStorageInventory({ policy, deviceId: 'device-a', now: 1, clock: () => (calls++ === 0 ? 1_000_000 : 0), limits });
    reproduced('F3', 'scanner maxDurationMs is not enforced with numeric `now` (documented type) or a backwards clock', {
      numericNow: { measured: numericNow.categories.caches.measured, entries: numericNow.categories.caches.entries,
        reasons: numericNow.categories.caches.reasons, durationMs: numericNow.scanner.durationMs },
      clockDateNow: { measured: wallClock.categories.caches.measured, entries: wallClock.categories.caches.entries,
        reasons: wallClock.categories.caches.reasons, durationMs: wallClock.scanner.durationMs },
      backwardsClock: { measured: rollback.categories.caches.measured, entries: rollback.categories.caches.entries,
        reasons: rollback.categories.caches.reasons, durationMs: rollback.scanner.durationMs },
    });
    check(numericNow.categories.caches.measured === true && numericNow.categories.caches.entries === 20000,
      'numeric `now` is expected to scan past the 1ms budget and report measured:true');
    check(wallClock.categories.caches.measured === false
      && wallClock.categories.caches.reasons.includes('limit:max-duration'), 'clock:Date.now should honour the budget');
    check(rollback.categories.caches.measured === true, 'a backwards clock should defeat the budget');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------------------
// F4 — promotion validator accepts event-log-inconsistent evidence:
//      decision.note/sourceVersion not compared, seq order not checked,
//      non-ISO parseable timestamps accepted
// ---------------------------------------------------------------------------
{
  const sourceInfo = loadHelpSource(HELP_SOURCE);
  const template = JSON.parse(fs.readFileSync(HELP_STORE, 'utf8'));
  const articleId = sourceInfo.source.articles.find((a) => a.criticalSafety === true).id;
  const s1 = recordDecision(template, { source: sourceInfo.source, articleId, decision: 'approve',
    reviewer: 'Synthetic Auditor', humanAttestation: true, note: 'original note', at: '2026-12-26T10:00:00.000Z' });
  const s2 = recordDecision(s1, { source: sourceInfo.source, articleId, decision: 'reject',
    reviewer: 'Synthetic Auditor', humanAttestation: true, note: 'second note', at: '2026-12-26T10:01:00.000Z' });

  const tamperedNote = JSON.parse(JSON.stringify(s1));
  tamperedNote.articles[articleId].decision.note = 'TAMPERED NOTE (event still says original note)';
  let noteAccepted = false; let noteError = null;
  try { validateReviewStore(tamperedNote, sourceInfo); noteAccepted = true; } catch (error) { noteError = error.code; }

  const seqSwapped = JSON.parse(JSON.stringify(s2));
  seqSwapped.events[0].seq = 2; seqSwapped.events[1].seq = 1; // current decision still equals the array-last event
  let seqAccepted = false; let seqError = null;
  try { validateReviewStore(seqSwapped, sourceInfo); seqAccepted = true; } catch (error) { seqError = error.code; }

  const nonIso = JSON.parse(JSON.stringify(s1));
  nonIso.articles[articleId].decision.decidedAt = 'Dec 26, 2026 10:00:00 GMT';
  nonIso.events[0].at = 'Dec 26, 2026 10:00:00 GMT';
  let isoAccepted = false; let isoError = null;
  try { validateReviewStore(nonIso, sourceInfo); isoAccepted = true; } catch (error) { isoError = error.code; }

  reproduced('F4', 'promotion validator accepts event-log-inconsistent evidence (note, seq order, non-ISO timestamp)', {
    tamperedNoteAccepted: noteAccepted, noteError: noteError ?? 'none',
    seqSwappedAccepted: seqAccepted, seqError: seqError ?? 'none',
    nonIsoTimestampAccepted: isoAccepted, isoError: isoError ?? 'none',
  });
  check(noteAccepted && seqAccepted && isoAccepted, 'all three validator gaps should reproduce');
}

// ---------------------------------------------------------------------------
// F5 — Help review API accepts a malformed store (articles: []) and answers
//      200 "decision_recorded" while the decision is lost after reload
// ---------------------------------------------------------------------------
{
  const base = tempDir('f5');
  try {
    const sourcePath = path.join(base, 'help.json');
    const storePath = path.join(base, 'store.json');
    fs.copyFileSync(HELP_SOURCE, sourcePath);
    const malformed = JSON.parse(fs.readFileSync(HELP_STORE, 'utf8'));
    malformed.articles = [];
    fs.writeFileSync(storePath, JSON.stringify(malformed));
    const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS,
      helpSourcePath: sourcePath, helpReviewStorePath: storePath });
    try {
      const articleId = JSON.parse(fs.readFileSync(HELP_SOURCE, 'utf8')).articles[0].id;
      const post = await runtime.app.request('http://localhost/api/v1/v7/help/review/decisions', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ articleId, decision: 'approve', reviewer: 'Synthetic Auditor', humanAttestation: true }),
      });
      const postStatus = post.status;
      const postBody = await post.json();
      const saved = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      const savedHasDecision = Object.prototype.hasOwnProperty.call(saved.articles, articleId);
      const reload = await runtime.app.request('http://localhost/api/v1/v7/help/review');
      const view = await reload.json();
      const row = [...view.articles, ...view.otherArticles].find((r) => r.id === articleId);
      reproduced('F5', 'Help review API accepts malformed store articles:[]; POST says decision_recorded but reload loses it', {
        postStatus, mutation: postBody.mutation, savedArticlesIsArray: Array.isArray(saved.articles),
        savedHasDecision, reloadStatus: row?.status, savedEvents: saved.events?.length,
      });
      check(postStatus === 200 && postBody.mutation?.type === 'decision_recorded', 'expected 200 decision_recorded');
      check(Array.isArray(saved.articles) && savedHasDecision === false && row?.status === 'pending',
        'expected the decision to be dropped by JSON.stringify and reload as pending');
    } finally { runtime.db.close(); }
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------------------
// F6 — scanner directory TOCTOU: lstat says directory, swap to symlink before
//      readdir -> entries outside the policy root are counted, measured:true
// ---------------------------------------------------------------------------
{
  const base = tempDir('f6');
  try {
    const root = path.join(base, 'root');
    const sub = path.join(root, 'sub');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(sub, { recursive: true }); fs.mkdirSync(outside, { recursive: true });
    writeFile(path.join(root, 'inside.bin'), 4);
    writeFile(path.join(sub, 'inside-sub.bin'), 4);
    writeFile(path.join(outside, 'outside-secret.bin'), 1024);
    let swapped = false;
    const realFs = {
      readdirSync: (p, o) => fs.readdirSync(p, o),
      lstatSync: (p) => {
        const stat = fs.lstatSync(p);
        if (!swapped && p === sub) {
          swapped = true;
          fs.rmSync(sub, { recursive: true, force: true });
          fs.symlinkSync(outside, sub); // the race: after lstat, before readdir
        }
        return stat;
      },
    };
    const policy = policyFor({ caches: { capBytes: 5 * GIB, reservedBytes: 0, roots: [root] } });
    const limits = { maxEntriesPerCategory: 100, maxEntriesTotal: 200, maxDepth: 4, maxDurationMs: 60000 };
    const control = scanStorageInventory({ policy, deviceId: 'device-a', now: NOW_MS, limits });
    const raced = scanStorageInventory({ policy, deviceId: 'device-a', now: NOW_MS, fs: realFs, limits });
    reproduced('F6', 'scanner directory symlink swap (TOCTOU) follows entries outside the policy root and reports measured:true', {
      controlBytes: control.categories.caches.bytes, controlMeasured: control.categories.caches.measured,
      racedBytes: raced.categories.caches.bytes, racedMeasured: raced.categories.caches.measured,
      racedSymlinksSkipped: raced.categories.caches.symlinksSkipped, racedFiles: raced.categories.caches.files,
    });
    check(control.categories.caches.bytes === 8 && raced.categories.caches.bytes === 1028,
      'expected control 8 bytes, raced 1028 bytes (4 inside + 1024 outside-secret.bin)');
    check(raced.categories.caches.measured === true && raced.categories.caches.symlinksSkipped === 0,
      'expected the raced category to stay measured with no symlink skipped');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------------------
// F7 — accepted MAX_SAFE_INTEGER preview bytes produce non-safe projected
//      device usage / headroom (silent precision loss in the response)
// ---------------------------------------------------------------------------
{
  const policy = policyFor({ caches: { capBytes: 500, reservedBytes: 0, roots: [] } });
  const snapshot = { totalBytes: 1_000_000_000_000, freeBytes: 500_000_000_000 }; // used = 5e11
  const report = buildStorageAdmissionReport({
    policy, deviceId: 'device-a', snapshot, inventory: { categories: { caches: { bytes: 300, measured: true } } },
    inventorySource: 'supplied', now: NOW_MS, volumePath: '/tmp/w857-volume', category: 'caches', bytes: Number.MAX_SAFE_INTEGER,
  });
  const observed = report.admission.projectedDeviceUsedBytes;
  const exact = 500_000_000_000n + BigInt(Number.MAX_SAFE_INTEGER);
  reproduced('F7', 'storage admission MAX_SAFE_INTEGER preview arithmetic loses integer precision', {
    acceptedBytes: report.admission.requestedBytes,
    projectedDeviceUsedBytes: observed, exact: String(exact), safeInteger: Number.isSafeInteger(observed),
    deviceBudgetHeadroomBytes: report.admission.headroom.deviceBudgetHeadroomBytes,
  });
  check(report.admission.requestedBytes === Number.MAX_SAFE_INTEGER, 'expected the MAX_SAFE preview to be accepted');
  check(Number.isSafeInteger(observed) === false && BigInt(observed) !== exact, 'expected a non-exact projectedDeviceUsedBytes');
}

console.log(`\nW857 adversarial repro complete: ${findings.length} findings reproduced. Exit code ${process.exitCode ?? 0}.`);
if (process.env.W857_REPRO_JSON) {
  fs.writeFileSync(process.env.W857_REPRO_JSON, `${JSON.stringify({
    generatedAt: new Date().toISOString(), node: process.version, platform: process.platform,
    arch: process.arch, findings,
  }, null, 2)}\n`);
}
