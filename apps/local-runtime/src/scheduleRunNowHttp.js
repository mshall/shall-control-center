// HTTP-only transport for POST /api/v1/schedules/:id/run-now.
//
// The admission decision, owner check, refusals, idempotent dedupe and the
// single queued occurrence/run transaction live in ScheduleService.runNow.
// This module only: (1) strictly parses the optional JSON object body,
// (2) folds the optional Idempotency-Key header into the same field, and
// (3) maps the result to 202 (new) / 200 (idempotent replay).
//
// Strict body: at most 4096 bytes of JSON object containing ONLY the optional
// string fields `idempotencyKey` (<= 160 chars), `reason` (<= 500 chars) and
// `approvalId` (`ap_<16 hex>`, <= 80 chars; validated by ScheduleService).
// Arrays, scalar bodies, unknown fields, non-JSON content types and malformed
// JSON are rejected. Query/body identity or timing fields are never read: the
// actor comes from the verified session and the clock from the runtime.
import { ScheduleError } from '../../../packages/shall-product/src/schedules.js';

export const SCHEDULE_RUN_NOW_BODY_MAX_BYTES = 4096;
export const SCHEDULE_RUN_NOW_ALLOWED_FIELDS = Object.freeze(['idempotencyKey', 'reason', 'approvalId']);
const ALLOWED_FIELDS = new Set(SCHEDULE_RUN_NOW_ALLOWED_FIELDS);
export const SCHEDULE_APPROVAL_BODY_MAX_BYTES = 4096;
export const SCHEDULE_APPROVAL_ALLOWED_FIELDS = Object.freeze(['ttlMs']);

const fail = (code, message, status = 400, details = {}) => { throw new ScheduleError(code, message, status, details); };
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Parse the optional strict JSON body and the optional Idempotency-Key header. */
export async function parseScheduleRunNowRequest(c) {
  const contentTypeHeader = c.req.header('content-type') ?? '';
  const mediaType = contentTypeHeader.split(';')[0].trim().toLowerCase();
  let raw = '';
  try { raw = await c.req.text(); } catch { fail('schedules/invalid-body', 'the run-now request body could not be read'); }
  if (typeof raw !== 'string') raw = '';
  if (raw.length > SCHEDULE_RUN_NOW_BODY_MAX_BYTES) {
    fail('schedules/body-too-large', 'the run-now request body is too large', 413);
  }

  let body = {};
  if (raw.trim().length > 0) {
    if (mediaType !== 'application/json') {
      fail('schedules/invalid-content-type', 'run-now requires a JSON body with Content-Type application/json', 415);
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch { fail('schedules/invalid-json', 'the run-now request body must be valid JSON'); }
    if (!isRecord(parsed)) fail('schedules/invalid-body', 'the run-now request body must be a JSON object');
    for (const key of Object.keys(parsed)) {
      if (!ALLOWED_FIELDS.has(key)) {
        fail('schedules/invalid-input', 'the run-now body only accepts idempotencyKey, reason and approvalId', 400);
      }
    }
    if (parsed.idempotencyKey !== undefined && typeof parsed.idempotencyKey !== 'string') {
      fail('schedules/invalid-input', 'idempotencyKey must be text', 400, { field: 'idempotencyKey' });
    }
    if (parsed.reason !== undefined && typeof parsed.reason !== 'string') {
      fail('schedules/invalid-input', 'reason must be text', 400, { field: 'reason' });
    }
    if (parsed.approvalId !== undefined && typeof parsed.approvalId !== 'string') {
      fail('schedules/invalid-input', 'approvalId must be text', 400, { field: 'approvalId' });
    }
    body = parsed;
  } else if (mediaType && mediaType !== 'application/json') {
    fail('schedules/invalid-content-type', 'run-now requires Content-Type application/json when a body is sent', 415);
  }

  const headerRaw = c.req.header('idempotency-key');
  const headerKey = typeof headerRaw === 'string' && headerRaw.trim() !== '' ? headerRaw.trim() : null;
  if (headerKey !== null) {
    if (headerKey.length > 160) fail('schedules/invalid-input', 'Idempotency-Key must be at most 160 characters', 400, { field: 'Idempotency-Key' });
    if (body.idempotencyKey !== undefined && body.idempotencyKey.trim() !== headerKey) {
      fail('schedules/idempotency-key-conflict', 'the body idempotencyKey and the Idempotency-Key header disagree');
    }
    if (body.idempotencyKey === undefined) body.idempotencyKey = headerKey;
  }
  return body;
}

/**
 * Build the Hono handler. `admitGate(c, body)` is an optional pre-admission
 * boundary gate (the existing opt-in V7 facade sink) that returns a Response
 * when it blocks, otherwise null. It never dispatches anything.
 */
export function createScheduleRunNowHandler({ schedules, actorFor, errorResponse, admitGate = null } = {}) {
  if (!schedules || typeof schedules.runNow !== 'function') {
    throw new Error('createScheduleRunNowHandler requires ScheduleService.runNow');
  }
  if (typeof actorFor !== 'function' || typeof errorResponse !== 'function') {
    throw new Error('createScheduleRunNowHandler requires actorFor and errorResponse');
  }
  return async (c) => {
    try {
      c.header('cache-control', 'no-store');
      const body = await parseScheduleRunNowRequest(c);
      if (typeof admitGate === 'function') {
        const blocked = await admitGate(c, body);
        if (blocked) return blocked;
      }
      const result = schedules.runNow({
        ...body, scheduleId: c.req.param('id'), actorId: actorFor(c),
      });
      return c.json(result, result.idempotent ? 200 : 202);
    } catch (error) {
      return errorResponse(c, error);
    }
  };
}

/** Strict body for POST /api/v1/schedules/:id/approval-request: only optional integer ttlMs. */
export async function parseScheduleApprovalRequestBody(c) {
  const contentTypeHeader = c.req.header('content-type') ?? '';
  const mediaType = contentTypeHeader.split(';')[0].trim().toLowerCase();
  let raw = '';
  try { raw = await c.req.text(); } catch { fail('schedules/invalid-body', 'the approval request body could not be read'); }
  if (typeof raw !== 'string') raw = '';
  if (raw.length > SCHEDULE_APPROVAL_BODY_MAX_BYTES) {
    fail('schedules/body-too-large', 'the approval request body is too large', 413);
  }
  let body = {};
  if (raw.trim().length > 0) {
    if (mediaType !== 'application/json') {
      fail('schedules/invalid-content-type', 'the approval request requires a JSON body with Content-Type application/json', 415);
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch { fail('schedules/invalid-json', 'the approval request body must be valid JSON'); }
    if (!isRecord(parsed)) fail('schedules/invalid-body', 'the approval request body must be a JSON object');
    for (const key of Object.keys(parsed)) {
      if (!SCHEDULE_APPROVAL_ALLOWED_FIELDS.includes(key)) {
        fail('schedules/invalid-input', 'the approval request body only accepts ttlMs', 400);
      }
    }
    if (parsed.ttlMs !== undefined && !Number.isInteger(parsed.ttlMs)) {
      fail('schedules/invalid-input', 'ttlMs must be an integer number of milliseconds', 400, { field: 'ttlMs' });
    }
    body = parsed;
  } else if (mediaType && mediaType !== 'application/json') {
    fail('schedules/invalid-content-type', 'the approval request requires Content-Type application/json when a body is sent', 415);
  }
  return body;
}

/**
 * Build the Hono handler for POST /api/v1/schedules/:id/approval-request.
 * It only creates a pending ApprovalService row for the verified schedule
 * owner; it never queues, approves, consumes or executes anything.
 */
export function createScheduleApprovalRequestHandler({ schedules, actorFor, errorResponse, admitGate = null } = {}) {
  if (!schedules || typeof schedules.requestRunNowApproval !== 'function') {
    throw new Error('createScheduleApprovalRequestHandler requires ScheduleService.requestRunNowApproval');
  }
  if (typeof actorFor !== 'function' || typeof errorResponse !== 'function') {
    throw new Error('createScheduleApprovalRequestHandler requires actorFor and errorResponse');
  }
  return async (c) => {
    try {
      c.header('cache-control', 'no-store');
      const body = await parseScheduleApprovalRequestBody(c);
      if (typeof admitGate === 'function') {
        const blocked = await admitGate(c, body);
        if (blocked) return blocked;
      }
      const result = schedules.requestRunNowApproval({
        ...body, scheduleId: c.req.param('id'), actorId: actorFor(c),
      });
      return c.json(result, 201);
    } catch (error) {
      return errorResponse(c, error);
    }
  };
}
