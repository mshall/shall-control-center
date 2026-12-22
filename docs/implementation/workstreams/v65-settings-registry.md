# V6.4 U06 / V6.2 — Settings: canonical settingsRegistry wired into UI/search + large text

**Status:** BUILT · VM_TESTED · FULL_SUITE_TESTED (not merged, not pushed)
**Branch:** `swarm/v65-settings-registry` · **Base:** `2a706cd` · **Worktree:** `.worktrees/worker-122-settings-registry`
**Owner:** w122-settings-registry · **Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-settings-registry`
**As of:** 2026-12-22 (Asia/Dubai)

> **Headline:** the Settings view now renders and searches the canonical `settingsRegistry` model: a 15-section index, a 15-section / 59-definition directory, ranked search results with English + Arabic title/description/keywords, and click-through to the mapped editable card (or the directory section when no card exists). The Appearance card gained a persisted 75–150% text-size/zoom control (`appearance.fontScale`, `shall.v3.fontScale`) that leaves every theme untouched. Existing 15-card + supplemental-sharing search contract, repair/updates/sharing/migration/account/sidebar-quick-control surfaces, and profile/gear/Cmd+, → Account & Login first are preserved.

## 1. Scope files (only these changed)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/v3-client.js` | Imports `SETTINGS_SECTIONS`, `SETTINGS_DEFINITIONS`, `searchSettings`, `buildSettingsHash` from `./settingsRegistry.js` (already served at `/v3/settingsRegistry.js`). Adds a guarded registry layer: availability check (old VM harnesses without the module still render byte-identical legacy Settings), 15-section index, definitions directory, native + Arabic search results, card-reveal union for filtered cards, click-to-card/section handlers, en/ar descriptions for the legacy index, font-scale apply/init/control + range input handlers. `openAccountSettings()` clears any active Settings filter so Account & Login is never hidden on arrival. |
| `apps/local-runtime/src/v3-style.css` | Appends token-only styles for `.settings-results`, `.settings-registry-index`, `.settings-registry-directory`, `.font-scale-setting` and the root zoom rule (`html[data-font-scale]:not([data-font-scale="100"])`). No fixed hex colours, no `url()`/`@import`. |
| `apps/local-runtime/src/settingsRegistry.js` | `appearance.fontScale` is now `status: 'current'` with `sources: [{ type: 'localStorage', key: 'shall.v3.fontScale' }]` and a description of the wired control. No ids/counts/options changed: still 15 sections / 59 definitions (now 10 current · 49 proposed), validator valid. |
| `apps/local-runtime/test/v65-settings-registry.test.js` | **New.** 5 tests: static contract + registry parity/pure search + real-source VM render/search + font-scale VM + Cmd+,/result-click VM. |
| `docs/implementation/workstreams/v65-settings-registry.md` | This handoff. |

No changes to `app.js`, `v3-shell.js`, other tests, manifests, lockfiles or other docs. No merge, push or `main` edit.

## 2. Requirement → implementation → evidence

### 2.1 Registry wired into Settings search without duplicating visible cards

- `settingsRegistrySearch(query)` merges the registry's own `searchSettings(query, { kinds: ['section','setting'], limit: 100 })` with a localized layer for Arabic-script queries (`settingsRegistryArabicResults`) and de-duplicates by `kind:id`. Searches are cached per query string.
- When a query is active, `settingsRegistrySearchHtml()` renders `#v3-settings-results`: **legacy card matches first** (the 15 canonical cards + supplemental Sharing & access, now with `descriptionEn`/`descriptionAr`), then ranked registry results. Each result shows a kind badge, **title, description and keywords** in the current locale; registry results carry `data-settings-registry-result="<kind>:<id>"`, `data-settings-card-target`, `data-settings-section-target` and `data-settings-hash` (from `buildSettingsHash`).
- Result click handling is delegated in the existing Settings branch of `handleViewClick`: `data-settings-registry-card` (legacy card result) / `data-settings-registry-result` (registry result) / `data-settings-registry-index-section` (canonical index). `openSettingsRegistryResult()` scrolls + focuses the mapped editable card (`[data-settings-section]`, or `[data-settings-card="sharing"]` for the supplemental card), adds `tabindex="-1"` only when needed, or opens `<details id="v3-settings-registry">` and focuses the canonical section article. If a filter hid the card, the filter is cleared the same way the Clear button does it and the card is revealed.
- Legacy contract kept balanced: `SETTINGS_SEARCH_SECTIONS` is still exactly 15 ids in the same order; `filterSettingsSections()` semantics are unchanged. `settingsSearchHiddenAttr()`/`sharingSettingsHiddenAttr()` now also reveal a card when a registry definition hit maps to it (e.g. `font size` → `appearance.fontScale` → Appearance card). The result status (`settingsSearchStatusText`) only changes when **zero** legacy sections/sharing match but registry definitions do: `N matching settings definition(s)` / `N من تعريفات الإعدادات`. Existing `1 of 15 sections` / `1 of 16 sections` text is untouched.
- Added `font/text size/zoom/scale/accessibility` to the Appearance legacy keywords (en) and `خط خطوط حجم النص تكبير مقياس إمكانية الوصول` (ar) so the newly wired control is found by the legacy 15-card filter too. No other legacy keyword list changed.

### 2.2 Canonical section entries (real entries, no duplicate editable cards)

- `settingsRegistryIndexHtml()` renders a visible canonical index: 15 `<button data-settings-registry-index-section>` entries, each with localized title + definition count (+ "no card yet" when applicable) and its first mapped card id.
- `settingsRegistryDirectoryHtml()` renders `<details id="v3-settings-registry">` (closed by default) with 15 `<article data-registry-section="…">` sections and 59 `<li data-registry-setting="…">` definitions, each showing localized label, description, keywords, default value, status (`Wired`/`Proposed`), and the canonical setting id. Section articles have `tabindex="-1"` for click-to-focus.
- `SETTINGS_REGISTRY_CARD_MAP` maps canonical sections to existing cards only: general-desktop → language/experience-mode/install; appearance-accessibility → appearance; workspaces-projects → workspace; chat-composer → mode-guide; ai-models-agents → local-models; permissions-privacy-security → permissions/privacy/sharing; storage-backup-recovery/usage-costs → privacy; about-advanced → diagnostics/trust/owner-report/build. Keyboard-shortcuts, queue-execution, integrations-plugins, remote-control-devices, notifications-automations and code-game-studio have no editable card and stay directory-only.
- No new `data-settings-section` attribute or editable card was added; the 15-card contract and Sharing's `data-settings-card="sharing"` namespace are unchanged.

### 2.3 English + Arabic results: title, description, keywords

- `SETTINGS_REGISTRY_SECTION_AR`: all 15 canonical sections with Arabic `title`, `description`, `keywords`.
- `SETTINGS_REGISTRY_SETTING_AR`: all 59 definitions, each `[label, description, keywords]` in Arabic.
- `SETTINGS_SEARCH_SECTIONS` entries gained `descriptionEn`/`descriptionAr`; `SETTINGS_SHARING_SEARCH` gained the pair too.
- `UI_TEXT_AR` gained the search-results heading, canonical index/directory headings, kind/status labels and the font-scale label/description/reset.
- Arabic-script queries match the localized title/description/keywords (plus the section's Arabic keywords); English queries use the registry's normalized `searchSettings`. `settingsRegistryLocalizedResult()` supplies localized display fields for either kind.
- **Parity test:** every canonical section id has an Arabic object with Arabic title/description/keywords; `SETTINGS_REGISTRY_SETTING_AR` keys equal the 59 definition ids; every definition's `[label, description, keywords]` is non-empty Arabic; every section title/label is findable by live search; every Arabic section title reaches its section.

### 2.4 Large text / zoom (theme-safe)

- `appearance.fontScale` (75–150, default 100) is now backed by a real control in the **Appearance** card: `<input type="range" id="v3-font-scale" min="75" max="150" step="5" value="N" aria-valuenow/aria-valuetext>`, `<output id="v3-font-scale-value">N%</output>`, and a reset button (`#v3-font-scale-reset`, back to 100).
- Persisted on this device at `localStorage['shall.v3.fontScale']` (the same device-preference model as `shall.v3.theme` / `shall.v3.logoMotion` / locale). `applyFontScale()` clamps invalid values (20→75, 999→150, non-numeric→100), sets `document.documentElement.dataset.fontScale` and the root `--v3-font-scale` CSS variable, and mirrors the output/range/aria. `initFontScale()` runs right after `initTheme()` in `init()`.
- `handleViewChange` handles the range `change`; the delegated `#v3-view` `input` handler live-previews it; reset goes through the existing delegated Settings click path.
- CSS: `html[data-font-scale]:not([data-font-scale="100"]) { zoom: var(--v3-font-scale, 1); height: calc(100vh / var(--v3-font-scale, 1)); height: calc(100dvh / var(--v3-font-scale, 1)); }` plus `.v3-app { height: 100% }` inside the same scope. **The 100% default activates no zoom rule at all**, so baseline layout is untouched. Colour tokens are not referenced by the zoom rule, so light/dark/midnight/high-contrast stay as designed (test: applyTheme('dark'/'high-contrast') after applyFontScale(125) keeps `dataset.fontScale === '125'` and the stored key).
- No new dependency; CSS `zoom` is the native Chromium/WebKit implementation route (a standalone Chrome 161 headless probe with the shipped CSS confirmed 1000×700 with no document overflow at 75/100/125/150 and result box height 36→45→54 px at 100/125/150; theme switch left the scale intact). Not part of the committed suite.

### 2.5 Profile / gear / Cmd+, → Account & Login first

- Existing wiring preserved: account menu `Settings` item with `⌘,` hint, `#v3-account-gear` (`aria-label="Open Settings — Account & Login"`), the document keydown branch `if (meta && (e.key === ',' || e.code === 'Comma'))`, and `openAccountSettings()` → `focusAccountSettingsSection()`.
- `openAccountSettings()` now clears `settingsSearchQuery` before rendering, so a leftover filter can never hide Account & Login on arrival. The VM test dispatches Cmd+, from Code, waits for `state.view === 'settings'` and asserts `document.activeElement.id === 'v3-account-settings'` and the card is in the rendered HTML.

### 2.6 Preserved surfaces (full suite re-run below)

Repair, updates, sharing, migration, account, sidebar quick controls, logo motion, legacy 15-section search, the supplemental 16th sharing match, the direct `filterSettingsSections`/`settingsSearchStatusText` contract tests and the old VM harnesses that do not inject the registry all still pass unchanged.

## 3. Verification (this worktree, 2026-12-22, Node v24.15.0)

```bash
node --check apps/local-runtime/src/v3-client.js
node --check apps/local-runtime/src/settingsRegistry.js
node --check apps/local-runtime/test/v65-settings-registry.test.js

node --test apps/local-runtime/test/v65-settings-registry.test.js
# tests 5 · pass 5 · fail 0 · skipped 0

node --test apps/local-runtime/test/v65-rtl-settings-ui.test.js \
  apps/local-runtime/test/v64-shares-ui.test.js \
  apps/local-runtime/test/v62-settings-registry.test.js \
  apps/local-runtime/test/v64-repair-ui.test.js
# tests 48 · pass 48 · fail 0 · skipped 0

node --test apps/local-runtime/test/*.test.js
# tests 784 · pass 769 · fail 0 · cancelled 0 · skipped 15 (~43.5 s)
# 15 skips are the existing env-gated suites/probes; none added by this workstream.
git diff --check   # clean
```

**New test coverage (`v65-settings-registry.test.js`)**

| # | Test | Proves |
| --- | --- | --- |
| 1 | Static contract | import + wiring strings, registry fontScale status/source, validator valid, 15/59 counts, zoom/CSS selectors and theme-token-only tail, preserved repair/updates/sharing/migration/account/sidebar quick controls/gear/Cmd+, strings |
| 2 | Registry parity + pure search | all 15 Arabic section objects, all 59 Arabic definition triples, card-map keys ⊆ canonical sections and only existing cards, every English section/definition label findable, every Arabic section title findable, Arabic queries for font/theme/backup, localized result accessor en+ar, unchanged 15-card/search contract and sharing supplemental match |
| 3 | VM render/search | Settings renders 15 `data-settings-section` cards, 15 `data-registry-section`, 59 `data-registry-setting`, 15 index entries; no results region before query; `font size` shows `setting:appearance.fontScale` + canonical hash + description/keywords and keeps Appearance visible; `concurrency` finds `queue.maxConcurrency` with no card and no duplicate card; Arabic search localizes result label/description/keywords; `account google` lists Account & Login first; no-match and clear restore |
| 4 | Font-scale VM | default 100; clamping; dataset/CSS var/localStorage; output/range/aria mirrors; applyTheme does not reset scale; stored 130 is reflected in rendered control; change handler persists 140; reset → 100; Arabic control labels |
| 5 | Cmd+, + click targets | Cmd+, opens Settings at `#v3-account-settings` (activeElement, settingsOpen true, no stale filter); old filter cleared before Account & Login; registry result focuses its mapped card; card-less section opens `<details>` and focuses the canonical article; delegated index-entry click path; supplemental sharing card lookup; filter-hidden card reveal |

## 4. Limits / not verified

1. **No live-server / real-browser commit-time E2E was added or re-run** for the new registry UI. Verification is real-source VM + static contract + a standalone headless-Chrome CSS zoom probe (not committed). No screenshot/VoiceOver/screen-reader/mobile matrix for the new results list or directory.
2. **No canonical hash routing.** `buildSettingsHash` is used for result metadata (`data-settings-hash`) only; the existing route system still uses path/query routing. Loading `#settings/<section>[/<setting>]` on boot, `hashchange`, back/forward and normalising the hash are **not** implemented (the v62 integration note remains future work). Result clicks jump via DOM focus, not URL hash.
3. **Dual search sources remain.** The legacy 15-card `SETTINGS_SEARCH_SECTIONS` index still backs the existing card filter contract; the registry search is an additive layer. They are parity-tested for registry labels/sections but keyword edits to the legacy index are still manual. Registry control-inventory results (`kind:'control'`) are not shown in the UI (search is section+setting kinds); the pure `searchSettings` module still supports them.
4. **Only `appearance.fontScale` is writable.** All other proposed registry definitions are informational directory entries (Wired/Proposed badge); no generic toggle/setting writer, no registry state document, no owner/workspace/project scope storage, no migration/import, no `restrictOnly` UI enforcement is added. `full_admin` grants remain server-authoritative and untouched.
5. **Arabic copy is authored, not native-reviewed.** It follows the existing shell vocabulary. Arabic matching is lexical against the supplied localized label/description/keywords (no stemming/fuzzy/embeddings); English uses the registry's normalized search unchanged.
6. **Zoom uses the CSS `zoom` property on `<html>`**, with a `vh`/`dvh` height compensation, and only off the 100% default. Current Chromium/WebKit support is assumed; older Firefox (<126) was not tested. At 150% narrow mobile layouts were not screenshot-verified. The range is step 5 (registry accepts any integer 75–150); stored values are clamped but not rounded to the step.
7. **No `app.js` change was needed** because `/v3/settingsRegistry.js` was already served in the base. No server/API, schema, migration or dependency change.
8. **Not merged/pushed.** Rollback is `git revert` of the branch commit (or restore the 5 changed files).
