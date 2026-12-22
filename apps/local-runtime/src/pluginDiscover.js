// Shall Control Center — V6.5 §5/6 Plugins → Discover UI module + composer Tools picker.
//
// Pure ESM, browser-safe: no imports, no Node built-ins, no DOM access at import
// time, no network, no storage, no timers. Every renderer returns an HTML string
// built only from the caller-supplied catalog + adapter data; the host owns the
// DOM, event listeners, API calls and persistence.
//
// Design rules
// ---------------------------------------------------------------------------
// * The catalog snapshot, adapter runtime records and discovered tool list are
//   PARAMETERS. Nothing about provider availability is hard-coded here: status
//   is derived from the supplied catalog verification snapshot and/or the
//   supplied adapter runtime record / healthCheck envelope only.
// * No raw SVG, remote icon URL or arbitrary HTML is accepted. A catalog entry
//   may carry its bundled local icon URL (/plugin-icons/<id>.svg); that exact
//   URL is used only when icon.bundled === true and it names the same entry.
//   The slot renders a local <img> load probe + a currentColor CSS-mask glyph
//   and an escaped letter fallback for missing/failed artwork. Every string is
//   escaped and anything that is not a same-entry local URL is ignored.
// * Theme-safe CSS uses only currentColor / inherit / translucent grey tokens.
// * All interactive controls are native buttons/inputs with visible labels,
//   ARIA state and keyboard handlers exported as pure helpers.
//
// Adapter runtime record shape (per plugin id, caller supplied):
//   {
//     enabled?: boolean, installed?: boolean,
//     health?: { ok: true, data: {...} } | { ok: false, error: { code, message, remedy, details } },
//     checkedAt?: string, credential?: 'present' | 'missing',
//     connectedAs?: string, limitations?: string[], limited?: boolean,
//     blockedActionIds?: string[], canDisconnect?: boolean,
//     lastOperation?: { status, title, actionId, summary, at, remedy },
//     state?: <one of PLUGIN_UI_STATE_DEFS ids>, detail?: string, remedy?: string, source?: string
//   }
// `adapters` may be: the records map, an array of records, or a bundle
// `{ records: Map|object|array, tools: [...] }`. `tools` is the list returned by
// the adapter registry's discoverTools() for ENABLED adapters (or equivalent).

export const PLUGIN_DISCOVER_VERSION = '65.1';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Canonical UI states. `tone` maps to a purely typographic/border CSS variant
 * (no fixed colours); `detail` is the honest fallback explanation.
 */
export const PLUGIN_UI_STATE_DEFS = Object.freeze({
  ready: Object.freeze({
    label: 'Ready · No sign-in required',
    tone: 'success',
    detail: 'Ready to use without an account sign-in.',
  }),
  connected: Object.freeze({
    label: 'Connected',
    tone: 'success',
    detail: 'A health check succeeded for the selected account or context.',
  }),
  limited: Object.freeze({
    label: 'Connected · Limited',
    tone: 'warning',
    detail: 'Connected, but some capabilities are limited. Review the reported limitations.',
  }),
  'configuration-required': Object.freeze({
    label: 'Configuration required',
    tone: 'warning',
    detail: 'Additional configuration is required before this plugin can run.',
  }),
  'missing-dependency': Object.freeze({
    label: 'Missing dependency',
    tone: 'warning',
    detail: 'A required executable, module or context is missing.',
  }),
  'no-credential': Object.freeze({
    label: 'No credential',
    tone: 'warning',
    detail: 'No credential is stored for this plugin yet.',
  }),
  disabled: Object.freeze({
    label: 'Disabled',
    tone: 'neutral',
    detail: 'This plugin is disabled.',
  }),
  'not-enabled': Object.freeze({
    label: 'Not enabled',
    tone: 'neutral',
    detail: 'This plugin is not enabled yet.',
  }),
  blocked: Object.freeze({
    label: 'Blocked',
    tone: 'danger',
    detail: 'This plugin is currently blocked.',
  }),
  error: Object.freeze({
    label: 'Connection error',
    tone: 'danger',
    detail: 'The last health check failed.',
  }),
  'simulated-only': Object.freeze({
    label: 'Simulated only — not a working integration',
    tone: 'danger',
    detail: 'Only simulated responses exist for this entry; it is not live verified.',
  }),
  unknown: Object.freeze({
    label: 'Not checked',
    tone: 'neutral',
    detail: 'No runtime health check has been reported and no verification snapshot exists.',
  }),
});

export const PLUGIN_UI_STATE_IDS = Object.freeze(Object.keys(PLUGIN_UI_STATE_DEFS));
export const DISCOVER_VIEWS = Object.freeze(['all', 'favorites', 'recents']);
export const DISCOVER_LAYOUTS = Object.freeze(['list', 'grid']);
export const DISCOVER_DEFAULT_MAX_RECENTS = 8;

/** Stable element ids used by the rendered markup (for host event wiring). */
export const DISCOVER_IDS = Object.freeze({
  root: 'shall-pd',
  search: 'shall-pd-search',
  count: 'shall-pd-count',
  results: 'shall-pd-results',
  detail: 'shall-pd-detail',
  toolsRoot: 'shall-pd-tools',
  toolsTrigger: 'shall-pd-tools-trigger',
  toolsPanel: 'shall-pd-tools-panel',
  toolsSearch: 'shall-pd-tools-search',
  toolsCount: 'shall-pd-tools-count',
});

const VERIFICATION_LABELS = Object.freeze({
  'live-verified': 'Live verified',
  'implemented-simulated': 'Simulated only',
  'configuration-required': 'Configuration required',
  blocked: 'Blocked',
  missing: 'Missing',
});

const STATUS_LABELS = Object.freeze({
  ok: 'Succeeded',
  success: 'Succeeded',
  error: 'Failed',
  failed: 'Failed',
  running: 'Running',
  pending: 'Pending',
  cancelled: 'Cancelled',
});

const AUTH_CREDENTIAL_KINDS = Object.freeze(['oauth', 'token', 'app']);

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

/** Escape a value for HTML text and double/single-quoted attribute contexts. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function asString(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function stringList(value) {
  if (!Array.isArray(value)) return value == null || value === '' ? [] : [asString(value)].filter(Boolean);
  return value.filter((v) => v != null && v !== '').map((v) => asString(v));
}

function uniqueStrings(value) {
  const out = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || out.includes(trimmed)) continue;
    out.push(trimmed);
  }
  return out;
}

function lowerFirst(text) {
  const s = asString(text);
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function domToken(value) {
  const token = asString(value).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return token || 'item';
}

/** Only https URLs are rendered as links; everything else is dropped. */
export function safeHttpsUrl(value) {
  const raw = asString(value).trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Search: Latin typo tolerance + Arabic normalization
// Mirrors packages/shall-plugins/src/catalog.js `queryCatalog` scoring so the UI
// renders the same ranked matches from a caller-supplied catalog snapshot.
// ---------------------------------------------------------------------------

/** Normalize Latin + Arabic text: diacritics, hamza forms, ta marbuta, tatweel. */
export function normalizeDiscoverText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/\u0629/g, '\u0647') // ة → ه
    .replace(/\u0649/g, '\u064A') // ى → ي
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Optimal string alignment distance (Damerau–Levenshtein, adjacent swaps). */
export function discoverEditDistance(a, b) {
  const s = [...String(a)];
  const t = [...String(b)];
  const m = s.length;
  const n = t.length;
  if (!m) return n;
  if (!n) return m;
  const d = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

function searchTokens(value) {
  const norm = normalizeDiscoverText(value);
  return norm ? [...new Set(norm.split(' ').filter(Boolean))] : [];
}

function scoreToken(queryToken, targetToken) {
  if (queryToken === targetToken) return 1;
  if (targetToken.startsWith(queryToken) && queryToken.length >= 2) return 0.86;
  if (queryToken.length >= 3 && targetToken.includes(queryToken)) return 0.62;
  const len = [...queryToken].length;
  // Conservative typo budget: short tokens exact; 4–7 chars one edit; 8+ two.
  const maxDistance = len <= 3 ? 0 : len <= 7 ? 1 : 2;
  if (maxDistance === 0) return 0;
  const d = discoverEditDistance(queryToken, targetToken);
  if (d <= maxDistance && Math.abs(len - [...targetToken].length) <= 2) return Math.max(0.32, 0.92 - d * 0.22);
  return 0;
}

const MATCHED_FIELD_LABELS = Object.freeze(['name', 'shortName', 'id', 'aliases', 'keywords', 'capabilities', 'group', 'publisher', 'actions', 'description']);

function entrySearchFields(entry) {
  const actions = Array.isArray(entry.actions) ? entry.actions : [];
  return [
    [14, entry.name],
    [10, entry.shortName ?? entry.name],
    [9, entry.id],
    [8, (entry.aliases ?? []).join(' ')],
    [5, (entry.keywords ?? []).join(' ')],
    [5, (entry.capabilities ?? []).join(' ')],
    [4, entry.groupLabel ?? entry.group ?? ''],
    [4, entry.publisher ?? ''],
    [2.5, actions.map((a) => `${a.title ?? ''} ${a.description ?? ''}`).join(' ')],
    [1.5, entry.description ?? ''],
  ].map(([weight, text]) => ({ weight, tokens: searchTokens(text) }));
}

const SEARCH_INDEX_CACHE = new WeakMap();

function searchIndexFor(entry) {
  let idx = SEARCH_INDEX_CACHE.get(entry);
  if (idx) return idx;
  const fields = entrySearchFields(entry);
  const phrase = searchTokens(`${entry.name ?? ''} ${entry.shortName ?? ''} ${(entry.aliases ?? []).join(' ')} ${(entry.keywords ?? []).join(' ')}`).join(' ');
  idx = {
    fields,
    phrase,
    nameNorm: normalizeDiscoverText(entry.name),
    aliasesNorm: (entry.aliases ?? []).map(normalizeDiscoverText),
  };
  SEARCH_INDEX_CACHE.set(entry, idx);
  return idx;
}

/** Score one entry against a query. Returns null unless every query token matches. */
export function scorePluginEntry(entry, query) {
  const queryNorm = normalizeDiscoverText(query);
  const queryTokens = searchTokens(query);
  if (!entry || typeof entry !== 'object') return null;
  if (queryTokens.length === 0) return { score: 0, matched: [] };
  const idx = searchIndexFor(entry);
  let total = 0;
  let matchedTokens = 0;
  const matchedFields = new Set();
  for (const qt of queryTokens) {
    let best = 0;
    let bestField = -1;
    for (let fi = 0; fi < idx.fields.length; fi++) {
      for (const tt of idx.fields[fi].tokens) {
        const s = scoreToken(qt, tt) * idx.fields[fi].weight;
        if (s > best) { best = s; bestField = fi; }
      }
    }
    if (best > 0) {
      matchedTokens++;
      total += best;
      if (bestField >= 0) matchedFields.add(MATCHED_FIELD_LABELS[bestField]);
    }
  }
  if (matchedTokens === 0 || matchedTokens < queryTokens.length) return null;
  if (queryNorm && idx.nameNorm === queryNorm) total += 60;
  else if (queryNorm && idx.nameNorm.startsWith(queryNorm)) total += 25;
  if (queryNorm && idx.aliasesNorm.includes(queryNorm)) total += 20;
  if (queryNorm.includes(' ') && idx.phrase.includes(queryNorm)) total += 18;
  return { score: Math.round((total / Math.max(1, queryTokens.length)) * 100) / 100, matched: [...matchedFields] };
}

/**
 * Rank entries for a query. Empty query keeps the supplied order. Results are
 * `{ entry, score, matched }` sorted by score then catalogId (same as catalog).
 */
export function matchPluginEntries(entries, query) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object' && typeof e.id === 'string') : [];
  const trimmed = asString(query).trim();
  const scored = [];
  for (const entry of list) {
    const hit = scorePluginEntry(entry, trimmed);
    if (hit) scored.push({ entry, score: hit.score, matched: hit.matched });
  }
  if (searchTokens(trimmed).length) {
    scored.sort((a, b) => b.score - a.score || asString(a.entry.catalogId).localeCompare(asString(b.entry.catalogId)));
  }
  return scored;
}

/** Convenience: ranked entries without the score wrapper. */
export function searchPluginEntries(entries, query) {
  return matchPluginEntries(entries, query).map((h) => h.entry);
}

// ---------------------------------------------------------------------------
// Input normalization (catalog + adapter records)
// ---------------------------------------------------------------------------

/** Accept the catalog snapshot object, the catalog module namespace, or an entry array. */
export function normalizeDiscoverCatalog(catalog) {
  if (!catalog || typeof catalog !== 'object') return null;
  let entries;
  let groups;
  if (Array.isArray(catalog)) {
    entries = catalog;
    groups = null;
  } else {
    entries = catalog.entries ?? catalog.CATALOG_ENTRIES ?? null;
    groups = catalog.groups ?? catalog.CATALOG_GROUPS ?? null;
  }
  if (!Array.isArray(entries)) return null;
  const cleanEntries = entries.filter((e) => e && typeof e === 'object' && typeof e.id === 'string');
  let cleanGroups;
  if (Array.isArray(groups) && groups.length) {
    cleanGroups = groups
      .filter((g) => g && typeof g === 'object' && typeof g.id === 'string')
      .map((g) => ({ id: g.id, label: asString(g.label ?? g.id), description: asString(g.description ?? '') }));
  } else {
    const seen = new Map();
    for (const e of cleanEntries) {
      const gid = asString(e.group ?? '');
      if (!gid || seen.has(gid)) continue;
      seen.set(gid, { id: gid, label: asString(e.groupLabel ?? gid), description: '' });
    }
    cleanGroups = [...seen.values()];
  }
  return {
    entries: cleanEntries,
    groups: cleanGroups,
    asOf: catalog.asOf ?? catalog.CATALOG_AS_OF ?? null,
    version: catalog.catalogVersion ?? catalog.CATALOG_VERSION ?? null,
    iconPack: catalog.iconPack ?? catalog.ICON_PACK ?? null,
  };
}

function recordMapFrom(value, map) {
  if (!value) return;
  if (value instanceof Map) {
    for (const [id, record] of value) {
      if (record && typeof record === 'object') map.set(asString(record.id ?? id), record);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const record of value) {
      if (record && typeof record === 'object') {
        const id = asString(record.id ?? record.adapterId ?? record.pluginId);
        if (id) map.set(id, record);
      }
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [id, record] of Object.entries(value)) {
      if (record && typeof record === 'object' && !Array.isArray(record)) map.set(asString(record.id ?? id), record);
    }
  }
}

/**
 * Normalize the adapter data parameter to `{ records: Map, tools: array|null }`.
 * Accepts a records map/array, or a bundle `{ records, tools }`.
 */
export function normalizeAdapterRecords(adapters) {
  const records = new Map();
  let tools = null;
  if (!adapters || typeof adapters !== 'object') return { records, tools };
  if (Array.isArray(adapters) || adapters instanceof Map) {
    recordMapFrom(adapters, records);
    return { records, tools };
  }
  const looksLikeBundle = Array.isArray(adapters.tools) || adapters.records !== undefined || adapters.recordsByPluginId !== undefined || adapters.byId !== undefined || Array.isArray(adapters.adapters);
  if (!looksLikeBundle) {
    recordMapFrom(adapters, records);
    return { records, tools };
  }
  recordMapFrom(adapters.records ?? adapters.recordsByPluginId ?? adapters.byId ?? adapters.adapters, records);
  if (Array.isArray(adapters.tools)) tools = adapters.tools;
  return { records, tools };
}

function authSummary(entry) {
  const methods = Array.isArray(entry?.authMethods) ? entry.authMethods.filter((m) => m && typeof m === 'object') : [];
  const kinds = [...new Set(methods.map((m) => asString(m.kind)).filter(Boolean))];
  const hasAuthInfo = methods.length > 0;
  const hasNone = kinds.includes('none');
  const needsSignIn = hasAuthInfo ? kinds.some((k) => k !== 'none') : false;
  const credentialOnly = hasAuthInfo && !hasNone && kinds.length > 0 && kinds.every((k) => AUTH_CREDENTIAL_KINDS.includes(k));
  return { methods, kinds, hasAuthInfo, hasNone, needsSignIn, credentialOnly };
}

function makeUiState(id, extra = {}) {
  const key = PLUGIN_UI_STATE_DEFS[id] ? id : 'unknown';
  const def = PLUGIN_UI_STATE_DEFS[key];
  return {
    id: key,
    label: def.label,
    tone: def.tone,
    detail: typeof extra.detail === 'string' && extra.detail ? extra.detail : def.detail,
    remedy: typeof extra.remedy === 'string' && extra.remedy ? extra.remedy : null,
    source: extra.source ?? 'catalog-snapshot',
    asOf: extra.asOf ?? null,
    checkedAt: extra.checkedAt ?? null,
    liveVerified: extra.liveVerified === true,
  };
}

function healthDetail(health) {
  const data = health && health.data && typeof health.data === 'object' ? health.data : {};
  const candidates = [data.account, data.username, data.login, data.email, data.name, data.accountName];
  const account = candidates.find((v) => typeof v === 'string' && v.trim());
  if (account) return `Connected as ${account}`;
  if (typeof data.version === 'string' && data.version) return data.version;
  if (typeof data.runtime === 'string' && data.runtime) return data.runtime;
  return 'Health check succeeded.';
}

/**
 * Derive the UI state for one catalog entry from the supplied runtime record
 * and/or the catalog verification snapshot. Never invents availability: with no
 * runtime data the result is explicitly sourced from the snapshot.
 */
export function derivePluginState(entry, runtime = null) {
  if (!entry || typeof entry !== 'object') return makeUiState('unknown', { source: 'none' });
  const record = runtime && typeof runtime === 'object' ? runtime : null;
  const auth = authSummary(entry);
  const ver = entry.verification && typeof entry.verification === 'object' ? entry.verification : {};
  const asOf = ver.asOf ?? null;

  if (record && typeof record.state === 'string' && PLUGIN_UI_STATE_DEFS[record.state]) {
    return makeUiState(record.state, {
      detail: record.detail,
      remedy: record.remedy,
      source: record.source ?? 'adapter-record',
      asOf: record.asOf ?? record.checkedAt ?? null,
      checkedAt: record.checkedAt ?? null,
      liveVerified: record.liveVerified === true,
    });
  }

  const health = record && record.health && typeof record.health === 'object' ? record.health : null;
  if (health) {
    const checkedAt = record.checkedAt ?? null;
    if (health.ok === true) {
      const limitations = stringList(record.limitations);
      const dataLimitations = stringList(health.data?.limitations);
      const limited = record.limited === true || limitations.length > 0 || dataLimitations.length > 0;
      let stateId;
      if (limited) stateId = 'limited';
      else if (auth.hasAuthInfo && auth.hasNone && !auth.needsSignIn) stateId = 'ready';
      else if (!auth.hasAuthInfo) stateId = 'connected';
      else stateId = 'connected';
      const limitedNote = limited
        ? ` Limited: ${[...limitations, ...dataLimitations][0]}`
        : '';
      return makeUiState(stateId, {
        detail: `${healthDetail(health)}${limitedNote}`,
        source: 'adapter-health',
        asOf: checkedAt,
        checkedAt,
        liveVerified: true,
      });
    }
    if (health.ok === false) {
      const err = health.error && typeof health.error === 'object' ? health.error : {};
      const code = asString(err.code).toLowerCase();
      let stateId;
      if (code === 'configuration_required') {
        stateId = record.credential === 'missing' || (record.credential == null && auth.credentialOnly)
          ? 'no-credential'
          : 'configuration-required';
      } else if (code === 'missing_tool' || code === 'missing_dependency') {
        stateId = 'missing-dependency';
      } else if (code === 'unauthorized') {
        stateId = 'no-credential';
      } else if (code === 'forbidden') {
        stateId = 'limited';
      } else if (code === 'disabled') {
        stateId = 'disabled';
      } else if (code === 'policy_denied' || code === 'blocked') {
        stateId = 'blocked';
      } else {
        stateId = 'error';
      }
      const detail = typeof err.message === 'string' && err.message
        ? err.message
        : `Health check failed (${code || 'adapter_error'}).`;
      return makeUiState(stateId, {
        detail,
        remedy: typeof err.remedy === 'string' ? err.remedy : null,
        source: 'adapter-health',
        asOf: checkedAt,
        checkedAt,
      });
    }
  }

  if (record) {
    if (record.enabled === false) {
      return makeUiState(record.installed === true ? 'disabled' : 'not-enabled', {
        source: 'adapter-record',
        asOf: record.checkedAt ?? null,
        checkedAt: record.checkedAt ?? null,
      });
    }
    if (record.credential === 'missing') {
      return makeUiState('no-credential', { source: 'adapter-record', asOf: record.checkedAt ?? null, checkedAt: record.checkedAt ?? null });
    }
    if (record.installed === false || record.available === false) {
      return makeUiState('not-enabled', { source: 'adapter-record', asOf: record.checkedAt ?? null, checkedAt: record.checkedAt ?? null });
    }
  }

  // No runtime result yet: fall back to the catalog verification snapshot.
  const vs = asString(ver.state);
  const snapshotPrefix = `Catalog snapshot (${asOf ?? 'undated'})`;
  if (vs === 'live-verified') {
    const stateId = auth.hasAuthInfo && auth.hasNone && !auth.needsSignIn ? 'ready' : 'connected';
    return makeUiState(stateId, {
      detail: `${snapshotPrefix}: ${asString(ver.label || VERIFICATION_LABELS[vs])}.`,
      source: 'catalog-snapshot',
      asOf,
      liveVerified: ver.liveVerified === true,
    });
  }
  if (vs === 'configuration-required') {
    return makeUiState('configuration-required', {
      detail: `${snapshotPrefix}: ${asString(ver.label || VERIFICATION_LABELS[vs])}.`,
      remedy: 'Review the requirements, then connect or configure this plugin and run its health check.',
      source: 'catalog-snapshot',
      asOf,
    });
  }
  if (vs === 'implemented-simulated') {
    return makeUiState('simulated-only', { detail: `${snapshotPrefix}: ${asString(ver.label || VERIFICATION_LABELS[vs])}.`, source: 'catalog-snapshot', asOf });
  }
  if (vs === 'blocked') {
    return makeUiState('blocked', { detail: `${snapshotPrefix}: ${asString(ver.label || VERIFICATION_LABELS[vs])}.`, source: 'catalog-snapshot', asOf });
  }
  if (vs === 'missing') {
    return makeUiState('missing-dependency', { detail: `${snapshotPrefix}: ${asString(ver.label || VERIFICATION_LABELS[vs])}.`, source: 'catalog-snapshot', asOf });
  }
  return makeUiState('unknown', { source: 'none' });
}

/** The card's primary call-to-action, derived from the state (never auto-invoked). */
export function primaryCtaFor(entry, uiState, record = null) {
  const actions = Array.isArray(entry?.actions) ? entry.actions : [];
  const actionId = entry?.primaryAction ?? actions[0]?.id ?? null;
  const action = actions.find((a) => a.id === actionId) ?? actions[0] ?? null;
  const actionTitle = action && typeof action.title === 'string' && action.title ? action.title : 'Open plugin';
  const stateId = uiState?.id ?? 'unknown';
  let intent = 'none';
  let label = 'Not available';
  let enabled = false;
  if (stateId === 'ready' || stateId === 'connected' || stateId === 'limited') {
    intent = 'invoke';
    label = actionTitle;
    enabled = true;
    if (record && Array.isArray(record.blockedActionIds) && actionId && record.blockedActionIds.map(String).includes(String(actionId))) {
      intent = 'blocked';
      label = 'Unavailable for this connection';
      enabled = false;
    }
  } else if (stateId === 'disabled' || stateId === 'not-enabled') {
    intent = 'enable';
    label = `Enable to ${lowerFirst(actionTitle)}`;
    enabled = true;
  } else if (stateId === 'configuration-required' || stateId === 'no-credential' || stateId === 'missing-dependency') {
    intent = 'setup';
    label = `Set up to ${lowerFirst(actionTitle)}`;
    enabled = true;
  } else if (stateId === 'blocked' || stateId === 'error') {
    intent = 'retry';
    label = 'Retry health check';
    enabled = true;
  } else if (stateId === 'unknown') {
    intent = 'check';
    label = 'Check status';
    enabled = true;
  }
  return {
    intent,
    label,
    enabled,
    actionId,
    actionTitle,
    ariaLabel: `${label}: ${asString(entry?.name ?? entry?.id ?? 'plugin')}`,
  };
}

function normalizeLastOperation(op) {
  if (!op || typeof op !== 'object') return null;
  const rawStatus = asString(op.status).toLowerCase();
  const status = rawStatus || 'recorded';
  const title = asString(op.title || op.actionId || 'Operation');
  return {
    status,
    statusLabel: STATUS_LABELS[status] ?? 'Recorded',
    title,
    actionId: op.actionId ?? null,
    summary: asString(op.summary ?? op.message ?? ''),
    at: op.at ?? op.timestamp ?? null,
    remedy: asString(op.remedy ?? op.error?.remedy ?? '') || null,
  };
}

/**
 * Merge a restrictions patch into the current value. Only slots present in the
 * patch change (an explicit null/empty value clears that slot); other slots
 * keep their current value. Accepts canonical objects and flat `*Id/*Name` keys.
 */
export function mergeToolRestrictions(current = {}, patch = {}) {
  const out = normalizeRestrictions(current);
  const src = patch && typeof patch === 'object' ? patch : {};
  for (const key of ['workspace', 'project', 'agent']) {
    const slotPresent = Object.prototype.hasOwnProperty.call(src, key);
    const flatPresent = ['Id', 'Name', 'Label'].some((suffix) => Object.prototype.hasOwnProperty.call(src, `${key}${suffix}`));
    if (!slotPresent && !flatPresent) continue;
    let value;
    if (slotPresent) {
      value = src[key];
    } else {
      const id = src[`${key}Id`];
      const label = src[`${key}Name`] ?? src[`${key}Label`];
      value = id != null || label != null ? { id: id ?? null, label: label ?? null } : null;
    }
    if (value == null || value === '' || (typeof value === 'object' && !Object.values(value).some((v) => v != null && v !== ''))) {
      out[key] = null;
      continue;
    }
    const normalized = normalizeRestrictions({ [key]: value })[key];
    out[key] = normalized;
  }
  return out;
}

/** Normalize workspace/project/agent restrictions to `{workspace,project,agent}` slots. */
export function normalizeRestrictions(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { workspace: null, project: null, agent: null };
  for (const key of ['workspace', 'project', 'agent']) {
    let raw = src[key];
    if (raw === undefined) {
      const id = src[`${key}Id`];
      const label = src[`${key}Name`] ?? src[`${key}Label`];
      raw = id != null || label != null ? { id: id ?? null, label: label ?? null } : null;
    }
    if (raw == null || raw === '') { out[key] = null; continue; }
    if (typeof raw === 'string') { out[key] = { id: raw, label: raw }; continue; }
    if (typeof raw === 'object') {
      const id = raw.id != null && raw.id !== '' ? asString(raw.id) : null;
      const label = raw.label != null && raw.label !== '' ? asString(raw.label) : null;
      out[key] = id || label ? { id: id ?? label, label: label ?? id } : null;
    }
  }
  return out;
}

/**
 * Human-readable restriction summary for the Tools picker:
 * `{ restrictions, parts:[{key,label,restricted,value}], restricted, text }`.
 */
export function summarizeToolRestrictions(input = {}) {
  const restrictions = normalizeRestrictions(input);
  const nouns = { workspace: 'workspace', project: 'project', agent: 'agent' };
  const labels = { workspace: 'Workspace', project: 'Project', agent: 'Agent' };
  const parts = ['workspace', 'project', 'agent'].map((key) => {
    const value = restrictions[key];
    const restricted = Boolean(value && (value.id || value.label));
    return {
      key,
      label: labels[key],
      restricted,
      value: restricted ? asString(value.label || value.id) : `Any ${nouns[key]}`,
    };
  });
  const restricted = parts.some((p) => p.restricted);
  const text = restricted
    ? `Restricted: ${parts.map((p) => `${p.label}: ${p.value}`).join(' · ')}.`
    : 'Applies to any workspace, any project and any agent.';
  return { restrictions, parts, restricted, text };
}

// ---------------------------------------------------------------------------
// Discover state + reducer (pure UI state, host persists favorites/recents)
// ---------------------------------------------------------------------------

export function createDiscoverState(initial = {}) {
  const src = initial && typeof initial === 'object' ? initial : {};
  const maxRecents = Number.isFinite(Number(src.maxRecents)) && Number(src.maxRecents) > 0
    ? Math.floor(Number(src.maxRecents))
    : DISCOVER_DEFAULT_MAX_RECENTS;
  const query = typeof src.query === 'string' ? src.query.slice(0, 200) : '';
  const group = typeof src.group === 'string' && src.group ? src.group : 'all';
  const view = DISCOVER_VIEWS.includes(src.view) ? src.view : 'all';
  const layout = DISCOVER_LAYOUTS.includes(src.layout) ? src.layout : 'list';
  const selectedId = typeof src.selectedId === 'string' && src.selectedId ? src.selectedId : null;
  return {
    query,
    group,
    view,
    layout,
    selectedId,
    favorites: uniqueStrings(src.favorites),
    recents: uniqueStrings(src.recents).slice(0, maxRecents),
    maxRecents,
  };
}

export function discoverReducer(state, action) {
  const s = createDiscoverState(state);
  if (!action || typeof action !== 'object') return s;
  switch (action.type) {
    case 'discover.setQuery':
      return { ...s, query: asString(action.query).slice(0, 200) };
    case 'discover.setGroup':
      return { ...s, group: typeof action.group === 'string' && action.group ? action.group : 'all' };
    case 'discover.setView':
      return { ...s, view: DISCOVER_VIEWS.includes(action.view) ? action.view : 'all' };
    case 'discover.setLayout':
      return { ...s, layout: DISCOVER_LAYOUTS.includes(action.layout) ? action.layout : s.layout };
    case 'discover.select': {
      if (action.id == null || action.id === '') return { ...s, selectedId: null };
      const id = asString(action.id);
      return {
        ...s,
        selectedId: id,
        recents: [id, ...s.recents.filter((x) => x !== id)].slice(0, s.maxRecents),
      };
    }
    case 'discover.closeDetail':
      return { ...s, selectedId: null };
    case 'discover.toggleFavorite': {
      if (action.id == null || action.id === '') return s;
      const id = asString(action.id);
      const favorites = s.favorites.includes(id) ? s.favorites.filter((x) => x !== id) : [...s.favorites, id];
      return { ...s, favorites };
    }
    case 'discover.clearQuery':
      return { ...s, query: '' };
    case 'discover.clearFilters':
      return { ...s, group: 'all', view: 'all' };
    case 'discover.clearAllFilters':
      return { ...s, group: 'all', view: 'all', query: '' };
    case 'discover.clearRecents':
      return { ...s, recents: [] };
    case 'discover.hydrate': {
      const favorites = Array.isArray(action.favorites) ? uniqueStrings(action.favorites) : s.favorites;
      const maxRecents = Number.isFinite(Number(action.maxRecents)) && Number(action.maxRecents) > 0
        ? Math.floor(Number(action.maxRecents))
        : s.maxRecents;
      const recents = Array.isArray(action.recents) ? uniqueStrings(action.recents).slice(0, maxRecents) : s.recents;
      const layout = DISCOVER_LAYOUTS.includes(action.layout) ? action.layout : s.layout;
      return { ...s, favorites, recents, maxRecents, layout };
    }
    case 'discover.reset':
      return createDiscoverState({ maxRecents: s.maxRecents });
    default:
      return s;
  }
}

// ---------------------------------------------------------------------------
// Tools picker state + reducer (near the prompt composer)
// ---------------------------------------------------------------------------

export function createToolsPickerState(initial = {}) {
  const src = initial && typeof initial === 'object' ? initial : {};
  return {
    open: src.open === true,
    query: typeof src.query === 'string' ? src.query.slice(0, 200) : '',
    included: uniqueStrings(src.included),
    excluded: uniqueStrings(src.excluded),
    restrictions: normalizeRestrictions(src.restrictions),
  };
}

export function toolsPickerReducer(state, action) {
  const s = createToolsPickerState(state);
  if (!action || typeof action !== 'object') return s;
  const tool = action.tool != null ? asString(action.tool) : '';
  switch (action.type) {
    case 'tools.open':
      return { ...s, open: true };
    case 'tools.close':
      return { ...s, open: false };
    case 'tools.toggleOpen':
      return { ...s, open: !s.open };
    case 'tools.setQuery':
      return { ...s, query: asString(action.query).slice(0, 200) };
    case 'tools.include':
      if (!tool) return s;
      return { ...s, included: uniqueStrings([...s.included, tool]), excluded: s.excluded.filter((x) => x !== tool) };
    case 'tools.exclude':
      if (!tool) return s;
      return { ...s, excluded: uniqueStrings([...s.excluded, tool]), included: s.included.filter((x) => x !== tool) };
    case 'tools.resetTool':
      if (!tool) return s;
      return { ...s, included: s.included.filter((x) => x !== tool), excluded: s.excluded.filter((x) => x !== tool) };
    case 'tools.setRestrictions':
      return { ...s, restrictions: mergeToolRestrictions(s.restrictions, action.restrictions) };
    case 'tools.clearRestrictions':
      return { ...s, restrictions: normalizeRestrictions({}) };
    case 'tools.reset':
      return { ...s, query: '', included: [], excluded: [] };
    default:
      return s;
  }
}

// ---------------------------------------------------------------------------
// View models
// ---------------------------------------------------------------------------

function countByStatus(entries) {
  const out = {};
  for (const e of entries) {
    const state = asString(e?.verification?.state || 'unknown');
    out[state] = (out[state] ?? 0) + 1;
  }
  return out;
}

function iconView(entry) {
  const icon = entry.icon && typeof entry.icon === 'object' ? entry.icon : {};
  const reference = asString(icon.reference);
  const match = /^simple-icons:([a-z0-9-]+)$/i.exec(reference);
  const name = asString(entry.name || entry.id);
  const chars = [...name.trim()];
  const first = chars.find((ch) => /[\p{L}\p{N}]/u.test(ch));
  const id = asString(entry.id);
  const declaredUrl = asString(icon.url);
  // Accept only the bundled local URL for this very entry. Absolute URLs,
  // protocol-relative hosts, data:, traversal, another entry's icon and any
  // crafted url() text are rejected and the letter fallback stays in place.
  const src = icon.bundled === true
    && /^[a-z0-9][a-z0-9-]*$/.test(id)
    && declaredUrl === `/plugin-icons/${id}.svg`
    ? declaredUrl
    : '';
  return {
    reference,
    slug: match ? match[1] : '',
    source: asString(icon.source),
    sourceUrl: safeHttpsUrl(icon.sourceUrl) ?? '',
    license: asString(icon.license),
    licenseUrl: safeHttpsUrl(icon.licenseUrl) ?? '',
    attribution: asString(icon.attribution),
    attributionUrl: safeHttpsUrl(icon.attributionUrl) ?? '',
    bundled: Boolean(src),
    status: asString(icon.status),
    note: asString(icon.note),
    file: src ? declaredUrl.slice('/plugin-icons/'.length) : '',
    url: src,
    src,
    initial: (first ?? '?').toUpperCase(),
  };
}

function accessLabel(entry) {
  const level = asString(entry.accessLevel);
  if (level === 'read-only') return 'Read-only';
  if (level === 'read') return 'Read';
  if (level === 'write') return 'Read / write';
  return level || 'Not stated';
}

function costLabelFor(entry) {
  const cost = asString(entry.cost);
  if (!cost) return 'Not stated';
  if (cost === 'included') return 'Included';
  return cost;
}

function buildCardView(entry, uiState, record, state) {
  const primary = primaryCtaFor(entry, uiState, record);
  return {
    id: entry.id,
    catalogId: asString(entry.catalogId),
    name: asString(entry.name || entry.id),
    shortName: asString(entry.shortName || entry.name || entry.id),
    publisher: asString(entry.publisher),
    description: asString(entry.description),
    group: asString(entry.group),
    groupLabel: asString(entry.groupLabel || entry.group),
    icon: iconView(entry),
    state: uiState,
    verificationState: asString(entry.verification?.state),
    verificationLabel: asString(entry.verification?.label || VERIFICATION_LABELS[entry.verification?.state] || ''),
    access: accessLabel(entry),
    cost: asString(entry.cost),
    costLabel: costLabelFor(entry),
    costNote: asString(entry.costNote),
    primaryAction: primary,
    favorite: state.favorites.includes(entry.id),
    recent: state.recents.includes(entry.id),
    selected: state.selectedId === entry.id,
  };
}

function buildDetailView(entry, uiState, record, state) {
  const auth = authSummary(entry);
  const icon = iconView(entry);
  const primary = primaryCtaFor(entry, uiState, record);
  const blockedActionIds = new Set(stringList(record?.blockedActionIds));
  const invocable = ['ready', 'connected', 'limited'].includes(uiState.id);
  const actions = (Array.isArray(entry.actions) ? entry.actions : []).map((a) => {
    const blocked = blockedActionIds.has(asString(a.id));
    const enabled = invocable && !blocked;
    return {
      id: asString(a.id),
      title: asString(a.title || a.id),
      description: asString(a.description),
      access: accessLabel({ accessLevel: a.access === 'read' ? 'read' : a.access }),
      risk: asString(a.risk ?? entry.risk ?? ''),
      params: stringList(a.params),
      primary: a.id === entry.primaryAction || a.id === primary.actionId,
      enabled,
      disabledReason: enabled
        ? null
        : blocked
          ? 'Not available with the current connection.'
          : `Unavailable in the current state (${uiState.label}).`,
    };
  });
  let canDisconnect;
  if (record && typeof record.canDisconnect === 'boolean') canDisconnect = record.canDisconnect;
  else canDisconnect = auth.needsSignIn && (uiState.id === 'connected' || uiState.id === 'limited');
  const disconnect = {
    canDisconnect,
    reason: canDisconnect
      ? ''
      : auth.needsSignIn
        ? 'No account is connected, so there is no stored credential to disconnect.'
        : 'This plugin uses a local tool without an account sign-in — there is no credential to disconnect.',
  };
  const docs = stringList(entry.docs).map(safeHttpsUrl).filter(Boolean);
  return {
    id: entry.id,
    catalogId: asString(entry.catalogId),
    name: asString(entry.name || entry.id),
    publisher: asString(entry.publisher),
    description: asString(entry.description),
    groupLabel: asString(entry.groupLabel || entry.group),
    icon,
    state: uiState,
    favorite: state.favorites.includes(entry.id),
    recent: state.recents.includes(entry.id),
    verification: {
      label: asString(entry.verification?.label || VERIFICATION_LABELS[entry.verification?.state] || 'Not verified'),
      state: asString(entry.verification?.state),
      asOf: entry.verification?.asOf ?? null,
      evidence: asString(entry.verification?.evidence),
      liveVerified: entry.verification?.liveVerified === true,
    },
    checkedAt: record?.checkedAt ?? null,
    access: accessLabel(entry),
    cost: asString(entry.cost),
    costLabel: costLabelFor(entry),
    costNote: asString(entry.costNote),
    requirements: stringList(entry.prerequisites),
    authMethods: auth.methods.map((m) => ({ label: asString(m.label || m.id || m.kind), kind: asString(m.kind), interactive: m.interactive === true })),
    environments: stringList(entry.environments),
    dataDestination: asString(entry.dataDestination),
    actions,
    primaryAction: primary,
    scopes: stringList(entry.scopes),
    limitations: stringList(entry.limitations),
    riskNote: asString(entry.riskNote),
    lastOperation: normalizeLastOperation(record?.lastOperation),
    disconnect,
    docs,
  };
}

function emptyStateFor({ entries, state, query, group, groupLabel, view, favorites, recents }) {
  const trimmed = query.trim();
  const unfiltered = trimmed ? matchPluginEntries(entries, trimmed).slice(0, 5) : [];
  const suggestions = unfiltered.map((h) => ({ id: h.entry.id, name: asString(h.entry.name || h.entry.id) }));
  const actions = [];
  if (trimmed) actions.push({ action: 'clear-query', label: 'Clear search' });
  if (trimmed || group !== 'all' || view !== 'all') actions.push({ action: 'clear-filters', label: 'Clear filters' });

  if (entries.length === 0) {
    return {
      kind: 'catalog',
      title: 'No plugins available',
      message: 'The offline catalog is empty. Load the catalog snapshot and reopen Discover.',
      actions: [],
      suggestions: [],
    };
  }
  if (state.view === 'favorites' && favorites.length === 0) {
    return {
      kind: 'favorites',
      title: 'No favorites yet',
      message: 'Star a plugin card to keep it in Favorites for quick access.',
      actions: [{ action: 'set-view', view: 'all', label: 'Browse all plugins' }],
      suggestions: [],
    };
  }
  if (state.view === 'recents' && recents.length === 0) {
    return {
      kind: 'recents',
      title: 'No recently viewed plugins yet',
      message: 'Open a plugin detail to see it listed here.',
      actions: [{ action: 'set-view', view: 'all', label: 'Browse all plugins' }],
      suggestions: [],
    };
  }
  if (trimmed) {
    return {
      kind: 'query',
      title: `No plugins match “${trimmed}”`,
      message: unfiltered.length
        ? 'Matches exist but are hidden by the current category or view. Clear a filter to see them.'
        : 'Try a shorter name, a provider alias, or one of the Arabic keywords.',
      actions,
      suggestions,
    };
  }
  if (group !== 'all') {
    return {
      kind: 'group',
      title: `No plugins in ${groupLabel}`,
      message: view === 'favorites'
        ? 'No favorite plugin is in this category.'
        : view === 'recents'
          ? 'No recently viewed plugin is in this category.'
          : 'No catalog entry is in this category.',
      actions,
      suggestions: [],
    };
  }
  return {
    kind: 'view',
    title: 'No plugins in this view',
    message: 'No catalog entry matches the current filters.',
    actions,
    suggestions: [],
  };
}

/**
 * Build the complete Discover view model from parameters.
 * Options: `{ catalog, adapters?, state?, now? }`.
 */
export function buildDiscoverModel({ catalog = null, adapters = null, state: stateInput = null } = {}) {
  const normalizedCatalog = normalizeDiscoverCatalog(catalog);
  const state = createDiscoverState(stateInput);
  const bundle = normalizeAdapterRecords(adapters);

  if (!normalizedCatalog) {
    return {
      version: PLUGIN_DISCOVER_VERSION,
      unavailable: true,
      catalogTotal: 0,
      state,
      query: state.query,
      counts: { total: 0, catalogTotal: 0, byGroup: {}, byStatus: {}, catalogByStatus: {}, favorites: 0, recents: 0, runtimeReported: 0 },
      chips: [],
      viewTabs: [],
      layouts: [],
      sections: [],
      cards: [],
      visibleIds: [],
      detail: null,
      empty: {
        kind: 'unavailable',
        title: 'Catalog unavailable',
        message: 'The offline plugin catalog has not been loaded yet. Pass the catalog snapshot to render Discover.',
        actions: [],
        suggestions: [],
      },
      summary: 'Plugin catalog unavailable.',
      snapshotNote: '',
      asOf: null,
    };
  }

  const { entries, groups, asOf, version } = normalizedCatalog;
  const validIds = new Set(entries.map((e) => e.id));
  const favorites = state.favorites.filter((id) => validIds.has(id));
  const recents = state.recents.filter((id) => validIds.has(id));
  const group = groups.some((g) => g.id === state.group) ? state.group : 'all';
  const view = state.view;
  const query = state.query.trim();

  const allHits = matchPluginEntries(entries, state.query);
  const viewSet = view === 'favorites' ? new Set(favorites) : view === 'recents' ? new Set(recents) : null;
  let viewHits = viewSet ? allHits.filter((h) => viewSet.has(h.entry.id)) : allHits;
  if (view === 'recents' && !query) {
    const order = new Map(recents.map((id, i) => [id, i]));
    viewHits = [...viewHits].sort((a, b) => (order.get(a.entry.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.entry.id) ?? Number.MAX_SAFE_INTEGER));
  }

  const chipCounts = {};
  let beforeGroup = 0;
  for (const h of viewHits) {
    chipCounts[h.entry.group] = (chipCounts[h.entry.group] ?? 0) + 1;
    beforeGroup++;
  }
  const groupHits = group === 'all' ? viewHits : viewHits.filter((h) => h.entry.group === group);

  const tabsBase = allHits.filter((h) => group === 'all' || h.entry.group === group);
  const favoriteSet = new Set(favorites);
  const recentSet = new Set(recents);
  const tabCounts = {
    all: tabsBase.length,
    favorites: tabsBase.filter((h) => favoriteSet.has(h.entry.id)).length,
    recents: tabsBase.filter((h) => recentSet.has(h.entry.id)).length,
  };

  const runtimeReported = [...bundle.records.values()].filter((r) => r && typeof r === 'object' && (
    (r.health && typeof r.health === 'object' && typeof r.health.ok === 'boolean')
    || (typeof r.state === 'string' && PLUGIN_UI_STATE_DEFS[r.state])
    || (r.checkedAt != null && r.checkedAt !== '')
  )).length;

  const stateForEntry = (entry) => derivePluginState(entry, bundle.records.get(entry.id) ?? null);

  const sections = [];
  for (const g of groups) {
    const hits = groupHits.filter((h) => h.entry.group === g.id);
    if (!hits.length) continue;
    sections.push({
      id: g.id,
      label: g.label,
      description: g.description,
      count: hits.length,
      cards: hits.map((h) => buildCardView(h.entry, stateForEntry(h.entry), bundle.records.get(h.entry.id) ?? null, state)),
    });
  }
  const cards = sections.flatMap((s) => s.cards);

  const selectedEntry = state.selectedId && validIds.has(state.selectedId) ? entries.find((e) => e.id === state.selectedId) : null;
  const detail = selectedEntry
    ? buildDetailView(selectedEntry, stateForEntry(selectedEntry), bundle.records.get(selectedEntry.id) ?? null, state)
    : null;

  const visibleEntries = groupHits.map((h) => h.entry);
  const counts = {
    total: groupHits.length,
    beforeGroup,
    catalogTotal: entries.length,
    byGroup: chipCounts,
    byStatus: countByStatus(visibleEntries),
    catalogByStatus: countByStatus(entries),
    favorites: favorites.length,
    recents: recents.length,
    runtimeReported,
  };

  const chips = [
    { id: 'all', label: 'All', count: beforeGroup, active: group === 'all' },
    ...groups.map((g) => ({ id: g.id, label: g.label, count: chipCounts[g.id] ?? 0, active: group === g.id })),
  ];
  const viewTabs = [
    { id: 'all', label: 'All plugins', count: tabCounts.all, active: view === 'all' },
    { id: 'favorites', label: 'Favorites', count: tabCounts.favorites, active: view === 'favorites' },
    { id: 'recents', label: 'Recently viewed', count: tabCounts.recents, active: view === 'recents' },
  ];
  const layouts = [
    { id: 'list', label: 'List view', active: state.layout === 'list' },
    { id: 'grid', label: 'Grid view', active: state.layout === 'grid' },
  ];

  const groupLabel = groups.find((g) => g.id === group)?.label ?? '';
  let summary;
  if (query) summary = `${groupHits.length} of ${entries.length} plugins match “${query}”`;
  else summary = `Showing ${groupHits.length} of ${entries.length} plugins`;
  if (group !== 'all') summary += ` in ${groupLabel}`;
  if (view === 'favorites') summary += ' · Favorites';
  else if (view === 'recents') summary += ' · Recently viewed';
  if (state.layout === 'grid') summary += ' · Grid view';
  summary += '.';

  const catalogStatus = counts.catalogByStatus;
  const snapshotBits = [];
  if (catalogStatus['live-verified']) snapshotBits.push(`Live verified ${catalogStatus['live-verified']}`);
  if (catalogStatus['configuration-required']) snapshotBits.push(`Configuration required ${catalogStatus['configuration-required']}`);
  if (catalogStatus['implemented-simulated']) snapshotBits.push(`Simulated only ${catalogStatus['implemented-simulated']}`);
  if (catalogStatus.blocked) snapshotBits.push(`Blocked ${catalogStatus.blocked}`);
  if (catalogStatus.missing) snapshotBits.push(`Missing ${catalogStatus.missing}`);
  const snapshotNote = `Offline catalog snapshot${asOf ? ` as of ${asOf}` : ''}${version ? ` · catalog ${version}` : ''}${snapshotBits.length ? ` · ${snapshotBits.join(' · ')}` : ''}. `
    + (runtimeReported > 0
      ? `${runtimeReported} adapter runtime record${runtimeReported === 1 ? '' : 's'} included — card status shows the reported state.`
      : 'No adapter runtime health check reported — card status reflects the catalog snapshot, not a live check.');

  const empty = groupHits.length === 0
    ? emptyStateFor({ entries, state, query: state.query, group, groupLabel, view, favorites, recents })
    : null;

  return {
    version: PLUGIN_DISCOVER_VERSION,
    unavailable: false,
    asOf,
    catalogVersion: version,
    state: { ...state, group },
    query: state.query,
    counts,
    chips,
    viewTabs,
    layouts,
    sections,
    cards,
    visibleIds: cards.map((c) => c.id),
    detail,
    empty,
    summary,
    snapshotNote,
  };
}

// ---------------------------------------------------------------------------
// Tools picker model
// ---------------------------------------------------------------------------

function normalizeToolAccess(value) {
  const s = asString(value).toLowerCase();
  if (s === 'read' || s === 'read-only') return 'Read-only';
  if (s === 'write') return 'Write';
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Read-only';
}

function normalizeToolRisk(value) {
  const s = asString(value).toLowerCase();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

function normalizeTools(toolsInput, records, catalog) {
  const byId = new Map();
  if (catalog) for (const e of catalog.entries) byId.set(e.id, e);
  const out = [];
  const seen = new Set();
  const raw = Array.isArray(toolsInput) ? toolsInput : [];
  for (const item of raw) {
    let name = '';
    let obj = {};
    if (typeof item === 'string') name = item.trim();
    else if (item && typeof item === 'object' && typeof item.name === 'string') { name = item.name.trim(); obj = item; }
    if (!name || seen.has(name)) continue;
    const dot = name.indexOf('.');
    const adapterId = typeof obj.adapterId === 'string' && obj.adapterId ? obj.adapterId : (dot > 0 ? name.slice(0, dot) : name);
    const actionId = typeof obj.actionId === 'string' && obj.actionId ? obj.actionId : (dot > 0 ? name.slice(dot + 1) : '');
    const record = records.get(adapterId);
    if (record && record.enabled === false) continue; // never offer tools of a disabled adapter
    const entry = byId.get(adapterId) ?? null;
    const action = entry && Array.isArray(entry.actions) ? entry.actions.find((a) => a.id === actionId) ?? null : null;
    seen.add(name);
    out.push({
      name,
      adapterId,
      actionId,
      providerName: entry ? asString(entry.name || adapterId) : adapterId,
      title: typeof obj.title === 'string' && obj.title ? obj.title : (action && action.title ? asString(action.title) : name),
      description: typeof obj.description === 'string' && obj.description ? obj.description : (action && action.description ? asString(action.description) : ''),
      access: normalizeToolAccess(obj.access ?? action?.access ?? 'read'),
      risk: normalizeToolRisk(obj.risk ?? action?.risk ?? ''),
    });
  }
  return out;
}

/**
 * Build the Tools picker view model.
 * Options: `{ tools?, adapters?, state?, catalog? }`.
 * `tools` is the discovered tool list (enabled adapters only); when omitted,
 * `adapters.tools` from the adapter bundle is used. Catalog metadata is never
 * turned into a tool list on its own.
 */
export function buildToolsPickerModel({ tools = undefined, adapters = null, state: stateInput = null, catalog = null } = {}) {
  const normalizedCatalog = normalizeDiscoverCatalog(catalog);
  const bundle = normalizeAdapterRecords(adapters);
  const state = createToolsPickerState(stateInput);
  const rawTools = tools !== undefined && tools !== null ? tools : bundle.tools;
  const all = normalizeTools(rawTools, bundle.records, normalizedCatalog);
  const names = new Set(all.map((t) => t.name));
  const included = state.included.filter((n) => names.has(n));
  const excluded = state.excluded.filter((n) => names.has(n));
  const includedSet = new Set(included);
  const excludedSet = new Set(excluded);

  const queryTokens = searchTokens(state.query);
  const visible = queryTokens.length
    ? all.filter((t) => {
        const hay = normalizeDiscoverText(`${t.name} ${t.title} ${t.description} ${t.providerName} ${t.actionId}`);
        return queryTokens.every((tok) => hay.includes(tok));
      })
    : all;

  const rows = visible.map((t) => {
    const isIncluded = includedSet.has(t.name);
    const isExcluded = excludedSet.has(t.name);
    let mode = 'default';
    let modeLabel = 'Available';
    if (isExcluded) { mode = 'excluded'; modeLabel = 'Excluded'; }
    else if (included.length > 0 && !isIncluded) { mode = 'not-included'; modeLabel = 'Not included'; }
    else if (isIncluded) { mode = 'included'; modeLabel = 'Included'; }
    const available = !isExcluded && (included.length === 0 || isIncluded);
    return { ...t, included: isIncluded, excluded: isExcluded, available, mode, modeLabel };
  });

  let availableCount = 0;
  for (const t of all) {
    if (!excludedSet.has(t.name) && (included.length === 0 || includedSet.has(t.name))) availableCount++;
  }

  const restrictionSummary = summarizeToolRestrictions(state.restrictions);
  let empty = null;
  if (all.length === 0) {
    empty = {
      kind: 'no-tools',
      title: 'No tools available yet',
      message: 'Connect and enable a plugin in Plugins → Discover to add its read-only tools here.',
    };
  } else if (rows.length === 0) {
    empty = {
      kind: 'query',
      title: `No tools match “${state.query.trim()}”`,
      message: 'Try a shorter tool name or clear the search.',
    };
  }

  return {
    open: state.open,
    query: state.query,
    state: { ...state, included, excluded },
    tools: rows,
    allToolNames: all.map((t) => t.name),
    counts: { discovered: all.length, visible: rows.length, included: included.length, excluded: excluded.length, available: availableCount },
    restrictions: restrictionSummary,
    empty,
    trigger: {
      label: 'Tools',
      badge: `${availableCount} of ${all.length} available`,
      expanded: state.open,
    },
  };
}

// ---------------------------------------------------------------------------
// HTML renderers (return strings; every dynamic value escaped)
// ---------------------------------------------------------------------------

function stateChip(uiState) {
  return `<span class="shall-pd-status shall-pd-status--${escapeHtml(uiState.tone)}" data-pd-state="${escapeHtml(uiState.id)}">${escapeHtml(uiState.label)}</span>`;
}

function iconSlot(icon, extraClass = '') {
  const classes = `shall-pd-icon${extraClass ? ` ${extraClass}` : ''}`;
  const attrs = `class="${classes}" data-icon-slot data-icon-reference="${escapeHtml(icon.reference)}" data-icon-slug="${escapeHtml(icon.slug)}" aria-hidden="true"`;
  if (!icon.src) {
    // No bundled local artwork (or an untrusted URL was supplied): the original
    // escaped letter slot, with no image element at all.
    return `<span ${attrs}>${escapeHtml(icon.initial)}</span>`;
  }
  const src = escapeHtml(icon.src);
  // The <img> is a load probe and is the only element that carries src. The
  // visible glyph is a currentColor CSS mask, so bundled artwork follows the
  // host theme. A load error (delegated capture listener in v3-client) marks
  // the slot data-icon-failed and reveals the escaped letter fallback. Both
  // layers are aria-hidden because the plugin name is the accessible label.
  return `<span ${attrs} data-icon-bundled data-icon-src="${src}">`
    + `<img class="shall-pd-icon-img" src="${src}" alt="" width="24" height="24" loading="lazy" decoding="async" data-icon-img>`
    + `<span class="shall-pd-icon-glyph" style="--shall-pd-icon-url:url(&quot;${src}&quot;)" data-icon-glyph></span>`
    + `<span class="shall-pd-icon-fallback" data-icon-fallback>${escapeHtml(icon.initial)}</span>`
    + `</span>`;
}

/** Render one plugin card from a `buildDiscoverModel().cards[i]` object. */
export function renderPluginCard(card) {
  if (!card || typeof card !== 'object') return '';
  const id = escapeHtml(card.id);
  const name = escapeHtml(card.name);
  const titleId = `shall-pd-card-title-${domToken(card.id)}`;
  const expanded = card.selected === true;
  const favoriteLabel = card.favorite ? `Remove ${card.name} from favorites` : `Add ${card.name} to favorites`;
  const cta = card.primaryAction;
  const ctaAttrs = cta.enabled ? '' : ' disabled aria-disabled="true"';
  return `<article class="shall-pd-card" data-plugin-id="${id}" data-pd-state="${escapeHtml(card.state.id)}" data-pd-verification-state="${escapeHtml(card.verificationState)}" aria-labelledby="${escapeHtml(titleId)}">
  <div class="shall-pd-card-head">
    ${iconSlot(card.icon)}
    <div class="shall-pd-card-heading">
      <h3 class="shall-pd-card-title" id="${escapeHtml(titleId)}"><button type="button" class="shall-pd-card-open" data-pd-action="open" data-plugin-id="${id}" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="${DISCOVER_IDS.detail}">${name}</button></h3>
      <p class="shall-pd-publisher">${escapeHtml(card.publisher)}</p>
    </div>
    <button type="button" class="shall-pd-star" data-pd-action="favorite" data-plugin-id="${id}" aria-pressed="${card.favorite ? 'true' : 'false'}" aria-label="${escapeHtml(favoriteLabel)}"><span aria-hidden="true">${card.favorite ? '★' : '☆'}</span></button>
  </div>
  <p class="shall-pd-desc">${escapeHtml(card.description)}</p>
  <ul class="shall-pd-card-meta" aria-label="Plugin summary">
    <li class="shall-pd-card-meta-status"><span class="shall-pd-meta-label">Status</span> ${stateChip(card.state)}</li>
    <li><span class="shall-pd-meta-label">Access</span> <span>${escapeHtml(card.access)}</span></li>
    <li><span class="shall-pd-meta-label">Cost</span> <span>${escapeHtml(card.costLabel)}</span></li>
  </ul>
  <p class="shall-pd-card-state-detail">${escapeHtml(card.state.detail)}</p>
  <div class="shall-pd-card-actions">
    <button type="button" class="shall-pd-cta shall-pd-cta--${escapeHtml(cta.intent)}" data-pd-action="primary" data-plugin-id="${id}" data-pd-intent="${escapeHtml(cta.intent)}" data-action-id="${escapeHtml(cta.actionId ?? '')}" aria-label="${escapeHtml(cta.ariaLabel)}"${ctaAttrs}>${escapeHtml(cta.label)}</button>
  </div>
</article>`;
}

function renderActionRow(action, detail) {
  const runAttrs = action.enabled ? '' : ' disabled aria-disabled="true"';
  return `<li class="shall-pd-action${action.primary ? ' shall-pd-action--primary' : ''}" data-pd-action-id="${escapeHtml(action.id)}">
    <div class="shall-pd-action-main">
      <p class="shall-pd-action-title">${escapeHtml(action.title)}${action.primary ? ' <span class="shall-pd-pill">Primary</span>' : ''}</p>
      <p class="shall-pd-action-desc">${escapeHtml(action.description)}</p>
      <p class="shall-pd-muted shall-pd-action-meta">${escapeHtml(action.access)}${action.risk ? ` · Risk ${escapeHtml(action.risk)}` : ''} · ${action.params.length ? `Parameters: ${escapeHtml(action.params.join(', '))}` : 'No parameters'}</p>
      ${action.enabled ? '' : `<p class="shall-pd-muted">${escapeHtml(action.disabledReason ?? 'Unavailable in the current state.')}</p>`}
    </div>
    <button type="button" class="shall-pd-btn" data-pd-action="run-action" data-plugin-id="${escapeHtml(detail.id)}" data-action-id="${escapeHtml(action.id)}" aria-label="${escapeHtml(`Run ${action.title} for ${detail.name}`)}"${runAttrs}>Run</button>
  </li>`;
}

/** Render the detail panel from a `model.detail` object. */
export function renderPluginDetail(detail) {
  if (!detail || typeof detail !== 'object') return '';
  const id = escapeHtml(detail.id);
  const name = escapeHtml(detail.name);
  const notification = detail.state.remedy
    ? `<p class="shall-pd-remedy"><strong>Next step:</strong> ${escapeHtml(detail.state.remedy)}</p>`
    : '';
  const requirements = detail.requirements.length
    ? `<ul class="shall-pd-list">${detail.requirements.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`
    : '<p class="shall-pd-muted">No prerequisites were declared.</p>';
  const auth = detail.authMethods.length
    ? `<ul class="shall-pd-list">${detail.authMethods.map((m) => `<li>${escapeHtml(m.label)}</li>`).join('')}</ul>`
    : '<p class="shall-pd-muted">No sign-in method is declared.</p>';
  const environments = detail.environments.length
    ? `<p class="shall-pd-muted"><strong>Environments:</strong> ${escapeHtml(detail.environments.join(', '))}</p>`
    : '';
  const actions = detail.actions.length
    ? `<ul class="shall-pd-actions">${detail.actions.map((a) => renderActionRow(a, detail)).join('')}</ul>`
    : '<p class="shall-pd-muted">No actions are declared for this plugin.</p>';
  const scopes = detail.scopes.length
    ? `<ul class="shall-pd-list">${detail.scopes.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>`
    : '<p class="shall-pd-muted">No scopes were declared.</p>';
  const limitations = detail.limitations.length
    ? `<ul class="shall-pd-list">${detail.limitations.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ul>`
    : '<p class="shall-pd-muted">No limitations were declared.</p>';
  const op = detail.lastOperation;
  const lastOperation = op
    ? `<div class="shall-pd-last-op" data-pd-op-status="${escapeHtml(op.status)}">
        <p><span class="shall-pd-op-status shall-pd-op-status--${escapeHtml(op.status)}">${escapeHtml(op.statusLabel)}</span> <strong>${escapeHtml(op.title)}</strong>${op.at ? ` <span class="shall-pd-muted">· ${escapeHtml(String(op.at))}</span>` : ''}</p>
        ${op.summary ? `<p>${escapeHtml(op.summary)}</p>` : ''}
        ${op.remedy ? `<p class="shall-pd-remedy"><strong>Next step:</strong> ${escapeHtml(op.remedy)}</p>` : ''}
      </div>`
    : '<p class="shall-pd-muted" data-pd-no-operation>No operation has been reported for this plugin yet.</p>';
  const disconnect = detail.disconnect.canDisconnect
    ? `<p class="shall-pd-muted">Disconnecting removes the stored credential on this device. Your account at the provider is not changed.</p>
       <button type="button" class="shall-pd-btn shall-pd-btn--danger" data-pd-action="disconnect" data-plugin-id="${id}" aria-label="${escapeHtml(`Disconnect ${detail.name}`)}">Disconnect</button>`
    : `<p class="shall-pd-muted" data-pd-no-credential>${escapeHtml(detail.disconnect.reason)}</p>`;
  const docs = detail.docs.length
    ? `<section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-docs-title"><h3 id="shall-pd-detail-docs-title">Documentation</h3><ul class="shall-pd-list">${detail.docs.map((u) => `<li><a href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u)}</a></li>`).join('')}</ul></section>`
    : '';
  const verification = detail.verification;
  const favLabel = detail.favorite ? `Remove ${detail.name} from favorites` : `Add ${detail.name} to favorites`;
  const iconUrl = (url, label) => {
    const safe = safeHttpsUrl(url);
    return safe ? `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>` : escapeHtml(label);
  };
  const iconLicense = detail.icon.license
    ? (detail.icon.licenseUrl ? iconUrl(detail.icon.licenseUrl, detail.icon.license) : escapeHtml(detail.icon.license))
    : '';
  const iconAttribution = detail.icon.attribution
    ? (detail.icon.attributionUrl ? iconUrl(detail.icon.attributionUrl, detail.icon.attribution) : escapeHtml(detail.icon.attribution))
    : '';
  const iconCredit = detail.icon.bundled
    ? `Bundled local icon: <code>${escapeHtml(detail.icon.url)}</code>${detail.icon.source ? ` · ${escapeHtml(detail.icon.source)}` : ''}${iconLicense ? ` · ${iconLicense}` : ''}${iconAttribution ? ` · ${iconAttribution}` : ''}. Served from this device only; no external request.${detail.icon.note ? ` ${escapeHtml(detail.icon.note)}` : ''}`
    : `Icon reference: <code>${escapeHtml(detail.icon.reference || 'none')}</code>${detail.icon.source ? ` · ${escapeHtml(detail.icon.source)}` : ''}${iconLicense ? ` · ${iconLicense}` : ''}. Artwork is not bundled; resolve it from a licensed local icon set or official vendor artwork.${detail.icon.note ? ` ${escapeHtml(detail.icon.note)}` : ''}`;
  return `<aside class="shall-pd-detail" id="${DISCOVER_IDS.detail}" role="region" aria-labelledby="shall-pd-detail-title" data-plugin-id="${id}" data-pd-state="${escapeHtml(detail.state.id)}">
  <header class="shall-pd-detail-head">
    ${iconSlot(detail.icon, 'shall-pd-icon--lg')}
    <div class="shall-pd-detail-heading">
      <p class="shall-pd-eyebrow">${escapeHtml(detail.groupLabel)} · Plugin ${escapeHtml(detail.catalogId)}</p>
      <h2 class="shall-pd-detail-title" id="shall-pd-detail-title">${name}</h2>
      <p class="shall-pd-publisher">${escapeHtml(detail.publisher)}</p>
    </div>
    <button type="button" class="shall-pd-detail-close" data-pd-action="close-detail" aria-label="${escapeHtml(`Close details for ${detail.name}`)}"><span aria-hidden="true">✕</span></button>
  </header>
  <p class="shall-pd-detail-desc">${escapeHtml(detail.description)}</p>
  <div class="shall-pd-detail-badges">
    ${stateChip(detail.state)}
    <span class="shall-pd-pill">${escapeHtml(detail.access)}</span>
    <span class="shall-pd-pill">Cost: ${escapeHtml(detail.costLabel)}</span>
    <button type="button" class="shall-pd-btn shall-pd-btn--quiet" data-pd-action="favorite" data-plugin-id="${id}" aria-pressed="${detail.favorite ? 'true' : 'false'}" aria-label="${escapeHtml(favLabel)}"><span aria-hidden="true">${detail.favorite ? '★' : '☆'}</span> ${detail.favorite ? 'Favorited' : 'Favorite'}</button>
  </div>
  <p class="shall-pd-detail-state">${escapeHtml(detail.state.detail)}</p>
  ${notification}

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-verification-title">
    <h3 id="shall-pd-detail-verification-title">Verification</h3>
    <p><span class="shall-pd-status shall-pd-status--${escapeHtml(verification.state === 'live-verified' ? 'success' : verification.state === 'configuration-required' ? 'warning' : 'neutral')}" data-pd-state="${escapeHtml(verification.state)}">${escapeHtml(verification.label)}</span> <span class="shall-pd-muted">${verification.asOf ? `Catalog snapshot as of ${escapeHtml(String(verification.asOf))}` : 'Catalog snapshot'}</span></p>
    <p class="shall-pd-verification-evidence">${escapeHtml(verification.evidence)}</p>
    <p class="shall-pd-muted">${verification.liveVerified ? 'Live verified in the catalog snapshot.' : 'Not live verified in the catalog snapshot.'}${detail.checkedAt ? ` Runtime health checked at ${escapeHtml(String(detail.checkedAt))}.` : ''}</p>
  </section>

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-requirements-title">
    <h3 id="shall-pd-detail-requirements-title">Requirements</h3>
    ${requirements}
    <h4 class="shall-pd-subhead">Sign-in &amp; authentication</h4>
    ${auth}
    ${environments}
  </section>

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-destination-title">
    <h3 id="shall-pd-detail-destination-title">Data destination</h3>
    <p>${escapeHtml(detail.dataDestination)}</p>
  </section>

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-actions-title">
    <h3 id="shall-pd-detail-actions-title">Actions <span class="shall-pd-muted">(${detail.actions.length})</span></h3>
    ${actions}
  </section>

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-scopes-title">
    <h3 id="shall-pd-detail-scopes-title">Scopes</h3>
    ${scopes}
  </section>

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-limitations-title">
    <h3 id="shall-pd-detail-limitations-title">Limitations</h3>
    ${limitations}
  </section>

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-cost-title">
    <h3 id="shall-pd-detail-cost-title">Cost</h3>
    <p>${escapeHtml(detail.costLabel)}${detail.costNote ? ` — ${escapeHtml(detail.costNote)}` : ''}</p>
  </section>

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-operation-title">
    <h3 id="shall-pd-detail-operation-title">Last operation</h3>
    ${lastOperation}
  </section>

  <section class="shall-pd-detail-section" aria-labelledby="shall-pd-detail-disconnect-title">
    <h3 id="shall-pd-detail-disconnect-title">Disconnect</h3>
    ${disconnect}
  </section>

  ${docs}

  <p class="shall-pd-icon-credit">${iconCredit}</p>
</aside>`;
}

function renderEmptyState(empty) {
  if (!empty) return '';
  const actions = (empty.actions ?? []).map((a) => {
    if (a.action === 'set-view') {
      return `<button type="button" class="shall-pd-btn" data-pd-action="set-view" data-view="${escapeHtml(a.view)}">${escapeHtml(a.label)}</button>`;
    }
    return `<button type="button" class="shall-pd-btn" data-pd-action="${escapeHtml(a.action)}">${escapeHtml(a.label)}</button>`;
  }).join('');
  const suggestions = (empty.suggestions ?? []).length
    ? `<p class="shall-pd-empty-suggest">Did you mean: ${empty.suggestions.map((s) => `<button type="button" class="shall-pd-chip" data-pd-action="open" data-plugin-id="${escapeHtml(s.id)}">${escapeHtml(s.name)}</button>`).join(' ')}</p>`
    : '';
  return `<div class="shall-pd-empty" role="status" data-pd-empty-kind="${escapeHtml(empty.kind)}">
    <h2 class="shall-pd-empty-title">${escapeHtml(empty.title)}</h2>
    <p>${escapeHtml(empty.message)}</p>
    ${actions ? `<div class="shall-pd-empty-actions">${actions}</div>` : ''}
    ${suggestions}
  </div>`;
}

function renderSections(model) {
  const layoutClass = model.state.layout === 'grid' ? 'shall-pd-grid--grid' : 'shall-pd-grid--list';
  return model.sections.map((section) => {
    const headingId = `shall-pd-group-${domToken(section.id)}`;
    return `<section class="shall-pd-section" data-group="${escapeHtml(section.id)}" aria-labelledby="${escapeHtml(headingId)}">
      <header class="shall-pd-section-head">
        <h2 class="shall-pd-section-title" id="${escapeHtml(headingId)}">${escapeHtml(section.label)} <span class="shall-pd-section-count">${section.count}</span></h2>
        ${section.description ? `<p class="shall-pd-section-desc">${escapeHtml(section.description)}</p>` : ''}
      </header>
      <div class="shall-pd-grid ${layoutClass}">
        ${section.cards.map((card) => renderPluginCard(card)).join('\n')}
      </div>
    </section>`;
  }).join('\n');
}

/** Render the complete Plugins → Discover view. Accepts options or `{model}`. */
export function renderDiscover(options = {}) {
  const model = options && options.model ? options.model : buildDiscoverModel(options || {});
  if (!model || model.unavailable) {
    return `<section class="shall-pd" id="${DISCOVER_IDS.root}" data-pd-root aria-label="Plugins Discover">
  <div class="shall-pd-empty" role="status" data-pd-empty-kind="unavailable">
    <h2 class="shall-pd-empty-title">${escapeHtml(model?.empty?.title ?? 'Catalog unavailable')}</h2>
    <p>${escapeHtml(model?.empty?.message ?? 'The offline plugin catalog has not been loaded yet.')}</p>
  </div>
</section>`;
  }
  const s = model.state;
  const chips = model.chips.map((c) => `<button type="button" class="shall-pd-chip${c.active ? ' is-active' : ''}" data-pd-action="set-group" data-group="${escapeHtml(c.id)}" aria-pressed="${c.active ? 'true' : 'false'}" aria-label="${escapeHtml(`${c.label}: ${c.count} plugin${c.count === 1 ? '' : 's'}`)}">${escapeHtml(c.label)} <span class="shall-pd-chip-count">${c.count}</span></button>`).join(' ');
  const views = model.viewTabs.map((v) => `<button type="button" class="shall-pd-tab${v.active ? ' is-active' : ''}" data-pd-action="set-view" data-view="${escapeHtml(v.id)}" aria-pressed="${v.active ? 'true' : 'false'}">${escapeHtml(v.label)} <span class="shall-pd-chip-count">${v.count}</span></button>`).join(' ');
  const layouts = model.layouts.map((l) => `<button type="button" class="shall-pd-layout-btn${l.active ? ' is-active' : ''}" data-pd-action="set-layout" data-layout="${escapeHtml(l.id)}" aria-pressed="${l.active ? 'true' : 'false'}" aria-label="${escapeHtml(l.label)}">${l.id === 'grid' ? '<span aria-hidden="true">▦</span> Grid' : '<span aria-hidden="true">☰</span> List'}</button>`).join(' ');
  const results = model.empty
    ? renderEmptyState(model.empty)
    : renderSections(model);
  const detail = model.detail ? renderPluginDetail(model.detail) : '';
  return `<section class="shall-pd" id="${DISCOVER_IDS.root}" data-pd-root data-pd-layout="${escapeHtml(s.layout)}" data-pd-view="${escapeHtml(s.view)}" data-pd-group="${escapeHtml(s.group)}" aria-label="Plugins Discover">
  <header class="shall-pd-header">
    <div class="shall-pd-heading">
      <h1 class="shall-pd-title">Plugins</h1>
      <p class="shall-pd-subtitle">Discover read-only tools for your workspace. Every entry says honestly what is verified and what still needs setup.</p>
    </div>
    <div class="shall-pd-toolbar">
      <div class="shall-pd-search" role="search">
        <label class="shall-pd-search-label" for="${DISCOVER_IDS.search}">Search plugins</label>
        <input class="shall-pd-search-input" id="${DISCOVER_IDS.search}" name="plugin-search" type="search" value="${escapeHtml(s.query)}" placeholder="Search by name, capability or Arabic keyword" autocomplete="off" spellcheck="false" aria-describedby="${DISCOVER_IDS.count}" aria-controls="${DISCOVER_IDS.results}" />
      </div>
      <div class="shall-pd-views" role="group" aria-label="Plugin views">${views}</div>
      <div class="shall-pd-layouts" role="group" aria-label="Display layout">${layouts}</div>
    </div>
    <div class="shall-pd-chips" role="group" aria-label="Categories">${chips}</div>
    <p class="shall-pd-count" id="${DISCOVER_IDS.count}" role="status" aria-live="polite" aria-atomic="true">${escapeHtml(model.summary)}</p>
  </header>
  <div class="shall-pd-body${detail ? ' shall-pd-body--with-detail' : ''}">
    <div class="shall-pd-results" id="${DISCOVER_IDS.results}" aria-label="Plugin catalog results">
      ${results}
    </div>
    ${detail}
  </div>
  <footer class="shall-pd-footer">
    <p class="shall-pd-snapshot-note">${escapeHtml(model.snapshotNote)}</p>
  </footer>
</section>`;
}

/** Render the composer-adjacent Tools picker (trigger + dialog panel). */
export function renderToolsPicker(options = {}) {
  const model = options && options.model ? options.model : buildToolsPickerModel(options || {});
  const open = model.open === true;
  const restrictionParts = model.restrictions.parts.map((p) => `<li class="shall-pd-restriction-part${p.restricted ? ' is-restricted' : ''}" data-pd-restriction-part="${escapeHtml(p.key)}"><span class="shall-pd-meta-label">${escapeHtml(p.label)}</span> ${escapeHtml(p.value)}</li>`).join('');
  const rows = model.tools.map((t) => {
    const name = escapeHtml(t.name);
    return `<li class="shall-pd-tool" data-pd-tool="${name}" data-pd-tool-mode="${escapeHtml(t.mode)}">
      <div class="shall-pd-tool-main">
        <p class="shall-pd-tool-title">${escapeHtml(t.title)} <code class="shall-pd-tool-name">${name}</code></p>
        ${t.description ? `<p class="shall-pd-tool-desc">${escapeHtml(t.description)}</p>` : ''}
        <p class="shall-pd-muted shall-pd-tool-meta">${escapeHtml(t.providerName)}${t.access ? ` · ${escapeHtml(t.access)}` : ''}${t.risk ? ` · Risk ${escapeHtml(t.risk)}` : ''} · <span class="shall-pd-tool-mode">${escapeHtml(t.modeLabel)}</span></p>
      </div>
      <div class="shall-pd-tool-controls" role="group" aria-label="${escapeHtml(`Include or exclude ${t.title}`)}">
        <button type="button" class="shall-pd-btn shall-pd-btn--quiet" data-pd-action="tools-include" data-tool="${name}" aria-pressed="${t.included ? 'true' : 'false'}">Include</button>
        <button type="button" class="shall-pd-btn shall-pd-btn--quiet" data-pd-action="tools-exclude" data-tool="${name}" aria-pressed="${t.excluded ? 'true' : 'false'}">Exclude</button>
        ${t.mode === 'default' ? '' : `<button type="button" class="shall-pd-btn shall-pd-btn--quiet" data-pd-action="tools-reset-tool" data-tool="${name}" aria-label="${escapeHtml(`Reset ${t.title} to default availability`)}">Reset</button>`}
      </div>
    </li>`;
  }).join('\n');
  const empty = model.empty
    ? `<div class="shall-pd-tools-empty" role="status" data-pd-tools-empty-kind="${escapeHtml(model.empty.kind)}"><p class="shall-pd-tools-empty-title">${escapeHtml(model.empty.title)}</p><p>${escapeHtml(model.empty.message)}</p></div>`
    : '';
  return `<div class="shall-pd-tools" id="${DISCOVER_IDS.toolsRoot}" data-pd-tools-root>
  <button type="button" class="shall-pd-tools-trigger" id="${DISCOVER_IDS.toolsTrigger}" data-pd-action="tools-toggle" aria-haspopup="dialog" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${DISCOVER_IDS.toolsPanel}"><span aria-hidden="true">＋</span> ${escapeHtml(model.trigger.label)} <span class="shall-pd-badge">${escapeHtml(model.trigger.badge)}</span></button>
  <div class="shall-pd-tools-panel" id="${DISCOVER_IDS.toolsPanel}" role="dialog" aria-labelledby="shall-pd-tools-title"${open ? '' : ' hidden'}>
    <div class="shall-pd-tools-head">
      <h2 class="shall-pd-tools-title" id="shall-pd-tools-title">Tools for this prompt</h2>
      <button type="button" class="shall-pd-detail-close" data-pd-action="tools-close" aria-label="Close tools picker"><span aria-hidden="true">✕</span></button>
    </div>
    <p class="shall-pd-muted">Only read-only tools from enabled plugins are listed. Include or exclude them for this prompt; exclusions win.</p>
    <div class="shall-pd-tools-search" role="search">
      <label class="shall-pd-search-label" for="${DISCOVER_IDS.toolsSearch}">Search tools</label>
      <input class="shall-pd-search-input" id="${DISCOVER_IDS.toolsSearch}" name="tool-search" type="search" value="${escapeHtml(model.query)}" placeholder="Search tools" autocomplete="off" spellcheck="false" aria-describedby="${DISCOVER_IDS.toolsCount}" />
    </div>
    <p class="shall-pd-tools-count" id="${DISCOVER_IDS.toolsCount}" role="status" aria-live="polite" aria-atomic="true">${escapeHtml(`${model.counts.discovered} tools · ${model.counts.included} included · ${model.counts.excluded} excluded · ${model.counts.available} available`)}</p>
    <div class="shall-pd-tools-restrictions" aria-label="Tool restriction summary">
      <p class="shall-pd-tools-restriction-text" role="status" aria-live="polite">${escapeHtml(model.restrictions.text)}</p>
      <ul class="shall-pd-restriction-parts" aria-label="Workspace, project and agent restrictions">${restrictionParts}</ul>
      <button type="button" class="shall-pd-btn shall-pd-btn--quiet" data-pd-action="tools-clear-restrictions"${model.restrictions.restricted ? '' : ' disabled aria-disabled="true"'}>Clear restrictions</button>
    </div>
    <ul class="shall-pd-tools-list" aria-label="Available tools">
      ${rows || ''}
    </ul>
    ${empty}
    <div class="shall-pd-tools-foot">
      <button type="button" class="shall-pd-btn shall-pd-btn--quiet" data-pd-action="tools-reset"${model.counts.included === 0 && model.counts.excluded === 0 && !model.query ? ' disabled aria-disabled="true"' : ''}>Reset tool choices</button>
    </div>
  </div>
</div>`;
}

// ---------------------------------------------------------------------------
// Keyboard + data-* action mapping (pure; the host applies focus/selection)
// ---------------------------------------------------------------------------

/**
 * Discover keyboard handling. Returns `{ state, handled, focus }` where focus
 * is `'search'`, `'card:<id>'` or null. Enter/Space stay native on buttons;
 * `/` focuses search, Escape closes detail → clears query → clears filters,
 * arrows/Home/End move the open detail selection across `visibleIds`.
 */
export function discoverKeydown(state, key, options = {}) {
  const s = createDiscoverState(state);
  const k = asString(key);
  const visibleIds = Array.isArray(options.visibleIds) ? options.visibleIds.map((x) => asString(x)) : [];
  if (k === 'Escape') {
    if (s.selectedId) return { state: { ...s, selectedId: null }, handled: true, focus: null };
    if (s.query) return { state: { ...s, query: '' }, handled: true, focus: 'search' };
    if (s.group !== 'all' || s.view !== 'all') return { state: { ...s, group: 'all', view: 'all' }, handled: true, focus: null };
    return { state: s, handled: false, focus: null };
  }
  if (k === '/' && options.isEditable !== true) return { state: s, handled: true, focus: 'search' };
  if (!visibleIds.length) return { state: s, handled: false, focus: null };
  const isNext = k === 'ArrowDown' || (k === 'ArrowRight' && options.grid === true);
  const isPrev = k === 'ArrowUp' || (k === 'ArrowLeft' && options.grid === true);
  if (isNext || isPrev || k === 'Home' || k === 'End') {
    const idx = s.selectedId ? visibleIds.indexOf(s.selectedId) : -1;
    let nextIdx;
    if (k === 'Home') nextIdx = 0;
    else if (k === 'End') nextIdx = visibleIds.length - 1;
    else if (isNext) nextIdx = idx < 0 ? 0 : Math.min(visibleIds.length - 1, idx + 1);
    else nextIdx = idx < 0 ? visibleIds.length - 1 : Math.max(0, idx - 1);
    const id = visibleIds[nextIdx];
    if (!id) return { state: s, handled: false, focus: null };
    return { state: discoverReducer(s, { type: 'discover.select', id }), handled: true, focus: `card:${id}` };
  }
  return { state: s, handled: false, focus: null };
}

/** Tools picker keyboard handling. Returns `{ state, handled, focus }`. */
export function toolsPickerKeydown(state, key, options = {}) {
  const s = createToolsPickerState(state);
  const k = asString(key);
  if (k === 'Escape' && s.open) return { state: { ...s, open: false }, handled: true, focus: 'trigger' };
  if (k === '/' && s.open && options.isEditable !== true) return { state: s, handled: true, focus: 'tools-search' };
  return { state: s, handled: false, focus: null };
}

/**
 * Map a clicked element's dataset (DOMStringMap subset) to a Discover reducer
 * action. Returns null for controls whose handler is host-owned (primary,
 * run-action, disconnect).
 */
export function discoverActionFromDataset(dataset = {}) {
  const d = dataset && typeof dataset === 'object' ? dataset : {};
  switch (asString(d.pdAction)) {
    case 'set-group': return { type: 'discover.setGroup', group: d.group ?? 'all' };
    case 'set-view': return { type: 'discover.setView', view: d.view };
    case 'set-layout': return { type: 'discover.setLayout', layout: d.layout };
    case 'set-query': return { type: 'discover.setQuery', query: d.query ?? '' };
    case 'clear-query': return { type: 'discover.clearQuery' };
    case 'clear-filters': return { type: 'discover.clearFilters' };
    case 'open': return { type: 'discover.select', id: d.pluginId ?? null };
    case 'close-detail': return { type: 'discover.closeDetail' };
    case 'favorite': return { type: 'discover.toggleFavorite', id: d.pluginId };
    default: return null;
  }
}

/** Map a clicked Tools picker dataset to a reducer action (host actions → null). */
export function toolsActionFromDataset(dataset = {}) {
  const d = dataset && typeof dataset === 'object' ? dataset : {};
  switch (asString(d.pdAction)) {
    case 'tools-toggle': return { type: 'tools.toggleOpen' };
    case 'tools-close': return { type: 'tools.close' };
    case 'tools-include': return { type: 'tools.include', tool: d.tool };
    case 'tools-exclude': return { type: 'tools.exclude', tool: d.tool };
    case 'tools-reset-tool': return { type: 'tools.resetTool', tool: d.tool };
    case 'tools-reset': return { type: 'tools.reset' };
    case 'tools-clear-restrictions': return { type: 'tools.clearRestrictions' };
    default: return null;
  }
}

// ---------------------------------------------------------------------------
// Theme-safe CSS (no fixed light/dark colours, no external assets)
// ---------------------------------------------------------------------------

/** Deterministic CSS for `.shall-pd` (Discover) and `.shall-pd-tools` (picker). */
export function pluginDiscoverCss() {
  return `
.shall-pd, .shall-pd-tools {
  --shall-pd-border: rgba(127,127,127,.30);
  --shall-pd-border-soft: rgba(127,127,127,.18);
  --shall-pd-surface: rgba(127,127,127,.06);
  --shall-pd-surface-strong: rgba(127,127,127,.14);
  color: inherit; font: inherit; line-height: 1.45; min-width: 0; max-width: 100%;
}
.shall-pd *, .shall-pd *::before, .shall-pd *::after,
.shall-pd-tools *, .shall-pd-tools *::before, .shall-pd-tools *::after { box-sizing: border-box; }
.shall-pd h1, .shall-pd h2, .shall-pd h3, .shall-pd h4,
.shall-pd-tools h2 { color: inherit; margin: 0; line-height: 1.25; }
.shall-pd p, .shall-pd-tools p { margin: 0; }
.shall-pd button, .shall-pd-tools button {
  font: inherit; color: inherit; background: transparent; border: 1px solid var(--shall-pd-border);
  border-radius: 9px; padding: 6px 10px; cursor: pointer; text-align: start; max-width: 100%;
}
.shall-pd button:hover:not(:disabled), .shall-pd-tools button:hover:not(:disabled) { background: var(--shall-pd-surface-strong); }
.shall-pd button[aria-pressed="true"], .shall-pd button.is-active,
.shall-pd-tools button[aria-pressed="true"] { background: var(--shall-pd-surface-strong); border-color: currentColor; }
.shall-pd button:disabled, .shall-pd-tools button:disabled { opacity: .55; cursor: not-allowed; }
.shall-pd :focus-visible, .shall-pd-tools :focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.shall-pd input, .shall-pd-tools input {
  font: inherit; color: inherit; background: var(--shall-pd-surface); border: 1px solid var(--shall-pd-border);
  border-radius: 9px; padding: 8px 10px; width: 100%; max-width: 100%; min-width: 0;
}
.shall-pd code, .shall-pd-tools code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .92em; overflow-wrap: anywhere; }
.shall-pd a { color: inherit; text-decoration: underline; overflow-wrap: anywhere; }
.shall-pd ul, .shall-pd-tools ul { margin: 0; padding: 0; list-style: none; }
.shall-pd-header { display: flex; flex-direction: column; gap: 10px; margin-bottom: 14px; min-width: 0; }
.shall-pd-title { font-size: 1.5rem; font-weight: 700; }
.shall-pd-subtitle, .shall-pd-muted, .shall-pd-section-desc { opacity: .68; font-size: .88rem; overflow-wrap: anywhere; }
.shall-pd-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; }
.shall-pd-search { display: flex; flex-direction: column; gap: 4px; flex: 1 1 240px; min-width: 0; }
.shall-pd-search-label { font-size: .8rem; font-weight: 600; opacity: .8; }
.shall-pd-views, .shall-pd-layouts, .shall-pd-chips { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.shall-pd-chip, .shall-pd-tab, .shall-pd-layout-btn { font-size: .85rem; white-space: nowrap; }
.shall-pd-chip-count { opacity: .7; font-variant-numeric: tabular-nums; margin-inline-start: 2px; }
.shall-pd-count { font-size: .85rem; opacity: .8; overflow-wrap: anywhere; }
.shall-pd-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; align-items: start; min-width: 0; }
.shall-pd-body--with-detail { grid-template-columns: minmax(0, 1fr) minmax(280px, 380px); }
.shall-pd-results { min-width: 0; }
.shall-pd-section { margin-bottom: 18px; min-width: 0; }
.shall-pd-section-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin-bottom: 8px; }
.shall-pd-section-title { font-size: 1.08rem; font-weight: 700; }
.shall-pd-section-count { font-size: .8rem; font-weight: 500; opacity: .65; margin-inline-start: 4px; }
.shall-pd-grid { display: grid; gap: 10px; min-width: 0; }
.shall-pd-grid--list { grid-template-columns: minmax(0, 1fr); }
.shall-pd-grid--grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); }
.shall-pd-card {
  display: flex; flex-direction: column; gap: 8px; min-width: 0; max-width: 100%;
  border: 1px solid var(--shall-pd-border-soft); border-radius: 14px; padding: 12px;
  background: var(--shall-pd-surface); overflow-wrap: anywhere; word-break: break-word;
}
.shall-pd-card-head { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
.shall-pd-card-heading { flex: 1 1 auto; min-width: 0; }
.shall-pd-icon {
  flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center;
  inline-size: 34px; block-size: 34px; border-radius: 9px; border: 1px solid var(--shall-pd-border);
  background: var(--shall-pd-surface-strong); font-weight: 700; line-height: 1; user-select: none;
}
.shall-pd-icon--lg { inline-size: 44px; block-size: 44px; font-size: 1.2rem; }
.shall-pd-icon[data-icon-bundled] { position: relative; overflow: hidden; }
.shall-pd-icon-img { position: absolute; inline-size: 1px; block-size: 1px; margin: 0; opacity: 0; pointer-events: none; }
.shall-pd-icon-glyph {
  position: absolute; inset: 6px; display: block; background-color: currentColor;
  -webkit-mask-image: var(--shall-pd-icon-url); mask-image: var(--shall-pd-icon-url);
  -webkit-mask-position: center; mask-position: center;
  -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat;
  -webkit-mask-size: contain; mask-size: contain;
}
.shall-pd-icon--lg .shall-pd-icon-glyph { inset: 9px; }
.shall-pd-icon[data-icon-bundled] .shall-pd-icon-fallback { display: none; }
.shall-pd-icon[data-icon-failed] .shall-pd-icon-glyph { display: none; }
.shall-pd-icon[data-icon-failed] .shall-pd-icon-fallback { display: inline; }
.shall-pd-card-title { font-size: 1rem; font-weight: 700; min-width: 0; }
.shall-pd-card-open { padding: 0; border: 0; background: transparent; font-weight: inherit; font-size: inherit; line-height: 1.25; text-align: start; text-decoration: underline; text-underline-offset: 2px; max-width: 100%; overflow-wrap: anywhere; }
.shall-pd-card-open:hover { background: transparent; }
.shall-pd-publisher { font-size: .8rem; opacity: .68; overflow-wrap: anywhere; }
.shall-pd-star { flex: 0 0 auto; padding: 2px 7px; line-height: 1.3; font-size: 1rem; }
.shall-pd-desc { font-size: .9rem; overflow-wrap: anywhere; }
.shall-pd-card-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: .82rem; align-items: center; }
.shall-pd-card-meta li { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
.shall-pd-meta-label { opacity: .65; font-size: .76rem; }
.shall-pd-card-state-detail { font-size: .8rem; opacity: .72; overflow-wrap: anywhere; }
.shall-pd-status {
  display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px;
  border: 1px solid var(--shall-pd-border); font-size: .78rem; font-weight: 600; line-height: 1.5;
  max-width: 100%; overflow-wrap: anywhere;
}
.shall-pd-status--warning { border-style: dashed; }
.shall-pd-status--danger { border-style: double; border-width: 3px; }
.shall-pd-status--neutral { opacity: .8; }
.shall-pd-pill { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--shall-pd-border-soft); font-size: .78rem; }
.shall-pd-cta { font-weight: 600; align-self: flex-start; }
.shall-pd-cta--setup, .shall-pd-cta--enable, .shall-pd-cta--retry, .shall-pd-cta--check { border-style: dashed; }
.shall-pd-btn { font-size: .85rem; }
.shall-pd-btn--quiet { border-color: var(--shall-pd-border-soft); }
.shall-pd-btn--danger { border-style: double; border-width: 3px; }
.shall-pd-detail {
  min-width: 0; max-width: 100%; border: 1px solid var(--shall-pd-border); border-radius: 14px;
  padding: 14px; background: var(--shall-pd-surface); display: flex; flex-direction: column; gap: 10px;
  overflow-wrap: anywhere; word-break: break-word;
}
.shall-pd-detail-head { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
.shall-pd-detail-heading { flex: 1 1 auto; min-width: 0; }
.shall-pd-detail-title { font-size: 1.18rem; font-weight: 700; overflow-wrap: anywhere; }
.shall-pd-eyebrow { font-size: .75rem; opacity: .65; text-transform: uppercase; letter-spacing: .04em; }
.shall-pd-detail-close { flex: 0 0 auto; padding: 2px 8px; }
.shall-pd-detail-badges { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.shall-pd-detail-desc { font-size: .92rem; }
.shall-pd-detail-state { font-size: .85rem; opacity: .82; }
.shall-pd-remedy { font-size: .85rem; border-inline-start: 3px solid var(--shall-pd-border); padding-inline-start: 8px; }
.shall-pd-detail-section { border-top: 1px solid var(--shall-pd-border-soft); padding-top: 9px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.shall-pd-detail-section h3 { font-size: .92rem; font-weight: 700; }
.shall-pd-subhead { font-size: .82rem; font-weight: 700; opacity: .8; margin: 4px 0 0; }
.shall-pd-list { display: flex; flex-direction: column; gap: 4px; font-size: .85rem; }
.shall-pd-list li { position: relative; padding-inline-start: 12px; overflow-wrap: anywhere; }
.shall-pd-list li::before { content: "•"; position: absolute; inset-inline-start: 0; opacity: .6; }
.shall-pd-actions { display: flex; flex-direction: column; gap: 8px; }
.shall-pd-action { display: flex; gap: 8px; align-items: flex-start; justify-content: space-between; border: 1px solid var(--shall-pd-border-soft); border-radius: 10px; padding: 8px; min-width: 0; }
.shall-pd-action-main { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 3px; }
.shall-pd-action-title { font-size: .87rem; font-weight: 600; }
.shall-pd-action-desc { font-size: .82rem; opacity: .8; }
.shall-pd-action-meta { font-size: .76rem; }
.shall-pd-action .shall-pd-btn { flex: 0 0 auto; }
.shall-pd-last-op { display: flex; flex-direction: column; gap: 4px; font-size: .85rem; }
.shall-pd-op-status { display: inline-flex; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--shall-pd-border); font-size: .76rem; font-weight: 600; }
.shall-pd-icon-credit { font-size: .74rem; opacity: .62; }
.shall-pd-empty { border: 1px dashed var(--shall-pd-border); border-radius: 14px; padding: 20px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.shall-pd-empty-title { font-size: 1.05rem; font-weight: 700; }
.shall-pd-empty-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.shall-pd-empty-suggest { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: .85rem; }
.shall-pd-footer { margin-top: 14px; }
.shall-pd-snapshot-note { font-size: .76rem; opacity: .62; overflow-wrap: anywhere; }
.shall-pd-tools { position: relative; min-width: 0; max-width: 100%; }
.shall-pd-tools-trigger { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
.shall-pd-badge { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; background: var(--shall-pd-surface-strong); font-size: .76rem; font-weight: 500; white-space: nowrap; }
.shall-pd-tools-panel {
  margin-top: 8px; border: 1px solid var(--shall-pd-border); border-radius: 14px; padding: 12px;
  background: var(--shall-pd-surface); display: flex; flex-direction: column; gap: 10px; min-width: 0; max-width: 100%;
  overflow-wrap: anywhere;
}
.shall-pd-tools-panel[hidden] { display: none !important; }
.shall-pd-tools-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.shall-pd-tools-title { font-size: 1rem; font-weight: 700; }
.shall-pd-tools-search { display: flex; flex-direction: column; gap: 4px; }
.shall-pd-tools-count { font-size: .82rem; opacity: .8; }
.shall-pd-tools-restrictions { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--shall-pd-border-soft); border-radius: 10px; padding: 8px; min-width: 0; }
.shall-pd-tools-restriction-text { font-size: .84rem; font-weight: 600; }
.shall-pd-restriction-parts { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: .8rem; }
.shall-pd-restriction-part { min-width: 0; overflow-wrap: anywhere; }
.shall-pd-restriction-part.is-restricted { font-weight: 700; }
.shall-pd-tools-list { display: flex; flex-direction: column; gap: 8px; max-height: 46vh; overflow-y: auto; min-width: 0; }
.shall-pd-tool { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start; justify-content: space-between; border: 1px solid var(--shall-pd-border-soft); border-radius: 10px; padding: 8px; min-width: 0; }
.shall-pd-tool-main { min-width: 0; flex: 1 1 200px; display: flex; flex-direction: column; gap: 3px; }
.shall-pd-tool-title { font-size: .87rem; font-weight: 600; }
.shall-pd-tool-name { font-weight: 400; opacity: .72; }
.shall-pd-tool-desc { font-size: .8rem; opacity: .82; }
.shall-pd-tool-meta { font-size: .75rem; }
.shall-pd-tool-controls { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.shall-pd-tool-controls .shall-pd-btn { font-size: .78rem; padding: 3px 8px; }
.shall-pd-tools-empty { border: 1px dashed var(--shall-pd-border); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 4px; font-size: .85rem; }
.shall-pd-tools-empty-title { font-weight: 600; }
.shall-pd-tools-foot { display: flex; justify-content: flex-start; }
@media (max-width: 860px) {
  .shall-pd-body--with-detail { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 520px) {
  .shall-pd-toolbar { flex-direction: column; align-items: stretch; }
  .shall-pd-views, .shall-pd-layouts { flex-wrap: wrap; }
  .shall-pd-card, .shall-pd-detail, .shall-pd-tools-panel { padding: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  .shall-pd *, .shall-pd-tools * { transition: none !important; animation: none !important; scroll-behavior: auto !important; }
}
`.trim();
}
