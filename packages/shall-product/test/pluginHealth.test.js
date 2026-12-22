import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOG_ENTRIES,
} from '../../shall-plugins/src/catalog.js';
import {
  PLUGIN_HEALTH_KIND,
  PLUGIN_HEALTH_SCHEMA_VERSION,
  PLUGIN_HEALTH_STATE_IDS,
  PLUGIN_HEALTH_STATE_LABELS,
  PLUGIN_HEALTH_IMPLEMENTATION_KINDS,
  PLUGIN_HEALTH_REMEDY_KINDS,
  PLUGIN_HEALTH_SOURCE_IDS,
  PLUGIN_HEALTH_WAVES,
  pluginHealthWave,
  redactSecrets,
  liveReceiptsFromCatalogSnapshot,
  evaluatePluginHealth,
} from '../src/pluginHealth.js';

const NOW = '2026-12-23T00:00:00.000Z';

// Credential-shaped synthetic strings are assembled at runtime so the tracked
// source text does not itself look like a committed credential to the scanner.
const TEST_TOKENS = {
  github: ['ghp_', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'].join(''),
  aws: ['AKIA', 'ABCDEFGHIJKLMNOP'].join(''),
  pem: ['-----BEGIN ', 'PRIVATE KEY-----', '\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC', '\n-----END ', 'PRIVATE KEY-----'].join(''),
  openai: ['sk-', 'live-', '1234567890abcdef'].join(''),
  endToEndGithub: ['ghp_', 'SuperSecretGithubToken0123456789'].join(''),
  endToEndOpenai: ['sk-', 'live-', 'SuperSecretOpenAiKey0123456789'].join(''),
};

const LOCAL_IDS = ['docker', 'git', 'playwright', 'sqlite', 'kubernetes', 'blender', 'ollama'];
const OAUTH_IDS = ['github', 'gitlab', 'slack', 'dropbox', 'linear', 'gmail', 'google-drive', 'onedrive'];

const implementations = Object.fromEntries(CATALOG_ENTRIES.map((entry) => [entry.id, {
  kind: LOCAL_IDS.includes(entry.id)
    ? 'local-adapter'
    : (OAUTH_IDS.includes(entry.id) ? 'oauth-flow' : 'credential-gated'),
}]));

function baselineHealthRecords() {
  const records = {};
  for (const id of LOCAL_IDS) {
    if (id === 'kubernetes') {
      records[id] = {
        enabled: false,
        installed: true,
        checkedAt: NOW,
        health: {
          ok: false,
          error: {
            code: 'configuration_required',
            message: 'kubectl has no current context.',
            remedy: 'Select a kubectl context, then Recheck.',
          },
        },
      };
    } else if (id === 'blender') {
      records[id] = {
        enabled: false,
        installed: false,
        checkedAt: NOW,
        health: {
          ok: false,
          error: {
            code: 'missing_tool',
            message: 'Blender executable was not found on PATH.',
            remedy: 'Install Blender and ensure it is on PATH, then Recheck.',
          },
        },
      };
    } else {
      records[id] = {
        enabled: false,
        installed: true,
        checkedAt: NOW,
        health: { ok: true, data: { version: 'test' } },
      };
    }
  }
  return records;
}

function baselineInput(overrides = {}) {
  return {
    catalog: CATALOG_ENTRIES,
    now: NOW,
    health: { records: baselineHealthRecords() },
    installed: {
      plugins: LOCAL_IDS.map((id) => ({ id, enabled: false, installed: id !== 'blender' })),
    },
    connections: { connections: [], providers: [] },
    operations: { records: {} },
    implementation: { records: structuredClone(implementations) },
    liveEvidence: { receipts: liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES) },
    ...overrides,
  };
}

function githubConnection(overrides = {}) {
  const requestedScopes = ['repo:status', 'public_repo', 'read:user', 'checks:read', 'pull_requests:read'];
  return {
    id: 'conn_github',
    providerId: 'github',
    providerName: 'GitHub',
    account: { displayName: 'Lena Owner', username: 'lena' },
    identityVerified: true,
    identityVerifiedAt: '2026-12-22T09:00:00.000Z',
    status: 'Connected',
    requestedScopes,
    grantedScopes: [...requestedScopes],
    missingScopes: [],
    capabilities: ['repos.list'],
    usefulCapabilityCount: 1,
    credentialPresent: true,
    credentialState: 'valid',
    credentialExpiresAt: '2027-01-01T00:00:00.000Z',
    needsReconnect: false,
    errorCode: null,
    disconnectedAt: null,
    isDefault: true,
    ...overrides,
  };
}

function withGitHubConnection(overrides = {}, provider = { providerId: 'github', configured: true }) {
  const input = baselineInput();
  input.connections = {
    connections: [githubConnection(overrides)],
    providers: [provider],
  };
  return input;
}

function withProvider(provider) {
  const input = baselineInput();
  input.connections = { connections: [], providers: [provider] };
  return input;
}

function rowOf(report, id) {
  const row = report.rows.find((candidate) => candidate.id === id);
  assert.ok(row, `missing row ${id}`);
  return row;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Constants and catalog facts
// ---------------------------------------------------------------------------

test('canonical states, labels, sources, remedy kinds and priority waves are exported', () => {
  assert.equal(PLUGIN_HEALTH_SCHEMA_VERSION, 1);
  assert.equal(PLUGIN_HEALTH_KIND, 'shall.plugin-health');
  assert.deepEqual(PLUGIN_HEALTH_STATE_IDS, [
    'available', 'enabled', 'connected', 'verified', 'limited',
    'expired', 'configuration-required', 'unavailable', 'unknown',
  ]);
  assert.deepEqual(PLUGIN_HEALTH_STATE_LABELS, {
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
  assert.deepEqual(PLUGIN_HEALTH_SOURCE_IDS, [
    'health', 'installed', 'connections', 'operations', 'liveEvidence', 'implementation',
  ]);
  assert.deepEqual(PLUGIN_HEALTH_REMEDY_KINDS, [
    'enable', 'connect', 'reconnect', 'configure', 'permission', 'recheck', 'none',
  ]);
  assert.equal(PLUGIN_HEALTH_IMPLEMENTATION_KINDS['local-adapter'], 'Local read-only adapter');
  assert.equal(PLUGIN_HEALTH_IMPLEMENTATION_KINDS['oauth-flow'], 'OAuth connection flow + read-only adapter');
  assert.equal(PLUGIN_HEALTH_IMPLEMENTATION_KINDS['credential-gated'], 'Credential-gated read-only adapter');

  assert.ok(PLUGIN_HEALTH_WAVES[1].includes('github'));
  const counts = [0, 0, 0, 0];
  for (const entry of CATALOG_ENTRIES) {
    const wave = pluginHealthWave(entry.id);
    assert.ok(wave >= 1 && wave <= 4);
    counts[wave - 1] += 1;
  }
  assert.deepEqual(counts, [8, 9, 4, 19]);
  assert.equal(pluginHealthWave('not-a-catalog-entry'), 4);
});

// ---------------------------------------------------------------------------
// Real catalog baseline
// ---------------------------------------------------------------------------

test('real 40-entry catalog: 5/40 live receipts exactly, 5 Available, 34 Configuration Required, 1 Unavailable', () => {
  const report = evaluatePluginHealth(baselineInput());

  assert.equal(report.schemaVersion, 1);
  assert.equal(report.kind, 'shall.plugin-health');
  assert.equal(report.asOf, NOW);
  assert.equal(report.catalogCount, 40);
  assert.equal(report.summary.total, 40);
  assert.equal(report.rows.length, 40);
  assert.equal(new Set(report.rows.map((row) => row.id)).size, 40);
  assert.deepEqual(report.rows.map((row) => row.id), CATALOG_ENTRIES.map((entry) => entry.id));

  assert.equal(report.summary.liveVerifiedCount, 5);
  assert.equal(report.summary.liveVerifiedTotal, 40);
  assert.equal(report.summary.liveVerifiedLabel, '5/40 live verified');
  assert.deepEqual(report.summary.liveVerifiedIds, ['docker', 'git', 'playwright', 'sqlite', 'ollama']);
  assert.equal(report.rows.filter((row) => row.liveVerification.verified).length, 5);
  assert.equal(report.rows.filter((row) => row.liveVerification.status === 'verified').length, 5);
  assert.equal(report.rows.filter((row) => row.liveVerification.status === 'not-verified').length, 35);
  assert.equal(report.rows.filter((row) => row.catalogVerification?.state === 'live-verified').length, 5);
  assert.equal(report.rows.filter((row) => row.catalogVerification?.state === 'configuration-required').length, 35);
  assert.equal(report.summary.acceptedLiveReceipts, 5);
  assert.equal(report.summary.rejectedLiveReceipts.length, 0);

  assert.deepEqual(report.summary.stateCounts, {
    available: 5,
    enabled: 0,
    connected: 0,
    verified: 0,
    limited: 0,
    expired: 0,
    'configuration-required': 34,
    unavailable: 1,
    unknown: 0,
  });
  assert.equal(rowOf(report, 'git').state, 'available');
  assert.equal(rowOf(report, 'git').stateLabel, 'Available');
  assert.equal(rowOf(report, 'kubernetes').state, 'configuration-required');
  assert.equal(rowOf(report, 'blender').state, 'unavailable');
  assert.equal(rowOf(report, 'aws').state, 'configuration-required');

  assert.equal(report.summary.implementationCounts['local-adapter'], 7);
  assert.equal(report.summary.implementationCounts['oauth-flow'], 8);
  assert.equal(report.summary.implementationCounts['credential-gated'], 25);
  assert.equal(report.summary.implementationCounts.unknown, 0);
  assert.deepEqual(report.summary.waveCounts, [8, 9, 4, 19]);
  assert.equal(report.rows.filter((row) => row.wave === 1).length, 8);
  assert.equal(report.rows.filter((row) => row.wave === 2).length, 9);
  assert.equal(report.rows.filter((row) => row.wave === 3).length, 4);
  assert.equal(report.rows.filter((row) => row.wave === 4).length, 19);

  for (const row of report.rows) {
    assert.equal(row.stateLabel, PLUGIN_HEALTH_STATE_LABELS[row.state]);
    assert.ok(row.remedy && PLUGIN_HEALTH_REMEDY_KINDS.includes(row.remedy.kind), `bad remedy for ${row.id}`);
    assert.ok(Array.isArray(row.remedy.steps));
    assert.equal(row.liveVerification.verified, row.liveVerification.status === 'verified');
  }
});

test('per-row scoped actions, risk and cost are preserved from the real catalog', () => {
  const report = evaluatePluginHealth(baselineInput());
  for (const entry of CATALOG_ENTRIES) {
    const row = rowOf(report, entry.id);
    assert.equal(row.accessLevel, 'read-only');
    assert.equal(row.risk, entry.risk);
    assert.equal(row.riskNote, entry.riskNote);
    assert.equal(row.cost, entry.cost);
    assert.equal(row.costNote, entry.costNote);
    assert.equal(row.scopedActions.length, entry.actions.length);
    assert.ok(row.primaryAction, `missing primary action for ${entry.id}`);
    assert.equal(row.primaryAction.id, entry.primaryAction);
    for (let index = 0; index < entry.actions.length; index += 1) {
      const expected = entry.actions[index];
      const action = row.scopedActions[index];
      assert.equal(action.id, expected.id);
      assert.equal(action.title, expected.title);
      assert.equal(action.description, expected.description);
      assert.equal(action.allowed, true, `${entry.id}/${expected.id} should be an allowed read action`);
      assert.equal(action.access, 'read-only');
      assert.equal(action.risk, 'low');
      assert.equal(action.cost, 'included');
      assert.deepEqual(action.params, expected.params);
    }
  }
  const github = rowOf(report, 'github');
  assert.deepEqual(github.scopedActions.map((action) => action.id), ['repos.list', 'pulls.summary']);
  assert.equal(github.primaryAction.id, 'repos.list');
  assert.equal(github.risk, 'low');
  assert.equal(github.cost, 'included');
});

// ---------------------------------------------------------------------------
// State mappings
// ---------------------------------------------------------------------------

test('missing data fails closed: catalog alone makes no integration Available or live verified', () => {
  const report = evaluatePluginHealth({ catalog: CATALOG_ENTRIES });
  assert.equal(report.rows.length, 40);
  assert.equal(report.summary.stateCounts.available, 0);
  assert.equal(report.summary.stateCounts.enabled, 0);
  assert.equal(report.summary.stateCounts.connected, 0);
  assert.equal(report.summary.stateCounts.verified, 0);
  assert.equal(report.summary.stateCounts.limited, 0);
  assert.equal(report.summary.liveVerifiedCount, 0);
  assert.equal(report.summary.liveVerifiedLabel, '0/40 live verified');
  assert.equal(report.asOf, null);
  for (const row of report.rows) {
    assert.ok(['unknown', 'configuration-required', 'unavailable'].includes(row.state), `${row.id} -> ${row.state}`);
    assert.equal(row.liveVerification.verified, false);
    assert.equal(row.liveVerification.status, 'unknown');
  }
  assert.equal(rowOf(report, 'docker').state, 'unknown');
  assert.equal(rowOf(report, 'docker').reason, 'health_source_missing');
  assert.equal(report.rows.filter((row) => row.catalogVerification?.state === 'live-verified').length, 5);
  assert.deepEqual(report.sources.map((source) => [source.source, source.status]), [
    ['health', 'missing'],
    ['installed', 'missing'],
    ['connections', 'missing'],
    ['operations', 'missing'],
    ['liveEvidence', 'missing'],
    ['implementation', 'missing'],
  ]);
});

test('Available requires healthy evidence and an explicit not-enabled state; Enabled requires healthy enabled state', () => {
  let report = evaluatePluginHealth(baselineInput());
  let git = rowOf(report, 'git');
  assert.equal(git.state, 'available');
  assert.equal(git.stateLabel, 'Available');
  assert.equal(git.remedy.kind, 'enable');
  assert.equal(git.health.ok, true);
  assert.deepEqual(git.installed, { installed: true, enabled: false });

  const enabledInput = baselineInput();
  enabledInput.health = {
    records: {
      ...enabledInput.health.records,
      git: { ...enabledInput.health.records.git, enabled: true },
    },
  };
  report = evaluatePluginHealth(enabledInput);
  git = rowOf(report, 'git');
  assert.equal(git.state, 'enabled');
  assert.equal(git.stateLabel, 'Enabled');
  assert.equal(git.remedy.kind, 'none');
  assert.deepEqual(git.remedy.steps, []);
  assert.equal(report.summary.liveVerifiedCount, 5);

  report = evaluatePluginHealth(withProvider({ providerId: 'github', configured: true }));
  const github = rowOf(report, 'github');
  assert.equal(github.state, 'available');
  assert.equal(github.stateLabel, 'Available');
  assert.equal(github.remedy.kind, 'connect');
  assert.equal(github.liveVerification.verified, false);
});

test('Connected vs Verified: OAuth identity verification is distinct from live capability verification', () => {
  let report = evaluatePluginHealth(withGitHubConnection({ identityVerified: false }));
  let github = rowOf(report, 'github');
  assert.equal(github.state, 'connected');
  assert.equal(github.stateLabel, 'Connected');
  assert.equal(github.remedy.kind, 'connect');
  assert.equal(github.account.identityVerified, false);
  assert.equal(github.liveVerification.verified, false);
  assert.equal(report.summary.liveVerifiedCount, 5);

  report = evaluatePluginHealth(withGitHubConnection({ identityVerified: true }));
  github = rowOf(report, 'github');
  assert.equal(github.state, 'verified');
  assert.equal(github.stateLabel, 'Verified');
  assert.equal(github.account.identityVerified, true);
  assert.equal(github.liveVerification.verified, false);
  assert.match(github.summary, /OAuth account identity is verified/);
  assert.match(github.summary, /not live capability verification/i);
  assert.equal(report.summary.liveVerifiedCount, 5);
  assert.ok(!report.summary.liveVerifiedIds.includes('github'));
});

test('installed registry is the fallback enabled source and its failure stays isolated', () => {
  const input = baselineInput();
  const gitHealth = { ...input.health.records.git };
  delete gitHealth.enabled;
  input.health = { records: { ...input.health.records, git: gitHealth } };
  input.installed = {
    plugins: input.installed.plugins.map((plugin) => (plugin.id === 'git' ? { ...plugin, enabled: true } : plugin)),
  };
  let report = evaluatePluginHealth(input);
  assert.equal(rowOf(report, 'git').state, 'enabled');
  assert.deepEqual(rowOf(report, 'git').installed, { installed: true, enabled: true });

  input.installed = {
    plugins: input.installed.plugins.map((plugin) => (plugin.id === 'git' ? { ...plugin, enabled: false } : plugin)),
  };
  report = evaluatePluginHealth(input);
  assert.equal(rowOf(report, 'git').state, 'available');

  // Installed-source failure does not matter when the health record already
  // carries the enabled flag.
  let failed = baselineInput({ installed: { ok: false, error: 'registry unavailable: token=registry-secret-12345' } });
  report = evaluatePluginHealth(failed);
  assert.equal(rowOf(report, 'git').state, 'available');
  assert.equal(rowOf(report, 'blender').state, 'unavailable');
  assert.ok(!JSON.stringify(report).includes('registry-secret-12345'));

  // When enabled is only knowable from the failed installed registry, Unknown
  // with the redacted source issue — never a guessed Available.
  failed = baselineInput();
  const noEnabled = { ...failed.health.records.git };
  delete noEnabled.enabled;
  failed.health = { records: { ...failed.health.records, git: noEnabled } };
  failed.installed = { ok: false, error: 'registry unavailable: token=registry-secret-12345' };
  report = evaluatePluginHealth(failed);
  const git = rowOf(report, 'git');
  assert.equal(git.state, 'unknown');
  assert.equal(git.reason, 'enabled_state_missing');
  assert.equal(git.sourceIssue.source, 'installed');
  assert.ok(git.sourceIssue.message.includes('[redacted]'));
  assert.equal(rowOf(report, 'docker').state, 'available');
});

test('partial grants map to Limited Access with a permission remedy', () => {
  let report = evaluatePluginHealth(withGitHubConnection({
    status: 'Connected · Limited',
    identityVerified: true,
    missingScopes: ['public_repo'],
    grantedScopes: ['repo:status', 'read:user', 'checks:read', 'pull_requests:read'],
  }));
  let github = rowOf(report, 'github');
  assert.equal(github.state, 'limited');
  assert.equal(github.stateLabel, 'Limited Access');
  assert.equal(github.remedy.kind, 'permission');
  assert.deepEqual(github.scopes.missing, ['public_repo']);
  assert.equal(github.scopes.partial, true);
  assert.equal(github.scopes.status, 'partial');
  assert.match(github.remedy.steps[0], /public_repo/);

  // Missing scopes can also be computed from requested vs granted.
  report = evaluatePluginHealth(withGitHubConnection({
    missingScopes: undefined,
    grantedScopes: ['repo:status', 'read:user'],
  }));
  github = rowOf(report, 'github');
  assert.equal(github.state, 'limited');
  assert.deepEqual(github.scopes.missing, ['public_repo', 'checks:read', 'pull_requests:read']);
  assert.equal(github.scopes.partial, true);

  // Explicit Connected status with missingScopes is still a partial grant.
  report = evaluatePluginHealth(withGitHubConnection({
    status: 'Connected',
    missingScopes: ['read:user'],
    grantedScopes: ['repo:status', 'public_repo', 'read:user', 'checks:read', 'pull_requests:read'],
  }));
  assert.equal(rowOf(report, 'github').state, 'limited');

  // Full requested grant and verified identity -> Verified (still not live verified).
  report = evaluatePluginHealth(withGitHubConnection());
  github = rowOf(report, 'github');
  assert.equal(github.state, 'verified');
  assert.equal(github.scopes.status, 'full');
  assert.equal(github.scopes.missing.length, 0);
  assert.equal(github.liveVerification.verified, false);
  assert.equal(report.summary.liveVerifiedCount, 5);
});

test('Authentication Expired covers reconnect-required, credential expiry and revocation', () => {
  let report = evaluatePluginHealth(withGitHubConnection({
    status: 'Reconnect required',
    needsReconnect: true,
    credentialState: 'expired',
  }));
  let github = rowOf(report, 'github');
  assert.equal(github.state, 'expired');
  assert.equal(github.stateLabel, 'Authentication Expired');
  assert.equal(github.reason, 'reconnect_required');
  assert.equal(github.remedy.kind, 'reconnect');

  report = evaluatePluginHealth(withGitHubConnection({ credentialExpiresAt: '2026-12-22T23:59:59.999Z' }));
  github = rowOf(report, 'github');
  assert.equal(github.state, 'expired');
  assert.equal(github.reason, 'credential_expired');
  assert.equal(github.credential.expired, true);

  report = evaluatePluginHealth(withGitHubConnection({ credentialExpiresAt: '2026-12-23T00:00:00.001Z' }));
  assert.equal(rowOf(report, 'github').state, 'verified');

  // expiresAt <= now is expired.
  report = evaluatePluginHealth(withGitHubConnection({ credentialExpiresAt: NOW }));
  assert.equal(rowOf(report, 'github').state, 'expired');

  report = evaluatePluginHealth(withGitHubConnection({ revoked: true }));
  github = rowOf(report, 'github');
  assert.equal(github.state, 'expired');
  assert.equal(github.reason, 'credential_revoked');
  assert.equal(github.credential.revoked, true);

  report = evaluatePluginHealth(withGitHubConnection({ status: 'Revoked' }));
  assert.equal(rowOf(report, 'github').state, 'expired');

  report = evaluatePluginHealth(withGitHubConnection({ credentialState: 'removed' }));
  assert.equal(rowOf(report, 'github').state, 'expired');

  report = evaluatePluginHealth(withGitHubConnection({ errorCode: 'refresh_failed' }));
  assert.equal(rowOf(report, 'github').state, 'expired');
  assert.equal(rowOf(report, 'github').reason, 'credential_error_refresh_failed');

  // Invalid expiry is Unknown, not Verified.
  report = evaluatePluginHealth(withGitHubConnection({ credentialExpiresAt: 'not-a-date' }));
  github = rowOf(report, 'github');
  assert.equal(github.state, 'unknown');
  assert.equal(github.reason, 'credential_expiry_invalid');

  // Without an explicit now, an expiry timestamp cannot be judged: fail closed.
  const noClock = withGitHubConnection({ credentialExpiresAt: '2027-01-01T00:00:00.000Z' });
  delete noClock.now;
  report = evaluatePluginHealth(noClock);
  github = rowOf(report, 'github');
  assert.equal(github.state, 'unknown');
  assert.equal(github.reason, 'clock_required_for_expiry');
});

test('Configuration Required and Unavailable come from explicit health, provider and catalog facts', () => {
  let report = evaluatePluginHealth(baselineInput());
  let kubernetes = rowOf(report, 'kubernetes');
  assert.equal(kubernetes.state, 'configuration-required');
  assert.equal(kubernetes.stateLabel, 'Configuration Required');
  assert.equal(kubernetes.remedy.kind, 'configure');
  assert.match(kubernetes.summary, /Configuration Required/);

  let blender = rowOf(report, 'blender');
  assert.equal(blender.state, 'unavailable');
  assert.equal(blender.stateLabel, 'Unavailable');
  assert.equal(blender.remedy.kind, 'configure');
  assert.match(blender.summary, /Unavailable/);

  report = evaluatePluginHealth(withProvider({ providerId: 'github', configured: false }));
  assert.equal(rowOf(report, 'github').state, 'configuration-required');
  assert.equal(rowOf(report, 'github').reason, 'provider_not_configured');

  report = evaluatePluginHealth(baselineInput());
  assert.equal(rowOf(report, 'aws').state, 'configuration-required');
  assert.equal(rowOf(report, 'aws').reason, 'catalog_configuration_required');

  for (const verificationState of ['blocked', 'missing', 'implemented-simulated']) {
    const catalog = CATALOG_ENTRIES.map((entry) => (entry.id === 'aws'
      ? { ...entry, verification: { ...entry.verification, state: verificationState, liveVerified: false, label: verificationState } }
      : entry));
    report = evaluatePluginHealth(baselineInput({ catalog }));
    const aws = rowOf(report, 'aws');
    assert.equal(aws.state, 'unavailable', verificationState);
    assert.equal(aws.stateLabel, 'Unavailable');
    assert.ok(aws.reason.startsWith('catalog_'));
  }

  const input = baselineInput();
  input.implementation = { records: { ...input.implementation.records, github: { kind: 'not-implemented' } } };
  report = evaluatePluginHealth(input);
  assert.equal(rowOf(report, 'github').state, 'unavailable');
  assert.equal(rowOf(report, 'github').reason, 'not_implemented');
});

test('missing, malformed or ambiguous evidence maps to Unknown, never Available', () => {
  // Missing health record for git although the source was read successfully.
  let input = baselineInput();
  const records = { ...input.health.records };
  delete records.git;
  input.health = { records };
  let report = evaluatePluginHealth(input);
  let git = rowOf(report, 'git');
  assert.equal(git.state, 'unknown');
  assert.equal(git.reason, 'health_record_missing');
  assert.equal(git.sourceIssue.source, 'health');
  assert.equal(rowOf(report, 'sqlite').state, 'available');

  // Malformed record only poisons that one row.
  input = baselineInput();
  input.health = { records: { ...input.health.records, git: 'not-a-record' } };
  report = evaluatePluginHealth(input);
  git = rowOf(report, 'git');
  assert.equal(git.state, 'unknown');
  assert.equal(git.reason, 'health_record_invalid');
  assert.equal(rowOf(report, 'sqlite').state, 'available');

  // Healthy but no enabled flag anywhere: do not claim Available.
  input = baselineInput();
  const gitHealth = { ...input.health.records.git };
  delete gitHealth.enabled;
  input.health = { records: { ...input.health.records, git: gitHealth } };
  input.installed = { plugins: input.installed.plugins.filter((plugin) => plugin.id !== 'git') };
  report = evaluatePluginHealth(input);
  git = rowOf(report, 'git');
  assert.equal(git.state, 'unknown');
  assert.equal(git.reason, 'enabled_state_missing');

  // Provider reported without a valid configured flag.
  report = evaluatePluginHealth(withProvider({ providerId: 'github' }));
  assert.equal(rowOf(report, 'github').state, 'unknown');
  assert.equal(rowOf(report, 'github').reason, 'provider_configuration_unknown');

  // A live-verified catalog snapshot without current runtime evidence is Unknown.
  report = evaluatePluginHealth({ catalog: CATALOG_ENTRIES });
  assert.equal(rowOf(report, 'docker').state, 'unknown');
  assert.equal(rowOf(report, 'docker').liveVerification.verified, false);

  // Unrecognized connection status.
  report = evaluatePluginHealth(withGitHubConnection({ status: 'Something Else' }));
  assert.equal(rowOf(report, 'github').state, 'unknown');
  assert.equal(rowOf(report, 'github').reason, 'connection_status_unrecognized');
});

// ---------------------------------------------------------------------------
// Live evidence receipts
// ---------------------------------------------------------------------------

test('live verified is computed only from explicit live evidence receipts (5/40 baseline)', () => {
  const receipts = liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES);
  assert.equal(receipts.length, 5);
  assert.deepEqual(receipts.map((receipt) => receipt.integrationId).sort(), ['docker', 'git', 'ollama', 'playwright', 'sqlite']);
  for (const receipt of receipts) {
    assert.equal(receipt.kind, 'live');
    assert.equal(receipt.live, true);
    assert.equal(receipt.outcome, 'passed');
    assert.equal(receipt.source, 'catalog-snapshot');
    assert.ok(receipt.actionId);
    assert.ok(receipt.evidence.length > 0);
    assert.ok(receipt.verifiedAt);
  }
  assert.deepEqual(liveReceiptsFromCatalogSnapshot(null), []);

  // No receipts -> zero, even though the real catalog flags five live-verified rows.
  let report = evaluatePluginHealth(baselineInput({ liveEvidence: { receipts: [] } }));
  assert.equal(report.summary.liveVerifiedCount, 0);
  assert.equal(report.summary.liveVerifiedLabel, '0/40 live verified');
  assert.equal(report.rows.filter((row) => row.liveVerification.verified).length, 0);
  assert.equal(report.rows.filter((row) => row.liveVerification.status === 'not-verified').length, 40);
  for (const id of ['docker', 'git', 'playwright', 'sqlite', 'ollama']) {
    assert.equal(rowOf(report, id).liveVerification.verified, false);
  }

  // Receipt metadata is shown and tied to the declared action.
  report = evaluatePluginHealth(baselineInput());
  assert.equal(report.summary.liveVerifiedCount, 5);
  const git = rowOf(report, 'git');
  assert.equal(git.liveVerification.verified, true);
  assert.equal(git.liveVerification.status, 'verified');
  assert.equal(git.liveVerification.actionId, 'status');
  assert.equal(git.liveVerification.verifiedAt, '2026-12-21T00:00:00.000Z');
  assert.equal(git.liveVerification.receiptId, 'catalog-snapshot:git:status');
  assert.match(git.liveVerification.label, /^Live verified/);
  assert.equal(rowOf(report, 'aws').liveVerification.verified, false);

  // Malformed receipts are rejected, never counted.
  const valid = receipts[0];
  const { id: _unusedId, ...noId } = valid;
  const invalid = [
    { ...valid, id: 'fixture-receipt', integrationId: 'github', actionId: 'repos.list', fixture: true },
    { ...valid, id: 'kind-not-live', kind: 'fixture' },
    { ...valid, id: 'not-live', live: false },
    { ...valid, id: 'failed-outcome', outcome: 'failed' },
    { ...valid, id: 'wrong-action', actionId: 'no.such.action' },
    { ...valid, id: 'empty-evidence', evidence: '   ' },
    { ...valid, id: 'bad-date', verifiedAt: 'not-a-date' },
    { ...noId },
    { ...valid, id: 'unknown-integration', integrationId: 'not-a-plugin' },
    { ...valid, id: 'missing-action', actionId: '' },
    { ...valid, id: 'mock-source', source: 'fixture-replay' },
  ];
  report = evaluatePluginHealth(baselineInput({
    liveEvidence: { receipts: [...receipts, ...invalid] },
  }));
  assert.equal(report.summary.liveVerifiedCount, 5);
  assert.equal(report.summary.acceptedLiveReceipts, 5);
  assert.equal(report.summary.rejectedLiveReceipts.length, invalid.length);
  const reasons = report.summary.rejectedLiveReceipts.map((item) => item.reason);
  for (const reason of [
    'fixture_never_counts', 'kind_not_live', 'not_explicitly_live', 'outcome_not_passed',
    'action_not_declared', 'missing_evidence', 'invalid_verified_at', 'missing_receipt_id',
    'unknown_integration', 'missing_action',
  ]) {
    assert.ok(reasons.includes(reason), `expected rejection reason ${reason}`);
  }
  assert.equal(rowOf(report, 'github').liveVerification.verified, false);

  // Duplicate valid receipts count once per integration; accepted count is receipt count.
  report = evaluatePluginHealth(baselineInput({
    liveEvidence: { receipts: [...receipts, { ...valid, id: 'duplicate-valid' }] },
  }));
  assert.equal(report.summary.liveVerifiedCount, 5);
  assert.equal(report.summary.acceptedLiveReceipts, 6);
  assert.equal(rowOf(report, valid.integrationId).liveVerification.receiptCount, 2);

  // A failed receipts source makes live verification Unknown, not verified.
  report = evaluatePluginHealth(baselineInput({ liveEvidence: { ok: false, error: 'ledger offline' } }));
  assert.equal(report.summary.liveVerifiedCount, 0);
  assert.equal(rowOf(report, 'git').liveVerification.status, 'unknown');
  assert.equal(rowOf(report, 'git').liveVerification.verified, false);
  const source = report.sources.find((item) => item.source === 'liveEvidence');
  assert.equal(source.status, 'error');
  assert.equal(source.error, 'ledger offline');
});

test('connected OAuth accounts and fixture receipts never inflate the 5/40 live baseline', () => {
  const receipts = liveReceiptsFromCatalogSnapshot(CATALOG_ENTRIES);
  const input = baselineInput();
  input.connections = {
    connections: [
      githubConnection(),
      githubConnection({
        id: 'conn_gitlab', providerId: 'gitlab', providerName: 'GitLab',
        account: { displayName: 'Lena GitLab' },
      }),
    ],
    providers: [
      { providerId: 'github', configured: true },
      { providerId: 'gitlab', configured: true },
    ],
  };
  input.liveEvidence = {
    receipts: [
      ...receipts,
      {
        id: 'fixture:github', integrationId: 'github', actionId: 'repos.list',
        kind: 'live', live: true, outcome: 'passed', verifiedAt: NOW,
        evidence: 'A fixture run only; never counts as live verification.', fixture: true,
      },
    ],
  };
  const report = evaluatePluginHealth(input);
  assert.equal(report.summary.liveVerifiedCount, 5);
  assert.deepEqual(report.summary.liveVerifiedIds, ['docker', 'git', 'playwright', 'sqlite', 'ollama']);
  assert.equal(report.summary.acceptedLiveReceipts, 5);
  assert.ok(report.summary.rejectedLiveReceipts.some((item) => item.reason === 'fixture_never_counts'));
  assert.equal(rowOf(report, 'github').state, 'verified');
  assert.equal(rowOf(report, 'gitlab').state, 'verified');
  assert.equal(rowOf(report, 'github').liveVerification.verified, false);
  assert.equal(rowOf(report, 'gitlab').liveVerification.verified, false);

  // Even with verified connections, zero receipts -> zero live verified.
  const noReceipts = structuredClone(input);
  noReceipts.liveEvidence = { receipts: [] };
  const zero = evaluatePluginHealth(noReceipts);
  assert.equal(zero.summary.liveVerifiedCount, 0);
  assert.equal(rowOf(zero, 'github').state, 'verified');
  assert.equal(rowOf(zero, 'github').liveVerification.verified, false);
});

// ---------------------------------------------------------------------------
// Fail isolation and guidance
// ---------------------------------------------------------------------------

test('one failing source becomes Unknown only for rows that depend on it', () => {
  // Local health source fails: the 7 local rows are Unknown, non-local rows still compute.
  let input = baselineInput({ health: { ok: false, error: 'Local health probe failed: api_key=super-secret-123' } });
  let report = evaluatePluginHealth(input);
  assert.equal(report.rows.length, 40);
  for (const id of LOCAL_IDS) {
    const row = rowOf(report, id);
    assert.equal(row.state, 'unknown', id);
    assert.equal(row.sourceIssue.source, 'health');
    assert.ok(row.sourceIssue.message.includes('[redacted]'));
    assert.ok(!JSON.stringify(row).includes('super-secret-123'));
  }
  assert.equal(rowOf(report, 'aws').state, 'configuration-required');
  assert.equal(rowOf(report, 'github').state, 'configuration-required');
  assert.equal(report.summary.stateCounts.unknown, 7);
  assert.equal(report.summary.stateCounts['configuration-required'], 33);
  assert.equal(report.summary.liveVerifiedCount, 5);

  // Connection source fails: the 8 OAuth-flow rows are Unknown, local and other rows unaffected.
  input = baselineInput({ connections: { ok: false, error: 'connection source failed: Bearer supersecrettoken12345' } });
  report = evaluatePluginHealth(input);
  for (const id of OAUTH_IDS) {
    const row = rowOf(report, id);
    assert.equal(row.state, 'unknown', id);
    assert.equal(row.sourceIssue.source, 'connections');
  }
  assert.equal(rowOf(report, 'git').state, 'available');
  assert.equal(rowOf(report, 'blender').state, 'unavailable');
  assert.equal(rowOf(report, 'kubernetes').state, 'configuration-required');
  assert.equal(rowOf(report, 'aws').state, 'configuration-required');
  assert.equal(report.summary.stateCounts.unknown, 8);
  assert.equal(report.summary.stateCounts.available, 5);
  assert.equal(report.summary.liveVerifiedCount, 5);
  assert.ok(!JSON.stringify(report).includes('supersecrettoken12345'));
  assert.equal(report.sources.find((source) => source.source === 'connections').status, 'error');

  // Malformed single record is isolated to that row.
  input = baselineInput();
  input.health = { records: { ...input.health.records, git: 'malformed' } };
  report = evaluatePluginHealth(input);
  assert.equal(rowOf(report, 'git').state, 'unknown');
  assert.equal(rowOf(report, 'git').reason, 'health_record_invalid');
  assert.equal(rowOf(report, 'docker').state, 'available');
  assert.equal(report.summary.stateCounts.available, 4);

  // Operations source failure affects history fields only, never state.
  input = baselineInput({ operations: { ok: false, error: 'operations unavailable' } });
  report = evaluatePluginHealth(input);
  assert.equal(rowOf(report, 'git').state, 'available');
  assert.equal(rowOf(report, 'github').state, 'configuration-required');
  assert.equal(rowOf(report, 'git').lastSuccess, null);
  assert.equal(rowOf(report, 'git').latestFailure, null);
  assert.equal(report.sources.find((source) => source.source === 'operations').status, 'error');
});

test('guided remedies follow the canonical state for connect/reconnect/configure/permission/recheck', () => {
  let report = evaluatePluginHealth(baselineInput());
  assert.equal(rowOf(report, 'git').remedy.kind, 'enable');
  assert.equal(rowOf(report, 'kubernetes').remedy.kind, 'configure');
  assert.equal(rowOf(report, 'blender').remedy.kind, 'configure');
  assert.ok(rowOf(report, 'kubernetes').remedy.steps.length > 0);

  report = evaluatePluginHealth(withProvider({ providerId: 'github', configured: true }));
  assert.equal(rowOf(report, 'github').remedy.kind, 'connect');
  assert.ok(rowOf(report, 'github').remedy.steps.length > 0);

  report = evaluatePluginHealth(withGitHubConnection({ identityVerified: true }));
  assert.equal(rowOf(report, 'github').remedy.kind, 'none');

  report = evaluatePluginHealth(withGitHubConnection({ identityVerified: false }));
  assert.equal(rowOf(report, 'github').state, 'connected');
  assert.equal(rowOf(report, 'github').remedy.kind, 'connect');

  report = evaluatePluginHealth(withGitHubConnection({ missingScopes: ['read:user'] }));
  assert.equal(rowOf(report, 'github').remedy.kind, 'permission');

  report = evaluatePluginHealth(withGitHubConnection({ status: 'Reconnect required', needsReconnect: true }));
  assert.equal(rowOf(report, 'github').remedy.kind, 'reconnect');

  report = evaluatePluginHealth(baselineInput({ health: { ok: false, error: 'probe failed' } }));
  const unknownRow = rowOf(report, 'git');
  assert.equal(unknownRow.state, 'unknown');
  assert.equal(unknownRow.remedy.kind, 'recheck');
  assert.ok(unknownRow.remedy.steps.length >= 2);

  // Every kind is covered by the state mappings above.
  const seen = new Set();
  const collect = (r) => { for (const row of r.rows) seen.add(row.remedy.kind); };
  for (const r of [
    evaluatePluginHealth(baselineInput()),
    evaluatePluginHealth(withProvider({ providerId: 'github', configured: true })),
    evaluatePluginHealth(withGitHubConnection({ identityVerified: true })),
    evaluatePluginHealth(withGitHubConnection({ identityVerified: false })),
    evaluatePluginHealth(withGitHubConnection({ missingScopes: ['read:user'] })),
    evaluatePluginHealth(withGitHubConnection({ status: 'Reconnect required', needsReconnect: true })),
    evaluatePluginHealth(baselineInput({ health: { ok: false, error: 'probe failed' } })),
  ]) collect(r);
  for (const kind of PLUGIN_HEALTH_REMEDY_KINDS) assert.ok(seen.has(kind), `remedy kind ${kind} not covered`);
});

// ---------------------------------------------------------------------------
// Redaction and history
// ---------------------------------------------------------------------------

test('redactSecrets removes credential shapes from error strings', () => {
  const cases = [
    ['Bearer abcdefghijklmnopqrstuvwxyz012345', ['abcdefghijklmnopqrstuvwxyz012345']],
    ['Basic dXNlcjpwYXNzd29yZA==', ['dXNlcjpwYXNzd29yZA']],
    ['failed token=supersecretvalue123&x=1', ['supersecretvalue123']],
    ['api_key: "sk-live-1234567890abcdef"', ['sk-live-1234567890abcdef']],
    ['"access_token": "abc123def456"', ['abc123def456']],
    ['"password": "hunter2"', ['hunter2']],
    ['Authorization: Bearer abcdefghij', ['abcdefghij']],
    ['see https://user:password@example.test/path?access_token=abc123#frag', ['password', 'abc123', 'frag']],
    [`github ${TEST_TOKENS.github}`, [TEST_TOKENS.github]],
    [`aws ${TEST_TOKENS.aws}`, [TEST_TOKENS.aws]],
    ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature12345', ['eyJhbGciOiJIUzI1NiJ9', 'signature12345']],
    [TEST_TOKENS.pem, ['MIIEvQIBADANBgkqhkiG9w0BAQEFAASC']],
    ['opaque a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0', ['a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0']],
    ['header { "password": "hunter2", "ok": true }', ['hunter2']],
  ];
  for (const [value, secrets] of cases) {
    const out = redactSecrets(value);
    for (const secret of secrets) assert.ok(!out.includes(secret), `${secret} leaked in: ${out}`);
    assert.ok(out.includes('[redacted]') || out.includes('omitted'), `no redaction marker in: ${out}`);
  }
  assert.equal(redactSecrets(null), '');
  assert.equal(redactSecrets(undefined), '');
  assert.equal(redactSecrets({ token: 'not-a-string' }), '');
  assert.ok(redactSecrets('x'.repeat(1000), 50).length <= 50);
});

test('evaluated error surfaces are redacted end to end', () => {
  const input = baselineInput();
  const secrets = [
    TEST_TOKENS.endToEndGithub,
    TEST_TOKENS.endToEndOpenai,
    'eyJSECRETPAYLOAD11111.eyJSECRETPAYLOAD22222.eyJSECRETSIGNATURE33333',
  ];
  input.operations = {
    records: {
      github: {
        lastSuccess: { at: '2026-12-22T10:00:00.000Z', actionId: 'repos.list', title: 'List repositories', summary: 'Returned 3 repositories.' },
        latestFailure: {
          at: '2026-12-22T11:00:00.000Z',
          actionId: 'pulls.summary',
          title: 'Fetch failed',
          code: 'http_401',
          message: `Denied Bearer ${secrets[0]} api_key=${secrets[1]} url https://user:password@api.github.test/x?access_token=${secrets[2]}#frag`,
          remedy: `Use Authorization: Bearer ${secrets[2]}`,
        },
      },
    },
  };
  input.health = {
    records: {
      ...input.health.records,
      blender: {
        ...input.health.records.blender,
        health: {
          ok: false,
          error: {
            code: 'missing_tool',
            message: `Missing tool; JWT ${secrets[2]}`,
            remedy: `Run export TOKEN=${secrets[0]}`,
          },
        },
      },
    },
  };
  input.connections = { ok: false, error: `connection source failed token=${secrets[1]}` };

  const report = evaluatePluginHealth(input);
  const json = JSON.stringify(report);
  for (const secret of secrets) assert.ok(!json.includes(secret), `secret leaked: ${secret}`);
  for (const fragment of ['password', 'access_token=', 'User:password']) {
    assert.ok(!json.includes(fragment), `credential fragment leaked: ${fragment}`);
  }
  const github = rowOf(report, 'github');
  assert.ok(github.latestFailure.message.includes('[redacted]'));
  assert.ok(github.latestFailure.remedy.includes('[redacted]'));
  const blender = rowOf(report, 'blender');
  assert.ok(blender.health.message.includes('[redacted]'));
  assert.ok(blender.latestFailure.message.includes('[redacted]'));
  assert.ok(blender.remedy.steps[0].includes('[redacted]'));
  const connectionsSource = report.sources.find((source) => source.source === 'connections');
  assert.equal(connectionsSource.status, 'error');
  assert.ok(connectionsSource.error.includes('[redacted]'));
  assert.ok(!JSON.stringify(report).includes('SuperSecret'));
});

test('last success, latest redacted failure and last check are retained independently', () => {
  const input = baselineInput();
  input.connections = { connections: [githubConnection()], providers: [{ providerId: 'github', configured: true }] };
  input.operations = {
    records: {
      github: {
        lastSuccess: { at: '2026-12-22T10:00:00.000Z', actionId: 'repos.list', title: 'List repositories', summary: 'Returned 3 repositories.' },
        latestFailure: {
          at: '2026-12-22T11:00:00.000Z', actionId: 'pulls.summary', title: 'Summarize PR',
          message: 'Rate limited; retry later.', code: 'rate_limited', remedy: 'Wait then retry.',
        },
        lastCheck: { at: '2026-12-22T09:00:00.000Z', ok: true },
      },
    },
  };
  let report = evaluatePluginHealth(input);
  let github = rowOf(report, 'github');
  assert.equal(github.state, 'verified');
  assert.deepEqual(github.lastSuccess, {
    at: '2026-12-22T10:00:00.000Z',
    actionId: 'repos.list',
    title: 'List repositories',
    summary: 'Returned 3 repositories.',
  });
  assert.deepEqual(github.latestFailure, {
    at: '2026-12-22T11:00:00.000Z',
    actionId: 'pulls.summary',
    title: 'Summarize PR',
    message: 'Rate limited; retry later.',
    code: 'rate_limited',
    remedy: 'Wait then retry.',
    source: 'operation',
  });
  // No local adapter health record exists for GitHub, so the caller-supplied
  // operations lastCheck is used; a local row's health checkedAt takes priority.
  assert.equal(github.lastCheck.at, '2026-12-22T09:00:00.000Z');
  assert.equal(github.lastCheck.ok, true);

  // A caller-supplied lastCheck is honoured when there is no adapter health record.
  const second = baselineInput();
  second.operations = {
    records: {
      aws: { lastCheck: { at: '2026-12-22T09:00:00.000Z', ok: false, code: 'configuration_required', message: 'STS is not configured.' } },
    },
  };
  report = evaluatePluginHealth(second);
  const aws = rowOf(report, 'aws');
  assert.equal(aws.lastCheck.at, '2026-12-22T09:00:00.000Z');
  assert.equal(aws.lastCheck.ok, false);
  assert.equal(aws.lastCheck.code, 'configuration_required');
  assert.equal(aws.lastCheck.message, 'STS is not configured.');

  // A failed local health probe is a fallback latestFailure while lastSuccess stays null.
  report = evaluatePluginHealth(baselineInput());
  const blender = rowOf(report, 'blender');
  assert.equal(blender.lastSuccess, null);
  assert.equal(blender.latestFailure.source, 'health-check');
  assert.equal(blender.latestFailure.title, 'Local health check');
  assert.equal(blender.latestFailure.code, 'missing_tool');
  assert.match(blender.latestFailure.message, /Blender/);
  assert.ok(blender.lastCheck);
  assert.equal(blender.lastCheck.ok, false);

  const git = rowOf(report, 'git');
  assert.equal(git.lastSuccess, null);
  assert.equal(git.latestFailure, null);
  assert.equal(git.lastCheck.ok, true);
  assert.equal(git.lastCheck.at, NOW);
});

// ---------------------------------------------------------------------------
// Determinism and malformed catalog entries
// ---------------------------------------------------------------------------

test('evaluator is deterministic, pure, non-mutating and catalog-ordered', () => {
  const input = baselineInput();
  const snapshot = JSON.stringify(input);
  deepFreeze(input);

  const first = evaluatePluginHealth(input);
  const second = evaluatePluginHealth(input);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(JSON.stringify(input), snapshot);
  assert.deepEqual(first.rows.map((row) => row.id), CATALOG_ENTRIES.map((entry) => entry.id));
  assert.equal(first.asOf, NOW);

  // Object key insertion order of the implementation map does not change output.
  const raw = baselineInput();
  const reversed = Object.fromEntries(Object.entries(raw.implementation.records).reverse());
  const reordered = evaluatePluginHealth({ ...raw, implementation: { records: reversed } });
  assert.equal(JSON.stringify(reordered), JSON.stringify(evaluatePluginHealth(raw)));

  // No now supplied means no dynamic timestamp is invented.
  assert.equal(evaluatePluginHealth({ catalog: CATALOG_ENTRIES }).asOf, null);
  assert.throws(() => evaluatePluginHealth({ catalog: CATALOG_ENTRIES, now: 'not-a-date' }), /now/);
  assert.throws(() => evaluatePluginHealth({}), /catalog/);
});

test('invalid catalog entries are counted and skipped without inventing rows', () => {
  const report = evaluatePluginHealth({ catalog: [...CATALOG_ENTRIES, null, 42, {}, { id: '' }] });
  assert.equal(report.rows.length, 40);
  assert.equal(report.summary.total, 40);
  assert.equal(report.summary.invalidCatalogEntries, 4);
  assert.equal(report.catalogCount, 40);
  assert.deepEqual(report.rows.map((row) => row.id), CATALOG_ENTRIES.map((entry) => entry.id));
});
