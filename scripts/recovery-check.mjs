#!/usr/bin/env node
// recovery-check.mjs — restore the newest backup into a scratch dir and verify
// integrity + schema (spec §144: measure actual recovery through restoration testing).
import { listBackups, restoreBackup } from '@shall/shall-backup';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const passphrase = process.env.SHALL_BACKUP_PASSPHRASE;
if (!passphrase) { console.error('Set SHALL_BACKUP_PASSPHRASE to verify restoration.'); process.exit(2); }
const outDir = process.env.SHALL_BACKUP_DIR ?? join(root, 'backups');
const backups = listBackups(outDir);
if (!backups.length) { console.error('No backups found — run scripts/backup.mjs first.'); process.exit(1); }
const latest = backups.at(-1);
const started = Date.now();
const target = mkdtempSync(join(tmpdir(), 'shall-restore-'));
const r = restoreBackup(join(outDir, latest.file), passphrase, target);
const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`restored ${latest.file} in ${seconds}s — ${r.migrations} migrations, counts: ${JSON.stringify(r.manifestCounts)}`);
console.log('RESTORATION TEST PASSED');
