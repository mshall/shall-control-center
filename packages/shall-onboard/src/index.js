// shall-onboard — owner-authorized repository onboarding (spec §5, §87–§88).
// §5 forbids the platform from discovering or scanning the owner's other
// projects on its own. The ONLY path in is an explicit, owner-typed path in
// the Control Center UI — that explicit act is the authorization, and it is
// recorded in the audit trail with the exact path scanned.
//
// The scan is read-only and shallow on purpose: top-level structure, language
// histogram, known manifests, README excerpt, git identity. It never reads
// file contents beyond README/manifests, never follows symlinks out of the
// repo, and never writes into the scanned repository.

import { existsSync, readdirSync, readFileSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { join, extname, basename, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const MANIFESTS = ['package.json', 'go.mod', 'pyproject.toml', 'requirements.txt', 'pom.xml', 'build.gradle', 'Cargo.toml', 'Gemfile', 'composer.json', 'Package.swift'];
const CI_FILES = ['.github/workflows', '.gitlab-ci.yml', 'Jenkinsfile', '.circleci', 'azure-pipelines.yml', 'Makefile'];
const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', 'out', 'target', '.next', '__pycache__', '.venv', 'venv']);

const LANG_BY_EXT = {
  '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript',
  '.ts': 'TypeScript', '.tsx': 'TypeScript',
  '.py': 'Python', '.go': 'Go', '.java': 'Java', '.kt': 'Kotlin', '.swift': 'Swift',
  '.rs': 'Rust', '.rb': 'Ruby', '.php': 'PHP', '.cs': 'C#', '.cpp': 'C++', '.c': 'C',
  '.sql': 'SQL', '.sh': 'Shell', '.md': 'Markdown', '.html': 'HTML', '.css': 'CSS',
  '.json': 'JSON', '.yaml': 'YAML', '.yml': 'YAML', '.toml': 'TOML',
};

function walk(dir, depth, acc) {
  if (depth > 3 || acc.files > 5000) return;
  let entries;
  try { entries = readdirSync(dir); } catch { return; }
  for (const name of entries) {
    if (name.startsWith('.') && name !== '.github') continue;
    const full = join(dir, name);
    let st;
    try { st = lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink()) continue; // never follow links out of the repo
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue;
      acc.dirs += 1;
      if (depth <= 1) acc.topDirs.push(name);
      walk(full, depth + 1, acc);
    } else if (st.isFile()) {
      acc.files += 1;
      const lang = LANG_BY_EXT[extname(name).toLowerCase()];
      if (lang) acc.langs[lang] = (acc.langs[lang] ?? 0) + 1;
    }
  }
}

/**
 * Read-only shallow scan of an owner-specified repository.
 * Throws on any inconsistency — onboarding must never guess.
 */
export function scanRepo(repoPath) {
  const root = resolve(String(repoPath ?? '').trim());
  if (!root || root === '/') throw new Error('a concrete repository path is required');
  if (!existsSync(root)) throw new Error(`path does not exist: ${root}`);
  if (!lstatSync(root).isDirectory()) throw new Error(`not a directory: ${root}`);
  if (!existsSync(join(root, '.git'))) throw new Error(`not a git repository (no .git): ${root}`);

  const acc = { files: 0, dirs: 0, topDirs: [], langs: {} };
  walk(root, 0, acc);
  const languages = Object.entries(acc.langs).sort((a, b) => b[1] - a[1]).map(([lang, n]) => ({ lang, files: n }));

  const manifests = MANIFESTS.filter((m) => existsSync(join(root, m)));
  const ci = CI_FILES.filter((f) => existsSync(join(root, f)));
  const readmeName = ['README.md', 'README.markdown', 'README.txt', 'README'].find((r) => existsSync(join(root, r)));
  const readmeExcerpt = readmeName ? readFileSync(join(root, readmeName), 'utf8').slice(0, 2000) : null;

  const git = (args) => { try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const rev = git(['rev-parse', 'HEAD']);
  const remote = git(['config', '--get', 'remote.origin.url']);
  const lastCommit = git(['log', '-1', '--format=%ci %s']);

  return {
    root, name: basename(root), files: acc.files, dirs: acc.dirs, topDirs: acc.topDirs.slice(0, 20),
    languages: languages.slice(0, 8), manifests, ci, readmeName, readmeExcerpt,
    git: { branch, rev, remote, lastCommit },
    scannedAt: new Date().toISOString(),
  };
}

/**
 * Seed §87 knowledge records from a scan. Idempotent via content-hash
 * lineage in KnowledgeService.upsert. Every record cites its source path.
 */
export function importRepo(db, knowledge, { projectId, repoPath, classification = 'internal' }) {
  const scan = scanRepo(repoPath);
  const src = `repo://${scan.root}`;
  const results = [];

  const langLine = scan.languages.map((l) => `${l.lang} (${l.files} files)`).join(', ') || 'no recognized sources';
  results.push(['architecture', [
    `# Repository structure — ${scan.name}`,
    `Path: ${scan.root}`,
    `Files: ${scan.files} · Directories: ${scan.dirs}`,
    `Languages: ${langLine}`,
    `Top-level: ${scan.topDirs.join(', ') || '(flat)'}`,
    `Manifests: ${scan.manifests.join(', ') || 'none detected'}`,
    `Git: ${scan.git.branch ?? '?'} @ ${scan.git.rev?.slice(0, 10) ?? '?'}${scan.git.remote ? ` · remote ${scan.git.remote}` : ''}`,
    `Last commit: ${scan.git.lastCommit ?? 'unknown'}`,
  ].join('\n')]);

  if (scan.readmeExcerpt) {
    results.push(['product_context', `# README excerpt — ${scan.name}\nSource: ${scan.readmeName} (first 2000 chars)\n\n${scan.readmeExcerpt}`]);
  }
  if (scan.ci.length) {
    results.push(['delivery', `# Delivery configuration — ${scan.name}\nDetected: ${scan.ci.join(', ')}\nRepository: ${scan.root}`]);
  }

  const seeded = results.map(([category, content]) => ({
    category,
    ...knowledge.upsert({ projectId, category, content, sourceUri: src, gitRev: scan.git.rev, classification }),
  }));

  db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)')
    .run(`ae_${randomUUID().slice(0, 8)}`, 'onboard.repo_imported', JSON.stringify({
      projectId, root: scan.root, rev: scan.git.rev, records: seeded.map((s) => s.id),
      note: 'owner-authorized import via Control Center UI (spec §5)',
    }));

  // Link the project to its repository (Phase 15) — path enables live git status.
  const existingRepo = db.prepare('SELECT id FROM repositories WHERE project_id = ? AND local_path = ?').get(projectId, scan.root);
  if (existingRepo) {
    db.prepare('UPDATE repositories SET url = ?, default_branch = ? WHERE id = ?')
      .run(scan.git.remote ?? `local://${scan.root}`, scan.git.branch ?? null, existingRepo.id);
  } else {
    db.prepare(`INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path)
                VALUES (?,?,?,?,?,?,?,?)`).run(
      `repo_${randomUUID().slice(0, 8)}`, projectId, scan.git.remote?.includes('github.com') ? 'github' : 'local',
      null, scan.name, scan.git.remote ?? `local://${scan.root}`, scan.git.branch ?? null, scan.root,
    );
  }
  db.prepare('UPDATE projects SET repo_url = ?, repo_path = ? WHERE id = ?')
    .run(scan.git.remote, scan.root, projectId);

  return { scan: { ...scan, readmeExcerpt: scan.readmeExcerpt ? `${scan.readmeExcerpt.length} chars captured` : null }, seeded };
}

/**
 * Idempotently ensure the internal "Shall" workspace (existing data name;
 * preserved for compatibility) exists and the existing source checkout is
 * registered as its "Vanthor" project.
 *
 * - Never creates or moves a source directory.
 * - Reuses a project already linked to the same repository (so the legacy
 *   "Personal Engineering" project is moved/renamed, not duplicated).
 * - Registers the repository row used by explicit execution contexts.
 */
export function ensureShallWorkspace(db, { repoPath, repoUrl = null, workspaceName = 'Shall', projectName = 'Vanthor' } = {}) {
  if (!repoPath) throw new Error('repoPath is required');
  const root = realpathSync(resolve(String(repoPath)));
  if (!statSync(root).isDirectory() || !existsSync(join(root, '.git'))) throw new Error(`not a git repository: ${root}`);
  let owner;
  try {
    owner = db.prepare(`
      SELECT u.id AS user_id, o.id AS org_id FROM users u
      JOIN org_members m ON m.user_id = u.id
      JOIN organizations o ON o.id = m.org_id
      WHERE u.status = 'active'
      ORDER BY CASE u.role WHEN 'org_owner' THEN 0 ELSE 1 END, u.created_at, o.created_at LIMIT 1`).get();
  } catch { owner = null; }
  if (!owner) throw new Error('no active owner organization membership exists; bootstrap the owner first');

  let remote = repoUrl;
  if (!remote) {
    try { remote = execFileSync('git', ['-C', root, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { /* local-only repo */ }
  }
  const existingWs = db.prepare('SELECT * FROM workspaces WHERE org_id = ? AND lower(name) = lower(?) ORDER BY created_at LIMIT 1').get(owner.org_id, workspaceName);
  let workspace = existingWs;
  let createdWorkspace = false;
  if (!workspace) {
    const id = 'w_shall';
    const taken = db.prepare('SELECT id FROM workspaces WHERE id = ?').get(id);
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(taken ? `w_shall_${randomUUID().slice(0, 8)}` : id, owner.org_id, workspaceName);
    workspace = db.prepare('SELECT * FROM workspaces WHERE org_id = ? AND name = ? ORDER BY rowid DESC LIMIT 1').get(owner.org_id, workspaceName);
    createdWorkspace = true;
  }

  // Reuse any project already linked to this checkout in the same organization.
  let project = db.prepare(`
    SELECT p.* FROM projects p JOIN workspaces w ON w.id = p.workspace_id
    WHERE w.org_id = ? AND (
      p.repo_path = ? OR EXISTS (SELECT 1 FROM repositories r WHERE r.project_id = p.id AND r.local_path = ?)
    ) ORDER BY p.created_at LIMIT 1`).get(owner.org_id, root, root);
  let createdProject = false, movedProject = false, renamedProject = false, updatedKind = false;
  if (!project) {
    const id = db.prepare('SELECT id FROM projects WHERE id = ?').get('p_shall_control_center') ? `p_shall_${randomUUID().slice(0, 8)}` : 'p_shall_control_center';
    db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, description, repo_url, repo_path)
                VALUES (?,?,?,'existing',?,?,?)`).run(
      id, workspace.id, projectName, 'Vanthor dedicated self-development project (existing checkout; no duplicate directory)',
      remote ?? `local://${root}`, root,
    );
    project = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    createdProject = true;
  } else {
    if (project.workspace_id !== workspace.id) {
      db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run(workspace.id, project.id);
      movedProject = true;
    }
    if (project.name !== projectName) {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(projectName, project.id);
      renamedProject = true;
    }
    if (project.kind !== 'existing') {
      db.prepare("UPDATE projects SET kind = 'existing' WHERE id = ?").run(project.id);
      updatedKind = true;
    }
    if (project.repo_path !== root || (remote && project.repo_url !== remote)) {
      db.prepare('UPDATE projects SET repo_path = ?, repo_url = COALESCE(?, repo_url) WHERE id = ?').run(root, remote, project.id);
    }
    project = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  }

  let repository = db.prepare("SELECT * FROM repositories WHERE project_id = ? AND local_path = ? LIMIT 1").get(project.id, root);
  if (!repository) {
    let branch = null;
    try { branch = execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { /* no HEAD yet */ }
    const id = db.prepare('SELECT id FROM repositories WHERE id = ?').get('repo_shall_control_center') ? `repo_${randomUUID().slice(0, 8)}` : 'repo_shall_control_center';
    db.prepare(`INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path)
                VALUES (?,?,?,?,?,?,?,?)`).run(
      id, project.id, remote?.includes('github.com') ? 'github' : 'local', null, projectName,
      remote ?? `local://${root}`, branch, root,
    );
    repository = db.prepare('SELECT * FROM repositories WHERE id = ?').get(id);
  } else if (remote && repository.url !== remote) {
    db.prepare('UPDATE repositories SET url = ? WHERE id = ?').run(remote, repository.id);
    repository = db.prepare('SELECT * FROM repositories WHERE id = ?').get(repository.id);
  }

  const changed = createdWorkspace || createdProject || movedProject || renamedProject || updatedKind;
  if (changed) {
    db.prepare('INSERT INTO audit_events (id, action, payload_json) VALUES (?,?,?)').run(
      `ae_${randomUUID().slice(0, 8)}`, 'workspace.shall_ensured',
      JSON.stringify({ workspaceId: workspace.id, projectId: project.id, repositoryId: repository.id, root, createdWorkspace, createdProject, movedProject, renamedProject, updatedKind }),
    );
  }
  return {
    createdWorkspace, createdProject, movedProject, renamedProject, updatedKind, changed,
    idempotent: !changed, workspace, project, repository,
  };
}
