# V6.5 A05 — similar-name isolation matrix (w139)

**Worker:** w139-simname-isolation · **Branch:** `swarm/v64-simname-isolation` · **Base:** `625aeed`
**Worktree:** `.worktrees/worker-139-simname-isolation` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED (default suite) + LIVE Chromium E2E (opt-in, passed once)
on the branch only. **No product code was edited** — `app.js` is owned by w140. No merge/push.

**Scope files (only these were added):**

- `apps/local-runtime/test/v64-simname-isolation.test.js` — new, 9 tests (8 default + 1 opt-in live)
- `reports/evidence/v64-simname-isolation-2026-12-22.json` — live E2E evidence + this matrix summary
- `reports/screenshots/v64-simname-isolation-*.png` — 6 live Chromium screenshots
- `docs/implementation/workstreams/v64-simname-isolation.md` — this handoff

No existing test, `app.js`, `v3-client.js`, migration, package index or other doc was changed.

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

## 2. Default HTTP matrix — 8 tests, all pass

| # | Test | What it proves |
|---|---|---|
| 1 | distinct similar-name principals; exact-account share targeting | `/api/v1/auth/me` returns the DB-derived principal for each; display names/emails distinct (incl. U+0435). `POST /api/v1/shares` accepts only the exact opaque `accountId`: B email / display name / userId and C email / display name / userId → **404 `shares/target-not-found`**, blank → 400 `shares/invalid-input`, self → 400 `shares/self-share`; no row written. Exact B accountId → 201, DB `account_id` = B, `/shares/mine` shows it for B only; C and A mine are empty. |
| 2 | lists, filters and counts stay own (before any share) | `GET /workspaces` (own + own `projectCount`; foreign `?organizationId=` 404 authz); `GET /projects` (own + own `work_items`/`open_items` counts; foreign `?workspaceId=` 404); `GET /conversations?projectId=&q=`; `GET /prompts?projectId=` (`total`/`queued`/`waiting`/`running`, `limit/offset`, `total` filtered before LIMIT); `GET /goals` (items, `total`, `ownerUserId=` filter yields nothing, foreign `workspaceId=` 404); `GET /backlogs` (own scope, recomputed counts/total); `GET /backlog/items?backlogId=&q=` (own items/total; foreign project/backlog 404); `GET /approvals?status=pending` (own only). Also asserts the **instance owner** is not a wildcard on w58-filtered lists (workspaces/projects/approvals/goals; `prompts?projectId=A` → 404 authz). |
| 3 | search scoping | `GET /knowledge/search?projectId=&q=`, `GET /knowledge?projectId=`, `GET /context-graph/search?projectId=&q=` return exactly the caller's records/nodes; foreign project → **404 authz**. `GET /conversations?projectId=&q=` (title + prompt text match) returns only caller's conversations; `GET /backlog/items?q=` returns only caller's prompts with own `total`; foreign project/backlog → 404 authz. Owner also denied on all of these w58-gated search routes. |
| 4 | by-id reads, history and drafts | Own positives: prompt get/revisions/events, conversation messages, goal get/history, knowledge get, flow `:id/history`. Cross-account id with the **attacker's own projectId** → 404 authz for prompt get/revisions/events, conversation messages, goal get/history, knowledge get (handler 404 for knowledge, no content); approval `decide` denied and row stays `pending`; foreign flow history → 404. Drafts: `createPromptEditorCore().draftStorageKey(projectId)` distinct for A/B/C even with identical names (contains the opaque id, never the display name); v3-client `draftKey` embeds `projectId` + `conversationId`; account-scope change clears `shall.v3.draft.` keys. |
| 5 | notifications / unread badges | All three non-owner principals: `GET /notifications?projectId=…` (own or other project) → **403 `authz/route-not-wired`**; `POST /notifications/read-all`, `POST /notifications/:id/read` → 403; DB `read_at` stays null; 403 body contains no notification text. Instance owner's own project: list + unread count only its own rows (unread 1, no A/B/C titles/ids); foreign id with owner project → 404; read-all own marks only own. See §3 for the owner-legacy cross-account finding. |
| 6 | model/plugin/commercial event feeds + provider accounts | Migration 0065 rows seeded for A/B/C + legacy NULL rows. Each non-owner sees only its own row in `GET /model-evolution/events`, `/plugins/w139-simname-plugin/events` (missing/foreign plugin → 200 `[]`, no oracle), `/commercial/events`; `?taskCategory=` cannot retrieve another account's event; legacy NULL rows hidden. Owner-only families stay 403 `authz/route-not-wired` for A/B/C (`.plugins`, `/model-evolution/reviews|champions|summary`, `/commercial/editions|plan`, `/plugins/connections*`, `/integrations/providers/github/connect`, `/game-studio/creative-providers`, `/progress?projectId=`, `/state/summary`). Instance owner keeps the documented legacy full feeds (all accounts + legacy). After A→B project read share: B additionally sees A's **project-attributed** model and commercial events (w132 project-readable rule, intended); plugin events stay account-only; C still excluded. Provider connections: only instance owner gets 200, `scope.userKey` = owner user, `workspaceId` = bootstrap workspace, `connections: []`, no A/B/C account ids. |
| 7 | explicit read share | Before share B denied on prompts/conversations/knowledge-search/goals/backlog-items; lists exclude A. After `POST /shares` (A→B exact accountId, project, `['read']`): B's project list = own + A's project (never C); B reads A's prompts (with A's own counts), conversations, goals, knowledge search, context-graph search, backlog items, approvals. B write (`POST /prompts`, `POST /conversations` on A's project) → 404 authz and no row inserted; approval decide still denied (row stays pending); B re-share → 403 `shares/forbidden`, DB still 1 share. C still 404 for A's prompts/knowledge, project list excludes A, C `/shares/mine` empty. Revoke → next request B loses prompts/knowledge/projects list/mine immediately. |
| 8 | owner-legacy breadth (documented gap) | Pins current instance-owner fallthrough: `GET /state/summary` returns total projects across A/B/C/O (unfiltered `COUNT(*)`); `GET /progress?projectId=A` returns A's prompts for the owner; global event feeds show every account; while the w58-wired `GET /prompts?projectId=A` still 404s for the owner. Non-owner A/B/C get 403 `authz/route-not-wired` on all these families. |

## 3. Defects / gaps (no product edits made — w140 owns app.js)

> These are honest observed results. The **similar-name matrix for A/B/C passes**:
> identical names never merge lists/search/counts/history/drafts/queue/approval rows,
> and sharing binds an exact account. The items below are gaps/legacy breadth, not
> new similar-name collisions.

1. **Notifications are not wired into the per-principal route gate.**
   `GET /api/v1/notifications?projectId=`, `POST /api/v1/notifications/read-all`,
   `POST /api/v1/notifications/:id/read` return **403 `authz/route-not-wired`** for every
   non-owner session (A/B/C). Only the instance owner reaches the legacy handler.
   **Owner-legacy leak:** with `projectId=p_w139_a`, the instance-owner session gets
   A's two notifications (`unread: 2`) and `read-all` marks them read; the same works for
   B's. The handler scopes only by the supplied project id — it has no w58 check — so
   the instance owner can read/mark-read another account's notifications. Safe repro:
   `GET /api/v1/notifications?projectId=<A's project id>` with the owner cookie → 200.
   Unread badges for shared accounts cannot be reached at all today (the classic shell's
   `loadNotifications()` would also throw on `d.notifications.length` for a 403 JSON).
   **Gap:** notifications/unread badges per shared account; owner cross-account read.
2. **Instance-owner legacy breadth is broader than w58 for some families.**
   `GET /api/v1/state/summary` (global counts including all accounts), `GET /api/v1/progress?projectId=<other>`
   (returns that account's prompts), and `GET /api/v1/model-evolution/events`,
   `/plugins/:id/events`, `/commercial/events` (global/tenant-wide feeds) stay on the
   pre-auth owner fallthrough. w132 already documents the owner full-feed semantics;
   this suite records the same for `state/summary` + `progress` + notifications as a
   cross-account visibility defect when the instance owner is treated as an account.
   w58-filtered routes (`projects`, `prompts`, `goals`, `conversations`, `knowledge`,
   search, approvals) correctly deny the owner for A/B/C ids.
3. **No per-account provider ("connected") accounts for shared accounts.**
   `GET /api/v1/plugins/connections`, `/plugins/connections/status`,
   `POST /plugins/connections/:provider/begin` (and the callback), `/integrations/providers/:kind/connect`,
   `/game-studio/creative-providers` all stay **owner-only** (403 `authz/route-not-wired`
   for A/B/C). The instance owner's connection scope is `scope.userKey = owner user id`
   + `workspaceId = bootstrap workspace`; no A/B/C account id appears. So "separate
   provider accounts" is **not implemented** for non-owners (and cannot be claimed).
   Plugin registry/config/mutations stay owner-only as well.
4. **Shared-account UI still calls owner-only routes.** The real non-owner browser boot
   receives **403** for `GET /api/v1/models`, `/api/v1/workforce/roles`,
   `/api/v1/inbox?status=open`, `/api/v1/plugins/adapters/status`; sidebar Progress would
   also hit `/api/v1/progress` (403). The sidebar, palette, backlog search and draft we
   exercised work, but the composer model list / roles / inbox are not populated for a
   non-owner account. (Pre-existing fallthrough families, recorded from live diagnostics.)
5. **Browser diagnostic (non-isolation):** B's context recorded one uncaught
   `NotFoundError: Failed to set the 'innerHTML' property on 'Element': The node to be removed
   is no longer a child of this node. Perhaps it was moved in a 'blur' event handler?`
   during the palette/backlog navigation flow; A had none. All DOM assertions still
   passed and no foreign data appeared. Recorded, not triaged as an isolation defect.
6. **Draft residual (same-context account switch) was not exercised live.** Separate
   browser contexts have separate localStorage (verified); the client code clears
   `shall.v3.draft.` keys on account-scope change (asserted from source). The legacy
   classic-shell key `shall:prompt-draft:v1:<projectId>` (also opaque project id, not a
   name) is not part of the v3 `clearAccountMirrors` loop. No same-context sign-out →
   sign-in live probe was run.
7. **Not covered here:** tool-selection fields (existing w98/A09 tests), screenshot capture,
   a live C context (C is API-only; the browser flow is A/B), OS/browser storage beyond
   `localStorage`, real Google or vendor OAuth, and production data. Loopback IdP only.

## 4. Opt-in live Chromium E2E (1 test, passed once; skipped by default)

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
- For unambiguous DOM detection each account's workspace/project/conversation/prompt/goal
  name gets a unique suffix (still near-identical): A `ALPHA-7391`, B `BRAVO-7392`,
  C `CHARLIE-7393` (C is not a browser context).
- Checks: B's DOM/sidebar only shows B's marker, not A's or C's; B's workspace selector
  (`#v3-sidebar-workspace`) has only B's workspace; palette search `"Shall Owner Launch"`
  lists only B's workspace/project; after selecting B's project the sidebar shows B's
  own conversation (with the marker) and not A's/C's; backlog search (`#v3-backlog-q`
  → server `/api/v1/backlog/items?q=`) shows only B's three prompts; B types a draft into
  `#v3-input` and it lands under `shall.v3.draft.p_w139_b.new.chat`; A's separate context
  has no B draft key/value, no B project id in localStorage, composer empty, DOM never
  contains B/C markers, B's email or B's display name, and A's palette search lists only A.
- Browser version `161.0.8219.4`; 6 screenshots in `reports/screenshots/`
  (`v64-simname-isolation-{a,b}-*.png`); evidence JSON contains all checks and API
  diagnostics (see `reports/evidence/v64-simname-isolation-2026-12-22.json`).
- No fetch mocks were used. No real Google/vendor network was contacted.

## 5. Verification evidence (this worktree, base `625aeed`)

| Command | Result |
|---|---|
| `node --check apps/local-runtime/test/v64-simname-isolation.test.js` | pass |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-simname-isolation.test.js` | **9 tests, 8 pass, 0 fail, 1 skipped** (opt-in live) ~1.6 s |
| live command above | **1 test, 1 pass, 0 fail** ~3.4 s, 6 screenshots + evidence JSON |
| `cd apps/local-runtime && node --test --test-concurrency=1 test/*.test.js` | **871 tests, 852 pass, 0 fail, 19 skipped** (exit 0, ~148 s, log `/tmp/w139-local-runtime.log`) |
| `npm test` (root, all workspaces) | **1820 tests, 1799 pass, 0 fail, 21 skipped** (exit 0, log `/tmp/w139-root-test.log`) |

The 871/1820 totals include the new 9-test file (8 default passes + 1 default-skipped live
test). Skips are the pre-existing opt-in live browser/GUI/packaged probes plus this
new opt-in E2E.

## 6. Integration notes

- No product change to integrate: the suite is additive. If the Lead wants the gaps in §3
  fixed, the likely ownership areas are `app.js` (w140): wire `/api/v1/notifications`
  (list/read/read-all) and `/api/v1/progress` into the project `read` gate + session-only
  handlers (`projectId` scope), and decide whether instance-owner legacy feeds should
  stay full-visibility. Provider connections need a real per-account scope design
  before any shared-account claim.
- The test deliberately pins the current owner-legacy behaviour (test 5/8 names it
  `documented gap`); when app.js fixes notifications/progress/owner feeds, those
  assertions must be updated to the new deny/own-scope expectations.
- Similar-name E2E is opt-in (not in CI default). Run it explicitly with the command above.
