# V6.5 — Playwright local adapter is live-verified from the default repo runtime

**Status:** BUILT · LIVE_VERIFIED (default npm-installed runtime, this macOS machine) · not merged
**Branch:** `swarm/v65-playwright-live` · **Base:** `5dfb40a` · **Worktree:** `.worktrees/worker-75-playwright-live` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, npm 11.12.1
**Owner:** worker `w75-playwright-live` (report to lead / Integrator; this worker never merges or pushes)
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v65-playwright-live`

> **Headline:** `playwright-core@1.66.1` is now an exact, installed dependency of the repo (root + `@shall/shall-plugins` manifest + lockfile). With `npm ci` and no `playwrightModulePath` / `playwrightExecutablePath` override, `createPlaywrightAdapter()` resolves the hoisted module, finds cached Chromium revision 1260, and runs a real local HTTP probe (HTTP 200, title, text, console error, PNG screenshot) plus a temp `file://` probe. Catalog verification for Playwright flips to **Live verified**: live count is now **5 / 40** (`git`, `sqlite`, `docker`, `ollama`, `playwright`); configuration-required is **35 / 40** (the 33 SaaS entries + `kubernetes` + `blender`).

## Files changed (scope approved by lead)

| File | Change |
| --- | --- |
| `package.json` | Root `dependencies` adds `"playwright-core": "1.66.1"` (exact). |
| `packages/shall-plugins/package.json` | Direct consumer `@shall/shall-plugins` declares the same exact `playwright-core` dependency. |
| `package-lock.json` | `packages[""]` + `packages["packages/shall-plugins"]` dependencies gain the pinned entry; new `node_modules/playwright-core` block (`1.66.1`, registry tarball URL, sha512 integrity, bin `playwright-core`, license Apache-2.0). No other lock package changed. |
| `packages/shall-plugins/src/catalog.js` | `VERIFICATION.playwright` changes from `configV(...)` to `liveV(...)` with the default-runtime evidence; catalog `asOf` constant is unchanged (see limits). |
| `packages/shall-plugins/test/v65-catalog.test.js` | Expected live ids add `playwright`; counts 4/36 → 5/35 in the verification test and live-status filter test. |
| `packages/shall-plugins/test/v65-local-adapters.test.js` | Playwright policy test now exercises the missing-module path deterministically through the adapter's existing `loadModule: async () => null` injection hook instead of assuming the repo has no playwright-core; all approval/scheme/credential/screenshot-dir policy assertions and the bad-configured-module-path case are kept. |
| `apps/local-runtime/test/v65-playwright-live.test.js` | **New.** 4 tests: manifest+lock pin and installed version; real default-runtime HTTP probe; real default-runtime `file://` probe; catalog honesty (5 live ids). |
| `apps/local-runtime/test/v65-plugins-ui.test.js` | Snapshot count assertions only: 5 live / 35 configuration-required, `Live verified 5 · Configuration required 35`, ready ids add `playwright`, invoke/setup intent counts 5/35. |
| `apps/local-runtime/test/v65-live-ui-e2e.test.js` | Snapshot note regexes only: `Live verified 5`, `Configuration required 35`. |
| `docs/implementation/workstreams/v65-playwright-live.md` | This handoff. |

No change to `packages/shall-plugins/src/local-adapters.js` (no adapter code change was needed), no change to other adapters, no merge/push.

## Dependency choice and resolution path

- **Pinned version:** `playwright-core@1.66.1` exact. Its `browsers.json` expects Chromium revision **1260**; the already-cached `~/Library/Caches/ms-playwright/chromium-1260` (and `chromium_headless_shell-1260`) matches. The previously cached `playwright-core@1.66.0` expects revision **1259**, which is not cached — that is why 1.66.1 was chosen and why the pin is exact (a caret could drift to a revision whose browser is absent).
- **Why both manifests:** `@shall/shall-plugins` is the module that actually calls `createRequire(import.meta.url).resolve('playwright-core')` in `local-adapters.js`, so it declares the dependency directly. npm workspaces hoist the single copy to root `node_modules`; the root manifest declares the same exact pin so a root `npm ci` always installs it for the local runtime. `npm ls playwright-core` shows `@shall/shall-plugins → playwright-core@1.66.1 deduped` and root `playwright-core@1.66.1`.
- **Install:** `npm ci` from the worktree root → `added 60 packages, audited 89 packages, found 0 vulnerabilities`. No browser download happens (playwright-core ships no browser binaries and runs no browser-fetch postinstall).
- **Resolution with no config:** `createPlaywrightAdapter().healthCheck({})` returns
  `{ ok: true, data: { available: true, moduleSource: "runtime", chromiumInstalled: true, executableSource: "playwright-default" } }`.
  `chromium.executablePath()` → `~/Library/Caches/ms-playwright/chromium-1260/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`.

## Live evidence (this macOS machine, 2026-12-22)

The new test uses only approval context (`approvedOrigins`, `approvedRoots`, `screenshotDir`) — **no** `playwrightModulePath` and **no** `playwrightExecutablePath`.

| Check | Observed |
| --- | --- |
| Default health | `ok:true`, `moduleSource:"runtime"`, `chromiumInstalled:true`, `executableSource:"playwright-default"`. |
| Real local HTTP page | Ephemeral `127.0.0.1` server; `invokeAdapter(adapter,'run',{ url, timeoutMs:20000, screenshot:true }, ctx)` → `ok:true`, `status:200`, `title:"Shall Playwright Live Probe"`, `textExcerpt` contains `probe ok`, `consoleErrors` contains `probe console error`, `pageErrors:[]`, `blockedRequests:0`, `meta.moduleSource:"runtime"`, `meta.headless:true`. |
| Screenshot | PNG written inside `ctx.screenshotDir`; file exists, starts with PNG magic `89504e470d0a1a0a`, size > 1000 bytes. |
| Temp `file://` page | Temp `probe.html` inside `approvedRoots` → `ok:true`, `title:"Shall Playwright File Probe"`, `textExcerpt` contains `file probe ok`, `consoleErrors` contains `file probe console error`, PNG screenshot written. |
| Policy | Unapproved `https://example.org/` → `policy_denied`; `file://` outside `approvedRoots` → `policy_denied`. |
| Catalog | `playwright.verification.state === "live-verified"`, `liveVerified:true`; live ids `['docker','git','ollama','playwright','sqlite']`; counts 5 live / 35 configuration-required. |

System Chrome (`/Applications/Google Chrome.app`, 159.0.8154.113) is installed but the adapter's default path does not auto-select it; `ctx.playwrightExecutablePath` remains the explicit override for a system binary. No adapter edit was made (out of the approved file scope; not needed on this machine).

## Test results

```bash
# worktree root
npm ci
# apps/local-runtime
node --test test/v65-playwright-live.test.js
# tests 4 · pass 4 · fail 0 · skipped 0

# packages/shall-plugins
node --test test/*.test.js
# tests 62 · pass 61 · fail 0 · skipped 1  (the pre-existing opt-in env-configured probe;
#   superseded by the new default-runtime live test — not skipped for browser absence)

# apps/local-runtime
node --test test/*.test.js
# tests 525 · pass 522 · fail 0 · skipped 3  (pre-existing conditional/opt-in skips;
#   new file has 0 skips)
```

The new test's browser-backed cases skip **only** when the default health check fails with `code:"missing_tool"`, `details.moduleSource:"runtime"` and a browser-binary message (i.e. `playwright-core` resolved from the repo but the Chromium cache is genuinely absent). A missing dependency/manifest/lock failure is a test failure, never a skip. The skip message documents the install command below.

## Fresh-machine prerequisite and limits

1. **Browser binaries are not in the repo.** After `npm ci`, a machine without the Playwright browser cache must run `npx playwright-core install chromium` (dry-run shows Chrome for Testing 161.0.8219.4, chromium revision 1260, plus the headless shell and ffmpeg). This was **not run** here because revision 1260 was already cached and the task asked to avoid a large browser download. Without it, the adapter returns `missing_tool` with the remedy "Run `npx playwright install chromium`..." and the new test skips as described.
2. **Cache is user-level**, under `~/Library/Caches/ms-playwright`; it is not versioned with the repo. When bumping `playwright-core`, re-check `browsers.json` and install matching Chromium (or update the exact pin accordingly).
3. **Catalog `asOf` constant stays `2026-12-21`** because it is shared by all 40 entries and dated UI/e2e assertions depend on it; the Playwright evidence string records the actual verification date **2026-12-22**.
4. **Still not live verified:** the 33 SaaS cloud entries remain fixture-only, `kubernetes` has no current context on this machine (`kubectl` client present), and `blender` has no executable. Counts: 5 live / 35 configuration required / 0 simulated / 0 blocked / 0 missing.
5. **Not done by this worker:** merge, push, or the lead's `V6_5_ACCEPTANCE_REGISTER` matrix update (lead will update the row/counts). No production/browser download was performed; the live probe only contacted a loopback HTTP server and a temp file.

## Re-run

```bash
cd .worktrees/worker-75-playwright-live
npm ci
(cd apps/local-runtime && node --test test/v65-playwright-live.test.js)
(cd packages/shall-plugins && node --test test/*.test.js)
(cd apps/local-runtime && node --test test/*.test.js)
node scripts/secret-scan.mjs
# fresh machine only: npx playwright-core install chromium
```
