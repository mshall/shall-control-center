# w840 — Device B local-model worker broker (1d025352) Local CI gate evidence

**Status: GATE PASS (local only).** w840 independently reproduced the ninth real
Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-local-model-worker-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/docs/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `1d02535260f547242ba86698f6e302e54cecdc77` |
| Candidate tree / parent | `f76b181dff331e87fc2f35d38e293787ecf11770` / `b73b56384cf3c8003d768f23c3655aaa376b384c` |
| Base | `b73b56384cf3c8003d768f23c3655aaa376b384c` (tree `a3d8555731d58d40e5e8dea5b4f9c62d9cc37eeb`) |
| Chain | `b73b5638` → `1d025352`; exactly 1 commit |
| Cumulative diff vs base | exactly 2 new files, +3210 lines: `packages/shall-product/src/localModelWorkerBroker.js` (1916 lines, 82369 bytes, sha256 `560c0c17…`) and `packages/shall-product/test/localModelWorkerBroker.test.js` (1294 lines, 52453 bytes, sha256 `d08336d6…`) |
| Candidate blob sha256 | source `560c0c172bba1e76e725330c9f5ad078641fe24ca942de9e9e385a3b2424a9c1`; test `d08336d61ef02cb73093076f6b54950354d48285139f189b9f056953e8a7912b` |
| Bundle | `x86_64/device-b-local-model-worker-broker.bundle`, 27427 bytes, sha256 `d40140922e757884e7f678665bf45eddd63e3d5ea5107d784c36f2770db9db3c` |
| arm64 independent run (w840) | **77/77 pass**, fail/skip/todo 0, `duration_ms 61.129459`, exit 0 |
| x86_64 Device B run (w839) | **77/77 pass**, fail/skip/todo 0, `duration_ms 146.631061`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 (w840) and x86_64 (w839) |
| Secret scan | arm64 w840 3551 tracked text files / 0 findings, exit 0; Lead-run Device B x86_64 at exact candidate/tree 3551 / 0, rc 0 |
| Purity static scan | arm64 w840 0 forbidden hits, 18/18 checks true; Device B w839 0 forbiddenHits, pass true |
| Gate decision | `pass`, allowed `true`, `findingCodes: []`, required coverage true on both architectures |
| Gate binding digest | `sha256:057ea4b24d75da5b1b5d8c74265da425e1c3ec989a9334072e2830249ceb2ec2` |
| Real-git replica integration | `merged` via `ff-merge`: `b73b5638` → `1d025352`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-local-model-worker-gated` → `1d025352` (created create-only, tree `f76b181d…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-840-device-b-broker-gate`, branch
  `swarm/device-b-model-broker-gate`, initial/final pre-evidence-commit
  HEAD `b73b56384cf3c8003d768f23c3655aaa376b384c`.
- The existing branch `swarm/device-b-local-model-worker-broker` was at the
  w839 evidence commit `7849c541b2b2c3012097f0fbacb2d660b6e22fe5` before and
  after this gate and was not overwritten. The bundle was fetched, for
  verification only, into `refs/w840-verify/device-b-local-model-worker-broker`
  at `1d025352…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w840-candidate-arm64` (created with `git worktree add --detach`), with
  the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network). Only
  untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `b73b56384cf3c8003d768f23c3655aaa376b384c`, branch
  `local-first/2026-12-24-steer` (unchanged). The main checkout was observed at
  `746928e143607aef4ffc38334b93ff5920a5c324` on `main`.
- The only shared-ref additions made by w840 are the `w840-verify` ref and
  `refs/heads/swarm/device-b-local-model-worker-gated`; the candidate branch
  stayed at `7849c541…`.
- The only committed changes in this worker are new files under this evidence
  directory and `scripts/local/w840-device-b-broker-gate-*.mjs` (local evidence
  commit on top of `b73b5638`). No product file is changed by that commit.

## Candidate verification (local, object-level)

- `git bundle verify` → okay; the bundle lists
  `1d02535260f547242ba86698f6e302e54cecdc77 refs/heads/swarm/device-b-local-model-worker-broker`
  and requires `b73b56384cf3c8003d768f23c3655aaa376b384c`; sha256 equals the
  w839 manifest value above (`d4014092…`).
- Fetched to `refs/w840-verify/device-b-local-model-worker-broker`; commit/tree/parent
  verified equal to the assigned values; `git rev-list --count base..candidate`
  = 1; parent is base `b73b5638…`.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/localModelWorkerBroker.js` and
  `A packages/shall-product/test/localModelWorkerBroker.test.js`; numstat
  1916/0 and 1294/0; `git show candidate:<file>` sha256/line/byte counts equal
  the values above.
- Commit timestamp `2026-12-26T08:31:14+04:00` (= `2026-12-26T04:31:14Z`),
  message `feat(ai): deterministic shared local-model worker broker with leases and fencing`.
- `fetch.stdout.txt` records the `git bundle verify` and the explicit
  `refs/heads/swarm/device-b-local-model-worker-broker:refs/w840-verify/device-b-local-model-worker-broker`
  fetch (both exit 0).

## Arm64 (w840) independent verification

Produced by `scripts/local/w840-device-b-broker-gate-capture-arm64.mjs` in the
detached candidate worktree on the arm64 host (`m5-controller`, hostname
`Shalls-MBP`, macOS 27.0.1 build 26A434, Node v24.15.0, git 2.54.0).
Recorded in `arm64/runs.json`; raw stdout/stderr and timestamps are under
`arm64/raw/`.

- `node --test packages/shall-product/test/localModelWorkerBroker.test.js` → exit 0,
  77 tests / 77 pass / 0 fail / 0 cancelled / 0 skipped / 0 todo,
  `duration_ms 61.129459`, 77 check-mark lines. Run window
  `2026-12-26T04:34:35.623Z`..`04:34:35.715Z`.
- `node --check packages/shall-product/src/localModelWorkerBroker.js` → exit 0; no
  stdout/stderr. `node --check packages/shall-product/test/localModelWorkerBroker.test.js`
  → exit 0; no stdout/stderr.
- `node scripts/secret-scan.mjs` → exit 0; `secret scan passed: 3551 tracked
  text files, 0 findings (current tree only)`; no stderr.
- Purity static check (comments stripped; w840 in-process): 0 forbidden hits;
  18/18 checks true — no imports/reexports/require/dynamic import, no clock or
  randomness, no timers, no network, no filesystem, no subprocess, no misc
  global access, `sideEffects: false`, `advisoryOnly: true`,
  `spawnsWorkers: false`, `performsActions: false`, `measuredSpeedup: null`,
  `export function planLocalModelWorkerBroker(`, `export function
  resolveLocalModelWorkerBrokerPolicy(`, and injected `input.now` with no
  `Date`. The source baseline `sha256 560c0c17…`, 82369 bytes, 1916 lines.
- Whole arm64 capture window: `2026-12-26T04:34:35.623Z`..`04:34:36.522Z`.
- The arm64 capture happened after the Lead's Device B secret-scan END
  (`2026-12-26T04:33:12Z`).

Note: the w839 purity artifact reports `lines: 1917` (a trailing-newline split
convention); its `bytes` 82369, `forbiddenHits []` and all 18 check booleans
equal the candidate. This gate's source line count is 1916.

## x86_64 (Device B / w839) evidence and Lead secret scan

- Copied unchanged from
  `.worktrees/worker-839-device-b-model-broker/reports/evidence/device-b-dev-r240-model-broker/`
  into `x86_64/raw/` (25 copied files: 24 manifest files + manifest.json, every
  manifest sha256/bytes re-checked; plus the Lead scan file below). The bundle
  is also copied to `x86_64/device-b-local-model-worker-broker.bundle`.
- Device B evidence: `1d025352…`, tree `f76b181d…`, parent/base `b73b5638…`,
  branch `swarm/device-b-local-model-worker-broker`, 1 commit in range, exactly
  2 new files. Tests: 77/77 pass, `duration_ms 146.631061`, wall 266 ms,
  stdout 6448 bytes (`sha256 f4f0ce29…`). `node --check` both files OK
  (`node-check.txt`, node v24.15.0). Purity: `forbiddenHits []`, pass true.
- Device B raw secret scan (`x86_64/raw/secret-scan.txt`): 3551 tracked text
  files, 0 findings, exit 0. Device B `evidence.json` / `manifest.json` bind the
  same candidate/tree/parent and file hashes.
- Lead-run Device B secret scan (the actual B run), copied unchanged from
  `/tmp/w840-b-secret-scan.txt` to `x86_64/raw/w840-b-secret-scan.txt`, sha256
  `527cb208d5becdc00bf3f9b2817c5ae85e59ef80dfa103c032a989a025fb41de`:
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`,
  `COMMIT=1d025352… TREE=f76b181d…`, `START_UTC=2026-12-26T04:33:10Z`,
  `END_UTC=2026-12-26T04:33:12Z`, `SECRET_SCAN_RC=0`,
  `secret scan passed: 3551 tracked text files, 0 findings (current tree only)`.
- x86_64 evidence run window is a documented bracket of actual recorded
  anchors: `startedAt 2026-12-26T04:31:14.000Z` (Device B commit timestamp,
  `CommitDate Sat Dec 26 08:31:14 2026 +0400`; unit/syntax checks occurred
  before the commit) .. `endedAt 2026-12-26T04:33:12Z` (Lead secret-scan
  END_UTC, the last x86 check; scan START 04:33:10Z). This is not exact
  per-command wall-clock timing; Node recorded `duration_ms 146.631061`.
  w839 `recordedAt` is `2026-12-26T04:32:36Z`.

## Local CI evidence (commit-bound)

Both records are `shall.localCI.evidence.v1`, commit `1d025352…`, tree
`f76b181d…`, base `b73b5638…`, branch `swarm/device-b-local-model-worker-broker`,
candidateId `cand-device-b-local-model-worker-broker-1d025352`, repoId
`sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`,
runtime node v24.15.0, config/lockfile hashes read from the candidate commit.
`validateLocalCIEvidence` returned valid for both.

| | x86_64 | arm64 |
| --- | --- | --- |
| evidenceId | `ev-1d025352-x86_64-vanthor-intel-worker` | `ev-1d025352-arm64-m5-controller` |
| suiteId | `device-b-local-model-worker-broker-x86_64` | `device-b-local-model-worker-broker-arm64-w840` |
| deviceId | `vanthor-intel-worker` | `m5-controller` |
| architecture / os | `x86_64` / macOS (Darwin x86_64; host Mohameds-MBP) | `arm64` / macOS 27.0.1 |
| startedAt .. endedAt | `2026-12-26T04:31:14.000Z` .. `2026-12-26T04:33:12Z` | `2026-12-26T04:34:35.623Z` .. `04:34:36.522Z` |
| evidence digest | `sha256:8164fd6ccd92e67d72b61161310c33c588d47523f45bdf157ab4a47c0ae5c78f` | `sha256:d4d5f27b3faa22c5f3310c8bb68a3531baae7fd1cd41e288b36cfbeac86ed28a` |
| logDigest | `sha256:f4f0ce2954476f20bbaf82f7a18987e5ae0baeacb35c1c871c8c1f9f14eb30ab` | `sha256:5d5971e908035246c18e4a0eda2984498c7ce56b65af6e7f38e6f76adcbfc96f` |
| unit test | 77/77 pass, 146.631061 ms | 77/77 pass, 61.129459 ms |
| secret scan | 3551 files, 0 findings, rc 0 | 3551 files, 0 findings, rc 0 |
| required checks | `local-model-worker-broker-unit`, `syntax-check`, `secret-scan`, `native-architecture-confirmed` | same |

The optional extra evidence check `purity-static` is present (mandatory in
the evidence record) but is deliberately NOT in the policy's required security
check list. Artifact hashes cover every file under each architecture directory
at evidence creation and are recorded in `evidence-x86_64.json` /
`evidence-arm64.json`.

## Policy (locally-owned, synthetic local role records)

`policy.json` — policyId `w840-device-b-local-model-worker-broker-local-gate-2026-12-26`,
version 1:

- requiredTests: `local-model-worker-broker-unit`;
- requiredSecurityChecks: `syntax-check`, `secret-scan` (purity optional);
- requiredArchitectureChecks: `native-architecture-confirmed`;
- requiredArchitectures: `x86_64`, `arm64`;
- requiredSuites: `device-b-local-model-worker-broker-x86_64`,
  `device-b-local-model-worker-broker-arm64-w840`;
- freshness: 24 h (`maxEvidenceAgeMs 86400000`), `maxFutureSkewMs 60000`;
- review: 1 approval, required reviewer `w840-independent-verifier`, required
  role `independent-verifier`, self-approval prohibited;
- ownership: owner `device-b-w839`, task `DEVICE-B-LOCAL-MODEL-WORKER-BROKER`,
  branch `swarm/device-b-local-model-worker-broker`, status `active`;
- merge authorization: actor `local-owner-w840`, role `local-owner`,
  self-authorization prohibited;
- required runtime node v24.15.0; expected config/lockfile hashes from the
  candidate commit.

`candidate.json` reviews/authorization are **explicit local synthetic records**,
not human/external identities and not signatures: reviewer
`w840-independent-verifier` (modeled independent arm64 verification),
`humanReview: false`; local owner actor `local-owner-w840`; authorization
issued at gate now, expires 12 h later. `requirements.json` sets explicit
`now: 2026-12-26T04:35:31Z`.

## Gate evaluation (actual evaluateLocalCIMergeGate)

- decision `pass`, allowed `true`, code `local_ci_merge_gate/passed`,
  `findingCodes: []`.
- acceptedEvidenceIds: `ev-1d025352-arm64-m5-controller`,
  `ev-1d025352-x86_64-vanthor-intel-worker`.
- coverage true for both architectures: evidence 1; tests
  `local-model-worker-broker-unit: true`; security `secret-scan: true`,
  `syntax-check: true`; architecture `native-architecture-confirmed: true`.
- policyDigest `sha256:7f74bfff5bf9bbf0ee5754f95f32f24ca8dbca0df65da79a0f795f2bcb553231`
- candidateDigest `sha256:3a0d1211aaca55d40f42ae1f05bf28765949d476dd6a410704c8b4cd83a91d20`
- evidenceDigest `sha256:77d180d35df5bdf66c71b97945b85ff90d5007f18bda96b38154b7386d348e10`
- bindingDigest `sha256:057ea4b24d75da5b1b5d8c74265da425e1c3ec989a9334072e2830249ceb2ec2`
- `evaluatedAt 2026-12-26T04:35:31.000Z`; explicit now same.

Full decision/findings/coverage are in `gate-decision.json` and
`gate-summary.json`.

## Real-git replica integration

`scripts/local/w840-device-b-broker-gate-integrate.mjs` cloned the shared local
object store into `/tmp/w840-localci-replica` with `git clone --shared`,
removed the clone-created `origin` remote, checked out the target branch at
exact base `b73b5638…`, and called the real
`integrateLocalCICandidate` on the checked-out clean target branch.

- status `merged`, `merged: true`, `updatedVia: ff-merge`.
- before: sha `b73b5638…`, tree `a3d85557…`, HEAD `b73b5638…`.
- after: sha `1d025352…`, tree `f76b181d…`, HEAD `1d025352…`, worktree clean.
- is a fast-forward descendant of base; exactly 1 commit in range; tree equals
  candidate (`treeMatchesCandidate: true`); `mergedTreeHash` =
  `candidateTreeHash` = `f76b181d…`.
- integrator returned the same gate decision (decision `pass`) with the same
  bindingDigest as the stored `gate-decision.json`.
- durable shared ref created create-only with zero old value:
  `refs/heads/swarm/device-b-local-model-worker-gated` → `1d025352…`, tree
  `f76b181d…`; shared repo HEAD/branch unchanged
  (`b73b5638…` / `swarm/device-b-model-broker-gate`); the candidate branch
  stayed at `7849c541…`. No remote, no push, no fetch from any origin.
- replica has no remotes and is clean after integration.

Full object: `integration-result.json`.

## Negative controls (4/4 rejected)

Run in a second throwaway shared clone `/tmp/w840-localci-negative-replica`
(no remotes). All rejected as expected; `negative-controls.json` records the
exact finding codes.

| Control | Outcome | Key codes |
| --- | --- | --- |
| stale evidence — same sealed records evaluated 25 h later | reject | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence — arm64 record resealed validly against base commit/tree | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, required-check coverage missing |
| tampered evidence digest — edit `commitSha` without resealing digest | reject | `evidence/digest_mismatch`, coverage missing |
| target moved TOCTOU — negative replica target advances via `beforeRefUpdate` after the first gate pass | rejected at stage `toctou` | `target/base_moved`; integrator did not overwrite the moved target (final moved sha `45a88a9c…` kept) |

`allRejectedAsExpected: true`.

## Worktree files and reproduction

New files only:

- `scripts/local/w840-device-b-broker-gate-capture-arm64.mjs`
- `scripts/local/w840-device-b-broker-gate-evidence.mjs`
- `scripts/local/w840-device-b-broker-gate-integrate.mjs`
- `scripts/local/w840-device-b-broker-gate-finalize.mjs`

Bundle verify + local fetch (verification ref, no checkout) were run manually
and recorded in `fetch.stdout.txt`.

Order used (all local, explicit now):

```bash
node scripts/local/w840-device-b-broker-gate-capture-arm64.mjs --worktree=/tmp/w840-candidate-arm64
node scripts/local/w840-device-b-broker-gate-evidence.mjs --now=2026-12-26T04:35:31Z
node scripts/local/w840-device-b-broker-gate-integrate.mjs
# write this README and refs-check.txt, then:
node scripts/local/w840-device-b-broker-gate-finalize.mjs
```

The evidence directory contains the raw outputs, host facts, arm64 runs/run
log, generated policy/candidate/requirements/evidence/gate records,
integration result, negative controls, shared-refs snapshot (`refs-check.txt`)
and a full-file `digests.json` manifest (sha256 of every file except
`digests.json`, finalized by the finalize script).

## Limits / non-claims

- Local-only, synthetic-role gate. No network, no push/PR, no `gh`, no origin
  fetch, no remote CI, no Kiorly, no credentials.
- Only the candidate's own 77-case `localModelWorkerBroker.test.js` was run. No
  full L4 suite, no package-wide suite, no line-pin/static rerun, and no
  runtime/API wiring test: the module is a new standalone pure library not
  imported by runtime code in this candidate diff.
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
  only shared-repo additions are the w840 verification ref and the create-only
  `swarm/device-b-local-model-worker-gated` ref. The candidate branch
  `swarm/device-b-local-model-worker-broker` remains at the w839 evidence
  commit `7849c541…`.
- This gate does not merge into `main` and does not replace the Lead's
  integration decision.
