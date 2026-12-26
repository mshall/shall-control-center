// Durable checkpoint store for the controller-side remote worker daemon.
//
// state.json is the authoritative snapshot (atomic write, mode 0600) and
// journal.ndjson is the append-only checkpoint journal. Both live OUTSIDE the
// repository, in the local dev application-support directory. A corrupt or
// secret-bearing state fails closed: it is never silently overwritten.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  RemoteWorkerStateError,
  assertNoSecretMaterial,
  isIsoTimestamp,
  sanitizeDetail,
  validateRemoteWorkerState,
} from '../../packages/shall-product/src/remoteWorkerState.js';

export const REMOTE_WORKER_JOURNAL_SCHEMA = 'shall.remote-worker.journal.v1';

export function defaultRemoteWorkerStateDir(nodeName, home = os.homedir()) {
  return path.join(home, 'Library', 'Application Support', 'shall-control-center-dev', 'remote-workers', nodeName);
}

function atomicWriteJson(file, value, { mode = 0o600 } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const body = `${JSON.stringify(value, null, 2)}\n`;
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeFileSync(fd, body, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
    throw error;
  }
  try { fs.chmodSync(file, mode); } catch { /* platform without chmod semantics */ }
  return file;
}

export class RemoteWorkerStore {
  constructor({ dir } = {}) {
    if (typeof dir !== 'string' || !dir.trim()) throw new RemoteWorkerStateError('invalid-input', 'store directory is required');
    this.dir = path.resolve(dir);
    this.statePath = path.join(this.dir, 'state.json');
    this.journalPath = path.join(this.dir, 'journal.ndjson');
    this.seq = null;
  }

  ensureDir() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(this.dir, 0o700); } catch { /* best effort */ }
    return this.dir;
  }

  exists() {
    return fs.existsSync(this.statePath);
  }

  /**
   * Load and validate state. Returns null when no state exists yet.
   * Throws RemoteWorkerStateError('corrupt-state' | 'secret-material') and
   * leaves the file untouched otherwise (fail closed).
   */
  load() {
    if (!fs.existsSync(this.statePath)) return null;
    let raw;
    try {
      raw = fs.readFileSync(this.statePath, 'utf8');
    } catch (error) {
      throw new RemoteWorkerStateError('corrupt-state', `cannot read remote-worker state ${this.statePath}: ${error.message}`);
    }
    if (!raw.trim()) throw new RemoteWorkerStateError('corrupt-state', `remote-worker state ${this.statePath} is empty`);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new RemoteWorkerStateError('corrupt-state', `remote-worker state ${this.statePath} is not valid JSON: ${error.message}`);
    }
    return validateRemoteWorkerState(parsed);
  }

  /**
   * Idempotent creation. If state already exists it is validated and its
   * immutable identity (node/ssh/expected device) must match; nothing is
   * overwritten.
   */
  init(state) {
    validateRemoteWorkerState(state);
    if (this.exists()) {
      const existing = this.load();
      for (const key of ['nodeId', 'nodeName', 'sshHost', 'remoteRoot']) {
        if (existing[key] !== state[key]) throw new RemoteWorkerStateError('state-mismatch', `existing state ${key} differs from --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
      }
      if (JSON.stringify(existing.expectedDevice) !== JSON.stringify(state.expectedDevice)) {
        throw new RemoteWorkerStateError('state-mismatch', 'existing state expectedDevice differs from the requested device identity');
      }
      return { state: existing, created: false };
    }
    this.save(state, { event: 'init', at: state.createdAt });
    return { state, created: true };
  }

  /**
   * Persist a checkpoint: atomic state.json replace, then one append-only
   * journal line. Validates and secret-scans the whole state first.
   */
  save(state, { event = 'checkpoint', at = null, detail = null } = {}) {
    validateRemoteWorkerState(state);
    // Fail closed: never clobber an existing state file that does not parse
    // or validate (an operator must inspect/archive it first).
    if (this.exists()) this.load();
    if (typeof event !== 'string' || !/^[a-z0-9][a-z0-9-]{0,59}$/u.test(event)) throw new RemoteWorkerStateError('invalid-input', 'journal event must be short lowercase text');
    const entryAt = at ?? state.updatedAt;
    if (!isIsoTimestamp(entryAt)) throw new RemoteWorkerStateError('invalid-timestamp', 'journal at must be an ISO-8601 UTC timestamp');
    this.ensureDir();
    atomicWriteJson(this.statePath, state, { mode: 0o600 });
    this.appendJournal(state, { event, at: entryAt, detail });
    return state;
  }

  /**
   * Append one audit line. `detail` is an optional bounded, sanitised note
   * (for example an explicit operator reason). This method alone never
   * touches state.json, which lets a rejected operator attempt be audited
   * while the authoritative checkpoint stays byte-identical.
   */
  appendJournal(state, { event, at, detail = null }) {
    if (detail != null && typeof detail !== 'string') throw new RemoteWorkerStateError('invalid-input', 'journal detail must be text');
    const job = state.activeJobId ? state.jobs.find((candidate) => candidate.id === state.activeJobId) : null;
    const entry = {
      schema: REMOTE_WORKER_JOURNAL_SCHEMA,
      seq: this.#nextSeq(),
      at,
      event,
      nodeId: state.nodeId,
      status: state.status,
      activeJobId: state.activeJobId,
      job: job ? {
        id: job.id, commit: job.commit, status: job.status, attempts: job.attempts,
        maxAttempts: job.maxAttempts, needsReconciliation: job.needsReconciliation,
      } : null,
      connection: {
        state: state.connection.state,
        consecutiveFailures: state.connection.consecutiveFailures,
        nextAttemptAt: state.connection.nextAttemptAt,
        lastFailureKind: state.connection.lastFailure?.kind ?? null,
      },
      heartbeat: {
        state: state.heartbeat.state,
        lastVerifiedAt: state.heartbeat.lastVerifiedAt,
        lastHeartbeatAt: state.heartbeat.lastHeartbeatAt,
      },
      stateSchema: state.schema,
    };
    if (detail != null) entry.detail = sanitizeDetail(detail, 300);
    assertNoSecretMaterial(entry);
    fs.appendFileSync(this.journalPath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(this.journalPath, 0o600); } catch { /* best effort */ }
    return entry;
  }

  #nextSeq() {
    if (this.seq === null) {
      let last = 0;
      if (fs.existsSync(this.journalPath)) {
        for (const line of fs.readFileSync(this.journalPath, 'utf8').split('\n')) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            if (Number.isInteger(parsed.seq) && parsed.seq > last) last = parsed.seq;
          } catch {
            // A torn journal line never rewinds the sequence; state.json stays
            // the authoritative snapshot and load() does not trust the journal.
          }
        }
      }
      this.seq = last;
    }
    this.seq += 1;
    return this.seq;
  }

  readJournal() {
    if (!fs.existsSync(this.journalPath)) return [];
    const entries = [];
    for (const [index, line] of fs.readFileSync(this.journalPath, 'utf8').split('\n').entries()) {
      if (!line.trim()) continue;
      let parsed;
      try { parsed = JSON.parse(line); } catch { throw new RemoteWorkerStateError('corrupt-journal', `journal line ${index + 1} is not valid JSON`); }
      if (parsed.schema !== REMOTE_WORKER_JOURNAL_SCHEMA) throw new RemoteWorkerStateError('corrupt-journal', `journal line ${index + 1} has an unexpected schema`);
      entries.push(parsed);
    }
    return entries;
  }
}

export { atomicWriteJson };
