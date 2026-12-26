# w856 — Device B local-model quality ledger (684b53b1) Local CI gate evidence

**Status: GATE PASS (local only).** w856 independently reproduced the eleventh
real Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-local-model-quality-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/docs/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `684b53b12d84bd81d3d66a9d62b3112400ffe52f` |
| Candidate tree / parent | `da4e4c646aab0aab82e1d34094ebb600ca32c860` / `70d9f5915d8833230736845c516f2c4a5ade18ea` |
| Base | `70d9f5915d8833230736845c516f2c4a5ade18ea` (tree `49b36781546322d132d7f235de779a0b681b9285`) |
| Chain | `70d9f591` → `684b53b1`; exactly 1 commit |
| Cumulative diff vs base | exactly 2 new files, +1878 lines: `packages/shall-product/src/localModelQualityLedger.js` (850 lines, 34620 bytes, sha256 `580229a9…`) and `packages/shall-product/test/localModelQualityLedger.test.js` (1028 lines, 46270 bytes, sha256 `22f23f69…`) |
| Candidate blob sha256 | source `580229a96d569427f1b37e0347f743aead3acbc422e623e28453022edd6f5c82`; test `22f23f698b7bcf63fc43a08aa89a17770201c838641a89a82e9013b12c24026a` |
| Bundle | `x86_64/device-b-local-model-quality-ledger.bundle`, 18946 bytes, sha256 `21461537e7f2560f6f1f8456583d9a9ac884023dd6f9a9a4419f89cf9fbe6727` |
| arm64 independent run (w856) | **60/60 pass** new suite, fail/skip/todo 0, `duration_ms 55.695625`, exit 0; **277/277 pass** combined sibling suite, `duration_ms 83.0855`, exit 0 |
| x86_64 Device B run (w855) | **60/60 pass** new suite, fail/skip/todo 0, `duration_ms 147.591429`, exit 0; **277/277 pass** combined sibling suite, `duration_ms 191.083559`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 (w856) and x86_64 (w855) |
| Secret scan | arm64 w856 3851 tracked text files / 0 findings, exit 0; Lead-run Device B x86_64 at exact candidate/tree 3851 / 0, rc 0, `START_UTC 2026-12-26T07:46:57Z`..`END_UTC 07:46:59Z`; w855 Device B scan 3851 / 0 |
| Purity static scan | arm64 w856 0 forbidden hits, 21/21 checks true, zero imports; Device B w855 0 forbidden hits, `sourceImports []`, 9/9 checks true |
| Gate decision | `pass`, allowed `true`, `findingCodes: []`, required coverage true on both architectures |
| Gate binding digest | `sha256:634eec5f527ec242b9f3d61da4e91f6c1e62525c0ec346be4ce8b9526df4e59f` |
| Real-git replica integration | `merged` via `ff-merge`: `70d9f591` → `684b53b1`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-local-model-quality-gated` → `684b53b1` (created create-only, tree `da4e4c64…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-856-device-b-quality-gate`, branch
  `swarm/device-b-quality-ledger-gate`, initial/final pre-evidence-commit HEAD
  `70d9f5915d8833230736845c516f2c4a5ade18ea`.
- The existing branch `swarm/device-b-local-model-quality-ledger` was at the
  w855 evidence commit `49d8482544a4223d953fde4e33e979be5cfa3c4a` before and
  after this gate and was not overwritten. The bundle was fetched, for
  verification only, into
  `refs/w856-verify/device-b-local-model-quality-ledger` at `684b53b1…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w856-candidate-arm64` (created with `git worktree add --detach`), with
  the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network). Only
  untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `70d9f5915d8833230736845c516f2c4a5ade18ea`, branch
  `local-first/2026-12-24-steer` (unchanged). The main checkout was observed
  at `746928e143607aef4ffc38334b93ff5920a5c324` on `main`.
- The only shared-ref additions made by w856 are the `w856-verify` ref and
  `refs/heads/swarm/device-b-local-model-quality-gated`; the candidate branch
  stayed at `49d84825…`.
- The only committed changes in this worker are new files under this evidence
  directory and `scripts/local/w856-device-b-quality-gate-*.mjs` (local
  evidence commit on top of `70d9f591`). No product file is changed by that
  commit.

## Candidate verification (local, object-level)

- `git bundle verify` → okay; the bundle lists
  `684b53b12d84bd81d3d66a9d62b3112400ffe52f refs/heads/swarm/device-b-local-model-quality-ledger`
  and requires `70d9f5915d8833230736845c516f2c4a5ade18ea`; sha256 equals the
  w855 manifest value above (`21461537…`).
- Fetched to
  `refs/w856-verify/device-b-local-model-quality-ledger`; commit/tree/parent
  verified equal to the assigned values; `git rev-list --count base..candidate`
  = 1; parent is base `70d9f591…`.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/localModelQualityLedger.js` and
  `A packages/shall-product/test/localModelQualityLedger.test.js`; numstat
  850/0 and 1028/0; `git show candidate:<file>` sha256/line/byte counts equal
  the values above. No sibling file changed (`localModelConcurrencyPolicy.js`,
  `localModelWorkerBroker.js`, `localModelPoolController.js` and their tests
  are identical at base and candidate).
- Commit timestamp `2026-12-26T11:44:56+04:00` (= `2026-12-26T07:44:56Z`),
  message `feat(ai): evidence-based local-model quality ledger with strict thresholds and staleness`.
- `fetch.stdout.txt` records the `git bundle verify` and the explicit
  `refs/heads/swarm/device-b-local-model-quality-ledger:refs/w856-verify/device-b-local-model-quality-ledger`
  fetch (both exit 0).

## Arm64 (w856) independent verification

Produced by `scripts/local/w856-device-b-quality-gate-capture-arm64.mjs` in
the detached candidate worktree on the arm64 host (`m5-controller`, hostname
`Shalls-MBP`, macOS 27.0.1 build 26A434, Node v24.15.0, git 2.54.0).
Recorded in `arm64/runs.json`; raw stdout/stderr and timestamps are under
`arm64/raw/`.

- `node --test packages/shall-product/test/localModelQualityLedger.test.js`
  → exit 0, 60 tests / 60 pass / 0 fail / 0 cancelled / 0 skipped / 0 todo,
  `duration_ms 55.695625`, 60 check-mark lines. Run window
  `2026-12-26T07:48:15.468Z`..`07:48:15.553Z`.
- `node --test packages/shall-product/test/localModelQualityLedger.test.js
  packages/shall-product/test/localModelConcurrencyPolicy.test.js
  packages/shall-product/test/localModelWorkerBroker.test.js
  packages/shall-product/test/localModelPoolController.test.js`
  → exit 0, 277 tests / 277 pass / 0 fail / 0 cancelled / 0 skipped / 0 todo,
  `duration_ms 83.0855`, 277 check-mark lines (60 + 69 + 77 + 71). Run window
  `2026-12-26T07:48:15.554Z`..`07:48:15.665Z`.
- `node --check packages/shall-product/src/localModelQualityLedger.js` → exit
  0; no stdout/stderr. `node --check
  packages/shall-product/test/localModelQualityLedger.test.js` → exit 0; no
  stdout/stderr.
- `node scripts/secret-scan.mjs` → exit 0; `secret scan passed: 3851 tracked
  text files, 0 findings (current tree only)`; no stderr.
- Purity static check (comments stripped; w856 in-process): 0 forbidden hits;
  21/21 checks true — zero imports; no dynamic import/require/reexports; no
  ambient clock, randomness, timers, network, filesystem, subprocess, process
  or misc global access; `advisoryOnly: true`, `sideEffects: false`,
  `performsModelCalls: false`, `readsClock: false`, `mutatesInputs: false`,
  `appliesAutomatically: false`; exports `evaluateLocalModelQuality`,
  `resolveLocalModelQualityPolicy`, `LocalModelQualityLedgerError`; injected
  `input.now`. See `arm64/raw/purity-check.json`.

## x86_64 (Device B, w855) evidence and Lead scan

The copied Device B evidence lives under `x86_64/raw/` (39 files: the 37-file
w855 evidence directory plus the Lead's raw secret scan; the bundle is also at
`x86_64/device-b-local-model-quality-ledger.bundle`). The w855 `manifest.json`
sha256 is `5b7d2c06…`; every manifest-listed file's sha256/size was re-verified.

- w855 `evidence.json` sha256 `509e0bec…`: candidate/tree/parent/base, branch,
  `commitsInRange 1`, 2 new files / +1878 lines, `committedAt
  2026-12-26T11:44:56+04:00`.
- Device B new suite: `tests 60`, `pass 60`, `fail 0`, `skipped 0`,
  `durationMs 147.591429`, `wallMs 267`, exit 0, stderr empty
  (`x86_64/raw/test-stdout.txt` sha256 `57a689a5…`, 60 check marks).
- Device B combined: `tests 277`, `pass 277`, `fail 0`, `skipped 0`,
  `durationMs 191.083559`, `wallMs 316`, exit 0, stderr empty; per-suite
  `60 + 69 + 77 + 71`; stdout sha256 `670e50fe…`, 277 check marks.
- `node-check.txt` exactly `src_check_exit=0\ntest_check_exit=0\n`; w855
  evidence `nodeCheck.sourceExit 0`, `nodeCheck.testExit 0`.
- w855 static purity (`x86_64/raw/purity-static.json`): `sourceImports []`,
  `forbiddenHits {}`, checks `zeroImports`, `noAmbientClock`, `noRandomness`,
  `noTimers`, `noNetwork`, `noProcessApi`, `declaredAdvisoryOnly`,
  `declaredSideEffectsFalse`, `declaredPerformsModelCallsFalse` all true;
  source/test file hash/byte/line bindings equal the candidate values.
- w855 Device B secret scan: `secret scan passed: 3851 tracked text files, 0
  findings (current tree only)`; exit file `secret_scan_exit=0`; stderr empty.
- **Lead-run Device B secret scan** (copied to
  `x86_64/raw/w856-b-secret-scan.txt`): sha256
  `9e238e008f63dc3b5aaf13310cff9dea06dac128ba98776b92892a65fd89cf70`;
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`;
  `COMMIT=684b53b1… TREE=da4e4c64…`; `START_UTC=2026-12-26T07:46:57Z`;
  `END_UTC=2026-12-26T07:46:59Z`; `SECRET_SCAN_RC=0`; 3851 files / 0 findings.
- w855 bundle sha256 `21461537…`, 18946 bytes, `requires 70d9f591…`,
  `headRef refs/heads/swarm/device-b-local-model-quality-ledger`,
  `verifiedLocally true`, `verifiedOnDeviceB true`. `diff.patch` sha256
  `73ad2990…`, 83313 bytes.

**x86_64 timestamp basis (honest):** Device B's raw stdout has no wall-clock
start; w855 recorded no per-command start time. The x86 evidence window in
`evidence-x86_64.json` therefore uses the actual Device B commit timestamp as
`startedAt` (`2026-12-26T07:44:56.000Z`; the unit/combined/syntax runs finished
before the commit) and the Lead scan `END_UTC` as `endedAt`
(`2026-12-26T07:46:59Z`; the scan is the last x86 check and started
`07:46:57Z`). These are anchor-based bounds from recorded facts, **not**
per-command wall-clock measurements; Node's own `duration_ms` values are
147.591429 and 191.083559. w855 `recordedAt` is `2026-12-26T07:46:29Z`.

## Evidence validation and synthetic local policy

Both records validate as `shall.localCI.evidence.v1`
(`evidence-validation.json`: `valid true`, `code evidence/valid`):

| Architecture | Evidence ID | Evidence digest | Log digest |
| --- | --- | --- | --- |
| x86_64 | `ev-684b53b1-x86_64-vanthor-intel-worker` | `sha256:42417dd358382d5217a7e3e45b836b4b50a44bfd9e54aae0a31906df016f8b17` | `sha256:57a689a59ee01bb5608eb5a4079a98034091d7bd29288a646d03af68c642735f` |
| arm64 | `ev-684b53b1-arm64-m5-controller` | `sha256:6a99b352958737e8259afdb3352920c8d19c3edbd19eeb4079e220f37b385259` | `sha256:3655fc2a92eb7216b0d5cabd210e5f92e68d5d8595fdf5250a9981e3b8b899bf` |

Policy `w856-device-b-local-model-quality-ledger-local-gate-2026-12-26`
(version 1), `freshness 24 h` / `maxFutureSkewMs 60000`:

- required test: `local-model-quality-ledger-unit`;
- required security checks: `syntax-check`, `secret-scan`;
- required architecture check: `native-architecture-confirmed`;
- required architectures: `x86_64` + `arm64`;
- required suites: `device-b-local-model-quality-ledger-x86_64` +
  `device-b-local-model-quality-ledger-arm64-w856`;
- owner `device-b-w855`, task `DEVICE-B-LOCAL-MODEL-QUALITY-LEDGER`, branch
  `swarm/device-b-local-model-quality-ledger`, status `active`;
- review: 1 required approval, reviewer `w856-independent-verifier`, role
  `independent-verifier`, self-approval prohibited;
- merge authorization: actor `local-owner-w856`, role `local-owner`,
  self-authorization prohibited.

Reviews and authorization are **synthetic local records** (not human, not
external, not signatures); `humanReview: false`, kind
`local-independent-verification` / `synthetic-local-owner-authorization`.
Extra checks `purity-static` and `local-model-quality-ledger-combined-suite`
are present and passing but are not required by policy.

## Gate evaluation

- Explicit gate `now`: `2026-12-26T07:49:12.000Z`;
  `evaluateLocalCIMergeGate` → `decision pass`, `allowed true`, code
  `local_ci_merge_gate/passed`, `findingCodes []`.
- Policy digest: `sha256:1f38011a6913ccda23b2592d98c58bc492ff9302c9ac95e9f28edd52c17ef1aa`
- Candidate digest: `sha256:0713b2d3ecaa7f8ef3123cee8adf76c2f0f8d2c7626b53e674c0865852d225f9`
- Evidence digest: `sha256:2e856f75fd4ed8cf12a811ea0ff85d292f946660944fbc69d25aad1152024226`
- **Binding digest: `sha256:634eec5f527ec242b9f3d61da4e91f6c1e62525c0ec346be4ce8b9526df4e59f`**
- Coverage is true for both architectures for the required test
  `local-model-quality-ledger-unit`, both security checks (`syntax-check`,
  `secret-scan`) and `native-architecture-confirmed`; accepted evidence IDs
  are `ev-684b53b1-arm64-m5-controller` and
  `ev-684b53b1-x86_64-vanthor-intel-worker`.

## Real-git replica integration and durable ref

- Fresh `/tmp/w856-localci-replica` cloned `--shared` from the local common
  object dir, clone origin removed (`git remote` empty), checked out
  `swarm/device-b-local-model-quality-ledger` at exact base `70d9f591…`
  (tree `49b36781…`), clean.
- Real `integrateLocalCICandidate` call (checked-out clean target → ff-merge
  path) returned `status merged`, `merged true`, `updatedVia ff-merge`,
  `targetShaBefore 70d9f591…`, `targetShaAfter 684b53b1…`,
  `mergedTreeHash == candidateTreeHash == da4e4c64…`,
  `treeMatchesCandidate true`.
- Replica after: branch tip `684b53b1…`, tree `da4e4c64…`, HEAD at candidate,
  worktree clean, fast-forward descendant of base with exactly 1 commit in
  range.
- Durable shared-repo ref
  `refs/heads/swarm/device-b-local-model-quality-gated` was created
  create-only (`update-ref <new> 684b53b1… 0000…`) at `684b53b1…`
  (tree `da4e4c64…`). Shared repo HEAD/branch stayed
  `70d9f591…`/`swarm/device-b-quality-ledger-gate`; candidate branch stayed
  `49d84825…`; verify ref is `684b53b1…`. See `integration-result.json`,
  `refs-check.txt`.

## Negative controls (4/4 rejected)

| Control | Outcome | Finding codes |
| --- | --- | --- |
| stale evidence (now + 25 h) | `reject` | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence (validly resealed against base) | `reject` | `evidence/commit_mismatch`, `evidence/tree_mismatch`, missing required arch/security/test/suite |
| tampered evidence digest (`commitSha` edited, not resealed) | `reject` | `evidence/digest_mismatch`, missing required arch/security/test/suite |
| target moved TOCTOU (fresh negative replica; `beforeRefUpdate` moves target) | `rejected` at stage `toctou` | `target/base_moved` |

The negative replica final target is the moved commit
`e96d1f2484f0b1c7cab55404638bbe0d58e84dbe` (not the candidate); the
integrator did not advance it.

## Limits (explicit)

- Local-only gate PASS over the **declared policy checks** — not a full-suite
  or full-L4 green claim. No full L4, no line-pin/static tests, no runtime
  wiring tests, no package-wide suite was run (candidate adds two pure files
  only; w855 ran new suite + four-suite sibling combination).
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
- `x86_64/` — copied w855 evidence (`raw/` 39 files incl. Lead scan) + bundle.
- `arm64/` — w856 independent capture (`runs.json`, `host-facts.json`,
  `run.log.txt`, `raw/`).
- `evidence-x86_64.json`, `evidence-arm64.json`, `evidence-validation.json`.
- `policy.json`, `candidate.json`, `requirements.json`,
  `gate-decision.json`, `gate-summary.json`.
- `integration-result.json`, `negative-controls.json`, `refs-check.txt`.
- `digests.json` — sha256 of every artifact in this directory except itself.
- `scripts/local/w856-device-b-quality-gate-{capture-arm64,evidence,integrate,finalize}.mjs`
  reproduce capture, evidence/gate, replica integration and digest finalize.
