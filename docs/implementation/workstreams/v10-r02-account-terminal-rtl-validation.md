# V10 R02 — independent validation of terminal-account honesty (W598-F1) + Arabic/RTL account-security/Steer (W598-F2) — SW-613

> **Status:** `INDEPENDENT_VALIDATION` · `FIXTURE_TESTED` · **PASS with 3 Low findings** — new suite **8/8** (4 real-HTTP/temp-SQLite + 4 real headless-Chromium); subject targeted tests re-run green (25 account-security + 4 browser E2E + 10 runtime/UI validation + 44 pass/1 skip regression); pre-fix snapshot `f7863895` fails **7 of 8** (the one pass is the additive-field-absence check that must not depend on the fix). **No source edits; evidence-level only — not a release GO, not live qualification.**
>
> **Task:** `SW-613/R02/P0` · **Worker:** `w613-account-terminal-audit` · **Timeline:** tree `tree-5b69afa374319480` (assigned task id `SW-613/R02/P0`; no child leaf id supplied)
> **Branch:** `swarm/v10-r02-account-terminal-rtl-validation` · **Base:** `fc419ba80c48c75f25083ffebbf6efcb23e60c00` (`fc419ba8`)
> **Worktree:** `.worktrees/worker-613-account-terminal-audit`
> **Subject (read-only):** SW-604 fix `46664c53` / merge `fa85734e` (W598-F1/F2) on top of `f7863895`: `apps/local-runtime/src/app.js`, `v7AccountSecurityWiring.js`, `v3-client.js`, `packages/shall-product/src/accountSecurity.js`; w598/w604 docs + tests.
> **As of:** 2026-12-23 17:37 +04 (Asia/Dubai) = 2026-12-23T13:37:41Z · Node v24.15.0 · macOS 27.0.0 arm64 · Chromium 161.0.8219.4 (Playwright 1.66.1, headless)

---

## 1. Scope — three NEW files, zero source edits

| File | Kind |
|---|---|
| `apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js` | **NEW** — independent validation: 4 real-HTTP/temp-SQLite tests (always run) + 4 opt-in headless-Chromium tests |
| `docs/implementation/workstreams/v10-r02-account-terminal-rtl-validation.md` | **NEW** — this audit record |
| `reports/evidence/v10-r02-account-terminal-rtl-validation-2026-12-23.json` | **NEW** — machine-readable checks, findings, tests, limits |

**Not edited:** any source file, any w598/w604 test/doc/evidence, help sources, package manifests, migrations, stylesheets. **No merge, rebase, push, branch/worktree change.** No full `npm test`; **no Keychain/SecureStore/credentials test or module was imported or run.**
Test-only, gitignored `node_modules/@shall/*` symlinks were created inside this worktree pointing at this worktree's own `packages/*` / `apps/*` so all `@shall/*` imports resolve to the commit under test (not the main checkout). Nothing under `node_modules/` is committed. No test helper is reused from w598/w604.

---

## 2. Independent method

* **Real runtime:** `createApp()` on a fresh temp-file SQLite DB through the full migration chain; real Hono app + real central session gate registered by `app.js`; `runtime.app.request` for HTTP cases and a loopback `@hono/node-server` listener for Chromium.
* **Real synthetic IdP:** `startLoopbackTestIdentityProvider` (loopback only; Google never contacted), one owner identity linked through the real `AccountMigrationService` owner-proof flow (`verifyIdentity` is a synthetic test verifier). A real session cookie is obtained by the full `/api/v1/auth/google/start` → loopback authorize → real callback flow.
* **Read-only zero-write oracle:** byte-comparison of **all** rows in `shall_account_security_state`, `shall_account_revocation`, `shall_account_security_audit` and every `workforce_settings` row under `v7.accountSecurity.command.v1:` before/after every refused or read-only call.
* **Terminal refusal is proven server-side:** the same real session cookie is then used against protected routes and `/api/v1/auth/status`; `accountTerminal`/`lifecycleState` are checked to be absent for anonymous, garbage-cookie, and *merely inactive* (non-terminal) accounts.
* **Reopen:** close the runtime DB and build a **new** `createApp()` on the same temp DB file; same cookie; no in-memory state carries over. Then even a raw `UPDATE shall_accounts SET status='active'` cannot resurrect the terminal session; `createSession` refuses the terminal lifecycle.
* **Chromium:** real `/v3`, real Settings → Account security card, real confirmation dialogs, real pointer + keyboard events, real loopback IdP sign-in. Test instrumentation only: the login click, the locale switch click, `page.evaluate` focus/layout measurements, and two non-asserting observations (`/api/v1/auth/me` probe, Ctrl+, terminal Settings probe).
* **Environment isolation:** all `SHALL_*` + `NODE_ENV` are saved/cleared per test; temp dirs; ephemeral loopback port; every runtime/server/provider/browser closed in `finally`.
* **Keychain-free:** the new test file contains no Keychain/SecureStore/credentials import.

---

## 3. Verification matrix (all assigned criteria)

| # | Criterion | Result | Independent evidence |
|---:|---|---|---|
| 1 | Revoked is terminal: transition response advertises **all capabilities false** | **PASS** | Real HTTP `POST revoke` (rev 1→2) → 200 `terminal:true`, state `revoked`, `revocationEpoch:1`, `capabilities {grantConsent:false, withdrawConsent:false, revoke:false, delete:false}`; exact key set + audit `account_revoked`, actor `owner:<userId>`, revoked subject `account:revoked:<account>:1`. |
| 2 | Delete API refused (409) after revoke | **PASS** | Central gate refuses the same session first with 403. At the real account-security HTTP handler (same wiring function without the gate) `delete` → **409 `account-security/account-revoked`**; grant/withdraw also 409 account-revoked, re-revoke 409 conflict. Service-level `deleteAccount(revoked)` throws `ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED`. Zero ledger writes in all cases. Baseline (non-terminal) response had `capabilities.delete:true`. |
| 3 | Subsequent session 403 `principal/inactive` with `accountTerminal`/`lifecycleState` | **PASS** | Same real session cookie after revoke: `GET status` + **all four POSTs** → **403** `{code:'principal/inactive', accountTerminal:true, lifecycleState:'revoked'}` (cache-control no-store, no capabilities in a 403); identical after DB reopen. After direct delete the same checks → 403 with `lifecycleState:'deleted'`. Spoofed body fields (`accountId`, `lifecycleState:'active'`, `actor`, `epoch`) still 403; `x-shall-owner:true` refused globally; snapshot unchanged after every attempt. |
| 4 | `/api/v1/auth/status` honest | **PASS** | Terminal cookie → 200 `{configured:true, testMode:true, signedIn:false, accountTerminal:true, lifecycleState:'revoked'}` (and `'deleted'`); no user/principal/token/subject leaked, `cache-control:no-store`; unchanged after reopen. Anonymous/garbage cookie → `signedIn:false` with **no** `accountTerminal`/`lifecycleState`. Merely inactive (non-terminal `shall_accounts.status='disabled'`, lifecycle active) → 403 without `accountTerminal`/`lifecycleState`, auth/status not terminal; after reactivation the same cookie works again (200) — so the additive fields are genuinely terminal-only. |
| 5 | Owner UI after revoke EN: terminal signed-out landing, disabled sign-in, no action buttons/dead Delete/Owner-only, no further account-security polling, reload keeps terminal | **PASS** | Chromium 1440: dialog `Revoke this account?` (Focus inside modal, `aria-describedby`, Escape restores focus to opener, 0 POST) → `POST revoke` body exactly `{confirm:true, expectedRevision:1, commandId}` → `[data-account-terminal-state="account-revoked"]` with `Account revoked`, “You have been signed out. Sign-in is disabled for this account.”; disabled sign-in 1; **0** `[data-account-security-status|actions|action|blocked]`, no `#v3-settings-account-security`, no dead Delete; only enabled control = Help; no `Owner-only`; **2.3 s wait: request list unchanged (actually 0 API requests at all)**; only GET = the Settings open read; no delete POST. Reload (1440 and 390) keeps `account-revoked` with disabled sign-in. DB state `revoked` rev 2, audit count 1; direct same-session fetch 403 + accountTerminal 403 on delete; zero writes. |
| 6 | Owner UI after delete EN | **PASS** | Chromium: Delete → dialog contains terminal/tombstone consequence → `POST delete` 3-key body rev 1 → `[data-account-terminal-state="account-deleted"]` `Account deleted` + tombstone hint + disabled sign-in; no settings card/actions/Owner-only/dead Delete; only Help enabled; no further account-security request after 2.2 s; reload 390 keeps it; DB `deleted` rev 2, revocationEpoch 1, audit `account_deleted`; direct GET 403 lifecycleState deleted; auth/status honest. |
| 7 | Direct delete from non-terminal still works | **PASS** | Real HTTP from fresh active `not_recorded` rev 1: `POST delete {confirm:true, expectedRevision:1, commandId}` → 200 applied, `deleted`, rev 2, revocationEpoch 1, capabilities all false, audit `account_deleted`, revoked subject `account:deleted:<account>:1`, account row disabled. All post-delete actions 403 terminal; handler all four 409 `account-security/account-deleted`; no writes. Chromium EN + AR direct-delete flows pass (see rows 5/6/9). |
| 8 | Auth not weakened / resurrection impossible | **PASS** | Static: zero `account-security` in `authPublicApiPaths`, exactly one owner-only registration; terminal helper derives from `error.details.accountId` + `shall_account_security_state` only, whitelists revoked/deleted, never reads request input; attached only on 403. Behaviour: anonymous GET status 401; fresh real IdP sign-in after revoke/delete → 403 `account/inactive`, no session cookie, **no new session row**; after reopen same; `createSession` direct throws terminal `account/inactive` even after a raw account-row flip to active; DB triggers refuse `lifecycle_state→active`, consent change without epoch, DELETE of state row; zero ledger writes across all refusals. |
| 9 | Arabic/RTL labels, dialogs, Steer UI, terminal landing; dir=auto guidance; keyboard/focus | **PASS** (with Low finding W613-F2/F3) | Arabic card: `lang=ar`, `dir=rtl`, computed direction rtl, heading `أمان الحساب`, all four Arabic button labels, KPI/epoch/consent labels Arabic, all 88 `accSec*/steer*/accountTerminal*` uiText keys present in `UI_TEXT_AR` (no missing key). Dialog opened by keyboard Enter: Arabic title/desc/confirm/cancel, focus inside modal, **Tab stays trapped 4 presses**, Escape returns focus to opener, 0 POST. Steer (real queued prompt via authenticated API): button `توجيه…` + Arabic aria/title, dialog title/label/buttons Arabic, `#queue-steer-guidance` has **dir="auto"** (user guidance preserved), Escape returns focus to opener; confirm: Arabic queue notice + toast, focus lands on the **new** Steer button (old detached, sameAsOriginal false), exactly 1 steer POST. Arabic revoke dialog (`إبطال هذا الحساب`) → Arabic terminal landing `تم إبطال الحساب` / `تم تسجيل خروجك` / `تسجيل الدخول معطّل`, disabled sign-in, no account actions, no `Owner-only`, no English title/body; reload at 1440 and 390 keeps Arabic terminal. Arabic delete → `تم حذف الحساب` landing + reload 390. |
| 10 | 390 / 1440 layouts | **PASS** | Terminal landing: 1440 `card 568..1148`, `scrollWidth=1440`, fits; 390 `card 12..378`, `scrollWidth=390`, no horizontal overflow, disabled sign-in visible (EN revoke + delete, AR revoke + delete). Arabic account-security card at 1440 fits; at 390 card fits and `sectionOverflow=0`, document overflow 0; enabled/disabled controls unchanged. Layout measured via DOM geometry after real reload at both widths. |
| 11 | Pre-fix sensitivity | **PASS** | `git archive f7863895` (fix base) + this new test file → **8 tests · 1 pass · 7 fail**. Failures: missing terminal helper (static); revoke capabilities.delete still true; after delete 403 lacks `accountTerminal`; Chromium revoke/delete never show terminal landing; Arabic card never switches (heading stays English). The single pass is `SW-613 HTTP additive terminal fields are absent…`, which intentionally only asserts non-terminal absence (does not depend on the fix). |
| 12 | Targeted keychain-free re-runs | **PASS** | Subject account-security tests 25/25; SW-604 browser E2E 4/4; SW-598 runtime/UI validation 10/10 (incl. Chromium); broader regression list 45 tests · 44 pass · 1 opt-in skip · 0 fail. See §5. |

### HTTP request trace (Chromium EN revoke, 1440)

```
GET  /api/v1/v7/account-security/status   (Settings open — only read)
POST /api/v1/v7/account-security/revoke   {confirm:true, expectedRevision:1, commandId} → 200 terminal revoked
(2.3 s: no /api/v1/v7/account-security/* request; no API request at all; no dead Delete POST)
GET  /api/v1/auth/status (page reload)    → 200 signedIn:false, accountTerminal:true, lifecycleState:"revoked"
```

---

## 4. Findings (open; nothing was edited by this validation)

| ID | Severity | Status | Finding |
|---|---|---|---|
| **W613-F1** | **Low** (terminal-honesty edge case, pre-existing route) | **OPEN — observation with browser + HTTP evidence** | **`GET /api/v1/auth/me` with a terminal cookie answers 401 without `accountTerminal` and clears the terminal session cookie, so a later reload loses the terminal landing.** The auth route is exempt from the central gate, calls `resolveSession` itself and on any `AccountMigrationError` returns `401 {error:'not signed in', code:'principal/inactive'}` + `Set-Cookie shall_web_session=; Max-Age=0` (no `accountTerminal`/`lifecycleState`). With the cookie cleared, `/api/v1/auth/status` returns `{configured:true, signedIn:false}` only and the next reload shows the ordinary sign-in landing with an **enabled “Sign in with Google”** button (whose callback then fails 403 `account/inactive`). **Reachability:** the normal client path is safe — `resolveAccount()` reads `/api/v1/auth/status` first and returns `settleAccountTerminal` before `/auth/me`; a real reload and the terminal flow keep the cookie (verified). Only an out-of-flow/parallel `/auth/me` call (e.g. another in-flight call around the revoke) loses the cookie. **Impact:** terminal UI honesty is lost after that edge; no auth weakening/resurrection (sign-in still 403). Fix idea (out of scope): treat terminal errors on `/auth/me` like `auth/status` (include terminal fields, keep the cookie). |
| **W613-F2** | **Low** (localization residual) | **OPEN — confirmed in real Arabic landing** | **The Arabic terminal landing still carries one hard-coded English control: `Help & connection diagnostics`** (enabled `data-auth-action="help"`): residual Latin tokens in the landing are exactly `["Help & connection diagnostics"]` after the Arabic heading/body/hint and disabled `تسجيل الدخول معطّل` are correct. The alternate terminal Settings view reachable by `Ctrl+,` after the terminal landing is also only partly localized: localized terminal title/body + `Connection diagnostics` heading, plus English shell labels (`Settings`, `Account & Login`, `← Back`) and the English `Local owner migration` panel (pre-existing shell/migration copy), with enabled help/retry controls. Not a core acceptance failure: required terminal heading/body/hint and disabled sign-in are Arabic and all 88 new dictionary keys exist. |
| **W613-F3** | **Low** (accessibility / focus) | **OPEN — measured in Chromium** | **After the terminal revoke response, `document.activeElement` is `<body>`** (insideView false, insideModal false) — the new terminal landing does not move focus to its heading/status or announce it (no autofocus/`tabindex=-1` on the heading; no live region). Keyboard users must press Tab to reach anything (first enabled control is Help only; the sign-in control is correctly disabled). The dialog and Steer focus behavior is correct and independently verified (focus inside modal, Tab trapped, Escape returns to opener, Steer success focus lands on the rerendered button). |

**Accepted behavior (not a finding):** the terminal landing has exactly one enabled control — the non-mutating `data-auth-action="help"` button. There are **zero** account-security action buttons, zero dead Delete, zero Owner-only/blocked card.

**Observation (not a finding):** at 1440/390 the terminal card and disabled sign-in fit; no horizontal overflow in EN/AR. Font/contrast/screen-reader and pixel-level RTL visual diff were not audited.

---

## 5. Tests run (targeted, keychain-free; full `npm test` NOT run)

| Command (from worktree root unless noted) | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js` (**default**) | **8 tests · 4 pass · 0 fail · 4 skipped** (opt-in Chromium) ~0.7 s |
| `SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 node --test apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js` | **8 pass · 0 fail · 0 skipped** (~18.0 s; Chromium 161.0.8219.4) |
| `cd apps/local-runtime && node --test test/v10-r02-account-security-model.test.js test/v10-r02-account-security-owner-api.test.js test/v10-r02-account-security-runtime.test.js test/v10-r02-account-security-ui.test.js` | **25 pass · 0 fail** |
| `cd apps/local-runtime && SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 node --test test/v10-r02-account-security-browser-e2e.test.js` | **4 pass · 0 fail** |
| `cd apps/local-runtime && SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 node --test test/v10-r02-account-security-runtime-ui-validation.test.js` | **10 pass · 0 fail** |
| `cd apps/local-runtime && node --test test/v10-r05-steer-route-ui.test.js test/v10-r05-steer-route-ui-validation.test.js test/v64-account-ui.test.js test/v65-settings-ux.test.js test/v7-controls-ui.test.js test/v7-a1-06-workspace-tree-ui.test.js` | **45 tests · 44 pass · 0 fail · 1 opt-in skip** |
| pre-fix sensitivity: this new test file copied into a `/tmp` `git archive f7863895` snapshot with `node_modules/@shall` links to the **snapshot's** packages; `..._E2E=1 node --test ...` | **8 tests · 1 pass · 7 fail** (expected) — see matrix #11 |
| `node --check` on the new test file | OK |
| `git diff --check` | clean |
| `git add` 3 new files → `node scripts/secret-scan.mjs` | **passed: tracked text files scanned, 0 findings (current tree only)** — exact count in evidence JSON |

No Keychain/SecureStore/credentials test was run or imported. `node_modules/@shall` links are gitignored and not committed.

---

## 6. Limitations / not claimed

* **Evidence-level, synthetic only.** Temp-file SQLite, temp dataDir, loopback synthetic IdP, headless Chromium. No real Google/network account, no production data, no model/provider call. **Not a release GO, not a live qualification.**
* **No full `npm test`**, **no Keychain/SecureStore/credentials test** (explicit stop). Only the targeted files listed above were run.
* **Chromium only** (headless 161.0.8219.4, Playwright 1.66.1); no Firefox/Safari; no real screen-reader/contrast audit; widths 1440×900 and 390×844 only (no tablet/orientation matrix); no pixel-level RTL visual diff (direction, localization, bounding-box fit, overflow, focus tested).
* **“409 delete”** after revoke is verified at the real account-security HTTP handler + service (`ACCOUNT_REVOKED`); over a live HTTP request the central session gate answers first with **403 principal/inactive+accountTerminal** (the documented primary contract). No fresh session can reach the handler because `createSession` refuses terminal accounts (verified).
* **“Restart”** = close DB handle + new `createApp()` on the same temp DB (no OS-level process kill/SIGTERM).
* **Concurrency/races** not stress-tested (two simultaneous writers, cross-process, rate limits). W613-F1 names a plausible in-flight `/auth/me` race but did not reproduce it concurrently; its result was proven with a direct browser fetch.
* Out-of-scope: whole-shell Arabic localization (settings shell/migration panel), API-token mode, real device flows, audit rollover, CORS/CSRF beyond normal same-origin flow.
* The two UI observations (W613-F2/F3) and W613-F1 are recorded as diagnostics in the new test (not failing assertions); the suite PASSES the assigned acceptance criteria with 3 Low findings open.

---

## 7. Reproduction

```bash
cd .worktrees/worker-613-account-terminal-audit

# independent validation (HTTP always; Chromium opt-in)
node --test apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js
SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 \
  node --test apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js

# subject targeted re-runs (keychain-free)
cd apps/local-runtime
node --test test/v10-r02-account-security-model.test.js test/v10-r02-account-security-owner-api.test.js \
  test/v10-r02-account-security-runtime.test.js test/v10-r02-account-security-ui.test.js
SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 node --test test/v10-r02-account-security-browser-e2e.test.js
SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 node --test test/v10-r02-account-security-runtime-ui-validation.test.js
```

The new test must resolve `playwright-core` (root `node_modules`, ancestor of the worktree) and the gitignored worktree-local `node_modules/@shall/*` links. No service, watcher or browser is left running after the run; each test closes its runtime/server/provider/browser and removes its temp dir.
