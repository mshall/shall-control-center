// Shall Control Center — owner-only prompt steering backend (V10 R05).
//
// Steer is the instruction-level change of pending prompt work. This module is
// the minimal real backend semantic; V10 R05 SW-583 wires it into the live
// runtime through promptSteerRuntime.js + promptQueueRoutes.js
// (POST /api/v1/prompts/:id/steer, owner-only) and the v3 queue UI. See
// docs/implementation/workstreams/v10-r05-queue-http-steer-fault-evidence.md
// for the original contract. There is no mid-run injection: only a queued or
// waiting prompt is steerable, and the durable guidance is consumed by its
// next admitted claim.
//
// Semantics implemented here:
//   * instance-owner only: the route must pass the server-derived authContext
//     (same v7StopActor derivation as stopControlRuntime); a signed-in
//     non-owner is rejected 403 and a missing owner identity fails closed;
//   * explicit revision: expectedRevision must equal prompt_runs.version, and
//     the update is a conditional UPDATE in the same BEGIN IMMEDIATE
//     transaction as the new prompt_revisions snapshot, the durable guidance
//     record and the idempotency receipt;
//   * durable guidance: the guidance text is appended to prompt_text (so the
//     NEXT claim runs the steered instruction), a prompt_revisions row keeps
//     the pre-steer text, and metadata_json.steer.guidance keeps the structured
//     guidance record (id, actor, from/to revision, commandId, timestamp);
//   * Stop is preserved: no status, cancel_requested, lease or project
//     scheduler field is touched, no scheduler.kick()/claim happens, and an
//     optional dispatchBlockers(row) probe records whether dispatch is still
//     blocked (stop-control barrier / legacy emergency freeze). A blocked
//     dispatch never prevents recording guidance for the next admitted claim;
//   * idempotency: commandId (or the route's Idempotency-Key header) stores a
//     fingerprint+receipt in workforce_settings (existing KV, no migration).
//     Same commandId + same payload replays the identical response, different
//     payload is 409 steer/command-conflict, and neither adds a revision.
//
// No migration and no new table: prompt_revisions + prompt_runs.version +
// metadata_json + workforce_settings are existing schema (0014/0009).
import { createHash, randomUUID } from 'node:crypto';

export const PROMPT_STEER_SCHEMA = 'shall.promptSteer.guidance.v1';
export const PROMPT_STEER_COMMAND_SCHEMA = 'shall.promptSteer.command.v1';
export const PROMPT_STEER_COMMAND_PREFIX = 'v7steer:';
export const PROMPT_STEER_MAX_GUIDANCE = 20000;
export const PROMPT_STEER_MAX_HISTORY = 100;
export const PROMPT_STEER_OPEN = '[Owner steer guidance]';
export const PROMPT_STEER_CLOSE = '[/Owner steer guidance]';

/** Domain error; `status` is the HTTP status and `details` is safe to merge. */
export class PromptSteerError extends Error {
  constructor(code, message, details = {}, status = 409) {
    super(message);
    this.name = 'PromptSteerError';
    this.code = code;
    this.status = status;
    this.details = details && typeof details === 'object' && !Array.isArray(details) ? details : {};
  }
}

export function promptSteerErrorStatus(error) {
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599) return error.status;
  if (error?.code === 'steer/owner-only') return 403;
  if (error?.code === 'steer/invalid-input') return 400;
  if (error?.code === 'steer/not-found') return 404;
  return 500;
}

export function createPromptSteerService(options = {}) {
  const {
    db,
    ownerUserId = null,
    isInstanceOwner = null,
    now = () => new Date().toISOString(),
    dispatchBlockers = null,
    recordStep = null,
    commandPrefix = PROMPT_STEER_COMMAND_PREFIX,
  } = options;
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('createPromptSteerService requires a SQLite db handle with prepare/exec');
  }
  if (typeof commandPrefix !== 'string' || !commandPrefix) throw new TypeError('commandPrefix must be a non-empty string');

  const fail = (code, message, status, details) => { throw new PromptSteerError(code, message, details, status); };
  const nowIso = () => {
    const value = typeof now === 'function' ? now() : Date.now();
    const ms = typeof value === 'number' ? value : Date.parse(String(value));
    if (!Number.isFinite(ms)) fail('steer/invalid-clock', 'the steering clock returned an invalid timestamp', 500);
    return new Date(ms).toISOString();
  };
  const immediate = (work) => {
    if (db.isTransaction === true) return work();
    db.exec('BEGIN IMMEDIATE');
    try { const out = work(); db.exec('COMMIT'); return out; }
    catch (error) { try { db.exec('ROLLBACK'); } catch { /* no transaction active */ } throw error; }
  };
  const parseJson = (raw, fallback) => {
    try { const parsed = JSON.parse(raw ?? ''); return parsed && typeof parsed === 'object' ? parsed : fallback; }
    catch { return fallback; }
  };
  const stableStringify = (value) => {
    if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value ?? null);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  };
  const fingerprintOf = ({ promptId, projectId, expectedRevision, guidance }) => createHash('sha256')
    .update(stableStringify({ kind: 'prompt.steer', promptId, projectId, payload: { expectedRevision, guidance } }))
    .digest('hex');
  const readCommand = (commandId) => {
    const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(commandPrefix + commandId);
    if (!row) return null;
    const record = parseJson(row.value_json, null);
    return record && typeof record === 'object' ? record : null;
  };
  const writeCommand = (commandId, record, at) => {
    db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(commandPrefix + commandId, JSON.stringify(record), at);
  };

  /**
   * Resolve the server-derived owner actor exactly like v7StopActor:
   * with auth configured the caller must pass the live authContext (a
   * non-owner is 403); with auth unconfigured authContext is null and the
   * legacy bootstrap owner id is the server-derived actor.
   */
  function resolveActor(authContext) {
    if (authContext) {
      if (typeof isInstanceOwner !== 'function' || isInstanceOwner(authContext) !== true) {
        fail('steer/owner-only', 'prompt steering is restricted to the instance owner', 403);
      }
      const userId = authContext?.principal?.userId;
      if (typeof userId !== 'string' || !userId) fail('steer/owner-only', 'an authenticated owner principal is required', 403);
      return userId;
    }
    if (typeof ownerUserId !== 'string' || !ownerUserId) {
      fail('steer/owner-only', 'no server-derived owner identity is available', 403);
    }
    return ownerUserId;
  }

  /**
   * Record an explicit durable steering revision on a queued/waiting prompt.
   *
   * @param {object} input
   * @param {object|null} [input.authContext] live session principal from the route
   * @param {string} input.promptId
   * @param {string} input.projectId
   * @param {number} input.expectedRevision
   * @param {string} input.guidance
   * @param {string|null} [input.commandId]
   */
  function steer(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('steer/invalid-input', 'steer input must be an object', 400);
    const actor = resolveActor(input.authContext ?? null);
    const promptId = typeof input.promptId === 'string' ? input.promptId.trim() : '';
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    if (!promptId) fail('steer/invalid-input', 'promptId is required', 400);
    if (!projectId) fail('steer/invalid-input', 'projectId is required', 400);
    const expectedRevision = Number(input.expectedRevision);
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      fail('steer/invalid-input', 'expectedRevision must be a positive integer', 400);
    }
    if (typeof input.guidance !== 'string' || !input.guidance.trim() || input.guidance.length > PROMPT_STEER_MAX_GUIDANCE) {
      fail('steer/invalid-input', `guidance must be a non-empty string of at most ${PROMPT_STEER_MAX_GUIDANCE} characters`, 400);
    }
    const guidance = input.guidance;
    const commandId = input.commandId ?? null;
    if (commandId != null && (typeof commandId !== 'string' || !commandId.trim() || commandId.length > 160)) {
      fail('steer/invalid-input', 'commandId/Idempotency-Key must be a non-empty string of at most 160 characters', 400);
    }
    const fingerprint = fingerprintOf({ promptId, projectId, expectedRevision, guidance });

    return immediate(() => {
      if (commandId) {
        const existing = readCommand(commandId);
        if (existing) {
          if (existing.kind !== 'prompt.steer' || existing.promptId !== promptId
            || existing.projectId !== projectId || existing.fingerprint !== fingerprint) {
            fail('steer/command-conflict', 'commandId was already used for a different steering request', 409);
          }
          return { ...existing.result, idempotent: true };
        }
      }

      const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, projectId);
      if (!row) fail('steer/not-found', 'prompt not found in the explicit project', 404);
      const meta = parseJson(row.metadata_json, {});
      if (meta.tombstone) fail('steer/deleted', 'a tombstoned prompt cannot be steered; restore it first', 409);
      if (row.status === 'running' || row.lease_owner) {
        fail('steer/claimed', 'prompt was claimed/running; a running prompt is never mutated in place', 409, { promptStatus: row.status });
      }
      if (!['queued', 'waiting'].includes(row.status)) {
        fail('steer/invalid-state', `prompt in status ${row.status} cannot be steered`, 409, { promptStatus: row.status });
      }
      if (row.cancel_requested) fail('steer/cancelled', 'prompt is flagged for cancellation and cannot be steered', 409);
      const currentRevision = Number(row.version ?? 1);
      if (currentRevision !== expectedRevision) {
        fail('steer/revision-conflict', `prompt changed to revision ${currentRevision}`, 409, {
          currentRevision, expectedRevision, promptStatus: row.status,
        });
      }

      // A read-only probe supplied by the wiring: any blocker (stop-control
      // barrier, legacy emergency freeze, goal hold…) is reported explicitly.
      // It never changes the outcome: Steering records guidance for the NEXT
      // admitted dispatch and never clears, replaces or bypasses Stop.
      let blockedReasons = [];
      if (typeof dispatchBlockers === 'function') {
        const found = dispatchBlockers(row);
        if (Array.isArray(found)) blockedReasons = found;
        else if (found && typeof found === 'object' && found.admitted === false) {
          blockedReasons = [{ code: found.code ?? 'stop/claim-revoked', message: found.reason ?? 'dispatch is blocked' }];
        }
      }

      const at = nowIso();
      const nextRevision = currentRevision + 1;
      const guidanceId = `stg_${randomUUID().slice(0, 12)}`;
      const nextText = `${row.prompt_text}\n\n${PROMPT_STEER_OPEN} rev ${nextRevision}\n${guidance}\n${PROMPT_STEER_CLOSE}`;
      const priorSteer = meta.steer && typeof meta.steer === 'object' && !Array.isArray(meta.steer) ? meta.steer : null;
      const priorGuidance = priorSteer && Array.isArray(priorSteer.guidance) ? priorSteer.guidance : [];
      const record = {
        id: guidanceId, text: guidance, actor, recordedAt: at,
        fromRevision: currentRevision, toRevision: nextRevision,
        commandId: commandId ?? null,
      };
      const nextMeta = {
        ...meta,
        steer: {
          schema: PROMPT_STEER_SCHEMA,
          lastGuidanceId: guidanceId,
          lastRevision: nextRevision,
          guidance: [...priorGuidance, record].slice(-PROMPT_STEER_MAX_HISTORY),
        },
      };
      db.prepare('INSERT INTO prompt_revisions (id, prompt_id, version, title, prompt_text, changed_by, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(`prr_${randomUUID().slice(0, 12)}`, row.id, currentRevision, row.title ?? null, row.prompt_text, actor, at);
      const changed = db.prepare(`UPDATE prompt_runs SET prompt_text = ?, version = ?, updated_at = ?, metadata_json = ?
        WHERE id = ? AND project_id = ? AND version = ? AND status IN ('queued', 'waiting')
          AND lease_owner IS NULL AND cancel_requested = 0`).run(
        nextText, nextRevision, at, JSON.stringify(nextMeta), row.id, projectId, currentRevision,
      );
      if (Number(changed?.changes ?? 0) !== 1) {
        fail('steer/revision-conflict', 'prompt changed while it was being steered', 409, {
          currentRevision, expectedRevision, promptStatus: row.status,
        });
      }
      if (typeof recordStep === 'function') {
        try { recordStep(row.id, 'Steer guidance', `owner guidance recorded at revision ${currentRevision} → ${nextRevision} (durable before next dispatch)`); }
        catch { /* a step-log failure never undoes the committed steering revision */ }
      }
      const fresh = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(row.id);
      const result = {
        steered: true,
        promptId,
        projectId,
        version: nextRevision,
        expectedRevision: currentRevision,
        status: fresh.status,
        dispatchBlocked: blockedReasons.length > 0,
        blockedReasons,
        guidance: { ...record },
        prompt: {
          id: fresh.id, projectId: fresh.project_id, promptText: fresh.prompt_text, title: fresh.title ?? null,
          status: fresh.status, version: Number(fresh.version), updatedAt: fresh.updated_at,
        },
      };
      if (commandId) {
        writeCommand(commandId, {
          schema: PROMPT_STEER_COMMAND_SCHEMA, kind: 'prompt.steer',
          promptId, projectId, fingerprint, status: 200, result, createdAt: at,
        }, at);
      }
      return result;
    });
  }

  /** Read the durable structured guidance history for a prompt. */
  function guidanceHistory({ promptId, projectId } = {}) {
    if (typeof promptId !== 'string' || !promptId) fail('steer/invalid-input', 'promptId is required', 400);
    const row = typeof projectId === 'string' && projectId
      ? db.prepare('SELECT * FROM prompt_runs WHERE id = ? AND project_id = ?').get(promptId, projectId)
      : db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
    if (!row) fail('steer/not-found', 'prompt not found in the explicit project', 404);
    const meta = parseJson(row.metadata_json, {});
    const steerMeta = meta.steer && typeof meta.steer === 'object' ? meta.steer : null;
    return {
      promptId: row.id, projectId: row.project_id, version: Number(row.version ?? 1), status: row.status,
      schema: steerMeta?.schema ?? PROMPT_STEER_SCHEMA,
      guidance: steerMeta && Array.isArray(steerMeta.guidance) ? steerMeta.guidance : [],
      lastGuidanceId: steerMeta?.lastGuidanceId ?? null, lastRevision: steerMeta?.lastRevision ?? null,
    };
  }

  return {
    steer,
    guidanceHistory,
    schema: PROMPT_STEER_SCHEMA,
    commandSchema: PROMPT_STEER_COMMAND_SCHEMA,
    commandPrefix,
  };
}
