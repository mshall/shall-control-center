# w867 — Device B local-model task router (21047311) Local CI gate evidence

**Status: GATE PASS (local only).** w867 independently reproduced the twelfth
real Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-local-model-task-router-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/docs/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `2104731190df27498564d02f44b447a86c88e771` |
| Candidate tree / parent | `7c7f61ea9d76cb483c6a5688da325e348d23598f` / `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` |
| Base | `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` (tree `abfb3e5b25779d141c041317e9f61743a0bfb0a2`) |
| Chain | `974ae35d` → `21047311`; exactly 1 commit |
| Cumulative diff vs base | exactly 2 new files, +2860 lines: `packages/shall-product/src/localModelTaskRouter.js` (1513 lines, 66224 bytes, sha256 `274e5e65…`) and `packages/shall-product/test/localModelTaskRouter.test.js` (1347 lines, 57791 bytes, sha256 `84ed3018…`) |
| Candidate blob sha256 | source `274e5e657523a4d8db6fb5d27a7e464958901c84ade2c030facd6aad3cdc1e5e`; test `84ed30182215f12e9b8a297f28e353b9dd07efa78ea89eb475a57b79a01ff401` |
| Bundle | `x86_64/raw/device-b-local-model-task-router.bundle`, 27832 bytes, sha256 `b226108dd4526a6232bcf430e5e4c741b30893a54ccacd24861f651c39c3d46b` |
| arm64 independent run (w867) | **76/76 pass** new suite, fail/skip/todo 0, `duration_ms 60.273333`, exit 0; **353/353 pass** combined five-suite set, `duration_ms 84.21225`, exit 0 |
| x86_64 Device B run (w866) | **76/76 pass** new suite, fail/skip/todo 0, `duration_ms 141.547175`, exit 0; **353/353 pass** combined five-suite set, `duration_ms 214.98687`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 (w867) and x86_64 (w866) |
| Secret scan | arm64 w867 4079 tracked text files / 0 findings, exit 0; Lead-run Device B x86_64 at exact candidate/tree 4079 / 0, rc 0, `START_UTC 2026-12-26T10:10:43Z`..`END_UTC 10:10:45Z`; w866 Device B scan 4079 / 0 |
| Purity static scan | arm64 w867 0 forbidden hits, 24/24 checks true, imports only the 2 pure siblings; Device B w866 0 forbidden hits, `sourceImports` exactly `./localModelQualityLedger.js` + `./localModelConcurrencyPolicy.js`, 11/11 checks true |
| Gate decision | `pass`, allowed `true`, `findingCodes: []`, required coverage true on both architectures |
| Gate binding digest | `sha256:fe0b0e8741c4e3221e7b2c4895f6c45804e4b6a56e65142dd7cf56d63b85ecd4` |
| Real-git replica integration | `merged` via `ff-merge`: `974ae35d` → `21047311`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-local-model-task-router-gated` → `21047311` (created create-only, tree `7c7f61ea…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-867-device-b-task-gate`, branch
  `swarm/device-b-task-router-gate`, initial/final pre-evidence-commit HEAD
  `974ae35d0ea7e9bad11ed9d934affa0dfcc42939`.
- The existing branch `swarm/device-b-local-model-task-router` was at the
  w866 evidence commit `0b345e30c560c207b4910b7e06e4a56188c5e750` before and
  after this gate and was not overwritten. The bundle was fetched, for
  verification only, into
  `refs/w867-verify/device-b-local-model-task-router` at `21047311…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w867-candidate-arm64` (created with `git worktree add --detach`), with
  the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network). The only
  untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `974ae35d…`, branch `local-first/2026-12-24-steer` (unchanged). The main
  checkout was not touched.
- The only shared-ref additions made by w867 are the `w867-verify` ref and
  `refs/heads/swarm/device-b-local-model-task-router-gated`; the candidate
  branch stayed at `0b345e30…`.
- The only committed changes in this worker are new files under this evidence
  directory and `scripts/local/w867-device-b-task-router-gate-*.mjs` (local
  evidence commit on top of `974ae35d`). No product file is changed by that
  commit.

## Candidate verification (local, object-level)

- `git bundle verify` → okay; the bundle lists
  `2104731190df27498564d02f44b447a86c88e771 refs/heads/swarm/device-b-local-model-task-router`
  and requires `974ae35d0ea7e9bad11ed9d934affa0dfcc42939`; sha256 equals the
  w866 manifest value above (`b226108d…`).
- Fetched to
  `refs/w867-verify/device-b-local-model-task-router`; commit/tree/parent
  verified equal to the assigned values; `git rev-list --count base..candidate`
  = 1; parent is base `974ae35d…`.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/localModelTaskRouter.js` and
  `A packages/shall-product/test/localModelTaskRouter.test.js`; numstat
  1513/0 and 1347/0; `git show candidate:<file>` sha256/line/byte counts equal
  the values above. No sibling file changed (`localModelQualityLedger.js`,
  `localModelConcurrencyPolicy.js`, `localModelWorkerBroker.js`,
  `localModelPoolController.js` and their tests are identical at base and
  candidate).
- Commit timestamp `2026-12-26T14:08:36+04:00` (= `2026-12-26T10:08:36Z`),
  message `feat(ai): deterministic local-model task router with evidence-gated escalation and queue`.
- `fetch.stdout.txt` records the `git bundle verify` and the explicit
  `refs/heads/swarm/device-b-local-model-task-router:refs/w867-verify/device-b-local-model-task-router`
  fetch (both exit 0).

## Arm64 (w867) independent verification

Produced by `scripts/local/w867-device-b-task-router-gate-capture-arm64.mjs`
in the detached candidate worktree on the arm64 host (`m5-controller`, hostname
`Shalls-MBP`, macOS 27.0.1 build 26A434, Node v24.15.0, git 2.54.0).
Recorded in `arm64/runs.json`; raw stdout/stderr and timestamps are under
`arm64/raw/`.

- `node --test packages/shall-product/test/localModelTaskRouter.test.js`
  → exit 0, 76 tests / 76 pass / 0 fail / 0 cancelled / 0 skipped / 0 todo,
  `duration_ms 60.273333`, 76 check-mark lines. Run window
  `2026-12-26T10:12:33.323Z`..`10:12:33.410Z`.
- `node --test packages/shall-product/test/localModelTaskRouter.test.js
  packages/shall-product/test/localModelQualityLedger.test.js
  packages/shall-product/test/localModelConcurrencyPolicy.test.js
  packages/shall-product/test/localModelWorkerBroker.test.js
  packages/shall-product/test/localModelPoolController.test.js`
  → exit 0, 353 tests / 353 pass / 0 fail / 0 cancelled / 0 skipped / 0 todo,
  `duration_ms 84.21225`, 353 check-mark lines (76 + 60 + 69 + 77 + 71). Run
  window `2026-12-26T10:12:33.411Z`..`10:12:33.523Z`.
- `node --check packages/shall-product/src/localModelTaskRouter.js` → exit 0;
  no stdout/stderr. `node --check
  packages/shall-product/test/localModelTaskRouter.test.js` → exit 0; no
  stdout/stderr.
- `node scripts/secret-scan.mjs` → exit 0; `secret scan passed: 4079 tracked
  text files, 0 findings (current tree only)`; no stderr.
- Purity static check (comments stripped; w867 in-process): 0 forbidden hits;
  24/24 checks true — imports only `./localModelQualityLedger.js` and
  `./localModelConcurrencyPolicy.js`, both statically pure with no imports and
  no forbidden tokens; no dynamic import/require/reexports; no ambient clock,
  randomness, timers, network, filesystem, subprocess, process or misc global
  access; the only `window` token is a function-local `let window = null`
  holding the context window (no `window.`/`window[` access);
  `advisoryOnly: true`, `sideEffects: false`, `performsModelCalls: false`,
  `readsClock: false`, `mutatesInputs: false`, `appliesAutomatically: false`;
  exports `routeLocalModelTasks`, `resolveLocalModelTaskRouterPolicy`,
  `LocalModelTaskRouterError`; injected `input.now`. See
  `arm64/raw/purity-check.json`.

## x86_64 (Device B, w866) evidence and Lead scan

The copied Device B evidence lives under `x86_64/raw/` (53 files: the 51-file
w866 evidence directory listed by its manifest, plus `manifest.json` and the
Lead's raw secret scan). The w866 `manifest.json` sha256 is `e2dc9a36…`; every
manifest-listed file's sha256/size was re-verified.

- w866 `evidence.json` sha256 `97070441…`: candidate/tree/parent/base, branch,
  `commitsInRange 1`, 2 new files / +2860 lines, `committedAt
  2026-12-26T14:08:36+04:00`, `baseTree abfb3e5b…`.
- Device B new suite: `tests 76`, `pass 76`, `fail 0`, `skipped 0`,
  `durationMs 141.547175`, `wallMs 211`, exit 0, stderr empty
  (`x86_64/raw/test-stdout.txt` sha256 `bef26a26…`, 76 check marks).
- Device B combined: `tests 353`, `pass 353`, `fail 0`, `skipped 0`,
  `durationMs 214.98687`, `wallMs 292`, exit 0, stderr empty; per-suite
  `76 + 60 + 69 + 77 + 71`; stdout sha256 `b94006a2…`, 353 check marks.
- `node-check.txt` exactly `src_check_exit=0\ntest_check_exit=0\n`; w866
  evidence `nodeCheck.sourceExit 0`, `nodeCheck.testExit 0`.
- w866 static purity (`x86_64/raw/purity-static.json`, schema
  `w866.device-b-local-model-task-router.purity-static.v1`): `sourceImports`
  `['./localModelQualityLedger.js','./localModelConcurrencyPolicy.js']`,
  `forbiddenHits {}`, checks `importsOnlyPureSiblings`, `noAmbientClock`,
  `noRandomness`, `noTimers`, `noFilesystem`, `noNetwork`, `noProcessApi`,
  `declaredAdvisoryOnly`, `declaredSideEffectsFalse`,
  `declaredPerformsModelCallsFalse`, `declaredSpawnsWorkersFalse` all true;
  source/test file hash/byte/line bindings equal the candidate values.
- w866 Device B secret scan: `secret scan passed: 4079 tracked text files, 0
  findings (current tree only)`; exit file `0`; stderr empty.
- **Lead-run Device B secret scan** (copied to
  `x86_64/raw/w867-b-secret-scan.txt`): sha256
  `34e5f5510dd88d57565adaf791c7d4d093ad30c5fcd10d2d5cb616a01d44b0cf`;
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`;
  `COMMIT=21047311… TREE=7c7f61ea…`; `START_UTC=2026-12-26T10:10:43Z`;
  `END_UTC=2026-12-26T10:10:45Z`; `SECRET_SCAN_RC=0`; 4079 files / 0 findings.
- w866 bundle sha256 `b226108d…`, 27832 bytes, `requires 974ae35d…`,
  `headRef refs/heads/swarm/device-b-local-model-task-router`,
  `verifiedLocally true`, `verifiedOnDeviceB true`. `diff.patch` sha256
  `1d7e98c4…`, 127403 bytes.

**x86_64 timestamp basis (honest):** Device B's raw stdout has no wall-clock
start; w866 recorded no per-command start time. The x86 evidence window in
`evidence-x86_64.json` therefore uses the actual Device B commit timestamp as
`startedAt` (`2026-12-26T10:08:36.000Z`; the unit/combined/syntax runs finished
before the commit) and the Lead scan `END_UTC` as `endedAt`
(`2026-12-26T10:10:45Z`; the scan is the last x86 check and started
`10:10:43Z`). These are anchor-based bounds from recorded facts, **not**
per-command wall-clock measurements; Node's own `duration_ms` values are
141.547175 and 214.98687. w866 `recordedAt` is `2026-12-26T10:09:30Z`.

## Evidence validation and synthetic local policy

Both records validate as `shall.localCI.evidence.v1`
(`evidence-validation.json`: `valid true`, `code evidence/valid`):

| Architecture | Evidence ID | Evidence digest | Log digest |
| --- | --- | --- | --- |
| x86_64 | `ev-21047311-x86_64-vanthor-intel-worker` | `sha256:8ee9342698170231c98e93031ffc859ab013675516eaab775f56cc5de622fec0` | `sha256:bef26a26acbbfead4f964808b74379f74d117c61130fa3251b6aa4a835c76f3f` |
| arm64 | `ev-21047311-arm64-m5-controller` | `sha256:0ed45b275e04dc11a46676c0b4c85d0fda90fc1fc8f5eca52e0124f52997ab49` | `sha256:a2cde604caa510c9a5a2003d570d7e472afbebe3acced1006d2edc576d672485` |

Policy `w867-device-b-local-model-task-router-local-gate-2026-12-26`
(version 1), `freshness 24 h` / `maxFutureSkewMs 60000`:

- required test: `local-model-task-router-unit`;
- required security checks: `syntax-check`, `secret-scan`;
- required architecture check: `native-architecture-confirmed`;
- required architectures: `x86_64` + `arm64`;
- required suites: `device-b-local-model-task-router-x86_64` +
  `device-b-local-model-task-router-arm64-w867`;
- owner `device-b-w866`, task `DEVICE-B-LOCAL-MODEL-TASK-ROUTER`, branch
  `swarm/device-b-local-model-task-router`, status `active`;
- review: 1 required approval, reviewer `w867-independent-verifier`, role
  `independent-verifier`, self-approval prohibited;
- merge authorization: actor `local-owner-w867`, role `local-owner`,
  self-authorization prohibited.

Reviews and authorization are **synthetic local records** (not human, not
external, not signatures); `humanReview: false`, kind
`local-independent-verification` / `synthetic-local-owner-authorization`.
Extra checks `purity-static` and `local-model-task-router-combined-suite`
are present and passing but are not required by policy.

## Gate evaluation

- Explicit gate `now`: `2026-12-26T10:13:43.000Z`;
  `evaluateLocalCIMergeGate` → `decision pass`, `allowed true`, code
  `local_ci_merge_gate/passed`, `findingCodes []`.
- Policy digest: `sha256:1ee5fbe4ebfd53edbd1d4209baeb2a1c3b08d46ba98e8500b1c03ae470f018b7`
- Candidate digest: `sha256:f73a46512935342236afaa736892df30ba0f91d38693d94c6c80621bb5fb1f03`
- Evidence digest: `sha256:985898bc94112b547b412878137b6f4ae60c7aa42c385d4397a2add18cb5f038`
- **Binding digest: `sha256:fe0b0e8741c4e3221e7b2c4895f6c45804e4b6a56e65142dd7cf56d63b85ecd4`**
- Coverage is true for both architectures for the required test
  `local-model-task-router-unit`, both security checks (`syntax-check`,
  `secret-scan`) and `native-architecture-confirmed`; accepted evidence IDs
  are `ev-21047311-arm64-m5-controller` and
  `ev-21047311-x86_64-vanthor-intel-worker`.

## Real-git replica integration and durable ref

- Fresh `/tmp/w867-localci-replica` cloned `--shared` from the local common
  object dir, clone origin removed (`git remote` empty), checked out
  `swarm/device-b-local-model-task-router` at exact base `974ae35d…`
  (tree `abfb3e5b…`), clean.
- Real `integrateLocalCICandidate` call (checked-out clean target → ff-merge
  path) returned `status merged`, `merged true`, `updatedVia ff-merge`,
  `targetShaBefore 974ae35d…`, `targetShaAfter 21047311…`,
  `mergedTreeHash == candidateTreeHash == 7c7f61ea…`,
  `treeMatchesCandidate true`.
- Replica after: branch tip `21047311…`, tree `7c7f61ea…`, HEAD at candidate,
  worktree clean, fast-forward descendant of base with exactly 1 commit in
  range.
- Durable shared-repo ref
  `refs/heads/swarm/device-b-local-model-task-router-gated` was created
  create-only (`update-ref <new> 21047311… 0000…`) at `21047311…`
  (tree `7c7f61ea…`). Shared repo HEAD/branch stayed
  `974ae35d…`/`swarm/device-b-task-router-gate`; candidate branch stayed
  `0b345e30…`; verify ref is `21047311…`. See `integration-result.json`,
  `refs-check.txt`.

## Negative controls (4/4 rejected)

| Control | Outcome | Finding codes |
| --- | --- | --- |
| stale evidence (now + 25 h) | `reject` | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence (validly resealed against base) | `reject` | `evidence/commit_mismatch`, `evidence/tree_mismatch`, missing required arch/security/test/suite |
| tampered evidence digest (`commitSha` edited, not resealed) | `reject` | `evidence/digest_mismatch`, missing required arch/security/test/suite |
| target moved TOCTOU (fresh negative replica; `beforeRefUpdate` moves target) | `rejected` at stage `toctou` | `target/base_moved` |

The negative replica final target is the moved commit created by `commit-tree`
from base (not the candidate); the integrator did not advance it.

## Limits (explicit)

- Local-only gate PASS over the **declared policy checks** — not a full-suite
  or full-L4 green claim. No full L4, no line-pin/static tests, no runtime
  wiring tests, no package-wide suite was run (candidate adds two pure files
  only; w866 ran new suite + four-suite sibling combination).
- Evidence digest proves self-consistency only; there is no hardware/device
  signature. x86 timestamp is the documented anchor-based window above.
- Review/authorization are explicit synthetic local records from this task's
  delegation, not human/external identities.
- Candidate is not pushed; the lead/local integrator owns the next step. The
  gated ref is a local shared-repo ref, nothing in the candidate branch or
  target evidence commit was moved.

## Artifact map

- `fetch.stdout.txt`, `bundle-verify.txt`, `bundle-heads.txt`,
  `bundle-sha256.txt`, `candidate-branch-before.txt`,
  `worker-head-before.txt` — bundle/ref checks.
- `x86_64/raw/` — copied w866 evidence (51 manifest-listed files + manifest)
  plus the Lead's raw secret scan; bundle lives here too.
- `arm64/` — w867 independent capture (`runs.json`, `host-facts.json`,
  `run.log.txt`, `raw/`).
- `evidence-x86_64.json`, `evidence-arm64.json`, `evidence-validation.json`.
- `policy.json`, `candidate.json`, `requirements.json`,
  `gate-decision.json`, `gate-summary.json`.
- `integration-result.json`, `negative-controls.json`, `refs-check.txt`.
- `digests.json` — sha256 of every artifact in this directory except itself.
- `scripts/local/w867-device-b-task-router-gate-{capture-arm64,evidence,integrate,finalize}.mjs`
  reproduce capture, evidence/gate, replica integration and digest finalize.
