# V10 UX workspace hierarchy — independent audit (UX-WORKSPACE-AUDIT / w672)

> **Status:** `VERIFIED_TESTED` (independent, local, synthetic fixtures) · **Verdict:** **PASS_WITH_FINDINGS** · **Scope:** w664 workspace-tree model/UI/store/wiring + its committed evidence, re-tested on the w664 F2-F4 follow-up.
>
> **F2/F3/F4 are fixed and independently confirmed** on `e047eec7248e2a06c893fe5504eae7b4f3f2a539` (branch `swarm/ux-workspace-hierarchy`, parent `bbe6e420`). The only remaining finding is **F1 Medium**: `v3-client.js` is not wired at this SHA (known integration residual). **Do not claim live `/v3` adoption or a live-browser verification:** the screenshots are static synthetic fixtures.

- **Task:** `UX-WORKSPACE-AUDIT`
- **Initial audited candidate:** `bbe6e42095ee3f9a836fc5fe25d0d15ac13bb7a6` (w664)
- **w664 follow-up fix commit:** `e047eec7248e2a06c893fe5504eae7b4f3f2a539` (F2/F3/F4 fixes; parent = initial candidate)
- **Integration base:** `11f90ecbcee6b10e9b398b0608d044b86f965766`
- **Worktree / branch:** `.worktrees/worker-672-ux-workspace-audit` / `swarm/ux-workspace-audit`
- **As of:** 2026-12-24 (Asia/Dubai; follow-up pass)
- **Audit-owned additions:** this doc, `apps/local-runtime/test/v10-ux-workspace-hierarchy-independent-audit.test.js`, `reports/evidence/v10-ux-workspace-hierarchy-independent-audit-2026-12-24.json`. The follow-up commit only updates these three audit files; no product, w664 test/doc, ledger, CP/R01 or other workstream edits.

## 1. Follow-up result — F2/F3/F4 closed on e047eec7

| ID | Original severity | Fix observed in e047eec7 | Independent confirmation |
|---|---|---|---|
| **F2** | Medium | `treeVisibleKeys(model, view, options)` now accepts `{searchQuery}` / a bare string and runs the same `effectiveTreeSearch` as the rendered body; `treeRovingKey(model, ui)` forwards `ui.searchQuery`; `renderWorkspaceTreeBodyHtml` computes focus from the normalized effective view+query it renders. Flat smart-list/search rows now always carry `data-tree-row-target` and a roving `tabindex`. | **CLOSED.** My original override reproduction now returns `treeVisibleKeys(model,'all_workspaces',{searchQuery:'done'}) === ['chat:cDone']`, `treeRovingKey(...)= 'chat:cDone'`, and the rendered hit is `chat:cDone tabindex="0"` with exactly one tab stop. The persisted-search/recent override renders `chat:cDone` with `tabindex="0"` too. A normal smart list also has one tab stop (`chat:cBuild`). An explicit empty search override clears the active persisted query and roving matches. |
| **F3** | Low | `normalizeTreeSearchQuery` bounds by Unicode code points via `Array.from(collapsed).slice(0, 120).join('')`; the 120 code-point bound no longer splits a surrogate pair. | **CLOSED.** `119*a + 😀` stays whole (120 code points / 121 UTF-16 units, `isWellFormed()` true); appending `x` drops only the 121st code point; the result has no trailing lone high surrogate. ASCII >120 is still bounded to 120. |
| **F4** | Low (test/doc accuracy) | w664 removed the vacuous "folders are not returned" assertion. Its test now proves folder and workspace-root hits (`release notes` → `folder:release` with breadcrumb; `engineering` → `workspace:w1`) and All Workspaces excluding archived. Its handoff was reworded for the same semantics. | **CLOSED.** My independent test continues to prove folder `ＡＬＰＨＡ design` is returned for `alpha`, and now also proves `Atlas Studio` → only `workspace:w1`; neither is an exception to the documented non-archived-node candidate set. |

No open product/test finding remains from the original F2/F3/F4 characterization. The defect-pinning assertions were inverted to assert the fixed behaviour and remain as regression coverage.

## 2. Remaining open finding

| ID | Severity | Finding | Evidence / impact | Suggested action |
|---|---|---|---|---|
| **F1** | **Medium** (known integration residual, not a hidden regression) | **Live `/v3` is not wired at this SHA.** `v3-client.js` is unchanged and still has **zero** `searchQuery` / `data-tree-search` / `model.view` references. It initializes local `wt.view: 'all_workspaces'` (~1141), builds the model without adopting `model.view` (~1160-1168), passes `view: wt.view` but no `searchQuery` to the renderer (~1289-1303), and `workspaceTreeSetView` (~1397-1400) only mutates local state. No input/clear listener exists. `handleWorkspaceTreePointerDown` (~2372-2410) still allows drag from flat search rows because `wt.view` is all_workspaces. | The updated renderer is already used by live `/v3`, so it renders an **inert search input** and can render a persisted query/results saved through the API. It neither persists typing nor restores the persisted smart view. If an integrator wires the input without the pointer-down guard, flat search hits become draggable. This is the expected documented residual, not a regression from e047. | Apply the complete w664 handoff §6 list (still accurate; e047 updated it): (1) adopt `wt.view = model.view` after model build; (2) persist view via `workspaceTreeSaveWindow` in `workspaceTreeSetView`; (3) add input listener + debounced `searchQuery` save and preserve focus/caret across `host.innerHTML` replacement; (4) handle the clear button; (5) sync view/roving and consider skipping flat arrow-expand while searching; (6) block pointer drag from flat search hits; (7) no new Arabic keys. |

### Checked but not treated as blockers

- Search in All Workspaces includes non-archived folder and workspace-root entries by design (documented; now truthfully tested by w664 too). Smart-list `all_workspaces` counts only project/repo/chat work items; this remains an intentional candidate-set distinction.
- Smart-view *lists* (non-search) keep their pre-existing all-workspaces scope; only search is scope-filtered and documented as such. My scope tests cover search.
- Cross-workspace folders that contain projects/canonical chats are still offered by the pre-existing Move dialog and refused by the store after an impact preview; my test confirms the store still refuses. Not introduced here.
- `workspaceTreeContext` checks that a matched node starts at the route's workspace root; it does not separately cross-check a same-workspace mismatched `projectId`/`conversationId` route. No write or escape was found and the route is client-owned; noted as out-of-scope residual, not a finding.

## 3. Verified on the fixed code

| Area | Independent adversarial checks | Result |
|---|---|---|
| Per-window view/search state | legacy/invalid view fallback; allowed 8 smart views or `tree`; non-string query rejected; 120-code-point bound; control/whitespace collapse; null clear; per-pane isolation; selection/expansion/scope/mode preserved; input maps never mutated | **PASS** in model and wiring |
| Wiring | `windowState` with spoofed `actorId`/`ownerId`/`enabledModes`/`permissions`/`role`/revision fields; second owner cannot be written via body actor; invalid view values (`'blocked '`, `'BLOCKED'`, `null`, number, array, object, 5000-char string) and invalid query types return 400 with zero state/`windowRevision` change; stale window revision 409; 9000-char query stores 120 code points; content revision never changes | **PASS** |
| Search semantics | token AND, order-independent, case/NFKC, combining mark, fullwidth, Arabic; label-only; view candidates; workspace scope; archive exclusion/inclusion incl. inherited archived workspace/project descendants and archived+scope; limit clamp 1..200/default50, truthful count/total/truncated; no match vs blank; no side effects on selection/expansion/visibleOrder/counts/smartViews; deep-frozen result | **PASS** |
| Flat selection wrapper | `.wt-flat-item.wt-selected` wraps `.wt-row.wt-flat-row`; old combined shape absent; existing `.wt-selected > .wt-row .wt-label` selector matches; search/smart rows keep data-tree-row/open/more and status chip | **PASS** |
| Roving + keyboard target | persisted normal and UI override view/query; bare-string and `{searchQuery}` treeVisibleKeys; explicit empty override; exactly one tab stop on a rendered hit; normal smart list has one; search hits not marked draggable | **PASS** (F2 fixed) |
| Unicode boundary | 119 ASCII + emoji stays whole at 120 code points, well-formed; extra code point dropped; ASCII bound | **PASS** (F3 fixed) |
| HTML escaping | malicious label, folder breadcrumb and query with `<img>`, `<b>`, `&`, quotes; raw markup absent; text/attribute escapes in result, value, summary, empty state | **PASS** |
| Safe cross-workspace moves | canonical project chat exposes `projectId`; no cross Move target/drop plan; 409 `cross-scope-unsupported` without token and with valid preview token + explicit keep; stored state bytes, revisions, windows and `conversations.project_id` unchanged; repo-free general chat gets normal token refusal without token then moves for real to workspace root and destination project; same-workspace canonical move still works; folder-containing-canonical-chat cross refusal still holds after token | **PASS** |
| Destination path | full workspace › folder › project › folder › chat path identical for Chat/Code/Game; project-only/workspace-only labels; archived non-sendable; mismatched workspace route doesn't borrow other workspace's folders; general chat under folder resolves | **PASS** |
| Evidence files | 8 manifest entries exist; SHA-256 matches all 8 PNGs; PNG IHDR dimensions match all 8; before/after × mobile/desktop × light/dark all present; manifest says file:// static fixture, no server/network; no RTL/Arabic capture claimed/named | **PASS as static evidence only** |

## 4. Tests actually run on e047eec7

```bash
# Updated independent audit file alone (F2/F3/F4 assertions now fixed-behavior regression)
node --test apps/local-runtime/test/v10-ux-workspace-hierarchy-independent-audit.test.js
# -> tests 8 · pass 8 · fail 0 · skipped 0

# Existing focused w664 matrix (v7 files + w664 9-test file) at e047eec7
node --test apps/local-runtime/test/v7-a1-06-workspace-tree*.test.js \
  apps/local-runtime/test/v10-ux-workspace-hierarchy.test.js
# -> tests 67 · pass 59 · fail 0 · skipped 8

# Final focused matrix including this audit
node --test apps/local-runtime/test/v7-a1-06-workspace-tree*.test.js \
  apps/local-runtime/test/v10-ux-workspace-hierarchy.test.js \
  apps/local-runtime/test/v10-ux-workspace-hierarchy-independent-audit.test.js
# -> tests 75 · pass 67 · fail 0 · skipped 8 · exit 0
```

- The 8 skipped are the existing opt-in live-Chromium files. I did not enable them, run a browser suite, start a server, use a network/remote, use Keychain, or spend. Runtime fixtures use `openStore(':memory:')` + synthetic SQLite rows.
- I did **not** re-run the full npm test suite. No live-browser/axe/VoiceOver claim is made.
- New audit tests are adversarial/invented independently: different ids/labels, fullwidth/combining/Arabic labels, archived workspace inheritance, malicious label/breadcrumb/query markup, a valid-token canonical refusal, byte-identical stored overlay assertion, general-chat root + project moves, and a static PNG/manifest hash+dimension check. The F2/F3 assertions now pin the fixed behavior and would fail again on regression.

## 5. Screenshot / evidence truthfulness

- `reports/evidence/v10-ux-workspace-hierarchy-screenshots-2026-12-24.json` says **"Isolated tree-pane fixture, not a live /v3 application screenshot"** and **"file:// static fixture pages; no server/network"**. All 8 PNG SHA-256 values and PNG IHDR dimensions match; before = desktop 1280×900 / mobile 390×1062, after = desktop 1280×900 / mobile 390×942. All 8 are unique and present.
- I visually inspected the two light fixtures (`after-desktop-light.png`, `after-mobile-light.png`): both are clearly labelled **"AFTER · V10 HIERARCHY UX" / "Synthetic static fixture"** with synthetic footer copy. They show the search field, synthetic alpha hits, breadcrumb paths and selected highlight; they do not show live `/v3` chrome, a server or real user data.
- **No Arabic/RTL search screenshot exists**; the manifest has no locale/RTL property and filenames cover only before/after × desktop/mobile × light/dark. My pure-code test checks Arabic label matching only; it is not a visual RTL layout or screen-reader test.
- Manifest `pageErrors: 0`, `requests: 1`, overflow fields are the worker's reported fixture measurements. The audit verified the manifest/PNG files/hashes/dimensions but did not re-run their browser instrumentation. No live verification is claimed.
- No new screenshots were required or taken.

## 6. Handoff

- Follow-up base in this branch: `e047eec7248e2a06c893fe5504eae7b4f3f2a539` (w664 fix); audit-only follow-up commit sits on top.
- Integrator: apply the exact `v3-client.js` hooks in w664 handoff §6 (F1) before claiming the live UX complete. F2/F3/F4 fixes are confirmed and covered by both w664's new tests and this independent suite.
- No product, existing test or original handoff edits were made by the audit worker.
