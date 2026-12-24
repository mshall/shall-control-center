# V10 UX — authenticated synthetic live browser evidence

> **Status:** `VERIFIED_TEST` (targeted, opt-in live Chromium) · **1/1 live test pass** · **27 PNGs** (16 before/after matrix + 11 diagnostics) · `evidence.json.ok=true` · **local-only, synthetic, loopback only**.
> The newest integrated UX candidate (`fe752de864b30dff008ce35901b0619ecadb8e49`) now has authenticated `/v3`
browser evidence for persisted workspace-tree search/selection/safe move, the single-home composer Goal strip and
inline queue/Steer, stable rich table/list/RTL behavior, and the 390 px/desktop light/dark English/Arabic matrix.

- **Task:** `UX-LIVE-EVIDENCE`
- **Branch:** `swarm/ux-live-evidence`
- **Worktree:** `.worktrees/worker-682-ux-live-evidence`
- **Base (exact, clean at start):** `fe752de864b30dff008ce35901b0619ecadb8e49`
- **As of:** 2026-12-24 13:39 GST (Asia/Dubai)
- **Scope:** local-only, synthetic/disposable data, one dynamic loopback runtime, one headless Chromium, zero spend,
  no real account/credential/device/Keychain, no external network, no push/PR/merge/fetch/gh, no Kiorly.
- **New files (only):** `apps/local-runtime/test/v10-ux-live-evidence.test.js`,
  `docs/implementation/workstreams/v10-ux-live-evidence.md`, and
  `reports/evidence/v10-ux-live-evidence/**`.
- **Not edited:** product source, CSS, help, workspace/rich/v3-client source, existing tests, pins, R01 or other
  workstream files.

## 1. Harness actually used

`apps/local-runtime/test/v10-ux-live-evidence.test.js` is opt-in and skips by default. With
`SHALL_V10_UX_LIVE_EVIDENCE=1`, one Node test starts **one** real `createApp({ dbPath: ':memory:', authTestIdp: idp })`
on a dynamic `127.0.0.1` port with a fresh temp `dataDir`/SQLite, `autoStartScheduler:false`, and the existing gated
loopback test identity provider (`startLoopbackTestIdentityProvider`). It links the one synthetic owner identity
through the existing `AccountMigrationService` seam, then signs in through the real `/v3` auth landing's
`[data-auth-action="signin"]` button → real callback → owner `/v3`. `/api/v1/auth/status` reported
`signedIn:true`, `testMode:true`; the account label matched the synthetic owner.

The authenticated browser context seeds only the real HTTP API: secondary workspace, project, conversation,
prompts and a Goal plus conversation attachment, then creates a project-less general chat with
`POST /api/v1/workspace-tree/create-chat`. The two completed prompt outputs and the running stream output are
deterministic synthetic Markdown from the existing `rich-live-fixture.js`; a direct temp-SQLite `UPDATE` sets only
`prompt_runs.output_text/status/model/provider` after the real prompt-create call. **No model, provider, worker or
external service runs.**

The browser context route guard allows only the runtime origin and its own loopback test-IdP origin; any other
HTTP(S) request is aborted and recorded (`externalBlocked`). The final run observed requests only to those two
dynamic `127.0.0.1` origins (1056 runtime + 1 loopback IdP = 1057 HTTP requests), with zero blocked external
attempts and zero errors. The one direct Node `fetch` for the negative safe-move assertion also used only the
runtime loopback origin.

Desktop is **1440×900**; phone is **390×844** CSS viewport emulation. Theme is persisted through the product's real
`shall.v3.theme` key (`light`/`dark`); locale through the real `shall.v3.locale` key (`en`/`ar`), confirmed via
`html[lang]`, `html[dir]` and `html[data-theme]`. Each "after" capture is a full reload under the same authenticated
session and persisted window state. All captures are one Chromium 161.0.8219.4 browser and one runtime.

## 2. Live checks and actual results

| Area | What the real browser did | Observed result |
|---|---|---|
| Auth gate | Clicked the real sign-in button on `/v3`; loopback IdP callback; owner account label; `/api/v1/auth/status` | `signedIn:true`, `testMode:true`, owner label matched; only runtime + loopback IdP origins requested |
| Workspace selection | Expanded project, clicked the canonical conversation row, waited for DOM + tree API | server window `selection.selectedId = chat:<conversation>`; same selected wrapper (`wt-selected`) after reload/search |
| Persisted search | Set scope to **All Workspaces**, typed `UX Live`, waited for server window state, reloaded | before/after reload: `searchQuery:"UX Live"`, `workspaceId:null`, same selection; summary `All Workspaces: 4 items · “UX Live”`; moved chat carries the `UX Live Secondary Workspace` breadcrumb |
| Safe move | Opened the general chat's real More → **Move to…** dialog, chose **UX Live Secondary Workspace**, reviewed impact preview, confirmed **Move** | preview showed all five impact groups and *Nothing has changed yet*; persisted `workspaceId` and `parentId = workspace:<secondary>`; no active work so no keep-ack needed |
| Canonical-chat guard | Opened the canonical project chat's Move dialog, inspected targets; sent one authenticated out-of-band `POST /api/v1/workspace-tree/move` to the other workspace | dialog had only its current workspace/project (2 targets, no cross-workspace option); API returned **409 `workspace-tree/cross-scope-unsupported`**; stored workspace unchanged and tree content revision unchanged (3 → 3) |
| Single-home Goal strip | Attached a synthetic Goal to the conversation and reloaded | exactly **1** `.goal-strip-conversation`: **1** in `#v3-queue-ui`, **0** in `#v3-view`; exactly **1** detach control for that Goal; measured `0% verified`; `<details>` progress starts collapsed |
| Inline queue | Expanded the inline queue in the sticky composer | `1 running · 1 queued · 1 waiting`; row statuses `running` and `waiting`; waiting row has an inline `Steer…` and owner chip; running row has **0** Steer controls; queue and Goal strip share `#v3-queue-ui` |
| Steer | Clicked the waiting row's Steer, inspected the open dialog, typed synthetic guidance, pressed **Confirm steer** | real shell `#v3-modal-box` has `role=dialog aria-modal=true`; focus starts in `#queue-steer-guidance`; confirm disabled before text and enabled after; one POST **200**; prompt version **2**, status remains `waiting`; prompt text contains `[Owner steer guidance] rev 2` + the exact guidance; success notice rendered |
| Rich default | Loaded the two real fixture responses plus the running response through `/v3` | 3 rich outputs / 4 assistant message rows; 34 `data-block-id`s, **34 unique**, all message-ordinal `msg-…-bN`; first response has **7** `.message-table`s (fixed layout) and **5** `.rich-list-block`s of kinds `simple`, `steps`, `comparison`, `tasks`, all default `table`; headers include `#|Item|Cost|Latency|Notes` and `#|Done|Item` |
| Rich RTL/bidi | Inspected the Arabic response in the live DOM | Arabic paragraph `dir=rtl lang=ar`, Arabic heading `dir=rtl`, inline `npm run test` is `dir=ltr` with computed `unicode-bidi:isolate`; 3 `<bdi>` elements; **0** injected bidi control characters; text preserved |
| Stream-stable rich list | Switched the first simple list to **Original**, then changed the synthetic streaming DB snapshot twice at the product's own poll cadence | stable block id held across both chunks, Original stayed pressed/selected and persisted in `localStorage`, keyboard focus stayed on that Original control in the same block; incomplete-block count 1 → 0; final list had 2 rows; an unchanged poll left stream HTML byte-identical; message count stayed 4 |
| Responsive/themes | Captured before/after for `desktop-light-en`, `desktop-dark-en`, `mobile-light-en`, `mobile-dark-en`, `desktop-light-ar`, `desktop-dark-ar`, `mobile-light-ar`, `mobile-dark-ar` | every matrix capture: `docOverflow:0`; expected theme/lang/dir applied; visible controls counted by kind in `evidence.json`; phone drawer search field and hit rows confirmed for light EN (LTR, sidebar x=0–292) and dark AR (RTL, sidebar x=98–390), both `docOverflow:0` |
| Hygiene | Page/console/request/HTTP response listeners across the whole run | `pageErrors:[]`, `consoleErrors:[]`, `failedRequests:[]`, `serverErrors:[]`; the one Steer POST status was 200 |

Additional numeric detail (request counts, per-screenshot viewport, `docOverflow`, visible/under-24 control counts,
control kinds, screenshot hashes/bytes, `skipped` and `missing`) is in
`reports/evidence/v10-ux-live-evidence/evidence.json`. `missing` is empty: all requested matrix cells were captured.

## 3. Screenshot set

All files are under `reports/evidence/v10-ux-live-evidence/`. The before/after matrix uses the **same seeded state**:
`before` is after auth + seed but before the select/move/search/steer actions; `after` is after those actions and a
real reload. The "before/after" pair is therefore an interaction-state comparison on this one integrated candidate,
not a source-code pre-fix checkout.

| Combo | Before | After |
|---|---|---|
| Desktop 1440×900, light, EN | `desktop-light-en-before.png` | `desktop-light-en-after.png` |
| Desktop 1440×900, dark, EN | `desktop-dark-en-before.png` | `desktop-dark-en-after.png` |
| Phone 390×844, light, EN | `mobile-light-en-before.png` | `mobile-light-en-after.png` |
| Phone 390×844, dark, EN | `mobile-dark-en-before.png` | `mobile-dark-en-after.png` |
| Desktop 1440×900, light, AR | `desktop-light-ar-before.png` | `desktop-light-ar-after.png` |
| Desktop 1440×900, dark, AR | `desktop-dark-ar-before.png` | `desktop-dark-ar-after.png` |
| Phone 390×844, light, AR | `mobile-light-ar-before.png` | `mobile-light-ar-after.png` |
| Phone 390×844, dark, AR | `mobile-dark-ar-before.png` | `mobile-dark-ar-after.png` |

Diagnostic live captures (all 1440×900 unless noted):

- `extra-move-destination-en.png` — general chat Move dialog with secondary-workspace target selected.
- `extra-move-impact-en.png` — real five-group impact preview before the move.
- `extra-canonical-move-dialog-en.png` — canonical project chat Move dialog with no cross-workspace target.
- `extra-tree-search-after-reload-en.png` — search hits after reload; selected conversation and moved chat/breadcrumb.
- `extra-steer-dialog-en.png` — real Steer dialog, focus in the guidance field, Confirm initially disabled.
- `extra-steer-recorded-en.png` — post-confirm notice/revision 2 state.
- `extra-rich-table-en.png` — live derived comparison table (`# | Item | Cost | Latency | Notes`).
- `extra-rich-rtl-en.png` — live Arabic response paragraph and RTL heading.
- `extra-rich-original-after-stream-en.png` — Original list and toolbar state after the two streaming updates.
- `extra-mobile-light-en-drawer-search.png` — 390×844 light EN drawer, persisted search field visible.
- `extra-mobile-dark-ar-drawer-search.png` — 390×844 dark AR RTL drawer, persisted search field visible.

Every PNG has its byte size and SHA-256 in `evidence.json`; the pair files are 1440×900 or 390×844 viewport captures
(not full-page). All 27 have `docOverflow:0` and `viewOverflow:0`.

## 4. Commands actually run

```bash
node --check apps/local-runtime/test/v10-ux-live-evidence.test.js
# exit 0

node --test apps/local-runtime/test/v10-ux-live-evidence.test.js
# tests 1 · pass 0 · fail 0 · skipped 1 (opt-in default)

SHALL_V10_UX_LIVE_EVIDENCE=1 \
SHALL_PLAYWRIGHT_CORE_PATH=/tmp/w47-pw/node_modules/playwright-core \
SHALL_V10_UX_LIVE_EVIDENCE_OUT=reports/evidence/v10-ux-live-evidence/evidence.json \
SHALL_V10_UX_LIVE_EVIDENCE_SCREENSHOT_DIR=reports/evidence/v10-ux-live-evidence \
node --test --test-reporter=spec apps/local-runtime/test/v10-ux-live-evidence.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 · duration 26.7s; evidence.ok=true

node scripts/secret-scan.mjs
# passed: 2403 tracked text files, 0 findings (current tree only)

git diff --check
# clean (also rechecked against the staged index before commit)
```

No full `npm test` and no parallel heavy suite were run. Only this new focused test was started; its own one
runtime/browser were closed by the test's `finally` cleanup (server close + connection close + IdP close + DB close +
temp-dir removal).

## 5. Limits / honest observations

- These are **headless Chromium CSS-viewport captures** (1440×900 / 390×844) in a synthetic authenticated temp
  runtime. No physical phone, OS text-scaling, real screen-reader or axe pass was done and none is claimed.
- `docOverflow:0` / `viewOverflow:0` and contained drawer geometry were asserted. **Visual review observation:
  at 390 px some long topbar labels truncate or split (e.g. the long synthetic project name/brand lockup), and
  some Arabic inline chip ordering looks awkward in the captured shell; the desktop and mobile screenshots show
  the actual candidate, not a fixture retouch.** No product code was changed here, and these are not claimed as
  fixed; the Lead can route any visual-polish observation separately.
- RTL/bidi was verified on the live rich DOM and on the Arabic shell (`lang=ar`, `dir=rtl`). Some detailed UI
  strings remain English by the product's existing Arabic foundation; no full Arabic translation is claimed.
- Controls are measured as visible interactive-element counts by kind plus an under-24px count (inline help `?`
  triggers contribute some sub-24 measurements); there is no blanket "all controls ≥24px" assertion in this
  evidence slice. Contrast/axe is not claimed here.
- No live model/provider/Ollama call, no worker execution, no real Google/Google account, no Keychain, no external
  network, no deployment, no Kiorly, no spend. The loopback IdP/token exchange and synthetic prompt revision are
  real local harness code, not live-vendor evidence.
- The one 409 is an **intentional** authenticated API negative-control for a canonical project chat, performed
  outside the page's response listeners; it is recorded in `checks.safeMove.canonicalGuard` and did not add a page
  error or change content.
- Screenshot SHA-256 is a manifest for reproducing/checking the captured bytes, not a visual pixel-diff baseline.

## 6. Resumable log

Branch `swarm/ux-live-evidence`, base `fe752de864b30dff008ce35901b0619ecadb8e49`, worktree
`.worktrees/worker-682-ux-live-evidence`. Only new test/doc/evidence files were added; no source or existing
test/pin/R01 change. Local commit follows after the secret scan and diff check. Next command for a reviewer:

```bash
node --test apps/local-runtime/test/v10-ux-live-evidence.test.js   # safe default skip
SHALL_V10_UX_LIVE_EVIDENCE=1 node --test apps/local-runtime/test/v10-ux-live-evidence.test.js   # local live rerun
```
