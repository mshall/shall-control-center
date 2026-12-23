# V7.1 Help SW-596 (P1) — UI `?` trigger wiring for Help v1.4.2 content (Workspace tree, rich responses, Steer, isolated restore) + W594-F2 scroll fix

> **Status:** **BUILT · FIXTURE_TESTED (targeted, keychain-free) · HELP UNREVIEWED · coverage RED.** Help source v1.4.2 stays unchanged (`reviewed:false`, every `verifiedAt` null, 18 critical pending / 0 independent, benchmark unreviewed, coverage RED). This slice only wires UI triggers and fixes the scroll drift; it does not review help content or claim full H08 coverage.
>
> **Task:** SW-596 / V7-A1-06 / H01–H08 P1 · **Timeline:** tree `tree-5b69afa374319480`
> **Branch:** `swarm/v7-a1-06-workspace-rich-help-hooks-scroll` · **Worktree:** `.worktrees/worker-596-help-hooks-scroll` · **Base:** `941e30e5`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 · Headless Chromium 161.0.8219.4
> **Evidence:** `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (re-run live inventory, new counts), `reports/evidence/v7-a1-06-rich-scroll-stability-2026-12-23.json` (scroll fix live Chromium run).
> **Follow-up (SW-599):** the 17 stale w527-era help-test expectations listed in §3.1 were batch-reconciled to this w596 snapshot; validation `pinRefreshW599` records v3-client `8def27d6…` and H08 inventory `c02980a5…` (975/937/38 RED, 119 `?`, 307/84/133). See `v7-help-current-validation-reconcile.md`.

## 1. What changed

Scope: **`apps/local-runtime/src/v3-client.js`** only in application source (`app.js` untouched); help tests, H08 inventory evidence, the two new test files, this doc and the scroll evidence. Help content (`docs/help/shall-help.v1.json`, `packages/shall-product/src/contextualHelp.js`) was **NOT** edited.

### 1.1 `HELP_HOOK_SPECS_EXPANDED`: 264 → 307 specs (+43, +21 triggers), 122 → 133 helpIds

The new specs are appended after the SW-388 Stop Control block; the original `HELP_HOOK_SPECS` (18 specs) is untouched and all 264 earlier expanded selectors are byte-unchanged.

| Area | Wire helpIds (existing v1.4.2 metadata) | `?` triggers (sibling buttons) | Data-only hooks |
|---|---|---|---|
| Unified Workspace tree | `workspace.tree`, `workspace.tree.smart-views`, `workspace.tree.archive`, `workspace.tree.restore`, `workspace.tree.move` | refresh, scope, 8 smart-view chips, 2 ellipsis (`data-tree-more`), archive/restore/move menu items, undo-trash, `#wt-move-confirm`, impact-confirm in archive/trash/move dialogs, `.wt-dialog #wt-dialog-confirm` | pane title, destination label, 3 mode buttons, open/toggle, other menu actions, move targets, keep checkbox (per impact action), dialog cancel, `#wt-dialog-name`, appearance inputs |
| Rich responses | `rich.response`, `rich.response.tables`, `rich.response.copy`, `rich.response.columns`, `rich.response.bidi` | Table/Original toggles, Show all/fewer rows (`data-rich-action="expand"`), Copy table, message-level Copy Markdown / Export .md (`data-copy-markdown`/`data-export-markdown`) | `.rich-response[data-rich-output]`, `copy-cell`, `thead th` (columns), `dir`-bearing list/table nodes (bidi) |
| Shipped Steer | `chat.steer` (disabled-state alt `chat.steer.disabled`) | queue-row `[data-queue-steer]`, `#queue-steer-confirm` | `#queue-steer-guidance` (textarea), cancel/reload |
| Isolated restore | existing `backup.restore` metadata | readiness, preview, apply buttons | all `data-v7data-field^="restore."` inputs, `#v3-v7restore-passphrase`, `#v3-v7restore-confirm` checkbox |

Hard constraints honoured:
- **No whole container** is marked: `[data-tree-pane]` is deliberately not a hook selector; the pane title is data-only and every interactive tree control carries its own id (H08 records `helpHookVia:"self"` for all 18).
- **No DOM inside editable inputs / labels**: editable tree fields, appearance fields, the Steer guidance textarea, restore inputs/passphrase and label-wrapped checkboxes are data-only. No trigger spec targets `#wt-dialog-name`, `#queue-steer-guidance`, `#v3-v7restore-passphrase`/`-confirm`, `[data-tree-keep]` or any `*-help` note.
- **Existing `aria-describedby` read-only notes are unchanged**: the 3 restore inputs and the restore passphrase/confirm fields keep their notes (`ariaDescribedByControls` 9→14 only because those 5 restore controls are newly in scope); `ariaDescribedByHelpControls` stays 0 and no trigger is injected into a note.
- **Account security** (R02 card: grant/withdraw consent, revoke/delete, reauth) has **no dedicated helpId or article in v1.4.2** (checked pure registry + `interactiveEntries`); it is left unwired rather than mis-mapping it to unrelated "permissions" copy. Same reason: `data-v7qe-refresh`, experience-mode/appearance/theme buttons etc. remain honest H08 gaps.
- **No H08 denominator gaming**: the H08 inventory ignores hidden/loaded-state-only forms; only rendered controls it actually scrapes are counted.

### 1.2 New contextual answers embedded so `?` is not "no help mapped"

`HELP_EXTRA_ENTRIES` 114 → 126: the 12 pure-registry answers (`workspace.tree*` ×5, `rich.response*` ×5, `chat.steer`, `chat.steer.disabled`) are embedded **verbatim** from the pure contextual registry (`answerContextualHelp` EN+AR title + plainAnswer, slug/anchor/tier) — no help copy was rewritten. Without them `helpContextualEntry(id)` returned null and the trigger opened "No help topic is mapped to this control yet." The old client had excluded all Steer-related copy; Steer is shipped in v1.4.2 and now wired. `HELP_CONTEXTUAL` (38 pure entries) is unchanged.

### 1.3 W594-F2 — smooth-scroll drift fixed in `renderChat`

Root: `.view { scroll-behavior: smooth }` (v3-style.css) animates a plain `el.scrollTop = scrollBefore`, and the next streaming poll (1.6 s) could freeze that animation mid-flight; SW-594's final run saw `scrollTop` 0 → 4 after a snapshot, persisting through 8×100 ms.

Fix (v3-client.js only):
- new `setTranscriptScroll(el, top)`: `el.scrollTo({ top, behavior: 'instant' })` (CSSOM bypass of the stylesheet), with a fallback that temporarily sets `el.style.scrollBehavior = 'auto'` around the assignment and restores it.
- both `renderChat` paths now use it for the **scrolled-up restore** only: `else setTranscriptScroll(el, scrollBefore);` (incremental rich patch and full rebuild).
- near-bottom follow keeps the exact prior line `if (forceBottom || nearBottom) el.scrollTop = el.scrollHeight;` (still 2 occurrences); a reader at the bottom is still followed, a scrolled-up reader is never sent to the bottom.

## 2. H08 inventory — refreshed by the real harness at 941e30e5

Command (opt-in, keychain-free, temp SQLite + temp dataDir + loopback test IdP + synthetic fixture only):

```sh
SHALL_V10_HELP_UI_INVENTORY=1 \
SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
```

The run before hooks (same harness, HEAD 941e30e5, temp evidence, reverted) gave **959 / 894 / 65 / 93.22%** — the Workspace tree, isolated-restore and Steer UI landed after the SW-527 snapshot and were unhooked. After wiring:

| Measure | SW-527 (old snapshot) | at 941e30e5 before hooks | **after SW-596** |
|---|---:|---:|---:|
| rendered controls | 935 | 959 | **975** |
| hooked (data-help-id self-ancestor) | 898 | 894 | **937** |
| missing | 37 | 65 | **38** |
| coverage | 96.04% | 93.22% | **96.10%** |
| `?` triggers (rendered) | 102 | 103 | **119** |
| `data-help-id` elements in final DOM | 390 | — | **430** |
| `aria-describedby`→help | 0 | 0 | **0** (14 controls with notes) |
| surfaces enumerated / with controls / with a hook | 74 / 73 / 69 | 74 / 73 / 69 | **74 / 73 / 69** |
| consequential / disabled heuristic | 154 / 18 | 165 / 19 | **165 / 19** |
| **status** | **RED** | RED | **RED, ok:false, 18 critical unreviewed (unchanged)** |

New in the rendered inventory: all 18 tree controls hooked (`data-tree-view` ×8 → `workspace.tree.smart-views`, the other 10 → `workspace.tree`, all `self`); 12 tree `?` triggers (4 `workspace.tree`: refresh/scope/2 ellipsis + 8 `workspace.tree.smart-views`); 1 Steer `?` (`chat.steer`); restore readiness/preview/apply → `backup.restore` with 3 new `?` (total 6 `backup.restore` triggers); restore inputs/passphrase/confirm data-only with notes intact. 38 missing remain (sidebar 2, header 3, settings nav 4, account 1, experience-mode 3, appearance 10, themes 9, v7-controls 1, canonical-index 3, canonical-registry 1, account-menu 1) — mostly untouched legacy controls, all honest.

`reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` was overwritten by this real run; its metadata now names `w596-help-hooks-scroll`, base `941e30e5`, and an SW-596 limits line. The inventory harness header comment/metadata and limits were updated accordingly. **No screenshots regenerated.**

### 2.1 What was NOT re-pinned (batch pin refresh later)

The existing w527/w588 help tests pin the previous v3-client hash / 264-spec count / old 935-898-37 inventory / old validation evidence (`v3ClientSha256` constants, `HOOK_SPECS_EXPANDED.length === 264`, `INVENTORY.worker === 'w527-help-triggers'`, `VALIDATION.recomputedCounts`). Per instruction, these were **not** broad-re-pinned; only assertions that had become semantically false because the feature shipped were minimally corrected:

- `apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js` (independent W594 validator, 3 small edits): the safety check now allows host-injected `data-help-trigger` buttons beside the renderer controls (`nonControlButtons` excludes them; asserts `helpTriggerButtons > 0`); the deferred-snapshot HTML comparison normalises host `data-help-*` attributes and `?` buttons before comparing (still proves the old stream DOM is kept while selection intersects). All other checks unchanged.
- `apps/local-runtime/test/v10-help-ui-wire.test.js`: the old "client help block must not mention steer (unavailable)" assertion is now the opposite — shipped Steer answers are embedded and the stale "Steer unavailable in this build" copy is gone.

`reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` is left as the historical SW-527 validation snapshot. The new trigger-count test is `apps/local-runtime/test/v10-help-hooks-scroll.test.js` (always-on, reads the refreshed evidence).

## 3. Verification (targeted, keychain-free — no full `npm test`, no Keychain/SecureStore/credentials tests)

| Run | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-help-hooks-scroll.test.js` (new) | **3 tests · 3 pass · 0 fail** — specs/anchors/verbatim entries, trigger placement constraints, refreshed inventory counts |
| `node --test apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js` (new) | **2 pass · 1 skipped by default**; with `SHALL_V7_A1_06_SCROLL_E2E=1`: **3 pass · 0 fail** (live Chromium, evidence written) |
| live scroll run | scrollTop 0 → `[0,0,0,0,0,0]`; 600 → `[600×6]` across 3 further snapshots (`repeatAtMid`), never bottom (max 3693 / top 600); near-bottom reader followed (remaining 0 px); pageErrors 0 |
| `node --test apps/local-runtime/test/v10-help-ui-wire.test.js ...v10-help-hooks-scroll... ...rich-scroll-stability...` | 12 tests · 10 pass · 0 fail · 2 opt-in skipped |
| `node --test apps/local-runtime/test/*help*.test.js` (keychain-free help suite) | **125 tests · 97 pass · 17 fail · 11 skipped** — every failure is a stale pin/count (see §3.1); no new behaviour failure |
| `node --test packages/shall-product/test/help*.test.js packages/shall-product/test/contextualHelp*.test.js apps/local-runtime/test/v65-queue-goals-ui.test.js` | **131 tests · 131 pass · 0 fail** (includes the existing "scroll preservation" source assertion) |
| W594 live validation at HEAD after fixes (`SHALL_V7_A1_06_RICH_VALIDATION_E2E=1`, temp evidence) | **6 tests · 6 pass · 0 fail** — scroll `{before:0, after:0, exactZero:true, driftPx:0, postPatchTrace:[0×8]}`, maxScroll 5160, notJumpedToBottom true |
| `node scripts/secret-scan.mjs` | **passed — 2211 tracked text files, 0 findings** (re-run after staging new files) |
| `git diff --check` | clean |
| H08 inventory live harness | 2 tests · 2 pass (pure negative control + live Chromium) |

### 3.1 Honest failures (stale pins left for the batch refresh)

`apps/local-runtime/test/*help*.test.js` → 17 failing tests in 7 files, all stale expected numbers/hashes/metadata caused by the intentional v3-client change + refreshed inventory:
- `v10-h08-help-ui-inventory-validation.test.js` — 7 (935/898/37 counts, 74 surfaces, 102 triggers, 264 specs/122 ids, worker metadata, old validation-evidence/hash pins).
- `v10-help-new-ui-triggers.test.js` — 3 (264 spec count, old 935 inventory, old validation hash pins).
- `v10-help-new-ui-anchors-audit.test.js` — 3 (264 spec count, 122→133 anchor count, old inventory worker/counts).
- `v10-help-context-kpi-wording-validation.test.js`, `v10-help-hooks-expansion.test.js`, `v10-help-hooks-remaining.test.js`, `v10-help-new-ui-content-validation.test.js` — 1 each (old 935-based inventory assertions / worker pin).

Pre-existing, not caused by this slice: `v7-a1-06-rich-live-wiring.test.js` static tests fail in a linked worktree because `node_modules` resolves to the main checkout and the tests compare absolute `packages/shall-render/src/rich.css` paths (`.../ShallControlCenter/packages/...` vs `.../.worktrees/worker-596-.../packages/...`); `v10-r05-strict-unified-report-independent-validation.test.js` still asserts a pre-Steer client (`/\bsteer\b/` absent) although Steer UI shipped before this base. No full-suite claim.

W594 static notes: its helpers reference `git show 899e6e8a^1:...` for pre-fix sensitivity — still available in this worktree's history; the live run passed.

## 4. Evidence / files

- `apps/local-runtime/src/v3-client.js` — +43 expanded hook specs (21 triggers), +12 contextual extra entries (verbatim pure registry), `setTranscriptScroll` + 2 restore call sites.
- `apps/local-runtime/test/v10-help-hooks-scroll.test.js` (new) — static specs/anchors/parity, trigger-placement constraints, refreshed inventory count assertions.
- `apps/local-runtime/test/v7-a1-06-rich-scroll-stability.test.js` (new) — static source contract + VM helper semantics + opt-in live Chromium scroll run.
- `reports/evidence/v7-a1-06-rich-scroll-stability-2026-12-23.json` (new) — live scroll evidence.
- `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` — refreshed H08 snapshot (975 / 937 / 38 / 96.10% RED, 119 triggers).
- `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` — metadata/limit refresh only (no classifier change).
- `apps/local-runtime/test/v7-a1-06-rich-live-validation.test.js`, `apps/local-runtime/test/v10-help-ui-wire.test.js` — two minimal assertion corrections described in §2.1.

## 5. Limits

- Help content stays **unreviewed / RED**; no independent review, no GO; all critical verifiedAt remain null; benchmark unchanged.
- H08 denominator excludes the rich-response controls: the H08 synthetic chat fixture has no completed assistant output, so `rich.response*` hooks (and their `?` triggers) are **not** counted in the 975; they are exercised by the W594 live validation (which now passes with the host `?` triggers present) and the always-on spec test.
- Loaded-state-only controls (Stop Control status forms, account-security card after reading, dialogs not opened by the inventory) remain outside this inventory; the account-security card has no dedicated help metadata and is intentionally unwired.
- Scroll fix verified in headless Chromium 161 at 1440×900 with synthetic fixture text + VM helper semantics; no physical device, screen-reader or Safari/WebKit run. The exact 4px repro is timing-sensitive; the new live test stresses 4 streaming snapshots at top/600 and asserts exact equality, not ≤16px tolerance.
- No screenshots were regenerated for the H08 refresh; the scroll evidence is JSON only (no image claimed).
