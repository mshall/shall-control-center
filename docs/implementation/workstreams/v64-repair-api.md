# V6.4 O03 — safe repair planner HTTP API + executor (handoff)

**Worker:** `w89-repair-api` · **Branch:** `swarm/v64-repair-api`
**Worktree:** `.worktrees/worker-89-repair-api` · **Base:** `01fabc8c0c28544c6c575df48e70db09f94936c7`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-repair-api`
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT · FIXTURE_TESTED on the swarm branch (real `createApp` + real HTTP routes; real filesystem operations only inside injected `mkdtemp` profile roots). Not merged, not pushed, no live owner-profile operation claimed.

**Scope files (commit contains exactly these four):**

- `apps/local-runtime/src/app.js` (modified — additive wiring only)
- `apps/local-runtime/src/repairExecutor.js` (new — collector + apply executor + audit)
- `apps/local-runtime/test/v64-repair-api.test.js` (new — 8 tests)
- `docs/implementation/workstreams/v64-repair-api.md` (this handoff, new)

No other file was edited: no `v3-client.js`, `package.json`, migrations, `src/index.js`, other test or other docs. No new dependency, no shell, no scheduler, no network call.

This wires the merged pure planner (`apps/local-runtime/src/repairPlanner.js`, w88, 34 tests) into owner-only runtime routes and adds the paranoid host executor the planner handoff explicitly left open.

---

## 1. Routes

All responses are JSON with `cache-control: no-store`. Errors use `{ ok:false, error, code, ... }`; no raw filesystem error text, absolute paths, log content or exception message is returned.

| Route | Behaviour |
|---|---|
| `POST /api/v1/repairs/preview` | Collects fresh read-only observations, maps the runtime diagnostics report, calls `planRepairs` and returns the deep-frozen redacted plan. **Never writes anything** — does not create the audit DB, backup dirs or target dirs. Body may be `{}` (body is validated as a ≤64 KiB JSON object; unknown fields are ignored). |
| `POST /api/v1/repairs/apply` | Body `{ planFingerprint, confirm: true, confirmedBy? }`. Requires the exact fingerprint from the latest preview plus explicit `confirm === true`; `confirmedBy` is a safe label (default `owner`). Re-observes the profile at apply time, refuses a changed plan, preflights every target, creates + verifies backups, obtains a planner `ready` plan with the executor's own attestation, executes only allow-listed ready mutations, verifies post-conditions, and returns the applied plan, per-action verification, backup attestation and audit record. |
| `GET /api/v1/repairs/audit?limit=50&planFingerprint=<64hex>` | Newest-first audit records from the append-only ledger. `limit` is an integer 1..200 (default 50); malformed query → `400 repair/invalid-query`. Reading never creates the audit DB. |

Status/code contract:

| Status | Code | When |
|---|---|---|
| 200 | — | Preview plan (any planner status). Apply success (`ok:true, outcome:"applied", verified:true`). Audit read. |
| 400 | `repair/invalid-body`, `repair/invalid-input`, `repair/fingerprint-required`, `repair/confirmation-required`, `repair/invalid-confirmation`, `repair/invalid-query` | Malformed JSON/non-object body, missing/invalid fingerprint, missing `confirm:true`, unsafe `confirmedBy`, invalid audit query. |
| 401 | `auth/not-signed-in`, `session/*` | w67 gate, signed-out / invalid / expired session (gate enabled). |
| 403 | `authz/route-not-wired` | Signed-in account that is **not** the DB instance owner. |
| 409 | `repair/plan-stale`, `repair/plan-not-ready`, `repair/nothing-to-apply`, `repair/precondition-changed`, `repair/action-not-allowed`, `repair/backup-conflict`, `repair/backup-too-large`, `repair/confirmation-rejected` | Refused apply; nothing was mutated (or `outcome:"partial"` reported if a post-backup step failed). Body includes the fresh redacted plan and the audit record. |
| 413 | `repair/body-too-large` | Request body over 64 KiB (checked from `content-length` and actual text length). |
| 500 | `repair/preview-failed`, `repair/apply-failed`, `repair/audit-failed`, `repair/backup-failed` | Unexpected internal failure; safe generic body only. |

Successful apply body: `{ ok, outcome:"applied", verified:true, planFingerprint, confirmedBy, verifiedAt, plan, actions:[{actionId, kind, target, state:"applied", backup, verification}], backupAttestation:{planFingerprint, verifiedAt, verified:true, copies:[{actionId, kind, target, backup:{root,relativePath}, bytes, sha256, verified:true}]}, audit }`.

Preview body: `{ ok:true, plan, fingerprint, status, diagnostics:{available, overall, counts, mappedIssues, unmappedFailure}, sources:{filesystemIssues, diagnosticsIssues, diagnosticUnmappedFailure}, profile:{database:{migrations,ready,integrityOk}, port:{port,availability,conflict}}, executionLimits:{...} }`. Everything is redacted: no absolute paths, no raw observations, no log lines.

### createApp seams

`createApp` gained optional, additive arguments:

- `repairRoots` — six absolute paths `{ dataDir, backupDir, runDir, logDir, cacheDir, tempDir }` (tests always pass temp roots; production derives defaults below).
- `repairNow` — clock function for deterministic preview/apply timestamps (default `Date.now`).
- `repairPolicy` — partial planner policy override (positive finite numbers only; server-side, never client-supplied).
- `repairDiagnostics` — async `(requestUrl) => diagnosticsReport` (tests inject synthetic reports; default is the existing read-only `collectRuntimeDiagnosticsSnapshot` → `evaluateRuntimeDiagnostics` → `validateRuntimeDiagnosticsReport`).
- `repairIsPidAlive` — `(pid) => boolean` liveness probe seam (default is `process.kill(pid, 0)` with EPERM = alive, matching the CLI).
- `createApp` now also returns `repairService` (for integration/tests).

**Default profile roots (production):** `dataDir = runtimeDataDir`, `backupDir = effectiveBackupDir` (existing `backupDir` option or `<dataDir>/backups`), `runDir`/`logDir = resolveRuntimePaths(process.env)` (the CLI's own paths), `cacheDir = <dataDir>/cache`, `tempDir = <dataDir>/tmp`. `dataDir` is deliberately **not** passed to the planner as an approved mutation root (it is excluded from `approvedRoots`/`directories`): the planner only ever targets `runDir` (exact two filenames), `logDir` (direct-child allow-listed `.log`), `cacheDir`, `tempDir`, and the approved roots for additive `create-directory`; no owner DB/credential/backup path is ever a deletion, rename or copy source. `approvedRoots` includes `backupDir` (needed for backup attestation/directories) but no action target can be `backupDir`.

---

## 2. Collector (`collectSnapshot` in `repairExecutor.js`)

Read-only, bounded, real-profile observations passed to `planRepairs`:

| Observation | Source |
|---|---|
| `pidMetadata` | `runDir/local-runtime.json` — `lstat` (symlink/file/size), CLI-validated metadata (`readPidFile` from `scripts/shall.mjs`), `schemaVersion`, `pid`, `state`, injected/default liveness. `stale-pid` is added only when metadata is valid and the PID is observed dead. |
| `lockFile` | `runDir/local-runtime.lock` — `lstat` + bounded JSON parse; `ownerPid`, `ownerAlive`. `stale-lock` only when the owner is observed dead. |
| `logs` | complete direct-child inventory of `logDir` (up to 257 entries so the planner sees `observation-too-large`); symlinks/dirs/unknown names are included truthfully so the planner can refuse them. `log-oversized` when a regular file exceeds `policy.logMaxBytes`. |
| `cacheEntries` / `tempEntries` | complete direct-child inventory of `cacheDir` / `tempDir` (up to 513; `lstat` + `mtimeMs`), including symlinks/dirs/protected names. `cache-expired` / `temp-expired` when any regular file is older than `cacheMaxAgeMs` / `tempMaxAgeMs`. Fresh entries stay observations (not candidates). |
| `directories` + `backupDir` | `lstat`/`realpath` observations for the five approved roots, parent existence/symlink/realpath/writability and the backup root readiness. Missing, non-directory or symlinked roots produce `missing-directory`; symlinked roots therefore become planner-refused `create-directory` actions, never traversed for repairs. |
| diagnostics | Default uses the existing read-only V6.3 diagnostics collector/evaluator (which already observes PID/lock/profile, active loopback port, local health identity and SQLite schema/readiness/integrity). Its report is mapped: allow-listed `details.codes` that exist in `REPAIR_ISSUE_CODES` become planner issues; a `status:"fail"` check that has no allow-listed repair code adds a fixed, un-echoable unknown issue (`diagnostics-unmapped-failure`) so the plan is **refused** instead of silently ignored. Unknown codes on untested/passing checks (e.g. `bundle-unobserved`) are ignored. |
| `profile` facts (response only) | Selected numeric/boolean fields from the `database` check (`migrations`, `ready`, `integrityOk`) and `port` check (`port`, `availability`, `conflict`) — no host, path or raw details. |
| startup/agent logs | Bounded safe tail read of up to 8 direct-child allow-listed `.log` files: max 64 KiB per file / 256 KiB total, `O_NOFOLLOW`, only inside the approved log realpath. Only fixed regex markers become known manual-guidance issue codes (`EADDRINUSE` → `port-conflict`, uncaught exception/fatal → `crash-loop`, SQLite corruption → `database-integrity`, missing module → `dependency-missing`, "restart required" → `restart-required`). No log line is stored, copied to the plan/audit or echoed. |

The collector never reads `dataDir` contents (the DB schema/port facts come through the diagnostics report, not by opening owner files). It reads only the profile's own run/lock/log/cache/temp/backup paths. All `readdir`/`lstat`/`read` calls are wrapped; failed/unobservable entries stay missing (the planner blocks, never guesses). File sizes/actions are capped by the planner policy (`maxActions 16`, `maxLogRotations 4`, `maxCleanupEntries 8`, `maxCleanupBytes 64 MiB`) and by `REPAIR_API_LIMITS`.

---

## 3. Executor (`apply` in `repairExecutor.js`)

Sequence (fail closed at every step):

1. Validate body: JSON object, `planFingerprint` 64 lowercase hex, `confirm === true`, safe `confirmedBy`. (400; no audit/DB write). One in-process apply at a time (`repair/busy` on overlap).
2. Collect fresh snapshot + preview plan (`generatedAt = now`). If its `fingerprint !== planFingerprint` → **409 `repair/plan-stale`**, audited, nothing touched. This covers preview→apply TOCTOU on liveness, sizes, mtimes, bytes, symlink state, issue set, roots, policy, ledger.
3. Require status `preview` with at least one `needs-confirmation` mutation; `no-op`/`manual` → `nothing-to-apply`, `blocked`/`refused` → `plan-not-ready`;
4. **Preflight every candidate before any backup/mutation**: action kind must be one of the six allow-listed mutation kinds; target root must be `runDir`/`logDir`/`cacheDir`/`tempDir` and the relative path must be the exact allow-listed shape (single direct child; `local-runtime.json`, `local-runtime.lock`, `*.log`, direct cache/temp child; `''` only for create-directory). `lstat` must match the snapshot's `dev`/`ino`/`size`/`mtimeMs`, be a regular non-symlink file, `realpath` equal to the observed realpath and inside the root realpath. For `rotate-log`, the `.log.1` slot must be absent. For create-directory, the root must be absent, the parent a real non-symlink directory whose realpath equals the approved root's parent realpath and writable. Backup root must be a real non-symlink directory at the approved realpath and writable. Any failure aborts the whole apply before mutation.
5. **Backups for every destructive action** (`remove-stale-pid`, `remove-stale-lock`, `prune-cache`, `prune-temp`): the only backup path used is the planner's `repair.backup.relativePath` (`repairs/<key12>/<name>.bak`) under the approved `backupDir`. Each path component is checked/created as a real directory inside the backup root realpath (no symlinks); the destination is opened `O_CREAT|O_EXCL|O_NOFOLLOW` (never overwrite an existing backup); the source is opened `O_RDONLY|O_NOFOLLOW`; bytes are streamed (64 KiB chunks) to the copy while hashing SHA-256; source fstat (size/mtime/inode) is re-checked after the copy; the copy is fsynced, re-stat'd, `realpath`-checked inside the backup root, re-read and its SHA-256 + byte size compared with the source hash. Limits: 64 MiB per file and 64 MiB total per apply. Any mismatch removes the just-created copy and aborts with no mutation.
6. **Backup attestation is server-derived.** The executor builds `approval = { planFingerprint, confirmedAt: verifiedAt (≥ generatedAt, within TTL), confirmedBy, backup: { planFingerprint, verifiedAt, verified:true } }` from the real verified copies and re-plans on the same snapshot. The plan must become `status:"ready"`, `canApply:true`, same fingerprint, and the ready action ids must equal the previewed candidate ids. A client can never supply or strengthen a backup attestation.
7. **Execute sequentially, re-checking identity immediately before each mutation** (second lstat/dev/ino/size/mtime/realpath guard; symlink swap ⇒ refusal; unlink/rename only the verified path, no recursive operations). `rotate-log` uses `renameSync` of the single log to its sibling `.1`; `create-directory` uses one non-recursive `mkdirSync(mode 0o700)`. No shell, no process signal, no content edit, no permissions/ownership change.
8. **Verify post-conditions** against the planner's declared verification expectations (`file-absent`, `cache-entry-absent`, `file-exists` backup with re-hash, `log-archive-exists`, `directory-exists`, `no-process-signal`), plus an overall `verified` flag. Any failure stops the remaining actions (`skipped`), records `outcome:"failed"|"partial"` and returns the outcome/audit. A ledger row is written only after the action's post-condition verifies.
9. Insert the audit record (status `applied`/`partial`/`failed`) and return the ready plan, per-action results, backup attestation and audit record.

Backup copy bytes were verified against the source before deletion; after deletion the backup is re-hashed for the `file-exists` verification. Backups live under the approved `backupDir`; owner backups themselves are never targets (planner refuses protected names and backupDir is not a mutation target root).

### Audit + ledger store (separate from the owner DB)

- New file: **`<dataDir>/repair-audit.sqlite`** (Node built-in `node:sqlite` `DatabaseSync`). It is intentionally NOT the owner database: the owner SQLite file is never opened or modified by repair preview/apply/audit — verified byte-identical in the happy-path test. `preview` and `audit` only open the file read-only when it already exists; they never create it.
- `repair_ledger(idempotency_key PRIMARY KEY, plan_fingerprint, action_kind, target_root, relative_path, backup_relative_path, applied_at)`: prior applied keys are passed as `appliedActionKeys` to the planner. `rotate-log` keys are excluded from that feed (the planner's rotate key is only the log name; feeding it back would block all future rotations of a recreated log — the natural post-rotation observations handle rotation idempotency). Ledger lookup is capped at 256 newest keys, matching the planner bound.
- `repair_audit(id INTEGER PK AUTOINCREMENT, at, plan_fingerprint, status, code, record_json)`: newest-first bounded to the latest 500 records (pruned after insert). Record fields: `at`, `event:"repair.apply"`, `planFingerprint`, `confirmedBy`, `currentFingerprint`, `currentStatus`, `reasons` (planner allow-listed codes only), `status` (`applied`/`partial`/`failed`/`refused`), `code`, `verified`, `counts {planned,applied,failed,skipped}`, `actions` (kind, root-relative target, state, backup root-relative path, verification booleans, fixed error code), `backupAttestation`. Values are safe structs; no absolute paths, raw error messages, log text or secrets. `GET audit` returns `{records:[{...record,id}], count, total, limit, planFingerprint}`.
- Audit/ledger write failures do not leak errors; refusal audits are best-effort. A refusal due to invalid request bodies is not audited (no plan/fingerprint accepted). Apply attempts with a valid fingerprint (including stale/refused/no-op) are audited.

---

## 4. w67 auth gate

`authGateAuthorizeRequest` now has an explicit repair branch after the emergency branch:

- Gate enabled (`authConfigured || authTestMode`): signed-out → **401 `auth/not-signed-in`** (from the existing session middleware, before the handler); invalid/revoked/expired session → 401 `session/*`; locked → 423 (existing gate behavior); a valid session whose principal is the **DB instance owner** (same `authIsInstanceOwner` check as the existing default fall-through) → allowed; any other authenticated account → **403 `authz/route-not-wired`**.
- Gate not enabled (legacy local runtime): existing bootstrap-owner behavior, no cookie as before.
- No per-resource authorization was added for repairs: they are owner-only controls that read profile dirs and apply filesystem changes.

Verified in the new test: signed-out preview/apply/audit 401; owner session preview/audit/apply 200; a second organization owner in the owner's own org gets 403 on all three and mutates nothing.

---

## 5. Tests / evidence

Run from the worktree (Node v24.15.0, macOS):

| Command | Result |
|---|---|
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-repair-api.test.js` | **8 tests, 8 pass, 0 fail** (1.1 s) |
| `node --test --test-concurrency=1 apps/local-runtime/test/v64-repair-planner.test.js apps/local-runtime/test/v64-emergency-api.test.js apps/local-runtime/test/v64-auth-route-gate.test.js apps/local-runtime/test/v63-diagnostics-api.test.js apps/local-runtime/test/v64-updates-apply-e2e.test.js` | **58 tests, 57 pass, 0 fail, 1 skipped** (pre-existing opt-in updates E2E) |
| `node --test --test-concurrency=1 apps/local-runtime/test/*.test.js` | **648 tests, 642 pass, 0 fail, 6 skipped**, exit 0 (pre-existing opt-ins) |
| `npm test` (root, 26 workspaces, final run after the last edit) | **1527 tests, 1519 pass, 0 fail, 8 skipped**, exit 0 (`@shall/local-runtime`: 648 tests, 642 pass, 0 fail, 6 skipped) |

The 8 new tests use real `createApp` + real HTTP routes and real files inside fresh `mkdtempSync` profile roots (injected `repairRoots` + synthetic diagnostics + injected pid liveness). They cover:

1. **Preview** — real pid/lock/oversized log/old cache/old temp fixtures; diagnostics mapping (`stale-pid`/`stale-lock`/`port-conflict`), DB schema/port profile facts; only allow-listed targets, fresh entries excluded, manual guidance kept manual; response redaction (no abs paths, no owner-credential marker); preview changes no fixture bytes and creates no audit DB.
2. **preview → apply happy path** — real owner SQLite DB (`dbPath` temp), removes stale pid + lock, rotates log to `.1` preserving bytes, prunes old cache/temp, leaves fresh entries; all 4 destructive actions have verified backup copies with original bytes and SHA-256 attestation; owner notes/credentials/preexisting backup byte-identical; owner DB byte-identical and schema count unchanged; audit record/query (`limit`, `planFingerprint`), replay of old fingerprint → 409 `plan-stale` + refusal audit; post-apply preview is a natural `no-op`.
3. **TOCTOU** — after preview, PID becomes alive → 409 `plan-stale`, fresh plan has no pid action, no file/backup mutation; oversized log swapped to symlink to outside file → 409, fresh plan has no rotate action, symlink and outside target untouched.
4. **Fail-closed refusals** — unknown diagnostics fail (marker not echoed in response) → refused; unexpected non-log file in log root → refused; protected `cache/owner.db` old file → refused and byte-identical; cache symlink escape + log-root symlink escape → refused and outside targets untouched; symlinked approved `runDir` → refused and never repaired/traversed for apply.
5. **Apply contract** — missing fingerprint/confirm, confirm false, unsafe `confirmedBy`, non-object body, >64 KiB body (413); forged fingerprint → stale refusal; after successful apply, apply on no-op plan → 409 `nothing-to-apply`; invalid audit query limits/fingerprint → 400; no audit DB on invalid requests.
6. **Auth gate** — configured-auth runtime: signed-out 401 for preview/apply/audit; owner session preview/audit/apply success; second authenticated org owner 403 `authz/route-not-wired` on all three with no mutation/audit.
7. **Startup-log safety** — `Uncaught Exception`/`EADDRINUSE` markers in two allow-listed logs → manual-only `crash-loop`/`port-conflict` plan; marker strings and raw lines absent from response; files unchanged; apply → 409 `nothing-to-apply`.
8. **Missing approved root** — missing `tempDir` only → one `create-directory` preview action (no backup), apply creates the root (non-recursive), verifies directory-exists, leaves owner data/backups untouched.

The test file was 8/8 pass on its final run; the full local-runtime suite at 648 tests includes these 8 and was green. The final root `npm test` (after the last edit) was green too: 1527 tests, 1519 pass, 0 fail, 8 skipped, exit 0.

---

## 6. Limits / deliberately not claimed

1. **No UI, no client wiring, no scheduler/background repair.** Routes only; the owner must call preview then apply explicitly. No auto-repair is enabled by default; UI is a later slice.
2. **No claim of fixing every diagnostic fault.** Only planner recipes are automated: stale PID metadata, stale lock, oversized direct-child log rotation, expired cache/temp pruning, missing approved-root directory creation. Everything else (port conflict, crash loop, DB integrity, restart, etc.) remains manual guidance. No process stop/start/kill, no DB content change, no arbitrary shell.
3. **Per-action TOCTOU remains bounded but not mathematically eliminated.** Apply re-observes the whole profile and compares the fingerprint; preflight and per-mutation lstat/dev/ino/size/mtime/realpath checks narrow the race window. An external process can still change a path between the final synchronous lstat and the unlink/rename/mkdir; POSIX path-based unlink/rename cannot be made fully atomic against a malicious local actor without OS-specific handles (not available through Node's portable fs API). Backup copies use `O_NOFOLLOW` + inode re-checks. This is documented in the plan's limits as well.
4. **Audit DB is a new profile file** `<dataDir>/repair-audit.sqlite`; it is not a schema migration and not part of the owner DB. Existing owner DB bytes are untouched. It is bounded to 500 audit rows and 256 fed ledger keys; audit write failures after a successful mutation are swallowed (response still carries the in-memory record; no rollback of the filesystem action is attempted). Refusal audit writes are best-effort.
5. **A pre-existing backup path blocks retry.** If a previous apply crashed after writing a backup but before deletion/ledger write, the deterministic planner backup path already exists; the executor fails closed with `repair/backup-conflict` (never overwrites/merges blindly). Manual inspection/removal of the backup path is required. A verified identical backup is not silently reused in this slice.
6. **Backup retention/cleanup is not implemented.** Verified backups under `backupDir/repairs/<key12>/` are kept; no retention policy/pruning.
7. **Ledger semantics:** `rotate-log` keys are intentionally not fed back to the planner (planner key is only the log name); rotation idempotency relies on natural observations (source absent/below threshold, archive-slot check). Other actions rely on the planner's deterministic key (including pid/owner/mtime+bytes for cache/temp); the ledger is capped at 256 keys.
8. **Diagnostics mapping is conservative but partial.** Only `REPAIR_ISSUE_CODES` are mapped; a failed check with no allow-listed repair code refuses the plan via a fixed unknown code (never echoed). Unknown codes from untested/passing checks are ignored. Diagnostics report collection in the default path is the existing V6.3 snapshot/evaluator, which leaves bundle/startup-login/crash-recovery inventories untested by design.
9. **Startup-log signals are heuristics.** Fixed regex markers read from bounded tails of allow-listed `.log` names can be stale/false positive; they only add **manual-guidance** issues (never ready mutations) and never leak text. Missing/unreadable logs simply yield no signal.
10. **Default `cacheDir`/`tempDir` are new conventions:** `<dataDir>/cache` and `<dataDir>/tmp`. No existing runtime component currently writes them; real collections are empty/missing until that wiring exists. `missing-directory` observations can propose creating missing approved roots (additive, confirmed).
11. **Approved roots overlap rule** (pure planner) is enforced by pass-through: if configured roots overlap or are invalid/too broad/symlinked, the plan is refused. `dataDir` is omitted from planner `approvedRoots` to avoid its nested `backups/cache/tmp` overlap.
12. **`repairRoots` injection is all-or-nothing for tests:** any omitted key keeps the production default. Test suite passes all six temp roots and synthetic diagnostics/liveness; no test reads/writes a live owner profile. The default production root resolution reads `process.env` via `resolveRuntimePaths`.
13. **No retention/rate limit for apply attempts beyond body/actions/audit bounds.** One apply at a time per process; no CSRF token beyond existing same-site/origin fences + w67 session gate.
14. **Not merged/pushed.** Branch `swarm/v64-repair-api`; integrator (lead) owns merge/conflict resolution. No live owner-profile operation was performed.

---

## 7. Integration notes for Lead

1. Merge the additive wiring; `repairExecutor.js` imports the planner and the CLI's read-only `readPidFile` helper. No package export changes needed.
2. For tests, inject `repairRoots` (all six), `repairDiagnostics` (return `{checks:[...]}` or `null`), `repairIsPidAlive` and `repairNow`. Production callers pass nothing.
3. If UI is added next, render `plan` + `apply` contract: preview returns `plan.fingerprint`; apply body `{planFingerprint: plan.fingerprint, confirm: true, confirmedBy: 'owner'}`; show per-action `verification`, `backupAttestation` and `audit`/audit list. Never show raw observations (not returned).
4. To widen automatic repair kinds, extend the planner allow-list first; the executor has its own hard-coded `MUTATION_KINDS`/target allow-list and will refuse anything else.
5. Preserve `repair-audit.sqlite` when backing up/profile includes dataDir? The owner-data repair rules never copy or delete it; it is an audit file, not a repair target.
