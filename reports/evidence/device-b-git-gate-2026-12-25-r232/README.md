# w807 — Device B context compression planner (64764fbf) Local CI gate evidence

**Status:** GATE PASS · **Candidate:** `64764fbf985be414ace8bca89c9eb3f53888295a` · **Scope:** local-only, new evidence/docs/scripts only
**Gate evaluated:** `2026-12-25T21:58:00.000Z` (explicit `now`)

> **Result:** the third real Device B commit (`64764fbf…`, tree `e7369f0a…`, parent/base `bb5af912…`)
> was bound to two `shall.localCI.evidence.v1` records, passed `evaluateLocalCIMergeGate`
> on both `x86_64` and `arm64`, and was fast-forwarded through the real-git
> `integrateLocalCICandidate` adapter in a throwaway `/tmp` replica (`ff-merge`, clean,
> target tree equals the candidate tree). The gated ref
> `refs/heads/swarm/device-b-context-planner-gated` was created at the candidate.
> The Lead's HEAD was not changed. No network, push, PR, `gh`, origin fetch, Kiorly,
> installs, or product-file edits occurred.

## Result at a glance

| Item | Value |
|---|---|
| Device B candidate | `64764fbf985be414ace8bca89c9eb3f53888295a` |
| Candidate tree | `e7369f0a8b021305474ffcec9d256e7a2fb1bc24` |
| Parent / base | `bb5af912798225b39a50c0f2a54aebc153eff105` |
| Base tree | `f78f8b9f094f1613319fa7a1cc090da82b21fcb5` |
| Candidate branch | `swarm/device-b-context-compression-planner` |
| Candidate message | `feat(context): deterministic dedupe and version-bound compression planner` |
| Candidate author/date | `vanthor-intel-worker <vanthor-intel-worker@local>` · `2026-12-26T01:54:10+04:00` (`2026-12-25T21:54:10Z`) |
| Candidate diff | 2 new files only: `packages/shall-product/src/contextCompressionPlanner.js` (2208 lines, 98302 bytes, sha256 `04100c83…72cfd1`) + `packages/shall-product/test/contextCompressionPlanner.test.js` (1135 lines, 58669 bytes, sha256 `ec45106a…6f855`) |
| Bundle | `x86_64/device-b-context-planner.bundle`, 35238 bytes, sha256 `308c7b0383576f093c130ba96283c9e9849a1fede199242ffb6122a41933ef0d` (w806 bundle, hash verified) |
| Arm64 verification (w807) | `m5-controller`, macOS 27.0.1 (26A434), Node v24.15.0 arm64: **52/52 pass**, `duration_ms 56.14175`, `node --check` both files exit 0, secret-scan 2968 files 0 findings, purity 0 hits |
| Device B x86_64 verification | `vanthor-intel-worker`, Node v24.15.0 x64: **52/52 pass**, `duration_ms 180.027614`, `node --check` both files OK, purity 0 hits; Lead-run secret-scan 2968 files 0 findings |
| Gate decision | **pass**, `allowed: true`, `code: local_ci_merge_gate/passed`, `findingCodes: []` |
| Accepted evidence | `ev-64764fbf-arm64-m5-controller`, `ev-64764fbf-x86_64-vanthor-intel-worker` |
| Integrator result | replica `/tmp/w807-localci-replica`, branch `swarm/device-b-context-compression-planner`, `bb5af912…` → `64764fbf…`, `updatedVia: ff-merge`, worktree clean, `treeMatchesCandidate: true` |
| Durable ref created | `refs/heads/swarm/device-b-context-planner-gated` → `64764fbf…` (create-only; tree `e7369f0a…`; shared HEAD/branch unchanged) |
| Negative controls | 4/4 rejected: stale evidence, wrong-commit reseal, tampered digest, target-moved TOCTOU |
| Evidence commit | the commit adding this directory and the three new `scripts/local/w807-*` files on `swarm/device-b-context-planner-gate` (child of `bb5af912…`) |

## Worktree identity / scope

- Worktree: `.worktrees/worker-807-device-b-context-gate`
- Branch: `swarm/device-b-context-planner-gate` at HEAD `bb5af912798225b39a50c0f2a54aebc153eff105` (verified before and after).
- Candidate worktree (throwaway, detached): `/tmp/w807-candidate-arm64` at `64764fbf…`; ignored `node_modules`
  symlink to the Lead's `.worktrees/lead-local-first/node_modules` (no install, no network).
- Lead's HEAD/branch were never checked out or moved. Only this evidence directory and the three
  new `scripts/local/w807-*` files are added by the evidence commit; no product file was edited.

## Candidate verification (local, object-level)

- Bundle sha256 `308c7b03…33ef0d`; `git bundle verify` → contains
  `64764fbf… refs/heads/swarm/device-b-context-compression-planner`; requires
  `bb5af912…` (present locally); okay.
- Fetched locally via
  `git fetch <bundle> refs/heads/swarm/device-b-context-compression-planner:refs/w807-verify/device-b-context-compression-planner`
  → verification ref `64764fbf…` (new local ref, no checkout). The shared branch named
  `swarm/device-b-context-compression-planner` already existed at the w806 evidence commit
  `bc3501d1c7d85d07d87fa6c95d4111439f7046e5` (parent `bb5af912…`) and was therefore **not**
  overwritten; the gate's gated ref below is the candidate pointer.
- `git rev-parse 64764fbf^{tree}` = `e7369f0a…`; `git rev-parse 64764fbf^` = `bb5af912…`;
  `git rev-parse bb5af912^{tree}` = `f78f8b9f…`; `git rev-list --count bb5af912..64764fbf` = 1.
- `git diff --name-status bb5af912 64764fbf` = exactly
  `A packages/shall-product/src/contextCompressionPlanner.js` and
  `A packages/shall-product/test/contextCompressionPlanner.test.js`; numstat 2208/0 and 1135/0.
  `git diff --check` clean. Candidate file sha256 values equal w806's `evidence.json`.
- Candidate config/lock hashes (read with `git show 64764fbf:<path>`) are pinned in the policy:
  `package.json` `9e1075b9…`, `apps/local-runtime/package.json` `27e8e87a…`,
  `packages/shall-policy/package.json` `33b72a28…`, `packages/shall-product/package.json` `6c7a4d9e…`,
  `package-lock.json` `9d1ea498…`.
- w806 raw evidence copied verbatim into `x86_64/raw/` and verified against its manifest:
  all 9 manifest file hashes/bytes match (`0` mismatches); bundle hash matches too.

## Arm64 (w807) independent verification

Detached worktree `/tmp/w807-candidate-arm64` at `64764fbf…`, `node_modules` symlinked
from `.worktrees/lead-local-first/node_modules` (ignored; no install, network off).
Host facts are in `arm64/host-facts.json`; exact per-command timestamps and raw
stdout/stderr are in `arm64/runs.json` and `arm64/raw/`.

| Run | Result | Timestamps (UTC) |
|---|---|---|
| `node --test packages/shall-product/test/contextCompressionPlanner.test.js` | tests 52, pass 52, fail 0, skipped 0, todo 0, `duration_ms 56.14175`, exit 0 | `21:56:54.879Z` → `21:56:54.961Z` |
| `node --check packages/shall-product/src/contextCompressionPlanner.js` | exit 0, no output | `21:56:54.962Z` → `21:56:54.985Z` |
| `node --check packages/shall-product/test/contextCompressionPlanner.test.js` | exit 0, no output | `21:56:54.985Z` → `21:56:55.012Z` |
| `node scripts/secret-scan.mjs` | exit 0: `secret scan passed: 2968 tracked text files, 0 findings (current tree only)` | `21:56:55.012Z` → `21:56:55.659Z` |
| w807 purity static check (comments stripped) | 0 forbidden code-line hits; `sideEffects:false` + plan/default exports present; PASS | `21:56:55.659Z` → `21:56:55.665Z` |

Purity patterns checked in `contextCompressionPlanner.js`: import declaration / dynamic import /
`require()`, `Date.now`, no-arg `new Date()`, `Math.random`, timer API, `fetch()`, `process`,
`child_process`, node I/O builtin specifier. Deterministic conversions from the injected
`now` (`Date.parse(value)`, `new Date(nowMs).toISOString()`) are allowed and not clock reads.
Raw purity text: `arm64/raw/purity-check.txt` (`hits: 0`).

Host facts: `uname -a` Darwin 27.0.0 arm64, `uname -m arm64`, `process.arch arm64`,
`sw_vers -productVersion 27.0.1`, build `26A434`, Node `v24.15.0`, git `2.54.0 (Apple Git-157)`,
hostname `Shalls-MBP`. Combined raw log: `arm64/run.log`, sha256 `a1a4f858…`.

## Device B (`x86_64`) evidence

w806's raw Device B evidence is copied verbatim into `x86_64/raw/` (`test-stdout.txt`,
`node-check.txt`, `purity-check.txt`, `device-b-commit.txt`, `evidence.json`, `manifest.json`,
`local-verify.txt`, `README.md`, `device-b-context-planner.diff`).

- Device B unit run: `tests 52`, `pass 52`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0`,
  `duration_ms 180.027614`, `NODE_TEST_EXIT=0`; stdout sha256 `c17c0ab7…21ce` (equals w806 manifest).
- Device B `node --check` both new files: `both syntax checks OK`.
- Device B purity static check: `forbidden_code_hits=NONE`, `purity_ok=true`, 22 patterns,
  `sideEffects:false` + exports present.
- w806 did not run `secret-scan`; after w806 reported that gap, the **Lead ran the real
  `node scripts/secret-scan.mjs` on Device B** in `~/vanthor/work/device-b-context-planner`
  at candidate `64764fbf…` / tree `e7369f0a…`. Raw output is copied verbatim to
  `x86_64/raw/w807-b-secret-scan.txt` (sha256
  `2a6ab9da2f091beea6f9c49a3e6d270d5f5c0a9837f6cd28b2843fb5f9e98698`):
  `START_UTC=2026-12-25T21:55:41Z`, `secret scan passed: 2968 tracked text files, 0 findings
  (current tree only)`, `SECRET_SCAN_RC=0`, `END_UTC=2026-12-25T21:55:42Z`;
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`; commit/tree lines match.

### x86_64 timestamp basis (honest limitation)

Device B's original stdout contains no wall-clock start/end. The x86_64 evidence record uses
`startedAt = 2026-12-25T21:54:10.000Z` — the actual Device B commit timestamp from
`x86_64/raw/device-b-commit.txt` (`commitDate=2026-12-26T01:54:10+04:00`; the unit and syntax
checks completed before the commit) — and `endedAt = 2026-12-25T21:55:42Z` — `END_UTC` of the
actual Lead-run Device B secret-scan. This is a **documented bracket of actual recorded anchors,
not exact per-command wall-clock times**; the Node-reported test duration is 180.027614 ms and
the secret scan ran `21:55:41Z`–`21:55:42Z`. Freshness is evaluated on the record's `endedAt`.

`w806`'s raw evidence records `deviceB.os` as a `uname` string
(`Darwin Mohameds-MBP 25.5.0 … x86_64`) and does not include `sw_vers -productVersion`.
The x86_64 record therefore uses `os: "macOS (Darwin x86_64; host Mohameds-MBP)"` rather than
claiming an unrecorded macOS product version.

## Evidence records and required coverage

Policy `w807-device-b-context-planner-local-gate-2026-12-25` v1 requires, **per architecture**
(`x86_64` + `arm64`):

| Check id | Category | x86_64 | arm64 |
|---|---|---|---|
| `context-compression-planner-unit` | test | pass (52/52) | pass (52/52) |
| `syntax-check` (both new files) | security | pass | pass |
| `secret-scan` | security | pass (2968 files, 0 findings) | pass (2968 files, 0 findings) |
| `native-architecture-confirmed` | architecture | pass | pass |
| `purity-static` (extra, not required) | security | pass | pass |

Both evidence records: `branch swarm/device-b-context-compression-planner`,
`commitSha 64764fbf…`, `treeHash e7369f0a…`, `baseSha bb5af912…`,
`candidateId cand-device-b-context-compression-planner-64764fbf`, `mergeTrainId null`, same repoId
(`sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`),
same config/lock hashes, same `runtimeVersions { node: "v24.15.0" }`.

- **x86_64 record:** `ev-64764fbf-x86_64-vanthor-intel-worker`, deviceId `vanthor-intel-worker`,
  OS `macOS (Darwin x86_64; host Mohameds-MBP)`, architecture `x86_64`, suite
  `device-b-context-planner-x86_64`, `startedAt 2026-12-25T21:54:10.000Z` →
  `endedAt 2026-12-25T21:55:42Z`, outcomes pass 5 / fail 0 / skip 0,
  `logDigest sha256:c17c0ab7…` (exact bytes of `test-stdout.txt`), digest
  `sha256:60f5d34bd343de9eaf843a1c84e4010dc76fec39737250179073b6965fa16460`.
- **arm64 record:** `ev-64764fbf-arm64-m5-controller`, deviceId `m5-controller`,
  OS `macOS 27.0.1`, architecture `arm64`, suite `device-b-context-planner-arm64-w807`,
  `startedAt 2026-12-25T21:56:54.879Z` → `endedAt 2026-12-25T21:56:55.665Z`,
  outcomes pass 5 / fail 0 / skip 0, `logDigest sha256:a1a4f858…` (exact bytes of
  `arm64/run.log`), digest
  `sha256:e7ef6cb1b183a1d8a11938b48d08900d39e8263cf356eed42901b807c59fbac8`.

`artifactHashes` for each record hash the files under its evidence subtree (all `sha256:`
prefixed, listed in `digests.json`). Evidence validation: both `valid: true`
(`evidence-validation.json`).

## Locally-owned policy and synthetic local review/authorization

- `policyId w807-device-b-context-planner-local-gate-2026-12-25`, version 1, in `policy.json`.
- Required tests: `context-compression-planner-unit`; required security: `syntax-check`,
  `secret-scan`; required architecture: `native-architecture-confirmed`; required
  architectures: `x86_64`, `arm64`; required suites: `device-b-context-planner-x86_64`,
  `device-b-context-planner-arm64-w807`.
- Freshness: `maxEvidenceAgeMs` 24h, `maxFutureSkewMs` 60s; runtime pin `node v24.15.0`;
  expected config/lock hashes pinned from the candidate commit.
- Ownership claim: owner `device-b-w806`, task `DEVICE-B-CONTEXT-COMPRESSION-PLANNER`, branch
  `swarm/device-b-context-compression-planner`, status `active`.
- Review: one approving `w807-independent-verifier` / role `independent-verifier` review
  bound to candidate `64764fbf…` at the evaluation time; `humanReview: false` — modeled
  independent arm64 verification, **not a human approval or signature**.
- Merge authorization: `local-owner-w807`, role `local-owner`, bound to candidate commit,
  base, policy and version; `kind: synthetic-local-owner-authorization`; issued at
  `2026-12-25T21:58:00.000Z`, expires `2026-12-26T09:58:00.000Z`; not an external identity.
- `prohibitSelfApproval` and `prohibitSelfAuthorization` are true and hold
  (owner `device-b-w806` differs from reviewer and actor).

## Gate digests and decision

| Digest | Value |
|---|---|
| policyDigest | `sha256:62c8a1a5550c78bda50ef49493aa97c2b414d183e3e86381bc6e204a02fc58a8` |
| candidateDigest | `sha256:751a1bb236d3b4ea752563d6e70a6a464faa67a09de051221c497a5592a6972a` |
| evidenceDigest | `sha256:5257b7f54aed375f1a1e0b28fa56b65760b91953120dcacd4fd55ccf598911c3` |
| bindingDigest | `sha256:cafc0b12d0a6527d420cdc49786f8ffe84fd9af3b0c95f1746790fa56bbbf743` |
| x86_64 evidence digest | `sha256:60f5d34bd343de9eaf843a1c84e4010dc76fec39737250179073b6965fa16460` |
| arm64 evidence digest | `sha256:e7ef6cb1b183a1d8a11938b48d08900d39e8263cf356eed42901b807c59fbac8` |

`evaluateLocalCIMergeGate({ candidate, evidenceSet: [x86, arm], policy, requirements: { now }, now })`
at `2026-12-25T21:58:00.000Z` returned `decision: "pass"`, `allowed: true`,
`code: "local_ci_merge_gate/passed"`, no findings; coverage is true for every required
check on both architectures (`gate-decision.json`, `gate-summary.json`).
Evidence age at evaluation: x86_64 ended `21:55:42Z` (138 s), arm64 ended
`21:56:55.665Z` (64.335 s); both inside 24h.

## Real-git integration proof and durable ref

`integrateLocalCICandidate` was called against a clean `git clone --shared` replica of the
local common object dir (`/tmp/w807-localci-replica`); the clone-created `origin` remote
was removed before integration (no network). Replica target branch
`swarm/device-b-context-compression-planner` was checked out at base `bb5af912…`, tree `f78f8b9f…`.

- Result: `status: "merged"`, `merged: true`, `updatedVia: "ff-merge"`, target before
  `bb5af912798225b39a50c0f2a54aebc153eff105` → after
  `64764fbf985be414ace8bca89c9eb3f53888295a`; tree after `e7369f0a…` equals the candidate
  tree; worktree clean; exactly 1 commit in the fast-forward; gateDecision equals
  `gate-decision.json` (same bindingDigest).
- Durable shared-repo ref **created** (not overwritten):
  `refs/heads/swarm/device-b-context-planner-gated` → `64764fbf…` (tree `e7369f0a…`).
  At integration time shared HEAD was still `bb5af912…` on
  `swarm/device-b-context-planner-gate`, and branch/HEAD were unchanged afterwards.
  The shared branch `swarm/device-b-context-compression-planner` stayed at its pre-existing
  w806 evidence commit `bc3501d1…` (only the `/tmp` replica reset its own branch to base).
  Local verification ref `refs/w807-verify/device-b-context-compression-planner` = `64764fbf…`.
  The Lead can fast-forward to the gated ref when ready. The Lead's branch was not merged.
- Full object: `integration-result.json`.

### Negative controls (all rejected; see `negative-controls.json`)

| Control | Outcome | Key finding codes |
|---|---|---|
| stale evidence (evaluate same records 25h later) | reject | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence (arm64 record resealed against base commit/tree) | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, coverage missing |
| tampered evidence digest (`commitSha` changed without resealing) | reject | `evidence/digest_mismatch` |
| target moved TOCTOU (`beforeRefUpdate` hook advances negative replica target) | rejected at `stage: toctou` | `target/base_moved`; target left at moved test SHA, not advanced to candidate |

The first three are pure gate evaluations over the sealed evidence; the TOCTOU control ran
in a separate throwaway `/tmp/w807-localci-negative-replica` and never touched a durable ref.

## Known limits / honest scope

- Only the declared policy checks were run. **No full L4 suite, no package-wide suite, no
  line-pin tests, no runtime/API wiring tests** were run; the candidate adds two new files
  only and the module remains a pure, standalone, unwired library.
- w807 independently re-ran the arm64 unit suite (52/52) and the security checks. The
  x86_64 unit/syntax/purity results are w806's actual Device B evidence, bound by copied
  raw files and digests; w807 did not re-run them on Device B and made no SSH/network call.
  The x86_64 secret-scan was run on Device B by the Lead at the exact candidate/tree
  (raw file and digest recorded above); w807 did not run it.
- Device B original stdout has no wall-clock start/end; the x86 `startedAt`/`endedAt` are a
  documented bracket of actual anchors (commit timestamp, Lead secret-scan END_UTC), not
  exact per-command times. The x86 record's `os` field is a Darwin x86_64 description
  because w806's raw evidence has no `sw_vers` product version.
- Evidence digests prove self-consistency only; they are not hardware/device signatures.
  Reviews and the owner authorization are explicit **synthetic local role records**, not
  human or external identities, credentials, or signatures.
- `purity-static` is recorded as extra evidence and is not required by this w807 policy.
- `digests.json` lists every evidence file except itself (final manifest recomputed after
  this README and all gate outputs existed).
- No push, PR, `gh`, origin fetch, Kiorly, or installs occurred.

## Files

| Path | What it is |
|---|---|
| `policy.json`, `candidate.json`, `requirements.json` | gate inputs (owner policy, candidate review/auth, `now`) |
| `evidence-x86_64.json`, `evidence-arm64.json`, `evidence-validation.json` | sealed commit-bound evidence + validation |
| `gate-decision.json`, `gate-summary.json` | actual `evaluateLocalCIMergeGate` decision and digest summary |
| `integration-result.json` | real-git replica `integrateLocalCICandidate` result + durable ref facts |
| `negative-controls.json` | all four negative controls |
| `digests.json` | candidate/source/bundle/evidence/policy/binding digests and final file hashes |
| `arm64/host-facts.json`, `arm64/runs.json`, `arm64/run.log`, `arm64/raw/*` | w807 independent arm64 capture |
| `x86_64/raw/*`, `x86_64/device-b-context-planner.bundle` | verbatim w806 Device B evidence + Lead-run Device B secret-scan raw + bundle |

Scripts (new, committed with this evidence):

- `scripts/local/w807-device-b-context-gate-capture-arm64.mjs` — runs/records the arm64 checks.
- `scripts/local/w807-device-b-context-gate-evidence.mjs` — writes sealed evidence/policy and evaluates the gate.
- `scripts/local/w807-device-b-context-gate-integrate.mjs` — replica integrator proof, durable ref, negative controls.

Reproduce (local only; the integrate script mutates only its `/tmp` replicas and creates the
shared gated ref if absent; re-running capture/evidence would refresh timestamps and digests):

```bash
git worktree add --detach /tmp/w807-candidate-arm64 64764fbf985be414ace8bca89c9eb3f53888295a
ln -s "$PWD/../lead-local-first/node_modules" /tmp/w807-candidate-arm64/node_modules
node scripts/local/w807-device-b-context-gate-capture-arm64.mjs --worktree=/tmp/w807-candidate-arm64
node scripts/local/w807-device-b-context-gate-evidence.mjs --now=2026-12-25T21:58:00.000Z
node scripts/local/w807-device-b-context-gate-integrate.mjs
```
