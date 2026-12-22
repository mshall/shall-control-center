# V7 D3 follow-up — Remote Control Settings copy reads the real phone transport (w245)

**Status:** BUILT · VM_TESTED (7/7) · LIVE_CHROMIUM_TESTED (opt-in, 1/1) — Settings → Remote Control now reads the additive `status.mobileTransport` truth from the real `/api/v1/remote-control/status` response, links to the public same-origin `/remote/` page, and states the local-HTTP-only limits. **No** TLS, relay, push, Tailscale/WireGuard, public-internet exposure, real-phone or off-LAN proof is claimed.
**Branch:** `swarm/v7-remote-copy` · **Base:** `ba75fea` · **Follows:** w243 mobile transport (`v7-mobile-transport.md`), w230 owner runtime (`v7-remote-wiring.md`), w233 owner Settings UI (`v7-remote-ui.md`)

## 1. Scope files (exact)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | additive `mobileTransport` read + dedicated "Phone transport" section in the Settings → Remote Control card, `/remote/` link + local-HTTP limitations, honest absent/malformed/unknown fallbacks; stale "no mobile transport" copy removed (header, host status, bridged claim) |
| `apps/local-runtime/src/v3-style.css` | additive `.v7r-phone-link*` styles; theme tokens only, wrapping and 38px mobile tap target |
| `apps/local-runtime/test/v7-remote-ui.test.js` | status fixture carries the additive `mobileTransport` block; stale-copy assertions updated for the truthful copy; **new test 7** covers real status truth, link attributes, limitations and absent/unknown/malformed/unsafe fallbacks |
| `apps/local-runtime/test/v7-remote-ui-live-e2e.test.js` | opt-in live proof extended for `mobileTransport.state`, link `href="/remote/"` + `target="_blank"` + `rel="noopener"` + visibility + real same-origin `/remote/` 200 probe, limitations copy, 390×844 presence; stale comments/limits updated |
| `reports/evidence/v7-remote-ui-live-e2e.json` | regenerated live evidence (`ok:true`, additive state/link/probe checks) |
| `reports/screenshots/v7-remote-ui-*.png` | regenerated 9 desktop/mobile screenshots (the new Phone transport section is first in the card) |
| `docs/implementation/workstreams/v7-remote-copy.md` | this handoff |

**No** `app.js`, `v7RemoteRuntime.js`, `remoteMobile.js`, backend route, migration, package manifest or sibling worker file was touched. The legacy runtime `transport.*` fields are untouched so the w230 contract and its pinned tests stay green; the UI reads only the additive `mobileTransport` block for availability.

## 2. What changed in the owner card

### 2.1 Real API truth, not a hard-coded yes

`GET /api/v1/remote-control/status` (w243 additive block) returns:

```json
"mobileTransport": {
  "state": "wired_local_loopback_lan_http",
  "phonePage": "/remote/",
  "apiBase": "/api/v1/remote-mobile",
  "transport": "same-origin HTTP over loopback or a host-allowed LAN address",
  "relay": "not_configured", "pushProvider": "not_configured",
  "tls": false, "offLanVerified": false,
  "publicInternetExposure": "not_supported_by_this_slice",
  "ownerCookieAccepted": false,
  "credentialHeader": "Authorization: Bearer <device-credential>"
}
```

- `v7RemoteMobileTransportView()` reads this block; `v7RemotePhonePagePath()` accepts only a safe same-origin path (leading `/`, not `//`, no backslash/control/angle characters).
- **Available** is claimed only when the reported `state` is the known `wired_local_loopback_lan_http` **and** a safe same-origin `phonePage` was reported. The state, phone page, API base, transport text, TLS, off-LAN verified, relay and push values are rendered from the response.
- A reported **unknown state** is shown verbatim with "availability not confirmed"; no link is shown.
- **Fallback** (older runtime: `mobileTransport` absent, or block malformed/state-less): the load still succeeds (rest of the card renders), the UI says the runtime does not report the additive block, claims no availability, and shows **no** `/remote/` link. Missing `mobileTransport` is not treated as an invalid status response.
- An **unsafe / missing `phonePage`** (https URL, protocol-relative URL, `javascript:`, backslash) never becomes an anchor on an otherwise known state.
- The legacy `transport.mobileNetworkTransport: "not_wired_in_this_slice"` value is still present in the API response/fixtures but **is no longer rendered** as availability; stale "Mobile transport not included" / "No mobile network transport" copy is gone from the card header, host status and bridged-claim text. `v7RemoteStatusValid()` still requires the legacy `transport` record (w230 shape) and does not require `mobileTransport`.

### 2.2 Link + limitations

The new `data-remote-section="phone-transport"` section (`data-remote-mobile-transport="1"`, `data-remote-mobile-transport-reported`, `-available`, `-state`) is rendered first in the card body, with:

- **Link:** `<a class="btn primary v7r-phone-link" href="/remote/" target="_blank" rel="noopener" data-remote-phone-link="1">Open phone page <code>/remote/</code></a>` — `href` is the runtime-reported `mobileTransport.phonePage` (fixtures also prove `/remote/?via=status` is followed), shown only when availability is confirmed.
- **Limitations (always shown):** "Local loopback/LAN HTTP only — not off-LAN verified." No TLS, relay, push provider, Tailscale/WireGuard or public-internet exposure; a real phone or off-LAN access has not been verified; **HTTPS is required for the service worker and an installable PWA** — over plain HTTP on a LAN address the page still loads but is not installable (loopback `127.0.0.1` is a Chromium secure context).
- `data-remote-mobile-limitations="1"` marks the limitation block; `data-remote-transport-note="1"` explains that the additive block (not the legacy field) is the source of truth.
- CSS is token-only, wraps long values, and gives the link a 38px minimum height at the existing 620px mobile breakpoint.

## 3. Verification

### 3.1 VM tests — `apps/local-runtime/test/v7-remote-ui.test.js` (7 tests)

```bash
node --test apps/local-runtime/test/v7-remote-ui.test.js
# tests 7 · pass 7 · fail 0
```

Test 7 ("Remote Control phone transport: …") asserts:

- the fixture keeps the legacy `transport.mobileNetworkTransport === 'not_wired_in_this_slice'` while the UI reads `mobileTransport.state === 'wired_local_loopback_lan_http'` and renders that state, transport facts, TLS/off-LAN truth;
- exactly one `data-remote-phone-link="1"` anchor with `href="/remote/"`, `target="_blank"`, `rel="noopener"`, visible, same-origin;
- the limitations copy (HTTPS/service worker for installable PWA, loopback/LAN HTTP only, real phone/off-LAN not verified);
- stale text ("Mobile transport not included", "No mobile network transport", legacy value) is not in the card;
- absent block → `reported=false`, fallback note, no link, host status still renders;
- malformed/null/non-record/state-less blocks, an https phonePage, `//evil…`, `javascript:`, backslash path → no availability claim, no link, rest of card intact;
- an unrecognised reported state is displayed verbatim as not confirmed, no link;
- the link `href` follows the runtime-reported phonePage (`/remote/?via=status`) and returns to `/remote/` when restored.

The existing tests' only changes are the stale-copy assertions; the Settings 15/20/3 counts, Remote Control own nav group/search flags, exact load/mutation bodies, fail-closed states and the w230 pinned legacy values remain protected.

### 3.2 Opt-in live Chromium E2E — `apps/local-runtime/test/v7-remote-ui-live-e2e.test.js`

```bash
SHALL_V7_REMOTE_UI_E2E=1 \
SHALL_V7_REMOTE_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V7_REMOTE_UI_E2E_EVIDENCE=reports/evidence/v7-remote-ui-live-e2e.json \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
node --test --test-reporter=spec apps/local-runtime/test/v7-remote-ui-live-e2e.test.js
# tests 1 · pass 1 · fail 0 · ok:true
```

Real temp runtime (in-memory SQLite × 67 migrations, fresh temp dataDir, dynamic loopback port, loopback IdP, 1440×900 + 390×844, no network beyond loopback). New live assertions alongside the existing whole Remote Control flow:

- the real `/api/v1/remote-control/status` response still carries `transport.mobileNetworkTransport === 'not_wired_in_this_slice'` **and** `mobileTransport.state === 'wired_local_loopback_lan_http'`, `phonePage === '/remote/'`, `tls:false`, `offLanVerified:false`;
- the card renders the additive state (`data-remote-mobile-transport-*`), state text, transport facts, available badge and visible link with `href="/remote/"`, `target="_blank"`, `rel` containing `noopener`; stale "Mobile transport not included" and legacy value text are absent from host status;
- the limitation block text matches HTTPS/service-worker/PWA, local loopback/LAN HTTP, real phone/off-LAN not verified;
- `fetch('/remote/', { credentials: 'omit' })` from the owner page returns **200** with `<title>Shall Remote — paired device</title>` and `id="pair-form"` — the public same-origin phone page really exists;
- at 390×844 the link `href="/remote/"` and additive state are still present, with zero document/card overflow and 38px minimum button height.

Evidence `reports/evidence/v7-remote-ui-live-e2e.json`: `ok:true`, 9 screenshots, 0 page errors, 2 expected baseline `updates/status` 503s (unchanged), 0 unexpected console errors/request failures. No raw credential or ephemeral code is present in the evidence (the manual code is `[redacted ephemeral challenge code]`).

### 3.3 Regression suites (post-change)

```bash
node --test apps/local-runtime/test/v7-remote-ui.test.js \
  apps/local-runtime/test/v7-remote-wiring.test.js \
  apps/local-runtime/test/v7-mobile-transport.test.js \
  apps/local-runtime/test/v7-schedules-ui.test.js \
  apps/local-runtime/test/v7-controls-ui.test.js \
  apps/local-runtime/test/v7-context-backup-ui.test.js \
  apps/local-runtime/test/v7-mission-ui.test.js \
  apps/local-runtime/test/v7-approvals-ui.test.js \
  apps/local-runtime/test/v65-settings-ux.test.js \
  apps/local-runtime/test/v65-rtl-settings-ui.test.js \
  apps/local-runtime/test/v65-settings-registry.test.js \
  apps/local-runtime/test/v7-remote-ui-live-e2e.test.js
# tests 70 · pass 69 · fail 0 · skipped 1 (the opt-in live E2E by default)
```

Full repo suite:

```bash
npm test
# FULL_SUITE_EXIT=0
# 26 workspace summaries aggregated: tests 2414 · pass 2371 · fail 0 · skipped 43 · cancelled 0
```

The full run rewrote the pre-existing timestamp/digest-only updater evidence `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` so the commit contains only the scope files above.

## 4. Honest limits / what is NOT verified

- **Same-origin loopback/LAN HTTP only.** No TLS, relay, push provider, Tailscale/WireGuard, public-internet exposure or off-LAN verification is provided or claimed. A LAN phone still needs the existing host allowlist (`SHALL_ALLOWED_HOSTS`); the host/origin/cross-site fences are unchanged by this copy change.
- **Installable PWA needs HTTPS/service worker secure context.** On plain `http://192.168.x.x` the `/remote/` page loads but is not installable; loopback is a Chromium secure context (w243 live E2E). No TLS termination or LAN reverse proxy was added.
- **No real phone, iOS Safari/Android Chrome/WKWebView/screen-reader proof.** Chromium viewport emulation 1440×900 and 390×844 only.
- **No click-through/new-tab PWA flow in this follow-up's live E2E** — the anchor attributes are asserted and the same-origin `/remote/` page was fetched 200 without credentials; the full pairing/PWA flow is covered by w243's opt-in live E2E.
- **No backend change.** The additive `mobileTransport` block already comes from w243's `v7RemoteRuntime.status()`; this card only reads it. On an older runtime without the block the UI shows the explicit "not reported" fallback and no link (never a fabricated available state).
- **Availability is on-demand only** — the existing no-polling/no-timer VM contract is preserved; the card shows the last real read time and updates on Refresh/actions.
- **Unknown future state strings are conservative** — shown verbatim but not claimed available until this UI knows them. Only `wired_local_loopback_lan_http` with a safe same-origin `phonePage` is marked available.
- **On-demand reads only**; the link opens `/remote/` in a new tab (`noopener`), it does not make any owner-cookie-bearing API call and never uses the owner cookie for paired-device routes.

## 5. Follow-ups (not in this slice)

- TLS / LAN reverse proxy for an installable HTTPS PWA, real-phone (iOS/Android) qualification and any off-LAN/Tailscale/WireGuard proof.
- Optional push/SSE/WebSocket delivery (none exists today; the phone page polls read-only command status).
- If future runtime adds new `mobileTransport.state` values, extend the known-state allow-list deliberately (currently unknown states stay "not confirmed available").
