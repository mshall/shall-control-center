// shall-artifacts — versioned generated outputs. Content is stored as text in
// the canonical store with a SHA-256 per version; binaries remain attachments.
import { createHash, randomUUID } from 'node:crypto';

export const ARTIFACT_KINDS = Object.freeze([
  'document', 'markdown-report', 'spreadsheet', 'presentation', 'html', 'code',
  'diagram', 'specification', 'test-report', 'plan', 'configuration', 'data', 'other',
]);
const sha256 = (text) => createHash('sha256').update(String(text)).digest('hex');
const now = () => new Date().toISOString();
const MAX = 1_000_000;
function contentText(content) {
  if (typeof content !== 'string') throw new Error('artifact content must be text');
  if (content.length > MAX) throw new Error(`artifact content exceeds ${MAX} characters`);
  return content;
}

export class ArtifactService {
  constructor(db) { this.db = db; }
  #artifact(id, projectId = null) {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id);
    if (!row) throw new Error('artifact not found');
    if (projectId != null && row.project_id !== projectId) throw new Error('artifact not found in the explicit project');
    if (!projectId && row.project_id) {
      // Global lookup by id remains owner-only in HTTP; nothing else to enforce here.
    }
    return row;
  }
  #view(row, { withContent = false } = {}) {
    if (!row) return null;
    const versions = this.db.prepare('SELECT version, content_hash, created_by, created_at FROM artifact_versions WHERE artifact_id = ? ORDER BY version ASC').all(row.id);
    const latest = this.db.prepare('SELECT content FROM artifact_versions WHERE artifact_id = ? AND version = ?').get(row.id, row.current_version);
    return {
      id: row.id, projectId: row.project_id ?? null, promptId: row.prompt_id ?? null, title: row.title,
      kind: row.kind, description: row.description ?? null, mime: row.mime, source: row.source ?? null,
      currentVersion: row.current_version, versionCount: versions.length,
      versions: versions.map((v) => ({ version: v.version, contentHash: v.content_hash, createdBy: v.created_by ?? null, createdAt: v.created_at })),
      createdAt: row.created_at, updatedAt: row.updated_at, createdBy: row.created_by ?? null,
      ...(withContent ? { content: latest?.content ?? null, contentHash: versions.at(-1)?.content_hash ?? null } : {}),
    };
  }
  create({ projectId = null, promptId = null, title, kind = 'document', description = null, mime = 'text/markdown', source = null, content, createdBy = 'owner' } = {}) {
    if (!title || !String(title).trim()) throw new Error('title is required');
    if (!ARTIFACT_KINDS.includes(kind)) throw new Error(`artifact kind must be one of ${ARTIFACT_KINDS.join(', ')}`);
    if (kind !== 'other' && !ARTIFACT_KINDS.includes(kind)) throw new Error('invalid artifact kind');
    if (projectId && !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (promptId) {
      const p = this.db.prepare('SELECT project_id FROM prompt_runs WHERE id = ?').get(promptId);
      if (!p) throw new Error('prompt not found');
      if (projectId && p.project_id !== projectId) throw new Error('prompt not found in the explicit project');
      projectId = p.project_id;
    }
    const text = contentText(content ?? '');
    const id = `art_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO artifacts (id,project_id,prompt_id,title,kind,description,mime,source,current_version,created_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,1,?,?,?)`).run(id, projectId, promptId, String(title).trim().slice(0, 240), kind, description == null ? null : String(description).slice(0, 2000), String(mime).slice(0, 120), source == null ? null : String(source).slice(0, 500), createdBy, at, at);
      this.db.prepare('INSERT INTO artifact_versions (id,artifact_id,version,content,content_hash,created_by,created_at) VALUES (?,?,1,?,?,?,?)')
        .run(`av_${randomUUID().slice(0, 12)}`, id, text, sha256(text), createdBy, at);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return this.get(id, { projectId, withContent: true });
  }
  list({ projectId = null, promptId = null, kind = null } = {}) {
    let sql = 'SELECT * FROM artifacts WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    if (promptId) { sql += ' AND prompt_id = ?'; args.push(promptId); }
    if (kind) { sql += ' AND kind = ?'; args.push(kind); }
    sql += ' ORDER BY updated_at DESC, rowid DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  get(id, { projectId = null, withContent = false } = {}) {
    const row = this.#artifact(id, projectId);
    return this.#view(row, { withContent });
  }
  versions(id, { projectId = null, withContent = false } = {}) {
    this.#artifact(id, projectId);
    return this.db.prepare('SELECT * FROM artifact_versions WHERE artifact_id = ? ORDER BY version ASC').all(id).map((v) => ({
      id: v.id, artifactId: v.artifact_id, version: v.version, contentHash: v.content_hash,
      createdBy: v.created_by ?? null, createdAt: v.created_at, ...(withContent ? { content: v.content } : {}),
    }));
  }
  addVersion(id, { projectId = null, content, title = undefined, description = undefined, createdBy = 'owner' } = {}) {
    const row = this.#artifact(id, projectId);
    const text = contentText(content);
    const next = row.current_version + 1; const at = now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO artifact_versions (id,artifact_id,version,content,content_hash,created_by,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(`av_${randomUUID().slice(0, 12)}`, id, next, text, sha256(text), createdBy, at);
      this.db.prepare('UPDATE artifacts SET current_version=?, title=?, description=?, updated_at=? WHERE id=?')
        .run(next, title === undefined ? row.title : String(title).trim().slice(0, 240), description === undefined ? row.description : (description == null ? null : String(description).slice(0, 2000)), at, id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return this.get(id, { projectId: row.project_id, withContent: true });
  }
  restore(id, version, { projectId = null, createdBy = 'owner' } = {}) {
    const artifact = this.#artifact(id, projectId);
    const v = this.db.prepare('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?').get(id, Number(version));
    if (!v) throw new Error(`artifact version ${version} not found`);
    // Restoring creates a new traceable version; history is never rewritten.
    return this.addVersion(id, { projectId: artifact.project_id, content: v.content, createdBy });
  }
  remove(id) {
    const row = this.db.prepare('SELECT id FROM artifacts WHERE id = ?').get(id);
    if (!row) throw new Error('artifact not found');
    this.db.prepare('DELETE FROM artifacts WHERE id = ?').run(id);
    return { id, removed: true };
  }
}
