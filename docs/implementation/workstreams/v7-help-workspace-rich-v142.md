# V7.1 Help SW-588 (P1 Help) — Help source v1.4.2: observed Context Quality KPI, shipped Steer, unified Workspace tree, Rich responses

> **Status:** **BUILT · FIXTURE_TESTED (targeted, keychain-free) · HELP UNREVIEWED · coverage RED.** Help source v1.4.2 is 510770 bytes / `b47bf338…`, semantic `9b41938a…`; it has **28 articles / 18 critical / 141 EN + 141 AR sections / 56 examples / 55 interactive entries**. `reviewed:false`, every `verifiedAt` null, 18 critical pending / **0/18 independent**, benchmark unreviewed, coverage gate structural blockers 0 / RED. No review, no GO.

> **Task:** SW-588 / H01–H08 / P1 Help · **Timeline:** tree `tree-5b69afa374319480` (task IDs reported to lead: SW-588/H01-H08/P1)
> **Branch:** `swarm/v7-help-workspace-rich-v142` · **Worktree:** `.worktrees/worker-588-help-v142` · **Base:** `bab8b14c`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64
> **Evidence:** `reports/evidence/v7-help-workspace-rich-v142-2026-12-23.json` (this slice); refreshed `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json` (W516 counts/hashes/search/bundle) and `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` (help source pin + `pinRefreshW588`).

## 1. What changed (Help source v1.4.1 → v1.4.2)

**Files owned and edited:** `docs/help/shall-help.v1.json`, `packages/shall-product/src/contextualHelp.js`, affected help tests, two help evidence JSON files, this document and its evidence JSON. **NOT edited:** `apps/local-runtime/src/v3-client.js`, `apps/local-runtime/src/app.js`, any route, migration, package/lockfile, the H08 UI inventory. H08 remains **935 controls / 898 hooked / 37 missing / 96.04% RED / 102 `?` triggers** (v3-client was already changed by w586 before this slice; its hash pins are reported as pre-existing failures below and were **not** re-pinned).

### 1.1 Context Quality — persisted prompt requirements are now observed
- EN+AR `context-quality#current-requirements` heading/body and both synthetic examples now say: the KPI is labelled **Current requirements observed** and shows the **actual observed count** (for example `3 observed`); `not observed` appears only when the reader supplies no requirement observation; any reported count is then only in the sub-line.
- Observed requirements come from persisted `prompt_requirements` rows for **owner-initiated prompt runs**, scoped to that prompt's project; wording is never returned, only an adapter-derived `contentHash`; non-owner requirements are observed as `ignored (not authorized)`; current statuses pending/implemented/tested/verified/blocked, superseded is not current; an **observed 0** means no current requirement rows for that project.
- Removed the stale v1.4.1 wording (`supplies no current prompt requirements`, `currentRequirements is not observed` as a universal claim, "stays at zero") in both locales; the shipped v3-client markup at this base has `data-v7cq-kpi="requirements"`, `data-v7cq-kpi-observed`, `${…} observed` / `not observed`, and the honest fallback.

### 1.2 Steer — now shipped, real queue UI + owner-only route
`steer-and-delivery-lifecycle` EN+AR rewritten; flag `steer` and inventory action `queue.steer` changed `unavailable` → **available**; labels/accessible names updated; `errors-troubleshooting` EN+AR symptom text updated; the "Steer unavailable in this build" phrases are gone.

The article now documents the shipped behaviour: owner-only `POST /api/v1/prompts/:id/steer`; only **queued or waiting** prompts; explicit confirmation dialog with labelled guidance textarea and disabled Confirm until text is typed; `expectedRevision` + `commandId`/`Idempotency-Key`; 409 revision conflict reloads the row and asks confirmation again; guidance appended to `prompt_text` and stored in `metadata_json.steer.guidance` with a `prompt_revisions` snapshot; guidance is included in the **next admitted claim**; **Stop remains in force** and no status/lease/cancel/scheduler state is touched; a **running/claimed prompt cannot be steered mid-turn** (Stop or cancel it, then submit a new prompt); idempotent same-command replay; no extra model call.

Contextual help content for `chat.steer`, the four stages and `chat.steer.disabled` was rewritten to the same shipped-semantics contract; the disabled state now explains a prompt that is not queued/waiting or a stale row. `chat-overview` no longer says Steer is unavailable.

### 1.3 New dedicated EN+AR articles (+ search aliases)
| Article | Sections (EN=AR) | Key coverage |
|---|---:|---|
| `workspace-tree` | 8 | unified sidebar tree (one entry per node); 8 smart views and server counts; create/pin/favorite/reopen (P/F/F2, Enter/Space, menu, keyboard, long-press); archive/restore/trash-undo; **move preview with explicit `Keep existing active work running`**; archived blocks new work; restore never auto-resumes; status colour+text+icon; counts once; owner-only and workspace isolation; accessibility and honest English-only/RTL limits |
| `rich-responses` | 6 | lists as tables by default; per-block **Table / Original**; source-only columns (no invented Score/Status, empty cells, hierarchical nesting); exact copy/export (byte-exact markdown, TSV); bidi isolation and table accessibility; **no extra model call**; honest `rich.css` / `createRichController` host wiring pending (buttons inert until next slice) |

Aliases EN+AR added for both; search `workspace tree` → `workspace-tree` and `rich responses` → `rich-responses` (no fallback). Benchmark stays **262 queries, 262/262 top-1, 262/262 top-3, 30/30 critical**, unreviewed. Two aliases were trimmed to keep prior top-1 rows (`workspace-tree` EN `trash undo`; Steer AR `تعارض المراجعة`, `revision conflict`, `المراجعة المتوقعة`) — the topics remain in article body text and EN aliases.

### 1.4 Metadata-only contextual helpIds for new controls (no UI edit)
`packages/shall-product/src/contextualHelp.js`: added two content sets (`workspace-tree`, `rich-responses`) and ten entries → **55 helpIds / 30 content sets / 60 localized blocks / 60 examples / 15 article-ref overrides**. Added the same ten `interactiveEntries` to the help source (55 total) with bilingual accessible names and keyboard metadata.

New helpIds: `workspace.tree`, `workspace.tree.smart-views`, `workspace.tree.archive`, `workspace.tree.restore`, `workspace.tree.move`, `rich.response`, `rich.response.tables`, `rich.response.copy`, `rich.response.columns`, `rich.response.bidi`.

> **Trigger wiring remaining (next slice, only in `v3-client.js`, owned by w586):** no DOM `?` trigger or `HELP_HOOK_SPECS_EXPANDED` entry was added. Candidate targets: `#v3-workspace-tree-host [data-tree-pane]` / `[data-tree-refresh]` / `[data-tree-more]` (`data-tree-row`) for `workspace.tree*`; `.rich-block-toolbar [data-rich-view-button]` / `[data-rich-action="copy-table"]` / `[data-rich-action="expand"]` (emitted by `renderMarkdownSafe` markup, host controller still not loaded) for `rich.response*`. No `?` trigger exists for these controls yet and the H08 inventory was not re-run (counts unchanged by this help-only slice).

## 2. Identity, counts, hashes

| Measure | v1.4.1 | **v1.4.2** |
|---|---:|---:|
| source bytes | 455747 | **510770** |
| source sha256 | `fbe11368…` | **`b47bf338495327b2511d7ce53aea2fd1395b65d01373feff92e03ab75fa5e1f4`** |
| semantic helpSourceHash | `607cd49e…` | **`9b41938aefa48d91941ecbdd5abdf3b2bd49412c70c17b882bb583c45d454cfa`** |
| articles / critical | 26 / 18 | **28 / 18** |
| sections EN / AR | 127 / 127 | **141 / 141** |
| examples | 52 | **56** |
| interactiveEntries / contextual entries | 45 / 45 | **55 / 55** |
| contextual contents / blocks / refs | 28 / 56 / 7 | **30 / 60 / 15** |
| errorCodes / flags / benchmark queries | 60 / 20 / 262 | 60 / 20 / 262 |

Temp bundle rebuild (not committed, `scripts/build-help-bundle.mjs --output <tmp>`):
- `help/help-bundle.json` — 1,994,905 bytes, sha256 `704a58ed30b409c2dbafd90b7c540f6054ec27257b7605734c6fafc26b2d1353`, exportDigest `68228007a496759c2955b3879cd4262ef60a024ed67fe165aa43accf5da1f31a`
- `help/help-package.json` — 5386 bytes, sha256 `cd73d20b026d6d92388e93861dfa9ca4fbdfe05b640da9399870e3a864460c3f`
- `help/static/manifest.json` — sha256 `4b6b2418ce4262db0de991007da0412834962636b8389a3a6e79bc32b32565ae`
- `help/static/en/index.html` — 401455 bytes, sha256 `2c0df8bee563979b6281270ca00597c5274d6f4552834cd54cb8b03cf86a3cc1`
- `help/static/ar/index.html` — 501299 bytes, sha256 `2cfc85b06f104546dd54e89925a24b360311cab3e2109f044b6f286ea455ff95`
- validation ok, failures 0, warnings 20 (18 critical unreviewed + source + benchmark unreviewed), review unreviewed, coverage RED; `releaseReady:false`.

## 3. Verification (targeted, keychain-free — no full `npm test`, no Keychain/SecureStore/credentials tests)

| Run | Result |
|---|---|
| `node --test apps/local-runtime/test/*help*.test.js` | **122 tests · 108 pass · 3 fail · 11 opt-in skipped** — all 3 failures are pre-existing **v3-client hash drift** (w586): `v10-h08-help-ui-inventory-validation` lines ~653/752/… (`SW-527 reachability`, `SW-527 validation evidence`) and `v10-help-new-ui-triggers` (`SW-527 pins`). **Not re-pinned** per instruction. |
| `node --test packages/shall-product/test/help*.test.js packages/shall-product/test/contextualHelp*.test.js` | **114 tests · 114 pass · 0 fail** |
| `node --test apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js` (rewritten to v1.4.2) | **9 tests · 9 pass** |
| `node --test apps/local-runtime/test/v10-help-new-ui-content-validation.test.js` (v1.4.2 pins) | **11 tests · 11 pass** |
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 tests · 6 pass** |
| `node --test v10-help-package.test.js` / `v10-help-ui-wire.test.js` / `v10-h03-help-reaudit.test.js` | pass (after count/pin refresh; see caveat above) |
| `node scripts/check-help-coverage.mjs --now 2026-12-23T00:00:00Z` | **exit 1 expected** — RED; structural blockers **0**; coverage failures 18; quality findings 37 (critical 36); independentReview 0/18; benchmark 262 top1 100% unreviewed |
| `node scripts/secret-scan.mjs` | **PASS — 2177 tracked text files, 0 findings** |
| `git diff --check` | clean |
| v3-client pin simulation (temporary, reverted) | after setting the 3 test-side v3-client expectations to the current w586 hash, **14 pass / 0 fail / 1 skip**, then the simulation was reverted; evidence/test files keep the v3-client pins as they were |

**Pre-existing/unrelated, not fixed:** `v10-r01-real-source-manifest.test.js` (branch must be `main`, plus manifest matches current tree — fails at baseline branch); `v10-high-findings-ledger-validation.test.js` (markdown ledger phrases — fails independently of this slice). No full-suite claim.

## 4. Evidence / pin updates
- `reports/evidence/v7-help-new-ui-dedicated-content-2026-12-23.json` — source identity/counts/search totals/w516 bundle+static hashes refreshed to v1.4.2; `pinRefreshW588` added.
- `reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json` — top-level helpSourceSha256/version + helpReview counts (28) refreshed; `pinRefreshW538` historical block left at its literal `fbe11368…`/1.4.1; `pinRefreshW588` added. **v3ClientSha256 / pinRefreshW551 bytes left untouched.**
- `apps/local-runtime/test/v10-help-context-kpi-wording-validation.test.js` rewritten for v1.4.2 (observed KPI, shipped Steer, new articles, review state, benchmark, H08; v1.4.1 tested from git as stale sensitivity baseline).
- Count/identity pins refreshed in: v10-h01-help-runtime, v10-h01-help-static-browser, v10-h01-packaged-help-provenance, v10-h03-help-reaudit, v10-h07-help-benchmark, v10-h07-help-runtime-benchmark, v10-h07-packaged-help-search, v10-h08-help-ui-inventory-validation, v10-help-new-ui-anchors-audit, v10-help-new-ui-content-validation, v10-help-package, v10-help-ui-wire, v64-package; and packages tests contextualHelp.helpSource, contextualHelp, helpCenter, helpQuality, helpStaticRenderer.
- `v10-help-ui-wire.test.js` now explicitly excludes the 10 new metadata-only ids from the v3-client-copied registry comparison (client embed still 38 entries, pending next slice).

## 5. Honest limits
- Help content is baseline-authored and **unreviewed**; no independent review was fabricated; all critical `verifiedAt`/`verifiedBaseline` stay null; no GO.
- Rich responses host UI (`rich.css` + `createRichController`) is **not loaded** in this build; the article says so (buttons in emitted markup are inert/unstyled until the next slice).
- Workspace tree pane chrome remains English-only; no real screen-reader/VoiceOver/axe pass; drag-and-drop not implemented; long-press not exercised live; archived execution guard only wired for sendPrompt + tree.
- No `?` DOM triggers for the new helpIds yet; no H08 inventory rerun (v3-client not edited here).
- 3 help-test failures remain due to w586's v3-client hash drift; not re-pinned; a temporary simulation (reverted) showed they pass once v3-client pins are updated.
