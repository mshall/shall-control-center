#!/usr/bin/env node
// CI heavy-test admission lease built on atomic GitHub git reference creation.
//
// An admission slot is the GitHub ref `refs/heads/ci-admission/heavy-<bucket>`.
// The ref itself is the lock: `POST /git/refs` is atomic on GitHub and returns
// 422 when the reference already exists, so exactly one run can win a bucket.
// A holder is the commit stored in that ref: an orphan metadata commit holding
// one JSON blob with runId/ref/sha/acquiredAt/expiresAt/bucket/leaseRef. A
// waiter only ever reads that commit; it never deletes/force-updates a ref it
// does not own. Crashed holders are recovered by rolling to the next bucket
// (the old ref simply stops being acquirable and is never shared).
//
// This module only talks to the GitHub REST API (repo git refs/objects), uses
// GITHUB_TOKEN exclusively in the admission/release jobs, and accepts an
// injected request/sleep/now so all races are testable without network.
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEASE_POLICY = Object.freeze({
  windowMinutes: 45,
  minRemainingMinutes: 30,
  heavyJobTimeoutMinutes: 25,
  releaseJobTimeoutMinutes: 5,
  admissionJobTimeoutMinutes: 70,
  pollIntervalMs: 20_000,
  maxWaitMs: 55 * 60_000,
  maxTransientRetries: 3,
});

export const LEASE_WINDOW_MS = LEASE_POLICY.windowMinutes * 60_000;
export const LEASE_MIN_REMAINING_MS = LEASE_POLICY.minRemainingMinutes * 60_000;
export const LEASE_REF_PREFIX = 'refs/heads/ci-admission/heavy-';
export const LEASE_METADATA_PATH = 'ci-admission-lease.json';
export const LEASE_SCHEMA = 'shall.ci-admission-lease.v1';

// A holder admitted with at least minRemainingMs left in the bucket must be
// able to finish the whole heavy test job (25m) before the bucket ends.
if (LEASE_MIN_REMAINING_MS < LEASE_POLICY.heavyJobTimeoutMinutes * 60_000) {
  throw new Error('invalid lease policy: minRemainingMinutes must cover heavyJobTimeoutMinutes');
}

export class AdmissionError extends Error {
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = 'AdmissionError';
    this.code = code;
    this.details = details;
  }
}

export function realSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/** Pure bucket math: bucket index + [startMs, endMs) window for an instant. */
export function leaseBucket(nowMs, windowMs = LEASE_WINDOW_MS) {
  if (!Number.isFinite(nowMs) || !Number.isFinite(windowMs) || windowMs <= 0) {
    throw new AdmissionError('invalid-clock', 'lease bucket needs a finite clock and positive window');
  }
  const bucket = Math.floor(nowMs / windowMs);
  const startMs = bucket * windowMs;
  return { bucket, startMs, endMs: startMs + windowMs };
}

export function leaseRefForBucket(bucket) {
  return `${LEASE_REF_PREFIX}${bucket}`;
}

export function parseLeaseRef(leaseRef) {
  if (typeof leaseRef !== 'string' || !leaseRef.startsWith(LEASE_REF_PREFIX)) return null;
  const suffix = leaseRef.slice(LEASE_REF_PREFIX.length);
  if (!/^\d+$/.test(suffix)) return null;
  return { bucket: Number(suffix) };
}

/** Deterministic owner identity for one CI run (re-runs of the same run adopt it). */
export function holderFor({ runId, sha, workflow = '' }) {
  const run = String(runId ?? '').trim();
  const commit = String(sha ?? '').trim();
  if (!run || !commit) throw new AdmissionError('missing-run-identity', 'runId and sha are required to derive a lease holder');
  // workflow is not needed for uniqueness (run ids are repository-unique) but
  // makes the identity unambiguous if metadata is ever audited by hand.
  const salt = workflow ? `-${String(workflow).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 24)}` : '';
  return `run-${run}-${commit.slice(0, 12)}${salt}`;
}

function isValidRepo(repo) {
  return typeof repo === 'string' && /^[^\s/]+\/[^\s/]+$/.test(repo);
}

/** Default fetch-backed request: request({method, path, body}) -> {status, data}. */
export function createGithubRequest({
  token,
  apiBase = process.env.GITHUB_API_URL || 'https://api.github.com',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new AdmissionError('fetch-unavailable', 'global fetch is not available');
  const base = String(apiBase).replace(/\/+$/, '');
  return async function request({ method, path: apiPath, body }) {
    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'shall-ci-admission-lease',
    };
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetchImpl(`${base}${apiPath}`, init);
    const text = await response.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    return { status: response.status, data };
  };
}

function iso(ms) {
  return new Date(ms).toISOString();
}

export class HeavyTestAdmission {
  constructor(options = {}) {
    this.repo = options.repo || '';
    this.token = options.token || '';
    this.runId = options.runId !== undefined && options.runId !== null ? String(options.runId) : '';
    this.sha = options.sha || '';
    this.ref = options.ref || '';
    this.workflow = options.workflow || '';
    this.runAttempt = options.runAttempt !== undefined ? String(options.runAttempt) : undefined;
    this.eventName = options.eventName;
    this.now = options.now || (() => Date.now());
    this.sleep = options.sleep || realSleep;
    this.windowMs = options.windowMs ?? LEASE_WINDOW_MS;
    this.minRemainingMs = options.minRemainingMs ?? LEASE_MIN_REMAINING_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? LEASE_POLICY.pollIntervalMs;
    this.maxWaitMs = options.maxWaitMs ?? LEASE_POLICY.maxWaitMs;
    this.apiBase = options.apiBase || process.env.GITHUB_API_URL || 'https://api.github.com';
    this.holder = options.holder || (this.runId && this.sha ? holderFor({ runId: this.runId, sha: this.sha, workflow: this.workflow }) : '');
    this.log = options.log || (() => {});
    this.request = options.request || (this.token
      ? createGithubRequest({ token: this.token, apiBase: this.apiBase, fetchImpl: options.fetchImpl })
      : null);
  }

  _require() {
    if (!this.token) throw new AdmissionError('missing-token', 'GITHUB_TOKEN is required for the admission lease');
    if (!isValidRepo(this.repo)) throw new AdmissionError('missing-repository', 'GITHUB_REPOSITORY must be owner/repo');
    if (!this.request) throw new AdmissionError('missing-request', 'no GitHub request implementation available');
    if (!this.holder) throw new AdmissionError('missing-run-identity', 'GITHUB_RUN_ID and GITHUB_SHA are required');
  }

  _repoPath() {
    return `/repos/${this.repo}`;
  }

  async _api(method, apiPath, body) {
    let last = null;
    for (let attempt = 0; attempt <= LEASE_POLICY.maxTransientRetries; attempt += 1) {
      if (attempt > 0) await this.sleep(Math.min(2000 * attempt, 5000));
      let response;
      try {
        response = await this.request({ method, path: `${this._repoPath()}${apiPath}`, body });
      } catch (error) {
        last = { status: 0, name: error?.name || 'network-error' };
        this.log(`admission: ${method} ${apiPath} network error (${last.name}), retry ${attempt + 1}`);
        continue;
      }
      const status = Number(response?.status) || 0;
      if ((status === 429 || status >= 500) && attempt < LEASE_POLICY.maxTransientRetries) {
        last = { status };
        this.log(`admission: ${method} ${apiPath} status ${status}, retry ${attempt + 1}`);
        continue;
      }
      return { status, data: response?.data ?? null };
    }
    throw new AdmissionError('github-unavailable', `GitHub API ${method} ${apiPath} unavailable after retries`, {
      status: last?.status ?? 0,
    });
  }

  async _lookupLease(leaseRef) {
    const apiRef = leaseRef.replace(/^refs\//, '');
    const refRes = await this._api('GET', `/git/ref/${apiRef}`);
    if (refRes.status === 404) return { exists: false };
    if (refRes.status === 401) throw new AdmissionError('token-rejected', 'GitHub rejected the admission token while reading the lease');
    if (refRes.status !== 200 || !refRes.data?.object?.sha) {
      if (refRes.status === 403) throw new AdmissionError('lease-read-denied', 'the token cannot read the admission lease ref (needs contents: read)');
      return { exists: true, unreadable: true, status: refRes.status };
    }
    const commitSha = String(refRes.data.object.sha);
    const commitRes = await this._api('GET', `/git/commits/${commitSha}`);
    const treeSha = commitRes.data?.tree?.sha;
    if (commitRes.status !== 200 || typeof treeSha !== 'string') {
      return { exists: true, unreadable: true, commitSha };
    }
    const treeRes = await this._api('GET', `/git/trees/${treeSha}`);
    const entry = Array.isArray(treeRes.data?.tree)
      ? treeRes.data.tree.find((item) => item && item.path === LEASE_METADATA_PATH && item.type === 'blob')
      : null;
    if (treeRes.status !== 200 || !entry?.sha) {
      return { exists: true, unreadable: true, commitSha };
    }
    const blobRes = await this._api('GET', `/git/blobs/${entry.sha}`);
    if (blobRes.status !== 200 || typeof blobRes.data?.content !== 'string') {
      return { exists: true, unreadable: true, commitSha };
    }
    let metadata = null;
    try {
      const text = Buffer.from(blobRes.data.content, blobRes.data.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
      metadata = JSON.parse(text);
    } catch {
      metadata = null;
    }
    return { exists: true, commitSha, metadata };
  }

  _isOwnLease(lookup, leaseRef, bucket) {
    const meta = lookup?.metadata;
    if (!meta || typeof meta !== 'object') return false;
    return meta.holder === this.holder
      && meta.leaseRef === leaseRef
      && meta.runId === this.runId
      && meta.sha === this.sha
      && Number(meta.bucket) === bucket.bucket;
  }

  /** Build the metadata commit, then attempt the atomic ref creation. */
  async _tryCreateRef(leaseRef, bucket, nowMs) {
    const metadata = {
      schema: LEASE_SCHEMA,
      holder: this.holder,
      runId: this.runId,
      ...(this.runAttempt ? { runAttempt: this.runAttempt } : {}),
      ref: this.ref,
      sha: this.sha,
      workflow: this.workflow,
      ...(this.eventName ? { eventName: this.eventName } : {}),
      acquiredAt: iso(nowMs),
      expiresAt: iso(bucket.endMs),
      bucket: bucket.bucket,
      leaseRef,
    };
    const writeDenied = (what, status) => {
      if (status === 401) return new AdmissionError('token-rejected', `GitHub rejected the admission token while creating the ${what}`);
      return new AdmissionError('lease-write-denied', `the token cannot write the admission lease (${what} status ${status}); contents: write is required`);
    };

    const blobRes = await this._api('POST', '/git/blobs', {
      content: JSON.stringify(metadata, null, 2),
      encoding: 'utf-8',
    });
    if (blobRes.status !== 201 || !blobRes.data?.sha) {
      if (blobRes.status === 401 || blobRes.status === 403 || blobRes.status === 404 || blobRes.status === 422) {
        throw writeDenied('blob', blobRes.status);
      }
      throw new AdmissionError('lease-create-failed', `GitHub refused the lease metadata blob (status ${blobRes.status})`);
    }
    const treeRes = await this._api('POST', '/git/trees', {
      tree: [{ path: LEASE_METADATA_PATH, mode: '100644', type: 'blob', sha: blobRes.data.sha }],
    });
    if (treeRes.status !== 201 || !treeRes.data?.sha) {
      if (treeRes.status === 401 || treeRes.status === 403 || treeRes.status === 404 || treeRes.status === 422) {
        throw writeDenied('tree', treeRes.status);
      }
      throw new AdmissionError('lease-create-failed', `GitHub refused the lease metadata tree (status ${treeRes.status})`);
    }
    const commitRes = await this._api('POST', '/git/commits', {
      message: `ci admission lease ${this.holder} bucket ${bucket.bucket}`,
      tree: treeRes.data.sha,
      parents: [],
    });
    if (commitRes.status !== 201 || !commitRes.data?.sha) {
      if (commitRes.status === 401 || commitRes.status === 403 || commitRes.status === 404 || commitRes.status === 422) {
        throw writeDenied('commit', commitRes.status);
      }
      throw new AdmissionError('lease-create-failed', `GitHub refused the lease metadata commit (status ${commitRes.status})`);
    }
    const refRes = await this._api('POST', '/git/refs', { ref: leaseRef, sha: commitRes.data.sha });
    if (refRes.status === 201) {
      return { created: true, metadata, commitSha: commitRes.data.sha };
    }
    if (refRes.status === 422) {
      // Another run won the atomic create race. Never retry with force; let the
      // caller read the winning holder and wait.
      return { created: false, busy: true };
    }
    if (refRes.status === 401 || refRes.status === 403 || refRes.status === 404) {
      throw writeDenied('reference', refRes.status);
    }
    throw new AdmissionError('lease-create-failed', `GitHub refused the admission lease ref (status ${refRes.status})`);
  }

  async _pause(pollIntervalMs, deadline) {
    const remaining = deadline - this.now();
    if (remaining <= 0) throw new AdmissionError('admission-timeout', 'no heavy-test admission slot became available before the wait deadline');
    await this.sleep(Math.min(pollIntervalMs, remaining));
  }

  /**
   * Acquire a heavy-test slot. Waits (polling) while the current bucket is held
   * by another run; when the bucket enters its last minRemainingMs the waiter
   * refuses that bucket and moves to the next bucket. Never breaks a foreign
   * ref. Throws AdmissionError (fail closed) on missing/rejected token, denied
   * writes, exhausted wait or GitHub unavailability.
   */
  async acquire() {
    this._require();
    const startedAt = this.now();
    const deadline = startedAt + this.maxWaitMs;
    let lastWaitLog = 0;
    for (;;) {
      const currentNow = this.now();
      if (currentNow >= deadline) {
        throw new AdmissionError('admission-timeout', `no heavy-test admission slot became available within ${Math.round(this.maxWaitMs / 1000)}s`);
      }
      const bucket = leaseBucket(currentNow, this.windowMs);
      const remainingInBucket = bucket.endMs - currentNow;
      if (remainingInBucket < this.minRemainingMs) {
        // Refuse this bucket: a holder would not be guaranteed the full heavy
        // job timeout before the bucket rolls.
        const wait = bucket.endMs - currentNow;
        const allowed = deadline - currentNow;
        this.log(`admission: only ${Math.round(remainingInBucket / 1000)}s left in bucket ${bucket.bucket}; waiting for the next bucket`);
        await this.sleep(Math.min(wait, allowed));
        continue;
      }
      const leaseRef = leaseRefForBucket(bucket.bucket);
      const lookup = await this._lookupLease(leaseRef);
      if (lookup.exists) {
        if (this._isOwnLease(lookup, leaseRef, bucket)) {
          const meta = lookup.metadata;
          return this._admittedResult({
            reused: true,
            metadata: meta,
            leaseRef,
            bucket,
            commitSha: lookup.commitSha,
          });
        }
        if (currentNow - lastWaitLog >= 60_000) {
          lastWaitLog = currentNow;
          this.log(`admission: bucket ${bucket.bucket} held by another run; waiting (does not break foreign leases)`);
        }
        await this._pause(this.pollIntervalMs, deadline);
        continue;
      }
      if (lookup.unreadable) {
        // An existing ref whose metadata we cannot read is treated as busy.
        await this._pause(this.pollIntervalMs, deadline);
        continue;
      }
      const attempt = await this._tryCreateRef(leaseRef, bucket, currentNow);
      if (attempt.created) {
        return this._admittedResult({
          reused: false,
          metadata: attempt.metadata,
          leaseRef,
          bucket,
          commitSha: attempt.commitSha,
        });
      }
      // 422: someone else won the atomic create race. Loop, read the holder,
      // and poll until it releases or the bucket rolls.
      await this._pause(this.pollIntervalMs, deadline);
    }
  }

  _admittedResult({ reused, metadata, leaseRef, bucket, commitSha }) {
    return {
      admitted: true,
      reused: Boolean(reused),
      holder: this.holder,
      leaseRef,
      bucket: bucket.bucket,
      bucketStart: iso(bucket.startMs),
      bucketEnd: iso(bucket.endMs),
      acquiredAt: metadata?.acquiredAt || null,
      expiresAt: metadata?.expiresAt || iso(bucket.endMs),
      commitSha: commitSha || null,
      runId: this.runId,
      sha: this.sha,
      ref: this.ref,
      workflow: this.workflow,
      repo: this.repo,
    };
  }

  /**
   * Idempotent own-holder release. Deletes the slot ref only after reading its
   * metadata commit and confirming the holder, leaseRef and bucket are ours,
   * then re-reading the ref to confirm it still points at our commit. A
   * foreign holder's ref is never deleted or moved.
   */
  async release(leaseRefInput) {
    this._require();
    const leaseRef = leaseRefInput || '';
    const parsed = parseLeaseRef(leaseRef);
    if (!parsed) throw new AdmissionError('invalid-lease-ref', 'lease ref must be refs/heads/ci-admission/heavy-<bucket>');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const lookup = await this._lookupLease(leaseRef);
      if (!lookup.exists) return { released: true, alreadyReleased: true, leaseRef, holder: this.holder };
      if (lookup.unreadable) return { released: false, reason: 'lease-unreadable', leaseRef, holder: this.holder };
      const meta = lookup.metadata;
      if (!meta || meta.holder !== this.holder) return { released: false, reason: 'not-owner', leaseRef, holder: this.holder };
      if (meta.leaseRef !== leaseRef || Number(meta.bucket) !== parsed.bucket || meta.sha !== this.sha) {
        return { released: false, reason: 'not-owner', leaseRef, holder: this.holder };
      }
      // Re-read the raw ref and make sure it still points at our metadata
      // commit immediately before deleting. GitHub has no compare-and-delete;
      // same-bucket handoffs are serialized by the holder only deleting its
      // own ref, and a missed delete is recovered by the bucket roll.
      const apiRef = leaseRef.replace(/^refs\//, '');
      const again = await this._api('GET', `/git/ref/${apiRef}`);
      if (again.status === 404) return { released: true, alreadyReleased: true, leaseRef, holder: this.holder };
      if (again.status !== 200) throw new AdmissionError('release-read-failed', `GitHub could not re-read the lease ref (status ${again.status})`);
      if (String(again.data?.object?.sha) !== String(lookup.commitSha)) continue;
      const del = await this._api('DELETE', `/git/refs/${apiRef}`);
      if (del.status === 204 || del.status === 200) {
        return { released: true, alreadyReleased: false, leaseRef, holder: this.holder };
      }
      if (del.status === 404) return { released: true, alreadyReleased: true, leaseRef, holder: this.holder };
      if (del.status === 401 || del.status === 403) {
        throw new AdmissionError('release-denied', `the token cannot delete the admission lease (status ${del.status}); contents: write is required`);
      }
      if (del.status === 422 || del.status === 409) {
        // GitHub reports a vanished reference as 422. Re-read before deciding:
        // never turn a same-bucket handoff into a failed release, and never
        // delete a ref that now belongs to someone else.
        const recheck = await this._lookupLease(leaseRef);
        if (!recheck.exists) return { released: true, alreadyReleased: true, leaseRef, holder: this.holder };
        if (recheck.metadata && recheck.metadata.holder !== this.holder) return { released: false, reason: 'not-owner', leaseRef, holder: this.holder };
        throw new AdmissionError('release-failed', `GitHub refused to delete the admission lease (status ${del.status})`);
      }
      throw new AdmissionError('release-failed', `GitHub refused to delete the admission lease (status ${del.status})`);
    }
    return { released: false, reason: 'lease-changed-during-release', leaseRef, holder: this.holder };
  }
}

export function writeGithubOutput(outputPath, record) {
  if (!outputPath) return;
  let text = '';
  for (const [key, value] of Object.entries(record || {})) {
    text += `${key}=${String(value ?? '').replace(/[\r\n]+/g, ' ')}\n`;
  }
  appendFileSync(outputPath, text);
}

function redact(text, secret) {
  let out = String(text ?? '');
  if (secret) out = out.split(secret).join('[redacted]');
  return out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]');
}

function readFlag(argv, name) {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

function parseMaxWait(env) {
  const raw = env.CI_ADMISSION_MAX_WAIT_MINUTES;
  if (raw === undefined || raw === '') return undefined;
  const minutes = Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 60) return NaN;
  return Math.round(minutes * 60_000);
}

/**
 * CLI entry point. Injectable for tests: deps.env, deps.request, deps.now,
 * deps.sleep, deps.stdout, deps.stderr. Returns the process exit code.
 */
export async function runAdmissionCli(argv = [], deps = {}) {
  const env = deps.env || process.env;
  const stdout = deps.stdout || ((line) => process.stdout.write(line));
  const stderr = deps.stderr || ((line) => process.stderr.write(line));
  const command = argv[0];
  const maxWaitMs = parseMaxWait(env);
  if (!['acquire', 'release'].includes(command) || Number.isNaN(maxWaitMs)) {
    stdout(`${JSON.stringify({ ok: false, command: command || null, error: { code: Number.isNaN(maxWaitMs) ? 'invalid-max-wait' : 'usage' } })}\n`);
    return 1;
  }
  const sleep = deps.sleep || realSleep;
  const now = deps.now || (() => Date.now());
  let lease = null;
  try {
    lease = new HeavyTestAdmission({
      repo: env.GITHUB_REPOSITORY,
      token: env.GITHUB_TOKEN || '',
      runId: env.GITHUB_RUN_ID,
      sha: env.GITHUB_SHA,
      ref: env.GITHUB_REF,
      workflow: env.GITHUB_WORKFLOW || '',
      runAttempt: env.GITHUB_RUN_ATTEMPT,
      eventName: env.GITHUB_EVENT_NAME,
      now,
      sleep,
      request: deps.request,
      ...(maxWaitMs !== undefined ? { maxWaitMs } : {}),
    });
    if (command === 'acquire') {
      const result = await lease.acquire();
      writeGithubOutput(env.GITHUB_OUTPUT, {
        admitted: 'true',
        lease_ref: result.leaseRef,
        holder: result.holder,
        bucket: String(result.bucket),
        expires_at: result.expiresAt,
      });
      stdout(`${JSON.stringify({ ok: true, command, ...result, lease_ref: result.leaseRef })}\n`);
      return 0;
    }
    if (env.LEASE_HOLDER && env.LEASE_HOLDER !== lease.holder) {
      throw new AdmissionError('holder-mismatch', 'LEASE_HOLDER does not match this run identity; refusing to release');
    }
    const leaseRef = env.LEASE_REF || readFlag(argv, '--lease-ref') || '';
    const result = await lease.release(leaseRef);
    stdout(`${JSON.stringify({ ok: true, command, ...result, lease_ref: result.leaseRef })}\n`);
    return 0;
  } catch (error) {
    const code = error instanceof AdmissionError ? error.code : 'unexpected-error';
    if (command === 'acquire') writeGithubOutput(env.GITHUB_OUTPUT, { admitted: 'false', reason: code });
    const message = error instanceof AdmissionError ? redact(error.message, env.GITHUB_TOKEN) : redact(error?.name || 'error', env.GITHUB_TOKEN);
    stdout(`${JSON.stringify({ ok: false, command, error: { code, message } })}\n`);
    if (!(error instanceof AdmissionError)) stderr(`${redact(error?.stack || '').slice(0, 2000)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runAdmissionCli(process.argv.slice(2));
}
