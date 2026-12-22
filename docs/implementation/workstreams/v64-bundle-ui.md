# V6.4 §8 D08 — Settings → Updates & Versions UI honesty for the app-bundle safety guard

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST (real engine temp dirs + opt-in live Chromium + full local-runtime suite) · **D08 is still NOT a real app-bundle updater**
**Worker:** `w171-bundle-ui` · **Branch:** `swarm/v64-bundle-ui` · **Base:** `69ed76f05b453ede44e463d8da16268c2783d12a`
**Worktree:** `.worktrees/worker-171-bundle-ui`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-bundle-ui`
**Code commit:** `3c4508dee6e3ecfabb339168d98656be40909a82` (implementation, test, evidence, screenshots) · this handoff follows in a docs-only commit on the same branch
**As of:** 2026-12-22 12:40 GST (Asia/Dubai)

> **Verdict (honest):** the Updates & Versions card now tells the owner the truth when the `appBundleSafety` guard blocks updates — **"App bundle updates are disabled in this build — a signed app-bundle updater is required"** — shows the bounded scope/reason/path/target and required capability, disables Preview/Install/Apply controls, and refuses preview/apply locally in the controller (no adapter call → no POST). The plain-content check → preview → consent → apply flow is unchanged for non-bundle temp roots. This is UI honesty around the existing fail-closed guard, **not** a signed app-bundle updater; D08 as an updater remains open.

## 1. Changed files (scope only)

| File | Change |
| --- | --- |
| `apps/local-runtime/src/updateCenter.js` | D08 UI mapping: `APP_BUNDLE_DISABLED_STATEMENT` / `APP_BUNDLE_REQUIRED_CAPABILITY`; `unsupported_app_bundle` code help; `appBundleSafety` gate label/summary; `app-bundle` blocker kind/title/remedy; `normalizeAppBundleSafety()`; status/preview normalisers read `appBundleSafety`, `gates[]`, `blockers[]`, top-level `code` (and `appBundleSafety:false`); banner + reason/path facts; disabled Preview/Install/Check per source; reducer confirm guard; controller local refusal before any adapter call. |
| `apps/local-runtime/test/v64-bundle-ui.test.js` | **New** — 11 default-run tests (copy/normaliser, rendering, status block, reducer, controller, real engine bundle refusal, real engine plain apply, browser-like VM, static) + 1 opt-in live Chromium test (`SHALL_V64_BUNDLE_UI_E2E=1`). |
| `reports/evidence/v64-bundle-ui-2026-12-22.json` | **New** — machine-readable evidence from the passing opt-in live run (`ok:true`). |
| `reports/screenshots/v64-bundle-ui-e2e-01-preview-refusal.png` | **New** — real card after the real preview refusal (1440×2400 screenshot viewport). |
| `reports/screenshots/v64-bundle-ui-e2e-02-status-blocked.png` | **New** — real card when status reports `appBundleSafety` (browser-level status patch; see limits). |
| `docs/implementation/workstreams/v64-bundle-ui.md` | **New** — this handoff. |

`v3-client.js`, `v3-style.css`, `app.js`, `scripts/*`, policy/manifest/lockfile/migrations and other workstream docs were **not** edited. The existing `v3-client.js` wiring already renders the controller's markup (the live run proves it), and the banner reuses the module's existing theme-safe classes/`UPDATE_CENTER_STYLES` — no CSS change was needed. No merge, rebase or push.

## 2. UI contract

**Exact statement constant:** `APP_BUNDLE_DISABLED_STATEMENT = 'App bundle updates are disabled in this build — a signed app-bundle updater is required'` (exported). `APP_BUNDLE_REQUIRED_CAPABILITY = 'signed_app_bundle_updater'`.

Rendered as the banner heading (`data-update-app-bundle-title`) and used in code help, gate copy, blocker title and the last-result message.

### 2.1 Normaliser inputs (`normalizeStatus`, `normalizePreviewResult`, `normalizeAppBundleSafety`)

All of these shapes are recognised as a **blocked** app-bundle safety and normalised to one bounded object:

- `appBundleSafety: { ok:false, code:'unsupported_app_bundle', scope, reason, path, target, requiredCapability, message? }` (engine `appBundleSafetyView` shape; direct field on status or preview);
- `gates: [{ id:'appBundleSafety', ok:false, code:'unsupported_app_bundle', message? }]`;
- `blockers: [{ gate:'appBundleSafety' | code:'unsupported_app_bundle', message?, scope?, reason?, path?, target?, requiredCapability? }]`;
- top-level `code:'unsupported_app_bundle'` (with optional message/scope/reason/path/target);
- `appBundleSafety:false` (fail closed) and a bare code string.

Not blocked: absent field, `appBundleSafety:{ok:true}` (or a gate with `ok:true`), any plain engine result. Plain previews have `appBundleSafety:null`; no gate is added to plain previews.

`normalizeAppBundleSafety` returns `{ ok, code, scope, reason, path, target, requiredCapability, message }`. Every string is control-character-stripped and bounded (code/scope/reason/capability 120, path/target 300, message 1200 chars) **before** rendering; every value then passes `escapeHtml`/`redactSecrets` via the existing `txt()`/`attr()` helpers. Hostile reason/path/target strings render as text (covered by test 3).

`describeGate` now also carries `message` (the engine's text) and labels the gate **App bundle safety**; `blockerKind()` returns **`app-bundle`** for code/gate; `describeBlocker()` returns `safety` for that kind; `buildLastResult` titles preview/apply refusals "App bundle updates are disabled in this build".

### 2.2 Disable matrix (`selectUpdateCenter` → `view.appBundle`, `view.actions`)

| Signal | `appBundle.source` | Check now | Preview / Preview again | Install update… / apply / defer / resume | Rollback / channel |
| --- | --- | --- | --- | --- | --- |
| `status` carries blocked `appBundleSafety` | `status` | **disabled** | **disabled** | disabled; no confirmation panel; `install.confirmationOpen=false` | unaffected |
| `status` explicitly `ok:true` safety | `null` | enabled | enabled | normal | normal |
| preview refused `unsupported_app_bundle` (plain status) | `preview` | enabled (re-check after fixing the tree; clears the preview) | **disabled** (both check-result "Preview update" and blocked-panel "Preview again") | disabled; no confirmation; no apply | unaffected |
| plain content result | `null` | enabled | enabled | normal | normal |

- `view.appBundle = { disabled, source: 'status'|'preview'|null, statement, safety }`.
- `view.previewStatus` is forced to `blocked` while blocked; the card's `data-update-phase` is `blocked`, root `data-update-app-bundle-disabled="true"`.
- A ready preview held from before a status change that reports `appBundleSafety` is neutralised: `previewReady`/`canInstall` false, heading never says "Ready to install" (the ready-preview renderer swaps to a blocked panel), `confirm/set install` is refused by the reducer, and `controller.applyUpdate()` returns `{ok:false, code:'unsupported_app_bundle', thrown:true}` **without calling the apply adapter**.
- Controller local guards (before any adapter call, hence before any `POST /api/v1/updates/preview|apply|check`): `preview()` and `applyUpdate()` while either signal blocks; `checkNow()` when the status-level block is present (preview-level refusal keeps check reachable). A blocked call dispatches `action/error` with code `unsupported_app_bundle` and returns `{ok:false, code, message, thrown:true}`.
- Rollback (`status.backupId`) and channel switching are not update paths and stay available; the engine's rollback/recovery is unchanged by the guard.

### 2.3 Rendered hooks

| Hook | Meaning |
| --- | --- |
| `[data-update-app-bundle="disabled"]` | Banner (and `[data-update-app-bundle-message]`, `-title`, `-guidance`, `-details`) |
| `data-update-app-bundle-source="status\|preview"` on the banner | Where the block was learned |
| root `[data-update-center]` `data-update-app-bundle-disabled="true\|false"`, `data-update-phase="blocked"` | Card state |
| `[data-update-app-bundle-details]` | Scope / Reason / Path / Target / Required capability facts (also inside the `app-bundle` blocker) |
| `[data-update-blocker="app-bundle"]`, `data-update-blocker-gate="appBundleSafety"`, `data-update-code="unsupported_app_bundle"` | Blocker item |
| `[data-update-gate="appBundleSafety"]` | Preview gate (summary says updates are disabled) |

The banner guidance says plainly: the bundled updater only handles plain content files; it cannot verify/replace/re-sign a macOS app-bundle signature; preview and install are disabled and no consent or apply request is sent; the generic flow stays for plain (non-bundle) install roots; to move to a new build, open the app bundle and update or reinstall it with a signed app-bundle updater, then restart it manually. Nothing is installed.

## 3. Verification evidence

Environment: Node v24.15.0, macOS arm64, worktree at base `69ed76f` + this branch.

### New test file — default run

```bash
node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-ui.test.js
# tests 12 · pass 11 · fail 0 · skipped 1 (the opt-in live Chromium test)
```

| # | Test | Pins |
| --- | --- | --- |
| 1 | UI copy | exact statement constant; `explainUpdateCode('unsupported_app_bundle')`; `blockerKind`; `describeGate` + `describeBlocker` (± safety fields, remedy); `buildLastResult` preview/apply outcome blocked |
| 2 | normaliser | status via `appBundleSafety`/`gates[]`/`blockers[]`/`code`/`false`; explicit `ok:true` not blocked; plain status `null`; preview engine shape → blocker `app-bundle` with `safety`; gate label/summary; fallback from code-only; plain preview unchanged; control-char strip + length bound |
| 3 | preview refusal render | exact statement; banner source/attributes; reason/path/scope/capability text; preview buttons all disabled; **no** `apply`/`ask-install`/`confirm` controls; check stays enabled; last result; hostile `<img>`/`<script>`/quote payloads escaped; control chars stripped |
| 4 | status block render | banner + `data-update-app-bundle-source="status"`; check + preview + install disabled; rollback/channel stay; explicit `ok:true` and plain root keep the generic UI; plain root shows ready/apply enabled and no statement |
| 5 | reducer | `confirm/set install` refused after status learns `appBundleSafety` even with a held ready preview/token |
| 6 | controller ready preview neutralised | same installId/revision status refresh keeps the preview, but `apply`/`preview`/`check` adapters are **not called**; `applyUpdate` returns `unsupported_app_bundle`; render has no apply control |
| 7 | controller fail-closed + plain control | blocked status: checkNow/preview/applyUpdate all return `unsupported_app_bundle`, adapter call counts stay 0; plain controller: check/preview/apply called once each and apply succeeds |
| 8 | real engine temp dir — bundle | real `initializeInstall` bundle-shaped tree (`Contents/Info.plist`, `Contents/MacOS/Shall`, `Contents/Resources/runtime/main.js`) + real candidate; check stages; real `previewUpdate` → `unsupported_app_bundle`, `consent:null`, `appBundleSafety {scope:'managed_app_tree', reason:'info_plist', path:'Contents/Info.plist'}`; UI shows statement + facts + disabled preview, zero apply adapter calls, no `pending-consent.json`, backups/staging empty, install version/revision unchanged, app tree + install.json digest byte-identical |
| 9 | real engine temp dir — plain | plain 1.0.0 install + candidate 1.1.0: controller refresh→check→preview(ok, real token)→confirm→apply(ok, revision 1, feature written); statement absent; token never in HTML; `appBundle.disabled=false` |
| 10 | browser-like VM | real `updateCenter.js` source (export keywords stripped) runs in `node:vm` with no Node/DOM globals; status-blocked and preview-refused renders contain the statement, `data-update-app-bundle-disabled="true"`, disabled previews and no apply control |
| 11 | static boundary | module stays import-free/no `console.`; names gate/code/capability/exact copy; plain-flow copy still present |
| 12 | opt-in live Chromium | below |

### Opt-in live Chromium (real `/v3` UI + real routes + real engine + temp bundle install)

```bash
SHALL_V64_BUNDLE_UI_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-ui.test.js
# tests 12 · pass 12 · fail 0 · skipped 0 · duration ≈3.59 s
```

- Chromium **161.0.8219.4**, headless, 1440×900 viewport (temporary 1440×2400 for the two screenshots), light theme; real `createApp({dbPath:':memory:', dataDir, autoStartScheduler:false})` + `serve` on port 0; all `SHALL_*` isolated/restored; temp dir removed in `finally`.
- **Phase A (fully real):** temp managed install 3.0.0 with bundle markers, local candidate 3.1.0; Settings → Updates & Versions; **Check now** → `available:true, staged:true`; **Preview update** → real `POST /api/v1/updates/preview` → HTTP 200 `{ok:false, code:'unsupported_app_bundle', consent:null, appBundleSafety:{scope:'managed_app_tree', reason:'info_plist', path:'Contents/Info.plist', requiredCapability:'signed_app_bundle_updater'}, gates:[appBundleSafety]}`. DOM: exact statement visible, banner `data-update-app-bundle-source="preview"`, `phase="blocked"`, scope/reason/path/capability visible, **all 2 Preview buttons disabled**, 0 `[data-update-action="apply"]`, 0 `[data-update-action="ask-install"]`, 0 `[data-update-confirm="install"]`, 1 `app-bundle` blocker, check enabled, **0 apply POSTs**, no `pending-consent.json`, app tree+install.json unchanged, owner-data note sha unchanged.
- **Phase B (status shape):** `context.route('**/api/v1/updates/status')` fetches the real server JSON and adds `appBundleSafety` + `gates` + `blockers` (the base backend does **not** emit this field — see limits); reload → Settings. DOM: exact statement, `data-update-app-bundle-source="status"`, check disabled, 0 preview/apply/install controls, details visible, no new POST after reload. Totals over the run: check POST 1, preview POST 1, **apply POST 0**, status GET 5.
- Final: real `engine.getStatus` version 3.0.0, revision 0, pendingConsent false, backupId null, backups 0, staging 0, candidate target never written, app snapshot + install.json byte-identical, owner data unchanged; 0 console errors, 0 page errors, 0 request failures, 0 server console messages.
- Evidence: `reports/evidence/v64-bundle-ui-2026-12-22.json` (`ok:true`, `startedAt 2026-12-22T08:31:32.776Z`, `finishedAt 2026-12-22T08:31:35.896Z`, Chromium version, status/preview shapes, request list, limits). Screenshots: `reports/screenshots/v64-bundle-ui-e2e-01-preview-refusal.png`, `reports/screenshots/v64-bundle-ui-e2e-02-status-blocked.png`.

### Existing tests + full suite

```bash
node --test --test-reporter=spec apps/local-runtime/test/v64-update-center-ui.test.js
# tests 22 · pass 22 · fail 0   (existing pure/controller/real-engine UI coverage unchanged)

node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
# tests 979 · pass 955 · fail 0 · cancelled 0 · skipped 24 · duration ≈243.2 s · exit 0
```

- The 24 skips are opt-in suites (including this new live test without `SHALL_V64_BUNDLE_UI_E2E=1`); the 11 new default tests ran inside the full suite.
- `node --check` on `updateCenter.js` and the new test: OK.
- The full-suite run rewrote the pre-existing `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side effect of `v64-app-bundle-updater.test.js`; it was restored with `git checkout --` before committing and is **not** part of this branch's commit.
- `git status` after the code commit: only the files listed in §1 (plus the untracked handoff doc until the docs commit).

## 4. Limits / not claimed

- **UI honesty only — still no signed app-bundle updater.** `scripts/shall-updates.mjs` is unchanged and still refuses bundle shapes with `unsupported_app_bundle`; D08 as an updater remains open. The banner says so explicitly.
- **Base backend status does not emit `appBundleSafety` yet.** At `69ed76f`, `getStatus()` / `GET /api/v1/updates/status` return no safety field. So in the shipped UI today the banner/disabled Preview appears **after the first refused preview** (source `preview`); the `status`-level banner requires the lead to make status carry `appBundleSafety` / `gates[]` / `blockers[]` (the normaliser already accepts all of those shapes — no further client change needed). This workstream did not edit `app.js`/`scripts/shall-updates.mjs` (out of scope).
- **Live Phase B uses a browser-level status patch** (`context.route` + real `route.fetch()`), because of the previous point; clearly recorded in the evidence `limits`. Phase A is unpatched real routes/engine.
- **Fail-closed interpretation:** `appBundleSafety:false` and any non-`ok:true` safety object block; an explicit `ok:true` does not. Reason/path strings are heuristic engine markers, bounded and escaped here — not re-validated against the filesystem.
- **No downloader/signer/codesign** is introduced or exercised; no installed `.app`, owner profile/data, network, credentials or real application-support directory is used. Every fixture is a fresh mkdtemp removed in `t.after`/`finally`.
- **Rollback stays available** when `status.backupId` exists (the engine guard leaves rollback untouched); channel switching also stays available. Only update check/preview/install/apply are disabled.
- **Check after a preview-level refusal stays enabled** (plain status) so the owner can re-check after fixing the tree; Check is disabled only when the status-level block is present.
- **No new CSS / no RTL/i18n strings**; the statement is English only, consistent with the detailed Settings copy. Live coverage is headless Chromium light theme 1440×900 (+1440×2400 screenshots) only; no screen reader, WKWebView, dark/high-contrast or physical keyboard pass. Markup/ARIA is unit-tested (alert banner, disabled native buttons, described controls).
- **No new state persistence**: the block is derived each render from `status`/`preview`; a page reload on a plain status forgets a preview-level refusal (the next preview re-refuses from the engine).

## 5. Integration notes for the Lead

- To light the banner immediately on Settings open for a real bundle install, extend `GET /api/v1/updates/status` (and/or `getStatus`) with the engine's safety decision in any of the accepted shapes, e.g. `appBundleSafety: {ok:false, code:'unsupported_app_bundle', scope, reason, path, target, requiredCapability:'signed_app_bundle_updater'}` or `gates:[{id:'appBundleSafety', ok:false, ...}]` / `blockers:[{gate:'appBundleSafety', ...}]`. No UI change is then required. Do **not** change `scripts/shall-updates.mjs` gate semantics in the UI branch.
- The new exports `APP_BUNDLE_DISABLED_STATEMENT`, `APP_BUNDLE_REQUIRED_CAPABILITY`, `normalizeAppBundleSafety` are additive; no existing export was removed or renamed.
- Keep the exact sentence in sync if a future signed app-bundle updater ships: replace the statement, banner guidance/blocker remedy, and the "disabled" action gating together; do not silently re-enable preview/apply while the `appBundleSafety` guard still refuses.

## 6. Reproduce

```bash
node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-ui.test.js
SHALL_V64_BUNDLE_UI_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-ui.test.js
node --test --test-reporter=spec apps/local-runtime/test/v64-update-center-ui.test.js
node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
```
