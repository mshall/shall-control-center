# V7 C3/C4 wiring — Context Manager + encrypted backup / staged restore in the real runtime

**Status:** BUILT · WIRED · FIXTURE_TESTED — owner HTTP APIs + durable versioned JSON state in the existing `workforce_settings` KV table + real profile-file/safe-snapshot encrypted backup + staged restore. Tests use a temp SQLite file through all 67 migrations, a temp dataDir, the loopback test IdP and injected clocks/security. **No migration, no `v3-client`/`v3-style`, no package index change.**
**Branch:** `swarm/v7-context-backup-wiring` · **Base:** `610e559` · **As of:** 2026-12-22 (Asia/Dubai)
**Worktree:** `.worktrees/worker-221-v7-context-wire` · **Timeline:** tree `tree-5b69afa374319480` · tasks `c3-context`, `c4-backup-security`
**Pure modules (merged, untouched):** `packages/shall-product/src/contextManager.js`, `packages/shall-backup/src/encryptedBackup.js`
**Parallel worker:** w222 owns test-only E2 harness; this slice did not touch it.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | **modified** — import, three `createApp` seams, `createV7ContextBackup(...)` instantiation, owner routes under `/api/v1/v7/context…` and `/api/v1/v7/backups…`, returned `v7ContextBackup` |
| `apps/local-runtime/src/v7ContextBackup.js` | **NEW** — runtime adapter: context persistence/validation/redaction; encrypted backup catalog, state, security gate, staging/commit, retention |
| `apps/local-runtime/test/v7-context-backup-wiring.test.js` | **NEW** — 6 tests (lifecycle/restart/tamper, provider policy/transfer, loopback-IdP auth, create/verify/secrets/tamper/ledger gate, preview/stage/selective commit, security gates/retention) |
| `docs/implementation/workstreams/v7-context-backup-wiring.md` | **NEW** — this handoff |

No other file is part of the commit. (The full-suite run rewrites `reports/evidence/v64-app-bundle-updater-2026-12-22.json` from an unrelated existing test; it was reverted and is not committed.)

---

## 2. Durable state seam (no migration)

Two additive rows in the existing `workforce_settings` KV table (`0009_workforce.sql`):

| key | value JSON |
|---|---|
| `v7.context.state.v1` | `{ schema: 'shall.v7Context.state.v1', version: 1, savedAt, digest, managerState: <ContextManager.exportState()> }` |
| `v7.backup.state.v1` | `{ schema: 'shall.v7Backup.state.v1', version: 1, savedAt, digest, backups: [...], staging: [...], security: {...}, retention }` |

- `digest` = SHA-256 over canonical JSON of the stored content (`contextStableStringify(managerState)` for context; `canonicalJson(content)` for backups).
- **It is tamper-evidence, not a MAC:** an attacker with write access to the DB can recompute it. A schema mismatch, digest mismatch, invalid manager state or invalid security metadata fails closed: `GET …/status` returns `{ ok:false, code:'v7/context-state-unreadable' | 'v7/backup-state-unreadable' }`, every other route in that family returns **503** with the same code. It never silently resets state.
- Context state is persisted after every operation that can change the manager (including lazy clock expiry on reads/summaries/retrieval); writes are skipped when the canonical manager digest is unchanged. Backup state is persisted after every mutation.
- Stored backup metadata contains only the manifest (paths/sizes/sha256/modes/mtimes, exclusion report, security metadata, counts) and archive sha256 — **never file bytes, never a passphrase**.
- **Limits:** single-process / single SQLite connection serialization only; no cross-process lock. No schema-migration path beyond the version check. Context audit grows without bound (the pure module defines no retention cap). `discard` removes a staging directory; a committed staging doc/files remain under `<dataDir>/v7-backup-staging/` (and restored/preserved copies under `v7-backup-restore/<stagingId>/`) for audit/rollback and are not auto-pruned; a crash mid-write can leave a staging directory with no metadata record.

---

## 3. `createApp` seams (all optional)

| Option | Default | Use |
|---|---|---|
| `v7BackupPassphrase` | env `SHALL_V7_BACKUP_PASSPHRASE` ?? `null` | server-side passphrase fallback for create/verify/preview/stage; a request-body `passphrase` overrides it per call. Neither is ever stored/logged/returned. |
| `v7BackupSecurity` | `null` | object or function returning authoritative `{epochs,revoked,published}` security metadata; when supplied it overrides the persisted ledger (tests). When null the persisted ledger is authoritative. |
| `v7BackupSafeSnapshot` | `null` → `buildSafeProfileSnapshot(db)` | optional adapter returning the JSON-serialisable object (or JSON string) for the `safe-snapshot` source. |

Existing `v7Now` drives all timestamps (context clock, backup `createdAt`, retention `now`). The `createApp` return object additionally exposes `v7ContextBackup` (`{ context, backups, stateKeys, … }`).

### Ownership / authentication

All routes live under `/api/v1/v7/` and get the existing central gate, with **no new per-route branch**:

- auth configured (`authConfigured || authTestMode`): signed-out → **401** `auth/not-signed-in`; signed-in non-owner → **403** `authz/route-not-wired` (the gate's instance-owner fallthrough); owner → admitted.
- auth unconfigured: legacy bootstrap-owner local behaviour is unchanged, as for every other existing route.
- Body `actor`/`owner` are discarded on context create/edit; `approvedBy` is never accepted; `currentRequirements` in a retrieve body is rejected with `400 v7/context/current-requirements-not-accepted`. Provenance owner is the bootstrap owner user id; mutation actor is the server constant `owner`.
- Never taken from a restore request: `currentSecurity`, `expectedAccountId`, `currentSchema`, `availableBytes`, file paths, archive path. The archive is resolved from the stored backup id inside the controlled archive directory.

---

## 4. C3 Context Manager HTTP API (`/api/v1/v7/context…`)

| Method + path | Behaviour |
|---|---|
| `GET /status` | `{ok, revision, indexGeneration, counts, cache, policyCount, savedAt}`; `ok:false` on corrupt state (200) |
| `GET /entries?layer=&status=&includeDeleted=1&limit=` | owner management list (module `list()`), includes proposed/excluded/revoked/expired; deleted only as content-free tombstones with `includeDeleted=1` |
| `POST /entries` | `createEntry` (validated layer/category/source/scope, redaction at rest, owner-sourced `approved:true` allowed, external sources start `proposed`/`untrusted`) → 201 `{entry}` |
| `GET /entries/:id` | redacted entry or 404 |
| `POST /entries/:id/approve` | `{trustLevel?}`; external-origin entries max out at `reviewed` (trusted request → 400) |
| `POST /entries/:id/edit` | only `title,content,category,topic,tags,reviewAt,reviewIntervalDays,expiresAt,providerDestination`; other fields → 400 `context/invalid-patch` |
| `POST /entries/:id/pin` | `{pinned?=true}` (does not bypass approval/exclusion/expiry/revocation) |
| `POST /entries/:id/exclude` · `/expire` · `/revoke` | lifecycle transitions; `revoke` immediately removes from retrieve/summary/cache/export while owner views still show content until delete |
| `DELETE /entries/:id` · `POST /entries/:id/delete` | purge to minimal tombstone (title/content/scope/source wiped) |
| `POST /entries/:id/review` | `{intervalDays?}`; sets `lastReviewedAt`, resets `reviewAt` |
| `POST /entries/:id/transfer` | `{toProjectId}` validated in the owner tenant; explicit cross-project copy only (body `explicit` is ignored, server always passes `explicit:true`); returns `{transferred, source, entry}` |
| `POST /rebuild` | clears caches, bumps `indexGeneration`, content-free audit |
| `POST /retrieve` | `{scope, query?, limit?, providerDestination?, includeOverridden?, maxContentChars?}`; only `approved` + scope-matching + destination-matching + policy-allowed; **proposed/excluded/expired/revoked/deleted are never returned**; `currentRequirements` may not come from a body |
| `POST /summarize` | eligible-only summary, provider-policy gated |
| `POST /policies` · `GET /policies` · `GET /policies/:projectId` | per-project `{projectId, approvedProviderDestinations, sensitivity?}`; project must exist in the owner tenant; no policy → local only (fail closed); change invalidates caches |
| `POST /export` | `{bundle}` from `exportBundle` (active approved by default, optional proposals; policy gated); audited |
| `GET /audit?limit=` · `GET /diagnostics` | content-free audit / content-free diagnostics |

**Validation added by the wiring (beyond the pure module):**

- entry scope keys must exactly match the layer (`personal_preference`→`ownerId`, `workspace_rule`→`workspaceId`, `project_knowledge`→`projectId`, `run_state`→`projectId+runId`, `shared_knowledge`→`shareId`); envelope scopes allow only `ownerId, workspaceId, projectId, runId, shareIds`.
- `scope.ownerId` must be the instance owner (`owner` or the bootstrap user id).
- `scope.workspaceId` must exist in the owner tenant; `scope.projectId` must exist in the owner tenant and belong to `scope.workspaceId` when both are present.
- policy/transfer target projects must exist in the owner tenant.
- restored state is structurally validated by `ContextManager.restore` + wrapper digest. DB references are validated at write time; historical entries/policies are not re-validated against live project rows at boot (a later-deleted project does not brick restore).

Redaction, trust boundary, contradiction/precedence rules, requirement validation, cache invalidation and provider policy semantics are exactly those of the merged pure module (`docs/implementation/workstreams/v7-context-manager.md`).

---

## 5. C4 encrypted backup HTTP API (`/api/v1/v7/backups…`)

Static routes are registered before `/:id` so names like `status`, `sources`, `staging`, `security`, `retention` are never parsed as an id. There is **no path parameter or request field that names a filesystem path**.

| Method + path | Behaviour |
|---|---|
| `GET /status` | state key/schema, counts, staging count, archive/staging/restore dir names (relative), security source, passphrase-seam-configured flag |
| `GET /sources` | server-owned source catalog with availability/file counts/bytes; no file contents |
| `GET /backups` · `GET /backups/:id` | stored metadata + manifest list/detail (no bytes, no passphrase) |
| `POST /backups` | body `{sources:[ids], passphrase?, excludeGlobs?}`; passphrase falls back to the env/option seam, else `400 ERR_BACKUP_WEAK_KEY`; <12 chars → `400 ERR_BACKUP_WEAK_KEY`; `includeSecretPaths` is rejected; creates archive + state record → 201 `{backup}` |
| `POST /backups/:id/verify` | body `{passphrase?}`; decrypts/authenticates; returns manifest summary; wrong key → `400 ERR_BACKUP_AUTH_FAILED`; archive bytes changed vs stored sha → `409 v7/backup/archive-integrity-failed` |
| `POST /backups/:id/preview` | body `{passphrase?, selection?, replacePaths?, overwriteExisting?}`; pure `previewRestore` with server-derived current files, expectedAccountId, currentSchema, available space, currentSecurity; returns `{preview}` (200 with `ok:false` + typed issues for gate problems) |
| `POST /backups/:id/stage` | same body; runs `stageRestore`, writes staged bytes + plan under `<dataDir>/v7-backup-staging/<stagingId>/` (0600, dir 0700), records staging metadata; returns `{staging:{stagingId, …, preview, files}}` without bytes; gate problems → 409 typed code |
| `GET /backups/staging` · `GET /backups/staging/:stagingId` | staging metadata / plan summary |
| `POST /backups/staging/:stagingId/commit` | body `{target?:'restore-dir'|'live', confirm?}`; re-runs the security gate and `commitRestore` with fresh current state; default target is the controlled restore dir; `live` requires `confirm:true` and refuses virtual snapshot entries; a second commit → 409 |
| `POST /backups/staging/:stagingId/discard` | removes staging metadata + directory |
| `POST /backups/retention/plan` | body `{keepLast?, keepDays?}`; pure `planRetention` over stored records using the injected clock; unknown fields → 400 |
| `POST /backups/retention/apply` | `{keepLast?, keepDays?, confirm:true}`; deletes the removed archive files under the controlled archive dir and the corresponding records; without `confirm:true` → 409 `v7/backup/confirm-required` |
| `GET /security` · `POST /security` | current normalized security metadata + source; replaces the persisted security ledger (validated; unknown fields/epoch domains → 400). Ignored for effective security when `v7BackupSecurity` is injected (response says `injected-seam-overrides-ledger`). |

### 5.1 Source catalog (server-owned; never caller paths)

| source id | contents (archive paths) |
|---|---|
| `settings` | `profile/settings/brand.json`, `profile/settings/capture-settings.json` (real files under dataDir if present) |
| `attachments` | regular files under `<dataDir>/attachments/**` → `profile/attachments/<rel>` |
| `previews` | regular files under `<dataDir>/previews/**` → `profile/previews/<rel>` |
| `game-projects` | regular files under `<dataDir>/game-projects/**` → `profile/game-projects/<rel>` |
| `safe-snapshot` | one virtual file `snapshot/safe-profile.json` from the adapter (default `buildSafeProfileSnapshot(db)`) |

- Directory walks skip symlinks (never follow), non-regular files, unsafe relative names; bounded to 16 levels / 4000 files. Unknown source ids → 400 `v7/backup/unknown-source`. An empty selection result → 400 `v7/backup/no-files-selected`.
- The encryptedBackup **default secret path denylist** still runs inside `createEncryptedBackup` (e.g. `.env`, `credentials.json`, `.pem|key|p12…`, auth/login/session stores) and is reported in `manifest.excluded` (path + rule only). `excludeGlobs` adds explicit exclusions. `includeSecretPaths` is not exposed.
- `plugin-connections.json` is not in the catalog (credential-adjacent metadata is deliberately excluded).
- **The live SQLite database file and the existing VACUUM-INTO `createBackup` flow are not in this catalog.** DB data is captured by the redacted JSON `safe-snapshot`; restoring the actual DB remains the existing offline backup/recovery flow.

### 5.2 Safe JSON snapshot (default adapter)

`buildSafeProfileSnapshot(db, {now})` exports application tables with:

- whole-table exclusion for `pairing_tokens`, `sessions`, `shall_account_sessions`, `shall_account_owner_proofs`, `remote_sessions`, `invites`, and `schema_migrations`; tables that cannot be read are listed in `omittedTables`;
- per-column exclusion by `isSecretLikeFieldName` (e.g. `*token_hash*`, `*secret*`, `password`, credential/key columns) recorded in `excludedColumns`;
- JSON-valued cells parsed and secret-looking keys stripped recursively; every remaining string run through the deterministic `redactSensitive` (secrets, emails, phones, patient/financial identifiers);
- per-table row cap 5000 and a 16 MiB serialised cap (marked `truncated` + `omittedTables`).

This is a **portable, privacy-filtered snapshot** — not a lossless SQL restore source. Pattern-based redaction cannot catch unlabelled free text; encrypted archives are the protection at rest. A `v7BackupSafeSnapshot` adapter can supply a different explicit snapshot; a string/object is accepted and invalid/empty data fails the request.

### 5.3 Passphrase / key handling

- Passphrase from request body or the `v7BackupPassphrase` seam (env `SHALL_V7_BACKUP_PASSPHRASE`). Weak (`<12` chars/blank/not a string) or missing → `ERR_BACKUP_WEAK_KEY` (no value echoed).
- Never written to backup state, staging metadata/doc, manifest, verification result, responses or logs; the state row is additionally checked after create and a detected passphrase aborts/removes the backup (`v7/backup/passphrase-persisted`).
- The pure module refuses (`ERR_BACKUP_KEY_LEAK`) if the passphrase appears in payload/files. Derived keys are zeroed by the module; AES-256-GCM + scrypt parameters are the merged module's fixed v1.
- No key rotation/escrow/key storage is added. No logs are written by this wiring.

### 5.4 Security / revocation / epoch gates

- `security` metadata is `{epochs:{access,device,publication}, revoked:[{id,subject,revokedAt?}], published:[{key,at?}]}` (normalized by the pure module).
- Effective current security = injected `v7BackupSecurity` seam if supplied, otherwise the persisted ledger, **plus** deterministic union of currently revoked DB devices (`devices.state='revoked' OR revoked_at IS NOT NULL`, id `device:<deviceId>`). A backup taken before a device revocation therefore fails preview/stage/commit with `ERR_BACKUP_REVOCATION_STALE`.
- Preview reports gate issues as `preview.issues` (`ERR_BACKUP_EPOCH_STALE`, `ERR_BACKUP_REVOCATION_STALE`); stage throws the first issue (409). **Commit re-runs the gate** against the current server security, so a staging created before an epoch advance/revocation cannot commit.
- `GET/POST /security` lets the owner advance epochs/record revocations in the persisted ledger; restore requests can never supply current security.
- No bypass/override flag exists. Publication replay suppression is provided by the pure module for runtime collections; this slice passes no runtime collections (`{schedules,devices,approvals,inFlightWrites}` all empty), so no schedules/devices/approvals/in-flight writes are restored or activated by it.

### 5.5 Preview → stage → commit details

- `current` = the live allow-listed profile files (settings files + the three directories), mapped to the same archive paths as the backup; `expectedAccountId` = bootstrap owner user id; `currentSchema = {version: <schema_migrations count>}`; `availableBytes` = `statfsSync(dataDir)` free bytes (skipped if unavailable); `currentSecurity` = `resolveSecurity()`.
- Default conflict policy is the pure module's: differing existing file → `keep-current` (reason `current-newer`/`current-differs`, `requiresConfirmation:true`); identical → `unchanged`; current-only files untouched; missing backup file → `add`. Replacement only through `replacePaths` (subset of the selection) or `overwriteExisting:true`, both explicit request fields. `overwriteExisting` still never touches the live DB (no DB path exists in the catalog).
- `stage` persists `staging.json` (schema `shall.v7Backup.staging.v1`) with base64 file records + `files/…` plaintext staged bytes under `<dataDir>/v7-backup-staging/<stagingId>/` (0600). A `stagingId` must match `^stg_[a-f0-9]{20}$`; anything else is rejected before any path join.
- `commit` reads the staging doc, re-evaluates the security gate, calls `commitRestore(staging, freshCurrent)` (fingerprint over path+sha256+mode+mtime — any live file change since staging → `409 ERR_BACKUP_STAGING_STALE`), and then:
  - **default `target:'restore-dir'`**: writes restored files to `<dataDir>/v7-backup-restore/<stagingId>/files/<archivePath>` and preserved originals to `…/preserved/<archivePath>`; live files are untouched. Response includes `restoreDir`, `restoredPaths`, `unchangedPaths`, `keptCurrentPaths`, `preservedFiles` (paths/sha only — **no content bytes**).
  - **`target:'live'` + `confirm:true`**: writes only the staged `add|replace` files to their fixed live profile mappings (atomic temp+rename), writes preserved originals under the restore dir first, returns `liveAppliedPaths`. Without `confirm:true` → `409 v7/backup/confirm-required`. Any `snapshot/…` virtual path in the staging → `409 v7/backup/virtual-file-not-live`; the runtime refuses any path resolving to the live SQLite database file (`v7/backup/live-database-refused`).
  - A committed staging id cannot be committed again (`v7/backup/staging-already-committed`); `discard` removes it.
- A failed gate/stale commit writes nothing to the restore dir or live files.

### 5.6 Retention

`planRetention` returns `keptIds`, `removedIds`, records and `nowMs` (union of newest `keepLast` and archives within `keepDays`); the pure module defines the semantics. `apply` is the only deleter (requires `confirm:true`): removes archive files only inside `<dataDir>/v7-backups/archives/` after resolving through the stored basename, drops the backup records, and drops staging metadata for removed archives that were never committed. `retention` in state records the last applied policy.

---

## 6. Test coverage (`apps/local-runtime/test/v7-context-backup-wiring.test.js`, 6 tests)

All runtimes use a temp SQLite file through **67 migrations**, a temp dataDir, `v7Now` injected clock, injected `v7HostResourceFacts: () => ({})`; the auth test uses the loopback IdP with `SHALL_AUTH_TEST_IDP=1`/`SHALL_AUTH_TEST_DATA=1` and the isolated test data dir. Passphrases are synthetic constants.

| Test | Covers |
|---|---|
| 1 — C3 context wiring | boot row schema/digest; create with spoofed owner/actor → server-derived; secret/email redaction in view + persisted state; external source cannot be trusted/approved on create (approval max `reviewed`, `instructionalAuthority:false`); invalid layer/scope/missing project/owner spoof → 400; unknown grant fields rejected; edit/review/pin/exclude/expire/revoke/delete; retrieve excludes excluded/revoked/expired/deleted/proposed/other-destination; pinned ordering; summaries; list filters; tombstone has no content; body `currentRequirements` refused; default provider fail-closed + no leak; cross-project isolation; audit content-free + actions; rebuild; clock-driven run_state expiry persists with `system:expiry`; restart restores revision/entries/audit; tampered manager state → `ok:false` status + 503 on all context routes |
| 2 — C3 provider policy | no policy → local only; denied retrieve/summarize/export return empty and leak no titles; invalid policy target/empty destinations → 400; set policy `local,cloud-x` → cloud allowed, local exact match; policy listed/read; narrowing invalidates caches immediately; project B fail-closed & no leakage; mismatched/missing scope refs → 400; explicit transfer to project B validated, provenance, source unchanged, invalid destination/self → 400 |
| 3 — loopback IdP auth | signed-out GET/POST on context & backup families → 401 `auth/not-signed-in`; owner GETs 200, owner create entry → server-derived owner/actor, owner backup 201; second signed-in account GET/POST (incl. spoofed identity/security) → 403 `authz/route-not-wired`; forged calls create no entry/backup/security change |
| 4 — C4 create/verify/secrets/tamper/ledger gate | boot backup state schema/digest; source catalog; unknown source → 400; arbitrary `path` body ignored; missing/weak passphrase → 400 `ERR_BACKUP_WEAK_KEY` and value not echoed; real settings+attachments+safe-snapshot create; default denylist excludes `.env`/`credentials.json`; explicit `*.log`; manifest exclusion report; response/state/any `workforce_settings` row/archive bytes contain no passphrase or secret/credential/plaintext content; decrypt with right key → snapshot excludes `pairing_tokens` table, token columns and inline JSON password/token; wrong key → `ERR_BACKUP_AUTH_FAILED`; verify right key; flipped archive byte → `409 v7/backup/archive-integrity-failed`; unknown/traversal-like id → 404/400; restart with env passphrase seam persists backups and creates without body passphrase; persisted ledger epoch advance gates old backup (`ERR_BACKUP_EPOCH_STALE` preview issue) while fresh backup previews ok |
| 5 — C4 staged restore | newer live edits after backup → preview `keep-current` (`current-newer`, `requiresConfirmation`), removed file `add`, unchanged, current-only untouched; account/schema/security checks ok; stage writes `staging.json` + `files/…` under staging dir, no live change; default commit to `v7-backup-restore/<stagingId>/files/…` restores only `add` path, keeps current, leaves live unchanged; live edit after stage → `409 ERR_BACKUP_STAGING_STALE`; selective `selection` + `replacePaths` → `replace`, preserved current bytes under `preserved/…`, response has hashes not content; live target without confirm → 409 and no change; with `confirm:true` → live file replaced, preserved copy kept; second commit → 409; unknown selection/replace-subset errors; staging id traversal rejected; snapshot-only backup stages as virtual `snapshot/safe-profile.json`, live commit refused, restore-dir commit writes it; discard removes staging |
| 6 — C4 security + retention | injected security seam (`source: injected-seam`); backup captures epochs/revocations; epoch advance after staging → preview issue, stage 409, existing staging commit 409 (no restore dir written); unknown revocation → `ERR_BACKUP_REVOCATION_STALE`; real revoked `devices` row → revocation issue `device:dev_w221_revoked`; fresh backup after revocation restores; malformed security metadata → 400; retention plan `keepLast:1` over clock-spaced backups; invalid/unknown policy → 400; apply without confirm → 409; apply with confirm deletes old archive files/records, keeps newest, status count updates; newest backup previews ok |

### Verification commands and results (2026-12-22, Node v24.15.0)

```bash
node --test apps/local-runtime/test/v7-context-backup-wiring.test.js
# tests 6 · pass 6 · fail 0 · skipped 0 (~1.9s)

node --test apps/local-runtime/test/v7-runtime-wiring.test.js \
  apps/local-runtime/test/v7-runtime-enforcement.test.js \
  apps/local-runtime/test/v7-controls-ui.test.js apps/local-runtime/test/app.test.js
# tests 44 · pass 44 · fail 0

node scripts/secret-scan.mjs
# secret scan passed: 1239 tracked text files, 0 findings (re-run after commit)

npm test   # all 26 workspaces
# tests 2311 · pass 2278 · fail 0 · cancelled 0 · skipped 33 · exit 0
# @shall/local-runtime: tests 1111 · pass 1080 · fail 0 · skipped 31
```

Full-suite run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` (timestamp churn from an unrelated existing test); it was reverted with `git checkout --` and is not in this commit.

---

## 7. Limits / not claimed

- **No scheduler / background backups, no automatic retention, no UI, no notification, no storage-health probe, no off-device upload.** Retention `apply` is explicit owner `confirm:true` only.
- **No key management, rotation, escrow or recovery-key storage.** The passphrase is supplied per call via the request body or the env/option seam; there is no key file, keychain integration or key logging. The env seam value remains in the process environment (operator-controlled).
- **No live SQLite DB backup/restore in this slice.** The catalog never includes the live DB file; DB replacement stays with the existing VACUUM-INTO `createBackup`/`restoreBackup` and requires an offline flow. `safe-snapshot` is a redacted JSON artifact, not a lossless SQL restore source and does not run migrations/integrity checks.
- **Secret exclusion is name/structure-based, not content scanning for arbitrary files.** `encryptedBackup` applies its default path denylist and structured runtime-field sanitization; the safe snapshot excludes credential tables/columns and redacts strings via patterns. A secret inside an ordinarily named attachment can still be included (it is inside the encrypted archive); encryption protects it at rest. `includeSecretPaths` is not exposed.
- **Security metadata has no built-in canonical ledger in existing services.** The persisted ledger is updated explicitly via the owner `/security` route and augmented with revoked `devices` rows; epochs are not auto-advanced on publication/device/auth changes. An injected seam is authoritative for tests/runtime integration. Publication replay handling is only what the pure module does for the (empty) runtime collections passed here.
- **Restored runtime collections are empty**; no schedules/devices/approvals/in-flight writes are restored or reconciled by this slice. No cross-slice reconciliation UI.
- **Context:** no embeddings/semantic search, no provider dispatch, no UI; `currentRequirements` cannot be supplied from HTTP in this slice (server-authoritative seam not added); audit/entries unbounded; provider policy is per-project only; redaction is deterministic pattern-based (defence in depth, not guaranteed for unlabelled free text); rejected body fields (`actor`, `owner`) are discarded on create/edit, other unknown fields fail closed.
- **Concurrency:** single-process, single SQLite connection serialization; no cross-process locking. State digests are unkeyed tamper-evidence, not signatures. No live DB/live file locking during a live commit beyond the synchronous fingerprint check.
- **Compression/streaming:** none; the pure module buffers the archive (~4/3 base64 expansion) under its 128 MiB default cap. Very large profiles will hit `ERR_BACKUP_TOO_LARGE` rather than stream.
- **Auth legacy mode** (auth unconfigured) preserves the pre-V6.4 bootstrap-owner behaviour for every route, as elsewhere; real owner isolation relies on Google auth/loopback test mode being configured.
- **Parallel w222 test-only E2 harness** is untouched; no shared files were modified.
