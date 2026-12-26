#!/usr/bin/env node
// analyze-evidence.mjs — derives the headline numbers used by the Device B report
// from run-evidence.json. Analysis only: no network, no state changes.
//
// Usage: node analyze-evidence.mjs [run-evidence.json] [run-summary.json]

import { readFileSync, writeFileSync } from 'node:fs';

const inPath = process.argv[2] ?? 'run-evidence.json';
const outPath = process.argv[3] ?? 'run-summary.json';
const e = JSON.parse(readFileSync(inPath, 'utf8'));

const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const allRecs = e.levels.flatMap((l) => l.batches.flatMap((b) => b.requests));
const allSamples = e.levels.flatMap((l) => l.batches.flatMap((b) => b.samplerSamples));

// Sample rows can include the short-lived SSH wrapper shell because its argv text contains
// "ollama serve". Keep only the two real processes: the Ollama server and its llama-server.
function realOllamaProcs(sample) {
  return sample.ollamaProcs.filter((p) => !/^(zsh|bash|sh)\s+-c/.test(p.command));
}
const procRows = allSamples.flatMap((s) => realOllamaProcs(s));
const procCommands = [...new Set(procRows.map((p) => `${p.pid}:${p.command.split(' ')[0]}`))];
const peakRssMb = Math.max(...allSamples.map((s) => sum(realOllamaProcs(s).map((p) => p.rssMb))));
const peakCpuPercent = Math.max(...allSamples.map((s) => sum(realOllamaProcs(s).map((p) => p.cpuPercent))));
const peakProcCount = Math.max(...allSamples.map((s) => realOllamaProcs(s).length));
const availValues = allSamples.map((s) => s.availableBytes).filter((v) => v !== null);
const peakLoad1 = Math.max(...allSamples.map((s) => s.loadAvg[0]));

const byLevel = e.levels.map((l) => {
  const recs = l.batches.flatMap((b) => b.requests);
  return {
    level: l.level,
    wallMs: l.summary.wallMs,
    sumRequestMs: l.summary.sumRequestMs,
    speedup: l.summary.speedup,
    maxConcurrent: l.summary.maxConcurrent,
    requests: l.summary.requests,
    okRequests: l.summary.okRequests,
    failedRequests: l.summary.failedRequests,
    outputTokens: l.summary.outputTokens,
    promptTokens: l.summary.promptTokens,
    aggregateOutputTokensPerSec: l.summary.aggregateOutputTokensPerSec,
    meanEvalTokensPerSec: l.summary.meanEvalTokensPerSec,
    qualityPass: l.summary.qualityPass,
    qualityPassFraction: l.summary.qualityPassFraction,
  };
});

const byBatch = e.levels.flatMap((l) =>
  l.batches.map((b) => ({
    batchId: b.batchId,
    level: l.level,
    taskIds: b.taskIds,
    wallMs: b.summary.wallMs,
    sumRequestMs: b.summary.sumRequestMs,
    speedup: b.summary.speedup,
    maxConcurrent: b.summary.maxConcurrent,
    overlappingPairs: b.summary.overlappingPairs,
    requests: b.requests.map((r) => ({
      taskId: r.taskId,
      startMs: r.startMs,
      endMs: r.endMs,
      durationMs: r.durationMs,
      firstTokenMs: r.firstTokenMs,
      evalCount: r.evalCount,
      evalTokensPerSec: r.evalTokensPerSec,
      status: r.status,
      pass: Boolean(r.grade && r.grade.pass),
    })),
  })),
);

const quality = {};
for (const t of [...new Set(allRecs.map((r) => r.taskId))]) {
  const rs = allRecs.filter((r) => r.taskId === t);
  quality[t] = {
    runs: rs.length,
    strictPass: rs.filter((r) => r.grade && r.grade.pass).length,
    distinctOutputs: new Set(rs.map((r) => r.output)).size,
    failedChecks: [...new Set(rs.flatMap((r) => (r.grade?.checks ?? []).filter((c) => !c.ok).map((c) => c.name)))],
    checksPassed: rs[0].grade?.checks?.filter((c) => c.ok).length ?? null,
    checksTotal: rs[0].grade?.checks?.length ?? null,
    t4TestsPassed: rs[0].grade?.tests ? rs[0].grade.tests.filter((x) => x.ok).length : undefined,
    t4TestsTotal: rs[0].grade?.tests ? rs[0].grade.tests.length : undefined,
    sampleOutput: rs[0].output.slice(0, 1200),
  };
}

const summary = {
  schema: 'shall.device-b-local-ai-concurrency.summary.v1',
  derivedFrom: inPath,
  generatedAt: new Date().toISOString(),
  run: {
    task: e.task,
    tree: e.tree,
    worker: e.worker,
    commit: e.commit,
    host: e.host,
    startedAt: e.warmup?.startedAt ?? null,
    config: e.config,
  },
  levels: byLevel,
  batches: byBatch,
  quality,
  memory: {
    baselineAvailableGb: e.baseline.availableGb,
    finalAvailableGb: e.final.memory.availableGb,
    sampleMinAvailableGb: Number((Math.min(...availValues) / 2 ** 30).toFixed(2)),
    sampleMaxAvailableGb: Number((Math.max(...availValues) / 2 ** 30).toFixed(2)),
    peakOllamaRssMb: peakRssMb,
    peakOllamaCpuPercentSum: peakCpuPercent,
    peakOllamaProcCount: peakProcCount,
    peakLoadAvg1: peakLoad1,
    swapBefore: e.baseline.swap,
    swapAfter: e.final.memory.swap,
    memoryPressureBefore: e.baseline.memoryPressure,
    memoryPressureAfter: e.final.memory.memoryPressure,
    sampledOllamaProcesses: procCommands,
    samples: allSamples.length,
  },
  api: {
    version: e.preflight.version?.json?.version ?? null,
    tagsModelCount: (e.preflight.tags?.models ?? []).length,
    modelDigest: e.preflight.modelDigest,
    psAfterWarmupModels: e.psAfterWarmup?.models?.map((m) => ({ name: m.name, size: m.size, size_vram: m.size_vram, context_length: m.context_length, runner: m.runner })) ?? null,
    finalPsModels: e.final.ps?.models?.map((m) => ({ name: m.name, size: m.size, size_vram: m.size_vram, context_length: m.context_length, runner: m.runner })) ?? null,
  },
  stopReason: e.stopReason,
  totalRequests: e.summary.totalRequests,
  totalOkRequests: e.summary.totalOkRequests,
};

writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(`wrote ${outPath}`);
console.log(JSON.stringify({ levels: byLevel, memory: summary.memory, qualityFailures: Object.fromEntries(Object.entries(quality).map(([k, v]) => [k, v.failedChecks])) }, null, 2));
