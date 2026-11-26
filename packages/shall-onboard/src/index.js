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

import { existsSync, readdirSync, readFileSync, lstatSync } from 'node:fs';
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
  db.prepare('UPDATE projects SET repo_url = ?, repo_path = ? WHERE id = ?')
    .run(scan.git.remote, scan.root, projectId);

  return { scan: { ...scan, readmeExcerpt: scan.readmeExcerpt ? `${scan.readmeExcerpt.length} chars captured` : null }, seeded };
}
