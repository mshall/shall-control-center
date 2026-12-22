// V7 C4 — pure deterministic encrypted backup / safe restore tests.
// All data is synthetic; passphrases here are test-only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  ENCRYPTED_BACKUP_ERROR_CODES as E,
  ENCRYPTED_BACKUP_KEY_GUIDANCE,
  ENCRYPTED_BACKUP_CIPHER,
  ENCRYPTED_BACKUP_KDF,
  DEFAULT_SECRET_PATH_RULES,
  EncryptedBackupError,
  applySecretExclusions,
  canonicalJson,
  commitRestore,
  createEncryptedBackup,
  decryptEncryptedBackup,
  deriveBackupKey,
  evaluateRestoreSecurityGate,
  exclusionGlobMatches,
  fingerprintFileState,
  isDefaultSecretPath,
  planRetention,
  planRuntimeRestore,
  previewRestore,
  retentionEntryFromBackup,
  sanitizeRuntime,
  stageRestore,
  verifyEncryptedBackup,
} from '../src/encryptedBackup.js';

const PASS = 'correct horse battery staple (V7 test key)';
const NOW = '2026-12-22T10:00:00.000Z';
const deterministicRandom = (fill = 7) => (size) => Buffer.alloc(size, fill);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const RESTORE_BASE = {
  passphrase: PASS,
  expectedAccountId: 'acct_test',
  currentSchema: { version: 5, minBackupVersion: 2 },
};

function baseFiles() {
  return [
    { path: 'settings/settings.json', bytes: Buffer.from('{"theme":"system"}'), mode: 0o600, mtimeMs: 1000 },
    { path: 'prompts/system.md', bytes: Buffer.from('Be careful.'), mode: 0o644, mtimeMs: 1100 },
    { path: 'knowledge/notes.md', bytes: Buffer.from('# Notes\nhello'), mode: 0o640, mtimeMs: 1200 },
    { path: 'evidence/empty.bin', bytes: Buffer.alloc(0), mode: 0o600, mtimeMs: 1300 },
    { path: 'evidence/blob.bin', bytes: Buffer.from([0, 1, 2, 250, 255]), mode: 0o600, mtimeMs: 1400 },
  ];
}

function baseRuntime() {
  return {
    schedules: [{
      id: 'sched-1', ownerId: 'user-1', enabled: true, active: true,
      nextRunAt: '2026-12-23T09:00:00.000Z', prompt: 'daily summary',
    }],
    devices: [{
      id: 'dev-1', ownerId: 'user-1', label: 'Mac Studio', state: 'active',
      active: true, trusted: true, enabled: true,
    }],
    approvals: [{
      id: 'appr-1', subjectId: 'user-1', state: 'approved', active: true,
      effective: true, effectiveAt: '2026-12-22T09:00:00.000Z',
    }],
    inFlightWrites: [{
      id: 'w-1', ownerId: 'user-1', idempotencyKey: 'pub-1', state: 'running',
      active: true, replayable: true,
    }],
  };
}

function baseSecurity() {
  return { epochs: { access: 1, device: 1, publication: 1 }, revoked: [], published: [] };
}

function createBase(overrides = {}) {
  return createEncryptedBackup({
    files: baseFiles(),
    passphrase: PASS,
    now: NOW,
    randomBytes: deterministicRandom(7),
    accountId: 'acct_test',
    schema: { version: 3 },
    app: { name: 'Shall Control Center', version: '7.0.0-test' },
    runtime: baseRuntime(),
    security: baseSecurity(),
    ...overrides,
  });
}

function previewBase(archive, overrides = {}) {
  return previewRestore({ archive, ...RESTORE_BASE, ...overrides });
}

function stageBase(archive, overrides = {}) {
  return stageRestore({ archive, ...RESTORE_BASE, ...overrides });
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof EncryptedBackupError, `expected EncryptedBackupError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

function readHeader(archive) {
  const length = archive.readUInt32BE(9);
  return JSON.parse(archive.subarray(13, 13 + length).toString('utf8'));
}

function replaceHeader(archive, header) {
  const length = archive.readUInt32BE(9);
  const rest = archive.subarray(13 + length);
  const bytes = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(bytes.length, 0);
  return Buffer.concat([archive.subarray(0, 9), len, bytes, rest]);
}

// ---------------------------------------------------------------------------
// Roundtrip + manifest + determinism
// ---------------------------------------------------------------------------

test('roundtrip: create → verify → preview → stage → commit preserves bytes, mode, mtime and manifest sha256', () => {
  const created = createBase();
  assert.match(created.id, /^enc_[0-9a-f]{20}$/);
  assert.equal(created.bytes, created.archive.length);
  assert.equal(created.archiveSha256, sha256(created.archive));

  const manifestFiles = new Map(created.manifest.files.map((file) => [file.path, file]));
  assert.equal(manifestFiles.size, baseFiles().length);
  for (const original of baseFiles()) {
    const entry = manifestFiles.get(original.path);
    assert.ok(entry, `manifest has ${original.path}`);
    assert.equal(entry.size, original.bytes.length);
    assert.equal(entry.sha256, sha256(original.bytes));
    assert.equal(entry.mode, original.mode);
    assert.equal(entry.mtimeMs, original.mtimeMs);
  }
  assert.equal(created.manifest.counts.files, baseFiles().length);
  assert.equal(created.manifest.counts.bytes, baseFiles().reduce((n, f) => n + f.bytes.length, 0));
  assert.equal(created.manifest.accountId, 'acct_test');
  assert.deepEqual(created.manifest.schema, { version: 3 });

  // Nothing plaintext and no key leaks into the archive bytes.
  assert.equal(created.archive.includes(Buffer.from('{"theme":"system"}')), false);
  assert.equal(created.archive.includes(Buffer.from(PASS)), false);

  const verified = verifyEncryptedBackup(created.archive, PASS);
  assert.equal(verified.ok, true);
  assert.equal(verified.id, created.id);
  assert.equal(verified.fileCount, baseFiles().length);
  assert.equal(verified.excludedCount, 0);
  assert.deepEqual(verified.runtimeCounts, { schedules: 1, devices: 1, approvals: 1, inFlightWrites: 1 });
  for (const entry of verified.manifest.files) {
    assert.equal('bytes' in entry, false, 'verify manifest never exposes file bytes');
    assert.equal('base64' in entry, false);
  }
  assert.equal(JSON.stringify(verified.manifest).includes('base64'), false);
  assert.equal(JSON.stringify(verified.manifest).includes(PASS), false);

  const preview = previewBase(created.archive, { current: [] });
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.checks, {
    integrity: 'verified', account: 'ok', schema: 'ok', space: 'skipped', security: 'ok',
  });
  assert.equal(preview.summary.add, baseFiles().length);
  assert.equal(preview.summary.bytesToWrite, baseFiles().reduce((n, f) => n + f.bytes.length, 0));

  const current = [];
  const staging = stageBase(created.archive, { current });
  assert.equal(current.length, 0, 'staging never mutates current state');
  assert.equal(staging.runtimeInactive, true);
  assert.equal(staging.requiresReconciliation, true);
  assert.equal(staging.stagedFiles.length, baseFiles().length);

  const commit = commitRestore(staging, current);
  assert.equal(commit.ok, true);
  assert.equal(commit.runtimeInactive, true);
  assert.equal(commit.requiresReconciliation, true);
  assert.equal(commit.files.length, baseFiles().length);
  assert.deepEqual(commit.files.map((file) => file.path), baseFiles().map((file) => file.path).sort());
  for (const original of baseFiles()) {
    const restored = commit.files.find((file) => file.path === original.path);
    assert.deepEqual(restored.bytes, original.bytes);
    assert.equal(restored.mode, original.mode);
    assert.equal(restored.mtimeMs, original.mtimeMs);
    assert.equal(restored.sha256, sha256(original.bytes));
    assert.equal(restored.size, original.bytes.length);
  }
  assert.deepEqual(commit.restoredPaths, baseFiles().map((file) => file.path).sort());
  assert.equal(commit.preservedFiles.length, 0);
});

test('deterministic: same files/clock/randomness produce byte-identical archives; input order is irrelevant', () => {
  const a = createBase();
  const b = createBase();
  assert.ok(a.archive.equals(b.archive));
  assert.equal(a.archiveSha256, b.archiveSha256);
  assert.equal(a.id, b.id);

  const reordered = createBase({ files: [...baseFiles()].reverse() });
  assert.ok(a.archive.equals(reordered.archive), 'files are sorted before hashing/sealing');

  // Different injected randomness changes the ciphertext but not the content id.
  const d = createBase({ randomBytes: deterministicRandom(9) });
  assert.equal(a.archive.equals(d.archive), false);
  assert.equal(a.id, d.id);
  assert.equal(verifyEncryptedBackup(d.archive, PASS).id, d.id);

  // Both archives decrypt to the same file contents.
  const da = decryptEncryptedBackup(a.archive, PASS);
  const dd = decryptEncryptedBackup(d.archive, PASS);
  assert.deepEqual(da.files.map((f) => f.sha256), dd.files.map((f) => f.sha256));
});

test('default randomness: real archives use fresh salt and IV and are not byte-identical', () => {
  const a = createEncryptedBackup({ files: baseFiles(), passphrase: PASS, now: NOW }).archive;
  const b = createEncryptedBackup({ files: baseFiles(), passphrase: PASS, now: NOW }).archive;
  assert.equal(a.equals(b), false);
  const ha = readHeader(a);
  const hb = readHeader(b);
  assert.notEqual(ha.kdf.salt, hb.kdf.salt);
  assert.notEqual(ha.iv, hb.iv);
  assert.equal(Buffer.from(ha.kdf.salt, 'base64').length, ENCRYPTED_BACKUP_KDF.saltBytes);
  assert.equal(Buffer.from(ha.iv, 'base64').length, ENCRYPTED_BACKUP_CIPHER.ivBytes);
  assert.equal(verifyEncryptedBackup(a, PASS).ok, true);
  assert.equal(verifyEncryptedBackup(b, PASS).ok, true);
});

// ---------------------------------------------------------------------------
// Wrong key / tamper / truncation
// ---------------------------------------------------------------------------

test('wrong key fails closed with typed ERR_BACKUP_AUTH_FAILED and never echoes key material', () => {
  const { archive } = createBase();
  const wrong = 'this is the wrong key value';
  let caught;
  try { verifyEncryptedBackup(archive, wrong); } catch (error) { caught = error; }
  assert.ok(caught instanceof EncryptedBackupError);
  assert.equal(caught.code, E.AUTH_FAILED);
  assert.equal(caught.message.includes(wrong), false);
  assert.equal(caught.message.includes(PASS), false);
  assert.equal(JSON.stringify(caught.details).includes(wrong), false);
  expectCode(() => previewBase(archive, { passphrase: wrong }), E.AUTH_FAILED);
  expectCode(() => stageBase(archive, { passphrase: wrong }), E.AUTH_FAILED);
  expectCode(() => decryptEncryptedBackup(archive, wrong), E.AUTH_FAILED);
});

test('ciphertext, tag, salt, IV and header tampering all fail closed', () => {
  const { archive } = createBase();
  const header = readHeader(archive);
  const headerLen = archive.readUInt32BE(9);
  const payloadStart = 13 + headerLen;
  const tagStart = archive.length - 16;
  const clone = () => Buffer.from(archive);

  let tampered = clone();
  tampered[payloadStart + 10] ^= 0x01;
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.AUTH_FAILED);

  tampered = clone();
  tampered[tagStart + 3] ^= 0x80;
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.AUTH_FAILED);

  // Valid header JSON, different salt/IV → different key/AAD → auth failure.
  tampered = replaceHeader(archive, {
    ...header, kdf: { ...header.kdf, salt: Buffer.alloc(16, 0x42).toString('base64') },
  });
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.AUTH_FAILED);

  tampered = replaceHeader(archive, { ...header, iv: Buffer.alloc(12, 0x24).toString('base64') });
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.AUTH_FAILED);

  // Header field tampering: unsupported cipher/format/version → malformed.
  tampered = replaceHeader(archive, { ...header, cipher: 'aes-256-gcb' });
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.MALFORMED);

  tampered = replaceHeader(archive, { ...header, format: 'shall.encrypted-backup.header.evil' });
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.MALFORMED);

  // payloadBytes is authenticated; a wrong length is a structural failure.
  tampered = replaceHeader(archive, { ...header, payloadBytes: header.payloadBytes + 1 });
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.TRUNCATED);
  tampered = replaceHeader(archive, { ...header, payloadBytes: header.payloadBytes - 1 });
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.MALFORMED);

  // Unsupported KDF parameters are rejected before any derivation.
  tampered = replaceHeader(archive, { ...header, kdf: { ...header.kdf, N: 1024 } });
  expectCode(() => verifyEncryptedBackup(tampered, PASS), E.MALFORMED);

  // Broken header JSON.
  const broken = clone();
  broken[13] = 0x21; // '!' instead of '{'
  expectCode(() => verifyEncryptedBackup(broken, PASS), E.MALFORMED);
});

test('truncation at any byte and appended data are rejected', () => {
  const { archive } = createBase();
  for (let length = 9; length < archive.length; length += 1) {
    expectCode(() => verifyEncryptedBackup(archive.subarray(0, length), PASS), E.TRUNCATED);
  }
  for (let length = 0; length < 9; length += 1) {
    expectCode(() => verifyEncryptedBackup(archive.subarray(0, length), PASS), E.MALFORMED);
  }
  const appended = Buffer.concat([archive, Buffer.from([0])]);
  expectCode(() => verifyEncryptedBackup(appended, PASS), E.MALFORMED);

  const badMagic = Buffer.from(archive);
  badMagic[0] = 0x58;
  expectCode(() => verifyEncryptedBackup(badMagic, PASS), E.MALFORMED);

  expectCode(() => stageBase(archive.subarray(0, archive.length - 3)), E.TRUNCATED);
});

// ---------------------------------------------------------------------------
// Secret exclusions
// ---------------------------------------------------------------------------

test('login tokens and device secrets are excluded by default and reported (never exported)', () => {
  const secretFiles = [
    ['login-tokens.json', 'LOGIN_TOKEN_VALUE'],
    ['device-secrets.json', 'DEVICE_SECRET_VALUE'],
    ['secrets/oauth.json', 'OAUTH_SECRET_VALUE'],
    ['keys/device.pem', 'PRIVATE_KEY_VALUE'],
    ['.env', 'API_TOKEN=ENV_SECRET_VALUE'],
    ['.ssh/id_rsa', 'SSH_KEY_VALUE'],
    ['cookies.sqlite', 'COOKIE_VALUE'],
    ['credentials.json', 'CRED_VALUE'],
    ['device-keys/state.json', 'DEVICE_KEY_VALUE'],
    ['session-store.json', 'SESSION_VALUE'],
    ['auth-state.json', 'AUTH_STATE_VALUE'],
    ['recovery-key.txt', 'RECOVERY_VALUE'],
  ].map(([path, value]) => ({ path, bytes: Buffer.from(value), mtimeMs: 1 }));

  const result = createEncryptedBackup({
    files: [...baseFiles(), ...secretFiles],
    passphrase: PASS,
    now: NOW,
    randomBytes: deterministicRandom(7),
  });
  const included = new Set(result.manifest.files.map((file) => file.path));
  for (const [path] of secretFiles.map((s) => [s.path])) {
    assert.equal(included.has(path), false, `${path} must not be in the backup`);
    const report = result.manifest.excluded.find((entry) => entry.path === path);
    assert.ok(report, `${path} must be reported as excluded`);
    assert.equal(report.reason, 'default-secret-denylist');
    assert.equal(typeof report.rule, 'string');
    assert.equal('bytes' in report, false);
    assert.equal('base64' in report, false);
  }
  assert.equal(result.manifest.counts.files, baseFiles().length);
  assert.equal(result.manifest.counts.excludedFiles, secretFiles.length);
  assert.equal(result.manifest.excluded.some((entry) => /VALUE/.test(JSON.stringify(entry))), false);

  const decrypted = decryptEncryptedBackup(result.archive, PASS);
  assert.deepEqual(decrypted.files.map((f) => f.path), baseFiles().map((f) => f.path).sort());
  for (const [, value] of secretFiles.map((s) => [s.path, s.bytes.toString()])) {
    assert.equal(result.archive.includes(Buffer.from(value)), false);
  }
  for (const rule of DEFAULT_SECRET_PATH_RULES) assert.ok(rule.id && rule.description && rule.pattern);
  assert.equal(isDefaultSecretPath('prompts/system.md'), null);
  assert.equal(isDefaultSecretPath('login-tokens.json'), 'secret-file');
  assert.equal(isDefaultSecretPath('secrets/oauth.json'), 'secret-directory');

  const excluded = applySecretExclusions(
    [{ path: 'app.log', bytes: Buffer.from('x') }, { path: 'cache/a.bin', bytes: Buffer.from('x') }],
    { excludeGlobs: ['*.log', 'cache/**'] },
  );
  assert.equal(excluded.included.length, 0);
  assert.deepEqual(excluded.excluded.map((entry) => [entry.path, entry.reason, entry.rule]), [
    ['app.log', 'explicit-exclusion', '*.log'],
    ['cache/a.bin', 'explicit-exclusion', 'cache/**'],
  ]);
  assert.equal(exclusionGlobMatches('*.log', 'deep/nested/app.log'), true);
  assert.equal(exclusionGlobMatches('cache/**', 'cache/a/b.bin'), true);
  assert.equal(exclusionGlobMatches('cache/**', 'cachex/a.bin'), false);
});

test('explicit excludeGlobs are reported and includeSecretPaths is an explicit opt-in only', () => {
  const files = [
    ...baseFiles(),
    { path: 'cache/app.log', bytes: Buffer.from('log line'), mtimeMs: 1 },
    { path: 'tmp/scratch.bin', bytes: Buffer.from('scratch'), mtimeMs: 1 },
    { path: 'login-tokens.json', bytes: Buffer.from('LOGIN_TOKEN_VALUE'), mtimeMs: 1 },
  ];
  const denied = createEncryptedBackup({
    files, passphrase: PASS, now: NOW, randomBytes: deterministicRandom(7),
    excludeGlobs: ['*.log', 'tmp/**'],
  });
  assert.equal(denied.manifest.counts.files, baseFiles().length);
  const byPath = new Map(denied.manifest.excluded.map((entry) => [entry.path, entry]));
  assert.deepEqual(byPath.get('cache/app.log'), { path: 'cache/app.log', reason: 'explicit-exclusion', rule: '*.log' });
  assert.deepEqual(byPath.get('tmp/scratch.bin'), { path: 'tmp/scratch.bin', reason: 'explicit-exclusion', rule: 'tmp/**' });
  assert.equal(byPath.get('login-tokens.json').reason, 'default-secret-denylist');

  const optedIn = createEncryptedBackup({
    files, passphrase: PASS, now: NOW, randomBytes: deterministicRandom(7),
    excludeGlobs: ['*.log', 'tmp/**'], includeSecretPaths: true,
  });
  const includedPaths = optedIn.manifest.files.map((file) => file.path);
  assert.ok(includedPaths.includes('login-tokens.json'), 'explicit opt-in includes the denylisted file');
  assert.equal(includedPaths.includes('cache/app.log'), false, 'explicit globs still apply');
  assert.equal(includedPaths.includes('tmp/scratch.bin'), false);
  assert.equal(optedIn.manifest.excluded.some((entry) => entry.path === 'login-tokens.json'), false);
});

test('runtime secret fields are stripped, reported by path, and never appear in the archive', () => {
  const runtime = {
    schedules: [{ id: 's-1', ownerId: 'user-1', enabled: true, active: true, prompt: 'keep this prompt' }],
    devices: [{
      id: 'd-1', ownerId: 'user-1', label: 'Mac Studio', enabled: true, trusted: true, active: true,
      token: 'DEVICE_TOKEN_VALUE', secret: 'DEVICE_SECRET_VALUE',
      credentials: { refreshToken: 'REFRESH_VALUE', username: 'owner' },
    }],
    approvals: [{ id: 'a-1', subjectId: 'user-1', state: 'approved', active: true, note: 'keep' }],
    inFlightWrites: [{ id: 'w-1', idempotencyKey: 'pub-1', active: true, authorization: 'Bearer VALUE' }],
  };
  const original = JSON.parse(JSON.stringify(runtime));
  const result = createEncryptedBackup({
    files: baseFiles(), passphrase: PASS, now: NOW, randomBytes: deterministicRandom(7), runtime,
  });
  assert.deepEqual(runtime, original, 'input runtime is not mutated');
  assert.ok(result.manifest.counts.excludedRuntimeFields >= 4);
  const fields = result.manifest.runtimeExcludedFields.map((entry) => entry.path);
  assert.ok(fields.includes('runtime.devices[0].token'));
  assert.ok(fields.includes('runtime.devices[0].secret'));
  // The whole `credentials` object is stripped (conservative: its key is secret-like).
  assert.ok(fields.includes('runtime.devices[0].credentials'));
  assert.ok(fields.includes('runtime.inFlightWrites[0].authorization'));
  assert.equal(fields.includes('runtime.devices[0].credentials.refreshToken'), false);
  assert.equal(JSON.stringify(result.manifest.runtimeExcludedFields).includes('VALUE'), false);

  const decrypted = decryptEncryptedBackup(result.archive, PASS);
  assert.equal(decrypted.runtime.devices[0].label, 'Mac Studio');
  assert.equal('token' in decrypted.runtime.devices[0], false);
  assert.equal('secret' in decrypted.runtime.devices[0], false);
  assert.equal('credentials' in decrypted.runtime.devices[0], false);
  assert.equal(decrypted.runtime.schedules[0].prompt, 'keep this prompt');
  for (const forbidden of ['DEVICE_TOKEN_VALUE', 'DEVICE_SECRET_VALUE', 'REFRESH_VALUE', 'Bearer VALUE']) {
    assert.equal(result.archive.includes(Buffer.from(forbidden)), false);
  }
  const sanitized = sanitizeRuntime(runtime);
  assert.equal(sanitized.runtime.devices[0].token, undefined);
  assert.equal(sanitized.exclusions.length, 4);
});

// ---------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------

test('retention planning: keepLast, keepDays and their union; inputs are not mutated', () => {
  const entries = [1, 2, 3, 4, 5].map((day) => ({
    id: `b${day}`, createdAt: `2026-12-0${day}T00:00:00.000Z`, bytes: day * 10,
  }));
  const snapshot = JSON.parse(JSON.stringify(entries));

  const lastTwo = planRetention(entries, { keepLast: 2 });
  assert.deepEqual(lastTwo.keptIds, ['b5', 'b4']);
  assert.deepEqual(lastTwo.removed.map((entry) => entry.id), ['b3', 'b2', 'b1']);
  assert.ok(lastTwo.removed.every((entry) => entry.reason === 'beyond-keep-last'));

  const byDays = planRetention(entries, { keepDays: 2, now: '2026-12-06T00:00:00.000Z' });
  assert.deepEqual(byDays.keptIds, ['b5', 'b4']);
  assert.ok(byDays.removed.every((entry) => entry.reason === 'older-than-keep-days'));

  const union = planRetention(entries, { keepLast: 1, keepDays: 2, now: '2026-12-06T00:00:00.000Z' });
  assert.deepEqual(union.keptIds, ['b5', 'b4']);
  assert.deepEqual(union.removedIds, ['b3', 'b2', 'b1']);

  assert.deepEqual(entries, snapshot, 'retention planning never mutates its input');

  expectCode(() => planRetention(entries, {}), E.INVALID_INPUT);
  expectCode(() => planRetention(entries, { keepLast: 0 }), E.INVALID_INPUT);
  expectCode(() => planRetention(entries, { keepLast: 1.5 }), E.INVALID_INPUT);
  expectCode(() => planRetention(entries, { keepDays: -1, now: NOW }), E.INVALID_INPUT);
  expectCode(() => planRetention(entries, { keepDays: 2 }), E.INVALID_INPUT);
  expectCode(() => planRetention(entries, { keepLast: 2, unknown: true }), E.INVALID_INPUT);
  expectCode(() => planRetention([...entries, entries[0]], { keepLast: 1 }), E.INVALID_INPUT);

  const created = createBase();
  const record = retentionEntryFromBackup(created);
  assert.deepEqual(record, { id: created.id, createdAt: created.createdAt, bytes: created.bytes });
  const planned = planRetention([record], { keepLast: 1 });
  assert.deepEqual(planned.keptIds, [created.id]);
  assert.deepEqual(planned.removedIds, []);
});

// ---------------------------------------------------------------------------
// Selective restore and current-state preservation
// ---------------------------------------------------------------------------

test('selective restore adds only the selected paths and reports everything else as notSelected', () => {
  const { archive } = createBase();
  const selected = ['prompts/system.md'];

  const preview = previewBase(archive, { current: [], selection: selected });
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.actions.map((action) => action.path), selected);
  assert.equal(preview.summary.add, 1);
  assert.equal(preview.summary.notSelected, baseFiles().length - 1);
  assert.deepEqual(preview.selection.selected, selected);
  assert.deepEqual(preview.selection.requested, selected);

  const staging = stageBase(archive, { current: [], selection: selected });
  assert.deepEqual(staging.targetFiles.map((file) => file.path), selected);
  assert.deepEqual(staging.stagedFiles.map((file) => file.path), selected);
  const commit = commitRestore(staging, []);
  assert.deepEqual(commit.restoredPaths, selected);
  assert.equal(commit.files.length, 1);

  const objectForm = previewBase(archive, { current: [], selection: { paths: selected } });
  assert.deepEqual(objectForm.selection.selected, selected);

  expectCode(() => previewRestore({ archive, passphrase: PASS, selection: ['missing.txt'] }), E.SELECTION_UNKNOWN);
  expectCode(() => previewRestore({ archive, passphrase: PASS, selection: [] }), E.INVALID_INPUT);
  expectCode(() => previewRestore({ archive, passphrase: PASS, selection: [selected[0], selected[0]] }), E.INVALID_INPUT);
  expectCode(() => previewRestore({ archive, passphrase: PASS, selection: selected, replacePaths: ['knowledge/notes.md'] }), E.INVALID_INPUT);
});

test('current state and newer edits are preserved by default; explicit replace preserves the previous bytes', () => {
  const { archive } = createBase();
  const current = [
    { path: 'settings/settings.json', bytes: Buffer.from('{"theme":"dark","edited":true}'), mode: 0o600, mtimeMs: 5000 },
    { path: 'prompts/system.md', bytes: Buffer.from('Be careful.'), mode: 0o644, mtimeMs: 1100 },
    { path: 'local-only.md', bytes: Buffer.from('local edit'), mode: 0o644, mtimeMs: 9000 },
  ];
  const currentSnapshot = JSON.stringify(current.map((f) => ({ path: f.path, sha: sha256(f.bytes), mode: f.mode, mtimeMs: f.mtimeMs })));
  const currentFingerprint = fingerprintFileState(current);

  const preview = previewBase(archive, { current });
  assert.equal(preview.ok, true);
  const actions = new Map(preview.actions.map((action) => [action.path, action]));
  assert.equal(actions.get('settings/settings.json').action, 'keep-current');
  assert.equal(actions.get('settings/settings.json').reason, 'current-newer');
  assert.equal(actions.get('settings/settings.json').requiresConfirmation, true);
  assert.equal(actions.get('prompts/system.md').action, 'unchanged');
  assert.equal(actions.get('knowledge/notes.md').action, 'add');
  assert.equal(actions.has('local-only.md'), false, 'current-only files are not touched');
  assert.equal(preview.summary.keepCurrent, 1);
  assert.equal(preview.summary.unchanged, 1);
  assert.equal(preview.summary.add, 3);
  assert.equal(preview.summary.bytesToWrite, preview.actions
    .filter((a) => a.action === 'add' || a.action === 'replace').reduce((n, a) => n + a.size, 0));

  const staging = stageBase(archive, { current });
  const commit = commitRestore(staging, current);
  assert.equal(fingerprintFileState(current), currentFingerprint);
  assert.equal(JSON.stringify(current.map((f) => ({ path: f.path, sha: sha256(f.bytes), mode: f.mode, mtimeMs: f.mtimeMs }))), currentSnapshot);
  assert.deepEqual(commit.keptCurrentPaths, ['settings/settings.json']);
  assert.deepEqual(commit.unchangedPaths, ['prompts/system.md']);
  const kept = commit.files.find((file) => file.path === 'settings/settings.json');
  assert.equal(kept.bytes.toString(), '{"theme":"dark","edited":true}');
  assert.equal(kept.mtimeMs, 5000);
  const local = commit.files.find((file) => file.path === 'local-only.md');
  assert.equal(local.bytes.toString(), 'local edit');
  assert.equal(local.mode, 0o644);
  assert.equal(commit.preservedFiles.length, 0);

  // Explicitly allow replacing just the conflict: previous bytes are kept in preservedFiles.
  const replacePreview = previewBase(archive, { current, replacePaths: ['settings/settings.json'] });
  const replacedAction = replacePreview.actions.find((a) => a.path === 'settings/settings.json');
  assert.equal(replacedAction.action, 'replace');
  assert.equal(replacedAction.reason, 'current-newer-explicitly-overwritten');
  assert.equal(replacedAction.previousSha256, sha256(current[0].bytes));

  const replaceStage = stageBase(archive, { current, replacePaths: ['settings/settings.json'] });
  const beforeStagingFingerprint = fingerprintFileState(replaceStage.targetFiles);
  const replaced = commitRestore(replaceStage, current);
  assert.equal(fingerprintFileState(replaceStage.targetFiles), beforeStagingFingerprint, 'commit never mutates staging');
  assert.equal(fingerprintFileState(current), currentFingerprint, 'commit never mutates current');
  const replacedFile = replaced.files.find((file) => file.path === 'settings/settings.json');
  assert.equal(replacedFile.bytes.toString(), '{"theme":"system"}');
  assert.equal(replacedFile.mtimeMs, 1000);
  assert.equal(replaced.preservedFiles.length, 1);
  assert.equal(replaced.preservedFiles[0].path, 'settings/settings.json');
  assert.equal(replaced.preservedFiles[0].bytes.toString(), '{"theme":"dark","edited":true}');
  assert.equal(replaced.preservedFiles[0].mtimeMs, 5000);
  assert.deepEqual(replaced.keptCurrentPaths, []);

  // overwriteExisting replaces every conflicting file; unchanged ones stay listed as unchanged.
  const overwrite = previewBase(archive, { current, overwriteExisting: true });
  assert.equal(overwrite.actions.find((a) => a.path === 'settings/settings.json').action, 'replace');
  assert.equal(overwrite.actions.find((a) => a.path === 'prompts/system.md').action, 'unchanged');
});

test('staging is invalidated when current state changes after it was staged', () => {
  const { archive } = createBase();
  const current = [{ path: 'local.md', bytes: Buffer.from('v1'), mtimeMs: 10 }];
  const staging = stageBase(archive, { current });

  const changed = [{ path: 'local.md', bytes: Buffer.from('v2'), mtimeMs: 11 }];
  expectCode(() => commitRestore(staging, changed), E.STAGING_STALE);
  expectCode(() => commitRestore(staging), E.STAGING_STALE);
  expectCode(() => commitRestore({}, current), E.STAGING_INVALID);
  expectCode(() => commitRestore(null), E.STAGING_INVALID);

  const committed = commitRestore(staging, current);
  assert.equal(committed.ok, true);
  assert.ok(committed.files.some((file) => file.path === 'local.md' && file.bytes.toString() === 'v1'));

  const cleanStaging = stageBase(archive, { current: [] });
  expectCode(() => commitRestore(cleanStaging, current), E.STAGING_STALE);
});

// ---------------------------------------------------------------------------
// Restored runtime is inactive pending reconciliation
// ---------------------------------------------------------------------------

test('restored schedules, devices, approvals and in-flight writes are inactive pending reconciliation', () => {
  const runtime = baseRuntime();
  const runtimeSnapshot = JSON.parse(JSON.stringify(runtime));
  const { archive } = createBase();

  const preview = previewBase(archive, { current: [] });
  assert.deepEqual(preview.runtime.counts, { schedules: 1, devices: 1, approvals: 1, inFlightWrites: 1 });
  assert.equal(preview.runtime.allInactive, true);
  assert.equal(preview.runtime.requiresReconciliation, true);

  const staging = stageBase(archive, { current: [] });
  const { runtime: restored } = staging;
  assert.equal(restored.schedules[0].state, 'pending_reconciliation');
  assert.equal(restored.schedules[0].pendingReconciliation, true);
  assert.equal(restored.schedules[0].active, false);
  assert.equal(restored.schedules[0].enabled, false);
  assert.equal(restored.schedules[0].nextRunAt, null);
  assert.equal(restored.schedules[0].prompt, 'daily summary');

  assert.equal(restored.devices[0].state, 'pending_reconciliation');
  assert.equal(restored.devices[0].pendingReconciliation, true);
  assert.equal(restored.devices[0].active, false);
  assert.equal(restored.devices[0].trusted, false);
  assert.equal(restored.devices[0].enabled, false);
  assert.equal(restored.devices[0].label, 'Mac Studio');

  assert.equal(restored.approvals[0].state, 'pending_reconciliation');
  assert.equal(restored.approvals[0].pendingReconciliation, true);
  assert.equal(restored.approvals[0].active, false);
  assert.equal(restored.approvals[0].effective, false);
  assert.equal(restored.approvals[0].effectiveAt, null);
  assert.equal(restored.approvals[0].requiresReapproval, true);

  assert.equal(restored.inFlightWrites[0].state, 'pending_reconciliation');
  assert.equal(restored.inFlightWrites[0].pendingReconciliation, true);
  assert.equal(restored.inFlightWrites[0].active, false);
  assert.equal(restored.inFlightWrites[0].inFlight, false);
  assert.equal(restored.inFlightWrites[0].replayable, false);

  const committed = commitRestore(staging, []);
  assert.equal(committed.runtimeInactive, true);
  assert.equal(committed.requiresReconciliation, true);
  assert.deepEqual(committed.runtime, restored);
  assert.deepEqual(runtime, runtimeSnapshot, 'the input runtime object is never mutated');

  // The planner is directly usable/exported and deterministic.
  const planned = planRuntimeRestore(runtime);
  assert.equal(planned.allInactive, true);
  assert.deepEqual(planned.runtime, restored);
  assert.equal(planned.counts.schedules, 1);
});

// ---------------------------------------------------------------------------
// Revocation / epoch / publication gates
// ---------------------------------------------------------------------------

test('revoked subjects are restored revoked and never active; unknown current revocations block the restore', () => {
  const security = {
    epochs: { access: 1, device: 1, publication: 1 },
    revoked: [{ id: 'rev-1', subject: 'user-1', revokedAt: '2026-12-01T00:00:00.000Z' }],
    published: [],
  };
  const runtime = baseRuntime(); // every record belongs to user-1
  const { archive } = createBase({ runtime, security });

  const allowed = previewBase(archive, { currentSecurity: security });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.checks.security, 'ok');
  const staging = stageBase(archive, { currentSecurity: security });
  assert.equal(staging.runtime.devices[0].state, 'revoked');
  assert.equal(staging.runtime.devices[0].active, false);
  assert.equal(staging.runtime.schedules[0].state, 'revoked');
  assert.equal(staging.runtime.schedules[0].enabled, false);
  assert.equal(staging.runtime.approvals[0].state, 'revoked');
  assert.equal(staging.runtime.inFlightWrites[0].state, 'revoked');
  assert.equal(staging.runtime.inFlightWrites[0].replayable, false);
  const suppressed = staging.preview.runtime.suppressed.revoked;
  assert.equal(suppressed.length, 4);
  assert.ok(suppressed.every((entry) => entry.subject === 'user-1' && entry.state === 'revoked'));

  const staleSecurity = {
    ...security,
    revoked: [...security.revoked, { id: 'rev-2', subject: 'user-2' }],
  };
  const blocked = previewBase(archive, { currentSecurity: staleSecurity });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.checks.security, 'blocked');
  const issue = blocked.issues.find((entry) => entry.code === E.REVOCATION_STALE);
  assert.ok(issue);
  assert.equal(issue.details.revocationId, 'rev-2');
  assert.equal(issue.details.subject, 'user-2');
  expectCode(() => stageBase(archive, { currentSecurity: staleSecurity }), E.REVOCATION_STALE);

  // A record marked revoked in the backup itself is never restored active either.
  const explicit = planRuntimeRestore(
    { devices: [{ id: 'd-9', state: 'revoked', active: true, trusted: true }] },
    {},
  );
  assert.equal(explicit.runtime.devices[0].state, 'revoked');
  assert.equal(explicit.runtime.devices[0].active, false);
  assert.equal(explicit.runtime.devices[0].trusted, false);

  const gate = evaluateRestoreSecurityGate({ backupSecurity: security, currentSecurity: staleSecurity });
  assert.equal(gate.ok, false);
  assert.equal(gate.issues[0].code, E.REVOCATION_STALE);
});

test('stale access/device/publication epochs fail closed; equal or older current epochs pass', () => {
  const { archive } = createBase();
  const backupEpochs = baseSecurity().epochs;
  for (const domain of ['access', 'device', 'publication']) {
    const currentSecurity = {
      epochs: { ...backupEpochs, [domain]: backupEpochs[domain] + 1 },
      revoked: [],
      published: [],
    };
    const preview = previewBase(archive, { currentSecurity });
    assert.equal(preview.ok, false, `${domain} epoch ahead must block`);
    assert.equal(preview.checks.security, 'blocked');
    const issue = preview.issues.find((entry) => entry.code === E.EPOCH_STALE);
    assert.ok(issue, `${domain} epoch issue present`);
    assert.equal(issue.details.domain, domain);
    assert.equal(issue.details.backupEpoch, backupEpochs[domain]);
    assert.equal(issue.details.currentEpoch, backupEpochs[domain] + 1);
    expectCode(() => stageBase(archive, { currentSecurity }), E.EPOCH_STALE);
  }

  const equal = previewBase(archive, { currentSecurity: baseSecurity() });
  assert.equal(equal.ok, true);
  assert.equal(equal.checks.security, 'ok');

  const older = previewBase(archive, {
    currentSecurity: { epochs: { access: 0, device: 0, publication: 0 }, revoked: [], published: [] },
  });
  assert.equal(older.ok, true);
});

test('an old backup cannot replay a publication: published idempotency keys drop in-flight writes', () => {
  const security = { epochs: { access: 1, device: 1, publication: 4 }, revoked: [], published: [] };
  const runtime = {
    inFlightWrites: [
      { id: 'w-1', idempotencyKey: 'pub-1', active: true, replayable: true },
      { id: 'w-2', idempotencyKey: 'pub-2', active: true, replayable: true },
    ],
  };
  const { archive } = createBase({ runtime, security });
  const currentSecurity = {
    epochs: { access: 1, device: 1, publication: 4 }, revoked: [], published: ['pub-1'],
  };

  const preview = previewBase(archive, { currentSecurity });
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.runtime.suppressed.replay.map((entry) => entry.idempotencyKey), ['pub-1']);
  assert.equal(preview.security.publishedKeyCount, 1);

  const staging = stageBase(archive, { currentSecurity });
  const replayed = staging.runtime.inFlightWrites.find((write) => write.id === 'w-1');
  assert.equal(replayed.state, 'dropped_replay');
  assert.equal(replayed.replayable, false);
  assert.equal(replayed.active, false);
  assert.equal(replayed.pendingReconciliation, true);
  const fresh = staging.runtime.inFlightWrites.find((write) => write.id === 'w-2');
  assert.equal(fresh.state, 'pending_reconciliation');
  assert.equal(fresh.replayable, false);

  const committed = commitRestore(staging, []);
  assert.equal(committed.runtime.inFlightWrites.find((write) => write.id === 'w-1').state, 'dropped_replay');

  // If the publication epoch advanced, the gate blocks before any replay is planned.
  const blockedSecurity = {
    epochs: { access: 1, device: 1, publication: 5 }, revoked: [], published: ['pub-1'],
  };
  const blocked = previewBase(archive, { currentSecurity: blockedSecurity });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.issues[0].code, E.EPOCH_STALE);
  expectCode(() => stageBase(archive, { currentSecurity: blockedSecurity }), E.EPOCH_STALE);
});

// ---------------------------------------------------------------------------
// Ownership, schema compatibility, space
// ---------------------------------------------------------------------------

test('account ownership is verified: missing assertion or mismatch fails closed', () => {
  const { archive } = createBase();
  const base = { archive, passphrase: PASS, currentSchema: { version: 5, minBackupVersion: 2 } };

  const unverified = previewRestore(base);
  assert.equal(unverified.ok, false);
  assert.equal(unverified.checks.account, 'unverified');
  assert.ok(unverified.issues.some((issue) => issue.code === E.ACCOUNT_UNVERIFIED));
  expectCode(() => stageRestore(base), E.ACCOUNT_UNVERIFIED);

  const mismatch = previewRestore({ ...base, expectedAccountId: 'acct_other' });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.checks.account, 'mismatch');
  assert.ok(mismatch.issues.some((issue) => issue.code === E.ACCOUNT_MISMATCH));
  expectCode(() => stageRestore({ ...base, expectedAccountId: 'acct_other' }), E.ACCOUNT_MISMATCH);

  const ok = previewRestore({ ...base, expectedAccountId: 'acct_test' });
  assert.equal(ok.ok, true);
  assert.equal(ok.checks.account, 'ok');

  const withoutOwner = createEncryptedBackup({
    files: baseFiles(), passphrase: PASS, now: NOW, randomBytes: deterministicRandom(7),
  });
  const noOwner = previewRestore({ archive: withoutOwner.archive, passphrase: PASS });
  assert.equal(noOwner.ok, true);
  assert.equal(noOwner.checks.account, 'not-required');
  assert.equal(noOwner.checks.schema, 'not-applicable');
});

test('schema compatibility fails closed when unverified or incompatible', () => {
  const { archive } = createBase(); // schema.version 3
  const base = { archive, passphrase: PASS, expectedAccountId: 'acct_test' };

  const unverified = previewRestore(base);
  assert.equal(unverified.ok, false);
  assert.equal(unverified.checks.schema, 'unverified');
  assert.ok(unverified.issues.some((issue) => issue.code === E.SCHEMA_UNVERIFIED));
  expectCode(() => stageRestore(base), E.SCHEMA_UNVERIFIED);

  const tooNewForCurrent = previewRestore({ ...base, currentSchema: { version: 2 } });
  assert.equal(tooNewForCurrent.checks.schema, 'incompatible');
  assert.ok(tooNewForCurrent.issues.some((issue) => issue.code === E.SCHEMA_INCOMPATIBLE));
  expectCode(() => stageRestore({ ...base, currentSchema: { version: 2 } }), E.SCHEMA_INCOMPATIBLE);

  const belowMinimum = previewRestore({ ...base, currentSchema: { version: 5, minBackupVersion: 4 } });
  assert.equal(belowMinimum.checks.schema, 'incompatible');

  const ok = previewRestore({ ...base, currentSchema: { version: 5, minBackupVersion: 2 } });
  assert.equal(ok.ok, true);
  assert.equal(ok.checks.schema, 'ok');

  const allowListed = previewRestore({ ...base, currentSchema: { version: 5, supportedBackupVersions: [3, 4] } });
  assert.equal(allowListed.checks.schema, 'ok');
  const rejected = previewRestore({ ...base, currentSchema: { version: 5, supportedBackupVersions: [4] } });
  assert.equal(rejected.checks.schema, 'incompatible');
});

test('available space is checked against the bytes that would be written', () => {
  const { archive } = createBase();
  const preview = previewBase(archive, { current: [], availableBytes: 0 });
  assert.equal(preview.ok, false);
  assert.equal(preview.checks.space, 'insufficient');
  const issue = preview.issues.find((entry) => entry.code === E.INSUFFICIENT_SPACE);
  assert.ok(issue);
  assert.equal(issue.details.requiredBytes, preview.summary.bytesToWrite);
  assert.equal(issue.details.availableBytes, 0);
  expectCode(() => stageBase(archive, { current: [], availableBytes: 0 }), E.INSUFFICIENT_SPACE);

  const exact = previewBase(archive, { current: [], availableBytes: preview.summary.bytesToWrite });
  assert.equal(exact.ok, true);
  assert.equal(exact.checks.space, 'ok');

  assert.equal(previewBase(archive, { current: [] }).checks.space, 'skipped');
});

// ---------------------------------------------------------------------------
// Key hygiene, unsafe paths, oversize, empty backup
// ---------------------------------------------------------------------------

test('passphrase policy, key leak guard and key-free results', () => {
  expectCode(
    () => createEncryptedBackup({ files: baseFiles(), passphrase: 'short', now: NOW }),
    E.WEAK_KEY,
  );
  expectCode(
    () => createEncryptedBackup({ files: baseFiles(), passphrase: '            ', now: NOW }),
    E.WEAK_KEY,
  );
  expectCode(
    () => createEncryptedBackup({ files: baseFiles(), passphrase: 123456789012, now: NOW }),
    E.WEAK_KEY,
  );
  expectCode(
    () => createEncryptedBackup({
      files: [{ path: 'notes.txt', bytes: Buffer.from(`oops ${PASS}`) }],
      passphrase: PASS,
      now: NOW,
      randomBytes: deterministicRandom(7),
    }),
    E.KEY_LEAK,
  );

  const result = createBase();
  assert.equal(JSON.stringify(result.manifest).includes(PASS), false);
  assert.equal(JSON.stringify(verifyEncryptedBackup(result.archive, PASS)).includes(PASS), false);
  assert.equal(result.archive.includes(Buffer.from(PASS)), false);

  assert.ok(ENCRYPTED_BACKUP_KEY_GUIDANCE.rules.length >= 5);
  assert.equal(ENCRYPTED_BACKUP_KEY_GUIDANCE.minPassphraseLength, 12);
  assert.equal(ENCRYPTED_BACKUP_KEY_GUIDANCE.kdf, 'scrypt');
  assert.equal(ENCRYPTED_BACKUP_KEY_GUIDANCE.cipher, 'aes-256-gcm');
  assert.match(ENCRYPTED_BACKUP_KEY_GUIDANCE.summary, /never stored/i);
  const derived = deriveBackupKey(PASS, Buffer.alloc(16, 1));
  assert.equal(derived.length, 32);
  assert.equal(derived.equals(deriveBackupKey(PASS, Buffer.alloc(16, 1))), true);
  assert.equal(derived.equals(deriveBackupKey(PASS, Buffer.alloc(16, 2))), false);
  derived.fill(0);
});

test('unsafe paths, duplicates, symlinks, bad modes and missing bytes are rejected', () => {
  const mk = (file) => createEncryptedBackup({
    files: [file], passphrase: PASS, now: NOW, randomBytes: deterministicRandom(7),
  });
  for (const badPath of ['../escape.txt', '/abs.txt', 'a\\b.txt', 'a//b.txt', './a.txt', 'a/../b.txt', 'C:/x.txt', 'a\0b']) {
    expectCode(() => mk({ path: badPath, bytes: Buffer.from('x') }), E.UNSAFE_PATH);
  }
  expectCode(
    () => createEncryptedBackup({
      files: [{ path: 'a.txt', bytes: Buffer.from('1') }, { path: 'a.txt', bytes: Buffer.from('2') }],
      passphrase: PASS, now: NOW, randomBytes: deterministicRandom(7),
    }),
    E.DUPLICATE_PATH,
  );
  expectCode(() => mk({ path: 'link', bytes: Buffer.from(''), type: 'symlink' }), E.UNSAFE_PATH);
  expectCode(() => mk({ path: 'link', bytes: Buffer.from(''), symlink: true }), E.UNSAFE_PATH);
  expectCode(() => mk({ path: 'x', bytes: Buffer.from('x'), mode: 0o10000 }), E.INVALID_INPUT);
  expectCode(() => mk({ path: 'x', bytes: Buffer.from('x'), mode: 1.5 }), E.INVALID_INPUT);
  expectCode(() => mk({ path: 'x', bytes: Buffer.from('x'), mtimeMs: -1 }), E.INVALID_INPUT);
  expectCode(() => mk({ path: 'x' }), E.INVALID_INPUT);
  expectCode(() => mk({ path: 'x', bytes: 42 }), E.INVALID_INPUT);
  expectCode(() => mk('not-an-object'), E.INVALID_INPUT);
  expectCode(() => mk({ path: 'x', bytes: Buffer.from('x'), type: 'directory' }), E.UNSAFE_PATH);

  const { archive } = createBase();
  expectCode(
    () => previewRestore({
      archive, passphrase: PASS, current: [{ path: '../evil.txt', bytes: Buffer.from('x') }],
    }),
    E.UNSAFE_PATH,
  );
  // A string byte payload is accepted and hashed as UTF-8.
  const fromString = mk({ path: 'hello.txt', bytes: 'hello' });
  assert.equal(fromString.manifest.files[0].sha256, sha256(Buffer.from('hello')));
});

test('oversized payloads are rejected on create and verify; an empty backup restores without touching current', () => {
  expectCode(
    () => createEncryptedBackup({
      files: baseFiles(), passphrase: PASS, now: NOW, randomBytes: deterministicRandom(7), maxBytes: 64,
    }),
    E.TOO_LARGE,
  );
  const { archive } = createBase();
  expectCode(() => verifyEncryptedBackup(archive, PASS, { maxBytes: 8 }), E.TOO_LARGE);

  const empty = createEncryptedBackup({
    files: [], passphrase: PASS, now: NOW, randomBytes: deterministicRandom(7),
  });
  assert.equal(empty.manifest.counts.files, 0);
  const current = [{ path: 'local.txt', bytes: Buffer.from('keep'), mode: 0o644, mtimeMs: 1 }];
  const preview = previewRestore({ archive: empty.archive, passphrase: PASS, current });
  assert.equal(preview.ok, true);
  assert.equal(preview.summary.add, 0);
  const staging = stageRestore({ archive: empty.archive, passphrase: PASS, current });
  const committed = commitRestore(staging, current);
  assert.equal(committed.files.length, 1);
  assert.equal(committed.files[0].bytes.toString(), 'keep');
  assert.deepEqual(committed.restoredPaths, []);
});

test('canonicalJson is stable and hash helpers agree', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}');
  assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}');
  const a = fingerprintFileState(baseFiles());
  const b = fingerprintFileState([...baseFiles()].reverse());
  assert.equal(a, b);
  const changed = baseFiles();
  changed[0].mtimeMs += 1;
  assert.notEqual(fingerprintFileState(changed), a);
});
