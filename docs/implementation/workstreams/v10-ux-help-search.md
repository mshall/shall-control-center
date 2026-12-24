# V10 UX-HELP-SEARCH — searchable contextual guide slice (w667)

**Status:** BUILT · FOCUSED KEYCHAIN-FREE TESTS GREEN · **NOT REVIEWED, Help RED unchanged**
**Task:** UX-HELP-SEARCH · **Worker:** w667-ux-help-search
**Branch:** `swarm/ux-help-search` · **Base:** `11f90ecbcee6b10e9b398b0608d044b86f965766`
**Worktree:** `.worktrees/worker-667-ux-help-search` · **As of:** 2026-12-24 (Asia/Dubai)

> **Headline:** the shipped Help source no longer tells users that workspace-tree drag/drop and Arabic/RTL do not exist (SW-610/SW-616 shipped them after v1.4.6 was written), and it now explains the shared compact composer, the inline queue tray, synchronized Chat / Code / Game Studio, themes / text size / language and responsive tables in EN + AR. `helpRuntime.js` gains deterministic **scoped search** and a read-only **contextual lookup** over the same cached source, with new focused tests. No review state, counts, helpIds, hooks, H08 inventory or evidence snapshot was edited. Help stays RED: `reviewed:false`, 18 critical pending, 0/18 independent, H08 1039 / 997 / 42 / 95.96% / 164 `?` triggers.

## 1. Files (only these changed)

| File | Change |
| --- | --- |
| `docs/help/shall-help.v1.json` | Content correction only (same version `1.4.6`, same `updatedAt`). `workspace-tree` EN+AR: `archive-restore-trash`, rewritten `accessibility` (now "Keyboard, drag and drop, language and accessibility" / "الكيبورد والسحب والإفلات واللغة والوصول"), rewritten `limits`, refreshed EN+AR example, extra EN/AR aliases. `home-and-chat` `send` EN+AR: shared compact composer (≈210 px autosize, `shall.v3.draft.*` draft per experience/project/conversation) + collapsible inline queue tray (counts, aria-expanded, Edit / Send now / Delete+Undo / Steer… only for queued or waiting, running row disables mutation). `code-game-files` `code` EN+AR: Chat / Code / Game Studio on ONE route, per-experience retained locals, shared composer/queue tray. `rich-responses` `bidi-accessibility` EN+AR: live theme + 75–150% text size + RTL + stacked cards. `queue-actions` aliases; `reviewNote` records the w667 correction (still unreviewed). |
| `apps/local-runtime/src/helpRuntime.js` | New `HELP_RUNTIME_CONTEXT_SCHEMA = 'shall.help.runtime.context.v1'`; `HELP_RUNTIME_LIMITS` adds `maxContextMatches: 50`, `maxScopeChars: 200`; new `/api/v1/help/context` GET route; `/api/v1/help/search` accepts optional `screen` / `helpId` / `articleId` / `anchor` scope filters; runtime exposes `context(params)`. Scoped search builds a shallow index view over the cached index docs (scores/vocab unchanged → no re-ranking) and echoes `scope`; unknown or non-overlapping scopes match nothing. Contextual lookup resolves `interactiveEntries` helpIds → localized `accessibleName`, article title, anchor section text and a locale-independent deep link. No write, network, fs path from request, or action. |
| `apps/local-runtime/test/v10-ux-help-search.test.js` | **New.** 10 tests: content identity/counts, stale-claim absence + new facts EN/AR, helpId resolution, 18 EN/AR search queries, 262/262 benchmark, scoped search (subset/no re-rank/AND/unknown), `context()` determinism + locale fallback + honesty, HTTP GET routes, RED/18/H08 pins. |
| `apps/local-runtime/test/v10-h08-help-ui-inventory-validation.test.js` | Pin refresh only: evidence snapshot `pinnedInputs.helpSourceSha256` stays the historical `cda7202d…`; the live source sha is pinned separately (`46f7da63…`). No counts/H08 assertion changed. |
| `apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js` | Live source pin constants → `620128` / `46f7da63…` / `350d966b…`; needle `English-only` replaced with `drag and drop`, `dir=rtl`, `Arabic` + negative assertions that the stale claims are gone. |
| `apps/local-runtime/test/v10-help-new-ui-content-validation.test.js` | Live source pin `620128` / `46f7da63…` / `350d966b…`; w516 snapshot digest assertions kept historical; new live rebuild hashes pinned (bundle etc. below); one moved Arabic search score re-pinned (`184.2925 → 185.0705`, total/top/section unchanged). |
| `apps/local-runtime/test/v10-help-new-ui-triggers.test.js` | Evidence `pinnedInputs.helpSourceSha256` kept historical; live source sha pinned separately. |
| `apps/local-runtime/test/v10-help-pwr-v145-independent.test.js` | `SOURCE_*` kept as the sealed v1.4.6 evidence identity; new `CURRENT_SOURCE_*` constants pin the live source; the `VALIDATION.pinnedInputs.helpSourceSha256` evidence assertion now compares to the historical value. |
| `apps/local-runtime/test/v7-help-pwr-v144.test.js` | **Approved hash-only refresh:** added `CURRENT_SOURCE_*` (= live source) and pointed the 3 live-source assertions at it; all evidence/v1.4.6 snapshot assertions still use the old `SOURCE_*`. |
| `docs/implementation/workstreams/v10-ux-help-search.md` | This handoff. |

**Not touched:** `v3-client.js`, `v3-style.css`, `workspace*`, `rich*`, `promptQueue*`, `package.json`, workflows, `helpCenter.js`, `helpBundle.js`, `contextualHelp.js`, `app.js`, generator scripts, lockfiles, `reports/evidence/*`, ledger / CP / R01. No `helpId`, interactiveEntry, hook, errorCode or flag was added or removed; the HELP_CONTEXTUAL embed in `v3-client.js` is therefore still in sync (verified by the existing suites).

## 2. Content correction (what was wrong, what it says now)

| Flow | v1.4.6 wording | Current shipped code | New wording |
| --- | --- | --- | --- |
| workspace-tree DnD | "drag-and-drop is not implemented in this build" (EN+AR) | SW-610 + SW-616 merged: `planTreeDrop`, `data-tree-draggable/drop/dragging`, optimistic move, rollback | pointer (mouse/pen) drag for project/repo/folder/chat rows; before/inside/after, 600 ms hover preview, invalid targets, 409 reload, cross-scope impact dialog, pin chip reorder + × Unpin; touch / smart-view drag / multi-select / bulk move explicitly remain unimplemented |
| workspace-tree language/RTL | "tree pane chrome is English-only in this build" | 135 `wt*` Arabic dictionary entries, `dir=rtl`, `dir=auto`, logical CSS, mirrored ≤980 px drawer | Arabic + `dir=rtl` with the shell language, no reload; `dir=auto` labels |
| Themes / text size | not mentioned anywhere in Help | Settings Appearance card: System, Warm light, Refined dark, Midnight, High contrast; Themes card: custom primary/secondary + 6 presets, device-local `shall.v3.theme` / `shall.v3.customTheme`; 75–150% `shall.v3.fontScale`; `shall.v3.locale` | `workspace-tree` accessibility + `rich-responses` bidi sections state the live options and that they are device-local (not account-synced) |
| Composer / inline queue | not mentioned anywhere in Help | `EXPERIENCE_IDS = ['chat','code','game']`; composer `autosize` max 210 px; `shall.v3.draft.<project>.<conversation>.<tab>`; `queueTrayHtml` above composer: counts, `aria-expanded` toggle, rows with status/position/preview; queued/waiting: Edit, Send now, Delete, Steer…; running: Edit/Send now/Delete disabled and no Steer | `home-and-chat` send section EN+AR |
| Chat / Code / Game Studio | "shared composer below remains available" only | one route (`experienceRoute` switchExperience keeps workspaceId/projectId, restores per-experience retained view/conversation/folder) | `code-game-files` code section EN+AR: three experiences on ONE route, same composer/queue tray, shared panels, active tab derived from route |
| Rich tables responsive | bidi/a11y section already described stacking at 680 px | theme tokens + text scale + RTL in the live shell | one added sentence in `rich-responses` bidi section EN+AR |

The new prose deliberately avoids slash tokens (`drag/drop`, `primary/secondary`) and isolates mixed Arabic identifiers (`⁦expectedRevision⁩`, `⁦localStorage⁩`) so `auditHelpQuality` stays at the same 37 findings and `check-help-coverage` stays at the same structural blockers (**0**).

## 3. New runtime API (read-only, additive)

```
GET /api/v1/help/search?q=&locale=&limit=&category=&localeFallback=
    &screen=&helpId=&articleId=&anchor=
GET /api/v1/help/context?helpId=&articleId=&screen=&anchor=&locale=
```

- **Scope filters (search):** article `screens` (`screen`), `interactiveEntries.helpId` (`helpId`), article id (`articleId`), article anchor or localized section id (`anchor`). Multiple filters are ANDed. The scoped index view keeps global scoring/vocab so a scoped result list is the unscoped list restricted to the scope, in the same order with the same scores; the response gains `scope: { screen, helpId, articleId, anchor, articleIds, articleCount }` only when scoped.
- **Unknown / non-overlapping scope** → `total: 0`, `results: []`, `scope.articleIds: []` (never widened to the whole corpus).
- **`context(params)`** resolves interactiveEntries helpIds (from the cached source) to `{ helpId, kind, contentId, articleId, slug, anchor, title, articleTitle, section{ id, heading, text }, deepLink, readOnly, noAction }`, returns unique `articles` metadata and an explicit locale fallback (`fallback.reason: 'unsupported-locale'`). No filter or an unknown filter → zero matches.
- **Unchanged contract:** GET-only, same owner-gating on `/api/v1/help/*` through the existing app gate, `cache-control: no-store`, `readOnly/noAction/writes:false/network:false`; no write verb exists for `/api/v1/help/context` (POST → 404).

## 4. Digests (before → after)

| Thing | Before | After |
| --- | --- | --- |
| Help source bytes | 607089 | **620128** |
| Help source raw sha256 | `cda7202db5071dd6d7a1d85980727404ea02d0018ccf98d7cf122b6096a144d2` | **`46f7da63c1dcd1d13f3d75a21d1c6892723e644474535686df59efbced2fbf22`** |
| Help source semantic hash | `dd7342f607b9070cba8fb2b2e9fd8b2b3943d5df982e830592a76cff62762afa` | **`350d966b9662e48376d05e590cce83b0473d48f1ba4d989c51e0964d41e3ca4f`** |
| Bundle (temp rebuild, `--now 2026-12-23T00:00:00Z`) bytes / sha | 2327132 / `1db373a0…` | **2400916 / `f5cde903eac451ffec30dabb884f9fb7851d76136b77d494c85b29428954c409`** |
| Bundle exportDigest | `99fe2a51…` | **`d8e45efa32008c6c0e89d54696cb308a1e74262392aa4382d44d622fd56d069b`** |
| help-package.json / static manifest sha | `1ee68e50…` / `426dc124…` | **`884dca1a…` / `2164844d…`** |
| static en / ar html bytes·sha | 476641·`2e2a1c90…` / 595022·`97aee99e…` | **485398·`13501546…` / 608043·`7106cc1f…`** |

Version stays `1.4.6` and `updatedAt` stays `2026-12-23` (the live content was corrected in place under the same identity/counts; reviewNote records the w667 correction). No evidence JSON was edited: the sealed v1.4.6 snapshot digests stay historical values in the tests, while the live digest is pinned alongside them.

## 5. Verification (targeted keychain-free only — no `npm test`, no browser, no Keychain)

```
# baseline before changes (25 focused Help files)
node --test test/v10-help*.test.js test/v10-h0*.test.js   → 149 tests · 138 pass · 0 fail · 11 opt-in skip

# after changes (same 25 files)
node --test test/v10-help*.test.js test/v10-h0*.test.js   → 149 tests · 138 pass · 0 fail · 11 opt-in skip

# new focused file
node --test test/v10-ux-help-search.test.js               → 10 tests · 10 pass · 0 fail

# the four v7 Help pin files
node --test test/v7-help*.test.js                          → 30 tests · 28 pass · 0 fail · 2 opt-in skip

# pure help packages
node --test packages/shall-product/test/{helpCenter,helpBundle,helpQuality,helpStaticRenderer,helpUiController,contextualHelp,contextualHelp.helpSource}.test.js
                                                            → 114 tests · 114 pass · 0 fail
```

- `node scripts/check-help-coverage.mjs` → **FAIL (exit 1) — RED as expected**: coverage FAIL 18 `missing-critical-verification`, quality findings **37** (18 missing-critical-verification, 18 critical-review-missing, 1 benchmark-unreviewed), benchmark 262/262 top1 & top3 unreviewed, static export PASS, structural blockers 0, review-gate findings 93.
- `benchmarkHelp` → 262 total / 262 top-1 / 262 top-3 / 30 of 30 critical (unreviewed).
- H08 unchanged: `reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json` 1039 controls / 997 hooked / 42 missing / 95.96% / 164 `?` triggers / RED; 0 helpId or hook changes.
- `node scripts/secret-scan.mjs` → see commit message tail / final report (current tree only).
- Screenshots: **none** — no browser was launched (L4 running; no lightweight existing screenshot tool required for this content/runtime slice). No live Chromium claim is made.

### Pre-existing / out-of-scope failures observed (not caused by this slice)

- `v10-r01-real-source-manifest.test.js` real-evidence case refuses a dirty tree while changes are uncommitted; R01 manifest evidence is stale after any source edit and R01 is out of this worker's ownership (lead / R01 refresh handles it).
- `v64-package.test.js` expects `pendingReviewArticles = 29` while the base source already reports `pendingCounts.articles = 30` (pre-existing drift, untouched).
- `v7-a1-06-rich-live-wiring.test.js` SW-586 CSS path assertion resolves a symlinked module to the main checkout path in this worktree (pre-existing environment artefact, untouched).

## 6. Honest limits

- **No human or independent review.** `reviewed:false`, `verifiedAt:null` on every article, `reviewQueue` still pending-independent-review, 18 critical pending, coverage RED, benchmark unreviewed. This slice does not claim review, qualification or release.
- **No new helpIds / hooks.** The slice stays inside the 101 existing metadata-only interactiveEntries helpIds (workspace.tree*, rich.response*, chat.steer*, queue.*). Adding a helpId would require regenerating the `HELP_CONTEXTUAL` embed in `v3-client.js` (explicitly out of scope).
- **No UI copy change.** `v3-client.js` is untouched: the Help Center UI does not yet send the new `screen`/`helpId`/`articleId`/`anchor` search parameters or call `/api/v1/help/context`; they are additive runtime/API capabilities covered by deterministic tests here. Wiring the UI is a follow-up (`v3-client.js` owner).
- **No version bump.** Identity/counts stay `1.4.6` / `2026-12-23` so the approved hash-only pin refresh is the only v7-test change; the content correction is recorded in `reviewNote` and this doc.
- **Search quality measured only by the existing 262-query unreviewed benchmark + 18 new EN/AR queries.** That is a fixture signal, not a usability study; real screen-reader/VoiceOver and live browser behaviour were not observed here.
- **Static-only scope check** for the queue/composer/themes/DnD wording was done against the current product source (`v3-client.js`, `workspaceTreeUi.js`, `experienceRoute.js`) by reading code; no live UI observation was performed in this slice.
