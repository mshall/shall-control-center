# V6.4 §8 D08 — Updates status emits `appBundleSafety` so Settings opens already app-bundle-blocked

**Status:** BUILT · FIXTURE_TESTED · VERIFIED_TEST (real HTTP status route on temp roots + opt-in live Chromium + full local-runtime suite) · **D08 is still NOT a real app-bundle updater**
**Worker:** `w172-bundle-status` · **Branch:** `swarm/v64-bundle-status` · **Base:** `63c39bb73d04f36c970bd488db56dc238e1a2dea`
**Worktree:** `.worktrees/worker-172-bundle-status`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-bundle-status`
**Code commit:** `36592fe5f1514309b5e146ec5562def9d1080a60` (engine helper, status route, tests, refreshed evidence, screenshots) · this handoff follows in a docs-only commit on the same branch
**As of:** 2026-12-22 12:49 GST (Asia/Dubai)

> **Verdict (honest):** `GET /api/v1/updates/status` now carries the same `appBundleSafety` decision the update engine uses at preview/apply whenever the managed install root is macOS-bundle-shaped. The existing Update Center normaliser already accepts that field, so opening Settings → Updates & Versions now shows **"App bundle updates are disabled in this build — a signed app-bundle updater is required"** immediately, with **Check now disabled** and **no Preview / Install / Apply control**, before any check or preview. Plain content roots get the previous response shape with no new field. Reading status performs **no file/state mutation**. This closes the w171 status gap; it is still UI honesty around the fail-closed guard, **not** a signed app-bundle updater.

## 1. Changed files (scope only)

| File | Change |
| --- | --- |
| `scripts/shall-updates.mjs` | Extracted the managed-install half of `detectAppBundleRefusal()` into one shared `detectManagedAppBundleRefusal(l)` (same markers/messages; candidate-target loop unchanged, still only in preview/apply). Added exported read-only `appBundleSafetyForRoot({ root })` returning `appBundleSafetyView(refusal)` (or `null` for a plain/missing/uninitialized root). No new detection logic, no new marker. |
| `apps/local-runtime/src/app.js` | Imports `appBundleSafetyForRoot as getUpdateAppBundleSafety`; `GET /api/v1/updates/status` computes the status once, and when `status.ok === true` merges `appBundleSafety` **only when non-null** (`...(appBundleSafety ? { appBundleSafety } : {})`). No other route or client file changed. |
| `apps/local-runtime/test/v64-bundle-status.test.js` | **New** — 5 default-run tests: real HTTP status route on a bundle temp install vs real preview refusal; plain-root no-field positive control; managed-root markers (`.app` root path, top-level `Vendor.app` dir); `candidate_target` stays preview-only; static boundary (shared detector, no duplicated scanning, helper body has no writes/lock/recovery). |
| `apps/local-runtime/test/v64-bundle-ui.test.js` | Live E2E (still opt-in `SHALL_V64_BUNDLE_UI_E2E=1`) updated: no `context.route` / status patch; observes the real status-sourced banner on Settings open and after reload, Check disabled, zero Preview/Install/Apply controls, 0 check/preview/apply POSTs; screenshots renamed; waits for the unrelated Settings adapter probe to settle before reload so navigation cannot abort it. Default-run tests otherwise unchanged (one assertion message clarified: direct `engine.getStatus` still has no field; the HTTP route adds it). |
| `reports/evidence/v64-bundle-ui-2026-12-22.json` | **Refreshed** by the passing real-status live run (`ok:true`, 2026-12-22T08:44:49.456Z → 08:44:52.710Z). |
| `reports/screenshots/v64-bundle-ui-e2e-01-status-blocked-open.png` | **New** — real card on Settings open, banner `source="status"`, Check now disabled, no Preview/Install control. |
| `reports/screenshots/v64-bundle-ui-e2e-02-status-blocked-reload.png` | **New** — same after a real reload. |
| `reports/screenshots/v64-bundle-ui-e2e-01-preview-refusal.png`, `v64-bundle-ui-e2e-02-status-blocked.png` | **Removed** — w171 screenshots of the preview-refusal flow / browser-patched status (superseded; the real status path never reaches preview). The earlier handoff `v64-bundle-ui.md` still links these two historical names. |
| `docs/implementation/workstreams/v64-bundle-status.md` | **New** — this handoff. |

`updateCenter.js`, `v3-client.js`, `v3-style.css`, policy/manifest/lockfile/migrations and other workstream docs were **not** edited. No merge, rebase or push.

## 2. Status route contract

`GET /api/v1/updates/status` = previous body (`getStatus({root})` spread + `activeTasks`) plus, **only when** `status.ok === true` **and** `appBundleSafetyForRoot({root})` is non-null:

```json
"appBundleSafety": {
  "ok": false,
  "code": "unsupported_app_bundle",
  "scope": "managed_app_tree",
  "reason": "info_plist",
  "path": "Contents/Info.plist",
  "target": null,
  "requiredCapability": "signed_app_bundle_updater"
}
```

- Same object shape/values as `previewUpdate().appBundleSafety` for a managed-tree refusal (`ok:false, code, scope, reason, path, target:null, requiredCapability`), produced by the same `appBundleSafetyView()` and the same `detectManagedAppBundleRefusal()` decision. **No `gates`/`blockers` are added at status** — the existing `updateCenter.js` normaliser reads `appBundleSafety` directly (verified live).
- Scopes from the shared managed-install detector: `managed_app_tree` (markers under `<root>/app`, including `Info.plist`, `_CodeSignature`, `Contents/MacOS|Frameworks|Helpers|Library`, `*.app|framework|bundle|dylib|xpc|appex`) and `managed_root` (`.app` path segment, `<root>/Contents/*` bundle markers, top-level `*.app` directory). Reasons are the engine's existing ones (`info_plist`, `code_signature_directory`, `bundle_or_library_path`, `contents_*`, `root_path_is_app_bundle`, `root_contains_app_bundle_directory`, `bundle_scan_failed`).
- **Not a block:** a plain content root (no field at all — `Object.hasOwn(body,'appBundleSafety') === false`), an uninitialized/missing root (`status.ok === false`, route returns the raw engine error as before, no field), and any explicit candidate-only bundle target.
- **`candidate_target` stays preview/apply-only:** status has no candidate manifest, so it reports only managed-install safety. A plain root with a bundle-target candidate still returns no status field; preview refuses with `scope:'candidate_target'` (covered by the new test and existing `v64-appbundle-refuse` suite). The UI's preview-level refusal path from w171 is unchanged for that case.
- **Fail closed:** an unexpected scan exception inside the helper returns the same `unsupported_app_bundle` view with `scope:'managed_root', reason:'bundle_scan_failed'`. Scan failures already returned `bundle_scan_failed` from the engine markers.
- **Read-only:** `appBundleSafetyForRoot` does only `resolve`/`existsSync`/`lstatSync`/`readdirSync`; it takes no lock, runs no journal recovery and writes nothing. The route still calls the pre-existing `getUpdateStatus` (unchanged: it acquires/releases the install lock and may recover a pre-existing journal as before). New tests snapshot the **whole install root** (content + mode, app/data/state/candidates) before and after a status GET and assert it is byte+mode identical; no consent/backups/staging/candidate writes.

## 3. Verification evidence

Environment: Node v24.15.0, macOS arm64, worktree at base `63c39bb` + code commit `36592fe`.

### New default-run suite — 5/5 pass

```bash
node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-status.test.js
# tests 5 · pass 5 · fail 0 · skipped 0 · duration ≈0.70 s
```

| # | Test | Pins |
| --- | --- | --- |
| 1 | bundle temp install: status route vs real preview | real `createApp` + `initializeInstall` bundle marker files; `GET /api/v1/updates/status` 200 `ok:true` + exact `appBundleSafety` (scope `managed_app_tree`/`info_plist`/`Contents/Info.plist`/`target:null`/`signed_app_bundle_updater`), no `gates`/`blockers`; whole-root digest unchanged by the status read; no pending consent/backup/staging; owner data sha unchanged; `normalizeStatus(body).appBundleSafety` matches; `appBundleSafetyForRoot({root})` deep-equals preview's real `appBundleSafety` after `POST check` → `POST preview` (`consent:null`, code `unsupported_app_bundle`); later status still reports the same view |
| 2 | plain content root | status has **no** `appBundleSafety`/`gates`/`blockers` keys and no `unsupported_app_bundle`/`signed_app_bundle_updater` text; `normalizeStatus(...).appBundleSafety === null`; helper returns null; whole-root digest unchanged; plain preview still `ok:true` with the unchanged 5 gates `[candidate, compatibility, activeTasks, disk, backup]` and `appBundleSafety === undefined` |
| 3 | managed-root markers | initialized root inside `Shall Control Center.app` → `managed_root/root_path_is_app_bundle`; plain-named root + top-level `Vendor.app/` → `managed_root/root_contains_app_bundle_directory` path `Vendor.app`; both status route + direct helper, both status reads read-only |
| 4 | candidate-only bundle target | plain root + candidate targeting `Vendor.app/Resources/runtime/feature.js`: status `ok:true` with no `appBundleSafety`; check stages; preview `ok:false` `unsupported_app_bundle` `scope:'candidate_target'` `target` named; direct `previewUpdate()` deep-equals the route safety |
| 5 | static boundary | app.js imports the engine export and merges the field only when non-null; app.js contains no `bundlePathMarker`/`scanAppTreeForBundle`/`managedRootBundleMarker`/`BUNDLE_PATH_RE`/`_CodeSignature`/`signed_app_bundle_updater`/`unsupported_app_bundle`; engine has one `detectManagedAppBundleRefusal`, called by `detectAppBundleRefusal` and by the new helper; helper body has no write/lock/recovery identifiers |

### Opt-in live Chromium — 12/12 pass (fully real status, no interception)

```bash
SHALL_V64_BUNDLE_UI_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-ui.test.js
# tests 12 · pass 12 · fail 0 · skipped 0 · duration ≈3.29 s
```

- Chromium **161.0.8219.4**, headless, 1440×900 viewport (1440×2400 temporary for screenshots), light theme; real `createApp({dbPath:':memory:', dataDir, autoStartScheduler:false})` + `serve` port 0; temp bundle-shaped managed install 3.0.0 and local candidate 3.1.0; all `SHALL_*` isolated/restored; temp dir removed in `finally`.
- **No status patch / no `context.route`.** A Node-side `GET /api/v1/updates/status` probe asserted the real body `appBundleSafety` `{ok:false, code:'unsupported_app_bundle', scope:'managed_app_tree', reason:'info_plist', path:'Contents/Info.plist', target:null, requiredCapability:'signed_app_bundle_updater'}` (recorded as `statusSafety` in the evidence).
- **On Settings open:** banner `[data-update-app-bundle="disabled"][data-update-app-bundle-source="status"]` appears immediately; exact statement visible; `data-update-app-bundle-disabled="true"`, `data-update-phase="blocked"`; details show `managed_app_tree`, `info_plist`, `Contents/Info.plist`, `signed_app_bundle_updater`; **Check now disabled**; **0 Preview buttons (`previewDisabled:[]`, `previewEnabledCount:0`)**, 0 `apply`, 0 `ask-install`, 0 confirm; **POST totals 0** (`check` 0, `preview` 0, `apply` 0); browser status GET 1.
- **After reload:** same banner / disabled state / details; browser status GET increments (2 total); all POST counts still 0.
- **Final invariants:** real `engine.getStatus` 3.0.0 / revision 0 / pendingConsent false / backupId null; backups 0; staging 0; candidate target `app/lib/feature.js` absent; app tree + install.json snapshot unchanged; owner data sha unchanged; 0 console errors, 0 page errors, 0 request failures, 0 server console messages. (The `openSettings` helper now waits for the unrelated `/api/v1/plugins/adapters/status` Settings probe before any reload; the earlier aborted-GET failure was test navigation aborting that probe, not an app error.)
- **Evidence:** `reports/evidence/v64-bundle-ui-2026-12-22.json` — `ok:true`, `startedAt 2026-12-22T08:44:49.456Z`, `finishedAt 2026-12-22T08:44:52.710Z`, `branch swarm/v64-bundle-status`, `baseCommit 63c39bb…`, `checks.statusBlockOnOpen`, `checks.statusBlockAfterReload`, `checks.final` (`applyPosts 0, previewPosts 0, checkPosts 0, statusGets 2, consoleErrors 0, pageErrors 0, requestFailures 0, serverConsoleMessages 0`), `updateRequests` = two `GET /api/v1/updates/status` only, screenshots list = the two new files.
- **Screenshots:** `reports/screenshots/v64-bundle-ui-e2e-01-status-blocked-open.png`, `reports/screenshots/v64-bundle-ui-e2e-02-status-blocked-reload.png` (both 1440×2400). The two old w171 screenshots were removed (superseded).

### Existing update suites + full local suite

```bash
node --test --test-reporter=spec \
  apps/local-runtime/test/v64-bundle-status.test.js \
  apps/local-runtime/test/v64-bundle-ui.test.js \
  apps/local-runtime/test/v64-appbundle-refuse.test.js \
  apps/local-runtime/test/v65-plugin-update-api.test.js \
  apps/local-runtime/test/v64-update-center-ui.test.js \
  apps/local-runtime/test/v64-updates.test.js
# tests 74 · pass 73 · fail 0 · skipped 1 · duration ≈7.33 s
# (the 1 skip is the opt-in live test without SHALL_V64_BUNDLE_UI_E2E=1)

node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-ui.test.js
# tests 12 · pass 11 · fail 0 · skipped 1

node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
# tests 996 · pass 972 · fail 0 · cancelled 0 · skipped 24 · duration ≈199.7 s · exit 0
```

- The 24 full-suite skips are pre-existing opt-in suites; the 5 new default tests ran inside the full suite; the live E2E skipped without the env flag.
- `node --check` on `scripts/shall-updates.mjs`, `apps/local-runtime/src/app.js`, and both test files: OK. `git diff --check`: OK.
- The full-suite run again rewrote the pre-existing `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a test side effect; it was restored with `git checkout --` and is **not** part of this branch's commit.
- Working tree after the code commit: only the files in §1 (then the untracked handoff doc until the docs commit).

## 4. Limits / not claimed

- **Still no signed app-bundle updater.** `scripts/shall-updates.mjs` still refuses bundle shapes with `unsupported_app_bundle` at preview/apply; the helper only reports the same managed-install decision early. D08 as an updater remains open.
- **Status only sees managed-install markers**, not candidate targets (no manifest in status). Candidate-target refusals still surface at preview (source `preview` in the UI). A plain root + bundle-target candidate will not show the banner on Settings open.
- **`getStatus()` itself is unchanged**; the `appBundleSafety` field is added by the HTTP route only. Direct engine callers (CLI, `engineBackedController` in `v64-bundle-ui.test.js`, engine-only tests) keep the old status shape. The route is the single source for the app UI (which goes through `/api/v1/updates/status`).
- **Status read is not zero-syscall and not lock-free end-to-end:** the pre-existing `getUpdateStatus()` lock/recovery semantics are unchanged; the new helper adds only readdir/lstat reads. No persistent file/state change from a normal status read (asserted by whole-root digest).
- **Fail-closed scan error** maps a helper exception to `scope:'managed_root', reason:'bundle_scan_failed'` (no path). Existing engine scan failure marker behaviour is unchanged and its own tests still pass.
- **Live coverage** is headless Chromium light theme 1440×900 (+ 1440×2400 screenshots) only; no screen reader, WKWebView, dark/high-contrast or physical keyboard pass. The status block renders Check now disabled and no Preview control; the "disabled Preview/Install" state is covered by the w171 default-run unit tests and the client controller/reducer (unchanged), not by clicking absent E2E buttons.
- **No new CSS / no client change**; English statement only, consistent with existing Settings copy. No downloader/signer/codesign introduced; no installed `.app`, owner profile/data, network, credentials or real application-support directory used.
- **Screenshot rename is not retroactive:** the earlier `v64-bundle-ui.md` links `v64-bundle-ui-e2e-01-preview-refusal.png` / `-02-status-blocked.png`, which this branch removes as superseded. The refreshed evidence JSON no longer describes the browser-patched run. Lead may add a pointer/note in the earlier doc during integration if desired.

## 5. Integration notes for the Lead

- Merge order: `swarm/v64-bundle-ui` (already in base `63c39bb`) → this branch. No client file touched; the existing `updateCenter.js` normaliser/first-render wiring accepts `appBundleSafety` from status (proved by the live run).
- Contract: the only new public engine export is `appBundleSafetyForRoot({root})`; it is additive. The internal refactor `detectAppBundleRefusal` → `detectManagedAppBundleRefusal` preserves exact refusal objects/messages for preview/apply (v64-appbundle-refuse suite green).
- If a future signed app-bundle updater ships, change the helper/route and the UI statement/gating together; do not remove the status field while the guard still refuses.

## 6. Reproduce

```bash
node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-status.test.js
SHALL_V64_BUNDLE_UI_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-bundle-ui.test.js
node --test --test-reporter=spec apps/local-runtime/test/v64-appbundle-refuse.test.js apps/local-runtime/test/v65-plugin-update-api.test.js apps/local-runtime/test/v64-update-center-ui.test.js apps/local-runtime/test/v64-updates.test.js
node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
```
