#!/usr/bin/env node
// w825 — finalize the r236 evidence digest manifest after the integration
// result, negative controls and README exist. Recomputes digests.json.files
// (sha256 of every file in the evidence directory except digests.json
// itself) and records finalizedAt. LOCAL ONLY: reads/writes only this
// worker worktree's evidence directory.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const EV = join(ROOT, 'reports/evidence/device-b-git-gate-2026-12-25-r236');
const sha = (buf) => `sha256:${createHash('sha256').update(buf).digest('hex')}`;
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else if (st.isFile()) out.push(full);
  }
  return out;
}

const path = join(EV, 'digests.json');
const digests = JSON.parse(readFileSync(path, 'utf8'));
const files = {};
for (const file of walk(EV)) {
  const rel = relative(EV, file).split(sep).join('/');
  if (rel === 'digests.json') continue;
  files[rel] = sha(readFileSync(file));
}
digests.files = files;
digests.finalizedAt = new Date().toISOString();
writeFileSync(path, JSON.stringify(digests, null, 2) + '\n');
console.log(JSON.stringify({ finalizedAt: digests.finalizedAt, files: Object.keys(files).length, digestsSha256: sha(readFileSync(path)) }, null, 2));
