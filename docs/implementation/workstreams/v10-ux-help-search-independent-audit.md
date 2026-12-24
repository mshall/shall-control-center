# V10 UX-HELP-AUDIT — independent audit of w667 (UX-HELP-SEARCH)

**Status:** PASS_WITH_FINDINGS · LOW only · **NOT REVIEWED — Help stays RED**
**Task:** UX-HELP-AUDIT · **Worker:** w675-ux-help-audit
**Audited:** `776749efc0ca89f9eef96eab19bc0f10a46c9410` (w667) vs base `11f90ecbcee6b10e9b398b0608d044b86f965766`
**Branch / worktree:** `swarm/ux-help-audit` · `.worktrees/worker-675-ux-help-audit`
**As of:** 2026-12-24 (Asia/Dubai)

> **Verdict:** the w667 content correction and the additive read-only `helpRuntime` scope/context API are backed by the shipped code and behave as the new handoff describes, except for the six LOW findings below. Help is still RED and unreviewed: `reviewed:false`, 18 critical pending, 0/18 independently verified, H08 1039 controls / 997 hooked / 42 missing / 95.96% / 164 `?` triggers unchanged. No qualification, review, release-readiness or live-UI claim is made.

**New files added by this audit only:**

| File | Purpose |
| --- | --- |
| `apps/local-runtime/test/v10-ux-help-search-independent-audit.test.js` | 11 independent, keychain-free tests: identity/honesty, source-anchored copy checks, scoped-search AND/unknown/order/mutation, 202-case context localization, in-process HTTP, bundle digest, three LOW-finding sentinels. |
| `docs/implementation/workstreams/v10-ux-help-search-independent-audit.md` | This report. |

No product code, existing test, existing doc, ledger, CP/R01 or `reports/evidence/*.json` was edited. No commit was pushed; no network, browser, server process or Keychain was used.

## 1. Verification commands and results

```
# from apps/local-runtime (keychain-free, focused only)
node --test test/v10-ux-help-search.test.js
  -> 10 tests · 10 pass · 0 fail
node --test test/v10-ux-help-search-independent-audit.test.js
  -> 11 tests · 11 pass · 0 fail  (all run; see raw pass counts below)
node --test test/v10-help*.test.js test/v10-h0*.test.js
  -> 149 tests · 138 pass · 0 fail · 11 opt-in skip
node --test test/v7-help*.test.js
  -> 30 tests · 28 pass · 0 fail · 2 opt-in skip

# pure help packages (repo root)
node --test packages/shall-product/test/{helpCenter,helpBundle,helpQuality,helpStaticRenderer,helpUiController,contextualHelp,contextualHelp.helpSource}.test.js
  -> see section 8

# diff / secret checks
git diff --check 11f90ecb...HEAD     -> clean
node scripts/secret-scan.mjs          -> see section 8
```

**No screenshots and no live UI observation.** L4 browser rerun was in progress; this slice is a static-source + unit/runtime audit. The runtime tests use in-process Hono requests only (no listener, no port).

## 2. Honesty + identity (independently re-derived)

| Fact | Audited value | Evidence in the new test |
| --- | --- | --- |
| Help source bytes / raw sha256 | 620128 / `46f7da63…f22` | AUDIT-01 |
| Help semantic hash / bundle exportDigest | `350d966b…a4f` / `d8e45efa…069b` | AUDIT-01 / AUDIT-08 |
| Version / updatedAt | 1.4.6 / 2026-12-23 (unchanged, no review) | AUDIT-01 |
| Counts | 30 articles / 18 critical / 160+160 sections / 60 examples / 101 helpIds / 72 codes / 20 flags / 262 queries | AUDIT-01 |
| `reviewed`, reviewQueue, verifiedAt | false, pending-independent-review (30/18), 0 non-null | AUDIT-01 |
| Benchmark | 262 total, top1 262, top3 262, reviewed:false | AUDIT-01 |
| Coverage | FAIL, 18 `missing-critical-verification`, 0 structural blockers | AUDIT-01 |
| `auditHelpQuality` | 37 findings (18+18+1), unchanged | AUDIT-01 |
| Sanitizer hits (`detectUnsafeHelpPatterns`) | 0 in body + examples (also 0 on base) | AUDIT-01 |
| H08 evidence json | sha256 `5b275cfa…a48c`, 1039/997/42/95.96%/164 RED | AUDIT-01 |
| Runtime status | reviewed:false, coverageStatus:red, pendingReview:18, releaseReady:false, review.qualifies:false, criticalVerified:0 | AUDIT-02 |
| packaging | `packaged:false` / `offlinePackaged:false` in this checkout | AUDIT-02 |

Structural digests captured from base and recomputed on HEAD to prove the edit was **content only**: `interactiveEntries` `8a15f608…b68c`, `reviewQueue` `515ac4bb…45b8`, `benchmark` `ff3ce450…a01`, `errorCodes` `4cfade18…18b1`, `flags` `c621e0aa…aa9c`, `localeDirections` `611c289a…8ced` — all identical to base. Only `reviewNote` + text/aliases/example text/one heading in `queue-actions`, `home-and-chat`, `code-game-files`, `workspace-tree`, `rich-responses` moved (path-level diff vs base shows no count/ID/review field changed).

**Pin refresh + evidence untouched:** `git diff --name-only 11f90ecb...HEAD -- reports/evidence` is empty; the sealed H08 validation evidence still pins historical `helpSourceSha256 = cda7202d…44d2` (verified in test AUDIT-02), `v7-help-new-ui-dedicated-content` still has source 607089 bytes / `cda7202d…` / semantic `dd7342f6…`, and `v7-help-pwr-v146` still has source `cda7202d…` / 607089 / semantic `dd7342f6…`. The six modified tests only refresh *live* source/bundle pins (plus one moved Arabic search score) and keep the historical evidence assertions separately; no counts, H08, review or pass/fail assertion was weakened.

## 3. Content accuracy — claims traced to the shipped source

| Help claim (EN + AR) | Source that backs it |
| --- | --- |
| workspace-tree pointer DnD: 6 px threshold, 600 ms hover preview, before/inside/after, expectedRevision, optimistic + rollback, 409 reload; touch stays 500 ms long-press; smart-view flat lists don't drag | `v3-client.js` `WORKSPACE_TREE_DRAG_THRESHOLD = 6` (1117), `WORKSPACE_TREE_HOVER_EXPAND_MS = 600` (1118), `workspaceTreeCommitMove` (2050), `workspaceTreeCall` conflict reload (1355), pointer handler (2372), touch/long-press (2393-2405); `workspaceTreeUi.js` `dragEnabled` (415), `planTreeDrop` reasons (511-583) |
| invalid targets get red outline + polite live-region reason | `workspaceTreeUi.js` reason list/tokens; live region (431); except LOW F4 below |
| pin chips reorder device-locally; explicit × Unpin; server pin flag still decides pinned | `WORKSPACE_TREE_PIN_ORDER_KEY = 'shall.v3.workspaceTree.pinOrder'` (1116), pin order load/store (1956-1978), `.wt-pin-unpin` button (UI 376), pin drag (2290-2352) |
| Arabic + dir=rtl with shell language, no reload; dir=auto labels; ≤980 px drawer | `applyLocale` sets `documentElement.dir` (1095) and re-renders the tree (1105); all 134 `wt*` keys used by the pane exist in `UI_TEXT_AR` (186 wt keys, 0 missing); logical CSS in `v3-style.css` |
| themes System / Warm light / Refined dark / Midnight / High contrast, custom primary+secondary, 75–150% text size, device-local | settings Appearance card (15728), `THEME_PREFERENCES` (753), `SETTINGS_FONT_SCALE_MIN/MAX = 75/150` (782-784), `CUSTOM_THEME_KEY = 'shall.v3.customTheme'` (842), settingsRegistry localStorage sources for theme/locale/fontScale |
| composer shared by Chat/Code/Game Studio, compact → ≈210 px, draft per experience/project/conversation, restored on switch/reload | `autosize()` `Math.min(210, Math.max(27, scrollHeight))` (751-752), `draftKey` with `shall.v3.draft.${project}.${conversation}.${tab}` (725), `restoreDraft(next.experience)` on experience change (3434), restore at boot (33204) |
| collapsible inline queue tray above composer; Queue toggle counts + aria-expanded; rows status/position/preview; queued/waiting: Edit, Send now, Delete+Undo, Steer…; running disables mutation and has no Steer | `queueTrayHtml` (5003) with `aria-expanded`; `ensureQueueUi` inserts before `.composer` (4833-4846); `queueRowHtml` (4971) `canMutate = row.status !== 'running'`, `canSteer = ['queued','waiting']`; undo (4995); `queueCountsText` (4688) [see LOW F6] |
| Chat / Code / Game Studio are one route; switch keeps workspace+project; restores retained view/conversation/folder, validated; shared composer/queue and shared panels; active tab derived from route | `EXPERIENCES = ['chat','code','game']` (experienceRoute 16), `switchExperience` keeps `state.route.workspaceId`/`projectId` and calls `repairRetainedCandidate` (810-835), `ONE route` comment/header (10-15) |
| rich responses follow shell theme + 75–150% text size; 680 px labelled-card stacking; theme variables, no hard-coded palette | `rich.css` `@media (max-width: 680px)` (616) + `content: attr(data-label)` (663) + `var(--surface/--text/--accent)`; `ensureRichStylesheet` loads `/v3/rich.css`; **RTL wording is imprecise — LOW F5** |

Stale claims remain absent EN+AR ("drag-and-drop is not implemented", "English-only in this build", "no Arabic or RTL tree labels yet" and AR equivalents). Flow counts identity, helpIds and the offline (no external URL) source are unchanged.

## 4. `helpRuntime` — independent checks

**Scoped search (`search` + `GET /api/v1/help/search?screen=&helpId=&articleId=&anchor=`)**
- 14 scope cases × 8 queries × 2 locales: the response `scope.articleIds` equals an independent re-derivation from the source in source order, `scope.articleCount` matches, and the scoped results equal the unscoped list restricted to that scope with the **same order, scores, snippets and section** (only `rank` is renumbered) — all match except the disclosed locale-fallback case in LOW F3.
- AND: every pair of filters intersects; disjoint pairs (e.g. screen `workspaces` + helpId `rich.response.tables`) return 0; unknown in any one of the four positions returns `total:0`, `results:[]`, `articleIds:[]` in EN and AR; unknown + valid also returns 0.
- No scope ⇒ no `scope` key and deep-equal to pure `searchHelp`.
- Trimming + 200-char cap: `maxScopeChars` = 200; long/unknown scope is 0 with the echo bounded; path-like scopes match nothing.
- Cached source/index untouched: `source` JSON string identical before/after, `index.docs` and `index.vocab` reference-identical, docs snapshot identical; mutating returned `scope.articleIds`/`results` cannot change the next call.
- HTTP: in-process GET returns 200 with `cache-control: no-store` and `meta.readOnly/noAction/writes:false/network:false`; POST/PUT return 404; the route index lists `/api/v1/help/context` GET and the new search params; the central `/api/v1/help` prefix gate is unchanged (`app.js` 2195-2204, GET/HEAD + instance owner only).

**Context lookup (`context` + `GET /api/v1/help/context?helpId=&articleId=&screen=&anchor=&locale=`)**
- All 101 interactiveEntries × EN + AR resolve uniquely (`total:1`) to the exact **localized** `accessibleName` title, localized `articleTitle`, section `{id, heading, text}` from the requested locale's body, and locale-independent `deepLink = slug#anchor`. All 101 deep links match `^[a-z0-9-]+#[a-z0-9-]+$`, with no HTML/`javascript:`/`data:`.
- Returned object has only the documented fields; `readOnly:true`, `noAction:true`, `writes:false`, `network:false`. Repeated calls are deep-equal.
- Facet union check: for all 30 `articleId`s, 27 `screen`s and 43 anchors, matches equal the source `interactiveEntries` filtered exactly; AND pairs intersect; unknown + empty `{}` => 0 matches (never widens).
- Locale: omitted => `en` / fallback.used:false; `fr` => explicit `unsupported-locale` fallback to `en` with `requestedLocale:'fr'`, `resultLocale:'en'`, English title. Trimming works; a 300-char scope echoes capped at 200 and matches 0.
- No mutation: source JSON identical after ~300 context calls; mutating returned `section`/`title`/`articles[0].screens`/`anchors` does not leak into later calls (fresh copies).
- HTTP: GET matches `{...runtime.context(...), meta}` exactly; empty/unknown/conflict => 200 total 0; GET-only; JSON.

**Bundle/build parity:** `buildHelpBundle(HELP)` digest == manifest.exportDigest == runtime status/generatedBundleHash `d8e45efa…069b`; sourceHash == `350d966b…a4f`; contentStats 30/30 articles, 72 codes, 20 flags; validation ok/failures 0; review/coverage still RED. The existing temp build + static rebuild test (`v10-help-new-ui-content-validation`) also re-ran green inside the 25-file run.

## 5. Findings (all LOW — no blocking/critical/high finding)

| ID | Severity | Finding | Evidence / why it matters |
| --- | --- | --- | --- |
| F1 | LOW | **Advertised `HELP_RUNTIME_LIMITS.maxContextMatches: 50` is never enforced.** The status payload advertises the cap, but `context()` has no limit/slice and never references it. | `helpRuntime.js` line 80 is the only occurrence. Independent sentinel (AUDIT-FINDING F1): with an isolated synthetic source (60 extra entries, temp file only — no product edit) `context({articleId:'workspace-tree'})` returns 65 matches while `status.limits.maxContextMatches === 50`. Current real corpus max is 44 (screen `remote`), so no live overflow today. Fix: enforce/slice + report a `limit`/`truncated` flag, or drop the advertised limit. |
| F2 | LOW | **Whitespace-only scope is treated as "absent" by `search`, returning the unscoped corpus; `context` returns 0 for the same value.** `trimScopeValue` trims to `''`, `scopeFilterOf` returns `null`, and `search` falls back to `searchHelp(current.index, …)`. Non-string (array) scope values widen the same way via direct runtime calls. | AUDIT-FINDING F2: `search({q:'theme',locale:'en',screen:'   '})` has no `scope` field and the unscoped total (26), while `context({screen:'   '})` total 0. Violates "unknown scope never widens" for a reachable `?screen=%20…` request (HTTP query values are strings). Fix: distinguish "parameter present" from "absent" and return 0 for blank/unknown; ignore/reject non-strings explicitly. |
| F3 | LOW | **Scoped search can trigger locale fallback that the unscoped search would not**, so the handoff's "scoped results = unscoped list restricted to the scope, same order/scores" holds only when the requested locale also had unscoped matches. | AUDIT-FINDING F3: `search({q:'steer',locale:'ar',helpId:'queue.edit'})` returns the English `queue-actions` result with `locale:'en'`, `fallback.used:true, reason:'no-results'`, while unscoped AR `steer` has 3 AR results and no `queue-actions`. The fallback is explicit and may be intended, but the doc claim needs the qualifier (or scope-fallback should be suppressed). |
| F4 | LOW | **workspace-tree a11y copy overstates invalid-target feedback.** It says invalid targets "(yourself, …, the workspace itself, …) show a red outline and announce the reason in the polite live region". For `self` the code deliberately skips both the invalid outline and the announcement; "the workspace itself" is not a reachable pointer-drag target (workspace rows are not draggable; dropping a child *inside* a workspace is allowed). | `v3-client.js` 2128 (`!['self', …].includes(...)`), 2251 (`reason !== 'self'`), 2411 (`node.kind === 'workspace'` returns before drag start); `workspaceTreeUi.js` 256 `!isRoot`. All other listed invalid targets (cycle, archived, duplicate sibling, repo outside project) do paint invalid + announce. Fix the sentence (cite self silently refused / workspace not draggable). |
| F5 | LOW | **rich-responses copy says "RTL comes from the shell language switch"** although rich content direction is per-container `dir="auto"` and per-block first-strong detection; only the shell/document direction comes from the language switch. | `v3-client.js` 4222 `<div dir="auto" class="rich-response">`; `packages/shall-render/src/render.js` 188 `detectDirection(text)` + `directionAttributes`; `packages/shall-render/src/text.js` `detectDirection` first-strong rule. The same article earlier correctly says direction comes from the dominant script. Fix: say shell chrome uses the switch; each rich block auto-detects direction. |
| F6 | LOW | **Queue copy precision.** "the Queue toggle reports running / queued / waiting counts" — the rendered counts are `running` + `queued+waiting` labelled "queued" (+ "waiting N" only when waiting>0), so there is no separate queued-only number. "same rows as the Queue view, each with its status, position and preview" overstates parity: the Queue view cards do not show queue position or the action buttons. | `queueCountsText` 4688-4694 (`${queued + waiting} queued`); `renderQueueView` 3885-3892 (cards: status, title, model, preview, time, Progress button — no position/actions). Tray code does have position + the actions (`queueRowHtml` 4971+). Fix: describe the labels exactly and say tray adds position/actions. |

No finding changes the honesty state or the review qualification: Help remains RED/unreviewed either way.

## 6. Notes, limits, follow-ups

- **No screenshots, no live browser / screen reader / axe run.** All claims above are static-source reads + pure/runtime/in-process-HTTP tests. No live UI or qualification claim is made.
- **R01 is stale after the Help source edit** — `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json` still reflects the pre-w667 source (out of this worker's ownership). Confirmed by running `node --test test/v10-r01-real-source-manifest.test.js`: 6 tests · 5 pass · 1 fail, the expected `committed real evidence: … source manifest re-hashes to the current tracked tree …` assertion ("real evidence source must match the current checkout", line 491). Pending Lead refresh; this audit did not touch it.
- Not edited: `v3-client.js`, `v3-style.css`, workspace/rich/queue modules, helpCenter/helpBundle, app.js, package.json/workflows/lockfiles, `reports/evidence/*`, ledger/CP/R01. The w667 slice adds no helpId/hook/errorCode/flag.
- The six LOW findings are additive; none blocks the content correction. Suggested next: fix F1/F2 before advertising the context API as production-ready, adjust the F4/F5/F6 sentences in a follow-up content pass (which would again move the live source pin and need R01 refresh), and add the F3 qualifier to the handoff.

## 7. New audit test (what its 11 tests cover)

`AUDIT-01` identity/digests/honesty/sanitizer/H08 · `AUDIT-02` runtime status + historical evidence pins · `AUDIT-03` workspace-tree source-anchored copy + Arabic dictionary coverage · `AUDIT-04` composer/queue/one-route experiences/rich css · `AUDIT-05` scoped search order/scores/AND/unknown/no-mutation · `AUDIT-06` 202-case localized context + facets + fallback + sanitized deepLinks + no mutation · `AUDIT-07` in-process HTTP GET-only · `AUDIT-08` fresh bundle digest parity · `AUDIT-FINDING F1/F2/F3` sentinels recording the three runtime/semantic findings above. Findings F4–F6 are copy-precision findings verified statically in this doc (no sentinel test).

## 8. Final run log (Node v24.15.0, after the last audit edit)

- `node --test test/v10-ux-help-search-independent-audit.test.js` → **11 tests · 11 pass · 0 fail · 0 skip** (duration ≈22.1 s).
- `node --test test/v10-ux-help-search.test.js` → 10 tests · 10 pass · 0 fail.
- `node --test test/v10-help*.test.js test/v10-h0*.test.js` → 149 tests · 138 pass · 0 fail · 11 opt-in skip.
- `node --test test/v7-help*.test.js` → 30 tests · 28 pass · 0 fail · 2 opt-in skip.
- `node --test packages/shall-product/test/{helpCenter,helpBundle,helpQuality,helpStaticRenderer,helpUiController,contextualHelp,contextualHelp.helpSource}.test.js` → 114 tests · 114 pass · 0 fail.
- `node scripts/secret-scan.mjs` → `secret scan passed: 2367 tracked text files, 0 findings (current tree only)` (run before commit, includes untracked new files; re-checked after final commit).
- `git diff --check` and `git diff --check 11f90ecb...HEAD` → clean (exit 0); `git diff --cached --check` → clean before commit.
- Local commit: subject `audit(help): independent w675 audit of w667 UX help search (PASS_WITH_FINDINGS, LOW)` on `swarm/ux-help-audit`, parent `776749efc0ca89f9eef96eab19bc0f10a46c9410`; only the two new audit files are in it. Nothing pushed.
- Final `git status --short` clean; HEAD contains only the w667 change set + the two new audit files (see `git diff --stat 11f90ecb...HEAD`).
- Out-of-scope confirmation: `node --test test/v10-r01-real-source-manifest.test.js` → 6 tests · 5 pass · 1 fail ("real evidence source must match the current checkout") — R01 stale, Lead refresh pending, not touched here.

**Verdict: PASS_WITH_FINDINGS — F1..F6 all LOW, Help RED/unreviewed unchanged, R01 stale pending Lead refresh, no screenshots/live UI.**
