# V6.5 A05 — similar-name isolation matrix (w139)

**Worker:** w139-simname-isolation · **Branch:** `swarm/v64-simname-isolation` · **Base:** `625aeed`
**Worktree:** `.worktrees/worker-139-simname-isolation` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED (default suite) + LIVE Chromium E2E (opt-in).
**Follow-up on the same branch (after `ac631b5`): D1, D4, D5 FIXED** in `app.js` / `v3-client.js`;
D2 (instance-owner legacy breadth outside notifications) and D3 (no per-account provider
accounts) remain documented gaps. No merge/push.

**Files (initial commit `ac631b5` + follow-up commit = branch head):**

- `apps/local-runtime/src/app.js` — follow-up only: notification w67 gate + w58 project read; additive `/api/v1/auth/me` `isInstanceOwner` hint
- `apps/local-runtime/src/v3-client.js` — follow-up only: skip optional owner-only background reads for a known non-owner signed-in UI; backlog-search focus fix (D5)
- `apps/local-runtime/test/v64-simname-isolation.test.js` — new, now **10 tests** (9 default + 1 opt-in live)
- `reports/evidence/v64-simname-isolation-2026-12-22.json` — matrix + live evidence + defect statuses
- `reports/screenshots/v64-simname-isolation-*.png` — 6 live Chromium screenshots
- `docs/implementation/workstreams/v64-simname-isolation.md` — this handoff

No migration, schema change, package index, other test or other doc was changed.

## 0. Follow-up changes (D1 / D4 / D5) — what was fixed

### D1 — notifications are now w67-gated and w58 project-scoped (fixed)

`apps/local-runtime/src/app.js`, inside `authGateAuthorizeRequest`:

- `GET /api/v1/notifications?projectId=…` — with `projectId` present, requires w58
  **project `read`** (`authzRequire(c, ctx, { type:'project', id, action:'read' })`) for
  every session principal, including the instance owner. Missing `projectId` falls
  through to the handler's existing 400. Signed-out is already 401 at the session gate.
- `POST /api/v1/notifications/read-all` and `POST /api/v1/notifications/:id/read` —
  read body JSON. A query/body `projectId` mismatch → **400 `authz/invalid-request`**
  (no authorize-one/apply-other trick). Otherwise the same w58 project `read` check.
  Missing projectId falls to the handler 400.
- Legacy unconfigured runtime (no session gate) still skips this block entirely — its
  handler behavior is unchanged (proven by the new test 9 and existing
  `project-scope.test.js`).
- No handler change was needed: `NOTIFICATION_SCOPE_SQL` already attributes rows only
  through `ref_id` resolving to a row of the explicit project. The gate now proves the
  caller holds that project.
- Instance owner no longer bypasses: `GET /notifications?projectId=<A's>` and both
  mark-read routes are **404 `authz/not-found`** for O; O's own project stays 200 with
  only its rows; a project **read share** authorizes the shared project's notifications
  for the holder (B) and revoke removes that access immediately.

`apps/local-runtime/src/app.js` `/api/v1/auth/me` now also returns top-level
`isInstanceOwner` (boolean, derived from the resolved session/account, never from the
request). It is a UI capability hint, **not** an authorization grant — every route
still runs its own w58/w67 check.
`apps/local-runtime/src/v3-client.js` `extractAuthUser` carries that hint on the user.

### D4 — optional owner-only background reads skipped for known non-owner UI (fixed)

`ownerOnlyUiAllowed()` in `v3-client.js` returns `false` only for a positively identified
non-owner signed-in session (`phase==='signed_in' && user.isInstanceOwner === false`);
local/legacy, pending/VM harness and older runtimes without the hint keep the exact old
fetch behavior. Gated optional reads:

- `loadRoles()` → no `/api/v1/workforce/roles` fetch for a non-owner (select stays "Automatic agent");
- `refreshModelOptions()` → no `/api/v1/models` fetch (composer keeps AUTO option);
- `refreshBadges()` → no `/api/v1/inbox?status=open` fetch (action badge 0);
- `loadPluginExplorer()` → still fetches the shared `/api/v1/plugins/catalog`, but skips
  `/api/v1/plugins/adapters/status` (adapters stay null, no fake status).

Live diagnostics after the fix: A and B API statuses are only 200/302 plus the two
deliberate cross-project notification 404 probes; **0** `403`s; `consoleErrors` 0.
Residual (not changed): explicitly navigating to owner-only views (sidebar Progress →
`/api/v1/progress`, Action Required → `/api/v1/inbox`) can still show an honest view
error; those routes remain owner-only.

### D5 — backlog-search innerHTML NotFoundError (fixed)

Root cause: the debounce registered on `#v3-view` input ran `renderBacklog()` after 180 ms
and replaced `#v3-view` innerHTML while the focused `#v3-backlog-q` input was inside it;
Chromium raised `NotFoundError: Failed to set the 'innerHTML' property on 'Element'…`
(stack: `v3-client.js` backlog input setTimeout → `renderBacklog()`). That debounce also
lost focus on every keystroke. Fix in the input handler: check focus, blur the input
before `renderBacklog()`, then refocus `#v3-backlog-q` and restore the caret to the end.
Live `pageErrors` are now 0 for A and B (previously B had one).

## 1. What was tested

Real auth-gated `createApp` on a **temp SQLite file with real migrations through
`0065_v64_ownership_columns`**, plus the real **loopback test IdP** (`SHALL_TEST_ONLY_IDP=1`
only at construction; imported only by the test). **No real Google sign-in, vendor
network, production data or owner environment** is used.

| Principal | How it is created | Similar-name detail |
|---|---|---|
| **O** | loopback IdP identity linked to `bootstrap.owner` — the documented instance-owner legacy principal | `Platform Owner` / `platform.owner@example.invalid` |
| **A** | org_owner of its own org, same tenant (`u_w139_a` / `o_w139_a` / `w_w139_a` / `p_w139_a`) | `Shall Owner` · `shall.owner@example.invalid` |
| **B** | org_owner of its own org, same tenant | `Shall Owner 2` · `shall.owner+2@example.invalid` (plus-alias of A's mailbox) |
| **C** | org_owner of its own org, same tenant | `Shall Ownеr` · `shall.ownеr@example.invalid` — the **е is U+0435 CYRILLIC SMALL LETTER IE** (lookalike) |

All four are distinct accounts; A/B/C share the **same tenant** deliberately, so a
tenant-only predicate can never explain visibility. Workspace / project / prompt /
goal / conversation / backlog names are **byte-for-byte identical for A and B** and
Cyrillic-lookalike for C. Collections have **different sizes per account** (A 2 prompts,
B 3, C 4; goals 1/2/3; knowledge 1/2/3; approvals 1/2/3; context nodes 1/2/3; work items
1/2/3; conversations 1/2/3), so an unfiltered count is immediately detectable.
`/api/v1/auth/me` returns `isInstanceOwner: true` only for O and `false` for A/B/C
(asserted in `seedPrincipals`).

## 2. Default HTTP matrix — 9 tests, all pass (1 opt-in live test skipped)

| # | Test | What it proves |
|---|---|---|
| 1 | distinct similar-name principals; exact-account share targeting | `/api/v1/auth/me` returns the DB-derived principal for each; display names/emails distinct (incl. U+0435); `isInstanceOwner` true only for O. `POST /api/v1/shares` accepts only the exact opaque `accountId`: B email / display name / userId and C email / display name / userId → **404 `shares/target-not-found`**, blank → 400 `shares/invalid-input`, self → 400 `shares/self-share`; no row written. Exact B accountId → 201, DB `account_id` = B, `/shares/mine` shows it for B only; C and A mine empty. |
| 2 | lists, filters and counts stay own (before any share) | `GET /workspaces` (own + own `projectCount`; foreign `?organizationId=` 404 authz); `GET /projects` (own + own `work_items`/`open_items` counts; foreign `?workspaceId=` 404); `GET /conversations?projectId=&q=`; `GET /prompts?projectId=` (`total`/`queued`/`waiting`/`running`, `limit/offset`, `total` filtered before LIMIT); `GET /goals` (items, `total`, `ownerUserId=` filter yields nothing, foreign `workspaceId=` 404); `GET /backlogs` (own scope, recomputed counts/total); `GET /backlog/items?backlogId=&q=` (own items/total; foreign project/backlog 404); `GET /approvals?status=pending` (own only). Also asserts the **instance owner** is not a wildcard on w58-filtered lists (workspaces/projects/approvals/goals; `prompts?projectId=A` → 404 authz). |
| 3 | search scoping | `GET /knowledge/search?projectId=&q=`, `GET /knowledge?projectId=`, `GET /context-graph/search?projectId=&q=` return exactly the caller's records/nodes; foreign project → **404 authz**. `GET /conversations?projectId=&q=` (title + prompt text match) returns only caller's conversations; `GET /backlog/items?q=` returns only caller's prompts with own `total`; foreign project/backlog → 404 authz. Owner also denied on all of these w58-gated search routes. |
| 4 | by-id reads, history and drafts | Own positives: prompt get/revisions/events, conversation messages, goal get/history, knowledge get, flow `:id/history`. Cross-account id with the **attacker's own projectId** → 404 authz for prompt get/revisions/events, conversation messages, goal get/history, knowledge get (handler 404 for knowledge, no content); approval `decide` denied and row stays `pending`; foreign flow history → 404. Drafts: `createPromptEditorCore().draftStorageKey(projectId)` distinct for A/B/C even with identical names (contains the opaque id, never the display name); v3-client `draftKey` embeds `projectId` + `conversationId`; account-scope change clears `shall.v3.draft.` keys. |
| 5 | notifications (D1 fixed) | A/B/C `GET /notifications?projectId=own` → 200, own 2 notifications, own `unread:2`, own `unread=1` count; **foreign projectId → 404 authz**; missing projectId → handler 400; own `:id/read` → 200, unread drops to 1; foreign notification id with own project → handler 404 (no content); foreign projectId mark-read/read-all → 404 authz and row stays unchanged; query/body projectId mismatch → 400 `authz/invalid-request`; own read-all marks only own remaining unread (all other accounts' rows snapshot-unchanged). Instance owner: own project 200 (own rows only, unread 1); **A/B/C project ids are 404 authz for GET, read-all and mark-read** (previously the owner-legacy 200 leak); missing projectId 400; own read-all marks only its row. |
| 6 | model/plugin/commercial event feeds + provider accounts | Migration 0065 rows seeded for A/B/C + legacy NULL rows. Each non-owner sees only its own row in `GET /model-evolution/events`, `/plugins/w139-simname-plugin/events` (missing/foreign plugin → 200 `[]`, no oracle), `/commercial/events`; `?taskCategory=` cannot retrieve another account's event; legacy NULL rows hidden. Owner-only families stay 403 `authz/route-not-wired` for A/B/C (`.plugins`, `/model-evolution/reviews|champions|summary`, `/commercial/editions|plan`, `/plugins/connections*`, `/integrations/providers/github/connect`, `/game-studio/creative-providers`, `/progress?projectId=`, `/state/summary`). Instance owner keeps the documented legacy full feeds (all accounts + legacy). After A→B project read share: B additionally sees A's **project-attributed** model and commercial events (w132 project-readable rule, intended); plugin events stay account-only; C still excluded. Provider connections: only instance owner gets 200, `scope.userKey` = owner user, `workspaceId` = bootstrap workspace, `connections: []`, no A/B/C account ids. |
| 7 | explicit read share | Before share B denied on prompts/conversations/knowledge-search/goals/backlog-items; lists exclude A. After `POST /shares` (A→B exact accountId, project, `['read']`): B's project list = own + A's project (never C); B reads A's prompts (with A's own counts), conversations, goals, knowledge search, context-graph search, backlog items, approvals; **B reads A's shared-project notifications (200, ids A's, unread 2), marks one read and read-all (remaining marked 1)**; B write (`POST /prompts`, `POST /conversations` on A's project) → 404 authz and no row inserted; approval decide still denied (row stays pending); B re-share → 403 `shares/forbidden`, DB still 1 share. C still 404 for A's prompts/knowledge/notifications, project list excludes A, C `/shares/mine` empty. Revoke → next request B loses prompts/knowledge/projects list/mine **and notifications** immediately. |
| 8 | owner-legacy breadth (documented gap, notifications removed) | Pins current instance-owner fallthrough on families still not wired to w58: `GET /state/summary` returns total projects across A/B/C/O (unfiltered `COUNT(*)`); `GET /progress?projectId=A` returns A's prompts for the owner; global event feeds show every account; while the w58-wired `GET /prompts?projectId=A` still 404s for the owner. Non-owner A/B/C get 403 `authz/route-not-wired` on these families. Notifications are **no longer** in this set. |
| 9 | signed-out 401 + legacy unconfigured unchanged | With no cookie, `GET /notifications?projectId=`, read-all and `:id/read` → **401 `auth/not-signed-in`**, no content, no row changed; a bogus cookie also 401. Fresh **unconfigured** runtime: `GET /notifications?projectId=` → 200 own notification + own unread, cross projectId scoping, missing projectId 400, foreign id in another project 404, mark-read 200, read-all never touches the other project. |

## 3. Defect / gap status (follow-up)

1. **D1 notifications — FIXED.** See §0. Covered by rewritten test 5, extended test 7,
   test 9, and live browser fetch checks (A/B own 200, foreign 404). The previous
   owner-legacy cross-account read/mark is closed. No migration; no schema change.
2. **D2 instance-owner legacy breadth (still open, documented, outside this follow-up).**
   `GET /api/v1/state/summary` (global counts including all accounts),
   `GET /api/v1/progress?projectId=<other>` (returns that account's prompts), and
   `GET /api/v1/model-evolution/events`, `/plugins/:id/events`,
   `/commercial/events` (global/tenant-wide feeds) stay on the pre-auth owner
   fallthrough. w132 already documents the owner full-feed semantics; `state/summary` +
   `progress` remain cross-account visibility for the instance owner.
3. **D3 no per-account provider accounts (still open / not claimable).**
   `GET /api/v1/plugins/connections`, `/plugins/connections/status`,
   `POST /plugins/connections/:provider/begin`, `/integrations/providers/:kind/connect`,
   `/game-studio/creative-providers` stay **owner-only** (403 `authz/route-not-wired`
   for A/B/C). Owner connection scope is `scope.userKey` = owner user + bootstrap
   workspace; no A/B/C account id appears. There is no per-account provider connection
   in this build.
4. **D4 owner-only background reads in non-owner UI — FIXED.** See §0. Live diagnostics
   after fix: 0 console errors, 0 uncaught page errors, no 403, and none of
   `/models`, `/workforce/roles`, `/inbox`, `/plugins/adapters/status` is requested by A/B.
   Residual: explicit owner-only views can still return 403 and show an honest view error.
5. **D5 backlog-search innerHTML NotFoundError — FIXED.** See §0. Live A/B
   `pageErrors: []` and `consoleErrors: []` after the fix.
6. **Limits unchanged:** draft residual (same-context sign-out → sign-in) not live-probed;
   legacy classic-shell draft key `shall:prompt-draft:v1:<projectId>` not live-tested;
   live contexts are A/B only (C API-only); loopback IdP only; no real Google/vendor
   OAuth; no production data; same-tenant focus (cross-tenant covered by earlier suites).

## 4. Opt-in live Chromium E2E (1 test; skipped by default)

`SHALL_V64_SIMNAME_E2E=1` (default skip message otherwise). Command used:

```bash
SHALL_V64_SIMNAME_E2E=1 \
SHALL_V64_SIMNAME_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V64_SIMNAME_E2E_EVIDENCE=reports/evidence/v64-simname-isolation-2026-12-22.json \
node --test --test-concurrency=1 --test-name-pattern=LIVE \
  apps/local-runtime/test/v64-simname-isolation.test.js
```

- Real server on a reserved loopback port, temp SQLite through 0065, real loopback IdP;
  two **separate Chromium browser contexts** sign in through the real
  `/api/v1/auth/google/start` → loopback IdP (`test_user` 1/2) → callback flow.
- Per-account confusable suffixes (still near-identical) make DOM leaks unambiguous:
  A `ALPHA-7391`, B `BRAVO-7392`, C `CHARLIE-7393` (C is not a browser context).
- Checks: B's DOM/sidebar only shows B's marker, not A's/C's; B's workspace selector
  (`#v3-sidebar-workspace`) has only B's workspace; palette search `"Shall Owner Launch"`
  lists only B's workspace/project; after selecting B's project the sidebar shows B's
  own conversation and not A's/C's; backlog search (`#v3-backlog-q` →
  `/api/v1/backlog/items?q=`) shows only B's three prompts; B types a draft into
  `#v3-input` and it lands under `shall.v3.draft.p_w139_b.new.chat`; A's separate context
  has no B draft key/value, no B project id in localStorage, composer empty, DOM never
  contains B/C markers, B's email or B's display name, and A's palette search lists only A.
- Follow-up live checks: **no 403 API response**, `/models`, `/workforce/roles`, `/inbox`,
  `/plugins/adapters/status` are not fetched by A/B; `pageErrors: []` and
  `consoleErrors: []` for both contexts; browser-session `fetch` of
  `/api/v1/notifications?projectId=` → A/B own 200 with own 2 notifications, foreign
  project 404 `authz/not-found`.
- Browser version `161.0.8219.4`; 6 screenshots in `reports/screenshots/`
  (`v64-simname-isolation-{a,b}-*.png`); evidence JSON has all checks, matrix summary,
  defect statuses, API diagnostics and change list.

## 5. Verification evidence (this worktree, base `625aeed`; follow-up on same branch)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/src/app.js` / `src/v3-client.js` / test | pass |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-simname-isolation.test.js` | **10 tests, 9 pass, 0 fail, 1 skipped** (opt-in live) |
| live command above | **1 test, 1 pass, 0 fail** ~3.4 s, 6 screenshots + evidence JSON |
| `node --test --test-concurrency=1 test/v65-ui-integrations.test.js` (in apps/local-runtime) | 9 tests, 9 pass (VM harness compatibility) |
| `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` | **872 tests, 853 pass, 0 fail, 19 skipped** (exit 0, ~149 s, log `/tmp/w139-local-runtime-3.log`) |
| `npm test` (root, all workspaces) | **1821 tests, 1800 pass, 0 fail, 21 skipped** (exit 0, log `/tmp/w139-root-test-2.log`) |

Earlier runs on this branch (pre-follow-up): default 9 tests / 8 pass / 1 skip, local
871 / 852 pass / 0 fail / 19 skipped, root 1820 / 1799 pass / 0 fail / 21 skipped,
commit `ac631b5`. The follow-up adds one default test (test 9) and the extra assertions.

## 6. Integration notes

- Product edits in the follow-up are limited to the notification gate in
  `authGateAuthorizeRequest` (immediately after the attributed event-feed block and
  before the outbox block), the additive `/api/v1/auth/me` `isInstanceOwner` field, the
  v3-client owner-only background gating + backlog focus fix. No schema change and no
  route was re-gated beyond `/api/v1/notifications*`.
- If a later slice wires `/api/v1/progress` or the owner legacy event/summary feeds
  (D2) or builds per-account provider connections (D3), update tests 6/8 and the
  evidence defects list accordingly.
- The test deliberately pins the remaining owner-legacy behaviour (test 8 names it
  `documented gap`); it must be updated when app.js wires those families.
- Similar-name E2E is opt-in (not in CI default). Run it explicitly with the command above.
