# V7.1 SW-614 — Help v1.4.3 live embeds, Account security hooks + W613 terminal lows

> **Status:** BUILT · FIXTURE_TESTED (targeted keychain-free help/account lane + fresh headless Chromium H08 rerun) · **HELP UNREVIEWED · coverage RED.** Help source v1.4.3 is **544,947 B / `aab487ec…`**, semantic `5c014b49…`, **29 articles / 18 critical / 150 EN + 150 AR sections / 58 examples / 62 interactive entries / 72 errorCodes**; `reviewed:false`, all `verifiedAt`/`verifiedBaseline` null, 18 critical pending / **0/18 independent**, benchmark unreviewed, coverage gate **RED**. No review, no GO.
>
> **Task:** SW-614 / H01-H08 / R02 P1/P0 · **Branch:** `swarm/v7-help-v143-live-embeds-terminal-lows` · **Worktree:** `.worktrees/worker-614-help-live-embeds` · **Base:** `3d6c355d`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · headless Chromium 161.0.8219.4
> **Evidence:** `reports/evidence/v7-help-s614-live-embeds-terminal-lows-2026-12-23.json`

## 1. What changed

### 1.1 v3-client embedded contextual help is synced to pure v1.4.3
- **`HELP_CONTEXTUAL` is now generated from all 62 pure-registry helpIds** (`packages/shall-product/src/contextualHelp.js`), slug + anchor + tier + EN/AR title + plainAnswer verbatim. It was 38 of 45 entries at an old registry slice.
- **`HELP_EXTRA_ENTRIES` was pruned from 126 to 114 entries**: the 12 pure-registry ids previously duplicated there (workspace.* ×5, rich.response* ×5, chat.steer, chat.steer.disabled) now live only in `HELP_CONTEXTUAL`. The 2 legacy extras (`approvals.action-required`, `schedules.executor`) and all client-only extras remain.
- **rich.response*** (5 ids) carry the **live wiring** wording: `rich.css` and the delegated `createRichController` load with the response; Table/Original, copy, expand, Copy Markdown / Export `.md` work and the view is remembered under `shall.rich.views.v1`. No `pending`, `inert` or `not loaded by the app yet` wording in EN or AR.
- **Account security** (7 ids) are embedded: `settings.account-security`, `.grant-consent`, `.withdraw-consent`, `.revoke`, `.delete`, `.recent-auth`, `.terminal`, all anchored to the v1.4.3 `account-security` article.
- All 62 embedded entries are byte-identical (per field) to `answerContextualHelp({ helpId, locale })` for EN and AR.

### 1.2 Account security DOM `?` hooks / triggers (existing helpIds)
- Appended **17 expanded hook specs** (11 `trigger:true`), all using the existing v1.4.3 helpIds: card heading trigger, 4 action buttons (`grantConsent`, `withdrawConsent`, `revoke`, `delete`) + their triggers, refresh (data-only), recent-auth line/Re-authenticate (trigger), terminal notice (data-only), dialog confirm buttons (+ triggers) and dialog cancel buttons (data-only, action-specific).
- Added `data-account-security-confirm-action` / `data-account-security-cancel-action` to the dialog markup and added synchronous `syncHelpHooks()` calls after the account-security card/dialog repaint (same pattern as V7 Controls).
- **`aria-describedby="v3-account-security-actions-help"` is preserved** on all four action buttons; the `?` is a sibling `<button type="button" class="help-q">` outside inputs/labels. The card/section itself is never marked with `data-help-id` (no ancestor hook masking).
- `withdrawConsent` is honestly disabled in the fresh fixture (consent not granted) so its dialog is not reachable there; the action button is counted + hooked, and its 4 dialog specs exist for when consent is granted.

### 1.3 W613-F1 — `/api/v1/auth/me` terminal-cookie path
- **Server (`apps/local-runtime/src/app.js`):** the auth route's `AccountMigrationError` catch now derives the terminal state with the existing `accountSecurityTerminalForError(error)` helper (failed session's account id + persisted `shall_account_security_state` row only — never request input). A terminal session gets **401 `{ error:'not signed in', code:error.code, accountTerminal:true, lifecycleState:'revoked'|'deleted' }`** and the dead `shall_web_session` cookie is **NOT cleared**, exactly like `/api/v1/auth/status`. Non-terminal invalid/expired sessions still clear the cookie as before; locked sessions keep their existing 401 locked body; anonymous/garbage cookies get plain 401 without terminal fields.
- **Client (`apps/local-runtime/src/v3-client.js`):** `resolveAccount()` now checks `me.data.accountTerminal === true` before the generic 401/403 branch and calls `settleAccountTerminal(me.data.lifecycleState)` — the honest revoked/deleted landing, not the generic session-expired sign-in card.
- No auth weakening: no `account-security` public path was added; no principal/session is returned for a terminal cookie; the central gate still 403s the same session; no new session can be created for a terminal account.

### 1.4 W613-F2 — Arabic terminal Help label
- Added `UI_TEXT_AR.authHelpDiagnostics = 'المساعدة وتشخيصات الاتصال'` and used `uiText('authHelpDiagnostics', 'Help & connection diagnostics')` on the auth-landing help controls (terminal, error and signed-in landing).
- The W613 Chromium rerun now reports **`AR terminal landing residual Latin tokens: []`** (was `["Help & connection diagnostics"]`).

### 1.5 W613-F3 — terminal landing focus / announce
- The terminal lifecycle message is wrapped in `<div role="alert" aria-live="assertive" aria-atomic="true" data-account-terminal-announce="1">`; the card has `role="region" aria-labelledby="v3-account-terminal-title" aria-describedby="v3-account-terminal-copy"`.
- The terminal heading is `<h2 id="v3-account-terminal-title" tabindex="-1">`.
- `focusAccountTerminalLanding(viewEl)` runs after `renderAuthLandingHtml` for terminal states. It focuses the heading from `<body>`/outside the view after the in-place terminal response **and** after a terminal-cookie reload, but never steals focus from an active interaction already inside the view.
- W613 focus observation changed from `<body>` to `H2#v3-account-terminal-title` (insideView true).

### 1.6 H08 inventory refresh (real keychain-free Chromium)
- Re-ran `v10-h08-help-ui-inventory.test.js` at `3d6c355d` with the final `v3-client.js` (no screenshots written; synthetic temp SQLite/dataDir; loopback IdP only; no confirm of any consequential dialog).
- The harness now also enumerates the owner **Settings → Account security** card (it is not a settings-nav destination, so the earlier nav-keyed loop missed it) and its **enabled** confirmation dialogs (grant consent, revoke, delete; withdraw is disabled fresh and skipped). Every dialog was cancelled via Escape; DB state unchanged.
- **New counts: 995 controls / 957 hooked / 38 missing / 96.18% RED · 78 surfaces (77 with controls) · 128 `?` triggers · 443 `data-help-id` DOM elements · 18 aria-describedby controls / 0 → help · 177 consequential / 20 disabled.**
- New surfaces: `settings:account-security` **11/11 hooked**; `dialog:account-security-grant-consent`, `-revoke`, `-delete` **3/3 hooked each** = 20 new hooked controls / 9 new triggers.
- The same **38** controls remain missing (same by-surface table: sidebar 2, shell:header 3, settings:nav 4, settings:account 1, settings:experience-mode 3, settings:appearance 10, settings:themes 9, settings:v7-controls 1, settings:canonical-index 3, settings:canonical-registry 1, dialog:account-menu 1). Gate is still **RED**, `ok:false`.
- **Static hook table: 18 original / 15 original ids; 324 expanded specs / 324 unique selectors / 95 triggers / 140 distinct helpIds** (was 307 / 307 / 84 / 133).
- `reviewed:false`, 18 critical / 0 independent / benchmark unreviewed / coverage RED are retained; no review state was changed.

## 2. Identity, hashes, counts

| Measure | Before (base 3d6c355d) | After |
|---|---:|---:|
| v3-client.js sha256 | `8def27d6…` (2,738,418 B) | **`1d7632fd2ae442b314ad513f5bc905cda553b84746f90964cc16ecb229fe6d53`** (2,754,921 B) |
| app.js sha256 | — | **`4aa56885b82d037a95a74b84209a944c89b5ec6cee5e81a9c6929dd230142d52`** (1,003,465 B) |
| H08 inventory sha256 | `c02980a5…` (882,376 B) | **`0b872b78ace860cbbbd0181549d03e5ce3fd01f44368cf4a4a7521497b2b2efc`** (908,484 B) |
| H08 controls / hooked / missing | 975 / 937 / 38 | **995 / 957 / 38** |
| H08 coverage | 96.10% RED | **96.18% RED** |
| H08 surfaces / `?` triggers / `data-help-id` DOM | 74 / 119 / 430 | **78 / 128 / 443** |
| H08 expanded specs / selectors / triggers / helpIds | 307 / 307 / 84 / 133 | **324 / 324 / 95 / 140** |
| Help source | v1.4.3 `aab487ec…` 544,947 B | unchanged |
| Embedded HELP_CONTEXTUAL / HELP_EXTRA_ENTRIES | 38 / 126 | **62 / 114** |
| review state | reviewed:false / 18 critical / 0 independent / RED | **unchanged** |

Validation evidence (`reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json`) now pins the current actual bytes (v3-client / H08 inventory / H08 inventory doc), recomputed counts/static table, and a new `pinRefreshW614` block; every earlier pin block stays frozen history.

## 3. Verification (targeted + keychain-free; NO full `npm test`, NO Keychain/SecureStore/credentials tests)

| Run | Result |
|---|---|
| `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **2 tests · 2 pass** (~51 s) — fresh live Chromium at final source; 995/957/38, 128 `?`, 443 DOM hooks |
| `node --test apps/local-runtime/test/*help*.test.js apps/local-runtime/test/v7-help*.test.js packages/shall-product/test/help*.test.js packages/shall-product/test/contextualHelp*.test.js` | **261 tests · 248 pass · 0 fail · 13 skipped** (opt-in live tests skipped) |
| `node --test apps/local-runtime/test/v7-help-s614-live-embeds-terminal-lows.test.js` | **4 tests · 3 pass · 1 opt-in skip** |
| `SHALL_V7_HELP_S614_E2E=1 node --test apps/local-runtime/test/v7-help-s614-live-embeds-terminal-lows.test.js` | **4 pass · 0 fail** — Arabic revoke terminal landing: heading focus, role=alert, Arabic label, `/auth/me` cookie kept, reload keeps terminal |
| `SHALL_V10_R02_ACCOUNT_TERMINAL_RTL_VALIDATION_E2E=1 node --test apps/local-runtime/test/v10-r02-account-terminal-rtl-validation.test.js` | **8 pass · 0 fail** (W613 rerun: EN/AR terminal flows unchanged and now pass the focus/label/`/auth/me` observations; AR residual Latin tokens `[]`) |
| `node --test apps/local-runtime/test/v10-r02-account-security-model.test.js …-owner-api …-runtime …-ui` | **25 pass · 0 fail** |
| `SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 node --test apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js` | **4 pass · 0 fail** |
| `SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 node --test apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js` | **10 pass · 0 fail** |
| `node --test apps/local-runtime/test/v10-h05-accessibility-audit.test.js apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js apps/local-runtime/test/v10-p108-project-health-ui-validation.test.js` | **6 tests · 3 pass · 3 opt-in skip · 0 fail** |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 expected — RED**; structural blockers 0 / coverage failures 18; reviewed:false / 0/18 independent (see evidence JSON) |
| `node scripts/secret-scan.mjs` | see evidence JSON (tracked text files scanned, 0 findings) |
| `git diff --check` | clean |

## 4. Files

| File | What |
|---|---|
| `apps/local-runtime/src/v3-client.js` | HELP_CONTEXTUAL sync (62), extra prune (114), account-security hooks + dialog attrs + sync, W613 client `/auth/me` terminal branch, Arabic label, focus/announce, H08-visible DOM unchanged otherwise |
| `apps/local-runtime/src/app.js` | W613-F1: `/api/v1/auth/me` terminal catch keeps cookie + returns server-derived accountTerminal/lifecycleState |
| `apps/local-runtime/test/v7-help-s614-live-embeds-terminal-lows.test.js` | NEW — static embed parity + 2 real HTTP terminal-cookie tests + opt-in Arabic Chromium focus/label/`/auth/me`/reload test |
| `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | harness: enumerate Account security card + enabled dialogs; metadata/limit SW-614 |
| `apps/local-runtime/test/*help*.test.js`, `v10-h05-accessibility-audit.test.js`, `v7-help-*.test.js` | current count/hash/table pins updated to 995/957/38, 96.18%, 128, 324/95/140; account-security now embedded/wired; historical pin blocks untouched |
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | fresh live H08 inventory (995/957/38, 78 surfaces, 128 `?`, 18 aria-describedby, 443 DOM) |
| `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` | re-pinned inputs/counts/static table; `pinRefreshW614` block; history retained |
| `reports/evidence/v7-help-s614-live-embeds-terminal-lows-2026-12-23.json` | NEW — this slice's fixes/tests/evidence |
| `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | current-snapshot addendum (995/957/38 / 324/95/140); old w494 sections labelled historical |
| `docs/implementation/workstreams/v7-help-h08-inventory-validation.md` | SW-614 pin-refresh note |

## 5. Honest limits / not claimed
1. **18 critical articles remain pending independent review; 0/18 independent; benchmark unreviewed; coverage RED; no GO.** No `reviewed:true`, no verifiedAt, no human attestation.
2. H08 is still a fresh-fixture, headless Chromium 1440×900 light snapshot of a synthetic owner; no mobile/dark/screen-reader pass in this refresh, and it still has **38 missing hooks** (RED). It is not full H04/H08 coverage.
3. The withdraw-consent dialog is not in the H08 snapshot because the fresh action is honestly disabled (consent not recorded). Its specs exist and the disabled control is counted/hooked; enabling consent would mutate the fixture, which the read-only inventory does not do.
4. W613-F1 was verified with a direct `/auth/me` call in Chromium and real HTTP (revoked + deleted), plus a real reload. A concurrent in-flight `/auth/me` race was not stress-tested.
5. Existing `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js` was already red at base on an unrelated recorded byte-length pin (`v10-r05-additional-fault-evidence` 69544 vs 66617) and its live H08 cross-check still expects 975; it is a ledger-owner file outside this help scope and was **not edited** here — the ledger owner must reconcile its live H08 expectation.
6. No full `npm test`; no Keychain/SecureStore/credentials test; no real Google/network/provider call; no production data.
