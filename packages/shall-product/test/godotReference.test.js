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
  for (const name of ['project.godot', 'main.tscn', 'main.gd', 'external_query.gd', 'world_query.gd', 'verify.gd', 'verify_external.gd', 'verify_world.gd', 'README.md', 'levels.json']) {
    assert.ok(files[name], `${name} generated`);
  }
  const main = files['main.gd'];
  const validator = files['external_query.gd'];
  const worldValidator = files['world_query.gd'];
  const worldVerify = files['verify_world.gd'];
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
  // Generated-world override: preload, safe validator, single-level install and trace fields.
  assert.match(main, /const WorldQuery = preload\("res:\/\/world_query\.gd"\)/);
  assert.match(main, /func _apply_world_query\(search: String\) -> void:/);
  assert.match(main, /WorldQuery\.world_from_query\(search\)/);
  assert.match(main, /var default_levels: Array = \[\]/);
  assert.match(main, /LEVELS = \[parsed\["spec"\]\] if loaded else default_levels/);
  assert.match(main, /"world": world_status/);
  assert.match(main, /"worldReason": world_reason if world_status == "rejected" else null/);
  assert.match(main, /"levelCount": LEVELS\.size\(\)/);
  assert.match(main, /"levelSeed": float\(_level\(\)\.get\("seed", 0\)\)/);
  assert.match(main, /"shadowX": shadow_pos\.x if has_shadow else null/);
  assert.match(main, /"shadowY": shadow_pos\.y if has_shadow else null/);
  assert.match(main, /"hasShadow": has_shadow/);
  assert.match(main, /"shadowSpeed": shadow_speed/);
  assert.match(main, /"elapsed": elapsed, "elapsedMs": int\(round\(elapsed \* 1000\.0\)\)/);
  assert.match(main, /"levelTitle": _level_title\(\)/);
  // Existing trace keys remain present.
  for (const key of ['"x": player.x', '"y": player.y', '"level": level_index', '"levelId"', '"remaining": remaining', '"completed": completed.size()', '"external": external_status', '"animationFrames"', '"draws": draw_count']) {
    assert.ok(main.includes(key), `main.gd trace keeps ${key}`);
  }
  // Arabic mixed-direction HUD/layout polish.
  assert.match(main, /func _draw_label\(pos: Vector2, text: String, width: float, font_size: int, ink: Color\) -> void:/);
  assert.match(main, /TextServer\.DIRECTION_RTL/);
  assert.match(main, /TextServer\.DIRECTION_LTR/);
  assert.match(main, /HORIZONTAL_ALIGNMENT_RIGHT, width, font_size, ink, 3, TextServer\.DIRECTION_RTL/);
  assert.match(main, /"hints": "M mute · L language · V variant · R restart · N next"/);
  assert.match(main, /"hints": "\\u2066M\\u2069 كتم · \\u2066L\\u2069 اللغة/);
  assert.match(main, /"touchHint": "Touch \/ mouse: hold the arrow buttons to move"/);
  assert.match(main, /_t\("touchHint"\)/);
  assert.match(main, /_draw_label\(Vector2\(20, 43\), _t\("controls"\), 600, 11, ink\)/);
  assert.match(main, /var fps_line_ar := "%d %s · \\u2066%s\\u2069" %/);
  assert.match(main, /if str\(key\) == "_sum":\s+continue/);
  assert.match(main, /for key in touch_dirs\.keys\(\):/);
  assert.match(main, /# Language\/mute\/cinematic changes must repaint/);
  assert.match(main, /while heading_size > 12 and ui_font\.get_string_size\(heading, HORIZONTAL_ALIGNMENT_LEFT, -1, heading_size\)\.x > 468\.0:/);
  assert.match(main, /Rect2\(524, 370, 54, 32\)/);
  assert.match(main, /Rect2\(558, 406, 54, 32\)/);
  assert.match(main, /if language == "ar":\s+return \{"up": Rect2\(524, 370/);
  // The world validator is pure data code: no eval, shell, scene-loading or network calls.
  assert.match(worldValidator, /extends RefCounted/);
  assert.match(worldValidator, /const EQ = preload\("res:\/\/external_query\.gd"\)/);
  assert.match(worldValidator, /static func parse_world\(raw: String\) -> Dictionary:/);
  assert.match(worldValidator, /static func world_from_query\(search: String\) -> Dictionary:/);
  assert.match(worldValidator, /MAX_WALLS = 80/);
  assert.match(worldValidator, /MAX_FIREFLIES = 40/);
  assert.match(worldValidator, /"id": "generated"/);
  assert.match(worldValidator, /world_no_fireflies/);
  assert.match(worldValidator, /world_start_outside/);
  assert.match(worldValidator, /world_wall_size/);
  assert.doesNotMatch(worldValidator, /\beval\s*\(|OS\.execute|JavaScriptBridge|\bload\s*\(|HTTPRequest|https?:\/\//);
  assert.match(worldVerify, /SHALL_GODOT_REFERENCE_WORLD_SELFTEST_DONE/);
  assert.match(worldVerify, /WQUERY\.parse_world/);
  assert.match(worldVerify, /scene\.load_external_query\("\?world=" \+ good\)/);
  assert.match(worldVerify, /scene\.default_levels\.size\(\) == 3/);
  assert.match(verify, /SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE/);
  assert.match(verify, /EQUERY\.parse_query/);
  assert.match(files['README.md'], /Known parity gaps/);
  assert.match(files['README.md'], /world/);
  assert.match(files['README.md'], /verify_world\.gd/);
  assert.match(files['README.md'], /`world`: base64url\(JSON\)/);
  assert.match(files['README.md'], /ONE generated level/);
  assert.doesNotMatch(files['README.md'], /`world` query override is not ported|mixed-direction layout polish is not done/);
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

test('Godot 4.8 headless runs legacy, external-query and world-override self-tests plus CLI query loading', { skip: HAS_GODOT ? false : `Godot not found at ${GODOT_BIN}`, timeout: 300000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-godot-reference-test-'));
  try {
    const files = buildGodotReferenceFiles({ title: `Godot Reference Query QA ${process.pid}` });
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);

    const imp = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--import'], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(imp.status, 0, `import failed: ${imp.stderr || imp.stdout}`);

    const legacy = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--script', 'res://verify.gd'], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(legacy.status, 0, `legacy verify failed: ${legacy.stderr || legacy.stdout}`);
    assert.match(legacy.stdout, /SHALL_GODOT_REFERENCE_SELFTEST_DONE levels=3 completed=3 runComplete=true/);
    assert.match(legacy.stdout, /shadowHit=true rtlDpad=true touchRelease=true/);
    assert.match(legacy.stdout, /SHALL_GODOT_REFERENCE_EXTERNAL_QUERY \{"anim":"absent","audio":"absent","character":"absent","cine":"absent"\}/);
    assert.doesNotMatch(legacy.stdout + legacy.stderr, /SCRIPT ERROR|Parse Error/);

    const external = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--script', 'res://verify_external.gd'], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(external.status, 0, `external verify failed: ${external.stderr || external.stdout}`);
    assert.match(external.stdout, /SHALL_GODOT_REFERENCE_EXTERNAL_SELFTEST_DONE failures=0/);
    assert.match(external.stdout, /"character":"loaded"/);
    assert.match(external.stdout, /"characterReason":"character_unsafe_svg"/);
    assert.match(external.stdout, /"animReason":"anim_keyframes"/);
    assert.doesNotMatch(external.stdout + external.stderr, /SCRIPT ERROR|Parse Error|SELFTEST_FAIL/);

    const worldSelf = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--script', 'res://verify_world.gd'], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(worldSelf.status, 0, `world verify failed: ${worldSelf.stderr || worldSelf.stdout}`);
    assert.match(worldSelf.stdout, /SHALL_GODOT_REFERENCE_WORLD_SELFTEST_DONE failures=0/);
    assert.match(worldSelf.stdout, /SHALL_GODOT_REFERENCE_COMPLETE levels=1 stumbles=0/);
    assert.doesNotMatch(worldSelf.stdout + worldSelf.stderr, /SCRIPT ERROR|Parse Error|WORLD_SELFTEST_FAIL/);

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
    assert.match(cli.stdout, /SHALL_GODOT_REFERENCE_WORLD \{"levels":3,"reason":"","status":"absent"\}/);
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

    // world= override: one generated level when valid, untouched default three when invalid.
    const worldSpec = {
      seed: 17,
      start: { x: 100, y: 200 },
      exit: { x: 520, y: 140, w: 62, h: 64 },
      walls: [[300, 80, 24, 120], [300, 240, 24, 100]],
      fireflies: [[160, 160], [260, 240], [470, 200]],
      shadow: true,
    };
    const worldQuery = `?world=${Buffer.from(JSON.stringify(worldSpec), 'utf8').toString('base64url')}`;
    const worldCli = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--quit-after', '3', '--', `--shall-query=${worldQuery}`], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(worldCli.status, 0, `world cli run failed: ${worldCli.stderr || worldCli.stdout}`);
    assert.match(worldCli.stdout, /SHALL_GODOT_REFERENCE_WORLD \{"levels":1,"reason":"","status":"loaded"\}/);
    assert.match(worldCli.stdout, /SHALL_GODOT_REFERENCE_EXTERNAL_QUERY \{"anim":"absent","audio":"absent","character":"absent","cine":"absent"\}/);
    assert.doesNotMatch(worldCli.stdout + worldCli.stderr, /SCRIPT ERROR|Parse Error/);

    const badWorld = spawnSync(GODOT_BIN, ['--headless', '--path', dir, '--quit-after', '3', '--', '--shall-query=?world=!!!!'], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
    assert.equal(badWorld.status, 0, `invalid world cli run failed: ${badWorld.stderr || badWorld.stdout}`);
    assert.match(badWorld.stdout, /SHALL_GODOT_REFERENCE_WORLD \{"levels":3,"reason":"invalid_base64_chars","status":"rejected"\}/);
    assert.doesNotMatch(badWorld.stdout + badWorld.stderr, /SCRIPT ERROR|Parse Error/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
