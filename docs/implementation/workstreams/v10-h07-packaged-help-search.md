# V10 H07/H01 — packaged Development app help search validation (SW-403)

> **Status:** **VERIFIED_TEST · TEMP_PACKAGE_VERIFIED — independent validation only, no source edits.** A disposable real macOS Development app (built in a temp directory through `scripts/package-macos-dmg.sh --channel development --no-dmg`) ran its own bundled Node against its own packaged `createApp` / `helpRuntime` / `helpCenter` / help payload: **packaged=true, offlinePackaged=true, version 0.1.0, help source 1.3.0, 262/262 top-1, 262/262 top-3, warm HTTP p95 107.466 ms (<200 ms), zero external fetch, repo checkout false, temp dir removed.** **Not merged, not a DMG/release claim, not a GUI-latency claim, not an independent content review.**
>
> **Branch:** `swarm/v10-h07-packaged-help-search-validation` · **Worktree:** `.worktrees/worker-403-packaged-help-bench`
> **Base:** `71b5ac52dba60b92aa5872095a4217af3239ac16` · **Task:** `SW-403 / H01 / H07` · **Timeline tree:** `tree-5b69afa374319480`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · darwin arm64 (macOS 27.0.1) · **Worker:** `w403-packaged-help-bench`

**Input read:** `apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js` (w380), `apps/local-runtime/test/v10-r01-package-version-alignment.test.js` (w389), `docs/implementation/workstreams/v10-h01-help-package.md` (w336 packaging), `docs/implementation/workstreams/v10-h07-help-runtime-benchmark.md` + `apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js` (w341 HTTP benchmark), `scripts/package-macos-dmg.sh`, `scripts/v64-package-helpers.mjs`, `scripts/build-help-bundle.mjs`, `apps/local-runtime/src/helpRuntime.js`.

---

## 1. Scope files (all NEW; nothing existing edited)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-h07-packaged-help-search.test.js` | **NEW** — opt-in (`SHALL_V10_PACKAGED_HELP_SEARCH=1`; default run is 1 skipped, exit 0) real temp macOS Development app build + bundled-node driver + 262-query owner loopback HTTP benchmark + package/version/provenance/network/cleanup gates. |
| `docs/implementation/workstreams/v10-h07-packaged-help-search.md` | **NEW** — this handoff. |
| `reports/evidence/v10-h07-packaged-help-search-2026-12-23.json` | **NEW** — machine-readable evidence from the recorded gated run (72 evaluations, 0 failed). |

**Not edited:** any `apps/local-runtime/src/**`, `packages/**`, `scripts/**`, `docs/help/**`, existing tests, package manifests, migrations, UI, dependency files. No merge, rebase, push or edit outside the worktree. The test helper `SHALL_V10_PACKAGED_HELP_SEARCH_EVIDENCE` can redirect evidence output (e.g. CI temp path) so the committed evidence file is not overwritten unintentionally.

---

## 2. What the gated test does

1. `mkdtemp` under `os.tmpdir()`; runs
   `bash scripts/package-macos-dmg.sh --channel development --output <temp>/out --port <free loopback port> --no-dmg --node <build-time node>`.
   Explicit temp output, explicit free loopback port, **no DMG**, no `/Applications` install, no owner profile.
2. Verifies the artifact: manifest/package-info/bundled runtime `package.json`/`Info.plist CFBundleShortVersionString`/`runtimeSourceVersion()` all = **0.1.0**; development channel/bundle id; staging-only ad-hoc signing; >800 files and >200 MB; bundled `Contents/Helpers/node` sha256 = `manifest.node.sha256` and reports the manifest Node version.
3. Verifies the packaged help payload: `verifyHelpPayloadDirectory(runtimeRoot, { expected: manifest.help })` has zero problems; packaged source bytes sha256 = repo source sha256; source **1.3.0**; semantic `sourceHash` and bundle `exportDigest` match an independent `buildHelpBundle`/`validateHelpBundle` in the test.
4. Runs the app's **bundled Node** (`<app>/Contents/Helpers/node`) on a generated driver that imports **only path-absolute modules under the packaged runtime root** (`createApp`, `helpRuntime`, `helpCenter`, `helpBundle`, loopback test IdP, `@hono/node-server` resolved from the packaged `node_modules`). Environment: temp `HOME`, temp `TMPDIR`, explicit temp `dataDir`/SQLite; **no `SHALL_DATA_DIR`/owner profile**; synthetic loopback-IdP test env only.
5. Inside that packaged runtime: real loopback IdP owner sign-in → `GET /api/v1/help/status` and `GET /api/v1/help/search` as owner → cold first search → one unmeasured warm-up pass → **10 rounds x 262 = 2620 measured warm HTTP requests** → pure `searchHelp` parity for every response → auth negatives (401/401/403) and write methods 403 → throwing-`fetch` pass → SQLite table-digest diff → cleanup.
6. Finally removes the whole temp directory (package/app/home/data/SQLite), checks the driver process exited and the explicit port is bindable again, and writes evidence **before** assertions.

The driver is embedded line-by-line in the test file (`DRIVER_SOURCE`) and written to a temp file; it is executed by the bundled Node, not by the repo's Node.

---

## 3. Recorded gated run (2026-12-23, `SHALL_V10_PACKAGED_HELP_SEARCH=1`)

Command:

```bash
SHALL_V10_PACKAGED_HELP_SEARCH=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v10-h07-packaged-help-search.test.js
```

Result: **1 pass / 0 fail**, **72 evaluations, 0 failed**, ~170 s wall (build 80.7 s + packaged driver 79.3 s under high shared-host load: load avg 53.9 → 73.9 at start/end, other swarm workers were building Swift/tests concurrently).

| Fact | Observed |
|---|---|
| Build | exit 0, `--no-dmg`, `dmg: null`, `stagingOnly: true`, ad-hoc (`developerId:false`, `notarized:false`), bundle id `com.shall.controlcenter.dev`, app **Shall Control Center Dev** |
| Artifact | app dir `Shall Control Center Dev.app`, **1563 files / 279,238,757 bytes / 30 symlinks**; source commit `71b5ac52…`, `trackedDirty:false`; `codesignVerified:true`, `plistLint:true`, `helpBundle:true`, `structureMissing:[]` |
| Versions | package manifest **0.1.0** = package-info **0.1.0** = bundled runtime `package.json` **0.1.0** = plist short version **0.1.0** = live `/api/v1/health` **0.1.0** = `runtimeSourceVersion()` **0.1.0** |
| Bundled Node | `Contents/Helpers/node` v24.15.0, sha256 matches manifest; driver `process.execPath` is the temp app's bundled Node (not the build-time/repo Node) |
| Packaged help status | `packaged:true`, `offlinePackaged:true`, `source.origin:'module-relative-packaged-file'`, `packaging.reason:'verified'`, `metadataVersion:'1.0.0'`, `validation ok:true / failures 0 / warnings 20`, `reviewed:false`, `coverageStatus:'red'`, `pendingReview:18`, `pendingReviewArticles:23`, `releaseReady:false`, no absolute runtime path leaked |
| Help source | `shall.help.source.v1` **1.3.0**, 406,425 bytes, raw sha256 **`18287b969f140cf4aa426fcf9d1a90c29ecb5bc9306dc89612c4a7f48d2a3753`**, semantic sourceHash **`d34987c250001d068794a1ef3af568a8040a44dd3aef5e73fef81d9e1c330112`** |
| Help bundle | `shall.help.bundle.v1` **1.0.0**, exportDigest **`9132ea53cb2871ee48c82f5d9ebe759476437f7b83093eb6cadac1afe0a06aaa`**, sha256 `cd8e8df246fa6890970d488915ad203c8635c2671a8f21d691c3527d9866563a`; `help-package.json` sha256 `52a4f8c40f479c2be8205d0e3213c9ac9d0665e57859b7f92bbf4450f6c70212` |
| Query set | **262** queries (en 130 / ar 132), 30 critical (en 16 / ar 14); all expected ids exist; 23 articles per locale |
| Quality (owner HTTP) | **top-1 262/262**, **top-3 262/262** (100% / 100%), critical top-1 30/30; en top1 130/130 top3 130/130; ar top1 132/132 top3 132/132; 2620 measured responses all 200 `shall.help.search.v1`, requested locale, no fallback; exact ordered parity with independently built `searchHelp` for all 2620 |
| Warm HTTP latency | 2620 samples: min **2.3043 ms**, p50 **8.0042 ms**, p95 **107.466 ms**, max **1002.3988 ms**, mean **25.0353 ms**; target **p95 < 200 ms PASS**; en p95 110.8771, ar p95 107.1935; 72 samples ≥200 ms (high host load; max is a shared-host outlier) |
| Cold first search | `en-backup-restore` → 200, TTFB **1058.35 ms**, total **1058.46 ms**, top1 `backup-restore` (inside a fresh packaged createApp instance; module/OS caches warm, not process cold start) |
| Auth (owner) | real loopback test IdP start→authorize→callback→session cookie; owner 200; signed-out 401 `auth/not-signed-in`; invalid session 401 `session/invalid`; non-owner 403 `authz/forbidden`; POST/PUT/PATCH/DELETE 403 `authz/forbidden` |
| Repo checkout control | same process `createHelpRuntime()` in the repo: `packaged:false`, `offlinePackaged:false`, reason `metadata-missing`, origin `module-relative-repo-file`, same sourceVersion/sourceHash/20 warnings |
| Network | fetch guard: **2902 calls, 2902 loopback, 0 external attempts** (runtime 2900 + loopback IdP 2); helpRuntime module text scan for `fetch(`/`node:http`/`node:https`/`node:net`/`XMLHttpRequest` → **0 hits**; all measured metas `network:false`; throwing-`fetch` pass: pure search, `helpRuntime.search` and in-process app search all succeed → no network dependency in the help path |
| Writes | 178 SQLite tables snapshotted; only `shall_account_sessions` changed (2 rows, allowed session liveness); **0 unexpected table changes**; help source sha256 unchanged; all response meta `readOnly:true`, `noAction:true`, `writes:false` |
| Cleanup | temp dir removed (`tempBaseExistsAfterCleanup:false`, `appPathExistsAfterCleanup:false`); bundled-node driver exited 0; explicit temp port bindable again; no lingering listener observed; no owner profile touched |

Evidence: `reports/evidence/v10-h07-packaged-help-search-2026-12-23.json` (schema `shall.evidence.v1`; `ok:true`; `result.verdict:'PASS'`; 72 evaluations, driver 48 + package/repo/driver/cleanup/secret-scan 24). Evidence contains no synthetic client secret, no session cookie value and no host temp/repo absolute path.

### 3.1 Focused test runs

| Check | Command | Result |
|---|---|---|
| New test, default (ungated) | `node --test apps/local-runtime/test/v10-h07-packaged-help-search.test.js` | **1 skipped, 0 fail, exit 0** |
| New test, opt-in gated (real package) | `SHALL_V10_PACKAGED_HELP_SEARCH=1 node --test --test-reporter=spec apps/local-runtime/test/v10-h07-packaged-help-search.test.js` | **1 pass, 0 fail**; evidence above |
| Focused suites: w380 provenance, w389 version alignment, w336 help package, w341 runtime benchmark, w341 in-process benchmark, w324 help runtime; new test default | `node --test --test-reporter=spec apps/local-runtime/test/v10-h01-help-runtime.test.js apps/local-runtime/test/v10-h01-packaged-help-provenance.test.js apps/local-runtime/test/v10-r01-package-version-alignment.test.js apps/local-runtime/test/v10-help-package.test.js apps/local-runtime/test/v10-h07-help-benchmark.test.js apps/local-runtime/test/v10-h07-help-runtime-benchmark.test.js apps/local-runtime/test/v10-h07-packaged-help-search.test.js` | **30 tests · 27 pass · 0 fail · 3 skipped** (the three opt-in benchmarks) · 31.2 s |
| Secret scan | `node scripts/secret-scan.mjs` | **passed — 1728 tracked text files, 0 findings** (current tree only; re-run after commit to include the 3 new files) |

---

## 4. Honest limits

- One disposable macOS **Development --no-dmg** temp app built from this worktree at base `71b5ac52`: not a DMG, not notarized, not Developer ID signed, not a clean install/upgrade target, not a Windows claim.
- The packaged runtime modules are executed by the app's own bundled Node with a temp `dataDir`/SQLite. The native WKWebView host, the macOS launcher UI and GUI search latency are **not** exercised by this slice (the existing `v64-package.test.js` covers launcher/CLI start/health). This is not a browser-latency claim.
- Owner auth uses the synthetic loopback test IdP + temp SQLite/dataDir — no real Google, no real account, no owner profile, no external network. `HOME` and `dataDir` are temp and dataDir is distinct from the default app profile.
- Cold latency is the first help request inside a fresh packaged `createApp` instance in one bundled-node process (module/JIT/OS cache warm), not a process cold start.
- Warm p50/p95/max are one recorded run of 2620 sequential HTTP requests on the recorded host **while other swarm workers were concurrently loading it** (load avg ≈54→74). They vary with host load; p95 is under the 200 ms target in this run (107.466 ms) but a single shared-host scheduling/GC pause dominates max (1002 ms).
- No independent content review: `source.reviewed=false`, coverage red, 18 critical articles pending review, benchmark reviewed false. Top-1/top-3 measure the provisional 262-query fixture set, not content quality.
- No OS-level firewall proof: global `fetch` is guarded to loopback and a throwing-`fetch` pass proves the help path needs no network; no external fetch was attempted in the guarded run.
- The auth session gate updates `shall_account_sessions.last_seen_at/idle_expires_at`; only that pre-existing liveness change appears in the DB snapshot diff. No help payload is stored in SQLite and the help source file is unchanged.
- No merge, no push, no edits outside the three NEW files above.
