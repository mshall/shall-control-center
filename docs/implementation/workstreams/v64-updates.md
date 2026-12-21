# V6.4 §8 — safe local update workflow (no trusted distribution infrastructure)

**Worker:** w45-updates · **Branch:** `swarm/v64-updates` · **Base:** `f5e00a6b53414635339c65227c1dd26561e19acb`
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real filesystem, temp dirs only). **Not merged or pushed.**
**Scope files (all new; no existing file was edited):**
- `scripts/shall-updates.mjs` — update engine + JSON CLI
- `packages/shall-product/src/updatePolicy.js` — pure validation/compatibility/audit/consent-token policy
- `apps/local-runtime/test/v64-updates.test.js` — real-filesystem + CLI + static-boundary tests
- `docs/implementation/workstreams/v64-updates.md` — this handoff

No `app.js`, client, Swift, packaging, existing docs or existing scripts were touched. The workflow is **not wired** to HTTP routes/UI (integration is the lead's call); the library API and CLI are the contract below.

## 1. What this delivers (requirement → evidence)

| Requirement | Implementation | Test evidence |
| --- | --- | --- |
| Manifest / schema version validation | Strict `validateUpdateManifest`: exact top-level + compatibility + artifact keys, `schema`, `schemaVersion: 1`, channel enum, semver, `releasedAt` canonical ISO, bounded notes | `policy: manifest schema…`, `check-now rejects…` (schemaVersion 2, unknown `installScript`, extra `url`) |
| Artifact SHA-256 validation | Every artifact is size-checked and re-hashed before staging, again from the staged copy at preview, and again at apply; symlinks / escaping realpaths / executable mode bits are refused | `check-now rejects…`, `a staged candidate tampered…` |
| Channel Stable/Beta/Development separation | `channel` in install state, per-channel candidate directories, `channel_mismatch` refusal, explicit `setChannel` (bumps revision, drops pending consent) | `channels stable/beta/development…` |
| Check-now / local candidate staging | `checkForUpdate` / `checkNow`: local `--source <dir>` only; validated copy staged to `state/candidates/<channel>/<version>-<manifestDigest12>/`; same-version / downgrade / incompatible candidates are reported unavailable and not staged | `check-now validates and stages…` |
| Active-task gate | `preview` requires an explicit non-negative integer active-task count; missing / non-integer is blocked (`active_tasks_unknown`), count > 0 is blocked (`active_tasks_running`); apply requires count 0 again | `preview gates: active tasks required/zero…`, `consent is explicit…` |
| Disk gate | Measured with real `statfsSync(root)`; required = backup bytes (app + data) + payload bytes + reserve (default 32 MiB) + state overhead; re-measured at apply | `preview gates…` (reserve override), `consent is explicit…` (apply-time disk refusal) |
| Compatibility gate | Current version must be inside `[minVersion, maxVersion|null]`; current `dataSchemaVersion` must equal `compatibility.dataSchema.from`; equals = `no_change` | `policy: compatibility…`, `check-now validates…`, `rollback after a data-schema-changing update…` |
| Backup preview gate | Preview inventories app + owner data, refuses symlinks/special files, shows backup id, bytes and `includes: ['app','data']`, blocks if it cannot inventory | `preview backup gate blocks when app/data…`, `preview gates…` |
| Explicit consent only | Preview issues a 64-hex one-time token bound to nonce, installId, revision, candidateId, manifest digest, backup id and 15-minute expiry; `apply` demands that token plus active tasks 0; a new preview / channel switch / recovery invalidates it; a successful or attempted apply consumes it | `consent is explicit, one-time, expiring…`, CLI test |
| Automatic installation disabled by default | No auto path exists at all: `AUTO_INSTALL_SUPPORTED = false`, state stores literal `autoInstall: false`, any stored `true` is rejected (`auto_install_not_supported`) by every workspace command; `check`/`preview` never install | `preview gates…`, `workflow source…` static test |
| Staged backup / rollback preserving data | Verified backup copies `app/` + `data/` incl. inventories and pre-update receipt BEFORE any swap; app is rebuilt in `state/staging/…`, swapped via rename; data is never written by apply or rollback; explicit `rollback --confirm` restores the backed-up app and keeps live data (files written after the update survive) | `apply makes a verified app+data backup…`, `a failed staged update rolls back…` |
| Refuse incompatible downgrade | Downgrade refused unless `allowDowngrade: true` **and** current version in range **and** data schema matches; rollback across a data-schema change is refused (`incompatible_downgrade`) while backup (incl. data snapshot) is kept | `policy: compatibility…`, `incompatible downgrades are refused…`, `rollback after a data-schema-changing update…` |
| Bounded failed attempts audit | `state/audit.json` keeps only the newest 200 entries (`appendAuditEntry`); 3 failed apply attempts for a candidate within 10 minutes quarantine it (`too_many_failures` + `retryAfter`) until cooldown; success resets the budget; in-process recovery is not double-counted, crash recovery counts once (`failedAttempt: true`) | `policy: audit is bounded…`, `three failed apply attempts quarantine…` |
| Intentionally failed staged update recovery | In-process fault injection triggers journal recovery: app restored byte-for-byte from backup, old receipt restored (revision bumped), staging/journal removed, data untouched; simulated crash after swap leaves a journal that the next command recovers before doing anything | `a failed staged update rolls back automatically…`, `an interrupted update (simulated crash after swap)…` |
| No pulling main / npm install at runtime / arbitrary executable swap | Only local source dirs; imports limited to `node:crypto`, `node:fs`, `node:path`, `node:url` + the policy module; no child process, network, fetch, git or npm; payload targets are safe relative paths under `<root>/app` with a content-extension allow-list, mode 0644, never executed; installers / binaries (`.sh`, `.command`, `.app`, `.exe`, `.dylib`, `.node`, …) are rejected as targets | static-boundary test + manifest tests |

## 2. Managed install layout (all inside the user-chosen `--root`)

```
<root>/
  app/                             installed app content (candidate targets live only here)
  data/                            owner data — backed up, never written by apply/rollback payloads
  state/
    install.json                   {schema:'shall-update-install', schemaVersion:1, installId, version,
                                    channel, dataSchemaVersion, autoInstall:false, revision, installedAt,
                                    files:[{path,bytes,sha256}], backupId, previousVersion}
    audit.json                     {schemaVersion:1, entries:[…max 200]} newest last
    pending-consent.json           the single pending preview consent (token, nonce, installId, revision,
                                    candidateId, manifestDigest, backupId, createdAt, expiresAt, activeTasks)
    candidates/<channel>/<id>/     manifest.json + payload/… (staged validated copy, plus .staged.json metadata)
    backups/<backupId>/            backup.json + app/ + data/
    staging/<applyId>/             transient new-app build / displaced old app (empty when idle)
    journal.json                   write-ahead journal while an apply/rollback swap is in flight
    update.lock/                   exclusive lock dir (stale after 5 min so a crashed process recovers)
```

`initializeInstall` creates this layout in a **new or empty** directory (also used to build test fixtures):
`initializeInstall({ root, version, channel, dataSchemaVersion, files?, now })`; `files` maps safe
app-relative content paths to string/Buffer content. Default app is `main.js`.

## 3. Candidate manifest (strict; unknown fields fail closed)

```json
{
  "schema": "shall-update-manifest",
  "schemaVersion": 1,
  "channel": "stable",
  "version": "1.1.0",
  "releasedAt": "2026-12-21T12:00:00.000Z",
  "notes": "bounded notes (optional)",
  "compatibility": {
    "minVersion": "1.0.0",
    "maxVersion": null,
    "allowDowngrade": false,
    "dataSchema": { "from": 1, "to": 1 }
  },
  "artifacts": [
    { "path": "payload/lib/feature.js", "target": "lib/feature.js", "sha256": "<64 lowercase hex>", "bytes": 123 }
  ]
}
```

- `path` is the artifact file relative to the candidate source directory (`--source`); `target` is where it
  goes under `<root>/app`. Both must be clean ASCII relative paths (no `..`, absolute, hidden, backslash).
- `target` must end in an allowed **content** extension: `.js .mjs .cjs .json .map .md .txt .css .html
  .svg .png .jpg .jpeg .webp .ico`. No installers, scripts, binaries or extensionless files.
- Source and staged artifacts must be regular files, not symlinks, and carry no executable bits
  (`artifact_executable`).
- Limits (`UPDATE_LIMITS`): manifest ≤ 256 KiB, ≤ 200 artifacts, each ≤ 32 MiB, total ≤ 128 MiB,
  paths ≤ 240 chars, notes ≤ 4000 chars, version ≤ 64 chars.
- `compatibility.dataSchema.to` may never be lower than `from`; apply sets the install's
  `dataSchemaVersion` from `to` only after the new app verifies.
- Manifest identity = SHA-256 of the exact `manifest.json` bytes; candidate id = `"<version>-<digest12>"`.

Example candidate build (temp dirs):

```js
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
const bytes = Buffer.from('export const feature = "new";\n');
mkdirSync(`${source}/payload/lib`, { recursive: true });
writeFileSync(`${source}/payload/lib/feature.js`, bytes);
writeFileSync(`${source}/manifest.json`, JSON.stringify({
  schema: 'shall-update-manifest', schemaVersion: 1, channel: 'stable', version: '1.1.0',
  compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
  artifacts: [{ path: 'payload/lib/feature.js', target: 'lib/feature.js',
    sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }],
}));
```

## 4. CLI contract (`node scripts/shall-updates.mjs …`)

Every command prints **JSON on stdout** (`--json` accepted as a no-op). Exit codes: `0` ok, `1` policy/validation
failure (`{ok:false, code, message, …}`), `2` usage error. `--now <iso>` overrides the clock for deterministic
runs/tests. Unknown flags fail closed with `invalid_arguments`.

```bash
node scripts/shall-updates.mjs init --root "$ROOT" --version 1.0.0 --channel stable --data-schema 1
node scripts/shall-updates.mjs status --root "$ROOT"
node scripts/shall-updates.mjs channel --root "$ROOT" --channel beta
node scripts/shall-updates.mjs check --root "$ROOT" --source "$CANDIDATE_DIR"     # alias: check-now
node scripts/shall-updates.mjs preview --root "$ROOT" --candidate "$ID" --active-tasks 0
node scripts/shall-updates.mjs apply --root "$ROOT" --consent "$TOKEN" --candidate "$ID" --active-tasks 0
node scripts/shall-updates.mjs rollback --root "$ROOT" --confirm [--backup "$BACKUP_ID"]
node scripts/shall-updates.mjs --help
```

- `--candidate` is optional for `preview`/`apply` only when exactly one staged candidate exists on the current
  channel (otherwise `candidate_ambiguous` lists them) / when omitted on apply uses the candidate named by the
  pending consent. Pass it explicitly in UIs.
- `--active-tasks` is parsed as an integer; omitted/invalid → gate fails `active_tasks_unknown` (never treated as 0).
- `--consent <token>` is the only way to apply; there is no `--yes`/`--auto` flag. `rollback` needs `--confirm`.
- `preview` returns `gates[]` (`candidate`, `compatibility`, `activeTasks`, `disk`, `backup`), `blockers[]`,
  `backup`, `consent:{required:true, token, expiresAt}` on success, or `{ok:false, code, consent:null, gates, blockers}`.
- `check` output: `{ok:true, available:true, candidateId, channel, version, kind:'upgrade'|'downgrade', manifestDigest,
  artifacts, totalBytes, staged:true, autoInstall:false}`; unavailable candidates are `{ok:true, available:false, code}`
  (`no_change`, `downgrade_not_allowed`, `incompatible_current_version`, `data_schema_incompatible`); invalid
  candidates are `{ok:false, code}` (`artifact_sha256_mismatch`, `artifact_size_mismatch`, `unsupported_schema_version`,
  `manifest_schema_invalid`, `unsafe_artifact_target`, `artifact_executable`, `channel_mismatch`, …) and nothing is staged.
- `apply` success: `{ok:true, candidateId, fromVersion, toVersion, backupId, appliedFiles[], dataPreserved:true,
  dataSchemaVersion, revision, autoInstall:false}`. Failure codes include `consent_required`, `consent_invalid`,
  `consent_stale`, `consent_expired`, `candidate_integrity_failed`, `active_tasks_unknown`, `active_tasks_running`,
  `insufficient_disk`, `too_many_failures` (with `retryAfter`), `apply_failed_rolled_back` (with `cause`, `rolledBack:true`),
  `rollback_failed`.

## 5. Library API

`scripts/shall-updates.mjs` exports (sync; all return plain JSON-serialisable results, except the two guarded
test hooks noted below which throw for a simulated crash):

| Export | Purpose |
| --- | --- |
| `initializeInstall({root, version, channel?, dataSchemaVersion?, files?, now?})` | create a managed install in a new/empty dir (fixture + explicit setup) |
| `checkForUpdate({root, source, now?})` / `checkNow` | validate a local candidate manifest + artifacts, stage a verified per-channel copy |
| `previewUpdate({root, candidateId?, activeTasks, now?, reserveBytes?})` | gates + backup plan + one-time consent token (invalidates any previous pending consent) |
| `applyUpdate({root, candidateId?, consentToken, activeTasks, now?, reserveBytes?, __faultAt?, __simulateCrashAt?})` | consented apply with verified backup, journaled staged swap, automatic in-process rollback |
| `rollbackUpdate({root, backupId?, confirm:true, now?})` | explicit owner rollback; restores app, keeps live data; refuses a data-schema mismatch |
| `setChannel({root, channel, now?})` | switch channel explicitly (revision bump + pending consent dropped) |
| `getStatus({root, now?})` | version/channel/dataSchema/revision, staged candidates, backups, audit summary; recovers an interrupted journal first |
| `runCli(argv, io?)` | testable CLI main (returns exit code) |

`packages/shall-product/src/updatePolicy.js` exports pure helpers/constants (no filesystem, no timers, no network):
`UPDATE_MANIFEST_SCHEMA`, `UPDATE_MANIFEST_SCHEMA_VERSION`, `UPDATE_INSTALL_SCHEMA`, `UPDATE_CHANNELS`,
`DEFAULT_CHANNEL`, `AUTO_INSTALL_SUPPORTED` (`false`), `UPDATE_LIMITS`, `PAYLOAD_EXTENSIONS`,
`MAX_AUDIT_ENTRIES` (200), `MAX_CONSECUTIVE_FAILURES` (3), `FAILURE_COOLDOWN_MS` (10 min), `CONSENT_TTL_MS`
(15 min), `DEFAULT_DISK_RESERVE_BYTES` (32 MiB), `parseSemver`, `isSemver`, `compareSemver`,
`isSafeRelativePath`, `isSafeTargetPath`, `validateUpdateManifest`, `validateInstallState`,
`evaluateCompatibility`, `computeConsentToken`, `makeCandidateId`, `appendAuditEntry`, `failureBudget`,
`buildPreviewGates`, `summarizeAudit`.

The module is additive and **not re-exported from `packages/shall-product/src/index.js`** (existing file, out of
scope). Import directly: `import { … } from '../packages/shall-product/src/updatePolicy.js'`, or wire it in the
lead's integration. The script imports the policy by relative path, so no dependency/lockfile change is needed.

## 6. State machine, gates and safety details

1. **check** — after lock + journal recovery: load/validate `install.json`; read local `manifest.json`
   (regular file, ≤ limit); `validateUpdateManifest`; require `manifest.channel === install.channel`; verify every
   artifact (realpath inside source, regular, non-executable, size, sha256); `evaluateCompatibility`; only then
   copy manifest + referenced artifacts into a temp dir, re-hash the copies, rename into place. Leading `.`
   tmp dirs are cleaned; re-checking the same content is idempotent. Audit row `check` staged/rejected.
2. **preview** — removes any previous pending consent (only the newest preview is usable); resolves the staged
   candidate (must be on the install's channel); re-validates manifest + every sha256 from the staged copy;
   re-evaluates compatibility; computes failure budget; inventories `app` + `data` for the backup gate;
   measures disk; builds gates via `buildPreviewGates` (unknown active tasks never become 0). If ready: new
   nonce → `backupId = backup-<nonce12>`, 15-minute expiry, token = SHA-256 over canonical
   `{v:1, nonce, installId, revision, candidateId, manifestDigest, backupId, expiresAt}`; persist pending consent
   (mode 0600); audit `preview` ready/blocked. **No app/data change happens in preview.**
3. **apply** — requires the pending consent file + matching token (`timingSafeEqual`), same installId/revision,
   same candidate, not expired; **consumes the consent first** (single use). Then: failure budget → staged
   candidate integrity + manifest digest/version match → compatibility (incl. downgrade refusal) → active tasks
   exactly 0 → inventories + disk → **backup**: copy app + data into `backups/.tmp-…`, re-inventory both copies
   and compare with source, write `backup.json` (schema `shall-update-backup`, `fromInstall`, app/data
   inventories, bytes), rename into `backups/<backupId>` → write journal (`phase:'prepared'`) → build new app
   in `state/staging/<applyId>/app` (copy of current app + candidate targets atomically written mode 0644) →
   verify targets → `phase:'staged'` → rename current `app` aside, rename staged app into place →
   `phase:'swapped'` → verify installed targets → write new `install.json` (version, `dataSchemaVersion=to`,
   revision+1, files inventory, backupId, previousVersion) → `phase:'committed'` → remove journal + staging →
   audit `apply` success. Failure after journal creation: `recoverJournal` restores the verified backup app and
   the pre-update receipt (revision+1), removes journal/staging, audits; result `apply_failed_rolled_back`.
4. **rollback** — explicit `confirm:true`; default backup = `install.backupId`; verifies backup receipt +
   app/data inventories; refuses `incompatible_downgrade` when `install.dataSchemaVersion !==
   backup.dataSchemaVersion`; refuses when already at the backup version; stages the backup app, swaps under the
   same journal (`restoreInstall` = backup receipt with revision+1, previousVersion = current version,
   backupId null), verifies, commits. **Live `data/` is never written or replaced**; the backup keeps its data
   snapshot for manual recovery. The backup directory is retained after rollback.
5. **recovery** — every workspace command (status/check/preview/apply/rollback/channel) takes the lock and calls
   `recoverJournal` before running. `committed` journals are just cleaned up; any other phase restores app from
   the backup and writes `journal.restoreInstall` (pre-update state for an apply; the rollback target for a
   rollback), bumps revision, removes journal/staging/pending consent, audits `recovery` rolled_back. A crash
   after swap is therefore recovered by the next command. Lock dir is stale-takeover after 5 minutes.
6. **Failure budget** — audit `apply`/`failed` entries plus crash-recovery `recovery`/`rolled_back` entries with
   `failedAttempt:true` for the same candidate within `FAILURE_COOLDOWN_MS`; at `MAX_CONSECUTIVE_FAILURES` (3)
   preview is blocked with `too_many_failures` and `retryAfter`; apply with a valid token is also blocked; a
   successful apply or rollback ends the count. `audit.json` is always trimmed to the newest 200 entries.
   Blocked attempts (missing/wrong consent, active tasks, disabled auto-install) do not consume the failed
   attempt budget.

### Trust / threat boundary (honest)

There is **no trusted distribution infrastructure**: manifests are plain local files and nothing is signed.
SHA-256 proves candidate bytes match the manifest that accompanied them; the consent token is a keyless
local accident-guard bound to one staged candidate + install revision + backup id + expiry, **not**
authentication. Anyone who can write the install root (app, state, backups, journals) can also rewrite its
state; this workflow is designed for a single-owner local install and accidental-change protection, not a
malicious-local-admin boundary. It deliberately cannot execute candidate content, install dependencies,
replace the host runtime/launcher or touch owner data. Automatic installation is not a configurable feature
(`AUTO_INSTALL_SUPPORTED === false`); enabling it would require new code and review.

## 7. Verification (on this worktree/branch)

- `node --test apps/local-runtime/test/v64-updates.test.js` → **18/18 pass** (~4 s). Real temp directories
  only; every scenario uses synthetic candidate bundles on the real filesystem. Coverage: pure policy
  (manifest schema/schemaVersion/sha256/paths/extensions, semver/compat/downgrade/dataSchema, audit bound,
  failure budget, token binding), check/stage happy path + no auto apply, tampered artifacts (source + staged),
  size mismatch, executable artifact, symlink escape, oversized manifest, channel separation + stale consent,
  all preview gates (unknown/positive active tasks, disk, backup symlink failure), autoInstall:true rejection,
  consent wrong/expired/stale/replayed/single-use, apply-time gates, verified backup + data preservation +
  explicit rollback with data written after update, allowed vs refused downgrade, data-schema-change rollback
  refusal, in-process failure after swap and during staging (byte-for-byte app restore), simulated crash after
  swap recovered by journal on next command, 3-failure quarantine + cooldown + reset, CLI exit codes/JSON flow,
  and a static source scan (only allowed imports; no network/process/auto-install code).
- `npm test --workspace=@shall/local-runtime` → **318 tests, 318 pass, 0 fail, 0 skipped** (includes this file;
  run before the shared-checkout drift described below).
- `npm test --workspace=@shall/shall-product` → **246 tests, 246 pass, 0 fail** (same run window).
- A later root `npm test` in this worktree → **984 pass, 4 fail, 1 skip (989 tests, 26 workspaces)**. All 4
  failures are migration-count expectations (61 vs 62) after a `0062_v64_accounts_identity` migration appeared
  through the repo-root `node_modules` workspace symlinks while this worktree's own `migrations/` still ends at
  0061: `packages/shall-knowledge/test/governance.test.js` (0013 upgrade test), `packages/shall-product/test/
  health.test.js` (Diagnose Shall), `apps/local-runtime/test` health/readiness endpoints and `V5 Diagnose Shall
  HTTP` (both `facts.migrations` 62 !== 61). The worktree has no `node_modules` of its own, so `@shall/*`
  imports resolve to the main checkout's packages — concurrent main drift, not these four new files (git status
  shows only the four additions; no migration was added here). **Re-run the full suite after integration with a
  frozen main checkout**; none of the failures touch the update workflow, and the scoped 18/18 + 318/318 +
  246/246 runs above are clean.
- `node --check` on the script and policy module; `node --check` on the test file.
- `git status` after commit: only the four new files above.
- No live server, network, port, user data directory or installed app was touched. Every test directory is a
  fresh `mkdtempSync(tmpdir() + '/shall-v64-updates-')` removed in `t.after`.

## 8. Limits / integration notes

- **Not wired to the app/UI**: no HTTP route, settings toggle or UI button was added (existing files are out of
  scope). The lead should mount the API/CLI contract above; a future UI should show `gates`, `backup`, expiry and
  require the preview token for `apply`, plus an explicit confirm for rollback.
- **Active-task count is supplied by the caller** (`activeTasks` / `--active-tasks`). There is no Cezar/task
  engine probe in this scope — an unknown count is blocked, never assumed 0. Wiring should supply a real probe
  (or explicit 0 only when the owner has none running).
- **Disk measurement** is `statfsSync(root).bavail * bsize`; the reserve is 32 MiB by default and can be raised
  per preview/apply (`reserveBytes` internal API; CLI has a hidden `--reserve-bytes`). It does not predict
  future data growth.
- **Backup of owner data can be large** and currently copies all regular files (required for a verifiable
  restore); symlinks/special files anywhere in `app/` or `data/` block the backup gate
  (`unsupported_symlink` / `unsupported_file_type`). There is no incremental backup/compression. Old backups
  and staged candidates are not auto-pruned — bounded in count is not implemented for those directories
  (each apply adds one backup, rollback retains it); disk usage should be monitored by the owner/UI.
- **Rollback never merges data**; if the newer version changed `dataSchemaVersion`, rollback is refused by
  design (the pre-update backup incl. data snapshot stays for manual/operator recovery). There is no automated
  data-schema migration engine here — manifests declare `from`/`to` and the app is expected to handle it.
- **Crash recovery runs on the next command** (status/check/preview/apply/rollback/channel), not in a daemon.
  A crash leaves `state/journal.json` + `state/update.lock` (stale takeover after 5 min) and can be inspected
  before the next command. No background watcher exists.
- **Process concurrency**: one lock dir under `state/`; `check` takes the same lock and writes audit/staging, so
  a long backup could block other commands up to the 5-minute stale window. No daemon/port is opened.
- **No downloader**: `check` takes `--source <dir>` only. Distribution/fetching/signature verification are
  explicitly out of scope; if a future workstream adds a network fetcher it must not bypass these validations.
- **Test-only hooks**: `applyUpdate` accepts `__faultAt` (`'while-staging' | 'after-swap'`) and
  `__simulateCrashAt` (`'while-staging' | 'after-swap'`). They are never reachable from the CLI and exist only
  to prove rollback/recovery deterministically. Do not wire them into production paths.
- `initializeInstall` is intended for fixtures/explicit setup; it requires a new or empty directory and never
  overwrites an existing install. A real shipped install would be adopted by writing `state/install.json` +
  `app/` in this layout (lead/integration decision).
- Docs outside the workstream file, registers and acceptance tables were **not** edited (scope); the lead
  should fold this evidence into V6.4 acceptance/progress records during integration.
