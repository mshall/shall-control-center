# W797 — Device B C1 approval-clock: Local CI gate + real-git replica integration

**Status:** VERIFIED (arm64 independent run) · Local CI merge gate **PASS** (declared owner policy scope only) · candidate integrated into a throwaway local-git replica; durable ref created. No push/PR/network/credentials, no full L4, no product/test edits.
**Worker:** `w797-device-b-gate` · **Branch:** `swarm/device-b-c1-gate-integration` · **Worktree:** `.worktrees/worker-797-device-b-gate`.
**Evidence (full detail):** [`reports/evidence/device-b-git-gate-2026-12-25/README.md`](../../../reports/evidence/device-b-git-gate-2026-12-25/README.md)

---

## Result

| Item | Value |
|---|---|
| Candidate | `53fc1c32b60beef71ec26212c169576b06bfa0ef` · tree `0c4fd4e39898b336e7173abb2cec31837f71ad03` |
| Base / parent | `7632f1dd007fc3bf539d18186f7960f78cc8cde2` · tree `479b2aa0c48f5fc4138d14c57f7b7b9030823ffb` |
| Source bundle | `/tmp/device-b-c1.bundle` sha256 `be64c566…28f0f0`; `git bundle verify` OK; fetched branch `swarm/device-b-c1-approval-clock` |
| Gate-candidate / target branch | `swarm/device-b-c1-gated` · candidateId `cand-device-b-c1-53fc1c32` |
| Target repoId (root-derived) | `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0` |
| Gate decision | **pass** · `local_ci_merge_gate/passed` · `allowed:true` · `findingCodes:[]` · evaluatedAt `2026-12-25T20:30:03.000Z` |
| policyDigest / bindingDigest | `sha256:11370467…147d77c` / `sha256:6e6c5389…a5521d` |
| Evidence digests | x86_64 `sha256:106432e6…09666e` · arm64 `sha256:a8c700d4…8f298f3` |
| Real-git integrator | `merged` via `ff-merge`: `7632f1dd…` → `53fc1c32…`, tree `0c4fd4e3…`, clean, 1 commit in range |
| Durable ref | `refs/heads/swarm/device-b-c1-gated` → `53fc1c32…` (created; shared HEAD untouched at `7632f1dd…`) |
| Lead next step | fast-forward the integration branch to `swarm/device-b-c1-gated` / `53fc1c32…` when desired |

## Verification actually run

- **arm64 (w797 independent, /tmp/w797-candidate-arm64, Node v24.15.0, macOS 27.0.1, arm64):** policy-unit 15/15; **C1 full runtime 8/8 pass** at `20:26:06Z` = T+2h26m06s (T+1h expiry already passed); approvals-policy 9/9; v7-approvals 2/2; v64-spec-approval 3/3; v7-egress-approval-consume-once 3/3; v10-r02-restore-reapproval 3/3; v7-approvals-ui 2/2; `node --check` rc0; secret-scan 2850 files / 0 findings (45 passing tests over 8 files).
- **Base negative control:** unpatched `7632f1dd` C1 at the same wall clock → 7 pass / 1 fail, `approval … has expired` (confirms the fix).
- **x86_64 (real Device B evidence copied from w796, sha256-verified):** policy-unit 15/15; `node --check` 3/3; static clock audit; **C1 runtime NOT RUN on B — hono missing → non-mandatory `skip`, not a pass.**

## Owner policy scope (honest)

`w797-device-b-c1-local-gate-2026-12-25`: requiredTests `policy-unit`; requiredSecurityChecks `syntax-check`; requiredArchitectureChecks `native-architecture-confirmed`; requiredArchitectures `x86_64, arm64`; requiredSuites `policy-unit, arm64-c1-approval-verification`; 24h freshness; review by `w797-independent-verifier` (local independent verification record, **not human**); ownership owner `device-b-w796` / task `w797-device-b-c1-gate` / branch `swarm/device-b-c1-gated`; merge authorization by synthetic local owner `local-owner-w797` (from delegating lead instruction, **not external identity**); runtime pins node v24.15.0 + sqlite 3.51.3; config + lockfile hashes pinned. Evidence has no signature (self-consistency digest only).

Arm64 also passed extra checks not required by policy: `c1-runtime`, the approval suites, `secret-scan`. x86_64 did not run those — not claimed. Toolchain equality not claimed (`toolchainVersions {}`; B git 2.50.1 vs A git 2.54.0).

## Known out-of-policy failures (disclosed, not masked)

Candidate adds one comment line → `app.js` 16498 → **16499** lines, breaking exact line-budget static pins:

- `v7-schedule-grid-approval.test.js`: 16/17 pass — only `S-01 grid approval wiring: app.js stays 16498 lines …` fails (`16499 !== 16498`).
- `v7-schedule-run-now-approval.test.js`: 11/12 pass — only `V7 approval run-now wiring … unchanged 16498-line app.js budget` fails (`16499 !== 16498`).

No behavioural assertion failed. 29 test files reference the 16498 pin; only these two were run here (no full L4). Both are excluded from policy coverage and absent from the arm64 pass checks. `v7-p004-spending-runtime` not run (unrelated w794 regression). Lead will refresh pins after all merges. See `known-failures.json`.

## Negative controls (all reject)

stale evidence (25h later) → `evidence/stale`; wrong-commit resealed evidence → `evidence/commit_mismatch`; tampered digest → `evidence/digest_mismatch`; target moved between gate pass and ref update in a second replica → `stage: toctou`, `target/base_moved`, target never reached candidate.

## Artifacts

`reports/evidence/device-b-git-gate-2026-12-25/`: `README.md`, `candidate.json`, `policy.json`, `requirements.json`, `evidence-x86_64.json`, `evidence-arm64.json`, `evidence-validation.json`, `gate-decision.json`, `gate-summary.json`, `integration-result.json`, `negative-controls.json`, `known-failures.json`, `digests.json`, `arm64/{host-facts.json,runs.json,run.log,raw/*}`, `x86_64/raw/*`.
Scripts: `scripts/local/w797-device-b-gate-evidence.mjs`, `scripts/local/w797-device-b-gate-integrate.mjs`.
