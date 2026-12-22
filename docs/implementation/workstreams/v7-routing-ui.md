# V7 Routing & Auto Team UI — owner-only Settings card for provider routing + Auto Team

**Status:** BUILT · VM_TESTED · LIVE_E2E_TESTED (opt-in signed-in Chromium against a temp runtime + loopback IdP + real w234 routes) — **not merged, not pushed**.
**Worker:** w238-routing-ui · **Branch:** `swarm/v7-routing-ui` · **Base:** `4ed7b05` · **Worktree:** `.worktrees/worker-238-routing-ui`
**Timeline:** tree `tree-5b69afa374319480` · tasks `b2-provider-routing`, `b3-auto-team`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0

**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/v3-client.js` | additive V7 Routing & Auto Team Settings card, seventh additive sidebar group (`data-v7-routing-nav`), own search flag `v7RoutingMatch`, 7-route loader, routing status/inventory/policy/runtime, inventory JSON editor, decision tester, provider handoff preview, Auto Team status/workspaces/agents/plans/detail, create plan/assign/activate, ownership grant/transfer/revoke, handoff + redaction rendering, review findings add/resolve, fail-closed states, per-mutation real re-read |
| `apps/local-runtime/src/v3-style.css` | +23: token-only routing form/JSON/checkbox/overflow-wrap rules and ≤620px single-column rules |
| `apps/local-runtime/test/v7-routing-ui.test.js` | **NEW** — 11 Node VM tests on the real client/CSS source with a mocked fetch boundary and w234-shaped payloads |
| `apps/local-runtime/test/v7-routing-ui-live-e2e.test.js` | **NEW** — 1 opt-in Chromium E2E (`SHALL_V7_ROUTING_UI_E2E=1`) using signed-in owner auth, temp in-memory runtime, loopback IdP, real w234 routes and deterministic seeded state |
| `reports/evidence/v7-routing-ui-live-e2e.json` | live E2E evidence (`ok: true`, checks, dialogs, screenshots, expected negative responses) |
| `reports/screenshots/v7-routing-ui-*.png` | 4 desktop 1440×900 + 1 mobile 390×844 live Chromium screenshots |
| `docs/implementation/workstreams/v7-routing-ui.md` | this handoff |

**No `app.js`, backend route, migration, pure module, other UI card or w234-owned file was edited.** Only additive client helpers/DOM attributes were added; the existing w220/w224/w227/Schedules/Remote selectors, IDs, arrays, counts and pinned texts are preserved. The only modified pre-existing client regions are additive descriptor/match/nav/render/loader/handler branches.

---

## 1. What the user gets

**Settings → V7 Routing & Auto Team** is a full-width supplemental card (`data-settings-card="v7-routing"`, `id="v3-settings-v7-routing"`), its own sidebar group (`data-v7-routing-nav-group="v7-routing"`) and one nav button (`data-v7-routing-nav="v7-routing"`), placed after Remote Control. It is searchable by its own descriptor (`v7 routing`, `auto team`, `entitlement`, `ownership`, `handoff`, `inventory`, `reviews`, plus Arabic keywords). Its own attribute namespace is `data-v7rt-*`.

> **Count compatibility:** `SETTINGS_SEARCH_SECTIONS` stays **15**, `SETTINGS_NAV_IDS` stays **20**, `SETTINGS_PANEL_IDS` stays **3**, `[data-settings-nav]` stays 20, `[data-v7-settings-nav="v7-controls"]` / `[data-v7-data-nav="v7-data"]` / `[data-v7-mission-nav="v7-mission"]` / `[data-schedules-nav="schedules"]` / `[data-remote-nav="remote-control"]` stay 1 each. V7 Routing is **not** in those arrays. It adds `v7RoutingMatch` to `filterSettingsSections` and its own attribute `data-v7-routing-nav`; existing pinned search strings stay identical (`v7 controls` / `v7 data` / `v7 mission` / `schedules` / `handshake` → `1 matching settings panel`, `logo motion` → `1 of 15 sections`, `sharing`/`capture` → `1 of 16 sections`, unmatched text). Its descriptor keywords deliberately avoid `controls` / `data` / `mission` / `schedules` / `remote` / `handshake` / `capture` so old queries never hit it (covered by tests).

`settingsNavHtml` computes the additive group's visible/current state; `updateSettingsNavActiveDom`, `setSettingsActiveNav`, `settingsAnchorForId`, `selectSettingsNav` and the Settings scroll spy include `v7-routing`. Selecting its nav entry scrolls to + focuses the card and keeps `aria-current="true"` across re-renders; default Account current is preserved.

### Owner-only note

The card always shows an owner-only note. `ownerOnlyUiAllowed() === false` (positively identified signed-in non-owner) skips **all** V7 Routing/Auto Team requests and shows a blocked note with no forms. Any 401/403 response clears every section and shows the same blocked owner state; no stale inventory, decision, review, plan, ownership, handoff or form stays visible.

---

## 2. Routes actually used (all existing w234 owner routes)

| UI action | Request |
|---|---|
| Open Settings / Refresh / every post-mutation reload (on-demand only; **no timer**) | 7 parallel GETs: `/api/v1/v7/routing/status`, `/api/v1/v7/routing/inventory`, `/api/v1/v7/team/status`, `/api/v1/v7/team/workspaces`, `/api/v1/v7/team/agents`, `/api/v1/v7/team/plans`, `/api/v1/v7/team/reviews` |
| Open plan detail | `GET /api/v1/v7/team/plans/:planId` (also awaited after every reload while a plan is selected) |
| Add/replace an inventory observation | `PUT /api/v1/v7/routing/inventory/:id` `{expectedRevision, entry}` (entry is a full JSON observation; id in the body must equal the path id) |
| Decision tester (read-only) | `POST /api/v1/v7/routing/decide` `{request}` — request whitelist only: `mode`, `modelId`/`provider` (strict), `preference`, `sensitivity`, `requiredCapabilities`, `requiredTools`, `contextTokens`, `memoryBudgetMb`, `minQuality`, `budgetLimitMinor`, `estimatedTokens`, `excludeCandidateIds`, `localOnly` |
| Provider handoff preview (read-only) | `POST /api/v1/v7/routing/handoff/plan` `{checkpoint, fromCandidateId}` |
| Create workspace team config | `POST /api/v1/v7/team/workspaces` `{expectedRevision, workspaceId, workflows?}` |
| Save planning agent registry | `PUT /api/v1/v7/team/agents` `{expectedRevision, agents}` |
| Create plan from workspace template | `POST /api/v1/v7/team/plans` `{expectedRevision, workspaceId, goal, template, complexity, tasks, planId?}` |
| Edit plan goal (draft only) | `POST /api/v1/v7/team/plans/:planId/edit` `{expectedRevision, planRevision, patch:{goal}}` |
| Assign from registry | `POST /api/v1/v7/team/plans/:planId/assign` `{expectedRevision, planRevision}` |
| Activate (owner, confirm) | `POST /api/v1/v7/team/plans/:planId/activate` `{expectedRevision, planRevision}` |
| Ownership grant / transfer / revoke | `POST /api/v1/v7/team/plans/:planId/ownership/{grant,transfer,revoke}` with `expectedRevision` (`resources` omitted on revoke = revoke all) |
| Issue handoff (confirm, server redacts) | `POST /api/v1/v7/team/plans/:planId/handoffs` with `expectedRevision`, `planRevision`, taskId/from/to/baseCommit/changedFiles/acceptedDecisions/evidence/outstandingQuestions/nextStep + optional resources |
| Add finding | `POST /api/v1/v7/team/reviews/:reviewId/findings` `{expectedRevision, criterionId, summary, severity, reproduction:{steps,expected,actual}}` |
| Resolve finding | `POST /api/v1/v7/team/reviews/:reviewId/findings/:findingId/resolve` `{expectedRevision, evidence}` |

No new backend route, path parameter, actor/owner/tenant/grant field, optimistic local mutation or fake state was added. Every successful or failed server mutation awaits a fresh 7-GET reload (plus the selected plan-detail GET) before the UI reflects state; a failed action leaves the server state unchanged and paints the refreshed state plus the real error. A mutation 2xx payload is validated too (unexpected shape = action failed). A failed refresh clears only that section's previous data.

### Routes deliberately not exposed (honest read-only / not attempted)

This is a coherent subset, not all 53 routes. Not offered in this UI: policy write (`PUT /routing/policy`), runtime import (`PUT /routing/runtime`), outcome recording (`POST /routing/outcomes`), checkpoint validate (`POST /routing/checkpoints/validate`), full inventory replace, entry state patch, workspace patch/delete, task-level edit, schedule, plan validate, ownership check, stored-handoff re-validate, review open/resubmit/decision. Policy/runtime are shown read-only as stored JSON; reviews decisions are shown from the list read-only. The UI does not claim those actions happened.

### Fail-closed states

- **401 / 403** → whole-card owner-only blocked state; all section data, decision result, plan detail and forms cleared.
- **404** → per-section `unsupported`; section data cleared, its forms gone, other healthy sections stay.
- **503** → per-section `unavailable` with the real code (e.g. `v7/routing-state-unreadable`); section data cleared, other healthy sections stay.
- **Malformed / unexpected 200 payload** → per-section `invalid`; never rendered as values (validators for routing status/inventory, team lists, plan detail, decision, handoff plan).
- **Network failure** → per-section unreachable message; no stale data.
- **409** (stale `expectedRevision` / `planRevision`) → real conflict code shown, live state re-read, retry uses the refreshed revision (covered in VM + live E2E).
- **A fresh 200 refresh recovers** and clears section errors.
- Non-owner: zero V7 Routing/Auto Team requests sent.

### No optimistic fake / refresh model

- `settingsV7RoutingUi` starts unloaded; loading shows honest placeholders. Forms and results appear only after their real GETs succeed (decision tester and routing handoff preview stay unavailable while status/inventory failed).
- No polling timer; the block contains no `setTimeout`/`setInterval`. Refresh uses the same loader; manual refresh preserves all form drafts and the open plan selection.
- Changing a decision field and submitting clears the previous decision result before the request (so an old decision can never be read as the new one); invalid client input sends nothing and keeps the previous state untouched.

---

## 3. Rendered content

| Section | Content |
|---|---|
| Routing status | revision, savedAt, schema, inventory count, stored policy preference/localOnly/spendCap/maxRetries/allowed billing routes, runtime failures/attempts/spend (minor units), stored policy JSON and runtime JSON in `<details>`. Explicit note: **entitlement is a stored observation, never inferred — unknown is never shown as entitled**; the local billing-route default is named as the pure module's documented rule. |
| Inventory list | per entry: provider/model, locality, billingRoute, entitlement badge + basis + checkedAt, observed `statuses[]` (independent dimensions; no flags observed = `unknown`), version/digest, context/memory, capabilities/tools, measured metrics, stored failure (+retryAt), stored observation JSON, "Load into inventory editor". |
| Inventory editor | JSON textarea + `Load template` + `Save inventory entry (PUT)`; client-side checks: valid JSON object with non-empty string id. Full replace at the latest routing revision; on 409 re-reads and the retry uses the refreshed revision. |
| Decision tester | every supported **request** field (mode/modelId/provider/preference/sensitivity/capabilities/tools/contextTokens/memoryBudgetMb/minQuality/budgetLimitMinor/estimatedTokens/excludeCandidateIds/localOnly). Integers validated client-side (non-negative, minQuality ≤100); strict requires a non-empty modelId before sending. Result: outcome badge, reason, counts, selected candidate details (score, cost, measured inputs, version/digest), strict detail (matched ids, fixed, no substitution), blockers (code/candidate/message/wait), rejected alternatives (code+codes+reason+retryAt), owner options (code/label/requiresOwner/providers), waitUntil, handoff guard detail JSON. |
| Provider handoff preview | checkpoint JSON + fromCandidateId → allowed/blocked, code, reason, from/to destination, blockers/options, reconciled checkpoint summary + **omitted credential-looking fields** (server-redacted `omittedFields`), read-only. An unreconciled checkpoint renders no summary. |
| Auto Team status | state revision, savedAt, counts (workspaces/plans/activePlans/ownerships/handoffs/reviews/agents), roles; planning-only note. |
| Workspaces | list of configs with manual/automatic template names+roles and workflow refs (opaque, enabled); create config form (workspace id + optional workflows JSON); manual/automatic templates default to runtime role definitions. |
| Agent registry | list of agents (roles/capabilities/tools/available/costLimit/independent…) and a JSON registry editor (`Load current registry`, `Load example`, `Save (PUT)`). Metadata only — never runtime permissions. |
| Plans list | per plan: goal, id, workspace, status badge, revision, template mode, complexity, task/owned counts, `Open plan detail`. |
| Create plan | workspace id, optional planId, goal, template mode, complexity, tasks JSON textarea + example; the runtime validates roles/file scope/tools/cost/dependency graph; a cycle 400 is shown with the real `dependency/cycle` code and nothing fake is added. |
| Plan detail | goal/status/revision/workspace, envelope (planning only), workflow refs, template roles, task list (id/role/title/owner/assignment/tools/allowed files/write files/cost/dependsOn/deliverable/test/stopCondition/deadline), edit-goal form (draft only), Assign and Activate buttons (disabled for active plans), ownership state (epoch, grants with resource/owner/epoch/token, history), ownership grant/transfer/revoke forms, handoff list (server redaction paths, omitted fields, invalidated count, evidence/decisions/questions), handoff issue form with confirm, reviews bound to the plan. |
| Review workbench | all reviews with status/holdReason/changeId/revision/author/reviewer/independence/criteria/findings (id, criterion, severity, status, reproduction steps/expected/actual)/decisions read-only; add-finding form (review/criterion/summary/severity/steps/expected/actual) and resolve-finding form (review/finding id/evidence). Decisions/resubmit are not offered. |

### Confirm dialogs (native `confirm()`, cancel sends nothing)

Activate plan (names the plan and the freeze consequence) · ownership transfer · ownership revoke · issue handoff (names from→to and task, notes server redaction + token invalidation). Cancellation sets an honest notice and sends no request. Other mutations rely on the explicit button click. All mutation requests include the latest `expectedRevision` (and `planRevision` for plan operations) captured from the loaded runtime state — there is no editable revision field to spoof.

---

## 4. Verification

| Command (from the worktree) | Result |
|---|---|
| `node --check apps/local-runtime/src/v3-client.js` and both new tests | pass |
| `node --test apps/local-runtime/test/v7-routing-ui.test.js` | **11 tests, 11 pass, 0 fail** |
| Prior additive Settings VM run: `v7-remote-ui`, `v7-schedules-ui`, `v7-mission-ui`, `v7-controls-ui`, `v7-context-backup-ui` | **36 tests, 36 pass, 0 fail** |
| Prior settings UX run: `v65-settings-ux`, `v65-rtl-settings-ui`, `v65-settings-registry`, `v64-shares-ui`, `v64-capture-ui-polish` | **32 tests, 32 pass, 0 fail** |
| `npm test --workspace @shall/local-runtime` | **1200 tests, 1161 pass, 0 fail, 39 skipped** (opt-in live E2E files skipped) |
| `npm test` (all workspaces) | **exit 0 — 26 workspace suites, 2401 tests, 2360 pass, 0 fail, 41 skipped** |
| `SHALL_V7_ROUTING_UI_E2E=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V7_ROUTING_UI_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V7_ROUTING_UI_E2E_EVIDENCE=reports/evidence/v7-routing-ui-live-e2e.json node --test --test-reporter=spec apps/local-runtime/test/v7-routing-ui-live-e2e.test.js` | **1 test, 1 pass, 0 fail**; Chromium 161.0.8219.4; 5 screenshots; evidence `ok: true`; 4 confirm dialogs; 0 page errors |
| `node scripts/secret-scan.mjs` | see commit record / final line below |

The full-suite run rewrote the unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamp churn from an existing test); it was reverted with `git checkout --` and is not part of the commit.

### What the 11 VM tests cover

1. **Static** — real w234 route fragments, additive card/nav/group attrs, canonical 15 / legacy 20 / supplemental 3 unchanged, no canonical namespace use, no timers in the routing block, CSS token-only + phone collapse.
2. **Nav/search** — grouped entry, one nav button, own `v7RoutingMatch`, `1 matching settings panel` / `1 of 21 matching`, old pinned queries unchanged, default Account current, select + aria-current, renderSettings shows card and hides other V7 cards for a routing query.
3. **Load/render** — starts unloaded; loading placeholder; exactly the 7 real GETs; real revision/inventory/team values; observed entitlement unknown shown honestly; independent status dimensions; failure; workspace workflow refs; agents; plans; reviews; all decision request fields present; zero writes on load.
4. **Decision tester** — exact whitelisted request body (sensitivity/preference/capabilities/tools/context/memory/minQuality/budget/estimatedTokens/exclude/localOnly), read-only (no reload/write), wait/blocked rendering with blockers/rejected/options/strict/waitUntil, strict without modelId sends nothing, invalid integers send nothing, malformed 200 not rendered.
5. **Inventory save** — exact PUT path + `{expectedRevision, entry}`, full 7-GET re-read on success, stale 409 + re-read + refreshed retry, invalid JSON / missing id send nothing, template + entry-edit click handlers.
6. **Team setup** — workspace create body/workflows, agents PUT body, plan create body + detail GET + selection, real cycle rejection (no fake plan, re-read), 404 workspace-config-required failure re-read.
7. **Plan lifecycle** — detail GET + task/ownership render, edit-goal body (`expectedRevision`+`planRevision`+patch), stale planRevision 409 + re-read, assign body + owner after reload, activation confirm cancel sends nothing, confirm sends the exact body and status active, active-plan edit refused client-side with zero requests, plan-close click.
8. **Ownership/handoff/review** — grant/transfer/revoke exact bodies (revoke omits `resources` to mean all), epoch/owner changes, handoff exact body + omitted resources + server `redactedFields` rendered + raw secret never in returned state, missing evidence sends nothing, finding add exact reproduction + resolve exact evidence, missing reproduction sends nothing.
9. **Routing handoff preview** — invalid JSON sends nothing, exact `{checkpoint, fromCandidateId}` body, read-only (no reload/write), unreconciled blocked render, `omittedFields` redaction shown, allowed:true destination, missing fromCandidateId sends nothing.
10. **Fail closed** — 403 & 401 block + clear all state + no forms; recovery; 404 only teamPlans clears only plans and keeps routing; 503 routing shows the real code; malformed inventory invalid; non-owner zero requests and no forms then recovery; errors cleared after real refresh.
11. **Refresh** — 7 GETs + open detail GET, drafts preserved, no writes, no timers, failed refresh keeps drafts, recovery clears errors.

### Live E2E evidence (signed-in owner, real w234 routes)

`reports/evidence/v7-routing-ui-live-e2e.json` records `ok: true`, Chromium 161.0.8219.4 and:

- sign-in via loopback IdP; workspace id from the signed-in route; empty boot routing state.
- **seeded via real PUT inventory routes** (expectedRevision chain): `local-live` (local/ollama, entitled, healthy), `remote-a` (remote/deepseek/deepseek-chat, entitled, api, quality 92), `remote-b` (remote/deepseek/deepseek-reasoner, **entitlement unknown**). Real inventory GET confirms 3 entries and the unknown entitlement stays `unknown`.
- Settings nav: 20 legacy + V7 Controls/Data/Mission/Schedules/Remote + **1 V7 Routing & Auto Team entry in its own group**; 15 canonical cards; search `v7 routing` → status `1 matching settings panel`, nav `1 of 21 matching`, search keeps focus; clear + nav click focuses `#v3-settings-v7-routing` and sets `aria-current="true"`.
- rendered inventory: 3 entries, `entitled`/`unknown` attributes, observed statuses (installed/healthy), the honesty note, revisions 4 and count 3.
- **decision tester through the UI + real `/decide`**:
  - auto/internal → `selected` `local-live`; unknown-entitlement remote rejected `entitlement_unverified`; ranked remote-a below;
  - strict remote-a/deepseek → `selected` remote-a with strict detail;
  - real `POST /routing/outcomes` quota_exhausted for remote-a → refresh → strict remote-a → **wait**, no selection, blocker `quota_exhausted`, rejected local-live `strict_model_fixed`, option `switch_to_auto` offered but not applied;
  - auto → local-live selected, remote-a rejected `quota_exhausted`;
  - sensitivity confidential → local-live selected, remotes rejected `local_only`;
  - real quota_exhausted for local-live → refresh → confidential auto → **wait**, selected empty, remotes rejected `local_only`, never falls back to remote.
- **inventory editor**: API advanced the revision behind the page → UI save shows 409 `v7/revision-conflict`, refresh shows the new revision; second save succeeds, `local-live-2` appears in the UI and inventory count is 5.
- **Auto Team via UI**: create workspace config for the signed-in workspace; save two planning agents (researcher + independent reviewer); create `plan-live` from the workspace template + example tasks (API truth: draft, revision 1); create `plan-cycle` with a real two-task dependency cycle → UI shows 400 `dependency/cycle`, API plan list has no `plan-cycle`; assign → t1 owner `agent-researcher`; activate (dialog) → API truth status `active`.
- **ownership**: grant `worker-live` on `docs/research.md` → epoch 1; transfer → `worker-2` epoch 2; issue handoff (dialog) `worker-2 → worker-3` → API truth: `redactedFields: ['$.evidence[0]']`, `[REDACTED]` value, raw `sk-live-…` secret absent from the returned handoff, ownership → `worker-3`; revoke (dialog, blank resources) → grants empty (epoch 3). UI shows `redactedFields: $.evidence[0] · omittedFields: none · invalidated tokens 1` and `[REDACTED]`.
- **review**: open through the real route with independent registered reviewer (status `in_review`), refresh + review rendered; add a finding (criterion `crit_a`, steps/expected/actual, severity) → real review finding; resolve with evidence → finding status `resolved` in API + UI.
- mobile 390×844 after reload: Settings nav collapsed, toggle opens, routing nav click focuses + aria-current, view overflow 0, document overflow 0, card 366 ≤ 390, widest code overflow 0 → screenshot.
- 4 native confirm dialogs (activate, transfer, handoff, revoke); 0 page errors; 0 request failures; intentional negative responses only: 1× 400 `dependency/cycle`, 1× 409 `v7/revision-conflict`, plus the pre-existing 503 `/api/v1/updates/status` baseline (2, counted/excluded); no other failed HTTP/console errors.

**Screenshots:** `v7-routing-ui-desktop-top.png`, `…-desktop-decision.png`, `…-desktop-handoff.png`, `…-desktop-review.png`, `…-mobile.png`.

**Environment / limits of the proof:** temp in-memory SQLite + fresh temp data dir + loopback test IdP; synthetic owner-supplied inventory/plans/agents/ownership/reviews; no real provider, paid call, credential or dispatch. No `v7Now` seam is used — the outcome `at`/`retryAfterMs` and the real clock are used.

---

## 5. Deliberate limits / integration notes (do not overclaim)

- **No new backend / scheduler / executor / dispatch.** The UI calls only existing w234 routes. Decisions are read-only advisory; Auto Team assign/activate/ownership/handoff/review are planning records; nothing creates prompts, schedules, provider calls, spend or delegation.
- **Not all 53 routes are exposed** (list in §2). `PUT /routing/policy` has no editor: policy is shown read-only JSON. Outcome recording, runtime import, checkpoint validate, schedule, validate, ownership check, workspace patch/delete, task-level edit, review open/resubmit/decision are not offered.
- **JSON textareas are used** for inventory entries, the planning agent registry and plan tasks (with templates/examples + server-side validation). This is the "simple" editor; there is no per-field builder for every inventory/metrics/envelope field.
- **Entitlement is owner-supplied observation.** The UI never infers `entitled`; `unknown` is shown as unknown and is rejected by the pure decision as `entitlement_unverified`. A local billing route still follows the pure module's documented default when the observer omits entitlement (the UI prints this rule).
- **Ownership tokens are displayed** in the owner-only ownership list (resource/owner/epoch/token). They are deterministic, derive from `(planId, resource, epoch, owner)` publicly and are returned by the owner route; they are coordination tokens, not secrets. The ownership/check route is not exposed.
- **No polling** for this card; manual Refresh + post-mutation reload only. Existing w220 poll untouched.
- **Handoff redaction** is the pure module's key/value-pattern sanitizer (not DLP); the UI shows the `redactedFields` / `omittedFields` paths returned by the server and never re-implements redaction. The owner's own draft textarea still holds what they typed until they change it.
- **Review decisions/resubmit are read-only.** Findings add/resolve only. Review independence is registry metadata (w234 limit), not cryptographic identity.
- **Mobile** is Chromium 1440×900 + 390×844 viewport emulation only; no physical phone, native WKWebView, screen-reader pass or pixel-diff baseline is claimed.
- **A11y:** labels/`for`, `aria-labelledby` sections, `aria-live` body, native buttons/selects/inputs, `role=alert`/`status`; JSON textareas are plain `<textarea>`.
- **State growth/single-process** limits are inherited from w234 (see `v7-routing-team-wiring.md` §7).

## 6. Integration notes

- Only `v3-client.js` / `v3-style.css` overlap with other frontend work. The V7 Routing block is self-contained and placed after the Remote Control block and before `// V6.5 — Settings → Models`; additive hooks in the existing Settings/search/nav/handler code use the same pattern as V7 Mission/Remote.
- Event delegation: `handleViewClick` settings branch checks `dataset.v7RoutingNav`, then calls `handleSettingsV7RoutingClick(t)` at the end (dataset `v7rtAction` with `v7rtPlanId` / `v7rtEntryId`); `handleViewChange` and input call `handleSettingsV7RoutingChange/Input`. Card forms use buttons; `handleSettingsV7RoutingClick` covers refresh, template/example loaders, entry-save, decide, routing-handoff, ws-create, agents-load/example/save, plan-example-tasks/create/open/close/edit-goal/assign/activate, ownership-grant/transfer/revoke, handoff-issue, finding-add/resolve.
- Loader called on `loadCurrentView` (Settings) and `openAccountSettings`; card inserted in `renderSettings` after Remote Control; nav group after Remote Control's group.
- Handoff to integrator: inspect `git diff --stat`, run the targeted VM suites and the live E2E above, then merge `swarm/v7-routing-ui`; no worktree servers/browsers/background processes were left running.
- Commit SHA of the completed change is reported in the worker's completion message (branch HEAD of `swarm/v7-routing-ui`).
