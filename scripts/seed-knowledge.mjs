#!/usr/bin/env node
// Seed Shall Control Center's own engineering context package from the real
// docs in this repo (spec §86: the principle applies to Shall Control Center
// itself). Source-backed records only; verification status set with evidence.
import { openStore, migrate } from '@shall/shall-store';
import { KnowledgeService } from '@shall/shall-knowledge';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const db = openStore(join(root, 'data', 'shall-control-center.db'));
migrate(db);
const svc = new KnowledgeService(db);

const project = db.prepare("SELECT id FROM projects WHERE name = 'Personal Engineering'").get()
  ?? db.prepare('SELECT id FROM projects LIMIT 1').get();
if (!project) throw new Error('No project — start the runtime once first.');

const seeds = [
  ['product_context', 'docs/implementation/MASTER_SPECIFICATION.md', 'docs/implementation/MASTER_SPECIFICATION.md'],
  ['decisions', 'docs/implementation/ARCHITECTURE_DECISIONS.md', 'docs/implementation/ARCHITECTURE_DECISIONS.md'],
  ['architecture', 'docs/architecture/DATABASE.md', 'docs/architecture/DATABASE.md'],
  ['quality_standards', 'AGENTS.md', 'AGENTS.md'],
  ['operations', 'Makefile', 'Makefile'],
  ['recovery', 'docs/implementation/CURRENT_CHECKPOINT.md', 'docs/implementation/CURRENT_CHECKPOINT.md'],
];

for (const [category, relPath, sourceUri] of seeds) {
  const content = readFileSync(join(root, relPath), 'utf8');
  const res = svc.upsert({ projectId: project.id, category, content, sourceUri });
  if (res.changed) {
    svc.verify(res.id, { evidence: `source file ${relPath} in repo (git main)` });
    console.log(`seeded ${category} from ${relPath} (v${res.docVersion}, verified)`);
  } else {
    console.log(`unchanged ${category} (${relPath})`);
  }
}
console.log('\ncoverage:', svc.coverage(project.id).map((c) => `${c.category}:${c.status}`).join(' '));
