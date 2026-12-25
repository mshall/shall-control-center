#!/usr/bin/env node
// P0-CI-MERGE-GATE — local-only Local CI evidence + merge-gate CLI.
//
// Pure local JSON tooling: reads/writes files, calls the deterministic pure
// gate, never touches the network, GitHub API, credentials, git remotes or
// any remote status. It does NOT run tests and does NOT fabricate a pass: the
// caller must supply truthful evidence fields (checks/outcomes/hashes).
//
// Usage:
//   node scripts/local/ci-evidence-gate.mjs seal <evidence-fields.json> [--out <file>]
//       Seal a Local CI evidence body with a canonical SHA-256 digest.
//   node scripts/local/ci-evidence-gate.mjs validate <evidence.json>
//       Recompute + structurally validate a sealed evidence record.
//   node scripts/local/ci-evidence-gate.mjs gate <request.json> [--out <file>] [--now <iso>]
//       request.json = { candidate, evidenceSet, policy, requirements?, now? }
//       exit 0 = gate pass, exit 1 = gate reject, exit 2 = usage/parse error.
//   node scripts/local/ci-evidence-gate.mjs digest <evidence.json>
//       Print the canonical digest of an evidence record.
//
// Exit codes: 0 success/pass/valid, 1 reject/invalid, 2 usage or read failure.

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LocalCIGateError,
  createLocalCIEvidence,
  digestLocalCIEvidence,
  evaluateLocalCIMergeGate,
  validateLocalCIEvidence,
} from '../../packages/shall-product/src/localCIEvidenceGate.js';

const USAGE = `Local CI evidence + merge gate (local-only)

  node scripts/local/ci-evidence-gate.mjs seal <evidence-fields.json> [--out <file>]
  node scripts/local/ci-evidence-gate.mjs validate <evidence.json>
  node scripts/local/ci-evidence-gate.mjs digest <evidence.json>
  node scripts/local/ci-evidence-gate.mjs gate <request.json> [--out <file>] [--now <iso>]

The gate is a pure data-in/data-out function; it never consults the network,
GitHub API, credentials or a model. A verbal or LLM confirmation cannot satisfy
any requirement. Evidence must carry structured checks, reviews, ownership and
merge authorization bound to the exact candidate.`;

function emit(value, outPath) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (outPath) {
    writeFileSync(resolve(process.cwd(), outPath), text, 'utf8');
    process.stdout.write(`wrote ${outPath}\n`);
  } else {
    process.stdout.write(text);
  }
}

function parseFlags(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out' || arg === '--now') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new LocalCIGateError('cli/usage', `${arg} requires a value`);
      flags[arg.slice(2)] = value;
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg.startsWith('--')) {
      throw new LocalCIGateError('cli/usage', `unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function readJson(file) {
  const text = readFileSync(resolve(process.cwd(), file), 'utf8');
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new LocalCIGateError('cli/invalid_json', `${file} is not valid JSON: ${error.message}`);
  }
}

function main(argv) {
  const { positional, flags } = parseFlags(argv);
  const [command, file] = positional;
  if (flags.help || !command) {
    process.stdout.write(`${USAGE}\n`);
    return command ? 0 : 2;
  }
  if (!file) throw new LocalCIGateError('cli/usage', `${command} requires an input JSON file`);

  if (command === 'seal') {
    const input = readJson(file);
    const record = createLocalCIEvidence(input);
    emit(record, flags.out);
    return 0;
  }
  if (command === 'validate') {
    const record = readJson(file);
    const result = validateLocalCIEvidence(record);
    emit(result, flags.out);
    return result.valid ? 0 : 1;
  }
  if (command === 'digest') {
    const record = readJson(file);
    const computed = digestLocalCIEvidence(record);
    emit({ computed, recorded: record?.digest ?? null, matches: record?.digest === computed }, flags.out);
    return record?.digest === computed ? 0 : 1;
  }
  if (command === 'gate') {
    const request = readJson(file);
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new LocalCIGateError('cli/usage', 'gate request must be a JSON object { candidate, evidenceSet, policy, requirements?, now? }');
    }
    const decision = evaluateLocalCIMergeGate({
      candidate: request.candidate,
      evidenceSet: request.evidenceSet,
      policy: request.policy,
      requirements: request.requirements,
      now: flags.now ?? request.now,
    });
    emit(decision, flags.out);
    return decision.allowed === true ? 0 : 1;
  }
  throw new LocalCIGateError('cli/usage', `unknown command: ${command}`);
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  const isGate = error instanceof LocalCIGateError;
  process.stderr.write(`${JSON.stringify({
    error: isGate ? error.code : 'cli/error',
    message: error instanceof Error ? error.message : String(error),
  })}\n`);
  process.exitCode = isGate && error.code.startsWith('cli/') ? 2 : 1;
}
