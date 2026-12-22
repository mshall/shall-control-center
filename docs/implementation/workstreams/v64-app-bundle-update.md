# V6.4 §8 D08 — can the update engine update a REAL packaged app tree?

**Status:** CHARACTERIZATION BUILT · FIXTURE_TESTED · **D08 NOT COMPLETE — the existing update engine is not an app-bundle updater**
**Worker:** `w138-app-bundle-update` · **Branch:** `swarm/v64-app-bundle-update` · **Base:** `625aeed9503dcd52ba7e42373713be5f82730cd5`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-app-bundle-update`
**Commit:** `79d24d59d401b8d90bbf5b227a29ae4df99f5a11` (test + evidence + this handoff)
**As of:** 2026-12-22 08:56 GST (Asia/Dubai)

> **Verdict (honest):** the current `scripts/shall-updates.mjs` engine + `/api/v1/updates/*` routes are a **content-file updater for a synthetic `<root>/app` tree**, not an app-bundle updater. A real installed `Shall Control Center.app` copy cannot be used as a root (`not_initialized`), and when its bundle tree is staged as `<root>/app` the preview is refused **`unsupported_symlink`** (30 symlinks: `node_modules/.bin`, workspace links). A symlink-free, ad-hoc-signed **minimal `.app`** can pass check → preview → apply for allowed `.js` content, but that **invalidates the code signature** (engine never re-signs and never refuses because the bundle is signed) and **never updates `Contents/Info.plist`/version**. Rollback restores the signed tree byte-identically and `codesign --verify` passes again; owner data is untouched throughout. **D08 cannot be marked complete; no product code was changed.**

## Scope files (new only)

| File | Purpose |
| --- | --- |
| `apps/local-runtime/test/v64-app-bundle-update-e2e.test.js` | **New** — opt-in characterization (`SHALL_V64_APP_BUNDLE_E2E=1`, default skip): real bundle copy refusal + minimal signed bundle content-only apply/signature invalidation/rollback + candidate constraint probes + static boundary. |
| `reports/evidence/v64-app-bundle-update-e2e-2026-12-22.json` | **New** — machine-readable evidence written by the passing opt-in run. |
| `docs/implementation/workstreams/v64-app-bundle-update.md` | **New** — this handoff / gap report. |

No product file, existing test, script, packaging helper, UI, package manifest/lockfile, migration or other workstream doc was touched; no merge or push. The installed app (`~/Applications/Shall Control Center.app`) is only read (APFS clone to temp); every root/candidate is a fresh `mkdtempSync(tmpdir())` removed in `t.after`; all `SHALL_*` env is cleared for the run and restored in `finally`. No server, port, network, owner profile or real application-support directory is used.

## 1. The answer in one table

| Question | Observed result | Consequence |
| --- | --- | --- |
| Can the `.app` directory itself be `SHALL_UPDATE_ROOT`? | `GET /api/v1/updates/status` → HTTP 200 `{ok:false, code:'not_initialized'}`; no `state/` was created in the copy. | The engine has no `.app`/bundle concept and no adoption/import path. |
| Can a real bundle copy be staged as `<root>/app` with a valid receipt + candidate? | `POST check` → `ok:true, available:true, staged:true`; `POST preview` → **`ok:false, code:'unsupported_symlink'`**, `consent:null`, only the `backup` gate false (`code:'unsupported_symlink'`), message names `Contents/Resources/runtime/node_modules/.bin/playwright-core`. | Full installed bundle has **30 symlinks**; backup inventory refuses symlinks. No consent token is ever issued → nothing can be applied. |
| Does the blocked flow corrupt anything? | App-tree snapshot digest identical before/after (`39e15582…3beb9`), install.json sha unchanged, `codesign --verify` still exit 0, owner data sha unchanged, no candidate target written, no pending consent, status version 3.1.0 / revision 0. | Current safe behaviour: fail closed, no corruption, data untouched. |
| What if the bundle tree is symlink-free (minimal signed `.app`)? | `check` → `preview` (all 5 gates true, 64-hex consent token) → `apply` → **ok**, two `.js` content targets written, `state/install.json` 3.0.0→3.0.1, revision 1, backup created. | The engine can rewrite **content files only**; this is not a bundle update. |
| Is the bundle version updated? | `Contents/Info.plist` untouched: `CFBundleShortVersionString` stays **3.0.0**; `.plist` target is refused `unsafe_artifact_target`. | Engine version (`install.json`) and bundle version diverge; a real version bump is impossible with the allow-list. |
| What happens to the ad-hoc signature? | After apply `codesign --verify --deep --strict` exits **1** — “a sealed resource is missing or invalid” (file modified/added). `_CodeSignature/CodeResources` and `CodeDirectory` sha are byte-identical before/after → **no re-sign**. The apply was **not refused**. | Engine neither verifies, preserves nor re-signs an app signature. It silently leaves the bundle unverifiable. |
| Does rollback make it good again? | `POST rollback {confirm:true}` → ok, 3.0.1→3.0.0, `restoredFiles:8`, revision 2; app-tree snapshot digest equals the initial digest; `codesign --verify` exits 0 again; added file gone; data sha unchanged. | Rollback is byte-exact and restores the original seal; data safety is intact. |
| Can a candidate carry a signature? | A manifest with an extra `signature` field → `ok:false, code:'manifest_schema_invalid'`; `PAYLOAD_EXTENSIONS` has no `.plist` and no extensionless targets. | No candidate signature/notarization model; launcher/native host/bundled Node (`Contents/MacOS/Shall`, `Contents/Helpers/node`, `…/MacOS/ShallHost`) are not addressable. |
| Does any engine code know about signing? | `scripts/shall-updates.mjs` (sha `0c1727af…e4bfb`) contains no `codesign`, `_CodeSignature`, `CFBundle` or `Info.plist` text. | The engine cannot preserve or re-sign a real app bundle. |

## 2. What the opt-in test actually does (real values from evidence)

Run `SHALL_V64_APP_BUNDLE_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-update-e2e.test.js` on macOS.
The test uses the real installed Stable app (`~/Applications/Shall Control Center.app`, `com.shall.controlcenter.personal`, version **3.1.0**, channel stable, `Signature=adhoc`: **1,474 files / 30 symlinks / 1,923 entries**). It copies the app with APFS `cp -cR` (clonefile, temp path only).

### Phase 1 — real packaged app copy (refused, no corruption)

- `status` on the `.app` copy → `{ok:false, code:'not_initialized'}`; no `state/` created.
- After an engine `initializeInstall` receipt at root and the real bundle copy moved to `<root>/app`:
  - candidate `3.1.1-c55eb797e95e` (manifest sha `c55eb797…9ee5`, target `Contents/Resources/runtime/app-bundle-update-probe.js`) → `check` `ok:true, available:true, staged:true, kind:'upgrade'`.
  - `preview` → `ok:false, code:'unsupported_symlink'`, `consent:null`. Gates: candidate ✓, compatibility ✓, activeTasks ✓, disk ✓, **backup ✗ `unsupported_symlink`**; message names the first symlink.
  - `apply` with a fabricated token → `consent_required`; no `pending-consent.json` exists.
  - `status` → version **3.1.0**, revision 0, `pendingConsent:false`, `activeTasks:0`, candidate still staged.
  - app-tree snapshot digest before = after = `39e15582933dcdba6456212ed20f8ce9fc448614fdd9ec790b14d1174df3beb9`; install receipt sha unchanged; `codesign --verify` still exit 0; owner data sha `4cbab149…3b5c16` unchanged; candidate target absent.

This is the **safe current behaviour**: a real bundle copy cannot be damaged because the preview blocks before consent/apply.

### Phase 2 — symlink-free minimal signed bundle (content-only apply works; signature breaks)

Fixture: the repo template `packaging/macos/Shall Control Center.app` (`Info.plist` 3.0.0, `Contents/MacOS/Shall` launcher, `Shall.icns`) + one runtime content file `Contents/Resources/runtime/apps/local-runtime/src/appBundleFixture.js`; **ad-hoc signed by the test** with `codesign --force --timestamp=none --sign -`. The test writes that signed tree through the engine's own `initializeInstall` (all file bytes preserved, launcher mode restored 0755) so the install receipt's file hashes match exactly (8 files) and `codesign --verify` is 0 before the update.

- candidate `3.0.1-afb9372fed97` (manifest `afb9372f…e803`), targets:
  - modify `Contents/Resources/runtime/apps/local-runtime/src/appBundleFixture.js`
  - add `Contents/Resources/runtime/apps/local-runtime/src/appBundleAdded.js`
- `GET status` → 3.0.0, revision 0, activeTasks 0. `check` → available 3.0.1. `preview` → **ok:true**, gates `candidate, compatibility, activeTasks, disk, backup` all true, consent token 64-hex, `autoInstall:false`.
- `apply` → `ok:true`, from **3.0.0** → **3.0.1**, appliedFiles both targets, `dataPreserved:true`, revision 1, dataSchema 1, backup `backup-bbe22fcdfcbe`.
  - Exactly two content paths changed (one modified, one added); `install.json` version 3.0.1; backup receipt + backed-up owner data exist.
  - `Contents/Info.plist` byte-identical; `plutil CFBundleShortVersionString` still **3.0.0** → version divergence.
  - `codesign --verify --deep --strict` **exit 1** with “a sealed resource is missing or invalid” (added and modified file listed); `_CodeSignature/CodeResources` + `CodeDirectory` sha unchanged; `Signature=adhoc` still; **`reSigned:false`, `engineRefusedToApply:false`**.
  - app tree digest `0ac142a3…41a7` → `fa67eb57…4956d`; owner data sha unchanged.
- `POST rollback {confirm:true}` → `ok:true`, 3.0.1 → 3.0.0, `dataPreserved:true`, `restoredFiles:8`, revision 2.
  - snapshot digest is back to `0ac142a3…41a7` (byte-identical incl. modes); added file gone; initial content restored; **`codesign --verify` exit 0** again; backup retained; `pendingConsent:false`; owner data sha unchanged.

### Phase 3 — candidate constraints that block a real bundle update

All through `POST /api/v1/updates/check` (`sourceDir` under the configured local source), real responses:

| Probe | Manifest intent | Engine code |
| --- | --- | --- |
| `reject-launcher` | target `Contents/MacOS/Shall` | `unsafe_artifact_target` (no content extension) |
| `reject-plist` | target `Contents/Info.plist` (version bump) | `unsafe_artifact_target` (`.plist` not in `PAYLOAD_EXTENSIONS`) |
| `reject-executable` | allowed `.js` target but source file mode 0755 | `artifact_executable` |
| `reject-signature-field` | extra top-level `signature` | `manifest_schema_invalid` (strict schema, signature is not modelled) |

After the probes: status still 3.0.0 / revision 2, staged candidates still exactly the one valid candidate, app snapshot digest unchanged. None were staged.

### Phase 4 — static boundary

`scripts/shall-updates.mjs` sha `0c1727af6b1c912875216ef506c64794706f9c58ddc190195bcff686617e4bfb`; `codesign|_CodeSignature|CFBundle|Info.plist` all absent; `PAYLOAD_EXTENSIONS` contains no `.plist` and no extensionless target (the list is `.js .mjs .cjs .json .map .md .txt .css .html .svg .png .jpg .jpeg .webp .ico`).

## 3. Exact gaps found (defect report — product NOT edited)

1. **`app-bundle-updater-not-implemented`** — the engine layout is `<root>/app` + `<root>/state/install.json` + `<root>/data`; a `.app` directory is not a recognized root (`not_initialized`) and there is no adopt/import API for an existing bundle tree. A test fixture (`initializeInstall` + replace `app/` or write a signed tree via the `files` map) is not a product path.
2. **`real-bundle-symlinks-block-preview`** — a real packaged app contains symlinks (`node_modules/.bin/playwright-core`, `node_modules/.bin/qrcode`, `node_modules/@shall/*` workspace links, … 30 total). `inventoryTree` throws `unsupported_symlink`; preview cannot be ready and `apply` can never get a consent token. Engine backup/copy/inventory would need either symlink handling or a designed refusal that still lets a bundle update proceed; today it simply blocks all real bundles.
3. **`bundle-version-and-identity-not-updated`** — apply bumps `state/install.json` only; `Contents/Info.plist` `CFBundleShortVersionString`/`CFBundleVersion` is never touched and `.plist` targets are invalid. No path exists to update the launcher (`Contents/MacOS/Shall`), native host (`Contents/MacOS/ShallHost`), bundled Node (`Contents/Helpers/node`) or the icon. A real bundle update needs bundle-aware rules for these files.
4. **`ad-hoc-signature-invalidated-no-resign`** — after a content-only apply the existing ad-hoc signature is invalid (`codesign --verify --deep --strict` exit 1: “a sealed resource is missing or invalid”), the seal files are unchanged (no re-sign) and the engine does not refuse a signed bundle. A real implementation must verify the input bundle, replace/update `_CodeSignature/CodeResources`, re-sign (ad-hoc or Developer ID) after the swap, and fail closed + rollback if verification fails; or explicitly refuse signed bundles. None exists.
5. **`no-candidate-signature-model`** — strict manifest rejects an extra `signature` field (`manifest_schema_invalid`); no signature/notarization verification or trust distribution exists (the v64-updates doc already says the token is a keyless accident guard). This is consistent with the existing honest threat-boundary note but is a hard blocker for shipping app-bundle updates.
6. **Safety is intact for the blocked paths** — phase 1 shows fail-closed preview with zero app/tree/receipt/data/signature changes; phase 2 shows byte-exact rollback restoring signature validity and owner data unchanged. Those are the only D08-safe claims; **do not claim D08 complete**.

## 4. Verification (run 2026-12-22 from the worktree root)

```bash
node --check apps/local-runtime/test/v64-app-bundle-update-e2e.test.js
node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-update-e2e.test.js
# default: tests 1 · pass 0 · fail 0 · skipped 1  (opt-in env not set)

SHALL_V64_APP_BUNDLE_E2E=1 node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-update-e2e.test.js
# tests 1 · pass 1 · fail 0 · skipped 0 · duration ≈2.6 s  (Node v24.15.0, macOS arm64)

node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
# tests 863 · pass 844 · fail 0 · cancelled 0 · skipped 19 · duration ≈152.2 s · exit 0
```

- The full local-runtime run includes this file's default skip (one of the 19 opt-in skips: `SHALL_V64_APP_BUNDLE_E2E=1`). All existing update tests (`v64-updates.test.js`, `v65-plugin-update-api.test.js`, `v64-updates-apply-e2e.test.js` default) passed.
- Evidence: `reports/evidence/v64-app-bundle-update-e2e-2026-12-22.json` (`ok:true`, `verdict` GAP, started `2026-12-22T04:59:41.351Z` / finished `04:59:43.691Z` UTC; phases `realPackagedApp`, `minimalSignedBundle`, `candidateSignatureRejections`, `staticConstraints`, `gaps`, `limits`).
- No live server, port, network, owner profile, credentials, or real application data was used. `SHALL_V64_APP_BUNDLE_E2E_EVIDENCE` overrides the default evidence path for local experiments; the committed evidence is from the default path.

## 5. Limits / not claimed

- **Characterization only.** No product fix was attempted (out of the assigned file scope). D08 requires a separate bundle-updater design covering: bundle-relative layout, symlink policy, `Info.plist` version/build changes, launcher/native binary handling, pre/post `codesign --verify`, re-sign (or explicit refusal), and a candidate signature trust model.
- The real installed app is only read/copied; it was built `sourceCommit 625aeed` (3.1.0, ad-hoc, not notarized). The `.app` was not launched and no `~/Library/Application Support` state was used.
- The phase-2 minimal bundle is the repo template (Info.plist 3.0.0 / launcher / icon) plus one runtime file, signed ad-hoc by the test. It is not the full runtime and is not notarized. It is a **minimal bundle shape**, not a claim about the full DMG; the real full bundle is exercised in phase 1.
- Phase 2's managed receipt is a fixture (`initializeInstall` with the signed bytes, then launcher mode restored). The engine has no adopt API; this is not a supported product workflow.
- `codesign`/`plutil` are macOS-only; the opt-in run fails clearly on non-macOS rather than claiming a pass; the default run skips.
- Crash-mid-swap/recovery, failure budget, consent/token handling and cross-data-schema rollback are covered by `v64-updates.test.js`; not re-tested here. No payload content is executed.
- Candidate `releasedAt` is fixed (`2026-12-22T00:00:00.000Z`); the mount/test env date may vary. The engine's `now` is the real clock in the HTTP routes (no `--now` override in the API), so evidence timestamps are run-time values.
- The evidence includes a bounded `codesign` error tail with temp paths; no secrets/tokens are recorded (consent token is only asserted by shape and never written to evidence).
