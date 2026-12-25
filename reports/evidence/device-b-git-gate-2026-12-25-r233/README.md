# w811 — Device B change-impact / conflict-prediction planner (81035bf0) Local CI gate evidence

**Status: GATE PASS (local only).** w811 independently reproduced the fourth
real Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-change-impact-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `81035bf0c7baee3bab464322489255ac1abb0bcc` |
| Candidate tree / parent | `d15cfe923c977c11f5cc7ccb39c422c2aad87b86` / `3b1a9711345012051f69f26cd3ddb6799babdef3` |
| Base tree | `2f204a56b81b3ce30f0141116a54c964bf275438` |
| Change | 2 new files only, +4056 lines: `packages/shall-product/src/changeImpactPlanner.js` (2902 lines) and `packages/shall-product/test/changeImpactPlanner.test.js` (1154 lines) |
| Candidate blobs sha256 | source `e64e7ec41e3a9f3240aeb9464c4bf58a629d4cfc286f445ca871051d1995fe78`; test `cbfe3650092e1d64adef54a8be032a39064ee185d55c2c7ac42f918b7da4bfd1` |
| Bundle | `x86_64/device-b-change-impact.bundle`, 36715 bytes, sha256 `179e392d14d048a961900ffbf09469b0d102ab791d9a38046b0c667670ccf0b8` |
| arm64 independent run (w811) | **50/50 pass**, 0 fail/skip/todo, `duration_ms 129.862542`, exit 0 |
| x86_64 Device B run (w810, exact assignment command) | **50/50 pass**, 0 fail/skip/todo, `duration_ms 157.337594`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 and x86_64 |
| Secret scan | arm64 3018 tracked text files / 0 findings; Lead-run Device B at exact candidate/tree 3018 / 0 (rc 0) |
| Purity static scan | arm64 0 forbidden code hits; Device B `forbidden_code_hits=NONE`, `purity_ok=true` |
| Gate decision | `pass`, allowed `true`, `findingCodes: []` |
| Gate digest binding | `bindingDigest sha256:c1896f9ee78be93c8d083e6217aa25849b3ef4a0e53e0306831bbb11b1cc5346` |
| Real-git replica integration | `merged` via `ff-merge`: `3b1a9711` -> `81035bf0`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-change-impact-gated` -> `81035bf0` (create-only, tree `d15cfe92…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-811-device-b-change-gate`, branch
  `swarm/device-b-change-impact-gate`, HEAD `3b1a9711345012051f69f26cd3ddb6799babdef3`.
- Existing branch `swarm/device-b-change-impact-planner` was already at the
  w810 evidence commit `7c30f10224cbc2c857523c4cff3eb5ce141329d0` and was not
  overwritten. The bundle was fetched, for verification only, into
  `refs/w811-verify/device-b-change-impact-planner` at `81035bf0…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w811-candidate-arm64` (created with `git worktree add --detach`), with
  the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network).
  Only untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `3b1a9711345012051f69f26cd3ddb6799babdef3`, branch
  `local-first/2026-12-24-steer` (unchanged). Worker HEAD/branch were also
  unchanged. The only shared-ref additions made by w811 are the `w811-verify`
  ref and `refs/heads/swarm/device-b-change-impact-gated`; the candidate
  branch stayed at `7c30f102…`.

## Candidate verification (local, object-level)

- `git bundle verify` -> okay; bundle contains
  `81035bf0… refs/heads/swarm/device-b-change-impact-planner` and requires
  `3b1a9711…`; bundle sha256 equals the w810 manifest value above.
- Fetched to `refs/w811-verify/device-b-change-impact-planner`; commit/tree/
  parent verified equal to the assigned values; `git rev-list --count
  base..candidate` = 1.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/changeImpactPlanner.js` and
  `A packages/shall-product/test/changeImpactPlanner.test.js`; numstat
  2902/0 and 1154/0; `git show candidate:<file>` sha256/line/byte counts equal
  the values above (123277 / 49991 bytes).

## Arm64 (w811) independent verification

Produced by `scripts/local/w811-device-b-change-gate-capture-arm64.mjs`
against `/tmp/w811-candidate-arm64`, with exact UTC start/end per command in
`arm64/runs.json` and raw stdout/stderr under `arm64/raw/`.

- Host: hostname `Shalls-MBP`, `uname -m arm64`, Node `v24.15.0`
  (`process.arch arm64`), macOS 27.0.1 build 26A434, git 2.54.0.
- Unit command: `node --test packages/shall-product/test/changeImpactPlanner.test.js`.
  Parsed raw output: `tests 50`, `suites 0`, `pass 50`, `fail 0`, `cancelled 0`,
  `skipped 0`, `todo 0`, `duration_ms 129.862542`; exit 0. Run window
  `2026-12-25T22:37:43.219Z` .. `22:37:43.401Z` (wall clock 181.545 ms).
- Syntax: `node --check` on source and test, both exit 0, no stdout/stderr
  (run ids `syntax-check-src`, `syntax-check-test`).
- Secret scan: `node scripts/secret-scan.mjs` exit 0, stdout
  `secret scan passed: 3018 tracked text files, 0 findings (current tree only)`;
  stderr empty; `22:37:43.486Z` .. `22:37:45.195Z`.
- Purity static check (comments stripped): 0 hits over the 11 patterns
  (import declaration, dynamic import, require(), Date.now, no-arg new Date(),
  Math.random, timer API, fetch(), process, child_process, node I/O builtin
  specifier); `sideEffects: false` literal, `export function planChangeImpact`
  and `export default planChangeImpact` all present.
  - Note: the first capture attempt stopped at this scanner because its broad
    `^\s*import\b` pattern matched the legitimate graph edge-type object
    property `  import: 'dependsOn',` (data, not module syntax). The pattern
    was tightened with a negative lookahead for `:` (real import statements
    never have a colon directly after the keyword) and the capture was rerun;
    the final run above is the recorded PASS. The candidate test suite's own
    `/^\s*import\s/m` assertion also matches nothing. No product code changed.
- Host facts: `arm64/host-facts.json`, with the candidate SHA/tree/parent and
  the `lead-local-first` node_modules source recorded.

## Device B (`x86_64`) evidence

Copied unchanged from w810's committed evidence directory
(`reports/evidence/device-b-dev-r233-change-impact/`) into
`x86_64/raw/`, plus the bundle in `x86_64/device-b-change-impact.bundle` and
the Lead-run B secret scan as `x86_64/raw/w811-b-secret-scan.txt`. The w810
manifest matches every file it lists among the copied files (sha256/size).

- Host: ssh alias `vanthor-intel-worker`, host `Mohameds-MBP`, Darwin x86_64
  (25.5.0), `/usr/local/bin/node v24.15.0`, git 2.50.1.
- Unit command (post-commit, exact assignment command):
  `/usr/local/bin/node --test packages/shall-product/test/changeImpactPlanner.test.js`;
  raw stdout `x86_64/raw/exact-command-stdout.txt`, sha256
  `89fa50590e427653c3a7e28eaad16fe735fbeb0af5d5c8d753a02fa9cd5ed76a`:
  `tests 50`, `suites 0`, `pass 50`, `fail 0`, `cancelled 0`, `skipped 0`,
  `todo 0`, `duration_ms 157.337594`; exit 0 (from `evidence.json`
  `tests.exactCommandRun`). w810 also records a spec-reporter run at
  `duration_ms 166.948239` in `test-stdout.txt`; the gate uses the exact
  command run above only.
- Syntax: `x86_64/raw/node-check.txt` has `NODE_CHECK_SRC_OK` and
  `NODE_CHECK_TEST_OK` (both exit 0), Node v24.15.0 and the candidate SHA.
- Purity: `x86_64/raw/purity-check.txt`: `forbidden_code_hits=NONE`,
  `imports_found=0`, `sideEffects_false_literal=present`, `plan_export=present`,
  `default_export=present`, `purity_ok=true` (comments excluded, bytes 123277,
  lines 2902).
- Lead-run Device B secret scan at the exact candidate/tree
  (`x86_64/raw/w811-b-secret-scan.txt`, sha256
  `1e4d886f21b6ae0d4c9756e77b72700342c00e2ad4d34016c3bf9c7058ff8aa3`):
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`,
  `COMMIT=81035bf0… TREE=d15cfe92…`,
  `START_UTC=2026-12-25T22:36:02Z`, `END_UTC=2026-12-25T22:36:04Z`,
  `secret scan passed: 3018 tracked text files, 0 findings (current tree only)`,
  `SECRET_SCAN_RC=0`.

### x86_64 timestamp basis (honest limitation)

Device B's captured output has no per-command wall-clock start/end. As in the
prior w807 pattern, the evidence `startedAt`/`endedAt` are a documented
bracket built from actual recorded anchors, not exact per-command timestamps:

- `startedAt = 2026-12-25T22:34:13.000Z` = Device B commit time parsed from
  `x86_64/raw/device-b-commit.txt` (`CommitDate: Sat Dec 26 02:34:13 2026
  +0400`), which equals `evidence.json` `commit.commitDate`
  (`2026-12-26T02:34:13+04:00`). The unit and syntax runs happened before the
  commit.
- `endedAt = 2026-12-25T22:36:04Z` = `END_UTC` of the Lead-run Device B
  secret-scan raw output (the last x86 check; its `START_UTC` is
  `22:36:02Z`).
- Gate `now = 2026-12-25T22:38:41.000Z` (both evidence records are inside the
  24 h freshness window: x86 bracket age ~157 s; arm64 age ~55.8 s).
- The x86 Node-reported test `duration_ms` is exact (157.337594).

## Evidence records and required coverage

Two `shall.localCI.evidence.v1` records were built by
`scripts/local/w811-device-b-change-gate-evidence.mjs` (all counts re-parsed
from raw output and asserted), both validated (`evidence-validation.json`,
both `valid: true`):

| Field | x86_64 (Device B) | arm64 (w811 / m5-controller) |
| --- | --- | --- |
| evidenceId | `ev-81035bf0-x86_64-vanthor-intel-worker` | `ev-81035bf0-arm64-m5-controller` |
| architecture | `x86_64` | `arm64` |
| suiteId | `device-b-change-impact-planner-x86_64` | `device-b-change-impact-planner-arm64-w811` |
| os | `macOS (Darwin x86_64; host Mohameds-MBP)` | `macOS 27.0.1` |
| runtime | node `v24.15.0` | node `v24.15.0` |
| startedAt / endedAt | 22:34:13.000Z / 22:36:04Z | 22:37:43.219Z / 22:37:45.205Z |
| evidence digest | `sha256:462e4124eb0a0b61ac5c14153a455d926f1c2a93da217b38bea7b11c8ebcf0c6` | `sha256:12ff24619381c28c8d824cbd5f731683844baba7daf6ac5fb223deb15b943a93` |
| logDigest | `sha256:89fa50590e42…` (exact-command test stdout) | `sha256:1e4ea260d8a0…` (arm64 run.log) |
| artifactHashes | 13 files under `x86_64/` | 12 files under `arm64/` |

Both records carry pass checks for:
`change-impact-planner-unit` (test), `syntax-check` (security),
`secret-scan` (security), `purity-static` (security; optional extra) and
`native-architecture-confirmed` (architecture). `coverage` in
`gate-decision.json` shows all required tests/security/architecture checks
true on both architectures, one accepted evidence record each.

## Locally-owned policy and synthetic local review/authorization

`policy.json` (`w811-device-b-change-impact-planner-local-gate-2026-12-25`,
version 1, `shall.localCI.mergePolicy.v1`) requires:

- tests `change-impact-planner-unit`; security `syntax-check`, `secret-scan`;
  architecture `native-architecture-confirmed`; architectures `x86_64`,
  `arm64`; suites `device-b-change-impact-planner-x86_64`,
  `device-b-change-impact-planner-arm64-w811`.
- freshness 24 h (`maxEvidenceAgeMs 86400000`), max future skew 60 s;
  node runtime `v24.15.0`; candidate config/lockfile hashes read from the
  candidate commit.
- ownership: ownerId `device-b-w810`, taskId
  `DEVICE-B-CHANGE-IMPACT-PLANNER`, branch
  `swarm/device-b-change-impact-planner`, allowed status `active`.
- review: one approval from required reviewer `w811-independent-verifier`
  with role `independent-verifier`, no self-approval.
- mergeAuthorization: actor `local-owner-w811`, role `local-owner`,
  no self-authorization.

The review (`review-w811-independent-verifier-81035bf0`) and authorization
(`owner-auth-w811-device-b-change-impact-planner-81035bf0`, issued at gate
now, expires 12 h later) are **explicit synthetic local records**, not human
or external review and not cryptographic signatures. `candidate.json` marks
`humanReview: false`; `kind` values are
`local-independent-verification` and
`synthetic-local-owner-authorization`. The delegating Lead instructions
provide this local owner authorization; no external identity is implied.

## Gate digests and decision

`requirements.json` = `{ "now": "2026-12-25T22:38:41.000Z" }`;
`gate-decision.json` evaluated with that explicit now:

- `decision: "pass"`, `allowed: true`, `code: "local_ci_merge_gate/passed"`,
  `findingCodes: []`, `findings: []`.
- `policyDigest sha256:be737a10fe86c713204d39252144052ad23e3ea724aa90fcee0af1b065269c02`
- `candidateDigest sha256:081fa3d04585e0bd3914eaf15a07cda120d19355e968cd42306ce2cffc4b353d`
- `evidenceDigest sha256:90b1cd435d9fd6540c1237605e61a79b0106de844124e59865cfb99c35f9f5c2`
- `bindingDigest sha256:c1896f9ee78be93c8d083e6217aa25849b3ef4a0e53e0306831bbb11b1cc5346`
- acceptedEvidenceIds: `ev-81035bf0-arm64-m5-controller`,
  `ev-81035bf0-x86_64-vanthor-intel-worker` (input order; they appear in the
  same sorted order in the decision).

`gate-summary.json` records facts, policy scope and limitations;
`digests.json` binds the gate digests plus sha256 for every evidence file
(`finalizedAt` marks the final manifest; digests.json itself is excluded).

## Real-git integration proof and durable ref

`scripts/local/w811-device-b-change-gate-integrate.mjs` cloned the local
object store with `git clone --shared` into `/tmp/w811-localci-replica`,
removed its clone-created origin remote (0 remotes), checked out the target
branch at base, then called the real-git integrator
`integrateLocalCICandidate` from
`apps/local-runtime/src/localCIMergeGateIntegrator.js` with the stored
candidate/evidence/policy/requirements and `now` above.

- Result: `status: "merged"`, `merged: true`, `updatedVia: "ff-merge"`;
  target `refs/heads/swarm/device-b-change-impact-planner` in the replica:
  before `3b1a9711…` (tree `2f204a56…`), after `81035bf0…` (tree
  `d15cfe92…`), HEAD after `81035bf0…`;
  `treeMatchesCandidate: true`, `candidateTreeHash == mergedTreeHash ==
  d15cfe923c977c11f5cc7ccb39c422c2aad87b86`; `fastForward.isDescendant: true`,
  exactly 1 commit in range; replica worktree clean; no remotes.
- Integrator gate decision binding equals the stored gate decision
  (`bindingDigest c1896f9e…`).
- Durable shared local ref created create-only with expected-zero old value:
  `refs/heads/swarm/device-b-change-impact-gated` ->`81035bf0…`, tree
  `d15cfe92…`, parent `3b1a9711…`. It was absent before and was created by
  this gate.
- Shared refs check (`refs-check.txt`): candidate branch stayed at
  `7c30f10224cbc2c857523c4cff3eb5ce141329d0`; verify ref is `81035bf0…`;
  worker HEAD remained `3b1a9711…` on `swarm/device-b-change-impact-gate`.
  Lead worktree read-only observed at `3b1a9711…` on
  `local-first/2026-12-24-steer`.
- `integration-result.json` holds before/after, tree proof, durable-ref
  record and shared-ref snapshot. The label `workerHead` is this worker's
  worktree HEAD, not the Lead worktree.

### Negative controls (all rejected; see `negative-controls.json`)

| Control | Outcome | Key finding codes |
| --- | --- | --- |
| stale evidence (same sealed evidence at now + 25 h) | reject | `evidence/stale`, `authorization/expired` |
| wrong-commit evidence (arm64 resealed against base commit/tree) | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, missing coverage codes |
| tampered evidence digest (arm64 commitSha edited without reseal) | reject | `evidence/digest_mismatch`, missing coverage codes |
| target moved TOCTOU (negative replica advances target between gate pass and final re-read; `beforeRefUpdate` hook) | rejected at `toctou` | `target/base_moved`; final target stays the moved sha `519a3af2…`; `targetUnchangedByIntegrator: true` |

The TOCTOU control ran in `/tmp/w811-localci-negative-replica` only and never
advanced a shared ref.

## Known limits / honest scope

- **Not a full-suite claim.** Only the new `changeImpactPlanner.test.js`
  suite (50 tests) was run on each architecture plus syntax/purity/secret
  scans. No full L4, no package-wide suite, no line-pin/static corpus tests,
  no runtime/API wiring tests were run (the module is a new pure standalone
  library, not imported by runtime code; candidate adds two new files only).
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
  policy was created locally by w811 from the delegating Lead's instructions.
- No product source/test files were edited by w811; all new files are under
  this evidence directory and `scripts/local/w811-*`.

## Commands (reproduction trail)

```sh
# in .worktrees/worker-811-device-b-change-gate at base 3b1a9711
BUNDLE=../worker-810-device-b-change-impact/reports/evidence/device-b-dev-r233-change-impact/device-b-change-impact.bundle
git bundle verify "$BUNDLE"
git fetch "$BUNDLE" refs/heads/swarm/device-b-change-impact-planner:refs/w811-verify/device-b-change-impact-planner
git worktree add --detach /tmp/w811-candidate-arm64 81035bf0c7baee3bab464322489255ac1abb0bcc
ln -s "$PWD/../lead-local-first/node_modules" /tmp/w811-candidate-arm64/node_modules
node scripts/local/w811-device-b-change-gate-capture-arm64.mjs --worktree=/tmp/w811-candidate-arm64
node scripts/local/w811-device-b-change-gate-evidence.mjs --now=2026-12-25T22:38:41.000Z
node scripts/local/w811-device-b-change-gate-integrate.mjs
node scripts/local/w811-device-b-change-gate-finalize.mjs
```

## Files

- `arm64/host-facts.json`, `arm64/runs.json`, `arm64/run.log`,
  `arm64/raw/*` — independent w811 arm64 capture (raw stdout/stderr, purity).
- `x86_64/device-b-change-impact.bundle`, `x86_64/raw/*` — copied w810 Device B
  evidence plus Lead-run Device B secret-scan raw file.
- `policy.json`, `candidate.json`, `requirements.json` — gate inputs.
- `evidence-x86_64.json`, `evidence-arm64.json` — sealed evidence records.
- `evidence-validation.json`, `gate-decision.json`, `gate-summary.json`,
  `digests.json` — validation, decision, summary, final sha256 manifest.
- `integration-result.json`, `negative-controls.json`, `refs-check.txt`,
  `fetch.stdout.txt`, `capture.stdout.txt`, `evidence-builder.now.txt`,
  `evidence-builder.stdout.txt`, `integrate.stdout.txt` — integration proof,
  controls, shared-ref snapshot, console logs.
- `scripts/local/w811-device-b-change-gate-capture-arm64.mjs`,
  `scripts/local/w811-device-b-change-gate-evidence.mjs`,
  `scripts/local/w811-device-b-change-gate-integrate.mjs`,
  `scripts/local/w811-device-b-change-gate-finalize.mjs` — new w811 scripts in
  the same evidence commit (siblings of this directory).
