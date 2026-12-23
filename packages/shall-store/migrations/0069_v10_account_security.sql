-- 0069_v10_account_security — account-scoped consent/revocation security ledger (V10 R02 / W350).
--
-- Additive only, IF NOT EXISTS everywhere, no prior migration is edited.
--
-- Why these tables exist
--   R02's restoreDrill requires sourceBefore.account and targetAfter.account
--   (accountId, consentEpoch, revocationEpoch, revoked[]). Before this migration
--   the product persisted no account-scoped consent state, no consent epoch and
--   no account revocation epoch/list. This ledger is the genuine product source
--   for those four fields.
--
-- Deliberate properties
--   * NO foreign key to shall_accounts. The isolated full-database archive
--     empties shall_accounts (and identities/sessions/owner proofs/claims), so
--     a FK would make the sanitized snapshot fail PRAGMA foreign_key_check.
--     Account-scoped ledger rows therefore survive the archive policy as
--     non-credential tombstone evidence; the account identity/session rows stay
--     excluded. Internal FKs between the three ledger tables are kept.
--   * Backfill NEVER fabricates consent: every existing shall_accounts row gets
--     consent_state='not_recorded', consent_epoch=0, revocation_epoch=0. An
--     explicit owner/server transition is required before consent is 'granted'.
--   * Epochs/revision are monotonic and revoked/deleted lifecycle states are
--     terminal. Triggers reject UPDATEs that would regress them and reject any
--     DELETE of state/revocation/audit rows. Revocation and audit are append-only.
--   * Every transition writes the state change and its audit row in one
--     transaction (the product module does this); the audit row records the
--     before/after epochs and a sha256 digest of a bounded detail object only
--     (no raw tokens, free-text reasons or secrets).
--
-- This file is forward-only. Rolling back code leaves the tables in place; do
-- not drop them or reset epochs, or a revoked account could be resurrected.

CREATE TABLE IF NOT EXISTS shall_account_security_state (
  account_id TEXT PRIMARY KEY CHECK (length(trim(account_id)) > 0),
  lifecycle_state TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_state IN ('active','suspended','disabled','revoked','deleted')),
  consent_state TEXT NOT NULL DEFAULT 'not_recorded'
    CHECK (consent_state IN ('not_recorded','granted','withdrawn')),
  consent_epoch INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(consent_epoch) = 'integer' AND consent_epoch >= 0),
  revocation_epoch INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(revocation_epoch) = 'integer' AND revocation_epoch >= 0),
  revision INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(revision) = 'integer' AND revision >= 1),
  updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0)
);

-- Append-only account-scope revocation subjects. subject_ref is a stable,
-- deterministic string derived by the product from the account id and reason:
--   consent:withdrawn:<accountId>, account:revoked:<accountId>, account:deleted:<accountId>
-- The evaluator's `revoked[]` is the sorted set of subject_ref for the account.
CREATE TABLE IF NOT EXISTS shall_account_revocation (
  account_id TEXT NOT NULL REFERENCES shall_account_security_state(account_id) ON DELETE RESTRICT,
  subject_ref TEXT NOT NULL CHECK (length(trim(subject_ref)) > 0),
  revoked_at TEXT NOT NULL CHECK (length(trim(revoked_at)) > 0),
  reason_code TEXT NOT NULL
    CHECK (reason_code IN ('consent_withdrawn','account_revoked','account_deleted')),
  PRIMARY KEY (account_id, subject_ref)
);
CREATE INDEX IF NOT EXISTS idx_shall_account_revocation_account
  ON shall_account_revocation(account_id, revoked_at);

-- Append-only transition audit. The id is an opaque product id; at is the
-- ISO-8601 time supplied by the explicit transition; actor is an authenticated
-- owner id or the server actor label (never a free-text request body field).
CREATE TABLE IF NOT EXISTS shall_account_security_audit (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
  at TEXT NOT NULL CHECK (length(trim(at)) > 0),
  account_id TEXT NOT NULL REFERENCES shall_account_security_state(account_id) ON DELETE RESTRICT,
  actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
  action TEXT NOT NULL
    CHECK (action IN ('consent_granted','consent_withdrawn','account_revoked','account_deleted')),
  consent_epoch_before INTEGER NOT NULL CHECK (typeof(consent_epoch_before) = 'integer' AND consent_epoch_before >= 0),
  consent_epoch_after INTEGER NOT NULL CHECK (typeof(consent_epoch_after) = 'integer' AND consent_epoch_after >= 0),
  revocation_epoch_before INTEGER NOT NULL CHECK (typeof(revocation_epoch_before) = 'integer' AND revocation_epoch_before >= 0),
  revocation_epoch_after INTEGER NOT NULL CHECK (typeof(revocation_epoch_after) = 'integer' AND revocation_epoch_after >= 0),
  revision_before INTEGER NOT NULL CHECK (typeof(revision_before) = 'integer' AND revision_before >= 1),
  revision_after INTEGER NOT NULL CHECK (typeof(revision_after) = 'integer' AND revision_after >= 1),
  detail_digest TEXT NOT NULL CHECK (length(detail_digest) = 64)
);
CREATE INDEX IF NOT EXISTS idx_shall_account_security_audit_account
  ON shall_account_security_audit(account_id, at);

-- State rows are permanent (tombstones forever).
CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_no_delete
BEFORE DELETE ON shall_account_security_state
BEGIN
  SELECT RAISE(ABORT, 'shall_account_security_state rows are permanent');
END;

-- The account id is immutable, epochs may never decrease and the revision must
-- strictly increase on every update.
CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_monotonic
BEFORE UPDATE ON shall_account_security_state
WHEN NEW.account_id <> OLD.account_id
  OR NEW.consent_epoch < OLD.consent_epoch
  OR NEW.revocation_epoch < OLD.revocation_epoch
  OR NEW.revision <= OLD.revision
BEGIN
  SELECT RAISE(ABORT, 'account security epochs/revision must not regress and account_id is immutable');
END;

-- A consent-state change advances consent_epoch by exactly one; without a
-- state change the consent epoch must not move.
CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_consent_epoch
BEFORE UPDATE OF consent_state, consent_epoch ON shall_account_security_state
WHEN (NEW.consent_state <> OLD.consent_state AND NEW.consent_epoch <> OLD.consent_epoch + 1)
  OR (NEW.consent_state = OLD.consent_state AND NEW.consent_epoch <> OLD.consent_epoch)
BEGIN
  SELECT RAISE(ABORT, 'a consent-state transition must advance consent_epoch by exactly one');
END;

-- revoked/deleted lifecycle states are terminal and never return to a
-- non-terminal state (revoked may advance to deleted; deleted is final).
-- Moving into (or between) terminal states advances the revocation epoch by
-- exactly one.
CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_terminal
BEFORE UPDATE OF lifecycle_state ON shall_account_security_state
WHEN (OLD.lifecycle_state = 'deleted' AND NEW.lifecycle_state <> 'deleted')
  OR (OLD.lifecycle_state = 'revoked' AND NEW.lifecycle_state NOT IN ('revoked','deleted'))
BEGIN
  SELECT RAISE(ABORT, 'revoked/deleted account lifecycle state is terminal');
END;

CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_state_terminal_epoch
BEFORE UPDATE OF lifecycle_state ON shall_account_security_state
WHEN NEW.lifecycle_state <> OLD.lifecycle_state
  AND NEW.lifecycle_state IN ('revoked','deleted')
  AND NEW.revocation_epoch <> OLD.revocation_epoch + 1
BEGIN
  SELECT RAISE(ABORT, 'a terminal lifecycle transition must advance revocation_epoch by exactly one');
END;

-- Revocation rows are append-only.
CREATE TRIGGER IF NOT EXISTS trg_shall_account_revocation_no_update
BEFORE UPDATE ON shall_account_revocation
BEGIN
  SELECT RAISE(ABORT, 'shall_account_revocation is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_shall_account_revocation_no_delete
BEFORE DELETE ON shall_account_revocation
BEGIN
  SELECT RAISE(ABORT, 'shall_account_revocation is append-only');
END;

-- Audit rows are append-only.
CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_audit_no_update
BEFORE UPDATE ON shall_account_security_audit
BEGIN
  SELECT RAISE(ABORT, 'shall_account_security_audit is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_shall_account_security_audit_no_delete
BEFORE DELETE ON shall_account_security_audit
BEGIN
  SELECT RAISE(ABORT, 'shall_account_security_audit is append-only');
END;

-- Backfill one security-state row per existing account WITHOUT inventing
-- consent or revocations. Existing lifecycle status is projected read-only
-- (suspended->suspended, disabled->disabled, everything else->active).
INSERT OR IGNORE INTO shall_account_security_state
  (account_id, lifecycle_state, consent_state, consent_epoch, revocation_epoch, revision, updated_at)
SELECT a.id,
       CASE a.status WHEN 'suspended' THEN 'suspended' WHEN 'disabled' THEN 'disabled' ELSE 'active' END,
       'not_recorded', 0, 0, 1, a.updated_at
FROM shall_accounts a;
