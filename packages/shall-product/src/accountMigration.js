// V6.4 §5 — legacy owner/account migration and first-party principal helpers.
//
// Security model (see packages/shall-store/migrations/0062_v64_accounts_identity.sql):
//  * Legacy users / org_members / workspaces / projects stay the source of truth and are
//    never rewritten by this service. An account (`acc_<legacy user id>`) wraps exactly
//    one existing legacy user; linking an external identity only adds an identity row to
//    that already-existing account and never copies data between accounts.
//  * Linking requires BOTH a one-time local-owner proof token (only its SHA-256 hash is
//    stored) AND an externally verified identity confirmation. Verification is injected
//    via `verifyIdentity` and fails closed when no verifier is configured. The verifier
//    result must bind the exact normalized (issuer, subject) of the claim. A request
//    body field such as `{ email, verified: true }` is never accepted as proof and email
//    is never used to associate an identity with an account.
//  * There is no "first verified login becomes admin" path: verified identities cannot
//    create users/accounts or grant roles. Only an ACTIVE legacy organization owner can
//    issue an owner proof and complete a link, and linking never changes users.role or
//    org_members.
//  * First-party sessions are opaque bearer tokens whose SHA-256 hash is stored; they
//    have a sliding idle expiry bounded by an absolute expiry and explicit revocation.
//  * Request authentication accepts only a first-party session bearer token. Any
//    caller-supplied owner/user/account/tenant/role/permission identity header is
//    rejected outright, even on localhost.
import { createHash, randomBytes } from 'node:crypto';
import {
  ensureAccountSecurityState,
  hasAccountSecurityLedgerSchema,
} from './accountSecurity.js';

export const ACCOUNT_MIGRATION_TABLES = Object.freeze([
  'shall_accounts',
  'shall_account_identities',
  'shall_account_memberships',
  'shall_account_membership_roles',
  'shall_account_sessions',
  'shall_account_owner_proofs',
  'shall_account_migration_claims',
  'shall_account_migration_audit',
]);

export const DEFAULT_OWNER_PROOF_TTL_MS = 10 * 60 * 1000;
export const MAX_OWNER_PROOF_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_SESSION_ABSOLUTE_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_SESSION_ABSOLUTE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
export const MAX_ISSUER_LENGTH = 512;
export const MAX_SUBJECT_LENGTH = 255;

export class AccountMigrationError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'AccountMigrationError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details = {}) => {
  throw new AccountMigrationError(code, message, status, details);
};

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const parseJson = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };

function requireInput(input, label = 'input') {
  if (!isRecord(input)) fail('migration/invalid-input', `${label} must be a plain object`, 400);
  return input;
}

function requireText(value, field, { max = 500 } = {}) {
  if (typeof value !== 'string') fail('migration/invalid-input', `${field} must be text`, 400, { field });
  const trimmed = value.trim();
  if (!trimmed) fail('migration/invalid-input', `${field} is required`, 400, { field });
  if (trimmed.length > max) fail('migration/invalid-input', `${field} exceeds ${max} characters`, 400, { field });
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) fail('migration/invalid-input', `${field} must not contain control characters`, 400, { field });
  return trimmed;
}

function requirePositiveInteger(value, field, max) {
  if (!Number.isInteger(value) || value <= 0) {
    fail('migration/invalid-input', `${field} must be a positive integer`, 400, { field });
  }
  if (max !== undefined && value > max) {
    fail('migration/invalid-input', `${field} cannot exceed ${max}`, 400, { field, max });
  }
  return value;
}

/** Opaque issuer identifier (e.g. an OIDC issuer URL). Exact match is preserved. */
export function normalizeIssuer(value) {
  if (typeof value !== 'string') fail('identity/invalid-issuer', 'issuer must be text', 400, { field: 'issuer' });
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ISSUER_LENGTH) {
    fail('identity/invalid-issuer', `issuer must be 1-${MAX_ISSUER_LENGTH} characters`, 400, { field: 'issuer' });
  }
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    fail('identity/invalid-issuer', 'issuer must not contain whitespace or control characters', 400, { field: 'issuer' });
  }
  return trimmed;
}

/** Opaque provider subject. Never normalized by email or lowercased. */
export function normalizeSubject(value) {
  if (typeof value !== 'string') fail('identity/invalid-subject', 'subject must be text', 400, { field: 'subject' });
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_SUBJECT_LENGTH) {
    fail('identity/invalid-subject', `subject must be 1-${MAX_SUBJECT_LENGTH} characters`, 400, { field: 'subject' });
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    fail('identity/invalid-subject', 'subject must not contain control characters', 400, { field: 'subject' });
  }
  return trimmed;
}

/** Deterministic account id that preserves the legacy user id relationship. */
export function accountIdForUser(userId) {
  return `acc_${requireText(userId, 'userId', { max: 200 })}`;
}

/** SHA-256 hex digest used for session tokens and local-owner proof tokens. */
export function hashAccountToken(token) {
  if (typeof token !== 'string' || token.length === 0) {
    fail('auth/invalid-token', 'token must be non-empty text', 400);
  }
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// Header hardening: identity is never taken from a request header.
// ---------------------------------------------------------------------------

export const SELF_ASSERTED_IDENTITY_HEADERS = Object.freeze([
  'x-shall-user-id', 'x-shall-owner-id', 'x-shall-owner', 'x-shall-account-id', 'x-shall-tenant-id',
  'x-shall-role', 'x-shall-roles', 'x-shall-permissions', 'x-shall-principal', 'x-shall-email', 'x-shall-groups',
  'x-user-id', 'x-user-role', 'x-user-roles', 'x-user-email', 'x-user',
  'x-owner-id', 'x-owner', 'x-role', 'x-roles', 'x-account-id', 'x-tenant-id',
  'x-principal', 'x-identity', 'x-email', 'x-groups',
  'x-forwarded-user', 'x-forwarded-email', 'x-forwarded-groups', 'x-forwarded-preferred-username',
  'x-auth-request-user', 'x-auth-request-groups', 'x-auth-request-email', 'x-auth-request-preferred-username',
  'remote-user', 'x-remote-user', 'x-authenticated-user', 'x-authenticated-userid', 'x-authenticated-email',
  'x-ms-client-principal', 'x-ms-client-principal-name', 'x-ms-client-principal-id',
  'x-amzn-oidc-identity', 'x-amzn-oidc-data', 'x-amzn-oidc-accesstoken',
  'x-goog-authenticated-user-email', 'x-goog-authenticated-user-id',
  'x-webauth-user', 'x-web-auth-user',
]);

const SELF_ASSERTED_HEADER_SET = new Set(SELF_ASSERTED_IDENTITY_HEADERS);
const IDENTITY_WORD = /(?:^|[-_])(owner|role|roles|user|username|account|tenant|principal|permission|permissions|identit|subject|email|group|groups)(?:[-_]|$)/;
const PROXY_IDENTITY_PREFIX = /^x-(?:auth-request|authenticated|ms-client-principal|amzn-oidc|goog-authenticated|webauth|web-auth)/;
const FORWARDED_IDENTITY_HEADER = /^x-forwarded-(?:user|username|email|groups|preferred-username|owner|role|roles|account|principal|subject|permissions)$/;

/** True for caller-supplied identity/owner/role header names (case-insensitive). */
export function isSelfAssertedIdentityHeader(name) {
  const lower = String(name ?? '').trim().toLowerCase();
  if (!lower) return false;
  if (SELF_ASSERTED_HEADER_SET.has(lower)) return true;
  if (lower.startsWith('x-shall-') && IDENTITY_WORD.test(lower.slice('x-shall-'.length))) return true;
  if (PROXY_IDENTITY_PREFIX.test(lower)) return true;
  if (FORWARDED_IDENTITY_HEADER.test(lower)) return true;
  return false;
}

function headerPairs(headers) {
  if (headers == null) return [];
  if (typeof headers !== 'object') fail('principal/invalid-headers', 'headers must be a header map', 400);
  if (typeof headers.entries === 'function' && typeof headers.get === 'function') {
    const pairs = [];
    for (const [name, value] of headers.entries()) pairs.push([String(name).toLowerCase(), String(value)]);
    return pairs;
  }
  if (Array.isArray(headers)) {
    return headers.map((pair) => {
      if (!Array.isArray(pair) || pair.length < 2) fail('principal/invalid-headers', 'headers must contain [name, value] pairs', 400);
      return [String(pair[0]).toLowerCase(), String(pair[1])];
    });
  }
  const pairs = [];
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (Array.isArray(value)) for (const item of value) pairs.push([lower, String(item)]);
    else if (value != null) pairs.push([lower, String(value)]);
  }
  return pairs;
}

/**
 * Reject any request-supplied identity/owner/role header before it can influence a
 * decision. Works with Node header objects, WHATWG Headers and raw [name, value] pairs.
 */
export function assertNoSelfAssertedIdentityHeaders(headers) {
  for (const [name] of headerPairs(headers)) {
    if (isSelfAssertedIdentityHeader(name)) {
      fail('principal/self-asserted-identity', `request-supplied identity header is rejected: ${name}`, 400, { header: name });
    }
  }
}

/** The only accepted credential is `Authorization: Bearer <first-party session token>`. */
export function bearerTokenFromHeaders(headers) {
  const authorizations = headerPairs(headers)
    .filter(([name]) => name === 'authorization')
    .map(([, value]) => value.trim());
  if (authorizations.length === 0) {
    fail('session/missing', 'a first-party session bearer token is required', 401);
  }
  if (authorizations.length > 1) {
    fail('session/invalid', 'multiple authorization headers are not accepted', 401);
  }
  const match = /^Bearer[ \t]+(\S+)$/i.exec(authorizations[0]);
  if (!match) fail('session/invalid', 'authorization must be a Bearer first-party session token', 401);
  return match[1];
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class AccountMigrationService {
  constructor(db, { now = () => new Date(), verifyIdentity = null } = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      fail('migration/invalid-store', 'AccountMigrationService requires a store handle', 500);
    }
    if (typeof now !== 'function') fail('migration/invalid-clock', 'now must be a function returning a Date', 500);
    if (verifyIdentity != null && typeof verifyIdentity !== 'function') {
      fail('identity/invalid-verifier', 'verifyIdentity must be a function', 500);
    }
    this.db = db;
    this.clock = now;
    this.verifyIdentity = verifyIdentity;
  }

  // ----- legacy owner inventory -------------------------------------------------------

  /**
   * Read-only inventory of everything reachable from a legacy organization owner:
   * organization/workspace/project-scoped rows plus rows keyed directly by user id.
   * No table is modified.
   */
  inventoryLegacyOwner(input = {}) {
    const options = requireInput(input);
    const ownerUserId = this.#requireLegacyOwner(options.ownerUserId);
    const user = this.db.prepare('SELECT id, tenant_id, role, status, created_at FROM users WHERE id = ?').get(ownerUserId);
    const tenantId = user.tenant_id;

    const projectTables = ['repositories', 'work_items', 'prompt_runs', 'conversations', 'attachments', 'knowledge_records', 'objectives', 'game_projects'];
    const projectJoin = 'JOIN projects p ON p.id = t.project_id JOIN workspaces w ON w.id = p.workspace_id JOIN organizations o ON o.id = w.org_id WHERE o.tenant_id = ?';
    const userTables = ['devices', 'providers', 'permission_grants', 'pairing_tokens', 'audit_events', 'sessions', 'invites'];

    const counts = {};
    counts.organizations = Number(this.db.prepare('SELECT COUNT(*) AS n FROM organizations WHERE tenant_id = ?').get(tenantId).n);
    counts.workspaces = Number(this.db.prepare('SELECT COUNT(*) AS n FROM workspaces w JOIN organizations o ON o.id = w.org_id WHERE o.tenant_id = ?').get(tenantId).n);
    counts.projects = Number(this.db.prepare('SELECT COUNT(*) AS n FROM projects p JOIN workspaces w ON w.id = p.workspace_id JOIN organizations o ON o.id = w.org_id WHERE o.tenant_id = ?').get(tenantId).n);
    for (const table of projectTables) {
      counts[table] = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} t ${projectJoin}`).get(tenantId).n);
    }
    for (const table of userTables) {
      const column = table === 'invites' ? 'created_by' : 'user_id';
      counts[table] = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(ownerUserId).n);
    }
    counts.memory_entries = Number(this.db.prepare('SELECT COUNT(*) AS n FROM memory_entries WHERE created_by = ?').get(ownerUserId).n);

    const account = this.db.prepare('SELECT * FROM shall_accounts WHERE user_id = ?').get(ownerUserId);
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ schema: 'v64-account-inventory-1', ownerUserId, tenantId, counts }))
      .digest('hex');
    return {
      ownerUserId,
      tenantId,
      accountId: account?.id ?? accountIdForUser(ownerUserId),
      accountExists: Boolean(account),
      legacyOwner: true,
      generatedAt: this.#nowIso(),
      counts: Object.freeze(counts),
      groups: Object.freeze({
        tenancy: Object.freeze({ organizations: counts.organizations, workspaces: counts.workspaces, projects: counts.projects }),
        project: Object.freeze(Object.fromEntries(projectTables.map((table) => [table, counts[table]]))),
        user: Object.freeze(Object.fromEntries([...userTables, 'memory_entries'].map((table) => [table, counts[table]]))),
      }),
      total,
      fingerprint,
    };
  }

  /**
   * Dry-run association report. Performs ZERO writes (no account, identity, proof,
   * claim or audit rows) and returns the blockers a real link would hit.
   */
  reportAssociation(input = {}) {
    const options = requireInput(input);
    const ownerUserId = this.#requireLegacyOwner(options.ownerUserId);
    const issuer = normalizeIssuer(options.issuer);
    const subject = normalizeSubject(options.subject);
    const inventory = this.inventoryLegacyOwner({ ownerUserId });
    const account = this.db.prepare('SELECT * FROM shall_accounts WHERE user_id = ?').get(ownerUserId);
    const accountId = account?.id ?? accountIdForUser(ownerUserId);
    const identity = this.db.prepare('SELECT * FROM shall_account_identities WHERE issuer = ? AND subject = ?').get(issuer, subject);
    const activeClaim = this.db.prepare(`SELECT id, status FROM shall_account_migration_claims
      WHERE legacy_user_id = ? AND issuer = ? AND subject = ? AND status IN ('pending','linked') LIMIT 1`).get(ownerUserId, issuer, subject);

    const blockers = [];
    if (account && account.status !== 'active') {
      blockers.push({ code: 'account/inactive', message: 'the legacy owner account is not active' });
    }
    if (identity && identity.account_id !== accountId) {
      blockers.push({ code: 'identity/collision', message: 'this external identity is already linked to a different account', linkedAccountId: identity.account_id });
    }
    const alreadyLinked = Boolean(identity && identity.account_id === accountId);
    const collision = Boolean(identity && identity.account_id !== accountId);
    const status = blockers.length > 0 ? 'blocked' : alreadyLinked ? 'already-linked' : 'ready';
    return {
      dryRun: true,
      writes: false,
      status,
      eligible: status === 'ready',
      ownerUserId,
      tenantId: inventory.tenantId,
      accountId,
      accountExists: Boolean(account),
      legacyOwner: true,
      identity: { issuer, subject },
      identityId: identity?.id ?? null,
      alreadyLinked,
      collision,
      blockers,
      activeClaimId: activeClaim?.id ?? null,
      inventory: {
        counts: inventory.counts,
        groups: inventory.groups,
        total: inventory.total,
        fingerprint: inventory.fingerprint,
        generatedAt: inventory.generatedAt,
      },
      requirements: ['local-owner-proof-token', 'verified-identity-confirmation'],
      generatedAt: this.#nowIso(),
    };
  }

  // ----- local owner proof ------------------------------------------------------------

  /** Issue a one-time local-owner proof token. Only its hash is persisted. */
  issueOwnerProof(input = {}) {
    const options = requireInput(input);
    const ownerUserId = this.#requireLegacyOwner(options.ownerUserId);
    const ttlMs = options.ttlMs === undefined
      ? DEFAULT_OWNER_PROOF_TTL_MS
      : requirePositiveInteger(options.ttlMs, 'ttlMs', MAX_OWNER_PROOF_TTL_MS);
    const nowMs = this.#nowMs();
    const issuedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashAccountToken(token);
    const proofId = this.#newId('proof');
    this.#transaction(() => {
      this.db.prepare(`INSERT INTO shall_account_owner_proofs (id, owner_user_id, token_hash, issued_at, expires_at)
        VALUES (?,?,?,?,?)`).run(proofId, ownerUserId, tokenHash, issuedAt, expiresAt);
      this.#audit({
        at: issuedAt,
        event: 'proof_issued',
        claimId: null,
        actorUserId: ownerUserId,
        accountId: accountIdForUser(ownerUserId),
        detail: { proofId, expiresAt, ttlMs },
      });
    });
    return { proofId, token, ownerUserId, issuedAt, expiresAt, ttlMs };
  }

  // ----- claim marker / transactional idempotent link --------------------------------

  /**
   * Create (or resume) a pending migration claim marker for (owner, issuer, subject).
   * A rerun with the same idempotencyKey/identity returns the same claim; a key reused
   * with a different payload is rejected. No identity is linked here.
   */
  prepareLink(input = {}) {
    const options = requireInput(input);
    const ownerUserId = this.#requireLegacyOwner(options.ownerUserId);
    const issuer = normalizeIssuer(options.issuer);
    const subject = normalizeSubject(options.subject);
    const idempotencyKey = requireText(options.idempotencyKey, 'idempotencyKey', { max: MAX_IDEMPOTENCY_KEY_LENGTH });

    const byKey = this.db.prepare('SELECT * FROM shall_account_migration_claims WHERE idempotency_key = ?').get(idempotencyKey);
    if (byKey) {
      if (byKey.legacy_user_id !== ownerUserId || byKey.issuer !== issuer || byKey.subject !== subject) {
        fail('claim/idempotency-conflict', 'idempotencyKey was already used for a different migration claim', 409, { claimId: byKey.id });
      }
      if (byKey.status === 'rolled_back' || byKey.status === 'aborted') {
        fail('claim/not-resumable', `claim is ${byKey.status}; use a new idempotencyKey after rollback`, 409, { claimId: byKey.id, status: byKey.status });
      }
      return { ...this.#claimView(byKey), created: false, resumed: true };
    }

    const active = this.db.prepare(`SELECT * FROM shall_account_migration_claims
      WHERE legacy_user_id = ? AND issuer = ? AND subject = ? AND status IN ('pending','linked') LIMIT 1`).get(ownerUserId, issuer, subject);
    if (active) return { ...this.#claimView(active), created: false, resumed: true };

    const account = this.ensureAccountForUser(ownerUserId);
    if (account.status !== 'active') fail('account/inactive', 'the legacy owner account is not active', 403, { accountId: account.id });
    const existingIdentity = this.db.prepare('SELECT account_id FROM shall_account_identities WHERE issuer = ? AND subject = ?').get(issuer, subject);
    if (existingIdentity && existingIdentity.account_id !== account.id) {
      fail('identity/collision', 'this external identity is already linked to a different account', 409);
    }

    const at = this.#nowIso();
    const inventory = this.inventoryLegacyOwner({ ownerUserId });
    const claimId = this.#newId('claim');
    this.#transaction(() => {
      this.db.prepare(`INSERT INTO shall_account_migration_claims
        (id, legacy_user_id, account_id, issuer, subject, idempotency_key, status, inventory_json, inventory_fingerprint, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        claimId, ownerUserId, account.id, issuer, subject, idempotencyKey, 'pending',
        JSON.stringify(inventory.counts), inventory.fingerprint, at, at,
      );
      this.#audit({
        at,
        event: 'claim_prepared',
        claimId,
        actorUserId: ownerUserId,
        accountId: account.id,
        detail: { issuer, subject, idempotencyKey, inventoryFingerprint: inventory.fingerprint },
      });
    });
    const claim = this.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(claimId);
    return { ...this.#claimView(claim), created: true, resumed: false };
  }

  /**
   * Complete a pending claim. Requires the local-owner proof token matching the claim's
   * owner AND a verified identity confirmation bound to the claim's (issuer, subject).
   * The identity insert + claim finalization + proof consumption + audit write happen in
   * one transaction. Replays of a completed claim return the same result without writes.
   */
  async completeLink(input = {}) {
    const options = requireInput(input);
    const claimId = requireText(options.claimId, 'claimId', { max: 200 });
    const proofToken = requireText(options.proofToken, 'proofToken', { max: 2048 });
    if (!isRecord(options.confirmation)) {
      fail('identity/verification-required', 'a verified identity confirmation is required', 422, { claimId });
    }
    const proofHash = hashAccountToken(proofToken);

    let claim = this.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(claimId);
    if (!claim) fail('claim/not-found', 'migration claim not found', 404, { claimId });
    if (claim.status === 'rolled_back' || claim.status === 'aborted') {
      fail('claim/not-resumable', `claim is ${claim.status}`, 409, { claimId, status: claim.status });
    }

    if (claim.status === 'linked') {
      if (claim.proof_token_hash !== proofHash) fail('proof/invalid', 'local owner proof token does not match this claim', 403, { claimId });
      await this.#verifyIdentityConfirmation(claim, options.confirmation);
      return this.#linkedResult(claim, true, false);
    }

    this.#checkProofForClaim(claim, proofHash);
    const verified = await this.#verifyIdentityConfirmation(claim, options.confirmation);

    // Re-read and mutate inside one savepoint. The verifier was awaited before BEGIN so
    // no other request can interleave inside the transaction.
    return this.#transaction(() => {
      const fresh = this.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(claimId);
      if (!fresh) fail('claim/not-found', 'migration claim not found', 404, { claimId });
      if (fresh.status === 'linked') {
        if (fresh.proof_token_hash !== proofHash) fail('proof/invalid', 'local owner proof token does not match this claim', 403, { claimId });
        return this.#linkedResult(fresh, true, false);
      }
      if (fresh.status !== 'pending') fail('claim/not-resumable', `claim is ${fresh.status}`, 409, { claimId, status: fresh.status });
      this.#checkProofForClaim(fresh, proofHash);

      const account = this.ensureAccountForUser(fresh.legacy_user_id);
      if (account.status !== 'active') fail('account/inactive', 'the legacy owner account is not active', 403, { claimId, accountId: account.id });

      let identity = this.db.prepare('SELECT * FROM shall_account_identities WHERE issuer = ? AND subject = ?').get(fresh.issuer, fresh.subject);
      if (identity && identity.account_id !== fresh.account_id) {
        fail('identity/collision', 'this external identity is already linked to a different account', 409, { claimId });
      }
      const at = this.#nowIso();
      let identityCreated = false;
      if (!identity) {
        const identityId = this.#newId('ident');
        this.db.prepare(`INSERT INTO shall_account_identities
          (id, account_id, issuer, subject, verified_at, verification_json, created_at)
          VALUES (?,?,?,?,?,?,?)`).run(
          identityId, fresh.account_id, fresh.issuer, fresh.subject, verified.verifiedAt, JSON.stringify(verified.evidence), at,
        );
        identity = this.db.prepare('SELECT * FROM shall_account_identities WHERE id = ?').get(identityId);
        identityCreated = true;
      }

      this.db.prepare(`UPDATE shall_account_migration_claims
        SET status = 'linked', identity_id = ?, proof_token_hash = ?, verification_json = ?, linked_at = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'`).run(
        identity.id, proofHash, JSON.stringify(verified.evidence), at, at, fresh.id,
      );
      const consumed = this.db.prepare(`UPDATE shall_account_owner_proofs
        SET consumed_at = ?, consumed_by_claim_id = ? WHERE token_hash = ? AND consumed_at IS NULL`).run(at, fresh.id, proofHash);
      if (Number(consumed.changes) !== 1) fail('proof/consumed', 'local owner proof token has already been used', 409, { claimId });
      this.#audit({
        at,
        event: 'link_committed',
        claimId: fresh.id,
        actorUserId: fresh.legacy_user_id,
        accountId: fresh.account_id,
        detail: {
          legacyUserId: fresh.legacy_user_id,
          issuer: fresh.issuer,
          subject: fresh.subject,
          identityId: identity.id,
          identityCreated,
          idempotencyKey: fresh.idempotency_key,
          inventoryFingerprint: fresh.inventory_fingerprint,
          verificationMethod: verified.evidence.method,
        },
      });
      const updated = this.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(fresh.id);
      return this.#linkedResult(updated, false, identityCreated);
    });
  }

  /** Convenience: prepareLink + completeLink. Nested calls are idempotent. */
  async linkLegacyOwner(input = {}) {
    const options = requireInput(input);
    const prepared = this.prepareLink({
      ownerUserId: options.ownerUserId,
      issuer: options.issuer,
      subject: options.subject,
      idempotencyKey: options.idempotencyKey,
    });
    const result = await this.completeLink({
      claimId: prepared.id,
      proofToken: options.proofToken,
      confirmation: options.confirmation,
    });
    return { ...result, claimPrepared: prepared.created === true, claimResumed: prepared.resumed === true };
  }

  /**
   * Roll back a committed link: remove only the identity row that the claim created,
   * revoke the account's first-party sessions, mark the claim rolled_back and append an
   * audit event. Legacy data and the account's user/legacy id are untouched, so the
   * owner can be linked again with a fresh proof + new idempotency key.
   */
  rollbackLink(input = {}) {
    const options = requireInput(input);
    const claimId = requireText(options.claimId, 'claimId', { max: 200 });
    const actorUserId = this.#requireLegacyOwner(options.actorUserId);
    const reason = requireText(options.reason, 'reason', { max: 500 });
    return this.#transaction(() => {
      const claim = this.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(claimId);
      if (!claim) fail('claim/not-found', 'migration claim not found', 404, { claimId });
      if (claim.status !== 'linked') fail('claim/not-linked', 'only a linked migration claim can be rolled back', 409, { claimId, status: claim.status });

      const at = this.#nowIso();
      let identity = null;
      if (claim.identity_id) {
        identity = this.db.prepare('SELECT * FROM shall_account_identities WHERE id = ?').get(claim.identity_id) ?? null;
      }
      if (identity) {
        if (identity.account_id !== claim.account_id || identity.issuer !== claim.issuer || identity.subject !== claim.subject) {
          fail('rollback/identity-mismatch', 'the linked identity does not match the claim; refusing to remove it', 409, { claimId });
        }
        this.db.prepare('DELETE FROM shall_account_identities WHERE id = ?').run(identity.id);
      }
      const revoked = this.db.prepare(`UPDATE shall_account_sessions SET revoked_at = ?, revoked_reason = ?
        WHERE account_id = ? AND revoked_at IS NULL`).run(at, 'migration_rollback', claim.account_id);
      this.db.prepare(`UPDATE shall_account_migration_claims
        SET status = 'rolled_back', rolled_back_at = ?, rollback_reason = ?, rolled_back_by = ?, updated_at = ?
        WHERE id = ? AND status = 'linked'`).run(at, reason, actorUserId, at, claimId);
      this.#audit({
        at,
        event: 'link_rolled_back',
        claimId,
        actorUserId,
        accountId: claim.account_id,
        detail: {
          reason,
          removedIdentity: identity ? { id: identity.id, issuer: identity.issuer, subject: identity.subject } : null,
          identityAlreadyMissing: !identity,
          sessionsRevoked: Number(revoked.changes),
          inventoryFingerprint: claim.inventory_fingerprint,
        },
      });
      const updated = this.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(claimId);
      return {
        ...this.#claimView(updated),
        claimId,
        removedIdentityId: identity?.id ?? null,
        removedIdentity: identity ? { id: identity.id, issuer: identity.issuer, subject: identity.subject } : null,
        sessionsRevoked: Number(revoked.changes),
      };
    });
  }

  // ----- read-only migration/recovery views ------------------------------------------

  getClaim(claimId) {
    const id = requireText(claimId, 'claimId', { max: 200 });
    const row = this.db.prepare('SELECT * FROM shall_account_migration_claims WHERE id = ?').get(id);
    if (!row) fail('claim/not-found', 'migration claim not found', 404, { claimId: id });
    return this.#claimView(row);
  }

  listClaims(filter = {}) {
    const options = filter == null ? {} : requireInput(filter);
    const where = [];
    const params = [];
    if (options.ownerUserId !== undefined) {
      where.push('legacy_user_id = ?');
      params.push(requireText(options.ownerUserId, 'ownerUserId', { max: 200 }));
    }
    if (options.accountId !== undefined) {
      where.push('account_id = ?');
      params.push(requireText(options.accountId, 'accountId', { max: 200 }));
    }
    if (options.status !== undefined) {
      const status = requireText(options.status, 'status', { max: 40 });
      if (!['pending', 'linked', 'rolled_back', 'aborted'].includes(status)) fail('migration/invalid-input', 'unknown claim status', 400, { field: 'status' });
      where.push('status = ?');
      params.push(status);
    }
    const sql = `SELECT * FROM shall_account_migration_claims ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at ASC, rowid ASC`;
    return this.db.prepare(sql).all(...params).map((row) => this.#claimView(row));
  }

  listAuditEvents(filter = {}) {
    const options = filter == null ? {} : requireInput(filter);
    const where = [];
    const params = [];
    if (options.claimId !== undefined) {
      where.push('claim_id = ?');
      params.push(requireText(options.claimId, 'claimId', { max: 200 }));
    }
    if (options.accountId !== undefined) {
      where.push('account_id = ?');
      params.push(requireText(options.accountId, 'accountId', { max: 200 }));
    }
    const sql = `SELECT * FROM shall_account_migration_audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at ASC, rowid ASC`;
    return this.db.prepare(sql).all(...params).map((row) => ({
      id: row.id,
      at: row.at,
      event: row.event,
      claimId: row.claim_id ?? null,
      actorUserId: row.actor_user_id ?? null,
      accountId: row.account_id ?? null,
      detail: parseJson(row.detail_json, {}),
    }));
  }

  /**
   * Read-only recovery snapshot for a legacy owner: inventory, account, identities,
   * memberships, claims (including pending ones from an interrupted run) and audit.
   */
  recoveryReport(input = {}) {
    const options = requireInput(input);
    const inventory = this.inventoryLegacyOwner({ ownerUserId: options.ownerUserId });
    const ownerUserId = inventory.ownerUserId;
    const account = this.db.prepare('SELECT * FROM shall_accounts WHERE user_id = ?').get(ownerUserId) ?? null;
    const identities = account
      ? this.db.prepare('SELECT * FROM shall_account_identities WHERE account_id = ? ORDER BY created_at ASC, id ASC').all(account.id).map((row) => this.#identityView(row))
      : [];
    const memberships = account ? this.#membershipsForAccount(account.id) : [];
    const claims = this.listClaims({ ownerUserId });
    const auditEvents = this.listAuditEvents({ accountId: account?.id ?? accountIdForUser(ownerUserId) });
    return {
      dryRun: true,
      writes: false,
      ownerUserId,
      tenantId: inventory.tenantId,
      accountId: account?.id ?? accountIdForUser(ownerUserId),
      accountExists: Boolean(account),
      accountStatus: account?.status ?? null,
      legacyOwner: true,
      inventory: { counts: inventory.counts, total: inventory.total, fingerprint: inventory.fingerprint },
      identities,
      memberships,
      claims,
      pendingClaims: claims.filter((claim) => claim.status === 'pending').length,
      auditEvents,
      generatedAt: this.#nowIso(),
    };
  }

  // ----- account/identity ensure ------------------------------------------------------

  /**
   * Ensure the deterministic account + normalized memberships/roles exist for a legacy
   * user. Idempotent. Used for users created after migration 0062 (e.g. bootstrapOwner).
   * Never changes users, org_members, roles or ownership data.
   */
  ensureAccountForUser(userId) {
    const id = requireText(userId, 'userId', { max: 200 });
    return this.#transaction(() => {
      const user = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      if (!user) fail('account/user-not-found', 'legacy user not found', 404, { userId: id });
      const at = this.#nowIso();
      const accountId = accountIdForUser(user.id);
      const accountStatus = user.status === 'active' ? 'active' : user.status === 'suspended' ? 'suspended' : 'disabled';
      this.db.prepare(`INSERT OR IGNORE INTO shall_accounts (id, user_id, status, created_at, updated_at)
        VALUES (?,?,?,?,?)`).run(accountId, user.id, accountStatus, user.created_at ?? at, at);
      // The account security ledger is authoritative for terminal lifecycle
      // state: a revoked/deleted account must never be projected back to
      // active (or any other non-terminal status) by this legacy user sync.
      const security = hasAccountSecurityLedgerSchema(this.db)
        ? this.db.prepare('SELECT lifecycle_state FROM shall_account_security_state WHERE account_id = ?').get(accountId)
        : null;
      const terminal = security !== undefined && security !== null
        && (security.lifecycle_state === 'revoked' || security.lifecycle_state === 'deleted');
      if (terminal) {
        this.db.prepare("UPDATE shall_accounts SET status = 'disabled', updated_at = ? WHERE id = ? AND status <> 'disabled'")
          .run(at, accountId);
      } else {
        this.db.prepare('UPDATE shall_accounts SET status = ?, updated_at = ? WHERE id = ? AND status <> ?')
          .run(accountStatus, at, accountId, accountStatus);
      }
      // New accounts created after migration 0069 get the default security row
      // (consent_state='not_recorded', epochs 0) — never an inferred consent.
      if (hasAccountSecurityLedgerSchema(this.db)) {
        ensureAccountSecurityState(this.db, { accountId, at });
      }

      const memberRows = this.db.prepare(`SELECT m.org_id, m.org_role FROM org_members m
        JOIN organizations o ON o.id = m.org_id WHERE m.user_id = ? AND o.tenant_id = ?`).all(user.id, user.tenant_id);
      const membershipStatus = user.status === 'active' ? 'active' : user.status === 'suspended' ? 'suspended' : 'revoked';
      for (const member of memberRows) {
        const membershipId = `accmem_${member.org_id}_${user.id}`;
        this.db.prepare(`INSERT OR IGNORE INTO shall_account_memberships
          (id, account_id, organization_id, status, created_at, updated_at) VALUES (?,?,?,?,?,?)`)
          .run(membershipId, accountId, member.org_id, membershipStatus, user.created_at ?? at, at);
        this.db.prepare('UPDATE shall_account_memberships SET status = ?, updated_at = ? WHERE id = ? AND status <> ?')
          .run(membershipStatus, at, membershipId, membershipStatus);
        if (typeof member.org_role === 'string' && member.org_role.trim()) {
          this.db.prepare('INSERT OR IGNORE INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?,?,?)')
            .run(membershipId, member.org_role.trim(), user.created_at ?? at);
        }
      }
      return this.db.prepare('SELECT * FROM shall_accounts WHERE id = ?').get(accountId);
    });
  }

  // ----- first-party sessions ---------------------------------------------------------

  /** Mint a first-party session. Returns the opaque token once; only its hash is stored. */
  createSession(input = {}) {
    const options = requireInput(input);
    const accountId = requireText(options.accountId, 'accountId', { max: 200 });
    const account = this.db.prepare(`SELECT a.id, a.status, u.status AS user_status FROM shall_accounts a
      JOIN users u ON u.id = a.user_id WHERE a.id = ?`).get(accountId);
    if (!account) fail('account/not-found', 'account not found', 404, { accountId });
    if (account.status !== 'active' || account.user_status !== 'active') fail('account/inactive', 'account is not active', 403, { accountId });
    if (hasAccountSecurityLedgerSchema(this.db)) {
      const security = this.db.prepare('SELECT lifecycle_state FROM shall_account_security_state WHERE account_id = ?').get(accountId);
      if (security && (security.lifecycle_state === 'revoked' || security.lifecycle_state === 'deleted')) {
        fail('account/inactive', 'account security lifecycle is terminal', 403, { accountId });
      }
    }

    const absoluteTtlMs = options.absoluteTtlMs === undefined
      ? DEFAULT_SESSION_ABSOLUTE_TTL_MS
      : requirePositiveInteger(options.absoluteTtlMs, 'absoluteTtlMs', MAX_SESSION_ABSOLUTE_TTL_MS);
    const idleTtlMs = options.idleTtlMs === undefined
      ? Math.min(DEFAULT_SESSION_IDLE_TTL_MS, absoluteTtlMs)
      : requirePositiveInteger(options.idleTtlMs, 'idleTtlMs', MAX_SESSION_ABSOLUTE_TTL_MS);
    if (idleTtlMs > absoluteTtlMs) fail('session/invalid-ttl', 'idleTtlMs cannot exceed absoluteTtlMs', 400, { idleTtlMs, absoluteTtlMs });

    const nowMs = this.#nowMs();
    const createdAt = new Date(nowMs).toISOString();
    const idleExpiresAt = new Date(nowMs + idleTtlMs).toISOString();
    const absoluteExpiresAt = new Date(nowMs + absoluteTtlMs).toISOString();
    const token = randomBytes(32).toString('base64url');
    const sessionId = this.#newId('sess');
    this.db.prepare(`INSERT INTO shall_account_sessions
      (id, account_id, token_hash, created_at, last_seen_at, idle_ttl_ms, idle_expires_at, absolute_expires_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(sessionId, accountId, hashAccountToken(token), createdAt, createdAt, idleTtlMs, idleExpiresAt, absoluteExpiresAt);
    return {
      sessionId,
      token,
      accountId,
      createdAt,
      lastSeenAt: createdAt,
      idleTtlMs,
      idleExpiresAt,
      absoluteExpiresAt,
    };
  }

  /** Ensure the legacy user's account exists, then mint a first-party session for it. */
  createSessionForUser(input = {}) {
    const options = requireInput(input);
    const userId = requireText(options.userId, 'userId', { max: 200 });
    const account = this.ensureAccountForUser(userId);
    return this.createSession({ accountId: account.id, idleTtlMs: options.idleTtlMs, absoluteTtlMs: options.absoluteTtlMs });
  }

  /**
   * Resolve a session token. Slides the idle expiry (bounded by the absolute expiry) and
   * returns a DB-derived user-scoped principal. Throws AccountMigrationError (401) for
   * unknown, idle-expired, absolute-expired or revoked sessions.
   */
  resolveSession(token) {
    if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
      fail('session/invalid', 'a valid first-party session token is required', 401);
    }
    const row = this.db.prepare('SELECT * FROM shall_account_sessions WHERE token_hash = ?').get(hashAccountToken(token));
    if (!row) fail('session/invalid', 'first-party session token is not valid', 401);
    const nowMs = this.#nowMs();
    if (row.revoked_at) fail('session/revoked', 'first-party session was revoked', 401, { sessionId: row.id });
    if (nowMs >= Date.parse(row.absolute_expires_at)) fail('session/expired-absolute', 'first-party session reached its absolute expiry', 401, { sessionId: row.id });
    if (nowMs >= Date.parse(row.idle_expires_at)) fail('session/expired-idle', 'first-party session reached its idle expiry', 401, { sessionId: row.id });

    const lastSeenAt = new Date(nowMs).toISOString();
    const nextIdleExpiresAt = new Date(Math.min(nowMs + row.idle_ttl_ms, Date.parse(row.absolute_expires_at))).toISOString();
    this.db.prepare('UPDATE shall_account_sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?').run(lastSeenAt, nextIdleExpiresAt, row.id);
    const principal = this.principalForAccount(row.account_id);
    return {
      session: this.#sessionView({ ...row, last_seen_at: lastSeenAt, idle_expires_at: nextIdleExpiresAt }),
      principal,
    };
  }

  revokeSession(input = {}) {
    const options = requireInput(input);
    const sessionId = requireText(options.sessionId, 'sessionId', { max: 200 });
    const reason = options.reason === undefined ? 'revoked' : requireText(options.reason, 'reason', { max: 200 });
    const row = this.db.prepare('SELECT * FROM shall_account_sessions WHERE id = ?').get(sessionId);
    if (!row) fail('session/not-found', 'first-party session not found', 404, { sessionId });
    if (!row.revoked_at) {
      this.db.prepare('UPDATE shall_account_sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL')
        .run(this.#nowIso(), reason, sessionId);
    }
    return this.#sessionView(this.db.prepare('SELECT * FROM shall_account_sessions WHERE id = ?').get(sessionId));
  }

  revokeSessionByToken(input = {}) {
    const options = requireInput(input);
    if (typeof options.token !== 'string' || options.token.length === 0) fail('session/invalid', 'a valid first-party session token is required', 401);
    const reason = options.reason === undefined ? 'revoked' : requireText(options.reason, 'reason', { max: 200 });
    const row = this.db.prepare('SELECT * FROM shall_account_sessions WHERE token_hash = ?').get(hashAccountToken(options.token));
    if (!row) fail('session/not-found', 'first-party session not found', 404);
    return this.revokeSession({ sessionId: row.id, reason });
  }

  revokeAllSessions(input = {}) {
    const options = requireInput(input);
    const accountId = requireText(options.accountId, 'accountId', { max: 200 });
    const reason = options.reason === undefined ? 'revoked-by-owner' : requireText(options.reason, 'reason', { max: 200 });
    const result = this.db.prepare('UPDATE shall_account_sessions SET revoked_at = ?, revoked_reason = ? WHERE account_id = ? AND revoked_at IS NULL')
      .run(this.#nowIso(), reason, accountId);
    return { revoked: Number(result.changes) };
  }

  // ----- user-scoped principal model -------------------------------------------------

  /** Build the principal exclusively from DB rows; ids/roles cannot be supplied by callers. */
  principalForAccount(accountId) {
    const id = requireText(accountId, 'accountId', { max: 200 });
    const row = this.db.prepare(`SELECT a.id AS account_id, a.status AS account_status, a.user_id, a.created_at AS account_created_at,
        u.tenant_id, u.display_name, u.email, u.role AS platform_role, u.status AS user_status
      FROM shall_accounts a JOIN users u ON u.id = a.user_id WHERE a.id = ?`).get(id);
    if (!row) fail('principal/not-found', 'account not found', 404, { accountId: id });
    if (row.account_status !== 'active' || row.user_status !== 'active') fail('principal/inactive', 'account is not active', 403, { accountId: id });
    if (hasAccountSecurityLedgerSchema(this.db)) {
      const security = this.db.prepare('SELECT lifecycle_state FROM shall_account_security_state WHERE account_id = ?').get(id);
      if (security && (security.lifecycle_state === 'revoked' || security.lifecycle_state === 'deleted')) {
        fail('principal/inactive', 'account security lifecycle is terminal', 403, { accountId: id });
      }
    }
    const memberships = this.#membershipsForAccount(row.account_id);
    const activeRoles = [...new Set(memberships.filter((m) => m.status === 'active').flatMap((m) => m.roles))].sort();
    return {
      accountId: row.account_id,
      userId: row.user_id,
      tenantId: row.tenant_id,
      displayName: row.display_name,
      email: row.email,
      platformRole: row.platform_role,
      status: 'active',
      memberships,
      roles: activeRoles,
      isOwner: activeRoles.includes('org_owner'),
    };
  }

  principalForSessionToken(token) {
    return this.resolveSession(token).principal;
  }

  /**
   * The request-level auth helper: reject self-asserted identity headers, require
   * `Authorization: Bearer <session token>` and return the DB-derived principal.
   */
  authenticateRequest(input = {}) {
    const options = requireInput(input);
    assertNoSelfAssertedIdentityHeaders(options.headers);
    const token = bearerTokenFromHeaders(options.headers);
    const resolved = this.resolveSession(token);
    return { principal: resolved.principal, session: resolved.session };
  }

  /** Workspaces the principal may see: only active memberships of its own account. */
  workspacesForPrincipal(principal) {
    const accountId = this.#principalAccountId(principal);
    return this.db.prepare(`SELECT w.id, w.org_id AS organizationId, w.name, w.created_at AS createdAt
      FROM workspaces w
      JOIN shall_account_memberships m ON m.organization_id = w.org_id AND m.status = 'active' AND m.account_id = ?
      JOIN shall_accounts a ON a.id = m.account_id AND a.status = 'active'
      ORDER BY w.created_at ASC, w.id ASC`).all(accountId);
  }

  /** Return the project only if the principal's account has an active membership in its org. */
  assertProjectAccess(principal, projectId) {
    const accountId = this.#principalAccountId(principal);
    const id = requireText(projectId, 'projectId', { max: 200 });
    const row = this.db.prepare(`SELECT p.* FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      JOIN shall_account_memberships m ON m.organization_id = w.org_id AND m.status = 'active' AND m.account_id = ?
      JOIN shall_accounts a ON a.id = m.account_id AND a.status = 'active'
      WHERE p.id = ? LIMIT 1`).get(accountId, id);
    if (!row) fail('principal/project-not-found', 'project not found for this principal', 404, { projectId: id });
    return row;
  }

  /** Freshly check a role from normalized membership roles for the principal's own account. */
  principalHasRole(principal, role) {
    const accountId = this.#principalAccountId(principal);
    const requested = requireText(role, 'role', { max: 100 });
    const row = this.db.prepare(`SELECT 1 AS ok FROM shall_account_memberships m
      JOIN shall_account_membership_roles r ON r.membership_id = m.id
      JOIN shall_accounts a ON a.id = m.account_id AND a.status = 'active'
      WHERE m.account_id = ? AND m.status = 'active' AND r.role = ? LIMIT 1`).get(accountId, requested);
    return Boolean(row);
  }

  // ----- private helpers --------------------------------------------------------------

  #nowMs() {
    const value = this.clock();
    const ms = value instanceof Date ? value.getTime() : NaN;
    if (!Number.isFinite(ms)) fail('migration/invalid-clock', 'now must return a valid Date', 500);
    return ms;
  }

  #nowIso() { return new Date(this.#nowMs()).toISOString(); }

  #newId(prefix) { return `${prefix}_${randomBytes(8).toString('hex')}`; }

  #transaction(fn) {
    this.db.exec('SAVEPOINT shall_account_migration');
    try {
      const result = fn();
      this.db.exec('RELEASE shall_account_migration');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK TO shall_account_migration');
        this.db.exec('RELEASE shall_account_migration');
      } catch { /* the original error wins */ }
      throw error;
    }
  }

  #requireLegacyOwner(ownerUserId) {
    const id = requireText(ownerUserId, 'ownerUserId', { max: 200 });
    const row = this.db.prepare(`SELECT u.id FROM users u
      WHERE u.id = ? AND u.status = 'active' AND u.role = 'org_owner'
        AND EXISTS (
          SELECT 1 FROM org_members m JOIN organizations o ON o.id = m.org_id
          WHERE m.user_id = u.id AND m.org_role = 'org_owner' AND o.tenant_id = u.tenant_id
        )
      LIMIT 1`).get(id);
    if (!row) fail('migration/owner-required', 'an active legacy organization owner is required', 403);
    return id;
  }

  #checkProofForClaim(claim, proofHash) {
    const proof = this.db.prepare('SELECT * FROM shall_account_owner_proofs WHERE token_hash = ?').get(proofHash);
    if (!proof) fail('proof/invalid', 'local owner proof token is not valid', 403, { claimId: claim.id });
    if (proof.owner_user_id !== claim.legacy_user_id) {
      fail('proof/owner-mismatch', 'local owner proof token was issued for a different owner', 403, { claimId: claim.id });
    }
    if (proof.consumed_at) {
      fail('proof/consumed', 'local owner proof token has already been used', 409, { claimId: claim.id });
    }
    if (this.#nowMs() >= Date.parse(proof.expires_at)) {
      fail('proof/expired', 'local owner proof token has expired', 403, { claimId: claim.id });
    }
    return proof;
  }

  async #verifyIdentityConfirmation(claim, confirmation) {
    if (typeof this.verifyIdentity !== 'function') {
      fail('identity/verification-unavailable', 'verified identity confirmation is required but no identity verifier is configured', 503, { claimId: claim.id });
    }
    let result;
    try {
      result = await this.verifyIdentity(confirmation, { issuer: claim.issuer, subject: claim.subject });
    } catch {
      fail('identity/verification-failed', 'identity confirmation could not be verified', 422, { claimId: claim.id });
    }
    if (!result || result.verified !== true) {
      fail('identity/verification-failed', 'identity confirmation was not verified', 422, { claimId: claim.id });
    }
    let issuer;
    let subject;
    try {
      issuer = normalizeIssuer(result.issuer);
      subject = normalizeSubject(result.subject);
    } catch {
      fail('identity/verification-failed', 'verified identity must include issuer and subject', 422, { claimId: claim.id });
    }
    if (issuer !== claim.issuer || subject !== claim.subject) {
      fail('identity/subject-mismatch', 'verified identity does not match the claim', 422, { claimId: claim.id });
    }
    const verifiedAt = typeof result.verifiedAt === 'string' && Number.isFinite(Date.parse(result.verifiedAt))
      ? new Date(Date.parse(result.verifiedAt)).toISOString()
      : this.#nowIso();
    const method = typeof result.method === 'string' && result.method.trim()
      ? result.method.trim().slice(0, 100)
      : 'verified-identity';
    // Only non-secret verification metadata is persisted; the raw confirmation is not.
    return { issuer, subject, verifiedAt, evidence: { method, verifiedAt } };
  }

  #membershipsForAccount(accountId) {
    const rows = this.db.prepare(`SELECT m.id, m.organization_id, m.status, r.role
      FROM shall_account_memberships m
      LEFT JOIN shall_account_membership_roles r ON r.membership_id = m.id
      WHERE m.account_id = ? ORDER BY m.organization_id ASC, r.role ASC`).all(accountId);
    const byMembership = new Map();
    for (const row of rows) {
      let membership = byMembership.get(row.id);
      if (!membership) {
        membership = { id: row.id, organizationId: row.organization_id, status: row.status, roles: [] };
        byMembership.set(row.id, membership);
      }
      if (row.role != null) membership.roles.push(row.role);
    }
    return [...byMembership.values()].sort((a, b) => a.organizationId.localeCompare(b.organizationId));
  }

  #principalAccountId(principal) {
    if (!isRecord(principal)) fail('principal/invalid', 'a server-resolved principal is required', 400);
    return requireText(principal.accountId, 'principal.accountId', { max: 200 });
  }

  #accountView(accountId) {
    const row = this.db.prepare('SELECT * FROM shall_accounts WHERE id = ?').get(accountId);
    if (!row) return null;
    return { id: row.id, userId: row.user_id, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at };
  }

  #identityView(row) {
    return {
      id: row.id,
      accountId: row.account_id,
      issuer: row.issuer,
      subject: row.subject,
      verifiedAt: row.verified_at,
      verification: parseJson(row.verification_json, {}),
      createdAt: row.created_at,
    };
  }

  #claimView(row) {
    return {
      id: row.id,
      legacyUserId: row.legacy_user_id,
      accountId: row.account_id,
      issuer: row.issuer,
      subject: row.subject,
      idempotencyKey: row.idempotency_key,
      status: row.status,
      identityId: row.identity_id ?? null,
      inventoryCounts: parseJson(row.inventory_json, {}),
      inventoryFingerprint: row.inventory_fingerprint,
      verification: parseJson(row.verification_json, {}),
      failureCode: row.failure_code ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      linkedAt: row.linked_at ?? null,
      rolledBackAt: row.rolled_back_at ?? null,
      rollbackReason: row.rollback_reason ?? null,
      rolledBackBy: row.rolled_back_by ?? null,
    };
  }

  #sessionView(row) {
    return {
      id: row.id,
      accountId: row.account_id,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      idleTtlMs: row.idle_ttl_ms,
      idleExpiresAt: row.idle_expires_at,
      absoluteExpiresAt: row.absolute_expires_at,
      revokedAt: row.revoked_at ?? null,
      revokedReason: row.revoked_reason ?? null,
    };
  }

  #linkedResult(claim, idempotent, identityCreated) {
    const identity = claim.identity_id
      ? (this.db.prepare('SELECT * FROM shall_account_identities WHERE id = ?').get(claim.identity_id) ?? null)
      : null;
    return {
      linked: true,
      idempotent: Boolean(idempotent),
      identityCreated: Boolean(identityCreated),
      claimId: claim.id,
      claim: this.#claimView(claim),
      account: this.#accountView(claim.account_id),
      identity: identity ? this.#identityView(identity) : null,
      inventory: { counts: parseJson(claim.inventory_json, {}), fingerprint: claim.inventory_fingerprint },
    };
  }

  #audit({ at, event, claimId = null, actorUserId = null, accountId = null, detail = {} }) {
    this.db.prepare(`INSERT INTO shall_account_migration_audit
      (id, at, event, claim_id, actor_user_id, account_id, detail_json) VALUES (?,?,?,?,?,?,?)`)
      .run(this.#newId('acctaudit'), at, event, claimId, actorUserId, accountId, JSON.stringify(detail ?? {}));
  }
}
