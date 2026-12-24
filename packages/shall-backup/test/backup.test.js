import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { createBackup, verifyBackup, restoreBackup, buildRecoveryManifest, listBackups, encrypt, decrypt } from '../src/index.js';

const PASS = 'correct horse battery staple'; // test-only passphrase

function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-bak-'));
  const dbPath = join(dir, 'app.db');
  const db = openStore(dbPath);
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.close();
  return { dir, dbPath };
}

test('backup → verify → restore roundtrip preserves data', () => {
  const { dir, dbPath } = makeDb();
  const outDir = join(dir, 'backups');
  const b = createBackup({ dbPath, outDir, passphrase: PASS });
  const v = verifyBackup(b.path, PASS);
  assert.equal(v.ok, true);
  assert.equal(v.manifest.schema.migrations.length, 70);
  assert.equal(v.manifest.counts.projects, 0);
  const target = join(dir, 'restored');
  const r = restoreBackup(b.path, PASS, target);
  assert.equal(r.migrations, 70);
  const db = openStore(r.restored);
  assert.equal(db.prepare("SELECT slug FROM tenants").get().slug, 'personal');
});

test('wrong passphrase and tampering are both detected', () => {
  const { dir, dbPath } = makeDb();
  const outDir = join(dir, 'backups');
  const b = createBackup({ dbPath, outDir, passphrase: PASS });
  assert.throws(() => verifyBackup(b.path, 'wrong passphrase!!'), /Unsupported state|auth|tag/i);
  const bytes = readFileSync(b.path);
  bytes[bytes.length - 10] ^= 0xff; // flip a payload bit
  writeFileSync(b.path, bytes);
  assert.throws(() => verifyBackup(b.path, PASS));
});

test('short passphrases are refused (key management policy §144)', () => {
  const { dir, dbPath } = makeDb();
  const outDir = join(dir, 'b');
  assert.throws(() => createBackup({ dbPath, outDir, passphrase: 'short' }), /at least 12 characters/);
  assert.equal(existsSync(outDir), false, 'failed passphrase check must not create output or a plaintext snapshot');
});

test('a failed snapshot leaves no plaintext SQLite file in the backup directory', () => {
  const { dir } = makeDb();
  const outDir = join(dir, 'failed-backup');
  assert.throws(() => createBackup({ dbPath: join(dir, 'missing.db'), outDir, passphrase: PASS }));
  assert.deepEqual(readdirSync(outDir), [], 'no snapshot/archive residue after failed backup');
});

test('retention keeps only the newest N archives', () => {
  const { dir, dbPath } = makeDb();
  const outDir = join(dir, 'backups');
  for (let i = 0; i < 5; i++) createBackup({ dbPath, outDir, passphrase: PASS, keepLast: 3 });
  assert.equal(readdirSync(outDir).filter((f) => f.endsWith('.shallbak')).length, 3);
  assert.equal(listBackups(outDir).length, 3);
});

test('attachment files are encrypted in the archive and restored byte-identically', () => {
  const { dir, dbPath } = makeDb();
  mkdirSync(join(dir, 'attachments', 'nested'), { recursive: true });
  writeFileSync(join(dir, 'attachments', 'brief.txt'), 'owner attachment bytes');
  writeFileSync(join(dir, 'attachments', 'nested', 'image.bin'), Buffer.from([0, 1, 2, 3, 255]));
  const outDir = join(dir, 'backups');
  const b = createBackup({ dbPath, outDir, passphrase: PASS });
  assert.equal(b.files, 2);
  const v = verifyBackup(b.path, PASS);
  assert.equal(v.fileCount, 2);
  const rawArchive = readFileSync(b.path);
  assert.equal(rawArchive.includes(Buffer.from('owner attachment bytes')), false, 'attachment bytes must be encrypted, not plaintext');
  const target = join(dir, 'restored-with-files');
  const r = restoreBackup(b.path, PASS, target);
  assert.equal(r.filesRestored, 2);
  assert.equal(readFileSync(join(target, 'attachments', 'brief.txt'), 'utf8'), 'owner attachment bytes');
  assert.deepEqual(readFileSync(join(target, 'attachments', 'nested', 'image.bin')), Buffer.from([0, 1, 2, 3, 255]));
});

test('recovery manifest reflects real versions and schema (§145)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-mani-'));
  const db = openStore(':memory:');
  migrate(db);
  const m = buildRecoveryManifest({ db });
  assert.equal(m.foundation.cezar.sha.length, 40);
  assert.deepEqual(m.schema.migrations, ['0001_init', '0002_device', '0003_discovery', '0004_soft_delete', '0005_routing', '0006_notifications', '0007_project_repo', '0008_attachments', '0009_workforce', '0010_prompt_runs', '0011_safe_execution', '0012_agent_discovery_handoff', '0013_knowledge_governance', '0014_v3_product', '0015_plugin_artifacts', '0016_command_idempotency', '0017_v4_governance', '0018_proactive_intelligence', '0019_missions', '0020_reality_engine', '0021_prompt_autopilot', '0022_session_handoff', '0023_personal_memory', '0024_smart_specs', '0025_context_graph', '0026_challenger', '0027_startup_templates', '0028_model_evolution', '0029_variants', '0030_synthetic_personas', '0031_outcome_economics', '0032_product_intelligence', '0033_design_studio', '0034_preview_sessions', '0035_compute_network', '0036_commercial_readiness', '0037_preview_captures', '0038_preview_annotations', '0039_preview_annotation_actions', '0040_preview_browser_actions', '0041_preview_script_runs', '0042_preview_blocked_requests', '0043_proactive_scan_runs', '0044_proactive_scan_controls', '0045_proactive_finding_actions', '0046_compute_worker_tokens', '0047_v6_game_studio', '0048_v6_permissions', '0049_v6_game_production', '0050_v6_manual_proposals', '0051_v6_creative_studios', '0052_v6_game_monetization', '0053_v6_game_build_jobs', '0054_v6_game_play_defaults', '0055_v6_audio_cinematic_studios', '0056_v6_game_workforce', '0057_v6_play_audio_cinematic_defaults', '0058_v6_workforce_agent_link', '0059_v6_godot_project_scaffold', '0060_v6_godot_web_export', '0061_v6_godot_web_build_target', '0062_v64_accounts_identity', '0063_v65_goals', '0064_v64_resource_shares', '0065_v64_ownership_columns', '0066_v64_template_ownership', '0067_v66_schedules', '0069_v10_account_security', '0070_v8_marketplace_assets', '0071_v8_marketplace_favorites_collections']);
  assert.ok(m.runtimes.node.startsWith('v'));
  void dir;
});
