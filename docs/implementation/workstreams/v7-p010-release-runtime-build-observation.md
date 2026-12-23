# V7.1 P0-10 / W378-G4 phase 2 — server-owned runtime build observation (SW-549)

> **Status:** **FIXTURE_TESTED — server-side build observation plumbing only; W378-G4 stays PARTIAL/OPEN.** The release-provenance route can now observe build / commit / channel / artifact SHA-256 / package-manifest SHA-256 / build time from a real server-owned build-info, but no real packaged artifact, signature, or beta packaging pipeline exists and no overall verdict can reach Verified. No release GO.
> **Task:** `SW-549/P0-10/W378-G4-phase2` · **Branch:** `swarm/v7-p010-release-runtime-build-observation` · **Base:** `ac8a380f` (`ac8a380f…`)
> **Worktree:** `.worktrees/worker-549-runtime-build-observation` · **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Builds on:** w539 beta channel (`f554281b`) + independent w544 validation (`90fbcc25`), w428/w439/w443 route+UI, w484 signing gate.

## 1. Problem

The release-provenance evaluator already understood `build`, `commit`, `channel`, `artifactSha256`, `packageManifestSha256`, `builtAt`, placement and signing — but no server-owned observation ever supplied them. Health/diagnostics carry only version `0.1.0`, so the package.json / `scripts/shall.mjs` version literal was the only observed identity and the route always reported `Unknown` with every identity field missing. A same-version rebuilt binary or a beta-channel claim could not be distinguished.

This slice adds **one** server-owned, read-only observation source and lets the existing adapter map it into the existing installed/running seed. It does not add a write path, a request field, a receipt or a signature.

## 2. Change (scoped)

| File | Change |
|---|---|
| `apps/local-runtime/src/runtimeBuildInfo.js` | **NEW** — validates/whitelists a `shall.runtimeBuildInfo.v1` record (version, build, commit, channel, artifactSha256, packageManifestSha256, packageManifest claims, buildTime, appName, bundleId, profileName, port, sourceTrackedDirty), reads the fixed `runtime-build-info.json` under `runtimeRoot`, or accepts the trusted `createApp({ runtimeBuildInfo })` option. Unknown keys/paths/secrets/signing claims are dropped; absent/invalid ⇒ `null`, never a default. Only `readFileSync`; no write/network/child-process/git/codesign. |
| `apps/local-runtime/src/releaseProvenanceAdapter.js` | Additive: new `runtimeBuildInfo` observation block and mapping into the shared installed/running seed (`build`, `commit`, `channel`, `artifactSha256`, `packageManifestSha256`, `packageManifest`, `builtAt`, optional placement, optional source-dirty). Conflicting observed values become contradictions (`build_disagreement`, `commit_disagreement`, `channel_disagreement`, `placement_disagreement`, `artifact_hash_disagreement`, `package_manifest_hash_disagreement`, `package_manifest_disagreement`, `source_state_conflict`) ⇒ Mismatched. Limitations updated (no more "never observes"). |
| `apps/local-runtime/src/releaseRoute.js` | Passes the trusted `runtimeBuildInfo` deps value into the collector (never from the request). Adds a sanitized top-level `observedBuild` (whitelisted values only: observed/source/identity/buildTime/placement/packageManifest claims) or `null` when absent. |
| `apps/local-runtime/src/app.js` | Exactly **16276 lines** kept: same-line `runtimeBuildInfo = null` createApp option + same-line pass into the single `registerReleaseRoute` registration. No new import/line; `app.js` bytes change `999858 → 999901` (see §6 pin follow-up). |
| `apps/local-runtime/test/v7-p010-release-runtime-build-observation.test.js` | **NEW** — 9 tests: whitelist/channels, file fail-closed, packaged beta fixture, three-channel fixture, source checkout Unknown, real createApp route with trusted option + request tamper, contradictions, absent/invalid, static/scope (helper read-only, route single import/no beta literal, app.js line gate). |
| `apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js` | Minimal update: the pinned adapter-limitation sentence that said the adapter "never observes" the build/commit/channel/artifact is replaced by the new truthful sentence (still `W378-G4 remains open`, still `stable\|beta\|development`). |
| `apps/local-runtime/test/v7-p010-release-route-independent.test.js` | Minimal update: strict `TOP_LEVEL_KEYS` now includes `observedBuild`. |

Not touched: packages/shall-product (pure evaluator), v3 client, help, update center, packaging scripts, diagnostics/health routes, ledger/checkpoint docs, other provenance docs, evidence JSONs.

## 3. Build-info contract (`shall.runtimeBuildInfo.v1`)

Two server-owned sources, **never** a request query/body/header:

1. **Fixed file**: `<runtimeRoot>/runtime-build-info.json`. In a macOS packaged runtime `runtimeRoot` is `<app>/Contents/Resources/runtime`; in a source checkout it is the repo root (no such file exists today ⇒ route remains exactly as before).
2. **Trusted createApp option**: `createApp({ runtimeBuildInfo: { … } })`, passed by the server (tests, launcher, packaging integration). It is authoritative when supplied; an invalid option produces no observation and does **not** fall back to a file.

A valid record requires `schema: "shall.runtimeBuildInfo.v1"` and at least one usable identity field. Known fields:

```json
{
  "schema": "shall.runtimeBuildInfo.v1",
  "version": "3.1.0",
  "build": "301",
  "commit": "<40 hex>",
  "channel": "stable | beta | development",
  "artifactSha256": "<64 hex>",
  "packageManifestSha256": "<64 hex>",
  "packageManifest": { "schema": 1, "version": "3.1.0", "build": "301", "channel": "beta",
    "bundleId": "…", "profileName": "…", "port": 3999, "sha256": "<64 hex>" },
  "buildTime": "<zone-qualified ISO-8601>",
  "appName": "…", "bundleId": "…", "profileName": "…", "port": 3999,
  "sourceTrackedDirty": false
}
```

- `channel` is trimmed/lower-cased and only `stable`, `beta`, `development` are accepted (anything else is dropped, never guessed).
- `commit` must be 40 hex; hashes must be 64 hex; `buildTime` must be zone-qualified. Invalid individual values are dropped (⇒ that field stays Unknown). `builtAt` is accepted as a legacy alias of `buildTime`.
- Unknown keys (`path`, `executablePath`, `token`, `secret`, `signing`, …) are ignored. `observedBuild` contains no paths. **Signing is never accepted from build-info**; it stays Unknown without observed package-info/manifest signing evidence or a caller attestation.
- Absent file / malformed JSON / wrong schema / invalid option ⇒ no observation ⇒ identity fields remain in `missing.fields` and the verdict stays Unknown.
- `runtimeKind` is unchanged: build-info alone is not packaging evidence, so a source-shaped root stays `source-checkout` (never `packaged`, never Verified).

## 4. Behaviour after the change

| Situation | Result |
|---|---|
| source checkout, no build-info file (current repo) | unchanged: `runtimeKind: source-checkout`, `status: Unknown`, `verified: false`; `observedBuild: null`; build/commit/channel/artifactSha256/packageManifestSha256 still missing |
| realistic packaged beta fixture (`package-info.json` + `runtime-build-info.json` + help payload) | installed **and** running receive build/commit/channel/artifactSha256/packageManifestSha256/buildTime; placement from observed package-info; `observedBuild.observed: true`, `source: runtime-root-file`; signing stays Unknown; missing records = available/tested/testReceipt; `status: Unknown` |
| stable / beta / development build-info | channel accepted and echoed in `observedBuild`; no `channel_unsupported`; installed/running channel = that channel |
| source-shaped root plus a build-info file | `observedBuild` present but `runtimeKind: source-checkout`, no installed candidate, `status: Unknown`, `verified: false` |
| trusted `createApp({ runtimeBuildInfo })` on the real owner route | running fields filled from the option; `observedBuild.source: createApp-option`; source checkout verdict still Unknown; query/header values cannot change it |
| build-info channel ≠ package-info channel / build ≠ package-info build / version ≠ package version | contradiction (`channel_disagreement` etc.) ⇒ `Mismatched`, `verified: false` |
| build-info artifactSha ≠ manifest dmg.sha256 | `artifact_hash_disagreement` ⇒ `Mismatched` |
| invalid/absent build-info | no observation, no invented defaults; same missing fields and Unknown as before |
| signing / test receipt | still Unknown/missing: no signing/integrity claim comes from build-info, no exact-candidate receipt exists |

## 5. Verification

Commands actually run in this worktree:

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v7-p010-release-runtime-build-observation.test.js` | **9 pass, 0 fail** |
| 29 related release/provenance/package/signing test files | **218 tests: 210 pass, 0 fail, 8 skipped (opt-in live E2E), exit 0** |
| `npm test` (full workspace, 26 packages) | **4882 tests: 4798 pass, 7 fail, 0 cancelled, 77 skipped**, exit 1 — 2 known worktree-env failures + **5 app.js byte-pin cascades from the 43-byte app.js change** (see §6); all other packages green |
| `npm run secret-scan` | passed — **2076 tracked text files, 0 findings** (current tree, includes this doc and the two new source/test files) |
| `git diff --check` | clean |

No network, child process, code signing, installed app or owner data was used; fixtures live in `os.tmpdir()` and are removed.

## 6. Follow-up needed: app.js byte-pin cascade (NOT waived)

`app.js` line count is still exactly **16276** and every line gate passes, but the same-line createApp option adds 43 bytes (`999858 → 999901`, sha256 `f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034`). Four evidence/validation test files pin the previous app.js bytes/digest and now fail only on that pin:

- `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` (1 test: fingerprint bytes)
- `apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js` (1 test: w417 fingerprint)
- `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` (1 test: fingerprint bytes)
- `apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js` (2 tests: `BASE_SOURCE_DIGESTS` app.js digest)

Per prior convention (SW-533, `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md`) these are refreshed by a dedicated pin-refresh task (evidence JSONs + chain assertions); they were outside this task's file scope and deliberately not edited. No fact, count, plan/report digest or verdict would change. If the integrator prefers zero app.js pin churn, the alternative is dropping the `createApp` option and keeping only the fixed-file source (then app.js is unchanged, but no trusted server-side injection path exists).

The other two full-suite failures are the known worktree-environment facts also seen by w539: `v10-r01-real-source-manifest.test.js` requires branch `main`, and `v7-p003-egress-consume-once-validation.test.js` W518 pre-fix needs the main checkout's `node_modules`.

Related run excluded only the two opt-in live E2E suites (8 skips).

## 7. What W378-G4 still lacks (not closed by this slice)

- **No production producer.** `scripts/v64-package-helpers.mjs` was read but not changed: no packaging helper writes `runtime-build-info.json` yet, and the packaging channels remain stable/development only (`channelPlan("beta")` still throws; no beta app bundle/profile/port/DMG). The packaged fixture is synthetic; the real packaging integration must emit the build-info file (or the launcher must pass the createApp option) before a real installed build can be observed.
- **No real artifact/signature.** `artifactSha256` is only what the server-owned build-info (or package manifest) declares. The adapter does not hash the running app tree, re-hash the DMG, run `codesign`/`notarytool`/Gatekeeper/Authenticode or verify a signature/team identity. Signing stays Unknown without observed signing evidence; there is no certificate chain or notarization proof.
- **No real test receipt or exact-candidate install.** Real runs still miss available/tested/testReceipt (and executablePath/placement evidence), so the route remains `Unknown`; a complete `Verified` is not reachable from this slice.
- **No actual executable-path observation** (intentionally not accepted from build-info so route responses cannot leak paths). `channelIsolation` is therefore still `Unknown` (`placement_incomplete`: executablePath) even for the packaged beta fixture; `channel_unsupported` is gone for the three supported channels.
- **No real beta artifact/install.** No beta packaging, real package build, codesign/notarization, installed-app smoke or test receipt was produced or exercised.
- **Core limitation text is out of scope and now stale.** `RELEASE_PROVENANCE_LIMITS` in `packages/shall-product/src/releaseProvenance.js` (line ~115) still says "no runtime route observes its own build, commit, channel or artifact hash". The route/adapters now can (from a server-owned build-info); the lead should refresh that core limitation sentence and the two beta-channel test assertions pinning it (they are untouched here and currently still pass because the core text was not edited).
- **Documentation staleness W544-F1 remains** (older docs/dated snapshots); not in scope. UI (`v3-client.js`) was not touched, so `observedBuild` is API-visible only, not rendered.
- **Build-info validity != authenticity.** A local file under runtimeRoot is trusted at the same level as package.json/package-info.json; it is server-owned but not signed. A same-user attacker who can already rewrite the runtime files can also rewrite this file; this is not tamper-proof attestation.

**Evidence label:** FIXTURE_TESTED (synthetic temp packaged fixtures + real createApp route) · W378-G4 remains PARTIAL/OPEN · no release GO.
