# Device B C1 approval clock fix — W796 evidence

> **Status:** remote commit built and policy-tested on Device B · full runtime C1 test **not runnable on B** (missing `hono`, no install allowed) · Lead/A independent verification pending.

## Remote commit (Device B)

| Field | Value |
|---|---|
| Branch | `swarm/device-b-c1-approval-clock` |
| Candidate SHA | `53fc1c32b60beef71ec26212c169576b06bfa0ef` |
| Candidate tree | `0c4fd4e39898b336e7173abb2cec31837f71ad03` |
| Base / parent SHA | `7632f1dd007fc3bf539d18186f7960f78cc8cde2` |
| Base tree | `479b2aa0c48f5fc4138d14c57f7b7b9030823ffb` |
| Author / committer | `Shall <shall@localhost>` |
| Author date | `2026-12-26T00:19:12+04:00` |
| Commit date | `2026-12-26T00:20:36+04:00` |
| Subject | `fix(policy): inject clock into ApprovalService for deterministic approvals` |
| Worktree on B | `/Users/shall/vanthor/work/device-b-c1-clock` |
| Bare repo on B | `/Users/shall/vanthor/repos/vanthor.git` |
| Evidence dir on B | `/Users/shall/vanthor/evidence/device-b-dev-2026-12-25/c1-approval-clock` |
| Pushed? | No (single-integrator model; Lead merges) |

## Changed files (3 files, +142 / −9)

- `packages/shall-policy/src/index.js` — `ApprovalService(db, { now })` optional injectable clock. `now()` accepts Date, epoch-ms number or ISO-8601 string, returns canonical ISO-8601 UTC, and fails loudly on an invalid reading. `request` TTL, `decide` expiry/`decided_at`, `isApproved`, `list`, `sweepExpired` all use `this.now()`; default clock remains real time. Request/decide data cannot supply or override time.
- `apps/local-runtime/src/app.js` — line ~987 constructs `new ApprovalService(db, { now: () => (typeof v7Now === 'function' ? v7Now() : Date.now()) })`, using createApp's `v7Now` option directly (no TDZ: `v7NowFn` is declared later). No `v7Now` → real `Date.now`.
- `packages/shall-policy/test/approvals.test.js` — 5 new regression tests (fixed-T TTL/decide/decided_at/isApproved, expiry/list/sweepExpired, Date/ms/ISO readings, omitted-clock real default, invalid clocks + request cannot set clock). Existing 4 tests untouched.

## Verification on Device B (Node v24.15.0, darwin x64, git 2.50.1)

- Syntax: `node --check` on all 3 changed JS files → **rc 0 / 0 / 0** (`syntax-check.txt`).
- Policy unit suite, post-commit: `node --test packages/shall-policy/test/*.test.js` → **15 tests, 15 pass, 0 fail, rc 0** (3.68 s) (`policy-test.stdout.txt`).
  - Resolution note: no install was run. A gitignored workspace symlink `node_modules/@shall/shall-store -> ../../packages/shall-store` was created so Node resolves the workspace import; without it the suite fails `ERR_MODULE_NOT_FOUND @shall/shall-store` (`policy-test-without-workspace-link.stdout.txt`).
- Runtime C1 test `apps/local-runtime/test/v10-c1-governance-diagnostics.test.js`: **attempted, rc 1, `ERR_MODULE_NOT_FOUND: Cannot find package 'hono'`**. `hono` and `@hono/node-server` are absent on B; no npm install/network was attempted. **Lead/A must run the full runtime C1 test.**
- Base reproduction: new tests run against unpatched base source in a temp copy → **4 injected-clock tests fail, 5 pass** (original 4 + omitted-clock default test); proves the new tests catch the bug (`base-regression-repro.stdout.txt`).
- Static grep (`static-clock-grep.txt`): inside `ApprovalService` only the default clock expression `() => new Date()` remains; no `Date.now`; all time reads go through `this.now()`; `request`/`decide` accept no clock field.

## Bundle and patch

- `device-b-c1.bundle` — sha256 `be64c566f4e5369f790b1381be6aa9ab96023a027288267d94b24861a928f0f0`; `git bundle verify` OK; carries `refs/heads/swarm/device-b-c1-approval-clock` at `53fc1c32…`; requires base `7632f1dd…`.
- `format-patch/0001-fix-policy-inject-clock-into-ApprovalService-for-det.patch`, plus `changes.diff`.
- `SHA256SUMS` — sha256 for the Device B evidence files (verify with `shasum -a 256 -c SHA256SUMS` from this directory; this README is local-only and not listed).
- `manifest.json` — machine-readable manifest (SHAs, paths, commands, results, timestamps, limits).

## Not claimed

- Runtime C1 test pass on Device B (dependencies missing; not executed).
- Push/merge (Lead is the single integrator).
- Any local product-file edits (local coordination worktree received this evidence directory only).
