# w832 — Device B local-model-concurrency-policy (34c2503f) Local CI gate evidence

**Status: GATE PASS (local only).** w832 independently reproduced the seventh
real Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-local-model-concurrency-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `34c2503fdaa4b9f97e130dfb9a018ae4ae4d2d33` |
| Candidate tree / parent | `1733bc79186c73af3cd2ad4e48f7f482e237290a` / `e9bf83ccd8a72f2059fba75742e675766d7e52de` |
| Base | `e9bf83ccd8a72f2059fba75742e675766d7e52de` (tree `83abc8c34157317a5d2514bda794e747b99c3582`) |
| Chain | `e9bf83cc` → `34c2503f`; exactly 1 commit |
| Cumulative diff vs base | exactly 2 new files, +2533 lines: `packages/shall-product/src/localModelConcurrencyPolicy.js` (1165 lines, 54183 bytes, sha256 `41243f4c…`) and `packages/shall-product/test/localModelConcurrencyPolicy.test.js` (1368 lines, 60060 bytes, sha256 `16822133…`) |
| Candidate blobs sha256 | source `41243f4c08f16372de8481e4c1db953be33ae185785fd6c0c2c5cde97c1738db`; test `16822133370acb54908f8895ea3389f99c09c5f66253a94c8a94c5a9336310f0` |
| Bundle | `x86_64/device-b-local-model-concurrency.bundle`, 25829 bytes, sha256 `86b1726c6cc857f3eff7e189a501203103adca67cabde04d86168e15afd29bbc` |
| arm64 independent run (w832) | **69/69 pass**, fail/skip/todo 0, `duration_ms 47.009292`, exit 0 |
| x86_64 Device B run (w831) | **69/69 pass**, fail/skip/todo 0, `duration_ms 141.533568`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 (w832) and x86_64 (w831) |
| Secret scan | arm64 w832 3368 tracked text files / 0 findings, exit 0; Lead-run Device B x86_64 at exact candidate/tree 3368 / 0, rc 0 |
| Purity static scan | arm64 w832 0 forbidden code hits; Device B w831 0 forbidden hits, pass true |
| Gate decision | `pass`, allowed `true`, `findingCodes: []`, required coverage true on both architectures |
| Gate binding digest | `sha256:eb68bc26d0445dfe867e3dbf32be5966d36df113139d8792b4fa188bc49f79f2` |
| Real-git replica integration | `merged` via `ff-merge`: `e9bf83cc` → `34c2503f`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-local-model-concurrency-gated` → `34c2503f` (created create-only, tree `1733bc79…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-832-device-b-concurrency-gate`, branch
  `swarm/device-b-local-model-concurrency-gate`, initial/final pre-evidence-commit
  HEAD `e9bf83ccd8a72f2059fba75742e675766d7e52de`.
- The existing branch `swarm/device-b-local-model-concurrency-policy` was at the
  w831 evidence commit `3ebe6e904d8cc663b0c014f289d20e82aa3c49cc` before and
  after this gate and was not overwritten. The bundle was fetched, for
  verification only, into `refs/w832-verify/device-b-local-model-concurrency` at
  `34c2503f…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w832-candidate-arm64` (created with `git worktree add --detach`), with
  the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network). Only
  untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `e9bf83ccd8a72f2059fba75742e675766d7e52de`, branch
  `local-first/2026-12-24-steer` (unchanged). The main checkout was observed at
  `746928e143607aef4ffc38334b93ff5920a5c324` on `main`.
- The only shared-ref additions made by w832 are the `w832-verify` ref and
  `refs/heads/swarm/device-b-local-model-concurrency-gated`; the candidate
  branch stayed at `3ebe6e90…`.

## Candidate verification (local, object-level)

- `git bundle verify` → okay; the bundle lists
  `34c2503fdaa4b9f97e130dfb9a018ae4ae4d2d33 refs/heads/swarm/device-b-local-model-concurrency-policy`
  and requires `e9bf83ccd8a72f2059fba75742e675766d7e52de`; sha256 equals the
  w831 manifest value above (`86b1726c…`).
- Fetched to `refs/w832-verify/device-b-local-model-concurrency`; commit/tree/parent
  verified equal to the assigned values; `git rev-list --count base..candidate`
  = 1; parent is base `e9bf83cc…`.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/localModelConcurrencyPolicy.js` and
  `A packages/shall-product/test/localModelConcurrencyPolicy.test.js`; numstat
  1165/0 and 1368/0; `git show candidate:<file>` sha256/line/byte counts equal
  the values above.
- `fetch.stdout.txt` records the `git bundle verify` and the explicit
  `refs/heads/swarm/device-b-local-model-concurrency-policy:refs/w832-verify/device-b-local-model-concurrency`
  fetch (both exit 0).

## Arm64 (w832) independent verification

Produced by `scripts/local/w832-device-b-concurrency-gate-capture-arm64.mjs`
against `/tmp/w832-candidate-arm64`, with exact UTC start/end per command in
`arm64/runs.json` and raw stdout/stderr under `arm64/raw/`.

- Host: hostname `Shalls-MBP`, `uname -m arm64`, Node `v24.15.0`
  (`process.arch arm64`), macOS 27.0.1 build 26A434, git 2.54.0 (Apple Git-157).
- Unit command: `node --test packages/shall-product/test/localModelConcurrencyPolicy.test.js`.
  Parsed raw output: `tests 69`, `suites 0`, `pass 69`, `fail 0`,
  `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 47.009292`; exit 0.
  Run window `2026-12-26T02:58:51.485Z` .. `02:58:51.556Z` (elapsed 70.842 ms;
  Node-reported `duration_ms` 47.009292). Raw stdout has 69 check-mark lines.
- Syntax: `node --check` on source and test, both exit 0, no stdout/stderr
  (`02:58:51.557Z`..`02:58:51.577Z` and `02:58:51.577Z`..`02:58:51.597Z`).
- Secret scan: `node scripts/secret-scan.mjs` exit 0, stdout
  `secret scan passed: 3368 tracked text files, 0 findings (current tree only)`;
  stderr empty; window `02:58:51.597Z`..`02:58:52.252Z` (elapsed 654.349 ms).
- Purity static check (comments stripped): 0 hits over the 15 patterns
  (static import, re-export from, dynamic import, require(), Math.random,
  Date.now, new Date, timer API, network API, process, node builtin import,
  node I/O builtin specifier, performance.now, crypto, localStorage).
  `sideEffects: false`, `advisoryOnly: true`; `export function
  planLocalModelConcurrency`, `resolveLocalModelConcurrencyPolicy` and
  `estimateSharedModelMemory` exports; injected `input.now`; all 15 purity
  checks true. See `arm64/raw/purity-check.json`.
- Host facts: `arm64/host-facts.json`; candidate worktree HEAD/tree/parent/base
  verified in the capture script.
- Combined arm64 log: `arm64/run.log.txt` (named `.txt` because this repo's
  `.gitignore` ignores `*.log`; every evidence file must be tracked so
  `digests.json.files` can bind it). sha256 `96240f5f…`; `arm64/runs.json`
  records `runLog: run.log.txt`.

## Device B (`x86_64`) evidence

Copied unchanged from w831's committed evidence directory
(`reports/evidence/device-b-dev-r238-model-concurrency/`) into `x86_64/raw/`
(22 manifest-listed files plus its `manifest.json`), plus the bundle in
`x86_64/device-b-local-model-concurrency.bundle` and the Lead-run B secret scan
as `x86_64/raw/w832-b-secret-scan.txt`. All 22 manifest-listed files match every
sha256/size it lists; the manifest itself is also present and copied. Manifest
sha256 `f28ebec1c2e4323addbda04df89be6e1c5efb536aacf2074c245e54953cd32e7`.

- Host: ssh alias `vanthor-intel-worker`, host `Mohameds-MBP`, Darwin x86_64,
  `/usr/local/bin/node v24.15.0`, git 2.50.1 (Apple Git-155), macOS 26.5.2
  build 25F84.
- Unit command (post-commit, assignment command):
  `/usr/local/bin/node --test packages/shall-product/test/localModelConcurrencyPolicy.test.js`;
  raw stdout `x86_64/raw/test-stdout.txt`, sha256
  `499654fe327608c1711658975fa6cc75ee0299613e849129ea3972ca643d22ce`:
  `tests 69`, `suites 0`, `pass 69`, `fail 0`, `cancelled 0`, `skipped 0`,
  `todo 0`, `duration_ms 141.533568`; exit 0 (`test-exit.txt` `0`);
  stderr empty; wall `284` ms (`test-wall-ms.txt`); 69 check-mark lines.
- Syntax: `x86_64/raw/node-check.txt` has
  `node --check src: OK (exit 0)` and `node --check test: OK (exit 0)`,
  `node=v24.15.0`, `checked_at=2026-12-26T02:55:47Z`.
- Purity: `x86_64/raw/purity-check.txt` JSON: `forbiddenHits: []`,
  `pass: true`, all 14 w831 checks true
  (noImportStatements/noReexportsFrom/noRequire/noDynamicImport/
  noClockOrRandomness/noTimers/noNetwork/noFilesystem/noSubprocess/
  declaresSideEffectsFalse/declaresAdvisoryOnly/exportsPlan/exportsResolver/
  injectedNow), bytes 54183, lines 1166 (w831's split counting incl. trailing
  newline), exit 0.
- Device B own secret scan: `x86_64/raw/secret-scan.txt`
  `secret scan passed: 3368 tracked text files, 0 findings (current tree only)`,
  `secret-scan-exit.txt` `0`.
- Lead-run Device B secret scan at the exact candidate/tree
  (`x86_64/raw/w832-b-secret-scan.txt`, 291 bytes, sha256
  `9f54b8b043272a95d0812103985cd6e3ac7594f43b814ac9d1b5fb8b7b7b0faf`):
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`,
  `COMMIT=34c2503f… TREE=1733bc79…`,
  `START_UTC=2026-12-26T02:57:30Z`, `END_UTC=2026-12-26T02:57:31Z`,
  `secret scan passed: 3368 tracked text files, 0 findings (current tree only)`,
  `SECRET_SCAN_RC=0`. This is the authoritative gate scan raw.

### x86_64 timestamp basis (honest limitation)

Device B's captured output has no per-command wall-clock start/end. As in the
prior w811/w816/w825 pattern, the evidence `startedAt`/`endedAt` are a documented
bracket built from actual recorded anchors, not exact per-command timestamps:

- `startedAt = 2026-12-26T02:55:40.000Z` = Device B commit time parsed from
  `x86_64/raw/commit.txt` (`CommitDate: Sat Dec 26 06:55:40 2026 +0400`), which
  equals `evidence.json` `candidate.committedAt`. Unit and syntax runs happened
  before the commit (`node-check.txt` checked_at 02:55:47Z is after).
- `endedAt = 2026-12-26T02:57:31Z` = `END_UTC` of the Lead-run Device B
  secret-scan raw output (the last x86 check; `START_UTC` is 02:57:30Z).
- Gate `now = 2026-12-26T03:00:00.000Z` (both evidence records are inside the
  24 h freshness window: x86 bracket age 149 s; arm64 age ~67.7 s).
- The x86 Node-reported test `duration_ms` 141.533568 is exact.

## Evidence records and required coverage

Two `shall.localCI.evidence.v1` records were built by
`scripts/local/w832-device-b-concurrency-gate-evidence.mjs` (all counts re-parsed
from raw output and asserted), both validated (`evidence-validation.json`,
both `valid: true`, code `evidence/valid`):

| Field | x86_64 (Device B) | arm64 (w832 / m5-controller) |
| --- | --- | --- |
| evidenceId | `ev-34c2503f-x86_64-vanthor-intel-worker` | `ev-34c2503f-arm64-m5-controller` |
| architecture | `x86_64` | `arm64` |
| suiteId | `device-b-local-model-concurrency-x86_64` | `device-b-local-model-concurrency-arm64-w832` |
| os | `macOS (Darwin x86_64; host Mohameds-MBP)` | `macOS 27.0.1` |
| runtime | node `v24.15.0` | node `v24.15.0` |
| startedAt / endedAt | `02:55:40.000Z` / `02:57:31Z` | `02:58:51.485Z` / `02:58:52.256Z` |
| evidence digest | `sha256:00ee1b182417697588cd75cfdb903c93058d7a40462e25e983652af1c8f4a41d` | `sha256:3285149c3e4b39594720a23669c7a366aaa05f42f7e5b794d73cb993fa68d8fd` |
| logDigest | `sha256:499654fe3276…` (Device B test stdout) | `sha256:96240f5f76e5…` (arm64 run.log.txt) |
| artifactHashes | 25 files under `x86_64/` | 12 files under `arm64/` |

Both records carry pass checks for:
`local-model-concurrency-policy-unit` (test), `syntax-check` (security),
`secret-scan` (security), `purity-static` (security; optional extra) and
`native-architecture-confirmed` (architecture). `coverage` in
`gate-decision.json` shows all required tests/security/architecture checks true
on both architectures, one accepted evidence record each.

Evidence digest algorithm note: `createLocalCIEvidence` canonicalises the
record body and seals `digest`; validation recomputes it. Evidence digests
prove self-consistency only (no hardware/device signature).

## Locally-owned policy and synthetic local review/authorization

`policy.json` (`w832-device-b-local-model-concurrency-local-gate-2026-12-26`,
version 1, `shall.localCI.mergePolicy.v1`) requires:

- tests `local-model-concurrency-policy-unit`; security `syntax-check`,
  `secret-scan`; architecture `native-architecture-confirmed`; architectures
  `x86_64`, `arm64`; suites `device-b-local-model-concurrency-x86_64`,
  `device-b-local-model-concurrency-arm64-w832`.
- freshness 24 h (`maxEvidenceAgeMs 86400000`), max future skew 60 s;
  node runtime `v24.15.0`; candidate config/lockfile hashes read from the
  candidate commit.
- ownership: ownerId `device-b-w831`, taskId `DEVICE-B-LOCAL-MODEL-CONCURRENCY-POLICY`,
  branch `swarm/device-b-local-model-concurrency-policy`, allowed status `active`.
- review: one approval from required reviewer `w832-independent-verifier`
  with role `independent-verifier`, no self-approval.
- mergeAuthorization: actor `local-owner-w832`, role `local-owner`,
  no self-authorization.

`purity-static` is carried in both evidence records as a pass check but is
*not* required by the policy (`extraEvidenceChecksNotRequiredByPolicy`).

The review (`review-w832-independent-verifier-34c2503f`) and authorization
(`owner-auth-w832-device-b-local-model-concurrency-34c2503f`, issued at gate now
`03:00:00Z`, expires 12 h later at `15:00:00Z`) are **explicit synthetic local
records, not human or external review and not cryptographic signatures**.
`candidate.json` marks `humanReview: false`; `kind` values are
`local-independent-verification` and `synthetic-local-owner-authorization`.
The delegating Lead instructions provide this local owner authorization; no
external identity is implied.

## Gate digests and decision

`requirements.json` = `{ "now": "2026-12-26T03:00:00.000Z" }`;
`gate-decision.json` evaluated with that explicit now:

- `decision: "pass"`, `allowed: true`, `code: "local_ci_merge_gate/passed"`,
  `findingCodes: []`, `findings: []`.
- policyDigest `sha256:84e02177a7a672d8926d2db6db8b18944368c2f8580ce3def918591016728773`
- candidateDigest `sha256:0349f3aaf308397031f46c77385ce90a405d3aef2d28fc393b90d0b769276b4a`
- evidenceDigest `sha256:dfbcfea60a04dcb0f1b2cb4387b6d3ecd839470db3b63df70962ff14eb09fd1f`
- bindingDigest `sha256:eb68bc26d0445dfe867e3dbf32be5966d36df113139d8792b4fa188bc49f79f2`
- acceptedEvidenceIds: `ev-34c2503f-arm64-m5-controller`,
  `ev-34c2503f-x86_64-vanthor-intel-worker` (input order).

`gate-summary.json` records facts, policy scope and limitations;
`digests.json` binds the gate digests plus sha256 for every evidence file
(`finalizedAt` marks the final manifest; digests.json itself is excluded).
The evidence `repoId` is
`sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.

## Real-git integration proof and durable ref

`scripts/local/w832-device-b-concurrency-gate-integrate.mjs` cloned the local
object store with `git clone --shared` into `/tmp/w832-localci-replica`,
removed its clone-created origin remote (0 remotes), checked out the target
branch at base, then called the real-git integrator
`integrateLocalCICandidate` from
`apps/local-runtime/src/localCIMergeGateIntegrator.js` with the stored
candidate/evidence/policy/requirements and `now` above.

- Result: `status: "merged"`, `merged: true`, `updatedVia: "ff-merge"`;
  target `refs/heads/swarm/device-b-local-model-concurrency-policy` in the replica:
  before `e9bf83cc…` (tree `83abc8c3…`), after `34c2503f…` (tree `1733bc79…`),
  HEAD after `34c2503f…`;
  `treeMatchesCandidate: true`; `candidateTreeHash == mergedTreeHash ==
  1733bc79186c73af3cd2ad4e48f7f482e237290a`; `fastForward.isDescendant: true`,
  exactly 1 commit in range; replica worktree clean; no remotes.
- Integrator gate decision binding equals the stored gate decision
  (`bindingDigest eb68bc26…`).
- Durable shared local ref created create-only with expected-zero old value:
  `refs/heads/swarm/device-b-local-model-concurrency-gated` → `34c2503f…`, tree
  `1733bc79…`, parent `e9bf83cc…`. It was absent before and was created by
  this gate.
- Shared refs check (`refs-check.txt`): candidate branch stayed at
  `3ebe6e904d8cc663b0c014f289d20e82aa3c49cc`; verify ref is `34c2503f…`;
  worker HEAD remained `e9bf83cc…` on
  `swarm/device-b-local-model-concurrency-gate`; Lead worktree read-only observed at
  `e9bf83cc…` on `local-first/2026-12-24-steer`; main checkout observed at
  `746928e1…` on main (unchanged by w832).
- `integration-result.json` holds before/after, tree proof, durable-ref
  record and shared-ref snapshot. The label `workerHead` is this worker's
  worktree HEAD, not the Lead worktree.

### Negative controls (all rejected; see `negative-controls.json`)

| Control | Outcome | Key finding codes |
| --- | --- | --- |
| stale evidence (same sealed evidence at now + 25 h = `2026-12-27T04:00:00.000Z`) | reject | `authorization/expired`, `evidence/stale` |
| wrong-commit evidence (arm64 resealed against base commit/tree) | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, missing coverage codes |
| tampered evidence digest (arm64 commitSha edited without reseal) | reject | `evidence/digest_mismatch`, missing coverage codes |
| target moved TOCTOU (negative replica advances target between gate pass and final re-read; `beforeRefUpdate` hook) | rejected at `toctou` | `target/base_moved`; final target stays moved sha `8f8ebde2…`; `targetUnchangedByIntegrator: true` |

The TOCTOU control ran in `/tmp/w832-localci-negative-replica` only and never
advanced a shared ref.

## Known limits / honest scope

- **Not a full-suite claim.** Only the new `localModelConcurrencyPolicy.test.js`
  suite (69 tests) was run on each architecture plus syntax/purity/secret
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
  policy was created locally by w832 from the delegating Lead's instructions.
- Purity static is recorded in both evidence records but is optional (not a
  policy requirement). x86_64 purity came from w831's check field names; w832
  arm64 purity adds `exportsMemoryEstimate` and uses 15 stripped-comment
  patterns.
- w831's evidence remains the Device B source evidence for x86_64; w832 did
  not re-run Device B. w832 independently reproduced arm64 and ran the Lead's
  raw B secret scan through the gate policy. No x86_64 hardware identity is
  attested beyond the copied w831 raw files and the Lead scan raw.
- `arm64/run.log.txt` is the combined log file name (the repo ignores `*.log`);
  `runs.json.runLog` and the evidence `logDigest` name/sha match it.
- No product source/test files were edited by w832; all new files are under
  this evidence directory and `scripts/local/w832-*`.

## Commands (reproduction trail)

```sh
# in .worktrees/worker-832-device-b-concurrency-gate at base e9bf83cc
BUNDLE=reports/evidence/device-b-git-gate-2026-12-25-r238/x86_64/device-b-local-model-concurrency.bundle
git bundle verify "$BUNDLE"
git fetch "$BUNDLE" refs/heads/swarm/device-b-local-model-concurrency-policy:refs/w832-verify/device-b-local-model-concurrency
git worktree add --detach /tmp/w832-candidate-arm64 34c2503fdaa4b9f97e130dfb9a018ae4ae4d2d33
ln -s "$(cd ../lead-local-first/node_modules && pwd -P)" /tmp/w832-candidate-arm64/node_modules
node scripts/local/w832-device-b-concurrency-gate-capture-arm64.mjs --worktree=/tmp/w832-candidate-arm64
# copy w831 evidence into x86_64/raw/ + x86_64/raw/w832-b-secret-scan.txt + x86_64 bundle
node scripts/local/w832-device-b-concurrency-gate-evidence.mjs --now=2026-12-26T03:00:00.000Z
node scripts/local/w832-device-b-concurrency-gate-integrate.mjs
# write README.md, then finalize digests
node scripts/local/w832-device-b-concurrency-gate-finalize.mjs
git add reports/evidence/device-b-git-gate-2026-12-25-r238 scripts/local/w832-device-b-concurrency-gate-*.mjs
git commit -m 'docs(evidence): w832 Device B local-model concurrency policy gate, arm64 verification and local integration'
```

## Files

- `arm64/host-facts.json`, `arm64/runs.json`, `arm64/run.log.txt`,
  `arm64/raw/*` — independent w832 arm64 capture (raw stdout/stderr, purity).
- `x86_64/device-b-local-model-concurrency.bundle`, `x86_64/raw/*` — copied w831
  Device B evidence (incl. manifest, original stdout/stderr, diff) plus the
  Lead-run Device B secret-scan raw `w832-b-secret-scan.txt`.
- `policy.json`, `candidate.json`, `requirements.json` — gate inputs.
- `evidence-x86_64.json`, `evidence-arm64.json` — sealed evidence records.
- `evidence-validation.json`, `gate-decision.json`, `gate-summary.json`,
  `digests.json` — validation, decision, summary, final sha256 manifest.
- `integration-result.json`, `negative-controls.json`, `refs-check.txt`,
  `fetch.stdout.txt`, `capture.stdout.txt`, `evidence-builder.now.txt`,
  `evidence-builder.stdout.txt`, `integrate.stdout.txt` — integration proof,
  controls, shared-ref snapshot, console logs.
- `scripts/local/w832-device-b-concurrency-gate-capture-arm64.mjs`,
  `scripts/local/w832-device-b-concurrency-gate-evidence.mjs`,
  `scripts/local/w832-device-b-concurrency-gate-integrate.mjs`,
  `scripts/local/w832-device-b-concurrency-gate-finalize.mjs` — new w832 scripts
  in the same evidence commit (siblings of this directory).
