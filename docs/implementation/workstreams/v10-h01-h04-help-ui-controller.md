# V10 H01/H04/H05 — Pure headless Help Center and contextual-help UI controller

**Status:** **BUILT · FIXTURE_TESTED — pure controller only. NOT wired, NOT packaged UI, NOT H01/H04/H05 complete.**
**Branch:** `swarm/v10-h01-h04-help-ui-controller` · **Base:** `55de8e231a8c0f1dccb50f2d67d6f0e1211fefaa`
**Worktree:** `.worktrees/worker-307-help-ui-controller` · **Task:** SW-307 / H01 / H04 / H05 · **Tree:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Evidence label:** FIXTURE_TESTED — pure module + `node:test` fixtures only. No UI, browser, runtime, route, database, app.js, v3-client or help-source change was made or exercised.

## 1. Scope — three NEW files only

| File | Change |
|---|---|
| `packages/shall-product/src/helpUiController.js` | **NEW** — pure deterministic headless Help Center / contextual `?` state machine |
| `packages/shall-product/test/helpUiController.test.js` | **NEW** — 15 focused `node:test` tests |
| `docs/implementation/workstreams/v10-h01-h04-help-ui-controller.md` | **NEW** — this handoff |

**No existing file was modified.** No `index.js` re-export change, no `helpCenter.js` change, no `docs/help/**` change, no `app.js` / `v3-client.js` / route / runtime / settings-registry change. The parallel-active `worker-296-contextual-help` files were read only to learn its contract; they were not imported, changed or copied. The module has no DOM, no network, no clock, no randomness, no environment reads and no filesystem access.

Import until the Lead adds a re-export:

```js
import {
  createHelpUiController,
  createHelpSearchAdapter,
  resolveHelpUiLocale,
  helpUiDirection,
  buildHelpUiNavigation,
  HELP_UI_CAPABILITIES,
  HELP_UI_SNAPSHOT_KEYS,
} from '@shall/shall-product/src/helpUiController.js';
```

## 2. Governing text read

- `docs/implementation/V7_1_AUTHORITATIVE_CROSSWALK.md` **§16** — H01/H04/H05 rows (and H06/H08 context) read in full.
- `packages/shall-product/src/helpCenter.js` + `test/helpCenter.test.js` — read-only source for the index, search result, article, locale-fallback and deep-link shapes.
- Base `docs/help/shall-help.v1.json` (version 1.1.0, from the w300 merge at `55de8e2`) — 23 bilingual articles, 7 approved categories; tests load it as data and inject it.
- `worker-296-contextual-help` uncommitted `contextualHelp.js` + handoff — read-only contract reference: `answerContextualHelp({helpId, locale})`, `articleRef`, `deepLink`, `a11y`, `capabilities` (`readOnly`/`noAction`).

## 3. API surface

| Export | Purpose |
|---|---|
| `createHelpUiController(options)` | Build one controller; returns a frozen object of state-transition methods |
| `createHelpSearchAdapter(index)` | Optional injected adapter around `helpCenter.searchHelp`; any `{search(request)}` object or function with the same shape also works |
| `resolveHelpUiLocale(requested, options)` | Explicit locale negotiation: exact → base language → declared fallback; frozen result with fallback record |
| `helpUiDirection(locale)` | `rtl` for Arabic/Hebrew-family bases, else `ltr` |
| `buildHelpUiNavigation(index, locale)` | Approved source categories → localized grouped navigation |
| `HELP_UI_SCHEMA`, `HELP_UI_VERSION` | `shall.help.ui.state.v1`, `1` |
| `HELP_UI_CAPABILITIES` | Frozen read-only capability statement (`readOnly: true`, `noAction: true`, all action booleans false, `actionTaken: 'none'`, `sideEffects: 'none'`) |
| `HELP_UI_SNAPSHOT_KEYS` | `['conversation','draft','selection','scroll']` |
| `HELP_UI_DEFAULT_FILTERS`, `HELP_UI_MAX_SEARCH_LIMIT` | `{category: null, limit: 5}`, `50` |
| `HELP_UI_DEFAULT_OPEN_SHORTCUT` | `{key: 'F1', modifiers: []}` |
| `HelpUiError` | Typed error with `.code` and `.details` (malformed inputs fail closed before state changes) |

### Constructor options

```js
const controller = createHelpUiController({
  index,                       // or { source } → buildHelpIndex(source)
  searchAdapter,               // REQUIRED: function(request) or { search(request) }
  contextualResolver,          // optional: function({ helpId, locale }) → w296-style answer
  openShortcut: 'F1',          // default; string | { key, modifiers } | null (keyboard shortcut disabled)
  locale: 'en',                // optional initial requested locale
});
```

- **Search adapter** is the only search path; the controller never calls `searchHelp` itself. Request: frozen-shape `{ query, locale, category, limit }` (plain object). Response: `searchHelp`-shaped object (`results`, `total`, `locale`, `fallback`, `recovery`). Synchronous only: a Promise is rejected as an explicit `help/search-failed` error state, never awaited.
- **Contextual resolver** is the only contextual answer path. Called synchronously as `resolver({ helpId, locale: activeLocale })`. It may return a w296 `answerContextualHelp` result (`ok: true`), a well-formed miss (`ok: false`) or `null`. Throwing or async results become explicit error states, not exceptions at the caller.
- `index` must be a `buildHelpIndex` result. Invalid options throw `HelpUiError` with a stable code.

### Controller methods (all return the new frozen state; no-op calls return the same object)

| Method | Purpose |
|---|---|
| `getState()` | Current deeply frozen state |
| `openHelpCenter({ locale?, opener? }?)` | Open Help Center at the grouped home view; optional locale and focus-return opener |
| `close()` | Close; from contextual help restores the caller snapshot |
| `pressEscape()` | Close only if open (keyboard Escape equivalent) |
| `handleKey({ key, modifiers?, opener? })` | Escape closes when open; configured F1 (default) opens when closed |
| `setLocale(locale)` | Negotiate locale, rebuild navigation/shortcuts, reload article, rerun search/contextual answer; clears back stack |
| `search(query, {category?, limit?}?)` / `search({query, category?, limit?})` | Set the query, run the injected adapter, record query/filters/results/recovery in state |
| `setQuery(query)` | Alias of `search` |
| `setFilters({category?, limit?})` | Update filters; rerun the current query if non-empty |
| `clearSearch()` | Clear query/results locally without calling the adapter |
| `openArticle(ref, {anchor?}?)` | Open an article (id, slug, object or `<slug>#<anchor>`); unknown article/anchor becomes an error state |
| `openDeepLink(link)` | Open `<slug>#<anchor>` at the exact section |
| `back()` | Pop the internal back stack; contextual view with empty stack closes and restores the snapshot |
| `openContextual({helpId, snapshot, opener?, locale?})` | Open contextual `?` from a control helpId; preserves the caller snapshot |
| `openContextualArticle()` | Follow the contextual answer's `articleRef` to the exact article section |
| `getShortcuts()` | Current shortcut descriptors (same array as `state.shortcuts`) |

## 4. State shape

Every state is deeply frozen and has `schema`, `version`, `revision` (increments per committed transition, 0 initially), `status` (`closed`|`open`), `open` boolean, `mode` (`null`|`help-center`|`contextual`), `view` (`null`|`home`|`search`|`article`|`error`|`contextual`), and fixed `capabilities: HELP_UI_CAPABILITIES`.

| Field | Meaning |
|---|---|
| `locale` | `{requested, active, direction, fallback:{used, requestedLocale, resultLocale, reason, chain}}`; aliases `requestedLocale`/`locale` mirror the same values. Reasons: `base-language`, `unsupported-locale` |
| `navigation` | `{title, locale, direction, articleCount, groups:[{id,label,articleCount,translationFallbackUsed,articles:[{articleId,slug,title,locale,criticalSafety}]}]}` — approved source categories in source order; localized titles use helpCenter's explicit translation fallback |
| `active` | `null` or the article pointer `{articleId, slug, title, anchor, heading, deepLink, category, categoryLabel, locale, direction, requestedLocale, translationFallback, criticalSafety}` — `deepLink` is the exact `slug#anchor` |
| `article` | Full resolved article record (body, headings, anchors, aliases, errorCodes, screens, actions, version, sourceStatus, `direction`) |
| `scrollTarget` | `null` or `{articleId, slug, anchor, heading, elementId:'help-section-<slug>-<anchor>', selector:'#<slug>#<anchor>'}` |
| `search` | `{status:'idle'|'results'|'empty'|'error', query, filters:{category, limit}, total, locale, requestedLocale, fallback, results, recovery:{suggestions, relatedTopics}, error, normalizedQuery}` — results are the adapter's frozen search-result records (rank, deepLink, section, snippet, breadcrumbs, …) |
| `contextual` | `null` or contextual record: `helpId`, `available`, `snapshot`, `opener`, `locale`, `requestedLocale`, `direction`, `capabilities`, `actionTaken:'none'`, `sideEffects:'none'`, `readFull`, plus the resolver's non-capability answer fields (`title`, `plainAnswer`, `sections`, `examples`, `a11y`, `articleRef`, `articleAnchor`, `deepLink`, `tier`, `kind`, `topic`, `presentation`, …) |
| `restored` | `null` or after closing contextual help: `{snapshot, helpId, opener, reason}` — the passed snapshot value-equal to the caller's original |
| `backStack` | Summaries of where `back()` goes, e.g. `{kind:'home'}`, `{kind:'search',query,category,limit}`, `{kind:'article',articleId,anchor,title}`, `{kind:'contextual',helpId,title}`, `{kind:'error',code}`; internal entries hold the exact view state |
| `canGoBack` | Boolean equivalent of `backStack.length > 0` |
| `focus` | `null` or `{shouldFocus, reason, targetId, target, ...}` — see §6 |
| `announcement` | `null` or `{politeness:'polite'|'assertive', role:'status'|'alert', atomic:true, text, locale}` — the aria-live payload |
| `error` | `null` or `{code, message, recoverable, recovery:{suggestions, relatedTopics}, …}`; codes: `help/article-not-found`, `help/anchor-not-found`, `help/search-failed`, `help/contextual-not-mapped`, `help/contextual-failed`, `help/contextual-resolver-required` |
| `shortcuts` | Frozen descriptors: `help.open.keyboard` (configured key, default F1, `configurable:true`), `help.open.palette` (`trigger:'command-palette'`, `paletteCommand:'help'`, keywords), `help.close.escape` (`Escape`) |
| `bidi` | `{direction, textDirection:'auto', identifierDirection:'ltr', identifierIsolation:'isolate'}` — put `dir="auto"` on user/article text, isolate Latin ids/error codes in RTL UI |
| `opener` | Help Center opener metadata while open (used for focus return) |

Error entries are data; malformed calls throw `HelpUiError` before any state change. `readFull` is `{available, articleId, slug, anchor, deepLink, title, locale, translationFallback}` and is built only from the injected source (no fabricated article ids).

## 5. Transition semantics

- **Open / close / Escape.** `openHelpCenter()` sets status open, mode `help-center`, view `home`, announces politely and focuses `help-center-title`. Any open Help Center view other than `home` is pushed so `back()` returns to it. `close()` / `pressEscape()` set status closed, mode/view null, clear transient article/search/contextual/error and stack, and set focus-return metadata. `close()` is idempotent; Escape while closed is a no-op.
- **Search.** `search(query)` transitions to view `search`; when it was not already search it pushes the previous view. Query `''` returns to `idle` without an adapter call. Results are clipped to `filters.limit` (1..50) while `total` is the adapter total. A zero result is a recovery state (`status:'empty'`, suggestions/related topics, no `error`); adapter throw, malformed response or async response becomes `status:'error'` + `state.error.code = 'help/search-failed'` with local related topics and an assertive alert. A later successful search clears it. If an empty adapter recovery omits related topics, local related topics from the same category fill in.
- **Deep links / article.** `openDeepLink('queue-actions#send-now')` (or `openArticle('queue-actions', {anchor:'send-now'})`) opens that exact section, sets `active`, `article` and `scrollTarget`, and announces politely. A missing article → `help/article-not-found`; an anchor missing from an existing article → `help/anchor-not-found` with `availableAnchors`; both are view `error`, assertive alert and include related topics. A link without an anchor selects the article's first section deterministically. Valid navigation clears `error`.
- **Back stack.** Navigation pushes the previous view (captured exact state) before replacing it; search-result, article, contextual and error views are all restorable. `back()` restores the exact saved search state without re-querying. Back at the root is a no-op; back from contextual with an empty stack is the same as closing (restores the snapshot, `reason:'back'`). `setLocale` clears the stack so no old-language view can be restored.
- **Locale.** `resolveHelpUiLocale` negotiates exact → base language → declared fallback and records `fallback.used/reason/chain` explicitly. `setLocale('ar-EG')` becomes active `ar` (`reason:'base-language'`); unsupported `fr-FR` becomes `en` (`reason:'unsupported-locale'`). Navigation labels/article titles use `getHelpArticle`, whose `translationFallback` is kept on `active` (reason `missing-translation`, requested/result locales). Search carries the adapter's `fallback` record; `search.requestedLocale` is the UI request. UI direction is `rtl` for Arabic; `bidi.identifierDirection` stays `ltr` with isolation so mixed ids/deep links remain exact.
- **Contextual `?`.** `openContextual({helpId, snapshot, opener?, locale?})` calls only the injected resolver. `snapshot` must be a plain object containing only keys from `{conversation,draft,selection,scroll}` (all four are the documented contract; a subset is preserved as given). The controller stores an independent clone, deep-frozen; the caller's object is never frozen or modified. On `close()` / `pressEscape()` (or root `back()`) the state is closed and `state.restored = {snapshot, helpId, opener, reason}`; the snapshot is value-equal (`assert.deepEqual`) to the caller's snapshot but not the same reference (`assert.notStrictEqual`), so it can be placed directly back into the UI. `state.contextual.readFull` points at the answer's `articleRef`; `openContextualArticle()` pushes the contextual view and opens that anchor. Back returns to the contextual answer; snapshot still intact. An answer may carry `capabilities`/`actionTaken`/`sideEffects`, but the controller always replaces them with its own read-only `HELP_UI_CAPABILITIES`, `actionTaken:'none'`, `sideEffects:'none'`.
- **Keyboard / shortcuts.** `state.shortcuts` is always present (even closed) and contains the configurable keyboard descriptor (default `F1`), the command-palette descriptor and the Escape descriptor. `handleKey({key:'F1'})` opens Help Center when closed; `handleKey({key:'Escape'})` closes when open; modified keys must match the configured modifier list. `openShortcut` can be changed at construction, or `null` to omit the keyboard descriptor (palette still remains). A key event may carry `opener` for focus return.
- **Validation.** Wrong `helpId`, snapshot shape, getter/snapshot function, ref, anchor, query, category, limit, locale, option key or key event throws `HelpUiError` with a stable code and leaves the committed state untouched.

## 6. Accessibility metadata (headless)

- **Focus.** `state.focus` is `{shouldFocus, reason, targetId, target, ...}`. Reasons: `opened`, `contextual-opened`, `article-opened`, `search`, `error`, `back`, `escape`, `closed`. Help Center opens focus on `help-center-title`; an article/deep link focuses `help-section-<slug>-<anchor>`; a contextual answer uses the resolver's `a11y.keyboard.focusOnOpen` / `a11y.panel.focusOnOpen` (fallback `help-title-<helpId>`, matching w296's ids); close sets focus to the supplied opener's `elementId`, or the contextual default `help-trigger-<helpId>` when no opener was given, with `reason`, `returned:true` and `target`. `shouldFocus` is a host instruction; this module never moves DOM focus.
- **ARIA live.** Every meaningful transition writes `state.announcement` with `politeness` (`polite` normally; `assertive` for errors/misses), `role` (`status` / `alert`), `atomic:true`, localized `text` and `locale`. Empty search announces recovery politely; missing article/anchor/search failure/contextual miss/failure announce alerts. Search updates focus metadata to `help-search-input`.
- **RTL / mixed ids.** `state.locale.direction` and `state.bidi` give UI direction; article `active.direction` follows its content locale (can be `ltr` on Arabic UI after a missing-translation fallback). `bidi.identifierDirection='ltr'`, `identifierIsolation='isolate'`, `textDirection='auto'` — render ids/deep links isolated LTR, text with `dir="auto"`. Arabic nav, search, article and fallbacks are covered by tests.
- No hover-only interaction exists in this pure API; actual zoom/reduced-motion/light-dark/touch controls and a browser accessibility audit are future UI/packaging work and are **not** claimed here.

## 7. Verification evidence (2026-12-23, Asia/Dubai, Node v24.15.0)

```bash
node --test packages/shall-product/test/helpUiController.test.js
# tests 15, pass 15, fail 0

npm test --workspace @shall/shall-product
# tests 949, pass 949, fail 0

npm test
# exit 0; summed workspace summaries: tests 2928, pass 2881, fail 0, skipped 47

npm run secret-scan
# secret scan passed: 1454 tracked text files, 0 findings (current tree only)
```

Note: the full test suite rewrote the pre-existing tracked evidence report `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamps/digests). It was restored with `git restore --` after the run; the final diff contains only the three new scoped files.

**Cross-check with w296 (read-only, not a committed dependency):** I loaded the uncommitted `worker-296-contextual-help` default registry and called `answerContextualHelp({helpId:'queue.send-now'})`: the short answer opens in the controller and the snapshot restores, but the answer's `articleRef` is `queue-and-execution#send-now` while the base help source article is `queue-actions#send-now`. Enumerating w296's 45 entries / 28 distinct articleRefs: **0/28 resolve to an article in the base `docs/help/shall-help.v1.json`** (28 missing article ids, 0 anchor-only misses). The controller therefore returns `contextual.readFull.available=false` and `openContextualArticle()` leads to the explicit `help/article-not-found` error state. H04's "exact article section" wiring needs the w296 `articleRef`s mapped/aligned to the approved help source first. This is not a defect in the controller's honest failure behavior; w296 files were not changed.

## 8. Limits — not claimed

- **Pure controller only; not wired.** No DOM renderer, no app/runtime/v3-client integration, no `index.js` re-export; no focus is actually moved, no pixel/DOM/ARIA tree exists and no browser audit or screenshots were taken.
- **Not H01/H04/H05 complete.** No packaged/offline proof, no UI a11y matrix, no help coverage gate change, no H07 search benchmark change (helpCenter's separate provisional benchmark is not claimed as reviewed or packaged), no independent review, no Go/LIMITED verdict, no Kiorly access. Evidence is FIXTURE_TESTED only.
- **Contextual article refs:** as measured above, the current w296 registry refs do not match the merged source; the controller exposes this honestly (`readFull.available=false`) but does not invent an article mapping. Only the Lead/a dedicated lane should reconcile it.
- **Sync-only seam.** Search adapter and contextual resolver are synchronous by contract; async adapters become an error state. `setLocale` intentionally clears history. `clearSearch` is local only. There is no persistence, no network search, no private workspace content, and no clock/randomness.
- Search snippets/highlights are the injected adapter's data; the controller does not re-rank, fetch, or perform external search.
- The 2928/2881/47 full-suite totals are the summed per-workspace Node test summaries from the run above; 47 skips are pre-existing workspace skips, not waived failures.

## 9. Next steps for the Lead / integrator

1. Review and merge this branch only after the Lead's normal integration checks (single integrator; this worker does not merge/push).
2. Add a re-export from `packages/shall-product/src/index.js` if desired (not touched here) and import the controller in the host shell.
3. Instantiate with `buildHelpIndex(docs/help/shall-help.v1.json)`, `createHelpSearchAdapter(index)` (or an equivalent injected adapter) and a contextual resolver; drive rendering from `getState()`, apply `focus` + `announcement`, and call `handleKey` from the host keyboard layer. Restore `state.restored.snapshot` into the host after close.
4. Reconcile w296 `articleRef`s (0/28 currently resolve to the merged source article ids) or supply an approved mapping before claiming contextual deep links.
5. Follow-up live UI lanes: render nav/palette/mobile nav, verify focus/DOM/aria-live in a browser, measure keyboard/touch/RTL/zoom/reduced-motion, then H08 coverage and packaged offline evidence.
