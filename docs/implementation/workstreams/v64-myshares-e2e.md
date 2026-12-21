# V6.4 A06 — recipient my-shares live E2E (real Chromium, two accounts, empty → active → revoked)

**Worker:** `w101-myshares-e2e` · **Branch:** `swarm/v64-myshares-e2e`
**Worktree:** `.worktrees/worker-101-myshares-e2e` · **Base:** `0562148`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-myshares-e2e`
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4) on a temp runtime/SQLite file with the auth gate configured and the gated loopback test IdP. **Not merged, not pushed.**

> **Headline:** the merged `GET /api/v1/shares/mine` + Settings "Shared with me" tab now run end to end in a real browser. B signs in with no grant, opens Settings → Sharing & access → "Shared with me" and sees the honest empty state from a real `200 {shares:[]}`; A then creates an exact-account `read` workspace share for B through the owner Settings UI; B's already-open tab refreshes to the ACTIVE row (resource type/id, actions, expiry, state, grantor, share id; no revoke/audit control, no anchor); B's attempts to use the owner revoke/list/audit routes are `403 shares/forbidden`; A revokes with a reason + confirm; B refreshes and the `includeInactive=true` row is REVOKED; B's real access is gone (workspace/project reads denied, lists empty, reload shows Route unavailable).
>
> **One real v3-client defect was found and fixed:** for a signed-in account with **no workspace** (a fresh recipient before any grant, or a recipient after its only share was revoked), the gear opens Settings with `state.auth.settingsOpen` while `state.view` stays the `'chat'` getter default. `handleViewClick` swallowed the click (`if (state.view === 'chat') return;` ran before the settings branch) and `renderShareSettings()` only rendered for `state.view === 'settings'`. Clicking "Shared with me" in that state sent **no request and painted nothing** — no loading, no empty state, no list. Fixed in `v3-client.js` only; no CSS change was needed.

## 1. Scope files (only these changed)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | **Real-defect fix (2 lines + comment):** (a) `handleViewClick` no longer returns on `state.view === 'chat'` when `state.auth.settingsOpen` is true; (b) `renderShareSettings()` also renders Settings for a signed-in, non-blocked `settingsOpen` screen. Routed Settings (`state.view === 'settings'`) is unchanged. |
| `apps/local-runtime/test/v64-myshares-live-e2e.test.js` | **NEW** opt-in E2E (default skip with reason): real headless Chromium, temp runtime + temp SQLite file (real migrations through 0064), configured auth gate, gated loopback test IdP, two verified accounts, real `/api/v1/shares/mine` + owner share routes — no fetch mocks. |
| `reports/evidence/v64-myshares-live-e2e-2026-12-22.json` | Machine-readable run record written by the passing run (`ok:true`): every check, the observed `/shares/mine` GETs, defect, console accounting, limits. |
| `reports/screenshots/v64-myshares-live-e2e-b-empty.png` | B's empty "Shared with me" state (Active 0 / 0 received). |
| `reports/screenshots/v64-myshares-live-e2e-owner-share-created.png` | Owner A's active share row after create (grantor side). |
| `reports/screenshots/v64-myshares-live-e2e-b-shared-with-me-active.png` | B's ACTIVE row: workspace type/id, `View read`, expiry, grantor, share id. |
| `reports/screenshots/v64-myshares-live-e2e-owner-revoked.png` | Owner A's REVOKED row after confirm revoke. |
| `reports/screenshots/v64-myshares-live-e2e-b-shared-with-me-revoked.png` | B's `includeInactive=true` REVOKED row after refresh (Active 0 / Revoked 1). |
| `reports/screenshots/v64-myshares-live-e2e-b-access-gone.png` | B's Route unavailable screen after reload — no shared workspace left. |
| `docs/implementation/workstreams/v64-myshares-e2e.md` | This handoff. |

**Not changed:** `apps/local-runtime/src/app.js`, `apps/local-runtime/src/v3-style.css`, migrations, `packages/shall-product/src/resourceShares.js`, `v64-my-shares.test.js`, other tests/docs, package manifests or lockfiles. No dependency install; `node_modules` was copied untracked from the sibling worktree only so the relative `@shall/*` workspace symlinks resolve inside this worktree (no lockfile change).

## 2. How to reproduce

```bash
# from the repo root of this worktree
SHALL_V64_MYSHARES_E2E=1 \
SHALL_V64_MYSHARES_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V64_MYSHARES_E2E_EVIDENCE=reports/evidence/v64-myshares-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-myshares-live-e2e.test.js
# ✔ V6.4 recipient my-shares live E2E … (6–7 s) · tests 1 · pass 1 · fail 0 · skipped 0

# default mode is an opt-in skip with the reason (no Playwright dependency needed for the default suite)
node --test apps/local-runtime/test/v64-myshares-live-e2e.test.js
# ﹣ … # opt-in live recipient my-shares E2E: set SHALL_V64_MYSHARES_E2E=1 · skipped 1
```

The env knobs are `SHALL_V64_MYSHARES_E2E`, `SHALL_V64_MYSHARES_E2E_SCREENSHOT_DIR`,
`SHALL_V64_MYSHARES_E2E_EVIDENCE`, `SHALL_PLAYWRIGHT_CORE_PATH`. `playwright-core` resolves from the
repo-root dependency (`1.66.1`); the test also checks the historical `/tmp/w47-pw` path. It clears every
`SHALL_*` env key for the duration (restored in `finally`), reserves an ephemeral loopback port via `net`,
uses a fresh `mkdtemp` data dir + temp SQLite file + temp initialized update root, and deletes the temp
dir on exit. It never touches the owner runtime, owner data dir, or an owner port.

The auth seam is the gated loopback test IdP: `SHALL_TEST_ONLY_IDP=1` only while constructing
`startLoopbackTestIdentityProvider`, then `SHALL_AUTH_TEST_IDP=1` + `SHALL_AUTH_TEST_DATA=1` +
`SHALL_GOOGLE_*` env + `createApp({ authTestIdp: idp })`; the same permissive test-only seam as
`v64-shares-api.test.js` / `v64-shares-live-e2e.test.js`.

## 3. What the browser run verifies

| Step | Real observation (passing run) |
|---|---|
| Migration head + share schema | `schema_migrations` head = `0064_v64_resource_shares`; `0062_v64_accounts_identity` present; `shall_resource_shares` + `shall_resource_share_audit` exist. |
| Pre-grant API state | Migration head, two loopback-IdP-linked accounts (A = owner bootstrap user, B = second user in its own org, same tenant), real sessions. B's `GET /api/v1/workspaces` → `[]`; B's `GET /api/v1/shares/mine?includeInactive=true` → 200 `{shares:[]}`. |
| B signs in with no grant | Second browser context → real `/api/v1/auth/google/start` (page origin) → loopback IdP `test_user=1` → callback → `/v3`; `#v3-account-button` shows `W101 Shares Recipient`; session cookie `shall_web_session` is HttpOnly. No workspace is available yet. |
| Empty state initial (live UI) | Gear → Settings renders in the `settingsOpen` (no-nav) path → Sharing & access card visible → click **Shared with me** → exactly one real `GET /api/v1/shares/mine?includeInactive=true` (no `accountId` param, no body), 200 `{shares:[]}`, `cache-control: no-store` → `[data-my-share-empty]` shows “No shares have been granted to your account…”, counts `Active 0 … 0 received`; the mine panel exposes exactly one button (`refresh-mine`), zero revoke controls, zero audit controls, zero anchors, zero inputs; owner panel hidden, mine panel visible, `aria-selected=true`. Screenshot `…-b-empty.png`. **This step failed before the fix (see §4).** |
| A signs in via UI | First browser context: click the real **Sign in** button → `POST /api/v1/auth/google/start` → loopback IdP authorize → callback → `/v3`; `#v3-account-button` shows `W101 Shares Owner`; session cookie HttpOnly. Opens `/v3?workspaceId=<ws>&…&projectId=<p1>` and waits for the real workspace sidebar selection. |
| A opens Settings → Sharing & access | Gear → `#v3-share-section` visible, title `Sharing & access`, owner tab `aria-selected=true`, owner panel visible, mine panel hidden. **Use current workspace** → real `GET /api/v1/shares?resourceType=workspace&resourceId=<ws>&includeInactive=true` → 200 `{shares:[]}`, `no-store`; list shows `Active 0`. |
| A creates the exact-account read share | Fill B's exact account id, keep only the `read` checkbox, set a `datetime-local` future expiry → **Create share** → real `POST /api/v1/shares` 201 + `no-store`. Request body keys exactly `accountId, resourceType, resourceId, actions, expiresAt`; `accountId` = B's verified account id; `resourceType=workspace`; `resourceId=<ws>`; `actions=['read']`; future ISO expiry; response `share.createdBy` = A's verified account id, same tenant, `active:true`, `revokedAt:null`, share id matches `/^share_[0-9a-f]+$/` (not a bearer token). Owner list row `data-share-state="active"` with notice; screenshot `…-owner-share-created.png`. |
| B refreshes the already-open tab | Click `refresh-mine` → real `GET /api/v1/shares/mine?includeInactive=true` 200 + `no-store` with exactly one share for B's own account (grantor A). Row `data-my-share-id=<id>` / `data-my-share-state="active"` shows: resource type label `Workspace` + code `workspace`; resource id `<ws>`; actions `View` + `read`; `Expiry:` + exact ISO; `Active` badge; `Granted to your account by <A account id>`; share id. Counts `Active 1`, `1 received`. Mine panel: exactly 1 button (refresh), 0 `[data-share-revoke]` / `[data-share-revoke-panel]` / `[data-share-revoke-confirm]` / `[data-share-audit]`, 0 anchors inside both the mine panel and `#v3-share-section`, received row has 0 button/anchor. Screenshot `…-b-shared-with-me-active.png`. |
| B cannot use owner revoke | With B's real browser session cookies: `POST /api/v1/shares/<id>/revoke {reason}` → **403 `shares/forbidden`**; `GET /api/v1/shares?...includeInactive=true` → 403 `shares/forbidden`; `GET /api/v1/shares/audit?shareId=<id>` → 403 `shares/forbidden`. SQLite after the attempts: the share row still has `revoked_at IS NULL`; audit rows for the share still exactly 1 (the create). |
| B's access before revoke | `GET /api/v1/workspaces` → ids exactly `[ws]`; `GET /api/v1/workspaces/<ws>` → 200; `GET /api/v1/projects` → ids exactly `[p1]`; `GET /api/v1/projects/<p1>/context` → 200 `project.id=p1`. B then navigates the real shared workspace route (`#v3-input` visible, sidebar workspace = `<ws>`), opens Settings from the gear (now a routed visit), clicks **Shared with me** → real `includeInactive=true` GET → active row again. |
| A revokes via UI | Owner page (owner list still loaded) → **Revoke…** → inline confirm → fill reason `w101 live e2e — access no longer needed` → **Confirm revoke** → real `POST /api/v1/shares/<id>/revoke` body exactly `{reason}` → 200 + `no-store`; response `share.active=false`, `revokedAt` set; owner row `data-share-state="revoked"`. Screenshot `…-owner-revoked.png`. |
| B refresh shows Revoked (includeInactive) | Click `refresh-mine` → real `GET /api/v1/shares/mine?includeInactive=true` 200 + `no-store` with the same share now `active:false`, `revokedAt` = owner revoke time. Row `data-my-share-state="revoked"`, `[data-my-share-state-label="revoked"]` badge, text `Revoked …`, share id + expiry still shown; counts `Active 0`, `Revoked 1`, `1 received`; still 1 button, 0 revoke/audit controls, 0 anchors. Screenshot `…-b-shared-with-me-revoked.png`. |
| B default list excludes revoked | `GET /api/v1/shares/mine` (no query) → 200 `{shares:[]}`; `GET /api/v1/shares/mine?includeInactive=true` → 200 with the one revoked row (`active:false`, same `revokedAt`). |
| B access gone | B's next requests: `GET /api/v1/projects/<p1>/context` → 404 `authz/not-found`; `GET /api/v1/workspaces/<ws>` → 404; `GET /api/v1/workspaces` → `[]`; `GET /api/v1/projects` → `[]`; owner audit → still 403. `pageB.reload()` → **Route unavailable** (“Workspace … is not available for this route.”), 0 workspace options, 0 project entries, shared workspace/project names gone. Screenshot `…-b-access-gone.png`. |
| Request/response accounting | 4 observed `GET /api/v1/shares/mine` responses: all 200, all `no-store`, all `{shares:[…]}` only, query always `?includeInactive=true`, never an `accountId` param, null request body, share state sequence `[] → active → active → revoked`. Observed create POST 201 and revoke POST 200 match the UI bodies; no response body has a `token/secret/password/hash` key or a session-token/client-secret value. |
| Secret hygiene | No session cookie value (both contexts) and no `SHALL_GOOGLE_CLIENT_SECRET` value appears in either page's DOM or localStorage; evidence JSON is written only after a self-check that none of the collected secrets is present. |

### Console accounting (honest)

- Owner: 0 page errors, 0 console errors, 0 HTTP errors. One optional in-flight background refresh
  (`GET /api/v1/plugins/adapters/status`) is aborted by the route change (`net::ERR_ABORTED`) — a
  navigation abort, not a failed request; it is recorded in the evidence, not hidden.
- Recipient: 0 page errors, 0 failed/aborted requests; Chromium logs 10 expected `403 GET` resource
  errors (optional workspace-scoped refreshes: models, workforce/roles, permissions/status, inbox,
  plugins/adapters/status, updates/status). These are pre-existing broader per-principal UI behaviour
  not covered by the read-only share and are recorded as a limit, not claimed as a clean console.
  No `/api/v1/shares/mine` request failed or returned a non-200.

## 4. Real defect found and fixed

**Defect (`apps/local-runtime/src/v3-client.js`): the "Shared with me" tab is inert for a signed-in
account with no workspace.**

- **When:** a recipient who has no grant yet (initial empty state) or whose only share was revoked
  cannot route to `/v3?workspaceId=…`. Its gear → Settings still renders via the signed-in
  `state.auth.settingsOpen` path, but `state.view` stays the `'chat'` getter default (`nav` is `null`).
- **What was wrong:**
  1. `handleViewClick` hit `if (state.view === 'chat') return;` **before** the
     `if (state.view === 'settings' || state.auth.settingsOpen)` branch — so every Settings click was
     swallowed: the "Shared with me" tab called `switchShareTab` never, and **no
     `GET /api/v1/shares/mine` was ever sent**.
  2. `renderShareSettings()` only re-rendered for `state.view === 'settings'`, so even a state change
     driven from elsewhere could not paint the loading/list state in the `settingsOpen` screen.
- **Evidence before fix:** the first live run timed out waiting for the `/api/v1/shares/mine` response
  after clicking `#v3-share-tab-mine` in the initial no-workspace recipient state
  (`page.waitForResponse: Timeout 30000ms exceeded`); no request was observed.
- **Fix:** `handleViewClick` now returns on `state.view === 'chat'` only when
  `!state.auth.settingsOpen`; `renderShareSettings()` now also renders Settings when
  `state.auth.settingsOpen && !state.auth.blocked` (the routed `state.view === 'settings'` path is
  unchanged). No markup/CSS change.
- **Re-verified live:** the same test now gets the real `200 {shares:[]}` empty state, then the same
  open tab refreshes to ACTIVE and, after A's revoke, to REVOKED — for an account with no workspace
  route. `v64-my-shares.test.js` (8 tests) and the full local-runtime suite stay green.
- **Not changed / observed but left alone:** the wider no-workspace Settings screen still has other
  pre-existing `state.view === 'settings'` gates (e.g. the settings-search input filter at
  `handleViewChange`). They are outside the my-shares slice and were not touched; only the
  click-dispatch early return and `renderShareSettings` (which the recipient tab needs) were fixed.

## 5. Verification run (this worktree, 2026-12-22)

- `node --check src/v3-client.js`, `node --check test/v64-myshares-live-e2e.test.js` → pass.
- Live: `SHALL_V64_MYSHARES_E2E=1 SHALL_V64_MYSHARES_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V64_MYSHARES_E2E_EVIDENCE=reports/evidence/v64-myshares-live-e2e-2026-12-22.json node --test --test-reporter=spec apps/local-runtime/test/v64-myshares-live-e2e.test.js`
  → **tests 1 · pass 1 · fail 0 · skipped 0** (Chromium 161.0.8219.4, ~6.4 s).
- Default (no env): `node --test apps/local-runtime/test/v64-myshares-live-e2e.test.js`
  → **skipped 1** (`opt-in live recipient my-shares E2E: set SHALL_V64_MYSHARES_E2E=1`).
- `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` → **tests 695 · pass 685 ·
  fail 0 · skipped 10 · exit 0** (~121 s, log `/tmp/w101-local-runtime.log`). The 10 skips are the 9
  pre-existing opt-in live/package gates plus this new `SHALL_V64_MYSHARES_E2E` test; none is a
  regression.
- `v64-my-shares.test.js` → **8 tests · 8 pass · 0 fail** (run before and as part of the suite).
- Root `npm test` (all workspaces, log `/tmp/w101-root-test.log`) → **tests 1583 · pass 1571 · fail 0 ·
  skipped 12 · exit 0**. Skips = the 10 local-runtime opt-in gates (incl. the new my-shares E2E) +
  1 `@shall/shall-plugins` optional env skip + 1 `@shall/shall-product` optional skip; all pre-existing
  except the new opt-in test.
- Dependencies: none installed, lockfile unchanged. `node_modules` was copied untracked from the
  sibling worktree (relative `@shall/*` symlinks resolve inside this worktree).

## 6. Evidence artifacts

- `reports/evidence/v64-myshares-live-e2e-2026-12-22.json` — `ok:true`, browser version, temp runtime
  port + migration head + share tables, accounts, resources, `checks.initialApiState`,
  `signInRecipientB`, `emptyStateInitial`, `signInOwnerA`, `ownerCreateShare`, `recipientListActive`,
  `recipientCannotUseOwnerRevoke`, `recipientAccessBeforeRevoke`, `ownerRevoke`,
  `recipientListAfterRevoke`, `recipientAccessAfterRevoke`, `secretHygiene`, `observedMineResponses`,
  `console`, `defectsFoundAndFixed`, `screenshots`, `limits`.
- 6 screenshots listed in §1 (1440-wide viewport; the card captures temporarily use 1440×1500 to fit
  the whole card — width stays 1440; all other captures are 1440×900).

## 7. Limits / honest non-claims

- Headless Chromium 1440-wide only (900×1440 viewport, 1440×1500 for full-card captures); no mobile
  width, physical display, screen reader, VoiceOver or native WKWebView pass.
- Both identities are the gated loopback test IdP accounts (not live Google sign-in); all data is
  synthetic and lives in a fresh temp SQLite file/data dir. No owner runtime/data was used or changed.
- The share is workspace-scoped with the `read` action and a far-future expiry; expiry-driven state is
  left to `v64-my-shares.test.js` (injected clock). Revocation is shown through the UI.
- The empty-state UI visit happens in the signed-in Settings-open path with no workspace (the exact
  state in which the fixed defect manifests); the active/revoked UI visit also happens after a normal
  routed boot of the shared workspace. Both paths are covered.
- `includeInactive=true` is requested by the client on every `/shares/mine` read by design, so the
  recipient view shows active + revoked history; the default (active-only) list is asserted via API.
- Received shares are read-only: no revoke/audit/accept/re-share control exists in the mine panel; only
  the resource owner can revoke (server authority unchanged; B's owner-route attempts are 403).
- No pagination (local SQLite scale); `GET /api/v1/shares/mine` returns the account's full history with
  `includeInactive=true`.
- A read-only recipient's page still performs optional workspace-scoped background refreshes not
  covered by the read grant and Chromium logs their 403s (recorded above; no page errors; shared
  read paths are 200). The owner page has one navigation-aborted optional refresh, recorded.
- No merge or push; branch only. Commit SHA is `git log -1 --format=%H` on `swarm/v64-myshares-e2e`
  and is reported in the Lead-completion message.

## 8. Integration notes for the Lead

- The defect fix is **required** for the recipient tab to work in the no-workspace state (initial
  empty state and post-revoke Settings re-entry). Keep both hunks together with the my-shares UI.
- Do not weaken the early-return condition to ignore `settingsOpen`; the routed Settings path
  (`state.view === 'settings'`) and all existing owner-flow tests stay unchanged by the fix.
- The new test is opt-in via `SHALL_V64_MYSHARES_E2E=1` and defaults to a skip with reason; it needs
  `playwright-core` from the repo-root dependency and a cached Chromium. It only uses a temp runtime,
  temp SQLite file and loopback IdP; no owner data or port.
