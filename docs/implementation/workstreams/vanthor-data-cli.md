# VANTHOR-DATA-CLI — Explicit opt-in `migrate-data` command

**Status:** BUILT + FIXTURE_TESTED (focused local tests; **not pushed, not merged**) · **Branch:** `swarm/vanthor-data-cli` · **Base:** `fee003af5a6d085971e1ff2929621e883d302f94` · **Date:** 2026-12-25

**Scope files:**
- `scripts/shall.mjs` — CLI argument parsing/help plus the explicit `migrate-data` command, wired to `apps/local-runtime/src/vanthorDataCompat.js`
- `apps/local-runtime/test/vanthor-data-cli.test.js` — new synthetic-fixture CLI tests
- `docs/implementation/workstreams/vanthor-data-cli.md` — this document

**Boundaries held:** local-only; no push/PR/merge/fetch/gh; no Kiorly; zero spend; no credentials/Keychain/OAuth/live data/network/deploy; no bundle IDs, signing or default data-dir change; no pins/R01/ledger; no full L4. All tests use synthetic temp dirs.

## Outcome

`vanthor migrate-data` (and the deprecated `shall-control-center migrate-data` alias, or `node scripts/shall.mjs migrate-data`) is an **explicit opt-in** CLI command built on the reviewed, previously unwired `vanthorDataCompat.js` helper (w705). It does not run during startup and no other CLI command invokes it.

- **Read-only by default:** no mode flag and `--plan` both call `planVanthorDataMigration` and print a structured plan. Nothing is created, written, renamed or deleted.
- **Explicit, confirmed apply:** `--apply` requires both `--source <absolute-dir>` and `--target <absolute-dir>` plus `--yes`. There is no `--use-default-paths`, overwrite or `--force` option for this command. The plan/apply helper copies only entries whose relative path name is not on the secret-path denylist into staging (path-name based, not content scanning), verifies size + sha256 + mode, re-verifies the legacy source, verifies the final target and already-migrated state, and never modifies the legacy source.
- **Helper decisions, surfaced verbatim:** symlinks, special files, traversal-shaped paths, overlapping/equal roots, foreign non-empty targets, a live lock, corrupt/mismatched journals and partial-staging conflicts return their helper `status`/`code` in a stable CLI JSON shape (exit `4`); failed/resumable execution returns `status: failed` with `phase`, `journalPath`, `detailCode` and `resumable` (exit `1`).
- **Safe machine output:** `--json` emits exactly one non-secret JSON object on stdout. Secret env values and file contents never appear; plan entries carry only relative paths, types, modes, sizes and sha256; excluded entries carry only path + rule.
- **No backup side effect:** the command creates no backup. Use the existing backup tooling independently before a real migration; see `docs/guides/BACKUP_AND_RECOVERY.md`.

## 1. Command contract

```text
vanthor migrate-data [--plan | --apply --yes] [--source <absolute-dir> --target <absolute-dir>] [--json]
```

| Flag | Contract |
| --- | --- |
| no mode flag | Read-only plan, identical to `--plan`. |
| `--plan` | Read-only plan. Never writes, creates or deletes. |
| `--apply` | Apply the freshly built plan through the helper. Requires `--source`, `--target` and `--yes`. |
| `--yes` | Explicit operator confirmation for `--apply`. Rejected with any other mode. |
| `--source <dir>` | Explicit absolute legacy source directory. With `--plan` it must be paired with `--target`; with `--apply` both are mandatory. |
| `--target <dir>` | Explicit absolute target directory (absent/empty, or already exactly matching the plan for an idempotent no-op). |
| `--json` | One JSON object on stdout; no human prose. Errors raised before a plan/execute call use the existing `{ok:false, command, code:<exit-code>, error, reasonCode?}` shape. |
| `--help`, `-h` | `migrate-data --help`, `help migrate-data`, and global `--help` document the command. |

**Argument rules (all exit `2` before any helper call or write):**
- `--plan` and `--apply` are mutually exclusive.
- `--source` and `--target` must be supplied together; one explicit path mixed with one default path is refused.
- `--apply` without both explicit paths is refused — default paths are never used for apply.
- `--apply` without `--yes` is refused with `reasonCode: "migration-confirmation-required"` and a message that no files were written.
- `--source`/`--target` must be absolute and free of control characters; `~` and relative paths are never expanded.
- `--yes` is valid only with `--apply`.
- `--force`, `--port`, `--host`, `--profile-config`, `--timeout`, `--cockpit-autostart` and `--lines` are rejected for `migrate-data` by the existing/added command-flag validation.
- The new migration flags are rejected for every other command; unknown options, extra positionals and empty path values are usage errors.

`vanthor` and `shall-control-center` share the same launcher (`apps/local-runtime/bin/vanthor.mjs`) and the same implementation (`scripts/shall.mjs`), so the legacy alias accepts the full command set (and still prints its deprecation notice on stderr for humans). The implementation path `node scripts/shall.mjs …` also accepts it.

### Planned / apply statuses

| Helper result | CLI treatment |
| --- | --- |
| plan `ready` | exit `0`; `planId`, manifest, counts, excluded and blocked lists included |
| plan `no-legacy-source`, `no-safe-entries`, `explicit-data-dir-in-use` | exit `0`; `ok:true`, outcome is `status`/`note`; nothing written |
| plan `blocked` | exit `4`; `ok:false`, helper `code` + `blocked[]` |
| apply `migrated` | exit `0`; `applied:true`, `verified:true`, `phase:"complete"`, counts |
| apply `already-migrated` | exit `0`; idempotent no-op, `applied:false`, `verified:true`, `counts.copied:0` |
| apply `no-safe-entries` (and other helper `ok:true` no-ops) | exit `0`; `applied:false`, `verified` absent/false as returned |
| apply `blocked` / `locked` / `invalid-plan` | exit `4`; `ok:false`, helper `code`, `blocked[]`/`issues[]`, `lockPath`/`journalPath` where returned |
| apply `failed` | exit `1`; `ok:false`, `resumable:true` when helper says so, `phase`, `journalPath`, `detailCode` |

The CLI never applies a plan that was not just produced from the requested source/target; there is no plan file input and no overwrite flag.

## 2. Exit codes

| Exit | Meaning |
| --- | --- |
| `0` | A plan was produced (check `status`), or apply returned a helper `ok:true` result (including `already-migrated`). |
| `1` | Execution failed after starting (helper `status:"failed"`); partial work is journaled and resumable when `resumable:true`. |
| `2` | Usage/argument refusal (including missing `--yes` or missing explicit apply paths); nothing was written. |
| `4` | Refused/blocked/locked by the helper, or invalid plan; check `code`, `blocked`, `issues`, `lockPath`, `journalPath`. |

Exit `3` is reserved for the existing already-running runtime meaning and is not used by migration. The CLI keeps the existing `EXIT_CODES` values (`ok:0, error:1, usage:2, alreadyRunning:3, refused:4`).

## 3. JSON and human output

`--json` writes one line of JSON to stdout. Both plan and apply payloads include:
`ok`, `command:"migrate-data"`, `mode:"plan"|"apply"`, `applied`, `exitCode`, `cliVersion`, `schema`, `version`, `status`, `code`, `planId`, `sourceDir`, `targetDir`, `counts`, `plan` summary (apply), and the helper fields relevant to the outcome (`phase`, `resumable`, `verified`, `detailCode`, `journalPath`, `lockPath`, `dataDir`, `excluded[]`, `blocked[]`, `issues[]`).

- Plan payload also includes `sourceKind`, `targetState`, `generatedAt`, `note` (when present), and the full safe `entries[]` manifest (`path`, `type`, `mode`, and for files `size` + `sha256`).
- Apply payload is derived from the helper execution result; `plan` is a summary `{status, planId, targetState, counts}` and `counts` uses the execution shape (`entries`, `directories`, `files`, `bytes`, `copied`, `verifiedExisting`, `excluded`).
- `cliVersion` is the existing CLI `VERSION` (`0.1.0`, matching the root package); the helper schema `version` is `1`. No package version bump was made.
- Output is a whitelist of helper metadata: paths, counts, hashes, codes and timestamps only. It never emits environment contents, file bytes, tokens, passphrases or other secret values. A default plan with an explicit data-dir env override reports the override path (`dataDir`) and only its variable name (`dataDirSource`) because that path is the plan subject; no env value beyond the plan path is included.
- Human output is a bounded summary (first 20 blocked/excluded/issue entries; `--json` has the full manifest). Success goes to stdout; plan/apply failures go to stderr. Paths shown in human summaries are JSON-quoted to keep control characters visible/safe.
- `migrate-data --help` links to this document. The global help keeps the existing compatibility/defaults text unchanged and adds a clearly labelled explicit opt-in migration section.

## 4. Safety and helper delegation

- **Single delegation point.** Only `runMigrateDataCommand` calls `planVanthorDataMigration` / `executeVanthorDataMigration`. The migration branch in `runCli` runs after flag validation and before the normal `resolveProfile`/`resolvePaths`/host/port work, so migration never touches the runtime PID/lock/log files or the normal data-dir resolution. Startup, `status`, `start`, `stop`, `restart`, `doctor`, `logs` and `help` do not call the helper.
- **No defaults changed.** `resolveDataDir`, `resolvePaths`, runtime env handling, app wiring and package defaults are untouched. `plan` with no explicit paths uses the helper's platform default source/target read-only; `plan` with an explicit `VANTHOR_DATA_DIR`/`SHALL_DATA_DIR` override returns `explicit-data-dir-in-use` and writes nothing. `--apply` never accepts those defaults.
- **Source preservation.** The helper copies safe entries into a private staging directory beside the target, verifies staged files (size/hash/mode), re-verifies the source against the manifest, atomically renames staging onto an absent/empty target, verifies the final target, and leaves the legacy source byte-for-byte untouched. The CLI does not delete, rename or overwrite source or foreign target anything.
- **Secret exclusion.** The helper's existing shall-backup secret-path denylist excludes secret-named files/directories before reading them. Excluded paths are reported by path + rule only; tests put a synthetic marker in excluded files and in env variables and prove it never reaches stdout/stderr, target, journal or plan JSON. Exclusion is by path name only: a file under an ordinary name is copied byte-for-byte to the local target even if its content looks secret; its content is never printed or put into JSON/journal metadata (VSA-F1).
- **Refusals.** Symlinked source/target/entries, special files, traversal-shaped relative names, overlapping/equal roots, filesystem roots, non-empty foreign targets, unsafe work paths and journal/staging conflicts are helper refusals with their original `ERR_*` code.
- **No destructive escape hatch.** `--force` remains a stop/restart-only option; `migrate-data` rejects it. There is no delete, overwrite, cleanup or backup flag on this command. Backup stays independent (existing backup scripts/guides) and no passphrase is read, stored or printed.
- **Boundaries.** The helper imports only Node built-ins, the local `vanthorIdentity` env-suffix classifier and the read-only shall-backup secret-path rule. This CLI path performs no network, Keychain, OAuth, signing, bundle-ID or DB operations and prints no host environment dump.

### Stale lock and partial restart behavior

The helper's work files live beside the target: `.vanthor-data-compat.<target-tag>.{journal.json,staging,lock}`.

- A lock owned by a **live PID** is refused with `status:"locked"`, `code:"ERR_MIGRATION_LOCKED"` and `lockPath` (exit `4`); the existing lock is not overwritten or removed. The CLI prints a wait-and-retry message.
- A stale lock whose recorded PID is no longer alive is reclaimed by the helper (same helper logic already covered by w705) and apply proceeds.
- An interrupted run's journal/staging is preserved and resumed by the helper. If staging exists without its journal, the result is `status:"blocked"`, `code:"ERR_STAGING_CONFLICT"`; a corrupt journal is `ERR_JOURNAL_CORRUPT`; a mismatched journal is `ERR_JOURNAL_MISMATCH`. The CLI returns exit `4`, includes `journalPath`/`phase`/`resumable` as returned, and tells the operator the work files were left in place rather than silently deleting them.
- A resumable failure returns exit `1` with `phase`, `journalPath`, `detailCode`, `resumable:true`; the operator is told to fix the condition and re-run the same explicit `--apply ... --yes` command without deleting staging/journal.

## 5. Tests and evidence

**New focused test file:** `apps/local-runtime/test/vanthor-data-cli.test.js` (6 tests) covers:

1. Global/command/topic help exposes the opt-in command, both bin names and the legacy `shall-control-center` alias still work, `--version` output is unchanged.
2. Explicit `--plan`, default (no flag) plan, fresh default-home plan, default legacy->canonical plan and data-dir-override plan: all read-only (full content+mode+mtime tree snapshots), structured JSON, safe manifest, secret env/file markers absent, no target creation.
3. Invalid/ambiguous/unconfirmed arguments: missing `--yes`, missing/partial explicit paths, `--plan --apply`, `--yes` without apply, relative/tilde paths, `--force`, `--port`, extra positional and empty value all exit `2` with safe JSON and zero filesystem effects.
4. Confirmed apply: verified copy with content/mode parity, secret paths excluded, exact safe target tree, source snapshot unchanged, journal complete, second apply is `already-migrated` with target/source unchanged, no synthetic secret in stdout/stderr/journal.
5. Foreign non-empty target (`ERR_TARGET_NOT_EMPTY`) untouched; symlinked source root and symlink entry (`ERR_SYMLINK_REFUSED`); traversal-shaped relative name (`ERR_TRAVERSAL_REFUSED`) — all exit `4` with helper codes and safe output.
6. Live lock refusal (`ERR_MIGRATION_LOCKED`, lockPath, untouched lock/target), dead-PID stale lock reclaimed and migrated, staging conflict (`ERR_STAGING_CONFLICT`) with JSON + human error summary and preserved staging, corrupt journal (`ERR_JOURNAL_CORRUPT`) untouched.

**Required verification command (run from the worker worktree):**

```bash
node --test apps/local-runtime/test/vanthor-data-cli.test.js apps/local-runtime/test/ops-cli.test.js apps/local-runtime/test/vanthor-data-compat.test.js apps/local-runtime/test/vanthor-runtime-identity.test.js
```

**Result:** 55 / 55 pass, 0 fail (new CLI tests 6/6; existing `ops-cli.test.js` 6/6; `vanthor-data-compat.test.js` 30/30; `vanthor-runtime-identity.test.js` 13/13). The worktree initially had no `node_modules`; local untracked relative symlinks under ignored `node_modules/@shall` to this worktree's workspace packages were created to let the pre-existing `ops-cli.test.js` start the local runtime. No install, network or package download was used; those symlinks are ignored and not committed.

**Hygiene evidence:** `node scripts/secret-scan.mjs` → `secret scan passed: 2517 tracked text files, 0 findings (current tree only)`; `git diff --check` → clean.

**Not done:** no full L4 pipeline, no live/default-home migration against real user data, no push/PR/merge, no runtime wiring, no automatic migration, no backup creation, no `docs/guides/OPERATIONS_CLI.md` edit (outside the assigned file scope; CLI `migrate-data --help` points here, and the integrator may add an operations-guide cross-reference separately). No new data-dir defaults and no migration of secret stores.
