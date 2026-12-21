#!/usr/bin/env node
// Idempotently ensure the internal "Shall" workspace and register the existing
// Shall Control Center checkout as its project. No directory is created, moved
// or duplicated.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, migrate } from '@shall/shall-store';
import { ensureShallWorkspace } from '@shall/shall-onboard';
import { resolveDataDir } from '../apps/local-runtime/src/brand.js';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const repoPath = resolve(arg('--repo') ?? process.env.SHALL_SOURCE_ROOT ?? join(here, '..'));
const dataDir = resolve(arg('--data-dir') ?? resolveDataDir());
const dbPath = resolve(arg('--db') ?? join(dataDir, 'shall-control-center.db'));
const db = openStore(dbPath);
try {
  migrate(db);
  const result = ensureShallWorkspace(db, { repoPath, repoUrl: arg('--url') ?? process.env.SHALL_REPO_URL ?? null });
  console.log(JSON.stringify({
    dbPath, changed: result.changed, idempotent: result.idempotent,
    createdWorkspace: result.createdWorkspace, createdProject: result.createdProject,
    movedProject: result.movedProject, renamedProject: result.renamedProject,
    workspace: { id: result.workspace.id, name: result.workspace.name },
    project: { id: result.project.id, name: result.project.name, repoPath: result.project.repo_path },
    repository: { id: result.repository.id, localPath: result.repository.local_path },
  }, null, 2));
} finally {
  db.close();
}
