#!/usr/bin/env node
// Local PR-train control for Shall CI. Pure policy is exported for tests; the
// CLI keeps its state in <git-dir>/shall-pr-train-state.json (or
// SHALL_PR_TRAIN_STATE/--state) which is NEVER committed. This coordinator is
// local discipline: it cannot make other operators obey it.
//
// Rules (see docs/implementation/workstreams/v10-ci-pr-train-admission.md):
//  - one batch of 5..10 compatible reviewable changes, single area, high-risk
//    work isolated to high-risk-only trains;
//  - evidence-only (report/r01/docs) trains rejected; source changes must
//    bundle a report or r01 refresh entry;
//  - all manifest entries need a passed, current local check at the same head;
//  - one open train; a NEW train only after 3600s since lastOpenedAt; updates
//    to the open train are allowed inside the hour;
//  - plan/validate and all remote subcommands require capacity-gate allow
//    (busy/tight/unknown/stale => defer exit 2, no remote call);
//  - record-* only mutate local state; state is written only after success;
//  - merge requires green PR checks, the reviewed PR head (headRefOid must be
//    present and equal the checked head) and a green main `ci` push run for the
//    exact resolved merge commit; record-merged requires the explicit merge
//    SHA (--merge-sha or manifest.mergeSha) and binds the run to it; never
//    pushes to main. A missing merge SHA never clears the open train.
//
// Exit codes: 0 allow, 2 defer (including invalid admission), 1 usage/IO error.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateCapacity, resolveGitDir } from './capacity-gate.mjs';

export const TRAIN_KINDS = Object.freeze(['source', 'ci', 'test', 'docs', 'report', 'r01']);
export const TRAIN_WORK_KINDS = Object.freeze(['source', 'ci', 'test']);
export const TRAIN_RISKS = Object.freeze(['low', 'medium', 'high']);
export const TRAIN_DEFAULTS = Object.freeze({
  minBatch: 5,
  maxBatch: 10,
  hourlyLimitMs: 3_600_000,
  maxLocalCheckAgeMs: 6 * 3_600_000,
  maxFutureSkewMs: 5 * 60_000,
});
export const TRAIN_STATE_SCHEMA = 'shall.pr-train.state.v1';
export const TRAIN_EXIT = Object.freeze({ allow: 0, defer: 2, error: 1 });

class CliError extends Error {
  constructor(code, exit = TRAIN_EXIT.error) {
    super(code);
    this.name = 'CliError';
    this.code = code;
    this.exit = exit;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sha256(text) {
  return createHash('sha256').update(String(text)).digest('hex');
}

function toMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const ms = /^\d+$/.test(value.trim()) ? Number(value.trim()) : Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

export function manifestDigest(manifest) {
  return sha256(JSON.stringify(manifest ?? null));
}

export function trainIdForManifest(manifest) {
  if (isPlainObject(manifest) && typeof manifest.id === 'string' && manifest.id.trim()) return manifest.id.trim();
  const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];
  const basis = entries.map((entry) => `${entry?.id || ''}:${entry?.kind || ''}:${entry?.area || ''}`).join('|');
  return `train-${sha256(basis).slice(0, 10)}`;
}

/** Validate a batch manifest. Pure. */
export function validateManifest(manifest, options = {}) {
  const minBatch = options.minBatch ?? TRAIN_DEFAULTS.minBatch;
  const maxBatch = options.maxBatch ?? TRAIN_DEFAULTS.maxBatch;
  const errors = [];
  const add = (code, detail, entryId) => errors.push({ code, detail, ...(entryId ? { entryId } : {}) });
  const base = { ok: false, trainId: trainIdForManifest(manifest), errors, entries: [], area: null };
  if (!isPlainObject(manifest)) {
    add('manifest-malformed', 'manifest must be a JSON object');
    return base;
  }
  const idText = typeof manifest.id === 'string' ? manifest.id.trim() : '';
  if (idText && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(idText)) add('invalid-train-id', 'manifest id must match [A-Za-z0-9][A-Za-z0-9._-]{0,79}');
  if (manifest.headSha !== undefined && (typeof manifest.headSha !== 'string' || !manifest.headSha.trim())) add('invalid-head-sha', 'manifest headSha must be a non-empty string when present');
  if (manifest.branch !== undefined && (typeof manifest.branch !== 'string' || !manifest.branch.trim())) add('invalid-branch', 'manifest branch must be a non-empty string when present');
  const rawEntries = manifest.entries;
  if (!Array.isArray(rawEntries)) {
    add('manifest-malformed', 'entries must be an array');
    return base;
  }
  if (rawEntries.length < minBatch) add('batch-too-small', `batch must contain at least ${minBatch} entries`);
  if (rawEntries.length > maxBatch) add('batch-too-large', `batch must contain at most ${maxBatch} entries`);

  const entries = [];
  const ids = new Set();
  rawEntries.forEach((raw, index) => {
    const label = isPlainObject(raw) && typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `entries[${index}]`;
    if (!isPlainObject(raw)) {
      add('entry-malformed', 'entry must be an object', label);
      return;
    }
    const mark = (code, detail) => add(code, detail, label);
    if (typeof raw.id !== 'string' || !raw.id.trim()) mark('invalid-entry-id', 'id must be a non-empty string');
    else if (ids.has(raw.id.trim())) mark('duplicate-entry-id', `duplicate entry id ${raw.id.trim()}`);
    else ids.add(raw.id.trim());
    if (!TRAIN_KINDS.includes(raw.kind)) mark('invalid-kind', `kind must be one of ${TRAIN_KINDS.join('|')}`);
    if (typeof raw.area !== 'string' || !raw.area.trim()) mark('invalid-area', 'area must be a non-empty string');
    if (typeof raw.topic !== 'string' || !raw.topic.trim()) mark('invalid-topic', 'topic must be a non-empty string');
    if (!TRAIN_RISKS.includes(raw.risk)) mark('invalid-risk', `risk must be one of ${TRAIN_RISKS.join('|')}`);
    if (!Array.isArray(raw.files) || raw.files.length === 0) mark('invalid-files', 'files must be a non-empty array');
    else {
      const seenFiles = new Set();
      for (const file of raw.files) {
        if (typeof file !== 'string' || !file.trim()) {
          mark('invalid-files', 'files must be non-empty strings');
          break;
        }
        const normalized = file.trim().replace(/\\/g, '/');
        if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) || normalized.split('/').includes('..') || seenFiles.has(normalized)) {
          mark('invalid-files', `file path must be a unique relative path without ..: ${file}`);
          break;
        }
        seenFiles.add(normalized);
      }
    }
    entries.push({
      id: typeof raw.id === 'string' ? raw.id.trim() : '',
      kind: raw.kind,
      area: typeof raw.area === 'string' ? raw.area.trim() : '',
      topic: typeof raw.topic === 'string' ? raw.topic.trim() : '',
      risk: raw.risk,
      files: Array.isArray(raw.files) ? raw.files.filter((file) => typeof file === 'string') : [],
    });
  });

  // Compatibility rules. A train is one thematic area; so an "area" is the
  // unit of relatedness. High-risk work is isolated in a high-risk-only train
  // of its own area so a risky change never rides an unrelated batch.
  const areas = [...new Set(entries.map((entry) => entry.area).filter(Boolean))];
  if (areas.length > 1) add('unrelated-areas', `a train must stay in one area; got: ${areas.join(', ')}`);
  const hasHighRisk = entries.some((entry) => entry.risk === 'high');
  if (hasHighRisk && entries.some((entry) => entry.risk !== 'high')) add('high-risk-mixed', 'high-risk work must be isolated in a high-risk-only train');
  const hasWork = entries.some((entry) => TRAIN_WORK_KINDS.includes(entry.kind));
  if (entries.length > 0 && !hasWork) add('evidence-only-train', 'a train needs at least one source/ci/test entry; evidence-only trains are rejected');
  if (entries.some((entry) => entry.kind === 'source') && !entries.some((entry) => entry.kind === 'report' || entry.kind === 'r01')) {
    add('source-missing-report-refresh', 'source changes must bundle a report or r01 refresh entry');
  }

  return {
    ok: errors.length === 0,
    trainId: trainIdForManifest(manifest),
    errors,
    entries,
    area: areas.length === 1 ? areas[0] : null,
  };
}

function normalizeCheckRecords(checks) {
  if (!isPlainObject(checks)) return null;
  if (Array.isArray(checks.entries)) return checks.entries.filter(isPlainObject);
  if (isPlainObject(checks.entries)) {
    return Object.entries(checks.entries).map(([id, record]) => ({ id, ...(isPlainObject(record) ? record : {}) }));
  }
  if (Array.isArray(checks.checks)) return checks.checks.filter(isPlainObject);
  return null;
}

/** Validate the local-checks input: every manifest entry passed at one current head. */
export function validateChecks(manifest, checks, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const maxAgeMs = options.maxLocalCheckAgeMs ?? TRAIN_DEFAULTS.maxLocalCheckAgeMs;
  const maxFutureSkewMs = options.maxFutureSkewMs ?? TRAIN_DEFAULTS.maxFutureSkewMs;
  const errors = [];
  const add = (code, detail, entryId) => errors.push({ code, detail, ...(entryId ? { entryId } : {}) });
  const result = { ok: false, errors, headSha: null, checkedAt: null, records: 0 };
  if (!isPlainObject(checks)) {
    add('checks-missing', 'a local checks JSON input is required');
    return result;
  }
  const headSha = typeof checks.headSha === 'string' ? checks.headSha.trim() : '';
  if (!headSha) add('checks-missing-head-sha', 'checks.headSha must be the checked head commit');
  else result.headSha = headSha;
  const checkedMs = toMs(checks.checkedAt);
  if (checkedMs === null) add('checks-missing-checked-at', 'checks.checkedAt must be an ISO timestamp');
  else {
    result.checkedAt = iso(checkedMs);
    if (now - checkedMs > maxAgeMs) add('checks-stale', `local checks are older than ${Math.round(maxAgeMs / 60000)} minutes`);
    if (checkedMs - now > maxFutureSkewMs) add('checks-clock-skew', 'checks.checkedAt is in the future');
  }
  if (typeof manifest?.headSha === 'string' && manifest.headSha.trim() && headSha && manifest.headSha.trim() !== headSha) {
    add('checks-stale-head', 'checks.headSha does not match manifest.headSha');
  }
  const records = normalizeCheckRecords(checks);
  if (!records) {
    add('checks-missing-entries', 'checks.entries must map entry ids to check records (or be an array)');
    return result;
  }
  result.records = records.length;
  const byId = new Map();
  for (const record of records) {
    if (typeof record.id === 'string' && !byId.has(record.id)) byId.set(record.id, record);
  }
  const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];
  for (const raw of entries) {
    const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
    if (!id) continue;
    const record = byId.get(id);
    if (!record) {
      add('checks-missing-entry', `no local check record for ${id}`, id);
      continue;
    }
    const status = String(record.status ?? '').toLowerCase();
    if (status !== 'passed') add('checks-not-passed', `local check for ${id} is ${status || 'missing'}`, id);
    if (record.sha !== undefined && String(record.sha) !== headSha) add('checks-sha-mismatch', `local check for ${id} was run at a different head`, id);
    if (record.checkedAt !== undefined) {
      const recordMs = toMs(record.checkedAt);
      if (recordMs === null) add('checks-stale', `local check for ${id} has an invalid checkedAt`, id);
      else {
        if (now - recordMs > maxAgeMs) add('checks-stale', `local check for ${id} is older than ${Math.round(maxAgeMs / 60000)} minutes`, id);
        if (recordMs - now > maxFutureSkewMs) add('checks-clock-skew', `local check for ${id} is from the future`, id);
      }
    }
  }
  result.ok = errors.length === 0;
  return result;
}

export function initialTrainState() {
  return {
    schema: TRAIN_STATE_SCHEMA,
    openTrain: null,
    lastOpenedAt: null,
    lastMergedAt: null,
    history: [],
  };
}

export function loadTrainState(statePath) {
  if (!statePath || !existsSync(statePath)) return { exists: false, state: initialTrainState(), error: null };
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== TRAIN_STATE_SCHEMA) return { exists: true, state: initialTrainState(), error: 'state-malformed' };
    if (parsed.openTrain !== null && parsed.openTrain !== undefined && !isPlainObject(parsed.openTrain)) {
      return { exists: true, state: initialTrainState(), error: 'state-malformed' };
    }
    return {
      exists: true,
      state: { ...initialTrainState(), ...parsed, history: Array.isArray(parsed.history) ? parsed.history : [] },
      error: null,
    };
  } catch {
    return { exists: true, state: initialTrainState(), error: 'state-malformed' };
  }
}

export function saveTrainState(statePath, state) {
  mkdirSync(path.dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
}

/** Pure one-open-train + rolling-hour state eligibility. */
export function evaluateState(state, { trainId, now, hourlyLimitMs = TRAIN_DEFAULTS.hourlyLimitMs } = {}) {
  const errors = [];
  const add = (code, detail) => errors.push({ code, detail });
  if (!isPlainObject(state) || state.schema !== TRAIN_STATE_SCHEMA) {
    add('state-malformed', 'state is missing or not a shall.pr-train.state.v1 object');
    return { ok: false, mode: null, errors };
  }
  const open = state.openTrain ?? null;
  if (open !== null && (!isPlainObject(open) || typeof open.id !== 'string' || !open.id)) {
    add('state-malformed', 'openTrain must be null or an object with an id');
    return { ok: false, mode: null, errors };
  }
  let lastOpenedMs = null;
  if (state.lastOpenedAt !== null && state.lastOpenedAt !== undefined) {
    lastOpenedMs = toMs(state.lastOpenedAt);
    if (lastOpenedMs === null) {
      add('state-malformed', 'lastOpenedAt is not a timestamp');
      return { ok: false, mode: null, errors };
    }
  }
  if (open) {
    if (open.id === trainId) return { ok: true, mode: 'update', errors: [] };
    add('train-already-open', `train ${open.id} is still open; only one train may be open at a time`);
    return { ok: false, mode: 'new', errors };
  }
  // A new train needs a full rolling hour since the last successful open.
  if (lastOpenedMs !== null) {
    if (now < lastOpenedMs) add('hourly-limit', 'clock is before lastOpenedAt; new train deferred');
    else if (now - lastOpenedMs < hourlyLimitMs) add('hourly-limit', `wait ${Math.ceil((hourlyLimitMs - (now - lastOpenedMs)) / 1000)}s before opening a new train`);
  }
  return { ok: errors.length === 0, mode: 'new', errors };
}

/**
 * Pure full admission decision for plan/validate and every remote subcommand.
 * `capacity` is a local snapshot (or undefined when missing => defer).
 */
export function evaluateTrain({ manifest, checks, capacity, state, now = Date.now(), options = {} } = {}) {
  const nowMs = toMs(now);
  const effectiveNow = nowMs === null ? Date.now() : nowMs;
  const manifestResult = validateManifest(manifest, options);
  const trainId = manifestResult.trainId;
  const checksInput = checks !== undefined ? checks : manifest?.checks;
  const checksResult = validateChecks(manifest, checksInput, {
    now: effectiveNow,
    maxLocalCheckAgeMs: options.maxLocalCheckAgeMs,
    maxFutureSkewMs: options.maxFutureSkewMs,
  });
  const stateInput = state === undefined ? initialTrainState() : state;
  const stateResult = evaluateState(stateInput, { trainId, now: effectiveNow, hourlyLimitMs: options.hourlyLimitMs });
  const capacityDecision = evaluateCapacity(capacity, { now: effectiveNow, ...(options.capacityOptions || {}) });

  const reasons = [];
  if (!manifestResult.ok) reasons.push('manifest-invalid');
  if (!checksResult.ok) reasons.push('local-checks-invalid');
  for (const error of stateResult.errors) reasons.push(error.code);
  if (capacityDecision.decision !== 'allow') reasons.push(`capacity:${capacityDecision.reason}`);
  const decision = reasons.length === 0 ? 'allow' : 'defer';

  return {
    decision,
    action: 'plan',
    ok: decision === 'allow',
    trainId,
    mode: stateResult.mode,
    reasons: [...new Set(reasons)],
    entryCount: manifestResult.entries.length,
    area: manifestResult.area,
    manifest: {
      ok: manifestResult.ok,
      errors: manifestResult.errors,
      entryCount: manifestResult.entries.length,
      area: manifestResult.area,
    },
    checks: {
      ok: checksResult.ok,
      errors: checksResult.errors,
      headSha: checksResult.headSha,
      checkedAt: checksResult.checkedAt,
    },
    state: {
      ok: stateResult.ok,
      mode: stateResult.mode,
      errors: stateResult.errors,
      openTrain: isPlainObject(stateInput?.openTrain) ? stateInput.openTrain.id ?? null : null,
      lastOpenedAt: stateInput?.lastOpenedAt ?? null,
    },
    capacity: capacityDecision,
    now: iso(effectiveNow),
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function manifestEntryIds(manifest) {
  return (Array.isArray(manifest?.entries) ? manifest.entries : [])
    .map((entry) => (typeof entry?.id === 'string' ? entry.id.trim() : ''))
    .filter(Boolean);
}

function historyItemFromOpen(open) {
  return {
    id: open.id,
    openedAt: open.openedAt,
    updatedAt: open.updatedAt,
    mergedAt: null,
    entryCount: open.entryCount,
    prNumber: open.prNumber ?? null,
  };
}

function updateHistory(state, id, updater) {
  const index = state.history.findIndex((item) => item && item.id === id);
  if (index >= 0) state.history[index] = { ...state.history[index], ...updater(state.history[index]) };
}

/** Record a successfully opened PR locally. First open consumes the hour; repeats are no-ops. */
export function applyRecordOpen(state, { manifest, trainId, now, pr = {}, branch, checksHeadSha = null } = {}) {
  const current = clone({ ...initialTrainState(), ...(isPlainObject(state) ? state : {}) });
  const nowMs = toMs(now);
  if (nowMs === null) return { ok: false, errors: [{ code: 'invalid-now', detail: 'now must be a timestamp' }] };
  const time = iso(nowMs);
  const id = trainId || trainIdForManifest(manifest);
  const manifestResult = validateManifest(manifest);
  if (!manifestResult.ok) return { ok: false, errors: manifestResult.errors };
  if (isPlainObject(current.openTrain) && current.openTrain.id === id) {
    return { ok: true, idempotent: true, state: current };
  }
  const eligibility = evaluateState(current, { trainId: id, now: nowMs });
  if (!eligibility.ok) return { ok: false, errors: eligibility.errors };
  const entries = manifestEntryIds(manifest);
  const open = {
    id,
    area: manifestResult.area,
    entries,
    entryCount: entries.length,
    openedAt: time,
    updatedAt: time,
    ...(Number.isInteger(pr?.number) ? { prNumber: pr.number } : {}),
    ...(typeof pr?.url === 'string' && pr.url ? { prUrl: pr.url } : {}),
    ...(typeof branch === 'string' && branch ? { branch } : {}),
    ...(checksHeadSha ? { checksHeadSha } : {}),
    manifestDigest: manifestDigest(manifest),
  };
  current.openTrain = open;
  current.lastOpenedAt = time;
  current.history = [...(Array.isArray(current.history) ? current.history : []), historyItemFromOpen(open)];
  return { ok: true, idempotent: false, state: current };
}

/** Update the already-open train's local record. Does not touch the hour window. */
export function applyRecordUpdate(state, { manifest, trainId, now, pr = {} } = {}) {
  const current = clone({ ...initialTrainState(), ...(isPlainObject(state) ? state : {}) });
  const nowMs = toMs(now);
  if (nowMs === null) return { ok: false, errors: [{ code: 'invalid-now', detail: 'now must be a timestamp' }] };
  if (!isPlainObject(current.openTrain)) return { ok: false, errors: [{ code: 'no-open-train', detail: 'no open train to update' }] };
  const id = trainId || trainIdForManifest(manifest);
  if (current.openTrain.id !== id) return { ok: false, errors: [{ code: 'train-mismatch', detail: `open train is ${current.openTrain.id}, not ${id}` }] };
  const manifestResult = validateManifest(manifest);
  if (!manifestResult.ok) return { ok: false, errors: manifestResult.errors };
  const time = iso(nowMs);
  const entries = manifestEntryIds(manifest);
  current.openTrain = {
    ...current.openTrain,
    entries,
    entryCount: entries.length,
    area: manifestResult.area,
    updatedAt: time,
    ...(Number.isInteger(pr?.number) ? { prNumber: pr.number } : {}),
    ...(typeof pr?.url === 'string' && pr.url ? { prUrl: pr.url } : {}),
    manifestDigest: manifestDigest(manifest),
  };
  updateHistory(current, id, (item) => ({ updatedAt: time, entryCount: entries.length }));
  return { ok: true, idempotent: false, state: current };
}

/**
 * Close the open train only after a green main push `ci` run for the exact
 * merge commit. `mergeSha` is required: a missing value fails closed with
 * `merge-sha-required` and never clears openTrain.
 */
export function applyRecordMerged(state, { trainId, now, mainRun, mergeSha } = {}) {
  const current = clone({ ...initialTrainState(), ...(isPlainObject(state) ? state : {}) });
  const nowMs = toMs(now);
  if (nowMs === null) return { ok: false, errors: [{ code: 'invalid-now', detail: 'now must be a timestamp' }] };
  const expectedSha = typeof mergeSha === 'string' ? mergeSha.trim() : '';
  if (!expectedSha) {
    return { ok: false, errors: [{ code: 'merge-sha-required', detail: 'mergeSha must be the exact merge commit SHA (pass --merge-sha or set manifest.mergeSha)' }] };
  }
  const id = trainId || '';
  if (!isPlainObject(current.openTrain)) {
    const closed = Array.isArray(current.history) ? current.history.find((item) => item && item.id === id && item.mergedAt) : null;
    if (closed) {
      const recordedSha = typeof closed.mergeSha === 'string' ? closed.mergeSha.trim() : '';
      if (!recordedSha) {
        return { ok: false, errors: [{ code: 'closed-history-merge-sha-missing', detail: 'the closed train has no recorded merge sha; cannot prove this repeat is the same merge' }] };
      }
      if (recordedSha.toLowerCase() !== expectedSha.toLowerCase()) {
        return { ok: false, errors: [{ code: 'merge-sha-mismatch', detail: `the closed train was recorded with merge sha ${closed.mergeSha}` }] };
      }
      return { ok: true, idempotent: true, state: current };
    }
    return { ok: false, errors: [{ code: 'no-open-train', detail: 'no open train to mark merged' }] };
  }
  if (current.openTrain.id !== id) return { ok: false, errors: [{ code: 'train-mismatch', detail: `open train is ${current.openTrain.id}, not ${id}` }] };
  const verdict = evaluateMainRun(mainRun, { mergeSha: expectedSha });
  if (!verdict.green) return { ok: false, errors: verdict.reasons.map((code) => ({ code, detail: 'main run is not verified green' })), mainRun: verdict };
  const time = iso(nowMs);
  current.openTrain = null;
  current.lastMergedAt = time;
  updateHistory(current, id, () => ({ mergedAt: time, updatedAt: time, ...(verdict.sha ? { mergeSha: verdict.sha } : {}) }));
  return { ok: true, idempotent: false, state: current };
}

/** PR statusCheckRollup (gh pr view --json statusCheckRollup) must be green. */
export function evaluatePrChecks(rollup) {
  if (!Array.isArray(rollup) || rollup.length === 0) {
    return { green: false, total: 0, passed: 0, skipped: 0, pending: [], failed: [], reasons: ['pr-checks-missing'] };
  }
  const pending = [];
  const failed = [];
  let passed = 0;
  let skipped = 0;
  for (const check of rollup) {
    if (!isPlainObject(check)) {
      failed.push('malformed');
      continue;
    }
    const name = String(check.name ?? check.context ?? 'check');
    const typename = String(check.__typename ?? '');
    const isStatusContext = typename === 'StatusContext'
      || (check.state !== undefined && check.conclusion === undefined && check.status === undefined);
    if (isStatusContext) {
      const state = String(check.state || '').toUpperCase();
      if (state === 'SUCCESS') passed += 1;
      else if (state === 'PENDING' || state === 'EXPECTED') pending.push(name);
      else failed.push(name);
      continue;
    }
    const status = String(check.status || '').toUpperCase();
    const conclusion = String(check.conclusion || '').toUpperCase();
    if (status && status !== 'COMPLETED') {
      pending.push(name);
      continue;
    }
    if (conclusion === 'SUCCESS') passed += 1;
    else if (conclusion === 'SKIPPED' || conclusion === 'NEUTRAL') skipped += 1;
    else failed.push(name);
  }
  const green = failed.length === 0 && pending.length === 0 && passed > 0;
  const reasons = [];
  if (failed.length > 0) reasons.push('pr-checks-failed');
  if (pending.length > 0) reasons.push('pr-checks-pending');
  if (passed === 0) reasons.push('pr-checks-no-success');
  return { green, total: rollup.length, passed, skipped, pending, failed, reasons };
}

/**
 * Verify the post-merge main push verification: completed, success, event=push,
 * branch main, workflow ci, and head_sha === mergeSha. `mergeSha` is required:
 * a missing/blank value fails closed with `merge-sha-required` so that a green
 * run for an arbitrary commit can never stand in for the merge commit's run.
 */
export function evaluateMainRun(run, { mergeSha } = {}) {
  const expected = typeof mergeSha === 'string' ? mergeSha.trim() : '';
  if (!isPlainObject(run)) {
    return { green: false, reasons: ['main-run-missing', ...(expected ? [] : ['merge-sha-required'])], sha: null };
  }
  const reasons = [];
  const status = String(run.status || '').toLowerCase();
  const conclusion = String(run.conclusion || '').toLowerCase();
  const event = String(run.event || '').toLowerCase();
  const branch = String(run.head_branch ?? run.headBranch ?? '');
  const sha = String(run.head_sha ?? run.headSha ?? run.merge_commit_sha ?? '');
  const name = String(run.name ?? run.workflowName ?? '').toLowerCase();
  const file = String(run.path ?? '');
  if (status !== 'completed') reasons.push('main-run-not-completed');
  if (conclusion !== 'success') reasons.push('main-run-not-green');
  if (event !== 'push') reasons.push('main-run-not-main-push');
  if (branch !== 'main') reasons.push('main-run-not-main');
  if (!expected) reasons.push('merge-sha-required');
  if (!sha) reasons.push('main-run-missing-sha');
  if (expected && sha && sha.toLowerCase() !== expected.toLowerCase()) reasons.push('main-run-sha-mismatch');
  const isCi = name === 'ci' || file === '.github/workflows/ci.yml' || file.endsWith('/.github/workflows/ci.yml');
  if (!isCi) reasons.push('main-run-not-ci');
  return { green: reasons.length === 0, reasons, sha: sha || null, status, conclusion, event, branch, name };
}

// ---------------------------------------------------------------------------
// CLI helpers
// ---------------------------------------------------------------------------

function parseCliArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) { out[arg.slice(2, eq)] = arg.slice(eq + 1); continue; }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { out[arg.slice(2)] = next; i += 1; }
      else out[arg.slice(2)] = true;
    } else out._.push(arg);
  }
  return out;
}

function readJsonFile(filePath, code) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    throw new CliError(code);
  }
}

function readTextFile(filePath, code) {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    throw new CliError(code);
  }
}

function resolveNow(args, deps) {
  if (args.now !== undefined) {
    const ms = toMs(args.now);
    if (ms === null) throw new CliError('invalid-now');
    return ms;
  }
  if (deps.now !== undefined) {
    const value = typeof deps.now === 'function' ? deps.now() : deps.now;
    const ms = toMs(value);
    if (ms !== null) return ms;
  }
  return Date.now();
}

function statePathFor(args, env, cwd) {
  return args.state || env.SHALL_PR_TRAIN_STATE || path.join(resolveGitDir(cwd), 'shall-pr-train-state.json');
}

function loadCapacitySnapshot(snapshotPath) {
  if (!snapshotPath || !existsSync(snapshotPath)) return undefined;
  try {
    return JSON.parse(readFileSync(snapshotPath, 'utf8'));
  } catch {
    return { checkedAt: null, repos: 'malformed-json' };
  }
}

function optionalNumber(values) {
  for (const raw of values) {
    if (raw === undefined || raw === null || raw === '') continue;
    const number = Number(raw);
    if (!Number.isFinite(number) || number < 0) throw new CliError('invalid-capacity-options');
    return number;
  }
  return undefined;
}

function capacityOptionsFrom(args, env) {
  const maxAgeSeconds = optionalNumber([args['max-age-seconds'], env.SHALL_CAPACITY_MAX_AGE_SECONDS]);
  return {
    maxJobs: optionalNumber([args['max-jobs'], env.SHALL_CAPACITY_MAX_JOBS]),
    maxInProgress: optionalNumber([args['max-in-progress'], env.SHALL_CAPACITY_MAX_IN_PROGRESS]),
    maxSnapshotAgeMs: maxAgeSeconds === undefined ? undefined : maxAgeSeconds * 1000,
  };
}

function buildPlan({ manifest, args, env, cwd, nowMs, statePath }) {
  const checks = args.checks ? readJsonFile(args.checks, 'checks-unreadable') : manifest.checks;
  const stateInfo = loadTrainState(statePath);
  const stateInput = stateInfo.error ? { __corrupt: true } : stateInfo.state;
  const snapshotPath = args.capacity || env.SHALL_CAPACITY_SNAPSHOT || path.join(resolveGitDir(cwd), 'shall-capacity-snapshot.json');
  const capacity = loadCapacitySnapshot(snapshotPath);
  const capacityOptions = capacityOptionsFrom(args, env);
  const plan = evaluateTrain({ manifest, checks, capacity, state: stateInput, now: nowMs, options: { capacityOptions } });
  return { plan, checks, stateInfo, snapshotPath };
}

function parsePrRef(value) {
  if (value === undefined || value === null || value === true) return {};
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return { number: Number(text) };
  const match = /\/pull\/(\d+)/.exec(text);
  if (match) return { number: Number(match[1]), url: /^https?:\/\//.test(text) ? text : undefined };
  return {};
}

function isProtectedMainRef(branch) {
  const text = String(branch || '').trim();
  return !text || text === 'main' || text === 'master' || text === 'refs/heads/main' || text === 'refs/heads/master'
    || text.startsWith('-') || /\s/.test(text);
}

function defaultBody(manifest, trainId) {
  const lines = [`Train ${trainId}`, ''];
  for (const entry of Array.isArray(manifest?.entries) ? manifest.entries : []) {
    lines.push(`- **${entry.id}** (${entry.kind}, ${entry.area}, risk ${entry.risk}): ${entry.topic}`);
  }
  return lines.join('\n');
}

function runGh(ghArgs, env) {
  const binary = env.SHALL_PR_TRAIN_GH_BIN || 'gh';
  try {
    const stdout = execFileSync(binary, ghArgs, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, status: 0, stdout: String(stdout || ''), stderr: '' };
  } catch (error) {
    return {
      ok: false,
      status: Number.isInteger(error?.status) ? error.status : 1,
      stdout: String(error?.stdout || ''),
      stderr: String(error?.stderr || '').slice(0, 1000),
    };
  }
}

function parseGhJson(result) {
  if (!result.ok) return null;
  try { return JSON.parse(result.stdout); } catch { return null; }
}

/**
 * CLI entry. deps: env, cwd, now, sleep, stdout, stderr. Injectable for tests;
 * remote subcommands call `gh` only after the admission decision is allow.
 */
export async function runPrTrainCli(argv = [], deps = {}) {
  const env = deps.env || process.env;
  const cwd = deps.cwd || process.cwd();
  const stdout = deps.stdout || ((line) => process.stdout.write(line));
  const stderr = deps.stderr || ((line) => process.stderr.write(line));
  const sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const command = argv[0];
  const args = parseCliArgs(argv.slice(1));
  const emit = (payload) => stdout(`${JSON.stringify(payload)}\n`);
  const defer = (payload) => { emit({ decision: 'defer', ...payload }); return TRAIN_EXIT.defer; };

  try {
    if (command === 'status') {
      const statePath = statePathFor(args, env, cwd);
      const stateInfo = loadTrainState(statePath);
      if (stateInfo.error) return defer({ action: 'status', reasons: [stateInfo.error], state: null });
      emit({ ok: true, action: 'status', decision: 'allow', state: stateInfo.state, statePath });
      return 0;
    }
    if (!['plan', 'validate', 'record-open', 'record-update', 'record-merged', 'publish', 'merge'].includes(command)) {
      emit({ ok: false, action: command || null, decision: 'defer', reasons: ['usage'] });
      return TRAIN_EXIT.error;
    }
    if (!args.manifest || args.manifest === true) {
      emit({ ok: false, action: command, decision: 'defer', reasons: ['manifest-not-provided'] });
      return TRAIN_EXIT.error;
    }
    const nowMs = resolveNow(args, deps);
    const manifest = readJsonFile(String(args.manifest), 'manifest-unreadable');
    const statePath = statePathFor(args, env, cwd);

    if (command === 'plan' || command === 'validate') {
      const { plan } = buildPlan({ manifest, args, env, cwd, nowMs, statePath });
      emit({ ...plan, action: command });
      return plan.decision === 'allow' ? TRAIN_EXIT.allow : TRAIN_EXIT.defer;
    }

    if (command === 'record-open' || command === 'record-update') {
      const manifestResult = validateManifest(manifest);
      if (!manifestResult.ok) {
        return defer({ action: command, trainId: manifestResult.trainId, reasons: ['manifest-invalid'], errors: manifestResult.errors });
      }
      if (args.checks) {
        const checks = readJsonFile(String(args.checks), 'checks-unreadable');
        const checksResult = validateChecks(manifest, checks, { now: nowMs });
        if (!checksResult.ok) return defer({ action: command, trainId: manifestResult.trainId, reasons: ['local-checks-invalid'], checks: checksResult });
      }
      if (args.capacity) {
        const snapshot = loadCapacitySnapshot(String(args.capacity));
        const capacityDecision = evaluateCapacity(snapshot, { now: nowMs, ...capacityOptionsFrom(args, env) });
        if (capacityDecision.decision !== 'allow') {
          return defer({ action: command, trainId: manifestResult.trainId, reasons: [`capacity:${capacityDecision.reason}`], capacity: capacityDecision });
        }
      }
      const stateInfo = loadTrainState(statePath);
      if (stateInfo.error) return defer({ action: command, trainId: manifestResult.trainId, reasons: [stateInfo.error] });
      const pr = parsePrRef(args.pr ?? args['pr-url']);
      const apply = command === 'record-open' ? applyRecordOpen : applyRecordUpdate;
      const result = apply(stateInfo.state, {
        manifest,
        trainId: manifestResult.trainId,
        now: nowMs,
        pr,
        branch: args.branch || manifest.branch,
      });
      if (!result.ok) {
        return defer({ action: command, trainId: manifestResult.trainId, reasons: [...new Set(result.errors.map((error) => error.code))], errors: result.errors });
      }
      if (!result.idempotent) saveTrainState(statePath, result.state);
      emit({ ok: true, action: command, decision: 'allow', trainId: manifestResult.trainId, idempotent: Boolean(result.idempotent), state: result.state });
      return TRAIN_EXIT.allow;
    }

    if (command === 'record-merged') {
      const manifestResult = validateManifest(manifest);
      if (!manifestResult.ok) {
        return defer({ action: command, trainId: manifestResult.trainId, reasons: ['manifest-invalid'], errors: manifestResult.errors });
      }
      if (!args['main-run'] || args['main-run'] === true) {
        return defer({ action: command, trainId: manifestResult.trainId, reasons: ['main-run-required'] });
      }
      const mainRun = readJsonFile(String(args['main-run']), 'main-run-unreadable');
      const stateInfo = loadTrainState(statePath);
      if (stateInfo.error) return defer({ action: command, trainId: manifestResult.trainId, reasons: [stateInfo.error] });
      // The merge SHA is the binding between the verified main `ci` run and
      // the actual merge commit. Accept it explicitly (--merge-sha first, then
      // manifest.mergeSha); no value => applyRecordMerged fails closed.
      const cliMergeSha = typeof args['merge-sha'] === 'string' ? args['merge-sha'].trim() : '';
      const manifestMergeSha = typeof manifest.mergeSha === 'string' ? manifest.mergeSha.trim() : '';
      const result = applyRecordMerged(stateInfo.state, {
        trainId: manifestResult.trainId,
        now: nowMs,
        mainRun,
        mergeSha: cliMergeSha || manifestMergeSha,
      });
      if (!result.ok) {
        return defer({ action: command, trainId: manifestResult.trainId, reasons: [...new Set(result.errors.map((error) => error.code))], errors: result.errors, mainRun: result.mainRun });
      }
      if (!result.idempotent) saveTrainState(statePath, result.state);
      emit({ ok: true, action: command, decision: 'allow', trainId: manifestResult.trainId, idempotent: Boolean(result.idempotent), state: result.state });
      return TRAIN_EXIT.allow;
    }

    if (command === 'publish') {
      const { plan, checks } = buildPlan({ manifest, args, env, cwd, nowMs, statePath });
      if (plan.decision !== 'allow') {
        emit({ ...plan, action: 'publish' });
        return TRAIN_EXIT.defer;
      }
      if (plan.mode !== 'new') {
        return defer({ action: 'publish', trainId: plan.trainId, mode: plan.mode, reasons: ['train-already-open-use-update'], capacity: plan.capacity });
      }
      const branch = String(args.branch || manifest.branch || '').trim();
      if (isProtectedMainRef(branch)) return defer({ action: 'publish', trainId: plan.trainId, reasons: ['invalid-head-branch'] });
      const title = String(args.title || manifest.title || `train ${plan.trainId} (${plan.entryCount} changes)`);
      const body = args['body-file']
        ? readTextFile(String(args['body-file']), 'body-unreadable')
        : (args.body !== undefined ? String(args.body) : (typeof manifest.body === 'string' ? manifest.body : defaultBody(manifest, plan.trainId)));
      const ghArgs = ['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body', body];
      if (args['dry-run']) {
        emit({ ok: true, decision: 'allow', action: 'publish', dryRun: true, trainId: plan.trainId, capacity: plan.capacity, ghArgs });
        return TRAIN_EXIT.allow;
      }
      if (deps.gh !== undefined) {
        // Test seam: same gate, injectable runner.
        const result = await deps.gh(ghArgs, env);
        if (!result || !result.ok) return defer({ action: 'publish', trainId: plan.trainId, reasons: ['gh-failed'], gh: result ? { status: result.status, stderr: String(result.stderr || '').slice(0, 500) } : null });
        return recordPublishedPr({ stdout: result.stdout, args, manifest, checks, plan, statePath, nowMs, branch, emit });
      }
      const ghResult = runGh(ghArgs, env);
      if (!ghResult.ok) {
        emit({ ok: false, decision: 'defer', action: 'publish', trainId: plan.trainId, reasons: ['gh-failed'], gh: { status: ghResult.status, stderr: ghResult.stderr.slice(0, 500) } });
        return TRAIN_EXIT.error;
      }
      return recordPublishedPr({ stdout: ghResult.stdout, args, manifest, checks, plan, statePath, nowMs, branch, emit });
    }

    if (command === 'merge') {
      const { plan } = buildPlan({ manifest, args, env, cwd, nowMs, statePath });
      if (plan.decision !== 'allow') {
        emit({ ...plan, action: 'merge' });
        return TRAIN_EXIT.defer;
      }
      const stateInfo = loadTrainState(statePath);
      if (stateInfo.error) return defer({ action: 'merge', trainId: plan.trainId, reasons: [stateInfo.error] });
      if (plan.mode !== 'update' || !isPlainObject(stateInfo.state.openTrain)) {
        return defer({ action: 'merge', trainId: plan.trainId, reasons: ['no-open-train'] });
      }
      const prNumber = Number(args.pr || stateInfo.state.openTrain.prNumber);
      if (!Number.isInteger(prNumber) || prNumber <= 0) return defer({ action: 'merge', trainId: plan.trainId, reasons: ['pr-number-missing'] });
      if (args['dry-run']) {
        emit({ ok: true, decision: 'allow', action: 'merge', dryRun: true, trainId: plan.trainId, prNumber, capacity: plan.capacity });
        return TRAIN_EXIT.allow;
      }
      const gh = deps.gh || ((ghArgs, ghEnv) => Promise.resolve(runGh(ghArgs, ghEnv)));
      const viewRes = await gh(['pr', 'view', String(prNumber), '--json', 'statusCheckRollup,headRefOid,state,mergeable,mergeStateStatus'], env);
      const view = parseGhJson(viewRes);
      if (!view || !Array.isArray(view.statusCheckRollup)) {
        emit({ ok: false, decision: 'defer', action: 'merge', trainId: plan.trainId, reasons: ['pr-view-failed'], prNumber });
        return TRAIN_EXIT.error;
      }
      // Fail closed on a partial/malformed view: state and the reviewed head
      // must be present, not merely "checked when truthy".
      const prState = typeof view.state === 'string' ? view.state.trim().toUpperCase() : '';
      const headRefOid = typeof view.headRefOid === 'string' ? view.headRefOid.trim() : '';
      if (!prState) {
        return defer({ action: 'merge', trainId: plan.trainId, prNumber, reasons: ['pr-state-missing'], headRefOid: headRefOid || null });
      }
      if (prState !== 'OPEN') {
        return defer({ action: 'merge', trainId: plan.trainId, prNumber, reasons: ['pr-not-open'], prState: view.state });
      }
      const prChecks = evaluatePrChecks(view.statusCheckRollup);
      const reasons = [];
      if (!prChecks.green) reasons.push(...prChecks.reasons);
      if (!headRefOid) reasons.push('pr-head-missing');
      else if (!plan.checks.headSha || headRefOid !== plan.checks.headSha) reasons.push('pr-head-mismatch');
      if (String(view.mergeable || '').toUpperCase() === 'CONFLICTING') reasons.push('pr-conflicting');
      if (reasons.length > 0) {
        return defer({ action: 'merge', trainId: plan.trainId, prNumber, reasons: [...new Set(reasons)], prChecks, headRefOid: headRefOid || null });
      }
      // A non-empty headRefOid equal to the checked head is required above, so
      // the exact reviewed head is always pinned on the merge call.
      const mergeArgs = ['pr', 'merge', String(prNumber), '--squash', '--match-head-commit', headRefOid];
      const mergeRes = await gh(mergeArgs, env);
      if (!mergeRes || !mergeRes.ok) {
        emit({ ok: false, decision: 'defer', action: 'merge', trainId: plan.trainId, prNumber, reasons: ['gh-merge-failed'], gh: mergeRes ? { status: mergeRes.status, stderr: String(mergeRes.stderr || '').slice(0, 500) } : null });
        return TRAIN_EXIT.error;
      }
      // Resolve the merge commit, then require the main push `ci` run to be green.
      let mergeSha = null;
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const shaRes = await gh(['pr', 'view', String(prNumber), '--json', 'mergeCommit,state'], env);
        const parsed = parseGhJson(shaRes);
        const candidate = typeof parsed?.mergeCommit?.oid === 'string' ? parsed.mergeCommit.oid.trim() : '';
        if (candidate) { mergeSha = candidate; break; }
        await sleep(1000);
      }
      if (!mergeSha) return defer({ action: 'merge', trainId: plan.trainId, prNumber, reasons: ['merge-commit-missing'] });
      const waitSeconds = args['wait-seconds'] !== undefined ? Number(args['wait-seconds']) : 1800;
      const pollMs = args['poll-seconds'] !== undefined ? Number(args['poll-seconds']) : 15;
      const deadline = Date.now() + (Number.isFinite(waitSeconds) && waitSeconds >= 0 ? waitSeconds * 1000 : 0);
      let mainRun = null;
      for (;;) {
        const listRes = await gh(['run', 'list', '--branch', 'main', '--event', 'push', '--limit', '30', '--json', 'databaseId,headSha,status,conclusion,workflowName,event,headBranch'], env);
        let runs = null;
        try { runs = listRes && listRes.ok ? JSON.parse(listRes.stdout) : null; } catch { runs = null; }
        if (Array.isArray(runs)) {
          const forSha = runs.filter((run) => run && run.headSha === mergeSha);
          const chosen = forSha.find((run) => String(run.workflowName || '').toLowerCase() === 'ci') || forSha[0] || null;
          if (chosen) {
            mainRun = {
              id: chosen.databaseId,
              name: chosen.workflowName || '',
              workflowName: chosen.workflowName || '',
              head_branch: chosen.headBranch || '',
              head_sha: chosen.headSha || '',
              event: chosen.event || '',
              status: String(chosen.status || '').toLowerCase(),
              conclusion: String(chosen.conclusion || '').toLowerCase(),
            };
            const verdict = evaluateMainRun(mainRun, { mergeSha });
            if (verdict.green || mainRun.status === 'completed') break;
          }
        }
        if (Date.now() >= deadline) break;
        await sleep(pollMs);
      }
      if (!mainRun) {
        return defer({ action: 'merge', trainId: plan.trainId, prNumber, mergeSha, reasons: ['main-run-not-observed'], state: stateInfo.state });
      }
      const mainVerdict = evaluateMainRun(mainRun, { mergeSha });
      if (!mainVerdict.green) {
        return defer({ action: 'merge', trainId: plan.trainId, prNumber, mergeSha, reasons: mainVerdict.reasons, mainRun, state: stateInfo.state });
      }
      const result = applyRecordMerged(stateInfo.state, { trainId: plan.trainId, now: Date.now(), mainRun, mergeSha });
      if (!result.ok) {
        return defer({ action: 'merge', trainId: plan.trainId, reasons: [...new Set(result.errors.map((error) => error.code))], errors: result.errors });
      }
      saveTrainState(statePath, result.state);
      emit({ ok: true, decision: 'allow', action: 'merge', trainId: plan.trainId, prNumber, mergeSha, mainRun, state: result.state });
      return TRAIN_EXIT.allow;
    }

    return TRAIN_EXIT.error;
  } catch (error) {
    if (error instanceof CliError) {
      emit({ ok: false, action: command || null, decision: 'defer', reasons: [error.code] });
      return error.exit;
    }
    stderr(`${String(error?.name || 'error')}: ${String(error?.message || '').slice(0, 300)}\n`);
    emit({ ok: false, action: command || null, decision: 'defer', reasons: ['unexpected-error'] });
    return TRAIN_EXIT.error;
  }

  function recordPublishedPr({ stdout: ghStdout, manifest, checks, plan, statePath: sp, nowMs: publishedAt, branch, emit: write }) {
    const text = String(ghStdout || '');
    const match = /\/pull\/(\d+)/.exec(text);
    if (!match) {
      write({ ok: false, decision: 'defer', action: 'publish', trainId: plan.trainId, reasons: ['pr-url-not-parsed'], stdout: text.slice(0, 500) });
      return TRAIN_EXIT.error;
    }
    const prNumber = Number(match[1]);
    const urlMatch = /https?:\/\/\S+\/pull\/\d+/.exec(text);
    const stateInfo = loadTrainState(sp);
    if (stateInfo.error) {
      write({ ok: false, decision: 'defer', action: 'publish', trainId: plan.trainId, reasons: [stateInfo.error], prNumber });
      return TRAIN_EXIT.error;
    }
    const result = applyRecordOpen(stateInfo.state, {
      manifest,
      trainId: plan.trainId,
      now: publishedAt,
      pr: { number: prNumber, ...(urlMatch ? { url: urlMatch[0] } : {}) },
      branch,
      checksHeadSha: checks?.headSha ?? null,
    });
    if (!result.ok) {
      write({ ok: false, decision: 'defer', action: 'publish', trainId: plan.trainId, reasons: [...new Set(result.errors.map((error) => error.code))], errors: result.errors, prNumber });
      return TRAIN_EXIT.error;
    }
    saveTrainState(sp, result.state);
    write({ ok: true, decision: 'allow', action: 'publish', trainId: plan.trainId, prNumber, prUrl: urlMatch ? urlMatch[0] : null, state: result.state });
    return TRAIN_EXIT.allow;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runPrTrainCli(process.argv.slice(2));
}
