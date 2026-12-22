# V6.4 §8 D08 — explicit manual CLI around the macOS app-bundle updater prototype

**Status:** EXPLICIT CLI BUILT · FIXTURE_TESTED · VERIFIED_TEST (macOS arm64, real temp template `.app` copies, real `/usr/bin/codesign` + `/usr/bin/plutil`) · **AD-HOC PROTOTYPE ONLY** · **NOT wired to the shipped updater** · **NO production signing**
**Worker:** `w170-updater-cli` · **Branch:** `swarm/v64-updater-cli` · **Base:** `69ed76f05b453ede44e463d8da16268c2783d12a`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-updater-cli`
**Commit:** `18f4eb49bf9e1f88ee166bb67e4967a5313c4eb3` (CLI + test) · this handoff follows in a docs-only commit on the same branch
**As of:** 2026-12-22 12:38 GST (Asia/Dubai)

> **Verdict (honest):** a new standalone, manual-only CLI (`scripts/shall-app-bundle-update.mjs`) now wraps the existing D08 prototype's exported `planBundleUpdate` / `applyBundleUpdate` / `rollbackBundleUpdate` API and adds `status`, JSON-only command output, version-bound consent (`--confirm-version` plus the exact `--plan-digest`), retained-backup reporting and explicit exit codes. The prototype module and its semantics are **byte-identical to base**, the shipped `scripts/shall-updates.mjs` engine is **byte-identical to base** and still refuses bundle-shaped trees with `unsupported_app_bundle`; this CLI is not imported by the engine, app.js, the v3 client or any route/UI. **It is still ad-hoc only, offline, manual, single-process, outer-bundle-only and not a production signing/notarization path.** D08 as a shipped updater remains open/Partial.

## 1. Files changed (scope only)

| File | Change |
| --- | --- |
| `scripts/shall-app-bundle-update.mjs` | **New** (495 lines, mode 0755) — explicit manual CLI around the prototype module: `status` / `plan` / `apply` / `rollback`, JSON output, `--confirm-version` + `--plan-digest` consent binding, backup path reporting, ad-hoc warnings, exit codes 0/1/2. Imports only `node:` builtins and `./app-bundle-updater.mjs`. |
| `apps/local-runtime/test/v64-updater-cli.test.js` | **New** (644 lines) — 7-test default-run macOS suite (clean skip elsewhere), real temp copies of the repo template `.app`, real ad-hoc `codesign`/`plutil`; no evidence file written. |
| `docs/implementation/workstreams/v64-updater-cli.md` | **New** — this handoff. |

Byte-identical to base (unchanged): `scripts/app-bundle-updater.mjs` sha256 `5d093957b18d0c10a117d24c45a34e578555cb5a1736b8272554504754ea2d8d`; `scripts/shall-updates.mjs` sha256 `00ae0807a04d5b1b48ef287fef5de7a588b67208078c765b06a7970e316d31a3`. No changes to `app.js`, the v3 client, packaging, the installed app, existing tests or `reports/evidence/*` (no evidence file is added by this scoped change). No merge, rebase or push. Every test fixture is a fresh `mkdtemp` copy of `packaging/macos/Shall Control Center.app`, removed in `t.after`; the installed `~/Applications/Shall Control Center.app` is never opened, copied or launched.

## 2. CLI contract

```bash
node scripts/shall-app-bundle-update.mjs status --app <path.app>
node scripts/shall-app-bundle-update.mjs plan --app <path.app> --candidate <dir>
node scripts/shall-app-bundle-update.mjs apply --app <path.app> --candidate <dir> \
     --plan-digest <sha256> --confirm-version <targetShortVersion> [--discard-backup]
node scripts/shall-app-bundle-update.mjs rollback --app <path.app> \
     --backup <path.app.backup-...> --confirm-version <restoreShortVersion>
node scripts/shall-app-bundle-update.mjs --help
```

**Exit codes:** `0` ok · `1` refusal/failure (JSON `ok:false` + machine `code` + `message`; `mutated:false` on wrapper refusals and pre-mutation prototype refusals) · `2` usage error (`invalid_arguments` or `invalid_command`). Every command except `--help` prints JSON on stdout.

| Command | Mutation / consent | Result highlights |
| --- | --- | --- |
| `status` | **Read-only.** Uses the prototype's exported `loadSourceBundle` source validation (so an unsigned/tampered source is refused with its `source_*` code and exit 1; it is not reported as `status_ready`). | `ok:true`, `code:'status_ready'`, `appDir`, `bundleId`, `version:{shortVersion,build}`, `signature:{kind,verified,adHoc}`, `updateable` (true only for an ad-hoc source), `backups[]` (sibling `<app>.backup-*` real dirs: `path`, `readable`, `bundleId`, `version`, `signature{kind,adHoc,verified}`, or `readable:false` + message). |
| `plan` | **Read-only.** Calls `planBundleUpdate`; validates the signed source + candidate manifest/payload; writes nothing. | Prototype plan result unchanged: `ok:true`, `code:'plan_ready'`, `planDigest`, `plan`, `candidateId`, `bundleId`, `fromVersion`, `toVersion`, `warnings`. |
| `apply` | Requires **both** `--plan-digest` (exact 64-character lowercase hex, else `consent_required` exit 1) **and** `--confirm-version` equal to the fresh plan's `toVersion.shortVersion` (else `confirm_version_mismatch`, `mutated:false`, exit 1). Only then calls `applyBundleUpdate` with `confirm:true` and the supplied digest; the prototype re-validates the plan and digest again before touching anything. | Prototype result unchanged: on success `code:'updated'`, `updated:true`, `fromVersion`/`toVersion`, `backupDir` (absolute retained sibling backup path), `backupRetained`, `signature.mode:'ad-hoc'`, `signature.identity:'-'`, `signature.signatureKind:'adhoc'`, `infoPlist`, `payload`, `warnings`. `--discard-backup` passes `keepBackup:false` (backup removed only after a verified update; `backupDir:null`, `backupRetained:false`). |
| `rollback` | Requires `--backup` and `--confirm-version` equal to the backup bundle's `CFBundleShortVersionString` (read read-only via `plutil` before any mutation), else `consent_required` / `confirm_version_mismatch` with `mutated:false`. Then calls `rollbackBundleUpdate` with `confirm:true`. | Prototype result unchanged: `code:'rolled_back'`, `restoredVersion`, `replacedVersion`, `restoredFrom`, `signature`, `warnings`. The backup is consumed. |

**Flag notes:** `--confirm` is accepted only for prototype-CLI compatibility and never replaces `--confirm-version`. `--json` is accepted for symmetry; output is always JSON. Each command rejects flags that do not apply to it (exit 2). Paths are used exactly as passed (the engine resolves them); there is no default app path and no auto-discovery.

**Result envelope:** every JSON result (success or refusal) additionally carries `schema:'shall.app-bundle-update-cli-result/v1'`, `command`, `warnings` (the prototype `AD_HOC_LIMITATIONS` text — present even on refusals), `adHocSigningOnly:true`, `autoRun:false`. Successful plan/apply/rollback payloads are the prototype results with those additive wrapper fields.

**Refusal codes:** prototype codes pass through unchanged (`unsupported_platform`, `source_missing`, `source_unsigned`, `source_signature_invalid`, `unsupported_source_signature`, `payload_hash_mismatch`, `payload_size_mismatch`, `plan_digest_mismatch`, `backup_path_invalid`, `backup_signature_invalid`, `codesign_failed`, …). Wrapper-added codes: `confirm_version_mismatch` (consent version differs from the plan target / backup version), `consent_required` (missing/malformed digest or confirm-version; wrapper wording), `invalid_arguments` / `invalid_command` (exit 2), `internal_error` (unexpected exception, exit 1). `backup_bundle_invalid` is returned by the wrapper when the backup plist cannot be read for the version check before calling the engine.

## 3. Safety boundaries (deliberate)

- **Never auto-runs.** The module only exports `runCli` and executes it under `if (invokedDirectly())`. There are no timers, watchers, schedulers, daemons, network modules/calls, downloads, retries or environment-driven targets. Every action needs an explicit command with explicit paths; only `apply`/`rollback` can mutate and only after the consent checks above.
- **Not wired to anything shipped.** The new CLI imports only `node:` builtins and `./app-bundle-updater.mjs`. `scripts/shall-updates.mjs` never references the prototype or this CLI and keeps `unsupported_app_bundle` + `signed_app_bundle_updater`; no route, UI, app.js or packaging file changed.
- **Ad-hoc only, as the prototype.** Re-signing is done by the prototype with `codesign --force --timestamp=none --sign -`; the new CLI never signs itself and never passes any other identity. No Developer ID Application identity, no hardened runtime, no secure timestamp, no notarization, no Gatekeeper/`spctl` claim. The candidate manifest is a sha256 integrity manifest, not a publisher signature/trust anchor.
- **Prototype limits still apply.** Outer bundle only (nested Mach-O code is not re-signed); payload must be unsigned (no `_CodeSignature`); no crash journal/recovery between renames; tested only on temp copies of the minimal repo template `.app`; no full packaged DMG run; owner data outside the app is untouched.
- **`--discard-backup` trades away rollback** after a verified apply; the default keeps the full old bundle and reports `backupDir`.
- **Evidence-file side effect:** the existing `v64-app-bundle-updater.test.js` rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json` on a passing macOS run. The verification runs below set `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w170-updater-cli/evidence.json` so `reports/` stays untouched (git status clean after both suites). The new suite writes no evidence.

## 4. Tests and verification (final files, 2026-12-22, macOS arm64, Node v24.15.0, `/usr/bin/codesign` + `/usr/bin/plutil`)

```bash
node --check scripts/shall-app-bundle-update.mjs
node --check apps/local-runtime/test/v64-updater-cli.test.js
node --test --test-reporter=spec apps/local-runtime/test/v64-updater-cli.test.js
# tests 7 · pass 7 · fail 0 · skipped 0 · duration ≈3.35 s · exit 0
```

| # | New test (`v64-updater-cli.test.js`) | Pins |
| --- | --- | --- |
| 1 | help and usage | `--help` names status/plan/apply/rollback, `--confirm-version`, `--plan-digest`, AD-HOC ONLY / no production signing / no Developer ID / no notarization / Gatekeeper, `unsupported_app_bundle`, "NOT wired to scripts/shall-updates.mjs", "never runs automatically". No args → help + exit 2; unknown command → JSON `invalid_command` exit 2; missing `--app`/unknown option/wrong-command flag → `invalid_arguments` exit 2; `apply` without consent flags refuses `consent_required` (`missing:['--plan-digest','--confirm-version']`, `mutated:false`) **before touching nonexistent paths**. |
| 2 | status is read-only | Signed 3.0.0/300 copy → `status_ready`, bundleId, version, `signature{kind:'adhoc',verified:true,adHoc:true}`, `updateable:true`, `backups:[]`, `autoRun:false`, `adHocSigningOnly:true`, full warnings; tree + directory listing unchanged. Missing app → `source_missing` exit 1; unsigned copy → `source_unsigned` exit 1 with tree unchanged. |
| 3 | plan read-only + exact consent + apply | `plan` → `plan_ready`, 64-hex digest, 3.0.0/300 → 3.1.0/301, read-only. `apply` refusals with zero mutation: digest only / version only / `--confirm` only / malformed digest (`consent_required`, `mutated:false`), wrong version (`confirm_version_mismatch`, expected/provided), wrong 64-hex digest (`plan_digest_mismatch`), payload tamper after plan (`payload_hash_mismatch`). Then fresh candidate + fresh plan + exact digest/version → exit 0 `updated`: plist 3.1.0/301, `codesign --verify --deep --strict` 0, ad-hoc signature fields, `backupDir` exists and contains a byte+mode-identical signed 3.0.0/300 copy (`codesign --verify` 0), no staging/replaced leftovers, owner data unchanged. `status` afterwards shows 3.1.0/301 and one readable backup at that path with old version/signature. |
| 4 | rollback version consent | After real CLI apply: missing `--confirm-version` and `--confirm` alone → `consent_required` `mutated:false`; wrong `--confirm-version` (current 3.1.0 instead of backup 3.0.0) → `confirm_version_mismatch` (`expectedVersion:'3.0.0'`, `restoredVersion:{shortVersion:'3.0.0',build:'300'}`), app + backup unchanged; nonexistent backup → `backup_path_invalid`; correct `--confirm-version 3.0.0` → exit 0 `rolled_back`, restored/replaced versions, `restoredFrom` = backup path, ad-hoc verified signature, **byte+mode snapshot equals original source**, `codesign --verify` 0, plist 3.0.0, backup consumed, no leftovers, owner data unchanged; replay → `backup_path_invalid`; `status` shows 3.0.0, no backups. |
| 5 | `--discard-backup` | Exact consent apply with `--discard-backup` → exit 0 `updated`, `backupRetained:false`, `backupDir:null`, no backup dir, verified `codesign --verify` 0, plist 3.1.0/301, owner unchanged; `status` lists no backups; rollback with matching confirm-version but missing backup → `backup_path_invalid` and app still 3.1.0. |
| 6 | changed candidate after plan | Second still-valid candidate (different candidateId/content) with the first plan's digest → exit 1 `plan_digest_mismatch`, `mutated:false`, `providedPlanDigest`/`expectedPlanDigest` differ, app snapshot unchanged, no backup/leftovers. |
| 7 | static boundary | Imports only `node:` builtins + `./app-bundle-updater.mjs`; no dynamic import; `if (invokedDirectly())`; no timers/http/net/dgram/fetch; no `--options runtime`/`notarytool`/`stapler`/`spctl`/`Developer ID Application:` or `--sign` in CLI code (it delegates signing to the prototype); prototype still uses `AD_HOC_IDENTITY = '-'` and verify flags; warning array imported/applied; engine still has `unsupported_app_bundle` + `signed_app_bundle_updater` and contains none of `app-bundle-updater`, `shall-app-bundle-update`, `planBundleUpdate`, `applyBundleUpdate`, `rollbackBundleUpdate`. |

**Targeted bundle/updater run** (new suite + existing prototype suite + existing guard suite; evidence redirected):

```bash
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w170-updater-cli/evidence.json \
  node --test --test-reporter=spec \
  apps/local-runtime/test/v64-app-bundle-updater.test.js \
  apps/local-runtime/test/v64-appbundle-refuse.test.js \
  apps/local-runtime/test/v64-updater-cli.test.js
# tests 26 · pass 26 · fail 0 · skipped 0 · duration ≈3.28 s · exit 0
```

**Full local-runtime suite (final committed files, 974 tests):**

```bash
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w170-updater-cli/evidence.json \
  node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
# tests 974 · pass 951 · fail 0 · cancelled 0 · skipped 23 · duration ≈209.6 s · exit 0
```

All 7 new tests pass in that run; the 23 skips are pre-existing opt-in gates (the app-bundle e2e default skip among them). `git status --short` is empty after the runs (tracked evidence untouched via the env override). The prototype suite is 10/10 and the guard suite 9/9 inside the same targeted/full runs.

## 5. Limits / not claimed; D08 status

| Area | This CLI adds | **Not claimed / still open** |
| --- | --- | --- |
| Operator entry point | Real explicit manual CLI: status, read-only plan, consent-bound apply, explicit rollback, JSON refusals, exit codes, backup path listing, ad-hoc warnings on every result | **Not a shipped updater**: not wired to `scripts/shall-updates.mjs`, routes, UI, app.js, packaging or the update center. No install-root/adopt flow. The engine still refuses bundle-shaped trees with `unsupported_app_bundle`. |
| Consent | `--plan-digest` must be the exact 64-hex digest from a fresh plan; `--confirm-version` must equal the plan's target short version (apply) or the backup's short version (rollback); checks refuse before mutation | Not a cryptographic publisher signature / candidate trust anchor; manifest is sha256 integrity only. No revocation/network check. |
| Signing / distribution | Delegates only to the prototype's `codesign --force --timestamp=none --sign -` (ad-hoc `-`) and its `--verify --deep --strict` | **No Developer ID Application**, no hardened runtime, no secure timestamp, no notarization, no Gatekeeper claim, no nested Mach-O signing; outer bundle only; template `.app` only. |
| Swap / recovery | Reuses the prototype's full sibling backup, two renames, in-process rollback on post-swap failure, explicit verified rollback and retained `backupDir` | No crash journal / power-loss recovery between renames; brief path gap; `--discard-backup` removes the rollback path on purpose. |
| Status | Read-only source validation + version/bundle id/signature + retained sibling backup inventory (paths for rollback) | Uses prototype source validation: unsigned/tampered sources return `source_*` exit 1 instead of an informational unsigned status; only `<app>.backup-*` non-symlink siblings are listed; no network/update-available check. |
| Test environment | Real macOS temp copies, real codesign/plutil, snapshots, no installed app/owner profile/network/server/port touched | Not the full packaged DMG/nested runtime; no notarization/Gatekeeper evaluation; payload code is never executed. |

**D08 status:** D08 now has an **explicit manual CLI** around the working ad-hoc prototype (real plan/apply/rollback/status with stronger, version-bound consent and clear refusals), but it **does not complete D08 as a shipped updater**. Remaining for that: real signing/trust model (Developer ID + hardened runtime + notarization + Gatekeeper evaluation), candidate publisher authenticity, nested-code signing policy, full-bundle symlink policy validation, crash recovery, consent/store UI/route integration, and a decision to supersede the existing `unsupported_app_bundle` guard — none of which this change touches.

## 6. Reproduce

```bash
node --check scripts/shall-app-bundle-update.mjs
node scripts/shall-app-bundle-update.mjs --help
node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-updater.test.js
node --test --test-reporter=spec apps/local-runtime/test/v64-appbundle-refuse.test.js
node --test --test-reporter=spec apps/local-runtime/test/v64-updater-cli.test.js
SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/w170-updater-cli/evidence.json \
  node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
```

`node scripts/shall-app-bundle-update.mjs --help` prints the full flags, exit-code table and the AD-HOC ONLY / not-production / not-wired warning. See §4 for observations pinned by each test.
