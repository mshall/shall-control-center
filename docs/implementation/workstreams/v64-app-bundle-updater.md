# V6.4 §8 D08 — macOS app-bundle updater prototype (ad-hoc, explicit consent)

**Status:** PROTOTYPE BUILT · FIXTURE_TESTED · VERIFIED_TEST (macOS arm64; real temp template `.app` copies + real `/usr/bin/codesign` + `/usr/bin/plutil`) · **NOT wired to the shipped updater** · **NO production signing**
**Worker:** `w150-bundle-updater` · **Branch:** `swarm/v64-bundle-updater` · **Base:** `2297e1303af735a44022c885a1525327c6875055`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-bundle-updater`
**Commit:** `f1848a6690d4f76d37a3584ca25e698e6e3da70d` (script + test + evidence) · this handoff follows in a docs-only commit on the same branch
**As of:** 2026-12-22 10:30 GST (Asia/Dubai)

> **Verdict (honest):** a standalone, explicitly-consented prototype now performs a **real full-bundle update** on temp copies of the repo template `.app`: it validates the signed source + hash-pinned candidate, stages the complete candidate, stamps `CFBundleShortVersionString`/`CFBundleVersion` from the candidate manifest with `plutil`, keeps a byte-identical backup of the old bundle, swaps by same-volume renames, re-signs with `codesign --force --timestamp=none --sign -` (**ad-hoc only**), and verifies `codesign --verify --deep --strict` exits **0** plus the post-sign tree still matches the manifest. Injected post-swap failures, real `codesign` failures and a post-sign manifest mismatch all roll back to the **previous bytes + signature**; owner data outside the app is untouched. **This is not a production signing path** — no Developer ID, no notarization, no Gatekeeper claim, no publisher signature model — and **it is not wired to `scripts/shall-updates.mjs`**; that engine's `unsupported_app_bundle` guard is unchanged and stays in force. D08 as a shipped updater remains open.

## 1. Scope files (new only)

| File | Purpose |
| --- | --- |
| `scripts/app-bundle-updater.mjs` | **New** — standalone macOS bundle updater prototype + CLI (`plan` : `apply` : `rollback`). Library API exported for tests. No edits to any existing script. |
| `apps/local-runtime/test/v64-app-bundle-updater.test.js` | **New** — 10-test default-run suite (clean skip on non-macOS): real temp copies of `packaging/macos/Shall Control Center.app`, real ad-hoc `codesign`, real `plutil`, full apply/rollback/failure/refusal/CLI/static tests. Writes the evidence JSON on a passing macOS run. |
| `reports/evidence/v64-app-bundle-updater-2026-12-22.json` | **New** — machine-readable evidence from the passing run (`ok:true`, 10 cases, 29 candidate refusals, 7 source refusals, tool hashes). |
| `docs/implementation/workstreams/v64-app-bundle-updater.md` | **New** — this handoff. |

No existing product file was changed: `scripts/shall-updates.mjs`, `apps/local-runtime/src/app.js`, the v3 client, packaging scripts, existing tests and installed apps are untouched. No merge, rebase or push. Every test fixture is a fresh `mkdtemp` copy of the repo template removed in `t.after`; the installed `~/Applications/Shall Control Center.app` is never opened, copied or launched. No server, port, network or owner profile is used.

## 2. API and CLI

**Library API (all synchronous):**

| Function | Consent | Result |
| --- | --- | --- |
| `planBundleUpdate({ appDir, candidateDir })` | none; **read-only** | `{ ok:true, code:'plan_ready', planDigest, plan, candidateId, bundleId, fromVersion, toVersion, warnings }` or `{ ok:false, code, message, ... }`. `planDigest` = sha256 of canonical JSON of schema, absolute appDir/candidateDir, candidateId, bundleId, from/to versions, manifest sha256, candidate Info.plist sha256, payload entry count/total bytes, source version/signature, `requiresAdHocSigning:true`. Deterministic for the same source + candidate. |
| `applyBundleUpdate({ appDir, candidateDir, planDigest, confirm:true, keepBackup=true, hooks? })` | **`confirm === true` AND the exact 64-hex `planDigest`** from `planBundleUpdate` | Re-validates + recomputes the plan first; refuses `consent_required` / `plan_digest_mismatch` before any directory is created. `keepBackup:false` removes the backup only after a verified update. `hooks.afterSwap({appDir,backupDir,fromVersion,toVersion})` is a synchronous **test seam** only (no CLI flag). |
| `rollbackBundleUpdate({ appDir, backupDir, confirm:true })` | **`confirm === true`** | Restores the retained sibling backup (must be named `<app>.backup-*` next to appDir and pass `codesign --verify --deep --strict` before the swap); verifies the restored bundle again; removes the replaced new bundle. |

**CLI** (prints JSON; exit 0 on ok, 1 on refusal, 2 on bad arguments):

```bash
node scripts/app-bundle-updater.mjs plan --app <path.app> --candidate <dir>
node scripts/app-bundle-updater.mjs apply --app <path.app> --candidate <dir> \
     --plan-digest <sha256> --confirm [--discard-backup]
node scripts/app-bundle-updater.mjs rollback --app <path.app> \
     --backup <path.app.backup-...> --confirm
node scripts/app-bundle-updater.mjs --help
```

`--help` states: **AD-HOC signing only**, **NOT a production signing or distribution path**, no Developer ID / notarization, **NOT wired to `scripts/shall-updates.mjs`**.

## 3. Candidate manifest contract — `shall.app-bundle-update-candidate/v1`

A candidate directory contains `bundle-manifest.json` (regular file, not a symlink) and `app/` (the complete replacement bundle payload, unsigned). Shape (example shortened):

```json
{
  "schema": "shall.app-bundle-update-candidate/v1",
  "candidateId": "3.1.0-v64-1",
  "bundleId": "com.shall.controlcenter.personal",
  "createdAt": "2026-12-22T06:00:00.000Z",
  "fromVersion": { "shortVersion": "3.0.0", "build": "300" },
  "toVersion":   { "shortVersion": "3.1.0", "build": "301" },
  "payload": {
    "root": "app",
    "rootMode": "0755",
    "entryCount": 7,
    "totalBytes": 100000,
    "entries": [
      { "path": "Contents/Info.plist", "type": "file", "mode": "0644", "size": 1091, "sha256": "…64 lowercase hex…" },
      { "path": "Contents/Resources", "type": "directory", "mode": "0755" },
      { "path": "Contents/Resources/alias.js", "type": "symlink", "target": "feature.js" }
    ]
  }
}
```

**Strict validation before any mutation** (all in `loadCandidateBundle`):

- exact top-level fields only — an unknown field such as `signature` is `manifest_schema_invalid` (no candidate signature/trust model is modelled);
- `schema` exact; `candidateId` `[A-Za-z0-9][A-Za-z0-9._+-]{0,127}`; `bundleId` dotted identifier; `createdAt` parseable ISO; `fromVersion`/`toVersion` each `{shortVersion: digits/dots, build: 1–18 digits}`; `toVersion` must be **strictly greater** (`shortVersion` numeric compare, then numeric `build`) → else `version_not_upgrade`;
- `payload.root === 'app'`, `rootMode` a 4-digit octal mode matching the real `app/` dir, `entryCount === entries.length`, `totalBytes === sum(file sizes)`; no duplicate paths;
- every path is a relative POSIX path with no empty/dot/`..` segment, no leading/trailing slash, no backslash/NUL/control char → else `payload_path_invalid`; absolute or parent paths are refused;
- full exact inventory: the real `app/` tree is walked with `lstat` (never following links) and compared entry by entry — unlisted → `payload_extra_entry`; missing → `payload_missing_entry`; type/size/sha256/mode mismatch → `payload_type_mismatch` / `payload_size_mismatch` / `payload_hash_mismatch` / `payload_mode_mismatch`; symlink target mismatch → `payload_symlink_target_mismatch`;
- symlinks: target must be non-empty, relative, no backslash/NUL, and lexically resolve inside the bundle root → absolute or escaping links are `payload_symlink_escape` (checked for listed entries, symlink chains and even unlisted actual links); symlink cycles → `payload_symlink_loop`; in-bundle relative links (e.g. `Contents/Resources/feature-alias.js -> feature.js`) are allowed and copied verbatim;
- **unsigned payload**: any path segment `_CodeSignature` → `candidate_signature_present`;
- required bundle shape: `Contents/Info.plist` regular file, `plutil`-parseable, `CFBundlePackageType === 'APPL'`, `CFBundleIdentifier === manifest.bundleId`, `Contents/MacOS` + launcher `Contents/MacOS/<CFBundleExecutable>` regular file with an execute bit (else `candidate_launcher_missing` / `candidate_launcher_not_executable`), `Contents/Resources` directory (else `candidate_resources_missing`); missing/invalid plist → `candidate_info_plist_missing` / `candidate_info_plist_invalid`; wrong package type → `candidate_not_an_app`; wrong bundle id → `candidate_bundle_id_mismatch`; version mismatch → `candidate_plist_version_mismatch`;
- **Info.plist version**: the candidate plist must declare the `fromVersion` pair (allowed — the updater will stamp the new version from the manifest) **or** the `toVersion` pair; any other pair is refused.

**Source validation** (`loadSourceBundle`): real directory whose basename ends `.app` (not a symlink); every symlink relative and inside the bundle (`source_symlink_escape`); valid Info.plist with `CFBundleIdentifier`, `APPL`, existing executable; existing signature via `codesign --verify --deep --strict --verbose=2` exit 0 (unsigned → `source_unsigned`; tampered/broken → `source_signature_invalid`); signature kind must be `adhoc` → else `unsupported_source_signature` (the prototype will not downgrade another signature to ad-hoc); source bundleId must equal `manifest.bundleId` (`bundle_id_mismatch`); source `shortVersion`/`build` must equal `manifest.fromVersion` (`source_version_mismatch`).

## 4. Apply sequence and rollback

1. **Consent**: require `confirm === true` and a 64-hex `planDigest`; else `consent_required`, `mutated:false`.
2. **Re-validate**: recompute the plan from the current source + candidate (candidate schema/payload, source signature/version). A changed but valid candidate yields `plan_digest_mismatch`; a tampered payload yields its integrity code (e.g. `payload_hash_mismatch`). Nothing is written.
3. **Stage**: `mkdtemp` a sibling `.Shall Control Center.app.staging-*` on the **same volume**; copy every manifest entry (dirs/files with their manifest mode, symlinks verbatim); verify the staged tree against the manifest exactly (`staging_verification_failed` on any mismatch). On any failure the staging dir is removed and the app is untouched.
4. **Version stamp**: with `/usr/bin/plutil -replace CFBundleShortVersionString -string <to.shortVersion>` and `-replace CFBundleVersion -string <to.build>` on the staged `Contents/Info.plist`; confirm only those two keys changed (deep-compare rest of the plist), both values equal `manifest.toVersion`, `plutil -lint` exits 0, mode restored. Re-verify the staged tree against the manifest (Info.plist override hash/size).
5. **Backup + swap**: reserve a sibling backup name (`<app>.backup-<UTC stamp>-<rand>`), `rename(appDir → backupDir)`, `rename(stagingDir → appDir)` (each rename is atomic on the same volume; there is a brief path gap between the two). If the second rename fails, the backup is renamed back.
6. **Post-swap work**: optional test hook; `/usr/bin/codesign --force --timestamp=none --sign - <appDir>`; `/usr/bin/codesign --verify --deep --strict --verbose=2 <appDir>` exit 0; `codesign -dv --verbose=4` reports `Signature=adhoc`; post-sign tree diff allows new entries only under `Contents/_CodeSignature/` and requires `Contents/_CodeSignature/CodeResources`; final `plutil -lint` + version extraction must equal `manifest.toVersion`.
7. **Failure after swap** (any of hook throw, codesign failure, verify failure, post-sign mismatch, plist final failure): move the failed new bundle to `.failed-*`, `rename(backupDir → appDir)`, verify restored `codesign --verify --deep --strict` exit 0 + original `shortVersion`/`build`, then delete the failed new bundle. Result has `ok:false`, the failing `code`, `rolledBack:true`, `rollbackVerified:true`, and a `rollback` object. If rollback itself fails the result keeps the original code but reports `rolledBack:false`, `rollbackVerified:false` and the still-existing `backupDir` (never hides a failed rollback).
8. **Success**: `ok:true`, `code:'updated'`, `updated:true`, `appDir`, `backupDir` (null if `keepBackup:false`), `backupRetained`, `signature:{mode:'ad-hoc', identity:'-', verified:true, signatureKind:'adhoc', verification:'codesign --verify --deep --strict'}`, `infoPlist:{updatedFromManifest:true, shortVersion, build, sha256Before, sha256After, sizeAfter, lint:'ok'}`, `payload:{entryCount, totalBytes, verified, candidateManifestSha256}`, `warnings` (the six ad-hoc limits).

**Explicit rollback**: validate `appDir` + sibling `backupDir` (`<app>.backup-*`), read both plists (bundleId must match; same version/build refused `backup_same_version`), verify the backup with `codesign --verify --deep --strict`, swap (new → `.replaced-*`, backup → appDir), verify restored signature + version; on failure put both back; on success delete `.replaced-*`. Returns `ok:true, code:'rolled_back', restoredVersion, replacedVersion, restoredFrom, signature:{mode:'ad-hoc', verified:true}`.

**Key refusal codes**: `consent_required`, `plan_digest_mismatch`, `manifest_invalid_json`, `manifest_schema_invalid`, `payload_path_invalid`, `payload_hash_mismatch`, `payload_size_mismatch`, `payload_mode_mismatch`, `payload_type_mismatch`, `payload_extra_entry`, `payload_missing_entry`, `payload_symlink_escape`, `payload_symlink_loop`, `payload_symlink_target_mismatch`, `candidate_signature_present`, `candidate_info_plist_missing`, `candidate_info_plist_invalid`, `candidate_not_an_app`, `candidate_bundle_id_mismatch`, `candidate_plist_version_mismatch`, `candidate_launcher_missing`, `candidate_launcher_not_executable`, `candidate_resources_missing`, `version_not_upgrade`, `source_missing`, `source_not_an_app_bundle`, `source_unsigned`, `source_signature_invalid`, `source_symlink_escape`, `source_version_mismatch`, `bundle_id_mismatch`, `unsupported_source_signature`, `staging_failed`, `info_plist_update_failed`, `backup_failed`, `swap_failed`, `codesign_failed`, `codesign_verification_failed`, `post_sign_verification_failed`, `post_swap_hook_failed`, `rollback_failed`, `rollback_verification_failed`, `backup_path_invalid`, `backup_signature_invalid`, `backup_bundle_mismatch`, `backup_same_version`.

## 5. Tests and evidence

Run 2026-12-22 from the worktree root (Node v24.15.0, macOS arm64, template `.app` unsigned in git; test signs each temp source with `codesign --force --timestamp=none --sign -`):

```bash
node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-updater.test.js
# tests 10 · pass 10 · fail 0 · skipped 0 · duration ≈2.26 s
```

| # | Test | Pins (actual observed values in evidence) |
| --- | --- | --- |
| 1 | plan is read-only, deterministic, consent requires confirm + exact planDigest | `plan_ready`, deterministic digest, schema `shall.app-bundle-update-plan/v1`, source signature `adhoc`, payload 7 entries; app/owner/siblings unchanged; refusals `consent_required` (no options, confirm-only, digest-only, confirm:false, malformed digest) and `plan_digest_mismatch` (wrong 64-hex digest) with `mutated:false` |
| 2 | apply replaces the full bundle, stamps Info.plist from manifest, ad-hoc signs + verifies, keeps byte-identical backup, owner untouched | 3.0.0/300 → 3.1.0/301; candidate plist stayed 3.0.0 and was stamped via plutil (`sha256Before ≠ sha256After`), extract 3.1.0/301, lint 0; codesign verify exit 0, `Signature=adhoc`, CodeResources new/changed; new feature.js present, source-only resource removed, launcher updated 0755, safe relative symlink preserved; backup snapshot equals original (digest `3c361713…fbeda`), backup codesign verify 0 at 3.0.0/300; owner snapshot unchanged; no staging leftovers; re-plan refused `source_version_mismatch` |
| 3 | explicit rollback restores previous bytes + signature | rollback without confirm → `consent_required`; with confirm → `rolled_back`, restored 3.0.0/300, snapshot digest back to original `3c361713…fbeda`, codesign verify 0, `adhoc`, backup consumed, owner unchanged |
| 4 | automatic rollback on post-swap failure | 3 scenarios each `ok:false` + `rolledBack:true` + `rollbackVerified:true` + snapshot back to original + codesign verify 0: (a) `post_swap_hook_failed` (hook throws), (b) `codesign_failed` (hook removes staged Info.plist → real codesign failure), (c) `post_sign_verification_failed` (hook rewrites staged feature.js → codesign succeeds but tree no longer matches manifest) |
| 5 | refuses tampered/incomplete/escaping/schema-bad candidates without mutation | **29 refusals**: hash/size/mode/type mismatches, extra/missing entries, symlink target retarget, relative/absolute/list unlisted escaping symlinks, symlink loop, `_CodeSignature` present, invalid JSON, wrong schema/unknown signature field/unknown entry field/bad count/bad sha/bad mode, path traversal/absolute manifest path, plist version pair mismatch, bundle id mismatch, missing Info.plist/launcher/Resources, non-APPL, non-executable launcher, non-upgrade version, payload root symlink; source/owner unchanged, no staging/backup created |
| 6 | refuses unsigned/tampered/wrong-version/wrong-bundle/escaping-symlink sources | **7 refusals**: `source_unsigned`, `source_signature_invalid`, `source_version_mismatch`, `source_symlink_escape`, `bundle_id_mismatch`, `source_not_an_app_bundle` (not `.app`), `source_not_an_app_bundle` (symlink appDir); each with no mutation |
| 7 | plan→apply drift refused without mutation | payload tamper after plan → `payload_hash_mismatch`; re-packed still-valid candidate (candidateId changed) with old digest → `plan_digest_mismatch` (`mutated:false`, app unchanged); re-plan + consent then applies ok |
| 8 | CLI requires `--confirm`, prints JSON, help states ad-hoc limits | help exit 0 mentions AD-HOC / NOT production / Developer ID / notarization / NOT wired; CLI plan exit 0 read-only; apply without `--confirm` exit 1 `consent_required` with app unchanged; rollback missing backup → `backup_path_invalid`; rollback without `--confirm` → `consent_required`; unknown command exit 2 |
| 9 | `keepBackup:false` removes backup only after verified update | `backupRetained:false`, `backupDir:null`, no backup sibling, codesign verify 0, plist 3.1.0/301, owner unchanged; rollback without backup → `backup_path_invalid` |
| 10 | static boundary | only `node:` imports; no imported local/engine module; `AD_HOC_IDENTITY = '-'`; regex pins `'--force','--timestamp=none','--sign', AD_HOC_IDENTITY` and `'--verify','--deep','--strict'`; code contains no `--options runtime`, `notarytool`, `stapler`, `spctl`, `Developer ID Application:` or non-`-` `--sign` identity; engine still contains `unsupported_app_bundle` + `signed_app_bundle_updater` and never references `app-bundle-updater` / `applyBundleUpdate` / `planBundleUpdate` |

Evidence (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`, written by the passing run before the docs-only commit): `ok:true`, `casesCompleted:10`, `expectedCases:10`, started `2026-12-22T06:26:06.644Z`, finished `2026-12-22T06:26:08.859Z` UTC; `artifacts.script.sha256 = 5d093957…4ea2d8d`, test sha `1bcaba5c…0a84c`, engine sha `00ae0807…6d31a3`; template committed unsigned (6 entries, Info.plist sha `5f663fcb…b9c1f`). `artifacts.engineContainsUnsupportedAppBundle:true`, `engineReferencesUpdaterModule:false`, `scriptImportsOnlyNodeBuiltins:true`.

Optional env override: `SHALL_V64_APP_BUNDLE_UPDATER_EVIDENCE=/tmp/out.json` (default committed path). On non-macOS the suite is a clean skip and does not write/overwrite evidence.

Full local-runtime regression (final files, 2026-12-22, Node v24.15.0, macOS arm64; includes the 10 new tests):

```bash
node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
# tests 924 · pass 903 · fail 0 · cancelled 0 · skipped 21 · duration ≈166.4 s · exit 0
```

The 21 skips are the pre-existing opt-in skips (including the app-bundle e2e default skip); all existing update tests stay green and `node --check scripts/app-bundle-updater.mjs` + the new test file pass.

## 6. Limits / not claimed

| Area | Prototype does | **Not claimed / not done** |
| --- | --- | --- |
| Signing identity | `codesign --force --timestamp=none --sign -` (ad-hoc `-`) | **No Developer ID Application**, no hardened runtime, no secure timestamp, no entitlements provisioning |
| Trust / distribution | Local `codesign --verify --deep --strict` exit 0; `Signature=adhoc` | **No notarization** (`notarytool`/`stapler` never invoked), no Gatekeeper/`spctl` assessment. An ad-hoc signature is not a trust claim: another Mac will still block a quarantined download. **Do not call this production signing.** |
| Candidate trust | sha256 integrity manifest, exact tree match, strict schema | **No publisher signature / trust anchor / revocation / network check.** Anyone who can write the candidate directory can rewrite manifest + payload. |
| Signed content scope | Replaces full outer bundle; re-signs the outer bundle after content change; template `.app` (shell-script launcher + icns) plus resources | **No nested code signing**: helpers/frameworks/dylibs/embedded Mach-O (bundled Node, native host `ShallHost`) are not individually signed; the full 1,474-file packaged app and its 30 symlinks were not exercised (in-bundle relative symlinks are supported and tested on the minimal fixture). A candidate payload must be unsigned (no `_CodeSignature`). |
| Source acceptance | Valid existing **ad-hoc** signature required; other signature kinds refused (`unsupported_source_signature`) | No Developer ID-signed source support; no adopt/import flow for an installed app (`appDir` must be passed explicitly; no `.app` root concept in the shipped engine). |
| Swap / crash safety | Full backup rename; two same-volume atomic renames; in-process rollback on any caught post-swap failure (hook, codesign, verify, manifest/plist check); explicit rollback to retained backup | **No crash journal / recovery**: a power loss between the two renames is not recovered automatically (a sibling `.backup-*` remains for manual recovery). There is a brief app-path gap between the renames (no `renameatx_np` swap). |
| Info.plist/version | `manifest.toVersion` stamped with `plutil -replace` into the staged copy; only those two keys changed; `plutil -lint`; final extract verified; source version must match `manifest.fromVersion`; strictly increasing `toVersion` | No CFBundleVersion format migration beyond the manifest's digits; no downgrade/pinned-version support; candidate plist must pair-declare fromVersion or toVersion. |
| Integration | Standalone module + CLI | **Not wired** to `scripts/shall-updates.mjs`, any route, UI, update center, consent store or install receipt. The existing engine still refuses bundle-shaped trees with `unsupported_app_bundle` at preview/apply; `scripts/shall-updates.mjs` byte-identical to base (`00ae0807…6d31a3`). |
| Test environment | macOS arm64, Node v24.15.0; every fixture is a fresh `mkdtemp` copy of the repo template, ad-hoc signed by the test; no installed app/owner data/network/server/port | Not a test of the full packaged DMG; not a notarization/Gatekeeper evaluation; no payload code is executed. |

**D08 status:** a prototype proves the mechanics (consent-bound plan, strict manifest validation, full staging, plist version stamping, backup, renames, ad-hoc re-sign after content replacement, verification and rollback). It does **not** complete D08 as a shipped updater: wiring this into the product without weakening the existing guard requires a real signing/trust model (Developer ID + hardened runtime + notarization + Gatekeeper evaluation), candidate publisher authenticity, nested-code signing policy, full-bundle symlink policy validation, crash recovery, consent UI/route integration, and an explicit decision to supersede the `unsupported_app_bundle` guard.

## 7. Reproduce

```bash
node --test --test-reporter=spec apps/local-runtime/test/v64-app-bundle-updater.test.js
node --check scripts/app-bundle-updater.mjs
node scripts/app-bundle-updater.mjs --help
```

See section 5 for per-test observations and evidence values. Full local-runtime regression command (all other tests unchanged):

```bash
node --test --test-concurrency=1 --test-reporter=spec apps/local-runtime/test/*.test.js
```
