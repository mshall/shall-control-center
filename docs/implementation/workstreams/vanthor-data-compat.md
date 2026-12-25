# VANTHOR-DATA-COMPAT — Vanthor identity compatibility (data dir, config namespace, env aliases, migration)

**Status:** BUILT + FIXTURE_TESTED (focused local tests; **not wired, not pushed, not merged**) · **Branch:** `swarm/vanthor-data-compat` · **Base:** `ceec52326149c96ffb39345fc14c515e673fa40d` · **Date:** 2026-12-25
**Scope files (all new, additive; no shared file edited):**
- `apps/local-runtime/src/vanthorDataCompat.js` — helpers, planner, executor, stable-identity exception map
- `apps/local-runtime/test/vanthor-data-compat.test.js` — focused synthetic-fixture tests
- `docs/implementation/workstreams/vanthor-data-compat.md` — this document

**Follow-up `VANTHOR-VSA-FIXES` (branch `swarm/vanthor-vsa-fixes`, base `070265cf`):** corrected the migration secret-exclusion wording (VSA-F1), serialized stale-lock reclaim with a guard + dev/ino recheck (VSA-F2), and shared the env-suffix classifier with the now default-deny `vanthorIdentity` allowlist (VSA-F3). Details in §4.2/§7/§8 and the security-audit addendum.

**Boundaries held:** local-only; no push/PR/merge/fetch/gh; no Kiorly; zero spend; no credentials/Keychain/live data/network/deploy; no bundle/signing/OAuth identifier change; no pins/R01/ledger/other tests touched.

## Outcome

Vanthor's new identity is prepared **as an additive compatibility layer**, not a rename of anything on disk or in the schema. The module is a pure, wiring-ready library built on Node built-ins, the shared `vanthorIdentity` env-suffix classifier and the existing `shall-backup` secret-path denylist:

- **Canonical app/data dir `vanthor`** (`<base>/vanthor/data`) with discovery of the actual legacy names found in the repo: `shall-control-center` (stable), `shall-control-center-dev`, `shall-control-center-beta`, and the Windows `%LOCALAPPDATA%\ShallControlCenter\<profile>` vendor layout.
- **Env aliases:** `VANTHOR_<SUFFIX>` wins whenever the own property is present (even `''` — matching w704 `vanthorIdentity.resolveEnv`), else `SHALL_<SUFFIX>`, else the caller fallback. Stable-identity and secret-like suffixes stay legacy-only and reports never carry values.
- **Config namespace:** client preference/config keys move to `vanthor.<stem>` (from `shall.<stem>`) with **read-only** legacy fallback; writes go to the canonical key only; legacy values are never copied or deleted by a read; descriptors never include values.
- **Migration:** side-effect-free plan → verified staging copy (size + sha256 + mode) → source re-verification → **atomic rename** onto an absent/empty canonical target. The legacy dir is never written, renamed or deleted. Foreign non-empty targets are refused. Symlinks, special files and traversal-shaped paths block the plan. Secret exclusion is by **relative path name only** (the existing `shall-backup` secret-path denylist, not content scanning): matching entries are excluded before any read, while every other regular file is read, hashed and copied byte-for-byte into the local target even if its content looks secret. Journal + staging make partial failures resumable; an exclusive `wx` lock with serialized, inode-checked stale-pid reclaim stops concurrent runs.
- **Stable identifiers:** explicit, frozen `STABLE_IDENTITY_EXCEPTIONS` / `STABLE_IDENTITY_EXCEPTION_MAP` with reason / owner / risk / migrationStrategy / reviewCondition for every listed bundle id, signing identity, Keychain service/access group/channel, OAuth client/callback, device pairing identifier, DB schema/table/filename and security-audit identifier.
- **Focused tests:** **33 / 33 pass** (after the VSA follow-up) with synthetic temp-dir fixtures only; repo **secret-scan: 0 findings**; `git diff --check` clean. Exact evidence is in §7.

> **Note:** The helper is deliberately **not** wired into `brand.js`, `app.js`, `scripts/shall.mjs`, `v3-client.js`, launcher configs or the DB in this slice. Lead integration is required (checklist in §6). Until wired, runtime behaviour is unchanged.

---

## 1. Canonical / legacy data dirs

`platformCompatPaths({ platform, env, home })` is pure (no filesystem I/O):

| Platform | Base | Canonical data dir | Legacy profile data dirs discovered |
| --- | --- | --- | --- |
| macOS (`darwin`) | `~/Library/Application Support` | `<base>/vanthor/data` | `<base>/shall-control-center{,-dev,-beta}/data` |
| Windows (`win32`) | `%LOCALAPPDATA%` | `<base>/vanthor/data` | `<base>/ShallControlCenter/shall-control-center{,-dev,-beta}/data` |
| Linux/other | `$XDG_DATA_HOME` or `~/.local/share` | `<base>/vanthor/data` | `<base>/shall-control-center{,-dev,-beta}/data` |

`resolveDataDirCompat({platform, env, home})` → `{ dataDir, appRoot, source, legacy, canonicalDefault, explicitOverride }`; precedence:

| # | Env state | Result | `source` |
| --- | --- | --- | --- |
| 1 | `VANTHOR_DATA_DIR` present and non-empty | `resolve(value)` | `VANTHOR_DATA_DIR` |
| 2 | `VANTHOR_DATA_DIR` present but empty/whitespace | canonical platform default, **never** legacy fallback | `platform-default` |
| 3 | `SHALL_DATA_DIR` present and non-empty (legacy) | `resolve(value)` — legacy override honoured read-only | `SHALL_DATA_DIR` |
| 4 | none / empty legacy | `<base>/vanthor/data` | `platform-default` |

`resolveVanthorDataDir(options)` is the string convenience wrapper for `brand.js`-style callers.

`discoverLegacyDataSources({platform, env, home})` is read-only and returns every candidate (`id`, `name`, `dataDir`, `appRoot`, `state: 'directory' | 'symlink' | 'not-directory' | 'missing'`, `exists`, `explicitEnv`, `eligibleForAutoPlan`). `SHALL_DATA_DIR` becomes an explicit `legacy-env-override` candidate when set. Only the stable platform-default directory with no env override is `eligibleForAutoPlan`. A symlinked profile dir or data dir is reported as `symlink` and is never eligible. The dev/beta channels and Windows vendor layout are **discovered but never silently merged** into the stable canonical dir.

## 2. Environment aliases (values never in descriptors)

| Function / constant | Contract |
| --- | --- |
| `envAliasNames(suffix)` | `{ canonical: 'VANTHOR_<suffix>', legacy: 'SHALL_<suffix>' }` |
| `resolveEnvCompat(env, suffix, fallback)` | `VANTHOR_<suffix>` wins if own property present (even `''`), else `SHALL_<suffix>`, else `fallback`. Returns `{suffix, canonical, legacy, value, source, present, aliasMode, classification}`. |
| `describeEnvCompat(env, suffix)` | Value-free descriptor for logs/plans: names, source, present, aliasMode, classification, `secret`; for non-secret suffixes only `hasValue`/`valueLength`; **never** `value`. |
| `classifyEnvSuffix(suffix)` | `'aliasable'` · `'secret'` · `'stable-identity'` |
| `isSecretEnvSuffix(suffix)` | secret-token-match on `SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE|PWD|KEY|KEYS|APIKEY|API_KEY|CREDENTIAL|COOKIE|AUTH|PRIVATE` |
| `STABLE_IDENTITY_ENV_SUFFIXES` | `KEYCHAIN_CHANNEL`, `PROFILE_NAME`, `CHANNEL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` |

- **Only `aliasable` suffixes may read `VANTHOR_*`.** Stable-identity suffixes (which select the Keychain service channel/profile and the OAuth client/callback) and secret-like suffixes are read from `SHALL_*` only; a `VANTHOR_*` variant is ignored by construction. Those env names are listed in the stable-identity map.
- `suffix` is the part after the prefix (e.g. `PORT`, `DATA_DIR`); a suffix that already starts with `VANTHOR_`/`SHALL_` is rejected with a `TypeError` to prevent double prefixing.
- **Shared classifier (VSA-F3):** `vanthorIdentity.js` now owns `STABLE_IDENTITY_ENV_SUFFIXES`, `isSecretEnvSuffix` and the classification used here. `vanthorIdentity.envAliases`/`resolveEnv*` are **default-deny**: only the six explicit `SAFE_ENV_ALIAS_SUFFIXES` literals (`DATA_DIR`, `STATE_DIR`, `RUN_DIR`, `LOG_DIR`, `HOST`, `PROFILE_CONFIG`) are accepted; secret-like, stable-identity and unlisted suffixes throw `TypeError` before any env object is read. `resolveEnvCompat` keeps its documented contract (any classified `aliasable` suffix) for an explicitly chosen suffix.
- **No environment value is ever logged, copied, aliased or returned by an env descriptor.** Secret-like suffixes get no length/presence metadata beyond `present`.

## 3. Config namespace (`vanthor.*` + legacy read fallback)

- `canonicalConfigKey('v3.theme' | 'shall.v3.theme' | 'vanthor.v3.theme')` → `vanthor.v3.theme`.
- `legacyConfigKey(...)` → `shall.v3.theme`.
- `readConfigCompat(storage, key, { legacyAliases })` → reads canonical first, then `shall.<stem>`, then explicit aliases (e.g. `shall-theme` for the classic theme key). `getItem` returning `null`/`undefined` means missing; `''` is a real value. **Read-only:** accepts only `getItem`; never calls `setItem`/`removeItem`, never copies a legacy value into the canonical key.
- `describeConfigCompat(...)` → key names, found, source, `secretLike` only; **no value** (use for diagnostics).
- `writeConfigCompat(storage, key, value)` → writes **only** `vanthor.<stem>`; leaves legacy keys untouched so a rollback still sees them. Returns `{wrote:true, key, legacyWritten:false, legacyRemoved:false}`.
- `isSecretConfigKey(key)` is true for token/secret/password/credential/cookie/auth/scope/hint/nonce/verifier/private-key-like stems (`v3.computeTokens`, `v3.accountHint`); those values are never included in descriptors.
- Persisted **server** state keys and schema strings (`workforce_settings` `v7.*` rows; `shall.v7*.state.v1` fields) are data identifiers, not presentation config: they stay verbatim (see `persisted-state.workforce-settings-keys` below). Only client preference keys participate in the `vanthor.*` namespace.

## 4. Migration plan / executor

### 4.1 Plan — `planVanthorDataMigration(options)` (no writes)

Inputs: `sourceDir`/`targetDir` optional (absolute or resolved against cwd), else platform defaults; `platform`, `env`, `home`, injectable `clock`, optional `maxEntries`/`maxBytes`.

| Plan `status` | Meaning |
| --- | --- |
| `ready` | Safe entries found; `planId`, `entries`, `excluded`, `counts`, `targetState`, `sourceKind` populated |
| `no-legacy-source` | Fresh install: default legacy stable dir missing → nothing to do |
| `no-safe-entries` | Legacy dir exists but no safe non-secret entries (only secret/excluded) |
| `explicit-data-dir-in-use` | `VANTHOR_DATA_DIR`/`SHALL_DATA_DIR` override in effect; caller must pass explicit `sourceDir`/`targetDir` to plan a move |
| `blocked` | `code` + `blocked[]` explain why nothing may run |

- `planId = computeMigrationPlanId({sourceDir, targetDir, entries})` → `mig_<24 hex>`: deterministic sha256 over source/target + canonical entry tuples (path/type/mode/size/sha256). Executor refuses a plan whose recomputed id differs.
- Scan is read-only and deterministic: all dirs/files sorted; files carry `size`, `sha256`, `mode` (permission bits 0..0o777); dirs carry `mode`.
- **Exclusions (`excluded[]` = path + rule id only, no bytes read):** the existing `shall-backup` `DEFAULT_SECRET_PATH_RULES` denylist (`isDefaultSecretPath`), including secret dirs (`.ssh`, `secrets`, … via a child probe), dotenv files, token/secret/credential files, private-key/keystore extensions, device secrets, recovery keys, credential stores.
- **Blocks the whole plan (`blocked[]`):** any symlink (file or dir; never followed), special file (FIFO/socket/device), traversal/unsafe relative path, unreadable source, source changed during scan, entry/byte limit exceeded. The executor refuses `blocked` plans rather than silently dropping linked data.
- **Path safety:** `normaliseCompatRelativePath` / `classifyCompatPath` reject absolute paths, drive prefixes, `\`, NUL, empty/dot/dot-dot segments, colon segments (Windows ADS) and over-long paths before any join; `absInside(root, rel)` re-checks containment. Source/target may not be equal, nested or a filesystem root (`SOURCE_EQUALS_TARGET`, `PATH_OVERLAP`, `ROOT_PATH_REFUSED`).
- Symlinked **default** legacy profile dir (`<base>/shall-control-center`) and symlinked target are detected and blocked.

### 4.2 Executor — `executeVanthorDataMigration(plan, options)` (structured, never throws for expected FS outcomes)

Work files live beside the target (same filesystem for atomic rename), tagged by target-path hash:
`<dirname(target)>/.vanthor-data-compat.<tag>.{journal.json,staging,lock}` via `vanthorCompatWorkPaths(targetDir)`, plus a short-lived `<lock>.reclaim` guard while a stale lock is being reclaimed.
Journal = metadata-only JSON (`schema`, `version`, `planId`, dirs, phase, manifest entries, `progress`, attempts, timestamps; no file bytes or env values). Journal mode `0o600`, staging mode `0o700`, new work dir `0o700`; an existing work dir's mode is not changed.

Flow (phases `preflight → staging → verify → commit → complete`):

1. Validate plan shape/version/plan integrity (`ERR_PLAN_INTEGRITY` for tampered/rehashed traversal entries), paths, overlap.
2. Require source root = real directory (not symlink). Read journal if present; for the same plan `planId`/dirs/manifest must match (`JOURNAL_MISMATCH`/`JOURNAL_CORRUPT`, journal never overwritten/deleted on refusal). If a **new** plan (different `planId`) supersedes an abandoned **uncommitted** journal while the target is absent/empty, our own staging+journal are renamed aside to `*.stale-<pid>-<rand>` (quarantine, never deleted) and the new plan starts clean; a completed journal or a non-empty target still refuses `JOURNAL_MISMATCH`. A live, malformed, symlink or foreign lock (or an existing reclaim guard) → `status:'locked'`, `ERR_MIGRATION_LOCKED`.
3. Target checks: symlink/non-dir → `TARGET_UNSAFE`; non-empty and not matching manifest → `TARGET_NOT_EMPTY` (nothing written); existing matching manifest → `already-migrated` (verified no-op, no files rewritten); empty dir is allowed (later `rmdir` of the empty dir only, then rename).
4. Staging: create/reuse only when a journal proves it is ours (`STAGING_CONFLICT`/`STAGING_UNSAFE` refuse otherwise). Directories first (mode preserved); files: skip if staged and sha256+size+mode already match (counts `verifiedExisting`), else `copyFileSync` into staging (only regular staging files), `chmod` to source mode, then verify size + sha256 + mode; journal progress persisted after each file.
5. Full staging manifest verification, then **source re-verification** against the manifest (`SOURCE_CHANGED` blocks; lineage preserved). Mark journal `staged`.
6. Commit: re-check target; absent/empty → journal `committing` → **`renameSync(stagingDir, targetDir)`** (atomic, same FS). If a previous run already renamed (target matches) → recovered as `already-migrated` and journal completed. Verify target manifest again; mark journal `complete`.
7. Finally: lock released. Staging is gone (renamed); source untouched (byte/mode/mtime identical in tests).

**Lock and stale-lock reclaim (VSA-F2).** Lock creation is atomic `openSync(lockPath, 'wx', 0o600)` with `chmod 0o600`; the owner document carries `pid`, `planId`, `at`. A lock whose documented pid is confirmed dead is reclaimed only by the holder of the sibling guard `<lock>.reclaim` (also created atomically with `wx`, mode `0o600`). Under that guard the reclaimer re-observes the lock, compares `lstat` dev/ino identity **immediately before the single unlink** of exactly the stale inode, then retries the normal `wx` creation. A second reclaimer that finds the guard fails closed (`status:'locked'`); if it acquires the guard after the first released it, it re-observes the winner's fresh live lock (or races the atomic `wx`) and never unlinks a live lock. Exactly one reclaimer can enter `runLocked`. A guard left behind by a crashed reclaimer is fail-closed and needs operator cleanup only after confirming no migration is running. `hooks.beforeLockReclaim` is called after observing a stale lock and before taking the guard; it exists only for deterministic concurrency tests.

Guarantees / refusals:
- Legacy source is **never** written, renamed or deleted; it is the retained backup and is re-verified before commit. No additional backup copy is made (that would only duplicate the same bytes).
- Only `class:'safe'` manifest entries are staged. `safe` is a path-name decision only: entries whose relative name matches the `shall-backup` secret-path denylist are never read or copied, but the contents of all other regular files are read, hashed and copied byte-for-byte **without content scanning**.
- No destructive overwrite: foreign non-empty target refused; no recursive delete anywhere; the only removed directory is an **empty** target dir right before rename; only our own temp/journal/lock/staging files are written/unlinked.
- File/dir permission bits are preserved; `0o000` secret files do not block (proved never opened).
- Interrupted runs resume: journal + staging retained; already-verified staged files are not recopied; tampered staging is detected and recopied from source; crash after rename but before journal completion recovers via manifest verification. A new plan after a source change quarantines the abandoned uncommitted staging/journal (when the target is still absent/empty) and migrates afresh; a diverged/foreign non-empty target is refused.
- Unverified target drift after completion → `TARGET_VERIFY_FAILED`, never overwritten; an unowned staging dir with no journal → `STAGING_CONFLICT`, never deleted.
- Hooks (`options.hooks.beforeCopy/afterCopy/beforeCommit/afterCommit`, `beforeLockReclaim`) exist **only** for deterministic failure-injection/concurrency tests.
- Result (JSON): `{ schema:'vanthor.data-compat.execution.v1', version:1, ok, status, code?, planId, sourceDir, targetDir, phase, migrated, verified?, resumable?, counts:{entries,directories,files,bytes,copied,verifiedExisting,excluded}, journalPath?, detailCode? }` — relative paths/counts/hashes/codes only, never file contents or env values. Error paths do not include thrown messages.

Executor statuses: `migrated` · `already-migrated` · `no-legacy-source` · `no-safe-entries` · `explicit-data-dir-in-use` · `blocked` · `invalid-plan` · `failed` · `locked`.
`VANTHOR_COMPAT_CODES` = 25 stable error codes (`ERR_SYMLINK_REFUSED`, `ERR_TRAVERSAL_REFUSED`, `ERR_TARGET_NOT_EMPTY`, `ERR_TARGET_UNSAFE`, `ERR_JOURNAL_MISMATCH`, `ERR_COPY_VERIFY_FAILED`, `ERR_TARGET_VERIFY_FAILED`, `ERR_MIGRATION_LOCKED`, …).

## 5. Stable-identity compatibility exception map (MUST stay unchanged)

Exported from `vanthorDataCompat.js` (frozen): `STABLE_IDENTITY_EXCEPTIONS` (array), `STABLE_IDENTITY_EXCEPTION_MAP` (id → entry), `STABLE_IDENTITY_CATEGORIES`, `findStableIdentityException(idOrIdentifier)`. Each entry has `id`, `category`, `identifier`, `identifiers[]` (exact matchable strings), `surfaces[]` (repo source of truth), `reason`, `owner`, `risk`, `migrationStrategy`, `reviewCondition`. **Nothing in this workstream renames, aliases or re-keys any of them.** Representative map (full reason text in code; `migrationStrategy` in every row is "keep verbatim / no rename in this workstream" unless stated otherwise):

| Exception id | Identifier | Owner | Risk | Migration strategy | Review condition |
| --- | --- | --- | --- | --- | --- |
| `bundle-id.stable` | com.shall.controlcenter.personal | macOS release/packaging owner | high | Keep verbatim; no alias or rename. A Vanthor display name may only change CFBundleDisplayName/CFBundleName in a separately reviewed packaging change. | Only with an owner-approved, signed migration proving existing TCC grants, login items, update channel and the installed bundle remain reachable for both identifiers; requires packaged round-trip evidence. Not in VANTHOR-DATA-COMPAT. |
| `bundle-id.development` | com.shall.controlcenter.dev | macOS release/packaging owner | high | Keep verbatim; no alias or rename. | Same as bundle-id.stable plus a channel-isolation proof (stable and development never share a placement, port, profile or keychain service). |
| `bundle-id.beta` | com.shall.controlcenter.beta | macOS release/packaging owner | high | Keep verbatim; no alias or rename. | Same as bundle-id.stable plus channel-isolation proof and an actual beta artifact test before any change. |
| `bundle-id.lanternmeadows` | com.shall.controlcenter.lanternmeadows | game-reference / iOS wrapper owner | low | Keep verbatim; rename only alongside a review of the simulator wrapper build script. | Only if the game reference wrapper is deliberately retired or rebuilt; owner review of build-lantern-ios.mjs evidence. |
| `signing.macos` | ad-hoc codesign (--sign -, no Developer ID, no notarization, no Team ID) | macOS release/packaging owner | high | Keep existing ad-hoc signing mode and identity; no signing, bundle, entitlement or notarization change in this workstream. | Explicit owner release-signing decision with a signing identity plan, notarization/update verification and packaged-app smoke before any change. |
| `keychain.service-prefix` | com.shall.controlcenter.credentials | credential-vault owner (V6.5 §6.4) | high | Keep verbatim. Do not re-key, copy, alias or delete existing Keychain items; no Keychain access in this workstream. | Only a separately owner-approved credential migration that reads old items in place, writes new ones with explicit consent and has rollback/verification; never as part of a display-brand change. |
| `keychain.channel-profiles` | shall-control-center / shall-control-center-dev channel ids | credential-vault owner (V6.5 §6.4) | high | Keep profile/channel values and env names verbatim; do not add VANTHOR_KEYCHAIN_CHANNEL aliases. | Only after a channel-isolation + credential migration review proving both bundles still address exactly their own items. |
| `keychain.account-namespace` | shall.plugins.connections (vault account namespace, `${namespace}.v1.${connectionId}`) | credential-vault owner (V6.5 §6.4) | high | Keep verbatim; no namespace rename, no alias lookup and no copy of secret material. | Only a credential-vault migration with dual-read compatibility, explicit owner authorization, rollback and Keychain isolation evidence. |
| `keychain.access-group` | unset — no keychain-access-groups / kSecAttrAccessGroup entitlement is declared | macOS release/packaging owner + credential-vault owner | high | Keep absent; do not add or change access groups, entitlements or signing identifiers in this workstream. | Only with an entitlement/signing review, explicit owner approval and evidence that existing items remain readable by the same helper after the change. |
| `oauth.google.credentials-env` | SHALL_GOOGLE_CLIENT_ID / SHALL_GOOGLE_CLIENT_SECRET / SHALL_GOOGLE_REDIRECT_URI | auth/identity owner | high | Keep env names and values verbatim; VANTHOR_* aliases are refused for these suffixes by classifyEnvSuffix/resolveEnvCompat. | Only with a new owner-managed Google Cloud OAuth client, re-consent plan, callback verification and secret handling review. |
| `oauth.google.callback-routes` | /api/v1/auth/google/start and /api/v1/auth/google/callback | auth/identity owner | high | Keep routes and the redirect URI verbatim; do not add a Vanthor-branded callback path in this workstream. | Only after registering and verifying the new redirect URI with the OAuth provider and keeping the old callback working through a transition; owner sign-off. |
| `oauth.plugin.callback-route` | /api/v1/plugins/connections/:provider/callback | plugin-connection owner (V6.5 §6) | high | Keep route and provider flow clientId/redirectUri descriptors verbatim; no new brand-specific callback path. | Only after re-verifying every installed provider flow descriptor and adding a dual-callback compatibility window approved by the owner. |
| `device.pairing.state` | workforce_settings key v7.remoteMobile.state.v1 + schema shall.v7RemoteMobile.state.v1 | device-pairing owner | high | Keep key and schema verbatim; no in-place rename or copy of pairing state in this workstream. | Only with a paired-device state migration that keeps old rows readable, preserves/revokes pairings correctly and is owner-approved. |
| `device.pairing.claim-domain` | shall-mobile-claim-session:v1: (claim-session token hash domain) | device-pairing owner | high | Keep domain string verbatim; never rehash or copy claim-session secrets. | Only with an explicit claim-session migration/expiry plan and owner approval. |
| `device.pairing.identity-strings` | mobile-pairing / mobile-pairing-challenge context identifiers and d_ device-id prefix | device-pairing owner | high | Keep verbatim; do not rename pairing tables (pairing_tokens/device_policies) or re-issue existing device ids. | Only with a paired-device data migration + revocation plan, owner sign-off and evidence existing devices still authorise or are deliberately re-paired. |
| `database.filename` | shall-control-center.db (+ -wal / -shm sidecars) | storage owner | high | Keep filename unchanged. The data-dir migration copies the DB (and sidecars) byte-for-byte under the same name into the canonical vanthor/data directory. | Only with a dedicated DB relocation/renaming migration that proves existing DB/WAL/SHM and backup/restore compatibility; never in a brand rename. |
| `database.schema-migrations` | schema_migrations table + numbered migration filenames (0001_init.sql … 0070_*) | storage owner | high | Keep table name and migration filenames verbatim; add new numbered migrations only when a data change is explicitly required (not needed for this rename). | Only an owner-approved schema migration with upgrade/downgrade and restore verification; not a compatibility-helper concern. |
| `database.table-names` | existing table names (audit_events, workforce_settings, pairing_tokens, device_policies, shall_accounts, shall_account_security_audit, prompt_runs, …) | storage owner | high | Keep all existing table names verbatim (including those with the shall_ prefix). No migration in this workstream alters schema/table names. | Only a dedicated, owner-approved schema migration with full backup/restore and integrity-chain evidence. |
| `security-audit.actions` | audit_events.action values v7.boundary.sink, approval.context, scheduler.tick_failed, goal.*, schedule.* | security audit owner | high | Keep action identifiers verbatim; no rewrite of historical audit rows. | Only a reviewed audit schema/version migration that preserves old action values and chain verification for both old and new rows. |
| `security-audit.restore-receipts` | restore-audit/ recovery report + receipts.jsonl (kinds backup-verified, isolated-restore) | security audit owner / restore owner | high | Keep names and receipt kinds verbatim; do not rewrite existing receipt chains. | Only with a versioned audit-chain migration that re-verifies old evidence and has owner sign-off. |
| `persisted-state.workforce-settings-keys` | workforce_settings v7.* keys and stored schema strings (e.g. v7.context.state.v1, shall.v7RemoteMobile.state.v1) | storage owner / workstream integrator | high | Keep persisted KV keys and schema strings verbatim. Do not bulk-rewrite DB content. Client preference config uses canonical vanthor.* with read-only shall.* fallback via readConfigCompat. | Only a separately approved data migration that dual-reads old rows and proves no state is lost; brand rename alone is not sufficient. |
| `persisted-config.launcher-profile` | launcher runtime-config keys SHALL_ROOT / SHALL_NODE_BIN / SHALL_PORT / SHALL_STATE_DIR | release/packaging owner | medium | Keep legacy profile keys accepted. New VANTHOR_* env aliases are resolved by resolveEnvCompat for operational suffixes; profile files are not rewritten in place by this workstream. | Only with a launcher migration that reads both profile formats and is verified against an installed bundle update round-trip. |

**Reason summary (short; full text in code):** bundle ids are LaunchServices/TCC/update/channel identity; the ad-hoc signing identity is the current code requirement; Keychain service/account/channel names are how existing credential items are addressed (a rename orphans them); OAuth client id/env/callback routes are registered with the provider; pairing key/schema/hash-domain/identity strings are persisted in existing device state; the DB filename/schema_migrations/table names/audit actions/restore receipt kinds are data and audit-chain identifiers; `v7.*` KV keys and launcher profile keys are persisted launcher state. A rename of any of those is a separate, owner-approved, verifiable migration — not a display-brand change.

A test (`exception map identifies the exact identifiers that exist in the repository (read-only)`) checks the identifiers/surfaces still appear in the repo's actual `Info.plist`, `releaseProvenance.js`, `macos-keychain-vault.mjs`, `secure-store-contract.js`, `app.js`, `remoteMobile.js`, `shall-device`, `migrate.js`, `boundarySinks.js`, `isolatedRestoreService.js`.

## 6. Wiring checklist for Lead (NOT done here; no shared files edited)

1. `brand.js::resolveDataDir`: use `resolveDataDirCompat`/`resolveVanthorDataDir`. While a legacy data dir is still the effective one (legacy fallback or no migration yet), keep serving it: **do not switch the default path to `vanthor` before the owner's data has been migrated**, or the app would look like it lost data. Suggested wiring: on startup (app stopped), plan → if `ready` execute → then use canonical dir; if `blocked`/`failed`, stay on legacy and surface the structured code.
2. `scripts/shall.mjs` `resolvePaths` and other operational env reads: route aliasable suffixes through `resolveEnvCompat` (canonical `VANTHOR_*` precedence, legacy fallback). **Do not** route `SHALL_KEYCHAIN_CHANNEL`/`SHALL_PROFILE_NAME`/`SHALL_CHANNEL`/`SHALL_GOOGLE_*`/secret-like suffixes through it — they are legacy-only by contract; leave `app.js::resolveKeychainChannel` and the OAuth env reads unchanged.
3. Client config (`v3-client.js` localStorage `shall.v3.*`/`shall-theme`): replace reads with `readConfigCompat(storage, stem, {legacyAliases})` and writes with `writeConfigCompat`; canonical keys become `vanthor.v3.*`. Reads are read-only fallback — do not bulk-copy legacy values; do not run a key-renaming sweep over localStorage. `v3.computeTokens`/`accountHint` etc. must never go through `describeConfigCompat`-style diagnostics in a way that would surface values (descriptors are value-free).
4. Migration call site: run with the runtime fully stopped, one owner action at a time; pass explicit `sourceDir`/`targetDir` for non-default channels/overrides. Do not auto-merge dev/beta/Windows vendor dirs; they are reported by discovery. Do not delete the legacy dir after migration (kept as the verified backup; owner decides later).
5. Do not rename any identifier in the exception map (bundle ids, signing, keychain service/account/channel/access group, OAuth env/client/callback routes, pairing identifiers, DB filename/schema/tables, audit actions/receipts, persisted `v7.*` keys). If a later workstream proposes such a change, it must cite the exception id, its owner and meet its `reviewCondition`.
6. Tests: `node --test apps/local-runtime/test/vanthor-data-compat.test.js` after any wiring change to the helper or its call sites. Keep pins/R01/ledger/other tests untouched.

## 7. Verification evidence (this slice)

```
node --test apps/local-runtime/test/vanthor-data-compat.test.js
  33 tests / 33 pass / 0 fail   (VSA follow-up; run 3× consecutively, stable)
node --test --experimental-test-coverage apps/local-runtime/test/vanthor-data-compat.test.js
  vanthorDataCompat.js: 96.05% lines / 77.94% branches / 98.81% functions
node scripts/secret-scan.mjs
  secret scan passed: 0 findings (current tree only)
git diff --check
  clean (before commit; no whitespace errors in the new files)
```

Test coverage (33 focused tests, synthetic temp-dir files only):
- versioned schema constants, frozen exception map fields/categories, exception identifiers still present in repo source (read-only);
- platform path model (darwin/win32/linux), `resolveDataDirCompat` precedence incl. explicit-empty canonical blocking legacy, discovery states/symlinks/env override read-only, auto-plan default, env override left alone;
- `resolveEnvCompat` canonical/legacy/empty/fallback, stable-identity + secret suffixes legacy-only and value-free descriptors;
- config namespace canonical/legacy read fallback read-only, canonical-only writes, secret-like descriptors value-free, explicit legacy alias (`shall-theme`);
- path classification (safe/secret/unsafe) and plan refusals (traversal, overlap, equal, root, tampered manifest re-hash, backslash name);
- fresh install (no writes), full migration (legacy preserved byte/mode/mtime, denylisted secret-named entries never copied/read while ordinary-named content is copied byte-for-byte (VSA-F1 characterisation), verified hashes/modes, 0o700/0o600 work files, metadata-only journal, lock released), idempotent re-run + lost-journal rebuild without copying, existing canonical target untouched / empty target allowed / target with extra post-migration data already-migrated, symlink refusals (entry/source/target), unreadable secret files excluded before read;
- partial copy failure → journal/staging retained → resume recopies only missing files, no partial target visible, no secret/hook message leaked in error result; tampered staging re-copied; before-commit and after-rename crashes recovered; staging symlink refused; live lock blocks + dead-pid stale lock reclaimed; journal mismatch/corrupt refused; existing work-dir mode not widened;
- VSA-F2 concurrency: three child-process reclaimers released together at a filesystem barrier inside the stale-observation hook → exactly one `migrated` winner, two `locked`/`ERR_MIGRATION_LOCKED`, one `enter` event, fresh lock mode 0600, no reclaim guard left, target manifest verified; replacing a stale lock with a fresh live lock before the guard is taken leaves the fresh lock untouched (`locked`); an existing `.reclaim` guard blocks reclaim, is not deleted by a loser, and reclaim succeeds after it is removed;
- VSA-F3 consistency: `vanthorDataCompat` classification equals `vanthorIdentity` classification across safe/secret/stable-identity names; only the six `SAFE_ENV_ALIAS_SUFFIXES` alias in `envAliases`; unlisted/secret/stable-identity suffixes are refused;
- source changed after plan → `COPY_VERIFY_FAILED` with no target visible → fresh plan quarantines stale staging/journal (renamed, not deleted) and migrates the new manifest; target divergence after completion → `TARGET_VERIFY_FAILED` without overwrite; unowned staging without journal → `STAGING_CONFLICT` without deletion.

Local commit on `swarm/vanthor-data-compat` (parent report records the commit SHA; branch HEAD after this commit).

## 8. Limits / honestly not done

- **Not wired and not merged/pushed.** `brand.js`, `app.js`, `scripts/shall.mjs`, `v3-client.js`, launcher files and the DB are untouched by design; runtime behaviour is unchanged until Lead wires the helpers.
- **No real data, Keychain, network, OAuth, signing, DB or live-runtime verification.** All tests use synthetic temp-dir fixtures. No Keychain or credential access occurred. Windows/Linux path model is unit-tested on macOS; actual Windows rename/chmod semantics and Linux filesystem behaviour were not executed here.
- **Only the stable platform-default legacy dir is auto-planned.** dev/beta channels, the Windows `ShallControlCenter` vendor layout and `SHALL_DATA_DIR`/`VANTHOR_DATA_DIR` overrides are discovered/reported but require explicit `sourceDir`/`targetDir`. Channel isolation is preserved (no silent merge).
- **Not a DB migration.** DB/WAL/SHM are copied byte-for-byte (hash-verified) as files while the runtime is stopped; the helper does not open SQLite, checkpoint WAL or validate schema. Stop the runtime before migrating; a live writer can cause `SOURCE_CHANGED`/`COPY_VERIFY_FAILED` or a failed commit — the helper fails closed and remains resumable, but does not coordinate with the app.
- **Backup = the untouched legacy dir + verified staging copy.** No second backup copy is made. After a successful migration the legacy dir stays as-is for rollback; the helper never deletes it.
- **If the completed target is later deleted/corrupted while the journal says `complete`,** the executor refuses with `TARGET_VERIFY_FAILED` rather than silently recopying over a target it did not verify (manual: remove the journal, then re-plan from the intact legacy dir). External deletion is not a supported migration state.
- **Secret exclusion is path-name based, not content scanning (VSA-F1).** Entries whose relative name matches the existing `shall-backup` secret-path denylist are not migrated (path + rule reported; no bytes read/copied). Any other regular file — e.g. a generic `.txt` containing a password — is read, hashed and copied byte-for-byte into the local target by design. File bytes and env values are not printed into plan/result/journal metadata, but the helper cannot classify arbitrary file content: operators must review and back up before migrating.
- **Lock concurrency is single-writer** with a serialized (`<lock>.reclaim` guard), dev/ino-checked stale-pid reclaim; PID-reuse races, a guard left by a crashed reclaimer (fail-closed) and cross-host/NFS runs are not defended. No `fsync` of the containing directory after rename (file-level fsync before journal rename only); power-loss durability of directory entries is best-effort.
- **Env alias contract is intentionally narrower than a blanket `SHALL_→VANTHOR_` rename:** stable-identity and secret-like suffixes are legacy-only; operational suffix aliasing is provided by `resolveEnvCompat` for Lead to wire where needed. w704's `vanthorIdentity.resolveEnv` is matched for own-property/empty semantics and now default-denies every suffix outside its six-name `SAFE_ENV_ALIAS_SUFFIXES`; the suffix classifier and stable-identity list are imported from `vanthorIdentity` (single definition), while `resolveEnvCompat` keeps its stricter no-prefix validation.
- **Exception map scope:** it lists the concrete high-risk identifiers found by read-only repo inspection (plus a representative set of table names and the statement that no schema/table renames occur at all). It is not a byte-complete dump of every one of the repo's ~168 tables; no schema/table/action value changes in this workstream. Adding a new stable identifier later means adding an entry (idempotent, additive).
- **No config value migration is performed:** only read-fallback + canonical write helpers. Existing localStorage `shall.*` entries remain until clients write new keys; no bulk rewrite or deletion.
