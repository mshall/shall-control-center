# V10 R02 — owner-only account consent / revocation security API (SW-585)

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — **new helper + tests + this contract only; NOT wired into app.js / v3-client yet (w583 owns those), not merged, no R02/C4 qualification claimed.**

**Task:** `SW-585/R02/P0` · **Worker:** `w585-account-security-api`
**Branch:** `swarm/v10-r02-account-security-owner-api` · **Base:** `3073b943`
**Worktree:** `.worktrees/worker-585-account-security-api`
**Timeline:** `tree-5b69afa374319480` · **As of:** 2026-12-23 (Asia/Dubai)

---

## 1. Result in one page

The merged account-security ledger (`0069_v10_account_security`, `accountSecurity.js`)
now has the authenticated **owner-only HTTP surface required to read and explicitly
transition the owner's own account** — with the account/actor derived from the verified
session principal, explicit `confirm:true` + observed state revision + recent-auth
freshness, durable `commandId` idempotency and only sanitized ledger reads.

| Surface | Behaviour |
|---|---|
| `GET /api/v1/v7/account-security/status` | Read-only. Real ledger state (`lifecycleState`, `consentState`, `consentEpoch`, `revocationEpoch`, `revision`, `updatedAt`), `epochs`, `revoked[]` subject refs, `revocations[]`, bounded `audit` summary (count + latest 20 entries, newest first), `capabilities`, `requirements`, `reauth` guidance. Never creates a state row; never infers consent. |
| `POST .../consent/grant` | `grantAccountConsent`; `consent_epoch +1`, audit `consent_granted`. |
| `POST .../consent/withdraw` | `withdrawAccountConsent`; `consent_epoch +1`, `revocation_epoch +1`, adds `consent:withdrawn:<account>:<epoch>`, audit `consent_withdrawn`. |
| `POST .../revoke` | `revokeAccount`; terminal `revoked`, `revocation_epoch +1`, adds `account:revoked:<account>:<epoch>`, audit `account_revoked`, mirrors `shall_accounts.status='disabled'`. |
| `POST .../delete` | `deleteAccount`; terminal `deleted`, `revocation_epoch +1`, adds `account:deleted:<account>:<epoch>`, audit `account_deleted`, mirrors account disabled. Terminal tombstone, **not a data purge**. |
| Auth | Verified session + `isOwner(authContext) === true`; signed-out 401, non-owner 403, wrong method 405 with `Allow`. Actor is always `owner:<principal.userId>`; account always `principal.accountId`. |
| Confirmation | Literal `confirm:true`, `expectedRevision` (current `state.revision`), session `createdAt` within the recent-auth window (5 min default). |
| Idempotency | Optional `commandId`: same action → current view with `idempotent:true`, `applied:false`, zero writes (survives restart); different action → 409 `account-security/command-conflict`. |
| Tests | **NEW 8-test file, 8 pass / 0 fail**, real temp DB + full migrations + real DB-derived owner session context + Hono registration. No full suite, no Keychain/SecureStore/credentials test. |

**Files (only these three new files in this slice):**

| File | Change |
|---|---|
| `apps/local-runtime/src/v7AccountSecurityWiring.js` | **NEW** — framework-free handler `createV7AccountSecurityRouteHandler`, Hono adapter `registerV7AccountSecurityRoutes`, path/method/error/schema constants, allow-listed status view, SAVEPOINT-wrapped transition + commandId records, recent-auth gate. Calls `accountSecurity.js` only; does not reimplement transition rules. |
| `apps/local-runtime/test/v10-r02-account-security-owner-api.test.js` | **NEW** — 8 targeted keychain-free tests over a real temp SQLite store migrated by the real chain. |
| `docs/implementation/workstreams/v10-r02-account-security-owner-api.md` | This contract/handoff. |

**Not touched in this slice:** `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-client.js`
(w583 owns them), `packages/shall-product/src/accountSecurity.js`,
`accountMigration.js`, any migration, package manifests, restore/backup code, UI/help.
`accountSecurity.js` had **no gap** — all four transitions and ledger validation are used
as-is with a required non-empty `actor` and server time.

---

## 2. API contract (exact, sanitized)

All responses: `schema:'shall.v7AccountSecurity.v1'`, `version:1`, `Cache-Control: no-store`.
Errors: `{schema, version, ok:false, error:<fixed message>, code, ...extra}`; raw exception
text, `AccountSecurityError.details`, raw ledger rows/digests, SQL, paths and session tokens
are never forwarded. Success responses are allow-list built (see §2.2).

Paths are exported as `V7_ACCOUNT_SECURITY_PATHS` (prefix `V7_ACCOUNT_SECURITY_PREFIX =
'/api/v1/v7/account-security'`), methods as `V7_ACCOUNT_SECURITY_METHODS`.

### 2.1 Gates, in handler order

1. Unknown operation → 400 `account-security/invalid-input`.
2. Session context: missing → **401 `auth/not-signed-in`**; not `kind:'session'`, missing
   principal/session ids, principal not active, session.accountId mismatch or
   session.revokedAt set → **401 `auth/invalid-context`**. Does not require a fresh session
   for the GET.
3. `isOwner(authContext) === true` (strict; async is awaited; throwing → 500) → otherwise
   **403 `authz/route-not-wired`**. All of the above happen before any DB read/write.
4. Method must match: status GET, all four transitions POST → else **405
   `account-security/method-not-allowed`** with `Allow` header and `body.allow`.
5. POST: JSON object body required (non-object / malformed → 400 `account-security/invalid-body`).
6. Allow-list `{confirm, expectedRevision, commandId}` only; **any other key → 400
   `account-security/invalid-input`** (this rejects spoof fields such as accountId, actor,
   ownerId, userId, epoch, reason). **`confirm !== true` → 409
   `account-security/confirmation-required`** (string `'true'` / 1 refused).
   `expectedRevision` must be a positive safe integer → else 400 invalid-input.
   `commandId` (optional) must match `/^[A-Za-z0-9._:-]{1,128}$/` → else 400 invalid-input.
7. Recent auth: verified session's `createdAt` must be a parseable time not in the future
   with `now - createdAt <= recentAuthWindowMs` → else **403
   `account-security/recent-auth-required`** with `reauth:{start:'/api/v1/auth/google/start', intent:'reauth'}`.
   No DB touch before this.
8. `commandId` replay check; state read (`readAccountSecurityLedger`), `expectedRevision`
   equality (otherwise **409 `account-security/stale-state`**), transition (see §2.4), command
   record write — all in **one SAVEPOINT**.
9. Re-read + validate the ledger, build the sanitized view, 200.

Query strings, headers, path params and any request top-level fields are **never read**;
the only request inputs are `operation`, `method`, `authContext`, JSON `body`.

### 2.2 `GET /api/v1/v7/account-security/status` → 200

```json
{
  "schema": "shall.v7AccountSecurity.v1", "version": 1,
  "operation": "status", "ok": true, "ownerOnly": true, "readOnly": true,
  "actor": { "source": "verified_session", "userId": "u_owner", "accountId": "acc_owner" },
  "accountId": "acc_owner",
  "state": { "lifecycleState": "active", "consentState": "not_recorded",
             "consentEpoch": 0, "revocationEpoch": 0, "revision": 1,
             "updatedAt": "2026-12-23T00:00:00.000Z" },
  "epochs": { "consent": 0, "revocation": 0 },
  "revoked": [],
  "revocations": [ { "subjectRef": "consent:withdrawn:acc_owner:1",
                     "reasonCode": "consent_withdrawn", "revokedAt": "…" } ],
  "audit": { "count": 1, "entries": [ {
      "auditId": "asa_…", "at": "…", "actor": "owner:u_owner", "action": "consent_granted",
      "consentEpochBefore": 0, "consentEpochAfter": 1,
      "revocationEpochBefore": 0, "revocationEpochAfter": 0,
      "revisionBefore": 1, "revisionAfter": 2 } ] },
  "terminal": false,
  "capabilities": { "grantConsent": true, "withdrawConsent": false, "revoke": true, "delete": true },
  "requirements": { "confirm": true, "confirmField": "confirm", "confirmMustBeTrue": true,
                    "expectedRevisionRequired": true,
                    "recentAuthRequired": true, "recentAuthWindowMs": 300000,
                    "recentAuthSatisfied": true,
                    "recentAuthenticatedAt": "…", "recentAuthExpiresAt": "…" },
  "reauth": null,
  "generatedAt": "…"
}
```

* `state`/`epochs`/`revoked`/`revocations` come **only** from validated ledger rows:
  `revoked` is the sorted subject-ref array the evaluator uses; `revocations` carries
  reason/time for display. `audit.entries` is the latest **20** rows, newest first
  (`V7_ACCOUNT_SECURITY_AUDIT_ENTRIES`), with actor/time/action/epoch arithmetic only;
  `audit.count` is the full ledger audit count. `auditId` is the ledger row id. No digest,
  hash, raw row or `detail_digest` is exposed.
* `capabilities` are derived from the current ledger only:
  `grantConsent = !terminal && consentState !== 'granted'`,
  `withdrawConsent = !terminal && consentState === 'granted'`,
  `revoke = lifecycleState !== 'revoked' && !== 'deleted'`, `delete = lifecycleState !== 'deleted'`.
* `requirements` is static (except freshness/auth facts). `reauth` is null when the current
  session is fresh, otherwise `{start:'/api/v1/auth/google/start', intent:'reauth'}`.
* Status is readable with any valid owner session (stale or fresh).
* **Fail closed, no inference:** missing migration/ledger tables → 503
  `account-security/ledger-unavailable`; ledger schema present but no state row for the
  own account → 409 `account-security/state-missing`; ledger fails
  `readAccountSecurityLedger` validation (audit chain, epochs, revocation set) → 409
  `account-security/ledger-invalid`. A missing state row is **never** turned into
  `not_recorded`, and `not_recorded`/epoch 0 are only reported when a real row says so.

### 2.3 `POST` transition request → 200

Body exactly `{ "confirm": true, "expectedRevision": <current state.revision>, "commandId"?: "…" }`
(no other keys). The 200 body is the status view above with these fields overridden:

```
operation: 'grantConsent' | 'withdrawConsent' | 'revoke' | 'delete'
readOnly: false, applied: true|false, idempotent: false|true,
commandId: <string|null>, action: 'consent_granted'|'consent_withdrawn'|'account_revoked'|'account_deleted',
at: <ISO time the ledger transition was recorded (for a replay: original time)>,
state/epochs/revoked/revocations/audit/capabilities/requirements: post-transition ledger view
```

Transition names are the same `accountSecurity.js` calls. Actor is
`owner:<verified principal.userId>`; time is `new Date(now()).toISOString()` from the
server clock (never request-supplied). Audit rows show that actor/time in every entry.

| Operation | Service | Δ epochs | New revocation subject |
|---|---|---|---|
| `grantConsent` | `grantAccountConsent` | consent +1 | — |
| `withdrawConsent` | `withdrawAccountConsent` | consent +1, revocation +1 | `consent:withdrawn:<accountId>:<revocationEpoch>` |
| `revoke` | `revokeAccount` | revocation +1 | `account:revoked:<accountId>:<revocationEpoch>` |
| `delete` | `deleteAccount` | revocation +1 | `account:deleted:<accountId>:<revocationEpoch>` |

Invalid transitions are refused by the service and mapped to fixed 409 codes (§2.6):
duplicate grant, withdraw without granted consent, second revoke, grant/withdraw after
revoke or delete, anything after delete. Terminal states never resurrect (also enforced by
the ledger SQLite triggers). `revoked → deleted` and `active/not_recorded → delete` are
allowed by the service. `delete` sets `lifecycle_state='deleted'` and disables the account
row; it does not remove ledger rows, user content or backups.

### 2.4 `expectedRevision` (state-bound confirmation) and recent auth

* `expectedRevision` must equal the ledger `revision` read inside the transition
  SAVEPOINT before any write. A stale revision → **409 `account-security/stale-state`**
  with nothing written. This is the state-bound confirmation analogue of the repo's
  capture `digest` and restore `previewDigest`; the UI passes the `state.revision` it
  displayed.
* **Recent auth / step-up:** the first-party session row (`shall_account_sessions`) has
  `createdAt` only — there is no persisted step-up marker. The repo's
  `intent:'reauth'` Google flow issues a **new** session row and revokes the old one
  (`reauth-replaced`), so a fresh `createdAt` is the available recent-auth signal. This
  handler requires `now - session.createdAt <= recentAuthWindowMs` (default
  `V7_ACCOUNT_SECURITY_RECENT_AUTH_WINDOW_MS = 5 * 60 * 1000`, matching
  `authIdentity`'s `reAuthWindowMs`), `createdAt` present and not in the future. Missing /
  stale → 403 `account-security/recent-auth-required` + `reauth` guidance
  (`{start:'/api/v1/auth/google/start', intent:'reauth'}`). A fresh sign-in and a step-up
  re-auth both produce a new session; the API does not claim to distinguish them.
  `recentAuthWindowMs` is injectable via handler deps for tests.
* The 2-minute remote-control strong-confirmation ticket is tied to a paired mobile
  credential and is not applicable to an owner-session browser action; no passkey/WebAuthn
  crypto is claimed here.

### 2.5 `commandId` idempotency (durable, same-action only)

* Optional; generated by the client per confirmed action and reused on retry. Stored after
  the ledger transition in the same SAVEPOINT in the existing `workforce_settings` KV:
  key `v7.accountSecurity.command.v1:<accountId>:<commandId>`, JSON
  `{v:1, kind:'v7-account-security-command.v1', accountId, action, commandId,
  expectedRevision, actor, at, revisionAfter, consentEpochAfter, revocationEpochAfter}`
  (no new migration, no secret). It is an API dedupe aid, **not** the authoritative audit.
* A replay of the same action with the same `commandId` (even if its original
  `expectedRevision` is now stale, and after DB reopen/restart) returns 200 with the
  **current** ledger view, `idempotent:true`, `applied:false`, the original `at`, and
  writes nothing (no audit/epoch change). `expectedRevision` and `confirm:true` are still
  required fields of the request and recent-auth is still checked.
* Reusing the same `commandId` for a **different** action → 409
  `account-security/command-conflict` (nothing written). An unreadable record also fails
  closed as command-conflict (use a fresh commandId).
* Without a `commandId`, retrying the same body after success fails `expectedRevision`
  with 409 stale-state — never a second transition.

### 2.6 Stable error codes (`V7_ACCOUNT_SECURITY_ERROR_CODES`)

| HTTP | Code | When |
|---|---|---|
| 401 | `auth/not-signed-in` | no verified session context |
| 401 | `auth/invalid-context` | malformed/mismatched/revoked/inactive context |
| 403 | `authz/route-not-wired` | valid session but `isOwner(ctx) !== true` |
| 403 | `account-security/recent-auth-required` | session older than the recent-auth window (has `reauth` guidance) |
| 405 | `account-security/method-not-allowed` | wrong method (has `Allow`/`allow`) |
| 400 | `account-security/invalid-body` | POST body not a JSON object |
| 400 | `account-security/invalid-input` | unknown operation/field, bad `expectedRevision`/`commandId` |
| 409 | `account-security/confirmation-required` | `confirm !== true` literal |
| 409 | `account-security/stale-state` | `expectedRevision` !== current revision |
| 409 | `account-security/command-conflict` | same commandId for another action / unreadable record |
| 409 | `account-security/state-missing` | ledger tables exist, no persisted row for own account |
| 409 | `account-security/ledger-invalid` | `readAccountSecurityLedger` validation failed |
| 503 | `account-security/ledger-unavailable` | ledger tables absent (migration 0069 not applied) |
| 404 | `account-security/account-not-found` | accountSecurity service reports the owner account missing |
| 409 | `account-security/account-revoked` | transition attempted after terminal revoke |
| 409 | `account-security/account-deleted` | transition attempted after terminal delete |
| 409 | `account-security/conflict` | service refuses the current-state transition (duplicate grant, withdraw not granted, revoke already revoked) |
| 409 | `account-security/transition-refused` | other mapped service refusals |
| 500 | `account-security/internal-error` | unexpected failure (fixed message; no details) |

`state-missing` / `ledger-invalid` / `ledger-unavailable` leave the ledger **unchanged**;
no state is created on GET or on a refused mutation.

### 2.7 Framework-free handler + Hono adapter

```js
// framework-free: returns {status, headers, body}
const handler = createV7AccountSecurityRouteHandler({ db, isOwner, now, recentAuthWindowMs });
const outcome = await handler({
  operation: 'grantConsent',           // 'status' | 'grantConsent' | 'withdrawConsent' | 'revoke' | 'delete'
  method: 'POST',                      // handler enforces GET for status, POST otherwise
  authContext,                         // c.get('authContext') from the app's session gate
  body: { confirm: true, expectedRevision: 2 },
  bodyValid: true,
});

// Hono registration: app.all for all 5 paths (explicit 405 + Allow), JSON body parsed only for POST
registerV7AccountSecurityRoutes(app, { db, isOwner: authIsInstanceOwner, now: v7NowFn });
```

`registerV7AccountSecurityRoutes(app, deps)` requires `app.all`; it returns `{ handler }`.
It reads `c.get('authContext') ?? null`, `c.req.method`, and (POST only) the JSON body.
It never reads `c.req.query`, params or request headers. Responses have
`cache-control: no-store` set as a header.

---

## 3. Exact wiring contract for the next slice (w583 — app.js / v3-client)

**app.js (one import + one registration; no auth-gate allow-list change):**

```js
import { registerV7AccountSecurityRoutes } from './v7AccountSecurityWiring.js';
// ... inside createApp after db/authIsInstanceOwner/v7NowFn exist, alongside the other
// owner-only registrations (e.g. the existing registerV7RestoreRoutes / workspace-tree line):
registerV7AccountSecurityRoutes(app, { db, isOwner: authIsInstanceOwner, now: v7NowFn });
```

* **Central gate:** do **not** add `/api/v1/v7/account-security` to the public paths and do
  not add a special rule to `authGateAuthorizeRequest`. The existing final owner-only
  fallthrough already admits the DB instance owner and returns 403
  `authz/route-not-wired` for signed-in non-owners; signed-out callers get 401 from the
  session gate. The handler re-validates the context and `isOwner` (defense in depth).
* **Do not pass a request-derived actor/account.** `isOwner` is the same predicate the
  restore wiring uses (`authIsInstanceOwner`). `now` is `v7NowFn` (ms clock). Nothing else
  is needed (no live data dir, no passphrase).
* The job per POST is `function (c) => c.get('authContext') ?? null`; do not parse a body
  or actor in app.js, do not wrap in an additional body/actor mapper.
* Register once (a static test in w583 can pin `registerV7AccountSecurityRoutes(app,` count 1).
* `app.js` currently has 16,276 lines pinned by other tests — the import + registration
  change may need the same line-count bookkeeping/blank-line removal the previous wiring
  slices did; do not touch this slice's files.

**v3-client (owner-facing Account Security area; w583):**

1. Read-only on open / explicit refresh: `GET /api/v1/v7/account-security/status` (no
   polling/timer requirement; do not infer or cache a consent state locally). Render
   `state` (`lifecycleState`, `consentState`, both epochs, `revision`, `updatedAt`),
   `revoked`/`revocations`, `audit.entries` (actor/time/action) and the fixed
   `limitations`.
2. Enable buttons only from `capabilities` (`grantConsent`, `withdrawConsent`, `revoke`,
   `delete`). Do **not** offer "grant" when already granted or any transition after
   `terminal:true`; `delete` copy must say terminal tombstone, not data erasure.
3. Every mutation opens an **explicit confirmation dialog** describing the exact action and
   consequence; only its confirm button sends `POST <path>` with
   `{ "confirm": true, "expectedRevision": <the rendered state.revision>, "commandId": <a
   client-generated id reused for retries of this one action> }`. Do not send accountId,
   actor, ownerId, epoch, state or reason (they are rejected 400).
4. On 200 replace the whole view from the response (`applied` / `idempotent` flags;
   `state.revision`/epochs/audit are authoritative — never increment locally).
5. Error handling: 409 `account-security/stale-state` → refresh status and show the new
   state, require a new confirmation; 409 confirmation/conflict/terminal codes → show the
   fixed message and refresh; 403 `account-security/recent-auth-required` → explain that
   fresh sign-in is required and point to the repo's re-auth flow via the supplied
   `reauth` object (`/api/v1/auth/google/start`, `intent:'reauth'`); 403
   `authz/route-not-wired` → not-owner; 401 → signed out; 503 ledger-unavailable → show
   blocked state and no transition buttons. Never retry a mutation automatically after a
   refusal; only reuse `commandId` after an unknown transport outcome (same body).
6. For a network-uncertain retry, reuse the same `commandId`; a 200 with
   `idempotent:true` means the earlier apply succeeded. A retry without commandId will be
   refused as stale-state (safe).
7. Entry labels/paths use the literals from §2 (v3-client is a plain browser script): the
   five paths under `/api/v1/v7/account-security`.

---

## 4. Tests and verification

**Command (targeted, keychain-free):**

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-r02-account-security-owner-api.test.js
```

**Result:** `tests 8 · pass 8 · fail 0 · cancelled 0 · skipped 0` (≈0.9 s), Node v24.15.0.

The test file opens a **real temp SQLite file** with `openStore` + full `migrate(db)`
(real 0069 ledger, triggers, `shall_accounts`, `workforce_settings`), seeds synthetic
owner/other accounts and calls the real `accountSecurity.js` ledger reads. Coverage:

1. status on the real ledger → `not_recorded`, 0 epochs, revision 1, no audit, zero writes,
   no token/path/row/digest leakage; `requirements`/`reauth` shape.
2. fail-closed `state-missing` (no state row created), `ledger-unavailable` (tables
   dropped), `ledger-invalid` (tampered state epoch; internal chain problem not exposed).
3. 401 (all invalid context shapes), 403 non-owner, 405 + Allow/allow both directions;
   body spoof fields rejected 400; query/header spoofs ignored (owner's own account stays
   the scope and no `acc_other`/`other-user` echoes); Hono registration 401/403/200/405
   and malformed/non-object JSON → 400.
4. grant → withdraw → re-grant → withdraw: exact consent/revocation epoch progression,
   append-only revoked subjects, audit actor `owner:u_owner`, server time, bounded audit
   entries newest first; duplicate grant / withdraw-before-grant refused.
5. confirm literal (missing/string/number), expectedRevision shape/staleness, recent-auth
   stale/missing/invalid/future + boundary accepted, unknown field and bad commandId 400;
   durable `commandId` replay across DB reopen (`idempotent:true`, `applied:false`, no audit
   change), same commandId other action conflict, no-commandId retry stale-state.
6. revoke then delete: lifecycle terminal, revocation epoch/subjects, `shall_accounts.status`
   disabled, all post-terminal transitions 409 account-revoked/account-deleted, state row
   retained, ledger validates; direct delete from `not_recorded` works.
7. **real DB-derived first-party session context**: insert a `shall_account_sessions` row,
   `AccountMigrationService.resolveSession(token)` → `{kind:'session', principal, session}`
   with `session.createdAt`; status shows fresh and grant records `owner:<userId>`; raw
   token never echoed.
8. static contract: exact paths/methods, 20-entry audit bound, helper has no `console.`,
   `fetch(`, timers, child_process, `eval`/`new Function`, `process.exit` or node http;
   helper writes only `workforce_settings` (inserts), not `shall_account_security_*`
   directly; factory validation TypeErrors.

`git diff --check` and `node --check` on the helper + test: clean.

**Secret scan (see §5 evidence):** no secret-looking literals, private keys, API keys,
passwords or tokens in the new source/test/doc; only fixed public path strings and the
`owner:<userId>` / session-token-free contract. The test's sentinel tokens are synthetic
and asserted never echoed.

**Not run (explicit keychain stop):** full `npm test`, any Keychain/SecureStore/credentials
test, any packaged-app/Chromium/app.js live route test. No network, no production data.

---

## 5. Limits / not claimed

* **Not wired yet.** No `app.js` registration and no `v3-client` UI in this slice — the
  HTTP surface is reachable only through the exported handler/Hono registration (or w583's
  wiring). No live route evidence, no UI evidence, no independent acceptance, no R02/C4
  qualification.
* **Own account only.** The route cannot read or transition another account and does not
  accept `accountId` from the request. Multi-account admin is out of scope.
* **`delete` is a terminal security tombstone**, not erasure: `accountSecurity.deleteAccount`
  sets `lifecycle_state='deleted'`, advances the revocation epoch, appends the deleted
  subject and disables `shall_accounts.status`; user content, ledger history and backups
  are not removed. No restore/un-delete/resurrection path exists.
* **Recent auth = session.createdAt.** The first-party session store has no per-session
  `lastReauthAt`, so the API uses the repo's available fresh-session signal (the reauth
  flow issues a fresh `shall_account_sessions` row and revokes the old one). It cannot
  distinguish a normal sign-in from a step-up reauth; the 5-minute default window is
  injectable. A long-lived owner session must re-authenticate to mutate.
* **Idempotency record** lives in the existing `workforce_settings` KV under the
  `v7.accountSecurity.command.v1:` prefix (survives restart, is not a new audit or
  migration); the authoritative audit remains the append-only
  `shall_account_security_audit` table. A malformed/foreign record fails closed as
  command-conflict.
* **Concurrency:** the read + transition + command record are one SQLite SAVEPOINT on the
  single runtime connection; `expectedRevision` rejects lost-update/stale confirmations.
  No cross-process writer test or rate limiting is added.
* **Seals/digests:** `accountSecurity.js` ledger integrity is an unkeyed SHA-256
  consistency check, not a signature or host authentication (see w562 doc). This API
  forwards no digest fields.
* **No new migration, no accountSecurity/accountMigration/source edits**; migration
  count/head stays 68/`0069_v10_account_security`. `expectedRevision`/recent-auth/commandId
  are API wiring requirements only.
