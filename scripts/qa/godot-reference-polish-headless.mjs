#!/usr/bin/env node
/**
 * Headless QA for the Godot reference polish workstream (worker-18):
 *   - generated-world `world=` query override parity (valid/invalid CLI runs)
 *   - three built-in levels still complete (verify.gd)
 *   - external query pipeline unaffected (verify_external.gd)
 *   - world validator + scene integration (verify_world.gd)
 *
 * Generates the reference project into a throwaway directory, runs real Godot
 * 4.8 headless commands and writes
 *   reports/evidence/godot-reference-polish-headless-2026-12-21.json
 *
 * Usage: node scripts/qa/godot-reference-polish-headless.mjs
 * Env:   GODOT_BIN (default /Applications/Godot.app/Contents/MacOS/Godot)
 *        KEEP_QA_DATA=1 keeps the temp project directory.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGodotReferenceFiles } from '../../packages/shall-product/src/godotReference.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GODOT = process.env.GODOT_BIN || '/Applications/Godot.app/Contents/MacOS/Godot';
const REPORT = join(ROOT, 'reports/evidence/godot-reference-polish-headless-2026-12-21.json');
const SHOT_DIR = join(ROOT, 'reports/screenshots');

if (!existsSync(GODOT)) {
  console.error(`Godot binary not found: ${GODOT}. Set GODOT_BIN.`);
  process.exit(2);
}

const versionResult = spawnSync(GODOT, ['--version'], { encoding: 'utf8', timeout: 30000 });
const godotVersion = String(versionResult.stdout || versionResult.stderr || '').trim();
const dir = mkdtempSync(join(tmpdir(), 'shall-godot-polish-headless-'));
const commands = [];
let passed = true;

function tail(text, lines) {
  return String(text || '').trimEnd().split('\n').slice(-lines).join('\n');
}

function extractMarker(output, name) {
  const match = output.match(new RegExp(`SHALL_GODOT_REFERENCE_${name} (\\{[^\\n]*\\})`));
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

function run(name, args, checks) {
  const startedAt = Date.now();
  const result = spawnSync(GODOT, args, { encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  const scriptErrors = output.split('\n').filter((line) => /SCRIPT ERROR|Parse Error|SELFTEST_FAIL/.test(line));
  const failures = [];
  for (const [label, fn] of Object.entries(checks)) {
    let ok = false;
    try { ok = Boolean(fn(output)); } catch { ok = false; }
    if (!ok) failures.push(label);
  }
  const ok = result.status === 0 && scriptErrors.length === 0 && failures.length === 0;
  commands.push({
    name,
    command: ['godot', ...args.map((arg) => (arg.length > 220 ? `${arg.slice(0, 220)}…[${arg.length} chars]` : arg))],
    exitCode: result.status,
    durationMs: Date.now() - startedAt,
    failedChecks: failures,
    scriptErrors,
    world: extractMarker(output, 'WORLD'),
    externalStatus: extractMarker(output, 'EXTERNAL_QUERY'),
    stdoutTail: tail(result.stdout, 14),
    stderrTail: tail(result.stderr, 8),
    ok,
  });
  passed = passed && ok;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} exit=${result.status} ${Date.now() - startedAt}ms${failures.length ? ` failed=${failures.join(';')}` : ''}`);
  return result;
}

try {
  const files = buildGodotReferenceFiles({ title: 'Godot Reference Polish QA' });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);

  const base = ['--headless', '--path', dir];
  run('import', [...base, '--import'], {});
  run('legacy_selftest', [...base, '--script', 'res://verify.gd'], {
    'three levels complete': (o) => /SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=3 completed=3 runComplete=true/.test(o),
    'shadow stumble selftest': (o) => /shadowHit=true rtlDpad=true touchRelease=true/.test(o),
    'mirrored RTL d-pad hit rects + release clears direction': (o) => /rtlDpad=true touchRelease=true/.test(o),
    'world absent marker keeps three levels': (o) => /SHALL_GODOT_REFERENCE_WORLD \{"levels":3,"reason":"","status":"absent"\}/.test(o),
    'external channels absent': (o) => /SHALL_GODOT_REFERENCE_EXTERNAL_QUERY \{"anim":"absent","audio":"absent","character":"absent","cine":"absent"\}/.test(o),
  });
  run('external_selftest', [...base, '--script', 'res://verify_external.gd'], {
    'external pipeline self-test passes': (o) => /SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE failures=0/.test(o),
    'character loaded': (o) => /"character":"loaded"/.test(o),
    'unsafe svg rejected': (o) => /"characterReason":"character_unsafe_svg"/.test(o),
  });
  run('world_selftest', [...base, '--script', 'res://verify_world.gd'], {
    'world self-test passes': (o) => /SHALL_GODOT_REFERENCE_WORLD_SELFTEST_DONE failures=0/.test(o),
    'single generated level completes': (o) => /SHALL_GODOT_REFERENCE_COMPLETE levels=1 stumbles=0/.test(o),
  });

  const validWorld = {
    seed: 17,
    start: { x: 100, y: 200 },
    exit: { x: 520, y: 140, w: 62, h: 64 },
    walls: [[300, 80, 24, 120], [300, 240, 24, 100]],
    fireflies: [[160, 160], [260, 240], [470, 200]],
    shadow: true,
  };
  const validWorldQuery = `?world=${Buffer.from(JSON.stringify(validWorld), 'utf8').toString('base64url')}`;
  run('cli_valid_world', [...base, '--quit-after', '3', '--', `--shall-query=${validWorldQuery}`], {
    'valid world loads one generated level': (o) => /SHALL_GODOT_REFERENCE_WORLD \{"levels":1,"reason":"","status":"loaded"\}/.test(o),
    'external channels remain absent': (o) => /SHALL_GODOT_REFERENCE_EXTERNAL_QUERY \{"anim":"absent","audio":"absent","character":"absent","cine":"absent"\}/.test(o),
  });
  run('cli_invalid_world_b64', [...base, '--quit-after', '3', '--', '--shall-query=?world=!!!!'], {
    'malformed world rejected safely': (o) => /SHALL_GODOT_REFERENCE_WORLD \{"levels":3,"reason":"invalid_base64_chars","status":"rejected"\}/.test(o),
  });
  const outOfBoundsWorld = Buffer.from(JSON.stringify({ ...validWorld, start: { x: 5, y: 200 } }), 'utf8').toString('base64url');
  run('cli_out_of_bounds_world', [...base, '--quit-after', '3', '--', `--shall-query=?world=${outOfBoundsWorld}`], {
    'out-of-bounds start rejected': (o) => /SHALL_GODOT_REFERENCE_WORLD \{"levels":3,"reason":"world_start_outside","status":"rejected"\}/.test(o),
  });
  const noFliesWorld = Buffer.from(JSON.stringify({ ...validWorld, fireflies: [] }), 'utf8').toString('base64url');
  run('cli_no_fireflies_world', [...base, '--quit-after', '3', '--', `--shall-query=?world=${noFliesWorld}`], {
    'empty fireflies rejected': (o) => /SHALL_GODOT_REFERENCE_WORLD \{"levels":3,"reason":"world_no_fireflies","status":"rejected"\}/.test(o),
  });
  const wallSizeWorld = Buffer.from(JSON.stringify({ ...validWorld, walls: [[300, 80, 700, 120]] }), 'utf8').toString('base64url');
  run('cli_wall_size_world', [...base, '--quit-after', '3', '--', `--shall-query=?world=${wallSizeWorld}`], {
    'oversize wall rejected': (o) => /SHALL_GODOT_REFERENCE_WORLD \{"levels":3,"reason":"world_wall_size","status":"rejected"\}/.test(o),
  });
} finally {
  if (process.env.KEEP_QA_DATA !== '1') rmSync(dir, { recursive: true, force: true });
}

mkdirSync(dirname(REPORT), { recursive: true });
const report = {
  area: 'godot-reference-polish',
  workstream: 'godot-polish (worker-18)',
  mode: 'headless_godot_4_8',
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, arch: process.arch, godotVersion, godotBinary: GODOT },
  scope: 'real Godot 4.8 headless: legacy 3-level selftest, external pipeline selftest, world validator selftest, world CLI valid/invalid runs',
  result: passed ? 'PASS' : 'FAIL',
  summary: {
    commands: commands.length,
    passed: commands.filter((command) => command.ok).length,
    failed: commands.filter((command) => !command.ok).length,
  },
  commands,
  knownRemainingDifferences: [
    'synthesized audio envelope approximates the web WebAudio attack/decay shape',
    'anim applies to the default player circle too; cine is a sequential overlay with C-dismiss instead of a single flash message',
    'web HTML buttons/selects are replaced by keyboard/touch controls (d-pad mirrors to the right in Arabic)',
  ],
};
writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${report.result}: ${report.summary.passed}/${report.summary.commands} commands. Evidence: ${REPORT}`);
process.exit(passed ? 0 : 1);
