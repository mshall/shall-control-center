# V10 R02 — independent validation of the owner-only account security runtime + Settings UI (SW-598/R02/P0)

> **Status:** `INDEPENDENT_VALIDATION` · `FIXTURE_TESTED` · **PASS** — new suite **10/10** incl. 4 real headless-Chromium cases; subject targeted tests re-run green (22 account-security + 3 w592 Chromium); **W590-F1 Steer focus fix independently verified and pre-fix-sensitive** (pre-fix snapshot fails the focus assertion). **Two open, previously documented gaps confirmed:** **W598-F1 (Medium)** — after revoke/delete the same session is gated `403 principal/inactive`, so the advertised `revoked → deleted` capability is unreachable and the post-revoke UI ends in a misleading *Owner-only* blocked state; **W598-F2 (Low)** — the new Account security copy is English-only under the RTL/Arabic shell. **No source edits; evidence-level only — not a release GO, not live qualification.**
>
> **Task:** `SW-598/R02/P0` · **Worker:** `w598-account-security-audit` · **Branch:** `swarm/v10-r02-account-security-runtime-ui-validation`
> **Base:** `941e30e59de4997ddccdbae80998e704b16a8a6b` (`941e30e5`) · **Worktree:** `.worktrees/worker-598-account-security-audit`
> **Timeline:** tree `tree-5b69afa374319480` (assigned task id `SW-598/R02/P0`; no child leaf id was supplied)
> **As of:** 2026-12-23 16:52 +04 (Asia/Dubai) · Node v24.15.0 · macOS 27.0.1 arm64 · Chromium 161.0.8219.4 (Playwright 1.66.1, headless)
> **Subject (read-only):** `560d50dc` merge / `017ad73a` SW-592 slice — `apps/local-runtime/src/app.js` registration, `v7AccountSecurityWiring.js` (SW-585), `v3-client.js` Account security UI + W590-F1 focus fix; SW-562 model `packages/shall-product/src/accountSecurity.js` + `0069_v10_account_security.sql`; w562/w585/w592 docs + tests; prior SW-590 validation finding W590-F1.

---

## 1. Scope — three NEW files, zero source edits

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js` | **NEW** — independent validation: 6 real-HTTP/temp-SQLite cases (always run) + 4 opt-in headless-Chromium cases |
| `docs/implementation/workstreams/v10-r02-account-security-runtime-ui-validation.md` | **NEW** — this audit record |
| `reports/evidence/v10-r02-account-security-runtime-ui-validation-2026-12-23.json` | **NEW** — machine-readable checks, findings, tests, limits |

**Not edited:** `apps/local-runtime/src/app.js`, `v3-client.js`, `v7AccountSecurityWiring.js`, `packages/shall-product/src/accountSecurity.js`, `accountMigration.js`, migration `0069`, every w562/w585/w592/W590 test, doc or evidence, help sources, package manifests. **No merge, rebase, push or worktree change.** No full `npm test`; **no Keychain/SecureStore/credentials test or module was imported or run**. The new suite does not import or reuse any w592 test helper.

Test-only, gitignored `node_modules/@shall/*` symlinks were created inside this worktree (pointing at this worktree's own `packages/*` / `apps/*`) so all `@shall/*` imports resolve to the commit under test, not to the main checkout. Nothing under `node_modules/` is committed.

---

## 2. Independent method

* **Real runtime:** `createApp()` on a fresh temp-file SQLite DB through the full migration chain; real `@hono/node-server`; real central session gate registered by `app.js`; the test calls the public app via `runtime.app.request` (HTTP cases) and a loopback server (Chromium cases).
* **Real synthetic IdP:** `startLoopbackTestIdentityProvider` (loopback only; Google is never contacted) with an owner identity and a second identity linked through the real `AccountMigrationService` owner-proof + identity-link flow (`verifyIdentity` is a synthetic verifier in the test). The second account has its own org/user/workspace rows and a real `not_recorded` security row.
* **Read-only zero-write oracle:** before/after JSON snapshots of **all** rows in `shall_account_security_state`, `shall_account_revocation`, `shall_account_security_audit` and every `workforce_settings` row under `v7.accountSecurity.command.v1:`. Refused/read-only calls must leave this snapshot byte-identical and the audit count unchanged.
* **No request-derived identity:** every transition/spoof probe uses the real session cookie; body/query/header spoof variants are tried against the real gate.
* **Restart:** close the runtime's DB handle and construct a **new** `createApp()` on the same temp DB file (full DB reopen, new runtime instance, same cookie); no in-memory state is carried over.
* **Chromium:** real `/v3` page, real Settings card, real confirmation dialog, real pointer/keyboard events, real `/api/v1/auth/google/start` → loopback IdP → callback session. Only the login click, the non-owner IdP user selection (`test_user=1` appended to the loopback authorize URL) and one deliberate server-response rewrite (to prove the UI does not locally increment epochs) are test instrumentation.
* **Environment isolation:** all `SHALL_*` + `NODE_ENV` are saved and cleared per test; temp dirs, `port: 0` / a reserved ephemeral loopback port; every runtime/browser/provider is closed in `finally`.
* **Keychain-free:** no Keychain/SecureStore/credentials import exists in the new test file.

---

## 3. Verification matrix (all required checks)

| # | Check | Result | Independent evidence |
|---:|---|---|---|
| 1 | **401 signed-out / 403 signed-in non-owner** on `GET status` **and all four POST actions** | **PASS** | Anonymous: all 5 = **401 `auth/not-signed-in`**. Second real account: all 5 = **403 `authz/route-not-wired`**; no `acc_`/account-id in the body; snapshot unchanged. Real auth gate, no public path (static check: zero `account-security` in `authPublicApiPaths`, one `registerV7AccountSecurityRoutes(app, …)` call with `isOwner: authIsInstanceOwner, now: v7NowFn`). |
| 2 | **Owner GET status is read-only; no inferred consent** | **PASS** | Fresh owner: 200, `readOnly:true`, schema/fields match the real `shall_account_security_state` row; `consentState:'not_recorded'`, both epochs 0, revision 1, audit count 0 despite a live signed-in session. Two GETs leave the full ledger snapshot + command records byte-identical. `Cache-Control: no-store`; no token/session name/digest in the body. Wrong method: 405 with `Allow: GET` / `Allow: POST` + `body.allow`. |
| 3 | **Explicit grant/withdraw/revoke/delete only with literal `confirm:true` + observed `expectedRevision`** | **PASS** | 5 non-literal confirm shapes → 409 `confirmation-required`; 6 bad revision shapes → 400 `invalid-input`; 3 bad `commandId` shapes → 400. Duplicate grant and withdraw-without-grant → 409 and zero writes. Sequences: grant rev 1→2 (`consentEpoch 1`), withdraw 2→3 (`2` / `revocationEpoch 1`), re-grant 3→4 (`3`/1), withdraw 4→5 (`4`/2). Direct delete from active `not_recorded` rev 1→2 (`deleted`, `revocationEpoch 1`, subject `account:deleted:<acct>:1`). Revoke from active rev 1→2 (`revoked`, `revocationEpoch 1`, subject `account:revoked:<acct>:1`). |
| 4 | **Actor/account from the verified session only; spoof rejected** | **PASS** | Body extra keys `accountId`, `actor`, `ownerId`, `userId`, `epoch`, `reason`, `lifecycleState`, `action` → 400 `invalid-input` and zero writes. Self-asserted identity headers `x-shall-owner:true` or `x-account-id` → **400 `principal/self-asserted-identity`** and zero writes. Query hints `?accountId=…&actor=…&ownerId=…&userId=…` are ignored: grant succeeds on the **owner** account with audit actor `owner:<ownerUserId>`; the second account stays `not_recorded` rev 1. Every written audit row actor equals `owner:<verified owner user id>`. |
| 5 | **Recent-auth stale session → 403 reauth guidance, no write; fresh re-auth can act** | **PASS** | Age the real `shall_account_sessions.created_at` to 2026-01-01 → owner GET still 200 with `requirements.recentAuthSatisfied:false` and `reauth:{start:'/api/v1/auth/google/start',intent:'reauth'}`; **all four** POSTs → **403 `account-security/recent-auth-required`** with the same `reauth` object; full ledger snapshot + audit count unchanged. Then the real loopback `intent:'reauth'` flow issues a new session; GET shows `recentAuthSatisfied:true`, `reauth:null`; the explicit grant with rev 1 then succeeds (200, granted, `consentEpoch 1`) and writes only then. |
| 6 | **Stale revision → 409, zero writes** | **PASS** | After rev 2, withdraw with `expectedRevision:1` → **409 `account-security/stale-state`**; snapshot unchanged; no command record for that commandId. A retry without a commandId after success is also 409 stale-state and writes nothing. |
| 7 | **`commandId` idempotency + restart + different-action conflict** | **PASS** | Grant with `commandId: w598-idempotent-grant` → 200 `applied:true`; same body replay (now-stale rev 1) → 200 `idempotent:true`, `applied:false`, same `at`, rev stays 2, audit count 1, snapshot unchanged. Same commandId + withdraw → **409 `command-conflict`**, zero writes. **After hard restart** (new runtime, same DB): same cookie still resolves; replay of the original body → 200 idempotent, same `at`, rev 2, audit 1, snapshot unchanged. Then a real withdraw rev 2→3; replay of the old grant returns the **current** view (rev 3 / withdrawn) with `applied:false`; same withdraw commandId against grant → 409 conflict; snapshot unchanged; exactly 2 command records survived the restart. |
| 8 | **Audit/epoch transitions monotonic; terminal states never promote** | **PASS** | DB audit sequence for the 4-step pendulum: `consent_granted, consent_withdrawn, consent_granted, consent_withdrawn`; each `consent_epoch_after == before+1`, revocation epoch never regresses, revision strictly increases; API `audit.entries` newest-first with decreasing `revisionAfter`; every actor is the owner session tag; API count agrees with the DB. Terminal: revoked SQLite `UPDATE` to `active` throws “terminal”, consent change without epoch throws, `DELETE` throws “permanent”; after delete the same UPDATE throws. **Handler-only (no app gate)** state machine: after revoke, grant/withdraw → 409 `account-revoked`, revoke → 409 `conflict`, **delete → 200 deleted** (rev 3, revocationEpoch 2, `account:deleted:<acct>:2`); after delete all four → 409 `account-deleted`. So the service never resurrects; only `revoked → deleted` is allowed. |
| 9 | **Settings UI — owner GET only on open, no polling; explicit dialog, no auto-submit** | **PASS** | Chromium: Settings open → only `GET /account-security/status`, **no POST**; still no extra request after a 2.2 s wait (past the 1.8 s queue poll). Dialog: `role=dialog` inherited, focus starts on `#v3-modal-box`, `aria-describedby=v3-account-security-dialog-desc`; 300 ms wait → still 0 POST. Escape closes and returns focus to `#v3-account-security-grant`, 0 POST. Cancel does the same. Opening the dialog never writes. |
| 10 | **Settings UI — confirmation sends only 3 keys; server epochs, no local arithmetic; focus restore** | **PASS** | Every observed POST body has exactly `['commandId','confirm','expectedRevision']`, `confirm===true`, `expectedRevision` equal to the dialog/rendered revision (1, 2, 3, then stale 4 → 6 → 7; synthetic 42), `commandId` pattern-valid and stable across the stale re-confirm. After success focus is `#v3-account-security-title`. **No-local-epoch proof:** the test rewrote one real grant 200 response to `revision 42 / consentEpoch 99 / revocationEpoch 77`; the UI rendered 42/99/77 verbatim (not local 8/4), and a real *Refresh status* then showed the true server state 8/7/3. |
| 11 | **Settings UI — stale refresh requires a second explicit confirm; reauth guidance** | **PASS** | Real out-of-band withdraw+grant moved rev 4→5→6 while the page still showed rev 4. Confirm → 409; a status GET followed; dialog notice “refreshed to revision 6” and expectedRevision 6; **exactly one POST** (no auto-retry); notice has focus; the second explicit confirm reuses the same commandId with expectedRevision 6 → 200 rev 7 (withdrawn, epochs 6/3). Age the session, attempt Withdraw from the rendered state → 403: dialog closes, guidance shows “Recent sign-in required”, **Re-authenticate with Google** button + **Refresh status**, a status GET follows, revision stays 8, epochs 7/3 unchanged, focus on the status heading. |
| 12 | **Non-owner Settings UI sends zero requests** | **PASS** | Chromium as the real second linked account (own workspace, real loopback IdP): `/api/v1/auth/me` `isInstanceOwner:false`; card shows the `data-account-security-blocked` owner-only note (“not the instance owner … no request was sent”); **0** requests to any `/api/v1/v7/account-security/*` path; no lifecycle/revision elements; no account id/session name in the card. |
| 13 | **W590-F1 — Steer focus after successful confirm; Escape/cancel unchanged** | **PASS** | Chromium: after Steer confirm and queue re-render, `document.activeElement` is a **BUTTON** with `data-queue-steer=<promptId>`; the captured pre-confirm button is **detached** and is not the focused element (so focus is on the rerendered button, not the old detached one). One explicit POST; prompt `version 2` with `[Owner steer guidance] rev 2`. Escape and *Keep without steering* each close with no extra POST and return focus to the Steer button. **Pre-fix `e834ced5` snapshot: the same test FAILS at the focus wait** (pre-fix focus dropped to `<body>`). |

### Chromium request trace (owner Settings flow)

```
GET  /api/v1/v7/account-security/status            (settings open — only read)
(Escape / Cancel dialogs: no POST)
POST /api/v1/v7/account-security/consent/grant     expectedRevision 1 → rev 2
POST /api/v1/v7/account-security/consent/withdraw  expectedRevision 2 → rev 3
POST /api/v1/v7/account-security/consent/grant     expectedRevision 3 → rev 4
POST /api/v1/v7/account-security/consent/withdraw  expectedRevision 4 → 409 stale
GET  /api/v1/v7/account-security/status            stale refresh → rev 6
POST /api/v1/v7/account-security/consent/withdraw  expectedRevision 6 (same commandId) → rev 7
POST /api/v1/v7/account-security/consent/grant     expectedRevision 7 → server rev 8 (test rewrites view to 42/99/77)
GET  /api/v1/v7/account-security/status            real Refresh → rev 8 / epochs 7,3
POST /api/v1/v7/account-security/consent/withdraw  expectedRevision 8 → 403 recent-auth-required
GET  /api/v1/v7/account-security/status            reauth status refresh → rev 8 unchanged
```

No POST carried an `accountId`, actor, ownerId, epoch or reason; all observed POSTs had exactly the three keys above.

---

## 4. Findings (open; nothing was edited by this validation)

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W598-F1** | **Medium** (account lifecycle reachability + misleading UI) | **OPEN — confirmed; previously documented by w592 §2/§6.2 as out of scope** | **The real session gate makes the advertised `revoked → deleted` capability unreachable, and the post-revoke UI offers Delete then falls to a misleading Owner-only blocked state.** After a real HTTP `revoke` 200 (terminal `revoked` rev 2, `capabilities.delete:true`), the **same session** gets `GET status → 403` and **all four POSTs (including `delete` with confirm:true + expectedRevision 2) → 403**; body `{error:'account is not active', code:'principal/inactive'}`; the ledger snapshot is unchanged. A handler-only call (no app gate) shows the service would allow revoke→delete (grants/withdraw refused `account-revoked`, delete 200), so the blocker is the app session gate/`principalForAccount`. Because `principalForAccount`/`createSession` deny terminal accounts, no fresh session can be obtained for a terminal account — so **revoke→delete is not reachable through the product over HTTP**. In Chromium, after revoke the Delete button is still **enabled**; pressing it opens the dialog, Confirm sends the 3-key POST, gets 403, then the UI's follow-up status GET is also 403; the card drops the terminal view and shows **`Owner-only. account is not active Retry`**. **Impact:** the revoke dialog's “only delete remains afterwards” and the delete capability are not fulfilable; an owner who revokes cannot then delete; a post-terminal Refresh replaces the terminal notice with a wrong “Owner-only” banner (the user is the owner; the account is terminal). No data corruption/resurrection (triggers + service refuse promotion). |
| **W598-F2** | **Low** (localization / RTL coverage) | **OPEN — confirmed; previously documented by w592 §3/§6.1** | **The new Account security section is hard-coded English under the RTL/Arabic shell.** The 350-line account-security client block contains **0** `uiText(...)` calls and no localized `data-i18n` hooks (static count); the section says so itself (“Copy in this section is English only”). In Chromium, clicking the shell's `العربية (RTL)` control sets `<html lang="ar" dir="rtl">`, yet the section heading stays **`Account security`**, the body stays English (`Owner-only`, `English only`), and `data-i18n` count is 0. The shared settings shell itself still switches locale; only this new section is untranslated. |

**Observation (not counted as a new finding):** the W590-F1 residual recorded by w592 §6.3 was **measured**: after the immediate post-success focus restore (PASS), waiting 2.3 s across the 1.8 s queue poll returns focus to **`BODY`** again (poll `renderQueueUi()` replaces `#v3-queue-ui` HTML without focus preservation). This is the pre-existing queue poll behavior, out of W590-F1's immediate scope; the fix works as specified for the post-confirm rerender and Escape/cancel. It is recorded as a diagnostic in the test, not a failed assertion.

---

## 5. Tests run (targeted, keychain-free; full `npm test` NOT run)

| Command (from the worktree root unless noted) | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js` (**default**) | **10 tests · 6 pass · 0 fail · 4 skipped** (opt-in Chromium); ~1.5 s |
| `SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 node --test apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js` | **10 pass · 0 fail · 0 skipped** (~11.3 s; Chromium 161.0.8219.4) |
| `cd apps/local-runtime && node --test test/v10-r02-account-security-model.test.js test/v10-r02-account-security-owner-api.test.js test/v10-r02-account-security-runtime.test.js test/v10-r02-account-security-ui.test.js` | **22 pass · 0 fail** (5 w562 model + 8 w585 + 3 w592 runtime + 6 w592 UI) |
| `cd apps/local-runtime && SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 node --test test/v10-r02-account-security-browser-e2e.test.js` | **3 pass · 0 fail** (subject w592 Chromium: grants/stale/reauth, revoke/delete, W590-F1) |
| `cd apps/local-runtime && node --test test/v10-r05-steer-route-ui.test.js test/v10-r05-steer-route-ui-validation.test.js test/v65-settings-ux.test.js test/v7-controls-ui.test.js test/v7-a1-06-workspace-tree-ui.test.js` | **27 tests · 26 pass · 0 fail · 1 skipped** (W590/W594 validation browser opt-in) |
| pre-fix sensitivity: same new test file at `git archive e834ced5` (first parent before the w592 slice; `/tmp` snapshot, node_modules resolver to snapshot packages), `...E2E=1 --test-name-pattern="W590-F1 Chromium"` | **1 test · 0 pass · 1 fail** — fails at the focus `waitForFunction` after a successful Steer confirm (pre-fix focus = `<body>`) |
| `node --check apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js` | OK |
| `git diff --check` | clean |
| `git add` 3 new files → `node scripts/secret-scan.mjs` | **passed: 2211 tracked text files, 0 findings (current tree only)** |

**Test counts include the pre-existing opt-in skip** for the W590 validation browser part; no other test failed. No Keychain/SecureStore/credentials test was run or imported. `node_modules/@shall/*` symlinks mentioned in §1 are gitignored and not committed.

---

## 6. Limitations / not claimed

* **Evidence-level, synthetic only.** Temp-file SQLite, temp dataDir, loopback synthetic IdP, headless Chromium. No real Google/network account, no production data, no model/provider call. Not a release GO and not a live qualification.
* **No full `npm test`** and **no Keychain/SecureStore/credentials test** (explicit stop). Only the targeted files listed above were run.
* **Chromium only** (headless 161.0.8219.4, Playwright 1.66.1); no Firefox/Safari, no mobile/narrow viewport, no real screen-reader or contrast audit. RTL was checked for locale direction + hard-coded English text, not for a full RTL layout pass.
* **"Restart"** means closing the old runtime's DB handle and constructing a new `createApp()` on the same temp DB (full DB reopen, new runtime instance/process-internal); no OS-level process kill/SIGTERM restart was exercised. The idempotency record is in SQLite and survived that reopen. (w585's own test also only reopens a handler against the DB.)
* **Pre-fix sensitivity** was run for W590-F1 only (the slice's bug-fix claim), against `e834ced5` in a `/tmp` `git archive` snapshot. Other account-security tests would simply fail at pre-fix because the slice did not exist there.
* **The two findings are not fixed here.** This validation is read-only; it confirms the terminal-session gate gap and the English-only/RTL gap already noted by w592, and adds the Chromium UI evidence (`Owner-only. account is not active`) and the handler-only proof that `revoked → deleted` is otherwise allowed by the service.
* **Non-owner UI** was exercised on the non-owner's own seeded workspace because the owner workspace is not accessible to that account; the card's owner-only blocked note and zero-request behavior are real. The server-side 401/403 matrix is proven for all five routes over real HTTP.
* **Concurrency/races** (two simultaneous writers, cross-process writer, rate limiting) were not stress-tested; the expectedRevision/idempotency path was exercised sequentially (plus the stale/reconfirm path in the browser).
* **Not tested:** 405 for every method verb, HEAD/OPTIONS, CORS pre-flight, CSRF/Origin head variants beyond the normal same-origin browser flow; API-token mode; real device/paired-credential paths; multi-account owner (out of scope: owner only transition endpoint); audit-limit >20 rollover; long-running queue poll > one cycle after focus (the residual was measured once at 2.3 s).

---

## 7. Reproduction

```bash
cd .worktrees/worker-598-account-security-audit

# independent validation (HTTP always; Chromium opt-in)
node --test apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js
SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 \
  node --test apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js

# subject targeted re-runs (keychain-free)
cd apps/local-runtime
node --test test/v10-r02-account-security-model.test.js test/v10-r02-account-security-owner-api.test.js \
  test/v10-r02-account-security-runtime.test.js test/v10-r02-account-security-ui.test.js
SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 node --test test/v10-r02-account-security-browser-e2e.test.js
```

The own test file must resolve `playwright-core` (root `node_modules` or `SHALL_PLAYWRIGHT_CORE_PATH`). No service, watcher or browser is left running after the run; each test closes its runtime/server/provider/browser and removes its temp dir.
