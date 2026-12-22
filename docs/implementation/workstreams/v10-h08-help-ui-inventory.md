# V10 H08 / H04 — rendered UI help-hook inventory (baseline)

> **Status:** BUILT · FIXTURE_TESTED (opt-in real Chromium against a temp runtime; baseline **RED**) · **Scope:** 1 new test + 1 new handoff + evidence JSON + 20 screenshots only — **no source edits** · **Impact:** Medium (H08 evidence, H04 baseline)
>
> **Branch:** `swarm/v10-h08-ui-help-inventory` · **Worktree:** `.worktrees/worker-303-help-ui-inventory` · **Base:** `9d05ae9` (`9d05ae90e17e94c3a0130282b73420cdce9400e3`)
> **Timeline:** tree `tree-5b69afa374319480` · tasks **SW-303 / H08 / H04** · **Worker:** `w303-help-ui-inventory`
> **As of:** 2026-12-23 (Asia/Dubai)

**Read first:** `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` §16 (H01–H08), the w292 handoff `docs/implementation/workstreams/v10-help-core.md`, the loopback-IdP pattern in `apps/local-runtime/test/v64-auth-ui-reload.test.js`, and the existing opt-in Playwright temp-runtime harnesses.

This change **does not touch application source** (`app.js`, `v3-client.js`, routes, `src/index.js`, manifests or other tests). It adds an opt-in browser inventory and its honest baseline evidence.

---

## 1. What this proves (and what it does not)

The fresh owner runtime renders **74 main/shell/settings/dialog surfaces containing 824 visible DOM controls**, and **none of them has a stable help hook**:

| Measure at this commit | Count |
|---|---:|
| Rendered surfaces enumerated | **74** |
| Surfaces with ≥1 rendered control | 72 |
| Rendered visible controls | **824** |
| Controls with `data-help-id` (self or ancestor) | **0** |
| Controls with `aria-describedby` → an element carrying `data-help-id` | **0** |
| **Help-hook coverage** | **0 / 824 = 0%** |
| **Missing help hooks** | **824** |
| Surfaces with any help hook | **0** |
| `?` help triggers (rendered controls named `?`/`Help`) | **0** |
| UI Help Center navigation candidates | **0** |
| `data-help-id` occurrences in the five inspected client source files | **0** |
| Rendered controls flagged `consequential` (heuristic) | 89 |
| Rendered controls `disabled` | 19 |

**Baseline gate: `RED` (`ok=false`)** because every one of the 824 rendered controls is missing a help hook. Every surface is in `counts.missingHelpHookSurfaceIds` (the exact list of missing surfaces). This matches the H08 requirement to fail missing mappings; it is an **inventory**, not a claim that help exists.

There is **no Help Center UI to open** at `9d05ae9`:

- no visible control or link is named Help Center / Help Centre / مركز المساعدة;
- no sidebar entry, view, settings group or dialog performs Help Center navigation;
- no `data-help-id` exists in the live DOM or in the inspected client source;
- no `?` help trigger exists (no control with accessible name/title `?` or `Help`);
- the only help-worded copy found is the **signed-out/local** "Help & connection diagnostics" dialog (`data-auth-action="help"`), which is a connection-diagnostics dialog rather than a Help Center and is outside this signed-in owner inventory.

**Not claimed:** no UI help was built, no help article was wired, and no real user/project/model data was used.

---

## 2. Scope files (new files only)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | NEW — always-on pure classifier negative control + **opt-in** (`SHALL_V10_HELP_UI_INVENTORY=1`) live Chromium inventory. Default run skips the live test. |
| `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | NEW — this handoff / baseline / limits. |
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | NEW — full machine-readable inventory (824 items), coverage counts, gaps, negative controls, environment, checks, limits. No secrets. |
| `reports/screenshots/v10-help-ui-inventory-01-…-20-….png` | NEW (20) — synthetic-project screenshots of the main surfaces, key Settings V7 groups and key consequential dialogs. |

No other path was edited. No source file, migration, manifest or shared doc was modified. No merge/push.

---

## 3. Live harness — real Chromium, temp runtime, loopback IdP owner sign-in

Run with `SHALL_V10_HELP_UI_INVENTORY=1` (otherwise the live test is skipped with an explicit opt-in reason):

```bash
SHALL_V10_HELP_UI_INVENTORY=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json \
SHALL_V10_HELP_UI_INVENTORY_SCREENSHOT_DIR=reports/screenshots \
node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
```

What the live test actually does:

1. Clears the inherited `SHALL_*` environment for the run (restores it in `finally`) and creates a fresh temp directory.
2. Starts the gated **loopback test IdP** (`SHALL_TEST_ONLY_IDP=1`, `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`) with one synthetic owner subject — real Google is never contacted.
3. Starts the **real local runtime** (`createApp`) on a dynamic loopback port with a **temp SQLite file** (real migrations), a **temp dataDir**, scheduler off, and the IdP seam.
4. Links the owner subject through `AccountMigrationService`, then inserts **one synthetic project** in the temp DB.
5. Launches **real headless Chromium 161.0.8219.4** at 1440×900 (light) and signs the owner in through the **real landing → Sign in with Google → loopback IdP → callback → `/v3`** flow. `/api/v1/auth/me` confirms `org_owner` and the synthetic email; the session cookie is HttpOnly.
6. Seeds **one synthetic goal** (activated) and **one queued prompt** through same-origin fetch using the signed-in owner cookie. The prompt stays queued because the scheduler is off in this fixture.
7. Loads `/v3?workspaceId=…&projectId=…&experience=chat&view=chat` and inventories the DOM.

Evidence run: `startedAt=2026-12-22T23:00:33.483Z`, `finishedAt=2026-12-22T23:01:33.587Z`, port 55623, temp data only. This is an **automatic DOM inventory**, not a screenshot-only or docs-list-only check.

### How the DOM is enumerated

For every surface root, Chromium evaluates the rendered interactive selector:
`button, a[href], input, select, textarea, summary, [role=button|tab|switch|menuitem|checkbox|radio|combobox|textbox|link], [onclick], label:has(input[type=file]), [contenteditable=true]`.

An element is included only if it has a non-zero rendered box (`getBoundingClientRect`) and is not `display:none` / `visibility:hidden` / `[hidden]`. Each record stores:

- **label** — accessible-name approximation in DOM order (`aria-label`, `aria-labelledby` target text, label/placeholder, innerText, title, id)
- **role** — explicit `role`, otherwise derived from tag/input type
- **action** — stable action identity from a `data-*` attribute, else `id` / `name`
- **helpId** — `data-help-id` on the element or nearest ancestor, else `null`
- **consequential** — heuristic flag (danger/destructive class, or a side-effect verb in label/action/id)
- **disabled** — HTML `disabled` or `aria-disabled="true"`
- provenance: `tag`, `elementId`, `ariaLabel`, `title`, `name`, `className`, `href`, `dataAttributes`, `ariaDescribedBy`, `helpHookKind`, `helpHookVia`, `consequentialSignals`, `ariaDescribedByHelpIds`

**Help-hook rule (strict):** a control counts only when it (or an ancestor) has a non-empty `data-help-id`, or `aria-describedby` references a target that (or whose ancestor) has `data-help-id`. A plain inline hint whose id happens to contain "help" is **not** counted. Four rendered controls have `aria-describedby` to inline hints/status (`shall-pd-count`, `v3-settings-search-status`, `v3-updates-card-check-hint`, `v3-v7data-passphrase-help`); **0** point at help content. Example: the V7 Data backup passphrase field references `v3-v7data-passphrase-help` ("At least 12 characters …"), which is a form hint, not a help article, and is recorded as `helpHookKind: null`.

`consequential` is deliberately labelled a **heuristic** in the evidence; e.g. it flags real rendered controls `Confirm and request this stop`, `Delete goal`, `Delete from queue`, `Sign out everywhere`, `Archive…`, `Reset`, queue `Delete` and `Send now`. It is not presented as a semantic proof of impact.

---

## 4. Surface coverage — derived from the DOM, not from a docs list

Surface IDs are assigned by the inventory after navigating/discovering the real DOM. The full item list (824) and per-surface counts are in `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`.

| Kind | Surfaces | Visible controls | Consequential | Disabled | With help hook |
|---|---:|---:|---:|---:|---:|
| shell | 4 | 49 | 4 | 0 | 0 |
| view | 25 | 375 | 12 | 3 | 0 |
| settings | 28 | 300 | 44 | 14 | 0 |
| dialog | 16 | 87 | 29 | 2 | 0 |
| inline | 1 | 13 | 0 | 0 | 0 |
| **Total** | **74** | **824** | **89** | **19** | **0** |

### Shell (4)

`sidebar` (31), `shell:header` (6), `shell:composer` (7), `shell:queue-tray` (5).

### Views — 25 surfaces, discovered by clicking the unified sidebar

- **Modes:** `view:chat`, `view:code`, `view:game`.
- **Code mode views (DOM-discovered after entering Code):** `view:code-files`, `view:code-changes`, `view:code-tests`.
- **Game Studio mode views (DOM-discovered after entering Game Studio):** `view:game-overview`, `view:game-gdd`, `view:game-assets`, `view:game-builds`, `view:game-play`, `view:game-workforce`.
- **Work:** `view:goals`, `view:queue`, `view:backlog`, `view:progress`, `view:actions` (rendered title **Action Required**; the approvals surface).
- **Tools:** `view:agents`, `view:automations`, `view:knowledge`, `view:artifacts`, and the four real **Plugins tab surfaces** — `view:plugins:discover` (139 controls), `view:plugins:health` (138, **Plugin Health Center**), `view:plugins:connections` (13), `view:plugins:installed` (5).

All 25 view surfaces are in `counts.missingHelpHookSurfaceIds`. Key examples: `view:plugins:health` has 138 rendered controls and 0 help hooks; `view:backlog` 16; `view:progress` 13; `view:goals` 6; `view:actions` 1.

### Settings — 28 surfaces, all 26 discovered nav destinations + nav/index/registry

`settings:nav` (27; includes the settings search and all 26 nav buttons) plus 25 rendered card surfaces:
`account` (10), `workspace` (2), `experience-mode` (3), `language` (2), `appearance` (10), `themes` (9), `plugins` (3), `system-permissions` (14), `permissions` **(0 rendered controls — text-only)**, `sharing` (20), `capture` (1), `privacy` (1), `local-models` (16), `owner-report` (1), `updates` (5), `trust` (1), `diagnostics` (2), `build` (1), `mode-guide` **(0 rendered controls — text-only)**, and the **V7 groups**:
`v7-controls` (15), `v7-data` (38), `v7-mission` (20), `schedules` (27), `remote-control` (17), `v7-routing` (39).
Plus `settings:canonical-index` (15) and `settings:canonical-registry` (1, opened via its `<details>` summary).

- The DOM-discovered settings nav has **26** entries. The **`install`** destination exists as a nav button but its card is **hidden** in this fixture (no install prompt / `pwaInstallPrompt`), so it contributed no rendered controls and is recorded in `checks.settingsHiddenTargets` rather than silently counted.
- All 26 nav entries were clicked and the focused card was resolved from **`document.activeElement`'s `data-settings-section` / `data-settings-card`**, not from a hard-coded id list.
- After the per-card collection, a **leftover check** (`checks.settingsLeftoverRenderedControls: []`) proves every visible `#v3-view` interactive is covered by one of the settings surfaces. (This caught a selector-scoping bug during development; the fix is in the final test.)

### Dialogs opened (16 dialog + 1 inline surface) — **never confirmed**

| Surface | Controls | Opening route (cancelled) |
|---|---:|---|
| `dialog:account-menu` | 8 | account button |
| `dialog:sessions` | 3 | account menu → Manage sessions & devices |
| `dialog:emergency` | 8 | account menu → Emergency controls (before choosing a control; disabled scope/id present) |
| `dialog:emergency-review` | 5 | choose **Pause All Authorized Jobs**, click **Review stop request…** — **Confirm and request this stop is NOT clicked** |
| `dialog:goal-detail` | 13 | Goals → Open goal |
| `dialog:goal-history` | 4 | Goal detail → History |
| `dialog:goal-progress` | 2 | Goal detail → Progress & proof |
| `dialog:goal-edit` | 8 | Goal detail → Edit |
| `dialog:goal-workflow` | 3 | Goal detail → Start verification… |
| `dialog:goal-delete` | 2 | Goal detail → Delete goal (confirm captured, **not** clicked) |
| `dialog:goal-archive` | 3 | Goals → Archive… (confirm captured, **not** clicked) |
| `dialog:goal-new` | 8 | Goals → New goal |
| `dialog:queue-delete` | 2 | composer queue tray → Delete (confirm captured, **not** clicked) |
| `inline:queue-edit` | 13 | composer queue tray → Edit (inline editor; cancelled) |
| `dialog:diagnose` | 1 | Settings trust → Diagnose Shall |
| `dialog:runtime-diagnostics` | 14 | Settings diagnostics → Open runtime diagnostics |
| `dialog:safe-repairs` | 3 | Settings diagnostics → Review safe repairs… |

After all dialogs were opened and cancelled, the temp DB still had the synthetic goal `active` and the synthetic prompt `queued` (`checks.seededGoalStateAfterDialogInventory`, `checks.seededPromptStatusAfterDialogInventory`), confirming no consequential action was confirmed.

**Not covered:** the client has many more dialogs (e.g. plugin install detail, schedules, remote pairing, sharing, artifact editors, capture consent). This inventory is bounded to the listed main surfaces and dialogs and does not claim exhaustive dialog coverage.

---

## 5. Negative control — the detector is not vacuous

1. **Always-on pure test** (`V10 H08 UI help hooks — pure negative control…`, runs in the default suite):
   - a synthetic `Delete from queue` button with `aria-describedby="inline-hint"` pointing to a **non-help** element yields `helpId=null`, `helpHookKind=null`, and `computeCoverage([...]).status='RED'`, `missingHelpHooks=1`, `missingHelpHookSurfaceIds=['synthetic:dialog']`;
   - adding a synthetic `data-help-id` flips that one record to `data-help-id` and the count to 1 (still RED when another missing record remains), and an all-hooked fixture becomes GREEN;
   - an `aria-describedby` target carrying `data-help-id` is the second valid hook shape; an ancestor `data-help-id` is recorded with `helpHookVia='ancestor'`;
   - a danger class + delete action is flagged `consequential`.
2. **Live negative control** in the Chromium run:
   - baseline: **824 total / 0 hooked / 824 missing / RED**;
   - clone one real missing record and give it a synthetic `data-help-id`: **1 hooked / 823 missing / still RED**;
   - hook every cloned record: **824 / 0 missing / GREEN**.
   The result is in `evidence.negativeControl`.

The live run also asserts all required fields on all 824 items, zero **uncaught page errors**, all 74 surfaces, ≥25 views, ≥28 settings surfaces, ≥12 dialogs, the Plugin Health Center, and the emergency/goal/queue confirm dialogs.

---

## 6. Evidence summary & limits

Evidence: `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (schema `shall.evidence.v1`; inventory schema `shall.v10.help-ui-inventory.v1`; 74 surfaces; 824 items).

Key blocks: `counts`, `inventory.items`, `inventory.surfaces`, `inventory.coverage`, `helpUi`, `negativeControl`, `checks`, `sourceScan`, `diagnostics`, `screenshots`, `limits`, `fixture`, `browser`, `runtime`.

- Environment: temp SQLite file (real migrations), temp dataDir, dynamic loopback port, scheduler off; **loopback IdP only**, real Google never contacted. The synthetic owner email is `w303-help-inventory-owner@example.invalid`; synthetic project/goal/prompt titles are clearly prefixed `W303`.
- Console/network: **0 page errors**. Two expected `GET /api/v1/updates/status → 503` responses / browser resource console entries occurred because the isolated temp profile has no `SHALL_UPDATE_ROOT`; the test records them as expected and asserts there are no unexpected HTTP errors. No other console errors.
- **20 screenshots** in `reports/screenshots/v10-help-ui-inventory-*.png` (main views, Plugin Health Center, V7 Settings groups, emergency review, goal delete, queue delete, safe repairs).
- `sourceScan` covers five client files (`v3-client.js`, `v3-shell.js`, `pluginDiscover.js`, `updateCenter.js`, `sidebarModel.js`) and found **0** `data-help-id` occurrences and **0** Help Center name occurrences. It is supporting evidence only; the rendered inventory is authoritative.

**Limits (honest):**

1. **Headless Chromium 161.0.8219.4, 1440×900, light theme only** — no physical display, native WKWebView, screen reader or mobile pass. DOM label extraction is not a screen-reader announcement test.
2. The inventory is the **rendered baseline after seeding one synthetic project + one activated goal + one queued prompt** via the signed-in owner cookie. Empty-state-only surfaces or other data sets can render different controls. Scheduler is intentionally off, so no running prompt/queue mutation controls were produced.
3. Bounded dialog set above; all confirm buttons were captured but never clicked. Other dialogs in the large client are not claimed.
4. `consequential` is a **heuristic** flag, not a semantic proof.
5. The view set is what the unified sidebar exposes (modes + mode views + Work + Tools) plus all Settings nav destinations. Secondary entry points to other views (e.g. Missions, Reality) via "Open workspace" are **not** traversed as separate surfaces.
6. The signed-out/local "Help & connection diagnostics" dialog is a diagnostics surface, not a Help Center, and is not part of the signed-in inventory.
7. No Help Center UI exists at this commit; the baseline gate is RED by construction. The live test asserts `withHelpHook === 0` and RED **as the recorded baseline**; any future help work must update that baseline assertion and this handoff.
8. The baseline also contains 4 rendered `aria-describedby` **inline hints** (not help) and two text-only settings cards (`settings:permissions`, `settings:mode-guide`) with 0 rendered controls. Those are recorded, not treated as coverage.
9. No owner/real project, account, credential, model or Kiorly data was used; all fixture text is synthetic. No external service was called.

---

## 7. Commands and results

| Run | Command | Result |
|---|---|---|
| Default (gate unset) | `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **pass 1, fail 0, skipped 1** — pure negative-control test passes; live Chromium test is skipped with its opt-in reason |
| Opt-in live | see §3 command | **pass 2, fail 0** (~60 s), evidence written, 20 screenshots |
| Full workspace suite | `npm test` | **exit 0** — 26 workspace test blocks: tests 2860, pass 2812, fail 0, skipped 48 (opt-in gates incl. this live test), cancelled 0, todo 0 |
| Secret scan | `npm run secret-scan` | **passed** — 1442 tracked text files, 0 findings (current tree only) |

---

## 8. Next actions for the lead (no work invented here)

- Treat the baseline as **RED** in the H08 coverage gate: all 74 surfaces / 824 rendered controls have 0 stable help hooks, 0 `?` triggers, and no Help Center navigation.
- Before/alongside H04 help UI work, add `data-help-id` (or equivalent `aria-describedby` → help article target) on the rendered controls; then re-run this inventory and flip the baseline assertion; the current evidence lists exactly which surfaces/actions are missing.
- Attach the versioned w292 help source (`docs/help/shall-help.v1.json`) to those ids and add Help Center nav + contextual `?` in the actual UI after the extraction boundaries; this change deliberately built none of that.
- Covered dialogs are a baseline sample only; extend coverage to the remaining client dialogs when those surfaces are wired to help.
