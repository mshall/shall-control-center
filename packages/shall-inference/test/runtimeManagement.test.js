import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertLoopbackEndpoint,
  createOllamaRuntimeClient,
  RUNTIME_DEFAULTS,
  RuntimeManagementError,
  RUNTIME_LIMITS,
  RUNTIME_STATUS,
} from '../src/runtimeManagement.js';

const BASE = 'http://127.0.0.1:11434';
const FIXED_NOW = Date.UTC(2026, 11, 21, 0, 0, 0);

function jsonResponse(body, { status = 200 } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const call = {
      url,
      method: init.method,
      headers: init.headers,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      signal: init.signal,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { calls, fetchImpl };
}

function expectNoFetch() {
  let calls = 0;
  return {
    calls: () => calls,
    fetchImpl: async () => {
      calls += 1;
      throw new Error('tests must never reach a real network');
    },
  };
}

test('assertLoopbackEndpoint accepts only loopback origins and returns a URL copy', () => {
  const ok = [
    ['http://127.0.0.1:11434', 'http://127.0.0.1:11434'],
    ['http://localhost:11434', 'http://localhost:11434'],
    ['https://localhost:11434/', 'https://localhost:11434'],
    ['http://[::1]:11434', 'http://[::1]:11434'],
    ['HTTP://LOCALHOST:11434', 'http://localhost:11434'],
  ];
  for (const [input, expectedOrigin] of ok) {
    const parsed = assertLoopbackEndpoint(input);
    assert.ok(parsed instanceof URL);
    assert.equal(parsed.origin, expectedOrigin);
  }
  assert.equal(assertLoopbackEndpoint(new URL('http://localhost:11434')).origin, 'http://localhost:11434');
});

test('assertLoopbackEndpoint rejects non-loopback hosts, credentials, query, fragment and paths', () => {
  const bad = [
    ['http://192.168.1.10:11434', /loopback-only/],
    ['https://ollama.example.com', /loopback-only/],
    ['http://localhost.evil.example:11434', /loopback-only/],
    ['http://127.0.0.1.nip.io:11434', /loopback-only/],
    ['http://[::ffff:127.0.0.1]:11434', /loopback-only/],
    ['http://user:pass@127.0.0.1:11434', /credentials|userinfo/],
    ['http://user@localhost:11434', /credentials|userinfo/],
    ['http://@localhost:11434', /credentials|userinfo/],
    ['http://localhost:11434/?x=1', /query string/],
    ['http://localhost:11434?', /query string/],
    ['http://localhost:11434/#frag', /fragment/],
    ['http://localhost:11434#', /fragment/],
    ['ftp://localhost:11434', /http or https/],
    ['ws://localhost:11434', /http or https/],
    ['http://localhost:11434/api', /origin-only/],
    ['not a url', /valid absolute http\(s\) URL/],
  ];
  for (const [input, pattern] of bad) {
    assert.throws(() => assertLoopbackEndpoint(input), (error) => {
      assert.ok(error instanceof RuntimeManagementError);
      assert.equal(error.code, 'invalid_endpoint');
      assert.match(error.message, pattern);
      return true;
    });
  }
  assert.throws(() => assertLoopbackEndpoint(42), /URL or URL string/);
  assert.throws(
    () => createOllamaRuntimeClient({ endpoint: 'http://10.0.0.2:11434', fetchImpl: async () => {} }),
    (error) => error.code === 'invalid_endpoint',
  );
});

test('version() GETs /api/version and health() probes version plus tags with a timeout signal', async () => {
  const { calls, fetchImpl } = recordingFetch(({ url }) => {
    if (url === `${BASE}/api/version`) return jsonResponse({ version: '0.40.18' });
    if (url === `${BASE}/api/tags`) return jsonResponse({ models: [{ name: 'a:latest' }, { name: 'b:latest' }] });
    throw new Error(`unexpected URL ${url}`);
  });
  const client = createOllamaRuntimeClient({ fetchImpl, now: () => FIXED_NOW });

  assert.equal(client.endpoint, BASE);
  assert.equal(await client.version(), '0.40.18');
  assert.deepEqual(await client.health(), {
    ok: true,
    version: '0.40.18',
    runtimeStatus: RUNTIME_STATUS.RUNNING,
    modelsCount: 2,
    checkedAt: new Date(FIXED_NOW).toISOString(),
  });

  assert.deepEqual(calls.map((call) => call.method), ['GET', 'GET', 'GET']);
  assert.ok(calls.every((call) => call.signal instanceof AbortSignal));
  assert.equal(calls.filter((call) => call.url === `${BASE}/api/version`).length, 2);
  assert.equal(calls.filter((call) => call.url === `${BASE}/api/tags`).length, 1);
});

test('health() reports degraded when one probe fails and null (not zero) for an unknown count', async () => {
  const { fetchImpl } = recordingFetch(({ url }) => {
    if (url === `${BASE}/api/version`) return jsonResponse({ version: '0.40.18' });
    if (url === `${BASE}/api/tags`) return jsonResponse({ error: 'loading model registry' }, { status: 503 });
    throw new Error(`unexpected URL ${url}`);
  });
  const client = createOllamaRuntimeClient({ fetchImpl, now: () => FIXED_NOW });
  const health = await client.health();

  assert.deepEqual(health, {
    ok: false,
    version: '0.40.18',
    runtimeStatus: RUNTIME_STATUS.DEGRADED,
    modelsCount: null,
    error: {
      code: 'ollama/http-503',
      message: 'Ollama GET /api/tags failed with HTTP 503: loading model registry',
      status: 503,
    },
    checkedAt: new Date(FIXED_NOW).toISOString(),
  });
});

test('health() reports degraded with the real zero count when tags works but version fails', async () => {
  const { fetchImpl } = recordingFetch(({ url }) => {
    if (url === `${BASE}/api/version`) return jsonResponse({ error: 'boom' }, { status: 500 });
    if (url === `${BASE}/api/tags`) return jsonResponse({ models: [] });
    throw new Error(`unexpected URL ${url}`);
  });
  const client = createOllamaRuntimeClient({ fetchImpl });
  const health = await client.health();

  assert.equal(health.ok, false);
  assert.equal(health.version, null);
  assert.equal(health.runtimeStatus, 'degraded');
  assert.equal(health.modelsCount, 0);
  assert.equal(health.error.code, 'ollama/http-500');
});

test('health() reports unreachable and never throws when both probes fail', async () => {
  const client = createOllamaRuntimeClient({
    fetchImpl: async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
    },
    now: () => FIXED_NOW,
  });
  const health = await client.health();

  assert.deepEqual(health, {
    ok: false,
    version: null,
    runtimeStatus: RUNTIME_STATUS.UNREACHABLE,
    modelsCount: null,
    error: {
      code: 'ollama/network',
      message: 'Ollama GET /api/version failed: connect ECONNREFUSED 127.0.0.1:11434',
    },
    checkedAt: new Date(FIXED_NOW).toISOString(),
  });
});

test('health() catches malformed responses as structured errors instead of throwing', async () => {
  const { fetchImpl } = recordingFetch(({ url }) => {
    if (url === `${BASE}/api/version`) return jsonResponse({ version: '0.40.18' });
    return new Response('not json', { status: 200 });
  });
  const client = createOllamaRuntimeClient({ fetchImpl });
  const health = await client.health();

  assert.equal(health.ok, false);
  assert.equal(health.runtimeStatus, 'degraded');
  assert.equal(health.modelsCount, null);
  assert.equal(health.error.code, 'ollama/invalid-response');
  assert.equal(health.error.status, 200);
});

test('listInstalledModels() maps only server-reported metadata and leaves gaps null', async () => {
  const payload = {
    models: [
      {
        name: 'qwen2.5-coder:7b',
        model: 'qwen2.5-coder:7b',
        size: 4680000000,
        digest: 'sha256:abc',
        modified_at: '2026-12-20T10:00:00Z',
        details: {
          parent_model: '',
          format: 'gguf',
          family: 'qwen2',
          families: ['qwen2'],
          parameter_size: '7.6B',
          quantization_level: 'Q4_K_M',
          context_length: 32768,
        },
        capabilities: ['completion', 'tools'],
      },
      { name: 'bare:latest' },
      { model: 'only-model:latest', size: 0 },
    ],
  };
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse(payload));
  const client = createOllamaRuntimeClient({ fetchImpl });
  const models = await client.listInstalledModels();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/tags`);
  assert.equal(calls[0].method, 'GET');
  assert.deepEqual(models[0], {
    name: 'qwen2.5-coder:7b',
    sizeBytes: 4680000000,
    digest: 'sha256:abc',
    modifiedAt: '2026-12-20T10:00:00Z',
    quantization: 'Q4_K_M',
    details: {
      format: 'gguf',
      family: 'qwen2',
      families: ['qwen2'],
      parameterSize: '7.6B',
      quantization: 'Q4_K_M',
      contextLength: 32768,
    },
    capabilities: ['completion', 'tools'],
  });
  assert.deepEqual(models[1], {
    name: 'bare:latest',
    sizeBytes: null,
    digest: null,
    modifiedAt: null,
    quantization: null,
    details: null,
    capabilities: null,
  });
  assert.equal(models[2].name, 'only-model:latest');
  assert.equal(models[2].sizeBytes, 0);
});

test('showModel() posts {name} and parses context, quantization, families, size and capabilities', async () => {
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse({
    parameters: 'num_ctx                         32768\nstop                            "<|im_end|>"',
    model_info: {
      'general.architecture': 'qwen2',
      'qwen2.context_length': 131072,
      'clip.vision.context_length': 1024,
      'general.parameter_count': 7615616512,
    },
    details: {
      parent_model: '',
      format: 'gguf',
      family: 'qwen2',
      families: ['qwen2'],
      parameter_size: '7.6B',
      quantization_level: 'Q4_K_M',
    },
    capabilities: ['completion', 'tools'],
  }));
  const client = createOllamaRuntimeClient({ fetchImpl });
  const shown = await client.showModel('qwen2.5-coder:7b');

  assert.deepEqual(shown, {
    name: 'qwen2.5-coder:7b',
    contextWindow: 131072,
    contextWindowSource: 'model_info.qwen2.context_length',
    configuredContextWindow: 32768,
    quantization: 'Q4_K_M',
    families: ['qwen2'],
    parameterSize: '7.6B',
    capabilities: ['completion', 'tools'],
    notes: ['parameters report num_ctx=32768; contextWindow comes from model_info.qwen2.context_length'],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/show`);
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { name: 'qwen2.5-coder:7b' });
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
  assert.ok(calls[0].signal instanceof AbortSignal);
});

test('showModel() falls back to parameters num_ctx and details.context_length, and derives families from family', async () => {
  const responses = [
    {
      parameters: 'num_ctx 8192',
      model_info: { 'general.architecture': 'llama' },
      details: { family: 'llama', parameter_size: '8.0B', quantization_level: 'Q8_0' },
      capabilities: ['completion'],
    },
    {
      model_info: { 'general.architecture': 'llama' },
      details: {
        family: 'llama',
        families: [],
        parameter_size: '8.0B',
        quantization_level: 'Q8_0',
        context_length: 4096,
      },
      capabilities: [],
    },
  ];
  let index = 0;
  const { fetchImpl } = recordingFetch(() => jsonResponse(responses[index++]));
  const client = createOllamaRuntimeClient({ fetchImpl });

  const fromParameters = await client.showModel('llama3:latest');
  assert.equal(fromParameters.contextWindow, 8192);
  assert.equal(fromParameters.contextWindowSource, 'parameters.num_ctx');
  assert.equal(fromParameters.configuredContextWindow, 8192);
  assert.deepEqual(fromParameters.families, ['llama']);
  assert.deepEqual(fromParameters.capabilities, ['completion']);
  assert.deepEqual(fromParameters.notes, []);

  const fromDetails = await client.showModel('llama3:latest');
  assert.equal(fromDetails.contextWindow, 4096);
  assert.equal(fromDetails.contextWindowSource, 'details.context_length');
  assert.equal(fromDetails.configuredContextWindow, null);
  assert.deepEqual(fromDetails.families, ['llama']);
  assert.deepEqual(fromDetails.capabilities, []);
  assert.deepEqual(fromDetails.notes, []);
});

test('showModel() returns null and notes instead of guessing unavailable metadata', async () => {
  const { fetchImpl } = recordingFetch(() => jsonResponse({}));
  const client = createOllamaRuntimeClient({ fetchImpl });
  const shown = await client.showModel('mystery:latest');

  assert.deepEqual(shown, {
    name: 'mystery:latest',
    contextWindow: null,
    contextWindowSource: null,
    configuredContextWindow: null,
    quantization: null,
    families: null,
    parameterSize: null,
    capabilities: null,
    notes: [
      'context window not reported by server',
      'quantization not reported by server',
      'model families not reported by server',
      'parameter size not reported by server',
      'capabilities not reported by server',
    ],
  });
});

test('runningModels() maps /api/ps only, never estimating VRAM or context from file sizes', async () => {
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse({
    models: [
      {
        name: 'qwen2.5-coder:7b',
        size: 5635173252,
        size_vram: 5635173252,
        expires_at: '2026-12-21T08:10:00Z',
        context_length: 32768,
        digest: 'sha256:loaded',
        details: { quantization_level: 'Q4_K_M' },
      },
      { name: 'cpu-only:latest', size: 1000, size_vram: 0 },
      { name: 'no-telemetry:latest' },
    ],
  }));
  const client = createOllamaRuntimeClient({ fetchImpl });
  const models = await client.runningModels();

  assert.deepEqual(models[0], {
    name: 'qwen2.5-coder:7b',
    sizeBytes: 5635173252,
    sizeVram: 5635173252,
    expiresAt: '2026-12-21T08:10:00Z',
    contextWindow: 32768,
    digest: 'sha256:loaded',
    quantization: 'Q4_K_M',
  });
  assert.deepEqual(models[1], {
    name: 'cpu-only:latest',
    sizeBytes: 1000,
    sizeVram: 0,
    expiresAt: null,
    contextWindow: null,
    digest: null,
    quantization: null,
  });
  assert.deepEqual(models[2], {
    name: 'no-telemetry:latest',
    sizeBytes: null,
    sizeVram: null,
    expiresAt: null,
    contextWindow: null,
    digest: null,
    quantization: null,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/ps`);
  assert.equal(calls[0].method, 'GET');
});

test('loadModel() sends the warm-up payload and reports the server acknowledged state', async () => {
  const { calls, fetchImpl } = recordingFetch(({ body }) => jsonResponse({
    model: body.model,
    response: '',
    done: true,
    done_reason: 'load',
  }));
  const client = createOllamaRuntimeClient({ fetchImpl });

  const loaded = await client.loadModel('qwen2.5-coder:7b', {
    contextWindow: 32768,
    keepAlive: '10m',
  });

  assert.equal(calls[0].url, `${BASE}/api/generate`);
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, {
    model: 'qwen2.5-coder:7b',
    prompt: '',
    stream: false,
    keep_alive: '10m',
    options: { num_ctx: 32768 },
  });
  assert.deepEqual(loaded, {
    name: 'qwen2.5-coder:7b',
    reached: true,
    done: true,
    doneReason: 'load',
    model: 'qwen2.5-coder:7b',
    contextWindow: 32768,
    keepAlive: '10m',
  });

  const minimal = await client.loadModel('tiny:latest');
  assert.deepEqual(calls[1].body, {
    model: 'tiny:latest',
    prompt: '',
    stream: false,
  });
  assert.equal(minimal.contextWindow, null);
  assert.equal(minimal.keepAlive, null);
});

test('loadModel() does not claim reached when the server does not confirm done', async () => {
  const { fetchImpl } = recordingFetch(() => jsonResponse({ model: 'tiny:latest', done: false }));
  const client = createOllamaRuntimeClient({ fetchImpl });
  const result = await client.loadModel('tiny:latest');

  assert.equal(result.reached, false);
  assert.equal(result.done, false);
  assert.equal(result.doneReason, null);
});

test('loadModel() uses a 60 s default timeout while read probes keep the 5 s timeout', async () => {
  assert.deepEqual(RUNTIME_DEFAULTS, { timeoutMs: 5000, loadTimeoutMs: 60_000 });
  const { fetchImpl } = recordingFetch(({ url }) => {
    if (url === `${BASE}/api/version`) return jsonResponse({ version: '0.40.18' });
    return jsonResponse({ model: 'tiny:latest', response: '', done: true, done_reason: 'load' });
  });
  const client = createOllamaRuntimeClient({ fetchImpl });

  const observedTimeouts = [];
  const originalTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms) => {
    observedTimeouts.push(ms);
    return originalTimeout.call(AbortSignal, ms);
  };
  try {
    await client.version();
    await client.loadModel('tiny:latest');
  } finally {
    AbortSignal.timeout = originalTimeout;
  }

  assert.deepEqual(observedTimeouts, [5000, 60000]);
});

test('loadModel() honors loadTimeoutMs and reports that effective timeout on abort', async () => {
  const hangingFetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('The operation timed out', 'TimeoutError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });

  const slowLoad = createOllamaRuntimeClient({ fetchImpl: hangingFetch, timeoutMs: 30_000, loadTimeoutMs: 20 });
  await assert.rejects(slowLoad.loadModel('tiny:latest'), (error) => {
    assert.ok(error instanceof RuntimeManagementError);
    assert.equal(error.code, 'ollama/timeout');
    assert.match(error.message, /timed out after 20 ms/);
    return true;
  });

  // The general timeout remains in force for read-only probes.
  const probe = createOllamaRuntimeClient({ fetchImpl: hangingFetch, timeoutMs: 20, loadTimeoutMs: 60_000 });
  await assert.rejects(probe.listInstalledModels(), (error) => {
    assert.equal(error.code, 'ollama/timeout');
    assert.match(error.message, /timed out after 20 ms/);
    return true;
  });
});

test('createOllamaRuntimeClient rejects invalid loadTimeoutMs without fetching', () => {
  for (const bad of [0, -1, 1.5, '60000', null, NaN, RUNTIME_LIMITS.maxTimeoutMs + 1]) {
    assert.throws(() => createOllamaRuntimeClient({ fetchImpl: async () => {}, loadTimeoutMs: bad }), (error) => {
      assert.ok(error instanceof RuntimeManagementError);
      assert.equal(error.code, 'invalid_timeout');
      assert.match(error.message, /loadTimeoutMs/);
      return true;
    });
  }
});

test('unloadModel() posts keep_alive:0 and never calls delete', async () => {
  const { calls, fetchImpl } = recordingFetch(({ body }) => jsonResponse({
    model: body.model,
    response: '',
    done: true,
    done_reason: 'unload',
  }));
  const client = createOllamaRuntimeClient({ fetchImpl });
  const result = await client.unloadModel('qwen2.5-coder:7b');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/generate`);
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, {
    model: 'qwen2.5-coder:7b',
    prompt: '',
    stream: false,
    keep_alive: 0,
  });
  assert.deepEqual(result, {
    name: 'qwen2.5-coder:7b',
    reached: true,
    done: true,
    doneReason: 'unload',
    model: 'qwen2.5-coder:7b',
    contextWindow: null,
    keepAlive: 0,
  });
  assert.ok(calls.every((call) => !call.url.endsWith('/api/delete')));
});

test('loadModel() validates contextWindow bounds and types without sending a request', async () => {
  const guard = expectNoFetch();
  const client = createOllamaRuntimeClient({ fetchImpl: guard.fetchImpl });

  for (const bad of [511, 262145, 0, -1, 32768.5, '32768', NaN, Infinity, null]) {
    await assert.rejects(client.loadModel('tiny:latest', { contextWindow: bad }), (error) => {
      assert.ok(error instanceof RuntimeManagementError);
      assert.equal(error.code, 'invalid_context_window');
      return true;
    });
  }
  assert.equal(guard.calls(), 0);

  const { calls, fetchImpl } = recordingFetch(() => jsonResponse({ done: true, done_reason: 'load' }));
  const accepting = createOllamaRuntimeClient({ fetchImpl });
  await accepting.loadModel('tiny:latest', { contextWindow: RUNTIME_LIMITS.minContextWindow });
  await accepting.loadModel('tiny:latest', { contextWindow: RUNTIME_LIMITS.maxContextWindow });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body.options, { num_ctx: 512 });
  assert.deepEqual(calls[1].body.options, { num_ctx: 262144 });
});

test('loadModel() validates keepAlive as a bounded non-negative number or Go duration string', async () => {
  const guard = expectNoFetch();
  const client = createOllamaRuntimeClient({ fetchImpl: guard.fetchImpl });

  const badValues = [
    -1,
    -0.5,
    604801,
    Number.MAX_SAFE_INTEGER,
    NaN,
    Infinity,
    '8d',
    'abc',
    '',
    ' 10m',
    '10m ',
    '1h 30m',
    '1'.repeat(33),
    '-1',
    '1h30',
    {},
    true,
    null,
  ];
  for (const bad of badValues) {
    await assert.rejects(client.loadModel('tiny:latest', { keepAlive: bad }), (error) => {
      assert.ok(error instanceof RuntimeManagementError);
      assert.equal(error.code, 'invalid_keep_alive');
      return true;
    });
  }
  assert.equal(guard.calls(), 0);

  const goodValues = [0, 0.5, 604800, '0', '10m', '1h30m', '500ms', '168h'];
  const { calls, fetchImpl } = recordingFetch(() => jsonResponse({ done: true, done_reason: 'load' }));
  const accepting = createOllamaRuntimeClient({ fetchImpl });
  for (const keepAlive of goodValues) {
    await accepting.loadModel('tiny:latest', { keepAlive });
  }
  assert.equal(calls.length, goodValues.length);
  assert.deepEqual(calls.map((call) => call.body.keep_alive), goodValues);
});

test('model names are validated before any request for every model-addressed method', async () => {
  const guard = expectNoFetch();
  const client = createOllamaRuntimeClient({ fetchImpl: guard.fetchImpl });
  const invalid = ['', 'a b', 'x\ny', 'x;rm', 'model$(id)', 'é', 'a'.repeat(RUNTIME_LIMITS.maxModelNameLength + 1), null, 42, {}];

  for (const name of invalid) {
    await assert.rejects(client.showModel(name), (error) => error.code === 'invalid_model_name');
    await assert.rejects(client.loadModel(name), (error) => error.code === 'invalid_model_name');
    await assert.rejects(client.unloadModel(name), (error) => error.code === 'invalid_model_name');
    await assert.rejects(client.removeModel(name, { confirm: name }), (error) => error.code === 'invalid_model_name');
  }
  assert.equal(guard.calls(), 0);

  const { fetchImpl } = recordingFetch(() => jsonResponse({}));
  const accepting = createOllamaRuntimeClient({ fetchImpl });
  await accepting.showModel('a'.repeat(RUNTIME_LIMITS.maxModelNameLength));
});

test('removeModel() refuses missing, boolean or mismatched confirmation without fetching', async () => {
  const guard = expectNoFetch();
  const client = createOllamaRuntimeClient({ fetchImpl: guard.fetchImpl });
  const name = 'qwen2.5-coder:7b';

  for (const options of [undefined, {}, { confirm: true }, { confirm: 'other:latest' }, { confirm: `${name} ` }, null]) {
    await assert.rejects(
      options === undefined ? client.removeModel(name) : client.removeModel(name, options),
      (error) => {
        assert.ok(error instanceof RuntimeManagementError);
        assert.equal(error.code, 'confirmation_required');
        assert.match(error.message, /no request was sent/);
        return true;
      },
    );
  }
  assert.equal(guard.calls(), 0);
});

test('removeModel() uses DELETE /api/delete with {name} only after exact-name confirmation', async () => {
  const { calls, fetchImpl } = recordingFetch(() => new Response('', { status: 200 }));
  const client = createOllamaRuntimeClient({ fetchImpl });
  const name = 'qwen2.5-coder:7b';

  const result = await client.removeModel(name, { confirm: name });

  assert.deepEqual(result, { name, removed: true, status: 200 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/delete`);
  assert.equal(calls[0].method, 'DELETE');
  assert.deepEqual(calls[0].body, { name });
  assert.equal(calls[0].headers['Content-Type'], 'application/json');
});

test('removeModel() surfaces server HTTP failures as structured errors', async () => {
  const { fetchImpl } = recordingFetch(() => jsonResponse(
    { error: "model 'gone:latest' not found" },
    { status: 404 },
  ));
  const client = createOllamaRuntimeClient({ fetchImpl });
  await assert.rejects(
    client.removeModel('gone:latest', { confirm: 'gone:latest' }),
    (error) => {
      assert.equal(error.code, 'ollama/http-404');
      assert.equal(error.status, 404);
      assert.match(error.message, /model 'gone:latest' not found/);
      return true;
    },
  );
});

test('HTTP non-2xx errors expose {code, message, status} through the Error and toJSON()', async () => {
  const { fetchImpl } = recordingFetch(() => jsonResponse(
    { error: 'model not found' },
    { status: 404 },
  ));
  const client = createOllamaRuntimeClient({ fetchImpl });

  await assert.rejects(client.showModel('missing:latest'), (error) => {
    assert.ok(error instanceof Error);
    assert.ok(error instanceof RuntimeManagementError);
    assert.equal(error.code, 'ollama/http-404');
    assert.equal(error.status, 404);
    assert.equal(error.message, 'Ollama POST /api/show failed with HTTP 404: model not found');
    assert.deepEqual(error.toJSON(), {
      code: 'ollama/http-404',
      message: 'Ollama POST /api/show failed with HTTP 404: model not found',
      status: 404,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(error)), error.toJSON());
    return true;
  });
});

test('malformed JSON and malformed payload shapes throw ollama/invalid-response', async () => {
  const malformedJson = createOllamaRuntimeClient({
    fetchImpl: async () => new Response('not json', { status: 200 }),
  });
  await assert.rejects(malformedJson.version(), (error) => {
    assert.equal(error.code, 'ollama/invalid-response');
    assert.equal(error.status, 200);
    return true;
  });

  const malformedTags = createOllamaRuntimeClient({
    fetchImpl: async () => jsonResponse({ models: 'not-an-array' }),
  });
  await assert.rejects(malformedTags.listInstalledModels(), (error) => error.code === 'ollama/invalid-response');

  const malformedVersion = createOllamaRuntimeClient({
    fetchImpl: async () => jsonResponse({ version: 42 }),
  });
  await assert.rejects(malformedVersion.version(), (error) => error.code === 'ollama/invalid-response');

  const malformedPs = createOllamaRuntimeClient({
    fetchImpl: async () => jsonResponse({ models: [null] }),
  });
  await assert.rejects(malformedPs.runningModels(), (error) => error.code === 'ollama/invalid-response');
});

test('AbortSignal.timeout failures map to structured ollama/timeout errors', async () => {
  const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('The operation timed out', 'TimeoutError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  const client = createOllamaRuntimeClient({ fetchImpl, timeoutMs: 20 });

  await assert.rejects(client.version(), (error) => {
    assert.ok(error instanceof RuntimeManagementError);
    assert.equal(error.code, 'ollama/timeout');
    assert.equal(error.status, undefined);
    assert.match(error.message, /timed out after 20 ms/);
    assert.deepEqual(error.toJSON(), { code: 'ollama/timeout', message: error.message });
    return true;
  });
});

test('health() absorbs probe timeouts and reports unreachable without throwing', async () => {
  const fetchImpl = (_url, { signal }) => new Promise((_resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('The operation timed out', 'TimeoutError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  const client = createOllamaRuntimeClient({ fetchImpl, timeoutMs: 20 });
  const health = await client.health();

  assert.equal(health.ok, false);
  assert.equal(health.version, null);
  assert.equal(health.runtimeStatus, 'unreachable');
  assert.equal(health.modelsCount, null);
  assert.equal(health.error.code, 'ollama/timeout');
  assert.equal(health.error.status, undefined);
});
