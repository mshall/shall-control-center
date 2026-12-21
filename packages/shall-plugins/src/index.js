// shall-plugins — versioned plugin registry + manifest contract.
// This first slice never executes arbitrary third-party code. It provides the
// validated, permission-reviewed registry that a later sandboxed runtime must
// use; enablement is explicit and disabled on install.
import { randomUUID } from 'node:crypto';

export const PLUGIN_API_VERSION = '1';
export const PLUGIN_TYPES = Object.freeze([
  'ai-provider', 'agent', 'tool', 'mcp', 'integration', 'workflow', 'automation',
  'knowledge', 'ui', 'response-renderer', 'notification', 'repository',
  'infrastructure', 'policy', 'skills-prompts',
]);
export const PLUGIN_PERMISSIONS = Object.freeze([
  'project:read', 'prompt:write', 'backlog:write', 'progress:write', 'artifact:write',
  'notification:send', 'network:loopback', 'files:project-read', 'config:read', 'ui:panel',
]);
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TOOL_NAME = /^[a-z][a-z0-9_-]{1,63}$/;
const now = () => new Date().toISOString();
const text = (value, name, max = 500, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};
const parse = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };

export function validatePluginManifest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('plugin manifest must be an object');
  const id = String(input.id ?? '');
  if (!ID.test(id)) throw new Error('plugin id must match a lowercase slug (3–64 chars: a-z, 0-9, hyphen)');
  const name = text(input.name, 'name', 120, true);
  const version = String(input.version ?? '');
  if (!SEMVER.test(version)) throw new Error('plugin version must use semantic versioning (for example 1.0.0)');
  const apiVersion = String(input.apiVersion ?? input.api_version ?? PLUGIN_API_VERSION);
  if (apiVersion !== PLUGIN_API_VERSION) throw new Error(`plugin requires apiVersion ${apiVersion}; this runtime supports ${PLUGIN_API_VERSION}`);
  const type = String(input.type ?? '');
  if (!PLUGIN_TYPES.includes(type)) throw new Error(`plugin type must be one of ${PLUGIN_TYPES.join(', ')}`);
  const description = text(input.description, 'description', 1000);
  const permissions = input.permissions ?? [];
  if (!Array.isArray(permissions) || permissions.length > PLUGIN_PERMISSIONS.length) throw new Error('permissions must be an array of declared capabilities');
  const cleanPermissions = [];
  for (const p of permissions) {
    if (typeof p !== 'string' || !PLUGIN_PERMISSIONS.includes(p)) throw new Error(`unknown plugin permission '${String(p)}' (requested permissions must be explicitly supported; wildcard or credential access is refused)`);
    if (!cleanPermissions.includes(p)) cleanPermissions.push(p);
  }
  const tools = input.tools ?? [];
  if (!Array.isArray(tools) || tools.length > 64) throw new Error('tools must be an array of at most 64 declarations');
  const cleanTools = tools.map((t, i) => {
    if (!t || typeof t !== 'object' || !TOOL_NAME.test(String(t.name ?? ''))) throw new Error(`tools[${i}].name is invalid`);
    return { name: String(t.name), description: text(t.description, `tools[${i}].description`, 500) ?? '' };
  });
  const manifest = {
    id, name, version, apiVersion, type, description,
    publisher: text(input.publisher, 'publisher', 120),
    license: text(input.license, 'license', 120),
    homepage: text(input.homepage, 'homepage', 500),
    entry: text(input.entry, 'entry', 200),
    permissions: cleanPermissions, tools: cleanTools,
    configSchema: input.configSchema && typeof input.configSchema === 'object' && !Array.isArray(input.configSchema) ? input.configSchema : {},
  };
  if (JSON.stringify(manifest.configSchema).length > 20_000) throw new Error('configSchema is too large');
  return manifest;
}

export class PluginService {
  constructor(db) { this.db = db; }
  #row(id) { return this.db.prepare('SELECT * FROM plugins WHERE id = ?').get(id) ?? null; }
  #view(row) {
    if (!row) return null;
    const versions = this.db.prepare('SELECT version, installed_at FROM plugin_versions WHERE plugin_id = ? ORDER BY rowid ASC').all(row.id);
    return {
      id: row.id, name: row.name, description: row.description ?? null, type: row.type, publisher: row.publisher ?? null,
      source: row.source, homepage: row.homepage ?? null, license: row.license ?? null, apiVersion: row.api_version,
      installedVersion: row.installed_version, enabled: Boolean(row.enabled), state: row.state,
      permissions: parse(row.permissions_json, []), config: parse(row.config_json, {}),
      manifest: parse(row.manifest_json, {}), versionCount: versions.length,
      versions: versions.map((v) => ({ version: v.version, installedAt: v.installed_at })),
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  #event(pluginId, type, details = {}) {
    this.db.prepare('INSERT INTO plugin_events (id,plugin_id,type,details_json,created_at) VALUES (?,?,?,?,?)')
      .run(`pev_${randomUUID().slice(0, 12)}`, pluginId, type, JSON.stringify(details), now());
  }
  get(id) { return this.#view(this.#row(id)); }
  list() { return this.db.prepare('SELECT * FROM plugins ORDER BY name ASC').all().map((r) => this.#view(r)); }
  install(manifestInput, { source = 'local' } = {}) {
    const manifest = validatePluginManifest(manifestInput);
    const existing = this.#row(manifest.id);
    if (existing) {
      if (existing.installed_version === manifest.version) return { plugin: this.#view(existing), idempotent: true };
      throw new Error(`plugin ${manifest.id} is already installed at ${existing.installed_version}; use update`);
    }
    const at = now();
    const publisher = manifest.publisher || 'owner';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO plugins (id,name,description,type,publisher,source,homepage,license,api_version,installed_version,enabled,state,permissions_json,manifest_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,0,'disabled',?,?,?,?)`).run(
        manifest.id, manifest.name, manifest.description, manifest.type, publisher, String(source).slice(0, 80),
        manifest.homepage, manifest.license, manifest.apiVersion, manifest.version,
        JSON.stringify(manifest.permissions), JSON.stringify(manifest), at, at,
      );
      this.db.prepare('INSERT INTO plugin_versions (id,plugin_id,version,manifest_json,installed_at) VALUES (?,?,?,?,?)')
        .run(`pv_${randomUUID().slice(0, 12)}`, manifest.id, manifest.version, JSON.stringify(manifest), at);
      this.#event(manifest.id, 'installed', { version: manifest.version, permissions: manifest.permissions });
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return { plugin: this.get(manifest.id), idempotent: false };
  }
  update(id, manifestInput) {
    const existing = this.#row(id); if (!existing) throw new Error('plugin not found');
    const manifest = validatePluginManifest(manifestInput);
    if (manifest.id !== id) throw new Error('manifest id must match the installed plugin');
    if (existing.installed_version === manifest.version && existing.manifest_json === JSON.stringify(manifest)) return this.#view(existing);
    const at = now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO plugin_versions (id,plugin_id,version,manifest_json,installed_at) VALUES (?,?,?,?,?)
        ON CONFLICT(plugin_id,version) DO UPDATE SET manifest_json=excluded.manifest_json`).run(`pv_${randomUUID().slice(0, 12)}`, id, manifest.version, JSON.stringify(manifest), at);
      const permsChanged = existing.permissions_json !== JSON.stringify(manifest.permissions);
      this.db.prepare(`UPDATE plugins SET name=?,description=?,type=?,homepage=?,license=?,api_version=?,installed_version=?,manifest_json=?,permissions_json=?,updated_at=?,
        enabled = CASE WHEN ? THEN 0 ELSE enabled END, state = CASE WHEN ? THEN 'disabled' ELSE state END WHERE id=?`).run(
        manifest.name, manifest.description, manifest.type, manifest.homepage, manifest.license, manifest.apiVersion,
        manifest.version, JSON.stringify(manifest), JSON.stringify(manifest.permissions), at, permsChanged ? 1 : 0, permsChanged ? 1 : 0, id,
      );
      this.#event(id, permsChanged ? 'updated_permissions_review_required' : 'updated', { version: manifest.version, previousVersion: existing.installed_version });
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return this.get(id);
  }
  rollback(id, version) {
    const existing = this.#row(id); if (!existing) throw new Error('plugin not found');
    const v = this.db.prepare('SELECT * FROM plugin_versions WHERE plugin_id = ? AND version = ?').get(id, String(version ?? ''));
    if (!v) throw new Error(`plugin version ${version} not found`);
    const manifest = validatePluginManifest(parse(v.manifest_json, {}));
    this.db.prepare('UPDATE plugins SET installed_version=?, manifest_json=?, permissions_json=?, updated_at=? WHERE id=?')
      .run(manifest.version, v.manifest_json, JSON.stringify(manifest.permissions), now(), id);
    this.#event(id, 'rolled_back', { from: existing.installed_version, to: manifest.version });
    return this.get(id);
  }
  configure(id, patch = {}) {
    const existing = this.#row(id); if (!existing) throw new Error('plugin not found');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('configuration must be an object');
    const merged = { ...parse(existing.config_json, {}), ...patch };
    if (JSON.stringify(merged).length > 64_000) throw new Error('plugin configuration is too large');
    this.db.prepare('UPDATE plugins SET config_json=?, updated_at=? WHERE id=?').run(JSON.stringify(merged), now(), id);
    this.#event(id, 'configured', { keys: Object.keys(patch) });
    return this.get(id);
  }
  enable(id, { acknowledgePermissions = false } = {}) {
    const existing = this.#row(id); if (!existing) throw new Error('plugin not found');
    const permissions = parse(existing.permissions_json, []);
    if (permissions.length && acknowledgePermissions !== true) throw new Error('explicit permission acknowledgement is required before enabling this plugin');
    this.db.prepare("UPDATE plugins SET enabled=1, state='enabled', updated_at=? WHERE id=?").run(now(), id);
    this.#event(id, 'enabled', { permissions });
    return this.get(id);
  }
  disable(id) {
    const existing = this.#row(id); if (!existing) throw new Error('plugin not found');
    this.db.prepare("UPDATE plugins SET enabled=0, state='disabled', updated_at=? WHERE id=?").run(now(), id);
    this.#event(id, 'disabled', {}); return this.get(id);
  }
  suspend(id) {
    const existing = this.#row(id); if (!existing) throw new Error('plugin not found');
    this.db.prepare("UPDATE plugins SET enabled=0, state='suspended', updated_at=? WHERE id=?").run(now(), id);
    this.#event(id, 'suspended', {}); return this.get(id);
  }
  remove(id) {
    const existing = this.#row(id); if (!existing) throw new Error('plugin not found');
    this.db.prepare('DELETE FROM plugins WHERE id = ?').run(id);
    return { id, removed: true };
  }
  events(id, { limit = 100 } = {}) {
    if (!this.#row(id)) throw new Error('plugin not found');
    return this.db.prepare('SELECT * FROM plugin_events WHERE plugin_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(id, Math.max(1, Math.min(500, Number(limit) || 100))).map((e) => ({
      id: e.id, pluginId: e.plugin_id, type: e.type, details: parse(e.details_json, {}), createdAt: e.created_at,
    }));
  }
  assertPermission(id, capability, { projectId = null } = {}) {
    const plugin = this.get(id); if (!plugin) throw new Error('plugin not found');
    if (!plugin.enabled) throw new Error('plugin is not enabled');
    if (!PLUGIN_PERMISSIONS.includes(capability)) throw new Error('unknown capability');
    if (!plugin.permissions.includes(capability)) throw new Error(`plugin does not hold capability ${capability}`);
    if (plugin.permissions.some((p) => p.startsWith('project:')) && !projectId) throw new Error('a project scope is required for this plugin capability');
    return true;
  }
}
