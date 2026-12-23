# V7.1 H08 — SW-494 rendered help-hook inventory refresh (after the w478 Project Health UI)

> **Status:** BUILT · FIXTURE_TESTED (opt-in real Chromium live inventory against a temp runtime) · **H08 coverage gate RED** · **no product source or help content edited** · **no self-review / no release readiness claim**
>
> **Task:** SW-494 / H08 · **Timeline:** tree `tree-5b69afa374319480` · **Worker:** `w494-help-inventory-refresh`
> **Branch:** `swarm/v7-help-h08-inventory-refresh` · **Worktree:** `.worktrees/worker-494-help-inventory-refresh` · **Base:** `45713ed29af494745421139b5b5a51ef60045431` (`45713ed2`)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · Headless Chromium 161.0.8219.4

**Scope:** the committed H08 inventory evidence and its test, the stale count/metadata pins in the other help tests, the w487 audit test + audit evidence refresh, the help audit docs, and this NEW handoff only. **No product source, no `docs/help/**`, no migration/manifest, no help review.** No merge/push.

---

## 1. What this refresh establishes

Fresh live run at base `45713ed2` (main after w487 + w478) on the **unmodified opt-in Chromium inventory**, committed to `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json`:

| Measure | w388 committed (base `13b44d5`) | w487 rerun (base `3dd1b201`) | **SW-494 refreshed (base `45713ed2`)** |
|---|---:|---:|---:|
| Surfaces enumerated | 74 | 74 | **74** |
| Surfaces with ≥1 rendered control | 73 | 73 | **73** |
| Surfaces with ≥1 help hook | 69 | 69 | **69** |
| **Visible controls** | 925 | 928 | **931** |
| **Controls with `data-help-id` (self/ancestor)** | 888 | 891 | **893** |
| **Missing help hooks** | 37 | 37 | **38** |
| **Help-hook coverage** | 96.00% | 96.01% | **95.92%** |
| `?` help triggers | 97 | 97 | **98** |
| `data-help-id` elements in final DOM | 380 | 383 | **384** |
| `aria-describedby` controls → help | 0 | 0 | **0** |
| Consequential / disabled (heuristic) | 154 / 18 | 154 / 18 | **155 / 19** |
| **Status** | RED | RED | **RED** (`ok:false`) |

**Why 931 / 893 / 38:** the w478 Project Health UI adds **2** rendered controls in `settings:v7-controls`:

| Control | Action | Hook |
|---|---|---|
| button “Check Project Health” (`#v3-v7-project-health-refresh`) | `data-v7ph-refresh` | `helpId: diagnostics.check`, `helpHookKind: data-help-id`, `helpHookVia: self` |
| `<select>` “Project” (`#v3-v7-project-health-project`) | `data-v7ph-project` | **unhooked** (`helpId:null`); `aria-describedby` → `v3-v7-project-health-note`, a read-only note, **not** help |

So w478 contributes +2 controls / +1 hooked / +1 missing. The remaining +1 total / +1 hooked (and 97→98 `?`) is the documented **±1 fixture plugin-health variance** between runs of the same code (Git blocked vs retry), not a hook change. Missing stays 38 in both runs: the prior 37 plus the Project Health project `<select>` only.

**Missing 38 by surface:** appearance 10, themes 9, settings nav 4, shell header 3, experience-mode 3, canonical-index 3, sidebar 2, account 1, **v7-controls 1**, canonical-registry 1, account-menu 1 (= 38). `settings:build` still has no missing hook.

**Static hook table at `45713ed2`:** original `HELP_HOOK_SPECS` **18**; `HELP_HOOK_SPECS_EXPANDED` **261** (w487: 260 + the one w478 `[data-v7ph-refresh]` spec); unique selectors **261**; trigger specs **58**; distinct expanded helpIds **117**; original distinct helpIds **15**. The w478 spec maps to the existing generic `diagnostics.check`; no new helpId, no `?` trigger.

**Honest gate:** coverage is partial (**931 − 893 = 38** unhooked) so the H08 gate is **RED**. `withHelpHook + missingHelpHooks = totalControls` (893 + 38 = 931). Negative controls intact: baseline RED 931/893/38 → one synthetic hook 931/894/37 (still RED) → all synthetic hooks 931/931/0 (GREEN).

---

## 2. Evidence

Evidence: `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` (schema `shall.evidence.v1`; inventory schema `shall.v10.help-ui-inventory.v1`; 74 surfaces / 931 items).

- Metadata: `task: SW-494 / H08 (refresh of SW-388 H04/H08 inventory)`, `worker: w494-help-inventory-refresh`, `branch: swarm/v7-help-h08-inventory-refresh`, `baseCommit: 45713ed2`, `worktree: .worktrees/worker-494-help-inventory-refresh`, `timeline.treeId: tree-5b69afa374319480`, `timeline.tasks: [SW-494, H04, H08]`.
- Run: `startedAt 2026-12-23T06:39:04.687Z` → `finishedAt 2026-12-23T06:39:53.347Z`; Headless Chromium 161.0.8219.4 at 1440×900 light; dynamic loopback port 61687; temp SQLite (real migrations) + temp dataDir + gated loopback test IdP + synthetic owner fixture; scheduler off; real Google never contacted.
- Harness unchanged: `SHALL_V10_HELP_UI_INVENTORY=1` real Chromium sign-in through landing → loopback IdP → callback → `/v3`; DOM-discovered sidebar/mode/Work/Tools views, all 26 Settings nav cards (logged `settingsHiddenTargets: ["install"]`, `settingsLeftoverRenderedControls: []`), the bounded dialog set; no destructive dialog confirmed; final goal `active` / prompt `queued`.
- Full item list, per-surface counts, `counts`, `helpUi`, `negativeControl`, `checks`, `sourceScan`, `limits` are in the JSON. Source scan (5 client files, supporting only): 12 `data-help-id` occurrences, 42 Help Center name occurrences. No screenshots were regenerated by this refresh (the older `reports/screenshots/v10-help-ui-inventory-*.png` files are the w303 baseline shots and are not new evidence here).

---

## 3. Truth kept unchanged (do not over-read this refresh)

| Claim | State at `45713ed2` |
|---|---|
| Help source `reviewed` | **false** (`sourceStatus: baseline-authored-unreviewed`, v1.3.0) |
| Critical safety articles | **18**, all **pending independent review**; **0** verified; `verifiedAt: null` for all 23 articles |
| `checkHelpCoverage` | **ok:false**, 18 failures = `missing-critical-verification`; benchmark `reviewed:false`; release gate still **FAIL (RED)** |
| **SW-487-F1** (Medium) | **OPEN — no dedicated Help content for Release Provenance or Context Quality.** The only mapped anchor is the generic `diagnostics.check → errors-troubleshooting#recovery`; the help source never mentions provenance / context quality; `searchHelp('provenance')` total 0. |
| **SW-487-F2** (Low) | **OPEN — the new controls are `data-help-id`-only.** No `trigger:true` → no `?` sibling; `aria-describedby` points at read-only notes; `data-help-id` has no ARIA semantics; `ariaDescribedByHelpControls: 0`; no `.disabled` contextual entry. |
| **SW-487-F3** (Low, evidence freshness) | **RESOLVED by this refresh.** Committed inventory is current at `45713ed2` (931/893/38); stale 925..926 / 888..889 pins updated; committedIsStale:false. |
| Release readiness / self-review | **NOT claimed.** This refresh performed no content review, set no `verifiedAt`, and does not close F1 or F2. |

**Observation recorded (not a new SW-487 finding, not a review):** at `45713ed2` the w478 Project Health UI is also absent from the help source (no “project health” text; no dedicated contextual entry). Its hook is the same generic `diagnostics.check`, its Project `<select>` is unhooked, and its `aria-describedby` points at the read-only note. This extends the same documentation/reachability gap to a third new UI; it was not re-scoped into F1 and must be handled by whoever owns help content.

**Measurement limits:** headless Chromium only (no physical display / WKWebView / screen reader / mobile pass); DOM label approximation is not a screen-reader announcement test; bounded dialog set only; the fixture plugin state varies by ±1 row (this refresh committed the 931/893/38, 98-`?` run; the other observed run was 930/892/38, 97-`?`); consequential is a heuristic; loaded Project Health/Release Provenance/Context Quality report content and `<details>` disclosures only render after an explicit owner click and are **not** in the 931 denominator; source scan is supporting evidence only. No real owner/project/model/credential data was used.

---

## 4. Files changed (all in scope; no product source or help content)

| File | Change |
|---|---|
| `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` | **Re-run/committed** at `45713ed2`: 931/893/38, 95.92%, RED, 98 `?`, 74 surfaces; metadata → SW-494/w494/branch/base; Project Health rows included; 38 missing. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | Evidence metadata → SW-494; added Project Health assertions (2 controls, button self-hooked to `diagnostics.check`, select unhooked, note-only `aria-describedby`); added SW-494 limit note. Thresholds unchanged. |
| `apps/local-runtime/test/v10-help-hooks-remaining.test.js` | Metadata & count pins → 931/893/38; tolerated fixture-variance ranges 930–931 / 892–893, `?` 97–98; remaining 38; allowed-missing list adds `data-v7ph-project`; opt-in live cross-check check renamed to 38 remaining / 97–98 triggers. |
| `apps/local-runtime/test/v10-help-hooks-expansion.test.js` | 2 metadata pins (`worker`, `task`) → w494/SW-494. No threshold changed. |
| `apps/local-runtime/test/v10-h05-accessibility-audit.test.js` | H08 inventory cross-check constants → 931 total / 893 hooked / 38 missing / 95.92%; comments refreshed. No threshold weakened. |
| `apps/local-runtime/test/v10-help-new-ui-anchors-audit.test.js` | Static pins → 261 expanded specs / 261 unique selectors; added Project Health spec assertion; inventory test rewritten to the refreshed 931/893/38 evidence (3 w487 controls + 2 w478 Project Health controls; prior 928 snapshot kept as history; F3 resolved); metadata → w494. |
| `reports/evidence/v7-help-new-ui-anchors-audit-2026-12-23.json` | Same refreshed counts/pins + `refreshedBy` provenance, new hashes; `SW-487-F3` marked `RESOLVED_BY_SW-494_REFRESH`; F1/F2 still OPEN; review status unchanged; Project Health coverage observation added. |
| `docs/implementation/workstreams/v10-h08-help-ui-inventory.md` | Rewritten to the current SW-494 refreshed inventory (supersedes the stale w303 824/0 baseline text; history kept in brief). |
| `docs/implementation/workstreams/v7-help-new-ui-anchors-audit.md` | w487 audit doc updated to the refreshed counts/static pins and F3 resolution; F1/F2 stay OPEN. |
| `docs/implementation/workstreams/v7-help-h08-inventory-refresh.md` | **NEW** — this handoff. |

Not changed: `apps/local-runtime/src/**`, `docs/help/**`, routes, manifests, migrations, any source/help content, H05 live evidence (historical record), screenshots, other tests. No merge/push.

---

## 5. Verification

| Run | Command | Result |
|---|---|---|
| Live Chromium inventory | `SHALL_V10_HELP_UI_INVENTORY=1 SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core SHALL_V10_HELP_UI_INVENTORY_EVIDENCE=reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **2 tests · 2 pass · 0 fail · exit 0** — 931/893/38 / 95.92% / RED; 74 surfaces (73 with controls, 69 with any hook); 98 `?`; negative controls intact |
| Default inventory test | `node --test --test-reporter=spec apps/local-runtime/test/v10-h08-help-ui-inventory.test.js` | **1 pass, 0 fail, 1 skipped** (live is opt-in) |
| Focused help suite (15 files, same set as w487) | see §6 of the w487 audit doc | **81 tests · 70 pass · 0 fail · 11 skipped (opt-in) · exit 0** |
| Help coverage gate | `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **FAIL expected RED** — coverage failures=18 (`missing-critical-verification` ×18); bundle/quality fail; independentReview 0/18; benchmark reviewed=false |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1960 tracked text files, 0 findings (current tree only)** |

Focused help suite files: `v10-help-ui-wire.test.js`, `v10-help-hooks-expansion.test.js`, `v10-help-hooks-remaining.test.js`, `v10-h08-help-ui-inventory.test.js`, `v10-h08-help-coverage-ci.test.js`, `v10-stop-control-help-hooks.test.js`, `v10-h03-help-reaudit.test.js`, `v10-h04-helpcenter-a11y.test.js`, `v10-help-a11y-residual.test.js`, `v10-h05-accessibility-audit.test.js`, `v10-p010-release-provenance-ui.test.js`, `v10-p108-context-quality-ui.test.js`, `v10-p010-release-provenance-ui-validation.test.js`, `v10-p108-context-quality-ui-validation.test.js`, `v10-help-new-ui-anchors-audit.test.js`.

---

## 6. Next actions for the lead

- Treat H08 coverage as **RED at 931/893/38 (95.92%)**: the new count removes the stale 925/888/37 and 928/891/37 numbers from current claims.
- Keep **SW-487-F1 (Medium, OPEN)** and **SW-487-F2 (Low, OPEN)**; add dedicated Release Provenance, Context Quality and Project Health help content + accessible `?` triggers in a separate help-content slice, then re-run this inventory.
- The only new missing hook is the Project Health Project `<select>` (`data-v7ph-project`); it currently references only the read-only note. A dedicated helpId for Project Health (button + select + its rendered report sections) is help-content work, not this evidence refresh.
- Do not cite reviewed/verified/release-ready: `reviewed:false`, 18 critical pending, 0 verified, coverage RED, benchmark unreviewed.
