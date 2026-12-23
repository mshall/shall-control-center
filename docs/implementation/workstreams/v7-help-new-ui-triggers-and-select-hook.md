# V7.1 H01–H08 — SW-527 dedicated `?` help triggers for Release Provenance / Context Quality / Project Health + Project Health select hook

> **Status:** **BUILT · FIXTURE_TESTED (static + VM + fresh opt-in Chromium H08 inventory) — five dedicated `ui.v7.*` contextual help entries and `?` triggers on the new-UI controls; the Project Health project `<select>` is the former 38th missing hook and is now hooked. H08 is RED at 935 / 898 / 37 / 96.04% (102 `?` triggers). Help stays `reviewed:false`, 18 critical pending / 0/18 independent, benchmark unreviewed, coverage RED — no release claim, no self-review.**
>
> **Task:** SW-527 / H01–H08 · **SW-487-F2** · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w527-help-triggers`
> **Branch:** `swarm/v7-help-new-ui-triggers-and-select-hook` · **Worktree:** `.worktrees/worker-527-help-triggers` · **Base:** `1f0153e860a9c1ea938fa669a5ec96cd25606da7` (`1f0153e8`)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · Headless Chromium 161.0.8219.4
> **Evidence:** `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (SW-527 refresh), `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` (SW-527 re-pin), `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` (archived w487/SW-494 snapshot, NOT rewritten).
> **Superseded for current pins (SW-551 after w548):** this w527 record stays historical. w532 (`45bd57b0`, merged `d06b9077`) moved v3-client `fe9ccad8…` → `6430b63c…` (2,522,725 B) and w548 (`3181aa43`, merged `b38e336c`) later moved it to `1d14cca5…` (2,526,888 B, +80/-4). Neither changed a DOM control, help hook spec, help id or help source, so H08 stays **935 / 898 / 37 / 96.04% RED / 102 `?` triggers**, 264 specs. The pin table below is the w527 snapshot; current pins and the new `pinRefreshW551` block are in `v7-help-pins-after-w548.md` (w534 block in `v7-help-h08-pins-after-w532.md`).

---

## 1. What changed

`apps/local-runtime/src/v3-client.js` only (no `app.js`, no help content, no docs other than this new handoff):

1. **Five new `HELP_EXTRA_ENTRIES` entries** (EN+AR title + answer, `tier:routine`), each pointing at an existing dedicated v1.4.0 section:

| helpId | Article anchor | Control (inventory action) | Surface |
|---|---|---|---|
| `ui.v7.releaseProvenance.open` | `release-provenance#what` | `data-v7release-open=1` — “Open Release Provenance (owner only)” | `settings:build` |
| `ui.v7.releaseProvenance.refresh` | `release-provenance#read` | `data-v7release-refresh` — “Check release provenance” / “Refresh release provenance” | `settings:v7-controls` |
| `ui.v7.contextQuality.refresh` | `context-quality#read` | `data-v7cq-refresh` — “Check Context Quality” / “Refresh Context Quality” | `settings:v7-controls` |
| `ui.v7.projectHealth.refresh` | `project-health#read` | `data-v7ph-refresh` — “Check Project Health” / “Refresh Project Health” | `settings:v7-controls` |
| `ui.v7.projectHealth.project` | `project-health#read` | `data-v7ph-project` — Project `<select>` (the former 38th missing hook) | `settings:v7-controls` |

2. **Five dedicated `HELP_HOOK_SPECS_EXPANDED` specs** (`selector` + `helpId` + `trigger:true`) replace the two generic `diagnostics.check` mappings and add the previously unhooked select. The old combined `[data-v7-readiness-refresh], [data-v7-refresh], [data-v7q-refresh], [data-v7release-refresh], [data-v7release-open]` spec became `[data-v7-readiness-refresh], [data-v7-refresh], [data-v7q-refresh]` → `diagnostics.check` (three pre-existing refresh controls unchanged).
3. `helpApplyExpandedHooks` now injects one sibling `<button type="button" class="help-q" data-help-trigger="<helpId>" data-help-id="<helpId>" aria-label="Help: <entry title>" title="…">?</button>` after each of the five controls. Same mechanism as all older `?` triggers; idempotent; disabled retune logic untouched.
4. **A11y:** every control keeps its own accessible name; every `?` trigger is a real button with a localized `aria-label`/`title`; `data-help-id` is now on the control *and* the trigger. The existing `aria-describedby` pointers to the read-only notes (`v3-v7-release-note`, `v3-v7-context-quality-note`, `v3-v7-project-health-note`) are unchanged (they are not help hooks; `ariaDescribedByHelpControls` stays 0). No duplicate element ids: the rendered inventory re-checks 220 non-null `elementId`s with 0 duplicates.
5. **Offline:** the contextual registry is embedded in `v3-client.js` (0 `http(s)://`, 0 fetch/XHR/WebSocket). Opening any of the five cards in a fetch-throwing Node VM makes 0 network calls and renders `data-help-context-article="<slug>#<anchor>"` for a real EN+AR section.

No help content edit: the dedicated v1.4.0 articles already exist from SW-516 (`release-provenance`, `context-quality`, `project-health`; 6 EN + 6 AR sections each).

---

## 2. New H08 inventory counts (fresh opt-in Chromium at base `1f0153e8`)

Executed with the unmodified opt-in harness `SHALL_V10_HELP_UI_INVENTORY=1` against a temp SQLite + temp dataDir + loopback IdP + synthetic owner/project/goal/prompt fixture (scheduler off), writing the tracked evidence at the end.

| Measure | SW-494 committed (base `45713ed2`) | **SW-527 (base `1f0153e8`)** |
|---|---:|---:|
| Surfaces enumerated / with controls / with any hook | 74 / 73 / 69 | **74 / 73 / 69** |
| **Visible controls** | 931 | **935** |
| **Controls with a help hook** | 893 | **898** |
| **Missing help hooks** | 38 | **37** |
| **Coverage** | 95.92% | **96.04%** |
| **Status** | RED | **RED** (`ok:false`) |
| `?` help triggers | 98 | **102** |
| `data-help-id` elements in final DOM | 384 | **390** |
| `data-help-id` controls (self/ancestor) | 893 | **898** |
| `aria-describedby` controls / → help | 9 / 0 | **9 / 0** |
| Consequential / disabled (heuristic) | 155 / 19 | **154 / 18** |

**Why 935/898/37:** +5 new sibling `?` triggers (the 5 new-UI controls now each have a trigger) and the select is no longer missing; this run also hit the documented **−1 Git-plugin fixture variance** in `view:plugins:discover` (the other observed run is 934/897/37 with 101 `?`). Both variants have 37 missing (fixed); `withHelpHook = totalControls − 37` holds. Delta vs the archived w487 rerun (928/891/37, 97 `?`): +7 controls/hooked (5 triggers + the select + the ±1 fixture row), missing unchanged 37, `?` +5.
`settings:v7-controls`: 25 controls, 25 hooked, **0 missing** (was 21/20/1). `settings:build`: 3/3/0.

**Missing 37 by surface** = the original w487 37 unchanged: sidebar 2, shell:header 3, settings:nav 4, settings:account 1, settings:experience-mode 3, settings:appearance 10, settings:themes 9, settings:canonical-index 3, settings:canonical-registry 1, dialog:account-menu 1. `settings:v7-controls` is gone from the missing list (its one row was the select). No missing hook is disabled; 9 heuristic-consequential remaining are the same local-device appearance/theme + legacy migration-rollback low-risk controls.

**Static hook table:** original `HELP_HOOK_SPECS` **18** (15 distinct original helpIds unchanged); `HELP_HOOK_SPECS_EXPANDED` **264** (261 → split the combined spec: 3 generic → 1, plus 5 dedicated specs = +3); unique selectors **264**; trigger specs **63** (58 + 5); distinct expanded helpIds **122** (117 + 5).

**Negative controls intact:** baseline 935/898/37 RED → one synthetic hook 935/899/36 RED → all synthetic hooks 935/935/0 GREEN (`baselineRedToGreenOnAuthorityChange:true`).

---

## 3. Help anchors / content status (unchanged truth, no self-review)

- All five new `ui.v7.*` entries resolve to a real source section in **EN and AR** via `getHelpArticle(buildHelpIndex(helpSource))`: `release-provenance#what`, `release-provenance#read`, `context-quality#read`, `project-health#read` (×2). Tier `routine`; answers state the read-only, on-demand, owner-only behaviour and the “never auto-apply / Unknown is not healthy / source checkout can never be Verified” limits.
- Help source unchanged: `docs/help/shall-help.v1.json` v1.4.0, sha256 `b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a`, 454,661 B.
- **Review state unchanged and RED:** `reviewed:false`, `sourceStatus:baseline-authored-unreviewed`, 26 articles, **18 critical** / 0 verified, **0/18 independent**, coverage gate `ok:false` (18 `missing-critical-verification`), quality findings 37 / critical 36, benchmark **unreviewed** (262 queries), `releaseReady:false`. No `verifiedAt` set; no benchmark reviewed; no release claim.
- **SW-487-F1** (docs gap): content addressed by SW-516; independent content review still pending.
- **SW-487-F2** (reachability): **addressed by this slice** — five dedicated helpIds + real `?` triggers replace the data-only generic mapping; the fifth control (Project select) is hooked. The archived w487 audit record/evidence keeps F2 `OPEN` at its snapshot; that is history, not the current state.

---

## 4. Pins / validation / archive handling

- **w487 audit evidence `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` is NOT rewritten** (sha256 `45fb5aae…` unchanged): its `pinnedInputs` keep the historical v3-client `394c5969…` / v1.3.0 help source; `inventory.currentLiveRerun` 931/893/38; F1/F2 `OPEN`; `contextualTriggerInjectedForNewControls:false`. Its test `v10-help-new-ui-anchors-audit.test.js` was refreshed to check the CURRENT live hook map (5 dedicated specs, 264/63/122, 935/898/37) while explicitly asserting the archived AUDIT values remain history.
- **w507/w522 pin blocks stay historical** in the validation evidence (`pinRefresh` v3-client `6ca115a9…`; `pinRefreshFinal` `fd841b17…`, help source v1.4.0). New `pinRefreshW527` records the SW-527 change: `changedPins: [v3ClientSha256, h08InventorySha256]`, before/after hashes, 5 new helpIds/specs/entries, hook-table before/after, hook counts before/after.
- Top-level `pinnedInputs` re-pinned to the current actual bytes for all seven recorded inputs:

| Key | Current actual sha256 (w527 pin snapshot; superseded by SW-534 after w532 for `v3ClientSha256` only) |
|---|---|
| `v3ClientSha256` (`apps/local-runtime/src/v3-client.js`, 2,518,540 B) | `fe9ccad808ed73734a9bf0aa0bed6566ef577d2a21882db575d7230e28983b70` |
| `helpSourceSha256` (v1.4.0) | `b86a0bc150c4ccf867581450fda73dd3e1b2f757980bbc946ace5a5b8a2c725a` |
| `h08InventorySha256` | `47fe2b220813368bde25669c4e68fc98c8f17da1e75baf77169b4f22903d7a78` |
| `w487AuditEvidenceSha256` (frozen) | `45fb5aaecf73bffbf4fad36cb29c4fa41d6d94c9178947654d3513a9839a1d09` |
| `h08RefreshDocSha256` (frozen) | `ea030c91d907b7f402dd9309a7ccf0fa33bdd25ea2bb4bc3816a4dc58f36bdab` |
| `h08InventoryDocSha256` (frozen) | `e3c25ebeb4b62bc30464137c7c070d75be9d43fabe37a29f0d577b028891777d` |
| `w487AuditDocSha256` (frozen) | `c9e5da5971727df65d841020f2f5f419e00d4f97e5f24249e04fd00570eb5f5d` |

- `v10-h08-help-ui-inventory-validation.test.js` re-pinned to the new counts/hashes and kept the independent recomputation from the raw 935 rows, ±1 Git-plugin variance rule (`missing` fixed at 37), negative controls, help-review honesty, and live wrapper (temp evidence only, never overwrites the tracked snapshot).
- Count pins updated in `v10-help-hooks-remaining.test.js`, `v10-help-hooks-expansion.test.js`, `v10-h05-accessibility-audit.test.js`, `v10-help-new-ui-anchors-audit.test.js`, `v10-h08-help-ui-inventory.test.js` and the validation test; **new** `v10-help-new-ui-triggers.test.js` covers trigger presence/accessibility/offline opening/anchors.
- **NEW this slice:** `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` (5 always-on tests) and this handoff.

---

## 5. Verification (run in this worktree)

| Run | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | **5 tests · 5 pass · 0 fail** |
| `node --test --test-reporter=spec apps/local-runtime/test/*help*.test.js` | **19 files · 102 tests · 91 pass · 0 fail · 11 opt-in skipped · exit 0** |
| `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=<temp> node --test … v10-h08-help-ui-inventory.test.js` | **2 tests · 2 pass · 0 fail** — 935/898/37 / 96.04% RED · 102 `?` · 74 surfaces |
| `SHALL_H08_INVENTORY_VALIDATION_LIVE=1 … node --test … v10-h08-help-ui-inventory-validation.test.js` | **10 tests · 10 pass · 0 skipped** (49.4 s; temp evidence only, tracked file unchanged) |
| New-UI static tests: `v10-p010-release-provenance-ui*.test.js`, `v10-p108-context-quality-ui*.test.js`, `v10-p108-project-health-ui*.test.js` | **59 tests · 53 pass · 0 fail · 6 opt-in skipped** |
| Full local-runtime: `node --test apps/local-runtime/test/*.test.js` | **2597 tests · 2519 pass · 3 fail · 75 skipped** — all 3 failures pre-exist at base `1f0153e8`: 2 confirmed on a clean base worktree (`v10-high-findings-ledger-validation` evidence byte length; `v7-p003-egress-consume-once-validation` main-repo node_modules path), plus `v10-r01-real-source-manifest` non-main branch guard |
| All package tests: `node --test packages/*/test/*.test.js` | **2110 tests · 2108 pass · 0 fail · 2 skipped · exit 0** |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **expected exit 1 / RED** — v1.4.0 `b86a0bc1…`; coverage failures 18; independentReview 0/18; benchmark reviewed=false; quality 37 findings / 36 critical; structural blockers 0 |
| `node scripts/secret-scan.mjs` | **passed — 2027 tracked text files, 0 findings** |
| `git diff --check` | clean |

Test-run artifact `reports/evidence/v64-app-bundle-updater-2026-12-22.json` was modified by the full suite's live updater test and reverted (not in scope; working tree clean apart from SW-527 files).

---

## 6. Limits (honest)

1. No content review: 26 articles (18 critical) remain `baseline-authored-unreviewed`, `verifiedAt` null, 0/18 independent, coverage RED, benchmark unreviewed, `releaseReady:false`. No `verifiedAt` was written and no benchmark was reviewed.
2. Inventory is headless Chromium 161.0.8219.4 at 1440×900 light, one synthetic fixture; no physical display, WKWebView, screen reader, mobile or Arabic bidi pass. Loaded-state report disclosures remain outside the unloaded inventory denominator.
3. The documented ±1 Git-plugin fixture variance persists in `view:plugins:discover`; this evidence recorded the −1 run (935/898/37, 102 `?`). The other accepted run is 934/897/37, 101 `?`; missing is fixed at 37.
4. `aria-describedby` still points to the read-only notes, not to help (`ariaDescribedByHelpControls` 0). The help path is the sibling `?` button with its `aria-label` + the control’s `data-help-id`; no ARIA-describedby change was made (it would change existing note semantics).
5. The archived w487/SW-494 evidence and docs are frozen history and still show 931/893/38, F1/F2 OPEN; current counts live in the refreshed H08 evidence, validation evidence and this handoff. A normal main-branch R01 real-source manifest refresh may be needed after merge (not owned here).
6. Full local-runtime suite was run (2597 tests; 3 pre-existing failures listed above — 2 reproduced on a clean base worktree, 1 is the non-main branch guard). All 2110 package tests passed. No failure is caused by this slice.
7. No merge, push or release claim; the lead is the integrator.
