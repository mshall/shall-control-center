# V10 UX-HELP-AUDIT — independent audit + w675 top-up re-audit of w667 (UX-HELP-SEARCH)

**Status:** PASS — first-audit F1–F6 (all LOW) **FIXED in c4f8a668 and independently retested** · **NOT REVIEWED — Help stays RED**
**Task:** UX-HELP-AUDIT · **Worker:** w675-ux-help-audit
**Audited:** initial w667 `776749efc0ca89f9eef96eab19bc0f10a46c9410`; w675 top-up `c4f8a66868444c07acef2f3b897fa0b0b2e0d938` (parent `776749ef`); base `11f90ecbcee6b10e9b398b0608d044b86f965766`
**Branch / worktree:** `swarm/ux-help-audit` · `.worktrees/worker-675-ux-help-audit`
**As of:** 2026-12-24 (Asia/Dubai)

> **Verdict:** the w667 content correction, the additive read-only `helpRuntime` scope/context API and the w667 top-up are backed by the shipped code and behave as the updated handoff describes. All six LOW findings from the first audit (of `776749ef`) are fixed in `c4f8a668`: F1 limit enforcement with truthful pagination, F2 fail-closed scope validation, F3 conditional/explicit fallback contract, F4–F6 EN+AR copy precision. The audit was re-run green against the fixed code. Help is still RED and unreviewed: `reviewed:false`, 18 critical pending, 0/18 independently verified, H08 1039 controls / 997 hooked / 42 missing / 95.96% / 164 `?` triggers unchanged. No qualification, review, release-readiness or live-UI claim is made.

**Audit files (this worker only; first pass `db425e84`, then re-audit commit on top with parent `db425e84`):**

| File | Purpose |
| --- | --- |
| `apps/local-runtime/test/v10-ux-help-search-independent-audit.test.js` | 11 independent, keychain-free tests: identity/honesty, source-anchored copy checks, scoped-search AND/unknown/order/mutation, 202-case context localization, in-process HTTP, bundle digest, and the inverted `AUDIT-FIXED F1/F2/F3` checks for limit, fail-closed scope and conditional fallback. |
| `docs/implementation/workstreams/v10-ux-help-search-independent-audit.md` | This report (first-pass findings + fixed-status re-audit). |

The re-audit commit changes **only these two independent audit files**. It has parent `db425e84` (first audit) and does not commit any product code: the fixed runtime/copy (`c4f8a668`) remains on `swarm/ux-help-search` / the Lead's `local-first/2026-12-24-steer` integration. For the reruns below, `git diff 776749ef c4f8a668` was applied temporarily to this worktree (then reverted) so the same tree content as the integration branch was tested. No product edit was committed or left in this branch. No push; no network, browser, server process or Keychain.

## 1. Verification commands and results (re-audit against c4f8a668)

```
# from apps/local-runtime (keychain-free, focused only)
node --test test/v10-ux-help-search-independent-audit.test.js  -> 11 tests · 11 pass · 0 fail (≈22.7 s)
node --test test/v10-ux-help-search.test.js                     -> 13 tests · 13 pass · 0 fail
node --test test/v10-help*.test.js test/v10-h0*.test.js \
  test/v10-ux-help-search.test.js test/v10-ux-help-search-independent-audit.test.js
                                                               -> 173 tests · 162 pass · 0 fail · 11 opt-in skip
node --test test/v7-help*.test.js                              -> 30 tests · 28 pass · 0 fail · 2 opt-in skip

# pure help packages (repo root)
node --test packages/shall-product/test/{helpCenter,helpBundle,helpQuality,helpStaticRenderer,helpUiController,contextualHelp,contextualHelp.helpSource}.test.js
                                                               -> 114 tests · 114 pass · 0 fail
```

**No screenshots and no live UI observation.** The runtime tests use in-process Hono requests only (no listener, no port). All checks are static-source reads + pure/runtime tests.

## 2. Honesty + identity (independently re-derived on the w675 top-up)

| Fact | Audited value (c4f8a668) | Evidence in the audit test |
| --- | --- | --- |
| Help source bytes / raw sha256 | 622186 / `b424d19daec06aeba08fe58a70e5f59c6b29616c6deee3d656d3f21231f1edba` | AUDIT-01 |
| Help semantic hash / bundle exportDigest | `69918ba7…a0ea` / `4a939a0a…96a8` | AUDIT-01 / AUDIT-08 |
| Version / updatedAt | 1.4.6 / 2026-12-23 (unchanged, no review) | AUDIT-01 |
| Counts | 30 articles / 18 critical / 160+160 sections / 60 examples / 101 helpIds / 72 codes / 20 flags / 262 queries | AUDIT-01 |
| `reviewed`, reviewQueue, verifiedAt | false, pending-independent-review (30/18), 0 non-null | AUDIT-01 |
| Benchmark | 262 total, top1 262, top3 262, reviewed:false | AUDIT-01 |
| Coverage | FAIL, 18 `missing-critical-verification`, 0 structural blockers | AUDIT-01 |
| `auditHelpQuality` | 37 findings (18+18+1), unchanged | AUDIT-01 |
| Sanitizer hits (`detectUnsafeHelpPatterns`) | 0 in body + examples | AUDIT-01 |
| H08 evidence json | sha256 `5b275cfa…a48c`, 1039/997/42/95.96%/164 RED | AUDIT-01 |
| Runtime status | reviewed:false, coverageStatus:red, pendingReview:18, releaseReady:false, review.qualifies:false, criticalVerified:0 | AUDIT-02 |
| packaging | `packaged:false` / `offlinePackaged:false` in this checkout | AUDIT-02 |

First-pass identity at the audited `776749ef` commit was 620128 bytes / `46f7da63…` / semantic `350d966b…`; the w675 top-up re-pinned those live values to `622186` / `b424d19d…` / `69918ba7…` (and the bundle digest to `4a939a0a…`). The structural digests captured from base are **unchanged by both commits**: `interactiveEntries` `8a15f608…b68c`, `reviewQueue` `515ac4bb…45b8`, `benchmark` `ff3ce450…a01`, `errorCodes` `4cfade18…18b1`, `flags` `c621e0aa…aa9c`, `localeDirections` `611c289a…8ced`. Counts, IDs, review state and helpIds did not move.

**Pin refresh + evidence untouched:** `git diff --name-only 11f90ecb...c4f8a668 -- reports/evidence` is empty; the w667 top-up only refreshed live source/bundle pins (plus moved Arabic search scores) and kept historical evidence assertions. The sealed H08 validation evidence still pins historical `helpSourceSha256 = cda7202d…44d2` (verified in AUDIT-02), `v7-help-new-ui-dedicated-content` still has source 607089 bytes / `cda7202d…` / semantic `dd7342f6…`, and `v7-help-pwr-v146` still has source `cda7202d…` / 607089 / semantic `dd7342f6…`. No review, H08 or pass/fail assertion was weakened.

## 3. Content accuracy — claims traced to the shipped source

| Help claim (EN + AR) | Source that backs it |
| --- | --- |
| workspace-tree pointer DnD: 6 px threshold, 600 ms hover preview, before/inside/after, expectedRevision, optimistic + rollback, 409 reload; touch stays 500 ms long-press; smart-view flat lists don't drag | `v3-client.js` `WORKSPACE_TREE_DRAG_THRESHOLD = 6` (1117), `WORKSPACE_TREE_HOVER_EXPAND_MS = 600` (1118), `workspaceTreeCommitMove` (2050), `workspaceTreeCall` conflict reload (1355), pointer handler (2372), touch/long-press (2393-2405); `workspaceTreeUi.js` `dragEnabled` (415), `planTreeDrop` reasons (511-583) |
| **F4 fixed:** refused drops (descendant, archived, duplicate sibling, invalid parent kind, cross-workspace repo, repo outside project) get a red outline + polite live-region reason; self/missing-target drops are ignored silently, no outline, no announcement | new EN+AR copy in `workspace-tree` accessibility; `v3-client.js` 2128 (self/missing skip invalid outline), 2251 (self/missing skip announce), 2411 (workspace rows not drag sources); `workspaceTreeUi.js` 256 (`!isRoot`) |
| pin chips reorder device-locally; explicit × Unpin; server pin flag still decides pinned | `WORKSPACE_TREE_PIN_ORDER_KEY = 'shall.v3.workspaceTree.pinOrder'` (1116), pin order load/store (1956-1978), `.wt-pin-unpin` button (UI 376), pin drag (2290-2352) |
| Arabic + dir=rtl with shell language, no reload; dir=auto labels; ≤980 px drawer | `applyLocale` sets `documentElement.dir` (1095) and re-renders the tree (1105); all 134 `wt*` keys used by the pane exist in `UI_TEXT_AR` (186 wt keys, 0 missing); logical CSS in `v3-style.css` |
| themes System / Warm light / Refined dark / Midnight / High contrast, custom primary+secondary, 75–150% text size, device-local | settings Appearance card (15728), `THEME_PREFERENCES` (753), `SETTINGS_FONT_SCALE_MIN/MAX = 75/150` (782-784), `CUSTOM_THEME_KEY = 'shall.v3.customTheme'` (842), settingsRegistry localStorage sources |
| composer shared by Chat/Code/Game Studio, compact → ≈210 px, draft per experience/project/conversation, restored on switch/reload | `autosize()` `Math.min(210, Math.max(27, scrollHeight))` (751-752), `draftKey` with `shall.v3.draft.${project}.${conversation}.${tab}` (725), `restoreDraft(next.experience)` (3434), restore at boot (33204) |
| inline queue tray above composer; **F6 fixed:** toggle shows `"N running · M queued"` where M includes waiting (+ separate waiting when >0), expands the tray's own rows (position, status, title, model, preview, details, actions); the separate Queue view lists the same items as cards without the tray actions; queued/waiting actions; running disables mutation and has no Steer | `queueTrayHtml` (5003) `aria-expanded`; `ensureQueueUi` inserts before `.composer` (4833-4846); `queueRowHtml` (4971) `canMutate = row.status !== 'running'`, `canSteer = ['queued','waiting']`; `queueCountsText` 4688-4694; `renderQueueView` 3885-3892 (cards, no row actions) |
| Chat / Code / Game Studio are one route; switch keeps workspace+project; restores retained view/conversation/folder, validated; shared composer/queue and shared panels; active tab derived from route | `EXPERIENCES = ['chat','code','game']` (experienceRoute 16), `switchExperience` keeps `state.route.workspaceId`/`projectId` and calls `repairRetainedCandidate` (810-835) |
| rich responses follow shell theme + 75–150% text size; 680 px labelled-card stacking; **F5 fixed:** rich containers choose direction from their own text (`detectDirection` first strong character; `dir=auto` for paragraphs/blockquotes/callouts; columns per label), not the shell language switch | `rich.css` `@media (max-width: 680px)` (616) + `content: attr(data-label)` (663) + `var(--surface/--text/--accent)`; `v3-client.js` 4222 `dir="auto"` container; `packages/shall-render/src/render.js` 188 `detectDirection(text)`; `text.js` first-strong rule |

Stale claims remain absent EN+AR (including the old F4–F6 sentences). Flow counts, helpIds and the offline (no external URL) source are unchanged.

## 4. `helpRuntime` — independent checks after the w675 top-up

**Scoped search (`search` + `GET /api/v1/help/search?screen=&helpId=&articleId=&anchor=`)**
- 14 valid scope cases × 8 queries × 2 locales: `scope.articleIds` equals an independent re-derivation from the source in source order, `scope.articleCount` matches, `scope.invalid:false`, `scope.invalidKeys:[]`; the scoped results equal the returned-locale unscoped list restricted to that scope with the **same order, scores, snippets and section** (only `rank` is renumbered).
- **F2 fixed (fail-closed):** supplied `screen`/`helpId`/`articleId`/`anchor` values that are whitespace-only, empty, arrays, objects, numbers, booleans or null are invalid in BOTH `search` and `context`: `total:0`, `results:[]`, `scope.invalid:true`, `scope.invalidKeys:[key]`, `articleIds:[]`; context `scopeInvalid:true`/`invalidScopeKeys:[key]`. A mixed valid+invalid request fails closed. Only an absent key (`undefined`) stays an unscoped search; context still returns 0. A valid-but-unknown string is 0 with `invalid:false`, `invalidKeys:[]`. HTTP `?screen=` returns 200 total 0 with `scope.invalid:true`.
- AND: every pair intersects; disjoint pairs (e.g. screen `workspaces` + helpId `rich.response.tables`) return 0; unknown + valid also 0.
- No scope ⇒ no `scope` key and deep-equal to pure `searchHelp`. Trimming + 200-char cap preserved (`maxScopeChars` = 200); over-long/path-like scopes match nothing.
- **F3 fixed (contract + regression):** the handoff now states the pure-helpCenter locale fallback is **conditional and explicit** — requested-locale scoped hits first; only at zero scoped hits AND `localeFallback !== false` does it try the fallback locale with the SAME scope; `fallback.{used,requestedLocale,resultLocale,reason}` reports it; `localeFallback:false` disables it. Retested: ar `الطابور` + helpId `queue.edit` → `ar`, used:false; ar `steer` + helpId `queue.edit` → `en` `queue-actions`, used:true, reason `no-results`, still inside `scope.articleIds`; `localeFallback:false` → total 0, used:false, locale `ar`; `fr` → `en`, reason `unsupported-locale`. Within the returned (en) locale the scoped list equals the unscoped list restricted to the scope.
- Cached source/index untouched: `source` JSON identical before/after, `index.docs`/`index.vocab` reference-identical, docs snapshot identical; mutating returned `scope.articleIds`/`results` cannot change the next call.
- HTTP: in-process GET 200, `cache-control: no-store`, read-only metadata; POST/PUT 404; the route index now advertises `context?...locale=&limit=`; the central `/api/v1/help` prefix gate is unchanged (`app.js` 2195-2204, GET/HEAD + instance owner only).

**Context lookup (`context` + `GET /api/v1/help/context?helpId=&articleId=&screen=&anchor=&locale=&limit=`)**
- All 101 interactiveEntries × EN + AR resolve uniquely (`total:1`, `limit:50`, `returned:1`, `truncated:false`) to the exact **localized** `accessibleName` title, localized `articleTitle`, section `{id, heading, text}` from the requested locale's body, and locale-independent `deepLink = slug#anchor`. All 101 deep links match `^[a-z0-9-]+#[a-z0-9-]+$`, with no HTML/`javascript:`/`data:`.
- **F1 fixed (limit):** `context` accepts `limit` (default & max = `HELP_RUNTIME_LIMITS.maxContextMatches` 50, clamped 1..50; non-numeric → default). It returns `limit`, `total` (full match count), `returned` (page length), `truncated`. Real corpus `screen:'settings'`: total 33, returned 33, truncated false; `limit:5` → total 33, returned 5, truncated true, matches = first 5; `limit:999` → limit 50, returned 33; `limit:0` → limit 1, returned 1, truncated true; `limit:'not-a-number'` → limit 50. With an isolated temp source adding 60 entries (65 matches) default returns `total:65, limit:50, returned:50, truncated:true, matches.length:50`; `limit:7` returns 7. `articles` stays scope-level (not paged). HTTP forwards `limit` (`?screen=settings&limit=2` → total 33, returned 2, limit 2, truncated true).
- Returned objects have only the documented entry fields; `readOnly:true`, `noAction:true`, `writes:false`, `network:false`. Repeated calls are deep-equal.
- Facet union check: for all 30 `articleId`s, 27 `screen`s and 43 anchors, matches equal the source `interactiveEntries` filtered exactly; AND pairs intersect; unknown + empty `{}` => 0 matches (never widens); `scopeInvalid:false`, `invalidScopeKeys:[]` on valid lookups.
- Locale: omitted => `en` / fallback.used:false; `fr` => explicit `unsupported-locale` fallback to `en` with `requestedLocale:'fr'`, `resultLocale:'en'`, English title. Trimming works; a 300-char scope echo is capped at 200 and matches 0.
- No mutation: source JSON identical after ~300 context calls; mutating returned `section`/`title`/`articles[0].screens`/`anchors` does not leak into later calls.
- HTTP: GET matches `{...runtime.context(...), meta}` exactly; empty/unknown/conflict => 200 total 0; GET-only; JSON.

**Bundle/build parity:** `buildHelpBundle(HELP)` digest == manifest.exportDigest == runtime status/generatedBundleHash `4a939a0a4c8604055ff821bd8dfbf7580bb385e6b90bb6783324fc2a8f6a96a8`; sourceHash == `69918ba7…a0ea`; contentStats 30/30 articles, 72 codes, 20 flags; validation ok/failures 0; review/coverage still RED. The existing temp build + static rebuild test re-ran green in the focused suite.

## 5. First-audit findings — all FIXED in c4f8a668 (re-audit verified)

| ID | Original severity | Finding (first audit of `776749ef`) | Fix + re-audit evidence |
| --- | --- | --- | --- |
| F1 | LOW | `HELP_RUNTIME_LIMITS.maxContextMatches: 50` advertised but `context()` never enforced it (synthetic 65 matches returned). | **FIXED.** `limit` 1..50 with default/max 50; truthful `total`/`returned`/`truncated`/`limit`; HTTP forwards `limit`. `AUDIT-FIXED F1` + AUDIT-07. |
| F2 | LOW | Whitespace-only scope was treated as absent by search (unscoped 26 theme hits) while context returned 0; array/non-string scope widened too. | **FIXED.** `readScopeInput()` fails closed for blank/non-string/array/null/object values in search + context (`scope.invalid`, `invalidKeys`, `scopeInvalid`, `invalidScopeKeys`), returns 0; absent `undefined` only is unscoped. `AUDIT-FIXED F2` + AUDIT-07. |
| F3 | LOW | Scoped search can trigger locale fallback the unscoped search would not; "scoped = unscoped restricted" claim was unconditional. | **FIXED (contract/docs + regression).** Handoff §3 now states conditional, explicit same-scope fallback with `fallback.*`; UX-13 + `AUDIT-FIXED F3` assert requested-locale hits first, opt-out, unsupported-locale and same-scope fallback. |
| F4 | LOW | workspace-tree a11y copy said invalid targets including "yourself" get a red outline + live-region reason; code skips both for self; "workspace itself" not a reachable drag. | **FIXED (EN+AR copy).** Copy now lists announced refusals and says self/missing-target drops are ignored silently, no outline/announcement; old wording absent. AUDIT-03 (+ source lines 2128/2251/2411). |
| F5 | LOW | rich-responses copy said "RTL comes from the shell language switch". | **FIXED (EN+AR copy).** Now says `detectDirection` first strong character / `dir=auto` per paragraph, columns per label, rather than the shell switch; old sentence absent. AUDIT-04. |
| F6 | LOW | Queue copy was imprecise: displayed "queued" includes waiting; "same rows as the Queue view … position" overstated parity (Queue view cards lack position/actions). | **FIXED (EN+AR copy).** Copy now states `"N running · M queued"` where M includes waiting + separate waiting when >0, tray rows vs Queue-view cards and that the view does not carry tray actions; old strings absent. AUDIT-04 (+ queueCountsText / renderQueueView code anchors). |

No finding changes the honesty state or the review qualification: Help remains RED/unreviewed either way.

## 6. Notes, limits, follow-ups

- **No screenshots, no live browser / screen reader / axe run.** All claims are static-source reads + pure/runtime/in-process-HTTP tests. No live UI or qualification claim is made.
- **R01 is stale after the Help source edits** — `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` still reflects the pre-w667 source (out of this worker's ownership; neither w667 commit touched it). First-pass run: `node --test test/v10-r01-real-source-manifest.test.js` → 6 tests · 5 pass · 1 fail, "real evidence source must match the current checkout" (line 491). Pending Lead refresh; not touched here.
- Not edited by this worker: `v3-client.js`, `v3-style.css`, workspace/rich/queue modules, helpCenter/helpBundle, app.js, package.json/workflows/lockfiles, `reports/evidence/*`, ledger/CP/R01, product code. The w667 slice adds no helpId/hook/errorCode/flag.
- No remaining LOW findings after the top-up. The only residual note is that R01 evidence is stale pending Lead refresh and that Help remains unreviewed/RED by design; no release claim is made.

## 7. Audit test coverage (11 tests)

`AUDIT-01` identity/digests/honesty/sanitizer/H08 · `AUDIT-02` runtime status + historical evidence pins · `AUDIT-03` workspace-tree source-anchored copy + F4 copy + Arabic dictionary coverage · `AUDIT-04` composer/queue/one-route experiences/rich css + F5/F6 copy · `AUDIT-05` scoped search order/scores/AND/unknown/no-mutation · `AUDIT-06` 202-case localized context + facets + fallback + default limit fields + sanitized deepLinks + no mutation · `AUDIT-07` in-process HTTP GET-only + limit forwarding + empty-scope fail-closed · `AUDIT-08` fresh bundle digest parity · `AUDIT-FIXED F1/F2/F3` fixed-behaviour assertions for limit, fail-closed scope and conditional fallback.

## 8. Final run log (Node v24.15.0, after the last audit edit)

- `node --test test/v10-ux-help-search-independent-audit.test.js` → **11 tests · 11 pass · 0 fail · 0 skip** (≈22.7 s).
- `node --test test/v10-ux-help-search.test.js` → 13 tests · 13 pass · 0 fail.
- `node --test test/v10-help*.test.js test/v10-h0*.test.js test/v10-ux-help-search.test.js test/v10-ux-help-search-independent-audit.test.js` → 173 tests · 162 pass · 0 fail · 11 opt-in skip.
- `node --test test/v7-help*.test.js` → 30 tests · 28 pass · 0 fail · 2 opt-in skip.
- `node --test packages/shall-product/test/{helpCenter,helpBundle,helpQuality,helpStaticRenderer,helpUiController,contextualHelp,contextualHelp.helpSource}.test.js` → 114 tests · 114 pass · 0 fail.
- `node scripts/secret-scan.mjs` → `secret scan passed: 2367 tracked text files, 0 findings (current tree only)`; `git diff --check` / `git diff --cached --check` → clean for the audit-only commit.
- Re-audit commit: subject `audit(help): w675 re-audit — F1-F6 fixed in c4f8a668 (PASS)`, parent `db425e84`; it changes ONLY the two independent audit files. (First-pass commit: `db425e84`, parent `776749ef`.)
- Verified on `776749ef + c4f8a668` (fix diff applied temporarily in this worktree for the runs, then reverted): audit test 11/11; combined focused suite 162 pass; R01 not touched.
- Final `git status --short` clean after commit; `git diff --name-only db425e84...HEAD` shows only the two audit files.

**Verdict: PASS — F1..F6 fixed in c4f8a668 and verified; Help RED/unreviewed unchanged; R01 stale pending Lead refresh; no screenshots/live UI.**
