# V6.4 A04 owner migration — live browser E2E (w112)

**Status:** BUILT + LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4, Playwright 1.66.1, Node 24.15.0) · **not merged, not pushed**
**Worker:** w112-migration-e2e · **Branch:** `swarm/v64-migration-e2e` · **Base:** `1900fab` (w108 owner migration merged)
**Worktree:** `.worktrees/worker-112-migration-e2e` · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-migration-e2e`
**As of:** 2026-12-22 05:53 (Asia/Dubai)

> **Headline:** an opt-in, real headless-Chromium E2E now drives the merged **Settings → Account & Login → Local owner migration** UI end to end on an isolated temp runtime: signed-out landing → loopback-IdP Google verification ticket → READY dry-run preview → explicit checkbox + Link → still signed out → normal Google sign-in → linked identity + migration status → rollback modal (reason + confirm) → identity removed + session revoked → seeded blocker preview → recover → relink → status history. **No blocking product defect was found and no product file was edited.** Two minor UI copy observations are recorded in the evidence.

## 1. Scope files (new only; nothing existing was modified)

| File | Change |
| --- | --- |
| `apps/local-runtime/test/v64-owner-migration-live-e2e.test.js` | **New**, 1 test, opt-in via `SHALL_V64_MIGRATION_E2E=1` (default: skipped). Real Chromium + real routes + temp SQLite + gated loopback IdP only — no fetch mocks. |
| `reports/evidence/v64-owner-migration-live-e2e-2026-12-22.json` | **New**, written by the passing run (`startedAt` 2026-12-22T01:52:56.373Z, `finishedAt` 2026-12-22T01:53:01.696Z, `ok: true`). Secret-scanned before write. |
| `reports/screenshots/v64-owner-migration-live-e2e-*.png` | **New**, 9 screenshots (landing, needs-verification preview, READY preview, linked-still-signed-out, signed-in status, rollback modal, signed-out after rollback, blocked preview, relinked status history). |
| `docs/implementation/workstreams/v64-migration-e2e.md` | This handoff. |

`apps/local-runtime/src/app.js`, `v3-client.js`, `v3-style.css`, `packages/shall-product/src/accountMigration.js` and all other tests/docs were **not edited** (w111 is active on client code). No merge, push or `main` edit.

## 2. How to run it

```bash
# default: the live test is skipped (1 test, 0 pass, 0 fail, 1 skipped)
node --test apps/local-runtime/test/v64-owner-migration-live-e2e.test.js

# live run (writes evidence JSON + screenshots into the repo paths)
SHALL_V64_MIGRATION_E2E=1 \
SHALL_V64_MIGRATION_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V64_MIGRATION_E2E_EVIDENCE=reports/evidence/v64-owner-migration-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-owner-migration-live-e2e.test.js
```

The test clears `SHALL_*` env for its duration, uses a fresh `mkdtemp` data dir, a temp SQLite file, a reserved loopback port and an ephemeral in-process loopback test IdP (`SHALL_TEST_ONLY_IDP=1` set only around IdP construction). It closes browser/server/IdP/DB, removes the temp dir and restores env in `finally`; evidence is written on failure too.

`playwright-core` is the root dependency (1.66.1, already installed in the worktree via `npm ci --ignore-scripts`); override with `SHALL_PLAYWRIGHT_CORE_PATH` if needed.

## 3. What the passing live browser run proves

All assertions run against the real UI DOM and the real `/api/v1/auth/*` routes; the wire log in the evidence records status, request-body facts and a secret-free response summary for every migration call.

| Stage | Verified in the real browser |
| --- | --- |
| Signed-out landing | `/v3` shows **Sign in to open your workspace**; footer/account button says **Sign in · Not signed in**; the landing has `Account & Login settings`; no `shall_web_session` cookie. |
| Signed-out preview (no ticket) | Clicking Account & Login opens Settings → Account & Login → **Local owner migration**. The preview auto-loads `POST /api/v1/auth/migration/preview` (200, `no-store`) → `step: verify-google`, `eligible:false`, `verifiedIdentity:null`, warning `identity/verification-required`, `blockers:[]`. UI: badge **Needs Google verification**, **Dry run · no writes**, the real total **11** and counts (1 organization · 1 workspace · 1 project · 1 prompt_run · 1 conversation · 1 knowledge record · 5 providers), the warning code; **no checkbox, no link control**. **Whole-DB snapshot is byte-identical before/after** landing + preview; zero account/identity/claim/proof/session/migration-audit rows. |
| Google verification via the loopback IdP | Clicking **Verify Google identity** → `POST /api/v1/auth/google/start` `{returnTo:'/v3', channel:'web', intent:'owner_link', prompt:'select_account'}` (200) → loopback IdP authorize → `GET /api/v1/auth/google/callback` **302 → `/v3?accountMigration=verified`**. The callback sets **only** `shall_migration_ticket` (`HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`, **TTL ≈ 600 s**); **no `shall_web_session` cookie**, **no session row**, **no account/identity/claim/proof/audit row** and the whole DB snapshot is still identical. The return auto-opens Account & Login. `document.cookie` cannot read the HttpOnly ticket. |
| READY preview | Preview re-POSTs with the ticket: `step: ready`, `eligible:true`, `blockers:[]`, warning `account/will-be-created`, `verifiedIdentity.subject = google-sub-w112-owner-migration`, counts/fingerprint identical to the inventory-only preview, idempotency `new`. UI: **Ready to link**, **Dry run · no writes**, verified subject, real total/counts, warning code, **Idempotence: new link (first attempt)**. Checkbox exists **unchecked**; **Link verified Google identity** is **disabled**; no blocker notice. No `/owner-proof` request yet. |
| Explicit confirm gate | Ticking `[data-migration-confirm]` enables the link button; **checking the checkbox alone sends no `/owner-proof` and no `/link` request and leaves the whole-DB snapshot unchanged**. |
| Link (confirmed) | Click **Link verified Google identity** → `POST /api/v1/auth/migration/owner-proof` **201** `{}` → `POST /api/v1/auth/migration/link` **200** body `{confirm:true, idempotencyKey:'mig-…', ownerProofToken:<same one-time token>}`. Response `linked:true, identityCreated:true, claimPrepared:true, idempotent:false, signedIn:false, claim.status:'linked'`. DB: 1 account (owner), **1 identity for the subject**, **1 linked claim**, 1 proof row (hash only — the raw 43-char proof token appears in **no** DB row), sessions **0**. Audit: `proof_issued`, `claim_prepared`, `link_committed`. Legacy tables (`users`, `org_members`, `organizations`, `workspaces`, `projects`, `prompt_runs`, `conversations`, `knowledge_records`) are byte-identical. Still **no session cookie**; ticket remains for the already-linked preview. `GET /api/v1/auth/status` → 200 `signedIn:false`; `/auth/me` → **401**; `/auth/migration/status` → **401**. |
| Already-linked preview | Automatically re-POSTs preview with the same ticket → `step: already-linked`, `alreadyLinked:true`, `eligible:false`, warning `identity/already-linked`, idempotency `already-linked`. UI: success notice **Google identity linked** + claim id + **Linking does not sign you in**; badge **Already linked**; notice **This Google identity is already linked to the local owner account…**; **no checkbox/link button**, one **Sign in with Google** button. |
| Normal Google sign-in (same account) | Clicking the panel's **Sign in with Google** starts a normal sign-in (`{returnTo:'/v3', channel:'web'}`, **no** `intent`), callback 302 → `/v3`, sets `shall_web_session` (`HttpOnly`, `SameSite=Strict`, `Path=/`) and **clears the ticket cookie**. 1 session row. `#v3-account-button` shows **W112 Migration Owner · Google · signed in**. |
| Account & Login status | Gear → Settings → Account & Login. UI: **Linked Google identities 1**, **Pending migration claims 0**, **Records preserved 11**, `linked` identity with subject/issuer, migration history row with the claim id, one **Roll back link…**, **Refresh migration status**. `GET /api/v1/auth/migration/status` **200 no-store**: `signedIn:true, isInstanceOwner:true, linked:true, accountStatus:'active', pendingClaims:0, rollbackAvailable:true`, 1 identity, 1 linked claim, same inventory total 11, audit `[proof_issued, claim_prepared, link_committed]`; no token/proof/secret keys or values. |
| Rollback modal | Clicking **Roll back link…** opens **Roll back Google link** with the consequence text (removes the linked Google identity, revokes **all** sessions including this browser, existing data not deleted/reassigned), a reason input, Cancel and **Roll back link**. Confirming with an **empty reason** shows `Enter a reason to roll back this link.` and sends **no** request; the modal stays open. Filling the reason then confirming sends `{claimId, reason:'w112 live e2e — rollback verification', confirm:true}`. |
| Rollback result | `POST /api/v1/auth/migration/rollback` **200 no-store** → `rolledBack:true, signedIn:false, sessionsRevoked:1, removedIdentity.subject = google-sub-w112-owner-migration, status:'rolled_back'`. DB: identity rows **0**, claim `rolled_back` with the reason, the session row revoked with reason `migration_rollback`, audit gains `link_rolled_back`; account row stays; legacy rows unchanged. Session cookie is cleared; `/auth/me` → **401**; `/auth/status` → `signedIn:false`; `/auth/migration/status` → **401**. UI returns to the signed-out landing; the footer is `Sign in` again; no migration state on the landing. |
| Seeded blocker preview | With the temp-DB owner account set `status='disabled'` (real `account/inactive` blocker; restored afterwards) and after a fresh Google verification: preview `step:'blocked'`, `eligible:false`, `collision:false`, blockers `[{code:'account/inactive', message:'the legacy owner account is not active'}]`. UI: red **Blocked:** notice with that message + **Nothing was changed**, warning code, **no checkbox, no link button**, Verify Google identity + Preview again offered. |
| Recover → relink → status history | Restoring `status='active'` and clicking **Preview again** re-POSTs with the live ticket → `ready` again. Confirming + linking creates a **new** claim (`claimId` differs, new idempotency key): claims 2, identities 1, proofs 2, sessions still 0 (the one existing session row stays revoked). After a second normal Google sign-in: status 200 with identities 1, claims `[rolled_back, linked]` — the old claim keeps the rollback reason, the new claim is linked, pendingClaims 0, rollbackAvailable true, audit `[proof_issued, claim_prepared, link_committed, link_rolled_back, proof_issued, claim_prepared, link_committed]`. UI: history shows both claims (`rolled_back` + new `linked`), only the new linked claim offers **Roll back link…**. |
| Secrets / console | 7 recorded secrets (client secret, both ticket cookies, both one-time proof tokens, both session cookies) are searched at every checkpoint across **DOM text, full document HTML, `document.cookie`, localStorage, sessionStorage and the browser console** — all clean (final scan: 7 secrets, all true). The raw proof token is never stored in the DB, never in state markup; the evidence JSON is scanned for every secret before it is written. Final console accounting: **0 page errors, 0 console errors, 0 HTTP ≥400, 0 failed requests**. |

## 4. Run results (this worktree, 2026-12-22)

| Command | Result |
| --- | --- |
| `SHALL_V64_MIGRATION_E2E=1 … node --test --test-reporter=spec apps/local-runtime/test/v64-owner-migration-live-e2e.test.js` | **1 test · 1 pass · 0 fail** (run 5× green across iterations; final evidence run 5.3 s test time) |
| `node --test apps/local-runtime/test/v64-owner-migration-live-e2e.test.js` (default, no env) | **1 test · 0 pass · 0 fail · 1 skipped** — opt-in gate works |
| `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` | **727 tests · 715 pass · 0 fail · 12 skipped**, exit 0 (includes the new skipped test; 165.6 s) |
| `node --test apps/local-runtime/test/v64-owner-migration.test.js apps/local-runtime/test/v64-account-ui.test.js apps/local-runtime/test/v64-auth-runtime.test.js apps/local-runtime/test/v64-auth-sessions.test.js` | **48 tests · 48 pass · 0 fail** |
| `node --check apps/local-runtime/test/v64-owner-migration-live-e2e.test.js` | pass |

Run facts for the evidence file: Chromium **161.0.8219.4**; runtime port 63790 in the last run; temp SQLite with migration head **0064_v64_resource_shares** (`0062_v64_accounts_identity` present); inventory total **11**; first claim `claim_da8f09cb53b036a2`, relink claim `claim_960d6a004e288b42`, owner account `acc_u_9dacd127c318079f` (all per-run values, non-secret); 5 providers inherited from bootstrap plus 4 seeded legacy rows (project, prompt_run, conversation, knowledge_record) for deterministic counts.

## 5. Defects and observations

**No blocking or functional product defect was found**: the merged w108 routes + Account & Login panel behaved correctly through the full real-browser flow; no product file was edited in this slice.

Two **minor UI copy/state observations** were seen and are recorded in `evidence.observations` (reported to the lead; **not fixed** here because w112's scope is test/evidence/docs and w111 is active on `v3-client.js`):

| Severity | Stage | Observation | Impact |
| --- | --- | --- | --- |
| minor UI copy | Blocked preview (seeded `account/inactive`) | The preview badge reads **“Blocked — collision”** even though the blocker is `account/inactive` and `collision:false` (the `accountMigrationPreviewBadge()` helper maps every `step === 'blocked'` to the collision label). | Label only: the red blocker notice (`Blocked: the legacy owner account is not active. Nothing was changed.`) and the warning code are correct; no confirm/link control is offered; Preview again recovers. The test records the rendered text and asserts only the `Blocked` prefix, so a future copy fix will not break it. |
| minor UI state | Rollback modal | After clicking **Roll back link** with an empty reason, the inline notice `Enter a reason to roll back this link.` remains visible after a reason is typed until the successful rollback closes the modal (visible in screenshot `…-06-rollback-modal.png`). | Cosmetic: the rollback still requires and uses the typed reason (the POST body is asserted). |

No changes were needed to the new test for product behaviour; the only test-side iterations were fixture constraints (project `kind: 'existing'`, `shall_accounts.status: 'disabled'` for the seeded inactive blocker), a temp `SHALL_UPDATE_ROOT` install so opening Settings does not log the expected missing-root 503, and capturing the `/google/start` intent from the request body because the page navigates away before Playwright can read the start response body.

## 6. Limits / not claimed

- Headless Chromium only (1440×900, light theme): no physical display, screen reader, VoiceOver or native WKWebView pass; no mobile-width/dark-theme pass for this slice.
- The IdP is the gated loopback test provider only: no real Google account, client, token or endpoint is contacted; all data lives in a fresh temp SQLite file + temp data dir and never touches owner data. The OAuth token exchange/JWKS path is the existing loopback test seam, not a real Google verification.
- The blocked-preview stage seeds one real blocker (`account/inactive` via `shall_accounts.status='disabled'`) with a direct UPDATE on the temp SQLite row, then restores it to `active` — not a production data change; no other blocker type (identity collision) is exercised in the browser.
- Rollback is link-level (identity removal + all account sessions revoked + claim `rolled_back`); it is not a DB restore and never modifies legacy rows (asserted).
- The verified-identity ticket is in-memory per runtime process with a 10-minute TTL; a restart drops pending verifications and requires Google verification again.
- No rate limiting/expiry-timer browser path, no multi-account collision, no lost-link-response reconcile and no non-owner 403 UI path are re-run here — those remain covered by `v64-owner-migration.test.js` (API + VM).
- Screenshots are post-settle evidence images, not a video of the flow.
