# V6.4 §5 — normalized Shall accounts, external identities, first-party sessions and legacy-owner migration

**Status:** BUILT · FIXTURE_TESTED (temp SQLite file + real migrations; no HTTP/UI wiring in this workstream)
**Branch:** `swarm/v64-account-migration` · **Base:** `f5e00a6` (f5e00a6b53414635339c65227c1dd26561e19acb) · **As of:** 2026-12-21 (Asia/Dubai)
**Migration:** `0062_v64_accounts_identity` (next free after 0061; owned prefix `v64_accounts_identity`)

**Scope files (NEW only):**
- `packages/shall-store/migrations/0062_v64_accounts_identity.sql`
- `packages/shall-product/src/accountMigration.js`
- `packages/shall-product/test/accountMigration.test.js`
- `docs/implementation/workstreams/v64-account-migration.md`

No existing file was edited: no `app.js`, `v3-client.js`, `src/index.js`, existing tests/migrations/docs.
Nothing was merged or pushed.

## 1. What this adds

| Requirement | Delivered |
|---|---|
| Normalized Shall accounts/users | `shall_accounts` (one account per legacy `users.id`; deterministic `acc_<user id>`; `user_id UNIQUE`) |
| External identities unique `(issuer, subject)` | `shall_account_identities` with table `UNIQUE (issuer, subject)` and `verified_at`; email is absent by design |
| Memberships / roles | `shall_account_memberships` (account↔organization, status) + `shall_account_membership_roles` (multi-role) |
| First-party sessions: hash-only, idle/absolute expiry, revocation | `shall_account_sessions`: `token_hash UNIQUE`, `idle_expires_at`, `absolute_expires_at` (`CHECK idle <= absolute`), `revoked_at`, `revoked_reason`, `idle_ttl_ms` |
| Recoverable migration audit / claim marker | `shall_account_migration_claims` (pending/linked/rolled_back/aborted + idempotency key + inventory snapshot) and append-only `shall_account_migration_audit` (UPDATE/DELETE triggers) |
| Local-owner proof token | `shall_account_owner_proofs` — one-time, owner-bound, expiring, SHA-256 hash only |
| Preserve bootstrap owner id/data/relationships | No legacy row is updated/deleted. Existing `users`/`org_members` rows are projected into deterministic accounts/memberships/roles at migration time; `user_id` still points at the original `users.id` |

### 1.1 Schema notes (`0062_v64_accounts_identity.sql`)

- All statements are `CREATE ... IF NOT EXISTS` / `INSERT OR IGNORE`: re-running the raw file on an
  already-migrated database is a no-op; `migrate()` records `0062_v64_accounts_identity` once.
- Backfill selects the ORIGINAL `users.id`, timestamps, status and every `org_members` row
  (joined through the user's own tenant). `users.status` maps to account status
  `active|suspended|disabled`; `org_members.org_role` maps to membership roles.
- No identities, sessions, proofs, claims or audit rows are created by the migration itself.
- `shall_account_identities UNIQUE (issuer, subject)` is strict. `rollbackLink` removes the identity
  row it created (audit keeps the removed identity id/issuer/subject) so a clean relink is possible;
  an identity belonging to another account can never be taken over.
- `uq_shall_account_claims_active` is a partial unique index on
  `(legacy_user_id, issuer, subject) WHERE status IN ('pending','linked')` — one active claim per
  owner+identity, while rolled-back history is preserved.
- `shall_account_migration_audit` is append-only via `BEFORE UPDATE` / `BEFORE DELETE` triggers.
- `shall_account_owner_proofs` stores only `token_hash`; no raw session/proof token is stored
  anywhere (`accountMigration.test.js` scans stored rows/audit for the raw values).

### 1.2 Inventory keys (`inventoryLegacyOwner`)

Flat `counts` plus `groups` (`tenancy`, `project`, `user`), a stable SHA-256 `fingerprint` and
`total`. Counts are derived from the real tables, read-only:

- tenancy: `organizations`, `workspaces`, `projects`
- project-scoped (joined projects→workspaces→organizations by the owner's `tenant_id`):
  `repositories`, `work_items`, `prompt_runs`, `conversations`, `attachments`,
  `knowledge_records`, `objectives`, `game_projects`
- user-scoped by `users.id`: `devices`, `providers`, `permission_grants`, `pairing_tokens`,
  `audit_events`, `sessions`, `invites` (`created_by`), `memory_entries` (`created_by`)

The synthetic fixture in the tests gives the legacy owner: 2 organizations, 3 workspaces,
4 projects, 2 repositories, 2 work_items, 2 prompt_runs, and 1 each of the other project tables;
total **28**. A second tenant's owner has its own counts; the suspended owner and non-owner
member are rejected with `migration/owner-required` (403).

## 2. Public API (`packages/shall-product/src/accountMigration.js`)

Import directly (no `src/index.js` change in this workstream):

```js
import { AccountMigrationService, AccountMigrationError } from '@shall/shall-product/src/accountMigration.js';
// or a relative path to packages/shall-product/src/accountMigration.js
```

### 2.1 Exports

| Export | Meaning |
|---|---|
| `ACCOUNT_MIGRATION_TABLES` | The 8 table names created by 0062 |
| `DEFAULT_OWNER_PROOF_TTL_MS` (10m), `MAX_OWNER_PROOF_TTL_MS` (24h) | Local-owner proof lifetime bounds |
| `DEFAULT_SESSION_IDLE_TTL_MS` (30m), `DEFAULT_SESSION_ABSOLUTE_TTL_MS` (12h), `MAX_SESSION_ABSOLUTE_TTL_MS` (30d) | Session TTL defaults/bounds |
| `AccountMigrationError` | `{ name, code, message, status, details }` |
| `accountIdForUser(userId)` | Deterministic `acc_<legacy user id>` |
| `hashAccountToken(token)` | SHA-256 hex digest used for sessions/proofs |
| `normalizeIssuer(value)`, `normalizeSubject(value)` | Validation/normalization; issuer rejects whitespace, subject is opaque (no lowercasing/email folding) |
| `SELF_ASSERTED_IDENTITY_HEADERS`, `isSelfAssertedIdentityHeader(name)`, `assertNoSelfAssertedIdentityHeaders(headers)`, `bearerTokenFromHeaders(headers)` | Header hardening helpers |

### 2.2 `new AccountMigrationService(db, { now?, verifyIdentity? })`

- `db`: a `@shall/shall-store` handle (temp/real SQLite). `now`: injectable clock returning `Date`.
- `verifyIdentity(confirmation, { issuer, subject })`: **required for `completeLink`**; may be sync or
  async. Must return (or resolve to) `{ verified: true, issuer, subject, verifiedAt?, method? }` for
  the EXACT claim issuer/subject. Without it, completed links fail closed (`identity/verification-unavailable`, 503).
  In production this must be a real verifier (OIDC/JWT signature, issuer, audience, nonce, expiry, etc.);
  the service never accepts body fields such as `{ issuer, subject, verified: true }` as verification.
  A verifier result indicating only an email (no matching subject) fails.

| Method | Behaviour |
|---|---|
| `inventoryLegacyOwner({ ownerUserId })` | Read-only legacy owner inventory counts/fingerprint (above). Active `org_owner` + org membership required. |
| `reportAssociation({ ownerUserId, issuer, subject })` | **Dry-run** association report: `{dryRun:true, writes:false, status:'ready'|'already-linked'|'blocked', eligible, blockers[], collision, alreadyLinked, identity, inventory, requirements}`. Zero writes; a linked-to-another-account identity yields blocker `identity/collision` (linkedAccountId). |
| `issueOwnerProof({ ownerUserId, ttlMs? })` | Returns `{proofId, token, issuedAt, expiresAt}` ONCE. Only hash persisted. Token is owner-bound, single-use, expiring. |
| `prepareLink({ ownerUserId, issuer, subject, idempotencyKey })` | Creates/resumes a `pending` claim marker transactionally; returns claim view + `{created, resumed}`. Same key+payload or same owner+identity returns the SAME claim. Key reused with different payload → `claim/idempotency-conflict` (409). Rolled-back claim → `claim/not-resumable` (409). Collision → `identity/collision` (409) with no claim created. |
| `completeLink({ claimId, proofToken, confirmation })` | Async. Verifies proof + verified identity, then in ONE transaction inserts the identity (if absent), marks claim `linked`, consumes the proof, writes `link_committed` audit. Replays return the same result (`idempotent:true`) with no new rows/proof consumption. Any failure rolls back the whole transaction; the pending claim + unused proof can be retried. |
| `linkLegacyOwner({ ownerUserId, issuer, subject, idempotencyKey, proofToken, confirmation })` | Async convenience = `prepareLink` + `completeLink`; adds `{claimPrepared, claimResumed}`. |
| `rollbackLink({ claimId, actorUserId, reason })` | Active legacy owner only. Removes only the identity created by this claim, revokes all first-party sessions for the account, marks the claim `rolled_back`, appends `link_rolled_back`. Legacy data/account/roles untouched. Old idempotency key cannot be reused; a new claim (new key, new proof) can relink. |
| `getClaim`, `listClaims({ownerUserId?, accountId?, status?})`, `listAuditEvents({claimId?, accountId?})` | Read-only views (`listAuditEvents` returns `{id, at, event, claimId, actorUserId, accountId, detail}`). |
| `recoveryReport({ ownerUserId })` | Read-only recovery snapshot: inventory, account, identities, memberships, all claims (including pending), `pendingClaims` count, audit events. |
| `ensureAccountForUser(userId)` | Idempotently creates the deterministic account + normalized memberships/roles for users created after migration (e.g. `IdentityService.bootstrapOwner`). Never changes `users`/`org_members`. |
| `createSession({ accountId, idleTtlMs?, absoluteTtlMs? })` / `createSessionForUser({ userId, ... })` | Mint opaque token (32 random bytes base64url), store only SHA-256 hash. Returns token once. Requires active account/user. Idle defaults to min(30m, absolute). |
| `resolveSession(token)` | Throws 401 `session/invalid|revoked|expired-idle|expired-absolute`; on success slides `idle_expires_at = min(now+idle_ttl, absolute_expires_at)`, updates `last_seen_at`, returns `{session, principal}`. |
| `principalForSessionToken(token)` | Principal from a resolved session. |
| `revokeSession({sessionId, reason?})`, `revokeSessionByToken({token, reason?})`, `revokeAllSessions({accountId, reason?})` | Explicit revocation (idempotent per session; reason recorded). |
| `principalForAccount(accountId)` | DB-derived, user-scoped principal: `{accountId, userId, tenantId, displayName, email, platformRole, status, memberships:[{id,organizationId,status,roles}], roles, isOwner}`. Email is display-only. |
| `authenticateRequest({ headers })` | Rejects ANY self-asserted identity/owner/role header (400 `principal/self-asserted-identity`), then requires `Authorization: Bearer <session token>` (401 `session/missing|invalid|…`) and returns `{principal, session}`. Accepts Node header objects, WHATWG `Headers`, and `[name,value]` pairs. `x-shall-token` is never consulted as a credential. |
| `workspacesForPrincipal(principal)` | Workspaces only through the principal's own active memberships and active account. |
| `assertProjectAccess(principal, projectId)` | Returns the project only through the principal's own active membership; otherwise 404 `principal/project-not-found`. |
| `principalHasRole(principal, role)` | Fresh check of the principal's own normalized active membership roles. |

### 2.3 State machine / idempotency rules

- Claim states: `pending` → `linked` → `rolled_back`. `aborted` is reserved by schema.
- A second `prepareLink` with the same `idempotencyKey` returns the same claim while `pending`/`linked`.
  A different key for the same already-active owner+issuer+subject also returns that same claim
  (the identity is the uniqueness key; the first stored idempotency key remains on the claim).
- `completeLink` on a `linked` claim verifies the same proof hash + confirmation and returns the same
  result without writes. On a `pending` claim it does the atomic mutation; failure leaves the claim
  pending, proof unused, and no identity/audit rows.
- `prepareLink` before `completeLink` is the recovery marker: a crash between them leaves a visible
  pending claim (`recoveryReport().pendingClaims`, `listClaims({status:'pending'})`), and a rerun
  resumes the same claim id.
- `rollbackLink` requires the claim to be `linked`; a `pending` claim → `claim/not-linked` (409).
  After rollback a fresh claim for the same (owner, issuer, subject) is allowed.
- No data is copied or reassigned: linking/rollback only touch `shall_account_identities`,
  `shall_account_owner_proofs`, `shall_account_migration_*` (and sessions on rollback revocation).
  Tests take a full legacy-table snapshot before/after link/rollback and assert deep equality.

### 2.4 Header hardening (self-asserted owner/role rejection)

Rejected (case-insensitive) regardless of value, even with a valid Bearer session and on localhost:
`x-shall-owner-id`, `x-shall-role(s)`, `x-shall-user-id`, `x-shall-account-id`, `x-shall-tenant-id`,
`x-shall-permissions`, `x-shall-principal`, `x-shall-email`, `x-shall-groups`, `x-user-id`, `x-user-role(s)`,
`x-owner-id`, `x-role(s)`, `x-account-id`, `x-tenant-id`, `x-user-email`, `x-principal`, `x-identity`,
`x-forwarded-user/email/groups/preferred-username`, `x-auth-request-*`, `x-authenticated-*`,
`remote-user`, `x-remote-user`, `x-ms-client-principal*`, `x-amzn-oidc-*`, `x-goog-authenticated-*`,
`x-webauth-*`, plus arbitrary `x-shall-*owner*` / `-role*` / `-user*` suffixed names.
Safe headers (`authorization`, `content-type`, `x-request-id`, `x-forwarded-for`, `x-user-agent`,
`x-shall-token`) are not misclassified. Roles always come from the DB rows, never from headers.

## 3. Evidence (this worktree, 2026-12-21)

- `node --test packages/shall-product/test/accountMigration.test.js` → **12/12 pass** (temp SQLite files
  in `os.tmpdir()`, real migrations 0001–0062, fixture inserts only existing legacy tables).
- The tests cover: fresh DB apply + raw SQL re-run idempotence; upgrade from a 0061 DB with full
  legacy snapshot equality + account/membership/role backfill; post-migration `IdentityService.bootstrapOwner`
  preservation + lazy account; inventory counts/dry-run zero writes; verifier fail-closed, body
  self-assertion rejection, email-only rejection, issuer/subject mismatch; no first-login admin;
  proof owner-bound/expiry/one-time/hash-only; transactional rollback on forced mid-transaction
  audit failure + retry; idempotent replay; interrupted pending claim resume; collision (both prepare
  and race at complete) with cross-account isolation; rollback + append-only audit + relink;
  hash-only sessions, sliding idle, absolute cap, revocation; scoped principal/workspace/project
  helpers; 21 forged identity headers rejected (incl. WHATWG Headers/pair arrays/case variants).
- Full workspace suite (`npm test` in this worktree, 2026-12-21): **973 tests, 964 pass, 8 fail, 1 skipped**
  (includes the 12 new passing tests). All 8 failures are the pre-existing hard-coded migration
  count/list assertions listed in §3.1 — backup ×3, knowledge governance ×1, product health ×1,
  store ×1, local-runtime `app.test.js` ×1, local-runtime `v5-health-api.test.js` ×1. No other failure.
- `node --test packages/shall-product/test/*.test.js` → 257/258, only `health.test.js:26` fails.

### 3.1 Integration actions for the lead (existing files, NOT touched here)

Adding `0062_v64_accounts_identity` makes these existing assertions stale; all are in six test files
outside this workstream's write scope. The lead confirmed it will update them after merge:

| File | Lines | Change |
|---|---|---|
| `packages/shall-store/test/store.test.js` | 8 | Append `'0062_v64_accounts_identity'` to expected `ran1` |
| `packages/shall-backup/test/backup.test.js` | 27, 31, 94 | `61` → `62`; append version to exact list |
| `packages/shall-knowledge/test/governance.test.js` | 100 | Append `'0062_v64_accounts_identity'` to expected `ran` |
| `packages/shall-product/test/health.test.js` | 26 | `r.facts.migrations, 61` → `62` |
| `apps/local-runtime/test/v5-health-api.test.js` | 21 | `result.body.facts.migrations, 61` → `62` |
| `apps/local-runtime/test/app.test.js` | 47 | Append `'0062_v64_accounts_identity'` to readiness migration list |

Also update any migration-count docs/README snapshots that state 61 migrations. If desired, add
`export * from './accountMigration.js';` to `packages/shall-product/src/index.js` (not edited here).

## 4. Limits / not done (honest)

- No HTTP routes, middleware wiring, UI/v3-client, login flow, OIDC client, cookie handling or
  session cleanup job — only the pure/migration service + schema + integration tests. `app.js`
  still authenticates its bootstrap owner as before; this module is ready for a later wiring worker.
- `verifyIdentity` is an injected callback. No production identity-provider verifier ships here;
  the service fails closed without one. It does not fetch JWKS/verify signatures itself.
- No email-based linking anywhere (intentional). Email in `users`/principal is display data only.
- Roles are bootstrapped from legacy `org_members` at migration and lazily on `ensureAccountForUser`;
  live changes to `org_members` after an account exists need a future sync/role-management API.
- Rollback is link-level, not a full DB restore: it removes the created external identity, revokes
  sessions and records audit; legacy rows were never changed, so there is nothing else to restore.
- No rejected-attempt audit rows (avoid turning a failure into a write); only committed events
  (`proof_issued`, `claim_prepared`, `link_committed`, `link_rolled_back`) are audited.
- No rate limiting/abuse controls, no multi-provider login UI, no identity unlinking beyond
  `rollbackLink`; `aborted` claim state is reserved but unused.
- Tests use a deterministic synthetic verifier + injected clock; no real IdP was contacted.
