# V6.4 O03 — pure safe repair planner for diagnostics (handoff)

**Worker:** `w88-repair-planner` · **Branch:** `swarm/v64-repair-planner` · **Base:** `85732fe`
**Worktree:** `.worktrees/worker-88-repair-planner`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-repair-planner`
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT · FIXTURE_TESTED (pure module + unit tests; **no HTTP route, collector, executor, UI or app wiring** in this workstream). Not merged, not pushed.

**Scope files (NEW only — exactly these three):**

- `apps/local-runtime/src/repairPlanner.js` (1,810 lines)
- `apps/local-runtime/test/v64-repair-planner.test.js` (1,389 lines, 34 tests)
- `docs/implementation/workstreams/v64-repair-planner.md` (this handoff)

No existing file was edited: no `app.js`, `v3-client.js`, `src/index.js`, migration, other test or other doc. Nothing was merged or pushed; `main` was not touched.

---

## 1. Gap closed

V6.3 diagnosed issues and returned static `automatic: false` remediation text; V5's HealthService
repairs act on the SQLite database (stale leases / backup refresh) behind an owner opt-in. Neither
offers a **safe, reviewable repair preview for runtime diagnostics issues**: what would be changed,
why it is safe, what proves it is stale/expired, what must be backed up, who confirmed it, what
verification runs afterwards and how to roll it back.

`repairPlanner.js` is a dependency-free, I/O-free **pure planner**. A host collector passes known
diagnostic issue codes + trusted approved roots + read-only observations; the planner returns one
deterministic, bounded, redacted `shall.repair-plan` report. It proposes; it never touches disk,
processes, network, clock or environment. `status === 'ready'` is the only condition under which
an executor may apply actions, and that requires an explicit confirmation bound to the plan
fingerprint plus a verified backup attestation for every destructive action.

O03 acceptance pieces addressed by this module: **repair preview, safe repairs (allow-listed),
preconditions, bounded actions, expected/no-op reasons, backup + confirmation for mutation,
verification checks, rollback/refusal, idempotency, redacted output**. Still open for the O03
row: a real fault-injection/executor run, HTTP/UI wiring, live data-unchanged evidence.

## 2. Public API (`apps/local-runtime/src/repairPlanner.js`)

| Export | Meaning |
|---|---|
| `REPAIR_PLAN_SCHEMA_VERSION` (`1`), `REPAIR_PLAN_KIND` (`'shall.repair-plan'`) | Contract version and report `kind`. |
| `PLAN_STATUSES` | `preview`, `ready`, `blocked`, `refused`, `manual`, `no-op`. |
| `ACTION_STATES` | `ready`, `needs-confirmation`, `blocked`, `refused`, `no-op`, `manual`. |
| `ISSUE_OUTCOMES` | `planned`, `partial`, `manual`, `no-op`, `blocked`, `refused`. |
| `APPROVED_ROOT_KEYS` | `dataDir`, `backupDir`, `runDir`, `logDir`, `cacheDir`, `tempDir`. |
| `REPAIR_ACTION_KINDS`, `REPAIR_ISSUE_CODES`, `REPAIR_ISSUE_RECIPES`, `MANUAL_GUIDANCE_KEYS` | Frozen allow-lists. |
| `DEFAULT_REPAIR_POLICY`, `REPAIR_PLANNER_LIMITS` | Frozen bounds/defaults and user-facing limits text. |
| `planRepairs(input)` | **Primary.** Returns the deep-frozen plan. Throws `RepairPlannerError('repair/invalid-input')` only for hard-invalid top-level input/policy. |
| `issuesFromDiagnostics(report)` | Convenience: flatten `checks[].details.codes` from the V6.3 runtime diagnostics report into `[{ code }]`. Never throws; ignores malformed input. |
| `validateRepairPlan(plan)` | `{ valid, errors[] }`; structural/consistency/JSON-safety/redaction checks. Never throws. |
| `serializeRepairPlan(plan)` | Validates, `JSON.stringify`s (96 KiB cap), re-parses and re-validates; returns the JSON string. |
| `parseRepairPlan(json)` | Parses + validates + deep-freezes; `repair/invalid-plan` / `repair/plan-too-large` on failure. |
| `formatRepairPlan(plan)` | Validates then renders redacted plain text (status, fingerprint, issues, actions, steps, verification, rollback, reasons, limits). |
| `redactText(value)` | Defence-in-depth text redactor: bearer values, `sk-`/`ghp_`/`xoxb-`/AWS/JWT tokens, long hex, `token=…` key-values, home paths, control chars, 500-char cap. |
| `RepairPlannerError` | `{ name: 'RepairPlannerError', code, message, details }`. Codes: `repair/invalid-input`, `repair/invalid-plan`, `repair/plan-too-large`. |

No `src/index.js` or package export map was touched; import directly:

```js
import { planRepairs, validateRepairPlan, serializeRepairPlan, issuesFromDiagnostics }
  from './apps/local-runtime/src/repairPlanner.js';
```

**Browser-safe:** zero imports, no `node:` built-ins, no `process.env`/clock/random/network/fs calls.
Fingerprints use a pure JS SHA-256 over `TextEncoder` bytes + `Uint32Array` (verified against
`node:crypto` for `'abc'`, empty string, long and Unicode input during development). Path handling is
textual POSIX; no `node:path`.

## 3. Input contract (`planRepairs(input)`)

```js
{
  generatedAt: '2026-12-22T00:00:00.000Z',       // required ISO-8601 with timezone; never read from a clock
  issues: ['stale-pid', 'log-oversized']          // string or { code }; max 256 entries; unknown codes fail closed
        // or: issuesFromDiagnostics(runtimeDiagnosticsReport),
  approvedRoots: {
    dataDir:   '/abs/data',                       // string = host-attested canonical path (realPath === path)
    backupDir: '/abs/backups',                    // or { path, realPath } when the approved root itself is a symlink
    runDir:    '/abs/run',
    logDir:    '/abs/logs',
    cacheDir:  '/abs/cache',
    tempDir:   '/abs/tmp',
  },
  policy: { /* Partial<DEFAULT_REPAIR_POLICY> */ },
  observations: { /* below — all optional; missing => blocked, never a guessed pass */ },
  appliedActionKeys: ['<64-hex idempotencyKey>'], // optional prior-apply ledger (max 256)
  approval: {                                    // optional; only meaningful when a confirmation is required
    planFingerprint: '<plan.fingerprint>',
    confirmedAt: '2026-12-22T00:01:00.000Z',      // ISO with timezone, >= generatedAt, within approvalTtlMs
    confirmedBy: 'owner',                         // safe label ([A-Za-z0-9 ._@-], <= 64, no double spaces)
    backup: {                                     // required when any proposed action requiresBackup
      planFingerprint: '<same fingerprint>',
      verifiedAt: '2026-12-22T00:00:30.000Z',     // generatedAt <= verifiedAt <= confirmedAt
      verified: true,
    },
  },
}
```

Observations (extra fields are ignored and never copied into the report):

| Key | Expected shape | Used by |
|---|---|---|
| `pidMetadata` | `{ path, realPath, exists, isSymlink, isFile, bytes?, schemaVersion, pid, state, pidAlive }` | `stale-pid` → `remove-stale-pid` |
| `lockFile` | `{ path, realPath, exists, isSymlink, isFile, bytes?, ownerPid, ownerAlive }` | `stale-lock` → `remove-stale-lock` |
| `logs` | `[{ path, realPath, exists, isSymlink, isFile, bytes }]` — complete direct-child inventory of the log root, including `.log.N` archives (archives are context only, never candidates) | `log-oversized` → `rotate-log` |
| `cacheEntries` | `[{ path, realPath, exists, isSymlink, isFile, bytes, mtimeMs }]` | `cache-expired` / `cache-oversized` → `prune-cache` |
| `tempEntries` | same as `cacheEntries` | `temp-expired` / `temp-oversized` → `prune-temp` |
| `directories` | `[{ root: <APPROVED_ROOT_KEYS>, exists, isDirectory, isSymlink, parentExists?, parentIsSymlink?, parentRealPath?, writable? }]` — only root-level directories are created, never subdirectories | `missing-directory` → `create-directory` |
| `backupDir` | `{ path, realPath, exists, isDirectory, isSymlink, writable }` | shared precondition for every backup-required action |

`DEFAULT_REPAIR_POLICY` (all positive finite overrides, else `repair/invalid-input`):

| Key | Default | Meaning |
|---|---|---|
| `maxActions` | 16 | Hard cap on `plan.actions` (proposed + blocked + refused). Exceeding it sets `bounded.truncated` and blocks. |
| `maxLogRotations` | 4 | Max rotate-log actions per plan. |
| `logMaxBytes` | 5 MiB | Rotate when `bytes > logMaxBytes`. |
| `maxCleanupEntries` | 8 | Shared across cache + temp. |
| `maxCleanupBytes` | 64 MiB | Shared across cache + temp. |
| `cacheMaxAgeMs` | 7 days | Expired when `mtimeMs <= generatedAt − maxAge`. |
| `tempMaxAgeMs` | 24 h | Same. |
| `approvalTtlMs` | 30 min | `confirmedAt − generatedAt` bound. |
| `maxPathLength` | 1024 | Input path length bound. |

## 4. Report shape

```js
{
  schemaVersion: 1, kind: 'shall.repair-plan', generatedAt, status, canApply,
  fingerprint: '<64 hex>',            // stable over issues + actions + policy + bounds; excludes approval/state changes
  summary: '…',                        // static sentence built only from counts
  counts: { issues, knownIssues, unknownIssues, actions, mutations, ready,
            needsConfirmation, blocked, refused, noOp, manual },
  apply: { allowed, reason },          // allowed === (status === 'ready')
  approval: { required, confirmed, backupRequired, backupVerified, confirmedBy, confirmedAt },
  blockedReasons: [...], refusalReasons: [...],
  issues: [{ code, known, outcome, reason, occurrences, actionIds }],
  actions: [{
    id: 'a1', kind, title, guidance?, mutation, reversible, state, reason, reasonText,
    target: null | { root, relativePath },   // relativePath '' = the approved root itself; null only blocked/refused
    preconditions: [{ id, passed, value? }], // booleans / safe numbers (bytes, age) only
    requires: { confirmation, backup },
    backup: null | { required, root: 'backupDir'|null, relativePath: 'repairs/<key12>/<name>.bak'|null, note },
    steps: [...static safe strings], verification: [{ id, description, expect }],
    rollback: { available, description },
    idempotencyKey: '<64 hex>'|null,
  }],
  bounded: { maxActions, actions, maxLogRotations, logRotations, maxCleanupEntries,
             cleanupEntries, maxCleanupBytes, cleanupBytes, truncated },
  limits: [...REPAIR_PLANNER_LIMITS],
}
```

Deep-frozen; JSON-safe; deterministic (same observations + reordered issue/log/cache arrays →
identical plan and fingerprint). Validation enforces: schema/kind, ISO times, status enums, counts
consistency, canonical sequential action ids, allow-listed kinds/verification expectations, target
root keys + safe relative paths, `ready` only with confirmed approval (and verified backup when
required), `needs-confirmation` only when every precondition passed, rollback availability for
reversible actions, no forbidden keys, no home-path/secret-like strings, finite JSON values, depth/
array/string/size bounds (96 KiB serialized).

### Status rules (precedence)

| Status | When | `apply.allowed` |
|---|---|---|
| `refused` | Unknown/invalid issue code, unsafe target (symlink/outside root/protected name/traversal), or invalid/overlapping approved roots. Fail closed. | false |
| `blocked` | A known issue's precondition failed, an observation is missing/malformed, an approval/backup problem exists, or a bound truncated the plan. | false |
| `preview` | Safe mutations are proposed and all preconditions pass; confirmation (and backup attestation) still needed. | false |
| `ready` | Valid confirmation for this fingerprint was supplied, plus verified backup where required, and nothing is refused/blocked. | **true** |
| `manual` | Only manual guidance actions. | false |
| `no-op` | Nothing to change (e.g. stale metadata already absent, log below threshold, cache fresh, directory exists, empty issue list). | false |

`action.state === 'ready'` only exists when `plan.status === 'ready'`; a blocked/refused plan never
keeps a ready action (the approval is not applied if anything else blocks). Executors must check
`plan.canApply === true && plan.status === 'ready'` and then apply only `state === 'ready'` actions.

## 5. Allow-listed issue → repair recipes

| Issue code(s) | Action kind | Mutation | Confirmation | Backup | Target |
|---|---|---|---|---|---|
| `stale-pid` | `remove-stale-pid` | delete single metadata file | yes | **yes** (copy to `backupDir`) | `runDir/local-runtime.json` only |
| `stale-lock` | `remove-stale-lock` | delete single lock file | yes | **yes** | `runDir/local-runtime.lock` only |
| `log-oversized` | `rotate-log` | rename current log to sibling `<name>.log.1` | yes | not required (archive preserves bytes; reversible rename) | direct-child allow-listed `.log` under `logDir` |
| `cache-expired`, `cache-oversized` | `prune-cache` | delete single regular expired file | yes | **yes** | approved `cacheDir` only |
| `temp-expired`, `temp-oversized` | `prune-temp` | delete single regular expired file | yes | **yes** | approved `tempDir` only |
| `missing-directory` | `create-directory` | one non-recursive `mkdir` of an approved root | yes | not required (additive) | approved root itself (`relativePath: ''`) |
| `version-mismatch`, `restart-required` | `manual-guidance` / `restart-runtime` | none | no | no | none |
| `runtime-not-running` | `manual-guidance` / `start-runtime` | none | no | no | none |
| `runtime-starting` | `manual-guidance` / `wait-for-startup` | none | no | no | none |
| `port-conflict` | `manual-guidance` / `choose-loopback-port` | none | no | no | none |
| `duplicate-runtime`, `duplicate-schedulers` | `manual-guidance` / `quit-extra-runtimes` | none | no | no | none |
| `crash-loop` | `manual-guidance` / `stabilize-recovery` | none | no | no | none |
| `bundle-missing` | `manual-guidance` / `reinstall-bundle` | none | no | no | none |
| `database-integrity` | `manual-guidance` / `protect-database` | none | no | no | none |
| `dependency-missing` | `manual-guidance` / `restore-dependencies` | none | no | no | none |
| `lock-busy` | `manual-guidance` / `wait-for-lock` | none | no | no | none |
| `login-item-mismatch` | `manual-guidance` / `align-login-item` | none | no | no | none |
| `metadata-invalid` | `manual-guidance` / `verify-runtime-ownership` | none | no | no | none |

**Every other code is unknown → `refused` (`unknown-fault`), with no echo of the supplied text.**
Several codes sharing one recipe (`cache-expired` + `cache-oversized`) run once and share action ids.

### Preconditions actually checked

- `stale-pid`: path normalised absolute; inside `runDir`; exactly the expected filename; realPath inside
  `runDir.realPath`; not a symlink; exists; regular file; `schemaVersion === 1`; integer `pid > 0`;
  `state` in `starting`/`running`; **`pidAlive === false`** (true → `pid-alive`, absent → `liveness-unobserved`);
  shared backup root approved, observed, non-symlink, directory, writable and realpath-inside-root.
- `stale-lock`: same path/symlink/realpath/regular-file checks; `ownerPid` integer > 0; **`ownerAlive === false`**.
- `rotate-log`: per log — inside `logDir` + realPath inside; not a symlink; exists; regular file;
  direct-child name matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.log$`; not protected; `bytes > logMaxBytes`;
  sibling archive slot `<name>.1` not present (inventory must be complete; missing slot assumed absent);
  `maxLogRotations` not reached. Existing `.log.N` archive entries are inventory context only.
- `prune-cache` / `prune-temp`: inside root + realPath inside; not symlink; exists; regular file
  (directories are blocked, never recursed); finite `bytes`; finite `mtimeMs`;
  `mtimeMs <= generatedAt − maxAgeMs`; shared cleanup entry/byte budget; backup root ready as above.
  Entry idempotency key includes `mtimeMs` + `bytes` (a recreated file is a new action).
- `create-directory`: root key allow-listed; approved root supplied; missing; not a symlink; parent
  exists, is not a symlink, `parentRealPath === dirname(approved root realPath)` and writable;
  only the root itself (no arbitrary subpaths, no recursive parents). Already-exists → no-op;
  exists-as-non-directory → blocked.
- No action ever writes file contents or changes permissions/ownership; there is no "edit" action.

### Protected targets (refused even inside an approved root)

- Any path segment with an owner-data/security extension: `.db`, `.sqlite`, `.sqlite3`, `.db-wal`,
  `.db-shm`, `.db-journal`, `.pem`, `.key`, `.p12`, `.pfx`, `.jks`, `.keystore`, `.keychain`,
  `.keychain-db`, `.env` (also `.env.*`).
- Any path segment whose name has a security word as a `[._-]`-delimited token: `backup(s)`, `bak`,
  `restore`, `credential(s)`, `secret(s)`, `token(s)`, `password`, `passwd`, `keychain(-db)`,
  `private-key`, `id_rsa`, `id_ed25519`, `authorized_keys`, `known_hosts`, `auth`, `authentication`,
  `session(s)`, `cookie(s)`, `oauth`, `passkey`.
- Secret-looking names (provider key shapes, JWTs, 32+ hex runs) → `refused` (`path-invalid`) with
  `target.relativePath: null` so the name is never echoed.
- `dataDir` and `backupDir` are never deletion/rotation targets (only an additive `create-directory`
  on a missing approved root is possible). Deletions occur only under `runDir` (exact metadata
  filenames), `cacheDir` or `tempDir`.

## 6. Safety properties in detail

- **Symlink escape / outside approved roots.** Every target path is normalised (absolute POSIX only;
  no `..`, backslash, NUL/control chars), must be lexically inside its category root, **and** its
  observed `realPath` must be inside that root's `realPath`. Missing realPath → refused. `isSymlink`
  must be exactly `false` for the target (and parent for mkdir). Roots must be absolute, depth ≥ 2
  and pairwise non-overlapping by path and realPath. String roots are trusted as canonical
  (`realPath === path`); pass `{ path, realPath }` when the root itself is a symlink.
- **Fail closed.** Unknown/malformed issue entries, unsafe paths, protected names, invalid roots →
  `refused`; no ready actions even if an approval is supplied. Missing/malformed observations and
  failed liveness/size/metadata preconditions → `blocked`; never a guessed pass or a proposal.
- **Confirmation.** Every mutation (`remove-*`, `rotate-log`, `prune-*`, `create-directory`) needs
  `approval.planFingerprint === plan.fingerprint`, a valid `confirmedAt` inside the TTL **and**
  `confirmedBy` as a safe label. Missing → `preview`; invalid/mismatched/expired/predating/stale →
  `blocked` with a specific reason; nothing becomes ready. The approval is ignored (not an error)
  when no confirmation is required (manual/no-op/only-blocked plans).
- **Backup.** Every destructive action (`remove-stale-pid`, `remove-stale-lock`, `prune-cache`,
  `prune-temp`) carries `backup.required: true`, a target under `backupDir`
  (`repairs/<idempotencyKey[0..12]>/<relativePath>.bak`) and requires an observed writable,
  non-symlink, realpath-safe `backupDir`; readiness is also checked at plan time
  (`backup-unavailable`). `approval.backup` must match the same fingerprint, have `verified: true`
  and `verifiedAt` between `generatedAt` and `confirmedAt`; otherwise blocked
  (`backup-required` / `backup-mismatch` / `backup-invalid`). `rotate-log` (rename, bytes preserved)
  and `create-directory` (additive) explicitly state `backup.required: false`.
- **Idempotency.** Each mutation has a deterministic `idempotencyKey` = SHA-256 of kind + root key +
  relative path (+ pid/owner/mtime+bytes where relevant). Keys already in `appliedActionKeys` turn
  the action into `no-op / already-applied` and never ready. Re-observing after the change also
  yields natural no-ops: absent metadata → `already-absent`; log below threshold → `below-threshold`;
  fresh cache → `not-expired`; existing directory → `already-exists`; empty inventory →
  `already-clean`. `issues[].outcome/reason` and `actions[].state/reason` (plus static
  `reasonText`) always explain expected vs no-op decisions.
- **Verification.** Every action carries `verification: [{ id, description, expect }]` with a fixed
  expectation vocabulary (`file-absent`, `file-exists`, `log-archive-exists`, `directory-exists`,
  `directory-empty`, `cache-entry-absent`, `runtime-healthy`, `manual-check-confirmed`,
  `no-process-signal`). The planner does not run these; the executor/host must.
- **Rollback.** Backup-based actions: restore from the named backup. Log rotation: rename archive
  back. mkdir: remove only if created by this plan and still empty. Manual guidance: no automatic
  rollback (plan changed nothing). `refusalReasons` / `blockedReasons` expose the top-level codes.
- **Bounds.** `maxActions` (16 default) caps the whole plan; `maxLogRotations` (4),
  `maxCleanupEntries` (8) and `maxCleanupBytes` (64 MiB) are shared caps (cache+temp share cleanup).
  Candidates are processed in deterministic order (logs by path, cleanup by oldest mtime then path,
  directories by root key). When a cap is hit, nothing is silently dropped: `bounded.truncated: true`,
  `blockedReasons` includes `budget-exceeded`, the affected issue becomes `partial` or `blocked`, and
  the plan is `blocked` (not ready). Input arrays are capped (256 issues, 256 ledger keys, 256 log
  entries, 512 cache/temp entries, 64 directory entries); larger observations block with
  `observation-too-large`; hard-invalid top-level input throws `RepairPlannerError`.
- **Redacted report.** The report contains only static authored text, canonical allow-listed codes,
  numbers/booleans, `{root, relativePath}` targets and hashed keys — never absolute paths, raw
  issue/observation text/messages, argv/commands, file contents, environment, stack traces or
  secrets. Unknown issue codes are not echoed at all (counted only). Secret-looking path names are
  refused without echo. Validation rejects forbidden keys and strings matching home-path or
  token-like patterns; `formatRepairPlan`/`redactText` are defence in depth. Tests inject marker
  secrets/prompts into extra observation fields, issue objects, approval labels and unknown codes
  and assert the serialized plan/text contains none of them and no `/srv/shall` root.

## 7. Tests / evidence

Run from the worktree (Node v24.15.0, macOS):

| Command | Result |
|---|---|
| `node --test apps/local-runtime/test/v64-repair-planner.test.js` | **34 tests, 34 pass, 0 fail** |
| `node --test apps/local-runtime/test/*.test.js` | **625 tests, 619 pass, 0 fail, 6 skipped** |
| `npm test` (full workspace, 26 workspaces) | **1504 tests, 1496 pass, 0 fail, 8 skipped, exit 0** |

All three runs were green on this worktree after the new tests were added.

The 34 tests cover, with synthetic in-memory fixtures only:

- catalog/contract: frozen constants, allow-lists, policy bounds, limits text;
- stale-pid: preview shape (state/requires/backup/target/preconditions/verification/rollback/
  idempotencyKey/actionIds), input immutability, deep-freeze, no absolute path leak, valid plan
  round-trip; approval happy path; wrong fingerprint, missing/mismatched/unverified/out-of-window
  backup, expired/predating/invalid timestamps, invalid/echoing `confirmedBy`, non-object approval;
  live PID, unobserved/typed liveness, bad schema/state/pid, non-regular file, malformed/absent
  observations, absent metadata no-op, approval cannot promote blocked/no-op actions;
- path safety: wrong filename, outside root (data DB path), `..`, relative, backslash, NUL, symlink,
  realpath escape, missing/invalid realpath; real-path escape through intermediate directory; root
  overlap (path and realPath), `/` root, relative root, missing realPath, symlinked-root allow/deny,
  missing approvedRoots object;
- idempotency/determinism: same input equal, reordered issues/logs equal, changed issue set changes
  fingerprint, ledger-already-applied no-op and approval cannot revive it, natural no-ops after
  rotation/prune/mkdir;
- stale-lock: preview/ready, live owner, unknown metadata, non-file, absent;
- log rotation: action shape, confirmation without backup accepted, stray backup ignored; below
  threshold, archive exists, non-allow-listed/nested name, protected/log secret name, symlink,
  realpath escape, outside root, non-file, bad bytes, missing/empty inventory, absent entry;
  maxLogRotations/maxActions truncation → blocked/partial;
- cache/temp: preview shape and backup requirement, ready only with both attestations, shared
  recipe dedupe; fresh entries, missing mtime, directory, protected names (owner.db, .env,
  credentials.json, backup tar, auth-session, private.key, sqlite3), outside root, symlink,
  realpath escape, missing/empty inventory, bad/missing backup dir; shared cache+temp entry and
  byte budgets, oldest-first ordering, truncation; temp root/target/no-op/protected name;
- missing-directory: confirmation-only ready, exists no-op, non-dir blocked, symlink refused,
  parent missing/symlink/realpath escape/unobserved/not writable/malformed, missing/unknown
  observations, missing approved root, duplicate entries deduped, null-target refused action valid;
- manual guidance: all 14 guidance issue codes → manual-only, no mutation/ready/backup/target/key,
  approval ignored; mixed mutation+guidance stays preview;
- unknown faults: unknown code (with secret marker) refused and not echoed; malformed entries;
  mixed known+unknown refused and approval cannot produce ready;
- empty issue list no-op; `issuesFromDiagnostics` flattening and malformed entries;
- privacy: marker secrets in extra observation fields/issue objects are absent from serialized
  plan and formatted text; absolute roots absent; secret-looking path name refused, target null,
  not echoed; `redactText` token/hex/path/key-value cases and output cap; formatted plan content;
- bounds/invalid input: maxActions truncation + budget reason, maxLogRotations; typed
  `RepairPlannerError` for malformed top-level input/policy/ledger, bad policy values never throw;
  observation-too-large blocks; missing/malformed observations never ready;
- validation: parse/serialize round-trip, invalid JSON, oversize JSON, 40+ tamper cases (status,
  canApply, fingerprint, kind, schema, time, counts, state promotion, mutation, kind, absolute/
  traversal target, backup path, reason token, failed precondition, rollback, verification expect,
  id, forbidden key, extra field, home path / Bearer in text, approval confirmed, apply allowed,
  actionIds, known flag, bounded counters, idempotencyKey, steps type), undefined/NaN/function/cycle
  rejection, ready plan round-trip;
- maximal allow-listed plan (4 logs + 8 cache + 8 temp + guidance) serializes under 96 KiB.

Limits of the evidence: in-memory unit fixtures only. **No live collector, HTTP route, UI, executor,
real file mutation, backup copy, fault injection, or owner-data check was run here.** The browser-safe
test reads the module source as text (in the Node test only) to assert no imports/Node built-ins/
clock/random/env/network/fs calls.

## 8. Integration notes for Lead (NOT implemented here)

1. **Wiring is additive.** Suggested host flow: call the existing read-only
   `GET /api/v1/runtime/diagnostics` evaluator, map `report.checks[].details.codes` through
   `issuesFromDiagnostics(report)`, add planner-specific maintenance facts (logs/cache/temp/dirs)
   from a collector, pass the actual disjoint approved roots + observed realpaths, and show the
   validated `plan` (or `formatRepairPlan`). Keep the existing diagnostics and V5 health repair
   routes untouched; this pure module is not imported by `app.js` yet.
2. **Collector contract.** Observations must be truthful and complete for the root being inspected
   (`logs` inventory includes existing `.log.N` archives; cache/temp entries are exactly the app's
   cache/temp files; missing observations stay missing → blocked). Compute `realPath` with the OS
   realpath for every candidate and root (a string root is trusted canonical). Watch out for the
   CLI layout: an explicit `SHALL_DATA_DIR` without `SHALL_STATE_DIR` makes `runDir`/`logDir`
   nested inside the approved data root → overlap is refused. Simply omit `dataDir` from
   `approvedRoots` if you do not need missing-data-dir creation (only supplied roots are
   overlap-checked).
3. **Executor must exist separately and be paranoid.** Apply only when `plan.status === 'ready'`
   and `plan.canApply === true`; apply only `state === 'ready'` actions; re-check symlink/realpath/
   exists/liveness/size/age preconditions at apply time (TOCTOU is not solved by a pure planner);
   perform and verify the described backup before deleting; record the action's `idempotencyKey`
   in `appliedActionKeys`; never turn a `blocked`/`refused`/`preview` plan into a mutation; never
   run an action kind not in `REPAIR_ACTION_KINDS`. The planner's `approval`/`backup` attestations
   are data supplied by the host — the planner cannot prove a backup happened.
4. **No confirmation token secret.** The "confirmation" is the owner approval object bound to the
   fingerprint; there is no bearer token, persistence, nonce store or replay protection here — a
   host applying plans needs its own consent flow/audit if it wants replay defence. Fingerprints
   are integrity/determinism aids, not signatures.
5. **UI.** Render `counts`, `status`, issue outcome/reason, each action's title/target/state/
   preconditions/steps/verification/rollback and `blockedReasons`/`refusalReasons`. Never render raw
   observations; `formatRepairPlan` is already redacted. Show `preview` as "nothing applied".
6. **Keep the V6.3 diagnostics read-only.** This planner is a preview model, not a probe; do not
   feed fabricated observations or make missing data a pass.

## 9. Limits / deliberately not done

- No HTTP route, `app.js`/`v3-client.js` wiring, UI, menu-bar entry, persistence, audit log,
  background repair or scheduler; no executor and no live file/process/backup operation.
- No real fault injection, no browser/manual QA, no screenshots; evidence is unit fixtures only.
- Not a general cleanup tool: only the allow-listed five mutation recipes + manual guidance.
  Unknown diagnostics codes fail closed rather than being mapped to a repair.
- No recursive directory deletion, no deletion/rotation/cleanup under `dataDir`/`backupDir`, no
  file-content edits, no permission/ownership changes, no process signalling/kill/restart.
- Paths are POSIX-only (Windows/UNC paths are rejected as invalid); `..` is always refused, not
  resolved. Unicode letters/numbers/spaces are accepted in relative names (NFC) when inside roots.
- Protected-name and secret-like-name checks are conservative: cache/log files whose names contain
  security words or key-like runs are refused even if legitimately regenerable (fail closed).
- Root overlap is refused among supplied roots; `SHALL_DATA_DIR`-nested layouts must omit `dataDir`.
- Age/expiry uses caller-supplied `generatedAt` and observation `mtimeMs`; clock skew is the
  collector's concern. Symlink/realpath facts are collector-provided (the planner cannot stat).
- Backup/confirmation are attestations in input, not verified by the planner; the executor must
  actually make/verify backups and re-check preconditions at apply time.
- Validator checks structure/consistency/redaction; it is not a signature/provenance check, and it
  does not re-hash the plan fingerprint. A host must not trust a plan object it did not get from
  `planRepairs`/`parseRepairPlan`.
- Fingerprints are SHA-256 of canonical JSON (pure JS); collision resistance is not a security
  boundary for this planning use, and a 64-hex fingerprint is not a secret.
