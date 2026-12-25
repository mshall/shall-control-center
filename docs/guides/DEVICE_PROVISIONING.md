# Device provisioning (SSH, user-owned prefix)

Reusable planner + orchestrator for onboarding a worker device without sudo, without copying SSH keys and without printing credentials. The pure planner is `packages/shall-product/src/deviceProvisioning.js`; the SSH executor is `scripts/local/vanthor-device-provision.mjs`.

The first real use is recorded in `reports/evidence/device-provisioning-2026-12-25/` (Device B, Node v24.15.0 x64, 373 tests passed, node `cn_3bda8b13-1cc`).

## Safety contract

| Rule | Implementation |
| --- | --- |
| Strict host verification | SSH alias only; `BatchMode=yes`, `StrictHostKeyChecking=yes`, `ForwardAgent=no`, `PasswordAuthentication=no`. No `-i` or host-key override is passed by the engine. |
| No sudo / no system changes | Every remote write stays under one user-owned root (default `~/vanthor`). `validateProvisioningPlan()` rejects paths outside that root and any step text containing `sudo`. |
| Checksum before install | Node archive is fetched from the official HTTPS dist URL; the caller passes the pinned SHA-256. A mismatch deletes the `.part` download and exits before extraction; the previous `current` link is untouched. |
| Safe partial-failure recovery | Download to `.part`, extract to `mktemp -d` staging, verify staged `node -v`/arch, then move into place and atomically switch the `current` symlink. On a failed verify the orchestrator restores the previous `current` target. |
| Reuse before duplicate | The probe discovers Node from non-interactive PATH, **login-shell** `zsh -ilc` PATH and common dirs (`/usr/local/bin`, `/opt/homebrew/bin`, `/opt/local/bin`, `~/.local/bin`). If version + arch + npm all match, the plan is `nodeSource.mode = reuse-existing`: no download, `install-node-toolchain` is skipped, verification points at the existing absolute path. |
| Credentials outside repo | Worker tokens are saved only to a 0600 file outside the repository (`~/Library/Application Support/shall-control-center-dev/compute-nodes/<node>.token` by default). Token values are never logged, put in evidence, or passed as command-line arguments. |
| Tracked source only | `git archive --format=tar.gz <commit>` streamed over SSH, verified by SHA-256, extracted to `~/vanthor/work/vanthor-<sha>/`, and tagged with `SOURCE_COMMIT`. No `.git` history or secrets are sent. |
| Rollback is explicit | `planRollback()` returns a dry-run plan by default. `--apply` is required to execute. Reused system Node is never a rollback target (`reused-node-not-owned`). Logs/evidence and the root are always preserved. |

## Pure API (`packages/shall-product/src/deviceProvisioning.js`)

Import directly (the package `index.js` is intentionally untouched by this task):

```js
import {
  createNodeRelease, parseShasums256, compareSha256, assertSha256Matches,
  assessCompatibility, selectCompatibleNode, buildProvisioningPlan,
  reconcileProvisioningPlan, planRollback, validateProvisioningPlan,
  parseNodeTestSummary,
} from './packages/shall-product/src/deviceProvisioning.js';
```

- `createNodeRelease({version, platform, arch, sha256})` — normalises `24.15.0` → `v24.15.0`, x86_64 → x64, builds the official `https://nodejs.org/dist/...` URL and `SHASUMS256.txt` URL.
- `parseShasums256(doc, archiveName)` / `compareSha256` / `assertSha256Matches` — checksum selection + mismatch error (`checksum-mismatch`).
- `assessCompatibility(inventory, requirements)` — checks platform, arch, logical cores, memory, free storage, AC power, required tools; returns every check plus `blockers` ids.
- `selectCompatibleNode(inventory, release)` — exact version + arch + npm match from `inventory.nodeCandidates`, else `null`.
- `buildProvisioningPlan({inventory, requirements, release, commit, testFiles, workspaceLinks, remoteRoot})` — throws `incompatible-device` if any blocker; otherwise deterministic plan with 5 steps:
  `create-directories` → `install-node-toolchain` → `verify-node-toolchain` → `sync-source` → `run-workload`.
  `plan.nodeSource.mode` is `'reuse-existing'` or `'archive'`. Step ids stay stable in both modes.
- `reconcileProvisioningPlan(plan, observed, {force})` — marks each step `run`/`skip`. A fully satisfied state makes the plan complete; `--force-step <id>` re-runs one step.
- `planRollback({plan, created, dryRun})` — dry-run by default. `created` says which artifacts this run actually created (`nodeToolchain`, `sourceDirectory`, `archive`, `sourceArchive`, `previousCurrentTarget`). Actions are ordered before directory removal and refuse paths outside the owned root.
- `parseNodeTestSummary(tap)` — reads Node's built-in TAP summary (`# tests`, `# pass`, `# fail`, …); returns `null` for truncated/non-TAP output so it can never be a false pass.
- `validateProvisioningPlan(plan)` — schema, exact step order, `mutatesRemote`/`idempotency` declarations, root-scoped paths, absolute reuse path, no `sudo`.

### Observed state expected by the reconciler

```js
{
  directoriesComplete: true,
  node: { version: 'v24.15.0', arch: 'x64', npmVersion: '11.12.1', path: '/usr/local/bin/node' },
  currentNodeLink: null,              // basename of toolchains/current for archive mode
  sourceCommit: 'a26c2ad2…',
  workload: { commit: 'a26c2ad2…', passed: true }
}
```

For archive mode `node.path` is not required and `currentNodeLink` must equal `node-v24.15.0-<platform>-<arch>`.

## CLI (`scripts/local/vanthor-device-provision.mjs`)

```bash
# read-only hardware/tool/login-PATH inventory (JSON with --json)
node scripts/local/vanthor-device-provision.mjs inventory --host vanthor-intel-worker

# plan + decisions only (no remote mutations)
node scripts/local/vanthor-device-provision.mjs provision --host vanthor-intel-worker \
  --commit a26c2ad2 --node-version v24.15.0 --node-arch x64 --node-sha256 <official sha256> \
  --test-files-file workload-files.json --evidence-dir reports/evidence/device-provisioning-2026-12-25 \
  --workspace-store-link --dry-run

# real provisioning (idempotent; reuses a compatible existing Node)
node scripts/local/vanthor-device-provision.mjs provision --host vanthor-intel-worker \
  --commit a26c2ad2 --node-version v24.15.0 --node-arch x64 --node-platform darwin \
  --node-sha256 ffd5ee293467927f3ee731a553eb88fd1f48cf74eebc2d74a6babe4af228673b \
  --test-files-file workload-files.json --evidence-dir reports/evidence/device-provisioning-2026-12-25 \
  --workspace-store-link --require-tools git,python3,curl,clang,swiftc
# add --force-step run-workload to re-run the workload against the currently selected Node

# register via the local Dev API (idempotent by node name; token goes to a 0600 file)
node scripts/local/vanthor-device-provision.mjs register --api-url http://127.0.0.1:3996 \
  --node-name vanthor-intel-worker --inventory-file <inventory-after.json> \
  --evidence-dir reports/evidence/device-provisioning-2026-12-25
# --rotate-token forces a fresh token if the node already exists

# token-authenticated heartbeat; --via-ssh runs curl on the device over a loopback-only reverse tunnel
node scripts/local/vanthor-device-provision.mjs heartbeat --api-url http://127.0.0.1:3996 \
  --node-id cn_… --via-ssh vanthor-intel-worker \
  --token-file "$HOME/Library/Application Support/shall-control-center-dev/compute-nodes/vanthor-intel-worker.token" \
  --inventory-file <inventory-after.json> --evidence-dir <dir>

# dry-run rollback plan (default). --apply is explicit and only touches artifacts recorded as created.
node scripts/local/vanthor-device-provision.mjs rollback --host vanthor-intel-worker \
  --commit a26c2ad2 --node-sha256 <sha> --dry-run
```

`--test-files-file` accepts a JSON array, `{ "testFiles": [...] }`, or one relative path per line (`#` comments allowed). A `workspaceLinks` entry `node_modules/@shall/shall-store -> packages/shall-store` lets pure workspace tests that import `@shall/shall-store` run without installing dependencies; it is created only inside the extracted source tree.

## Files written by a run

Local evidence dir (`--evidence-dir`): `inventory-before.json`, `inventory-after.json`, `provision-plan.json`, `reconcile-initial.json`, `node-toolchain.json`, `source-sync.json`, `workload-files.json`, `workload-summary.json`, `workload.tap`, `workload.stderr.log`, `provision-result.json`. `register` writes `node-registration.json`; `heartbeat` writes `heartbeat.json`; `rollback` writes `rollback-plan.json`. All path fields use `~/…` notation, never the local username.

Remote side: same `node-toolchain.json`, `source-sync.json`, `workload-<sha>.json`, `provision-result.json` under `~/vanthor/evidence/`, plus `~/vanthor/logs/provision.log` lines and the TAP log.

## Failure modes and messages

| Code | Meaning |
| --- | --- |
| `incompatible-device` | compatibility blockers (e.g. `tool:swiftc` missing) — no plan is executed |
| `invalid-sha256` / `invalid-release-url` | bad release descriptor (must be HTTPS, 64-hex digest) |
| `checksum-mismatch` | downloaded archive or source transfer bytes did not match; install aborted, partial download removed |
| `checksum-entry-missing` / `checksum-entry-ambiguous` | bad SHASUMS256 input |
| `node-verification-failed` | post-install version/arch/npm/current/archive checks failed (orchestrator restores previous `current`) |
| `workload-failed` / `workload-summary-missing` | TAP summary missing or non-zero fail/cancel; evidence is still written |
| `post-state-incomplete` | after the run the probe did not satisfy the plan (pending step ids listed) |
| `reused-node-not-owned` | rollback attempted to remove a reused system Node; refused |
| `unsafe-rollback-path` / `unsafe-remote-root` / `unsafe-relative-path` | path escapes the owned root or required relative form |

Exit codes: 0 okay / dry-run; 1 failure; 2 usage error.

## Tests

```bash
node --test packages/shall-product/test/deviceProvisioning.test.js
```

13 tests cover deterministic plan + path guards, checksum mismatch, missing required tools, idempotent skip/run reconciliation, force re-run, rollback dry-run ordering/safety, reuse selection + reuse-mode plan/reconcile/rollback guard, and TAP summary parsing.

## Known limits

- Single device; no worker daemon, scheduler, lease claim/receipt dispatch or periodic heartbeat loop.
- Node archive download/extract is darwin/linux tar.gz only; Windows is out of scope.
- The probe is macOS-oriented (`pmset`, `system_profiler`, `df` fallback); on Linux, `power`, `gpu` and some observations are `null`/empty, with compatibility checks still purely data-driven.
- `register` knows the Dev API schema (`gpu` string, logical cores, `supportedTools`, `localRuntimes`, `installedModels`, `supportedClassifications`); if a node profile needs updating after registration, the API currently has no profile-update route (the orchestrator does not silently rewrite a profile beyond token rotation).
