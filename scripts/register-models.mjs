#!/usr/bin/env node
// Register locally installed Ollama models into the canonical catalog (spec §53, §59, §68).
// Usage: node scripts/register-models.mjs
import { openStore, migrate } from '@shall/shall-store';
import { OllamaClient, ModelCatalog, assessHardwareFit } from '@shall/shall-inference';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const db = openStore(join(root, 'data', 'shall-control-center.db'));
migrate(db);

const client = new OllamaClient();
const catalog = new ModelCatalog(db);
const { models } = await client.list();

const device = {
  totalMemBytes: os.totalmem(),
  freeDiskBytes: Number(execFileSync('df', ['-k', '/']).toString().split('\n')[1].split(/\s+/)[3]) * 1024,
};

// This machine acts as the first enrolled local device (bootstrap row) under the
// existing owner identity created by the runtime bootstrap.
const tenant = db.prepare("SELECT id FROM tenants WHERE slug = 'personal' LIMIT 1").get();
if (!tenant) throw new Error('No personal tenant — run the local runtime once first (it bootstraps the owner).');
let owner = db.prepare("SELECT id FROM users WHERE tenant_id = ? ORDER BY created_at LIMIT 1").get(tenant.id);
let dev = db.prepare("SELECT id FROM devices WHERE name = 'local-host'").get();
if (!dev) {
  db.prepare("INSERT INTO devices (id, user_id, name, os, arch, state, enrolled_at, last_heartbeat_at) VALUES ('d_local',?,'local-host',?,?, 'online', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    .run(owner.id, `${os.type()} ${os.release()}`, os.arch());
  dev = { id: 'd_local' };
}

for (const m of models) {
  const sizeBytes = m.size ?? null;
  const fit = assessHardwareFit({ weightsBytes: sizeBytes, device });
  const rec = catalog.register({
    source: 'ollama',
    identifier: m.name,
    publisher: m.name.includes('qwen') ? 'Qwen (Alibaba)' : m.name.includes('gpt-oss') ? 'OpenAI' : null,
    family: m.name.split(':')[0],
    license: m.name.includes('qwen2.5-coder') ? 'Apache-2.0' : m.name.includes('gpt-oss') ? 'Apache-2.0' : null,
    commercialEligible: true,
    provenance: { officialUrl: `https://ollama.com/library/${m.name.split(':')[0]}`, digest: m.digest ?? null },
  });
  catalog.recordInstallation({ modelId: rec.id, deviceId: dev.id, engine: 'ollama', diskBytes: sizeBytes });
  catalog.setLifecycle(rec.id, 'active');
  console.log(`registered ${m.name} (${(sizeBytes / 2 ** 30).toFixed(1)} GiB) → ${rec.id} · fit: ${fit.fit} (${fit.reason})`);
}
db.close();
