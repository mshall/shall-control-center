# V7-A1-06 — independent validation: workspace tree runtime, HTTP + UI (SW-591)

> **Status:** `INDEPENDENT_VALIDATION` · `VERIFIED_TEST` (targeted, keychain-free) — **4/4 new independent validation tests pass** (incl. the opt-in live Chromium pass), **31/31 existing w578/w580 workspace-tree tests pass**, existing opt-in live e2e **1/1**, secret scan **PASS (0 findings)**, **0 product source edits**, **0 blocking defects inside the declared w578/w580 claims**. One documented residual was independently reproduced (W591-G1) and remains open.

**Task:** `SW-591/V7-A1-06/WORKSPACE-RICH` · **Worker:** `w591-ws-tree-audit` (reports to Lead / Integrator)
**Branch:** `swarm/v7-a1-06-workspace-tree-ui-validation` · **Base / validated head:** `bab8b14c4f2c13286a39b132fbb76c54e1c0929e`
**Worktree:** `.worktrees/worker-591-ws-tree-audit`
**Timeline:** tree `tree-5b69afa374319480` ("Shall Control Center V7.0 / V6.6 / V6.5 execution") · task `SW-591/V7-A1-06/WORKSPACE-RICH`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
**Evidence:** `reports/evidence/v7-a1-06-workspace-tree-runtime-ui-validation-2026-12-23.json`

> **Headline:** I independently re-exercised the merged w578 (model/store) and w580 (HTTP wiring + `/v3` sidebar tree) claims with my own fixtures over a real temp `createApp` + looped-back synthetic IdP (owner + signed-in non-owner), a real `createApp` owner journey, a restart-rehydration pass, and a real headless Chromium pass at 1440/390/360 incl. real pointer and CDP touch long-press. No product source was edited; only the three new validation files exist in the branch diff.

---

## 1. Result in one page

| Requested check | Independent observation | Verdict |
|---|---|---|
| Real temp `createApp` HTTP + loopback synthetic IdP owner/non-owner | Signed-out snapshot/`pin`/`trash` **401 `auth/not-signed-in`**; signed-in non-owner snapshot, trash list and **all 15 POST operations 403 `authz/route-not-wired`**; owner snapshot 200 `cache-control:no-store`, `windowId` echoed; `/v3` static modules public | **PASS** |
| Spoof isolation | Owner `pin` with body `actorId`/`ownerId`/`userId` = other user **and** query `actorId`/`ownerId`/`workspaceId` spoof → still owner pin (revision 0→1); overlay JSON `owners` keys **exactly `[ownerUser]`**; other actor has independent revision 0 and never sees the pin (HTTP gate + direct store read) | **PASS** |
| Unknown / other-workspace 404 | Foreign org workspace (other member's org) pin → **404 `workspace-tree/workspace-not-found`**; unknown workspace pin → **404**; cross-workspace item rename → **404 `workspace-tree/item-not-found`**; refused writes do not bump revision or create an overlay scope | **PASS** |
| Revision conflicts | Stale content revision → **409 `workspace-tree/revision-conflict`** `{expectedRevision, revision}` and no write; stale window revision → **409 `workspace-tree/window-revision-conflict`**; stale `enabledModes` → **409 `workspace-tree/revision-conflict`**; missing `expectedRevision` → **400** | **PASS** |
| create folder / general chat / project chat | `folder:f_*`, `chat:gchat_*` (`source:'general_chat'`, `projectId:null`), `chat:conv_*` (`source:'conversation'`, canonical `conversations` row) — all via real HTTP, each bumping content revision exactly 1 | **PASS** |
| pin/unpin one reference counted once | Pin folder twice + pin project chat → exactly one pin reference per key, exactly one tree node per key, `pinned:true`, smart-view counts unchanged; unpin is per item and leaves 0 pins at the end | **PASS** |
| reopen: selection/recency, no auto-expand | `reopen` → `selectedId`, `workspaceId`, revision +1, windowRevision +1; `expandedIds` identical before/after; model selection is `hiddenInCollapsedSubtree:true` and project/chat remain collapsed; Recent lists the reopened chat **first** | **PASS** |
| Impact preview with a real active run + keep required | Preview from a real running `prompt_runs` row + active schedule: `runningRuns:1`, `activeSchedules:1`, `requiresActiveWorkDecision:true`, `choices:['keep']`, 24-hex token. No token → **409 `impact-acknowledgement-required`**; token without decision → **409 `active-work-decision-required`**; `pause` → **400 `active-work-decision-unsupported`** (no state change); `{decision:'keep'}` → 200; run stays `running`, active schedule stays `active` | **PASS** |
| Archive blocks new execution (tree) | After archive: create-folder/create-chat/move into the archived project → **409 `archived-parent`**; rename → **409 `archived`**; descendants report `archived:true`,`writable:false`; revision unchanged by all rejects | **PASS** |
| Archived smart view | Archived view includes the project + repo + canonical chats; count ≥4; item drops out of Running Now/Recent/All Workspaces unfiltered sets; model counts come from `smartViews` | **PASS** |
| Restore: `reactivated:false`, no resume URL, selection unchanged | `restored:true, reactivated:false, resumedSchedules:0, resumedRuns:0, selectionChanged:false`; `windows['pane-a']` and `windowRevisions` **byte-identical** before/after; selection stays the project chat, not auto-expanded; run stays `running`, completed stays `completed`, active schedule stays active, paused schedule stays paused. Live browser: URL identical after restore; notice says “Nothing was resumed or auto-opened.” | **PASS** |
| Trash reversible undo; closure rows unchanged; no source repo deleted | Folder+child trash: no token →409; token →200 `trashed:true, reversible:true, token trash_*`; snapshot hides closure; trash list shows it; **canonical table counts identical**; undo restores both + empties trash list; counts identical. Project with repo+chat: closure includes repo and chat; repo row **deep-equal before/after**; no rows deleted; undo brings both back | **PASS** |
| Move self/cycle/duplicate rejection + preview token | Self → **409 `move-into-self`**; descendant → **409 `move-cycle`**; duplicate sibling → **409 `duplicate-target`** (`details.duplicateKey`); workspace not movable → 409; rejected moves never bump revision. Cross-workspace: no token →409; archive-action token refused; pre-bump move token stale after an unrelated create →409; fresh preview token accepted →200 `crossScope:true`, subtree (folder + child folder + nested shared folder) all moved to ws2 | **PASS** |
| Window state / enabled modes per-window persistence | pane-a state (selection + expansion + `code`) → window rev 1, content revision unchanged; pane-b has no window entry; pane-b (`game`) does not mutate pane-a; stale pane-a write → 409; `setEnabledModes(['chat','code'])` → own revision 1, `windowsModeUnchanged:true`, `windowsWithDisabledMode:['pane-b']`, pane-b stays `game`, content revision unchanged; stale modes →409; saving disabled `game` → **409 `mode-not-enabled`**; pane-b model `modeEnabled:false` | **PASS** |
| Restart rehydrate | New `createApp` on the same temp DB/dataDir: content revision, `enabledModesRevision`, `enabledModes`, **exact** window map + window revisions, **deep-equal** item list, per-pane selection/expansion/mode, and the cross-workspace moved subtree all rehydrate | **PASS** |
| UI: ellipsis / right-click / keyboard / long-press same menu | Live Chromium: ellipsis 11 project actions; right-click and Shift+F10 get the **identical action-id array**; Escape closes + returns focus; right-click pane head opens no tree menu; ArrowDown moves roving focus; Space persists selection and keeps focus without expanding; reload rehydrates selection. **Mouse long-press 650ms opens the same menu while held; the suppressed open never fires (URL + selection unchanged after 950ms).** **CDP touch long-press** in a fresh `hasTouch:true,isMobile:true` 390px context also opens the same menu; ellipsis is opacity 1 without hover; target ≥44px | **PASS** |
| UI: status colour + text + icon | All six statuses rendered from real data: `in_progress` In Progress loader-circle ↻, `blocked` Blocked circle-slash ⊘, `done` Done circle-check ✓, `pending` Pending circle-dashed ◌, `action_needed` Action needed hand ✋ (aria `responsible: You`), `paused` Paused pause-circle ⏸; six **distinct computed colours**, `role=img`, non-empty glyphs | **PASS** |
| UI: smart-view counts | DOM order of 8 ids/labels matches the server model exactly; every DOM `.wt-smart-count` equals the count computed by `createWorkspaceTreeModel` from the live HTTP snapshot; after UI archive the Archived DOM count equals the new model count; Blocked smart view lists the blocked project only | **PASS** |
| UI: archived send guard | Browser navigates to the archived project destination (`data-tree-destination[data-tree-archived=true]`); type + Enter → toast “This destination is archived. Restore it before sending new work.”; **count of `prompt_runs` for that project unchanged**; text stays in composer | **PASS** |
| UI: restore without route change | Archived smart view row offers Restore, not Archive/Trash; clicking Restore → notice contains “Nothing was resumed”; URL unchanged; window snapshot identical; project archived false; run still running | **PASS** |
| UI: 390 / 360 overflow | At 390 and 360: `documentElement.scrollWidth` and `body.scrollWidth` ≤ innerWidth+1; tree host `scrollWidth` ≤ `clientWidth`+1; tree bounding box inside viewport; first six row targets ≥44px; ellipsis opacity 1 on focus; sidebar opens then Escape closes; zero page errors and no unexpected `/workspace-tree` HTTP failures | **PASS** |
| Gap / pre-fix findings | **W591-G1** (pre-existing documented w580 §5 limit, independently reproduced): after successful archive+keep, direct `POST /api/v1/prompts` with a valid `mode` (`ask`/`execute`) **still returns 201 and queues new prompt_runs**. The `/v3` `sendPrompt()` guard blocks only the composer. See §4. | **Reproduced residual, not blocking the declared slice** |
| Targeted keychain-free matrix + secret scan | New validation 4/4 with UI env (3/3 + 1 opt-in skip default); existing w578/w580 tests 31/31; existing live e2e 1/1; secret scan **PASS — 2,180 tracked text files, 0 findings** | **PASS** |

---

## 2. Files (new only; no product/source edits)

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js` | **NEW** — 4 independent validation tests, own fixtures/probes, no existing-test helper imports. |
| `docs/implementation/workstreams/v7-a1-06-workspace-tree-runtime-ui-validation.md` | **NEW** — this handoff. |
| `reports/evidence/v7-a1-06-workspace-tree-runtime-ui-validation-2026-12-23.json` | **NEW** — machine-readable result, commands, findings. |

**Not touched:** every product/source file (`app.js`, `v3-client.js`, `workspaceTree*.js`, CSS), every existing test, migrations, help content, manifests/lockfiles. No merge, push, or main edit. `git diff --stat` is empty; the three files above are the only untracked/new files in the commit.

Inputs read: `docs/implementation/workstreams/v7-a1-06-workspace-tree-first-slice.md`, `…workspace-tree-runtime-ui.md`, `apps/local-runtime/src/workspaceTree.js`, `workspaceTreeStore.js`, `v7WorkspaceTreeWiring.js`, `workspaceTreeUi.js`, `v3-client.js` workspace-tree section, `v3-style.css` `.wt-*` block, `app.js` gate/registration, and the existing w578/w580 tests.

---

## 3. What was independently exercised (own fixtures)

### 3.1 Real temp `createApp` + loopback synthetic IdP

- Temp SQLite file + temp `dataDir`, gated loopback provider on a dynamically reserved `127.0.0.1` port; owner + second user linked through the real `AccountMigrationService` (then demoted to `engineer`/`member`), plus a second organization/workspace that only the other user belongs to.
- `SHALL_GOOGLE_*` env set explicitly; provider closed and original `SHALL_*` env restored in `after`.
- Anonymous **401**; non-owner **403** on snapshot, trash list and every mutation path; owner **200**; wrong method **405 + `allow: POST` + no-store**; static `/v3/workspaceTree.js` / `/v3/workspaceTreeUi.js` remain **public 200** JS.
- Body + query spoof results are persisted **only** under the verified owner id (overlay JSON assertion) and never leak into the other actor's fresh overlay/revision. Foreign/unknown workspace and cross-workspace item are **404** with no revision bump.

### 3.2 Owner HTTP journey (`createApp` in-memory, legacy local owner)

Own fixtures: workspace 2, projects `p1`/`p2`, conversations `c1`/`c2`, two source repositories, one `running` + one `completed` prompt_run for `p1`, one active + one paused real schedule for `p1`, one pending occurrence. Then the full flow described in §1: create folder/general chat/project chat → pin/unpin → reopen (selection + recency, collapsed selection) → stale revision 409 → impact preview (real counts) → missing token / missing keep / pause refused → keep → archive → archived descendants + Archived view → tree gates → restore flags + byte-identical window + work states unchanged → folder closure trash/undo → project+repo+chat closure trash/undo with canonical row-count + repo-row deep equality checks.

### 3.3 Move / window / mode / restart (temp DB file)

- Self/cycle/duplicate/invalid-parent/workspace-not-movable rejections; valid in-workspace move; cross-workspace preview-token binding (action + revision) and subtree move; revision unchanged by every rejection.
- Two independent windows (`pane-a`, `pane-b`) with independent window revisions; content revision never moves on window/enabled-mode writes; stale window/enabled-mode rejects; disabled mode stays on its pane and reports `modeEnabled:false`; model pane enabledModes from snapshot.
- Real `db.close()` → new `createApp` on same `dbPath`/`dataDir` → deep-equal items, exact windows + windowRevisions, enabledModes/revisions, selection, expansion, and moved subtree all rehydrate.

### 3.4 Live Chromium (opt-in env, keychain-free, in-memory SQLite, dynamic port)

- Seeded six projects with real rows covering **all six statuses**, real `action_items`, a real repository, one running + one completed run (for the impact dialog).
- Verified status colour+text+icon / distinct computed colours; 8 smart views + counts vs server model; ellipsis/right-click/keyboard menus equal; empty-space right-click no-op; Escape focus return; ArrowDown roving; Space select+persist (no expand); reload rehydrate; mouse long-press **and** real touch (CDP `Input.dispatchTouchEvent`, 390px `hasTouch:true,isMobile:true`) long-press equal menu with suppressed open; Blocked smart view list + same-menu; impact dialog counts + disabled confirm → explicit keep → enabled → archive; Archived smart view + restore (URL unchanged, window identical, run still running); archived destination send guard with no new prompt_run; 390/360 overflow + touch sizes + ellipsis opacity; zero page errors.
- Screenshots produced during the run (not committed): `/tmp/w591-tree-ui-shots/desktop-1440.png`, `drawer-390.png`, `drawer-360.png`.

---

## 4. Findings (no source fixes performed)

### W591-G1 — server-side prompt creation is not archived-gated (pre-existing documented residual)

**Severity:** medium for the product claim “archive blocks new execution”; **not introduced by w578/w580** and already listed as an honest limit in `v7-a1-06-workspace-tree-runtime-ui.md` §5 (“other execution entry points (e.g. schedule send-now buttons outside sendPrompt, API-level prompt creation) are not re-gated in this slice”).

**Independent reproduction (own in-memory `createApp` fixture):**

1. Seed a project + conversation + a real `running` prompt_run; archive the project through the tree with preview token + `{decision:'keep'}` → `200`, project row `status='archived'`.
2. Direct `POST /api/v1/prompts` with `{projectId, conversationId, promptText, mode:'ask', priority:'medium', commandId}` → **201**, `status:'queued'`; same with `mode:'execute'` → **201**, `status:'queued'`; `prompt_runs` went from 1 to 3 (`pr_…` queued rows).
3. The `/v3` composer guard was separately proven to block (live browser: toast + no new `prompt_runs`).

**Assessment:** the tree boundary (`create`/`move`/`rename` under an archived project → 409) and the `/v3` `sendPrompt()` guard both pass; only the server-side prompt-creation boundary still accepts work on an archived project. This matches the declared limit. **Follow-up (not done here, source edits out of scope):** enforce the archived state at `/api/v1/prompts` creation (or a shared execution gate), and cover schedule send-now/other execution entry points.

### W591-V1 (closure, not a defect) — w580 “long-press modelled/static only” is now live-exercised

w580 §2/§5 said long-press was only statically asserted and not exercised in live Chromium. This validation exercised it with a real headless Chromium at 650 ms hold, both **mouse pointer** and **touch pointer via CDP `Input.dispatchTouchEvent`** in a `hasTouch:true,isMobile:true` 390px context: the same menu opens while the pointer is held, `mouseup`/`touchend` then a 950 ms wait leaves the URL and persisted selection unchanged (the row-open suppression works), and the touch ellipsis is opacity 1 without hover. No defect found.

**No blocking defect was found in the w578/w580 claims inside the tested scope. Remaining w580 limits are unchanged** (see §5). No pre-fix source change was made.

---

## 5. Honest limits / out of scope

- **No full `npm test`; no Keychain / SecureStore / credentials test** (explicit stop rule). Only the targeted keychain-free files below were run.
- The live Chromium pass runs in **legacy local-owner mode (auth unconfigured)**. Owner-only 401/403 was verified at HTTP with a real loopback IdP, not inside a signed-in browser session.
- **No real screen reader / axe pass**; ARIA roles/labels/expanded/selected/icon/colour are DOM/computed-style asserted only.
- **Not implemented / unchanged in this slice (read, not re-validated as features):** drag-and-drop, pause/stop for active work (only `keep`), server-side archive execution gate (W591-G1), background sync/polling between tabs, repo-less chat message bodies (metadata only), RTL/Arabic tree chrome, Settings exposure for enabled modes/preferences, help articles.
- `preferences` per-window persistence was not exercised separately in the validation (selection/expansion/mode were); per-window state/reload uses the same `saveWindowState` path.
- The live pass is opt-in (`SHALL_W591_WORKSPACE_TREE_UI=1`); the default targeted run skips it (3 pass, 1 skip) and the full 4/4 needs that env. Screenshots are local artifacts in `/tmp`, not committed.
- No production/packaged/live-qualification claim; no merge/push.

---

## 6. Verification commands actually run (from the worktree)

```
# new validation (keychain-free; live Chromium test is skipped without the env)
node --test apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js
# → 4 tests: 3 pass, 1 skipped (opt-in)

# new validation incl. real Chromium
SHALL_W591_WORKSPACE_TREE_UI=1 \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js
# → 4 pass, 0 fail, 0 skipped (~7.3s)

# existing w578/w580 targeted set (keychain-free)
node --test \
  apps/local-runtime/test/v7-a1-06-workspace-tree-model.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-store.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-wiring.test.js \
  apps/local-runtime/test/v7-a1-06-workspace-tree-ui.test.js
# → 31 pass, 0 fail, 0 skipped

# existing opt-in live Chromium e2e
SHALL_V7_WORKSPACE_TREE_UI_E2E=1 \
  node --test apps/local-runtime/test/v7-a1-06-workspace-tree-ui-live-e2e.test.js
# → 1 pass

# secret scan
node scripts/secret-scan.mjs
# → PASS: 2,180 tracked text files, 0 findings (current tree only)
```

Observed on 2026-12-23 (Asia/Dubai) in the worktree at base `bab8b14c`.

---

## 7. Resumable log

Branch `swarm/v7-a1-06-workspace-tree-ui-validation`, base `bab8b14c4f2c13286a39b132fbb76c54e1c0929e`.
Validation files committed as a new-files-only commit; see `git log -1` / the evidence JSON for the commit SHA.
Next command after a merge:
```
SHALL_W591_WORKSPACE_TREE_UI=1 node --test apps/local-runtime/test/v7-a1-06-workspace-tree-runtime-ui-validation.test.js
```
