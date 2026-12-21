# V6.4 D06 — Stable/Development packaged app channel isolation

**Status:** VERIFIED_TEST (packaged-app channel isolation; ad-hoc staging only) · **Date:** 2026-12-21 UTC / 2026-12-22 GST (Asia/Dubai)
**Branch:** `swarm/v64-channel-isolation` · **Base:** `05573746d854cf1123db03da4c946454b846a358` · **Code commit:** `2071f534a9fef3b7ec3bd6bd8618488ed056831f` (follow-up to original `b1efc9310ce7312c3c1ef4f873c4d1a4ee79b487`)
**Scope:** new `apps/local-runtime/test/v64-channel-isolation.test.js`, this handoff, and `reports/evidence/v64-channel-isolation-2026-12-21.json` only. `scripts/package-macos-dmg.sh` and `scripts/v64-package-helpers.mjs` are **unchanged** from the base (hashes below); no Swift, app, client, installed-app or owner-runtime edits. Nothing merged or pushed.

## Result

Both channels were packaged from the same committed tree into fresh temp output directories, then launched **side by side** through LaunchServices under one **shared fresh temp HOME**, minimal `PATH` (`/usr/bin:/bin:/usr/sbin:/sbin`), a temp `TMPDIR`, and deliberately misleading ambient `PORT`/`SHALL_*` decoy values. Stable used a temp port override (**61075**) because the owner's installed Stable runtime was live on 3995; Development launched on its **default 3996**. Both channels served health, brand, `/v3` and their own SQLite-backed APIs, wrote synthetic data, quit cleanly via a PID-targeted Apple event, and each restarted alone with its own data intact and the other channel's data/processes/listener absent.

**No packaging/script isolation defect was reproduced.** The scoped scripts are byte-identical to the base; the evidence manifest's `inputs` show the same hashes. Residual gaps are listed under *Honest limits* (Keychain/pins/scheduler/preferences not verified).

**Evidence:** `reports/evidence/v64-channel-isolation-2026-12-21.json` — 43,560 bytes, SHA-256 `df1e06f5433226e8b58636a925452c02adde55f702783bc629117caca473b60d`, `verdict: "pass"`. It records commands, artifact sizes/hashes, per-channel paths/PIDs/listener mapping, SQLite queries, quit timings, restart results, owner-isolation facts and honest limits. Kept temp staging (not committed, may disappear): `/var/folders/67/k4p77dcj4497bvd3lpjklvx40000gn/T/shall-v64-channel-isolation-ZANOpJ/`.

## Commands run

```bash
# contract only (default): 2 pass / 1 skipped (e2e is opt-in because it launches 2 real GUI apps)
node --test apps/local-runtime/test/v64-channel-isolation.test.js

# refreshed evidence pass from code commit 2071f53 (3 pass / 0 fail, 67,138 ms)
SHALL_V64_CHANNEL_ISOLATION=1 \
SHALL_V64_CHANNEL_ISOLATION_EVIDENCE=reports/evidence/v64-channel-isolation-2026-12-21.json \
SHALL_V64_CHANNEL_ISOLATION_KEEP=1 \
node --test apps/local-runtime/test/v64-channel-isolation.test.js
```

The opt-in test itself runs these build commands (see evidence `commands`):

```bash
bash scripts/package-macos-dmg.sh --channel stable --port 61075 \
  --output "$BASE/stable-out" --node /usr/local/bin/node
bash scripts/package-macos-dmg.sh --channel development --port 3996 \
  --output "$BASE/development-out" --node /usr/local/bin/node
bash scripts/package-macos-dmg.sh --verify "$BASE/stable-out/package-manifest.json"
bash scripts/package-macos-dmg.sh --verify "$BASE/development-out/package-manifest.json"
```

Launch arguments are stored verbatim in `commands.openStable` / `commands.openDevelopment` (e.g. `open -n -F --env HOME=<shared temp HOME> --env PATH=<minimal> --env TMPDIR=<temp> --env PORT=3995 --env SHALL_PORT=3995 --env SHALL_ROOT=<checkout> --env SHALL_DATA_DIR/STATE_DIR/RUN_DIR/LOG_DIR=<decoys> --env SHALL_HOST_CONFIG=<decoy> <staged app>`). The decoy paths were never created.

Regression run (existing package suites + the default contract-only file): **11 tests, 9 pass, 2 skipped (the two opt-in GUI e2e tests), 0 fail, 39,385 ms**.

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v64-package.test.js apps/local-runtime/test/v64-stable-package-cold.test.js apps/local-runtime/test/v64-channel-isolation.test.js` | **9 pass / 0 fail / 2 skipped**, 39,385 ms |

## Artifacts (refreshed evidence pass, built from code commit `2071f53`)

| | Stable | Development |
|---|---|---|
| App / bundle id | `Shall Control Center.app` / `com.shall.controlcenter.personal` | `Shall Control Center Dev.app` / `com.shall.controlcenter.dev` |
| Version / build | `3.1.0` / `301` | `3.1.0` / `301` |
| Plist channel / profile / port | `stable` / `shall-control-center` / `61075` (temp override) | `development` / `shall-control-center-dev` / `3996` (default) |
| App files / symlinks / bytes | 1,262 / 29 / **253,447,499** | 1,262 / 29 / **253,447,536** |
| DMG | `Shall-Control-Center-3.1.0.dmg`, **100,870,482** bytes | `Shall-Control-Center-Dev-3.1.0.dmg`, **98,792,722** bytes |
| DMG SHA-256 | `445a89958be0cc86ef3c405caf2af03ce99b36ed4d6531f9615ad59759606dd9` | `641904a5bf4d9ae6dc4be5a82ffa49300d22dfba868bb02d155a3e88208ebfbd` |
| Manifest SHA-256 | `46c81d52a9718a1ffd8bea33a09a04973528f75135bb95899c8d14d5ce654f31` | `513a98e007163300399ebe3bf6a7856de580dbeff82c032fa592f35a26197eb0` |
| Build time | 29,326 ms | 23,303 ms |
| `--verify` exit status / result | 0 / `{ok:true}` | 0 / `{ok:true}` |
| Manifest verification | `plistLint`, `codesignVerified`, `noPersonalData`, `dmgHdiutilVerify`, `dmgAttachCheck` all `true`; `structureMissing: []` | same |
| Signing | ad-hoc only (no Developer ID / not notarized) | ad-hoc only |
| Bundled Node | v24.15.0, darwin arm64, SHA-256 `ee9769a4925b98eeedb8b971d6d20a366ef4dc4a6b650c1cc4251a8ed1098ce8` | same |

Input hashes (recorded in both manifests): `package-macos-dmg.sh` `2cd30aaf…`; `v64-package-helpers.mjs` `0b25866c…`; host source `5f39cc5c…`; host build script `fe601927…`; package-lock `20c06e69…`. The channel-isolation test file is SHA-256 `e25f9be2749ec602e23c853f3491de4689fe993c62017accda7b25a964f77295`.

## Isolation facts

Launch-to-both-healthy took **1,392 ms**. At the observed steady state each channel had exactly **one staged `ShallHost` and one bundled Node runtime process** (total bundled Node count = 1, no transient CLI helper); each listener PID equalled its own runtime PID; all four PIDs were distinct.

| Fact | Stable | Development |
|---|---|---|
| Profile root / state dir (same temp HOME) | `<HOME>/Library/Application Support/shall-control-center` | `<HOME>/Library/Application Support/shall-control-center-dev` |
| `runtime-config` (mode 0600, dir 0700) | own `SHALL_ROOT`/`SHALL_NODE_BIN`/`SHALL_PORT`/`SHALL_STATE_DIR` only | own values only |
| `cli-profile-config` | 3 keys, own port/root/node | 3 keys, own port/root/node |
| dataDir (from `/api/v1/health.dataProfile`) | `<stable state>/data` | `<dev state>/data` |
| SQLite DB path / inode / bytes | `…/shall-control-center/data/shall-control-center.db` / `374536619` / 2,306,048 | `…/shall-control-center-dev/data/shall-control-center.db` / `374536591` / 2,306,048 |
| Host log | `<HOME>/Library/Logs/Shall Control Center/native-host.log` | `<HOME>/Library/Logs/Shall Control Center Dev/native-host.log` |
| Runtime log | `<state>/logs/local-runtime.log` | `<state>/logs/local-runtime.log` |
| PID metadata | `<state>/run/local-runtime.json` → pid 27990, port 61075 | `<state>/run/local-runtime.json` → pid 27984, port 3996 |
| Host pid → runtime pid → listener | 27926 → 27990 → [27990] | 27936 → 27984 → [27984] |
| Health `app` / brand `appName` / `/v3` title | `Shall Control Center` | `Shall Control Center Dev` |

Also asserted: config, data dir, DB path, PID file, host log, runtime log, ports and process PIDs are pairwise distinct; all app argv paths are under the staged temp app (no source-checkout path); host argv uses `--config <own temp-HOME runtime-config>`; PID metadata `repoRoot`/`entry`/`nodePath` point inside its own staged app; each host log references its own config + port + `workspace loaded path=/v3`, not the other channel's config/port; each runtime log contains its own port and not the other's. `health.dataProfile.dataDir` is inside the temp HOME, not the owner HOME. No ambient decoy path (`SHALL_DATA_DIR`, `SHALL_STATE_DIR`, `SHALL_RUN_DIR`, `SHALL_LOG_DIR`, `SHALL_HOST_CONFIG`) was created or used.

## Synthetic data proof

One shared run tag `v64iso-mxxtm5r6-e1d9f6`; Stable token `…-stable`, Development token `…-dev`.

- Stable created workspace `w_ccbaefb485e5e5d1` — `V6.4 isolation STABLE v64iso-mxxtm5r6-e1d9f6-stable` — and project `p_b27a8a70` in it. Development's `GET /api/v1/workspaces` and `/api/v1/projects` never contained that id/name; `GET /api/v1/workspaces/w_ccbaefb485e5e5d1` on Development returned **404**.
- Development created workspace `w_98e2f7e6d1dbe5ee` — `V6.4 isolation DEV v64iso-mxxtm5r6-e1d9f6-dev` — and project `p_8325bfe2` in it. Stable's lists never contained it; `GET /api/v1/workspaces/w_98e2f7e6d1dbe5ee` on Stable returned **404**.
- Direct read-only `sqlite3` on each live DB returned only its own row for `workspaces`/`projects` (`w_ccbaefb4…|…-stable`, `w_98e2f7e6…|…-dev`); the other channel's token returned zero rows.
- `grep -rlF <other token> <other state dir>` returned no match for both directions. A whole-temp-HOME scan found each token only in its own `…/data/shall-control-center.db-wal` (no occurrence in the other channel's profile, bundle-id, app bundle or host-log paths).

## Clean quit and independent restart

Quit uses a compiled Swift helper that calls `NSRunningApplication(processIdentifier: hostPid).terminate()` — a quit Apple event addressed to the staged host PID only (never bundle-id quit: the installed Stable app shares `com.shall.controlcenter.personal`). Stdout confirmed `bundle=com.shall.controlcenter.personal` (pid 27926) and `bundle=com.shall.controlcenter.dev` (pid 27936).

- Stable quit: host exited in **545 ms**, listener closed in **620 ms**, runtime PID gone, PID metadata removed, health unreachable, host log has `termination requested`, `canonical stop finished`, `"state":"stopped"`, `"removedPidFile":true`, `stop confirmed: health endpoint is no longer healthy`. **Development stayed healthy and listening on 3996 after Stable quit** (independent lifecycle).
- Development quit: host exited in **282 ms**, listener closed in **385 ms**, same clean-stop facts. Both ports had zero listeners; no temp-app host/runtime process remained.
- Independent restart (`open -n -F` same temp HOME, one channel at a time): Stable alone restarted (host 28375 / runtime 28394) with its synthetic workspace+project persisted, the Development marker absent, Development workspace lookup 404, and zero Development processes/listeners. Stable quit cleanly. Development alone then restarted (host 28522 / runtime 28637) with its marker persisted, Stable marker absent/404, zero Stable processes/listeners; Development quit cleanly. After both restarts no listener/process remained.

## Owner runtime / 3995 isolation

The owner's installed Stable host (`pid 48456`) and runtime listener on **3995** (`pid 50559`) were live throughout. They were observed read-only via `ps`/`lsof`/`stat` before and after; **both listener PIDs and process lines were unchanged**. The owner host log does not contain the temp envelope, either channel's temp paths/tokens, or the other channel's name/bundle id/port. The test never connected to 3995, never bound it, and never signaled an owner PID; its only port-3995-adjacent action was passing decoy env values. All test listeners were on 61075 (Stable override) and 3996 (Development default).

The owner host legitimately appends its own health-check lines while the test runs, so the owner-log stat is **not** required to be byte-identical:

| Owner log fact | Value |
|---|---|
| Stat before / after | 37,470 B → 38,115 B, same inode `371260780` |
| Appended during this run | +645 B, 9 lines, append-only, **all** owner health-check lines (`ownerHostLogDeltaHealthCheckOnly: true`) |
| Leak markers in full owner log | `[]` (temp envelope base, temp app/state/config/host-log paths, synthetic tokens) |
| Leak markers in appended delta | `[]` (also dev app name, dev bundle id, `port=<channelPort>` and `:<channelPort>/` for this run's channel ports) |

### Follow-up: over-strict owner-log stat assertion removed

An audit rerun failed only at the old `assert.deepEqual(ownerAfter.hostLogStat, ownerBefore.hostLogStat)` — after all isolation/quit/restart checks passed — because the owner host wrote its own health-check entries during the test (36,610 → 37,255 B; no temp path/envelope). Byte-identical owner-log stat is not an isolation invariant.

Fix in `2071f53` (test file only):
- Removed the owner-log stat equality assertion. Owner host/listener PID and process-line equality is still asserted.
- Added `findOwnerLogLeaks(before, after, markers)`: the **full** owner log must contain no temp envelope base, temp channel app/state/config/host-log path, or synthetic token; the **appended delta** must additionally contain no Development app name, Development bundle id, or either channel's `port=<port>` / `:<port>/` marker. Historical owner-log lines are delta-only for port/channel markers so unrelated older ports do not false-positive.
- Added an always-run contract test: owner self-log growth passes; appended temp-envelope and channel-port leaks fail (`devPort`); a historical port mention does not fail the delta check.
- Refreshed e2e from `2071f53` passed (3 pass / 0 fail, 67,138 ms) and itself exercised the allowed growth: owner log grew 37,470 → 38,115 B with empty full/delta leak-marker lists and `ownerHostLogDeltaHealthCheckOnly: true`.

## Honest limits (not claimed)

- **Keychain items/credentials, Dock pin persistence, login items, LaunchServices registration/default handler, scheduler/lease/timer state, notification preferences, Swift `UserDefaults`/native preferences, WKWebView website-data/cache stores and keychain-backed secrets were NOT exercised.** D06's Keychain/pins/scheduler cross-profile claim remains unverified; this handoff only proves the packaged runtime state documented above.
- Shared read-only tool-discovery defaults in runtime code still point at `~/Library/Application Support/shall-control-center/tools` (Ollama/Go/worktrees) for both channels; not exercised, no isolation claim for those tools.
- Both channels shared one fresh temp HOME (a stronger channel-isolation proof than separate HOMEs). The real owner HOME and installed Stable runtime/3995 were only observed read-only.
- Ad-hoc staging only; no Developer ID, notarization, Gatekeeper/`spctl` claim; nothing installed into `/Applications`; DMG bytes not claimed bit-reproducible.
- `vendor/cezar` is uninitialized and not bundled; no live Google auth/provider/pairing/scheduler flow was exercised. macOS 27.0.1 arm64 only; arm64 Node slice only.
- Cosmetic residual (not isolation): the Development runtime startup banner in `server.js` still prints the literal product string `Shall Control Center` in its own runtime log; `/api/v1/health`, `/api/v1/brand` and the `/v3` title carry the Development name. That source file is outside this worker's scope.
- Temp staging is kept only because the evidence run set `SHALL_V64_CHANNEL_ISOLATION_KEEP=1`; a normal pass removes its temp base directory.

## Reproduce / resume

```bash
cd .worktrees/worker-70-channel-isolation
node --test apps/local-runtime/test/v64-channel-isolation.test.js          # contract only: 2 pass / 1 skip
SHALL_V64_CHANNEL_ISOLATION=1 node --test apps/local-runtime/test/v64-channel-isolation.test.js
```

Resume at next step: Lead integration review of `swarm/v64-channel-isolation` (`b1efc93`..`2071f53` code + this docs/evidence commit). Do not run the opt-in test assuming 3995 is free; it always overrides Stable's port and uses a temp HOME. If 3996 is busy the test falls back to a reserved free port and records `launch.developmentUsedDefaultPort3996=false`.
