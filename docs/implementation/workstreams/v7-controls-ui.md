# V7 Controls UI — owner-only Settings surface for C1 budget, C2 hardware and B4 watchdog

**Status:** BUILT · VM_TESTED · LIVE_E2E_TESTED (opt-in signed-in Chromium against a temp runtime + loopback IdP + real w215 routes) — **not merged, not pushed**.
**Worker:** w220-v7-ui · **Branch:** `swarm/v7-ui` · **Base:** `8c75390` · **Worktree:** `.worktrees/worker-220-v7-ui`
**Timeline:** tree `tree-5b69afa374319480` · tasks `c1-budgets-approvals`, `c2-hardware`, `b4-reliability`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0

**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | +850 / −16: additive V7 Controls Settings card, sidebar group/nav entry, search descriptor/flag, state loader with real routes, budget form/remove, hardware profile selector, watchdog runs/events, enforcement honesty, polling and fail-closed rendering |
| `apps/local-runtime/src/v3-style.css` | +63: token-only V7 Controls layout, KPI/metric grids, budget form, responsive single-column rules at ≤620px / ≤380px |
| `apps/local-runtime/test/v7-controls-ui.test.js` | NEW — 7 Node VM tests on the real client/CSS with mocked fetch, real route paths and deterministic w215-shaped payloads |
| `apps/local-runtime/test/v7-controls-live-e2e.test.js` | NEW — 1 opt-in Chromium E2E (`SHALL_V7_CONTROLS_UI_E2E=1`) using signed-in owner auth, temp in-memory runtime, loopback IdP, real w215 routes and fake host facts/jobs/models seams |
| `reports/evidence/v7-controls-ui-live-e2e.json` | live E2E evidence (checks, baseline counts, limits) |
| `reports/screenshots/v7-controls-ui-desktop.png`, `…-desktop-hardware.png`, `…-desktop-watchdog.png`, `…-mobile.png` | live Chromium screenshots, 1440×900 desktop and 390×844 mobile |
| `docs/implementation/workstreams/v7-controls-ui.md` | this handoff |

**No `app.js`, `v7Runtime.js`, backend route, migration or w219 test was edited.** Only additive helpers/DOM attributes were added; existing w202 Settings selectors, IDs, arrays, counts and tests are preserved.

---

## 1. What the user gets

**Settings → V7 Controls** is a full-width supplemental card (`data-settings-card="v7-controls"`, `id="v3-settings-v7-controls"`), a last group in the Settings sidebar (`data-v7-settings-nav-group="v7-controls"`) and one nav button (`data-v7-settings-nav="v7-controls"`). It is **searchable** by its own descriptor (`v7 controls`, `budget`, `hardware`, `watchdog`, plus Arabic keywords) and sits after System permissions in the DOM.

> **w202 compatibility choice:** the w202 suite pins `SETTINGS_SEARCH_SECTIONS` to 15, `SETTINGS_NAV_IDS` to exactly 20 entries, `SETTINGS_PANEL_IDS` to 3 and counts `[data-settings-nav]` to 20. V7 Controls is therefore intentionally **not** injected into those arrays. It uses a separate `v7ControlsMatch` flag and `data-v7-settings-nav` attribute. A V7-only query reports `1 matching settings panel`; old pinned query strings are unchanged (covered by tests).

`v7Controls` has no canonical `data-settings-section` attribute. Selecting its nav entry scrolls to + focuses the card and sets `aria-current="true"`; the scroll spy now chooses the destination whose card top is closest above the spy line and includes V7 (without this, Diagnostics stayed highlighted inside V7).

### Owner-only note

The card always shows an owner-only note. `ownerOnlyUiAllowed() === false` (a positively identified signed-in non-owner) skips **all** V7 requests and shows a blocked note; server 401/403 responses clear every section and show the same fail-closed owner state. No secrets, tokens, provider keys or prompt text are read or rendered; the copy only uses ids, counts, scopes, metric values and messages.

---

## 2. Routes actually used (all existing w215 routes)

| UI action | Request |
|---|---|
| Open Settings / Refresh / 15 s poll (only while Settings is the active view and the tab is visible) | `GET /api/v1/v7/status`, `GET /api/v1/v7/budget`, `GET /api/v1/v7/hardware`, `GET /api/v1/v7/watchdog?events=50` |
| Create hard limit | `POST /api/v1/v7/budget/limits` with `{scope, scopeId, [daily|monthly][Minor|Tokens|TimeMs], currency, label?}`; body never carries identity/spoof fields |
| Remove hard limit (native confirm first; cancel sends nothing) | `DELETE /api/v1/v7/budget/limits/:id` |
| Change hardware profile (Eco / Balanced / Performance) | `POST /api/v1/v7/hardware/profile` with `{profile}` |

No enforcement, approvals, reservation release or other invented routes were added. The four GETs run in parallel; **every successful or failed mutation re-reads all four GET routes** before the UI reflects state. There is no optimistic mutation: a failed POST/DELETE leaves the server state unchanged and paints the prior refreshed state plus the real error; an unexpected 2xx payload is rejected as invalid.

### Fail-closed states

- **401 / 403** → owner-only blocked state; all section data cleared; polling stopped; no forms/profile buttons.
- **404** → per-section Unsupported state (`data-v7-error-kind="unsupported"`), section data cleared, no controls for that section.
- **503** / `v7/state-unreadable` → per-section Unavailable state, section data cleared; other healthy sections stay visible; polling may recover.
- **Malformed/unexpected 200 payload** → per-section Invalid state; never rendered as values.
- **Network failure** → per-section reachable error message; no stale values.
- A failed refresh clears only that section’s previous data; it never keeps stale data looking live.
- `status.ok === false` / unreadable V7 state is surfaced as unavailable, not a fake all-clear.

---

## 3. Rendered content (only fields the routes expose)

| Section | Fields shown |
|---|---|
| Runtime overview (`GET /status`) | budget limit/outstanding counts, currency/timezone/revision, watchdog run/event counts + retry budget, hardware profile/evaluatedAt/lastError, `complete` false warning |
| Budget & hard limits (`GET /budget`) | currency, timezone, revision, snapshot `complete`, known committed amount (`measured/estimated/included`), tokens/time, unknown count (`unknown is never zero`), soft-limit/exhausted/overrun warnings from limit snapshots, outstanding unknown-cost scope warnings, each limit with state badge + per-metric `used + outstanding / effective cap / limit / headroom / remaining / ratio` progress bar, outstanding reservations (id, scope, reserved amount/tokens/time, category/pricing, created/expires/age/expired) |
| Create hard limit form | scope type (`account/workspace/project/team/provider/task/overnight_session`), scope id, metric (`amount/tokens/time`), window (`daily/monthly`), integer value, currency, optional label. Amount is **minor units** of the ledger currency with no FX conversion; server still validates real scope rows / currency / fields. |
| Hardware intelligence (`GET /hardware`) | requested profile, description, Eco/Balanced/Performance buttons (`aria-pressed`), fail-safe state/message, effective concurrency/CPU share/model budget vs profile caps, active/queued/slots, 12 metric rows driven by `availability` (`available` shows the real value; `unavailable` / `unknown` / not-reported never fabricate a value), unavailable/unknown/missing-required lists, throttle/recovery explanations with severity/kind/message, evaluation context, `profile.autoAdjusted` |
| Run watchdog (`GET /watchdog?events=50`) | run/event count, retry budget used/limit/remaining, last error / last prompt observation problem, runs sorted by last activity (up to 20 shown, count noted) with condition/action/side-effect/seq/heartbeat/progress tokens/retries/reassignments/reassignAllowed/checkpoint/ownership epoch, last 20 events (newest first) with seq/run/provider/detail, provider circuits, read-only scalar policy in a collapsed `<details>` |
| Enforcement status | only explicit runtime fields: hardware `policy.advisoryOnly` → **Advisory only (runtime field)**; budget/status/watchdog currently return no enforcement field → **Not reported by the runtime API**, never inferred as enforced. The note says absent fields are not evidence of enforcement. |

### Deliberate limits (do not overclaim)

- No scheduler enforcement is added or claimed. w215 documents budget caps and hardware limits as advisory / ledger gates and the watchdog as observation-only; the UI echoes that only where an explicit field exists (`hardware.policy.advisoryOnly`).
- No approvals inbox, reservation/reconcile/release/unknown-resolution, billing-permission, unattended-profile, threshold editing, model unload or watchdog kill/reassign action is added. Watchdog is read-only.
- The form creates **one metric/window per limit** (simple hard limit); update/replace and multiple metrics use the same API but are not exposed in this simple form. `reservedHeadroom*`, `softWarnRatio`, `maxChargeMinor`, `id` edits and custom reset timezone are not in the form.
- Amounts are integer minor units; no currency conversion or locale minor-unit guessing is done. A mismatched currency is rejected by the runtime and shown as an action error.
- Hardware metrics are shown only from `GET /hardware`; missing/unknown metrics stay honest. The live E2E injects deterministic host facts/jobs/model seams and leaves GPU absent → unavailable; the real host probe is not asserted.
- Polling is 15 s, only while `state.view === 'settings'`; leaving Settings clears the timer, and a hidden tab reschedules without fetching. A blocked owner state does not poll.
- w202's `SETTINGS_NAV_IDS` stays 20 and `[data-settings-nav]` stays 20 by design (V7 uses separate attributes). Nav count during an active V7-visible filter reports 21 possible destinations transparently; unfiltered text still reads the pinned `20 sections` while the separate V7 group is visible.
- Only HTML/VM desktop (1440×900) + mobile viewport (390×844) Chromium coverage; no real phone/screen reader/native WKWebView, no pixel-diff baseline. Live E2E's only non-2xx responses are the pre-existing `GET /api/v1/updates/status` 503s (counted/excluded; 3 on the final run).

---

## 4. Verification

| Command (from the worktree) | Result |
|---|---|
| `node --check apps/local-runtime/src/v3-client.js` | pass |
| `node --check apps/local-runtime/test/v7-controls-ui.test.js` / `…-live-e2e.test.js` | pass |
| `node --test apps/local-runtime/test/v7-controls-ui.test.js` | **7 tests, 7 pass, 0 fail** |
| `node --test apps/local-runtime/test/v64-capture-routes.test.js apps/local-runtime/test/v64-shares-ui.test.js apps/local-runtime/test/v65-models-marketplace.test.js apps/local-runtime/test/v65-settings-ux.test.js apps/local-runtime/test/v7-controls-ui.test.js` | 46 pass, 0 fail (includes the w202/capture/models static slices that pin the 20/15 counts and “no timers” blocks) |
| `node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js` | **tests 2282 · pass 2249 · fail 0 · cancelled 0 · skipped 33**, exit 0, ~73 s. Full-suite side effect on unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was reverted. |
| `SHALL_V7_CONTROLS_UI_E2E=1 SHALL_V7_CONTROLS_UI_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V7_CONTROLS_UI_E2E_EVIDENCE=reports/evidence/v7-controls-ui-live-e2e.json node --test --test-reporter=spec apps/local-runtime/test/v7-controls-live-e2e.test.js` | **1 test, 1 pass, 0 fail**; Chromium 161.0.8219.4; 4 screenshots; evidence `ok: true`; 0 page errors; only the baseline updates 503s (3) |
| Regression: `SHALL_V65_SETTINGS_UX_E2E=1 …` v65 settings live E2E (temp output paths) | **1 pass** after this change |
| Regression: `SHALL_V65_MODELS_MARKETPLACE_E2E=1 …` v65 models live E2E (temp output paths) | **1 pass** after this change |

### What the 7 VM tests cover

1. **Static** — real route strings, additive card/nav IDs, canonical 15 / legacy 20 / supplemental 3 unchanged, no invented enforcement endpoint, token-only responsive CSS.
2. **Nav/search** — V7 group visible and searchable, V7-only query text truthful, old pinned query strings (`logo motion`, `plugins`, unmatched) unaffected, selecting V7 focuses/activates and survives re-render, legacy counts stay 20.
3. **Load/render** — synchronous loading placeholders per section, real-shape fixture values in overview/budget/hardware/watchdog, unavailable GPU honesty, throttle explanation, fail-safe/unknown/missing-required rendering, enforcement “Advisory only” vs “Not reported”, owner note.
4. **Budget mutations** — exact `POST` body, integer validation sends nothing, success re-reads 4 GETs, failed POST does not mutate/render optimistically, cancel remove sends nothing, confirmed `DELETE` refreshes, unexpected 2xx rejected, exact token/time/monthly mapping.
5. **Hardware profile** — exact `{profile}` POST, refresh, current profile aria-pressed, reselect sends nothing, failed POST leaves prior profile (no optimistic switch), invalid profile sends nothing.
6. **Fail closed** — 403 / 401 owner block (no polling/forms), non-owner sends zero V7 requests, per-route 404 unsupported + 503 unavailable + malformed 200 invalid clear only their section, healthy section remains, fresh 200 recovers and clears errors.
7. **Polling/refresh** — one 15 s timer, callback re-reads exactly the four GETs, paints changed real state, reschedules, manual Refresh uses same load while preserving the form draft, stop clears the timer.

### Live E2E evidence (signed-in owner, real routes)

`reports/evidence/v7-controls-ui-live-e2e.json` records: sign-in via loopback IdP, 20 legacy nav entries + 1 V7 entry + 15 canonical cards, V7-only search/focus, `POST /budget/limits` 201 body `{scope:'workspace', scopeId:<real ws>, dailyMinor:1000, currency:'USD', label:'Live UI workspace cap'}`, then real reservation+reconcile+outstanding reservation producing a `warning` limit and visible outstanding row, real healthy→stalled watchdog observations producing `watchdog.retry_scheduled`, Refresh showing warnings/run/event, `POST /hardware/profile {profile:'eco'}` → runtime profile `eco` + effective `maxConcurrency: 1`, confirmed `DELETE` 200 removing the limit, mobile 390×844 collapsed nav/toggle/V7 nav focus with 0 horizontal overflow, and 0 page errors / 0 unexpected server or console errors.

Seam caveat: C2 host facts, jobs and loaded models are deterministic injected fixtures (GPU omitted/unavailable; one queued job; one idle managed model); budget ledger, profile persistence, watchdog state and all route/auth behavior are real temp-runtime code.

---

## 5. Integration notes

- Only `v3-client.js` / `v3-style.css` overlap with other frontend work. The V7 block is self-contained and starts after `renderSettings()` so the w202/capture/shares static source slices keep their previous boundaries. Keep it out of those slices when rebasing.
- `SETTINGS_NAV_IDS`, `SETTINGS_NAV_GROUPS`, `SETTINGS_PANEL_SEARCH`, `SETTINGS_PANEL_IDS` and the canonical 15-section descriptors were **not** modified. The V7 nav is appended in `settingsNavHtml` as a separate group/attribute and its active state stays in `settingsActiveSectionId` (`'v7-controls'`).
- `filterSettingsSections` gained `v7ControlsMatch`; existing fields/shape are additive. `settingsSearchStatusText` includes V7 only in the panel-only branch; existing pinned strings still pass.
- The scroll-spy algorithm now selects the closest section top rather than last-in-nav-order and includes V7; re-run the w202 live E2E if other cards are reordered.
- Handoff to integrator: inspect `git diff --stat`, run the targeted suites and live E2E above, then merge `swarm/v7-ui`; no worktree/server processes were left running. Final commit SHA is the HEAD of `swarm/v7-ui` reported with this handoff.
