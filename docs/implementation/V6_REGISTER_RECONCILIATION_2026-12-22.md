# V6.4 / V6.5 acceptance register reconciliation — 2026-12-22

**As of:** 2026-12-22 (Asia/Dubai) · **Baseline:** `01fabc8c0c28544c6c575df48e70db09f94936c7` (`01fabc8`) · **Branch/worktree:** `swarm/v65-register-audit` / `.worktrees/worker-91-register-audit` · **Timeline:** tree `tree-4f4d64d567ae884a`, task `v65-register-audit`.

**Scope:** documentation only — this note plus edits to `V6_4_ACCEPTANCE_REGISTER.md`, `V6_5_ACCEPTANCE_REGISTER.md` and `V6_OWNER_REPORT.md`. No code, test, build or evidence file was changed; `CURRENT_CHECKPOINT.md` was not edited.

**Inputs:** `V6_ACCEPTANCE_AUDIT_2026-12-22.md` (independent audit at `85732fe`), `CURRENT_CHECKPOINT.md` CP-236–CP-238, the w70 / w77 / w82-follow-up / w84 / w85 / w86 / w88 workstream handoffs, the evidence JSONs under `reports/evidence/`, the test files at `01fabc8`, and a default-suite run at `01fabc8` for this reconciliation.

## 1. Result at a glance

The registers now state the audit's evidence position. No status was widened beyond the audit; the only status changes are the three audit-driven promotions (`U01`, `U02`, `O04` Pending → Partial) and one audit-driven downgrade (`Inline queue` Passed\* → Partial). `D01` remains **Passed\*** with its caveats; there is no unconditional V6.4 Passed row, and V6.5 still has **0 fully Passed categories**.

| Scope | Rows | Passed | Passed\* | Partial | Pending | Blocked |
|---|---:|---:|---:|---:|---:|---:|
| V6.4 acceptance (A/D/U/O) | 30 | 0 | 1 (D01) | 18 | 8 | 3 |
| V6.5 acceptance categories | 9 | 0 | 0 | 6 | 3 | 0 |
| V6.5 plugin matrix | 40 | 5 (machine-local) | 0 | 0 | 35 | 0 |
| **Total** | **79** | **5** | **1** | **24** | **46** | **3** |

- **6/79 rows meet their full requirement as audited** (the 5 plugin rows only on this machine, plus D01 with `*`); 73/79 do not.
- **V6.4 = 30:** Passed\* 1 + Partial 18 + Pending 8 + Blocked 3. By area: A 6 Partial / 2 Pending / 2 Blocked; D 1 Passed\* / 4 Partial / 3 Pending; U 4 Partial / 2 Pending; O 4 Partial / 1 Pending / 1 Blocked. These counts exactly match the 30 rows in the register.
- **V6.5 categories = 9:** Partial 6 (Inline queue, Goals, Plugin inventory, Browser authentication, Local tools, Navigation and appearance) + Pending 3 (Concurrency, Isolation, Recovery).
- **Plugins = 40:** 5 Live verified (machine-local) + 35 Configuration required. **Live verified:** 12 Docker, 36 Git, 37 Playwright, 38 SQLite, 40 Ollama. The other 35 rows are configuration-required (33 SaaS fixture-only, Kubernetes with no current context, Blender with no executable).

## 2. What changed in the documents

| Document / row | Before | After (at `01fabc8`) | Basis |
|---|---|---|---|
| V6.4 header | Baseline `f5e00a6`; "No V6.4 row is Passed yet" (contradicted D01 `Passed*` in the same table) | Baseline `01fabc8`; explicit **0 Passed, 1 Passed\*, 18 Partial, 8 Pending, 3 Blocked** | audit summary table; row count re-added: 1+18+8+3=30 |
| V6.4 A03 | "UI w47 pending" | w47 account UI merged (mocked-auth Chrome smoke; not a live Google path); status stays Partial | CP-212; audit row A03 |
| V6.4 A08 | "no device/provider removal UI" | device revoke button (`data-revoke-device` → `/api/v1/devices/:id/revoke`) and provider Disconnect/revocation UI exist (w82; live in w84 Connections E2E); status stays Partial | `v3-client.js`; `v65-connection-ui.test.js` 11; `v65-connections-live-e2e-2026-12-22.json`; audit row A08 |
| V6.4 D06 | Owner host-log stat assertion failed at HEAD line 1242 | 2 always-on contract + 1 opt-in E2E **3/3 pass** (64.6 s); refreshed evidence; audit-fixed assertion is now a leak-marker delta check (w70 `2071f53`) | refreshed `v64-channel-isolation-2026-12-21.json` (generated 2026-12-21T22:02:41Z, verdict pass), CP-237/238, w70 handoff |
| V6.4 D08 | "no app UI/HTTP/host wiring" | HTTP API (8) + update center UI (22) + w85 real Chromium E2E **3/3 pass** exist; **no real app-bundle updater/install built** (temp managed install + local candidate + schema 1→1; no downloader/signature/network); status stays Partial | `v64-updates-apply-e2e-2026-12-22.json` ok, 9 screenshots; audit row D08; `docs/implementation/workstreams/v64-updates-apply-e2e.md` |
| V6.4 U01 | Pending — "Not built" | **Partial** — w57 quick chat static/source-contract 9 tests; no live hotkey/focus/conflict observation | audit row U01; `v65-native-dock-quickchat.test.js` |
| V6.4 U02 | Pending — "Dock actions not built" | **Partial** — w40 menu-bar 9 static + w57 Dock menu 9 static; no live click | audit row U02; `v63-native-menubar.test.js`, `v65-native-dock-quickchat.test.js` |
| V6.4 U04 | Pending — "Not built" | **Pending** (unchanged) — text now records w66 pure `capturePolicy` 22 tests and that the module is not referenced from runtime/native; no UI/host wiring, no real Finder/screenshot flow | audit row U04; grep at `01fabc8` |
| V6.4 O03 | text implied only w88 tests | **Partial** — w88 pure `repairPlanner.js` 34 tests merged; no HTTP route/collector/executor/UI/live fault injection; **w89 repair API pending** (worktree at `01fabc8`, 0 commits ahead) | audit row O03; `v64-repair-planner.test.js` 34; `repairPlanner.js` not referenced in `app.js` |
| V6.4 O04 | Pending — "Not built" | **Partial** — w63 core 17 + w71 API 12 tests exist; w86 emergency UI **13 VM tests** merged; **no real browser/native/mobile E2E** | audit row O04; `v64-emergency-ui.test.js` 13; `docs/implementation/workstreams/v64-emergency-ui.md` |
| V6.4 O06 | "Full suite 958 green baseline" | **1506 tests / 1498 pass / 0 fail / 8 skipped** at `01fabc8`; six acceptance-critical opt-ins are skipped by default; w77/w84/w85 live passes and the post-audit Escape/channel fixes recorded | this reconciliation's suite run (44.6 s); audit row O06; CP-238 |
| V6.4 "Honest release questions" | 7 baseline answers (pre-w44/w47/w56/w85) | Retitled "(answers at 01fabc8)" and rewritten to the observed state: D01 Passed\* only, real Google missing, Dock pin unobserved, temp-update rollback only | rows D01/D02/D08/A02/U06/A04/A05/O05 + audit |
| V6.5 header | Integration `9fd9d35`; no category counts | Baseline `01fabc8`; **9 categories: 0 Passed, 0 Passed\*, 6 Partial, 3 Pending**; plugin counts and machine-local caveat kept | audit summary |
| V6.5 Inline queue | **Passed\*** | **Partial** (audit downgrade): live ordering/edit/delete/send-now/Goal proof exists, but no stream/transcript assertion; draft retention VM-only; deterministic gate worker; 1440 only | audit claim 1; audit row Inline queue; `v65-queue-browser-e2e-2026-12-22.json` |
| V6.5 Concurrency | Pending (no evidence text) | Pending — records API idempotency/revision guards and absence of race/restart/reconnect/ambiguous-outcome E2E | audit row Concurrency |
| V6.5 Goals | Missing "history" from the gap list | Missing **complete/archive/history** route; same Partial status | audit row Goals |
| V6.5 Plugin inventory | count text only | adds w77 live pass + machine-local caveat + no workspace-restriction/disable-pending proof | audit row Plugin inventory |
| V6.5 Browser authentication | "denied callback return code follow-up" | denied return now renders the denied banner from the allow-listed `pluginConnectionCode` (w84 follow-up `a2bdfce`, CP-236); real Chromium pass evidence; no real vendor OAuth/Keychain | `v65-connections-live-e2e-2026-12-22.json`; audit row Browser authentication |
| V6.5 Local tools | pointed at the failing live run | post-w82 Escape fix (`45c47f3`/`6750067`) restores the live UI pass; CP-238 records `SHALL_V65_LIVE_UI_E2E=1` 1/1 pass (13.4 s) in main; limits stay | CP-238; `v65-connection-ui.md` follow-up; audit row Local tools |
| V6.5 Isolation / Recovery | bare Pending | Pending — adjacent evidence listed, explicit missing matrix/state-restore proof | audit rows Isolation/Recovery |
| V6.5 Navigation and appearance | "live E2E rerun pass" | cites w77 evidence (20:33:26Z, ok, 10 screenshots), post-w82 Escape fix, CP-238 rerun; notes committed JSON remains the w77 pass; limits stay (no screen-reader/VoiceOver/native/idle/high-zoom) | `v65-live-ui-e2e-2026-12-21.json`; CP-238 |
| V6.5 matrix note | "At baseline all are Pending audit — 0 live verified" | **5 Live verified (machine-local) / 35 Configuration required**; UI renders Blender as missing-dependency (5 ready / 34 config-required / 1 missing-dependency); live = this machine only | audit claim 4; evidence JSON; catalog at `01fabc8` |
| V6.5 row 37 Playwright | default `missing_tool` wording | default runtime resolves pinned **playwright-core 1.66.1** + cached Chromium **1260**; `v65-playwright-live.test.js` **4/4** live probes; fresh machine needs Chromium install | CP-225/w75; audit row 37 |
| V6_OWNER_REPORT | Date 2026-12-21; no reconciliation entry; CP-235 said "opt-in E2Es pass in main" | Date 2026-12-22 + baseline `01fabc8`; reconciliation snapshot bullet; CP-235 statement corrected to the scoped live passes; CP-237 intermediate 1505/1497/8 marked superseded by 1506/1498/8 | audit claim 3; CP-238; this reconciliation |

## 3. Row-by-row — V6.4 acceptance (30)

Status is the reconciled value at `01fabc8`. "audit" = `V6_ACCEPTANCE_AUDIT_2026-12-22.md` section "V6.4 acceptance rows".

| ID | Reconciled | Evidence at `01fabc8` / reference |
|---|---|---|
| A01 | Partial | w47 account UI 18 (mocked-auth + Chrome smoke); `v64-auth-ui-live-idp-smoke-2026-12-21.json` ok (gated loopback IdP → signed-in `org_owner`, 0 errors); loopback only, no real Google, no full native/keyboard matrix |
| A02 | Blocked | no live Google evidence; `SHALL_GOOGLE_*` placeholders; needs owner OAuth client/secret/redirect + real account + native observation |
| A03 | Partial | `authIdentity.test.js` 14; `v64-auth-runtime.test.js` 11 (denial/expiry/state/binding/nonce/signature/unknown identity); `v64-auth-route-gate.test.js` 4; no real Google/offline live path; w47 account UI exists (mocked) |
| A04 | Partial | `accountMigration.test.js` 12; migration 0062; `AccountMigrationService` constructed (`app.js:629`); `v64-owner-pre-migration-backup-2026-12-21.json`; **no HTTP owner-proof/link route or UI**, no live-IdP migration, no real owner data migrated |
| A05 | Partial | `v64-auth-route-gate.test.js` 4 (signed-out 401, locked 423, revoked/expired 401; second org-owner denied 17 owner reads + own-org control); `principalAuthorization.test.js` 15; only workspaces/projects/prompts/goals + plugin owner state wired; other APIs owner-only default-deny; no sharing/membership model |
| A06 | Pending | no share/invite route, table or stream; route gate is owner-only; membership/share UI and C-excluded proof unbuilt |
| A07 | Partial | `v64-account-ui.test.js` 18 (auth epoch clears DOM/memory, rejects late responses); `v64-auth-route-gate.test.js` 4; no real two-account mid-stream/detached/job browser test; real Google absent |
| A08 | Partial | `v64-auth-sessions.test.js` 5; `v64-account-ui.test.js` 18; `v65-connection-ui.test.js` 11; `v65-connections-live-e2e.test.js` 1 (Disconnect removes vault credential, history); device revoke button exists; **no single real-browser lock→reload→re-auth/recovery E2E**, no real Google re-auth |
| A09 | Pending | no per-user execution isolation found; gate covers HTTP resources only |
| A10 | Blocked | remote-relay pairing tests 26; physical phone/cellular + identity-bound remote session pending; no real Google account for denial |
| D01 | **Passed\*** | `v64-stable-package-cold.test.js` opt-in **2/2 pass at HEAD** (29.3 s); `v64-stable-package-cold-2026-12-21.json` verdict pass (temp HOME, port 58869, PATH no node, checkout deleted, one host+bundled runtime, clean quit); `v64-final-dmg-2026-12-22.json`. Caveats: ad-hoc signed/no notarization; temp HOME not `/Applications`; DOM/screenshot from separate headless Chrome, not native WKWebView capture; one arch. **Kept Passed\*, not upgraded.** |
| D02 | Partial | CP-233 text: installed Stable in `~/Applications`, quit → LaunchServices cold reopen → one host/runtime; no evidence JSON for that reopen; test uses `open -n`; **actual Dock pin is still the old Chrome shortcut and never clicked** |
| D03 | Partial | `ops-cli.test.js` 6; `v63-runtime-profile.test.js` 3; native host/menu statics 9+9; `v65-native-dock-quickchat.test.js` 9 static; remote-relay 26; no real rapid-click/Dock+relay combined run |
| D04 | Pending | static host contracts 9+9; D01 full-quit → LaunchServices reopen; no interactive Cmd+W/hide/minimize/reopen, active-task dialog, cancel/checkpoint-at-quit or background-settings observation |
| D05 | Pending | `startupPolicy.test.js` 15 pure; no `SMAppService`/login-item code in `ShallHost.swift`; no real sign-in start |
| D06 | Partial | w70 channel isolation **3/3 pass** (2 contract + opt-in E2E, 64.6 s); refreshed `v64-channel-isolation-2026-12-21.json` (2026-12-21T22:02:41Z, verdict pass): distinct profiles/ports/DBs/PIDs/logs, synthetic cross-channel 404, independent quit/restart, owner 3995 untouched; audit-fixed leak-marker delta assertion. **Not verified:** Keychain, pins, login items, scheduler/lease/timer state, Swift prefs, WKWebView stores |
| D07 | Pending | `startupPolicy.test.js` 15 pure (crash backoff/breaker); Swift host has only manual restart; no auto-recovery/backoff wiring, no crash-loop test |
| D08 | Partial | `v64-updates.test.js` 18; `v65-plugin-update-api.test.js` 8; `v64-update-center-ui.test.js` 22; `v64-updates-apply-e2e.test.js` **3/3** (2 always-on + live, evidence ok, 9 screenshots): apply 1.0.0→1.1.0, rollback restores 1.0.0, owner data byte-identical, activeTasks blocks, consent token absent. **No downloader/signature/network, no real app-bundle updater/install**; schema 1→1 only; active task seeded in temp DB with scheduler off; headless 1440 |
| U01 | **Partial** (was Pending) | `v65-native-dock-quickchat.test.js` 9 static/source-contract (Carbon hotkey opt-in default off, presets, conflict-failure note, lock/sleep close, previous-app restore, 4000-char cap, loopback only); Swift compiled to temp bundle; **no live hotkey press/conflict-registration/panel focus** |
| U02 | **Partial** (was Pending) | `v63-native-menubar.test.js` 9 static; `v65-native-dock-quickchat.test.js` 9 static (Dock destinations, fail-closed auth/recent projects, one WKWebView, pause visibly disabled); **no live Dock/menu click; no realistic job/locked/no-account observation** |
| U03 | Partial | `notificationPolicy.test.js` 36 pure; `v64-native-notifications.test.js` 7 (Swift compiled with UserNotifications; opt-in only, no launch request, generic title-only, single timer, same-window click, withdraw); no live macOS permission/banner/click/lock-screen; policy 36-test module **not wired** into host |
| U04 | Pending | `capturePolicy.test.js` 22 pure (off by default; 9 Finder + 6 screenshot actions; preview/consent/permission/redaction state machine); not referenced from runtime/native (grep); no UI/host wiring, no real Finder/screenshot flow |
| U05 | Pending | single WKWebView asserted by `v63-native-host-static.test.js` 9; no multi-window/split/detach/restore code |
| U06 | Partial | `v64-account-ui.test.js` 18; `v65-sidebar-ui.test.js` 10; `v65-rtl-settings-ui.test.js` 5; `v65-shell-quick-controls.test.js` 6; live E2E pass after Escape fix (CP-238); V6.2 settings registry not wired; account content English only; no full light/dark/Arabic/large-text matrix; no screen-reader/VoiceOver |
| O01 | Pending | no outbox implementation found (grep); V6.2 queue tests exist; auth/outbox/offline reconnect/dedupe unbuilt |
| O02 | Partial | `resourceProfiles.test.js` 16 pure (8 profiles, caps/hysteresis/cooldown, owned idle model release, AC keep-awake); not referenced from runtime; no live power facts |
| O03 | Partial | `v63-diagnostics-api.test.js` 5 read-only; `v5-health-repairs-api.test.js` 2 prior repair plan/apply/rollback (default off); w85 update E2E 3 (owner data unchanged, tokens absent); **w88 `repairPlanner.js` 34 pure tests merged**; no HTTP route/collector/executor/UI/live fault injection; **w89 pending** |
| O04 | **Partial** (was Pending) | `emergencyControl.test.js` 17 + `v64-emergency-api.test.js` 12 (7 controls/scopes, DB freeze, pending→confirmed→resume, idempotency, tenant isolation); **w86 emergency UI 13 VM tests** (topbar/account menu/palette, active-stop banner, 7-control panel, confirm/reconcile/acknowledge/resume/audit/effects, auth/lock/reset); **VM with mocked fetch only — no real browser/native/mobile E2E; degraded-UI reachability unverified** |
| O05 | Blocked | remote-relay QR/pairing tests 26; identity-bound remote session pending; no physical phone/cellular session tested |
| O06 | Partial | default suite **1506 / 1498 pass / 0 fail / 8 skipped** at `01fabc8`; six acceptance-critical opt-ins skipped by default; w77 live UI, w84 Connections, w85 Updates live Chromium passes; post-audit Escape/channel fixes recorded; 7-viewport/native matrix pending |

## 4. Row-by-row — V6.5 acceptance categories (9)

| Category | Reconciled | Evidence at `01fabc8` / reference |
|---|---|---|
| Inline queue | **Partial** (audit downgrade from Passed\*) | `v65-queue-browser-e2e.test.js` 1/1 pass (12.5 s, 13 screenshots; `v65-queue-browser-e2e-2026-12-22.json` ok): ordering, edit 409→retry rev 3, delete/Undo, Send-now→Parallel fork, Goal Draft→Activate→Pause→Resume, 50% progress/proof. **Missing:** stream/transcript assertion; draft retention VM-only (`v65-queue-goals-ui.test.js:907`); deterministic gate worker (no model/network); 1440 desktop only; opt-in |
| Concurrency | Pending | API-level idempotency/revision guards (`v65-goals-queue-api.test.js` 9; browser edit conflict); no double-click, mobile-vs-desktop race, restart-dispatch, reconnect or ambiguous-outcome E2E |
| Goals | Partial | `v65-queue-browser-e2e.test.js` Goal path pass; `v65-goals-queue-api.test.js` 9; `goals.test.js` 17; `v65-queue-goals-ui.test.js` 15; 50% progress + proof rendered. Missing: complete/archive/history route; no real model round; evidence/verify API only |
| Plugin inventory | Partial | `v65-catalog.test.js` 11 (40 entries); `v65-saas-adapters.test.js` 13; `v65-local-adapters.test.js` 10; w68/w77 live UI pass 40 cards / 8 groups; **5/40 live verified (machine-local)**, 35 configuration-required, 0 simulated-only; icons not bundled; no per-plugin workspace restriction/disable-pending proof |
| Browser authentication | Partial | `v65-connections-live-e2e.test.js` 1/1 pass (4.0 s, 7 screenshots; `v65-connections-live-e2e-2026-12-22.json` ok): loopback IdP → PKCE → callback → Connected/default badge → Disconnect/revocation → replay/wrong-state → binding-only; 18 secrets absent. w84 follow-up: denied return renders denied banner via allow-listed code. **No real vendor OAuth or login Keychain**; revocation instructions only; two simultaneous flows and refresh/reconnect beyond memory not verified |
| Local tools | Partial | `v65-playwright-live.test.js` 4/4 (1.66.1, cached Chromium 1260, real HTTP/file probes); `v65-local-adapters.test.js` 10; w68/w77 live tools picker (2 real git tools enabled via API); post-Escape-fix live UI pass CP-238. Missing: full cross-mode/workspace restriction enforcement; disable-pending-call; 35 config-required plugins |
| Isolation | Pending | adjacent: route gate 4 + `principalAuthorization.test.js` 15 + plugin owner-scope tests; no similar-name two-account/workspace/provider-account matrix over search, notifications, tools, history, drafts |
| Navigation and appearance | Partial | `v65-sidebar-model.test.js` 16; `v65-sidebar-ui.test.js` 10; `v65-rtl-settings-ui.test.js` 5; `v65-logo-motion.test.js` 15; `v65-shell-quick-controls.test.js` 6; w77 live pass `v65-live-ui-e2e-2026-12-21.json` (20:33:26Z, ok, 10 screenshots; grouped sidebar, one aria-current, mobile 390 drawer, reduced motion); post-w82 Escape fix + CP-238 rerun pass. Missing: screen-reader/VoiceOver, native WKWebView, idle usage, high zoom; body copy English |
| Recovery | Pending | adjacent: `v65-provider-persist.test.js` 9; D01 LaunchServices cold launch (not pinned Dock); w70 channel quit/restart pass; no combined full quit → Dock-pinned reopen restoring user/window/workspace/mode/drafts/queue/Goals/verified connection state with one runtime/no duplicate callbacks |

## 5. Row-by-row — V6.5 plugin matrix (40)

Counts at `01fabc8`: **5 Live verified (machine-local) / 35 Configuration required**. `ICON_PACK.bundled=false`. "Fixture" means request-builder/parser fixtures (`v65-saas-adapters.test.js` 13, or local stub branches) — not a working integration. The 33 SaaS rows had no live credential or live call; Kubernetes had no current context; Blender had no executable on PATH. Full per-row fixture detail is in the register and the audit's plugin section.

| # | Plugin | Status | Reference / gap at `01fabc8` |
|---:|---|---|---|
| 01 | Amazon Web Services (AWS) | Configuration required | no AWS credential; fixture STS `identity.verify`, `lambda.list`; SigV4 fixture |
| 02 | Google Cloud (GCP) | Configuration required | no OAuth token; fixture `userinfo`, `run.services.list` |
| 03 | Microsoft Azure | Configuration required | no ARM token; fixture subscriptions / `resourceGroups.list` |
| 04 | Huawei Cloud | Configuration required | no token; X-Auth-Token only, AK/SK signing not implemented |
| 05 | Cloudflare | Configuration required | no API token; fixture token verify, `zones.list` |
| 06 | DigitalOcean | Configuration required | no token; fixture account, `droplets.list` |
| 07 | GitHub | Configuration required | no token; fixture `/user`, `repos.list`, `pulls.summary` |
| 08 | GitLab | Configuration required | no token; fixture `/api/v4/user`, `projects.list`, `pipelines.list` |
| 09 | Bitbucket | Configuration required | no token; fixture `/2.0/user`, `repositories.list` |
| 10 | Azure DevOps | Configuration required | no PAT; no zero-param health probe; fixture projects/builds |
| 11 | CircleCI | Configuration required | no token; fixture `/api/v2/me`, `pipelines.recent` |
| 12 | Docker | **Live verified** (machine-local) | `v65-local-adapters.test.js` live branch: docker info 29.9.3, `engine.info` + `containers.list` limit 2 (4 total, labels/env absent); missing binary → `missing_tool`; daemon-dependent |
| 13 | Kubernetes | Configuration required | kubectl 1.36.1, **no current context** → `configuration_required`; stub-kubectl contexts/deployments fixture |
| 14 | Vercel | Configuration required | no token; fixture `/v2/user`, `deployments.latest` |
| 15 | Netlify | Configuration required | no token; fixture `/api/v1/user`, `sites.list` |
| 16 | HCP Terraform | Configuration required | no token; no zero-param health probe; fixture `runs.latest` |
| 17 | Jira | Configuration required | no OAuth/API token; fixture myself, `issues.search`, projects |
| 18 | Linear | Configuration required | no API key; fixture viewer, `issues.assigned` |
| 19 | Asana | Configuration required | no token; fixture `/users/me`, `tasks.list` |
| 20 | Trello | Configuration required | no key/token; fixture `/1/members/me`, `board.view` |
| 21 | Figma | Configuration required | no token; fixture `/v1/me`, `file.metadata` |
| 22 | Slack | Configuration required | no token; fixture `auth.test`, conversations/search, `ok:false` mapping |
| 23 | Microsoft Teams | Configuration required | no Graph token; fixture `/me`, `teams.list` |
| 24 | Discord | Configuration required | no bot token; fixture `/users/@me`, `guilds.list` |
| 25 | Gmail | Configuration required | no OAuth token; fixture profile, `messages.search` metadata (bodies not requested) |
| 26 | Google Calendar | Configuration required | no OAuth token; fixture calendarList, `events.upcoming` |
| 27 | Google Drive | Configuration required | no OAuth token; fixture `/about`, `files.search` |
| 28 | OneDrive | Configuration required | no Graph token; fixture `/me/drive`, `children.list` |
| 29 | Dropbox | Configuration required | no token; fixture account, `folders.list` |
| 30 | Notion | Configuration required | no token; fixture `/users/me`, search, pages.get + blocks |
| 31 | Confluence | Configuration required | no OAuth/API token; fixture user, `pages.search`, pages.get excerpt |
| 32 | Sentry | Configuration required | no auth token; fixture organizations, `issues.list` |
| 33 | Grafana | Configuration required | no service token; fixture `/api/user`, `dashboards.search` |
| 34 | Datadog | Configuration required | no API/application keys; fixture validate, `monitors.list` |
| 35 | Dynatrace | Configuration required | no API token; fixture problems probe/list |
| 36 | Git | **Live verified** (machine-local) | `v65-local-adapters.test.js` real temp repo: status, diff, staged diff, maxBytes truncation, policy/symlink denial; git 2.54.0; local read-only tool |
| 37 | Playwright | **Live verified** (machine-local) | `v65-playwright-live.test.js` 4/4: pinned `playwright-core` 1.66.1, cached Chromium 1260, real HTTP + file probes, screenshot; fresh machine needs Chromium install; row text refreshed |
| 38 | SQLite | **Live verified** (machine-local) | `v65-local-adapters.test.js`: `node:sqlite` Node v24.15.0, read-only temp DB, schema parsed, row data absent, invalid file/policy refusal |
| 39 | Blender | Configuration required | no Blender executable on PATH → `missing_tool` + remedy (UI shows missing-dependency); stub-executable args/marker fixture; **no real Blender was run** |
| 40 | Ollama | **Live verified** (machine-local) | `v65-local-adapters.test.js` live branch: Ollama 0.40.25, 4 models on 127.0.0.1:11434, `models.list`, loopback-only policy; unreachable → `configuration_required` |

## 6. Post-audit changes checked at `01fabc8`

The audit was written at `85732fe`; the integration tip moved to `01fabc8` before this reconciliation. Changes read and checked:

| Commit | Change | What it changes in the registers |
|---|---|---|
| `be67a92` / `e04548d` | independent audit merged (`V6_ACCEPTANCE_AUDIT_2026-12-22.md`) | source of this reconciliation; its rows stay the evidence judgement at `85732fe` |
| `2f5ab58` / `88b5861` | w86 emergency controls UI merged: 13 VM tests; topbar, account menu, palette, active-stop banner, 7-control panel; `v3-client.js` + `v3-style.css` additive | **O04** Pending → Partial; **no live browser/native E2E** |
| `bb62d75` / `4c57ab6` | w88 pure safe repair planner merged: `apps/local-runtime/src/repairPlanner.js` + 34 tests; not referenced from `app.js` (grep) | **O03** text: planner exists, **no HTTP/executor/UI/live fault injection**; **w89 pending** |
| `2071f53` / `024b3a2` + `c6e26cf` | w70 channel-isolation test fix: over-strict owner host-log stat equality → leak-marker delta check; evidence regenerated (`generatedAt` 2026-12-21T22:02:41.570Z, `verdict: pass`); 2 contract + 1 opt-in E2E pass | **D06** text refreshed; **Partial** kept (Keychain/pins/login/scheduler/prefs/WKWebView unverified) |
| `a2bdfce` / `f32b62a` | w84 follow-up: failed callback return link appends allow-listed `pluginConnectionCode`; denied return shows denied banner | **Browser authentication** row text; still no real vendor OAuth |
| `45c47f3` / `6750067` + `8848de5` | w82 follow-up: provider detail refresh updates only `[data-plugin-connection-panel]` (focus stays in `#v3-view`, Escape removes `#shall-pd-detail`); +1 VM regression (`v65-connection-ui.test.js` now 11) | removes the fresh live-UI failure that the audit measured; **no status widened** |
| `01fabc8` | docs: CP-238 records `SHALL_V65_LIVE_UI_E2E=1` **1/1 pass (13.4 s)** and `SHALL_V65_CONNECTIONS_E2E=1` **1/1 pass (4.2 s)** in main; `SHALL_V64_CHANNEL_ISOLATION=1` 3/3; full suite 1506/1498/8 | **O06**, Navigation, Local tools rows; **reports were restored after the run**, so no refreshed evidence JSON was committed by it |

**Unchanged at `01fabc8` (no post-audit evidence):** real Google OAuth client/account and native observation (A02 Blocked); real vendor OAuth/log-in Keychain (Browser authentication Partial); physical phone/cellular (A10/O05 Blocked); actual pinned-Dock click (D02 Partial); macOS notification permission/banner/click (U03 Partial); Finder/screenshot permissions (U04 Pending); screen-reader/VoiceOver, native WKWebView, idle/high-zoom (U06/Navigation Partial); notarization (D01 Passed\* only); real app-bundle updater/downloader/signature (D08 Partial); per-user execution isolation (A09 Pending); sharing/membership (A06 Pending); outbox/offline reconnect (O01 Pending).

**Pending work visible in worktrees, not evidence:** `worker-89-repair-api` (`swarm/v64-repair-api`) and `worker-90-emergency-e2e` (`swarm/v64-emergency-e2e`) both sit at `01fabc8` with **0 commits ahead**. The O03 HTTP/executor and an O04 browser/native E2E are not present at this baseline and are not counted.

## 7. Audit call-outs — disposition

| Audit call-out (at `85732fe`) | Disposition in this reconciliation |
|---|---|
| 1. "Inline queue — Passed*" not supported by the row's proof | Inline queue **downgraded to Partial** in V6.5 register with the missing items named |
| 2. stale "live sidebar E2E rerun pass"; Escape regression at HEAD | code fixed in `45c47f3`/`6750067`; CP-238 records fresh main pass; register cites w77 evidence JSON (20:33:26Z) and notes the committed JSON was not refreshed; **no status widened** |
| 3. "opt-in E2Es pass in main" overstated; six opt-ins skipped by default | V6_OWNER_REPORT CP-235 claim corrected to the two live passes actually evidenced; V6.4 O06 lists the six skipped opt-ins; default suite count re-verified |
| 4. 5/40 live is machine-local; Blender card differs | header + matrix note state **5 Live verified (machine-local) / 35 Configuration required**, environment dependence, no SaaS credential; UI missing-dependency presentation recorded |
| 5. real Google login never exercised | **A02 Blocked** kept; A01/A03/A07/A08 remain Partial; no "signed in with Google" real claim in the registers |
| 6. actual Dock pin never observed | **D02 Partial** kept; "old Chrome shortcut / manual re-pin" wording kept |
| 7. native permission / screen-reader / WKWebView not observed | U03 Partial / U04 Pending kept; no screen-reader or native WKWebView claim added |
| 8. emergency UI pending w86 | **O04 Pending → Partial**, w86 13 VM tests named; **no live browser/native evidence claimed** |
| 9. update-flow limits | **D08** text replaced: UI/API/E2E exist, **real app-bundle updater not built**, temp managed install/local candidate/schema 1→1, headless 1440 |
| 10. D06 owner-log assertion | assertion fixed + evidence regenerated; live 3/3; **D06 stays Partial** for unverified Keychain/pins/login/scheduler/prefs/WKWebView |
| 11. D01 "Passed*" caveats | **D01 remains Passed\*** with ad-hoc/no-notarization/temp-HOME/headless-DOM/one-arch caveats; no upgrade |
| 12. stale register text list | all listed lines fixed (V6.4 header, D08, U01, U02, U04, O04, A08; V6.5 integration SHA + live-pass claim), plus A03 "UI w47 pending" and the matrix "0 live verified" baseline line |

## 8. Verification run and limits

**Run for this reconciliation (default suite, `01fabc8`, worktree `worker-91-register-audit`):**

```
node --test apps/local-runtime/test/*.test.js packages/*/test/*.test.js
→ tests 1506 · pass 1498 · fail 0 · skipped 8 · exit 0 · 44.6 s (Node v24.15.0)
```

**Targeted counts re-checked by grep at `01fabc8`:** `v64-emergency-ui` 13, `v64-repair-planner` 34, `v65-connection-ui` 11, `v64-emergency-api` 12, `v63-diagnostics-api` 5, `v5-health-repairs-api` 2, `v65-native-dock-quickchat` 9, `v63-native-menubar` 9, `capturePolicy` 22. `repairPlanner` has no reference in `app.js`. `v3-client.js` has `data-revoke-device` → `/api/v1/devices/:id/revoke` and provider Disconnect.

**Limits:**

- This is a documentary/code/test reconciliation, not a new independent audit. It re-ran only the default suite; it did **not** re-run the six opt-in E2Es, native GUI flows, a physical phone, real provider credentials or a Dock-pin click.
- The fresh post-Escape-fix live UI pass and the fresh Connections pass are recorded in CP-238 and the `v65-connection-ui.md` follow-up, with reports restored after the run. The committed `v65-live-ui-e2e-2026-12-21.json` is still w77's 20:33:26Z pass (pre-w82); the committed `v65-connections-live-e2e-2026-12-22.json` is the 21:50:53Z w84 pass. A future re-audit should save fresh evidence JSONs rather than cite the checkpoint text alone.
- Plugin "Live verified" rows are machine-local and environment-dependent: Docker/Ollama only prove live when their local daemon/server answers (a stopped one leaves the suite green with the static catalog claim); Playwright needs cached Chromium; git/SQLite are local read-only tools. The 33 SaaS rows have no live credential or call; icon artwork is not bundled.
- **No overclaim:** real Google sign-in, real vendor OAuth, real login Keychain, physical phone/cellular, actual Dock pin, notarization, native WKWebView capture, screen-reader/VoiceOver/high-zoom/idle, real app-bundle update/install and per-user execution isolation remain unverified.
- Pending worktrees (`worker-89-repair-api`, `worker-90-emergency-e2e`) are at `01fabc8` with no commits ahead and are not evidence.

## 9. Evidence pointers

- Registers: `docs/implementation/V6_4_ACCEPTANCE_REGISTER.md`, `docs/implementation/V6_5_ACCEPTANCE_REGISTER.md`; owner snapshot: `docs/implementation/V6_OWNER_REPORT.md`.
- Audit: `docs/implementation/V6_ACCEPTANCE_AUDIT_2026-12-22.md`; checkpoint: `CURRENT_CHECKPOINT.md` CP-236–CP-238; handoffs under `docs/implementation/workstreams/` (`v64-channel-isolation.md`, `v65-live-e2e-reconcile.md`, `v65-connection-ui.md`, `v65-connections-live.md`, `v64-updates-apply-e2e.md`, `v64-emergency-ui.md`, `v64-repair-planner.md`, `v65-queue-browser-e2e.md`).
- Evidence JSON: `reports/evidence/v64-updates-apply-e2e-2026-12-22.json`, `reports/evidence/v65-connections-live-e2e-2026-12-22.json`, `reports/evidence/v65-queue-browser-e2e-2026-12-22.json`, `reports/evidence/v65-live-ui-e2e-2026-12-21.json` (w77, 20:33:26Z), `reports/evidence/v64-stable-package-cold-2026-12-21.json`, `reports/evidence/v64-channel-isolation-2026-12-21.json` (regenerated 22:02:41Z), `reports/evidence/v64-final-dmg-2026-12-22.json`, `reports/evidence/v64-owner-pre-migration-backup-2026-12-21.json`.
- Tests: `apps/local-runtime/test/v64-*.test.js`, `v65-*.test.js`, `v63-*.test.js`, `ops-cli.test.js`, `v5-health-repairs-api.test.js`; `packages/shall-product/test/{authIdentity,accountMigration,principalAuthorization,notificationPolicy,resourceProfiles,capturePolicy,emergencyControl,goals,startupPolicy}.test.js`; `packages/shall-plugins/test/v65-*.test.js`; `apps/remote-relay/test/*.test.js`.
