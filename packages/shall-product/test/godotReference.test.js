import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGodotReferenceFiles } from '../src/godotReference.js';
import {
  GODOT_REFERENCE_EXTERNAL_SVG,
  buildGodotReferenceQuery,
  encodeQueryValue,
  validExternalAnimation,
  validExternalAudio,
  validExternalCinematic,
} from '../src/godotReferenceQueryFixtures.js';

const GODOT_BIN = process.env.GODOT_BIN || '/Applications/Godot.app/Contents/MacOS/Godot';
const HAS_GODOT = existsSync(GODOT_BIN);

test('Godot reference builder emits the external query validator and wired pipeline', () => {
  const files = buildGodotReferenceFiles({ title: 'Query <Parity>' });
  for (const name of ['project.godot', 'main.tscn', 'main.gd', 'external_query.gd', 'verify.gd', 'verify_external.gd', 'README.md', 'levels.json']) {
    assert.ok(files[name], `${name} generated`);
  }
  const main = files['main.gd'];
  const validator = files['external_query.gd'];
  const verify = files['verify_external.gd'];
  assert.match(main, /const ExternalQuery = preload\("res:\/\/external_query\.gd"\)/); assert.match(main, /Input\.is_key_pressed\(KEY_D\)/); assert.match(main, /Input\.is_key_pressed\(KEY_W\)/); assert.match(main, /Vector2\(wasd_x, wasd_y\)/);
  assert.match(main, /window\.location\.search/);
  assert.match(main, /--shall-query=/);
  assert.match(main, /func load_external_query\(search: String\) -> Dictionary:/);
  assert.match(main, /load_svg_from_string/);
  assert.match(main, /_draw_cinematic\(p\)/);
  assert.match(main, /_draw_player\(p\)/);
  assert.match(main, /draw_set_transform/);
  assert.match(main, /externalAudioPlays/);
  assert.match(main, /KEY_C/);
  assert.match(main, /_trace_state\(\)/);
  // Legacy three-level reference wiring must remain present.
  assert.match(main, /SPEED = 150\.0/);
  assert.match(main, /InputEventScreenTouch/);
  assert.match(main, /KEY_M/);
  assert.match(main, /_tone\(/);
  assert.match(main, /const SPEED = 150\.0/);
  assert.match(main, /Lights complete|allComplete|levelComplete/);
  // The validator is pure data code: no eval, shell, or scene-loading calls.
  assert.doesNotMatch(validator, /\beval\s*\(/);
  assert.doesNotMatch(validator, /OS\.execute|JavaScriptBridge|load\s*\(/);
  assert.match(validator, /JSON\.parse_string/);
  assert.match(validator, /Marshalls\.base64_to_raw/);
  assert.match(validator, /AUDIO_WAVEFORMS = \["sine", "triangle", "square", "sawtooth"\]/);
  assert.match(validator, /CINEMATIC_SCENES = \["arrival", "lantern", "shadow"\]/);
  assert.match(validator, /character_unsafe_svg/);
  assert.match(validator, /func parse_query\(search: String\) -> Dictionary:/);
  assert.match(verify, /SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE/);
  assert.match(verify, /EQUERY\.parse_query/);
  assert.match(files['README.md'], /Known parity gaps/);
  assert.match(files['README.md'], /world/);
  assert.match(files['README.md'], /window\.location\.search/);
});

test('query fixtures encode valid web-reference shapes as base64url', () => {
  const query = buildGodotReferenceQuery({
    audio: validExternalAudio(),
    anim: validExternalAnimation(),
    cine: validExternalCinematic(),
    character: GODOT_REFERENCE_EXTERNAL_SVG,
  });
  assert.ok(query.startsWith('?'));
  const params = new URLSearchParams(query);
  assert.deepEqual(JSON.parse(Buffer.from(params.get('audio'), 'base64url').toString('utf8')), validExternalAudio());
  assert.deepEqual(JSON.parse(Buffer.from(params.get('anim'), 'base64url').toString('utf8')), validExternalAnimation());
  assert.deepEqual(JSON.parse(Buffer.from(params.get('cine'), 'base64url').toString('utf8')), validExternalCinematic());
  assert.equal(Buffer.from(params.get('character'), 'base64url').toString('utf8'), GODOT_REFERENCE_EXTERNAL_SVG);
  assert.equal(validExternalAudio().frequencies.length <= 8, true);
  assert.equal(validExternalAnimation().keyframes.length >= 2 && validExternalAnimation().keyframes.length <= 32, true);
  assert.equal(validExternalCinematic().panels.length >= 1 && validExternalCinematic().panels.length <= 6, true);
  assert.equal(encodeQueryValue('abc'), Buffer.from('abc').toString('base64url'));
  assert.equal(buildGodotReferenceQuery({}), '');
});

test('Godot 4.8 headless runs legacy and external query self-tests plus CLI query loading', { skip: HAS_GODOT ? false : `Godot not found at ${GODOT_BIN}`, timeout: 300000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-godot-reference-test-'));
  try {
    const files = buildGodotReferenceFiles({ title: `Godot Reference Query QA ${process.pid}` });
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);

    const imp = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--import'], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(imp.status, 0, `import failed: ${imp.stderr || imp.stdout}`);

    const legacy = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--script', 'res://verify.gd'], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(legacy.status, 0, `legacy verify failed: ${legacy.stderr || legacy.stdout}`);
    assert.match(legacy.stdout, /SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=3 completed=3 runComplete=true/);
    assert.match(legacy.stdout, /shadowHit=true/);
    assert.match(legacy.stdout, /SHALL_GODOT_REFERENCE_EXTERNAL_QUERY \{"anim":"absent","audio":"absent","character":"absent","cine":"absent"\}/);
    assert.doesNotMatch(legacy.stdout + legacy.stderr, /SCRIPT ERROR|Parse Error/);

    const external = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--script', 'res://verify_external.gd'], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(external.status, 0, `external verify failed: ${external.stderr || external.stdout}`);
    assert.match(external.stdout, /SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE failures=0/);
    assert.match(external.stdout, /"character":"loaded"/);
    assert.match(external.stdout, /"characterReason":"character_unsafe_svg"/);
    assert.match(external.stdout, /"animReason":"anim_keyframes"/);
    assert.doesNotMatch(external.stdout + external.stderr, /SCRIPT ERROR|Parse Error|SELFTEST_FAIL/);

    const validQuery = buildGodotReferenceQuery({
      audio: validExternalAudio(),
      anim: validExternalAnimation(),
      cine: validExternalCinematic(),
      character: GODOT_REFERENCE_EXTERNAL_SVG,
    });
    const cli = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--quit-after', '3', '--', `--shall-query=${validQuery}`], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(cli.status, 0, `cli query run failed: ${cli.stderr || cli.stdout}`);
    const validMarker = cli.stdout.match(/SHALL_GODOT_REFERENCE_EXTERNAL_QUERY (\{[^\n]*\})/);
    assert.ok(validMarker, `missing external query marker in: ${cli.stdout}`);
    assert.deepEqual(JSON.parse(validMarker[1]), { anim: 'accepted', audio: 'accepted', character: 'loaded', cine: 'accepted' });
    assert.doesNotMatch(cli.stdout + cli.stderr, /SCRIPT ERROR|Parse Error/);

    const invalidQuery = '?audio=!!!!&anim=!!!!&cine=!!!!&character=!!!!';
    const rejected = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--quit-after', '3', '--', `--shall-query=${invalidQuery}`], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(rejected.status, 0, `invalid query run failed: ${rejected.stderr || rejected.stdout}`);
    const rejectedMarker = rejected.stdout.match(/SHALL_GODOT_REFERENCE_EXTERNAL_QUERY (\{[^\n]*\})/);
    assert.ok(rejectedMarker, `missing rejected marker in: ${rejected.stdout}`);
    const rejectedStatus = JSON.parse(rejectedMarker[1]);
    for (const channel of ['anim', 'audio', 'character', 'cine']) {
      assert.equal(rejectedStatus[channel], 'rejected');
      assert.equal(rejectedStatus[`${channel}Reason`], 'invalid_base64_chars');
    }
    assert.doesNotMatch(rejected.stdout + rejected.stderr, /SCRIPT ERROR|Parse Error/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
