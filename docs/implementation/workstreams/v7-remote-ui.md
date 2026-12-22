# V7 D3 — Settings → Remote Control owner UI (real `/api/v1/remote-control` routes)

**Status:** BUILT · FIXTURE_TESTED · LIVE_CHROMIUM_TESTED — additive Settings destination
over the real w230 owner-authenticated runtime routes in a temp runtime + loopback
IdP. **No mobile network transport, relay, push provider, QR renderer or phone UI
is included** (the runtime route slice says the same).
**Branch:** `swarm/v7-remote-ui` · **Base:** `28fabd7` · **Timeline:** `tree-5b69afa374319480`
· task `d3-mobile-travel`
**Brief:** searchable owner Settings Remote Control card + own sidebar group using
the real `/api/v1/remote-control` routes (w230).

## 1. Scope (exact files)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | NEW additive Settings destination `remote-control`: search descriptor/flag, own nav group (`data-remote-nav`), card `data-settings-card="remote-control"`, all render/load/mutation functions, loader calls on settings open / account menu, delegated click/input wiring. No existing canonical/V7/Schedules behaviour changed. |
| `apps/local-runtime/src/v3-style.css` | Additive `.v7r-*` + `[data-remote-*]` styles. Theme tokens only, no hex colours, no external assets, 620px mobile breakpoint. |
| `apps/local-runtime/test/v7-remote-ui.test.js` | NEW — 6 Node VM tests (real `v3-client.js`/`v3-style.css` source, real pure travel/scope modules, mocked fetch boundary). |
| `apps/local-runtime/test/v7-remote-ui-live-e2e.test.js` | NEW — 1 opt-in Chromium E2E against a temp in-memory SQLite runtime, temp data dir, dynamic loopback port and loopback IdP. Default run skips. |
| `reports/evidence/v7-remote-ui-live-e2e.json` | NEW — live E2E evidence (ephemeral codes redacted; no raw credential). |
| `reports/screenshots/v7-remote-ui-*.png` | NEW — 9 desktop/mobile screenshots (listed in §5). |
| `docs/implementation/workstreams/v7-remote-ui.md` | This handoff. |

No `app.js`, `v7RemoteRuntime.js`, backend route/core, migration, package manifest or
sibling worker file was touched. No ack/execute, strong-confirmation ticket, event
publish or snapshot-refresh control exists in the UI.

## 2. What the UI does

### 2.1 Own searchable sidebar group, additive only

- Search flag `remoteMatch` in `filterSettingsSections()`; descriptor
  `SETTINGS_REMOTE_SEARCH` (`id: 'remote-control'`, English + Arabic title/keywords).
- Own labelled nav group `data-remote-nav-group="remote-control"` with a single
  `data-remote-nav="remote-control"` button. This is a sixth additive destination
  (separate attribute namespace) — **not** injected into the pinned 20-entry
  `SETTINGS_NAV_IDS`, the 15-section `SETTINGS_SEARCH_SECTIONS`, or the 3-panel
  `SETTINGS_PANEL_IDS`.
- Search-visible/hidden on its own flag, current-state survives re-render, scroll
  spy + `settingsAnchorForId` / `selectSettingsNav` / status/empty/nav counts include it.
- Loader is on-demand only (settings open, account menu, Refresh, after mutation).
  No polling timer / `setTimeout` / `setInterval` in the block.
- A positively identified signed-in non-owner (`isInstanceOwner === false`) gets the
  owner-only block and **zero** `/api/v1/remote-control` requests.

### 2.2 Routes called (all owner-authenticated desktop routes; every response is real state, never optimistic)

Reads (each load issues all seven, in this order; `ui.loading` guards overlap):

| Route | Use |
|---|---|
| `GET /api/v1/remote-control/status` | host id, counts, journal, transport honesty, command acceptance facts |
| `GET /api/v1/remote-control/scopes` | four grantable scopes + descriptions + emergency-stop mapping + `fullAdminGrantable:false` |
| `GET /api/v1/remote-control/pairings` | pending/claimed challenge list (sanitised; no codes/tokens) |
| `GET /api/v1/remote-control/devices` | paired device credential views including revoked; scopes, expiry, last seen, revoked reason |
| `GET /api/v1/remote-control/commands?limit=200` | read-only command status list |
| `GET /api/v1/remote-control/audit?limit=50` | redacted audit (newest first in UI) |
| `GET /api/v1/remote-control/travel-readiness` | Travel Mode report + honesty block |

Additional reads on demand:

- `GET /api/v1/remote-control/pairings/:pairingId` — pairing detail for review before
  confirm (sanitised view: claimed device, identity subject, device fingerprint, expiry).

Mutations (only these; bodies contain only fields the route requires):

| Action | Route | Body sent by this UI |
|---|---|---|
| Create pairing challenge | `POST /api/v1/remote-control/pairings` | `{ scopes, label? }` (trimmed label only when non-empty; no `full_admin`) |
| Cancel challenge (native confirm names the pairing) | `POST /api/v1/remote-control/pairings/:pairingId/cancel` | `{}` |
| Bridged desktop claim | `POST /api/v1/remote-control/pairings/:pairingId/claim` | `{ manualCode \| qrPayload, device: { name, platform, appVersion? } }` — no identity/actor/credential fields |
| Confirm pairing | `POST /api/v1/remote-control/pairings/:pairingId/confirm` | `{ deviceFingerprint, identitySubject, scopes? (only when shrunk from requested), approvalScopeIds? (only when approve_scoped is granted), label? }` |
| Revoke device (native confirm names device + id + credential count) | `POST /api/v1/remote-control/devices/:deviceId/revoke` | `{}` |
| Revoke credential (native confirm names credential + device) | `POST /api/v1/remote-control/credentials/:credentialId/revoke` | `{}` |
| Sweep expired challenges | `POST /api/v1/remote-control/sweep` | `{}` |

Every successful mutation, and every non-owner mutation failure that gets a server
response, is followed by a **fresh read of all seven GET routes**. The UI paints
from the read; it never flips local state optimistically. A failed mutation keeps the
specific action error visible after the re-read when the re-read still succeeds.

### 2.3 Pairing flow shown to the owner

1. **Create**: label (optional, ≤ 80) + checkbox scopes from the real `/scopes` list
   (default `view`; Full Admin never offered and rejected client-side if forced into
   state). On 201 the blocked shows:
   - pairing id, requested scopes, expiry time + ISO `expiresAt`, minutes remaining;
   - accessible **manual code** and **QR payload text** (with Copy buttons);
   - explicit "shown once", "single-use", "never a device credential or long-lived
     secret" wording and a note that no QR renderer is included;
   - the `data-remote-challenge` block is held in page memory only (never
     localStorage/sessionStorage) and is cleared on Dismiss / cancel / confirm /
     fail-closed error.
   The creation response is read only for those ephemeral fields; nothing else is stored.
2. **List**: pending/claimed challenge rows from `GET /pairings` with status, scopes,
   device (if claimed), created/expires/claimed times, expiry ISO.
3. **Detail / claim**: "Use in claim form" prefills the pairing id; the claim form has
   proof type (manual code / QR payload), single-use proof, device name/platform/app
   version (optional). The claim section explicitly states the identity is derived
   server-side from the owner session and no mobile transport exists.
4. **Confirm**: after claim the detail view shows the server-returned identity subject
   and device fingerprint (read-only) plus checkboxes limited to the requested scopes.
   Scope validation is client-side too (non-empty, shrink-only, full_admin refused;
   `approve_scoped` requires explicit `approvalScopeIds`). On success: the response's
   raw `credential` is **deliberately never read into state, rendered or stored**;
   only `credentialId` is surfaced so the real device list can be found. The UI notice
   says the one-time credential was intentionally not displayed or stored.
5. **Cancel**: native confirm names the id/status; POST `{}`; ephemeral challenge and
   detail are cleared; all state re-read.

### 2.4 Devices, credentials, commands, audit, travel, sweep

- Devices: all credential views from GET (`includeRevoked` default true), badges for
  active/revoked/expired, device name/platform/app version, ids, identity subject,
  scopes + approval scopes, paired/issued/expires/last seen, full-admin "never
  granted", revoked time/reason. Active (non-revoked) rows offer **Revoke device…**
  and **Revoke credential…**; each is gated by a native `confirm()` naming the
  target. After revoke the row is re-read (revoked badge, no revoke buttons).
- Commands: **read-only**. Shows clientCommandId, device, kind, required scope,
  status, `executed` only when the host record says `executed:true` (host receipt),
  accepted/settled times, redacted receipt/payload text, emergency flag. No
  acknowledge / settle / execute control exists (`data-remote-command-ack` absent,
  zero buttons inside command rows). The section says it never settles or executes.
- Audit: newest-first list from GET /audit (seq, action, time, redacted detail),
  bounded by the `limit=50` read.
- Travel readiness: overall status badge (honest `Untested` / `Needs attention` /
  `Ready`), counts, summary, checklist with per-check status/summary/remediation,
  guarantees rendered explicitly: **Remote wake: not supported**, **Offline
  emergency-stop delivery: not guaranteed**, **Off-LAN verification: not verified**,
  and the runtime's limitation list. "Re-check readiness" triggers the normal
  on-demand full read (7 GETs). A payload where the runtime guarantees claim remote
  wake / offline stop is rejected as malformed and never rendered as supported.
- Sweep button: POST `{}` → shows expired pairing/credential counts from the response
  → all seven GETs re-read.
- Status section: host id, counts, journal entries/limit, and the transport boundary
  (`ownerDesktopApi: wired`, `mobileNetworkTransport: not_wired_in_this_slice`,
  `relay: not_wired_in_this_slice`, `pushProvider: not_configured`, paired credentials
  are not owner cookies). Explicit note that no mobile transport / relay / push / phone
  UI exists and paired devices cannot connect until a transport is wired.

### 2.5 Fail-closed / redaction rules

- 401 / 403 (and `auth/not-signed-in`, `auth/epoch-changed`) → owner-only blocked
  state: `data-remote-blocked`, `data-remote-owner-only-blocked`, all remote data,
  challenge, forms and detail cleared; Retry offered.
- 404 → `unsupported`; 503 → `unavailable`; malformed 2xx → `invalid`; network
  failure → `network`. Each error state clears every remote section (no stale mixed
  state) and offers Retry. Any read route failing aborts the whole load.
- Validators require the real response shape (status/scopes/pairings/devices/commands/
  audit/travel); travel additionally requires both `report.guarantees` and `honesty`
  to keep `remoteWakeSupported:false` and `offlineEmergencyStopGuaranteed:false`.
- Never rendered / never stored in UI state or web storage: raw device credential,
  confirmation proof, raw manual code/token after the one-time create display,
  credential hashes. Pairing list/detail views only use the sanitised GET responses.

### 2.6 Strong confirmation

No UI action here needs a strong-confirmation ticket (only pairing create/cancel/claim/
confirm, revoke device/credential, sweep and read-only inspection are offered).
`POST /strong-confirmations` is not called and no proof is displayed. High-impact
approval commands are only visible as read-only status rows from GET /commands.

## 3. Tests

### 3.1 VM tests — `apps/local-runtime/test/v7-remote-ui.test.js` (6 tests)

```bash
node --test apps/local-runtime/test/v7-remote-ui.test.js
# tests 6 · pass 6 · fail 0
```

Covers:

1. Static: real route strings, additive card/nav attributes, own nav group, CSS tokens
   only (no hex/url/import), no timer, no `/ack`, no strong-confirmations, no
   events/snapshot-refresh, no localStorage/sessionStorage, pinned 15/20/3 counts.
2. Nav/search: 20 legacy entries intact (plus V7 controls/data/mission, Schedules and
   the new Remote Control entry), own match flag + query visibility + active state,
   truthful panel-status/nav count, legacy pinned query totals (`logo motion` 1 of 15,
   `sharing`/`capture` 1 of 16, v7 controls/data/mission/schedules 1 of 21 matching).
3. Render/load: loading/idle placeholders, all 7 GETs once, real status/scopes/pairings/
   devices/commands/audit/travel fields, empty states, 4 scopes, 6 travel checks, honest
   travel wording, malformed/network fail closed and recovery, dishonest travel
   guarantees rejected.
4. Fail closed: 403 block clears all; 401 owner message; 404 unsupported; 503
   unavailable; malformed invalid; positively identified non-owner sends **zero**
   requests and even Retry stays request-free; recovery after block.
5. Pairing flows: client validation sends nothing (empty scopes/full_admin/over-long
   label/missing claim fields/missing proof/invalid confirm scopes); exact create body
   (only scopes+trimmed label); ephemeral manual code/QR text + expiry shown once;
   clipboard copy of both; dismiss; exact manual claim body without identity/actor;
   claim clears proof; all 7 GETs re-read (+1 detail GET); detail shows server
   fingerprint/subject; exact shrink confirm body (no credential/proof); raw one-time
   credential never in DOM or UI state; approval-scoped confirm path; QR claim path;
   cancel confirm gate + `{}` body + re-read; unknown pairing sends nothing.
6. Revoke/sweep: confirm gate sends nothing; unknown ids send nothing; exact `{}` body
   for device revoke / credential revoke / sweep; all seven GETs re-read after each;
   revoked row loses controls; sweep counts notice; malformed sweep action error stays
   honest while the re-read still succeeds; 403 on revoke blocks and clears.

### 3.2 Live Chromium E2E — opt-in only

Default run skips (`tests 1 · skipped 1`). Run:

```bash
SHALL_V7_REMOTE_UI_E2E=1 \
SHALL_V7_REMOTE_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V7_REMOTE_UI_E2E_EVIDENCE=reports/evidence/v7-remote-ui-live-e2e.json \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test --test-reporter=spec apps/local-runtime/test/v7-remote-ui-live-e2e.test.js
# tests 1 · pass 1 · fail 0 · ok:true
```

Environment: real `/v3` shell, signed-in owner via gated loopback IdP
(`SHALL_AUTH_TEST_IDP=1` + loopback provider), temp in-memory SQLite + fresh temp
dataDir + dynamic loopback port, `autoStartScheduler:false`, injected clocks/host-fact
seams so pre-existing V7 Settings cards load cleanly. No network beyond loopback.

Exercised end to end through the real UI (1440×900) on the real routes:

- open Settings → search `handshake` → only Remote Control card/nav visible →
  clear → click own nav group entry (focus + aria-current);
- owner counts: legacy nav 20, V7 controls/data/mission 1 each, Schedules 1, Remote
  Control 1, canonical cards 15, 4 scope rows, transport note;
- `POST /pairings` with scopes `['view','submit_prompts','approve_scoped','emergency_stop']`
  + label → 201 → ephemeral manual code / QR payload text / expiry shown once →
  Copy manual and Copy QR write the exact values to the real clipboard;
- prefilled bridged claim → `POST /claim` body exactly `{manualCode, device:{name,platform}}`
  → 200 → GET detail shows server identity subject + fingerprint → proof cleared;
- uncheck `approve_scoped` → `POST /confirm` body exactly `{deviceFingerprint,
  identitySubject, scopes:['view','submit_prompts','emergency_stop']}` → 200; the raw
  one-time credential captured from the response is absent from DOM, localStorage and
  sessionStorage; the notice says so; the new credential row appears from the real
  devices GET; `/devices` truth shows the credential active with the shrunk scopes;
- Node host-service seam (same runtime service) `connect` + `submitCommand` twice
  (`w233-live-pending`, `w233-live-executed`) + `acknowledgeCommand(...'executed',
  receipt)` (host receipt only, never sends a command from the UI) → Refresh → the UI
  shows pending `not executed` and executed `host receipt: executed`; zero buttons in
  command rows / zero ack controls; GET /commands truth agrees;
- Travel Mode: `/travel-readiness` truth and UI say **Untested** (power/sleep/
  connectivity/keep-awake Untested; runtime + pairedDevices Ready after real connect);
  shows "Remote wake: not supported", "Offline emergency-stop delivery: not
  guaranteed", "Off-LAN verification: not verified", 6 checks, 7 limitations;
  "Re-check readiness" works and stays Untested;
- audit shows pairing_created / pairing_claimed / pairing_confirmed / command_accepted /
  command_settled; sweep POST `{}` 200 and notice counts; 
- revoke device via UI (native confirm names device id) → POST `{}` 200 → row state
  `revoked` from the real re-read; revoke buttons disappear; `/devices` truth agrees;
- mobile 390×844: settings nav collapsed, toggle works, Remote Control nav click
  focuses the card, `#v3-view` overflow 0, document overflow 0, card width 366 ≤ 390,
  code overflow 0, min visible button height 38px, form width 332 ≤ 390; after the
  revoke the mobile travel badge honestly reads **Needs attention** (no eligible
  active paired device);
- screenshots written; `ok:true`; only 2 expected baseline `GET /api/v1/updates/status`
  503s (documented in the evidence `limits`), no page errors, no unexpected console
  errors, no failed requests.

Evidence: `reports/evidence/v7-remote-ui-live-e2e.json` (`ok:true`, browser 161.0.8219.4,
9 screenshots). The evidence redacts the ephemeral manual code
(`"[redacted ephemeral challenge code]"`) and contains no raw credential; raw
credentials/tokens are never in DOM or storage assertions in the evidence.

### 3.3 Screenshots (in `reports/screenshots/`)

- `v7-remote-ui-desktop.png` — Settings nav group + Remote Control status/scopes at 1440×900
- `v7-remote-ui-desktop-challenge.png` — one-time challenge with manual code, QR text, expiry
- `v7-remote-ui-desktop-claim-detail.png` — claimed pairing detail + confirm form
- `v7-remote-ui-desktop-commands.png` — read-only commands list (pending + host-receipted)
- `v7-remote-ui-desktop-travel.png` — Travel Mode readiness `Untested` + honesty + checklist
- `v7-remote-ui-desktop-audit.png` — audit log
- `v7-remote-ui-desktop-devices-revoked.png` — revoked device row
- `v7-remote-ui-mobile.png` — 390×844 remote card
- `v7-remote-ui-mobile-form.png` — 390×844 pairing create + claim forms

### 3.4 Regression suites

Ran after the change:

```bash
node --test apps/local-runtime/test/v7-schedules-ui.test.js \
  apps/local-runtime/test/v7-controls-ui.test.js apps/local-runtime/test/v7-context-backup-ui.test.js \
  apps/local-runtime/test/v7-mission-ui.test.js apps/local-runtime/test/v7-approvals-ui.test.js \
  apps/local-runtime/test/v65-settings-ux.test.js apps/local-runtime/test/v65-rtl-settings-ui.test.js \
  apps/local-runtime/test/v65-settings-registry.test.js
# all pass (49 tests across the listed files)
```

Full local-runtime workspace:

```bash
npm test --workspace @shall/local-runtime
# EXIT=0 · tests 1167 · pass 1129 · fail 0 · skipped 38
```

Full repo suite:

```bash
npm test
# FULL_EXIT=0
# 26 workspace summaries aggregated: tests 2367 · pass 2327 · fail 0 · skipped 40
```

The full run rewrote the pre-existing timestamp-only
`reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with
`git checkout --` so only the scope files above are in the commit.

## 4. Honest limits / deliberately NOT done

- **No mobile network transport, relay, WebSocket/SSE, push provider, QR renderer,
  PWA/phone UI, secure storage or actual phone.** QR payload is shown as copyable text
  only; the "claim" path is the owner-session-bridged desktop route w230 provides.
  A real phone cannot use this slice until a transport exists.
- **No command acknowledgement or execution** from the UI. Statuses come from
  `GET /commands`; the live E2E's one executed command was settled in Node through the
  real runtime service with an explicit host receipt to exercise the "executed" display.
  High-impact approvals/strong confirmation tickets are not requested or displayed.
- **No real off-LAN/Tailscale/WireGuard proof**; Travel Mode is evaluated from the
  safe snapshot and the live snapshot is `Untested` (power/sleep/connectivity/
  keep-awake missing; runtime + eligible paired device Ready after a real connect).
  After revoking the only device it honestly becomes `Needs attention`.
- **No real identity/strong-confirmation crypto**; the claim identity is the
  server-derived owner-session bridge (as wired by w230). The UI never sends identity.
- **No persistence of the ephemeral challenge**: the create response is shown once in
  page memory; a reload loses it (by design; the runtime cannot re-derive it either).
- **No polling**, no optimistic mutation state; on-demand reads only.
- **Limits inherited from w230 runtime**: journal cap 5000 state-changing calls → 503
  `remote_journal_full`; replay-based persistence; one runtime process owns the state.
  The UI forwards those errors honestly (503 unavailable) and clears state.
- **Headless Chromium only** at 1440×900 and 390×844 viewport emulation; no physical
  phone, native WKWebView, RTL/Arabic screenshot or screen-reader pass is claimed.
- **Live evidence excludes the 2 baseline updates-status 503s**; everything else is
  asserted zero-unexpected-error. No pixel-diff baseline is asserted.

## 5. Follow-ups (owner of the next slice)

- If a mobile transport/relay is ever mounted, it must call the same journaled
  `v7RemoteRuntime.service` and authenticate the device credential over its own
  channel (never the owner session cookie). The current owner UI intentionally cannot
  hand the one-time raw credential to a phone — `confirm` returns it to the owner
  desktop API only and this UI discards it.
- A real QR renderer / PWA could be added later; no new backend route is required.
- If a strong-confirmation UI is later needed for approval actions, it must request a
  ticket from `POST /strong-confirmations`, never store/echo the proof and never fake
  acceptance; that is deliberately out of this read-only command slice.
