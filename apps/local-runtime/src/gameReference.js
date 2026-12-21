// Validated static asset loader for the original Lantern Meadows reference game.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const GAME_REFERENCE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'game', 'reference', 'dist');
const ROUTES = { 'index.html': ['/game/', 'text/html; charset=utf-8'], 'game.js': ['/game/game.js', 'text/javascript; charset=utf-8'], 'style.css': ['/game/style.css', 'text/css; charset=utf-8'], 'manifest.webmanifest': ['/game/manifest.webmanifest', 'application/manifest+json; charset=utf-8'], 'sw.js': ['/game/sw.js', 'text/javascript; charset=utf-8'], 'build-manifest.json': ['/game/build-manifest.json', 'application/json; charset=utf-8'] };
export function loadGameReference(rootDir = GAME_REFERENCE_DIR) {
  const manifestPath = join(rootDir, 'build-manifest.json'); if (!existsSync(manifestPath)) throw new Error('Game reference build missing: game/reference/dist/build-manifest.json — run node scripts/build-game-reference.mjs');
  const manifestBytes = readFileSync(manifestPath); const manifest = JSON.parse(manifestBytes.toString('utf8')); if (manifest.version !== '1.0.0') throw new Error(`Unsupported game reference version: ${manifest.version}`);
  const files = new Map();
  for (const [file, entry] of Object.entries(manifest.files || {})) {
    const route = ROUTES[file]; if (!route) throw new Error(`Game reference file has no route: ${file}`);
    const path = join(rootDir, file); if (!existsSync(path)) throw new Error(`Game reference file missing: ${file}`);
    const bytes = readFileSync(path); if (bytes.length !== entry.bytes || sha(bytes) !== entry.sha256) throw new Error(`Game reference integrity mismatch: ${file} — run node scripts/build-game-reference.mjs`);
    files.set(route[0], { file, bytes, contentType: route[1] });
  }
  for (const required of ['index.html', 'game.js', 'style.css', 'manifest.webmanifest', 'sw.js']) if (!files.size || ![...files.values()].some((a) => a.file === required)) throw new Error(`Game reference required file missing from build: ${required}`);
  files.set('/game/build-manifest.json', { file: 'build-manifest.json', bytes: manifestBytes, contentType: 'application/json; charset=utf-8' });
  return { rootDir, manifest, files };
}
