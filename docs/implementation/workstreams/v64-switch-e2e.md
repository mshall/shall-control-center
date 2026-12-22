# V6.4 A07 — live mid-stream switch-account E2E — handoff

**Worker:** w129-switch-e2e · **Branch:** `swarm/v64-switch-e2e` · **Worktree:** `.worktrees/worker-129-switch-e2e`
**Base:** `01b6711` · **Code commit:** `PENDING_SHA` · **Date:** 2026-12-22 (Asia/Dubai)

**Scope files (only these were added):**

- `apps/local-runtime/test/v64-switch-live-e2e.test.js` — new: 1 always-on static contract test + 1 opt-in live Chromium E2E (default skipped)
- `reports/evidence/v64-switch-live-e2e-2026-12-22.json` — live E2E result (`ok:true`, 2 defects recorded)
- `reports/screenshots/v64-switch-live-e2e-01-a-running-queued-draft-badge.png`
- `reports/screenshots/v64-switch-live-e2e-02-a-signed-out-landing-after-late-response.png`
- `reports/screenshots/v64-switch-live-e2e-03-b-own-data.png`
- `reports/screenshots/v64-switch-live-e2e-04-b-signed-in-while-a-job-completes.png`
- `reports/screenshots/v64-switch-live-e2e-05-a-result-after-switch-back.png`
- `docs/implementation/workstreams/v64-switch-e2e.md` — this handoff

**No `v3-client.js`, `app.js`, server route, migration, package or other test was edited.**
The two real findings below were reported to the lead first; the lead confirmed that w128 owns those
client/server files, so the defects are **recorded only** and the fix/rerun follows in a separate slice.

**Status:** **BUILT + LIVE_E2E on the gated loopback test IdP** (real headless Chromium, temp runtime +
temp SQLite file, real auth routes, real `DurablePromptScheduler` with a deterministic blocking worker
gate, two loopback accounts). Not merged, not pushed, no real Google sign-in claimed (A02 stays Blocked).

## 1. What the live E2E does

One browser context, one page, the real UI; no fetch mocks, no `page.route` response fabrication.
The only context route appends `?test_user=<0|1>` to the real loopback IdP authorization URL because the
loopback IdP has no account chooser.

1. **A signs in through the real landing button** → `POST /api/v1/auth/google/start` → loopback IdP →
   `GET /api/v1/auth/google/callback` → `/v3`; `/me` verifies `w129-switch-a@example.invalid`
   (subject `google-sub-w129-switch-a`), session cookie is HttpOnly.
2. **A seeds a project/goal/action item** through A's real cookie (`201`). A project has no B/other org
   access. A sends a prompt through the real composer (`#v3-input` + `#v3-send` → `POST /api/v1/prompts`
   `201`); the **real scheduler claims it** (`status='running'`, `lease_owner = scheduler.ownerId`,
   `context_json.initiatingUserId = A bootstrap owner`), and the deterministic worker gate **blocks** the
   job. UI shows the bubble + “Working…”, queue tray “1 running”, the A badge (`work:needsAction` = 1) and
   the A goal strip.
3. **A queues a second prompt** through A's cookie (stays `queued` while the A project lane is busy;
   the scheduler does not start it). A attaches the goal to A's conversation through the real API; after a
   reload the conversation goal strip is visible. A types an unsent **draft** in the composer
   (`shall.v3.draft.<project>.<conversation>.chat` in localStorage, 250 ms debounce).
4. **Late response across the sign-out boundary.** The test arms a Playwright route on the real chat
   transcript GET (`/api/v1/conversations/:id/messages?projectId=…`); the next client poll is fetched
   upstream with `route.fetch()` and **held** (real 200 / 2618 bytes / 1 message containing A's running
   prompt). While the response is pending the test signs out through the real account menu
   (`#v3-account-button` → Sign out → **Sign out here** → `POST /api/v1/auth/logout` 200 → signed-out
   landing at `/v3`). Then the held response is released. The client's `state.auth.epoch` guard rejects
   it: the landing stays, no visible A data, no A storage, the draft is not restored, the composer input
   stays empty. CDP sampling of the module state (`api()` breakpoint) confirms **epoch 1, phase
   `signed_out`, messages 0, queueItems 0, goals 0, actionCounts 0, user null**.
5. **B signs in through the landing button** (context route appends `test_user=1`) → loopback IdP →
   callback → `/v3`. B is the second org account `w129-switch-b@example.invalid` with its own default
   workspace + project. B's fresh document shows project picker only B's project, no A marker in
   visible DOM / full HTML / localStorage / sessionStorage, empty input. A CDP sample at the first
   B-document `api()` call: **epoch 0, phase `signed_in`, user B, messages 0, goals 0, actionCounts 0**.
   With **B's real session cookie**, every A resource is denied:
   prompts/goals/conversations/messages/project/projects?workspaceId → **404 `authz/not-found`**
   (no A marker in any body); `GET /api/v1/inbox → 403 authz/route-not-wired`; a cross-account
   `POST /api/v1/prompts` → **404** and 0 rows inserted. `GET /api/v1/workspaces` returns only B's
   workspace; `GET /api/v1/projects?workspaceId=B` only B's project.
6. **B creates its own visible data** through the UI: sidebar project select → composer send
   (`POST /api/v1/prompts` 201; scheduler claims it and the gate holds) → B goal (API, B cookie) attached
   to B's conversation → reload → B goal strip, B prompt bubble, B queue row, B draft. B sidebar counts:
   goals 1, queue 1; **`work:needsAction` absent** (inbox is instance-owner-only → 403 → fail-closed,
   no A badge value leaks). Zero A markers in B DOM/localStorage/sessionStorage.
7. **While B is signed in the A job keeps running server-side**: A prompt row still
   `status='running'`, same scheduler `lease_owner`, `output_text NULL`, initiator A, worker gate still
   held; B prompt `running`, A queued prompt still `queued`. A **simultaneous second browser context**
   signed in as A (real API-created A session cookie, same start→loopback IdP→callback flow) loads A's
   conversation and sees A's running prompt + badge + queue; it has no B markers. Releasing A's gate
   **completes the A row while B is signed in** (output `deterministic switch E2E worker completion for
   <id>`, lease cleared); the A context shows the result via its chat poll, the B page still shows only B's
   prompt and zero A markers. After the A lane frees, the A queued prompt is claimed (gate holds it).
8. **B → A through the real “Switch account” menu**: account button → Switch account → modal →
   Continue to Google → sign out here → `POST /api/v1/auth/google/start` with
   `{returnTo:'/v3',channel:'web',intent:'switch_account',switchAccount:true,prompt:'select_account'}` →
   loopback IdP (`test_user=0`) → callback → `/v3`. A is signed in again (fresh document, **epoch 0**).
   A's old conversation shows the **completed A result text**, the A goal strip, badge 1 and the A queued
   prompt row; A's project is the only project option; B markers, B draft keys and the B project are
   gone; **A's pre-switch unsent draft is not resurrected** (input empty).

Diagnostics: **0 page errors**, **0 5xx**, **0 failed requests** (no in-flight abort at a navigation in
this run), 8 expected non-owner 403s after B loads (two boots × `models`, `workforce/roles`, `inbox`,
`plugins/adapters/status`) — all instance-owner-only families failing closed; console lines are only
those 403 resource errors. The simultaneous A page has 0 page errors / 0 HTTP errors.
Redirects: 3 real auth loops; each recorded `302 /o/oauth2/v2/auth → /api/v1/auth/google/callback` and the main-frame URL ended on `/v3` (cookies/session then verified through `/me`).

## 2. Findings — real defects, recorded only (not fixed in this slice)

### A07-UI-1 — hidden old-account DOM survives sign-out in the plugin-tools host

`resetWorkspaceMemory()` clears `#v3-view`, sidebar/nav project options, the queue box and the input,
but it does **not** clear/re-render the composer plugin-tools host (`#v3-tools-picker`). After A signs
out, its hidden `role="status" aria-live="polite"` element `.shall-pd-tools-restriction-text` (from
`pluginDiscover.js`) still says:

`Restricted: Workspace: Default · Project: W129 OWNER A PROJECT (account-only) · Agent: Any agent.`

- Not visible: `#v3-composer-wrap` is hidden at the auth boundary (`composerHidden:true`,
  `renderedRects:0`, `body.innerText` has no A marker).
- LocalStorage/sessionStorage and every visible A family are clean (draft, queue, goal, messages,
  badge count all gone; `checks.signOutClearsA.markersLeftVisible: []`).
- A B sign-in is a fresh document with **zero** A markers anywhere (verified), and the late response
  changes no marker at all. So B never sees it; the defect is that the DOM-level
  “account data cleared on sign-out” claim is not strict until the next `renderToolsPickerHost()` or a
  reload. The `role="status" aria-live` node also remains in the document while the composer is hidden (not asserted to be announced).
- Evidence: `checks.signOutClearsA.hiddenDomResidualAfterSignOut` and `defectsFound[0]`.
- Suggested minimal fix (owner of `v3-client.js` after w128): clear or re-render the tools picker
  host from `resetWorkspaceMemory()` (e.g. call the guarded `renderToolsPickerHost()` after auth state
  is cleared, which already sets `host.innerHTML=''` + `hidden` when `authContentAllowed()` is false),
  and add a VM assertion.

### A07-AUTH-1 — “Switch account” `prompt=select_account` hint is dropped server-side

The UI switch-account modal sends
`{returnTo:'/v3', channel:'web', intent:'switch_account', switchAccount:true, prompt:'select_account'}`
to `POST /api/v1/auth/google/start`. The server only forwards a `prompt` to the authorization URL when
`intent === 'reauth'` (`wantsReauth`); `switch_account` is treated as an ordinary sign-in, so the actual
loopback IdP authorization URL had **no `prompt` query param** (`idpAuthorizePromptParam: null`,
`serverDroppedSelectAccountPrompt: true`). A real Google authorization without `prompt=select_account`
may silently reuse the still-signed-in Google account, so “Switch account” can sign back into the same
account. The loopback switch still reached B/A only because the test selects `test_user` (which the
production IdP has no equivalent of).

- Evidence: `checks.switchBackA.{startRequest,idpAuthorizePromptParam,serverDroppedSelectAccountPrompt}`;
  `wire.startRequests` vs `wire.idpAuthorizeRequests`.
- This was documented as a forward-compatible hint in the w47 handoff; A07 makes the consequence
  concrete. Suggested fix: pass a bounded `prompt:'select_account'` from `switch_account` intents
  (or a dedicated intent branch) through `beginGoogleAuthorization`; add a route test + rerun this E2E
  asserting `idpAuthorizePromptParam === 'select_account'`.

### Not a defect / limits observed

- B's `models`, `workforce/roles`, `inbox` and `plugins/adapters/status` calls return **403
  `authz/route-not-wired`**: those families stay instance-owner-only (default-deny). Badges therefore
  show nothing for B (no A leak) but B cannot see its own badge either; that family remains an A05/A06
  wiring gap.
- No server-side session epoch field exists; the auth epoch is the client's in-memory
  `state.auth.epoch` (captured via CDP for evidence; the primary proof is the observed rejection of the
  real held response after sign-out).
- The simultaneous A context uses an API-created real A session cookie (same start→loopback IdP→
  callback); the main page's transitions are all real UI clicks.

## 3. Verification (this worktree, final state)

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v64-switch-live-e2e.test.js` (default) | **2 tests · 1 pass · 0 fail · 1 skipped** — static contract passes, live E2E skipped (`SHALL_V64_SWITCH_E2E` unset) |
| `SHALL_V64_SWITCH_E2E=1 … node --test --test-reporter=spec apps/local-runtime/test/v64-switch-live-e2e.test.js` | **2 tests · 2 pass · 0 fail**; live E2E ~12.7 s; Chromium **161.0.8219.4**, 1440×900 headless light; evidence `ok:true` (also passed three consecutive runs during development) |
| `node --test --test-concurrency=1 apps/local-runtime/test/*.test.js` | **816 tests · 800 pass · 0 fail · 0 cancelled · 16 skipped · exit 0** (~168 s; the 16 skips are the existing opt-in/external probes incl. this new live E2E) |
| `node --check apps/local-runtime/test/v64-switch-live-e2e.test.js` | pass |
| `npm ci --ignore-scripts` in this worktree | 65 packages, exit 0 (playwright-core 1.66.1 at the root) |

**Not run:** root `npm test` across all other workspaces (the requested scope was the new test + the
local-runtime suite). No existing test was changed or skipped.

## 4. Evidence file map (`reports/evidence/v64-switch-live-e2e-2026-12-22.json`)

`ok:true`, `branch`, `base`, `browser` (Chromium 161.0.8219.4), `runtime` (temp SQLite, scheduler
settings, worker seam), `accounts`, `fixture` (ownerA/otherB ids), `checks`, `wire`, `epochSamples`,
`diagnostics`, `defectsFound`, `observations`, `limits`, `screenshots`, re-run command.

| checks key | What it records |
|---|---|
| `signInOwnerUI` | landing→loopback IdP→callback→/v3, verified `/me`, HttpOnly cookie, session tail |
| `ownerAState` | A project/goal/action ids; running row status/lease/initiator; worker started list; queue tray/rows; goal strips; sidebar counts; draft key |
| `signOutClearsA` | logout 200 body fields; landing `/v3`; input cleared; no visible/storage A markers; no draft/project/workspace mirrors; **hiddenDomResidualAfterSignOut** (finding) |
| `lateResponseAfterSignOut` | held real transcript 200 / 2618 bytes / 1 message / contains A running text; released after sign-out; landing persists; visible + storage A markers `[]`; HTML residual unchanged; draft not restored |
| `signInOtherB` | B email/subject; only B project option; account button; sessionStorage hint is B; A markers `[]` |
| `serverIsolation` | 7 denied reads (404/403 + code + 0 leaked markers), denied mutation 404 + 0 inserted rows, B-only workspace/project lists |
| `bOwnData` | B goal/queue/bubble/draft visible, only B project, only B prompt row, no `work:needsAction`, sidebar queue 1 |
| `jobContinuesServerSide` | while B signed in: A running/lease initiator; worker started once; gate held; after release: completed + output text + lease cleared; completed while B signed in; A queued prompt then claimed; B page after completion has no A markers |
| `twoSimultaneousSessions` | second A context sees A running prompt/badge/queue and later the result; B page unchanged |
| `switchBackA` | switch modal text; start request fields; IdP prompt param `null` (finding 2); test_user 0; state checks |
| `afterSwitchBackA` | result visible; bubbles/assistant (result token substituted); goal strips; queue row; sidebar counts; project options; B markers `[]`; B draft keys `[]`; pre-switch A draft not resurrected |
| `authEpoch` | epoch 1 → `signed_out` → all memory 0 after sign-out; epoch 0 after B load; epoch 0 after switch back A; epoch 0 on A conversation with messages/goals/queue/action restored |
| `redirectsAndAborts` | 3 auth redirect loops, main-frame navigations, navigation aborts (none this run), note |

`epochSamples` holds the raw CDP-read module state for `afterSignOutBeforeBSignIn` (epoch 1, phase
`signed_out`, user null), `afterBLoaded` (epoch 0, user B, memory 0), `afterSwitchBackA` (epoch 0, user
A, memory 0) and `afterBackOnAConversation` (epoch 0, user A, messages 1, goals 1, queueItems 1,
actionCounts 1).

## 5. Screenshots

1. `v64-switch-live-e2e-01-a-running-queued-draft-badge.png` — A: running prompt “Working…”, queue tray
   “1 running · 1 queued”, goal strip, sidebar counts (Goals 1, Queue 2, Needs action 1), composer draft.
2. `v64-switch-live-e2e-02-a-signed-out-landing-after-late-response.png` — A signed-out landing after
   the held A transcript was released (no A content, no draft).
3. `v64-switch-live-e2e-03-b-own-data.png` — B signed in: B workspace/project/prompt/goal/queue/draft,
   no A badge; owner-only families show the honest “could not be loaded” note.
4. `v64-switch-live-e2e-04-b-signed-in-while-a-job-completes.png` — B page after A's job completed
   server-side (B still sees only B).
5. `v64-switch-live-e2e-05-a-result-after-switch-back.png` — A after switching back: completed result
   text visible, goal strip, badge, A queue row.

## 6. Re-run

```bash
cd .worktrees/worker-129-switch-e2e
node --test apps/local-runtime/test/v64-switch-live-e2e.test.js          # default: static pass, live skipped
SHALL_V64_SWITCH_E2E=1 \
  SHALL_V64_SWITCH_E2E_SCREENSHOT_DIR=reports/screenshots \
  SHALL_V64_SWITCH_E2E_EVIDENCE=reports/evidence/v64-switch-live-e2e-2026-12-22.json \
  node --test --test-reporter=spec apps/local-runtime/test/v64-switch-live-e2e.test.js
node --test --test-concurrency=1 apps/local-runtime/test/*.test.js
```

## 7. Limits / not claimed

- **Loopback test IdP only**; no real Google account, client credential or endpoint was contacted. The
  context route adds `?test_user=0|1` because the loopback IdP has no chooser; no response is faked.
- **Deterministic gate worker only**: scheduler claim/lease/Goal wrapper/rows/routes/DOM are real; the
  inner worker body just waits on a gate (no model inference, provider, tool or network call; no model
  output claimed).
- **Headless Chromium 1440×900 light** only; no physical mobile, native WKWebView, screen reader,
  dark theme or VoiceOver pass.
- **A07 remains “Partial with evidence”** until the two findings are fixed and this E2E re-run by the
  follow-up owner; the UI/provider wiring gaps (B's owner-only badge families, real Google) remain.
- The late response is real content whose delivery timing is controlled by `route.fetch()` +
  `route.fulfill()` after sign-out; that is the mechanism under test, not a mocked response.
- Auth epoch numbers are CDP evidence; the primary epoch proof is the observable late-response
  rejection and a fresh-document reset.
- Temp SQLite file + temp data dir only; no owner runtime/data or fixed port was used.
