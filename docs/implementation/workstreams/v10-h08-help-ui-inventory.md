# V10 H08 / H04 — rendered UI help-hook inventory (SW-494 refreshed baseline)

> **Status:** BUILT · FIXTURE_TESTED (opt-in real Chromium against a temp runtime) · **H08 coverage gate RED** — 931 rendered controls, 893 hooked, 38 missing (95.92%)
>
> **Branch:** `swarm/v7-help-h08-inventory-refresh` · **Worktree:** `.worktrees/worker-494-help-inventory-refresh` · **Base:** `45713ed29af494745421139b5b5a51ef60045431` (`45713ed2`)
> **Task:** SW-494 / H08 (refresh of SW-388 H04/H08 inventory; original harness w303) · **Timeline:** `tree-5b69afa374319480` · **Worker:** `w494-help-inventory-refresh`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · Headless Chromium 161.0.8219.4
>
> **Current snapshot — SW-614 refresh (supersedes w596 and the w494 numbers in the historical sections below):** the same opt-in w303 Chromium harness re-ran at base `3d6c355d` after the v1.4.3 Help source/pure-registry sync and the Account security hook wiring: **995 controls / 957 hooked / 38 missing / 96.18% RED · 78 surfaces · 128 `?` triggers · 443 `data-help-id` elements in the final DOM · 18 `aria-describedby` controls / 0 → help · 177 consequential / 20 disabled**. Static hook table: **18 original specs / 15 original ids · 324 expanded specs / 324 unique selectors / 95 trigger specs / 140 distinct helpIds**. New surfaces: `settings:account-security` (11 controls, 11 hooked) and `dialog:account-security-grant-consent` / `dialog:account-security-revoke` / `dialog:account-security-delete` (3 controls, 3 hooked each). `withdrawConsent` is honestly disabled in the fresh fixture, so its dialog was NOT opened; no dialog was confirmed and the seeded fixture stayed unchanged. The 38 missing controls are the same set as w596 (all 38 routine low-risk; missing gate stays RED), and `reviewed:false / 18 critical / 0 independent / benchmark unreviewed / coverage RED` is retained. Evidence: `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (sha256 `0b872b78…`, 908,484 B); handoff: `v7-help-s614-live-embeds-terminal-lows-2026-12-23.md`. All sections below are the historical SW-494 narrative and are not the current counts.

This file describes the **current** H08 rendered-UI help-hook inventory produced by the w303 opt-in Chromium harness, last refreshed at `45713ed2` (after the w487 audit and the w478 Project Health UI merged). It supersedes the w303 baseline (824 controls / 0 hooks), w330/w338/w351/w388 snapshots, and the stale counts previously quoted here. The full machine evidence is `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`; the w487 audit narrative is `v7-help-new-ui-anchors-audit.md`; the refresh handoff is `v7-help-h08-inventory-refresh.md`.

**No application source, no help content, no help review state was changed by the refresh.** The inventory is evidence, not a claim that help coverage is complete or reviewed.

---

## 1. Current inventory at a glance

| Measure | Count |
|---|---:|
| Rendered surfaces enumerated | **74** |
| Surfaces with ≥1 rendered control | **73** |
| Rendered visible controls | **931** |
| Controls with `data-help-id` (self or ancestor) | **893** |
| Controls with `aria-describedby` → an element carrying `data-help-id` | **0** |
| **Help-hook coverage** | **893 / 931 = 95.92%** |
| **Missing help hooks** | **38** |
| Surfaces with any help hook | **69** |
| `?` help triggers (rendered controls named `?`/`Help`) | **98** |
| `data-help-id` elements in the final DOM | **384** |
| Controlled `aria-describedby` controls / → help | **9 / 0** |
| `data-help-id` occurrences in the five inspected client source files | **12** |
| Rendered controls flagged `consequential` (heuristic) | **155** |
| Rendered controls `disabled` | **19** |
| **Status** | **RED** (`ok:false`) |

**Gate:** RED because 38 rendered controls remain unhooked (`893 + 38 = 931`). They are listed by surface in `counts.missingHelpHookSurfaceIds` and counted per surface in `inventory.surfaces[].missingHelpHooks` (the `counts` object carries no derived per-surface map; the w487 audit evidence separately records `inventory.currentLiveRerun.missingBySurface`). This is a deliberate partial coverage state: no blanket container-level `data-help-id` was added to game the gate.

### Missing 38 by surface

| Surface | Missing |
|---|---:|
| `settings:appearance` | 10 |
| `settings:themes` | 9 |
| `settings:nav` | 4 |
| `shell:header` | 3 |
| `settings:experience-mode` | 3 |
| `settings:canonical-index` | 3 |
| `sidebar` | 2 |
| `settings:account` | 1 |
| `settings:v7-controls` | **1** (w478 Project Health Project `<select>`, `data-v7ph-project`) |
| `settings:canonical-registry` | 1 |
| `dialog:account-menu` | 1 |
| **Total** | **38** |

All 38 are routine low-risk with no honest help-source anchor; no disabled/consequential real side-effect control is left unhooked (9 remaining carry the verb-based `consequential` heuristic, all local appearance/theme preferences or the legacy migration-rollback link). `settings:build` has no missing hook.

### What changed in the SW-494 refresh (base `45713ed2`)

w478 Project Health added 2 rendered controls in `settings:v7-controls`:

| Control | Action | Hook |
|---|---|---|
| “Check Project Health” button (`#v3-v7-project-health-refresh`) | `data-v7ph-refresh` | `helpId: diagnostics.check`, `helpHookKind: data-help-id`, `helpHookVia: self` |
| Project `<select>` (`#v3-v7-project-health-project`) | `data-v7ph-project` | **unhooked**; `aria-describedby` → `v3-v7-project-health-note` (read-only note, not help) |

So +2 controls / +1 hooked / +1 missing from w478; the remaining +1 total / +1 hooked (and 97→98 `?`) is the documented ±1 fixture plugin-health variance. History:

| Snapshot | Surfaces | Controls | Hooked | Missing | Coverage | `?` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| w303 baseline (`9d05ae9`) | 74 | 824 | 0 | 824 | 0% | 0 | RED |
| w330 post-wiring | — | 844 | 27 | 817 | 3.2% | 17 | RED |
| w338 expansion | — | 915 | 689 | 226 | 75.3% | 88 | RED |
| w351 remaining | 74 | 924 | 887 | 37 | 96.0% | 97 | RED |
| w388 Stop Control Help (`13b44d5`) | 74 | 925 | 888 | 37 | 96.00% | 97 | RED |
| w487 rerun (`3dd1b201`) | 74 | 928 | 891 | 37 | 96.01% | 97 | RED |
| **SW-494 refresh (`45713ed2`)** | **74** | **931** | **893** | **38** | **95.92%** | **98** | **RED** |

---

## 2. Current source hook table (static)

- `HELP_HOOK_SPECS` (original): **18** specs / **15** distinct helpIds.
- `HELP_HOOK_SPECS_EXPANDED`: **261** specs / **261** unique selectors / **58** trigger specs / **117** distinct helpIds (w487 had 260; w478 adds the single data-only `{ selector: '[data-v7ph-refresh]', helpId: 'diagnostics.check' }`).
- All 117 distinct helpIds resolve to a real contextual entry with EN+AR and a real source anchor (independent w487 sweep).
- The w487-audited controls (Release Provenance open/check, Context Quality check) and the w478 Project Health check button all map to the generic `diagnostics.check` → `errors-troubleshooting#recovery`; no dedicated contextual entries exist for those features. Project Health's Project `<select>` is not hooked.

**Help content status (unchanged, honest):** help source `reviewed:false`, `sourceStatus: baseline-authored-unreviewed`, v1.3.0; 23 articles / 18 criticalSafety; **0** verified (`verifiedAt` null for all); `checkHelpCoverage` ok:false with 18 `missing-critical-verification` failures; benchmark `reviewed:false`; not release ready. The SW-494 refresh performed no content review. **SW-487-F1 (Medium, missing dedicated Release Provenance / Context Quality help content) and SW-487-F2 (Low, data-help-id-only / no `?` triggers) stay OPEN**; SW-487-F3 (stale inventory) is RESOLVED by this refresh.

---

## 3. Scope files (SW-494 refresh — docs/evidence/tests only)

| File | Change |
|---|---|
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | Re-run/committed at `45713ed2`: 931/893/38, 95.92%, RED; metadata → SW-494 / w494 / branch / base; 38 missing; Project Health rows included. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | Metadata → SW-494; Project Health assertions (2 controls, button self-hooked, select unhooked, note-only aria-describedby); SW-494 limit note. Floors unchanged. |
| `apps/local-runtime/test/v10-help-hooks-remaining.test.js` | Counts/metadata → 931/893/38; variance ranges 930–931 / 892–893, `?` 97–98; remaining 38; allowed-missing adds `data-v7ph-project`; opt-in cross-checks updated. |
| `apps/local-runtime/test/v10-help-hooks-expansion.test.js` | 2 metadata pins (worker/task) → w494 / SW-494. |
| `apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | H08 cross-check constants → 931/893/38/95.92%. |
| `apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | Static pins → 261/261 (+ Project Health spec assertion); inventory test → refreshed 931/893/38; prior 928 snapshot as history; F3 resolved. |
| `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` | Refreshed counts/hashes/inventory block; `refreshedBy`; F3 resolved; F1/F2 OPEN; review state unchanged. |
| `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | This file — rewritten to the current refreshed inventory (history in §1). |
| `docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md` | w487 audit doc updated to refreshed counts/static pins and F3 resolution. |
| `docs/implementation/workstreams/v7-help-h08-inventory-refresh.md` | NEW — refresh handoff. |

Not changed: `apps/local-runtime/src/**`, `docs/help/**`, routes, manifests, migrations, screenshots, any product source or help content. No merge/push.

---

## 4. Live harness — real Chromium, temp runtime, loopback IdP owner sign-in

Run with `SHALL_V10_HELP_UI_INVENTORY=1` (otherwise the live test is skipped with an explicit opt-in reason):

```bash
SHALL_V10_HELP_UI_INVENTORY=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json \
node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js
```

What the live test does (unchanged from w303):

1. Clears the inherited `SHALL_*` environment for the run (restores it in `finally`) and creates a fresh temp directory.
2. Starts the gated **loopback test IdP** (`SHALL_TEST_ONLY_IDP=1`, `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`) with one synthetic owner subject — real Google is never contacted.
3. Starts the **real local runtime** (`createApp`) on a dynamic loopback port with a **temp SQLite file** (real migrations), a **temp dataDir**, scheduler off, and the IdP seam.
4. Links the owner subject through `AccountMigrationService`, then inserts **one synthetic project** in the temp DB.
5. Launches real headless Chromium (161.0.8219.4, 1440×900, light) and signs the owner in through the real landing → Sign in with Google → loopback IdP → callback → `/v3` flow.
6. Seeds **one synthetic goal** (activated) and **one queued prompt** through same-origin fetch using the signed-in owner cookie (scheduler off keeps the prompt queued).
7. Loads `/v3?workspaceId=…&projectId=…&experience=chat&view=chat` and inventories the DOM, then discovers/navigates the other surfaces.

**SW-494 evidence run:** `startedAt=2026-12-23T06:39:04.687Z`, `finishedAt=2026-12-23T06:39:53.347Z`, dynamic port 61687, temp data only, loopback IdP only. This is an **automatic DOM inventory**, not a screenshot-only or docs-list-only check.

### How the DOM is enumerated

For every surface root, Chromium evaluates the rendered interactive selector:
`button, a[href], input, select, textarea, summary, [role=button|tab|switch|menuitem|checkbox|radio|combobox|textbox|link], [onclick], label:has(input[type=file]), [contenteditable=true]`.

An element is included only if it has a non-zero rendered box (`getBoundingClientRect`) and is not `display:none` / `visibility:hidden` / `[hidden]`. Each record stores label, role, action (stable `data-*` / id / name), `helpId` (`data-help-id` on itself or nearest ancestor, else null), `consequential` (heuristic), `disabled`, and provenance (tag, ids, aria-label, title, name, class, href, data attributes, `aria-describedby`, `helpHookKind`, `helpHookVia`, `ariaDescribedByHelpIds`).

**Help-hook rule (strict):** a control counts only when it (or an ancestor) has a non-empty `data-help-id`, or `aria-describedby` references a target that (or whose ancestor) has `data-help-id`. A plain inline hint whose id happens to contain "help" is **not** counted. In the refreshed run, **9** controls carry `aria-describedby` and **0** point at help content (the Project Health select/button reference `v3-v7-project-health-note`, a read-only note). `consequential` is a heuristic flag, not a semantic proof.

---

## 5. Surface coverage — derived from the DOM, not from a docs list

Surface IDs are assigned by the inventory after navigating/discovering the real DOM. The full item list (931) and per-surface counts are in `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`.

| Kind | Surfaces | Visible controls | Consequential | Disabled | With help hook |
|---|---:|---:|---:|---:|---:|
| shell | 4 | 59 | 7 | 0 | 54 |
| view | 25 | 413 | 50 | 3 | 413 |
| settings | 28 | 347 | 60 | 14 | 315 |
| dialog | 16 | 99 | 38 | 2 | 98 |
| inline | 1 | 13 | 0 | 0 | 13 |
| **Total** | **74** | **931** | **155** | **19** | **893** |

- **Shell (4):** `sidebar`, `shell:header`, `shell:composer`, `shell:queue-tray`.
- **Views (25):** modes `view:chat`, `view:code`, `view:game`; code views `view:code-files`, `view:code-changes`, `view:code-tests`; game studio views (`game-overview`, `game-gdd`, `game-assets`, `game-builds`, `game-play`, `game-workforce`); Work (`goals`, `queue`, `backlog`, `progress`, `actions`); Tools (`agents`, `automations`, `knowledge`, `artifacts`) and the 4 Plugins tabs (`discover` 176, `health` 138, `connections` 13, `installed` 5).
- **Settings (28):** the 26 nav destinations' rendered cards plus `settings:nav`, `settings:canonical-index`, `settings:canonical-registry`. The `install` destination exists as a nav button but its card is hidden in this fixture (recorded in `checks.settingsHiddenTargets`, not counted).
- **Dialogs/inline (17):** the bounded, non-mutating dialog set opened and cancelled by the harness (account menu, sessions, emergency + review, goal detail/history/progress/edit/workflow/delete/archive/new, queue delete, inline queue edit, diagnose, runtime diagnostics, safe repairs). Never confirms a destructive action; the seeded goal stays `active` and the prompt stays `queued`.
- **Not covered:** the client's other dialogs (plugin install detail, schedules, remote pairing, sharing, artifact editors, capture consent, …) and the loaded-state report disclosures of Release Provenance / Context Quality / Project Health (they only render after an explicit owner click; the inventory never clicks them).

---

## 6. Negative control — the detector is not vacuous

1. **Always-on pure test** (`V10 H08 UI help hooks — pure negative control proves missing hooks are detected`, default suite): a synthetic `Delete from queue` button with `aria-describedby="inline-hint"` → a non-help element yields `helpId=null`, `status='RED'`; adding a synthetic `data-help-id` flips that record; an all-hooked fixture becomes GREEN; ancestor `data-help-id` and `aria-describedby`→help are the two other valid hook shapes.
2. **Live negative control** in the Chromium run: baseline **931 total / 893 hooked / 38 missing / RED**; clone one real missing record + synthetic `data-help-id` → **894 hooked / 37 missing / still RED**; hook every cloned record → **931 / 0 missing / GREEN**. Recorded in `evidence.negativeControl`.

The live run asserts all required fields on all 931 items, zero uncaught page errors, all 74 surfaces, the required view/settings/dialog presence, `settingsLeftoverRenderedControls: []`, and the Project Health 2-control shape.

---

## 7. Evidence summary & limits

Evidence: `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (schema `shall.evidence.v1`; inventory schema `shall.v10.help-ui-inventory.v1`; 74 surfaces; 931 items). Key blocks: `counts`, `inventory.items`, `inventory.surfaces`, `inventory.coverage`, `helpUi`, `negativeControl`, `checks`, `sourceScan`, `diagnostics`, `limits`, `fixture`, `browser`, `runtime`.

- Environment: temp SQLite file (real migrations), temp dataDir, dynamic loopback port, scheduler off; **loopback IdP only**, real Google never contacted. Synthetic owner email `w303-help-inventory-owner@example.invalid`; synthetic fixture titles prefixed `W303`.
- Console/network: 0 page errors; expected `GET /api/v1/updates/status → 503` occurrences recorded as expected in the isolated temp profile; no unexpected HTTP errors.
- **No screenshots were regenerated** in the SW-494 refresh (the w303 `reports/screenshots/v10-help-ui-inventory-*.png` files remain historical baseline shots and are not new evidence).
- `sourceScan` covers five client files (`v3-client.js`, `v3-shell.js`, `pluginDiscover.js`, `updateCenter.js`, `sidebarModel.js`): 12 `data-help-id` occurrences, 42 Help Center name occurrences. Supporting only; the rendered inventory is authoritative.

**Limits (honest):**

1. **Headless Chromium 161.0.8219.4, 1440×900, light theme only** — no physical display, native WKWebView, screen reader or mobile pass. DOM label extraction is not a screen-reader announcement test.
2. The inventory is the **rendered baseline after seeding one synthetic project + one activated goal + one queued prompt**. Empty-state-only surfaces or other data sets can render different controls. Scheduler is off, so no running prompt/queue mutation controls were produced.
3. **Fixture variance:** the plugin-health state can vary by ±1 row between runs of the same code. The refresh committed the 931/893/38 (98 `?`) run; the other observed run was 930/892/38 (97 `?`). Missing stays 38 in both. The remaining test accepts those ranges.
4. `consequential` is a **heuristic** flag, not a semantic proof.
5. The view set is what the unified sidebar exposes plus all Settings nav destinations; secondary entry points to other views (e.g. Missions, Reality) are not traversed as separate surfaces.
6. Bounded dialog set only; confirm buttons were captured but never clicked. Loaded-state report disclosures (Release Provenance, Context Quality, Project Health) are **not** in the 931 denominator; they are covered by the respective owner UI tests.
7. The signed-out/local "Help & connection diagnostics" dialog is a diagnostics surface, not a Help Center, and is excluded from the signed-in inventory.
8. Coverage is partial (**RED**), not full: 38 controls remain unhooked; there are no dedicated help entries for Release Provenance / Context Quality / Project Health and no `?` triggers on their controls.
9. No owner/real project, account, credential, model data was used; all fixture text is synthetic; no external service was called.

---

## 8. Commands and results (SW-494 refresh)

| Run | Command | Result |
|---|---|---|
| Default (gate unset) | `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **pass 1, fail 0, skipped 1** — pure negative-control test passes; live is skipped with its opt-in reason |
| Opt-in live | see §4 command | **pass 2, fail 0** (~49 s), evidence rewritten: **931/893/38 / 95.92% / RED**, 74 surfaces, 98 `?` |
| Focused help suite (15 files) | w487 set + audit test | **81 tests · 70 pass · 0 fail · 11 skipped (opt-in) · exit 0** |
| Help coverage gate | `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 (expected RED)** — coverage FAIL failures=18 (`missing-critical-verification`); critical review 0/18; benchmark unreviewed |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1960 tracked text files, 0 findings (current tree only)** |

---

## 9. Next actions for the lead (no work invented here)

- Treat H08 as **RED at 931/893/38 (95.92%)**; stop quoting 925/888/37 or 928/891/37 as current. Keep help status **unreviewed / 18 critical pending / 0 verified / not release ready**.
- Keep **SW-487-F1** (Medium, OPEN) and **SW-487-F2** (Low, OPEN): add dedicated Release Provenance, Context Quality and Project Health help content + accessible `?` triggers in a separate help-content slice; then re-run this inventory.
- The only new missing hook is the Project Health Project `<select>` (`data-v7ph-project`); it references only the read-only note. A dedicated Project Health helpId/help content (button + select + rendered report sections) is content work, not this evidence refresh.
- Extend dialog coverage only when those surfaces are wired to help.
