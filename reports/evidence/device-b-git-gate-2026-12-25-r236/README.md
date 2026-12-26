# w825 — Device B worktree-ownership-planner (1db46c91) Local CI gate evidence

**Status: GATE PASS (local only).** w825 independently reproduced the sixth
real Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-worktree-ownership-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `1db46c9113133fe33e8fa5cf1c3b6bea33a0a235` |
| Candidate tree / parent | `3e487bca903c9f8b0797f1e644e7df711c8ad72c` / `32c6857b7e3b342b106419e45817f7c93143dcb2` |
| Base | `32c6857b7e3b342b106419e45817f7c93143dcb2` (tree `56e368ee209424b111847d1a7eb40d43f835201d`) |
| Chain | `32c6857b` → `1db46c91`; exactly 1 commit |
| Cumulative diff vs base | exactly 2 new files, +3490 lines: `packages/shall-product/src/worktreeOwnershipPlanner.js` (2007 lines, 79491 bytes, sha256 `cf88b8f8…`) and `packages/shall-product/test/worktreeOwnershipPlanner.test.js` (1483 lines, 64208 bytes, sha256 `e2665daa…`) |
| Candidate blobs sha256 | source `cf88b8f8c94902cfd880e850a720920e298b9200d2af0aa0a1ae1a3ba4411ec4`; test `e2665daa10c19d470c2e408bb2384f25934a6555b0067e0d44518711d92eb8a4` |
| Bundle | `x86_64/device-b-worktree-ownership.bundle`, 30435 bytes, sha256 `61f9d504cc17709f0b0206ccb815e012a79cc54bc76b989c46c6516d3014ae84` |
| arm64 independent run (w825) | **85/85 pass**, fail/skip/todo 0, `duration_ms 68.008`, exit 0 |
| x86_64 Device B run (w824) | **85/85 pass**, fail/skip/todo 0, `duration_ms 161.603553`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 (w825) and x86_64 (w824) |
| Secret scan | arm64 w825 3254 tracked text files / 0 findings, exit 0; Lead-run Device B x86_64 at exact candidate/tree 3254 / 0, rc 0 |
| Purity static scan | arm64 w825 0 forbidden code hits; Device B w824 0 forbidden hits, pass true |
| Gate decision | `pass`, allowed `true`, `findingCodes: []`, required coverage true on both architectures |
| Gate binding digest | `sha256:739313846fcec1d301b45cbdab432345adc951aa5f77de04eaa8d4b985a1820f` |
| Real-git replica integration | `merged` via `ff-merge`: `32c6857b` → `1db46c91`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-worktree-ownership-gated` → `1db46c91` (created create-only, tree `3e487bca…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-825-device-b-ownership-gate`, branch
  `swarm/device-b-worktree-ownership-gate`, initial/final pre-evidence-commit
  HEAD `32c6857b7e3b342b106419e45817f7c93143dcb2`.
- The existing branch `swarm/device-b-worktree-ownership-planner` was at the
  w824 evidence commit `90dc19473b7c1526b9728feb5264445dff4f30bc` before and
  after this gate and was not overwritten. The bundle was fetched, for
  verification only, into `refs/w825-verify/device-b-worktree-ownership` at
  `1db46c91…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w825-candidate-arm64` (created with `git worktree add --detach`), with
  the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network). Only
  untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `32c6857b7e3b342b106419e45817f7c93143dcb2`, branch
  `local-first/2026-12-24-steer` (unchanged). Worker HEAD/branch were also
  unchanged by the gate. The only shared-ref additions made by w825 are the
  `w825-verify` ref and `refs/heads/swarm/device-b-worktree-ownership-gated`;
  the candidate branch stayed at `90dc1947…`.

## Candidate verification (local, object-level)

- `git bundle verify` → okay; the bundle lists
  `1db46c9113133fe33e8fa5cf1c3b6bea33a0a235 refs/heads/swarm/device-b-worktree-ownership-planner`
  and requires `32c6857b7e3b342b106419e45817f7c93143dcb2`; sha256 equals the
  w824 manifest value above (`61f9d504…`).
- Fetched to `refs/w825-verify/device-b-worktree-ownership`; commit/tree/parent
  verified equal to the assigned values; `git rev-list --count base..candidate`
  = 1; parent is base `32c6857b…`.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/worktreeOwnershipPlanner.js` and
  `A packages/shall-product/test/worktreeOwnershipPlanner.test.js`; numstat
  2007/0 and 1483/0; `git show candidate:<file>` sha256/line/byte counts equal
  the values above.
- `fetch.stdout.txt` records an initial `git fetch "$BUNDLE" HEAD:…` attempt
  that failed (`couldn't find remote ref HEAD`) because this bundle advertises
  only the branch ref; the explicit
  `refs/heads/swarm/device-b-worktree-ownership-planner:refs/w825-verify/device-b-worktree-ownership`
  fetch then succeeded.

## Arm64 (w825) independent verification

Produced by `scripts/local/w825-device-b-ownership-gate-capture-arm64.mjs`
against `/tmp/w825-candidate-arm64`, with exact UTC start/end per command in
`arm64/runs.json` and raw stdout/stderr under `arm64/raw/`.

- Host: hostname `Shalls-MBP`, `uname -m arm64`, Node `v24.15.0`
  (`process.arch arm64`), macOS 27.0.1 build 26A434, git 2.54.0 (Apple Git-157).
- Unit command: `node --test packages/shall-product/test/worktreeOwnershipPlanner.test.js`.
  Parsed raw output: `tests 85`, `suites 0`, `pass 85`, `fail 0`,
  `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 68.008`; exit 0.
  Run window `2026-12-26T01:41:38.250Z` .. `01:41:38.349Z` (elapsed 98.381 ms;
  Node-reported `duration_ms` 68.008). Raw stdout has 85 check-mark lines.
- Syntax: `node --check` on source and test, both exit 0, no stdout/stderr
  (`01:41:38.350Z`..`01:41:38.374Z` and `01:41:38.375Z`..`01:41:38.399Z`).
- Secret scan: `node scripts/secret-scan.mjs` exit 0, stdout
  `secret scan passed: 3254 tracked text files, 0 findings (current tree only)`;
  stderr empty; window `01:41:38.400Z`..`01:41:39.119Z` (elapsed 719.303 ms).
- Purity static check (comments stripped): 0 hits over the 11 patterns
  (static import, dynamic import, require(), Math.random, Date.now, zero-arg
  new Date(), timers, network APIs, process, node builtin import, node I/O
  builtin specifier). `sideEffects: false`, `deletesAnything: false`,
  `autoMerge: false`, `performed: false` literals present;
  `export function planWorktreeOwnership`, `WORKTREE_OWNERSHIP_PLAN_SCHEMA`
  and `export default planWorktreeOwnership` present. See
  `arm64/raw/purity-check.txt`.
- Host facts: `arm64/host-facts.json`; candidate worktree HEAD/tree/parent/base
  verified in the capture script.
- Combined arm64 log: `arm64/run.log.txt` (named `.txt` because this repo's
  `.gitignore` ignores `*.log`; every evidence file must be tracked so
  `digests.json.files` can bind it). sha256 `5cb6617c…`; `arm64/runs.json`
  records `runLog: run.log.txt`.

## Device B (`x86_64`) evidence

Copied unchanged from w824's committed evidence directory
(`reports/evidence/device-b-dev-r236-worktree-ownership/`) into `x86_64/raw/`
(16 manifest-listed files plus its `manifest.json`), plus the bundle in
`x86_64/device-b-worktree-ownership.bundle` and the Lead-run B secret scan as
`x86_64/raw/w825-b-secret-scan.txt`. All 16 manifest-listed files match every
sha256/size it lists; the manifest itself is also present and copied.

- Host: ssh alias `vanthor-intel-worker`, host `Mohameds-MBP`, Darwin x86_64,
  `/usr/local/bin/node v24.15.0`, git 2.50.1 (Apple Git-155).
- Unit command (post-commit, exact assignment command):
  `/usr/local/bin/node --test packages/shall-product/test/worktreeOwnershipPlanner.test.js`;
  raw stdout `x86_64/raw/test-stdout.txt`, sha256
  `8db536aa74c61d1a17d55d5e95d14331195987b51177209e47d323e83470405a`:
  `tests 85`, `suites 0`, `pass 85`, `fail 0`, `cancelled 0`, `skipped 0`,
  `todo 0`, `duration_ms 161.603553`; exit 0 (`test-exit.txt` `test_exit=0`);
  stderr empty. 85 check-mark lines. w824 also recorded an earlier
  post-commit verification run `verificationRunDurationMs 167.835269` and
  `verificationRunWallMs 283` in `evidence.json`.
- Syntax: `x86_64/raw/node-check.txt` has `node --check src exit=0` and
  `node --check test exit=0`, Node v24.15.0 and candidate `1db46c91…`.
- Purity: `x86_64/raw/purity-check.txt` JSON: `forbiddenHits: []`,
  `pass: true`, all nine rules true (no imports/from/require/dynamic import/
  zero-arg Date; hasSideEffectsFalse, hasDeletesAnythingFalse,
  hasAutoMergeFalse, hasPerformedFalse), bytes 79491, lines 2007.
- Device B own secret scan: `x86_64/raw/secret-scan.txt`
  `secret scan passed: 3254 tracked text files, 0 findings (current tree only)`,
  `secret_exit=0`.
- Lead-run Device B secret scan at the exact candidate/tree
  (`x86_64/raw/w825-b-secret-scan.txt`, 291 bytes, sha256
  `259939412e731288d5197f79f59417db2a3cd3addcda18311c1bc4a275811692`):
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`,
  `COMMIT=1db46c91… TREE=3e487bca…`,
  `START_UTC=2026-12-26T01:39:57Z`, `END_UTC=2026-12-26T01:39:59Z`,
  `secret scan passed: 3254 tracked text files, 0 findings (current tree only)`,
  `SECRET_SCAN_RC=0`. This is the authoritative gate scan raw.

### x86_64 timestamp basis (honest limitation)

Device B's captured output has no per-command wall-clock start/end. As in the
prior w811/w816 pattern, the evidence `startedAt`/`endedAt` are a documented
bracket built from actual recorded anchors, not exact per-command timestamps:

- `startedAt = 2026-12-26T01:37:31.000Z` = Device B commit time parsed from
  `x86_64/raw/commit.txt` (`CommitDate: Sat Dec 26 05:37:31 2026 +0400`), which
  equals `evidence.json` `candidate.committedAt`. Unit and syntax runs happened
  before the commit.
- `endedAt = 2026-12-26T01:39:59Z` = `END_UTC` of the Lead-run Device B
  secret-scan raw output (the last x86 check; `START_UTC` is `01:39:57Z`).
- Gate `now = 2026-12-26T01:42:31.000Z` (both evidence records are inside the
  24 h freshness window: x86 bracket age 152 s; arm64 age ~51.9 s).
- The x86 Node-reported test `duration_ms` 161.603553 is exact.

## Evidence records and required coverage

Two `shall.localCI.evidence.v1` records were built by
`scripts/local/w825-device-b-ownership-gate-evidence.mjs` (all counts re-parsed
from raw output and asserted), both validated (`evidence-validation.json`,
both `valid: true`, code `evidence/valid`):

| Field | x86_64 (Device B) | arm64 (w825 / m5-controller) |
| --- | --- | --- |
| evidenceId | `ev-1db46c91-x86_64-vanthor-intel-worker` | `ev-1db46c91-arm64-m5-controller` |
| architecture | `x86_64` | `arm64` |
| suiteId | `device-b-worktree-ownership-x86_64` | `device-b-worktree-ownership-arm64-w825` |
| os | `macOS (Darwin x86_64; host Mohameds-MBP)` | `macOS 27.0.1` |
| runtime | node `v24.15.0` | node `v24.15.0` |
| startedAt / endedAt | `01:37:31.000Z` / `01:39:59Z` | `01:41:38.250Z` / `01:41:39.123Z` |
| evidence digest | `sha256:f49d3c6c45389e4b7a39831429f28fca634cec4b44151a254877e02bd1e74fd6` | `sha256:2192a8a1481877b7a360467750b39438d637ddf3bd7b24979c97df64128709a7` |
| logDigest | `sha256:8db536aa74c6…` (Device B test stdout) | `sha256:5cb6617c35d8…` (arm64 run.log.txt) |
| artifactHashes | 19 files under `x86_64/` | 12 files under `arm64/` |

Both records carry pass checks for:
`worktree-ownership-planner-unit` (test), `syntax-check` (security),
`secret-scan` (security), `purity-static` (security; optional extra) and
`native-architecture-confirmed` (architecture). `coverage` in
`gate-decision.json` shows all required tests/security/architecture checks
true on both architectures, one accepted evidence record each.

Evidence digest algorithm note: `createLocalCIEvidence` canonicalises the
record body and seals `digest`; validation recomputes it. Evidence digests
prove self-consistency only (no hardware/device signature).

## Locally-owned policy and synthetic local review/authorization

`policy.json` (`w825-device-b-worktree-ownership-local-gate-2026-12-26`,
version 1, `shall.localCI.mergePolicy.v1`) requires:

- tests `worktree-ownership-planner-unit`; security `syntax-check`,
  `secret-scan`; architecture `native-architecture-confirmed`; architectures
  `x86_64`, `arm64`; suites `device-b-worktree-ownership-x86_64`,
  `device-b-worktree-ownership-arm64-w825`.
- freshness 24 h (`maxEvidenceAgeMs 86400000`), max future skew 60 s;
  node runtime `v24.15.0`; candidate config/lockfile hashes read from the
  candidate commit.
- ownership: ownerId `device-b-w824`, taskId `DEVICE-B-WORKTREE-OWNERSHIP-PLANNER`,
  branch `swarm/device-b-worktree-ownership-planner`, allowed status `active`.
- review: one approval from required reviewer `w825-independent-verifier`
  with role `independent-verifier`, no self-approval.
- mergeAuthorization: actor `local-owner-w825`, role `local-owner`,
  no self-authorization.

`purity-static` is carried in both evidence records as a pass check but is
*not* required by the policy (`extraEvidenceChecksNotRequiredByPolicy`).

The review (`review-w825-independent-verifier-1db46c91`) and authorization
(`owner-auth-w825-device-b-worktree-ownership-1db46c91`, issued at gate now
`01:42:31Z`, expires 12 h later at `13:42:31Z`) are **explicit synthetic local
records, not human or external review and not cryptographic signatures**.
`candidate.json` marks `humanReview: false`; `kind` values are
`local-independent-verification` and `synthetic-local-owner-authorization`.
The delegating Lead instructions provide this local owner authorization; no
external identity is implied.

## Gate digests and decision

`requirements.json` = `{ "now": "2026-12-26T01:42:31.000Z" }`;
`gate-decision.json` evaluated with that explicit now:

- `decision: "pass"`, `allowed: true`, `code: "local_ci_merge_gate/passed"`,
  `findingCodes: []`, `findings: []`.
- policyDigest `sha256:e317ad6c1d5d0f1953fa8b3452b09b54d52cd189886851c2934243c3512dd0dd`
- candidateDigest `sha256:0cdfa578315d31460642c96cbeac38bc67a4eac44fbfbeb567e88fbe33704523`
- evidenceDigest `sha256:b56811bd73e3c473c8e6ff37061656f13dd361bdb1a96e32b828008229e658db`
- bindingDigest `sha256:739313846fcec1d301b45cbdab432345adc951aa5f77de04eaa8d4b985a1820f`
- acceptedEvidenceIds: `ev-1db46c91-arm64-m5-controller`,
  `ev-1db46c91-x86_64-vanthor-intel-worker` (input order).

`gate-summary.json` records facts, policy scope and limitations;
`digests.json` binds the gate digests plus sha256 for every evidence file
(`finalizedAt` marks the final manifest; digests.json itself is excluded).
The evidence `repoId` is
`sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.

## Real-git integration proof and durable ref

`scripts/local/w825-device-b-ownership-gate-integrate.mjs` cloned the local
object store with `git clone --shared` into `/tmp/w825-localci-replica`,
removed its clone-created origin remote (0 remotes), checked out the target
branch at base, then called the real-git integrator
`integrateLocalCICandidate` from
`apps/local-runtime/src/localCIMergeGateIntegrator.js` with the stored
candidate/evidence/policy/requirements and `now` above.

- Result: `status: "merged"`, `merged: true`, `updatedVia: "ff-merge"`;
  target `refs/heads/swarm/device-b-worktree-ownership-planner` in the replica:
  before `32c6857b…` (tree `56e368ee…`), after `1db46c91…` (tree `3e487bca…`),
  HEAD after `1db46c91…`;
  `treeMatchesCandidate: true`; `candidateTreeHash == mergedTreeHash ==
  3e487bca903c9f8b0797f1e644e7df711c8ad72c`; `fastForward.isDescendant: true`,
  exactly 1 commit in range; replica worktree clean; no remotes.
- Integrator gate decision binding equals the stored gate decision
  (`bindingDigest 73931384…`).
- Durable shared local ref created create-only with expected-zero old value:
  `refs/heads/swarm/device-b-worktree-ownership-gated` → `1db46c91…`, tree
  `3e487bca…`, parent `32c6857b…`. It was absent before and was created by
  this gate.
- Shared refs check (`refs-check.txt`): candidate branch stayed at
  `90dc19473b7c1526b9728feb5264445dff4f30bc`; verify ref is `1db46c91…`;
  worker HEAD remained `32c6857b…` on
  `swarm/device-b-worktree-ownership-gate`; Lead worktree read-only observed at
  `32c6857b…` on `local-first/2026-12-24-steer`; main checkout observed at
  `746928e1…` on main (unchanged by w825).
- `integration-result.json` holds before/after, tree proof, durable-ref
  record and shared-ref snapshot. The label `workerHead` is this worker's
  worktree HEAD, not the Lead worktree.

### Negative controls (all rejected; see `negative-controls.json`)

| Control | Outcome | Key finding codes |
| --- | --- | --- |
| stale evidence (same sealed evidence at now + 25 h = `2026-12-27T02:42:31.000Z`) | reject | `authorization/expired`, `evidence/stale` |
| wrong-commit evidence (arm64 resealed against base commit/tree) | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, missing coverage codes |
| tampered evidence digest (arm64 commitSha edited without reseal) | reject | `evidence/digest_mismatch`, missing coverage codes |
| target moved TOCTOU (negative replica advances target between gate pass and final re-read; `beforeRefUpdate` hook) | rejected at `toctou` | `target/base_moved`; final target stays moved sha `4aa1a255…`; `targetUnchangedByIntegrator: true` |

The TOCTOU control ran in `/tmp/w825-localci-negative-replica` only and never
advanced a shared ref.

## Known limits / honest scope

- **Not a full-suite claim.** Only the new `worktreeOwnershipPlanner.test.js`
  suite (85 tests) was run on each architecture plus syntax/purity/secret
  scans. No full L4, no package-wide suite, no line-pin/static corpus tests,
  no runtime/API wiring tests were run (the module is a new pure standalone
  library; candidate adds two new files only).
- The change is **not merged into main**, not pushed and not published; the
  gated ref is a local shared ref only. The gate PASS covers the declared
  policy checks on the exact candidate/tree; it is not a claim of product
  integration or production readiness.
- x86_64 timestamps are a documented anchor bracket (commit time to Lead
  secret-scan end), not exact per-command wall-clock times (see above).
  Arm64 timestamps are exact capture start/end.
- Evidence digests show self-consistency of the evidence bytes and bindings;
  they do not prove hardware identity or provide a device signature. The
  local review/authorization are synthetic local records, not human/external.
- Policy requires a pass on both architectures for the declared checks; the
  policy was created locally by w825 from the delegating Lead's instructions.
- Purity static is recorded in both evidence records but is optional (not a
  policy requirement).
- w824's evidence remains the Device B source evidence for x86_64; w825 did
  not re-run Device B. w825 independently reproduced arm64 and ran the Lead's
  raw B secret scan through the gate policy. No x86_64 hardware identity is
  attested beyond the copied w824 raw files and the Lead scan raw.
- `arm64/run.log.txt` is the combined log file name (the repo ignores `*.log`);
  `runs.json.runLog` and the evidence `logDigest` name/sha match it.
- No product source/test files were edited by w825; all new files are under
  this evidence directory and `scripts/local/w825-*`.

## Commands (reproduction trail)

```sh
# in .worktrees/worker-825-device-b-ownership-gate at base 32c6857b
BUNDLE=../worker-824-device-b-worktree-ownership/reports/evidence/device-b-dev-r236-worktree-ownership/device-b-worktree-ownership.bundle
git bundle verify "$BUNDLE"
git fetch "$BUNDLE" refs/heads/swarm/device-b-worktree-ownership-planner:refs/w825-verify/device-b-worktree-ownership
git worktree add --detach /tmp/w825-candidate-arm64 1db46c9113133fe33e8fa5cf1c3b6bea33a0a235
ln -s "$(cd ../lead-local-first/node_modules && pwd -P)" /tmp/w825-candidate-arm64/node_modules
node scripts/local/w825-device-b-ownership-gate-capture-arm64.mjs --worktree=/tmp/w825-candidate-arm64
# copy w824 evidence into x86_64/raw/ + x86_64/raw/w825-b-secret-scan.txt + x86_64 bundle
node scripts/local/w825-device-b-ownership-gate-evidence.mjs --now=2026-12-26T01:42:31.000Z
node scripts/local/w825-device-b-ownership-gate-integrate.mjs
node scripts/local/w825-device-b-ownership-gate-finalize.mjs
git add reports/evidence/device-b-git-gate-2026-12-25-r236 scripts/local/w825-device-b-ownership-gate-*.mjs
git commit -m 'docs(evidence): w825 Device B worktree-ownership-planner gate, arm64 verification and local integration'
```

## Files

- `arm64/host-facts.json`, `arm64/runs.json`, `arm64/run.log.txt`,
  `arm64/raw/*` — independent w825 arm64 capture (raw stdout/stderr, purity).
- `x86_64/device-b-worktree-ownership.bundle`, `x86_64/raw/*` — copied w824
  Device B evidence (incl. manifest, original stdout/stderr, diff) plus the
  Lead-run Device B secret-scan raw `w825-b-secret-scan.txt`.
- `policy.json`, `candidate.json`, `requirements.json` — gate inputs.
- `evidence-x86_64.json`, `evidence-arm64.json` — sealed evidence records.
- `evidence-validation.json`, `gate-decision.json`, `gate-summary.json`,
  `digests.json` — validation, decision, summary, final sha256 manifest.
- `integration-result.json`, `negative-controls.json`, `refs-check.txt`,
  `fetch.stdout.txt`, `capture.stdout.txt`, `evidence-builder.now.txt`,
  `evidence-builder.stdout.txt`, `integrate.stdout.txt` — integration proof,
  controls, shared-ref snapshot, console logs.
- `scripts/local/w825-device-b-ownership-gate-capture-arm64.mjs`,
  `scripts/local/w825-device-b-ownership-gate-evidence.mjs`,
  `scripts/local/w825-device-b-ownership-gate-integrate.mjs`,
  `scripts/local/w825-device-b-ownership-gate-finalize.mjs` — new w825 scripts
  in the same evidence commit (siblings of this directory).
