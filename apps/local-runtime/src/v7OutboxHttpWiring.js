// V7.1 P1-04 / SW-461 — safe HTTP mapping for the offline-outbox disk-pressure terminal.
//
// POST /api/v1/outbox awaits OfflineOutboxService.enqueueWithDiskPressureRetry()
// (the additive w442 seam: bounded SQLITE_FULL retries, default [1000, 2000] ms).
// On exhaustion that seam raises OutboxError('outbox/storage-full') whose details
// carry the retry facts plus raw SQLite fields (code/errcode/errorCode). The HTTP
// layer must expose the facts but never SQLite internals, an error stack, a
// message or a filesystem path. It also mirrors the prompt-create 507 contract
// (promptQueueOperations.createPrompt): { error, code: 'storage/full', retry }.
//
// This module is additive and pure. app.js maps OutboxError through it only for
// code 'outbox/storage-full'; every other outbox code keeps the existing map.

export const OUTBOX_STORAGE_FULL_HTTP_STATUS = 507;
export const OUTBOX_STORAGE_FULL_ERROR_MESSAGE = 'the local database is full; free disk space and retry this outbox write';

const integerOrNull = (value) => (Number.isInteger(value) ? value : null);

/**
 * Exact whitelisted retry facts from the terminal OutboxError, in the same
 * six-key shape the prompt-create 507 retry block uses. Raw SQLite fields
 * (code/errcode/errorCode), `terminal`, messages, stacks and paths are never
 * copied. The terminal error always carries these details; absent values are
 * reported as null/[] rather than invented.
 */
export function outboxStorageFullRetryFacts(error) {
  const details = error && typeof error === 'object' && error.details && typeof error.details === 'object'
    && !Array.isArray(error.details) ? error.details : {};
  return {
    attempts: integerOrNull(details.attempts),
    retries: integerOrNull(details.retries),
    delaysMs: Array.isArray(details.delaysMs) ? details.delaysMs.filter((ms) => Number.isInteger(ms)) : [],
    maxRetries: integerOrNull(details.maxRetries),
    exhausted: details.exhausted === true,
    escalated: details.escalated === true,
  };
}

/** Safe 507 response body: fixed message, storage/full code and retry facts only. */
export function outboxStorageFullHttpBody(error) {
  return {
    error: OUTBOX_STORAGE_FULL_ERROR_MESSAGE,
    code: 'storage/full',
    retry: outboxStorageFullRetryFacts(error),
  };
}
