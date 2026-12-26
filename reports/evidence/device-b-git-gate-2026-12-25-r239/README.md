# w836 — Device B budget-forecast (14546409) Local CI gate evidence

**Status: GATE PASS (local only).** w836 independently reproduced the eighth
real Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-budget-forecast-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/docs/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `14546409a5c8b0e0985e32aa6b97701981d402e5` |
| Candidate tree / parent | `3594d97508d864dff2e35ed17382ff087ea21df7` / `101038f285673de2d0bd5ae6b75b280d528c5b09` |
| Base | `101038f285673de2d0bd5ae6b75b280d528c5b09` (tree `5c532ce0fd97558214f808e231cc4ab2bd67d6c4`) |
| Chain | `101038f2` → `14546409`; exactly 1 commit |
| Cumulative diff vs base | exactly 2 new files, +2234 lines: `packages/shall-product/src/budgetForecast.js` (1078 lines, 47838 bytes, sha256 `6e75b644…`) and `packages/shall-product/test/budgetForecast.test.js` (1156 lines, 53536 bytes, sha256 `6ae6bab3…`) |
| Candidate blob sha256 | source `6e75b64490e9fc0d5fe6d4d92173bc7bc4f2bce20cf90fe5413d3e5738562aca`; test `6ae6bab369a154dbb0f1ed17deecbeecc862e19c9eb07c9247500b82758f59ce` |
| Bundle | `x86_64/device-b-budget-forecast.bundle`, 22089 bytes, sha256 `016bd95271148ec2e0e43ceca068e7ff134a5741c968742597669c95b60acfcc` |
| arm64 independent run (w836) | **72/72 pass**, fail/skip/todo 0, `duration_ms 47.925333`, exit 0 |
| x86_64 Device B run (w835) | **72/72 pass**, fail/skip/todo 0, `duration_ms 147.653087`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 (w836) and x86_64 (w835) |
| Secret scan | arm64 w836 3459 tracked text files / 0 findings, exit 0; Lead-run Device B x86_64 at exact candidate/tree 3459 / 0, rc 0 |
| Purity static scan | arm64 w836 0 forbidden code hits; Device B w835 0 failed checks, pass true |
| Gate decision | `pass`, allowed `true`, `findingCodes: []`, required coverage true on both architectures |
| Gate binding digest | `sha256:06dd98190fb621dcb8da2f0312babe59bbbfe55027cdda118ad934a28b5fd8b3` |
| Real-git replica integration | `merged` via `ff-merge`: `101038f2` → `14546409`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-budget-forecast-gated` → `14546409` (created create-only, tree `3594d975…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-836-device-b-budget-gate`, branch
  `swarm/device-b-budget-forecast-gate`, initial/final pre-evidence-commit
  HEAD `101038f285673de2d0bd5ae6b75b280d528c5b09`.
- The existing branch `swarm/device-b-budget-forecast` was at the w835 evidence
  commit `e66c853add20d8f561fc0c703cf0e0e08f84bc3f` before and after this gate
  and was not overwritten. The bundle was fetched, for verification only, into
  `refs/w836-verify/device-b-budget-forecast` at `14546409…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w836-candidate-arm64` (created with `git worktree add --detach`), with
  the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network). Only
  untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `101038f285673de2d0bd5ae6b75b280d528c5b09`, branch
  `local-first/2026-12-24-steer` (unchanged). The main checkout was observed at
  `746928e143607aef4ffc38334b93ff5920a5c324` on `main`.
- The only shared-ref additions made by w836 are the `w836-verify` ref and
  `refs/heads/swarm/device-b-budget-forecast-gated`; the candidate branch
  stayed at `e66c853a…`.
- The only committed changes in this worker are new files under this evidence
  directory and `scripts/local/w836-device-b-budget-gate-*.mjs` (local evidence
  commit on top of `101038f2`). No product file is changed by that commit.

## Candidate verification (local, object-level)

- `git bundle verify` → okay; the bundle lists
  `14546409a5c8b0e0985e32aa6b97701981d402e5 refs/heads/swarm/device-b-budget-forecast`
  and requires `101038f285673de2d0bd5ae6b75b280d528c5b09`; sha256 equals the
  w835 manifest value above (`016bd952…`).
- Fetched to `refs/w836-verify/device-b-budget-forecast`; commit/tree/parent
  verified equal to the assigned values; `git rev-list --count base..candidate`
  = 1; parent is base `101038f2…`.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/budgetForecast.js` and
  `A packages/shall-product/test/budgetForecast.test.js`; numstat 1078/0 and
  1156/0; `git show candidate:<file>` sha256/line/byte counts equal the values
  above.
- `fetch.stdout.txt` records the `git bundle verify` and the explicit
  `refs/heads/swarm/device-b-budget-forecast:refs/w836-verify/device-b-budget-forecast`
  fetch (both exit 0).

## Arm64 (w836) independent verification

Produced by `scripts/local/w836-device-b-budget-gate-capture-arm64.mjs` in the
detached candidate worktree on the arm64 host (`m5-controller`, hostname
`Shalls-MBP`, macOS 27.0.1 build 26A434, Node v24.15.0, git 2.54.0).
Recorded in `arm64/runs.json`; raw stdout/stderr and timestamps are under
`arm64/raw/`.

- `node --test packages/shall-product/test/budgetForecast.test.js` → exit 0,
  72 tests / 72 pass / 0 fail / 0 cancelled / 0 skipped / 0 todo,
  `duration_ms 47.925333`, 72 check-mark lines. Run window
  `2026-12-26T03:52:28.132Z`..`03:52:28.204Z`.
- `node --check packages/shall-product/src/budgetForecast.js` → exit 0; no
  stdout/stderr. `node --check packages/shall-product/test/budgetForecast.test.js`
  → exit 0; no stdout/stderr.
- `node scripts/secret-scan.mjs` → exit 0; `secret scan passed: 3459 tracked
  text files, 0 findings (current tree only)`; no stderr.
- Purity static check (comments stripped; w836 in-process): 0 forbidden hits;
  14/14 checks true — no imports/reexports/require/dynamic import, no clock or
  randomness, no timers, no network, no filesystem, no subprocess, no misc
  global access, `sideEffects: false`, `advisoryOnly: true`,
  `export function forecastBudget(`, and injected `input.now` with no `Date`.
  The source baseline `sha256 6e75b644…`, 47838 bytes, 1078 lines.
- Whole arm64 capture window: `2026-12-26T03:52:28.132Z`..`03:52:28.905Z`.
- The arm64 capture happened after the Lead's Device B secret-scan END
  (`2026-12-26T03:50:05Z`).

Note: the w835 purity artifact reports `sourceLines: 1079` (a trailing-newline
split convention); its `bytes` 47838, `failedChecks []` and all 14 check
booleans equal the candidate. This gate's source line count is 1078.

## x86_64 (Device B / w835) evidence and Lead secret scan

- Copied unchanged from
  `.worktrees/worker-835-device-b-budget-forecast/reports/evidence/device-b-dev-r239-budget-forecast/`
  into `x86_64/raw/` (23 manifest files, every manifest sha256/bytes re-checked).
  The bundle is also copied to `x86_64/device-b-budget-forecast.bundle`.
- Device B evidence: `14546409…`, tree `3594d975…`, parent/base `101038f2…`,
  branch `swarm/device-b-budget-forecast`, 1 commit in range, exactly 2 new
  files. Tests: 72/72 pass, `duration_ms 147.653087`, wall 225 ms, stdout
  5505 bytes (`sha256 df4edd92…`). `node --check` both files OK
  (`node-check.txt`, node v24.15.0). Purity: `failedChecks []`, pass true.
- Device B raw secret scan (`x86_64/raw/secret-scan.txt`): 3459 tracked text
  files, 0 findings, exit 0. Device B `evidence.json` / `manifest.json` bind the
  same candidate/tree/parent and file hashes.
- Lead-run Device B secret scan (the actual B run), copied to
  `x86_64/raw/w836-b-secret-scan.txt`, sha256
  `b9a32d1ac2c091ef8a56e3a47dc06cd1c36d65a2b4a6c5090545727ec23bd716`:
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`,
  `COMMIT=14546409… TREE=3594d975…`, `START_UTC=2026-12-26T03:50:03Z`,
  `END_UTC=2026-12-26T03:50:05Z`, `SECRET_SCAN_RC=0`,
  `secret scan passed: 3459 tracked text files, 0 findings (current tree only)`.
- x86_64 evidence run window is a documented bracket of actual recorded
  anchors: `startedAt 2026-12-26T03:48:06.000Z` (Device B commit timestamp,
  `CommitDate Sat Dec 26 07:48:06 2026 +0400`; unit/syntax checks occurred
  before the commit) .. `endedAt 2026-12-26T03:50:05Z` (Lead secret-scan
  END_UTC, the last x86 check; scan START 03:50:03Z). This is not exact
  per-command wall-clock timing; Node recorded `duration_ms 147.653087`.

## Local CI evidence (commit-bound)

Both records are `shall.localCI.evidence.v1`, commit `14546409…`, tree
`3594d975…`, base `101038f2…`, branch `swarm/device-b-budget-forecast`,
candidateId `cand-device-b-budget-forecast-14546409`, repoId
`sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`,
runtime node v24.15.0, config/lockfile hashes read from the candidate commit.
`validateLocalCIEvidence` returned valid for both.

| | x86_64 | arm64 |
| --- | --- | --- |
| evidenceId | `ev-14546409-x86_64-vanthor-intel-worker` | `ev-14546409-arm64-m5-controller` |
| suiteId | `device-b-budget-forecast-x86_64` | `device-b-budget-forecast-arm64-w836` |
| deviceId | `vanthor-intel-worker` | `m5-controller` |
| architecture / os | `x86_64` / macOS (Darwin x86_64; host Mohameds-MBP) | `arm64` / macOS 27.0.1 |
| startedAt .. endedAt | `2026-12-26T03:48:06.000Z` .. `2026-12-26T03:50:05Z` | `2026-12-26T03:52:28.132Z` .. `03:52:28.905Z` |
| evidence digest | `sha256:72db043dc111c07834b790910acf83a7cd6e8acef0d4579f52f5cf7455f21dc9` | `sha256:32e370957c0e098ada1b25a6a48782a354aa25ec1930b248acd30cb422d91f8f` |
| logDigest | `sha256:df4edd927dfdb65f85fc44154ab8384951a0b59af6acab28125013b0c6990d82` | `sha256:7b2ffa5ef22e5d7110600796fe89bb1a228dfeeeebf7b7e313582d6f1f268711` |
| unit test | 72/72 pass, 147.653087 ms | 72/72 pass, 47.925333 ms |
| secret scan | 3459 files, 0 findings, rc 0 | 3459 files, 0 findings, rc 0 |
| required checks | `budget-forecast-unit`, `syntax-check`, `secret-scan`, `native-architecture-confirmed` | same |

The optional extra evidence check `purity-static` is present (mandatory in
the evidence record) but is deliberately NOT in the policy's required security
check list. Artifact hashes cover every file under each architecture directory
at evidence creation and are recorded in `evidence-x86_64.json` /
`evidence-arm64.json`.

## Policy (locally-owned, synthetic local role records)

`policy.json` — policyId `w836-device-b-budget-forecast-local-gate-2026-12-26`,
version 1:

- requiredTests: `budget-forecast-unit`;
- requiredSecurityChecks: `syntax-check`, `secret-scan` (purity optional);
- requiredArchitectureChecks: `native-architecture-confirmed`;
- requiredArchitectures: `x86_64`, `arm64`;
- requiredSuites: `device-b-budget-forecast-x86_64`, `device-b-budget-forecast-arm64-w836`;
- freshness: 24 h (`maxEvidenceAgeMs 86400000`), `maxFutureSkewMs 60000`;
- review: 1 approval, required reviewer `w836-independent-verifier`, required
  role `independent-verifier`, self-approval prohibited;
- ownership: owner `device-b-w835`, task `DEVICE-B-BUDGET-FORECAST`, branch
  `swarm/device-b-budget-forecast`, status `active`;
- merge authorization: actor `local-owner-w836`, role `local-owner`,
  self-authorization prohibited;
- required runtime node v24.15.0; expected config/lockfile hashes from the
  candidate commit.

`candidate.json` reviews/authorization are **explicit local synthetic records**,
not human/external identities and not signatures: reviewer
`w836-independent-verifier` (modeled independent arm64 verification),
`humanReview: false`; local owner actor `local-owner-w836`; authorization
issued at gate now, expires 12 h later. `requirements.json` sets explicit
`now: 2026-12-26T03:52:30Z`.

## Gate evaluation (actual evaluateLocalCIMergeGate)

- decision `pass`, allowed `true`, code `pass`, `findingCodes: []`.
- acceptedEvidenceIds: `ev-14546409-arm64-m5-controller`,
  `ev-14546409-x86_64-vanthor-intel-worker`.
- coverage true for both architectures: evidence 1; tests
  `budget-forecast-unit: true`; security `secret-scan: true`,
  `syntax-check: true`; architecture `native-architecture-confirmed: true`.
- policyDigest `sha256:1fbb4a5e0df4acb42fa1ad2433320f9b69b4b7f219d031088b2fe8882df3e310`
- candidateDigest `sha256:0392e7177109e2eb682709604a2db4a23835963bff93b924fa291e33d0ae234b`
- evidenceDigest `sha256:53d801108f291dad9a04b0bba82bc561ea4a917a1bb40425b94f2582d7ed5fb7`
- bindingDigest `sha256:06dd98190fb621dcb8da2f0312babe59bbbfe55027cdda118ad934a28b5fd8b3`
- `evaluatedAt 2026-12-26T03:52:30.000Z`; explicit now same.

Full decision/findings/coverage are in `gate-decision.json` and
`gate-summary.json`.

## Real-git replica integration

`scripts/local/w836-device-b-budget-gate-integrate.mjs` cloned the shared local
object store into `/tmp/w836-localci-replica` with `git clone --shared`,
removed the clone-created `origin` remote, checked out the target branch at
exact base `101038f2…`, and called the real
`integrateLocalCICandidate` on the checked-out clean target branch.

- status `merged`, `merged: true`, `updatedVia: ff-merge`.
- before: sha `101038f2…`, tree `5c532ce0…`, HEAD `101038f2…`.
- after: sha `14546409…`, tree `3594d975…`, HEAD `14546409…`, worktree clean.
- is a fast-forward descendant of base; exactly 1 commit in range; tree equals
  candidate (`treeMatchesCandidate: true`); `mergedTreeHash` =
  `candidateTreeHash` = `3594d975…`.
- integrator returned the same gate decision (decision `pass`) with the same
  bindingDigest as the stored `gate-decision.json`.
- durable shared ref created create-only with zero old value:
  `refs/heads/swarm/device-b-budget-forecast-gated` → `14546409…`, tree
  `3594d975…`; shared repo HEAD/branch unchanged
  (`101038f2…` / `swarm/device-b-budget-forecast-gate`); the candidate branch
  stayed at `e66c853a…`. No remote, no push, no fetch from any origin.
- replica has no remotes and is clean after integration.

Full object: `integration-result.json`.

## Negative controls (4/4 rejected)

Run in a second throwaway shared clone `/tmp/w836-localci-negative-replica`
(no remotes). All rejected as expected; `negative-controls.json` records the
exact finding codes.

| Control | Outcome | Key codes |
| --- | --- | --- |
| stale evidence — same sealed records evaluated 25 h later | reject | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence — arm64 record resealed validly against base commit/tree | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, required-check coverage missing |
| tampered evidence digest — edit `commitSha` without resealing digest | reject | `evidence/digest_mismatch`, coverage missing |
| target moved TOCTOU — negative replica target advances via `beforeRefUpdate` after the first gate pass | rejected at stage `toctou` | `target/base_moved`; integrator did not overwrite the moved target (final moved sha kept) |

`allRejectedAsExpected: true`.

## Worktree files and reproduction

New files only:

- `scripts/local/w836-device-b-budget-gate-capture-arm64.mjs`
- `scripts/local/w836-device-b-budget-gate-evidence.mjs`
- `scripts/local/w836-device-b-budget-gate-integrate.mjs`
- `scripts/local/w836-device-b-budget-gate-finalize.mjs`

Order used (all local, explicit now):

```bash
node scripts/local/w836-device-b-budget-gate-capture-arm64.mjs --worktree=/tmp/w836-candidate-arm64
node scripts/local/w836-device-b-budget-gate-evidence.mjs --now=2026-12-26T03:52:30Z
node scripts/local/w836-device-b-budget-gate-integrate.mjs
# write this README and refs-check.txt, then:
node scripts/local/w836-device-b-budget-gate-finalize.mjs
```

The evidence directory contains the raw outputs, host facts, arm64 runs/run
log, generated policy/candidate/requirements/evidence/gate records,
integration result, negative controls, shared-refs snapshot (`refs-check.txt`)
and a full-file `digests.json` manifest (sha256 of every file except
`digests.json`, finalized by the finalize script).

## Limits / non-claims

- Local-only, synthetic-role gate. No network, no push/PR, no `gh`, no origin
  fetch, no remote CI, no Kiorly, no credentials.
- Only the candidate's own 72-case `budgetForecast.test.js` was run. No full
  L4 suite, no package-wide suite, no line-pin/static rerun, and no runtime/API
  wiring test: the module is a new standalone pure library not imported by
  runtime code in this candidate diff.
- Gate PASS covers only the declared required checks (per architecture test,
  syntax, secret scan, native architecture); purity was extra evidence, not a
  policy requirement. This is not a full-suite green claim.
- The x86_64 evidence window is a documented bracket of real recorded anchors
  (Device B commit timestamp .. Lead secret-scan END_UTC), not exact
  per-command wall-clock start/end.
- Review and merge authorization records are explicit local synthetic records
  from the delegating Lead instructions, not human/external identities,
  signatures, or attestations.
- Evidence digests prove self-consistency only; there is no hardware/device
  signature. Validation/regeneration after the 24 h freshness window would
  require a fresh gate with a new explicit now.
- No product file, pin/R01 file, Lead worktree, or main branch was edited. The
  only shared-repo additions are the w836 verification ref and the create-only
  `swarm/device-b-budget-forecast-gated` ref. The candidate branch
  `swarm/device-b-budget-forecast` remains at the w835 evidence commit
  `e66c853a…`.
- This gate does not merge into `main` and does not replace the Lead's
  integration decision.
