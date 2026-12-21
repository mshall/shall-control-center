-- 0062_v64_accounts_identity — V6.4 legacy identity migration (owner prefix: v64 accounts).
--
-- Additive only. The legacy users / org_members / workspaces / projects tables stay the
-- source of truth and are never rewritten: every legacy user gets a deterministic
-- account row (`acc_<user id>`) whose user_id is the ORIGINAL user id, and existing
-- organization memberships/roles are projected into normalized tables.
--
-- External identities are unique per (issuer, subject) and are only ever created by the
-- explicit, proof-backed link flow in packages/shall-product/src/accountMigration.js.
-- Email is never an identity key. First-party sessions store only SHA-256 token hashes
-- and enforce both idle and absolute expiry plus explicit revocation.
--
-- Every statement is IF NOT EXISTS / INSERT OR IGNORE so re-running this file against an
-- already-migrated database is a no-op. No legacy row is deleted, copied or reassigned.

CREATE TABLE IF NOT EXISTS shall_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shall_accounts_user ON shall_accounts(user_id);

-- Normalized external identities. (issuer, subject) is the only identity key; email is
-- deliberately absent. A verification time is required: unverified assertions are not
-- identities.
CREATE TABLE IF NOT EXISTS shall_account_identities (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES shall_accounts(id) ON DELETE CASCADE,
  issuer TEXT NOT NULL CHECK (length(trim(issuer)) > 0),
  subject TEXT NOT NULL CHECK (length(trim(subject)) > 0),
  verified_at TEXT NOT NULL,
  verification_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (issuer, subject)
);
CREATE INDEX IF NOT EXISTS idx_shall_account_identities_account ON shall_account_identities(account_id);

CREATE TABLE IF NOT EXISTS shall_account_memberships (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES shall_accounts(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  UNIQUE (account_id, organization_id)
);
CREATE INDEX IF NOT EXISTS idx_shall_account_memberships_account ON shall_account_memberships(account_id);
CREATE INDEX IF NOT EXISTS idx_shall_account_memberships_org ON shall_account_memberships(organization_id);

CREATE TABLE IF NOT EXISTS shall_account_membership_roles (
  membership_id TEXT NOT NULL REFERENCES shall_account_memberships(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (length(trim(role)) > 0),
  granted_at TEXT NOT NULL,
  PRIMARY KEY (membership_id, role)
);

-- First-party sessions: hash-only, sliding idle expiry bounded by a hard absolute expiry,
-- and explicit revocation with a reason.
CREATE TABLE IF NOT EXISTS shall_account_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES shall_accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) >= 32),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  idle_ttl_ms INTEGER NOT NULL CHECK (idle_ttl_ms > 0),
  idle_expires_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT,
  CHECK (idle_expires_at <= absolute_expires_at)
);
CREATE INDEX IF NOT EXISTS idx_shall_account_sessions_account ON shall_account_sessions(account_id);
CREATE INDEX IF NOT EXISTS idx_shall_account_sessions_absolute ON shall_account_sessions(absolute_expires_at);

-- One-time local-owner proof tokens. Only the SHA-256 hash is stored; the raw token is
-- returned once by issueOwnerProof and never persisted.
CREATE TABLE IF NOT EXISTS shall_account_owner_proofs (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) >= 32),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_by_claim_id TEXT,
  CHECK ((consumed_at IS NULL) = (consumed_by_claim_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_shall_account_owner_proofs_owner ON shall_account_owner_proofs(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_shall_account_owner_proofs_expiry ON shall_account_owner_proofs(expires_at);

-- Recoverable migration claim marker. A `pending` row is written before the identity
-- mutation; a rerun with the same idempotency key (or the same owner+issuer+subject)
-- resumes it. Only one pending/linked claim can exist per owner+issuer+subject.
CREATE TABLE IF NOT EXISTS shall_account_migration_claims (
  id TEXT PRIMARY KEY,
  legacy_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  account_id TEXT NOT NULL REFERENCES shall_accounts(id) ON DELETE RESTRICT,
  issuer TEXT NOT NULL CHECK (length(trim(issuer)) > 0),
  subject TEXT NOT NULL CHECK (length(trim(subject)) > 0),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','linked','rolled_back','aborted')),
  identity_id TEXT,
  proof_token_hash TEXT,
  inventory_json TEXT NOT NULL DEFAULT '{}',
  inventory_fingerprint TEXT NOT NULL,
  verification_json TEXT NOT NULL DEFAULT '{}',
  failure_code TEXT,
  failure_detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  linked_at TEXT,
  rolled_back_at TEXT,
  rollback_reason TEXT,
  rolled_back_by TEXT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_shall_account_claims_owner ON shall_account_migration_claims(legacy_user_id);
CREATE INDEX IF NOT EXISTS idx_shall_account_claims_account ON shall_account_migration_claims(account_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_shall_account_claims_active
  ON shall_account_migration_claims(legacy_user_id, issuer, subject)
  WHERE status IN ('pending','linked');

-- Append-only migration audit. Triggers reject UPDATE/DELETE so committed evidence cannot
-- be rewritten; rollback is recorded as a new event rather than by removing history.
CREATE TABLE IF NOT EXISTS shall_account_migration_audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  event TEXT NOT NULL CHECK (event IN ('proof_issued','claim_prepared','link_committed','link_rolled_back')),
  claim_id TEXT REFERENCES shall_account_migration_claims(id),
  actor_user_id TEXT,
  account_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_shall_account_audit_claim ON shall_account_migration_audit(claim_id, at);
CREATE INDEX IF NOT EXISTS idx_shall_account_audit_account ON shall_account_migration_audit(account_id, at);
CREATE TRIGGER IF NOT EXISTS trg_shall_account_audit_no_update
BEFORE UPDATE ON shall_account_migration_audit
BEGIN
  SELECT RAISE(ABORT, 'shall_account_migration_audit is append-only');
END;
CREATE TRIGGER IF NOT EXISTS trg_shall_account_audit_no_delete
BEFORE DELETE ON shall_account_migration_audit
BEGIN
  SELECT RAISE(ABORT, 'shall_account_migration_audit is append-only');
END;

-- Backfill: one account per existing legacy user; the legacy user id, email, role, status
-- and every relationship are preserved untouched.
INSERT OR IGNORE INTO shall_accounts (id, user_id, status, created_at, updated_at)
SELECT 'acc_' || u.id,
       u.id,
       CASE u.status WHEN 'active' THEN 'active' WHEN 'suspended' THEN 'suspended' ELSE 'disabled' END,
       u.created_at,
       u.created_at
FROM users u;

INSERT OR IGNORE INTO shall_account_memberships (id, account_id, organization_id, status, created_at, updated_at)
SELECT 'accmem_' || m.org_id || '_' || m.user_id,
       'acc_' || m.user_id,
       m.org_id,
       CASE u.status WHEN 'active' THEN 'active' WHEN 'suspended' THEN 'suspended' ELSE 'revoked' END,
       u.created_at,
       u.created_at
FROM org_members m
JOIN users u ON u.id = m.user_id
JOIN organizations o ON o.id = m.org_id AND o.tenant_id = u.tenant_id;

INSERT OR IGNORE INTO shall_account_membership_roles (membership_id, role, granted_at)
SELECT 'accmem_' || m.org_id || '_' || m.user_id, m.org_role, u.created_at
FROM org_members m
JOIN users u ON u.id = m.user_id
JOIN organizations o ON o.id = m.org_id AND o.tenant_id = u.tenant_id
WHERE length(trim(m.org_role)) > 0;
