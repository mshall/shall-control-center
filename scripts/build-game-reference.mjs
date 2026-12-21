// Deterministic static web reference game build: copies source files byte-for-byte
// into dist and records SHA-256/byte manifest. No network or paid tooling.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'game', 'reference');
const files = ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js'];
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
mkdirSync(join(root, 'dist'), { recursive: true });
const entries = {};
for (const file of files) { const bytes = readFileSync(join(root, 'src', file)); writeFileSync(join(root, 'dist', file), bytes); entries[file] = { bytes: bytes.length, sha256: sha(bytes) }; }
const manifest = { name: 'lantern-meadows-web-reference', version: '1.0.0', builtAt: 'deterministic', entry: '/game/', files: entries, levels: 3, languages: ['en', 'ar'], variants: ['classic', 'twilight'], boundary: 'Static web reference slice only; no engine or mobile build.' };
writeFileSync(join(root, 'dist', 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Built Lantern Meadows web reference (${files.length} files, ${Object.values(entries).reduce((n, f) => n + f.bytes, 0)} bytes).`);
