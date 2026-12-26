# w849 — Device B local-model pool controller (99ae873f) Local CI gate evidence

**Status: GATE PASS (local only).** w849 independently reproduced the tenth real
Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-local-model-pool-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/docs/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `99ae873f3a131a23aa8c0a4d6522431452d15c76` |
| Candidate tree / parent | `095b59947051617ad9f8d68e3404e9efa742ede8` / `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5` |
| Base | `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5` (tree `ebe1eb78a7aaa310363fe9eca2bdbc7a230fa54e`) |
| Chain | `aab75abd` → `99ae873f`; exactly 1 commit |
| Cumulative diff vs base | exactly 2 new files, +2600 lines: `packages/shall-product/src/localModelPoolController.js` (1149 lines, 51281 bytes, sha256 `b6423a98…`) and `packages/shall-product/test/localModelPoolController.test.js` (1451 lines, 58169 bytes, sha256 `a76e91d5…`) |
| Candidate blob sha256 | source `b6423a987fb483c812f8a9a52f636ec0b31f16b81c7082cef25f43dde1b55209`; test `a76e91d531fc0d93b43ce79fb4abf5ae02b81448695887b9500d84fd61fb856e` |
| Bundle | `x86_64/device-b-local-model-pool-controller.bundle`, 23544 bytes, sha256 `ca901b61919a54738569bc643e303c23cce633fa1f5156cfda361362b8a13be7` |
| arm64 independent run (w849) | **71/71 pass** new suite, fail/skip/todo 0, `duration_ms 59.811125`, exit 0; **217/217 pass** combined sibling suite, `duration_ms 65.624333`, exit 0 |
| x86_64 Device B run (w848) | **71/71 pass** new suite, fail/skip/todo 0, `duration_ms 173.013621`, exit 0; **217/217 pass** combined sibling suite, `duration_ms 193.564354`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 (w849) and x86_64 (w848) |
| Secret scan | arm64 w849 3693 tracked text files / 0 findings, exit 0; Lead-run Device B x86_64 at exact candidate/tree 3693 / 0, rc 0; w848 Device B scan 3693 / 0 |
| Purity static scan | arm64 w849 0 forbidden hits, 21/21 checks true; Device B w848 0 forbiddenHits, `importsOnlySiblingPureModules true`, 7/7 checks true |
| Gate decision | `pass`, allowed `true`, `findingCodes: []`, required coverage true on both architectures |
| Gate binding digest | `sha256:e45d44b98ffafd1ddeefb6a23a32db381f6a600f3ab5389ec17f551441e0026d` |
| Real-git replica integration | `merged` via `ff-merge`: `aab75abd` → `99ae873f`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-local-model-pool-gated` → `99ae873f` (created create-only, tree `095b5994…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-849-device-b-pool-gate`, branch
  `swarm/device-b-pool-controller-gate`, initial/final pre-evidence-commit
  HEAD `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5`.
- The existing branch `swarm/device-b-local-model-pool-controller` was at the
  w848 evidence commit `8ba8f9b42d4859b10981442d3ebc84a9c374b5ac` before and
  after this gate and was not overwritten. The bundle was fetched, for
  verification only, into
  `refs/w849-verify/device-b-local-model-pool-controller` at `99ae873f…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w849-candidate-arm64` (created with `git worktree add --detach`), with
  the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network). Only
  untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5`, branch
  `local-first/2026-12-24-steer` (unchanged). The main checkout was observed at
  `746928e143607aef4ffc38334b93ff5920a5c324` on `main`.
- The only shared-ref additions made by w849 are the `w849-verify` ref and
  `refs/heads/swarm/device-b-local-model-pool-gated`; the candidate branch
  stayed at `8ba8f9b4…`.
- The only committed changes in this worker are new files under this evidence
  directory and `scripts/local/w849-device-b-pool-gate-*.mjs` (local evidence
  commit on top of `aab75abd`). No product file is changed by that commit.

## Candidate verification (local, object-level)

- `git bundle verify` → okay; the bundle lists
  `99ae873f3a131a23aa8c0a4d6522431452d15c76 refs/heads/swarm/device-b-local-model-pool-controller`
  and requires `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5`; sha256 equals the
  w848 manifest value above (`ca901b61…`).
- Fetched to
  `refs/w849-verify/device-b-local-model-pool-controller`; commit/tree/parent
  verified equal to the assigned values; `git rev-list --count base..candidate`
  = 1; parent is base `aab75abd…`.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/localModelPoolController.js` and
  `A packages/shall-product/test/localModelPoolController.test.js`; numstat
  1149/0 and 1451/0; `git show candidate:<file>` sha256/line/byte counts equal
  the values above. No sibling file changed (`localModelConcurrencyPolicy.js`,
  `localModelWorkerBroker.js`, and both sibling tests are identical at base and
  candidate).
- Commit timestamp `2026-12-26T10:30:51+04:00` (= `2026-12-26T06:30:51Z`),
  message `feat(ai): pure local-model pool controller composing admission policy and fenced broker`.
- `fetch.stdout.txt` records the `git bundle verify` and the explicit
  `refs/heads/swarm/device-b-local-model-pool-controller:refs/w849-verify/device-b-local-model-pool-controller`
  fetch (both exit 0).

## Arm64 (w849) independent verification

Produced by `scripts/local/w849-device-b-pool-gate-capture-arm64.mjs` in the
detached candidate worktree on the arm64 host (`m5-controller`, hostname
`Shalls-MBP`, macOS 27.0.1 build 26A434, Node v24.15.0, git 2.54.0).
Recorded in `arm64/runs.json`; raw stdout/stderr and timestamps are under
`arm64/raw/`.

- `node --test packages/shall-product/test/localModelPoolController.test.js`
  → exit 0, 71 tests / 71 pass / 0 fail / 0 cancelled / 0 skipped / 0 todo,
  `duration_ms 59.811125`, 71 check-mark lines. Run window
  `2026-12-26T06:34:33.220Z`..`06:34:33.304Z`.
- `node --test packages/shall-product/test/localModelConcurrencyPolicy.test.js
  packages/shall-product/test/localModelWorkerBroker.test.js
  packages/shall-product/test/localModelPoolController.test.js`
  → exit 0, 217 tests / 217 pass / 0 fail / 0 cancelled / 0 skipped / 0 todo,
  `duration_ms 65.624333`, 217 check-mark lines (69 + 77 + 71). Run window
  `2026-12-26T06:34:33.305Z`..`06:34:33.395Z`.
- `node --check packages/shall-product/src/localModelPoolController.js` → exit
  0; no stdout/stderr. `node --check
  packages/shall-product/test/localModelPoolController.test.js` → exit 0; no
  stdout/stderr.
- `node scripts/secret-scan.mjs` → exit 0; `secret scan passed: 3693 tracked
  text files, 0 findings (current tree only)`; no stderr.
- Purity static check (comments stripped; w849 in-process): 0 forbidden hits;
  21/21 checks true — imports only the two unchanged pure sibling modules
  (`./localModelConcurrencyPolicy.js` importing `planLocalModelConcurrency` /
  `resolveLocalModelConcurrencyPolicy`; `./localModelWorkerBroker.js`
  importing `planLocalModelWorkerBroker` /
  `resolveLocalModelWorkerBrokerPolicy`); no re-export/require/dynamic import,
  no clock or randomness, no timers, no network, no filesystem, no subprocess,
  no process/misc global access, `sideEffects: false`, `advisoryOnly: true`,
  `spawnsWorkers: false`, `performsActions: false`, `measuredSpeedup: null`,
  `export function tickLocalModelPool(`, `export function
  resolveLocalModelPoolPolicy(`, `export function planLocalModelPool(`, and
  injected `input.now` with no `Date`. The source baseline
  `sha256 b6423a98…`, 51281 bytes, 1149 lines.
- Whole arm64 capture window: `2026-12-26T06:34:33.220Z`..`06:34:34.190Z`.
- The arm64 capture happened after the Lead's Device B secret-scan END
  (`2026-12-26T06:32:42Z`).

## x86_64 (Device B / w848) evidence and Lead secret scan

- Copied unchanged from
  `../worker-848-device-b-pool-controller/reports/evidence/device-b-dev-r243-pool-controller/`
  into `x86_64/raw/` (36 manifest files + manifest.json, every manifest
  sha256/bytes re-checked; plus the Lead scan file below). The bundle is also
  copied to `x86_64/device-b-local-model-pool-controller.bundle`.
  `evidence.json` sha256 `8a338154…`; `manifest.json` sha256 `95c3017b…`;
  `diff.patch` 113151 bytes sha256 `038f5302…`.
- Device B evidence: `99ae873f…`, tree `095b5994…`, parent/base `aab75abd…`,
  branch `swarm/device-b-local-model-pool-controller`, 1 commit in range,
  exactly 2 new files, +2600. New suite: 71/71 pass, `duration_ms 173.013621`,
  wall 243 ms, stdout 5738 bytes (`sha256 4cd71b8b…`). Combined sibling suite:
  69+77+71 = 217/217 pass, `duration_ms 193.564354`, wall 581 ms, stdout 18313
  bytes (`sha256 78103e2e…`). `node --check` both files OK
  (`node-check.txt` = `source_exit=0\ntest_exit=0\n`; evidence
  `outputBytes 0`, node v24.15.0).
- Device B purity (`x86_64/raw/purity-check.txt`): `forbiddenHits []`,
  `importsOnlySiblingPureModules true`, imports exactly the two sibling pure
  modules; all 7 checks true (`declaredAdvisoryOnly`,
  `declaredSideEffectsFalse`, `declaredMeasuredSpeedupNull`, `exportedTick`,
  `exportedResolver`, `explicitNow`, `noAmbientIo`). Its `lines: 1150` uses
  the trailing-newline split convention; `bytes 51281` and `sha256
  b6423a98…` equal the candidate. The canonical source line count is 1149.
- Device B raw secret scan (`x86_64/raw/secret-scan.txt`): 3693 tracked text
  files, 0 findings, exit 0. Device B `evidence.json` / `manifest.json` bind the
  same candidate/tree/parent and file hashes.
- Lead-run Device B secret scan (the actual B run), copied unchanged from
  `/tmp/w849-b-secret-scan.txt` to `x86_64/raw/w849-b-secret-scan.txt`, sha256
  `8db9a1ed2ccbc449f08ae8d16b91ba16954b0f7693c909f85c8481ee4f8fc486`:
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`,
  `COMMIT=99ae873f… TREE=095b5994…`, `START_UTC=2026-12-26T06:32:40Z`,
  `END_UTC=2026-12-26T06:32:42Z`, `SECRET_SCAN_RC=0`,
  `secret scan passed: 3693 tracked text files, 0 findings (current tree only)`.
- x86_64 evidence run window is a documented bracket of actual recorded
  anchors: `startedAt 2026-12-26T06:30:51.000Z` (Device B commit timestamp,
  `2026-12-26T10:30:51+04:00`; unit/combined/syntax checks occurred before the
  commit) .. `endedAt 2026-12-26T06:32:42Z` (Lead secret-scan END_UTC, the last
  x86 check; scan START 06:32:40Z). This is not exact per-command wall-clock
  timing; Node recorded `duration_ms 173.013621` (new) / `193.564354`
  (combined). w848 `recordedAt` is `2026-12-26T06:32:08Z`.

## Local CI evidence (commit-bound)

Both records are `shall.localCI.evidence.v1`, commit `99ae873f…`, tree
`095b5994…`, base `aab75abd…`, branch `swarm/device-b-local-model-pool-controller`,
candidateId `cand-device-b-local-model-pool-controller-99ae873f`, repoId
`sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`,
runtime node v24.15.0, config/lockfile hashes read from the candidate commit.
`validateLocalCIEvidence` returned valid for both.

| | x86_64 | arm64 |
| --- | --- | --- |
| evidenceId | `ev-99ae873f-x86_64-vanthor-intel-worker` | `ev-99ae873f-arm64-m5-controller` |
| suiteId | `device-b-local-model-pool-controller-x86_64` | `device-b-local-model-pool-controller-arm64-w849` |
| deviceId | `vanthor-intel-worker` | `m5-controller` |
| architecture / os | `x86_64` / macOS (Darwin x86_64; host Mohameds-MBP) | `arm64` / macOS 27.0.1 |
| startedAt .. endedAt | `2026-12-26T06:30:51.000Z` .. `2026-12-26T06:32:42Z` | `2026-12-26T06:34:33.220Z` .. `06:34:34.190Z` |
| evidence digest | `sha256:8d06485d1be6e7172a766456569202802378c615aed9f72d984c9dc9032ba963` | `sha256:fa29b66d44a2f89488354ca8a22542c8fd2afd3ed1cff3f2f7b8567439b37a65` |
| logDigest | `sha256:4cd71b8b06a92373e37bc5d6108a772d05f89041d7c5506bcd6c8c927b28121e` | `sha256:fc147d1afb83ff2ef939d068d2d243f0f29803a9f572e0a0bc91f8bd0b8b218e` |
| unit test | 71/71 pass, 173.013621 ms | 71/71 pass, 59.811125 ms |
| combined sibling suite | 217/217 pass, 193.564354 ms | 217/217 pass, 65.624333 ms |
| secret scan | 3693 files, 0 findings, rc 0 | 3693 files, 0 findings, rc 0 |
| required checks | `local-model-pool-controller-unit`, `syntax-check`, `secret-scan`, `native-architecture-confirmed` | same |

The optional extra evidence checks `purity-static` and
`local-model-pool-controller-combined-suite` are present (mandatory within
each evidence record) but are deliberately NOT in the policy's required test
or security check lists. Artifact hashes cover every file under each
architecture directory at evidence creation and are recorded in
`evidence-x86_64.json` / `evidence-arm64.json`.

## Policy (locally-owned, synthetic local role records)

`policy.json` — policyId
`w849-device-b-local-model-pool-controller-local-gate-2026-12-26`, version 1:

- requiredTests: `local-model-pool-controller-unit`;
- requiredSecurityChecks: `syntax-check`, `secret-scan` (purity optional);
- requiredArchitectureChecks: `native-architecture-confirmed`;
- requiredArchitectures: `x86_64`, `arm64`;
- requiredSuites: `device-b-local-model-pool-controller-x86_64`,
  `device-b-local-model-pool-controller-arm64-w849`;
- freshness: 24 h (`maxEvidenceAgeMs 86400000`), `maxFutureSkewMs 60000`;
- review: 1 approval, required reviewer `w849-independent-verifier`, required
  role `independent-verifier`, self-approval prohibited;
- ownership: owner `device-b-w848`, task `DEVICE-B-LOCAL-MODEL-POOL-CONTROLLER`,
  branch `swarm/device-b-local-model-pool-controller`, status `active`;
- merge authorization: actor `local-owner-w849`, role `local-owner`,
  self-authorization prohibited;
- required runtime node v24.15.0; expected config/lockfile hashes from the
  candidate commit.

`candidate.json` reviews/authorization are **explicit local synthetic records**,
not human/external identities and not signatures: reviewer
`w849-independent-verifier` (modeled independent arm64 verification),
`humanReview: false`; local owner actor `local-owner-w849`; authorization
issued at gate now, expires 12 h later (`2026-12-26T18:35:23.000Z`).
`requirements.json` sets explicit `now: 2026-12-26T06:35:23.000Z`.

## Gate evaluation (actual evaluateLocalCIMergeGate)

- decision `pass`, allowed `true`, code `local_ci_merge_gate/passed`,
  `findingCodes: []`.
- acceptedEvidenceIds: `ev-99ae873f-arm64-m5-controller`,
  `ev-99ae873f-x86_64-vanthor-intel-worker`.
- coverage true for both architectures: evidence 1; tests
  `local-model-pool-controller-unit: true`; security `secret-scan: true`,
  `syntax-check: true`; architecture `native-architecture-confirmed: true`.
- policyDigest `sha256:c8fd1bfe4e50102cf8074eac1e7d225d3edbe0dcf36cfb3c65df92e5d1fc0b63`
- candidateDigest `sha256:9b9b0e832c6894f478d7812f983899379920b2f33425e7f2151330080c115823`
- evidenceDigest `sha256:109ab2c1d85cb69bafc3510ed92ff2bd5c7e2358681321d66711d595a1c4b074`
- bindingDigest `sha256:e45d44b98ffafd1ddeefb6a23a32db381f6a600f3ab5389ec17f551441e0026d`
- `evaluatedAt 2026-12-26T06:35:23.000Z`; explicit now same.

Full decision/findings/coverage are in `gate-decision.json` and
`gate-summary.json`.

## Real-git replica integration

`scripts/local/w849-device-b-pool-gate-integrate.mjs` cloned the shared local
object store into `/tmp/w849-localci-replica` with `git clone --shared`,
removed the clone-created `origin` remote, checked out the target branch at
exact base `aab75abd…`, and called the real `integrateLocalCICandidate` on the
checked-out clean target branch.

- status `merged`, `merged: true`, `updatedVia: ff-merge`.
- before: sha `aab75abd…`, tree `ebe1eb78…`, HEAD `aab75abd…`.
- after: sha `99ae873f…`, tree `095b5994…`, HEAD `99ae873f…`, worktree clean.
- is a fast-forward descendant of base; exactly 1 commit in range; tree equals
  candidate (`treeMatchesCandidate: true`); `mergedTreeHash` =
  `candidateTreeHash` = `095b5994…`.
- integrator returned the same gate decision (decision `pass`) with the same
  bindingDigest as the stored `gate-decision.json`.
- durable shared ref created create-only with zero old value:
  `refs/heads/swarm/device-b-local-model-pool-gated` → `99ae873f…`, tree
  `095b5994…`; shared repo HEAD/branch unchanged
  (`aab75abd…` / `swarm/device-b-pool-controller-gate`); the candidate branch
  stayed at `8ba8f9b4…`. No remote, no push, no fetch from any origin.
- replica has no remotes and is clean after integration.

Full object: `integration-result.json`.

## Negative controls (4/4 rejected)

Run in a second throwaway shared clone `/tmp/w849-localci-negative-replica`
(no remotes). All rejected as expected; `negative-controls.json` records the
exact finding codes.

| Control | Outcome | Key codes |
| --- | --- | --- |
| stale evidence — same sealed records evaluated 25 h later | reject | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence — arm64 record resealed validly against base commit/tree | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, required-check coverage missing |
| tampered evidence digest — edit `commitSha` without resealing digest | reject | `evidence/digest_mismatch`, coverage missing |
| target moved TOCTOU — negative replica target advances via `beforeRefUpdate` after the first gate pass | rejected at stage `toctou` | `target/base_moved`; integrator did not overwrite the moved target (final moved sha `07fb32e7…` kept) |

`allRejectedAsExpected: true`.

## Worktree files and reproduction

New files only:

- `scripts/local/w849-device-b-pool-gate-capture-arm64.mjs`
- `scripts/local/w849-device-b-pool-gate-evidence.mjs`
- `scripts/local/w849-device-b-pool-gate-integrate.mjs`
- `scripts/local/w849-device-b-pool-gate-finalize.mjs`

Bundle verify + local fetch (verification ref, no checkout) were run manually
and recorded in `fetch.stdout.txt`.

Order used (all local, explicit now):

```bash
node scripts/local/w849-device-b-pool-gate-capture-arm64.mjs --worktree=/tmp/w849-candidate-arm64
node scripts/local/w849-device-b-pool-gate-evidence.mjs --now=2026-12-26T06:35:23Z
node scripts/local/w849-device-b-pool-gate-integrate.mjs
# write this README and refs-check.txt, then:
node scripts/local/w849-device-b-pool-gate-finalize.mjs
```

The evidence directory contains the raw outputs, host facts, arm64 runs/run
log, generated policy/candidate/requirements/evidence/gate records,
integration result, negative controls, shared-refs snapshot (`refs-check.txt`)
and a full-file `digests.json` manifest (sha256 of every file except
`digests.json`, finalized by the finalize script).

## Limits / non-claims

- Local-only, synthetic-role gate. No network, no push/PR, no `gh`, no origin
  fetch, no remote CI, no Kiorly, no credentials.
- Only the candidate's own 71-case `localModelPoolController.test.js` and the
  three-suite sibling combination (policy 69 + broker 77 + pool 71 = 217) were
  run. No full L4 suite, no package-wide suite, no line-pin/static rerun, and
  no runtime/API wiring test: the module is a new standalone pure library not
  imported by runtime code in this candidate diff.
- Gate PASS covers only the declared required checks (per architecture test,
  syntax, secret scan, native architecture); purity and the combined suite
  were extra evidence, not policy requirements. This is not a full-suite green
  claim.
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
  only shared-repo additions are the w849 verification ref and the create-only
  `swarm/device-b-local-model-pool-gated` ref. The candidate branch
  `swarm/device-b-local-model-pool-controller` remains at the w848 evidence
  commit `8ba8f9b4…`.
- This gate does not merge into `main` and does not replace the Lead's
  integration decision.
