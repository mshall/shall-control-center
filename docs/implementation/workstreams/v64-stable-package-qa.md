# V6.4 D01 — Stable staging app + DMG cold-launch QA

**Status:** VERIFIED_TEST (staging, ad-hoc only) · **Date:** 2026-12-21 (Asia/Dubai) · **Branch:** `swarm/v64-stable-package-qa`
**Base:** `6041055e16e089883079b5171f706dbb4c20f386` · **Code commit:** `6e38a1dfa20cc77144bd95d2a7f76406bcd0ee81`
**Scope:** `scripts/v64-package-helpers.mjs`, new `apps/local-runtime/test/v64-stable-package-cold.test.js`, this handoff, and evidence under `reports/evidence/`. No Swift, auth, UI, or other docs changed. Nothing merged or pushed; the installed `~/Applications` Stable app and its port 3995 runtime were not used or modified.

## Result

A real **Stable staging `.app` + UDZO DMG** was built from a disposable clone of the committed tree, the clone was **deleted before launch**, and the app was copied out of the read-only DMG to a temp “Applications” directory. The packaged app was then cold-launched through LaunchServices with a **temp HOME**, **minimal PATH** (`/usr/bin:/bin:/usr/sbin:/sbin`), a **dynamically chosen port** (58869), and deliberately misleading ambient `PORT`/`SHALL_*` values. The host started the bundled Node/runtime inside the staged app, served health, `/v3`, CSS/JS and brand assets, and quit cleanly through an Apple event addressed to the staged host PID only. Quit stopped the bundled runtime and removed its PID file.

### Final artifact (kept in temp, not committed)

Built at code commit `6e38a1d` (`source.trackedDirty=false`), output dir
`/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-stable-final-WVTi28/out`:

| Item | Value |
|---|---|
| Channel / app / bundle id | `stable` / `Shall Control Center.app` / `com.shall.controlcenter.personal` |
| Version / build | `3.1.0` / `301` |
| App | 1,252 files, 29 symlinks, **252,481,404 bytes** |
| DMG | `Shall-Control-Center-3.1.0.dmg`, **98,491,470 bytes** |
| DMG SHA-256 | `a281d38b2cdbc8062205d6de92d871fd249617c62c68dd230558aef16862b460` |
| Manifest | `package-manifest.json`, SHA-256 `6be48b571ed108a016889d2ce108afba9489b6dcd07407c5cefddc3f89468f56` |
| Bundled Node | v24.15.0 (darwin arm64), SHA-256 `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` (same as prior package docs) |
| Signing | ad-hoc only (`codesign --verify --deep --strict` passes); not Developer ID, not notarized |
| Manifest verification | `plistLint`, `codesignVerified`, `noPersonalData`, `dmgHdiutilVerify`, `dmgAttachCheck` all `true`; `structureMissing: []`; `--verify` exit 0 after the build-source clone was deleted |

The temp output also contains `Shall Control Center.app` and `package-manifest.json`; only the DMG size/SHA and manifest facts are recorded in evidence because the temp directory is outside the repo.

## Defect found and fixed

The generated launcher ran the native host with temp `HOME`, but the Swift host writes
`~/Library/Logs/Shall Control Center/native-host.log` through
`FileManager.default.homeDirectoryForCurrentUser`. On this macOS, that Foundation lookup
**ignores `HOME`** and resolves the passwd home unless `CFFIXED_USER_HOME` is set. A
temp-HOME launch therefore leaked the host log into the owner’s real `~/Library/Logs`.

**Fix (only file changed):** `scripts/v64-package-helpers.mjs` generated launcher now exports
`CFFIXED_USER_HOME="$HOME"` after validating `HOME` and before writing the profile/execing
`ShallHost`. A contract test in the new test file asserts the export precedes `exec`.

**Proof:** In the final run the host log was created at
`<temp HOME>/Library/Logs/Shall Control Center/native-host.log` with
`configuration loaded ... port=58869` and `workspace loaded path=/v3`; the real owner log’s
stat (size/mtime/inode) was unchanged and did not contain the temp-home path
(`ownerHostLogMentionsTempHome=false`).

## Cold-launch facts from the final run

- Launch: `open -n -F --env HOME=<temp> --env PATH=/usr/bin:/bin:/usr/sbin:/sbin --env TMPDIR=<temp> ... <cold app>`; decoys set ambient `PORT=3995`, `SHALL_PORT=3995`, `SHALL_ROOT=<worktree>`, `SHALL_STATE_DIR=<decoy>`, `SHALL_HOST_CONFIG=<decoy>`.
- No system node: `env -i HOME=<temp> PATH=/usr/bin:/bin:/usr/sbin:/sbin /usr/bin/env node --version` → exit **127**, stderr `env: node: No such file or directory`.
- Health ready in **3,049 ms**. Host PID **35676**, runtime PID **36525**; port **58869** had exactly one listener and exactly one bundled Node process.
- Process argv (from `/bin/ps -axww -o pid=,command=`; all bundled paths under the cold app, no source checkout):
  - `/private/var/folders/.../cold/Applications/Shall Control Center.app/Contents/MacOS/ShallHost --config /var/folders/.../cold/home/Library/Application Support/shall-control-center/runtime-config`
  - `/private/var/folders/.../cold/Applications/Shall Control Center.app/Contents/Helpers/node /private/var/folders/.../cold/Applications/Shall Control Center.app/Contents/Resources/runtime/apps/local-runtime/src/server.js --port 58869`
- `/api/v1/health`: `{"status":"ok","app":"Shall Control Center","version":"0.1.0","dataProfile":{"id":"data","dataDir":"<temp HOME>/Library/Application Support/shall-control-center/data"},...}`; dataProfile is the temp-HOME state dir.
- `/v3` 200 (35,307 bytes, title `Shall Control Center — Workspace`); `/v3/client.js` 200 (709,029 bytes, byte-identical to the bundled `v3-client.js`); `/v3/style.css` 200 (49,987 bytes); `/assets/brand/icon-192.png` 200; `/assets/brand/logo-light.svg` 200; `/manifest.webmanifest` 200.
- Account/profile UI present: served `client.js` contains `v3-account-button` (9), `v3-account-menu` (8), `v3-account-settings` (7), `Account & Login` (10), `Not signed in` (13), `Account status unavailable` (3); CSS has `.account-button`/`.account-menu`. A separate headless Chrome render of the same served `/v3` produced DOM markers (`v3-account-button` ×2, `v3-account-menu` ×2, `Account &amp; Login` ×2, `Local workspace`, `Not signed in`) and the committed screenshot.
- Isolation: owner 3995 listener PID `33383` was unchanged before/after; owner host log stat unchanged; no temp-home path in it. No other shall host from this run remained.
- Quit: `/usr/bin/swift` helper calls `NSRunningApplication(processIdentifier: hostPid).terminate()` (AppKit quit Apple event for **this PID only**, not bundle-id quit, because the installed Stable app shares the same bundle id). Host exited in **302 ms**, listener closed in **399 ms**, health unreachable, runtime PID gone, PID metadata removed, no cold-app processes remain. Host log records `termination requested`, `canonical stop finished` with `{"ok":true,"state":"stopped","stopped":true,"pid":36525,"port":58869,"removedPidFile":true,"forced":false,"healthVerified":true,"hardKilled":false}` and `stop confirmed: health endpoint is no longer healthy`.

## Tests run

| Command | Result |
|---|---|
| `SHALL_V64_COLD_GUI=1 node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **2 pass / 0 fail** (29,354 ms) — contract + full Stable DMG cold-launch/Apple-event quit |
| `node --test apps/local-runtime/test/v64-stable-package-cold.test.js` | **1 pass / 1 skipped** — GUI test is opt-in via `SHALL_V64_COLD_GUI=1` |
| `node --test apps/local-runtime/test/v64-package.test.js` | **6 pass / 0 fail** (39,855 ms) — no regression in existing V6.4 package suite |

The opt-in test builds Stable on a free port (never 3995), mounts/copies from the DMG, launches via LaunchServices with temp HOME and decoy env, checks health/dataProfile, `/v3`/assets/account markers, single host/runtime/listener, temp-HOME host log, quits with a PID-targeted Apple event, and checks shutdown. On failure it rediscovers/terminates only processes whose argv references its own temp cold app copy; it removes its temp dir only when those are gone.

## Evidence committed

- `reports/evidence/v64-stable-package-cold-2026-12-21.json` — full structured evidence: source, artifact sizes/hashes, manifest verification, process argv, health, HTTP hashes, account UI markers/DOM, host log, owner isolation, targeted quit result, tests, limits.
- `reports/evidence/v64-stable-package-cold-2026-12-21.png` — 1440×1000 headless Chrome screenshot of the packaged runtime’s `/v3` (SHA-256 `79f52f27c32ac1d049bcb99a210f38180c3a693102143b7a8c293076f3064652`, 85,029 bytes). It shows the Chat workspace with the account footer (`Local worksp…`, `Not signed in…`).
- Final run output remains in temp (not committed): `/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-stable-final-WVTi28/` (`out/` app+DMG+manifest, `package.log`).

Direct `screencapture` was unavailable in this session (`could not create image from display`), so the screenshot evidence is the headless Chrome render of the same served page, not a capture of the WKWebView window. The real host’s log independently confirms `workspace loaded path=/v3`; no native-window screenshot is claimed.

## Honest limits

- Ad-hoc only. No Developer ID, notarization, Gatekeeper distribution claim, or `spctl` claim.
- Native WKWebView window launch is evidenced by the real host log and the host’s own `/v3` load; the DOM/screenshot is from an independent headless Chrome render of the same `http://127.0.0.1:58869/v3`, not a WKWebView DOM inspection.
- Staging only: nothing installed into `/Applications`; build, state, HOME, TMPDIR, port and decoys were temp/test-chosen. Installed owner app and 3995 runtime untouched.
- `vendor/cezar` is not bundled; source-worktree/SDK-dependent features were not exercised.
- DMG bytes are not claimed bit-reproducible across builds (hdiutil volume UUID/timestamps); the manifest pins this build.
- Tested on macOS 27.0.1 arm64 with Node v24.15.0; only the arm64 bundled Node slice was executed.
- Build/launch evidence belongs to code commit `6e38a1d`; this handoff and evidence files are committed on top of that code commit and do not change the packaged app.

## Resume / reproduce

```bash
cd .worktrees/worker-56-stable-package-qa
SHALL_V64_COLD_GUI=1 node --test apps/local-runtime/test/v64-stable-package-cold.test.js
node --test apps/local-runtime/test/v64-package.test.js
```

Never run the opt-in test while relying on owner port 3995: it always builds with a free
`--port` and uses a temp HOME. To rebuild the exact artifact shape:

```bash
bash scripts/package-macos-dmg.sh --channel stable --port <free-port> --output <new-empty-temp-dir>
```
