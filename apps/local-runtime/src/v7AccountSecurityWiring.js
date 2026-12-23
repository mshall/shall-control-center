// V10 R02 / SW-585 — owner-only account consent/revocation security API.
//
// The persisted account-scoped consent + revocation ledger and its explicit
// transition service already exist (packages/shall-product/src/accountSecurity.js,
// migration 0069). This module adds ONLY the authenticated HTTP surface the
// owner needs to read and explicitly transition their own account:
//
//   GET  /api/v1/v7/account-security/status            read own ledger state
//   POST /api/v1/v7/account-security/consent/grant     grantAccountConsent
//   POST /api/v1/v7/account-security/consent/withdraw  withdrawAccountConsent
//   POST /api/v1/v7/account-security/revoke            revokeAccount
//   POST /api/v1/v7/account-security/delete            deleteAccount
//
// Hard boundaries (all enforced here; the service re-checks its own rules):
//   * owner-only: the verified session context is required and isOwner(ctx)
//     must return strictly true. Signed-out callers get 401, signed-in
//     non-owners get 403 (the central auth gate's default owner-only fallthrough
//     already does this too; this handler re-validates before touching the DB).
//   * own account only: the account scope is ALWAYS the verified principal's
//     accountId. The actor recorded in the ledger audit is ALWAYS
//     `owner:<verified principal.userId>`. Body/query/header accountId, actor,
//     ownerId, epoch, state and reason fields are never read: unknown body keys
//     are rejected (400) and query/header values are ignored outright. There is
//     no way through this route to select or probe another account.
//   * no inference: status reads the real ledger with readAccountSecurityLedger.
//     It never creates a state row, never synthesises `not_recorded` and never
//     treats an existing session/device/consent flag as consent. A missing
//     migration fails as ledger-unavailable, a missing state row as
//     state-missing, and an invalid ledger (audit chain arithmetic, revocation
//     set, ...) as ledger-invalid.
//   * explicit confirmation: every mutation requires the literal `confirm:true`,
//     the current `expectedRevision` the caller observed (optimistic concurrency
//     / state-bound confirmation), and a session authenticated inside the
//     recent-auth window. Missing/stale fields fail closed and write nothing.
//   * step-up / recent auth: this repo's first-party session (shall_account_sessions)
//     stores createdAt only; its `intent:'reauth'` Google flow issues a brand-new
//     session and revokes the previous one. A mutation therefore requires
//     now - session.createdAt <= recentAuthWindowMs (default 5 min, matching
//     authIdentity's reAuthWindowMs). A stale session gets 403
//     account-security/recent-auth-required with the repo's reauth guidance
//     ({start:'/api/v1/auth/google/start', intent:'reauth'}). No separate
//     persistent step-up marker exists and none is fabricated.
//   * idempotency: an optional commandId (1..128 of [A-Za-z0-9._:-]) is stored
//     durably in the existing workforce_settings KV under a prefixed key after
//     the transition commits inside the same SAVEPOINT. Replaying the same
//     action with the same commandId returns the CURRENT ledger view with
//     `idempotent:true`/`applied:false` and writes nothing; reusing it for a
//     different action is a 409 command-conflict. Without a commandId the
//     expectedRevision check makes a retry a 409 stale-state, never a second
//     state transition.
//   * terminal states stay terminal: revoked/deleted are refused by the
//     accountSecurity service and its SQLite triggers; this route maps those
//     refusals to stable 409 codes. `revoked` is fully terminal (no
//     revoke->delete transition is offered); `delete` works only from a
//     non-terminal state. `delete` only marks the security lifecycle deleted
//     (and disables the account row); it is not a data purge.
//   * capabilities describe what this HTTP surface can still do. In a
//     terminal state every capability is false: the first-party session gate
//     refuses a terminal principal on the next request (and createSession
//     refuses a fresh one), so no follow-up delete capability is advertised.
//   * sanitized responses: every response is built from allow-listed fields of
//     the validated ledger (state, epochs, revoked subjects, bounded recent audit
//     rows). Raw ledger rows/digests, SQL errors, filesystem paths, session
//     tokens and raw AccountSecurityError details are never forwarded. All
//     responses are Cache-Control: no-store. No logging, no fetch, no timers,
//     no child process, no scheduler/executor.
//
// Imports of sibling workspace packages are relative on purpose so a worktree
// always exercises its own copy of shall-product.

import {
  ACCOUNT_SECURITY_ERROR_CODES,
  AccountSecurityError,
  deleteAccount,
  grantAccountConsent,
  readAccountSecurityLedger,
  revokeAccount,
  withdrawAccountConsent,
} from '../../../packages/shall-product/src/accountSecurity.js';

export const V7_ACCOUNT_SECURITY_SCHEMA = 'shall.v7AccountSecurity.v1';
export const V7_ACCOUNT_SECURITY_VERSION = 1;
export const V7_ACCOUNT_SECURITY_PREFIX = '/api/v1/v7/account-security';

export const V7_ACCOUNT_SECURITY_PATHS = Object.freeze({
  status: `${V7_ACCOUNT_SECURITY_PREFIX}/status`,
  grantConsent: `${V7_ACCOUNT_SECURITY_PREFIX}/consent/grant`,
  withdrawConsent: `${V7_ACCOUNT_SECURITY_PREFIX}/consent/withdraw`,
  revoke: `${V7_ACCOUNT_SECURITY_PREFIX}/revoke`,
  delete: `${V7_ACCOUNT_SECURITY_PREFIX}/delete`,
});

export const V7_ACCOUNT_SECURITY_METHODS = Object.freeze({
  status: 'GET',
  grantConsent: 'POST',
  withdrawConsent: 'POST',
  revoke: 'POST',
  delete: 'POST',
});

/** Session freshness window (same default as authIdentity's reAuthWindowMs). */
export const V7_ACCOUNT_SECURITY_RECENT_AUTH_WINDOW_MS = 5 * 60 * 1000;
/** Upper bound on audit rows included in a status/mutation response. */
export const V7_ACCOUNT_SECURITY_AUDIT_ENTRIES = 20;
/** Prefix of the idempotency records kept in workforce_settings. */
export const V7_ACCOUNT_SECURITY_COMMAND_KEY_PREFIX = 'v7.accountSecurity.command.v1:';
/** Guidance shape used by the repo's locked-session / re-auth contract. */
export const V7_ACCOUNT_SECURITY_REAUTH = Object.freeze({
  start: '/api/v1/auth/google/start',
  intent: 'reauth',
});

export const V7_ACCOUNT_SECURITY_ERROR_CODES = Object.freeze({
  authRequired: 'auth/not-signed-in',
  authInvalid: 'auth/invalid-context',
  notOwner: 'authz/route-not-wired',
  methodNotAllowed: 'account-security/method-not-allowed',
  invalidBody: 'account-security/invalid-body',
  invalidInput: 'account-security/invalid-input',
  confirmationRequired: 'account-security/confirmation-required',
  recentAuthRequired: 'account-security/recent-auth-required',
  staleState: 'account-security/stale-state',
  commandConflict: 'account-security/command-conflict',
  stateMissing: 'account-security/state-missing',
  ledgerUnavailable: 'account-security/ledger-unavailable',
  ledgerInvalid: 'account-security/ledger-invalid',
  accountNotFound: 'account-security/account-not-found',
  accountRevoked: 'account-security/account-revoked',
  accountDeleted: 'account-security/account-deleted',
  conflict: 'account-security/conflict',
  transitionRefused: 'account-security/transition-refused',
  internalError: 'account-security/internal-error',
});

export const V7_ACCOUNT_SECURITY_LIMITATIONS = Object.freeze([
  'Owner-only: a verified signed-in DB instance-owner session is required; signed-out callers get 401 and other signed-in accounts get 403.',
  'Own account only: the account scope is the verified principal accountId and the audit actor is owner:<verified principal userId>. Body/query/header accountId, actor, ownerId, epoch or state fields never select an account; unknown body keys are rejected.',
  'Status is read-only and never invents state: it reads the persisted ledger only. A missing migration is ledger-unavailable, a missing state row is state-missing, and an invalid ledger is ledger-invalid; nothing is zero-filled.',
  'Every transition requires confirm:true, the observed state revision as expectedRevision, and a session authenticated inside the recent-auth window. A stale session must be re-authenticated (the repo reauth flow issues a fresh session).',
  'Recent auth is measured from session.createdAt; the first-party session store persists no separate step-up timestamp, so a freshly re-authenticated session is the signal.',
  'Optional commandId gives durable same-action idempotency in the existing workforce_settings KV; a replay returns the current state with idempotent:true and writes nothing. It is an API dedupe aid, not the authoritative audit.',
  'revoked and deleted lifecycle states are terminal and cannot be resurrected. Revoked is fully terminal (no revoked->deleted transition); delete runs only from a non-terminal state, marks the security lifecycle deleted and disables the account row; it is not a data purge and keeps all ledger history.',
  'Audit rows are append-only and record the server-derived actor and server time. Responses carry a bounded, allow-listed audit summary only (no raw ledger rows, digests, tokens, SQL, paths or exception details).',
  'No restore, scheduler, executor, watchdog, server, timer or child process is started; this surface only reads and transitions the account security ledger.',
]);

const R = V7_ACCOUNT_SECURITY_ERROR_CODES;
const E = ACCOUNT_SECURITY_ERROR_CODES;
const NO_STORE_HEADERS = Object.freeze({ 'cache-control': 'no-store' });
const EMPTY_HEADERS = Object.freeze({});
const MAX_BODY_BYTES = 16 * 1024;
const COMMAND_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const iso = (ms) => new Date(ms).toISOString();

function nowMsFrom(now) {
  let value;
  try { value = typeof now === 'function' ? now() : now; } catch { value = undefined; }
  const ms = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(ms) ? ms : Date.now();
}

function normalizeWindowMs(value) {
  if (value === undefined || value === null) return V7_ACCOUNT_SECURITY_RECENT_AUTH_WINDOW_MS;
  if (!Number.isFinite(value) || value <= 0) return V7_ACCOUNT_SECURITY_RECENT_AUTH_WINDOW_MS;
  return Math.floor(value);
}

export class V7AccountSecurityWiringError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'V7AccountSecurityWiringError';
    this.status = status;
    this.code = code;
    this.extra = isRecord(extra) ? extra : {};
  }
}

function wiringError(status, code, message, extra) {
  return new V7AccountSecurityWiringError(status, code, message, extra);
}

function result(status, body, headers = EMPTY_HEADERS) {
  return { status, headers, body };
}

function errorResult(status, code, message, extra = {}) {
  const headers = extra && extra.allow ? { ...NO_STORE_HEADERS, allow: String(extra.allow) } : NO_STORE_HEADERS;
  return {
    status,
    headers,
    body: {
      schema: V7_ACCOUNT_SECURITY_SCHEMA,
      version: V7_ACCOUNT_SECURITY_VERSION,
      ok: false,
      error: message,
      code,
      ...extra,
    },
  };
}

/**
 * Validate the server-derived session context injected by the app auth gate.
 * Mirrors the contextQuality/restore route handlers: a real resolved first-party
 * session carries kind:'session', a principal, a matching session account and no
 * revokedAt marker. `isOwner` is still evaluated by the caller.
 */
function validateSessionContext(authContext) {
  if (authContext === undefined || authContext === null) {
    return { error: errorResult(401, R.authRequired, 'not signed in') };
  }
  if (!isRecord(authContext) || authContext.kind !== 'session') {
    return { error: errorResult(401, R.authInvalid, 'invalid authentication context') };
  }
  const principal = authContext.principal;
  const session = authContext.session;
  if (!isRecord(principal) || !isRecord(session)
    || typeof principal.userId !== 'string' || principal.userId.trim().length === 0
    || typeof principal.accountId !== 'string' || principal.accountId.trim().length === 0
    || (principal.status !== undefined && principal.status !== 'active')) {
    return { error: errorResult(401, R.authInvalid, 'invalid authentication context') };
  }
  if (session.accountId !== undefined && session.accountId !== principal.accountId) {
    return { error: errorResult(401, R.authInvalid, 'invalid authentication context') };
  }
  if (session.revokedAt !== undefined && session.revokedAt !== null) {
    return { error: errorResult(401, R.authInvalid, 'invalid authentication context') };
  }
  return {
    actor: Object.freeze({
      source: 'verified_session',
      userId: principal.userId,
      accountId: principal.accountId,
    }),
    session,
  };
}

/** Recent-auth state derived from the verified session's createdAt only. */
function recentAuthState(session, nowValue, windowMs) {
  const createdMs = typeof session?.createdAt === 'string' ? Date.parse(session.createdAt) : NaN;
  if (!Number.isFinite(createdMs)) {
    return { satisfied: false, authenticatedAt: null, expiresAt: null };
  }
  const ageMs = nowValue - createdMs;
  return {
    satisfied: ageMs >= 0 && ageMs <= windowMs,
    authenticatedAt: iso(createdMs),
    expiresAt: iso(createdMs + windowMs),
  };
}

function actorTagFor(actor) {
  return `owner:${actor.userId}`;
}

function readLedgerForApi(db, accountId) {
  const read = readAccountSecurityLedger(db, accountId);
  if (!read || read.ok !== true || !read.ledger) {
    const problems = Array.isArray(read?.problems) ? read.problems : [];
    if (problems.includes('account_security_ledger_missing')) {
      throw wiringError(503, R.ledgerUnavailable, 'account security ledger tables are unavailable; migration 0069 has not been applied');
    }
    if (problems.includes('account_security_state_missing')) {
      throw wiringError(409, R.stateMissing, 'no persisted account security state exists for this account; no consent is inferred');
    }
    throw wiringError(409, R.ledgerInvalid, 'the account security ledger failed validation');
  }
  return read.ledger;
}

function mapAccountSecurityError(error) {
  if (!(error instanceof AccountSecurityError)) return error;
  switch (error.code) {
    case E.INVALID_INPUT:
      return wiringError(400, R.invalidInput, 'the account security request is invalid');
    case E.SCHEMA_MISSING:
      return wiringError(503, R.ledgerUnavailable, 'account security ledger tables are unavailable; migration 0069 has not been applied');
    case E.ACCOUNT_NOT_FOUND:
      return wiringError(404, R.accountNotFound, 'the owner account was not found');
    case E.LEDGER_MISSING:
      return wiringError(409, R.stateMissing, 'no persisted account security state exists for this account; no consent is inferred');
    case E.LEDGER_INVALID:
      return wiringError(409, R.ledgerInvalid, 'the account security ledger failed validation');
    case E.ACCOUNT_REVOKED:
      return wiringError(409, R.accountRevoked, 'the account is revoked; its security state is terminal');
    case E.ACCOUNT_DELETED:
      return wiringError(409, R.accountDeleted, 'the account is deleted; its security state is terminal');
    case E.CONFLICT:
    case E.CONSENT_WITHDRAWN:
    case E.CONSENT_NOT_RECORDED:
    case E.CONSENT_NOT_GRANTED:
      return wiringError(409, R.conflict, 'the current account security state does not permit this transition');
    default:
      return wiringError(409, R.transitionRefused, 'the account security transition was refused');
  }
}

const TRANSITIONS = Object.freeze({
  grantConsent: Object.freeze({ action: 'consent_granted', run: grantAccountConsent }),
  withdrawConsent: Object.freeze({ action: 'consent_withdrawn', run: withdrawAccountConsent }),
  revoke: Object.freeze({ action: 'account_revoked', run: revokeAccount }),
  delete: Object.freeze({ action: 'account_deleted', run: deleteAccount }),
});

const OPERATIONS = Object.freeze({
  status: Object.freeze({ method: 'GET', path: V7_ACCOUNT_SECURITY_PATHS.status }),
  grantConsent: Object.freeze({ method: 'POST', path: V7_ACCOUNT_SECURITY_PATHS.grantConsent, action: TRANSITIONS.grantConsent.action }),
  withdrawConsent: Object.freeze({ method: 'POST', path: V7_ACCOUNT_SECURITY_PATHS.withdrawConsent, action: TRANSITIONS.withdrawConsent.action }),
  revoke: Object.freeze({ method: 'POST', path: V7_ACCOUNT_SECURITY_PATHS.revoke, action: TRANSITIONS.revoke.action }),
  delete: Object.freeze({ method: 'POST', path: V7_ACCOUNT_SECURITY_PATHS.delete, action: TRANSITIONS.delete.action }),
});

const ALLOWED_MUTATION_KEYS = new Set(['confirm', 'expectedRevision', 'commandId']);

function parseMutationBody(body) {
  for (const key of Object.keys(body)) {
    if (!ALLOWED_MUTATION_KEYS.has(key)) {
      return { error: errorResult(400, R.invalidInput, 'request body contains an unsupported field') };
    }
  }
  if (body.confirm !== true) {
    return { error: errorResult(409, R.confirmationRequired, 'explicit confirmation is required; set confirm:true') };
  }
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1) {
    return { error: errorResult(400, R.invalidInput, 'expectedRevision (the current state revision, a positive integer) is required') };
  }
  let commandId = null;
  if (body.commandId !== undefined && body.commandId !== null) {
    if (typeof body.commandId !== 'string' || !COMMAND_ID_PATTERN.test(body.commandId)) {
      return { error: errorResult(400, R.invalidInput, 'commandId must be 1..128 characters of [A-Za-z0-9._:-]') };
    }
    commandId = body.commandId;
  }
  return { expectedRevision: body.expectedRevision, commandId };
}

function commandRecordKey(accountId, commandId) {
  return `${V7_ACCOUNT_SECURITY_COMMAND_KEY_PREFIX}${accountId}:${commandId}`;
}

function readCommandRecord(db, accountId, commandId) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(commandRecordKey(accountId, commandId));
  if (!row) return null;
  let parsed = null;
  try { parsed = JSON.parse(row.value_json); } catch { parsed = null; }
  if (!isRecord(parsed)
    || parsed.kind !== 'v7-account-security-command.v1'
    || parsed.accountId !== accountId
    || parsed.commandId !== commandId
    || typeof parsed.action !== 'string') {
    throw wiringError(409, R.commandConflict, 'the idempotency record for this commandId is unreadable; use a fresh commandId');
  }
  return parsed;
}

function writeCommandRecord(db, record) {
  db.prepare(`INSERT INTO workforce_settings(key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .run(commandRecordKey(record.accountId, record.commandId), JSON.stringify(record), record.at);
}

function runTransition(db, { operation, accountId, actorTag, at, expectedRevision, commandId }) {
  const spec = TRANSITIONS[operation];
  const savepoint = 'v7_account_security_command';
  db.exec(`SAVEPOINT ${savepoint}`);
  try {
    if (commandId) {
      const existing = readCommandRecord(db, accountId, commandId);
      if (existing) {
        if (existing.action !== spec.action) {
          throw wiringError(409, R.commandConflict, 'commandId was already used for a different account security action');
        }
        db.exec(`RELEASE ${savepoint}`);
        return { idempotent: true, appliedAt: typeof existing.at === 'string' ? existing.at : null };
      }
    }
    const current = readLedgerForApi(db, accountId);
    if (current.revision !== expectedRevision) {
      throw wiringError(409, R.staleState, 'the account security state changed; reload the status and confirm again');
    }
    let ledger;
    try {
      ledger = spec.run(db, { accountId, actor: actorTag, at });
    } catch (error) {
      throw mapAccountSecurityError(error);
    }
    if (commandId) {
      writeCommandRecord(db, {
        v: 1,
        kind: 'v7-account-security-command.v1',
        accountId,
        action: spec.action,
        commandId,
        expectedRevision,
        actor: actorTag,
        at,
        revisionAfter: ledger.revision,
        consentEpochAfter: ledger.consentEpoch,
        revocationEpochAfter: ledger.revocationEpoch,
      });
    }
    db.exec(`RELEASE ${savepoint}`);
    return { idempotent: false, appliedAt: at };
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO ${savepoint}`);
      db.exec(`RELEASE ${savepoint}`);
    } catch { /* the original error wins */ }
    throw error;
  }
}

function auditEntryView(row) {
  return {
    auditId: String(row.id),
    at: row.at,
    actor: row.actor,
    action: row.action,
    consentEpochBefore: row.consent_epoch_before,
    consentEpochAfter: row.consent_epoch_after,
    revocationEpochBefore: row.revocation_epoch_before,
    revocationEpochAfter: row.revocation_epoch_after,
    revisionBefore: row.revision_before,
    revisionAfter: row.revision_after,
  };
}

function revocationView(row) {
  return {
    subjectRef: row.subject_ref,
    reasonCode: row.reason_code,
    revokedAt: row.revoked_at,
  };
}

function buildStatusView(ledger, auth, { nowValue, windowMs }) {
  const recent = recentAuthState(auth.session, nowValue, windowMs);
  const terminal = ledger.lifecycleState === 'revoked' || ledger.lifecycleState === 'deleted';
  const entries = ledger.auditRows.slice(-V7_ACCOUNT_SECURITY_AUDIT_ENTRIES).reverse().map(auditEntryView);
  return {
    schema: V7_ACCOUNT_SECURITY_SCHEMA,
    version: V7_ACCOUNT_SECURITY_VERSION,
    operation: 'status',
    ok: true,
    ownerOnly: true,
    readOnly: true,
    actor: auth.actor,
    accountId: ledger.accountId,
    state: {
      lifecycleState: ledger.lifecycleState,
      consentState: ledger.consentState,
      consentEpoch: ledger.consentEpoch,
      revocationEpoch: ledger.revocationEpoch,
      revision: ledger.revision,
      updatedAt: ledger.updatedAt,
    },
    epochs: {
      consent: ledger.consentEpoch,
      revocation: ledger.revocationEpoch,
    },
    revoked: [...ledger.account.revoked],
    revocations: ledger.revocationRows.map(revocationView),
    audit: {
      count: ledger.auditRows.length,
      entries,
    },
    terminal,
    capabilities: {
      grantConsent: !terminal && ledger.consentState !== 'granted',
      withdrawConsent: !terminal && ledger.consentState === 'granted',
      revoke: ledger.lifecycleState !== 'revoked' && ledger.lifecycleState !== 'deleted',
      // Terminal states end the first-party session: the same session is
      // refused by the central gate on the next request and createSession
      // refuses a terminal account, so no follow-up delete is reachable.
      delete: ledger.lifecycleState !== 'deleted' && ledger.lifecycleState !== 'revoked',
    },
    requirements: {
      confirm: true,
      confirmField: 'confirm',
      confirmMustBeTrue: true,
      expectedRevisionRequired: true,
      recentAuthRequired: true,
      recentAuthWindowMs: windowMs,
      recentAuthSatisfied: recent.satisfied,
      recentAuthenticatedAt: recent.authenticatedAt,
      recentAuthExpiresAt: recent.expiresAt,
    },
    reauth: recent.satisfied ? null : { ...V7_ACCOUNT_SECURITY_REAUTH },
    generatedAt: iso(nowValue),
  };
}

function outcomeFromError(error) {
  if (error instanceof V7AccountSecurityWiringError) {
    return errorResult(error.status, error.code, error.message, error.extra);
  }
  return errorResult(500, R.internalError, 'account security request failed');
}

/**
 * Framework-free route handler.
 *
 * Accepts only { operation, method, authContext, body, bodyValid }. Query string,
 * path params and headers are never read, and there is no top-level field that
 * can select an account or actor. Returns { status, headers, body }.
 *
 * deps: { db, isOwner, now?, recentAuthWindowMs? }
 */
export function createV7AccountSecurityRouteHandler(deps = {}) {
  if (!isRecord(deps)) throw new TypeError('account security route dependencies must be an object');
  const { db, isOwner } = deps;
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('account security route requires an open SQLite db handle with prepare() and exec()');
  }
  if (typeof isOwner !== 'function') throw new TypeError('account security route requires an isOwner function');
  const nowMs = () => nowMsFrom(deps.now);
  const windowMs = normalizeWindowMs(deps.recentAuthWindowMs);

  return async function handleV7AccountSecurityRequest(request = {}) {
    try {
      const req = isRecord(request) ? request : {};
      const operation = req.operation;
      const spec = OPERATIONS[operation];
      if (!spec) return errorResult(400, R.invalidInput, 'unknown account security operation');

      const auth = validateSessionContext(req.authContext);
      if (auth.error) return auth.error;
      let owner = false;
      try { owner = (await isOwner(req.authContext)) === true; }
      catch { return errorResult(500, R.internalError, 'account security request failed'); }
      if (!owner) return errorResult(403, R.notOwner, 'account security is restricted to the instance owner');

      const method = String(req.method ?? '').toUpperCase();
      if (method !== spec.method) {
        return errorResult(405, R.methodNotAllowed, `method not allowed; use ${spec.method}`, { allow: spec.method });
      }

      const nowValue = nowMs();
      if (operation === 'status') {
        let ledger;
        try { ledger = readLedgerForApi(db, auth.actor.accountId); }
        catch (error) { return outcomeFromError(error); }
        return result(200, buildStatusView(ledger, auth, { nowValue, windowMs }), NO_STORE_HEADERS);
      }

      if (req.bodyValid === false || !isRecord(req.body)) {
        return errorResult(400, R.invalidBody, 'a JSON object body is required');
      }
      const parsed = parseMutationBody(req.body);
      if (parsed.error) return parsed.error;

      const recent = recentAuthState(auth.session, nowValue, windowMs);
      if (!recent.satisfied) {
        return errorResult(403, R.recentAuthRequired,
          'fresh authentication is required for this account security action; re-authenticate and retry',
          { reauth: { ...V7_ACCOUNT_SECURITY_REAUTH } });
      }

      let transition;
      try {
        transition = runTransition(db, {
          operation,
          accountId: auth.actor.accountId,
          actorTag: actorTagFor(auth.actor),
          at: iso(nowValue),
          expectedRevision: parsed.expectedRevision,
          commandId: parsed.commandId,
        });
      } catch (error) { return outcomeFromError(error); }

      let ledger;
      try { ledger = readLedgerForApi(db, auth.actor.accountId); }
      catch (error) { return outcomeFromError(error); }

      const view = buildStatusView(ledger, auth, { nowValue, windowMs });
      return result(200, {
        ...view,
        operation,
        readOnly: false,
        ok: true,
        applied: transition.idempotent !== true,
        idempotent: transition.idempotent === true,
        commandId: parsed.commandId,
        action: spec.action,
        at: transition.appliedAt,
      }, NO_STORE_HEADERS);
    } catch {
      return errorResult(500, R.internalError, 'account security request failed');
    }
  };
}

async function readJsonBody(c) {
  const raw = await c.req.text().catch(() => '');
  if (raw.length > MAX_BODY_BYTES) return { body: null, valid: false };
  if (!raw.trim()) return { body: {}, valid: true };
  try {
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) return { body: null, valid: false };
    return { body: parsed, valid: true };
  } catch {
    return { body: null, valid: false };
  }
}

/**
 * Thin Hono registration adapter. Registers `app.all` for every path so an
 * authenticated owner's wrong method reaches the handler's explicit 405 with an
 * Allow header. Signed-out callers are rejected by the central session gate and
 * signed-in non-owners by the central owner-only fallthrough before reaching
 * this handler (which still re-validates both).
 *
 * deps: { db, isOwner, now?, recentAuthWindowMs? }
 */
export function registerV7AccountSecurityRoutes(app, deps = {}) {
  if (!app || typeof app.all !== 'function') {
    throw new TypeError('registerV7AccountSecurityRoutes requires an app with all(path, handler)');
  }
  if (!isRecord(deps)) throw new TypeError('registerV7AccountSecurityRoutes requires an options object');
  const handler = createV7AccountSecurityRouteHandler(deps);
  const seal = (c, outcome) => {
    for (const [name, value] of Object.entries(outcome.headers ?? {})) c.header(name, value);
    return c.json(outcome.body, outcome.status);
  };
  for (const [operation, spec] of Object.entries(OPERATIONS)) {
    app.all(spec.path, async (c) => {
      const method = String(c.req.method ?? '').toUpperCase();
      let body;
      let bodyValid;
      if (method === 'POST') {
        const parsed = await readJsonBody(c);
        body = parsed.body;
        bodyValid = parsed.valid;
      }
      const outcome = await handler({
        operation,
        method,
        authContext: typeof c.get === 'function' ? (c.get('authContext') ?? null) : null,
        body,
        bodyValid,
      });
      return seal(c, outcome);
    });
  }
  return { handler };
}
