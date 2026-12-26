#!/usr/bin/env node
// W889 G2 — server-side local-AI qualification observation ingest / evidence builder.
//
// Safety contract
// ---------------
//   * DRY-RUN BY DEFAULT: without --write nothing is created or modified.
//   * --write is explicit and writes only under <dataDir>/local-ai/ (0600
//     regular files, atomic temp+fsync+rename, bounded size/count, no symlink).
//   * Evidence is written ONLY when the existing pure W855 quality ledger
//     qualifies at least one exact model/task-class at --now (default real
//     clock). 15 samples, a below-0.90 pass rate, stale (>7d) observations, a
//     digest/class/tier mismatch or the w870 single-sample gpt-oss:20b run
//     never produce an evidence file. insufficient_data/unqualified/stale are
//     reported honestly.
//   * No network, no model call, no credentials, no Kiorly, no spend.
//
// Inputs (auto-detected per --input file, <= 4 MiB each)
//   - normalized bundle: { schema: "shall.localAIQualificationInput.v1", models: [...], observations: [...] }
//   - plain JSON array of observations
//   - w870 r249 raw run JSON (schema "shall.local-model-qualification-r249.v1"):
//     each executed task becomes ONE strict sample (passed=1 only for verdict
//     pass, total=1); sub-checks are never used as sample counts. No exact
//     weightsBytes metadata is present in r249 run JSON, so a raw r249 input
//     alone can never write evidence even if a class reached 16 samples.
//
// Usage
//   node scripts/local/build-local-ai-quality-evidence.mjs --input bundle.json --now 1798300000000
//   node scripts/local/build-local-ai-quality-evidence.mjs --input bundle.json --data-dir <dataDir> --now <ms> --write
//   node scripts/local/build-local-ai-quality-evidence.mjs --input reports/evidence/local-model-qualification-r249/runs/gpt-oss-20b.json --now <ms>
//
// Exit codes: 0 completed evaluation (qualifies true or false is in JSON),
// 1 usage / validation / IO error, 2 --help? (help exits 0).

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  LOCAL_AI_QUALIFICATION_INPUT_SCHEMA,
  LOCAL_AI_QUALIFICATION_MAX_INPUT_BYTES,
  LOCAL_AI_QUALIFICATION_STATUS_SCHEMA,
  LOCAL_AI_R249_RUN_SCHEMA,
  parseLocalAIQualificationInput,
  parseLocalAIQualificationTimestamp,
  planLocalAIQualificationIngest,
  ingestLocalAIQualificationObservations,
  summarizeLocalAIQualificationEvaluation,
} from '../../apps/local-runtime/src/localAIQualificationStore.js';

export const BUILD_REPORT_SCHEMA = 'shall.localAIQualificationBuildReport.v1';

export const USAGE = `Usage: node scripts/local/build-local-ai-quality-evidence.mjs --input <file> [--input <file>...] [--data-dir <dir>] [--now <ISO|epoch-ms>] [--write]

  --input <file>     normalized bundle (${LOCAL_AI_QUALIFICATION_INPUT_SCHEMA}), observation array,
                     or w870 r249 raw run JSON (${LOCAL_AI_R249_RUN_SCHEMA}). Repeatable.
  --data-dir <dir>   server data directory; existing <dir>/local-ai/qualification-ledger.v1.json is included
                     read-only in a dry-run. REQUIRED with --write (or SHALL_DATA_DIR / VANTHOR_DATA_DIR).
  --now <value>      injected evaluation clock as ISO timestamp or epoch-ms integer (default Date.now()).
  --write            explicitly append observations to the bounded ledger and write evidence ONLY if qualified.
                     Without --write this command is a read-only dry-run.
  --help             show this help.

Exit codes: 0 evaluation completed (inspect qualifies/evidenceWritten/status in JSON), 1 error.
`;

export function parseCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  const out = { help: false, write: false, inputs: [], dataDir: null, now: null };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') { out.help = true; continue; }
    if (arg === '--write') { out.write = true; continue; }
    if (arg === '--input' || arg === '--data-dir' || arg === '--now') {
      const value = args[i + 1];
      if (typeof value !== 'string' || value.trim() === '' || value.startsWith('--')) {
        throw new Error(`${arg} requires a value`);
      }
      i += 1;
      if (arg === '--input') out.inputs.push(value);
      else if (arg === '--data-dir') {
        if (out.dataDir !== null) throw new Error('--data-dir may be supplied only once');
        out.dataDir = value;
      } else {
        if (out.now !== null) throw new Error('--now may be supplied only once');
        out.now = value;
      }
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

function parseNowArg(value) {
  if (value === null) return Date.now();
  if (/^\d+$/.test(value)) {
    const ms = Number(value);
    if (Number.isSafeInteger(ms) && ms > 0) return ms;
    throw new Error('--now epoch-ms must be a positive safe integer');
  }
  const parsed = parseLocalAIQualificationTimestamp(value);
  if (parsed === null) throw new Error('--now must be an ISO-8601 timestamp or positive epoch-ms integer');
  return parsed;
}

function readInputFile(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') throw new Error('--input path is empty');
  let stat;
  try { stat = fs.statSync(filePath); } catch (error) {
    throw new Error(`input is not readable (${String(error?.code ?? 'unreadable')}): ${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`input must be a regular file: ${filePath}`);
  if (Number(stat.size) > LOCAL_AI_QUALIFICATION_MAX_INPUT_BYTES) throw new Error(`input exceeds ${LOCAL_AI_QUALIFICATION_MAX_INPUT_BYTES} bytes: ${filePath}`);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch {
    throw new Error(`input is not valid JSON: ${filePath}`);
  }
  return raw;
}

function overallEvaluationStatus(evaluation, envelope) {
  if (envelope !== null) return 'qualified';
  const statuses = (evaluation?.models ?? []).flatMap((model) => model.classes.map((bucket) => bucket.status));
  if (statuses.includes('disputed')) return 'disputed';
  if (statuses.includes('unqualified')) return 'unqualified';
  if (statuses.includes('stale')) return 'stale';
  return 'insufficient_data';
}

/**
 * Run the CLI in-process without exiting. Returns { exitCode, stdout, stderr }.
 * Exported for tests; the executable entrypoint below only forwards output and
 * sets process.exitCode.
 */
export function runCli(argv = [], { env = process.env, now: defaultNow = Date.now } = {}) {
  try {
    const parsed = parseCliArgs(argv);
    if (parsed.help) return { exitCode: 0, stdout: USAGE, stderr: '' };
    if (parsed.inputs.length === 0) throw new Error('at least one --input <file> is required');
    const now = parseNowArg(parsed.now ?? null);
    let dataDir = parsed.dataDir;
    if (parsed.write) {
      if (dataDir === null || dataDir === undefined) {
        const envDir = typeof env?.SHALL_DATA_DIR === 'string' && env.SHALL_DATA_DIR.trim() !== ''
          ? env.SHALL_DATA_DIR
          : (typeof env?.VANTHOR_DATA_DIR === 'string' && env.VANTHOR_DATA_DIR.trim() !== '' ? env.VANTHOR_DATA_DIR : null);
        if (envDir === null) throw new Error('--write requires --data-dir <dir> (or SHALL_DATA_DIR / VANTHOR_DATA_DIR)');
        dataDir = envDir;
      }
    }
    const models = [];
    const observations = [];
    const inputs = [];
    for (const filePath of parsed.inputs) {
      const raw = readInputFile(filePath);
      let normalized;
      try { normalized = parseLocalAIQualificationInput(raw); } catch (error) {
        throw new Error(`invalid input ${filePath}: ${String(error?.message ?? error)}`);
      }
      inputs.push({ path: filePath, format: normalized.format });
      models.push(...normalized.models);
      observations.push(...normalized.observations);
    }
    let result;
    try {
      result = parsed.write
        ? ingestLocalAIQualificationObservations({ dataDir, models, observations, now })
        : planLocalAIQualificationIngest({ dataDir: dataDir ?? null, models, observations, now });
    } catch (error) {
      throw new Error(`qualification ingest failed: ${String(error?.message ?? error)}`);
    }
    const evaluationSummary = summarizeLocalAIQualificationEvaluation(result.evaluation);
    const report = {
      schema: BUILD_REPORT_SCHEMA,
      contract: 'dry-run-default; evidence written only if ledger qualified; 0600 atomic confined files',
      mode: parsed.write ? 'write' : 'dry-run',
      asOf: now,
      asOfIso: new Date(now).toISOString(),
      inputs,
      status: overallEvaluationStatus(result.evaluation, result.envelope),
      qualifies: result.envelope !== null,
      evidenceWritten: result.evidence?.written === true,
      wouldWriteEvidence: result.envelope !== null,
      ledgerWritten: parsed.write === true,
      ledgerPath: result.ledger?.path ?? null,
      evidencePath: result.evidence?.path ?? null,
      ledger: {
        exists: result.ledger?.exists ?? parsed.write === true,
        storedObservationCount: result.ledger?.observationCount ?? 0,
        addedObservations: result.ledger?.addedObservations ?? 0,
        storedModelMetadataCount: result.ledger?.modelCount ?? 0,
        addedModelMetadata: result.ledger?.addedModels ?? 0,
      },
      evidence: result.envelope,
      evaluation: evaluationSummary,
      notes: [
        'Observations are evaluated only through the existing W855 localModelQualityLedger default policy (16 samples, >=0.90 pass rate, 7d max observation age, 24h qualification TTL, strict-only).',
        'No model was invoked; no network, credentials, Kiorly or spend was used.',
        parsed.write
          ? '--write explicitly wrote the bounded observation ledger; evidence was written only when qualifies=true.'
          : 'Dry-run only: no ledger or evidence file was created or modified.',
      ],
    };
    return { exitCode: 0, stdout: `${JSON.stringify(report, null, 2)}\n`, stderr: '' };
  } catch (error) {
    let code = typeof error?.code === 'string' ? error.code : 'usage_error';
    if (code === 'usage_error') code = 'local_ai_qualification/usage_error';
    const message = String(error?.message ?? error).slice(0, 500);
    return { exitCode: 1, stdout: '', stderr: `${JSON.stringify({ error: { code, message } })}\n` };
  }
}

const isMain = process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;
if (isMain) {
  const outcome = runCli(process.argv.slice(2));
  if (outcome.stdout) process.stdout.write(outcome.stdout);
  if (outcome.stderr) process.stderr.write(outcome.stderr);
  process.exitCode = outcome.exitCode;
}

export { LOCAL_AI_QUALIFICATION_STATUS_SCHEMA, LOCAL_AI_QUALIFICATION_INPUT_SCHEMA, LOCAL_AI_R249_RUN_SCHEMA };
