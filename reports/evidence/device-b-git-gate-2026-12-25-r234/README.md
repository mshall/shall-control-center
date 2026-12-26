# w816 — Device B ci-cache-policy gate-fixed candidate (b294191a) Local CI gate evidence

**Status: GATE PASS (local only).** w816 independently reproduced the fifth
real Device B commit on arm64, built commit-bound Local CI evidence for both
architectures, evaluated the locally-owned `shall.localCI.mergePolicy.v1`
policy (decision `pass`), integrated the candidate in a throwaway real-git
replica via `ff-merge` with an exact tree match, and created the shared local
ref `refs/heads/swarm/device-b-ci-cache-policy-gated` at the candidate.

**No push, no PR, no `gh`, no origin fetch, no network, no Kiorly, no
credentials.** Only local objects/refs in this repository, a throwaway `/tmp`
candidate worktree and this worker's new evidence/scripts were used. No
product file and no Lead worktree was edited. No full L4 suite was run.

## Result at a glance

| Item | Result |
| --- | --- |
| Candidate commit | `b294191a4555944f57e6d35d3b4af67ae066b571` |
| Candidate tree / parent | `023d434538984d0fcecf00c1648586c6d509f1d0` / `788633a252c7267647997dde94e6c408f84180e1` |
| Grandparent / base | `45f42ad8ba80e03b0d4d9aa3fa47806c3870e4d9` (tree `8956a17913f68f66045ae4f27c773a64f442fb5c`) |
| Chain | `45f42ad8` → `788633a2` (first candidate, superseded) → `b294191a` (gate-fixed candidate); 2 commits |
| Cumulative diff vs base | exactly 2 new files, +2494 lines: `packages/shall-product/src/ciCachePolicy.js` (1319 lines, 49157 bytes) and `packages/shall-product/test/ciCachePolicy.test.js` (1175 lines, 53471 bytes) |
| Candidate blobs sha256 | source `bbde58e7473f89b05f52dd391240e30b117b43818aac5a5033e159350de37a91` (git blob `5cbfccfd…`); test `25358ce02d685b1023b5ea80fd9096dc60a7ad30ffd19d76b8742bf5d4d62a87` (git blob `0f923565…`) |
| Gate-fix delta | `788633a2..b294191a`: 1 file, +1/−1 — test line 723 RSA fixture literal → scanner-allowlisted synthetic OPENSSH fixture; assertions unchanged; source byte-identical |
| Bundle | `x86_64/device-b-ci-cache-policy.bundle`, 25026 bytes, sha256 `32ba746fe4ebfa2235bde04493b50fda996f81b65211df60a0ff62a20db4e98c` (contains both commits) |
| arm64 independent run (w816) | **106/106 pass**, fail/skip/todo 0, `duration_ms 65.115917`, exit 0 |
| x86_64 Device B run (w814, gate-fixed commit) | **106/106 pass**, fail/skip/todo 0, `duration_ms 180.652362`, exit 0 |
| Syntax | `node --check` both new files exit 0 on arm64 (w816) and x86_64 (w814) |
| Secret scan | arm64 w816 3081 tracked text files / 0 findings, exit 0; Lead-run Device B x86_64 at exact candidate/tree 3081 / 0, rc 0 (`w816-b-secret-scan.txt` sha256 `a9c8f5b4…`) |
| Purity static scan | arm64 w816 0 forbidden code hits; Device B w814 `forbidden_code_hits=NONE`, `purity_ok=true` |
| Gate decision | `pass`, allowed `true`, `findingCodes: []`, required coverage true on both architectures |
| Gate binding digest | `sha256:c3654dfd1050cecc004ebc83e3ac10af863055f1571997980b41389d259bd779` |
| Real-git replica integration | `merged` via `ff-merge`: `45f42ad8` → `b294191a`; tree matches candidate; worktree clean |
| Durable shared ref | `refs/heads/swarm/device-b-ci-cache-policy-gated` → `b294191a` (created create-only, tree `023d4345…`) |
| Negative controls | 4/4 rejected: stale, wrong-commit, tampered digest, target-moved TOCTOU |

## Worktree identity / scope

- Worker worktree: `.worktrees/worker-816-device-b-cache-gate`, branch
  `swarm/device-b-ci-cache-policy-gate`, initial/final pre-evidence-commit HEAD
  `45f42ad8ba80e03b0d4d9aa3fa47806c3870e4d9`.
- The existing branch `swarm/device-b-ci-cache-policy` was at the w814
  evidence commit `fb87e4a3a61b169627b955ee7709c4b065827ebf` before and after
  this gate and was not overwritten. The bundle was fetched, for verification
  only, into `refs/w816-verify/device-b-ci-cache-policy` at `b294191a…`.
- The candidate was checked out in a throwaway detached worktree
  `/tmp/w816-candidate-arm64` (created with `git worktree add --detach`),
  with the ignored `node_modules` symlinked from the Lead's
  `.worktrees/lead-local-first/node_modules` (no install, no network).
  Only untracked entry there was `?? node_modules`.
- Lead worktree was read-only observed after the gate: HEAD
  `45f42ad8ba80e03b0d4d9aa3fa47806c3870e4d9`, branch
  `local-first/2026-12-24-steer` (unchanged). Worker HEAD/branch were also
  unchanged by the gate. The only shared-ref additions made by w816 are the
  `w816-verify` ref and `refs/heads/swarm/device-b-ci-cache-policy-gated`;
  the candidate branch stayed at `fb87e4a3…`.

## Candidate verification (local, object-level)

- `git bundle verify` → okay; bundle contains `b294191a… HEAD` and requires
  `45f42ad8…`; sha256 equals the w814 manifest value above. `git bundle
  list-heads` shows `b294191a4555944f57e6d35d3b4af67ae066b571 HEAD`.
- Fetched to `refs/w816-verify/device-b-ci-cache-policy`; commit/tree/parent/
  grandparent verified equal to the assigned values; `git rev-list --count
  base..candidate` = 2; parent is `788633a2…`; grandparent is `45f42ad8…`.
- `git diff --name-status base candidate` = exactly
  `A packages/shall-product/src/ciCachePolicy.js` and
  `A packages/shall-product/test/ciCachePolicy.test.js`; numstat 1319/0 and
  1175/0; `git show candidate:<file>` sha256/line/byte counts equal the values
  above.
- Follow-up diff `788633a2..b294191a` = 1 file changed, 1 insertion, 1 deletion:
  only test line 723 changed from a synthetic `-----BEGIN RSA PRIVATE KEY-----`
  literal to a scanner-allowlisted synthetic `-----BEGIN OPENSSH PRIVATE KEY-----\nabc`
  fixture; the test still asserts `status: 'rejected'`, `reason:
  'secret_material'` and the job remains unkeyed. No scanner rule/allowlist or
  module detection was changed; module source is byte-identical to first
  candidate `788633a2` (tree `8ae9313c04ba4ff5b33e51ea394c29fd62aee8c1`).

## Arm64 (w816) independent verification

Produced by `scripts/local/w816-device-b-cache-gate-capture-arm64.mjs`
against `/tmp/w816-candidate-arm64`, with exact UTC start/end per command in
`arm64/runs.json` and raw stdout/stderr under `arm64/raw/`.

- Host: hostname `Shalls-MBP`, `uname -m arm64`, Node `v24.15.0`
  (`process.arch arm64`), macOS 27.0.1 build 26A434, git 2.54.0.
- Unit command: `node --test packages/shall-product/test/ciCachePolicy.test.js`.
  Parsed raw output: `tests 106`, `suites 0`, `pass 106`, `fail 0`,
  `cancelled 0`, `skipped 0`, `todo 0`, `duration_ms 65.115917`; exit 0.
  Run window `2026-12-26T00:18:14.445Z` .. `00:18:14.540Z` (elapsed 95.453 ms;
  Node-reported `duration_ms` 65.115917).
- Syntax: `node --check` on source and test, both exit 0, no stdout/stderr
  (00:18:14.541Z .. 00:18:14.584Z).
- Secret scan: `node scripts/secret-scan.mjs` exit 0, stdout
  `secret scan passed: 3081 tracked text files, 0 findings (current tree only)`;
  stderr empty; `00:18:14.584Z` .. `00:18:15.206Z`.
- Purity static check (comments stripped): 0 hits over the 11 patterns
  (static import, dynamic import, require(), Math.random, Date.now, zero-arg
  new Date(), timers, network APIs, process, node builtin import, node I/O
  builtin specifier). `sideEffects: false` literal, `export function
  planCICache`, `export function deriveCICacheKey` and `export default
  planCICache` present. See `arm64/raw/purity-check.txt`.
- Host facts: `arm64/host-facts.json`; candidate worktree HEAD/tree/parent/
  grandparent verified in the capture script.

## Device B (`x86_64`) evidence

Copied unchanged from w814's committed evidence directory
(`reports/evidence/device-b-dev-r234-ci-cache-policy/`) into `x86_64/raw/`
(19 files incl. its `manifest.json`), plus the bundle in
`x86_64/device-b-ci-cache-policy.bundle` and the Lead-run B secret scan as
`x86_64/raw/w816-b-secret-scan.txt`. The w814 manifest's 18 files match every
sha256/size it lists; the manifest itself also verifies against its recorded
bytes/sha (`3687767f…`).

- Host: ssh alias `vanthor-intel-worker`, host `Mohameds-MBP`, Darwin x86_64
  (25.5.0), `/usr/local/bin/node v24.15.0`, git 2.50.1.
- Unit command (post-commit, exact assignment command):
  `/usr/local/bin/node --test packages/shall-product/test/ciCachePolicy.test.js`;
  raw stdout `x86_64/raw/exact-command-stdout.txt`, sha256
  `4ac747f80a02575bcb93a98c6f25c69eae2fe389e3a8fddc758da3bf774f1e9f` and
  7976 bytes: `tests 106`, `suites 0`, `pass 106`, `fail 0`, `cancelled 0`,
  `skipped 0`, `todo 0`, `duration_ms 180.652362`; exit 0; stderr empty
  (`e3b0c442…`). This is the exact command run; w814 also records a spec
  reporter run at `duration_ms 183.019156` in `test-stdout.txt`.
- Syntax: `x86_64/raw/node-check.txt` has `NODE_CHECK_SRC_OK` and
  `NODE_CHECK_TEST_OK` (both exit 0), Node v24.15.0 and the candidate SHA
  `b294191a…`, `STATUS_LINES=0`.
- Purity: `x86_64/raw/purity-check.txt`: `forbidden_code_hits=NONE`,
  `imports_found=0`, `sideEffects_false_literal=present`,
  `planCICache_export=present`, `default_export=present`, `purity_ok=true`
  (comments excluded, bytes 49157, lines 1319, sha256 `bbde58e7…`).
- Lead-run Device B secret scan at the exact candidate/tree
  (`x86_64/raw/w816-b-secret-scan.txt`, 291 bytes, sha256
  `a9c8f5b41ca67bd6cbd9dce1756f11604cc645527e3c6173dd936cf7e86a549b`):
  `HOST=Mohameds-MBP ARCH=x86_64 NODE=v24.15.0`,
  `COMMIT=b294191a… TREE=023d4345…`,
  `START_UTC=2026-12-26T00:16:00Z`, `END_UTC=2026-12-26T00:16:01Z`,
  `secret scan passed: 3081 tracked text files, 0 findings (current tree only)`,
  `SECRET_SCAN_RC=0`. This is the authoritative gate-fix rerun by the Lead;
  the earlier blocked scan finding is documented in `gate-fix.txt` and
  `evidence.json`.

### x86_64 timestamp basis (honest limitation)

Device B's captured output has no per-command wall-clock start/end. As in the
prior w811/w810 pattern, the evidence `startedAt`/`endedAt` are a documented
bracket built from actual recorded anchors, not exact per-command timestamps:

- `startedAt = 2026-12-26T00:14:26.000Z` = Device B commit time parsed from
  `x86_64/raw/device-b-commit.txt` (`commitDate 2026-12-26T04:14:26+04:00`),
  which equals `evidence.json` `commit.commitDate` and the captured
  authorDate. The unit and syntax runs happened before the commit.
- `endedAt = 2026-12-26T00:16:01Z` = `END_UTC` of the Lead-run Device B
  secret-scan raw output (the last x86 check; its `START_UTC` is
  `00:16:00Z`).
- Gate `now = 2026-12-26T00:19:12.000Z` (both evidence records are inside the
  24 h freshness window: x86 bracket age 191 s; arm64 age ~56.8 s).
- The x86 Node-reported test `duration_ms` is exact (180.652362).

## Evidence records and required coverage

Two `shall.localCI.evidence.v1` records were built by
`scripts/local/w816-device-b-cache-gate-evidence.mjs` (all counts re-parsed
from raw output and asserted), both validated (`evidence-validation.json`,
both `valid: true`, code `evidence/valid`):

| Field | x86_64 (Device B) | arm64 (w816 / m5-controller) |
| --- | --- | --- |
| evidenceId | `ev-b294191a-x86_64-vanthor-intel-worker` | `ev-b294191a-arm64-m5-controller` |
| architecture | `x86_64` | `arm64` |
| suiteId | `device-b-ci-cache-policy-x86_64` | `device-b-ci-cache-policy-arm64-w816` |
| os | `macOS (Darwin x86_64; host Mohameds-MBP)` | `macOS 27.0.1` |
| runtime | node `v24.15.0` | node `v24.15.0` |
| startedAt / endedAt | `00:14:26.000Z` / `00:16:01Z` | `00:18:14.445Z` / `00:18:15.208Z` |
| evidence digest | `sha256:38b2ae454e88b9f632a59500c4d4b04f2f387b63a84652ef7eeb4716fe909d71` | `sha256:4a74a4414e50902ed5207fd7867d5b2327afc0f152bf198f99d8d8ca537ab6eb` |
| logDigest | `sha256:4ac747f80a02…` (exact-command test stdout) | `sha256:1fae5fbef4fd…` (arm64 run.log) |
| artifactHashes | all files under `x86_64/` | all files under `arm64/` |

Both records carry pass checks for:
`ci-cache-policy-unit` (test), `syntax-check` (security), `secret-scan`
(security), `purity-static` (security; optional extra) and
`native-architecture-confirmed` (architecture). `coverage` in
`gate-decision.json` shows all required tests/security/architecture checks
true on both architectures, one accepted evidence record each.

## Locally-owned policy and synthetic local review/authorization

`policy.json` (`w816-device-b-ci-cache-policy-local-gate-2026-12-26`,
version 1, `shall.localCI.mergePolicy.v1`) requires:

- tests `ci-cache-policy-unit`; security `syntax-check`, `secret-scan`;
  architecture `native-architecture-confirmed`; architectures `x86_64`,
  `arm64`; suites `device-b-ci-cache-policy-x86_64`,
  `device-b-ci-cache-policy-arm64-w816`.
- freshness 24 h (`maxEvidenceAgeMs 86400000`), max future skew 60 s;
  node runtime `v24.15.0`; candidate config/lockfile hashes read from the
  candidate commit.
- ownership: ownerId `device-b-w814`, taskId `DEVICE-B-CI-CACHE-POLICY`,
  branch `swarm/device-b-ci-cache-policy`, allowed status `active`.
- review: one approval from required reviewer `w816-independent-verifier`
  with role `independent-verifier`, no self-approval.
- mergeAuthorization: actor `local-owner-w816`, role `local-owner`,
  no self-authorization.

The review (`review-w816-independent-verifier-b294191a`) and authorization
(`owner-auth-w816-device-b-ci-cache-policy-b294191a`, issued at gate now
`00:19:12Z`, expires 12 h later at `12:19:12Z`) are **explicit synthetic local
records, not human or external review and not cryptographic signatures**.
`candidate.json` marks `humanReview: false`; `kind` values are
`local-independent-verification` and
`synthetic-local-owner-authorization`. The delegating Lead instructions
provide this local owner authorization; no external identity is implied.

## Gate digests and decision

`requirements.json` = `{ "now": "2026-12-26T00:19:12.000Z" }`;
`gate-decision.json` evaluated with that explicit now:

- `decision: "pass"`, `allowed: true`, `code: "local_ci_merge_gate/passed"`,
  `findingCodes: []`, `findings: []`.
- `policyDigest sha256:7fc341f7f9cc6dd02aa437ff248c38a2d96e03e084da9fa56f4ef4f24ce44b77`
- `candidateDigest sha256:826683f74ba45b7a1afc1cc6cec04354a57aef04fd0f50c62c48f4d9cab26b56`
- `evidenceDigest sha256:f4876362c18730bbdaa85aa324be71b75197a36454ad9188a37b9e4240a919bc`
- `bindingDigest sha256:c3654dfd1050cecc004ebc83e3ac10af863055f1571997980b41389d259bd779`
- acceptedEvidenceIds: `ev-b294191a-arm64-m5-controller`,
  `ev-b294191a-x86_64-vanthor-intel-worker` (input order; sorted same in
  the decision).

`gate-summary.json` records facts, policy scope and limitations;
`digests.json` binds the gate digests plus sha256 for every evidence file
(`finalizedAt` marks the final manifest; digests.json itself is excluded).
The evidence `repoId` is
`sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.

## Real-git integration proof and durable ref

`scripts/local/w816-device-b-cache-gate-integrate.mjs` cloned the local
object store with `git clone --shared` into `/tmp/w816-localci-replica`,
removed its clone-created origin remote (0 remotes), checked out the target
branch at base, then called the real-git integrator
`integrateLocalCICandidate` from
`apps/local-runtime/src/localCIMergeGateIntegrator.js` with the stored
candidate/evidence/policy/requirements and `now` above.

- Result: `status: "merged"`, `merged: true`, `updatedVia: "ff-merge"`;
  target `refs/heads/swarm/device-b-ci-cache-policy` in the replica:
  before `45f42ad8…` (tree `8956a179…`), after `b294191a…` (tree
  `023d4345…`), HEAD after `b294191a…`;
  `treeMatchesCandidate: true`; `candidateTreeHash == mergedTreeHash ==
  023d434538984d0fcecf00c1648586c6d509f1d0`; `fastForward.isDescendant: true`,
  exactly 2 commits in range (`788633a2` then `b294191a`); replica worktree
  clean; no remotes.
- Integrator gate decision binding equals the stored gate decision
  (`bindingDigest c3654dfd…`).
- Durable shared local ref created create-only with expected-zero old value:
  `refs/heads/swarm/device-b-ci-cache-policy-gated` → `b294191a…`, tree
  `023d4345…`, parent `788633a2…`, grandparent `45f42ad8…`. It was absent
  before and was created by this gate.
- Shared refs check (`refs-check.txt`): candidate branch stayed at
  `fb87e4a3a61b169627b955ee7709c4b065827ebf`; verify ref is `b294191a…`;
  worker HEAD remained `45f42ad8…` on
  `swarm/device-b-ci-cache-policy-gate`; Lead worktree read-only observed at
  `45f42ad8…` on `local-first/2026-12-24-steer`.
- `integration-result.json` holds before/after, tree proof, durable-ref
  record and shared-ref snapshot. The label `workerHead` is this worker's
  worktree HEAD, not the Lead worktree.

### Negative controls (all rejected; see `negative-controls.json`)

| Control | Outcome | Key finding codes |
| --- | --- | --- |
| stale evidence (same sealed evidence at now + 25 h, `2026-12-27T01:19:12Z`) | reject | `authorization/expired`, `evidence/stale` |
| wrong-commit evidence (arm64 resealed against base commit/tree) | reject | `evidence/commit_mismatch`, `evidence/tree_mismatch`, missing coverage codes |
| tampered evidence digest (arm64 commitSha edited without reseal) | reject | `evidence/digest_mismatch`, missing coverage codes |
| target moved TOCTOU (negative replica advances target between gate pass and final re-read; `beforeRefUpdate` hook) | rejected at `toctou` | `target/base_moved`; final target stays moved sha `e261137fdd4e17bfba4eafcfd2f0508d03a3c542`; `targetUnchangedByIntegrator: true` |

The TOCTOU control ran in `/tmp/w816-localci-negative-replica` only and never
advanced a shared ref.

## Known limits / honest scope

- **Not a full-suite claim.** Only the new `ciCachePolicy.test.js` suite (106
  tests) was run on each architecture plus syntax/purity/secret scans. No
  full L4, no package-wide suite, no line-pin/static corpus tests, no
  runtime/API wiring tests were run (the module is a new pure standalone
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
  policy was created locally by w816 from the delegating Lead's instructions.
- The candidate is the gate-fixed follow-up of rejected first candidate
  `788633a2` (RSA fixture literal caused Lead secret-scan finding at test
  line 723). The fix changed only that fixture literal in the test to an
  allowlisted synthetic OPENSSH fixture; no scanner rule/allowlist or module
  detection was changed. The first candidate remains in history as the parent,
  and the final candidate inherits its source byte-for-byte.
- No product source/test files were edited by w816; all new files are under
  this evidence directory and `scripts/local/w816-*`.

## Commands (reproduction trail)

```sh
# in .worktrees/worker-816-device-b-cache-gate at base 45f42ad8
BUNDLE=../worker-814-device-b-cache-policy/reports/evidence/device-b-dev-r234-ci-cache-policy/device-b-ci-cache-policy.bundle
git bundle verify "$BUNDLE"
git fetch "$BUNDLE" HEAD:refs/w816-verify/device-b-ci-cache-policy
git worktree add --detach /tmp/w816-candidate-arm64 b294191a4555944f57e6d35d3b4af67ae066b571
ln -s "$PWD/../lead-local-first/node_modules" /tmp/w816-candidate-arm64/node_modules
node scripts/local/w816-device-b-cache-gate-capture-arm64.mjs --worktree=/tmp/w816-candidate-arm64
node scripts/local/w816-device-b-cache-gate-evidence.mjs --now=2026-12-26T00:19:12.000Z
node scripts/local/w816-device-b-cache-gate-integrate.mjs
node scripts/local/w816-device-b-cache-gate-finalize.mjs
```

## Files

- `arm64/host-facts.json`, `arm64/runs.json`, `arm64/run.log`,
  `arm64/raw/*` — independent w816 arm64 capture (raw stdout/stderr, purity).
- `x86_64/device-b-ci-cache-policy.bundle`, `x86_64/raw/*` — copied w814
  Device B evidence (incl. manifest, original stdout/stderr, diff) plus the
  Lead-run Device B secret-scan raw `w816-b-secret-scan.txt`.
- `policy.json`, `candidate.json`, `requirements.json` — gate inputs.
- `evidence-x86_64.json`, `evidence-arm64.json` — sealed evidence records.
- `evidence-validation.json`, `gate-decision.json`, `gate-summary.json`,
  `digests.json` — validation, decision, summary, final sha256 manifest.
- `integration-result.json`, `negative-controls.json`, `refs-check.txt`,
  `fetch.stdout.txt`, `capture.stdout.txt`, `evidence-builder.now.txt`,
  `evidence-builder.stdout.txt`, `integrate.stdout.txt` — integration proof,
  controls, shared-ref snapshot, console logs.
- `scripts/local/w816-device-b-cache-gate-capture-arm64.mjs`,
  `scripts/local/w816-device-b-cache-gate-evidence.mjs`,
  `scripts/local/w816-device-b-cache-gate-integrate.mjs`,
  `scripts/local/w816-device-b-cache-gate-finalize.mjs` — new w816 scripts in
  the same evidence commit (siblings of this directory).
