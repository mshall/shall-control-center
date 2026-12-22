# V6.4 O01 — offline outbox live Chromium E2E (w152) — handoff

**Worker:** w152-outbox-live · **Branch:** `swarm/v64-outbox-live` · **Worktree:** `.worktrees/worker-152-outbox-live`
**Base:** `8c239d2c50eeb2d14211b841b4cf3dabbbdf8d72` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + LIVE_CHROMIUM_TESTED (real headless Chromium, temp runtime + temp SQLite file, configured auth with the gated loopback test IdP, instance owner signed in through the real landing page) — not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-outbox-live`

**Scope files (only these changed / added):**

- `apps/local-runtime/src/v3-client.js` — real defect fix only (resolved outbox rows; see §2)
- `apps/local-runtime/src/v3-style.css` — real defect fix only (indicator visibility in the unified sidebar; see §2)
- `apps/local-runtime/test/v64-outbox-live-e2e.test.js` (NEW) — opt-in live Chromium E2E (`SHALL_V64_OUTBOX_E2E=1`, default skip)
- `reports/evidence/v64-outbox-live-e2e-2026-12-22.json` (NEW) — full evidence/checks/diagnostics
- `reports/screenshots/v64-outbox-live-e2e-*.png` (NEW, 8 files)
- `docs/implementation/workstreams/v64-outbox-live.md` (this handoff)

No other file was touched: no edit to `app.js`, `offlineOutbox.js`, `packages/shall-product`, migrations, auth/session
code, queue code or any existing test. No new dependency. `v64-outbox-ui.test.js` / `v64-outbox-runtime.test.js`
were run unchanged (13 pass).

---

## 1. What the live E2E proves (real browser, real routes, real DB)

Prefixed `V6.4 O01 live E2E — real Chromium + temp auth runtime + loopback IdP owner` in
`apps/local-runtime/test/v64-outbox-live-e2e.test.js`.

Setup: fresh `mkdtemp` data dir + temp SQLite file (real migrations), dynamic loopback port, all `SHALL_*` env
cleared, one loopback-IdP user linked to the bootstrap owner with `AccountMigrationService`, one real project row,
`createApp({ dbPath, dataDir, autoStartScheduler:false, authTestIdp: idp })` and `@hono/node-server serve`. The
owner signs in through the real `/v3` landing → `data-auth-action="signin"` → loopback IdP → callback, then opens
the explicit route `/v3?workspaceId=…&experience=chat&view=chat&projectId=…`. No fetch mocking, no page.route
except ONE deliberately aborted `POST /api/v1/prompts` (see phase 4).

| # | Phase | What the browser does → what is asserted |
| --- | --- | --- |
| 1 | Online send (normal path unchanged) | fill `#v3-input`, click `#v3-send` → exactly one `POST /api/v1/prompts` with a client `commandId`; exactly ONE `prompt_runs` row for the text; the row's `metadata_json.commandId` matches; outbox `counts.total` stays 0; indicator stays `Outbox clear`. |
| 2 | REALLY offline (`context.setOffline(true)`) | real `offline` event → indicator `data-state="offline"` / text `Offline`; panel summary `data-outbox-status="offline"` + "The browser reports offline" note; `navigator.onLine === false`; the best-effort `POST /api/v1/outbox/pause` cannot reach the local runtime (asserted: gate still not paused, nothing queued); `context.setOffline(false)` → indicator returns to `clear`. |
| 3 | Local-runtime-reachable offline (the w123 model) | `navigator.onLine=false` getter + real `window` `offline` event → indicator `offline`; `GET /api/v1/outbox` shows `gate.paused=true, gate.reason='offline'`; panel shows badge `Offline`, "reason offline", offline note. `page.route` aborts ONLY `POST /api/v1/prompts` (network failure): the composer send falls back to `POST /api/v1/outbox` with the **same commandId** and **deep-equal payload** as the failed prompt POST, toast "Offline — saved to the outbox", composer cleared, draft removed from localStorage, indicator shows `1 pending`. |
| 4 | Durable enqueue + duplicate | API `GET /api/v1/outbox`: 1 pending entry, same commandId, list entry has `hasPayload:true` and **no `payload` field**; SQLite `shall_offline_outbox.payload_json` deep-equals the captured prompt payload. Re-POST the same body (same commandId+payload) → HTTP 200 `{duplicate:true}`, still exactly 1 outbox row, pending count 1. Panel shows the pending row with zero resolution buttons; modal text, body text and localStorage/sessionStorage never contain the prompt texts or the session cookie. |
| 5 | Online again → real in-process flush | `unroute` the abort, restore `navigator.onLine`, dispatch `online` → offline gate resumed (`gate.paused=false`), real `POST /api/v1/outbox/flush` runs the real prompt route **in-process** → entry `acked`; exactly ONE `prompt_runs` row for the offline text and exactly ONE row carrying the offline commandId; project total 2 (one online + one offline); outbox events include the ack and contain no prompt text; indicator `clear`; panel shows the entry `Delivered`. |
| 6 | Conflict (seeded via API) | Server prompt created with commandId C (server text); outbox entry enqueued with SAME commandId C and a DIFFERENT text; API flush → real 409 → `conflict` with `resolutionOptions` including `retry/discard/accept_remote`. UI indicator `conflict`; panel "Needs a decision" row shows **Retry / Discard / Accept server version**; neither prompt text is displayed. Click **Accept server version** → entry `acked` + `resolution='accepted_remote'`; prompt rows with commandId still 1; client text never became a prompt; indicator `clear`. |
| 7 | Failed + Discard | Outbox entry with `modelId:'model_w152_does_not_exist'` → real prompt route 400 → flush `failed` (`lastErrorCode model/not-found`), 0 prompt rows. UI indicator `failed`, rows show **Retry / Discard only** (no accept_remote), payload not displayed. Click **Discard** → `resolution='discarded'`; the row hides ALL resolution buttons, moves out of "Needs a decision" into Recent actions, and the indicator returns to `Outbox clear`. |
| 8 | Diagnostics | `pageErrors` = 0. HTTP error responses from the browser = 0. Console errors = only the deliberate network failures from phases 2–3 (`ERR_INTERNET_DISCONNECTED` for outbox pause + polling refresh, `ERR_FAILED` for the aborted prompt POST). One navigation-aborted GET (`/api/v1/plugins/adapters/status`, `ERR_ABORTED`) from the explicit-route `goto` is recorded as a navigation abort, not an error. |

**Evidence:** `reports/evidence/v64-outbox-live-e2e-2026-12-22.json` — `kind: v64-outbox-live-e2e`, `ok: true`,
`checks.*` for every phase, `defectsFound`, `observations`, `limits`, `diagnostics`, `screenshots`.
**Screenshots (1440×900, light):** `v64-outbox-live-e2e-online-sent.png`,
`-truly-offline-panel.png`, `-offline-paused.png`, `-offline-queued-panel.png`,
`-reconnected-delivered-panel.png`, `-conflict-panel.png`, `-failed-panel.png`, `-after-discard.png`.

---

## 2. Real defects found by the live run (only these were fixed)

### D1 — the sidebar indicator was invisible in the real unified sidebar (CSS; fixed in `v3-style.css`)

- **Failing live assertion:** `outbox indicator must be visible in the real sidebar (box=null)`.
- **Cause:** w123 inserts `#v3-outbox-indicator` as a direct child of `#v3-sidebar` above
  `#v3-sidebar-footer` (documented intent: own row, not squeezed into the footer flex row). The
  unified-sidebar guard
  `.sidebar.sidebar-model > :not(.side-head):not(#v3-sidebar-groups):not(#v3-sidebar-footer) { display: none !important; }`
  hid every other direct child — including the indicator. The DOM-shim VM test cannot evaluate CSS, so
  this only showed up in real Chromium.
- **Fix:** add `:not(#v3-outbox-indicator)` to that guard and give `.outbox-indicator` `flex: 0 0 auto`
  so the flex column can never squeeze it to zero height. Indicator is now visible at 251×53 in the
  real `sidebar-model` sidebar (evidence `checks.indicator.visibleInUnifiedSidebar: true`).

### D2 — resolved conflict/failed rows kept offering dead decision buttons (client; fixed in `v3-client.js`)

- **Failing live assertion:** `timed out waiting for resolved row hides its action buttons`.
- **Cause:** after Discard the module keeps `state='failed'` with `resolution='discarded'`. The client
  ignored `entry.resolution`: the row stayed under "Needs a decision", kept rendering Retry / Discard
  (which the server answers with 409 `outbox/already-resolved`), and `counts.failed` (which counts
  resolved-discarded rows) kept the indicator on "Failed items".
- **Fix (client only):**
  - `outboxEntryActionsHtml` returns `''` for any entry with a `resolution`.
  - `outboxModalHtml` splits `needsAttention` / `recent` on `(conflict|failed) && !resolution`, so a
    resolved row is shown as history under "Recent actions".
  - `outboxStatus` subtracts the resolved failed rows it can see from `counts.failed`; the modal
    summary uses that same count.
- **After the fix:** discarded row → 0 buttons, not under "Needs a decision", indicator `Outbox clear`.

> **Note:** the module's `counts.failed` itself still counts resolved-discarded rows (module semantics;
> `offlineOutbox.js` is out of scope). The client subtraction is over the fetched 100 row list. A
> server-side resolved-failed count would be cleaner; `app.js` was not touched.

---

## 3. Verification (all on the committed tree, after the last edit)

```bash
# opt-in live E2E (real Chromium 161.0.8219.4 headless, 1440x900)
SHALL_V64_OUTBOX_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-outbox-live-e2e.test.js
# tests 1 | pass 1 | fail 0 (~41 s)

# default: skipped by design
node --test apps/local-runtime/test/v64-outbox-live-e2e.test.js
# tests 1 | pass 0 | fail 0 | skipped 1

# existing O01 suites, unchanged
node --test apps/local-runtime/test/v64-outbox-ui.test.js apps/local-runtime/test/v64-outbox-runtime.test.js
# tests 13 | pass 13 | fail 0

# full local-runtime suite (includes the new default-skipped test)
npm test --workspace=@shall/local-runtime
# tests 926 | pass 903 | fail 0 | skipped 23 (~55 s)

npm run secret-scan
# secret scan passed: 1077 tracked text files, 0 findings (current tree only)
# (staged tree: src 2 files + new test/evidence/screenshots/handoff; 13 files, +1101/-6)

# note: the full local-runtime suite rewrites reports/evidence/v64-app-bundle-updater-2026-12-22.json
# (test-owned output, not in this workstream) — it was restored to HEAD and is NOT in this commit.
```

---

## 4. Limits / honest gaps

- **Headless Chromium only** (1440×900, light theme). No physical display, screen reader, native WKWebView,
  dark/high-contrast theme or mobile viewport pass for the outbox panel. The indicator CSS is the only
  visual-only change and was asserted visible in the real unified sidebar.
- **Auth is the gated loopback test IdP**, not Google: one owner account; no real Google account, client
  credential or endpoint was contacted. The real browser sign-in path (landing → start → IdP → callback)
  was exercised end to end.
- **A truly offline browser cannot reach even the loopback local runtime** (`context.setOffline(true)`
  blocks fetch to 127.0.0.1). That phase is asserted honestly: indicator Offline + panel note, the
  best-effort `pause {reason:'offline'}` fails, nothing enqueued; online returns to clear. The
  enqueue + reconnect path is then exercised with `navigator.onLine=false` + a real `offline` window
  event while the local runtime stays reachable (the documented w123 model) and ONLY `POST /api/v1/prompts`
  is network-aborted via `page.route` — so the fallback `POST /api/v1/outbox` is real HTTP 201.
- **`autoStartScheduler:false`**: prompt rows are really inserted by the real prompt route with the
  matching commandId, but no model/provider is started or called and no prompt is executed. Dedupe is the
  prompt route's same-project commandId logic (asserted by the row count with `json_extract`).
- **No physical-device/offline-network test**, no service-worker/real lost-connection pass.
- The conflict/failed seeding is done through the real API (not through the composer), as the task
  suggested; conflict "Retry" is asserted present as a button but the click-round-trip is not exercised
  (accept_remote and discard are). A manual/auth pause auto-resume refusal remains covered by the VM test,
  not by this live run.
- No merge/rebase/push (integrator only). Timeline tools are not in this worker's registry: tree
  `tree-4f4d64d567ae884a` / task `v64-outbox-live` status is reported to the lead in the final message.
