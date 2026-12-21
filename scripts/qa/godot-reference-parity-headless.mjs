#!/usr/bin/env node
/**
 * Headless QA for the Godot reference external creative query pipeline.
 *
 * Generates the reference project into a throwaway directory, runs real Godot
 * 4.8 in --headless mode (legacy selftest, external-query selftest, valid and
 * invalid --shall-query CLI runs) and writes a machine-readable evidence file.
 *
 * Usage: node scripts/qa/godot-reference-parity-headless.mjs
 * Env:   GODOT_BIN (default /Applications/Godot.app/Contents/MacOS/Godot)
 *        KEEP_QA_DATA=1 keeps the temp project directory.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGodotReferenceFiles } from '../../packages/shall-product/src/godotReference.js';
import {
  GODOT_REFERENCE_EXTERNAL_SVG,
  buildGodotReferenceQuery,
  validExternalAnimation,
  validExternalAudio,
  validExternalCinematic,
} from '../../packages/shall-product/src/godotReferenceQueryFixtures.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GODOT = process.env.GODOT_BIN || '/Applications/Godot.app/Contents/MacOS/Godot';
const REPORT = join(ROOT, 'reports/evidence/godot-reference-parity-headless-2026-12-21.json');

if (!existsSync(GODOT)) {
  console.error(`Godot binary not found: ${GODOT}. Set GODOT_BIN.`);
  process.exit(2);
}

const versionResult = spawnSync(GODOT, ['--version'], { encoding: 'utf8', timeout: 30000 });
const godotVersion = (versionResult.stdout || versionResult.stderr || '').trim();
const dir = mkdtempSync(join(tmpdir(), 'shall-godot-parity-headless-'));
const commands = [];
let passed = true;

function tail(text, lines) {
  return String(text || '').trimEnd().split('\n').slice(-lines).join('\n');
}

function extractExternalStatus(output) {
  const match = output.match(/SHALL_GODOT_REFERENCE_EXTERNAL_QUERY (\{[^\n]*\})/);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

function run(name, args, mustMatch) {
  const startedAt = Date.now();
  const result = spawnSync(GODOT, args, { encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  const scriptErrors = output.split('\n').filter((line) => /SCRIPT ERROR|Parse Error|SELFTEST_FAIL/.test(line));
  const matched = mustMatch ? mustMatch.test(output) : true;
  const ok = result.status === 0 && scriptErrors.length === 0 && matched;
  const argsSummary = args.map((arg) => (arg.length > 200 ? `${arg.slice(0, 200)}…[${arg.length} chars]` : arg));
  const entry = {
    name,
    command: ['godot', ...argsSummary],
    exitCode: result.status,
    durationMs: Date.now() - startedAt,
    expectedPattern: mustMatch ? String(mustMatch) : null,
    patternMatched: matched,
    scriptErrors,
    externalStatus: extractExternalStatus(output),
    stdoutTail: tail(result.stdout, 14),
    stderrTail: tail(result.stderr, 8),
    ok,
  };
  commands.push(entry);
  passed = passed && ok;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} exit=${result.status} ${Date.now() - startedAt}ms`);
  return result;
}

try {
  const files = buildGodotReferenceFiles({ title: 'Godot Reference Parity QA' });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);

  const base = ['--headless', '--path', dir];
  run('import', [...base, '--import'], null);
  run('legacy_selftest', [...base, '--script', 'res://verify.gd'], /SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=3 completed=3 runComplete=true .*shadowHit=true/);
  run('external_selftest', [...base, '--script', 'res://verify_external.gd'], /SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE failures=0/);

  const validQuery = buildGodotReferenceQuery({
    audio: validExternalAudio(),
    anim: validExternalAnimation(),
    cine: validExternalCinematic(),
    character: GODOT_REFERENCE_EXTERNAL_SVG,
  });
  run('cli_valid_query', [...base, '--quit-after', '3', '--', `--shall-query=${validQuery}`], /SHALL_GODOT_REFERENCE_EXTERNAL_QUERY \{[^\n]*"audio":"accepted"[^\n]*"character":"loaded"[^\n]*"cine":"accepted"[^\n]*\}/);
  run('cli_invalid_query', [...base, '--quit-after', '3', '--', '--shall-query=?audio=!!!!&anim=!!!!&cine=!!!!&character=!!!!'], /SHALL_GODOT_REFERENCE_EXTERNAL_QUERY \{[^\n]*"audio":"rejected"[^\n]*"characterReason":"invalid_base64_chars"[^\n]*\}/);
} finally {
  if (process.env.KEEP_QA_DATA !== '1') rmSync(dir, { recursive: true, force: true });
}

mkdirSync(dirname(REPORT), { recursive: true });
const report = {
  area: 'godot-reference-external-query-pipeline',
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, arch: process.arch, godotVersion, godotBinary: GODOT },
  scope: 'headless Godot 4.8: parser validation + main-scene integration + CLI --shall-query loading',
  result: passed ? 'PASS' : 'FAIL',
  summary: {
    commands: commands.length,
    passed: commands.filter((command) => command.ok).length,
    failed: commands.filter((command) => !command.ok).length,
  },
  commands,
  knownGaps: [
    'world= generated-world query override from the web reference is not ported',
    'Arabic mixed-direction layout polish is not part of this workstream',
    'synthesized audio envelope approximates the web WebAudio attack/decay shape',
    'anim applies to the default player circle too; cine is a sequential overlay with C-dismiss',
  ],
};
writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${report.result}: ${report.summary.passed}/${report.summary.commands} commands. Evidence: ${REPORT}`);
process.exit(passed ? 0 : 1);
