// Local Ollama runtime management building blocks.
//
// This module talks only to loopback Ollama HTTP(S) endpoints. It never reads or
// writes model files directly: model removal is delegated to Ollama's own
// DELETE /api/delete route and only after explicit exact-name confirmation.

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const MODEL_NAME_PATTERN = /^[A-Za-z0-9._:/@-]+$/;

export const RUNTIME_LIMITS = Object.freeze({
  minContextWindow: 512,
  maxContextWindow: 262144,
  maxKeepAliveSeconds: 7 * 24 * 60 * 60,
  maxKeepAliveStringLength: 32,
  maxModelNameLength: 256,
  maxTimeoutMs: 2_147_483_647,
});

export const RUNTIME_STATUS = Object.freeze({
  RUNNING: 'running',
  DEGRADED: 'degraded',
  UNREACHABLE: 'unreachable',
});

// Request timeout defaults for the loopback Ollama client. Read-only probes
// must fail fast (health checks, /api/ps, /api/tags), but a cold model load is
// a long-running /api/generate call: starting llama-server for even a tiny
// model can take longer than the 5 s probe timeout on a busy host. The load
// path therefore has its own longer default and a per-client override.
export const RUNTIME_DEFAULTS = Object.freeze({
  timeoutMs: 5000,
  loadTimeoutMs: 60_000,
});

/** Error shape exposed by this module: { code, message, status? }. */
export class RuntimeManagementError extends Error {
  constructor(code, message, { status, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'RuntimeManagementError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }

  toJSON() {
    return this.status === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, status: this.status };
  }
}

function invalidEndpoint(message) {
  return new RuntimeManagementError('invalid_endpoint', message);
}

/**
 * Validate a loopback-only Ollama base URL and return a copy of the parsed URL.
 *
 * Accepted hostnames after URL normalisation are exactly 127.0.0.1, localhost
 * and [::1]. Credentials/userinfo, query strings, fragments and non-origin paths
 * are rejected. Only http: and https: are accepted.
 */
export function assertLoopbackEndpoint(urlOrEndpoint) {
  let parsed;
  if (urlOrEndpoint instanceof URL) {
    parsed = new URL(urlOrEndpoint.href);
  } else if (typeof urlOrEndpoint === 'string') {
    try {
      parsed = new URL(urlOrEndpoint.trim());
    } catch {
      throw invalidEndpoint('Ollama endpoint must be a valid absolute http(s) URL');
    }
  } else {
    throw invalidEndpoint('Ollama endpoint must be a URL or URL string');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw invalidEndpoint(`Ollama endpoint must use http or https (got ${parsed.protocol || 'no protocol'})`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw invalidEndpoint(
      `Ollama endpoint must be loopback-only: hostname must be exactly 127.0.0.1, localhost or [::1] (got ${parsed.hostname || 'none'})`,
    );
  }

  const serialized = typeof urlOrEndpoint === 'string' ? urlOrEndpoint.trim() : parsed.href;
  const authority = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(serialized)?.[1] ?? '';
  if (parsed.username || parsed.password || authority.includes('@')) {
    throw invalidEndpoint('Ollama endpoint must not include credentials or other userinfo');
  }
  if (parsed.search || serialized.includes('?')) {
    throw invalidEndpoint('Ollama endpoint must not include a query string');
  }
  if (parsed.hash || serialized.includes('#')) {
    throw invalidEndpoint('Ollama endpoint must not include a fragment');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw invalidEndpoint('Ollama endpoint must be an origin-only base URL (no path)');
  }

  return parsed;
}

function assertModelName(name) {
  if (
    typeof name !== 'string'
    || name.length === 0
    || name.length > RUNTIME_LIMITS.maxModelNameLength
    || !MODEL_NAME_PATTERN.test(name)
  ) {
    throw new RuntimeManagementError(
      'invalid_model_name',
      `Invalid model name: must be 1-${RUNTIME_LIMITS.maxModelNameLength} characters from [A-Za-z0-9._:/@-]`,
    );
  }
  return name;
}

function assertContextWindow(contextWindow) {
  if (
    !Number.isInteger(contextWindow)
    || contextWindow < RUNTIME_LIMITS.minContextWindow
    || contextWindow > RUNTIME_LIMITS.maxContextWindow
  ) {
    throw new RuntimeManagementError(
      'invalid_context_window',
      `contextWindow must be an integer between ${RUNTIME_LIMITS.minContextWindow} and ${RUNTIME_LIMITS.maxContextWindow}`,
    );
  }
  return contextWindow;
}

const DURATION_UNIT_SECONDS = {
  ns: 1e-9,
  us: 1e-6,
  'µs': 1e-6,
  'μs': 1e-6,
  ms: 1e-3,
  s: 1,
  m: 60,
  h: 3600,
};

function parseDurationStringSeconds(value) {
  if (value === '0') return 0;
  let index = 0;
  let seconds = 0;
  while (index < value.length) {
    const part = /^(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/.exec(value.slice(index));
    if (!part) return null;
    index += part[0].length;
    seconds += Number(part[1]) * DURATION_UNIT_SECONDS[part[2]];
  }
  return Number.isFinite(seconds) ? seconds : null;
}

function assertKeepAlive(keepAlive) {
  if (typeof keepAlive === 'number') {
    if (!Number.isFinite(keepAlive) || keepAlive < 0 || keepAlive > RUNTIME_LIMITS.maxKeepAliveSeconds) {
      throw new RuntimeManagementError(
        'invalid_keep_alive',
        `keepAlive number must be between 0 and ${RUNTIME_LIMITS.maxKeepAliveSeconds} seconds (indefinite negative values are not allowed)`,
      );
    }
    return keepAlive;
  }
  if (typeof keepAlive === 'string') {
    const seconds = keepAlive.length === 0 || keepAlive.length > RUNTIME_LIMITS.maxKeepAliveStringLength
      ? null
      : parseDurationStringSeconds(keepAlive);
    if (seconds === null || seconds > RUNTIME_LIMITS.maxKeepAliveSeconds) {
      throw new RuntimeManagementError(
        'invalid_keep_alive',
        `keepAlive string must be a non-negative Ollama/Go duration (for example "10m" or "1h30m"), up to ${RUNTIME_LIMITS.maxKeepAliveStringLength} characters and ${RUNTIME_LIMITS.maxKeepAliveSeconds} seconds`,
      );
    }
    return keepAlive;
  }
  throw new RuntimeManagementError('invalid_keep_alive', 'keepAlive must be a bounded number of seconds or a duration string');
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function nonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveInteger(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function stringList(value) {
  if (!Array.isArray(value)) return null;
  return value.filter((item) => typeof item === 'string' && item.length > 0);
}

function mapModelDetails(details) {
  if (!isRecord(details)) return null;
  const mapped = {};
  const copyString = (sourceKey, targetKey) => {
    const value = nonEmptyString(details[sourceKey]);
    if (value !== null) mapped[targetKey] = value;
  };
  copyString('parent_model', 'parentModel');
  copyString('format', 'format');
  copyString('family', 'family');
  copyString('parameter_size', 'parameterSize');
  copyString('quantization_level', 'quantization');
  copyString('runner', 'runner');

  const families = stringList(details.families);
  if (families !== null) mapped.families = families;
  const contextLength = positiveInteger(details.context_length);
  if (contextLength !== null) mapped.contextLength = contextLength;
  return Object.keys(mapped).length > 0 ? mapped : null;
}

function parseModelInfoContext(modelInfo) {
  if (!isRecord(modelInfo)) return null;
  const preferred = [];
  const architecture = nonEmptyString(modelInfo['general.architecture']);
  if (architecture !== null) {
    preferred.push(`${architecture}.context_length`, `${architecture}.context_window`);
  }
  preferred.push('general.context_length', 'general.context_window', 'context_length', 'context_window');

  for (const key of new Set(preferred)) {
    const value = positiveInteger(modelInfo[key]);
    if (value !== null) return { value, source: `model_info.${key}` };
  }
  for (const key of Object.keys(modelInfo).sort()) {
    if (!/(?:^|\.)context_(?:length|window)$/.test(key)) continue;
    const value = positiveInteger(modelInfo[key]);
    if (value !== null) return { value, source: `model_info.${key}` };
  }
  return null;
}

function parseNumCtx(parameters) {
  if (typeof parameters !== 'string') return null;
  for (const rawLine of parameters.split(/\r?\n/)) {
    const match = /^num_ctx(?:\s+|[:=]\s*)["']?(\d+(?:\.\d+)?)["']?$/.exec(rawLine.trim());
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isInteger(value) && value > 0) return value;
  }
  return null;
}

function summarizeGenerate(name, data, { contextWindow = null, keepAlive = null } = {}) {
  const done = data.done === true;
  return {
    name,
    reached: done,
    done,
    doneReason: nonEmptyString(data.done_reason) ?? null,
    model: nonEmptyString(data.model) ?? null,
    contextWindow,
    keepAlive,
  };
}

function errorInfo(error) {
  if (error instanceof RuntimeManagementError) return error.toJSON();
  return {
    code: 'ollama/unexpected',
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Create a loopback-only Ollama runtime client.
 *
 * Every method uses the injected fetch implementation and a per-request
 * AbortSignal.timeout. Read-only calls use `timeoutMs` (default 5 s);
 * `loadModel()` uses `loadTimeoutMs` (default 60 s) because a cold local model
 * load starts llama-server and can outlast a normal probe. No method touches
 * the filesystem; there is no pull/download implementation in this module.
 */
export function createOllamaRuntimeClient({
  endpoint = 'http://127.0.0.1:11434',
  fetchImpl = globalThis.fetch,
  timeoutMs = RUNTIME_DEFAULTS.timeoutMs,
  loadTimeoutMs = RUNTIME_DEFAULTS.loadTimeoutMs,
  now = Date.now,
} = {}) {
  const parsedEndpoint = assertLoopbackEndpoint(endpoint);
  const baseUrl = parsedEndpoint.origin;

  if (typeof fetchImpl !== 'function') {
    throw new RuntimeManagementError('invalid_fetch_impl', 'fetchImpl must be a function');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > RUNTIME_LIMITS.maxTimeoutMs) {
    throw new RuntimeManagementError(
      'invalid_timeout',
      `timeoutMs must be an integer between 1 and ${RUNTIME_LIMITS.maxTimeoutMs}`,
    );
  }
  if (!Number.isInteger(loadTimeoutMs) || loadTimeoutMs < 1 || loadTimeoutMs > RUNTIME_LIMITS.maxTimeoutMs) {
    throw new RuntimeManagementError(
      'invalid_timeout',
      `loadTimeoutMs must be an integer between 1 and ${RUNTIME_LIMITS.maxTimeoutMs}`,
    );
  }
  if (typeof now !== 'function') {
    throw new RuntimeManagementError('invalid_now', 'now must be a function returning epoch milliseconds');
  }

  function timeoutError(method, path, timeoutForError, cause) {
    return new RuntimeManagementError(
      'ollama/timeout',
      `Ollama ${method} ${path} timed out after ${timeoutForError} ms`,
      { cause },
    );
  }

  function invalidResponse(method, path, detail, status) {
    return new RuntimeManagementError(
      'ollama/invalid-response',
      `Ollama ${method} ${path} returned an unexpected response: ${detail}`,
      status === undefined ? {} : { status },
    );
  }

  function serverErrorDetail(text) {
    if (!text) return '';
    try {
      const data = JSON.parse(text);
      if (isRecord(data)) {
        if (typeof data.error === 'string' && data.error.trim()) return data.error.trim();
        if (typeof data.message === 'string' && data.message.trim()) return data.message.trim();
      }
    } catch {
      // fall through to plain text
    }
    return text.trim().replace(/\s+/g, ' ').slice(0, 300);
  }

  async function request(method, path, { body, allowEmpty = false, timeout = timeoutMs } = {}) {
    const requestTimeoutMs = timeout;
    const signal = AbortSignal.timeout(requestTimeoutMs);
    const init = { method, signal };
    if (body !== undefined) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, init);
    } catch (cause) {
      if (cause instanceof RuntimeManagementError) throw cause;
      if (signal.aborted || cause?.name === 'TimeoutError' || cause?.name === 'AbortError') {
        throw timeoutError(method, path, requestTimeoutMs, cause);
      }
      throw new RuntimeManagementError(
        'ollama/network',
        `Ollama ${method} ${path} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }

    if (!isRecord(response) || typeof response.ok !== 'boolean' || typeof response.status !== 'number') {
      throw invalidResponse(method, path, 'fetch did not return a Response-like object');
    }

    let text;
    try {
      text = typeof response.text === 'function' ? await response.text() : '';
    } catch (cause) {
      if (signal.aborted || cause?.name === 'TimeoutError' || cause?.name === 'AbortError') {
        throw timeoutError(method, path, requestTimeoutMs, cause);
      }
      if (response.ok) {
        throw invalidResponse(method, path, 'response body could not be read', response.status);
      }
      // The status is already known. Still surface the non-2xx response as
      // ollama/http-<status> if its error body cannot be read.
      text = '';
    }

    if (!response.ok) {
      const detail = serverErrorDetail(text);
      throw new RuntimeManagementError(
        `ollama/http-${response.status}`,
        `Ollama ${method} ${path} failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
        { status: response.status },
      );
    }

    if (typeof text !== 'string') text = '';
    if (text.trim() === '') {
      if (allowEmpty) return { status: response.status, data: null };
      throw invalidResponse(method, path, 'empty response body', response.status);
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw invalidResponse(method, path, 'body was not valid JSON', response.status);
    }
    return { status: response.status, data };
  }

  async function version() {
    const { data, status } = await request('GET', '/api/version');
    if (!isRecord(data) || nonEmptyString(data.version) === null) {
      throw invalidResponse('GET', '/api/version', 'missing string "version"', status);
    }
    return data.version;
  }

  async function listInstalledModels() {
    const { data, status } = await request('GET', '/api/tags');
    if (!isRecord(data) || !Array.isArray(data.models)) {
      throw invalidResponse('GET', '/api/tags', 'missing "models" array', status);
    }
    return data.models.map((model, index) => {
      if (!isRecord(model)) {
        throw invalidResponse('GET', '/api/tags', `models[${index}] is not an object`, status);
      }
      const details = mapModelDetails(model.details);
      return {
        name: nonEmptyString(model.name) ?? nonEmptyString(model.model) ?? null,
        sizeBytes: nonNegativeNumber(model.size),
        digest: nonEmptyString(model.digest) ?? null,
        modifiedAt: nonEmptyString(model.modified_at) ?? null,
        quantization: details?.quantization ?? nonEmptyString(model.quantization_level) ?? null,
        details,
        capabilities: stringList(model.capabilities),
      };
    });
  }

  async function showModel(name) {
    assertModelName(name);
    const { data, status } = await request('POST', '/api/show', { body: { name } });
    if (!isRecord(data)) {
      throw invalidResponse('POST', '/api/show', 'expected a JSON object', status);
    }

    const details = isRecord(data.details) ? data.details : null;
    const modelInfo = isRecord(data.model_info)
      ? data.model_info
      : (isRecord(data.modelInfo) ? data.modelInfo : null);

    const modelInfoContext = parseModelInfoContext(modelInfo);
    const configuredContextWindow = parseNumCtx(data.parameters);
    const detailsContext = positiveInteger(details?.context_length);
    let contextWindow = null;
    let contextWindowSource = null;
    if (modelInfoContext !== null) {
      contextWindow = modelInfoContext.value;
      contextWindowSource = modelInfoContext.source;
    } else if (configuredContextWindow !== null) {
      contextWindow = configuredContextWindow;
      contextWindowSource = 'parameters.num_ctx';
    } else if (detailsContext !== null) {
      contextWindow = detailsContext;
      contextWindowSource = 'details.context_length';
    }

    const quantization = nonEmptyString(details?.quantization_level)
      ?? nonEmptyString(details?.quantizationLevel)
      ?? null;
    const parameterSize = nonEmptyString(details?.parameter_size)
      ?? nonEmptyString(details?.parameterSize)
      ?? null;
    let families = stringList(details?.families);
    if ((families === null || families.length === 0) && nonEmptyString(details?.family) !== null) {
      families = [details.family];
    }
    const capabilities = stringList(data.capabilities);

    const notes = [];
    if (contextWindow === null) notes.push('context window not reported by server');
    if (quantization === null) notes.push('quantization not reported by server');
    if (families === null) notes.push('model families not reported by server');
    if (parameterSize === null) notes.push('parameter size not reported by server');
    if (capabilities === null) notes.push('capabilities not reported by server');
    if (
      configuredContextWindow !== null
      && contextWindow !== null
      && contextWindowSource !== 'parameters.num_ctx'
      && configuredContextWindow !== contextWindow
    ) {
      notes.push(`parameters report num_ctx=${configuredContextWindow}; contextWindow comes from ${contextWindowSource}`);
    }

    return {
      name,
      contextWindow,
      contextWindowSource,
      configuredContextWindow,
      quantization,
      families,
      parameterSize,
      capabilities,
      notes,
    };
  }

  async function runningModels() {
    const { data, status } = await request('GET', '/api/ps');
    if (!isRecord(data) || !Array.isArray(data.models)) {
      throw invalidResponse('GET', '/api/ps', 'missing "models" array', status);
    }
    return data.models.map((model, index) => {
      if (!isRecord(model)) {
        throw invalidResponse('GET', '/api/ps', `models[${index}] is not an object`, status);
      }
      const details = isRecord(model.details) ? model.details : null;
      return {
        name: nonEmptyString(model.name) ?? nonEmptyString(model.model) ?? null,
        sizeBytes: nonNegativeNumber(model.size),
        sizeVram: nonNegativeNumber(model.size_vram),
        expiresAt: nonEmptyString(model.expires_at) ?? null,
        contextWindow: positiveInteger(model.context_length)
          ?? positiveInteger(model.context_window)
          ?? null,
        digest: nonEmptyString(model.digest) ?? null,
        quantization: nonEmptyString(details?.quantization_level)
          ?? nonEmptyString(details?.quantizationLevel)
          ?? null,
      };
    });
  }

  async function loadModel(name, { contextWindow, keepAlive } = {}) {
    assertModelName(name);
    if (contextWindow !== undefined) assertContextWindow(contextWindow);
    if (keepAlive !== undefined) assertKeepAlive(keepAlive);

    const body = { model: name, prompt: '', stream: false };
    if (keepAlive !== undefined) body.keep_alive = keepAlive;
    if (contextWindow !== undefined) body.options = { num_ctx: contextWindow };

    const { data, status } = await request('POST', '/api/generate', { body, timeout: loadTimeoutMs });
    if (!isRecord(data)) {
      throw invalidResponse('POST', '/api/generate', 'expected a JSON object', status);
    }
    return summarizeGenerate(name, data, {
      contextWindow: contextWindow ?? null,
      keepAlive: keepAlive ?? null,
    });
  }

  async function unloadModel(name) {
    assertModelName(name);
    const { data, status } = await request('POST', '/api/generate', {
      body: { model: name, prompt: '', stream: false, keep_alive: 0 },
    });
    if (!isRecord(data)) {
      throw invalidResponse('POST', '/api/generate', 'expected a JSON object', status);
    }
    return summarizeGenerate(name, data, { keepAlive: 0 });
  }

  async function removeModel(name, options = {}) {
    assertModelName(name);
    const confirm = isRecord(options) ? options.confirm : undefined;
    if (confirm !== name) {
      throw new RuntimeManagementError(
        'confirmation_required',
        `removeModel requires { confirm: ${JSON.stringify(name)} } with the exact model name; no request was sent`,
      );
    }

    // Verified against Ollama 0.40.18: DELETE /api/delete with JSON {"name": ...}.
    // POST is not registered for this route and would return 405. No fallback is
    // attempted, and the server-side remove is the only deletion operation.
    const { status } = await request('DELETE', '/api/delete', { body: { name }, allowEmpty: true });
    return { name, removed: true, status };
  }

  function safeCheckedAt() {
    try {
      const date = new Date(now());
      return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    } catch {
      return null;
    }
  }

  async function health() {
    const [versionResult, tagsResult] = await Promise.allSettled([version(), listInstalledModels()]);
    const checkedAt = safeCheckedAt();
    const versionOk = versionResult.status === 'fulfilled';
    const tagsOk = tagsResult.status === 'fulfilled';

    if (versionOk && tagsOk) {
      return {
        ok: true,
        version: versionResult.value,
        runtimeStatus: RUNTIME_STATUS.RUNNING,
        modelsCount: tagsResult.value.length,
        checkedAt,
      };
    }

    const firstFailure = !versionOk ? versionResult.reason : tagsResult.reason;
    const bothFailed = !versionOk && !tagsOk;
    return {
      ok: false,
      version: versionOk ? versionResult.value : null,
      runtimeStatus: bothFailed ? RUNTIME_STATUS.UNREACHABLE : RUNTIME_STATUS.DEGRADED,
      modelsCount: tagsOk ? tagsResult.value.length : null,
      error: errorInfo(firstFailure),
      checkedAt,
    };
  }

  return {
    endpoint: baseUrl,
    version,
    health,
    listInstalledModels,
    showModel,
    runningModels,
    loadModel,
    unloadModel,
    removeModel,
  };
}
