# Worktree Operations — Isolated Agent Workspaces

Safe git worktree lifecycle for agent execution. The helpers live in
`packages/shall-execute/src/worktrees.js` (exported by the integrator from
`@shall/shall-execute`) and operate on the existing canonical tables:

- `repositories(id, project_id, local_path, default_branch, ...)` — primary checkout
- `worktrees(id, repository_id, path, branch, state, created_by_agent_id, created_at, released_at)`

No migration is required and no existing file is modified by this module.

## Enforced safety properties

| Control | Behaviour |
| --- | --- |
| Repository validation | `repositoryId` must exist in `repositories`; `local_path` must exist, be a directory, be inside a git working tree (`rev-parse --is-inside-work-tree`), and be the top-level root (`rev-parse --show-toplevel`). Subdirectories, bare paths and plain directories are refused. |
| Branch policy | A **new** branch is created (`worktree add -b`); an existing branch is never reused or reset. `main` and `master` are always refused. When the repository is the running source checkout (`sourceRoot`), its `default_branch` is refused as well. Names are checked in JS and with `git check-ref-format --branch`; names starting with `-`, `HEAD`, `refs/...`, `@{...}`, whitespace or `..` are rejected. `--no-track` means no upstream is configured. |
| Base commit | `baseRef` (default `HEAD`) is resolved to an explicit commit SHA (`<baseRef>^{commit}`) before use; the new branch starts at that commit and the source branch never moves. |
| Path policy | Default: `<root>/<repositoryId>/<id>`, where `<root>` is the `worktreeRoot` option → `SHALL_WORKTREE_ROOT` → OS app-support dir (macOS: `~/Library/Application Support/shall-control-center/worktrees`). An explicit `path` must be absolute. The canonicalised path must not be equal to or inside the repository root or the running source checkout, must not exist, and must not already be recorded in `worktrees` (released rows keep their path reserved by the schema's `UNIQUE(path)`). |
| Duplicate attempts | Refused before touching git: an active row for the same repository+branch (`worktree/active-exists`) or an existing branch in git (`worktree/branch-exists`). |
| Git execution | `execFile('git', ['-C', cwd, ...argv])` only — no shell, no interpolated command strings. `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, default timeout 30 s (`timeoutMs` option). No fetch/push/merge/rebase is ever run. |
| Failure rollback | On a failed `git worktree add`, only what this call created is removed: the target path (it did not exist before), parent directories created by this call (non-recursive `rmdir`), and the new branch only while it still points at the exact base commit. A clear `WorktreeError` is thrown and no `worktrees` row is saved. |
| Source checkout untouched | `git worktree add` only adds git metadata (`.git/worktrees/<name>`) and a new `refs/heads/<branch>` in the repository; the primary checkout's branch, HEAD and working files are never checked out, moved or edited. Tests assert the source status stays empty and the branch list only gains the new branch. |
| Soft release | `releaseWorktree` inspects `git status --porcelain=v1 --untracked-files=normal`; dirty (modified, staged or untracked) worktrees are refused with `worktree/dirty` unless `force: true`. It then runs `git worktree remove` (`--force` appended only when `force: true`) and flips the row to `state='released'`, `released_at=<UTC>`. The row — id, path, branch, creator, created_at — is preserved as evidence. |
| Branch deletion | Opt-in only (`deleteBranch: true`), runs `git branch -d`, or `git branch -D` when `force: true`. No branch is deleted by default; `main`, `master` and the repository default branch are never deleted. If `-d` refuses an unmerged branch the worktree is already released and the call throws `worktree/branch-delete-failed`; a follow-up call with `force: true, deleteBranch: true` deletes it. |
| Never delete the repository root | Release refuses when the row's path is the repository root (`worktree/refuse-repository-root`), the running source checkout (`worktree/refuse-source-root`), or any existing directory git does not list as a linked worktree (`worktree/not-registered`). Only paths returned by `git worktree list --porcelain` can be removed. |
| Stale rows | If the linked-worktree directory is already gone, git's stale metadata is removed with `git worktree remove` and the row is soft-released. If both directory and git metadata are gone, the row is just marked released. |
| Idempotent release | Calling `releaseWorktree` again on a released row returns the preserved row; with `deleteBranch: true` it still attempts the (guarded) branch deletion. |

`force: true` discards uncommitted tracked and untracked changes at the
worktree path — it is irreversible. Locked worktrees are not auto-unlocked;
`git worktree remove` fails and the error is reported.

## API

```js
// Relative path inside this repo; after the integrator re-exports it, the same
// exports are available from '@shall/shall-execute'.
import {
  createIsolatedWorktree, releaseWorktree, listWorktrees, getWorktree, WorktreeError,
} from './packages/shall-execute/src/worktrees.js';
```

| Export | Kind | Result |
| --- | --- | --- |
| `createIsolatedWorktree(db, options)` | async | the new active `worktrees` row |
| `listWorktrees(db, repositoryId?, { state? }?)` | sync | `worktrees` rows in creation order (all, or filtered) |
| `getWorktree(db, id)` | sync | the row, or `null` |
| `releaseWorktree(db, worktreeId, { force?, deleteBranch?, timeoutMs? })` | async | the released (preserved) row |
| `WorktreeError` | class | `code`, `message`, optional `details` and `cause` |

### `createIsolatedWorktree(db, options)`

| Option | Default | Meaning |
| --- | --- | --- |
| `repositoryId` | — (required) | `repositories.id` |
| `branch` | — (required) | new feature/review branch; `main`/`master` refused |
| `agentId` | `null` | stored in `created_by_agent_id` |
| `baseRef` | `'HEAD'` | local commit-ish the new branch starts at |
| `path` | generated | absolute target path (outside all checkouts, must not exist) |
| `worktreeRoot` | `SHALL_WORKTREE_ROOT` → app-support dir | parent root for generated paths |
| `sourceRoot` | `SHALL_SOURCE_ROOT` → the checkout containing this module | running source checkout to protect; equal repository root ⇒ self-development rules |
| `timeoutMs` | `30000` | per-git-invocation timeout |

Generated ids are `wt_<12 hex>`; the default path is
`<worktreeRoot>/<sanitized repositoryId>/<id>`. Repository ids are sanitized to
`[A-Za-z0-9_-]` for the directory name. The stored `path` is the canonical
(`realpath`) path so it matches `resolveExecutionDirectory`.

`createIsolatedWorktree` is **async** (it awaits `execFile`). Duplicate creation
is rejected, not silently returned: `worktree/active-exists` (active row for the
same repo+branch) or `worktree/branch-exists` (git branch already exists).

### Error codes

`worktree/invalid-argument`, `worktree/invalid-path`, `worktree/repository-not-found`,
`worktree/repository-invalid`, `worktree/repository-missing`,
`worktree/repository-not-git`, `worktree/repository-not-root`,
`worktree/branch-forbidden`, `worktree/branch-invalid`,
`worktree/branch-exists`, `worktree/active-exists`, `worktree/base-ref-invalid`,
`worktree/path-inside-source`, `worktree/path-exists`, `worktree/path-recorded`,
`worktree/path-conflict`, `worktree/path-create-failed`, `worktree/git-unavailable`,
`worktree/git-timeout`, `worktree/git-add-failed`, `worktree/register-failed`,
`worktree/git-failed`, `worktree/not-found`, `worktree/not-registered`,
`worktree/dirty`, `worktree/status-failed`, `worktree/remove-failed`,
`worktree/refuse-repository-root`, `worktree/refuse-source-root`,
`worktree/path-invalid`, `worktree/branch-protected`,
`worktree/branch-delete-failed`.

`worktree/dirty` carries `error.details.count` and
`error.details.changedFiles` (`git status --porcelain` lines, capped at 50).

## CLI

`scripts/worktree.mjs` wraps the module; it opens the canonical database
(`--db <path>`, or `--data-dir <dir>`; default: the app data directory), never
migrates it, prints JSON, and does not use a shell.

```bash
node scripts/worktree.mjs create --repository r1 --branch feature/alpha --agent agent-7
node scripts/worktree.mjs list --repository r1 --state active
node scripts/worktree.mjs get wt_0123456789ab
node scripts/worktree.mjs release wt_0123456789ab              # clean check, row preserved
node scripts/worktree.mjs release wt_0123456789ab --force      # discard dirty changes
node scripts/worktree.mjs release wt_0123456789ab --force --delete-branch
```

Useful options: `--base <ref>`, `--worktree-root <dir>`, `--path <abs>`,
`--source-root <dir>`, `--timeout-ms <n>`. Errors print
`<code>: <message>` on stderr and exit non-zero.

## Integration notes

- The integrator adds `export * from './worktrees.js';` to
  `packages/shall-execute/src/index.js`; this module is standalone otherwise.
- Rows are directly consumable by `createExecutionContext({ worktreeId })` and
  `resolveExecutionDirectory`: only rows with `state='active'` are accepted
  there, so a released row automatically stops authorizing execution.
- `listWorktrees` accepts an optional third argument `{ state }` in addition
  to the `repositoryId` filter for CLI/UI use.
- No audit row is written; the preserved `worktrees` row (state, timestamps,
  path, branch, creator) is the lifecycle evidence, and git metadata/branches
  remain in the repository unless explicitly deleted.

## Verification

```bash
node --test packages/shall-execute/test/worktrees.test.js
```

The suite uses only temporary git repositories and temporary worktree roots (no
network). It covers: create/list/get, default and explicit paths, `baseRef`,
`SHALL_WORKTREE_ROOT`, self-development `sourceRoot`, duplicate and
existing-branch rejection, invalid branch/repo/path rejection with no side
effects, clean soft release, dirty refusal, forced release, explicit branch
deletion (`-d` failure on unmerged work, `-D` only with force), protected
branch refusal, repository-root/unregistered-directory refusal, stale-row
cleanup, rollback after a forced `git worktree add` failure, and an assertion
that the source checkout stays on its branch with a clean status and unchanged
files.

## Non-goals and caveats

- No network: `baseRef` must already exist locally; no fetch of remote refs.
- No merge, rebase, cherry-pick, push, PR creation, stash or conflict handling.
- A released row keeps its `path` (schema `UNIQUE(path)`), so recreating at the
  same path is refused with `worktree/path-recorded`; let the module generate a
  new id/path.
- `git branch -d` uses git's merge check against the primary checkout's HEAD
  (no upstream is configured). Unmerged branches need `force: true` (`-D`).
- A timeout kills git; filesystem remnants are rolled back on a best-effort
  basis using the same attribution rules above.
- Worktrees locked with `git worktree lock` are not modified; release reports
  the git failure instead.
- On non-macOS platforms the default root follows the platform app-data dir
  (Windows `%LOCALAPPDATA%`, Linux `$XDG_DATA_HOME`).
