// shall-cloud — multi-cloud operations center core (spec §119–§120, §158).
// A common provider abstraction over six clouds. Core rules:
//  - Connecting a provider NEVER provisions resources or enables paid services.
//  - Every adapter is read-only unless a scoped, unexpired financial
//    authorization (shall-policy shape) is presented per operation.
//  - Provider-native metadata is preserved under `raw`; the normalized view
//    is additive, never a replacement.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const run = promisify(execFile);

/** Actions the AWS adapter may perform without an authorization (all free, read-only). */
const AWS_READONLY_ALLOWLIST = new Set([
  'sts get-caller-identity',
  'ec2 describe-instances',
  'rds describe-db-instances',
  'lambda list-functions',
  'budgets describe-budgets',
  'lightsail get-instances',
]);

/** Is a financial authorization (shall-policy Authorization shape) currently valid? */
export function authorizationValid(auth, now = new Date()) {
  if (!auth || typeof auth !== 'object') return { ok: false, reason: 'missing_authorization' };
  if (auth.revokedAt) return { ok: false, reason: 'revoked' };
  if (!auth.expiresAt || new Date(auth.expiresAt) <= now) return { ok: false, reason: 'expired' };
  return { ok: true };
}

export class CloudAccessError extends Error {
  constructor(reason, detail) { super(`${reason}: ${detail ?? ''}`.trim()); this.reason = reason; }
}

export class AwsAdapter {
  constructor({ region = 'eu-central-1', exec = run } = {}) {
    this.kind = 'aws';
    this.region = region;
    this.exec = exec; // injectable for deterministic contract tests
    this.accountId = null;
  }

  async cli(args) {
    const action = args.slice(0, 2).join(' ');
    if (!AWS_READONLY_ALLOWLIST.has(action)) {
      throw new CloudAccessError('blocked_operation', `"${action}" is not on the read-only allowlist (§119/§158: no provisioning, no paid operations)`);
    }
    const { stdout } = await this.exec('aws', [...args, '--region', this.region], { env: { ...process.env, AWS_PAGER: '' } });
    return stdout.trim() ? JSON.parse(stdout) : null;
  }

  async authenticate() {
    const id = await this.cli(['sts', 'get-caller-identity']);
    this.accountId = id.Account;
    return { status: 'authenticated', accountId: id.Account, principal: id.Arn, evidence: 'sts get-caller-identity (read-only, free)' };
  }

  /** Normalized inventory across the read-only allowlist. */
  async listResources() {
    if (!this.accountId) await this.authenticate();
    const out = [];
    const safe = async (fn, map) => { try { return map(await fn()); } catch { return []; } };
    out.push(...await safe(() => this.cli(['ec2', 'describe-instances']), (r) =>
      r.Reservations.flatMap((x) => x.Instances).map((i) => ({
        provider: 'aws', accountId: this.accountId, region: this.region, type: 'ec2:instance',
        id: i.InstanceId, name: (i.Tags ?? []).find((t) => t.Key === 'Name')?.Value ?? null,
        state: i.State?.Name, raw: { instanceType: i.InstanceType },
      }))));
    out.push(...await safe(() => this.cli(['rds', 'describe-db-instances']), (r) =>
      r.DBInstances.map((d) => ({
        provider: 'aws', accountId: this.accountId, region: this.region, type: 'rds:instance',
        id: d.DBInstanceIdentifier, name: d.DBInstanceIdentifier, state: d.DBInstanceStatus,
        raw: { class: d.DBInstanceClass, engine: d.Engine, multiAz: d.MultiAZ },
      }))));
    out.push(...await safe(() => this.cli(['lambda', 'list-functions']), (r) =>
      r.Functions.map((f) => ({
        provider: 'aws', accountId: this.accountId, region: this.region, type: 'lambda:function',
        id: f.FunctionName, name: f.FunctionName, state: 'available',
        raw: { runtime: f.Runtime, memoryMb: f.MemorySize },
      }))));
    return out;
  }

  capabilities() {
    return {
      provider: 'aws', readOnly: true, paidOperations: 'blocked_without_authorization',
      accounts: 'single (credentials-derived)', organizations: 'not queried (paid/free-tier APIs avoided)',
      costExplorer: 'avoided — $0.01/request violates the $0 policy',
    };
  }

  /** Any mutating/paid operation requires a valid scoped authorization (§158). */
  async paidOperation(description, authorization) {
    const v = authorizationValid(authorization);
    if (!v.ok) throw new CloudAccessError(`authorization_${v.reason}`, `paid operation "${description}" rejected (§158: expired/missing authorizations are rejected)`);
    throw new CloudAccessError('not_implemented', 'no paid AWS operation is implemented yet; this adapter currently performs read-only operations only');
  }
}

/** CLI-detecting adapter for providers without a live account configured. */
export class CliDetectAdapter {
  constructor({ kind, cliBinary, displayName }) {
    this.kind = kind;
    this.cliBinary = cliBinary;
    this.displayName = displayName;
  }
  async authenticate() {
    try {
      await this.exec_binary();
      return { status: 'cli_present_not_authenticated', evidence: `${this.cliBinary} found; no account connected (§119: connecting never auto-provisions)` };
    } catch {
      return { status: 'cli_missing', evidence: `${this.cliBinary} not installed on this machine` };
    }
  }
  async exec_binary() { return run(this.cliBinary, ['version']); }
  async listResources() { return []; }
  capabilities() {
    return { provider: this.kind, readOnly: true, paidOperations: 'blocked_without_authorization', note: 'adapter scaffolded; live verification requires an owner-connected account (§158)' };
  }
  async paidOperation(description, authorization) {
    const v = authorizationValid(authorization);
    if (!v.ok) throw new CloudAccessError(`authorization_${v.reason}`, `paid operation "${description}" rejected`);
    throw new CloudAccessError('not_implemented', `${this.displayName} adapter is read-only`);
  }
}

/** Registry of the six §119 provider adapters. */
export function createCloudAdapters() {
  return {
    aws: new AwsAdapter(),
    azure: new CliDetectAdapter({ kind: 'azure', cliBinary: 'az', displayName: 'Microsoft Azure' }),
    gcp: new CliDetectAdapter({ kind: 'gcp', cliBinary: 'gcloud', displayName: 'Google Cloud Platform' }),
    huawei: new CliDetectAdapter({ kind: 'huawei', cliBinary: 'huaweicloud', displayName: 'Huawei Cloud' }),
    alibaba: new CliDetectAdapter({ kind: 'alibaba', cliBinary: 'aliyun', displayName: 'Alibaba Cloud' }),
    oci: new CliDetectAdapter({ kind: 'oci', cliBinary: 'oci', displayName: 'Oracle Cloud Infrastructure' }),
  };
}

/** Record a cloud connection in the canonical store (connection ≠ provisioning). */
export function recordConnection(db, { provider, accountId, principal, evidence }) {
  db.prepare(`CREATE TABLE IF NOT EXISTS cloud_connections (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, account_id TEXT, principal TEXT,
    status TEXT NOT NULL, evidence TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`).run();
  const id = `cc_${provider}_${randomUUID().slice(0, 8)}`;
  db.prepare('INSERT INTO cloud_connections (id, provider, account_id, principal, status, evidence) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, provider, accountId ?? null, principal ?? null, 'connected_read_only', evidence ?? null);
  return id;
}
