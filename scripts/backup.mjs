#!/usr/bin/env node
// backup.mjs — encrypted on-demand/milestone/pre-upgrade backup (spec §144).
// The passphrase comes from SHALL_BACKUP_PASSPHRASE and is NEVER written to
// disk. Keep it in your password manager: it is the only decryption key and
// must not live on this machine (§144).
import { createBackup, listBackups } from '@shall/shall-backup';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const passphrase = process.env.SHALL_BACKUP_PASSPHRASE;
if (!passphrase) {
  console.error('Set SHALL_BACKUP_PASSPHRASE (>=12 chars, stored in your password manager — never on this machine).');
  process.exit(2);
}
const outDir = process.env.SHALL_BACKUP_DIR ?? join(root, 'backups');
const b = createBackup({ dbPath: join(root, 'data', 'shall-control-center.db'), outDir, passphrase });
console.log(`backup ${b.id} created (${b.bytes} bytes, sha256 ${b.dbSha256.slice(0, 16)}…)`);
const auxiliary = b.auxiliaryStores ?? [];
const presentAuxiliary = auxiliary.filter((store) => store.present);
const missingAuxiliary = auxiliary.filter((store) => !store.present);
console.log(`auxiliary profile stores included: ${presentAuxiliary.length
  ? presentAuxiliary.map((store) => `${store.name} (${store.bytes} bytes, sha256 ${store.sha256.slice(0, 16)}…)`).join(', ')
  : 'none present'}`);
if (missingAuxiliary.length) {
  console.log(`auxiliary profile stores not present: ${missingAuxiliary.map((store) => store.name).join(', ')}`);
}
console.log(`archives retained: ${listBackups(outDir).length}`);
