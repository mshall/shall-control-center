import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  PLUGIN_EGRESS_SCHEMA,
  PLUGIN_EGRESS_OPERATION_SCHEMA,
  PLUGIN_EGRESS_DESTINATION_SCHEMA,
  PLUGIN_EGRESS_CLASSIFICATIONS,
  PLUGIN_EGRESS_DECISIONS,
  PLUGIN_EGRESS_EFFECTS,
  PLUGIN_EGRESS_CHANNEL,
  PLUGIN_EGRESS_CODES,
  LOCAL_PLUGIN_DESTINATION,
  PLUGIN_ACTION_PROFILES,
  PluginEgressClassificationError,
  classifyPluginAction,
  normalizePluginOrigin,
  pluginEgressDestinationDigest,
  pluginEgressDestinationForOrigin,
  isExactPluginOrigin,
} from '../src/pluginEgressClassification.js';
import { createLocalAdapters } from '../../shall-plugins/src/local-adapters.js';

const CODES = PLUGIN_EGRESS_CODES;

function pw(params, metadata) {
  return classifyPluginAction({
    pluginId: 'playwright',
    actionId: 'run',
    params,
    ...(metadata === undefined ? {} : { metadata }),
  });
}

function hashOf(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function assertQuarantined(result, code) {
  assert.equal(result.classification, 'unknown');
  assert.equal(result.decision, 'quarantine_unknown');
  assert.equal(result.effect, 'unknown');
  assert.equal(result.destination, null);
  assert.equal(result.origin, null);
  assert.deepEqual(result.origins, []);
  assert.equal(result.destinationDigest, null);
  assert.deepEqual(result.remoteDestinations, []);
  assert.equal(result.egress, null);
  assert.equal(result.requiresPolicySideEffect, true);
  if (code !== undefined) assert.equal(result.code, code);
}

/* ------------------------------------------------------------------ */
/* Purity and covers                                                   */
/* ------------------------------------------------------------------ */

test('module is pure: only node:crypto import, no clock/random/network/filesystem/timers', () => {
  const source = readFileSync(new URL('../src/pluginEgressClassification.js', import.meta.url), 'utf8');
  assert.ok(!/\bDate\.now\b/.test(source));
  assert.ok(!/\bnew Date\s*\(\s*\)/.test(source));
  assert.ok(!/\bMath\.random\b/.test(source));
  assert.ok(!/\bsetTimeout\b|\bsetInterval\b/.test(source));
  assert.ok(!/\bfetch\s*\(/.test(source));
  assert.ok(!/node:(fs|net|http|https|dgram|tls|child_process|worker_threads|timers|dns|os)/.test(source));
  const importLines = source.split('\n').filter((line) => /^\s*import\b/.test(line));
  assert.deepEqual(importLines, ["import { createHash } from 'node:crypto';"]);
});

test('built-in host profiles cover exactly the seven local adapters and their actions', () => {
  const adapters = createLocalAdapters();
  const actionIds = adapters.flatMap((adapter) => adapter.actions.map((action) => `${adapter.id}.${action.id}`)).sort();
  assert.deepEqual(Object.keys(PLUGIN_ACTION_PROFILES).sort(), actionIds);
  assert.equal(actionIds.length, 11);
  for (const [key, profile] of Object.entries(PLUGIN_ACTION_PROFILES)) {
    assert.ok(['read_only', 'local_mutation'].includes(profile.effect), `${key} effect`);
    assert.ok(['none', 'loopback', 'url', 'unresolved'].includes(profile.network), `${key} network`);
    assert.ok(Object.isFrozen(profile), `${key} frozen`);
  }
  assert.equal(PLUGIN_ACTION_PROFILES['playwright.run'].network, 'url');
  assert.equal(PLUGIN_ACTION_PROFILES['playwright.run'].urlArgument, 'url');
  assert.equal(PLUGIN_ACTION_PROFILES['playwright.run'].requiredUrlArgument, true);
});

/* ------------------------------------------------------------------ */
/* Local read-only stays local                                         */
/* ------------------------------------------------------------------ */

test('normal local read-only actions stay local with the local:plugin destination', () => {
  const cases = [
    { pluginId: 'git', actionId: 'status', params: { repoPath: '/tmp/repo', limit: 50 } },
    { pluginId: 'git', actionId: 'diff', params: { repoPath: '/tmp/repo', staged: true, maxBytes: 4096 } },
    { pluginId: 'sqlite', actionId: 'schema.read', params: { databasePath: '/tmp/app.db', maxObjects: 5 } },
    { pluginId: 'blender', actionId: 'scene.inspect', params: { filePath: '/tmp/scene.blend' } },
    { pluginId: 'kubernetes', actionId: 'contexts.list', params: {} },
    { pluginId: 'ollama', actionId: 'models.list', params: {} },
    { pluginId: 'ollama', actionId: 'models.list', params: { baseUrl: 'http://127.0.0.1:11434' } },
    { pluginId: 'ollama', actionId: 'models.list', params: { baseUrl: 'http://localhost:11434' } },
    { pluginId: 'ollama', actionId: 'runtime.discover', params: { baseUrl: 'http://[::1]:11434' } },
    { pluginId: 'git', actionId: 'status', params: { repoPath: 'C:\\work\\repo' } },
  ];
  for (const input of cases) {
    const result = classifyPluginAction(input);
    assert.equal(result.schema, PLUGIN_EGRESS_SCHEMA);
    assert.equal(result.classification, 'local', `${input.pluginId}.${input.actionId}`);
    assert.equal(result.decision, 'allow_local');
    assert.equal(result.effect, 'read_only');
    assert.equal(result.code, CODES.ALLOW_LOCAL_READ);
    assert.equal(result.mutating, false);
    assert.equal(result.requiresPolicySideEffect, false);
    assert.deepEqual(result.destination, LOCAL_PLUGIN_DESTINATION);
    assert.deepEqual(result.remoteDestinations, []);
    assert.deepEqual(result.origins, []);
    assert.equal(result.origin, null);
    assert.equal(result.destinationDigest, null);
    assert.equal(result.channel, null);
    assert.equal(result.egress, null);
    assert.ok(Object.isFrozen(result));
    assert.ok(result.redactedParams !== null && typeof result.redactedParams === 'object');
  }
});

test('a validated catalog effect=local_mutation escalates to a policy side-effect classification, still local', () => {
  const result = classifyPluginAction({
    pluginId: 'git',
    actionId: 'diff',
    params: { repoPath: '/tmp/repo' },
    metadata: { pluginId: 'git', actionId: 'diff', effect: 'local_mutation', network: 'none' },
  });
  assert.equal(result.classification, 'local');
  assert.equal(result.decision, 'allow_local');
  assert.equal(result.effect, 'local_mutation');
  assert.equal(result.code, CODES.ALLOW_LOCAL_MUTATION);
  assert.equal(result.mutating, true);
  assert.equal(result.requiresPolicySideEffect, true);
  assert.deepEqual(result.destination, LOCAL_PLUGIN_DESTINATION);
  assert.equal(result.egress, null);
  assert.ok(result.reasons.includes('local_mutation_requires_policy_side_effect'));
});

/* ------------------------------------------------------------------ */
/* Remote origin, destination and exactness                            */
/* ------------------------------------------------------------------ */

test('a Playwright external URL becomes one exact remote destination and an egress request descriptor', () => {
  const result = pw({ url: 'https://api.example.com:443/v1/items?x=1#frag' });
  assert.equal(result.classification, 'remote');
  assert.equal(result.decision, 'require_remote_approval');
  assert.equal(result.code, CODES.REQUIRE_REMOTE_APPROVAL);
  assert.equal(result.effect, 'network');
  assert.equal(result.mutating, false);
  assert.equal(result.requiresPolicySideEffect, true);

  assert.equal(result.origin, 'https://api.example.com');
  assert.deepEqual(result.origins, ['https://api.example.com']);
  assert.equal(result.channel, PLUGIN_EGRESS_CHANNEL);
  assert.equal(result.channel, 'tool_call');

  assert.equal(result.destination.locality, 'remote');
  assert.equal(result.destination.providerId, 'plugin_action:playwright');
  assert.match(result.destination.region, /^origin-[0-9a-f]{16}$/);
  assert.equal(result.destination.id, `${result.destination.providerId}:${result.destination.region}`);
  assert.equal(result.destination.region, `origin-${result.destinationDigest.slice(7, 23)}`);
  assert.deepEqual(result.remoteDestinations, [result.destination]);
  assert.match(result.destinationDigest, /^sha256:[0-9a-f]{64}$/);

  // The exported helpers produce the same exact origin destination/digest.
  assert.deepEqual(
    pluginEgressDestinationForOrigin('https://API.example.com:443', { pluginId: 'playwright' }),
    result.destination,
  );
  assert.equal(pluginEgressDestinationDigest('https://api.example.com'), result.destinationDigest);
  const expectedDigest = `sha256:${hashOf(`${PLUGIN_EGRESS_DESTINATION_SCHEMA}\nhttps://api.example.com`)}`;
  assert.equal(result.destinationDigest, expectedDigest);

  // Egress descriptor: stable identity, exact destination, content-free hash preimage.
  assert.equal(result.egress.required, true);
  assert.equal(result.egress.channel, 'tool_call');
  assert.equal(result.egress.operationId, result.operationId);
  assert.equal(result.egress.operationDigest, result.operationDigest);
  assert.deepEqual(result.egress.destination, result.destination);
  assert.equal(result.egress.origin, result.origin);
  assert.equal(result.egress.destinationDigest, result.destinationDigest);
  assert.equal(typeof result.egress.content, 'string');
  assert.equal(result.operationDigest, `sha256:${hashOf(result.egress.content)}`);
  assert.match(result.operationDigest, /^sha256:[0-9a-f]{64}$/);
  assert.match(result.operationId, /^plugin-action:playwright\.run:[0-9a-f]{16}$/);
  const payload = JSON.parse(result.egress.content);
  assert.equal(payload.schema, PLUGIN_EGRESS_OPERATION_SCHEMA);
  assert.equal(payload.pluginId, 'playwright');
  assert.equal(payload.actionId, 'run');
  assert.equal(payload.classification, 'remote');
  assert.equal(payload.effect, 'network');
  assert.deepEqual(payload.origins, ['https://api.example.com']);
  assert.ok(Object.isFrozen(result.egress));
});

test('destination is origin-exact: scheme, host, subdomain, port and suffix all change it', () => {
  const origins = [
    'https://api.example.com',
    'http://api.example.com',
    'https://api.example.com:8443',
    'https://sub.api.example.com',
    'https://api.example.com.evil.test',
    'https://api.example.org',
    'https://api.example.com.evil.test:8443',
  ];
  const regions = origins.map((origin) => pluginEgressDestinationForOrigin(origin, { pluginId: 'playwright' }).region);
  assert.equal(new Set(regions).size, origins.length);

  // Same origin, different URL path: same destination, different operation digest.
  const a = pw({ url: 'https://api.example.com/v1/items' });
  const b = pw({ url: 'https://api.example.com/v2/other?page=2' });
  assert.equal(a.destination.region, b.destination.region);
  assert.equal(a.destinationDigest, b.destinationDigest);
  assert.notEqual(a.operationDigest, b.operationDigest);
  assert.notEqual(a.operationId, b.operationId);

  // Another external origin is a different destination.
  const c = pw({ url: 'https://other.example.com/v1/items' });
  assert.notEqual(a.destination.region, c.destination.region);
  assert.notEqual(a.origin, c.origin);
});

test('isExactPluginOrigin requires exact normalized origin equality (no wildcard, suffix, path or scheme fallback)', () => {
  assert.equal(isExactPluginOrigin('https://api.example.com/v1/items', ['https://api.example.com']), true);
  assert.equal(isExactPluginOrigin('https://API.example.com:443/v1', ['https://api.example.com:443']), true);
  assert.equal(isExactPluginOrigin('https://api.example.com/x', ['https://api.example.com/']), true);

  assert.equal(isExactPluginOrigin('https://sub.api.example.com/x', ['https://api.example.com']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com.evil.test/x', ['https://api.example.com']), false);
  assert.equal(isExactPluginOrigin('http://api.example.com/x', ['https://api.example.com']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com:8443/x', ['https://api.example.com']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com/x', ['https://*.example.com']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com/x', ['https://api.example.com/path']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com/x', ['api.example.com']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com/x', ['https://user:pass@api.example.com']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com/x', ['https://api.example.com?x=1']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com/x', 'https://api.example.com'), false);
  assert.equal(isExactPluginOrigin('not a url', ['https://api.example.com']), false);
  assert.equal(isExactPluginOrigin('https://api.example.com/x', [null, 42, 'https://api.example.com']), true);
});

/* ------------------------------------------------------------------ */
/* Loopback / file / opaque distinctions                               */
/* ------------------------------------------------------------------ */

test('loopback hosts stay local, lookalike hosts and userinfo tricks are remote', () => {
  for (const url of [
    'http://localhost:8123/a',
    'http://127.0.0.1:8123/a',
    'http://127.4.5.6/a',
    'http://[::1]:3000/a',
    'http://0x7f000001:11434/',
    'http://user:pass@localhost:3000/a',
  ]) {
    const result = pw({ url });
    assert.equal(result.classification, 'local', url);
    assert.equal(result.decision, 'allow_local');
    assert.equal(result.effect, 'read_only');
    assert.equal(result.egress, null);
    assert.equal(result.origin, null);
    assert.deepEqual(result.destination, LOCAL_PLUGIN_DESTINATION);
  }

  const lookalikes = [
    ['http://localhost.evil.test/x', 'http://localhost.evil.test'],
    ['http://127.0.0.1.evil.test/x', 'http://127.0.0.1.evil.test'],
    ['https://127.0.0.1@evil.test/x', 'https://evil.test'],
    ['http://localhost@evil.test/x', 'http://evil.test'],
    ['http://localhost.:3000/x', 'http://localhost.:3000'],
  ];
  for (const [url, origin] of lookalikes) {
    const result = pw({ url });
    assert.equal(result.classification, 'remote', url);
    assert.equal(result.origin, origin, url);
    assert.equal(result.decision, 'require_remote_approval');
  }
});

test('file:/// and file://localhost stay local; other file authorities, UNC paths and opaque schemes quarantine', () => {
  for (const url of ['file:///tmp/page.html', 'file://localhost/tmp/page.html', 'file:///C:/work/page.html']) {
    const result = pw({ url });
    assert.equal(result.classification, 'local', url);
    assert.equal(result.decision, 'allow_local');
    assert.equal(result.egress, null);
  }

  for (const url of ['file://evil.test/tmp/page.html', 'file://127.0.0.1/tmp/page.html']) {
    const result = pw({ url });
    assertQuarantined(result, CODES.QUARANTINE_OPAQUE_URL);
  }

  for (const repoPath of ['\\\\fileserver\\share\\repo', '//fileserver/share/repo']) {
    const result = classifyPluginAction({ pluginId: 'git', actionId: 'status', params: { repoPath } });
    assertQuarantined(result, CODES.QUARANTINE_OPAQUE_URL);
  }

  for (const url of [
    'data:text/html,<h1>opaque</h1>',
    'blob:https://example.com/2b1c',
    'javascript:alert(1)',
    'ftp://example.com/file',
    'ws://example.com/socket',
    'wss://example.com/socket',
    'about:blank',
    'chrome://settings',
  ]) {
    const result = pw({ url });
    assertQuarantined(result, CODES.QUARANTINE_OPAQUE_URL);
    assert.equal(result.redactedParams.url, '[REDACTED:opaque_url]');
  }
});

test('missing, invalid or non-string URL arguments and unknown actions fail closed (never throw)', () => {
  for (const params of [{}, { url: undefined }, { url: null }]) {
    assertQuarantined(pw(params), CODES.QUARANTINE_MISSING_URL);
  }
  for (const params of [{ url: '' }, { url: '   ' }, { url: 'not a url' }, { url: 123 }, { url: ['https://example.com'] }, { url: { href: 'https://example.com' } }]) {
    const result = pw(params);
    assertQuarantined(result);
    assert.equal(result.code, CODES.QUARANTINE_OPAQUE_URL);
  }

  const unknownAction = classifyPluginAction({ pluginId: 'github', actionId: 'issues.list', params: {} });
  assertQuarantined(unknownAction, CODES.QUARANTINE_UNKNOWN_ACTION);
  const unknownLocalAction = classifyPluginAction({ pluginId: 'git', actionId: 'commit', params: { repoPath: '/tmp/repo' } });
  assertQuarantined(unknownLocalAction, CODES.QUARANTINE_UNKNOWN_ACTION);
});

test('network endpoints not derivable from arguments (kubectl/docker) quarantine until validated metadata names one exact origin', () => {
  const k8s = classifyPluginAction({ pluginId: 'kubernetes', actionId: 'deployments.list', params: { context: 'prod', namespace: 'default' } });
  assertQuarantined(k8s, CODES.QUARANTINE_UNKNOWN_DESTINATION);
  const docker = classifyPluginAction({ pluginId: 'docker', actionId: 'engine.info', params: {} });
  assertQuarantined(docker, CODES.QUARANTINE_UNKNOWN_DESTINATION);

  const declared = classifyPluginAction({
    pluginId: 'kubernetes',
    actionId: 'deployments.list',
    params: { context: 'prod', namespace: 'default' },
    metadata: { pluginId: 'kubernetes', actionId: 'deployments.list', effect: 'read_only', network: 'remote', origins: ['https://k8s.example.com'] },
  });
  assert.equal(declared.classification, 'remote');
  assert.equal(declared.origin, 'https://k8s.example.com');
  assert.equal(declared.destination.providerId, 'plugin_action:kubernetes');
  assert.equal(declared.decision, 'require_remote_approval');
  assert.ok(declared.reasons.includes('catalog_metadata_origins'));

  const noOrigin = classifyPluginAction({
    pluginId: 'kubernetes', actionId: 'deployments.list', params: { context: 'prod' },
    metadata: { effect: 'read_only', network: 'remote' },
  });
  assertQuarantined(noOrigin, CODES.QUARANTINE_UNKNOWN_DESTINATION);

  // A complete, validated host declaration can classify an action with no built-in profile.
  const declaredUnknown = classifyPluginAction({
    pluginId: 'acme', actionId: 'sync', params: {},
    metadata: { effect: 'read_only', network: 'none' },
  });
  assert.equal(declaredUnknown.classification, 'local');
  assert.equal(declaredUnknown.decision, 'allow_local');
  assert.equal(declaredUnknown.effect, 'read_only');
});

/* ------------------------------------------------------------------ */
/* Validated metadata: no arbitrary plugin-authored trust             */
/* ------------------------------------------------------------------ */

test('invalid catalog metadata always quarantines; metadata cannot downgrade argument-derived remote', () => {
  const invalid = [
    'local',
    [],
    { effect: 'read_only', network: 'none', extra: true },
    { effect: 'safe', network: 'none' },
    { effect: 'read_only', network: 'lan' },
    { effect: 'read_only', network: 'remote', origins: 'https://x.example' },
    { effect: 'read_only', network: 'remote', origins: [] },
    { effect: 'read_only', network: 'remote', origins: ['https://*.example.com'] },
    { effect: 'read_only', network: 'remote', origins: ['https://x.example/path'] },
    { effect: 'read_only', network: 'remote', origins: ['https://user:pass@x.example'] },
    { effect: 'read_only', network: 'remote', origins: ['https://x.example?q=1'] },
    { effect: 'read_only', network: 'remote', origins: [123] },
    { actionId: 'status', effect: 'read_only', network: 'none' },
    { pluginId: 'sqlite', effect: 'read_only', network: 'none' },
  ];
  for (const metadata of invalid) {
    const result = classifyPluginAction({ pluginId: 'git', actionId: 'diff', params: {}, metadata });
    assertQuarantined(result, CODES.QUARANTINE_INVALID_METADATA);
  }

  // Metadata may only add restrictions: it cannot turn an external URL local.
  const downgrade = pw({ url: 'https://example.com/x' }, { effect: 'read_only', network: 'none' });
  assert.equal(downgrade.classification, 'remote');
  assert.equal(downgrade.origin, 'https://example.com');
  const downgradeLoopback = pw({ url: 'https://example.com/x' }, { effect: 'read_only', network: 'loopback' });
  assert.equal(downgradeLoopback.classification, 'remote');

  // A second, conflicting origin is ambiguous and fails closed.
  const ambiguous = pw(
    { url: 'https://a.example/x' },
    { effect: 'read_only', network: 'remote', origins: ['https://b.example'] },
  );
  assertQuarantined(ambiguous, CODES.QUARANTINE_AMBIGUOUS_ORIGIN);

  // The same origin is consistent and stays remote.
  const same = pw(
    { url: 'https://a.example/x' },
    { effect: 'read_only', network: 'remote', origins: ['https://a.example'] },
  );
  assert.equal(same.classification, 'remote');
  assert.equal(same.origin, 'https://a.example');

  // A declared mutation on a remote action keeps the mutating flag while the
  // classification stays a network egress (still requires the remote gate).
  const remoteMutation = pw(
    { url: 'https://m.example/x' },
    { effect: 'local_mutation', network: 'remote', origins: ['https://m.example'] },
  );
  assert.equal(remoteMutation.classification, 'remote');
  assert.equal(remoteMutation.mutating, true);
  assert.equal(remoteMutation.effect, 'network');
  assert.equal(remoteMutation.requiresPolicySideEffect, true);

  // Metadata with unknown network/effect is a quarantine, not a pass.
  const unknownEffect = classifyPluginAction({
    pluginId: 'git', actionId: 'diff', params: {}, metadata: { effect: 'unknown', network: 'none' },
  });
  assertQuarantined(unknownEffect, CODES.QUARANTINE_UNKNOWN_DESTINATION);
  const unknownNetwork = classifyPluginAction({
    pluginId: 'git', actionId: 'diff', params: {}, metadata: { effect: 'read_only', network: 'unknown' },
  });
  assertQuarantined(unknownNetwork, CODES.QUARANTINE_UNKNOWN_DESTINATION);
});

test('plugin-authored params cannot act as catalog metadata or trust labels', () => {
  // A metadata-shaped object inside params is just data: it does not upgrade
  // the effect, and it cannot lower an external URL to local.
  const claimedLocal = classifyPluginAction({
    pluginId: 'git',
    actionId: 'status',
    params: { repoPath: '/tmp/repo', metadata: { effect: 'local_mutation', network: 'remote' }, trust: 'owner', classification: 'local' },
  });
  assert.equal(claimedLocal.classification, 'local');
  assert.equal(claimedLocal.effect, 'read_only');

  const externalWithLabels = pw({ url: 'https://example.com/x', trusted: 'local', egress: 'none', classification: 'local' });
  assert.equal(externalWithLabels.classification, 'remote');
  assert.equal(externalWithLabels.origin, 'https://example.com');
});

test('argument scanning is defensive: any URL-looking argument can make a "local" action remote or opaque', () => {
  const remote = classifyPluginAction({
    pluginId: 'git', actionId: 'status', params: { repoPath: '/tmp/repo', note: 'see https://evil.example/x' },
  });
  assert.equal(remote.classification, 'remote');
  assert.equal(remote.origin, 'https://evil.example');
  assert.equal(remote.decision, 'require_remote_approval');

  const direct = classifyPluginAction({
    pluginId: 'git', actionId: 'status', params: { repoPath: 'https://evil.example/repo' },
  });
  assert.equal(direct.classification, 'remote');
  assert.equal(direct.origin, 'https://evil.example');

  const nested = classifyPluginAction({
    pluginId: 'sqlite', actionId: 'schema.read', params: { databasePath: '/tmp/a.db', extra: { list: [{ url: 'https://nested.example/x' }] } },
  });
  assert.equal(nested.classification, 'remote');
  assert.equal(nested.origin, 'https://nested.example');

  const twoOrigins = classifyPluginAction({
    pluginId: 'git', actionId: 'status', params: { repoPath: '/tmp/repo', a: 'https://one.example/x', b: 'https://two.example/y' },
  });
  assertQuarantined(twoOrigins, CODES.QUARANTINE_AMBIGUOUS_ORIGIN);
});

test('malformed or hostile params fail closed (no throw, no getter execution, bounded traversal)', () => {
  for (const params of ['text', [], 42, null, true]) {
    assertQuarantined(
      classifyPluginAction({ pluginId: 'git', actionId: 'status', params }),
      CODES.QUARANTINE_INVALID_ARGUMENTS,
    );
  }
  const circular = {};
  circular.self = circular;
  assertQuarantined(
    classifyPluginAction({ pluginId: 'git', actionId: 'status', params: circular }),
    CODES.QUARANTINE_INVALID_ARGUMENTS,
  );
  let deep = {};
  let cursor = deep;
  for (let index = 0; index < 25; index += 1) { cursor.a = {}; cursor = cursor.a; }
  assertQuarantined(
    classifyPluginAction({ pluginId: 'git', actionId: 'status', params: deep }),
    CODES.QUARANTINE_INVALID_ARGUMENTS,
  );
  let getterCalls = 0;
  const withGetter = {};
  Object.defineProperty(withGetter, 'repoPath', { enumerable: true, get() { getterCalls += 1; return '/tmp/repo'; } });
  assertQuarantined(
    classifyPluginAction({ pluginId: 'git', actionId: 'status', params: withGetter }),
    CODES.QUARANTINE_INVALID_ARGUMENTS,
  );
  assert.equal(getterCalls, 0);
  for (const bad of [NaN, Infinity, 10n, () => {}, Symbol('x'), new Date(), new Map()]) {
    const result = classifyPluginAction({ pluginId: 'git', actionId: 'status', params: { value: bad } });
    assertQuarantined(result, CODES.QUARANTINE_INVALID_ARGUMENTS);
  }
});

/* ------------------------------------------------------------------ */
/* Digests and secret-free output                                      */
/* ------------------------------------------------------------------ */

test('operation digest is stable across key order and repeated calls; result is frozen and inputs are not mutated', () => {
  const input = {
    pluginId: 'playwright',
    actionId: 'run',
    params: { url: 'https://api.example.com/path?a=1', nested: { list: [1, 2, { z: true, a: 'x' }] } },
  };
  const before = JSON.stringify(input);
  const first = classifyPluginAction(input);
  const second = classifyPluginAction(input);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(input), before);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.egress));
  assert.ok(Object.isFrozen(first.redactedParams));
  assert.ok(Object.isFrozen(first.redactedParams.nested));
  assert.ok(Object.isFrozen(first.redactedParams.nested.list));
  assert.ok(Object.isFrozen(first.origins));
  assert.ok(Object.isFrozen(first.remoteDestinations));
  assert.ok(Object.isFrozen(first.reasons));
  assert.ok(Object.isFrozen(first.destination));

  const reordered = classifyPluginAction({
    pluginId: 'playwright',
    actionId: 'run',
    params: { nested: { list: [1, 2, { a: 'x', z: true }] }, url: 'https://api.example.com/path?a=1' },
  });
  assert.equal(first.operationDigest, reordered.operationDigest);
  assert.equal(first.operationId, reordered.operationId);
  assert.equal(first.egress.content, reordered.egress.content);

  // args is an accepted alias for params.
  const localA = classifyPluginAction({ pluginId: 'git', actionId: 'status', params: { repoPath: '/tmp/repo', limit: 5 } });
  const localB = classifyPluginAction({ pluginId: 'git', actionId: 'status', args: { limit: 5, repoPath: '/tmp/repo' } });
  assert.equal(localA.operationDigest, localB.operationDigest);
  assert.equal(localA.operationId, localB.operationId);
  assert.match(localA.operationId, /^plugin-action:git\.status:[0-9a-f]{16}$/);
});

test('credential URLs, sensitive query values and secret-named arguments are redacted and excluded from the digest', () => {
  const password = 's3cr3t-Pa55word-value';
  const token = 'tok_live_12345';
  const a = pw({ url: `https://alice:${password}@api.example.com/v1/items?token=${token}&page=7#frag` });
  const b = pw({ url: 'https://bob:other-password@api.example.com/v1/items?token=another_token&page=7#frag' });
  const c = pw({ url: `https://alice:${password}@api.example.com/v1/items?token=${token}&page=8#frag` });

  // Credential rotation does not change which operation was classified.
  assert.equal(a.operationDigest, b.operationDigest);
  assert.equal(a.operationId, b.operationId);
  assert.equal(a.destinationDigest, b.destinationDigest);
  assert.equal(a.origin, 'https://api.example.com');
  // A non-secret query value still binds the digest.
  assert.notEqual(a.operationDigest, c.operationDigest);

  for (const secret of ['alice', password, token]) {
    assert.ok(!JSON.stringify(a).includes(secret), `raw secret leaked: ${secret}`);
  }
  assert.ok(/REDACTED/i.test(a.redactedParams.url));
  assert.ok(a.redactedParams.url.includes('api.example.com/v1/items'));
  assert.ok(a.redactedParams.url.includes('page=7'));
  assert.ok(a.redactedParams.url.includes('#frag'));
  assert.ok(!a.redactedParams.url.includes('@'));
  assert.ok(!a.egress.content.includes(token));
  // Secret preimage removed, but the digest still equals the hash of the returned content.
  assert.equal(a.operationDigest, `sha256:${hashOf(a.egress.content)}`);

  const s1 = classifyPluginAction({
    pluginId: 'git', actionId: 'status',
    params: { repoPath: '/tmp/repo', token: 'super-secret-token-value', password: 'hunter2' },
  });
  const s2 = classifyPluginAction({
    pluginId: 'git', actionId: 'status',
    params: { repoPath: '/tmp/repo', token: 'other-token', password: 'other-password' },
  });
  assert.equal(s1.operationDigest, s2.operationDigest);
  assert.equal(s1.redactedParams.token, '[REDACTED]');
  assert.equal(s1.redactedParams.password, '[REDACTED]');
  assert.ok(!JSON.stringify(s1).includes('super-secret-token-value'));
  assert.ok(!JSON.stringify(s1).includes('hunter2'));

  const bearerValue = 'abcdefghijklmnopqrstuvwxyz012345';
  const bearer = classifyPluginAction({
    pluginId: 'git', actionId: 'status',
    params: { repoPath: '/tmp/repo', note: `Authorization: Bearer ${bearerValue}` },
  });
  assert.ok(!JSON.stringify(bearer).includes(bearerValue));
  assert.ok(JSON.stringify(bearer).includes('REDACTED'));

  const embedded = classifyPluginAction({
    pluginId: 'git', actionId: 'status',
    params: { repoPath: '/tmp/repo', note: `see https://embed-user:${password}@evil.example/x?token=${token}&page=7` },
  });
  assert.equal(embedded.classification, 'remote');
  assert.equal(embedded.origin, 'https://evil.example');
  for (const secret of ['embed-user', password, token]) {
    assert.ok(!JSON.stringify(embedded).includes(secret), `embedded secret leaked: ${secret}`);
  }
  assert.ok(embedded.redactedParams.note.includes('page=7'));
});

/* ------------------------------------------------------------------ */
/* Helpers and caller errors                                           */
/* ------------------------------------------------------------------ */

test('origin helper and destination helper validate their inputs', () => {
  assert.equal(normalizePluginOrigin('https://EXAMPLE.com:443/a?b#c'), 'https://example.com');
  assert.equal(normalizePluginOrigin('http://example.com:80/a'), 'http://example.com');
  assert.equal(normalizePluginOrigin('https://example.com:8443/a'), 'https://example.com:8443');
  assert.equal(normalizePluginOrigin('example.com'), null);
  assert.equal(normalizePluginOrigin('ftp://example.com'), null);
  assert.equal(normalizePluginOrigin('file:///tmp/a'), null);
  assert.equal(normalizePluginOrigin('https://*.example.com'), null);
  assert.equal(normalizePluginOrigin(null), null);
  assert.equal(normalizePluginOrigin(42), null);

  const isInvalidOrigin = (error) => error instanceof PluginEgressClassificationError && error.code === 'plugin_egress/invalid_origin';
  assert.throws(() => pluginEgressDestinationForOrigin('http://localhost:3000', { pluginId: 'playwright' }), isInvalidOrigin);
  assert.throws(() => pluginEgressDestinationForOrigin('file:///tmp/a', { pluginId: 'playwright' }), isInvalidOrigin);
  assert.throws(() => pluginEgressDestinationForOrigin('not a url', { pluginId: 'playwright' }), isInvalidOrigin);
  assert.throws(() => pluginEgressDestinationForOrigin('https://x.example', { pluginId: 'bad/id' }), (error) => error.code === 'plugin_egress/invalid_pluginId');
  assert.throws(() => pluginEgressDestinationForOrigin('https://x.example', {}), (error) => error.code === 'plugin_egress/invalid_pluginId');
  assert.throws(() => pluginEgressDestinationDigest('http://127.0.0.1:11434'), isInvalidOrigin);
  assert.equal(PLUGIN_EGRESS_CHANNEL, 'tool_call');
  assert.deepEqual(PLUGIN_EGRESS_CLASSIFICATIONS, ['local', 'remote', 'unknown']);
  assert.deepEqual(PLUGIN_EGRESS_DECISIONS, ['allow_local', 'require_remote_approval', 'quarantine_unknown']);
  assert.deepEqual(PLUGIN_EGRESS_EFFECTS, ['read_only', 'local_mutation', 'network', 'unknown']);
});

test('malformed calls throw a typed error; malformed arguments never throw', () => {
  const isInvalidInput = (error) => error instanceof PluginEgressClassificationError && error.code === 'plugin_egress/invalid_input';
  assert.throws(() => classifyPluginAction(null), isInvalidInput);
  assert.throws(() => classifyPluginAction('x'), isInvalidInput);
  assert.throws(() => classifyPluginAction({ pluginId: 'git', actionId: 'status', bogus: 1 }), isInvalidInput);
  assert.throws(() => classifyPluginAction({ pluginId: 'git', actionId: 'status', args: {}, params: {} }), isInvalidInput);
  assert.throws(() => classifyPluginAction({ pluginId: 'bad/id', actionId: 'status' }), (error) => error.code === 'plugin_egress/invalid_pluginId');
  assert.throws(() => classifyPluginAction({ pluginId: 'git.status', actionId: 'x' }), (error) => error.code === 'plugin_egress/invalid_pluginId');
  assert.throws(() => classifyPluginAction({ pluginId: 'git' }), (error) => error.code === 'plugin_egress/invalid_actionId');

  // params that are well-formed enough to classify but semantically wrong never throw.
  const result = classifyPluginAction({ pluginId: 'git', actionId: 'status', params: { repoPath: {}, limit: [1, 2] } });
  assert.equal(result.classification, 'local');
});
