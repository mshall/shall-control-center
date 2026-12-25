# W797 — Device B C1 approval-clock: Local CI evidence + real-git replica integration

> **Status:** Local CI merge gate **PASS** for the declared owner policy scope only · candidate `53fc1c32b60beef71ec26212c169576b06bfa0ef` integrated into an isolated real local-git replica (base `7632f1dd` → candidate) · durable ref `refs/heads/swarm/device-b-c1-gated` created at the candidate.
> **Mode:** local-only · synthetic temp dirs · no network / no push / no PR / no fetch of origin / no gh / no credentials · no full L4 · no edits to lead/main checkout or product/test files.
> **Worker:** `w797-device-b-gate` · **Branch:** `swarm/device-b-c1-gate-integration` · **Worktree:** `.worktrees/worker-797-device-b-gate`.
> **Evidence built/evaluated:** `2026-12-25T20:30:03Z` (`now`, explicit; gate never reads a clock).

---

## 1. Result at a glance

| Item | Value |
|---|---|
| Candidate commit | `53fc1c32b60beef71ec26212c169576b06bfa0ef` |
| Candidate tree | `0c4fd4e39898b336e7173abb2cec31837f71ad03` |
| Base / parent commit | `7632f1dd007fc3bf539d18186f7960f78cc8cde2` |
| Base tree | `479b2aa0c48f5fc4138d14c57f7b7b9030823ffb` |
| Candidate branch (Device B source ref) | `swarm/device-b-c1-approval-clock` (bundle `/tmp/device-b-c1.bundle`, sha256 `be64c566f4e5369f790b1381be6aa9ab96023a027288267d94b24861a928f0f0`, `git bundle verify` OK) |
| Gate-candidate / target branch name | `swarm/device-b-c1-gated` (`candidateId` `cand-device-b-c1-53fc1c32`) |
| repoId (derived from shared root commit `7841d084…`) | `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0` |
| Gate decision | **pass** — `local_ci_merge_gate/passed`, `allowed: true`, `findingCodes: []` |
| Policy digest | `sha256:11370467c77e253c409725540ff6cfbb2e1f093405102171b1dcd906a147d77c` |
| Candidate digest | `sha256:8d7a31a374bfadbbb9222d27e93c87e3c2f37d835754a40ab6e872cabe37d72c` |
| Evidence digest | `sha256:d2ff258b243bd6bef2592c4430ae7fa4ede87ba9f3ce838ccb82d9ed8d4240a4` |
| Binding digest | `sha256:6e6c5389950d82fe0ca8c4dc047aede1a39172ec21c315bb2ad859ffd9a5521d` |
| Real-git integrator result | `status: merged`, `updatedVia: ff-merge`, `targetShaBefore 7632f1dd… → targetShaAfter 53fc1c32…`, tree `0c4fd4e3…`, worktree clean, exactly 1 commit in range |
| Durable ref | `refs/heads/swarm/device-b-c1-gated → 53fc1c32b60beef71ec26212c169576b06bfa0ef` (created with null old value; shared HEAD stayed `7632f1dd…`, shared current branch stayed `swarm/device-b-c1-gate-integration`) |

Changed files (3 files, +142 / −9): `packages/shall-policy/src/index.js`, `apps/local-runtime/src/app.js`, `packages/shall-policy/test/approvals.test.js`. Commit subject `fix(policy): inject clock into ApprovalService for deterministic approvals`; author/committer `Shall <shall@localhost>`; authored `2026-12-26T00:19:12+04:00`, committed `2026-12-26T00:20:36+04:00`.

**Lead fast-forward:** the shared repo now has `refs/heads/swarm/device-b-c1-gated` at `53fc1c32…`. Lead can fast-forward its integration branch to it when desired (e.g. `git merge --ff-only swarm/device-b-c1-gated`); no lead/main ref was touched by w797.

---

## 2. What was actually executed

### 2.1 Device B / `x86_64` — real Device B run (w796; copied here unmodified, checksum-verified)

Source: `.worktrees/worker-796-device-b-c1/reports/evidence/device-b-dev-2026-12-25/c1-approval-clock/` → copied to `x86_64/raw/`.
`shasum -a 256 -c SHA256SUMS` → rc 0 (37 files OK). Copy is byte-identical (bundle `cmp` equal too).
Host: `Mohameds-MBP` (SSH alias `vanthor-intel-worker`), macOS 26.5.2 (25F84), `x86_64`, Node `v24.15.0` (process.arch `x64`), git `2.50.1 (Apple Git-155)`, sqlite 3.51.3.

| Check | Command (Device B) | Result |
|---|---|---|
| `policy-unit` (test) | `node --test packages/shall-policy/test/*.test.js` | **15 tests / 15 pass / 0 fail / 0 skip**, duration_ms 3678.522629, exit 0 |
| `syntax-check` (security) | `node --check` on the 3 changed JS files | **3/3 rc=0** |
| `clock-seam-static-audit` (security) | static grep of `ApprovalService` | all 5 time reads go through `this.now()`; only the default constructor clock expression remains; request/decide accept no clock; `app.js` passes `v7Now` directly |
| `native-architecture-confirmed` (architecture) | `host-info.txt` / runtime probe | Darwin 25.5.0 … `x86_64`; `platform=darwin arch=x64` |
| `c1-runtime` (test) | `node --test apps/local-runtime/test/v10-c1-governance-diagnostics.test.js` | **NOT RUN on Device B — `status: skip`, `mandatory: false`**; rc 1, `ERR_MODULE_NOT_FOUND: Cannot find package 'hono'`; no install/network attempted |

Additional Device B observations (not evidence checks): base regression reproduction against unpatched base source in a temp copy → 4 of 5 new tests fail, 5 pass (expected; proves test sensitivity); dependency probe shows `hono` / `@hono/node-server` absent. Raw: `x86_64/raw/base-regression-repro.stdout.txt`, `dependency-check.txt`, `runtime-c1-attempt.stdout.txt`, `host-info.txt`, `policy-test.stdout.txt`, `syntax-check.txt`, `static-clock-grep.txt`, `manifest.json`, `README.md`.

### 2.2 `arm64` — w797 independent verification (real A run)

Worktree `/tmp/w797-candidate-arm64` (detached at candidate; `git worktree add --detach … 53fc1c32`), `node_modules` copied from `.worktrees/lead-local-first/node_modules` (same `package-lock.json` sha256 `9d1ea498…` as this branch; no network install). Host: `Shalls-MBP`, macOS 27.0.1 (26A434), `arm64`, Node `v24.15.0` (process.arch `arm64`), sqlite 3.51.3, git `2.54.0 (Apple Git-157)`. Host facts: `arm64/host-facts.json`. Wall clock at C1 run: `2026-12-25T20:26:06Z`.

| Check id | Test file / command | Result |
|---|---|---|
| `policy-unit` | `node --test packages/shall-policy/test/*.test.js` | **15/15 pass**, 1374.955 ms |
| `c1-runtime` | `node --test apps/local-runtime/test/v10-c1-governance-diagnostics.test.js` (FULL file) | **8/8 pass**, 481.737 ms, exit 0 |
| `approvals-policy` | `node --test packages/shall-policy/test/approvals.test.js` | **9/9 pass**, 1334.396 ms (includes the 5 new clock-injection regressions) |
| `v7-approvals` | `node --test apps/local-runtime/test/v7-approvals.test.js` | **2/2 pass**, 838.387 ms |
| `v64-spec-approval` | `node --test apps/local-runtime/test/v64-spec-approval.test.js` | **3/3 pass**, 613.794 ms |
| `v7-egress-approval-consume-once` | `node --test apps/local-runtime/test/v7-p003-egress-approval-consume-once.test.js` | **3/3 pass**, 563.663 ms |
| `v10-r02-restore-reapproval` | `node --test apps/local-runtime/test/v10-r02-restore-reapproval.test.js` | **3/3 pass**, 1783.072 ms |
| `v7-approvals-ui` | `node --test apps/local-runtime/test/v7-approvals-ui.test.js` | **2/2 pass**, 122.935 ms |
| `syntax-check` (security) | `node --check` on the 3 changed JS files (chained) | **exit 0** |
| `secret-scan` (security) | `node scripts/secret-scan.mjs` | **exit 0 — 2850 tracked text files scanned, 0 findings** |
| `native-architecture-confirmed` (architecture) | `uname -m`, `node -p process.arch`, `sw_vers` | `arm64` / `arm64` / macOS 27.0.1 |

Passing test totals above: **45 tests across 8 files, 45 pass, 0 fail**. Machine-readable run metadata (commands, start/end UTC, exit codes, counts re-parsed from the logs): `arm64/runs.json`. Raw stdout/stderr: `arm64/raw/`. Combined log hashed as `logDigest`: `arm64/run.log`.

#### Clock-anchor proof (the original time-bomb)

- C1 test anchor `T = 2026-12-25T18:00:00Z`; seeded approval `expires_at = T+1h = 2026-12-25T19:00:00Z`.
- Arm64 C1 run started `2026-12-25T20:26:06Z` = **T+2h26m06s** (1h26m06s after T+1h) — wall clock is past expiry, yet C1 **8/8 passes** because `createApp({ v7Now })` now reaches `ApprovalService`.
- Negative control on unpatched base `7632f1dd` in `/tmp/w797-base-clock-repro` at the same wall clock (`2026-12-25T20:27:14Z`): same C1 file → **7 pass / 1 fail**, `Error: approval ap_ff2cb30eb59dd8dc has expired` at `ApprovalService.decide` → `arm64/raw/base-c1-repro.stdout.txt`. This proves the time-bomb existed at base and the candidate's clock injection fixes it.

---

## 3. Commit-bound evidence records

Both built with w781 `createLocalCIEvidence` (`packages/shall-product/src/localCIEvidenceGate.js`), deep-frozen, `validateLocalCIEvidence` → `{valid:true, code:'evidence/valid'}` (`evidence-validation.json`).

| Record | evidenceId | arch | deviceId | os | suiteId | startedAt → endedAt | outcomes | digest | logDigest |
|---|---|---|---|---|---|---|---|---|---|
| `evidence-x86_64.json` | `ev-53fc1c32-x86_64-vanthor-intel-worker` | `x86_64` | `vanthor-intel-worker` | `macOS 26.5.2` | `policy-unit` | 20:20:40Z → 20:20:44Z | pass 4 / fail 0 / skip 1 | `sha256:106432e6…09666e` | `sha256:46e646ec…7a3dbd` |
| `evidence-arm64.json` | `ev-53fc1c32-arm64-m5-controller` | `arm64` | `m5-controller` | `macOS 27.0.1` | `arm64-c1-approval-verification` | 20:26:03Z → 20:27:22Z | pass 11 / fail 0 / skip 0 | `sha256:a8c700d4…8f298f3` | `sha256:abd1482b…964d5072` |

Common binding on both records (and the gate candidate): commitSha `53fc1c32…`, treeHash `0c4fd4e3…`, baseSha `7632f1dd…`, candidateId `cand-device-b-c1-53fc1c32`, mergeTrainId `null`, branch `swarm/device-b-c1-gated`, policyId `w797-device-b-c1-local-gate-2026-12-25` / policyVersion 1.

- `runtimeVersions` (same map on both hosts, actually observed): `{ node: "v24.15.0", sqlite: "3.51.3", modules: "137", v8: "13.6.233.17-node.48" }`.
- `toolchainVersions`: `{}` — the two hosts have different git versions (B `2.50.1 (Apple Git-155)`, A `2.54.0 (Apple Git-157)`), so no shared toolchain pin is claimed; both are documented in host facts. Not a claim of equal toolchains.
- `lockfileHashes`: `package-lock.json` = `sha256:9d1ea498e5cac09fa163be2701066c11a3149f24a39f7162fee4426dc5c6be96` (candidate blob; unchanged by the commit).
- `configHashes`: `package.json`, `apps/local-runtime/package.json`, `packages/shall-policy/package.json` — sha256 from the candidate commit (`candidate.json`).
- `artifactHashes`: sha256 of every raw file under `x86_64/raw/**`, `arm64/raw/**`, plus `arm64/runs.json`, `arm64/host-facts.json`, `arm64/run.log`.
- `logDigest`: x86 = sha256 of the exact Device B `policy-test.stdout.txt` bytes; arm64 = sha256 of `arm64/run.log` (deterministic concatenation of all raw run stdout/stderr with headers).
- Evidence timestamps are actual run timestamps. At evaluation `now=2026-12-25T20:30:03Z`: x86 age 9m19s, arm64 age 2m41s (policy max 24h). Freshness is checked by the gate.
- x86 record includes `c1-runtime` as `status: skip, mandatory: false` — an explicit disclosure, **not** a pass. Arm64 record's extra passing checks (`c1-runtime`, approval suites, `secret-scan`) are real runs but are not in the minimal required lists (see §4).

### 3.1 Observed vs derived (provenance)

- **Observed directly on Device B** (w796 raw, copied): host facts (macOS 26.5.2, x86_64, Node v24.15.0, git 2.50.1), `policy-test.stdout.txt` 15/15 with exit 0, `syntax-check.txt` rc 0, `static-clock-grep.txt`, `runtime-c1-attempt` rc 1 (`hono` missing), base-repro output, run timestamps `postcommit-run-started/finished-utc.txt` (20:20:40Z→20:20:44Z), git state `53fc1c32…` on `swarm/device-b-c1-approval-clock`, bundle sha256 `be64c566…`. `deviceId: vanthor-intel-worker` is w796's SSH alias for the host (`manifest.json` host section; hostname `Mohameds-MBP`).
- **Observed directly on arm64** (w797 raw): host facts (`host-facts.json`), every stdout/stderr and its counts as re-parsed, exit codes, start/end UTC in `runs.json`, wall clock at C1 run (`20:26:06Z`), `secret-scan` line, syntax `node-check-exit=0`, base-repro stdout.
- **Derived by w797 (not device-attested)**: `repoId` = `localCISha256({localRepoRoots:[7841d084…]})` via `deriveLocalCIRepoId`; `configHashes` / `lockfileHashes` = sha256 of candidate-commit blobs (`git show 53fc…:<path>`); `artifactHashes` / `logDigest` = sha256 of the copied raw files; each `digest` = w781 canonical seal over the record body; `runtimeVersions` map = values copied from B `host-info.txt` JSON (`node 24.15.0`→`v24.15.0`, sqlite, modules, v8) and reproduced by A `process.versions`; `os` strings = `sw_vers` product version. All are caller-supplied observations — no hardware/TEE attestation or signature.

---

## 4. Owner-style Local CI policy (`policy.json`)

`policyId: w797-device-b-c1-local-gate-2026-12-25`, version 1. Built with `createLocalCIPolicy`; digest `sha256:11370467c77e253c409725540ff6cfbb2e1f093405102171b1dcd906a147d77c`.

| Policy field | Value |
|---|---|
| `requiredTests` | `["policy-unit"]` |
| `requiredSecurityChecks` | `["syntax-check"]` |
| `requiredArchitectureChecks` | `["native-architecture-confirmed"]` |
| `requiredArchitectures` | `["x86_64","arm64"]` |
| `requiredSuites` | `["policy-unit","arm64-c1-approval-verification"]` |
| `freshness` | maxEvidenceAgeMs 86,400,000 (24 h), maxFutureSkewMs 60,000 |
| `review` | minimumApprovals 1; requiredReviewers `["w797-independent-verifier"]`; requiredRoles `["independent-verifier"]`; prohibitSelfApproval true |
| `ownership` | requiredOwnerId `device-b-w796`; requiredTaskId `w797-device-b-c1-gate`; requiredBranch `swarm/device-b-c1-gated`; allowedStatuses `["active"]` |
| `mergeAuthorization` | authorizedActors `["local-owner-w797"]`; authorizedRoles `["local-owner"]`; prohibitSelfAuthorization true |
| `requiredRuntimeVersions` | `{node:"v24.15.0", sqlite:"3.51.3"}` |
| `expectedConfigHashes` / `expectedLockfileHashes` | all three config hashes + package-lock hash pinned (see `policy.json`) |

Gate coverage (both architectures, from `gate-decision.json`):

| Arch | evidence | tests: policy-unit | security: syntax-check | architecture: native-architecture-confirmed |
|---|---:|---|---|---|
| `arm64` | 1 | true | true | true |
| `x86_64` | 1 | true | true | true |

**What the policy requires vs. what was also run — honest scope statement.** The policy requires only checks both hosts actually ran and passed. The arm64 record additionally carries actual passing checks that are **not** in the policy's required lists: `c1-runtime`, `approvals-policy`, `v7-approvals`, `v64-spec-approval`, `v7-egress-approval-consume-once`, `v10-r02-restore-reapproval`, `v7-approvals-ui`, `secret-scan`. They are actual results, but the gate did not need them to pass. Conversely, `c1-runtime`, `secret-scan` and the approval-focused suites were **not run on x86_64/Device B** (`hono` missing) and are not claimed there. The `requiredSecurityChecks` list is only `syntax-check` because that is the only security-category check both devices actually ran; `secret-scan` exists only on arm64.

**Known out-of-policy failures are NOT in this policy's passing coverage** — see §7. This gate PASS is a pass against the declared scope only; it is not a full-suite green claim.

---

## 5. Review and authorization modeling (local synthetic, not human, not external identity)

- **Reviewer (independent verification, not human review):** `reviewerId: w797-independent-verifier`, `role: independent-verifier`, `state: approved`, bound to exact commit `53fc1c32…`, `at: 2026-12-25T20:29:00Z`, `kind: local-independent-verification`, `humanReview: false`. Its basis is w797's own arm64 run + w796 Device B evidence. The candidate owner is `device-b-w796`, so self-approval is prohibited and not used. This is a modeled independent-verifier role record, **not** a human approval and **not** a signature.
- **Ownership:** `{ ownerId: device-b-w796, taskId: w797-device-b-c1-gate, branch: swarm/device-b-c1-gated, status: active }` (single active claim; matches policy).
- **Merge authorization:** `authorizationId: owner-auth-w797-device-b-c1-53fc1c32`, `actorId: local-owner-w797`, `role: local-owner`, bound to exact commit/base/policy, `issuedAt: 2026-12-25T20:30:03.000Z`, `expiresAt: 2026-12-26T08:30:03.000Z`, `kind: synthetic-local-owner-authorization`. Actor is a **synthetic local owner** supplied by the delegating lead's instruction for this local-only gate; it is not an external identity or credential, and `prohibitSelfAuthorization` holds (actor ≠ owner).
- No `verbalConfirmation`/`llmConfirmation`/narrative field is used; the gate only reads structured records. Evidence digest proves self-consistency only — no hardware/TEE/signature attestation.

---

## 6. Gate evaluation, real-git replica integration and negative controls

**Gate:** `evaluateLocalCIMergeGate({candidate, evidenceSet:[x86_64,arm64], policy, requirements:{now}, now})`, explicit now `2026-12-25T20:30:03.000Z` → **pass**, `allowed:true`, `code:'local_ci_merge_gate/passed'`, `findingCodes: []`, accepted `["ev-53fc1c32-arm64-m5-controller","ev-53fc1c32-x86_64-vanthor-intel-worker"]`. Full object: `gate-decision.json`; summary: `gate-summary.json`.

**Real-git integration** (`integration-result.json`), using w781 `integrateLocalCICandidate`:

1. Fresh local replica `/tmp/w797-localci-replica`: `git clone --shared <local common git dir>`, **origin remote removed**, `git checkout -B swarm/device-b-c1-gated 7632f1dd…`. No network, no remote; base checkout verified (`before.sha=7632…`, `before.tree=479b2aa0…`, clean).
2. Integrator reads live ref/tree (repoId re-derived identical `sha256:84b3d7ef…`), evaluates the gate at the bound live snapshot, re-reads the tip and re-evaluates at the same `now`, then fast-forwards the checked-out clean target with `git merge --ff-only` (`updatedVia: "ff-merge"`).

| Proof | Value |
|---|---|
| target ref | `refs/heads/swarm/device-b-c1-gated` |
| targetShaBefore → targetShaAfter | `7632f1dd007fc3bf539d18186f7960f78cc8cde2` → `53fc1c32b60beef71ec26212c169576b06bfa0ef` |
| target tree before → after | `479b2aa0c48f5fc4138d14c57f7b7b9030823ffb` → `0c4fd4e39898b336e7173abb2cec31837f71ad03` |
| after == candidate SHA & tree | true (`treeMatchesCandidate: true`, `fastForward: true`) |
| replica HEAD / branch / worktree after | `53fc1c32…` / `swarm/device-b-c1-gated` / clean (`git status --porcelain` empty) |
| commits in `7632f1dd..53fc1c32` | 1 (direct child; fast-forward only) |
| replica gate binding digest | `sha256:6e6c5389…a5521d` (identical to stored gate decision) |
| durable ref created in shared repo | `refs/heads/swarm/device-b-c1-gated` → `53fc1c32…` (tree `0c4fd4e3…`), `action: created` with zero old value; `HEAD` before/after `7632f1dd…` unchanged, branch still `swarm/device-b-c1-gate-integration` |
| replica left for inspection | `/tmp/w797-localci-replica` (local clone with alternates; origin removed) |

**Negative controls** (`negative-controls.json`; all rejected as expected):

| Control | Result | Key finding codes |
|---|---|---|
| stale evidence — same sealed records evaluated 25 h later (`2026-12-26T21:30:03Z`, beyond 24h freshness) | reject | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence — arm64 record resealed (valid digest) against base commit/tree instead of candidate | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, plus required-check missing codes |
| tampered evidence digest — commitSha edited without resealing | reject | `evidence/digest_mismatch`, plus required-check missing codes |
| target moved TOCTOU — in a second fresh replica `/tmp/w797-localci-negative-replica`, `beforeRefUpdate` advances target to a new commit before the final live re-read | rejected, `stage: toctou`, `reason: target/base_moved`, target stays at the moved commit (never at candidate) | `target/base_moved` |

---

## 7. Known out-of-policy failures — disclosed, not masked (`known-failures.json`)

The candidate adds one **comment line** to `apps/local-runtime/src/app.js`, so app.js is **16499 lines instead of 16498**. Existing tests assert the exact line budget. Lead accepted this as known pin-refresh debt (no behavioural failure; Lead will refresh pins after all merges). w797 made **no product/test edits**.

| Ran by w797 on arm64 | Result | Failure |
|---|---|---|
| `apps/local-runtime/test/v7-schedule-grid-approval.test.js` | 16 / 17 pass, 1 fail (exit 1) | `S-01 grid approval wiring: app.js stays 16498 lines, …` → `AssertionError: same-line additive app.js wiring keeps the exact recorded line budget — 16499 !== 16498` |
| `apps/local-runtime/test/v7-schedule-run-now-approval.test.js` | 11 / 12 pass, 1 fail (exit 1) | `V7 approval run-now wiring: one additive POST approval-request route, unchanged 16498-line app.js budget, …` → same `16499 !== 16498` assertion |

- Both failing tests fail **only** on the static line-budget assertion; the other 16/11 tests pass. Raw logs: `arm64/raw/v7-schedule-grid-approval.*`, `arm64/raw/v7-schedule-run-now-approval.*`.
- `grep -rln 16498 apps/local-runtime/test/*.test.js` → 29 test files reference the pin; only these two were executed by w797 (no full L4). The other files are listed in `known-failures.json` as likely cascade and were **not run here** → not claimed either way.
- These two suites are **excluded from the policy** and are **not present as passing checks** in the arm64 evidence record (they are not in `armChecks`).
- Also not run / not claimed: `apps/local-runtime/test/v7-p004-spending-runtime.test.js` (Lead noted unrelated w794 regression) and the full L4 suite.
- `c1-runtime` on x86_64 was NOT run (hono missing; recorded as non-mandatory skip). No secret-scan on x86_64 (not claimed).

---

## 8. Residual limitations / honesty notes

1. **Local synthetic governance**: the "owner" authorization (`local-owner-w797`) and reviewer (`w797-independent-verifier`) are local structured records created from the delegated owner instructions and w797's own independent verification — not human review, not an external identity, not signed.
2. **Evidence authenticity boundary**: digest proves self-consistency only; device/OS/runtime/artifact values are caller-supplied observations. `artifactHashes`/`logDigest` were computed by w797 from actual files; no hardware/TEE attestation.
3. **Scope of PASS**: only the declared policy checks (per-arch policy-unit + syntax-check + native-architecture-confirmed). Extra arm64 checks are real but not required; x86_64 did not run C1 runtime/approval suites/secret-scan. Not a full-suite green claim; known line-budget pin failures exist (§7).
4. **Not GitHub PR CI**: no push/PR/gh/network; no `origin` fetch. Local `git clone --shared` replica only. Not wired into app/lifecycle (w781 notes the hook remains future work).
5. **Toolchain equality not claimed** (`toolchainVersions: {}`): B git 2.50.1 vs A git 2.54.0. Shared runtime map node/sqlite/modules/v8.
6. **Node modules**: copied from the lead-local-first worktree (same package-lock hash as this branch); no npm install, no network. node_modules is gitignored and not part of any digest.
7. **Freshness**: evidence age is 9m19s (x86) / 2m41s (arm64) at `evaluatedAt 20:30:03Z`; policy max age 24h. Re-evaluating later requires an explicit `now` inside that window (authorization expires `2026-12-26T08:30:03Z`). The gate never reads a clock.

---

## 9. Files and reproduction

Scripts (new, in this worktree):
- `scripts/local/w797-device-b-gate-evidence.mjs --now=<ISO>` — verifies candidate objects, re-parses raw logs (counts asserted), hashes artifacts, writes `policy.json`, `candidate.json`, `requirements.json`, `evidence-x86_64.json`, `evidence-arm64.json`, `evidence-validation.json`, `gate-decision.json`, `gate-summary.json`, and evaluates the gate (exit 1 on reject).
- `scripts/local/w797-device-b-gate-integrate.mjs` — builds the throwaway replica, calls `integrateLocalCICandidate`, asserts before/after SHA/tree, creates the durable ref (create-only), runs negative controls; writes `integration-result.json`, `negative-controls.json`.

Key files here: `README.md`, `candidate.json`, `policy.json`, `requirements.json`, `evidence-x86_64.json`, `evidence-arm64.json`, `evidence-validation.json`, `gate-decision.json`, `gate-summary.json`, `integration-result.json`, `negative-controls.json`, `known-failures.json`, `arm64/{host-facts.json,runs.json,run.log,raw/*}`, `x86_64/raw/*`, `digests.json` (sha256 manifest of this evidence directory, excluding itself).

Read-only sources used: w796 evidence dir (copied unmodified into `x86_64/raw/`), `/tmp/device-b-c1.bundle`, `.worktrees/lead-local-first/node_modules` (copied; ignored), base/arm64 temp worktrees `/tmp/w797-candidate-arm64`, `/tmp/w797-base-clock-repro`.
