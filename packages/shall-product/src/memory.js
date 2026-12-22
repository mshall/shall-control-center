// V5 Personal AI Memory — owner-approved, scoped preferences with provenance.
// Inferred/historical entries stay proposed until explicit owner approval.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

const now = () => new Date().toISOString();
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };
const SCOPES = ['personal','global_engineering','organization','workspace','project','repository','agent','role','conversation','temporary_session'];
const KINDS = ['explicit_owner_instruction','approved_preference','inferred_preference','historical_observation','temporary_context'];
const STATUSES = ['proposed','approved','rejected','expired','deleted'];
const GLOBAL_ONLY = ['personal','global_engineering','organization','workspace'];
export const MEMORY_EXPORT_FORMAT = 'shall-personal-memory-export';
export const MEMORY_EXPORT_VERSION = 1;
export const MEMORY_EXPORT_LIMITS = Object.freeze({ maxBundleBytes: 64 * 1024 * 1024, maxEntries: 2000, maxVersionsPerEntry: 2000, maxTotalVersions: 20000 });
const IMPORT_SAVEPOINT = 'shall_memory_import';
const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item === undefined ? null : item)).join(',')}]`;
  return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const exportDigest = (payload) => sha256(canonical(payload));
const checkText = (value, name, max) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`memory export ${name} must be text of at most ${max} characters`);
  return value;
};
const checkOptionalText = (value, name, max) => {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > max) throw new Error(`memory export ${name} must be text of at most ${max} characters or null`);
  return value;
};
const checkActorText = (value, name, optional = false) => {
  if (value == null && optional) return null;
  if (typeof value !== 'string') throw new Error(`memory export ${name} must be text${optional ? ' or null' : ''}`);
  return value;
};
const checkIdentifier = (value, name) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(value)) throw new Error(`memory export ${name} must be a safe identifier`);
  return value;
};
const checkIso = (value, name) => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw new Error(`memory export ${name} must be an ISO timestamp`);
  return value;
};
const checkOptionalIso = (value, name) => (value == null ? null : checkIso(value, name));
const fold = (value) => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const contentKey = ({ projectId, scope, scopeRef, kind, title, content }) => sha256(JSON.stringify([projectId ?? '', scope, fold(scopeRef), kind, fold(title), fold(content)]));
const queryTerms = (value) => value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const termCount = (tokens, term) => { let count = 0; for (const token of tokens) if (token === term) count += 1; return count; };
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};

// Internal session-visibility SQL shared by the HTTP read paths (the authorization
// decision itself lives in apps/local-runtime/src/app.js). Legacy callers pass none
// of these options and keep the original unfiltered queries byte-for-byte.
//  * projectIds: restrict project-scoped rows to an allow-list of project ids
//    (the ids w58 reports readable; evaluated in SQL before LIMIT/export caps)
//  * includeUnscoped: with projectIds, also admit project_id IS NULL rows
//    (instance-owner legacy rows only)
//  * activeOnly: exclude revoked/expired rows (w58 memory-readable semantics)
function applyVisibility(sql, args, { projectIds = null, includeUnscoped = true, activeOnly = false } = {}) {
  if (projectIds != null) {
    if (!Array.isArray(projectIds) || projectIds.some((id) => typeof id !== 'string' || !id)) throw new Error('projectIds must be an array of non-empty project ids');
    if (typeof includeUnscoped !== 'boolean' || typeof activeOnly !== 'boolean') throw new Error('invalid memory visibility options');
    if (projectIds.length === 0) {
      sql += includeUnscoped ? ' AND project_id IS NULL' : ' AND 1 = 0';
    } else {
      sql += includeUnscoped
        ? ' AND (project_id IN (SELECT value FROM json_each(?)) OR project_id IS NULL)'
        : ' AND project_id IN (SELECT value FROM json_each(?))';
      args.push(JSON.stringify(projectIds));
    }
  } else if (includeUnscoped !== true || activeOnly !== false) {
    if (typeof includeUnscoped !== 'boolean' || typeof activeOnly !== 'boolean') throw new Error('invalid memory visibility options');
  }
  if (activeOnly) {
    sql += " AND status NOT IN ('deleted','rejected','expired') AND (expires_at IS NULL OR expires_at > ?)";
    args.push(now());
  }
  return sql;
}

function validateExportEntry(raw, index) {
  const at = `entry[${index}]`;
  if (!isPlain(raw)) throw new Error(`memory export ${at} must be an object`);
  const id = checkIdentifier(raw.id, `${at}.id`);
  const projectId = raw.projectId == null ? null : checkText(raw.projectId, `${at}.projectId`, 120);
  if (typeof raw.scope !== 'string' || !SCOPES.includes(raw.scope)) throw new Error(`memory export ${at} has an invalid scope`);
  if (typeof raw.kind !== 'string' || !KINDS.includes(raw.kind)) throw new Error(`memory export ${at} has an invalid kind`);
  if (typeof raw.status !== 'string' || !STATUSES.includes(raw.status)) throw new Error(`memory export ${at} has an invalid status`);
  if (raw.scope === 'project' && !projectId) throw new Error(`memory export ${at} is project-scoped without a projectId`);
  if (GLOBAL_ONLY.includes(raw.scope) && projectId) throw new Error(`memory export ${at} ${raw.scope} memory must not be project-scoped`);
  if (typeof raw.pinned !== 'boolean') throw new Error(`memory export ${at}.pinned must be boolean`);
  const entry = {
    id, projectId, scope: raw.scope, scopeRef: checkOptionalText(raw.scopeRef, `${at}.scopeRef`, 200),
    title: checkText(raw.title, `${at}.title`, 240), content: checkText(raw.content, `${at}.content`, 6000),
    kind: raw.kind, status: raw.status, pinned: raw.pinned, expiresAt: checkOptionalIso(raw.expiresAt, `${at}.expiresAt`),
    source: checkOptionalText(raw.source, `${at}.source`, 240), sourceRef: checkOptionalText(raw.sourceRef, `${at}.sourceRef`, 1000),
    createdBy: checkActorText(raw.createdBy, `${at}.createdBy`),
    approvedBy: checkActorText(raw.approvedBy, `${at}.approvedBy`, true), approvedAt: checkOptionalIso(raw.approvedAt, `${at}.approvedAt`),
    rejectionReason: checkOptionalText(raw.rejectionReason, `${at}.rejectionReason`, 2000),
    createdAt: checkIso(raw.createdAt, `${at}.createdAt`), updatedAt: checkIso(raw.updatedAt, `${at}.updatedAt`),
  };
  if (entry.kind === 'temporary_context' && !entry.expiresAt) throw new Error(`memory export ${at} temporary_context requires expiresAt`);
  if (entry.status === 'proposed' && (entry.approvedBy || entry.approvedAt)) throw new Error(`memory export ${at} proposed memory must not carry approval provenance`);
  if (entry.status === 'approved' && (!entry.approvedBy || !entry.approvedAt)) throw new Error(`memory export ${at} approved memory requires approval provenance`);
  if (entry.status === 'rejected' && ((!entry.rejectionReason || !entry.rejectionReason.trim()) || entry.approvedBy || entry.approvedAt)) throw new Error(`memory export ${at} rejected memory requires a rejection reason and no approval provenance`);
  if (entry.status === 'expired' && (!entry.expiresAt || !entry.approvedBy || !entry.approvedAt)) throw new Error(`memory export ${at} expired memory requires expiry and approval provenance`);
  if (entry.status === 'expired' && Date.parse(entry.expiresAt) > Date.now()) throw new Error(`memory export ${at} is marked expired before its expiresAt`);
  if (!Array.isArray(raw.versions) || raw.versions.length === 0) throw new Error(`memory export ${at} must include version history`);
  if (raw.versions.length > MEMORY_EXPORT_LIMITS.maxVersionsPerEntry) throw new Error(`memory export ${at} exceeds maxVersionsPerEntry`);
  const versionIds = new Set();
  const versions = raw.versions.map((version, versionIndex) => {
    const vat = `${at}.versions[${versionIndex}]`;
    if (!isPlain(version)) throw new Error(`memory export ${vat} must be an object`);
    if (version.memoryId !== id) throw new Error(`memory export ${vat}.memoryId must match the entry id`);
    if (version.version !== versionIndex + 1) throw new Error(`memory export ${vat}.version must be contiguous from 1`);
    const versionId = checkIdentifier(version.id, `${vat}.id`);
    if (versionIds.has(versionId)) throw new Error(`memory export ${vat}.id is duplicated`);
    versionIds.add(versionId);
    if (typeof version.kind !== 'string' || !KINDS.includes(version.kind)) throw new Error(`memory export ${vat} has an invalid kind`);
    if (typeof version.status !== 'string' || !STATUSES.includes(version.status)) throw new Error(`memory export ${vat} has an invalid status`);
    if (typeof version.pinned !== 'boolean') throw new Error(`memory export ${vat}.pinned must be boolean`);
    return {
      id: versionId, memoryId: version.memoryId, version: version.version,
      title: checkText(version.title, `${vat}.title`, 240), content: checkText(version.content, `${vat}.content`, 6000),
      kind: version.kind, status: version.status, pinned: version.pinned, expiresAt: checkOptionalIso(version.expiresAt, `${vat}.expiresAt`),
      changedBy: checkActorText(version.changedBy, `${vat}.changedBy`), changeReason: checkActorText(version.changeReason, `${vat}.changeReason`, true),
      createdAt: checkIso(version.createdAt, `${vat}.createdAt`),
    };
  });
  const head = versions[versions.length - 1];
  for (const field of ['title', 'content', 'kind', 'status', 'pinned', 'expiresAt']) {
    if (head[field] !== entry[field]) throw new Error(`memory export ${at} latest version does not match the entry (${field})`);
  }
  return { ...entry, versions };
}

function validateBundle(input) {
  let bundle = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > MEMORY_EXPORT_LIMITS.maxBundleBytes) throw new Error('memory export exceeds the bundle byte limit');
    try { bundle = JSON.parse(input); } catch { throw new Error('memory export must be valid JSON'); }
  } else {
    let serialized;
    try { serialized = JSON.stringify(input); } catch { throw new Error('memory export must be JSON-serializable'); }
    if (typeof serialized !== 'string') throw new Error('memory export must be a JSON object');
    if (Buffer.byteLength(serialized, 'utf8') > MEMORY_EXPORT_LIMITS.maxBundleBytes) throw new Error('memory export exceeds the bundle byte limit');
  }
  if (!isPlain(bundle)) throw new Error('memory export must be a JSON object');
  if (bundle.format !== MEMORY_EXPORT_FORMAT) throw new Error(`memory export format must be ${MEMORY_EXPORT_FORMAT}`);
  if (bundle.version !== MEMORY_EXPORT_VERSION) throw new Error(`unsupported memory export version: ${String(bundle.version)}`);
  const { integrity, ...payload } = bundle;
  if (!isPlain(integrity) || integrity.algorithm !== 'sha256' || typeof integrity.digest !== 'string' || !/^[a-f0-9]{64}$/.test(integrity.digest)) throw new Error('memory export integrity is missing or invalid');
  const actual = Buffer.from(integrity.digest, 'hex');
  const expected = Buffer.from(exportDigest(payload), 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('memory export integrity check failed');
  checkIso(bundle.exportedAt, 'exportedAt');
  if (!isPlain(bundle.filters)) throw new Error('memory export filters must be an object');
  if (bundle.filters.projectId != null && (typeof bundle.filters.projectId !== 'string' || !bundle.filters.projectId.trim() || bundle.filters.projectId.length > 120)) throw new Error('memory export filters.projectId must be text or null');
  if (bundle.filters.scope != null && !SCOPES.includes(bundle.filters.scope)) throw new Error('memory export filters.scope is invalid');
  if (typeof bundle.filters.includeDeleted !== 'boolean') throw new Error('memory export filters.includeDeleted must be boolean');
  if (!Array.isArray(bundle.entries)) throw new Error('memory export entries must be an array');
  if (bundle.entries.length > MEMORY_EXPORT_LIMITS.maxEntries) throw new Error('memory export exceeds maxEntries');
  const ids = new Set();
  const versionIds = new Set();
  let versionCount = 0;
  const entries = bundle.entries.map((raw, index) => {
    const entry = validateExportEntry(raw, index);
    if (ids.has(entry.id)) throw new Error(`memory export entry[${index}].id is duplicated`);
    ids.add(entry.id);
    for (const version of entry.versions) {
      if (versionIds.has(version.id)) throw new Error('memory export version ids must be unique across entries');
      versionIds.add(version.id);
    }
    versionCount += entry.versions.length;
    if (versionCount > MEMORY_EXPORT_LIMITS.maxTotalVersions) throw new Error('memory export exceeds maxTotalVersions');
    return entry;
  });
  return entries;
}

export class MemoryService {
  constructor(db) { this.db = db; }
  #row(id) { return this.db.prepare('SELECT * FROM memory_entries WHERE id = ?').get(id) ?? null; }
  #view(row, includeVersions = false) {
    if (!row) return null;
    const out = {
      id: row.id, projectId: row.project_id ?? null, scope: row.scope, scopeRef: row.scope_ref ?? null,
      title: row.title, content: row.content, kind: row.kind, status: row.status, pinned: Boolean(row.pinned),
      expiresAt: row.expires_at ?? null, source: row.source ?? null, sourceRef: row.source_ref ?? null,
      createdBy: row.created_by, approvedBy: row.approved_by ?? null, approvedAt: row.approved_at ?? null,
      rejectionReason: row.rejection_reason ?? null, createdAt: row.created_at, updatedAt: row.updated_at,
    };
    if (includeVersions) out.versions = this.versions(row.id);
    return out;
  }
  #version(row, changedBy = 'owner', reason = null) {
    const version = (this.db.prepare('SELECT COALESCE(MAX(version),0) v FROM memory_versions WHERE memory_id = ?').get(row.id).v ?? 0) + 1;
    this.db.prepare(`INSERT INTO memory_versions (id,memory_id,version,title,content,kind,status,pinned,expires_at,changed_by,change_reason,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(`mv_${randomUUID().slice(0, 12)}`, row.id, version, row.title, row.content, row.kind, row.status, row.pinned, row.expires_at, changedBy || 'owner', reason, now());
  }
  #expireDue() {
    const at = now();
    const due = this.db.prepare("SELECT * FROM memory_entries WHERE status = 'approved' AND expires_at IS NOT NULL AND expires_at <= ?").all(at);
    for (const row of due) {
      this.db.prepare("UPDATE memory_entries SET status='expired', updated_at=? WHERE id=?").run(at, row.id);
      this.#version(this.#row(row.id), 'system:expiry', 'Memory expired at its configured time');
    }
  }
  versions(id) {
    if (!this.#row(id)) throw new Error('memory not found');
    return this.db.prepare('SELECT * FROM memory_versions WHERE memory_id = ? ORDER BY version ASC').all(id).map((v) => ({
      id: v.id, memoryId: v.memory_id, version: v.version, title: v.title, content: v.content, kind: v.kind, status: v.status,
      pinned: Boolean(v.pinned), expiresAt: v.expires_at ?? null, changedBy: v.changed_by, changeReason: v.change_reason ?? null, createdAt: v.created_at,
    }));
  }
  create({ projectId = null, scope = 'project', scopeRef = null, title, content, kind = 'explicit_owner_instruction', pinned = false, expiresAt = null, source = null, sourceRef = null, createdBy = 'owner' } = {}) {
    if (!SCOPES.includes(scope)) throw new Error('invalid memory scope');
    if (!KINDS.includes(kind)) throw new Error('invalid memory kind');
    if (scope === 'project' && !projectId) throw new Error('project-scoped memory requires projectId');
    if (GLOBAL_ONLY.includes(scope) && projectId) throw new Error(`${scope} memory must not be project-scoped`);
    if (projectId && !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    let expires = null;
    if (expiresAt != null) {
      const ms = Date.parse(expiresAt); if (!Number.isFinite(ms) || ms <= Date.now()) throw new Error('expiresAt must be a future ISO timestamp');
      expires = new Date(ms).toISOString();
    }
    if (kind === 'temporary_context' && !expires) throw new Error('temporary_context requires expiresAt');
    const ownerActor = createdBy === 'owner';
    let status = 'proposed';
    if (kind === 'explicit_owner_instruction' && ownerActor) status = 'approved';
    else if (kind === 'approved_preference' && ownerActor) status = 'approved';
    else if (kind === 'temporary_context' && ownerActor) status = 'approved';
    if (kind === 'temporary_context' && !expires) throw new Error('temporary_context requires expiresAt');
    const id = `mem_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare(`INSERT INTO memory_entries (id,project_id,scope,scope_ref,title,content,kind,status,pinned,expires_at,source,source_ref,created_by,approved_by,approved_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, scope, text(scopeRef, 'scopeRef', 200), text(title, 'title', 240, true), text(content, 'content', 6000, true), kind, status, pinned ? 1 : 0, expires, text(source, 'source', 240), text(sourceRef, 'sourceRef', 1000), createdBy || 'owner', status === 'approved' ? (createdBy || 'owner') : null, status === 'approved' ? at : null, at, at);
    this.#version(this.#row(id), createdBy || 'owner', 'created');
    return this.get(id);
  }
  get(id, { includeVersions = true } = {}) { this.#expireDue(); return this.#view(this.#row(id), includeVersions); }
  list({ projectId = null, scope = null, status = null, kind = null, pinned = null, includeDeleted = false,
    projectIds = null, includeUnscoped = true, activeOnly = false } = {}) {
    this.#expireDue();
    let sql = 'SELECT * FROM memory_entries WHERE 1=1'; const args = [];
    if (projectId) { sql += ' AND project_id = ?'; args.push(projectId); }
    sql = applyVisibility(sql, args, { projectIds, includeUnscoped, activeOnly });
    if (scope) { sql += ' AND scope = ?'; args.push(scope); }
    if (status) { sql += ' AND status = ?'; args.push(status); }
    else if (!includeDeleted) sql += " AND status <> 'deleted'";
    if (kind) { sql += ' AND kind = ?'; args.push(kind); }
    if (pinned !== null) { sql += ' AND pinned = ?'; args.push(pinned ? 1 : 0); }
    sql += ' ORDER BY pinned DESC, updated_at DESC LIMIT 500';
    return this.db.prepare(sql).all(...args).map((r) => this.#view(r));
  }
  exportBundle({ projectId = null, scope = null, includeDeleted = false,
    projectIds = null, includeUnscoped = true, activeOnly = false } = {}) {
    if (projectId != null && (typeof projectId !== 'string' || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId))) throw new Error('project not found');
    if (scope != null && !SCOPES.includes(scope)) throw new Error('invalid memory scope');
    if (typeof includeDeleted !== 'boolean') throw new Error('includeDeleted must be boolean');
    this.#expireDue();
    let sql = 'SELECT * FROM memory_entries WHERE 1=1'; const args = [];
    if (projectId != null) { sql += ' AND project_id = ?'; args.push(projectId); }
    sql = applyVisibility(sql, args, { projectIds, includeUnscoped, activeOnly });
    if (scope != null) { sql += ' AND scope = ?'; args.push(scope); }
    if (!includeDeleted) sql += " AND status <> 'deleted'";
    sql += ' ORDER BY COALESCE(project_id, \'\') ASC, scope ASC, id ASC';
    const rows = this.db.prepare(sql).all(...args);
    if (rows.length > MEMORY_EXPORT_LIMITS.maxEntries) throw new Error(`memory export exceeds maxEntries (${MEMORY_EXPORT_LIMITS.maxEntries}); filter by projectId or scope`);
    let versionCount = 0;
    const entries = rows.map((row) => {
      const view = this.#view(row, true);
      versionCount += view.versions.length;
      if (versionCount > MEMORY_EXPORT_LIMITS.maxTotalVersions) throw new Error(`memory export exceeds maxTotalVersions (${MEMORY_EXPORT_LIMITS.maxTotalVersions}); filter by projectId or scope`);
      return view;
    });
    const payload = {
      format: MEMORY_EXPORT_FORMAT, version: MEMORY_EXPORT_VERSION, exportedAt: now(),
      filters: { projectId: projectId ?? null, scope: scope ?? null, includeDeleted }, entries,
    };
    return { ...payload, integrity: { algorithm: 'sha256', digest: exportDigest(payload) } };
  }
  importBundle(input, { projectIdMap = {}, dryRun = false } = {}) {
    if (typeof dryRun !== 'boolean') throw new Error('dryRun must be boolean');
    if (!isPlain(projectIdMap)) throw new Error('projectIdMap must be an object');
    const entries = validateBundle(input);
    const map = {};
    for (const [from, to] of Object.entries(projectIdMap)) {
      if (!from.trim() || from.length > 120) throw new Error('projectIdMap source ids must be non-empty text');
      if (typeof to !== 'string' || !to.trim() || to.length > 120) throw new Error('projectIdMap destination ids must be non-empty text');
      if (!this.db.prepare('SELECT id FROM projects WHERE id = ?').get(to)) throw new Error(`projectIdMap destination project not found: ${to}`);
      map[from] = to;
    }
    const nowAt = now();
    const projectOwners = new Map();
    const planned = [];
    for (const entry of entries) {
      let destinationProjectId = null;
      if (entry.projectId != null) {
        destinationProjectId = Object.prototype.hasOwnProperty.call(map, entry.projectId) ? map[entry.projectId] : entry.projectId;
        if (!this.db.prepare('SELECT id FROM projects WHERE id = ?').get(destinationProjectId)) throw new Error(`imported memory ${entry.id} references unknown project ${entry.projectId}; provide projectIdMap or create the project first`);
        if (projectOwners.has(destinationProjectId) && projectOwners.get(destinationProjectId) !== entry.projectId) throw new Error(`projectIdMap would merge exported projects ${projectOwners.get(destinationProjectId)} and ${entry.projectId} into ${destinationProjectId}; project isolation requires distinct destinations`);
        projectOwners.set(destinationProjectId, entry.projectId);
      }
      planned.push({ entry, destinationProjectId, key: contentKey({ ...entry, projectId: destinationProjectId }) });
    }
    this.db.exec(`SAVEPOINT ${IMPORT_SAVEPOINT}`);
    let result;
    try {
      this.#expireDue();
      const existingById = new Map(this.db.prepare('SELECT * FROM memory_entries').all().map((row) => [row.id, row]));
      const existingKeys = new Set([...existingById.values()].map((row) => contentKey({ projectId: row.project_id, scope: row.scope, scopeRef: row.scope_ref, kind: row.kind, title: row.title, content: row.content })));
      const importedIds = []; const skipped = []; let expiredOnImport = 0;
      const versionIdExists = this.db.prepare('SELECT memory_id FROM memory_versions WHERE id = ?');
      const insertEntry = this.db.prepare(`INSERT INTO memory_entries (id,project_id,scope,scope_ref,title,content,kind,status,pinned,expires_at,source,source_ref,created_by,approved_by,approved_at,rejection_reason,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const insertVersion = this.db.prepare(`INSERT INTO memory_versions (id,memory_id,version,title,content,kind,status,pinned,expires_at,changed_by,change_reason,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const plan of planned) {
        const { entry, destinationProjectId, key } = plan;
        if (existingById.has(entry.id)) { skipped.push({ id: entry.id, reason: 'existing-id' }); continue; }
        if (existingKeys.has(key)) { skipped.push({ id: entry.id, reason: 'duplicate-content' }); continue; }
        if (entry.versions.some((version) => versionIdExists.get(version.id))) { skipped.push({ id: entry.id, reason: 'version-id-conflict' }); continue; }
        const expiredNow = entry.status === 'approved' && entry.expiresAt != null && Date.parse(entry.expiresAt) <= Date.parse(nowAt);
        const status = expiredNow ? 'expired' : entry.status;
        const updatedAt = expiredNow ? nowAt : entry.updatedAt;
        insertEntry.run(entry.id, destinationProjectId, entry.scope, entry.scopeRef, entry.title, entry.content, entry.kind, status, entry.pinned ? 1 : 0, entry.expiresAt, entry.source, entry.sourceRef, entry.createdBy, entry.approvedBy, entry.approvedAt, entry.rejectionReason, entry.createdAt, updatedAt);
        for (const version of entry.versions) insertVersion.run(version.id, entry.id, version.version, version.title, version.content, version.kind, version.status, version.pinned ? 1 : 0, version.expiresAt, version.changedBy, version.changeReason, version.createdAt);
        if (expiredNow) {
          insertVersion.run(`mv_${randomUUID().slice(0, 12)}`, entry.id, entry.versions.length + 1, entry.title, entry.content, entry.kind, 'expired', entry.pinned ? 1 : 0, entry.expiresAt, 'system:expiry', 'Memory expired at its configured time', nowAt);
          expiredOnImport += 1;
        }
        importedIds.push(entry.id);
        existingById.set(entry.id, { id: entry.id });
        existingKeys.add(key);
      }
      const imported = importedIds.map((id) => this.get(id));
      result = {
        format: MEMORY_EXPORT_FORMAT, version: MEMORY_EXPORT_VERSION, importedAt: nowAt, dryRun,
        counts: { imported: imported.length, skipped: skipped.length, expiredOnImport }, imported, skipped,
      };
      if (!dryRun) this.db.exec(`RELEASE ${IMPORT_SAVEPOINT}`);
    } catch (error) {
      try { this.db.exec(`ROLLBACK TO ${IMPORT_SAVEPOINT}`); this.db.exec(`RELEASE ${IMPORT_SAVEPOINT}`); } catch { /* original error wins */ }
      throw error;
    }
    if (dryRun) { this.db.exec(`ROLLBACK TO ${IMPORT_SAVEPOINT}`); this.db.exec(`RELEASE ${IMPORT_SAVEPOINT}`); }
    return result;
  }
  update(id, patch = {}, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('memory not found');
    if (row.status === 'deleted') throw new Error('deleted memory cannot be edited');
    const sets = []; const args = [];
    for (const [key, col, max] of [['title','title',240],['content','content',6000],['scopeRef','scope_ref',200],['source','source',240],['sourceRef','source_ref',1000]]) if (patch[key] !== undefined) { sets.push(`${col} = ?`); args.push(text(patch[key], key, max, key === 'title' || key === 'content')); }
    let nextKind = row.kind; let nextStatus = row.status; let nextExpires = row.expires_at;
    if (patch.kind !== undefined) {
      if (!KINDS.includes(patch.kind)) throw new Error('invalid memory kind');
      nextKind = patch.kind;
      if (['inferred_preference','historical_observation'].includes(nextKind)) { nextStatus = 'proposed'; sets.push('approved_by = NULL', 'approved_at = NULL'); }
    }
    if (patch.expiresAt !== undefined) {
      if (patch.expiresAt === null) nextExpires = null;
      else { const ms = Date.parse(patch.expiresAt); if (!Number.isFinite(ms) || ms <= Date.now()) throw new Error('expiresAt must be a future ISO timestamp'); nextExpires = new Date(ms).toISOString(); }
      sets.push('expires_at = ?'); args.push(nextExpires);
    }
    if (nextKind === 'temporary_context' && !nextExpires) throw new Error('temporary_context requires expiresAt');
    if (patch.pinned !== undefined) { sets.push('pinned = ?'); args.push(patch.pinned ? 1 : 0); }
    if (sets.length) {
      sets.push('kind = ?', 'status = ?', 'updated_at = ?'); args.push(nextKind, nextStatus, now(), id);
      this.db.prepare(`UPDATE memory_entries SET ${sets.join(', ')} WHERE id = ?`).run(...args);
      this.#version(this.#row(id), actor, 'owner edit');
    }
    return this.get(id);
  }
  approve(id, { actor = 'owner', reason = 'Owner approved memory' } = {}) {
    this.#expireDue(); const row = this.#row(id); if (!row) throw new Error('memory not found');
    if (row.status !== 'proposed') throw new Error(`memory is ${row.status}; only proposed memory can be approved`);
    const at = now();
    this.db.prepare("UPDATE memory_entries SET status='approved', approved_by=?, approved_at=?, rejection_reason=NULL, updated_at=? WHERE id=?").run(actor || 'owner', at, at, id);
    this.#version(this.#row(id), actor || 'owner', reason); return this.get(id);
  }
  reject(id, { actor = 'owner', reason } = {}) {
    const why = text(reason, 'reason', 2000, true);
    const row = this.#row(id); if (!row) throw new Error('memory not found');
    if (row.status !== 'proposed') throw new Error(`memory is ${row.status}; only proposed memory can be rejected`);
    this.db.prepare("UPDATE memory_entries SET status='rejected', rejection_reason=?, updated_at=? WHERE id=?").run(why, now(), id);
    this.#version(this.#row(id), actor || 'owner', why); return this.get(id);
  }
  delete(id, { actor = 'owner' } = {}) {
    const row = this.#row(id); if (!row) throw new Error('memory not found');
    if (row.status === 'deleted') return this.get(id);
    this.db.prepare("UPDATE memory_entries SET status='deleted', pinned=0, updated_at=? WHERE id=?").run(now(), id);
    this.#version(this.#row(id), actor || 'owner', 'soft deleted by owner'); return this.get(id);
  }
  resolve({ projectId, includeUnscoped = true } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (typeof includeUnscoped !== 'boolean') throw new Error('includeUnscoped must be boolean');
    this.#expireDue();
    const visibility = includeUnscoped ? "(project_id = ? OR (project_id IS NULL AND scope = 'global_engineering'))" : 'project_id = ?';
    return this.db.prepare(`SELECT * FROM memory_entries WHERE status = 'approved' AND ${visibility} ORDER BY pinned DESC, updated_at DESC`).all(projectId).map((r) => this.#view(r));
  }
  retrieve({ projectId, query = '', limit = 20, includeUnscoped = true } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    if (typeof includeUnscoped !== 'boolean') throw new Error('includeUnscoped must be boolean');
    if (query == null) query = '';
    if (typeof query !== 'string' || query.length > 500) throw new Error('query must be text of at most 500 characters');
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('limit must be an integer between 1 and 50');
    const trimmedQuery = query.trim();
    const terms = [...new Set(queryTerms(trimmedQuery))];
    if (trimmedQuery && terms.length === 0) throw new Error('query must contain at least one letter or digit');
    this.#expireDue();
    const visibility = includeUnscoped ? "(project_id = ? OR (project_id IS NULL AND scope = 'global_engineering'))" : 'project_id = ?';
    const rows = this.db.prepare(`SELECT * FROM memory_entries WHERE status = 'approved' AND ${visibility} ORDER BY pinned DESC, updated_at DESC, id ASC`).all(projectId);
    const matches = [];
    for (const row of rows) {
      const titleTokens = queryTerms(row.title); const contentTokens = queryTerms(row.content);
      let score = 0; let matched = true;
      for (const term of terms) {
        const hits = termCount(titleTokens, term) * 3 + termCount(contentTokens, term);
        if (hits === 0) { matched = false; break; }
        score += hits;
      }
      if (matched) matches.push({ row, score });
    }
    matches.sort((a, b) => (b.score - a.score)
      || ((b.row.pinned ? 1 : 0) - (a.row.pinned ? 1 : 0))
      || (a.row.updated_at < b.row.updated_at ? 1 : a.row.updated_at > b.row.updated_at ? -1 : 0)
      || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0));
    const results = matches.slice(0, limit).map(({ row, score }) => ({ ...this.#view(row), score }));
    return {
      projectId, query: trimmedQuery, terms, mode: 'lexical', semantic: false, match: 'all',
      scoring: 'term occurrences in title x3 plus term occurrences in content x1', total: matches.length, returned: results.length, results,
    };
  }
  summary({ projectId = null, ...filters } = {}) {
    const rows = this.list({ projectId, includeDeleted: true, ...filters });
    const byStatus = {}; const byKind = {}; const byScope = {};
    for (const r of rows) { byStatus[r.status] = (byStatus[r.status] ?? 0) + 1; byKind[r.kind] = (byKind[r.kind] ?? 0) + 1; byScope[r.scope] = (byScope[r.scope] ?? 0) + 1; }
    return { total: rows.length, byStatus, byKind, byScope, pendingApproval: byStatus.proposed ?? 0, pinned: rows.filter((r) => r.pinned && r.status === 'approved').length };
  }
}

export const MEMORY_SCOPES = SCOPES;
export const MEMORY_KINDS = KINDS;
