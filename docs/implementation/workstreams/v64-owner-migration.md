# V6.4 A04 — legacy owner migration: owner-proof HTTP routes + Account & Login panel

**Worker:** w108-owner-migration · **Branch:** `swarm/v64-owner-migration`
**Base:** `cf9db94` · **Worktree:** `.worktrees/worker-108-owner-migration`
**Status:** BUILT + TESTED on the branch (real auth routes + loopback test IdP + temp SQLite file + VM UI). **No real Google claim; not merged, not pushed.**

**Scope files (only these were touched):**

- `apps/local-runtime/src/app.js` — additive migration routes, `owner_link` OAuth intent, verified-identity ticket, default migration verifier + `accountMigrationVerifyIdentity` seam, one migration status route.
- `apps/local-runtime/src/v3-client.js` — Account & Login → **Local owner migration** panel + action wiring + OAuth return auto-open.
- `apps/local-runtime/src/v3-style.css` — additive `.account-migration*` styles.
- `apps/local-runtime/test/v64-owner-migration.test.js` — new, 14 tests (6 HTTP/real-route/loopback-IdP + 8 static/VM UI).
- `docs/implementation/workstreams/v64-owner-migration.md` — this handoff.

`packages/shall-product/src/accountMigration.js` was **not** changed (no bug found); no migration/schema change (0062 is reused as-is); no package index, shell, registry, Swift or other file was edited.

## 1. What was delivered

| Requirement | Delivered |
|---|---|
| Safe owner-proof dry-run preview | `POST /api/v1/auth/migration/preview` → counts/groups/total/fingerprint, eligibility, blockers, warnings, idempotence outcome, verified identity (when present). **Zero writes**, asserted over every table. Works before identity verification (inventory-only, `step:'verify-google'`, no link possible). |
| Explicit link / confirm | `POST /api/v1/auth/migration/link` requires `confirm:true`, same-origin `Origin`, JSON body, valid one-time local-owner proof, and a live verified-Google-identity ticket. Calls existing `AccountMigrationService.linkLegacyOwner` (`prepareLink` + `completeLink`). |
| Google identity claims (no real Google claim) | `POST /api/v1/auth/google/start` now accepts `intent:'owner_link'` (alias `link_owner`). The existing PKCE/state/nonce/signature ID-token verification path is used; its callback then sets **only** a short-lived in-memory verified-identity ticket cookie (never a session). |
| Owner proof | `POST /api/v1/auth/migration/owner-proof` → `AccountMigrationService.issueOwnerProof`; token returned once, only its SHA-256 hash stored; owner-bound, single-use, 10-minute TTL. |
| Idempotence / collision / rollback | Same key+payload replays the same claim (`idempotent:true`, no new rows); pending claim previews as `resume`; collision returns 409 `identity/collision` with no claim; `POST /api/v1/auth/migration/rollback` is explicit (confirm + reason + same-origin + owner session) and revokes all sessions for the owner account without touching legacy data. |
| Never authenticate solely from migration proof | Neither the proof token nor the ticket ever creates/resolves a session. The link response sets no session cookie and returns `signedIn:false`; a normal Google sign-in is still required after linking. Test proves the proof token is rejected as `/me` cookie, session cookie and Bearer. |
| Audit / no secrets | Existing `AccountMigrationService` audit events (`proof_issued`, `claim_prepared`, `link_committed`, `link_rolled_back`). Raw proof token, ticket and client secret never appear in a DB row/audit detail, status/preview response or client state. |
| Status where safe | `GET /api/v1/auth/migration/status` — signed-in instance owner only: linked identities, migration claims/history, pending count, rollback availability, inventory summary, audit event names. Non-owner → 403 `migration/owner-required`; signed out → 401. |
| Settings → Account & Login panel | New **Local owner migration** section in every Account & Login phase (signed-out pre-link, signed-in, local, unavailable). Preview shows counts/warnings/blockers/idempotence; explicit checkbox gates link; result states linked/collision/recovery; rollback modal; signed-out/error fail closed with honest copy. |
| No regression | Existing auth, lock/re-auth, sessions, shares, sidebar, account/settings, emergency and repair routes/tests were not modified. Full suites run below. |

## 2. HTTP contract

All migration responses are `Cache-Control: no-store`. Every migration `POST` requires
`Content-Type: application/json` (otherwise `415 migration/json-required`) and caps the body at
128 KiB (`413 migration/body-too-large`). All POSTs still pass
the existing global host/origin/cross-site fence and self-asserted identity-header rejection.

### 2.1 OAuth verification intent (uses the existing start/callback routes)

`POST /api/v1/auth/google/start` body `{ "returnTo": "/v3", "intent": "owner_link" }`
(also accepted: `link_owner`; `prompt:'select_account'` is sent by the UI):

- Same PKCE S256 + state + nonce + server-bound binding cookie + ID-token verification as any sign-in.
- The callback, on a successful ID-token verification only, sets
  `Set-Cookie: shall_migration_ticket=<opaque>; Path=/api/v1/auth; HttpOnly; SameSite=Strict; Max-Age=600`
  (+`Secure` when configured) and redirects `302 /v3?accountMigration=verified`.
- It does **not** create a session, look up / create an account or write any DB row. No
  `shall_web_session` cookie is emitted.
- Ticket = server-side in-memory `{issuer, subject, verifiedAt, expiresAt}` only; 10-minute TTL;
  expired/missing ticket ≙ no verified identity. A successful normal sign-in clears this cookie.
- The start response adds `intent:'owner_link'`; an invalid attempt uses the existing callback error contract.

### 2.2 `POST /api/v1/auth/migration/preview`

No session cookie required (pre-link flow). Body: `{ idempotencyKey? }` (non-empty string ≤200 chars if present).
Needs Google auth configured (`503 auth/not-configured` otherwise).

- With no verified ticket → `step:'verify-google'`, `eligible:false`, inventory/groups/total/fingerprint,
  warning `identity/verification-required`, `idempotency.outcome:'unknown'` (if a key was passed);
  **cannot link**.
- With a ticket → `reportAssociation()` result: `dryRun:true`, `writes:false`,
  `step` (`ready|already-linked|blocked`), `status`, `eligible`, `alreadyLinked`, `collision`,
  `blockers[]`, `warnings[]`, `verifiedIdentity:{issuer,subject,verifiedAt,method}`,
  `inventory:{counts,groups,total,fingerprint,generatedAt}`, `idempotency:{provided,outcome,claimId,status}`,
  `activeClaimId`, `requirements`.
- `idempotency.outcome`: `new | resume | already-linked | conflict | not-resumable | unknown`.
  Read-only classification by `idempotency_key` and the active claim (same semantics as `prepareLink`);
  a key used for a different payload is `conflict` + warning. `unknown` when no identity is verified.
- Warning codes include: `identity/verification-required`, `identity/already-linked`,
  `identity/collision`, `account/will-be-created`, `migration/claim-pending`,
  `claim/idempotency-conflict`. Blockers are limited to `{code,message}` (no other account id).
- **Zero writes** — verified by full all-table JSON snapshot equality before/after.

### 2.3 `POST /api/v1/auth/migration/owner-proof`

Requires `Origin` == this Host + `application/json` + a live verified-identity ticket
(`409 identity/verification-required` without it); Google auth configured (else 503).

Response `201`:

```json
{ "proof": { "token": "…returned once…", "proofId": "proof_…", "issuedAt": "…", "expiresAt": "…", "ttlMs": 600000 },
  "verifiedIdentity": { "issuer": "https://accounts.google.com", "subject": "…" } }
```

The token is owner-bound, single-use, expiring (`issueOwnerProof` defaults, 10 min) and only its
hash is stored. The client keeps it only in a local variable for the immediate link call.

### 2.4 `POST /api/v1/auth/migration/link`

Body: `{ "confirm": true, "idempotencyKey": "…", "ownerProofToken": "…" }`.

Server gates (in this order): auth configured → same-origin (`migration/origin-required`, 403) →
JSON → `confirm === true` (`migration/confirm-required`, 400) → idempotencyKey 1–200 chars →
ownerProofToken present → live verified ticket (`identity/verification-required`, 409) →
`AccountMigrationService.linkLegacyOwner`.

Claim owner is always `bootstrap.owner.id` (never a request field). Issuer/subject always come from
the ticket; the service's injected verifier re-checks ticket expiry and exact issuer/subject.
Success `200`:

```json
{ "linked": true, "idempotent": false, "identityCreated": true, "claimPrepared": true, "claimResumed": false,
  "claimId": "claim_…", "claim": { "id": "…", "status": "linked", "issuer": "…", "subject": "…", "createdAt": "…", "linkedAt": "…" },
  "identity": { "issuer": "…", "subject": "…", "verifiedAt": "…" },
  "inventory": { "counts": {}, "fingerprint": "…" },
  "signedIn": false, "next": { "action": "sign-in", "start": "/api/v1/auth/google/start" } }
```

No `shall_web_session` / `Set-Cookie` is issued by this route. After it, the normal Google
sign-in callback resolves the newly created `shall_account_identities` row and mints the session.

- Replay with the same key + proof + ticket → `200`, `idempotent:true`, `identityCreated:false`, no new claim/identity/audit row.
- Collision (identity linked to another account) → `409 identity/collision`, no claim/identity write; other owner keeps its identity.
- Service errors map through `{error, code, claimId?, status?, field?, max?}` only (no account ids).
- Errors: `migration/proof-required` 400, `proof/invalid|expired|consumed|owner-mismatch` 403/409,
  `claim/idempotency-conflict` 409, `claim/not-resumable` 409, `identity/verification-failed` 422,
  `identity/subject-mismatch` 422, `account/inactive` 403, `migration/owner-required` 403.

### 2.5 `GET /api/v1/auth/migration/status`

Valid session required (`401 auth/not-signed-in` / session error / locked body like `/me`), then the
account must equal the runtime instance's legacy bootstrap-owner account (`403 migration/owner-required`).

`200`:

```json
{ "signedIn": true, "isInstanceOwner": true, "accountId": "acc_…", "accountStatus": "active",
  "accountExists": true, "configured": true, "linked": true,
  "identities": [{ "issuer": "…", "subject": "…", "verifiedAt": "…", "createdAt": "…" }],
  "pendingClaims": 0,
  "claims": [{ "id": "claim_…", "status": "linked", "issuer": "…", "subject": "…", "idempotencyKey": "…",
               "createdAt": "…", "updatedAt": "…", "linkedAt": "…", "rolledBackAt": null, "rollbackReason": null }],
  "rollbackAvailable": true,
  "inventory": { "counts": {}, "total": 28, "fingerprint": "…" },
  "audit": [{ "at": "…", "event": "link_committed", "claimId": "claim_…" }],
  "generatedAt": "…" }
```

No token, token hash, proof, verification evidence or other account id is returned.

### 2.6 `POST /api/v1/auth/migration/rollback`

Requires an instance-owner **session**, same-origin Origin, JSON, `confirm:true`,
`claimId` and `reason` (1–500 chars). Body: `{ claimId, reason, confirm:true }`.
The claim must belong to the caller's account (else 404). Calls
`AccountMigrationService.rollbackLink({claimId, actorUserId: principal.userId, reason})`.

`200` → `{ rolledBack:true, claimId, status:'rolled_back', removedIdentityId, removedIdentity:{id,issuer,subject},
sessionsRevoked, signedIn:false }`; clears the session cookie because rollback revoked every session for
the account. Legacy data is untouched; audit appends `link_rolled_back`; the old idempotency key then
returns `409 claim/not-resumable`; a fresh Google verification + new key + new proof can relink.

## 3. Security model / CSRF

- **Local owner proof**: one-time, owner-bound, expiring, SHA-256-hash-only via existing service; issuing
  it also requires a currently verified Google identity ticket so the link is always two-factor in time.
- **Verified Google identity**: only a fully verified OAuth callback (PKCE S256, state, browser binding,
  nonce, RS256 signature/JWKS, audience/issuer/expiry, stable `sub`) can mint the in-memory ticket.
  No email or body-supplied claims (`{issuer, subject, verified:true}`) are ever trusted.
- **CSRF / same-origin** for proof/link/rollback: a browser `Origin` header matching this request's
  `Host` is **required** (missing Origin refused), `Sec-Fetch-Site` must be absent/`same-origin`/`none`,
  body must be `application/json`; plus the existing global origin/cross-site/host fence. Existing
  SameSite=Strict session cookie is unchanged. There is no separate CSRF token (the app has none).
- **Never a session**: migration routes never call `createSession`; proof/ticket cookie is not accepted
  by `shall_web_session`, `/me`, `/state/summary` or Bearer auth. Test proves it.
- **Fail closed**: no verifier/ticket, expired ticket, wrong identity, verifier `{verified:false}`,
  missing proof, missing confirm or missing/foreign Origin all leave claim/pending state untouched and
  write no identity. `accountMigrationVerifyIdentity` (`createApp` option) is the server-side test/DI
  seam; its default is the ticket verifier.
- **No secrets**: no raw proof/ticket are stored; responses never include the Google client secret; audit
  detail only carries non-secret metadata. `status` returns audit event names/times, not detail JSON.
- **Header hardening** (already global) still rejects forged owner/role headers on every route.

## 4. Settings → Account & Login panel

`accountSettingsHtml()` now appends `accountMigrationPanelHtml()` in all four phases.

- **Signed-out, auth configured** — “Local owner migration” intro; buttons **Verify Google identity**
  (`start` with `intent:'owner_link'`, `prompt:'select_account'`) and **Preview legacy data (dry run)**
  (POST preview). Preview renders: status badge (Ready to link / Blocked — collision / Already linked /
  Needs Google verification), “Dry run · no writes”, verified identity subject/issuer, records total +
  per-table summary + fingerprint, idempotence outcome, blockers, warnings list. Blocked/collision has
  no confirm control. Ready shows an explicit checkbox with “I explicitly confirm linking the verified
  Google identity <subject> to this local owner account…”; the link button starts **disabled** and the
  `change` handler toggles it. Pressing link: `owner-proof` → `link` with `confirm:true` + same key.
  Success shows “Google identity linked. … Linking does not sign you in” and a normal Sign in with
  Google button; a collision shows “already linked to a different account. Nothing was changed” and
  never a success state. A lost/5xx link response triggers a read-only preview reconcile; if it reports
  already-linked, the panel says so instead of offering a duplicate link.
- **Signed-in owner** — status panel auto-loads on Settings → Account & Login: owner account status,
  linked identities, pending claim count, preserved record total, identity list, migration history with
  status/claim id/subject/timestamps, pending-claim recovery note, rolled-back note, **Roll back link…**
  per linked claim (modal with mandatory reason, consequence text, explicit confirm). Rollback re-resolves
  the account (session was revoked) and lands on the signed-out screen. Non-owner 403 / errors show
  honest text and no rollback control.
- **Local / legacy** — “Google sign-in is not configured on this runtime, so a Google identity cannot be
  verified or linked here yet. The local workspace is unchanged.” No migration call.
- **Account status unavailable / pending** — migration unavailable until the account service answers;
  nothing changed; no migration call (fail closed).
- OAuth return: callback redirects `/v3?accountMigration=verified`; `init()` then opens Account & Login
  (blocked settings screen) which triggers the preview automatically, so the verified identity preview,
  warnings and confirm are immediately visible. No workspace endpoint is called while signed out.
- The panel reuses the existing card/typography/badge/notice styles; CSS additions are additive and
  responsive (`overflow-wrap:anywhere`, stacked facts, wrapped buttons).

## 5. Verification evidence (this worktree, 2026-12-22)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v64-owner-migration.test.js` | **14 tests, 14 pass, 0 fail** (6 HTTP + 8 static/VM UI) |
| `node --test apps/local-runtime/test/v64-account-ui.test.js apps/local-runtime/test/v64-auth-runtime.test.js apps/local-runtime/test/v64-auth-sessions.test.js apps/local-runtime/test/v64-owner-migration.test.js` | **48 tests, 48 pass, 0 fail** |
| `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` | see §6 (full runtime suite) |
| root `npm test` | see §6 (all workspaces) |
| `node --check apps/local-runtime/src/app.js` / `v3-client.js` | pass |

Coverage map of the 14 new tests:

| # | Test | Covers |
|---|---|---|
| 1 | preview zero-write dry run | signed-out preview counts/groups/total/fingerprint equality, warnings, idempotence unknown, all-table snapshot equal before/after, 415 content-type, invalid key, no account/proof/claim rows |
| 2 | full loopback flow | `owner_link` start → loopback IdP → callback 302 `/v3?accountMigration=verified`; ticket cookie HttpOnly/Strict/Path `/api/v1/auth`, **no session cookie**; preview ready no writes; owner-proof 403 missing Origin / 409 no ticket / 201 hash-only; proof never authenticates (me/session cookie/Bearer) and no session row; every link gate (confirm, string confirm, missing Origin, foreign Origin, same-site fetch, no proof, no ticket); link 200, no session cookie, identity on `acc_<owner>`, legacy table snapshot equal, audit events, no raw token/secret in DB; idempotent replay same claim/no new rows/no session; normal Google sign-in then works, clears ticket cookie, `/me` shows identity; status owner signed-in safe (no token/hash/secret), signed-out 401 |
| 3 | pending claim resume | service `prepareLink` (no complete) → preview `outcome:'resume'` + `activeClaimId` + warning, still `writes:false`; new key also resumes active claim; link resumes same claim id, not duplicated |
| 4 | collision / expiry / verifier fail closed | second legacy owner already linked to OTHER_USER (loopback two identities test_user=1): preview blocked/collision, no linkedAccountId leak, zero writes, link 409, other account keeps identity, zero claims for owner; injected-clock ticket valid→expired at 10m+1ms → preview verify-google and link 409; injected verifier `{verified:false}` → 422 `identity/verification-failed`, claim stays pending, no identity |
| 5 | rollback + relink | owner-only (non-owner status 403/rollback 403, anon 401), confirm/reason/Origin gates, unknown claim 404; rollback 200, `sessionsRevoked>=1`, cookie cleared, `/me` 401, identity removed, claim rolled_back, legacy snapshot equal, audit `link_rolled_back`, other account session unaffected; old key 409 `claim/not-resumable`; fresh verification + new key/proof relinks; status shows history `[rolled_back, linked]` |
| 6 | unconfigured runtime | preview 503, proof 503, link 503, status 401, legacy `/state/summary` 200, no identity/claim writes |
| 7 | static UI wiring | all 5 route constants; panel labels; verify/preview/confirm/link/rollback data hooks; `owner_link` intent; explicit-confirm checkbox; 4 phase insertions; CSS classes; confirm:true request body |
| 8 | signed-out/local/error honest | local: not-configured text, no verify button, no migration fetch; error: unavailable text, no fetch; signed-out configured: verify + dry-run preview buttons, no confirm before verified preview, landing does not auto-call preview |
| 9 | preview → confirm → proof → link VM | preview POST + generated `mig-` key; ready markup, counts, warnings, idempotence label, disabled link button until confirm; no confirm → no proof/link call; change handler enables; proof POST `{}` then link POST body `{confirm:true, idempotencyKey, ownerProofToken}`; post-link already-linked preview; result linked; stays `signed_out`, user null, no `/me`; success + “does not sign you in” + sign-in button; raw proof token never in state |
| 10 | collision UI | blocked badge, blockers/warnings, no confirm/link control, verify different account; forced confirm still no proof/link calls; server 409 → error code/text, no success, retry possible same key; idempotent success result |
| 11 | signed-in status + rollback VM | status auto via load; facts/identity/history/pending note/rollback button; modal content; no reason → no call + notice; with reason → `{claimId,reason,confirm:true}` POST then account re-resolve to signed_out, modal closed; 403 non-owner honest text, no rollback control |
| 12 | OAuth return auto-open + fail closed | `/v3?accountMigration=verified` signed-out init → screen settings/settingsOpen, preview fetched, verified subject, confirm visible, no workspace endpoint; preview 503 → previewError shown, no preview, no confirm |
| 13 | lost link response reconcile | link fetch throws → read-only preview refresh reports already-linked → error explains no duplicate link, confirm loop removed, link attempted once, preview called ≥2, still signed out |
| 14 | verify/preview actions | `migration-verify` → `/google/start` body `{returnTo:'/v3', intent:'owner_link', prompt:'select_account'}` + navigation to authorization URL; `migration-preview` re-runs the POST dry run |

## 6. Full-suite evidence

Worktree-local deps were installed with `npm ci --ignore-scripts` so `@shall/*` resolves to this
branch's packages (not the main checkout).

| Command | Result |
|---|---|
| root `npm test` (all workspaces, 2026-12-22) | **1619 tests · 1606 pass · 0 fail · 13 skipped** (aggregated per-workspace summaries), exit 0; `@shall/local-runtime` 724 tests · 713 pass · 0 fail · 11 skipped |
| `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` | **724 tests · 713 pass · 0 fail · 11 skipped** (see flake note below) |
| `node --test apps/local-runtime/test/v64-owner-migration.test.js` | **14 tests, 14 pass, 0 fail** |
| combined `v64-account-ui` + `v64-auth-runtime` + `v64-auth-sessions` + `v64-owner-migration` | **48 tests, 48 pass, 0 fail** |
| `node --check apps/local-runtime/src/app.js` / `v3-client.js` | pass |

**Known pre-existing timing flake (not introduced or hidden here):** two serial local-runtime runs hit
`v65-goals-queue-api.test.js:399` with `60001 !== 60000` (tombstone `expiresAt` computed from a second
`Date.now()` after `deletedAt`). The same flake is already recorded in
`docs/implementation/workstreams/v65-rtl-settings-ui.md`. The test file passes 9/9 standalone (and
three consecutive reruns of that test), the final serial full run and the full root `npm test` run
were green, and no test or product code was changed to mask it.

## 7. Limits / not claimed

- **No live Google sign-in / no real Google claim**: everything is the loopback test IdP with
  `SHALL_TEST_ONLY_IDP=1` plus the existing multi-signal test-mode gate; the default production
  exchange/JWKS verifier is used unchanged (A02 still needs real Google client id/secret/redirect).
- **No real owner-data migration executed**: tests use synthetic temp SQLite; linking only inserts the
  identity and claim/audit rows — it never copies/reassigns/promotes data. No live DB was touched.
- **Tickets are in-memory per process**: a runtime restart drops pending verifications (re-verify with
  Google). Only the ticket is in memory; proofs are DB rows (hash-only) that expire.
- **No separate CSRF token**: same-origin Origin (required), JSON-only body, Sec-Fetch-Site and the
  existing SameSite=Strict cookies are the CSRF boundary (same as the rest of the runtime). Trusted
  origins configured via `SHALL_TRUSTED_ORIGINS` are deliberately NOT accepted for migration writes.
- **Local trust boundary**: obtaining a proof still requires a verified Google identity, but a process
  that already controls this loopback runtime/DB can read the SQLite store directly (pre-existing
  local-first assumption). Nothing here adds remote access.
- **Idempotent replay after the ticket expires**: the service's linked-claim replay requires the same
  proof + identity verification, so replay after ticket expiry needs a fresh Google verification. The
  UI reconciles a lost link response via the read-only preview and shows already-linked; a page reload
  after a committed link is covered by normal sign-in/status, not by replaying the old request.
- **Rollback is link-level** (existing service contract): removes the created identity, revokes sessions,
  records audit; it is not a DB restore. Legacy rows were never modified.
- **No per-resource authorization change here**: this slice only adds the explicit migration routes/UI.
  A05/A09 isolation, invites, lock/reauth/sessions/share/emergency/repair surfaces are untouched.
- **No native/macOS UI test**: the panel is tested by static + DOM-shim VM of the real `v3-client.js`
  and by real auth-route tests; no Playwright/browser screenshot was taken for this slice.
- **Status is only for the signed-in instance owner**; non-owner and signed-out requests get 401/403 and
  no migration data.
- **No rate limiting** beyond the one-time proof TTL/consumption and the existing attempt-store limits.
