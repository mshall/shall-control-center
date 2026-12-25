# Local pipeline (L0–L4)

Reproducible, dependency-free local checks for Vanthor. Every level is one command, reuses the repository's CI building blocks, and never claims a skipped or missing check as verified.

**Local-only rules for this workflow:** no push/PR/merge/fetch/dispatch, no remote writes, no credentials, no live devices, no network changes, zero spend. **Keychain STOP:** do not run the full macOS/Keychain suite here. Native-only cases (Keychain vault, native host/menu bar/notifications, DMG signing, update signing) need real macOS and are never covered by the Linux container level.

## One command per level

| Level | One command | Purpose |
| --- | --- | --- |
| L0 | `npm run local:l0` | Fast syntax, manifest JSON, workflow trigger validator (if present), secret scan, advisory privacy scan, blocking legacy-brand guard (when present) |
| L1 | `npm run local:l1 -- --test-files apps/local-runtime/test/<target>.test.js` | Targeted/affected unit tests selected explicitly |
| L2 | `npm run local:l2 -- --test-files apps/local-runtime/test/<target>.test.js` | Per-worker module/contract tests inside your linked worktree with per-run isolated HOME/data/state |
| L3 | `npm run local:l3 -- --sha "$(git rev-parse HEAD)" --since <base-sha>` | Combined local batch against the integrated SHA: security, targeted tests, temp-DB migrations, available build script, browser E2E only with prerequisites |
| L4 | `npm run local:l4 -- --plan` | Clean disposable Linux container plan (pinned Node 24, full regression, packaging smoke, Playwright); plan-only by default |

Direct equivalents:

```bash
node scripts/local/pipeline.mjs L0
node scripts/local/pipeline.mjs L1 --test-files apps/local-runtime/test/<target>.test.js
node scripts/local/pipeline.mjs L2 --test-files apps/local-runtime/test/<target>.test.js
node scripts/local/pipeline.mjs L3 --sha "$(git rev-parse HEAD)" --since <base-sha>
node scripts/local/pipeline.mjs L4 --plan
node scripts/local/pipeline.mjs L4 --plan --budget-seconds 3600   # optional local-only L4 wall budget (60..7200; default 900)
node scripts/local/security-scan.mjs --json
```

Add `--json` to any level for the machine-readable report (`schema: shall.local-pipeline.v1`). Without `--json` a human summary is printed to stdout; child-command output is forwarded to stderr. `node scripts/local/pipeline.mjs --list` lists levels; `--help` prints the full option list.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | All requested applicable checks passed, or an L4 plan was emitted |
| `1` | A check failed |
| `2` | Usage error, invalid selection, or guard refusal (glob without opt-in, main checkout for L2, SHA mismatch, dirty tree with `--sha`) |
| `3` | **Not verified** — a requested check was skipped or a prerequisite is missing (never treated as passed) |

L4 `--plan` exits `0` with `status: "plan-only"`, `executed: false`, `verified: false` and a list of missing prerequisites when something is unavailable. Plan output is not verification.

## L0 — fast checks (default safe)

- `node --check` on repo JS under `scripts/` plus working-tree/new JS files. Pass `--files <js>` or `--since <sha>` to check changed/new JS files instead (combine both to union).
- JSON syntax for `package.json`, `package-lock.json`, `.github/ci-budget.json` and workspace `package.json` manifests.
- Workflow trigger validator: **additive detection** — if `scripts/ci/verify-workflow-triggers.mjs` exists it is run (`node scripts/ci/verify-workflow-triggers.mjs`). If absent it is recorded in `missingPrerequisites` + `skips` and L0 is **not verified** (exit `3`). This pipeline never edits workflows or the validator.
- Blocking: `node scripts/secret-scan.mjs`.
- Blocking when present: `node scripts/branding/check-legacy-branding.mjs --json`. Exit `0` (no unallowed legacy-brand findings; reviewed allowlisted findings may remain) passes and adds `branding-guard` to `verifiedChecks`. Exit `1` (unallowed findings) and exit `2` (invalid, expired or unreadable allowlist) are L0 failures (`report.failures` carries `stepId: "branding-guard"` and the guard exit code). `report.brandGuard` exposes `status` (`clean|findings|error|unavailable`) and the findings/allowlist counts. A minimal/external fixture repository without the guard records a non-blocking skip (never verified); the production repository ships the guard, so there L0 is blocking. `--no-privacy` never disables this gate.
- Advisory: `node scripts/privacy-scan.mjs --json --no-gh` (current tree only, no GitHub lookup). Its pre-existing personal-path, identity, manual-review and other findings are reported with counts and exit code but are **advisory, never a clean bill**. Use `--no-privacy` to skip for speed (recorded as a non-blocking skip).
- Lint/format/type checks run only when the root `package.json` actually defines `lint`, `lint:local`, `format:check`, `format`, `typecheck`, `typecheck:local`, `types` or `check:types` scripts. This repository currently defines none: they appear under `notApplicable` and are not counted as verified. No external dependencies are installed or required.

`--no-privacy` is the fast path (typically a few seconds); the default L0 includes the privacy scan.

## L1 — targeted unit tests

Selection is explicit:

```bash
node scripts/local/pipeline.mjs L1 --test-files apps/local-runtime/test/one.test.js apps/local-runtime/test/two.test.js
node scripts/local/pipeline.mjs L1 --files apps/local-runtime/test/one.test.js
node scripts/local/pipeline.mjs L1 --since 746928e143607aef4ffc38334b93ff5920a5c324
```

- `--since <sha>` selects existing changed/new JS test files from `git diff <sha>...HEAD`, the working tree vs `<sha>`, and untracked files.
- Test selectors must be existing `*.test.js|*.test.mjs|*.test.cjs` files (or `*.spec.*`) inside the worktree.
- **No full suite by default.** No selection → exit `2` with zero commands run. Globs/full-suite patterns are refused (exit `2`) unless `--allow-glob` is passed explicitly. Directories and non-test files are refused.
- Runs `node --test --test-concurrency=1 --test-timeout=120000 <selected tests>` (default concurrency 1; max 2 unless `--allow-heavy-concurrency` raises the cap to 4).

## L2 — per-worker module/contract integration

Same explicit selection as L1. L2 adds worktree isolation:

- It must run from a **linked git worktree** on a non-`main`/`master` branch. The main checkout is refused with exit `2`; `--worktree <dir>` targets another linked worktree. It never changes the main checkout.
- Every test run gets a throwaway `HOME`, `TMPDIR`/`TMP`/`TEMP`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`, `SHALL_DATA_DIR`, `SHALL_STATE_DIR`, plus `SHALL_LOCAL_PIPELINE_ISOLATION=1` and `SHALL_KEYCHAIN_VAULT_TEST=0`. Common credential variable names are removed from the child env. No shared profiles or shared databases are used.
- Defaults stay conservative: `--test-concurrency=1`, `--test-timeout=120000`. The temp directory is deleted afterwards unless `--keep-temp` is given.

L2 does not copy the repository: it is the caller's dedicated linked worktree, with per-run temp state. Do not run it from the primary checkout.

## L3 — combined local batch

Default steps (compose with `--steps security,tests,migrations,build,browser`; only listed steps are requested):

1. **security** — `node scripts/local/security-scan.mjs --json` (the wrapper below; default history depth 50, no network, no `npm audit` unless `--audit` is passed). `--history=N|all` / `--no-history` override it.
2. **tests** — the selected non-browser tests run via the shared CI budget wrapper when present:
   `node scripts/ci/run-budgeted-tests.mjs -- node --test --test-concurrency=2 --test-timeout=120000 <selected tests>`
   (default concurrency 2 in L3; same flags as `.github/ci-budget.json`). Tests named `*browser*`, `*e2e*`, `*playwright*` or `*live-ui*` are routed to the browser step instead.
3. **migrations** — imports `packages/shall-store/src/migrate.js` and calls its `openStore(<temp db>)` + `migrate(db)` against a database file inside the run's throwaway directory. It never runs `npm run migrate` and never touches the default data DB.
4. **build** — runs `npm run` only when the root `package.json` defines `build`, `build:local`, `package` or `package:local`; otherwise the step is `notApplicable` (not verified, no failure).
5. **browser** — runs only selected `--browser-test-files` or selected tests whose basename looks like browser/E2E. **Before running anything** it requires both a Chromium executable (`SHALL_CHROME_PATH`/`CHROME_PATH`, or standard Linux/macOS Chrome/Chromium paths) and a resolvable `playwright-core` (`node_modules/playwright-core` or `SHALL_PLAYWRIGHT_CORE_PATH`). If either is missing, the candidates are not run: both prerequisites are reported, a `browser-e2e` skip is recorded and the result is exit `3` (**not verified**). If a browser/E2E test is selected but the browser step is not requested, it is skipped with blocking exit `3` rather than run without checks.

Browser prerequisite detection can be overridden explicitly for a run with `--chromium <path>` and `--playwright-core <dir>` (L3 only; both are checked for existence and a missing value means missing prerequisite).

Use `--sha <integrated-sha>` to assert current HEAD; it also requires a clean working tree (use `--allow-dirty` only to record a dirty, non-authoritative run). `--since <base-sha>` picks changed tests. With default steps and no test selection the batch is **not verified** (exit `3`) — nothing is run implicitly. Tests write no live operations and resolve no external providers.

## L4 — clean disposable Linux container (plan by default)

```bash
node scripts/local/pipeline.mjs L4 --plan --json    # default is already --plan
node scripts/local/pipeline.mjs L4 --plan --budget-seconds 3600 --json
L4_BUDGET_SECONDS=3600 node scripts/local/pipeline.mjs L4 --plan --json
```

`--plan` **never** clones, builds an image, launches a container or runs the full suite. It only probes container-engine availability (`docker info`/`podman info`, 5s timeout) and emits a validated command plan with prerequisites. No heavy Docker/VM suite is executed by this repository task.

**Local L4 wall budget (adjustable, local-only):** `--budget-seconds <n>` (or `L4_BUDGET_SECONDS=<n>`) sets the wall-clock budget for the L4 full regression. It defaults to **900** (the CI value), accepts integers **60..7200** inclusive, and precedence is **flag > env > default**. The value is passed on the container run as `-e CI_TEST_BUDGET_SECONDS=<n>` (the same env var the CI workflow sets to 900) and is recorded as `budgetSeconds` in the report (`report.budgetSeconds`, `report.resources.budgetSeconds`, `report.plan.budgetSeconds`) with `budget.source` = `flag|env|default`. Invalid/non-integer/out-of-range flags or `L4_BUDGET_SECONDS` values exit `2` as a usage error **before** any docker build/run. This knob only changes the local disposable L4 container; `.github/workflows/ci.yml` and `.github/ci-budget.json` stay at 900 and no gate is weakened (same full test globs, one container, non-root node user, `--network none`, CPU/memory/pids caps). Directly running the container script without the env var keeps 900; an invalid `CI_TEST_BUDGET_SECONDS` inside the container exits 2.

The plan targets the same Node major as CI (`node-version: 24`) and a fresh checkout of the integrated SHA:

- clean disposable checkout: local `git clone --no-hardlinks --no-checkout` into a temp dir at HEAD (no worktree metadata written to the caller), then **`git checkout -B l4-candidate <sha>`** — a local **non-detached** branch at the exact SHA (a detached HEAD fails R01/build-source-manifest tests with `detached-head: no current branch`). The plan asserts `rev-parse HEAD == <sha>`, `symbolic-ref --quiet --short HEAD == l4-candidate` and an empty `git status --porcelain`. The branch exists only in the temp clone and disappears with it;
- submodules are intentionally **not** initialized: the plan has no `git submodule update` / `--recurse-submodules` (no extra network). `vendor/cezar` stays a gitlink; R01 excludes gitlinks from its source manifest and tests requiring it skip when it is uninitialized;
- `scripts/local/l4.Dockerfile` → `FROM node:24-bookworm`; **`WORKDIR /shall-control-center`** (not `/work`, whose substring leaks into help-package metadata prose); `ENV HOME=/home/node`, `ENV PLAYWRIGHT_BROWSERS_PATH=/home/node/.cache/ms-playwright`; `COPY --chown=node:node . .`; as root during build only: `apt-get install … lsof`, `npm ci --ignore-scripts --no-audit --no-fund`, `mkdir -p "$PLAYWRIGHT_BROWSERS_PATH"`, `node node_modules/playwright-core/cli.js install --with-deps chromium`, then `chown -R node:node` the workdir and `/home/node/.cache` and **`USER node`**. Tests therefore run as unprivileged uid 1000 like a GitHub runner, so `chmod 000` files are genuinely unreadable (R05 partial_backup parity) and the Playwright cache is under node's HOME. `lsof` is installed because the runtime-diagnostics port-ownership check needs it (`port-unobserved` is otherwise reported);
- one `docker run --rm --network none --cpus 2 --memory 10g --pids-limit 512 -e CI_TEST_BUDGET_SECONDS=<n> <image> bash scripts/local/l4-container.sh` (default `<n>` = 900; local-only override via `--budget-seconds` / `L4_BUDGET_SECONDS`, 60..7200);
- inside the container `scripts/local/l4-container.sh`: validates `CI_TEST_BUDGET_SECONDS` (default 900, integer 60..7200), then `node scripts/secret-scan.mjs`; the budgeted full regression
  `node scripts/ci/run-budgeted-tests.mjs -- node --test --test-concurrency=2 --test-timeout=120000 apps/local-runtime/test/*.test.js packages/*/test/*.test.js` (the wrapper's wall budget is `CI_TEST_BUDGET_SECONDS`, default 900);
  packaging smoke (`git archive --format=tar.gz` with the same source-archive prefix as `.github/workflows/release.yml`, extract, require `package.json` and `scripts/shall.mjs`, run `node scripts/shall.mjs --version`);
- cleanup via trap (image + temp checkout removed).

**Resource budget:** default plan is ~2 CPUs, 8–12 GB RAM (10g), 2 test workers (allowed 1–4 via `L4_TEST_CONCURRENCY`), **900s wall budget** (adjustable locally with `--budget-seconds` 60..7200 or `L4_BUDGET_SECONDS`), one heavy suite, **at most one container**, no network at run time. Use roughly 20–30% of host CPU and only run L4 when the host can afford it. `--cpus`, `--memory`, `--pids-limit` adjust the plan within caps (`cpus ≤ 4`, memory like `10g`/`8192m`). Raising the local wall budget only gives a contended host more time; it changes no test selection, assertion, prerequisite or other gate.

`report.planValidation` checks the pinned Node 24 image, `npm ci --ignore-scripts --no-audit --no-fund`, Playwright install, the exact CI test command, `--network none`, resource caps, exactly one container run, packaging smoke, a clean clone at the exact SHA on the non-detached local branch (`clean-clone-at-exact-sha`, `non-detached-local-branch`, `clean-working-tree`, `no-submodule-network-init`), the non-root container environment (`nonroot-node-user`, `node-home-env`, `playwright-cache-node-home`, `workdir-not-work-substring`, `checkout-owned-by-node`, `lsof-installed`, `container-refuses-root`), the local wall-budget pass-through (`l4-wall-budget-env`, `container-honours-test-budget`: the docker run `-e CI_TEST_BUDGET_SECONDS=<n>` value equals the reported `budgetSeconds`, and the container script forwards it to the CI budget wrapper), and the absence of live/external operations (`gh`, `aws`, `kiorly`, `--live`, terraform, ssh, privileged/host-network/volume-mount flags). `report.plan.checkout` records `{ branch: "l4-candidate", localBranch: true, detached: false, exactSha, headVerified: true, cleanStatusVerified: true, disposable: true, submodulesInitialized: false }`.

Container parity note: the old root run made the R05 partial_backup `chmod 000` fixture readable (3 failures); `USER node` fixes that (validated in `node:24-bookworm` as uid 1000). `/work` also made the v10-help-package `metadataText.includes(REPO)` assertion fail; the repository-name `WORKDIR` above fixes it. R03's full-tree snapshot no longer counts `.git/hooks/*.sample` Git-installation templates because host Git 2.54 ships `sendemail-validate.sample` while bookworm Git 2.39 does not (12 repos × 1 = 12 files, 510 vs 498); all other `.git` metadata/state files stay hashed. `lsof` is now installed for the V6.3 diagnostics host-run evidence (it is required for the loopback port observation).

`--execute` runs the validated plan **only** when all required prerequisites (engine available, lockfile, Dockerfile, container script) and plan validation pass and the owner permits it. If not, it exits `3` without launching anything. Do not use `--execute` in ordinary worker/CI runs.

L4 does **not** cover Keychain, native macOS host/menu bar/notifications, DMG signing/notarization, update signing, real devices/providers or any live network flow. Those need real macOS/OS verification; the Linux container must never be reported as proof for them.

## Security scan wrapper (`scripts/local/security-scan.mjs`)

```bash
node scripts/local/security-scan.mjs            # human summary
node scripts/local/security-scan.mjs --json     # schema shall.local-security-scan.v1
```

- **Blocking gate:** `node scripts/secret-scan.mjs` must pass for the current tracked tree. `verifiedChecks` contains only gates that ran and passed (`secret-scan`); `verified` covers only those blocking gates.
- **Advisory, never counted as verified clean:** `node scripts/privacy-scan.mjs --json --no-gh --report-only [--history=N|all]` reports redacted tree + history counts, exit codes and rule categories (no matched values). Default history is the last 50 commits reachable from HEAD; `--no-history` skips it; `--history=all` is the full reachable range. `--no-gh` guarantees no network / GitHub lookup.
- **Offline dependency checks:** `package-lock.json` integrity counts (entries, with `integrity`, with `resolved`) and `npm ls --all --json --offline` only when `node_modules` exists. If `node_modules` is absent the installed-tree check is recorded as a non-blocking skip — not as verified.
- **`npm audit` is opt-in only** (`--audit`, network). Without it, `networkUsed: false` and a non-blocking `npm-audit` missing prerequisite is recorded. Audit failures are never faked; high/critical findings make the wrapper exit `1`.
- `--no-deps` skips the offline dependency checks and records a skip.
- Exit codes: `0` blocking gate passed; `1` failure (secret-scan findings, scan error, high/critical audit); `2` usage; `3` required gate could not run. Optional missing items are `blocking: false`; they still never appear in `verifiedChecks`.

## JSON report contract (pipeline)

Top-level fields on every `--json` report:

| Field | Meaning |
| --- | --- |
| `schema`, `level`, `status`, `exitCode`, `durationMs` | Identity and result (`status`: `passed`, `failed`, `not-verified`, `usage-error`, or `plan-only`) |
| `sha`, `branch`, `workingTreeDirty` | Git facts for the run |
| `commands` | Executed commands only: `id`, `command`, `argv`, `exitCode`, `durationMs`, `status`, `advisory` |
| `steps` | All check records (including internal manifest validation) |
| `failures` | `stepId`, `message`, `exitCode` |
| `missingPrerequisites` | Required prerequisites that blocked verification (`blocking: true`) and advisory ones (`blocking: false`) |
| `skips` | Requested checks not run; `blocking: true` makes the result exit `3`; **skips are never verified** |
| `notApplicable` | Checks that cannot apply here (e.g. no lint script, no build script, no browser tests selected) — never counted as verified |
| `verifiedChecks` | Only checks that executed and passed; skipped/missing/notApplicable items are excluded |
| `notRequestedSteps` | L3 steps not requested via `--steps` |
| `isolation`, `privacyScan`, `brandGuard`, `security`, `plan`, `planValidation`, `resources` | Level-specific detail (L4 also reports `budgetSeconds`, `budget` and `plan.budgetSeconds` / `resources.budgetSeconds`) |

`verified: true` iff `status === "passed"` (no failures, no blocking missing prerequisite, no blocking skip). It never means an optional/advisory/notApplicable check was verified. `--json` stdout is pure JSON; child stdout/stderr is not mixed into it (failed steps carry bounded tails).

L0 brand guard detail: `report.brandGuard` is `{ blocking, status, exitCode, schema, findings, allowlisted, unallowed, filesScanned, allowlistEntries, allowlistUnusedEntries, allowlistErrors, expiredEntries }`. `status` is `clean` (guard exit 0, `blocking: true`), `findings` (guard exit 1: unallowed findings, L0 fails), `error` (guard exit 2 / allowlist errors, L0 fails), `unavailable` (guard failed without a usable JSON summary, L0 fails), or `skipped` (guard script absent from a minimal fixture; `blocking: false`, listed under `skips`, never in `verifiedChecks`). The same counts are on the `branding-guard` step and command record.

## Shared with CI (no duplicated rules)

- `scripts/secret-scan.mjs`, `scripts/privacy-scan.mjs`.
- `.github/ci-budget.json` `testConcurrency: 2`, `testCommand`, and `scripts/ci/run-budgeted-tests.mjs` for L3 and L4. Official CI/PR budget stays 900 (`CI_TEST_BUDGET_SECONDS: 900` in `ci.yml`, `maxTestWallSeconds: 900` in `ci-budget.json`); only the local L4 plan may override its container's `CI_TEST_BUDGET_SECONDS` via `--budget-seconds`/`L4_BUDGET_SECONDS`.
- Same Node flags as CI: `node --test --test-concurrency=2 --test-timeout=120000`.
- L4 image mirrors CI: `node-version: 24`, `npm ci --ignore-scripts --no-audit --no-fund`, Playwright Chromium install, same full test globs and budget wrapper, source archive packaging smoke.
- Workflow validation is additive only: L0 runs `scripts/ci/verify-workflow-triggers.mjs` when the workflow owner provides it. No `.github/workflows/*` or existing CI script is modified by this pipeline.

## Safety and prerequisites

- Node `>=22.5` (the repo engines field; CI pins 24). `git` is required. `npm` is needed for optional build scripts and the opt-in audit. Docker/Podman is needed only for actual L4 execution. Browser E2E needs Chromium + `playwright-core`. `scripts/ci/verify-workflow-triggers.mjs` is needed for L0's workflow check.
- The pipeline itself writes only under the per-run temp directory (`SHALL_…` state, test HOME, migrations DB). `--keep-temp` retains it and reports the path.
- Per-run isolation: throwaway `HOME`/`TMPDIR`/`XDG_*`/`SHALL_DATA_DIR`/`SHALL_STATE_DIR`; `SHALL_KEYCHAIN_VAULT_TEST=0`; credential env vars removed. Selected tests must still be keychain-free and must not call live providers, devices, billing or remote APIs.
- No Docker/VM heavy suites run here by default; no credentials are read; no remote Git/GitHub commands are issued; no network is used by the wrappers (the L4 plan is a plan). Do not run the full macOS/Keychain suite — Keychain STOP.
