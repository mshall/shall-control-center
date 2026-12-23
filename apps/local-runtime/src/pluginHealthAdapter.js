// V7.1 P1-06 / SW-413 — read-only plugin health adapter.
//
// The pure deterministic evaluator (packages/shall-product/src/pluginHealth.js)
// consumes caller-supplied evidence and an explicit clock. The canonical
// connection-state contract (packages/shall-product/src/pluginConnectionState.js)
// turns ONE persisted connection record into ONE honest connection state. This
// adapter joins the two:
//
//   actual persisted/runtime sources
//     -> canonical connection state per provider (injected now)
//     -> evaluatePluginHealth input
//     -> optional report via evaluatePluginHealth
//
// What is mapped:
//   - the real 40-entry catalog (or a caller-supplied catalog payload);
//   - runtime snapshots: GET /api/v1/plugins/adapters/status records (already
//     probed by the owner route) and the installed plugin registry (payload or
//     read-only SELECT id, enabled FROM plugins);
//   - persisted plugin connection metadata (plugin-connections.json, read via
//     the existing connection-store reader) or the GET
//     /api/v1/plugins/connections payload (already scoped by the caller);
//   - explicit live-evidence receipts supplied by the caller. Receipts are
//     never invented from connections, health probes, catalog flags or local
//     state. Callers that want the dated catalog-snapshot baseline pass
//     liveReceiptsFromCatalogSnapshot(catalog) explicitly (5/40 real catalog).
//
// Canonical connection state -> evaluatePluginHealth row state:
//   verified          -> verified
//   limited           -> limited
//   expired           -> expired (credential_expired when the TTL boundary is
//                        the cause, via the same expiry + explicit now)
//   revoked           -> expired (reason credential_revoked) — never verified
//   reauth_required   -> expired (reason reconnect_required) — never verified
//   available (identity_not_verified)
//                     -> connected (both are "not verified", see below)
//   available (provider_configured_no_account)
//                     -> available
//   config_required   -> configuration-required (projected as a provider
//                        configured:false fact — the evaluator's connection
//                        vocabulary has no record-level config state)
//   unavailable       -> unknown (the evaluator has no connection-level
//                        unavailable state; never Availability/Verified)
//   unknown           -> unknown (including a Connected + identity-verified
//                        record with NO expiry: canonical Unknown is mapped to
//                        an evaluator Unknown, never Verified. The legacy
//                        evaluator would otherwise return verified.)
//
// Hard boundaries:
//   - read-only: DatabaseSync is opened with { readOnly: true } and only
//     SELECTs; the metadata file is read with readConnectionStoreFile (lstat +
//     readFileSync only). No INSERT/UPDATE/DELETE/DDL, no HTTP call, no write.
//   - no clock: `now` is mandatory and injected. The adapter never reads an ambient clock.
//   - no secrets: every mapped string that can reach the evaluator output is
//     passed through redactSecrets (or is a catalog-owned id/marker). Raw
//     records, tokens, config and unrecognised fields are never copied into
//     the mapped input, provenance or canonical summary.
//   - no authorization claim: this adapter evaluates whatever records the
//     caller supplies. It performs no session/authz check and states no owner
//     or tenant scope. The owner-only /api/v1/plugins/health route (owner
//     integration, still unwired) must resolve the principal and workspace
//     before calling it, and is responsible for the owner gate.
//   - unwired: app.js and v3-client.js are not touched. See
//     docs/implementation/workstreams/v7-p106-plugin-health-adapter.md for the
//     integration steps and the remaining G2 gap.

import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

import { CATALOG_ENTRIES } from '../../../packages/shall-plugins/src/catalog.js';
import { LOCAL_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { PROVIDER_FLOW_CONFIGS } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  CONNECTION_STORE_FILENAME,
  readConnectionStoreFile,
} from '../../../packages/shall-plugins/src/connection-store.js';
import {
  evaluatePluginHealth,
  redactSecrets,
} from '../../../packages/shall-product/src/pluginHealth.js';
import { derivePluginConnectionState } from '../../../packages/shall-product/src/pluginConnectionState.js';

export const PLUGIN_HEALTH_ADAPTER_SCHEMA = 'shall.pluginHealthAdapter.v1';
export const PLUGIN_HEALTH_ADAPTER_VERSION = 1;
export const PLUGIN_HEALTH_ADAPTER_INPUT_SCHEMA = 'shall.pluginHealthAdapter.input.v1';
export const PLUGIN_HEALTH_ADAPTER_PROVENANCE_SCHEMA = 'shall.pluginHealthAdapter.provenance.v1';
export const PLUGIN_HEALTH_ADAPTER_SOURCES_SCHEMA = 'shall.pluginHealthAdapter.sources.v1';
export const PLUGIN_HEALTH_ADAPTER_SOURCES_VERSION = 1;
export const PLUGIN_HEALTH_ADAPTER_CANONICAL_SCHEMA = 'shall.pluginHealthAdapter.canonical.v1';

/** Constant honesty limits returned with every bundle. */
export const PLUGIN_HEALTH_ADAPTER_LIMITATIONS = Object.freeze([
  'Read-only adapter only: it opens SQLite read-only, performs SELECT id, enabled FROM plugins only, reads the connection metadata file without writing, makes no HTTP/network call and never repairs or reconnects anything.',
  'No wall clock: the caller must inject options.now (ISO string, epoch milliseconds or Date). Expiry is judged against that exact instant on both the canonical connection-state and plugin-health sides; the same inputs and now give byte-identical output.',
  'Rows are the catalog entries supplied (default: the real 40-entry CATALOG_ENTRIES). The adapter never filters, reorders or adds rows; invalid catalog entries stay counted by evaluatePluginHealth.',
  'Canonical connection state is derived per provider from the selected active connection using derivePluginConnectionState(record, { now }). Only that selected record is passed to evaluatePluginHealth (selection mirrors its isDefault -> connected/limited -> reconnect -> first active order); other active accounts are not evaluated. report.connectionCount therefore counts the mapped records, not every stored account (provenance.observed.connectionRecordsRaw carries the raw count).',
  'Revoked and reauth_required canonical states collapse to the health evaluator\'s Authentication Expired row (reasons credential_revoked / reconnect_required). Connected but identity-unverified canonical available maps to the evaluator\'s Connected row. Canonical unavailable maps to Unknown (the evaluator has no connection-level unavailable state).',
  'Missing, invalid, unanchored or unclocked credential expiry is canonical Unknown and is mapped to an evaluator Unknown row, never Verified. A Connected + identity-verified record without expiry is deliberately NOT shown as Verified by this adapter (legacy evaluatePluginHealth alone would).',
  'canonical config_required is expressed as a provider configured:false projection; canonical unavailable and unknown-with-no-active-record are expressed as a provider configured:null projection. These projections encode the canonical verdict in the evaluator vocabulary and never mean the provider was freshly probed.',
  'Live verification comes only from explicit receipts passed by the caller in sources.receipts. Connections, account identity, local health probes, catalog flags and fixtures never become receipts. Omitting receipts makes live verification Unknown with 0/40; passing liveReceiptsFromCatalogSnapshot(catalog) reproduces the dated 5/40 catalog baseline (not a fresh vendor call).',
  'The local health snapshot is whatever the caller supplies (for example the existing owner-only adapters/status payload). This adapter never runs a probe, so probe outcomes depend on the machine and are not a live vendor verification.',
  'Operations history is not mapped: the runtime has no persisted plugin operation ledger for this contract, so operations stays missing and lastSuccess/latestFailure/lastCheck only reflect supplied health records.',
  'The persisted connection metadata has no provider-configuration fact. Callers must supply the connections snapshot (or providers) from the runtime for the current scope; OAuth-flow providers missing from the providers snapshot are given an explicit configured:null entry so they evaluate as Unknown, never Available.',
  'Scope and authorization are the caller\'s: the adapter performs no session/authz check and makes no owner/tenant claim. The owner-only /api/v1/plugins/health route must resolve the signed-in principal, check the owner/workspace gate and pass only that scope\'s records before calling it.',
  'No secret material is copied: account labels, scopes, error strings, receipt ids/evidence/source and health messages are passed through redactSecrets; raw records, config, tokens and unrecognised fields are dropped. Redaction is a display safeguard, not a substitute for never persisting credentials.',
]);

const PROVIDER_FLOW_IDS = Object.freeze(Object.keys(PROVIDER_FLOW_CONFIGS));
const INVALID_EXPIRY_PROJECTION = 'invalid-expiry-timestamp';
const MAX_SCOPES = 500;
const MAX_RECORDS = 500;
const MAX_RECORDS_PER_PROVIDER = 200;
const MAX_SCOPES_PER_CONNECTION = 60;
const MAX_SCOPE_LENGTH = 160;

// ---------------------------------------------------------------------------
// Small deterministic helpers (no clock, no I/O)
// ---------------------------------------------------------------------------

export class PluginHealthAdapterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PluginHealthAdapterError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new PluginHealthAdapterError(code, message);
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function epochMs(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function isoAt(ms) {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString();
}

function cleanString(value, max = 240) {
  if (typeof value !== 'string') return '';
  return redactSecrets(value, max);
}

function safeCode(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^[A-Za-z0-9_.:-]{1,80}$/.test(trimmed) ? trimmed : null;
}

/** Redacted, bounded error text (mirrors evaluatePluginHealth.errorTextOf). */
function errorText(error, fallback) {
  if (typeof error === 'string') return cleanString(error, 240) || fallback;
  if (isRecord(error)) {
    const message = cleanString(error.message, 240);
    const code = safeCode(error.code);
    if (message) return code ? `${code}: ${message}` : message;
    if (code) return code;
  }
  return fallback;
}

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}

function sourceStatusOf(raw) {
  if (raw === undefined || raw === null) return 'missing';
  if (isRecord(raw) && raw.ok === false) return 'error';
  return 'ok';
}

// ---------------------------------------------------------------------------
// Catalog / implementation
// ---------------------------------------------------------------------------

function resolveCatalogEntries(raw) {
  if (raw === undefined || raw === null) return CATALOG_ENTRIES;
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw)) {
    if (Array.isArray(raw.entries)) return raw.entries;
    if (Array.isArray(raw.catalog)) return raw.catalog;
  }
  fail('plugin_health/invalid_catalog', 'sources.catalog must be a catalog entry array or a catalog payload with entries[].');
}

/**
 * Explicit implementation records for the real catalog: 7 local adapters,
 * 8 OAuth-flow providers and the remaining credential-gated integrations.
 * The sets come from the actual adapter/provider-flow modules, not a new list.
 */
export function pluginImplementationRecords(catalog = CATALOG_ENTRIES) {
  const entries = Array.isArray(catalog) ? catalog : [];
  const providerIds = new Set(Object.keys(PROVIDER_FLOW_CONFIGS));
  const records = {};
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id) continue;
    records[entry.id] = {
      kind: LOCAL_IDS.has(entry.id) ? 'local-adapter'
        : (providerIds.has(entry.id) ? 'oauth-flow' : 'credential-gated'),
    };
  }
  return records;
}

// ---------------------------------------------------------------------------
// Snapshot sanitizers — only fields the evaluator reads are copied
// ---------------------------------------------------------------------------

function sanitizeHealthRecord(record) {
  if (!isRecord(record)) return undefined;
  const out = {};
  if (typeof record.enabled === 'boolean') out.enabled = record.enabled;
  if (typeof record.installed === 'boolean') out.installed = record.installed;
  if (typeof record.checkedAt === 'string') {
    const checked = cleanString(record.checkedAt, 64);
    if (checked) out.checkedAt = checked;
  }
  if (typeof record.state === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,40}$/.test(record.state.trim())) {
    out.state = record.state.trim();
  }
  if (isRecord(record.health)) {
    const health = {};
    if (typeof record.health.ok === 'boolean') health.ok = record.health.ok;
    else health.ok = null;
    if (isRecord(record.health.error)) {
      health.error = {
        code: safeCode(record.health.error.code),
        message: cleanString(record.health.error.message, 240),
        remedy: cleanString(record.health.error.remedy, 240),
      };
    }
    out.health = health;
  } else if (record.health === null) {
    out.health = null;
  }
  return out;
}

function mapHealthSource(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (isRecord(raw) && raw.ok === false) {
    return { ok: false, error: errorText(raw.error, 'health source is unavailable') };
  }
  let entries;
  if (Array.isArray(raw)) {
    entries = raw.map((record) => (isRecord(record) && typeof record.id === 'string'
      ? [record.id, record] : null)).filter(Boolean);
  } else if (isRecord(raw)) {
    if (isRecord(raw.records)) entries = Object.entries(raw.records);
    else if (Array.isArray(raw.records)) {
      entries = raw.records.map((record) => (isRecord(record) && typeof record.id === 'string'
        ? [record.id, record] : null)).filter(Boolean);
    } else if (raw.ok === true) entries = [];
    else entries = Object.entries(raw).filter(([key]) => !['ok', 'error', 'tools'].includes(key));
  } else {
    return { ok: false, error: 'health source payload was invalid' };
  }
  const records = {};
  for (const [id, value] of entries.slice(0, MAX_RECORDS)) {
    if (typeof id !== 'string' || !id) continue;
    const sanitized = sanitizeHealthRecord(value);
    if (sanitized === undefined) continue;
    records[id] = sanitized;
  }
  return { records };
}

function sanitizeInstalledRecord(record) {
  if (!isRecord(record) || typeof record.id !== 'string' || !record.id.trim()) return null;
  const out = { id: record.id.trim() };
  if (typeof record.enabled === 'boolean') out.enabled = record.enabled;
  if (typeof record.installed === 'boolean') out.installed = record.installed;
  return out;
}

function mapInstalledSource(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (isRecord(raw) && raw.ok === false) {
    return { ok: false, error: errorText(raw.error, 'installed plugin source is unavailable') };
  }
  let list;
  if (Array.isArray(raw)) list = raw;
  else if (isRecord(raw)) {
    if (Array.isArray(raw.plugins)) list = raw.plugins;
    else if (Array.isArray(raw.records)) list = raw.records;
    else if (Array.isArray(raw.installed)) list = raw.installed;
    else if (raw.ok === true) list = [];
    else list = null;
  } else list = null;
  if (list === null) return { ok: false, error: 'installed plugin source payload was invalid' };
  const plugins = [];
  for (const item of list.slice(0, MAX_RECORDS)) {
    const sanitized = sanitizeInstalledRecord(item);
    if (sanitized) plugins.push(sanitized);
  }
  return { plugins };
}

function sanitizeProviderEntries(rawProviders) {
  let list = null;
  if (Array.isArray(rawProviders)) list = rawProviders;
  else if (isRecord(rawProviders)) {
    if (Array.isArray(rawProviders.providers)) list = rawProviders.providers;
    else if (isRecord(rawProviders.providers) && rawProviders.providers.ok !== false) {
      // tolerated shape: { providers: { github: { configured: true } } }
      list = Object.entries(rawProviders.providers).map(([providerId, value]) => (
        isRecord(value) ? { providerId, ...value } : null
      )).filter(Boolean);
    }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!isRecord(item)) continue;
    const providerId = typeof item.providerId === 'string'
      ? item.providerId
      : (typeof item.id === 'string' ? item.id : '');
    // Only an OAuth-flow id may carry a provider-configuration fact. A
    // credential-gated/local catalog id (for example 'aws') is never made
    // Available by a caller-supplied provider snapshot entry (F6).
    if (!providerId || seen.has(providerId) || !PROVIDER_FLOW_IDS.includes(providerId)) continue;
    seen.add(providerId);
    const entry = { providerId };
    if (typeof item.configured === 'boolean') entry.configured = item.configured;
    out.push(entry);
  }
  return out;
}

function sanitizeScopeList(value) {
  if (!Array.isArray(value)) return undefined;
  const out = [];
  for (const item of value.slice(0, MAX_SCOPES_PER_CONNECTION)) {
    if (typeof item !== 'string') continue;
    const s = redactSecrets(item, MAX_SCOPE_LENGTH);
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

function sanitizeAccount(record) {
  if (!isRecord(record.account)) return undefined;
  const account = record.account;
  for (const key of ['displayName', 'username', 'email', 'subject']) {
    if (typeof account[key] === 'string' && account[key].trim()) {
      const label = redactSecrets(account[key].trim(), 160);
      return label ? { displayName: label } : undefined;
    }
  }
  return undefined;
}

/** Allow-listed receipt fields only; free text is redacted and bounded. */
function sanitizeReceipt(raw) {
  if (!isRecord(raw)) return null;
  const out = {};
  const id = typeof raw.id === 'string' ? raw.id
    : (typeof raw.receiptId === 'string' ? raw.receiptId : null);
  if (id !== null) out.id = cleanString(id, 160);
  if (typeof raw.integrationId === 'string') out.integrationId = cleanString(raw.integrationId, 160);
  if (typeof raw.pluginId === 'string') out.pluginId = cleanString(raw.pluginId, 160);
  if (typeof raw.actionId === 'string') out.actionId = cleanString(raw.actionId, 100);
  if (typeof raw.kind === 'string') out.kind = cleanString(raw.kind, 40);
  if (typeof raw.live === 'boolean') out.live = raw.live;
  if (typeof raw.outcome === 'string') out.outcome = cleanString(raw.outcome, 40);
  if (typeof raw.fixture === 'boolean') out.fixture = raw.fixture;
  if (typeof raw.simulated === 'boolean') out.simulated = raw.simulated;
  if (typeof raw.mock === 'boolean') out.mock = raw.mock;
  if (typeof raw.evidence === 'string') out.evidence = cleanString(raw.evidence, 600);
  if (typeof raw.verifiedAt === 'string') out.verifiedAt = cleanString(raw.verifiedAt, 80);
  else if (typeof raw.at === 'string') out.at = cleanString(raw.at, 80);
  if (typeof raw.source === 'string') out.source = cleanString(raw.source, 80);
  return out;
}

function mapReceiptsSource(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (isRecord(raw) && raw.ok === false) {
    return { ok: false, error: errorText(raw.error, 'live evidence receipts could not be read') };
  }
  let list = null;
  if (Array.isArray(raw)) list = raw;
  else if (isRecord(raw)) {
    if (Array.isArray(raw.receipts)) list = raw.receipts;
    else if (raw.receipts === undefined) list = [];
  }
  if (list === null) return { ok: false, error: 'live evidence receipts were not a list' };
  const receipts = [];
  for (const item of list.slice(0, MAX_RECORDS)) {
    const sanitized = sanitizeReceipt(item);
    if (sanitized) receipts.push(sanitized);
  }
  return { receipts };
}

// ---------------------------------------------------------------------------
// Persisted connection metadata (plugin-connections.json) — read-only shape
// ---------------------------------------------------------------------------

/**
 * Flatten the persisted metadata document's scopes into plain connection
 * records for ONE user/workspace scope. The document shape is the one written
 * by packages/shall-plugins/src/connection-store.js:
 *
 *   { format, version, updatedAt, scopes: [{ userKey, workspaceId, providerId,
 *     state: { version, connections: [...], defaults, audit, attempts } }], attempts }
 *
 * `options.scope` ({ userKey?, workspaceId? }) selects one scope. Without it,
 * a document whose connection-bearing scopes span more than one
 * (userKey, workspaceId) pair fails closed with connection_scope_ambiguous —
 * records from different principals/workspaces are never merged.
 */
export function flattenPersistedConnectionStore(input, options = {}) {
  if (!isRecord(input)) {
    return { ok: false, error: { code: 'store_invalid', message: 'plugin connection metadata was not an object' } };
  }
  if (input.ok === false) {
    const code = typeof input.code === 'string' ? input.code : 'store_unreadable';
    return { ok: false, error: { code, message: 'plugin connection metadata store could not be read' } };
  }
  if (options !== null && options !== undefined && !isRecord(options)) {
    fail('plugin_health/invalid_options', 'flattenPersistedConnectionStore options must be a plain object');
  }
  if (isRecord(options) && options.scope !== undefined && options.scope !== null && !isRecord(options.scope)) {
    fail('plugin_health/invalid_scope', 'options.scope must be a plain object with userKey/workspaceId strings');
  }
  const doc = isRecord(input.state) ? input.state : input;
  if (!Array.isArray(doc.scopes)) {
    return { ok: false, error: { code: 'store_invalid_format', message: 'plugin connection metadata has no scopes list' } };
  }

  const scope = isRecord(options.scope) ? options.scope : null;
  const filterUser = scope && typeof scope.userKey === 'string' && scope.userKey ? scope.userKey : null;
  const filterWorkspace = scope && typeof scope.workspaceId === 'string' && scope.workspaceId ? scope.workspaceId : null;
  const warnings = [];
  const validScopes = [];
  for (const raw of doc.scopes.slice(0, MAX_SCOPES)) {
    if (!isRecord(raw)) { warnings.push('scope_not_object'); continue; }
    const userKey = typeof raw.userKey === 'string' ? raw.userKey : '';
    const workspaceId = typeof raw.workspaceId === 'string' ? raw.workspaceId : '';
    const providerId = typeof raw.providerId === 'string' ? raw.providerId : '';
    const state = isRecord(raw.state) ? raw.state : null;
    if (!userKey || !workspaceId || !providerId || !state || !Array.isArray(state.connections)) {
      warnings.push('scope_invalid');
      continue;
    }
    if (filterUser && userKey !== filterUser) continue;
    if (filterWorkspace && workspaceId !== filterWorkspace) continue;
    validScopes.push({ userKey, workspaceId, providerId, connections: state.connections });
  }

  // Which user/workspace pairs carry connection-bearing scope entries?
  // (Ambiguity is decided on the outer scope entries before per-record
  // validation so two principals are never silently merged.)
  const pairs = new Set();
  for (const sc of validScopes) {
    if (sc.connections.some((record) => isRecord(record))) {
      pairs.add(`${sc.userKey}\u0000${sc.workspaceId}`);
    }
  }
  if (pairs.size > 1) {
    return {
      ok: false,
      error: {
        code: 'connection_scope_ambiguous',
        message: 'plugin connection metadata spans multiple user/workspace scopes; supply a single scope or the scoped connections snapshot',
      },
    };
  }

  const records = [];
  for (const sc of validScopes) {
    if (sc.connections.length === 0) continue;
    for (const record of sc.connections.slice(0, MAX_RECORDS_PER_PROVIDER)) {
      if (!isRecord(record)) { warnings.push('connection_not_object'); continue; }
      if (typeof record.providerId !== 'string' || !record.providerId) {
        warnings.push('connection_provider_missing');
        continue;
      }
      if (record.providerId !== sc.providerId) {
        warnings.push('connection_provider_mismatch');
        continue;
      }
      const recordScope = isRecord(record.scope) ? record.scope : null;
      if (!recordScope
        || recordScope.userKey !== sc.userKey
        || recordScope.workspaceId !== sc.workspaceId) {
        warnings.push('connection_scope_mismatch');
        continue;
      }
      records.push(record);
    }
  }
  let resolvedScope = null;
  if (pairs.size === 1) {
    const [pair] = [...pairs];
    const [userKey, workspaceId] = pair.split('\u0000');
    resolvedScope = { userKey, workspaceId };
  }
  return {
    ok: true,
    records,
    scope: resolvedScope,
    scopeCount: validScopes.length,
    warnings: warnings.slice(0, 50),
  };
}

// ---------------------------------------------------------------------------
// Read-only loaders (SQLite SELECT + connection metadata file read)
// ---------------------------------------------------------------------------

function readInstalledPluginsReadOnly({ db, dbPath }) {
  let handle = db;
  let opened = false;
  if (handle === undefined) {
    try {
      handle = new DatabaseSync(dbPath, { readOnly: true });
      opened = true;
    } catch (error) {
      fail('plugin_health/sqlite_open_failed', `could not open the runtime database read-only: ${error?.message ?? error}`);
    }
  }
  try {
    if (!handle || typeof handle.prepare !== 'function') {
      fail('plugin_health/invalid_db', 'db must be a DatabaseSync-like handle with prepare()');
    }
    let rows;
    try {
      rows = handle.prepare('SELECT id, enabled FROM plugins ORDER BY id').all();
    } catch {
      return { ok: false, error: { code: 'plugin_registry_unavailable', message: 'the plugin registry could not be read read-only' } };
    }
    const plugins = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!isRecord(row) || typeof row.id !== 'string' || !row.id) continue;
      const enabled = row.enabled === 1 || row.enabled === true || row.enabled === '1';
      plugins.push({ id: row.id, enabled, installed: true });
    }
    return { plugins };
  } finally {
    if (opened) {
      try { handle.close(); } catch { /* already closed */ }
    }
  }
}

/**
 * Load the actual runtime sources without mutating them:
 *   - explicit snapshots passed by the caller are carried through unchanged
 *     (normalisation/sanitisation happens in mapPluginHealthInput);
 *   - `installed` falls back to a read-only SELECT id, enabled FROM plugins;
 *   - `connections` falls back to a read-only plugin-connections.json read in
 *     `dataDir` / `connectionStorePath`, flattened for `scope`.
 *
 * No source is guessed. If a snapshot is not supplied and paths are not
 * supplied, the corresponding source stays absent and evaluatePluginHealth
 * treats it as missing (Unknown for dependent rows, never Available).
 */
export function loadPluginHealthSources(options = {}) {
  if (!isRecord(options)) fail('plugin_health/invalid_options', 'options must be a plain object');
  if (options.dataDir !== undefined && (typeof options.dataDir !== 'string' || !options.dataDir.trim())) {
    fail('plugin_health/invalid_data_dir', 'dataDir must be a non-empty string');
  }
  if (options.connectionStorePath !== undefined && (typeof options.connectionStorePath !== 'string' || !options.connectionStorePath.trim())) {
    fail('plugin_health/invalid_connection_store_path', 'connectionStorePath must be a non-empty string');
  }
  if (options.dbPath !== undefined && (typeof options.dbPath !== 'string' || !options.dbPath.trim())) {
    fail('plugin_health/invalid_db_path', 'dbPath must be a non-empty string');
  }
  if (options.scope !== undefined && options.scope !== null && !isRecord(options.scope)) {
    fail('plugin_health/invalid_scope', 'scope must be a plain object with optional userKey/workspaceId strings');
  }

  const observed = {
    readOnly: true,
    sqliteRead: false,
    connectionStoreRead: false,
    connectionStoreExists: null,
    connectionStoreWarnings: [],
    connectionStoreScope: null,
    connectionsSource: 'missing',
    installedSource: 'missing',
  };
  const sources = {
    schema: PLUGIN_HEALTH_ADAPTER_SOURCES_SCHEMA,
    version: PLUGIN_HEALTH_ADAPTER_SOURCES_VERSION,
    readOnly: true,
    observed,
  };
  sources.catalog = options.catalog === undefined ? CATALOG_ENTRIES : options.catalog;
  if (options.health !== undefined) sources.health = options.health;
  if (options.receipts !== undefined) sources.receipts = options.receipts;
  if (options.providers !== undefined) sources.providers = options.providers;
  if (options.scope !== undefined) sources.scope = options.scope;

  // installed registry: explicit snapshot wins; otherwise SELECT read-only.
  if (options.installed !== undefined) {
    sources.installed = options.installed;
    observed.installedSource = 'supplied';
  } else if (options.db !== undefined || options.dbPath !== undefined) {
    sources.installed = readInstalledPluginsReadOnly({ db: options.db, dbPath: options.dbPath });
    observed.sqliteRead = true;
    observed.installedSource = 'sqlite';
  }

  // connections: explicit snapshot wins; otherwise read the persisted metadata.
  if (options.connections !== undefined) {
    sources.connections = options.connections;
    observed.connectionsSource = 'supplied';
  } else if (options.dataDir !== undefined || options.connectionStorePath !== undefined) {
    const storePath = options.connectionStorePath !== undefined
      ? options.connectionStorePath
      : join(options.dataDir, CONNECTION_STORE_FILENAME);
    const read = readConnectionStoreFile(storePath);
    observed.connectionStoreRead = true;
    observed.connectionStoreExists = read.exists === true;
    observed.connectionStoreWarnings = Array.isArray(read.warnings) ? read.warnings.slice(0, 20) : [];
    observed.connectionsSource = 'store';
    if (!read.ok) {
      sources.connections = {
        ok: false,
        error: { code: read.code ?? 'store_unreadable', message: 'plugin connection metadata store could not be read' },
      };
    } else {
      const flat = flattenPersistedConnectionStore(read, { scope: options.scope });
      if (!flat.ok) {
        sources.connections = { ok: false, error: flat.error };
      } else {
        sources.connections = flat.records;
        observed.connectionStoreScope = flat.scope;
        observed.connectionStoreWarnings = observed.connectionStoreWarnings.concat(flat.warnings ?? []).slice(0, 50);
      }
    }
  }
  return sources;
}

// ---------------------------------------------------------------------------
// Canonical connection-state mapping
// ---------------------------------------------------------------------------

function statusKeyOf(record) {
  if (!isRecord(record) || typeof record.status !== 'string') return '';
  return record.status.trim().toLowerCase()
    .replace(/[\u00b7_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Mirrors pluginHealth.connectionStatusFacts exactly: the selection facts only
 * (status aliases, limited status, reconnect/reauth aliases and errorCode).
 * Credential validity/expiry/identity still come from the canonical derivation.
 */
function connectionSelectionFacts(record) {
  const statusKey = statusKeyOf(record);
  const errorCode = isRecord(record) && typeof record.errorCode === 'string'
    ? record.errorCode.trim().toLowerCase()
    : '';
  const limitedStatus = statusKey === 'limited'
    || statusKey === 'limited access'
    || statusKey === 'connected limited';
  const needsReconnect = isRecord(record) && (record.needsReconnect === true
    || ['reconnect required', 'reauthentication required', 'reauth required',
      'reauthorization required', 're authorization required', 'authorization required'].includes(statusKey)
    || errorCode === 'reconnect_required');
  return {
    connectedStatus: statusKey === 'connected' || limitedStatus,
    limitedStatus,
    needsReconnect,
  };
}

/** Mirrors evaluatePluginHealth.chooseConnection (evaluator vocabulary). */
function chooseConnection(records) {
  const active = records.filter((record) => {
    if (!isRecord(record)) return false;
    const status = typeof record.status === 'string' ? record.status.trim().toLowerCase() : '';
    return status !== 'disconnected';
  });
  if (active.length === 0) return null;
  const facts = (record) => connectionSelectionFacts(record);
  return active.find((record) => record.isDefault === true)
    || active.find((record) => facts(record).connectedStatus)
    || active.find((record) => facts(record).limitedStatus)
    || active.find((record) => facts(record).needsReconnect)
    || active[0]
    || null;
}

/**
 * Project one chosen persisted connection (already classified by
 * derivePluginConnectionState) into the evaluator's connection record
 * vocabulary. Only allow-listed fields are copied. The projection is what
 * makes missing expiry, Revoked and Reauth Required never Verified.
 */
function projectChosenConnection(providerId, chosen, canonical) {
  const out = { providerId };
  if (typeof chosen.id === 'string' && chosen.id.trim()) out.id = cleanString(chosen.id.trim(), 100);
  if (chosen.isDefault === true) out.isDefault = true;
  const state = canonical.state;
  // Both flags are adjusted by the available/unknown branches below.
  let copyScopes = state !== 'unknown';
  let copyAccount = true;

  if (state === 'verified') {
    out.status = 'Connected';
    out.credentialState = 'valid';
    out.credentialPresent = true;
    out.identityVerified = true;
    out.revoked = false;
    out.needsReconnect = false;
    if (canonical.expiresAt) out.credentialExpiresAt = canonical.expiresAt;
    if (canonical.verifiedAt) out.identityVerifiedAt = canonical.verifiedAt;
  } else if (state === 'limited') {
    out.status = 'Connected · Limited';
    out.credentialState = 'valid';
    out.credentialPresent = true;
    out.identityVerified = chosen.identityVerified === true;
    if (canonical.expiresAt) out.credentialExpiresAt = canonical.expiresAt;
    if (canonical.verifiedAt) out.identityVerifiedAt = canonical.verifiedAt;
  } else if (state === 'expired') {
    out.status = 'Connected';
    if (canonical.reason === 'credential_expired' && canonical.expiresAt) {
      // Preserve the TTL-boundary path so the evaluator reports credential_expired.
      out.credentialState = 'valid';
      out.credentialExpiresAt = canonical.expiresAt;
    } else {
      out.credentialState = 'expired';
      if (canonical.expiresAt) out.credentialExpiresAt = canonical.expiresAt;
    }
    if (typeof chosen.credentialPresent === 'boolean') out.credentialPresent = chosen.credentialPresent;
    if (typeof chosen.identityVerified === 'boolean') out.identityVerified = chosen.identityVerified;
  } else if (state === 'revoked') {
    out.status = 'Connected';
    out.revoked = true;
    out.credentialState = 'revoked';
    if (canonical.expiresAt) out.credentialExpiresAt = canonical.expiresAt;
    if (typeof chosen.identityVerified === 'boolean') out.identityVerified = chosen.identityVerified;
  } else if (state === 'reauth_required') {
    out.status = 'Connected';
    out.needsReconnect = true;
    if (canonical.expiresAt) out.credentialExpiresAt = canonical.expiresAt;
    if (typeof chosen.identityVerified === 'boolean') out.identityVerified = chosen.identityVerified;
  } else if (state === 'available' && canonical.reason === 'identity_not_verified') {
    out.status = 'Connected';
    out.credentialState = 'valid';
    out.credentialPresent = true;
    out.identityVerified = false;
    if (canonical.expiresAt) out.credentialExpiresAt = canonical.expiresAt;
    if (canonical.verifiedAt) out.identityVerifiedAt = canonical.verifiedAt;
  } else if (state === 'available' && canonical.reason === 'provider_configured_no_account') {
    // A status-less chosen record is not an active account (F3): carry only the
    // provider-configuration fact so the evaluator re-derives
    // Available/provider_configured_no_account instead of Connected.
    out.providerConfigured = true;
    copyScopes = false;
    copyAccount = false;
  } else if (state === 'unknown') {
    // Keep the minimal canonical facts needed for evaluatePluginHealth's own
    // derivePluginConnectionState call to repeat the SAME precise Unknown
    // reason (F4). Probes: missing/invalid/unanchored expiry, missing status,
    // unrecognized status. Default stays the evaluator's Unknown branch.
    if (canonical.reason === 'credential_expiry_missing') {
      out.status = 'Connected';
      out.credentialState = 'valid';
      out.credentialPresent = true;
    } else if (canonical.reason === 'credential_expiry_invalid') {
      out.status = 'Connected';
      out.credentialState = 'valid';
      out.credentialPresent = true;
      out.credentialExpiresAt = INVALID_EXPIRY_PROJECTION;
    } else if (canonical.reason === 'credential_expiry_unanchored') {
      out.status = 'Connected';
      out.credentialState = 'valid';
      out.credentialPresent = true;
      const seconds = typeof chosen.expiresIn === 'number' ? chosen.expiresIn : Number(chosen.expiresIn);
      out.expiresIn = Number.isFinite(seconds) && seconds >= 0 ? seconds : 1;
    } else if (canonical.reason === 'connection_status_missing') {
      // Leave status absent: the evaluator derives connection_status_missing.
    } else {
      out.status = 'Unknown';
    }
  } else {
    out.status = 'Unknown';
  }

  // Scopes are display/limited facts. Unknown must not be turned into Limited
  // by the evaluator's scopes.partial branch, so it carries no scope lists.
  if (copyScopes) {
    for (const key of ['requestedScopes', 'grantedScopes', 'missingScopes']) {
      const list = sanitizeScopeList(chosen[key]);
      if (list !== undefined) out[key] = list;
    }
  }
  if (copyAccount) {
    const account = sanitizeAccount(chosen);
    if (account) out.account = account;
  }
  return out;
}

function providerEntryFor(map, providerId) {
  let entry = map.get(providerId);
  if (!entry) {
    entry = { providerId };
    map.set(providerId, entry);
  }
  return entry;
}

/**
 * Build the evaluator `connections` source from raw snapshot records/providers
 * plus the canonical per-provider state. Returns null when no connection source
 * was supplied (the evaluator then treats the source as missing).
 */
function mapConnectionsSource(sources, catalogEntries, nowValue) {
  const rawConnections = sources.connections;
  if (rawConnections === undefined || rawConnections === null) return null;

  let rawRecords = null;
  let rawProviders = sources.providers;
  if (Array.isArray(rawConnections)) {
    rawRecords = rawConnections;
  } else if (isRecord(rawConnections)) {
    if (rawConnections.ok === false) {
      return {
        ok: false,
        error: errorText(rawConnections.error, 'plugin connection source is unavailable'),
        canonical: [],
        counts: { rawRecords: 0, ignoredRecords: 0, invalidRecords: 0, selected: 0, providers: 0 },
      };
    }
    if (Array.isArray(rawConnections.connections)) {
      rawRecords = rawConnections.connections;
      if (rawProviders === undefined) rawProviders = rawConnections.providers;
    } else if (Array.isArray(rawConnections.scopes) || isRecord(rawConnections.state)) {
      const flat = flattenPersistedConnectionStore(rawConnections, { scope: sources.scope });
      if (!flat.ok) {
        return {
          ok: false,
          error: errorText(flat.error, 'plugin connection metadata could not be read'),
          canonical: [],
          counts: { rawRecords: 0, ignoredRecords: 0, invalidRecords: 0, selected: 0, providers: 0 },
        };
      }
      rawRecords = flat.records;
    }
  }
  if (!Array.isArray(rawRecords)) {
    return {
      ok: false,
      error: 'connection source payload was invalid',
      canonical: [],
      counts: { rawRecords: 0, ignoredRecords: 0, invalidRecords: 0, selected: 0, providers: 0 },
    };
  }

  const catalogIds = new Set();
  for (const entry of catalogEntries) {
    if (isRecord(entry) && typeof entry.id === 'string' && entry.id) catalogIds.add(entry.id);
  }

  const providers = new Map();
  for (const entry of sanitizeProviderEntries(rawProviders)) {
    if (!catalogIds.has(entry.providerId) || !PROVIDER_FLOW_IDS.includes(entry.providerId)) continue;
    providers.set(entry.providerId, entry);
  }
  const providerSnapshotIds = new Set(providers.keys());

  // Fail closed for every OAuth-flow provider that has no provider snapshot
  // fact: a missing configured flag must be Unknown, not configuration-required
  // inferred from the catalog or from an absent snapshot.
  for (const id of PROVIDER_FLOW_IDS) {
    if (catalogIds.has(id) && !providerSnapshotIds.has(id) && !providers.has(id)) {
      providers.set(id, { providerId: id, configured: null });
    }
  }

  const grouped = new Map();
  let invalidRecords = 0;
  let ignoredRecords = 0;
  let rawRecordCount = 0;
  for (const record of rawRecords.slice(0, MAX_RECORDS)) {
    rawRecordCount += 1;
    if (!isRecord(record)) { invalidRecords += 1; continue; }
    const providerId = typeof record.providerId === 'string' ? record.providerId : '';
    if (!providerId || !catalogIds.has(providerId)) { ignoredRecords += 1; continue; }
    const bucket = grouped.get(providerId);
    if (bucket) {
      if (bucket.length < MAX_RECORDS_PER_PROVIDER) bucket.push(record);
    } else {
      grouped.set(providerId, [record]);
    }
  }

  const projectedConnections = [];
  const canonicalList = [];
  let selected = 0;

  for (const entry of catalogEntries) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id) continue;
    const providerId = entry.id;
    const records = grouped.get(providerId) ?? [];
    const providerEntry = providers.get(providerId) ?? null;
    if (records.length === 0 && !providerEntry) continue;

    const chosen = chooseConnection(records);
    const canonicalOptions = { now: nowValue };
    if (providerEntry && typeof providerEntry.configured === 'boolean') {
      canonicalOptions.providerConfigured = providerEntry.configured;
    }
    const canonical = chosen
      ? derivePluginConnectionState(chosen, canonicalOptions)
      : derivePluginConnectionState(null, canonicalOptions);

    canonicalList.push({
      providerId,
      basis: chosen ? 'connection' : 'provider',
      connectionId: chosen && typeof chosen.id === 'string' ? cleanString(chosen.id, 100) : null,
      ...canonical,
    });

    if (chosen) {
      if (canonical.state === 'config_required') {
        providerEntryFor(providers, providerId).configured = false;
      } else if (canonical.state === 'unavailable') {
        providerEntryFor(providers, providerId).configured = null;
      } else {
        projectedConnections.push(projectChosenConnection(providerId, chosen, canonical));
        selected += 1;
      }
    } else {
      // No active account: provider-configured fact decides Available /
      // Configuration Required; unknown stays Unknown via configured:null.
      if (canonical.state === 'available') {
        providerEntryFor(providers, providerId).configured = true;
      } else if (canonical.state === 'config_required') {
        providerEntryFor(providers, providerId).configured = false;
      } else if (canonical.state === 'unknown' || canonical.state === 'unavailable') {
        providerEntryFor(providers, providerId).configured = null;
      }
    }
  }

  const providerList = [];
  for (const entry of providers.values()) {
    if (!catalogIds.has(entry.providerId)) continue;
    const filtered = { providerId: entry.providerId };
    if (typeof entry.configured === 'boolean') filtered.configured = entry.configured;
    else if (entry.configured === null) filtered.configured = null;
    providerList.push(filtered);
  }

  return {
    ok: true,
    connections: projectedConnections,
    providers: providerList,
    canonical: canonicalList,
    counts: {
      rawRecords: rawRecordCount,
      invalidRecords,
      ignoredRecords,
      selected,
      providers: providerList.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Public mapping / evaluation
// ---------------------------------------------------------------------------

/**
 * Map sources into an evaluatePluginHealth input object, using the canonical
 * connection-state derivation for every connection-bearing provider.
 *
 * @param {object} sources  { catalog?, health?, installed?, connections?,
 *   providers?, receipts?, scope? } — see the file header and the workstream doc.
 * @param {{ now: string|number|Date }} options  injected clock (required)
 * @returns {object} deeply frozen { schema, version, readOnly, input, canonical,
 *   provenance, limitations }
 */
export function mapPluginHealthInput(sources, options = {}) {
  if (!isRecord(sources)) fail('plugin_health/invalid_sources', 'sources must be a plain object');
  if (options === null || options === undefined || !isRecord(options)) {
    fail('plugin_health/invalid_options', 'options must be a plain object with an explicit now');
  }
  if (options.now === undefined || options.now === null) {
    fail('plugin_health/missing_now', 'options.now is required: this adapter never reads the wall clock');
  }
  const nowMs = epochMs(options.now);
  if (nowMs === null) fail('plugin_health/invalid_now', 'options.now must be a valid date/time, epoch milliseconds or Date');
  const nowIso = isoAt(nowMs);

  const catalog = structuredClone(resolveCatalogEntries(sources.catalog));

  const health = mapHealthSource(sources.health);
  const installed = mapInstalledSource(sources.installed);
  const receiptSource = mapReceiptsSource(sources.receipts);
  const connectionResult = mapConnectionsSource(sources, catalog, options.now);

  const input = {
    catalog,
    now: nowIso,
    implementation: { records: pluginImplementationRecords(catalog) },
  };
  if (health !== undefined) input.health = health;
  if (installed !== undefined) input.installed = installed;
  if (receiptSource !== undefined) input.liveEvidence = receiptSource;
  if (connectionResult !== null) {
    if (connectionResult.ok) {
      input.connections = {
        connections: connectionResult.connections,
        providers: connectionResult.providers,
      };
    } else {
      input.connections = { ok: false, error: connectionResult.error };
    }
  }

  const implementationCounts = { 'local-adapter': 0, 'oauth-flow': 0, 'credential-gated': 0 };
  for (const record of Object.values(input.implementation.records)) {
    if (Object.prototype.hasOwnProperty.call(implementationCounts, record.kind)) implementationCounts[record.kind] += 1;
  }

  const canonicalStates = {};
  if (connectionResult && connectionResult.ok) {
    for (const item of connectionResult.canonical) {
      canonicalStates[item.state] = (canonicalStates[item.state] ?? 0) + 1;
    }
  }

  const healthRecords = health && health.ok !== false && isRecord(health.records) ? Object.keys(health.records).length : null;
  const installedPlugins = installed && installed.ok !== false && Array.isArray(installed.plugins)
    ? installed.plugins.length : null;
  const receiptCount = receiptSource && receiptSource.ok !== false && Array.isArray(receiptSource.receipts)
    ? receiptSource.receipts.length : null;

  const provenance = {
    schema: PLUGIN_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
    version: 1,
    readOnly: true,
    asOf: nowIso,
    catalogCount: catalog.length,
    sources: {
      health: { status: sourceStatusOf(health), records: healthRecords },
      installed: { status: sourceStatusOf(installed), plugins: installedPlugins },
      connections: {
        status: connectionResult === null ? 'missing' : (connectionResult.ok ? 'ok' : 'error'),
        connections: connectionResult && connectionResult.ok ? connectionResult.connections.length : null,
        providers: connectionResult && connectionResult.ok ? connectionResult.providers.length : null,
        rawRecords: connectionResult && connectionResult.ok ? connectionResult.counts.rawRecords : null,
      },
      liveEvidence: { status: sourceStatusOf(receiptSource), receipts: receiptCount },
      implementation: { status: 'ok', records: Object.keys(input.implementation.records).length, counts: implementationCounts },
      operations: { status: 'missing', records: null },
    },
    observed: {
      catalogEntries: catalog.length,
      healthRecords,
      installedPlugins,
      connectionRecordsRaw: connectionResult && connectionResult.ok ? connectionResult.counts.rawRecords : null,
      connectionRecordsInvalid: connectionResult && connectionResult.ok ? connectionResult.counts.invalidRecords : null,
      connectionRecordsIgnored: connectionResult && connectionResult.ok ? connectionResult.counts.ignoredRecords : null,
      selectedConnections: connectionResult && connectionResult.ok ? connectionResult.counts.selected : null,
      providers: connectionResult && connectionResult.ok ? connectionResult.counts.providers : null,
      canonicalStates,
      receipts: receiptCount,
    },
    notes: [],
  };
  if (connectionResult && connectionResult.ok === false) {
    provenance.notes.push('The connections source could not be read; connection-dependent rows are Unknown and never Verified.');
  }
  if (connectionResult && connectionResult.ok && connectionResult.counts.ignoredRecords > 0) {
    provenance.notes.push(`${connectionResult.counts.ignoredRecords} connection record(s) for provider ids outside the catalog were ignored.`);
  }
  if (connectionResult && connectionResult.ok && connectionResult.counts.invalidRecords > 0) {
    provenance.notes.push(`${connectionResult.counts.invalidRecords} non-object connection record(s) were skipped.`);
  }
  if (connectionResult && connectionResult.ok && connectionResult.counts.rawRecords > connectionResult.counts.selected) {
    provenance.notes.push('Only the selected active connection per provider is mapped to evaluatePluginHealth; other active accounts are not evaluated.');
  }
  if (receiptSource === undefined) {
    provenance.notes.push('No live-evidence receipts were supplied; live verification is Unknown and the live count is 0/40. Pass liveReceiptsFromCatalogSnapshot(catalog) for the dated baseline.');
  }

  return deepFreeze({
    schema: PLUGIN_HEALTH_ADAPTER_INPUT_SCHEMA,
    version: PLUGIN_HEALTH_ADAPTER_VERSION,
    readOnly: true,
    input,
    canonical: {
      schema: PLUGIN_HEALTH_ADAPTER_CANONICAL_SCHEMA,
      version: 1,
      asOf: nowIso,
      providers: connectionResult && connectionResult.ok ? connectionResult.canonical : [],
    },
    provenance,
    limitations: PLUGIN_HEALTH_ADAPTER_LIMITATIONS,
  });
}

/**
 * Map sources and run evaluatePluginHealth with the same injected now.
 * Returns a deeply frozen bundle with the report, the canonical connection
 * states used to build it, provenance and the constant limitations.
 */
export function buildPluginHealthBundle(sources, options = {}) {
  const mapped = mapPluginHealthInput(sources, options);
  const report = evaluatePluginHealth(mapped.input);
  return deepFreeze({
    schema: PLUGIN_HEALTH_ADAPTER_SCHEMA,
    version: PLUGIN_HEALTH_ADAPTER_VERSION,
    readOnly: true,
    report,
    canonical: mapped.canonical,
    provenance: mapped.provenance,
    limitations: mapped.limitations,
  });
}

/**
 * Convenience entry for the owner route integration: load sources (SQLite
 * read-only and/or persisted metadata read) and build the bundle with the
 * injected now from the same options object. Performs no authz itself.
 */
export function assessPluginHealthReadOnly(options = {}) {
  if (!isRecord(options)) fail('plugin_health/invalid_options', 'options must be a plain object');
  const sources = loadPluginHealthSources(options);
  return buildPluginHealthBundle(sources, { now: options.now });
}
