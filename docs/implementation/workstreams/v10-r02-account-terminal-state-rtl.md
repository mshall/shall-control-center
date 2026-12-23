# V10 R02 — terminal-session honesty (W598-F1) + Arabic/RTL localization (W598-F2) — SW-604

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — **W598-F1 Medium and W598-F2 Low fixed on this branch; NOT merged, NOT a release GO, no live qualification claimed.**
>
> **Task:** `SW-604/R02/P0/W598-F1-F2` · **Worker:** `w604-account-terminal-rtl`
> **Branch:** `swarm/v10-r02-account-terminal-state-rtl` · **Base:** `f7863895` (`f786389521d58961a44e0d11f0a5ff0300698f0e`)
> **Worktree:** `.worktrees/worker-604-account-terminal-rtl`
> **Timeline:** tree `tree-5b69afa374319480` (assigned task ID `SW-604/R02/P0/W598-F1-F2`; no child leaf id was supplied)
> **As of:** 2026-12-23 17:30 +04 (Asia/Dubai) · Node v24.15.0 · macOS arm64 · Chromium 161.0.8219.4 (Playwright 1.66.1, headless)

---

## 1. Result in one page

| Finding | Prior state (w592 / w598) | SW-604 fix |
|---|---|---|
| **W598-F1 (Medium)** — terminal-session gap | After `revoke` 200 the terminal view advertised `capabilities.delete:true`; the same session was then refused `403 principal/inactive` on every route; pressing the still-enabled Delete sent a 403 and the UI fell to a misleading **`Owner-only. account is not active`** blocked state with a dead button. `revoked → deleted` existed only for an ungated handler. | `revoked` is now **fully terminal** in the service (no `revoked → deleted`), the terminal response advertises **all capabilities false**, the terminal same-session refusal carries server-derived `accountTerminal:true` + `lifecycleState`, `/api/v1/auth/status` reports the same for a terminal cookie, and the browser **signs out into a localized terminal landing** (`Account revoked/deleted`, “You have been signed out. Sign-in is disabled for this account.”) with the Google sign-in button disabled and **no action buttons / dead Delete / Owner-only error / post-terminal polling**. Deleting directly from a non-terminal state is retained. |
| **W598-F2 (Low)** — English-only under RTL/Arabic shell | Account security card was hard-coded English (0 `uiText` calls); Steer button/dialog/notices were English too. | Account security card + all four action dialogs + notices/errors and the Steer queue button/dialog/notices/queue notice/toasts now go through the existing `uiText()` / `UI_TEXT_AR` contract in **both locales**. Lifecycle/consent enum *display* values are Arabic-aware while all `data-*` values stay machine-stable. User-authored guidance keeps `dir="auto"`; existing CSS is already logical/token-only and needed no change. |

**Zero auth weakening:** no public path was added, no session is resurrected, `createSession` still refuses terminal accounts, the central `principalForAccount` still refuses terminal accounts (403), and `confirm:true` + observed `expectedRevision` + recent-auth remain mandatory for every transition.

---

## 2. Server / API semantics for a terminal session (consistent contract)

1. **Terminal transition response (HTTP 200).** `POST /api/v1/v7/account-security/revoke` or `/delete` returns the real post-transition view with `terminal:true`, `state.lifecycleState` `'revoked'`/`'deleted'`, and **every capability false**:
   `capabilities: { grantConsent:false, withdrawConsent:false, revoke:false, delete:false }`.
2. **`revoked` is final in the service.** `deleteAccount` now refuses a `revoked` lifecycle with `ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED` → HTTP `409 account-security/account-revoked`. Deletion is available **directly from a non-terminal state** (e.g. active/not_recorded) with the same literal `confirm:true`, observed `expectedRevision`, recent-auth and optional `commandId` — the direct delete path is retained and tested. `deleted` remains final (`account-security/account-deleted`).
3. **Same-session post-terminal request.** The central gate still refuses with `403 { error:'account is not active', code:'principal/inactive', accountTerminal:true, lifecycleState:'revoked'|'deleted' }`. The two additive fields are derived **server-side from the failed `resolveSession` account id** and the `shall_account_security_state` row, never from request input; they are absent for non-terminal inactives and do not authorize anything.
4. **`GET /api/v1/auth/status` with a terminal session cookie** returns `200 { configured, testMode, signedIn:false, accountTerminal:true, lifecycleState:'revoked'|'deleted' }`. A reload therefore keeps the honest terminal landing. Ordinary signed-out/legacy/locked responses are unchanged.
5. **No fresh session for a terminal account:** `createSession` still refuses (`account/inactive`); `principalForAccount` still refuses (`principal/inactive`). No promotion/resurrection is possible (SQLite triggers + service + tests).
6. **`V7_ACCOUNT_SECURITY_LIMITATIONS`** and the wiring header comment now document this: capabilities describe what this HTTP surface can still do; a terminal state ends the session gate and advertises no follow-up action.

## 3. Client behavior (v3-client.js)

* **Terminal response → signed-out terminal landing.** In `confirmAccountSecurityAction`, a `terminal:true` server view clears `settingsAccountSecurityUi` (`status`, `dialog`, notices; bumps `requestSeq`), closes the shared modal and calls `finishSignedOut({ reason:'account-revoked'|'account-deleted' })`. `resetWorkspaceMemory()` clears workspace content and the queue timer, so there is no further queue poll; no further account-security request is sent. `renderAuthLandingHtml()` renders `[data-account-terminal-state="account-revoked"|"account-deleted"]` with a localized heading/body/hint, a **disabled** Google sign-in control (`data-account-terminal-signin="disabled"`, `disabled`, `aria-disabled="true"`), and **no action buttons**, no settings card, no Owner-only copy.
* **403 handling is honest, not “Owner-only”.** A status-load 403 with `accountTerminal:true` → the same terminal landing; `principal/inactive` without the flag (older runtime / non-terminal inactive) → a localized `account-inactive` signed-out landing. Only actual non-owner/other 4xx responses keep the `Owner-only.` blocked card. A 401 that already ended the session does not paint an owner-only error.
* **Reload** → `resolveAccount()` consumes `accountTerminal:true` from `/api/v1/auth/status` and calls the same `settleAccountTerminal()`, so the landing persists with sign-in disabled. The blocked Account & Login settings screen also renders the disabled sign-in control for a terminal reason.
* **Direct delete path** still works from active: Delete → confirmation dialog → `confirm:true` + `expectedRevision:1` + `commandId` → terminal `deleted` → signed-out terminal landing.
* **Non-owner path unchanged:** zero account-security requests and the Owner-only blocked note (`data-account-security-blocked`).
* `settingsAccountSecurityBodyHtml()` keeps a defensive terminal branch (summary + terminal notice, no action buttons, no reauth guidance) even though a real terminal response immediately signs out.

## 4. Localization / RTL (W598-F2)

* **`UI_TEXT_AR`** gained `accSec*` (account security card, dialog meta titles/descriptions/confirm labels, KPI labels, reauth guidance, notices/errors, lifecycle/consent display labels) and `steer*` (button/aria/title, modal aria/title/description/labels/placeholder/help/buttons/footer, reload, conflict/unavailable/empty/success notices, toasts, queue-notice dismiss label) plus `accountTerminal*` (terminal landing).
* **`uiTextFmt(key, fallback, vars)`** is a small placeholder helper (`{n}`, `{count}`, `{revision}`…) next to the existing `uiText()`.
* **Meta:** `V7_ACCOUNT_SECURITY_ACTION_META` keeps its English values but adds `labelKey/titleKey/confirmKey/descKey`; `accountSecurityMetaText()` resolves at render time (locale switches re-render the settings card via `renderSettings()`).
* **Enum display only:** `accountSecurityDisplayValue()` shows Arabic lifecycle/consent labels in `ar`; the `data-account-security-*` attribute values remain the raw server enums. English rendering is byte-for-byte the same values.
* **Steer:** the queue-row `Steer…` button (`data-queue-steer`) now has localized text/aria-label/title; the modal, notices and toasts use `uiText`; `#queue-steer-guidance` keeps `dir="auto"` (asserted in VM + Chromium), the dialog title `strong` also carries `dir="auto"`.
* **CSS:** no `v3-style.css` edit was needed — existing account-security/Steer/auth rules use logical properties, flex/grid + gap, and tokens (audited: 0 physical `margin-left/right`, `padding-left/right`, `left/right` text-align rules in the stylesheet). The RTL Chromium test asserts `direction: rtl`, `dir=rtl`, and the card fits the viewport.
* No English-only disclaimer remains in the card; the old “Copy is English only in this slice” sentence is gone.

## 5. Files changed (all inside this worktree)

| File | Change |
|---|---|
| `packages/shall-product/src/accountSecurity.js` | `deleteAccount` refuses `lifecycle_state='revoked'` with `ACCOUNT_REVOKED`; comment updated. |
| `apps/local-runtime/src/v7AccountSecurityWiring.js` | terminal `capabilities.delete:false`; header + `V7_ACCOUNT_SECURITY_LIMITATIONS` document terminal capabilities/no revoked→delete. |
| `apps/local-runtime/src/app.js` | **0 net line growth (still exactly 16276 lines):** server-derived `accountSecurityTerminalForError()`; terminal 403 extras (`accountTerminal:true, lifecycleState`) in the central gate; `/api/v1/auth/status` exposes `accountTerminal`+`lifecycleState`; no public path, no auth weakening. |
| `apps/local-runtime/src/v3-client.js` | terminal sign-out/landing + 403 handling + boot reload handling + blocked-settings sign-in disable; `UI_TEXT_AR` additions; account-security + Steer localization; `uiTextFmt`. |
| `apps/local-runtime/test/v10-r02-account-security-model.test.js` | revoked→delete refused; direct delete from non-terminal retained; delete final. |
| `apps/local-runtime/test/v10-r02-account-security-owner-api.test.js` | terminal capabilities all false; handler revoked→delete 409 accountRevoked; direct delete + deleted final coverage. |
| `apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js` | W598 HTTP terminal test updated (accountTerminal, auth/status, handler refusal, direct delete); Chromium terminal test rewritten for fixed UX + reload; RTL assertions now expect Arabic; English-only assertions removed. |
| `apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js` | terminal test now expects signed-out terminal landing + disabled sign-in + no dead Delete; **new Arabic Chromium test** (account security card/dialog, Steer button/dialog/notice, `dir=auto`, RTL layout, Arabic terminal landing). |
| `apps/local-runtime/test/v10-r02-account-security-ui.test.js` | fixture mirrors new server capabilities; terminal test expects terminal landing/no actions; **new VM Arabic tests** for card/dialog/stale notice, terminal landing, Steer modal/notice; export list extended with `queueSteerModalHtml`/`queueSteerNoticeHtml`. |
| `docs/implementation/workstreams/v10-r02-account-terminal-state-rtl.md` | this handoff. |

**Not edited:** help content/source, workspace tree, rich response, restore, watchdog, `v3-style.css` (not needed), migrations, package manifests, w562/w585 behavior apart from the explicit terminal change above.

## 6. Tests run (targeted, keychain-free; **no full `npm test`; no Keychain/SecureStore/credentials test imported or run**)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r02-account-security-model.test.js ...-owner-api.test.js ...-runtime.test.js ...-ui.test.js ...-runtime-ui-validation.test.js` | **35 tests · 31 pass · 0 fail · 4 skipped** (opt-in Chromium only) |
| `SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 node --test apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js` | **4 pass · 0 fail** (includes new SW-604 Arabic/RTL Chromium test) |
| `SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 node --test apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js` | **10 pass · 0 fail** (HTTP + 4 Chromium, terminal reload included) |
| `node --test apps/local-runtime/test/v10-r05-steer-route-ui.test.js ...-validation.test.js apps/local-runtime/test/v64-account-ui.test.js apps/local-runtime/test/v65-settings-ux.test.js apps/local-runtime/test/v7-controls-ui.test.js apps/local-runtime/test/v7-a1-06-workspace-tree-ui.test.js` | **45 tests · 44 pass · 0 fail · 1 opt-in skip** (`app.js` 16276-line pin passes) |
| `node --check` on `app.js`, `v3-client.js`, `v7AccountSecurityWiring.js`, `accountSecurity.js` and all changed tests | OK |
| `git diff --check` | clean |
| `node scripts/secret-scan.mjs` (after `git add`) | **passed: 2222 tracked text files, 0 findings** (current tree only) |

Chromium evidence (real headless Chromium, loopback synthetic IdP, temp SQLite):
* Before fix (w598): after revoke, Delete was enabled; confirming gave `403 principal/inactive`; card showed `Owner-only. account is not active`; RTL card stayed English.
* After fix: revoke → `[data-account-terminal-state="account-revoked"]`, text `Account revoked`, `You have been signed out. Sign-in is disabled for this account.`, disabled Google sign-in button, zero `[data-account-security-action]`/`[data-account-security-blocked]`/`[data-account-security-status]`, `Owner-only` absent; same-session `GET status` → `403 principal/inactive accountTerminal:true lifecycleState:'revoked'`; `POST delete` same session → 403, ledger/audit unchanged; `/api/v1/auth/status` → `signedIn:false, accountTerminal:true`; reload shows the same terminal landing with sign-in disabled; no further account-security request after 2.3 s.
* Arabic Chromium: `<html lang="ar" dir="rtl">`, heading `أمان الحساب`, buttons `منح الموافقة`/`سحب الموافقة`/`إبطال الحساب`/`حذف الحساب`, localized dialog title `منح موافقة الحساب؟`; Steer button `توجيه…`, dialog title `هل تريد توجيه هذا الطلب المعلّق؟`, guidance textarea `dir="auto"`, localized queue notice, Arabic terminal landing `تم إبطال الحساب` / `تم تسجيل خروجك` / `تسجيل الدخول معطّل`.
* VM Arabic: card/KPI/dialog/stale notice Arabic; terminal landing Arabic; Steer modal Arabic with `dir="auto"`; English locale retains the original English copy.
* `v10-r02-account-security-runtime.test.js` terminal test still passes: real HTTP revoke/delete 200 terminal → same session 403.
* Model/owner-api: revoked→delete is refused at service + handler (409 accountRevoked), state/audit/revocation rows unchanged; direct delete from not_recorded still 200 deleted.

## 7. Limitations / not claimed

* **Synthetic only:** temp-file SQLite, temp dataDir, loopback synthetic IdP, headless Chromium. No real Google/network account, no production data, no release GO, no live qualification.
* **No full `npm test`; no Keychain/SecureStore/credentials test was run or imported.**
* **Hash-pin drift is expected and deliberately not re-pinned here (out of scope):** editing `v3-client.js` changes the current hash pinned by help validation evidence/tests (`v10-help-new-ui-triggers.test.js`, `v10-h08-help-ui-inventory-validation.test.js`: 3 static-pin tests now fail until a dedicated help re-pin slice refreshes `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` + literal). Per scope no help content/evidence was edited. `v10-r01-real-source-manifest.test.js` likewise re-hashes the current tracked tree and needs the normal source-manifest refresh after this slice is merged.
* **Pre-existing, not caused by SW-604:** `v65-rtl-settings-ui.test.js` static assertion expects `host.setAttribute('dir', model.dir || 'ltr')` while the base source has `viewModel.dir` (same at `f7863895`); recorded here so the lead is not surprised.
* **Concurrency** (two simultaneous writers/cross-process/rate limits) not stress-tested; the sequential expectedRevision/idempotency path is covered by the existing w585/w598 tests.
* Chromium only (headless 161.0.8219.4); no Firefox/Safari, no mobile viewport, no screen-reader/contrast audit. RTL tested for direction, localized copy, `dir=auto`, and card fit, not full pixel-level RTL visual diff.
* Reload test is a real browser reload of the same cookie; not an OS-level restart.
