import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { GameStudioService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Synthetic game project','greenfield');`);
  return db;
}

test('Game Studio creates project + deterministic draft GDD versions and engine registry', () => {
  const db = setup();
  const svc = new GameStudioService(db, { engineDiscover: () => [
    { adapterKey: 'unity', name: 'Unity', version: '6000.1.2f1', installPath: '/synthetic/Unity.app', status: 'detected', capabilities: { adapter: 'unity', automationVerified: false } },
    { adapterKey: 'godot', name: 'Godot', version: null, installPath: '', status: 'not_detected', capabilities: { adapter: 'godot' } },
  ] });
  const game = svc.createGame({ projectId: 'p1', name: 'Original Test Game', concept: 'A small original test concept about a lantern and a quiet forest.', genre: 'adventure', platforms: ['android','ios'], engine: 'auto' });
  assert.equal(game.projectId, 'p1'); assert.equal(game.status, 'concept'); assert.equal(game.latestGdd.version, 1); assert.equal(game.latestGdd.status, 'draft');
  assert.equal(game.latestGdd.sections.gameTitle, 'Original Test Game'); assert.match(game.latestGdd.sections.concept, /lantern/); assert.ok(game.latestGdd.assumptions.length >= 1);
  const v2 = svc.generateGdd(game.id); assert.equal(v2.version, 2); assert.equal(svc.getGame(game.id).gddVersions.length, 2);
  const listed = svc.listGames({ projectId: 'p1' }); assert.equal(listed.length, 1); assert.equal(listed[0].gddVersionCount, 2); assert.equal(listed[0].latestGdd.version, 2);
  const engines = svc.discoverEngines(); const unity = engines.find((e) => e.adapterKey === 'unity'); const godot = engines.find((e) => e.adapterKey === 'godot');
  assert.equal(unity.status, 'detected'); assert.equal(unity.version, '6000.1.2f1'); assert.equal(godot.status, 'not_detected');
  assert.equal(svc.setEngineConfigured(unity.id, true).status, 'configured'); assert.equal(svc.setEngineConfigured(unity.id, false).status, 'detected');
  assert.throws(() => svc.setEngineConfigured(godot.id, true), /undetected engine cannot be configured/);
  assert.throws(() => svc.createGame({ projectId: 'missing', name: 'X', concept: 'X' }), /project not found/);
  assert.throws(() => svc.createGame({ projectId: 'p1', name: 'X', concept: 'X', platforms: ['ios','ios2'] }), /platforms must be/);
  assert.throws(() => svc.createGame({ projectId: 'p1', name: 'X', concept: 'X', engine: 'unknown' }), /engine must be/);
  assert.equal(svc.getGdd('missing'), null);
  db.close();
});


test('Game Studio GDD approval, owner traceability, isolated workspace scaffold and budgets fail closed', () => {
  const db = setup(); const dataDir = mkdtempSync(join(tmpdir(), 'shall-game-scaffold-')); try {
    const svc = new GameStudioService(db, { dataDir });
    const game = svc.createGame({ projectId: 'p1', name: 'Approval Test Game', concept: 'A lantern carrying fox crosses three quiet meadows.' });
    assert.equal(game.budget.monthlyLimitCents, 0); assert.equal(game.budget.remainingCents, 0);
    assert.equal(game.workspaceRef, `game-projects/${game.id}`);
    const dir = join(dataDir, 'game-projects', game.id);
    assert.ok(existsSync(join(dir, 'game-project.json'))); assert.ok(existsSync(join(dir, 'README.md'))); assert.ok(existsSync(join(dir, 'GDD-v1.md')));
    const manifest = JSON.parse(readFileSync(join(dir, 'game-project.json'), 'utf8')); assert.equal(manifest.id, game.id); assert.match(manifest.boundary, /optional Godot 4 project scaffold/);
    assert.equal(game.latestGdd.status, 'draft'); assert.equal(game.latestGdd.traceability.source, 'owner_concept_prompt'); assert.equal(game.latestGdd.traceability.gameId, game.id);
    const approved = svc.approveGdd(game.latestGdd.id, { userId: 'u1', note: 'Owner approved GDD v1 for validation' });
    assert.equal(approved.status, 'approved'); assert.equal(approved.approvedBy, 'u1'); assert.equal(approved.ownerNote, 'Owner approved GDD v1 for validation'); assert.ok(approved.approvedAt);
    assert.equal(svc.getGame(game.id).status, 'gdd_approved'); assert.equal(svc.getGame(game.id).latestGdd.status, 'approved');
    assert.match(readFileSync(join(dir, 'latest-gdd.json'), 'utf8'), /"status": "approved"/);
    const v2 = svc.generateGdd(game.id); assert.equal(v2.status, 'draft'); assert.throws(() => svc.approveGdd(approved.id, { userId: 'u1' }), /only the latest GDD draft/); assert.equal(svc.approveGdd(v2.id, { userId: 'u1' }).status, 'approved');
    assert.throws(() => svc.approveGdd(v2.id, { userId: 'missing' }), /approving owner not found/);
    const denied = svc.checkCostIntent(game.id, { amountCents: 500, category: '3d_assets', description: 'Paid 3D asset estimate' }); assert.equal(denied.allowed, false); assert.equal(denied.decision, 'deny'); assert.match(denied.reason, /no paid provider was called/);
    assert.equal(svc.listCostEvents(game.id).filter((e) => e.kind === 'denied').length, 1);
    assert.equal(svc.setBudget(game.id, { monthlyLimitCents: 1000 }).remainingCents, 1000);
    const allowed = svc.checkCostIntent(game.id, { amountCents: 500, category: 'audio', description: 'Within cap estimate' }); assert.equal(allowed.allowed, true); assert.equal(allowed.decision, 'allow_estimate'); assert.equal(allowed.budget.spentCents, 0); assert.equal(allowed.budget.remainingCents, 1000);
    assert.equal(svc.checkCostIntent(game.id, { amountCents: 1500 }).allowed, false); assert.ok(svc.listCostEvents(game.id).some((e) => e.kind === 'denied'));
    assert.throws(() => svc.setBudget(game.id, { monthlyLimitCents: -1 }), /monthlyLimitCents/); assert.throws(() => svc.checkCostIntent(game.id, { amountCents: 0 }), /amountCents/); assert.throws(() => svc.getBudget('missing'), /game project not found/);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('Game Studio creative provider catalogue distinguishes local kits from unconnected catalog entries', () => {
  const db = setup(); const svc = new GameStudioService(db);
  const providers = svc.listCreativeProviders(); const canvas = providers.find((p) => p.integrationKey === 'local_canvas'); const external = providers.find((p) => p.id === 'prov_external_marketplace');
  assert.equal(canvas.connected, true); assert.equal(canvas.costClass, 'free'); assert.equal(external.connected, false); assert.equal(external.costClass, 'metered'); assert.ok(external.status === 'disabled');
  assert.ok(providers.some((p) => p.integrationKey === 'webaudio_synth' && p.connected));
  const registered = svc.registerCreativeProvider({ name: 'Owner pixel atlas', categories: ['2d_visuals','assets'], license: 'Owner-created; rights recorded', costClass: 'free', notes: 'Not connected yet' });
  assert.equal(registered.status, 'catalog_only'); assert.equal(registered.connected, false);
  assert.throws(() => svc.registerCreativeProvider({ name: 'Bad category', categories: ['magic'] }), /categories must be/);
  assert.throws(() => svc.registerCreativeProvider({ name: 'Bad cost', categories: ['audio'], costClass: 'free-unlimited' }), /costClass must be/);
  assert.throws(() => svc.registerCreativeProvider({ name: 'Owner pixel atlas', categories: ['audio'] }), /already exists/);
  assert.equal(svc.listCreativeProviders().length, providers.length + 1);
});

test('Creative Studios generate deterministic original characters, worlds and animations; unsafe SVG import fails closed', () => {
  const db = setup(); const svc = new GameStudioService(db); const game = svc.createGame({ projectId: 'p1', name: 'Studio Test Game', concept: 'Original lantern fox studio test.' });
  const character = svc.createCharacter(game.id, { name: 'Ember Fox', palette: 'ember' }); assert.equal(character.kind, 'character'); assert.equal(character.version, 1); assert.equal(character.status, 'draft'); assert.match(character.svgText, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/); assert.doesNotMatch(character.svgText, /<script|onload=|href=/i); assert.equal(character.spec.palette, 'ember'); assert.ok(character.spec.traits.length >= 2);
  const characterAgain = svc.createCharacter(game.id, { name: 'Ember Fox', palette: 'ember' }); assert.equal(characterAgain.id, character.id); assert.equal(characterAgain.version, 2);
  const world = svc.createWorld(game.id, { name: 'Seed 42 Meadow', theme: 'meadow', seed: 42 }); assert.equal(world.spec.seed, 42); assert.equal(world.spec.world.width, 640); assert.equal(world.spec.world.walls.length, 6); assert.ok(world.spec.world.fireflies.length >= 3); assert.match(world.svgText, /viewBox="0 0 640 360"/); assert.ok(world.spec.world.fireflies.every(([x, y]) => x > 20 && x < 620 && y > 56 && y < 344));
  const world2 = svc.createWorld(game.id, { name: 'Seed 42 Other Name', theme: 'meadow', seed: 42 }); assert.deepEqual(world2.spec.world, world.spec.world);
  const animation = svc.createAnimation(game.id, { name: 'Hop Clip', characterAssetId: character.id, clip: 'hop', durationMs: 900 }); assert.equal(animation.kind, 'animation'); assert.equal(animation.spec.clip, 'hop'); assert.ok(animation.spec.keyframes.length >= 3);
  const checked = svc.checkAnimation(animation.id); assert.equal(checked.valid, true); assert.deepEqual(checked.issues, []); assert.equal(svc.getAsset(animation.id).status, 'approved');
  assert.throws(() => svc.createAnimation(game.id, { name: 'Bad Clip', characterAssetId: world.id, clip: 'idle' }), /character asset not found/); assert.throws(() => svc.createAnimation(game.id, { name: 'Bad Duration', characterAssetId: character.id, clip: 'idle', durationMs: 10 }), /durationMs must be/); assert.throws(() => svc.createCharacter(game.id, { name: 'Nope', palette: 'neon' }), /palette must be/); assert.throws(() => svc.createCharacter('missing', { name: 'Nope' }), /game project not found/);
  const imported = svc.importCreativeAsset(game.id, { kind: 'character', name: 'Owner SVG', svgText: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7" fill="#ff6b35"/></svg>' }); assert.equal(imported.spec.imported, true); assert.match(imported.svgText, /<circle/);
  for (const bad of ['<svg><script>alert(1)</script></svg>', '<svg onload="alert(1)"></svg>', '<svg><image href="x.png"/></svg>', '<svg><a href="https://example.com">x</a></svg>', 'not svg']) assert.throws(() => svc.importCreativeAsset(game.id, { kind: 'character', name: 'Bad', svgText: bad }), /SVG|svgText/, bad);
  assert.ok(svc.listAssets({ gameId: game.id, kind: 'character' }).length >= 2); assert.ok(svc.listAssets({ gameId: game.id }).length >= 3);
  const approved = svc.approveAsset(world.id, { userId: 'u1' }); assert.equal(approved.status, 'approved');
});

test('Monetization sandbox defaults off, uses virtual sparks only and never enables real payments or ads', () => {
  const db = setup(); const svc = new GameStudioService(db); const game = svc.createGame({ projectId: 'p1', name: 'Sandbox Test Game', concept: 'Test virtual sparks only.' });
  const initial = svc.getMonetization(game.id); assert.equal(initial.sandboxEnabled, false); assert.equal(initial.realPaymentsEnabled, false); assert.equal(initial.adsEnabled, false); assert.equal(initial.wallet.balanceSparks, 0); assert.equal(initial.products.length, 2); assert.match(initial.boundary, /no real payments/);
  assert.throws(() => svc.earnSandboxSparks(game.id, { sparks: 3 }), /enable the monetization sandbox/); assert.throws(() => svc.setMonetizationPolicy(game.id, { sandboxEnabled: true, realPaymentsEnabled: true }), /real payments and live ads are disabled/); assert.throws(() => svc.setMonetizationPolicy(game.id, { sandboxEnabled: true, adsEnabled: true }), /real payments and live ads are disabled/);
  assert.equal(svc.setMonetizationPolicy(game.id, { sandboxEnabled: true }).sandboxEnabled, true); assert.equal(svc.earnSandboxSparks(game.id, { sparks: 3, reason: 'level clear' }).wallet.balanceSparks, 3);
  assert.throws(() => svc.purchaseSandboxProduct(game.id, { productId: 'twilight_frame' }), /insufficient sandbox sparks/); assert.equal(svc.earnSandboxSparks(game.id, { sparks: 3 }).wallet.balanceSparks, 6);
  const purchase = svc.purchaseSandboxProduct(game.id, { productId: 'twilight_frame' }); assert.equal(purchase.purchased, true); assert.equal(purchase.balanceSparks, 0); assert.equal(purchase.entitlement.productId, 'twilight_frame');
  const again = svc.purchaseSandboxProduct(game.id, { productId: 'twilight_frame' }); assert.equal(again.alreadyOwned, true); assert.equal(again.balanceSparks, 0); assert.equal(svc.getMonetization(game.id).ledger.filter((e) => e.kind === 'spend').length, 1);
  const final = svc.getMonetization(game.id); assert.equal(final.realPaymentsEnabled, false); assert.equal(final.adsEnabled, false); assert.equal(final.products.find((p) => p.id === 'twilight_frame').owned, true); assert.equal(final.ledger.filter((e) => e.kind === 'earn').length, 2);
  assert.throws(() => svc.purchaseSandboxProduct(game.id, { productId: 'nope' }), /sandbox product not found/); assert.throws(() => svc.earnSandboxSparks(game.id, { sparks: 0 }), /sparks must be/); assert.throws(() => svc.getMonetization('missing'), /game project not found/);
  assert.equal(svc.setMonetizationPolicy(game.id, { sandboxEnabled: false }).sandboxEnabled, false); assert.throws(() => svc.purchaseSandboxProduct(game.id, { productId: 'lantern_trail' }), /enable the monetization sandbox/);
});

test('Per-game active play defaults persist, validate asset ownership/references and build a playable query URL', () => {
  const db = setup(); const svc = new GameStudioService(db); const game = svc.createGame({ projectId: 'p1', name: 'Defaults Game', concept: 'Play defaults test.' }); const other = svc.createGame({ projectId: 'p1', name: 'Other Game', concept: 'Other.' });
  const character = svc.createCharacter(game.id, { name: 'Fox One', palette: 'ember' }); const character2 = svc.createCharacter(game.id, { name: 'Fox Two', palette: 'moss' }); const world = svc.createWorld(game.id, { name: 'Default World', seed: 7 }); const animation = svc.createAnimation(game.id, { name: 'Idle Clip', characterAssetId: character.id, clip: 'idle' }); const otherWorld = svc.createWorld(other.id, { name: 'Foreign World', seed: 9 });
  const empty = svc.getPlayProfile(game.id); assert.equal(empty.playable, false); assert.equal(empty.complete, false); assert.equal(empty.playUrl, '/game/'); assert.deepEqual(empty.defaults, { worldAssetId: null, characterAssetId: null, animationAssetId: null, audioAssetId: null, cinematicAssetId: null });
  const withWorld = svc.setGamePlayDefaults(game.id, { worldAssetId: world.id }); assert.equal(withWorld.defaults.worldAssetId, world.id); assert.equal(withWorld.playable, true); assert.match(withWorld.playUrl, /^\/game\/\?world=/); assert.equal(withWorld.complete, false);
  const withCharacter = svc.setGamePlayDefaults(game.id, { characterAssetId: character.id }); assert.equal(withCharacter.defaults.worldAssetId, world.id); assert.equal(withCharacter.defaults.characterAssetId, character.id);
  const withAnim = svc.setGamePlayDefaults(game.id, { animationAssetId: animation.id }); assert.equal(withAnim.defaults.animationAssetId, animation.id); assert.equal(withAnim.complete, true); assert.match(withAnim.playUrl, /world=.*character=.*anim=/); const params = new URLSearchParams(withAnim.playUrl.split('?')[1]); assert.ok(JSON.parse(Buffer.from(params.get('world'), 'base64').toString('utf8')).walls.length === 6); assert.match(Buffer.from(params.get('character'), 'base64').toString('utf8'), /^<svg/); assert.equal(JSON.parse(Buffer.from(params.get('anim'), 'base64').toString('utf8')).clip, 'idle');
  const changedChar = svc.setGamePlayDefaults(game.id, { characterAssetId: character2.id }); assert.equal(changedChar.defaults.characterAssetId, character2.id); assert.equal(changedChar.defaults.animationAssetId, null); assert.equal(changedChar.complete, false);
  assert.throws(() => svc.setGamePlayDefaults(game.id, { animationAssetId: animation.id }), /animation must reference the active character/);
  assert.throws(() => svc.setGamePlayDefaults(game.id, { worldAssetId: otherWorld.id }), /world asset not found in this game/);
  assert.throws(() => svc.setGamePlayDefaults(game.id, { characterAssetId: animation.id }), /character asset not found in this game/);
  assert.throws(() => svc.setGamePlayDefaults('missing', { worldAssetId: world.id }), /game project not found/);
  const audio = svc.createAudioCue(game.id, { name: 'Default Cue', waveform: 'sine', baseHz: 440, durationMs: 500, notes: [0, 7] }); const cinematic = svc.createCinematic(game.id, { name: 'Default Story', scene: 'arrival', characterAssetId: character2.id }); const full = svc.setGamePlayDefaults(game.id, { worldAssetId: world.id, audioAssetId: audio.id, cinematicAssetId: cinematic.id }); assert.equal(full.fullSet, false); assert.equal(full.audio.id, audio.id); assert.equal(full.cinematic.id, cinematic.id); assert.match(full.playUrl, /audio=.*cine=/);
  const cleared = svc.setGamePlayDefaults(game.id, { worldAssetId: null, characterAssetId: null, animationAssetId: null, audioAssetId: null, cinematicAssetId: null }); assert.equal(cleared.playable, false); assert.equal(cleared.playUrl, '/game/');
  assert.equal(svc.listGames({ projectId: 'p1' }).find((g) => g.id === game.id).playDefaults.worldAssetId, null);
});

test('Audio Studio and Cinematic Studio generate versioned local specs with validation and preview data', () => {
  const db = setup(); const svc = new GameStudioService(db); const game = svc.createGame({ projectId: 'p1', name: 'Audio Cinematic Game', concept: 'Original audio and storyboard studio test.' }); const character = svc.createCharacter(game.id, { name: 'Story Fox', palette: 'moon' });
  const audio = svc.createAudioCue(game.id, { name: 'Lantern Chime', waveform: 'triangle', baseHz: 330, durationMs: 600, notes: [0, 4, 7] }); assert.equal(audio.kind, 'audio'); assert.equal(audio.version, 1); assert.equal(audio.svgText, null); assert.equal(audio.spec.waveform, 'triangle'); assert.equal(audio.spec.frequencies.length, 3); assert.ok(Math.abs(audio.spec.frequencies[0] - 330) < 0.01); assert.ok(audio.spec.frequencies[1] > audio.spec.frequencies[0]); assert.equal(audio.spec.generator, 'procedural_audio_v1');
  const audio2 = svc.createAudioCue(game.id, { name: 'Lantern Chime', waveform: 'sine', baseHz: 440, durationMs: 700, notes: [0, 7] }); assert.equal(audio2.id, audio.id); assert.equal(audio2.version, 2);
  assert.throws(() => svc.createAudioCue(game.id, { name: 'Bad Wave', waveform: 'noise' }), /waveform must be/); assert.throws(() => svc.createAudioCue(game.id, { name: 'Bad Hz', baseHz: 20 }), /baseHz must be/); assert.throws(() => svc.createAudioCue(game.id, { name: 'Bad Duration', durationMs: 50 }), /durationMs must be/); assert.throws(() => svc.createAudioCue(game.id, { name: 'Bad Notes', notes: [0, 99] }), /notes must be/);
  const cinematic = svc.createCinematic(game.id, { name: 'Shadow Beat', scene: 'shadow', characterAssetId: character.id }); assert.equal(cinematic.kind, 'cinematic'); assert.equal(cinematic.spec.scene, 'shadow'); assert.equal(cinematic.spec.panels.length, 3); assert.equal(cinematic.spec.characterAssetId, character.id); assert.match(cinematic.svgText, /viewBox="0 0 640 156"/); assert.match(cinematic.svgText, /Procedural cinematic storyboard/);
  assert.throws(() => svc.createCinematic(game.id, { name: 'Bad Scene', scene: 'explosion' }), /scene must be/); assert.throws(() => svc.createCinematic(game.id, { name: 'Bad Character', characterAssetId: audio.id }), /character asset not found/);
  assert.ok(svc.listAssets({ gameId: game.id, kind: 'audio' }).some((a) => a.id === audio.id)); assert.ok(svc.listAssets({ gameId: game.id, kind: 'cinematic' }).some((a) => a.id === cinematic.id)); assert.ok(svc.listAssets({ gameId: game.id }).length >= 3);
});

test('Godot project scaffold creates real local project files only for configured engine/game, with safe path and explicit boundary', () => {
  const db = setup(); const dataDir = mkdtempSync(join(tmpdir(), 'shall-godot-sca-')); try {
    const discover = () => [{ adapterKey:'godot', name:'Godot', version:'4.8', installPath:'/Applications/Godot.app', status:'detected' }, { adapterKey:'unity', name:'Unity', version:null, installPath:'', status:'not_detected' }, { adapterKey:'unreal', name:'Unreal Engine', version:null, installPath:'', status:'not_detected' }];
    const svc = new GameStudioService(db, { dataDir, engineDiscover: discover }); const game = svc.createGame({ projectId:'p1', name:'Godot / Lantern: Trial', concept:'A minimal Godot scaffold test.', platforms:['web'], engine:'godot' }); const auto = svc.createGame({ projectId:'p1', name:'Auto Game', concept:'Not Godot.', platforms:['web'], engine:'auto' });
    assert.throws(() => svc.createGodotProject(game.id), /configure a detected Godot engine/);
    const eng = svc.discoverEngines().find((e) => e.adapterKey === 'godot'); assert.equal(eng.status, 'detected'); svc.setEngineConfigured(eng.id, true);
    const world = svc.createWorld(game.id, { name: 'Godot World', seed: 11 }); svc.setGamePlayDefaults(game.id, { worldAssetId: world.id });
    const result = svc.createGodotProject(game.id); assert.equal(result.created, true); assert.equal(result.engine, 'godot'); assert.equal(result.engineVersion, '4.8'); assert.equal(result.engineProjectRef, `game-projects/${game.id}/godot`); assert.equal(result.engineValidated, false); assert.equal(result.worldUsed, 'Godot World'); assert.equal(result.fireflies, 4); assert.equal(result.walls, 6); assert.match(result.boundary, /Real editable Godot 4 project scaffold/);
    const dir = join(dataDir, result.engineProjectRef); for (const file of result.files) assert.ok(existsSync(join(dir, file)), `${file} exists`); const project = readFileSync(join(dir, 'project.godot'), 'utf8'); assert.match(project, /config_version=5/); assert.match(project, /run\/main_scene="res:\/\/main.tscn"/); assert.match(project, /config\/features=PackedStringArray\("4\.8"/); const gd = readFileSync(join(dir, 'main.gd'), 'utf8'); assert.match(gd, /extends Node2D/); assert.match(gd, /SHALL_GODOT_SCAFFOLD_OK/); assert.match(gd, /SHALL_GODOT_PLAYER_MOVED/); assert.match(gd, /start_position/); assert.match(gd, /__shallGodotTrace/); assert.match(gd, /JavaScriptBridge/); assert.match(gd, /Input\.get_vector\("ui_left", "ui_right", "ui_up", "ui_down"\)/); assert.match(gd, /collected >= fireflies.size/); assert.match(gd, /if done:/); assert.match(gd, /Lights complete!/); assert.match(gd, /draw_rect\(Rect2\(146, 138, 348, 92\)/); assert.match(gd, /Press R to replay/); assert.match(gd, /SHALL_GODOT_SCAFFOLD_REPLAY/); assert.match(gd, /start_fireflies = fireflies\.duplicate\(\)/); assert.match(gd, /Input\.is_key_pressed\(KEY_R\)/); assert.match(gd, /func _restart\(\) -> void:/); assert.match(gd, /var walls: Array\[Rect2\] = \[Rect2/); assert.match(gd, /var exit_rect := Rect2/); assert.match(gd, /world_ref := "Godot World"/); assert.match(readFileSync(join(dir, 'main.tscn'), 'utf8'), /res:\/\/main.gd/); assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /editable minimal 2D Godot demo/); const verify = readFileSync(join(dir, 'verify.gd'), 'utf8'); assert.match(verify, /extends SceneTree/); assert.match(verify, /SHALL_GODOT_SELFTEST_DONE/); assert.match(verify, /quit\(0 if scene.done else 1\)/); const worldJson = JSON.parse(readFileSync(join(dir, 'world.json'), 'utf8')); assert.equal(worldJson.source, 'active_generated_world'); assert.equal(worldJson.world.walls.length, 6); assert.equal(worldJson.world.fireflies.length, 4);
    assert.equal(svc.getGame(game.id).engineProjectRef, result.engineProjectRef); assert.equal(svc.listGames({ projectId:'p1' }).find((g) => g.id === game.id).engineProjectRef, result.engineProjectRef); assert.throws(() => svc.createGodotProject(auto.id), /game engine must be godot/);
    const noDir = new GameStudioService(db, { engineDiscover: discover }); assert.throws(() => noDir.createGodotProject(game.id), /runtime dataDir is not configured/);
    const refreshed = svc.createGodotProject(game.id); assert.equal(refreshed.created, true); assert.equal(svc.listGames({ projectId:'p1' }).length, 2);
  } finally { rmSync(dataDir, { recursive:true, force:true }); }
});

test('Godot web export uses configured engine binary, writes web preset, validates outputs and persists engineExportRef', () => {
  const db = setup(); const dataDir = mkdtempSync(join(tmpdir(), 'shall-godot-web-')); try {
    const discover = () => [{ adapterKey:'godot', name:'Godot', version:'4.8', installPath:'/Applications/Godot.app', status:'detected' }, { adapterKey:'unity', name:'Unity', version:null, installPath:'', status:'not_detected' }, { adapterKey:'unreal', name:'Unreal Engine', version:null, installPath:'', status:'not_detected' }];
    const calls = []; const fakeRun = (cmd, args, opts) => { calls.push({ cmd, args, opts }); const out = args[args.length - 1]; const web = out.replace(/index\.html$/, ''); writeFileSync(out, '<html>Godot</html>'); writeFileSync(web + 'index.js', '// godot loader'); writeFileSync(web + 'index.wasm', 'wasm'); writeFileSync(web + 'index.pck', 'pack'); return { status:0, stdout:'exported' }; };
    const svc = new GameStudioService(db, { dataDir, engineDiscover: discover, godotRun: fakeRun }); const game = svc.createGame({ projectId:'p1', name:'Web Export Game', concept:'Godot web export test.', platforms:['web'], engine:'godot' }); const auto = svc.createGame({ projectId:'p1', name:'Auto Export', concept:'not godot', platforms:['web'], engine:'auto' });
    assert.throws(() => svc.exportGodotWeb(game.id), /configure a detected Godot engine/); const eng = svc.discoverEngines().find((e) => e.adapterKey === 'godot'); svc.setEngineConfigured(eng.id, true); assert.throws(() => svc.exportGodotWeb(game.id), /create the Godot project scaffold/); assert.throws(() => svc.exportGodotWeb(auto.id), /game engine must be godot/);
    svc.setGamePlayDefaults(game.id, { worldAssetId: svc.createWorld(game.id, { name:'Export World', seed:4 }).id }); svc.createGodotProject(game.id); const web = join(dataDir, 'game-projects', game.id, 'godot', 'build', 'web'); mkdirSync(web, { recursive:true });
    const result = svc.exportGodotWeb(game.id); assert.equal(result.exported, true); assert.equal(result.target, 'web'); assert.equal(result.engineVersion, '4.8'); assert.equal(result.engineExportRef, `game-projects/${game.id}/godot/build/web`); assert.ok(result.files.includes('index.wasm')); assert.ok(result.bytes > 20); assert.match(result.boundary, /Real Godot 4\.8 web export/); assert.equal(svc.getGame(game.id).engineExportRef, result.engineExportRef); assert.equal(svc.listGames({ projectId:'p1' }).find((g) => g.id === game.id).engineExportRef, result.engineExportRef);
    assert.equal(calls.length, 1); assert.equal(calls[0].cmd, '/Applications/Godot.app/Contents/MacOS/Godot'); assert.deepEqual(calls[0].args.slice(0, 4), ['--headless', '--path', join(dataDir, 'game-projects', game.id, 'godot'), '--export-release']); assert.equal(calls[0].args[4], 'Web'); assert.equal(calls[0].args[5], join(web, 'index.html')); const preset = readFileSync(join(dataDir, 'game-projects', game.id, 'godot', 'export_presets.cfg'), 'utf8'); assert.match(preset, /platform="Web"/); assert.match(preset, /exclude_filter="verify\.gd,verify_external\.gd,verify_world\.gd"/); assert.match(preset, /variant\/thread_support=false/);
    const badSvc = new GameStudioService(db, { dataDir, engineDiscover: discover, godotRun: () => ({ status:1, stderr:'missing template', stdout:'' }) }); assert.throws(() => badSvc.exportGodotWeb(game.id), /Godot web export failed \(code 1\): missing template/); const noOut = new GameStudioService(db, { dataDir, engineDiscover: discover, godotRun: () => ({ status:0, stdout:'' }) }); rmSync(join(web, 'index.pck'), { force:true }); assert.throws(() => noOut.exportGodotWeb(game.id), /Godot web export is missing index\.pck/);
  } finally { rmSync(dataDir, { recursive:true, force:true }); }
});

test('Godot full reference project writes three Lantern Meadows levels with parity declarations and clears old export', () => {
  const db = setup(); const dataDir = mkdtempSync(join(tmpdir(), 'shall-godot-ref-')); try {
    const discover = () => [{ adapterKey:'godot', name:'Godot', version:'4.8', installPath:'/Applications/Godot.app', status:'detected' }, { adapterKey:'unity', name:'Unity', version:null, installPath:'', status:'not_detected' }];
    const svc = new GameStudioService(db, { dataDir, engineDiscover: discover }); const game = svc.createGame({ projectId:'p1', name:'Lantern Meadows Godot Reference', concept:'Full reference parity test.', platforms:['web'], engine:'godot' }); const auto = svc.createGame({ projectId:'p1', name:'Auto Game', concept:'Not Godot.', platforms:['web'], engine:'auto' });
    assert.throws(() => svc.createGodotReferenceProject(game.id), /configure a detected Godot engine/);
    const eng = svc.discoverEngines().find((e) => e.adapterKey === 'godot'); svc.setEngineConfigured(eng.id, true); db.prepare("UPDATE game_projects SET engine_export_ref='old/export' WHERE id=?").run(game.id);
    const result = svc.createGodotReferenceProject(game.id); assert.equal(result.created, true); assert.equal(result.mode, 'godot_reference'); assert.equal(result.engineProjectRef, `game-projects/${game.id}/godot-reference`); assert.equal(result.levels, 3); assert.equal(result.engineValidated, false); assert.match(result.boundary, /three-level reference game project/); assert.ok(Array.isArray(result.gaps) && !result.gaps.includes('Arabic UI/localized strings') && !result.gaps.includes('sound synthesis') && !result.gaps.includes('touch d-pad') && !result.gaps.includes('external creative asset/cinematic query pipeline')); assert.ok(result.files.includes('external_query.gd') && result.files.includes('verify_external.gd')); assert.ok(result.files.includes('NotoSansArabic-Regular.ttf')); assert.ok(result.files.includes('NotoSansArabic-OFL.txt'));
    const dir = join(dataDir, result.engineProjectRef); for (const file of ['project.godot','main.tscn','main.gd','verify.gd','README.md','levels.json']) assert.ok(existsSync(join(dir, file)), `${file} exists`);
    const gd = readFileSync(join(dir, 'main.gd'), 'utf8'); assert.match(gd, /SHALL_GODOT_REFERENCE_OK/); assert.match(gd, /SHALL_GODOT_REFERENCE_COMPLETE/); assert.match(gd, /__shallGodotReferenceTrace/); assert.match(gd, /SPEED = 150\.0/); assert.match(gd, /PLAYER_R = 11\.0/); assert.match(gd, /Input\.get_vector\("ui_left", "ui_right", "ui_up", "ui_down"\)/); assert.match(gd, /shadow_speed/); assert.match(gd, /_stumble/); assert.match(gd, /_complete_level/); assert.match(gd, /_save_game/); assert.match(gd, /ConfigFile/); assert.match(gd, /KEY_V/); assert.match(gd, /KEY_R/); assert.match(gd, /KEY_N/); assert.match(gd, /KEY_L/); assert.match(gd, /const I18N/); assert.match(gd, /SHALL_GODOT_REFERENCE_ARABIC_FONT_OK/); assert.match(gd, /fps_value/); assert.match(gd, /_tone\(/); assert.match(gd, /AudioStreamWAV/); assert.match(gd, /KEY_M/); assert.match(gd, /sound_events/); assert.match(gd, /muted = parsed\.get/); assert.match(gd, /_dpad_at/); assert.match(gd, /InputEventScreenTouch/); assert.match(gd, /InputEventMouseButton/); assert.match(gd, /get_viewport\(\)\.get_mouse_position\(\)/); assert.match(gd, /touch_dirs/); assert.ok(readFileSync(join(dir, 'NotoSansArabic-Regular.ttf')).length > 100000); assert.match(readFileSync(join(dir, 'NotoSansArabic-OFL.txt'), 'utf8'), /SIL Open Font License/);
    const levels = JSON.parse(readFileSync(join(dir, 'levels.json'), 'utf8')); assert.equal(levels.levels.length, 3); assert.deepEqual(levels.levels.map((l) => l.id), ['meadow','brook','grove']); assert.equal(levels.levels[0].fireflies.length, 3); assert.equal(levels.levels[1].shadow.speed, 36); assert.equal(levels.levels[2].walls.length, 8);
    const verifyRef = readFileSync(join(dir, 'verify.gd'), 'utf8'); assert.match(verifyRef, /SHALL_GODOT_REFERENCE_SELFTEST_DONE/); assert.match(verifyRef, /shadowHit=%s/); assert.match(verifyRef, /shadow_hit_ok = scene\.stumbles == 1/); assert.match(verifyRef, /scene\.player = scene\.shadow_pos/); assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /Known parity gaps/); assert.equal(svc.getGame(game.id).engineProjectRef, result.engineProjectRef); assert.equal(svc.getGame(game.id).engineExportRef, null); assert.throws(() => svc.createGodotReferenceProject(auto.id), /game engine must be godot/);
    const minimal = svc.createGodotProject(game.id); assert.equal(minimal.engineProjectRef, `game-projects/${game.id}/godot`); assert.equal(svc.getGame(game.id).engineProjectRef, minimal.engineProjectRef);
  } finally { rmSync(dataDir, { recursive:true, force:true }); }
});

test('Godot macOS export writes desktop preset, validates app bundle files and reports ad-hoc signing boundary', () => {
  const db = setup(); const dataDir = mkdtempSync(join(tmpdir(), 'shall-godot-macos-')); try {
    const discover = () => [{ adapterKey:'godot', name:'Godot', version:'4.8', installPath:'/Applications/Godot.app', status:'detected' }, { adapterKey:'unity', name:'Unity', version:null, installPath:'', status:'not_detected' }, { adapterKey:'unreal', name:'Unreal Engine', version:null, installPath:'', status:'not_detected' }];
    const calls = []; const fakeRun = (cmd, args, opts) => { calls.push({ cmd, args }); const out = args[args.length - 1]; mkdirSync(join(out, 'Contents', 'MacOS'), { recursive: true }); mkdirSync(join(out, 'Contents', 'Resources'), { recursive: true }); writeFileSync(join(out, 'Contents', 'Info.plist'), '<plist>Godot</plist>'); writeFileSync(join(out, 'Contents', 'MacOS', 'Lantern Meadows'), 'macos-binary'); writeFileSync(join(out, 'Contents', 'Resources', 'Lantern Meadows.pck'), 'godot-pack'); return { status:0, stdout:'exported' }; };
    const svc = new GameStudioService(db, { dataDir, engineDiscover: discover, godotRun: fakeRun }); const game = svc.createGame({ projectId:'p1', name:'Mac Export Game', concept:'Godot macOS export test.', platforms:['macos'], engine:'godot' }); const eng = svc.discoverEngines().find((e) => e.adapterKey === 'godot'); svc.setEngineConfigured(eng.id, true); svc.createGodotReferenceProject(game.id);
    const result = svc.exportGodotMacOS(game.id); assert.equal(result.exported, true); assert.equal(result.target, 'macos'); assert.equal(result.engineExportRef, `game-projects/${game.id}/godot-reference/build/macos/LanternMeadows.app`); assert.equal(result.files.length, 3); assert.equal(result.bytes, result.files.reduce((sum, f) => sum + f.bytes, 0)); assert.match(result.pckSha256, /^[0-9a-f]{64}$/); assert.match(result.executableSha256, /^[0-9a-f]{64}$/); assert.match(result.boundary, /not Developer ID\/notarized/); assert.equal(typeof result.codesignVerified, 'boolean');
    assert.equal(calls.length, 1); assert.equal(calls[0].args[4], 'macOS'); const preset = readFileSync(join(dataDir, 'game-projects', game.id, 'godot-reference', 'export_presets.cfg'), 'utf8'); assert.match(preset, /platform="macOS"/); assert.match(preset, /platform="Web"/); assert.match(preset, /application\/bundle_identifier="com\.shall\.controlcenter\.lanternmeadows"/);
    rmSync(join(dataDir, 'game-projects', game.id, 'godot-reference', 'build', 'macos'), { recursive: true, force: true });
    const noOut = new GameStudioService(db, { dataDir, engineDiscover: discover, godotRun: () => ({ status:0, stdout:'' }) }); assert.throws(() => noOut.exportGodotMacOS(game.id), /Godot macOS export is missing/);
  } finally { rmSync(dataDir, { recursive:true, force:true }); }
});
