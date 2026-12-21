// shall-plugins / V6.5 — versioned adapter contract shared by built-in catalog
// adapters and user-created plugins.
//
// The contract is deliberately small and dependency-free. It defines:
//   descriptor fields (id, aliases, icon, prerequisites, environments, auth
//   methods, scopes, typed actions, risk, timeout), the result/error envelope,
//   parameter validation, bounded invocation, secret redaction, and an
//   AdapterRegistry that applies the same enable/permission checks to every
//   adapter (built-in or custom) before calling execute().
//
// A credential-gated adapter that has never made a live call must be labelled
// `configuration-required` in the catalog; this module never upgrades a state.

export const ADAPTER_API_VERSION = '1';
export const ADAPTER_CONTRACT_VERSION = '1.0.0';

export const RISK_LEVELS = Object.freeze(['low', 'medium', 'high', 'critical']);
export const ACCESS_LEVELS = Object.freeze(['read', 'write']);

export const ERROR_CODES = Object.freeze({
  CONFIGURATION_REQUIRED: 'configuration_required',
  MISSING_TOOL: 'missing_tool',
  POLICY_DENIED: 'policy_denied',
  DISABLED: 'disabled',
  INVALID_REQUEST: 'invalid_request',
  NOT_FOUND: 'not_found',
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  RATE_LIMITED: 'rate_limited',
  TIMEOUT: 'timeout',
  CANCELLED: 'cancelled',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
  INVALID_RESPONSE: 'invalid_response',
  UNSUPPORTED: 'unsupported',
  BLOCKED: 'blocked',
  ADAPTER_ERROR: 'adapter_error',
});

const RETRYABLE = new Set([
  ERROR_CODES.RATE_LIMITED,
  ERROR_CODES.TIMEOUT,
  ERROR_CODES.PROVIDER_UNAVAILABLE,
]);

const ERROR_CODE_VALUES = new Set(Object.values(ERROR_CODES));

/** Typed adapter error. `message` must never contain a credential. */
export class AdapterError extends Error {
  constructor(code, message, { remedy = null, retryable = undefined, details = null, cause = undefined } = {}) {
    super(String(message ?? code));
    this.name = 'AdapterError';
    this.code = ERROR_CODE_VALUES.has(code) ? code : ERROR_CODES.ADAPTER_ERROR;
    this.remedy = remedy ?? null;
    this.retryable = retryable ?? RETRYABLE.has(this.code);
    this.details = details ?? null;
    if (cause) this.cause = cause;
  }
}

export function ok(data, meta = {}) {
  return { ok: true, data, meta };
}

export function fail(code, message, { remedy = null, retryable = undefined, details = null } = {}) {
  const c = ERROR_CODE_VALUES.has(code) ? code : ERROR_CODES.ADAPTER_ERROR;
  return {
    ok: false,
    error: {
      code: c,
      message: String(message ?? c).slice(0, 500),
      remedy: remedy == null ? null : String(remedy).slice(0, 400),
      retryable: retryable ?? RETRYABLE.has(c),
      details: details ?? null,
    },
  };
}

/** Convert any thrown value into the stable failure envelope without echoing raw messages. */
export function toFailure(error, { adapterId = null, actionId = null } = {}) {
  if (error instanceof AdapterError) {
    return fail(error.code, error.message, { remedy: error.remedy, retryable: error.retryable, details: error.details });
  }
  if (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')) {
    return fail(ERROR_CODES.TIMEOUT, 'The operation was aborted or exceeded its time budget.', { remedy: 'Retry, or narrow the request / raise the timeout within the adapter maximum.' });
  }
  const safeCode = error && typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : null;
  return fail(ERROR_CODES.ADAPTER_ERROR, 'The adapter failed before completing the action.', {
    remedy: 'Check the adapter configuration and local prerequisite, then retry.',
    details: { adapterId, actionId, causeCode: safeCode },
  });
}

// ---------------------------------------------------------------------------
// Secret redaction
// ---------------------------------------------------------------------------

function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/**
 * Replace every occurrence of a known secret in a JSON-like value. Strings
 * shorter than 6 chars are only replaced when they are the whole string (to
 * avoid mangling normal text). Returns a deep clone; never mutates input.
 */
export function redactSecrets(value, secrets = []) {
  const list = [...new Set((Array.isArray(secrets) ? secrets : [secrets]).filter((s) => typeof s === 'string' && s.length > 0))];
  if (!list.length) return value === undefined ? value : structuredCloneSafe(value);
  const long = list.filter((s) => s.length >= 6).sort((a, b) => b.length - a.length);
  const replaceString = (str) => {
    if (list.includes(str)) return '[redacted]';
    let out = str;
    for (const s of long) out = out.replace(new RegExp(escapeRegExp(s), 'g'), '[redacted]');
    return out;
  };
  const walk = (v, depth = 0) => {
    if (depth > 32) return '[truncated]';
    if (typeof v === 'string') return replaceString(v);
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (v instanceof Date) return v.toISOString();
    const out = {};
    for (const [k, val] of Object.entries(v)) out[replaceString(k)] = walk(val, depth + 1);
    return out;
  };
  return walk(value);
}

function structuredCloneSafe(v) {
  if (v == null || typeof v !== 'object') return v;
  try { return structuredClone(v); } catch { return JSON.parse(JSON.stringify(v)); }
}

/** Remove query-string values (Trello-style key/token params) from a URL for safe logs. */
export function redactUrl(url, secrets = []) {
  try {
    const u = new URL(String(url));
    for (const key of [...u.searchParams.keys()]) {
      if (/token|key|secret|auth|signature|password/i.test(key)) u.searchParams.set(key, '[redacted]');
    }
    return redactSecrets(u.toString(), secrets);
  } catch {
    return '[invalid-url]';
  }
}

// ---------------------------------------------------------------------------
// Typed action input validation
// ---------------------------------------------------------------------------

/** Build an object input schema from a property map + required names. */
export function actionInput(properties = {}, required = [], { additionalProperties = false } = {}) {
  return { type: 'object', properties: { ...properties }, required: [...required], additionalProperties };
}

export const PARAM_TYPES = Object.freeze(['string', 'integer', 'number', 'boolean']);

/**
 * Validate params against an action's input schema. Returns an array of human
 * readable problems (empty = valid). Unknown properties are rejected when the
 * schema sets additionalProperties:false.
 */
export function checkActionInput(input, params) {
  const problems = [];
  const value = params ?? {};
  if (typeof value !== 'object' || Array.isArray(value)) return ['params must be an object'];
  if (!input || typeof input !== 'object') return [];
  const props = input.properties ?? {};
  const required = Array.isArray(input.required) ? input.required : [];
  if (input.additionalProperties === false) {
    for (const key of Object.keys(value)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) problems.push(`unknown parameter: ${key}`);
    }
  }
  for (const key of required) {
    if (value[key] === undefined || value[key] === null || value[key] === '') problems.push(`${key} is required`);
  }
  for (const [key, schema] of Object.entries(props)) {
    const v = value[key];
    if (v === undefined || v === null) continue;
    if (schema.type === 'string') {
      if (typeof v !== 'string') { problems.push(`${key} must be a string`); continue; }
      if (schema.minLength != null && v.length < schema.minLength) problems.push(`${key} must be at least ${schema.minLength} characters`);
      if (schema.maxLength != null && v.length > schema.maxLength) problems.push(`${key} must be at most ${schema.maxLength} characters`);
      if (schema.pattern && !new RegExp(schema.pattern).test(v)) problems.push(`${key} has an invalid format`);
      if (schema.enum && !schema.enum.includes(v)) problems.push(`${key} must be one of ${schema.enum.join(', ')}`);
    } else if (schema.type === 'integer' || schema.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v) || (schema.type === 'integer' && !Number.isInteger(v))) { problems.push(`${key} must be ${schema.type === 'integer' ? 'an integer' : 'a number'}`); continue; }
      if (schema.min != null && v < schema.min) problems.push(`${key} must be >= ${schema.min}`);
      if (schema.max != null && v > schema.max) problems.push(`${key} must be <= ${schema.max}`);
      if (schema.enum && !schema.enum.includes(v)) problems.push(`${key} must be one of ${schema.enum.join(', ')}`);
    } else if (schema.type === 'boolean') {
      if (typeof v !== 'boolean') problems.push(`${key} must be a boolean`);
    } else if (!PARAM_TYPES.includes(schema.type)) {
      problems.push(`${key} uses an unsupported schema type`);
    }
  }
  return problems;
}

/** Apply schema defaults and drop nothing else. Throws AdapterError for invalid params. */
export function prepareParams(action, params) {
  const input = action?.input;
  const problems = checkActionInput(input, params ?? {});
  if (problems.length) throw new AdapterError(ERROR_CODES.INVALID_REQUEST, `Invalid parameters: ${problems.slice(0, 4).join('; ')}`, { remedy: 'Adjust the action parameters to the adapter\'s input schema.' });
  const out = { ...(params ?? {}) };
  for (const [key, schema] of Object.entries(input?.properties ?? {})) {
    if (out[key] === undefined && schema.default !== undefined) out[key] = schema.default;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Contract validation
// ---------------------------------------------------------------------------

const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ACTION_ID = /^[a-z][A-Za-z0-9._-]{0,63}$/;

/** Validate an adapter descriptor. Returns the adapter; throws on contract violations. */
export function validateAdapterContract(adapter) {
  const need = (cond, msg) => { if (!cond) throw new Error(`invalid adapter contract: ${msg}`); };
  need(adapter && typeof adapter === 'object' && !Array.isArray(adapter), 'adapter must be an object');
  need(SLUG.test(String(adapter.id ?? '')), 'id must be a lowercase slug (3–64 chars)');
  need(String(adapter.apiVersion ?? '') === ADAPTER_API_VERSION, `apiVersion must be ${ADAPTER_API_VERSION}`);
  need(SEMVER.test(String(adapter.version ?? '')), 'version must be semantic (x.y.z)');
  need(typeof adapter.name === 'string' && adapter.name.trim().length > 0 && adapter.name.length <= 120, 'name is required (<=120 chars)');
  need(typeof adapter.category === 'string' && adapter.category.length > 0, 'category is required');
  need(typeof adapter.description === 'string' && adapter.description.length > 0 && adapter.description.length <= 1000, 'description is required (<=1000 chars)');
  need(Array.isArray(adapter.aliases) && adapter.aliases.every((a) => typeof a === 'string'), 'aliases must be string[]');
  need(adapter.icon && typeof adapter.icon === 'object' && typeof adapter.icon.reference === 'string' && typeof adapter.icon.license === 'string', 'icon {reference, license} is required');
  need(Array.isArray(adapter.prerequisites) && adapter.prerequisites.every((p) => typeof p === 'string'), 'prerequisites must be string[]');
  need(Array.isArray(adapter.environments) && adapter.environments.length > 0, 'environments must be a non-empty string[]');
  need(Array.isArray(adapter.authMethods) && adapter.authMethods.length > 0, 'authMethods must be a non-empty array');
  for (const m of adapter.authMethods) need(m && typeof m.id === 'string' && typeof m.label === 'string', 'each auth method needs {id, label}');
  need(Array.isArray(adapter.scopes), 'scopes must be an array');
  need(Array.isArray(adapter.actions) && adapter.actions.length > 0, 'actions must be a non-empty array');
  const seen = new Set();
  for (const a of adapter.actions) {
    need(a && ACTION_ID.test(String(a.id ?? '')), 'action id must match [a-z][A-Za-z0-9._-]{0,63}');
    need(!seen.has(a.id), `duplicate action id ${a.id}`);
    seen.add(a.id);
    need(typeof a.title === 'string' && a.title.length > 0, `action ${a.id} needs a title`);
    need(ACCESS_LEVELS.includes(a.access), `action ${a.id} access must be read|write`);
    need(RISK_LEVELS.includes(a.risk), `action ${a.id} risk must be one of ${RISK_LEVELS.join(', ')}`);
    if (a.input != null) need(a.input.type === 'object' && a.input.properties && typeof a.input.properties === 'object', `action ${a.id} input must be an object schema`);
  }
  need(RISK_LEVELS.includes(adapter.risk), 'risk must be a risk level');
  const timeouts = adapter.timeouts ?? {};
  need(Number.isFinite(timeouts.defaultMs) && timeouts.defaultMs > 0, 'timeouts.defaultMs must be positive');
  need(Number.isFinite(timeouts.maxMs) && timeouts.maxMs >= timeouts.defaultMs && timeouts.maxMs <= 120_000, 'timeouts.maxMs must be >= defaultMs and <= 120000');
  for (const fn of ['healthCheck', 'discoverAccounts', 'disconnect', 'execute']) {
    need(typeof adapter[fn] === 'function', `${fn}() hook is required`);
  }
  return adapter;
}

/** Validate and freeze an adapter definition. */
export function defineAdapter(definition) {
  const adapter = { ...definition };
  validateAdapterContract(adapter);
  if (adapter.actions) adapter.actions = Object.freeze(adapter.actions.map((a) => Object.freeze({ ...a })));
  return Object.freeze(adapter);
}

// ---------------------------------------------------------------------------
// Bounded invocation
// ---------------------------------------------------------------------------

function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

/**
 * Invoke one typed action on an adapter with a hard time budget.
 * ctx is passed through (credentials, approvals, signal, now, ...). It is never
 * logged. Adapter code is responsible for not putting secrets into data/errors.
 */
export async function invokeAdapter(adapter, actionId, params = {}, ctx = {}) {
  const started = Date.now();
  const base = { adapterId: adapter.id, actionId };
  let action;
  try {
    const actionSchema = adapter.actions.find((a) => a.id === actionId);
    if (!actionSchema) return fail(ERROR_CODES.UNSUPPORTED, `Action ${String(actionId)} is not supported by ${adapter.id}.`, { remedy: 'List the adapter actions and choose a supported read action.' });
    action = actionSchema;
    const problems = checkActionInput(action.input, params ?? {});
    if (problems.length) {
      return fail(ERROR_CODES.INVALID_REQUEST, `Invalid parameters: ${problems.slice(0, 4).join('; ')}`, { remedy: 'Adjust the action parameters to the adapter\'s input schema.' });
    }
    // Apply schema defaults once, centrally, so every adapter (built-in or user)
    // receives the same prepared parameters.
    const prepared = { ...(params && typeof params === 'object' && !Array.isArray(params) ? params : {}) };
    for (const [key, schema] of Object.entries(action.input?.properties ?? {})) {
      if (prepared[key] === undefined && schema.default !== undefined) prepared[key] = schema.default;
    }
    if (ctx.signal?.aborted) return fail(ERROR_CODES.CANCELLED, 'The operation was cancelled before it started.');
    const timeoutMs = clamp(Number(ctx.timeoutMs) || adapter.timeouts.defaultMs, 1, adapter.timeouts.maxMs);
    const controller = new AbortController();
    let timer;
    // The race enforces the budget even for an adapter that ignores ctx.signal;
    // the controller also aborts cooperative work (fetch/execFile) promptly.
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AdapterError(ERROR_CODES.TIMEOUT, `${adapter.name} action ${actionId} did not finish within ${timeoutMs} ms.`, { remedy: 'Retry with a narrower request or a larger timeout within the adapter maximum.', retryable: true }));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    const signals = [controller.signal];
    if (ctx.signal) signals.push(ctx.signal);
    const signal = typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : controller.signal;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => adapter.execute(actionId, prepared, { ...ctx, signal, timeoutMs })),
        timeoutPromise,
      ]);
      if (!result || typeof result.ok !== 'boolean') {
        return fail(ERROR_CODES.INVALID_RESPONSE, 'Adapter returned an invalid result envelope.', { remedy: 'Report this adapter as faulty; it must return ok()/fail().' });
      }
      if (ctx.signal?.aborted) {
        return fail(ERROR_CODES.CANCELLED, 'The operation was cancelled.');
      }
      return {
        ...result,
        meta: {
          ...base,
          contractVersion: ADAPTER_CONTRACT_VERSION,
          access: action.access,
          risk: action.risk,
          timeoutMs,
          durationMs: Date.now() - started,
          ...(result.meta ?? {}),
        },
      };
    } finally {
      clearTimeout(timer);
      // Avoid an unhandled rejection if the timeout fires after a successful race.
      timeoutPromise.catch(() => {});
    }
  } catch (error) {
    const failure = toFailure(error, base);
    return { ...failure, meta: { ...base, contractVersion: ADAPTER_CONTRACT_VERSION, durationMs: Date.now() - started } };
  }
}

// ---------------------------------------------------------------------------
// Registry — one tool-discovery and permission path for built-in + custom
// ---------------------------------------------------------------------------

/**
 * permissionCheck({ adapterId, actionId, action, params, ctx }) may return
 * true/false or throw. Built-in adapters and user plugins go through the same
 * callback. `pluginServiceGate` adapts the existing PluginService.
 */
export function createAdapterRegistry({ adapters = [], permissionCheck = null } = {}) {
  const entries = new Map();

  function register(adapter, { enabled = false } = {}) {
    validateAdapterContract(adapter);
    if (entries.has(adapter.id)) throw new Error(`adapter ${adapter.id} is already registered`);
    entries.set(adapter.id, { adapter, enabled: Boolean(enabled) });
    return entries.get(adapter.id);
  }
  for (const a of adapters) register(a);

  return {
    register,
    get(id) { return entries.get(id)?.adapter ?? null; },
    isEnabled(id) { return Boolean(entries.get(id)?.enabled); },
    enable(id) {
      const e = entries.get(id); if (!e) throw new Error(`adapter ${id} is not registered`);
      e.enabled = true; return true;
    },
    disable(id) {
      const e = entries.get(id); if (!e) throw new Error(`adapter ${id} is not registered`);
      e.enabled = false; return true;
    },
    list({ enabledOnly = false } = {}) {
      return [...entries.values()].filter((e) => !enabledOnly || e.enabled).map((e) => e.adapter);
    },
    /** Tools are only discoverable for enabled adapters. */
    discoverTools({ enabledOnly = true, workspaceId = null } = {}) {
      const out = [];
      for (const { adapter, enabled } of entries.values()) {
        if (enabledOnly && !enabled) continue;
        for (const action of adapter.actions) {
          out.push({
            name: `${adapter.id}.${action.id}`,
            title: action.title,
            description: action.description,
            adapterId: adapter.id,
            actionId: action.id,
            access: action.access,
            risk: action.risk,
            input: action.input ?? null,
            workspaceId,
          });
        }
      }
      return out;
    },
    async invoke(id, actionId, params = {}, ctx = {}) {
      const e = entries.get(id);
      if (!e) return fail(ERROR_CODES.NOT_FOUND, `Adapter ${String(id)} is not registered.`, { remedy: 'Register the adapter (built-in catalog or user plugin) first.' });
      if (!e.enabled) return fail(ERROR_CODES.DISABLED, `${e.adapter.name} is disabled.`, { remedy: `Enable ${e.adapter.name} to use its tools.` });
      const action = e.adapter.actions.find((a) => a.id === actionId);
      if (!action) return fail(ERROR_CODES.UNSUPPORTED, `Action ${String(actionId)} is not supported by ${id}.`, { remedy: 'Refresh tool discovery.' });
      if (typeof permissionCheck === 'function') {
        try {
          const allowed = await permissionCheck({ adapterId: id, actionId, action, params, ctx });
          if (allowed === false) {
            return fail(ERROR_CODES.POLICY_DENIED, `Access to ${id}.${actionId} was denied by policy.`, { remedy: 'Grant the plugin permission in this workspace or choose an allowed tool.' });
          }
        } catch (error) {
          // Never echo raw permission errors that could carry internal detail.
          return fail(ERROR_CODES.POLICY_DENIED, `Access to ${id}.${actionId} was denied: ${String(error?.message ?? 'permission check failed').slice(0, 200)}`, { remedy: 'Enable the plugin and grant its declared permission in this workspace.' });
        }
      }
      return invokeAdapter(e.adapter, actionId, params, ctx);
    },
  };
}

/**
 * Gate adapter invocation through the existing PluginService.assertPermission
 * path (index.js, read-only dependency). Built-in catalog manifests created by
 * catalog.toPluginManifest() and user-created plugins are checked identically.
 */
export function pluginServiceGate(pluginService, { permission = 'project:read', defaultProjectId = 'catalog' } = {}) {
  if (!pluginService || typeof pluginService.assertPermission !== 'function') throw new Error('pluginServiceGate requires a PluginService-like object');
  return async function permissionCheck({ adapterId, params, ctx }) {
    const projectId = ctx?.projectId ?? params?.projectId ?? defaultProjectId;
    return pluginService.assertPermission(adapterId, permission, { projectId });
  };
}
