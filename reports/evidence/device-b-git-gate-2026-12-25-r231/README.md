# w804 — Device B CI workload placement (714a5952) Local CI gate evidence

**Status:** GATE PASS · **Candidate:** `714a5952d4e5c7f2c2fae3d65e99609c7d2c96fb` · **Scope:** local-only, new evidence/docs/scripts only
**Gate evaluated:** `2026-12-25T21:26:30.000Z` (explicit `now`)

> **Result:** the second real Device B commit (`714a5952…`, tree `f36194f1…`, parent/base `c1ad4c95…`)
> was bound to two `shall.localCI.evidence.v1` records, passed `evaluateLocalCIMergeGate`
> on both `x86_64` and `arm64`, and was fast-forwarded through the real-git
> `integrateLocalCICandidate` adapter in a throwaway `/tmp` replica (`ff-merge`, clean,
> target tree equals the candidate tree). The Lead's HEAD was not changed. No network,
> push, PR, `gh`, fetch from origin, Kiorly, installs, or product-file edits occurred.

## Result at a glance

| Item | Value |
|---|---|
| Device B candidate | `714a5952d4e5c7f2c2fae3d65e99609c7d2c96fb` |
| Candidate tree | `f36194f1b7a5b42824d978d26600c37832b25774` |
| Parent / base | `c1ad4c957323e105f76b256f680e71a8ce9ccf8b` |
| Base tree | `c2d08dc1fdd714b5ecbbafd9c6ef7c3ecdecbb89` |
| Candidate branch | `swarm/device-b-ci-workload-placement` |
| Candidate message | `feat(ci): deterministic architecture-aware local CI workload placement planner` |
| Candidate diff | 2 new files only: `packages/shall-product/src/ciWorkloadPlacement.js` (1409 lines, sha256 `66f5a19c…`) + `packages/shall-product/test/ciWorkloadPlacement.test.js` (969 lines, sha256 `a81ba838…`) |
| Bundle | `x86_64/device-b-ci-placement.bundle`, 22910 bytes, sha256 `4c9cc795033644507caf17fbdcae756cce101b03f45091fa0887cfff48da1411` (w803 bundle, hash verified) |
| Arm64 verification (w804) | `m5-controller`, macOS 27.0.1 (26A434), Node v24.15.0 arm64: **61/61 pass**, `duration_ms 82.6275`, `node --check` both files exit 0, secret-scan 2918 files 0 findings, purity 0 hits |
| Device B x86_64 verification | `vanthor-intel-worker`, macOS 26.5.2 (25F84), Node v24.15.0 x64: **61/61 pass**, `duration_ms 175.836674`, `node --check` both files OK, purity 0 hits, Lead-run secret-scan 2918 files 0 findings |
| Gate decision | **pass**, `allowed: true`, `code: local_ci_merge_gate/passed`, `findingCodes: []` |
| Accepted evidence | `ev-714a5952-arm64-m5-controller`, `ev-714a5952-x86_64-vanthor-intel-worker` |
| Integrator result | replica `/tmp/w804-localci-replica`, branch `swarm/device-b-ci-workload-placement`, `c1ad4c95…` → `714a5952…`, `updatedVia: ff-merge`, worktree clean, `treeMatchesCandidate: true` |
| Durable ref created | `refs/heads/swarm/device-b-ci-placement-gated` → `714a5952…` (create-only; tree `f36194f1…`; shared HEAD/branch unchanged) |
| Negative controls | 4/4 rejected: stale evidence, wrong-commit reseal, tampered digest, target-moved TOCTOU |
| Evidence commit | the commit adding this directory and the three new `scripts/local/w804-*` files on `swarm/device-b-ci-placement-gate` (child of `c1ad4c95…`) |

## Candidate verification (local, object-level)

- `git bundle verify /tmp/w804-device-b-ci-placement.bundle` → contains
  `714a5952… refs/heads/swarm/device-b-ci-workload-placement`; requires
  `c1ad4c957323e105f76b256f680e71a8ce9ccf8b` (present locally); complete; SHA-1 hash algorithm;
  bundle sha256 `4c9cc795…`.
- Fetched locally via
  `git fetch /tmp/w804-device-b-ci-placement.bundle refs/heads/swarm/device-b-ci-workload-placement:refs/heads/swarm/device-b-ci-workload-placement`
  → `refs/heads/swarm/device-b-ci-workload-placement` = `714a5952…` (new branch; no origin involved).
- `git rev-parse 714a5952^{tree}` = `f36194f1…`; `git rev-parse 714a5952^` = `c1ad4c95…`;
  `git rev-parse c1ad4c95^{tree}` = `c2d08dc1…`; `git rev-list --count c1ad4c95..714a5952` = 1.
- `git diff --name-status c1ad4c95 714a5952` = exactly `A packages/shall-product/src/ciWorkloadPlacement.js`
  and `A packages/shall-product/test/ciWorkloadPlacement.test.js`; numstat 1409/0 and 969/0.
  `git diff --check` clean. Candidate file sha256 values equal w803's `evidence.json`.
- Candidate config/lock hashes (read with `git show 714a5952:<path>`) are pinned in the policy.
  `package.json` and `package-lock.json` are byte-identical to base (`9e1075b9…`, `9d1ea498…`).
- The Lead's worktree/branch was not checked out or modified. Lead HEAD was `c1ad4c95…` at
  evidence-build time; `refs/heads/main` was untouched.

## Arm64 (w804) independent verification

Detached worktree `/tmp/w804-candidate-arm64` at `714a5952…`, `node_modules` symlinked
read-only from `.worktrees/lead-local-first/node_modules` (ignored; no install, network off).
Host facts are in `arm64/host-facts.json`; exact per-command timestamps and raw stdout/stderr
are in `arm64/runs.json` and `arm64/raw/`.

| Run | Result | Timestamps (UTC) |
|---|---|---|
| `node --test packages/shall-product/test/ciWorkloadPlacement.test.js` | tests 61, pass 61, fail 0, skipped 0, `duration_ms 82.6275`, exit 0 | `21:25:48.649Z` → `21:25:48.771Z` |
| `node --check packages/shall-product/src/ciWorkloadPlacement.js` | exit 0, no output | `21:25:48.772Z` → `21:25:48.807Z` |
| `node --check packages/shall-product/test/ciWorkloadPlacement.test.js` | exit 0, no output | `21:25:48.808Z` → `21:25:48.844Z` |
| `node scripts/secret-scan.mjs` | exit 0: `secret scan passed: 2918 tracked text files, 0 findings (current tree only)` | `21:25:48.844Z` → `21:25:50.253Z` |
| w804 purity static check (comments stripped) | 0 forbidden code-line hits; PASS | `21:25:50.253Z` → `21:25:50.258Z` |

Purity patterns checked in `ciWorkloadPlacement.js`: import declaration / dynamic import /
`require()`, `Date.now`, no-arg `new Date()`, `Math.random`, timer API, `fetch()`, `process`,
`child_process`, node I/O builtin specifier. Deterministic conversions from the injected
`now` (`Date.parse(value)`, `new Date(nowMs).toISOString()`) are allowed and present.

Host facts: `uname -a` Darwin 27.0.0 arm64, `uname -m arm64`, `process.arch arm64`,
`sw_vers -productVersion 27.0.1`, build `26A434`, Node `v24.15.0`, git `2.54.0 (Apple Git-157)`,
hostname `Shalls-MBP`. Combined raw log: `arm64/run.log`, sha256 `515d52d4…`.

## Device B (`x86_64`) evidence

w803's raw Device B evidence is copied verbatim into `x86_64/raw/` (`test-stdout.txt`,
`node-check.txt`, `purity-check.txt`, `device-b-commit.txt`, `evidence.json`, `manifest.json`).
The bundle is copied as `x86_64/device-b-ci-placement.bundle`.

- Device B unit run: `tests 61`, `pass 61`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`,
  `duration_ms 175.836674`, `EXIT_CODE=0`; stdout sha256 `3b57a996…` (equals w803 manifest).
- Device B `node --check` both new files: `CHECK_SRC_OK`, `CHECK_TEST_OK`.
- Device B purity static check: `NONE` forbidden code-line hits (comment mention only).
- `w803` did not run `secret-scan`; after w804 reported that gap, the **Lead ran the real
  `node scripts/secret-scan.mjs` on Device B** in `~/vanthor/work/device-b-ci-placement`
  at candidate `714a5952…` / tree `f36194f1…`. Raw output is copied verbatim to
  `x86_64/raw/w804-b-secret-scan.txt` (sha256 `c03992274fa148c4d30857eb8a63f36af06803a006d4f7a0a46e62b65f61ebb6`):
  `START_UTC=2026-12-25T21:24:49Z`, `secret scan passed: 2918 tracked text files, 0 findings
  (current tree only)`, `SECRET_SCAN_RC=0`, `END_UTC=2026-12-25T21:24:51Z`;
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`; commit/tree lines match.

### x86_64 timestamp basis (honest limitation)

Device B's original stdout contains no wall-clock start/end. The x86_64 evidence record uses
`startedAt = 2026-12-25T21:21:23.000Z` — the actual Device B commit timestamp from
`x86_64/raw/device-b-commit.txt` (`commitDate=2026-12-26T01:21:23+04:00`; the unit and syntax
checks completed before the commit) — and `endedAt = 2026-12-25T21:24:51Z` — `END_UTC` of the
actual Lead-run Device B secret-scan. This is a **documented bracket of actual recorded anchors,
not exact per-command wall-clock times**; the Node-reported test duration is 175.836674 ms and
the secret scan ran `21:24:49Z`–`21:24:51Z`. Freshness is evaluated on the record's `endedAt`.

## Evidence records and required coverage

Policy `w804-device-b-ci-placement-local-gate-2026-12-25` v1 requires, **per architecture**
(`x86_64` + `arm64`):

| Check id | Category | x86_64 | arm64 |
|---|---|---|---|
| `ci-workload-placement-unit` | test | pass (61/61) | pass (61/61) |
| `syntax-check` (both new files) | security | pass | pass |
| `secret-scan` | security | pass (2918 files, 0 findings) | pass (2918 files, 0 findings) |
| `native-architecture-confirmed` | architecture | pass | pass |
| `purity-static` (extra, not required) | security | pass | pass |

Both evidence records: `branch swarm/device-b-ci-workload-placement`,
`commitSha 714a5952…`, `treeHash f36194f1…`, `baseSha c1ad4c95…`,
`candidateId cand-device-b-ci-placement-714a5952`, `mergeTrainId null`, same repoId
(`sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`),
same config/lock hashes, same `runtimeVersions { node: "v24.15.0" }`.

- **x86_64 record:** `ev-714a5952-x86_64-vanthor-intel-worker`, deviceId `vanthor-intel-worker`,
  OS `macOS 26.5.2`, architecture `x86_64`, suite `device-b-ci-placement-x86_64`,
  `startedAt 2026-12-25T21:21:23.000Z` → `endedAt 2026-12-25T21:24:51Z`,
  outcomes pass 5 / fail 0 / skip 0, `logDigest sha256:3b57a996…` (exact bytes of
  `test-stdout.txt`), digest `sha256:4b417e2d46336ad1f10498a0f9d52e044c8c4cc615c67bbdba4c5229e4465be6`.
- **arm64 record:** `ev-714a5952-arm64-m5-controller`, deviceId `m5-controller`,
  OS `macOS 27.0.1`, architecture `arm64`, suite `device-b-ci-placement-arm64-w804`,
  `startedAt 2026-12-25T21:25:48.649Z` → `endedAt 2026-12-25T21:25:50.258Z`,
  outcomes pass 5 / fail 0 / skip 0, `logDigest sha256:515d52d4…` (exact bytes of
  `arm64/run.log`), digest `sha256:622f659438d85a041bdbf5e34dfcbbc80bd6615082057c36da2939992f83c323`.

`artifactHashes` for each record hash the files under its evidence subtree (all `sha256:`
prefixed, listed in `digests.json`). Evidence validation: both `valid: true`
(`evidence-validation.json`).

## Locally-owned policy and synthetic local review/authorization

- `policyId w804-device-b-ci-placement-local-gate-2026-12-25`, version 1, in `policy.json`.
- Required tests: `ci-workload-placement-unit`; required security: `syntax-check`,
  `secret-scan`; required architecture: `native-architecture-confirmed`; required
  architectures: `x86_64`, `arm64`; required suites: `device-b-ci-placement-x86_64`,
  `device-b-ci-placement-arm64-w804`.
- Freshness: `maxEvidenceAgeMs` 24h, `maxFutureSkewMs` 60s; runtime pin `node v24.15.0`;
  expected config/lock hashes pinned from the candidate commit.
- Ownership claim: owner `device-b-w803`, task `DEVICE-B-CI-PLACEMENT`, branch
  `swarm/device-b-ci-workload-placement`, status `active`.
- Review: one approving `w804-independent-verifier` / role `independent-verifier` review
  bound to candidate `714a5952…` at the evaluation time; `humanReview: false` — modeled
  independent arm64 verification, **not a human approval or signature**.
- Merge authorization: `local-owner-w804`, role `local-owner`, bound to candidate commit,
  base, policy and version; `kind: synthetic-local-owner-authorization`; issued at
  `2026-12-25T21:26:30.000Z`, expires `2026-12-26T09:26:30.000Z`; not an external identity.
- `prohibitSelfApproval` and `prohibitSelfAuthorization` are true and hold
  (owner `device-b-w803` differs from reviewer and actor).

## Gate digests and decision

| Digest | Value |
|---|---|
| policyDigest | `sha256:38b36c989d69858c208e22b32c7e2e35e12a7f660abb09c809e53b109d9142fd` |
| candidateDigest | `sha256:5af14878e342574911335823ce1c1e58752ea853325ee21f9b35ef26ad243b30` |
| evidenceDigest | `sha256:7c1974b24b2ae970df9bbf92fad111dad76f3231c53e66c379589034f3391158` |
| bindingDigest | `sha256:baedac1dbec4d0fdf492ef27989c5571d36292f5f27c53534a06c1144808cfc3` |
| x86_64 evidence digest | `sha256:4b417e2d46336ad1f10498a0f9d52e044c8c4cc615c67bbdba4c5229e4465be6` |
| arm64 evidence digest | `sha256:622f659438d85a041bdbf5e34dfcbbc80bd6615082057c36da2939992f83c323` |

`evaluateLocalCIMergeGate({ candidate, evidenceSet: [x86, arm], policy, requirements: { now }, now })`
at `2026-12-25T21:26:30.000Z` returned `decision: "pass"`, `allowed: true`,
`code: "local_ci_merge_gate/passed"`, no findings; coverage is true for every required
check on both architectures (`gate-decision.json`, `gate-summary.json`).

## Real-git integration proof and durable ref

`integrateLocalCICandidate` was called against a clean `git clone --shared` replica of the
local common object dir (`/tmp/w804-localci-replica`); the clone-created `origin` remote
was removed before integration (no network). Replica target branch
`swarm/device-b-ci-workload-placement` was checked out at base `c1ad4c95…`, tree `c2d08dc1…`.

- Result: `status: "merged"`, `merged: true`, `updatedVia: "ff-merge"`, target before
  `c1ad4c957323e105f76b256f680e71a8ce9ccf8b` → after
  `714a5952d4e5c7f2c2fae3d65e99609c7d2c96fb`; tree after `f36194f1…` equals the candidate
  tree; worktree clean; exactly 1 commit in the fast-forward; gateDecision equals
  `gate-decision.json` (same bindingDigest).
- Durable shared-repo ref **created** (not overwritten):
  `refs/heads/swarm/device-b-ci-placement-gated` → `714a5952…` (tree `f36194f1…`).
  At integration time shared HEAD was still `c1ad4c95…` on
  `swarm/device-b-ci-placement-gate`, and branch/HEAD were unchanged afterwards.
  The Lead can fast-forward to the candidate when ready. The Lead's branch was not merged.
- Full object: `integration-result.json`.

### Negative controls (all rejected; see `negative-controls.json`)

| Control | Outcome | Key finding codes |
|---|---|---|
| stale evidence (evaluate same records 25h later) | reject | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence (arm64 record resealed against base commit/tree) | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, coverage missing |
| tampered evidence digest (`commitSha` changed without resealing) | reject | `evidence/digest_mismatch` |
| target moved TOCTOU (`beforeRefUpdate` hook advances negative replica target) | rejected at `stage: toctou` | `target/base_moved`; target left at moved test SHA, not advanced to candidate |

The first three are pure gate evaluations over the sealed evidence; the TOCTOU control ran
in a separate throwaway `/tmp/w804-localci-negative-replica` and never touched a durable ref.

## Known limits / honest scope

- Only the declared policy checks were run. **No full L4 suite, no package-wide suite, no
  line-pin tests, no runtime/API wiring tests** were run; the candidate adds two new files
  only and the module remains a pure, standalone, unwired library.
- w804 independently re-ran the arm64 unit suite (61/61) and the security checks. The
  x86_64 unit/syntax/purity results are w803's actual Device B evidence, bound by copied
  raw files and digests; w804 did not re-run them on Device B. The x86_64 secret-scan was
  run on Device B by the Lead at the exact candidate/tree (raw file and digest recorded
  above); w804 did not run SSH or network.
- Device B original stdout has no wall-clock start/end; the x86 `startedAt`/`endedAt` are a
  documented bracket of actual anchors (commit timestamp, Lead secret-scan END_UTC), not
  exact per-command times. See "x86_64 timestamp basis".
- Evidence digests prove self-consistency only; they are not hardware/device signatures.
  Reviews and the owner authorization are explicit **synthetic local role records**, not
  human or external identities, credentials, or signatures.
- The earlier 21:24:38Z manual arm64 test run (61/61, 83.239167ms) was a pre-run before the
  capture script; the recorded evidence is the captured run at 21:25:48Z (61/61, 82.6275ms).
- `refs/heads/swarm/device-b-ci-workload-placement` and
  `refs/heads/swarm/device-b-ci-placement-gated` both point at `714a5952…`; the Lead's
  branch/HEAD were not moved. No push, PR, `gh`, origin fetch, Kiorly, or installs occurred.

## Files

| Path | What it is |
|---|---|
| `policy.json`, `candidate.json`, `requirements.json` | gate inputs (owner policy, candidate review/auth, `now`) |
| `evidence-x86_64.json`, `evidence-arm64.json`, `evidence-validation.json` | sealed commit-bound evidence + validation |
| `gate-decision.json`, `gate-summary.json` | actual `evaluateLocalCIMergeGate` decision and digest summary |
| `integration-result.json` | real-git replica `integrateLocalCICandidate` result + durable ref facts |
| `negative-controls.json` | all four negative controls |
| `digests.json` | candidate/source/bundle/evidence/policy/binding digests and file hashes |
| `arm64/host-facts.json`, `arm64/runs.json`, `arm64/run.log`, `arm64/raw/*` | w804 independent arm64 capture |
| `x86_64/raw/*`, `x86_64/device-b-ci-placement.bundle` | verbatim w803 Device B evidence + Lead-run Device B secret-scan raw + bundle |

Scripts (new, committed with this evidence):

- `scripts/local/w804-device-b-placement-capture-arm64.mjs` — runs/records the arm64 checks.
- `scripts/local/w804-device-b-placement-gate-evidence.mjs` — writes sealed evidence/policy and evaluates the gate.
- `scripts/local/w804-device-b-placement-gate-integrate.mjs` — replica integrator proof, durable ref, negative controls.

Reproduce (local only; the integrate script mutates only its `/tmp` replicas and creates the
shared gated ref if absent; re-running capture/evidence would refresh timestamps and digests):

```bash
git bundle verify /tmp/w804-device-b-ci-placement.bundle
git worktree add --detach /tmp/w804-candidate-arm64 714a5952d4e5c7f2c2fae3d65e99609c7d2c96fb
ln -s "$PWD/../lead-local-first/node_modules" /tmp/w804-candidate-arm64/node_modules
node scripts/local/w804-device-b-placement-capture-arm64.mjs --worktree=/tmp/w804-candidate-arm64
node scripts/local/w804-device-b-placement-gate-evidence.mjs --now=2026-12-25T21:26:30.000Z
node scripts/local/w804-device-b-placement-gate-integrate.mjs
```
