# V6.4 §5 — shares live E2E (real Chromium, two accounts, real share/revoke + audit)

**Worker:** `w97-shares-e2e` · **Branch:** `swarm/v64-shares-e2e`
**Worktree:** `.worktrees/worker-97-shares-e2e` · **Base:** `659d33d`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-shares-e2e`
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT · LIVE_BROWSER_VERIFIED (headless Chromium 161.0.8219.4) on a temp runtime/SQLite file with the auth gate configured and the gated loopback test IdP. **Not merged, not pushed.**

> **Headline:** the merged Settings → Sharing & access UI now runs end to end in a real browser against the merged w95 share API: owner A loads the current workspace's shares, creates an exact-account `read` workspace share for B (read action + future expiry), sees the active list, gets the real 409 envelope rendered correctly, reads the create audit event, revokes with a reason + confirm, and sees the revoked row + create/revoke audit trail. B signs in in a second browser context, sees ONLY the shared workspace/project and can read it, cannot write or read the unshared workspace/project (403/404) or manage shares (403), and loses access on the very next request after A revokes. **One real v3-client defect was found and fixed: the client expected the audit response to be `{entries}`; the real w95 response is `{shareId, events}`.**

## 1. Scope files (only these changed)

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | Fix the real w95 audit response mismatch: `loadShareAudit()` reads `{shareId, events}` (events first), still tolerating the legacy `{entries}` shape the w96 VM mocks use. Comment above the share block corrected to `{shareId, events}`. **No other client change was needed.** |
| `apps/local-runtime/test/v64-shares-live-e2e.test.js` | **NEW** opt-in E2E: real Chromium, temp runtime + temp SQLite file (real migrations through 0064), configured auth gate, gated loopback test IdP (two verified accounts), real `/api/v1/shares` routes — no fetch mocks. |
| `reports/evidence/v64-shares-live-e2e-2026-12-22.json` | Machine-readable run record written by the passing run (checks, API shapes, defect, limits, console accounting). |
| `reports/screenshots/v64-shares-live-e2e-*.png` | 5 screenshots: owner duplicate-conflict error, owner active share + audit create event, B's shared-only sidebar, owner revoked list + create/revoke audit, B's route-unavailable screen after revoke. |
| `docs/implementation/workstreams/v64-shares-e2e.md` | This handoff. |

No edits to `app.js`, migrations, `v3-style.css`, other tests, other docs, package manifests or lockfiles. `npm ci --ignore-scripts` installed the existing lockfile dependencies in the worktree (node_modules untracked); no lockfile change.

## 2. How to reproduce

```bash
# from the repo root of this worktree
SHALL_V64_SHARES_E2E=1 \
SHALL_V64_SHARES_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V64_SHARES_E2E_EVIDENCE=reports/evidence/v64-shares-live-e2e-2026-12-22.json \
node --test --test-reporter=spec apps/local-runtime/test/v64-shares-live-e2e.test.js
# ✔ V6.4 shares live E2E … (3–6 s) · tests 1 · pass 1 · fail 0 · skipped 0

# default mode is an opt-in skip with the reason (no Playwright dependency needed to run the default suite)
node --test apps/local-runtime/test/v64-shares-live-e2e.test.js
# ﹣ … # opt-in live shares E2E: set SHALL_V64_SHARES_E2E=1 · skipped 1
```

`playwright-core` resolves from the repo-root dependency (1.66.1 in the lockfile); `SHALL_PLAYWRIGHT_CORE_PATH` may override it (the test also checks the historical `/tmp/w47-pw` path). The test clears every `SHALL_*` env key for the duration (restored in `finally`), reserves an ephemeral loopback port via `net`, uses a fresh `mkdtemp` data dir + temp SQLite file + temp initialized update root, and deletes the temp dir on exit. It never touches the owner runtime, owner data dir, or an owner port.

The auth seam is the gated loopback test IdP: `SHALL_TEST_ONLY_IDP=1` only while constructing `startLoopbackTestIdentityProvider`, then `SHALL_AUTH_TEST_IDP=1` + `SHALL_AUTH_TEST_DATA=1` + `SHALL_GOOGLE_*` env + `createApp({ authTestIdp: idp })`; the same permissive test-only seam as `v64-shares-api.test.js` / `v65-connections-live-e2e.test.js`.

## 3. What the browser run verifies

| Step | Real observation (passing run) |
|---|---|
| Migration head + share schema | `schema_migrations` head = `0064_v64_resource_shares`; `0062_v64_accounts_identity` present; `shall_resource_shares` + `shall_resource_share_audit` exist. |
| Signed-out boot | `/v3` shows the real auth landing “Sign in to open your workspace” (auth gate configured). |
| Owner A sign-in | Click the real **Sign in** button → `POST /api/v1/auth/google/start` → loopback IdP authorize → callback → `/v3`; `#v3-account-button` shows `W97 Shares Owner`; the `shall_web_session` cookie is HttpOnly. (Separate real sessions: browser UI sign-in for A, loopback `test_user=1` sign-in for B.) |
| Settings search | `#v3-settings-search` = `sharing` → status **`1 of 16 sections`**, `#v3-share-section` visible, title `Sharing & access`; clearing restores the card. |
| Load current workspace | Click **Use current workspace** → real `GET /api/v1/shares?resourceType=workspace&resourceId=<ws>&includeInactive=true` → 200 `{shares:[]}`, `cache-control: no-store`; the list shows `Active 0`. |
| Create share via UI | Fill B's exact account id, keep only the `read` checkbox, set `datetime-local` expiry 2030-01-02T03:04 → **Create share** → real `POST /api/v1/shares` 201 + `no-store`. Request body keys exactly `accountId, resourceType, resourceId, actions, expiresAt`; `accountId` = B's verified account id; `actions=['read']`; expiry is a future ISO. Response `share`: `createdBy` = A's verified account id, `tenantId` = A's tenant, `active:true`, `revokedAt:null`, `expiresAt` = the sent ISO, share id matches `/^share_[0-9a-f]+$/` (not a bearer token). |
| Active list | The reloaded list row is `data-share-state="active"`: shows B's exact account id, share id, `read`, expiry ISO, creator id; counts `Active 1 / Expired 0 / Revoked 0 / 1 recorded`; notice `Share created for <B account> (<share id>)`. |
| Real error envelope | Duplicate **Create share** for the same B + workspace → real `409 {error, code:'shares/already-exists', details:{shareId}}`; the UI renders **HTTP 409**, the code `shares/already-exists`, the conflict copy and `Existing share: <share id>` (from `details.shareId`) — confirming `api()`'s `error.data` maps the w95 `{error,code,details}` shape to `shareErrorInfo()` without a code change. |
| Audit create | Click **Audit trail** → real `GET /api/v1/shares/audit?shareId=<id>&limit=50` 200 `{shareId, events}` (`no-store`). `events[0]` = `share_created`, `accountId` = B's account, `actorAccountId` = A's verified account, `resourceType=workspace`, `resourceId=<ws>`, `detail.actions=['read']`, `detail.expiresAt=<share expiry>`. **The UI now renders `Share created`, the actor account id, the entry id, actions and expiry** — before the fix it showed “The runtime returned an unexpected audit response. No entries are shown.” |
| B's sidebar (second browser context) | B signs in through the same loopback IdP (`test_user=1`) and opens the shared route. `#v3-sidebar-workspace` options = **only** the shared workspace (`W97 Shared Workspace`), selected; `#v3-sidebar-project` options = `All projects` + **only** `W97 Shared Project`, selected; `[data-sidebar-id^="project:"]` = only `project:<p1>`; neither unshared workspace nor unshared project name appears in the sidebar. Screenshot `…-b-shared.png`. |
| B's API seam (real session cookies) | `GET /api/v1/workspaces` → ids exactly `[ws]`; `GET /api/v1/projects` → ids exactly `[p1]`; page-origin `GET /api/v1/projects/<p1>/context` 200 with `project.id=p1`; `GET /api/v1/prompts?projectId=<p1>` 200 total 1 (`pr_w97_shared`); `GET /api/v1/workspaces/<ws>` 200. |
| B cannot write | `POST /api/v1/prompts` with B's real session on the shared project → **404 `authz/not-found`**; `prompt_runs` count for p1 unchanged (1). |
| B cannot see/read unshared | `GET /api/v1/workspaces/<w2>` → **404 `authz/not-found`**; `GET /api/v1/projects/<p3>/context` → **404 `authz/not-found`**; `GET /api/v1/projects?workspaceId=<w2>` → 404; B's unscoped lists contain only shared ids. |
| B cannot re-share/manage | `GET /api/v1/shares?...` with B's read-only session → **403 `shares/forbidden`**. |
| Owner revoke | Click **Revoke…** → inline confirmation; fill reason `w97 live e2e — access no longer needed` → **Confirm revoke** → real `POST /api/v1/shares/<id>/revoke` body exactly `{reason}` → 200 `no-store`; response `share.active=false`, `revokedAt` set. UI list reloads with history: row `data-share-state="revoked"`, no revoke button, counts `Active 0 … Revoked 1`; open audit reloads and shows `share_created` then `share_revoked` (oldest first) with the reason and owner actor id. |
| Server state after revoke | Owner default list = `[]`; `includeInactive=true` = the one revoked row (`active:false`, same `revokedAt`); audit `events` = `['share_created','share_revoked']`; revoke reason + actor account id asserted from the API body. |
| B loses access immediately | **Next** request with B's same session: project context → **404 `authz/not-found`**, shared workspace → **404**, `/api/v1/workspaces` → `[]`, `/api/v1/projects` → `[]`, audit → 403. `pageB.reload()` shows **Route unavailable** (“Workspace … is not available for this route.”), 0 workspace options, 0 project entries, and the shared workspace/project names are gone. Screenshot `…-b-after-revoke.png`. |
| Secret / public-link hygiene | No session cookie value and no `SHALL_GOOGLE_CLIENT_SECRET` value appears in either page's DOM or localStorage; no `/api/v1/shares` response body contains a `token/secret/password/hash` key or the session tokens/client secret; the create/revoke request bodies contain only the documented keys; `#v3-share-section` has **0 anchors** and its copy says **“no public links”** (no link/invite/wildcard control). Share ids are `share_<hex>` and are not credentials (only the exact account + session is authorized). All observed share responses were `cache-control: no-store`. |

### Console accounting (honest)

- Owner: 0 page errors; the only console/HTTP error is the deliberate duplicate-create **409** probe (Chromium logs the resource status; no JS exception).
- B while the grant is active: 0 page errors; shared workspace/project reads are 200. The existing optional workspace-scoped background refreshes (models, workforce/roles, conversations, permissions/status, inbox, plugins/adapters/status) are not covered by the read-only share and the server returns **403** for them. Chromium logs those denied resource reads (8 before revoke in the recorded run); this is not part of the shares read path and is recorded as a limit, not claimed as clean console.
- After revoke: further background refreshes are denied (403, same endpoints) and B's route reload shows the honest recovery screen; 0 page errors.

## 4. Real defect found and fixed

1. **Audit response shape mismatch (`apps/local-runtime/src/v3-client.js`).**
   - **Defect:** w96 `loadShareAudit()` required `result.entries`; the merged w95 `GET /api/v1/shares/audit` returns `{ shareId, events }`. In the real browser, a successful audit read was rejected as “The runtime returned an unexpected audit response. No entries are shown.”
   - **Evidence before fix:** the first live run failed at the audit-panel wait after the real 200 `{shareId, events}` response (test run log: timed out waiting for `audit panel renders the real events[0] share_created entry`); the w95 API test already asserts the `{shareId, events}` shape.
   - **Fix:** accept `result.events` first (real contract) and keep accepting `result.entries` so the existing w96 VM mocks stay green. Corrected the contract comment.
   - **Re-verified live:** audit panel renders `share_created` before revoke and `share_created` → `share_revoked` after revoke, with actor/account ids, actions, expiry and revoke reason.
2. **Error envelope (`{error, code, details}`) — no defect found.** `api()` puts the parsed body on `error.data`; `shareErrorInfo()` reads `data.code` / `data.details.shareId`, which matches w95. Verified live via the real duplicate 409 rendering HTTP 409 + `shares/already-exists` + existing share id.
3. **No other UI/API field mismatch observed** for list `{shares}`, create `{share}`, revoke `{share}`, ShareView fields, or `cache-control: no-store`.

## 5. Verification run (this worktree, 2026-12-22)

- `node --check apps/local-runtime/src/v3-client.js`, `node --check apps/local-runtime/test/v64-shares-live-e2e.test.js` → pass.
- `SHALL_V64_SHARES_E2E=1 SHALL_V64_SHARES_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V64_SHARES_E2E_EVIDENCE=reports/evidence/v64-shares-live-e2e-2026-12-22.json node --test --test-reporter=spec apps/local-runtime/test/v64-shares-live-e2e.test.js`
  → **tests 1 · pass 1 · fail 0 · skipped 0** (Chromium 161.0.8219.4, ~3–6 s).
- Default (no env): `node --test apps/local-runtime/test/v64-shares-live-e2e.test.js` → **skipped 1** (`opt-in live shares E2E: set SHALL_V64_SHARES_E2E=1`).
- `node --test apps/local-runtime/test/v64-shares-ui.test.js apps/local-runtime/test/v64-shares-api.test.js` → **tests 14 · pass 14 · fail 0**.
- `cd apps/local-runtime && npm test` → **tests 681 · pass 672 · fail 0 · skipped 9 · exit 0** (~43 s). The 9 skips are the pre-existing opt-in gates plus this new `SHALL_V64_SHARES_E2E` test; none is a regression.
- Dependencies: `npm ci --ignore-scripts --no-audit --no-fund` in the worktree (lockfile unchanged); root `playwright-core` 1.66.1 + cached Chromium used.

## 6. Evidence artifacts

- `reports/evidence/v64-shares-live-e2e-2026-12-22.json` — `ok:true`, browser version, temp runtime port/migration head, both account ids, resource ids, `checks.signInOwnerA`, `settingsSearch`, `loadedShares`, `createShare` (request body + ShareView), `duplicateConflict`, `auditCreate`, `ownerSecretHygiene`, `signInRecipientB`, `bSidebarAfterGrant`, `bSeamAfterGrant`, `revoke`, `ownerListAfterRevoke`, `bAfterRevoke`, `observedShareResponses` (request bodies/status/response keys/no-store), `console`, `defectsFoundAndFixed`, `limits`.
- `reports/screenshots/v64-shares-live-e2e-owner-share-active.png` — active share row (B's exact account id, share id, View/read, expiry, creator) + the rendered `Share created` audit entry.
- `reports/screenshots/v64-shares-live-e2e-owner-duplicate-conflict.png` — real HTTP 409 / `shares/already-exists` / `Existing share: <id>` / conflict copy.
- `reports/screenshots/v64-shares-live-e2e-b-shared.png` — B's sidebar with only `W97 Shared Workspace` / `W97 Shared Project` and the shared project's chat screen.
- `reports/screenshots/v64-shares-live-e2e-owner-revoked-audit.png` — revoked row (`Active 0`, `Revoked 1`, no revoke button) + `Share created` then `Share revoked` with the reason and actor id.
- `reports/screenshots/v64-shares-live-e2e-b-after-revoke.png` — B's `Route unavailable` screen after reload, empty sidebar.

## 7. Limits / honest non-claims

- Headless Chromium 1440×900 only; no physical display, screen reader, VoiceOver or native WKWebView pass.
- Both identities are the gated loopback test IdP accounts (not live Google sign-in); all data is synthetic and lives in a fresh temp SQLite file/data dir. No owner runtime/data was used or changed.
- The share is workspace-scoped with the `read` action and a far-future expiry; expiry-driven access loss is left to `v64-shares-api.test.js` (which uses the injected clock). In-place edit does not exist (revoke + create).
- A read-only recipient's page still performs optional workspace-scoped background refreshes not covered by the read grant, which return 403 (recorded above). This is pre-existing broader per-principal UI behavior; the shared workspace/project read paths asserted here are 200. No v3-client change was attempted for it because it is outside this workstream's share field-mismatch scope.
- The `entries` acceptance is kept only for compatibility with the w96 VM mocks; the live contract is `{shareId, events}`. A future cleanup can make the client strictly `events` and update `v64-shares-ui.test.js` in the same change.
- No merge or push; branch only. Commit SHA is reported in the Lead-completion message and is `git log -1 --format=%H` on `swarm/v64-shares-e2e`.
