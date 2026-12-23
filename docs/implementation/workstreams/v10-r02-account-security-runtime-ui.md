# V10 R02 — owner-only account security runtime + Settings UI wiring (SW-592)

> **Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` (targeted, keychain-free) — **runtime route registration + Settings Account security UI + W590-F1 Steer focus fix on this branch; NOT merged, NOT a release GO, no R02/C4 qualification claimed.**

**Task:** `SW-592/R02/P0` · **Worker:** `w592-account-security-ui`
**Branch:** `swarm/v10-r02-account-security-runtime-ui` · **Base:** `899e6e8a`
**Worktree:** `.worktrees/worker-592-account-security-ui`
**Timeline:** `tree-5b69afa374319480` (assigned task ID `SW-592/R02/P0`; no child task id was supplied to this worker)
**As of:** 2026-12-23 (Asia/Dubai)

---

## 1. Result in one page

| Surface | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **+2 edits, 0 line growth** (still exactly **16276** lines). Imports `registerV7AccountSecurityRoutes` and calls `registerV7AccountSecurityRoutes(app, { db, isOwner: authIsInstanceOwner, now: v7NowFn })` on the existing V7 registration line. **No public path is added** (neither `authPublicApiPaths` nor `authPublicPaths` touched). |
| `apps/local-runtime/src/v3-client.js` | **+379 lines**: Settings → Account & Login grid gains an additive, owner-only **Account security** card (`#v3-settings-account-security`, `data-settings-card="account-security"`, heading `#v3-account-security-title`). GET status only on Settings open / explicit Refresh; four explicit actions behind a native modal confirmation dialog; 403 recent-auth guidance + refresh; 409 stale-state refresh + re-confirm. Also fixes **W590-F1** (Steer success focus). |
| `apps/local-runtime/test/v10-r02-account-security-runtime.test.js` | **NEW, 3 tests** — real temp-file `createApp()` + real Hono routes + real central session gate + real loopback test-IdP owner session and signed-in non-owner. |
| `apps/local-runtime/test/v10-r02-account-security-ui.test.js` | **NEW, 6 tests** — Node VM against the real `v3-client.js` source (synthetic fetch fixtures): render/no-request, consent flow, recent-auth 403, stale 409, revoke/delete, click delegation. |
| `apps/local-runtime/test/v10-r02-account-security-browser-e2e.test.js` | **NEW, 3 opt-in Chromium tests** (default skip): full owner UI flow in real Chromium (loopback IdP), terminal revoke/delete in Chromium, **W590-F1 Steer focus** regression in real Chromium. |
| `docs/implementation/workstreams/v10-r02-account-security-runtime-ui.md` | This handoff/contract. |

**Not touched:** `v7AccountSecurityWiring.js`, `packages/shall-product/src/accountSecurity.js`, any migration, help, restore, workspaceTree, rich-response render content, package manifests. No full `npm test` was run; no Keychain/SecureStore/credentials test was imported or run.

---

## 2. Runtime wiring

```js
// apps/local-runtime/src/app.js — same registration line as restore + workspace tree
... registerRichResponseRoutes(app); registerV7AccountSecurityRoutes(app, { db, isOwner: authIsInstanceOwner, now: v7NowFn });
```

This is the exact w585 contract call: `{ db, isOwner: authIsInstanceOwner, now: v7NowFn }`. The wiring
module registers `app.all` for the five fixed paths:

| Route | Gate |
|---|---|
| `GET  /api/v1/v7/account-security/status` | verified session + `authIsInstanceOwner` |
| `POST /api/v1/v7/account-security/consent/grant` | same, + `confirm:true`, `expectedRevision`, recent auth |
| `POST /api/v1/v7/account-security/consent/withdraw` | same |
| `POST /api/v1/v7/account-security/revoke` | same |
| `POST /api/v1/v7/account-security/delete` | same |

**Gate order proven over real HTTP (temp DB, loopback IdP):**

| Caller | Result |
|---|---|
| signed-out, any of the 5 paths | **401** `auth/not-signed-in` (central session gate — not public) |
| signed-in non-owner | **403** `authz/route-not-wired` (owner-only gate fallthrough); no ledger view |
| owner GET status | **200** real allow-listed ledger view (`schema:'shall.v7AccountSecurity.v1'`, `Cache-Control: no-store`); read-only |
| owner wrong method | **405** `account-security/method-not-allowed` with `Allow: GET` / `Allow: POST` header and `body.allow` |
| owner POST with `accountId`/`actor`/`ownerId`/`epoch`/`reason` keys | **400** `account-security/invalid-input` (body allow-list enforced by w585) |
| owner POST without literal `confirm:true` | **409** `account-security/confirmation-required` |
| owner POST stale `expectedRevision` | **409** `account-security/stale-state`, zero writes |
| owner POST fresh-window expired | **403** `account-security/recent-auth-required` + `reauth:{start:'/api/v1/auth/google/start', intent:'reauth'}`, zero writes |
| owner POST same `commandId` + same action | **200** `idempotent:true`, `applied:false`, no write |
| owner POST same `commandId` + different action | **409** `account-security/command-conflict` |

The only request inputs are the three body keys `confirm`, `expectedRevision`, `commandId` — the actor/account
are always derived from the verified session. **No app.js auth-gate branch was added** (default owner-only
fallthrough already covers it) and **no auth public path was added**.

### Terminal-transition observation (honest limitation)

`principalForAccount()` refuses `revoked`/`deleted` lifecycles (403 `principal/inactive`). Therefore, after
`revoke`/`delete` the **same owner session is refused by the app auth gate on the next request (403)**. The
200 post-transition view (returned by the mutation itself) is the last owner-visible state. The w585 status
view still reports `capabilities.delete:true` after `revoke` (the service allows revoked→deleted), but that
capability is **not reachable through the real app session gate** without a fresh session — which a terminal
account cannot obtain. The UI renders the returned terminal view verbatim; a subsequent Refresh shows the
403 refusal and drops live state. This is a runtime/auth-boundary gap for the lead, not patched here (out of
scope: auth gate, account security service).

---

## 3. Settings → Account security UI (v3-client.js)

Placement: rendered in the Settings grid immediately after the **Account & Login** card, as an **additive**
card using `data-settings-card="account-security"` (NOT `data-settings-section` — the V6.5 settings UX test
pins the canonical `data-settings-section=` count to 15). No settings registry/nav change (counts stay 15 /
20). English-only copy in this slice (see gaps).

### Requests

* `GET /api/v1/v7/account-security/status` is issued **only** from the "settings-open" loader in
  `loadCurrentView`'s settings branch and from `openAccountSettings`, and from the explicit **Refresh
  status** button — never on render, never on a timer, no polling.
* A positively identified non-owner (`state.auth.phase==='signed_in' && user.isInstanceOwner===false`, the
  existing `ownerOnlyUiAllowed()` rule) sends **no request at all**: the card shows the owner-only note.
  Pending/legacy/older runtimes still ask the server (which enforces 401/403).
* A 403/401 answer sets `blocked`, clears the status (no live state shown) and renders the owner-only
  refusal + Retry.

### Explicit actions (never auto-submit)

`Grant consent`, `Withdraw consent`, `Revoke account`, `Delete account` — buttons carry `aria-haspopup="dialog"`
and `aria-describedby`, are `disabled` when the server capability is false, and open a modal confirmation
dialog (`openModal`, focus starts inside the dialog, `role=dialog`/`aria-modal` inherited, `aria-describedby`
→ the dialog description, Tab trap and Escape come from the shared modal). Confirm sends exactly:

```json
{ "confirm": true, "expectedRevision": <the revision rendered in the section/dialog>, "commandId": "accsec-<uuid>" }
```

* No `accountId`, `actor`, `ownerId`, `epoch` or `reason` is ever sent.
* `commandId` is generated once per opened dialog and reused on the stale-state re-confirm (stable, pattern-valid).
* `expectedRevision` is captured from `settingsAccountSecurityUi.status.state.revision` (the rendered state)
  and, after a 409 stale refresh, updated to the freshly read rendered revision.
* Epochs/lifecycle/consent/capabilities shown after a transition are the **server's post-transition view**
  (`ui.status = response`) — the UI performs no local epoch arithmetic and no optimistic paint.
* Success: dialog closes, focused status heading (`#v3-account-security-title`, `tabindex="-1"`), notice
  announced; cancel/Escape: modal's ordinary return focus to the opener id.
* Unknown/unrecognised responses fail closed (`accountSecurityStatusView`).
* Dialog close (Escape / backdrop / Cancel) is the shared `closeModal()`; `state.modalCleanup` clears
  `ui.dialog` and removes the dialog `aria-describedby`.

### Error handling

* **403 `account-security/recent-auth-required`** → dialog closes; section shows
  "Recent sign-in required" guidance with a **Re-authenticate with Google** button
  (`startGoogleSignIn({intent:'reauth'})`) and **Refresh status**; a status GET is issued so the section
  shows the server's `requirements.recentAuthSatisfied:false` + `reauth` object. Nothing written.
* **409 `account-security/stale-state`** → re-reads GET status, updates the still-open dialog's
  `expectedRevision` to the new rendered revision and shows a notice ("nothing was written … confirm again");
  the owner must press Confirm again (no automatic retry; same stable `commandId`).
* Other 4xx → error text in the dialog (or blocked state on 401/403), no optimistic result.

### Accessibility / copy

* Section heading id + `aria-labelledby`; buttons have visible text + `aria-describedby` help; dialog
  labelled by `#v3-modal-title` and described by the dialog description; status region
  `aria-live="polite"`; focus lands in the dialog on open, on the refreshed status heading after success,
  on the dialog notice after a stale refresh, and returns to the opener on Escape/Cancel.
* Copy is **English only**; the Arabic/RTL translated help for this new section is an open gap (RTL shell
  still works; the section text itself is not localized).

---

## 4. W590-F1 — Steer success focus (Low)

`confirmQueueSteer()` previously called `closeModal()` (which refocused the old Steer button) and then
`reloadQueueAfterAction()` re-rendered the queue, detaching that button → `document.activeElement` became
`<body>`. Fix: after `await reloadQueueAfterAction()` the new helper
`restoreQueueSteerFocusAfterConfirm(st.id)` focuses the **rerendered** Steer button of that prompt
(`[data-queue-row=id] [data-queue-steer=id]`), falling back to the row's expand toggle / queue toggle.
Escape and "Keep without steering" never reload, so the shared modal return-focus to the Steer opener is
unchanged and asserted.

Residual note: the existing 1.8 s queue poll calls `renderQueueUi()` which replaces `#v3-queue-ui` innerHTML
without focus preservation; a focus sitting in the queue can still be lost on the next poll (pre-existing
queue repaint behavior, out of scope of W590-F1). The fix is asserted immediately after the confirm
rerender.

---

## 5. Tests run (targeted, keychain-free)

All commands from `apps/local-runtime` in this worktree. No full `npm test`.

| Command | Result |
|---|---|
| `node --test test/v10-r02-account-security-owner-api.test.js test/v10-r02-account-security-model.test.js` | **13 pass / 0 fail** (the 8 w585 helper tests + 5 model tests) |
| `node --test test/v10-r02-account-security-owner-api.test.js test/v10-r02-account-security-model.test.js test/v10-r02-account-security-runtime.test.js test/v10-r02-account-security-ui.test.js` | **22 pass / 0 fail** |
| `node --test test/v10-r02-account-security-runtime.test.js` | **3 pass / 0 fail** (real temp createApp + loopback IdP HTTP) |
| `node --test test/v10-r02-account-security-ui.test.js` | **6 pass / 0 fail** (VM) |
| `SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1 node --test test/v10-r02-account-security-browser-e2e.test.js` | **3 pass / 0 fail** (real Chromium, loopback IdP) |
| `node --test test/v10-r02-account-security-browser-e2e.test.js` (no env) | **3 skipped / 0 fail** (opt-in default skip) |
| `node --test test/v65-settings-ux.test.js test/v7-controls-ui.test.js` | **7 + 7 pass / 0 fail** (previously caught the `data-settings-section` count=15 pin — fixed with `data-settings-card`) |
| `node --test test/v10-r05-steer-route-ui.test.js test/v64-account-ui.test.js test/v7-controls-ui.test.js test/v10-r02-isolated-restore-ui.test.js` | **pass (0 fail)** |
| `node --test test/v10-r05-steer-route-ui-validation.test.js test/v64-account-ui.test.js test/v10-r02-isolated-restore-ui.test.js test/v10-r05-steer-route-ui.test.js` | **29 pass / 1 skipped / 0 fail** (validation browser part opt-in) |
| `node --test test/v7-a1-06-workspace-tree-ui.test.js` | **5 pass / 0 fail** (including the app.js 16276-line pin) |
| `node scripts/secret-scan.mjs` | **passed: 2195 tracked text files, 0 findings** |
| `node --check src/app.js && node --check src/v3-client.js` | OK |

### Chromium evidence (real browser, headless)

* Account security request sequence in the flow test:
  `GET status, POST consent/grant, POST consent/withdraw, POST consent/grant, POST consent/withdraw,
  GET status, POST consent/withdraw, POST consent/grant, GET status`.
  All POST bodies had exactly 3 keys (`commandId`, `confirm`, `expectedRevision`); `confirm === true`;
  `expectedRevision` came from the rendered revision (1, 2, 3, then 4 → stale 409 → refresh to 6 → 6).
* Stale conflict: first POST `expectedRevision:4` → 409; dialog refreshed to `expectedRevision:6` with the
  "refreshed to revision 6" notice (no auto-retry); second explicit Confirm reused the **same commandId** →
  200 → revision 7.
* Recent-auth: after ageing the session row, Confirm → 403 → dialog closed, guidance with
  Re-authenticate with Google + Refresh status shown, GET status followed, revision stayed 7.
* Terminal: `revoke` → 200 `revoked` rev 2; `delete` → 200 `deleted` rev 2; terminal notice shown; actions
  disabled; audit action shown; no extra GET.
* W590-F1: `document.activeElement` after success = `{tag:'BUTTON', steer:'<prompt id>'}` (previously
  `BODY`); Escape and Cancel still return focus to the Steer opener.
* No page errors asserted; account-security section text never contains `acc_`, `u_owner` or the session
  cookie name.

### Opt-in env

`SHALL_V10_R02_ACCOUNT_SECURITY_E2E=1` (default skip). Playwright resolves from
`/tmp/w47-pw/node_modules/playwright-core` or `SHALL_PLAYWRIGHT_CORE_PATH`. No `SHALL_*` env leaks past the
test (cleared/restored). Real Google is never contacted (loopback test IdP only).

---

## 6. Gaps / limits (honest)

1. **RTL/Arabic copy** for the new Account security section is not translated (English-only copy). The
   shared Settings shell keeps its locale behavior; the section itself is noted as English-only help gap.
2. **Terminal session gate**: after revoke/delete the same session returns 403 on the next request
   (`principal/inactive`); `revoked → deleted` reported as a capability by the status view is not reachable
   over the real app session gate. See §2. Documented for lead; not patched.
3. **Queue poll focus**: the pre-existing 1.8 s queue poll repaint can drop focus inside the queue again
   after the W590-F1 immediate restoration. Out of scope; noted.
4. No Keychain/SecureStore/credentials test was run; no full suite; no live qualification/release claim.
5. No second-account browser scenario: the 403 non-owner blocked state is covered in VM and real-HTTP
   (loopback non-owner) tests, not Chromium.
