// Shall Control Center — V10 P1-06: pure, deterministic Plugin Health evaluator.
//
// This module is deliberately dependency-free and performs no I/O and reads no
// clock, environment, filesystem or network. A host gathers the catalog (all 40
// entries), installed registry state, OAuth connection records, local adapter
// health records, operation history and explicit live-evidence receipts; this
// evaluator derives ONE canonical state per integration and the independent
// implementation / live-verification columns.
//
// Honesty rules enforced here:
// - Missing data is Unknown, never Available. A failed source only poisons the
//   rows that depend on it; every other row is still evaluated.
// - "Verified" means the OAuth account identity is verified. It is NOT a claim
//   that the integration capability has been verified live.
// - Connection credential state comes from the shared pure contract in
//   pluginConnectionState.js (SW-408). Revoked, expired and reauth markers
//   never verify; expiry is inclusive at an explicit now; missing, invalid,
//   unanchored or unchecked expiry is Unknown, never Verified. The
//   receipt-backed live-verification tier stays independent of this state.
// - Live verified is computed ONLY from explicit, action-scoped live evidence
//   receipts whose kind is "live" and outcome is "passed". The catalog's
//   snapshot claim, a connected account, a local health probe and any fixture
//   receipt never increase that count. The 5/40 catalog baseline is reproducible
//   via liveReceiptsFromCatalogSnapshot(catalog) — it is not hardcoded here.
// - Every credential/error surface is passed through redactSecrets before it
//   can reach the result. Raw records (config, manifest, token, request bodies)
//   are never copied into the output.
// - Nothing in this module performs a repair or a network call. Remedies are
//   static, owner-guided steps.
//
// Input contract (all fields optional except catalog):
//
// {
//   catalog: CatalogEntry[],             // real packages/shall-plugins catalog
//   now?: string | number | Date,        // explicit time for credential expiry
//   health?: { ok: true, records: { [id]: record } } | recordArray | { ok:false, error },
//   installed?: { ok: true, plugins: [{ id, enabled }] } | array | { ok:false, error },
//   connections?: { ok: true, connections: [...], providers: [...] } | array | { ok:false, error },
//   operations?: { ok: true, records: { [id]: { lastSuccess, latestFailure, lastCheck } } } | { ok:false, error },
//   liveEvidence?: { ok: true, receipts: [...] } | receiptArray | { ok:false, error },
//   implementation?: { ok: true, records: { [id]: { kind, label?, detail?, runtimeWired? } } } | { ok:false, error },
// }
//
// Local adapter health record (same shape as GET /api/v1/plugins/adapters/status):
//   { enabled, installed, health: { ok: true, data } | { ok:false, error:{code,message,remedy} }, checkedAt }
// Connection record (same shape as GET /api/v1/plugins/connections):
//   { providerId, account, identityVerified, identityVerifiedAt, status,
//     requestedScopes, grantedScopes, missingScopes, needsReconnect,
//     credentialState, credentialExpiresAt, errorCode, revoked?, credentialPresent? }
// Provider flow record: { providerId, configured }
// Receipt record (see liveReceiptsFromCatalogSnapshot):
//   { id, integrationId, actionId, kind:'live', live:true, outcome:'passed',
//     verifiedAt, evidence, source? }
//
// A source passed as a raw array is treated as ok:true. `ok:false` (with an
// error string or {message}) is an explicit source failure: dependent rows
// become Unknown with a redacted sourceIssue. A missing source behaves the
// same way for rows that need it.

import { derivePluginConnectionState } from './pluginConnectionState.js';

export const PLUGIN_HEALTH_SCHEMA_VERSION = 1;
export const PLUGIN_HEALTH_KIND = 'shall.plugin-health';

export const PLUGIN_HEALTH_STATE_IDS = Object.freeze([
  'available',
  'enabled',
  'connected',
  'verified',
  'limited',
  'expired',
  'configuration-required',
  'unavailable',
  'unknown',
]);

export const PLUGIN_HEALTH_STATE_LABELS = Object.freeze({
  available: 'Available',
  enabled: 'Enabled',
  connected: 'Connected',
  verified: 'Verified',
  limited: 'Limited Access',
  expired: 'Authentication Expired',
  'configuration-required': 'Configuration Required',
  unavailable: 'Unavailable',
  unknown: 'Unknown',
});

export const PLUGIN_HEALTH_IMPLEMENTATION_KINDS = Object.freeze({
  'local-adapter': 'Local read-only adapter',
  'oauth-flow': 'OAuth connection flow + read-only adapter',
  'credential-gated': 'Credential-gated read-only adapter',
  declared: 'Catalog-declared only',
  'not-implemented': 'Not implemented',
  unknown: 'Unknown',
});

export const PLUGIN_HEALTH_REMEDY_KINDS = Object.freeze([
  'enable',
  'connect',
  'reconnect',
  'configure',
  'permission',
  'recheck',
  'none',
]);

export const PLUGIN_HEALTH_SOURCE_IDS = Object.freeze([
  'health',
  'installed',
  'connections',
  'operations',
  'liveEvidence',
  'implementation',
]);

// Priority waves from the governing P1-06 directive (8 / 9 / 4 / 19 = 40).
// Waves are additive metadata only: they never hide or reorder rows.
export const PLUGIN_HEALTH_WAVES = Object.freeze({
  1: Object.freeze(['github', 'aws', 'huawei-cloud', 'git', 'ollama', 'docker', 'playwright', 'sqlite']),
  2: Object.freeze(['google-drive', 'gmail', 'google-calendar', 'jira', 'gitlab', 'figma', 'kubernetes', 'grafana', 'sentry']),
  3: Object.freeze(['microsoft-azure', 'google-cloud', 'notion', 'slack']),
});

const WAVE_BY_ID = new Map();
for (const [wave, ids] of Object.entries(PLUGIN_HEALTH_WAVES)) {
  for (const id of ids) WAVE_BY_ID.set(id, Number(wave));
}

/** Deterministic priority wave for a catalog id: 1, 2, 3 or 4 (remaining). */
export function pluginHealthWave(id) {
  return WAVE_BY_ID.get(id) ?? 4;
}

// ---------------------------------------------------------------------------
// Redaction — every error string that can appear in the result passes here.
// This is a display safeguard, not a reason to ever return tokens from runtime.
// ---------------------------------------------------------------------------

const REDACT_INPUT_CAP = 4000;

/**
 * Redact credential-shaped text. Returns a bounded single-line string.
 * Handles PEM blocks, URL userinfo/query/fragment, Bearer/Basic values,
 * sensitive key=value pairs, well-known provider token prefixes, JWTs and long
 * opaque letter+digit strings. Structured {...} payloads are omitted.
 */
export function redactSecrets(value, maxLength = 500) {
  if (typeof value !== 'string') return '';
  let s = value.slice(0, REDACT_INPUT_CAP);
  // PEM private-key blocks before whitespace is collapsed.
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[redacted]');
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, '[redacted]');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/\{[\s\S]{0,2000}?\}/g, ' [structured details omitted] ');
  s = s.replace(/\b([a-z][a-z0-9+.-]*):\/\/([^\s/@]+)@/gi, '$1://[redacted]@');
  s = s.replace(/\b(https?:\/\/[^\s?#)]+)[?#][^\s)]*/gi, '$1 [link details omitted]');
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=\-]+/gi, '$1 [redacted]');
  s = s.replace(
    /\b(access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|apikey|x-api-key|aws[_-]?secret[_-]?access[_-]?key|secret[_-]?access[_-]?key|password|passwd|pwd|passphrase|authorization|cookie|set-cookie|session[_-]?id|sessionid|code[_-]?verifier|private[_-]?key|credential|credentials|token|secret|signature|sig|state|code)\b["']?\s*[:=]\s*["']?[^\s"',;}&]+/gi,
    '$1=[redacted]',
  );
  s = s.replace(
    /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{12,}|gldt-[A-Za-z0-9_-]{12,}|glrt-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|rk_(?:live|test)_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|ya29\.[A-Za-z0-9_-]{12,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|dop_v1_[a-f0-9]{24,}|pypi-[A-Za-z0-9_-]{20,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b/g,
    '[redacted]',
  );
  s = s.replace(/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, '[redacted]');
  s = s.replace(/\b(?=[A-Za-z0-9_\-+=]{32,}\b)(?=[A-Za-z0-9_\-+=]*[A-Za-z])(?=[A-Za-z0-9_\-+=]*[0-9])[A-Za-z0-9_\-+=]{32,}\b/g, '[redacted]');
  s = s.replace(/\s+/g, ' ').trim();
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 500;
  if (s.length > limit) s = `${s.slice(0, Math.max(0, limit - 1))}…`;
  return s;
}

// ---------------------------------------------------------------------------
// Small deterministic helpers
// ---------------------------------------------------------------------------

const MAX_RECORD_ITEMS = 200;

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

function isoFrom(value) {
  const ms = epochMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

const CONTROL = /[\u0000-\u001f\u007f]+/g;

/** Trim/collapse without masking catalog prose (trusted input only). */
function cleanText(value, max = 200) {
  if (typeof value !== 'string') return '';
  let s = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > max) s = `${s.slice(0, Math.max(0, max - 1))}…`;
  return s;
}

/** Redacted + bounded text for any error/failure/account surface. */
function safeText(value, max = 240) {
  return redactSecrets(typeof value === 'string' ? value : '', max);
}

function safeCode(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return /^[A-Za-z0-9_.:-]{1,80}$/.test(s) ? s : null;
}

function lowerText(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function firstBoolean(...values) {
  for (const value of values) if (typeof value === 'boolean') return value;
  return null;
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function listOfStrings(value, maxItems = 60, maxLen = 160) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const s = safeText(item, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function indexRecords(value) {
  const map = Object.create(null);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isRecord(item) && typeof item.id === 'string' && item.id) map[item.id] = item;
    }
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'ok' || key === 'error') continue;
      if (item !== undefined) map[key] = item;
    }
  }
  return map;
}

function errorTextOf(error, fallback) {
  if (typeof error === 'string') return safeText(error, 240) || fallback;
  if (isRecord(error)) {
    const message = safeText(error.message, 240);
    const code = safeCode(error.code);
    if (message) return code ? `${code}: ${message}` : message;
    if (code) return code;
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Source normalization
// ---------------------------------------------------------------------------

function readSource(raw, sourceId) {
  if (raw === undefined || raw === null) return { status: 'missing', error: null, payload: null };
  if (Array.isArray(raw)) return { status: 'ok', error: null, payload: raw };
  if (isRecord(raw)) {
    if (raw.ok === false) {
      return { status: 'error', error: errorTextOf(raw.error, `${sourceId} source is unavailable.`), payload: null };
    }
    return { status: 'ok', error: null, payload: raw };
  }
  return { status: 'error', error: `${sourceId} source payload was invalid.`, payload: null };
}

function sourcePayloadField(payload, fields) {
  if (payload === null || payload === undefined) return undefined;
  if (Array.isArray(payload)) return payload;
  for (const field of fields) {
    if (isRecord(payload) && payload[field] !== undefined) return payload[field];
  }
  return payload;
}

function buildSources(options) {
  const out = {};
  for (const id of PLUGIN_HEALTH_SOURCE_IDS) out[id] = readSource(options[id], id);

  // health: {records}|recordArray/bare map
  const healthPayload = out.health.payload;
  out.health.records = out.health.status === 'ok'
    ? indexRecords(sourcePayloadField(healthPayload, ['records']))
    : Object.create(null);

  // installed: {plugins}|array/bare map
  const installedPayload = out.installed.payload;
  out.installed.records = out.installed.status === 'ok'
    ? indexRecords(sourcePayloadField(installedPayload, ['plugins', 'records', 'installed']))
    : Object.create(null);

  // connections: [{providerId,...}], providers: [{providerId, configured}]
  out.connections.byProvider = new Map();
  out.connections.providers = new Map();
  out.connections.connectionCount = null;
  if (out.connections.status === 'ok') {
    const payload = out.connections.payload;
    const list = Array.isArray(payload) ? payload : (isRecord(payload) ? (payload.connections ?? []) : []);
    const connections = Array.isArray(list) ? list : [];
    for (const item of connections.slice(0, MAX_RECORD_ITEMS)) {
      if (!isRecord(item)) continue;
      const providerId = typeof item.providerId === 'string' ? item.providerId : '';
      if (!providerId) continue;
      const bucket = out.connections.byProvider.get(providerId);
      if (bucket) bucket.push(item);
      else out.connections.byProvider.set(providerId, [item]);
    }
    out.connections.connectionCount = connections.length;
    const providerList = !Array.isArray(payload) && isRecord(payload) && Array.isArray(payload.providers) ? payload.providers : [];
    for (const item of providerList.slice(0, MAX_RECORD_ITEMS)) {
      if (!isRecord(item)) continue;
      const providerId = typeof item.providerId === 'string'
        ? item.providerId
        : (typeof item.id === 'string' ? item.id : '');
      if (providerId) out.connections.providers.set(providerId, item);
    }
  }

  // operations: {records}|array/bare map
  const operationsPayload = out.operations.payload;
  out.operations.records = out.operations.status === 'ok'
    ? indexRecords(sourcePayloadField(operationsPayload, ['records', 'operations']))
    : Object.create(null);

  // implementation: {records}|array/bare map
  const implementationPayload = out.implementation.payload;
  out.implementation.records = out.implementation.status === 'ok'
    ? indexRecords(sourcePayloadField(implementationPayload, ['records', 'implementations', 'implementation']))
    : Object.create(null);

  // liveEvidence: {receipts}|array
  out.liveEvidence.receipts = [];
  if (out.liveEvidence.status === 'ok') {
    const payload = out.liveEvidence.payload;
    const list = Array.isArray(payload) ? payload : (isRecord(payload) ? payload.receipts : undefined);
    if (Array.isArray(list)) out.liveEvidence.receipts = list;
    else if (payload !== undefined && !(isRecord(payload) && payload.receipts === undefined)) {
      out.liveEvidence.status = 'error';
      out.liveEvidence.error = 'liveEvidence receipts were not a list.';
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Live evidence receipts
// ---------------------------------------------------------------------------

/**
 * Build explicit action-scoped receipts from the catalog's live-verification
 * snapshot. Only entries whose snapshot state is `live-verified`, whose flag is
 * exactly true, and which carry dated non-empty evidence become receipts. With
 * the real 40-entry catalog this returns exactly the 5/40 baseline.
 */
export function liveReceiptsFromCatalogSnapshot(catalog) {
  if (!Array.isArray(catalog)) return [];
  const receipts = [];
  for (const entry of catalog) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id) continue;
    const v = entry.verification;
    if (!isRecord(v) || v.state !== 'live-verified' || v.liveVerified !== true) continue;
    const actions = Array.isArray(entry.actions) ? entry.actions.filter((a) => isRecord(a) && typeof a.id === 'string') : [];
    const actionId = typeof entry.primaryAction === 'string' && actions.some((a) => a.id === entry.primaryAction)
      ? entry.primaryAction
      : (actions[0]?.id ?? '');
    const evidence = typeof v.evidence === 'string' ? v.evidence.trim() : '';
    const verifiedAt = typeof v.asOf === 'string' ? v.asOf.trim() : '';
    if (!actionId || !evidence || !verifiedAt || epochMs(verifiedAt) === null) continue;
    receipts.push({
      id: `catalog-snapshot:${entry.id}:${actionId}`,
      integrationId: entry.id,
      actionId,
      kind: 'live',
      live: true,
      outcome: 'passed',
      verifiedAt,
      evidence,
      source: 'catalog-snapshot',
    });
  }
  return receipts;
}

function receiptRejection(receipt, catalogById) {
  if (!isRecord(receipt)) return 'receipt_not_object';
  const id = receipt.id ?? receipt.receiptId;
  if (typeof id !== 'string' || !id.trim()) return 'missing_receipt_id';
  if (receipt.fixture === true || receipt.simulated === true || receipt.mock === true) return 'fixture_never_counts';
  if (receipt.kind !== 'live') return 'kind_not_live';
  if (receipt.live !== true) return 'not_explicitly_live';
  const source = typeof receipt.source === 'string' ? receipt.source.toLowerCase() : '';
  if (source.includes('fixture') || source.includes('simulat') || source.includes('mock')) return 'fixture_never_counts';
  if (receipt.outcome !== 'passed') return 'outcome_not_passed';
  const integrationId = receipt.integrationId ?? receipt.pluginId;
  if (typeof integrationId !== 'string' || !integrationId) return 'missing_integration';
  const entry = catalogById.get(integrationId);
  if (!entry) return 'unknown_integration';
  const actionId = receipt.actionId;
  if (typeof actionId !== 'string' || !actionId) return 'missing_action';
  const declared = Array.isArray(entry.actions)
    && entry.actions.some((action) => isRecord(action) && action.id === actionId);
  if (!declared) return 'action_not_declared';
  const evidence = typeof receipt.evidence === 'string' ? receipt.evidence.trim() : '';
  if (!evidence) return 'missing_evidence';
  if (epochMs(receipt.verifiedAt ?? receipt.at ?? null) === null) return 'invalid_verified_at';
  return null;
}

function collectLiveEvidence(source, catalogById) {
  const accepted = [];
  const rejected = [];
  if (source.status !== 'ok') return { accepted, rejected };
  source.receipts.forEach((receipt, index) => {
    const reason = receiptRejection(receipt, catalogById);
    if (reason) {
      rejected.push({
        index,
        receiptId: safeText(receipt && (receipt.id ?? receipt.receiptId), 120) || null,
        reason,
      });
      return;
    }
    const verifiedMs = epochMs(receipt.verifiedAt ?? receipt.at);
    accepted.push({
      id: cleanText(String(receipt.id ?? receipt.receiptId), 160),
      integrationId: receipt.integrationId ?? receipt.pluginId,
      actionId: receipt.actionId,
      verifiedAt: new Date(verifiedMs).toISOString(),
      verifiedMs,
      evidence: safeText(receipt.evidence, 600),
      source: cleanText(receipt.source, 80) || null,
    });
  });
  return { accepted, rejected };
}

// ---------------------------------------------------------------------------
// Row evaluation
// ---------------------------------------------------------------------------

function normalizeImplementationKind(value) {
  const s = lowerText(value);
  const aliases = {
    local: 'local-adapter',
    'local-adapter': 'local-adapter',
    oauth: 'oauth-flow',
    'oauth-flow': 'oauth-flow',
    credential: 'credential-gated',
    'credential-gated': 'credential-gated',
    declared: 'declared',
    'not-implemented': 'not-implemented',
    unknown: 'unknown',
  };
  return aliases[s] ?? null;
}

function resolveImplementation(entry, explicit, healthRecord, connectionRecords, providerRecord) {
  let raw = explicit;
  if (typeof raw === 'string') raw = { kind: raw };
  if (isRecord(raw)) {
    const kind = normalizeImplementationKind(raw.kind ?? raw.implementation);
    if (kind) {
      return {
        kind,
        label: safeText(raw.label, 120) || PLUGIN_HEALTH_IMPLEMENTATION_KINDS[kind],
        detail: safeText(raw.detail, 240)
          || (kind === 'unknown' ? 'No explicit implementation flag was supplied for this integration.' : 'Explicit implementation flag supplied by the caller.'),
        runtimeWired: typeof raw.runtimeWired === 'boolean' ? raw.runtimeWired : null,
        evidence: 'explicit',
      };
    }
  }
  if (isRecord(healthRecord)) {
    return {
      kind: 'local-adapter',
      label: PLUGIN_HEALTH_IMPLEMENTATION_KINDS['local-adapter'],
      detail: 'Derived from a local adapter health record supplied for this integration.',
      runtimeWired: null,
      evidence: 'health-record',
    };
  }
  if (providerRecord || connectionRecords.length) {
    return {
      kind: 'oauth-flow',
      label: PLUGIN_HEALTH_IMPLEMENTATION_KINDS['oauth-flow'],
      detail: 'Derived from an OAuth connection or provider-flow record supplied for this integration.',
      runtimeWired: null,
      evidence: 'connection-record',
    };
  }
  return {
    kind: 'unknown',
    label: PLUGIN_HEALTH_IMPLEMENTATION_KINDS.unknown,
    detail: 'No explicit implementation flag was supplied for this integration.',
    runtimeWired: null,
    evidence: 'none',
  };
}

function authKinds(entry) {
  if (!Array.isArray(entry.authMethods)) return [];
  return entry.authMethods
    .filter(isRecord)
    .map((method) => lowerText(method.kind))
    .filter(Boolean);
}

function hasOAuthCapability(entry) {
  return authKinds(entry).some((kind) => kind === 'oauth' || kind === 'app');
}

function allAuthNone(entry) {
  const kinds = authKinds(entry);
  return kinds.length > 0 && kinds.every((kind) => kind === 'none');
}

function healthFacts(record) {
  if (!isRecord(record)) return { present: false, malformed: true, ok: null, code: null, message: '', remedy: '' };
  const h = isRecord(record.health) ? record.health : null;
  if (!h) return { present: false, malformed: false, ok: null, code: null, message: '', remedy: '' };
  const ok = typeof h.ok === 'boolean' ? h.ok : null;
  const error = isRecord(h.error) ? h.error : null;
  return {
    present: true,
    malformed: false,
    ok,
    code: safeCode(error?.code)?.toLowerCase() ?? null,
    message: typeof error?.message === 'string' ? error.message : '',
    remedy: typeof error?.remedy === 'string' ? error.remedy : '',
    stateHint: lowerText(record.state),
  };
}

const RECONNECT_ERROR_CODES = new Set([
  'credential_expired', 'credential_missing', 'reconnect_required', 'refresh_failed',
  'token_expired', 'invalid_grant', 'credential_revoked', 'unauthorized',
]);

// Selection/scope facts only. Credential validity, expiry, revocation and
// identity decisions come from the shared canonical derivation below so the
// two implementations cannot drift apart again.
function connectionStatusFacts(connection) {
  const statusKey = lowerText(connection.status)
    .replace(/[\u00b7_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const credentialState = lowerText(connection.credentialState);
  const errorCode = lowerText(connection.errorCode);
  const needsReconnect = connection.needsReconnect === true
    || ['reconnect required', 'reauthentication required', 'reauth required',
      'reauthorization required', 're authorization required', 'authorization required'].includes(statusKey)
    || errorCode === 'reconnect_required';
  const limitedStatus = statusKey === 'limited'
    || statusKey === 'limited access'
    || statusKey === 'connected limited';
  return {
    credentialState,
    needsReconnect,
    limitedStatus,
    connectedStatus: statusKey === 'connected' || limitedStatus,
  };
}

function chooseConnection(records) {
  if (!records.length) return null;
  const active = records.filter((record) => isRecord(record) && lowerText(record.status) !== 'disconnected');
  if (!active.length) return null;
  const facts = (record) => connectionStatusFacts(record);
  return active.find((record) => record.isDefault === true)
    || active.find((record) => facts(record).connectedStatus)
    || active.find((record) => facts(record).limitedStatus)
    || active.find((record) => facts(record).needsReconnect)
    || active[0]
    || null;
}

function scopeFacts(entry, connection, providerRecord) {
  if (!connection) return null;
  const requested = listOfStrings(connection.requestedScopes)
    ?? listOfStrings(providerRecord && providerRecord.requestedScopes);
  const granted = listOfStrings(connection.grantedScopes);
  const explicitMissing = listOfStrings(connection.missingScopes);
  const mergedMissing = [];
  const seen = new Set();
  const add = (scope) => {
    if (!seen.has(scope)) { seen.add(scope); mergedMissing.push(scope); }
  };
  if (explicitMissing) for (const scope of explicitMissing) add(scope);
  if (requested && granted) {
    for (const scope of requested) if (!granted.includes(scope)) add(scope);
  }
  const statusLimited = connectionStatusFacts(connection).limitedStatus;
  const partial = mergedMissing.length > 0 || statusLimited;
  return {
    requested,
    granted,
    missing: mergedMissing,
    partial,
    status: partial ? 'partial' : (granted !== null ? 'full' : 'unknown'),
  };
}

// Source diagnostics for the canonical Unknown reasons. Messages are static;
// raw connection text is never echoed into the result.
function connectionUnknownIssue(derived) {
  if (!derived) return null;
  switch (derived.reason) {
    case 'clock_required_for_expiry':
      return { source: 'clock', message: 'An explicit now was not supplied to evaluate credential expiry.' };
    case 'credential_expiry_invalid':
      return { source: 'connections', message: 'The credential expiry timestamp was invalid.' };
    case 'credential_expiry_unanchored':
      return { source: 'connections', message: 'The credential reported a duration without an issuance timestamp to anchor it.' };
    case 'credential_expiry_missing':
      return { source: 'connections', message: 'The active connection did not report a credential expiry.' };
    case 'connection_status_unrecognized':
      return { source: 'connections', message: 'The connection status was not recognized.' };
    case 'connection_status_missing':
      return { source: 'connections', message: 'The connection status was missing.' };
    case 'connection_record_missing':
    case 'connection_record_invalid':
    case 'no_active_connection':
      return { source: 'connections', message: 'No usable active connection record was supplied.' };
    default:
      return null;
  }
}

function buildAccount(connection) {
  if (!connection) return null;
  const rawAccount = isRecord(connection.account) ? connection.account : {};
  const labelRaw = rawAccount.displayName ?? rawAccount.username ?? rawAccount.email ?? rawAccount.subject;
  return {
    label: safeText(typeof labelRaw === 'string' ? labelRaw : '', 160) || 'Account',
    status: cleanText(connection.status, 80) || null,
    identityVerified: typeof connection.identityVerified === 'boolean' ? connection.identityVerified : null,
    identityVerifiedAt: isoFrom(connection.identityVerifiedAt),
    connectionId: cleanText(connection.id, 100) || null,
    isDefault: connection.isDefault === true,
  };
}

function buildHealth(health) {
  if (!health.present) return null;
  return {
    ok: health.ok,
    code: health.code,
    message: safeText(health.message, 260) || null,
    remedy: safeText(health.remedy, 260) || null,
  };
}

function buildLastCheck(record, health, opRecord) {
  if (health.present) {
    const at = isoFrom(record.checkedAt);
    if (at) {
      return {
        at,
        ok: health.ok,
        code: health.code,
        message: safeText(health.message, 260) || null,
        remedy: safeText(health.remedy, 260) || null,
      };
    }
  }
  if (isRecord(opRecord) && isRecord(opRecord.lastCheck)) {
    const raw = opRecord.lastCheck;
    const at = isoFrom(raw.at ?? raw.checkedAt);
    const out = {
      at,
      ok: typeof raw.ok === 'boolean' ? raw.ok : null,
      code: safeCode(raw.code),
      message: safeText(raw.message ?? raw.detail, 260) || null,
      remedy: safeText(raw.remedy, 260) || null,
    };
    if (out.at || out.message || out.code || out.ok !== null) return out;
  }
  return null;
}

function buildLastSuccess(opRecord) {
  if (!isRecord(opRecord)) return null;
  let raw = opRecord.lastSuccess;
  if (!raw && isRecord(opRecord.lastOperation) && (opRecord.lastOperation.status === 'ok' || opRecord.lastOperation.outcome === 'passed')) {
    raw = opRecord.lastOperation;
  }
  if (!raw && (opRecord.lastSuccessAt || opRecord.lastSuccessSummary)) {
    raw = {
      at: opRecord.lastSuccessAt,
      summary: opRecord.lastSuccessSummary,
      actionId: opRecord.lastSuccessActionId,
      title: opRecord.lastSuccessTitle,
    };
  }
  if (typeof raw === 'string') {
    const summary = safeText(raw, 240);
    return summary ? { at: null, actionId: null, title: null, summary } : null;
  }
  if (!isRecord(raw)) return null;
  const out = {
    at: isoFrom(raw.at ?? raw.lastSuccessAt),
    actionId: cleanText(raw.actionId, 100) || null,
    title: safeText(raw.title, 160) || null,
    summary: safeText(raw.summary ?? raw.detail ?? raw.message, 240) || null,
  };
  return (out.at || out.actionId || out.title || out.summary) ? out : null;
}

function buildLatestFailure(opRecord, health, checkedAt) {
  if (isRecord(opRecord)) {
    let raw = opRecord.latestFailure;
    if (typeof raw === 'string') {
      const message = safeText(raw, 280);
      if (message) return { at: null, actionId: null, title: null, message, code: null, remedy: null, source: 'operation' };
    }
    if (isRecord(raw)) {
      const out = {
        at: isoFrom(raw.at ?? raw.failedAt),
        actionId: cleanText(raw.actionId, 100) || null,
        title: safeText(raw.title, 160) || null,
        message: safeText(raw.message ?? raw.summary ?? raw.detail, 280) || null,
        code: safeCode(raw.code),
        remedy: safeText(raw.remedy, 280) || null,
        source: 'operation',
      };
      if (out.at || out.actionId || out.title || out.message || out.code || out.remedy) return out;
    }
  }
  if (health.present && health.ok === false) {
    return {
      at: isoFrom(checkedAt),
      actionId: null,
      title: 'Local health check',
      message: safeText(health.message, 280) || 'The local health check failed.',
      code: health.code,
      remedy: safeText(health.remedy, 280) || null,
      source: 'health-check',
    };
  }
  return null;
}

function buildScopedActions(entry) {
  const rawActions = Array.isArray(entry.actions) ? entry.actions.filter(isRecord) : [];
  return rawActions.map((action) => ({
    id: cleanText(action.id, 100),
    title: cleanText(action.title ?? action.id, 160),
    description: cleanText(action.description, 400),
    access: action.access === 'read' ? 'read-only' : (cleanText(action.access, 40) || 'unknown'),
    allowed: action.access === 'read',
    risk: cleanText(action.risk ?? entry.risk, 30) || 'unknown',
    cost: cleanText(action.cost ?? entry.cost, 60) || 'unknown',
    params: Array.isArray(action.params) ? action.params.filter((p) => typeof p === 'string').map((p) => cleanText(p, 80)).slice(0, 20) : [],
  }));
}

function remedyFor(state, context) {
  const { sourceIssue, health, missingScopes, missingCount, entry } = context;
  const scopeText = missingScopes.length
    ? `: ${missingScopes.slice(0, 6).join(', ')}${missingScopes.length > 6 ? '…' : ''}`
    : '';
  const healthRemedy = safeText(health?.remedy, 220);
  switch (state) {
    case 'available':
      return context.availableKind === 'local'
        ? {
            kind: 'enable',
            label: 'Enable the local adapter',
            steps: [
              'Open Installed and review the declared permissions for this local adapter.',
              'Enable the adapter.',
              'Return to Health Center and Recheck.',
            ],
          }
        : {
            kind: 'connect',
            label: 'Connect an account',
            steps: [
              'Open Connections and choose this provider.',
              'Complete the provider authorization in the system browser.',
              'Return to Health Center and Recheck.',
            ],
          };
    case 'enabled':
      return { kind: 'none', label: 'No repair needed', steps: [] };
    case 'connected':
      return {
        kind: 'connect',
        label: 'Review the connected account',
        steps: [
          'Open Connections and review the active account.',
          'Reconnect through the provider to re-verify the account identity if required.',
          'Return to Health Center and Recheck.',
        ],
      };
    case 'verified':
      return { kind: 'none', label: 'No repair needed', steps: [] };
    case 'limited':
      return {
        kind: 'permission',
        label: 'Review granted permissions',
        steps: [
          `Open Connections and review the missing permissions${scopeText}.`,
          'Reconnect and grant every requested scope.',
          'Return to Health Center and Recheck.',
        ],
      };
    case 'expired':
      return {
        kind: 'reconnect',
        label: 'Reconnect this account',
        steps: [
          'Open Connections and select this account.',
          'Reconnect and complete the provider authorization again.',
          'Return to Health Center and Recheck. No token is displayed here.',
        ],
      };
    case 'configuration-required':
      return {
        kind: 'configure',
        label: 'Configure this integration',
        steps: [
          healthRemedy || (missingCount ? `Complete the missing configuration (${missingCount} reported).` : 'Review the integration requirements and prerequisites.'),
          'Provide the required configuration outside this view; never paste a secret into a chat or a fixture.',
          'Recheck after configuration changes.',
        ],
      };
    case 'unavailable':
      return {
        kind: 'configure',
        label: 'Resolve the unavailable dependency',
        steps: [
          healthRemedy || 'Review the integration requirements, limitations and provider prerequisites.',
          'Fix the missing dependency or configuration outside this view.',
          'Recheck after the change.',
        ],
      };
    case 'unknown':
    default:
      return {
        kind: 'recheck',
        label: 'Recheck the health sources',
        steps: [
          sourceIssue ? `Recheck the ${sourceIssue.source} source: ${sourceIssue.message}` : 'Recheck this integration.',
          'If it stays Unknown, confirm the runtime plugin status source is reachable for this account.',
          'Do not treat missing data as Available or live verified.',
        ],
      };
  }
}

function catalogState(entry, implementation) {
  if (implementation.kind === 'not-implemented') {
    return { state: 'unavailable', reason: 'not_implemented', summary: 'Unavailable — this integration is explicitly not implemented.' };
  }
  const v = isRecord(entry.verification) ? entry.verification : null;
  const vs = v ? lowerText(v.state) : '';
  if (!v || !vs) {
    return { state: 'unknown', reason: 'verification_missing', summary: 'Unknown — no catalog verification state and no usable runtime evidence were supplied.' };
  }
  if (vs === 'configuration-required') {
    return { state: 'configuration-required', reason: 'catalog_configuration_required', summary: 'Configuration Required — the catalog marks this integration configuration required and no runtime connection flow is reported for it.' };
  }
  if (vs === 'blocked' || vs === 'missing' || vs === 'implemented-simulated') {
    return { state: 'unavailable', reason: `catalog_${vs.replace(/-/g, '_')}`, summary: `Unavailable — the catalog snapshot marks this integration ${vs === 'implemented-simulated' ? 'simulated only' : vs}.` };
  }
  if (vs === 'live-verified') {
    return { state: 'unknown', reason: 'no_runtime_evidence', summary: 'Unknown — the catalog snapshot records earlier live verification, but no current runtime health record or connection exists for this account.' };
  }
  return { state: 'unknown', reason: 'verification_unknown', summary: 'Unknown — the catalog verification state could not be interpreted.' };
}

function liveVerificationFor(entry, liveSource, matched) {
  const v = isRecord(entry.verification) ? entry.verification : null;
  const catalogStateId = v ? cleanText(v.state, 60) : '';
  if (liveSource.status !== 'ok') {
    return {
      status: 'unknown',
      verified: false,
      label: 'Live verification unknown',
      detail: 'Live evidence receipts were not supplied or could not be read.',
      verifiedAt: null,
      receiptId: null,
      actionId: null,
      receiptCount: 0,
    };
  }
  if (matched && matched.length) {
    const primary = matched[0];
    return {
      status: 'verified',
      verified: true,
      label: `Live verified${primary.verifiedAt ? ` · ${primary.verifiedAt.slice(0, 10)}` : ''}`,
      detail: primary.evidence || 'An explicit live evidence receipt is recorded for this action.',
      verifiedAt: primary.verifiedAt,
      receiptId: primary.id,
      actionId: primary.actionId,
      receiptCount: matched.length,
    };
  }
  let label = 'Not live verified';
  if (catalogStateId === 'configuration-required') label = 'Not live verified — configuration required';
  else if (catalogStateId === 'implemented-simulated') label = 'Not live verified — simulated only';
  else if (catalogStateId === 'blocked') label = 'Not live verified — blocked';
  else if (catalogStateId === 'missing') label = 'Not live verified — missing';
  return {
    status: 'not-verified',
    verified: false,
    label,
    detail: 'No valid live evidence receipt exists for this integration. A connection, account identity, health probe or fixture never counts as live verification.',
    verifiedAt: null,
    receiptId: null,
    actionId: null,
    receiptCount: 0,
  };
}

function evaluateRow(entry, ctx) {
  const id = entry.id;
  const sources = ctx.sources;
  const healthRecord = sources.health.status === 'ok' ? sources.health.records[id] : undefined;
  const installedRecord = sources.installed.status === 'ok' ? sources.installed.records[id] : undefined;
  const connectionRecords = sources.connections.status === 'ok'
    ? (sources.connections.byProvider.get(id) ?? [])
    : [];
  const providerRecord = sources.connections.status === 'ok'
    ? (sources.connections.providers.get(id) ?? null)
    : null;
  const explicitImplementation = sources.implementation.status === 'ok'
    ? sources.implementation.records[id]
    : undefined;
  const opRecord = sources.operations.status === 'ok' ? sources.operations.records[id] : undefined;

  const implementation = resolveImplementation(
    entry,
    explicitImplementation,
    isRecord(healthRecord) ? healthRecord : null,
    connectionRecords,
    providerRecord,
  );
  const explicitNonUnknown = implementation.evidence === 'explicit' && implementation.kind !== 'unknown';
  let isLocal;
  if (explicitNonUnknown) isLocal = implementation.kind === 'local-adapter';
  else if (isRecord(healthRecord)) isLocal = true;
  else if (providerRecord || connectionRecords.length) isLocal = false;
  else isLocal = allAuthNone(entry);

  const installed = {
    installed: firstBoolean(
      healthRecord && healthRecord.installed,
      installedRecord && installedRecord.installed,
      installedRecord !== undefined ? true : null,
    ),
    enabled: firstBoolean(
      healthRecord && healthRecord.enabled,
      installedRecord && installedRecord.enabled,
    ),
  };

  const health = healthFacts(healthRecord);
  const chosenConnection = isLocal ? null : chooseConnection(connectionRecords);
  const scopes = scopeFacts(entry, chosenConnection, providerRecord);
  // ONE canonical derivation for the chosen connection's credential state.
  // `ctx.nowMs` is null when the caller gave no explicit time; the canonical
  // contract then returns Unknown for any expiry rather than reading a clock.
  const derivedConnection = chosenConnection
    ? derivePluginConnectionState(chosenConnection, { now: ctx.nowMs })
    : null;
  let state = 'unknown';
  let reason = 'unknown';
  let summary = 'Unknown — no usable health, connection or catalog evidence was supplied for this integration.';
  let sourceIssue = null;
  let availableKind = null;

  if (isLocal) {
    if (sources.health.status === 'error') {
      reason = 'health_source_error';
      summary = 'Unknown — the local adapter health source could not be read; missing data is never shown as Available.';
      sourceIssue = { source: 'health', message: sources.health.error };
    } else if (sources.health.status === 'missing') {
      reason = 'health_source_missing';
      summary = 'Unknown — no local adapter health source was supplied; missing data is never shown as Available.';
      sourceIssue = { source: 'health', message: 'The health source was not supplied.' };
    } else if (healthRecord === undefined) {
      reason = 'health_record_missing';
      summary = 'Unknown — the health source returned no adapter record for this integration.';
      sourceIssue = { source: 'health', message: 'No health record was returned for this integration.' };
    } else if (!isRecord(healthRecord)) {
      reason = 'health_record_invalid';
      summary = 'Unknown — the adapter health record for this integration was malformed.';
      sourceIssue = { source: 'health', message: 'The adapter health record was malformed.' };
    } else if (!health.present) {
      reason = 'health_result_missing';
      summary = 'Unknown — the adapter record has no usable health result.';
      sourceIssue = { source: 'health', message: 'The adapter health result was missing.' };
    } else if (health.ok === null) {
      reason = 'health_result_invalid';
      summary = 'Unknown — the adapter health result did not contain a boolean ok flag.';
      sourceIssue = { source: 'health', message: 'The adapter health result was invalid.' };
    } else if (health.ok === false) {
      let code = health.code;
      let hint = health.stateHint || '';
      // A health probe that failed did return a definite result. Configuration
      // questions and auth failures have canonical states; other failures mean
      // the adapter is not usable right now.
      if (code === 'configuration_required' || code === 'not_configured' || code === 'missing_configuration' || hint === 'configuration-required') {
        state = 'configuration-required';
        reason = 'local_configuration_required';
        summary = `Configuration Required — ${safeText(health.message, 220) || 'the local adapter reports missing configuration.'}`;
      } else if (code && RECONNECT_ERROR_CODES.has(code)) {
        state = 'expired';
        reason = `credential_${code}`;
        summary = `Authentication Expired — ${safeText(health.message, 220) || 'the local adapter requires renewed authorization.'}`;
      } else if (code === 'missing_tool' || code === 'missing_dependency' || code === 'not_found' || code === 'not_installed' || hint === 'missing-dependency' || hint === 'missing' || hint === 'blocked' || hint === 'unavailable') {
        state = 'unavailable';
        reason = code ? `health_${code}` : 'health_unavailable';
        summary = `Unavailable — ${safeText(health.message, 220) || 'a required local dependency is unavailable.'}`;
      } else {
        state = 'unavailable';
        reason = code ? `health_${code}` : 'health_check_failed';
        summary = `Unavailable — ${safeText(health.message, 220) || 'the local health check failed.'}`;
      }
    } else {
      // health.ok === true
      let enabled = installed.enabled;
      if (enabled === null && installed.installed === false) enabled = false;
      if (enabled === true) {
        state = 'enabled';
        reason = 'local_enabled_and_healthy';
        summary = 'Enabled — the local adapter is installed, enabled and its health check passed.';
      } else if (enabled === false) {
        state = 'available';
        reason = installed.installed === false ? 'local_ready_to_install' : 'local_ready_to_enable';
        summary = 'Available — the local adapter is healthy but not enabled yet.';
        availableKind = 'local';
      } else {
        state = 'unknown';
        reason = 'enabled_state_missing';
        summary = 'Unknown — the local adapter is healthy, but its enabled state was not reported.';
        if (sources.installed.status === 'error') {
          sourceIssue = { source: 'installed', message: sources.installed.error };
        } else if (sources.installed.status === 'missing') {
          sourceIssue = { source: 'installed', message: 'The enabled state was absent from the health record and no installed registry source was supplied.' };
        } else {
          sourceIssue = { source: 'installed', message: 'The enabled state was missing from both the health record and the installed registry.' };
        }
      }
    }
  } else {
    const connectionDependent = implementation.kind === 'oauth-flow'
      || (implementation.evidence !== 'explicit' && hasOAuthCapability(entry));

    if (sources.connections.status === 'error') {
      if (connectionDependent) {
        reason = 'connections_source_error';
        summary = 'Unknown — the connection source could not be read, so this integration\'s account state cannot be determined.';
        sourceIssue = { source: 'connections', message: sources.connections.error };
      } else {
        const fallback = catalogState(entry, implementation);
        state = fallback.state; reason = fallback.reason; summary = fallback.summary;
      }
    } else if (sources.connections.status === 'missing') {
      if (connectionDependent) {
        reason = 'connections_source_missing';
        summary = 'Unknown — no connection source was supplied, so this integration\'s account state cannot be determined.';
        sourceIssue = { source: 'connections', message: 'The connections source was not supplied.' };
      } else {
        const fallback = catalogState(entry, implementation);
        state = fallback.state; reason = fallback.reason; summary = fallback.summary;
      }
    } else if (chosenConnection) {
      // Map the canonical nine-state credential result onto the pluginHealth
      // row vocabulary. pluginHealth keeps its own catalog/receipt states; the
      // canonical revoked and reauth_required states share the honest
      // Authentication Expired class and can never reach Verified.
      const connectionState = derivedConnection.state;
      if (connectionState === 'available' && derivedConnection.reason === 'identity_not_verified') {
        state = 'connected';
        reason = derivedConnection.reason;
        summary = 'Connected — an account record exists, but identity verification was not confirmed.';
      } else if (connectionState === 'available') {
        state = 'available';
        reason = derivedConnection.reason;
        summary = derivedConnection.detail;
        availableKind = 'oauth';
      } else if (connectionState === 'verified') {
        state = 'verified';
        reason = derivedConnection.reason;
        summary = derivedConnection.detail;
      } else if (connectionState === 'limited') {
        state = 'limited';
        reason = derivedConnection.reason;
        summary = derivedConnection.detail;
      } else if (connectionState === 'expired' || connectionState === 'revoked'
        || connectionState === 'reauth_required') {
        state = 'expired';
        reason = derivedConnection.reason;
        summary = derivedConnection.detail;
      } else if (connectionState === 'config_required') {
        state = 'configuration-required';
        reason = derivedConnection.reason;
        summary = derivedConnection.detail;
      } else if (connectionState === 'unavailable') {
        state = 'unavailable';
        reason = derivedConnection.reason;
        summary = derivedConnection.detail;
      } else {
        // Unknown (missing/invalid/unanchored/unchecked expiry, missing or
        // unrecognized status): never fall back to Verified/Available.
        state = 'unknown';
        reason = derivedConnection.reason;
        summary = derivedConnection.detail;
        sourceIssue = connectionUnknownIssue(derivedConnection);
      }
    } else if (providerRecord) {
      if (providerRecord.configured === true) {
        state = 'available';
        reason = 'oauth_flow_configured';
        summary = 'Available — an OAuth connection flow is configured for this provider, but no account is connected yet.';
        availableKind = 'oauth';
      } else if (providerRecord.configured === false) {
        state = 'configuration-required';
        reason = 'provider_not_configured';
        summary = 'Configuration Required — this provider has a connection flow, but it is not configured in this runtime.';
      } else {
        state = 'unknown';
        reason = 'provider_configuration_unknown';
        summary = 'Unknown — the provider flow was reported without a valid configured flag.';
        sourceIssue = { source: 'connections', message: 'The provider configured flag was missing or invalid.' };
      }
    } else if (implementation.kind === 'oauth-flow') {
      state = 'configuration-required';
      reason = 'oauth_flow_not_configured';
      summary = 'Configuration Required — this integration uses an OAuth connection flow that is not reported as configured in this runtime.';
    } else {
      const fallback = catalogState(entry, implementation);
      state = fallback.state;
      reason = fallback.reason;
      summary = fallback.summary;
    }
  }

  const missingScopes = scopes ? scopes.missing : [];
  const remedy = remedyFor(state, {
    availableKind,
    sourceIssue,
    health,
    missingScopes,
    missingCount: missingScopes.length,
    entry,
  });

  const chosen = isLocal ? null : chooseConnection(connectionRecords);
  const cf = chosen ? connectionStatusFacts(chosen) : null;
  const credential = chosen && derivedConnection ? {
    state: cf.credentialState || null,
    expiresAt: derivedConnection.expiresAt,
    expired: Boolean(derivedConnection.expiryStatus === 'expired'
      || derivedConnection.state === 'expired'
      || derivedConnection.state === 'revoked'
      || derivedConnection.state === 'reauth_required'),
    revoked: derivedConnection.revoked,
    needsReconnect: derivedConnection.state === 'reauth_required',
  } : null;

  const catalogVerificationRaw = isRecord(entry.verification) ? entry.verification : null;
  const catalogVerification = catalogVerificationRaw ? {
    state: cleanText(catalogVerificationRaw.state, 60) || null,
    label: cleanText(catalogVerificationRaw.label, 140) || null,
    asOf: isoFrom(catalogVerificationRaw.asOf) || cleanText(catalogVerificationRaw.asOf, 40) || null,
  } : null;

  const scopedActions = buildScopedActions(entry);
  const primaryId = typeof entry.primaryAction === 'string' ? entry.primaryAction : null;
  const primaryAction = scopedActions.find((action) => action.id === primaryId) ?? scopedActions[0] ?? null;
  const matchedReceipts = ctx.matchReceiptsFor(id);

  return {
    id,
    catalogId: cleanText(entry.catalogId, 8) || null,
    name: cleanText(entry.name ?? id, 180),
    group: cleanText(entry.group, 80) || null,
    groupLabel: cleanText(entry.groupLabel, 120) || null,
    wave: pluginHealthWave(id),
    state,
    stateLabel: PLUGIN_HEALTH_STATE_LABELS[state],
    reason,
    summary,
    remedy,
    implementation,
    liveVerification: liveVerificationFor(entry, sources.liveEvidence, matchedReceipts),
    catalogVerification,
    accessLevel: cleanText(entry.accessLevel, 60) || null,
    risk: cleanText(entry.risk, 30) || 'unknown',
    riskNote: cleanText(entry.riskNote, 260) || null,
    cost: cleanText(entry.cost, 60) || 'unknown',
    costNote: cleanText(entry.costNote, 320) || null,
    scopedActions,
    primaryAction,
    account: buildAccount(chosen),
    connectionCount: sources.connections.status === 'ok' ? (connectionRecords.length) : null,
    scopes,
    credential,
    connectionState: derivedConnection,
    installed,
    health: buildHealth(health),
    lastSuccess: buildLastSuccess(opRecord),
    latestFailure: buildLatestFailure(opRecord, health, healthRecord && healthRecord.checkedAt),
    lastCheck: buildLastCheck(healthRecord, health, opRecord),
    sourceIssue,
  };
}

// ---------------------------------------------------------------------------
// Public evaluator
// ---------------------------------------------------------------------------

/**
 * Evaluate the full plugin catalog into a deterministic, JSON-safe health
 * report. Pure: same input -> byte-identical output; no clock, I/O or mutation.
 */
export function evaluatePluginHealth(input = {}) {
  if (!isRecord(input)) throw new TypeError('evaluatePluginHealth requires an input object');
  if (!Array.isArray(input.catalog)) throw new TypeError('evaluatePluginHealth requires input.catalog to be an array');

  let nowMs = null;
  let asOf = null;
  if (input.now !== undefined && input.now !== null) {
    nowMs = epochMs(input.now);
    if (nowMs === null) throw new TypeError('input.now must be a valid date/time, epoch milliseconds or Date');
    asOf = new Date(nowMs).toISOString();
  }

  const catalog = input.catalog.filter((entry) => isRecord(entry) && typeof entry.id === 'string' && entry.id);
  const invalidCatalogEntries = input.catalog.length - catalog.length;
  const catalogById = new Map();
  for (const entry of catalog) catalogById.set(entry.id, entry);

  const sources = buildSources(input);
  const live = collectLiveEvidence(sources.liveEvidence, catalogById);

  const acceptedByIntegration = new Map();
  for (const receipt of live.accepted) {
    const bucket = acceptedByIntegration.get(receipt.integrationId);
    if (bucket) bucket.push(receipt);
    else acceptedByIntegration.set(receipt.integrationId, [receipt]);
  }
  for (const bucket of acceptedByIntegration.values()) {
    bucket.sort((a, b) => (b.verifiedMs - a.verifiedMs)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      || (a.actionId < b.actionId ? -1 : a.actionId > b.actionId ? 1 : 0));
  }

  const ctx = {
    sources,
    nowMs,
    matchReceiptsFor: (id) => acceptedByIntegration.get(id) ?? null,
  };

  const rows = catalog.map((entry) => {
    try {
      return evaluateRow(entry, ctx);
    } catch (error) {
      // A single malformed row must never hide the other rows.
      return {
        id: entry.id,
        catalogId: cleanText(entry.catalogId, 8) || null,
        name: cleanText(entry.name ?? entry.id, 180),
        group: cleanText(entry.group, 80) || null,
        groupLabel: cleanText(entry.groupLabel, 120) || null,
        wave: pluginHealthWave(entry.id),
        state: 'unknown',
        stateLabel: PLUGIN_HEALTH_STATE_LABELS.unknown,
        reason: 'row_evaluation_failed',
        summary: 'Unknown — this row\'s records could not be evaluated; other integrations are unaffected.',
        remedy: {
          kind: 'recheck',
          label: 'Recheck the health sources',
          steps: [
            'Recheck this integration.',
            'If it stays Unknown, confirm the runtime plugin status source is reachable for this account.',
            'Do not treat missing data as Available or live verified.',
          ],
        },
        implementation: { kind: 'unknown', label: PLUGIN_HEALTH_IMPLEMENTATION_KINDS.unknown, detail: 'Implementation could not be determined.', runtimeWired: null, evidence: 'none' },
        liveVerification: { status: 'unknown', verified: false, label: 'Live verification unknown', detail: 'Row evaluation failed.', verifiedAt: null, receiptId: null, actionId: null, receiptCount: 0 },
        catalogVerification: null,
        accessLevel: null,
        risk: 'unknown',
        riskNote: null,
        cost: 'unknown',
        costNote: null,
        scopedActions: [],
        primaryAction: null,
        account: null,
        connectionCount: null,
        scopes: null,
        credential: null,
        connectionState: null,
        installed: { installed: null, enabled: null },
        health: null,
        lastSuccess: null,
        latestFailure: null,
        lastCheck: null,
        sourceIssue: { source: 'row', message: errorTextOf(error, 'The row could not be evaluated.') },
      };
    }
  });

  const stateCounts = Object.fromEntries(PLUGIN_HEALTH_STATE_IDS.map((id) => [id, 0]));
  const implementationCounts = Object.fromEntries(Object.keys(PLUGIN_HEALTH_IMPLEMENTATION_KINDS).map((kind) => [kind, 0]));
  const waveCounts = [0, 0, 0, 0];
  const countsByWave = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const liveVerifiedIds = [];
  const seenLiveIds = new Set();
  for (const row of rows) {
    stateCounts[row.state] = (stateCounts[row.state] ?? 0) + 1;
    implementationCounts[row.implementation.kind] = (implementationCounts[row.implementation.kind] ?? 0) + 1;
    countsByWave[row.wave] = (countsByWave[row.wave] ?? 0) + 1;
    if (row.liveVerification.verified && !seenLiveIds.has(row.id)) {
      seenLiveIds.add(row.id);
      liveVerifiedIds.push(row.id);
    }
  }
  waveCounts[0] = countsByWave[1];
  waveCounts[1] = countsByWave[2];
  waveCounts[2] = countsByWave[3];
  waveCounts[3] = countsByWave[4];

  const summary = {
    total: rows.length,
    invalidCatalogEntries,
    stateCounts,
    implementationCounts,
    waveCounts,
    liveVerifiedCount: liveVerifiedIds.length,
    liveVerifiedTotal: rows.length,
    liveVerifiedIds,
    liveVerifiedLabel: `${liveVerifiedIds.length}/${rows.length} live verified`,
    acceptedLiveReceipts: live.accepted.length,
    rejectedLiveReceipts: live.rejected,
  };

  const publicSources = PLUGIN_HEALTH_SOURCE_IDS.map((id) => ({
    source: id,
    status: sources[id].status,
    error: sources[id].status === 'error' ? sources[id].error : null,
  }));

  return {
    schemaVersion: PLUGIN_HEALTH_SCHEMA_VERSION,
    kind: PLUGIN_HEALTH_KIND,
    asOf,
    catalogCount: catalog.length,
    rows,
    summary,
    sources: publicSources,
  };
}
