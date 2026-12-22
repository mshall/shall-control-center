# V6.4 A09 (remaining) — per-execution credentials / OS environment isolation — handoff

**Worker:** w176-exec-env · **Branch:** `swarm/v64-exec-env` · **Worktree:** `.worktrees/worker-176-exec-env`
**Base:** `064b8f5` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED (real auth-gated `createApp` + loopback test IdP + temp SQLite through migration 0065). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-exec-env`.

## 1. Outcome

Shared / non-owner executions no longer inherit the runtime owner's OS process environment. The
engine's real child-process paths (provider CLI runner, coding-agent command/verification runner,
git evidence/snapshot git calls) now receive an explicit per-execution environment built from an
allow-list policy:

- **isolated (default)** — only non-credential locale/terminal hints are copied. `HOME`, `TMPDIR`,
  `TMP`, `TEMP` and the XDG config/cache/data/state directories point at a deterministic
  per-execution directory (`<tempRoot>/exec-<sha256-24>/home|tmp`); `PATH` is filtered to trusted
  system directories (owner-home and arbitrary user dirs removed); `GIT_CONFIG_NOSYSTEM=1`,
  `GIT_TERMINAL_PROMPT=0`, a temp `GIT_CONFIG_GLOBAL` and `CI=1` are set. Every `SHALL_*`,
  provider/token/cloud credential, SSH agent (`SSH_AUTH_SOCK`), shell startup hook
  (`BASH_ENV`, `ENV`, `ZDOTDIR`), `NODE_OPTIONS`/`NODE_PATH`, `npm_config_*`/`NPM_TOKEN` and any
  other host variable is dropped because the policy is an allow-list, not a credential block-list.
- **legacy (explicit owner-only)** — an exact copy of the parent environment. The runtime passes
  this only for the verified instance owner, and for the auth-unconfigured legacy runtime whose
  initiator is always the bootstrap owner. `defaultRunner` keeps its pre-existing owner
  `EXTRA_PATH` (for legacy only); the coding agent and git evidence paths see exactly the env
  they saw before.
- `cwd` is still only `resolveExecutionDirectory()`'s authorized repository/worktree directory.
  The environment policy never accepts or computes a cwd; both app paths pass `target.directory`
  to the runner/agent (asserted in the new tests).
- Secret values are never logged or persisted. The `environment` object goes only to the runner
  seam; the audit/checkpoint/summary payloads are unchanged, and the new tests assert no sentinel
  value or per-execution path appears in audit events, checkpoints or prompt steps.

## 2. Scope files

| File | Change |
|---|---|
| `packages/shall-execute/src/executionEnvironment.js` | **NEW** pure `buildExecutionEnvironment(context, options)` + `ensureExecutionEnvironment(environment)`, `EXECUTION_ENVIRONMENT_MODES`; no I/O in the builder. |
| `packages/shall-execute/src/index.js` | Re-exports the new module. `ExecutionService` constructor takes additive 4th `{ environmentTempRoot }`; `dispatch` builds/ensures the environment before persisting the context (Gate 6), passes `environment` to the runner (new additive arg) and `env` to `collectGitEvidence`. `defaultRunner` accepts `context`/`environment` and spawns with the policy env (context without env still defaults to isolated; contextless internal calls keep the old owner PATH). `collectGitEvidence(directory, { env })`. |
| `packages/shall-execute/src/codingAgent.js` | `LocalCodingAgent.run({ ..., environment })` threads the policy env into `runAllowedCommand` (tool + verification commands), `captureWorkspaceSnapshot` (before/after git), and ensures the isolated HOME/TMPDIR exist. `runAllowedCommand(argv, { ..., env })`; `captureWorkspaceSnapshot(directory, { env })`. Without `env` the previous `process.env` behaviour is unchanged (other callers/tests). |
| `apps/local-runtime/src/app.js` | Import `buildExecutionEnvironment`. `ExecutionService` gets `environmentTempRoot: <dataDir>/execution-env`. Direct route passes `environmentMode: authenticatedNonOwner ? 'isolated' : 'legacy'`; prompt worker derives `runInitiatorId === bootstrap.owner.id ? 'legacy' : 'isolated'`, passes it to `executor.dispatch` (provider CLI) and passes `buildExecutionEnvironment(ctx, ...)` into `agent.run` (local coding agent). |
| `apps/local-runtime/test/v64-exec-env.test.js` | **NEW** — 4 tests (see §4). |
| `docs/implementation/workstreams/v64-exec-env.md` | This handoff. |

**Not changed:** v3 client/style, migrations/schema, package indexes, lockfile, dependencies,
worktree creation/release, scheduler, context factory, auth/authorization, `v64-exec-isolation.md`,
`v64-execute-share.md`, any other package. `node_modules` was installed locally in the worktree
with `npm ci --ignore-scripts --no-audit --no-fund` (git-ignored, not in the diff) so `@shall/*`
resolves to this branch's sources. A suite-generated report file
`reports/evidence/v64-app-bundle-updater-2026-12-22.json` was restored and is not in the diff.

## 3. API / wiring contract

```text
buildExecutionEnvironment(context, {
  baseEnv = process.env, mode = 'isolated' | 'legacy', tempRoot = os.tmpdir(), platform = process.platform,
}) -> { mode, env: Record<string,string>, home: string|null, tmp: string|null, digest: string|null }
ensureExecutionEnvironment(environment) -> environment   // mkdir 0700 HOME/TMPDIR for isolated only
```

- Pure: the builder does not read/mutate `process.env` when `baseEnv` is supplied, does not create
  directories and ignores all context fields except `executionId`/`contextHash`/`projectId` for a
  hashed directory name (a traversal-shaped id cannot escape `tempRoot`). Unknown mode or missing
  `executionId` throws.
- Runtime callers: `ExecutionService.dispatch({ ..., environmentMode })` (default **isolated** for
  any direct library caller); runner receives `{ provider, prompt, cwd, timeoutMs, signal, context,
  environment }`. Runner interface stays backward compatible (additive field).
- `defaultRunner` uses a supplied `environment` when present; otherwise a supplied `context` still
  builds isolated mode (never host env); only a contextless call falls back to the old copy of
  `process.env` for internal/test usage. Legacy mode keeps the old `EXTRA_PATH` prepend.
- `LocalCodingAgent.run` accepts `environment`; its exported `runAllowedCommand` accepts `env`.
  `collectGitEvidence(directory, { env })` and `captureWorkspaceSnapshot(directory, { env })` use
  the same env for their `git` spawns.
- `ExecutionService` constructor option `{ environmentTempRoot }`; app passes
  `join(runtimeDataDir, 'execution-env')`. Direct library callers without it use `os.tmpdir()/exec-*`.
- Owner decision is server-side only: direct route `authIsInstanceOwner` / `authenticatedNonOwner`;
  prompt worker compares the immutable context's `initiatingUserId` with `bootstrap.owner.id`.
  No request body field can select `legacy`, the temp root, env names or env values.

## 4. Tests (`apps/local-runtime/test/v64-exec-env.test.js`)

Real auth-gated `createApp`, temp SQLite migrations through **0065**, loopback test IdP for owner A
and same-tenant B (own org, no membership in A's org), an explicit `['read','write','execute']`
workspace share for B, deterministic injected runner / fake coding agent. No provider CLI/model
call or network. Every test restores the host sentinel env it sets.

| # | Test | Assertions |
|---|---|---|
| 1 | `buildExecutionEnvironment` pure policy | allow-list `env` excludes all sentinel credential/SSH/cloud/shell-hook/NODE_OPTIONS/npm/XDG-hook keys; temp HOME/TMPDIR under `tempRoot`, distinct, deterministic per executionId and different for another; traversal-shaped ids stay inside `tempRoot`; owner HOME and owner-home PATH dirs removed; `CI`, git no-prompt/no-system-config; context cannot inject env; baseEnv unmutated; no directories created by the pure builder; explicit legacy copy equals baseEnv and keeps sentinels; invalid mode/missing id throw; `ensureExecutionEnvironment` creates 0700 dirs. |
| 2 | real spawn sites | `defaultRunner` with isolated env spawns a probe script that writes only env variable names: HOME = per-execution temp home, no `W176_OWNER_SENTINEL`, `OPENAI_API_KEY`, `SSH_AUTH_SOCK`, `AWS_SECRET_ACCESS_KEY`, `NODE_OPTIONS`, `BASH_ENV`, no sentinel values anywhere; legacy mode keeps the sentinel names and owner HOME. `runAllowedCommand(['node','--test'])` with isolated env runs a fixture test that records env names: HOME temp, no secrets, CI present. |
| 3 | shared B vs owner direct execute route | Owner baseline `POST /api/v1/execute/:id` gets runner `environment.mode='legacy'`, inherited sentinel/owner HOME. After B's execute share: B gets 200 `completed`, runner `context.initiatingUserId=B`, `cwd=repoDir`, `environment.mode='isolated'`; `HOME`/`TMPDIR` under `<dataDir>/execution-env`, != owner HOME, dirs exist 0700; PATH has no owner HOME; all host sentinels (including `SHALL_*`, SSH/cloud/provider tokens) absent from child env and `JSON.stringify(environment)`; audit/checkpoint rows contain no sentinel value and no per-execution path; git evidence (`branch=main`, rev) still collected with scrubbed env. |
| 4 | shared B scheduled prompt → local coding agent | B creates an execute-mode prompt under the share; scheduler claims it; fake coding agent captures its input: `directory=repoDir`, `environment.mode='isolated'`, all host sentinel keys absent, temp HOME inside data dir, XDG under temp HOME, CI set; prompt settles `completed`; no sentinel value in `prompt_runs`, checkpoints or audit events. |

## 5. Verification evidence (this worktree, base `064b8f5`)

- `node --check` on `app.js`, `context.js` (untouched), `codingAgent.js`, `index.js`,
  `executionEnvironment.js`, new + edited tests → pass.
- `node --test --test-concurrency=1 apps/local-runtime/test/v64-exec-env.test.js` →
  **4 tests · 4 pass · 0 fail · 0 skipped**.
- `node --test --test-concurrency=1 packages/shall-execute/test/*.test.js` →
  **89 tests · 88 pass · 0 fail · 1 skipped** (pre-existing optional skip).
- Related runtime set `v64-execute-share`, `v64-exec-isolation`, `safety`, `worktree-api` →
  **20 tests · 20 pass · 0 fail · 0 skipped** (after worktree-local `npm ci`).
- `node scripts/secret-scan.mjs` → **passed: 1123 tracked text files, 0 findings**.
- `npm test` (root, all workspaces, final run) → **1953 tests · 1927 pass · 0 fail · 26 skipped ·
  exit 0** — log `/tmp/w176-root-test-final.log`; new 4 tests are included in that log; the only
  worktree mutation from the suite (generated report JSON) was restored. Skips are the pre-existing
  opt-in/packaged/live-browser/optional-dependency skips.
- Commit: scoped commit on `swarm/v64-exec-env` (`git log -1`; SHA in the Lead completion message).
  No merge, no push, no edit outside the worktree.

## 6. Limits / honest non-claims

- **Environment isolation, not an OS sandbox.** A child runs as the same OS user and can still use
  absolute filesystem paths, network sockets allowed by policy, process inspection, or macOS
  Keychain items reachable by that OS user. This change removes inherited credentials/config from
  the child environment and gives it a fresh HOME/TMPDIR; it does not add filesystem namespaces,
  seccomp, per-user OS accounts or Keychain access control. The existing `executionPolicy.network` /
  classification gates are unchanged.
- **Shared provider CLI runs will usually have no provider credentials.** Provider CLI auth lives
  in the owner's HOME (`~/.codex`, `~/.claude`, ...) and owner-installed CLI directories are often
  below the owner HOME; isolated mode points HOME elsewhere and drops owner-home PATH entries, so
  provider eligibility in the DB is still instance-level while the spawned CLI may fail to
  authenticate. That is an intentional fail-safe for isolation; a real per-user provider
  credential vault/sandbox is still out of scope. Owner/legacy runs keep using the owner's
  credentials exactly as before.
- **In-process model clients are unchanged.** `ollamaCodingModel` (fetch) and runtime model
  routing use the runtime's registered endpoint/config, not a child environment; per-user model
  credentials/endpoints are not added. The local coding agent's **child commands** are isolated
  (via `runAllowedCommand`/snapshot env); its HTTP model call is still instance-level.
- **No cleanup of per-execution temp dirs.** `dataDir/execution-env/exec-<digest>/home|tmp` are
  created 0700 and persist until manually/OS-cleaned; this is a bounded-lifetime policy gap, not a
  credential leak (they contain only what the child writes during that execution). Deleting after
  a run could race detached provider processes.
- **Legacy owner behavior is deliberately preserved** (explicit `legacy` mode copies the host env
  and keeps the existing owner `EXTRA_PATH`). The runtime still runs as the owner OS user for owner
  executions; only shared/non-owner executions get the isolated policy. Auth-unconfigured runtime
  is always the bootstrap owner → legacy.
- **Worktree management/admin paths** (`createIsolatedWorktree`, worktree release, engine host
  probes, app-level git calls outside the execution path) were not changed and do not consume an
  execution context; they remain trusted owner-side operations. The execution dispatch and
  coding-agent path cwd is still the authorized repository/worktree from
  `resolveExecutionDirectory()`; the environment builder does not pick a cwd.
- **No schema/DB migration**, no new persisted columns, no UI, no client/style changes; the
  environment object is ephemeral and never persisted. No per-user budgets/permissions change
  here (see `v64-exec-isolation.md` for A09 attribution/budget limits).
- **Loopback IdP + stub runner/fake agent only** — no live Google sign-in, no real provider/model
  call, no production data.
