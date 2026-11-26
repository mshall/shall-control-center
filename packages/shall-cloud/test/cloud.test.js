// §158 multi-cloud pilot: deterministic contract tests for all six adapters,
// paid-operation blocking, expired-authorization rejection, normalization.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { AwsAdapter, CliDetectAdapter, CloudAccessError, authorizationValid, createCloudAdapters, recordConnection } from '../src/index.js';

const SIX = ['aws', 'azure', 'gcp', 'huawei', 'alibaba', 'oci'];

test('registry exposes exactly the six §119 providers', () => {
  const adapters = createCloudAdapters();
  assert.deepEqual(Object.keys(adapters).sort(), SIX.sort());
});

test('contract: every adapter implements the common interface', async () => {
  for (const kind of SIX) {
    // Deterministic: never touch real CLIs/credentials (CI runners have aws but no creds).
    const a = kind === 'aws'
      ? new AwsAdapter({ exec: async () => ({ stdout: '{}' }) })
      : createCloudAdapters()[kind];
    for (const m of ['authenticate', 'listResources', 'capabilities', 'paidOperation']) assert.equal(typeof a[m], 'function', `${kind}.${m}`);
    const caps = a.capabilities();
    assert.equal(caps.readOnly, true, `${kind} must be read-only`);
    assert.equal(caps.paidOperations, 'blocked_without_authorization');
    assert.ok(Array.isArray(await a.listResources()));
  }
});

test('AWS adapter blocks any action outside the read-only allowlist', async () => {
  const a = new AwsAdapter({ exec: async () => ({ stdout: '{}' }) });
  await assert.rejects(() => a.cli(['ec2', 'run-instances']), (e) => e instanceof CloudAccessError && e.reason === 'blocked_operation');
  await assert.rejects(() => a.cli(['iam', 'create-user']), (e) => e.reason === 'blocked_operation');
  await assert.rejects(() => a.cli(['ce', 'get-cost-and-usage']), (e) => e.reason === 'blocked_operation'); // $0.01/request — also blocked
});

test('AWS normalization preserves provider-native metadata under raw', async () => {
  const fixtures = {
    'sts get-caller-identity': { Account: '123456789012', Arn: 'arn:aws:iam::123456789012:user/x' },
    'ec2 describe-instances': { Reservations: [{ Instances: [{ InstanceId: 'i-1', InstanceType: 't3.micro', State: { Name: 'running' }, Tags: [{ Key: 'Name', Value: 'web' }] }] }] },
    'rds describe-db-instances': { DBInstances: [{ DBInstanceIdentifier: 'db1', DBInstanceClass: 'db.t4g.micro', Engine: 'postgres', MultiAZ: true, DBInstanceStatus: 'available' }] },
    'lambda list-functions': { Functions: [{ FunctionName: 'fn1', Runtime: 'nodejs24.x', MemorySize: 128 }] },
  };
  const exec = async (_bin, args) => ({ stdout: JSON.stringify(fixtures[args.slice(0, 2).join(' ')] ?? {}) });
  const a = new AwsAdapter({ exec });
  const auth = await a.authenticate();
  assert.equal(auth.accountId, '123456789012');
  const res = await a.listResources();
  assert.equal(res.length, 3);
  const rds = res.find((r) => r.type === 'rds:instance');
  assert.equal(rds.raw.multiAz, true); // provider-native semantics preserved (§119)
  assert.equal(rds.accountId, '123456789012');
  const ec2 = res.find((r) => r.type === 'ec2:instance');
  assert.equal(ec2.name, 'web');
});

test('paid operations: missing, expired and revoked authorizations are all rejected (§158)', async () => {
  const a = new AwsAdapter({ exec: async () => ({ stdout: '{}' }) });
  await assert.rejects(() => a.paidOperation('ec2:run-instances', null), (e) => e.reason === 'authorization_missing_authorization');
  await assert.rejects(() => a.paidOperation('x', { expiresAt: '2020-01-01T00:00:00Z' }), (e) => e.reason === 'authorization_expired');
  await assert.rejects(() => a.paidOperation('x', { expiresAt: '2999-01-01T00:00:00Z', revokedAt: '2026-01-01' }), (e) => e.reason === 'authorization_revoked');
  // valid authorization is accepted past the gate but still not implemented (honest read-only adapter)
  await assert.rejects(() => a.paidOperation('x', { expiresAt: '2999-01-01T00:00:00Z' }), (e) => e.reason === 'not_implemented');
});

test('authorizationValid boundary conditions', () => {
  assert.equal(authorizationValid({ expiresAt: new Date(Date.now() + 1000).toISOString() }).ok, true);
  assert.equal(authorizationValid({ expiresAt: new Date(Date.now() - 1000).toISOString() }).ok, false);
  assert.equal(authorizationValid({}).ok, false);
});

test('CLI-detect adapters report honest status and never throw', async () => {
  const az = new CliDetectAdapter({ kind: 'azure', cliBinary: 'az', displayName: 'Microsoft Azure' });
  const st = await az.authenticate();
  assert.ok(['cli_present_not_authenticated', 'cli_missing'].includes(st.status));
  assert.ok(st.evidence.length > 5);
});

test('recordConnection persists connection without provisioning (§119)', () => {
  const db = openStore(':memory:');
  migrate(db);
  const id = recordConnection(db, { provider: 'aws', accountId: '990597228737', principal: 'arn:aws:iam::990597228737:user/kiorly_clinics', evidence: 'contract test' });
  const row = db.prepare('SELECT * FROM cloud_connections WHERE id=?').get(id);
  assert.equal(row.status, 'connected_read_only');
  assert.equal(row.provider, 'aws');
});
